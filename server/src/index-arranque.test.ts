import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockInit = vi.hoisted(() => vi.fn())
const mockStop = vi.hoisted(() => vi.fn())
const mockNotify = vi.hoisted(() => vi.fn())

vi.mock('./lib/prisma.js', () => ({ default: { $disconnect: vi.fn().mockResolvedValue(undefined) } }))
vi.mock('./lib/logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() }),
  borrarRegistrosSinFecha: vi.fn(async () => []),
  logDir: 'logs-de-prueba',
  retentionDays: 14,
}))
vi.mock('./lib/notify.js', () => ({ notifyJobFailure: mockNotify }))
vi.mock('./jobs/scheduler.js', () => ({ initScheduler: mockInit, stopScheduler: mockStop }))
vi.mock('./lib/taskRegistry.js', () => ({ taskRegistry: { getProcessingStoryIds: () => [], destroy: vi.fn() } }))
vi.mock('./services/auth.js', () => ({ cleanupExpiredTokens: vi.fn(), cleanupExpiredMagicLinks: vi.fn() }))
vi.mock('./app.js', () => ({
  default: { listen: (_port: unknown, cb: () => void) => { cb(); return { close: (fin: () => void) => fin() } } },
}))

const SIN_BASE = new Error("Can't reach database server")
const MEDIO_MINUTO = 30_000

// A48, 24-dic-2026. Con la base caída justo al arrancar, el sitio quedaba arriba
// sin ninguna tarea programada hasta el reinicio siguiente: no rastreaba, no
// publicaba y no mandaba el boletín, y solo lo decía una línea del log.
describe('arranque · las tareas programadas esperan a la base', () => {
  let apagar: () => Promise<void>

  async function arrancar(): Promise<void> {
    vi.resetModules()
    const index = await import('./index.js')
    apagar = index.shutdown
    await vi.advanceTimersByTimeAsync(0)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockInit.mockReset()
    mockNotify.mockResolvedValue(undefined)
    vi.stubEnv('JWT_SECRET', 'x'.repeat(40))
    vi.stubEnv('OPENAI_API_KEY', 'clave-de-prueba')
    vi.stubEnv('DATABASE_URL', 'postgresql://prueba@localhost:5432/prueba')
    vi.spyOn(process, 'exit').mockImplementation((() => {}) as never)
    vi.useFakeTimers()
  })

  afterEach(async () => {
    const fin = apagar()
    await vi.advanceTimersByTimeAsync(MEDIO_MINUTO)
    await fin
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('con la base sana parte al primer intento y no repite', async () => {
    mockInit.mockResolvedValue(undefined)
    await arrancar()
    await vi.advanceTimersByTimeAsync(10 * MEDIO_MINUTO)

    expect(mockInit).toHaveBeenCalledTimes(1)
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('si la base no responde, reintenta cada medio minuto hasta que vuelve', async () => {
    mockInit.mockRejectedValueOnce(SIN_BASE).mockRejectedValueOnce(SIN_BASE).mockResolvedValue(undefined)
    await arrancar()
    expect(mockInit).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(MEDIO_MINUTO)
    expect(mockInit).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(MEDIO_MINUTO)
    expect(mockInit).toHaveBeenCalledTimes(3)

    // Ya partió: no vuelve a intentarlo, o cada tarea quedaría programada dos veces.
    await vi.advanceTimersByTimeAsync(10 * MEDIO_MINUTO)
    expect(mockInit).toHaveBeenCalledTimes(3)
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('antes de reintentar suelta lo que haya alcanzado a registrar', async () => {
    mockInit.mockRejectedValueOnce(SIN_BASE).mockResolvedValue(undefined)
    await arrancar()
    expect(mockStop).toHaveBeenCalledTimes(1)
  })

  it('al tercer intento fallido avisa, una sola vez, y sigue intentando', async () => {
    mockInit.mockRejectedValue(SIN_BASE)
    await arrancar()
    await vi.advanceTimersByTimeAsync(MEDIO_MINUTO)
    expect(mockNotify).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(MEDIO_MINUTO)
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(mockNotify).toHaveBeenCalledWith('scheduler', expect.stringContaining("Can't reach database server"))

    await vi.advanceTimersByTimeAsync(5 * MEDIO_MINUTO)
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(mockInit).toHaveBeenCalledTimes(8)
  })

  it('si el servidor se está apagando, deja de intentarlo', async () => {
    mockInit.mockRejectedValue(SIN_BASE)
    await arrancar()
    const fin = apagar()
    await vi.advanceTimersByTimeAsync(5 * MEDIO_MINUTO)
    await fin

    expect(mockInit).toHaveBeenCalledTimes(1)
  })
})
