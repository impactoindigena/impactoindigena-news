import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Candado de terceros (B42, 22-dic-2026).
 *
 * Cada origen externo que el navegador del lector contacta sin que él lo pida
 * recibe su dirección IP, y por eso tiene que estar en la tabla de encargados de
 * la Política de Privacidad. Hasta el 22-dic-2026 `CommunityMap.tsx` nombraba a
 * `unpkg.com` como origen de los íconos de Leaflet y la suite pasaba en verde.
 *
 * Son tres capas, de la más dura a la más blanda:
 *
 * 1. La CSP. Es la única que el navegador hace cumplir. Acá se fija qué deja
 *    salir: imágenes de cualquier origen HTTPS y peticiones a R2. Scripts,
 *    fuentes tipográficas, marcos y todo lo demás, solo del propio sitio.
 * 2. El registro de hosts. Todo host externo que el código del cliente nombra
 *    tiene que estar clasificado acá: como recurso, con su fila en la Política, o
 *    como solo enlace. Un host nuevo hace caer la prueba y obliga a decidirlo.
 * 3. El contexto. Un host de solo enlace no puede aparecer donde el navegador
 *    carga por su cuenta (`src=`, `url=`, `iconUrl:`, `fetch(`, `<link>`…). Es
 *    una heurística: ataja el descuido común, no todas las formas posibles.
 *
 * Lo que este candado NO ve son las direcciones que llegan por datos. La imagen
 * de una nota viene de la API (`imageUrl`) y `img-src` las deja pasar todas.
 * Medido el 22-dic-2026 sobre 475 notas en cinco tramos: 465 imágenes venían de
 * R2 y 4 del medio original, que es el respaldo de `publishStories.ts` cuando
 * falla la copia a R2. Cerrar esa puerta es B45 y depende de la decisión C64.
 *
 * Las fichas (`/stories/*`) las arma el backend y traen su propia CSP: la vigila
 * `server/src/app.csp.test.ts`, que no la deja abrir más que la de acá.
 */

const cliente = path.resolve(__dirname, '../..')
const leer = (ruta: string) => readFileSync(path.join(cliente, ruta), 'utf8')

// ---------------------------------------------------------------------------
// El registro
// ---------------------------------------------------------------------------

/** El propio sitio. */
const PROPIOS = new Set(['impactoindigena.news'])

/**
 * Orígenes que el navegador del lector contacta sin que él haga clic, y el nombre
 * con que figuran en la primera columna de la tabla de encargados de la Política.
 */
const RECURSOS: Record<string, string> = {
  'pub-9cecf62dfd8c4e5e9b7b30b54cc1acba.r2.dev': 'Cloudflare R2',
  '{s}.tile.openstreetmap.org': 'OpenStreetMap',
}

/**
 * Hosts que el código nombra sin que el navegador los contacte por su cuenta.
 * Agregar uno acá es afirmar que solo se llega a él con un clic del lector.
 */
const SOLO_ENLACE = new Set([
  // Identificadores (JSON-LD, xmlns): no son direcciones que se pidan.
  'schema.org',
  'www.w3.org',
  'www.sitemaps.org',
  // Textos de ejemplo: formularios del panel y un comentario que explica un ataque.
  'example.com',
  'reuters.com',
  'evil.com',
  // Enlaces de salida: redes, créditos, fuentes citadas y la familia del sitio.
  'actuallyrelevant.news',
  'api.whatsapp.com',
  'bsky.app',
  'changemakerxchange.ai',
  'creativecommons.org',
  'db-ip.com',
  'fundacionkm.org',
  'github.com',
  'impactoindigena.ai',
  'impactoindigena.com',
  'odins.website',
  'reutersinstitute.politics.ox.ac.uk',
  'wa.me',
  'www.instagram.com',
  'www.linkedin.com',
  'www.openstreetmap.org',
  'www.toolpilot.ai',
  'www.youtube.com',
  'x.com',
])

// ---------------------------------------------------------------------------
// Qué nombra el código
// ---------------------------------------------------------------------------

interface Mencion {
  donde: string
  host: string
  /** Lo que hay en la línea antes de la dirección: dice para qué se usa. */
  antes: string
}

const DIRECCION = /https?:\/\/([^\s"'`<>()\\/?#,;]+)/g
/** `//cdn.ejemplo.com/x.js`: una dirección sin esquema también sale del sitio. */
const SIN_ESQUEMA = /["'`(]\/\/([A-Za-z0-9.-]+\.[A-Za-z]{2,})(?=[/"'`)])/g

function menciones(texto: string, archivo: string): Mencion[] {
  const salida: Mencion[] = []
  texto.split('\n').forEach((linea, i) => {
    for (const patron of [DIRECCION, SIN_ESQUEMA]) {
      for (const m of linea.matchAll(patron)) {
        const host = m[1].toLowerCase().replace(/:\d+$/, '').replace(/\.+$/, '')
        if (!/[a-z0-9]/.test(host)) continue // «https://...» de un ejemplo
        salida.push({ donde: `${archivo}:${i + 1}`, host, antes: linea.slice(0, m.index) })
      }
    }
  })
  return salida
}

const clasificado = (host: string) => PROPIOS.has(host) || host in RECURSOS || SOLO_ENLACE.has(host)
const esDeCarga = (host: string) => PROPIOS.has(host) || host in RECURSOS

/** Un host armado en tiempo de ejecución no se puede auditar leyendo el código. */
const esCalculado = (host: string) => host.includes('$')

/** Formas en que el código le pide al navegador que cargue algo por su cuenta. */
const CONTEXTOS_DE_CARGA = [
  /\b(?:src|srcSet|poster|url|data)=\{?["'`]?$/, // atributo de JSX o de HTML
  /\b[a-z][A-Za-z]*Url:\s*["'`]?$/, // iconUrl: '…'
  /\.src\s*=\s*["'`]?$/, // imagen.src = '…'
  /\b(?:fetch|import|sendBeacon|url)\(\s*["'`]?$/, // fetch('…'), url(…) de CSS
  /@import\s+["']?$/,
  /\bnew (?:Worker|SharedWorker|EventSource|WebSocket|Image|Audio)\(\s*["'`]?$/,
]
const esContextoDeCarga = (antes: string) => CONTEXTOS_DE_CARGA.some((c) => c.test(antes))

/** Etiquetas de HTML que cargan sin clic. Un `<link>` solo cuenta si su `rel` carga algo. */
const ETIQUETA = /<(link|script|img|iframe|source|audio|video|object|embed)\b([^>]*)>/gi
const REL_QUE_CARGA = /\brel=["'](?:stylesheet|preload|modulepreload|prefetch|preconnect|dns-prefetch|icon|apple-touch-icon|manifest)["']/i

function hostsQueCargaElHtml(html: string): string[] {
  const hosts: string[] = []
  for (const [, etiqueta, atributos] of html.matchAll(ETIQUETA)) {
    if (etiqueta.toLowerCase() === 'link' && !REL_QUE_CARGA.test(atributos)) continue
    const destino = atributos.match(/\b(?:href|src|data)=["'](?:https?:)?\/\/([^"'/]+)/i)
    if (destino) hosts.push(destino[1].toLowerCase())
  }
  return hosts
}

// ---------------------------------------------------------------------------
// Qué deja salir la CSP
// ---------------------------------------------------------------------------

/** Lo que una CSP deja salir hacia otros orígenes, por directiva. */
function salidas(csp: string): Record<string, string[]> {
  const mapa: Record<string, string[]> = {}
  for (const parte of csp.split(';')) {
    const [nombre, ...fuentes] = parte.trim().split(/\s+/)
    if (!nombre || !(nombre.endsWith('-src') || nombre === 'form-action')) continue
    const afuera = fuentes.filter((f) => !f.startsWith("'") && f !== 'data:' && f !== 'blob:')
    if (afuera.length) mapa[nombre] = afuera
  }
  return mapa
}

/**
 * Las únicas dos salidas del sitio. `https:` en `img-src` es la puerta ancha:
 * deja cargar una imagen de cualquier origen, y hoy hace falta para las teselas
 * de OpenStreetMap y para las notas que conservan la imagen del medio (B45).
 */
const SALIDAS_DEL_SITIO = {
  'img-src': ['https:'],
  'connect-src': ['https://pub-9cecf62dfd8c4e5e9b7b30b54cc1acba.r2.dev'],
}

// ---------------------------------------------------------------------------
// Lo que se lee del repositorio
// ---------------------------------------------------------------------------

const EXTENSIONES = /\.(tsx?|m?js|css|html|json|svg|txt|xml|webmanifest)$/
const SIN_EXTENSION = new Set(['_headers', '_redirects'])

function archivos(dir: string): string[] {
  return readdirSync(path.join(cliente, dir), { withFileTypes: true }).flatMap((e) => {
    const ruta = `${dir}/${e.name}`
    if (e.isDirectory()) return archivos(ruta)
    if (e.name.includes('.test.')) return []
    return EXTENSIONES.test(e.name) || SIN_EXTENSION.has(e.name) ? [ruta] : []
  })
}

// Lo que llega al navegador del lector: el código, las Functions y lo estático.
// `scripts/` corre en el build y no sale del equipo que construye.
const fuentes = ['index.html', ...archivos('src'), ...archivos('functions'), ...archivos('public')]
const todas = fuentes.flatMap((ruta) => menciones(leer(ruta), ruta))
const nombrados = new Set(todas.map((m) => m.host))

describe('terceros: todo host externo que nombra el cliente está clasificado', () => {
  it('el recorrido leyó el código (precondición)', () => {
    expect(fuentes.length).toBeGreaterThan(200)
    expect(nombrados.has('impactoindigena.news')).toBe(true)
  })

  it('ningún host queda sin clasificar', () => {
    const sinClasificar = todas.filter((m) => !esCalculado(m.host) && !clasificado(m.host))
    expect(
      sinClasificar.map((m) => `${m.host} en ${m.donde}`),
      'Host nuevo. Si el navegador lo contacta sin clic (imagen, fuente, script, tesela, ' +
        'fetch, marco), va en RECURSOS y necesita su fila en la tabla de encargados de la ' +
        'Política de Privacidad. Si solo es un enlace que el lector decide abrir, va en SOLO_ENLACE.',
    ).toEqual([])
  })

  it('ningún host se arma en tiempo de ejecución', () => {
    const calculados = todas.filter((m) => esCalculado(m.host))
    expect(
      calculados.map((m) => `${m.host} en ${m.donde}`),
      'Un host calculado no se puede auditar leyendo el código: escríbelo literal.',
    ).toEqual([])
  })

  it('el registro no guarda hosts que el código ya no nombra', () => {
    const registrados = [...PROPIOS, ...Object.keys(RECURSOS), ...SOLO_ENLACE]
    expect(registrados.filter((h) => !nombrados.has(h))).toEqual([])
  })
})

describe('terceros: un host de solo enlace no se usa para cargar', () => {
  it('ninguno aparece en un contexto de carga', () => {
    const cargas = todas.filter((m) => !esDeCarga(m.host) && esContextoDeCarga(m.antes))
    expect(
      cargas.map((m) => `${m.host} en ${m.donde}`),
      'Esta dirección se carga sin clic. Su host tiene que estar en RECURSOS, con fila en ' +
        'la Política. Si de verdad es solo un enlace, sácala de ese contexto.',
    ).toEqual([])
  })

  it('las etiquetas del HTML publicado solo cargan del sitio o de un recurso declarado', () => {
    const html = fuentes.filter((ruta) => ruta.endsWith('.html'))
    expect(html).toContain('index.html')
    const ajenos = html.flatMap((ruta) =>
      hostsQueCargaElHtml(leer(ruta)).filter((h) => !esDeCarga(h)).map((h) => `${h} en ${ruta}`),
    )
    expect(ajenos).toEqual([])
  })
})

describe('terceros: cada recurso tiene su fila en la Política de Privacidad', () => {
  const politica = leer('src/pages/PrivacyPage.tsx')
  const desde = politica.indexOf('id="encargados-titulo"')
  const tabla = politica.slice(desde, politica.indexOf('</table>', desde))
  const proveedores = [...tabla.matchAll(/<tr[^>]*>\s*<td[^>]*>([^<]+)<\/td>/g)].map((m) => m[1].trim())

  it('la tabla de encargados se pudo leer (precondición)', () => {
    expect(desde).toBeGreaterThan(-1)
    expect(proveedores.length).toBeGreaterThanOrEqual(Object.keys(RECURSOS).length)
  })

  it.each(Object.entries(RECURSOS))('%s figura como «%s»', (_host, fila) => {
    expect(proveedores).toContain(fila)
  })
})

describe('terceros: la CSP del sitio no deja salir más que lo declarado', () => {
  // Las dos de `_headers` (todo el sitio y /embed) y la de la Function.
  const politicas = ['public/_headers', 'functions/_middleware.ts'].flatMap((ruta) =>
    [...leer(ruta).matchAll(/default-src [^"\n]*/g)].map((m) => ({ ruta, csp: m[0] })),
  )

  it('se encontraron las tres (precondición)', () => {
    expect(politicas.map((p) => p.ruta)).toEqual(['public/_headers', 'public/_headers', 'functions/_middleware.ts'])
  })

  it.each(politicas)('$ruta: imágenes por HTTPS y peticiones a R2, nada más', ({ csp }) => {
    expect(salidas(csp)).toEqual(SALIDAS_DEL_SITIO)
  })

  it('cada origen con nombre que la CSP deja pasar es un recurso declarado', () => {
    const conNombre = Object.values(SALIDAS_DEL_SITIO).flat().filter((f) => f.includes('//'))
    expect(conNombre.length).toBeGreaterThan(0)
    for (const origen of conNombre) expect(Object.keys(RECURSOS)).toContain(new URL(origen).host)
  })
})

describe('terceros: controles, para saber que el candado ve', () => {
  // Las líneas que estuvieron en `CommunityMap.tsx` hasta el 22-dic-2026.
  const a18 = [
    'L.Icon.Default.mergeOptions({',
    "  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',",
    "  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',",
    "  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',",
    '})',
  ].join('\n')

  it('la configuración de Leaflet que se retiró habría hecho caer las dos capas', () => {
    const vistas = menciones(a18, 'CommunityMap.tsx')
    expect(vistas.map((m) => m.host)).toEqual(['unpkg.com', 'unpkg.com', 'unpkg.com'])
    expect(vistas.every((m) => !clasificado(m.host))).toBe(true)
    expect(vistas.every((m) => esContextoDeCarga(m.antes))).toBe(true)
  })

  it.each([
    ['<img src="https://ejemplo.org/foto.jpg" />', true],
    ['<TileLayer url="https://{s}.ejemplo.org/{z}.png" />', true],
    ["fetch('https://ejemplo.org/api')", true],
    ["@import url('https://ejemplo.org/fuente.css');", true],
    ['<script src="//ejemplo.org/x.js"></script>', true],
    ['<a href="https://ejemplo.org">sitio</a>', false],
    ['<input placeholder="https://ejemplo.org/articulo" />', false],
    ["{ name: 'React', url: 'https://ejemplo.org/react' },", false],
    ['const url = `https://ejemplo.org/perfil/${id}`', false],
  ])('%s → carga sin clic: %s', (linea, carga) => {
    const [vista] = menciones(linea, 'ejemplo')
    expect(vista.host.endsWith('ejemplo.org')).toBe(true)
    expect(esContextoDeCarga(vista.antes)).toBe(carga)
  })

  it('un host armado con una variable se reconoce como calculado', () => {
    const [vista] = menciones('fetch(`https://${host}/datos`)', 'ejemplo')
    expect(esCalculado(vista.host)).toBe(true)
  })

  it('una etiqueta que carga de otro origen se ve; un enlace canónico, no', () => {
    expect(hostsQueCargaElHtml('<link rel="stylesheet" href="https://fonts.ejemplo.org/a.css">')).toEqual(['fonts.ejemplo.org'])
    expect(hostsQueCargaElHtml('<link rel="canonical" href="https://otro.ejemplo.org/">')).toEqual([])
  })

  it('una CSP que abre otra puerta se nota', () => {
    const abierta = "default-src 'self'; font-src 'self' https://fonts.gstatic.com; connect-src 'self' https:"
    expect(salidas(abierta)).toEqual({ 'font-src': ['https://fonts.gstatic.com'], 'connect-src': ['https:'] })
    expect(salidas("default-src 'self'; img-src 'self' data:; object-src 'none'")).toEqual({})
  })
})
