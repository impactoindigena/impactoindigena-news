import type { JSDOM } from 'jsdom'

/**
 * Prepara la página para que Readability encuentre el artículo.
 *
 * Readability borra bloques enteros por su NOMBRE antes de leerlos: si la clase
 * o el id dice `banner`, `sidebar` o `header`, el bloque se va, y si lo que
 * queda pasa de 500 letras da la extracción por buena. Nadie se entera de que
 * lo que quedó no es el artículo. Medido el 22-dic-2026 (B61) sobre 1.201
 * páginas de noticias publicadas desde el 24-sep:
 *
 * - BioBioChile envuelve el artículo en `banners-contenido-nota-<id>`. En 12 de
 *   14 notas lo que se extraía era el resumen que BioBio hace con IA, y en al
 *   menos cuatro la frase que publicamos como «Frase del artículo original»
 *   está tal cual en ese resumen.
 * - nctr.ca lo pone dentro de `container with-sidebar`: quedaban el formulario
 *   del boletín y un proverbio.
 * - ahora.com.pe lo entrega en un `<div hidden id="S:0">`, que es como React
 *   manda por partes una página que igual se ve completa: quedaban los titulares
 *   de otras noticias, y la nuestra se escribió con ellos.
 * - hoy.com.py trae abajo tres noticias más, completas.
 *
 * Lo que NO se toca: lo que el medio esconde de verdad (`display:none`,
 * `hidden`), que es como varios cierran la parte de pago. Tampoco se usa el
 * `articleBody` del JSON-LD, por la misma razón.
 */

type Documento = JSDOM['window']['document']
type Elemento = NonNullable<ReturnType<Documento['querySelector']>>

/**
 * Las dos reglas con que Readability decide borrar por el nombre, copiadas de
 * `REGEXPS` de la versión instalada. La prueba las compara con la biblioteca:
 * si una versión nueva las cambia, falla ahí y no en producción.
 */
export const NOMBRE_QUE_SE_BORRA =
  /-ad-|ai2html|banner|breadcrumbs|combx|comment|community|cover-wrap|disqus|extra|footer|gdpr|header|legends|menu|related|remark|replies|rss|shoutbox|sidebar|skyscraper|social|sponsor|supplemental|ad-break|agegate|pagination|pager|popup|yom-remote/i
export const NOMBRE_QUE_SE_SALVA = /and|article|body|column|content|main|shadow/i

/**
 * De esos nombres, los que describen el diseño y no el contenido del bloque.
 * Son los dos que en las 1.201 páginas llevaba un contenedor del artículo que
 * se perdía. `header` también aparece, pero nunca costó un artículo.
 */
const NOMBRE_DE_DISENO = /^(banner|sidebar)$/i

/** Bajo esto un bloque de párrafos no alcanza para decir que es el artículo. */
export const LARGO_MINIMO_DEL_BLOQUE = 500
const LARGO_MINIMO_DEL_PARRAFO = 60

/** Sobre esto no es un resumen: algún medio podría llamar así a la nota entera. */
const LARGO_MAXIMO_DEL_RESUMEN = 2500

/** El resumen que un medio publica hecho con IA, por la marca que él le pone. */
const RESUMEN_DE_IA = [
  '[id*="resumen-ia"]', '[class*="resumen-ia"]', // BioBioChile, Diario del Yaqui, Posta
  '[id*="ira-content-summary"]', '[class*="ira-content-summary"]', // Rappler
].join(',')

const largoDe = (el: Elemento) => (el.textContent ?? '').replace(/\s+/g, ' ').trim().length
const nombreDe = (el: Elemento) => `${el.getAttribute('class') ?? ''} ${el.getAttribute('id') ?? ''}`
const plano = (s: string | null | undefined) =>
  (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Un tramo que React manda oculto y pone en su lugar al cargar. */
const esTramoDeReact = (el: Elemento) => el.hasAttribute('hidden') && /^S:/.test(el.getAttribute('id') ?? '')

function estaOculto(el: Elemento): boolean {
  if (el.hasAttribute('hidden') && !esTramoDeReact(el)) return true
  if (el.getAttribute('aria-hidden') === 'true') return true
  return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.getAttribute('style') ?? '')
}

/** El elemento y todo lo que lo contiene, sin llegar a `<body>`. */
function cadenaDe(el: Elemento): Elemento[] {
  const cadena: Elemento[] = []
  for (let e: Elemento | null = el; e && e.tagName !== 'BODY' && e.tagName !== 'HTML'; e = e.parentElement) cadena.push(e)
  return cadena
}

const FUERA_DEL_ARTICULO = new Set(['NAV', 'FOOTER', 'ASIDE', 'FORM', 'TEMPLATE', 'DIALOG'])
const ES_DE_COMENTARIOS = /comment|coment[aá]rio|disqus|replies/i

/** Saca el resumen de IA del medio: no es el artículo, y de ahí no se cita. */
export function quitarResumenesDeIA(doc: Documento): number {
  let quitados = 0
  for (const el of Array.from(doc.querySelectorAll(RESUMEN_DE_IA))) {
    if (!el.isConnected || largoDe(el) > LARGO_MAXIMO_DEL_RESUMEN) continue
    el.remove()
    quitados++
  }
  return quitados
}

/**
 * Si la página trae varias noticias completas, deja la del título de la página.
 * Sin una coincidencia única no toca nada.
 */
export function dejarUnaSolaNota(doc: Documento): number {
  const conTitular = Array.from(doc.querySelectorAll('article')).filter((a) => a.querySelectorAll('h1').length === 1)
  const notas = conTitular.filter((a) => !conTitular.some((b) => b !== a && a.contains(b)))
  if (notas.length < 2) return 0

  const titulo = plano(doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || doc.title)
  const esLaNuestra = (a: Elemento) => {
    const h1 = plano(a.querySelector('h1')?.textContent)
    if (h1.length < 20 || titulo.length < 20) return false
    // El título de la página suele llevar el nombre del medio delante o detrás.
    return titulo.includes(h1.slice(0, 40)) || h1.startsWith(titulo.slice(0, 40))
  }
  if (notas.filter(esLaNuestra).length !== 1) return 0

  const otras = notas.filter((a) => !esLaNuestra(a))
  for (const a of otras) a.remove()
  return otras.length
}

/** El contenedor con más texto en párrafos, sin menús, pies, comentarios ni lo oculto. */
function bloqueDelArticulo(doc: Documento): Elemento | null {
  const suma = new Map<Elemento, number>()
  for (const p of Array.from(doc.querySelectorAll('p'))) {
    const largo = largoDe(p)
    if (largo < LARGO_MINIMO_DEL_PARRAFO || !p.parentElement) continue
    suma.set(p.parentElement, (suma.get(p.parentElement) ?? 0) + largo)
  }
  const deMayorAMenor = Array.from(suma).filter(([, largo]) => largo >= LARGO_MINIMO_DEL_BLOQUE).sort((a, b) => b[1] - a[1])
  for (const [bloque] of deMayorAMenor) {
    const cadena = cadenaDe(bloque)
    if (cadena.some((e) => FUERA_DEL_ARTICULO.has(e.tagName) || estaOculto(e) || ES_DE_COMENTARIOS.test(nombreDe(e)))) continue
    return bloque
  }
  return null
}

/**
 * Le quita al contenedor del artículo el nombre por el que Readability lo
 * borraría. Solo si la propia página lo señala como artículo (`<article>`,
 * `<main>` o `articleBody`): un aviso de cookies también puede ser el bloque
 * con más párrafos.
 */
export function despejarElArticulo(doc: Documento): number {
  const bloque = bloqueDelArticulo(doc)
  if (!bloque) return 0
  const cadena = cadenaDe(bloque)
  const loSenalaLaPagina = cadena.some((e) =>
    e.tagName === 'ARTICLE' || e.tagName === 'MAIN' || e.getAttribute('role') === 'main' || /articleBody/.test(e.getAttribute('itemprop') ?? ''),
  )
  if (!loSenalaLaPagina) return 0

  let despejados = 0
  for (const e of cadena) {
    if (esTramoDeReact(e)) {
      e.removeAttribute('hidden')
      despejados++
    }
    const nombre = nombreDe(e)
    if (NOMBRE_QUE_SE_SALVA.test(nombre)) continue
    const motivos = nombre.match(new RegExp(NOMBRE_QUE_SE_BORRA.source, 'gi'))
    if (!motivos?.every((m) => NOMBRE_DE_DISENO.test(m))) continue
    e.removeAttribute('class')
    e.removeAttribute('id')
    despejados++
  }
  return despejados
}

export interface Despeje {
  resumenesDeIA: number
  otrasNotas: number
  contenedores: number
}

/** Los tres pasos, en el orden en que uno le sirve al siguiente. */
export function despejarPagina(doc: Documento): Despeje {
  return {
    resumenesDeIA: quitarResumenesDeIA(doc),
    otrasNotas: dejarUnaSolaNota(doc),
    contenedores: despejarElArticulo(doc),
  }
}
