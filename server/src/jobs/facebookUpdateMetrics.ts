import { createLogger } from '../lib/logger.js'
import { isFacebookConfigured, FacebookAuthError } from '../lib/facebook.js'
import { tokenRejected } from '../lib/channelAlert.js'
import { updateMetrics } from '../services/facebook.js'

const log = createLogger('facebook_update_metrics')

export async function runFacebookUpdateMetrics(): Promise<void> {
  log.info('starting Facebook metrics update job')

  if (!isFacebookConfigured()) {
    log.warn('Facebook credentials not configured, skipping metrics update')
    return
  }

  try {
    await updateMetrics()
    log.info('Facebook metrics update complete')
  } catch (err) {
    log.error({ err }, 'Facebook metrics update failed')
    // Con el token rechazado el problema no es de este job, es del canal: sale
    // como aviso de canal y no como «Job falló: facebook_update_metrics».
    if (err instanceof FacebookAuthError) throw tokenRejected('Facebook', 'al leer las métricas', err)
    throw err
  }
}
