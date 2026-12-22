import axios from 'axios'
import { createLogger } from './logger.js'
import { config } from '../config.js'
import { sendTransactional } from '../services/brevo.js'
import { CHANNEL_FIX, withinDays, type ChannelAlertError } from './channelAlert.js'

const log = createLogger('notify')

// In-memory throttle: at most one email per job per window. A job that keeps
// failing every cron tick (e.g. a rotated LLM key) would otherwise flood the
// inbox — the Azure 401 outage failed thousands of times over 4 days.
const lastEmailAt = new Map<string, number>()

// Avisos de canal: a lo más uno al día por canal y tipo, lo detecte el job que
// lo detecte. Guarda el día del último correo y no una ventana de horas, porque
// una ventana igual al intervalo del cron deja pasar un aviso o no según
// milisegundos: con el tope de 6 h y `instagram_update_metrics` cada 6 h, entre
// el 14 y el 18-dic de 2026 salieron 11 avisos en 18 franjas. El día es el del
// scheduler, que es el de quien lee.
const lastChannelAlertDay = new Map<string, string>()

const SCHEDULER_DAY = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: config.scheduler.timezone,
})

/**
 * Fan out a job-failure notification to all configured channels.
 * Channels are independent: one failing never blocks the other.
 */
export async function notifyJobFailure(jobName: string, error: string): Promise<void> {
  await Promise.allSettled([
    sendWebhook(jobName, error),
    sendEmailAlert(jobName, error),
  ])
}

/**
 * Aviso de que un canal no puede publicar, o está por dejar de hacerlo. Mismos
 * destinos que `notifyJobFailure`, con otro correo: el asunto dice qué canal y qué
 * hay que hacer, para que no se pierda entre los «Job falló».
 */
export async function notifyChannelAlert(jobName: string, alert: ChannelAlertError): Promise<void> {
  await Promise.allSettled([
    sendWebhook(jobName, alert.message),
    sendChannelEmail(jobName, alert),
  ])
}

async function sendWebhook(jobName: string, error: string): Promise<void> {
  const url = process.env.WEBHOOK_URL
  if (!url) return

  try {
    await axios.post(url, {
      content: `Job **${jobName}** failed: ${error}`,
      text: `Job "${jobName}" failed: ${error}`,
      jobName,
      error,
      timestamp: new Date().toISOString(),
    }, { timeout: 5000, maxContentLength: 1 * 1024 * 1024 })
  } catch (err) {
    log.warn({ err, jobName }, 'failed to send webhook notification')
  }
}

async function sendEmailAlert(jobName: string, error: string): Promise<void> {
  const to = config.alerts.failureEmail
  if (!to) {
    // Sin destinatario no hay a quien avisar, y un fallo de job que nadie ve es
    // peor que el fallo mismo: el token de Instagram estuvo muerto 12 dias
    // porque el error se tragaba en silencio. Que quede en el log, siempre.
    log.error({ jobName, error }, 'ALERT_EMAIL no esta configurada: la alerta de fallo NO se envio a nadie')
    return
  }

  // Throttle per job so a persistently failing job sends at most one email
  // per window instead of one per cron tick.
  const now = Date.now()
  const windowMs = config.alerts.throttleHours * 60 * 60 * 1000
  const last = lastEmailAt.get(jobName) ?? 0
  if (now - last < windowMs) {
    log.info({ jobName }, 'job failure email throttled')
    return
  }
  // El cupo se reserva ANTES de esperar a Brevo, para que dos fallos simultaneos
  // del mismo job no manden dos correos, y se devuelve abajo si el envio falla:
  // un cupo gastado sin correo silencia el job throttleHours sin avisar a nadie.
  lastEmailAt.set(jobName, now)

  const safeError = error.length > 1000 ? `${error.slice(0, 1000)}…` : error
  const timestamp = new Date().toISOString()

  try {
    await sendTransactional({
      to,
      subject: `⚠️ Job falló: ${jobName} — Impacto Indígena News`,
      body: `
        <div style="font-family: -apple-system, system-ui, sans-serif; max-width: 560px;">
          <h2 style="color: #C8473A; margin: 0 0 8px;">Falló un job programado</h2>
          <p style="color: #1C1917; font-size: 15px; margin: 0 0 16px;">
            El job <strong>${escapeHtml(jobName)}</strong> falló en el pipeline de Impacto Indígena News.
          </p>
          <table style="font-size: 14px; color: #44403C; border-collapse: collapse;">
            <tr><td style="padding: 4px 12px 4px 0; color: #78716C;">Job</td><td><code>${escapeHtml(jobName)}</code></td></tr>
            <tr><td style="padding: 4px 12px 4px 0; color: #78716C; vertical-align: top;">Error</td><td><code>${escapeHtml(safeError)}</code></td></tr>
            <tr><td style="padding: 4px 12px 4px 0; color: #78716C;">Hora (UTC)</td><td>${timestamp}</td></tr>
          </table>
          <p style="color: #78716C; font-size: 13px; margin: 16px 0 0;">
            Revisa el panel de administración para más detalle. No recibirás otro aviso de este mismo job
            durante las próximas ${config.alerts.throttleHours} horas.
          </p>
        </div>
      `.trim(),
    })
    log.info({ jobName, to }, 'job failure email sent')
  } catch (err) {
    // Nada salio: devolver el cupo para que el proximo fallo del job reintente.
    lastEmailAt.delete(jobName)
    log.error({ err, jobName }, 'failed to send job failure email: the alert did NOT go out, the next failure will retry')
  }
}

/** «Instagram no puede publicar» o «LinkedIn deja de publicar en 5 días». */
function channelHeadline(alert: ChannelAlertError): string {
  return alert.kind === 'blocked'
    ? `${alert.channel} no puede publicar`
    : `${alert.channel} deja de publicar ${withinDays(alert.daysLeft ?? 0)}`
}

async function sendChannelEmail(jobName: string, alert: ChannelAlertError): Promise<void> {
  const to = config.alerts.failureEmail
  if (!to) {
    log.error(
      { jobName, channel: alert.channel, kind: alert.kind, error: alert.message },
      'ALERT_EMAIL no esta configurada: la alerta de canal NO se envio a nadie',
    )
    return
  }

  const key = `${alert.channel}:${alert.kind}`
  const today = SCHEDULER_DAY.format(new Date())
  if (lastChannelAlertDay.get(key) === today) {
    log.info({ jobName, channel: alert.channel, kind: alert.kind }, 'channel alert already sent today')
    return
  }
  // Igual que arriba: el cupo se reserva antes de esperar a Brevo y se devuelve
  // si el envio falla, para que la proxima corrida del dia lo reintente.
  lastChannelAlertDay.set(key, today)

  const headline = channelHeadline(alert)
  const message = alert.message.length > 1000 ? `${alert.message.slice(0, 1000)}…` : alert.message
  const timestamp = new Date().toISOString()

  try {
    await sendTransactional({
      to,
      subject: `${alert.kind === 'blocked' ? '🔴' : '🟠'} ${headline}: ${CHANNEL_FIX[alert.channel].action} — Impacto Indígena News`,
      body: `
        <div style="font-family: -apple-system, system-ui, sans-serif; max-width: 560px;">
          <h2 style="color: #C8473A; margin: 0 0 8px;">${escapeHtml(headline)}</h2>
          <p style="color: #1C1917; font-size: 15px; margin: 0 0 16px;">${escapeHtml(message)}</p>
          <table style="font-size: 14px; color: #44403C; border-collapse: collapse;">
            <tr><td style="padding: 4px 12px 4px 0; color: #78716C;">Canal</td><td>${escapeHtml(alert.channel)}</td></tr>
            <tr><td style="padding: 4px 12px 4px 0; color: #78716C;">Lo detectó</td><td><code>${escapeHtml(jobName)}</code></td></tr>
            <tr><td style="padding: 4px 12px 4px 0; color: #78716C;">Hora (UTC)</td><td>${timestamp}</td></tr>
          </table>
          <p style="color: #78716C; font-size: 13px; margin: 16px 0 0;">
            Este aviso llega a lo más una vez al día mientras ${escapeHtml(alert.channel)} siga así,
            y deja de llegar cuando se arregle.
          </p>
        </div>
      `.trim(),
    })
    log.info({ jobName, channel: alert.channel, kind: alert.kind }, 'channel alert email sent')
  } catch (err) {
    lastChannelAlertDay.delete(key)
    log.error(
      { err, jobName, channel: alert.channel, kind: alert.kind },
      'failed to send channel alert email: the alert did NOT go out, the next failure today will retry',
    )
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
