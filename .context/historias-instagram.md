# Historias de Instagram desde un boletín

Una pantalla vertical (1080×1920) por noticia de una edición del boletín, para que se
publiquen como historias. **No publica nada ni escribe en la base**: deja imágenes y un CSV
en una carpeta. Pedido del director el 7-dic-2026.

> Es el [carrusel de una noticia](story-carousel.md) reducido a una pantalla, con las
> mismas reglas. Esa decisión (25-oct-2026) manda acá: **el texto sale del artículo
> original, nunca del resumen** que escribe la IA de Voces. El boletín no sirve de fuente
> de texto: su «¿Por qué es importante?» es ese resumen. Del boletín solo sale **qué
> noticias** van.

## Cómo se corre

```bash
LLM_PROVIDER=anthropic npx tsx src/scripts/historias-boletin.ts \
  --salida <carpeta> [--boletin <id>] [--solo 1,5,9] [--originales <carpeta>]
```

Desde `server/`. Sin `--boletin` toma la edición más reciente del archivo público.

- **Lee por la API pública** (`/api/newsletters`, `/api/newsletters/:id`, `/api/stories/:slug`):
  funciona desde el Mac, que no llega a la base de producción. Variable `HISTORIAS_API` para
  apuntar a otra.
- **`LLM_PROVIDER=anthropic` hay que pasarlo a mano.** `config.ts` no carga el `.env` y su
  valor por defecto es `openai`, cuyo modelo rechaza la salida estructurada con
  `reasoning_effort` (400). Producción usa Claude Haiku 5.5 (decisión del director,
  21-nov-2026).
- **`--originales`** guarda el texto extraído de cada nota, para revisar la historia contra
  él. Son textos de los medios: es carpeta de trabajo, no se entrega.
- **`--ajustes <archivo.json>`**: lo que decidió quien revisó cada historia contra su original,
  un objeto por número de nota: `autor` (la firma verificada en la página, o `null` para
  dejarla sin autor), `correcciones` (instrucciones al modelo sobre lo que el original dice),
  `esOpinion`, `sinFoto`. Todo pasa igual por los candados.
- Salida: `historia-NN-<slug>.jpg`, `historias.csv` (titular, texto, medio, enlaces, motivo si
  no salió, si hubo ajuste de revisión), `hoja-de-contacto.jpg`.

## Qué hace, en orden

1. Lee el HTML del boletín y saca las notas **que contiene** (`h2` con el enlace al original
   y el de la ficha). Ojo: `selectedStoryIds` puede traer más notas que el HTML.
2. Por cada una, la ficha pública (título y autor originales, medio, tema, imagen guardada,
   `independenceNotice`) y el artículo original (`extractContent`, el mismo extractor del
   rastreador: respeta robots.txt).
3. `armarHistoria` (`services/historiaInstagram.ts`): atribución (`atribucionDeDatos`,
   la misma regla del carrusel) → prompt (`prompts/historia-instagram.ts`) → modelo →
   limpieza (firma, etiquetas sobre personas) → **candados** (`revisarCarrusel`: cita,
   identidad, pueblo, cifra y, desde el 18-dic-2026, agencia: la lámina no abre con el medio) → dibujo (`renderHistoria`) → candado de espacio.
4. Cualquier aviso rechaza el intento y **se reintenta hasta 3 veces con el motivo en el
   prompt** (`<CORRECCIONES>`). Si ninguno pasa, la nota **no sale** y el CSV dice por qué.
   Una instrucción al modelo es blanda: lo que decide es el código.

## Lo propio de una historia

- **Zonas libres.** Instagram tapa con su interfaz una franja arriba y otra abajo; Meta pide
  dejar ~250 px de los 1920. Todo se dibuja entre y=250 e y=1670, y el hueco de abajo queda
  limpio para el sticker de enlace (la API de publicación no pone stickers: lo agrega quien
  la sube).
- **Mismas reglas del carrusel:** la foto es del medio o no hay foto, con «Foto: <medio>»; el
  texto no cede ni una línea por la foto; nada se recorta en silencio (un texto que no cabe
  vuelve como aviso `espacio`); la línea de IA va dibujada por el código; fuente, título y
  autor del original (art. 71 B de la Ley 17.336) en el pie.
- **Aviso de independencia (regla 2).** El sitio lo calcula al leer la ficha
  (`independenceNotice`), así que se obtiene sin la base y se dibuja con `fraseDelAviso`, en
  un hueco de tres líneas del pie.
- **Columnas de opinión.** Una columna no se presenta como noticia. `esColumnaDeOpinion` la
  detecta por la sección en la URL (`/opinion/`, `/columnas/`…) o por una firma de sección
  («ICT Opinion»). Entonces: píldora «OPINIÓN» en vez del tema, firma «Opinión publicada
  por <medio>» (no «Reporteó»), el prompt exige atribuir todo al autor, y la firma de
  sección no se pone como autor. No es un clasificador: una columna sin esas señales pasa
  por nota.
- **Glifos que DM Sans no tiene** (medido el 7-dic-2026): ʻokina U+02BB, apóstrofo modificador
  U+02BC (guaraní, lenguas mayas), saltillo U+A78C, ʔ, ɨ, ʉ, ḥ ṭ ẓ. Salían como cuadro
  vacío («Hawai▯i»). `paraDibujar` sustituye lo que tiene equivalente tipográfico estándar
  (ʻ→‘, ʼ→’); lo que no, **no se cambia por otra letra** (alteraría la ortografía de una
  lengua): sale como aviso y la nota no se da por buena. Los macrones maoríes, la ñ y las
  vocales nasales sí están.

## La revisión contra el original no es opcional

Medido el 7-dic-2026 sobre las 25 historias de la primera corrida, que **pasaron todos los
candados**: al leerlas contra su original, **14 tenían un defecto de texto que los candados no ven** (algunos leves, como un «inicial» omitido; otros de fondo, como una frase atribuida a quien no la dijo), **dos tenían la firma del autor equivocada** y una llevaba por foto el logotipo del sitio.
Con los ajustes de arriba se repitieron y se volvieron a leer; la entrega sale de esas lecturas.

| Clase de defecto | Ejemplo real |
|---|---|
| Afirmación inventada que enlaza dos cosas del original | «dio a Davids una voz clave»; «vocera» por «coordinadora de proyectos de salud»; «Edmonton», que el artículo no nombra |
| Frase atribuida a quien no la dijo | una frase de un vicepresidente de la Nación Citizen Potawatomi puesta en boca de la representante Davids |
| Atribución a nivel equivocado | la advertencia de un columnista presentada como del medio; una nota que viene del comunicado de un Ministerio dada como hecho |
| Cifra comparada sin su salvedad | 401 contra 700 madrigueras sin decir que el muestreo fue distinto y que el medio no sabe si hay caída |
| Fecha pegada al hecho equivocado | «los ataques del 9 de noviembre»: el 9 fue el día en que la CIDH los condenó |
| Idioma | titular en portugués (`vistoria`), «vistoría» inventado al corregirlo |
| Ejemplos convertidos en lista | «pueblos como los Nukak, Inga y…» sin el «como» |

El modelo **también introduce errores al corregir**: seis notas necesitaron tres vueltas y una, cuatro.
**Una historia que no se leyó contra su original no se publica.** El verificador mecánico
(cifras, nombres propios y frases ausentes del original) sirve de primera criba y no
reemplaza esa lectura.

### Lo que el sistema trae mal y la historia heredó

- **El autor de la ficha no siempre es la firma.** `sourceAuthor` toma el metadato de la
  página, que en sitios WordPress es la cuenta del CMS, no quien firma: Mongabay daba a
  «Latoya Abulu» (la firma visible era Liz Kimbrough), Mapuche Diario a «Patricio Igor
  Melillanca» (firmaba Álvaro Millalén), otra nota a «Mongabay Editor». El mismo
  `atribucionDe` alimenta el carrusel del panel, así que **allí también se firma mal**: no
  corregido (ver pendientes del informe). Para las historias, `--ajustes autor` pone la firma
  verificada en la página.
- **La og:image del medio puede ser un logotipo.** La nota de finance.yahoo.com ofrecía como
  «foto» la «C» desenfocada del logotipo de CNW Group (el servicio de comunicados), ampliada
  de una imagen diminuta. Desde el 22-dic-2026 un logo así se descarta solo
  (`lib/pareceLogo.ts`, ver `story-carousel.md`); `sinFoto` queda para los que se le escapan,
  como un logo puesto sobre una foto.
- **La foto cae si el texto no deja sitio** (regla heredada del carrusel: el texto no cede por
  la foto). En la primera corrida 7 de 25 salieron sin ella: 2 porque el medio no ofrece
  ninguna imagen (FILAC, zonazero.cl), 1 por el logotipo, y **4 porque sí había foto y el
  titular de cuatro líneas más un texto largo no dejaban los 380 px del marco**. Se arreglan
  pidiendo, en `correcciones`, un titular de máximo 9 palabras y un texto de máximo 22. Con
  eso quedan 22 de 25 con foto; el modelo no respeta el largo a la primera, y en una nota
  hicieron falta dos vueltas más.
- **La píldora de tema es la de la ficha**, no la de la historia: una nota de tres países
  sobre agua lleva «MUJERES INDÍGENAS» porque la plataforma la clasificó así.
- **Aviso de independencia (regla 2): ninguna de las 26 lo llevó.** Con la lista de clientes
  vacía en el panel no hay nada que avisar; si el director la carga, el script lo dibuja solo.

## Costo

Haiku 5.5, US$0,10 / 0,50 por millón de tokens de entrada / salida (`config.llm.pricesPerMillionUsd`).
Cada intento manda el original (hasta `STORY_CAROUSEL_MAX_SOURCE_CHARS`, 15.000). Dibujar no
usa IA. Medido el 7-dic-2026: la corrida de 26 notas gastó 171.741 tokens de entrada y 8.717
de salida (≈ US$0,02); las repeticiones de revisión, otros ≈ 230.000 de entrada y 11.000 de
salida. El costo es despreciable: **lo caro es leer cada historia contra su original**.

## Lo que NO resuelve

- **Los candados miran dígitos, citas, pueblos e identidad.** No ven un hecho pegado al
  sujeto equivocado, ni una cifra escrita en palabras («tres años»), ni un titular más ancho
  que el texto. **Una historia que pasó los candados no está verificada**: hay que leerla
  contra el original antes de publicar. Para eso sirve `--originales`.
- **No publica.** Subir a Instagram con `media_type: STORIES` no está hecho: hoy
  `lib/instagram.ts` solo publica `IMAGE` y `CAROUSEL`. Ver «Siguiente paso».
- **La extracción puede fallar** (p. ej. Poder360 responde 403): la nota queda sin historia,
  dicho en el CSV, antes que armarla desde un resumen.

## Siguiente paso (no hecho)

Un botón en el detalle del boletín (`/admin/newsletters/:id`) que llame a `armarHistoria`
leyendo la noticia de la base (`story.sourceContent`, `story.feed`, `avisoParaPublicar`) y
devuelva el ZIP, como ya hace el carrusel. Es lo que lo vuelve semanal; requiere desplegar.

## Archivos

| Archivo | Rol |
|---|---|
| `server/src/scripts/historias-boletin.ts` | El script: boletín → fichas → originales → historias, CSV y hoja de contacto |
| `server/src/services/historiaInstagram.ts` | `armarHistoria`: redacta, revisa, reintenta y dibuja; `esColumnaDeOpinion` |
| `server/src/lib/historiaRender.ts` | La pantalla 1080×1920; `paraDibujar` (glifos) |
| `server/src/prompts/historia-instagram.ts` | El prompt de una pantalla; usa `BLOQUE_FIDELIDAD` y `BLOQUE_LENGUAJE` del carrusel |
| `server/src/prompts/story-carousel.ts` | Exporta `BLOQUE_FIDELIDAD` y `BLOQUE_LENGUAJE` (extraídos sin cambiar una letra: el hash del prompt del carrusel quedó idéntico) |
| `server/src/services/storyCarousel.ts` | `atribucionDeDatos` (la atribución sin base) y los helpers de limpieza, ahora exportados |
| `server/src/lib/storyCarouselRender.ts` | `medir`, `dibujarLineas`, `cargarFoto`, `dibujarFotoEnmarcada`, `avisoDeEspacio` exportados |
| `server/src/schemas/llm.ts` | `historiaInstagramSchema` |

## Modificar

- **Una regla de fidelidad o de lenguaje** → `BLOQUE_FIDELIDAD` / `BLOQUE_LENGUAJE` en
  `prompts/story-carousel.ts`: cambia el carrusel y las historias a la vez, a propósito.
- **Otra regla binaria** → `storyCarouselGuards.ts` + su test; las historias la heredan.
- **Diagramación** → `historiaRender.ts`. No bajar `MAX_TITULO` / `MAX_TEXTO` para hacerle
  sitio a la foto; si se cambia el marco (`MARCO_MIN`, `MARCO_MAX`), volver a medir con
  historias reales.
- **Otra señal de columna de opinión** → `RUTA_DE_OPINION` en `historiaInstagram.ts`, con test.
