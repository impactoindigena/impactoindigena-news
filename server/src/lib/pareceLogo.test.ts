import { describe, it, expect } from 'vitest'
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas'
import { medirPlanitud, pareceLogo } from './pareceLogo.js'
import { fotoDePrueba, logoDePrueba } from '../test/imagenes.js'

/** Una imagen pintada píxel a píxel. Con 240 px de ancho se mide sin reducir. */
function pintada(ancho: number, alto: number, color: (x: number, y: number) => [number, number, number]): Canvas {
  const c = createCanvas(ancho, alto)
  const ctx = c.getContext('2d')
  const datos = ctx.createImageData(ancho, alto)
  for (let y = 0; y < alto; y++) {
    for (let x = 0; x < ancho; x++) {
      const [r, g, b] = color(x, y)
      datos.data.set([r, g, b, 255], (y * ancho + x) * 4)
    }
  }
  ctx.putImageData(datos, 0, 0)
  return c
}

/** Ruido determinista entre 0 y 1. */
function ruido(): () => number {
  let n = 7
  return () => {
    n = (n * 16807) % 2147483647
    return n / 2147483647
  }
}

const loEs = (img: Canvas) => pareceLogo(medirPlanitud(img))

describe('un logo no es una foto', () => {
  it('reconoce un logo sobre fondo blanco, oscuro o de color', () => {
    expect(loEs(logoDePrueba(1200, 630))).toBe(true)
    expect(loEs(logoDePrueba(1200, 800, '#14213d', '#ffffff'))).toBe(true)
    expect(loEs(logoDePrueba(1200, 1200, '#f7901e', '#ffffff'))).toBe(true)
  })

  it('reconoce un logo sobre un degradado, como el de Yahoo', () => {
    const c = createCanvas(1200, 1200)
    const ctx = c.getContext('2d')
    const g = ctx.createLinearGradient(0, 0, 1200, 1200)
    g.addColorStop(0, 'rgb(125, 90, 255)')
    g.addColorStop(1, 'rgb(90, 0, 205)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 1200, 1200)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(300, 520, 600, 160)

    expect(medirPlanitud(c).colores).toBeGreaterThan(3)
    expect(loEs(c)).toBe(true)
  })

  it('la compresión no lo disfraza de foto: lo reconoce en un JPEG de baja calidad', async () => {
    const jpeg = await loadImage(logoDePrueba(1200, 630).toBuffer('image/jpeg', 40))

    expect(pareceLogo(medirPlanitud(jpeg))).toBe(true)
  })

  it('no confunde una foto con muchos colores y textura', () => {
    expect(loEs(fotoDePrueba(1600, 900))).toBe(false)
  })

  it('no confunde una foto nocturna: pocos colores, pero con textura', () => {
    const r = ruido()
    const bloques = Array.from({ length: 160 * 90 }, () => Math.round(r() * 47))
    const noche = pintada(1600, 900, (x, y) => {
      const v = bloques[Math.floor(y / 10) * 160 + Math.floor(x / 10)]
      return [v, v, v]
    })

    const p = medirPlanitud(noche)
    expect(p.colores).toBeLessThanOrEqual(20)
    expect(pareceLogo(p)).toBe(false)
  })

  it('no confunde un cielo: liso, pero con muchos colores', () => {
    const cielo = pintada(1200, 630, (x, y) => [Math.round(x / 5), Math.round(y / 2.6), 200])

    const p = medirPlanitud(cielo)
    expect(p.liso).toBeGreaterThan(0.95)
    expect(pareceLogo(p)).toBe(false)
  })

  it('hacen falta las dos medidas, en su corte exacto', () => {
    expect(pareceLogo({ liso: 0.65, colores: 20 })).toBe(true)
    expect(pareceLogo({ liso: 0.649, colores: 20 })).toBe(false)
    expect(pareceLogo({ liso: 0.65, colores: 21 })).toBe(false)
  })
})

describe('las dos medidas', () => {
  it('una imagen de un solo color es del todo lisa y tiene un color', () => {
    expect(medirPlanitud(pintada(240, 120, () => [40, 90, 200]))).toEqual({ liso: 1, colores: 1 })
  })

  it('el borde entre dos colores cuenta, sea vertical u horizontal', () => {
    const vertical = medirPlanitud(pintada(240, 120, (x) => (x < 120 ? [0, 0, 0] : [255, 255, 255])))
    const horizontal = medirPlanitud(pintada(240, 120, (_, y) => (y < 60 ? [0, 0, 0] : [255, 255, 255])))

    expect(vertical).toEqual({ liso: 238 / 239, colores: 2 })
    expect(horizontal).toEqual({ liso: 118 / 119, colores: 2 })
  })

  it('una diferencia de 3 entre vecinos es lisa y una de 4 no, en cualquier canal', () => {
    for (const canal of [0, 1, 2]) {
      const rayas = (salto: number) =>
        medirPlanitud(pintada(240, 60, (x) => {
          const c: [number, number, number] = [100, 100, 100]
          if (x % 2) c[canal] += salto
          return c
        })).liso
      expect(rayas(3)).toBe(1)
      expect(rayas(4)).toBe(0)
    }
  })

  it('los colores del 5 % restante no se cuentan: suelen ser bordes', () => {
    const conFranja = (filas: number) =>
      medirPlanitud(pintada(240, 100, (x, y) => (y < 100 - filas ? [255, 255, 255] : [x, 255 - x, (x * 7) % 256]))).colores

    expect(conFranja(5)).toBe(1)
    expect(conFranja(7)).toBeGreaterThan(5)
  })

  it('distingue los colores por sus tres canales, en 16 niveles', () => {
    const franjas = (...colores: [number, number, number][]) =>
      medirPlanitud(pintada(240, 60, (x) => colores[Math.floor((x * colores.length) / 240)])).colores

    expect(franjas([0, 0, 0], [200, 0, 0], [0, 200, 0], [0, 0, 200])).toBe(4)
    for (const canal of [0, 1, 2]) {
      const con = (v: number) => [0, 1, 2].map((c) => (c === canal ? v : 100)) as [number, number, number]
      expect(franjas(con(96), con(111))).toBe(1)
      expect(franjas(con(96), con(112))).toBe(2)
    }
  })

  it('una imagen alta se mide con su proporción, y una muy angosta no queda sin medir', () => {
    expect(medirPlanitud(pintada(240, 480, (_, y) => (y < 240 ? [0, 0, 0] : [255, 255, 255]))).liso).toBe(478 / 479)
    expect(medirPlanitud(pintada(2400, 10, () => [40, 90, 200]))).toEqual({ liso: 1, colores: 1 })
  })

  it('mide la imagen entera, no una esquina', () => {
    const r = ruido()
    const alta = pintada(480, 1440, (_, y) => (y < 720 ? [255, 255, 255] : [Math.round(r() * 255), Math.round(r() * 255), Math.round(r() * 255)]))
    const p = medirPlanitud(alta)
    expect(p.liso).toBeGreaterThan(0.45)
    expect(p.liso).toBeLessThan(0.55)
  })
})
