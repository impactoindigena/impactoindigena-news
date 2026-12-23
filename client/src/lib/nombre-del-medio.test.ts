import { describe, it, expect } from 'vitest'
import { nombreDelMedio } from './nombre-del-medio'

const fuente = (title: string, displayTitle: string | null = null) =>
  ({ id: 'f', title, displayTitle, issue: null }) as unknown as Parameters<typeof nombreDelMedio>[0]['feed']

// La fuente de la búsqueda, con los dos nombres que tiene en la base.
const busqueda = fuente('Google News — Búsqueda Indígena', 'Google News')

describe('nombreDelMedio', () => {
  it('una nota que llegó por Google News lleva el nombre de su medio', () => {
    expect(nombreDelMedio({ sourceUrl: 'https://www.elpais.com/america/nota', feed: busqueda })).toBe('El País')
    expect(nombreDelMedio({ sourceUrl: 'https://www.aol.com/articles/nota', feed: busqueda })).toBe('aol.com')
  })

  it('la reconoce aunque en el panel le cambien el nombre visible', () => {
    const renombrada = fuente('Google News — Búsqueda Indígena', 'Búsqueda')
    expect(nombreDelMedio({ sourceUrl: 'https://www.elpais.com/america/nota', feed: renombrada })).toBe('El País')
    expect(nombreDelMedio({ sourceUrl: 'https://www.elpais.com/america/nota', feed: fuente('Google News') })).toBe('El País')
  })

  it('si nunca se supo la dirección real, no inventa un medio', () => {
    expect(nombreDelMedio({ sourceUrl: 'https://news.google.com/rss/articles/abc', feed: busqueda })).toBe('Google News')
  })

  it('una fuente directa conserva su nombre, que está mejor escrito que el dominio', () => {
    expect(nombreDelMedio({ sourceUrl: 'https://ictnews.org/news/nota', feed: fuente('Indian Country Today') })).toBe('Indian Country Today')
    expect(nombreDelMedio({ sourceUrl: 'https://www.hrw.org/news/nota', feed: fuente('HRW – Noticias', 'Human Rights Watch') })).toBe('Human Rights Watch')
  })
})
