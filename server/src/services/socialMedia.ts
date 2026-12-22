import { HumanMessage } from '@langchain/core/messages'
import prisma from '../lib/prisma.js'
import { config } from '../config.js'
import { createLogger } from '../lib/logger.js'
import { getLLMByTier, rateLimitDelay } from './llm.js'
import { buildBlueskyPickBestPrompt } from '../prompts/index.js'
import type { StoryForBlueskyPick } from '../prompts/index.js'
import { blueskyPickBestSchema } from '../schemas/bluesky.js'
import { withheldInEnforcedVerticals } from './communityReview.js'
import { confirmDuplicates } from './dedup.js'
import { findNearPairs } from '../lib/vectors.js'
import type { NearPair } from '../lib/vectors.js'
import { isRetryableLLMError, withRetry } from '../lib/retry.js'

const log = createLogger('social-media')

/**
 * The slice of a channel that candidate selection needs: which of these
 * stories it has already published, and what it has published lately. The
 * caller owns the channel list, so selection can never drift from the set of
 * channels that will be posted to.
 */
export interface AutoPostChannel {
  name: string
  publishedStoryIds: (storyIds: string[]) => Promise<Set<string>>
  /** Lo que el canal mostro desde `since`: contra eso se mira si una candidata repite un hecho. */
  publishedSince: (since: Date) => Promise<string[]>
}

/**
 * Find recently published stories that are candidates for social media posting.
 * A story is a candidate if at least one of the given channels has not
 * published it yet.
 *
 * The channels come from the caller rather than a hardcoded list, and that is
 * the point: a disabled channel can never keep a story in the running (which
 * would burn an LLM pick on a story nothing ends up posting), and enabling a
 * channel picks up the backlog on its own.
 *
 * A story that a vertical in enforce does not show (pending, held, or still
 * without a review row) is never a candidate: a story withheld in Voces Mapuche
 * must not become the story of the day on six channels (director's decision,
 * 2026-10-11). See withheldInEnforcedVerticals in communityReview.ts.
 *
 * @returns Array of candidate story IDs
 */
export async function findAutoPostCandidates(
  lookbackHours: number,
  channels: AutoPostChannel[],
): Promise<string[]> {
  if (channels.length === 0) return []

  const since = new Date()
  since.setHours(since.getHours() - lookbackHours)

  const publishedStories = await prisma.story.findMany({
    where: {
      status: 'published',
      datePublished: { gte: since },
      title: { not: null },
      summary: { not: null },
      slug: { not: null },
    },
    select: { id: true },
  })

  if (publishedStories.length === 0) return []

  const withheld = await withheldInEnforcedVerticals(publishedStories.map((s) => s.id))
  if (withheld.size > 0) {
    log.info({ withheld: withheld.size }, 'stories withheld by a vertical in enforce excluded from auto-post')
  }
  const storyIds = publishedStories.map((s) => s.id).filter((id) => !withheld.has(id))
  if (storyIds.length === 0) return []

  // One query per channel, in parallel.
  const postedPerChannel = await Promise.all(
    channels.map((channel) => channel.publishedStoryIds(storyIds)),
  )

  return storyIds.filter((id) => postedPerChannel.some((posted) => !posted.has(id)))
}

/**
 * Por canal, las candidatas que cuentan un hecho que ese canal ya publico en los
 * ultimos `config.socialAutoPost.repeatWindowDays` dias (B54, 22-dic-2026).
 *
 * El canal solo sabia no repetir la misma NOTA. Del 18 al 22-dic, 6 de los 9
 * posts de Instagram contaron dos hechos (la muerte de Raoni y el decreto que
 * devuelve tierras al pueblo yaqui), cada uno con una nota distinta.
 *
 * Tres pasos: la distancia entre huellas dice QUE comparar, el modelo dice si es
 * el mismo hecho y el codigo saca la candidata. El criterio es el del agrupador
 * (`confirmDuplicates`): una novedad sobre el mismo asunto no es una repeticion.
 *
 * Si el modelo falla con una candidata, queda disponible y se registra: un post
 * repetido es mejor que un canal callado.
 */
export async function findRepeatedFacts(
  storyIds: string[],
  channels: AutoPostChannel[],
): Promise<Map<string, Set<string>>> {
  const repetidas = new Map(channels.map((channel) => [channel.name, new Set<string>()]))
  const { repeatWindowDays, repeatMaxDistance } = config.socialAutoPost
  if (!(repeatWindowDays > 0) || storyIds.length === 0) return repetidas

  const since = new Date(Date.now() - repeatWindowDays * 24 * 60 * 60 * 1000)
  const publicadas = await Promise.all(
    channels.map(async (channel) => ({ canal: channel.name, ids: new Set(await channel.publishedSince(since)) })),
  )
  const todas = [...new Set(publicadas.flatMap(({ ids }) => [...ids]))]

  const porCandidata = new Map<string, NearPair[]>()
  for (const par of await findNearPairs(storyIds, todas, repeatMaxDistance)) {
    porCandidata.set(par.candidateId, [...(porCandidata.get(par.candidateId) ?? []), par])
  }

  for (const [storyId, pares] of porCandidata) {
    try {
      const veredictos = await withRetry(() => confirmDuplicates(
        { title: pares[0].candidateTitle, summary: pares[0].candidateSummary },
        pares.map((par) => ({ id: par.publishedId, title: par.publishedTitle, summary: par.publishedSummary })),
      ), { retryOn: isRetryableLLMError })
      const iguales = veredictos.filter((v) => v.isDuplicate)
      if (iguales.length === 0) continue
      const canales = publicadas.filter(({ ids }) => iguales.some((v) => ids.has(v.id))).map(({ canal }) => canal)
      for (const canal of canales) repetidas.get(canal)?.add(storyId)
      log.info(
        { storyId, title: pares[0].candidateTitle, repeats: iguales.map((v) => v.id), channels: canales, reason: iguales[0].reason },
        'candidate tells a fact already published; excluded from auto-post on those channels',
      )
    } catch (err) {
      log.warn({ err, storyId }, 'could not check whether the candidate repeats a published fact; it stays available')
    }
  }

  return repetidas
}

/**
 * Use LLM to pick the best story from a set for social media posting.
 * This is platform-agnostic — it picks based on content quality and engagement potential.
 *
 * Uses the same pick-best prompt as Bluesky (the criteria are universal).
 */
export async function pickBestStoryForSocial(storyIds: string[]): Promise<{ storyId: string; reasoning: string }> {
  const stories = await prisma.story.findMany({
    where: { id: { in: storyIds } },
    include: { issue: true },
  })

  if (stories.length === 0) throw new Error('No stories found')

  // If only one candidate, just return it
  if (stories.length === 1) {
    return { storyId: stories[0].id, reasoning: 'Only one candidate story.' }
  }

  const storiesForPrompt: StoryForBlueskyPick[] = stories.map((s) => ({
    id: s.id,
    title: s.title || s.sourceTitle,
    titleLabel: s.titleLabel || '',
    summary: s.summary || '',
    relevanceSummary: s.relevanceSummary,
    relevance: s.relevance,
    emotionTag: s.emotionTag,
    issueName: s.issue?.name ?? null,
    datePublished: s.datePublished?.toISOString() ?? null,
  }))

  // Reuse the Bluesky pick-best prompt — the criteria (timeliness, emotional appeal,
  // broad relevance, shareability, uniqueness) are universal across social platforms.
  const prompt = buildBlueskyPickBestPrompt(storiesForPrompt)
  const llm = getLLMByTier(config.socialAutoPost.pickModelTier)
  const structuredLlm = llm.withStructuredOutput(blueskyPickBestSchema, { method: 'functionCalling' })

  await rateLimitDelay()
  log.info({ candidateCount: stories.length }, 'picking best story for social media')
  const result = await structuredLlm.invoke([new HumanMessage(prompt)])

  // Validate the returned storyId exists in candidates
  const valid = stories.find((s) => s.id === result.storyId)
  if (!valid) {
    log.warn({ returnedId: result.storyId }, 'LLM returned invalid storyId, falling back to first candidate')
    return { storyId: stories[0].id, reasoning: 'LLM returned invalid ID; selected first candidate.' }
  }

  log.info({ storyId: result.storyId, reasoning: result.reasoning }, 'best story picked for social media')
  return result
}
