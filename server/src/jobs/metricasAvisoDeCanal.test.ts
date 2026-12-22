import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChannelAlertError } from '../lib/channelAlert.js'

class InstagramAuthError extends Error {}
class LinkedInAuthError extends Error {}
class FacebookAuthError extends Error {}

const mockInstagram = vi.hoisted(() => ({ updateMetrics: vi.fn() }))
const mockLinkedIn = vi.hoisted(() => ({ updateMetrics: vi.fn() }))
const mockFacebook = vi.hoisted(() => ({ updateMetrics: vi.fn() }))

vi.mock('../lib/logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))
vi.mock('../lib/instagram.js', () => ({ isInstagramConfigured: () => true, InstagramAuthError }))
vi.mock('../lib/linkedin.js', () => ({ isLinkedInConfigured: () => true, LinkedInAuthError }))
vi.mock('../lib/facebook.js', () => ({ isFacebookConfigured: () => true, FacebookAuthError }))
vi.mock('../services/instagram.js', () => mockInstagram)
vi.mock('../services/linkedin.js', () => mockLinkedIn)
vi.mock('../services/facebook.js', () => mockFacebook)

const { runInstagramUpdateMetrics } = await import('./instagramUpdateMetrics.js')
const { runLinkedInUpdateMetrics } = await import('./linkedinUpdateMetrics.js')
const { runFacebookUpdateMetrics } = await import('./facebookUpdateMetrics.js')

const canales = [
  { canal: 'Instagram', correr: runInstagramUpdateMetrics, servicio: mockInstagram, Rechazo: InstagramAuthError, quien: 'Meta', receta: 'INSTAGRAM_ACCESS_TOKEN' },
  { canal: 'LinkedIn', correr: runLinkedInUpdateMetrics, servicio: mockLinkedIn, Rechazo: LinkedInAuthError, quien: 'LinkedIn', receta: 'Reautorizar' },
  { canal: 'Facebook', correr: runFacebookUpdateMetrics, servicio: mockFacebook, Rechazo: FacebookAuthError, quien: 'Meta', receta: 'FACEBOOK_PAGE_ACCESS_TOKEN' },
] as const

// B44. El job de métricas es el que más seguido usa el token (cada 6 horas), así
// que suele ser el primero en ver que murió: fue el que avisó el 14-dic-2026. Lo
// que encontró no es un problema suyo, es que el canal no puede publicar.
describe.each(canales)('métricas de $canal', ({ canal, correr, servicio, Rechazo, quien, receta }) => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const fallo = () => correr().then(() => { throw new Error('salió en verde') }, (e: Error) => e)

  it('con el token rechazado, lanza el aviso de canal con la receta', async () => {
    const original = new Rechazo('{"code":190}')
    servicio.updateMetrics.mockRejectedValue(original)

    const err = await fallo()

    expect(err).toBeInstanceOf(ChannelAlertError)
    expect(err).toMatchObject({ channel: canal, kind: 'blocked' })
    expect(err.cause).toBe(original)
    expect(err.message).toContain(`${quien} rechazó`)
    expect(err.message).toContain('al leer las métricas')
    expect(err.message).toContain(`${canal} no puede publicar`)
    expect(err.message).toContain(receta)
    expect(err.message).toContain('{"code":190}')
  })

  it('cualquier otro fallo sube tal cual: no dice que el canal está cortado', async () => {
    const original = new Error('timeout')
    servicio.updateMetrics.mockRejectedValue(original)

    const err = await fallo()

    expect(err).toBe(original)
    expect(err).not.toBeInstanceOf(ChannelAlertError)
  })

  it('cuando todo sale bien no lanza nada', async () => {
    servicio.updateMetrics.mockResolvedValue(undefined)

    await expect(correr()).resolves.toBeUndefined()
  })
})
