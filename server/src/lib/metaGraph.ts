/**
 * La versión de la Graph API de Meta que piden Instagram y Facebook.
 *
 * Una sola constante para los dos canales: Meta retira cada versión en una fecha
 * fija y las dos librerías tienen que moverse juntas. Hasta el 22-dic-2026 eran
 * dos constantes iguales, una por archivo, y nada impedía subir una sola.
 *
 * No es una variable de entorno, a propósito. Cambiar de versión es cambiar el
 * contrato con Meta: se lee, se prueba y se despliega como código. Con una
 * variable, el servidor podría quedar pidiendo una versión que el repositorio no
 * dice.
 *
 * QUÉ PASA SI NADIE LA SUBE. Meta no corta las llamadas a una versión retirada:
 * las contesta con la más antigua que le queda. Medido el 22-dic-2026 en
 * graph.facebook.com: pedir la v20.0, ya retirada, respondió como v21.0. El sitio
 * seguiría publicando, pero con los cambios de una versión que nadie leyó, y
 * volvería a pasar en cada retiro. Fijar la más nueva da el plazo más largo sin
 * sorpresas.
 *
 * ESTADO, según el changelog de Graph API leído el 22-dic-2026:
 *   v27.0 · publicada el 4-nov-2026 · retiro todavía sin fecha («TBD»)
 *   v21.0 · la anterior de este sitio · se retira el 21-ene-2027
 * Las cinco versiones que ya tienen fecha de retiro duran entre 27 y 30 meses.
 *
 * AL SUBIRLA, leer el changelog de cada versión intermedia buscando lo que este
 * sitio le pide a Meta con versión, que son seis llamadas:
 *   Instagram (graph.instagram.com)
 *     POST /{ig-user-id}/media          image_url, is_carousel_item, media_type, children, caption
 *     POST /{ig-user-id}/media_publish  creation_id
 *     GET  /{ig-media-id}               fields=permalink · fields=like_count,comments_count
 *   Facebook (graph.facebook.com)
 *     GET  /debug_token                 input_token
 *     POST /{page-id}/feed              message, link
 *     GET  /{post-id}                   fields=likes.summary(true),comments.summary(true),shares
 * Sin versión van `/refresh_access_token` y `/me`, de Instagram: subirla no las
 * toca. Las pruebas de `instagram.test.ts` y `facebook.test.ts` fijan las dos
 * cosas.
 *
 * Changelog: https://developers.facebook.com/docs/graph-api/changelog
 */
export const META_GRAPH_VERSION = 'v27.0'
