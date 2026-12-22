import { createCanvas, type Canvas } from '@napi-rs/canvas'

/**
 * Una imagen con textura y muchos colores, como una fotografía. Las pruebas que
 * dibujan la foto principal necesitan esto y no un rectángulo de un solo color:
 * eso, para `pareceLogo.ts`, es un logo, y la lámina sale con el fondo de marca.
 * Es determinista: dos llamadas iguales dan la misma imagen.
 */
export function fotoDePrueba(ancho: number, alto: number): Canvas {
  const c = createCanvas(ancho, alto)
  const ctx = c.getContext('2d')
  const lado = 20
  let n = 1
  for (let y = 0; y < alto; y += lado) {
    for (let x = 0; x < ancho; x += lado) {
      n = (n * 16807) % 2147483647
      ctx.fillStyle = `rgb(${n % 256}, ${(n >> 8) % 256}, ${(n >> 16) % 256})`
      ctx.fillRect(x, y, lado, lado)
    }
  }
  return c
}

/** Un logo: un recuadro con tres barras sobre un fondo parejo. */
export function logoDePrueba(ancho: number, alto: number, fondo = '#ffffff', tinta = '#b00020'): Canvas {
  const c = createCanvas(ancho, alto)
  const ctx = c.getContext('2d')
  ctx.fillStyle = fondo
  ctx.fillRect(0, 0, ancho, alto)
  ctx.fillStyle = tinta
  ctx.fillRect(ancho * 0.27, alto * 0.25, ancho * 0.46, alto * 0.5)
  ctx.fillStyle = fondo
  for (const x of [0.33, 0.47, 0.61]) ctx.fillRect(ancho * x, alto * 0.35, ancho * 0.06, alto * 0.3)
  return c
}
