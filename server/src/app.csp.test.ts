import { describe, it, expect, vi, afterEach } from 'vitest'
import request from 'supertest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.mock('express-rate-limit', () => ({
  default: () => (_req: any, _res: any, next: any) => next(),
}))
// Las dos rutas de fichas leen la nota, y `/story-html` además cuenta la visita.
const mockPrisma = vi.hoisted(() => ({
  $disconnect: vi.fn(),
  story: { findUnique: vi.fn() },
  $executeRaw: vi.fn(async () => 1),
}))
vi.mock('./lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('./services/crawler.js', () => ({ crawlFeed: vi.fn(), crawlAllDueFeeds: vi.fn(), crawlUrl: vi.fn() }))
vi.mock('./services/analysis.js', () => ({
  preAssessStories: vi.fn(), assessStory: vi.fn(), selectStories: vi.fn(),
  bulkPreAssess: vi.fn(), bulkAssess: vi.fn(), bulkSelect: vi.fn(),
}))

// El sitio declara el origen de R2 en el `connect-src` de `client/public/_headers`
// (Cloudflare Pages). La CSP del servidor tiene que nombrar el mismo, o una página
// servida por Express no podría leer el snapshot de la portada y fallaría solo en
// producción, en silencio.
const cabecerasDelSitio = readFileSync(
  fileURLToPath(new URL('../../client/public/_headers', import.meta.url)),
  'utf-8',
)

function connectSrc(csp: string): string[] {
  const dir = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('connect-src'))
  return dir ? dir.split(/\s+/).slice(1) : []
}

// La primera CSP del archivo es la del bloque `/*`, la de todo el sitio.
const cspDelSitio = cabecerasDelSitio.match(/^ +Content-Security-Policy: (.+)$/m)?.[1] ?? ''
const r2DelSitio = connectSrc(cspDelSitio).find((o) => o.startsWith('https://') && o.includes('.r2.dev'))!

// Reiniciar módulos reimporta todo el grafo de la app: pasa de los 5 s por defecto.
vi.setConfig({ testTimeout: 30_000 })

// La primera carga del grafo de la app en este proceso (pedir cada módulo
// transformado y cargar los nativos) se hace acá, al recolectar el archivo, que
// no corre contra el plazo. Hecha dentro de la primera prueba costaba 5-8 s en una
// corrida normal y, con los archivos en paralelo compitiendo al arrancar la suite,
// llegó a comerse los 30 s (6-dic-2026); la reimportación siguiente tarda menos de
// 1 s. Las pruebas igual reimportan la app tras `vi.resetModules()`: eso es lo que
// prueban, con la variable de entorno puesta o quitada.
await import('./app.js')

describe('CSP del servidor: R2 en connect-src', () => {
  it('el sitio declara un origen de R2 (precondición del test)', () => {
    expect(r2DelSitio).toBeTruthy()
  })

  it('con R2_PUBLIC_URL configurada, el servidor permite el mismo origen que el sitio', async () => {
    process.env.R2_PUBLIC_URL = `${r2DelSitio}/`
    vi.resetModules()
    const { default: app } = await import('./app.js')
    const res = await request(app).get('/api/nonexistent-route')

    expect(connectSrc(res.headers['content-security-policy'])).toEqual(["'self'", r2DelSitio])
  })

  it('sin R2_PUBLIC_URL se queda en self, sin abrir nada de más', async () => {
    delete process.env.R2_PUBLIC_URL
    vi.resetModules()
    const { default: app } = await import('./app.js')
    const res = await request(app).get('/api/nonexistent-route')

    expect(connectSrc(res.headers['content-security-policy'])).toEqual(["'self'"])
  })

  it('r2ConnectOrigin ignora valores que no son URL', async () => {
    const { r2ConnectOrigin } = await import('./app.js')
    expect(r2ConnectOrigin('no es una url')).toBeNull()
    expect(r2ConnectOrigin('')).toBeNull()
    expect(r2ConnectOrigin('https://pub-x.r2.dev/carpeta')).toBe('https://pub-x.r2.dev')
  })
})

// Las fichas (`/stories/*`) las arma este servidor, y la Function de Cloudflare no
// reemplaza una CSP que ya viene puesta: el lector de una ficha recibe la de acá,
// no la de `_headers`. Hasta el 22-dic-2026 helmet dejaba su valor por defecto en
// `font-src` (`'self' https: data:`), así que la página más leída del sitio podía
// cargar una fuente tipográfica de cualquier origen y las estáticas no.
//
// Qué deja salir el sitio lo fija `client/src/lib/terceros.test.ts`, que lo ata a
// la tabla de encargados de la Política de Privacidad. Acá solo se exige que el
// servidor no abra más que eso.
function fuentesPorDirectiva(csp: string): Record<string, string[]> {
  const mapa: Record<string, string[]> = {}
  for (const parte of csp.split(';')) {
    const [nombre, ...fuentes] = parte.trim().split(/\s+/)
    if (nombre) mapa[nombre] = fuentes
  }
  return mapa
}

/** Lo que una directiva deja salir a otros orígenes; si falta, vale `default-src`. */
function salidas(mapa: Record<string, string[]>, directiva: string): string[] {
  const fuentes = mapa[directiva] ?? mapa['default-src'] ?? []
  return fuentes.filter((f) => !f.startsWith("'") && f !== 'data:' && f !== 'blob:')
}

describe('CSP del servidor: no deja salir a terceros nada que el sitio no deje', () => {
  it('cada directiva de carga abre, a lo más, lo mismo que la del sitio', async () => {
    process.env.R2_PUBLIC_URL = `${r2DelSitio}/`
    vi.resetModules()
    const { default: app } = await import('./app.js')
    const res = await request(app).get('/api/nonexistent-route')

    const servidor = fuentesPorDirectiva(res.headers['content-security-policy'])
    const sitio = fuentesPorDirectiva(cspDelSitio)
    const deCarga = [...new Set([...Object.keys(servidor), ...Object.keys(sitio)])].filter((d) => d.endsWith('-src'))
    expect(deCarga).toContain('font-src')

    const deMas = deCarga.flatMap((directiva) => {
      const permitidas = salidas(sitio, directiva)
      return salidas(servidor, directiva)
        .filter((fuente) => !permitidas.includes(fuente))
        .map((fuente) => `${directiva} ${fuente}`)
    })
    expect(deMas).toEqual([])
  })

  it('control: una directiva más abierta que la del sitio se nota', () => {
    const sitio = fuentesPorDirectiva("default-src 'self'; font-src 'self'; img-src 'self' data: https:")
    const abierta = fuentesPorDirectiva("default-src 'self'; font-src 'self' https: data:; img-src 'self' data: https:")
    expect(salidas(abierta, 'font-src').filter((f) => !salidas(sitio, 'font-src').includes(f))).toEqual(['https:'])
    // Una directiva que falta hereda `default-src`: no abre nada por omisión.
    expect(salidas(sitio, 'frame-src')).toEqual([])
  })
})

// Las fichas tienen dos caminos, y los dos los arma este servidor. `/story-html`
// es el de los lectores y nunca tuvo política propia. `/stories/:slug`, el de los
// bots de cuando el backend vivía en otro origen que el sitio, escribió la suya
// hasta el 22-dic-2026: `connect-src` y `font-src` abiertos a cualquier origen
// HTTPS, y sin `form-action` ni `base-uri`, que no heredan de `default-src`. No la
// miraba nadie, porque la que se vigilaba era la de helmet.
//
// Por eso acá no se compara directiva por directiva: se exige que sea la misma.
// Una sola política, que el bloque de arriba ya ata a la del sitio.
describe('CSP del servidor: las fichas salen con la misma que todo lo demás', () => {
  const SHELL =
    '<!DOCTYPE html><html><head><title>Portada</title>' +
    '<script type="module" crossorigin="" src="/assets/index-abc123.js"></script></head>' +
    '<body><div id="root"><main><h1>Portada</h1></main></div></body></html>'
  const NAVEGADOR =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15'
  const BOT = 'LinkedInBot/1.0'

  /** La app recién importada, con una nota publicada y el shell que devuelve `fetch` (null: no hay red). */
  async function appConShell(shell: string | null) {
    process.env.R2_PUBLIC_URL = `${r2DelSitio}/`
    vi.resetModules()
    mockPrisma.story.findUnique.mockResolvedValue({
      slug: 'una-nota',
      title: 'Una nota',
      titleLabel: 'tierra',
      summary: 'El resumen de la nota.',
      imageUrl: `${r2DelSitio}/social/oghero-una-nota.jpg`,
      datePublished: new Date('2026-12-01T12:00:00Z'),
      status: 'published',
    })
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (shell === null) throw new Error('sin red')
      return { ok: true, text: async () => shell }
    }))
    const { default: app } = await import('./app.js')
    return app
  }

  afterEach(() => vi.unstubAllGlobals())

  const caminos = [
    ['/api/og/story-html, el de los lectores', '/api/og/story-html?slug=una-nota', NAVEGADOR],
    ['/api/og/stories/:slug, el de los bots', '/api/og/stories/una-nota', BOT],
    ['/api/og/stories/:slug con _r=1, la vuelta que recibe un navegador', '/api/og/stories/una-nota?_r=1', NAVEGADOR],
    ['/og/stories/:slug, el otro montaje de la misma ruta', '/og/stories/una-nota', BOT],
  ] as const

  for (const [nombre, ruta, agente] of caminos) {
    it(nombre, async () => {
      const app = await appConShell(SHELL)
      const delServidor = (await request(app).get('/api/nonexistent-route')).headers['content-security-policy']
      const res = await request(app).get(ruta).set('User-Agent', agente)

      expect(res.status).toBe(200)
      expect(res.text).toContain('property="og:title" content="Tierra: Una nota"')
      expect(delServidor).toContain("default-src 'self'")
      expect(res.headers['content-security-policy']).toBe(delServidor)
    })
  }

  it('la página mínima de la ruta de bots, cuando no se pudo traer el shell', async () => {
    const app = await appConShell(null)
    const delServidor = (await request(app).get('/api/nonexistent-route')).headers['content-security-policy']
    const res = await request(app).get('/api/og/stories/una-nota').set('User-Agent', BOT)

    expect(res.status).toBe(200)
    expect(res.text).toContain('http-equiv="refresh"')
    expect(res.headers['content-security-policy']).toBe(delServidor)
  })
})

// El recorrido es el complemento barato del bloque de arriba, que solo pide las
// rutas que conoce: cualquier archivo del servidor que nombre la cabecera, para
// ponerla o para quitarla, hace caer esta prueba. Quitarla ya pasó: la ruta de
// bots la borraba entera (hallazgo LOW-2 de la auditoría del 4-may-2026) antes de
// escribir la suya.
//
// No lee intenciones. Un comentario que nombre la cabecera también la hace caer:
// en un comentario se dice «CSP». Y no ve un nombre armado por partes.
describe('CSP del servidor: se decide en un solo archivo', () => {
  const RAIZ = fileURLToPath(new URL('.', import.meta.url))
  const NOMBRA_LA_CABECERA = /content-security-policy/i
  const CONFIGURA_HELMET = /contentSecurityPolicy/

  /** Los `.ts` del servidor que no son pruebas, con su ruta desde `server/src/`. */
  function fuentes(carpeta = ''): string[] {
    return readdirSync(RAIZ + carpeta, { withFileTypes: true }).flatMap((entrada) => {
      const ruta = carpeta + entrada.name
      if (entrada.isDirectory()) return fuentes(`${ruta}/`)
      const esFuente = ruta.endsWith('.ts') && !ruta.endsWith('.test.ts') && !ruta.endsWith('.d.ts')
      return esFuente ? [ruta] : []
    })
  }

  it('solo app.ts la configura, y ningún otro archivo nombra la cabecera', () => {
    const archivos = fuentes()
    // El recorrido ve el servidor entero, no una carpeta: el 22-dic-2026 eran 370.
    expect(archivos.length).toBeGreaterThan(200)
    const leer = (archivo: string) => readFileSync(RAIZ + archivo, 'utf-8')

    expect(archivos.filter((archivo) => CONFIGURA_HELMET.test(leer(archivo)))).toEqual(['app.ts'])
    expect(archivos.filter((archivo) => NOMBRA_LA_CABECERA.test(leer(archivo)))).toEqual([])
  })

  it('control: la línea que tenía la ruta de bots se nota, y la que la borraba también', () => {
    expect(NOMBRA_LA_CABECERA.test("res.setHeader('Content-Security-Policy', `default-src 'self'; connect-src 'self' https:`)")).toBe(true)
    expect(NOMBRA_LA_CABECERA.test("res.removeHeader('content-security-policy')")).toBe(true)
    expect(NOMBRA_LA_CABECERA.test('// Sin CSP propia: sale con la del servidor.')).toBe(false)
  })
})
