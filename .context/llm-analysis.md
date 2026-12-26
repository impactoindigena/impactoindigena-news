# LLM Analysis Pipeline

The analysis pipeline uses LangChain + OpenAI to evaluate story relevance through three stages. All stages use `withStructuredOutput` + Zod schemas for reliable parsing. Schema `.describe()` annotations carry format guidance (including Markdown instructions for longer text fields), so prompts use declarative constraints rather than procedural step-by-step instructions.

## Model Configuration

Configuration is centralized in `server/src/config.ts`. Three model tiers are available:

| Tier | Default Model | Reasoning Effort | Used By |
|------|--------------|-----------------|---------|
| Small | `gpt-5-nano` | `medium` | Reclassification (issue + emotion only) |
| Medium | `gpt-5-mini` | `medium` | Pre-assessment (includes issue assignment) |
| Large | `gpt-5.2` | `medium` | Full assessment, selection, podcast script |

Environment variables:
- `OPENAI_MODEL_SMALL` — default `gpt-5-nano`
- `OPENAI_MODEL_MEDIUM` — default `gpt-5-mini`
- `OPENAI_MODEL_LARGE` — default `gpt-5.2`
- `LLM_DELAY_MS` — rate limit delay between calls (default 1000ms)

## Prompts Directory

Prompt templates live in `server/src/prompts/`:

| File | Contents |
|------|----------|
| `shared.ts` | `Guidelines` interface, `buildGuidelinesXml()`, `escapeXml()`, `containsChineseCharacters()` |
| `preassess.ts` | `buildPreassessPrompt()` — batch screening + issue classification |
| `reclassify.ts` | `buildReclassifyPrompt()` — issue + emotion reclassification (no rating) |
| `assess.ts` | `buildAssessPrompt()` — full analysis |
| `select.ts` | `buildSelectPrompt()` — editorial curation |
| `podcast.ts` | `buildPodcastPrompt()` — podcast script generation |
| `index.ts` | Barrel re-exports all builders and types |

## Schema-Driven Format Guidance

The Zod schemas in `server/src/schemas/llm.ts` use `.describe()` to tell the LLM how to format each field. Key format decisions:

- **Markdown output**: `factors`, `limitingFactors`, `relevanceCalculation`, and `relevanceSummary` use Markdown with bold labels (e.g., `**Factor name:** explanation`)
- **Plain text**: `summary`, `quote`, `relevanceTitle`, `marketingBlurb` remain plain text
- **Emotion tags**: The five emotion definitions are embedded in the schema description

## Subject and Geography Are Two Axes

`Story.issueId` holds the **subject**; `Story.countryFocus` holds the **country** (ISO 3166-1 alpha-2, or null). A story belongs to its subject section through the issue and to a geographic section through the country, so it can appear in both.

Before 2026-08-16 the country was just another issue, competing for the same single slot: a Chilean story about land rights landed in Chile Intercultural and vanished from Derechos Indígenas. Measured across the 2000 published stories, **94 carried Chilean markers while sitting in other sections, absent from their own**, and the 367 inside Chile Intercultural had no subject at all.

Rules that keep this working:

- **The classifier never sees geographic issues.** `GEOGRAPHIC_ISSUE_SLUGS` (in `lib/country-focus.ts`) is filtered out of the `<ISSUES>` block. Offering a country-shaped option while instructing the model to classify by subject is a contradiction, and GPT-5 models burn reasoning tokens reconciling contradictions rather than ignoring one.
- **Country normalization is code, not prompt.** The model answers with a name ("Chile"); `normalizeCountry()` maps it to `"CL"` and rejects non-countries ("global", "América Latina", "Amazonía"). Same lesson as the title guardrail: a binary rule belongs in code.
- **Unrecognized means null, and null is fine.** Most articles are regional or global. A wrong country files a story under another nation; no country merely leaves it out of its own section. Prefer not marking.
- **Section membership lives in one place**: `buildIssueCondition()` in `services/story.ts`. It already had two paths (own issue, feed issue); the country is a third.

Backfill for stories predating the split: `npm run migration:backfill-country --prefix server` (simulation by default).

## No Topic Is the Fallback Bin

The four subject topics are Cambio Climático, Derechos Indígenas, Economías Indígenas and — since 2026-09-01 — Cultura y Conocimientos Ancestrales. The fifth issue, Chile Intercultural, is geographic and the classifier never sees it.

Culture was added because the pipeline was already collecting that material and had nowhere to file it. `preassess.ts` explicitly rates language, art, literature, archaeology and heritage at 5 or above, but the classifier was offered only three destinations, and Economías Indígenas was the one whose stored criteria admitted anything: its first criterion read *"Impacto económico **y social** en comunidades indígenas"*. Measured on 2026-09-01 over the 200 most recent stories in that section: **62 were economic, 31 borderline, 107 were not** — poetry, museums, powwows, film, sport.

Rules that keep this from happening again:

- **Economics requires the economic activity to be the central subject.** Selling something is not enough. A food festival, an art fair or a museum show is culture, even with ticketing and crafts on sale. `CLASSIFICATION_BLOCK` states this as a cut rule, not as a hint.
- **Nothing is the destination by default, and Economías least of all.** An article that fits none of the four goes to Derechos Indígenas, the most general one. This is written into the prompt because a taxonomy with no declared fallback grows one by itself, and it picks the loosest description.
- **The stored criteria reach the classifier.** `formatIssuesBlock()` sends `Issue.evaluationCriteria` into the prompt, so editing that DB field changes classification behavior. It is prompt surface, not just reader-facing copy.
- **Reclassification carries the same rules.** `buildReclassifyPrompt()` includes `CLASSIFICATION_BLOCK`. Until 2026-09-01 it did not: the tool for fixing wrong topics ran without the criteria that define the right one.

Migrations: `npm run migration:seed-cultura --prefix server` creates the topic and tightens Economías; `npm run migration:retema --prefix server` re-files existing stories. Both simulate by default.

## Title Capitalization Guardrail

Titles go through `fixCapitalization()` (`server/src/lib/title-capitalization.ts`) before they are persisted. It is a deterministic whitelist of acronyms and proper nouns — no LLM involved — applied at both write points: `services/analysis.ts` (Spanish) and `services/translation.ts` (English).

It exists because a `.describe()` is a **soft** constraint. Reinforcing the schema rule on 2026-08-10 had a measured effect of zero: 12% of titles kept shipping `en chile`, `estudio de ufal`. Binary rules need code, not instructions.

Two traps when working on this file:

- **Word boundaries must be Unicode-aware.** JavaScript's `\b` treats accented vowels as non-word characters, so entries ending in one (`Perú`, `Canadá`) never matched. Use the `NOT_LETTER_BEFORE` / `NOT_LETTER_AFTER` lookarounds, never `\b`.
- **Never measure the guardrail with its own whitelist.** Running `fixCapitalization()` over published titles to count what's still broken always returns zero — a whitelist can only miss terms it doesn't know. Measure the whole defect class instead: acronyms and place names in lowercase, listed or not.

## Translation Guardrail

`services/translation.ts` translates the six display fields (`titleLabel`, `title`, `summary`, `quote`, `marketingBlurb`, `relevanceSummary`) into `*En` columns right after publish (`jobs/publishStories.ts`). Two defenses, both added 2026-10-12 after measuring on the public API that 3131 of 3958 published stories had `title_en` identical to `title`:

- **Output fields are named differently from the input fields** (`titleEn`, never `title`), and the translator gets its role through a `SystemMessage`. From 2026-05-10 (`a1a2a73`, `functionCalling` forced for Azure compatibility) to 2026-10-12 the schema reused the input names and gpt-4o-mini filled the function by copying the Spanish values. Reproduced live on 3 stories: 3/3 copies with the same names, 0/3 with `*En` names plus the system message. `functionCalling` stays; what changed is what the model receives.
- **Deterministic copy check at the write point, decided by the summary.** If `summaryEn` equals the Spanish `summary` (case- and whitespace-insensitive), nothing is written and `TranslationUnchangedError` is thrown, whether or not the title came back translated; `translateStoriesBatch` counts it as failed and the site falls back to Spanish, which is what was already happening. A title identical on its own does **not** reject (2026-10-20): a title made of proper nouns ("Tapati Rapa Nui 2026") is legitimately the same in both languages, and until then it sank the whole story, translated summary included. A 2-3 sentence summary is never legitimately identical, so it is the discriminator; a story with no summary has nothing to discriminate with and passes. `titleLabel` is exempt for the same reason ("COP30"). The error still names every copied field (`fields`), which the backfill prints per story.

- **The Spanish quote is in Spanish (B93, 2026-12-25).** This one acts earlier, in `assessStory()`, not in the translator. Since the site moved to Claude, 128 of 180 published stories from outlets in English came out with the quote in English on the Spanish page (1 of 35 among those crawled in the week before), and some from Brazil in Portuguese. The prompt asked for "la cita exacta" and, two lines below, to translate; it now asks for one thing, but that is a soft rule and its effect could not be measured outside production. The guarantee is code: `citaSinTraducir()` (`lib/idiomaDeLaCita.ts`) looks at the linking words of the quote and, for short ones, whether it is verbatim in an article written in another language; `citaEnEspanol()` (`services/citaEnEspanol.ts`) then translates it with the small model and checks the answer the same way. No extra call when the quote is already in Spanish. If no usable translation comes back the story is saved **without a quote**. Measured on the 5,933 published quotes: 398 flagged, one of them already in Spanish, which comes back unchanged. The log line `cita en otro idioma` counts how often the model ignores the instruction.

- **The English quote comes from the article, not from the round trip (B89, 2026-12-24).** The site translates from Spanish, so with an outlet in English the quote went English → Spanish → English and came back in other words, in quotation marks and under the person's name. Measured that day on 180 published stories with an English original: in 119 the English quote was not verbatim. `citaDelOriginal()` (`lib/citaOriginal.ts`) uses the translation the model already returned to *find* the sentence in `sourceContent` (shared content words, ≥ 0.4 for something a person said, ≥ 0.6 for a sentence of the article) and saves the article's own words. No extra model call, and the article is not sent to the translator. What a person said is only searched inside quotation marks: the reporter's prose is never put in someone's mouth. When in doubt it returns `null` and the translation stays: article not in English, nothing similar enough, sentence over `MAX_QUOTE_CHARS`, a sentence that trips the lock on minors and victims, or one that names someone the published story does not name. On those 119 it replaces 74; the other 45 are mostly paraphrases the analysis step had already saved as a quote (B63), which this does not fix. It runs when a story is translated: older stories keep their English quote until they are translated again.

- **Whose words they are (B91, 2026-12-24).** Rereading the published quotes one by one showed what `citaDelOriginal()` could still get wrong, and it now refuses, keeping the translation: words said by **another person** quoted in the same article (the narration around the quote must name the speaker in `quoteAttribution`; below 0.7 similarity the name must be within three paragraphs), narration swallowed by a nested quote, letters already broken in the outlet's page (`SÃ¡mi`), article sentences with an unclosed quote or that start with a bare «He/It…», and fragments under five words. Limit: in an article extracted as a single block, the speaker's name appears somewhere in it and the check passes.

- **Retry on a malformed answer (2026-11-23).** Both calls (`translateStory` and `translateStoryBody`) run inside `withRetry()` with `retryOn: isRetryableLLMError` (`lib/retry.ts`): network, 429/5xx, and also `OutputParserException`, the model answering outside the schema. Two retries at most (`TRANSLATION_RETRIES`). The first day on Claude, 3 of 30 translations came back with stray tags inside the JSON (`</summaryEn><parameter name="quoteEn">`) and the story stayed without English. The copy check is not retried: it runs after the call, and a copy is a decision of the model, not a glitch. `isOutputParsingError` is kept out of `isRetryableError` on purpose: each retry is another paid call, so each caller opts in.

- **Retry of earlier failures (2026-11-23).** `translateStoriesBatch` only ever saw the stories of its own publish run, so a story whose translation failed (after the retries above) stayed Spanish-only forever: that day the homepage's featured story showed in Spanish with the site set to English. Every run of `publish_stories`, even one with nothing new to publish, now calls `translateRecentUntranslated()`: published stories published or changed in the last `TRANSLATION_CATCHUP_DAYS` days (default 3) with `titleEn` still null, highest relevance first, at most `TRANSLATION_CATCHUP_LIMIT` (default 10), excluding the stories this run already tried. It runs before the homepage snapshot, and on a run with nothing new the snapshot is rebuilt only if something was translated. A failure there is logged and never fails the job. 0 (or an unparseable value) in either variable turns it off. It only looks at a missing `titleEn` on stories that have a Spanish title: a story without one can never get `titleEn`, so it would be retranslated on every run of the window and counted as translated. Copies of the Spanish, and stories without a title, are still the backfill's job. Known residue: if the model returns an empty `titleEn` for a titled story, the call succeeds, the title stays null and the story is retried (and counted as translated) until it leaves the window, at most ~6 extra small-model calls.

- **Editing a story redoes its English (B64, 2026-12-24).** The admin form has no English fields, and the retry above only looks at a missing `titleEn`, so a story corrected in Spanish kept the error in English: eight of them that day. `updateStory()` now compares the six fields in `CAMPOS_QUE_SE_TRADUCEN` with what is stored (the panel sends every field, touched or not). If any changed, it nulls the six `*En` columns in the same write and calls `retranslateInBackground()` when the story is published. Between the save and the new translation (seconds), the English site shows the corrected Spanish, never the old error. The save does not wait for the model and never fails because of it.
  - **A translation is written only if the Spanish is still the one that was translated** (`where` with the six fields; otherwise `SpanishChangedError`, nothing written). Without it, two quick saves could end with the English of the first.
  - **The retry window counts from `datePublished` or `updatedAt`**, so an old story whose retranslation failed is picked up by the next publish run instead of staying in Spanish forever.
  - It covers `PUT /api/admin/stories/:id` only. A re-assessment or a script that writes Spanish directly does not go through it.

The unit test mocks the LLM, so it cannot catch the model copying; only the write-point check can. Backfill of the 290 untranslated and the copied ones: `npm run translations:backfill` (dry run, no model calls) then `npm run translations:backfill:apply`, optionally `-- --limit N` or `-- --limit=N`. The backfill uses the same summary-based criterion to decide what counts as a copy. `--limit` is parsed by `lib/cli-args.ts` (`parseLimitArg`): no value, or anything that is not an integer ≥ 0, aborts before the database is opened. Until 2026-10-20 `--limit=20` or `--limit veinte` silently meant "no limit".

## Publication Date and Year Guardrail (2026-10-25)

Measured on 2026-10-25 over all 4686 published stories (`/api/stories`, 47 pages of 100): 78 name a year later than their publication year somewhere in `title`, `summary` or `relevanceSummary`. 77 are legitimate (a 2027 budget, an election, a 2024-2038 plan, "Se planeó un panel en 2027"). One is not: `argentina-aprobo-ley-que-facilita-desalojos-expres-a-indigenas`, published 2026-10-25 from a source dated 2026-10-23, whose `summary` and `relevanceSummary` open with "En 2027, la Cámara de Diputados aprobó…". The source's own dateline carries the typo ("23 de octubre de 2027") and the model took it; it had nothing to check it against.

Two causes, two fixes:

- **The prompt gave a fresh story no date at all.** `<TEMPORAL_CONTEXT>` existed only for stories 3+ months old. It is now always present (`prompts/assess.ts`): today's date; the feed's publication date when known, which the model is told overrides anything the body says and to return unchanged as `publicationDate`; and the past-tense / year instructions only when the age warrants them, as before. `buildAssessPrompt` takes `now` so tests can pin the date.
- **The model's `publicationDate` overwrote `sourceDatePublished`**, so the typo could be stored as the source date. `parseLlmPublicationDate()` (`lib/future-year.ts`) rejects any date after today (one day of tolerance) in addition to the `1970` sentinel. Whether an LLM-read date should ever override a feed-provided date at all is an open design question; today it still does when the date is plausible.

**Deterministic guardrail at the write point** (`assessStory`, `rescoreStory`): `stripImpossibleHistoricalYear()` removes the leading historical marker "En AAAA, " from a sentence that narrates in the preterite with no future verb, when AAAA is later than the reference year (feed date, else the accepted LLM date, else today). That is exactly the template the prompt teaches for old stories ("En 2023, líderes mapuches firmaron…"), and a preterite placed in a future year is impossible by construction. It touches nothing else on purpose: the trailing form "… en 2027" dates the object rather than the verb, and all 11 live cases of it were legitimate (two of them with a preterite: "invitó a … impulsar al partido Morena en 2027"); edition and budget years ("presupuesto 2027", "Plan 2024-2038", "Amazônia 2030") are never touched. Calibrated against the 78 live cases, it would change exactly the two Argentine fields and nothing else. Every stripped field is logged (`stripped an impossible historical year`), and whatever still names a later year is logged too (`analysis names a year after the publication year`), so the residue is measured in the logs instead of discovered on the site.

Limit of the measurement: it only sees years *later* than publication. A wrong *earlier* year ("En 2024, …" for a 2026 event) is invisible without reading the source and is not covered.

## Person Rules Guardrail (2026-11-06)

**Spec:** `EthnicityOnlyFromWithin`, `MinorsAndVictimsByRole` (story-pipeline.allium), `PostsFollowThePersonRules` (social-posting.allium). **Plan and measurement:** `.plans/2026-11-06_origen-etnico-menores-victimas.md`.

Safeguards 2 and 3 of the legitimate-interest assessment (EILE v1.2, §7), adopted as an editorial rule by the director on 2026-11-06. Until that day the title schema and the Facebook prompt said «no atribuyas pertenencia étnica que la fuente no afirme», which means the opposite: if the source says it, attribute it.

- **The rule, once:** `REGLA_PERTENENCIA` and `REGLA_MENORES_VICTIMAS` (Spanish), `PERSON_MEMBERSHIP_RULE` and `MINORS_VICTIMS_RULE` (English) in `prompts/shared.ts`. They go in the `.describe()` of title, summary and quote attribution (the schema weighs more than the prompt) and in every prompt that writes about people. `prompts/reglas-personas.test.ts` fails if a prompt loses them or if the old wording comes back.
- **The guardrail:** `lib/personasSensibles.ts`, deterministic, applied at every write point (`assessStory`, `translateStory`, story body, carousel, Bluesky, Mastodon, Facebook, LinkedIn, Instagram caption). It **edits, never rejects**: a quote attribution («Nombre, cargo») loses the ethnic label unless the role names an organization or community or is a traditional authority; a title, summary, blurb or post loses the label glued to a person's name, only after a closed list of singular person roles (`ROL_PERSONA`); a minor's or victim's name after «la niña», «el adolescente», «la víctima» is removed when the text speaks of a crime. A quote (`quote`, `quoteEn`) is never rewritten for membership, only for minors and victims.
- **It only looks at the label in lowercase** (plus a capitalized people name glued to a role and a name, because `fixTitleCapitalization` capitalizes «Mapuche» first). «Ministerio de los Pueblos Indígenas» is a proper noun and is left alone.
- **Logged without text:** `candado de personas: …` with the field and the change type, never the name.
- **Measured** with `npx tsx src/scripts/medir-personas-sensibles.ts` (simulation, reads the public API or `--archivo`): on the 500 latest it changes 41 stories, all labels on persons. Known false positive: «gerente indígena de Antioquia» (an office). Known misses: a people not in the list stays («candidata Arawak»). The first version accepted any lowercase word as a role and touched «defensa indígena Ngäbe-Buglé»; the closed role list fixed it, and those cases are now negative tests.
- **What it cannot do:** know whether the source shows the person presenting themselves that way. It prefers not to attribute, which is the bias the EILE asks for.

## «Indígena» Needs Support in the Source (2026-12-24)

**Spec:** `IndigenousOnlyWithSourceSupport` (story-pipeline.allium). **Code:** `lib/respaldoIndigena.ts`, called in `assessStory` after the local media bonus and the person rules, before the embedding.

The model added «indígena» on its own: «familias indígenas» where the outlet said «familias campesinas», «equipos indígenas» for the rugby teams of Samoa and Fiji. The carousel and the story body already had this lock; the title and the summary did not.

- **In the face** (label, title, summary): relevance is capped at `selection.relevanceMin - 1`. It is the prompt's REGLA_FUNDAMENTAL enforced in code. Nothing is deleted or rewritten.
- **In secondary text** (blurb, relevance summary, one reason): that text is removed. The site already falls back to the summary.
- **Support is wider than in the carousel** (`storyCarouselGuards.ts`, which stays stricter on purpose: it asks for the outlet's own words). It accepts «tribe», «adivasi», «Alaska Native», «comunidad nativa» and broken accents (`ind\uFFFDgenas`). A people outside `PUEBLOS` counts only when the article names the group («Chepang community»), never as a surname.
- **Measured** on the 1,000 latest published stories (2026-12-24): 15 capped, 17 lose a secondary text, 24 could not be compared because the outlet did not serve the article. The 15 were read against their source: none had support. The carousel lock as it was would have added 12 false alarms.
- **What it cannot do:** see a source that says «indígena» about someone else, or a wrong people name (it only looks at the generic word). It does not run in `rescoreStory` or on what a person writes in the panel.
- **Logged without text:** `freno «indígena»: …` with the story id and the fields.

## Shared Batch Classification

Both pre-assessment and reclassification use `runBatchClassification()` in `analysis.ts` — a generic helper that handles DB fetching, issue slug resolution, batching, semaphore-gated concurrent LLM calls, progress reporting, and DB transaction writes. Callers provide the LLM instance, schema, prompt builder, and an update function that determines which fields to write per story. The `fallbackToFeedIssue` option controls whether stories omitted from the LLM response get their `issueId` overwritten to the feed default (enabled for pre-assessment, disabled for reclassification to preserve existing assignments).

**A batch that fails reports every story in it as failed** (`count` = batch size, since 6-dic-2026). It used to report `count: 1`, so the admin bulk tasks (`bulkPreAssess`, `bulkReclassify`, `bulkTagEmotions`, which sum these events in `taskRegistry`) showed «1 failed» for a dead batch of 10 and left the other 9 uncounted. The scheduled `preassess_stories` job does not depend on these events: it compares results against the queue and fails under 50 % on the first pass.

## Token Usage per Call (checked 6-dic-2026, item 6A7)

**The data exists; the pipeline throws it away.** With `LLM_PROVIDER=anthropic`, `ChatAnthropic` (`@langchain/anthropic` 1.5.1) puts `usage_metadata` on every non-streaming `AIMessage` (`dist/utils/message_outputs.js`, `buildUsageMetadata`):

| Field | Meaning |
|---|---|
| `input_tokens` | **All** input: plain + cache creation + cache read |
| `input_token_details.cache_creation` / `.cache_read` | The cached part, priced differently from plain input |
| `output_tokens` | Output |

But `withStructuredOutput(schema)` returns only the parsed object. Only the calls that pass `includeRaw: true` see the usage: `storyBody.ts`, `storyCarousel.ts` and two measuring scripts. The pipeline (`runBatchClassification`, `assessStory`, `selectStories`) and the rest of the ~41 `withStructuredOutput` call sites do not.

For per-run tokens and cost (6B2) there are two ways in:
- **One place:** a LangChain callback on the model built in `createLLM` (`services/llm.ts`). `handleLLMEnd` receives the generation's message with its `usage_metadata`, whatever the call site does with the output. This is the recommended one.
- **Per call:** `includeRaw: true` at every call site. More edits, and each site must then handle `parsed: null` itself (see `storyCarousel.ts`).

Cost needs the cache split: `input_tokens` already includes the cached tokens, so pricing `input_tokens` at the plain rate overstates a cache-heavy call. Not verified in this check: which provider production runs today (`LLM_PROVIDER` in `~/apps/news.env` was not read), and what Azure or OpenRouter return.

**Captured since 6-dic-2026 (6B2), the "one place" way.** `createLLM` gives every model a `LlmUsageHandler` (`lib/llmUsageHandler.ts`) that adds each call's `usage_metadata` to the job run in progress. The run is an `AsyncLocalStorage` context that `runJob` opens (`lib/runContext.ts`); calls outside a job (admin panel, scripts, the bulk task queue) have no context and are not counted. Two details that make it work:

- **The handler is awaited** (`_awaitHandler: true`). In `@langchain/core` 1.2.1 a background handler goes to a global p-queue; with the queue busy it runs later, from another task's async context, and can credit the tokens to the wrong run or arrive after the run was saved. The tests do not reproduce that race, so they pin the awaited mode directly.
- **Structured output keeps the handler.** `ChatAnthropic` 1.5.1 builds `withStructuredOutput` and `bindTools` with `this.withConfig(...)`, which wraps the same instance and its constructor callbacks.

At the end of each run `runJob` writes a row to `job_run_events` (tokens, per-model breakdown, cost, queue depth, stories sent) and compares the run's tokens with the job's own history: see `scheduler.md`, «Run history and token check». Cost is priced only from `config.llm.pricesPerMillionUsd` (Haiku 5.5, official price page read 21-nov-2026 and again 24-dic-2026: the price of requests up to 100,000 input tokens; above that it costs five times as much and the code does not know it. The largest is the newsletter: 34,182 input tokens in its two calls on 24-dic, with 75 candidate stories. It grows with that number and is the one to watch); a model without a verified price, or any cache tokens, leaves `cost_usd` null instead of a number that looks exact. It covers chat calls only: embeddings, and the image that `publish_stories` makes only when a story has none of its own (`.context/images.md`), are billed by Azure and are not in it.

## Cost Line Before Adding Volume (6B4, 2026-12-06)

**Rule:** any change that multiplies volume (new feeds, new categories, a new search query, a wider window) carries a cost line before it ships: extra stories per day × cost per story, set against the daily budget the director fixed with the provider. The jump of 3-sep-2026 (eight categories and 96 feeds) went in without one, and the queue-driven cost reached 26 times the August level before anyone looked.

**The line, as an upper bound:**

```
Δ USD/day ≤ Δ stories/day × (usd_per_story[preassess_stories] + usd_per_story[assess_stories])
```

It is an upper bound because it assumes every new story passes pre-assessment and goes to full assessment; indigenous-specific feeds pass far more often than general press, so the bound is the honest number for them. It leaves out what does not scale with input volume (selection, translation and publishing scale with what gets published; embeddings run on Azure at a different price).

**Where each factor comes from — measured, never estimated:**

| Factor | Source |
|---|---|
| Δ stories/day | Each candidate feed's own publishing rate: items with a date in the feed window, `(n − 1) / span in days`. A short window is noisy: say so next to the number |
| usd_per_story | `job_run_events`, last 7 days, with the query below. Needs the 6C17 migration and a week of runs; until then the line has no money figure, only the volume |
| Daily budget | The provider's spend limit, set by the director (Anthropic console). Not in the code |

```sql
-- Costo por historia de cada etapa, últimos 7 días (solo lectura).
SELECT job_name,
       count(*)                                              AS corridas,
       sum(stories)                                          AS historias,
       round(sum(input_tokens + output_tokens)::numeric / nullif(sum(stories), 0)) AS tokens_por_historia,
       sum(cost_usd) FILTER (WHERE cost_usd IS NOT NULL)
         / nullif(sum(stories) FILTER (WHERE cost_usd IS NOT NULL), 0)              AS usd_por_historia,
       count(*) FILTER (WHERE cost_usd IS NULL)              AS corridas_sin_costo
  FROM job_run_events
 WHERE started_at >= now() - interval '7 days'
   AND job_name IN ('preassess_stories', 'assess_stories')
   AND stories > 0
 GROUP BY job_name;
```

`corridas_sin_costo` above zero means a model without a verified price or cache tokens: the per-story figure then covers only the priced runs, say so.

**Applied to the 12 feeds of 6C7 (measured 6-dic-2026 from each feed, with the crawler's own User-Agent; all answered 200):**

| Feed | Items in window | Newest (days ago) | Items/day |
|---|---:|---:|---:|
| Waatea News | 10 | 2.9 | 9.00 |
| Prensa Comunitaria | 12 | 1.8 | 5.36 |
| Native News Online | 10 | 0.6 | 3.73 |
| The Guardian · Indigenous Australians | 20 | 1.0 | 0.75 |
| The Guardian · Indigenous peoples | 20 | 2.2 | 0.62 |
| Agencia Tierra Viva | 10 | 1.9 | 0.59 |
| AIDESEP | 6 | 1.8 | 0.31 |
| Intercontinental Cry | 10 | 38.0 | 0.23 |
| Observatorio Ciudadano | 10 | 2.2 | 0.21 |
| Endémico | 10 | 6.3 | 0.19 |
| IndigenousX | 18 | 17.7 | 0.06 |
| First Nations Major Projects Coalition | 10 | 13.1 | 0.02 |
| **Total** | | | **21.07** |

Against the 50,564 stories evaluated in the 90 days of the source audit (561.8 per day, 2-dic-2026, before 37 feeds were switched off on 6-dic), the twelve add about 3.8 % to the stories entering pre-assessment. Three feeds carry 86 % of it, and their windows are short (Waatea: 10 items in under a day), so their rates are the noisiest. **The money figure is still open:** it needs `usd_per_story` from a week of `job_run_events`. Since pre-assessment cost is proportional to stories sent, the pre-assessment part of the increase is the same ~3.8 % of whatever that stage costs today (a little more, since 37 feeds are gone from the base).

## Analysis Stages

### 0. Reclassification (Batch, Non-destructive)

Re-runs issue classification and emotion tagging without changing ratings or status. Uses the small model. Triggered manually via the admin bulk "Reclassify" action. Does not overwrite any fields for stories the LLM omits from its response.

**Zod schema**: `reclassifyResultSchema` — array of `{ articleId, issueSlug, emotionTag }`

**Use case**: Fix misclassified issues or update emotion tags after issue definitions change, without re-running the full pipeline.

### 1. Pre-assessment (Batch)

Screens multiple stories per LLM call (10 per batch, fewer for Chinese text). `formatArticlesBlock()` spends a budget of `preassess.batchSize`: each article costs 1, or 1.5 if its content has Chinese characters, and goes in only if its cost fits in what is left; one that doesn't fit is left for the next pass. Until 12-oct-2026 the cost was subtracted before comparing with `> 0`, so the 10th article of every full batch never reached the model. In a single call, the LLM classifies each story into the most relevant issue, assigns a conservative rating (1-10), and assigns an emotion tag. Uses the medium model with medium reasoning effort. All stories are batched together regardless of issue — pre-assessment uses only the generic rating scale (1-10 impact criteria), not issue-specific guidelines. Falls back to `story.feed.issueId` if the LLM returns an invalid issue slug.

**Failed batches** (shared by pre-assessment, reclassification and emotion tagging, in `runBatchClassification`): a batch the API rejects with a 400 is about its content and `withRetry` does not retry it, so it is retried story by story; the others pass and the one that fails is logged as `story failed on its own` with its `storyId`. Any other failure logs `batch failed` with the batch's `storyIds`. The known 400 was `Invalid body: failed to parse JSON value`: truncating with `substring` can split an emoji and leave half a surrogate pair, which `JSON.stringify` writes as `\ud83d` and Azure rejects. `sanitizeUntrustedContent()` replaces lone surrogates with U+FFFD, and every crawled text goes through it after truncation (preassess, assess, brand lane). Until 13-oct-2026 one such story sank its batch of 10 in every pass.

**Zod schema**: `preAssessResultSchema` — array of `{ articleId, issueSlug, rating, emotionTag }`

**Per-run cap (6B1, 2026-12-06)**: a run sends at most `PREASSESS_MAX_STORIES_PER_RUN` stories (default 1,000), the most recent of the `fetched` queue (`dateCrawled desc`). Retry passes stay inside that selection: without it, with the queue over the cap, pass 2 would take the next 1,000 and the cap would be worth five times its value. When the queue was over the cap the run throws after persisting its work (same mechanism as the 50 % floor; both messages go together if both apply), so `lastError` and the alert fire. An unreadable cap (not a positive integer) throws before touching the queue instead of running uncapped. Why 1,000: in steady state the queue measured 80 to 260 per run (13-oct-2026, 96 feeds), so one missed run (~520) does not trip it, and a backlog like October's 4,145 drains in four runs. Provisional: review it with the daily queue depth (6B3). Cost of the cap: a story that arrives during a run waits for the next one.

**Threshold**: Only stories rated >= 3 proceed to full assessment.

**Precedence**: Downstream code (assessStory, podcast, RSS feeds) uses `story.issue ?? story.feed.issue`.

### 2. Full Assessment (Individual)

Detailed analysis of a single story. Produces structured fields covering relevance factors, limiting factors, ratings, summary, title, and marketing blurb. Uses the large model with medium reasoning effort.

**Zod schema**: `assessResultSchema` — the largest schema, with detailed `.describe()` annotations guiding Markdown format for analytical fields.

### 3. Selection (Batch)

Takes all recently analyzed stories, formats them as XML with their AI metadata, and asks the LLM to select the top 50% by comparing articles directly. Uses the large model (important final curation step) with medium reasoning effort.

**Zod schema**: `selectResultSchema` — `{ selectedIds: string[] }`

## Issue-Specific Guidelines

Each Issue (topic category) has three prompt sections stored in the database:
- `promptFactors` — relevance factors specific to this topic
- `promptAntifactors` — topic-specific limiting factors
- `promptRatings` — rating criteria (1-10 scale definitions)

These are injected into prompt templates as `<FACTORS>`, `<TOPIC-SPECIFIC LIMITING FACTORS>`, and `<CRITERIA>` XML sections. They are used only in full assessment (stage 2), not in pre-assessment.

## Modifying Prompts or Output Format

To change prompts: edit the relevant file in `server/src/prompts/`. To change output format: update both the prompt AND the Zod schema in `server/src/schemas/llm.ts`. The schema `.describe()` annotations directly affect LLM output format.

See `.context/prompting.md` for GPT-5 prompt design principles that must be followed when modifying prompts.

## Key Files

| File | Role |
|------|------|
| `server/src/config.ts` | Centralized config: model names, reasoning effort, rate limits, batch sizes |
| `server/src/services/llm.ts` | LLM client: `getSmallLLM()`, `getMediumLLM()`, `getLargeLLM()`, rate limiting |
| `server/src/prompts/` | Prompt builders (shared, preassess, assess, select, podcast) |
| `server/src/services/analysis.ts` | Orchestration: runBatchClassification, preAssessStories, reclassifyStories, assessStory, selectStories |
| `server/src/schemas/llm.ts` | Zod schemas with `.describe()` format guidance for all LLM output |


## Guardrail on the classification enums (2026-10-12)

`withStructuredOutput` validates the whole batch against the Zod schema, so one
article with a value outside the enum used to throw an `OutputParserException`
and send the other nine back to `fetched` for the next pass. Measured in
production on 2026-10-12: 888 of 889 pre-assessment batches failed on
`narrativeFrame: "calm"` (the emotion-tag default, copied into the frame for
stories that are not about indigenous peoples), the `fetched` queue reached
8,882 stories and each run re-sent all of them five times. Nothing alerted,
because `Promise.allSettled` swallowed the batches and the job completed.

Two locks, both in code (the prompt instruction is soft and stays soft):

- `schemas/llm.ts`: `EMOTION_TAG_SCHEMA` is `.catch("calm")` and
  `NARRATIVE_FRAME_SCHEMA` is `.nullable().catch(null)`. zod-to-json-schema
  unwraps the catch, so the model still receives the full enum (plus `null` as a
  legal "none applies"); invalid values are corrected at write time. `batch
  complete` logs `noFrameCount` per batch.
- `jobs/preassessStories.ts`: if the first pass lets through fewer than half the
  stories, or the first pass makes no progress at all, the job throws **after**
  persisting what it could, so `lastError`, the panel badge and the failure alert
  fire. Stragglers that never come back right in a later pass (on 2026-10-12, 10 of
  4,145 in one batch Azure rejected with a 400) only log a warning.

`rating` stays strict: a missing rating still fails its batch.

`jobs/assessStories.ts` has the same health floor since 2026-12-01
(`MIN_HEALTHY_RATIO = 0.5`, inclusive). Before that it only threw when *every*
assessment failed, so a run losing 95 % of its stories ended green with a `warn`.
Unlike preassess it makes one pass per run, so the amplification was smaller, but
the failure was just as invisible.

The job also only takes `fetched` stories crawled in the last
`PREASSESS_MAX_AGE_DAYS` days (14, `config.preassess.maxAgeDays`). In steady state
the queue drains every six hours and the window is invisible; it exists so that
the backlog left by the parser failure is not pushed to assess and the front page
as if it were today's news.
