import { config } from '../config.js'
import { createLogger } from '../lib/logger.js'
import {
  getTokenStatus,
  refreshAccessToken,
  verifyAccessToken,
  isInstagramConfigured,
  InstagramAuthError,
  InstagramTokenTooYoungError,
} from '../lib/instagram.js'

const log = createLogger('instagram_refresh_token')

/**
 * Cómo se repone un token muerto. Va en el correo de alerta, así que lleva la
 * receta completa: sin borrar la fila, el valor muerto de la base le sigue
 * ganando al nuevo y el canal no revive (`.context/instagram.md`, «Common Issues»).
 */
const COMO_REPONERLO =
  'Para reponerlo: generar un token largo nuevo en la consola de Meta, ponerlo en INSTAGRAM_ACCESS_TOKEN, ' +
  "borrar la fila de social_tokens con provider = 'instagram' y reiniciar el servidor."

/**
 * Mantiene vivo el token largo de Instagram y comprueba a diario que sirva.
 *
 * Los tokens largos duran 60 días y la Graph API los extiende otros 60 vía
 * /refresh_access_token, siempre que el token esté vigente. Sin este job la
 * renovación es manual, y en julio de 2026 eso costó 12 días de posteo caído
 * sin una sola alerta.
 *
 * Renueva solo cuando quedan pocos días, no en cada corrida: la llamada extiende
 * el plazo desde hoy, así que renovar a diario no gana nada y gasta cuota. Si el
 * token ya expiró, no hay nada que renovar (la API exige uno vigente): lanza para
 * que salga la alerta y alguien genere uno nuevo a mano.
 *
 * Los días en que no toca renovar, le pregunta a Meta si el token sirve. La fecha
 * registrada no alcanza: en diciembre de 2026 Meta invalidó el token casi dos meses
 * antes de su fecha y este job siguió saliendo en verde. Así, toda corrida que
 * termina bien pasó por una respuesta de Meta, sea al renovar o al preguntar.
 */
export async function runInstagramRefreshToken(): Promise<void> {
  if (!isInstagramConfigured()) {
    log.warn('Instagram credentials not configured, skipping token refresh')
    return
  }

  const { thresholdDays } = config.instagram.tokenRefresh
  const status = await getTokenStatus()

  // Sin fecha conocida (primera corrida, token puesto a mano en la variable de
  // entorno): renovar ahora para tomar el control del ciclo y quedar con una
  // fecha de expiración registrada.
  if (status.daysLeft === null) {
    log.info({ source: status.source }, 'no known expiry for Instagram token, refreshing to establish one')
    try {
      const refreshed = await refreshAccessToken()
      log.info({ expiresAt: refreshed.expiresAt, daysLeft: refreshed.daysLeft }, 'Instagram token now tracked')
    } catch (err) {
      // Token recién rotado a mano: la API no lo renueva hasta que cumpla 24 h.
      // Salir en silencio; mañana la corrida lo toma. Lanzar acá mandaría una
      // alerta falsa justo después de arreglar el problema.
      if (err instanceof InstagramTokenTooYoungError) {
        log.info({ reason: err.message }, 'Instagram token too young to refresh, will retry tomorrow')
        return
      }
      throw err
    }
    return
  }

  if (status.daysLeft <= 0) {
    // Ya expiró: la API no resucita tokens muertos.
    throw new Error(
      `El token de Instagram venció hace ${Math.abs(status.daysLeft)} días y Meta no renueva uno vencido: ` +
      `no se puede publicar hasta reponerlo. ${COMO_REPONERLO}`,
    )
  }

  if (status.daysLeft > thresholdDays) {
    const account = await comprobarConMeta(status.daysLeft)
    log.info(
      { daysLeft: status.daysLeft, thresholdDays, account },
      'Instagram token accepted by Meta and still fresh, no refresh needed',
    )
    return
  }

  log.info({ daysLeft: status.daysLeft, thresholdDays }, 'Instagram token near expiry, refreshing')
  try {
    const refreshed = await refreshAccessToken()
    log.info({ expiresAt: refreshed.expiresAt, daysLeft: refreshed.daysLeft }, 'Instagram token refreshed')
  } catch (err) {
    if (err instanceof InstagramTokenTooYoungError) {
      log.info({ reason: err.message, daysLeft: status.daysLeft }, 'Instagram token too young to refresh, will retry tomorrow')
      return
    }
    throw err
  }
}

/**
 * Traduce la respuesta de Meta a una alerta que se pueda usar. Las dos fallas
 * lanzan, porque un control que no pudo preguntar no puede quedar en verde, pero
 * dicen cosas distintas: solo la primera obliga a reponer el token.
 */
async function comprobarConMeta(daysLeft: number): Promise<string> {
  try {
    return await verifyAccessToken()
  } catch (err) {
    const detalle = err instanceof Error ? err.message : String(err)
    if (err instanceof InstagramAuthError) {
      throw new Error(
        `Meta rechazó el token de Instagram, aunque por fecha le quedan ${daysLeft} días: ` +
        `no se puede publicar hasta reponerlo. ${COMO_REPONERLO} Respuesta de Meta: ${detalle}`,
        { cause: err },
      )
    }
    throw new Error(
      'No se pudo comprobar con Meta si el token de Instagram sirve. No quiere decir que haya muerto: ' +
      `puede ser un corte de red o de Meta. Si mañana se repite, hay que revisarlo. Detalle: ${detalle}`,
      { cause: err },
    )
  }
}
