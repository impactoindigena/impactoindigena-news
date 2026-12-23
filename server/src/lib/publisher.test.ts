import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { nombreDelMedio, publisherFromUrl } from './publisher.js'

// KEEP IN SYNC: mirror of client/src/lib/publisher.test.ts (the function has
// twin copies in shared/utils/publisher.ts and server/src/lib/publisher.ts).

describe('publisherFromUrl', () => {
  it('maps well-known outlets to curated names', () => {
    expect(publisherFromUrl('https://www.elpais.com/chile/articulo', 'Google News')).toBe('El País')
    expect(publisherFromUrl('https://es.mongabay.com/2026/01/nota/', 'Google News')).toBe('Mongabay')
    expect(publisherFromUrl('https://news.un.org/es/story/2026/06/1', 'Google News')).toBe('Noticias ONU')
  })

  it('falls back to the cleaned hostname for unmapped domains', () => {
    expect(publisherFromUrl('https://www.diarioaustral.cl/nota/123', 'Google News')).toBe('diarioaustral.cl')
    expect(publisherFromUrl('https://prensa-regional.pe/x', 'Google News')).toBe('prensa-regional.pe')
  })

  it('never returns "Google News"-derived hostnames — falls back to feed name', () => {
    expect(publisherFromUrl('https://news.google.com/rss/articles/abc', 'Google News')).toBe('Google News')
    expect(publisherFromUrl('https://www.google.com/url?q=x', 'Google News')).toBe('Google News')
  })

  it('uses the feed name when the URL is missing or invalid', () => {
    expect(publisherFromUrl(null, 'El Mostrador')).toBe('El Mostrador')
    expect(publisherFromUrl(undefined, 'El Mostrador')).toBe('El Mostrador')
    expect(publisherFromUrl('no-es-una-url', 'El Mostrador')).toBe('El Mostrador')
    expect(publisherFromUrl('', 'El Mostrador')).toBe('El Mostrador')
  })

  it('returns empty string when there is neither URL nor feed name', () => {
    expect(publisherFromUrl(null, null)).toBe('')
    expect(publisherFromUrl('::malformed::', undefined)).toBe('')
  })

  it('keeps normal feeds intact (non-Google sources resolve to their own outlet)', () => {
    // A normal RSS feed story: sourceUrl is the outlet itself, so derivation
    // agrees with (or improves on) the feed name.
    expect(publisherFromUrl('https://www.theguardian.com/world/x', 'The Guardian')).toBe('The Guardian')
  })
})

describe('nombreDelMedio', () => {
  const fuente = (title: string, displayTitle: string | null = null) => ({ title, displayTitle })
  // La fuente de la búsqueda, con los dos nombres que tiene en la base.
  const busqueda = fuente('Google News — Búsqueda Indígena', 'Google News')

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

  it('sin fuente no falla', () => {
    expect(nombreDelMedio({ sourceUrl: 'https://www.elpais.com/america/nota', feed: null })).toBe('')
    expect(nombreDelMedio({ sourceUrl: null })).toBe('')
  })
})

describe('las dos copias', () => {
  it('son el mismo archivo: el servidor no puede importar desde shared/', () => {
    const raiz = path.resolve(import.meta.dirname, '../../..')
    const servidor = readFileSync(path.join(raiz, 'server/src/lib/publisher.ts'), 'utf8')
    const compartida = readFileSync(path.join(raiz, 'shared/utils/publisher.ts'), 'utf8')
    expect(servidor).toBe(compartida)
  })
})
