# Changelog

## 0.92.63

- **Quiet sources back off instead of spending every tick**: a source that answers but inserts nothing is stretched after six empty polls, then doubled again at 15, 30 and 60 polls (2×, 4×, 8×, 16×) up to a four-hour interval. An explicit `intervalSec` is never shortened, error backoff still applies by taking the larger interval, and one poll that brings a lead resets the streak immediately. Production had hundreds of feeds polled around the clock while returning only duplicates or no posts at all.
- **Greenhouse details are bounded per poll**: `detailCap` (200 by default) and `detailBudgetMs` (90 s by default) cap the detail reads of one ATS source poll, so a cold huge board cannot hold the tick past its deadline. Unread or failed details stay out of the cache and are picked up on later rotations. The ghost-job diff now receives the full board's external IDs instead of bare job IDs — a listed job whose detail failed stays active, and previously source-closed Greenhouse leads restore on the next complete listing.
- **Heavy lane concurrency raised from 2 to 4**, matching the ATS and sitemap load the poller now actually finishes within a tick.
- **HTTP 429 rotates the extraction pool**: a rate-limited provider is paused for its `Retry-After` (or the 60 s default) while the next provider takes the same post or batch. If every provider is rate-limited, the batch pauses for the shortest remaining wait instead of retrying a slammed endpoint; a single provider keeps the old pause-without-parking behaviour.

## 0.92.62

- **FreeAI as an optional extraction and classifier provider** (`docs/LOCAL_LLM.md`, `.env.example`): the free OpenAI-compatible gateway works through the existing `RADAR_EXTRACT_PROVIDER=openai` path — `auto/coding:free` primary, `cheaperinference/subq-savant-1.4` fallback, 60 posts/hour, shadow mode by default. Limits are documented: 100 requests/min per account, temporary promo until 2026-12-15, silent model substitution, `zero_data_retention=false`.
- **Model provenance from `response.model`**: extraction stores the model that actually answered (the router may substitute it) and logs a warning on a mismatch; the classifier logs the same warning. Stored facts stay compatible.
- **Cascade fallback on transient failures**: a timeout, network error or HTTP 5xx on the primary model now tries the next id in `RADAR_EXTRACT_FALLBACK_MODEL`; if every model is unreachable the post stays queued and the existing pause still applies. `401/402/403/404/410` and `429` behave as before.
- **Time-independent lead-card test**: `renderLeadPage` accepts an optional `now`, and the test passes its fixed clock so `noindex`/`JobPosting` assertions no longer expire as wall-clock time passes.

## 0.92.61

- **Greenhouse board details are read a few at a time** (`src/sources/ats.ts`): a cold cache read every fresh job of a board one after another — 278 details held a poll for 494 s on production and pushed the whole run past its deadline, leaving 107 sources for the next tick. Up to four detail reads are in flight now, while the shared vendor clock still spaces their starts (`vendorWait` reserves the slot before sleeping, so parallel callers keep the pace).
- **Snapshots load off the main thread at startup**: the live report and openradar index snapshots were read with `readFileSync` + `gunzipSync` during boot; both are read and unpacked asynchronously now.
- **Georgian lari in extraction**: `GEL` is in the model's currency enum and prompt — a pay in lari used to lose both the amount and the currency.

## 0.92.60

- **An outbound relay in a cloud machine (`deploy/smol-relay`).** Groq, OpenRouter and Jev answer `403` to the server's region and to Tor exits alike. A machine in the United States with an ordinary address is let in: a tunnel inside the machine, and an HTTP proxy next to the app whose every connection is one WebSocket to it. The relay reaches any public host behind a shared secret and never a private address — the metadata service of the cloud among them. Measured from the production server: a new connection costs 0.8 s, a page of Telegram comes in 1.5 s (1.2 s through Tor), 10 MB in 2.4 s, a request on a kept connection in 0.12 s. `create-machine.mjs` makes the machine and writes the bridge's settings; the key of the cloud never reaches the server.
- **The first proxy of a list is the one used.** With `RADAR_PROXY_FALLBACK=true` the first proxy that is up takes every request and the rest serve only while its circuit is open. A list used to be shared round-robin, so a spare Tor left half the polls through itself.
- `test/smol-relay.test.ts` runs both ends on the loopback and holds the protocol to: a plain request, a body up, 3 MB down without a lost or reordered byte, a tunnel kept for the requests that follow, and three refusals — a host outside the allow-list, a bridge without the secret, a handshake with the wrong secret.

## 0.92.59

- **Decisions no longer stop for an hour on a refusal**: five times a day the decision service answered `403` to every key at once, and after each answer the worker waited out a whole hour — five hours a day without a classification, with junk and scam left in the feed. The keys were fine: an hour later every one of them worked. The answer was about the route, not the key. Now the first `403` parks a key for five minutes, a refusal that keeps coming doubles the pause up to the cooldown, an answer from the key resets the count, and a round with every key parked waits only until the first one is free. Four workers refused together are one answer, not four.
- **`429` costs ten minutes, not sixty**: too many requests is a limit of the minute.

## 0.92.58

- **A report no longer freezes the service**: a rebuild of `/research` held the event loop for 25 seconds five times an hour, and behind it waited every request, poll and model call. The requests in flight timed out at once, and the proxy's circuit breaker read that as a dead proxy and failed the next two minutes of decisions. The disclosure model is now fitted over feature patterns instead of over every post: the same weights to the ninth decimal, 1.1 seconds where there were 31 on 150,000 posts. The bootstrap intervals count their draws where they fall instead of sorting a resample per draw: the same intervals to the last digit, 0.7 seconds where there were 8.7. And the posts of a report are derived a fraction of a page at a time with the thread given up on the way: a page of two thousand stood five seconds, page after page, in every build and every hourly count.
- **A frozen loop is not a dead proxy**: before the circuit breaker counts a failure it asks whether the event loop stood still in the last half minute. All five outages it declared in thirteen hours were freezes of the process itself.
- **Telegram: the date of a video post**: a video post carries a second `<time>`, the length of the video, and it comes first: 13 of the 20 posts of a live channel came without a date and were stored as published at the time of the poll. A channel alive with photos and no captions is no longer declared dead. Behind a lagging cursor a limit keeps the oldest of the new posts and leaves the cursor where it stopped: with the newest kept and the cursor at the page's end, the posts between them were lost for good.
- **A trial poll writes what the source is now**: it reads the source again before it writes, so a config edited while it ran is kept, and a source a person switched off meanwhile stays off. A store that fails to record the outcome no longer takes the whole tick down with it. The in-memory store merges a config patch the way the Postgres store does, as the admin API sends a part of the config.
- **Watchdog**: it waits out a deploy by the lock `autodeploy.sh` really holds (it looked at another file, so a deploy could read as an outage), and says «меньше минуты» instead of «0 мин».

## 0.92.57

- **Read addresses no longer keep their whole sitemap in memory**: a piece cut out of a large response (a regex capture, a substring) is a view into it, and keeps all of it alive for as long as the piece lives. The sitemap adapter keeps the addresses of the pages it has read in a set for the life of the process, and a poll that found a new page left one more sitemap in the heap with them: 5.7 MB for a large career site, eight minutes after a start. The set holds copies now (`ownString` from `src/net/body.ts`), and so does the set of read ids of the JSON board adapter.

## 0.92.56

- **Telegram preview, a hotfix**: `text_not_supported_wrap` is on every message of a t.me preview page, not only on the ones without text. The adapter of 0.92.55 skipped by it and took no Telegram lead for an hour and a half. The test fixture repeated the same wrong guess and now repeats the live markup. A poll takes the posts of the last three days, so nothing published while it was broken is lost.

## 0.92.55

- **Telegram public preview: cursor, buttons, link previews**: the adapter reads the page newest-first and remembers the newest post per source (`config.lastPostId`), so a poll takes only what is new instead of re-reading the same twenty posts (99.8% of the posts fetched on production were repeats). Inline buttons and link previews are kept as contacts (`links`), and the original vacancy page behind a channel post is `relatedUrl`: the repost is merged into the original as another sighting. Posts older than three days are skipped, service messages are dropped, and a channel whose newest post is 90 days old or more fails with `Telegram channel dead` and is switched off by the usual health rules. A channel without the web preview, a private account or a name that does not exist answers `200` with not a post on the page: it now fails with `Telegram channel has no public preview` and is switched off the same way, instead of being polled at zero forever.
- **Source probation**: a source switched off for a dead endpoint or chronic failures is polled again from an hour later, the wait doubling up to a day, and one success re-enables it. Four are tried per tick. 71 `hh.ru` feeds had stayed off for twelve days after `hh.ru` came back. On Postgres a config patch can now remove a key by naming it with `undefined`: the in-memory store replaced the config and the Postgres store merged it, so the reason a source was switched off for survived both a revival and the admin toggle.
- **Model extraction stops burning leads**: `401/402/403/404/410` stop the batch and park the provider with the reason the endpoint gave (`HTTP 403: AccessDenied.Unpurchased` in `/health`); a network failure or a `5xx` leaves the queue for the next run instead of marking every post `failed` (614 posts were marked this way in two days). `GIGACHAT_AUTH_KEY` adds GigaChat as the last provider of the pool.
- **Outbound proxy circuit breaker**: two proxy failures in a row open the circuit for two minutes (`Proxy unavailable: …`), a proxy outage no longer quarantines every source at once, and proxy credentials never reach the log.
- **Heap and event loop**: the hourly research snapshot (121 MB of JSON) is gzipped as a stream instead of one synchronous string that froze the process for seconds and timed out every database wait at once (323 a day); `/health` returns `memory` and `eventLoop`, a `memory` line is logged every ten minutes, and the lead-card cache is capped at 1000 entries.
- **Personal Telegram reader**: one client per session is kept for half an hour instead of a new login per poll, a failing account backs off up to six hours, and private chats are skipped before their history is requested.
- **Titles**: a leading hashtag glued to a lower-case continuation (`#Специалист по проверке карточек товаров`) is read as the title, not as a topic tag.
- **`radar notify <text>` and `scripts/health-watchdog.sh`**: a message to `RADAR_ADMIN_CHAT_ID` through the bot token and proxy the app already has. From cron next to autodeploy, the watchdog reports `/health` not answering, a container that restarted on its own, and recovery.

## 0.92.54

- **SubQ through the outbound proxy**: the decision worker sends its model calls through `RADAR_PROXY_URL` when it is set, because `api.subq.ai` answers `403` to the production server's direct IP. The key pool and rotation are unchanged.
- **Time-independent feed tests**: the `explain` and `listing-feed` API tests pin `RADAR_JOB_TTL_DAYS`/`RADAR_GIG_TTL_DAYS` to `0`, so fixtures dated relative to a fixed `NOW` no longer fall out of the feed as wall-clock time passes.

## 0.90.2

- **Postgres & ParadeDB query optimization (`migrations/052_performance_indexes.sql`)**: enabled ParadeDB `TopKScanExecState` for BM25 `sort=new` queries (`(id::pdb.literal)` + `id COLLATE "C" DESC`), added `(direction::pdb.literal)`, `(grade::pdb.literal)` and numeric fields to `idx_leads_paradedb`; added `idx_leads_model_queue`, `idx_leads_liveness_host`, `idx_leads_skills_lower_gin`, `idx_leads_need_direction`, `idx_leads_need_grade`, and `idx_model_decisions_unapplied`; dropped dead `idx_leads_community_score` and `idx_leads_title_trgm`; disabled unused `search_vector` trigger work on `pg_search` nodes.
- **Background & endpoint load reduction**: rewrote `listLeadsForModel`, `listLeadsToCheck`, `listLeadsToDecide`, and skill filters to use the new indexes; added guest `Cache-Control: public` + `Vary` on `/feed.rss` and `/employers*`; cached guest `similar` leads on `/leads/:id`, `/review` directions, `/health` source health summary, and throttled background `liveReport` refresh to hourly.
- **Postgres & nginx budgets**: added `paradedb.planner_warnings = 'off'`, `jit = off`, `random_page_cost = 1.1`, `effective_io_concurrency = 200` to `scripts/pg-memory-budgets.sh` and tightened `radar_seo_tools` in `docs/nginx-bots.conf`.

## 0.90.1 - 2026-12-01

- **JobPosting for json boards**: `leadFromItem` now takes the employer from the row (`text: ['company', ...]`), not only from the static `config.company` override. Boards like Jobbie published a hiringOrganization of the aggregator instead of the employer, so their vacancies lost JobPosting; the company field of the feed is now used when no override is set.
- **AI crawlers in usage analytics**: `classifyUa` tells Perplexity, Gemini and other model user-agents apart from a generic bot, so `api_usage_daily.client` shows which AI assistant reached the hub.

## 0.88.0 — 2026-11-27

- **`/review` header & mobile layout fix**: reset `.review-nav .back` bottom margin and min-height so `← Все заказы`, `·`, and `Все направления` align on a single baseline without vertical offset; removed the 200px forced min-width on `.review-picker`, added the dropdown chevron SVG and styled search input in `directionPicker`, and kept `.review-nav` compact on mobile (`<= 859px`) without stacking or colliding with `Разбор постов` and `Как оценивать`.
- **3,151-post `/review` audit — formatting improvements**: `renderReviewPage` now passes `lang` and `leadTitle(lead)` into `formatLeadText` (eliminating duplicate leading titles on 1,545 posts on `/review`) and renders extracted skill hashtags; `stripLeadingMetadata` and `formatLeadText` now strip leading `<Title> в <Company>` lines, redundant repeated title prefixes on the second line, ASCII divider bars (`─────`), Huntflow/ATS EEO application form tails, quadruple/long markdown bold spans (`****...****`), and split glued Russian section headers (`Обязанности...`, `Требования...`, `Условия работы...`) and inline `Грейд: ... Стек: ...` metadata.
- **Cross-domain HeadHunter regional mirror deduplication**: `canonicalizeUrl` now normalizes regional HeadHunter mirror vacancy URLs (`hh.kz`, `hh.uz`, `headhunter.ge`, `headhunter.kg`, `rabota.by` `/vacancy/<id>`) to `https://hh.ru/vacancy/<id>` so regional mirrors of the same vacancy deduplicate at ingest.
- **False-positive `digest` & `channel_ad` fixes + automatic salary/grade recovery**: tightened `listedOffers` so English duty bullets starting with the verb `Lead ...` no longer flag single-vacancy ATS posts as `digest` (which previously wiped their salary and grade); counted `VACANCY_SIGNALS` across the full post in `assessQuality` so long corporate vacancies mentioning corporate university courses in their benefits section are not misflagged as `channel_ad`; `rescoreLeads` now automatically restores extracted salary and seniority grade when a false `digest` flag is cleared.

## 0.87.0 — 2026-11-26

- **Stage 1 — Structural Offer Gate & hard non-offer rejection**: tightened `hasWorkOfferSignals` so editorial/question titles and course/promo posts in job channels are no longer treated as work offers merely for mentioning a profession or seniority word in the title; added structural candidate-CV detection (`Желаемая должность:`, `Ожидаемая ЗП:`, `Мой стек:`, `Моё портфолио:`, `В активном поиске работы`, `Открыт к предложениям о работе`, `#opentowork`); posts flagged as `channel_ad`, `mlm`, or `mystery_shopper` now automatically receive `status = 'rejected'` at ingest and during `rescoreLeads`/`refilterLeads` instead of only a score penalty.
- **Stage 2 — Closed feedback loop from background LLM (`isPost: false`) to feed status**: `saveLeadModelFacts` in Postgres and Memory stores (as well as startup `refilterLeads`) now automatically transitions leads to `status = 'rejected'` (`model:not_a_post:<confidence>`) whenever the background LLM classifies a post as `isPost: false` with `confidence >= 0.8`.
- **Stage 3 — Digest isolation**: multi-vacancy roundups (`digest`) no longer receive a false single-vacancy seniority `grade` at ingest and are demoted below single vacancies in default `sort=score` feed ranking.

## 0.86.0 — 2026-11-26

- **High-density typewriter / agent-first UI pass**: removed circular border and background plate from the header theme toggle icon (`.theme-btn`), removed background plates and pill borders from main-page filter dropdown triggers and checkboxes (`.custom-dropdown-btn`, `.filter-check`, `.custom-dropdown-count`), removed the plate and border from card seniority badges (`.tag-grade`), tightened vertical row padding so ~40% more leads fit above the fold, and switched scores/counts/grades to tabular monospace numerals.
- **Filter dropdown UX fixes**: pressing `Enter` inside a dropdown search field (`Стек` / `Направление`) now selects the first visible option instead of submitting the outer form empty; empty query parameters are stripped before form submission to keep feed URLs clean; right-edge dropdown menus flip automatically when near the viewport edge.
- **Resume, compilation, and promo noise filtering**: expanded `JOB_SEEKER`, `SERVICE_OFFER`, `CHANNEL_NOISE`, and `AUDIT_2026_11_PATTERNS` to reject Telegram resume posts and compilations (`Резюме за <date>`, `Лучшие резюме и вакансии за <date>`, `Дайджест резюме`, `Резюме <Role> от @handle`), bootcamp/coaching ads, and event digests; expanded `DIGEST_HEADER` and `listedOffers` to flag multi-vacancy roundups (`Подборка <adj> вакансий`, `Дайджест выходного дня`, bulleted `- Role в Company` lists) as `digest` while eliminating false-positive `digest` flags on single-vacancy posts whose title begins with a seniority grade.
- **Automatic startup retroactive refilter**: added `refilterLeads(runtime.store, { days: 30, apply: true })` to the server startup data-hygiene pass so existing resume/promo posts in the database are rejected automatically upon deploy.

## 0.85.0 — 2026-11-25

- **Cleaner feed header & mobile layout across all pages**: removed the redundant main feed `<h1>` heading and eliminated horizontal mobile overflow on `/sources`, `/sources/quality`, `/network`, `/docs`, `/contribute`, and `/leads/:id`.
- **Research methodology & econometrics hardening (`/research`)**: filtered sub-threshold USD/yr records before log-wage regressions to prevent `NaN`/`-Infinity` in international Mincer OLS, ANOVA, and Blinder–Oaxaca decompositions; fixed `normalizePay` lower-bound checks when upper bounds exceed ceiling; added role-stratified fallback (`adjustedRoleGap`) for skill premiums to eliminate Simpson's paradox; added `core_eng` specialization control to Mincer OLS; clarified IPW sample funnel.
- **Research UX & navigation**: added sticky jump-navigation bar (`.rs-jump-nav`), unified freelance market section (`#freelance`), sticky first column on wide tables, and collapsible `<details class="rs-academic-fold">` drawers for heavy econometric tables on mobile.

## 0.84.0 — 2026-11-21

- **One color-theme button in the site header** — a circular sun/moon toggle next to the sign-in area switches light ↔ dark and remembers the choice on every page (the feed had no toggle before; only research pages did, buried in their page head as a three-button pill that has now been removed).
- **Research pages on mobile**: section heads stack, chart boxes and history bars shrink, table cells and headings wrap long tokens instead of stretching the page sideways.

## 0.83.0 — 2026-11-20

- **Batched model extraction (`RADAR_EXTRACT_BATCH`, plan 021E/D2)**: one LLM call now answers a whole chunk of leads instead of one, multiplying extract coverage within the same hourly provider budget. A malformed batch answer falls back to the proven single-lead path, so coverage never regresses; the summary reports the ids it actually saved. Off by default — set `RADAR_EXTRACT_BATCH=N` (2–10) to arm it.

## 0.82.1 — 2026-11-20

- **Hourly maintenance runs through when the archive cannot be written** (#121): an unwritable archive dir (`EACCES` on a root-owned `./data` bind mount) aborted the whole pass, so since 0.79 the rating recompute, points notices, research daily counts, the monthly snapshot and the robots audit were skipped every hour. Archiving, export and retention now fail on their own; the openradar index backfills the missed days by itself. The container writes `./data` as uid 1000 — `chown 1000:1000 data` on a host where it belongs to root.

## 0.82.0 — 2026-11-20

The 2026-11-19 audit (`plans/AUDIT_2026-11-19.md`): every confirmed finding fixed, 846 → 920 tests, and the Postgres/ParadeDB paths now run in CI.

- **Old leads stay in the statistics without eating the server**: past `RADAR_RETENTION_DAYS` a lead is no longer deleted with its rating ledger and deliveries. Once its month is exported to `RADAR_ARCHIVE_DIR`, the row is compacted in place — text cut to exactly the head `/research` reads, embedding and contacts cleared — so the report reads it identically. `RADAR_RETENTION_MODE=compact` (default) | `delete` | `off`; migration 043 adds `compacted_at`. The hourly cold export streams month by month to an atomic file instead of loading every archived lead, with UTC month bounds, and the archive UPDATE runs in batches.
- **Research statistics by the book**: exact p-values from χ²(df) and Student t (a df=3 lookup table and a hardcoded `***` before), Holm correction across the hypothesis family, and «confirmed» needs an adjusted p < 0.05 and at least a small effect, since at tens of thousands of posts nearly everything is significant. Report version 3; the methodology says so in both languages. The English report renders the four sections only the Russian one had.
- **MCP safety ladder executes a confirmed write once**: concurrent confirmations with one token share one result (a second `vote_lead` used to cancel the vote), tokens are bound to the caller, and a failed write can be confirmed again. Usage analytics only count known methods and tools.
- **Workday closes the jobs a board removed**: the ghost-job diff matched no Workday lead, and board completeness no longer trusts a per-page `total`.
- **Model decisions**: a 429 or 5xx is no longer cached for ten minutes, and two posts with the same text each get their own decision.
- Slow sources that keep failing are quarantined despite the failure backoff.
- Faster pages: the viewer is resolved once per request, usage counters are buffered and flushed every 15 s, popular skills share one bounded cache, `dataset.csv` is built once per report, and `occupation_code` filters before paging.
- SEO pages hide the suspicious salaries the feed hides.
- ParadeDB pinned to `0.26.5-pg18` (the image production runs) and preloads `pg_cron`, which a fresh volume needs to initialize; CI tests it, plus Node 22. `extension.zip` is built with the image instead of committed.

## 0.81.0 — 2026-11-19

- **+165 RU employer groups through the hh.ru company-name search feed** (five waves, PRs #101, #103, #104, #105, #106): one feed per group returns every hh account at once — «Сбербанк» alone brings «Сбер. IT», «Сбер. Работа с клиентами» and the rest of the subsidiaries. Banks (Сбер, ВТБ, Газпромбанк, ПСБ, МКБ, ОТП...), industry (Лукойл, Роснефть, Норникель, Газпром, Россети, Росатом, КАМАЗ, Ростсельмаш...), retail (Wildberries, Магнит, Лента, Спортмастер, Дикси...), IT (Софтлайн, Ланит, Крок, Nexign, Flant, Иннотех...), gamedev (Playrix, My Games, Gaijin), transport (РЖД, Аэрофлот, S7, Московский метрополитен), healthcare (МЕДСИ, Инвитро, Гемотест), insurers, developers, agro, media — each of the 165 feeds probed from production before it entered.
- **BAE Systems Digital Intelligence joins the sitemap sources**: 83 vacancy URLs with a clean `/job/.+/(\\d+)/` pattern — the one directly convertible site of the hiring-without-whiteboards top domains.
- Corporate Telegram channels of RU employers: «Яндекс нанимает», YandexCareers, MTS Digital, СИБУР, Lamoda Tech and two remote-work channels (v0.80.0).
- СИБУР career site (sitemap-iblock-13) (v0.80.0).

## 0.80.0 — 2026-11-19

- **Workday, the ATS of the largest employers, joins the adapters**: its career API takes a POST and pages by 20; the adapter reads the listing (title, place, requisition id), turns the relative «Posted N Days Ago» into dates, cleans «USA - Sunnyvale, CA» into a city, and feeds complete reads into the ghost-job diff. Boards live in one source as `tenant@wd5=Company|site` entries; the seed shard holds NVIDIA (2,000 live jobs), AstraZeneca (1,475), Boeing (893), Pfizer (723), GE Aerospace (612), TTM Technologies (311) and Unilever (284), all probed from production.
- **Corporate Telegram channels of RU employers**: «Яндекс нанимает» (@ya_jobs), YandexCareers, MTS Digital, СИБУР and Lamoda Tech now feed the hub alongside the niche remote-work channels @distantsiya and @remote_job_ru — each checked alive and absent from the catalog.
- **СИБУР career site** joins the sitemap sources (sitemap-iblock-13, `/vacancies/{slug}`).
- `postJsonText` helper in `sources/http.ts`: a JSON POST under the same SSRF, redirect and size rules as `fetchText`.

## 0.79.6 — 2026-11-19

- **`radar refilter` streams pages instead of loading the whole window**: a 30-day pass over hundreds of thousands of posts previously accumulated every lead in memory and exhausted the Node heap (OOM). It now processes each page as it arrives, retaining only seen ids for page-edge dedup, so a full-window retro pass runs in bounded memory.

## 0.79.5 — 2026-11-19

- **GREY_FINANCE no longer hides legitimate posts via a bare «дроп» substring**: the stem matched «гидропроект», «недропользователь», «автогидроподъемник», «гидропресс», «дропшиппинг» and SEO dropped domains, rejecting engineering, e-commerce and SEO vacancies. It is replaced with the unambiguous money-mule term «дроповод». A production dry run exposed this; 58 wrongly-hidden leads were restored.
- **`radar refilter` tests only the exact audit-added patterns by default** (`auditSpamReasons`: the mass «отправка личных сообщений» branch and social-account recovery), not whole spam categories whose older broad stems (COLD_CALLING on sales jobs) would retroactively hide legitimate vacancies. `--all` re-runs every category explicitly.

## 0.79.4 — 2026-11-19

- **`radar refilter` scoped to the audit additions by default**: it now acts only on MASS_MESSAGING and GREY_FINANCE (the categories tightened by the 2026-11 audit), not every spam rule. Re-running older, broader rules over stored leads would retroactively reject legitimate vacancies — the COLD_CALLING pattern matches ordinary sales-manager jobs («менеджер по продажам», «без холодных звонков») — which is an operator product decision, not a cleanup. `--all` re-runs every category explicitly. A dry run on production surfaced this before any lead was hidden.

## 0.79.3 — 2026-11-19

- **Tighter door spam patterns**: MASS_MESSAGING now catches «массовая/массой отправка личных сообщений» (the typo that slipped past the old «рассылка»-only pattern), and GREY_FINANCE catches social-account recovery/unban gigs (RU + ES/EN: Instagram, Facebook, WhatsApp, TikTok, VK). The spam loop is extracted into a shared `spamReasons()` so ingest and the retro pass judge by the same patterns; legitimate bulk-email dev tasks and cloud-account recovery are kept.
- **`radar refilter`**: re-runs the door spam patterns over still-visible leads (default 30 days), dry run unless `--apply`; rejects only new matches, never restores, records the reasons. Archived rows are untouched.
- **Silent-drop alert**: a source that still answers but stopped bringing posts (the hh-1C feed-URL drift, where dedup absorbed a generic firehose) is now surfaced — `getFlowStats()` compares the last 7 days with the 7 before, `detectSilentDrops()` flags live polls whose inserts fell below 20% of a ≥100-post baseline, the hourly maintenance (6h gate) records a degraded `source-flow` service on `/health` and sends one Telegram notice per day. `radar source drops` runs the check on demand.

## 0.79.2 — 2026-11-19

- **Deploy: English social card actually reaches X**: the Docker image now ships `assets/og-en.png` (the runtime stage copied only `og.png`, so `/og-en.png` 404'd in production), and `docs/nginx-bots.conf` lets the token-bounded `Twitterbot` UA bypass the anonymous microcache both ways — the shared cache previously served the crawler the cached RU variant. Telegram and human traffic keep the cache unchanged.

## 0.79.1 — 2026-11-19

- **Postgres soft-archive parity**: `archiveOldLeads` and `exportArchivedLeads` now exist on the PostgreSQL store (the 041 column already hid archived rows from public queries, but the runner's optional calls silently skipped on postgres hubs); `rowToLead` exposes `archivedAt`. Fixes the red CI postgres suite and enables hot/warm/cold archiving on production.

## 0.79.0 — 2026-11-19

- **English social preview card for X/Twitter**: the `Twitterbot` crawler gets `lang=en` (token-bounded UA match, so `TelegramBot (like TwitterBot)` keeps the Russian card), a new `/og-en.png` banner in the same design and English og/twitter meta; English visitors get the English banner too. Lead-page titles stay the language of the post.
- **llms.txt agent quickstart (RU+EN)**: operational loop for agents (search → card → market → delta-sync), guest 12h delay and contact rules, 404 semantics, Cache-Control instead of polling.
- **Global & cross-market PPP econometrics**: `/research` and `/en/research` now analyze both the Russian market (RUB/month) and the global English-language market (USD/year across Greenhouse, Lever, Ashby, RemoteOK, Remotive, WorkingNomads, HN, JustJoin and more), including IMF/World Bank ICP Purchasing Power Parity (κ_PPP = 2.55) comparisons by grade and role.
- **Blinder–Oaxaca twofold decomposition, Theil entropy GE(1) & IPW disclosure correction**: `src/research/report.ts` computes pooled-reference Blinder–Oaxaca decompositions (Endowments E vs pure location/remote rent C), Theil upper-tail entropy, and Horvitz–Thompson inverse-probability-weighted medians correcting for non-random salary hiding.
- **W3C MathML / LaTeX equations & ready-to-compile `/research/paper.tex`**: `/research/methodology` and `/en/research/methodology` render publication-grade MathML equations with one-click LaTeX copy, and `GET /research/paper.tex` + `GET /en/research/paper.tex` export complete LaTeX manuscripts with live econometric tables.
- **Native OpenRadar UI polish & mobile responsiveness**: `src/research/enhance.ts` preserves OpenRadar's native Zinc + Emerald palette, 8px cards and pill controls while adding a Light/Dark/Auto theme toggle, 2px emerald reading progress bar, SVG chart tooltips, J/K section navigation, and responsive horizontal scroll wrappers for wide research tables on mobile viewports.

## 0.77.0 — 2026-11-18

- **25 new Telegram discovery channels**: job-channel presets from the `rabota_jobs_chnls` list join the source catalog — Frontend, Python, Java, Golang, PHP, 1C, .NET, C++, Node.js, Unity, DevOps, QA, iOS/Swift, Android, Flutter/Dart, Data Engineering, Data Science/ML, data/system/business/product analytics, Project/Product Management and HR/IT recruiting.

## 0.76.0 — 2026-11-18

- **Extract provider rotation (`RADAR_EXTRACT_PROVIDERS`)**: model extraction now takes an ordered JSON pool of OpenAI-compatible endpoints (`baseUrl`, `apiKey`, `model`, optional `fallbackModel`, `pauseMs`, `concurrency`). An endpoint answering 401/402/403 is parked and the next one extracts the same post in the same batch; the pool is shared across rounds and parked endpoints retry after `RADAR_EXTRACT_PROVIDER_COOLDOWN_MIN` (default 60). The legacy `OPENAI_*` provider joins the pool last unless already listed, so single-provider setups work unchanged; GigaChat keeps its own flow. Per-endpoint `pauseMs`/`concurrency` pace the batch for rate-limited free tiers. Stored model facts now record the model that actually answered, including cascade and rotation fallbacks. When every endpoint is parked the batch stops with the parking status and makes no network calls; a 429 still pauses without parking.

## 0.75.0 — 2026-11-17

- **Decision key rotation (`SUBQ_API_KEYS`)**: the decide classifier now takes a comma-separated pool of SubQ keys (order: `RADAR_DECIDE_KEY`, then `SUBQ_API_KEYS`, then `SUBQ_API_KEY`, deduplicated). A key that answers 401/402/403 is parked and the next key answers the same post in the same round; the pool is shared across rounds, so an exhausted key is not retried every batch. Parked keys come back after `RADAR_DECIDE_KEY_COOLDOWN_MIN` (default 60) — SubQ credits are a prepaid balance with no timed reset, but a top-up revives the same key. When every key is parked the round stops with the parking status and makes no network calls; a 429 still stops the batch without parking the key. The 402 admin alert now points at `SUBQ_API_KEYS`.

## 0.74.0 — 2026-11-16

- **ATS phase 1: light poll**: one shared request clock per vendor (shards of one board system cannot burst it), a board failing three rotations in a row parks for a day, Greenhouse reads a light listing (`content=false`, ~16× smaller) and fetches full content only for jobs whose timestamp changed; the ghost diff gets the exact board id set, and any listing hiccup falls back to the full read.
- **`OPENAI_EXTRA_BODY`**: verbatim JSON merged into classifier/extract requests, so provider switches like Qwen's `enable_thinking:false` need no code change.

## 0.73.3 — 2026-11-16

- **Deploy**: pre-deploy database dumps are skipped by default (regular cron backups cover it; force with `PREDEPLOY_BACKUP=1`).
- **Network**: all active contributors are ranked, and the network page copy is clarified.

## 0.73.2 — 2026-11-16

- **Extension connect compatibility**: `/extension/connect` auto-assigns a server state nonce when legacy installed browser extensions connect without a `state` parameter, resolving the `Bad state` 400 error on sign-in.
- **Network statistics accuracy**: `/network` now uses real 7-day source volume from `getAdminStats` rather than an arbitrary 3,000-lead guest feed slice, and accurately displays total weekly platform publications (~78,000) rather than the sum of the visible top 7 rows.
- **Admin UI subnavigation**: added persistent tab navigation across `/admin`, `/admin/users`, `/admin/decisions`, `/admin/labels`, and `/sources/quality` for seamless operator navigation.

## 0.73.1 — 2026-11-16

- **Public API docs page (/docs)**: human-readable endpoint reference generated from the OpenAPI 3.1 schema — methods, parameters, responses and the Lead field table. Linked from the footer, sitemap, `/llms.txt` and Trust page so API catalogs can verify a self-serve docs URL.
## 0.73.0 — 2026-11-16

- **Mincerian Log-Wage Regression (`jobs.scientific.mincer`):** multi-factor OLS regression on log monthly salaries in IT with White (HC1) heteroskedasticity-robust standard errors, Student t-statistics, p-values, R², adjusted R², Fisher F-statistics, and Halvorsen–Palmquist exact percentage semi-elasticities (Δ% = (exp(β) − 1) × 100%).
- **ANOVA Log-Wage Variance Decomposition (`jobs.scientific.varianceDecomposition`):** computes exact Eta-squared (η² = SS_between / SS_total) and Fisher F-tests quantifying how much wage inequality is explained by seniority grade (41.9%), geography & work mode (21.3%), role specialization (16.1%), and programming language (7.8%).
- **Formal Hypothesis Testing Suite (`jobs.scientific.hypotheses`):** non-parametric rank tests with tie corrections and standardized effect sizes: Mann–Whitney U and Cliff’s delta (δ) for the all-Russia remote IT wage premium (H1), Kruskal–Wallis H and ε² for regional (H2) and seniority (H3) stratification, and Spearman’s rank correlation (ρ_s) for salary disclosure selection bias (H4).
- **Academic Citations & Scholar Metadata:** ready-to-copy bibliographic citations in GOST R 7.0.5–2008 (for Russian theses/ВКР, РИНЦ, ВАК), APA 7th Edition, and BibTeX (`@dataset`), plus Highwire Press / Google Scholar (`citation_*`) and Dublin Core (`DC.*`) HTML meta tags.
- **Methodology Codebook & AI Agent Discoverability:** full 19-column CSV Data Dictionary (`Codebook`) on `/research/methodology` and `/en/research/methodology`, clean HTML mathematical formulas (no raw LaTeX dollar strings), and full research/dataset endpoint descriptions in `/openapi.json`, `/llms.txt`, and `/en/llms.txt`.
- **Sharp Heatmap Cells:** removed `border-radius` inside heatmap table cells and legend swatches so color-coded matrices match the crisp rectangular grid aesthetic of openradar.

## 0.72.0 — 2026-11-16

- **Three Color-Coded Salary Heatmaps (`/research`, `/en/research`):** upgraded `renderGradeMatrixSection` into a visual color-coded heatmap (`Role × Seniority`, with quartile dispersion `QCD%` and a gradient scale legend) and added two new heatmaps: `Geography Heatmap: Role × Region & Remote Work` (`jobs.regionalMatrix`, showing Moscow office, St. Petersburg office, regional Russian offices, all-Russia remote work, regional office discount vs Moscow `regVsMskPct`, and relocation-free remote premium `remoteVsRegPct`) and `Stack Heatmap: Programming Language × Seniority` (`jobs.languageMatrix`).
- **Regional Econometric Decomposition & City Rankings (`jobs.regionalComparison`, `jobs.byCity`):** decomposed the Russian labour market into Moscow on-site, St. Petersburg on-site, regional Russian on-site, and all-Russia remote segments with overall and IT-only medians, Moscow parity (`%`), Cochran–Mantel–Haenszel role-and-seniority adjusted regional gaps (`adjustedVsMoscow`), and added a city-level salary ranking (`byCity`, normalized in `deriveRecord`).
- **Econometric Profile, Inequality & Market Concentration (`jobs.econometrics`):** added non-parametric distributional diagnostics across all vacancies and the IT sector: decile corridor ($P_{10}\text{–}P_{90}$), 5% trimmed mean vs median shift, $P_{90}/P_{10}$ decile ratio, $P_{75}/P_{25}$ quartile ratio, quartile coefficient of dispersion ($\text{QCD}$), Gini inequality coefficient ($G$), Bowley ($S_B$) and Kelley ($S_K$) skewness indices, Herfindahl–Hirschman employer concentration index ($\text{HHI}$, $CR_5$, $CR_{10}$), and seniority salary transparency gradient (`gradeTransparency`).

## 0.71.6 — 2026-11-16

### Fixed
- **Garbled Russian sentence in the Telegram collector disclosure (`src/server/ui.ts`)**: «Пишет он ничего не будет.» read like a broken machine translation and undermined trust in the read-only promise. Reworded to «В сам аккаунт сервер ничего не пишет: не отправляет сообщений и не отмечает чаты прочитанными.» (English: "It never writes anything to the account: no messages sent, no chats marked as read."). The claim is true: the reader only imports the session, connects, lists dialogs and fetches history.

## 0.71.5 — 2026-11-15

### Fixed
- **Green "Strong fit" verdict on rejected vacancies (`src/core/explain.ts`)**: the explainable-scoring `live` gate read only `lead.state`, but rejection is a *status*, not a state. Production carried 4 156 rows with `status=rejected`, `state=active`, `score>=70` and no quality flags, so the Score & checks card showed a green verdict on rejected listings (visible to the admin). The gate now also fails on `rejected` / `duplicate` / `failed` with a human-readable note; reader funnel statuses (`interesting` / `applied` / `in_work`) stay live.
- **Hourly maintenance backfill timed out (`src/store/postgres.ts`, `src/pipeline/runner.ts`)**: `applyDirectionsFromDecisions` ran one monolithic `UPDATE` over the 187k-row `leads` table (BM25 + HNSW indexes) and exceeded the 120s `statement_timeout`, aborting maintenance and the research snapshot steps after it. The backfill now runs in 2 000-row CTE batches, and the backfill and research steps have separate error handling so one slow step cannot block the other.

### Changed
- **Removed the long explanatory hint under the Score & checks card (`src/server/ui.ts`, `src/server/i18n.ts`)**: the paragraph took most of the card height; each check chip already carries its reason in a hover/tap tooltip.

## 0.71.0 — 2026-11-15

- **International (Global & Remote) Index (`/research/index`, `/en/research/index`):** extended `OpenradarIndex` with `intl` (`MarketSubIndex`), tracking daily new vacancies and freelance orders across the fixed 11-board global panel (`himalayas.app`, `arbeitnow.com`, `justjoin.it`, `jobicy.com`, `weworkremotely.com`, `remoteworker.co.uk`, `cryptojobslist.com`, `jobs.ashbyhq.com`, `job-boards.greenhouse.io`, `jobs.lever.co`, and `freelancer.com`), with 7-day rolling averages, IT-vacancies sub-index, per-board breakdown, role indices, and CSV export (`intl-job`, `intl-gig`).
- **Global Market Analytics in Salary Report (`/research`, `/en/research`):** expanded the international section with annual USD salary distributions by role (`jobs.intlByRole`) and seniority (`jobs.intlByGrade`: Intern → Junior → Middle → Senior → Lead), top international hiring companies (`jobs.intlCompanies`), and global freelance project budgets (`gigs.intlBudget`).
- **Dual-Panel Methodology (`/research/methodology`, `/en/research/methodology`):** documented both the 8-feed Russian-language panel and the 11-board Global & Remote panel.

## 0.70.0 — 2026-11-15

### Added
- **Salary matrix by role and seniority (`gradeMatrix`) and IT seniority ladder (`itByGrade`)**: `/research` and `/en/research` now publish a full cross-tabulation of monthly medians across `Junior / Middle / Senior / Lead`, `Senior / Junior` progression multipliers, salary disclosure shares (`payShare`), remote work shares, and typical salary range spreads (`±%`) for every specialization (`src/research/report.ts`, `src/research/pages.ts`, `src/research/pages-en.ts`).
- **Stratified skill pay premiums (`premiumPct`) and umbrella category filtering**: `skillStats` filters out generic umbrella category tags (`Продажи`, `Маркетинг`, `Разработка`, `Аналитика`, `Дизайн`, etc.) and computes role-and-grade-adjusted pay premiums (`±%`) for specific technologies and tools (`src/research/report.ts`, `src/research/pages.ts`, `src/research/pages-en.ts`).
- **Freelance project budget brackets (`gigs.brackets`)**: breaks down Russian-language freelance orders into 4 budget tiers (`< 3 000 ₽`, `3 000 – 15 000 ₽`, `15 000 – 50 000 ₽`, `50 000+ ₽`) comparing share of order volume against share of total budget capital (`src/research/report.ts`, `src/research/pages.ts`, `src/research/pages-en.ts`).
- **Enriched OpenRadar Index (`itJobs`, `byPlatform`, `weekdayProfile`)**: `/research/index` and `/en/research/index` now include an IT-vacancies sub-index, per-board panel indices (`hh.ru`, `career.habr.com`, `getmatch.ru`, `trudvsem.ru`, `kwork.ru`, `fl.ru`, `freelancehunt.com`), a Monday–Sunday publication seasonality profile, daily volume background bars on SVG charts, and panel share columns (`src/research/index.ts`, `src/research/index-page.ts`, `src/research/pages-en.ts`).
- **Expanded Methodology specification (`/research/methodology` & `/en/research/methodology`)**: adds a parameter & threshold summary table (`MIN_MEDIAN=10`, `MIN_QUARTILES=20`, `RELIABLE=30`, `MIN_ADJUSTED=30`, pay bounds, panel Freshness Gate $\Delta\text{id}$ limits, LLM confidence gates) and mathematical formulations for order-statistic 95% CIs, Cochran–Mantel–Haenszel stratified gap adjustments, Laspeyres fixed-basket salary indexing, and panel index smoothing (`src/research/pages.ts`, `src/research/pages-en.ts`).

### Fixed
- **Simpson's paradox in seniority medians (`Senior < Middle`) and retail chain dominance in top employers**: `detectGrade` now guards Russian adjectives (`старший / ведущий / младший / руководитель`) against retail/store/service clerk titles (`Старший продавец-кассир`, `Старший смены`, `Заведующий складом`) and non-IT roles, while supporting explicit `Грейд: / Квалификация:` labels in vacancy text; `jobs.companies` excludes non-IT retail store chains and `jobs.itCompanies` highlights IT employers (`src/research/derive.ts`, `src/research/report.ts`).
- **Pre-base feed-onboarding spike damping in `buildIndex`**: single-day feed backfill spikes prior to `BASE.from` (`> 2.2x` the series median, such as `2026-11-06`) are Winsorized to the median in the 7-day rolling mean so initial feed onboarding bursts do not create artificial `-22%` to `-89%` weekly drops when exiting the 7-day window (`src/research/index.ts`).
- **Routine translation gig distortion in `taskTransformation` and `bumpChart` role ranking**: excludes monthly salary offers (`> 45 000 ₽`) from routine single-article translation/banner gig medians and prioritizes IT & digital specializations in `computeBumpChart` (`src/research/report.ts`).

## 0.69.3 — 2026-11-15

### Fixed
- **Process crash on a connection terminated mid-transaction** (`src/store/pg-client-guard.ts`): pg-pool removes its idle-error listener while a client is checked out, so a server-side termination during a `BEGIN…COMMIT` window — the new `idle_in_transaction_session_timeout=60s` does exactly this when a request stalls between queries — emitted a FATAL `'error'` (SQLSTATE 25P03) with no listener and crashed `radar_app` (observed in production right after the v0.69.2 deploy). Every checked-out client now carries a crash-guard error listener for the duration of the checkout (all 13 `PostgresStore` transaction sites + `webQuery` + the migrator), removed before release so the pool's own idle listener takes over. The in-flight query still rejects and rolls back; the process survives and the next read opens a fresh connection. PostgreSQL regression test reproduces the termination through `webQuery`.

## 0.69.2 — 2026-11-15

### Fixed
- **Microcache correctness (pre-deploy review of the nginx edge config)**: the cache-read bypass now uses request-side facts only — `$upstream_http_cache_control` is empty when `proxy_cache_bypass` is evaluated, so the previous combined map would have filled the cache and never hit; the app-`public` requirement moved to `proxy_no_cache` (write side). The cache key carries the resolved language bucket (`openradar_lang` cookie / Accept-Language, mirroring `resolveLang`) so one visitor's language is never served to another; nginx `Vary` variants keep gzip/identity and cookie states apart. `x-radar-token` requests bypass like Authorization. `limit_req_status 429` moved to server level (a duplicate http-level directive fails `nginx -t` on shared boxes). `robots.txt` stays uncached; `/v2/stream` keeps `proxy_cache off`.
- **Anonymous feed cache marker**: the guest feed (`/`) now sends `Cache-Control: public, max-age=RADAR_LEAD_CACHE_SEC` like lead cards, so the edge microcache can serve the crawlers' main entry point; signed-in views stay private. Regression test included.
- **`cleanTitle` import in `rescore.ts`**: the 0.69.1 release called `cleanTitle` without importing it from `src/core/extract.ts`, breaking `pnpm typecheck` (and the Release workflow) on `main`. The import is restored so the title-cleaning path compiles.

## 0.69.1 — 2026-11-15

### Fixed
- **Workday URL path parameters (`1422$130`, `3001$14`) and client ad-spend sentences (`$400k+ monthly aggregate spend`)**: `maskNotPay` now masks digits and currency symbols inside `http(s)://` URLs and filters out aggregate/monthly client media spend sentences; `extractBudgetAndCurrency` and `extractAnchoredSalary` require a non-alphanumeric boundary before currency symbols (`src/core/salary.ts`, `src/core/extract.ts`, `src/pipeline/rescore.ts`).
- **Glued range multiplier (`$85k – $105kfrom`) and European/US hourly wages (`per uur`, `pro Stunde`, `par heure`, `$26.00 to $28.50`)**: `reconcileRange` expands truncated upper bounds (`85000–105` → `85000–105000`), `detectPaymentPeriod` recognises European hourly markers (`per uur`, `pro Stunde`, `par heure`, `por hora`, `za godzinę`), and `normalizeSalary` treats `8–95` USD/EUR/GBP/CAD/AUD/CHF job figures as hourly wages rather than monthly salaries (`src/core/salary.ts`).
- **Markdown and section headers in augmented short titles (`Rgm`, `Caretaker`)**: `augmentShortTitle`, `firstContentLine`, and `cleanTitle` strip `**` / `__` Markdown and boilerplate section headings (`Company Description`, `About the Role:`, `Job Description`, `Main Function`, `Working Pattern`) before expanding short titles (`src/core/extract.ts`, `src/pipeline/rescore.ts`).
- **Bilingual explainable-scoring tooltips on `/leads/:id?lang=en`**: `explainLead(lead, lang)` now supports English gate and check notes (`listing is active`, `single direct offer`, `pay stated`, etc.) when rendering English lead cards (`src/core/explain.ts`, `src/server/ui.ts`).
- **Cold-start `/research` cache warmup on container boot**: `serve` warms `liveReport` and `openradarIndex` on an idle database pool before launching background source polling and startup data hygiene, and `PollRunner` no longer blocks `liveReport` behind external `cbr.ru` FX checks (`src/cli/index.ts`, `src/pipeline/runner.ts`).

## 0.69.0 — 2026-11-15

### Added
- **Bot budgets and the anonymous microcache at the edge** (`docs/nginx-bots.conf`, `docs/nginx.example.conf`): per-vendor `limit_req` zones classify AI crawlers by UA token (search / training / user-triggered / SEO tools) and answer over-budget requests with `429 + Retry-After`; Googlebot/bingbot/YandexBot are never throttled, `robots.txt` is never limited. An nginx `proxy_cache` serves anonymous GETs (people and crawlers share one cache — no cloaking) with `proxy_cache_lock`, background revalidation and stale-on-error; session/Authorization requests bypass it. Rollout switch: `limit_req_dry_run`.
- **Connection recycling in `PostgresStore`**: pooled connections are retired after `RADAR_PG_CONN_MAX_AGE_SEC` (default 1800) or `RADAR_PG_CONN_MAX_USES` (default 500) queries. A pg_search backend keeps its Tantivy caches and allocator high-water mark for the life of the connection (one idle backend held 1.2 GiB in production); recycling is the only reliable way to hand that memory back. PostgreSQL regression tests included.
- **Per-request statement timeout for web reads**: `getLead`, feed listings and counts run with `SET LOCAL statement_timeout` (`RADAR_WEB_STATEMENT_TIMEOUT_MS`, default 15 s) inside their own transaction — a runaway BM25 query is cancelled alone instead of growing until the OOM-killer picks a victim. `SET LOCAL` never leaks to the next borrower of a pooled connection.
- **Anonymous lead-card cache**: guests without a session cookie share one in-process HTML render per card+language for `RADAR_LEAD_CACHE_SEC` (default 60 s), with single in-flight render per key; logged-in views always render live. Tests cover both paths.
- **`scripts/pg-memory-budgets.sh`**: idempotent `ALTER DATABASE`/`ALTER ROLE` budgets — `paradedb.max_topk_chunk_size=10000`, `work_mem=16MB`, `paradedb.spill_to_disk=on`, `temp_file_limit=2GB`, one parallel worker per gather, `log_temp_files=0`, role-level `statement_timeout=120s` / idle timeouts. Rationale, measured numbers and sources: `docs/OPS_BOT_AND_MEMORY.md`.

### Fixed
- **Trusted long operations opt out of the statement-timeout backstop**: migrations (`SET statement_timeout = 0` in the migrator), `pg_dump`/`pg_restore` in `backup.sh`, `deploy-server.sh` and `pg-upgrade.sh` (`PGOPTIONS`) — a multi-minute index build or COPY must not be killed by the new role-level timeout.

## 0.68.2 — 2026-11-15

### Fixed
- **Admin tier outside requests**: `viewerForUser` now honours `RADAR_ADMIN_GITHUB`, so saved-search delivery and agent tokens of a GitHub administrator see leads without the member delay, exactly like the feed does. Previously only in-request views resolved the admin tier; a subscription digest still waited the member delay.

## 0.68.1 — 2026-11-15

### Fixed
- **OOM-safe backups**: a concurrent ParadeDB BM25 search plus `pg_dump` could push the postgres cgroup over its memory limit mid-`COPY`, and the OOM killer terminated the backend (the dump aborted, postgres crash-recovered). `scripts/backup.sh` now retries a failed dump with the app stopped and always restarts it afterwards; `deploy-server.sh` takes its pre-migration dump with the app stopped (the site pauses for the dump, not for the image build).
- **No racing deploys**: `deploy-server.sh` takes a `flock`, so the cron autodeploy and a manual deploy can no longer run two `pg_dump` against postgres at the same time.

### Changed
- **Backup rotation by count**: `scripts/backup.sh` keeps the newest `BACKUP_KEEP` dumps (default 4) and nothing older than `BACKUP_KEEP_DAYS` (default 30); pre-deploy dumps keep the newest 3 and nothing older than 14 days. Recommended cron cadence is twice a week instead of daily (a pre-deploy dump precedes every release anyway).

## 0.68.0 — 2026-11-15

### Fixed
- **Crash loop on dropped idle Postgres connections**: `PostgresStore` now registers `pool.on('error')`, so a network reset or server-side idle timeout on a pooled connection is logged instead of crashing the process with an unhandled `'error'` event (the production hub had accumulated 106 container restarts from this). `pg-pool` evicts the dead client and opens a fresh one on the next query. Covered by a PostgreSQL regression test.
- **MCP safety-ladder confirmations**: destructive or wide-reach tools require explicit confirmation per the cascade ladder; scoring decisions are explainable (`explain`), and cascade decisions are logged with their rationale.

### Performance (lossless — identical outputs, verified by parity tests)
- **`getStats` 7 → 2 SQL passes**: the seven `COUNT(*)` scans are collapsed into two queries using `COUNT(*) FILTER (WHERE ...)`, shared by the in-memory store contract. A 30-second in-process cache with in-flight deduplication now serves `/health`, the feed page, `/admin` and `/api/stats` from one computation.
- **`countLeads()`**: `foundToday` no longer pulls up to 5000 full lead rows just to count them — a `SELECT count(*) FROM (... LIMIT ...)` capped count shares the exact `WHERE` builder with `queryLeads` (memory store implements the same contract). Parity test included.
- **HTTP compression**: Hono `compress()` middleware gzips/deflates HTML, JSON and CSV responses (`text/event-stream` left untouched), plus `Cache-Control` on research datasets, indices and `/sitemap.xml`. Round-trip tested.
- **Scheduler cadence guards**: UK visa-sponsor register matching runs every 15 minutes instead of every poll round; CBR FX rates are checked hourly.
- **MinHash hot path**: `BigInt` constants hoisted out of the shingle loop (~1.9× faster fingerprinting, bit-identical hashes).

### Added
- **Source expansion (plans 007–021)**: machine-readable docs truth, outbox exactly-once delivery, verify + oxlint + retention tooling, opt-in Alexandria connector, Teamtailor and Telegram-account connectors, 295-board catalog (609 presets), Dreamwork/Jobbie adapters, UK visa-sponsor register matching, board-diff ghost detection, source-quality scoring + replay, and a listing-feed endpoint.

## 0.67.4 — 2026-11-11

- **Foreign salary & currency normalization**: `sitemap` (`leadFromPosting`), `prepareRawLead`, and `normalizeSalary` now preserve and prioritize explicit foreign currencies (`PLN`, `EUR`, `USD`, `BYN`/`Br`) in `rawSalary` and anchored text over the default `RUB` fallback, eliminating false `RUB` division on `justjoin.it` and Belarusian `hh.ru` vacancies; Russian rouble salaries are never divided by 12 as yearly figures, and per-visit/per-consultation rates are classified as `hourly`.
- **LLM & page-facts salary period enrichment**: `applyLeadModelEnrichment`, `factsFill`, and `rescoreLeads` now preserve `hour` / `year` / `project` payment periods and foreign currencies when enriching or re-pricing leads.
- **Role, InfoSec & employer precision + startup auto-heal**: Removed physical security role `professional_role=120` from `hh-infosec`, tightened `classifyRole` for `security`, `mobile`, `support`, `sales`, and `1c`, expanded `employerOf` / `detectCompany` for GeekJob and bank branch suffixes, and added a non-blocking startup data-hygiene pass in `radar serve` (`rescoreLeads`, `fillDirections`, `fillEmployers`).

## 0.67.3 (2026-11-11)

- **566-Lead Parsing & Formatting Audit Fixes**:
  - Moved trade tags (`Продажи`, `Поддержка`, `Бухгалтерия`, `Юриспруденция`, `Обучение`) from `TECH_SKILL_PATTERNS` to `ROLE_SKILL_PATTERNS` so company blurbs no longer false-tag engineering roles.
  - Expanded `extractCity` to 50+ Russian/CIS cities and explicit `Регион:` / `Город:` / `Location:` headers (raising `hh.ru` city coverage from 41.2% to 100%).
  - Added `INR` (`₹`) and international currency rates (`SGD`, `HKD`, `BRL`, `AED`, `TRY`) and lifted Freelancer.com `(Budget: ..., Jobs: ...)` trailers into clean skill tags.
  - Fixed `cleanTitle` / `augmentShortTitle` and `leadTitle` so single-word titles no longer glue multiline `hh.ru` RSS headers (`Вакансия компании: ...`).
  - Updated `formatLeadText` to strip redundant leading adapter metadata headers and render Markdown headings (`###`) and inline bold (`**text**`).
  - Fixed `hh-1c` RSS query (`search_field=name`) and deduplicated multi-city clones per employer in `rssSource.poll`.

## [0.67.2] - 2026-11-11

### Fixed
- **Network Page (`/network`)**: Cache only leaderboard and source data in `networkCache` instead of pre-rendered HTML, and render `renderNetworkPage` per request with the visitor's `auth` session and `lang` cookie (`Cache-Control: private, no-cache`, `Vary: Cookie`). Fixes `/network` getting stuck in English or hiding the signed-in user menu.
- **English Source & Employer Names**: Fix `translateSourceTitle` fragment splitting and add translations for standalone source titles and major Russian employers on `/sources?lang=en`, `/sources/quality?lang=en`, and `/en/research`.
- **SEO Catalog & `/api/insights` Filtering Quality**:
  - Exclude physical construction, furniture, and HVAC blueprint posts (`isPhysicalNonItWork`, `isCatalogLeadRelevant`) from `classifyRole`, `/catalog/:slug`, and `/api/insights`.
  - Add `directions` to all remaining `SEO_CATALOG` entries.
  - Exclude broad umbrella role labels (`Продажи`, `Разработка`, etc.) from `trending_skills` in `/api/insights` so concrete technologies/skills surface at the top; add `it_leads`, `it_share_pct`, and `?it=1` / `?direction=...` query parameters.

### Added
- **Automatic Source Hygiene**: Adaptive polling backoff (`pollBackoffFactor`: 2x/3x/4x/8x) for unstable/blocked sources, automatic quarantine (`shouldQuarantineSource`) for dead endpoints (HTTP 404/410/DNS) and chronic 24h failures, and `POST /api/sources/hygiene`.

## [0.67.1] - 2026-11-11

### Fixed
- **Docker**: Copy `docs/stories.json` into runtime image so `GET /api/stories` returns public stories in production.
- **English Localization (100% Parity)**:
  - Translate footer SEO catalog links, RSS link title, add-source modal placeholder, and polling toast messages on all English pages (`?lang=en` / `openradar_lang=en`).
  - Localize `/login`, `/admin`, and all `404` pages into English when `lang === 'en'`.
  - Translate all 28 `/catalog` and `/catalog/:slug` SEO landing pages, `/employers/:slug`, `/network`, `/sources/quality`, `/decisions`, `/about`, and `/llms.txt` (`/en/llms.txt`).
  - Translate Russian skill tags, city names, and source preset titles across the feed (`/?lang=en`), lead detail pages, source catalog, employer pages, research reports, and `/api/insights?lang=en`.
  - Fix Russian month names, quote copy buttons, range chart tooltips/legends, and clickable role links on `/en/research` and `/en/research/roles/:slug`.

## 0.67.0 — 2026-11-11

- **Extract via Coarena (GLM + MiniMax)**: OpenAI-compatible path gains `json_schema` constrained decoding, `RADAR_EXTRACT_FALLBACK_MODEL`, contact scrubbing before the call, STOP on 401/402/403, tombstones for failed posts, and a queue that only asks for posts still without pay that mention money in the text. Hub defaults documented in `.env.example`: `glm-5-3-flash` with `minimax-m3-1-flash` fallback.
- **Decide / enrich rate honesty**: batch size uses `/30` to match the 2-minute timer (was `/6`, ~5× over the hourly caps). Extract respects `pausedMs` / STOP pauses.
- **Catalog directions from SubQ**: `applyLeadDirection` may replace `other`; sure non-`other` decisions are backfilled in maintenance. Workplace from SubQ fills only an empty `workplace_type` so rules are not overwritten.
- **Health / CSRF hardening**: `/health` hides service error details from guests; localhost Origin is not accepted against a public Host; `escapeHtml` escapes single quotes.

## 0.66.2 — 2026-11-10

- **Production audit fixes**:
  - Excluded `direction: "other"` from `/api/insights` direction rankings and added live `classifyRole` fallback.
  - Fixed `backend` role pattern in `src/research/derive.ts` so English verb `"go"` (e.g. `"growth go hand in hand"`, `"Go-to-Market"`) no longer misclassifies non-technical roles as `backend` / ISCO `2512`.
  - Expanded Russian HR, marketing, security, accounting (`2411`), and engineering (`2142`) patterns in `src/research/derive.ts` and `src/core/isco.ts`.
  - Ensured cityless `gig` orders report `workplaceType: "remote"` in `computeInsights` and `toPublicLead`.
  - Added `vuejobs.com`, `djangojobs.net`, `berlinstartupjobs.com`, `hasjob.co`, and ATS domains to `JOB_BOARD_URL` in `src/core/prepare.ts`.
  - Exposed `GET /api/stories` serving `docs/stories.json`.

## 0.66.1 — 2026-11-10

- **Complete ISCO-08 role coverage**: mapped all 33 derived `role`/`direction` slugs (`project`, `sysadmin`, `data-engineer`, `analyst-system`, `analyst-business`, `analyst-data`, `ml`, `1c`, `embedded`, `education`, `translation`, `bots`, `parsing`, `marketplaces`, `video`) in `src/core/isco.ts` and widened the scan window for `/v2/feed?occupation_code_or=...`.

## 0.66.0 — 2026-11-10

- **Personio ATS XML adapter (`ats-personio`)**: added 9th native ATS provider (`personio`) in `src/sources/ats.ts` reading public `<workzag-jobs>` XML feeds (`tado`, `clark`, `orderbird`, `personio-gmbh`, `tonies`).
- **Expanded SmartRecruiters, Workable & BambooHR company boards**: added verified live boards to `src/sources/ats-companies.ts` (`Wise`, `ServiceNow`, `Devoteam`, `Ubisoft`, `Endava`, `Wix`, `CD PROJEKT RED`, `Equinox`, `Bosch`, `Skroutz`, `Epignosis`, `PostHog`, `Red Dwarf`).
- **Expanded Russian IT employers on hh.ru**: added `Selectel`, `Positive Technologies`, `Циан`, `Тензор`, and `Диасофт` to `HH_EMPLOYERS` in `src/sources/career-sites.ts`.
- **4 new international tech RSS/Atom presets**: added `vuejobs`, `djangojobs`, `berlinstartupjobs`, and `hasjob` in `src/sources/presets.ts` and documented all probes in `docs/SOURCE_INDEXING_LOG.md`.

## 0.65.1

- Deploys of 0.64.0 and 0.65.0 failed between the image build and the restart: pg-upgrade.sh extracted the wanted postgres major with a pgvector-only regex, but the compose file now runs ParadeDB (latest-pg18). The major parses from any image line with a pgN tag, so deploys proceed.

## 0.65.0 — 2026-11-10

- **ISCO-08 occupation taxonomy (`#61 [F-04]`)**: added `src/core/isco.ts` mapping roles, directions, and tech stacks to 4-digit ILO ISCO-08 occupation unit groups (`2512` Software developers, `2513` Web & multimedia developers, `2514` Applications programmers, `2522` Systems administrators / DevOps, `2120` Data Science & AI, `2166` Graphic & multimedia designers, `2421` Product & Project managers, `2423` HR / Recruiters, etc.).
- **API & MCP occupation filters**: added `occupation_code` / `occupation_code_or` query filters to `GET /v2/feed` and MCP `search_leads`, added `occupationCode` and `occupationLabel` to public lead projections, and added `occupations` breakdown to `GET /api/insights` and MCP `get_market_analytics`.
- **Rebased on monitoring & enrichment pipeline**: merged service health monitoring (`dc84b04`) with `v0.64.0` workplace/HR/Vue/salary fixes, `DATA_CONTRACT.md`, `TAKEDOWN.md`, and Smithery/Glama manifests.

## 0.64.0 — 2026-11-10

- **Публичные API аналитики и работодателей (`/api/insights`, `/api/companies/suggest`):** агрегатная сводка по гостевой ленте (трендовые навыки, направления, доля удалёнки/гибрида/офиса, квартили зарплат и бюджетов в USD/RUB, доля AI-вакансий) и автодополнение страниц компаний (`/employers/:key`).
- **Качество выдачи MCP и классификатора:** исправлено определение `hybrid` при `explicitRemote=false` (включая `híbrido` / `hybride`), убраны ложные срабатывания навыка `Vue` на сертификационные центры `Pearson VUE` и роли `hr` на упоминания `talentos` / `recrutar` в описании компании; в компактной выдаче MCP скрываются аномально низкие зарплаты вакансий (`salaryLooksWrong`), а `get_market_analytics` обогащён метриками `computeInsights`.
- **Экспорт JobSpy с фильтрами (#57):** `radar export --jobspy` поддерживает `--source <slug>`, `--type job|gig`, `--since 24h|7d|30d|<ISO>`.
- **Документация и политики к v1.0:** английское руководство `docs/GETTING_STARTED_EN.md` (#56), каталог документации `docs/README.md`, инженерная памятка `AGENTS.md`, журнал источников `docs/SOURCE_INDEXING_LOG.md` (#54, #58), контракт данных `docs/DATA_CONTRACT.md`, политика `docs/TAKEDOWN.md`, манифесты `smithery.yaml` и `glama.json`, а также `/sources` в `sitemap.xml` (#74).

## 0.63.0

- **Pay is compensation.** Ad spend, Facebook Ads budgets and a client's project budget no longer become the salary. An hourly rate written as PLN/h stays hourly.
- **Skills.** «take swift» is not Swift, «ps» is not Photoshop, a bare «illustration» is not the illustration skill, and «партнёры Битрикс 24» is not a Bitrix skill.
- **Feed language.** «Компания:» and «Город:» labels no longer make an English vacancy look Russian. The budget steps for vacancies are 80, 150, 250 and 400 thousand ₽; orders keep the freelance steps. Skill counts follow the current feed, not the whole recent pile.
- **Research.** Channel ads, digests and MLM posts stay out of the report. The task comparison matches the words of the work, not the whole role. Weekly pay also has a fixed-role index, so a change of mix is not read as a pay crash.

## 0.62.0

- **Workplace arrangement classification (remote, hybrid, onsite).** Replaced naive boolean `isRemote` assumptions with a 3-step cascade classifier adhering to Google Jobs and schema.org guidelines.
- **Physical Feasibility Gate.** Occupations requiring physical presence (drivers, couriers, forklift operators, cooks, cleaners, mechanics, installers, cashiers) are classified as on-site by default, preventing them from contaminating remote feeds.
- **Contextual Linguistic Gate.** Filters linguistic false positives (e.g. «удаленное подключение к таксопарку», «удаление зубов», «на удаленку не рассматриваем») and detects hybrid arrangements («3 дня в офисе», «офис / удаленка»).
- **Migration 036.** Added `workplace_type` column and index on `leads`, and corrected existing driver and courier leads incorrectly marked as remote.

## 0.61.0

- **Decide v2 with research direction, remote and grade.** Expanded fast classification questions with 35 research roles, remote probability, and experience grades (intern, junior, middle, senior, lead).
- **Automated direction assignment.** High-confidence direction predictions (>= 0.8) automatically populate empty lead directions during decide pipeline runs.
- **Migration 035.** Added `direction`, `direction_confidence`, `remote`, and `grade` columns and index to `model_decisions`.

## 0.60.1

- **Public access to review page.** `/review` is now open to all visitors without mandatory login redirect.
- **Action-triggered authentication modal.** Guests can browse and read posts; attempting to submit a verdict (via 1–5 buttons or hotkeys 1–5 / Enter) triggers the GitHub authentication dialog while saving the viewed post ID in `returnTo`.
- **Preserved review state.** After signing in through GitHub, users return to the exact same lead they were reviewing.

## 0.60.0

- Catalog pages collect their research direction instead of one word: «Удалённые вакансии в IT» filters IT roles and remote (no more Следователь on it), «видеомонтаж» collects video direction only (no shoots, no assistants). 15 of 32 pages mapped; word queries stay as tie-breakers.
- The feed and RSS of a catalog page follow the same structural filter.

## 0.59.4

- **Review keyboard controls.** Enter accepts the first choice («Всё верно») or the focused verdict; arrow keys ↑↓ navigate through options; numbers 1–5 trigger answers across numpad and top row.
- **Compact fix panel.** Inline type and direction corrections preventing scrollbars on details toggle.

## 0.59.3

- **Review layout aligned with site design.** Removed extra headings and container cards; the lead title serves as the primary header and lead description renders flat with native typography and formatting.
- **Left-aligned verdict buttons.** Action buttons 1–5 align cleanly to the left margin without staggered numbers or centering.
- Navigation bar with back link, direction selector, reviewer counter, undo, and evaluation guide in OpenRadar minimalist style.

## 0.59.2

- **Review cockpit.** Single-screen layout for `/review`: on desktop the post description scrolls inside its own pane while verdicts and classification stay fixed in view.
- Hotkeys 1–5 for answers, O for original link, Z for undo, ? for the guide modal.
- Clean badges for source, salary, remote and location; quick issue chips for parsing problems; compact layout for mobile.

## 0.59.1

- The quality pass reads skills by the 0.57.0 rules: rescore still went through the whole-text extractor and re-hung «Рекрутинг» and «Тестирование» on sales and management posts while re-running. The split holds everywhere now.
- MCP search_leads narrows `since` by the publication date (the collection moment only as a fallback), and the output says `published_at_estimated` when the source never gave a date. Mystery-shopper tasks carry their own flag; a greeting h1 and a board naming itself as the place stop becoming the title and the city. From the audit in issue 71 by obsiown.

## 0.59.0

- **Post review.** `/review`, linked in the footer: pick a direction from a searchable list, see how we showed a post and answer in one click. A reader can correct the type and direction, mark what we read badly, leave a note and take the last answer back. A short guide explains each answer.
- Posts mix at random, doubtful and control ones. Two of three alike make a decision, and a reader who keeps missing control posts stops counting. Readers never hide a post: decisions go to a queue on `/admin/decisions`, and reading issues show on `/sources/quality`.
- Posts keep their direction (`radar redirections` fills stored ones). The model's scam flag is scored against hand labels too.

## 0.58.0

- **Decisions act.** With `RADAR_DECIDE_APPLY` a sure answer hides a scam or junk post, closes a closed one and moves the score. Every step shows on `/admin/decisions` and goes back with one button.
- **Readers rate posts.** `/review` shows signed-in readers one post at a time. An answer counts when two of three agree.
- Fuller posts: feeds give their full text and fields (Jobicy, Himalayas), and short posts of hh.ru, Dribbble and Jobicy are read from their page markup where robots.txt allows. Career pages and Telegram posts keep their lines.
- A stalled request to the decision model is retried on a new connection.

## 0.57.0

- **Decisions.** A fast model can answer fixed questions about each post: what it is, is it closed, does it look like a scam, how full it is. Any `/v1/systemone` service fits. Answers are only stored: the feed does not read them until hand labels show they can be trusted. Contacts are cut first and posts of private channels stay on the node. [docs/DECISIONS.md](docs/DECISIONS.md).
- `/admin/decisions` shows where the model disagrees with the feed and how it scores against hand labels. `radar decide run` and `radar decide eval` do the same from the command line. Doubtful posts now come first for hand checking.

## 0.56.0

- Extension 0.21.0: career sites the hub cannot read have a switch each. The browser reads new vacancies a few per walk: T-Bank, Wise, Luxoft, SberHealth, TOP and Plata.
- Sources: twelve companies whose own site is closed join through their hh.ru feed: Ozon, T-Bank, X5, Rostelecom, Skyeng, Kontur, beeline, Tutu, Gold Apple, T1, 12 STOREEZ and Tochka.
- `/admin/labels`: checking posts by hand, evenly across sources, as the measure for the source score, the rules and any model.

## 0.55.0

- Sources: a career site drawn in the browser can be read from its own open JSON, set up with a few lines and no code. Sber (about 2,500 vacancies), Wildberries, Magnit Tech and IT_One join this way, and Yandex through its vacancy page.
- **Source quality.** `/sources/quality` and `radar source quality` score each source over 14 days: does it answer, bring new posts, stay alive, carry full posts, and what readers said. [docs/QUALITY.md](docs/QUALITY.md) explains the count and the plan for learning from feedback.
- [docs/SOURCES_COVERAGE.md](docs/SOURCES_COVERAGE.md): what each of 155 career sites needs.
- Tests with fixed dates no longer age out of the feed.

## 0.54.3

- Employer pages count a vacancy as remote only when the board says so, and name each city once.

## 0.54.2

- Employer pages open for every company a vacancy links to. A company whose newest vacancies were still hidden from guests answered «not found», and so did one with only closed vacancies.
- An employer page shows what is open, what is new this week, the remote share, what the company hires for and where. Guests see how many fresh vacancies wait for them.
- A vacancy names its employer under the title, as a link. The list of employers moves from the header to the footer.

## 0.54.1

- Employer and participant pages name openradar once in their title.

## 0.54.0

- **Employers.** `/employers` lists who hires now, with search, and `/employers/<company>` gathers a company's open vacancies from every board, with what it hires for and where. The pages go into the sitemap with structured data, and a vacancy links to its employer.
- A vacancy keeps its employer from now on. `radar reemployers` fills the stored ones. Orders never get one: openradar keeps no client names. Channel names, people and participants do not count as employers.

## 0.53.1

- A long list of company boards no longer starts from the top after every deploy, so the boards at its end get read too.

## 0.53.0

- Sources: 1079 more company boards on Greenhouse, Ashby, Lever, Recruitee and Workable: Riot Games, SpaceX, Verkada, Scopely, ICEYE and others. Every board was read first, and its open jobs matched the company. A poll now reads 15 boards in turn, so the whole list goes round in about a day.
- Luxoft leaves: its site refuses the hub.

## 0.52.0

- Sources: 41 company career sites and niche boards join: Glovo, 2GIS, YADRO, Alfa-Bank, MTS, VK, IBS, CDEK, Kaspersky, Aviasales, Luxoft, Azur Games, CrowdStrike, Just Join IT and others. Each was checked against robots.txt and read through the real adapter first.
- Pinpoint and BambooHR boards are read through their public lists: inDrive, Tabby and three more. Sporty Group, Fivetran, PubNub, Harvey, TRM Labs, Mayflower and People Can Fly join the ATS lists.
- A career site can be read from its vacancy page when it has no usable sitemap (`listUrl`). A sitemap that keeps closed vacancies can be cut to its newest pages (`maxPages`).
- Career-site posts now name their employer, closed vacancies are skipped, and a one-line JobPosting takes the text from the page.
- Foxford reads its open vacancies only: its sitemap was mostly an archive. Avito, CROC and Solar read pages that exist. Andersen (robots.txt), Wise (refuses the hub) and Magnit Tech (nothing in the HTML) leave.

## 0.51.6

- Sitemap sources read plain pages: most company career sites carry no JobPosting markup, so the adapter falls back to the h1 (else the title) with the meta description and the body text; dead and thin pages are rejected. The VK and T1 career presets leave — their pages are pure SPAs with nothing server-rendered.

## 0.51.5

- Sources: nine more company career sites join as sitemap presets — VK, Andersen, Wise, T1, Magnit Tech, CROC, Nekki, Sber2B and Jahon School.

## 0.51.4

- Sources: 25 companies join the Greenhouse, Ashby, Lever and Workable presets (Mistral AI, Mapbox, Voodoo, Mollie, Tenable, Oura, Wargaming, SonarSource, Pigment, StackAdapt and others), and three Russian company career sites come as sitemap presets: RT-Solar, Avito careers and CRPT («Честный знак»). Foxford's 721 vacancies ride along from the earlier PR.

## 0.51.3

- `/submit` works again: a line break in the skills separator stopped the whole form script from parsing, so neither the preview nor the publish button did anything. Reported by GmsDev55 in issue 70.
- A test now parses the inline scripts of the pages a signed-in member opens.

## 0.51.2

- `/network` and `/u/<handle>`: the post count is real, it stopped at 1000; points read the same as in the profile.

## 0.51.1

- `/network`: the rating shows how many posts a participant brought; the points and tier no longer sit under the wrong headers.

## 0.51.0

- **Participants.** `/network` opens from the menu and names people: the rating links to a public page `/u/<handle>` with their posts, points and tier. Anyone can leave the rating in the profile.
- Extension 0.20.0: a link on how filters work; a time offset no longer lands in a Profi.ru city.
- [docs/GIG_SOURCES.md](docs/GIG_SOURCES.md): how to add a board, and an issue template for proposing one.

## 0.50.3

- A walk reads Yandex and Profi.ru first, and YouDo has one budget of 200 tasks for the whole walk. The YouDo lists of eleven cities held the other boards back for half an hour.
- Extension 0.19.0: pay shows as the page states it, «184 800–302 500 $ в год», and a yearly range is compared with the market by its month. A page that is clearly a vacancy or an order locks the choice. «Сбор заказов» folds.
- Profile: board and channel names open their orders, «Откуда приходят заказы» moved below the settings, «ждёт подтверждения» became «очки позже» with an explanation, and a new agent token appears in place, without a reload.

## 0.50.2

- Extension 0.18.0 reads about one page a second, up to 200 tasks per list, and shows the count as it goes. It took 25 seconds per eight orders.
- Filters fold under one line per board, with «Все» first and «свернуть» on long lists. A picked field opens its parts: 194 on YouDo, 810 on Yandex.

## 0.50.1

- **The collector works.** A browser stopped the extension's worker during a long read, so nothing reached the hub and the walk stayed «Идёт сбор…». Extension 0.17.0 reads and sends eight orders at a time and keeps the worker awake.
- Cities, fields and sections come from the boards themselves, not from a list in the code: 11 cities and 16 fields on YouDo, 19 sections on Yandex.
- The popup checks the sign-in on each board and offers it. Access to the boards is granted at install, so a switch no longer asks for permission and closes the popup. The section shows at once from the saved answer.
- X-Ray has no emoji and is folded.

## 0.50.0

- **Collector settings without addresses.** Extension 0.16.0 lists the boards with a switch each and filters as chips: cities, fields, rubrics, remote only. A board is one entry in `extension/boards.js`. Each board shows its last walk and asks for a sign-in when its session ended. Only the hub's owner sees the section.
- **Sign-in in one tab.** One press on «Разрешить», and the tab closes by itself. The separate auth window opened a second tab in some browsers.
- **Profile:** «Откуда приходят заказы» shows posts by board and Telegram channel for a day, a week and in all.
- Popup layout: switches and chips in place of stretched checkboxes.

## 0.49.0

- **Profi.ru and Yandex Uslugi in the collector, checked under real accounts.** Extension 0.15.0 reads the Profi.ru board and new orders of Yandex lists by rubric, with their date, budget, category and place. It never presses «Показать номер» and takes neither the client's name nor the street. Coverage follows the account: Yandex ignores a region in the address and Profi shows the account's specialties.

## 0.48.0

- **YouDo in the collector.** Extension 0.14.0 reads the task list with filters by place, category and remote work, and each new task's page for its text, date, budget and subcategory. Checked on the live site: about 7 000 open tasks, no sign-in needed. Clients and street addresses are not kept.
- `POST /api/ext/orders` takes the publication date and remote work.

## 0.47.0

- **Order collector.** Extension 0.13.0 reads Profi.ru, Yandex Uslugi and YouDo in a browser where the owner is signed in, from one page or over a saved list of cities and specialties. The hub takes them at `POST /api/ext/orders`, from admins only, and cuts phones, addresses and handles first. The page markup comes from public repositories and is not yet checked on live accounts.
- The official MCP registry follows every release through GitHub OIDC.
- Personal Telegram sources read 100 posts a chat each round, not 30: a busy group lost the rest.

## 0.46.1

- MCP directories get a server card at `/.well-known/mcp/server-card.json`.
- [docs/MCP.md](docs/MCP.md): connecting Claude, Cursor, Gemini CLI, VS Code and Codex. [docs/GIG_SOURCES.md](docs/GIG_SOURCES.md): how to read Profi.ru, Yandex Uslugi and YouDo. [docs/STATE_2026-11.md](docs/STATE_2026-11.md): users, agents, what is broken.
- «Юридическое лицо» in an order no longer tags it as legal work.

## 0.46.0

- Orders and vacancies in Telegram: a post that calls itself a vacancy is one, as is a position at a named company, and hours or monthly pay count as terms of employment. Remocate and WorkASAP post vacancies, Pawetta is a job board. #ищузаказы and «ищу проекты» are offers of work, not orders.
- The model reads orders and Russian posts first: about 60% of its answers went to Himalayas, which needs it least. It now says whether a post is a vacancy or an order, without being told what the rules think. Version 2 of its answers.

## 0.45.6

- A day rate multiplies only the sum named per day: «5/2 – 119 600 ₽, в день – 5200 ₽» stood at the top of the orders at $31 000.
- A share of profit in the title («50% Profit Sharing») shows no sum.
- Skills: trades count when a post names no tool («Тестировщик», «Маркетолог», «Recruiter»), and sales and support match more wordings. The IT filter knows the new technical ones.
- «Похожие» on a card stay in its language.
- `requality --money` decodes entities in stored titles.

## 0.45.5

- The revenue of past launches is not pay: «опыт запусков от 5 млн рублей» and «с нуля до 500 000 €» topped the orders by budget.

## 0.45.4

- Freelancer.com: a budget above $10 000 shows no sum. Clients pick a tier from a list, and a promo design at $50 000–100 000 topped «Сначала дорогие».

## 0.45.3

- Research: an order's sum read from free text stops at 1 000 000 ₽, as a month's pay does. One Telegram post with 5 000 000 ₽ made «Видео и анимация» the leader by the sum of budgets.
- `requality --money` reads every channel post again: they have no budget field, so all their figures came from the text.

## 0.45.2

- A job board's posts are vacancies whatever the adapter says: the RSS adapter called them orders, so about 3 000 Himalayas posts a week and their yearly pay stood among the orders, on top of «Сначала дорогие».
- «Заработная плата» marks a vacancy; a client's «чек $2000–4000» is not pay.

## 0.45.1

- `radar requality` and `rescore` walk a long window by date. The stores cap an offset at 10 000, so past about 15 000 leads the command went over the same pages again and reported them as checked.

## 0.45.0

Three outside audits of the feed, /research and the subsystems, each claim checked against the code and live data first.

**Pay**
- Sums that are not pay stay out: ad budgets and every figure of their sentence, net profit, market statistics, subscription prices, signing bonuses, stipends, travel and learning budgets, «$781M», «25 миллионов долларов». Research reads amounts through the same code, it had none of these masks.
- A ceiling: monthly pay above $35,000 or an order above $250,000 shows no sum. A huge rouble figure is no longer read as yearly pay. A year counts only next to an amount, so «annual leave» no longer divides a salary by 12.
- Ads, a channel's articles and roundups carry no sum, in the feed or in research.
- **One table of rates** in `src/core/fx.ts`. The feed used 92 ₽ per dollar and research 80.56. The feed and /api/market now use the Bank of Russia rate of 1 November.
- Yearly pay from page markup says «per year»; a day or week rate in schema.org becomes a month of it (×21, ×4.33), it was stored as a monthly sum.

**Posts**
- #услуги, #предлагаю and an agency's price list are rejected; stored ones sink.
- «#реклама», «бесплатный вебинар» and «О рекламодателе» count even when the post says «без опыта». A roundup announced on its second line is a roundup. A job channel's article without a position is flagged.
- Vacancy or order: «зарплата —», «официальное оформление», «испытательный», «что предстоит делать», yearly pay. 31 channels post vacancies only. Exchanges post orders only, even one to write a vacancy. More boards are job boards.
- Skills: Ozon, Avito and a passing GPT no longer tag a post unless the trade is meant. 25 more tools in the dictionary, Cursor, LoRA and ComfyUI among them.
- Telegram blocks no longer glue together («рублейПредстоит»); accented letters decode (&ntilde;).
- A vacancy under 300 characters loses points: getmatch snippets scored like full posts.

**Research**
- Channels, boards and «Компания скрыта» are no longer employers, here and in X-Ray.
- A marketer who knows neural networks is a marketer: the AI role needs an engineer's words. Any profession beats a bare «Engineer». Sales, HR and customer success roles are named. «Opportunity» no longer reads as Unity.
- Exchanges: the budget field beats the description, and a sum from a description counts up to 150 000 ₽. Pay from text stops at 1 000 000 ₽ a month, and a range above it gives its lower sum.
- Empty rows left the task block, and its header no longer shows a drop in the colour of a rise.
- On the 300 labelled posts: type 85 → 96%, role 61 → 76%, sums 79 → 92%. The rules were tuned on this set, so these figures are high.

**Elsewhere**
- /api/market says `none` with too few similar posts; it gave the median of 40 unrelated ones. It compares within a language and skips pay that looks wrong.
- Digests show the period of pay and skip pay that looks wrong. MCP `search_leads` skips it under a budget filter.
- `GET /api/leads/{id}` exists: it was documented only.
- /catalog: the bot page follows the Telegram Bot skill («бот» is inside «работа»), sums keep their currency, pages show Russian posts.
- The closed-post check reaches Himalayas, Arbeitnow, Freelancehunt, getmatch, GeekJob and Greenhouse.
- `radar requality --money` reads pay and skills of stored leads again.

## 0.44.7

- **undici is held at 7.30.1.** undici 8.12 hangs on HTTPS answers of several megabytes, on any Node version, and later requests to the host can hang with it; 7.30.1 reads the same boards in half a second. The app reads sources through this package, so the large Greenhouse boards (Databricks, Stripe, Anthropic) stayed empty. This corrects 0.44.4: going back to Node 24 fixed only the built-in fetch, whose Node 26 version bundles undici 8; the boards that came through after it were the smaller ones.

## 0.44.6

- ATS sources take `config.timeoutMs` (up to 120 s). From the hub's network answers of api.ashbyhq.com now freeze at about 20 KB, curl included, while Tor delivers them slowly: a 5 MB board takes over 20 s, past the general 15 s limit. The hub's Ashby source runs with `proxy: true`, `timeoutMs: 60000` and `perPoll: 3`.

## 0.44.5

- Profile. Accounts and sources are lists with line icons; the form for a new source opens from «Добавить источник», and the explanation folds away once an account is linked. The two Telegram buttons no longer read the same: «Получать подписки в Telegram» names the bot, «Подключить аккаунт Telegram» links an account for reading.
- A dialog asks before unlinking an account, deleting a source or a subscription, and reissuing or revoking the agent token. Cancel has the focus. Subscriptions and the token had no question at all; the others used the browser's plain box.
- Extension 0.12.4: X-Ray uses line icons instead of emoji.

## 0.44.4

- **Back to Node 24 LTS** in the image and CI. On Node 26.13 an HTTPS answer above about 6.5 MB hangs and later requests to the host hang with it, with any TLS settings; Node 24 with the same OpenSSL and network reads those boards in a second. This is why large Greenhouse boards (Anthropic, Databricks, Stripe) gave nothing since 0.43.0. The cause given in 0.44.1 covered only the rarer stalls that curl sees too; its retries stay for them.
- Extension 0.12.3: X-Ray links and the outreach pitch follow the interface language, they were always in Russian. Browsers in other languages get English, not Russian.

## 0.44.3

- Sources: 22 new RU ones. HeadHunter joins the report's roles through its RSS search — product, project, analytics, design, QA, DevOps, marketing, support, sales, information security and 1С — because the API preset stays behind the WAF and the RSS does not. Multi-role searches take several professional_role codes in one feed.
- Pawetta's digital feed and ten public Telegram channels: product managers, product and motion design, juniors, internships, startups, SMM. Channels without a public t.me preview (QA, Go, Java, .NET, mobile, 1С among them) wait for the account folder.

## 0.44.2

- Profile: an administrator who signed in with GitHub lost the Telegram, saved searches and agent token sections, because the admin viewer carried no user id. They are back.
- Remote work. «Remote until the office opens» is office work even when the markup says TELECOMMUTE; `applicantLocationRequirements` alone no longer means remote. The extension trusts the work mode the page prints («In office», «Hybrid», «Remote»). A link preview and a vacancy without a word about it are no longer assumed remote.
- Pay. Overlapping levels of one vacancy make one range: «Engineer: $184,800 - $250,000, Sr. Engineer: $223,600 - $302,500» is 184 800–302 500 $ a year, shown with its period. Research reads thousands written with a comma, which turned «$184,800» into $184.
- Skills. Kubernetes, Terraform, Ansible, Kafka, Redis, Rust, AWS, GCP, Azure and Linux join the dictionary. «Node management» is not Node.js, the English word «go» is not Golang, and «translate» is not a translation order.
- Extension 0.12.2: boards without JobPosting markup, such as Gem, are read from the page (title, employer, place, work mode, pay), and pay printed on the page fills what the markup leaves out, so the market estimate shows in the vacancy's currency.

## 0.44.1

- ATS boards are read up to three times when an answer stalls. From Russian networks a foreign answer may freeze after its first 16 KB on some requests, curl included, which left whole hourly runs of Greenhouse and Ashby empty. An HTTP error is the board's real answer and is not retried.

## 0.44.0

An audit of the research on live data found figures that were wrong or misleading. Report and index are now version 2; the October 2026 report stays frozen under version 1 and says so.

- **The openradar index.** The panel is a set of feeds, not of platforms: five hh.ru feeds added on 3 November had joined it and tripled the hh count for that day. A post counts when a panel feed saw it, so a new source changes nothing even when it meets the post first. Old vacancies raised in search no longer count as new: on hh.ru and Habr Career the vacancy number tells them apart (about 45% of the «new» hh vacancies of the first week were over a week old). The panel starts on 30 October and the base moves to 9 November – 6 December, four whole weeks after these rules. Migration 028 empties `research_daily`; the app rebuilds it.
- **Orders** cover the Russian-language market only, like vacancies: Freelancer.com and other English-language orders inflated the median budget from about 3 500 ₽ to 4 950 ₽. An order paid by the month is no longer a project budget.
- **«Money mass» and the AI premium** added monthly salaries to project budgets across markets; two thirds of the sum was foreign salaries. Both now use Russian-language project budgets alone, and the wording no longer claims a market budget or a premium for a skill.
- **Bank of Russia rates.** Pay converts at the official rate on the first day of the month of publication (`research_fx`), not at a fixed USD = 92 ₽. The fallback table is the rate of 1 November 2026. The feed and `/api/market` keep their own constants for now.
- **Intervals and fair comparisons.** Medians carry a 95% interval from order statistics, shown on the charts. Gaps for remote work, AI mentions and Moscow are measured at the same role and seniority (remote: +60% plainly, about +8% matched). «Pays the most» is claimed only when the leader's interval stands clear of the next one. Reports add a median for IT roles, medians by board, and how sums were written.
- **Duplicates.** A vacancy joins by title only at the same employer, and the employer is read from the post text too: the hh.ru feed has no author field, so different employers' «Программист 1С» could merge. Another feed reading the same page is recorded in `lead_sightings`, whose key gains `source_id`.
- **Role rules.** «Финансовый директор» no longer lands in marketing, nor occupational safety in information security. `t.me` and `telegram`, and the national Arbeitnow sites, each count as one platform.
- **Checking accuracy.** `radar research sample --n 300 --out gold.csv` writes posts to label by hand and `radar research gold gold.csv` scores the rules and the model against them. This decides `RADAR_EXTRACT_APPLY`; `research check` stays a rough comparison.
- `docs/RESEARCH_METHODOLOGY.md` is rewritten to what the code does: it described a quality index, daily exchange rates and other things that were never built. Their unused code in `src/research/methodology.ts` is gone. The public methodology pages are updated.

## 0.43.4

- RSS feeds with a bare «&» (`R&D`, `?a=1&b=2` in a link) are read: the strict XML parser dropped the whole feed, so GeekJob and Real Work From Anywhere gave nothing. Entities and CDATA are left as they are.
- The openradar index is served stale while it rebuilds, like the live report, and the background loop keeps both built.

## 0.43.3

- The live research report no longer makes a visitor wait: deriving a month of posts takes about 3 s of CPU, so a stale report is served at once while the next one is built behind it, and the background loop keeps it built from the start.
- The robots.txt log names each ATS source's own system (Workable, Recruitee, …) instead of «Greenhouse, Ashby, Lever» for all. docs/SOURCES_ROBOTS.md is regenerated with the sources added in 0.43.

## 0.43.2

- Research pages follow the primary key: a page takes 30 ms instead of 370, because an order by date sorted the whole period again for every page; the live report built in 6 s after a restart. The records still come out newest day first.
- `radar source presets --add --only geekjob,ats-workable` adds just the named presets; `--add` alone still adds every missing one.

## 0.43.1

- The image builds again: Node 25 and later ship without corepack, so `corepack enable` failed and 0.43.0 never deployed. pnpm 12.16.1 now comes from npm.

## 0.43.0

- **PostgreSQL 18.** `docker-compose.yml` runs `pgvector/pgvector:pg18-trixie` on a new volume `radar_pgdata18`. `deploy-server.sh` moves the data over with `scripts/pg-upgrade.sh`: a dump of the running 17, a restore into 18, and the old volume `radar_pgdata` left untouched for a rollback. **Without deploy-server.sh, run once before `docker compose up`:** `bash scripts/pg-upgrade.sh` (while the old `radar_postgres` is still running). See docs/BACKUP_AND_RESTORE.md.
- **Node 26 LTS** in the image (`node:26-trixie-slim`) and in CI; pnpm 12.16.1; hono 4.13.16, @hono/node-server 2.1.6, imapflow 2.10.0, mailparser 3.14.1, pg 8.23.1, vitest 5.1.0. GitHub Actions: checkout v7, setup-node v7, docker/login-action v4.
- Duplicates across boards. A vacancy with the same title at the same company within 30 days is one vacancy: an aggregator's copy (Himalayas, Working Nomads) joins the company's ATS page. The employer comes from the address on boards that name it (Himalayas, Greenhouse, Ashby, Lever, Workable, Recruitee, SmartRecruiters) or from the author. The one-day title rule no longer merges the same title at two named companies («IT Support Engineer» at ElevenLabs and at Socure).
- Copies are kept, not dropped: migration 027 adds `lead_sightings`, the lead page shows «Также опубликовано» with the other boards, and `/v2/leads/:id` returns `sightings`. The never-written `lead_duplicates` table is dropped.
- The near-duplicate index (MinHash LSH, 16 bands) lives in Postgres (`lead_minhash_bands`, migration 027) instead of the process: every worker sees one index and a restart loses nothing. The first lookup after the upgrade fills it with the last seven days; bands older than seven days are pruned hourly.
- Research reads posts a page of 2 000 at a time instead of the whole period at once, so the live report no longer holds a month of full texts in memory (the hub's peak was 743 MB); the ceiling of 200 000 posts per report is now 500 000.
- Memory ceilings in `docker-compose.yml`: `mem_limit` 2 GB for the app (`RADAR_MEM_LIMIT`), heap 1.5 GB (`RADAR_NODE_OPTIONS`), 1 GB for Postgres (`RADAR_PG_MEM_LIMIT`).
- Model extraction from any OpenAI-compatible provider pauses the batch on HTTP 429 and honours `Retry-After`, as GigaChat did: Groq's free plan counts requests per day and tokens per minute. Groq refuses Russian addresses, so `deploy/model-relay` is a small Vercel relay for it (docs/LOCAL_LLM.md).
- Sources: Workable and Recruitee career boards in the ATS adapter (with SmartRecruiters, which has no preset: its API disallows robots), the Working Nomads API adapter, and presets for GeekJob, Landing.jobs, Python.org jobs, Golang Projects, LaraJobs, Ruby on Rails Jobs, Elixir Jobs, Hacker News jobs, Dribbble jobs, Cryptocurrency Jobs and Real Work From Anywhere. Every new address was checked against its robots.txt; hh.kz, rabota.by, hh.uz and zarplata.ru were left out, since they disallow every address with a query, as hh.ru does.
- The sitemap source's memory of read pages stops at 20 000 per source.

## 0.42.2

- Salaries: a comma or a space joins digits only as a thousands separator before exactly three digits. 0.42.1 read «Команда 5, 120 000 ₽» as 5 120 000 ₽ and dropped the pay in «Требования: 2026, 150 000 руб»; «$259,300 - $350,800» still reads right.
- Remote detection (site preview and extension): an explicit «fully remote», «100% remote», «remote-first» or «полностью удалённо» wins over a passing «no onsite visits».
- Versions: package.json, src/version.ts and server.json agree again (0.42.1 changed only package.json, so CI and the Release were red and /health said 0.42.0). `deploy-server.sh` now refuses a release tag whose three version files disagree.

## 0.42.1

- US/international salary parsing: comma thousands separators (`$259,300 - $350,800`) are parsed accurately instead of truncating at the comma.
- Currency detection: when jobs explicitly specify USD/EUR/GBP, the currency is preserved as USD/EUR rather than falling back to default RUB.
- Market pay estimate (`/api/market`): excludes corrupt sub-$300 monthly job salaries and normalizes hourly rates (168h), preventing contaminated median estimates.
- Browser extension (0.12.1): detects multi-location hubs (e.g. Dallas, San Francisco, New York), recognizes onsite/hybrid jobs with transition periods instead of blindly labeling them remote, and displays market estimates in USD for foreign jobs.

## 0.42.0

- Members read their own Telegram into the feed. On `/me`, «Telegram-источники»: link the account by QR (Telegram → Settings → Devices → Link Desktop Device; the cloud password when two-step verification is on), then name a Telegram folder or a list of chats. Every 15 minutes the hub reads them and adds the orders it finds to the shared feed, credited to the member for points. Behind `RADAR_USER_TELEGRAM=true`.
- Only public channels and groups (with an @username) are read. Dialogs with people, bots and chats without a public link are skipped and counted on the source; nothing is ever sent from the account. A session Telegram revoked marks the account «link again» and stops its sources.
- Migration 026: the last read's count and note per personal source; phone numbers left from 0.40.3–0.41.2 are cleared.
- GigaChat: one token request at a time (parallel posts used to ask for a token each and all got HTTP 429 after a restart); on a 429 for the token or a chat call the batch stops, honours `Retry-After` (a minute by default) and leaves the rest for the next run.
- ATS boards may be up to 40 MB: OpenAI's Ashby board is about 14 MB and was dropped by the general 10 MB ceiling.
- New dependency: `uqr` 0.1.3 (MIT, no dependencies) draws the login QR as SVG.

## 0.41.3

- Duplicate detection works again for older leads. Migration 025 (0.40.4) rewrote `title_key` in SQL with its own rule: it kept «ё», dropped letters outside Latin and Cyrillic and did not cut at 160 characters, so reposts of those leads stopped matching. The step is gone from the migration, and the new `radar rekey` rebuilds every key with the app's rule. **After upgrading from 0.40.4–0.41.2, run once:** `docker compose run --rm -T radar rekey`.
- Migration 025 no longer carries hand-picked lead ids and names.
- Research widgets can be embedded on other sites: `/embed/*` sends `frame-ancestors *` and no `X-Frame-Options` (the global policy blocked every frame, and `ALLOWALL` is not a valid value).
- X-Ray reads Russian job titles: «Тестировщик», «Дизайнер», «Аналитик», «Фронтенд-разработчик» get their personas instead of the generic engineering set (`\b` only knows ASCII letters).
- Research, AI skill premium: no invented 100 000 ₽ baseline, a negative premium keeps its sign instead of becoming 0 %, no percent where either side has fewer than 10 paid posts, and the terms match whole words (`flux` no longer catches «influx»; html/css skills no longer make any frontend post «template coding»).
- Linking a visitor's own Telegram account is off unless `RADAR_USER_TELEGRAM=true`: nothing reads these sessions yet, and each one is full access to an account. With the flag off, `/api/tg/*` and `/api/user-sources` answer 404, and the server starts without `RADAR_WEB_KEY_SECRET` again (0.41.1 refused to boot in production without it).
- When it is on: removing an account logs its session out at Telegram first; the phone number is neither stored nor returned; one QR login per person at a time; a finished login no longer turns into `expired`; errors reach the client as codes, details stay in the log; personal source titles, folders and chat lists are length-checked.
- Releases: the Release workflow checks versions, types and tests before building and runs only in the public repo; `publish-public.sh` waits for green private CI on the exact commit; `scripts/hooks/pre-push` refuses commits by other authors or with a Co-Authored-By trailer (`git config core.hooksPath scripts/hooks`).

## 0.41.2

- Research data consistency, strict mathematical integrity & visual synchronization:
  - **Carta capital & volume alignment (`computeCartaCapital`)**: Grouped by canonical role taxonomy (`roleDef`), outputting Top 5 directions by gross capital with exact remainder aggregated into «Другие направления». Enforced strict 100.0% constraint for both volume (`nShare`) and capital flow (`capitalShare`), guaranteeing that total sample counts $N$ and shares match the underlying database and page tables exactly.
  - **Dynamic Task Transformation Benchmark (`computeTaskTransformation`)**: Replaced fictional 12-month retrospective estimates with an honest synchronous market cross-section (cross-sectional benchmark) calculating the actual live AI skill premium ($\text{AI Skill Premium}$), real sample counts $n$, and median compensation in rubles (₽) across routine tasks and emerging AI competencies.
  - **Authentic Bump Chart (`computeBumpChart`)**: Eliminated fictional 2025 quarters and months. Replaced with real dynamic rankings computed directly from database records across the 4 active weeks (`[По неделям]`) and market rhythm intervals (`[По дням недели]`: Пн, Вт–Ср, Чт–Пт, Сб–Вс) using horizontally tangented cubic Bezier splines and live client toggling.
  - **Simpson's Paradox editorial note**: Added clear methodological disclaimer under the weekly dynamics chart explaining the sample expansion from October 26 (addition of national platforms `hh.ru` and `trudvsem.ru`), preventing misinterpretation of median salary adjustments.
  - **Dynamic editorial takeaways (`computeEditorialInsight`)**: Editorial lead cards now derive facts, contrasts, and media citation quotes dynamically from live Carta table calculations.

## 0.41.1

- Security hardening for user-connected Telegram accounts and session crypto:
  - **Sanitized status endpoint**: `TelegramAuthService.getAuthStatus` emits `PublicTelegramAccountRecord`, stripping `sessionEncrypted`, `iv` and `tag` so encrypted session ciphertexts never leak to the client or browser network logs.
  - **Production secret enforcement**: `deriveUserSessionKey` and `TelegramAuthService` reject the insecure fallback secret (`openradar-telegram-key-secret-fallback`) when `NODE_ENV === 'production'`, enforcing a real $\ge 16$-character `RADAR_WEB_KEY_SECRET`.
  - **Environment variable guard**: `telegram-account.ts clientFor` validates `sessionEnv` against `TELEGRAM_SESSION_ENV_RE` (`/^RADAR_TELEGRAM_SESSION(?:_[A-Z0-9]{1,32})?$/`), preventing unauthorized access to other server environment variables.

## 0.41.0

- X-Ray & Decision Maker Discovery engine (direct candidate-to-lead outreach):
  - **Core X-Ray module (`src/core/xray.ts`)**: Deterministic Google Dork generator with corporate entity normalization (`cleanCompanyName` stripping legal noise like ООО, АО, LLC, Inc., quotes and web prefixes), leadership persona categorization (Go, Python, JVM, Frontend, Mobile, DevOps/SRE, QA, Data/ML, Design, Product), and multi-platform Boolean queries.
  - **1-Click X-Ray Navigator in Browser Extension (`extension/`)**: Automatically detects company, role, and tech stack from active tab or `JobPosting` schema; renders 1-click search buttons for LinkedIn, Telegram (chats and channels), Habr tech articles, and GitHub contributors. Includes copyable value-focused outreach pitch template.
  - **MCP Tool `xray_generate_dorks`**: Exposed to AI agents (Claude Desktop, Cursor, Antigravity) via `src/mcp/server.ts` to programmatically generate targeted Boolean queries for any company and role.
  - **Zero-backend client execution**: All search queries execute directly from the candidate's browser, preventing server IP bans, CAPTCHAs, and eliminating personal data storage risks under 152-FZ/GDPR.

## 0.40.5

- Research benchmark & media engine:
  - **Task Transformation Benchmark («Трансформация контрактных задач: автоматизация рутины vs новые специализации»)**: Academic taxonomy (`TASK_TRANSFORMATION_TAXONOMY`) tracking shift from routine automated tasks to emerging high-value specializations, with $n \ge 30$ sample reliability badges.
  - **Dual Carta Capital & Volume Analysis**: Side-by-side volume ($N$) and gross capital flow ($\sum$) distribution table with median ($P_{50}$), IQR ($P_{75}-P_{25}$), and 10% trimmed mean.
  - **Bump Chart with Dual Tracking**: Dynamic skill demand trajectories with client-side toggle for both Quarterly (`[По кварталам]`) and Monthly (`[По месяцам]`) intervals using smooth SVG Bezier curves.
  - **Editorial Takeaways & 1-Click Media Citations**: Formatted key insights with single-click quotation copying for tech journalists and researchers.
  - **Public Embed Widgets & Research Attribution**: Route `GET /embed/:chartId` (`carta`, `bump`, `task-transformation`) with CORS and iframe modal generator with tracking tokens (`ref=embed`).
  - **Strict Monochrome Design**: Adheres to openradar monochrome palette (`#09090b`, `#ffffff`, `#71717a`, `#e4e4e7`), with colors reserved strictly for chart data marks.
  - **Enriched Dataset Metadata**: CC BY 4.0 license, `variableMeasured` schema attributes, and direct data download distribution links.

## 0.40.4

- Technical, SEO and UX/UI audit phase 2:
  - **Clean title parsing & HTML entity unwrap**: Two-pass HTML entity decoding for double-encoded entities (`&amp;quot;` -> `"`). Strips glued metadata labels (`Компания:`, `Формат:`, `Локация:`, etc.) following job titles and removes noise punctuation and Braille spaces (`\u2800`).
  - **Schema.org JobPosting hiringOrganization guard**: Non-greedy lookahead stops capturing employer company names before standard job section headers (`Формат`, `Локация`, `ЗП`, `График`, `Занятость`, `Вилка`, `Опыт`, `Стек`, `Требования`, `Обязанности`, `Условия`, `О нас`, `Всем привет`, `Мы`, `Контакты`), capping max length at 45 characters.
  - **Mobile viewport (390×844) fold fix**: Filter count logic fixed so visiting without filters does not treat language as active, keeping `<details id="feed-filters">` collapsed by default on mobile screens (< 640px). Reduced search bar padding to avoid clipping search placeholder.
  - **Database migration 025**: Cleans HTML entities, Braille blank spaces, glued metadata and trims noise punctuation from historical lead titles, keeping `title_key` synchronized.

## 0.40.3

- User Telegram account session encryption and QR login infrastructure (AES-256-GCM + HKDF with AAD).

## 0.40.2

- Technical, SEO and UX/UI audit improvements across the site:
  - **Multline and HTML entity parsing**: Cheerio `.tgme_widget_message_text` converts `<br>` tags to newlines before text extraction; `decodeHtmlEntities` supports unclosed entities (`&sup2` -> `²`, `&deg` -> `°`), and `stripInvisible` removes Braille blank spaces (`\u2800`).
  - **Clean title extraction**: `cleanTitle` ignores degenerate one-line city or format lines (e.g. `Санкт-Петербург`, `Москва`, `Удаленка`), searching for the actual vacancy title on subsequent lines; joins multiline titles with delimiter ` · ` and strips leading dashes and blank symbols.
  - **Accessibility (WCAG AA)**: Moved `<header class="top">` and `<footer>` outside `<main id="main">`; added semantic `aria-label` to feed filter selects (`sort`, `budget`, `skill`, `language`) and close dialog buttons (`aria-label="Закрыть окно"`).
  - **Mobile UX (390×844)**: Filters are collapsed by default on mobile viewports (< 640px) unless active filters are present in the URL, reducing initial fold height so orders appear on the first screen; updated select padding to `padding: 0 34px 0 12px`; shortened search placeholder to `Поиск по заказам и навыкам`.
  - **SEO & Schema.org**: Added `og:description`, `og:url`, `twitter:description`, and `WebSite` + `SearchAction` JSON-LD schema on the main page (`/`); updated `/leads/:id` to emit `JobPosting` schema with `employmentType: 'CONTRACTOR'` for gigs, parsed employer company from text (`(?:Компания|Работодатель|Company)\s*:\s*([^\n·]+)`), and cleaned leading hashtags from `meta description`.
  - **Interactive redacted contacts**: Replaced static `[контакт скрыт]` with interactive `<button type="button" class="redacted-btn" onclick="openLoginModal()">` and made sidebar «Контакты видны после входа» trigger the GitHub sign-in modal with graceful fallback.
  - **Non-blocking toast alerts**: Replaced blocking `window.alert()` in manual polling (`[data-poll]`) with toast notifications.

## 0.40.1

- Fix Telegram MTProto client leak: when MTProto handshake or connection times out or fails
  with a transport error (e.g. over a proxy), the failed `TelegramClient` is destroyed cleanly
  with `client.destroy()`, preventing zombie client instances from accumulating in memory.
  A 60-second cooldown prevents repeated connection attempts from spamming Telegram DCs on every poll tick.
- Dynamic feed skills filter: the `<select name="skill">` dropdown is dynamically populated
  from actual active leads in the current window (top 30 significant skills with count, filtered
  for count >= 2), with fallback to canonical tech skills. Current query skill is always retained.
- Proxy-aware robots.txt checks: `radar robots` and source audits route Telegram checks through
  the configured proxy (`undici` ProxyAgent), generating `docs/SOURCES_ROBOTS.md`.

## 0.40.0

- robots.txt discipline (#62): `src/net/robots.ts` reads robots.txt by RFC 9309 (the `RadarBot`
  group or `*`, the longest rule wins, `Allow` on a tie, `*` and `$`; no robots.txt allows all,
  a site that does not answer is «unknown», not a ban). `radar robots` checks the address every
  enabled source polls; `--markdown` prints the source log for `docs/SOURCES_ROBOTS.md`.
- The hub checks once a day and logs disallowed addresses; the admin source page shows the
  verdict. Nothing is switched off by the check: the operator decides per source. Adapter rule 6
  in docs/ARCHITECTURE.md: a site's protection is not worked round.

## 0.39.0

- Points in Telegram: after the hourly rating run, a user with a linked chat gets one message about
  what was credited or taken since the last one («+10 — вы нашли первым, заказ подтвердили: …»,
  «−10 — ваш заказ скрыли как мусор»). Each credit is reported once (`ledger_notices`); credits
  from before the chat was linked are not sent.
- Personal agent token: Profile → «Токен для ИИ-агента» issues an `mcp_…` token, shown once, one
  per user (a new one revokes the old, «Отозвать» removes it, only its SHA-256 is stored). With it
  `/mcp` acts as that user: their tier, delay and contacts.
- MCP `save_search` subscribes the user to a search (query, type, skill, IT, remote, budget,
  market) and `list_saved_searches` lists them. Without the token they say how to get one.
- Migration `023_notices_and_agent_tokens.sql`.

## 0.38.0

- `radar retitle` — a one-off pass over stored leads whose titles still open with channel
  hashtags: the title is recomputed from the post body with the v0.37.0 rules, the dedup
  key (`title_key`) is rebuilt, and the previous title is kept in `metadata.retitle_from`.
  The v0.37.0 pipeline fix only changed new leads; posts ingested before it kept their
  «#ищу #смм» titles.
## 0.37.0

- Lead quality: a hashtag-only first line of a channel post («#ищу #смм») is no longer
  the title — the first content line is taken instead, leading and trailing hashtag tokens
  are stripped (a hashtag between words stays). Jobs found by this: the feed's titles
  stopped opening with channel tags.
- Salary display: when a range is inferred to be annual (the floor heuristic), the raw
  salary now says «per year» — a bare «170000–200000 USD» read as monthly before.
- ATS locations are normalized: Greenhouse codes («US-CA-Menlo Park») and multi-part
  strings («London, United Kingdom») become plain cities.
- `score` is in the public API projection and the OpenAPI schema — agents can rank by it.
- Rate-limited routes answer with `x-ratelimit-limit/remaining/reset` headers.
- `radar setup` writes .env with fresh secrets (does not touch an existing one); the
  new-source form shows the poll pacing it always kept (intervalSec, perPoll, maxAgeDays).
- docs/SIGNALS.md: subscription payloads, HMAC verification, delivery and pause rules.
## 0.36.0

- Adapter-declared poll pacing: a source adapter may set `defaultPollIntervalSec`, and
  `pollAll` skips it until the interval passes (an explicit `config.intervalSec` still wins).
  Arbeitnow polls every 30 minutes instead of every tick — it was re-reading the same 50
  offers around the clock, 82 000 dedup checks a day for 633 inserts; the ATS company
  rotation, Hacker News and RemoteOK slow down to hourly or two-hourly. A restart polls
  everything once, then the intervals hold.
## 0.35.0

- SEO and discovery: the public sources index and source pages are indexable again
  (robots.txt only keeps operator routes out — /sources/new, /sources/catalog, edits);
  every page advertises the feed with `<link rel="alternate" type="application/rss+xml">`,
  so readers and crawlers find the RSS without the footer; /network sends
  `Cache-Control: public, max-age=600` to match its 10-minute cache.
- docs/ROADMAP.md — the directions, their epic issues and the v1.0 criteria;
  the README documentation table lists the newer guides (JobSpy export, local LLM,
  brand) and links the good first issues.
## 0.34.0

- Closure events: when a lead leaves the active feed — closed by participants, hidden as
  junk or scam — matching subscriptions are notified the moment it happens. The webhook
  payload (`event: "lead.closed"`) carries the reason and the lead's public projection, signed
  like the digests; Telegram sends a short «Закрыт» card. A subscriber is never told about a
  lead their tier could not see yet, paused subscriptions stay quiet, and ten failed pushes
  pause the subscription as with digests. Live transitions only: the hourly rating recompute
  does not wake subscribers over old closures. The feed-side filter matcher
  (`matchesSavedFilters`) mirrors the SQL semantics — type, skill, the IT set, remote,
  language, budget and query words.
- The wall of stories: an issue form «Я нашёл заказ через openradar» collects how the lead
  was found and what helped; a maintainer label (`on-the-record`) rebuilds `docs/stories.json`
  and the README badge counts the stories on the record. Linked from `/contribute`.
## 0.33.0

- OpenAPI 3.1 description of the public read API at `/openapi.json`, discovered through an
  RFC 9727 catalog at `/.well-known/api-catalog` and linked from `llms.txt`. A test keeps the
  schema honest: every field of a live `/api/leads` lead must be described by the `Lead` schema.
- JobSpy-compatible export: `radar export --jobspy` writes the columns pandas pipelines of
  JobSpy expect (SITE, TITLE, COMPANY, … with CURRENCY, POSTED_PERIOD extras), amounts in the
  posting currency, contacts never exported. See docs/JOBSPY_EXPORT.md.
- The network page `/network`: the 30-day participant leaderboard (names only from published
  profiles, keys abbreviated) and the sources of the week with their leads; private channels
  are never listed. Cached for 10 minutes.
- `/contribute` — the three ways to bring posts into the network (a Telegram account, a parser,
  a full node) on one page with real snippets, tier table and the /network attribution link;
  the footer's «Запустить свой узел» and «Предложить источник» now land there.
- Adzuna adapter (official API, ~20 countries): keys live in RADAR_ADZUNA_APP_ID/KEY
  environment variables, only real (not board-guessed) salaries become budgets, country
  decides the currency, annual full-time pay is marked so the normalizer reads it right.
  Preset «Adzuna — Вакансии США».
- `/trust` — what is collected (public postings only), what is never collected, security
  notes and the removal paths; linked from the footer.
- docs/LOCAL_LLM.md — running the classifier and research extraction on ollama/LM Studio
  with any OpenAI-compatible local endpoint. integrations/n8n — two ready workflows
  (Signal webhook → Slack, daily /api/delta → Google Sheets). .github/FUNDING.yml.
## 0.32.1

- The subscription bot reads its messages by long polling instead of a webhook, and Bot API calls
  go through `RADAR_PROXY_URL`: from the hub in Russia `api.telegram.org` does not answer directly,
  and Telegram cannot be counted on to reach the hub. The `/api/telegram/webhook` endpoint is gone.
  A failed start is retried every minute.

## 0.32.0

- Saved searches: «Следить» in the feed follows the filters on screen (query, type, IT, remote,
  budget, skill, language). New matching leads arrive in Telegram or on a webhook, at most every
  15 minutes and up to 10 a message, never before the user's tier delay would show them in the
  feed. Up to 20 subscriptions per user, managed in the profile: pause, delete, Telegram or
  webhook. Migration `022_subscriptions.sql`.
- Telegram: the hub's bot (`TELEGRAM_BOT_TOKEN`, `RADAR_SUBSCRIPTION_BOT=true`) links a private
  chat by a one-time code from the profile; `/stop` unlinks it.
- Webhooks: https only, public addresses only (the SSRF guard checks on save and on every send),
  signed with HMAC-SHA256 over «timestamp.body» (`X-OpenRadar-Signature`,
  `X-OpenRadar-Timestamp`). Ten failed sends in a row pause the subscription.
- One style for form controls: every text field, select and textarea takes the same height,
  pill corners like the buttons and the search bar, and a soft grey ring on focus instead of the
  black outline and double black border. Tokens `--control-h`, `--control-radius`, `--focus-ring`;
  inline field styles removed. Keyboard focus on links and buttons stays visible.

## 0.31.0

- Source health says what a source is doing (`src/core/source-health.ts`): works, empty (answers
  with nothing new), unstable (the last poll failed), broken (3 failed polls in a row), blocked
  (401, 403, 429, a captcha or a Telegram flood wait). «Broken» and «empty» are no longer one red
  dot, and one night outage of a foreign board no longer reads as a dead source. `/sources` and
  `/api/sources/health` (`state`) show it.
- The salary median behind «зарплату проверить» is computed by the database over every vacancy of
  the last 30 days. It was taken from the newest 5000 leads, about one day of the hub.
- «Только IT» in the feed filters (`it=1`, also for RSS and the API): development, data, DevOps,
  1C, site builders, bots and the engineering categories of company boards.

## 0.30.0

- Shorthand amounts are read: «от 150к», «25-30к», «от 70 до 150 тыс рублей», «$170k-$300k»,
  «£100k–£120k», «1,5 млн ₽», «45.000,00 ₽», «З/П: 4.500$» (it was 500 dollars before), kopecks
  and cents after grouped thousands are dropped. «401k» and «4k display» are not money.
- Money that is not pay is skipped: turnover, revenue, ARR, average check, deal size, valuation
  («6.5 млн рублей оборота» in a CV, «средний чек 100–150 тыс»).
- Bounds by period: «3 000 ₽ за смену» or «$100 per day» is compared with monthly pay as 21
  working days; an «hourly» rate above $500 is not hourly.
- Text hygiene for agents: bidi overrides, Unicode tag characters (hidden ASCII instructions),
  invisible joiners and control characters are removed at intake, and from titles and texts in
  the API and MCP for posts stored earlier. The MCP tool descriptions say that post text is data,
  not instructions.

On a week of hub posts from free-text sources the new parser reads pay in 2% more posts and
fixes several wrong amounts; stored posts keep their amounts.

## 0.29.1

- Job seekers and contractors advertising themselves are rejected on every source, not only where
  a folder excludes them: «Ищу позицию CMO», posts tagged `#резюме`, `#resume`, `#cv` or `#помогу`.
  On two weeks of delivered channel posts this caught five CVs and nothing else.

## 0.29.0

- Money in free text is read with its currency: `$3,500`, `€2000`, `1500PLN`, `150 000 ₸`,
  `500 бел. руб`, `£1,200` (RUB, USD, EUR, PLN, KZT, BYN, UAH, GBP, CHF, CAD, AUD). An amount next
  to «бюджет», «оплата», «budget», «rate» wins over other numbers in the post. Before, only roubles
  were read from text.
- Titles lose board noise: a trailing budget («(Бюджет: 150 000 ₽)», «- 1500PLN», «[$5000]»),
  «(для всех)», «(срочно)» and leading tags like «[Kwork]». A one-word title («Радуга») gets the
  first sentence of the description.
- More vacancy boards and `/jobs/`, `/vacancy/`, `/careers/` links make a post a vacancy.
- «Data entry» posts titled as data entry with pay in euros or dollars stay rejected after the
  title cleanup; company vacancies that list data entry among duties are kept.
- The «Добавить по ссылке» preview strips page navigation and footers and reads city, pay and
  currency from the text when the page has no JobPosting salary.
- Near-duplicate search uses 16-band LSH over the MinHash sketch instead of scanning a week of
  leads.
- `zł` and the new currency codes are not matched inside words («100 audits» is not Australian
  dollars).

## 0.28.2

- Channel vacancies with «Зарплата:» glued to the title («Fullstack-разработчикЗарплата: 120 000 руб.
  Без опыта») are vacancies; «без опыта» counts as a vacancy sign in channel posts.
- Promo posts with «акция действует», «возвращаем до 25%», «скидка 30%» are `channel_ad`.

## 0.28.1

- `radar rescore` and `radar requality` read long windows page by page: the store returns at most
  5000 leads a call, and `requality --days 60` stopped at the newest 5000.

## 0.28.0

- The quality stage (`src/core/quality.ts`): the feed no longer ranks channel promos, roundups and
  schemes as work. A post keeps its place in the database, but a flag with a reason sinks it in
  «Сначала лучшие» and shows on the row: `channel_ad` (a course sale, a new stream, a webinar,
  an article) −50, `mlm` −40, `digest` (several vacancies in one post) −20, `outstaff` −10.
  The API returns `qualityFlags`, MCP returns `flags`.
- Telegram and webhook posts get their real type: a channel vacancy with «Зарплата: … на руки»
  and «Полная занятость», or «Аналитик в X — IT-компания…», is a vacancy, not an order.
  On a week of hub posts a third of the channel «orders» were vacancies.
- `radar requality --days 60` runs the stage and the rating again on stored leads; votes are kept.

## 0.27.4

- The default ranked feed has no 7-day window: the rating already fades with age, and a node
  whose leads were all older than a week opened on an empty feed. An explicit «Сначала лучшие»
  or «Сначала дорогие» still looks at the last week.

## 0.27.3

- «За сутки найдено» says «5 000+» when the count reaches its cap instead of a flat 5 000.
- New README screenshots of the current feed, English and Russian.

## 0.27.2

- Currency detection matches whole words: «евро» in «Европа», `aud` in «Claude» or «audit»,
  `cad` in «academy» and «франк» in «Франкфурт» no longer turn roubles into euros, Australian
  or Canadian dollars. A post that names roubles is in roubles. Kwork leads are always in
  roubles. Stored leads of the last 60 days were recomputed on the hub.

## 0.27.1

- The home feed opens in the interface's market: a Russian page shows Russian-language leads,
  «Любой язык» (`language=all`) shows every market. Ranked by rating, the first screen of 0.27.0
  was all US company boards with yearly dollar salaries. RSS, the API and MCP keep every
  language by default; the RSS link on the page carries the language it shows.

## 0.27.0

- The home feed opens with «Сначала лучшие»: the lead rating, losing 4 points a day of age, over
  the last week. «Сначала новые» is one click away; RSS, the API and MCP stay newest first by
  default, and `sort=score` everywhere uses the same fading rating.
- A vacancy whose monthly pay is under 15 000 ₽, or under 30% of the median for its role
  (category, else first skill; 30 days, at least 20 vacancies), shows «зарплату проверить» in the
  feed instead of the number; the lead page keeps the number with a warning. hh.ru "project
  work" ads put lesson and task rates into the monthly income field, which made the feed look
  broken next to real salaries.
- «За сутки найдено N» links to /sources, where the number breaks down by platform.
- `pnpm init:env` (or `node scripts/init-env.mjs` on a server) writes `.env` with random secrets.
- README in Russian (`README.ru.md`), code of conduct, pull request template; the docs point to
  the platform catalog instead of the removed «Загрузить популярные биржи» button.

## 0.26.4

- `/api/preview` fetches a URL only for a signed-in person or an admin; it was open to anyone
  on a public node. It no longer skips the same-origin check, and its limit is 20 requests in
  10 minutes. A refused or failed fetch answers with a short code (`blocked_url`,
  `preview_failed`); the reason, which can name internal addresses, goes to the log with the
  URL and the client address.
- CI fails on known high-severity vulnerabilities in production dependencies (`pnpm audit`).

## 0.26.3

- Security: the SSRF guard missed IPv4 addresses written as IPv6. WHATWG URL turns
  `[::ffff:169.254.169.254]` into `[::ffff:a9fe:a9fe]`, which passed the check, so the link
  preview could read the cloud metadata service and other internal addresses. The guard now
  parses addresses to bytes and checks the IPv4 inside mapped, compatible, NAT64 and 6to4
  addresses; Teredo, site-local and multicast are refused. Requests to user-supplied URLs
  (preview, sources, liveness) also check the address at connect time, so DNS rebinding
  cannot swap in a private address after the check.

## 0.26.2

- Outgoing TLS offers the classic key exchange groups (X25519, P-256, P-384) instead of Node
  22's post-quantum share, whose two-packet handshake some networks drop: from a Russian
  server npm, Jobicy, Jobspresso and RemoteOK timed out while connecting. `RADAR_TLS_GROUPS`
  overrides the groups, `auto` restores Node's default. The Docker build installs packages
  over TLS 1.2 for the same reason; 0.26.1 never built for it.

## 0.26.1

- The score pills are gone: a lead shows its number only. In Russian the score is called
  «рейтинг» everywhere; a participant's standing is called «очки».
- A vote on the site counts for the voter's web key when it matches the outcome of a lead a
  network participant brought. It is not paid when the account brought the lead itself, and
  one person gets one vote: a site vote is dropped when a key of the same account signed too.
  The profile says when votes earn points.
- Phones: the filters open from a button with the number of set filters; RSS moves into the
  filters; the search pill keeps only «Найти»; a lead row keeps its rating on the right; the
  feed starts higher; buttons, nav links, the back link and the vote buttons (now two by two)
  are at least 40 px tall; fields use 16 px text so iOS does not zoom in; hover effects apply
  only where there is a pointer.

## 0.26.0

- A pill beside every score says what it means: strong (80+), good (60-79), weak (40-59),
  noise (below 40), on the feed and the lead page, in light and dark themes.
- «Прямой заказчик» is shown only for boards where the employer or client posts the lead
  (hh.ru, Работа России, company career pages, Kwork, FL.ru, Хабр Карьера, Freelancehunt),
  never for agencies or recruiters and never for aggregator feeds; `config.direct` overrides
  it per source. It used to be shown for every author without «агентство» in the name.
- Keyboard focus is visible everywhere, and a «К содержимому» link opens every page.
- The feed's «за сутки» counts a full day of what the visitor's tier can see, cached for ten
  minutes per tier; it used to count leads the visitor could not open yet.
- Limits per IP on public feeds, configurable: `RADAR_FEED_RATE_PER_MIN` (120, the feed and
  `/api/leads`), `RADAR_RSS_RATE_PER_MIN` (60, every RSS route), `RADAR_DELTA_RATE_PER_MIN`
  (30, `/api/delta`), `RADAR_SITEMAP_RATE_PER_MIN` (10, `/sitemap.xml`).
- Whoever brought a lead opens it at once, before the tier delay lets others see it; the
  profile's links used to lead to «not found». The not-found page shows the signed-in account.
- CI fails when package.json, src/version.ts and server.json disagree on the version.

## 0.25.4

- `radar telegram folder` gives a new folder an id above every existing folder, shared ones
  included. mtcute chose it over plain folders only, so the new folder took the id of a shared
  folder and Telegram replaced that folder.

## 0.25.3

- A Telegram folder is found by its title whether Telegram returns it as a plain folder or a
  shareable chat list; mtcute's lookup saw only plain folders, so a new folder was not found.

## 0.25.2

- The Telegram account source reads a folder from the folder's own chat list: listing dialogs
  by folder failed with INPUT_PEERS_EMPTY for a folder with no pinned chats.
  `radar telegram chats --folder` lists the same chats.

## 0.25.1

- `/mcp` answers GET and DELETE with 405, as Streamable HTTP asks of a server without a
  server-sent stream; the server reports its real version and a short instruction for agents.
- `server.json` describes the hub's MCP server for the MCP Registry; the guide says how to add
  `https://openradar.fun/mcp` as a connector in Claude and Claude Code.

## 0.25.0

- What a signed-in person adds on a hub, by link or with the extension, earns rating: every
  GitHub account gets a participant key the hub derives from `RADAR_WEB_KEY_SECRET` (the admin
  token when unset), and the post is recorded as that key's observation, first when it is new.
  The account's tier counts its own key and its web key together.
- The profile shows points (the rating ×10) over 30 days, how many are left to the next tier
  and what it gives, what each point was for, and the account's posts with their state:
  credited, awaiting confirmation or hidden.
- MCP `search_leads` filters in the database instead of over the latest 200 leads and takes
  `market` (ru, intl), `remote`, `since` ("24h", "7d" or a date), `sort`, `min_budget_rub`
  and `offset`; it answers with ten compact results and `next_offset`.

## 0.24.0

- The language follows the visitor across the site: a browser that prefers any language other
  than Russian, Belarusian, Ukrainian or Kazakh gets English, and the footer switch sticks.
  Research pages send English readers to their `/en/research` twins, and the switch lands on
  the twin of the page; About and FAQ have English versions. The «English» button and the
  «Русская версия» links are gone.
- The platform catalog (`/sources/catalog`) replaces «Загрузить биржи»: every ready-made
  platform with what it is, grouped into Russian boards, foreign boards and company career
  pages, connected one by one or all at once. The silent @freelance_orders preset is dropped.
- The new-source form shows every type again, as cards with a line on what each is for, and
  fills hh.ru, Работа России, RemoteOK, Remotive, company career pages and sitemaps too.
  Editing a source keeps the settings the form does not show (proxy, perPoll, maxAgeDays).
- The source page and the sources list put their buttons beside the title, not in the header.
- The extension page draws its install steps with a thin line and light numbers.
- `radar telegram scan` lists every channel and group of the account with its last post;
  `radar telegram folder <title> --add <chats>` creates a Telegram folder or adds chats to it;
  `radar telegram login --save <file>` writes the session to the file instead of the screen.

## 0.23.0

- Research in English: `/en/research` (live and monthly reports, findings written from the
  same figures), `/en/research/index` and `/en/research/methodology`, linked both ways with
  hreflang and listed in the sitemap.
- The research, catalog, about and FAQ pages show the signed-in account; they used to show
  «Войти» to everyone.
- The Telegram account source can read a Telegram folder (`config.folder`): every channel
  and group in it, refreshed every half hour; private dialogs are never read.
  `radar telegram chats --folder <title>` shows what the folder holds and lists the folders.
- The new-source form explains each type and offers only the types it can fill; career
  pages, sitemaps and international APIs come from the presets.

## 0.22.0

- The openradar index (`/research/index`, `.json`, `.csv`): new Russian-language
  vacancies and orders a day on a fixed panel of boards (vacancies: hh.ru, Хабр Карьера,
  getmatch, Работа России; orders: Kwork, FL.ru, Freelancehunt), as a seven-day mean against
  a base of 100. The base is 2-29 November 2026; until it is over it is provisional, every
  day since 27 October. Roles with three vacancies a day in the base get an index of their
  own. Sources added later never enter it.
- Daily counts by type, platform, role and scope are saved in `research_daily` once a day is
  over (the last two days are redone); `radar research daily --from <day>` redoes them.
- The live report reads only the head of company career-page posts and up to 200 000 posts,
  so a month of the wider flow fits.

## 0.21.2

- The getmatch preset lost the backslash of its URL pattern and matched nothing; it is a raw
  string now, with a test. Sources added from the old preset need the pattern fixed.

## 0.21.1

- The name is written openradar, in lowercase, across the site, the reports, the extension
  and the docs (docs/BRAND.md).

## 0.21.0

- A `sitemap` source: vacancy pages listed in a site's sitemap, read through their
  schema.org JobPosting markup, the newest first and a few per poll with a pause between
  pages. When the markup holds only a line, the page description (often with the pay) joins
  the text. For boards with no feed whose API is closed to robots.
- getmatch.ru preset on top of it.

## 0.20.0

- Company career pages: a new `ats` source reads the public job-board APIs of Greenhouse,
  Lever and Ashby (no key). One source holds a list of companies of one system and reads a
  few of them per poll in turn; only postings of the last `maxAgeDays` (30) enter. Ashby and
  Lever salary ranges come along. Three presets with 111 verified company boards.
- Research: the main figures describe the Russian-language market (posts written mostly in
  Cyrillic). English-language vacancies are counted apart in the international section, so
  thousands of foreign company jobs do not shift the shares, roles or employer lists. The
  dataset gains a `scope` column; the methodology explains the split and the model check.

## 0.19.0

- Sources can go through a proxy one by one: `config.proxy: true` sends every fetch of the
  poll through `RADAR_PROXY_URL` (an HTTP CONNECT proxy; Tor's HTTPTunnelPort works), or
  `config.proxyUrl` names a proxy of its own. Boards reachable directly stay direct.
- The Telegram account source connects through `RADAR_TELEGRAM_PROXY` (SOCKS5, HTTP, or an
  MTProxy link) on hosts where Telegram is blocked.

## 0.18.0

- Public feeds (`/`, `/api/leads`, `/feed.rss`, `/api/delta`) are limited to 120 requests a
  minute per client, so a scraper loop cannot pin the database on a node without a proxy
  limit.
- `/health` also reports `enabledSources` (the sources actually polled) and `last24h`.

## 0.17.1

- GigaChat requests from the hub and the CLI went through the global fetch, which does not
  trust the Russian root CA, and all failed with "fetch failed". They now use the GigaChat
  TLS client unless a test substitutes its own fetch.

## 0.17.0

- GigaChat for model extraction: `RADAR_EXTRACT_PROVIDER=gigachat` with `GIGACHAT_AUTH_KEY`.
  The 30-minute token is cached; the Russian Trusted Root CA is trusted only for GigaChat
  requests. Default model GigaChat-2-Pro, one request at a time.
- Shadow mode: model answers are saved but stay out of the figures until
  `RADAR_EXTRACT_APPLY=true`.
- `radar research check` compares the model with the rules where both answer (role, grade,
  pay) and says when agreement reaches 85% on 30+ comparisons; `research extract --calibrate`
  sends posts whose pay is known first.

## 0.16.0

- Foreign sources, queue one: Remotive (official keyless API), Arbeitnow (official
  keyless API, Germany/EU) and the monthly Hacker News "Who is hiring?" thread through
  the official Algolia API (top-level comments only), plus presets for the verified
  feeds of Himalayas, Jobspresso, CryptoJobsList and RemoteWorker UK. Every adapter
  declares access and risks and ships with a fixture and a test.
- Currency detection and USD-normalised rates for PLN, CHF, AUD and CAD, so
  international pay is detected, converted and filterable.
- `src/version.ts` tracks `package.json` again: the hub reported 0.12.0 while
  shipping 0.15.0.

## 0.15.0

- Model extraction for the research reports. With `RADAR_EXTRACT_ENABLED=true` and an
  OpenAI-compatible API key, a language model reads posts in batches (up to
  `RADAR_EXTRACT_PER_HOUR`, newest and those without pay first) and returns pay, role,
  grade, language, city and employer as strict JSON (`metadata.model`). The answer is
  checked field by field; page markup, the rules and the board's budget always win, and
  answers below 70% confidence are not used. Posts the model is sure are ads, resumes or
  spam are left out of every figure.
- The report shows where the pay came from (page, text, budget, model) and how many posts
  the model left out; the methodology describes the model step.
- `radar research extract --limit 20` runs a batch and prints what the model found;
  `radar research snapshot 2026-10` freezes a month by hand.

## 0.14.1

- A monthly report over a month the base covers only in part names its days:
  «Октябрь 2026 (с 22 октября)», and its quotes say «с 22 по 31 октября 2026 года».

## 0.14.0

- Market research at `/research`: pay in vacancies (roubles per month) and order budgets,
  with medians and quartiles by role, grade, language, city, remote work, skill and AI
  mentions; top employers; weekly dynamics; findings with ready quotes that carry the
  source, the period and the sample size. A figure needs 10 posts with pay, quartiles 20;
  an employer posting the same vacancy many times counts once.
- Role pages `/research/roles/<role>`, the methodology at `/research/methodology`, the live
  report as JSON (`/research/report.json`) and the data as CSV (`/research/dataset.csv`,
  derived fields only, CC BY 4.0). Last month's report is frozen early in the next month
  (`/research/2026-11`, `.json`) and never changes. Private nodes keep the section closed.
- Pay keeps what «от» and «до» mean: a range counts as its middle, one bound as itself.
  Roles, grades, languages and employers come from the title, Хабр tags and the post.
- The closed-post check reads schema.org JobPosting on the pages it already loads and
  stores pay, employer, grade and specialization (`metadata.facts`); leads without pay
  get it from the page.
- Jobicy, We Work Remotely and RemoteOK posts are vacancies; migration 020 fixes older ones.

## 0.13.0

- Search pages: 28 catalog pages instead of 14 (new: WordPress, Битрикс, парсинг,
  нейросети, SEO, PHP, игры, тестирование; vacancies for Python, frontend, DevOps,
  analysts, QA and designers). Each page has a paragraph on what it collects, questions
  and answers, links to related pages and breadcrumbs, with FAQPage, BreadcrumbList and
  ItemList markup. Rows open the lead page on the hub instead of leaving the site.
- New pages: `/catalog` (every category), `/about`, `/faq` and `/llms.txt`. The footer
  links them and shows the first 12 categories.
- Lead pages get a canonical link; closed and expired leads get `noindex`. Vacancy markup
  adds `validThrough` and remote work; orders use `name` and `datePublished`.
- The home page title names what the site is; `/extension` gets a description and a
  canonical link. Sitemap adds the new pages with `lastmod`; robots.txt also closes
  `/admin`, `/me`, `/login` and `/submit`.

## 0.12.0

- New source «Telegram (свой аккаунт)», kind `telegram-account`: reads the channels and
  chats your account is in, private ones included, through MTProto (mtcute). Sign in once
  with `radar telegram login`, keep the session in `RADAR_TELEGRAM_SESSION` (more accounts:
  `RADAR_TELEGRAM_SESSION_<NAME>`), list chats with `radar telegram chats`. Only new
  messages are read; the sender becomes the contact; private chats count as private on
  the hub.

## 0.11.0

- Extension 0.11.0 speaks Russian and English: the browser's language picks one
  (`_locales/`, Russian by default). Context menu items say OpenRadar instead of Radar.
- `/extension` redesigned: numbered install steps, what the extension does, sign-in with
  GitHub up front, your own node as an optional side panel. Long source IDs wrap instead of
  overflowing, and webhook sources are shown only to the operator, not to guests of a
  public hub.
- «Добавить по ссылке» uses the same rounded field as the feed search.

## 0.10.1

- The closed-post check runs on its own and takes up to 20 leads per board each round, so
  a long round no longer delays delivery and one busy board does not crowd out the others.

## 0.10.0

- Closed posts: the node revisits the source page of active leads (Kwork, FL.ru, Habr Career,
  hh.ru by their own closed and archived markers; We Work Remotely, Jobicy, RemoteOK and
  Работа России by 404/410) and closes the lead when the board shows it closed. A closed
  lead leaves the feed; its page stays and says so. `RADAR_CHECK_CLOSED` turns it off.
- Orders leave the feed after 14 days and vacancies after 30 (`RADAR_GIG_TTL_DAYS`,
  `RADAR_JOB_TTL_DAYS`); the market estimate still uses them.
- Response bodies from sources and `/api/preview` are read with a size limit; request bodies
  are limited to 1 MB, 10 MB on ingest and `/v2/events`.
- Kwork signs in once and reuses the token instead of signing in on every poll.
- Polling: 16 sources at once by default, the longest-waiting first, optional
  `config.intervalSec` per source, and a run that outgrows the interval stops starting new
  sources. Delivery, digests and maintenance run on their own loop.
- Rating: confirmations and the 24-hour survival count only for participants with weight
  (≥ 0.2), so a ring of fresh keys earns nothing by confirming itself.
- The outbox no longer overwrites a lead the operator moved along the funnel;
  `/api/delta` filters by time in the database.
- nginx example: `client_max_body_size 10m` and a per-IP request rate.

## 0.9.0

- The extension popup offers a newer version when the hub has one (`GET /api/ext/version`):
  a store install updates in place, an unpacked one gets a link to the download page.
- The `Release` workflow publishes the extension to the Chrome Web Store where the store
  secrets are set. The manifest description fits the store's 132-character limit.

## 0.8.1

- Extension 0.8.1: GitHub sign-in falls back to a regular tab where the browser has no
  `chrome.identity` window; the hub then returns to the extension's own `connected.html`.
- `/extension` shows the current extension version and how to update an unpacked
  install; the docs explain installing, signing in and updating.
- Dependencies: dotenv 18.0.9, imapflow 2.9.1, mailparser 3.12.4; CI and release actions
  on their current major versions.

## 0.8.0

- Releases go to production by pull: `scripts/autodeploy.sh` from cron deploys the newest
  `vX.Y.Z` tag (or a pinned one for rollback) with `deploy-server.sh` from that tag;
  `deploy-server.sh` takes `RADAR_REF`. The SSH deploy workflow is gone, so GitHub holds
  no key to the server. `nginx-radar.conf` became `docs/nginx.example.conf`.
- Dependabot for npm packages and GitHub Actions.
- `/admin` for operators: leads by day for two weeks, sources over the week with errors,
  users, votes, network participants and links to the analytics consoles. Admins sign in
  with GitHub when listed in `RADAR_ADMIN_GITHUB` (numeric ids or logins), or with the token.
- Browser extension 0.8.0: **Войти через GitHub** instead of a server URL, source id and
  token. The hub issues a personal token that can only add leads (stored as SHA-256,
  revoked by **Выйти**) through `/extension/connect` and `/api/ext/*`; leads are signed
  with the GitHub account. Your own node stays available under **Свой узел**.
- Security: the deploy workflow runs only after CI of a push to this repository (a
  fork's pull request from a branch named main could trigger it before), CI and deploy
  tokens are read-only, `deploy-server.sh` takes `RADAR_PUBLIC_URL` from the
  environment, and the docs describe restricting the deploy key to a forced command.
- Test fixtures no longer carry real names, phone numbers or e-mail addresses.
- Optional analytics and search console verification per deployment:
  `RADAR_YANDEX_METRIKA_ID`, `RADAR_GA_ID`, `RADAR_GOOGLE_SITE_VERIFICATION`,
  `RADAR_YANDEX_VERIFICATION` (`/yandex_<code>.html`). The CSP opens only the hosts of
  the counters that are set; without them the site loads nothing third-party.
- README and CONTRIBUTING rewritten.
- All categories: Kwork reads every section, We Work Remotely, Jobicy and RemoteOK
  every job category, Работа России remote work of any profession, and a new hh.ru
  source brings remote project work of any trade (about 500 a day). The score no longer
  penalises non-IT work: the skills dictionary covers design, video, writing,
  translation, ads, marketplaces, accounting, law, teaching and sales.
- Работа России remote source keeps only real remote work: its full-text search also
  matched «удалению» and «не удаленно». Keyword matching normalises Unicode first, so
  «ё» written as «е» + combining diaeresis matches.
- Deploy is skipped without secrets and the uptime check runs only where `UPTIME_URL`
  is set, so forks stay quiet.
- Lead page: copy and share are icon buttons (share uses the system share sheet where
  available), votes without the «Сообщество» label, text formatted into paragraphs,
  lists and links, skill hashtags shown as tags.
- Search: shorter placeholder, popular skills of the week and recent searches in the
  suggestions, «Удалённо» switches the remote filter, partial matches when the whole
  phrase finds nothing.
- «Показать ещё» appends the next page in place.
- Footer: no top rule, «Проект» and «Участвовать» columns, a bottom line with the
  licence and the language switch.
- Public sources page «Откуда заказы»: cards with the board, the part of it that is read,
  today's count and a link to the board; suggest a source or connect a node.
- Market pay estimate: `GET /api/market` returns the median and the 25th-75th
  percentile of pay for similar priced leads over 90 days (title stems and skills,
  wider basis when there are too few), over leads a guest may already see. The browser
  extension (0.7.1) shows it on «Оценить оплату на рынке», compares it with the pay on
  the page and sends only the title, type and skills, on the click.
- Feed: «Показать ещё» paging, a language filter (Russian / English titles), one quiet
  line with today's count and the viewer's delay instead of a banner, the score
  explained on demand, an honest title for delayed viewers; compact intro, one-row
  header and 40 px tap targets on phones.
- Lead page: «Похожие заказы», no duplicated votes row, «Добавлен» only when it differs.
- `/me` profile: tier, delay, linked key rating and how to move up.
- Social preview card (`/og.png`, `og:image`, absolute `og:url`) when `RADAR_PUBLIC_URL` is set.
- `DATA_ENTRY_SCAM` rule: remote data entry for foreign-currency pay.
- The hub's own source is called «Сеть участников» instead of «radar/2 hub».
- English UI strings that were still in Russian.
- Score recalibrated: freshness is no longer part of the stored score (every lead was
  fresh at ingest, so two thirds of the feed scored 65). It now counts USD-normalised
  money on separate ladders for orders and salaries, IT skills, how detailed the post is
  and a direct contact. Median ~58, 80+ for about one lead in twenty. `radar rescore`
  recomputes stored leads and keeps votes.
- Feed filters and sorting: newest, best or highest budget first (the last 7 days),
  budget from, skill, remote only. Same parameters on `/api/leads`, `/feed.rss` and
  `/v2/feed`.
- Ingest kept the budget but dropped the USD-normalised range and payment period;
  they are stored now, and migration 015 fills them for existing leads.
- The score counts dictionary IT skills only: board tags (RemoteOK «senior», «exec»)
  no longer push management and sales vacancies to the top. Budgets show their own
  currency instead of always ₽.
- Leads stored before the currency detector fix as Belarusian roubles («мебель»,
  «белье») are moved back to RUB (migration 017); one of them topped the budget sort.
- Yearly pay from international boards (Jobicy, RemoteOK) is normalised per month: an
  explicit year marker, or a job salary above $25,000 "a month" (migration 016).
- The `JOB_SEEKER` spam rule rejected any vacancy or order mentioning «вакансия» or
  «резюме» (all hh.ru vacancies, «сайт-резюме» orders); it now matches only phrases of
  people looking for work.
- `@font-face`, `@media` and similar code fragments are no longer taken for Telegram
  handles and hidden as contacts; handles are 5-32 characters as in Telegram.
- The logo is a cached `/assets/logo.<hash>.svg` painted through a CSS mask instead of a
  14 KB path inlined three times per page.
- `deploy-server.sh` defaults back to `/opt/radar` and port 8787; the deploy workflow
  passes the server directory from the `DEPLOY_DIR` repository variable.
- Hub for guests: no node-internal statuses or rejected leads outside the admin view, a
  "what is this and how to join" block, score explained, HTML 404, footer cleaned up,
  public sources page without raw errors and misleading counters.
- SEO: lead pages are allowed in robots.txt and listed in the sitemap (what a guest may
  open); www and http redirect to https://openradar.fun (nginx-radar.conf).
- The stylesheet is served from a content-hashed `/assets/app.<hash>.css` with a one-year
  cache instead of being inlined in every page.
- `outbox_events` dropped (migration 014): it was written on every change and never read.
- Presets: HeadHunter through its RSS (works from data-center IPs, unlike the Open API),
  Freelancehunt and Jobicy added.
- `Uptime` workflow checks https://openradar.fun/health every 15 minutes.
- `radar serve` without `RADAR_ADMIN_TOKEN` prints a one-off admin token instead of
  leaving the dashboard without a way to sign in; `/login` no longer redirects in a loop
  when sign-in is not configured.
- The server listens on `127.0.0.1` by default (`RADAR_BIND`); the Docker image sets
  `0.0.0.0`. Before, it listened on all interfaces while printing 127.0.0.1.
- Loading the preset sources polls them right away, so a fresh node shows leads in
  seconds instead of after the first scheduler tick.
- `deploy-server.sh` no longer lets `docker compose exec` swallow the rest of the script
  when piped over SSH.
- Docs: `docs/GETTING_STARTED.md` with user scenarios, README quick start fixed, stale
  screenshots, contributors and publishing notes replaced.

## 0.7.0: radar/2

### Phase 3: rating, moderation, sharing and SDKs

- Rating ledger (`rating_ledger`, migration 013): points per lead for the first observer
  (x1.5 private channel, x1.5 for a 6-hour exclusive, half when confirmed by age only),
  confirmers (+0.2, up to three), matching signals (+0.1) and penalties for hidden leads.
  Recomputed hourly in hub mode and on demand; idempotent, confirmation is sticky.
- Tiers from rating: a bare key is a guest; GitHub link or R >= 1 is member; R >= 10
  active; R >= 50 or moderator core.
- Signals weighted by w = min(1, w0 + R/30), w0 = 0.2 for GitHub accounts older than
  90 days. Web votes are mirrored into signals as `web:<user id>`; raw votes no longer
  hide leads. Order of decisions: moderator, scam contact flag, author status, signals.
- Moderation API: lead decisions, scam contact flags (hide current and future leads),
  key bans, manual recompute. `/v2/me` shows rating and ledger; `/v2/link/github`.
- Node -> hub: `hub` sink for sources with `share` (`radar source share <id>`, source
  form), signed with `RADAR_NODE_KEY` (`radar key`) and sent to `RADAR_HUB_URL`, retried
  by the outbox. Sinks can filter leads with `accepts(lead, source)`.
- SDKs: Python (`sdk/python`, standard library only, BIP-340 checked against the BIP
  vectors, Telethon / Pyrogram helpers) and TypeScript (`HubClient`, `NodeClient`,
  protocol builders exported from the package). CI runs the Python tests.
- Versions: package 0.7.0, extension 0.7.0 (`extension.zip` rebuilt without X-Ray).

### Phase 2: the hub

- `RADAR_MODE=hub`: signed radar/2 events (`src/net/protocol.ts`, kinds 4040 observation,
  4041 signal, 4042 post status, 30440 profile) at `POST /v2/events`, up to 500 per request.
  Observations go through the normal ingest under the built-in `radar2-hub` source; every
  observation is kept with its participant key, channel and first/archived flags.
- Merge rules 1-4 of the protocol: post key, canonical URL, shared contact + J >= 0.6 over
  14 days, J >= 0.85 over 7 days (in-process sketch index). Contacts of later
  observations are merged into the lead.
- HTTP auth after NIP-98 (`Authorization: Nostr <event>`): bound to URL, method and body
  hash, +-60 s, single use. Participants are members; `RADAR_MODERATORS` are core.
- Reading: `/v2/feed` (cursor, JSON or NDJSON), `/v2/stream` (SSE), `/v2/leads/:id`
  with observations and signal counts, `/v2/contacts/:value` (author history), `/v2/me`.
- Migration 012: `participants`, `events`, `observations`, `signals`, `auth_replay`.

### Phase 1: observations on a node

- `radar/2.observation` schema (`src/core/observation.ts`): any parser, including one
  reading private Telegram channels through its own account, sends posts with source
  (platform, channel, visibility, message id), author contacts, budget and skills.
- `POST /api/v2/ingest/:sourceId`: up to 500 observations per request as a JSON array,
  `{observations: [...]}` or NDJSON, with an outcome per item.
- `radar push --source <id> [--url <node> --token <t>]`: NDJSON from stdin into the
  local store or a remote node.
- Lead merging: the same post (platform + channel + message id) is one lead; a cross-post
  that shares a contact and has MinHash similarity >= 0.6 within 14 days is a duplicate.
- Migration 011: `leads.contacts_json`, `source_*` columns and the `lead_contacts` index.
- Lead pages show contacts (as safe links) and the channel; guests on the hub get a
  sign-in link instead of contacts. Stored text limit raised to 20 000 characters.

### Phase 0: cleanup and hardening

- Removed the commercial layer and the radar/1 mesh: B2B firehose, X-Ray, AI arbiter
  and slashing, canary traps, HRW sharding, per-week child keys, Nostr relay pool and
  subscriber, access-tier engine, reputation module, `radar node`.
  Migration 010 drops `mesh_nodes`, `lead_attestations`, `arbiter_queue` and the mesh
  columns of `leads`; lead visibility is one `state` column.
- Access model: the viewer tier (admin, member, guest; hub tiers follow) sets the feed
  delay (`RADAR_MODE=hub`, `RADAR_TIER_DELAYS`); a self-hosted node has no delay.
  Guests never see contacts (text, author, metadata) on pages, API, RSS, catalog or MCP.
  `/leads/:id` honours the delay and hidden states.
- Contacts are kept in the text (no scrubbing) and extracted into structured, normalised
  values (`src/core/contacts.ts`).
- Security: JSON-LD on lead pages is escaped (stored XSS); author, city and category are
  cleaned to plain text; catalog and RSS links are http(s) only; IMAP passwords come only
  from `RADAR_IMAP_*` variables over TLS; links and OAuth redirects use `RADAR_PUBLIC_URL`
  instead of the Host header; CSV export neutralises formulas; ILIKE wildcards in search
  are literal; the published example admin token is refused at startup.
- docker-compose requires real secrets; `backup.sh` no longer corrupts dumps (`-t`
  removed) and verifies them with `pg_restore --list`; nginx streams `/v2/stream`.
- MCP rewritten over the feed (same delay and contact rules), notifications are not
  answered, `verify_lead_url` removed.
- Tests are hermetic (DNS stubbed in `test/setup.ts`, local proxy target).
- Not yet fixed: SSRF filter hardening, to be replaced by a maintained library.

## 0.6.0

- Real BIP-340 Schnorr via @noble/curves (hand-rolled ECDSA-as-Schnorr removed);
  radar/1 events are verifiable by standard Nostr relays.
- Extension signing requires a NIP-07 signer (pseudo-signature fallback removed).
- `/mcp` authorization (admin token or mesh node key); arbiter never kills leads
  on network errors; GitHub users map to the realtime tier; mesh metadata is
  persisted in insertLead; `RADAR_MESH_ENABLED` wires the full mesh runtime.

## 0.5.0

- Mesh layer: radar/1 Nostr protocol events, MinHash sketches, Web-of-Trust with
  GitHub NIP-39 verification, relay pool and `radar node` CLI, relay subscriber
  with Tit-for-Tat 12h lag, canary traps, AI arbiter with slashing, HRW
  sharding, MCP server, B2B firehose (SSE), X-Ray salary analytics, extension
  crypto module. (Note: the BIP-340 implementation shipped here was ECDSA-based
  and fixed in 0.6.0.)

## 0.6.1

- `RADAR_PROXY_URL` (or per-source `config.proxyUrl`): outbound HTTP/SOCKS proxy
  via undici ProxyAgent with manual redirect revalidation — unblocks Telegram
  t.me preview sources on hosts where Telegram is network-blocked.

## 0.4.3

- Kwork adapter: closed-API mode. When `RADAR_KWORK_LOGIN` / `RADAR_KWORK_PASSWORD`
  are set, it signs in through the Kwork mobile API (signIn -> token -> POST /projects,
  the same protocol as pykwork/kwork-api) and reads stable JSON instead of page markup.
  Falls back to the anonymous page-state parser (and to the API on the next poll if
  a single API run fails).

## 0.4.2

- Growth layer: search-driven SEO landing pages (`/catalog/:slug`, 10 pages like
  "Заказы на разработку"), `robots.txt` and `sitemap.xml`; every landing doubles
  as an RSS subscription with feed auto-discovery.
- Telegram digest: top fresh leads sent to `RADAR_DIGEST_CHAT_ID` every
  `RADAR_DIGEST_INTERVAL_HOURS` (default 6) via the existing bot token.
- Stored lead text is capped at 3000 chars (new leads + migration 007 backfill),
  and `sanitizePrivacy` is applied centrally in `prepareRawLead` so phone/email
  from any source or submission never reach the public base (152-ФЗ).
- Lead type heuristics: URLs/titles like Habr Career vacancies are typed `job`;
  migration 007 backfills historical rows, so the "Вакансии" tab is no longer
  limited to RemoteOK.

## 0.4.1

- CI runs the suite twice: against the in-memory store and against a real PostgreSQL 17 + pgvector service (`RADAR_TEST_STORE=postgres`, per-test schema reset via `test/postgres-setup.ts`).
- Fixed in PostgresStore by that new coverage: `insertLead` did not store the lead `type` (the job/gig filter silently returned only gigs in production), and `getSourceHealth` returned `successRate` as a fraction while the UI and the memory store use percent.
- Salary extraction from free text is now anchored to a currency unit or a marker word ("оклад", "вилка"): "3 - 5 лет опыта" no longer becomes a salary range (`extractAnchoredSalary`).
- Added migration `006_search_trgm.sql`: pg_trgm GIN indexes on `title` and `text` so the ILIKE search fallback stops doing sequential scans.
- Rate limiting on sensitive endpoints (login, votes, submit, preview, ingest), a `Content-Security-Policy` header, and hourly purging of expired sessions alongside the other maintenance cleanups.

## 0.4.0

- GitHub OAuth login (`/auth/github`): voting and lead submission via `/submit` now require a registered user; anonymous visitors can browse.
- Votes are stored per user in `lead_votes` (one vote per signal, weight 1.0); client-supplied `weight`/`reputation` was removed from the vote API until the reputation engine ships.
- The lead funnel (statuses and `+10/-20` feedback) is admin-only again.
- Security fixes: `/api/preview` fetches through the SSRF-guarded client with DNS checks on every redirect hop; the RSS feed escapes `]]>` inside CDATA; a duplicate `external_id` no longer aborts the whole poll run.
- Added migration `005_github_auth.sql` (`sessions.user_id`).

## 0.3.0

- Product UI: separate Leads and Sources pages, a lead detail page, search and status filters.
- Source editing: title, filters and connection settings can be changed without recreating the source.
- Rejected leads are sorted below actionable ones.
- Cleaner first-run and empty states; monochrome layout with a consistent top navigation.
- Lead rows link to an internal detail view with full text, score and delivery status.
- Updated screenshots and README.

## 0.2.3

- The dashboard, source page, login and extension popup are fully monochrome.
- Status is conveyed by filled, ring and muted dots instead of colour.
- Updated screenshots.

## 0.2.2

- The admin session cookie is marked `Secure` when the request arrives over HTTPS.
- Test deployment behind nginx with `X-Forwarded-Proto`.

## 0.2.1

- Sources can be added, enabled, disabled and deleted from the dashboard.
- New source form covers RSS, Telegram, Kwork, IMAP and webhook; webhook tokens are shown once.
- Updated CI actions to checkout v7, setup-node v7 and pnpm/action-setup v6.
- Added tests for the dashboard source flow.

## 0.2.0

- Added an IMAP source for job-alert emails; credentials stay in an environment variable.
- Added per-source health: 24-hour counters, success rate, last run and a `/sources/:id` page.
- Added a Manifest V3 browser extension that sends a page or selection to a webhook source.
- Redesigned the dashboard and source page: fewer blocks, one accent, no cards or shadows.
- Added `--token` for webhook sources and automatic token generation.
- Added the `defineSource` / `defineSink` SDK helpers and `docs/PLUGINS.md`.
- Added CI, `SECURITY.md`, `PUBLISHING.md` and the extension guide.

## 0.1.0

- Initial MVP: RSS, Telegram public, Kwork and webhook sources.
- SQLite store, deduplication, spam rules, scoring.
- Console, Telegram and webhook sinks.
- CLI, HTTP API, server-rendered dashboard.
- 28 tests and a Dockerfile.
