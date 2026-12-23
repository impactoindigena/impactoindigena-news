import type { QueryClient } from '@tanstack/react-query'

/**
 * La portada prerenderizada se queda en pantalla hasta que React tiene datos.
 *
 * EL DEFECTO QUE ESTO CORRIGE, medido en la traza de Lighthouse el 6-oct-2026:
 * el HTML de la portada ya trae el hero, y el navegador pide su imagen desde
 * el primer byte (preload scanner). Pero `createRoot().render()` corre en
 * cuanto llega el bundle, DESCARTA ese DOM y pinta el esqueleto; la imagen
 * del hero terminaba de bajar justo cuando React la borraba, asi que nunca
 * llegaba a pintarse. El hero volvia a aparecer solo cuando llegaba
 * `homepage.json` y React lo volvia a montar: ese segundo pintado era el LCP.
 * Por eso el LCP movil dependia de JS + datos + render (6-8 s simulados) y no
 * de la imagen (que estaba lista a los ~1,5 s). En la traza: un solo candidato
 * de imagen, a 1.757 ms, con la descarga terminada a 1.540.
 *
 * LA CORRECCION: en la portada prerenderizada, antes de montar React se espera
 * el snapshot (que ya viene precargado y que `public/preload-hero.js` dejo
 * pidiendo en `window.__snapshotPortada`) y se siembra en la cache de React
 * Query. El primer render de React ya trae el hero con la imagen en cache: no
 * hay esqueleto intermedio y el pintado prerenderizado sobrevive como LCP.
 *
 * Tiene tope: si el snapshot tarda mas de `topeMs`, React se monta igual y el
 * hook pide los datos como siempre. Fuera de la portada, o sin HTML
 * prerenderizado (el prerender mismo, las fichas que sirve el backend con el
 * root vacio, el desarrollo), no hace nada.
 *
 * Y DESPUÉS DE LOS DATOS, LA FOTO (`esperarAntesDeMontar`, 22-dic-2026). Con los
 * datos ya en la mano React arrancaba justo entre el primer pintado y el de la
 * foto principal: rehacer la portada le toma más de 100 ms de corrido, y la foto,
 * que ya había bajado, esperaba a que terminara. En seis informes de PageSpeed
 * del mismo día esa espera fue de 21 ms cuando los datos llegaron tarde y de 106
 * a 432 ms en los otros cinco, y con ella variaba el puntaje, entre 83 y 93.
 */
export const CLAVE_DATOS_PORTADA = ['homepage-data'] as const

export const TOPE_SNAPSHOT_MS = 4000

/** La foto grande del hero: la única que la portada pide con prioridad alta. */
export const SELECTOR_FOTO_PRINCIPAL = 'img[fetchpriority="high"]'

/**
 * Lo que React espera por la foto, contado desde que están los datos. Es lo que
 * él mismo tarda en rehacer la portada en un teléfono modesto: una foto que llega
 * después de eso ya no choca con nada, y esperarla solo atrasaría los menús.
 */
export const TOPE_FOTO_MS = 300

/**
 * Lo que se le da al navegador, pasados los dos cuadros, para avisar que registró
 * la foto. Si la persona ya tocó o movió la pantalla ese aviso no llega nunca, y
 * esto es todo lo que se espera de más.
 */
export const MARGEN_AVISO_MS = 100

/**
 * Los cuadros de pantalla de verdad. Se toman al cargar este módulo porque
 * `main.tsx` los cambia por un temporizador cuando `navigator.webdriver` está
 * puesto (lo necesita el prerender), y con ese pasan dos «cuadros» sin que se
 * pinte nada. Esa marca la trae también el navegador con que se mide Lighthouse.
 */
const cuadroReal = window.requestAnimationFrame?.bind(window)

interface Entorno {
  pathname: string
  root: HTMLElement | null
  snapshotUrl: string
  queryClient: Pick<QueryClient, 'setQueryData'>
  /** La promesa que dejo `preload-hero.js`, si corrio antes. */
  snapshotPendiente?: Promise<unknown> | undefined
  /** Si no había corrido: por aquí se le deja la petición hecha, para que no la repita. */
  compartir?: (datos: Promise<unknown>) => void
  topeMs?: number
  topeFotoMs?: number
  fetchFn?: typeof fetch
  /** Avisa en el próximo cuadro de pantalla. Las pruebas ponen el suyo. */
  cuadro?: (aviso: () => void) => void
}

/** La portada con HTML ya armado: el único lugar donde hay un pintado que cuidar. */
function hayPortadaPintada(e: Entorno): e is Entorno & { root: HTMLElement } {
  return e.pathname === '/' && !!e.snapshotUrl && !!e.root && e.root.childElementCount > 0
}

/** El aviso con que el navegador anota ESTA foto como pintada; null si no lo da. */
function avisoDePintado(foto: HTMLImageElement): { llega: Promise<void>; soltar: () => void } | null {
  if (!window.PerformanceObserver?.supportedEntryTypes?.includes('largest-contentful-paint')) return null
  let vigia: PerformanceObserver
  const llega = new Promise<void>((lista) => {
    vigia = new PerformanceObserver((avisos) => {
      if ((avisos.getEntries() as LargestContentfulPaint[]).some((a) => a.element === foto)) lista()
    })
    vigia.observe({ type: 'largest-contentful-paint', buffered: true })
  })
  return { llega, soltar: () => vigia.disconnect() }
}

/**
 * Se cumple cuando la foto principal del HTML ya se pintó, o de inmediato si no hay
 * ninguna que esperar: portada sin foto, foto rota, navegador sin `decode()` o
 * pestaña oculta, donde no se entregan cuadros.
 *
 * Manda el aviso del navegador. Que la foto esté descomprimida y hayan pasado dos
 * cuadros quiere decir que ya se ve, pero no que esté anotada: si React borra la
 * etiqueta antes de eso, Lighthouse descarta esa foto y cuenta la que React vuelve
 * a poner. Pasó en uno de seis informes del 22-dic-2026 (86 en vez de 97), con la
 * foto ya visible en su captura. Los dos cuadros quedan para los navegadores sin ese
 * aviso y, con `MARGEN_AVISO_MS`, para cuando no llega.
 */
async function fotoPrincipalPintada(root: HTMLElement, cuadro: Entorno['cuadro'] = cuadroReal): Promise<void> {
  const foto = root.querySelector<HTMLImageElement>(SELECTOR_FOTO_PRINCIPAL)
  if (!foto?.decode || !cuadro || document.visibilityState === 'hidden') return
  const aviso = avisoDePintado(foto)
  const porCuadros = async () => {
    await foto.decode()
    await new Promise<void>((lista) => cuadro(() => cuadro(() => lista())))
    if (aviso) await new Promise((r) => setTimeout(r, MARGEN_AVISO_MS))
  }
  try {
    await Promise.race(aviso ? [aviso.llega, porCuadros()] : [porCuadros()])
  } catch {
    // Foto rota: no hay nada que esperar.
  } finally {
    aviso?.soltar()
  }
}

/**
 * Todo lo que `main.tsx` espera antes de montar React en la portada: los datos y
 * después, si hace falta, la foto. La foto se vigila desde el arranque, así que si
 * se pinta mientras llegan los datos no agrega nada.
 */
export async function esperarAntesDeMontar(e: Entorno): Promise<void> {
  if (!hayPortadaPintada(e)) return
  const foto = fotoPrincipalPintada(e.root, e.cuadro)
  await datosDePortadaAntesDeMontar(e)
  await Promise.race([foto, new Promise((r) => setTimeout(r, e.topeFotoMs ?? TOPE_FOTO_MS))])
}

/** Devuelve true si sembro los datos; false si se monta sin ellos. */
export async function datosDePortadaAntesDeMontar(e: Entorno): Promise<boolean> {
  if (!hayPortadaPintada(e)) return false

  const tope = e.topeMs ?? TOPE_SNAPSHOT_MS
  const fetchFn = e.fetchFn ?? fetch
  let temporizador: ReturnType<typeof setTimeout> | undefined

  const pedir = async () => {
    const r = await fetchFn(e.snapshotUrl)
    if (!r.ok) throw new Error(`snapshot ${r.status}`)
    return r.json()
  }
  const datos = e.snapshotPendiente ?? pedir()
  if (!e.snapshotPendiente) e.compartir?.(datos)
  const vencimiento = new Promise<null>((resolver) => {
    temporizador = setTimeout(() => resolver(null), tope)
  })

  try {
    const j = await Promise.race([datos, vencimiento])
    if (!j || typeof j !== 'object' || !('storiesByIssue' in j)) return false
    e.queryClient.setQueryData(CLAVE_DATOS_PORTADA, j)
    return true
  } catch {
    return false
  } finally {
    if (temporizador) clearTimeout(temporizador)
  }
}
