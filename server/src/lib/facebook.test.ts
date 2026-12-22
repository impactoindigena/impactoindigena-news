import { describe, it, expect, vi, beforeEach } from 'vitest'
import { META_GRAPH_VERSION } from './metaGraph.js'

const mockToken = vi.hoisted(() => ({
  getStoredToken: vi.fn(),
  saveToken: vi.fn(),
  recordTokenError: vi.fn(),
}))

vi.mock('./socialToken.js', () => mockToken)
vi.mock('./logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))
vi.mock('../config.js', () => ({
  config: {
    facebook: {
      accessToken: 'env-page-token',
      pageId: '1029',
      appId: 'app-de-prueba',
      appSecret: 'clave-de-prueba',
    },
  },
}))

const { createPagePost, getPostMetrics, introspectToken } = await import('./facebook.js')

const CON_VERSION = `https://graph.facebook.com/${META_GRAPH_VERSION}/`

/** Meta responde `payload` a lo que se le pida; devuelve el mock para mirar qué se pidió. */
function responder(payload: unknown) {
  const fetchMock = vi.fn(async (_input: unknown, _init?: { method?: string }) => ({
    ok: true,
    status: 200,
    json: async () => payload,
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  vi.clearAllMocks()
  mockToken.getStoredToken.mockResolvedValue(null)
})

// Las tres llamadas que Facebook hace con versión. Si una deja de usar la
// constante compartida, o cambia lo que pide, esto lo dice antes que Meta.
describe('la versión de la Graph API que pide Facebook', () => {
  it('publicar en la Página va a la versión fijada, por POST, con el texto y el enlace', async () => {
    const fetchMock = responder({ id: '1029_555' })

    const post = await createPagePost('Titular de prueba', 'https://impactoindigena.news/stories/nota')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [input, init] = fetchMock.mock.calls[0]
    const url = new URL(String(input))
    expect(String(input).startsWith(`${CON_VERSION}1029/feed?`)).toBe(true)
    expect(init?.method).toBe('POST')
    expect(url.searchParams.get('message')).toBe('Titular de prueba')
    expect(url.searchParams.get('link')).toBe('https://impactoindigena.news/stories/nota')
    expect(url.searchParams.get('access_token')).toBe('env-page-token')
    expect(post).toEqual({ id: '1029_555', permalink: 'https://www.facebook.com/1029/posts/555' })
  })

  it('las métricas de un post se leen en la misma versión, con los tres campos de siempre', async () => {
    const fetchMock = responder({
      likes: { summary: { total_count: 7 } },
      comments: { summary: { total_count: 2 } },
    })

    const metricas = await getPostMetrics('1029_555')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const input = String(fetchMock.mock.calls[0][0])
    expect(input.startsWith(`${CON_VERSION}1029_555?`)).toBe(true)
    expect(new URL(input).searchParams.get('fields')).toBe('likes.summary(true),comments.summary(true),shares')
    // `shares` no viene cuando nadie compartió: es cero, no un error.
    expect(metricas).toEqual({ likeCount: 7, commentCount: 2, shareCount: 0 })
  })

  it('revisar el token también: /debug_token en la misma versión, sobre el token que publica', async () => {
    // 40 días y una hora: el margen evita que el redondeo dependa del milisegundo.
    const vence = Math.floor(Date.now() / 1000) + 40 * 86_400 + 3_600
    const fetchMock = responder({ data: { is_valid: true, expires_at: vence, scopes: ['pages_manage_posts'] } })

    const estado = await introspectToken()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const input = String(fetchMock.mock.calls[0][0])
    expect(input.startsWith(`${CON_VERSION}debug_token?`)).toBe(true)
    expect(new URL(input).searchParams.get('input_token')).toBe('env-page-token')
    expect(estado).toMatchObject({ isValid: true, daysLeft: 40, scopes: ['pages_manage_posts'], source: 'env' })
  })
})
