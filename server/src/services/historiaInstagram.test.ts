import { describe, it, expect, vi, beforeEach } from 'vitest'

// El logo se baja del sitio: en los tests no hay red, y la historia sale sin él.
vi.mock('@napi-rs/canvas', async (importOriginal) => {
  const real = await importOriginal<typeof import('@napi-rs/canvas')>()
  return { ...real, loadImage: vi.fn().mockRejectedValue(new Error('sin red en los tests')) }
})

vi.mock('../lib/prisma.js', () => ({ default: {} }))

const mockLLM = vi.hoisted(() => ({ invoke: vi.fn(), withStructuredOutput: vi.fn() }))
vi.mock('./llm.js', () => ({
  getLLMByTier: () => ({ withStructuredOutput: mockLLM.withStructuredOutput }),
  rateLimitDelay: vi.fn().mockResolvedValue(undefined),
}))

// La foto: la og:image del original y su descarga por la guardia SSRF.
const mockOgImage = vi.hoisted(() => vi.fn())
vi.mock('../lib/extract-og-image.js', () => ({ fetchOgImage: mockOgImage }))
const mockFoto = vi.hoisted(() => vi.fn())
vi.mock('../lib/loadRemoteImage.js', () => ({ loadRemoteImage: mockFoto }))

const { armarHistoria, esColumnaDeOpinion, HistoriaRechazada } = await import('./historiaInstagram.js')
const { StoryCarouselError } = await import('./storyCarousel.js')

const ORIGINAL = [
  'La comunidad mapuche Txokin Pehuen, de Curarrehue, presentó este martes su plan de manejo del bosque nativo ante la Corporación Nacional Forestal.',
  'El plan abarca 320 hectáreas y prioriza la recolección de piñones, la protección de las vertientes y la restauración de las laderas quemadas.',
  'La Corporación Nacional Forestal informó que revisará el documento durante noviembre y que su aprobación permitiría postular a fondos de restauración.',
].join(' ').repeat(4)

function entrada(extra: Record<string, unknown> = {}) {
  return {
    sourceUrl: 'https://www.biobiochile.cl/noticias/2026/10/21/plan-bosque.shtml',
    sourceTitle: 'Comunidad de Curarrehue presenta plan para su bosque',
    sourceContent: ORIGINAL,
    sourceAuthor: null,
    sourceDatePublished: new Date('2026-10-21T15:00:00Z'),
    feedName: 'BioBioChile',
    tema: 'Territorio y Tierras',
    ...extra,
  }
}

const FIEL = { titulo: 'La comunidad presenta su plan para el bosque nativo', texto: 'El plan abarca 320 hectáreas y la Corporación Nacional Forestal revisará el documento durante noviembre.', comunicadoDe: null }

function elModeloDevuelve(...respuestas: Array<Record<string, unknown> | null>) {
  respuestas.forEach((parsed, i) => {
    mockLLM.invoke.mockResolvedValueOnce({ raw: { usage_metadata: { input_tokens: 100, output_tokens: 20 } }, parsed })
    void i
  })
  mockLLM.withStructuredOutput.mockReturnValue({ invoke: mockLLM.invoke })
}

describe('esColumnaDeOpinion', () => {
  it('lo marca la sección en la dirección', () => {
    expect(esColumnaDeOpinion('https://ictnews.org/opinion/senator-schatz-has-failed')).toBe(true)
    expect(esColumnaDeOpinion('https://heraldodemexico.com.mx/opinion/2026/11/11/mexico-pluricultural')).toBe(true)
    expect(esColumnaDeOpinion('https://www.example.cl/columnas/autor/titulo')).toBe(true)
    expect(esColumnaDeOpinion('https://www.example.cl/editoriales/titulo')).toBe(true)
  })

  it('lo marca la firma de sección', () => {
    expect(esColumnaDeOpinion('https://ictnews.org/news/x', 'ICT Opinion')).toBe(true)
    expect(esColumnaDeOpinion('https://example.cl/n/x', 'Opinión')).toBe(true)
  })

  it('una nota normal no es opinión, ni por la palabra dentro de otra ruta', () => {
    expect(esColumnaDeOpinion('https://news.mongabay.com/2026/12/lizard-finds-protection', 'Antonio Paz Cardona')).toBe(false)
    expect(esColumnaDeOpinion('https://www.example.cl/noticias/la-opinion-publica-rechaza-el-proyecto')).toBe(false)
    expect(esColumnaDeOpinion('no es una url', null)).toBe(false)
  })
})

describe('armarHistoria', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockOgImage.mockResolvedValue(null)
  })

  it('arma una historia desde el original: JPEG, texto, atribución y tokens', async () => {
    elModeloDevuelve(FIEL)
    const h = await armarHistoria(entrada())
    expect(h.intentos).toBe(1)
    expect(h.imagen[0]).toBe(0xff)
    expect(h.lamina.titulo).toMatch(/plan para el bosque/)
    expect(h.atribucion.medio).toMatch(/BioB/i)
    expect(h.conFoto).toBe(false)
    expect(h.esOpinion).toBe(false)
    expect(h.tokens).toEqual({ entrada: 100, salida: 20 })
  })

  it('le manda al modelo el ORIGINAL, no un resumen', async () => {
    elModeloDevuelve(FIEL)
    await armarHistoria(entrada({ summary: 'RESUMEN DE VOCES QUE NO DEBE USARSE' }))
    const prompt = mockLLM.invoke.mock.calls[0][0][0].content as string
    expect(prompt).toContain('Txokin Pehuen')
    expect(prompt).not.toContain('RESUMEN DE VOCES')
  })

  it('una cifra que el original no trae rechaza el intento, y el segundo recibe el motivo', async () => {
    elModeloDevuelve({ ...FIEL, texto: 'El plan abarca 999 hectáreas y la Corporación Nacional Forestal lo revisará en noviembre.' }, FIEL)
    const h = await armarHistoria(entrada())
    expect(h.intentos).toBe(2)
    const segundo = mockLLM.invoke.mock.calls[1][0][0].content as string
    expect(segundo).toMatch(/CORRECCIONES[\s\S]*999/)
    expect(h.lamina.texto).not.toMatch(/999/)
  })

  it('una cita que el original no trae, un pueblo que no nombra o «indígena» sin respaldo también rechazan', async () => {
    elModeloDevuelve(
      { ...FIEL, texto: 'La comunidad dijo: «Este bosque es nuestro hogar ancestral» ante la Corporación Nacional Forestal.' },
      { ...FIEL, texto: 'La comunidad aymara presentó su plan ante la Corporación Nacional Forestal.' },
      FIEL,
    )
    const h = await armarHistoria(entrada())
    expect(h.intentos).toBe(3)
  })

  it('si ningún intento pasa los candados, se rechaza y dice por qué: no sale una historia a medias', async () => {
    elModeloDevuelve(
      { ...FIEL, texto: 'Son 111 hectáreas.' }, { ...FIEL, texto: 'Son 222 hectáreas.' }, { ...FIEL, texto: 'Son 333 hectáreas.' },
    )
    const e = await armarHistoria(entrada()).catch((err) => err)
    expect(e).toBeInstanceOf(HistoriaRechazada)
    expect(e.intentos).toBe(3)
    expect(e.message).toMatch(/no pasó los candados en 3 intentos/i)
    expect(e.avisos.length).toBeGreaterThan(0)
  })

  it('si el modelo no devuelve el formato pedido, reintenta', async () => {
    elModeloDevuelve(null, FIEL)
    const h = await armarHistoria(entrada())
    expect(h.intentos).toBe(2)
  })

  it('un original de menos de 1200 caracteres no alcanza: suele ser la bajada de un feed', async () => {
    await expect(armarHistoria(entrada({ sourceContent: 'Solo una bajada.' }))).rejects.toBeInstanceOf(StoryCarouselError)
    expect(mockLLM.invoke).not.toHaveBeenCalled()
  })

  it('una dirección de Google News no se sabe de qué medio es: no se atribuye', async () => {
    await expect(armarHistoria(entrada({ sourceUrl: 'https://news.google.com/rss/articles/abc' }))).rejects.toBeInstanceOf(StoryCarouselError)
  })

  it('una columna de opinión se marca como tal y «ICT Opinion» no se firma como autor', async () => {
    elModeloDevuelve(FIEL)
    const h = await armarHistoria(entrada({ sourceUrl: 'https://ictnews.org/opinion/senator-schatz', sourceAuthor: 'ICT Opinion', feedName: 'Indian Country Today' }))
    expect(h.esOpinion).toBe(true)
    expect(h.atribucion.autor).toBeNull()
    const prompt = mockLLM.invoke.mock.calls[0][0][0].content as string
    expect(prompt).toMatch(/<OPINION>/)
  })

  it('la foto es del medio o no hay foto: sin og:image la historia sale sin foto', async () => {
    elModeloDevuelve(FIEL)
    mockOgImage.mockResolvedValue(null)
    const h = await armarHistoria(entrada())
    expect(h.conFoto).toBe(false)
    expect(mockFoto).not.toHaveBeenCalled()
  })

  it('las correcciones de quien revisó van al modelo desde el primer intento y se conservan en los siguientes', async () => {
    elModeloDevuelve({ ...FIEL, texto: 'El plan abarca 999 hectáreas y la Corporación Nacional Forestal lo revisará en noviembre.' }, FIEL)
    await armarHistoria(entrada({ correcciones: ['No digas «vocera»: es la coordinadora de proyectos de salud'] }))
    const primero = mockLLM.invoke.mock.calls[0][0][0].content as string
    const segundo = mockLLM.invoke.mock.calls[1][0][0].content as string
    expect(primero).toMatch(/<CORRECCIONES>[\s\S]*vocera/)
    expect(segundo).toMatch(/vocera/)
    expect(segundo).toMatch(/999/)
  })

  it('sin correcciones de revisión, el primer intento va sin el bloque', async () => {
    elModeloDevuelve(FIEL)
    await armarHistoria(entrada())
    expect(mockLLM.invoke.mock.calls[0][0][0].content as string).not.toMatch(/<CORRECCIONES>/)
  })

  it('esOpinion fuerza la marca cuando la dirección no lo dice, y no se firma como noticia', async () => {
    elModeloDevuelve(FIEL)
    const h = await armarHistoria(entrada({ esOpinion: true }))
    expect(h.esOpinion).toBe(true)
    expect(mockLLM.invoke.mock.calls[0][0][0].content as string).toMatch(/<OPINION>/)
  })

  it('sinFoto deja la historia sin foto aunque el medio tenga og:image', async () => {
    elModeloDevuelve(FIEL)
    mockOgImage.mockResolvedValue('https://example.com/logo-generico.png')
    const h = await armarHistoria(entrada({ sinFoto: true }))
    expect(h.conFoto).toBe(false)
    expect(mockOgImage).not.toHaveBeenCalled()
    expect(mockFoto).not.toHaveBeenCalled()
  })

  it('el aviso de independencia (regla 2) se dibuja sin quitarle espacio al texto', async () => {
    elModeloDevuelve(FIEL)
    const h = await armarHistoria(entrada({ aviso: { verticals: ['legal'], current: true, plural: false } }))
    expect(h.intentos).toBe(1)
  })

  // Va al final a propósito: `elModeloDevuelve` encola respuestas con `mockResolvedValueOnce`
  // y, si esta prueba fallara con la segunda sin consumir, la sobrante se le colaría a la
  // prueba siguiente. Al final del bloque no hay una siguiente.
  it('una historia que abre con el medio de sujeto rechaza el intento, y el segundo recibe el motivo', async () => {
    elModeloDevuelve({ ...FIEL, texto: 'Impacto Indígena News cuenta que la Corporación Nacional Forestal revisará el plan durante noviembre.' }, FIEL)
    const h = await armarHistoria(entrada())
    expect(h.intentos).toBe(2)
    const segundo = mockLLM.invoke.mock.calls[1][0][0].content as string
    expect(segundo).toMatch(/CORRECCIONES[\s\S]*abre con el medio de sujeto/)
    expect(h.lamina.texto).not.toMatch(/Impacto Indígena News/)
  })
})
