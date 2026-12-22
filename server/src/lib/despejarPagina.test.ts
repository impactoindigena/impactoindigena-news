import { describe, it, expect } from 'vitest'
import { JSDOM } from 'jsdom'
import { Readability } from '@mozilla/readability'
import {
  despejarPagina,
  NOMBRE_QUE_SE_BORRA,
  NOMBRE_QUE_SE_SALVA,
  LARGO_MINIMO_DEL_BLOQUE,
  type Despeje,
} from './despejarPagina.js'

// Las páginas son inventadas; la estructura (clases, ids, anidación) es la que
// publicaba cada medio el 22-dic-2026.
const URL_NOTA = 'https://www.ejemplo.cl/noticias/2026/12/22/nota.shtml'
const parrafos = (tema: string, cuantos = 6) =>
  Array.from({ length: cuantos }, (_, i) =>
    `<p>${tema}, párrafo ${i + 1}: la asamblea revisó el acuerdo, escuchó a cada comunidad y dejó por escrito los plazos, los recursos y a las personas responsables.</p>`,
  ).join('')
const pagina = (cuerpo: string, titulo = 'La asamblea aprobó el acuerdo del agua') =>
  `<!doctype html><html><head><title>${titulo}</title><meta property="og:title" content="${titulo}"></head><body>${cuerpo}</body></html>`

function extraer(html: string, conDespeje: boolean): { texto: string; despeje: Despeje | null } {
  const dom = new JSDOM(html, { url: URL_NOTA })
  const despeje = conDespeje ? despejarPagina(dom.window.document) : null
  const texto = (new Readability(dom.window.document).parse()?.textContent ?? '').replace(/\s+/g, ' ')
  dom.window.close()
  return { texto, despeje }
}

const NADA: Despeje = { resumenesDeIA: 0, otrasNotas: 0, contenedores: 0 }

const RESUMEN = `<div class="container-resumen-ia"><div id="resumen-ia" class="resumen-ia"><div class="cabecera">
  <span>VER RESUMEN. Resumen generado con una herramienta de Inteligencia Artificial y revisado por el autor de este artículo.</span>
  ${'El resumen automático cuenta en dos frases lo que dice la nota y no es el texto que escribió el diario. '.repeat(6)}
</div></div></div>`
const BIOBIO = pagina(`<article id="post-1" class="post"><h1>La asamblea aprobó el acuerdo del agua</h1>
  <div class="post-main-aside-container"><div class="post-main"><div class="post-content clearfix">${RESUMEN}
  <div class="container-redes-contenido"><div class="banners-contenido-nota-7053936">${parrafos('El artículo de verdad')}</div></div>
  </div></div></div></article>`)

describe('el contenedor del artículo con nombre de banner (BioBioChile)', () => {
  it('reproduce el fallo: sin despejar, queda el resumen de IA y no el artículo (si deja de pasar, el módulo sobra)', () => {
    const { texto } = extraer(BIOBIO, false)
    expect(texto).toContain('El resumen automático')
    expect(texto).not.toContain('El artículo de verdad')
  })

  it('despejada, queda el artículo entero y sin el resumen de IA', () => {
    const { texto, despeje } = extraer(BIOBIO, true)
    expect(texto).toContain('El artículo de verdad, párrafo 1')
    expect(texto).toContain('El artículo de verdad, párrafo 6')
    expect(texto).not.toContain('El resumen automático')
    expect(texto).not.toContain('Inteligencia Artificial')
    expect(despeje).toEqual({ resumenesDeIA: 1, otrasNotas: 0, contenedores: 1 })
  })
})

describe('el artículo dentro de un contenedor con nombre de barra lateral (NCTR)', () => {
  const html = pagina(`<main id="main" class="principal"><section class="banner"><div class="caja">
      ${'<div>Suscríbete al boletín del centro y recibe las novedades en tu correo cada semana del año. </div>'.repeat(8)}</div></section>
    <section class="section"><div class="container with-sidebar"><article class="post type-post"><h1>La asamblea aprobó el acuerdo del agua</h1>
      <div class="contenido">${parrafos('La ceremonia')}</div></article></div></section></main>`)

  it('sin despejar pierde el artículo; despejada lo trae', () => {
    expect(extraer(html, false).texto).not.toContain('La ceremonia')
    expect(extraer(html, true).texto).toContain('La ceremonia, párrafo 6')
  })
})

describe('el artículo que React manda oculto por partes (Ahora)', () => {
  const relacionadas = `<section class="mt-12"><h2>Noticias relacionadas</h2><div class="grilla">${parrafos('Otra noticia', 5)}</div></section>`
  const conId = (id: string) =>
    pagina(`<div class="otras">${relacionadas}</div><div hidden id="${id}"><main class="flex-1"><article class="nota"><h1>La asamblea aprobó el acuerdo del agua</h1>
      <div class="prosa">${parrafos('Lo que escribió el diario', 9)}</div></article></main></div>`)

  it('sin despejar quedan los titulares ajenos; despejada, el artículo', () => {
    expect(extraer(conId('S:0'), false).texto).not.toContain('Lo que escribió el diario')
    const { texto, despeje } = extraer(conId('S:0'), true)
    expect(texto).toContain('Lo que escribió el diario, párrafo 9')
    expect(despeje?.contenedores).toBe(1)
  })

  it('lo que el medio esconde de verdad sigue escondido: solo se abre el tramo de React', () => {
    expect(extraer(conId('contenido-de-pago'), true)).toEqual({ ...extraer(conId('contenido-de-pago'), false), despeje: NADA })
  })
})

describe('la parte de pago que el medio esconde', () => {
  it.each([
    ['display:none en el bloque', '<div class="solo-suscriptores" style="display:none">', '</div>'],
    ['visibility:hidden', '<div class="solo-suscriptores" style="visibility: hidden">', '</div>'],
    ['hidden', '<div class="solo-suscriptores" hidden>', '</div>'],
    ['aria-hidden', '<div class="solo-suscriptores" aria-hidden="true">', '</div>'],
  ])('no se abre: %s', (_caso, abre, cierra) => {
    const html = pagina(`<main><article><h1>La asamblea aprobó el acuerdo del agua</h1><div class="abierto">${parrafos('La entrada libre', 5)}</div>
      ${abre}<div class="sidebar-pago">${parrafos('Solo para suscriptores', 12)}</div>${cierra}</article></main>`)
    const { texto, despeje } = extraer(html, true)
    expect(texto).toContain('La entrada libre')
    expect(texto).not.toContain('Solo para suscriptores')
    expect(despeje).toEqual(NADA)
  })
})

describe('qué cuenta como señal de que es el artículo', () => {
  it.each([
    ['<article>', '<article>', '</article>'],
    ['<main>', '<main>', '</main>'],
    ['role="main"', '<div role="main">', '</div>'],
    ['itemprop="articleBody"', '<div itemprop="articleBody">', '</div>'],
  ])('%s', (_caso, abre, cierra) => {
    const html = pagina(`${abre}<div class="layout-sidebar">${parrafos('La nota')}</div>${cierra}`)
    expect(extraer(html, true).despeje?.contenedores).toBe(1)
  })

  it('el nombre también se borra cuando viene en el id', () => {
    const boletin = '<div>Suscríbete al boletín del centro y recibe las novedades en tu correo cada semana del año. </div>'.repeat(8)
    const html = pagina(`<main><section class="caja">${boletin}</section><div id="con-sidebar"><div class="nota">${parrafos('La nota')}</div></div></main>`)
    expect(extraer(html, false).texto).not.toContain('La nota, párrafo 6')
    expect(extraer(html, true).texto).toContain('La nota, párrafo 6')
  })

  it('un contenedor con nombre de cabecera no se toca: nunca costó un artículo', () => {
    const html = pagina(`<main><div class="page-header">${parrafos('La bajada larga', 9)}</div></main>`)
    expect(extraer(html, true).despeje).toEqual(NADA)
  })
})

describe('no confunde otro bloque con el artículo', () => {
  const conNota = (otro: string) =>
    pagina(`<main>${otro}<article><h1>La asamblea aprobó el acuerdo del agua</h1><div class="nota">${parrafos('La nota', 5)}</div></article></main>`)

  it.each(['aside', 'nav', 'footer', 'form', 'dialog'])('un <%s> con más texto que la nota', (etiqueta) => {
    expect(extraer(conNota(`<${etiqueta}><div class="sidebar">${parrafos('Otra cosa', 20)}</div></${etiqueta}>`), true).despeje).toEqual(NADA)
  })

  it('una lista de frases cortas no pesa como un artículo', () => {
    const cortas = Array.from({ length: 60 }, (_, i) => `<p>Enlace corto número ${i + 1} del menú lateral</p>`).join('')
    expect(extraer(conNota(`<div class="sidebar">${cortas}</div>`), true).despeje).toEqual(NADA)
  })

  it('el aviso de cookies: nada en la página lo señala como artículo', () => {
    const html = pagina(`<div class="cmplz-cookiebanner banner-4">${parrafos('Usamos cookies', 6)}</div><div class="nota">${'Texto corto de la nota. '.repeat(20)}</div>`)
    expect(extraer(html, true).despeje).toEqual(NADA)
  })

  it.each(['related-header', 'footer', 'comments-sidebar', 'social-banner'])('un bloque que por su nombre es otra cosa: %s', (clase) => {
    const html = pagina(`<main><div class="${clase}">${parrafos('Otra cosa', 9)}</div></main>`)
    expect(extraer(html, true).despeje).toEqual(NADA)
  })

  it('los comentarios, aunque pesen más que la nota: se toma el bloque que sigue', () => {
    const html = pagina(`<main><div class="container with-sidebar"><article><h1>La asamblea aprobó el acuerdo del agua</h1><div class="nota">${parrafos('La nota', 5)}</div></article></div>
      <div id="comentarios" class="lista-de-comentarios"><div class="sidebar">${parrafos('Opina un lector', 20)}</div></div></main>`)
    const { texto, despeje } = extraer(html, true)
    expect(texto).toContain('La nota, párrafo 5')
    expect(texto).not.toContain('Opina un lector')
    expect(despeje?.contenedores).toBe(1)
  })

  it(`un bloque de menos de ${LARGO_MINIMO_DEL_BLOQUE} letras no alcanza`, () => {
    const html = pagina(`<main><article><div class="layout-sidebar">${parrafos('La bajada', 3)}</div></article></main>`)
    expect(extraer(html, true).despeje).toEqual(NADA)
  })

  it('un nombre que Readability ya respeta no se toca', () => {
    const dom = new JSDOM(pagina(`<main><article class="article-sidebar" id="nota">${parrafos('La nota')}</article></main>`), { url: URL_NOTA })
    expect(despejarPagina(dom.window.document)).toEqual(NADA)
    expect(dom.window.document.querySelector('article')?.className).toBe('article-sidebar')
    dom.window.close()
  })
})

describe('una página con varias noticias completas (Hoy)', () => {
  const nota = (n: number, titular: string, tema: string) =>
    `<article id="article-${n}" class="entry-main-content"><header class="entry-heading"><h1>${titular}</h1></header><div class="entry-text">${parrafos(tema, 7)}</div></article>`
  const cuatro = (propio: string) => `<main><article id="post-0" class="post"><section class="columna"><div class="scrollblock">
    ${nota(0, propio, 'La nota pedida')}${nota(1, 'Cortan la luz en las zonas inundadas por seguridad', 'La inundación')}
    ${nota(2, 'Abren una maestría en ingeniería con apoyo extranjero', 'La maestría')}</div></section></article></main>`

  it('deja la del título de la página, aunque el título lleve delante el nombre del diario', () => {
    const { texto, despeje } = extraer(pagina(cuatro('La asamblea aprobó el acuerdo del agua'), 'Diario EJEMPLO | La asamblea aprobó el acuerdo del agua'), true)
    expect(texto).toContain('La nota pedida, párrafo 7')
    expect(texto).not.toContain('La inundación')
    expect(texto).not.toContain('La maestría')
    expect(despeje?.otrasNotas).toBe(2)
  })

  it('si ninguna calza con el título, no toca nada', () => {
    const { texto, despeje } = extraer(pagina(cuatro('Un titular que la página no repite en su título'), 'Diario EJEMPLO, edición del martes'), true)
    expect(despeje?.otrasNotas).toBe(0)
    expect(texto).toContain('La inundación')
  })

  it('un titular de una palabra no decide cuál es la nuestra', () => {
    const html = pagina(`<main>${nota(0, 'El agua', 'La sección')}${nota(1, 'Un titular que la página no repite en su título', 'La nota')}</main>`, 'Diario EJEMPLO | El agua y el acuerdo de la asamblea')
    expect(extraer(html, true).despeje?.otrasNotas).toBe(0)
  })

  it('si cada noticia va envuelta en otro <article>, cuenta la de adentro', () => {
    const envuelta = (interior: string) => `<article class="envoltorio">${interior}</article>`
    const html = pagina(`<main>${envuelta(nota(0, 'La asamblea aprobó el acuerdo del agua', 'La nota pedida'))}${envuelta(nota(1, 'Cortan la luz en las zonas inundadas por seguridad', 'La inundación'))}</main>`)
    const { texto, despeje } = extraer(html, true)
    expect(despeje?.otrasNotas).toBe(1)
    expect(texto).not.toContain('La inundación')
  })

  it('si calzan dos, tampoco: no se sabe cuál es, y la tercera también se queda', () => {
    const titular = 'La asamblea aprobó el acuerdo del agua'
    const html = pagina(`<main>${nota(0, titular, 'Una')}${nota(1, titular, 'Otra')}${nota(2, 'Cortan la luz en las zonas inundadas por seguridad', 'La inundación')}</main>`)
    expect(extraer(html, true).despeje?.otrasNotas).toBe(0)
  })
})

describe('el resumen de IA del medio', () => {
  it('el de Rappler sale y la nota queda', () => {
    const html = pagina(`<main><article class="single-article"><h1>La asamblea aprobó el acuerdo del agua</h1><div class="article-main-section">
      <section id="ira-content-summary" class="ira-content-summary ira-content-summary--gated"><ul><li>El punto uno del resumen automático dice lo que la nota ya contaba con otras palabras.</li></ul><p>This is AI-generated. Read the article for full context.</p></section>
      <div class="post-single__content">${parrafos('La nota')}</div></div></article></main>`)
    expect(extraer(html, false).texto).toContain('AI-generated')
    const { texto, despeje } = extraer(html, true)
    expect(texto).toContain('La nota, párrafo 6')
    expect(texto).not.toContain('resumen automático')
    expect(despeje?.resumenesDeIA).toBeGreaterThan(0)
  })

  it('si la nota entera cuelga de un contenedor con ese nombre, no se borra', () => {
    const html = pagina(`<main><article class="con-resumen-ia">${parrafos('La nota', 20)}</article></main>`)
    const { texto, despeje } = extraer(html, true)
    expect(despeje?.resumenesDeIA).toBe(0)
    expect(texto).toContain('La nota, párrafo 20')
  })
})

describe('una página sana', () => {
  it('queda igual, letra por letra', () => {
    const html = pagina(`<header class="site-header"><nav>Menú</nav></header><main><article class="post"><h1>La asamblea aprobó el acuerdo del agua</h1><div class="entry-content">${parrafos('La nota')}</div></article></main><aside class="sidebar">${parrafos('Publicidad', 12)}</aside>`)
    expect(extraer(html, true)).toEqual({ texto: extraer(html, false).texto, despeje: NADA })
  })
})

describe('las reglas copiadas de Readability', () => {
  it('son las de la versión instalada: si cambian, hay que volver a medir este módulo', () => {
    const { REGEXPS } = (Readability as unknown as { prototype: { REGEXPS: Record<string, RegExp> } }).prototype
    expect(NOMBRE_QUE_SE_BORRA.source).toBe(REGEXPS.unlikelyCandidates.source)
    expect(NOMBRE_QUE_SE_SALVA.source).toBe(REGEXPS.okMaybeItsACandidate.source)
  })
})
