/**
 * Freno de «indígena»: una noticia no dice «indígena» si el artículo original no
 * lo respalda (B65, 24-dic-2026).
 *
 * POR QUÉ. La calidad indígena no se atribuye desde afuera. El modelo la agregaba
 * por su cuenta: «familias indígenas» donde el medio decía «familias campesinas»,
 * «equipos indígenas» para las selecciones de rugby de Samoa y Fiyi. El carrusel y
 * la nota con claves ya tenían este candado (`storyCarouselGuards.ts`); el título y
 * el resumen, que es lo que más se lee, no.
 *
 * QUÉ HACE, según dónde aparece la palabra:
 *  1. En la cara de la noticia (etiqueta, título o resumen): el puntaje baja al tope
 *     que la deja fuera de la selección, y el cálculo lo explica en el panel. Es la
 *     REGLA_FUNDAMENTAL del prompt («si los pueblos indígenas no aparecen en el
 *     artículo, la calificación es siempre 1-4») cumplida en código. No borra nada:
 *     queda en «Rejected» y una persona la puede corregir y publicar.
 *  2. En un texto secundario (compartir, relevancia, motivos): se quita ese texto y
 *     la noticia sigue. El sitio ya sabe mostrarse sin ellos.
 *
 * QUÉ CUENTA COMO RESPALDO. Lo del carrusel —la palabra, o un pueblo de `PUEBLOS`—
 * y además lo que el medio dice con otras palabras: «tribe», «adivasi», «Alaska
 * Native», «comunidad nativa». Hay artículos que llegan con las tildes rotas
 * («ind\uFFFDgenas»), y eso también cuenta.
 *
 * Un pueblo que no está en `PUEBLOS` cuenta solo si el artículo nombra al grupo
 * («Chepang community»), nunca a secas: en Nepal «Chepang» es también un apellido, y
 * un apellido no acredita nada.
 *
 * QUÉ NO HACE. No decide quién es indígena ni sirve para clasificar a nadie: solo
 * compara dos textos. No mira la cita (es del original, B63) ni los factores
 * limitantes, que casi siempre dicen «no menciona pueblos indígenas». Y no ve el
 * error contrario: si el artículo dice «indígena» de otra persona o comunidad, pasa.
 *
 * MEDIDO el 24-dic-2026 en las 1.000 publicadas más recientes: habría frenado 15 y
 * quitado un texto secundario a otras 17. Las 15 se leyeron contra su original y
 * ninguna tenía respaldo. 24 no se pudieron comparar porque el medio no dejó leer el
 * artículo. También frena los nueve casos que el director ya había corregido o
 * retirado ese día. Con el candado del carrusel tal cual, 12 habrían sido falsas alarmas.
 *
 * DÓNDE NO CORRE. En lo que una persona escribe en el panel, que manda, ni en
 * `rescoreStory`, que solo se usa a mano desde un script.
 */

import { identidadSinRespaldo, normalizar } from './storyCarouselGuards.js'
import { PUEBLOS_EXTRA } from './personasSensibles.js'

/** El medio lo dice con otras palabras. Sobre texto normalizado: minúsculas y sin tildes. */
const RESPALDO_CON_OTRAS_PALABRAS = [
  // «tribunal» y «tribute» no: palabra completa. El Convenio 169 es de pueblos indígenas y tribales.
  /\b(tribes?|tribals?|tribus?|tribales)\b/,
  /\b(adivasis?|adibasis?|janajatis?|orang asli|masyarakat adat|first peoples?)\b/,
  /\bautochton/,
  /\b(alaska natives?|native hawaiians?)\b/,
  // «native» a secas no («native species»), ni con dueño («volvió a su aldea natal»: «his native village»).
  /(?<!\b(?:his|her|their|my|our|your|its) |['’]s )\bnative (villages?|corporations?|peoples?|communit(y|ies)|nations?|lands|women|youth|languages)\b/,
  // «comunidad nativa» es el nombre legal en el Perú. «Árbol nativo» no cuenta.
  /\b(pueblos?|comunidad(es)?|nacionalidad(es)?) nativ[oa]s?\b/,
  // La tilde que se rompió al leer la página.
  /ind\uFFFDgen|abor\uFFFDgen|aut\uFFFDcton/,
]

/**
 * Pueblos que salieron en las mediciones y no están en `PUEBLOS`, más los que ya
 * conoce el candado de personas. Todos exigen que se nombre al grupo.
 */
const PUEBLOS_POR_GRUPO = [...PUEBLOS_EXTRA, 'chepang', 'yanadi', 'daasanach', 'maasai', 'kolla']

const GRUPO_ANTES = '(?:pueblos?|comunidad(?:es)?|nacion(?:es)?|etnia|familias|mujeres|lengua|idioma|territorio)'
// Sin «family» en singular: «the Chepang family» puede ser una familia de ese apellido.
// Y «North Dakota communities» es un estado, no el pueblo dakota.
const GRUPO_DESPUES =
  '(?:communit(?:y|ies)|peoples?|nations?|families|households|settlements?|villages?|women|languages?|lands?|territor(?:y|ies))'

const PUEBLO_COMO_GRUPO = (() => {
  const nombres = PUEBLOS_POR_GRUPO.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  return new RegExp(
    `\\b${GRUPO_ANTES} (?:de los |de las )?(?:${nombres})(?:s|es)?\\b|\\b(?<!north |south )(?:${nombres})s? ${GRUPO_DESPUES}\\b`,
  )
})()

/** ¿Dice el texto «indígena» (o equivalente) sin nada en el original que lo respalde? */
export function diceIndigenaSinRespaldo(texto: string | null | undefined, original: string): boolean {
  if (!texto || !identidadSinRespaldo(texto, original)) return false
  const fuente = normalizar(original)
  return !RESPALDO_CON_OTRAS_PALABRAS.some((p) => p.test(fuente)) && !PUEBLO_COMO_GRUPO.test(fuente)
}

/** Lo que identifica a la noticia: si esto no tiene respaldo, la noticia no sale sola. */
const CARA = ['titleLabel', 'title', 'summary'] as const
/** Textos de apoyo de una pieza: sin respaldo, se quitan enteros. */
const SECUNDARIOS = ['marketingBlurb', 'relevanceSummary'] as const

export interface TextosDeLaNoticia {
  titleLabel: string | null
  title: string | null
  summary: string | null
  marketingBlurb: string | null
  relevanceSummary: string | null
  /** Un motivo por línea. */
  relevanceReasons: string | null
  relevanceCalculation: string | null
  relevance: number
}

export interface ResultadoDelFreno<T> {
  registro: T
  /** Campos de la cara sin respaldo. Con uno o más, la noticia quedó bajo el tope. */
  frenadaPor: string[]
  /** Textos secundarios que se quitaron, enteros o en parte. */
  quitados: string[]
}

/** La línea que se agrega al cálculo de relevancia, para que el panel la muestre. */
export function lineaDelFreno(campos: string[], tope: number): string {
  return (
    `**Freno «indígena»:** queda en ${tope}. La noticia dice «indígena» (${campos.join(', ')}) y el artículo ` +
    'original no lo dice ni nombra a un pueblo que el sitio reconozca. Leer el original y corregir antes de publicarla a mano.'
  )
}

/**
 * Aplica el freno sobre lo que se va a guardar. `tope` es el puntaje más alto que
 * queda fuera de la selección (`config.selection.relevanceMin - 1`). Nunca sube el
 * puntaje de una noticia que ya estaba más abajo.
 */
export function frenarIndigenaSinRespaldo<T extends TextosDeLaNoticia>(
  registro: T,
  original: string,
  tope: number,
): ResultadoDelFreno<T> {
  const limpio = { ...registro }
  const quitados: string[] = []

  for (const campo of SECUNDARIOS) {
    if (diceIndigenaSinRespaldo(limpio[campo], original)) {
      limpio[campo] = null
      quitados.push(campo)
    }
  }

  if (diceIndigenaSinRespaldo(limpio.relevanceReasons, original)) {
    const quedan = (limpio.relevanceReasons ?? '').split('\n').filter((motivo) => !diceIndigenaSinRespaldo(motivo, original))
    limpio.relevanceReasons = quedan.join('\n') || null
    quitados.push('relevanceReasons')
  }

  const frenadaPor = CARA.filter((campo) => diceIndigenaSinRespaldo(limpio[campo], original))
  if (frenadaPor.length > 0) {
    limpio.relevance = Math.min(limpio.relevance, tope)
    limpio.relevanceCalculation = [limpio.relevanceCalculation, lineaDelFreno(frenadaPor, limpio.relevance)]
      .filter(Boolean)
      .join('\n')
  }

  return { registro: limpio, frenadaPor, quitados }
}
