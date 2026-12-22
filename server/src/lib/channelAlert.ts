/**
 * Un fallo que deja a un canal sin publicar hasta que una persona actúe: el
 * token murió, o está por vencer y solo alguien puede reponerlo.
 *
 * Existe para que ese aviso se reconozca en la bandeja. Entre el 23-sep y el
 * 18-dic de 2026 hubo algún correo «Job falló: <job>» en 70 de 87 días, y el
 * del 14-dic, que avisaba que Instagram había dejado de publicar, decía «Job
 * falló: instagram_update_metrics», igual que todos los demás. Se actuó recién
 * el 17.
 *
 * Un job que lanza este error no manda el aviso genérico: el scheduler lo pasa
 * a `notifyChannelAlert` (`lib/notify.ts`), que escribe un asunto con el canal y
 * lo que hay que hacer, y manda a lo más uno al día por canal.
 */

export type AlertChannel = 'Instagram' | 'LinkedIn' | 'Facebook'

/** `blocked`: ya no puede publicar. `expiring`: todavía publica, por `daysLeft` días. */
export type ChannelAlertKind = 'blocked' | 'expiring'

interface ChannelFix {
  /** Quién responde cuando se le pregunta por el token. */
  provider: string
  /** Lo que hay que hacer, en pocas palabras: va en el asunto del correo. */
  action: string
  /** La receta completa: va en el cuerpo, dentro del mensaje del job. */
  howTo: string
}

/**
 * Qué hay que hacer para que cada canal vuelva a publicar. Está en un solo lugar
 * porque lo dicen varios jobs del mismo canal (el que vigila el token y el que
 * lee las métricas) y tienen que decir lo mismo.
 */
export const CHANNEL_FIX: Record<AlertChannel, ChannelFix> = {
  Instagram: {
    provider: 'Meta',
    action: 'hay que reponer el token',
    // Sin borrar la fila, el valor muerto de la base le sigue ganando al nuevo y
    // el canal no revive (`.context/instagram.md`, «Common Issues»).
    howTo:
      'Para reponerlo: generar un token largo nuevo en la consola de Meta, ponerlo en INSTAGRAM_ACCESS_TOKEN, '
      + "borrar la fila de social_tokens con provider = 'instagram' y reiniciar el servidor.",
  },
  LinkedIn: {
    provider: 'LinkedIn',
    action: 'hay que reautorizar',
    // LinkedIn solo da tokens de renovación a socios aprobados, y esta app no lo
    // es (`.context/linkedin.md`, «Token lifecycle»).
    howTo: 'LinkedIn no renueva solo el token de esta app: se reautoriza a mano, en el panel, LinkedIn → Reautorizar.',
  },
  Facebook: {
    provider: 'Meta',
    action: 'hay que generar un token nuevo',
    // Misma trampa que Instagram: la fila de la base le gana a la variable.
    howTo:
      'No se renueva solo. Para reponerlo: generar un token de Página nuevo, ponerlo en FACEBOOK_PAGE_ACCESS_TOKEN, '
      + "borrar la fila de social_tokens con provider = 'facebook' y reiniciar el servidor.",
  },
}

export class ChannelAlertError extends Error {
  readonly channel: AlertChannel
  readonly kind: ChannelAlertKind
  /** Solo con `expiring`: días de vida que le quedan al token. */
  readonly daysLeft?: number

  constructor(
    message: string,
    init: { channel: AlertChannel; kind: ChannelAlertKind; daysLeft?: number; cause?: unknown },
  ) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'ChannelAlertError'
    this.channel = init.channel
    this.kind = init.kind
    this.daysLeft = init.daysLeft
  }
}

/**
 * El proveedor rechazó el token mientras un job hacía otra cosa (leer métricas,
 * renovar). El canal queda igual de cortado que si lo hubiera encontrado el job
 * que vigila el token, así que es la misma alerta y lleva la misma receta.
 */
export function tokenRejected(channel: AlertChannel, doing: string, err: unknown): ChannelAlertError {
  const { provider, howTo } = CHANNEL_FIX[channel]
  const token = provider === channel ? 'el token' : `el token de ${channel}`
  const detail = err instanceof Error ? err.message : String(err)
  return new ChannelAlertError(
    `${provider} rechazó ${token} ${doing}: ${channel} no puede publicar hasta que se arregle. `
    + `${howTo} Respuesta de ${provider}: ${detail}`,
    { channel, kind: 'blocked', cause: err },
  )
}

/** El plazo como se lee en el aviso: «en 5 días», «en 1 día», «en menos de un día». */
export function withinDays(daysLeft: number): string {
  if (daysLeft <= 0) return 'en menos de un día'
  return daysLeft === 1 ? 'en 1 día' : `en ${daysLeft} días`
}

/**
 * Cuánto hace que venció, como se lee en el aviso. Los días vienen redondeados
 * hacia abajo, así que 1 quiere decir «en las últimas 24 horas».
 */
export function daysAgo(days: number): string {
  return days <= 1 ? 'hace menos de un día' : `hace ${days} días`
}

// En hora de Chile, como las demás fechas que lee una persona
// (`lib/fechaDelOriginal.ts`): quien recibe el aviso está ahí.
const ALERT_DATE = new Intl.DateTimeFormat('es-CL', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Santiago',
})

/** Una fecha de vencimiento como va en el aviso: «18 de enero de 2027». */
export function alertDate(date: Date): string {
  return ALERT_DATE.format(date)
}
