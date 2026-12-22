import { describe, it, expect, vi, beforeEach } from 'vitest'

// La clase real vive en lib/instagram.js, pero ese módulo está mockeado acá.
// Se define en el mock para que el `instanceof` del servicio compare contra la
// misma clase que el test lanza.
class InstagramAuthError extends Error {
  code: number
  constructor(message: string, code: number) {
    super(message)
    this.name = 'InstagramAuthError'
    this.code = code
  }
}

// Ídem para el post que la Graph API no deja leer (code 100 / subcode 33).
class InstagramMediaUnavailableError extends Error {
  code: number
  subcode: number
  constructor(message: string, code: number, subcode: number) {
    super(message)
    this.name = 'InstagramMediaUnavailableError'
    this.code = code
    this.subcode = subcode
  }
}

const mockLib = vi.hoisted(() => ({
  createCarouselPost: vi.fn(),
  createSingleImagePost: vi.fn(),
  getPostMetrics: vi.fn(),
  isInstagramConfigured: vi.fn(() => true),
}))

const mockPrisma = vi.hoisted(() => ({
  story: { findUnique: vi.fn() },
  instagramPost: {
    findMany: vi.fn(), update: vi.fn(), findUnique: vi.fn(),
    findFirst: vi.fn(), create: vi.fn(), delete: vi.fn(),
  },
}))

// El carrusel desde el original se prueba en storyCarousel.test.ts; acá se
// simula, y se conservan los ayudantes reales (nombre de las láminas, error).
const mockCarrusel = vi.hoisted(() => ({
  buildStoryCarouselForSocial: vi.fn(),
  subirCarrusel: vi.fn(),
}))

const mockLLM = vi.hoisted(() => ({ invoke: vi.fn() }))

// Regla 2: por defecto ninguna nota menciona a un cliente.
const mockAviso = vi.hoisted(() => ({ avisoParaPublicar: vi.fn(async () => null as unknown) }))
vi.mock('./avisoClientes.js', () => mockAviso)

// El correo de post incompleto (B49) se prueba en lib/notify.test.ts. Va envuelto en
// una función async propia porque vitest atiende los rechazos de un `vi.fn`: sin la
// envoltura, un rechazo que el servicio dejara suelto pasaría inadvertido.
const mockNotify = vi.hoisted(() => ({ notifyIncompleteInstagramPost: vi.fn(async (_post: unknown) => {}) }))
vi.mock('../lib/notify.js', () => ({
  notifyIncompleteInstagramPost: async (post: unknown) => mockNotify.notifyIncompleteInstagramPost(post),
}))

vi.mock('../lib/instagram.js', () => ({ ...mockLib, InstagramAuthError, InstagramMediaUnavailableError }))
vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('../lib/logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))
vi.mock('./storyCarousel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./storyCarousel.js')>()),
  ...mockCarrusel,
}))
vi.mock('./llm.js', () => ({
  getMediumLLM: () => ({ withStructuredOutput: () => ({ invoke: mockLLM.invoke }) }),
  rateLimitDelay: vi.fn(),
}))
vi.mock('../prompts/instagram.js', () => ({ buildInstagramCaptionPrompt: vi.fn(() => 'PROMPT') }))
vi.mock('../config.js', () => ({
  config: {
    instagram: { metrics: { maxAgeDays: 30 }, generatingStaleMinutes: 60 },
    r2: { endpoint: 'https://r2.test', accessKeyId: 'k', secretAccessKey: 's', publicUrl: 'https://pub.r2.test' },
  },
}))

const { updateMetrics, updateDraft, generateDraft, publishPost, pieConAtribucion, cuerpoDelPie } = await import('./instagram.js')
const { buildInstagramCaptionPrompt } = await import('../prompts/instagram.js')
const { StoryCarouselError } = await import('./storyCarousel.js')

const posts = [
  { id: 'a', instagramPostId: '1791', status: 'published' },
  { id: 'b', instagramPostId: '1792', status: 'published' },
  { id: 'c', instagramPostId: '1793', status: 'published' },
]

describe('updateMetrics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockLib.isInstagramConfigured.mockReturnValue(true)
    mockPrisma.instagramPost.findMany.mockResolvedValue(posts)
    mockPrisma.instagramPost.update.mockResolvedValue({})
  })

  // Regresión de la caída de julio de 2026. El bucle se tragaba el error de cada
  // post, el job terminaba "con éxito" y el scheduler nunca alertaba: 12 días
  // caído en silencio y 1956 llamadas inútiles a la API.
  it('aborts on the first dead-token error instead of hitting every post', async () => {
    mockLib.getPostMetrics.mockRejectedValue(
      new InstagramAuthError('Error validating access token: Session has expired', 190),
    )

    await expect(updateMetrics()).rejects.toThrow(InstagramAuthError)
    expect(mockLib.getPostMetrics).toHaveBeenCalledTimes(1)
  })

  it('keeps going when a single post fails for a non-auth reason', async () => {
    mockLib.getPostMetrics
      .mockRejectedValueOnce(new Error('Media ID is not available'))
      .mockResolvedValue({ likeCount: 7, commentCount: 2 })

    await updateMetrics()

    expect(mockLib.getPostMetrics).toHaveBeenCalledTimes(3)
    expect(mockPrisma.instagramPost.update).toHaveBeenCalledTimes(2)
  })

  // 11B30. Siete posts fallaban en cada corrida con code 100 / subcode 33. No es
  // un fallo del job ni del token: ese post ya no se puede leer (borrado o sin
  // permiso: el mensaje de Meta no distingue). Se informa aparte, no cuenta como
  // «failed» y los demás posts siguen.
  it('un post que Instagram no deja leer no corta el ciclo ni cuenta como fallo', async () => {
    mockLib.getPostMetrics
      .mockRejectedValueOnce(new InstagramMediaUnavailableError('does not exist, cannot be loaded due to missing permissions', 100, 33))
      .mockResolvedValue({ likeCount: 7, commentCount: 2 })

    const resumen = await updateMetrics()

    expect(mockLib.getPostMetrics).toHaveBeenCalledTimes(3)
    expect(mockPrisma.instagramPost.update).toHaveBeenCalledTimes(2)
    expect(resumen).toEqual({ updated: 2, failed: 0, unavailable: 1 })
  })

  it('separa los posts no legibles de los fallos de otra causa', async () => {
    mockLib.getPostMetrics
      .mockRejectedValueOnce(new InstagramMediaUnavailableError('x', 100, 33))
      .mockRejectedValueOnce(new Error('Instagram metrics error: timeout'))
      .mockResolvedValueOnce({ likeCount: 1, commentCount: 0 })

    const resumen = await updateMetrics()

    expect(resumen).toEqual({ updated: 1, failed: 1, unavailable: 1 })
  })

  it('devuelve ceros cuando no hay posts que actualizar', async () => {
    mockPrisma.instagramPost.findMany.mockResolvedValue([])

    expect(await updateMetrics()).toEqual({ updated: 0, failed: 0, unavailable: 0 })
    expect(mockLib.getPostMetrics).not.toHaveBeenCalled()
  })

  it('writes the metrics it fetches', async () => {
    mockLib.getPostMetrics.mockResolvedValue({ likeCount: 12, commentCount: 3 })

    await updateMetrics()

    expect(mockPrisma.instagramPost.update).toHaveBeenCalledTimes(3)
    expect(mockPrisma.instagramPost.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'a' },
        data: expect.objectContaining({ likeCount: 12, commentCount: 3 }),
      }),
    )
  })
})

describe('updateDraft', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.instagramPost.update.mockResolvedValue({})
  })

  // Regresión: publishPost acepta 'failed' para reintentar, pero updateDraft solo
  // aceptaba 'draft'. El panel guarda el caption antes de publicar, así que editar
  // un post fallido devolvía 400 y la publicación nunca corría. Se vio en vivo el
  // 30-jul-2026: dos PUT con 400 seguidos, cero intentos de publicación.
  it('allows editing a failed post so it can be retried', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue({ id: 'x', status: 'failed' })

    await updateDraft('x', 'caption corregido')

    expect(mockPrisma.instagramPost.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'x' }, data: { caption: 'caption corregido' } }),
    )
  })

  it('still allows editing a draft', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue({ id: 'y', status: 'draft' })

    await updateDraft('y', 'otro caption')

    expect(mockPrisma.instagramPost.update).toHaveBeenCalledTimes(1)
  })

  it('refuses to edit an already published post', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue({ id: 'z', status: 'published' })

    await expect(updateDraft('z', 'no')).rejects.toThrow('Can only edit draft posts')
    expect(mockPrisma.instagramPost.update).not.toHaveBeenCalled()
  })

  it('ignores captions for posts that do not exist', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(null)

    await expect(updateDraft('nope', 'x')).rejects.toThrow('Post not found')
  })
})

describe('updateMetrics (writes)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockLib.isInstagramConfigured.mockReturnValue(true)
    mockPrisma.instagramPost.findMany.mockResolvedValue(posts)
    mockPrisma.instagramPost.update.mockResolvedValue({})
  })

  it('writes the metrics it fetches (regression guard)', async () => {
    mockLib.getPostMetrics.mockResolvedValue({ likeCount: 12, commentCount: 3 })

    await updateMetrics()

    expect(mockPrisma.instagramPost.update).toHaveBeenCalledTimes(3)
    expect(mockPrisma.instagramPost.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'a' },
        data: expect.objectContaining({ likeCount: 12, commentCount: 3 }),
      }),
    )
  })
})

// ---------------------------------------------------------------------------
// Desde el 25-oct-2026: el carrusel y el pie salen del artículo original
// ---------------------------------------------------------------------------

const ORIGINAL = 'El Lof Juan Currin, comunidad mapuche de Temuco, enfrenta una orden de desalojo. Radio Kurruf reporteó la declaración del lonkopalife.'
// Un pie de verdad: pasa de las 40 palabras que exige `revisarCuerpoDelPie` y es fiel
// al ORIGINAL (no nombra a otro pueblo, no cita, no atribuye identidad). Las pruebas
// de abajo usaban frases sueltas («El Lof Juan Currin resiste.»), y con el candado de
// pie sin contenido (18-dic-2026) ese candado tapaba al que cada prueba quería ver.
const CUERPO_FIEL = 'El Lof Juan Currin, comunidad mapuche de Temuco, enfrenta una orden de desalojo y la comunidad lo denuncia. A mi juicio, lo que está en juego es quién decide sobre un territorio habitado, y no solo un trámite administrativo. Radio Kurruf reporteó la declaración del lonkopalife, que pide ser escuchado antes de que se ejecute la medida.'
const LAMINAS_NUEVAS = [
  'https://pub.r2.test/social/s1-original-01-1.jpg',
  'https://pub.r2.test/social/s1-original-02-1.jpg',
]

function noticia() {
  return {
    id: 's1',
    title: 'Mapuches enfrentan desalojo',
    slug: 'mapuches-enfrentan-desalojo',
    sourceTitle: 'Lof Juan Currin enfrenta una nueva orden de desalojo',
    sourceContent: ORIGINAL,
    summary: 'RESUMEN DE VOCES QUE NO DEBE USARSE',
    relevanceReasons: '- **Uno:** dos\nlimitingFactors',
    feed: { url: 'https://radiokurruf.org/feed', title: 'Radio Kurruf' },
    issue: { name: 'Territorio' },
  }
}

function carrusel() {
  return {
    imagenes: [Buffer.from('a'), Buffer.from('b')],
    laminas: [],
    atribucion: { medio: 'Radio Kurruf', autor: null, fecha: null, tituloOriginal: 'x', dominio: 'radiokurruf.org' },
    original: ORIGINAL,
    originalParaElModelo: ORIGINAL,
  }
}

/** El último `update` del post, que es el estado en que quedó. */
function estadoFinal() {
  const llamadas = mockPrisma.instagramPost.update.mock.calls
  return llamadas[llamadas.length - 1][0].data
}

describe('generateDraft desde el artículo original', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.story.findUnique.mockResolvedValue(noticia())
    mockPrisma.instagramPost.findFirst.mockResolvedValue(null)
    mockPrisma.instagramPost.create.mockResolvedValue({ id: 'p1', status: 'generating' })
    mockPrisma.instagramPost.update.mockResolvedValue({})
    mockPrisma.instagramPost.findUnique.mockResolvedValue({ id: 'p1', status: 'draft' })
    mockCarrusel.buildStoryCarouselForSocial.mockResolvedValue(carrusel())
    mockCarrusel.subirCarrusel.mockResolvedValue(LAMINAS_NUEVAS)
    mockLLM.invoke.mockResolvedValue({ caption: `${CUERPO_FIEL}\n\n#PueblosIndígenas #Mapuche` })
  })

  it('arma el pie desde el original, nombra al medio y sube las láminas', async () => {
    await generateDraft('s1', { esperar: true })

    expect(buildInstagramCaptionPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sourceContent: ORIGINAL,
      publisher: 'Radio Kurruf',
    }))
    // Nada del resumen ni de las razones que escribe la IA de Voces.
    const entrada = vi.mocked(buildInstagramCaptionPrompt).mock.calls[0][0] as unknown as Record<string, unknown>
    expect(Object.keys(entrada)).not.toEqual(expect.arrayContaining(['summary']))
    expect(Object.keys(entrada)).not.toEqual(expect.arrayContaining(['relevanceReasons']))

    const fin = estadoFinal()
    expect(fin.status).toBe('draft')
    expect(fin.slideUrls).toEqual(LAMINAS_NUEVAS)
    expect(fin.caption).toContain('Reporteó: Radio Kurruf')
    expect(fin.caption).toContain('https://impactoindigena.news/stories/mapuches-enfrentan-desalojo')
  })

  // El job publica en la misma corrida: antes recibía un registro en
  // `generating` y fallaba con «Can only publish draft posts».
  it('con esperar, devuelve el post ya terminado', async () => {
    const post = await generateDraft('s1', { esperar: true })

    expect(post.status).toBe('draft')
    expect(mockPrisma.instagramPost.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'p1' } }))
  })

  it('sin esperar (el panel), devuelve el registro en generating', async () => {
    const post = await generateDraft('s1')

    expect(post.status).toBe('generating')
  })

  it('si el carrusel no pasa los candados, queda rechazado y no se sube nada', async () => {
    mockCarrusel.buildStoryCarouselForSocial.mockRejectedValue(new StoryCarouselError(
      'El texto del carrusel no pasó los candados.',
      [{ lamina: 2, tipo: 'cifra', mensaje: 'La cifra «2024» no aparece en el artículo original.' }],
    ))

    await generateDraft('s1', { esperar: true })

    const fin = estadoFinal()
    expect(fin.status).toBe('rejected')
    expect(fin.error).toContain('«2024»')
    expect(mockLLM.invoke).not.toHaveBeenCalled()
    expect(mockCarrusel.subirCarrusel).not.toHaveBeenCalled()
  })

  it('si el pie atribuye un pueblo que el original no nombra, queda rechazado', async () => {
    mockLLM.invoke.mockResolvedValue({ caption: `${CUERPO_FIEL}\n\n#PueblosIndígenas #Aymara` })

    await generateDraft('s1', { esperar: true })

    const fin = estadoFinal()
    expect(fin.status).toBe('rejected')
    expect(fin.error).toMatch(/^Pie: .*aymara/)
    expect(mockCarrusel.subirCarrusel).not.toHaveBeenCalled()
  })

  // 18-dic-2026. El modelo contestó como en una conversación en vez de escribir el
  // pie: una frase sobre «el texto que compartí arriba». Pasaba los candados de
  // fidelidad (no dice nada que revisar) y el auto-post, que genera y publica en la
  // misma corrida, lo habría subido con la firma del medio.
  it('un pie sin contenido (el del 18-dic) queda rechazado y no sube las láminas', async () => {
    mockLLM.invoke.mockResolvedValue({ caption: 'Pero hay un detalle importante en el texto que compartí arriba.' })

    await generateDraft('s1', { esperar: true })

    const fin = estadoFinal()
    expect(fin.status).toBe('rejected')
    expect(fin.error).toMatch(/^Pie: El pie tiene \d+ palabras de texto/)
    expect(mockCarrusel.subirCarrusel).not.toHaveBeenCalled()
  })

  // Al cambiar de generador quedaron borradores armados con el resumen de IA
  // esperando en la base (el 25-oct, uno de los Ngäbe). No se publican: se rehacen.
  it('descarta un borrador del carrusel anterior y lo rehace desde el original', async () => {
    mockPrisma.instagramPost.findFirst.mockResolvedValue({
      id: 'viejo', status: 'draft', slideUrls: ['https://pub.r2.test/social/s1-slide1-1792832458341.jpg'],
    })

    await generateDraft('s1', { esperar: true })

    expect(mockPrisma.instagramPost.delete).toHaveBeenCalledWith({ where: { id: 'viejo' } })
    expect(mockPrisma.instagramPost.create).toHaveBeenCalled()
  })

  it('reabre tal cual un borrador ya armado desde el original', async () => {
    const existente = { id: 'nuevo', status: 'draft', slideUrls: LAMINAS_NUEVAS }
    mockPrisma.instagramPost.findFirst.mockResolvedValue(existente)

    const post = await generateDraft('s1', { esperar: true })

    expect(post).toBe(existente)
    expect(mockPrisma.instagramPost.create).not.toHaveBeenCalled()
  })

  // Un reinicio del servidor a mitad del armado deja el registro en
  // `generating` para siempre. Antes se devolvía tal cual en cada corrida.
  it('rehace un borrador colgado en generating hace más del tope', async () => {
    const haceDosHoras = new Date(Date.now() - 2 * 60 * 60_000)
    mockPrisma.instagramPost.findFirst.mockResolvedValue({
      id: 'colgado', status: 'generating', slideUrls: [], createdAt: haceDosHoras, updatedAt: haceDosHoras,
    })

    const post = await generateDraft('s1', { esperar: true })

    expect(mockPrisma.instagramPost.delete).toHaveBeenCalledWith({ where: { id: 'colgado' } })
    expect(mockPrisma.instagramPost.create).toHaveBeenCalled()
    expect(post.status).toBe('draft')
  })

  it('deja en paz un borrador que se está armando ahora', async () => {
    const recien = new Date(Date.now() - 2 * 60_000)
    const existente = { id: 'en-curso', status: 'generating', slideUrls: [], createdAt: recien, updatedAt: recien }
    mockPrisma.instagramPost.findFirst.mockResolvedValue(existente)

    const post = await generateDraft('s1', { esperar: true })

    expect(post).toBe(existente)
    expect(mockPrisma.instagramPost.delete).not.toHaveBeenCalled()
    expect(mockPrisma.instagramPost.create).not.toHaveBeenCalled()
  })

  it('un rechazado se rehace al pedirlo de nuevo', async () => {
    mockPrisma.instagramPost.findFirst.mockResolvedValue({ id: 'r', status: 'rejected', slideUrls: [] })

    await generateDraft('s1', { esperar: true })

    expect(mockPrisma.instagramPost.delete).toHaveBeenCalledWith({ where: { id: 'r' } })
  })
})

describe('publishPost, el único punto de salida', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockLib.isInstagramConfigured.mockReturnValue(true)
    mockPrisma.instagramPost.update.mockResolvedValue({ id: 'p1', status: 'publishing' })
    mockLib.createCarouselPost.mockResolvedValue({ id: 'ig-1', permalink: 'https://instagram.com/p/x' })
  })

  function post(extra: Record<string, unknown> = {}) {
    return {
      id: 'p1', status: 'draft', slideUrls: LAMINAS_NUEVAS, imageUrl: LAMINAS_NUEVAS[0],
      caption: `${CUERPO_FIEL}\n\nReporteó: Radio Kurruf\nhttps://impactoindigena.news/stories/familias-indigenas-x`,
      story: noticia(),
      ...extra,
    }
  }

  it('publica un borrador armado desde el original', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(post())

    await publishPost('p1')

    expect(mockPrisma.instagramPost.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'publishing', error: null } }))
  })

  it('sin esperar (el panel), vuelve de inmediato aunque Instagram falle después', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(post())
    mockLib.createCarouselPost.mockRejectedValue(new Error('Failed to create carousel item: media URL'))

    await expect(publishPost('p1')).resolves.toMatchObject({ status: 'publishing' })
  })

  // El job automático anotaba «published successfully» aunque Meta rechazara
  // el post después: el fallo solo se veía en el panel.
  it('con esperar, lanza si Instagram no publicó y deja el post en failed', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(post())
    mockLib.createCarouselPost.mockRejectedValue(new Error('Failed to create carousel item: media URL'))

    await expect(publishPost('p1', { esperar: true })).rejects.toThrow(/Instagram no publicó el post: .*media URL/)
    expect(estadoFinal()).toMatchObject({ status: 'failed', error: expect.stringContaining('media URL') })
  })

  it('con esperar, vuelve cuando el post ya quedó publicado', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(post())

    await publishPost('p1', { esperar: true })

    expect(estadoFinal()).toMatchObject({ status: 'published', instagramPostId: 'ig-1' })
  })

  it('no publica un borrador del carrusel anterior', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(post({ slideUrls: ['https://pub.r2.test/social/s1-slide1-1.jpg'] }))

    await expect(publishPost('p1')).rejects.toThrow(/carrusel anterior/)
    expect(mockPrisma.instagramPost.update).not.toHaveBeenCalled()
  })

  it('no publica un pie sin contenido, aunque el borrador exista (18-dic)', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(post({
      caption: 'Pero hay un detalle importante en el texto que compartí arriba.\n\nReporteó: Radio Kurruf\nhttps://impactoindigena.news/stories/x',
    }))

    await expect(publishPost('p1')).rejects.toThrow(/El pie no pasó los candados: El pie tiene \d+ palabras/)
    expect(mockPrisma.instagramPost.update).not.toHaveBeenCalled()
    expect(mockLib.createCarouselPost).not.toHaveBeenCalled()
  })

  it('revisa otra vez el pie editado en el panel', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(post({ caption: `${CUERPO_FIEL} Las familias aymaras resisten.` }))

    await expect(publishPost('p1')).rejects.toThrow(/El pie no pasó los candados/)
    expect(mockPrisma.instagramPost.update).not.toHaveBeenCalled()
  })

  // B49. Meta puede publicar el carrusel y avisar que dejó algo fuera.
  describe('si Instagram lo publicó incompleto', () => {
    const PERMALINK = 'https://instagram.com/p/x'
    const incompleto = (configIssue: string) => {
      mockLib.createCarouselPost.mockResolvedValue({ id: 'ig-1', permalink: PERMALINK, configIssue })
    }

    beforeEach(() => {
      mockPrisma.instagramPost.findUnique.mockResolvedValue(post())
      mockPrisma.instagramPost.update.mockResolvedValue({ id: 'p1', status: 'publishing', story: noticia() })
      mockNotify.notifyIncompleteInstagramPost.mockResolvedValue(undefined)
    })

    // Está en vivo: en `failed`, el panel ofrecería publicarlo otra vez.
    it('sin el texto: queda publicado, y el panel dice qué pasó y cómo se arregla', async () => {
      incompleto('CAPTION_NOT_ATTACHED')

      await publishPost('p1', { esperar: true })

      expect(estadoFinal()).toMatchObject({
        status: 'published',
        instagramPostId: 'ig-1',
        permalink: PERMALINK,
        error: 'Salió sin el texto. Se agrega a mano en Instagram: Opciones → Editar. (Meta: CAPTION_NOT_ATTACHED)',
      })
    })

    it('por otra cosa: queda publicado, pide revisarlo y conserva lo que dijo Meta', async () => {
      incompleto('USER_TAGGING_FAILURE')

      await publishPost('p1', { esperar: true })

      expect(estadoFinal().status).toBe('published')
      expect(estadoFinal().error).toMatch(/^Salió incompleto: .*Hay que revisarlo en Instagram\. \(Meta: USER_TAGGING_FAILURE\)$/)
    })

    it('avisa una vez, con el texto exacto que se mandó a publicar', async () => {
      incompleto('CAPTION_NOT_ATTACHED')

      await publishPost('p1', { esperar: true })

      const enviado = mockLib.createCarouselPost.mock.calls[0][1]
      expect(enviado).toContain('Reporteó: Radio Kurruf')
      expect(mockNotify.notifyIncompleteInstagramPost).toHaveBeenCalledTimes(1)
      expect(mockNotify.notifyIncompleteInstagramPost).toHaveBeenCalledWith({
        configIssue: 'CAPTION_NOT_ATTACHED',
        storyTitle: 'Mapuches enfrentan desalojo',
        permalink: PERMALINK,
        caption: enviado,
      })
    })

    it('si la nota no tiene título propio, la nombra por el original', async () => {
      mockPrisma.instagramPost.update.mockResolvedValue({ id: 'p1', status: 'publishing', story: { ...noticia(), title: null } })
      incompleto('CAPTION_NOT_ATTACHED')

      await publishPost('p1', { esperar: true })

      expect(mockNotify.notifyIncompleteInstagramPost).toHaveBeenCalledWith(
        expect.objectContaining({ storyTitle: 'Lof Juan Currin enfrenta una nueva orden de desalojo' }),
      )
    })

    it('que el aviso falle no lo convierte en fallido', async () => {
      incompleto('CAPTION_NOT_ATTACHED')
      mockNotify.notifyIncompleteInstagramPost.mockRejectedValue(new Error('brevo down'))

      await expect(publishPost('p1', { esperar: true })).resolves.toMatchObject({ id: 'p1' })
      expect(estadoFinal().status).toBe('published')
    })

    it('no espera al correo: aunque nunca vuelva, la publicación termina', async () => {
      incompleto('CAPTION_NOT_ATTACHED')
      mockNotify.notifyIncompleteInstagramPost.mockReturnValue(new Promise(() => {}))

      await expect(publishPost('p1', { esperar: true })).resolves.toMatchObject({ id: 'p1' })
    })

    it('si salió completo no anota nada ni avisa', async () => {
      await publishPost('p1', { esperar: true })

      expect(estadoFinal().status).toBe('published')
      expect(estadoFinal()).not.toHaveProperty('error')
      expect(mockNotify.notifyIncompleteInstagramPost).not.toHaveBeenCalled()
    })
  })
})

describe('pieConAtribucion y cuerpoDelPie', () => {
  // La dirección de la ficha lleva el titular de Voces, que escribe la IA: los
  // candados revisan el texto del pie, no esa dirección.
  it('los candados leen el pie sin la atribución ni el enlace', () => {
    const pie = 'Texto.\n\nReporteó: Radio Kurruf\nhttps://impactoindigena.news/stories/familias-indigenas-de-intag'
    expect(cuerpoDelPie(pie)).toBe('Texto.\n')
  })

  it('agrega el medio y el enlace al final', () => {
    expect(pieConAtribucion('Texto.', 'Radio Kurruf', 'https://v.org/s/x')).toBe('Texto.\n\nReporteó: Radio Kurruf\nhttps://v.org/s/x')
    // B4 · 19-11-2026: un comunicado firma con su organización y el medio que lo publicó.
    expect(pieConAtribucion('Texto.', 'Mapuexpress', 'https://v.org/s/x', 'Asociación Newen'))
      .toBe('Texto.\n\nComunicado de Asociación Newen · Mapuexpress\nhttps://v.org/s/x')
  })

  it('si no cabe, acorta el texto del modelo y nunca la atribución', () => {
    const pie = pieConAtribucion('a'.repeat(3000), 'Radio Kurruf', 'https://v.org/s/x')
    expect(pie.endsWith('\n\nReporteó: Radio Kurruf\nhttps://v.org/s/x')).toBe(true)
    // Cabe junto a la línea de IA que se agrega al publicar.
    expect(pie.length + 2 + 'Texto elaborado con apoyo de IA a partir de la noticia original.'.length).toBeLessThanOrEqual(2200)
  })
})

// ---------------------------------------------------------------------------
// Regla 2: el aviso de independencia (director, 25-nov-2026)
// ---------------------------------------------------------------------------

describe('aviso de independencia (regla 2)', async () => {
  const { AI_LABEL } = await import('../lib/ai-label.js')
  const AVISO_OBJ = { verticals: ['legal'], current: true, plural: false }
  const AVISO = 'Aviso de independencia: esta nota menciona a una organización que es cliente de impactoindigena.legal.'
  const URL = 'https://impactoindigena.news/stories/mapuches-enfrentan-desalojo'
  const CON_AVISO = ['https://pub.r2.test/social/s1-original-aviso-01-1.jpg', 'https://pub.r2.test/social/s1-original-aviso-02-1.jpg']

  beforeEach(() => {
    vi.clearAllMocks()
    mockAviso.avisoParaPublicar.mockResolvedValue(null)
    mockLib.isInstagramConfigured.mockReturnValue(true)
    mockPrisma.story.findUnique.mockResolvedValue(noticia())
    mockPrisma.instagramPost.findFirst.mockResolvedValue(null)
    mockPrisma.instagramPost.create.mockResolvedValue({ id: 'p1', status: 'generating' })
    mockPrisma.instagramPost.update.mockResolvedValue({})
    mockCarrusel.subirCarrusel.mockResolvedValue(LAMINAS_NUEVAS)
    mockLLM.invoke.mockResolvedValue({ caption: CUERPO_FIEL })
    mockLib.createCarouselPost.mockResolvedValue({ id: 'ig-1', permalink: 'https://instagram.com/p/x' })
  })

  it('con aviso: el pie lo lleva después de la atribución y las láminas se marcan', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue({ id: 'p1', status: 'draft' })
    mockCarrusel.buildStoryCarouselForSocial.mockResolvedValue({ ...carrusel(), avisoIndependencia: AVISO_OBJ })

    await generateDraft('s1', { esperar: true })

    expect(mockCarrusel.subirCarrusel).toHaveBeenCalledWith('s1', expect.any(Array), true)
    expect(estadoFinal().caption).toBe(`${CUERPO_FIEL}\n\nReporteó: Radio Kurruf\n${URL}\n\n${AVISO}`)
  })

  it('sin aviso: el pie termina en el enlace y las láminas no se marcan', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue({ id: 'p1', status: 'draft' })
    mockCarrusel.buildStoryCarouselForSocial.mockResolvedValue({ ...carrusel(), avisoIndependencia: null })

    await generateDraft('s1', { esperar: true })

    expect(mockCarrusel.subirCarrusel).toHaveBeenCalledWith('s1', expect.any(Array), false)
    expect(estadoFinal().caption.endsWith(URL)).toBe(true)
  })

  function borrador(slideUrls: string[], caption = `${CUERPO_FIEL}\n\nReporteó: Radio Kurruf\n${URL}`) {
    return { id: 'p1', status: 'draft', slideUrls, imageUrl: slideUrls[0], caption, story: noticia() }
  }

  it('al publicar con aviso: el pie lo lleva antes de la línea de IA', async () => {
    mockAviso.avisoParaPublicar.mockResolvedValue(AVISO_OBJ)
    mockPrisma.instagramPost.findUnique.mockResolvedValue(borrador(CON_AVISO))

    await publishPost('p1')

    await vi.waitFor(() => expect(mockLib.createCarouselPost).toHaveBeenCalled())
    expect(mockLib.createCarouselPost.mock.calls[0][1]).toBe(
      `${CUERPO_FIEL}\n\nReporteó: Radio Kurruf\n${URL}\n\n${AVISO}\n\n${AI_LABEL}`,
    )
  })

  it('al publicar sin aviso: el pie sale sin él', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(borrador(LAMINAS_NUEVAS))

    await publishPost('p1')

    await vi.waitFor(() => expect(mockLib.createCarouselPost).toHaveBeenCalled())
    expect(mockLib.createCarouselPost.mock.calls[0][1]).toBe(`${CUERPO_FIEL}\n\nReporteó: Radio Kurruf\n${URL}\n\n${AI_LABEL}`)
  })

  it('no publica si el cierre de las láminas no lleva el aviso que hoy corresponde', async () => {
    mockAviso.avisoParaPublicar.mockResolvedValue(AVISO_OBJ)
    mockPrisma.instagramPost.findUnique.mockResolvedValue(borrador(LAMINAS_NUEVAS))

    await expect(publishPost('p1')).rejects.toThrow(/aviso de independencia/)
    expect(mockPrisma.instagramPost.update).not.toHaveBeenCalled()
  })

  it('no publica láminas con un aviso que ya no corresponde', async () => {
    mockPrisma.instagramPost.findUnique.mockResolvedValue(borrador(CON_AVISO))

    await expect(publishPost('p1')).rejects.toThrow(/aviso de independencia/)
  })

  it('si el aviso no se puede calcular, no publica', async () => {
    mockAviso.avisoParaPublicar.mockRejectedValue(new Error('db down'))
    mockPrisma.instagramPost.findUnique.mockResolvedValue(borrador(LAMINAS_NUEVAS))

    await expect(publishPost('p1')).rejects.toThrow('db down')
    expect(mockLib.createCarouselPost).not.toHaveBeenCalled()
  })

  it('si no cabe, cede el texto del modelo: ni la atribución ni el aviso', () => {
    const pie = pieConAtribucion('a'.repeat(3000), 'Radio Kurruf', 'https://v.org/s/x', null, AVISO)
    expect(pie.endsWith(`\n\nReporteó: Radio Kurruf\nhttps://v.org/s/x\n\n${AVISO}`)).toBe(true)
    expect(pie.length + 2 + AI_LABEL.length).toBeLessThanOrEqual(2200)
  })

  it('los candados del pie no leen el aviso, que lo agrega el código', () => {
    expect(cuerpoDelPie(`Texto.\n\nReporteó: Radio Kurruf\n${URL}\n\n${AVISO}`)).not.toContain('Aviso')
  })
})
