import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockAxiosPost = vi.fn()
vi.mock('axios', () => ({
  default: { post: mockAxiosPost },
}))

const mockSendTransactional = vi.fn()
vi.mock('../services/brevo.js', () => ({
  sendTransactional: mockSendTransactional,
}))

const mockConfig = {
  alerts: { failureEmail: 'alertas@test.cl', throttleHours: 6 },
  scheduler: { timezone: 'America/Santiago' },
}
vi.mock('../config.js', () => ({ config: mockConfig }))

const { notifyJobFailure, notifyChannelAlert, notifyIncompleteInstagramPost } = await import('./notify.js')
const { ChannelAlertError } = await import('./channelAlert.js')

describe('notifyJobFailure — webhook', () => {
  const originalEnv = process.env.WEBHOOK_URL

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.WEBHOOK_URL
    mockConfig.alerts.failureEmail = 'alertas@test.cl'
    mockConfig.alerts.throttleHours = 6
    mockSendTransactional.mockResolvedValue(undefined)
  })

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.WEBHOOK_URL = originalEnv
    } else {
      delete process.env.WEBHOOK_URL
    }
  })

  it('does not POST when WEBHOOK_URL is not set', async () => {
    await notifyJobFailure('wh_unset_job', 'connection timeout')
    expect(mockAxiosPost).not.toHaveBeenCalled()
  })

  it('sends POST to WEBHOOK_URL with job failure details', async () => {
    process.env.WEBHOOK_URL = 'https://hooks.example.com/webhook'
    mockAxiosPost.mockResolvedValue({ status: 200 })

    await notifyJobFailure('wh_details_job', 'connection timeout')

    expect(mockAxiosPost).toHaveBeenCalledWith(
      'https://hooks.example.com/webhook',
      expect.objectContaining({
        content: 'Job **wh_details_job** failed: connection timeout',
        text: 'Job "wh_details_job" failed: connection timeout',
        jobName: 'wh_details_job',
        error: 'connection timeout',
        timestamp: expect.any(String),
      }),
      { timeout: 5000, maxContentLength: 1 * 1024 * 1024 },
    )
  })

  it('does not throw when webhook request fails', async () => {
    process.env.WEBHOOK_URL = 'https://hooks.example.com/webhook'
    mockAxiosPost.mockRejectedValue(new Error('network error'))

    await expect(notifyJobFailure('wh_fail_job', 'oops')).resolves.toBeUndefined()
  })
})

describe('notifyJobFailure — email alert', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.WEBHOOK_URL
    mockConfig.alerts.failureEmail = 'alertas@test.cl'
    mockConfig.alerts.throttleHours = 6
    mockSendTransactional.mockResolvedValue(undefined)
  })

  it('emails the configured address on job failure', async () => {
    await notifyJobFailure('email_send_job', 'LLM 401')

    expect(mockSendTransactional).toHaveBeenCalledTimes(1)
    const arg = mockSendTransactional.mock.calls[0][0]
    expect(arg.to).toBe('alertas@test.cl')
    expect(arg.subject).toContain('email_send_job')
    expect(arg.body).toContain('email_send_job')
    expect(arg.body).toContain('LLM 401')
  })

  it('throttles repeat failures of the same job to one email per window', async () => {
    await notifyJobFailure('email_throttle_job', 'first failure')
    await notifyJobFailure('email_throttle_job', 'second failure')

    expect(mockSendTransactional).toHaveBeenCalledTimes(1)
  })

  it('does not burn the throttle window when the send fails: the next failure retries', async () => {
    // Antes el cupo se marcaba ANTES de enviar: si Brevo fallaba, el job quedaba
    // silenciado throttleHours sin que hubiera salido ningun correo.
    mockSendTransactional.mockRejectedValueOnce(new Error('brevo down'))

    await notifyJobFailure('email_retry_job', 'first failure')
    await notifyJobFailure('email_retry_job', 'second failure')

    expect(mockSendTransactional).toHaveBeenCalledTimes(2)
    expect(mockSendTransactional.mock.calls[1][0].body).toContain('second failure')
  })

  it('throttles again once an email actually went out after an earlier failed send', async () => {
    mockSendTransactional.mockRejectedValueOnce(new Error('brevo down'))

    await notifyJobFailure('email_recover_job', 'first failure')
    await notifyJobFailure('email_recover_job', 'second failure')
    await notifyJobFailure('email_recover_job', 'third failure')

    expect(mockSendTransactional).toHaveBeenCalledTimes(2)
  })

  it('sends only one email when the same job fails twice at once', async () => {
    // El cupo se reserva antes de esperar a Brevo, asi dos fallos simultaneos no
    // mandan dos correos.
    let release: () => void = () => {}
    mockSendTransactional.mockImplementationOnce(
      () => new Promise<void>((resolve) => { release = resolve }),
    )

    const first = notifyJobFailure('email_concurrent_job', 'first failure')
    const second = notifyJobFailure('email_concurrent_job', 'second failure')
    release()
    await Promise.all([first, second])

    expect(mockSendTransactional).toHaveBeenCalledTimes(1)
  })

  it('does not email when failureEmail is empty', async () => {
    mockConfig.alerts.failureEmail = ''
    await notifyJobFailure('email_disabled_job', 'boom')

    expect(mockSendTransactional).not.toHaveBeenCalled()
  })

  it('does not throw when the email send fails', async () => {
    mockSendTransactional.mockRejectedValue(new Error('brevo down'))

    await expect(notifyJobFailure('email_error_job', 'boom')).resolves.toBeUndefined()
  })

  it('escapes HTML in the error to avoid breaking the email body', async () => {
    await notifyJobFailure('email_escape_job', '<script>alert(1)</script>')

    const arg = mockSendTransactional.mock.calls[0][0]
    expect(arg.body).toContain('&lt;script&gt;')
    expect(arg.body).not.toContain('<script>alert(1)</script>')
  })
})

// B44. Entre el 23-sep y el 18-dic de 2026 hubo algún «Job falló: <job>» en 70 de
// 87 días. El del 14-dic, que avisaba que Instagram había dejado de publicar,
// decía «Job falló: instagram_update_metrics» y nadie lo distinguió hasta el 17.
describe('notifyChannelAlert — aviso de que un canal no puede publicar', () => {
  // El tope es uno al día por canal y vive en el módulo, así que cada prueba
  // corre en un día propio. Enero: Chile está en UTC-3.
  let dia = 0
  const enChile = (hora: string) => new Date(`2027-01-${String(dia).padStart(2, '0')}T${hora}:00-03:00`)
  const diaSiguiente = () => { dia += 1 }

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.WEBHOOK_URL
    mockConfig.alerts.failureEmail = 'alertas@test.cl'
    mockSendTransactional.mockResolvedValue(undefined)
    diaSiguiente()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(enChile('09:00'))
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.WEBHOOK_URL
  })

  const cortado = (channel: 'Instagram' | 'LinkedIn' | 'Facebook' = 'Instagram', mensaje = 'Meta rechazó el token. Para reponerlo: generar uno nuevo.') =>
    new ChannelAlertError(mensaje, { channel, kind: 'blocked' })
  const porVencer = (daysLeft: number) =>
    new ChannelAlertError('El token de LinkedIn vence pronto.', { channel: 'LinkedIn', kind: 'expiring', daysLeft })

  it('el asunto dice qué canal no puede publicar y qué hay que hacer, no el nombre de un job', async () => {
    await notifyChannelAlert('instagram_update_metrics', cortado())

    expect(mockSendTransactional).toHaveBeenCalledTimes(1)
    const arg = mockSendTransactional.mock.calls[0][0]
    expect(arg.to).toBe('alertas@test.cl')
    expect(arg.subject).toBe('🔴 Instagram no puede publicar: hay que reponer el token — Impacto Indígena News')
    expect(arg.subject).not.toContain('Job falló')
    expect(arg.subject).not.toContain('instagram_update_metrics')
  })

  it('el cuerpo trae lo que pasó, cómo se arregla y qué job lo detectó', async () => {
    await notifyChannelAlert('instagram_update_metrics', cortado())

    const { body } = mockSendTransactional.mock.calls[0][0]
    expect(body).toContain('Instagram no puede publicar')
    expect(body).toContain('Meta rechazó el token. Para reponerlo: generar uno nuevo.')
    expect(body).toContain('instagram_update_metrics')
    expect(body).toContain('una vez al día')
  })

  it.each([
    ['LinkedIn', 'hay que reautorizar'],
    ['Facebook', 'hay que generar un token nuevo'],
  ] as const)('cada canal dice su propio arreglo: %s', async (channel, arreglo) => {
    await notifyChannelAlert('un_job', cortado(channel))

    expect(mockSendTransactional.mock.calls[0][0].subject)
      .toBe(`🔴 ${channel} no puede publicar: ${arreglo} — Impacto Indígena News`)
  })

  it.each([
    [5, 'en 5 días'],
    [1, 'en 1 día'],
    [0, 'en menos de un día'],
  ])('un token por vencer dice cuánto queda: %i → «%s»', async (daysLeft, plazo) => {
    await notifyChannelAlert('linkedin_check_token', porVencer(daysLeft))

    const arg = mockSendTransactional.mock.calls[0][0]
    expect(arg.subject).toBe(`🟠 LinkedIn deja de publicar ${plazo}: hay que reautorizar — Impacto Indígena News`)
    expect(arg.body).toContain(`LinkedIn deja de publicar ${plazo}`)
  })

  // El 14-dic lo vieron las métricas a las 00:00 y habría vuelto a verlo el control
  // del token a las 02:30. Es un solo hecho: un correo.
  it('un solo correo al día por canal, lo detecte el job que lo detecte', async () => {
    vi.setSystemTime(enChile('00:00'))
    await notifyChannelAlert('instagram_update_metrics', cortado())
    vi.setSystemTime(enChile('02:30'))
    await notifyChannelAlert('instagram_refresh_token', cortado())
    for (const hora of ['06:00', '12:00', '18:00']) {
      vi.setSystemTime(enChile(hora))
      await notifyChannelAlert('instagram_update_metrics', cortado())
    }

    expect(mockSendTransactional).toHaveBeenCalledTimes(1)
  })

  // Con una ventana de horas igual al intervalo del cron, entre el 14 y el
  // 18-dic de 2026 salieron 11 avisos en 18 franjas. El día no se salta ninguno.
  it('avisa todos los días mientras siga cortado, a la misma hora', async () => {
    for (let n = 0; n < 4; n++) {
      if (n > 0) diaSiguiente()
      vi.setSystemTime(enChile('00:00'))
      await notifyChannelAlert('instagram_update_metrics', cortado())
    }

    expect(mockSendTransactional).toHaveBeenCalledTimes(4)
  })

  it('al día siguiente vuelve a avisar aunque no hayan pasado 24 horas', async () => {
    vi.setSystemTime(enChile('18:00'))
    await notifyChannelAlert('instagram_update_metrics', cortado())
    diaSiguiente()
    vi.setSystemTime(enChile('00:00'))
    await notifyChannelAlert('instagram_update_metrics', cortado())

    expect(mockSendTransactional).toHaveBeenCalledTimes(2)
  })

  // El día es el del scheduler (hora de Chile), que es el de quien lee el correo.
  it('las 20:30 y las 21:30 de Chile son el mismo día, aunque en UTC ya cambió la fecha', async () => {
    vi.setSystemTime(enChile('20:30'))
    await notifyChannelAlert('instagram_update_metrics', cortado())
    vi.setSystemTime(enChile('21:30'))
    await notifyChannelAlert('instagram_update_metrics', cortado())

    expect(mockSendTransactional).toHaveBeenCalledTimes(1)
  })

  it('las 23:30 y las 00:30 de Chile son dos días, aunque en UTC sea la misma fecha', async () => {
    vi.setSystemTime(enChile('23:30'))
    await notifyChannelAlert('instagram_update_metrics', cortado())
    diaSiguiente()
    vi.setSystemTime(enChile('00:30'))
    await notifyChannelAlert('instagram_update_metrics', cortado())

    expect(mockSendTransactional).toHaveBeenCalledTimes(2)
  })

  it('cada canal lleva su propia cuenta', async () => {
    await notifyChannelAlert('instagram_refresh_token', cortado('Instagram'))
    await notifyChannelAlert('facebook_check_token', cortado('Facebook'))

    expect(mockSendTransactional).toHaveBeenCalledTimes(2)
  })

  it('que esté por vencer y que ya no sirva son dos avisos distintos', async () => {
    await notifyChannelAlert('linkedin_check_token', porVencer(0))
    await notifyChannelAlert('linkedin_check_token', cortado('LinkedIn'))

    expect(mockSendTransactional).toHaveBeenCalledTimes(2)
    expect(mockSendTransactional.mock.calls[1][0].subject).toContain('🔴 LinkedIn no puede publicar')
  })

  it('si el envío falla no gasta el aviso del día: la corrida siguiente lo reintenta', async () => {
    mockSendTransactional.mockRejectedValueOnce(new Error('brevo down'))

    await notifyChannelAlert('instagram_update_metrics', cortado())
    await notifyChannelAlert('instagram_refresh_token', cortado())
    await notifyChannelAlert('instagram_update_metrics', cortado())

    expect(mockSendTransactional).toHaveBeenCalledTimes(2)
  })

  it('dos jobs que lo detectan a la vez mandan un solo correo', async () => {
    let soltar: () => void = () => {}
    mockSendTransactional.mockImplementationOnce(() => new Promise<void>((resolve) => { soltar = resolve }))

    const uno = notifyChannelAlert('instagram_update_metrics', cortado())
    const dos = notifyChannelAlert('instagram_refresh_token', cortado())
    soltar()
    await Promise.all([uno, dos])

    expect(mockSendTransactional).toHaveBeenCalledTimes(1)
  })

  it('no le quita su aviso a un fallo común del mismo job', async () => {
    await notifyChannelAlert('aviso_y_fallo_job', cortado())
    await notifyJobFailure('aviso_y_fallo_job', 'se cayó la base')

    expect(mockSendTransactional).toHaveBeenCalledTimes(2)
    expect(mockSendTransactional.mock.calls[1][0].subject).toContain('Job falló: aviso_y_fallo_job')
  })

  it('sin casilla configurada no manda nada, y no revienta', async () => {
    mockConfig.alerts.failureEmail = ''

    await expect(notifyChannelAlert('instagram_update_metrics', cortado())).resolves.toBeUndefined()
    expect(mockSendTransactional).not.toHaveBeenCalled()
  })

  it('no revienta si el envío falla', async () => {
    mockSendTransactional.mockRejectedValue(new Error('brevo down'))

    await expect(notifyChannelAlert('instagram_update_metrics', cortado())).resolves.toBeUndefined()
  })

  it('escapa el HTML del mensaje', async () => {
    await notifyChannelAlert('instagram_update_metrics', cortado('Instagram', 'Respuesta de Meta: <script>alert(1)</script>'))

    const { body } = mockSendTransactional.mock.calls[0][0]
    expect(body).toContain('&lt;script&gt;')
    expect(body).not.toContain('<script>alert(1)</script>')
  })

  it('también sale por el webhook, cuando hay uno', async () => {
    process.env.WEBHOOK_URL = 'https://hooks.example.com/webhook'
    mockAxiosPost.mockResolvedValue({ status: 200 })

    await notifyChannelAlert('instagram_update_metrics', cortado())

    expect(mockAxiosPost).toHaveBeenCalledWith(
      'https://hooks.example.com/webhook',
      expect.objectContaining({
        jobName: 'instagram_update_metrics',
        error: 'Meta rechazó el token. Para reponerlo: generar uno nuevo.',
      }),
      { timeout: 5000, maxContentLength: 1 * 1024 * 1024 },
    )
  })
})

// B49. Un post en vivo sin algo de lo que se mandó: Instagram sigue publicando, así
// que no es un aviso de canal, y ningún job falló.
describe('notifyIncompleteInstagramPost — un post que salió incompleto', () => {
  const PERMALINK = 'https://www.instagram.com/p/DEhjQrAx0Zk/'

  const sinTexto = (extra: Partial<Parameters<typeof notifyIncompleteInstagramPost>[0]> = {}) => ({
    configIssue: 'CAPTION_NOT_ATTACHED',
    storyTitle: 'Mapuches enfrentan desalojo',
    permalink: PERMALINK,
    caption: 'Primer párrafo.\n\nReporteó: Radio Kurruf\nhttps://impactoindigena.news/stories/x',
    ...extra,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.WEBHOOK_URL
    mockConfig.alerts.failureEmail = 'alertas@test.cl'
    mockSendTransactional.mockResolvedValue(undefined)
  })

  afterEach(() => {
    delete process.env.WEBHOOK_URL
  })

  it('sin el texto: el asunto dice qué pasó y qué hay que hacer', async () => {
    await notifyIncompleteInstagramPost(sinTexto())

    expect(mockSendTransactional).toHaveBeenCalledTimes(1)
    const arg = mockSendTransactional.mock.calls[0][0]
    expect(arg.to).toBe('alertas@test.cl')
    expect(arg.subject).toBe('🟠 Instagram publicó sin el texto: hay que agregarlo a mano — Impacto Indígena News')
  })

  it('el cuerpo trae la nota, el enlace al post, los pasos y lo que dijo Meta', async () => {
    await notifyIncompleteInstagramPost(sinTexto())

    const { body } = mockSendTransactional.mock.calls[0][0]
    expect(body).toContain('Mapuches enfrentan desalojo')
    expect(body).toContain(`<a href="${PERMALINK}">`)
    expect(body).toContain('«Editar»')
    expect(body).toContain('CAPTION_NOT_ATTACHED')
  })

  // Es lo que se copia y se pega: sin los saltos, el post quedaría en un párrafo.
  it('el texto para pegar conserva sus saltos de línea', async () => {
    await notifyIncompleteInstagramPost(sinTexto())

    expect(mockSendTransactional.mock.calls[0][0].body)
      .toContain('Primer párrafo.<br><br>Reporteó: Radio Kurruf<br>https://impactoindigena.news/stories/x')
  })

  it('si faltó otra cosa, pide revisarlo y no manda a pegar el texto', async () => {
    await notifyIncompleteInstagramPost(sinTexto({ configIssue: 'USER_TAGGING_FAILURE' }))

    const arg = mockSendTransactional.mock.calls[0][0]
    expect(arg.subject).toBe('🟠 Instagram publicó un post incompleto: hay que revisarlo — Impacto Indígena News')
    expect(arg.body).toContain('USER_TAGGING_FAILURE')
    expect(arg.body).toContain(`<a href="${PERMALINK}">`)
    expect(arg.body).not.toContain('Pega el texto')
  })

  it('sin enlace al post, manda al perfil', async () => {
    await notifyIncompleteInstagramPost(sinTexto({ permalink: undefined }))

    const { body } = mockSendTransactional.mock.calls[0][0]
    expect(body).toContain('Abre el perfil de Instagram')
    expect(body).not.toContain('<a href')
  })

  // Cada post se arregla por separado: el tope de uno al día es de los avisos de canal.
  it('dos posts incompletos el mismo día son dos correos', async () => {
    await notifyIncompleteInstagramPost(sinTexto())
    await notifyIncompleteInstagramPost(sinTexto({ storyTitle: 'Otra nota' }))

    expect(mockSendTransactional).toHaveBeenCalledTimes(2)
    expect(mockSendTransactional.mock.calls[1][0].body).toContain('Otra nota')
  })

  it('no sale por el webhook, que anuncia jobs fallidos', async () => {
    process.env.WEBHOOK_URL = 'https://hooks.example.com/webhook'

    await notifyIncompleteInstagramPost(sinTexto())

    expect(mockAxiosPost).not.toHaveBeenCalled()
    expect(mockSendTransactional).toHaveBeenCalledTimes(1)
  })

  it('sin casilla configurada no manda nada, y no revienta', async () => {
    mockConfig.alerts.failureEmail = ''

    await expect(notifyIncompleteInstagramPost(sinTexto())).resolves.toBeUndefined()
    expect(mockSendTransactional).not.toHaveBeenCalled()
  })

  it('no revienta si el envío falla', async () => {
    mockSendTransactional.mockRejectedValue(new Error('brevo down'))

    await expect(notifyIncompleteInstagramPost(sinTexto())).resolves.toBeUndefined()
  })

  it.each([
    ['el título', { storyTitle: '<script>x</script>' }],
    ['el título, si faltó otra cosa', { storyTitle: '<script>x</script>', configIssue: 'USER_TAGGING_FAILURE' }],
    ['el texto', { caption: '<script>x</script>' }],
    ['la respuesta de Meta', { configIssue: '<script>x</script>' }],
    ['el enlace', { permalink: 'https://www.instagram.com/"><script>x</script>' }],
  ])('escapa el HTML de %s', async (_campo, extra) => {
    await notifyIncompleteInstagramPost(sinTexto(extra))

    const { body } = mockSendTransactional.mock.calls[0][0]
    expect(body).toContain('&lt;script&gt;')
    expect(body).not.toContain('<script>')
  })
})
