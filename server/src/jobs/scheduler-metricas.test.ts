import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockPrisma = vi.hoisted(() => ({
  jobRun: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  $disconnect: vi.fn(),
}))
const mockEvents = vi.hoisted(() => ({
  recordJobRunEvent: vi.fn(),
  tokenAnomaly: vi.fn(),
}))
const mockNotify = vi.hoisted(() => ({ notifyJobFailure: vi.fn(), notifySpendAlert: vi.fn() }))

vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('./handlers.js', () => ({ JOB_HANDLERS: {} }))
vi.mock('../services/jobRunEvents.js', () => mockEvents)
vi.mock('../lib/notify.js', () => mockNotify)

const { runJob } = await import('./scheduler.js')
const { addLlmUsage, currentRun } = await import('../lib/runContext.js')

const llamada = { inputTokens: 1000, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 100 }

// 6B2 y 6B3, 6-dic-2026: cada corrida abre su contexto, se guarda en
// job_run_events y, si salio bien, se comparan sus tokens con la mediana.
describe('runJob · historial y tokens por corrida', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.jobRun.update.mockResolvedValue({})
    mockEvents.recordJobRunEvent.mockResolvedValue(undefined)
    mockEvents.tokenAnomaly.mockResolvedValue(null)
    mockNotify.notifyJobFailure.mockResolvedValue(undefined)
    mockNotify.notifySpendAlert.mockResolvedValue(undefined)
  })

  it('el job corre dentro de su contexto y la corrida se guarda con sus tokens', async () => {
    let visto: string | undefined
    await runJob('preassess_stories', async () => {
      visto = currentRun()?.jobName
      addLlmUsage('claude-haiku-5-5', llamada)
      addLlmUsage('claude-haiku-5-5', llamada)
    })

    expect(visto).toBe('preassess_stories')
    expect(mockEvents.recordJobRunEvent).toHaveBeenCalledTimes(1)
    const [ctx, startedAt, ok] = mockEvents.recordJobRunEvent.mock.calls[0]
    expect(ctx.usage).toMatchObject({ calls: 2, inputTokens: 2000, outputTokens: 200 })
    expect(startedAt).toBeInstanceOf(Date)
    expect(ok).toBe(true)
    expect(mockEvents.tokenAnomaly).toHaveBeenCalledWith(ctx, startedAt)
    expect(mockNotify.notifyJobFailure).not.toHaveBeenCalled()
    expect(mockNotify.notifySpendAlert).not.toHaveBeenCalled()
  })

  it('un gasto anomalo deja lastError y sale su propio aviso, no el de un job caido', async () => {
    mockEvents.tokenAnomaly.mockResolvedValue('preassess_stories: esta corrida gastó 9.000 tokens…')

    await runJob('preassess_stories', async () => { addLlmUsage('m', llamada) })

    expect(mockPrisma.jobRun.update).toHaveBeenCalledWith({
      where: { jobName: 'preassess_stories' },
      data: { lastError: 'preassess_stories: esta corrida gastó 9.000 tokens…' },
    })
    expect(mockNotify.notifySpendAlert).toHaveBeenCalledWith('preassess_stories', 'preassess_stories: esta corrida gastó 9.000 tokens…')
    // El job terminó: sigue con su hora de término y no sale «Job falló».
    expect(mockNotify.notifyJobFailure).not.toHaveBeenCalled()
    expect(mockPrisma.jobRun.update).toHaveBeenCalledWith({
      where: { jobName: 'preassess_stories' },
      data: { lastCompletedAt: expect.any(Date) },
    })
  })

  it('una corrida que falla se guarda como fallida y no se compara su gasto', async () => {
    await runJob('assess_stories', async () => {
      addLlmUsage('m', llamada)
      throw new Error('todo mal')
    })

    const [ctx, , ok] = mockEvents.recordJobRunEvent.mock.calls[0]
    expect(ok).toBe(false)
    expect(ctx.usage.calls).toBe(1)
    expect(mockEvents.tokenAnomaly).not.toHaveBeenCalled()
    expect(mockNotify.notifyJobFailure).toHaveBeenCalledWith('assess_stories', 'todo mal')
    expect(mockNotify.notifySpendAlert).not.toHaveBeenCalled()
  })

  it('fuera de la corrida no queda contexto', async () => {
    await runJob('crawl_feeds', async () => {})
    expect(currentRun()).toBeUndefined()
  })
})
