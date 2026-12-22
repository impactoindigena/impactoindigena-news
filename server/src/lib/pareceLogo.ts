import { createCanvas, type Canvas, type Image } from '@napi-rs/canvas'

/**
 * ¿La «foto» del medio es en realidad un logo o un rótulo?
 *
 * Muchos sitios, cuando una nota no trae foto, declaran como og:image su propio
 * logo, y las agencias de comunicados el de la empresa. Por el nombre del
 * archivo (`fotoDelMedio.ts`) esa imagen es «del medio» y pasa. El 22-dic-2026
 * un carrusel salió con el logo de Swissinfo ampliado a sangre bajo el titular
 * y con el crédito «Foto: Swissinfo»; el 7-dic, la «foto» de una historia era la
 * «C» desenfocada de CNW Group, y hubo que sacarla a mano.
 *
 * Se decide con dos medidas sobre una copia reducida, y hacen falta las dos:
 *
 * - `liso`: un logo es casi todo fondo parejo. Pero un cielo también lo es.
 * - `colores`: un logo usa pocos colores. Pero una foto en blanco y negro o
 *   nocturna también.
 *
 * MEDIDO EL 22-DIC-2026 con imágenes reales de noticias publicadas. Los cortes se
 * eligieron con 481 imágenes principales del 8-nov al 22-dic, miradas una por una:
 * saca 13 de los 14 logos, una ilustración y una gráfica, y ninguna foto. Después
 * se probaron, sin moverlos, en 650 del 24-sep al 8-nov que no se habían usado:
 * saca 12 logos, el rótulo de una columna, una tarjeta de puro texto y UNA foto,
 * la de un teléfono sobre fondo negro. El detalle, en `.context/story-carousel.md`.
 *
 * Qué NO ve: un logo puesto sobre una foto o una textura («National Newswatch»),
 * ni uno con muchos tonos (Alstom, RBC). Cuando se equivoca, la lámina sale con
 * el fondo de marca, que es la salida de siempre si no hay foto. Los cortes van
 * juntos con el ancho de la copia: si se cambia uno, hay que volver a medir.
 */

/** Ancho de la copia en que se mide, en px. */
const ANCHO_DE_LA_COPIA = 240
/** Dos píxeles vecinos son «iguales» si ningún canal difiere más que esto (de 255). */
const DIFERENCIA_LISA = 3
/** Los colores se cuentan hasta cubrir esta parte de la imagen: el resto son bordes. */
const PARTE_CUBIERTA = 0.95

const LOGO_LISO_MINIMO = 0.65
const LOGO_COLORES_MAXIMO = 20

export interface Planitud {
  /** Parte de los píxeles casi iguales a sus vecinos de la derecha y de abajo, de 0 a 1. */
  liso: number
  /** Cuántos colores, con 16 niveles por canal, bastan para cubrir el 95 % de la imagen. */
  colores: number
}

export function medirPlanitud(img: Image | Canvas): Planitud {
  const w = ANCHO_DE_LA_COPIA
  // Al menos dos filas: sin una de abajo no hay con qué comparar.
  const h = Math.max(2, Math.round((w * img.height) / img.width))
  const ctx = createCanvas(w, h).getContext('2d')
  ctx.drawImage(img, 0, 0, w, h)
  const px = ctx.getImageData(0, 0, w, h).data

  const veces = new Map<number, number>()
  for (let i = 0; i < px.length; i += 4) {
    const color = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4)
    veces.set(color, (veces.get(color) ?? 0) + 1)
  }
  let cubiertos = 0
  let colores = 0
  for (const n of [...veces.values()].sort((a, b) => b - a)) {
    if (cubiertos >= PARTE_CUBIERTA * w * h) break
    cubiertos += n
    colores++
  }

  const parejo = (i: number, j: number) =>
    Math.abs(px[i] - px[j]) <= DIFERENCIA_LISA &&
    Math.abs(px[i + 1] - px[j + 1]) <= DIFERENCIA_LISA &&
    Math.abs(px[i + 2] - px[j + 2]) <= DIFERENCIA_LISA
  let lisos = 0
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = (y * w + x) * 4
      if (parejo(i, i + 4) && parejo(i, i + w * 4)) lisos++
    }
  }
  return { liso: lisos / ((w - 1) * (h - 1)), colores }
}

export function pareceLogo({ liso, colores }: Planitud): boolean {
  return liso >= LOGO_LISO_MINIMO && colores <= LOGO_COLORES_MAXIMO
}
