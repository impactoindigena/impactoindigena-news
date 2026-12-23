import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * El medio de una nota que llegó por Google News suele nombrarse con su dominio
 * («excelsior.com.mx»). La librería de Bluesky convierte sola cualquier dominio en
 * un enlace a su portada, y el nuestro, que va a la nota, no llegaba a ponerse
 * (B69, 23-dic-2026). RichText es el real: detectar enlaces no sale a la red.
 */
const h = vi.hoisted(() => {
  process.env.BLUESKY_HANDLE = 'prueba.bsky.social'
  process.env.BLUESKY_APP_PASSWORD = 'clave-de-prueba'
  return { post: vi.fn() }
})
vi.mock('@atproto/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@atproto/api')>()),
  AtpAgent: class {
    login = vi.fn().mockResolvedValue({})
    post = h.post
  },
}))

const { createPost } = await import('./bluesky.js')

const NOTA = 'https://www.excelsior.com.mx/nacional/nota'
const tarjeta = { uri: 'https://impactoindigena.news/stories/x', title: 'T', description: 'D' }

/** Los enlaces del texto publicado: qué dice y adónde lleva cada uno. */
async function enlaces(texto: string, medio: string) {
  await createPost(texto, tarjeta, medio, NOTA)
  const { text, facets = [] } = h.post.mock.calls[0][0]
  const bytes = new TextEncoder().encode(text)
  return facets.map((f: any) => [new TextDecoder().decode(bytes.slice(f.index.byteStart, f.index.byteEnd)), f.features.map((x: any) => x.uri)])
}

beforeEach(() => {
  vi.clearAllMocks()
  h.post.mockResolvedValue({ uri: 'at://x', cid: 'c' })
})

describe('el enlace del medio en un post de Bluesky', () => {
  it('un medio nombrado por su dominio lleva a la nota y no a su portada', async () => {
    expect(await enlaces('Restitución.\nTerritorio | found on excelsior.com.mx', 'excelsior.com.mx')).toEqual([['excelsior.com.mx', [NOTA]]])
  })

  it('un medio con nombre propio también', async () => {
    expect(await enlaces('Restitución.\nTerritorio | found on El País', 'El País')).toEqual([['El País', [NOTA]]])
  })

  it('otro enlace del texto no se toca', async () => {
    expect(await enlaces('Ver onu.org\nfound on excelsior.com.mx', 'excelsior.com.mx')).toEqual([
      ['onu.org', ['https://onu.org']],
      ['excelsior.com.mx', [NOTA]],
    ])
  })
})
