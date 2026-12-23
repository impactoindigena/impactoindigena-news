import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  datosDePortadaAntesDeMontar,
  esperarAntesDeMontar,
  CLAVE_DATOS_PORTADA,
  MARGEN_AVISO_MS,
  SELECTOR_FOTO_PRINCIPAL,
  TOPE_FOTO_MS,
} from './arranque-portada'

const SNAPSHOT = { issues: [], storiesByIssue: { x: { uplifting: [], calm: [], negative: [] } }, activeCases: [] }

function rootPrerenderizado(): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = '<div class="layout"><main><h1>Portada</h1></main></div>'
  return root
}

function cliente() {
  return { setQueryData: vi.fn() }
}

describe('datosDePortadaAntesDeMontar', () => {
  it('en la portada prerenderizada siembra el snapshot en la cache y devuelve true', async () => {
    const qc = cliente()
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => SNAPSHOT })) as unknown as typeof fetch
    const ok = await datosDePortadaAntesDeMontar({ pathname: '/', root: rootPrerenderizado(), snapshotUrl: 'https://r2/homepage.json', queryClient: qc, fetchFn })
    expect(ok).toBe(true)
    expect(fetchFn).toHaveBeenCalledWith('https://r2/homepage.json')
    expect(qc.setQueryData).toHaveBeenCalledWith(CLAVE_DATOS_PORTADA, SNAPSHOT)
  })

  it('reutiliza la promesa que dejo preload-hero.js en vez de pedir de nuevo', async () => {
    const qc = cliente()
    const fetchFn = vi.fn() as unknown as typeof fetch
    const ok = await datosDePortadaAntesDeMontar({ pathname: '/', root: rootPrerenderizado(), snapshotUrl: 'https://r2/homepage.json', queryClient: qc, snapshotPendiente: Promise.resolve(SNAPSHOT), fetchFn })
    expect(ok).toBe(true)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(qc.setQueryData).toHaveBeenCalledWith(CLAVE_DATOS_PORTADA, SNAPSHOT)
  })

  it('cuando pide los datos por su cuenta, deja la petición a la vista de preload-hero.js', async () => {
    // Ese archivo va con `async` y a veces corre DESPUÉS del bundle: sin esto
    // pedía `homepage.json` otra vez (dos de seis informes de PageSpeed, 22-dic-2026).
    const compartir = vi.fn()
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => SNAPSHOT })) as unknown as typeof fetch
    await datosDePortadaAntesDeMontar({ pathname: '/', root: rootPrerenderizado(), snapshotUrl: 'https://r2/homepage.json', queryClient: cliente(), fetchFn, compartir })
    expect(compartir).toHaveBeenCalledTimes(1)
    expect(await compartir.mock.calls[0][0]).toEqual(SNAPSHOT)
  })

  it('fuera de la portada no espera nada', async () => {
    const qc = cliente()
    const fetchFn = vi.fn() as unknown as typeof fetch
    expect(await datosDePortadaAntesDeMontar({ pathname: '/stories/x', root: rootPrerenderizado(), snapshotUrl: 'https://r2/homepage.json', queryClient: qc, fetchFn })).toBe(false)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('con el root vacio (prerender, fichas del backend, desarrollo) no espera nada', async () => {
    // Si no hay HTML prerenderizado no hay pintado que conservar: esperar solo
    // retrasaria el esqueleto. Y en el prerender mismo bloquearia el build.
    const qc = cliente()
    const fetchFn = vi.fn() as unknown as typeof fetch
    expect(await datosDePortadaAntesDeMontar({ pathname: '/', root: document.createElement('div'), snapshotUrl: 'https://r2/homepage.json', queryClient: qc, fetchFn })).toBe(false)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('sin URL de snapshot configurada no espera nada', async () => {
    const qc = cliente()
    expect(await datosDePortadaAntesDeMontar({ pathname: '/', root: rootPrerenderizado(), snapshotUrl: '', queryClient: qc })).toBe(false)
  })

  it('si el snapshot tarda mas que el tope, monta igual sin datos', async () => {
    const qc = cliente()
    const fetchFn = vi.fn(() => new Promise(() => {})) as unknown as typeof fetch // nunca responde
    const ok = await datosDePortadaAntesDeMontar({ pathname: '/', root: rootPrerenderizado(), snapshotUrl: 'https://r2/homepage.json', queryClient: qc, fetchFn, topeMs: 20 })
    expect(ok).toBe(false)
    expect(qc.setQueryData).not.toHaveBeenCalled()
  })

  it('si el snapshot falla o viene roto, monta igual sin datos', async () => {
    const qc = cliente()
    const caido = vi.fn(async () => { throw new Error('sin red') }) as unknown as typeof fetch
    expect(await datosDePortadaAntesDeMontar({ pathname: '/', root: rootPrerenderizado(), snapshotUrl: 'https://r2/homepage.json', queryClient: qc, fetchFn: caido })).toBe(false)
    const roto = vi.fn(async () => ({ ok: true, json: async () => ({ nada: true }) })) as unknown as typeof fetch
    expect(await datosDePortadaAntesDeMontar({ pathname: '/', root: rootPrerenderizado(), snapshotUrl: 'https://r2/homepage.json', queryClient: qc, fetchFn: roto })).toBe(false)
    const error500 = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch
    expect(await datosDePortadaAntesDeMontar({ pathname: '/', root: rootPrerenderizado(), snapshotUrl: 'https://r2/homepage.json', queryClient: qc, fetchFn: error500 })).toBe(false)
    expect(qc.setQueryData).not.toHaveBeenCalled()
  })

  it('la clave es la misma que usa useHomepageData, o la siembra no serviria', () => {
    expect([...CLAVE_DATOS_PORTADA]).toEqual(['homepage-data'])
  })
})

/**
 * La carrera que esto evita, medida en seis informes de PageSpeed del 22-dic-2026:
 * la foto principal ya había bajado, React arrancaba entre el primer pintado y el
 * de la foto, y la foto salía recién cuando él terminaba, hasta 432 ms tarde.
 */
describe('esperarAntesDeMontar: la foto principal se pinta antes de que React rehaga la portada', () => {
  /** Una foto en el estado que se pida: jsdom no descarga imágenes ni tiene `decode()`. */
  function portadaConFoto(estado: 'bajada' | 'bajando' | 'rota') {
    const root = rootPrerenderizado()
    const img = document.createElement('img')
    img.setAttribute('fetchpriority', 'high')
    let llega = () => {}
    let falla = () => {}
    const lista = new Promise<void>((si, no) => { llega = si; falla = () => no(new Error('EncodingError')) })
    if (estado === 'bajada') llega()
    if (estado === 'rota') falla()
    lista.catch(() => {})
    img.decode = () => lista
    root.querySelector('main')!.prepend(img)
    return { root, img, llega, falla }
  }

  /** Arranca la espera y deja a la prueba el control de los cuadros de pantalla. */
  function arrancar(root: HTMLElement, extra: Partial<Parameters<typeof esperarAntesDeMontar>[0]> = {}) {
    const cola: (() => void)[] = []
    const queryClient = cliente()
    const s = { monto: false, queryClient, cuadro: async () => { cola.splice(0).forEach((cb) => cb()); await vi.advanceTimersByTimeAsync(0) } }
    void esperarAntesDeMontar({
      pathname: '/', root, snapshotUrl: 'https://r2/homepage.json', queryClient,
      snapshotPendiente: Promise.resolve(SNAPSHOT), cuadro: (cb) => { cola.push(cb) }, ...extra,
    }).then(() => { s.monto = true })
    return s
  }

  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('con la foto ya bajada espera los dos cuadros en que se pinta, y monta con los datos', async () => {
    const s = arrancar(portadaConFoto('bajada').root)
    await vi.advanceTimersByTimeAsync(0)
    expect(s.monto).toBe(false)
    await s.cuadro()
    expect(s.monto).toBe(false)
    await s.cuadro()
    expect(s.monto).toBe(true)
    expect(s.queryClient.setQueryData).toHaveBeenCalledWith(CLAVE_DATOS_PORTADA, SNAPSHOT)
  })

  it('con la foto todavía bajando espera a que llegue y se pinte', async () => {
    const foto = portadaConFoto('bajando')
    const s = arrancar(foto.root)
    await s.cuadro(); await s.cuadro(); await s.cuadro()
    expect(s.monto).toBe(false)
    foto.llega()
    await vi.advanceTimersByTimeAsync(0)
    await s.cuadro()
    expect(s.monto).toBe(false)
    await s.cuadro()
    expect(s.monto).toBe(true)
  })

  it('si la foto no llega dentro del tope, monta igual', async () => {
    const s = arrancar(portadaConFoto('bajando').root)
    await vi.advanceTimersByTimeAsync(TOPE_FOTO_MS - 1)
    expect(s.monto).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(s.monto).toBe(true)
  })

  it('si el navegador no entrega cuadros, el tope monta igual', async () => {
    const s = arrancar(portadaConFoto('bajada').root, { cuadro: () => {} })
    await vi.advanceTimersByTimeAsync(TOPE_FOTO_MS)
    expect(s.monto).toBe(true)
  })

  it('el tope de la foto corre desde que llegan los datos, no desde el arranque', async () => {
    // Los datos y la foto salen del mismo servidor y pesan parecido: llegan casi
    // juntos. Contado desde el arranque, el tope vencería justo antes de la carrera.
    const foto = portadaConFoto('bajando')
    const datos = new Promise((r) => { setTimeout(() => r(SNAPSHOT), TOPE_FOTO_MS * 3) })
    const s = arrancar(foto.root, { snapshotPendiente: datos })
    await vi.advanceTimersByTimeAsync(TOPE_FOTO_MS * 3 + 50)
    expect(s.monto).toBe(false)
    foto.llega()
    await vi.advanceTimersByTimeAsync(0)
    await s.cuadro(); await s.cuadro()
    expect(s.monto).toBe(true)
  })

  it('si la foto se pintó mientras llegaban los datos, no agrega ni un cuadro', async () => {
    const datos = new Promise((r) => { setTimeout(() => r(SNAPSHOT), 100) })
    const s = arrancar(portadaConFoto('bajada').root, { snapshotPendiente: datos })
    await vi.advanceTimersByTimeAsync(0)
    await s.cuadro(); await s.cuadro()
    expect(s.monto).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    expect(s.monto).toBe(true)
  })

  it('con la foto rota no espera: ni si ya falló, ni si falla en el camino', async () => {
    const yaRota = arrancar(portadaConFoto('rota').root)
    await vi.advanceTimersByTimeAsync(0)
    expect(yaRota.monto).toBe(true)

    const foto = portadaConFoto('bajando')
    const s = arrancar(foto.root)
    await vi.advanceTimersByTimeAsync(0)
    expect(s.monto).toBe(false)
    foto.falla()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.monto).toBe(true)
  })

  it('sin foto, fuera de la portada, sin HTML prearmado o en un navegador sin decode() no espera', async () => {
    const vacio = document.createElement('div')
    const viejo = portadaConFoto('bajando')
    Object.defineProperty(viejo.img, 'decode', { value: undefined })
    for (const s of [
      arrancar(rootPrerenderizado()),
      arrancar(viejo.root),
      arrancar(portadaConFoto('bajando').root, { pathname: '/stories/x' }),
      arrancar(portadaConFoto('bajando').root, { snapshotUrl: '' }),
      arrancar(vacio),
    ]) {
      await vi.advanceTimersByTimeAsync(0)
      expect(s.monto).toBe(true)
    }
  })

  it('en una pestaña oculta no espera cuadros que no van a llegar', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const s = arrancar(portadaConFoto('bajada').root)
    await vi.advanceTimersByTimeAsync(0)
    expect(s.monto).toBe(true)
  })

  it('usa los cuadros reales aunque main.tsx los cambie por un temporizador', async () => {
    // Con `navigator.webdriver`, main.tsx reemplaza requestAnimationFrame por un
    // setTimeout(0): lo necesita el prerender. Con ese, dos «cuadros» pasarían sin
    // que se pinte nada, y esa marca la trae también el navegador que corre Lighthouse.
    vi.useRealTimers()
    const falso = vi.fn()
    vi.stubGlobal('requestAnimationFrame', falso)
    await esperarAntesDeMontar({
      pathname: '/', root: portadaConFoto('bajada').root, snapshotUrl: 'https://r2/homepage.json',
      queryClient: cliente(), snapshotPendiente: Promise.resolve(SNAPSHOT), topeFotoMs: 5000,
    })
    vi.unstubAllGlobals()
    expect(falso).not.toHaveBeenCalled()
  })

  // En uno de seis informes del 22-dic-2026 React borró la foto ya visible antes de
  // que el navegador la anotara, y Lighthouse contó la segunda: 86 en vez de 97.
  describe('en un navegador que avisa cuando registra la foto', () => {
    function conAviso(tipos = ['largest-contentful-paint']) {
      const vigias: { avisar: (l: unknown) => void; activo: boolean; opciones?: unknown }[] = []
      vi.stubGlobal('PerformanceObserver', class {
        static supportedEntryTypes = tipos
        yo
        constructor(avisar: (l: unknown) => void) { this.yo = { avisar, activo: true } as (typeof vigias)[number]; vigias.push(this.yo) }
        observe(opciones: unknown) { this.yo.opciones = opciones }
        disconnect() { this.yo.activo = false }
      })
      return {
        vigias,
        llega: async (element: Element | null) => {
          for (const v of vigias) if (v.activo) v.avisar({ getEntries: () => [{ element }] })
          await vi.advanceTimersByTimeAsync(0)
        },
      }
    }

    it('espera ese aviso aunque la foto ya haya tenido sus dos cuadros', async () => {
      const aviso = conAviso()
      const foto = portadaConFoto('bajada')
      const s = arrancar(foto.root)
      await vi.advanceTimersByTimeAsync(0)
      await s.cuadro(); await s.cuadro()
      await vi.advanceTimersByTimeAsync(MARGEN_AVISO_MS - 1)
      expect(s.monto).toBe(false)
      await aviso.llega(foto.img)
      expect(s.monto).toBe(true)
      expect(s.queryClient.setQueryData).toHaveBeenCalledWith(CLAVE_DATOS_PORTADA, SNAPSHOT)
    })

    it('si llega antes que los cuadros, monta sin esperarlos', async () => {
      const aviso = conAviso()
      const foto = portadaConFoto('bajada')
      const s = arrancar(foto.root)
      await vi.advanceTimersByTimeAsync(0)
      expect(s.monto).toBe(false)
      await aviso.llega(foto.img)
      expect(s.monto).toBe(true)
    })

    it('el aviso del titular, que se pinta primero, no cuenta', async () => {
      const aviso = conAviso()
      const foto = portadaConFoto('bajada')
      const s = arrancar(foto.root)
      await vi.advanceTimersByTimeAsync(0)
      await aviso.llega(foto.root.querySelector('h1'))
      await aviso.llega(null)
      expect(s.monto).toBe(false)
      await aviso.llega(foto.img)
      expect(s.monto).toBe(true)
    })

    it('si no llega, porque la persona ya tocó la pantalla, espera solo el margen', async () => {
      conAviso()
      const s = arrancar(portadaConFoto('bajada').root)
      await vi.advanceTimersByTimeAsync(0)
      await s.cuadro(); await s.cuadro()
      await vi.advanceTimersByTimeAsync(MARGEN_AVISO_MS - 1)
      expect(s.monto).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(s.monto).toBe(true)
    })

    it('el margen no estira el tope de la foto', async () => {
      conAviso()
      const s = arrancar(portadaConFoto('bajando').root)
      await vi.advanceTimersByTimeAsync(TOPE_FOTO_MS)
      expect(s.monto).toBe(true)
    })

    it('pide también los avisos anteriores a que este código corriera', async () => {
      const aviso = conAviso()
      arrancar(portadaConFoto('bajada').root)
      await vi.advanceTimersByTimeAsync(0)
      expect(aviso.vigias.map((v) => v.opciones)).toEqual([{ type: 'largest-contentful-paint', buffered: true }])
    })

    it('con la foto rota no espera, y en todos los casos deja de vigilar', async () => {
      const aviso = conAviso()
      const rota = arrancar(portadaConFoto('rota').root)
      await vi.advanceTimersByTimeAsync(0)
      expect(rota.monto).toBe(true)

      const avisada = portadaConFoto('bajada')
      arrancar(avisada.root)
      await aviso.llega(avisada.img)
      const sinAviso = arrancar(portadaConFoto('bajada').root)
      await vi.advanceTimersByTimeAsync(0)
      await sinAviso.cuadro(); await sinAviso.cuadro()
      await vi.advanceTimersByTimeAsync(MARGEN_AVISO_MS)
      expect(aviso.vigias.map((v) => v.activo)).toEqual([false, false, false])
    })

    it('si el navegador no da ese aviso, bastan los dos cuadros', async () => {
      conAviso(['paint', 'longtask'])
      const s = arrancar(portadaConFoto('bajada').root)
      await vi.advanceTimersByTimeAsync(0)
      await s.cuadro()
      expect(s.monto).toBe(false)
      await s.cuadro()
      expect(s.monto).toBe(true)
    })
  })

  it('la foto se busca por su prioridad alta', () => {
    // Que HomePage pinte exactamente una así lo vigila pages/portada-compacta.test.tsx.
    expect(portadaConFoto('bajada').root.querySelectorAll(SELECTOR_FOTO_PRINCIPAL)).toHaveLength(1)
  })
})
