/**
 * ¿La cita quedó sin traducir? (B93)
 *
 * POR QUÉ. La página en español tiene que mostrar la cita en español. La
 * instrucción ya lo pedía y no bastaba: desde que el sitio usa Claude (23-nov-2026),
 * 128 de 180 noticias de medios en inglés salieron con la cita en inglés, y
 * también las hay en portugués. Una instrucción al modelo es blanda; esto lo
 * mira el código, y `services/citaEnEspanol.ts` la traduce.
 *
 * CÓMO. Dos señales, sin llamar al modelo:
 * 1. Las palabras de enlace. Cada lista lleva solo palabras que no existen en
 *    español, o que ahí son rarísimas: por eso no están «de», «que», «la», «no»
 *    ni la «o» portuguesa, que harían ver portugués donde no lo hay.
 * 2. El calco. Una cita corta puede no traer ninguna («Tribal gaming saves
 *    lives»). Si el artículo no está en español y la cita está ahí letra por
 *    letra, nadie la tradujo.
 */

import { citaEsTextual } from './storyCarouselGuards.js'

const conjunto = (palabras: string) => new Set(palabras.split(' '))

const MARCAS = {
  ingles: conjunto('the of and to in that is was for on with by are have from at be this their were it which our not they will you we can or an but who been would there what when if so he she his her its us do'),
  portugues: conjunto('os do da dos das em um uma com foi ao aos nao sao mais seu seus suas pelo pela pelos pelas isso voce voces nas nossa nosso nossos nossas tem sera estao tambem muito quando ate quem essa esse essas esses uns umas outro outros outra outras povo povos hoje sobretudo senao'),
  frances: conjunto('les des du et est une pour avec dans sur qui nous vous ont sont pas au aux cette ce leur leurs notre ils elle'),
}
const MARCAS_ES = conjunto('el los las del una por con para se es fue al su sus lo y no son esta este nos nuestra nuestro nuestros nuestras ha han pero ya porque como mas muy sin sobre hay esto eso')

/** Letras del portugués que el español no usa, en palabras en minúscula: «São Paulo» no cuenta, «não» sí. */
const PALABRA_PORTUGUESA = /(?<![\p{L}])\p{Ll}*[ãõçêôâ]\p{Ll}*(?![\p{L}])/gu
const PALABRA_ESPANOLA = /(?<![\p{L}])\p{Ll}*(?:ñ|ción|ciones)\p{Ll}*(?![\p{L}])/gu
/** Rastros de español que otro idioma cercano también puede tener. Solo para una cita que volvió igual. */
const RASTRO_ESPANOL = /[áéíóúñ¿¡]|(?<![\p{L}])(?:el|la|los|las|de|del|que|en|un|una|y)(?![\p{L}])/iu

/** Bajo este número de palabras no se afirma en qué idioma está un artículo. */
const PALABRAS_MINIMAS_DEL_ARTICULO = 40

function palabrasDe(texto: string): string[] {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2018\u2019\u201B`\u00B4]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/** ¿Pesan más las palabras de otro idioma que las del español? */
export function pareceOtroIdioma(texto: string | null | undefined): boolean {
  if (!texto) return false
  const palabras = palabrasDe(texto)
  const cuantas = (marcas: Set<string>) => palabras.filter((p) => marcas.has(p)).length
  const espanol = cuantas(MARCAS_ES) + (texto.match(PALABRA_ESPANOLA) ?? []).length
  const otro = Math.max(
    cuantas(MARCAS.ingles),
    cuantas(MARCAS.portugues) + (texto.match(PALABRA_PORTUGUESA) ?? []).length,
    cuantas(MARCAS.frances),
  )
  return otro > espanol
}

/** ¿Hay que traducir esta cita antes de mostrarla en la página en español? */
export function citaSinTraducir(cita: string | null | undefined, articulo: string | null | undefined): boolean {
  if (!cita?.trim()) return false
  if (pareceOtroIdioma(cita)) return true
  // El calco solo decide cuando la cita no trae ninguna palabra de enlace del español.
  if (palabrasDe(cita).some((p) => MARCAS_ES.has(p))) return false
  return (
    palabrasDe(articulo ?? '').length >= PALABRAS_MINIMAS_DEL_ARTICULO &&
    pareceOtroIdioma(articulo) &&
    citaEsTextual(cita, articulo ?? '')
  )
}

/**
 * ¿Sirve lo que devolvió el traductor? Si volvió igual, tiene que verse español:
 * «La selva habla en voz de mujer», dentro de un artículo en inglés, ya lo estaba.
 */
export function traduccionSirve(original: string, traduccion: string | null | undefined): traduccion is string {
  if (!traduccion?.trim() || pareceOtroIdioma(traduccion)) return false
  const igual = palabrasDe(original).join(' ') === palabrasDe(traduccion).join(' ')
  return !igual || RASTRO_ESPANOL.test(traduccion)
}
