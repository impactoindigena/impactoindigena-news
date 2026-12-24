import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChannelAlertError } from '../lib/channelAlert.js'

const mockPrisma = vi.hoisted(() => ({
  jobRun: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  $disconnect: vi.fn(),
}))
const mockEvents = vi.hoisted(() => ({
  recordJobRunEvent: vi.fn(),
  tokenAnomaly: vi.fn(),
}))
const mockNotify = vi.hoisted(() => ({ notifyJobFailure: vi.fn(), notifyChannelAlert: vi.fn(), notifySpendAlert: vi.fn() }))

vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('./handlers.js', () => ({ JOB_HANDLERS: {} }))
vi.mock('../services/jobRunEvents.js', () => mockEvents)
vi.mock('../lib/notify.js', () => mockNotify)

const { runJob } = await import('./scheduler.js')

// B44. El 14-dic-2026 el aviso de que Instagram había dejado de publicar salió
// como «Job falló: instagram_update_metrics», igual que los otros de esa semana.
describe('runJob · un fallo que deja a un canal sin publicar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.jobRun.update.mockResolvedValue({})
    mockEvents.recordJobRunEvent.mockResolvedValue(undefined)
    mockEvents.tokenAnomaly.mockResolvedValue(null)
    mockNotify.notifyJobFailure.mockResolvedValue(undefined)
    mockNotify.notifyChannelAlert.mockResolvedValue(undefined)
  })

  const cortado = () => new ChannelAlertError('Meta rechazó el token de Instagram.', { channel: 'Instagram', kind: 'blocked' })

  it('sale como aviso de canal y no como «Job falló»', async () => {
    const alerta = cortado()

    await runJob('instagram_update_metrics', async () => { throw alerta })

    expect(mockNotify.notifyChannelAlert).toHaveBeenCalledTimes(1)
    expect(mockNotify.notifyChannelAlert).toHaveBeenCalledWith('instagram_update_metrics', alerta)
    expect(mockNotify.notifyJobFailure).not.toHaveBeenCalled()
  })

  // El aviso cambia de forma, no de consecuencias: el job sigue en rojo en el
  // panel, con su texto, y la corrida se guarda como fallida.
  it('el job queda igual de fallido en el panel y en el historial', async () => {
    await runJob('instagram_update_metrics', async () => { throw cortado() })

    expect(mockPrisma.jobRun.update).toHaveBeenLastCalledWith({
      where: { jobName: 'instagram_update_metrics' },
      data: { lastError: 'Meta rechazó el token de Instagram.', lastCompletedAt: expect.any(Date) },
    })
    const [, , ok] = mockEvents.recordJobRunEvent.mock.calls[0]
    expect(ok).toBe(false)
  })

  it('cualquier otro fallo sigue saliendo por el aviso de siempre', async () => {
    await runJob('instagram_update_metrics', async () => { throw new Error('se cayó la base') })

    expect(mockNotify.notifyJobFailure).toHaveBeenCalledWith('instagram_update_metrics', 'se cayó la base')
    expect(mockNotify.notifyChannelAlert).not.toHaveBeenCalled()
  })

  it('si el aviso no se puede mandar, la corrida termina igual y el job no queda trabado', async () => {
    mockNotify.notifyChannelAlert.mockRejectedValue(new Error('brevo down'))
    const segundaCorrida = vi.fn()

    await expect(runJob('instagram_update_metrics', async () => { throw cortado() })).resolves.toBeUndefined()
    await runJob('instagram_update_metrics', segundaCorrida)

    expect(segundaCorrida).toHaveBeenCalledTimes(1)
  })
})
