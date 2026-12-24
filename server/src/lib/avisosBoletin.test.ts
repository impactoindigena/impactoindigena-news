import { describe, it, expect } from 'vitest'
import { AVISOS_BOLETIN, avisosVigentes, type AvisoBoletin } from './avisosBoletin.js'

const aviso: AvisoBoletin = {
  desde: '2027-01-13', hasta: '2027-01-17', titulo: 'T', texto: 'X', enlace: { texto: 'E', url: 'https://impactoindigena.news/privacy' },
}

describe('avisosVigentes', () => {
  it('cuenta los días en hora de Chile, no en UTC', () => {
    // 02:30 UTC del 13 todavía es el 12 en Chile (UTC-3 en enero).
    expect(avisosVigentes(new Date('2027-01-13T02:30:00Z'), [aviso])).toEqual([])
    expect(avisosVigentes(new Date('2027-01-13T03:30:00Z'), [aviso])).toEqual([aviso])
  })

  it('incluye el primer y el último día, y nada después', () => {
    expect(avisosVigentes(new Date('2027-01-14T12:00:00Z'), [aviso])).toHaveLength(1)
    expect(avisosVigentes(new Date('2027-01-18T02:59:00Z'), [aviso])).toHaveLength(1)
    expect(avisosVigentes(new Date('2027-01-18T03:01:00Z'), [aviso])).toHaveLength(0)
  })
})

describe('los avisos escritos', () => {
  it.each(AVISOS_BOLETIN.map((a) => [a.titulo, a] as const))('«%s»: fechas válidas, texto y enlace al sitio', (_titulo, a) => {
    for (const dia of [a.desde, a.hasta]) {
      expect(dia).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(new Date(`${dia}T00:00:00Z`).toISOString().slice(0, 10)).toBe(dia)
    }
    expect(a.desde <= a.hasta).toBe(true)
    expect(a.titulo.trim()).not.toBe('')
    expect(a.texto.trim()).not.toBe('')
    expect(a.enlace.url).toMatch(/^https:\/\/impactoindigena\.news\//)
  })
})
