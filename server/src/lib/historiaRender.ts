import { createCanvas, type Image } from '@napi-rs/canvas'
import { C, FONT, SCALE, drawPill, drawLogo } from './carouselGen.js'
import { AI_LABEL } from './ai-label.js'
import { firmaDelOriginal } from './firmaDelOriginal.js'
import {
  medir, dibujarLineas, cargarFotoPrincipal, avisoDeEspacio, dibujarFotoEnmarcada,
  type Bloque, type CarouselAttribution, type FotoDeNoticia,
} from './storyCarouselRender.js'
import type { CarouselAviso, CarouselSlideText } from './storyCarouselGuards.js'

/**
 * Una historia de Instagram de Impacto Indígena News: UNA pantalla vertical
 * (9:16, 1080×1920) por noticia.
 *
 * Mismo lienzo, paleta, tipografía y logo que el carrusel (`carouselGen.ts`), y
 * las mismas reglas que `storyCarouselRender.ts`, que son del director:
 *
 *  · LA FOTO ES DEL MEDIO, O NO HAY FOTO (29-oct-2026). Con crédito «Foto:
 *    <medio>»; nunca una imagen de IA ni la tarjeta compuesta.
 *  · EL TEXTO NO CEDE ni una línea por la foto. La foto se dibuja solo si, con el
 *    texto ya medido, queda sitio para un marco de `MARCO_MIN`; si no, la
 *    historia sale sin foto.
 *  · NUNCA RECORTA EN SILENCIO. Un texto que no cabe vuelve como aviso `espacio`.
 *  · LA LÍNEA DE IA va dibujada por el código, entera (regla binaria).
 *  · LA FUENTE, EL TÍTULO Y EL AUTOR del original (art. 71 B de la Ley 17.336)
 *    van en el pie de la pantalla, junto a la firma «Reporteó».
 *  · El aviso de independencia (regla 2), cuando la nota menciona a un cliente.
 *
 * LO PROPIO DE UNA HISTORIA. Instagram tapa con su interfaz una franja arriba
 * (perfil y barra de avance) y otra abajo (respuesta y stickers): Meta pide
 * dejar unos 250 px libres arriba y abajo de los 1920. Todo lo que se dibuja
 * queda entre `ZONA_ARRIBA` y `ZONA_ABAJO`, y el hueco de abajo queda limpio
 * para que quien la publique le ponga el sticker de enlace a la nota.
 */

export const HISTORIA_W = 1080
export const HISTORIA_H = 1920

const RW = HISTORIA_W * SCALE
const RH = HISTORIA_H * SCALE
const s = (n: number) => n * SCALE
const M = s(70)
const ANCHO = RW - M * 2

/** Lo que tapa la interfaz de Instagram: 250 px arriba y 250 abajo. */
const ZONA_ARRIBA = s(250)
const ZONA_ABAJO = s(1670)

const LOGO_ALTO = s(64)
/** Donde empieza lo que va bajo el logo: el marco de la foto, o el texto. */
const CONTENIDO_Y = ZONA_ARRIBA + s(10) + LOGO_ALTO + s(36)
const MARCO_MIN = s(380)
const MARCO_MAX = s(640)
const AIRE = s(40)

export interface HistoriaInput {
  lamina: CarouselSlideText
  atribucion: CarouselAttribution
  /** Tema de la noticia para la píldora; vacío = sin píldora. */
  categoria: string
  /** El original es una columna de opinión: la píldora dice OPINIÓN y la firma no dice «Reporteó». */
  esOpinion?: boolean
  /** `null` si la noticia no tiene foto del medio. */
  foto?: FotoDeNoticia | null
  /** La frase del aviso genérico (regla 2), o null. */
  avisoIndependencia?: string | null
}

export interface HistoriaResult {
  /** JPEG de 1080×1920. */
  imagen: Buffer
  /** Textos que no caben. Vacío si todo cabe. */
  avisos: CarouselAviso[]
  /** Si la historia salió con foto del medio. */
  conFoto: boolean
}

/** La firma: «Reporteó: <medio> · <fecha>», o «Comunicado de…», o la de una columna de opinión. */
export function firmaDeHistoria(a: CarouselAttribution, esOpinion: boolean): string {
  if (esOpinion) return `Opinión publicada por ${a.medio}${a.fecha ? ` · ${a.fecha}` : ''}`
  return firmaDelOriginal(a)
}

// El texto que escribe el modelo
const F_TITULO = `700 ${s(64)}px '${FONT}'`, LH_TITULO = s(76), MAX_TITULO = 4
const F_TEXTO = `500 ${s(36)}px '${FONT}'`, LH_TEXTO = s(50), MAX_TEXTO = 6
const PILDORA_PX = s(22), PILDORA_ALTO = s(46), PILDORA_AIRE = s(26)
const GAP_TITULO_TEXTO = s(30)

// El pie, de abajo hacia arriba
const F_FIRMA = `700 ${s(26)}px '${FONT}'`, LH_FIRMA = s(34), MAX_FIRMA = 2
const F_ORIGINAL = `500 ${s(23)}px '${FONT}'`, LH_ORIGINAL = s(31), MAX_ORIGINAL = 3
const F_CREDITO = `500 ${s(22)}px '${FONT}'`, LH_CREDITO = s(30)
const F_AVISO_ROTULO = `700 ${s(20)}px '${FONT}'`, LH_ROTULO = s(28)
const F_AVISO = `500 ${s(22)}px '${FONT}'`, LH_AVISO = s(30), MAX_AVISO = 3
const F_IA = `500 ${s(22)}px '${FONT}'`, LH_IA = s(30), MAX_IA = 2

interface Pie {
  alto: number
  firma: Bloque
  original: Bloque
  credito: string | null
  aviso: Bloque | null
  ia: Bloque
}

function medirPie(ctx: any, input: HistoriaInput, conCredito: boolean): Pie {
  const a = input.atribucion
  const firma = medir(ctx, firmaDeHistoria(a, !!input.esOpinion), F_FIRMA, ANCHO, MAX_FIRMA)
  const original = medir(ctx, `«${a.tituloOriginal}»${a.autor ? ` · ${a.autor}` : ''}`, F_ORIGINAL, ANCHO, MAX_ORIGINAL)
  const credito = conCredito && input.foto ? `Foto: ${input.foto.credito}` : null
  const aviso = input.avisoIndependencia ? medir(ctx, input.avisoIndependencia, F_AVISO, ANCHO, MAX_AVISO) : null
  const ia = medir(ctx, AI_LABEL, F_IA, ANCHO, MAX_IA)
  const alto =
    s(2) + s(26) +
    firma.lineas.length * LH_FIRMA + s(8) +
    original.lineas.length * LH_ORIGINAL +
    (credito ? s(6) + LH_CREDITO : 0) +
    (aviso ? s(16) + LH_ROTULO + aviso.lineas.length * LH_AVISO : 0) +
    s(12) + ia.lineas.length * LH_IA
  return { alto, firma, original, credito, aviso, ia }
}

/** La baseline de una línea cuyo borde superior está en `top`. */
function base(top: number, fontPx: number, lh: number): number {
  return top + (lh - fontPx) / 2 + fontPx * 0.8
}

function fondo(ctx: any): void {
  ctx.fillStyle = C.ink
  ctx.fillRect(0, 0, RW, RH)
  const rg = ctx.createRadialGradient(RW * 0.5, RH * 0.30, 0, RW * 0.5, RH * 0.30, RW * 0.95)
  rg.addColorStop(0, 'rgba(13,95,60,0.42)')
  rg.addColorStop(1, 'rgba(20,17,15,0)')
  ctx.fillStyle = rg
  ctx.fillRect(0, 0, RW, RH)
}

function dibujarPie(ctx: any, pie: Pie, top: number): void {
  ctx.textAlign = 'left'
  ctx.fillStyle = 'rgba(255,255,255,0.18)'
  ctx.fillRect(M, top, ANCHO, s(2))
  let y = top + s(2) + s(26)

  ctx.font = F_FIRMA
  dibujarLineas(ctx, pie.firma.lineas, M, base(y, s(26), LH_FIRMA), LH_FIRMA, C.white)
  y += pie.firma.lineas.length * LH_FIRMA + s(8)

  ctx.font = F_ORIGINAL
  dibujarLineas(ctx, pie.original.lineas, M, base(y, s(23), LH_ORIGINAL), LH_ORIGINAL, C.mute)
  y += pie.original.lineas.length * LH_ORIGINAL

  if (pie.credito) {
    y += s(6)
    ctx.font = F_CREDITO
    ctx.fillStyle = C.mute
    ctx.fillText(pie.credito, M, base(y, s(22), LH_CREDITO))
    y += LH_CREDITO
  }

  if (pie.aviso) {
    y += s(16)
    ctx.font = F_AVISO_ROTULO
    ctx.fillStyle = C.accent
    ctx.fillText('AVISO DE INDEPENDENCIA', M, base(y, s(20), LH_ROTULO))
    y += LH_ROTULO
    ctx.font = F_AVISO
    dibujarLineas(ctx, pie.aviso.lineas, M, base(y, s(22), LH_AVISO), LH_AVISO, C.white)
    y += pie.aviso.lineas.length * LH_AVISO
  }

  // La declaración de IA va dibujada, no en el prompt: es una regla binaria.
  y += s(12)
  ctx.font = F_IA
  dibujarLineas(ctx, pie.ia.lineas, M, base(y, s(22), LH_IA), LH_IA, C.mute)
}

async function dibujarHistoria(input: HistoriaInput): Promise<HistoriaResult> {
  const canvas = createCanvas(RW, RH)
  const ctx = canvas.getContext('2d')
  const imagen: Image | null = await cargarFotoPrincipal(input.foto)

  fondo(ctx)
  await drawLogo(ctx, M, ZONA_ARRIBA + s(10), LOGO_ALTO)

  // El texto se mide antes de decidir nada: es lo que no cede.
  const titulo = medir(ctx, input.lamina.titulo, F_TITULO, ANCHO, MAX_TITULO)
  const texto = medir(ctx, input.lamina.texto, F_TEXTO, ANCHO, MAX_TEXTO)
  const pildora = input.esOpinion ? 'OPINIÓN' : input.categoria ? input.categoria.toUpperCase() : ''
  const altoTexto =
    (pildora ? PILDORA_ALTO + PILDORA_AIRE : 0) +
    titulo.lineas.length * LH_TITULO + GAP_TITULO_TEXTO + texto.lineas.length * LH_TEXTO

  // El pie, con el crédito de la foto si va a haber foto. Si no hay sitio para el marco, se vuelve a medir sin él.
  let pie = medirPie(ctx, input, imagen !== null)
  let textoAbajo = ZONA_ABAJO - pie.alto - AIRE
  let altoMarco = imagen ? Math.min(MARCO_MAX, textoAbajo - CONTENIDO_Y - AIRE - altoTexto) : 0
  const conFoto = imagen !== null && altoMarco >= MARCO_MIN
  if (imagen && !conFoto) {
    pie = medirPie(ctx, input, false)
    textoAbajo = ZONA_ABAJO - pie.alto - AIRE
    altoMarco = 0
  }

  // Todo el grupo (foto + texto) centrado en el hueco entre el logo y el pie.
  const libre = textoAbajo - CONTENIDO_Y
  const altoGrupo = (conFoto ? altoMarco + AIRE : 0) + altoTexto
  let y = CONTENIDO_Y + Math.max(0, (libre - altoGrupo) / 2)

  if (conFoto) {
    dibujarFotoEnmarcada(ctx, imagen!, M, y, ANCHO, altoMarco)
    y += altoMarco + AIRE
  }
  if (pildora) {
    drawPill(ctx, pildora, M, y, PILDORA_PX, C.accent, C.white)
    y += PILDORA_ALTO + PILDORA_AIRE
  }
  ctx.textAlign = 'left'
  ctx.font = F_TITULO
  dibujarLineas(ctx, titulo.lineas, M, base(y, s(64), LH_TITULO), LH_TITULO, C.white, true)
  y += titulo.lineas.length * LH_TITULO + GAP_TITULO_TEXTO
  ctx.font = F_TEXTO
  dibujarLineas(ctx, texto.lineas, M, base(y, s(36), LH_TEXTO), LH_TEXTO, C.white)

  dibujarPie(ctx, pie, ZONA_ABAJO - pie.alto)

  const avisos: CarouselAviso[] = [
    ...avisoDeEspacio(0, 'titular', titulo, MAX_TITULO),
    ...avisoDeEspacio(0, 'texto', texto, MAX_TEXTO),
    ...avisoDeEspacio(0, 'título original', pie.original, MAX_ORIGINAL),
    ...avisoDeEspacio(0, 'firma', pie.firma, MAX_FIRMA),
    ...(pie.aviso ? avisoDeEspacio(0, 'aviso de independencia', pie.aviso, MAX_AVISO) : []),
    ...avisoDeEspacio(0, 'aviso de IA', pie.ia, MAX_IA),
  ]

  // Se dibuja a 2× y se baja a 1080×1920, el tamaño nativo de una historia: subir la imagen grande hace que Instagram la recomprima y ablande el texto.
  const salida = createCanvas(HISTORIA_W, HISTORIA_H)
  salida.getContext('2d').drawImage(canvas, 0, 0, HISTORIA_W, HISTORIA_H)
  return { imagen: salida.toBuffer('image/jpeg', 92), avisos, conFoto }
}

/*
 * GLIFOS QUE LA TIPOGRAFÍA DE LA MARCA NO TIENE. Medido el 7-dic-2026 contra DM
 * Sans: faltan la ʻokina (U+02BB) y el apóstrofo modificador (U+02BC, de las
 * ortografías guaraní y mayas), el saltillo (U+A78C), la oclusiva glotal (U+0294),
 * ɨ y ʉ, y ḥ ṭ ẓ. Se dibujarían como un cuadro vacío («Hawai▯i»). Los macrones
 * maoríes, la ñ y las vocales nasales sí están.
 *
 * Lo que tiene un equivalente tipográfico estándar se sustituye (ʻ → ‘, ʼ → ’).
 * Lo que no, no se cambia por otra letra —eso alteraría la ortografía de una
 * lengua—: se informa como aviso y la historia no se da por buena.
 */
const SUSTITUTOS: Record<string, string> = { '\u02BB': '\u2018', '\u02BC': '\u2019', '\uA78C': '\u2019' }
const SIN_GLIFO = /[\u0294\u0268\u0289\u1E25\u1E6D\u1E93]/gu

export function paraDibujar(texto: string): string {
  return texto.replace(/[\u02BB\u02BC\uA78C]/gu, (c) => SUSTITUTOS[c])
}

function glifosSinSustituto(textos: Array<string | null | undefined>): string[] {
  const faltan = new Set<string>()
  for (const t of textos) for (const m of (t ?? '').matchAll(SIN_GLIFO)) faltan.add(m[0])
  return [...faltan]
}

/** Dibuja la historia. Los caracteres que la fuente no tiene se sustituyen o se avisan, nunca salen como cuadro vacío. */
export async function renderHistoria(input: HistoriaInput): Promise<HistoriaResult> {
  const a = input.atribucion
  const sinSustituto = glifosSinSustituto([
    input.lamina.titulo, input.lamina.texto, a.medio, a.autor, a.tituloOriginal, a.comunicadoDe, input.categoria, input.avisoIndependencia,
  ])
  const r = await dibujarHistoria({
    ...input,
    lamina: { titulo: paraDibujar(input.lamina.titulo), texto: paraDibujar(input.lamina.texto) },
    atribucion: {
      ...a,
      medio: paraDibujar(a.medio),
      autor: a.autor ? paraDibujar(a.autor) : a.autor,
      tituloOriginal: paraDibujar(a.tituloOriginal),
      comunicadoDe: a.comunicadoDe ? paraDibujar(a.comunicadoDe) : a.comunicadoDe,
    },
    categoria: paraDibujar(input.categoria),
    avisoIndependencia: input.avisoIndependencia ? paraDibujar(input.avisoIndependencia) : input.avisoIndependencia,
  })
  const avisosDeGlifos: CarouselAviso[] = sinSustituto.map((c) => ({
    lamina: 0,
    tipo: 'espacio',
    mensaje: `El texto trae «${c}», un carácter que la tipografía de la marca no tiene: se dibujaría como un cuadro vacío. Reescribe esa palabra sin él.`,
  }))
  return { ...r, avisos: [...r.avisos, ...avisosDeGlifos] }
}
