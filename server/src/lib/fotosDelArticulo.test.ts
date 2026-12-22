import { describe, it, expect } from 'vitest'
import { extraerFotosDelCuerpo, depurarFotos, esFranja, MAX_FOTOS_POR_ARTICULO, PROPORCION_MAXIMA } from './fotosDelArticulo.js'

const BASE = 'https://www.ejemplo.cl/noticias/2026/10/29/plan-bosque.html'

describe('extraerFotosDelCuerpo (las <img> del cuerpo del artículo)', () => {
  it('devuelve las fotos en el orden del artículo, resueltas contra la URL de la nota', () => {
    const html = `
      <p>Texto</p>
      <figure><img src="/media/2026/10/foto-1.jpg" alt="La reunión"></figure>
      <p>Más texto</p>
      <img src="https://cdn.ejemplo.cl/img/foto-2.jpg?w=1200">
      <img src="../fotos/foto-3.webp">`
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual([
      'https://www.ejemplo.cl/media/2026/10/foto-1.jpg',
      'https://cdn.ejemplo.cl/img/foto-2.jpg?w=1200',
      'https://www.ejemplo.cl/noticias/2026/10/fotos/foto-3.webp',
    ])
  })

  it('deja fuera la og:image, que ya va en la portada, aunque venga en otro tamaño', () => {
    const html = `<img src="https://cdn.ejemplo.cl/img/portada.jpg?w=800"><img src="https://cdn.ejemplo.cl/img/otra.jpg">`
    expect(extraerFotosDelCuerpo(html, BASE, ['https://cdn.ejemplo.cl/img/portada.jpg?w=1200'])).toEqual([
      'https://cdn.ejemplo.cl/img/otra.jpg',
    ])
  })

  it('descarta íconos, avatares, logos, píxeles de rastreo y publicidad', () => {
    const html = `
      <img src="https://www.ejemplo.cl/static/logo-medio.png">
      <img src="https://secure.gravatar.com/avatar/abc?s=96">
      <img src="https://www.facebook.com/tr?id=1&ev=PageView" width="1" height="1">
      <img src="https://www.ejemplo.cl/wp-content/plugins/share/icons/twitter.png">
      <img src="https://ads.doubleclick.net/pixel.jpg">
      <img src="https://www.ejemplo.cl/img/emoji-smile.png">
      <img src="https://www.ejemplo.cl/img/banner-suscribete.jpg">
      <img src="https://www.ejemplo.cl/media/reportaje.jpg">`
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual(['https://www.ejemplo.cl/media/reportaje.jpg'])
  })

  it('descarta SVG, GIF e ICO: logos, animaciones y píxeles, no fotografías', () => {
    const html = `
      <img src="https://www.ejemplo.cl/media/mapa.svg">
      <img src="https://www.ejemplo.cl/media/spacer.gif">
      <img src="https://www.ejemplo.cl/media/animacion.GIF?x=1">
      <img src="https://www.ejemplo.cl/media/retrato.jpeg">`
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual(['https://www.ejemplo.cl/media/retrato.jpeg'])
  })

  it('descarta las que declaran un tamaño chico y conserva las que no declaran nada', () => {
    const html = `
      <img src="https://www.ejemplo.cl/media/chica.jpg" width="120" height="80">
      <img src="https://www.ejemplo.cl/media/baja.jpg" width="800" height="150">
      <img src="https://www.ejemplo.cl/media/porcentaje.jpg" width="100%">
      <img src="https://www.ejemplo.cl/media/sin-tamano.jpg">
      <img src="https://www.ejemplo.cl/media/grande.jpg" width="1200px" height="800">`
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual([
      'https://www.ejemplo.cl/media/porcentaje.jpg',
      'https://www.ejemplo.cl/media/sin-tamano.jpg',
      'https://www.ejemplo.cl/media/grande.jpg',
    ])
  })

  it('no repite la misma foto en otro tamaño ni la misma dirección dos veces', () => {
    const html = `
      <img src="https://cdn.ejemplo.cl/img/foto.jpg?w=400">
      <img src="https://cdn.ejemplo.cl/img/foto.jpg?w=1200">
      <img src="https://cdn.ejemplo.cl/img/FOTO.jpg">
      <img src="https://cdn.ejemplo.cl/img/foto.jpg">`
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual(['https://cdn.ejemplo.cl/img/foto.jpg?w=400'])
  })

  it('con carga perezosa toma data-src o el candidato más grande del srcset', () => {
    const html = `
      <img src="data:image/gif;base64,R0lGOD" data-src="https://www.ejemplo.cl/media/perezosa.jpg">
      <img srcset="https://www.ejemplo.cl/media/set-400.jpg 400w, https://www.ejemplo.cl/media/set-1600.jpg 1600w, https://www.ejemplo.cl/media/set-800.jpg 800w">
      <img data-lazy-src="https://www.ejemplo.cl/media/lazy.jpg">`
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual([
      'https://www.ejemplo.cl/media/perezosa.jpg',
      'https://www.ejemplo.cl/media/set-1600.jpg',
      'https://www.ejemplo.cl/media/lazy.jpg',
    ])
  })

  it('ignora data:, blob:, javascript: y lo que no sea http(s)', () => {
    const html = `
      <img src="data:image/png;base64,iVBORw0KGgo=">
      <img src="blob:https://www.ejemplo.cl/abc">
      <img src="javascript:alert(1)">
      <img src="ftp://files.ejemplo.cl/foto.jpg">
      <img src="https://www.ejemplo.cl/media/ok.jpg">`
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual(['https://www.ejemplo.cl/media/ok.jpg'])
  })

  it(`se queda con las primeras ${MAX_FOTOS_POR_ARTICULO}`, () => {
    const html = Array.from({ length: 10 }, (_, i) => `<img src="https://www.ejemplo.cl/media/f${i}.jpg">`).join('')
    const fotos = extraerFotosDelCuerpo(html, BASE)
    expect(fotos).toHaveLength(MAX_FOTOS_POR_ARTICULO)
    expect(fotos[0]).toBe('https://www.ejemplo.cl/media/f0.jpg')
  })

  it('sin HTML o sin imágenes devuelve vacío', () => {
    expect(extraerFotosDelCuerpo('', BASE)).toEqual([])
    expect(extraerFotosDelCuerpo('<p>Solo texto</p>', BASE)).toEqual([])
  })
})

/** Una `<img>` dentro de un enlace, como la publica un medio. */
const enlazada = (href: string, img: string, atributos = '') => `<a href="${href}"><img src="${img}" ${atributos}></a>`

describe('la imagen que enlaza a otra página no es una foto de la nota (B58)', () => {
  it('descarta avisos, canales, suplementos y miniaturas de otras noticias', () => {
    const html = [
      // Un aviso de tercero: el archivo se llama como cualquier foto.
      enlazada('https://coopealianza.fi.cr/', '/wp-content/uploads/2026/09/LATERAL-1.webp'),
      // El canal de WhatsApp del medio.
      enlazada('https://whatsapp.com/channel/0029Va8KucvJpe8eFOl3En22', 'https://i0.wp.com/media.ejemplo.cl/PT-WHATSAPP.webp?resize=300%2C300'),
      // El suplemento en PDF.
      enlazada('/wp-content/uploads/2026/09/Suplemento.pdf', '/wp-content/uploads/2026/09/Portada-Suplemento.jpg'),
      // Otra noticia del mismo medio: ahí iba el retrato de otra persona.
      enlazada('https://www.ejemplo.cl/ciudad/2026/10/13/fallece-dirigenta.html', 'https://assets.ejemplo.cl/2026/10/Fotos-para-web-1-2.png'),
      // La portada del medio y la ficha de quien firma.
      enlazada('/', '/media/portada-del-dia.jpg'),
      enlazada('https://ejemplo.cl/autor/redaccion/', '/media/quien-firma.jpg'),
      '<figure><img src="/media/la-foto.jpg"></figure>',
    ].join('')
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual(['https://www.ejemplo.cl/media/la-foto.jpg'])
  })

  it.each([
    ['al archivo en grande', '/media/foto-grande.jpg'],
    ['al archivo, con firma en la consulta', 'https://cdn.ejemplo.cl/resizer/v2/ABC.jpg?auth=f0ed4a5'],
    ['al archivo, con la extensión en medio de la ruta', 'https://www.ejemplo.cl/dam/foto.jpg/jcr:content/renditions/original.img'],
    ['al optimizador, con el archivo en la consulta', '/_next/image?url=https%3A%2F%2Fcdn.ejemplo.cl%2Ffoto.webp&w=1200'],
    ['a un servidor de imágenes sin extensión', 'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsE'],
    ['al mismo servidor que entrega la imagen', 'https://fotos.agencia.org/visor/8841'],
    ['a la misma nota', 'https://ejemplo.cl/noticias/2026/10/29/plan-bosque.html/'],
    ['a la página de adjunto, bajo la ruta de la nota', '/noticias/2026/10/29/plan-bosque.html/foto-1/'],
    ['a la página de adjunto, por su nombre', '/plan-bosque/attachment/foto-1'],
    ['a la página de adjunto, por su número', '/?attachment_id=8841'],
    ['a un ancla', '#galeria'],
    ['a ninguna parte', ''],
    ['a un script', 'javascript:void(0)'],
  ])('conserva la foto enlazada %s', (_caso, href) => {
    const img = 'https://fotos.agencia.org/2026/10/reunion.jpg'
    expect(extraerFotosDelCuerpo(enlazada(href, img), BASE)).toEqual([img])
  })

  it.each([
    ['a la nota, sin la barra final', 'https://www.ejemplo.cl/2026/12/22/la-nota'],
    ['a su página de adjunto', 'https://www.ejemplo.cl/2026/12/22/la-nota/foto-1/'],
  ])('en una nota cuya dirección termina en barra, conserva la foto enlazada %s', (_caso, href) => {
    const img = 'https://www.ejemplo.cl/media/reunion.jpg'
    expect(extraerFotosDelCuerpo(enlazada(href, img), 'https://www.ejemplo.cl/2026/12/22/la-nota/')).toEqual([img])
  })

  it('mira el enlace aunque la imagen vaya anidada en figure o picture', () => {
    const html = '<a href="https://otro.cl/oferta"><figure><picture><img src="/media/oferta.jpg"></picture></figure></a>'
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual([])
  })

  it('lo descartado no ocupa cupo: entran las fotos que siguen', () => {
    const avisos = Array.from({ length: 6 }, (_, i) => enlazada('https://avisador.cl/', `/media/aviso-${i}.jpg`)).join('')
    expect(extraerFotosDelCuerpo(`${avisos}<img src="/media/la-foto.jpg">`, BASE)).toEqual(['https://www.ejemplo.cl/media/la-foto.jpg'])
  })
})

describe('la franja no es una foto (B58)', () => {
  it('descarta el cintillo que declara sus medidas y conserva la panorámica', () => {
    const html = `
      <img src="/media/revisa-nuestras-redes.jpg" width="1024" height="256">
      <img src="/media/panoramica.jpg" width="1200" height="417">
      <img src="/media/vertical.jpg" width="600" height="1800">`
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual([
      'https://www.ejemplo.cl/media/panoramica.jpg',
      'https://www.ejemplo.cl/media/vertical.jpg',
    ])
  })

  it('el corte es la proporción máxima, y sin alto no se decide', () => {
    expect(esFranja(PROPORCION_MAXIMA * 1000, 1000)).toBe(false)
    expect(esFranja(PROPORCION_MAXIMA * 1000 + 1, 1000)).toBe(true)
    expect(esFranja(1200, 0)).toBe(false)
  })

  it('descarta el retrato de quien firma en los diarios que publican con Arc', () => {
    const html = `
      <img src="https://www.ejemplo.cl/resizer/v2/https%3A%2F%2Fauthor-service-images-prod-us-east-1.publishing.aws.arc.pub%2Fmedio%2Fabc.png?width=1200">
      <img src="https://www.ejemplo.cl/resizer/v2/LAFOTO.jpg?width=1200">`
    expect(extraerFotosDelCuerpo(html, BASE)).toEqual(['https://www.ejemplo.cl/resizer/v2/LAFOTO.jpg?width=1200'])
  })
})

describe('depurarFotos (direcciones ya resueltas, como las de Diffbot)', () => {
  it('aplica los mismos descartes y la exclusión', () => {
    expect(depurarFotos([
      'https://www.ejemplo.cl/media/a.jpg',
      'https://www.ejemplo.cl/media/logo.png',
      'https://www.ejemplo.cl/media/a.jpg?w=2',
      'no es una url',
      'https://www.ejemplo.cl/media/b.png',
    ], ['https://www.ejemplo.cl/media/b.png'])).toEqual(['https://www.ejemplo.cl/media/a.jpg'])
  })
})
