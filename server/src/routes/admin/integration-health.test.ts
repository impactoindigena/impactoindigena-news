import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import { authHeader, TEST_API_KEY } from '../../test/helpers.js'

vi.mock('express-rate-limit', () => ({
  default: () => (_req: any, _res: any, next: any) => next(),
}))

const mockPrisma = vi.hoisted(() => ({
  feed: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  blueskyPost: { findFirst: vi.fn() },
  mastodonPost: { findFirst: vi.fn() },
  instagramPost: { findFirst: vi.fn() },
  twitterPost: { findFirst: vi.fn() },
  linkedInPost: { findFirst: vi.fn() },
  newsletterSend: { findFirst: vi.fn() },
  $disconnect: vi.fn(),
}))

vi.mock('../../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('../../services/communityReview.js', () => ({
  communitiesUnderReview: vi.fn().mockResolvedValue([]),
  communityReviewStats: vi.fn(),
}))
vi.mock('../../services/crawler.js', () => ({
  crawlFeed: vi.fn(),
  crawlAllDueFeeds: vi.fn(),
  crawlUrl: vi.fn(),
}))

process.env.PUBLIC_API_KEY = TEST_API_KEY

const { default: app } = await import('../../app.js')

// Los tres conteos de `feed` se distinguen por su filtro: activas, rastreadas en 24 h y con error.
function contar(activas: number, rastreadas: number, conError: number) {
  mockPrisma.feed.count.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    if ('lastCrawlError' in where) return conError
    if ('lastCrawledAt' in where) return rastreadas
    return activas
  })
}

describe('GET /api/admin/integration-health · errores de fuentes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.feed.findFirst.mockResolvedValue({ lastCrawledAt: new Date() })
    for (const m of [
      mockPrisma.blueskyPost,
      mockPrisma.mastodonPost,
      mockPrisma.instagramPost,
      mockPrisma.twitterPost,
      mockPrisma.linkedInPost,
      mockPrisma.newsletterSend,
    ]) {
      m.findFirst.mockResolvedValue(null)
    }
  })

  it('exige autenticación', async () => {
    const res = await request(app).get('/api/admin/integration-health')
    expect(res.status).toBe(401)
  })

  // El 18-dic el panel decía «5 errores recientes» y había 35: la lista se corta
  // en 5 y el número salía de su largo. El total tiene que salir de un conteo.
  it('informa el total real de errores aunque la lista venga cortada en 5', async () => {
    const cinco = [0, 1, 2, 3, 4].map((i) => ({
      id: `f${i}`,
      title: `Fuente ${i}`,
      lastCrawlError: 'ECONNABORTED',
      lastCrawlErrorAt: new Date(),
    }))
    mockPrisma.feed.findMany.mockResolvedValue(cinco)
    contar(110, 105, 35)

    const res = await request(app).get('/api/admin/integration-health').set(authHeader())

    expect(res.status).toBe(200)
    expect(res.body.feeds.recentErrors).toHaveLength(5)
    expect(res.body.feeds.recentErrorsTotal).toBe(35)
    expect(res.body.feeds.staleFeedsCount).toBe(5)
  })

  it('cuenta con el MISMO filtro que la lista, para que total y lista no se desfasen', async () => {
    mockPrisma.feed.findMany.mockResolvedValue([])
    contar(110, 110, 0)

    await request(app).get('/api/admin/integration-health').set(authHeader())

    const filtroDeLaLista = mockPrisma.feed.findMany.mock.calls[0][0].where
    const filtrosDeConteo = mockPrisma.feed.count.mock.calls.map((c) => c[0].where)
    expect(filtrosDeConteo).toContainEqual(filtroDeLaLista)
  })

  it('sin errores informa total 0', async () => {
    mockPrisma.feed.findMany.mockResolvedValue([])
    contar(110, 110, 0)

    const res = await request(app).get('/api/admin/integration-health').set(authHeader())

    expect(res.body.feeds.recentErrors).toEqual([])
    expect(res.body.feeds.recentErrorsTotal).toBe(0)
  })
})
