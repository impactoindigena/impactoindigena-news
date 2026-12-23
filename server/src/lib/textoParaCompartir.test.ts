import { describe, it, expect } from 'vitest'
import { conTextoParaCompartir, sinBuscadorComoMedio, sinNotaDeRelevancia, textoParaCompartir } from './textoParaCompartir.js'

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

  it('con los otros nombres que la IA le pone cuando no sabe el medio', () => {
    for (const [texto, limpio] of [
      ['Búsqueda Indígena informa que la Corte IDH volvió a exigir la devolución.', 'La Corte IDH volvió a exigir la devolución.'],
      ['Búsqueda Indígena reports that the Court ruled.', 'The Court ruled.'],
      ['Indigenous Search reports that the Court ruled.', 'The Court ruled.'],
      ['Artículo original informa que Perú revisará un estudio.', 'Perú revisará un estudio.'],
      ['The original article reports that Peru will review a study.', 'Peru will review a study.'],
    ]) {
      expect(sinBuscadorComoMedio(texto), texto).toBe(limpio)
    }
  })

  it('si la oración quedaría rota devuelve null, y quien llama usa el resumen', () => {
    for (const texto of [
      'Google News informa sobre la visita del papa León XIV a la Amazonía en 2026.',
      'Google News — Búsqueda Indígena informa sobre la visita del papa León XIV.',
      'Google News - Búsqueda Indígena informa conflicto territorial mapuche en Patagonia argentina.',
      'Google News reports on the visit of Pope Leo XIV.',
      'Google News informa que ',
      'Búsqueda Indígena informa sobre la conmemoración del Año Nuevo Mapuche en Linares.',
      'Búsqueda Indígena informa: en 2026 pidieron proteger bordados indígenas.',
    ]) {
      expect(sinBuscadorComoMedio(texto), texto).toBeNull()
    }
  })

  it('no toca el texto de una fuente directa, ni una noticia que trata de Google News', () => {
    const directa = 'Indian Country Today informa que la corte falló a favor de la tribu.'
    expect(sinBuscadorComoMedio(directa)).toBe(directa)
    const sobreElBuscador = 'Un colectivo pide que Google News incluya medios en lenguas indígenas.'
    expect(sinBuscadorComoMedio(sobreElBuscador)).toBe(sobreElBuscador)
    const medioDeVerdad = 'Source New Mexico informa que nueve pueblos podrán frenar el petróleo.'
    expect(sinBuscadorComoMedio(medioDeVerdad)).toBe(medioDeVerdad)
  })

  it('sin texto, null', () => {
    for (const vacio of [null, undefined, '']) expect(sinBuscadorComoMedio(vacio)).toBeNull()
  })
})

describe('sinNotaDeRelevancia (B73)', () => {
  const HECHO = 'Servindi informa que la corte falló.'

  it('quita la nota con todo lo que la explica, en los dos idiomas', () => {
    for (const nota of [
      'Relevancia: 6/10.',
      'Relevancia 6/10: un paso histórico posible, pero aún sin votación.',
      'Relevancia baja (4/10): historia de lengua minoritaria.',
      'Calificación 5/10.',
      'Relevancia moderada.',
      'Relevancia media-alta.',
      'Relevancia moderada: caso regional, sin avances judiciales aún.',
      'Relevancia moderada para comunidades indígenas.',
      'Relevancia local, con valor como modelo.',
      'Relevancia: alta, con impacto nacional.',
      'Relevancia: alta para la participación política indígena en Chile.',
      'Alta relevancia por derechos territoriales.',
      'Caso de alta relevancia para defensores indígenas.',
      'Muy relevante para derechos territoriales indígenas.',
      'Relevante, aunque sin propuesta concreta.',
      'La relevancia para comunidades indígenas es limitada.',
      'Relevance: 6/10.',
      'Rating 5/10.',
      'Moderate relevance: regional case, with no judicial progress yet.',
      'Medium-high relevance.',
      'Moderate-to-high relevance.',
      'Local relevance, with value as a model.',
      'Relevance: high, with national impact.',
      'A case of high relevance for Indigenous defenders.',
      'Highly relevant for Indigenous territorial rights.',
      'Relevant, though without a concrete proposal.',
      'The relevance to indigenous communities is limited.',
    ]) {
      expect(sinNotaDeRelevancia(`${HECHO} ${nota}`), nota).toBe(HECHO)
    }
  })

  it('del rótulo sin nota quita solo el rótulo: lo que sigue dice por qué importa', () => {
    for (const [antes, despues] of [
      ['Relevancia: muestra cómo la ciencia comunitaria defiende el territorio.', 'Muestra cómo la ciencia comunitaria defiende el territorio.'],
      ['Relevante: amplía la defensa legal de sus territorios.', 'Amplía la defensa legal de sus territorios.'],
      ['Relevancia: 54% de estos proyectos están en tierras indígenas.', '54% de estos proyectos están en tierras indígenas.'],
      ['Relevance: it affects lands and treaties.', 'It affects lands and treaties.'],
      // Empiezan con una palabra de nivel, pero no califican la noticia.
      ['Relevancia: alta participación de mujeres en la consulta.', 'Alta participación de mujeres en la consulta.'],
      ['Relevance: local impact, useful for protecting territories.', 'Local impact, useful for protecting territories.'],
    ]) {
      expect(sinNotaDeRelevancia(`${HECHO} ${antes}`), antes).toBe(`${HECHO} ${despues}`)
    }
    expect(sinNotaDeRelevancia(`${HECHO} Relevancia: muestra la exclusión de las mujeres. Calificación 5/10.`))
      .toBe(`${HECHO} Muestra la exclusión de las mujeres.`)
  })

  it('no toca lo que no es nota', () => {
    for (const oracion of [
      'Relevante para la protección territorial mapuche.',
      'Es relevante por el uso de testigos anónimos contra el pueblo mapuche.',
      'Alto impacto territorial.',
      'El fallo destaca la relevancia local del cerro.',
      'La evaluación del Estado le dio 6/10 al proyecto.',
      'Leaders asked for the money to reach them directly and be relevant.',
    ]) {
      expect(sinNotaDeRelevancia(`${HECHO} ${oracion}`), oracion).toBe(`${HECHO} ${oracion}`)
    }
  })

  it('reconoce el fin de la oración anterior aunque cierre comillas o una sigla', () => {
    expect(sinNotaDeRelevancia('Dijo: «No nos iremos.» Relevancia moderada.')).toBe('Dijo: «No nos iremos.»')
    expect(sinNotaDeRelevancia('La ley avanza en EE. UU. Relevancia moderada.')).toBe('La ley avanza en EE. UU.')
  })

  it('si solo había nota devuelve null, y sin texto también', () => {
    for (const vacio of ['Relevancia moderada: caso regional.', 'Relevance: 6/10.', null, undefined, '']) {
      expect(sinNotaDeRelevancia(vacio), String(vacio)).toBeNull()
    }
  })
})

describe('textoParaCompartir', () => {
  it('quita las dos cosas: el buscador y la nota', () => {
    expect(textoParaCompartir('Google News informa que el EZLN denuncia violencia. Relevancia moderada: sin decisiones legales aún.'))
      .toBe('El EZLN denuncia violencia.')
  })
})

describe('conTextoParaCompartir', () => {
  it('limpia cada idioma por separado y no toca lo demás', () => {
    const noticia = {
      id: 's1',
      summary: 'Resumen.',
      marketingBlurb: 'Google News informa que el INPA halló malaria ligada al garimpo. Relevancia: 6/10.',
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
