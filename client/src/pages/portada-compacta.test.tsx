/**
 * La portada montada con el snapshot completo y con el compacto: mismo HTML.
 *
 * `lib/portada-compacta.test.ts` prueba las dos funciones que deciden que texto
 * de una historia llega a la portada. Esta prueba cubre lo que aquella no ve:
 * un componente de la portada que empiece a leer, por fuera de esas funciones,
 * un campo que el servidor quita del snapshot
 * (server/src/lib/portada-compacta.ts). Si pasa, el HTML deja de coincidir.
 *
 * Se monta la pagina real -hero, secciones, tarjetas, cita, snippet- con los
 * cinco valores del dial de tono y en los dos idiomas. `SpotlightBand` queda
 * fuera: pide sus datos a otro endpoint y no lee nada del snapshot.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { HelmetProvider } from 'react-helmet-async'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18n from '../i18n'
import HomePage from './HomePage'
import { PositivityProvider } from '../contexts/PositivityContext'
import { CLAVE_DATOS_PORTADA, SELECTOR_FOTO_PRINCIPAL } from '../lib/arranque-portada'
import { pickHero, type StoryBuckets } from '../lib/mix-stories'
import { ISSUE_ORDER } from '../lib/issue-order'
import { PREFIJO_COMPUESTA } from '../lib/story-image'
import { compactarPortada } from '../../../server/src/lib/portada-compacta'

vi.mock('../components/SubscribeProvider', () => ({
  useSubscribe: () => ({ openSubscribe: vi.fn() }),
}))

vi.mock('../components/SpotlightBand', () => ({ default: () => null }))

const RAZONES: (string | null)[] = [
  '**Restitución territorial:** El decreto devuelve hectáreas. Segunda frase. Tercera frase.\n**Agua:** Otro punto.',
  '- **Primero:** con guion. Sigue.\n- Segundo punto',
  'Primer párrafo de una línea.\n\nSegundo párrafo.',
  'Primer párrafo con\nsalto adentro.\n\nSegundo párrafo.',
  'Una sola línea sin saltos.',
  null,
  '',
]
const RELEVANCIAS: (number | null)[] = [8, 7, 4, null, 5]
const TONOS = ['uplifting', 'calm', 'negative'] as const

/**
 * Una portada sintetica con la forma del snapshot real (8 secciones, 3 cubos,
 * 7 historias por cubo) y con todos los campos poblados, tambien los que el
 * recorte quita. Las variantes rotan con periodos distintos para que se crucen.
 */
function armarPortada() {
  let i = 0
  const base = Date.parse('2026-12-21T11:00:00.000Z')

  const historia = (slugSeccion: string, tono: (typeof TONOS)[number]) => {
    const n = i++
    return {
      id: `id-${n}`,
      slug: `historia-${n}`,
      sourceUrl: `https://medio.example/nota-${n}`,
      sourceTitle: `Título original ${n} - Medio`,
      sourceAuthor: `Autora ${n}`,
      title: `Titular ${n} de la portada`,
      titleLabel: n % 4 === 0 ? null : `Rótulo ${n}`,
      dateCrawled: new Date(base - n * 3_600_000 - 86_400_000).toISOString(),
      datePublished: new Date(base - n * 3_600_000).toISOString(),
      status: 'published',
      relevancePre: 8,
      relevance: RELEVANCIAS[n % RELEVANCIAS.length],
      emotionTag: tono === 'negative' ? (n % 2 ? 'frustrating' : 'scary') : tono,
      summary: `Resumen plano ${n}. `.repeat(20),
      quote: n % 2 ? `Cita ${n} de una dirigenta` : null,
      quoteAttribution: n % 2 ? `Vocera ${n}` : null,
      relevanceReasons: RAZONES[n % RAZONES.length],
      relevanceSummary: n % 11 === 0 ? null : `Por qué importa ${n}.`,
      imageUrl: n % 4 === 3 ? null : `https://cdn.example/social/oghero-id-${n}.jpg`,
      narrativeFrame: n % 3 === 0 ? 'alianza' : null,
      titleEn: n % 6 === 0 ? null : `Headline ${n} of the front page`,
      titleLabelEn: n % 4 === 0 ? null : `Label ${n}`,
      summaryEn: n % 17 === 0 ? null : `Plain summary ${n}. `.repeat(20),
      quoteEn: n % 3 ? `Quote ${n} from a leader` : null,
      relevanceSummaryEn: n % 13 === 0 ? null : `Why it matters ${n}.`,
      issue: { name: `Sección ${slugSeccion}`, slug: slugSeccion },
      feed: {
        id: `feed-${n % 9}`,
        title: `Medio ${n % 9}`,
        displayTitle: n % 5 === 0 ? null : `Medio visible ${n % 9}`,
        issue: { name: `Sección ${slugSeccion}`, slug: slugSeccion },
      },
    }
  }

  const issues = ISSUE_ORDER.map((slug, k) => ({
    id: `issue-${k}`,
    name: `Sección ${slug}`,
    slug,
    description: `Descripción larga de ${slug}. `.repeat(10),
    intro: `Introducción de ${slug}. `.repeat(30),
    evaluationIntro: `Cómo se evalúa ${slug}. `.repeat(10),
    evaluationCriteria: ['Criterio uno', 'Criterio dos', 'Criterio tres'],
    makeADifference: [{ label: 'Organización', url: 'https://org.example' }],
    parentId: null,
    children: [],
    sourceNames: ['Medio A', 'Medio B', 'Medio C'],
  }))

  const storiesByIssue = Object.fromEntries(
    ISSUE_ORDER.map((slug) => [
      slug,
      Object.fromEntries(
        TONOS.map((tono) => [tono, Array.from({ length: 7 }, () => historia(slug, tono))]),
      ),
    ]),
  )

  return { issues, storiesByIssue, activeCases: [] }
}

function htmlDeLaPortada(payload: unknown, dial: number): string {
  localStorage.clear()
  localStorage.setItem('ar-positivity', String(dial))
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(CLAVE_DATOS_PORTADA, payload)
  const { container, unmount } = render(
    <QueryClientProvider client={queryClient}>
      <HelmetProvider>
        <MemoryRouter>
          <PositivityProvider>
            <HomePage />
          </PositivityProvider>
        </MemoryRouter>
      </HelmetProvider>
    </QueryClientProvider>,
  )
  const html = container.innerHTML
  unmount()
  return html
}

const completo = armarPortada()
const compacto = compactarPortada(completo)

beforeEach(() => {
  // Nada de esta prueba debe salir a la red; si algo lo intenta, recibe un 404.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
})

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  await i18n.changeLanguage('es')
})

describe('la foto principal de la portada', () => {
  it('es la única con prioridad alta: así la encuentra el arranque para esperar que se pinte', () => {
    const caja = document.createElement('div')
    caja.innerHTML = htmlDeLaPortada(completo, 50)
    const fotos = caja.querySelectorAll(SELECTOR_FOTO_PRINCIPAL)
    const destacada = pickHero(completo.storiesByIssue as unknown as Record<string, StoryBuckets>, 50)
    expect([...fotos].map((f) => f.getAttribute('src'))).toEqual([destacada?.imageUrl])
  })
})

describe('la destacada nombra al medio y habla el idioma del lector', () => {
  /** La portada con el mismo cambio hecho a todas sus historias. */
  function conTodas(cambiar: (h: Record<string, unknown>, n: number) => void) {
    const copia = JSON.parse(JSON.stringify(completo)) as typeof completo
    let n = 0
    for (const cubos of Object.values(copia.storiesByIssue))
      for (const historias of Object.values(cubos))
        for (const h of historias as Record<string, unknown>[]) cambiar(h, n++)
    return copia
  }

  function destacada(payload: unknown, dial: number) {
    const caja = document.createElement('div')
    caja.innerHTML = htmlDeLaPortada(payload, dial)
    const titular = caja.querySelector('h1')!
    return {
      pagina: caja.textContent,
      bajada: titular.nextElementSibling?.textContent,
      firma: titular.parentElement!.querySelector('a[target="_blank"]')?.textContent,
    }
  }

  const DIALES = [0, 25, 50, 75, 100]

  it('una nota que llegó por Google News va firmada por su medio, en todo el dial', () => {
    const porBusqueda = conTodas((h) => {
      h.feed = { ...(h.feed as object), title: 'Google News — Búsqueda Indígena', displayTitle: 'Google News' }
    })
    for (const dial of DIALES) {
      const d = destacada(porBusqueda, dial)
      expect(d.firma, `dial ${dial}`).toBe('medio.example')
      expect(d.pagina, `dial ${dial}`).not.toContain('Google News')
    }
  })

  it('una fuente directa se firma con su nombre y no con su dominio', () => {
    const directas = conTodas((h) => { h.feed = { ...(h.feed as object), title: 'Indian Country Today', displayTitle: null } })
    for (const dial of DIALES) expect(destacada(directas, dial).firma, `dial ${dial}`).toBe('Indian Country Today')
  })

  it('con el sitio en inglés la bajada va en inglés, en todo el dial', async () => {
    const traducidas = conTodas((h, n) => { h.relevance = 8; h.relevanceSummaryEn = `Why it matters ${n}.` })
    await i18n.changeLanguage('en')
    for (const dial of DIALES) expect(destacada(traducidas, dial).bajada, `dial ${dial}`).toMatch(/^Why it matters \d+\.$/)
    await i18n.changeLanguage('es')
    for (const dial of DIALES) expect(destacada(traducidas, dial).bajada, `dial ${dial}`).not.toContain('Why it matters')
  })

  it('en español la bajada empieza con mayúscula aunque el modelo la escriba en minúscula', () => {
    const minusculas = conTodas((h) => { h.relevanceReasons = '**Agua en juego:** la demanda sigue abierta.' })
    for (const dial of DIALES) expect(destacada(minusculas, dial).bajada, `dial ${dial}`).toBe('La demanda sigue abierta.')
  })
})

describe('el titular no sale dos veces', () => {
  // La tarjeta `storycard-` lo trae impreso en su tercio inferior. La portada se
  // monta con todas las imagenes asi: el hero y los tres disenos de seccion.
  const soloTarjetas = JSON.parse(
    JSON.stringify(completo).replace(/https:\/\/cdn\.example\/social\/oghero-/g, `https://pub-abc.r2.dev/social/${PREFIJO_COMPUESTA}`),
  )

  for (const dial of [0, 25, 50, 75, 100]) {
    it(`toda tarjeta va sin su franja impresa, con el dial en ${dial}`, () => {
      const caja = document.createElement('div')
      caja.innerHTML = htmlDeLaPortada(soloTarjetas, dial)
      const tarjetas = [...caja.querySelectorAll<HTMLImageElement>(`img[src*="/${PREFIJO_COMPUESTA}"]`)]
      expect(tarjetas.some((t) => t.matches(SELECTOR_FOTO_PRINCIPAL))).toBe(true)
      expect(tarjetas.length).toBeGreaterThan(10)
      for (const t of tarjetas) {
        expect(t.style.height, t.outerHTML).toBe('150%')
        expect(t.parentElement?.className, t.outerHTML).toContain('overflow-hidden')
      }
    })
  }
})

describe('la portada pinta lo mismo con el snapshot compacto', () => {
  it('el fixture se recorta de verdad', () => {
    const pesoCompleto = JSON.stringify(completo).length
    const pesoCompacto = JSON.stringify(compacto).length
    expect(pesoCompacto).toBeLessThan(pesoCompleto * 0.7)
  })

  for (const idioma of ['es', 'en'] as const) {
    for (const dial of [0, 25, 50, 75, 100]) {
      it(`idioma ${idioma}, dial ${dial}`, async () => {
        await i18n.changeLanguage(idioma)
        const conCompleto = htmlDeLaPortada(completo, dial)
        const conCompacto = htmlDeLaPortada(compacto, dial)

        // Que no sea la comparacion de dos esqueletos: hay hero y hay tarjetas.
        expect(conCompleto).toContain('<h1')
        expect(conCompleto).toMatch(idioma === 'en' ? /Why it matters \d+\./ : /Por qué importa \d+\./)

        expect(conCompacto).toBe(conCompleto)
      })
    }
  }

  it('un recorte de más cambia el HTML: la comparación ve los textos en juego', () => {
    const deMas = JSON.parse(JSON.stringify(compacto)) as typeof completo
    for (const cubos of Object.values(deMas.storiesByIssue)) {
      for (const historias of Object.values(cubos)) {
        for (const h of historias as Record<string, unknown>[]) {
          delete h.summary
          delete h.summaryEn
        }
      }
    }
    expect(htmlDeLaPortada(deMas, 50)).not.toBe(htmlDeLaPortada(completo, 50))
  })
})
