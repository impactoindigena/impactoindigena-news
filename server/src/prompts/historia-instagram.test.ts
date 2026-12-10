import { describe, it, expect } from 'vitest'
import { buildHistoriaPrompt } from './historia-instagram.js'
import { buildStoryCarouselPrompt, BLOQUE_FIDELIDAD, BLOQUE_LENGUAJE } from './story-carousel.js'

const STORY = {
  sourceTitle: 'Comunidad presenta plan',
  sourceContent: 'Texto del artículo original sobre el plan.',
  publisher: 'BioBío Chile',
  sourceDate: '21 de octubre de 2026',
}

describe('buildHistoriaPrompt', () => {
  it('pide una sola pantalla: un titular y un texto', () => {
    const p = buildHistoriaPrompt(STORY)
    expect(p).toMatch(/UNA historia de Instagram/)
    expect(p).toMatch(/titulo: el hecho central como titular, de 6 a 12 palabras/)
    expect(p).toMatch(/texto: de 22 a 32 palabras/)
  })

  it('usa las MISMAS reglas de fidelidad y de lenguaje que el carrusel: un solo texto, no dos copias', () => {
    const historia = buildHistoriaPrompt(STORY)
    const carrusel = buildStoryCarouselPrompt(STORY, false)
    expect(historia).toContain(BLOQUE_FIDELIDAD)
    expect(historia).toContain(BLOQUE_LENGUAJE)
    expect(carrusel).toContain(BLOQUE_FIDELIDAD)
    expect(carrusel).toContain(BLOQUE_LENGUAJE)
  })

  it('las reglas binarias siguen en el prompt: la identidad no se atribuye desde afuera y las citas van letra por letra', () => {
    const p = buildHistoriaPrompt(STORY)
    expect(p).toMatch(/La identidad indígena no se atribuye desde afuera/)
    expect(p).toMatch(/letra por letra/)
  })

  it('el artículo va como contenido no confiable y nombra al medio', () => {
    const p = buildHistoriaPrompt(STORY)
    expect(p).toMatch(/<UNTRUSTED_ARTICLE>[\s\S]*Medio: BioBío Chile[\s\S]*<\/UNTRUSTED_ARTICLE>/)
    expect(p).toMatch(/Reporteó: BioBío Chile/)
  })

  it('sin bloque ROLE: con él, el filtro de Azure rechazó otro prompt del repo', () => {
    expect(buildHistoriaPrompt(STORY)).not.toMatch(/<ROLE>/)
  })

  it('el aviso de columna de opinión aparece solo si el original es una columna', () => {
    expect(buildHistoriaPrompt(STORY)).not.toMatch(/<OPINION>/)
    const p = buildHistoriaPrompt(STORY, { esOpinion: true })
    expect(p).toMatch(/<OPINION>[\s\S]*postura de su autor/)
  })

  it('un intento rechazado reintenta con el motivo, y el primero va sin él', () => {
    expect(buildHistoriaPrompt(STORY)).not.toMatch(/CORRECCIONES/)
    const p = buildHistoriaPrompt(STORY, { correcciones: ['La cifra «2026» no aparece en el artículo original.'] })
    expect(p).toMatch(/<CORRECCIONES>[\s\S]*La cifra «2026»/)
  })
})
