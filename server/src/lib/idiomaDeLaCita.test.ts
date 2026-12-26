import { describe, it, expect } from 'vitest'
import { citaSinTraducir, pareceOtroIdioma, traduccionSirve } from './idiomaDeLaCita.js'

const ARTICULO_EN =
  'The council said on Tuesday that the new law was passed without the consent of the communities who live on the river. ' +
  'Tribal gaming saves lives, one of the leaders told the reporters, and it is the only income that they have at this time of the year. ' +
  'At the end of the meeting a woman from the south read a poem: La selva habla en voz de mujer.'
const ARTICULO_PT =
  'A comunidade foi ouvida pela primeira vez em uma reunião com os representantes do governo, que não quiseram falar com a imprensa. ' +
  '"O sistema cala, a floresta grita", disse uma das lideranças durante o encontro. As famílias dizem que ainda não receberam nenhuma resposta sobre as terras.'
const ARTICULO_ES =
  'La comunidad fue escuchada por primera vez en una reunión con los representantes del gobierno, que no quisieron hablar con la prensa. ' +
  'Vida o muerte, dijo una de las dirigentas durante el encuentro. Las familias dicen que todavía no reciben una respuesta sobre sus tierras.'

describe('pareceOtroIdioma', () => {
  it.each([
    ['inglés', 'We have always understood that water is sacred.'],
    ['inglés, corta', 'Women need this help'],
    ['portugués', 'Não tenho a menor dúvida de que existe dano ambiental'],
    ['portugués, sin tildes propias', 'Combater a malária passa por combater o garimpo ilegal, sobretudo em Terras Indígenas.'],
    ['francés', 'Nous sommes ici pour défendre les droits des peuples et la terre de nos ancêtres'],
    ['español con la mitad en inglés', "Los Gitxaała sostienen que 'live legal issues remain for the Supreme Court to decide' aunque la ley sea derogada"],
  ])('%s', (_, cita) => expect(pareceOtroIdioma(cita)).toBe(true))

  it.each([
    'No dejaremos nuestra tierra.',
    'Vida o muerte',
    'Estamos arriesgando la vida',
    // Tiene «le», «que» y «se», que también son francés.
    'Facundo siempre aceptó y asumió ser de la RAM, le guste a quien le guste o le disguste a quien le disguste',
    // Nombres propios en otro idioma dentro de una cita en español.
    'El First Nations Leadership Council y São Paulo firmaron el acuerdo con la Conceição',
    '',
  ])('español: %s', (cita) => expect(pareceOtroIdioma(cita)).toBe(false))
})

describe('citaSinTraducir', () => {
  it('ve la cita corta que está letra por letra en un artículo de otro idioma', () => {
    expect(pareceOtroIdioma('Tribal gaming saves lives')).toBe(false)
    expect(citaSinTraducir('Tribal gaming saves lives', ARTICULO_EN)).toBe(true)
    expect(citaSinTraducir('O sistema cala, a floresta grita', ARTICULO_PT)).toBe(true)
  })

  it('no toca la cita corta en español', () => {
    expect(citaSinTraducir('Vida o muerte', ARTICULO_ES)).toBe(false)
    expect(citaSinTraducir('El juego tribal salva vidas', ARTICULO_EN)).toBe(false)
  })

  it('sin artículo decide solo por la cita, y sin cita no hay nada que traducir', () => {
    expect(citaSinTraducir('The land is all drought', null)).toBe(true)
    expect(citaSinTraducir('Tribal gaming saves lives', null)).toBe(false)
    expect(citaSinTraducir('', ARTICULO_EN)).toBe(false)
    expect(citaSinTraducir(null, ARTICULO_EN)).toBe(false)
  })
})

describe('traduccionSirve', () => {
  it('acepta la traducción al español', () => {
    expect(traduccionSirve('Tribal gaming saves lives', 'El juego tribal salva vidas')).toBe(true)
  })
  it('rechaza la copia, la vacía y la que vino en otro idioma', () => {
    expect(traduccionSirve('Tribal gaming saves lives', 'Tribal gaming saves lives.')).toBe(false)
    expect(traduccionSirve('Women need this help', 'Women need this help')).toBe(false)
    expect(traduccionSirve('Women need this help', '  ')).toBe(false)
    expect(traduccionSirve('Women need this help', undefined)).toBe(false)
    expect(traduccionSirve('Women need this help', 'As mulheres não têm essa ajuda')).toBe(false)
  })
  it('acepta que vuelva igual la que ya estaba en español', () => {
    expect(citaSinTraducir('La selva habla en voz de mujer', ARTICULO_EN)).toBe(true)
    expect(traduccionSirve('La selva habla en voz de mujer', 'La selva habla en voz de mujer')).toBe(true)
  })
})
