import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Lo que Cloudflare Pages lee de `public/`: cabeceras y 404 de archivos. Hasta el
 * 21-dic-2026 estas pruebas miraban `staticwebapp.config.json`, la configuración
 * de Azure, que no servía producción desde el 24-nov.
 *
 * /embed es la única página que otros sitios pueden enmarcar (decisión del
 * director, 4-oct-2026): es contenido público de solo lectura, sin formularios
 * ni sesión. Tres trampas que este test vigila:
 *
 * 1. Cloudflare SUMA todas las reglas que calzan con la ruta. Sin `! Nombre`
 *    antes, /embed saldría con las dos CSP y con X-Frame-Options.
 * 2. La CSP de /embed es una COPIA de la global con un solo cambio. Si alguien
 *    endurece la global y olvida la copia, /embed quedaría con la vieja.
 * 3. La ruta es exacta, no `/embed*`, que también capturaría /embed-widget.
 */
const publico = (ruta: string) => path.resolve(__dirname, '../../public', ruta)

interface Regla {
  quita: string[]
  pone: Record<string, string>
}

/** Una ruta sin sangría y, debajo y con sangría, `Nombre: valor` o `! Nombre`. */
function leerReglas(texto: string): Record<string, Regla> {
  const reglas: Record<string, Regla> = {}
  let actual: Regla = { quita: [], pone: {} }
  for (const linea of texto.split('\n')) {
    const contenido = linea.trim()
    if (!contenido || contenido.startsWith('#')) continue
    if (!/^\s/.test(linea)) {
      actual = reglas[contenido] = { quita: [], pone: {} }
    } else if (contenido.startsWith('!')) {
      actual.quita.push(contenido.slice(1).trim())
    } else {
      const [nombre, ...valor] = contenido.split(': ')
      actual.pone[nombre] = valor.join(': ')
    }
  }
  return reglas
}

const reglas = leerReglas(readFileSync(publico('_headers'), 'utf8'))
const todoElSitio = reglas['/*']
const globalCsp = todoElSitio.pone['Content-Security-Policy']
const embed = reglas['/embed']

describe('_headers: /embed enmarcable desde otros sitios', () => {
  it('existe una regla exacta para /embed y ninguna otra que empiece igual', () => {
    expect(Object.keys(reglas).filter((ruta) => ruta.startsWith('/embed'))).toEqual(['/embed'])
  })

  it('quita X-Frame-Options y la CSP global antes de poner la suya', () => {
    expect(embed.quita).toEqual(expect.arrayContaining(['X-Frame-Options', 'Content-Security-Policy']))
    expect(embed.pone['X-Frame-Options']).toBeUndefined()
  })

  it('su CSP es la global con frame-ancestors como única diferencia', () => {
    expect(embed.pone['Content-Security-Policy']).toContain('frame-ancestors *')
    expect(embed.pone['Content-Security-Policy']).toBe(
      globalCsp.replace("frame-ancestors 'self'", 'frame-ancestors *'),
    )
  })

  it('el resto del sitio sigue sin poder enmarcarse desde afuera', () => {
    expect(globalCsp).toContain("frame-ancestors 'self'")
    expect(todoElSitio.pone['X-Frame-Options']).toBe('SAMEORIGIN')
  })

  it('la CSP global deja enmarcar el propio sitio: la vista previa de /widgets usa /embed', () => {
    // Con frame-src 'none' la vista previa del generador salía vacía.
    expect(globalCsp).toContain("frame-src 'self'")
    expect(globalCsp).not.toContain("frame-src 'none'")
  })
})

describe('_headers: aislamiento de origen', () => {
  it('COOP same-origin, igual que helmet en las fichas que sirve el backend', () => {
    // helmet lo pone por defecto en /stories/*; el sitio estático no lo tenía y
    // Lighthouse lo listaba con gravedad alta. Nada del sitio abre ventanas
    // con `window.open` ni depende de `opener` (comprobado por grep, 6-oct-2026).
    expect(todoElSitio.pone['Cross-Origin-Opener-Policy']).toBe('same-origin')
  })
})

/**
 * Un archivo que no existe tiene que responder 404, no la portada con 200. Pasa
 * en cada despliegue: una pestaña abierta antes pide un chunk que ya no está.
 * Pages responde con el `404.html` más cercano hacia arriba y, si no hay ninguno,
 * con el SPA. Del 24-nov al 21-dic-2026 no hubo ninguno: el chunk que faltaba
 * salía con la portada adentro y el año de caché de `/assets/*`.
 * `/.well-known/*` y `/llms.txt` se cortan en la función (middleware-sondas.test.ts).
 */
describe('Cloudflare Pages: un archivo que no existe responde 404, no la portada', () => {
  it('cada carpeta de archivos de public/ tiene su propio 404.html', () => {
    // Todas, y no una lista escrita a mano: con la lista, /fonts y /illustrations
    // quedaron fuera y siguieron respondiendo la portada con 200 hasta el 22-dic-2026.
    const carpetas = readdirSync(publico('.'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    expect(carpetas).toEqual(expect.arrayContaining(['assets', 'fonts', 'illustrations', 'images']))
    expect(carpetas.filter((carpeta) => !existsSync(publico(`${carpeta}/404.html`)))).toEqual([])
  })

  it('no hay 404.html en la raíz: apagaría el SPA, y con él /admin y toda ruta sin prerender', () => {
    expect(existsSync(publico('404.html'))).toBe(false)
  })
})
