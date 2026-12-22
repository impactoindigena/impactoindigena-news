import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { META_GRAPH_VERSION } from './metaGraph.js'

const mockToken = vi.hoisted(() => ({
  getStoredToken: vi.fn(),
  saveToken: vi.fn(),
  recordTokenError: vi.fn(),
}))

vi.mock('./socialToken.js', () => mockToken)
vi.mock('./logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))
vi.mock('../config.js', () => ({
  config: {
    instagram: {
      accessToken: 'env-token',
      userId: '1784',
      tokenRefresh: { thresholdDays: 15, lifetimeDays: 60 },
    },
  },
}))

const {
  getPostMetrics,
  getAccessToken,
  refreshAccessToken,
  verifyAccessToken,
  getTokenStatus,
  createCarouselPost,
  createSingleImagePost,
  InstagramAuthError,
  InstagramMediaUnavailableError,
} = await import('./instagram.js')

// Respuesta real de la Graph API capturada de los logs de producción del
// 29-jul-2026, cuando el token llevaba 11 días vencido.
const EXPIRED_TOKEN_RESPONSE = {
  error: {
    message: 'Error validating access token: Session has expired on Saturday, 18-Jul-26 21:55:53 PDT.',
    type: 'OAuthException',
    code: 190,
    error_subcode: 0,
    fbtrace_id: 'A62b1zV0bpwr7rduEyJAiQ4',
  },
}

function mockFetchOnce(payload: unknown, ok = true) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok,
    json: async () => payload,
  }))
}

beforeEach(() => {
  // Son async en producción; el mock también debe devolver promesa porque el
  // código encadena .catch() sobre ellas.
  mockToken.saveToken.mockResolvedValue(undefined)
  mockToken.recordTokenError.mockResolvedValue(undefined)
})

describe('token resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('prefers the refreshed token in the database over the env var', async () => {
    mockToken.getStoredToken.mockResolvedValue({
      accessToken: 'db-token',
      expiresAt: new Date(),
      refreshedAt: new Date(),
    })

    expect(await getAccessToken()).toBe('db-token')
  })

  it('falls back to the env var when nothing is stored yet', async () => {
    mockToken.getStoredToken.mockResolvedValue(null)

    expect(await getAccessToken()).toBe('env-token')
  })

  // Un fallo de la base de datos no debe dejar el canal muerto: la variable de
  // entorno sigue siendo un token válido mientras no se haya renovado.
  it('falls back to the env var when the database read fails', async () => {
    mockToken.getStoredToken.mockRejectedValue(new Error('connection refused'))

    expect(await getAccessToken()).toBe('env-token')
  })

  it('reports days left from the stored expiry', async () => {
    // Medio día de holgura: con 20 días exactos, los milisegundos que pasan
    // hasta el cálculo tiran el floor a 19 y el test se vuelve intermitente.
    mockToken.getStoredToken.mockResolvedValue({
      accessToken: 'db-token',
      expiresAt: new Date(Date.now() + 20.5 * 86_400_000),
      refreshedAt: new Date(),
    })

    const status = await getTokenStatus()
    expect(status.daysLeft).toBe(20)
    expect(status.source).toBe('db')
  })
})

describe('Graph API error classification', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockToken.getStoredToken.mockResolvedValue(null)
  })

  // El corazón de la regresión: antes todo error salía como Error genérico, así
  // que nada podía distinguir "token muerto" de "esta imagen falló" y los bucles
  // seguían machacando la API post por post.
  it('surfaces an expired token as InstagramAuthError', async () => {
    mockFetchOnce(EXPIRED_TOKEN_RESPONSE, false)

    await expect(getPostMetrics('17900000000000000')).rejects.toThrow(InstagramAuthError)
  })

  it('keeps the Meta error code on the exception', async () => {
    mockFetchOnce(EXPIRED_TOKEN_RESPONSE, false)

    await expect(getPostMetrics('17900000000000000')).rejects.toMatchObject({ code: 190 })
  })

  it('leaves non-auth failures as ordinary errors', async () => {
    mockFetchOnce({ error: { message: 'Media ID is not available', code: 100 } }, false)

    const err = await getPostMetrics('17900000000000000').catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(InstagramAuthError)
  })
})

// 11B30. Siete posts fallaban en cada corrida de métricas desde el 20-nov-2026
// con `IGApiException`, code 100, subcode 33 («does not exist, cannot be loaded
// due to missing permissions»). Forma tomada del diagnóstico A11 (23-nov): la
// respuesta completa no se capturó. El mensaje solo dice que el objeto no existe
// O que no hay permiso para leerlo: no distingue «borrado» de «sin acceso».
const MEDIA_NO_LEGIBLE_RESPONSE = {
  error: {
    message: 'does not exist, cannot be loaded due to missing permissions',
    type: 'IGApiException',
    code: 100,
    error_subcode: 33,
  },
}

describe('un post que la Graph API no deja leer (code 100 / subcode 33)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockToken.getStoredToken.mockResolvedValue(null)
  })

  it('sale como InstagramMediaUnavailableError, con code y subcode de Meta', async () => {
    mockFetchOnce(MEDIA_NO_LEGIBLE_RESPONSE, false)

    const err = await getPostMetrics('17900000000000001').catch((e) => e)

    expect(err).toBeInstanceOf(InstagramMediaUnavailableError)
    expect(err).toMatchObject({ code: 100, subcode: 33 })
  })

  it('no es un error de token: no corta el ciclo de los demás posts', async () => {
    mockFetchOnce(MEDIA_NO_LEGIBLE_RESPONSE, false)

    const err = await getPostMetrics('17900000000000001').catch((e) => e)

    expect(err).not.toBeInstanceOf(InstagramAuthError)
  })

  // Medido el 13-dic-2026 sobre el código anterior: ya hacía 1 sola llamada. El
  // plan decía 3, pero `withRetry` no reintenta este error. Esta prueba lo fija
  // para que un cambio futuro al texto del mensaje no lo vuelva reintentable.
  it('se pide una sola vez, sin reintentos', async () => {
    mockFetchOnce(MEDIA_NO_LEGIBLE_RESPONSE, false)

    await getPostMetrics('17900000000000001').catch(() => {})

    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
  })

  it('un code 100 sin subcode 33 sigue siendo un error ordinario', async () => {
    mockFetchOnce({ error: { message: 'Invalid parameter', code: 100, error_subcode: 2207001 } }, false)

    const err = await getPostMetrics('17900000000000001').catch((e) => e)

    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(InstagramMediaUnavailableError)
  })

  it('un token muerto sigue siendo InstagramAuthError y no «post no legible»', async () => {
    mockFetchOnce(EXPIRED_TOKEN_RESPONSE, false)

    const err = await getPostMetrics('17900000000000001').catch((e) => e)

    expect(err).toBeInstanceOf(InstagramAuthError)
    expect(err).not.toBeInstanceOf(InstagramMediaUnavailableError)
  })
})

// 11B31. El permalink se armaba con el id numérico del post
// (`instagram.com/p/<id>/`), pero Instagram usa un código corto. El panel toma el
// permalink como prueba de «publicado» (StoryEditForm), así que si la Graph API no
// lo devuelve hay que conservar un enlace de respaldo y NO dejar el campo vacío.
describe('permalink real de un post recién publicado', () => {
  const POST_ID = '17895695668004550'
  const REAL_PERMALINK = 'https://www.instagram.com/p/DEhjQrAx0Zk/'
  const RESPALDO = `https://www.instagram.com/p/${POST_ID}/`

  // Simula la Graph API de punta a punta. `permalink` decide qué pasa al pedir
  // `fields=permalink` y `publicacion` es lo que contesta `media_publish`; todo lo
  // demás responde como una publicación exitosa.
  function stubGraph(permalink: () => Promise<unknown>, publicacion: Record<string, unknown> = { id: POST_ID }) {
    const llamadas: string[] = []
    const fetchMock = vi.fn(async (input: unknown, init?: { method?: string }) => {
      const url = String(input)
      llamadas.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.includes('fields=permalink')) return permalink()
      if (url.includes('/media_publish')) return { ok: true, json: async () => publicacion }
      return { ok: true, json: async () => ({ id: 'contenedor-1' }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    return { llamadas }
  }

  const publicaciones = (llamadas: string[]) => llamadas.filter((l) => l.includes('/media_publish')).length

  async function publicarCarrusel() {
    vi.useFakeTimers()
    const promesa = createCarouselPost(['https://r2.test/a.jpg', 'https://r2.test/b.jpg'], 'pie')
    // La promesa puede rechazar mientras corren los temporizadores: se recoge
    // después, no se deja suelta.
    const resultado = promesa.then((r) => ({ r }), (e) => ({ e }))
    await vi.runAllTimersAsync()
    return resultado
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockToken.getStoredToken.mockResolvedValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('guarda el permalink que devuelve la Graph API, no uno armado con el id', async () => {
    stubGraph(async () => ({ ok: true, json: async () => ({ permalink: REAL_PERMALINK, id: POST_ID }) }))

    const { r } = (await publicarCarrusel()) as { r: { id: string; permalink?: string } }

    expect(r).toEqual({ id: POST_ID, permalink: REAL_PERMALINK })
  })

  it('lo pide con fields=permalink al id del post ya publicado', async () => {
    const { llamadas } = stubGraph(async () => ({ ok: true, json: async () => ({ permalink: REAL_PERMALINK }) }))

    await publicarCarrusel()

    const lectura = llamadas.find((l) => l.includes('fields=permalink'))
    expect(lectura?.startsWith(`GET https://graph.instagram.com/${META_GRAPH_VERSION}/${POST_ID}?`)).toBe(true)
    expect(lectura).toContain('access_token=env-token')
  })

  it('si la Graph API no lo devuelve, conserva el enlace de respaldo y no publica de nuevo', async () => {
    const { llamadas } = stubGraph(async () => ({
      ok: false,
      json: async () => ({ error: { message: 'Unsupported get request', code: 100 } }),
    }))

    const { r } = (await publicarCarrusel()) as { r: { id: string; permalink?: string } }

    expect(r).toEqual({ id: POST_ID, permalink: RESPALDO })
    expect(publicaciones(llamadas)).toBe(1)
  })

  // `ECONNRESET` es justo un error que `withRetry` reintenta. Si la lectura del
  // permalink lo dejara escapar, se rehacería TODO el pipeline y el carrusel
  // saldría publicado dos veces. El post ya está en vivo: este paso es opcional.
  it('si la lectura se cae por red, no se republica el carrusel', async () => {
    const { llamadas } = stubGraph(async () => { throw new Error('read ECONNRESET') })

    const { r } = (await publicarCarrusel()) as { r: { id: string; permalink?: string } }

    expect(r).toEqual({ id: POST_ID, permalink: RESPALDO })
    expect(publicaciones(llamadas)).toBe(1)
  })

  it('descarta un permalink que no sea de instagram.com', async () => {
    for (const ajeno of ['https://evil.example/p/x/', 'javascript:alert(1)', 'http://www.instagram.com/p/x/', '']) {
      vi.clearAllMocks()
      stubGraph(async () => ({ ok: true, json: async () => ({ permalink: ajeno }) }))

      const { r } = (await publicarCarrusel()) as { r: { id: string; permalink?: string } }

      expect(r.permalink, `permalink ajeno: «${ajeno}»`).toBe(RESPALDO)
      vi.useRealTimers()
    }
  })

  it('la imagen sencilla también lee el permalink real', async () => {
    stubGraph(async () => ({ ok: true, json: async () => ({ permalink: REAL_PERMALINK }) }))
    vi.useFakeTimers()

    const promesa = createSingleImagePost('https://r2.test/a.jpg', 'pie')
    await vi.runAllTimersAsync()

    expect(await promesa).toEqual({ id: POST_ID, permalink: REAL_PERMALINK })
  })

  // B49. Desde el 28-sep-2026 `media_publish` puede contestar con éxito y decir en
  // `config_issue` que dejó algo fuera. El código leía solo el `id`, así que un
  // carrusel sin su texto quedaba como publicado sin que nadie lo supiera.
  describe('si Meta lo publicó incompleto (config_issue)', () => {
    const permalinkReal = async () => ({ ok: true, json: async () => ({ permalink: REAL_PERMALINK }) })

    // No lanza: el post está en vivo. Un error lo dejaría como fallido, el panel
    // ofrecería publicarlo de nuevo y saldría dos veces.
    it('el carrusel queda publicado, con su id y su enlace, y dice qué faltó', async () => {
      const { llamadas } = stubGraph(permalinkReal, { id: POST_ID, config_issue: 'CAPTION_NOT_ATTACHED' })

      expect(await publicarCarrusel()).toEqual({
        r: { id: POST_ID, permalink: REAL_PERMALINK, configIssue: 'CAPTION_NOT_ATTACHED' },
      })
      expect(publicaciones(llamadas)).toBe(1)
    })

    it('la imagen sencilla también lo dice', async () => {
      const { llamadas } = stubGraph(permalinkReal, { id: POST_ID, config_issue: 'USER_TAGGING_FAILURE' })
      vi.useFakeTimers()

      const promesa = createSingleImagePost('https://r2.test/a.jpg', 'pie')
      await vi.runAllTimersAsync()

      expect(await promesa).toEqual({ id: POST_ID, permalink: REAL_PERMALINK, configIssue: 'USER_TAGGING_FAILURE' })
      expect(publicaciones(llamadas)).toBe(1)
    })

    // Meta omite el campo cuando no hay nada que informar.
    it.each([
      ['sin el campo', { id: POST_ID }],
      ['con el campo en null', { id: POST_ID, config_issue: null }],
      ['con el campo vacío', { id: POST_ID, config_issue: '' }],
    ])('salió completo: %s', async (_caso, publicacion) => {
      stubGraph(permalinkReal, publicacion)

      const { r } = (await publicarCarrusel()) as { r: { configIssue?: string } }

      expect(r.configIssue).toBeUndefined()
    })

    it('un valor que no sea texto se conserva en vez de perderse', async () => {
      stubGraph(permalinkReal, { id: POST_ID, config_issue: ['CAPTION_NOT_ATTACHED', 'USER_TAGGING_FAILURE'] })

      const { r } = (await publicarCarrusel()) as { r: { configIssue?: string } }

      expect(r.configIssue).toBe('["CAPTION_NOT_ATTACHED","USER_TAGGING_FAILURE"]')
    })
  })
})

describe('refreshAccessToken', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockToken.getStoredToken.mockResolvedValue(null)
  })

  it('stores the new token with the expiry the API reports', async () => {
    mockFetchOnce({ access_token: 'fresh-token', expires_in: 5_183_944 })

    const status = await refreshAccessToken()

    expect(mockToken.saveToken).toHaveBeenCalledWith('instagram', 'fresh-token', expect.any(Date))
    expect(status.daysLeft).toBe(59) // 5183944s ≈ 59.99 días
  })

  it('records why a refresh failed instead of silently dropping it', async () => {
    mockFetchOnce(EXPIRED_TOKEN_RESPONSE, false)

    await expect(refreshAccessToken()).rejects.toThrow(InstagramAuthError)
    expect(mockToken.recordTokenError).toHaveBeenCalledWith('instagram', expect.stringContaining('OAuthException'))
    expect(mockToken.saveToken).not.toHaveBeenCalled()
  })
})

// B2. La fecha registrada dice cuándo vence el token, no si todavía sirve: el
// 17-dic-2026 Meta ya lo había invalidado y por fecha le quedaban 55 días. La
// corrida entera, con la respuesta real, está en `jobs/instagramTokenInvalidado.test.ts`.
describe('verifyAccessToken: preguntarle a Meta si el token sirve hoy', () => {
  // La forma en que respondió al token real el 18-dic-2026, con los números cortados.
  const CUENTA = { user_id: '1784', username: 'impactoindigena.news', id: '2626' }
  const responde = (payload: unknown, ok = true) => ({ ok, json: async () => payload })
  const corteDeRed = () => new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })

  // Los reintentos esperan segundos: se recoge el resultado con reloj simulado.
  async function verificar(fetchMock: ReturnType<typeof vi.fn>) {
    vi.stubGlobal('fetch', fetchMock)
    vi.useFakeTimers()
    const resultado = verifyAccessToken().then((cuenta) => ({ cuenta, err: undefined }), (err) => ({ cuenta: undefined, err }))
    await vi.runAllTimersAsync()
    return resultado
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockToken.getStoredToken.mockResolvedValue({ accessToken: 'db-token', expiresAt: new Date(), refreshedAt: new Date() })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('pregunta por el token que publica, el de la base, y dice de qué cuenta es', async () => {
    const fetchMock = vi.fn().mockResolvedValue(responde(CUENTA))

    expect((await verificar(fetchMock)).cuenta).toBe('impactoindigena.news')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.origin + url.pathname).toBe('https://graph.instagram.com/me')
    expect(url.searchParams.get('access_token')).toBe('db-token')
    expect(fetchMock.mock.calls[0][1].method).toBeUndefined() // solo lee
  })

  it('entiende también la forma que muestra la documentación de Meta', async () => {
    const { cuenta } = await verificar(vi.fn().mockResolvedValue(responde({ data: [CUENTA] })))

    expect(cuenta).toBe('impactoindigena.news')
  })

  it('si Meta lo rechaza, no insiste y deja el motivo en la base', async () => {
    const fetchMock = vi.fn().mockResolvedValue(responde(EXPIRED_TOKEN_RESPONSE, false))

    const { err } = await verificar(fetchMock)

    expect(err).toBeInstanceOf(InstagramAuthError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mockToken.recordTokenError).toHaveBeenCalledWith('instagram', expect.stringContaining('OAuthException'))
  })

  it('que no se pueda anotar el motivo no tapa el rechazo', async () => {
    mockToken.recordTokenError.mockRejectedValue(new Error('connection refused'))

    const { err } = await verificar(vi.fn().mockResolvedValue(responde(EXPIRED_TOKEN_RESPONSE, false)))

    expect(err).toBeInstanceOf(InstagramAuthError)
  })

  // `isRetryableError` no reconoce este error, así que sin la regla propia un corte
  // de un segundo a las 02:30 mandaría un correo.
  it('un corte de red pasajero se reintenta y no alarma a nadie', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(corteDeRed())
      .mockRejectedValueOnce(corteDeRed())
      .mockResolvedValue(responde(CUENTA))

    expect((await verificar(fetchMock)).cuenta).toBe('impactoindigena.news')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['la red sigue caída', () => Promise.reject(corteDeRed())],
    ['responde una página de error y no JSON', async () => ({ ok: false, json: async () => { throw new SyntaxError('Unexpected token <') } })],
    ['responde un error que no es del token', async () => responde({ error: { message: 'Application request limit reached', code: 4 } }, false)],
    ['responde sin decir de qué cuenta es', async () => responde({ data: [] })],
  ])('si %s, falla sin acusar al token', async (_caso, respuesta) => {
    const fetchMock = vi.fn().mockImplementation(respuesta)

    const { err } = await verificar(fetchMock)

    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(InstagramAuthError)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(mockToken.recordTokenError).not.toHaveBeenCalled()
  })
})

describe('la versión de la Graph API que pide Instagram', () => {
  const CON_VERSION = `https://graph.instagram.com/${META_GRAPH_VERSION}/`
  const POST_ID = '17895695668004550'

  // Graba cada URL pedida y responde como si Meta aceptara todo.
  function grabarLlamadas() {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('fields=permalink')) {
        return { ok: true, json: async () => ({ permalink: 'https://www.instagram.com/p/DEhjQrAx0Zk/' }) }
      }
      if (url.includes('fields=like_count')) {
        return { ok: true, json: async () => ({ like_count: 3, comments_count: 1 }) }
      }
      if (url.includes('/refresh_access_token')) {
        return { ok: true, json: async () => ({ access_token: 'fresh-token', expires_in: 5_183_944 }) }
      }
      return { ok: true, json: async () => ({ id: POST_ID }) }
    }))
    return urls
  }

  // Publicar espera entre pasos: se adelantan los temporizadores y la promesa
  // se recoge después, para no dejarla suelta si rechaza.
  async function publicar<T>(accion: () => Promise<T>): Promise<T> {
    vi.useFakeTimers()
    const resultado = accion().then((r) => ({ r }), (e: unknown) => ({ e }))
    await vi.runAllTimersAsync()
    const fin = await resultado
    if ('e' in fin) throw fin.e
    return fin.r
  }

  const sinVersion = (urls: string[]) => urls.filter((u) => !u.startsWith(CON_VERSION))

  beforeEach(() => {
    vi.clearAllMocks()
    mockToken.getStoredToken.mockResolvedValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('el carrusel entero va a la versión fijada: láminas, contenedor, publicación y permalink', async () => {
    const urls = grabarLlamadas()

    await publicar(() => createCarouselPost(['https://r2.test/a.jpg', 'https://r2.test/b.jpg'], 'pie'))

    expect(urls.filter((u) => u.includes('/1784/media?'))).toHaveLength(3) // dos láminas y el contenedor
    expect(urls.filter((u) => u.includes('/1784/media_publish?'))).toHaveLength(1)
    expect(urls.filter((u) => u.includes(`/${POST_ID}?fields=permalink`))).toHaveLength(1)
    expect(sinVersion(urls)).toEqual([])
  })

  it('la imagen sencilla también: contenedor, publicación y permalink', async () => {
    const urls = grabarLlamadas()

    await publicar(() => createSingleImagePost('https://r2.test/a.jpg', 'pie'))

    expect(urls.filter((u) => u.includes('/1784/media?'))).toHaveLength(1)
    expect(urls.filter((u) => u.includes('/1784/media_publish?'))).toHaveLength(1)
    expect(urls.filter((u) => u.includes(`/${POST_ID}?fields=permalink`))).toHaveLength(1)
    expect(sinVersion(urls)).toEqual([])
  })

  it('las métricas de un post se leen en la misma versión, con los dos campos de siempre', async () => {
    const urls = grabarLlamadas()

    expect(await getPostMetrics(POST_ID)).toEqual({ likeCount: 3, commentCount: 1 })

    expect(urls).toHaveLength(1)
    expect(urls[0].startsWith(`${CON_VERSION}${POST_ID}?`)).toBe(true)
    expect(new URL(urls[0]).searchParams.get('fields')).toBe('like_count,comments_count')
  })

  it('renovar el token va sin versión: subirla no lo toca', async () => {
    const urls = grabarLlamadas()

    await refreshAccessToken()

    expect(urls).toHaveLength(1)
    const url = new URL(urls[0])
    expect(url.origin + url.pathname).toBe('https://graph.instagram.com/refresh_access_token')
  })
})
