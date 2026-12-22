import { describe, it, expect, vi, beforeEach } from 'vitest'

// A diferencia de extractor.test.ts, aquí corren jsdom y Readability de verdad:
// lo que se prueba es que la página se despeje ANTES de leerla (B61).
const mockAxiosGet = vi.hoisted(() => vi.fn())
vi.mock('axios', () => ({ default: { get: mockAxiosGet, post: vi.fn() } }))
vi.mock('node:dns/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:dns/promises')>()),
  lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}))

const mockDespejar = vi.hoisted(() => vi.fn())
vi.mock('../lib/despejarPagina.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/despejarPagina.js')>()
  mockDespejar.mockImplementation(real.despejarPagina)
  return { ...real, despejarPagina: mockDespejar }
})

const { extractContent, _resetApiState } = await import('./extractor.js')

const parrafos = Array.from({ length: 6 }, (_, i) => `<p>Lo que escribió el diario, párrafo ${i + 1}: la asamblea revisó el acuerdo y dejó por escrito los plazos y a las personas responsables.</p>`).join('')
const PAGINA = `<!doctype html><html><head><title>La asamblea aprobó el acuerdo</title></head><body>
  <article id="post-1" class="post"><h1>La asamblea aprobó el acuerdo</h1><div class="post-content">
    <div class="container-resumen-ia"><div id="resumen-ia" class="resumen-ia">${'El resumen automático no es el texto del diario. '.repeat(12)}<img src="/media/publicidad-del-resumen.jpg"></div></div>
    <div class="banners-contenido-nota-7053936">${parrafos}<img src="/media/asamblea.jpg"></div>
  </div></article></body></html>`

describe('extractContent despeja la página antes de leerla (B61)', () => {
  beforeEach(() => {
    mockAxiosGet.mockReset()
    mockAxiosGet.mockResolvedValue({ data: PAGINA })
    delete process.env.PIPFEED_API_KEY
    delete process.env.DIFFBOT_TOKEN
    _resetApiState()
  })

  it('guarda el artículo y sus fotos, no el resumen de IA del medio', async () => {
    const r = await extractContent('https://example.com/noticias/nota.shtml')
    expect(r?.method).toBe('readability')
    expect(r?.content).toContain('Lo que escribió el diario, párrafo 6')
    expect(r?.content).not.toContain('El resumen automático')
    expect(r?.imageUrls).toEqual(['https://example.com/media/asamblea.jpg'])
  })

  it('si despejar falla, extrae igual que antes en vez de perder la nota', async () => {
    mockDespejar.mockImplementationOnce(() => { throw new Error('una página rara') })
    const r = await extractContent('https://example.com/noticias/nota.shtml')
    expect(r?.method).toBe('readability')
    expect(r?.content.length).toBeGreaterThan(300)
  })
})
