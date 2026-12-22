import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AutoPostChannel } from './socialMedia.js'

const mockPrisma = vi.hoisted(() => ({
  story: {
    findMany: vi.fn(),
  },
  blueskyPost: {
    findMany: vi.fn(),
  },
  mastodonPost: {
    findMany: vi.fn(),
  },
  instagramPost: {
    findMany: vi.fn(),
  },
  twitterPost: {
    findMany: vi.fn(),
  },
}))

const mockLlm = vi.hoisted(() => ({
  invoke: vi.fn(),
}))

vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('./llm.js', () => ({
  getLLMByTier: vi.fn(() => ({
    withStructuredOutput: vi.fn(() => mockLlm),
  })),
  rateLimitDelay: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../prompts/index.js', () => ({
  buildBlueskyPickBestPrompt: vi.fn(() => 'pick prompt'),
}))
const mockWithheld = vi.hoisted(() => vi.fn(async (_ids: string[]) => new Set<string>()))
vi.mock('./communityReview.js', () => ({ withheldInEnforcedVerticals: mockWithheld }))
const mockNearPairs = vi.hoisted(() => vi.fn())
vi.mock('../lib/vectors.js', () => ({ findNearPairs: mockNearPairs }))
const mockConfirm = vi.hoisted(() => vi.fn())
vi.mock('./dedup.js', () => ({ confirmDuplicates: mockConfirm }))

const { findAutoPostCandidates, findRepeatedFacts, pickBestStoryForSocial } = await import('./socialMedia.js')
const { config } = await import('../config.js')

describe('findAutoPostCandidates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // A channel that has published exactly the story IDs it was built with.
  const channel = (name: string, published: string[] = []): AutoPostChannel => ({
    name,
    publishedStoryIds: vi.fn(
      async (storyIds: string[]) => new Set(storyIds.filter((id) => published.includes(id))),
    ),
    publishedSince: vi.fn(async () => published),
  })

  it('returns empty without querying when no channel is enabled', async () => {
    const result = await findAutoPostCandidates(25, [])

    expect(result).toEqual([])
    expect(mockPrisma.story.findMany).not.toHaveBeenCalled()
  })

  it('returns empty when no published stories', async () => {
    mockPrisma.story.findMany.mockResolvedValue([])

    const result = await findAutoPostCandidates(25, [channel('bluesky')])
    expect(result).toEqual([])
  })

  it('returns stories at least one channel has not published', async () => {
    mockPrisma.story.findMany.mockResolvedValue([
      { id: 'story-1' },
      { id: 'story-2' },
      { id: 'story-3' },
    ])

    const result = await findAutoPostCandidates(25, [
      channel('bluesky', ['story-1']),
      channel('mastodon', ['story-2']),
    ])

    // story-1 not on Mastodon, story-2 not on Bluesky, story-3 on neither
    expect(result).toEqual(['story-1', 'story-2', 'story-3'])
  })

  it('excludes stories every enabled channel has published', async () => {
    mockPrisma.story.findMany.mockResolvedValue([
      { id: 'story-1' },
      { id: 'story-2' },
    ])

    const result = await findAutoPostCandidates(25, [
      channel('bluesky', ['story-1', 'story-2']),
      channel('mastodon', ['story-1']),
      channel('instagram', ['story-1']),
    ])

    // story-1 is on all three — excluded; story-2 only on Bluesky — included
    expect(result).not.toContain('story-1')
    expect(result).toContain('story-2')
  })

  // Regression: selection used to query a fixed set of tables instead of the
  // enabled channels, so a channel that was off (or simply absent from that
  // list) kept stories eligible forever and burned an LLM pick on a story
  // every enabled channel had already posted.
  it('ignores channels it was not given', async () => {
    mockPrisma.story.findMany.mockResolvedValue([{ id: 'story-1' }])

    const result = await findAutoPostCandidates(25, [channel('bluesky', ['story-1'])])

    expect(result).toEqual([])
    expect(mockPrisma.twitterPost.findMany).not.toHaveBeenCalled()
  })

  // Decision del director, 2026-10-11: lo que una vertical en enforce no muestra
  // no sale a redes. Se excluye ANTES de preguntar a los canales y antes del LLM.
  it('excludes stories withheld by a vertical in enforce', async () => {
    mockPrisma.story.findMany.mockResolvedValue([{ id: 'story-1' }, { id: 'story-2' }, { id: 'story-3' }])
    mockWithheld.mockResolvedValueOnce(new Set(['story-2']))
    const bluesky = channel('bluesky')

    const result = await findAutoPostCandidates(25, [bluesky])

    expect(mockWithheld).toHaveBeenCalledWith(['story-1', 'story-2', 'story-3'])
    expect(result).toEqual(['story-1', 'story-3'])
    expect(bluesky.publishedStoryIds).toHaveBeenCalledWith(['story-1', 'story-3'])
  })

  it('returns empty without asking the channels when every story is withheld', async () => {
    mockPrisma.story.findMany.mockResolvedValue([{ id: 'story-1' }])
    mockWithheld.mockResolvedValueOnce(new Set(['story-1']))
    const bluesky = channel('bluesky')

    expect(await findAutoPostCandidates(25, [bluesky])).toEqual([])
    expect(bluesky.publishedStoryIds).not.toHaveBeenCalled()
  })
})

// B54, 22-dic-2026: del 18 al 22-dic, 6 de los 9 posts de Instagram contaron dos
// hechos, cada uno con una nota distinta. El canal solo sabia no repetir la nota.
describe('findRepeatedFacts', () => {
  const DIAS = config.socialAutoPost.repeatWindowDays

  beforeEach(() => {
    vi.clearAllMocks()
    mockNearPairs.mockReset().mockResolvedValue([])
    mockConfirm.mockReset().mockResolvedValue([])
    config.socialAutoPost.repeatWindowDays = DIAS
  })
  afterEach(() => { config.socialAutoPost.repeatWindowDays = DIAS })

  const canal = (name: string, recientes: string[]): AutoPostChannel => ({
    name,
    publishedStoryIds: vi.fn(async () => new Set<string>()),
    publishedSince: vi.fn(async () => recientes),
  })
  const par = (candidateId: string, publishedId: string, distance = 0.1) => ({
    candidateId, candidateTitle: `T ${candidateId}`, candidateSummary: `R ${candidateId}`,
    publishedId, publishedTitle: `T ${publishedId}`, publishedSummary: `R ${publishedId}`, distance,
  })
  const plano = (m: Map<string, Set<string>>) => Object.fromEntries([...m].map(([k, v]) => [k, [...v]]))

  it('saca la candidata que cuenta un hecho ya publicado', async () => {
    mockNearPairs.mockResolvedValue([par('yaqui-2', 'yaqui-1')])
    mockConfirm.mockResolvedValue([{ id: 'yaqui-1', isDuplicate: true, reason: 'mismo decreto' }])

    const r = await findRepeatedFacts(['yaqui-2', 'otra'], [canal('instagram', ['yaqui-1'])])

    expect(plano(r)).toEqual({ instagram: ['yaqui-2'] })
    expect(mockConfirm).toHaveBeenCalledWith(
      { title: 'T yaqui-2', summary: 'R yaqui-2' },
      [{ id: 'yaqui-1', title: 'T yaqui-1', summary: 'R yaqui-1' }],
    )
  })

  // El parecido solo acota. Dos lideresas asesinadas quedan a 0.22, tan cerca como
  // dos notas de la misma muerte: sacar por parecido callaria una noticia.
  it('deja la que se parece mucho pero cuenta otro hecho', async () => {
    mockNearPairs.mockResolvedValue([par('nasa', 'senu', 0.05)])
    mockConfirm.mockResolvedValue([{ id: 'senu', isDuplicate: false, reason: 'otra victima' }])

    const r = await findRepeatedFacts(['nasa'], [canal('instagram', ['senu'])])

    expect(plano(r)).toEqual({ instagram: [] })
  })

  it('basta con que repita una de las publicadas que se le parecen, y pregunta una vez por candidata', async () => {
    mockNearPairs.mockResolvedValue([par('c', 'p1', 0.1), par('c', 'p2', 0.2), par('d', 'p1', 0.3)])
    mockConfirm.mockImplementation(async (origen: { title: string }) => origen.title === 'T c'
      ? [{ id: 'p1', isDuplicate: false, reason: '' }, { id: 'p2', isDuplicate: true, reason: '' }]
      : [{ id: 'p1', isDuplicate: false, reason: '' }])

    const r = await findRepeatedFacts(['c', 'd'], [canal('instagram', ['p1', 'p2'])])

    expect(plano(r)).toEqual({ instagram: ['c'] })
    expect(mockConfirm).toHaveBeenCalledTimes(2)
    expect(mockConfirm.mock.calls[0][1].map((p: { id: string }) => p.id)).toEqual(['p1', 'p2'])
  })

  it('la saca solo en el canal que ya lo conto', async () => {
    mockNearPairs.mockResolvedValue([par('c', 'p1')])
    mockConfirm.mockResolvedValue([{ id: 'p1', isDuplicate: true, reason: '' }])

    const r = await findRepeatedFacts(['c'], [canal('instagram', ['p1']), canal('linkedin', ['p9'])])

    expect(plano(r)).toEqual({ instagram: ['c'], linkedin: [] })
  })

  it('compara con lo que cada canal publico en la ventana, sin repetir notas, y con el tope de distancia', async () => {
    const instagram = canal('instagram', ['p1', 'p2']); const linkedin = canal('linkedin', ['p1'])
    const antes = Date.now()

    await findRepeatedFacts(['c'], [instagram, linkedin])

    for (const c of [instagram, linkedin]) {
      const desde = vi.mocked(c.publishedSince).mock.calls[0][0].getTime()
      expect(Math.abs(antes - DIAS * 86_400_000 - desde)).toBeLessThan(5_000)
    }
    expect(mockNearPairs).toHaveBeenCalledWith(['c'], ['p1', 'p2'], config.socialAutoPost.repeatMaxDistance)
  })

  it('sin nada parecido no le pregunta nada al modelo', async () => {
    const r = await findRepeatedFacts(['c'], [canal('instagram', ['p1'])])

    expect(plano(r)).toEqual({ instagram: [] })
    expect(mockConfirm).not.toHaveBeenCalled()
  })

  // Un post repetido es mejor que un canal callado.
  it('si el modelo falla con una candidata, esa queda disponible y las demas se revisan igual', async () => {
    mockNearPairs.mockResolvedValue([par('falla', 'p1'), par('repite', 'p1')])
    mockConfirm.mockImplementation(async (origen: { title: string }) => {
      if (origen.title === 'T falla') throw new Error('el modelo no respondio')
      return [{ id: 'p1', isDuplicate: true, reason: '' }]
    })

    const r = await findRepeatedFacts(['falla', 'repite'], [canal('instagram', ['p1'])])

    expect(plano(r)).toEqual({ instagram: ['repite'] })
  })

  // Con Haiku, 3 de 30 traducciones vinieron con el JSON roto (23-nov-2026).
  it('reintenta una respuesta del modelo mal formada', async () => {
    vi.useFakeTimers()
    try {
      mockNearPairs.mockResolvedValue([par('c', 'p1')])
      mockConfirm
        .mockRejectedValueOnce(Object.assign(new Error('mal formada'), { lc_error_code: 'OUTPUT_PARSING_FAILURE' }))
        .mockResolvedValueOnce([{ id: 'p1', isDuplicate: true, reason: '' }])

      const pendiente = findRepeatedFacts(['c'], [canal('instagram', ['p1'])])
      await vi.runAllTimersAsync()

      expect(plano(await pendiente)).toEqual({ instagram: ['c'] })
    } finally {
      vi.useRealTimers()
    }
  })

  // Lo dicho al director: 7 dias. Y el tope de distancia solo acota lo que se le
  // pregunta al modelo: las repeticiones medidas llegan a 0.27.
  it('por defecto mira 7 dias y pregunta por todo lo que pudo ser una repeticion', () => {
    expect(DIAS).toBe(7)
    expect(config.socialAutoPost.repeatMaxDistance).toBeGreaterThanOrEqual(0.3)
  })

  it.each([0, -1, NaN])('con la ventana en %s queda apagado: ni consulta ni modelo', async (dias) => {
    config.socialAutoPost.repeatWindowDays = dias
    const instagram = canal('instagram', ['p1'])

    const r = await findRepeatedFacts(['c'], [instagram])

    expect(plano(r)).toEqual({ instagram: [] })
    expect(instagram.publishedSince).not.toHaveBeenCalled()
    expect(mockNearPairs).not.toHaveBeenCalled()
  })
})

describe('pickBestStoryForSocial', () => {
  beforeEach(() => vi.clearAllMocks())

  it('returns the only candidate without LLM call', async () => {
    mockPrisma.story.findMany.mockResolvedValue([
      { id: 'story-1', title: 'One', titleLabel: 'A', summary: 'S', relevance: 8, emotionTag: 'calm', issue: null, datePublished: null },
    ])

    const result = await pickBestStoryForSocial(['story-1'])
    expect(result.storyId).toBe('story-1')
    expect(mockLlm.invoke).not.toHaveBeenCalled()
  })

  it('calls LLM to pick from multiple candidates', async () => {
    mockPrisma.story.findMany.mockResolvedValue([
      { id: 'story-1', title: 'One', titleLabel: 'A', summary: 'S1', relevance: 8, emotionTag: 'calm', issue: null, datePublished: null, sourceTitle: 'Source1', relevanceSummary: null },
      { id: 'story-2', title: 'Two', titleLabel: 'B', summary: 'S2', relevance: 7, emotionTag: 'uplifting', issue: null, datePublished: null, sourceTitle: 'Source2', relevanceSummary: null },
    ])
    mockLlm.invoke.mockResolvedValue({ storyId: 'story-2', reasoning: 'More engaging' })

    const result = await pickBestStoryForSocial(['story-1', 'story-2'])
    expect(result.storyId).toBe('story-2')
    expect(result.reasoning).toBe('More engaging')
  })

  it('falls back to first candidate if LLM returns invalid ID', async () => {
    mockPrisma.story.findMany.mockResolvedValue([
      { id: 'story-1', title: 'One', titleLabel: 'A', summary: 'S1', relevance: 8, emotionTag: 'calm', issue: null, datePublished: null, sourceTitle: 'Source1', relevanceSummary: null },
      { id: 'story-2', title: 'Two', titleLabel: 'B', summary: 'S2', relevance: 7, emotionTag: 'calm', issue: null, datePublished: null, sourceTitle: 'Source2', relevanceSummary: null },
    ])
    mockLlm.invoke.mockResolvedValue({ storyId: 'nonexistent', reasoning: 'N/A' })

    const result = await pickBestStoryForSocial(['story-1', 'story-2'])
    expect(result.storyId).toBe('story-1')
  })

  it('throws when no stories found', async () => {
    mockPrisma.story.findMany.mockResolvedValue([])
    await expect(pickBestStoryForSocial(['story-1'])).rejects.toThrow('No stories found')
  })
})
