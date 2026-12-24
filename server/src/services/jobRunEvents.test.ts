import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockPrisma = vi.hoisted(() => ({
  jobRunEvent: { create: vi.fn(), findMany: vi.fn() },
}))
vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))

const { recordJobRunEvent, tokenAnomaly, recentQueueDepths } = await import('./jobRunEvents.js')
const { newRunContext } = await import('../lib/runContext.js')

const STARTED = new Date('2026-12-06T13:00:00Z')

function ctxCon(tokens: { input: number; output: number; calls?: number }) {
  const ctx = newRunContext('preassess_stories')
  ctx.usage = { calls: tokens.calls ?? 1, inputTokens: tokens.input, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: tokens.output }
  ctx.byModel = { 'claude-haiku-5-5': { ...ctx.usage } }
  return ctx
}

describe('recordJobRunEvent (6B2 y 6B3)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('guarda la corrida con sus tokens, el costo y la cola, sin el texto del error', async () => {
    mockPrisma.jobRunEvent.create.mockResolvedValue({})
    const ctx = ctxCon({ input: 2_000_000, output: 1_000_000, calls: 30 })
    ctx.queueDepth = 412
    ctx.stories = 300

    await recordJobRunEvent(ctx, STARTED, false)

    const data = mockPrisma.jobRunEvent.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      jobName: 'preassess_stories',
      startedAt: STARTED,
      ok: false,
      llmCalls: 30,
      inputTokens: 2_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      queueDepth: 412,
      stories: 300,
    })
    expect(data.costUsd).toBeCloseTo(0.7, 10)
    expect(data.usageByModel['claude-haiku-5-5'].calls).toBe(30)
    expect(data.finishedAt).toBeInstanceOf(Date)
    // Un historial de mensajes de error podria juntar correos u otros datos de
    // personas sin plazo: el texto se queda en el log y en job_runs.last_error.
    expect(data).not.toHaveProperty('error')
  })

  it('si la tabla todavia no existe, la corrida no se cae', async () => {
    // El codigo puede desplegarse antes de que el director aplique el SQL.
    mockPrisma.jobRunEvent.create.mockRejectedValue(Object.assign(new Error('The table `job_run_events` does not exist'), { code: 'P2021' }))

    await expect(recordJobRunEvent(ctxCon({ input: 1, output: 1 }), STARTED, true)).resolves.toBeUndefined()
  })
})

describe('tokenAnomaly (6B2): 2 veces la mediana de 7 dias, desde dos millones de tokens', () => {
  beforeEach(() => vi.clearAllMocks())
  const historia = (totales: number[]) => totales.map(t => ({ inputTokens: t - 100, outputTokens: 100 }))

  it('compara contra la mediana de las corridas sanas del mismo job, sin contar la actual', async () => {
    mockPrisma.jobRunEvent.findMany.mockResolvedValue(historia([1_000_000, 1_100_000, 900_000, 1_000_000, 1_050_000]))

    const msg = await tokenAnomaly(ctxCon({ input: 2_000_000, output: 200_000 }), STARTED)

    expect(msg).toBe('preassess_stories: esta corrida gastó 2.200.000 tokens (unos US$0,30), 2,2 veces la mediana de los últimos 7 días (1.000.000, 5 corridas)')
    const where = mockPrisma.jobRunEvent.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ jobName: 'preassess_stories', ok: true, llmCalls: { gt: 0 } })
    expect(where.startedAt.lt).toEqual(STARTED)
    expect(where.startedAt.gte).toEqual(new Date('2026-11-29T13:00:00Z'))
  })

  it('justo el doble no alerta: el tope se cruza, no se toca', async () => {
    mockPrisma.jobRunEvent.findMany.mockResolvedValue(historia([1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000]))

    await expect(tokenAnomaly(ctxCon({ input: 1_900_000, output: 100_000 }), STARTED)).resolves.toBeNull()
  })

  it('con menos de 5 corridas en la ventana no compara', async () => {
    mockPrisma.jobRunEvent.findMany.mockResolvedValue(historia([10_000, 10_000, 10_000, 10_000]))

    await expect(tokenAnomaly(ctxCon({ input: 9_999_999, output: 1 }), STARTED)).resolves.toBeNull()
    expect(mockPrisma.jobRunEvent.findMany).toHaveBeenCalledTimes(1)
  })

  // 24-dic-2026. Con dos turnos al día, la selección del sitio habría llegado a
  // 4 veces su mediana en una corrida normal: unos 45.000 tokens, menos de un centavo.
  it('bajo el piso no avisa, por muchas veces que supere su mediana, y no consulta la historia', async () => {
    mockPrisma.jobRunEvent.findMany.mockResolvedValue(historia([11_000, 11_000, 11_000, 11_000, 11_000]))

    await expect(tokenAnomaly(ctxCon({ input: 44_200, output: 949 }), STARTED)).resolves.toBeNull()
    await expect(tokenAnomaly(ctxCon({ input: 1_999_000, output: 999 }), STARTED)).resolves.toBeNull()
    expect(mockPrisma.jobRunEvent.findMany).not.toHaveBeenCalled()
  })

  it('desde el piso ya compara: un job chico que llega a los dos millones sí avisa', async () => {
    mockPrisma.jobRunEvent.findMany.mockResolvedValue(historia([20_000, 20_000, 20_000, 20_000, 20_000]))

    await expect(tokenAnomaly(ctxCon({ input: 1_999_000, output: 1_000 }), STARTED))
      .resolves.toMatch(/gastó 2\.000\.000 tokens \(unos US\$0,20\), 100 veces la mediana de los últimos 7 días \(20\.000, 5 corridas\)/)
  })

  it('dice cuántas noticias fueron, si el job las contó', async () => {
    mockPrisma.jobRunEvent.findMany.mockResolvedValue(historia([1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000]))
    const ctx = ctxCon({ input: 2_000_000, output: 200_000 })
    ctx.stories = 1_240

    await expect(tokenAnomaly(ctx, STARTED)).resolves.toContain('gastó 2.200.000 tokens (unos US$0,30) en 1.240 noticias, 2,2 veces')
  })

  it('con un modelo sin precio verificado no inventa la plata', async () => {
    mockPrisma.jobRunEvent.findMany.mockResolvedValue(historia([1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000]))
    const ctx = ctxCon({ input: 2_000_000, output: 200_000 })
    ctx.byModel = { 'modelo-sin-precio': { ...ctx.usage } }

    const msg = await tokenAnomaly(ctx, STARTED)
    expect(msg).toContain('gastó 2.200.000 tokens, 2,2 veces')
    expect(msg).not.toContain('US$')
  })

  it('pasar el piso no basta: una corrida grande dentro de su múltiplo no avisa', async () => {
    mockPrisma.jobRunEvent.findMany.mockResolvedValue(historia([1_500_000, 1_550_000, 1_520_000, 1_480_000, 1_530_000]))

    await expect(tokenAnomaly(ctxCon({ input: 2_500_000, output: 100_000 }), STARTED)).resolves.toBeNull()
    expect(mockPrisma.jobRunEvent.findMany).toHaveBeenCalledTimes(1)
  })

  it('una corrida sin llamadas al modelo no se compara', async () => {
    await expect(tokenAnomaly(ctxCon({ input: 0, output: 0, calls: 0 }), STARTED)).resolves.toBeNull()
    expect(mockPrisma.jobRunEvent.findMany).not.toHaveBeenCalled()
  })

  it('con un numero par de corridas la mediana es el promedio de las dos del medio', async () => {
    // 1, 1, 2, 3, 3 y 3 millones → mediana 2,5 millones; 5,1 millones > 2 × 2,5 millones
    mockPrisma.jobRunEvent.findMany.mockResolvedValue(historia([3_000_000, 1_000_000, 3_000_000, 2_000_000, 1_000_000, 3_000_000]))

    await expect(tokenAnomaly(ctxCon({ input: 5_000_000, output: 100_000 }), STARTED)).resolves.toMatch(/\(2\.500\.000, 6 corridas\)/)
    await expect(tokenAnomaly(ctxCon({ input: 4_900_000, output: 100_000 }), STARTED)).resolves.toBeNull()
  })

  it('si la tabla no existe, no hay alerta ni caida', async () => {
    mockPrisma.jobRunEvent.findMany.mockRejectedValue(new Error('P2021'))

    await expect(tokenAnomaly(ctxCon({ input: 2_000_000, output: 1 }), STARTED)).resolves.toBeNull()
    expect(mockPrisma.jobRunEvent.findMany).toHaveBeenCalledTimes(1)
  })
})

describe('recentQueueDepths (6B3)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('devuelve las ultimas mediciones del job, de la mas reciente a la mas antigua', async () => {
    mockPrisma.jobRunEvent.findMany.mockResolvedValue([{ queueDepth: 300 }, { queueDepth: 280 }, { queueDepth: 250 }])

    await expect(recentQueueDepths('measure_queue_depth', 3, STARTED)).resolves.toEqual([300, 280, 250])
    const args = mockPrisma.jobRunEvent.findMany.mock.calls[0][0]
    expect(args.where).toMatchObject({ jobName: 'measure_queue_depth', queueDepth: { not: null } })
    expect(args.where.startedAt.lt).toEqual(STARTED)
    expect(args.orderBy).toEqual({ startedAt: 'desc' })
    expect(args.take).toBe(3)
  })

  it('si la tabla no existe, no hay historia', async () => {
    mockPrisma.jobRunEvent.findMany.mockRejectedValue(new Error('P2021'))

    await expect(recentQueueDepths('measure_queue_depth', 3, STARTED)).resolves.toEqual([])
  })
})
