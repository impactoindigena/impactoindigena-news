import type { PublicStory } from '@shared/types'
import { RELEVANCE_PUBLISH_MIN } from '@shared/constants'
import { recortarEnPalabra } from '@shared/utils/tituloMeta'
import { parsePoints, stripMarkdown, stripPrefix, limitSentences } from './parse-points'

type CamposDeResumen = Pick<
  PublicStory,
  'relevance' | 'summary' | 'summaryEn' | 'relevanceSummary' | 'relevanceSummaryEn'
>

/**
 * Una nota publicada con relevancia por debajo del piso. No deberia existir
 * (`select_stories` descarta lo que queda bajo `SELECT_RELEVANCE_MIN`), pero
 * en vivo el 5-oct-2026 eran el 20-24 % de lo publicado. Una relevancia nula no
 * cuenta como baja: es «desconocida», y se trata como hasta ahora.
 */
export function bajoElPisoDeRelevancia(story: Pick<PublicStory, 'relevance'>): boolean {
  return story.relevance != null && story.relevance < RELEVANCE_PUBLISH_MIN
}

/**
 * El texto de dos o tres lineas que va bajo el titular de una tarjeta.
 *
 * Por defecto se prefiere `relevanceSummary`, que dice por que la nota importa
 * a los pueblos indigenas. Pero ese mismo campo, en una nota que quedo bajo el
 * piso, explica por que NO importa («Juneau enfrenta inundaciones… sin impacto
 * indigena»), y en la tarjeta se lee como la bajada de un medio indigena que se
 * contradice a si mismo. Para esas notas se muestra el resumen plano.
 *
 * La precedencia de idioma es la que ya tenia StoryCard: en ingles, primero la
 * version traducida de cada campo y, si no existe, la del campo siguiente.
 */
export function resumenParaTarjeta(story: CamposDeResumen, isEn: boolean): string | null | undefined {
  if (bajoElPisoDeRelevancia(story)) {
    return (isEn && story.summaryEn) ? story.summaryEn : story.summary
  }
  return (isEn && story.relevanceSummaryEn) ? story.relevanceSummaryEn
    : (isEn && story.summaryEn) ? story.summaryEn
    : story.relevanceSummary || story.summary
}

type CamposDeBajada = Pick<
  PublicStory,
  'relevance' | 'relevanceReasons' | 'relevanceSummaryEn' | 'quote' | 'quoteEn' | 'summary' | 'summaryEn'
>

/** Lo que se muestra del resumen plano cuando no hay nada mejor. */
const LARGO_DEL_RESUMEN = 240

/**
 * «la demanda cuestiona…» → «La demanda cuestiona…». El modelo escribe en
 * minuscula lo que sigue al rotulo en negrita, y aqui el rotulo no se muestra: el
 * 22-dic-2026 empezaban asi 44 de las 158 bajadas de la portada. Salta los signos
 * de apertura; si el texto empieza con una cifra no toca nada.
 */
function conMayusculaInicial(texto: string): string {
  return texto.replace(/^([\s¿¡"“«‘'([]*)(\p{Ll})/u, (_, signos: string, letra: string) => signos + letra.toLocaleUpperCase('es'))
}

function bajadaEnEspanol(story: CamposDeBajada): string | null {
  const primerPunto = story.relevanceReasons ? parsePoints(story.relevanceReasons)[0] : undefined
  if (primerPunto) return limitSentences(stripPrefix(stripMarkdown(primerPunto)), 2)
  if (story.quote) return `"${story.quote}"`
  return story.summary ? recortarEnPalabra(story.summary, LARGO_DEL_RESUMEN) : null
}

/**
 * `relevanceReasons` no se traduce, asi que en ingles va el mismo texto que ya
 * usan las tarjetas, con su misma excepcion bajo el piso de relevancia.
 */
function bajadaEnIngles(story: CamposDeBajada): string | null {
  if (story.relevanceSummaryEn && !bajoElPisoDeRelevancia(story)) return story.relevanceSummaryEn
  if (story.quoteEn) return `"${story.quoteEn}"`
  return story.summaryEn ? recortarEnPalabra(story.summaryEn, LARGO_DEL_RESUMEN) : null
}

/**
 * La bajada del hero de la portada: el texto bajo el titular grande.
 *
 * Tres fuentes, en este orden: por que importa (en español, el primer punto de
 * `relevanceReasons`, hasta dos frases y sin su rotulo en negrita; en ingles,
 * `relevanceSummaryEn`), la cita entre comillas, y como ultimo recurso el comienzo
 * del resumen plano. Una nota sin nada traducido muestra la bajada en español,
 * igual que su titular.
 *
 * Vive aqui y no dentro de `HeroSection` desde el 22-dic-2026, cuando el
 * snapshot de la portada empezo a publicarse sin los campos que la portada no
 * lee (server/src/lib/portada-compacta.ts). Ese recorte depende de que ESTA
 * funcion y `resumenParaTarjeta` sean las unicas que deciden que texto de una
 * historia llega a la portada: `lib/portada-compacta.test.ts` las corre sobre
 * cada historia completa y compacta y exige el mismo resultado, y
 * `pages/portada-compacta.test.tsx` monta la portada entera con los dos
 * snapshots y compara el HTML.
 */
export function bajadaDelHero(story: CamposDeBajada, isEn: boolean): string | null {
  const bajada = (isEn && bajadaEnIngles(story)) || bajadaEnEspanol(story)
  return bajada && conMayusculaInicial(bajada)
}
