import { config } from '../config.js'
import { createLogger } from '../lib/logger.js'
import { isBlueskyConfigured } from '../lib/bluesky.js'
import { isMastodonConfigured } from '../lib/mastodon.js'
import { isTwitterConfigured } from '../lib/twitter.js'
import { findAutoPostCandidates, findRepeatedFacts, pickBestStoryForSocial } from '../services/socialMedia.js'
import type { AutoPostChannel } from '../services/socialMedia.js'
import { withheldInEnforcedVerticals } from '../services/communityReview.js'
import {
  generateDraft as generateBlueskyDraft,
  publishPost as publishBlueskyPost,
} from '../services/bluesky.js'
import {
  generateDraft as generateMastodonDraft,
  publishPost as publishMastodonPost,
} from '../services/mastodon.js'
import {
  generateDraft as generateTwitterDraft,
  publishPost as publishTwitterPost,
} from '../services/twitter.js'
import prisma from '../lib/prisma.js'
import {
  generateDraft as generateInstagramDraft,
  publishPost as publishInstagramPost,
} from '../services/instagram.js'
import { isInstagramConfigured } from '../lib/instagram.js'
import {
  generateDraft as generateLinkedInDraft,
  publishPost as publishLinkedInPost,
} from '../services/linkedin.js'
import { isLinkedInConfigured } from '../lib/linkedin.js'
import {
  generateDraft as generateFacebookDraft,
  publishPost as publishFacebookPost,
} from '../services/facebook.js'
import { isFacebookConfigured } from '../lib/facebook.js'

const log = createLogger('social_auto_post')

interface ChannelConfig extends AutoPostChannel {
  /** Un borrador `rejected` no pasó los candados y no se publica. */
  generateDraft: (storyId: string) => Promise<{ id: string; status?: string }>
  publishPost: (postId: string) => Promise<unknown>
}

/**
 * Every channel answers "which of these stories have you already published?"
 * and "what have you published lately?" the same way, against its own table.
 * One query per channel instead of one per story, and the same primitive serves
 * both candidate selection and the per-channel skip in the loop below.
 */
type FindManyPublished = (args: {
  where: { storyId?: { in: string[] }; status: { in: string[] }; publishedAt?: { gte: Date } }
  select: { storyId: true }
}) => Promise<Array<{ storyId: string }>>

/**
 * `statuses`: los estados que cuentan como «ya resuelto en este canal». En
 * Instagram también `rejected`: una noticia cuyo carrusel o pie no pasó los
 * candados no se vuelve a elegir en cada corrida. No vale para
 * `publishedSince`: lo rechazado nadie lo vio, así que su hecho no está contado.
 */
function channelHistory(
  findMany: FindManyPublished,
  statuses: string[] = ['published'],
): Pick<AutoPostChannel, 'publishedStoryIds' | 'publishedSince'> {
  return {
    publishedStoryIds: async (storyIds) => {
      if (storyIds.length === 0) return new Set()
      const rows = await findMany({
        where: { storyId: { in: storyIds }, status: { in: statuses } },
        select: { storyId: true },
      })
      return new Set(rows.map((row) => row.storyId))
    },
    publishedSince: async (since) => {
      const rows = await findMany({
        where: { status: { in: ['published'] }, publishedAt: { gte: since } },
        select: { storyId: true },
      })
      return rows.map((row) => row.storyId)
    },
  }
}

function getEnabledChannels(): ChannelConfig[] {
  const channels: ChannelConfig[] = []

  if (config.bluesky.autoPost.enabled && isBlueskyConfigured()) {
    channels.push({
      name: 'bluesky',
      ...channelHistory((args) => prisma.blueskyPost.findMany(args)),
      generateDraft: (storyId) => generateBlueskyDraft(storyId),
      publishPost: (postId) => publishBlueskyPost(postId),
    })
  }

  if (config.mastodon.autoPost.enabled && isMastodonConfigured()) {
    channels.push({
      name: 'mastodon',
      ...channelHistory((args) => prisma.mastodonPost.findMany(args)),
      generateDraft: (storyId) => generateMastodonDraft(storyId),
      publishPost: (postId) => publishMastodonPost(postId),
    })
  }

  if (config.twitter.autoPost.enabled && isTwitterConfigured()) {
    channels.push({
      name: 'twitter',
      ...channelHistory((args) => prisma.twitterPost.findMany(args)),
      generateDraft: (storyId) => generateTwitterDraft(storyId),
      publishPost: (postId) => publishTwitterPost(postId),
    })
  }

  if (config.instagram.autoPost.enabled && isInstagramConfigured()) {
    channels.push({
      name: 'instagram',
      ...channelHistory((args) => prisma.instagramPost.findMany(args), ['published', 'rejected']),
      // Espera el borrador para publicarlo en esta misma corrida (ver
      // GenerateDraftOptions en services/instagram.ts).
      generateDraft: (storyId) => generateInstagramDraft(storyId, { esperar: true }),
      // También espera la publicación: si Meta la rechaza, lanza y la corrida lo
      // registra como fallo del canal, en vez de anotarla como publicada.
      publishPost: (postId) => publishInstagramPost(postId, { esperar: true }),
    })
  }

  // LinkedIn was configurable but never wired in: LINKEDIN_AUTO_POST_ENABLED
  // existed and did nothing, so turning it on posted nothing. Last in the list
  // because its draft renders carousel slides, which is the slowest of the five.
  if (config.linkedin.autoPost.enabled && isLinkedInConfigured()) {
    channels.push({
      name: 'linkedin',
      ...channelHistory((args) => prisma.linkedInPost.findMany(args)),
      generateDraft: (storyId) => generateLinkedInDraft(storyId),
      publishPost: (postId) => publishLinkedInPost(postId),
    })
  }

  if (config.facebook.autoPost.enabled && isFacebookConfigured()) {
    channels.push({
      name: 'facebook',
      ...channelHistory((args) => prisma.facebookPost.findMany(args)),
      generateDraft: (storyId) => generateFacebookDraft(storyId),
      publishPost: (postId) => publishFacebookPost(postId),
    })
  }

  return channels
}

export async function runSocialAutoPost(): Promise<void> {
  log.info('starting social auto-post job')

  const channels = getEnabledChannels()
  if (channels.length === 0) {
    log.info('no social media channels enabled for auto-posting')
    return
  }

  log.info({ channels: channels.map((c) => c.name) }, 'enabled channels')

  const lookbackHours = config.socialAutoPost.lookbackHours
  const candidates = await findAutoPostCandidates(lookbackHours, channels)

  if (candidates.length === 0) {
    log.info('no candidate stories found for social posting')
    return
  }

  log.info({ candidateCount: candidates.length }, 'found candidate stories')

  // B54: lo que cuenta un hecho que un canal ya publicó en los últimos días no
  // es candidata en ese canal. Se saca antes de elegir, para que el modelo no
  // gaste la franja en una nota que no puede salir.
  const repetidas = await findRepeatedFacts(candidates, channels)
  const puedeSalir = (channel: ChannelConfig, id: string) => !repetidas.get(channel.name)?.has(id)
  const elegibles = candidates.filter((id) => channels.some((channel) => puedeSalir(channel, id)))
  if (elegibles.length === 0) {
    log.info({ candidateCount: candidates.length }, 'every candidate tells a fact already published; nothing to post in this run')
    return
  }

  const { storyId, reasoning } = await pickBestStoryForSocial(elegibles)
  log.info({ storyId, reasoning }, 'best story selected for social media')

  for (const channel of channels) {
    try {
      const propias = candidates.filter((id) => puedeSalir(channel, id))
      const resultado = await publicarEnCanal(channel, storyId, propias)
      // La elegida es la misma para todos los canales: si una vertical en
      // enforce la retuvo durante la corrida, no sale en ninguno.
      if (resultado.estado === 'retenida' && resultado.storyId === storyId) break
      if (resultado.estado === 'publicada') await new Promise((resolve) => setTimeout(resolve, 2000))
    } catch (err) {
      log.error({ err, channel: channel.name, storyId }, 'auto-post failed for channel')
    }
  }

  log.info('social auto-post job complete')
}

type ResultadoCanal = {
  estado: 'publicada' | 'omitida' | 'rechazada' | 'retenida'
  storyId: string
}

/**
 * Publica en un canal la elegida y, si los candados rechazan su borrador,
 * prueba con la siguiente mejor candidata (B21, 19-nov-2026).
 *
 * Antes un rechazo dejaba al canal sin publicar en esa franja: del 6 al 19-nov
 * Instagram perdio 9 de 27 franjas (33 %) con 48 a 86 candidatas por corrida.
 * Ninguna regla cambia: el siguiente borrador pasa por los mismos candados. La
 * siguiente la elige el mismo criterio editorial (`pickBestStoryForSocial`)
 * entre las candidatas que este canal no publico, no rechazo y no probo en esta
 * corrida. Tope: `config.socialAutoPost.intentosPorCanal` intentos en total.
 * Los demas canales no cambian de noticia.
 *
 * `candidates` son las de este canal, sin las que repiten un hecho que ya
 * publico. Si la elegida de todos no esta entre ellas, el canal elige la suya
 * (B54): perderia la franja por algo que otro canal todavia no conto.
 */
async function publicarEnCanal(channel: ChannelConfig, primera: string, candidates: string[]): Promise<ResultadoCanal> {
  const configurado = config.socialAutoPost.intentosPorCanal
  const tope = Number.isFinite(configurado) && configurado >= 1 ? configurado : 1
  const probadas = new Set<string>()
  let storyId = primera

  const elegirOtra = async () => {
    const resueltas = await channel.publishedStoryIds(candidates)
    const quedan = candidates.filter((id) => !probadas.has(id) && !resueltas.has(id))
    if (quedan.length === 0) {
      log.info({ channel: channel.name }, 'no quedan candidatas para este canal: no publica en esta corrida')
      return null
    }
    return pickBestStoryForSocial(quedan)
  }

  if (!candidates.includes(primera)) {
    const propia = await elegirOtra()
    if (!propia) return { estado: 'omitida', storyId: primera }
    log.info({ channel: channel.name, repetida: primera, storyId: propia.storyId, reasoning: propia.reasoning }, 'la elegida repite un hecho ya publicado en este canal: elige otra')
    storyId = propia.storyId
  }

  for (let intento = 1; ; intento++) {
    if (intento === 1 && (await channel.publishedStoryIds([storyId])).has(storyId)) {
      log.info({ channel: channel.name, storyId }, 'story already posted (or rejected) on channel, skipping')
      return { estado: 'omitida', storyId }
    }
    probadas.add(storyId)

    log.info({ channel: channel.name, storyId, intento }, 'generating draft')
    const draft = await channel.generateDraft(storyId)

    // `failed` aqui es un borrador que no se llego a armar (el modelo no
    // devolvio el carrusel, fallo el dibujo): no tiene laminas que publicar.
    // El 23-nov-2026 se mando a publicar uno asi y el canal perdio la franja
    // con «No images available». Se trata como un rechazo: siguiente candidata.
    //
    // `generating` llega solo si otro proceso está armando ese borrador (el
    // panel, o una corrida que se solapó): todavía no hay qué publicar, y
    // mandarlo a publicar fallaba con «Can only publish draft posts» y perdía la
    // franja. Se pasa a la siguiente, igual que un rechazo.
    const sinBorrador = draft.status === 'rejected' || draft.status === 'failed' || draft.status === 'generating'

    if (!sinBorrador) {
      // Candidates were filtered minutes ago (LLM pick, drafts, 2 s between
      // channels): a vertical in enforce may have withheld the story since.
      // Check again right before each publish, which cannot be undone.
      if ((await withheldInEnforcedVerticals([storyId])).has(storyId)) {
        log.warn({ channel: channel.name, storyId }, 'story withheld by a vertical in enforce during the run; auto-post stopped')
        return { estado: 'retenida', storyId }
      }

      log.info({ channel: channel.name, postId: draft.id }, 'publishing')
      await channel.publishPost(draft.id)
      log.info({ channel: channel.name, storyId, intento }, 'auto-post published successfully')
      return { estado: 'publicada', storyId }
    }

    // El carrusel o el pie no pasó los candados: no se publica, y el motivo
    // queda en el post para verlo en el panel.
    if (draft.status === 'failed') {
      log.warn({ channel: channel.name, storyId, postId: draft.id, intento }, 'draft generation failed; not published')
    } else if (draft.status === 'generating') {
      log.warn({ channel: channel.name, storyId, postId: draft.id, intento }, 'draft still being generated elsewhere; not published')
    } else {
      log.warn({ channel: channel.name, storyId, postId: draft.id, intento }, 'draft rejected by the carousel guards; not published')
    }
    if (intento >= tope) {
      log.warn({ channel: channel.name, intentos: intento }, 'tope de intentos alcanzado: el canal no publica en esta corrida')
      return { estado: 'rechazada', storyId }
    }

    const siguiente = await elegirOtra()
    if (!siguiente) return { estado: 'rechazada', storyId }
    log.info({ channel: channel.name, storyId: siguiente.storyId, reasoning: siguiente.reasoning, intento: intento + 1 }, 'siguiente candidata tras el rechazo')
    storyId = siguiente.storyId
  }
}
