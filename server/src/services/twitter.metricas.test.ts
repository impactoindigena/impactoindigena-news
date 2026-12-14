/**
 * 13-dic-2026 (11A17). `updateMetrics()` de X tenía fijos los 7 días de ventana y
 * `TWITTER_METRICS_MAX_AGE_DAYS` existía en config y en `.env.sample` sin que nadie
 * la leyera: quien la cambiaba no veía ningún efecto. Los otros cinco canales ya
 * la leen de su config. Con el valor por defecto nada cambia.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockPrisma = vi.hoisted(() => ({
  twitterPost: { findMany: vi.fn(), update: vi.fn() },
}))
const mockTwitter = vi.hoisted(() => ({
  createTweet: vi.fn(),
  getTweetMetrics: vi.fn(),
  isTwitterConfigured: vi.fn(() => true),
}))

vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('../lib/twitter.js', () => mockTwitter)
vi.mock('./avisoClientes.js', () => ({ lineaDeAvisoParaPublicar: vi.fn(async () => null) }))

const { updateMetrics } = await import('./twitter.js')
const { config } = await import('../config.js')

const AHORA = new Date('2026-12-13T12:00:00.000Z')
const DIA = 24 * 60 * 60 * 1000
const maxAgeOriginal = config.twitter.metrics.maxAgeDays

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(AHORA)
  mockTwitter.isTwitterConfigured.mockReturnValue(true)
  mockPrisma.twitterPost.findMany.mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
  config.twitter.metrics.maxAgeDays = maxAgeOriginal
})

/** El corte que `updateMetrics` le pasó a la consulta: `publishedAt >= corte`. */
function corteUsado(): Date {
  const where = mockPrisma.twitterPost.findMany.mock.calls[0][0].where
  return where.publishedAt.gte as Date
}

describe('X · ventana de las métricas', () => {
  it('por defecto son 7 días, como antes', async () => {
    expect(maxAgeOriginal).toBe(7)
    await updateMetrics()
    expect(AHORA.getTime() - corteUsado().getTime()).toBe(7 * DIA)
  })

  it('TWITTER_METRICS_MAX_AGE_DAYS cambia la ventana', async () => {
    config.twitter.metrics.maxAgeDays = 30
    await updateMetrics()
    expect(AHORA.getTime() - corteUsado().getTime()).toBe(30 * DIA)
  })

  it('solo mira tuits publicados y con id', async () => {
    await updateMetrics()
    const where = mockPrisma.twitterPost.findMany.mock.calls[0][0].where
    expect(where.status).toBe('published')
    expect(where.tweetId).toEqual({ not: null })
  })

  it('sin credenciales no consulta nada', async () => {
    mockTwitter.isTwitterConfigured.mockReturnValue(false)
    await updateMetrics()
    expect(mockPrisma.twitterPost.findMany).not.toHaveBeenCalled()
  })
})
