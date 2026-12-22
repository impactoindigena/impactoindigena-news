import { describe, it, expect } from 'vitest'
import {
  compactarHistoria,
  compactarPortada,
  parsePoints,
  PISO_DE_RELEVANCIA,
  HISTORIA_SIN_USO_EN_PORTADA,
  SECCION_SIN_USO_EN_PORTADA,
} from './portada-compacta.js'

/** Una historia con todos los textos presentes: el caso corriente de la portada. */
function historia(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'h1',
    slug: 'una-nota',
    title: 'Una nota',
    titleEn: 'A story',
    sourceUrl: 'https://medio.example/nota',
    sourceTitle: 'Una nota - Medio',
    sourceAuthor: 'Autora',
    status: 'published',
    relevancePre: 7,
    relevance: 7,
    emotionTag: 'calm',
    summary: 'Resumen plano de la nota.',
    summaryEn: 'Plain summary of the story.',
    quote: 'Una cita.',
    quoteEn: 'A quote.',
    relevanceReasons: '**Primero:** el punto uno. Segunda frase.\n**Segundo:** el punto dos.\n**Tercero:** el punto tres.',
    relevanceSummary: 'Por qué importa.',
    relevanceSummaryEn: 'Why it matters.',
    imageUrl: 'https://bucket.example/social/oghero-h1.jpg',
    ...extra,
  }
}

describe('compactarHistoria', () => {
  it('quita los campos que la portada no lee', () => {
    const c = compactarHistoria(historia())
    for (const campo of HISTORIA_SIN_USO_EN_PORTADA) expect(c).not.toHaveProperty(campo)
  })

  it('deja lo que no reconoce, incluido un campo nuevo', () => {
    const c = compactarHistoria(historia({ campoNuevo: { a: 1 } }))
    expect(c.campoNuevo).toEqual({ a: 1 })
    expect(c.title).toBe('Una nota')
    expect(c.quote).toBe('Una cita.')
    expect(c.quoteEn).toBe('A quote.')
    expect(c.relevanceSummary).toBe('Por qué importa.')
    expect(c.imageUrl).toBe('https://bucket.example/social/oghero-h1.jpg')
  })

  it('no modifica la historia original', () => {
    const original = historia()
    const copia = structuredClone(original)
    compactarHistoria(original)
    expect(original).toEqual(copia)
  })

  describe('relevanceReasons', () => {
    it('guarda solo el primer punto cuando vienen uno por línea', () => {
      const c = compactarHistoria(historia())
      expect(c.relevanceReasons).toBe('**Primero:** el punto uno. Segunda frase.')
    })

    it('guarda solo el primer punto de una lista con guiones, con sus líneas de continuación', () => {
      const c = compactarHistoria(
        historia({ relevanceReasons: '- **Uno:** primera parte\n  que sigue aquí.\n- **Dos:** otro punto.' }),
      )
      expect(c.relevanceReasons).toBe('**Uno:** primera parte que sigue aquí.')
    })

    it('lo que guarda es lo que el cliente lee al volver a partirlo', () => {
      const textos = [
        '**A:** uno.\n**B:** dos.',
        '- uno\n- dos\n- tres',
        '* uno con *énfasis*\n* dos',
        'Párrafo uno.\n\nPárrafo dos.',
        'Una sola línea.',
      ]
      for (const t of textos) {
        const c = compactarHistoria(historia({ relevanceReasons: t }))
        expect(parsePoints(String(c.relevanceReasons))[0]).toBe(parsePoints(t)[0])
      }
    })

    it('deja el campo entero si recortarlo cambiaría el primer punto', () => {
      // Primer párrafo con un salto de línea adentro: recortado, el cliente lo
      // partiría por líneas y leería solo «Línea uno».
      const t = 'Línea uno\nlínea dos del mismo párrafo.\n\nSegundo párrafo.'
      expect(parsePoints(t)[0]).toBe('Línea uno\nlínea dos del mismo párrafo.')
      const c = compactarHistoria(historia({ relevanceReasons: t }))
      expect(c.relevanceReasons).toBe(t)
    })

    it('deja pasar un valor vacío o nulo', () => {
      expect(compactarHistoria(historia({ relevanceReasons: null })).relevanceReasons).toBeNull()
      expect(compactarHistoria(historia({ relevanceReasons: '' })).relevanceReasons).toBe('')
    })
  })

  describe('summary y summaryEn', () => {
    it('los quita cuando la tarjeta muestra la explicación de relevancia', () => {
      const c = compactarHistoria(historia())
      expect(c).not.toHaveProperty('summary')
      expect(c).not.toHaveProperty('summaryEn')
    })

    it('los conserva en una nota bajo el piso, que muestra el resumen plano', () => {
      const c = compactarHistoria(historia({ relevance: PISO_DE_RELEVANCIA - 1 }))
      expect(c.summary).toBe('Resumen plano de la nota.')
      expect(c.summaryEn).toBe('Plain summary of the story.')
    })

    it('una relevancia nula no cuenta como baja', () => {
      const c = compactarHistoria(historia({ relevance: null }))
      expect(c).not.toHaveProperty('summary')
    })

    it('conserva cada uno si falta su explicación de relevancia', () => {
      const sinEs = compactarHistoria(historia({ relevanceSummary: null }))
      expect(sinEs.summary).toBe('Resumen plano de la nota.')
      expect(sinEs).not.toHaveProperty('summaryEn')

      const sinEn = compactarHistoria(historia({ relevanceSummaryEn: '' }))
      expect(sinEn).not.toHaveProperty('summary')
      expect(sinEn.summaryEn).toBe('Plain summary of the story.')
    })

    it('los conserva si el hero no tendría otra bajada: sin primer punto y sin cita', () => {
      const c = compactarHistoria(historia({ relevanceReasons: null, quote: null }))
      expect(c.summary).toBe('Resumen plano de la nota.')
      expect(c.summaryEn).toBe('Plain summary of the story.')
    })

    it('los quita si el hero tiene cita aunque no haya primer punto', () => {
      const c = compactarHistoria(historia({ relevanceReasons: null }))
      expect(c).not.toHaveProperty('summary')
    })
  })
})

describe('compactarPortada', () => {
  const payload = {
    issues: [
      {
        id: 's1',
        name: 'Territorio y Tierras',
        slug: 'territorio-y-tierras',
        description: 'Descripción',
        intro: 'Texto largo de la sección.',
        evaluationIntro: 'Cómo se evalúa.',
        evaluationCriteria: ['uno', 'dos'],
        makeADifference: [{ label: 'x', url: 'https://x.example' }],
        sourceNames: ['Medio A'],
        parentId: null,
        children: [],
      },
    ],
    storiesByIssue: {
      'territorio-y-tierras': {
        uplifting: [historia({ id: 'a' })],
        calm: [historia({ id: 'b', relevance: 3 })],
        negative: [],
      },
    },
    activeCases: [{ id: 'c1', title: 'Caso' }],
    claveNueva: 'pasa tal cual',
  }

  it('compacta las historias de cada cubo y conserva el orden', () => {
    const c = compactarPortada(payload)
    const cubos = c.storiesByIssue['territorio-y-tierras']
    expect(cubos.uplifting.map((h) => h.id)).toEqual(['a'])
    expect(cubos.uplifting[0]).not.toHaveProperty('summary')
    expect(cubos.calm[0].summary).toBe('Resumen plano de la nota.')
    expect(cubos.negative).toEqual([])
  })

  it('deja en las secciones lo que la portada usa y quita los textos largos', () => {
    const [s] = compactarPortada(payload).issues
    expect(s).toMatchObject({ id: 's1', name: 'Territorio y Tierras', slug: 'territorio-y-tierras', parentId: null })
    for (const campo of SECCION_SIN_USO_EN_PORTADA) expect(s).not.toHaveProperty(campo)
  })

  it('deja pasar lo que no reconoce', () => {
    const c = compactarPortada(payload)
    expect(c.activeCases).toEqual(payload.activeCases)
    expect(c.claveNueva).toBe('pasa tal cual')
  })

  it('no modifica el payload original, que es el que sirve el endpoint', () => {
    const copia = structuredClone(payload)
    compactarPortada(payload)
    expect(payload).toEqual(copia)
  })

  it('pesa menos que el original', () => {
    const antes = JSON.stringify(payload).length
    const despues = JSON.stringify(compactarPortada(payload)).length
    expect(despues).toBeLessThan(antes)
  })
})
