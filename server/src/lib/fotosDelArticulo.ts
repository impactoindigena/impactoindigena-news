import * as cheerio from 'cheerio'

/**
 * Las fotos del cuerpo del artículo original, además de la og:image.
 *
 * Cada noticia guardaba UNA imagen (`story.imageUrl`, la og:image con que el
 * medio publicó la nota) y el extractor conservaba solo el texto, así que las
 * demás fotos del reportaje se perdían. Pedido del director del 29-oct-2026,
 * el mismo día en que decidió que el carrusel lleva foto solo si es del medio:
 * ver cómo poner más fotos reales con crédito. Esto es la primera mitad: al
 * extraer se capturan las direcciones de las `<img>` del cuerpo; al publicar,
 * `publishStories.ts` las rehospeda en R2 como `ogfoto-<storyId>-NN`
 * (`imageStorage.ts`), y el carrusel las dibuja en las láminas de desarrollo
 * con «Foto: <medio>» (`storyCarouselRender.ts`).
 *
 * Lo que se descarta, y por qué el sesgo es hacia descartar: una foto que
 * falta cuesta una lámina sin foto; un ícono, un avatar o un píxel de
 * rastreo que se cuela sale publicado en Instagram con el crédito del medio.
 *
 * - `data:`, `blob:` y cualquier cosa que no sea http(s).
 * - SVG, GIF, ICO, BMP: logos, animaciones y píxeles, no fotografías.
 * - Rutas que nombran avatares, logos, íconos, botones, publicidad o
 *   medidores de audiencia, y los dominios conocidos de esos servicios.
 * - Un `width` o `height` declarado por debajo del mínimo (300 × 200): el
 *   tamaño real se vuelve a comprobar al rehospedar, cuando se decodifica.
 * - La que va dentro de un enlace a OTRA página (B58, 22-dic-2026): es un
 *   aviso, la franja de redes del medio o la miniatura de otra noticia. No
 *   cuenta como otra página el enlace que solo la agranda (`enlazaAOtraPagina`).
 * - La franja: más de `PROPORCION_MAXIMA` veces más ancha que alta. Igual que
 *   el tamaño, se vuelve a medir al rehospedar.
 * - Repetidas: la misma ruta con otra cadena de consulta es la misma foto en
 *   otro tamaño (los CDN la ponen en `?w=`).
 * - La og:image, que ya va en la portada: se pasa en `excluir`.
 */

export const MAX_FOTOS_POR_ARTICULO = 6
export const ANCHO_MINIMO_DECLARADO = 300
export const ALTO_MINIMO_DECLARADO = 200

/**
 * Cuántas veces más ancha que alta puede ser una foto. Medido el 22-dic-2026
 * sobre las 767 fotos de cuerpo publicadas: las cinco franjas de los propios
 * medios («Síguenos en Google News», las redes del diario) van de 4,0 a 6,0; la
 * imagen legítima más ancha, una panorámica, mide 2,88.
 */
export const PROPORCION_MAXIMA = 3.4

/** ¿Es una franja (un cintillo, un aviso) y no una foto? */
export function esFranja(ancho: number, alto: number): boolean {
  return alto > 0 && ancho / alto > PROPORCION_MAXIMA
}

const EXTENSION_NO_FOTO = /\.(svg|gif|ico|bmp)(?:[?#]|$)/i

const RUTA_NO_FOTO = new RegExp(
  [
    'avatar', 'gravatar', 'logo', 'icon', 'favicon', 'sprite', 'badge', 'button', 'boton',
    'pixel', 'spacer', 'blank', 'loading', 'placeholder', 'emoji', 'smiley',
    '/share', 'sharing', 'widget', '/ads?[/._-]', 'adserver', 'banner',
    'doubleclick', 'googlesyndication', 'google-analytics', 'googletagmanager',
    'facebook\\.com/tr', 'scorecardresearch', 'quantserve', 'chartbeat', 'comscore',
    'wp-content/plugins', 'wp-includes', 'gstatic\\.com', 'rating', 'captcha',
    // El retrato de quien firma, en los diarios que publican con Arc.
    'author-service-images',
  ].join('|'),
  'i',
)

/** La clave con la que dos direcciones cuentan como la misma foto. */
function claveDe(url: URL): string {
  return `${url.origin}${url.pathname}`.toLowerCase()
}

/** Sin `base`, solo se acepta una direccion absoluta. */
function aUrl(candidata: string | undefined, base?: string): URL | null {
  const src = (candidata ?? '').trim()
  if (!src || /^(data|blob|javascript):/i.test(src)) return null
  try {
    const url = base ? new URL(src, base) : new URL(src)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url
  } catch {
    return null
  }
}

const EXTENSION_DE_IMAGEN = /\.(jpe?g|png|webp|avif|gif|bmp|tiff?|heic)(?![a-z0-9])/i

/** Servidores que entregan la imagen en grande sin extensión en la dirección. */
const SERVIDOR_DE_IMAGENES = /(^|\.)(googleusercontent\.com|bp\.blogspot\.com|staticflickr\.com)$/i

const sinWww = (host: string) => host.toLowerCase().replace(/^www\./, '')
const sinBarraFinal = (ruta: string) => ruta.toLowerCase().replace(/\/+$/, '')

/**
 * ¿El enlace que envuelve la imagen lleva a otra página? Una foto de la nota va
 * suelta o enlazada a sí misma en grande; un aviso va enlazado al avisador y la
 * miniatura de otra noticia, a esa noticia.
 *
 * No es otra página: un archivo de imagen (la extensión puede venir en medio de
 * la ruta o en la consulta), un servidor de imágenes, la misma nota y la página
 * de adjunto que WordPress le arma a cada foto.
 */
export function enlazaAOtraPagina(href: string | undefined, imagen: URL, baseUrl: string): boolean {
  const destino = aUrl(href, baseUrl)
  if (!destino) return false
  let nota: URL
  try {
    nota = new URL(baseUrl)
  } catch {
    return false
  }
  const host = sinWww(destino.host)
  const hostDeLaNota = sinWww(nota.host)
  const ruta = sinBarraFinal(destino.pathname)
  const rutaDeLaNota = sinBarraFinal(nota.pathname)

  if (EXTENSION_DE_IMAGEN.test(destino.pathname) || EXTENSION_DE_IMAGEN.test(destino.search)) return false
  if (SERVIDOR_DE_IMAGENES.test(destino.hostname)) return false
  if (host !== hostDeLaNota && host === sinWww(imagen.host)) return false
  if (host === hostDeLaNota) {
    if (ruta === rutaDeLaNota) return false
    if (rutaDeLaNota && ruta.startsWith(`${rutaDeLaNota}/`)) return false
    if (/\/attachment\//.test(`${ruta}/`) || destino.searchParams.has('attachment_id')) return false
  }
  return true
}

/** El candidato más grande de un `srcset` (por descriptor `w`, si lo trae). */
function mayorDelSrcset(srcset: string | undefined): string | undefined {
  if (!srcset) return undefined
  let mejor: { url: string; w: number } | null = null
  for (const parte of srcset.split(',')) {
    const [url, desc] = parte.trim().split(/\s+/)
    if (!url) continue
    const w = desc && /^\d+w$/.test(desc) ? parseInt(desc, 10) : 0
    if (!mejor || w > mejor.w) mejor = { url, w }
  }
  return mejor?.url
}

function dimensionDeclarada(valor: string | undefined): number | null {
  if (!valor) return null
  const n = parseInt(valor, 10)
  // «100%» o «auto» no dicen nada del tamaño real.
  return /^\d+(\.\d+)?(px)?$/.test(valor.trim()) && !isNaN(n) ? n : null
}

/**
 * Filtra una lista de direcciones ya resueltas: la usan las tres vías de
 * extracción (el HTML pasa antes por `extraerFotosDelCuerpo`; Diffbot entrega
 * direcciones directamente).
 */
export function depurarFotos(candidatas: string[], excluir: Array<string | null | undefined> = []): string[] {
  const excluidas = new Set<string>()
  for (const e of excluir) {
    const url = aUrl(e ?? undefined)
    if (url) excluidas.add(claveDe(url))
  }
  const vistas = new Set<string>()
  const fotos: string[] = []
  for (const candidata of candidatas) {
    const url = aUrl(candidata)
    if (!url) continue
    const clave = claveDe(url)
    if (vistas.has(clave) || excluidas.has(clave)) continue
    if (EXTENSION_NO_FOTO.test(url.pathname)) continue
    if (RUTA_NO_FOTO.test(url.href)) continue
    vistas.add(clave)
    fotos.push(url.href)
    if (fotos.length >= MAX_FOTOS_POR_ARTICULO) break
  }
  return fotos
}

/**
 * Las direcciones de las `<img>` de un fragmento de HTML (el `content` que
 * devuelve Readability, o el contenedor del selector del feed), en el orden
 * del artículo, resueltas contra `baseUrl` y depuradas.
 */
export function extraerFotosDelCuerpo(
  html: string,
  baseUrl: string,
  excluir: Array<string | null | undefined> = [],
): string[] {
  if (!html) return []
  let $: cheerio.CheerioAPI
  try {
    $ = cheerio.load(html)
  } catch {
    return []
  }
  const candidatas: string[] = []
  $('img').each((_, el) => {
    const attr = (n: string) => $(el).attr(n)
    const ancho = dimensionDeclarada(attr('width'))
    const alto = dimensionDeclarada(attr('height'))
    if ((ancho !== null && ancho < ANCHO_MINIMO_DECLARADO) || (alto !== null && alto < ALTO_MINIMO_DECLARADO)) return
    if (ancho !== null && alto !== null && esFranja(ancho, alto)) return
    // Readability ya pasa `data-src` a `src` en lo que entrega; el selector
    // del feed trabaja sobre el HTML crudo y los sitios con carga perezosa
    // dejan en `src` un píxel o nada.
    const src = aUrl(attr('src'), baseUrl)
    const candidata = src && !/^(data|blob):/i.test(attr('src') ?? '')
      ? src
      : aUrl(attr('data-src') ?? attr('data-lazy-src') ?? attr('data-original') ?? mayorDelSrcset(attr('srcset') ?? attr('data-srcset')), baseUrl)
    if (!candidata || enlazaAOtraPagina($(el).closest('a').attr('href'), candidata, baseUrl)) return
    candidatas.push(candidata.href)
  })
  return depurarFotos(candidatas, excluir)
}
