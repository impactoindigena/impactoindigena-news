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

describe('citaDelOriginal — lo que apareció al revisar las noticias ya publicadas', () => {
  // Dos palabras resaltadas con comillas simples bastaban para leer el artículo entero como si citara con ellas.
  const resaltados =
    'The plan known as ‘Harbour 2.0’ and the older ‘Harbour 1.0’ were both discussed, as was the ‘quiet clause’ of the ‘Pact’.'

  it('un resaltado entre comillas simples no hace pasar la narración por cita', () => {
    const r = citaDelOriginal(
      'It will change the use of the land and pass the harbour to the builders. The reform should think of the families without a home.',
      articulo(
        resaltados,
        '“The proposed ‘Harbour 2.0’ will not help the valley. It would change the use of the land and pass the harbour to the builders,” Ms. Ostrand said. “Instead, the reform should think of the families without a home. The old ‘colonies’ show it.”',
      ),
      persona,
    )
    expect(r?.cita).toBe(
      'It would change the use of the land and pass the harbour to the builders. Instead, the reform should think of the families without a home.',
    )
  })

  it('tampoco si la narración queda al final del tramo', () => {
    const r = citaDelOriginal(
      'It will pass the harbour of the fishing families to the builders of the city.',
      articulo(
        resaltados,
        '“The ‘Harbour 2.0’ plan and the ‘Harbour 3.0’ will pass the harbour of the fishing families to the builders of the city,” Ms. Ostrand said of the ‘colonies’.',
      ),
      persona,
    )
    expect(r?.cita).toBe(
      'The ‘Harbour 2.0’ plan and the ‘Harbour 3.0’ will pass the harbour of the fishing families to the builders of the city.',
    )
  })

  describe('quién habla, cuando el artículo cita a varias personas', () => {
    const traducida = 'The merging of the maps will help the government to protect the families of the harbour and their land.'
    const deOtra = '“So to this day the government has not protected the families of the harbour, their boats, their nets or their land,” said Mira Tolvane.'
    const quien = 'Lena Ostrand, ministra del valle de Morwen'

    it('NO pone en boca de una lo que dijo otra', () => {
      const con = articulo('Ms. Ostrand said the maps would be merged.', deOtra)
      expect(citaDelOriginal(traducida, con, { ...persona, quien })).toBeNull()
      expect(citaDelOriginal(traducida, con, { ...persona, quien: 'Mira Tolvane, dirigenta' })?.cita).toContain('So to this day')
    })

    it('tampoco si dice «she said» y su nombre no está cerca', () => {
      const lejos = deOtra.replace('said Mira Tolvane', 'she said at the launch')
      expect(citaDelOriginal(traducida, articulo('Ms. Ostrand said the maps would be merged.', RELLENO, RELLENO, RELLENO, lejos), { ...persona, quien })).toBeNull()
      expect(citaDelOriginal(traducida, articulo('Ms. Ostrand spoke at the launch.', lejos), { ...persona, quien })?.cita).toContain('So to this day')
    })

    it('si el parecido es alto, basta con que no se nombre a otra', () => {
      const igual = 'The merging of the maps will help the government protect the families of the harbour and their land.'
      const r = citaDelOriginal(traducida, articulo(RELLENO, RELLENO, RELLENO, `“${igual}”`, RELLENO, RELLENO, RELLENO), { ...persona, quien })
      expect(r?.cita).toBe(igual)
    })

    it('acepta si la nombra al lado, aunque también hable de otra persona', () => {
      const r = citaDelOriginal(
        traducida,
        articulo('Mr. Tolvane said no. “The merging of the maps will help the government protect the families and their land,” Sen. Lena Ostrand (Morwen) said.'),
        { ...persona, quien },
      )
      expect(r?.cita).toContain('The merging of the maps')
    })
  })

  it('lo que dijo alguien sí puede empezar con «It’s»', () => {
    const r = citaDelOriginal(
      'This is the opportunity for the young families of the harbour to tell their own story.',
      articulo('“It’s the chance for the young families of the harbour to tell their story,” said Lena Ostrand.'),
      persona,
    )
    expect(r?.cita).toBe('It’s the chance for the young families of the harbour to tell their story.')
  })

  it('NO deja una frase del artículo con la comilla sin cerrar', () => {
    const r = citaDelOriginal(
      'The elders taught that the harbour is not something that the families own alone, they are its guardians.',
      articulo('A reflection explains it: “The elders taught us that the harbour is not something that the families own alone. We are only its guardians for now. Those who come later will decide.”'),
      frase,
    )
    expect(r).toBeNull()
  })

  it('no parte «LinkedIn» como si fuera un subtítulo pegado', () => {
    const r = citaDelOriginal(
      'The families of the harbour use LinkedIn every week to sell the fish of the valley.',
      articulo('“The families of the harbour use LinkedIn each week to sell their fish across the valley,” said Lena Ostrand.'),
      persona,
    )
    expect(r?.cita).toBe('The families of the harbour use LinkedIn each week to sell their fish across the valley.')
  })

  it('quita el guion invisible de corte de línea', () => {
    const r = citaDelOriginal(
      'The rights of the fishing families do not remove the rights of the others in the valley.',
      articulo('“The rights of the fish\u00ADing families do not take away the rights of the others in the valley,” said Lena Ostrand.'),
      persona,
    )
    expect(r?.cita).toBe('The rights of the fishing families do not take away the rights of the others in the valley.')
  })

  it('NO deja un fragmento de cuatro palabras', () => {
    const r = citaDelOriginal(
      'They broke the code of research ethics.',
      articulo('Ms. Ostrand said that they broke the “code of harbour ethics” of the valley.'),
      persona,
    )
    expect(r).toBeNull()
  })

  it('separa el subtítulo que llega pegado a la frase', () => {
    const r = citaDelOriginal(
      'The findings suggest that the care of the harbour does not depend only on the protection of the government.',
      articulo('Community stewardshipThe findings suggest that the care of the harbour does not necessarily depend only on formal protection by the government.'),
      frase,
    )
    expect(r?.cita).toBe('The findings suggest that the care of the harbour does not necessarily depend only on formal protection by the government.')
  })

  it('NO copia letras rotas que ya vienen así en la página del medio', () => {
    const con = (nombre: string) =>
      citaDelOriginal(
        'Leaders of Morwen say the mine and the political pressure are above their land rights and their culture.',
        articulo(`${nombre} leaders say the mine and the political pressure are being placed above their land rights and their culture.`),
        frase,
      )
    expect(con('SÃ¡mwen')).toBeNull()
    expect(con('Sámwen')?.cita).toContain('Sámwen leaders say')
  })

  it('NO deja una frase que empieza con «she» sin que se sepa quién es', () => {
    const traducida = 'Lena Ostrand showed that the farming experience of the women was part of the evidence.'
    const conElla = articulo('She showed that the farming experience of the women was part of the evidence.')
    expect(citaDelOriginal(traducida, conElla, frase)).toBeNull()
    // Si la traducción ya empezaba igual, no se pierde nada.
    expect(citaDelOriginal('“She showed that the farming experience of women was a part of all the evidence.', conElla, frase)?.cita).toBe(
      'She showed that the farming experience of the women was part of the evidence.',
    )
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
