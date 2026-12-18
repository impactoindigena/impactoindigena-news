import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LinkedInDraftPanel } from './LinkedInDraftPanel'
import type { LinkedInPost } from '@shared/types'

/**
 * 18-dic-2026 (H13). Igual que en Instagram (H6), el botón «Cancel» del panel
 * BORRABA el borrador: quien abría uno solo para leerlo lo perdía al cerrarlo.
 *
 * Aquí se puede dejar de borrar sin riesgo porque el servidor reutiliza el
 * borrador al volver a pedirlo y reemplaza solo el fallido (`generateDraft` en
 * `services/linkedin.ts`), y la lista de /admin/linkedin tiene su propio
 * «Eliminar» con confirmación.
 */
function borrador(): LinkedInPost {
  return {
    id: 'li-1',
    storyId: 'story-1',
    status: 'draft',
    postText: 'Un texto de prueba.',
    slideUrls: [],
    error: null,
    story: {
      title: 'Título de prueba',
      titleLabel: null,
      sourceUrl: 'https://example.com/original',
      slug: 'nota-de-prueba',
      feed: { title: 'Medio de prueba', displayTitle: null },
    },
  } as unknown as LinkedInPost
}

function pintar() {
  const onClose = vi.fn()
  const onPublish = vi.fn().mockResolvedValue(undefined)
  const onUpdate = vi.fn().mockResolvedValue(undefined)
  render(<LinkedInDraftPanel open onClose={onClose} draft={borrador()} onPublish={onPublish} onUpdate={onUpdate} />)
  return { onClose, onPublish, onUpdate }
}

describe('LinkedInDraftPanel · cerrar no destruye el borrador', () => {
  it('el botón del pie dice «Cerrar» y no «Cancel»', () => {
    pintar()
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^cancel/i })).not.toBeInTheDocument()
  })

  it('«Cerrar» cierra el panel sin publicar ni guardar nada', async () => {
    const { onClose, onPublish, onUpdate } = pintar()
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onPublish).not.toHaveBeenCalled()
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('el panel ya no ofrece ninguna acción de borrado', () => {
    pintar()
    expect(screen.queryByRole('button', { name: /borrar|eliminar|descartar|delete/i })).not.toBeInTheDocument()
  })
})
