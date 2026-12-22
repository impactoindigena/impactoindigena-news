import { config } from '../config.js'
import { createLogger } from './logger.js'
import { withRetry, isRetryableError } from './retry.js'
import { getStoredToken, saveToken, recordTokenError } from './socialToken.js'
import { META_GRAPH_VERSION } from './metaGraph.js'

const log = createLogger('instagram')

const PROVIDER = 'instagram'
const GRAPH_BASE = 'https://graph.instagram.com'
const GRAPH_VERSION = META_GRAPH_VERSION

function isConfigured(): boolean {
  return Boolean(
    config.instagram.accessToken &&
    config.instagram.userId
  )
}

/**
 * Error de autenticación de la Graph API (token expirado, revocado o inválido).
 * Se distingue del resto porque reintentar no sirve de nada: hay que renovar el
 * token. Permite cortar en seco los bucles que recorren muchos posts en vez de
 * fallar una vez por cada uno.
 */
export class InstagramAuthError extends Error {
  readonly code: number

  constructor(message: string, code: number) {
    super(message)
    this.name = 'InstagramAuthError'
    this.code = code
  }
}

/** Códigos de OAuth de Meta que significan "el token ya no sirve". */
const AUTH_ERROR_CODES = new Set([190, 102, 463, 467])

/**
 * Un post que la Graph API ya no deja leer: `code 100` con `error_subcode 33`
 * («does not exist, cannot be loaded due to missing permissions»). Desde el
 * 20-nov-2026 siete posts fallaban así en cada corrida de métricas. No es un
 * problema del token (los demás posts responden) y reintentar no cambia nada.
 *
 * Ojo: el mensaje de Meta junta dos causas, que el post fue borrado o que la
 * cuenta ya no tiene permiso para leerlo. Desde acá no se distinguen, así que el
 * nombre dice lo que se sabe («no disponible») y no lo que se supone («borrado»).
 */
export class InstagramMediaUnavailableError extends Error {
  readonly code: number
  readonly subcode: number

  constructor(message: string, code: number, subcode: number) {
    super(message)
    this.name = 'InstagramMediaUnavailableError'
    this.code = code
    this.subcode = subcode
  }
}

const MEDIA_UNAVAILABLE_CODE = 100
const MEDIA_UNAVAILABLE_SUBCODE = 33

function isMediaUnavailable(payload: unknown): boolean {
  const err = (payload as any)?.error ?? payload
  return Number(err?.code) === MEDIA_UNAVAILABLE_CODE
    && Number(err?.error_subcode) === MEDIA_UNAVAILABLE_SUBCODE
}

/**
 * La API se niega a renovar un token con menos de 24 h de vida. Llega como
 * código 190, igual que un token muerto, pero significa lo contrario: el token
 * está perfecto, solo es demasiado nuevo. Distinguirlo evita una alerta falsa
 * la primera noche después de rotar el token a mano.
 */
export class InstagramTokenTooYoungError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InstagramTokenTooYoungError'
  }
}

function isTooYoungMessage(message: string): boolean {
  return /24 hours old/i.test(message)
}

/**
 * Convierte una respuesta de error de la Graph API en una excepción.
 * Lanza `InstagramAuthError` cuando el problema es el token, para que quien
 * llama pueda distinguirlo de un fallo puntual de una imagen o de la red.
 */
function throwGraphError(context: string, payload: unknown): never {
  const err = (payload as any)?.error ?? payload
  const code = Number((err as any)?.code)
  const detail = JSON.stringify(err)

  if (AUTH_ERROR_CODES.has(code)) {
    throw new InstagramAuthError(`${context}: ${detail}`, code)
  }
  throw new Error(`${context}: ${detail}`)
}

/**
 * Token vigente: primero el renovado en DB, si no el de la variable de entorno.
 *
 * La variable de entorno es el arranque (se pone a mano una vez); a partir de la
 * primera renovación automática la DB manda. Si la DB no responde, cae de vuelta
 * a la variable de entorno en lugar de dejar el canal muerto.
 */
export async function getAccessToken(): Promise<string> {
  try {
    const stored = await getStoredToken(PROVIDER)
    if (stored?.accessToken) return stored.accessToken
  } catch (err) {
    log.warn({ err }, 'could not read stored Instagram token, using env var')
  }
  return config.instagram.accessToken
}

export interface TokenStatus {
  /** Fecha de expiración conocida, o null si nunca se ha renovado por acá. */
  expiresAt: Date | null
  /** Días que faltan para expirar. null cuando no se conoce la fecha. */
  daysLeft: number | null
  source: 'db' | 'env'
}

/** Estado del token para el job de renovación y el panel de administración. */
export async function getTokenStatus(): Promise<TokenStatus> {
  const stored = await getStoredToken(PROVIDER)
  if (!stored) return { expiresAt: null, daysLeft: null, source: 'env' }

  const daysLeft = stored.expiresAt
    ? Math.floor((stored.expiresAt.getTime() - Date.now()) / 86_400_000)
    : null

  return { expiresAt: stored.expiresAt, daysLeft, source: 'db' }
}

/**
 * Renueva el token largo por otros 60 días y lo guarda.
 *
 * La API exige un token vigente con al menos 24 h de vida: un token ya expirado
 * no se puede resucitar, hay que generar uno nuevo a mano en el Meta Developer
 * Console. Por eso el job llama a esto con holgura y no al filo del vencimiento.
 */
export async function refreshAccessToken(): Promise<TokenStatus> {
  const current = await getAccessToken()
  if (!current) {
    throw new Error('Instagram access token not configured, nothing to refresh.')
  }

  const params = new URLSearchParams({
    grant_type: 'ig_refresh_token',
    access_token: current,
  })

  const res = await fetch(`${GRAPH_BASE}/refresh_access_token?${params}`)
  const data = await res.json() as { access_token?: string; expires_in?: number; error?: unknown }

  if (!res.ok || data.error || !data.access_token) {
    const detail = JSON.stringify(data.error ?? data)
    const message = String((data.error as any)?.message ?? '')

    if (isTooYoungMessage(message)) {
      // No es un fallo: el token recién se creó. Se reintenta mañana.
      throw new InstagramTokenTooYoungError(message)
    }

    await recordTokenError(PROVIDER, detail).catch(() => {})
    throwGraphError('Failed to refresh Instagram token', data)
  }

  const lifetimeMs = typeof data.expires_in === 'number'
    ? data.expires_in * 1000
    : config.instagram.tokenRefresh.lifetimeDays * 86_400_000
  const expiresAt = new Date(Date.now() + lifetimeMs)

  await saveToken(PROVIDER, data.access_token, expiresAt)

  const daysLeft = Math.floor(lifetimeMs / 86_400_000)
  log.info({ expiresAt, daysLeft }, 'Instagram token refreshed')

  return { expiresAt, daysLeft, source: 'db' }
}

/** `GET /me`: Meta la documenta dentro de `data[0]`, y el 18-dic-2026 la entregó suelta. */
interface MeResponse {
  id?: string
  user_id?: string
  username?: string
  data?: MeResponse[]
  error?: unknown
}

/** Sin esto, `fetch` puede esperar minutos a un servidor que no contesta. */
const VERIFY_TIMEOUT_MS = 15_000

/**
 * Le pregunta a Meta si el token con que se publica sirve hoy, y devuelve de qué
 * cuenta es.
 *
 * `getTokenStatus()` no puede responder eso: solo lee la fecha registrada, y Meta
 * puede invalidar un token antes de su fecha. El 17-dic-2026 la base decía que
 * vencía el 10-feb-2027 y Meta ya lo rechazaba («The session has been
 * invalidated…», código 190).
 *
 * Va sin versión, como la renovación: es la llamada que se probó a mano con el
 * token real el 18-dic-2026, y no depende de que Meta retire una versión.
 *
 * Lanza `InstagramAuthError` solo si Meta rechaza el token. Cualquier otra falla
 * (red, 5xx, una respuesta ilegible) sale como `Error` común: quiere decir «no se
 * pudo preguntar», no «el token murió».
 */
export async function verifyAccessToken(): Promise<string> {
  // Por getAccessToken() a propósito, sin repetir acá la precedencia DB → variable
  // de entorno: si divergen, se comprueba un token distinto del que publica.
  const accessToken = await getAccessToken()
  if (!accessToken) {
    throw new Error('Instagram access token not configured, nothing to verify.')
  }

  const params = new URLSearchParams({ fields: 'user_id,username', access_token: accessToken })

  try {
    return await withRetry(
      async () => {
        const res = await fetch(`${GRAPH_BASE}/me?${params}`, {
          signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
        })
        const data = await res.json() as MeResponse

        if (!res.ok || data.error) {
          throwGraphError('Instagram token check failed', data)
        }

        const { username, user_id: userId, id } = data.data?.[0] ?? data
        const account = username ?? userId ?? id
        if (!account) {
          throw new Error(`Instagram token check returned no account: ${JSON.stringify(data).slice(0, 200)}`)
        }
        return account
      },
      {
        retries: 2,
        baseDelayMs: 3000,
        // `isRetryableError` no reconoce un corte de red de `fetch` («fetch failed»,
        // con el motivo en `err.cause`). Esta lectura no publica nada, así que se
        // puede repetir siempre, salvo que Meta ya haya dicho que el token no sirve.
        retryOn: (err) => !(err instanceof InstagramAuthError),
      },
    )
  } catch (err) {
    if (err instanceof InstagramAuthError) {
      // Sin esto la fila seguiría diciendo «sin error», como el 17-dic-2026.
      await recordTokenError(PROVIDER, err.message).catch(() => {})
    }
    throw err
  }
}

export interface CreatePostResult {
  id: string
  permalink?: string
  /** Lo que Meta dejó fuera de un post que sí publicó. Ausente: salió completo. */
  configIssue?: string
}

/**
 * Lee si Meta publicó el post incompleto (B49).
 *
 * Desde el 28-sep-2026 `media_publish` puede responder con éxito y agregar
 * `config_issue`: `CAPTION_NOT_ATTACHED` (salió sin el texto) o
 * `USER_TAGGING_FAILURE` (sin las etiquetas). Meta lo define como éxito parcial,
 * algo por conciliar y no un error, y por eso acá no se lanza: el post está en
 * vivo, y dejarlo como fallido haría que el panel ofreciera publicarlo otra vez.
 */
function readConfigIssue(postId: string, data: { config_issue?: unknown }): string | undefined {
  const { config_issue: issue } = data
  if (!issue) return undefined
  // Los valores documentados son texto; si llegara otra cosa, se conserva igual.
  const configIssue = typeof issue === 'string' ? issue : JSON.stringify(issue)
  log.warn({ postId, configIssue }, 'Instagram published the post but left part of it out')
  return configIssue
}

/**
 * Enlace de respaldo cuando la Graph API no devuelve el permalink real. Se arma
 * con el id numérico del post, y Instagram identifica sus posts con un código
 * corto distinto: este enlace probablemente no abre el post. Se conserva solo
 * porque el panel toma la presencia del permalink como señal de «publicado»
 * (`StoryEditForm`), y un post ya publicado no debe verse como pendiente.
 */
function fallbackPermalink(postId: string): string {
  return `https://www.instagram.com/p/${postId}/`
}

/** Solo enlaces https a instagram.com: el valor llega de la red y acaba en un `href`. */
function isInstagramUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:'
      && (url.hostname === 'www.instagram.com' || url.hostname === 'instagram.com')
  } catch {
    return false
  }
}

/**
 * Pide a la Graph API el permalink real de un post ya publicado (11B31).
 *
 * Nunca lanza: se llama DESPUÉS de `media_publish`, cuando el post ya está en
 * vivo. Si la lectura fallara con un error que `withRetry` reintenta (un corte de
 * red, por ejemplo), se repetiría todo el pipeline y el carrusel saldría
 * publicado dos veces. Por eso cualquier falla se traga, se anota y se devuelve el
 * enlace de respaldo.
 */
async function readPermalink(baseUrl: string, postId: string, accessToken: string): Promise<string> {
  try {
    const params = new URLSearchParams({ fields: 'permalink', access_token: accessToken })
    const res = await fetch(`${baseUrl}/${postId}?${params}`)
    const data = await res.json() as { permalink?: unknown; error?: unknown }

    if (!res.ok || data.error) {
      log.warn({ postId, error: data.error }, 'could not read the Instagram permalink, using the fallback link')
      return fallbackPermalink(postId)
    }
    if (!isInstagramUrl(data.permalink)) {
      log.warn({ postId }, 'Instagram returned no usable permalink, using the fallback link')
      return fallbackPermalink(postId)
    }
    return data.permalink
  } catch (err) {
    log.warn({ err, postId }, 'failed to read the Instagram permalink, using the fallback link')
    return fallbackPermalink(postId)
  }
}

/**
 * Publica un carrusel de imágenes en Instagram.
 * Paso 1: Crear contenedor para cada imagen
 * Paso 2: Crear contenedor del carrusel
 * Paso 3: Publicar el carrusel
 */
export async function createCarouselPost(
  imageUrls: string[],
  caption: string,
): Promise<CreatePostResult> {
  if (!isConfigured()) {
    throw new Error('Instagram credentials not configured.')
  }

  return withRetry(
    async () => {
      const { userId } = config.instagram
      const accessToken = await getAccessToken()
      const baseUrl = `${GRAPH_BASE}/${GRAPH_VERSION}`

      log.info({ captionLength: caption.length, slideCount: imageUrls.length }, 'creating Instagram carousel')

      // Paso 1: Crear contenedor para cada imagen
      const childIds: string[] = []

      for (const imageUrl of imageUrls) {
        const params = new URLSearchParams({
          image_url: imageUrl,
          is_carousel_item: 'true',
          media_type: 'IMAGE',
          access_token: accessToken,
        })
        const res = await fetch(`${baseUrl}/${userId}/media?${params}`, {
          method: 'POST',
        })

        const data = await res.json() as any

        if (!res.ok || data.error) {
          throwGraphError('Failed to create carousel item', data)
        }

        childIds.push(data.id)
        log.info({ containerId: data.id }, 'carousel item created')

        // Esperar 3 segundos entre cada imagen
        await new Promise((resolve) => setTimeout(resolve, 3000))
      }

      // Paso 2: Crear contenedor del carrusel
      const carouselParams = new URLSearchParams({
        media_type: 'CAROUSEL',
        children: childIds.join(','),
        caption,
        access_token: accessToken,
      })

      const carouselRes = await fetch(`${baseUrl}/${userId}/media?${carouselParams}`, {
        method: 'POST',
      })

      const carouselData = await carouselRes.json() as any

      if (!carouselRes.ok || carouselData.error) {
        throwGraphError('Failed to create carousel container', carouselData)
      }

      const carouselId = carouselData.id
      log.info({ carouselId }, 'carousel container created')

      // Esperar 3 segundos antes de publicar
      await new Promise((resolve) => setTimeout(resolve, 3000))

      // Paso 3: Publicar el carrusel
      const publishParams = new URLSearchParams({
        creation_id: carouselId,
        access_token: accessToken,
      })

      const publishRes = await fetch(`${baseUrl}/${userId}/media_publish?${publishParams}`, {
        method: 'POST',
      })

      const publishData = await publishRes.json() as any

      if (!publishRes.ok || publishData.error) {
        throwGraphError('Failed to publish carousel', publishData)
      }

      const postId = publishData.id
      log.info({ postId }, 'Instagram carousel published')
      const configIssue = readConfigIssue(postId, publishData)

      return { id: postId, permalink: await readPermalink(baseUrl, postId, accessToken), configIssue }
    },
    { retries: 2, baseDelayMs: 3000 },
  )
}

export interface PostMetrics {
  likeCount: number
  commentCount: number
}

/**
 * Fetch engagement metrics for a published Instagram post.
 * Uses the basic media fields — no special insights permission required.
 */
export async function getPostMetrics(instagramPostId: string): Promise<PostMetrics> {
  if (!isConfigured()) {
    throw new Error('Instagram credentials not configured.')
  }

  return withRetry(
    async () => {
      const accessToken = await getAccessToken()
      const params = new URLSearchParams({
        fields: 'like_count,comments_count',
        access_token: accessToken,
      })
      const res = await fetch(
        `${GRAPH_BASE}/${GRAPH_VERSION}/${instagramPostId}?${params}`,
      )
      const data = await res.json() as any

      if (!res.ok || data.error) {
        // 11B30: un post que ya no se puede leer no se reintenta ni se confunde
        // con un fallo de red. Se pregunta antes que `throwGraphError` para no
        // tocar la clasificación del resto de las llamadas (publicar, crear
        // contenedores), donde este mismo código significaría otra cosa.
        if (isMediaUnavailable(data)) {
          const detail = (data.error ?? data) as { code?: unknown; error_subcode?: unknown }
          throw new InstagramMediaUnavailableError(
            `Instagram metrics error: ${JSON.stringify(detail)}`,
            Number(detail.code),
            Number(detail.error_subcode),
          )
        }
        throwGraphError('Instagram metrics error', data)
      }

      return {
        likeCount: data.like_count ?? 0,
        commentCount: data.comments_count ?? 0,
      }
    },
    {
      retries: 2,
      baseDelayMs: 2000,
      // Explícito, no por casualidad: hoy el mensaje de Meta no contiene ninguna
      // de las palabras que `isRetryableError` busca, pero eso no está garantizado.
      retryOn: (err) => !(err instanceof InstagramMediaUnavailableError) && isRetryableError(err),
    },
  )
}

/**
 * Publica una imagen sencilla en Instagram (sin carrusel).
 * No requiere R2 — la imagen debe ser una URL pública permanente.
 */
export async function createSingleImagePost(
  imageUrl: string,
  caption: string,
): Promise<CreatePostResult> {
  if (!isConfigured()) {
    throw new Error('Instagram credentials not configured.')
  }

  return withRetry(
    async () => {
      const { userId } = config.instagram
      const accessToken = await getAccessToken()
      const baseUrl = `${GRAPH_BASE}/${GRAPH_VERSION}`

      log.info({ captionLength: caption.length, imageUrl }, 'creating Instagram single-image post')

      // Paso 1: Crear contenedor de la imagen
      const params = new URLSearchParams({
        image_url: imageUrl,
        caption,
        access_token: accessToken,
      })
      const res = await fetch(`${baseUrl}/${userId}/media?${params}`, { method: 'POST' })
      const data = await res.json() as { id?: string; error?: unknown }

      if (!res.ok || data.error) {
        throwGraphError('Failed to create media container', data)
      }

      const containerId = data.id!
      log.info({ containerId }, 'media container created')

      // Esperar 3 segundos antes de publicar
      await new Promise((resolve) => setTimeout(resolve, 3000))

      // Paso 2: Publicar
      const publishParams = new URLSearchParams({
        creation_id: containerId,
        access_token: accessToken,
      })
      const publishRes = await fetch(`${baseUrl}/${userId}/media_publish?${publishParams}`, { method: 'POST' })
      const publishData = await publishRes.json() as { id?: string; config_issue?: unknown; error?: unknown }

      if (!publishRes.ok || publishData.error) {
        throwGraphError('Failed to publish post', publishData)
      }

      const postId = publishData.id!
      log.info({ postId }, 'Instagram single-image post published')
      const configIssue = readConfigIssue(postId, publishData)

      return { id: postId, permalink: await readPermalink(baseUrl, postId, accessToken), configIssue }
    },
    { retries: 2, baseDelayMs: 3000 },
  )
}

export { isConfigured as isInstagramConfigured }
