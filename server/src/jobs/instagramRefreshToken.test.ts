import { describe, it, expect, vi, beforeEach } from 'vitest'

class InstagramTokenTooYoungError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InstagramTokenTooYoungError'
  }
}

class InstagramAuthError extends Error {}

const mockLib = vi.hoisted(() => ({
  getTokenStatus: vi.fn(),
  refreshAccessToken: vi.fn(),
  verifyAccessToken: vi.fn(),
  isInstagramConfigured: vi.fn(() => true),
}))

vi.mock('../lib/instagram.js', () => ({ ...mockLib, InstagramTokenTooYoungError, InstagramAuthError }))
vi.mock('../lib/logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))
vi.mock('../config.js', () => ({
  config: { instagram: { tokenRefresh: { thresholdDays: 15, lifetimeDays: 60 } } },
}))

const { runInstagramRefreshToken } = await import('./instagramRefreshToken.js')

describe('runInstagramRefreshToken', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockLib.isInstagramConfigured.mockReturnValue(true)
    mockLib.refreshAccessToken.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60 * 86_400_000),
      daysLeft: 60,
      source: 'db',
    })
    mockLib.verifyAccessToken.mockResolvedValue('impactoindigena.news')
  })

  it('does not spend a refresh call while the token is still fresh', async () => {
    mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 45, source: 'db' })

    await runInstagramRefreshToken()

    expect(mockLib.refreshAccessToken).not.toHaveBeenCalled()
  })

  it('refreshes once the token drops to the threshold', async () => {
    mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 15, source: 'db' })

    await runInstagramRefreshToken()

    expect(mockLib.refreshAccessToken).toHaveBeenCalledTimes(1)
  })

  it('establishes an expiry on the first run, when the token comes from the env var', async () => {
    mockLib.getTokenStatus.mockResolvedValue({ expiresAt: null, daysLeft: null, source: 'env' })

    await runInstagramRefreshToken()

    expect(mockLib.refreshAccessToken).toHaveBeenCalledTimes(1)
  })

  // Regresión de la caída de julio de 2026: el token expiró el 18-jul y el
  // sistema estuvo 12 días fallando en silencio. Un token vencido no se puede
  // renovar, así que el job debe lanzar para que salga la alerta por correo.
  it('throws (so the scheduler alerts) when the token already expired', async () => {
    mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: -12, source: 'db' })

    await expect(runInstagramRefreshToken()).rejects.toThrow(/venció hace 12 días/)
    expect(mockLib.refreshAccessToken).not.toHaveBeenCalled()
  })

  // Los días se redondean hacia abajo (`getTokenStatus`): con cero al token le
  // quedan horas y Meta todavía lo renueva. Darlo por vencido ese día pedía una
  // rotación a mano que la corrida podía evitar sola, y el aviso decía «venció
  // hace 0 días» de un token que seguía vivo.
  it('el último día de vida todavía intenta renovar: cero días no es vencido', async () => {
    mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 0, source: 'db' })

    await runInstagramRefreshToken()

    expect(mockLib.refreshAccessToken).toHaveBeenCalledTimes(1)
    expect(mockLib.verifyAccessToken).not.toHaveBeenCalled()
  })

  it('vencido en las últimas 24 horas lo dice así, y no «hace 1 días»', async () => {
    mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: -1, source: 'db' })

    await expect(runInstagramRefreshToken()).rejects.toThrow(
      /El token de Instagram venció hace menos de un día y Meta no renueva uno vencido/,
    )
    expect(mockLib.refreshAccessToken).not.toHaveBeenCalled()
  })

  // B2. Un control que solo mira la fecha da por sano un token que Meta invalidó.
  describe('los días en que no toca renovar, le pregunta a Meta', () => {
    beforeEach(() => {
      mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 55, source: 'db' })
    })

    it('si Meta lo acepta, termina en verde', async () => {
      await expect(runInstagramRefreshToken()).resolves.toBeUndefined()
      expect(mockLib.verifyAccessToken).toHaveBeenCalledTimes(1)
    })

    it('si Meta lo rechaza, falla para que salga la alerta', async () => {
      mockLib.verifyAccessToken.mockRejectedValue(new InstagramAuthError('{"code":190}'))

      await expect(runInstagramRefreshToken()).rejects.toThrow(/Meta rechazó el token.*le quedan 55 días.*"code":190/)
      expect(mockLib.refreshAccessToken).not.toHaveBeenCalled()
    })

    it('si no se pudo preguntar, avisa, pero sin decir que el token murió', async () => {
      mockLib.verifyAccessToken.mockRejectedValue(new TypeError('fetch failed'))

      const err: Error = await runInstagramRefreshToken().then(() => { throw new Error('salió en verde') }, (e) => e)

      expect(err.message).toMatch(/No se pudo comprobar.*fetch failed/)
      expect(err.message).not.toMatch(/rechazó|reponerlo/)
    })
  })

  // Renovar ya es preguntarle a Meta: una segunda llamada no agrega nada.
  it('el día que toca renovar no pregunta aparte', async () => {
    mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 15, source: 'db' })

    await runInstagramRefreshToken()

    expect(mockLib.verifyAccessToken).not.toHaveBeenCalled()
  })

  // Sin borrar la fila, el valor muerto de la base le gana al nuevo y el canal no
  // revive (`.specs/social-posting.allium`, ManualRotation).
  it.each([
    ['vencido', () => mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: -1, source: 'db' })],
    ['invalidado', () => {
      mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 55, source: 'db' })
      mockLib.verifyAccessToken.mockRejectedValue(new InstagramAuthError('190'))
    }],
  ])('la alerta de un token %s trae la receta completa', async (_caso, preparar) => {
    preparar()

    const err: Error = await runInstagramRefreshToken().then(() => { throw new Error('salió en verde') }, (e) => e)

    for (const paso of ['consola de Meta', 'INSTAGRAM_ACCESS_TOKEN', 'borrar la fila de social_tokens', 'reiniciar']) {
      expect(err.message).toContain(paso)
    }
  })

  // Escenario del día siguiente a rotar el token a mano: Meta no renueva un
  // token con menos de 24 h de vida. No es un fallo, así que el job no debe
  // lanzar (una alerta acá llegaría justo después de arreglar el problema).
  it('waits without alerting when the token is younger than 24 hours', async () => {
    mockLib.getTokenStatus.mockResolvedValue({ expiresAt: null, daysLeft: null, source: 'env' })
    mockLib.refreshAccessToken.mockRejectedValue(
      new InstagramTokenTooYoungError("This IG User's access token must be at least 24 hours old before it can be refreshed"),
    )

    await expect(runInstagramRefreshToken()).resolves.toBeUndefined()
  })

  it('still surfaces real refresh failures', async () => {
    mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 3, source: 'db' })
    mockLib.refreshAccessToken.mockRejectedValue(new Error('Failed to refresh Instagram token: {"code":190}'))

    await expect(runInstagramRefreshToken()).rejects.toThrow(/Failed to refresh/)
  })

  it('skips quietly when Instagram is not configured', async () => {
    mockLib.isInstagramConfigured.mockReturnValue(false)

    await runInstagramRefreshToken()

    expect(mockLib.getTokenStatus).not.toHaveBeenCalled()
    expect(mockLib.refreshAccessToken).not.toHaveBeenCalled()
  })

  // B44. «Instagram no puede publicar» sale solo cuando se sabe que el token no
  // sirve. Un control que no pudo preguntar es un fallo del job, no del canal:
  // anunciar un corte que no consta es la forma de que el aviso deje de creerse.
  describe('qué fallos salen como aviso de canal', () => {
    const fallo = () => runInstagramRefreshToken().then(() => { throw new Error('salió en verde') }, (e: Error) => e)
    const cortado = { name: 'ChannelAlertError', channel: 'Instagram', kind: 'blocked' }

    it('un token vencido', async () => {
      mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: -12, source: 'db' })

      expect(await fallo()).toMatchObject(cortado)
    })

    it('un token que Meta rechaza cuando se le pregunta', async () => {
      const rechazo = new InstagramAuthError('{"code":190}')
      mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 55, source: 'db' })
      mockLib.verifyAccessToken.mockRejectedValue(rechazo)

      const err = await fallo()

      expect(err).toMatchObject(cortado)
      expect(err.cause).toBe(rechazo)
    })

    it.each([
      ['el día que toca renovar', { expiresAt: new Date(), daysLeft: 3, source: 'db' }],
      ['su último día de vida', { expiresAt: new Date(), daysLeft: 0, source: 'db' }],
      ['la primera corrida, sin fecha registrada', { expiresAt: null, daysLeft: null, source: 'env' }],
    ])('un token que Meta rechaza al renovarlo: %s', async (_caso, estado) => {
      mockLib.getTokenStatus.mockResolvedValue(estado)
      mockLib.refreshAccessToken.mockRejectedValue(new InstagramAuthError('Failed to refresh Instagram token: {"code":190}'))

      const err = await fallo()

      expect(err).toMatchObject(cortado)
      expect(err.message).toMatch(/Meta rechazó el token de Instagram al intentar renovarlo.*"code":190/)
      for (const paso of ['consola de Meta', 'INSTAGRAM_ACCESS_TOKEN', 'borrar la fila de social_tokens', 'reiniciar']) {
        expect(err.message).toContain(paso)
      }
    })

    it('no pudo preguntarle a Meta: es un fallo del job, no un aviso de canal', async () => {
      mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 55, source: 'db' })
      mockLib.verifyAccessToken.mockRejectedValue(new TypeError('fetch failed'))

      const err = await fallo()

      expect(err.name).not.toBe('ChannelAlertError')
      expect(err).not.toHaveProperty('channel')
    })

    it('la renovación falla por otra cosa: es un fallo del job, no un aviso de canal', async () => {
      const original = new Error('Failed to refresh Instagram token: 500')
      mockLib.getTokenStatus.mockResolvedValue({ expiresAt: new Date(), daysLeft: 3, source: 'db' })
      mockLib.refreshAccessToken.mockRejectedValue(original)

      expect(await fallo()).toBe(original)
    })
  })
})
