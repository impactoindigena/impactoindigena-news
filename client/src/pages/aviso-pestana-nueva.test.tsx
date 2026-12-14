import { describe, it, expect, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { HelmetProvider } from 'react-helmet-async'
import i18n from '../i18n'
import ImprintPage from './ImprintPage'
import ThankYouPage from './ThankYouPage'

/**
 * 13-dic-2026 (11A19, resto de A22). El 24-nov `f7b3a2d` sacó el
 * « (opens in new tab)» fijo de la tarjeta y del pie, pero /imprint y
 * /thank-you seguían con el texto escrito a mano en inglés: seis avisos que
 * un lector de pantalla leía en inglés con el sitio en español. Ahora salen
 * de las traducciones, como en el resto del sitio.
 *
 * Lo que se vigila es cada enlace que abre otra pestaña, no un conteo fijo:
 * si alguien agrega un crédito nuevo a la lista, tiene que traer su aviso.
 *
 * Esto NO cubre el texto visible de las dos páginas, que sigue en inglés
 * (decisión pendiente del director, C35).
 */

afterEach(async () => {
  await i18n.changeLanguage('es')
})

const PAGINAS = [
  { nombre: '/imprint', componente: <ImprintPage /> },
  { nombre: '/thank-you', componente: <ThankYouPage /> },
]

function pintar(componente: React.ReactElement) {
  return render(
    <HelmetProvider>
      <MemoryRouter>{componente}</MemoryRouter>
    </HelmetProvider>,
  )
}

describe('el aviso de pestaña nueva habla el idioma de la interfaz', () => {
  for (const { nombre, componente } of PAGINAS) {
    it(`${nombre}: en español`, () => {
      const { container } = pintar(componente)
      const enlaces = [...container.querySelectorAll('a[target="_blank"]')]
      expect(enlaces.length, 'la página ya no tiene enlaces a pestaña nueva: revisar el test').toBeGreaterThan(0)
      for (const a of enlaces) {
        expect(a.querySelector('.sr-only')?.textContent, `${a.getAttribute('href')} sin aviso en español`).toBe(
          ' (abre en nueva pestaña)',
        )
      }
      expect(container.textContent).not.toContain('opens in new tab')
    })

    it(`${nombre}: en inglés`, async () => {
      await i18n.changeLanguage('en')
      const { container } = pintar(componente)
      const enlaces = [...container.querySelectorAll('a[target="_blank"]')]
      expect(enlaces.length).toBeGreaterThan(0)
      for (const a of enlaces) {
        expect(a.querySelector('.sr-only')?.textContent, `${a.getAttribute('href')} sin aviso en inglés`).toBe(
          ' (opens in new tab)',
        )
      }
      expect(container.textContent).not.toContain('abre en nueva pestaña')
    })
  }
})
