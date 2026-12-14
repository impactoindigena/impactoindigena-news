import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { BlueskyDraftPanel, type BlueskyDraft } from './BlueskyDraftPanel'
import { SITE_HOST } from '../../config'

/**
 * 13-dic-2026 (11A17). La vista previa del enlace de la tarjeta decía
 * «actuallyrelevant.com/stories/…», el dominio del proyecto original, mientras el
 * servidor arma el enlace real con `config.siteUrl` (`services/bluesky.ts`). Quien
 * revisaba el borrador veía una dirección que no es la que se publica.
 */
const draft: BlueskyDraft = {
  id: 'draft-1',
  postText: 'Una nota de prueba.',
  story: {
    title: 'Título de prueba',
    titleLabel: null,
    sourceUrl: 'https://example.com/original',
    slug: 'nota-de-prueba',
    feed: { title: 'Medio de prueba', displayTitle: null },
  },
}

function pintar() {
  return render(
    <BlueskyDraftPanel
      open
      onClose={vi.fn()}
      draft={draft}
      onPublish={vi.fn()}
      onUpdate={vi.fn()}
      onDelete={vi.fn()}
    />,
  )
}

describe('BlueskyDraftPanel · enlace de la tarjeta', () => {
  it('muestra el dominio del sitio, el mismo con el que se arma el enlace real', () => {
    pintar()
    expect(screen.getByText(`${SITE_HOST}/stories/nota-de-prueba`)).toBeInTheDocument()
    expect(SITE_HOST).toBe('impactoindigena.news')
  })

  it('no nombra el dominio del proyecto original', () => {
    pintar()
    expect(document.body.textContent).not.toMatch(/actuallyrelevant/i)
  })
})
