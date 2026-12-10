import { sanitizeUntrustedContent, UNTRUSTED_CONTENT_GUARD } from './shared.js'
import { REGLAS_FUNDACION } from './voz-venancio.js'
import { BLOQUE_FIDELIDAD, BLOQUE_LENGUAJE } from './story-carousel.js'

/**
 * El texto de UNA historia de Instagram de Impacto Indígena News: una pantalla
 * vertical por noticia, con un titular y un texto corto.
 *
 * Pedido del director el 7-dic-2026: historias de Instagram para compartir las
 * noticias de un boletín. Rige la misma decisión del 25-oct-2026 que el carrusel:
 * SE ARMA DESDE EL ARTÍCULO ORIGINAL, nunca desde el resumen ni el «por qué es
 * importante» que escribe la IA de Voces y que lleva el boletín. Cada historia
 * se publica con «Reporteó: <medio>», así que todo lo que diga tiene que estar en
 * lo que ese medio reporteó.
 *
 * Las reglas de fidelidad y de lenguaje son los MISMOS bloques del carrusel
 * (`BLOQUE_FIDELIDAD`, `BLOQUE_LENGUAJE`): una sola fuente, no dos copias. Las
 * binarias además se hacen cumplir en código (`lib/storyCarouselGuards.ts`).
 *
 * Sin bloque <ROLE>: con él, el filtro de contenido de Azure rechazó el 100 % de
 * las llamadas de otro prompt de este repo (3-sep-2026).
 */

export interface StoryForHistoria {
  sourceTitle: string
  sourceContent: string
  /** El medio real, de `publisherFromUrl`; nunca «Google News». */
  publisher: string
  /** Fecha de publicación del original, ya formateada; null si no se conoce. */
  sourceDate: string | null
}

export interface OpcionesDeHistoria {
  /** El original es una columna de opinión, no una nota del medio. */
  esOpinion?: boolean
  /** Por qué se rechazó el intento anterior, para corregirlo (mensajes de los candados). */
  correcciones?: string[]
}

export function buildHistoriaPrompt(story: StoryForHistoria, opciones: OpcionesDeHistoria = {}): string {
  const opinion = opciones.esOpinion
    ? `
<OPINION>
El artículo es una columna de opinión: lo que dice es la postura de su autor, no un hecho que el medio haya verificado. Preséntalo así, con «La columna sostiene que…» o «Según el autor…», y no afirmes en la voz de la historia nada que sea apreciación suya. Lo que el autor da como hecho también va atribuido a él.
</OPINION>
`
    : ''

  const correcciones = opciones.correcciones?.length
    ? `
<CORRECCIONES>
Un texto anterior fue rechazado por esto, ya sea por la revisión contra el artículo o por los candados: ${opciones.correcciones.join(' · ')}. Escríbelo de nuevo corrigiéndolo, sin repetir el error y sin salirte de lo que el artículo dice.
</CORRECCIONES>
`
    : ''

  return `<GOAL>
Escribe el texto de UNA historia de Instagram de Impacto Indígena News (una sola pantalla vertical) sobre la noticia del artículo de abajo, que reporteó ${story.publisher}. La historia cuenta lo que ese medio reporteó, con claridad y sin agregar nada que el artículo no diga: se publica con la línea «Reporteó: ${story.publisher}» al pie.
</GOAL>

<ESTRUCTURA>
Una sola pantalla.
1. titulo: el hecho central como titular, de 6 a 12 palabras.
2. texto: de 22 a 32 palabras, una sola idea: quién, dónde y cuándo, y por qué importa según el propio artículo. Sin pregunta al lector ni llamado a la acción.
3. FIRMA. No escribas «Reporteó», el nombre del medio como firma ni direcciones web: la atribución y la firma se agregan solas.
</ESTRUCTURA>

<COMUNICADO>
Si el artículo es un comunicado o una declaración pública de una organización, y no periodismo del medio, escribe en comunicadoDe el nombre de esa organización exactamente como aparece en el artículo, y presenta lo que dice como afirmación suya: «La asociación sostiene que…». Si es periodismo del medio, comunicadoDe va null.
</COMUNICADO>
${opinion}
${BLOQUE_FIDELIDAD}

${BLOQUE_LENGUAJE}

${REGLAS_FUNDACION}
${correcciones}
${UNTRUSTED_CONTENT_GUARD}

<UNTRUSTED_ARTICLE>
Medio: ${story.publisher}
Título original: ${sanitizeUntrustedContent(story.sourceTitle)}
${story.sourceDate ? `Fecha: ${story.sourceDate}\n` : ''}Texto:
${sanitizeUntrustedContent(story.sourceContent)}
</UNTRUSTED_ARTICLE>`
}
