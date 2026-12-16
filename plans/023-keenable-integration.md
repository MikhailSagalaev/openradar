# Plan 023 — Opt-in Keenable Integration (Live X-Ray, Live Monitors, Enrich Fallback, Career Discovery)

Status: DONE

## Context

Keenable (`api.keenable.ai`) provides an independent web-search index, batched Markdown page fetch (up to 20 URLs/call), and Live Monitors (`/v2/monitors`) with Standard Webhooks (`whsec_` + HMAC-SHA256) deliveries. With `KEENABLE_API_KEY`, the free tier includes 100,000 requests/month (100k credits × \$0.004).

All capabilities below are **strictly opt-in** (disabled when `KEENABLE_API_KEY` / `KEENABLE_WEBHOOK_SECRET` are unset) and guarded by an in-process daily credit budget and `402`/`429` circuit breaking so an unattended server never burns credits unexpectedly or breaks direct feeds.

## Scope & Architecture

### 1. Core HTTP Client & Config (`src/net/keenable.ts`, `src/config.ts`, `src/core/types.ts`, `src/runtime.ts`)
- Env vars:
  - `KEENABLE_API_KEY` (optional): enables `/v1/search`, `/v1/fetch`, `/v2/monitors`.
  - `KEENABLE_BASE_URL` (default `https://api.keenable.ai`).
  - `KEENABLE_DAILY_CREDITS` (default `2000`, `0` disables outbound calls): daily UTC credit ceiling (1 search = 1 credit; 1 fetched URL = 1 credit).
  - `KEENABLE_WEBHOOK_SECRET` (optional `whsec_...`): default signing secret for Live Monitors webhook deliveries (can be overridden per source via `source.config.webhookSecret`).
- Zero-dependency client over injected `fetchImpl` (zero live network calls in tests):
  - `search(query, options)` → `POST /v1/search`
  - `fetchPages(urls, options)` → `POST /v1/fetch` (chunks into ≤20 URLs per call, respects daily budget, skips `max_age_hours: 0` unless explicitly requested)
  - `createMonitor` / `listMonitors` → `/v2/monitors`
  - Circuit breaker: on `402` (`insufficient_credits`), parks client for the current UTC day (or until `reset()`); on `429`, honours `Retry-After` cooldown; `public_domain_requires_api_key` is never retried.
  - Standard Webhooks verifier: `verifyKeenableWebhookSignature(rawBody, headers, secret, nowMs?)` implementing `HMAC-SHA256(<webhook-id>.<webhook-timestamp>.<rawBody>)` with constant-time comparison and ±300s replay window.

### 2. Live X-Ray Decision-Maker Lookup (`src/core/xray.ts`, `src/mcp/server.ts`, `src/server/app.ts`)
- Add `runLiveXRay(target, client, options)` on top of `buildXRayResult(target)`:
  - Executes the highest-signal dorks (`linkedin`, `github`, `team` / `habr`) via `client.search`.
  - Deduplicates hits by canonical URL and caches by `(cleanCompany, roleCategory)` in a bounded in-memory TTL cache (default 48h, max 500 entries).
- Expose via:
  - MCP tool `xray_generate_dorks`: add optional `live: boolean` argument (backwards-compatible; returns static dorks when `live` is omitted or Keenable is unconfigured).
  - HTTP `GET /api/xray?company=...&role=...&skills=...&live=1` (rate-limited).

### 3. Live Monitors Webhook Receiver (`src/sources/keenable-monitor.ts`, `src/server/app.ts`)
- `POST /api/webhooks/keenable/:sourceId` (exempt from browser `sameOrigin` CSRF check, authenticated strictly via Standard Webhooks HMAC signature using `source.config.webhookSecret` or `env.KEENABLE_WEBHOOK_SECRET`).
- Rejects missing/invalid signature or expired timestamp with `400`, missing secret config with `503`.
- Deduplicates retried deliveries by `webhook-id` (15-minute bounded set).
- Handles `monitor.delivered` events: maps `data.delivery.results[]` into `RawLead[]` (preserving `id`, `url`, `title`, `snippet`, `published_at`, `importance`, `monitor_id`) and ingests each through `ingestRawLead`. Non-delivery lifecycle events (`monitor.paused`, `monitor.resumed`, etc.) are logged and acknowledged with `200 { ok: true, ignored: type }`.

### 4. Enrichment Fallback (`src/pipeline/enrich.ts`, `src/pipeline/runner.ts`)
- Direct HTTP fetch stays primary (free, structured `JobPosting` JSON-LD).
- When direct fetch fails to extract vacancy text (e.g. JS-only page, 403/429 bot wall, or short empty body — **never** bypassing `robots.txt` `disallowed`, which is still honoured first) and `keenable` client is configured:
  - Collects failed URLs in the batch (up to 20) and fetches cached Markdown via `keenable.fetchPages(urls)` (indexed copy only, no forced live crawl).
  - Strips Markdown boilerplate, saves enriched text if ≥100 chars; respects `target_paywalled` / `403` per-URL errors and marks the lead enriched so it is not retried endlessly.

### 5. Offline Career-Site & ATS Discovery Script (`scripts/discover-careers.mjs`)
- Standalone maintainer tool (never runs on the server hot path).
- Uses `KEENABLE_API_KEY` to search public ATS boards (`jobs.ashbyhq.com`, `boards.greenhouse.io`, `jobs.lever.co`, `*.huntflow.io`) and corporate career sitemaps.
- Diffs against existing entries in `src/sources/ats-companies.ts` and `src/sources/career-sites.ts`, optionally probes live `robots.txt` + ATS endpoint, and prints verified candidates ready for PRs.

## Verification
- Unit tests in `test/keenable.test.ts` covering:
  - Client search/fetch/monitors, daily credit budget, `402` parking, `429` cooldown, batch chunking (>20 URLs).
  - Standard Webhooks signature verification (valid, wrong secret, tampered body, expired timestamp, multi-signature `v1,... v1,...`).
  - Live X-Ray lookup, deduplication, cache hit, graceful fallback when unconfigured.
  - `POST /api/webhooks/keenable/:sourceId` end-to-end with `createApp` (signature rejection, `monitor.delivered` lead ingestion, retry idempotency, lifecycle events).
  - `GET /api/xray` and MCP `xray_generate_dorks` (`live: true` with and without Keenable).
  - `runEnrichment` Keenable Markdown fallback when direct fetch gets 403/empty body, while still respecting `robots.txt` disallow.
- Full `pnpm verify` green (lint, version lock, typecheck, build, vitest, Python SDK tests).
