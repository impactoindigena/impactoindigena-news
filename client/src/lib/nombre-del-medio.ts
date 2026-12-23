import type { PublicStory } from '@shared/types'
import { publisherFromUrl } from '@shared/utils/publisher'

const BUSCADOR = /^google news\b/i

/**
 * El medio que publicó la noticia, para la firma de la destacada.
 *
 * Dos de cada tres noticias llegan por la búsqueda de Google News, que es una
 * fuente y no un medio: la destacada firmaba «Google News» (22-dic-2026, 106 de
 * las 158 noticias de la portada). En esas, el medio sale de la dirección de la
 * nota. En las demás manda el nombre de la fuente, que está mejor escrito que un
 * dominio: «Indian Country Today» y no «ictnews.org».
 */
export function nombreDelMedio(story: Pick<PublicStory, 'sourceUrl' | 'feed'>): string {
  const fuente = story.feed.displayTitle || story.feed.title
  const esBuscador = BUSCADOR.test(fuente) || BUSCADOR.test(story.feed.title)
  return esBuscador ? publisherFromUrl(story.sourceUrl, fuente) : fuente
}
