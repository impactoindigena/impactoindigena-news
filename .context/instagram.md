# Instagram Integration

> **Spec:** [`.specs/social-posting.allium`](../.specs/social-posting.allium) — channel sum type, story selection, draft generation, publishing, duplicate prevention (shared across channels). This file covers Instagram-specific implementation details, authentication, carousel generation, R2 dependency, and admin API endpoints.

## Overview

Automated and manual posting of stories to Instagram via the Graph API (v27.0, see [Graph API version](#graph-api-version)). Every post is a **carousel built from the original article** — the same text, guards and slides as the panel's story carousel ([`story-carousel.md`](story-carousel.md)) — with a caption written from that same article. Slides are stored in Cloudflare R2. The post pipeline follows the unified draft-review-publish pattern shared with Bluesky, Mastodon, and Twitter.

> **Desde el 25-oct-2026 (decisión del director).** Hasta ese día el carrusel se armaba con el resumen y las razones que escribe la IA de Voces, con una portada de IA (`gpt-image-2`), sin nombrar al medio y con una lámina de cierre que decía dos afirmaciones que el director retiró del sitio el 4-oct. El 24-oct se publicó así una lámina que decía solo «limitingFactors» (una clave del esquema que el modelo coló en las razones) y una portada con uniformados y una retroexcavadora que el artículo de Radio Kurruf no reporta. Ver «Rejected» abajo.

## Authentication

Uses **long-lived access token** (not OAuth 2.0 code flow). Credentials stored in environment variables:

- `INSTAGRAM_ACCESS_TOKEN` — long-lived user access token from the Instagram Graph API
- `INSTAGRAM_USER_ID` — Instagram user ID (numeric string) associated with the business account

`isInstagramConfigured()` (`server/src/lib/instagram.ts`) returns `true` when both env vars are set.

### Token lifecycle (auto-refreshed)

Long-lived tokens expire after 60 days. The `instagram_refresh_token` job keeps the token alive by calling `GET /refresh_access_token?grant_type=ig_refresh_token`, which extends it another 60 days.

The refreshed value is a **new** token, and the process cannot rewrite its own App Service env var — so it is persisted in the `social_tokens` table instead. The read path is:

1. `getAccessToken()` reads `social_tokens` where `provider = 'instagram'`
2. If no row exists (or the DB read fails), falls back to `INSTAGRAM_ACCESS_TOKEN`

The env var is the **bootstrap**: set by hand once. After the first automatic refresh the DB value wins. An empty `social_tokens` table means "still on the env var", so the mechanism is inert until the job runs.

**A token can die before its date (B2, 22-dic-2026).** `expires_at` says when the token expires, not whether it works. Around 13-dic-2026 Meta invalidated it (`code 190`, «The session has been invalidated because the user changed their password or Facebook has changed the session for security reasons») while `social_tokens` said it was good until 10-feb-2027, with no error. The job only read the date, so it kept ending well. Now, on the days it does not renew, it calls `verifyAccessToken()`.

**A token that already expired cannot be refreshed** — the API requires a live token. In that case the job throws, which triggers the standard job-failure email, and a new long-lived token must be generated in the Meta Developer Console.

**A token younger than 24 hours cannot be refreshed either.** Meta returns code 190 for this too, but it means the opposite of a dead token: the token is fine, just new. `InstagramTokenTooYoungError` separates the two so the job waits for the next run instead of emailing a false alarm the night after a manual rotation.

**Auth errors are typed.** `InstagramAuthError` (Meta codes 190, 102, 463, 467) marks "the token is dead" as distinct from a one-off image or network failure, so loops over many posts abort on the first one instead of hammering the API.

## Post Types

### Carousel Post (R2 required)

`generateDraft()` builds the carousel with `buildStoryCarouselForSocial()` (`server/src/services/storyCarousel.ts`): the model writes the slide text from `story.sourceContent` (informative, without the director's reading), the guards in `lib/storyCarouselGuards.ts` check it, and `lib/storyCarouselRender.ts` draws it — cover, one idea per slide, and a closing slide with «Lee la nota completa» (outlet, author, original title, domain) and the AI line. Every slide carries «Reporteó: <medio>». **The cover and the closing slide carry the outlet's own photo** with «Foto: <medio>»; **never an AI image nor the branded story card** (director, 29-oct-2026). The photo is `story.imageUrl` when `lib/fotoDelMedio.ts` says it is the outlet's (`oghero-` or served from the outlet's domain); otherwise (AI hero, `storycard-`, no image) `fotoDePortada` fetches the article's og:image live from the outlet's site, since 30-oct-2026: the publish job gives featured stories an AI hero without ever fetching the og:image, and the social job picks featured stories, so on 29–30-oct the carousels still went out without a photo. A photo narrower than 480 px is not drawn, nor is a logo that the outlet declares as its og:image (`lib/pareceLogo.ts`, 22-dic-2026). Without one, both slides use the brand background. The development slides carry the article's other photos (`story_images`, rehosted as `ogfoto-` at publish time) one per slide with «Foto: <medio>», only when the measured text leaves room for the frame: the text keeps its line limits, so the photos never add an `espacio` rejection (`story-carousel.md`).

Slides are uploaded to R2 by `subirCarrusel()` as `<storyId>-original-NN-<timestamp>.jpg`. The `-original-` marker is how `armadoDesdeElOriginal()` tells a carousel from the original apart from one built by the previous generator: those are never published (see below).

The Instagram Graph API **requires publicly accessible image URLs** — R2 public bucket URLs satisfy this requirement. Without R2 the draft fails: there is no single-image fallback anymore.

### Rejected (`status = 'rejected'`)

There is no editor to fix a warning, so any warning rejects the post: the carousel text (cita, identidad, pueblo, cifra, and agencia: the cover does not open with the outlet as subject), a slide whose text does not fit (espacio), a Google News URL or an original under `STORY_CAROUSEL_MIN_SOURCE_CHARS`, and the caption (cita, identidad, pueblo — hashtags included, «#PueblosIndígenas» reads as «Pueblos Indígenas»). The reason is saved in `error` and shown in the panel. Nothing is uploaded for a rejected post.

The auto-post job counts `rejected` as done for Instagram, so it does not pick the same story on every run. From the panel, generating again deletes the rejected record and asks the model for a new text.

## Caption Generation

Captions are LLM-generated via `buildInstagramCaptionPrompt()` (`server/src/prompts/instagram.ts`) using the **medium** model tier, in Venancio Coñuepán Mesías's first-person voice (decision of 12-apr-2026). Since 25-oct-2026 the prompt receives the **original article** (`sourceTitle`, `sourceContent` capped at `STORY_CAROUSEL_MAX_SOURCE_CHARS`, the outlet, `issueName`, `sourceCountry`) — never `summary`, `relevanceSummary`, `relevanceReasons` or `marketingBlurb`.

`revisarPie()` checks the caption with the same guards as the director's reading (no `cifra` guard: the caption may name a law). `revisarCuerpoDelPie()` checks that the caption says something: at least **40 words** of text, hashtags and links not counted (the 25 captions published to date run 123–211 words, so the floor only catches what doesn't tell the story). It exists since 18-dec-2026, when the model answered as in a chat — one sentence about «the text I shared above» — and nothing flagged it: `revisarPie` looks at what the caption *says*, not that it says anything, and the auto-post generates and publishes in the same run with no human reading. Both go through `revisarElPie()` in `services/instagram.ts`, at generation (a short caption → `rejected`, the auto-post moves to the next candidate) and again at publish. Then `pieConAtribucion()` appends «Reporteó: <medio>» and the story URL; if the total would not fit in **2,200 characters** together with the AI line added at publish time, the model's text is shortened, never the attribution or the link.

## Flows

### Manual: Single Story

1. Admin navigates to `/admin/instagram`
2. Selects a published story and clicks "Generar borrador"
3. `POST /api/admin/instagram/posts/generate` → `generateDraft()` returns the record in `generating` and builds the carousel and caption in the background; the panel polls until it is `draft` or `rejected`
4. Admin reviews caption and slides in the draft panel (a rejected post shows the reason and cannot be published). **No exit from the panel deletes the record**: the X, Escape and «Cerrar» only close it (until 18-dic-2026 «Cancel» deleted the draft, and a draft opened just to read it was lost). Deleting is «Eliminar» in the `/admin/instagram` list, which asks for confirmation. Closing does not veto the story: a leftover `draft` is not «resolved» for the auto-post (only `published` and `rejected` are), so if it picks that story it publishes this same draft; deleting it would have regenerated a new one instead
5. Admin clicks "Publicar" → `POST /api/admin/instagram/posts/:id/publish`. `publishPost()` checks again: a carousel from the previous generator is refused, and an edited caption goes through `revisarElPie()` (`revisarCuerpoDelPie` + `revisarPie`) again

### Automated: Cron Job (`social_auto_post`)

The unified `socialAutoPost` job runs on a schedule and posts to all enabled channels:

1. Checks `INSTAGRAM_AUTO_POST_ENABLED=true` and `isInstagramConfigured()` — skips if either is false
2. `findAutoPostCandidates()` finds recently published stories not yet posted to Instagram, and `findRepeatedFacts()` removes the ones that tell a fact Instagram already published in the last 7 days, even with another story (B54, 22-dic-2026; measurements in `mastodon.md`, «Repeated facts»)
3. `pickBestStoryForSocial()` uses LLM to select the best story
4. `generateDraft(storyId, { esperar: true })` waits for the draft, then `publishPost(postId)` runs in the same run. A `rejected` draft is not published. (Until 25-oct-2026 the job did not wait: it tried to publish a record still in `generating`, failed with «Can only publish draft posts», and the draft went out on a later run only if the model picked the same story again.)
   **Next candidate after a rejection (B21, 19-nov-2026).** A `rejected` draft no longer costs the slot: the channel asks `pickBestStoryForSocial()` again among the candidates it has not published, rejected or tried in this run, and drafts that one, through the same guards (no rule is relaxed). At most `SOCIAL_AUTOPOST_TRIES_PER_CHANNEL` drafts per run (default 3; `1` restores the old behaviour). Only the rejecting channel moves on; the other channels keep the shared pick. Measured before the change: 9 of 27 Instagram slots lost between 6 and 19-nov, with 48 to 86 candidates per run, and 6 of the 9 rejections were the `cifra` guard on «2026». Each extra try costs one carousel (US$0.002) plus one medium-tier pick. **Since 23-nov-2026 a draft whose generation `failed` (no slides: the model returned no carousel, or the render broke) counts the same as a rejection:** it is never sent to `publishPost`, and the channel moves to the next candidate. That day one was sent to publish and the slot was lost with «No images available». A `failed` story is not in the channel's done statuses, so a later run may try it again.
   **A draft still `generating` (17-dic-2026).** If the job gets back a record that another process is still building (the panel, an overlapping run), it is not sent to `publishPost` either: the channel moves to the next candidate. A record that has sat in `generating` for more than `INSTAGRAM_GENERATING_STALE_MINUTES` (default 60) is an orphan, because a server restart (the backend pulls `main` every 5 min) cuts the background work without reaching the `catch` that would mark it `failed`. `generateDraft()` deletes it and builds a new one. Before, it was returned as is forever: the job sent it to publish, it failed with «Can only publish draft posts», and the story stayed among the candidates, so the slot could be lost every time the model picked it again.
5. **The job waits for the publish (17-dic-2026).** `publishPost(postId, { esperar: true })` awaits the upload to Instagram and throws if it ends `failed`, so the run logs `auto-post failed for channel` with Meta's error. Before, the upload ran in the background and the job logged «auto-post published successfully» even when Meta rejected the post a minute later; the failure was only visible in the panel. The panel does not wait (proxy timeout) and keeps polling.
6. A 2-second delay separates channel posts to avoid rate limit spikes

### Metrics Polling (`instagram_update_metrics`)

The `instagramUpdateMetrics` job runs on a schedule (default: disabled):

1. Fetches all `published` `InstagramPost` records from the last N days (`INSTAGRAM_METRICS_MAX_AGE_DAYS`, default 30)
2. Calls `getPostMetrics()` for each, which fetches `like_count` + `comments_count` from the Graph API
3. Updates `likeCount`, `commentCount`, `metricsUpdatedAt` on each record
4. Returns `{ updated, failed, unavailable }` (and logs it). The admin route and the job ignore the value; the tests read it.

No special "Insights" permission is required — basic media fields suffice.

If the token is dead, the loop aborts on the first post and the job fails loudly instead of retrying every post (which is what produced ~1956 useless API calls during the July 2026 outage).

**A post the API will not read (11B30, 13-dic-2026).** Meta answers `code 100` with `error_subcode 33` («does not exist, cannot be loaded due to missing permissions»). `getPostMetrics()` throws `InstagramMediaUnavailableError` (code and subcode on the exception) and `withRetry` is told not to retry it. `updateMetrics()` logs a warning, counts it under `unavailable` — **not** under `failed` — and goes on with the next post. It is not an auth error and it does not stop the loop. The check lives only in `getPostMetrics()`: in the publish calls the same code would mean something else. Since 20-nov-2026, seven posts failed this way on every run; they leave the window by themselves after `INSTAGRAM_METRICS_MAX_AGE_DAYS`. Measured on 13-dic-2026 **with a simulated response** carrying Meta's message (not against production): the old code already made **one** call per post for this error, because none of the words `isRetryableError` looks for appear in it. The plan (B23) said three; that is not reproduced, so the gain is in the count and the log, not in API calls. The key `error_subcode` is the one Meta documents and the one in the real expired-token response captured on 29-jul-2026 (`lib/instagram.test.ts`); no complete 100/33 response was ever captured. After the first run with this code, the log should say `unavailable: 7` — if it still says `failed: 7`, the key is named differently.

**Deleted or no permission: the message does not say which.** If `unavailable` equals the number of posts in a run, suspect the account's permissions, not seven deletions.

### Token Refresh (`instagram_refresh_token`)

Daily at 02:30 (`America/Santiago`), enabled by default. A run that ends well means Meta accepted the token that publishes:

1. Skips if Instagram is not configured
2. Reads `getTokenStatus()`; with no known expiry (first run, token still from the env var) it refreshes immediately to start tracking one
3. If more than `INSTAGRAM_TOKEN_REFRESH_THRESHOLD_DAYS` remain, it does not refresh (that would waste quota, since each call extends from today): it asks Meta whether the token works, with `verifyAccessToken()`
4. If the token already expired (`daysLeft` below zero), throws so the alert goes out (a dead token cannot be refreshed). `daysLeft` is floored, so zero means hours left: that day it still tries to refresh
5. Otherwise refreshes and stores the new token plus its expiry

`verifyAccessToken()` is `GET https://graph.instagram.com/me?fields=user_id,username` with the token from `getAccessToken()`, a 15 s timeout and two retries. It carries no version, like the refresh call: it is the call run by hand against the real token on 18-dic-2026 (it answered `user_id`, `username` and `id`, not wrapped in `data` as Meta's reference shows; both shapes are read). Both failures throw, so both send the alert, but they say different things:

A token Meta rejects (when asked, or when renewing) or one already expired is thrown as a `ChannelAlertError`, so the email is the channel alert «🔴 Instagram no puede publicar: hay que reponer el token», at most once a day, and not «Job falló: instagram_refresh_token» (`scheduler.md`, «Channel alerts»). `instagram_update_metrics` throws the same alert when Meta rejects the token while it reads metrics. Not being able to ask stays a plain job failure.

| Meta's answer | Error | What the alert says |
|---|---|---|
| Rejects the token (codes 190, 102, 463, 467) | `InstagramAuthError`, no retry; the reason goes to `social_tokens.last_error`. The job rethrows it as a `ChannelAlertError` | Channel alert: Meta rejected it with N days left, plus the full rotation recipe |
| No answer, a 5xx, a page that is not JSON, any other Graph error, or no account in the body | plain `Error`; nothing is written to the row | «Job falló»: it could not ask. The token may be fine; look into it if it repeats |

It has its own `retryOn` because `isRetryableError` does not recognize a network cut in native `fetch`: the message is «fetch failed» and the code sits in `err.cause`. Measured on 21-dic-2026 with invented tokens: Meta validates the token before it looks at the path (a bad token gets a 190 even on a URL that does not exist). Hence the inference, not measured, that a «too young» answer comes only from a token Meta accepts, so that branch does not ask again.

## Publishing Pipeline (3 steps)

The Graph API requires a **3-step publish flow** with deliberate delays:

**For carousels (`createCarouselPost()`):**
1. For each image URL: `POST /{userId}/media` with `is_carousel_item: true` → child container ID (3s delay between each)
2. `POST /{userId}/media` with `media_type: CAROUSEL` + all child IDs → carousel container ID (3s wait)
3. `POST /{userId}/media_publish` with `creation_id` → published post ID

**For single images (`createSingleImagePost()`):**
1. `POST /{userId}/media` with `image_url` + `caption` → container ID (3s wait)
2. `POST /{userId}/media_publish` with `creation_id` → published post ID

**After either flow (11B31, 13-dic-2026):** `readPermalink()` does `GET /{postId}?fields=permalink` and keeps the real link (`https://www.instagram.com/p/<shortcode>/`). Until then the permalink was built from the numeric id, and Instagram identifies its posts by a different short code, so «Ver en Instagram» probably did not open the post (not checkable without a session). The read **never throws**: it runs after `media_publish`, when the post is already live, and an error `withRetry` retries (a network cut) would redo the whole pipeline and publish the carousel twice. On any failure, or if the value is not an `https` link to `instagram.com`, it logs a warning and keeps the old link built from the numeric id, because the panel reads «has a permalink» as «published» (`StoryEditForm`). The `permalink` of posts already published before this change stays the old, possibly wrong, link; nothing rewrites them.

**Partial success (B49, 22-dic-2026):** since 28-sep-2026 `media_publish` can answer with success and still say, in `config_issue`, that part of the request was dropped: `CAPTION_NOT_ATTACHED` (live without its text; Meta says it happens most often when the caption fails an integrity check) or `USER_TAGGING_FAILURE`. It applies to every API version and the field is omitted when nothing is missing. Meta defines it as a signal to reconcile, not as an error, so `readConfigIssue()` returns it as `configIssue` and **does not throw**: the post is live, and a `failed` status would make the panel offer to publish it again. The service leaves the post `published`, writes the reason and the fix in `error` (the panel shows it under the caption) and sends `notifyIncompleteInstagramPost()` (`lib/notify.ts`): an orange email with the link, the steps and the exact text to paste. The email is not awaited and its failure changes nothing.

- **What is lost without the text** is the comment and the link to the story. The slides still name the outlet, and the closing one carries the AI line and the independence notice.
- **The fix is by hand** (in the post: Opciones → Editar). On a published post the API only turns comments on or off (`POST /{ig-media-id}`), so the server cannot add the text itself. Nothing clears `error` afterwards.
- **How often:** on 22-dic-2026 the 9 posts published since 18-dic were read one by one on the public profile and all had their full text.
- **Not covered:** `agenda_weekly_digest` also publishes through `createSingleImagePost()` and would only leave the warning in the log (the job is disabled in the seed). `caption_add_on_attachment_status`, the other field of that response, is about polls and comment prompts, which we do not request.

**Base URL:** `https://graph.instagram.com/v27.0`. `instagram.ts` does not spell the version out: it takes it from `META_GRAPH_VERSION`, see [Graph API version](#graph-api-version).

**Retry:** `withRetry({ retries: 2, baseDelayMs: 3000 })` wraps the full pipeline.

On success: `InstagramPost.status → 'published'`, `instagramPostId`, `permalink`, `publishedAt` set. If it went out incomplete, `error` too (see «Partial success»).
On failure: `InstagramPost.status → 'failed'`, `error` field set with the raw error message.

## Graph API version

**One constant for Instagram and Facebook:** `META_GRAPH_VERSION` in `server/src/lib/metaGraph.ts`, `v27.0` since 22-dic-2026 (B40). Until that day each library had its own `'v21.0'`, and nothing stopped one from moving without the other. It is not an env var on purpose: a version change is a contract change with Meta, so it is read, tested and deployed as code, and the server cannot end up asking for a version the repo does not name.

**Why it moved.** Meta retires v21.0 on 21-ene-2027. A retired version is not cut off: Meta answers it with the oldest version still alive. Measured without credentials on `graph.facebook.com` on 22-dic-2026: v1.0 and v20.0 answered as v21.0, v22.0 to v27.0 answered as themselves, v28.0 does not exist yet. Left alone, from that day Meta would have answered the site as v22.0, with changes nobody had read, and the same again at every retirement.

| Version | Released | Retired |
|---|---|---|
| v27.0 | 4-nov-2026 | no date yet |
| v26.0 | 29-jul-2026 | no date yet |
| v25.0 | 18-feb-2026 | 29-jul-2028 |
| v24.0 | 8-oct-2025 | 18-feb-2028 |
| v23.0 | 29-may-2025 | 8-oct-2027 |
| v22.0 | 21-ene-2025 | 20-may-2027 |
| v21.0 | 2-oct-2024 | 21-ene-2027 |

Source: Meta's Graph API changelog, read on 22-dic-2026. The five versions with a retirement date live between 27 and 30 months.

**What carries the version.** Six calls: on Instagram, `POST /{userId}/media`, `POST /{userId}/media_publish` and `GET /{mediaId}` (permalink and metrics); on Facebook, `GET /debug_token`, `POST /{pageId}/feed` and `GET /{postId}` (metrics). `/refresh_access_token` and `/me` go without a version, so the daily token check does not depend on it. `instagram.test.ts` and `facebook.test.ts` pin both facts, and `metaGraph.test.ts` pins the shape of the constant: `v27`, `27.0` and `v027.0` get «Unknown path components» from Meta (measured the same day).

**What was read before choosing v27.0.** The Graph API changelog of every version from v22.0 to v27.0, and the Instagram Platform changelog. None of the versioned changes touches those six calls: they are about Instagram insights metrics and legacy v1.0 endpoints (v22.0), certificate transparency and live video overlays (v24.0), Page, post, video and stories insights, `metadata=1` and webhook mTLS (v25.0), commerce orders, Rights Manager, legacy protocol traits and legacy Page fields (v26.0), and lead form codes, an `is_ai_generated` flag when editing a post and one video metric (v27.0); v23.0 changed nothing in the Graph API. The site uses none of them: its post metrics are public fields, not Insights. The Instagram Platform entries apply to every version, except the two of v22.0.

**What could not be tested.** The real token lives on the server, so no call with the new version ran against Meta before the deploy. The first evidence comes after it: `instagram_update_metrics` (every six hours), `facebook_check_token` (daily) and the next carousel and Page post. Rolling back is reverting the commit.

**To watch on the first carousel after a version change.** Each slide is created with `media_type: 'IMAGE'`. Meta's reference for `POST /{ig-user-id}/media`, read on 22-dic-2026, lists only `CAROUSEL`, `REELS` and `STORIES` as values of `media_type`: `IMAGE` is not among them. Meta accepted it on v21.0 (carousels went out from 18-dic-2026). It was left as is so that a failure after the version change has one cause to look at, not two. If «Failed to create carousel item» shows up right after a version change, this is the first place to look.

**Raising it again.** Read the changelog of every version in between, looking for those six calls and their parameters; change the constant; run the three test files; deploy; and look at the first metrics run and the first post.

## Database Model (`InstagramPost`)

Key fields:

| Field | Description |
|-------|-------------|
| `storyId` | FK to Story (1:1 — enforced via `findFirst` check in service) |
| `caption` | Full LLM-generated caption including URL suffix |
| `imageUrl` | First slide URL (used for previews) |
| `slideUrls` | All slide URLs as string array (1 for single-image, 4 for carousel) |
| `status` | `generating` → `draft` → `publishing` → `published` or `failed`. The two transient states exist because asset building and slide upload run in the background; the client polls. Both `draft` and `failed` accept an edit or a publish, so a failed post is fixed in place rather than deleted. |
| `instagramPostId` | Instagram's returned post ID (set after publish) |
| `permalink` | Real link read from the Graph API after publish; falls back to `https://www.instagram.com/p/:numericId/` if the read fails |
| `publishedAt` | Timestamp of successful publish |
| `likeCount` / `commentCount` | Engagement metrics (updated by cron) |
| `metricsUpdatedAt` | Last metrics poll timestamp |
| `error` | Error message if status is `failed`; on a `published` post, what Meta left out and how to fix it (B49) |

## Admin API Endpoints

All routes require admin or editor role (`requireAuth, requireRole('admin', 'editor')`).

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/admin/instagram/posts` | List posts (query: `status`, `page`, `limit`) |
| `GET` | `/api/admin/instagram/posts/:id` | Get single post |
| `POST` | `/api/admin/instagram/posts/generate` | Generate draft for a story (`{ storyId }`) |
| `PATCH` | `/api/admin/instagram/posts/:id` | Update draft caption (`{ caption }`) |
| `POST` | `/api/admin/instagram/posts/:id/publish` | Publish a draft post |
| `DELETE` | `/api/admin/instagram/posts/:id` | Delete post record |
| `POST` | `/api/admin/instagram/metrics` | Manually trigger metrics refresh |

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `INSTAGRAM_ACCESS_TOKEN` | Yes (for Instagram) | `''` | Long-lived Graph API user token |
| `INSTAGRAM_USER_ID` | Yes (for Instagram) | `''` | Numeric Instagram user ID |
| `INSTAGRAM_AUTO_POST_ENABLED` | No | `false` | Enable cron auto-posting |
| `SOCIAL_AUTOPOST_TRIES_PER_CHANNEL` | No | `3` | Drafts per channel per auto-post run when the guards reject one (B21) |
| `INSTAGRAM_GENERATING_STALE_MINUTES` | No | `60` | A draft stuck in `generating` longer than this is deleted and rebuilt |
| `INSTAGRAM_METRICS_MAX_AGE_DAYS` | No | `30` | Days of posts to include in metrics polling |
| `INSTAGRAM_TOKEN_REFRESH_THRESHOLD_DAYS` | No | `15` | Refresh the token when fewer than this many days remain |
| `INSTAGRAM_TOKEN_LIFETIME_DAYS` | No | `60` | Assumed token lifetime when the API omits `expires_in` |
| `R2_ENDPOINT` | No | `''` | Cloudflare R2 endpoint (enables carousel mode) |
| `R2_ACCESS_KEY_ID` | No | `''` | R2 access key |
| `R2_SECRET_ACCESS_KEY` | No | `''` | R2 secret key |
| `R2_PUBLIC_URL` | No | `''` | Public base URL for R2 bucket |
| `AZURE_IMAGE_ENDPOINT` | No | `''` | Separate Azure resource for image gen (Sweden Central) |
| `AZURE_IMAGE_API_KEY` | No | `''` | API key for the image gen resource |
| `AZURE_IMAGE_DEPLOYMENT` | No | `gpt-image-2` | Deployment name for image generation |
| `AZURE_IMAGE_QUALITY` | No | `high` | Quality for landscape images (website hero, not recompressed): low/medium/high |
| `AZURE_IMAGE_QUALITY_PORTRAIT` | No | `medium` | Quality for portrait images (Twitter recompresses on upload, so high is wasted). Instagram no longer uses an AI image: low/medium/high |

## Common Issues

**Dead token (expired or invalidated):** every Instagram operation fails with `InstagramAuthError` and Graph API code 190: «Session has expired on …» when it reached its 60 days, «The session has been invalidated …» when Meta killed it earlier (a password change or a security decision of Meta's). The `instagram_refresh_token` job prevents the first and reports either within a day.

Fix: generate a new long-lived token in the Meta Developer Console, update `INSTAGRAM_ACCESS_TOKEN`, delete the stale row from `social_tokens` (otherwise the dead DB value keeps winning over the new env var) and restart the backend, which reads the variable at startup:

```sql
DELETE FROM social_tokens WHERE provider = 'instagram';
```

It happened twice. In July 2026 the token expired on 18-Jul and posting stayed broken for 12 days with no alert, because `updateMetrics()` swallowed the per-post error and the job kept reporting success; the refresh job and the typed auth error that aborts the loop closed those two gaps. In December 2026 Meta invalidated it before its date and the refresh job did not notice, because it only read the date; the daily question to Meta closes that one.

**R2 image URLs not accessible:** The Graph API fetches images from the provided URLs at publish time. If R2 public bucket access is misconfigured or the URL is not publicly reachable, carousel item creation fails with "Failed to create carousel item". Verify R2 bucket is public and `R2_PUBLIC_URL` is correct.

**A post is live without its text:** Meta published it with `config_issue: CAPTION_NOT_ATTACHED`. The email «🟠 Instagram publicó sin el texto: hay que agregarlo a mano» brings the whole text to paste; the post's row in the panel only shows the reason and the first two lines. See «Partial success» above.

**Carousel processing delay:** The Graph API sometimes needs extra time to process carousel items. If publishing fails immediately after container creation, the `withRetry` wrapper will retry with 3-second delays.

**Duplicate post prevention:** `generateDraft()` checks for an existing `InstagramPost` record with the same `storyId`. A `generating` record, or a `draft` built from the original, is returned as-is, so the panel reopens seamlessly. A `failed` or `rejected` record, or a `draft` from the previous generator (AI summary, saved before 25-oct-2026), is deleted and regenerated. Any other status (`published`, `publishing`) throws "Story already has an Instagram post" — delete the record from `/admin/instagram` to regenerate.

## Key Files

| File | Role |
|------|------|
| `server/src/lib/instagram.ts` | Low-level Graph API calls (create containers, publish, fetch metrics, refresh and verify the token, `InstagramAuthError`) |
| `server/src/lib/metaGraph.ts` | `META_GRAPH_VERSION`, the Graph API version shared with Facebook |
| `server/src/lib/socialToken.ts` | Persistence for refreshed tokens (`social_tokens` table, raw SQL) |
| `server/src/jobs/instagramRefreshToken.ts` | Daily token check and renewal (`instagram_refresh_token`) |
| `server/src/services/instagram.ts` | Business logic: draft generation, caption LLM, metrics, CRUD |
| `server/src/routes/admin/instagram.ts` | Admin API route handlers |
| `server/src/jobs/socialAutoPost.ts` | Unified auto-post job (all social channels) |
| `server/src/jobs/instagramUpdateMetrics.ts` | Metrics polling cron job |
| `server/src/services/storyCarousel.ts` | `buildStoryCarouselForSocial`, `subirCarrusel`, `armadoDesdeElOriginal` |
| `server/src/lib/storyCarouselGuards.ts` | The guards, including `revisarPie` and `revisarCuerpoDelPie` for the caption |
| `server/src/lib/storyCarouselRender.ts` | The slides |
| `server/src/lib/carouselGen.ts` | Shared canvas: font, palette, logo, background, footer, export |
| `server/src/prompts/instagram.ts` | Caption prompt builder (from the original article) |
