/**
 * El texto para compartir (`marketingBlurb`), sin dos cosas que la IA pone y que no
 * son para quien lo recibe: el buscador en el lugar del medio y la nota con que puntúa.
 *
 * **El buscador.** Quien evalúa la noticia recibe el nombre de la fuente, y cuando llega por la
 * búsqueda de Google News el modelo abre el texto con «Google News informa que…».
 * Medido el 23-dic-2026 en 900 noticias publicadas: 185 textos así, siempre al
 * comienzo, en español y en inglés. Es lo que se manda por WhatsApp, X y correo
 * desde la ficha, y sale también en la API y en los borradores de redes. A veces lo
 * nombra por la otra mitad de la fuente, «Búsqueda Indígena informa que…», o pone
 * «Artículo original informa que…»: 24 de 1.300.
 *
 * La frase se quita, no se cambia por el medio: el nombre suele ser un dominio, y
 * con «excelsior.com.mx informa que…» WhatsApp mostraría la vista previa del diario
 * en vez de la nuestra. El medio va nombrado en la ficha que se comparte.
 *
 * **La nota.** La instrucción pedía condensar «el análisis de relevancia», y el modelo
 * cerraba el texto con su puntaje: «Relevancia moderada: caso regional», «Relevancia:
 * 6/10.». Medido el 23-dic-2026 en las 566 noticias publicadas desde el 23-nov: 137 con
 * nota y 65 con el rótulo «Relevancia:» solo, en los dos idiomas; de 734 anteriores, 3.
 *
 * Se limpia al guardar (`analysis.ts`) y también al leer, porque el archivo ya
 * tiene textos así y no se corrige la base por esto.
 */

const BUSQUEDA = '(?:b[úu]squeda ind[íi]gena|indigenous search)'

/** Los nombres que no son de un medio, en los dos idiomas. */
const NO_ES_UN_MEDIO = String.raw`^\s*(?:google news(?:\s*[—–-]?\s*${BUSQUEDA})?|${BUSQUEDA}|(?:el |the )?(?:art[íi]culo original|original article))`

const ABRE_CON_EL_BUSCADOR = new RegExp(String.raw`${NO_ES_UN_MEDIO}\b`, 'iu')

/** «Google News informa que», y lo mismo con los otros nombres. */
const FRASE_DEL_BUSCADOR = new RegExp(String.raw`${NO_ES_UN_MEDIO}\s+\p{L}+\s+(?:que|that)\s+`, 'iu')

/**
 * «Google News informa que el IEEM capacitó…» → «El IEEM capacitó…».
 *
 * Cuando la frase no se puede quitar sin romper la oración («Google News informa
 * sobre la visita…») devuelve null, y quien llama usa el resumen de la noticia. Un
 * texto que menciona Google News más adelante no se toca: ahí es parte del hecho.
 */
export function sinBuscadorComoMedio(texto: string | null | undefined): string | null {
  if (!texto) return null
  if (!ABRE_CON_EL_BUSCADOR.test(texto)) return texto
  const resto = texto.replace(FRASE_DEL_BUSCADOR, '')
  if (!resto || resto === texto) return null
  return resto.charAt(0).toLocaleUpperCase('es') + resto.slice(1)
}

/** Dónde empieza una oración: al comienzo del texto o después de un punto. */
const INICIO = String.raw`(?:^|(?<=[.!?…][»”"')]?)\s+)`

const NIVEL = '(?:muy |very )?(?:alta|baja|media|moderada|limitada|local|high|low|medium|moderate|limited)'
const PUNTAJE = String.raw`\d{1,2}(?:[.,]\d)?\s*/\s*10`

/** Tras «Relevancia: alta», lo que confirma que es nota y no el dato («Relevancia: alta participación…»). */
const CIERRA_EL_NIVEL = String.raw`(?=\s*(?:[.,;:–—-]|$)|\s+(?:por|para|en|con|aunque|pero|y|for|due|because|in|with|but|though|although|and)\b)`

/** «Relevancia moderada…», «Relevancia: 6/10.», «Calificación 5/10.», «Alta relevancia por…», hasta el final. */
const NOTA = new RegExp(
  `${INICIO}(?:(?:un )?caso de |(?:a )?case of )?(?:` +
    `(?:relevanc(?:ia|e)|calificaci[óo]n|rating):? ${PUNTAJE}` +
    `|relevanc(?:ia|e) ${NIVEL}\\b` +
    `|relevanc(?:ia|e): ${NIVEL}${CIERRA_EL_NIVEL}` +
    `|${NIVEL}(?:(?:-| a |-to-| to )${NIVEL})? relevanc(?:ia|e)\\b` +
    `|(?:la|the) relevanc(?:ia|e)\\b[^.!?]* (?:es|is) ${NIVEL}\\b` +
    '|muy relevante\\b|highly relevant\\b|relevante?,' +
  ')[\\s\\S]*$',
  'iu',
)

/** «Relevancia: muestra cómo…», el rótulo del formulario sin la nota. */
const ROTULO = new RegExp(`(${INICIO})(?:relevanc(?:ia|e)|relevante?):\\s+(\\S)`, 'giu')

/**
 * «… Relevancia moderada: caso local con avances parciales.» → «…».
 * «… Relevancia: muestra cómo la ciencia comunitaria defiende el territorio.» → «… Muestra cómo…».
 *
 * La nota se va con su explicación, que justifica el puntaje («opinión local, sin
 * cambios concretos») y no le dice nada a quien recibe la noticia. Se corta hasta el
 * final porque siempre cierra el texto. «Relevante para la protección de…» se queda:
 * dice por qué importa y no cuánto.
 */
export function sinNotaDeRelevancia(texto: string | null | undefined): string | null {
  if (!texto) return null
  const limpio = texto
    .replace(NOTA, '')
    .replace(ROTULO, (_todo, antes: string, letra: string) => antes + letra.toLocaleUpperCase('es'))
  return limpio === texto ? texto : limpio.trim() || null
}

/** Lo que sale al público: sin el buscador en el lugar del medio y sin la nota. */
export function textoParaCompartir(texto: string | null | undefined): string | null {
  return sinNotaDeRelevancia(sinBuscadorComoMedio(texto))
}

/** Los dos idiomas a la vez, para las noticias que salen por la API pública. */
export function conTextoParaCompartir<
  T extends { marketingBlurb?: string | null; marketingBlurbEn?: string | null },
>(noticia: T): T {
  return {
    ...noticia,
    marketingBlurb: textoParaCompartir(noticia.marketingBlurb),
    marketingBlurbEn: textoParaCompartir(noticia.marketingBlurbEn),
  }
}
