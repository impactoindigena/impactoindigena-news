import { createLogger } from '../lib/logger.js'
import { isInstagramConfigured, InstagramAuthError } from '../lib/instagram.js'
import { tokenRejected } from '../lib/channelAlert.js'
import { updateMetrics } from '../services/instagram.js'

const log = createLogger('instagram_update_metrics')

export async function runInstagramUpdateMetrics(): Promise<void> {
  log.info('starting Instagram metrics update job')

  if (!isInstagramConfigured()) {
    log.warn('Instagram credentials not configured, skipping metrics update')
    return
  }

  try {
    await updateMetrics()
    log.info('Instagram metrics update complete')
  } catch (err) {
    log.error({ err }, 'Instagram metrics update failed')
    // Con el token rechazado el problema no es de este job, es del canal: sale
    // como aviso de canal y no como «Job falló: instagram_update_metrics».
    if (err instanceof InstagramAuthError) throw tokenRejected('Instagram', 'al leer las métricas', err)
    throw err
  }
}
