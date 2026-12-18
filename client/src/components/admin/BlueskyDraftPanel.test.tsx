import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

/**
 * 18-dic-2026 (H13). El botón «Cancel» borraba el borrador sin avisar ni pedir
 * confirmación, con un nombre que se lee como «cerrar».
 *
 * Aquí el borrado se queda, porque hace un trabajo: `generateDraft` de Bluesky
 * lanza «Story already has a Bluesky post» si queda cualquier registro de la
 * noticia (`services/bluesky.ts`, fijado en `bluesky.test.ts`). Con un borrador
 * olvidado no se podría volver a generar desde Noticias, y el auto-post fallaría
 * en este canal con esa noticia. Lo que se arregla es el nombre y la falta de
 * confirmación: la salida destructiva dice lo que hace y pregunta antes.
 */
describe('BlueskyDraftPanel · descartar es explícito y pide confirmación', () => {
  afterEach(() => vi.restoreAllMocks())

  function pintarConEspias() {
    const onClose = vi.fn()
    const onDelete = vi.fn().mockResolvedValue(undefined)
    render(
      <BlueskyDraftPanel open onClose={onClose} draft={draft} onPublish={vi.fn()} onUpdate={vi.fn()} onDelete={onDelete} />,
    )
    return { onClose, onDelete }
  }

  it('ningún botón se llama «Cancel»; el destructivo dice «Descartar borrador»', () => {
    pintarConEspias()
    expect(screen.queryByRole('button', { name: /^cancel/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Descartar borrador' })).toBeInTheDocument()
  })

  it('si no se confirma, no borra y el panel sigue abierto', async () => {
    const confirmar = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { onClose, onDelete } = pintarConEspias()
    await userEvent.click(screen.getByRole('button', { name: 'Descartar borrador' }))
    expect(confirmar).toHaveBeenCalledTimes(1)
    expect(onDelete).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('si se confirma, borra ese borrador y cierra', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const { onClose, onDelete } = pintarConEspias()
    await userEvent.click(screen.getByRole('button', { name: 'Descartar borrador' }))
    expect(onDelete).toHaveBeenCalledWith('draft-1')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
