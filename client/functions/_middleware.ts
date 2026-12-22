/**
 * Reenvío de Cloudflare Pages a la API de Voces Indígenas.
 *
 * Reemplaza lo que en Azure hacía Static Web Apps con su backend enlazado y las
 * reescrituras de `staticwebapp.config.json`:
 *
 *   /api/*             → ORIGIN/api/*                       (misma ruta y consulta)
 *   /stories/<slug>    → ORIGIN/api/og/story-html?slug=<slug> (vista previa en redes)
 *   /sitemap.xml       → ORIGIN/api/sitemap.xml
 *   /sitemap-news.xml  → ORIGIN/api/sitemap-news.xml
 *   /feed              → ORIGIN/api/feed
 *   /podcast/feed.xml  → ORIGIN/api/podcast/feed.xml
 *   /.well-known/*, /llms.txt → 404 si solo existe el respaldo del SPA
 *
 * Solo corre en esas rutas: `public/_routes.json` deja todo lo demás como
 * estático, así el sitio no gasta invocaciones de Functions en cada archivo.
 *
 * LA IP DEL LECTOR. La API cuenta la IP desde la derecha de X-Forwarded-For
 * (`CLIENT_IP_FROM_RIGHT`, server/src/lib/clientIp.ts). Aquí se REEMPLAZA
 * X-Forwarded-For por `CF-Connecting-IP` (la IP que Cloudflare vio, que el
 * lector no puede falsificar). El número de entradas depende de lo que haya
 * entre esta función y la API, y cambió dos veces: con el App Service de Azure
 * eran TRES (`lector, worker, salida`, `CLIENT_IP_FROM_RIGHT=3`; con el 2 de
 * antes, todos los lectores compartieron un cupo del 23 al 24-nov-2026). Desde
 * la mudanza a AWS (26-nov-2026), por el túnel de Cloudflare llegan DOS y el
 * servidor tiene `CLIENT_IP_FROM_RIGHT=2`. Cada vez que cambie el camino, leer
 * la forma en el log `client-ip` antes de dar el corte por bueno.
 *
 * EL CANDADO. Con el secreto `ORIGIN_SECRET` configurado, cada petición lleva
 * `X-Origin-Secret`, y la API responde 403 a lo que llega sin él.
 */

interface Env {
  /** Origen al que se reenvía: la API en AWS (`origen-api.impactoindigena.news`). */
  ORIGIN: string
  /** Secreto compartido con la API. */
  ORIGIN_SECRET?: string
}

interface Ctx {
  request: Request
  env: Env
  next: () => Promise<Response>
}

/** Las mismas cabeceras de seguridad que `_headers`, que no alcanza a las Functions. */
const CABECERAS_SEGURIDAD: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://pub-9cecf62dfd8c4e5e9b7b30b54cc1acba.r2.dev; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; upgrade-insecure-requests",
  'X-XSS-Protection': '0',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Cross-Origin-Opener-Policy': 'same-origin',
  // Lo que el sitio no usa, apagado. Compartir (`navigator.share`) y copiar al
  // portapapeles SÍ se usan: no agregarlos a esta lista.
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
}

/** Cabeceras del lector que no se pasan a la API: las rehace el reenvío o son de Cloudflare. */
const NO_REENVIAR = new Set([
  'host',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'x-origin-secret',
  'x-ms-original-url',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cf-worker',
  'cdn-loop',
])

const RUTAS_FIJAS: Record<string, string> = {
  '/sitemap.xml': '/api/sitemap.xml',
  '/sitemap-news.xml': '/api/sitemap-news.xml',
  '/feed': '/api/feed',
  '/podcast/feed.xml': '/api/podcast/feed.xml',
}

/** Ruta de destino en la API, o null si la petición no es de las que se reenvían. */
export function rutaDestino(url: URL): string | null {
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return url.pathname + url.search
  const fija = RUTAS_FIJAS[url.pathname]
  if (fija) return fija + url.search
  const historia = url.pathname.match(/^\/stories\/([^/]+)\/?$/)
  if (historia) return `/api/og/story-html?slug=${encodeURIComponent(decodeURIComponent(historia[1]))}`
  return null
}

/**
 * Rutas que sondean los agentes y Lighthouse (`/.well-known/*`, `/llms.txt`) y
 * que el sitio no publica. Pages no tiene la lista `navigationFallback.exclude`
 * de Static Web Apps: sin esto respondía la portada con 200, y Lighthouse leía
 * ese HTML como un manifiesto y un llms.txt rotos (PageSpeed 27-nov-2026,
 * navegación agéntica 1/4). Con 404 las dos auditorías quedan «no aplica».
 * `public/_routes.json` las incluye para que pasen por aquí.
 */
export function esSondaSinArchivo(pathname: string): boolean {
  return pathname.startsWith('/.well-known/') || pathname === '/llms.txt'
}

export async function onRequest({ request, env, next }: Ctx): Promise<Response> {
  const url = new URL(request.url)
  const destino = rutaDestino(url)
  if (!destino) {
    const estatico = await next()
    // Si algún día se publica un archivo real en esas rutas, pasa tal cual: solo
    // se corta el respaldo del SPA, que es HTML.
    if (esSondaSinArchivo(url.pathname) && (estatico.headers.get('content-type') || '').includes('text/html')) {
      return new Response('Not found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', ...CABECERAS_SEGURIDAD },
      })
    }
    return estatico
  }

  const cabeceras = new Headers()
  for (const [nombre, valor] of request.headers) {
    if (!NO_REENVIAR.has(nombre.toLowerCase())) cabeceras.set(nombre, valor)
  }
  const ipLector = request.headers.get('cf-connecting-ip')
  if (ipLector) cabeceras.set('X-Forwarded-For', ipLector)
  cabeceras.set('X-Forwarded-Proto', 'https')
  cabeceras.set('X-Forwarded-Host', url.host)
  // La API lee la URL original de la historia de aquí (routes/og.ts); el slug
  // también va en ?slug=, que es lo que lee si esta cabecera no llega.
  if (url.pathname.startsWith('/stories/')) cabeceras.set('x-ms-original-url', url.href)
  if (env.ORIGIN_SECRET) cabeceras.set('X-Origin-Secret', env.ORIGIN_SECRET)

  const tieneCuerpo = request.method !== 'GET' && request.method !== 'HEAD'
  const respuesta = await fetch(env.ORIGIN.replace(/\/+$/, '') + destino, {
    method: request.method,
    headers: cabeceras,
    body: tieneCuerpo ? request.body : undefined,
    redirect: 'manual',
  })

  const salida = new Response(respuesta.body, respuesta)
  for (const [nombre, valor] of Object.entries(CABECERAS_SEGURIDAD)) {
    if (!salida.headers.has(nombre)) salida.headers.set(nombre, valor)
  }
  return salida
}
