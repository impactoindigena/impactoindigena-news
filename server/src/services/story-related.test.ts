import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockPrisma = vi.hoisted(() => ({ $queryRaw: vi.fn(), story: { findMany: vi.fn() } }))
const mockInvoke = vi.hoisted(() => vi.fn())

vi.mock('../lib/prisma.js', () => ({ default: mockPrisma }))
vi.mock('./llm.js', () => ({
  getLLMByTier: () => ({ withStructuredOutput: () => ({ invoke: mockInvoke }) }),
  getSmallLLM: vi.fn(),
  getMediumLLM: vi.fn(),
  getLargeLLM: vi.fn(),
  rateLimitDelay: vi.fn().mockResolvedValue(undefined),
}))

const { getRelatedStories } = await import('./story.js')

const HOY = new Date('2026-12-24T12:00:00.000Z')
const DIA = 24 * 60 * 60 * 1000
const candidatas = Array.from({ length: 12 }, (_, i) => ({ id: `c${i + 1}`, title: `Título ${i + 1}`, title_label: null }))

/** La base responde primero la noticia y después sus candidatas, por cercanía. */
function baseCon(diasDeEdad: number, cuantas = 12) {
  mockPrisma.$queryRaw
    .mockResolvedValueOnce([{ id: 'origen', title: 'Origen', title_label: null, date_crawled: new Date(HOY.getTime() - diasDeEdad * DIA) }])
    .mockResolvedValueOnce(candidatas.slice(0, cuantas))
}

// B78, 24-dic-2026. Cada visita a una noticia fuera de la memoria del servidor le
// pagaba una llamada al modelo, y los robots recorren el archivo entero.
describe('getRelatedStories · cuándo usa la IA', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.$queryRaw.mockReset()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(HOY)
    mockPrisma.story.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id, slug: id, title: id })))
    mockInvoke.mockResolvedValue({ selectedIds: ['c7', 'c2', 'c9', 'c1'] })
  })

  afterEach(() => { vi.useRealTimers() })

  it('una noticia reciente las elige con la IA', async () => {
    baseCon(3)
    const r = await getRelatedStories('noticia-reciente')
    expect(mockInvoke).toHaveBeenCalledTimes(1)
    expect(r.map((s) => s.id)).toEqual(['c7', 'c2', 'c9', 'c1'])
  })

  it('una noticia de más de 14 días usa el orden de la base y no llama al modelo', async () => {
    baseCon(15)
    const r = await getRelatedStories('noticia-vieja')
    expect(mockInvoke).not.toHaveBeenCalled()
    expect(r.map((s) => s.id)).toEqual(['c1', 'c2', 'c3', 'c4'])
  })

  it('justo a los 14 días todavía usa la IA', async () => {
    baseCon(14)
    await getRelatedStories('noticia-en-el-borde')
    expect(mockInvoke).toHaveBeenCalledTimes(1)
  })

  it('con cuatro candidatas o menos no hay nada que elegir, sea reciente o no', async () => {
    baseCon(1, 3)
    const r = await getRelatedStories('noticia-con-pocas')
    expect(mockInvoke).not.toHaveBeenCalled()
    expect(r.map((s) => s.id)).toEqual(['c1', 'c2', 'c3'])
  })
})
