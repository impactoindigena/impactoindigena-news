import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const mockAxiosInstance = {
  post: vi.fn(),
  get: vi.fn(),
  patch: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  interceptors: {
    request: { use: vi.fn() },
    response: { use: vi.fn() },
  },
}

vi.mock('axios', () => ({
  default: {
    create: () => mockAxiosInstance,
  },
}))

const mockResolveMx = vi.fn()
vi.mock('dns/promises', () => ({
  resolveMx: mockResolveMx,
}))

const {
  createCampaign,
  sendCampaign,
  getCampaignStats,
  getCampaignDelivery,
  edicionYaEnviada,
  createContact,
  updateContact,
  deleteContact,
  sendTransactional,
  verifyEmail,
} = await import('./brevo.js')

describe('Brevo API client', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // Si el semanal falla después de que Brevo lo aceptó, la base no se entera y el
  // envío de las 9:00 mandaba otra edición a la misma lista.
  describe('edicionYaEnviada', () => {
    const LUNES = new Date('2026-12-28T00:00:00.000Z')
    const semanal = { name: 'Impacto Indígena News — Semana N° 52 (21–27 de diciembre de 2026)', status: 'sent', createdAt: '2026-12-28T09:00:08.000Z', recipients: { lists: [2] } }
    const con = (...campaigns: unknown[]) => mockAxiosInstance.get.mockResolvedValueOnce({ data: { count: campaigns.length, campaigns } })

    it.each(['sent', 'queued', 'in_process', 'archive', 'suspended'])('sí: hay una campaña de hoy en estado «%s»', async (status) => {
      con({ ...semanal, status })
      expect(await edicionYaEnviada(LUNES)).toBe(true)
    })

    it.each([
      ['quedó en borrador: Brevo no la tomó', { status: 'draft' }],
      ['se canceló', { status: 'cancelled' }],
      ['es de antes', { createdAt: '2026-12-27T23:59:59.000Z' }],
      ['es una prueba', { name: `[TEST] ${semanal.name}` }],
      ['es de otra lista', { recipients: { lists: [7] } }],
    ])('no: %s', async (_caso, cambio) => {
      con({ ...semanal, ...cambio })
      expect(await edicionYaEnviada(LUNES)).toBe(false)
    })

    it('el semanal solo mira semanales', async () => {
      con({ ...semanal, name: 'Impacto Indígena News — lunes, 28 de diciembre de 2026' })
      expect(await edicionYaEnviada(LUNES, 'Semana N°')).toBe(false)
      con(semanal)
      expect(await edicionYaEnviada(LUNES, 'Semana N°')).toBe(true)
    })

    it('sin campañas no falla, y no pide el HTML: cada edición pesa hasta 354 KB y el cliente corta en 1 MB', async () => {
      mockAxiosInstance.get.mockResolvedValueOnce({ data: { count: 0 } })
      expect(await edicionYaEnviada(LUNES)).toBe(false)
      expect(mockAxiosInstance.get).toHaveBeenCalledWith('/emailCampaigns', { params: expect.objectContaining({ excludeHtmlContent: true, sort: 'desc' }) })
    })
  })

  describe('createCampaign', () => {
    it('creates a campaign and returns data', async () => {
      mockAxiosInstance.post.mockResolvedValue({ data: { id: 42 } })

      const result = await createCampaign({
        name: 'Test',
        subject: 'Subject',
        body: '<h1>Hello</h1>',
        audienceType: 'ALL',
      })

      expect(result).toMatchObject({ id: '42', name: 'Test', status: 'draft', type: 'classic' })
      expect(mockAxiosInstance.post).toHaveBeenCalledWith(
        '/emailCampaigns',
        expect.objectContaining({ name: 'Test', subject: 'Subject', htmlContent: '<h1>Hello</h1>' }),
      )
    })
  })

  describe('sendCampaign', () => {
    it('sends immediately when no scheduledFor', async () => {
      mockAxiosInstance.post.mockResolvedValue({ data: {} })
      await sendCampaign('campaign-1')
      expect(mockAxiosInstance.post).toHaveBeenCalledWith('/emailCampaigns/campaign-1/sendNow')
      expect(mockAxiosInstance.put).not.toHaveBeenCalled()
    })

    it('schedules send when scheduledFor is provided, and does NOT send now', async () => {
      // Hasta el 7-nov-2026 este test exigía llamar a sendNow después de
      // programar. Según Brevo, sendNow «programa la campaña para la hora
      // actual»: lo programado salía en el acto.
      mockAxiosInstance.put.mockResolvedValue({ data: {} })
      mockAxiosInstance.post.mockResolvedValue({ data: {} })
      await sendCampaign('campaign-1', '2025-01-15T10:00:00Z')
      expect(mockAxiosInstance.put).toHaveBeenCalledWith(
        '/emailCampaigns/campaign-1',
        { scheduledAt: '2025-01-15T10:00:00Z' },
      )
      expect(mockAxiosInstance.post).not.toHaveBeenCalledWith('/emailCampaigns/campaign-1/sendNow')
    })
  })

  describe('getCampaignStats', () => {
    // La forma es la que devolvió Brevo el 24-dic-2026: una lista con una entrada
    // por lista de contactos, y `globalStats` en cero. El doble anterior de esta
    // prueba era un objeto, y por eso el defecto pasó en verde.
    it('returns campaign stats', async () => {
      mockAxiosInstance.get.mockResolvedValue({
        data: {
          statistics: {
            globalStats: { sent: 0, delivered: 0 },
            campaignStats: [{
              listId: 2,
              sent: 102,
              delivered: 100,
              uniqueViews: 50,
              uniqueClicks: 20,
              hardBounces: 1,
              softBounces: 1,
              unsubscriptions: 0,
            }],
          },
        },
      })

      const result = await getCampaignStats('campaign-1')
      expect(result).toEqual({ delivered: 100, opened: 50, clicked: 20, bounced: 2, complained: 0 })
      expect(mockAxiosInstance.get).toHaveBeenCalledWith('/emailCampaigns/campaign-1')
    })

    it('una campaña mandada a dos listas suma las dos', async () => {
      mockAxiosInstance.get.mockResolvedValue({
        data: {
          statistics: {
            campaignStats: [
              { listId: 2, delivered: 12, uniqueViews: 6, uniqueClicks: 2, hardBounces: 0, softBounces: 1, unsubscriptions: 1 },
              { listId: 5, delivered: 30, uniqueViews: 9, uniqueClicks: 1, hardBounces: 1, softBounces: 0 },
            ],
          },
        },
      })

      await expect(getCampaignStats('campaign-2')).resolves.toEqual({ delivered: 42, opened: 15, clicked: 3, bounced: 2, complained: 1 })
    })

    it('sin cifras todavía, todo en cero y no NaN', async () => {
      const cero = { delivered: 0, opened: 0, clicked: 0, bounced: 0, complained: 0 }
      for (const statistics of [undefined, {}, { campaignStats: [] }, { campaignStats: [{ listId: 2 }] }]) {
        mockAxiosInstance.get.mockResolvedValue({ data: { status: 'draft', statistics } })
        await expect(getCampaignStats('campaign-3')).resolves.toEqual(cero)
      }
    })
  })

  // Referencia de Brevo (GET /emailCampaigns/{id}): `sentDate` solo viene con `status: "sent"`.
  describe('getCampaignDelivery', () => {
    it('trae el estado y la fecha de envío en la misma llamada', async () => {
      mockAxiosInstance.get.mockResolvedValue({
        data: { status: 'sent', sentDate: '2026-10-26T09:00:12.000Z', statistics: { campaignStats: [{ listId: 2, delivered: 8 }] } },
      })

      const r = await getCampaignDelivery('campaign-1')

      expect(r.status).toBe('sent')
      expect(r.sentDate).toBe('2026-10-26T09:00:12.000Z')
      expect(r.stats.delivered).toBe(8)
      expect(mockAxiosInstance.get).toHaveBeenCalledTimes(1)
    })

    it('en proceso no trae fecha', async () => {
      mockAxiosInstance.get.mockResolvedValue({ data: { status: 'in_process', statistics: {} } })

      const r = await getCampaignDelivery('campaign-1')

      expect(r.status).toBe('in_process')
      expect(r.sentDate).toBeNull()
    })
  })

  describe('createContact', () => {
    it('creates a contact with email and attributes', async () => {
      mockAxiosInstance.post.mockResolvedValue({ data: { id: 123 } })

      const result = await createContact({ email: 'test@example.com', subscribed: false, data: { confirmToken: 'abc' } })
      expect(result.id).toBe('123')
      expect(mockAxiosInstance.post).toHaveBeenCalledWith('/contacts', {
        email: 'test@example.com',
        attributes: { confirmToken: 'abc' },
      })
    })
  })

  describe('updateContact', () => {
    it('updates a contact via PUT', async () => {
      mockAxiosInstance.put.mockResolvedValue({ data: {} })

      const result = await updateContact('contact-1', { subscribed: true })
      expect(result.subscribed).toBe(true)
      expect(mockAxiosInstance.put).toHaveBeenCalledWith(
        '/contacts/contact-1',
        expect.objectContaining({ listIds: [2], unlinkListIds: [] }),
      )
    })

    it('al re-suscribir levanta la lista de supresion, o la baja seria irreversible', async () => {
      // Volver a la lista no basta: si el contacto quedo con emailBlacklisted
      // —que es lo que hace el enlace de baja del pie de la campaña— Brevo no le
      // envia aunque figure en la lista. Sin esta linea, quien se da de baja no
      // puede volver nunca, y el sitio le responde «revisa tu correo».
      mockAxiosInstance.put.mockResolvedValue({ data: {} })

      await updateContact('contact-1', { subscribed: true })

      expect(mockAxiosInstance.put).toHaveBeenCalledWith(
        '/contacts/contact-1',
        expect.objectContaining({ emailBlacklisted: false }),
      )
    })

    it('al dar de baja NO toca la lista de supresion', async () => {
      // Solo se levanta al re-suscribir. Escribir emailBlacklisted en la baja
      // seria decidir por la persona en la direccion contraria.
      mockAxiosInstance.put.mockResolvedValue({ data: {} })

      await updateContact('contact-1', { subscribed: false })

      const payload = mockAxiosInstance.put.mock.calls.at(-1)![1] as Record<string, unknown>
      expect(payload).not.toHaveProperty('emailBlacklisted')
      expect(payload).toMatchObject({ listIds: [], unlinkListIds: [2] })
    })

    it('acepta el correo como identificador y lo encodea', async () => {
      // Es el camino de quien vuelve tras darse de baja: su contacto ya existe
      // en Brevo, asi que el alta fallo por duplicado y no hay id que usar.
      mockAxiosInstance.put.mockResolvedValue({ data: {} })

      await updateContact('vuelve+etiqueta@example.com', { subscribed: true })

      expect(mockAxiosInstance.put).toHaveBeenCalledWith(
        '/contacts/vuelve%2Betiqueta%40example.com',
        expect.objectContaining({ emailBlacklisted: false }),
      )
    })
  })

  describe('deleteContact', () => {
    it('borra por id con DELETE', async () => {
      mockAxiosInstance.delete.mockResolvedValue({ data: {} })

      await deleteContact('12345')

      expect(mockAxiosInstance.delete).toHaveBeenCalledWith('/contacts/12345')
    })

    it('acepta el correo como identificador y lo encodea, como updateContact', async () => {
      // Es el camino del borrado de cuenta de quien nunca tuvo fila de
      // suscripcion: no hay id que usar y el correo puede traer `+`.
      mockAxiosInstance.delete.mockResolvedValue({ data: {} })

      await deleteContact('titular+etiqueta@example.com')

      expect(mockAxiosInstance.delete).toHaveBeenCalledWith('/contacts/titular%2Betiqueta%40example.com')
    })
  })

  describe('verifyEmail', () => {
    it('returns valid=true when domain has MX records and is not disposable', async () => {
      mockResolveMx.mockResolvedValue([{ exchange: 'mx.example.com', priority: 10 }])

      const result = await verifyEmail('test@example.com')

      expect(result).toEqual({ valid: true, domainExists: true, isDisposable: false })
      expect(mockResolveMx).toHaveBeenCalledWith('example.com')
    })

    it('returns valid=false when MX lookup fails', async () => {
      mockResolveMx.mockRejectedValue(new Error('ENOTFOUND'))

      const result = await verifyEmail('bad@nonexistent.xyz')
      expect(result).toEqual({ valid: false, domainExists: false, isDisposable: false })
    })

    it('returns isDisposable=true for disposable domains', async () => {
      mockResolveMx.mockResolvedValue([{ exchange: 'mx.mailinator.com', priority: 10 }])

      const result = await verifyEmail('test@mailinator.com')
      expect(result.isDisposable).toBe(true)
      expect(result.valid).toBe(false)
    })
  })

  describe('sendTransactional', () => {
    it('sends a transactional email via /smtp/email', async () => {
      mockAxiosInstance.post.mockResolvedValue({ data: {} })
      await sendTransactional({ to: 'test@example.com', subject: 'Confirm', body: '<p>Confirm</p>' })
      expect(mockAxiosInstance.post).toHaveBeenCalledWith('/smtp/email', expect.objectContaining({
        to: [{ email: 'test@example.com' }],
        subject: 'Confirm',
        htmlContent: '<p>Confirm</p>',
      }))
    })
  })
})

/**
 * Las direcciones de los lectores no van en claro a los logs.
 *
 * `subscribe.ts` ya enmascaraba en sus ocho registros y este archivo en
 * NINGUNO: el 11-sep-2026 tenia siete lineas con la direccion completa, tres de
 * ellas en el camino de cada alta —«creating contact», «sending transactional
 * email» y «email verified via MX lookup»—. Esos archivos viven catorce dias en
 * almacenamiento persistente.
 *
 * El test lee el fuente porque el logger esta mockeado en toda la suite, asi
 * que ninguna asercion sobre una llamada podria ver lo que se escribe de
 * verdad.
 */
describe('los logs de Brevo no llevan correos en claro', () => {
  const FUENTE = readFileSync(path.resolve(__dirname, 'brevo.ts'), 'utf8')

  it('cada registro con un correo lo pasa por maskEmail', () => {
    const sinEnmascarar = FUENTE.split('\n')
      .map((linea, i) => ({ linea: linea.trim(), n: i + 1 }))
      .filter(({ linea }) => /log\.(info|warn|error|debug)\(/.test(linea))
      .filter(({ linea }) => /\b(email|to):/.test(linea))
      .filter(({ linea }) => !linea.includes('maskEmail'))
      .map(({ linea, n }) => `L${n}: ${linea.slice(0, 80)}`)

    expect(
      sinEnmascarar,
      `estos registros escriben la direccion completa del lector en los logs:\n${sinEnmascarar.join('\n')}`,
    ).toEqual([])
  })

  it('el modulo importa maskEmail', () => {
    expect(
      /import \{[^}]*maskEmail[^}]*\} from '\.\.\/lib\/logger\.js'/.test(FUENTE),
      'brevo.ts dejo de importar maskEmail',
    ).toBe(true)
  })
})
