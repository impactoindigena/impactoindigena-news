import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { HelmetProvider } from 'react-helmet-async'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18n from '../i18n'
import EmbedPage from './EmbedPage'
import StoryPage from './StoryPage'
import { publicApi } from '../lib/api'

/**
 * Google News es un buscador, no un medio (B69, 23-dic-2026). Lo nombraban la
 * página para incrustar y el texto que se comparte desde la ficha.
 */

const issue = { name: 'Derechos', slug: 'derechos-indigenas' }
const noticia = {
  id: 's1', slug: 'nota', title: 'Restituyen tierras al Pueblo Yaqui', titleEn: 'Land returned to the Yaqui People',
  titleLabel: null, titleLabelEn: null, sourceTitle: 'Titular del medio', sourceAuthor: null,
  sourceUrl: 'https://www.excelsior.com.mx/nacional/nota', datePublished: '2026-12-22T11:00:00Z', dateCrawled: '2026-12-22T09:00:00Z',
  status: 'published', relevancePre: 5, relevance: 6, emotionTag: 'calm', imageUrl: null, narrativeFrame: null,
  summary: `Resumen en español. ${'Palabras del resumen. '.repeat(20)}`, summaryEn: `Summary in English. ${'Words of the summary. '.repeat(20)}`,
  quote: null, quoteEn: null, quoteAttribution: null, relevanceReasons: null, relevanceSummary: null, relevanceSummaryEn: null, antifactors: null,
  marketingBlurb: 'El gobierno restituye tierras.' as string | null, marketingBlurbEn: 'The government returns land.' as string | null,
  issue, feed: { id: 'f', title: 'Google News — Búsqueda Indígena', displayTitle: 'Google News', issue }, body: null, independenceNotice: null,
}

function abrir(ruta: string) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <HelmetProvider>
      <QueryClientProvider client={cliente}>
        <MemoryRouter initialEntries={[ruta]}>
          <Routes>
            <Route path="/embed" element={<EmbedPage />} />
            <Route path="/stories/:slug" element={<StoryPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  )
}

beforeEach(() => {
  vi.spyOn(publicApi.stories, 'related').mockResolvedValue([])
  vi.spyOn(publicApi.stories, 'cluster').mockResolvedValue({ sources: [] })
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await i18n.changeLanguage('es')
})

describe('la página para incrustar', () => {
  it('nombra al medio de la noticia', async () => {
    vi.spyOn(publicApi.stories, 'list').mockResolvedValue({ data: [noticia], total: 1, page: 1, pageSize: 3, totalPages: 1 } as never)
    const { container } = abrir('/embed')
    expect(await screen.findByText(/excelsior\.com\.mx/)).toBeInTheDocument()
    expect(container.textContent).not.toContain('Google News')
  })
})

describe('lo que se comparte desde la ficha', () => {
  /** El texto que lleva el enlace de cada red, sin la dirección de la ficha. */
  async function textoEnX(cambios: Partial<typeof noticia> = {}) {
    vi.spyOn(publicApi.stories, 'get').mockResolvedValue({ ...noticia, ...cambios } as never)
    abrir('/stories/nota')
    const enlace = await screen.findByLabelText('Compartir en X')
    return new URL(enlace.getAttribute('href')!).searchParams.get('text')!
  }

  it('usa el texto para compartir en el idioma del lector', async () => {
    expect(await textoEnX()).toBe('El gobierno restituye tierras.')
    cleanup()
    await i18n.changeLanguage('en')
    expect(await textoEnX()).toBe('The government returns land.')
  })

  it('sin texto usa el resumen, recortado para que quepa en un post de X', async () => {
    const texto = await textoEnX({ marketingBlurb: null, marketingBlurbEn: null })
    expect(texto).toMatch(/^Resumen en español\..*…$/)
    expect(texto.length).toBeLessThanOrEqual(230)
  })

  it('en inglés, sin texto en inglés, va el resumen en inglés y no el texto en español', async () => {
    await i18n.changeLanguage('en')
    expect(await textoEnX({ marketingBlurbEn: null })).toMatch(/^Summary in English\./)
  })

  it('una nota sin traducir conserva el texto en español', async () => {
    await i18n.changeLanguage('en')
    expect(await textoEnX({ marketingBlurbEn: null, summaryEn: null as never })).toBe('El gobierno restituye tierras.')
  })
})
