import { describe, it, expect } from 'vitest'
import { conTextoParaCompartir, sinBuscadorComoMedio } from './textoParaCompartir.js'

/** Los textos son del archivo publicado, leídos por la API el 23-dic-2026. */
describe('sinBuscadorComoMedio', () => {
  it('quita la frase y deja la oración entera, con mayúscula', () => {
    expect(sinBuscadorComoMedio('Google News informa que la Columbia Británica rechazó la propuesta de los Cowichan Tribes.'))
      .toBe('La Columbia Británica rechazó la propuesta de los Cowichan Tribes.')
    expect(sinBuscadorComoMedio('Google News reporta que el EZLN denuncia avance del crimen organizado.'))
      .toBe('El EZLN denuncia avance del crimen organizado.')
    expect(sinBuscadorComoMedio('Google News informó que índices de deforestación bajaron.'))
      .toBe('Índices de deforestación bajaron.')
  })

  it('también en inglés, donde la traducción conservó la frase', () => {
    expect(sinBuscadorComoMedio('Google News reports that four Mapuche communities created a tourism corridor.'))
      .toBe('Four Mapuche communities created a tourism corridor.')
    expect(sinBuscadorComoMedio('Google News reported that the court ruled.')).toBe('The court ruled.')
  })

  it('con el nombre completo de la fuente, con guion largo, corto o sin guion', () => {
    for (const nombre of ['Google News — Búsqueda Indígena', 'Google News - Búsqueda Indígena', 'Google News Búsqueda Indígena']) {
      expect(sinBuscadorComoMedio(`${nombre} informa que el IEEM capacitó a pueblos originarios.`)).toBe('El IEEM capacitó a pueblos originarios.')
    }
  })

  it('si la oración quedaría rota devuelve null, y quien llama usa el resumen', () => {
    for (const texto of [
      'Google News informa sobre la visita del papa León XIV a la Amazonía en 2026.',
      'Google News — Búsqueda Indígena informa sobre la visita del papa León XIV.',
      'Google News - Búsqueda Indígena informa conflicto territorial mapuche en Patagonia argentina.',
      'Google News reports on the visit of Pope Leo XIV.',
      'Google News informa que ',
    ]) {
      expect(sinBuscadorComoMedio(texto), texto).toBeNull()
    }
  })

  it('no toca el texto de una fuente directa, ni una noticia que trata de Google News', () => {
    const directa = 'Indian Country Today informa que la corte falló a favor de la tribu.'
    expect(sinBuscadorComoMedio(directa)).toBe(directa)
    const sobreElBuscador = 'Un colectivo pide que Google News incluya medios en lenguas indígenas.'
    expect(sinBuscadorComoMedio(sobreElBuscador)).toBe(sobreElBuscador)
  })

  it('sin texto, null', () => {
    for (const vacio of [null, undefined, '']) expect(sinBuscadorComoMedio(vacio)).toBeNull()
  })
})

describe('conTextoParaCompartir', () => {
  it('limpia cada idioma por separado y no toca lo demás', () => {
    const noticia = {
      id: 's1',
      summary: 'Resumen.',
      marketingBlurb: 'Google News informa que el INPA halló malaria ligada al garimpo.',
      marketingBlurbEn: 'Google News reports on malaria linked to illegal mining.',
    }
    expect(conTextoParaCompartir(noticia)).toEqual({
      id: 's1',
      summary: 'Resumen.',
      marketingBlurb: 'El INPA halló malaria ligada al garimpo.',
      marketingBlurbEn: null,
    })
  })
})
