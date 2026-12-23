import { describe, it, expect } from 'vitest'
import { RELEVANCE_PUBLISH_MIN } from '@shared/constants'
import { bajadaDelHero, bajoElPisoDeRelevancia, resumenParaTarjeta } from './story-summary'

// Caso real, medido en vivo el 5-oct-2026 (relevancia 2, publicada el 29-sep y
// servida tambien por /api/feed/cambio-climatico).
const juneau = {
  relevance: 2,
  summary: 'Juneau registra inundaciones por el deshielo de un lago glaciar.',
  summaryEn: 'Juneau records flooding from a glacial lake outburst.',
  relevanceSummary: 'Juneau enfrenta inundaciones por cambio climático sin impacto indígena.',
  relevanceSummaryEn: 'Juneau faces climate flooding with no indigenous impact.',
}

const pertinente = {
  relevance: 8,
  summary: 'La comunidad presentó un recurso de protección.',
  summaryEn: 'The community filed a protection appeal.',
  relevanceSummary: 'Afecta directamente el derecho a consulta de la comunidad.',
  relevanceSummaryEn: 'Directly affects the community’s right to consultation.',
}

describe('bajoElPisoDeRelevancia', () => {
  it('es verdadero solo por debajo del piso, y el piso es el del servidor (5)', () => {
    expect(RELEVANCE_PUBLISH_MIN).toBe(5)
    expect(bajoElPisoDeRelevancia({ relevance: 2 })).toBe(true)
    expect(bajoElPisoDeRelevancia({ relevance: 4 })).toBe(true)
    expect(bajoElPisoDeRelevancia({ relevance: 5 })).toBe(false)
    expect(bajoElPisoDeRelevancia({ relevance: 9 })).toBe(false)
  })

  it('una relevancia desconocida no cuenta como baja', () => {
    expect(bajoElPisoDeRelevancia({ relevance: null })).toBe(false)
  })
})

describe('resumenParaTarjeta', () => {
  it('bajo el piso muestra el resumen plano, nunca la explicacion de descarte', () => {
    expect(resumenParaTarjeta(juneau, false)).toBe(juneau.summary)
    expect(resumenParaTarjeta(juneau, true)).toBe(juneau.summaryEn)
    expect(resumenParaTarjeta(juneau, false)).not.toContain('sin impacto indígena')
  })

  it('bajo el piso y sin traduccion, en ingles cae al resumen en español', () => {
    expect(resumenParaTarjeta({ ...juneau, summaryEn: null }, true)).toBe(juneau.summary)
  })

  it('en el piso o por encima prefiere la explicacion de relevancia, como siempre', () => {
    expect(resumenParaTarjeta(pertinente, false)).toBe(pertinente.relevanceSummary)
    expect(resumenParaTarjeta(pertinente, true)).toBe(pertinente.relevanceSummaryEn)
    expect(resumenParaTarjeta({ ...pertinente, relevance: 5 }, false)).toBe(pertinente.relevanceSummary)
  })

  it('conserva la precedencia de idioma que tenia StoryCard', () => {
    // En ingles sin relevanceSummaryEn: antes que la explicacion en español va el resumen traducido.
    expect(resumenParaTarjeta({ ...pertinente, relevanceSummaryEn: null }, true)).toBe(pertinente.summaryEn)
    // Y sin ninguna traduccion, la explicacion en español.
    expect(resumenParaTarjeta({ ...pertinente, relevanceSummaryEn: null, summaryEn: null }, true)).toBe(pertinente.relevanceSummary)
    // Sin explicacion, el resumen.
    expect(resumenParaTarjeta({ ...pertinente, relevanceSummary: null, relevanceSummaryEn: null }, false)).toBe(pertinente.summary)
  })

  it('con relevancia desconocida se comporta como hasta ahora', () => {
    expect(resumenParaTarjeta({ ...juneau, relevance: null }, false)).toBe(juneau.relevanceSummary)
  })
})

describe('bajadaDelHero', () => {
  // Caso real: abrio la portada del 22-dic-2026 en minuscula, y en español para
  // quien leia el sitio en ingles.
  const alberta = {
    relevance: 8,
    relevanceReasons: '**Derechos territoriales y de agua en juego:** la demanda cuestiona si Alberta puede controlar ríos y cuencas. Segunda frase. Tercera frase.\n**Otro punto:** no va.',
    relevanceSummaryEn: 'A lawsuit challenges whether Alberta can control rivers central to hunting and fishing.',
    quote: 'El agua es nuestra',
    quoteEn: 'The water is ours',
    summary: 'Resumen plano en español.',
    summaryEn: 'Plain summary in English.',
  }
  const sinIngles = { ...alberta, relevanceSummaryEn: null, quoteEn: null, summaryEn: null }

  it('en español: el primer punto sin su rotulo, hasta dos frases y con mayuscula inicial', () => {
    expect(bajadaDelHero(alberta, false)).toBe('La demanda cuestiona si Alberta puede controlar ríos y cuencas. Segunda frase.')
  })

  it('en ingles: el texto traducido, no el punto en español', () => {
    expect(bajadaDelHero(alberta, true)).toBe(alberta.relevanceSummaryEn)
  })

  it('en ingles y bajo el piso no muestra la explicacion de por que NO importa', () => {
    expect(bajadaDelHero({ ...alberta, relevance: RELEVANCE_PUBLISH_MIN - 1 }, true)).toBe('"The water is ours"')
  })

  it('en ingles sin esa explicacion sigue la cita y despues el resumen, los dos en ingles', () => {
    expect(bajadaDelHero({ ...alberta, relevanceSummaryEn: null }, true)).toBe('"The water is ours"')
    expect(bajadaDelHero({ ...alberta, relevanceSummaryEn: null, quoteEn: null }, true)).toBe('Plain summary in English.')
  })

  it('una nota sin nada traducido muestra la bajada en español, igual que su titular', () => {
    expect(bajadaDelHero(sinIngles, true)).toBe(bajadaDelHero(alberta, false))
  })

  it('la mayuscula salta los signos de apertura y no toca una cifra ni lo que ya esta bien', () => {
    const con = (texto: string) => bajadaDelHero({ ...sinIngles, relevanceReasons: `**Rótulo:** ${texto}` }, false)
    expect(con('¿quién decide sobre el río?')).toBe('¿Quién decide sobre el río?')
    expect(con('«área protegida» sin consulta.')).toBe('«Área protegida» sin consulta.')
    expect(con('3.000 toneladas de mercurio.')).toBe('3.000 toneladas de mercurio.')
    expect(con('ñuke mapu en disputa.')).toBe('Ñuke mapu en disputa.')
    expect(con('El acuerdo reconoce derechos.')).toBe('El acuerdo reconoce derechos.')
  })

  it('sin puntos ni cita muestra el comienzo del resumen, sin cortar una palabra', () => {
    const largo = 'La comunidad presentó un recurso de protección ante la corte. '.repeat(8)
    const bajada = bajadaDelHero({ ...sinIngles, relevanceReasons: null, quote: null, summary: largo }, false)!
    expect(bajada.length).toBeLessThanOrEqual(240)
    expect(bajada).toMatch(/…$/)
    expect(largo).toContain(`${bajada.slice(0, -1)} `)
  })

  it('sin ningun texto no hay bajada', () => {
    const nada = { ...sinIngles, relevanceReasons: null, quote: null, summary: null } as unknown as typeof alberta
    expect(bajadaDelHero(nada, false)).toBeNull()
    expect(bajadaDelHero(nada, true)).toBeNull()
  })
})
