import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockPrisma = vi.hoisted(() => ({
  jobRun: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  $disconnect: vi.fn(),
}))
const mockEvents = vi.hoisted(() => ({ recordJobRunEvent: vi.fn(), tokenAnomaly: vi.fn() }))
const mockNotify = vi.hoisted(() => ({ notifyJobFailure: vi.fn(), notifySpendAlert: vi.fn() }))

vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('./handlers.js', () => ({ JOB_HANDLERS: {} }))
vi.mock('../services/jobRunEvents.js', () => mockEvents)
vi.mock('../lib/notify.js', () => mockNotify)

const { runJob, runningJobs } = await import('./scheduler.js')

// A48, 24-dic-2026. El cron llama a `runJob` sin esperar el resultado: un rechazo
// que salga de ahí es una promesa sin dueño y Node termina el proceso. Se vio al
// borrar la fila de un job con el servidor corriendo (P2025, código de salida 1).
describe('runJob · la base no responde', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    runningJobs.clear()
    mockPrisma.jobRun.update.mockResolvedValue({})
    mockEvents.recordJobRunEvent.mockResolvedValue(undefined)
    mockEvents.tokenAnomaly.mockResolvedValue(null)
    mockNotify.notifyJobFailure.mockResolvedValue(undefined)
  })

  it('al partir: no rechaza, no corre el job a ciegas y avisa', async () => {
    mockPrisma.jobRun.update.mockRejectedValue(new Error('Can\'t reach database server'))
    const handler = vi.fn().mockResolvedValue(undefined)

    await expect(runJob('crawl_feeds', handler)).resolves.toBeUndefined()

    expect(handler).not.toHaveBeenCalled()
    expect(mockNotify.notifyJobFailure).toHaveBeenCalledWith('crawl_feeds', 'Can\'t reach database server')
  })

  it('a mitad de camino: no rechaza y avisa con el error del job, no con el de la base', async () => {
    mockPrisma.jobRun.update.mockResolvedValueOnce({}).mockRejectedValue(new Error('Can\'t reach database server'))

    await expect(runJob('crawl_feeds', async () => { throw new Error('todo mal') })).resolves.toBeUndefined()

    expect(mockNotify.notifyJobFailure).toHaveBeenCalledWith('crawl_feeds', 'todo mal')
  })

  it('el job no queda trabado: la corrida siguiente parte', async () => {
    mockPrisma.jobRun.update.mockRejectedValueOnce(new Error('Can\'t reach database server'))
    const handler = vi.fn().mockResolvedValue(undefined)

    await runJob('crawl_feeds', handler)
    expect(runningJobs.has('crawl_feeds')).toBe(false)

    await runJob('crawl_feeds', handler)
    expect(handler).toHaveBeenCalledTimes(1)
  })
})
