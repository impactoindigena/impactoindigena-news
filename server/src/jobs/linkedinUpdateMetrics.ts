import { createLogger } from '../lib/logger.js'
import { isLinkedInConfigured, LinkedInAuthError } from '../lib/linkedin.js'
import { tokenRejected } from '../lib/channelAlert.js'
import { updateMetrics } from '../services/linkedin.js'

const log = createLogger('linkedin_update_metrics')

export async function runLinkedInUpdateMetrics(): Promise<void> {
  log.info('starting LinkedIn metrics update job')

  if (!isLinkedInConfigured()) {
    log.warn('LinkedIn credentials not configured, skipping metrics update')
    return
  }

  try {
    await updateMetrics()
    log.info('LinkedIn metrics update complete')
  } catch (err) {
    log.error({ err }, 'LinkedIn metrics update failed')
    // Con el token rechazado el problema no es de este job, es del canal: sale
    // como aviso de canal y no como «Job falló: linkedin_update_metrics».
    if (err instanceof LinkedInAuthError) throw tokenRejected('LinkedIn', 'al leer las métricas', err)
    throw err
  }
}
