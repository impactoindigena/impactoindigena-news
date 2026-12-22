/**
 * Contrato entre el snapshot compacto de la portada y lo que la portada pinta.
 *
 * El servidor publica el snapshot sin los textos que la portada no lee
 * (server/src/lib/portada-compacta.ts). Ese recorte copia dos decisiones que
 * viven en el cliente: que texto va bajo el titular de una tarjeta
 * (`resumenParaTarjeta`) y cual es la bajada del hero (`bajadaDelHero`). Si una
 * de las dos cambia y el recorte no, la portada pierde texto sin que nada falle.
 *
 * Aqui se importa el archivo del servidor y se corre sobre el producto completo
 * de las variantes de una historia: cada una, completa y compacta, tiene que
 * dar el mismo texto en los dos idiomas.
 */
import { describe, it, expect } from 'vitest'
import { RELEVANCE_PUBLISH_MIN } from '@shared/constants'
import { parsePoints as parsePointsCliente } from './parse-points'
import { resumenParaTarjeta, bajadaDelHero } from './story-summary'
import {
  PISO_DE_RELEVANCIA,
  parsePoints as parsePointsServidor,
  compactarHistoria,
} from '../../../server/src/lib/portada-compacta'

type Historia = {
  relevanceReasons: string | null
  quote: string | null
  quoteEn: string | null
  summary: string | null
  summaryEn: string | null
  relevanceSummary: string | null
  relevanceSummaryEn: string | null
  relevance: number | null
}

/** Los formatos que trae `relevanceReasons` en produccion, y los vacios. */
const RAZONES: (string | null)[] = [
  null,
  '',
  '  \n ',
  'Una sola línea sin saltos.',
  '**Restitución territorial directa:** El decreto devuelve 7.039 hectáreas. Segunda frase. Tercera frase.\n**Agua:** Otro punto.\n**Plan:** Un tercero.',
  '- **Primero:** con guion. Sigue.\n- Segundo punto\n  continuación del segundo',
  '* Asterisco uno\n* Asterisco dos',
  'Primer párrafo de una línea.\n\nSegundo párrafo.',
  'Primer párrafo con\nsalto adentro.\n\nSegundo párrafo.',
  'Texto antes del guion\n- Punto uno\n- Punto dos',
]

const SI_O_NO = [true, false]
const RELEVANCIAS: (number | null)[] = [null, RELEVANCE_PUBLISH_MIN - 1, RELEVANCE_PUBLISH_MIN, 8]

function todasLasVariantes(): Historia[] {
  const salida: Historia[] = []
  for (const relevanceReasons of RAZONES)
    for (const cita of SI_O_NO)
      for (const citaEn of SI_O_NO)
        for (const resumen of SI_O_NO)
          for (const resumenEn of SI_O_NO)
            for (const porQue of SI_O_NO)
              for (const porQueEn of SI_O_NO)
                for (const relevance of RELEVANCIAS)
                  salida.push({
                    relevanceReasons,
                    quote: cita ? 'La tierra vuelve a quienes la cuidan' : null,
                    quoteEn: citaEn ? 'The land returns to those who care for it' : null,
                    summary: resumen ? 'Resumen plano en español. '.repeat(12) : null,
                    summaryEn: resumenEn ? 'Plain summary in English. '.repeat(12) : null,
                    relevanceSummary: porQue ? 'Por qué importa a los pueblos indígenas.' : null,
                    relevanceSummaryEn: porQueEn ? 'Why it matters to Indigenous peoples.' : null,
                    relevance,
                  })
  return salida
}

const VARIANTES = todasLasVariantes()

/** Lo que la portada pinta de una historia, en los dos idiomas. */
function loQueSePinta(h: Historia) {
  return {
    bajadaEs: bajadaDelHero(h, false),
    bajadaEn: bajadaDelHero(h, true),
    tarjetaEs: resumenParaTarjeta(h, false) ?? null,
    tarjetaEn: resumenParaTarjeta(h, true) ?? null,
  }
}

describe('el recorte del servidor copia las reglas del cliente', () => {
  it('el piso de relevancia es el mismo en los dos lados', () => {
    expect(PISO_DE_RELEVANCIA).toBe(RELEVANCE_PUBLISH_MIN)
  })

  it('parsePoints parte igual en el servidor y en el cliente', () => {
    for (const texto of RAZONES) {
      if (texto === null) continue
      expect(parsePointsServidor(texto), JSON.stringify(texto)).toEqual(parsePointsCliente(texto))
    }
  })
})

describe('la portada pinta lo mismo con la historia compacta que con la completa', () => {
  it(`en las ${VARIANTES.length} variantes y en los dos idiomas`, () => {
    for (const h of VARIANTES) {
      expect(loQueSePinta(compactarHistoria(h)), JSON.stringify(h)).toEqual(loQueSePinta(h))
    }
  })

  it('el recorte de verdad recorta: la prueba no pasa por comparar dos copias iguales', () => {
    let sinResumen = 0
    let sinResumenEn = 0
    let razonesCortas = 0
    for (const h of VARIANTES) {
      const c = compactarHistoria(h)
      if (h.summary && !('summary' in c)) sinResumen++
      if (h.summaryEn && !('summaryEn' in c)) sinResumenEn++
      if (h.relevanceReasons && c.relevanceReasons !== h.relevanceReasons) razonesCortas++
    }
    expect(sinResumen).toBeGreaterThan(0)
    expect(sinResumenEn).toBeGreaterThan(0)
    expect(razonesCortas).toBeGreaterThan(0)
  })

  it('un recorte de más se nota: quitar siempre el resumen cambia lo que se pinta', () => {
    const distintas = VARIANTES.filter((h) => {
      const deMas = { ...compactarHistoria(h), summary: null, summaryEn: null }
      return JSON.stringify(loQueSePinta(deMas)) !== JSON.stringify(loQueSePinta(h))
    })
    expect(distintas.length).toBeGreaterThan(0)
  })
})
