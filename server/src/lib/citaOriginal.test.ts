import { describe, it, expect } from 'vitest'
import { citaDelOriginal, esFraseDelArticulo, estaEnIngles, parecido, PARECIDO_MINIMO, PARECIDO_MINIMO_FRASE } from './citaOriginal.js'
import { MAX_QUOTE_CHARS } from './truncateQuote.js'

// Nombres y lugares inventados: el repositorio es público.
const RELLENO =
  'The council of the valley met on Tuesday to talk about the road that was built in the hills. ' +
  'It was the first time that the two sides sat at the same table, and the meeting went on for hours. ' +
  'The company has said that it will answer in writing, but there is no date for that answer yet.'

const articulo = (...parrafos: string[]) => [RELLENO, ...parrafos, RELLENO].join('\n')
const persona = { esFrase: false, publicado: 'Lena Ostrand, vocera del valle de Morwen' }
const frase = { esFrase: true, publicado: '' }

describe('citaDelOriginal — lo que dijo la persona', () => {
  it('devuelve las palabras del artículo y no las de la traducción', () => {
    const r = citaDelOriginal(
      'The dry season has been terrible for us. You can literally see that the health of everyone was greatly affected.',
      articulo('“The dry season has been very bad for us. You can literally tell that everyone’s health was very much affected,” said Lena Ostrand.'),
      persona,
    )
    expect(r?.cita).toBe('The dry season has been very bad for us. You can literally tell that everyone’s health was very much affected.')
  })

  it('une la cita partida por «she said» y cierra el primer trozo con punto', () => {
    const r = citaDelOriginal(
      'They give speeches in the capital. Here, our cooking fires die out. It is as if their words burned us.',
      articulo('“They make speeches in the capital. Here, our cooking fires go out,” she said. “It is as if their words burn us here.”'),
      persona,
    )
    expect(r?.cita).toBe('They make speeches in the capital. Here, our cooking fires go out. It is as if their words burn us here.')
  })

  it('cierra bien un trozo que termina con otra cita adentro', () => {
    const r = citaDelOriginal(
      'The people have a slogan, nothing about us without us, and it is important that we speak for ourselves.',
      articulo('“The people here have a slogan: ‘Nothing about us without us,’” she said. “It’s very important that we speak for ourselves.”'),
      persona,
    )
    expect(r?.cita).toBe('The people here have a slogan: ‘Nothing about us without us.’ It’s very important that we speak for ourselves.')
  })

  it('lee las comillas rectas aunque los párrafos lleguen pegados', () => {
    const r = citaDelOriginal(
      'No amount of money will repair the damage done to the river. But this lays a foundation for investing in our children.',
      articulo('The mine closed decades ago."No amount of money will restore the damage caused to the river," she said."But this sets a foundation for us to invest in our children."The company did not reply.'),
      persona,
    )
    expect(r?.cita).toBe('No amount of money will restore the damage caused to the river. But this sets a foundation for us to invest in our children.')
  })

  it('con comillas simples, un apóstrofo no cierra la cita', () => {
    const r = citaDelOriginal(
      'We do not want the dam because the river feeds our families.',
      articulo('‘We don’t want the dam because the river’s fish feed our families,’ she said.'),
      persona,
    )
    expect(r?.cita).toBe('We don’t want the dam because the river’s fish feed our families.')
  })

  it('un trozo que empieza a mitad de frase lo dice con puntos suspensivos', () => {
    const r = citaDelOriginal(
      'The award is a gateway to significant local partnership and strict compliance with regulations.',
      articulo('The ministry said the award was a “gateway to meaningful local partnership and strict regulatory compliance”.'),
      persona,
    )
    expect(r?.cita).toBe('…gateway to meaningful local partnership and strict regulatory compliance')
  })

  it('NO pone en boca de alguien lo que escribió el periodista', () => {
    const r = citaDelOriginal(
      'The cultural work of the valley is intertwined with daily survival and mutual support.',
      articulo('In the valley, cultural work is woven into daily survival and mutual support. “We are tired,” said Lena Ostrand.'),
      persona,
    )
    expect(r).toBeNull()
  })

  it('NO junta a dos personas de párrafos distintos', () => {
    const r = citaDelOriginal(
      'The harbour belongs to the fishing families. The ministry never asked for permission.',
      articulo(
        '“The harbour belongs to the fishing families,” said Lena Ostrand.',
        '“The ministry never asked anyone for permission,” said Tomas Breck.',
      ),
      persona,
    )
    expect(r?.cita ?? '').not.toMatch(/harbour.*ministry/s)
  })

  it('sí sigue la misma cita cuando pasa de un párrafo al otro sin cerrar', () => {
    const r = citaDelOriginal(
      'The harbour is of the fishing families. The ministry never requested permission from us.',
      articulo('“The harbour belongs to the fishing families.', '“The ministry never asked us for permission.”', 'She left the room.'),
      persona,
    )
    expect(r?.cita).toBe('The harbour belongs to the fishing families. The ministry never asked us for permission.')
  })
})

describe('citaDelOriginal — cuándo no toca la traducción', () => {
  const dicho = '“The harbour belongs to the fishing families and to nobody else,” said Lena Ostrand.'

  it('si ya es literal', () => {
    expect(citaDelOriginal('The harbour belongs to the fishing families and to nobody else', articulo(dicho), persona)).toBeNull()
  })

  it('si el artículo está en español: ahí la cita en inglés es una traducción de verdad', () => {
    const es = 'El consejo del valle se reunió el martes para hablar del camino que la empresa abrió en los cerros. '.repeat(4)
    expect(citaDelOriginal('The harbour belongs to the families.', `${es}\n${dicho}`, persona)).toBeNull()
  })

  it('si nada se parece', () => {
    expect(citaDelOriginal('Our language will be taught in every school next year.', articulo(dicho), persona)).toBeNull()
  })

  it('si lo parecido son dos palabras sueltas', () => {
    expect(citaDelOriginal('We want absolutely nothing to do with quarries.', articulo('He said they “had nothing”.'), persona)).toBeNull()
  })

  it('si falta la cita o el artículo', () => {
    expect(citaDelOriginal(null, articulo(dicho), persona)).toBeNull()
    expect(citaDelOriginal('  ', articulo(dicho), persona)).toBeNull()
    expect(citaDelOriginal('The harbour belongs to the families.', null, persona)).toBeNull()
  })

  it('si la frase del artículo no cabe en el tope de la cita: cortarla sería otra cosa que lo dicho', () => {
    const cola = 'and to the people who mend the nets, carry the baskets, clean the boats, repair the docks, sell the catch, cook for the crews, teach the children, watch the weather, keep the lights and bury the dead of every winter storm'
    const dicho300 = `The harbour belongs to the fishing families ${cola}, whatever the ministry and the company say about it in the capital`
    expect(dicho300.length).toBeGreaterThan(MAX_QUOTE_CHARS)
    expect(citaDelOriginal(`The port belongs to the fishing families ${cola}`, articulo(`“${dicho300},” she said.`), persona)).toBeNull()
  })
})

describe('citaDelOriginal — nombres que la noticia no publica', () => {
  const dicho = '“Nobody told the family of Mirel Castrane why the clinic was closed that night,” she said.'
  const traducida = 'Nobody explained to the family why the clinic was closed that night.'

  it('descarta la frase si nombra a alguien que la noticia no nombra', () => {
    expect(citaDelOriginal(traducida, articulo(dicho), persona)).toBeNull()
  })

  it('la acepta si ese nombre ya está publicado', () => {
    const r = citaDelOriginal(traducida, articulo(dicho), { esFrase: false, publicado: 'La familia de Mirel Castrane pide respuestas' })
    expect(r?.cita).toContain('Mirel Castrane')
  })

  it('descarta la frase si el candado de menores la objeta, aunque el nombre esté publicado', () => {
    const r = citaDelOriginal(
      'The girl was killed on the road and nobody has been charged for it.',
      articulo('“The girl Mirel Castrane was killed on the road and nobody has been charged for it,” she said.'),
      { esFrase: false, publicado: 'Mirel Castrane' },
    )
    expect(r).toBeNull()
  })

  it('«And I’m» no es un nombre', () => {
    const r = citaDelOriginal(
      'The islanders voted for change. I am honored to represent the harbour.',
      articulo('“The islanders have voted for change. And I’m so honored to represent the harbour,” she said.'),
      persona,
    )
    expect(r?.cita).toBe('The islanders have voted for change. And I’m so honored to represent the harbour.')
  })
})

describe('citaDelOriginal — una oración del artículo («Artículo original»)', () => {
  const texto = articulo('Criminal networks are already present in a third of the river districts, and smuggling now works as one system.')

  it('copia la oración del periodista', () => {
    const r = citaDelOriginal('Criminal networks are already present in one third of river districts, and smuggling works as a single system.', texto, frase)
    expect(r?.cita).toBe('Criminal networks are already present in a third of the river districts, and smuggling now works as one system.')
  })

  it('exige más parecido que con lo dicho por alguien', () => {
    const algo = 'Criminal networks threaten the river districts and their schools, farms and clinics.'
    const p = parecido(algo, 'Criminal networks are already present in a third of the river districts, and smuggling now works as one system.')
    expect(p).toBeGreaterThanOrEqual(PARECIDO_MINIMO)
    expect(p).toBeLessThan(PARECIDO_MINIMO_FRASE)
    expect(citaDelOriginal(algo, texto, frase)).toBeNull()
  })

  it('reconoce la marca en los dos idiomas, y que un nombre no lo es', () => {
    expect(esFraseDelArticulo('Artículo original')).toBe(true)
    expect(esFraseDelArticulo(' original article ')).toBe(true)
    expect(esFraseDelArticulo(null)).toBe(true)
    expect(esFraseDelArticulo('Lena Ostrand, vocera')).toBe(false)
  })
})

describe('estaEnIngles', () => {
  it('distingue inglés, español y portugués', () => {
    expect(estaEnIngles(RELLENO)).toBe(true)
    expect(estaEnIngles('El consejo del valle se reunió el martes para hablar del camino que la empresa abrió en los cerros. '.repeat(4))).toBe(false)
    expect(estaEnIngles('O conselho do vale se reuniu na terça para falar da estrada que a empresa abriu nos morros. '.repeat(4))).toBe(false)
  })

  it('un texto muy corto no alcanza para saberlo', () => {
    expect(estaEnIngles('The council of the valley met on Tuesday.')).toBe(false)
  })
})

describe('citaDelOriginal — un artículo hostil no traba el servidor', () => {
  it.each([
    ['comillas simples sin cerrar', ` '${'A'}bc`.repeat(12_000)],
    ['comillas dobles sin cerrar', '"abc '.repeat(12_000)],
    ['mayúsculas y puntos', 'A.B. '.repeat(12_000)],
    ['espacios', `the ${' '.repeat(50_000)} of`],
  ])('%s', (_n, ruido) => {
    const t0 = Date.now()
    citaDelOriginal('The harbour belongs to the fishing families and to nobody else.', `${RELLENO.repeat(200).slice(0, 5000)}\n${ruido}`, persona)
    expect(Date.now() - t0).toBeLessThan(2_000)
  })
})
