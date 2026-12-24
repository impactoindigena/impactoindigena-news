import { describe, it, expect, vi, afterEach } from 'vitest'

// C85, 24-dic-2026. El correo escribe las cifras con puntos («2.000.000») y es
// natural copiarlas así a la variable: con `parseInt` quedaba en 2 y el piso
// desaparecía sin que nada lo dijera.
describe('LLM_TOKENS_ANOMALY_MIN', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  async function pisoCon(valor: string): Promise<number> {
    vi.stubEnv('LLM_TOKENS_ANOMALY_MIN', valor)
    vi.resetModules()
    return (await import('./config.js')).config.runMetrics.tokensAnomalyMin
  }

  it.each([
    ['', 2_000_000],
    ['2.000.000', 2_000_000],
    ['mucho', 2_000_000],
    ['-5', 2_000_000],
    ['3000000', 3_000_000],
    ['0', 0],
  ])('con «%s» el piso es %i', async (valor, piso) => {
    await expect(pisoCon(valor)).resolves.toBe(piso)
  })
})
