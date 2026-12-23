import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { nombreDelMedio } from '@shared/utils/publisher'

/**
 * El widget que otros sitios pegan en su página. Corre solo, sin importar nada:
 * por eso lleva su propia copia de la regla del medio, y por eso se prueba el
 * archivo que se publica y no una función.
 */
const WIDGET = readFileSync(path.resolve(__dirname, '../../public/widget.js'), 'utf8')

const busqueda = { title: 'Google News — Búsqueda Indígena', displayTitle: 'Google News' }

/** Pega el widget en una página con esas noticias y devuelve el medio que muestra cada una. */
function mediosQueMuestra(noticias: { sourceUrl: string; feed: object | null }[]): string[] {
  const script = document.createElement('script')
  document.body.appendChild(script)
  const currentScript = vi.spyOn(document, 'currentScript', 'get').mockReturnValue(script)
  vi.stubGlobal('XMLHttpRequest', class {
    status = 200
    responseText = JSON.stringify({ data: noticias.map((n, i) => ({ id: `n${i}`, slug: `n${i}`, title: `Título ${i}`, ...n })) })
    onload: () => void = () => {}
    open() {}
    send() { this.onload() }
  })
  new Function(WIDGET)()
  currentScript.mockRestore()
  const widget = script.nextElementSibling?.shadowRoot
  return [...(widget?.querySelectorAll('.ar-meta') ?? [])].map((m) => m.textContent ?? '')
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('widget.js · el medio de cada noticia (B69, 23-dic-2026)', () => {
  it('nombra al medio y no a Google News', () => {
    expect(mediosQueMuestra([
      { sourceUrl: 'https://www.excelsior.com.mx/nacional/nota', feed: busqueda },
      { sourceUrl: 'https://WWW.AOL.com/articles/nota', feed: busqueda },
      { sourceUrl: 'https://ictnews.org/news/nota', feed: { title: 'Indian Country Today', displayTitle: null } },
    ])).toEqual(['excelsior.com.mx', 'aol.com', 'Indian Country Today'])
  })

  it('la reconoce aunque en el panel le cambien el nombre visible', () => {
    expect(mediosQueMuestra([{ sourceUrl: 'https://www.excelsior.com.mx/nota', feed: { ...busqueda, displayTitle: 'Búsqueda' } }]))
      .toEqual(['excelsior.com.mx'])
  })

  it('sin la dirección real deja el nombre de la fuente, y sin fuente no se cae', () => {
    expect(mediosQueMuestra([
      { sourceUrl: 'https://news.google.com/rss/articles/abc', feed: busqueda },
      { sourceUrl: 'no-es-una-direccion', feed: busqueda },
      { sourceUrl: 'https://www.excelsior.com.mx/nota', feed: null },
    ])).toEqual(['Google News', 'Google News', ''])
  })

  it('dice lo mismo que nombreDelMedio cuando el medio no tiene nombre propio', () => {
    const noticias = [
      { sourceUrl: 'https://www.excelsior.com.mx/nacional/nota', feed: busqueda },
      { sourceUrl: 'https://prensa-regional.pe/x', feed: busqueda },
      { sourceUrl: 'https://ictnews.org/news/nota', feed: { title: 'Indian Country Today', displayTitle: null } },
      { sourceUrl: 'https://news.google.com/rss/articles/abc', feed: busqueda },
    ]
    expect(mediosQueMuestra(noticias)).toEqual(noticias.map((n) => nombreDelMedio(n)))
  })
})
