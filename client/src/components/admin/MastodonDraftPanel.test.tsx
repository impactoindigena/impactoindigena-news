import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MastodonDraftPanel, type MastodonDraft } from './MastodonDraftPanel'

/**
 * 18-dic-2026 (H13). El botón «Cancel» borraba el borrador sin avisar ni pedir
 * confirmación, con un nombre que se lee como «cerrar».
 *
 * Aquí el borrado se queda, porque hace un trabajo: `generateDraft` de Mastodon
 * lanza «Story already has a Mastodon post» si queda cualquier registro de la
 * noticia (`services/mastodon.ts`, fijado en `mastodon.test.ts`). Con un borrador
 * olvidado no se podría volver a generar desde Noticias, y el auto-post fallaría
 * en este canal con esa noticia. Lo que se arregla es el nombre y la falta de
 * confirmación: la salida destructiva dice lo que hace y pregunta antes.
 */
const draft: MastodonDraft = {
  id: 'draft-1',
  postText: 'Un texto de prueba.',
  story: {
    title: 'Título de prueba',
    titleLabel: null,
    sourceUrl: 'https://example.com/original',
    slug: 'nota-de-prueba',
    feed: { title: 'Medio de prueba', displayTitle: null },
  },
}

function pintar() {
  const onClose = vi.fn()
  const onDelete = vi.fn().mockResolvedValue(undefined)
  render(
    <MastodonDraftPanel
      open
      onClose={onClose}
      draft={draft}
      onPublish={vi.fn()}
      onUpdate={vi.fn()}
      onDelete={onDelete}
    />,
  )
  return { onClose, onDelete }
}

afterEach(() => vi.restoreAllMocks())

describe('MastodonDraftPanel · descartar es explícito y pide confirmación', () => {
  it('ningún botón se llama «Cancel»; el destructivo dice «Descartar borrador»', () => {
    pintar()
    expect(screen.queryByRole('button', { name: /^cancel/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Descartar borrador' })).toBeInTheDocument()
  })

  it('si no se confirma, no borra y el panel sigue abierto', async () => {
    const confirmar = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { onClose, onDelete } = pintar()
    await userEvent.click(screen.getByRole('button', { name: 'Descartar borrador' }))
    expect(confirmar).toHaveBeenCalledTimes(1)
    expect(onDelete).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('si se confirma, borra ese borrador y cierra', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const { onClose, onDelete } = pintar()
    await userEvent.click(screen.getByRole('button', { name: 'Descartar borrador' }))
    expect(onDelete).toHaveBeenCalledWith('draft-1')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
