import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fotoDePrueba, logoDePrueba } from '../test/imagenes.js'

// El logo se baja del sitio: en los tests no hay red, y la historia sale sin él.
vi.mock('@napi-rs/canvas', async (importOriginal) => {
  const real = await importOriginal<typeof import('@napi-rs/canvas')>()
  return { ...real, loadImage: vi.fn().mockRejectedValue(new Error('sin red en los tests')) }
})

// Las fotos se bajan por la guardia SSRF; acá se simula la descarga.
const mockFoto = vi.hoisted(() => vi.fn())
vi.mock('./loadRemoteImage.js', () => ({ loadRemoteImage: mockFoto }))

const { renderHistoria, paraDibujar, firmaDeHistoria, HISTORIA_W, HISTORIA_H } = await import('./historiaRender.js')

/** Ancho y alto de un JPEG, leídos de su marcador SOF. */
function dimensionesJpeg(b: Buffer): { w: number; h: number } {
  expect(b[0]).toBe(0xff)
  expect(b[1]).toBe(0xd8)
  let i = 2
  while (i < b.length) {
    if (b[i] !== 0xff) { i++; continue }
    const marcador = b[i + 1]
    if (marcador >= 0xc0 && marcador <= 0xc3) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) }
    i += 2 + b.readUInt16BE(i + 2)
  }
  throw new Error('JPEG sin SOF')
}

const ATRIBUCION = {
  medio: 'BioBío Chile',
  autor: null,
  fecha: '21 de octubre de 2026',
  tituloOriginal: 'Comunidad de Curarrehue presenta plan para su bosque',
  dominio: 'biobiochile.cl',
}
// Del formato del prompt: titular de 6 a 12 palabras, texto de 22 a 32.
const LAMINA = {
  titulo: 'Curarrehue presenta su plan para proteger el bosque nativo',
  texto: 'La comunidad llevó su plan de manejo a la Corporación Nacional Forestal, que revisará el documento durante noviembre y podría abrir el acceso a fondos de restauración.',
}
const FOTO = { url: 'https://www.biobiochile.cl/static/foto.jpg', credito: 'BioBío Chile' }

describe('renderHistoria', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFoto.mockImplementation(async () => fotoDePrueba(1600, 900))
  })

  it('una pantalla de 1080×1920, un JPEG, sin avisos si el texto cabe', async () => {
    const r = await renderHistoria({ lamina: LAMINA, atribucion: ATRIBUCION, categoria: 'Territorio y Tierras' })
    expect(dimensionesJpeg(r.imagen)).toEqual({ w: HISTORIA_W, h: HISTORIA_H })
    expect(HISTORIA_W / HISTORIA_H).toBeCloseTo(9 / 16, 3)
    expect(r.avisos).toEqual([])
    expect(r.conFoto).toBe(false)
  })

  it('con foto del medio y sitio de sobra, la dibuja', async () => {
    const r = await renderHistoria({ lamina: LAMINA, atribucion: ATRIBUCION, categoria: 'Territorio y Tierras', foto: FOTO })
    expect(r.conFoto).toBe(true)
    expect(r.avisos).toEqual([])
    expect(mockFoto).toHaveBeenCalledWith(FOTO.url)
  })

  it('una foto de menos de 480 px de ancho no se dibuja: un ícono con el crédito del medio es peor que no tener foto', async () => {
    mockFoto.mockImplementation(async () => fotoDePrueba(320, 240))
    const r = await renderHistoria({ lamina: LAMINA, atribucion: ATRIBUCION, categoria: '', foto: FOTO })
    expect(r.conFoto).toBe(false)
    expect(r.avisos).toEqual([])
  })

  // El 7-dic-2026 la «foto» de una historia era la «C» desenfocada de CNW Group.
  it('el logo del medio no se dibuja como foto', async () => {
    mockFoto.mockImplementation(async () => logoDePrueba(1200, 1200))
    const r = await renderHistoria({ lamina: LAMINA, atribucion: ATRIBUCION, categoria: '', foto: FOTO })
    expect(r.conFoto).toBe(false)
    expect(r.avisos).toEqual([])
  })

  it('si la foto no baja, la historia sale sin ella, no se detiene', async () => {
    mockFoto.mockRejectedValue(new Error('403'))
    const r = await renderHistoria({ lamina: LAMINA, atribucion: ATRIBUCION, categoria: '', foto: FOTO })
    expect(r.conFoto).toBe(false)
    expect(r.avisos).toEqual([])
  })

  it('el texto no cede ni una línea por la foto: con texto al tope y el aviso de independencia no hay sitio para el marco, y no hay avisos', async () => {
    const r = await renderHistoria({
      lamina: {
        titulo: 'Un titular largo que ocupa cuatro líneas completas en la pantalla de la historia ahora mismo',
        texto: 'La Corporación Nacional Forestal revisará el documento durante noviembre y su aprobación permitiría postular a fondos de restauración del bosque nativo. Las comunidades venían planteando esta demanda desde hace varios años ante el ministerio de agricultura y la autoridad.',
      },
      atribucion: { ...ATRIBUCION, autor: 'Antonio Paz Cardona', tituloOriginal: 'Comunidad de Curarrehue presenta un plan de manejo para su bosque nativo ante la corporación' },
      categoria: 'Territorio y Tierras',
      foto: FOTO,
      avisoIndependencia: 'Esta nota menciona a una organización que es cliente de impactoindigena.legal.',
    })
    expect(r.conFoto).toBe(false)
    expect(r.avisos).toEqual([])
  })

  it('un titular que no cabe en cuatro líneas vuelve como aviso de espacio, nunca recortado', async () => {
    const r = await renderHistoria({
      lamina: { titulo: 'palabra '.repeat(40).trim(), texto: LAMINA.texto },
      atribucion: ATRIBUCION,
      categoria: '',
    })
    expect(r.avisos.some((a) => a.tipo === 'espacio' && /titular/.test(a.mensaje))).toBe(true)
  })

  it('un texto de más de seis líneas vuelve como aviso de espacio', async () => {
    const r = await renderHistoria({ lamina: { titulo: LAMINA.titulo, texto: 'frase de relleno '.repeat(60).trim() }, atribucion: ATRIBUCION, categoria: '' })
    expect(r.avisos.some((a) => a.tipo === 'espacio' && /texto/.test(a.mensaje))).toBe(true)
  })

  it('el aviso de independencia cabe en su hueco de tres líneas', async () => {
    const r = await renderHistoria({
      lamina: LAMINA, atribucion: ATRIBUCION, categoria: '',
      avisoIndependencia: 'Esta nota menciona a organizaciones que son o fueron clientes de impactoindigena.ai y de impactoindigena.legal.',
    })
    expect(r.avisos).toEqual([])
  })

  it('un original con título larguísimo avisa en vez de recortarlo', async () => {
    const r = await renderHistoria({
      lamina: LAMINA, categoria: '',
      atribucion: { ...ATRIBUCION, tituloOriginal: 'título original larguísimo '.repeat(30).trim() },
    })
    expect(r.avisos.some((a) => /título original/.test(a.mensaje))).toBe(true)
  })

  it('un carácter que DM Sans no tiene y no se puede sustituir se avisa, no sale como cuadro vacío', async () => {
    const r = await renderHistoria({ lamina: { titulo: LAMINA.titulo, texto: 'La palabra ɨ no está en la fuente de la marca.' }, atribucion: ATRIBUCION, categoria: '' })
    expect(r.avisos.some((a) => /carácter que la tipografía de la marca no tiene/.test(a.mensaje))).toBe(true)
  })
})

describe('paraDibujar (glifos que DM Sans no tiene)', () => {
  it('sustituye la ʻokina y el apóstrofo modificador por sus equivalentes tipográficos', () => {
    expect(paraDibujar('Hawaiʻi')).toBe('Hawai‘i')
    expect(paraDibujar('puʼa')).toBe('pu’a')
  })

  it('no toca lo que la fuente sí tiene: macrones, ñ, ü, comillas', () => {
    const ok = 'Māori ñandú pingüino «cita» “otra”'
    expect(paraDibujar(ok)).toBe(ok)
  })
})

describe('firmaDeHistoria', () => {
  it('«Reporteó» para una nota', () => {
    expect(firmaDeHistoria(ATRIBUCION, false)).toBe('Reporteó: BioBío Chile · 21 de octubre de 2026')
  })

  it('una columna de opinión no dice «Reporteó»: dice de quién es la opinión y quién la publicó', () => {
    const f = firmaDeHistoria(ATRIBUCION, true)
    expect(f).toBe('Opinión publicada por BioBío Chile · 21 de octubre de 2026')
    expect(f).not.toMatch(/Reporte/)
  })

  it('un comunicado lo firma la organización', () => {
    expect(firmaDeHistoria({ ...ATRIBUCION, comunicadoDe: 'Asociación Gremial' }, false)).toMatch(/^Comunicado de Asociación Gremial/)
  })
})
