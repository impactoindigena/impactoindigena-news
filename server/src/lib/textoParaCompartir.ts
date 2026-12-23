/**
 * El texto para compartir (`marketingBlurb`), sin el buscador en el lugar del medio.
 *
 * Quien evalúa la noticia recibe el nombre de la fuente, y cuando llega por la
 * búsqueda de Google News el modelo abre el texto con «Google News informa que…».
 * Medido el 23-dic-2026 en 900 noticias publicadas: 185 textos así, siempre al
 * comienzo, en español y en inglés. Es lo que se manda por WhatsApp, X y correo
 * desde la ficha, y sale también en la API y en los borradores de redes.
 *
 * La frase se quita, no se cambia por el medio: el nombre suele ser un dominio, y
 * con «excelsior.com.mx informa que…» WhatsApp mostraría la vista previa del diario
 * en vez de la nuestra. El medio va nombrado en la ficha que se comparte.
 *
 * Se limpia al guardar (`analysis.ts`) y también al leer, porque el archivo ya
 * tiene textos así y no se corrige la base por esto.
 */

const ABRE_CON_EL_BUSCADOR = /^\s*google news\b/i

/** «Google News informa que», con o sin «— Búsqueda Indígena», en los dos idiomas. */
const FRASE_DEL_BUSCADOR =
  /^\s*google news(?:\s*[—–-]?\s*(?:b[úu]squeda ind[íi]gena|indigenous search))?\s+\p{L}+\s+(?:que|that)\s+/iu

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

/** Los dos idiomas a la vez, para las noticias que salen por la API pública. */
export function conTextoParaCompartir<
  T extends { marketingBlurb?: string | null; marketingBlurbEn?: string | null },
>(noticia: T): T {
  return {
    ...noticia,
    marketingBlurb: sinBuscadorComoMedio(noticia.marketingBlurb),
    marketingBlurbEn: sinBuscadorComoMedio(noticia.marketingBlurbEn),
  }
}
