import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockPrisma = vi.hoisted(() => ({ newsletter: { findFirst: vi.fn(), update: vi.fn() } }))
const servicio = vi.hoisted(() => ({
  createNewsletter: vi.fn(), assignStories: vi.fn(), selectStoriesForNewsletter: vi.fn(), generateContent: vi.fn(),
  generateHtmlContent: vi.fn(), sendLive: vi.fn(), refrescarEnviosRecientes: vi.fn(),
}))
const edicionYaEnviada = vi.hoisted(() => vi.fn())

vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('../services/newsletter.js', () => servicio)
vi.mock('../services/brevo.js', () => ({ edicionYaEnviada }))

const { runSendNewsletter } = await import('./sendNewsletter.js')
const { runSendWeeklyNewsletter } = await import('./sendWeeklyNewsletter.js')

// Los lunes corren los dos: el semanal a las 6:00 y, si no salió, el de las 9:00.
describe.each([
  ['send_newsletter', runSendNewsletter, []],
  ['send_weekly_newsletter', runSendWeeklyNewsletter, ['Semana N°']],
] as const)('%s · una sola edición', (_nombre, correr, extra) => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z')) // lunes, 9:00 en Chile
    mockPrisma.newsletter.findFirst.mockResolvedValue(null)
    servicio.createNewsletter.mockResolvedValue({ id: 'nl-1' })
    edicionYaEnviada.mockResolvedValue(false)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sin edición previa, la manda y la marca publicada', async () => {
    await correr()
    expect(servicio.sendLive).toHaveBeenCalledExactlyOnceWith('nl-1')
    expect(mockPrisma.newsletter.update).toHaveBeenCalledWith({ where: { id: 'nl-1' }, data: { status: 'published' } })
    const [desde, ...resto] = edicionYaEnviada.mock.calls[0]
    expect(desde.getTime()).toBeLessThanOrEqual(new Date('2026-12-28T09:00:00.000Z').getTime()) // alcanza al semanal de las 6:00
    expect(resto).toEqual(extra)
  })

  it('si Brevo ya la tomó y la base no lo sabe, no arma ni manda otra', async () => {
    edicionYaEnviada.mockResolvedValue(true)
    await correr()
    expect(servicio.createNewsletter).not.toHaveBeenCalled()
    expect(servicio.sendLive).not.toHaveBeenCalled()
  })

  it('si no se puede saber, falla a la vista en vez de arriesgar un envío doble', async () => {
    edicionYaEnviada.mockRejectedValue(new Error('Brevo no responde'))
    await expect(correr()).rejects.toThrow('Brevo no responde')
    expect(servicio.sendLive).not.toHaveBeenCalled()
  })

  it('con la edición publicada en la base no le pregunta a Brevo', async () => {
    mockPrisma.newsletter.findFirst.mockResolvedValue({ id: 'ya' })
    await correr()
    expect(edicionYaEnviada).not.toHaveBeenCalled()
    expect(servicio.sendLive).not.toHaveBeenCalled()
  })
})
