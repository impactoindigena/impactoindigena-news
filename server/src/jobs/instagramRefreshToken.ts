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
import { ChannelAlertError, CHANNEL_FIX, daysAgo, tokenRejected } from '../lib/channelAlert.js'

const log = createLogger('instagram_refresh_token')

/** Cómo se repone un token muerto. Va en el correo de alerta, con la receta completa. */
const COMO_REPONERLO = CHANNEL_FIX.Instagram.howTo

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
 * que salga la alerta y alguien genere uno nuevo a mano. Su último día no cuenta
 * como vencido: le quedan horas y Meta todavía lo renueva, así que se intenta.
 *
 * Los días en que no toca renovar, le pregunta a Meta si el token sirve. La fecha
 * registrada no alcanza: en diciembre de 2026 Meta invalidó el token casi dos meses
 * antes de su fecha y este job siguió saliendo en verde. Así, toda corrida que
 * termina bien pasó por una respuesta de Meta, sea al renovar o al preguntar.
 *
 * Cuando el token no sirve lanza un `ChannelAlertError`, que sale como aviso de
 * canal («Instagram no puede publicar») y no como un «Job falló» más. Cuando solo
 * no pudo preguntar, lanza un error común: ahí no se sabe si el canal está cortado.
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
      if (err instanceof InstagramAuthError) throw tokenRejected('Instagram', 'al intentar renovarlo', err)
      throw err
    }
    return
  }

  // Los días se redondean hacia abajo: negativo es vencido, y cero es que le
  // quedan horas. Con cero sigue de largo y se intenta renovar, como cualquier
  // otro día dentro del umbral.
  if (status.daysLeft < 0) {
    // Ya expiró: la API no resucita tokens muertos.
    throw new ChannelAlertError(
      `El token de Instagram venció ${daysAgo(-status.daysLeft)} y Meta no renueva uno vencido: ` +
      `no se puede publicar hasta reponerlo. ${COMO_REPONERLO}`,
      { channel: 'Instagram', kind: 'blocked' },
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
    if (err instanceof InstagramAuthError) throw tokenRejected('Instagram', 'al intentar renovarlo', err)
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
      throw new ChannelAlertError(
        `Meta rechazó el token de Instagram, aunque por fecha le quedan ${daysLeft} días: ` +
        `no se puede publicar hasta reponerlo. ${COMO_REPONERLO} Respuesta de Meta: ${detalle}`,
        { channel: 'Instagram', kind: 'blocked', cause: err },
      )
    }
    throw new Error(
      'No se pudo comprobar con Meta si el token de Instagram sirve. No quiere decir que haya muerto: ' +
      `puede ser un corte de red o de Meta. Si mañana se repite, hay que revisarlo. Detalle: ${detalle}`,
      { cause: err },
    )
  }
}
