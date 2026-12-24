# Job Scheduler

> **Spec:** [`.specs/scheduler.allium`](../.specs/scheduler.allium) -- cron job entity, overlap prevention, overdue detection, hot reload, bulk task lifecycle. This file covers operational details, job registry, concurrency configuration, and admin API.

The scheduler runs jobs in-process using `node-cron`, with configuration and run history stored in the `job_runs` database table. No external job queue infrastructure is needed.

## How It Works

On server startup, `initScheduler()`:
1. Loads all job definitions from the `job_runs` table
2. For each enabled job with a valid cron expression, registers a cron task
3. Checks for overdue jobs (last run + interval < now) and runs them immediately
4. Logs which jobs were registered, skipped, or triggered

**A database that does not answer** (A48, 24-dic-2026). At startup, `index.ts` retries `initScheduler()` every 30 seconds until it works and sends one alert on the third failure; before, it tried once and the site stayed up with no scheduled jobs until the next restart. When a job is about to start, `runJob` cannot write to `job_runs`: the job does not run, the failure is alerted, and the next cron tries again; before, the rejection escaped `runJob` and Node ended the whole server.

## Candado: un servidor local no programa jobs contra producción

El `server/.env` local apuntaba a la base de producción en Azure. Sin este
candado, un `npm run dev --prefix server` en el Mac programaba todos los jobs
habilitados y corría en el acto los atrasados (rastreo, análisis, publicación,
autopost en redes) contra producción, en paralelo al servidor. Lo impedía
solo el firewall de Azure (medido el 23-oct-2026). Desde la mudanza a AWS
(26-nov-2026) la base de producción es privada y no se alcanza desde el Mac, y
el `.env` local nombra todavía la base de Azure ya borrada; el candado se queda
para el día en que alguien vuelva a apuntar el `.env` a una base remota.

`jobs/schedulerGuard.ts` decide, y lo consultan los dos puntos que programan
crons: `initScheduler()` al arrancar y `reloadJob()` cuando el panel activa o
edita un job. Se programan jobs si se cumple cualquiera de estas condiciones:

| Condición | Para qué |
|---|---|
| `NODE_ENV=production` | Producción. Está en el servidor de AWS desde el 26-nov-2026 (doc de la mudanza, §10); antes, en el App Service (verificado con `az` el 25-oct-2026) |
| `WEBSITE_SITE_NAME` presente | Producción, por la variable que inyecta la plataforma. No aparece en los registros, así que no está verificada: solo suma |
| La base es local (`localhost`, `127.0.0.1`, `::1` o un host sin punto, como `db` de docker-compose) | Desarrollo con base propia |
| `SCHEDULER_ALLOW_REMOTE_DB=true` | Pedirlo a propósito contra una base remota |

Las condiciones solo **habilitan**: en producción alcanza la primera, así que
un error en las otras nunca apaga los jobs de producción. Cuando el candado
frena, el registro dice `scheduler NOT started` con el motivo, y el servidor
sigue sirviendo la API y el panel.

**Lo que el candado no frena:** correr un job a mano desde el panel
(`POST /api/admin/jobs/:jobName/run`), que es un acto explícito como cualquier
otra escritura del panel; y la limpieza horaria de tokens vencidos de
`index.ts`, que borra lo mismo que borra producción.

## Reliability Features

**Overlap prevention**: Each job checks a running flag before executing. If a previous run is still in progress, the new invocation is skipped.

**Overdue detection**: On startup, the scheduler compares each job's `lastCompletedAt` against its cron interval. Jobs that missed their window (e.g., server was down) run immediately.

**Error tracking**: Each job run updates `lastStartedAt`, `lastCompletedAt`, and `lastError` in the database. Failed jobs don't block subsequent runs.

**Failure notifications**: When a job fails, `notifyJobFailure()` sends a POST to the URL in the `WEBHOOK_URL` environment variable (if set) with the job name, error message, and timestamp. It also emails `ALERT_EMAIL`, at most once per job per `ALERT_THROTTLE_HOURS` window (default 6, in memory, so a restart resets it). The window is reserved before the send, so two simultaneous failures of one job send one email, and it is **given back if Brevo fails**: until 2026-12-04 a failed send still burned the window and silenced the job for hours with nothing sent. A failed send is logged at `error`. See `server/src/lib/notify.ts`.

**Channel alerts (B44, 22-dic-2026)**: a failure that leaves a channel unable to publish until a person acts is not sent as «Job falló: <job>». The job throws a `ChannelAlertError` (`server/src/lib/channelAlert.ts`) with the channel (`Instagram`, `LinkedIn`, `Facebook`) and a kind: `blocked` (the platform rejects the token) or `expiring` (it still works, for `daysLeft` days). `runJob` sees the class and calls `notifyChannelAlert()` instead of `notifyJobFailure()`; `job_runs.last_error` and the run history are written exactly as for any failure. The email subject names the channel and what to do: «🔴 Instagram no puede publicar: hay que reponer el token», «🟠 LinkedIn deja de publicar en 5 días: hay que reautorizar». The body is the job's message, which carries the fix (`CHANNEL_FIX` in the same file, one text per channel so every job of a channel says the same). **At most one email per channel and kind per calendar day**, in `config.scheduler.timezone`, whichever job notices; in memory, reserved before the send and given back if Brevo fails, like the per-job window. It is a calendar day and not a window of hours because a window as long as the cron interval lets an email through or not by milliseconds: with the 6 h window and `instagram_update_metrics` every 6 h, 11 emails went out in the 18 six-hour slots between 14-dic and 18-dic-2026. Who throws it: the three token jobs (`instagram_refresh_token`, `linkedin_check_token`, `facebook_check_token`) and the three metrics jobs when the platform rejects the token mid-run (`tokenRejected()`). What does **not**: `instagram_refresh_token` when it could not reach Meta, because then nothing is known about the channel. Why it exists: from 23-sep to 18-dic-2026 some «Job falló» email went out on 70 of 87 days, and the one of 14-dic that said Instagram had stopped publishing had the subject «Job falló: instagram_update_metrics».

**Run history and token check (6B2 and 6B3, 2026-12-06)**: `runJob` opens a run context (`lib/runContext.ts`, `AsyncLocalStorage`) around the handler. LLM calls add their tokens to it (`lib/llmUsageHandler.ts`, see `llm-analysis.md`) and a job may note the queue depth and the stories it sent to the model. When the run ends, `services/jobRunEvents.ts` writes one row to `job_run_events`: `ok`, LLM calls, input / cache / output tokens, per-model breakdown, `cost_usd`, `queue_depth`, `stories`. **No error text**, on purpose: a history of error messages could pile up, with no retention period, personal data some job put in its message; the text stays in the log and in `job_runs.last_error`, which each run overwrites. After a successful run that called the model, its tokens (input + output) are compared with the median of the same job's successful runs in the last 7 days; above `LLM_TOKENS_ANOMALY_FACTOR` (2) times the median, with at least 5 runs to compare and at least `LLM_TOKENS_ANOMALY_MIN` (2,000,000) tokens in the run, `lastError` gets the message and a notice goes out although the job finished. A run like that cannot end green: in October 2026 cost went 26-fold with every job "completed". **The floor and the notice of its own (C85, 24-dic-2026).** Without the floor the multiple only measures the chance of small jobs. Simulated over 33 days of stories (22-nov to 24-dic-2026) with the tokens of two real cycles, two shifts a day would have raised 28 false notices (assess 10, select 11, publish 7). A floor of one million stops those but not the run that takes in two shifts because one was lost (29 of 116); two million stops both, and also a whole lost day. Two million tokens is US$0.25 to 0.30 at Haiku prices, so lower the floor if a job moves to a dearer model. The price of the floor is coverage: by number of stories only `assess_stories` can reach it today, from about 132 in a run; `preassess_stories` stops at its own cap of 1,000, some 1.5 million tokens. It catches a jump, not a slow rise. The notice is `notifySpendAlert()`, not `notifyJobFailure()`: subject «🟠 Gasto de IA sobre lo normal: <job>», a body that says the job finished and that it is not a failure, and at most one email a day per job, counted apart from the failures, so that it neither uses up the failure email of the same job nor is silenced by it. The day and not `ALERT_THROTTLE_HOURS`: the jobs that can reach the floor run every 12 or 24 hours, and a 6-hour window would stop nothing. Until then it went out as «Job falló: <job>», the subject that had gone out on 70 of 87 days. **It is not a spending cap:** the comparison is with the last 7 days, so a rise that stays becomes the usual and the notice stops after 4 days (one shift) or 3 and a half (two) with the spend still high. **What the table does not see:** only calls to the chat model inside a job are counted. Images and embeddings (Azure), the panel, the scripts and the public site are not, and the site is not small: opening a story asks the model for its related stories (`getRelatedStories`), 367 calls between 00:59 and 08:32 on 24-dic-2026, about as much per day as all the jobs together. The whole spend is in the Anthropic and Azure consoles, not here. Also, `assess_stories` starts the dedup of each story without waiting for it, so the calls that answer after the run closes are not in its row: 9 of 94 calls in the two runs of 24-dic-2026, about 4 % of that job's tokens. **Everything here tolerates the table not existing** (the code can reach production before the 6C17 SQL): without it the row is not written and the check is skipped, with a `warn`.

**Hot reload**: When a job's cron expression or enabled flag is updated via the admin API (`PUT /api/admin/jobs/:jobName`), the scheduler automatically reloads — stopping all current cron tasks and re-registering from the database. No server restart needed.

**Where the live schedule lives**: in the `job_runs` table, not in the code. `seed-jobs.ts` carries `update: {}` on purpose, so it only inserts jobs that do not exist yet -- editing the seed changes nothing in an environment that already ran it. Two consequences:

- **A cron in `seed-jobs.ts` can silently differ from what production runs.** On 2026-09-07 `social_auto_post` had been re-scheduled from the admin panel months earlier and the file never found out. Read the table before assuming the file is the truth.
- **Hot reload only covers the admin API path.** A schedule written straight to the database -- SQL, a Prisma script -- is invisible to the running process, because `initScheduler()` reads the table once at startup and never re-reads. Such a change needs a process restart; a backend deploy does one. Prefer the admin API, which reprograms in place.

**Cron expressions are read in Chile time** (`America/Santiago`). Both `cron.schedule()` calls in `jobs/scheduler.ts` pass `config.scheduler.timezone`, so what you type in the admin panel is local time -- no mental conversion. Override with `SCHEDULER_TIMEZONE` (e.g. back to `UTC`) without a deploy of new code.

Until 2026-09-08 neither call passed a timezone, so node-cron used the process clock -- UTC on the App Service -- while `/admin/jobs/server-time` reported `America/Santiago`. A schedule edited from the panel ran three or four hours earlier than its author intended.

**Why a timezone and not baked-in arithmetic:** Chile is UTC-3 in summer (from the first Sunday of September) and UTC-4 the rest of the year. Subtracting hours by hand works until April, when every job silently shifts by one hour. With the timezone, 08:00 stays 08:00 year-round.

**Changing the timezone moves every job.** The live schedules are cron strings in `job_runs`, and the timezone decides how they are read -- so the stored values must move in the same maneuver, or every job shifts by the offset.

**Manual triggers**: Every job can be triggered via `POST /api/admin/jobs/:jobName/run`, which runs the job in the background regardless of schedule.

## Registered Jobs

> **The cron expressions in this table are documentation, not the live schedule.**
> The running value lives in `job_runs` and the admin panel edits it there;
> `seed-jobs.ts` upserts with `update: {}`, so it only ever creates jobs that
> don't exist yet. The two already disagree — the seed says `0 0 * * *` for
> `cleanup_auth_data` while this table says 3am — and neither is authoritative.
> Query `job_runs` to know what actually runs. Since `05f167f` the expressions
> are read in **America/Santiago**, not UTC.


| Job Name | Handler | Default Schedule |
|----------|---------|-----------------|
| `crawl_feeds` | `runCrawlFeeds` | `0 */6 * * *` (every 6h). Throws after crawling when more than `CRAWL_MAX_FEED_ERROR_RATIO` (0.5) of the active feeds ended their last crawl unable to download the feed (6B5). See `content-extraction.md` |
| `preassess_stories` | `runPreassessStories` | Configurable. Throws (so `lastError` and the alert fire) when the first pass lets through under 50 % of the queue or makes no progress at all, or when the queue was over `PREASSESS_MAX_STORIES_PER_RUN` (1,000; the run takes the most recent and leaves the rest, 6B1); stragglers in later passes only warn. See `llm-analysis.md` |
| `assess_stories` | `runAssessStories` | Configurable. Throws (so `lastError` and the alert fire) when fewer than 50 % of the assessments succeed (inclusive floor: exactly half passes); a few stragglers only warn. See `llm-analysis.md` |
| `select_stories` | `runSelectStories` | Configurable |
| `publish_stories` | `runPublishStories` | Configurable |
| `social_auto_post` | `runSocialAutoPost` | Configurable |
| `bluesky_update_metrics` | `runBlueskyUpdateMetrics` | Configurable |
| `mastodon_update_metrics` | `runMastodonUpdateMetrics` | Configurable |
| `generate_newsletter` | `runGenerateNewsletter` | `0 4 * * 6` (Saturday 4am) |
| `cleanup_auth_data` | `runCleanupAuthData` | `0 3 * * *` (daily 3am) — purges expired refresh tokens + magic links (Ley 21.719 storage limitation) |
| `cleanup_subscriptions` | `runCleanupSubscriptions` | `30 3 * * *` (daily 3:30am) — purges unconfirmed expired pending/alert subscriptions |
| `cleanup_analytics` | `runCleanupAnalytics` | Weekly — deletes `daily_visitors` rows older than `ANALYTICS_VISITOR_RETENTION_DAYS` (12 months) |
| `cleanup_audit_log` | `runCleanupAuditLog` | Weekly — deletes `audit_log` rows older than `AUDIT_LOG_RETENTION_DAYS` (12 months). Until 2026-09-11 **nothing** purged that table: it grew without a retention period holding `actor_email` and `ip_hash` |
| `ingest_agenda` | `runIngestAgenda` | Daily — "Incidencia Internacional" ingest (RSS/iCal + OHCHR scrape + LLM enrich) |
| `agenda_weekly_digest` | `runAgendaWeeklyDigest` | `0 9 * * 5` (Friday 9am) — weekly agenda teaser to social channels (once per ISO week) |
| `measure_queue_depth` | `runMeasureQueueDepth` | `45 6 * * *` (daily 6:45; production pre-assesses at 4:00, so it measures what that run left plus what arrived since) — counts `fetched` stories in the pre-assessment window and leaves it in `job_run_events.queue_depth` (6B3). Throws when the queue is over `QUEUE_DEPTH_ALERT` (default: the per-run cap, 1,000) or grew on each of the last 3 daily measurements and is already over `QUEUE_GROWTH_MIN` (260, the steady-state maximum measured on 2026-10-13). Without that floor, if daily values were independent, four in a row increasing would come up once every 24 days by chance. A job of its own so it also fires when `preassess_stories` is disabled. Seeded in production by migration `20261206000000_job_run_events` |
| `google_news_discover` | `runGoogleNewsDiscover` | Seed `0 */8 * * *`, **enabled**. Thematic searches on Bing News RSS (`googleNewsSearch.ts`; the job name is historical) that complement the feeds: new articles enter as `fetched` stories under the virtual «Google News» feed and go through the normal pipeline. Needs that feed to exist (`setup-google-news-feed.ts`, run once) |
| `instagram_update_metrics` | `runInstagramUpdateMetrics` | Seed `0 */6 * * *`, **disabled**. Refreshes the metrics of published Instagram posts; a no-op when Instagram is not configured. How posts the API no longer returns are counted: `instagram.md` |
| `instagram_refresh_token` | `runInstagramRefreshToken` | Seed `30 2 * * *`, **enabled**. Daily. It renews when `daysLeft` ≤ `config.instagram.tokenRefresh.thresholdDays`, or when no expiry is known yet (to start tracking one); on every other day it asks Meta whether the token works (B2, 22-dic-2026), because Meta can invalidate it before its date. **Throws** (so the alert fires) when the token expired, when Meta rejects it, and, with a different message, when it could not ask (`instagram.md`). A token younger than 24 h is left for the next day instead of alerting |
| `linkedin_update_metrics` | `runLinkedInUpdateMetrics` | Seed `0 */6 * * *`, **disabled**. A no-op when LinkedIn is not configured. With a personal profile as author, `getOrgPostMetrics` returns early without calling the API (comment in `linkedinCheckToken.ts`) |
| `linkedin_check_token` | `runLinkedInCheckToken` | Seed `0 3 * * *`, **enabled**. Introspects the member token and **throws** when it is inactive or has `config.linkedin.tokenCheck.thresholdDays` days or fewer left, every day inside that window. It does not renew: reauthorize from the admin panel (`linkedin.md`). Without the app credentials it only logs a warning |
| `facebook_update_metrics` | `runFacebookUpdateMetrics` | Seed `0 */6 * * *`, **disabled**. A no-op when Facebook is not configured |
| `facebook_check_token` | `runFacebookCheckToken` | Seed `30 3 * * *`, **enabled**. Same behavior as the LinkedIn check, with `config.facebook.tokenCheck.thresholdDays`. A system-user token never expires: there is no date to watch and the job only confirms it is still valid (`facebook.md`) |
| `send_newsletter` | `runSendNewsletter` | Seed `0 9 * * 1,4`, **disabled**. Whole pipeline in one run: create → assign → select → content → HTML → `sendLive`, then marks it `published` and refreshes the stats of recent sends from Brevo (a Brevo failure there does not fail the job). Skips when an edition was already published today. Title «Impacto Indígena News — <date>». See `newsletter-podcast.md` |
| `send_weekly_newsletter` | `runSendWeeklyNewsletter` | Seed `0 6 * * 1`, **enabled**. The same pipeline, titled for the week that just ended: «Impacto Indígena News — Semana N° NN (range)». Skips when a «Semana N°» edition was already published this week. The comment at the top of the handler used to say «Voces Indígenas» and `0 9 * * 1`; fixed 18-dic-2026 to match the code and the seed (the live cron is the `job_runs` row) |
| `send_community_digest` | `runSendCommunityDigest` | Seed `0 5 * * 1`, **enabled**. One email per user covering the last 7 days of every community they belong to (up to 5 highlights each; the same visibility filter as the community page, plus the brand showcase when D5 is on). Communities the user excluded (`digestExclusion`) are left out and users with nothing new are skipped. Members of a `PUEBLO` community without `consentedAt` get nothing: belonging reveals ethnic origin, which is sensitive data. The subject is fixed («Tu resumen semanal») and never names a community |
| `send_alerts` | `runSendAlerts` | Seed `0 6 * * *`, **enabled**. Calls `sendDailyAlerts()` in `services/alerts.ts`. Each alert's unsubscribe link carries a token (`?unsubscribe_token=`) |
| `reconcile_community_reviews` | `runReconcileCommunityReviews` | Seed `17 * * * *`, **disabled** (migration `20261004000000`). Reconciles the per-vertical retention (D4): creates missing rows, re-evaluates stale machine decisions and deletes the ones for stories that no longer fit; it never touches a human decision. Does nothing while no vertical is under review. See `community-review.md` |
| `brand_lane` | `runBrandLane` | Seed `30 1,7,13,19 * * *`, **disabled** (migration `20261013000000`). The brand lane (D5): judges with each brand's criteria what the global pipeline already closed and picks each day's items; it only adds. It does not call the model without `D5_ENABLED=true`, a vertical switched on in `community_brand_criteria` and loaded guidelines. No `.context` file covers it yet: the behavior is in `services/brandLane.ts` and the handler comment |

Every key of `JOB_HANDLERS` must have a row in this table: `seed-jobs.test.ts` fails when one is missing. Until 13-dic-2026 it listed 16 of the 31 handlers.

## Adding a New Job

1. Create handler in `server/src/jobs/yourJob.ts` exporting an `async function runYourJob(): Promise<void>`
2. Register handler in `server/src/jobs/handlers.ts` by adding to the `JOB_HANDLERS` map
3. Add a row to `job_runs` table (via migration or seed) with `jobName`, `cronExpression`, and `enabled`
4. Add its row to the «Registered Jobs» table above (`seed-jobs.test.ts` enforces it)

## Admin API

| Endpoint | Description |
|----------|-------------|
| `GET /api/admin/jobs` | List all jobs with status, last run times, errors |
| `PUT /api/admin/jobs/:jobName` | Update cron expression or enabled flag |
| `POST /api/admin/jobs/:jobName/run` | Manually trigger a job (runs in background) |

## Concurrency

LLM-powered jobs (preassess, assess, select) process work items in parallel using a counting semaphore to cap concurrent LLM calls. Default concurrency is 10 per job type, configurable via environment variables:

| Env Var | Default | Controls |
|---------|---------|----------|
| `CONCURRENCY_PREASSESS` | 10 | Max concurrent pre-assessment batches |
| `CONCURRENCY_ASSESS` | 10 | Max concurrent full assessments |
| `CONCURRENCY_SELECT` | 10 | Max concurrent selection groups |
| `LLM_DELAY_MS` | 500 | Minimum delay between LLM calls (serialized) |

Set any concurrency to `1` for sequential processing (original behavior). The rate limiter serializes delays across all concurrent workers via a timestamp-based approach (`nextAvailableTime` in `llm.ts`), so each LLM call waits at least `LLM_DELAY_MS` after the previous one regardless of concurrency level. All jobs use `Promise.allSettled` so individual failures don't abort the batch.

The Semaphore utility is at `server/src/lib/semaphore.ts`.

## Key Files

| File | Role |
|------|------|
| `server/src/jobs/scheduler.ts` | Core scheduler: init, cron registration, overlap prevention, hot reload |
| `server/src/jobs/schedulerGuard.ts` | El candado: si este proceso puede programar jobs (producción, base local u opt-in) |
| `server/src/jobs/handlers.ts` | Shared `JOB_HANDLERS` map (job name → handler function) |
| `server/src/jobs/jobService.ts` | Service layer for job CRUD and manual triggering |
| `server/src/lib/notify.ts` | Webhook and email for job failures (`notifyJobFailure`), for channel alerts (`notifyChannelAlert`) and for a run that spent more than usual (`notifySpendAlert`); email only for an Instagram post that went out incomplete (`notifyIncompleteInstagramPost`, not a job failure: see `instagram.md`) |
| `server/src/lib/channelAlert.ts` | `ChannelAlertError`, the fix text of each channel (`CHANNEL_FIX`) and `tokenRejected()` |
| `server/src/jobs/crawlFeeds.ts` | RSS crawl job handler |
| `server/src/jobs/preassessStories.ts` | Pre-assessment job handler |
| `server/src/jobs/assessStories.ts` | Full assessment job handler |
| `server/src/jobs/selectStories.ts` | Selection job handler |
| `server/src/jobs/publishStories.ts` | Publish job handler |
| `server/src/jobs/socialAutoPost.ts` | Unified social media auto-post job handler |
| `server/src/jobs/blueskyAutoPost.ts` | Legacy Bluesky-only auto-post (unused) |
| `server/src/jobs/blueskyUpdateMetrics.ts` | Bluesky metrics update job handler |
| `server/src/jobs/mastodonUpdateMetrics.ts` | Mastodon metrics update job handler |
| `server/src/jobs/generateNewsletter.ts` | Automated weekly newsletter generation job handler |
| `server/src/routes/admin/jobs.ts` | Admin API for job management |
