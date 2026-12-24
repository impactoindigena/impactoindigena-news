/**
 * Avisos del medio a sus lectores dentro del boletín, por fecha.
 *
 * Por qué existe: la Política de Privacidad promete informar los cambios
 * sustanciales «por los canales del sitio», y el boletín es uno. Pero las
 * ediciones del jueves y del lunes se crean, se arman y se envían en una sola
 * corrida (`jobs/sendNewsletter.ts`, `jobs/sendWeeklyNewsletter.ts`): no hay un
 * momento para pegar un párrafo a mano en el panel. El aviso del traslado a
 * São Paulo (26-nov-2026) se planeó así, y ninguna de las siete ediciones
 * siguientes (30-nov a 21-dic) lo llevó.
 *
 * Cada aviso sale en las ediciones que se arman entre `desde` y `hasta`, las dos
 * fechas incluidas, en hora de Chile. Un aviso vencido no se borra: queda como
 * registro de qué se informó y cuándo.
 */
export interface AvisoBoletin {
  /** Primer día en que sale, AAAA-MM-DD, hora de Chile. */
  desde: string
  /** Último día en que sale, AAAA-MM-DD, hora de Chile. */
  hasta: string
  titulo: string
  texto: string
  enlace: { texto: string; url: string }
}

export const AVISOS_BOLETIN: AvisoBoletin[] = [
  {
    // Semanal del lunes 28-dic-2026. El traslado fue el 23 en la noche. El martes
    // cubre una corrida repetida; la edición del jueves 31 ya no lo lleva.
    desde: '2026-12-28',
    hasta: '2026-12-29',
    titulo: 'Tus datos están otra vez en Chile',
    texto:
      'El 23 de diciembre, la base de datos y el servidor de Impacto Indígena News volvieron a Chile. '
      + 'Desde el 26 de noviembre estaban en São Paulo, Brasil, mientras Amazon Web Services abría su región en Chile. '
      + 'La copia que queda en Brasil se borra a más tardar el 15 de enero. '
      + 'No cambia qué datos guardamos, para qué los usamos ni tus derechos.',
    enlace: { texto: 'Leer la Política de Privacidad', url: 'https://impactoindigena.news/privacy' },
  },
]

// «en-CA» escribe AAAA-MM-DD, que se compara como texto.
const DIA_EN_CHILE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit',
})

/** Los avisos que corresponden a una edición armada en `cuando`. */
export function avisosVigentes(cuando: Date = new Date(), avisos: AvisoBoletin[] = AVISOS_BOLETIN): AvisoBoletin[] {
  const dia = DIA_EN_CHILE.format(cuando)
  return avisos.filter((a) => a.desde <= dia && dia <= a.hasta)
}
