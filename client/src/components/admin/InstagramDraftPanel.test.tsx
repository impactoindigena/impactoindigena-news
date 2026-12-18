import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { InstagramDraftPanel } from './InstagramDraftPanel'
import type { InstagramPost } from '@shared/types'

/**
 * 18-dic-2026 (H6). El botón del pie del panel decía «Cancel» y BORRABA el
 * borrador. Se abrió uno solo para leerlo, se cerró con «Cancel» creyendo que
 * cerraba, y al intentar publicarlo el servidor respondió «Post not found».
 *
 * El borrado ya no está en el panel: la lista de /admin/instagram tiene su propio
 * «Eliminar», con confirmación, y volver a pedir el carrusel de la noticia
 * reemplaza un borrador fallido o rechazado (`services/instagram.ts`, generateDraft).
 * Estas pruebas fijan que ninguna salida del panel destruye el registro.
 */
function borrador(overrides: Partial<InstagramPost> = {}): InstagramPost {
  return {
    id: 'ig-1',
    storyId: 'story-1',
    status: 'draft',
    caption: 'Un pie de prueba.',
    slideUrls: [],
    error: null,
    story: {
      title: 'Título de prueba',
      titleLabel: null,
      feed: { title: 'Medio de prueba', displayTitle: null },
      issue: null,
      relevance: 7,
    },
    ...overrides,
  } as unknown as InstagramPost
}

function pintar(draft: InstagramPost) {
  const onClose = vi.fn()
  const onPublish = vi.fn().mockResolvedValue(undefined)
  const onUpdate = vi.fn().mockResolvedValue(undefined)
  const vista = render(
    <InstagramDraftPanel open onClose={onClose} draft={draft} onPublish={onPublish} onUpdate={onUpdate} />,
  )
  return { onClose, onPublish, onUpdate, ...vista }
}

describe('InstagramDraftPanel · cerrar no destruye el borrador', () => {
  it('el botón del pie dice «Cerrar» y no «Cancel»', () => {
    pintar(borrador())
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^cancel/i })).not.toBeInTheDocument()
  })

  it('«Cerrar» cierra el panel sin publicar ni guardar nada', async () => {
    const { onClose, onPublish, onUpdate } = pintar(borrador())
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onPublish).not.toHaveBeenCalled()
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('el panel ya no ofrece ninguna acción de borrado', () => {
    pintar(borrador())
    expect(screen.queryByRole('button', { name: /borrar|eliminar|descartar|delete/i })).not.toBeInTheDocument()
  })

  it('un borrador rechazado se cierra igual y su aviso ya no dice que cancelar lo borra', async () => {
    const { onClose } = pintar(borrador({ status: 'rejected', error: 'La cita no figura en el original.' }))
    const aviso = screen.getByRole('alert')
    expect(aviso).toHaveTextContent('No se publica: no pasó los candados')
    expect(aviso).not.toHaveTextContent(/cancelar lo borra/i)
    expect(aviso).toHaveTextContent(/cerrar no lo borra/i)
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
