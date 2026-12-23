# Public Website

This document covers the public site's routes, components, data flow, and issue content. Pages render inside `PublicLayout`. There is no `NAV_LINKS`: in `PublicLayout.tsx`, links are added according to where they appear. `ISSUE_LINKS` holds the eight topics in the bar; `VERTICAL_LINKS` and `VERTICAL_LINKS_MAS` hold the verticals (Wallmapu -> `/comunidad/mapuche`, Chile and the world regions); the footer uses `FOOTER_NAV` (about, methodology, comunidades, archivo, casos, alertas, voces), `FOOTER_GUIDES`, `FOOTER_LEGAL`, `FOOTER_DISTRIBUTE` and `FOOTER_CONNECT`.

## Routes

| Path | Component | Description |
|---|---|---|
| `/` | `HomePage` | Hero + latest stories per issue |
| `/stories/:slug` | `StoryPage` | Story detail with AI analysis |
| `/issues/:slug` | `IssuePage` | Issue description + paginated stories + evaluation criteria. The list follows the positivity slider, so it can hide stories |
| `/noticias` | `NewsDirectoryPage` | Directory of every published story, newest first, grouped by UTC day (the same day `dateFrom`/`dateTo` filter on). Filters in the URL: `?tema=` (any root issue; it includes its subsections and, for geographies, its countries), `?desde=`, `?hasta=`, `?page=`. Ignores the positivity slider. Only the unfiltered first page is indexable; filtered or paged views add `noindex, follow` with canonical `/noticias` |
| `/methodology` | `MethodologyPage` | Three-criteria framework explanation |
| `/about` | `AboutPage` | Mission and approach |
| `/imprint` | `ImprintPage` | Legal notice |
| `/feedback` | `FeedbackPage` (`pages/FeedbackPage.tsx`) | Contact: destination of the footer "Contacto" link (`FOOTER_CONNECT` in `PublicLayout.tsx`) |
| `/newsletter` | `NewsletterPage` | Inline subscribe form (reuses `SubscribeForm`) |

There is no `/contact` route or component: that path falls through to `NotFoundPage`.

All routes are registered in both `App.tsx` and `routes.ts` (for sitemap generation). Prerendered at build time: every path in `routes.ts` plus the issues, subsections and communities the build fetches from the API (`client/vite.config.ts`). Story pages are not prerendered: `/stories/*` is rewritten to `/api/og/story-html` (`client/functions/_middleware.ts`). Dynamic story routes are added to the sitemap via `generate-sitemap.ts`.

## Public API

- `GET /api/stories` — Paginated published stories. Response: `{ data, total, page, pageSize, totalPages }`; `page` defaults to 1, `pageSize` defaults to 25 (max 100; out of range returns 400). Filters: `issueSlug`; `search` (2-200 characters, stricter rate limit, switches to hybrid search); `emotionTags` (comma-separated list of `uplifting`, `calm`, `frustrating`, `scary`; a value outside that list returns 500; ignored when `search` is present); `dateFrom` / `dateTo` (`YYYY-MM-DD`; any other format returns 400). There is no `positivity` parameter: it is silently dropped.
- `GET /api/stories/:slug` — Single published story, looked up by its `slug` field, not by `id` (an id returns 404). If the slug is not found among published stories but belongs to a non-primary cluster member whose primary is published, it responds 302 to `/api/stories/<primary-slug>`; a non-primary member that is still published returns 200 with its own content. Also available: `GET /api/stories/:slug/related` and `GET /api/stories/:slug/cluster`.
- `GET /api/issues` — Root issues (`parentId` null), sorted by name, with their subsections nested in `children`. Each root issue has: `id`, `name`, `slug`, `description`, `intro`, `evaluationIntro`, `evaluationCriteria` (array of strings), `makeADifference` (array of `{ label, url }`), `parentId`, `sourceNames` (includes the sources of its subsections) and `children`. Each subsection has the same fields except `children`, with its own `sourceNames`. To list every issue, walk `children` too.
- `GET /api/issues/:slug` — Single issue by slug; same fields plus `parent` (`{ id, name, slug }`, null for a root issue). Each entry in `children` also carries `publishedStoryCount` (published stories assigned directly to that subsection).

API client: `client/src/lib/api.ts` (exports `publicApi` and `API_BASE`)
Hooks: `usePublicStories.ts`, `usePublicIssues.ts`

### RSS Feeds

Public RSS 2.0 feeds are available without authentication:

- `GET /api/feed` — Global feed of the 50 most recent published stories
- `GET /api/feed/:issueSlug` — Per-issue feed (e.g., `https://impactoindigena.news/api/feed/cambio-climatico`)
- `GET /api/feed/comunidad/:slug` — Per-community feed (e.g., `https://impactoindigena.news/api/feed/comunidad/mapuche`), registered before `/:issueSlug` in `feed.ts`

Feed items include: title, link to story page, AI-generated summary, publish date, and issue category. Responses use `Content-Type: application/rss+xml` with a 15-minute cache (`Cache-Control: public, max-age=900`).

**Discoverability:**
- Global RSS autodiscovery `<link>` tag is added via Helmet in `PublicLayout.tsx`
- Per-issue autodiscovery `<link>` tag is added via Helmet in `IssuePage.tsx`
- Visible RSS icon/link appears on each issue page header and in the footer Subscribe section
- All RSS hrefs use `API_BASE` (from `client/src/lib/api.ts`) so they resolve correctly in both dev (Vite proxy to `localhost:3001`) and production (Cloudflare Pages, whose function in `client/functions/_middleware.ts` forwards `/api/*` to the backend on AWS, so it is served on the same origin under `/api`)

**Key files:**
- `server/src/routes/public/feed.ts` — RSS feed route handler (uses `feed` npm package)
- `server/src/routes/public/index.ts` — Registers feed router at `/feed`
- `client/vite.config.ts` — Dev proxy for `/api` to `localhost:3001`

## La ficha con claves (30-oct-2026)

`GET /api/stories/:slug` trae `body` (`PublicStoryBody`, ver `story-pipeline.md`) o `null`; desde el
3-nov-2026 trae `null` también cuando nadie revisó el cuerpo (decisión C7). Con
cuerpo, `StoryPage` pinta `StoryBodyClaves` en lugar del resumen: bajada, «Qué pasó», «Por qué
importa a los pueblos», «Contexto», «Qué sigue» (omitido si está vacío) y el recuadro «¿Cómo hicimos
esta nota?», cuyo texto depende de `body.method` (`storyPage.body.method.*` en `es.json`/`en.json`)
y dice la verdad: sin revisión lo declara. Los bloques de puntaje («Por qué importa»,
«Advertencias») bajan a un `<details>` «Cómo la evaluamos». Sin cuerpo, la ficha es la de antes.
En inglés cada campo cae al español mientras no esté traducido. Las tarjetas, el RSS, el boletín y
la meta description siguen usando `summary`: el cuerpo no cambia su significado.

## Aggregates published about people: k ≥ 5 (2-nov-2026)

`GET /api/communities/:slug` returns `memberCount` only when the community has at least 5 members; below that it is `null` and `CommunityPage` shows nothing (`server/src/lib/agregado.ts`, `conPiso`). The rule is the project's: indigenous data is published aggregated, with k ≥ 5 and without crossing dimensions (CLAUDE.md, «El origen étnico es dato sensible»). In a PUEBLO community, «1 miembro» is one person who declared belonging to a people, which is the sensitive datum itself. Measured 18-oct and 2-nov-2026: the endpoint published `memberCount: 0` with no floor on all seven PUEBLO communities. Any new public count about members, subscribers or readers of a community goes through `conPiso` too.

## Positivity Slider

A 5-position slider (0%, 25%, 50%, 75%, 100%) that controls the emotional tone of displayed stories. Default is 50% (balanced). Persisted in localStorage under `ar-positivity`. On the homepage the mix happens client-side with no extra request; on issue pages the slider position becomes an `emotionTags` filter sent to the server (see below).

- **Desktop:** In the logo bar, right side (the `hidden lg:flex` group after `BrandLogo`)
- **Mobile:** First item in the hamburger menu (centered), above issue categories
- **Scope:** Affects homepage and issue pages only. Search is not affected.
- **Architecture:** On the homepage the server returns three emotion buckets per issue (`uplifting`, `calm`, `negative`, where `negative` is `frustrating` + `scary`) and the client mixes them with `mixHomepageStories()` from `lib/mix-stories.ts`. On issue pages the client sends `emotionTags` and the server filters. No `positivity` param is sent to the server.
- **Homepage:** `GET /api/homepage` responds `{ issues, storiesByIssue, activeCases }`. `getHomepageData()` returns `{ storiesByIssue: { [issueSlug]: { uplifting, calm, negative } } }` for the eight homepage issues, up to 7 stories per bucket (`storiesPerIssue`). Client uses `mixHomepageStories()` to pick a fixed-count mix.
- **Homepage snapshot (compact since 2026-12-22):** the homepage does not call the endpoint; it reads `homepage.json` from R2, written by `publishHomepageSnapshot()` on every publish run, and falls back to `/api/homepage` on any failure. The snapshot is the same payload passed through `compactarPortada()` (`server/src/lib/portada-compacta.ts`), which drops what the homepage never paints: `sourceAuthor`, `relevancePre`, `status`, all but the first point of `relevanceReasons`, `summary`/`summaryEn` when the card and the hero do not need them, and the long texts of each issue. Measured on that day's payload: 623 → 344 KB raw, 181 → 92 KB gzipped. `/api/homepage` stays complete (it is documented public API). **The contract:** the two client functions that decide which story text reaches the homepage, `resumenParaTarjeta` and `bajadaDelHero` (`client/src/lib/story-summary.ts`), must keep reading only what the snapshot keeps. Two client tests import the server file and enforce it: `client/src/lib/portada-compacta.test.ts` (2,560 story variants, both languages) and `client/src/pages/portada-compacta.test.tsx` (the whole page mounted with both payloads, five dial positions, both languages, same HTML). If a homepage component needs a new story field, check it is not in the lists at the top of `portada-compacta.ts`.
- **What React waits for before mounting on the homepage** (`esperarAntesDeMontar()` in `client/src/lib/arranque-portada.ts`, called by `main.tsx`): (1) the snapshot, up to 4 s, so the first render already has data and does not replace the prerendered hero with a skeleton; (2) since 2026-12-22, the main photo of the prerendered HTML, up to 300 ms counted from the moment the data is ready. "Painted" means the browser reported it: a `largest-contentful-paint` entry whose element is that photo. Decoded plus two frames is only the fallback, for browsers without that entry and, with `MARGEN_AVISO_MS` on top, for when it never comes because the person already tapped or scrolled. On its own the fallback was not enough: with the network timings of one PageSpeed report React deleted the visible photo before the browser registered it in 8 of 14 loads, and Lighthouse then counted the photo React put back (86 instead of 97). Without (2) React started right between the first paint and the photo's, and rebuilding the page (over 100 ms in one task) left an already downloaded photo waiting. Measured with the network timings of two slow PageSpeed reports: photo painted at 652 → 504 ms and 836 → 660 ms; menu and tone dial answer about 30 ms later. The photo is found by `img[fetchpriority="high"]`, so the hero must stay the only image with high priority (`portada-compacta.test.tsx` checks it). Any other route, or an empty `#root`, mounts at once.
- **Hero byline and deck:** the byline names the outlet through `nombreDelMedio()` (see «Who published it» below). The deck comes from `bajadaDelHero()`: the first point of `relevanceReasons` in Spanish, and `relevanceSummaryEn` in English, because `relevanceReasons` is never translated. It always starts with a capital letter.
- **Who published it:** Google News is a search feed, not an outlet, and most stories arrive through it (199 of the latest 300 on 2026-12-23). `nombreDelMedio()` (`shared/utils/publisher.ts`, with a twin in `server/src/lib/publisher.ts`; a test fails if they differ) takes the name from the story URL for those stories and keeps the feed name for direct feeds, which reads better than a domain. Every place that would print the feed name uses it: the hero, `/embed`, `/api/cases/:slug`, `/api/spotlight`, `/api/contrast`, `/api/opendata/stories`, `/api/stories/:slug/cluster`, the brand showcase and the Bluesky and Mastodon posts. `client/public/widget.js` cannot import anything and carries its own copy without the list of proper names. `server/src/routes/public/medio-y-no-buscador.test.ts` goes through the public outputs one by one: a new one that names the outlet gets a row there. The story card, the story page, the newsletter and the alerts use `publisherFromUrl()` for every feed, so they never say «Google News» but show a domain for direct feeds.
- **Share text:** the share buttons send `marketingBlurb`, which the API returns without «Google News informa que…» and without the rating («Relevancia moderada: …») (`conTextoParaCompartir()`, see `story-pipeline.md`). When it is empty the summary goes instead, cut to 230 characters. In English a story with no English blurb falls back to the English summary, never to the Spanish text.
- **One request for the snapshot, whoever comes first:** `client/public/preload-hero.js` loads with `async` and on a phone network usually runs **after** the bundle (9 of 10 loads measured on simulated 4G). The first of the two to run asks for `homepage.json` and leaves the promise in `window.__snapshotPortada`; the other reuses it.
- **Which story opens the homepage** (`pickHero()` in `client/src/lib/mix-stories.ts`): the most recent one that has an image, within the tone filter. A publish run stamps all its stories with the same `datePublished`, so ties are the normal case and used to be settled by issue order alone. Since 2026-12-22, among the tied stories it takes the first whose image is not a composed card (`storycard-`, which has the headline printed on it); if all of them are cards, the first one stays. It never moves to an older publish run because of the image. The choice is copied by hand in `client/public/preload-hero.js`, and `preload-hero.test.ts` runs both on the same data.
- **Composed cards are cropped on the site** (since 2026-12-22): the page already writes the headline, so a `storycard-` image showed it twice, and in the hero and the `featured` card one on top of the other. `recorteDeTarjeta()` (`client/src/lib/story-image.ts`) shows only the top two thirds of the card. The hero and `CardImage` (`StoryCard.tsx`: homepage, issue and community pages) use it; any new place that paints `imageUrl` next to a headline should too, inside a box with its own height and `overflow-hidden`. The story page shows the whole card with its credit line.
- **Issue pages:** The client maps the slider position to `emotionTags` with `positivityToEmotionTags()` and sends them to `GET /api/stories` along with `issueSlug`; the server filters and paginates (12 per page). Moving the slider triggers a new request and returns to page 1. Only the homepage mixes client-side (`mixHomepageStories()`).
- **Icons:** Storm (heavy news) on the left and sun (hopeful news) on the right, as SVG. Labels per position: 'Solo noticias pesadas', 'Mayormente pesadas', 'Mezcla equilibrada', 'Mayormente positivas', 'Solo noticias positivas'. The exported component is `MoodDialPanel`.
- **Info tooltip:** Click info icon next to slider for explanation

**Key files:**
- `client/src/components/PositivitySlider.tsx` — `MoodDialPanel`: slider UI with storm/sun icons, position labels and info tooltip
- `client/src/contexts/PositivityContext.tsx` — React Context + localStorage persistence
- `client/src/lib/mix-stories.ts` — `mixHomepageStories()` (homepage) and `positivityToEmotionTags()` (issue pages); `filterStoriesByPositivity()` is still exported but not used in production code
- `server/src/services/story.ts` — `getHomepageData()` returns `{ storiesByIssue }` with `{ uplifting, calm, negative }` per issue

## Shared Components

- `StoryCard` — Story card with title, rating, summary (used on homepage + issue pages)
- `Pagination` — Page navigation with ellipsis

## Issue Content

Issue evaluation criteria (`evaluationIntro`, `evaluationCriteria`), intro (`intro`) and "make a difference" links (`makeADifference`) are stored in the database, come from `GET /api/issues/:slug` and are edited in the admin (`/admin/issues/:id/edit`, `IssueEditPage`), not in a client file. Sources (`sourceNames`) are not stored: they are derived from the issue's active feeds (`displayTitle` or `title`) and change through the feeds; `IssueEditPage` only displays them.

Current topic slugs are the eight on the homepage (`HOMEPAGE_ISSUE_SLUGS` in `server/src/routes/public/homepage.ts`), each verified with 200 on `/api/issues/:slug` and `/api/feed/:slug` and with results on `/api/stories?issueSlug=` (story counts on 2026-10-04): `territorio-y-tierras` (491), `cambio-climatico` (939), `consulta-y-consentimiento` (386), `economias-indigenas` (179), `derechos-indigenas` (793), `defensores-y-proteccion` (460), `mujeres-indigenas` (244), `cultura-y-conocimientos-ancestrales` (508).

There are also eight geographic root issues (`chile-indigena`, `latinoamerica`, `africa`, `asia`, `europa-occidental`, `europa-oriental`, `oceania`, `sapmi`) and 18 subsections nested in `children` (e.g., `clima-bosques`, `consulta-fallos`).

The legacy slug `desarrollo-sostenible-y-autodeterminado` resolves as an alias of `economias-indigenas` on `/api/issues/:slug`, `/api/feed/:slug` and `/api/stories?issueSlug=` without search. Combined with `search`, it only resolves in the keyword leg (the semantic leg of `hybridSearch` in `server/src/services/story.ts` uses the raw slug), so it returns fewer results than the canonical slug.

The authoritative list is `GET /api/issues`, not this document.

## Design

- **Colors:** Editorial green `#0D5F3C` (`brand-800`) and terracotta `#C8473A` (`accent-500`) on paper `#FAFAF8`; the authoritative source is `DESIGN.md`
- **Layout:** Sticky header, dark footer, max-w-5xl content area
- **Mobile:** Hamburger menu at `lg` breakpoint

### Fonts

Self-hosted from `/fonts/`, defined as @font-face in `client/src/index.css` and preloaded in `client/index.html`. Only these fonts are loaded (adding more increases page load):

| Font | Weights | Tailwind Class | Use For |
|------|---------|----------------|---------|
| Lora | 400-700 (italic 400 only) | `font-lora` | Default body font (base `body` style) |
| Fraunces | 300-900 | `font-fraunces` | h1-h6 from the base layer, with the metric `Fraunces Fallback` |
| DM Sans | 300-700 | `font-dm-sans` | UI font |

Nexa and Roboto are not loaded, and `font-nexa` is not a defined class (its two uses, `VocesIndigenas.tsx:59` and `VocesIndigenasDetail.tsx:115`, have no effect). The old list of forbidden weights no longer applies: all three are variable fonts. The design reference is `DESIGN.md`.

The four DM Sans files were instanced on 2026-12-22 to the weight range the site declares (`wght` 300-700, down from the 100-1000 the upstream files carry; `opsz` 9-40 untouched) with `fontTools varLib.instancer`: 24 % smaller, same glyphs, `cmap` and `GSUB`, outlines within 1.7/1000 em. A weight outside 300-700 now clamps instead of rendering; `@font-face` already declared `font-weight: 300 700`, so nothing on the site asked for one. To use a weight outside that range, re-download the upstream files and widen the instancing, the `@font-face` and the file names, which carry the range.

**Replacing a font file means renaming it**, in the same commit and everywhere it is named (`index.css`, and `index.html` if it is preloaded). `/fonts/*` is cached for 30 days at the Cloudflare edge and in browsers (`client/public/_headers`), so a new file under the old name does not reach readers until that expires. It happened with these four on 2026-12-22: after publishing, the edge kept serving the previous files.

Font definitions: `client/src/index.css` (@font-face)
Preload hints: `client/index.html`

## Key Files

- `client/src/layouts/PublicLayout.tsx` — Header, footer, navigation, positivity slider placement
- `client/src/pages/HomePage.tsx` — Homepage with issue sections
- `client/src/pages/StoryPage.tsx` — Story detail
- `client/src/pages/IssuePage.tsx` — Issue page with stories + issue content from the API
- `client/src/components/PositivitySlider.tsx` — Positivity slider UI
- `client/src/contexts/PositivityContext.tsx` — Positivity state + localStorage
- `client/src/pages/admin/IssueEditPage.tsx` — Admin editor for per-issue intro, evaluation criteria and "make a difference" links
- `client/src/lib/api.ts` — Public API client
- `server/src/routes/public/issues.ts` — Public issues endpoint
- `server/src/routes/public/homepage.ts` — Homepage data with emotion-bucketed stories
