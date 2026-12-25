/**
 * La cita en inglés, copiada del artículo cuando el artículo está en inglés.
 *
 * POR QUÉ. El sitio traduce todo desde el español. Con un medio en inglés, la
 * cita hacía el viaje de ida y vuelta: inglés → español → inglés, y volvía con
 * otras palabras, entre comillas y con el nombre de la persona. Medido el
 * 24-dic-2026 en 180 noticias con original en inglés: en 119 la cita en inglés
 * no estaba letra por letra en el artículo («They make speeches in Kathmandu»
 * salía «They give speeches in Kathmandu»).
 *
 * CÓMO. Sin otra llamada al modelo: la traducción que ya vino sirve para
 * ENCONTRAR la frase en el artículo, y se guarda la del artículo. Lo que se
 * devuelve es siempre un trozo del original, nunca texto generado.
 *
 * SI DUDA, NO TOCA. Devuelve `null` —y queda la traducción de siempre— cuando
 * el artículo no está en inglés, cuando ninguna frase se parece lo suficiente o
 * cuando la cita es de alguien y lo parecido está fuera de las comillas: poner
 * la prosa del periodista en boca de una persona sería peor que traducirla.
 *
 * NOMBRES. El candado de personas (`personasSensibles.ts`) saca del español el
 * nombre de un menor o de una víctima, y el artículo todavía lo trae. Por eso la
 * frase se descarta si ese candado la objeta o si nombra a alguien que la
 * noticia publicada no nombra.
 */

import { MAX_QUOTE_CHARS } from './truncateQuote.js'
import { citaEsTextual, normalizar } from './storyCarouselGuards.js'
import { limpiarTextoSobrePersonas } from './personasSensibles.js'

/**
 * Parecido mínimo (0 a 1) entre la traducción y la frase del artículo. Leídas
 * una por una el 24-dic-2026: lo dicho por alguien calza bien desde 0,5, porque
 * solo compite con lo que va entre comillas. Una frase del periodista compite
 * con el artículo entero, y entre 0,5 y 0,6 salían frases parecidas pero otras.
 */
export const PARECIDO_MINIMO = 0.4
export const PARECIDO_MINIMO_FRASE = 0.6

/** Oraciones seguidas que puede juntar una cita. */
const MAX_ORACIONES = 5

/** Hasta cuántas palabras entre dos trozos se leen como «dijo Fulana». */
const MAX_PALABRAS_ATRIBUCION = 14

const FRECUENTES_EN = new Set(
  ('the of and to in that is was for on with as by are has have from at be this their said an were it not which ' +
    'a i we they he she you or but if so its our his her them us will would can been had do does than then there ' +
    'when who what also into about over more').split(' '),
)
const MARCAS_EN = new Set('the of and to in that is was for on with as by are has have from at be this their said an were it which'.split(' '))
const MARCAS_ES = new Set('el la los las de del que en un una por con para se es fue al como mas su sus lo y'.split(' '))

function palabrasDe(texto: string): string[] {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2018\u2019\u201B`\u00B4]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/** ¿Está escrito en inglés? Por la proporción de palabras de enlace, no por el país del medio. */
export function estaEnIngles(texto: string | null | undefined): boolean {
  const ps = palabrasDe(texto ?? '')
  if (ps.length < 40) return false
  const en = ps.filter((p) => MARCAS_EN.has(p)).length / ps.length
  const es = ps.filter((p) => MARCAS_ES.has(p)).length / ps.length
  return en > 0.15 && en > 3 * es
}

/** Las palabras con contenido, recortadas a la raíz para que «burn» y «burned» cuenten igual. */
function raices(texto: string): string[] {
  return palabrasDe(texto)
    .filter((p) => !FRECUENTES_EN.has(p))
    .map((p) => (p.length > 4 ? p.replace(/(?:ing|ed|es|s)$/, '') : p).slice(0, 5))
}

/** Parecido entre dos textos: 1 si comparten todas las palabras con contenido, 0 si ninguna. */
export function parecido(a: string, b: string): number {
  const ra = raices(a)
  const rb = raices(b)
  if (ra.length === 0 || rb.length === 0) return 0
  const quedan = new Map<string, number>()
  for (const r of rb) quedan.set(r, (quedan.get(r) ?? 0) + 1)
  let comunes = 0
  for (const r of ra) {
    const n = quedan.get(r) ?? 0
    if (n > 0) {
      comunes += 1
      quedan.set(r, n - 1)
    }
  }
  return (2 * comunes) / (ra.length + rb.length)
}

interface Trozo {
  texto: string
  entreComillas: boolean
  parrafo: number
}

/**
 * Las comillas rectas, convertidas en curvas que dicen si abren o cierran. Un
 * espacio al lado lo decide; pegada por los dos lados («ago."No amount»), abre
 * si no hay una abierta y cierra si la hay. Cada párrafo empieza de cero.
 */
function curvarComillas(texto: string): string {
  return texto
    .split('\n')
    .map((parrafo) => {
      let abierta = false
      let salida = ''
      for (let i = 0; i < parrafo.length; i += 1) {
        const c = parrafo[i]
        if (c === '\u201C') abierta = true
        else if (c === '\u201D') abierta = false
        if (c !== '"') {
          salida += c
          continue
        }
        const antes = /[\s(\u2014-]/.test(parrafo[i - 1] ?? ' ')
        const despues = /[\s).,;:!?\u2014-]/.test(parrafo[i + 1] ?? ' ')
        abierta = antes === despues ? !abierta : antes
        salida += abierta ? '\u201C' : '\u201D'
      }
      return salida
    })
    .join('\n')
}

/** Los párrafos. Algunos medios llegan con ellos pegados («…decades ago.“No amount…»). */
function enParrafos(original: string): string[] {
  return curvarComillas(original)
    .replace(/(?<=[a-z0-9)%][.!?\u2026,]?[.!?\u2026]?[\u201D\u2019])(?=[\u201C\u2018]?[A-Z])/g, '\n')
    .replace(/(?<=[a-z0-9)%][.!?\u2026])(?=[\u201C\u2018]?[A-Z])/g, '\n')
    // Un subtítulo pegado a lo que sigue: «stewardshipThe findings suggest…».
    .replace(/(?<=[a-z]{3})(?<!Linked)(?=(?:The|This|These|In|It|But|For|We|When|While|As) [a-z])/g, '\n')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
}

/** Los tramos entre comillas de un párrafo, como pares [inicio, fin). */
function tramosEntreComillas(parrafo: string, siguiente: string, simples: boolean): Array<[number, number]> {
  const tramos: Array<[number, number]> = []
  if (simples) {
    const re = /(?:^|[\s(\u2014-])(?:\u2018|'(?=[A-Z]))([\s\S]+?)(?<=[.,!?\u2026a-z])['\u2019](?=[\s).,;:]|$)/g
    for (const m of parrafo.matchAll(re)) {
      const inicio = m.index! + m[0].indexOf(m[1])
      tramos.push([inicio, inicio + m[1].length])
    }
    return tramos
  }
  let abierta = -1
  for (let i = 0; i < parrafo.length; i += 1) {
    if (parrafo[i] === '\u201C' && abierta < 0) abierta = i + 1
    else if (parrafo[i] === '\u201D' && abierta >= 0) {
      tramos.push([abierta, i])
      abierta = -1
    }
  }
  // Una cita de varios párrafos abre en cada uno y cierra solo en el último. Si
  // el siguiente no abre, lo que falta es la comilla de cierre: no se usa.
  if (abierta >= 0 && siguiente.startsWith('\u201C')) tramos.push([abierta, parrafo.length])
  return tramos
}

/**
 * ¿El tramo empieza cerrando una comilla doble o deja una abierta? Entonces no es
 * una cita: es un resaltado («‘Land Reforms 2.0’») cuyo cierre no se reconoció y
 * que se tragó la narración de más adelante.
 */
function comillasCruzadas(tramo: string): boolean {
  let abierta = false
  for (const c of tramo) {
    if (c === '\u201C') abierta = true
    else if (c === '\u201D') {
      if (!abierta) return true
      abierta = false
    }
  }
  return abierta
}

function enOraciones(texto: string): string[] {
  return texto
    .split(/(?<=[.!?\u2026]["\u201D\u2019)]?)\s+(?=["\u201C\u2018(]?[A-Z0-9])/)
    .map((o) => o.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

/** El artículo en oraciones, cada una marcada si está entre comillas. */
function trozosDe(original: string): Trozo[] {
  const dobles = (original.match(/[\u201C"]/g) ?? []).length
  const simples = (original.match(/(?:^|\s)(?:\u2018|'(?=[A-Z]))/g) ?? []).length
  const parrafos = enParrafos(original)
  const usarSimples =
    simples > dobles &&
    !parrafos.some((p) => tramosEntreComillas(p, '', true).some(([a, b]) => comillasCruzadas(p.slice(a, b))))
  const trozos: Trozo[] = []
  for (const [n, parrafo] of parrafos.entries()) {
    let desde = 0
    const agregar = (texto: string, entreComillas: boolean) => {
      for (const o of enOraciones(texto)) if (/[a-zA-Z]/.test(o)) trozos.push({ texto: o, entreComillas, parrafo: n })
    }
    for (const [ini, fin] of tramosEntreComillas(parrafo, parrafos[n + 1] ?? '', usarSimples)) {
      if (ini < desde) continue
      agregar(parrafo.slice(desde, ini - 1), false)
      agregar(parrafo.slice(ini, fin), true)
      desde = fin + 1
    }
    agregar(parrafo.slice(desde), false)
  }
  return trozos
}

/** «go out,» → «go out.», también si la coma quedó dentro de una comilla: «without us,’» → «without us.’». */
function cerrar(texto: string): string {
  return /[.!?\u2026]['\u2019]?$/.test(texto) ? texto : texto.replace(/[,;:\u2014-]?(['\u2019]?)$/, '.$1')
}

/** Junta los trozos dichos y cierra cada uno: «go out,” he says. “It is…» → «go out. It is…». */
function unir(partes: string[]): string {
  let salida = ''
  for (const cruda of partes) {
    const parte = cruda.replace(/[\u201C\u201D"]/g, "'")
    if (!salida) salida = parte
    else salida = `${/^['\u2018]?[A-Z0-9]/.test(parte) ? cerrar(salida) : salida} ${parte}`
  }
  salida = salida.replace(/\s+/g, ' ').trim()
  if (/[,;:\u2014-]['\u2019]?$/.test(salida)) salida = cerrar(salida)
  if (/^[a-z]/.test(salida)) salida = '\u2026' + salida
  return salida
}

/** Dos o más palabras seguidas con mayúscula: el molde de un nombre completo. */
const NOMBRE_COMPLETO = /\p{Lu}[\p{L}'\u2019-]+(?:\s+\p{Lu}[\p{L}'\u2019-]+)+/gu

/** Los nombres de la cita que no están en lo que la noticia ya publica. */
function nombresNuevos(cita: string, publicado: string): string[] {
  const conocido = normalizar(publicado)
  return (cita.match(NOMBRE_COMPLETO) ?? []).filter((nombre) => {
    // «And I'm» también son dos mayúsculas seguidas: sin una palabra larga no es un nombre.
    const palabras = normalizar(nombre).split(' ').filter((p) => p.length > 3)
    return palabras.length > 0 && !palabras.some((p) => conocido.includes(p))
  })
}

/** Con menos palabras es un fragmento que no dice nada: «…code of research ethics». */
const MIN_PALABRAS = 5

/** Letras rotas que ya vienen así en la página del medio: «SÃ¡mi» por «Sámi». */
const LETRAS_ROTAS = /[\u00C2\u00C3][\u0080-\u00BF]|\u00E2\u20AC|\uFFFD/

/** Empieza hablando de alguien o algo que se nombró antes. Suelta, no se sabe de quién habla. */
const EMPIEZA_SIN_NOMBRE = /^[\u2026'"\u2018\u201C]*(?:he|she|they|it|his|her|their|its)\b/i

const DIJO = '(?:said|says|added|adds|explained|explains|noted|notes|stated|wrote|writes|argued|argues|warned|warns|recalled)'
const NOMBRE = "\\p{Lu}[\\p{L}'\u2019.-]*(?:\\s+(?:de\\s+|of\\s+)?\\p{Lu}[\\p{L}'\u2019.-]*)*"
const NOMBRE_DIJO = new RegExp(`(${NOMBRE}),?\\s+(?:${DIJO}|told|tells)\\b`, 'gu')
const DIJO_NOMBRE = new RegExp(`\\b${DIJO}\\s+(?:the\\s+)?(${NOMBRE})`, 'gu')
/** Párrafos a cada lado de la cita donde se busca el nombre de quien habla. */
const PARRAFOS_CERCA = 3
/** Con este parecido o más, la cita vale aunque el nombre no esté cerca: es la misma frase. */
const PARECIDO_SIN_NOMBRE = 0.7

/** Las palabras que identifican a quien habla: «Lena Ostrand, vocera del valle» → lena, ostrand. */
function palabrasDelNombre(quien: string): string[] {
  return palabrasDe(quien.split(',')[0]).filter((p) => p.length > 2 && !FRECUENTES_EN.has(p))
}

/**
 * ¿La dijo otra persona del mismo artículo? Un artículo cita a varias que hablan
 * de lo mismo, y poner en boca de una lo que dijo otra es peor que una traducción.
 */
function laDijoOtra(quien: string, p: number, parrafos: string[], desde: number, hasta: number): boolean {
  const nombre = palabrasDelNombre(quien)
  if (nombre.length === 0) return false
  const esEl = (texto: string) => palabrasDe(texto).some((x) => nombre.includes(x))
  // Fuera de las comillas: lo que está adentro no dice quién habla.
  const narracion = parrafos.slice(desde, hasta + 1).join('\n').replace(/\u201C[^\u201D]*(?:\u201D|$)/g, ' \u201C\u201D ')
  const quienes = [...narracion.matchAll(NOMBRE_DIJO), ...narracion.matchAll(DIJO_NOMBRE)]
    .map((m) => m[1])
    .filter((n) => palabrasDe(n).some((x) => x.length > 2 && !FRECUENTES_EN.has(x)))
  if (esEl(narracion)) return false
  if (quienes.length > 0) return true
  if (p >= PARECIDO_SIN_NOMBRE) return false
  return !esEl(parrafos.slice(Math.max(0, desde - PARRAFOS_CERCA), hasta + PARRAFOS_CERCA + 1).join('\n'))
}

/** Tope del artículo que se recorre: el más largo de los medidos tenía la mitad. */
const MAX_LARGO_ORIGINAL = 60_000

/** ¿La atribución dice que la «cita» es una oración del artículo y no palabras de alguien? */
export function esFraseDelArticulo(atribucion: string | null | undefined): boolean {
  return !atribucion?.trim() || /^(art[íi]culo original|original article)$/i.test(atribucion.trim())
}

export interface OpcionesDeCita {
  /** La «cita» es una oración del artículo («Artículo original») y no lo que dijo alguien. */
  esFrase: boolean
  /** A quién le atribuye la cita la noticia («Lena Ostrand, vocera del valle»). */
  quien?: string | null
  /** Los textos que la noticia ya publica, en los dos idiomas: qué nombres se conocen. */
  publicado: string
}

/**
 * La frase del artículo que corresponde a `quoteEn`, o `null` si hay que dejar
 * la traducción como está.
 */
export function citaDelOriginal(
  quoteEn: string | null | undefined,
  articulo: string | null | undefined,
  { esFrase, quien, publicado }: OpcionesDeCita,
): { cita: string; parecido: number } | null {
  if (!quoteEn?.trim() || !articulo || !estaEnIngles(articulo)) return null
  if (citaEsTextual(quoteEn, articulo)) return null
  // El guion invisible de corte de línea («in­digenous») no es parte de la palabra.
  const original = articulo.slice(0, MAX_LARGO_ORIGINAL).replace(/\u00AD/g, '')
  if (raices(quoteEn).length < 3) return null

  const parrafos = enParrafos(original)
  const candidatas: Array<{ cita: string; desde: number; hasta: number }> = []
  if (esFrase) {
    const oraciones = parrafos.flatMap(enOraciones)
    for (let i = 0; i < oraciones.length; i += 1) {
      for (const partes of [oraciones.slice(i, i + 1), oraciones.slice(i, i + 2)]) {
        // Con una comilla sin cerrar, la frase quedó cortada a la mitad de lo que dijo alguien.
        if (!comillasCruzadas(partes.join(' '))) candidatas.push({ cita: unir(partes), desde: 0, hasta: 0 })
      }
    }
  } else {
    const trozos = trozosDe(original)
    const conProsa = new Set(trozos.filter((t) => !t.entreComillas).map((t) => t.parrafo))
    for (let i = 0; i < trozos.length; i += 1) {
      if (!trozos[i].entreComillas) continue
      const partes: string[] = []
      for (let j = i; j < trozos.length && partes.length < MAX_ORACIONES; j += 1) {
        // Un párrafo nuevo sigue la misma cita solo si es todo cita. Si trae su
        // propio «dijo Fulana», puede ser otra persona.
        if (trozos[j].parrafo !== trozos[i].parrafo && conProsa.has(trozos[j].parrafo)) break
        if (trozos[j].entreComillas) {
          partes.push(trozos[j].texto)
          candidatas.push({ cita: unir(partes), desde: trozos[i].parrafo, hasta: trozos[j].parrafo })
        } else if (palabrasDe(trozos[j].texto).length > MAX_PALABRAS_ATRIBUCION) break
      }
    }
  }

  const minimo = esFrase ? PARECIDO_MINIMO_FRASE : PARECIDO_MINIMO
  let mejor: { cita: string; parecido: number } | null = null
  for (const { cita, desde, hasta } of candidatas) {
    if (cita.length > MAX_QUOTE_CHARS || raices(cita).length < 3 || palabrasDe(cita).length < MIN_PALABRAS) continue
    if (LETRAS_ROTAS.test(cita)) continue
    if (esFrase && EMPIEZA_SIN_NOMBRE.test(cita) && !EMPIEZA_SIN_NOMBRE.test(quoteEn.trim())) continue
    const p = parecido(quoteEn, cita)
    if (p < minimo || (mejor && p <= mejor.parecido)) continue
    if (!esFrase && quien && laDijoOtra(quien, p, parrafos, desde, hasta)) continue
    mejor = { cita, parecido: p }
  }
  if (!mejor) return null

  const { cambios, sospechas } = limpiarTextoSobrePersonas(mejor.cita, { esCita: true })
  if (cambios.length > 0 || sospechas > 0) return null
  if (nombresNuevos(mejor.cita, `${publicado}\n${quoteEn}`).length > 0) return null
  return mejor
}
