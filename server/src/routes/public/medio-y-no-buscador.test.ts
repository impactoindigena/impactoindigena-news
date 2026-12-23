import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'

/**
 * Google News es un buscador, no un medio. La mayoría de las noticias llega por
 * él, y hasta el 23-dic-2026 estas salidas lo nombraban como si las hubiera
 * reporteado (B69). Una fila por salida pública que nombra al medio: la que se
 * agregue tiene que sumarse aquí.
 */

vi.mock('express-rate-limit', () => ({ default: () => (_req: any, _res: any, next: any) => next() }))

const mockPrisma = vi.hoisted(() => ({
  story: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
  ongoingCase: { findUnique: vi.fn() },
  spotlight: { findFirst: vi.fn() },
  issue: { findMany: vi.fn() },
  community: { findFirst: vi.fn() },
  storyBrandAssessment: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  disclosureClient: { findMany: vi.fn() },
  storyDisclosureDismissal: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
  $disconnect: vi.fn(),
}))
vi.mock('../../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('../../services/crawler.js', () => ({ crawlFeed: vi.fn(), crawlAllDueFeeds: vi.fn(), crawlUrl: vi.fn() }))
// El contraste muestra aparte los titulares de Google News: no son noticias nuestras.
vi.mock('../../services/rssParser.js', () => ({ parseFeed: vi.fn().mockResolvedValue({ items: [] }) }))
// La búsqueda pide un vector a OpenAI: aquí responde siempre la primera noticia.
vi.mock('../../services/embedding.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/embedding.js')>()),
  generateSearchEmbedding: vi.fn().mockResolvedValue([0.1]),
}))
vi.mock('../../lib/vectors.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/vectors.js')>()),
  searchByEmbedding: vi.fn().mockResolvedValue([{ id: 'de-la-busqueda' }]),
}))

const { default: app } = await import('../../app.js')

const issue = { name: 'Derechos', slug: 'derechos-indigenas' }
const noticia = (id: string, sourceUrl: string, feed: { title: string; displayTitle: string | null }) => ({
  id, slug: id, title: `Título ${id}`, titleLabel: null, sourceUrl, sourceTitle: 'Titular del medio',
  datePublished: new Date('2026-12-22T11:00:00Z'), dateCrawled: new Date('2026-12-22T09:00:00Z'), status: 'published',
  relevance: 5, emotionTag: 'calm', summary: 'Resumen.', quote: null, imageUrl: null, clusterId: 'c1', body: null,
  marketingBlurb: null as string | null, marketingBlurbEn: null as string | null, issue,
  feed: { id: 'f', ...feed, issue },
})

const BUSQUEDA = { title: 'Google News — Búsqueda Indígena', displayTitle: 'Google News' }
const NOTICIAS = [
  {
    ...noticia('de-la-busqueda', 'https://www.excelsior.com.mx/nacional/nota', BUSQUEDA),
    marketingBlurb: 'Google News informa que el gobierno restituye tierras al Pueblo Yaqui. Relevancia moderada: falta la entrega.',
    marketingBlurbEn: 'Google News reports that the government returns land to the Yaqui People. Moderate relevance: handover pending.',
  },
  noticia('con-nombre-propio', 'https://www.elpais.com/america/nota', BUSQUEDA),
  noticia('directa', 'https://ictnews.org/news/nota', { title: 'Indian Country Today', displayTitle: null }),
]
const MEDIOS = ['excelsior.com.mx', 'El País', 'Indian Country Today']

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.story.findMany.mockResolvedValue(NOTICIAS)
  // Con foto: sin ella la ficha sale a buscarla al medio.
  mockPrisma.story.findFirst.mockResolvedValue({ ...NOTICIAS[0], imageUrl: 'https://r2.test/foto.jpg' })
  mockPrisma.story.count.mockResolvedValue(NOTICIAS.length)
  mockPrisma.ongoingCase.findUnique.mockResolvedValue({
    id: 'k1', title: 'Caso', slug: 'caso', description: null, imageUrl: null, keywords: ['yaqui'], status: 'active',
  })
  mockPrisma.spotlight.findFirst.mockResolvedValue({ id: 'e1', label: 'Especial', startsAt: null, endsAt: null, keywords: ['yaqui'] })
  mockPrisma.issue.findMany.mockResolvedValue([])
  mockPrisma.disclosureClient.findMany.mockResolvedValue([])
  mockPrisma.storyDisclosureDismissal.findMany.mockResolvedValue([])
  mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
    const sql = strings.join('?')
    if (sql.includes('FROM communities')) return [{ id: 'v1', name: 'Yaqui', issue_ids: [], keywords: ['yaqui'] }]
    // Las relacionadas: primero la noticia de la ficha y después sus vecinas.
    if (sql.includes('ORDER BY s.embedding')) return [{ id: 'de-la-busqueda', title: 'T', title_label: null }]
    if (sql.includes('embedding IS NOT NULL')) return [{ id: 'nota', title: 'T', title_label: null }]
    return []
  })
})

describe('las salidas públicas nombran al medio y no a Google News', () => {
  const SALIDAS: [string, string, (cuerpo: any) => string[]][] = [
    ['el caso', '/api/cases/caso', (c) => c.stories.map((s: any) => s.source)],
    ['el especial de la portada', '/api/spotlight', (c) => c.stories.map((s: any) => s.source)],
    ['el contraste de fuentes', '/api/contrast', (c) => c.our.map((s: any) => s.sourceTitle)],
    ['los datos abiertos', '/api/opendata/stories', (c) => c.data.map((s: any) => s.source)],
    ['la cobertura de otros medios', '/api/stories/nota/cluster', (c) => c.sources.map((s: any) => s.feedTitle)],
  ]

  for (const [nombre, ruta, medios] of SALIDAS) {
    it(`${nombre} (${ruta})`, async () => {
      const res = await request(app).get(ruta)
      expect(res.status).toBe(200)
      expect(medios(res.body)).toEqual(MEDIOS)
      expect(JSON.stringify(res.body)).not.toContain('Google News')
      // Quien elige campos tiene que pedir la dirección de la nota: sin ella el
      // medio no se puede saber y volvería el buscador.
      const { select } = mockPrisma.story.findMany.mock.calls.at(-1)![0]
      if (select) expect(select.sourceUrl).toBe(true)
    })
  }
})

describe('el texto para compartir sale de la API sin «Google News informa que» y sin la nota (B73)', () => {
  const limpio = {
    marketingBlurb: 'El gobierno restituye tierras al Pueblo Yaqui.',
    marketingBlurbEn: 'The government returns land to the Yaqui People.',
  }

  it('en la ficha', async () => {
    const res = await request(app).get('/api/stories/de-la-busqueda')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject(limpio)
  })

  it('en la ficha, también si falta la tabla de cuerpos', async () => {
    mockPrisma.story.findFirst.mockRejectedValueOnce(Object.assign(new Error('no table'), { code: 'P2021' }))
    const res = await request(app).get('/api/stories/de-la-busqueda')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ...limpio, body: null })
  })

  it('en la lista', async () => {
    const res = await request(app).get('/api/stories')
    expect(res.status).toBe(200)
    expect(res.body.data[0]).toMatchObject(limpio)
  })

  it('en la búsqueda', async () => {
    const res = await request(app).get('/api/stories?search=yaqui')
    expect(res.status).toBe(200)
    expect(res.body.data[0]).toMatchObject(limpio)
  })

  it('en las relacionadas, la primera vez y desde la memoria', async () => {
    for (const vez of ['primera', 'desde la memoria']) {
      const res = await request(app).get('/api/stories/nota/related')
      expect(res.status, vez).toBe(200)
      expect(res.body[0], vez).toMatchObject(limpio)
    }
    // La segunda no volvió a buscar vecinas: salió de la memoria.
    const busquedas = mockPrisma.$queryRaw.mock.calls.filter(([sql]) => sql.join('?').includes('ORDER BY s.embedding'))
    expect(busquedas).toHaveLength(1)
  })

  it('en la vertical', async () => {
    const res = await request(app).get('/api/communities/yaqui/stories')
    expect(res.status).toBe(200)
    expect(res.body.data[0]).toMatchObject(limpio)
  })
})
