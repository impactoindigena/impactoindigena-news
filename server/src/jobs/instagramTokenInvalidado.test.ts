import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// El 17-dic-2026, de punta a punta: el job real y la librería real, con solo la red
// y la base simuladas. `instagramRefreshToken.test.ts` simula la librería, así que
// no vería que las dos piezas dejen de calzar.

const mockToken = vi.hoisted(() => ({ getStoredToken: vi.fn(), saveToken: vi.fn(), recordTokenError: vi.fn() }))

vi.mock('../lib/socialToken.js', () => mockToken)
vi.mock('../lib/logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))
vi.mock('../config.js', () => ({
  config: {
    instagram: { accessToken: 'env-token', userId: '2626', tokenRefresh: { thresholdDays: 15, lifetimeDays: 60 } },
  },
}))

const { runInstagramRefreshToken } = await import('./instagramRefreshToken.js')

// Lo que Meta contestó ese día, copiado del error de los cuatro posts fallidos.
const TOKEN_INVALIDADO = {
  error: {
    message:
      'Error validating access token: The session has been invalidated because the user changed their password '
      + 'or Facebook has changed the session for security reasons.',
    type: 'OAuthException',
    code: 190,
    error_subcode: 0,
  },
}

describe('un token que Meta invalidó antes de su fecha (17-dic-2026)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    // La corrida de las 02:30 de Chile, con la fila tal como estaba.
    vi.setSystemTime(new Date('2026-12-17T05:30:00Z'))
    mockToken.getStoredToken.mockResolvedValue({
      accessToken: 'db-token',
      expiresAt: new Date('2027-02-10T08:30:00Z'),
      refreshedAt: new Date('2026-12-12T08:30:00Z'),
    })
    mockToken.recordTokenError.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('el job falla esa misma madrugada, aunque a la fecha le falten 55 días', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => TOKEN_INVALIDADO }))

    await expect(runInstagramRefreshToken()).rejects.toThrow(
      /Meta rechazó el token de Instagram, aunque por fecha le quedan 55 días.*session has been invalidated/,
    )
    expect(mockToken.recordTokenError).toHaveBeenCalledWith('instagram', expect.stringContaining('session has been invalidated'))
  })

  it('con el mismo registro y un token que Meta acepta, termina en verde sin renovar', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ username: 'impactoindigena.news', id: '2626' }) })
    vi.stubGlobal('fetch', fetchMock)

    await expect(runInstagramRefreshToken()).resolves.toBeUndefined()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mockToken.saveToken).not.toHaveBeenCalled()
    expect(mockToken.recordTokenError).not.toHaveBeenCalled()
  })
})
