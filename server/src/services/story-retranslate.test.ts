import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * Corregir una noticia rehace su inglés (B64). El 24-dic-2026 se corrigieron
 * ocho en español y las ocho siguieron con el error en inglés: el panel no tiene
 * esos campos, y el rescate de traducciones solo mira las que no tienen inglés.
 */
const mockPrisma = vi.hoisted(() => ({
  story: { findUnique: vi.fn(), update: vi.fn() },
  $transaction: vi.fn((fn: any) => fn(mockPrisma)),
}))
const retranslate = vi.hoisted(() => vi.fn())
const fetchForEmbedding = vi.hoisted(() => vi.fn())
const generateEmbedding = vi.hoisted(() => vi.fn())

vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('./communityReview.js', () => ({ registerCommunityReviews: vi.fn() }))
vi.mock('./translation.js', async (original) => ({
  ...(await original<typeof import('./translation.js')>()),
  retranslateInBackground: retranslate,
}))
vi.mock('../lib/vectors.js', () => ({
  searchByEmbedding: vi.fn(),
  fetchStoryForEmbedding: fetchForEmbedding,
  saveEmbeddingTx: vi.fn(),
}))
vi.mock('./embedding.js', () => ({
  generateEmbeddingForContent: generateEmbedding,
  generateSearchEmbedding: vi.fn(),
  ensureEmbedding: vi.fn(),
  ensureEmbeddings: vi.fn(),
}))

const { updateStory } = await import('./story.js')
const { SIN_INGLES } = await import('./translation.js')

const GUARDADA = {
  slug: 'ya-tiene',
  datePublished: new Date('2026-10-01'),
  titleLabel: 'Etiqueta',
  title: 'Título con error',
  summary: 'Resumen.',
  quote: 'Una cita.',
  marketingBlurb: null,
  relevanceSummary: 'Por qué importa.',
}
/** Lo que manda el panel al guardar: todos los campos, hayan cambiado o no. */
const FORMULARIO = {
  status: 'published',
  titleLabel: 'Etiqueta',
  title: 'Título con error',
  summary: 'Resumen.',
  quote: 'Una cita.',
  quoteAttribution: null,
  marketingBlurb: null,
  relevanceSummary: 'Por qué importa.',
  relevanceReasons: 'Motivos.',
}
const guardado = () => mockPrisma.story.update.mock.calls[0][0].data

describe('updateStory rehace el inglés de lo corregido', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.story.findUnique.mockResolvedValue(GUARDADA)
    mockPrisma.story.update.mockResolvedValue({ id: 'x', status: 'published' })
    fetchForEmbedding.mockResolvedValue({ id: 'x', status: 'published', title: 't', titleLabel: null, summary: 's' })
    generateEmbedding.mockResolvedValue(null)
  })

  it.each(['titleLabel', 'title', 'summary', 'quote', 'marketingBlurb', 'relevanceSummary'])(
    'al cambiar %s borra el inglés en el mismo guardado y lo vuelve a traducir',
    async (campo) => {
      await updateStory('x', { ...FORMULARIO, [campo]: 'Texto corregido' })
      expect(mockPrisma.story.update).toHaveBeenCalledTimes(1)
      expect(guardado()).toMatchObject({ [campo]: 'Texto corregido', ...SIN_INGLES })
      expect(retranslate).toHaveBeenCalledExactlyOnceWith('x')
    },
  )

  it('guardar sin cambiar ningún texto no toca el inglés ni gasta IA', async () => {
    await updateStory('x', FORMULARIO)
    expect(guardado()).not.toHaveProperty('titleEn')
    expect(retranslate).not.toHaveBeenCalled()
  })

  it('cambiar solo lo que no se traduce tampoco: motivos, atribución, puntaje', async () => {
    await updateStory('x', { ...FORMULARIO, relevanceReasons: 'Otros', quoteAttribution: 'Otra persona', relevance: 7 })
    expect(guardado()).not.toHaveProperty('titleEn')
    expect(retranslate).not.toHaveBeenCalled()
  })

  it('vacío y nulo son lo mismo: el panel manda null donde la base tiene texto vacío', async () => {
    mockPrisma.story.findUnique.mockResolvedValue({ ...GUARDADA, marketingBlurb: '' })
    await updateStory('x', FORMULARIO)
    expect(retranslate).not.toHaveBeenCalled()
  })

  it('borrar un texto también borra su inglés', async () => {
    await updateStory('x', { ...FORMULARIO, quote: null })
    expect(guardado()).toMatchObject({ quote: null, quoteEn: null })
    expect(retranslate).toHaveBeenCalledOnce()
  })

  it('una noticia que no está publicada pierde el inglés viejo, pero se traduce recién al publicarse', async () => {
    mockPrisma.story.update.mockResolvedValue({ id: 'x', status: 'selected' })
    await updateStory('x', { title: 'Texto corregido' })
    expect(guardado()).toMatchObject(SIN_INGLES)
    expect(retranslate).not.toHaveBeenCalled()
  })

  it('si el guardado falla no se traduce nada', async () => {
    generateEmbedding.mockRejectedValue(new Error('embedding caído'))
    await expect(updateStory('x', { ...FORMULARIO, title: 'Texto corregido' })).rejects.toThrow('embedding caído')
    expect(mockPrisma.story.update).not.toHaveBeenCalled()
    expect(retranslate).not.toHaveBeenCalled()
  })

  it('una noticia que no existe sigue dando el error de siempre', async () => {
    mockPrisma.story.findUnique.mockResolvedValue(null)
    mockPrisma.story.update.mockRejectedValue({ code: 'P2025' })
    fetchForEmbedding.mockResolvedValue(null)
    await expect(updateStory('x', { title: 'Texto corregido' })).rejects.toMatchObject({ code: 'P2025' })
    expect(retranslate).not.toHaveBeenCalled()
  })
})
