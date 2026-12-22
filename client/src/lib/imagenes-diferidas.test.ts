import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

/**
 * Candado de las imágenes diferidas (B52, 22-dic-2026).
 *
 * En todo `<img>` diferido, `loading` se escribe ANTES de `src` y de `srcSet`.
 *
 * React 18 crea el elemento y le pone los atributos en el orden del JSX. Con
 * `src` primero, el navegador pide la imagen sin llegar a leer que debía
 * esperar. El atributo queda igual en el DOM, así que mirando la página parece
 * que todo está bien.
 *
 * Solo ocurre en las páginas que se publican ya armadas, que React vuelve a
 * crear al arrancar: en desarrollo no se ve. Medido en la portada publicada el
 * 22-dic-2026: al abrirla, el teléfono bajaba 20 fotos (1,5 MB) y las ocho
 * ilustraciones de sección. Con el orden corregido, dos fotos y ninguna
 * ilustración.
 *
 * React 19 ya escribe `src` y `srcSet` al final, por este mismo motivo
 * (`setInitialProperties`, caso `img`). Al subir a esa versión, este archivo
 * sobra.
 */

const raiz = path.resolve(__dirname, '..')

interface Imagen {
  donde: string
  /** En el orden del JSX, que es el orden en que React los escribe. */
  atributos: string[]
}

function imagenesDe(codigo: string, archivo: string): Imagen[] {
  const arbol = ts.createSourceFile(archivo, codigo, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const salida: Imagen[] = []
  const visitar = (nodo: ts.Node): void => {
    if ((ts.isJsxSelfClosingElement(nodo) || ts.isJsxOpeningElement(nodo)) && nodo.tagName.getText() === 'img') {
      const { line } = arbol.getLineAndCharacterOfPosition(nodo.getStart())
      salida.push({
        donde: `${archivo}:${line + 1}`,
        atributos: nodo.attributes.properties.map((a) => (ts.isJsxAttribute(a) ? a.name.getText() : '...')),
      })
    }
    ts.forEachChild(nodo, visitar)
  }
  visitar(arbol)
  return salida
}

const esDiferida = ({ atributos }: Imagen) => atributos.includes('loading')

/** `loading` llega después de la dirección: el navegador ya pidió la imagen. */
const llegaTarde = ({ atributos }: Imagen) =>
  ['src', 'srcSet'].some((a) => atributos.includes(a) && atributos.indexOf(a) < atributos.indexOf('loading'))

const componentes = readdirSync(raiz, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
  .flatMap((f) => imagenesDe(readFileSync(path.join(raiz, f), 'utf8'), f.split(path.sep).join('/')))

describe('Imágenes diferidas: `loading` va antes de `src`', () => {
  it('distingue el orden que baja la imagen de más', () => {
    const tarde = (jsx: string) => imagenesDe(`const x = ${jsx}`, 'x.tsx').filter(esDiferida).map(llegaTarde)

    expect(tarde('<img src="/a.png" alt="" loading="lazy" />')).toEqual([true])
    expect(tarde('<img srcSet={v} loading="lazy" src={s} alt="" />')).toEqual([true])
    expect(tarde('<div><img src={`/${a}.png`} onError={() => { f(1 > 0) }} loading="lazy"></img></div>')).toEqual([true])
    expect(tarde('<img loading="lazy" src={s} srcSet={v} alt="" />')).toEqual([false])
    expect(tarde('<img src="/a.png" alt="" />')).toEqual([])
  })

  it('ningún <img> del cliente la escribe después', () => {
    expect(componentes.filter((i) => esDiferida(i) && llegaTarde(i)).map((i) => i.donde)).toEqual([])
  })

  it('las imágenes de las tarjetas siguen diferidas', () => {
    const tarjetas = componentes.filter((i) => i.donde.startsWith('components/StoryCard.tsx:'))
    expect(tarjetas.length).toBeGreaterThan(0)
    expect(tarjetas.filter((i) => !esDiferida(i)).map((i) => i.donde)).toEqual([])
  })
})
