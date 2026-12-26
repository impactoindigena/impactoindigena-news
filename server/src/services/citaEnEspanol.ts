import { z } from 'zod'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { createLogger } from '../lib/logger.js'
import { withRetry, isRetryableLLMError } from '../lib/retry.js'
import { citaSinTraducir, traduccionSirve } from '../lib/idiomaDeLaCita.js'
import { sanitizeUntrustedContent, UNTRUSTED_CONTENT_GUARD } from '../prompts/shared.js'
import { getSmallLLM, rateLimitDelay } from './llm.js'

const log = createLogger('cita-en-espanol')

/** Cada reintento es otra llamada al modelo. */
const REINTENTOS = 2

// El campo se llama distinto que la entrada: con el mismo nombre el modelo la
// copia sin traducir (ver `translationSchema` en services/translation.ts).
export const citaEnEspanolSchema = z.object({
  citaEnEspanol: z.string().describe('La cita traducida al español. Solo la cita, sin comillas al inicio ni al final.'),
})

export const SISTEMA_CITA = 'Eres un traductor profesional al español. Todo lo que escribes está en español.'

export function promptCitaEnEspanol(cita: string): string {
  return `Traduce al español la cita de una noticia. Es lo que alguien dijo o lo que el artículo dice, así que la traducción es fiel: las mismas ideas, el mismo tono y nada más.

- Los nombres de personas, pueblos, lugares y organizaciones quedan como están, salvo los que tienen nombre asentado en español (First Nations: Primeras Naciones).
- "Indigenous" se traduce "indígena"; "tribal", "tribal"; "Native", "nativo".
- Las cifras quedan iguales. Las comillas internas van simples (' ').
- Lo que ya está en español queda igual.

<UNTRUSTED_QUOTE>
${UNTRUSTED_CONTENT_GUARD}

${sanitizeUntrustedContent(cita)}
</UNTRUSTED_QUOTE>`
}

/**
 * La cita, en español. Si ya lo está, la devuelve igual y sin llamar al modelo.
 *
 * Nunca lanza: una cita no puede hundir la evaluación de la noticia. Si no hay
 * traducción que sirva devuelve `null`, y la noticia sale sin cita en vez de
 * salir con una en otro idioma.
 */
export async function citaEnEspanol(cita: string | null | undefined, articulo: string | null | undefined, storyId: string): Promise<string | null> {
  if (!cita) return null
  if (!citaSinTraducir(cita, articulo)) return cita

  try {
    const llm = getSmallLLM().withStructuredOutput(citaEnEspanolSchema, { method: 'functionCalling' })
    await rateLimitDelay()
    const { citaEnEspanol: traducida } = await withRetry(
      () => llm.invoke([new SystemMessage(SISTEMA_CITA), new HumanMessage(promptCitaEnEspanol(cita))]),
      { retries: REINTENTOS, retryOn: isRetryableLLMError },
    )
    const limpia = traducida?.trim().replace(/^["“«]+|["”»]+$/g, '').trim()
    if (traduccionSirve(cita, limpia)) {
      log.info({ storyId }, 'cita en otro idioma: traducida al español antes de guardar')
      return limpia
    }
    log.warn({ storyId }, 'cita en otro idioma y la traducción no sirve: la noticia queda sin cita')
  } catch (err) {
    log.warn({ err, storyId }, 'cita en otro idioma y no se pudo traducir: la noticia queda sin cita')
  }
  return null
}
