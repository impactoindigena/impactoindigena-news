# Impacto Indígena News

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)

Plataforma editorial que cubre a los pueblos indígenas como protagonistas activos: innovadores, titulares de derechos y constructores de futuro. Rastrea fuentes de noticias de siete regiones del mundo, evalúa su relevancia mediante inteligencia artificial y publica historias que importan a pueblos indígenas, territorios, liderazgo y desarrollo sostenible.

**Sitio en vivo:** [impactoindigena.news](https://impactoindigena.news) · **Fuentes rastreadas:** [/fuentes](https://impactoindigena.news/fuentes) · **API pública:** [/api/docs/openapi.json](https://impactoindigena.news/api/docs/openapi.json)

## Qué hace la plataforma

El núcleo es un pipeline editorial automático que corre sin intervención humana:

```
crawl → pre-assess → assess → select → publish
```

Cada etapa es un job programado. El crawler recoge artículos de feeds RSS y de búsquedas temáticas; un modelo pequeño descarta lo irrelevante; un modelo mayor puntúa relevancia de 1 a 10, resume, traduce y clasifica; el selector elige la tanda del día y el publicador la saca. **No hay compuerta humana antes de publicar** — la revisión editorial ocurre después, desde el panel de administración.

Alrededor de ese núcleo hay funcionalidad que el pipeline alimenta:

| Área | Qué incluye |
|---|---|
| **Sitio público** | Portada, historias, temas, búsqueda semántica, archivo, comparador de coberturas, glosario, mapa |
| **Guías temáticas** | Seis guías de fondo: pueblo mapuche, consulta previa (FPIC), pueblos indígenas de Chile, Convenio 169 país por país, jurisprudencia interamericana, Declaración de la ONU (UNDRIP) |
| **Incidencia internacional** | Agenda de eventos y casos de organismos internacionales, con ingesta automática (DOCIP, Corte IDH) |
| **Comunidades** | Espacios por pueblo, territorio o causa, con digest propio |
| **Distribución** | Newsletter, podcast con audio generado, feeds RSS, alertas por correo |
| **Redes sociales** | Seis canales con publicación automática y panel propio: Bluesky, Mastodon, Instagram, LinkedIn, X/Twitter y Facebook |
| **Datos abiertos** | Endpoint de datos agregados, widgets embebibles y API pública documentada |
| **Analítica propia** | Medición de visitas sin cookies ni terceros, con filtro de bots y retención acotada |

El programador in-process ejecuta **31 jobs** distintos, desde el pipeline hasta la renovación de tokens de redes sociales y la limpieza de datos por retención legal.

## Cómo se organiza la cobertura

Cada historia se ubica en **dos ejes independientes**: de qué trata y dónde ocurre. Una nota sobre una licitación pública en Temuco está a la vez en Economías y en Chile, sin duplicarse.

El **eje geográfico** es la barra superior del sitio, con cuatro verticales:

| Vertical | Alcance |
|---|---|
| **Wallmapu / Mapuche** | El pueblo mapuche y su territorio |
| **Chile Indígena** | Los diez pueblos reconocidos en Chile |
| **Latinoamérica** | Veinticuatro países de la región |
| **Mundo** | Las siete regiones que cubre el crawler |

El **eje temático** son las categorías bajo esa barra: Cambio Climático, Chile Intercultural, Cultura y Conocimientos Ancestrales, Derechos Indígenas, Economías Indígenas y Latinoamérica.

El país no lo decide el modelo. Un detector determinista lo resuelve en código, por capas de especificidad —institución, gentilicio, nombre del país, topónimo—, y solo cae al modelo lo que ese detector no alcanza. Ver `server/src/lib/country-detect.ts`.

## Tech Stack

- **Frontend:** Vite + React 18 + TypeScript + Tailwind CSS + react-helmet-async
- **Backend:** Express + TypeScript + LangChain + Claude (configurable: Azure OpenAI / OpenAI / OpenRouter); embeddings en Azure OpenAI
- **Database:** PostgreSQL + pgvector en AWS Lightsail (Prisma ORM)
- **Deployment:** AWS Lightsail São Paulo (backend) + Cloudflare Pages (frontend)
- **Storage:** Cloudflare R2 (imágenes, audio de podcast)
- **Email:** Brevo
- **CI/CD:** GitHub Actions

## Local Development

### Prerequisites

- Node.js 20.19+ (el repo fija la 22 en `.nvmrc`)
- PostgreSQL 15+ con extensión pgvector
- Clave de Anthropic, Azure OpenAI, OpenAI u OpenRouter (configurable vía `LLM_PROVIDER`)

### Setup

1. Clonar el repositorio:
   ```bash
   git clone https://github.com/Fundacion-KM/impactoindigena-news.git
   cd impactoindigena-news
   ```

2. Instalar dependencias:
   ```bash
   npm install --prefix client
   npm install --prefix server
   ```

3. Configurar base de datos:
   ```bash
   createdb impactoindigena_ai
   psql impactoindigena_ai -c 'CREATE EXTENSION IF NOT EXISTS vector;'
   ```

4. Configurar variables de entorno:
   ```bash
   cp server/.env.sample server/.env
   # Editar server/.env con DATABASE_URL, credenciales LLM, JWT_SECRET, etc.
   ```

5. Aplicar migraciones:
   ```bash
   npm run db:migrate:deploy --prefix server
   ```

   Usa `db:migrate:deploy`, que aplica las migraciones existentes. **No uses `db:migrate`**: ese script corre `prisma migrate dev`, que genera migraciones nuevas y puede reescribir el historial.

6. Iniciar servidores de desarrollo:
   ```bash
   # Terminal 1 — Frontend (localhost:5173)
   npm run dev --prefix client

   # Terminal 2 — Backend (localhost:3001)
   npm run dev --prefix server
   ```

7. Crear el primer usuario administrador (el script pide correo y contraseña por consola):
   ```bash
   cd server && npx tsx src/scripts/create-admin.ts
   ```

### Pruebas

```bash
npm run test --prefix server            # tests del backend
npm run test --prefix client -- --run   # tests del frontend
```

### Proveedor LLM

Configura `LLM_PROVIDER` en `server/.env`:

| Valor | Variables requeridas |
|-------|---------------------|
| `anthropic` | `ANTHROPIC_API_KEY`; opcionales `ANTHROPIC_MODEL_SMALL`, `ANTHROPIC_MODEL_MEDIUM`, `ANTHROPIC_MODEL_LARGE`. Es el proveedor del sitio en producción desde el 21-nov-2026. Solo mueve los modelos de chat: embeddings, imágenes y voz siguen en Azure, así que `AZURE_OPENAI_*` hace falta igual |
| `azure` | `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT_*` |
| `openai` (valor por defecto si no se define) | `OPENAI_API_KEY` |
| `openrouter` | `OPENROUTER_API_KEY` |

`server/.env.sample` documenta todas las variables, agrupadas por bloque y marcando cuáles son obligatorias.

## API pública

El backend expone una especificación OpenAPI generada desde los esquemas Zod:

```
https://impactoindigena.news/api/docs/openapi.json
```

Cubre los endpoints de lectura del sitio (portada, historias, temas, feed). Requieren autenticación las rutas bajo `/api/admin`. La página [/developers](https://impactoindigena.news/developers) documenta el uso previsto.

## Deployment

Desde el 26-nov-2026 el sitio corre en Cloudflare y AWS São Paulo. Antes corrió en Azure (mayo a noviembre de 2026) y en Render.

### Infraestructura

| Pieza | Dónde | Cómo se despliega |
|-------|-------|-------------------|
| Frontend | Cloudflare Pages | `deploy-cloudflare-frontend.yml` en cada push a `main` que toque `client/` o `shared/` |
| Reenvío a la API | Pages Functions (`client/functions/_middleware.ts`) | Va con el frontend: reenvía `/api/*`, `/stories/*`, sitemaps y feeds al backend con `X-Origin-Secret` |
| Backend API | AWS Lightsail, São Paulo (`fkm-app-sp`), Express con node-cron | El servidor revisa `main` cada 5 minutos, compila, reinicia y vuelve a la versión anterior si `/api/health` no responde |
| Base de datos | Lightsail PostgreSQL administrado (`fkm-db-sp`), privado, con pgvector | Manual: SQL por SSH desde el servidor |
| Imágenes y snapshot de portada | Cloudflare R2 | Los escribe el backend |
| LLM | Anthropic (`LLM_PROVIDER=anthropic`); embeddings en Azure OpenAI e imágenes en Azure AI Foundry | Variables de entorno |

El guion de despliegue del backend vive en el repositorio `Fundacion-KM/impactoindigena-org` (`scripts/aws/desplegar.sh`). Un commit que solo cambia archivos `.md` no recompila, y un despliegue fallido avisa por correo. Las variables del backend están en el servidor y en AWS Parameter Store, no en GitHub.

**Sin las claves `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID` en los secretos del repo, el flujo del frontend sale verde pero no publica:** deja el build como artefacto `voces-dist` y hay que publicarlo a mano con `wrangler pages deploy`. `vigilancia-despliegue.yml` avisa por correo cuando eso pasa.

Además, `ci.yml` corre tipos, tests y gitleaks en cada push y pull request.

### Variables de entorno del backend

El backend lee más de 160 variables de entorno. La referencia completa, con valores por defecto y bloques temáticos, está en **`server/.env.sample`**. Lo mínimo indispensable para que arranque:

| Variable | Descripción |
|----------|-------------|
| `DATABASE_URL` | Cadena de conexión PostgreSQL |
| `API_URL` | URL pública del backend (para links en correos) |
| `FRONTEND_URL` | URL del frontend, para CORS |
| `JWT_SECRET` | String aleatorio de 32+ caracteres |
| `LLM_PROVIDER` | `anthropic`, `azure`, `openai` u `openrouter` |
| `ANTHROPIC_API_KEY` | Clave de Claude, con `LLM_PROVIDER=anthropic` |
| `AZURE_OPENAI_ENDPOINT` / `AZURE_OPENAI_API_KEY` | Credenciales del recurso Azure OpenAI (embeddings) |
| `ORIGIN_SECRET` | Secreto compartido con la función de Pages |

Los bloques opcionales —redes sociales, R2, correo, agenda de incidencia, límites de concurrencia y de tasa— están documentados en `.env.sample` y desactivan su funcionalidad si faltan, sin impedir el arranque.

### Notas de arquitectura

- **Migraciones:** el despliegue **no** corre `prisma migrate deploy`. Las migraciones se aplican a mano en la base de producción antes del push que las requiera. Ver `.context/database-migrations.md`.
- **Jobs cron:** corren in-process vía node-cron. No se necesita un worker separado. El programador lee su registro al arrancar, así que un job nuevo exige reiniciar el backend.
- **Shutdown graceful:** maneja `SIGTERM` drenando tareas LLM en vuelo antes de desconectarse.
- **Prerendering:** el build del frontend usa `@prerenderer/rollup-plugin` con Chrome headless y corre en el runner de GitHub.
- **Health check:** `GET /api/health` verifica conectividad con la base y responde desde internet a través de la función de Pages.

### Primer deploy

```bash
# 1. Aplicar migraciones a la base de producción (desde fkm-app-sp, con las variables de ~/apps/news.env)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f server/prisma/migrations/<carpeta>/migration.sql

# 2. Crear el primer usuario admin (en el servidor, dentro de ~/apps/news/server)
npx tsx src/scripts/create-admin.ts

# 3. Verificar que el backend responde y llega a la base
curl -s https://impactoindigena.news/api/health
# Respuesta esperada: {"status":"ok","database":"connected",...}
```

## Project Structure

```
impactoindigena-news/
├── client/          # React frontend (Vite + TypeScript + Tailwind)
├── server/          # Express backend (Prisma + LangChain; Claude y Azure OpenAI)
├── shared/          # Tipos y constantes compartidos
├── .specs/          # Especificaciones de comportamiento (Allium) — qué garantiza el sistema
├── .context/        # Documentación de implementación (un archivo por subsistema) — cómo está construido
├── .plans/          # Planes de desarrollo activos
│   └── completed/   # Planes completados (archivo)
├── .github/
│   └── workflows/   # CI/CD: ci.yml + deploy-cloudflare-frontend.yml + vigilancia-despliegue.yml
├── CONTRIBUTING.md
├── SECURITY.md
├── DESIGN.md        # Sistema de diseño: tipografía, color, espaciado
├── LICENSE
└── README.md
```

Dos directorios merecen explicación porque son el grueso de la documentación:

- **`.specs/`** contiene especificaciones de comportamiento en Allium. Definen reglas de dominio, entidades e invariantes. Son la fuente autoritativa sobre **qué garantiza** el sistema.
- **`.context/`** documenta la implementación de cada subsistema: pipeline, extracción, análisis LLM, autenticación, redes sociales, accesibilidad, SEO, migraciones. Léelo antes de modificar un subsistema. El índice completo está en `.context/README.md`.

## Contributing

Contributions are welcome. Ver [CONTRIBUTING.md](CONTRIBUTING.md) para el flujo de trabajo, cómo levantar el entorno y el acuerdo de contribución.

Para reportar una vulnerabilidad de seguridad, ver [SECURITY.md](SECURITY.md) — no abras un issue público.

## Stewardship

Impacto Indígena News es un programa y un bien público de la [Fundación KM](https://fundacionkm.org), organización sin fines de lucro con sede en Temuco, La Araucanía. La Fundación es la responsable del sitio y la titular de la adaptación del código. Para colaborar o proponer una alianza, escribe a [contacto@fundacionkm.org](mailto:contacto@fundacionkm.org).

## License

This project is licensed under the [GNU Affero General Public License v3.0](LICENSE). El código original es [Actually Relevant](https://github.com/OdinMB/actually-relevant), de Odin Mühlenbein; la adaptación es de la Fundación KM.
