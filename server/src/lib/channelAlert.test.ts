import { describe, it, expect } from 'vitest'
import { ChannelAlertError, CHANNEL_FIX, tokenRejected, withinDays, daysAgo, alertDate } from './channelAlert.js'

describe('ChannelAlertError', () => {
  it('lleva el canal, el tipo y los días que quedan, además del mensaje', () => {
    const err = new ChannelAlertError('El token vence pronto.', { channel: 'LinkedIn', kind: 'expiring', daysLeft: 5 })

    expect(err).toBeInstanceOf(Error)
    expect(err).toMatchObject({
      name: 'ChannelAlertError', message: 'El token vence pronto.', channel: 'LinkedIn', kind: 'expiring', daysLeft: 5,
    })
  })

  it('conserva el error original como causa', () => {
    const original = new Error('{"code":190}')

    expect(new ChannelAlertError('x', { channel: 'Instagram', kind: 'blocked', cause: original }).cause).toBe(original)
    expect(new ChannelAlertError('x', { channel: 'Instagram', kind: 'blocked' }).cause).toBeUndefined()
  })
})

describe('tokenRejected — el proveedor rechazó el token mientras el job hacía otra cosa', () => {
  it('dice quién lo rechazó, haciendo qué, cómo se arregla y qué respondió', () => {
    const original = new Error('Failed to fetch Instagram post metrics: {"code":190}')
    const err = tokenRejected('Instagram', 'al leer las métricas', original)

    expect(err).toMatchObject({ name: 'ChannelAlertError', channel: 'Instagram', kind: 'blocked' })
    expect(err.cause).toBe(original)
    expect(err.message).toMatch(/^Meta rechazó el token de Instagram al leer las métricas: Instagram no puede publicar/)
    expect(err.message).toContain(CHANNEL_FIX.Instagram.howTo)
    expect(err.message).toContain('Respuesta de Meta: Failed to fetch Instagram post metrics: {"code":190}')
  })

  it('no repite el nombre cuando el canal y el proveedor son el mismo', () => {
    const err = tokenRejected('LinkedIn', 'al leer las métricas', new Error('401'))

    expect(err.message).toMatch(/^LinkedIn rechazó el token al leer las métricas: LinkedIn no puede publicar/)
    expect(err.message).toContain('Reautorizar')
  })

  it('Facebook también responde por Meta y trae su propia receta', () => {
    const err = tokenRejected('Facebook', 'al leer las métricas', new Error('{"code":190}'))

    expect(err).toMatchObject({ channel: 'Facebook', kind: 'blocked' })
    expect(err.message).toMatch(/^Meta rechazó el token de Facebook/)
    expect(err.message).toContain('FACEBOOK_PAGE_ACCESS_TOKEN')
  })

  it('acepta algo que no es un Error', () => {
    expect(tokenRejected('Instagram', 'al intentar renovarlo', 'sin detalle').message).toContain('Respuesta de Meta: sin detalle')
  })
})

describe('CHANNEL_FIX — lo que hay que hacer en cada canal', () => {
  it.each(Object.entries(CHANNEL_FIX))('%s trae una acción para el asunto y una receta para el cuerpo', (_canal, fix) => {
    expect(fix.action).toMatch(/^hay que /)
    expect(fix.howTo.length).toBeGreaterThan(40)
  })

  // Sin borrar la fila, el valor muerto de la base le gana al nuevo y el canal no
  // revive; sin reiniciar, el proceso no lee la variable nueva.
  it.each([
    ['Instagram', 'INSTAGRAM_ACCESS_TOKEN', "provider = 'instagram'"],
    ['Facebook', 'FACEBOOK_PAGE_ACCESS_TOKEN', "provider = 'facebook'"],
  ] as const)('la receta de %s nombra la variable, la fila que hay que borrar y el reinicio', (canal, variable, fila) => {
    const { howTo } = CHANNEL_FIX[canal]

    for (const paso of [variable, 'borrar la fila de social_tokens', fila, 'reiniciar']) expect(howTo).toContain(paso)
  })

  it('la de LinkedIn manda al panel, que es donde se reautoriza', () => {
    expect(CHANNEL_FIX.LinkedIn.howTo).toContain('LinkedIn → Reautorizar')
  })
})

describe('withinDays', () => {
  it.each([
    [5, 'en 5 días'],
    [2, 'en 2 días'],
    [1, 'en 1 día'],
    [0, 'en menos de un día'],
    [-3, 'en menos de un día'],
  ])('%i → «%s»', (dias, texto) => {
    expect(withinDays(dias)).toBe(texto)
  })
})

// Los días de un token vienen redondeados hacia abajo: «1» es que venció en las
// últimas 24 horas, y contarlo daba «hace 1 días».
describe('daysAgo', () => {
  it.each([
    [1, 'hace menos de un día'],
    [2, 'hace 2 días'],
    [12, 'hace 12 días'],
  ])('%i → «%s»', (dias, texto) => {
    expect(daysAgo(dias)).toBe(texto)
  })
})

describe('alertDate', () => {
  it('escribe la fecha en español', () => {
    expect(alertDate(new Date('2027-01-18T15:00:00Z'))).toBe('18 de enero de 2027')
  })

  // Las 02:00 UTC del 18 son las 23:00 del 17 en Chile: quien lee el aviso tiene
  // hasta el 17, no hasta el 18.
  it('en hora de Chile, no en UTC', () => {
    expect(alertDate(new Date('2027-01-18T02:00:00Z'))).toBe('17 de enero de 2027')
  })
})
