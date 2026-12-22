/**
 * El snapshot de la portada, sin lo que la portada no pinta.
 *
 * POR QUÉ EXISTE. Medido el 22-dic-2026 sobre producción (informe de PageSpeed
 * `tj07lnrb086p9na0uppq97`, móvil): `homepage.json` pesaba 623 KB crudos y
 * 180 KB en el cable, y era el recurso más grande de los que terminan de bajar
 * antes de que se pinte el hero. Lighthouse simula el LCP repartiendo un 4G
 * lento entre todo lo que baja antes de ese pintado, así que cada kilobyte de
 * aquí compite con la fotografía del hero.
 *
 * Casi la mitad eran textos que la portada no muestra:
 *
 *  - `relevanceReasons` (19,5 % del archivo): la portada solo lee el PRIMER
 *    punto, y solo para la bajada del hero (`HeroSection` en HomePage.tsx).
 *  - `summary` y `summaryEn` (28 %): la tarjeta muestra `relevanceSummary` y
 *    solo cae al resumen plano si ese falta o si la nota quedó bajo el piso de
 *    relevancia (`resumenParaTarjeta`, client/src/lib/story-summary.ts).
 *  - Los textos largos de cada sección (`intro`, `evaluationCriteria`…): viven
 *    en la página de la sección; la portada usa `id`, `name` y `slug`.
 *
 * Con las 158 historias de ese día, y aplicando ESTA función al snapshot que
 * estaba en producción: 623,1 → 343,6 KB crudos y 180,6 → 92,0 KB comprimidos
 * (−49 %).
 *
 * SOLO SE APLICA AL SNAPSHOT DE R2, no a `/api/homepage`. El endpoint es API
 * pública documentada (lib/openapi.ts) y sigue completo; el snapshot es un
 * formato privado entre este servidor y nuestra portada. El cliente funciona
 * con los dos: cuando el snapshot falla cae al endpoint y recibe de más.
 *
 * LA REGLA QUE NO SE PUEDE ROMPER: la portada pinta EXACTAMENTE lo mismo con el
 * snapshot compacto que con el completo. Por eso cada recorte es condicional y
 * ante la duda se deja el campo. La vigilan dos pruebas del cliente, que
 * importan ESTE archivo:
 *
 *  - `client/src/lib/portada-compacta.test.ts` corre las dos funciones que
 *    deciden qué texto de una historia llega a la portada (`resumenParaTarjeta`
 *    y `bajadaDelHero`, en client/src/lib/story-summary.ts) sobre 2.560
 *    variantes, completas y compactas, en los dos idiomas.
 *  - `client/src/pages/portada-compacta.test.tsx` monta la portada entera con
 *    los dos payloads y compara el HTML, en los cinco valores del dial y en los
 *    dos idiomas. Si un componente empieza a leer un campo que aquí se quita,
 *    se cae ahí.
 *
 * Este archivo no importa nada, a propósito: así lo puede cargar la suite del
 * cliente sin arrastrar Prisma ni la configuración del servidor.
 */

/**
 * El piso bajo el cual la tarjeta muestra el resumen plano en vez de la
 * explicación de relevancia. Es `RELEVANCE_PUBLISH_MIN` de shared/constants,
 * copiado porque el servidor no resuelve el alias `@shared`. El test del
 * cliente falla si dejan de coincidir.
 */
export const PISO_DE_RELEVANCIA = 5

/** Campos de cada historia que ningún componente de la portada lee. */
export const HISTORIA_SIN_USO_EN_PORTADA = ['sourceAuthor', 'relevancePre', 'status'] as const

/** Textos de cada sección que solo usa la página de la sección. */
export const SECCION_SIN_USO_EN_PORTADA = [
  'description',
  'intro',
  'evaluationIntro',
  'evaluationCriteria',
  'makeADifference',
  'sourceNames',
] as const

/**
 * Copia de `parsePoints` (client/src/lib/parse-points.ts): parte el texto de
 * relevancia en puntos. Tiene que partir igual que el cliente, porque de eso
 * depende que el primer punto que se guarda sea el que el hero habría leído.
 * El test del cliente compara las dos funciones sobre los mismos textos.
 */
export function parsePoints(text: string): string[] {
  const lines = text.split('\n')
  const hasDashes = lines.some((l) => /^\s*[-*]\s+/.test(l))

  if (hasDashes) {
    const points: string[] = []
    for (const line of lines) {
      if (/^\s*[-*]\s+/.test(line)) {
        points.push(line.replace(/^\s*[-*]\s+/, '').trim())
      } else if (points.length > 0 && line.trim()) {
        points[points.length - 1] += ' ' + line.trim()
      }
    }
    return points.filter((p) => p.length > 0)
  }

  const paragraphs = text.split(/\n\s*\n/)
  if (paragraphs.length > 1) {
    return paragraphs.map((p) => p.trim()).filter((p) => p.length > 0)
  }

  return lines.map((l) => l.trim()).filter((l) => l.length > 0)
}

function texto(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/**
 * Una historia sin lo que la portada no usa. Devuelve una copia; no toca la
 * original, que es la misma que sirve el endpoint desde su caché.
 */
export function compactarHistoria<T extends Record<string, unknown>>(historia: T): T {
  const h: Record<string, unknown> = { ...historia }
  for (const campo of HISTORIA_SIN_USO_EN_PORTADA) delete h[campo]

  // El hero arma su bajada con `parsePoints(relevanceReasons)[0]`. Se guarda
  // ese primer punto y nada más, pero SOLO si el cliente, al volver a partir el
  // texto ya recortado, obtiene ese mismo punto. Hay formatos donde no (un
  // primer párrafo con saltos de línea adentro): ahí el campo queda entero.
  const razones = texto(historia.relevanceReasons)
  const primerPunto = razones ? parsePoints(razones)[0] : undefined
  if (primerPunto && primerPunto !== razones && parsePoints(primerPunto)[0] === primerPunto) {
    h.relevanceReasons = primerPunto
  }

  // El resumen plano se usa en dos lugares, y solo se quita si ninguno lo
  // necesita:
  //  - la tarjeta, cuando la nota está bajo el piso o no trae `relevanceSummary`;
  //  - el hero, como último recurso, cuando no hay primer punto ni cita.
  const relevancia = typeof historia.relevance === 'number' ? historia.relevance : null
  const bajoElPiso = relevancia !== null && relevancia < PISO_DE_RELEVANCIA
  const elHeroTieneBajada = Boolean(primerPunto) || Boolean(texto(historia.quote))
  if (!bajoElPiso && elHeroTieneBajada) {
    if (texto(historia.relevanceSummary)) delete h.summary
    if (texto(historia.relevanceSummaryEn)) delete h.summaryEn
  }

  return h as T
}

function compactarSeccion<T extends Record<string, unknown>>(seccion: T): T {
  const s: Record<string, unknown> = { ...seccion }
  for (const campo of SECCION_SIN_USO_EN_PORTADA) delete s[campo]
  return s as T
}

function esObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * El payload de la portada, compacto. Lo que no reconoce lo deja pasar tal
 * cual: un campo nuevo en el payload llega al snapshot sin tocar este archivo.
 */
export function compactarPortada<T extends Record<string, unknown>>(payload: T): T {
  const salida: Record<string, unknown> = { ...payload }

  if (Array.isArray(payload.issues)) {
    salida.issues = payload.issues.map((s) => (esObjeto(s) ? compactarSeccion(s) : s))
  }

  if (esObjeto(payload.storiesByIssue)) {
    const secciones: Record<string, unknown> = {}
    for (const [slug, cubos] of Object.entries(payload.storiesByIssue)) {
      if (!esObjeto(cubos)) {
        secciones[slug] = cubos
        continue
      }
      const compactos: Record<string, unknown> = {}
      for (const [tono, historias] of Object.entries(cubos)) {
        compactos[tono] = Array.isArray(historias)
          ? historias.map((h) => (esObjeto(h) ? compactarHistoria(h) : h))
          : historias
      }
      secciones[slug] = compactos
    }
    salida.storiesByIssue = secciones
  }

  return salida as T
}
