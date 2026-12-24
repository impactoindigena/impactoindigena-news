import { describe, it, expect } from 'vitest'
import { diceIndigenaSinRespaldo, frenarIndigenaSinRespaldo, lineaDelFreno, type TextosDeLaNoticia } from './respaldoIndigena.js'

// El repositorio es público: los textos copian la forma de casos reales, con lugares inventados.

const ORIGINAL_SIN = 'Cincuenta familias campesinas de Valle Hondo restauraron el humedal con apoyo de la municipalidad.'
const ORIGINAL_CON = 'Las familias indígenas de Valle Hondo restauraron el humedal.'

function noticia(cambios: Partial<TextosDeLaNoticia> = {}): TextosDeLaNoticia {
  return {
    titleLabel: 'Restauración',
    title: 'Familias restauran un humedal en Valle Hondo',
    summary: 'Cincuenta familias restauraron el humedal.',
    marketingBlurb: 'El medio informa que cincuenta familias restauraron un humedal.',
    relevanceSummary: 'Muestra una restauración hecha por quienes viven ahí.',
    relevanceReasons: '**Restauración:** recupera un humedal\n**Escala:** participan cincuenta familias',
    relevanceCalculation: '**Base:** 6',
    relevance: 6,
    ...cambios,
  }
}

describe('diceIndigenaSinRespaldo', () => {
  it('avisa cuando el original no lo dice', () => {
    expect(diceIndigenaSinRespaldo('Familias indígenas restauran un humedal', ORIGINAL_SIN)).toBe(true)
    expect(diceIndigenaSinRespaldo('Pueblos originarios restauran un humedal', ORIGINAL_SIN)).toBe(true)
  })

  it('no avisa si el original lo dice, o si el texto no dice nada', () => {
    expect(diceIndigenaSinRespaldo('Familias indígenas restauran un humedal', ORIGINAL_CON)).toBe(false)
    expect(diceIndigenaSinRespaldo('Familias restauran un humedal', ORIGINAL_SIN)).toBe(false)
    expect(diceIndigenaSinRespaldo(null, ORIGINAL_SIN)).toBe(false)
    expect(diceIndigenaSinRespaldo('', ORIGINAL_SIN)).toBe(false)
  })

  it.each([
    'Leaders of the tribe met with the governor.',
    'The tribal council rejected the mine.',
    'The government cleared villages of tribals in the state.',
    'La tribu firmó el acuerdo.',
    'Adivasi families were moved from the reserve.',
    'Alaska Native corporations own the land.',
    'Native Hawaiian volunteers grow seaweed.',
    'Native communities asked for a hearing.',
    'La comunidad nativa pidió una reunión.',
    'Les peuples autochtones demandent une réponse.',
    'The Orang Asli village lost its forest.',
    'Los pueblos ind\uFFFDgenas firmaron la ley.',
    'La comunidad mapuche pidió una reunión.',
    'Houses for the marginalised Chepang community were handed over.',
    'El pueblo kolla enseña en la escuela.',
  ])('cuenta como respaldo lo que el medio dice con otras palabras: %s', (original) => {
    expect(diceIndigenaSinRespaldo('Una comunidad indígena', original)).toBe(false)
  })

  it.each([
    // Palabras que se parecen y no lo dicen.
    'El tribunal ambiental suspendió el proyecto.',
    'The singer paid tribute to the farmers.',
    'Native species returned to the wetland.',
    'He went back to his native village after the war.',
    "The runner's native lands are far from here.",
    'Plantaron árboles nativos en la ribera.',
    'Local communities said they were not consulted.',
    'The ethnic minority asked the court for protection.',
    // Un apellido no acredita nada, y un estado no es un pueblo.
    'Surya Chepang received the keys on Thursday.',
    'North Dakota communities voted on the pipeline.',
  ])('no cuenta como respaldo: %s', (original) => {
    expect(diceIndigenaSinRespaldo('Una comunidad indígena', original)).toBe(true)
  })
})

describe('frenarIndigenaSinRespaldo', () => {
  it.each(['titleLabel', 'title', 'summary'] as const)('si %s lo dice sin respaldo, la noticia queda bajo el tope y el texto no se toca', (campo) => {
    const entrada = noticia({ [campo]: 'Familias indígenas restauran un humedal' })
    const { registro, frenadaPor, quitados } = frenarIndigenaSinRespaldo(entrada, ORIGINAL_SIN, 4)
    expect(registro.relevance).toBe(4)
    expect(registro[campo]).toBe('Familias indígenas restauran un humedal')
    expect(registro.relevanceCalculation).toBe(`**Base:** 6\n${lineaDelFreno([campo], 4)}`)
    expect(frenadaPor).toEqual([campo])
    expect(quitados).toEqual([])
  })

  it('no sube el puntaje de una noticia que ya estaba más abajo', () => {
    const { registro } = frenarIndigenaSinRespaldo(noticia({ title: 'Familias indígenas', relevance: 2 }), ORIGINAL_SIN, 4)
    expect(registro.relevance).toBe(2)
    expect(registro.relevanceCalculation).toContain('queda en 2')
  })

  it.each(['marketingBlurb', 'relevanceSummary'] as const)('si solo %s lo dice, se quita ese texto y el puntaje no cambia', (campo) => {
    const { registro, frenadaPor, quitados } = frenarIndigenaSinRespaldo(
      noticia({ [campo]: 'Muestra el trabajo de una comunidad indígena.' }), ORIGINAL_SIN, 4,
    )
    expect(registro).toEqual(noticia({ [campo]: null }))
    expect(frenadaPor).toEqual([])
    expect(quitados).toEqual([campo])
  })

  it('de los motivos quita solo la línea sin respaldo', () => {
    const { registro, quitados } = frenarIndigenaSinRespaldo(
      noticia({ relevanceReasons: '**Restauración:** recupera un humedal\n**Liderazgo indígena:** lo hacen comunidades indígenas' }), ORIGINAL_SIN, 4,
    )
    expect(registro.relevanceReasons).toBe('**Restauración:** recupera un humedal')
    expect(registro.relevance).toBe(6)
    expect(quitados).toEqual(['relevanceReasons'])
  })

  it('si no queda ningún motivo, guarda null y no un texto vacío', () => {
    const { registro } = frenarIndigenaSinRespaldo(noticia({ relevanceReasons: '**Liderazgo indígena:** uno' }), ORIGINAL_SIN, 4)
    expect(registro.relevanceReasons).toBeNull()
  })

  it('con respaldo en el original no cambia nada', () => {
    const entrada = noticia({
      title: 'Familias indígenas restauran un humedal', relevanceSummary: 'Gestión indígena.', relevanceReasons: '**Liderazgo indígena:** uno',
    })
    expect(frenarIndigenaSinRespaldo(entrada, ORIGINAL_CON, 4)).toEqual({ registro: entrada, frenadaPor: [], quitados: [] })
  })

  it('no modifica el objeto que recibe y conserva los otros campos', () => {
    const entrada = { ...noticia({ title: 'Familias indígenas' }), quote: '«Nosotros, los indígenas»', antifactors: 'No menciona pueblos indígenas' }
    const copia = { ...entrada }
    const { registro } = frenarIndigenaSinRespaldo(entrada, ORIGINAL_SIN, 4)
    expect(entrada).toEqual(copia)
    expect(registro.quote).toBe(copia.quote)
    expect(registro.antifactors).toBe(copia.antifactors)
  })
})
