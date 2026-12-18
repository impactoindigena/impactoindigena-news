import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { HelmetProvider } from 'react-helmet-async'
import DashboardPage from './DashboardPage'
import { adminApi } from '../../lib/admin-api'

// Mock the API module
vi.mock('../../lib/admin-api', () => ({
  adminApi: {
    stories: {
      stats: vi.fn().mockResolvedValue({
        fetched: 10,
        pre_analyzed: 5,
        analyzed: 3,
        selected: 2,
        published: 8,
        rejected: 1,
        trashed: 0,
      }),
    },
    jobs: {
      list: vi.fn().mockResolvedValue([
        {
          id: '1',
          jobName: 'crawl_feeds',
          lastStartedAt: '2025-01-01T00:00:00Z',
          lastCompletedAt: '2025-01-01T00:01:00Z',
          lastError: null,
          enabled: true,
          cronExpression: '0 */6 * * *',
          createdAt: '2025-01-01T00:00:00Z',
          updatedAt: '2025-01-01T00:00:00Z',
        },
      ]),
      run: vi.fn().mockResolvedValue({ message: 'Job triggered' }),
    },
    integrationHealth: {
      get: vi.fn().mockResolvedValue({
        feeds: { totalActive: 0, crawledIn24h: 0, staleFeedsCount: 0, lastCrawledAt: null, recentErrors: [] },
        social: { bluesky: null, mastodon: null, instagram: null, twitter: null, linkedin: null },
        newsletter: null,
      }),
    },
  },
  ApiError: class ApiError extends Error {
    status: number
    constructor(status: number, message: string) {
      super(message)
      this.status = status
    }
  },
}))

function renderDashboard() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <HelmetProvider>
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <DashboardPage />
        </QueryClientProvider>
      </MemoryRouter>
    </HelmetProvider>,
  )
}

describe('DashboardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the page title', () => {
    renderDashboard()
    expect(screen.getByText('Panel')).toBeInTheDocument()
  })

  it('shows story stats after loading', async () => {
    renderDashboard()
    expect(await screen.findByText('10')).toBeInTheDocument()
    expect(screen.getByText('8')).toBeInTheDocument()
  })

  it('shows jobs table after loading', async () => {
    renderDashboard()
    expect(await screen.findByText('Crawl Feeds')).toBeInTheDocument()
  })

  it('renders run buttons for each job', async () => {
    renderDashboard()
    expect(await screen.findByRole('button', { name: 'Ejecutar Crawl Feeds' })).toBeInTheDocument()
  })
})

// El 18-dic el panel decía «5 errores recientes» y había 35 fuentes con error:
// la lista viene cortada en 5 y el número salía de su largo.
describe('DashboardPage · errores recientes de las fuentes', () => {
  const error = (i: number) => ({
    id: `f${i}`,
    title: `Fuente ${i}`,
    lastCrawlError: 'ECONNABORTED',
    lastCrawlErrorAt: '2026-12-18T12:00:00Z',
  })
  const cinco = [0, 1, 2, 3, 4].map(error)
  const salud = (feeds: Record<string, unknown>) => ({
    feeds: { totalActive: 110, crawledIn24h: 105, staleFeedsCount: 5, lastCrawledAt: null, ...feeds },
    social: { bluesky: null, mastodon: null, instagram: null, twitter: null, linkedin: null },
    newsletter: null,
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('dice el total real y cuántas muestra, no el largo de la lista cortada', async () => {
    vi.mocked(adminApi.integrationHealth.get).mockResolvedValue(
      salud({ recentErrors: cinco, recentErrorsTotal: 35 }) as never,
    )
    renderDashboard()
    expect(await screen.findByText(/35 errores recientes/)).toBeInTheDocument()
    expect(screen.getByText(/se muestran 5/)).toBeInTheDocument()
  })

  it('con un servidor anterior al campo cuenta lo que hay, como antes', async () => {
    vi.mocked(adminApi.integrationHealth.get).mockResolvedValue(salud({ recentErrors: cinco }) as never)
    renderDashboard()
    expect(await screen.findByText(/^5 errores recientes$/)).toBeInTheDocument()
    expect(screen.queryByText(/se muestran/)).not.toBeInTheDocument()
  })

  it('en singular y sin aclaración cuando la lista trae todos', async () => {
    vi.mocked(adminApi.integrationHealth.get).mockResolvedValue(
      salud({ recentErrors: [error(0)], recentErrorsTotal: 1 }) as never,
    )
    renderDashboard()
    expect(await screen.findByText(/^1 error reciente$/)).toBeInTheDocument()
    expect(screen.queryByText(/se muestran/)).not.toBeInTheDocument()
  })
})
