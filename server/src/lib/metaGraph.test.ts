import { describe, it, expect } from 'vitest'
import { META_GRAPH_VERSION } from './metaGraph.js'

describe('la versión de la Graph API de Meta', () => {
  it('tiene la forma que Meta reconoce: vNN.0', () => {
    // Con otra forma Meta no encuentra la ruta. Medido el 22-dic-2026 en
    // graph.facebook.com: `v27`, `27.0` y `v027.0` respondieron «Unknown path
    // components», igual que una versión que todavía no existe (`v28.0`).
    expect(META_GRAPH_VERSION).toMatch(/^v[1-9]\d{1,2}\.0$/)
  })

  it('no vuelve a la v21.0 ni a una anterior: Meta la retira el 21-ene-2027', () => {
    expect(Number(META_GRAPH_VERSION.slice(1))).toBeGreaterThanOrEqual(22)
  })
})
