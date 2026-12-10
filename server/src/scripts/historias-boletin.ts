/**
 * Historias de Instagram de un boletín: una pantalla (1080×1920) por noticia.
 *
 *   npx tsx src/scripts/historias-boletin.ts --salida <carpeta> [--boletin <id>] [--solo 1,5,9] [--originales <carpeta>] [--ajustes <archivo.json>]
 *
 * Sin `--boletin` toma la edición más reciente del archivo público. Lee el boletín y
 * la ficha de cada noticia por la API pública del sitio (no toca la base de datos),
 * extrae el artículo original de cada una y arma la historia con el MISMO método del
 * carrusel (`services/historiaInstagram.ts`): texto desde el original, candados, foto
 * del medio, aviso de independencia. Una noticia que no pasa los candados no sale, y
 * queda dicho por qué.
 *
 * No publica nada ni escribe en ninguna base: deja archivos en `--salida`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import * as cheerio from 'cheerio'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { extractContent } from '../services/extractor.js'
import { armarHistoria, HistoriaRechazada, type HistoriaArmada } from '../services/historiaInstagram.js'
import type { AvisoIndependencia } from '../lib/avisoClientes.js'

const API = process.env.HISTORIAS_API ?? 'https://impactoindigena.news/api'

interface NotaDelBoletin { n: number; seccion: string; tituloBoletin: string; urlOriginal: string; slug: string | null }

interface FichaPublica {
  sourceUrl: string
  sourceTitle: string
  sourceAuthor: string | null
  imageUrl: string | null
  issue: { name: string } | null
  feed: { title: string; displayTitle: string | null } | null
  independenceNotice: { verticals: string[]; current: boolean; plural: boolean } | null
}

async function getJson<T>(ruta: string): Promise<T> {
  const r = await fetch(`${API}${ruta}`, { signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`${ruta} → HTTP ${r.status}`)
  return (await r.json()) as T
}

function notasDelBoletin(html: string): NotaDelBoletin[] {
  const $ = cheerio.load(html)
  const notas: NotaDelBoletin[] = []
  let seccion = ''
  $('td[style*="white-space: nowrap"], h2').each((_, el) => {
    if ((el as any).tagName === 'td') { seccion = $(el).text().trim(); return }
    const a = $(el).find('a').first()
    const href = a.attr('href')
    if (!href) return
    const ficha = $(el).parent().find('a[href*="/stories/"]').first().attr('href') ?? ''
    notas.push({
      n: notas.length + 1,
      seccion,
      tituloBoletin: a.text().replace(/\s+/g, ' ').trim(),
      urlOriginal: href,
      slug: ficha.match(/\/stories\/([^/?#]+)/)?.[1] ?? null,
    })
  })
  return notas
}

const csv = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`

function arg(nombre: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main() {
  const salida = arg('salida')
  if (!salida) throw new Error('Falta --salida <carpeta>')
  mkdirSync(salida, { recursive: true })
  // Opcional: el texto extraído de cada original, para revisar la historia contra él. Es trabajo, no entrega: son textos de los medios.
  const originales = arg('originales')
  if (originales) mkdirSync(originales, { recursive: true })

  const lista = await getJson<Array<{ id: string; title: string; storyCount: number; sentAt: string | null }>>('/newsletters')
  const id = arg('boletin') ?? lista[0]?.id
  const boletin = await getJson<{ id: string; title: string; html: string; sentAt: string | null; storyCount: number }>(`/newsletters/${id}`)
  const solo = arg('solo')?.split(',').map(Number)
  // Opcional: los ajustes de quien revisó cada historia contra su original. Un JSON por número de nota:
  //   { "2": { "autor": "Liz Kimbrough", "correcciones": ["…"], "esOpinion": true, "sinFoto": true } }
  // `autor: null` deja la firma sin autor. Todo pasa igual por los candados.
  const archivoAjustes = arg('ajustes')
  const ajustes: Record<string, { autor?: string | null; correcciones?: string[]; esOpinion?: boolean; sinFoto?: boolean }> =
    archivoAjustes ? JSON.parse(readFileSync(archivoAjustes, 'utf-8')) : {}
  const notas = notasDelBoletin(boletin.html).filter((n) => !solo || solo.includes(n.n))
  console.log(`Boletín: ${boletin.title}\n  enviado: ${boletin.sentAt} · en la ficha: ${boletin.storyCount} notas · en el HTML: ${notasDelBoletin(boletin.html).length} · a procesar: ${notas.length}\n`)

  const filas: string[] = []
  const hechas: Array<{ n: number; imagen: Buffer }> = []
  let tokens = { entrada: 0, salida: 0 }

  for (const nota of notas) {
    const etiqueta = `${String(nota.n).padStart(2, '0')} ${nota.tituloBoletin.slice(0, 62)}`
    let armada: HistoriaArmada | null = null
    let motivo = ''
    let ficha: FichaPublica | null = null
    try {
      if (!nota.slug) throw new Error('El boletín no enlaza la ficha de esta nota')
      ficha = await getJson<FichaPublica>(`/stories/${nota.slug}`)
      const extraido = await extractContent(ficha.sourceUrl)
      if (!extraido) throw new Error('No se pudo extraer el artículo original (la página no respondió o bloquea la lectura)')
      if (originales) writeFileSync(path.join(originales, `${String(nota.n).padStart(2, '0')}.txt`), extraido.content)
      const fecha = extraido.datePublished ? new Date(extraido.datePublished) : null
      armada = await armarHistoria({
        sourceUrl: ficha.sourceUrl,
        sourceTitle: ficha.sourceTitle,
        sourceContent: extraido.content,
        sourceAuthor: ajustes[String(nota.n)]?.autor !== undefined ? ajustes[String(nota.n)].autor : (ficha.sourceAuthor ?? extraido.author),
        correcciones: ajustes[String(nota.n)]?.correcciones,
        esOpinion: ajustes[String(nota.n)]?.esOpinion,
        sinFoto: ajustes[String(nota.n)]?.sinFoto,
        sourceDatePublished: fecha && !Number.isNaN(fecha.getTime()) ? fecha : null,
        feedName: ficha.feed?.displayTitle || ficha.feed?.title || '',
        tema: ficha.issue?.name ?? nota.seccion,
        aviso: ficha.independenceNotice as AvisoIndependencia | null,
        imagenGuardada: ficha.imageUrl,
      })
      tokens = { entrada: tokens.entrada + armada.tokens.entrada, salida: tokens.salida + armada.tokens.salida }
      const archivo = `historia-${String(nota.n).padStart(2, '0')}-${nota.slug}.jpg`.slice(0, 120)
      writeFileSync(path.join(salida, archivo.endsWith('.jpg') ? archivo : `${archivo}.jpg`), armada.imagen)
      hechas.push({ n: nota.n, imagen: armada.imagen })
      console.log(`✔ ${etiqueta}  [intentos ${armada.intentos}${armada.conFoto ? ', con foto' : ', sin foto'}${armada.esOpinion ? ', OPINIÓN' : ''}${ficha.independenceNotice ? ', AVISO' : ''}]`)
    } catch (err) {
      motivo = err instanceof HistoriaRechazada ? err.message : err instanceof Error ? err.message : String(err)
      console.log(`✘ ${etiqueta}\n    ${motivo}`)
    }
    filas.push([
      nota.n, nota.seccion, armada ? 'ok' : 'NO SALE', armada?.lamina.titulo, armada?.lamina.texto, armada?.atribucion.medio,
      armada?.atribucion.autor, armada?.atribucion.fecha, armada?.esOpinion ? 'sí' : 'no', armada ? (armada.conFoto ? 'sí' : 'no') : '',
      ficha?.independenceNotice ? 'sí' : 'no', ficha?.sourceUrl ?? nota.urlOriginal, nota.slug ? `https://impactoindigena.news/stories/${nota.slug}` : '',
      nota.tituloBoletin, armada?.intentos, ajustes[String(nota.n)] ? 'sí' : 'no', motivo,
    ].map(csv).join(','))
  }

  writeFileSync(path.join(salida, 'historias.csv'), '﻿' + [
    ['n', 'seccion', 'estado', 'titular_de_la_historia', 'texto_de_la_historia', 'medio', 'autor', 'fecha_del_original', 'es_opinion', 'con_foto',
      'tiene_aviso_independencia', 'enlace_nota_original', 'enlace_ficha_en_el_sitio', 'titulo_en_el_boletin', 'intentos', 'ajuste_de_revision', 'motivo_si_no_sale'].join(','),
    ...filas,
  ].join('\n'))

  // Hoja de contacto: todas las historias juntas, para revisarlas de un vistazo.
  const COLS = 6, TW = 270, TH = 480, GAP = 12
  const filasHoja = Math.ceil(hechas.length / COLS)
  if (hechas.length) {
    const hoja = createCanvas(COLS * (TW + GAP) + GAP, filasHoja * (TH + GAP) + GAP)
    const ctx = hoja.getContext('2d')
    ctx.fillStyle = '#2a2623'
    ctx.fillRect(0, 0, hoja.width, hoja.height)
    for (let i = 0; i < hechas.length; i++) {
      const img = await loadImage(hechas[i].imagen)
      ctx.drawImage(img, GAP + (i % COLS) * (TW + GAP), GAP + Math.floor(i / COLS) * (TH + GAP), TW, TH)
    }
    writeFileSync(path.join(salida, 'hoja-de-contacto.jpg'), hoja.toBuffer('image/jpeg', 88))
  }

  console.log(`\nSalieron ${hechas.length} de ${notas.length}. Tokens del modelo: ${tokens.entrada} de entrada, ${tokens.salida} de salida.`)
  console.log(`Carpeta: ${salida}`)
}

main().catch((err) => { console.error(err); process.exit(1) })
