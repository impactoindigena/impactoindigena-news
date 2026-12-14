import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

/**
 * 13-dic-2026 (11A17). Abrir `/admin/analytics` en frío (pestaña nueva, enlace
 * guardado) terminaba en `/admin`. El proveedor de auth arranca sin sesión y sin
 * «cargando», porque no restaura en las páginas públicas; `AdminLayout` veía «sin
 * sesión» en su primer render y mandaba a `/admin/login` antes de que la
 * restauración terminara. `LoginPage` la completaba y, ya con sesión, iba a
 * `/admin`. Se usa el `AuthProvider` real y solo se simula la red.
 */
const mockAuthApi = vi.hoisted(() => ({
  refresh: vi.fn(),
  me: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
}))

vi.mock('../lib/admin-api', () => ({
  authApi: mockAuthApi,
  adminApi: { feedback: { count: vi.fn(async () => ({ unreadCount: 0 })) } },
  setAccessToken: vi.fn(),
  ApiError: class ApiError extends Error {
    status = 0
  },
}))
vi.mock('../hooks/useJobs', () => ({ useServerTime: () => ({ data: undefined }) }))
vi.mock('../components/admin/CommandPalette', () => ({ default: () => null }))

const { AuthProvider } = await import('../lib/auth')
const { default: AdminLayout } = await import('./AdminLayout')

const USUARIO = { id: 'u1', email: 'director@example.test', name: 'Director', role: 'ADMIN' }

function Ubicacion() {
  const { pathname } = useLocation()
  return <p data-testid="ubicacion">{pathname}</p>
}

function montar(ruta: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <MemoryRouter initialEntries={[ruta]}>
          <Ubicacion />
          <Routes>
            <Route path="/admin" element={<AdminLayout />}>
              <Route index element={<p>PANEL INICIAL</p>} />
              <Route path="analytics" element={<p>PÁGINA DE ANALÍTICA</p>} />
            </Route>
            <Route path="/admin/login" element={<p>PANTALLA DE ACCESO</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('AdminLayout · enlace directo en frío', () => {
  it('con la sesión restaurable, /admin/analytics se queda en /admin/analytics', async () => {
    mockAuthApi.refresh.mockResolvedValue('token')
    mockAuthApi.me.mockResolvedValue(USUARIO)

    montar('/admin/analytics')

    expect(await screen.findByText('PÁGINA DE ANALÍTICA')).toBeInTheDocument()
    expect(screen.getByTestId('ubicacion')).toHaveTextContent('/admin/analytics')
    expect(screen.queryByText('PANTALLA DE ACCESO')).not.toBeInTheDocument()
  })

  it('mientras se restaura la sesión no decide nada: ni el contenido ni el acceso', async () => {
    let terminar!: (t: string) => void
    mockAuthApi.refresh.mockReturnValue(new Promise<string>((r) => { terminar = r }))
    mockAuthApi.me.mockResolvedValue(USUARIO)

    montar('/admin/analytics')

    expect(screen.getByRole('heading', { name: 'Loading' })).toBeInTheDocument()
    expect(screen.queryByText('PANTALLA DE ACCESO')).not.toBeInTheDocument()
    expect(screen.queryByText('PÁGINA DE ANALÍTICA')).not.toBeInTheDocument()

    terminar('token')
    expect(await screen.findByText('PÁGINA DE ANALÍTICA')).toBeInTheDocument()
  })

  it('sin sesión (el refresco falla) sigue mandando al acceso', async () => {
    mockAuthApi.refresh.mockRejectedValue(new Error('401'))

    montar('/admin/analytics')

    await waitFor(() => expect(screen.getByText('PANTALLA DE ACCESO')).toBeInTheDocument())
    expect(screen.getByTestId('ubicacion')).toHaveTextContent('/admin/login')
    expect(screen.queryByText('PÁGINA DE ANALÍTICA')).not.toBeInTheDocument()
  })
})
