import { HumanMessage } from '@langchain/core/messages'
import { createLogger } from '../lib/logger.js'
import { withRetry } from '../lib/retry.js'
import { config } from '../config.js'
import { fotoDelMedio } from '../lib/fotoDelMedio.js'
import { fetchOgImage } from '../lib/extract-og-image.js'
import { revisarCarrusel, temaRespaldado, type CarouselAviso, type CarouselSlideText } from '../lib/storyCarouselGuards.js'
import { emisorRespaldado } from '../lib/firmaDelOriginal.js'
import { fraseDelAviso, type AvisoIndependencia } from '../lib/avisoClientes.js'
import { renderHistoria } from '../lib/historiaRender.js'
import type { CarouselAttribution } from '../lib/storyCarouselRender.js'
import { buildHistoriaPrompt } from '../prompts/historia-instagram.js'
import { historiaInstagramSchema } from '../schemas/llm.js'
import { getLLMByTier, rateLimitDelay } from './llm.js'
import {
  StoryCarouselError, atribucionDeDatos, limpiarLamina, recortar, sinEtiquetasSobrePersonas, sinFirmaDelModelo,
} from './storyCarousel.js'

const log = createLogger('historia-instagram')

/**
 * Una historia de Instagram por noticia, armada desde el ARTÍCULO ORIGINAL.
 *
 * Es el carrusel de una noticia (`services/storyCarousel.ts`) reducido a una
 * pantalla, con las mismas reglas y los mismos candados: el texto sale del
 * original y nunca del resumen que escribe la IA de Voces (decisión del director,
 * 25-oct-2026), cada historia nombra al medio, su título y su autor, la foto es
 * del medio o no hay foto, y cualquier aviso de los candados la rechaza: no hay
 * editor que lo corrija a mano.
 *
 * No toca la base de datos: recibe la noticia ya armada. Quien la llama decide de
 * dónde sale (el script `historias-boletin.ts` la lee de la API pública del sitio
 * y del artículo; una ruta del panel podría leerla de la base).
 */

export interface HistoriaEntrada {
  sourceUrl: string
  /** El título con que el medio publicó la nota. */
  sourceTitle: string
  /** El texto del artículo original, tal como lo extrajo el rastreador. */
  sourceContent: string
  sourceAuthor?: string | null
  sourceDatePublished?: Date | null
  /** El nombre del feed del medio, para firmar cuando la URL no lo dice. */
  feedName: string
  /** El tema de Voces (la sección del boletín), para la píldora. */
  tema: string
  /** El aviso genérico de la regla 2, ya calculado por el sitio; null si la nota no menciona a un cliente. */
  aviso?: AvisoIndependencia | null
  /** La imagen que el sitio ya guarda para la noticia; solo se usa si es del medio. */
  imagenGuardada?: string | null
  /**
   * Correcciones de quien revisó la historia contra el original, que van al modelo en
   * todos los intentos junto a las de los candados. Son instrucciones sobre lo que el
   * original dice, no texto para pegar: lo que escriba el modelo igual pasa los candados.
   */
  correcciones?: string[]
  /** Fuerza la marca de opinión cuando el original lo es y las señales de la dirección no lo dicen. */
  esOpinion?: boolean
  /** Deja la historia sin foto cuando la del medio no es de la noticia (p. ej. el logotipo genérico del sitio). */
  sinFoto?: boolean
}

export interface HistoriaArmada {
  /** JPEG de 1080×1920. */
  imagen: Buffer
  lamina: CarouselSlideText
  atribucion: CarouselAttribution
  esOpinion: boolean
  conFoto: boolean
  /** Cuántos textos pidió al modelo hasta que uno pasó los candados. */
  intentos: number
  /** Tokens del modelo en todos los intentos, para el costo. */
  tokens: { entrada: number; salida: number }
}

/** La historia no pasó los candados en ninguno de los intentos. Dice por qué. */
export class HistoriaRechazada extends Error {
  constructor(message: string, public avisos: CarouselAviso[] = [], public intentos = 0) {
    super(message)
    this.name = 'HistoriaRechazada'
  }
}

const RUTA_DE_OPINION = /\/(opini[oó]n|opiniones|columnas?|columnistas?|editoriales?|op-ed|oped|commentary)(\/|$)/i
const AUTOR_DE_SECCION = /opini[oó]n/i

/**
 * Si el original es una columna de opinión y no una nota del medio. Una columna
 * no se presenta como noticia: la historia lo dice en la píldora y en la firma,
 * y el texto atribuye todo a su autor. Lo marca la sección en la dirección o la
 * firma («ICT Opinion»); no es un clasificador, y una columna sin ninguna de las
 * dos señales pasa por nota. Medido el 7-dic-2026 sobre las 26 notas del boletín
 * N° 49: 2 columnas (heraldodemexico.com.mx/opinion y ictnews.org/opinion), las
 * dos publicadas en el boletín con titular de hecho.
 */
export function esColumnaDeOpinion(sourceUrl: string, sourceAuthor?: string | null): boolean {
  let ruta = ''
  try { ruta = new URL(sourceUrl).pathname } catch { /* sin ruta */ }
  return RUTA_DE_OPINION.test(ruta) || AUTOR_DE_SECCION.test(sourceAuthor ?? '')
}

/** La foto del medio para la historia, o null: la guardada si es del medio; si no, la og:image del original. */
async function fotoDeLaHistoria(e: HistoriaEntrada): Promise<string | null> {
  return fotoDelMedio(e.imagenGuardada) ?? fotoDelMedio(await fetchOgImage(e.sourceUrl))
}

function entreAvisos(avisos: CarouselAviso[]): string[] {
  return [...new Set(avisos.map((a) => a.mensaje))]
}

export async function armarHistoria(e: HistoriaEntrada, opciones: { intentos?: number } = {}): Promise<HistoriaArmada> {
  const maxIntentos = opciones.intentos ?? 3
  const esOpinion = e.esOpinion ?? esColumnaDeOpinion(e.sourceUrl, e.sourceAuthor)
  const deLaRevision = e.correcciones ?? []
  // «ICT Opinion» es la sección, no una persona: no se firma como autor.
  const atribucion = atribucionDeDatos({
    sourceUrl: e.sourceUrl,
    sourceTitle: e.sourceTitle,
    sourceAuthor: AUTOR_DE_SECCION.test(e.sourceAuthor ?? '') ? null : e.sourceAuthor,
    sourceDatePublished: e.sourceDatePublished ?? null,
    feedName: e.feedName,
  })

  const original = e.sourceContent.trim()
  if (original.length < config.storyCarousel.minSourceChars) {
    throw new StoryCarouselError(
      `El texto del artículo original tiene ${original.length} caracteres, y hacen falta al menos ${config.storyCarousel.minSourceChars} para armar la historia sin inventar.`,
    )
  }

  const foto = e.sinFoto ? null : await fotoDeLaHistoria(e)
  const tema = temaRespaldado(e.tema, original)
  const avisoIndependencia = e.aviso ? fraseDelAviso(e.aviso) : null
  const llm = getLLMByTier(config.storyCarousel.modelTier).withStructuredOutput(historiaInstagramSchema, {
    method: 'functionCalling',
    includeRaw: true,
  })

  const tokens = { entrada: 0, salida: 0 }
  let correcciones: string[] = [...deLaRevision]
  let ultimosAvisos: CarouselAviso[] = []

  for (let intento = 1; intento <= maxIntentos; intento++) {
    const prompt = buildHistoriaPrompt(
      {
        sourceTitle: e.sourceTitle,
        sourceContent: recortar(original, config.storyCarousel.maxSourceChars),
        publisher: atribucion.medio,
        sourceDate: atribucion.fecha,
      },
      { esOpinion, correcciones },
    )

    await rateLimitDelay()
    const { raw, parsed } = await withRetry(() => llm.invoke([new HumanMessage(prompt)]))
    const uso = (raw as any)?.usage_metadata
    tokens.entrada += uso?.input_tokens ?? 0
    tokens.salida += uso?.output_tokens ?? 0

    if (!parsed) {
      ultimosAvisos = [{ lamina: 0, tipo: 'espacio', mensaje: 'El modelo no devolvió la historia en el formato pedido.' }]
      continue
    }
    const r = parsed as { titulo: string; texto: string; comunicadoDe?: string | null }
    const lamina = sinEtiquetasSobrePersonas(sinFirmaDelModelo(limpiarLamina({ titulo: r.titulo ?? '', texto: r.texto ?? '' })))
    if (!lamina.titulo || !lamina.texto) {
      ultimosAvisos = [{ lamina: 0, tipo: 'espacio', mensaje: 'El modelo devolvió una historia sin titular o sin texto.' }]
      continue
    }

    // Los candados sobre el texto, igual que en el carrusel; una cita, una cifra o un pueblo que el medio no dice rechazan.
    const avisosDeTexto = revisarCarrusel([lamina], null, original, atribucion.fecha)
    const firmada = { ...atribucion, comunicadoDe: emisorRespaldado(r.comunicadoDe, original) }
    const dibujo = await renderHistoria({
      lamina,
      atribucion: firmada,
      categoria: tema,
      esOpinion,
      foto: foto ? { url: foto, credito: atribucion.medio } : null,
      avisoIndependencia,
    })
    const avisos = [...avisosDeTexto, ...dibujo.avisos]
    if (avisos.length === 0) {
      log.info({ url: e.sourceUrl, intento, conFoto: dibujo.conFoto, esOpinion, ...tokens }, 'historia armada')
      return { imagen: dibujo.imagen, lamina, atribucion: firmada, esOpinion, conFoto: dibujo.conFoto, intentos: intento, tokens }
    }
    ultimosAvisos = avisos
    correcciones = [...deLaRevision, ...entreAvisos(avisos)]
    log.warn({ url: e.sourceUrl, intento, avisos: correcciones }, 'la historia no pasó los candados; se reintenta')
  }

  throw new HistoriaRechazada(
    `No pasó los candados en ${maxIntentos} intentos: ${entreAvisos(ultimosAvisos).join(' · ')}`,
    ultimosAvisos,
    maxIntentos,
  )
}
