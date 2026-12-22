import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockConfig = vi.hoisted(() => ({
  config: {
    facebook: { tokenCheck: { thresholdDays: 7 } },
  },
}))

const mockFacebook = vi.hoisted(() => ({
  introspectToken: vi.fn(),
  isFacebookConfigured: vi.fn(() => true),
  isFacebookAppConfigured: vi.fn(() => true),
}))

vi.mock('../config.js', () => mockConfig)
vi.mock('../lib/facebook.js', () => mockFacebook)

const { runFacebookCheckToken } = await import('./facebookCheckToken.js')

function introspection(overrides: Record<string, unknown> = {}) {
  return {
    isValid: true,
    expiresAt: new Date(Date.now() + 40 * 86_400_000),
    daysLeft: 40,
    scopes: ['pages_manage_posts', 'pages_read_engagement'],
    source: 'db' as const,
    ...overrides,
  }
}

describe('runFacebookCheckToken', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFacebook.isFacebookConfigured.mockReturnValue(true)
    mockFacebook.isFacebookAppConfigured.mockReturnValue(true)
  })

  it('no hace nada si Facebook no está configurado', async () => {
    mockFacebook.isFacebookConfigured.mockReturnValue(false)

    await expect(runFacebookCheckToken()).resolves.toBeUndefined()
    expect(mockFacebook.introspectToken).not.toHaveBeenCalled()
  })

  // Sin credenciales de app no hay forma de introspeccionar, pero eso no es un
  // fallo del token: alertar acá sería una alarma falsa diaria.
  it('sale sin alertar si faltan las credenciales de la app', async () => {
    mockFacebook.isFacebookAppConfigured.mockReturnValue(false)

    await expect(runFacebookCheckToken()).resolves.toBeUndefined()
    expect(mockFacebook.introspectToken).not.toHaveBeenCalled()
  })

  it('lanza cuando el token ya no es válido', async () => {
    mockFacebook.introspectToken.mockResolvedValue(introspection({ isValid: false, daysLeft: -3 }))

    await expect(runFacebookCheckToken()).rejects.toThrow(/ya no sirve/)
  })

  it('lanza cuando quedan pocos días, para que alguien reemplace el token', async () => {
    mockFacebook.introspectToken.mockResolvedValue(introspection({ daysLeft: 5 }))

    await expect(runFacebookCheckToken()).rejects.toThrow(/vence en 5 días/)
  })

  it('calla cuando el token está sano', async () => {
    mockFacebook.introspectToken.mockResolvedValue(introspection({ daysLeft: 40 }))

    await expect(runFacebookCheckToken()).resolves.toBeUndefined()
  })

  // Un token de system user no expira: no hay fecha que vigilar, así que el job
  // no debe alertar nunca. Tratar "sin fecha" como "vencido" sería un correo diario.
  it('calla cuando el token no expira', async () => {
    mockFacebook.introspectToken.mockResolvedValue(
      introspection({ expiresAt: null, daysLeft: null }),
    )

    await expect(runFacebookCheckToken()).resolves.toBeUndefined()
  })

  // B44. Lo que lanza dice qué canal es y si ya dejó de publicar o está por
  // dejar de hacerlo, para que el aviso no salga como un «Job falló» más.
  describe('lo que lanza es un aviso de canal', () => {
    const fallo = () => runFacebookCheckToken().then(() => { throw new Error('salió en verde') }, (e: Error) => e)
    const receta = ['FACEBOOK_PAGE_ACCESS_TOKEN', 'borrar la fila de social_tokens', "provider = 'facebook'", 'reiniciar']

    it('token que ya no sirve: Facebook no puede publicar, con la receta completa', async () => {
      mockFacebook.introspectToken.mockResolvedValue(
        introspection({ isValid: false, expiresAt: new Date('2027-01-18T15:00:00Z'), daysLeft: -3 }),
      )

      const err = await fallo()

      expect(err).toMatchObject({ name: 'ChannelAlertError', channel: 'Facebook', kind: 'blocked' })
      expect(err.message).toContain('su fecha de vencimiento era el 18 de enero de 2027')
      for (const paso of receta) expect(err.message).toContain(paso)
    })

    it('token por vencer: dice cuántos días quedan y hasta qué fecha', async () => {
      mockFacebook.introspectToken.mockResolvedValue(
        introspection({ expiresAt: new Date('2027-01-18T15:00:00Z'), daysLeft: 5 }),
      )

      const err = await fallo()

      expect(err).toMatchObject({ name: 'ChannelAlertError', channel: 'Facebook', kind: 'expiring', daysLeft: 5 })
      expect(err.message).toContain('vence en 5 días (el 18 de enero de 2027)')
      for (const paso of receta) expect(err.message).toContain(paso)
    })
  })
})
