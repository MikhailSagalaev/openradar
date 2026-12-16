import { classifyIsco08 } from "../core/isco.ts";
import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { escapeHtml, jsonForScript, stripInvisible } from '../core/text.ts';
import { emitLeadDeleted } from '../core/events.ts';
import { renderRssFeed } from './feed.ts';
import type { ParticipantRecord, UserRecord } from '../core/store.ts';
import type { Lead, LeadStatus, LeadType, RawLead, SourceConfig, SourceHealth, SourceKind, SourceRecord, Stats, Viewer, VoteSignal } from '../core/types.ts';
import type { EmployerSummary, ListLeadsOptions } from '../core/store.ts';
import { pollAll, pollSource } from '../pipeline/poll.ts';
import { ingestRawLead, type IngestDeps } from '../pipeline/ingest.ts';
import { pollUserTelegramSources, type UserTelegramDeps } from '../pipeline/user-telegram.ts';
import { renderSVG } from 'uqr';
import { fetchSafeHttp } from '../pipeline/preview.ts';
import type { VisaSponsorNote } from '../research/visa-sponsors.ts';
import { feedMaxAge } from '../pipeline/liveness.ts';
import { indexableCreatedAfter, indexableMinText, isExpired, isIndexable } from '../core/indexable.ts';
import { atsCompaniesFromConfig, EMPLOYER_PLACEHOLDER_KEYS } from '../core/lead-quality.ts';
import type { Runtime } from '../runtime.ts';
import { SOURCE_PRESETS, presetSource } from '../sources/presets.ts';
import { IMAP_PASSWORD_ENV_RE } from '../sources/imap.ts';
import { ATS_PROVIDERS } from '../sources/ats.ts';
import { remoteFromText } from '../core/extract.ts';
import { DEFAULT_SESSION_ENV, TELEGRAM_SESSION_ENV_RE, listAccountFolders, type TelegramFolderSummary } from '../sources/telegram-account.ts';
import { VERSION } from '../version.ts';
import { githubOAuthConfigured, startGitHubOAuth, handleGitHubCallback, secureCookie } from './auth.ts';
import { renderAdminAnalyticsPage, renderAdminPage, renderAdminUsersPage } from './admin.ts';
import { analyticsFromEnv, contentSecurityPolicy } from './analytics.ts';
import { filterOptions, IT_SKILLS, parseFeedFilters, type FeedFilters } from './filters.ts';
import { computeInsights, estimateMarket } from '../core/market.ts';
import { COLLECTOR_MAX_ORDERS, COLLECTOR_PLATFORMS, collectedOrderToRaw, type CollectorPlatform, COLLECTOR_SITES, collectedVacancyToRaw, type CollectorSite } from './collector.ts';
import { configureRateLimit, concurrencyLimit, rateLimit } from './ratelimit.ts';
import { countResearch, countTokenDay, countUsage, pathTemplate, tierOf, usageDim, viaFrom } from './usage.ts';
import { createPopularCounters } from './popular.ts';
import { indexCsv, openradarIndex } from '../research/index.ts';
import { qualityFlagsOf } from '../core/quality.ts';
import { explainLead } from '../core/explain.ts';
import { rubToUsd } from '../core/salary.ts';
import { TelegramAuthService } from './tg-auth.ts';
import { pollBackoffFactor, runSourceHygiene, sourceState, zeroFlowSources, type SourceState } from '../core/source-health.ts';
import { LABEL_VERDICTS, scoreSource } from '../core/source-quality.ts';
import { REVIEW_ISSUES, isReviewVerdict, pickBucket, reviewConsensus, type ReviewIssue } from '../core/reviews.ts';
import { OTHER_ROLE, roleDef, roleLabel, ROLES } from '../research/derive.ts';
import { scoreDecisions } from '../core/decisions.ts';
import { assertSafeUrl } from '../core/ssrf.ts';
import { robotsFor } from '../pipeline/robots-audit.ts';
import { feedQuery, isEmptyFilter, MAX_SUBSCRIPTIONS_PER_USER, newWebhookSecret, savedFiltersFrom, subscriptionName, type SavedFilters, type SubscriptionRecord } from '../core/subscriptions.ts';
import { runTelegramPolling, setupSubscriptionBot, type SubscriptionDeps } from '../pipeline/subscriptions.ts';
import { computeSalaryMedians, SALARY_FLOOR_RUB, SALARY_MEDIAN_MIN_SAMPLE, setSalaryMedians } from '../core/salary-sanity.ts';
import { buildXRayResult, runLiveXRay, XRayLiveCache, type XRayPlatform } from '../core/xray.ts';
import { verifyKeenableWebhookSignature } from '../net/keenable.ts';
import { parseKeenableWebhookEvent, WebhookDedupeCache } from '../sources/keenable-monitor.ts';
import { renderIndexPage } from '../research/index-page.ts';
import { renderIndexPageEn, renderMethodologyPageEn, renderReportPageEn } from '../research/pages-en.ts';
import {
  renderExtensionPage,
  renderLeadPage,
  renderLeadsPage,
  renderNewSourcePage,
  renderNotFound,
  renderExtensionConnectPage,
  type ProfilePageData,
  renderProfilePage,
  setAnalytics,
  setPublicBaseUrl,
  renderSourceCreatedPage,
  renderSourcePage,
  renderSourcesPage,
  renderSourceCatalogPage,
  renderSubmitPage,
  FOUND_TODAY_CAP,
  STYLE,
  type AuthDisplay,
  STYLE_PATH,
  type SourceFormValues,
  layout,
  formatRelative,
} from './ui.ts';
import { getTranslations, resolveLang, translateSkill, translateSourceTitle, type SupportedLang } from './i18n.ts';
import { canSeeContacts, delayMinutes, viewerCanSeeLead, visibleBefore } from '../core/access.ts';
import { isSharedLeadLink } from '../core/share-link.ts';
import { redactLead } from '../core/contacts.ts';
import { eventLoopLag, memoryStats } from '../core/memory.ts';
import { observationToRawLead, parseObservation } from '../core/observation.ts';
import { isNostrAuthHeader, verifyHttpAuth } from '../net/protocol.ts';
import { parseModerators } from '../hub/service.ts';
import { evaluateLeadState, RATING_WINDOW_MS, tierFor, WeightResolver, WEB_SIGNAL_PREFIX } from '../hub/rating.ts';
import { recordWebObservation, webPubkey } from '../hub/web-key.ts';
import { registerV2Routes } from './v2.ts';
import {
  SEO_CATALOG,
  findCatalogEntry,
  isCatalogLeadRelevant,
  renderAboutPage,
  renderApiDocsPage,
  renderNetworkPage,
  renderParticipantPage,
  renderCatalogIndex,
  renderContributePage,
  renderTrustPage,
  renderCatalogPage,
  employerPath,
  renderEmployerPage,
  renderEmployersPage,
  EMPLOYERS_PER_PAGE,
  renderDecisionsPage,
  renderLabelPage,
  renderReviewPage,
  renderSourceQualityPage,
  renderFaqPage,
  renderLlmsTxt,
  renderLlmsFullTxt,
  renderSkillMd,
  renderSkillsIndex,
  renderRobotsTxt,
  assembleSitemaps,
  CATALOG_COUNT_CAP,
  type SitemapBundle,
} from './seo.ts';
import { isValidIndexNowKey } from '../net/indexnow.ts';
import { renderApiCatalog, renderOpenApi } from './openapi.ts';
import { datasetCsvSample, liveDataset, liveReport, monthSnapshot } from '../research/service.ts';
import { renderAcademicPaperLatex, renderEmbedPage, renderMethodologyPage, renderReportPage, renderRolePage } from '../research/pages.ts';
import { extractPreviewFromHtml, validateSubmissionUrl } from './preview.ts';
import { renderLogo, LOGO_SVG, LOGO_ASSET_PATH, FAVICON_SVG } from './logo.ts';
import { renderLeadOgPng } from './og-card.ts';

/** The market estimate looks at the last 90 days of priced leads. */
const MARKET_WINDOW_MS = 90 * 24 * 3600 * 1000;

function tokenFromRequest(c: Context): string | undefined {
  const authorization = c.req.header('authorization');
  if (authorization?.toLowerCase().startsWith('bearer ')) {
    return authorization.slice(7).trim();
  }
  const headerToken = c.req.header('x-radar-token');
  if (headerToken) return headerToken;
  return undefined;
}

function safeEqual(left: string | undefined, right: string): boolean {
  if (!left) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * GitHub accounts with admin rights (RADAR_ADMIN_GITHUB): numeric ids, or logins.
 * Ids are safer: a login can be renamed and later taken by someone else.
 */
function isGitHubAdmin(user: UserRecord | undefined, runtime: Runtime): boolean {
  const list = runtime.env.RADAR_ADMIN_GITHUB;
  if (!user || !list) return false;
  return list
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => (/^\d+$/.test(entry) ? Number(entry) === user.githubId : entry === user.handle.toLowerCase()));
}

/**
 * Per-request memo of the auth lookups: the viewer, the session user and the admin check are
 * each resolved at most once per request, however many handlers and middlewares ask.
 */
declare module 'hono' {
  interface ContextVariableMap {
    radarCurrentUser: Promise<UserRecord | undefined>;
    radarIsAdmin: Promise<boolean>;
    radarViewer: Promise<Viewer>;
  }
}

function isAdmin(c: Context, runtime: Runtime): Promise<boolean> {
  let memo = c.get('radarIsAdmin');
  if (!memo) {
    memo = resolveIsAdmin(c, runtime);
    c.set('radarIsAdmin', memo);
  }
  return memo;
}

async function resolveIsAdmin(c: Context, runtime: Runtime): Promise<boolean> {
  const env = runtime.env;
  if (env.RADAR_ADMIN_GITHUB && isGitHubAdmin(await currentUser(c, runtime), runtime)) return true;
  if (!env.RADAR_ADMIN_TOKEN) return false;

  const headerToken = tokenFromRequest(c);
  if (headerToken && safeEqual(headerToken, env.RADAR_ADMIN_TOKEN)) {
    return true;
  }

  const sessionId = getCookie(c, 'radar_session');
  if (sessionId && runtime.store.validateSession) {
    const valid = await runtime.store.validateSession(sessionId);
    if (valid) return true;
  }

  return false;
}

async function canRead(c: Context, runtime: Runtime): Promise<boolean> {
  if (runtime.env.RADAR_PUBLIC_READ) return true;
  // A logged-in GitHub user always keeps read access, public read or not.
  if (await currentUser(c, runtime)) return true;
  return isAdmin(c, runtime);
}

/** GitHub-authenticated user of this session, if any. */
function currentUser(c: Context, runtime: Runtime): Promise<UserRecord | undefined> {
  let memo = c.get('radarCurrentUser');
  if (!memo) {
    memo = (async () => {
      const sessionId = getCookie(c, 'radar_session');
      if (!sessionId || !runtime.store.getUserBySession) return undefined;
      const user = await runtime.store.getUserBySession(sessionId);
      return user ?? undefined;
    })();
    c.set('radarCurrentUser', memo);
  }
  return memo;
}

/** A lead card that does not exist (or is not visible): the cached renderer signals 404 with it. */
class LeadCardNotFound extends Error {}
/**
 * A lead card that exists but is permanently removed from the public site (hidden or
 * rejected): 410 tells a crawler to drop the URL, while a 404 invites it back.
 */
class LeadCardGone extends Error {}

/**
 * A lead id is a UUID or a short source-derived slug. Anything else ("null", "undefined") is a
 * malformed URL that can never resolve, so the card route answers 410 instead of 404: crawlers
 * drop a 410 permanently, while a 404 invites them back to the same dead URL.
 */
const LEAD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;


async function getAuthDisplay(c: Context, runtime: Runtime): Promise<AuthDisplay | undefined> {
  const user = await currentUser(c, runtime);
  if (user) return { handle: user.handle, isAdmin: isGitHubAdmin(user, runtime) };
  const sessionId = getCookie(c, 'radar_session');
  if (sessionId && (await runtime.store.validateSession?.(sessionId))) return { isAdmin: true };
  return undefined;
}

function loginPage(error?: string, githubEnabled = false, returnTo?: string, lang: SupportedLang = 'ru'): string {
  const isEn = lang === 'en';
  const ghHref = returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//')
    ? `/auth/github?returnTo=${encodeURIComponent(returnTo)}`
    : '/auth/github';
  const githubButton = githubEnabled
    ? `<a class="github-btn" href="${escapeHtml(ghHref)}">${isEn ? 'Sign in with GitHub' : 'Войти через GitHub'}</a>`
    : `<div class="error">${isEn ? 'GitHub sign-in is not configured on this server.' : 'Вход через GitHub не настроен на этом сервере (задайте GITHUB_CLIENT_ID и GITHUB_CLIENT_SECRET).'}</div><a class="github-btn" href="${isEn ? '/en' : '/'}">${isEn ? 'Back to home' : 'На главную'}</a>`;
  const githubStyle = `.github-btn{display:block;width:100%;box-sizing:border-box;padding:11px;border:1px solid var(--line);border-radius:8px;background:var(--ink);color:var(--bg);font:inherit;font-size:13.5px;font-weight:600;text-align:center;text-decoration:none;transition:opacity .15s ease}
.github-btn:hover{opacity:0.9;text-decoration:none}`;
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${isEn ? 'openradar — sign in' : 'openradar — вход'}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
:root{--bg:#ffffff;--surface:#ffffff;--ink:#09090b;--muted:#71717a;--line:#e4e4e7;--btn:#09090b;--btn-text:#ffffff;--error:#ef4444}
@media (prefers-color-scheme: dark){:root{--bg:#09090b;--surface:#121215;--ink:#f4f4f5;--muted:#a1a1aa;--line:#27272a;--btn:#f4f4f5;--btn-text:#09090b;--error:#f87171}}
body{font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;letter-spacing:-0.01em;background:var(--bg);color:var(--ink);display:grid;place-items:center;min-height:100vh;margin:0}
.login-card{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:32px 28px;width:min(360px,90vw);box-shadow:0 4px 20px rgba(0,0,0,0.04);box-sizing:border-box}
.login-logo{margin-bottom:16px;color:var(--ink);display:inline-flex;align-items:center;transition:opacity .15s ease}
.login-logo:hover{opacity:0.8}
p{color:var(--muted);font-size:13px;line-height:1.55;margin:0 0 24px}
.error{color:var(--error);font-size:12.5px;font-weight:500;margin-bottom:16px;background:rgba(239,68,68,0.08);padding:8px 12px;border-radius:6px}
${githubStyle}
</style></head>
<body>
<div class="login-card">
<a href="${isEn ? '/en' : '/'}" class="login-logo" style="text-decoration:none">${renderLogo({ height: 32 })}</a>
<p>${isEn ? 'Voting, saving searches and participating in the network requires signing in with GitHub.' : 'Голосование, сохранённые поиски и участие в сети — после входа через GitHub.'}</p>
${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
${githubButton}
</div></body></html>`;
}

function deps(runtime: Runtime): IngestDeps {
  return {
    store: runtime.store,
    sinks: runtime.sinks,
    classifier: runtime.classifier,
    logger: runtime.logger,
    env: runtime.env,
    fetchImpl: runtime.fetchImpl,
    similar: runtime.similar,
  };
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** When a source last brought anything in: its newest run, when that run was clean and brought posts. */
function lastSuccessAtOf(item: SourceHealth): string | undefined {
  const run = item.lastRun;
  if (!run || run.error || run.inserted <= 0) return undefined;
  return run.finishedAt ?? run.startedAt;
}

/** Admin wording per source state; the same words /sources uses, so the two pages agree. */
const HEALTH_STATE_LABELS: Record<SourceState, { ru: string; en: string; dot: string }> = {
  ok: { ru: 'работает', en: 'working', dot: 'ok' },
  empty: { ru: 'пусто за сутки', en: 'empty in 24h', dot: '' },
  unstable: { ru: 'сбой опроса', en: 'poll failing', dot: 'warn' },
  error: { ru: 'сломан', en: 'broken', dot: 'err' },
  blocked: { ru: 'блокирует нас', en: 'blocking us', dot: 'err' },
  disabled: { ru: 'выключен', en: 'disabled', dot: '' },
  waiting: { ru: 'нет запусков', en: 'no runs yet', dot: '' },
};

/**
 * The operator's health table: what each source did on its last poll, how many polls of the
 * window brought nothing, and where the poller has backed off. Plain HTML with no script — the
 * page is checked against the CSP like every other SSR page.
 */
function renderSourceHealthPage(data: {
  version: string;
  auth?: AuthDisplay;
  lang: SupportedLang;
  hours: number;
  rows: Array<{
    id: string;
    title: string;
    kind: string;
    enabled: boolean;
    state: SourceState;
    lastRunAt?: string;
    lastRunFound?: number;
    lastRunInserted?: number;
    lastRunError?: string;
    runs24h: number;
    errors24h: number;
    inserted24h: number;
    found24h: number;
    failedInRow: number;
    backoff: number;
    lastSuccessAt?: string;
    zeroHours: number;
  }>;
}): string {
  const ru = data.lang !== 'en';
  const t = getTranslations(data.lang);
  const n = (value: number | undefined): string => String(value ?? 0);
  const rows = data.rows
    .map((row) => {
      const state = HEALTH_STATE_LABELS[row.state];
      const verdict = !row.enabled
        ? ru ? 'отключён' : 'disabled'
        : row.state === 'error' || row.state === 'blocked'
          ? ru ? 'ошибки' : 'errors'
          : row.backoff > 1
            ? `backoff ×${row.backoff}`
            : row.zeroHours >= data.hours
              ? ru ? `молчит ${data.hours} ч` : `silent ${data.hours}h`
              : ru ? 'ok' : 'ok';
      const verdictDot = verdict === 'ok' ? 'ok' : row.enabled && (row.state === 'error' || row.state === 'blocked') ? 'err' : row.backoff > 1 || row.zeroHours >= data.hours ? 'warn' : '';
      return `<tr>
    <td><a href="/sources/${escapeHtml(encodeURIComponent(row.id))}">${escapeHtml(translateSourceTitle(row.title, data.lang))}</a><div class="muted small">${escapeHtml(row.kind)}</div></td>
    <td><span class="dot ${state.dot}"></span>${escapeHtml(ru ? state.ru : state.en)}</td>
    <td>${row.enabled ? (ru ? 'да' : 'yes') : (ru ? 'нет' : 'no')}</td>
    <td>${escapeHtml(formatRelative(row.lastRunAt, data.lang))}${row.lastRunAt ? `<div class="muted small">${n(row.lastRunFound)} / ${n(row.lastRunInserted)}</div>` : ''}</td>
    <td class="num">${row.runs24h}</td>
    <td class="num">${row.errors24h}</td>
    <td class="num">${row.inserted24h}</td>
    <td class="num">${row.zeroHours || '—'}</td>
    <td>${verdictDot ? `<span class="dot ${verdictDot}"></span>` : ''}${escapeHtml(verdict)}</td>
  </tr>${row.lastRunError ? `<tr><td colspan="9" class="muted small">${escapeHtml(row.lastRunError.slice(0, 300))}</td></tr>` : ''}`;
    })
    .join('\n');
  const body = `
<nav class="crumbs" aria-label="${ru ? 'Навигация' : 'Navigation'}"><a href="/sources">${escapeHtml(t.navSources)}</a> / ${ru ? 'Здоровье источников' : 'Source health'}</nav>
<div class="page-head"><div>
  <h1>${ru ? 'Здоровье источников' : 'Source health'}</h1>
  <p class="muted small">${ru
    ? `Последний прогон, нулевые прогоны и молчание за ${data.hours} ч. День без сохранённых данных индекс /research пропускает, а не считает нулём — молчащий источник виден здесь, а не только как разрыв в графике.`
    : `Last poll, zero runs and silence over ${data.hours} h. A day without saved data is skipped by the /research index, not counted as zero — a silent source is visible here, not only as a gap in the chart.`}</p>
</div></div>
<section class="profile">
  <table class="profile-table">
    <thead><tr><th>${escapeHtml(ru ? 'Источник' : 'Source')}</th><th>${escapeHtml(ru ? 'Состояние' : 'State')}</th><th>${escapeHtml(ru ? 'Включён' : 'Enabled')}</th><th>${escapeHtml(ru ? 'Последний прогон (найдено / новых)' : 'Last run (found / new)')}</th><th>${escapeHtml(ru ? 'Прогоны 24ч' : 'Runs 24h')}</th><th>${escapeHtml(ru ? 'Ошибки 24ч' : 'Errors 24h')}</th><th>${escapeHtml(ru ? 'Новые 24ч' : 'New 24h')}</th><th>${escapeHtml(ru ? `Нулевых часов` : 'Zero hours')}</th><th>${escapeHtml(ru ? 'Вердикт' : 'Verdict')}</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="9" class="muted">${ru ? 'Источников пока нет.' : 'No sources yet.'}</td></tr>`}</tbody>
  </table>
</section>`;
  return layout({ title: ru ? 'Здоровье источников' : 'Source health', version: data.version, active: 'sources', body, auth: data.auth, lang: data.lang });
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Config keys that may be shown to non-admin readers of /api/sources.
 * Everything else (tokens, passwords, proxy credentials, future connector secrets)
 * is masked: an allowlist stays safe when a connector gains a new sensitive key.
 */
const PUBLIC_CONFIG_KEYS = new Set([
  'url', 'channel', 'chat', 'username', 'board', 'query', 'tag', 'tags',
  'language', 'lang', 'city', 'category', 'feed', 'topic', 'topics', 'workdir',
]);

function redactSource<T extends { config: Record<string, unknown> }>(source: T): T {
  const config: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source.config)) {
    config[key] = PUBLIC_CONFIG_KEYS.has(key) ? value : '***';
  }
  return { ...source, config };
}

/** Proxy settings must be a credential-less http(s) URL; anything else is rejected. */
function invalidProxyUrl(config: Record<string, unknown>): string | null {
  const raw = config.proxyUrl;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') return 'proxyUrl must be a string';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return 'proxyUrl must be a valid URL';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'proxyUrl must use http or https';
  }
  if (parsed.username || parsed.password) {
    return 'proxyUrl must not embed credentials; use an IP-authenticated proxy';
  }
  return null;
}

/**
 * Viewer of every lead-reading endpoint (pages, API, RSS, catalog, MCP).
 * Admin sees everything; a logged-in GitHub user is a member; everyone else
 * is a guest. In hub mode the tier sets the feed delay; guests never see contacts.
 */
function viewerFromRequest(c: Context, runtime: Runtime): Promise<Viewer> {
  let memo = c.get('radarViewer');
  if (!memo) {
    memo = resolveViewer(c, runtime);
    c.set('radarViewer', memo);
  }
  return memo;
}

async function resolveViewer(c: Context, runtime: Runtime): Promise<Viewer> {
  // A GitHub administrator is still a user: the profile keeps their subscriptions and Telegram.
  if (await isAdmin(c, runtime)) return { tier: 'admin', userId: (await currentUser(c, runtime))?.id };
  const moderators = parseModerators(runtime.env.RADAR_MODERATORS);
  const nostr = await nostrAuthOf(c, runtime);
  if (nostr.pubkey && nostr.participant) {
    const tier = tierFor({
      rating: nostr.participant.rating,
      moderator: moderators.has(nostr.pubkey),
      githubLinked: Boolean(nostr.participant.githubUserId),
    });
    return { tier, pubkey: nostr.pubkey };
  }
  const user = await currentUser(c, runtime);
  if (user) return viewerForUser(runtime, user.id);
  return { tier: 'guest' };
}

/** The viewer a signed-in user is, also outside a request (saved-search delivery). */
export async function viewerForUser(runtime: Runtime, userId: number): Promise<Viewer> {
  // A GitHub administrator keeps the admin tier outside requests too: saved-search
  // delivery and agent tokens must see leads without the member delay, like the feed does.
  if (runtime.env.RADAR_ADMIN_GITHUB && isGitHubAdmin((await runtime.store.getUserById(userId)) ?? undefined, runtime)) {
    return { tier: 'admin', userId };
  }
  // A web user linked to a participant key gets that key's tier (never below member).
  const linked = runtime.access.mode === 'hub' ? await runtime.store.getParticipantByGithubUser(userId) : null;
  if (linked && !linked.bannedAt) {
    const moderators = parseModerators(runtime.env.RADAR_MODERATORS);
    const tier = tierFor({ rating: await accountRating(runtime, userId, linked), moderator: moderators.has(linked.pubkey), githubLinked: true });
    return { tier, userId, pubkey: linked.pubkey };
  }
  return { tier: 'member', userId };
}

/** Secret for web participant keys; the admin token when no dedicated one is set. */
export function webKeySecret(runtime: Runtime): string | undefined {
  return runtime.env.RADAR_WEB_KEY_SECRET || runtime.env.RADAR_ADMIN_TOKEN || undefined;
}

/** Rating of an account: its linked key plus its web key, when they differ. */
export async function accountRating(runtime: Runtime, userId: number, linked: ParticipantRecord | null): Promise<number> {
  const secret = webKeySecret(runtime);
  const web = secret ? webPubkey(secret, userId) : undefined;
  let rating = linked?.rating ?? 0;
  if (web && web !== linked?.pubkey) rating += (await runtime.store.getParticipant(web))?.rating ?? 0;
  return rating;
}

interface NostrAuthState {
  pubkey?: string;
  participant?: ParticipantRecord;
  error?: string;
}

const nostrAuthPending = new WeakMap<Request, Promise<NostrAuthState>>();
const nostrAuthDone = new WeakMap<Request, NostrAuthState>();

/** URL the client must have signed: RADAR_PUBLIC_URL (behind a proxy) or the request URL. */
function signedRequestUrl(c: Context, runtime: Runtime): string {
  const base = runtime.env.RADAR_PUBLIC_URL?.replace(/\/+$/, '');
  if (!base) return c.req.url;
  const url = new URL(c.req.url);
  return `${base}${url.pathname}${url.search}`;
}

/**
 * Participant key from `Authorization: Nostr <event>` (hub mode only). Verified once per
 * request: the auth event id is single-use, so a second check would look like a replay.
 */
function nostrAuthOf(c: Context, runtime: Runtime): Promise<NostrAuthState> {
  const header = c.req.header('authorization');
  if (runtime.access.mode !== 'hub' || !isNostrAuthHeader(header)) return Promise.resolve({});
  let pending = nostrAuthPending.get(c.req.raw);
  if (!pending) {
    pending = (async (): Promise<NostrAuthState> => {
      const method = c.req.method.toUpperCase();
      const body = method === 'GET' || method === 'HEAD' ? undefined : await c.req.text();
      const result = verifyHttpAuth(header, { url: signedRequestUrl(c, runtime), method, body });
      if (!result.ok || !result.pubkey || !result.eventId || !result.expiresAt) return { error: result.error ?? 'invalid' };
      const fresh = await runtime.store.rememberAuth(result.eventId, new Date(result.expiresAt * 1000).toISOString());
      if (!fresh) return { error: 'replay' };
      const participant = await runtime.store.touchParticipant(result.pubkey);
      if (participant.bannedAt) return { error: 'banned' };
      return { pubkey: result.pubkey, participant };
    })().then((state) => {
      nostrAuthDone.set(c.req.raw, state);
      return state;
    });
    nostrAuthPending.set(c.req.raw, pending);
  }
  return pending;
}

/** Mirrors a web vote into the weighted signals that decide whether a lead is hidden. */
async function recordWebSignal(runtime: Runtime, leadId: string, userId: number, vote: VoteSignal | null): Promise<void> {
  const signer = `${WEB_SIGNAL_PREFIX}${userId}`;
  if (vote) {
    await runtime.store.upsertSignal({ leadId, pubkey: signer, signal: vote, comment: '', createdAt: new Date().toISOString() });
  } else {
    await runtime.store.deleteSignal(leadId, signer);
  }
  const lead = await runtime.store.getLead(leadId);
  if (lead) {
    await evaluateLeadState(runtime.store, lead, new WeightResolver(runtime.store, parseModerators(runtime.env.RADAR_MODERATORS)), { live: true });
  }
}

/** Guests never see contacts: they are cut out of every lead they receive. */
function projectContacts(lead: Lead, viewer: Viewer): Lead {
  return canSeeContacts(viewer) ? lead : redactLead(lead);
}

/** The public feed for a viewer (active leads only, after the viewer's delay), contacts projected. */
async function feedFor(runtime: Runtime, viewer: Viewer, options: ListLeadsOptions): Promise<Lead[]> {
  const leads = await runtime.store.getLeadsForFeed({ maxAgeDays: feedMaxAge(runtime.env), ...options, createdBefore: visibleBefore(viewer, runtime.access) });
  return leads.map((lead) => projectContacts(lead, viewer));
}

/**
 * Absolute base URL for links in feeds, sitemaps and OAuth. RADAR_PUBLIC_URL wins:
 * the Host header is client-controlled and must not decide where links point.
 * Without it in production the request Host is still used (self-hosted default),
 * but the operator gets one warning — public deployments must configure the URL.
 */
let warnedMissingPublicUrl = false;
function publicBaseUrl(c: Context, runtime: Runtime): string {
  const configured = runtime.env.RADAR_PUBLIC_URL?.replace(/\/+$/, '');
  if (configured) return configured;
  if (runtime.env.NODE_ENV === 'production' && !warnedMissingPublicUrl) {
    warnedMissingPublicUrl = true;
    runtime.logger.warn('RADAR_PUBLIC_URL is unset in production: absolute links fall back to the request Host; set RADAR_PUBLIC_URL for public deployments');
  }
  const host = c.req.header('host') || '127.0.0.1:8787';
  const proto = c.req.header('x-forwarded-proto') === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

/** Leads for a viewer: admins see the whole store, everyone else the active feed after their delay. */
async function leadsFor(runtime: Runtime, viewer: Viewer, options: ListLeadsOptions): Promise<Lead[]> {
  if (viewer.tier === 'admin') return runtime.store.listLeads(options);
  return runtime.store.getLeadsForFeed({ maxAgeDays: feedMaxAge(runtime.env), ...options, createdBefore: visibleBefore(viewer, runtime.access) });
}

/**
 * Lead projection for non-admin API consumers: keeps the public marketplace fields,
 * drops pipeline internals (fingerprints, dedup keys, external ids, delivery state,
 * raw metadata) that only operators and the ingest pipeline need.
 */
const PUBLIC_LEAD_KEYS = [
  'id', 'type', 'title', 'text', 'url', 'canonicalUrl', 'author', 'city', 'score',
  'budget', 'currency', 'paymentPeriod', 'rawSalary', 'normalizedUsdMin', 'normalizedUsdMax',
  'category', 'skills', 'isRemote', 'workplaceType', 'direction', 'publishedAt', 'createdAt',
  'votes_up', 'votes_down', 'votes_scam', 'votes_closed', 'contacts', 'sourceRef',
] as const;

/** The public projection of the visa-sponsor note: only the register's own fields. */
function publicVisaSponsor(lead: Lead): VisaSponsorNote | undefined {
  const note = (lead.metadata as Record<string, unknown> | undefined)?.visaSponsor as VisaSponsorNote | undefined;
  if (!note || typeof note !== 'object' || note.register !== 'uk' || typeof note.name !== 'string') return undefined;
  return note;
}

function toPublicLead(lead: Lead): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const record = lead as unknown as Record<string, unknown>;
  for (const key of PUBLIC_LEAD_KEYS) {
    const value = record[key];
    if (value !== undefined) out[key] = value;
  }
  // Posts stored before 0.30.0 may still carry hidden characters; agents read this JSON.
  if (typeof out.title === 'string') out.title = stripInvisible(out.title);
  if (typeof out.text === 'string') out.text = stripInvisible(out.text);
  // A date the source never gave is the collection moment: say so, never pass it off as the real one.
  if ((lead.metadata as Record<string, unknown> | undefined)?.publishedAtEstimated === true) out.publishedAtEstimated = true;
  if ((lead.type ?? 'gig') === 'gig' && (!lead.city || /^(?:онлайн|удал)/i.test(lead.city)) && lead.workplaceType !== 'hybrid') {
    out.isRemote = true;
    out.workplaceType = 'remote';
  }
  const isco = classifyIsco08(lead);
  if (isco) {
    out.occupationCode = isco.code;
    out.occupationLabel = isco.label;
  }
  const flags = qualityFlagsOf(lead);
  if (flags.length) out.qualityFlags = flags;
  const visa = publicVisaSponsor(lead);
  if (visa) out.visaSponsor = visa;
  // Explainable scoring (plan 021A): named checks, binary gates and a verdict, additive.
  const explanation = explainLead(lead);
  out.checks = explanation.checks;
  out.gates = explanation.gates;
  out.verdict = explanation.verdict;
  return out;
}

function formString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === 'string' ? value.trim() : '';
}

function parseList(value: string): string[] {
  return value
    .split(/[,;\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function sameOrigin(c: Context): boolean {
  const origin = c.req.header('origin') ?? c.req.header('referer');
  if (!origin) return false;
  let host = c.req.header('host');
  if (!host) {
    try {
      host = new URL(c.req.url).host;
    } catch {
      return false;
    }
  }
  if (!host) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const hostHeader = host.toLowerCase();
    if (originHost === hostHeader) return true;
    const isLocalHost =
      hostHeader === 'localhost' ||
      hostHeader.startsWith('localhost:') ||
      hostHeader === '127.0.0.1' ||
      hostHeader.startsWith('127.0.0.1:');
    if (isLocalHost) {
      return (
        originHost.startsWith('127.0.0.1:') ||
        originHost.startsWith('localhost:') ||
        originHost === '127.0.0.1' ||
        originHost === 'localhost'
      );
    }
    return false;
  } catch {
    return false;
  }
}

function formValues(body: Record<string, unknown>): SourceFormValues {
  return {
    kind: formString(body, 'kind') || 'rss',
    title: formString(body, 'title'),
    url: formString(body, 'url'),
    channel: formString(body, 'channel'),
    categoryId: formString(body, 'categoryId'),
    city: formString(body, 'city'),
    includeKeywords: formString(body, 'includeKeywords'),
    excludeKeywords: formString(body, 'excludeKeywords'),
    minBudget: formString(body, 'minBudget'),
    limit: formString(body, 'limit'),
    host: formString(body, 'host'),
    port: formString(body, 'port'),
    user: formString(body, 'user'),
    passwordEnv: formString(body, 'passwordEnv'),
    mailbox: formString(body, 'mailbox'),
    sinceDays: formString(body, 'sinceDays'),
    subjectIncludes: formString(body, 'subjectIncludes'),
    chats: formString(body, 'chats'),
    folder: formString(body, 'folder'),
    sessionEnv: formString(body, 'sessionEnv'),
    query: formString(body, 'query'),
    area: formString(body, 'area'),
    remotiveCategory: formString(body, 'remotiveCategory'),
    provider: formString(body, 'provider'),
    companies: formString(body, 'companies'),
    pattern: formString(body, 'pattern'),
    titles: formString(body, 'titles'),
    countries: formString(body, 'countries'),
    lastDays: formString(body, 'lastDays'),
    maxResults: formString(body, 'maxResults'),
    intervalSec: formString(body, 'intervalSec'),
    perPoll: formString(body, 'perPoll'),
    maxAgeDays: formString(body, 'maxAgeDays'),
    share: formString(body, 'share') === 'on',
  };
}

function formValuesFromSource(source: SourceRecord): SourceFormValues {
  const config = source.config;
  const text = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.join(', ');
    return '';
  };
  return {
    kind: source.kind,
    title: source.title,
    url: text(config.url),
    channel: text(config.channel),
    categoryId: text(config.categoryId),
    city: text(config.city),
    includeKeywords: text(config.includeKeywords),
    excludeKeywords: text(config.excludeKeywords),
    minBudget: text(config.minBudget),
    limit: text(config.limit),
    host: text(config.host),
    port: text(config.port),
    user: text(config.user),
    passwordEnv: text(config.passwordEnv),
    mailbox: text(config.mailbox),
    sinceDays: text(config.sinceDays),
    subjectIncludes: text(config.subjectIncludes),
    chats: text(config.chats),
    folder: text(config.folder),
    sessionEnv: text(config.sessionEnv),
    query: text(config.query ?? config.text ?? config.tag),
    area: text(config.area),
    remotiveCategory: source.kind === 'remotive' ? text(config.category) : '',
    provider: text(config.provider),
    companies: text(config.companies),
    pattern: text(config.pattern),
    titles: text(config.titles),
    countries: text(config.countries),
    lastDays: text(config.lastDays),
    maxResults: text(config.maxResults),
    intervalSec: text(config.intervalSec),
    perPoll: text(config.perPoll),
    maxAgeDays: text(config.maxAgeDays),
    share: config.share === true,
  };
}

/** Config keys the source form sets; everything else is kept as it was. */
const FORM_CONFIG_KEYS = new Set([
  'share', 'city', 'includeKeywords', 'excludeKeywords', 'minBudget', 'limit', 'url', 'channel', 'chats', 'folder',
  'sessionEnv', 'categoryId', 'token', 'host', 'user', 'passwordEnv', 'port', 'mailbox', 'sinceDays', 'subjectIncludes',
  'query', 'text', 'tag', 'area', 'category', 'provider', 'companies', 'pattern', 'titles', 'countries', 'lastDays', 'maxResults',
]);

function buildSourceConfig(
  kind: SourceKind,
  body: Record<string, unknown>,
  existing?: SourceRecord,
): { config: SourceConfig; error?: string } {
  // Settings the form does not show (proxy, perPoll, maxAgeDays...) survive an edit.
  const config: SourceConfig = {};
  for (const [key, value] of Object.entries(existing?.config ?? {})) {
    if (!FORM_CONFIG_KEYS.has(key)) config[key] = value;
  }
  if (formString(body, 'share') === 'on') config.share = true;
  const city = formString(body, 'city');
  if (city) config.city = city;

  const include = parseList(formString(body, 'includeKeywords'));
  if (include.length) config.includeKeywords = include;
  const exclude = parseList(formString(body, 'excludeKeywords'));
  if (exclude.length) config.excludeKeywords = exclude;

  const minBudget = asNumber(formString(body, 'minBudget'));
  if (minBudget !== undefined) {
    if (minBudget < 0 || isNaN(minBudget)) return { config, error: 'Минимальный бюджет должен быть положительным числом.' };
    config.minBudget = minBudget;
  }
  const limit = asNumber(formString(body, 'limit'));
  if (limit !== undefined) {
    if (limit <= 0 || isNaN(limit) || limit > 500) return { config, error: 'Лимит должен быть от 1 до 500.' };
    config.limit = limit;
  }

  // Poll pacing: seconds between polls, items per poll, post lifetime in days.
  const intervalSec = asNumber(formString(body, 'intervalSec'));
  if (intervalSec !== undefined) {
    if (intervalSec < 60) return { config, error: 'Интервал опроса — не меньше 60 секунд.' };
    config.intervalSec = Math.min(Math.round(intervalSec), 86_400);
  }
  const perPoll = asNumber(formString(body, 'perPoll'));
  if (perPoll !== undefined) {
    if (perPoll < 1) return { config, error: 'Элементов за опрос — не меньше одного.' };
    config.perPoll = Math.min(Math.round(perPoll), 50);
  }
  const maxAgeDays = asNumber(formString(body, 'maxAgeDays'));
  if (maxAgeDays !== undefined) {
    if (maxAgeDays < 0) return { config, error: 'Жизнь поста — ноль или больше дней.' };
    config.maxAgeDays = Math.min(Math.round(maxAgeDays), 365);
  }

  if (kind === 'rss') {
    const url = formString(body, 'url');
    if (!url) return { config, error: 'Для RSS нужен URL фида.' };
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { config, error: 'Разрешены только http:// и https:// ссылки.' };
      }
      if (['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(parsed.hostname)) {
        return { config, error: 'Локальные адреса запрещены.' };
      }
    } catch {
      return { config, error: 'Некорректный URL фида.' };
    }
    config.url = url;
  }

  if (kind === 'telegram') {
    const channel = formString(body, 'channel').replace(/^@/, '');
    if (!channel || !/^[a-zA-Z0-9_]{4,32}$/.test(channel)) {
      return { config, error: 'Укажите корректный публичный канал Telegram (4-32 символов a-z, 0-9, _).' };
    }
    config.channel = channel;
  }

  if (kind === 'telegram-account') {
    const chats = parseList(formString(body, 'chats'));
    const folder = formString(body, 'folder').trim();
    if (folder.length > 64) return { config, error: 'Название папки — не длиннее 64 символов.' };
    if (!chats.length && !folder) return { config, error: 'Укажите папку Telegram или хотя бы один канал или чат.' };
    if (chats.length > 50) return { config, error: 'Не больше 50 чатов в одном источнике.' };
    const bad = chats.find((chat) => !/^(?:@?[a-zA-Z0-9_]{4,32}|https?:\/\/t\.me\/[a-zA-Z0-9_]{4,32}|-?\d{5,20})$/.test(chat));
    if (bad) return { config, error: `Не похоже на канал или чат Telegram: ${bad}` };
    const sessionEnv = formString(body, 'sessionEnv') || DEFAULT_SESSION_ENV;
    if (!TELEGRAM_SESSION_ENV_RE.test(sessionEnv)) {
      return { config, error: 'Переменная с сессией: RADAR_TELEGRAM_SESSION или RADAR_TELEGRAM_SESSION_ИМЯ.' };
    }
    config.chats = chats;
    if (folder) config.folder = folder;
    config.sessionEnv = sessionEnv;
  }

  if (kind === 'kwork') {
    const categoryId = formString(body, 'categoryId');
    if (categoryId && !/^\d{1,8}$/.test(categoryId)) {
      return { config, error: 'ID категории Kwork должен быть числовым.' };
    }
    if (categoryId) config.categoryId = categoryId;
  }

  if (kind === 'webhook') {
    const existingToken =
      typeof existing?.config.token === 'string' ? existing.config.token : undefined;
    config.token = existingToken ?? randomBytes(16).toString('hex');
  }

  if (kind === 'adzuna') {
    const country = formString(body, 'country').trim().toLowerCase();
    if (country && !/^[a-z]{2}$/.test(country)) return { config, error: 'Код страны Adzuna — две буквы, например us или gb.' };
    if (country) config.country = country;
    const what = formString(body, 'query').trim();
    if (what.length > 200) return { config, error: 'Поисковый запрос — не длиннее 200 символов.' };
    if (what) config.what = what;
  }

  if (kind === 'alexandria') {
    const titles = parseList(formString(body, 'titles'));
    if (titles.length) config.titles = titles;
    const countries = parseList(formString(body, 'countries')).map((c) => c.toUpperCase());
    if (countries.some((c) => !/^[A-Z]{2}$/.test(c))) return { config, error: 'Коды стран Alexandria — две буквы, например US или DE.' };
    if (countries.length) config.countries = countries;
    const lastDays = asNumber(formString(body, 'lastDays'));
    if (lastDays !== undefined) {
      if (isNaN(lastDays) || lastDays < 1) return { config, error: 'Свежесть Alexandria — от 1 до 90 дней.' };
      config.lastDays = Math.min(Math.round(lastDays), 90);
    }
    const maxResults = asNumber(formString(body, 'maxResults'));
    if (maxResults !== undefined) {
      if (isNaN(maxResults) || maxResults < 1) return { config, error: 'Записей за опрос Alexandria — от 1 до 100 (кредиты).' };
      config.maxResults = Math.min(Math.round(maxResults), 100);
    }
  }

  if (kind === 'hh' || kind === 'trudvsem' || kind === 'remoteok') {
    const query = formString(body, 'query').trim();
    if (query.length > 200) return { config, error: 'Поисковый запрос — не длиннее 200 символов.' };
    if (query) config.query = query;
  }

  if (kind === 'hh') {
    const area = formString(body, 'area').trim();
    if (area && !/^\d{1,6}$/.test(area)) return { config, error: 'Регион hh.ru — числовой ID, например 113.' };
    if (area) config.area = area;
  }

  if (kind === 'remotive') {
    const category = formString(body, 'remotiveCategory').trim();
    if (category && !/^[a-z0-9-]{2,40}$/.test(category)) return { config, error: 'Категория Remotive — латиница и дефисы, например software-dev.' };
    if (category) config.category = category;
  }

  if (kind === 'ats') {
    const provider = formString(body, 'provider');
    if (!(ATS_PROVIDERS as string[]).includes(provider)) return { config, error: 'Выберите систему найма: Greenhouse, Lever, Ashby, Workable, Recruitee или SmartRecruiters.' };
    const companies = parseList(formString(body, 'companies'));
    if (!companies.length) return { config, error: 'Укажите хотя бы одну компанию.' };
    if (companies.length > 300) return { config, error: 'Не больше 300 компаний в одном источнике.' };
    const bad = companies.find((company) => !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}(=.{1,80})?$/.test(company));
    if (bad) return { config, error: `Не похоже на компанию доски: ${bad}` };
    config.provider = provider;
    config.companies = companies;
  }

  if (kind === 'sitemap') {
    const url = formString(body, 'url');
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { config, error: 'Разрешены только http:// и https:// ссылки.' };
    } catch {
      return { config, error: 'Укажите адрес карты сайта.' };
    }
    const pattern = formString(body, 'pattern');
    if (!pattern) return { config, error: 'Укажите шаблон адресов вакансий.' };
    try {
      new RegExp(pattern);
    } catch {
      return { config, error: 'Шаблон страниц — некорректное регулярное выражение.' };
    }
    config.url = url;
    config.pattern = pattern;
  }

  if (kind === 'imap') {
    const host = formString(body, 'host');
    const user = formString(body, 'user');
    const passwordEnv = formString(body, 'passwordEnv');
    if (!host || !user || !passwordEnv) {
      return {
        config,
        error: 'Для IMAP нужны хост, пользователь и имя переменной с паролем.',
      };
    }
    if (!IMAP_PASSWORD_ENV_RE.test(passwordEnv)) {
      return { config, error: 'Имя переменной с паролем должно начинаться с RADAR_IMAP_ (например, RADAR_IMAP_PASSWORD).' };
    }
    config.host = host;
    config.user = user;
    config.passwordEnv = passwordEnv;
    const port = asNumber(formString(body, 'port'));
    if (port !== undefined) config.port = port;
    const mailbox = formString(body, 'mailbox');
    if (mailbox) config.mailbox = mailbox;
    const sinceDays = asNumber(formString(body, 'sinceDays'));
    if (sinceDays !== undefined) config.sinceDays = sinceDays;
    const subjectIncludes = parseList(formString(body, 'subjectIncludes'));
    if (subjectIncludes.length) config.subjectIncludes = subjectIncludes;
  }

  return { config };
}

function toRawLead(body: Record<string, unknown>, sourceId: string): RawLead | null {
  const text = asString(body.text);
  const title = asString(body.title);
  if (!text && !title) return null;
  const skills = Array.isArray(body.skills)
    ? body.skills.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : undefined;
  const metadata =
    typeof body.metadata === 'object' && body.metadata !== null
      ? (body.metadata as Record<string, unknown>)
      : undefined;

  let url = asString(body.url);
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        url = undefined;
      }
    } catch {
      url = undefined;
    }
  }

  const rawType = asString(body.type);
  const type: LeadType | undefined = rawType === 'job' || rawType === 'gig' ? rawType : undefined;

  return {
    sourceId,
    type,
    externalId: asString(body.externalId),
    url,
    title: title ?? text ?? '',
    text: text ?? title ?? '',
    author: asString(body.author),
    city: asString(body.city),
    budget: asNumber(body.budget),
    currency: asString(body.currency) ?? 'RUB',
    category: asString(body.category),
    skills,
    isRemote: typeof body.isRemote === 'boolean' ? body.isRemote : true,
    metadata,
    publishedAt: asString(body.publishedAt),
    raw: body,
  };
}

/**
 * What the reader of members' Telegram sources needs, or nothing when the feature is off or
 * not configured (no session secret, no Telegram app keys).
 */
export function userTelegramDeps(runtime: Runtime): UserTelegramDeps | undefined {
  const masterSecret = runtime.env.RADAR_WEB_KEY_SECRET;
  if (!runtime.env.RADAR_USER_TELEGRAM || !masterSecret || masterSecret.length < 16) return undefined;
  if (!process.env.RADAR_TELEGRAM_API_ID || !process.env.RADAR_TELEGRAM_API_HASH) return undefined;
  return {
    store: runtime.store,
    ingest: deps(runtime),
    logger: runtime.logger.child('user-telegram'),
    masterSecret,
    credit: async (userId, outcome) => {
      const secret = webKeySecret(runtime);
      if (runtime.access.mode !== 'hub' || !secret || !outcome.lead) return;
      await recordWebObservation(runtime.store, secret, userId, outcome.lead, outcome.status !== 'duplicate');
    },
  };
}

/** What saved-search delivery needs from the server: the feed's visibility and projection. */
export function subscriptionDeps(runtime: Runtime): SubscriptionDeps {
  return {
    store: runtime.store,
    env: runtime.env,
    logger: runtime.logger.child('subscriptions'),
    fetchImpl: runtime.fetchImpl,
    async leadsForUser(userId, filters, createdAfter, limit) {
      const viewer = await viewerForUser(runtime, userId);
      const now = new Date();
      const feed: FeedFilters = { sort: 'new', remote: Boolean(filters.remote), it: filters.it, budgetRub: filters.budgetRub, skill: filters.skill, language: filters.language };
      const leads = await leadsFor(runtime, viewer, { ...filterOptions(feed, now), query: filters.q, type: filters.type, createdAfter, sort: 'new', limit });
      return { leads, until: visibleBefore(viewer, runtime.access, now) ?? now.toISOString() };
    },
    projectLead(lead, _userId) {
      // A subscriber is signed in, so contacts are visible as in the feed for members.
      return toPublicLead(projectContacts(lead, { tier: 'member' }));
    },
  };
}

/** One way to follow a filter, from the feed's button and from an agent's save_search. */
async function createSubscriptionFor(
  runtime: Runtime,
  userId: number,
  filters: SavedFilters,
): Promise<{ status: 'created' | 'exists' | 'limit' | 'empty'; subscription?: SubscriptionRecord }> {
  if (isEmptyFilter(filters)) return { status: 'empty' };
  const existing = (await runtime.store.listSubscriptions?.(userId)) ?? [];
  const same = existing.find((s) => feedQuery(s.filters) === feedQuery(filters));
  if (same) return { status: 'exists', subscription: same };
  if (existing.length >= MAX_SUBSCRIPTIONS_PER_USER) return { status: 'limit' };
  const now = new Date().toISOString();
  const subscription: SubscriptionRecord = {
    id: randomUUID(),
    userId,
    name: subscriptionName(filters),
    filters,
    channel: 'telegram',
    paused: false,
    // Only leads that appear from now on: a new subscription does not resend the feed.
    cursorAt: now,
    failures: 0,
    createdAt: now,
  };
  await runtime.store.createSubscription?.(subscription);
  return { status: 'created', subscription };
}

/** Username of the hub's subscription bot, for t.me links; set when the bot is set up. */
let subscriptionBotUsername: string | undefined;

/** One-hour code the bot accepts in «/start <code>» to link a private chat to the account. */
async function issueTelegramLinkCode(runtime: Runtime, userId: number): Promise<string | undefined> {
  if (!subscriptionBotUsername || !runtime.store.setTelegramLinkCode) return undefined;
  const code = randomBytes(18).toString('base64url');
  await runtime.store.setTelegramLinkCode(userId, code, new Date(Date.now() + 60 * 60_000).toISOString());
  return code;
}

/**
 * Starts the subscription bot (RADAR_SUBSCRIPTION_BOT): learns its name, then long-polls its
 * messages until `signal` aborts. Telegram over a proxy can be slow to answer, so a failed start
 * is retried every minute. Call once at start; it runs in the background.
 */
export async function startSubscriptionBot(runtime: Runtime, signal: AbortSignal = new AbortController().signal): Promise<void> {
  const deps = subscriptionDeps(runtime);
  while (!signal.aborted && runtime.env.RADAR_SUBSCRIPTION_BOT && runtime.env.TELEGRAM_BOT_TOKEN) {
    try {
      subscriptionBotUsername = await setupSubscriptionBot(deps);
      if (subscriptionBotUsername) {
        runtime.logger.info('subscription bot ready', { bot: subscriptionBotUsername });
        await runTelegramPolling(deps, signal);
        return;
      }
    } catch (error) {
      runtime.logger.warn('subscription bot setup failed', { error: error instanceof Error ? error.message : String(error) });
    }
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  }
}

export function createApp(runtime: Runtime): Hono {
  const app = new Hono();
  const xrayCache = new XRayLiveCache();
  const keenableWebhookDedupe = new WebhookDedupeCache();
  setPublicBaseUrl(runtime.env.RADAR_PUBLIC_URL);
  configureRateLimit({ trustProxy: runtime.env.RADAR_TRUSTED_PROXY === true });

  if (runtime.env.RADAR_ADMIN_GITHUB) {
    const nonNumeric = runtime.env.RADAR_ADMIN_GITHUB
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !/^\d+$/.test(s));
    if (nonNumeric.length > 0) {
      runtime.logger.warn('RADAR_ADMIN_GITHUB uses GitHub logins instead of immutable numeric IDs: consider switching to numeric IDs to prevent account-rename spoofing', {
        logins: nonNumeric,
      });
    }
  }

  // Security Headers: Clickjacking, MIME-sniffing, XSS, CSRF
  const analytics = analyticsFromEnv(runtime.env);
  setAnalytics(analytics);
  const csp = contentSecurityPolicy(analytics);
  const embedCsp = csp.replace(/frame-ancestors [^;]*/, 'frame-ancestors *');
  // Request bodies are read into memory, so every route has a ceiling: 10 MB where nodes
  // send batches, 1 MB for forms and JSON everywhere else.
  const largeBodyLimit = bodyLimit({ maxSize: MAX_BATCH_BODY_BYTES, onError: (c) => c.json({ error: 'payload_too_large' }, 413) });
  const smallBodyLimit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'payload_too_large' }, 413) });
  app.use('*', async (c, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method.toUpperCase())) return next();
    const path = c.req.path;
    const batch = path.startsWith('/api/ingest/') || path.startsWith('/api/v2/ingest/') || path === '/v2/events';
    return (batch ? largeBodyLimit : smallBodyLimit)(c, next);
  });

  // Gzip/deflate for compressible responses: HTML pages, JSON APIs and the CSV datasets
  // shrink 70–85% on the wire. Hono skips text/event-stream (the SSE feeds), already-encoded
  // bodies and clients without Accept-Encoding, so nothing else changes.
  app.use('*', compress());

  // Agent analytics (план A): one aggregated counter per API/v2 call that answered below 400.
  // Counted after the response, fire-and-forget — an analytics failure never breaks the reply.
  // Known blind spot: nginx microcache serves some guest GETs without reaching the origin.
  const apiUsageCounter = async (c: Context, next: Next): Promise<void> => {
    await next();
    if (c.res.status >= 400 || !runtime.store.bumpApiUsage) return;
    // The response is already decided: nothing here (a failing viewer lookup included) may change it.
    try {
      const viewer = await viewerFromRequest(c, runtime);
      countUsage(runtime, usageDim({
        surface: 'api',
        detail: pathTemplate(c.req.path),
        tier: tierOf(viewer),
        ua: c.req.header('user-agent'),
        via: viaFrom(c),
      }));
    } catch (error) {
      runtime.logger.warn(`usage count failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  app.use('/api/*', apiUsageCounter);
  app.use('/v2/*', apiUsageCounter);

  app.use('*', async (c, next) => {
    // frame-ancestors governs framing; X-Frame-Options only when nothing may frame us.
    if (!analytics.yandexMetrikaId) c.header('X-Frame-Options', 'DENY');
    c.header('X-Content-Type-Options', 'nosniff');
    // Pages follow the visitor's language: a cookie or the browser's Accept-Language.
    c.header('Vary', 'Accept-Language, Cookie');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // The dashboard uses inline scripts and styles, hence 'unsafe-inline'.
    c.header('Content-Security-Policy', csp);

    const method = c.req.method.toUpperCase();
    if (['POST', 'PATCH', 'DELETE'].includes(method)) {
      const isIngest =
        c.req.path.startsWith('/api/ingest') ||
        c.req.path.startsWith('/api/v2/ingest') ||
        c.req.path.startsWith('/api/webhooks/keenable/') ||
        c.req.path === '/v2/events' ||
        c.req.path === '/api/submit' ||
        c.req.path === '/mcp';
      const hasBearerAuth = Boolean(c.req.header('authorization') || c.req.header('x-radar-token'));
      if (!isIngest && !hasBearerAuth) {
        if (!sameOrigin(c)) {
          return c.text('Forbidden: cross-origin or missing Origin header', 403);
        }
      }
    }

    await next();
  });

  app.notFound(async (c) => {
    const p = c.req.path;
    const jsonPath = p.startsWith('/api') || p.startsWith('/v2') || p === '/mcp';
    // A trailing slash is the usual way an outside link to a real page goes wrong: /catalog/
    // answered 404 while /catalog works, so both the visitor and the crawler hit a dead end.
    // The redirect comes before the Accept check: a crawler or curl sends Accept: */*, never
    // text/html, so an HTML-only redirect never fired. API paths keep their JSON 404 — an
    // endpoint has no trailing-slash twin to find.
    if (!jsonPath && p.length > 1 && p.endsWith('/')) {
      return c.redirect(`${p.replace(/\/+$/, '')}${new URL(c.req.url).search}`, 301);
    }
    const wantsJson = jsonPath || !c.req.header('accept')?.includes('text/html');
    if (wantsJson) return c.json({ error: 'not_found' }, 404);
    return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);
  });

  app.onError((error, c) => {
    runtime.logger.error('http handler failed', {
      error: error instanceof Error ? error.message : String(error),
      path: c.req.path,
    });
    return c.json({ error: 'internal_error' }, 500);
  });

  registerV2Routes(app, runtime, {
    viewerFromRequest: (c) => viewerFromRequest(c, runtime),
    authError: (c) => nostrAuthDone.get(c.req.raw)?.error,
    projectLead: (lead, viewer) => toPublicLead(projectContacts(lead, viewer)),
    ingestDeps: () => deps(runtime),
    currentUserId: async (c) => (await currentUser(c, runtime))?.id,
  });

  app.get('/health', async (c) => {
    const stats = await cachedStats();
    const services = runtime.services?.all() ?? [];
    const hasServiceErrors = runtime.services?.hasErrors() ?? false;
    const admin = await isAdmin(c, runtime);
    return c.json({
      ok: !hasServiceErrors,
      status: hasServiceErrors ? 'degraded' : 'ok',
      version: VERSION,
      uptimeSec: Math.round(process.uptime()),
      sources: stats.sources,
      // Disabled sources stay in the count above; this is what is actually polled.
      enabledSources: stats.enabledSources,
      last24h: stats.last24h,
      // Which sources answer and which bring nothing; silent ones are counted as zero by the
      // /research index, so the monitor has to see them as silent, not as an absence of news.
      sourceHealth: await sourceHealthSummary(c, runtime),
      // Heap against its limit and the event-loop lag: the process ran out of heap twice a day
      // and /health said nothing. Numbers only, nothing about the box.
      memory: memoryStats(),
      eventLoop: eventLoopLag(),
      services: services.map((s) => ({
        name: s.name,
        label: s.label,
        status: s.status,
        ...(admin ? { error: s.error, httpStatus: s.httpStatus } : {}),
        lastChecked: s.lastChecked,
        lastSuccess: s.lastSuccess,
      })),
    });
  });

  app.get('/logo.svg', (c) => {
    return new Response(LOGO_SVG, {
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'public, max-age=86400',
      },
    });
  });

  // Social preview card; read once, missing on a checkout without assets/.
  const ogImage = (() => {
    try {
      return fs.readFileSync(path.resolve(process.cwd(), 'assets/og.png'));
    } catch {
      return undefined;
    }
  })();
  const ogImageEn = (() => {
    try {
      return fs.readFileSync(path.resolve(process.cwd(), 'assets/og-en.png'));
    } catch {
      return undefined;
    }
  })();
  app.get('/og.png', (c) => {
    if (!ogImage) return c.notFound();
    return new Response(ogImage, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
  });
  app.get('/og-en.png', (c) => {
    if (!ogImageEn) return c.notFound();
    return new Response(ogImageEn, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
  });

  // A card per lead: only public fields reach the image, and the URL is versioned
  // so a changed title or salary forces crawlers to fetch a fresh PNG.
  app.get('/og/leads/:file', async (c) => {
    const file = c.req.param('file') ?? '';
    if (!file.endsWith('.png')) return c.notFound();
    const id = decodeURIComponent(file.slice(0, -4));
    const lead = await runtime.store.getLead(id);
    if (!lead) return c.notFound();
    const guest: Viewer = { tier: 'guest' };
    if (!viewerCanSeeLead(guest, lead, runtime.access)) return c.notFound();
    const source = await runtime.store.getSource(lead.sourceId);
    const indexable = isIndexable({
      ...lead,
      sourceKind: source?.kind,
      atsCompanies: atsCompaniesFromConfig(source?.kind, source?.config),
    }, runtime.env, runtime.access) && !isExpired(lead, runtime.env);
    try {
      const png = await renderLeadOgPng(lead, resolveLang(c), !indexable);
      return new Response(Uint8Array.from(png), {
        headers: {
          'content-type': 'image/png',
          'content-length': String(png.length),
          'cache-control': 'public, max-age=31536000, immutable',
        },
      });
    } catch (error) {
      runtime.logger.warn('failed to render lead OG image', error);
      return c.notFound();
    }
  });

  // One branded, muted clip for pages that want animated previews (iMessage, Discord).
  // Every other client falls back to the static og:image emitted by layout().
  const ogVideo = (() => {
    try {
      return fs.readFileSync(path.resolve(process.cwd(), 'assets/og-video.mp4'));
    } catch {
      return undefined;
    }
  })();
  app.get('/og-video.mp4', (c) => {
    if (!ogVideo) return c.notFound();
    const total = ogVideo.length;
    const headers: Record<string, string> = {
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=86400',
    };
    const range = c.req.header('range');
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match) {
        headers['content-range'] = `bytes */${total}`;
        return new Response(null, { status: 416, headers });
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Number(match[2]) : total - 1;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= total) {
        headers['content-range'] = `bytes */${total}`;
        return new Response(null, { status: 416, headers });
      }
      const last = Math.min(end, total - 1);
      headers['content-range'] = `bytes ${start}-${last}/${total}`;
      headers['content-length'] = String(last - start + 1);
      return new Response(ogVideo.subarray(start, last + 1), { status: 206, headers });
    }
    headers['content-length'] = String(total);
    return new Response(ogVideo, { headers });
  });

  app.get('/video', (c) => {
    const lang = resolveLang(c);
    const base = publicBaseUrl(c, runtime);
    const url = `${base}/og-video.mp4`;
    const image = `${base}${lang === 'en' ? '/og-en.png' : '/og.png'}`;
    const title = lang === 'en' ? 'Video preview' : 'Видео-превью';
    const description = lang === 'en'
      ? 'A short animated openradar card for link previews in apps that support og:video.'
      : 'Короткая анимированная карточка openradar для превью ссылок в приложениях с поддержкой og:video.';
    const html = layout({
      title,
      version: VERSION,
      lang,
      body: `<main id="main" class="wrap"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p><video src="/og-video.mp4" width="1200" height="630" autoplay muted loop playsinline preload="metadata" controls></video></main>`,
      head: `<link rel="canonical" href="${escapeHtml(`${base}/video`)}">
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:video" content="${escapeHtml(url)}">
<meta property="og:video:secure_url" content="${escapeHtml(url)}">
<meta property="og:video:type" content="video/mp4">
<meta property="og:video:width" content="1200">
<meta property="og:video:height" content="630">
<script type="application/ld+json">
${jsonForScript({
  '@context': 'https://schema.org',
  '@type': 'VideoObject',
  name: title,
  description,
  thumbnailUrl: image,
  contentUrl: url,
  embedUrl: `${base}/video`,
  duration: 'PT4S',
  uploadDate: '2026-12-05T00:00:00Z',
  width: 1200,
  height: 630,
})}
</script>`,
    });
    return c.html(html);
  });

  app.get(LOGO_ASSET_PATH, () => {
    return new Response(LOGO_SVG, {
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'public, max-age=31536000, immutable',
      },
    });
  });

  app.get(STYLE_PATH, () => {
    return new Response(STYLE, {
      headers: {
        'content-type': 'text/css; charset=utf-8',
        'cache-control': 'public, max-age=31536000, immutable',
      },
    });
  });

  app.get('/favicon.svg', (c) => {
    return new Response(FAVICON_SVG, {
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'public, max-age=86400',
      },
    });
  });

  app.get('/favicon.ico', (c) => {
    return new Response(FAVICON_SVG, {
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'public, max-age=86400',
      },
    });
  });

  app.get('/assets/:file', async (c) => {
    const file = c.req.param('file');
    if (!/^[a-zA-Z0-9_.-]+$/.test(file)) return c.text('Not found', 404);
    const filePath = path.resolve(process.cwd(), 'assets', file);
    try {
      if (fs.existsSync(filePath)) {
        const contentType = file.endsWith('.svg')
          ? 'image/svg+xml'
          : file.endsWith('.png')
          ? 'image/png'
          : 'application/octet-stream';
        const data = await fs.promises.readFile(filePath);
        return new Response(data, {
          headers: {
            'content-type': contentType,
            'cache-control': 'public, max-age=86400',
          },
        });
      }
    } catch {}
    return c.text('Not found', 404);
  });

  app.get('/login', async (c) => {
    const lang = resolveLang(c);
    if (!runtime.env.RADAR_ADMIN_TOKEN && !githubOAuthConfigured(runtime)) {
      // Redirecting to / would loop back here when the feed is not public.
      if (await canRead(c, runtime)) return c.redirect('/');
      return c.text(lang === 'en' ? 'Sign-in is not configured: set RADAR_ADMIN_TOKEN or GitHub OAuth in .env' : 'Вход не настроен: задайте RADAR_ADMIN_TOKEN или GitHub OAuth в .env', 503);
    }
    if (await isAdmin(c, runtime)) return c.redirect('/');
    if (await currentUser(c, runtime)) return c.redirect('/');
    return c.html(loginPage(c.req.query('error'), githubOAuthConfigured(runtime), c.req.query('returnTo'), lang));
  });

  app.get('/auth/github', (c) => startGitHubOAuth(c, runtime));
  app.get('/auth/github/callback', (c) => handleGitHubCallback(c, runtime));

  app.post('/login', rateLimit({ windowMs: 15 * 60_000, max: 10 }), async (c) => {
    const lang = resolveLang(c);
    const expected = runtime.env.RADAR_ADMIN_TOKEN;
    if (!expected) return c.redirect('/');
    const body = await c.req.parseBody();
    const token = typeof body.token === 'string' ? body.token : '';
    if (!safeEqual(token, expected)) return c.html(loginPage(lang === 'en' ? 'Invalid token' : 'Неверный токен', githubOAuthConfigured(runtime), undefined, lang), 401);

    const sessionId = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    if (runtime.store.createSession) {
      await runtime.store.createSession(sessionId, expiresAt);
    }

    setCookie(c, 'radar_session', sessionId, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: secureCookie(c, runtime),
      path: '/',
      maxAge: 7 * 24 * 3600,
    });
    return c.redirect('/');
  });

  // Logout mutates session state, so it is a POST behind the same-origin guard —
  // a GET would let any page log the visitor out with an <img> tag.
  app.post('/logout', async (c) => {
    const sessionId = getCookie(c, 'radar_session');
    if (sessionId && runtime.store.deleteSession) {
      await runtime.store.deleteSession(sessionId);
    }
    deleteCookie(c, 'radar_session', { path: '/' });
    return c.redirect('/login');
  });

  app.get('/lang/:lang', (c) => {
    const raw = c.req.param('lang');
    const target: SupportedLang = raw === 'en' ? 'en' : 'ru';
    setCookie(c, 'openradar_lang', target, {
      path: '/',
      maxAge: 31536000,
      sameSite: 'Lax',
    });
    const returnUrl = c.req.query('return') || c.req.header('referer') || '/';
    let safeReturn = '/';
    try {
      // The referer is a full URL; only its path on this site is followed.
      const parsed = new URL(returnUrl, 'http://local');
      if (parsed.host === 'local' || parsed.host === new URL(c.req.url).host) safeReturn = `${parsed.pathname}${parsed.search}`;
    } catch {}
    if (safeReturn.startsWith('//')) safeReturn = '/';
    // English research pages live under /en; Russian ones under the bare path.
    if (target === 'ru' && /^\/en\/research(\/|$|\?)/.test(safeReturn)) safeReturn = safeReturn.slice(3);
    if (target === 'en' && /^\/research(\/index|\/methodology|\/roles\/[a-z0-9-]+|\/\d{4}-\d{2})?(\?|$)/.test(safeReturn)) safeReturn = `/en${safeReturn}`;
    return c.redirect(safeReturn);
  });

  // Search suggestions and dynamic filter skills: dictionary skills of recent leads (up to 30),
  // filtered for significance (count >= 2), refreshed every 10 minutes. One recent-window fetch
  // per 10 minutes serves every filter combination and the directions count (src/server/popular.ts).
  const popular = createPopularCounters({
    loadRecent: () => runtime.store.getLeadsForFeed({
      limit: 2000,
      createdAfter: new Date(Date.now() - 14 * 24 * 3600_000).toISOString(),
    }),
    loadDirections: async () => {
      const items = (await runtime.store.listDirections?.()) ?? [];
      const map = new Map<string, number>();
      for (const item of items) map.set(item.slug, item.total);
      return map;
    },
    loadGrades: async () => {
      const items = (await runtime.store.listGrades?.()) ?? [];
      const map = new Map<string, number>();
      for (const item of items) map.set(item.slug, item.total);
      return map;
    },
    loadTopSkills: async () => {
      const items = (await runtime.store.listTopSkills?.(300)) ?? [];
      return items.map((i) => ({ name: i.name, count: i.total }));
    },
  });
  const popularSkills = popular.popularSkills;
  const popularDirections = async (lang: SupportedLang): Promise<Array<{ slug: string; label: string; count?: number }>> => {
    const counts = await popular.directionCounts();
    const definedRoles = ROLES.map((r) => ({ slug: r.slug, count: counts.get(r.slug) ?? 0 }))
      .sort((a, b) => b.count - a.count);
    const otherCount = counts.get(OTHER_ROLE.slug) ?? 0;
    const all = otherCount > 0 ? [...definedRoles, { slug: OTHER_ROLE.slug, count: otherCount }] : definedRoles;
    return all.map((i) => ({ slug: i.slug, label: roleLabel(i.slug, lang), count: i.count || undefined }));
  };
  const popularGrades = async (): Promise<Array<{ slug: string; total: number }>> => {
    const counts = await popular.gradeCounts();
    return Array.from(counts.entries()).map(([slug, total]) => ({ slug, total }));
  };

  // Public feeds: generous per-IP limits, so a scraper loop cannot pin the database.
  // Limiters count in process memory, so each process (and each app instance) keeps its own buckets.
  const feedLimit = rateLimit({ windowMs: 60_000, max: runtime.env.RADAR_FEED_RATE_PER_MIN });
  const rssLimit = rateLimit({ windowMs: 60_000, max: runtime.env.RADAR_RSS_RATE_PER_MIN });
  const deltaLimit = rateLimit({ windowMs: 60_000, max: runtime.env.RADAR_DELTA_RATE_PER_MIN });
  const sitemapLimit = rateLimit({ windowMs: 60_000, max: runtime.env.RADAR_SITEMAP_RATE_PER_MIN });
  // A search read (?q=) runs BM25 ranking over the whole feed window; a crawler firing a
  // dozen in parallel fits the per-minute budgets above yet pins the database anyway
  // (2026-11-26: PerplexityBot, ~370 statements cancelled per day at 15 s each). Cap the
  // parallelism per IP instead: excess requests get 429 before the store is touched.
  // Plain filter paging stays on the hot-rank index and is not gated.
  const searchConcurrency = concurrencyLimit({ max: runtime.env.RADAR_SEARCH_CONCURRENCY });
  const expensiveSearch = (c: Context, next: Next): Promise<Response | void> =>
    (c.req.query('q') ?? '').trim() ? searchConcurrency(c, next) : next();

  // Store-wide counters change slowly; /health (Docker probes every 30 s), the feed header
  // and /api/stats all read the same numbers. One shared 30-second cache with a single
  // in-flight query keeps the counts identical everywhere and the database off the hot path.
  let statsCache: { at: number; value: Promise<Stats> } | undefined;
  const cachedStats = (): Promise<Stats> => {
    if (statsCache && Date.now() - statsCache.at < 30_000) return statsCache.value;
    const value = runtime.store.getStats().catch((error) => {
      statsCache = undefined;
      throw error;
    });
    statsCache = { at: Date.now(), value };
    return value;
  };

  // Source health aggregates two weeks of runs; scanning it on every feed request or
  // sources page view burns hundreds of milliseconds of Postgres CPU. A 60-second cache
  // keeps the dashboard responsive while keeping database load near zero.
  let sourceHealthCache: { at: number; value: Promise<SourceHealth[]> } | undefined;
  const cachedSourceHealth = (): Promise<SourceHealth[]> => {
    if (sourceHealthCache && Date.now() - sourceHealthCache.at < 60_000) return sourceHealthCache.value;
    const value = runtime.store.getSourceHealth().catch((error) => {
      sourceHealthCache = undefined;
      throw error;
    });
    sourceHealthCache = { at: Date.now(), value };
    return value;
  };

  // The same health list, counted by state: what /health reports and what the health page shows.
  const SOURCE_STATES: SourceState[] = ['ok', 'empty', 'unstable', 'error', 'blocked', 'disabled', 'waiting'];
  const sourceHealthSummary = async (c: Context, runtime: Runtime) => {
    let health: SourceHealth[];
    try {
      health = await cachedSourceHealth();
    } catch {
      // A monitor that cannot read the store still gets the rest of /health.
      return undefined;
    }
    const counts: Record<SourceState, number> = { ok: 0, empty: 0, unstable: 0, error: 0, blocked: 0, disabled: 0, waiting: 0 };
    for (const item of health) counts[sourceState(item)] += 1;
    // Silence is an absence of evidence, not evidence of health: name the sources that brought
    // nothing over 48 hours so the zero in the index is caught by eye, not explained away.
    const silent = zeroFlowSources(health, 48);
    const admin = await isAdmin(c, runtime);
    return {
      counts,
      total: health.length,
      silent48h: silent.map((item) => ({
        id: item.sourceId,
        title: admin ? item.title : translateSourceTitle(item.title, resolveLang(c)),
        lastSuccessAt: item.lastSuccessAt,
      })),
    };
  };

  // Anonymous lead cards are the crawlers' favourite URL: every vendor fetches the same
  // cards, and each render costs a BM25 "similar" query. Guests (no session cookie) get a
  // short in-process HTML cache; one render per card per TTL, single in-flight render per
  // key. Logged-in views are never stored — no cross-user content can leak. The nginx
  // microcache (docs/OPS_BOT_AND_MEMORY.md) does the same at the edge; this protects the
  // origin when nginx is bypassed (e.g. the nip.io test host).
  const leadCardTtlMs = runtime.env.RADAR_LEAD_CACHE_SEC * 1000;
  // One guest card is 25–35 KB of HTML. Expired cards used to go out only once 5,000 distinct
  // ones had been rendered, and crawlers ask for 49,000 different cards in a day: hundreds of
  // megabytes of dead pages stayed in a heap whose whole limit is 1.5 GB.
  const LEAD_CARD_CACHE_MAX = 1000;
  const leadCardCache = new Map<string, { at: number; html: Promise<string> }>();
  const cachedLeadCard = (key: string, render: () => Promise<string>): Promise<string> => {
    const cached = leadCardCache.get(key);
    if (cached && Date.now() - cached.at < leadCardTtlMs) return cached.html;
    if (leadCardCache.size >= LEAD_CARD_CACHE_MAX) {
      const now = Date.now();
      for (const [k, v] of leadCardCache) if (now - v.at >= leadCardTtlMs) leadCardCache.delete(k);
      if (leadCardCache.size >= LEAD_CARD_CACHE_MAX) leadCardCache.clear();
    }
    const html = render().catch((error) => {
      leadCardCache.delete(key);
      throw error;
    });
    leadCardCache.set(key, { at: Date.now(), html });
    return html;
  };

  // Similar leads on /leads/:id depend only on (type, lang, skill) for guests; caching them
  // for 10 minutes keeps crawler sweeps of unique UUID cards from hitting the DB per card.
  const SIMILAR_TTL_MS = 10 * 60_000;
  const similarCache = new Map<string, { at: number; value: Promise<Lead[]> }>();
  const cachedSimilarLeads = (viewer: Viewer, lead: Lead): Promise<Lead[]> => {
    const langKey = /[а-яё]/i.test(lead.title) ? 'ru' : 'en';
    const mainSkill = lead.skills?.[0];
    const query = () =>
      feedFor(runtime, viewer, {
        limit: 6,
        type: lead.type,
        skill: mainSkill,
        ...filterOptions({ sort: 'score', remote: false }),
        // A Russian card lists Russian work: one shared skill does not make an English post similar.
        language: langKey,
      });
    if (viewer.tier !== 'guest') return query();
    const key = `${lead.type}:${langKey}:${(mainSkill ?? '').toLowerCase()}`;
    const hit = similarCache.get(key);
    if (hit && Date.now() - hit.at < SIMILAR_TTL_MS) return hit.value;
    if (similarCache.size > 1000) {
      const now = Date.now();
      for (const [k, v] of similarCache) if (now - v.at >= SIMILAR_TTL_MS) similarCache.delete(k);
      if (similarCache.size > 1000) similarCache.clear();
    }
    const value = query().catch((error) => {
      similarCache.delete(key);
      throw error;
    });
    similarCache.set(key, { at: Date.now(), value });
    return value;
  };

  // «За сутки найдено N»: leads of the last 24 h this viewer can see, refreshed every 10 minutes per tier.
  // A full day of what this tier can see: the 24 hours before its delay ends, so a guest's
  // number is not half a day long. Up to 5000; one count per tier runs at a time.
  const foundTodayCache = new Map<string, { at: number; count: Promise<number> }>();
  const foundToday = async (viewer: Viewer): Promise<number> => {
    const cached = foundTodayCache.get(viewer.tier);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.count;
    const until = Date.parse(visibleBefore(viewer, runtime.access) ?? new Date().toISOString());
    const options = { limit: FOUND_TODAY_CAP, createdAfter: new Date(until - 24 * 3600_000).toISOString() };
    // The same rows leadsFor would list, counted by the store: no 5000 full lead objects
    // pulled into memory just to read their number. Stores without countLeads keep the old path.
    const count = (runtime.store.countLeads
      ? runtime.store.countLeads(viewer.tier === 'admin'
          ? options
          : { maxAgeDays: feedMaxAge(runtime.env), ...options, createdBefore: visibleBefore(viewer, runtime.access), feedOnly: true })
      : leadsFor(runtime, viewer, options).then((recent) => recent.length)
    ).catch((error) => {
      foundTodayCache.delete(viewer.tier);
      throw error;
    });
    foundTodayCache.set(viewer.tier, { at: Date.now(), count });
    return count;
  };
  // Median vacancy pay by role over 30 days: a salary far below it is shown as «проверить».
  let salaryMediansAt = 0;
  let refreshingMedians = false;
  const refreshSalaryMedians = async (): Promise<void> => {
    if (Date.now() - salaryMediansAt < 30 * 60_000 || refreshingMedians) return;
    refreshingMedians = true;
    try {
      const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
      // The database takes every vacancy of the window; a listing stops at 5000, about one day of the hub.
      if (runtime.store.salaryMedians) {
        setSalaryMedians(await runtime.store.salaryMedians(since, rubToUsd(SALARY_FLOOR_RUB), SALARY_MEDIAN_MIN_SAMPLE));
      } else {
        setSalaryMedians(computeSalaryMedians(await runtime.store.listLeads({ type: 'job', limit: 5000, createdAfter: since })));
      }
      salaryMediansAt = Date.now();
    } catch (error) {
      runtime.logger.warn('salary medians failed', { error: String(error) });
    } finally {
      refreshingMedians = false;
    }
  };
  void refreshSalaryMedians();
  app.get('/', expensiveSearch, feedLimit, async (c) => {
    if (!await canRead(c, runtime)) return c.redirect('/login');
    void refreshSalaryMedians();
    const lang = resolveLang(c);
    const rawStatus = c.req.query('status') ?? '';
    const status = [
      'new',
      'interesting',
      'applied',
      'in_work',
      'delivered',
      'rejected',
      'failed',
    ].includes(rawStatus)
      ? (rawStatus as LeadStatus)
      : '';
    const rawType = (c.req.query('type') ?? '').trim();
    const type: LeadType | undefined = rawType === 'job' || rawType === 'gig' ? rawType : undefined;
    const query = (c.req.query('q') ?? '').trim();
    // The first screen ranks by quality; search queries rank by BM25 relevance.
    const defaultSort = query ? 'relevance' : 'score';
    const filters = parseFeedFilters(c, defaultSort, lang === 'ru' ? 'ru' : undefined);
    const requestedPage = Math.floor(Number(c.req.query('page')) || 1);
    // The feed holds thousands of pages, but the old cap of 100 was applied by clamping the URL:
    // ?page=101, ?page=500 and ?page=99999 all rendered page 100's fifty cards, and the "more"
    // link on page 100 pointed back at itself. Deep offsets are costly, so anything past a
    // bound is simply not content and answers 404. The bound must stay inside what the stores
    // will actually serve: both clamp OFFSET to 10 000, so 200 pages of 50 is the last offset
    // (9 950) they return honestly — beyond that they would answer page 201's rows again.
    const FEED_MAX_PAGES = 200;
    if (requestedPage > FEED_MAX_PAGES) {
      return c.html(renderNotFound(VERSION, lang, await getAuthDisplay(c, runtime)), 404);
    }
    const page = Math.max(1, requestedPage);
    const pageSize = 50;

    const viewer = await viewerFromRequest(c, runtime);
    // Anonymous guests share one cached feed render per URL+language (the nginx microcache
    // keys on the same URL); logged-in viewers always render live. The feed is the crawlers'
    // main entry point, so this is the biggest origin-load saver after the edge budgets.
    const anonymous = viewer.tier === 'guest' && !getCookie(c, 'radar_session');
    if (anonymous && runtime.env.RADAR_LEAD_CACHE_SEC > 0) {
      c.header('Cache-Control', `public, max-age=${runtime.env.RADAR_LEAD_CACHE_SEC}`);
    }
    const [stats, health, fetched] = await Promise.all([
      cachedStats(),
      cachedSourceHealth(),
      // One extra lead tells whether a next page exists.
      leadsFor(runtime, viewer, {
        limit: pageSize + 1,
        offset: (page - 1) * pageSize,
        status: status || undefined,
        query: query || undefined,
        type,
        ...filterOptions(filters),
      }),
    ]);
    let leads = fetched.slice(0, pageSize);
    let partialMatch = false;
    let hasMore = fetched.length > pageSize;
    // Nothing for the whole phrase: show leads matching any of its words, marked as partial.
    const words = query.split(/\s+/).filter((word) => word.length >= 3).slice(0, 4);
    if (!leads.length && page === 1 && words.length >= 2) {
      const seen = new Map<string, Lead>();
      for (const word of words) {
        for (const lead of await leadsFor(runtime, viewer, { limit: pageSize, status: status || undefined, query: word, type, ...filterOptions(filters) })) {
          seen.set(lead.id, lead);
        }
      }
      leads = [...seen.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, pageSize);
      partialMatch = leads.length > 0;
      hasMore = false;
    }

    // A page past the last real one shows nothing, and answering 200 minted an endless supply
    // of empty ?page=N URLs for crawlers to walk. `page` is clamped to 100 above, so this
    // catches both an explicit ?page=99999 and the ragged end of the series.
    if (!leads.length && page > 1) {
      return c.html(renderNotFound(VERSION, lang, await getAuthDisplay(c, runtime)), 404);
    }

    return c.html(
      renderLeadsPage({
        stats: { ...stats, last24h: await foundToday(viewer) },
        health,
        leads: leads.map((lead) => projectContacts(lead, viewer)),
        page,
        hasMore,
        partialMatch,
        popularSkills: await popularSkills({
          type: type === 'job' || type === 'gig' ? type : undefined,
          it: filters.it,
          remote: filters.remote,
          language: filters.language,
          budgetRub: filters.budgetRub,
        }),
        directions: await popularDirections(lang),
        popularGrades: await popularGrades(),
        query,
        status,
        type: type ?? '',
        filters,
        version: VERSION,
        auth: await getAuthDisplay(c, runtime),
        lang,
        delayMinutes: delayMinutes(viewer, runtime.access),
        isAdmin: viewer.tier === 'admin',
        githubEnabled: githubOAuthConfigured(runtime),
      }),
    );
  });

  app.get('/admin/decisions', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login?returnTo=/admin/decisions');
    const [stats, labelled, rows] = await Promise.all([
      runtime.store.decisionStats?.(),
      runtime.store.listLabelledDecisions?.(),
      runtime.store.listDecisionDisagreements?.(100),
    ]);
    return c.html(renderDecisionsPage({
      version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c),
      stats: stats ?? { total: 0, tokens: 0, byKind: {}, closed: 0, scam: 0 },
      score: scoreDecisions(labelled ?? []),
      rows: rows ?? [],
      applied: (await runtime.store.listAppliedDecisions?.(100)) ?? [],
      reviews: (await runtime.store.reviewStats?.()) ?? { total: 0, reviewers: 0 },
      queue: ((await runtime.store.listReviewedLeads?.(200)) ?? []).flatMap(({ lead, verdicts }) => {
        const verdict = reviewConsensus(verdicts);
        return verdict && verdict !== 'ok' ? [{ lead, verdict }] : [];
      }),
      notes: (await runtime.store.listReviewNotes?.(50)) ?? [],
    }));
  });
  app.post('/admin/decisions/overrule', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login?returnTo=/admin/decisions');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);
    const form = await c.req.parseBody();
    if (typeof form.id !== 'string' || !form.id) return c.text('Bad request', 400);
    await runtime.store.overruleDecision?.(form.id, (await currentUser(c, runtime))?.id);
    return c.redirect('/admin/decisions');
  });

  // Readers go through posts of a direction. Answers are data: they never hide a post.
  const directionItems = async (lang: SupportedLang = 'ru'): Promise<Array<{ slug: string; label: string; total: number }>> =>
    (await popularDirections(lang)).map((item) => ({ slug: item.slug, label: item.label, total: item.count ?? 0 }));
  app.get('/review', rateLimit({ windowMs: 60_000, max: 120 }), async (c) => {
    const user = await currentUser(c, runtime);
    const lang = resolveLang(c);
    const directions = await directionItems(lang);
    const asked = c.req.query('c') ?? '';
    const direction = directions.some((item) => item.slug === asked) ? asked : '';
    const bucket = pickBucket(Math.random());
    // After an undo the same post comes back.
    const again = c.req.query('show');
    const shown = again ? await runtime.store.getLead(again) : null;
    const lead = shown && viewerCanSeeLead({ tier: 'guest' }, shown, runtime.access)
      ? shown
      : await runtime.store.nextLeadToReview?.(user?.id ?? 0, { direction: direction || undefined, bucket });
    const stats = user ? await runtime.store.reviewStats?.(user.id) : undefined;
    return c.html(renderReviewPage({
      version: VERSION, auth: await getAuthDisplay(c, runtime), lang,
      lead: lead ? projectContacts(lead, { tier: 'guest' }) : undefined,
      bucket, directions, direction, mine: stats?.mine ?? 0, last: user ? c.req.query('last') : undefined,
    }));
  });
  app.post('/review', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.redirect('/login?returnTo=/review');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);
    const form = await c.req.parseBody({ all: true });
    const one = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
    const id = one(form.id);
    if (!id || !isReviewVerdict(form.verdict)) return c.text('Bad review', 400);
    const lead = await runtime.store.getLead(id);
    if (!lead) return c.text('Bad review', 400);
    const typeFix = one(form.type_fix);
    const directionFix = one(form.direction_fix);
    const bucket = one(form.bucket);
    await runtime.store.saveLeadReview?.({
      leadId: id, userId: user.id, verdict: form.verdict,
      typeFix: typeFix === 'job' || typeFix === 'gig' ? typeFix : undefined,
      directionFix: directionFix && roleDef(directionFix) ? directionFix : undefined,
      issues: ([] as unknown[]).concat(form.issues ?? []).filter((issue): issue is ReviewIssue => (REVIEW_ISSUES as readonly unknown[]).includes(issue)),
      note: one(form.note)?.slice(0, 300),
      shownType: lead.type, shownDirection: lead.direction,
      // Snapshots let the review stay interpretable after the lead row is deleted.
      titleKey: lead.titleKey, sourceId: lead.sourceId, titleSnapshot: lead.title,
      bucket: bucket === 'random' || bucket === 'doubt' || bucket === 'control' ? bucket : undefined,
    });
    const voteSignal: VoteSignal | undefined =
      form.verdict === 'suspicious' ? 'scam' :
      form.verdict === 'not_work' ? 'junk' :
      form.verdict === 'closed' ? 'closed' : undefined;
    if (voteSignal) {
      try {
        const voteRes = await runtime.store.recordUserVote?.(id, user.id, voteSignal);
        if (voteRes) await recordWebSignal(runtime, id, user.id, voteRes.myVote ?? null);
      } catch (err) {
        runtime.logger.warn('review vote reflection failed', { id, error: String(err) });
      }
    }
    const direction = one(form.c);
    return c.redirect(`/review?last=${encodeURIComponent(id)}${direction ? `&c=${encodeURIComponent(direction)}` : ''}`);
  });
  app.post('/review/undo', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.redirect('/login?returnTo=/review');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);
    const form = await c.req.parseBody();
    if (typeof form.id !== 'string' || !form.id) return c.text('Bad request', 400);
    await runtime.store.deleteLeadReview?.(form.id, user.id);
    return c.redirect(`/review?show=${encodeURIComponent(form.id)}`);
  });

  // Posts checked by hand: a post at a time, the sources with the fewest answers first.
  app.get('/admin/labels', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login?returnTo=/admin/labels');
    const [lead, stats] = await Promise.all([runtime.store.nextLeadToLabel?.(), runtime.store.labelStats?.()]);
    const source = lead ? await runtime.store.getSource(lead.sourceId) : null;
    return c.html(renderLabelPage({ version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c), lead: lead ?? undefined, sourceTitle: source?.title, stats: stats ?? {} }));
  });
  app.post('/admin/labels', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login?returnTo=/admin/labels');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);
    const form = await c.req.parseBody();
    const id = typeof form.id === 'string' ? form.id : '';
    const verdict = typeof form.verdict === 'string' ? form.verdict : '';
    if (!id || !(LABEL_VERDICTS as readonly string[]).includes(verdict)) return c.text('Bad label', 400);
    const user = await currentUser(c, runtime);
    await runtime.store.saveLeadLabel?.(id, verdict, user?.id, typeof form.note === 'string' && form.note.trim() ? form.note.trim().slice(0, 300) : undefined);
    return c.redirect('/admin/labels');
  });

  app.get('/admin', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login?returnTo=/admin');
    const [stats, health, admin] = await Promise.all([
      cachedStats(),
      cachedSourceHealth(),
      runtime.store.getAdminStats ? runtime.store.getAdminStats(14) : undefined,
    ]);
    if (!admin) return c.text('This store has no admin statistics', 501);
    return c.html(
      renderAdminPage({
        version: VERSION,
        auth: await getAuthDisplay(c, runtime),
        lang: resolveLang(c),
        stats,
        health,
        admin,
        services: runtime.services?.all() ?? [],
        analytics: analyticsFromEnv(runtime.env),
      }),
    );
  });

  app.get('/admin/users', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login?returnTo=/admin/users');
    const data = runtime.store.adminUsersOverview ? await runtime.store.adminUsersOverview() : undefined;
    if (!data) return c.text('This store has no admin users overview', 501);
    return c.html(
      renderAdminUsersPage({
        version: VERSION,
        auth: await getAuthDisplay(c, runtime),
        lang: resolveLang(c),
        totals: data.totals,
        users: data.users,
        subscriptions: data.subscriptions,
      }),
    );
  });

  /** The agent-usage counters of plan A: aggregated day cells, no per-call rows. */
  app.get('/admin/analytics', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login?returnTo=/admin/analytics');
    const data = runtime.store.agentUsageStats ? await runtime.store.agentUsageStats(14) : undefined;
    if (!data) return c.text('This store has no agent usage stats', 501);
    const modelPay = await runtime.store.modelPayStats?.(14).catch(() => undefined);
    return c.html(renderAdminAnalyticsPage({ version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c), ...data, modelPay }));
  });

  /** Each account's web key, to put a name on a line of the rating. */
  const accountsByKey = async (): Promise<Map<string, UserRecord>> => {
    const secret = webKeySecret(runtime);
    const users = secret ? await runtime.store.listUsers?.(5000) : undefined;
    return new Map((users ?? []).map((user) => [webPubkey(secret!, user.id), user]));
  };

  /** Where the account's orders come from: its Telegram channels and, for the owner, the boards. */
  const sourceActivityFor = async (user: UserRecord): Promise<ProfilePageData['sourcesActivity']> => {
    const store = runtime.store;
    if (!store.sourceActivity) return undefined;
    const sources = await store.listSources();
    const telegram = sources.find((s) => s.config.userTelegram === true);
    const reads = (await store.listUserSources?.(user.id))?.length ?? 0;
    const boards = isGitHubAdmin(user, runtime);
    const rows: NonNullable<ProfilePageData['sourcesActivity']> = [];
    if (boards) {
      for (const [platform, { title }] of Object.entries(COLLECTOR_PLATFORMS)) {
        const source = sources.find((s) => s.config.collector === platform);
        const [activity] = source ? await store.sourceActivity({ sourceId: source.id }) : [];
        rows.push({ title, group: 'boards', href: source ? `/sources/${source.id}` : undefined, day: activity?.day ?? 0, week: activity?.week ?? 0, total: activity?.total ?? 0, lastAt: activity?.lastAt });
      }
    }
    if (reads && telegram) {
      for (const activity of await store.sourceActivity({ sourceId: telegram.id, byChannel: true })) {
        rows.push({ title: activity.title ?? 'Telegram', group: 'telegram', href: `/sources/${telegram.id}`, day: activity.day, week: activity.week, total: activity.total, lastAt: activity.lastAt });
      }
    }
    return rows.length ? rows : undefined;
  };

  /** The profile page; `agentToken` / `telegramLinkCode` are shown once when just issued. */
  const renderProfile = async (c: Context, extra: { agentToken?: string; telegramLinkCode?: string; notice?: string } = {}): Promise<string> => {
    const viewer = await viewerFromRequest(c, runtime);
    const participant = viewer.pubkey ? await runtime.store.getParticipant(viewer.pubkey) : null;
    const { admin: _admin, ...delays } = runtime.access.delays;
    // The account's keys: the linked one and its web key, when they differ.
    const secret = webKeySecret(runtime);
    const pubkeys = [...new Set([viewer.pubkey, viewer.userId && secret ? webPubkey(secret, viewer.userId) : undefined].filter((k): k is string => Boolean(k)))];
    const since = new Date(Date.now() - RATING_WINDOW_MS).toISOString();
    const ledger = (await Promise.all(pubkeys.map((k) => runtime.store.listLedger(k, since, 50)))).flat();
    const observations = (await Promise.all(pubkeys.map((k) => runtime.store.listObservationsByPubkey(k, 20)))).flat()
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, 20);
    const titles = new Map<string, Lead>();
    for (const id of new Set([...ledger.map((e) => e.leadId), ...observations.map((o) => o.leadId)])) {
      const lead = await runtime.store.getLead(id);
      if (lead) titles.set(id, lead);
    }
    const rating = viewer.userId ? await accountRating(runtime, viewer.userId, participant) : participant?.rating;
    const profileUser = await currentUser(c, runtime);
    const sourcesActivity = profileUser ? await sourceActivityFor(profileUser) : undefined;
    return (
      renderProfilePage({
        sourcesActivity,
        publicProfile: profileUser ? { handle: profileUser.handle, on: profileUser.publicProfile !== false } : undefined,
        version: VERSION,
        auth: await getAuthDisplay(c, runtime),
        lang: resolveLang(c),
        tier: viewer.tier,
        delays,
        hubMode: runtime.access.mode === 'hub',
        pubkey: viewer.pubkey,
        rating,
        ledger: ledger
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 30)
          .map((entry) => ({ ...entry, title: titles.get(entry.leadId)?.title })),
        posts: observations.map((o) => {
          const lead = titles.get(o.leadId);
          const credited = ledger.some((e) => e.leadId === o.leadId && e.points > 0);
          const hidden = lead?.state && lead.state !== 'active' && lead.state !== 'closed';
          return {
            leadId: o.leadId,
            title: lead?.title ?? o.leadId,
            receivedAt: o.receivedAt,
            first: o.isFirst,
            status: hidden ? 'hidden' as const : credited ? 'credited' as const : 'waiting' as const,
          };
        }),
        subscriptions: viewer.userId && runtime.store.listSubscriptions
          ? {
              list: await runtime.store.listSubscriptions(viewer.userId),
              telegramLinked: Boolean(await runtime.store.getTelegramChat?.(viewer.userId)),
              botAvailable: Boolean(subscriptionBotUsername),
              botUsername: subscriptionBotUsername,
              linkCode: extra.telegramLinkCode,
              notice: extra.notice ?? c.req.query('subscriptions') ?? undefined,
            }
          : undefined,
        telegram: viewer.userId && runtime.env.RADAR_USER_TELEGRAM && runtime.store.listTelegramAccounts
          ? {
              accounts: (await runtime.store.listTelegramAccounts(viewer.userId)).map((a) => ({
                id: a.id, tgUserId: a.tgUserId, tgUsername: a.tgUsername, displayName: a.displayName, status: a.status,
              })),
              sources: ((await runtime.store.listUserSources?.(viewer.userId)) ?? []).map((s) => ({
                id: s.id, title: s.title, folder: s.folder, chats: s.chats,
                lastPolledAt: s.lastPolledAt, lastCount: s.lastCount, lastError: s.lastError,
              })),
            }
          : undefined,
        agent: viewer.userId && runtime.store.hasAgentToken
          ? {
              hasToken: Boolean(extra.agentToken) || await runtime.store.hasAgentToken(viewer.userId),
              newToken: extra.agentToken,
              mcpUrl: `${publicBaseUrl(c, runtime)}/mcp`,
              revoked: c.req.query('agent') === 'revoked',
            }
          : undefined,
      })
    );
  };

  app.get('/me', async (c) => {
    const viewer = await viewerFromRequest(c, runtime);
    if (viewer.tier === 'guest') return c.redirect('/login?returnTo=/me');
    return c.html(await renderProfile(c));
  });

  // Saved searches: follow a feed filter, get its new leads in Telegram or on a webhook.
  const subscriptionOwner = async (c: Context): Promise<{ userId: number; subscription?: SubscriptionRecord } | Response> => {
    const user = await currentUser(c, runtime);
    if (!user) return c.redirect('/login?returnTo=/me');
    const id = c.req.param('id');
    if (!id) return { userId: user.id };
    const subscription = await runtime.store.getSubscription?.(id);
    if (!subscription || subscription.userId !== user.id) return c.redirect('/me?subscriptions=not_found#subscriptions');
    return { userId: user.id, subscription };
  };

  /** The user behind `Authorization: Bearer mcp_…`; 'invalid' for a token that matches nobody. */
  const agentUser = async (c: Context): Promise<UserRecord | 'invalid' | undefined> => {
    const header = c.req.header('authorization') ?? '';
    const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    if (!token.startsWith('mcp_') || !runtime.store.getUserByAgentToken) return undefined;
    return (await runtime.store.getUserByAgentToken(createHash('sha256').update(token).digest('hex'))) ?? 'invalid';
  };

  app.post('/me/agent-token', rateLimit({ windowMs: 10 * 60_000, max: 5 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user || !runtime.store.setAgentToken) return c.redirect('/login?returnTo=/me');
    const token = `mcp_${randomBytes(32).toString('hex')}`;
    await runtime.store.setAgentToken(user.id, createHash('sha256').update(token).digest('hex'));
    // Shown once, in this response only: the token is not stored and not put in a URL.
    c.header('Cache-Control', 'no-store');
    if (c.req.header('accept')?.includes('application/json')) {
      const url = `${publicBaseUrl(c, runtime)}/mcp`;
      return c.json({ token, config: JSON.stringify({ mcpServers: { openradar: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2) });
    }
    return c.html(await renderProfile(c, { agentToken: token }));
  });

  app.post('/me/agent-token/delete', async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.redirect('/login?returnTo=/me');
    await runtime.store.deleteAgentToken?.(user.id);
    return c.redirect('/me?agent=revoked#agent');
  });

  app.post('/subscriptions', rateLimit({ windowMs: 60_000, max: 15, onLimit: (c) => c.redirect('/me?subscriptions=rate_limited#subscriptions') }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.redirect('/login?returnTo=/');
    if (!runtime.store.createSubscription || !runtime.store.listSubscriptions) return c.text('Subscriptions are not supported by this store', 501);
    const result = await createSubscriptionFor(runtime, user.id, savedFiltersFrom(await c.req.parseBody()));
    // A Telegram subscription without a linked chat never delivers. Rather than a redirect
    // that hides the link button behind another click, hand out the code right away and show
    // the «Open in Telegram» card on the profile the user lands on.
    if ((result.status === 'created' || result.status === 'exists') && !(await runtime.store.getTelegramChat?.(user.id))) {
      const code = await issueTelegramLinkCode(runtime, user.id);
      if (code) {
        c.header('Cache-Control', 'no-store');
        return c.html(await renderProfile(c, { telegramLinkCode: code, notice: result.status }));
      }
    }
    return c.redirect(`/me?subscriptions=${result.status}#subscriptions`);
  });

  app.post('/subscriptions/:id/delete', async (c) => {
    const owner = await subscriptionOwner(c);
    if (owner instanceof Response) return owner;
    await runtime.store.deleteSubscription?.(owner.subscription!.id, owner.userId);
    return c.redirect('/me?subscriptions=deleted#subscriptions');
  });

  app.post('/subscriptions/:id/pause', async (c) => {
    const owner = await subscriptionOwner(c);
    if (owner instanceof Response) return owner;
    const paused = !owner.subscription!.paused;
    // Resuming starts from now: a paused week is not sent in one burst.
    await runtime.store.updateSubscription?.(owner.subscription!.id, paused
      ? { paused }
      : { paused, failures: 0, lastError: undefined, cursorAt: new Date().toISOString() });
    return c.redirect(`/me?subscriptions=${paused ? 'paused' : 'resumed'}#subscriptions`);
  });

  app.post('/subscriptions/:id/channel', async (c) => {
    const owner = await subscriptionOwner(c);
    if (owner instanceof Response) return owner;
    const body = await c.req.parseBody();
    if (body.channel === 'telegram') {
      await runtime.store.updateSubscription?.(owner.subscription!.id, { channel: 'telegram', failures: 0, lastError: undefined });
      return c.redirect('/me?subscriptions=telegram#subscriptions');
    }
    const target = typeof body.target === 'string' ? body.target.trim() : '';
    try {
      const url = await assertSafeUrl(target);
      if (url.protocol !== 'https:') throw new Error('https only');
    } catch {
      return c.redirect('/me?subscriptions=bad_url#subscriptions');
    }
    await runtime.store.updateSubscription?.(owner.subscription!.id, {
      channel: 'webhook',
      target,
      // A new URL gets a new secret: the old receiver cannot verify the new one's messages.
      secret: owner.subscription!.target === target && owner.subscription!.secret ? owner.subscription!.secret : newWebhookSecret(),
      failures: 0,
      lastError: undefined,
    });
    return c.redirect('/me?subscriptions=webhook#subscriptions');
  });

  app.get('/me/telegram', (c) => c.redirect('/me#subscriptions'));

  app.post('/me/telegram', rateLimit({ windowMs: 60_000, max: 20, onLimit: (c) => c.redirect('/me?subscriptions=rate_limited#subscriptions') }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.redirect('/login?returnTo=/me');
    const code = await issueTelegramLinkCode(runtime, user.id);
    if (!code) return c.redirect('/me?subscriptions=no_bot#subscriptions');
    c.header('Cache-Control', 'no-store');
    return c.html(await renderProfile(c, { telegramLinkCode: code }));
  });

  // The version of the extension this server hands out, shown on /extension.
  const extensionVersion = (() => {
    for (const candidate of [path.resolve(process.cwd(), 'extension/manifest.json'), new URL('../../extension/manifest.json', import.meta.url)]) {
      try {
        return String(JSON.parse(fs.readFileSync(candidate, 'utf8')).version ?? '');
      } catch {}
    }
    return '';
  })();

  app.get('/extension', async (c) => {
    const lang = resolveLang(c);
    // Webhook sources are the operator's setup: guests on a public hub do not see them.
    const isAuthed = await isAdmin(c, runtime);
    let webhookSources: SourceRecord[] = [];
    if (isAuthed) {
      const allSources = await runtime.store.listSources();
      webhookSources = allSources.filter((s) => s.kind === 'webhook' && s.enabled);
    }
    return c.html(
      renderExtensionPage({
        version: VERSION,
        extensionVersion: extensionVersion || undefined,
        webhookSources,
        auth: await getAuthDisplay(c, runtime),
        lang,
        isAuthed,
      }),
    );
  });

  app.get('/extension/download', async (c) => {
    const candidates = [path.resolve(process.cwd(), 'extension.zip'), new URL('../../extension.zip', import.meta.url)];
    const zipPath = candidates.find((p) => fs.existsSync(p));
    try {
      if (zipPath) {
        const data = await fs.promises.readFile(zipPath);
        return new Response(data, {
          headers: {
            'content-type': 'application/zip',
            'content-disposition': 'attachment; filename="openradar-extension.zip"',
            'cache-control': 'public, max-age=300',
          },
        });
      }
    } catch {}
    return c.text('Extension archive not found', 404);
  });

  app.get('/submit', async (c) => {
    if (!await canRead(c, runtime)) return c.redirect('/login');
    const lang = resolveLang(c);
    const user = await currentUser(c, runtime);
    return c.html(
      renderSubmitPage({
        version: VERSION,
        auth: await getAuthDisplay(c, runtime),
        userHandle: user?.handle,
        githubEnabled: githubOAuthConfigured(runtime),
        lang,
      }),
    );
  });

  /** True when the signed-in viewer brought this lead through their web key. */
  const broughtBy = async (viewer: Viewer, leadId: string): Promise<boolean> => {
    const secret = webKeySecret(runtime);
    if (!viewer.userId || !secret) return false;
    const pubkey = webPubkey(secret, viewer.userId);
    return (await runtime.store.listObservations(leadId)).some((o) => o.pubkey === pubkey);
  };

  /** On a hub, what a signed-in person adds counts to their rating through their web key. */
  const creditWebUser = async (userId: number, outcome: { status: string; lead?: Lead }): Promise<void> => {
    const secret = webKeySecret(runtime);
    if (runtime.access.mode !== 'hub' || !secret || !outcome.lead || outcome.status === 'rejected') return;
    try {
      await recordWebObservation(runtime.store, secret, userId, outcome.lead, outcome.status !== 'duplicate');
    } catch (error) {
      runtime.logger.warn('web observation failed', { leadId: outcome.lead.id, error: String(error) });
    }
  };

  app.post('/submit', rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.redirect('/login');
    const body = await c.req.parseBody();
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    if (url) {
      if (!/^https?:\/\//i.test(url)) return c.redirect('/submit');
      try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();
        if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host.endsWith('.local') || host.includes('openradar.fun')) {
          return c.redirect('/submit');
        }
        if (parsed.pathname.includes('/resume/') || parsed.pathname.includes('/resumes/')) {
          return c.redirect('/submit');
        }
      } catch {
        return c.redirect('/submit');
      }
    }
    const rawType = typeof body.leadType === 'string' ? body.leadType.trim() : '';
    const type: LeadType = rawType === 'job' || rawType === 'gig' ? rawType : 'gig';
    const category = typeof body.category === 'string' && body.category.trim() ? body.category.trim() : undefined;
    const city = typeof body.city === 'string' ? body.city.trim() : undefined;
    const budget = asNumber(body.budget);
    const currency = typeof body.currency === 'string' && body.currency.trim() ? body.currency.trim() : 'RUB';
    const rawSkills = typeof body.skills === 'string' ? body.skills : '';
    const skills = rawSkills ? rawSkills.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean) : undefined;
    const isRemote = body.isRemote === 'false' ? false : true;

    if (!title && !text) return c.redirect('/submit');

    // Not the row personal Telegram sources file their posts under.
    const sources = (await runtime.store.listSources()).filter((s) => s.config.userTelegram !== true && !s.config.collector);
    let source =
      sources.find((s) => s.kind === 'webhook' && s.enabled) ??
      sources.find((s) => s.kind === 'webhook');
    if (!source) {
      source = await runtime.store.createSource({
        kind: 'webhook',
        title: 'Ручное добавление',
        config: {},
        enabled: true,
      });
    }

    const rawLead: RawLead = {
      sourceId: source.id,
      type,
      title: title || text,
      text: text || title,
      url: url || undefined,
      // Attribution always comes from the authenticated identity, never the form.
      author: user.handle,
      category,
      city,
      budget,
      currency,
      skills,
      isRemote,
      externalId: url ? `url:${url}` : `manual:${Date.now()}`,
      raw: body,
    };

    const outcome = await ingestRawLead(rawLead, source, deps(runtime));
    await creditWebUser(user.id, outcome);
    if (outcome.lead?.id) {
      return c.redirect(`/leads/${outcome.lead.id}`);
    }
    return c.redirect('/');
  });

  // How each source does by our own measure. Open to whoever may read the sources.
  const QUALITY_WINDOW_DAYS = 14;
  let qualityCache: { at: number; rows: Parameters<typeof renderSourceQualityPage>[0]['rows'] } | undefined;
  app.get('/sources/quality', rateLimit({ windowMs: 60_000, max: 30 }), async (c) => {
    if (!await canRead(c, runtime)) return c.redirect('/login');
    if (!qualityCache || Date.now() - qualityCache.at > 10 * 60_000) {
      const inputs = (await runtime.store.getSourceQuality?.(QUALITY_WINDOW_DAYS)) ?? new Map();
      const issues = (await runtime.store.reviewIssuesBySource?.()) ?? new Map<string, number>();
      const rows = (await runtime.store.listSources())
        .filter((source) => source.config.userTelegram !== true)
        .map((source) => {
          const input = inputs.get(source.id);
          return { id: source.id, title: source.title, enabled: source.enabled, input, issues: issues.get(source.id), quality: input ? scoreSource(input) : { score: null, grade: 'new' as const, parts: {} } };
        })
        .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.quality.score ?? 101) - (b.quality.score ?? 101));
      qualityCache = { at: Date.now(), rows };
    }
    return c.html(renderSourceQualityPage({ version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c), days: QUALITY_WINDOW_DAYS, rows: qualityCache.rows }));
  });

  // Every source's last poll, zero runs and silence in one table: the /research index counts a
  // day without a poll as zero, so silence has to be visible here as silence, not inferred.
  const HEALTH_PAGE_WINDOW_HOURS = 48;
  app.get('/sources/health', rateLimit({ windowMs: 60_000, max: 30 }), async (c) => {
    if (!await canRead(c, runtime)) return c.redirect('/login');
    const health = await cachedSourceHealth();
    return c.html(
      renderSourceHealthPage({
        version: VERSION,
        auth: await getAuthDisplay(c, runtime),
        lang: resolveLang(c),
        hours: HEALTH_PAGE_WINDOW_HOURS,
        rows: health.map((item) => ({
          id: item.source.id,
          title: item.source.title,
          kind: item.source.kind,
          enabled: item.source.enabled,
          state: sourceState(item),
          lastRunAt: item.lastRun?.startedAt,
          lastRunFound: item.lastRun?.found,
          lastRunInserted: item.lastRun?.inserted,
          lastRunError: item.lastRun?.error,
          runs24h: item.last24h.runs,
          errors24h: item.last24h.errors,
          inserted24h: item.last24h.inserted,
          found24h: item.last24h.found,
          failedInRow: item.failedInRow ?? (item.lastRun?.error ? 1 : 0),
          backoff: pollBackoffFactor(item),
          lastSuccessAt: lastSuccessAtOf(item),
          zeroHours: item.last24h.inserted === 0 ? HEALTH_PAGE_WINDOW_HOURS : 0,
        })),
      }),
    );
  });

  app.get('/sources', async (c) => {
    if (!await canRead(c, runtime)) return c.redirect('/login');
    const lang = resolveLang(c);
    const admin = await isAdmin(c, runtime);
    return c.html(
      renderSourcesPage({
        health: await cachedSourceHealth(),
        version: VERSION,
        auth: await getAuthDisplay(c, runtime),
        lang,
        isAdmin: admin,
      }),
    );
  });

  app.get('/sources/catalog', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    const existing = await runtime.store.listSources();
    const items = SOURCE_PRESETS.map((preset) => {
      const source = presetSource(preset, existing);
      return { preset, sourceId: source?.id, enabled: source?.enabled };
    });
    return c.html(renderSourceCatalogPage({ items, version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c) }));
  });

  app.post('/sources/catalog/:id', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);
    const preset = SOURCE_PRESETS.find((item) => item.id === c.req.param('id'));
    if (!preset) return c.redirect('/sources/catalog');
    const existing = presetSource(preset, await runtime.store.listSources());
    if (existing) return c.redirect(`/sources/${existing.id}`);
    const source = await runtime.store.createSource({ kind: preset.kind, title: preset.title, config: preset.config, enabled: true });
    void pollSource(source, { ...deps(runtime), sources: runtime.sources }).catch((error: unknown) =>
      runtime.logger.warn('first poll of a preset failed', { sourceId: source.id, error: String(error) }),
    );
    return c.redirect('/sources/catalog');
  });

  app.post('/sources/presets', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);
    const existing = await runtime.store.listSources();
    const created: SourceRecord[] = [];
    for (const preset of SOURCE_PRESETS) {
      if (presetSource(preset, existing)) continue;
      created.push(await runtime.store.createSource({
        kind: preset.kind,
        title: preset.title,
        config: preset.config,
        enabled: true,
      }));
    }
    // Poll the new sources right away instead of waiting for the next scheduler tick,
    // so a fresh node shows leads within seconds.
    void (async () => {
      for (const source of created) {
        try {
          await pollSource(source, { ...deps(runtime), sources: runtime.sources });
        } catch (error) {
          runtime.logger.warn('first poll of a preset failed', { sourceId: source.id, error: String(error) });
        }
      }
    })();
    return c.redirect('/sources');
  });

  app.get('/sources/new', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    const lang = resolveLang(c);
    return c.html(
      renderNewSourcePage({
        version: VERSION,
        kinds: runtime.sources.list().map((adapter) => adapter.kind),
        values: formValues({}),
        mode: 'create',
        action: '/sources',
        submitLabel: 'Создать источник',
        auth: await getAuthDisplay(c, runtime),
        lang,
      }),
    );
  });

  app.get('/sources/:id/edit', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    const lang = resolveLang(c);
    const source = await runtime.store.getSource(c.req.param('id'));
    if (!source) return c.html(renderNotFound(VERSION, lang), 404);
    return c.html(
      renderNewSourcePage({
        version: VERSION,
        kinds: runtime.sources.list().map((adapter) => adapter.kind),
        values: formValuesFromSource(source),
        mode: 'edit',
        action: `/sources/${source.id}`,
        submitLabel: 'Сохранить',
        sourceId: source.id,
        auth: await getAuthDisplay(c, runtime),
        lang,
      }),
    );
  });

  app.post('/sources', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);

    const body = (await c.req.parseBody()) as Record<string, unknown>;
    const values = formValues(body);
    const kind = values.kind as SourceKind;

    const fail = (error: string): Response =>
      c.html(
        renderNewSourcePage({
          version: VERSION,
          kinds: runtime.sources.list().map((adapter) => adapter.kind),
          values,
          error,
          mode: 'create',
          action: '/sources',
          submitLabel: 'Создать источник',
        }),
        400,
      );

    if (!runtime.sources.get(kind)) return fail('Неизвестный тип источника.');
    if (!values.title) return fail('Название источника обязательно.');

    const built = buildSourceConfig(kind, body);
    if (built.error) return fail(built.error);

    const created = await runtime.store.createSource({
      kind,
      title: values.title,
      config: built.config,
    });

    if (kind === 'webhook') {
      return c.html(
        renderSourceCreatedPage({
          version: VERSION,
          source: created,
          token: String(created.config.token ?? ''),
        }),
      );
    }

    return c.redirect(`/sources/${created.id}?created=1`);
  });

  app.post('/sources/:id', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);
    const source = await runtime.store.getSource(c.req.param('id'));
    if (!source) return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);

    const body = (await c.req.parseBody()) as Record<string, unknown>;
    const values = formValues(body);
    values.kind = source.kind;

    const fail = (error: string): Response =>
      c.html(
        renderNewSourcePage({
          version: VERSION,
          kinds: runtime.sources.list().map((adapter) => adapter.kind),
          values,
          error,
          mode: 'edit',
          action: `/sources/${source.id}`,
          submitLabel: 'Сохранить',
          sourceId: source.id,
        }),
        400,
      );

    if (!values.title) return fail('Название источника обязательно.');
    const built = buildSourceConfig(source.kind, body, source);
    if (built.error) return fail(built.error);

    await runtime.store.updateSource(source.id, {
      title: values.title,
      config: built.config,
    });
    return c.redirect(`/sources/${source.id}?updated=1`);
  });

  app.get('/sources/:id', async (c) => {
    if (!await canRead(c, runtime)) return c.redirect('/login');
    const lang = resolveLang(c);
    const source = await runtime.store.getSource(c.req.param('id'));
    if (!source) return c.html(renderNotFound(VERSION, lang), 404);
    const viewer = await viewerFromRequest(c, runtime);
    const allHealth = await cachedSourceHealth();
    const health = allHealth.find((item) => item.source.id === source.id) ?? {
      source,
      last24h: {
        found: 0,
        inserted: 0,
        duplicates: 0,
        rejected: 0,
        delivered: 0,
        errors: 0,
        runs: 0,
      },
      successRate: 0,
    };
    const [leads, runs] = await Promise.all([
      leadsFor(runtime, viewer, { sourceId: source.id, limit: 20 }),
      runtime.store.listRuns(20, source.id),
    ]);
    const admin = await isAdmin(c, runtime);
    return c.html(
      renderSourcePage({
        source,
        health,
        leads: leads.map((lead) => projectContacts(lead, viewer)),
        runs,
        version: VERSION,
        notice:
          c.req.query('created') === '1'
            ? 'Источник создан.'
            : c.req.query('updated') === '1'
              ? 'Изменения сохранены.'
              : undefined,
        auth: await getAuthDisplay(c, runtime),
        lang,
        isAdmin: admin,
        robots: admin ? robotsFor(source.id) : undefined,
      }),
    );
  });

  app.get('/leads/:id', async (c) => {
    if (!await canRead(c, runtime)) return c.redirect('/login');
    void refreshSalaryMedians();
    const lang = resolveLang(c);
    const viewer = await viewerFromRequest(c, runtime);
    const id = c.req.param('id');
    // A malformed id ("null", "undefined", an empty slot from a broken share) can never become a
    // lead. Answer 410 so crawlers drop the URL instead of re-fetching a 404 forever.
    if (!LEAD_ID_PATTERN.test(id)) {
      return c.html(renderNotFound(VERSION, lang, await getAuthDisplay(c, runtime)), 410);
    }
    // Guests without any session cookie share one cached render per card+language; everyone
    // else (members, admins, the lead's author) renders live, so tier content never mixes.
    const shareToken = c.req.query('r');
    // A signed link from a group digest opens the card at once; without one, guests keep the tier delay.
    const anonymous = viewer.tier === 'guest' && !getCookie(c, 'radar_session') && !shareToken;
    const renderCard = async (): Promise<string> => {
      const stored = await runtime.store.getLead(id);
      if (!stored) throw new LeadCardNotFound();
      // Whoever brought a lead, or a holder of its signed share link, sees it before the tier delay.
      if (!(isSharedLeadLink(stored, shareToken, runtime.env) || viewerCanSeeLead(viewer, stored, runtime.access) || await broughtBy(viewer, stored.id))) {
        const state = stored.state ?? 'active';
        if ((state !== 'active' && state !== 'closed') || stored.status === 'rejected') {
          throw new LeadCardGone();
        }
        throw new LeadCardNotFound();
      }
      const lead = projectContacts(stored, viewer);
      const source = await runtime.store.getSource(lead.sourceId);
      const user = await currentUser(c, runtime);
      const myVote = (user && runtime.store.getUserVote)
        ? await runtime.store.getUserVote(lead.id, user.id)
        : null;
      // Similar: same type and main skill, best of the last week; guests drop cards isIndexable would noindex.
      const similarSources = viewer.tier === 'guest'
        ? new Map((await runtime.store.listSources()).map((item) => [item.id, item]))
        : undefined;
      const similar = (await cachedSimilarLeads(viewer, lead))
        .filter((item) => item.id !== lead.id)
        .filter((item) => {
          if (!similarSources) return true;
          const itemSource = similarSources.get(item.sourceId);
          return isIndexable({
            ...item,
            sourceKind: itemSource?.kind,
            atsCompanies: atsCompaniesFromConfig(itemSource?.kind, itemSource?.config),
          }, runtime.env, runtime.access);
        })
        .slice(0, 6);
      const sightings = ((await runtime.store.listLeadSightings?.(lead.id)) ?? []).filter((s) => s.url !== lead.url);
      return renderLeadPage({
        similar,
        sightings,
        lead,
        source: source ?? undefined,
        version: VERSION,
        auth: await getAuthDisplay(c, runtime),
        lang,
        myVote: myVote ?? undefined,
        contactsHidden: !canSeeContacts(viewer),
        expired: isExpired(lead, runtime.env),
        indexEnv: runtime.env,
        access: runtime.access,
      });
    };
    try {
      const html = anonymous && leadCardTtlMs > 0
        ? await cachedLeadCard(`${id}:${lang}`, renderCard)
        : await renderCard();
      if (anonymous && leadCardTtlMs > 0) c.header('Cache-Control', `public, max-age=${runtime.env.RADAR_LEAD_CACHE_SEC}`);
      c.header('Vary', 'Cookie, Accept-Language');
      return c.html(html);
    } catch (err) {
      if (err instanceof LeadCardGone) {
        return c.html(renderNotFound(VERSION, lang, await getAuthDisplay(c, runtime)), 410);
      }
      if (err instanceof LeadCardNotFound) {
        return c.html(renderNotFound(VERSION, lang, await getAuthDisplay(c, runtime)), 404);
      }
      throw err;
    }
  });

  app.post('/leads/:id/status', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const rawStatus = typeof body.status === 'string' ? body.status : '';
    const validStatuses: LeadStatus[] = ['new', 'interesting', 'applied', 'in_work', 'rejected', 'delivered', 'failed'];
    if (validStatuses.includes(rawStatus as LeadStatus)) {
      await runtime.store.updateLeadStatus(id, rawStatus as LeadStatus);
      // Implicit positive community signal (+0.25 useful)
      if (['interesting', 'applied', 'in_work'].includes(rawStatus)) {
        await runtime.store.recordVote(id, 'useful', 0.25).catch(() => {});
      }
    }
    return c.redirect(`/leads/${id}`);
  });

  app.post('/leads/:id/feedback', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const feedback = typeof body.feedback === 'string' ? body.feedback : '';
    if (feedback === 'up') {
      await runtime.store.updateLeadStatus(id, 'interesting', undefined, 10);
    } else if (feedback === 'down') {
      await runtime.store.updateLeadStatus(id, 'rejected', undefined, -20);
    }
    return c.redirect(`/leads/${id}`);
  });

  app.post('/leads/:id/vote', rateLimit({ windowMs: 60_000, max: 30 }), async (c) => {
    const user = await currentUser(c, runtime);
    const contentType = c.req.header('content-type') || '';
    if (!user) {
      if (contentType.includes('application/json') || c.req.header('accept')?.includes('application/json')) {
        return c.json({ error: 'login_required' }, 401);
      }
      return c.redirect(`/leads/${c.req.param('id')}?login_required=1`);
    }
    const id = c.req.param('id') as string;
    let signal: string | undefined;
    if (contentType.includes('application/json')) {
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      signal = typeof body?.signal === 'string' ? body.signal : undefined;
    } else {
      const body = await c.req.parseBody();
      signal = typeof body.signal === 'string' ? body.signal : undefined;
    }
    const validSignals: VoteSignal[] = ['useful', 'junk', 'scam', 'closed'];
    if (!signal || !validSignals.includes(signal as VoteSignal)) {
      if (contentType.includes('application/json')) {
        return c.json({ error: 'invalid_signal', valid: validSignals }, 400);
      }
      return c.redirect(`/leads/${id}`);
    }

    try {
      const result = await runtime.store.recordUserVote?.(id, user.id, signal as VoteSignal);
      if (result) await recordWebSignal(runtime, id, user.id, result.myVote ?? null);
      if (!result) {
        return c.json({ error: 'votes_not_supported' }, 500);
      }
      if (contentType.includes('application/json') || c.req.header('accept')?.includes('application/json')) {
        return c.json({ ok: true, id, ...result });
      }
      return c.redirect(`/leads/${id}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('not found')) {
        if (contentType.includes('application/json')) {
          return c.json({ error: 'lead_not_found' }, 404);
        }
        return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);
      }
      throw err;
    }
  });

  app.patch('/api/leads/:id/status', async (c) => {
    if (!await isAdmin(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const status = typeof body?.status === 'string' ? (body.status as LeadStatus) : undefined;
    const scoreDelta = typeof body?.scoreDelta === 'number' ? body.scoreDelta : undefined;
    if (!status) return c.json({ error: 'status_required' }, 400);
    await runtime.store.updateLeadStatus(id, status, undefined, scoreDelta);
    // Implicit positive community signal (+0.25 useful) when moved to funnel without manual delta
    if (typeof scoreDelta !== 'number' && ['interesting', 'applied', 'in_work'].includes(status)) {
      await runtime.store.recordVote(id, 'useful', 0.25).catch(() => {});
    }
    return c.json({ ok: true, id, status });
  });

  app.post('/api/leads/:id/vote', rateLimit({ windowMs: 60_000, max: 30 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'login_required' }, 401);
    const id = c.req.param('id') as string;
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const signal = typeof body?.signal === 'string' ? body.signal : undefined;
    const validSignals: VoteSignal[] = ['useful', 'junk', 'scam', 'closed'];
    if (!signal || !validSignals.includes(signal as VoteSignal)) {
      return c.json({ error: 'invalid_signal', valid: validSignals }, 400);
    }

    try {
      const result = await runtime.store.recordUserVote?.(id, user.id, signal as VoteSignal);
      if (result) await recordWebSignal(runtime, id, user.id, result.myVote ?? null);
      if (!result) {
        return c.json({ error: 'votes_not_supported' }, 500);
      }
      return c.json({ ok: true, id, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('not found')) {
        return c.json({ error: 'lead_not_found' }, 404);
      }
      throw err;
    }
  });

  app.post('/sources/:id/toggle', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);
    const source = await runtime.store.getSource(c.req.param('id'));
    if (!source) return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);
    const nextEnabled = !source.enabled;
    // A hand at the switch clears the marks of the hygiene check, so that a source switched off
    // by hand is not switched back on by a trial poll. Named with undefined, both stores
    // remove the keys; on Postgres a config without them used to merge the old ones back.
    const nextConfig = { ...source.config, autoDisableReason: undefined, autoDisabledAt: undefined, autoDisableCheckedAt: undefined, autoDisableChecks: undefined };
    await runtime.store.updateSource(source.id, { enabled: nextEnabled, config: nextConfig });
    return c.redirect(`/sources/${source.id}`);
  });

  app.post('/api/sources/hygiene', async (c) => {
    if (!await isAdmin(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const summary = await runSourceHygiene(runtime.store);
    return c.json(summary);
  });

  app.post('/sources/:id/delete', async (c) => {
    if (!await isAdmin(c, runtime)) return c.redirect('/login');
    if (!sameOrigin(c)) return c.text('Forbidden', 403);
    const source = await runtime.store.getSource(c.req.param('id'));
    if (!source) return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);
    await runtime.store.deleteSource(source.id);
    return c.redirect('/sources');
  });

  app.get('/api/ping', (c) => {
    return c.json({ ok: true, version: VERSION, service: 'radar' });
  });

  app.get('/api/sources/health', async (c) => {
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const health = await cachedSourceHealth();
    return c.json(
      health.map((item) => ({
        ...item,
        state: sourceState(item),
        source: redactSource(item.source),
      })),
    );
  });

  app.get('/api/stats', async (c) => {
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    return c.json(await cachedStats());
  });

  app.get('/api/sources', async (c) => {
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const sources = await runtime.store.listSources();
    return c.json(sources.map(redactSource));
  });

  app.post('/api/sources', async (c) => {
    if (!await isAdmin(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return c.json({ error: 'invalid_json' }, 400);

    const kind = asString(body.kind) as SourceKind | undefined;
    if (!kind || !runtime.sources.get(kind)) {
      return c.json({ error: 'unknown_kind', available: runtime.sources.list().map((a) => a.kind) }, 400);
    }
    const title = asString(body.title);
    if (!title) return c.json({ error: 'title_required' }, 400);

    const config =
      body.config && typeof body.config === 'object' && !Array.isArray(body.config)
        ? (body.config as Record<string, unknown>)
        : {};
    const proxyError = invalidProxyUrl(config);
    if (proxyError) return c.json({ error: 'invalid_config', detail: proxyError }, 400);
    const created = await runtime.store.createSource({
      kind,
      title,
      config,
      enabled: body.enabled === false ? false : true,
    });
    return c.json(created, 201);
  });

  app.patch('/api/sources/:id', async (c) => {
    if (!await isAdmin(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return c.json({ error: 'invalid_json' }, 400);
    const existing = await runtime.store.getSource(c.req.param('id'));
    if (!existing) return c.json({ error: 'not_found' }, 404);
    let config: Record<string, unknown> | undefined;
    if (body.config && typeof body.config === 'object' && !Array.isArray(body.config)) {
      config = { ...body.config as Record<string, unknown> };
      // A masked value round-tripped from the redacted list must never overwrite the real secret.
      for (const [key, value] of Object.entries(config)) {
        if (value === '***' && existing.config[key] !== undefined) {
          config[key] = existing.config[key];
        }
      }
      const proxyError = invalidProxyUrl(config);
      if (proxyError) return c.json({ error: 'invalid_config', detail: proxyError }, 400);
    }
    const updated = await runtime.store.updateSource(existing.id, {
      title: asString(body.title),
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      config,
    });
    if (!updated) return c.json({ error: 'not_found' }, 404);
    return c.json(redactSource(updated));
  });

  app.delete('/api/sources/:id', async (c) => {
    if (!await isAdmin(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    return (await runtime.store.deleteSource(c.req.param('id')))
      ? c.json({ ok: true })
      : c.json({ error: 'not_found' }, 404);
  });

  // Market estimate for the browser extension: aggregates only, over leads a guest may
  // already see, so it reveals nothing the public feed does not.
  app.get('/api/market', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    c.header('Access-Control-Allow-Origin', '*');
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const title = (c.req.query('title') ?? '').trim().slice(0, 300);
    if (title.length < 3) return c.json({ error: 'title_required' }, 400);
    const rawType = c.req.query('type');
    const type: LeadType = rawType === 'gig' ? 'gig' : rawType === 'job' ? 'job' : /(?:лендинг|сайт|tilda|тильд|wordpress|битрикс|бот|парс|логотип|баннер|карточ\p{L}*\s+товар|монтаж|перевод|заказ)/iu.test(title) ? 'gig' : 'job';
    const skills = (c.req.query('skills') ?? '').split(',').map((s) => s.trim().slice(0, 40)).filter(Boolean).slice(0, 12);
    const now = new Date();
    const leads = await runtime.store.getLeadsForFeed({
      type,
      minBudgetUsd: 1,
      limit: 3000,
      createdAfter: new Date(now.getTime() - MARKET_WINDOW_MS).toISOString(),
      createdBefore: visibleBefore({ tier: 'guest' }, runtime.access, now),
    });
    c.header('Vary', 'Accept-Encoding');
    c.header('Cache-Control', 'public, max-age=600');
    return c.json(estimateMarket({ title, type, skills }, leads));
  });

  // Aggregate market insights over guest-visible leads (Epic #61 [F-05]):
  // trending skills, directions, workplace share, pay percentiles, and AI exposure.
  app.get('/api/insights', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    c.header('Access-Control-Allow-Origin', '*');
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const rawType = c.req.query('type')?.trim();
    const type: LeadType | undefined = rawType === 'job' || rawType === 'gig' ? rawType : undefined;
    const itOnly = c.req.query('it') === '1' || c.req.query('it') === 'true';
    const direction = c.req.query('direction')?.trim().slice(0, 40) || undefined;
    const days = Math.max(1, Math.min(Number(c.req.query('days') ?? 30) || 30, 90));
    const now = new Date();
    const leads = await runtime.store.getLeadsForFeed({
      type,
      skillsAny: itOnly ? [...IT_SKILLS] : undefined,
      directionsAny: direction ? [direction] : undefined,
      limit: 3000,
      createdAfter: new Date(now.getTime() - days * 86_400_000).toISOString(),
      createdBefore: visibleBefore({ tier: 'guest' }, runtime.access, now),
    });
    c.header('Cache-Control', 'public, max-age=600');
    c.header('Vary', 'Cookie');
    const insights = computeInsights(leads, days);
    if (resolveLang(c) === 'en') {
      const merged = new Map<string, number>();
      const total = insights.total_leads;
      for (const s of insights.trending_skills) {
        const enName = translateSkill(s.name, 'en');
        merged.set(enName, (merged.get(enName) ?? 0) + s.count);
      }
      insights.trending_skills = [...merged.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name, count]) => ({
          name,
          count,
          share_pct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
        }));
    }
    return c.json(insights);
  });

  // Public stories wall JSON (Epic #60 [C-03]).
  app.get('/api/stories', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    try {
      const raw = await import('node:fs/promises').then((m) => m.readFile(new URL('../../docs/stories.json', import.meta.url), 'utf8'));
      c.header('cache-control', 'public, max-age=300');
      return c.json(JSON.parse(raw));
    } catch {
      return c.json({ updated: new Date().toISOString(), count: 0, stories: [] });
    }
  });

  // Employer / company autocomplete over guest-visible employer pages (Epic #61 [F-06]).
  const handleCompaniesSuggest = async (c: Context) => {
    c.header('Access-Control-Allow-Origin', '*');
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const query = (c.req.query('q') ?? '').trim().slice(0, 80) || undefined;
    const limit = Math.max(1, Math.min(Number(c.req.query('limit') ?? 10) || 10, 50));
    const rows = (await runtime.store.listEmployers?.({ limit, minPosts: query ? 1 : 2, query })) ?? [];
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(
      rows.map((e) => ({
        key: e.key,
        name: e.name,
        active: e.active,
        lastAt: e.lastAt,
        url: employerPath(e.key),
      })),
    );
  };
  app.get('/api/companies/suggest', rateLimit({ windowMs: 60_000, max: 60 }), handleCompaniesSuggest);
  app.get('/api/employers/suggest', rateLimit({ windowMs: 60_000, max: 60 }), handleCompaniesSuggest);

  app.get('/api/leads', feedLimit, async (c) => {
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const limit = Math.max(1, Math.min(Number(c.req.query('limit') ?? 50) || 50, 500));
    const status = c.req.query('status') as LeadStatus | undefined;
    const rawType = c.req.query('type')?.trim();
    const type: LeadType | undefined = rawType === 'job' || rawType === 'gig' ? rawType : undefined;
    const sourceId = c.req.query('source') || undefined;
    const query = c.req.query('q')?.trim() || undefined;
    const rawWorkplace = c.req.query('workplace')?.trim();
    const workplaceType = rawWorkplace === 'remote' || rawWorkplace === 'hybrid' || rawWorkplace === 'onsite' ? rawWorkplace : undefined;
    const rawDirection = c.req.query('direction')?.trim();
    const directionsAny = rawDirection ? [rawDirection] : undefined;
    // The viewer's tier (delay, contacts) applies to the API just like the UI.
    const viewer = await viewerFromRequest(c, runtime);
    const anonymous = viewer.tier === 'guest' && !getCookie(c, 'radar_session');
    if (anonymous && runtime.env.RADAR_LEAD_CACHE_SEC > 0) {
      c.header('Cache-Control', `public, max-age=${runtime.env.RADAR_LEAD_CACHE_SEC}`);
      c.header('Vary', 'Accept-Encoding, Cookie, Authorization, X-Radar-Token');
    }
    const leads = await leadsFor(runtime, viewer, {
      limit, status, sourceId, query, type, workplaceType, directionsAny,
      ...filterOptions(parseFeedFilters(c)),
    });
    if (viewer.tier === 'admin') return c.json(leads);
    return c.json(leads.map((lead) => toPublicLead(projectContacts(lead, viewer))));
  });

  app.get('/api/leads/:id', feedLimit, async (c) => {
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const viewer = await viewerFromRequest(c, runtime);
    const stored = await runtime.store.getLead(c.req.param('id') as string);
    if (!stored || !(viewerCanSeeLead(viewer, stored, runtime.access) || await broughtBy(viewer, stored.id))) return c.json({ error: 'not_found' }, 404);
    const anonymous = viewer.tier === 'guest' && !getCookie(c, 'radar_session');
    if (anonymous && runtime.env.RADAR_LEAD_CACHE_SEC > 0) {
      c.header('Cache-Control', `public, max-age=${runtime.env.RADAR_LEAD_CACHE_SEC}`);
      c.header('Vary', 'Accept-Encoding, Cookie, Authorization, X-Radar-Token');
    }
    return c.json(viewer.tier === 'admin' ? stored : toPublicLead(projectContacts(stored, viewer)));
  });

  // Streamable HTTP without a server-sent stream: GET and DELETE answer 405, as the spec asks.
  app.on(['GET', 'DELETE'], '/mcp', (c) => c.body(null, 405, { allow: 'POST' }));

  app.post('/mcp', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    // MCP is a free machine interface over the same feed: same tier, same delay,
    // same contact rules as the HTTP API. A personal agent token makes the caller its user.
    const agent = await agentUser(c);
    if (agent === 'invalid') {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Unknown or revoked agent token' } }, 401);
    }
    if (!agent && !await canRead(c, runtime)) {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Unauthorized' } }, 401);
    }
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
    }
    const { handleMcpRequest, mcpUsageDetail } = await import('../mcp/server.ts');
    const viewer = agent ? await viewerForUser(runtime, agent.id) : await viewerFromRequest(c, runtime);
    // Agent analytics: every authorized JSON-RPC call counts; tools/call also names the tool.
    // Labels come from an allowlist of methods and tool names, never raw from the body.
    countUsage(runtime, usageDim({
      surface: 'mcp',
      detail: mcpUsageDetail(body),
      tier: agent ? 'token' : tierOf(viewer),
      ua: c.req.header('user-agent'),
      via: viaFrom(c),
    }));
    if (agent) countTokenDay(runtime, agent.id);
    const manageUrl = `${publicBaseUrl(c, runtime)}/me#subscriptions`;
    const resp = await handleMcpRequest(body as Parameters<typeof handleMcpRequest>[0], {
      subscriptions: agent
        ? {
            save: async (filters) => {
              const result = await createSubscriptionFor(runtime, agent.id, filters);
              if (!result.subscription) {
                return { error: result.status === 'limit' ? 'The user already has 20 saved searches' : 'Give at least one filter: query, skill, type, it, remote or budget' };
              }
              return {
                id: result.subscription.id,
                name: result.subscription.name,
                created: result.status === 'created',
                telegramLinked: Boolean(await runtime.store.getTelegramChat?.(agent.id)),
                manageUrl,
              };
            },
            list: async () => ({
              searches: ((await runtime.store.listSubscriptions?.(agent.id)) ?? []).map((s) => ({ id: s.id, name: s.name, channel: s.channel, paused: s.paused })),
              telegramLinked: Boolean(await runtime.store.getTelegramChat?.(agent.id)),
              manageUrl,
            }),
          }
        : undefined,
      listLeads: async (options) => (await leadsFor(runtime, viewer, options)).map((lead) => projectContacts(lead, viewer)),
      getLead: async (id) => {
        const lead = await runtime.store.getLead(id);
        return lead && viewerCanSeeLead(viewer, lead, runtime.access) ? projectContacts(lead, viewer) : null;
      },
      searchXRay: runtime.keenable
        ? (target, opts) => runLiveXRay(target, runtime.keenable, { ...opts, cache: xrayCache })
        : undefined,
      submitLead: async (args) => {
        if (!agent) {
          throw new Error('Submitting leads via MCP requires a personal agent token (Authorization: Bearer mcp_...)');
        }
        const outcome = await submitForUser(agent, args as Record<string, unknown>);
        return {
          ok: outcome.status === 200 && Boolean(outcome.json.ok),
          id: (outcome.json.leadId as string) ?? undefined,
          status: String(outcome.json.status ?? ''),
        };
      },
      voteLead: async (id, verdict) => {
        if (!agent) {
          throw new Error('Voting via MCP requires a personal agent token (Authorization: Bearer mcp_...)');
        }
        const result = await runtime.store.recordUserVote?.(id, agent.id, verdict as VoteSignal);
        if (result) await recordWebSignal(runtime, id, agent.id, result.myVote ?? null);
        return { ok: Boolean(result), myVote: result?.myVote ?? undefined };
      },
      getResearchReport: async (options) => {
        if (options?.period && /^\d{4}-\d{2}$/.test(options.period)) {
          const snap = await monthSnapshot(runtime.store, options.period);
          if (!snap) return { error: `No snapshot found for period ${options.period}` };
          return options?.role ? (snap.jobs.roles.find((r) => r.slug === options.role) ?? { error: `Role ${options.role} not found` }) : snap;
        }
        const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
        if (options?.role) {
          return report.jobs.roles.find((r) => r.slug === options.role) ?? { error: `Role ${options.role} not found` };
        }
        if (options?.section === 'econometrics') {
          return { period: report.period, totals: report.totals, econometrics: report.jobs.econometrics, scientific: report.jobs.scientific, crossMarket: report.jobs.crossMarket };
        }
        if (options?.section === 'gigs') {
          return { period: report.period, totals: report.totals, gigs: report.gigs, cartaCapital: report.cartaCapital, editorialInsight: report.editorialInsight, taskTransformation: report.taskTransformation };
        }
        return report;
      },
      getResearchIndex: async (options) => {
        const idx = await openradarIndex(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
        if (options?.scope === 'intl') return { version: idx.version, updatedAt: idx.updatedAt, base: idx.base, intl: idx.intl };
        if (options?.scope === 'ru') {
          const { intl: _intl, ...ruOnly } = idx;
          return ruOnly;
        }
        return idx;
      },
    }, {
      // Write confirmations are bound to the caller: another caller cannot confirm this token.
      identity: agent ? `agent:${agent.id}` : viewer.userId !== undefined ? `user:${viewer.userId}` : viewer.pubkey ? `key:${viewer.pubkey}` : 'guest',
    });
    if (resp === null) return c.body(null, 202);
    return c.json(resp);
  });

  app.delete('/api/leads/:id', async (c) => {
    if (!await isAdmin(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const id = c.req.param('id');
    const deleted = runtime.store.deleteLead ? await runtime.store.deleteLead(id) : false;
    if (!deleted) return c.json({ error: 'not_found' }, 404);
    // Drop the id from the in-memory similar index; retention cleanup self-heals via the 7-day prune.
    emitLeadDeleted(id);
    return c.json({ ok: true, deleted: id });
  });

  app.get('/api/runs', async (c) => {
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    return c.json(await runtime.store.listRuns(Number(c.req.query('limit') ?? 20) || 20));
  });

  app.post('/api/poll', async (c) => {
    if (!await isAdmin(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const summaries = await pollAll({
      ...deps(runtime),
      sources: runtime.sources,
    });
    return c.json({ summaries });
  });

  app.post('/api/sources/:id/poll', async (c) => {
    if (!await isAdmin(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const source = await runtime.store.getSource(c.req.param('id'));
    if (!source) return c.json({ error: 'not_found' }, 404);
    if (source.config.userTelegram === true) {
      const tgDeps = userTelegramDeps(runtime);
      if (tgDeps) {
        const round = await pollUserTelegramSources(tgDeps);
        return c.json({
          sourceId: source.id,
          sourceTitle: source.title,
          found: round.found,
          inserted: round.inserted,
          rejected: Math.max(0, round.found - round.inserted),
          delivered: round.inserted,
          duplicates: 0,
          failed: round.failed,
          durationMs: 0,
        });
      }
    }
    const summary = await pollSource(source, {
      ...deps(runtime),
      sources: runtime.sources,
    });
    return c.json(summary);
  });

  app.post('/api/ingest/:sourceId', rateLimit({ windowMs: 60_000, max: 120 }), async (c) => {
    const source = await runtime.store.getSource(c.req.param('sourceId') as string);
    if (!source) return c.json({ error: 'not_found' }, 404);

    const sourceToken =
      typeof source.config.token === 'string' ? source.config.token : undefined;
    const provided = c.req.header('x-radar-token');
    const allowed =
      (await isAdmin(c, runtime)) || Boolean(sourceToken && safeEqual(provided, sourceToken));
    if (!allowed) return c.json({ error: 'unauthorized' }, 401);

    const body = (await c.req.json().catch(() => null)) as
      | Record<string, unknown>
      | Array<Record<string, unknown>>
      | null;
    if (!body) return c.json({ error: 'invalid_json' }, 400);

    const items = Array.isArray(body)
      ? body
      : Array.isArray((body as Record<string, unknown>).items)
        ? ((body as Record<string, unknown>).items as Array<Record<string, unknown>>)
        : [body as Record<string, unknown>];

    if (items.length === 0) return c.json({ error: 'no_items' }, 400);
    if (items.length > 100) return c.json({ error: 'too_many_items' }, 400);

    const outcomes = [];
    for (const item of items) {
      const raw = toRawLead(item, source.id);
      if (!raw) {
        outcomes.push({ status: 'rejected', reasons: ['missing_text'] });
        continue;
      }
      outcomes.push(await ingestRawLead(raw, source, deps(runtime)));
    }
    return c.json({ sourceId: source.id, accepted: outcomes.length, outcomes });
  });

  // X-Ray decision-maker search: deterministic dorks always, plus opt-in live Keenable lookup (?live=1).
  app.get('/api/xray', rateLimit({ windowMs: 60_000, max: 30 }), async (c) => {
    const company = (c.req.query('company') ?? '').trim();
    if (!company) return c.json({ error: 'company_required' }, 400);
    const role = (c.req.query('role') ?? '').trim() || undefined;
    const skillsRaw = (c.req.query('skills') ?? '').trim();
    const skills = skillsRaw ? skillsRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const liveParam = (c.req.query('live') ?? '').trim().toLowerCase();
    const wantLive = liveParam === '1' || liveParam === 'true' || liveParam === 'yes';

    if (wantLive) {
      const validPlatforms = new Set<XRayPlatform>(['linkedin', 'telegram', 'habr', 'github', 'team']);
      const platformsRaw = (c.req.query('platforms') ?? '').trim();
      const platforms = platformsRaw
        ? platformsRaw.split(',').map((p) => p.trim()).filter((p): p is XRayPlatform => validPlatforms.has(p as XRayPlatform))
        : undefined;
      const result = await runLiveXRay(
        { company, role, skills },
        runtime.keenable,
        { platforms: platforms?.length ? platforms : undefined, cache: xrayCache },
      );
      if (!result.cleanCompany) return c.json({ error: 'invalid_company' }, 400);
      return c.json(result);
    }

    const result = buildXRayResult({ company, role, skills });
    if (!result.cleanCompany) return c.json({ error: 'invalid_company' }, 400);
    return c.json(result);
  });

  // Keenable Live Monitors webhook receiver (Standard Webhooks HMAC-SHA256 verification).
  app.post('/api/webhooks/keenable/:sourceId', rateLimit({ windowMs: 60_000, max: 120 }), async (c) => {
    const source = await runtime.store.getSource(c.req.param('sourceId') as string);
    if (!source) return c.json({ error: 'not_found' }, 404);

    const secret =
      (typeof source.config.webhookSecret === 'string' && source.config.webhookSecret.trim()) ||
      runtime.env.KEENABLE_WEBHOOK_SECRET?.trim() ||
      '';
    if (!secret) {
      return c.json({ error: 'webhook_secret_not_configured' }, 503);
    }

    const rawBody = Buffer.from(await c.req.arrayBuffer());
    const webhookId = c.req.header('webhook-id') ?? '';
    const webhookTimestamp = c.req.header('webhook-timestamp') ?? '';
    const webhookSignature = c.req.header('webhook-signature') ?? '';

    const sig = verifyKeenableWebhookSignature(
      rawBody,
      { id: webhookId, timestamp: webhookTimestamp, signature: webhookSignature },
      secret,
    );
    if (!sig.ok) {
      runtime.logger.warn('keenable webhook rejected', { sourceId: source.id, reason: sig.reason });
      return c.json({ error: 'invalid_signature', reason: sig.reason }, 400);
    }

    if (keenableWebhookDedupe.hasOrRecord(webhookId)) {
      return c.json({ ok: true, duplicateEvent: true, eventId: webhookId });
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }

    const defaultType =
      source.config.leadType === 'gig' ? 'gig' : source.config.leadType === 'job' ? 'job' : undefined;
    const delivery = parseKeenableWebhookEvent(parsedJson, source.id, { defaultType });
    if (!delivery) return c.json({ error: 'invalid_event' }, 400);

    if (delivery.eventType !== 'monitor.delivered') {
      runtime.logger.info('keenable monitor lifecycle event', {
        sourceId: source.id,
        type: delivery.eventType,
        monitorId: delivery.monitorId,
        pausedReason: delivery.pausedReason,
      });
      return c.json({ ok: true, ignored: delivery.eventType, monitorId: delivery.monitorId });
    }

    const outcomes: Array<{ status: string; leadId?: string; reasons: string[] }> = [];
    for (const rawLead of delivery.leads) {
      const outcome = await ingestRawLead(rawLead, source, deps(runtime));
      outcomes.push({ status: outcome.status, leadId: outcome.lead?.id, reasons: outcome.reasons ?? [] });
    }
    const count = (status: string) => outcomes.filter((o) => o.status === status).length;
    return c.json({
      ok: true,
      sourceId: source.id,
      eventId: delivery.eventId ?? webhookId,
      monitorId: delivery.monitorId,
      deliveryId: delivery.deliveryId,
      received: delivery.leads.length,
      accepted: outcomes.length - count('duplicate') - count('rejected'),
      duplicate: count('duplicate'),
      rejected: count('rejected'),
    });
  });

  // radar/2 observations (docs/PROTOCOL.md): JSON array, {"observations": [...]} or NDJSON.
  app.post('/api/v2/ingest/:sourceId', rateLimit({ windowMs: 60_000, max: 120 }), async (c) => {
    const source = await runtime.store.getSource(c.req.param('sourceId') as string);
    if (!source) return c.json({ error: 'not_found' }, 404);
    const sourceToken = typeof source.config.token === 'string' ? source.config.token : undefined;
    const provided = c.req.header('x-radar-token');
    const allowed = (await isAdmin(c, runtime)) || Boolean(sourceToken && safeEqual(provided, sourceToken));
    if (!allowed) return c.json({ error: 'unauthorized' }, 401);

    const length = Number(c.req.header('content-length') ?? 0);
    if (length > MAX_V2_INGEST_BYTES) return c.json({ error: 'payload_too_large' }, 413);
    const bodyText = await c.req.text();
    if (bodyText.length > MAX_V2_INGEST_BYTES) return c.json({ error: 'payload_too_large' }, 413);

    const items = parseObservationBody(bodyText, c.req.header('content-type'));
    if (!items) return c.json({ error: 'invalid_json' }, 400);
    if (items.length === 0) return c.json({ error: 'no_items' }, 400);
    if (items.length > MAX_V2_INGEST_ITEMS) return c.json({ error: 'too_many_items', max: MAX_V2_INGEST_ITEMS }, 400);

    const outcomes: Array<{ status: string; leadId?: string; reasons: string[] }> = [];
    for (const item of items) {
      const parsed = parseObservation(item);
      if (!parsed.ok || !parsed.observation) {
        outcomes.push({ status: 'rejected', reasons: [`invalid:${parsed.error}`] });
        continue;
      }
      const result = await ingestRawLead(observationToRawLead(parsed.observation, source.id), source, deps(runtime));
      outcomes.push({ status: result.status, leadId: result.lead?.id, reasons: result.reasons ?? [] });
    }
    const count = (status: string) => outcomes.filter((o) => o.status === status).length;
    const duplicate = count('duplicate');
    const rejected = count('rejected');
    return c.json({
      sourceId: source.id,
      received: items.length,
      accepted: outcomes.length - duplicate - rejected,
      duplicate,
      rejected,
      outcomes,
    });
  });

  // The server fetches a URL the caller chose: only someone who can submit a lead may ask.
  app.post('/api/preview', rateLimit({ windowMs: 10 * 60_000, max: 20 }), async (c) => {
    if (!(await currentUser(c, runtime)) && !(await isAdmin(c, runtime))) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const url = asString(body?.url);
    if (!url) return c.json({ error: 'url_required' }, 400);

    const valid = validateSubmissionUrl(url);
    if (!valid.valid) return c.json({ error: valid.error || 'invalid_url' }, 400);

    try {
      // fetchSafeHttp resolves DNS and blocks private/metadata IPs on every redirect hop
      const html = await fetchSafeHttp(url, {
        timeoutMs: 10_000,
        userAgent: runtime.env.RADAR_USER_AGENT,
        fetchImpl: runtime.fetchImpl,
      });
      const preview = extractPreviewFromHtml(html, url);
      return c.json({ ok: true, preview });
    } catch (err) {
      // The reason stays in the log: it can name internal addresses.
      const message = err instanceof Error ? err.message : String(err);
      const blocked = message.startsWith('Blocked');
      runtime.logger.warn(blocked ? 'preview refused an internal address' : 'preview failed', {
        url,
        ip: c.req.header('x-real-ip') ?? c.req.header('x-forwarded-for'),
        error: message,
      });
      return c.json({ error: blocked ? 'blocked_url' : 'preview_failed' }, blocked ? 400 : 502);
    }
  });

  // A lead added by a signed-in person: from the site (/api/submit) or the extension (/api/ext/submit).
  const submitForUser = async (
    user: UserRecord,
    body: Record<string, unknown>,
  ): Promise<{ status: 200 | 400; json: Record<string, unknown> }> => {

    const title = asString(body.title);
    const text = asString(body.text);
    if (!title && !text) return { status: 400, json: { error: 'title_or_text_required' } };

    const url = asString(body.url);
    if (url) {
      if (!/^https?:\/\//i.test(url)) {
        return { status: 400, json: { error: 'invalid_url_protocol' } };
      }
      try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();
        if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host.endsWith('.local')) {
          return { status: 400, json: { error: 'invalid_url_host' } };
        }
        if (host.includes('openradar.fun')) {
          return { status: 400, json: { error: 'internal_url_not_allowed' } };
        }
        if (parsed.pathname.includes('/resume/') || parsed.pathname.includes('/resumes/')) {
          return { status: 400, json: { error: 'resume_urls_not_allowed' } };
        }
      } catch {
        return { status: 400, json: { error: 'malformed_url' } };
      }
    }
    const rawType = asString(body.type);
    const type: LeadType = rawType === 'job' || rawType === 'gig' ? rawType : 'gig';

    // Not the row personal Telegram sources file their posts under.
    const sources = (await runtime.store.listSources()).filter((s) => s.config.userTelegram !== true);
    let source =
      sources.find((s) => s.kind === 'webhook' && s.enabled) ??
      sources.find((s) => s.kind === 'webhook');
    if (!source) {
      source = await runtime.store.createSource({
        kind: 'webhook',
        title: 'Ручное добавление',
        config: {},
        enabled: true,
      });
    }

    const rawLead: RawLead = {
      sourceId: source.id,
      type,
      title: title ?? text ?? '',
      text: text ?? title ?? '',
      url,
      // Attribution always comes from the authenticated identity, whatever the body sends.
      author: user.handle,
      category: asString(body.category),
      city: asString(body.city),
      budget: asNumber(body.budget),
      currency: asString(body.currency),
      skills: Array.isArray(body.skills)
        ? (body.skills as string[]).map((s) => String(s).trim()).filter(Boolean)
        : typeof body.skills === 'string'
        ? (body.skills as string).split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)
        : undefined,
      // An order is remote unless it says otherwise; a vacancy has to say so.
      isRemote: typeof body.isRemote === 'boolean' ? body.isRemote : (remoteFromText(`${title ?? ''}\n${text ?? ''}`) ?? type === 'gig'),
      externalId: url ? `url:${url}` : `manual:${Date.now()}`,
      raw: body,
    };

    const outcome = await ingestRawLead(rawLead, source, deps(runtime));
    await creditWebUser(user.id, outcome);
    return {
      status: 200,
      json: {
        ok: outcome.status === 'inserted' || outcome.status === 'duplicate' || outcome.status === 'delivered',
        status: outcome.status,
        lead: outcome.lead,
        leadId: outcome.lead?.id,
        reasons: outcome.reasons,
      },
    };
  };

  app.post('/api/submit', rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'login_required' }, 401);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return c.json({ error: 'invalid_json' }, 400);
    const result = await submitForUser(user, body);
    return c.json(result.json, result.status);
  });

  // Browser extension sign-in. The extension opens /extension/connect with chrome.identity;
  // after GitHub sign-in and consent the token goes back to its chromiumapp.org redirect.
  // Either the chrome.identity window (chromiumapp.org) or, where that API is missing, the
  // extension's own connected.html opened in a tab. Both reach only the extension itself.
  const EXTENSION_REDIRECT_RE = /^(?:https:\/\/[a-p]{32}\.chromiumapp\.org\/[\w./-]*|chrome-extension:\/\/[a-p]{32}\/connected\.html)$/;
  const extensionUser = async (c: Context): Promise<{ user: UserRecord; hash: string } | null> => {
    const header = c.req.header('authorization') ?? '';
    const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    if (!token.startsWith('ext_') || !runtime.store.getUserByExtensionToken) return null;
    const hash = createHash('sha256').update(token).digest('hex');
    const user = await runtime.store.getUserByExtensionToken(hash);
    return user ? { user, hash } : null;
  };
  const extensionCors = (c: Context): void => {
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Access-Control-Allow-Headers', 'authorization, content-type');
    c.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  };

  // The flow nonce binds the token handoff to the popup that started it: without
  // it any page could open connected.html and replace the stored account.
  const EXTENSION_STATE_RE = /^[0-9a-f-]{36}$/i;
  app.get('/extension/connect', async (c) => {
    const redirectUri = c.req.query('redirect_uri') ?? '';
    if (!EXTENSION_REDIRECT_RE.test(redirectUri)) return c.text('Bad redirect_uri', 400);
    let state = c.req.query('state') ?? '';
    if (!state && redirectUri.startsWith('chrome-extension://')) {
      state = randomUUID();
    }
    if (!EXTENSION_STATE_RE.test(state)) return c.text('Bad state', 400);
    if (!githubOAuthConfigured(runtime) || !runtime.store.saveExtensionToken) return c.text('GitHub sign-in is not configured on this server', 501);
    const user = await currentUser(c, runtime);
    if (!user) {
      const back = `/extension/connect?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;
      return c.redirect(`/auth/github?returnTo=${encodeURIComponent(back)}`);
    }
    return c.html(renderExtensionConnectPage({ version: VERSION, lang: resolveLang(c), auth: await getAuthDisplay(c, runtime), handle: user.handle, redirectUri, state }));
  });

  app.post('/extension/connect', rateLimit({ windowMs: 10 * 60_000, max: 10 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user || !runtime.store.saveExtensionToken) return c.redirect('/login');
    const form = await c.req.parseBody();
    const redirectUri = typeof form.redirect_uri === 'string' ? form.redirect_uri : '';
    if (!EXTENSION_REDIRECT_RE.test(redirectUri)) return c.text('Bad redirect_uri', 400);
    const state = typeof form.state === 'string' ? form.state : '';
    if (!EXTENSION_STATE_RE.test(state)) return c.text('Bad state', 400);
    const token = `ext_${randomBytes(32).toString('hex')}`;
    await runtime.store.saveExtensionToken(createHash('sha256').update(token).digest('hex'), user.id);
    const fragment = new URLSearchParams({ token, handle: user.handle, base: publicBaseUrl(c, runtime), state });
    return c.redirect(`${redirectUri}#${fragment.toString()}`);
  });

  app.options('/api/ext/*', (c) => {
    extensionCors(c);
    return c.body(null, 204);
  });

  // The extension compares this with its own version and offers the update.
  app.get('/api/ext/version', (c) => {
    extensionCors(c);
    c.header('cache-control', 'public, max-age=3600');
    return c.json({ version: extensionVersion || null, url: `${publicBaseUrl(c, runtime)}/extension` });
  });

  app.get('/api/ext/me', async (c) => {
    extensionCors(c);
    const auth = await extensionUser(c);
    if (!auth) return c.json({ error: 'unauthorized' }, 401);
    return c.json({ handle: auth.user.handle, collector: isGitHubAdmin(auth.user, runtime) });
  });

  app.post('/api/ext/submit', rateLimit({ windowMs: 10 * 60_000, max: 60 }), async (c) => {
    extensionCors(c);
    const auth = await extensionUser(c);
    if (!auth) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return c.json({ error: 'invalid_json' }, 400);
    // Leads from the extension are signed by the connected GitHub account, whatever it sends.
    delete body.author;
    const result = await submitForUser(auth.user, body);
    return c.json(result.json, result.status);
  });

  // Orders the owner's browser read on boards behind a login. Only admins: these posts
  // stand under the board's name, so a stranger's could not be told from real ones.
  // Vacancies of career sites the hub cannot read: drawn in a browser or closed to servers.
  app.post('/api/ext/vacancies', rateLimit({ windowMs: 10 * 60_000, max: 120 }), async (c) => {
    extensionCors(c);
    const auth = await extensionUser(c);
    if (!auth) return c.json({ error: 'unauthorized' }, 401);
    if (!isGitHubAdmin(auth.user, runtime)) return c.json({ error: 'forbidden' }, 403);
    const body = (await c.req.json().catch(() => null)) as { site?: unknown; vacancies?: unknown } | null;
    const site = body?.site as CollectorSite;
    if (!body || typeof site !== 'string' || !Object.hasOwn(COLLECTOR_SITES, site) || !Array.isArray(body.vacancies)) return c.json({ error: 'invalid_request' }, 400);
    const title = `${COLLECTOR_SITES[site].company} — Вакансии (из браузера)`;
    const source = (await runtime.store.listSources()).find((s) => s.config.collectorSite === site)
      ?? await runtime.store.createSource({ kind: 'webhook', title, enabled: false, config: { collectorSite: site, company: COLLECTOR_SITES[site].company } });
    const summary = { found: 0, inserted: 0, duplicates: 0, rejected: 0, skipped: 0 };
    for (const page of body.vacancies.slice(0, 20)) {
      const raw = page && typeof page === 'object' ? collectedVacancyToRaw(site, source.id, page as Record<string, unknown>) : undefined;
      if (!raw) {
        summary.skipped++;
        continue;
      }
      summary.found++;
      const outcome = await ingestRawLead(raw, source, deps(runtime));
      if (outcome.status === 'inserted' || outcome.status === 'delivered') summary.inserted++;
      else if (outcome.status === 'duplicate') summary.duplicates++;
      else summary.rejected++;
    }
    return c.json(summary);
  });

  app.post('/api/ext/orders', rateLimit({ windowMs: 10 * 60_000, max: 120 }), async (c) => {
    extensionCors(c);
    const auth = await extensionUser(c);
    if (!auth) return c.json({ error: 'unauthorized' }, 401);
    if (!isGitHubAdmin(auth.user, runtime)) return c.json({ error: 'forbidden' }, 403);
    const body = (await c.req.json().catch(() => null)) as { platform?: unknown; orders?: unknown } | null;
    const platform = body?.platform as CollectorPlatform;
    if (!body || typeof platform !== 'string' || !Object.hasOwn(COLLECTOR_PLATFORMS, platform) || !Array.isArray(body.orders)) return c.json({ error: 'invalid_body' }, 400);
    const { title } = COLLECTOR_PLATFORMS[platform];
    const source = (await runtime.store.listSources()).find((s) => s.config.collector === platform)
      ?? await runtime.store.createSource({ kind: 'webhook', title, enabled: false, config: { collector: platform } });
    const summary = { found: 0, inserted: 0, duplicates: 0, rejected: 0, skipped: 0 };
    for (const order of body.orders.slice(0, COLLECTOR_MAX_ORDERS)) {
      const raw = order && typeof order === 'object' ? collectedOrderToRaw(platform, source.id, order as Record<string, unknown>) : undefined;
      if (!raw) {
        summary.skipped++;
        continue;
      }
      summary.found++;
      const outcome = await ingestRawLead(raw, source, deps(runtime));
      if (outcome.status === 'inserted' || outcome.status === 'delivered') summary.inserted++;
      else if (outcome.status === 'duplicate') summary.duplicates++;
      else summary.rejected++;
    }
    return c.json(summary);
  });

  app.delete('/api/ext/token', async (c) => {
    extensionCors(c);
    const auth = await extensionUser(c);
    if (auth) await runtime.store.deleteExtensionToken?.(auth.hash);
    return c.json({ ok: true });
  });

  // User-connected Telegram accounts (MTProto QR authentication & personal sources).
  // Off unless RADAR_USER_TELEGRAM: nothing reads these sessions yet, and a stored session is
  // full access to someone's account. Only when on is RADAR_WEB_KEY_SECRET required.
  let tgAuth: TelegramAuthService | undefined;
  const tgAuthService = (): TelegramAuthService => {
    tgAuth ??= new TelegramAuthService({ store: runtime.store, masterSecret: runtime.env.RADAR_WEB_KEY_SECRET });
    return tgAuth;
  };
  const userTelegramOff = async (c: Context, next: Next) => {
    if (!runtime.env.RADAR_USER_TELEGRAM) return c.json({ error: 'not_found' }, 404);
    await next();
  };
  app.use('/api/tg/*', userTelegramOff);
  app.use('/api/user-sources', userTelegramOff);
  app.use('/api/user-sources/*', userTelegramOff);

  app.post('/api/tg/auth/start', rateLimit({ windowMs: 60_000, max: 10 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    try {
      const result = await tgAuthService().startAuth(user.id);
      return c.json(result);
    } catch (err) {
      console.error('[tg-auth] start failed:', err instanceof Error ? err.message : err);
      return c.json({ error: 'telegram_auth_unavailable' }, 503);
    }
  });

  app.get('/api/tg/auth/status/:authSessionId', async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const authSessionId = c.req.param('authSessionId');
    const status = tgAuthService().getAuthStatus(authSessionId, user.id);
    if (!status) return c.json({ error: 'session_not_found' }, 404);
    return c.json(status);
  });

  // The QR of a running login as an image; the code inside changes every half minute.
  app.get('/api/tg/auth/qr/:authSessionId', async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const status = tgAuthService().getAuthStatus(c.req.param('authSessionId'), user.id);
    if (!status?.qrUrl) return c.json({ error: 'session_not_found' }, 404);
    c.header('Cache-Control', 'no-store');
    return c.body(renderSVG(status.qrUrl, { border: 2 }), 200, { 'Content-Type': 'image/svg+xml' });
  });

  app.post('/api/tg/auth/password', rateLimit({ windowMs: 60_000, max: 10 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => null)) as { authSessionId?: string; password?: string } | null;
    if (!body?.authSessionId || !body?.password) return c.json({ error: 'invalid_request' }, 400);
    try {
      await tgAuthService().submitPassword(body.authSessionId, user.id, body.password);
      return c.json({ ok: true });
    } catch {
      return c.json({ error: 'not_waiting_for_password' }, 400);
    }
  });

  app.post('/api/tg/auth/cancel', async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => null)) as { authSessionId?: string } | null;
    if (!body?.authSessionId) return c.json({ error: 'invalid_request' }, 400);
    await tgAuthService().cancelAuth(body.authSessionId, user.id);
    return c.json({ ok: true });
  });

  app.get('/api/tg/accounts', async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const accounts = (await runtime.store.listTelegramAccounts?.(user.id)) ?? [];
    return c.json({
      accounts: accounts.map((a) => ({
        id: a.id,
        tgUserId: a.tgUserId,
        tgUsername: a.tgUsername,
        displayName: a.displayName,
        status: a.status,
        lastPolledAt: a.lastPolledAt,
        createdAt: a.createdAt,
      })),
    });
  });

  app.delete('/api/tg/accounts/:id', async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const id = c.req.param('id');
    // Log the session out at Telegram first; a failed revoke does not keep the row.
    const revoked = await tgAuthService().revokeAccount(id, user.id);
    const deleted = (await runtime.store.deleteTelegramAccount?.(id, user.id)) ?? false;
    return c.json({ ok: deleted, revoked });
  });

  const accountFoldersCache = new Map<string, { at: number; folders: TelegramFolderSummary[] }>();
  const FOLDERS_CACHE_TTL_MS = 5 * 60_000;

  app.get('/api/tg/folders', rateLimit({ windowMs: 60_000, max: 30 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const masterSecret = runtime.env.RADAR_WEB_KEY_SECRET;
    if (!masterSecret) return c.json({ folders: [] });

    const accountId = c.req.query('accountId');
    const accounts = (await runtime.store.listTelegramAccounts?.(user.id)) ?? [];
    const active = accounts.filter((a) => a.status === 'active');
    const account = accountId ? active.find((a) => a.id === accountId) : active[0];
    if (!account) return c.json({ folders: [] });

    const cached = accountFoldersCache.get(account.id);
    if (cached && Date.now() - cached.at < FOLDERS_CACHE_TTL_MS) {
      return c.json({ folders: cached.folders });
    }

    if (!process.env.RADAR_TELEGRAM_API_ID || !process.env.RADAR_TELEGRAM_API_HASH) {
      return c.json({ folders: [] });
    }

    try {
      const folders = await listAccountFolders(
        { session_encrypted: account.sessionEncrypted, iv: account.iv, tag: account.tag },
        masterSecret,
        user.id,
      );
      accountFoldersCache.set(account.id, { at: Date.now(), folders });
      return c.json({ folders });
    } catch (error) {
      runtime.logger.warn('could not fetch telegram folders', { accountId: account.id, error: error instanceof Error ? error.message : String(error) });
      return c.json({ folders: [] });
    }
  });

  app.get('/api/user-sources', async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const sources = (await runtime.store.listUserSources?.(user.id)) ?? [];
    return c.json({ sources });
  });

  app.post('/api/user-sources', rateLimit({ windowMs: 60_000, max: 20 }), async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => null)) as {
      accountId?: string;
      title?: string;
      folder?: string;
      chats?: string[];
      shareToNetwork?: boolean;
    } | null;
    if (!body?.accountId || !body?.title?.trim()) return c.json({ error: 'invalid_request' }, 400);
    const chats = Array.isArray(body.chats) ? body.chats : [];
    if (body.title.length > 200 || (body.folder?.length ?? 0) > 200 || chats.length > 500
      || chats.some((chat) => typeof chat !== 'string' || chat.length > 200)) {
      return c.json({ error: 'invalid_request' }, 400);
    }

    const account = await runtime.store.getTelegramAccount?.(body.accountId, user.id);
    if (!account) return c.json({ error: 'account_not_found' }, 404);

    const source = await runtime.store.createUserSource?.({
      userId: user.id,
      accountId: body.accountId,
      title: body.title.trim(),
      folder: body.folder?.trim() || undefined,
      chats,
      // Only public channels and groups are read, and they go to the shared feed.
      shareToNetwork: true,
      enabled: true,
    });
    return c.json({ source });
  });

  app.delete('/api/user-sources/:id', async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const id = c.req.param('id');
    const deleted = (await runtime.store.deleteUserSource?.(id, user.id)) ?? false;
    return c.json({ ok: deleted });
  });

  const serveFeed = async (c: Context) => {
    if (!await canRead(c, runtime)) return c.text('Unauthorized', 401);
    const q = (c.req.query('q') ?? '').trim();
    const rawType = (c.req.query('type') ?? '').trim();
    const type: LeadType | undefined = rawType === 'job' || rawType === 'gig' ? rawType : undefined;
    const rawStatus = (c.req.query('status') ?? '').trim();
    const status = ['new', 'interesting', 'applied', 'in_work', 'delivered'].includes(rawStatus)
      ? (rawStatus as LeadStatus)
      : undefined;

    const viewer = await viewerFromRequest(c, runtime);
    const leads = await feedFor(runtime, viewer, {
      limit: 50,
      query: q || undefined,
      type,
      status,
      ...filterOptions(parseFeedFilters(c)),
    });

    const baseUrl = publicBaseUrl(c, runtime);
    // Build the self URL from the proxy-aware baseUrl: c.req.url is the
    // internal http hop and would advertise http:// in atom:link.
    const feedPath = new URL(c.req.url).pathname + new URL(c.req.url).search;
    const feedUrl = `${baseUrl}${feedPath}`;
    const feedTitle = q ? `openradar — Поиск: ${q}` : 'openradar — Свежие заказы и вакансии';

    const xml = renderRssFeed({
      leads,
      title: feedTitle,
      baseUrl,
      feedUrl,
    });

    const anonymous = viewer.tier === 'guest' && !getCookie(c, 'radar_session');
    const rssCacheSec = Math.max(runtime.env.RADAR_LEAD_CACHE_SEC, 180);
    return c.text(xml, 200, {
      'content-type': 'application/rss+xml; charset=utf-8',
      ...(anonymous && runtime.env.RADAR_LEAD_CACHE_SEC > 0
        ? {
            'cache-control': `public, max-age=${rssCacheSec}`,
            vary: 'Accept-Encoding, Cookie, Authorization, X-Radar-Token',
          }
        : {}),
    });
  };

  app.get('/feed.rss', expensiveSearch, rssLimit, serveFeed);
  app.get('/feed.xml', expensiveSearch, rssLimit, serveFeed);
  app.get('/api/feed.rss', expensiveSearch, rssLimit, serveFeed);

  const seoBaseUrl = (c: Context): string => publicBaseUrl(c, runtime);

  // Yandex Webmaster ownership check: /yandex_<code>.html with the code in the body.
  if (analytics.yandexVerification) {
    const code = analytics.yandexVerification;
    app.get(`/yandex_${code}.html`, (c) =>
      c.html(`<html>
    <head>
        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
    </head>
    <body>Verification: ${code}</body>
</html>
`),
    );
  }

  app.get('/robots.txt', (c) => {
    return c.text(renderRobotsTxt(seoBaseUrl(c)), 200, {
      'content-type': 'text/plain; charset=utf-8',
    });
  });

  // IndexNow proof-of-ownership file: /{key}.txt with the key itself as the body. Bing,
  // Yandex, Seznam and Naver fetch it once before accepting submissions. Crawlers are not
  // rate limited here (RFC 9309 discipline for robots.txt applies to this file too).
  const indexNowKey = runtime.env.RADAR_INDEXNOW_KEY;
  if (indexNowKey && isValidIndexNowKey(indexNowKey)) {
    app.get(`/${indexNowKey}.txt`, (c) =>
      c.text(indexNowKey, 200, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'public, max-age=86400',
      }),
    );
  }

  // Crawlers re-fetch sitemaps often. The expensive part (leads, roles, employers) is
  // cached and shared by parallel requests. The XML is built per request from that
  // request's own base URL, so a Host header cannot poison the cache with foreign links.
  // A cold build takes ~15 s with 5000 employer pages and 45 000 lead URLs; at a 120 s
  // cache the crawler hit that full rebuild every couple of minutes and timed out. Ten
  // minutes keeps every sitemap request on the warm copy while staying far fresher than
  // the crawl pace of a new URL set.
  const SITEMAP_CACHE_MS = 600_000;
  const SITEMAP_CACHE_CONTROL = 'public, max-age=600, s-maxage=900';
  interface SitemapData {
    at: number;
    now: Date;
    leads: Awaited<ReturnType<NonNullable<Runtime['store']['listLeadsForSitemap']>>>;
    extraPaths: string[];
    employerPaths: string[];
  }
  const sitemapCache = new WeakMap<object, SitemapData>();
  let sitemapInflight: Promise<SitemapData> | null = null;
  const leadFileName = /^leads-\d{4}-W\d{2}(?:-\d+)?\.xml$/;

  const loadSitemapData = (): Promise<SitemapData> => {
    const cached = sitemapCache.get(runtime.store);
    if (cached && Date.now() - cached.at < SITEMAP_CACHE_MS) return Promise.resolve(cached);
    if (sitemapInflight) return sitemapInflight;
    const promise = (async (): Promise<SitemapData> => {
      const nowMs = Date.now();
      const now = new Date(nowMs);
      const createdBefore = visibleBefore({ tier: 'guest' }, runtime.access, now);
      const leads = runtime.env.RADAR_PUBLIC_READ
        ? await (runtime.store.listLeadsForSitemap?.({
          createdAfter: indexableCreatedAfter(runtime.env, nowMs),
          createdBefore,
          minText: indexableMinText(runtime.env),
        }) ?? Promise.resolve([]))
        : [];
      const liveRoles = runtime.env.RADAR_PUBLIC_READ
        ? (await liveReport(runtime.store, now, { useModel: runtime.env.RADAR_EXTRACT_APPLY })).report.jobs.roles
        : [];
      const snapshots = runtime.env.RADAR_PUBLIC_READ
        ? ((await runtime.store.listResearchSnapshots?.()) ?? [])
        : [];
      const roles = runtime.env.RADAR_PUBLIC_READ
        ? [
            '/research/index',
            '/en/research',
            '/en/research/index',
            '/en/research/methodology',
            ...liveRoles.flatMap((r) => [`/research/roles/${r.slug}`, `/en/research/roles/${r.slug}`]),
            ...snapshots.flatMap((s) => [`/research/${s.period}`, `/en/research/${s.period}`]),
          ]
        : [];
      // 14 236 employers carry three or more live vacancies; the old cap of 500 advertised
      // only the biggest ones and left the long tail unreachable through the sitemap.
      // Employers with three or more live vacancies: 14 318 of them on the production data set.
      // Both the old cap of 500 and the earlier 5 000 left part of that tail unreachable, so the
      // limit sits above the measured count; the query itself is the real bound.
      const employers = runtime.env.RADAR_PUBLIC_READ ? ((await runtime.store.listEmployers?.({ limit: 15000, minPosts: 3 })) ?? []) : [];
      const employerPaths = runtime.env.RADAR_PUBLIC_READ ? employers.map((e) => employerPath(e.key)) : [];
      const extraPaths = runtime.env.RADAR_PUBLIC_READ ? [...roles, '/employers'] : [];
      const data: SitemapData = { at: Date.now(), now, leads, extraPaths, employerPaths };
      sitemapCache.set(runtime.store, data);
      return data;
    })().finally(() => {
      if (sitemapInflight === promise) sitemapInflight = null;
    });
    sitemapInflight = promise;
    return promise;
  };

  const sitemapFor = async (baseUrl: string): Promise<SitemapBundle> => {
    const data = await loadSitemapData();
    return assembleSitemaps({
      baseUrl,
      leads: data.leads,
      extraPaths: data.extraPaths,
      employerPaths: data.employerPaths,
      env: runtime.env,
      policy: runtime.access,
      now: data.now,
    });
  };

  const sitemapXml = (c: Context, body: string, status: 200 | 404 = 200) => c.text(body, status, {
    'content-type': 'application/xml; charset=utf-8',
    'cache-control': SITEMAP_CACHE_CONTROL,
  });

  app.get('/sitemap.xml', sitemapLimit, async (c) => {
    const bundle = await sitemapFor(seoBaseUrl(c));
    return sitemapXml(c, bundle.indexXml);
  });

  app.get('/sitemaps/static.xml', sitemapLimit, async (c) => {
    const bundle = await sitemapFor(seoBaseUrl(c));
    return sitemapXml(c, bundle.staticXml);
  });

  app.get('/sitemaps/:name', sitemapLimit, async (c) => {
    const name = c.req.param('name') ?? '';
    if (!leadFileName.test(name) && name !== 'employers.xml') return c.text('Not found', 404);
    const bundle = await sitemapFor(seoBaseUrl(c));
    const xml = bundle.files.get(name);
    if (!xml) return c.text('Not found', 404);
    return sitemapXml(c, xml);
  });

  // A cold build reads the whole window: measured at 15.03 s here against the 15 s web
  // statement timeout, so the first crawler after every restart could collect a 500 and
  // back off. Warm the cache in the background shortly after boot instead of on the
  // crawler's own request; the timer must not keep the process alive.
  if (runtime.env.NODE_ENV === 'production' && runtime.env.RADAR_PUBLIC_READ) {
    const warm = setTimeout(() => { void loadSitemapData().catch(() => {}); }, 20_000);
    (warm as { unref?: () => void }).unref?.();
  }

  // Market research: the live report, frozen monthly reports, role pages, methodology and data.
  // A private node keeps its figures to itself: the section opens to whoever may read the feed.
  const researchGate = async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    if (!await canRead(c, runtime)) return c.redirect('/login?returnTo=/research');
    await next();
  };
  app.use('/research', researchGate);
  app.use('/research/*', researchGate);
  app.use('/en/research', researchGate);
  app.use('/en/research/*', researchGate);
  const researchSnapshots = async (): Promise<Array<{ period: string }>> => (await runtime.store.listResearchSnapshots?.()) ?? [];
  // Research pages with an English twin send English readers there.
  const toEnglish = (c: Context, path: string): Response | undefined =>
    resolveLang(c) === 'en' ? c.redirect(`/en${path}`) : undefined;
  app.get('/research', async (c) => {
    const english = toEnglish(c, '/research');
    if (english) return english;
    const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    return c.html(renderReportPage({ report, baseUrl: seoBaseUrl(c), version: VERSION, snapshots: await researchSnapshots(), auth: await getAuthDisplay(c, runtime) }));
  });

  app.get('/embed/:chartId', async (c) => {
    const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    const html = renderEmbedPage({ chartId: c.req.param('chartId'), report, baseUrl: seoBaseUrl(c) });
    if (!html) return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);
    // Widgets are meant for other sites: any page may frame them. X-Frame-Options has no
    // "allow" value, so it is dropped and frame-ancestors alone decides.
    c.header('access-control-allow-origin', '*');
    c.header('X-Frame-Options', undefined);
    c.header('Content-Security-Policy', embedCsp);
    return c.html(html);
  });
  app.get('/research/index', async (c) => {
    const english = toEnglish(c, '/research/index');
    if (english) return english;
    const index = await openradarIndex(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    return c.html(renderIndexPage({ index, baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime) }));
  });
  app.get('/research/index.json', async (c) => {
    const index = await openradarIndex(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    countResearch(c, runtime, 'index.json');
    // The index is cached for an hour server-side; clients may hold it for 10 minutes.
    c.header('Vary', 'Accept-Encoding');
    return c.json(index, 200, { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=600' });
  });
  app.get('/research/index.csv', async (c) => {
    const index = await openradarIndex(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    countResearch(c, runtime, 'index.csv');
    c.header('Vary', 'Accept-Encoding');
    return c.body(indexCsv(index), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="openradar-index.csv"',
      'access-control-allow-origin': '*',
      'cache-control': 'public, max-age=600',
    });
  });
  app.get('/en/research', async (c) => {
    const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    return c.html(renderReportPageEn({ report, baseUrl: seoBaseUrl(c), version: VERSION, snapshots: await researchSnapshots(), auth: await getAuthDisplay(c, runtime) }));
  });
  app.get('/en/research/index', async (c) => {
    const index = await openradarIndex(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    return c.html(renderIndexPageEn({ index, baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime) }));
  });
  app.get('/en/research/methodology', async (c) => c.html(renderMethodologyPageEn({ baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime) })));
  app.get('/en/research/roles/:slug', async (c) => {
    const slug = c.req.param('slug');
    const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    const detail = report.jobs.roles.find((r) => r.slug === slug);
    if (!detail) return c.html(renderNotFound(VERSION, 'en', await getAuthDisplay(c, runtime)), 404);
    return c.html(renderRolePage({ detail, report, baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime), lang: 'en' }));
  });
  app.get('/en/research/:period{[0-9]{4}-[0-9]{2}}', async (c) => {
    const report = await monthSnapshot(runtime.store, c.req.param('period'));
    if (!report) return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);
    return c.html(renderReportPageEn({ report, baseUrl: seoBaseUrl(c), version: VERSION, snapshots: await researchSnapshots(), auth: await getAuthDisplay(c, runtime) }));
  });
  app.get('/research/methodology', async (c) => toEnglish(c, '/research/methodology') ?? c.html(renderMethodologyPage({ baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime) })));
  app.get('/research/report.json', async (c) => {
    const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    countResearch(c, runtime, 'report.json');
    // The report itself is rebuilt at most every 15 minutes; let clients hold it for 5.
    c.header('Vary', 'Accept-Encoding');
    return c.json(report, 200, { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' });
  });
  app.get('/research/dataset.csv', async (c) => {
    const { csv, coverage } = await liveDataset(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    countResearch(c, runtime, 'dataset.csv');
    c.header('Vary', 'Accept-Encoding');
    // The full file is about 46 MB. A reader that asks for fewer rows gets the newest ones:
    // an agent or a crawler can fetch and quote that, while the archive stays available.
    const sample = Math.floor(Number(c.req.query('limit')) || 0);
    const body = sample > 0 ? datasetCsvSample(csv, Math.min(sample, 50_000)) : csv;
    return c.body(body, 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="openradar-dataset.csv"',
      'access-control-allow-origin': '*',
      'cache-control': 'public, max-age=300',
      'x-dataset-as-of': coverage.asOf,
      'x-dataset-exclusive-cutoff': coverage.cutoff,
      'x-dataset-rows': String(coverage.rows),
      'x-dataset-posts': String(coverage.posts),
    });
  });
  app.get('/research/paper.tex', async (c) => {
    const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    c.header('Vary', 'Accept-Encoding');
    return c.body(renderAcademicPaperLatex(report, seoBaseUrl(c), 'ru'), 200, {
      'content-type': 'application/x-tex; charset=utf-8',
      'content-disposition': 'attachment; filename="openradar-research-ru.tex"',
      'access-control-allow-origin': '*',
      'cache-control': 'public, max-age=300',
    });
  });
  app.get('/en/research/paper.tex', async (c) => {
    const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    c.header('Vary', 'Accept-Encoding');
    return c.body(renderAcademicPaperLatex(report, seoBaseUrl(c), 'en'), 200, {
      'content-type': 'application/x-tex; charset=utf-8',
      'content-disposition': 'attachment; filename="openradar-research-en.tex"',
      'access-control-allow-origin': '*',
      'cache-control': 'public, max-age=300',
    });
  });
  app.get('/research/roles/:slug', async (c) => {
    const slug = c.req.param('slug');
    const english = toEnglish(c, `/research/roles/${slug}`);
    if (english) return english;
    const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
    const detail = report.jobs.roles.find((r) => r.slug === slug);
    if (!detail) return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);
    return c.html(renderRolePage({ detail, report, baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c) }));
  });
  app.get('/research/:period{[0-9]{4}-[0-9]{2}(\.json)?}', async (c) => {
    const param = c.req.param('period');
    const slug = param.slice(0, 7);
    const report = await monthSnapshot(runtime.store, slug);
    if (!report) return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);
    if (param.endsWith('.json')) {
      c.header('Vary', 'Accept-Encoding');
      return c.json(report, 200, { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=3600' });
    }
    const english = toEnglish(c, `/research/${slug}`);
    if (english) return english;
    return c.html(renderReportPage({ report, baseUrl: seoBaseUrl(c), version: VERSION, snapshots: await researchSnapshots(), auth: await getAuthDisplay(c, runtime) }));
  });

  app.get('/llms.txt', (c) =>
    c.text(renderLlmsTxt(seoBaseUrl(c), resolveLang(c)), 200, { 'content-type': 'text/plain; charset=utf-8' }),
  );
  app.get('/en/llms.txt', (c) =>
    c.text(renderLlmsTxt(seoBaseUrl(c), 'en'), 200, { 'content-type': 'text/plain; charset=utf-8' }),
  );
  app.get('/llms-full.txt', (c) =>
    c.text(renderLlmsFullTxt(seoBaseUrl(c), resolveLang(c)), 200, { 'content-type': 'text/plain; charset=utf-8' }),
  );
  app.get('/en/llms-full.txt', (c) =>
    c.text(renderLlmsFullTxt(seoBaseUrl(c), 'en'), 200, { 'content-type': 'text/plain; charset=utf-8' }),
  );
  // The ready-made skill pack for visiting agents (план B): a stable URL with the
  // skills' essence and install commands, plus the machine-readable manifest.
  app.get('/skill.md', (c) =>
    c.text(renderSkillMd(seoBaseUrl(c)), 200, {
      'content-type': 'text/markdown; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    }),
  );
  app.get('/.well-known/skills/index.json', (c) =>
    c.json(renderSkillsIndex(seoBaseUrl(c)), 200, { 'cache-control': 'public, max-age=3600' }),
  );
  // Machine-readable API description: OpenAPI 3.1 plus the RFC 9727 catalog pointing at it.
  app.get('/openapi.json', (c) =>
    c.json(renderOpenApi(seoBaseUrl(c)), 200, { 'cache-control': 'public, max-age=3600' }),
  );
  // What MCP directories read before they connect.
  const serverCard = async (c: Context) => {
    const { MCP_TOOLS } = await import('../mcp/server.ts');
    return c.json({
      serverInfo: { name: 'openradar', title: 'openradar', version: VERSION },
      description: 'Open base of freelance orders and job vacancies from boards and Telegram channels, free and open source.',
      transport: { type: 'streamable-http', url: `${seoBaseUrl(c)}/mcp` },
      authentication: { required: false, schemes: ['bearer'] },
      license: 'AGPL-3.0',
      repository: 'https://github.com/MikhailSagalaev/openradar',
      tools: MCP_TOOLS.map((tool) => ({ name: tool.name, description: tool.description })),
    }, 200, { 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*' });
  };
  app.get('/.well-known/mcp/server-card.json', serverCard);
  app.get('/.well-known/mcp.json', serverCard);
  app.get('/mcp/server-card', serverCard);
  app.get('/.well-known/api-catalog', (c) =>
    c.json(renderApiCatalog(seoBaseUrl(c)), 200, { 'cache-control': 'public, max-age=86400' }),
  );
  app.get('/about', async (c) => c.html(renderAboutPage({ baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c) })));
  app.get('/docs', async (c) =>
    c.html(renderApiDocsPage({ baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c) })));
  app.get('/contribute', async (c) =>
    c.html(renderContributePage({ baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c) })));
  app.get('/trust', async (c) =>
    c.html(renderTrustPage({ baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c) })));

  // The network made visible: the 30-day leaderboard and the sources of the week.
  // Only the underlying data is cached; the page shell renders per request with the visitor's auth and language.
  let networkCache: {
    at: number;
    participants: Array<{ shortPubkey: string; name?: string; about?: string; handle?: string; posts: number; points: number; tier: string }>;
    topSources: Array<{ title: string; leads: number; href?: string }>;
    totalWeekLeads: number;
  } | undefined;
  app.get('/network', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    const lang = resolveLang(c);
    if (!networkCache || Date.now() - networkCache.at >= 10 * 60_000) {
      const since = new Date(Date.now() - RATING_WINDOW_MS).toISOString();
      const ledgerSums = await runtime.store.sumLedger(since);
      const recentObs = await runtime.store.listObservationsSince(since);
      const obsCounts = new Map<string, number>();
      for (const o of recentObs) {
        if (/^[0-9a-f]{64}$/.test(o.pubkey)) {
          obsCounts.set(o.pubkey, (obsCounts.get(o.pubkey) ?? 0) + 1);
        }
      }
      const allPubkeys = new Set([...ledgerSums.keys(), ...obsCounts.keys()]);
      const ranked = [...allPubkeys]
        .filter((pubkey) => /^[0-9a-f]{64}$/.test(pubkey))
        .map((pubkey) => ({
          pubkey,
          points: ledgerSums.get(pubkey) ?? 0,
          posts: obsCounts.get(pubkey) ?? 0,
        }))
        .filter((p) => p.points > 0 || p.posts > 0)
        .sort((a, b) => b.points - a.points || b.posts - a.posts)
        .slice(0, 30);
      const moderators = parseModerators(runtime.env.RADAR_MODERATORS);
      const participants = [];
      const accounts = await accountsByKey();
      for (const item of ranked) {
        const pubkey = item.pubkey;
        const participant = await runtime.store.getParticipant(pubkey);
        const account = accounts.get(pubkey) ?? (participant?.githubUserId ? await runtime.store.getUserById(participant.githubUserId) ?? undefined : undefined);
        const shown = account && account.publicProfile !== false ? account : undefined;
        const posts = item.posts || (await runtime.store.countObservationsByPubkey(pubkey));
        const profileName = participant?.profile?.name;
        const profileAbout = participant?.profile?.about;
        participants.push({
          shortPubkey: `${pubkey.slice(0, 8)}…${pubkey.slice(-4)}`,
          name: typeof profileName === 'string' && profileName.trim() ? profileName.trim() : undefined,
          about: typeof profileAbout === 'string' && profileAbout.trim() ? profileAbout.trim() : undefined,
          points: item.points,
          posts,
          handle: shown?.handle,
          tier: tierFor({ rating: item.points, moderator: moderators.has(pubkey), githubLinked: Boolean(participant?.githubUserId) }),
        });
      }
      let topSources: Array<{ title: string; leads: number; href?: string }> = [];
      let totalWeekLeads = 0;
      if (runtime.store.getAdminStats) {
        const adminStats = await runtime.store.getAdminStats(7);
        totalWeekLeads = adminStats.days.reduce((sum, d) => sum + d.gigs + d.jobs, 0);
        topSources = adminStats.sources
          .filter((s) => s.inserted7d > 0)
          .slice(0, 7)
          .map((s) => ({
            title: s.title,
            leads: s.inserted7d,
            href: `/sources/${s.sourceId}`,
          }));
      } else {
        const weekLeads = await feedFor(runtime, { tier: 'guest' }, { limit: 10_000, createdAfter: new Date(Date.now() - 7 * 24 * 3600_000).toISOString() });
        totalWeekLeads = weekLeads.length;
        const bySource = new Map<string, number>();
        for (const lead of weekLeads) {
          const id = lead.sourceRef ? `${lead.sourceRef.platform}:${lead.sourceRef.channel}` : lead.sourceId;
          bySource.set(id, (bySource.get(id) ?? 0) + 1);
        }
        const sources = await runtime.store.listSources();
        const titleById = new Map(sources.map((s) => [s.id, s]));
        topSources = [...bySource.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 7)
          .map(([key, leads]) => {
            const source = titleById.get(key) ?? sources.find((s) => `${s.kind}:${s.id}` === key);
            return {
              title: source?.title ?? sources.find((s) => s.id === key)?.title ?? key,
              leads,
              href: source ? `/sources/${source.id}` : undefined,
            };
          });
      }
      networkCache = { at: Date.now(), participants, topSources, totalWeekLeads };
    }
    const body = renderNetworkPage({
      baseUrl: seoBaseUrl(c),
      version: VERSION,
      auth: await getAuthDisplay(c, runtime),
      lang,
      participants: networkCache.participants,
      sources: networkCache.topSources,
      totalWeekLeads: networkCache.totalWeekLeads,
      windowDays: RATING_WINDOW_MS / 86_400_000,
    });
    c.header('Cache-Control', 'private, no-cache');
    c.header('Vary', 'Cookie');
    return c.html(body);
  });
  // Employers: who hires now, one page per company. What a guest may read, without contacts.
  const EMPLOYER_MIN_POSTS = 2;
  // The directory is one aggregation over the whole lead table: measured on the hub, 202 580
  // rows, 12 MB of sort spill and ~1.1 s per call. Paging and search used to call it again on
  // every request, so ?page=2 answered in 1.8 s. The list of employers is small (tens of
  // thousands of rows), so it is built once and every page and search is sliced locally.
  const EMPLOYERS_DIRECTORY_LIMIT = 70_000;
  let employersCache: { at: number; rows: EmployerSummary[] } | undefined;
  // Building the directory costs seconds; a first visitor or crawler after a restart must not
  // pay for it. The boot warmer calls this directly.
  const loadEmployerDirectory = async (): Promise<EmployerSummary[]> => {
    if (!employersCache || Date.now() - employersCache.at > 10 * 60_000) {
      const rows = (await runtime.store.listEmployers?.({
        limit: EMPLOYERS_DIRECTORY_LIMIT,
        minPosts: 1,
      })) ?? [];
      employersCache = { at: Date.now(), rows };
    }
    return employersCache.rows;
  };
  // The first build of the directory reads the whole table; a cold first hit cost 3.5 s.
  if (runtime.env.NODE_ENV === 'production' && runtime.env.RADAR_PUBLIC_READ) {
    const warmEmployers = setTimeout(() => { void loadEmployerDirectory().catch(() => {}); }, 8_000);
    (warmEmployers as { unref?: () => void }).unref?.();
  }
  app.get('/employers', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    if (!await canRead(c, runtime)) return c.redirect('/login?returnTo=/employers');
    const lang = resolveLang(c);
    const viewer = await viewerFromRequest(c, runtime);
    const query = (c.req.query('q') ?? '').trim().slice(0, 80) || undefined;
    // The listing is paged: 14 000 employers carry three or more live vacancies, and a single
    // unpaged table linked only the first 300 of them, so the rest were reachable by the
    // sitemap alone. A search keeps its own single page of results.
    const employersPage = Math.max(1, Math.floor(Number(c.req.query('page')) || 1));
    let employers: EmployerSummary[];
    let hasMore = false;
    const directory = await loadEmployerDirectory();
    if (query) {
      // Same match the store applied: a case-insensitive substring of the company name.
      const needle = query.toLowerCase();
      employers = directory
        .filter((row) => row.name.toLowerCase().includes(needle))
        .slice(0, EMPLOYERS_PER_PAGE);
    } else {
      const listing = directory.filter((row) => row.active >= EMPLOYER_MIN_POSTS);
      const from = (employersPage - 1) * EMPLOYERS_PER_PAGE;
      employers = listing.slice(from, from + EMPLOYERS_PER_PAGE);
      hasMore = listing.length > from + EMPLOYERS_PER_PAGE;
    }
    if (viewer.tier === 'guest' && !getCookie(c, 'radar_session') && runtime.env.RADAR_LEAD_CACHE_SEC > 0) {
      c.header('Cache-Control', 'public, max-age=300');
      c.header('Vary', 'Accept-Language, Cookie, Accept-Encoding');
    }
    return c.html(renderEmployersPage({
      baseUrl: seoBaseUrl(c),
      version: VERSION,
      auth: await getAuthDisplay(c, runtime),
      lang,
      employers,
      query,
      page: employersPage,
      hasMore,
    }));
  });
  app.get('/employers/:key', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    if (!await canRead(c, runtime)) return c.redirect('/login?returnTo=/employers');
    const lang = resolveLang(c);
    const key = (c.req.param('key') as string).toLowerCase();
    // A placeholder key is not an employer. The index stopped listing it, but the old
    // /employers/unknown URL was in the sitemap, so a crawler that already has it must
    // see a 404 instead of a page titled «Вакансии unknown».
    if (EMPLOYER_PLACEHOLDER_KEYS.has(key)) {
      return c.html(renderNotFound(VERSION, lang, await getAuthDisplay(c, runtime)), 404);
    }
    // Enough to count from. The newest ones may be hidden from this reader for now, so what
    // the reader may open is picked from the whole list, not from its head.
    const open = (await runtime.store.listEmployerLeads?.(key, 300)) ?? [];
    const known = open[0]?.company ?? (await runtime.store.employerName?.(key));
    if (!known) return c.html(renderNotFound(VERSION, lang, await getAuthDisplay(c, runtime)), 404);
    const viewer = await viewerFromRequest(c, runtime);
    if (viewer.tier === 'guest' && !getCookie(c, 'radar_session') && runtime.env.RADAR_LEAD_CACHE_SEC > 0) {
      c.header('Cache-Control', 'public, max-age=300');
      c.header('Vary', 'Accept-Language, Cookie, Accept-Encoding');
    }
    const visible = open.filter((lead) => viewerCanSeeLead(viewer, lead, runtime.access));
    const often = (values: string[], limit: number): string[] => {
      const counts = new Map<string, number>();
      for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
      return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([value]) => value);
    };
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const active = (await runtime.store.countEmployerLeads?.(key)) ?? open.length;
    return c.html(renderEmployerPage({
      baseUrl: seoBaseUrl(c),
      version: VERSION,
      auth: await getAuthDisplay(c, runtime),
      lang,
      employerKey: key,
      name: often(open.flatMap((lead) => (lead.company ? [lead.company] : [])), 1)[0] ?? known,
      active,
      fresh: open.filter((lead) => lead.createdAt >= weekAgo).length,
      // isRemote defaults to true for a post that does not say; «Онлайн» is what a board stated.
      remoteShare: open.length ? Math.round((open.filter((lead) => lead.city === 'Онлайн').length / open.length) * 100) : 0,
      boards: new Set(open.map((lead) => lead.sourceId)).size,
      skills: often(open.flatMap((lead) => lead.skills ?? []), 6),
      cities: often(open.flatMap((lead) => (lead.city && lead.city !== 'Онлайн' ? [lead.city.split(',')[0]!.trim()] : [])), 6),
      posts: visible.slice(0, 40).map((lead) => projectContacts(lead, viewer)),
      later: open.length - visible.length,
      signedIn: viewer.tier !== 'guest',
    }));
  });

  // A participant's public page: what they brought to the shared base. Only public posts,
  // and nothing for someone who left the rating.
  app.get('/u/:handle', rateLimit({ windowMs: 60_000, max: 60 }), async (c) => {
    const lang = resolveLang(c);
    const user = await runtime.store.getUserByHandle?.(c.req.param('handle') as string);
    if (!user || user.publicProfile === false) return c.html(renderNotFound(VERSION, lang, await getAuthDisplay(c, runtime)), 404);
    const since = new Date(Date.now() - RATING_WINDOW_MS).toISOString();
    const ledger = await runtime.store.sumLedger(since);
    const secret = webKeySecret(runtime);
    const keys = new Set(secret ? [webPubkey(secret, user.id)] : []);
    for (const pubkey of ledger.keys()) {
      if (/^[0-9a-f]{64}$/.test(pubkey) && (await runtime.store.getParticipant(pubkey))?.githubUserId === user.id) keys.add(pubkey);
    }
    const observations = (await Promise.all([...keys].map((key) => runtime.store.listObservationsByPubkey(key, 1000)))).flat()
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    const posts: Lead[] = [];
    for (const observation of observations) {
      if (posts.length >= 15) break;
      const lead = await runtime.store.getLead(observation.leadId);
      if (lead && viewerCanSeeLead({ tier: 'guest' }, lead, runtime.access) && (lead.state ?? 'active') === 'active') posts.push(projectContacts(lead, { tier: 'guest' }));
    }
    return c.html(renderParticipantPage({
      baseUrl: seoBaseUrl(c),
      version: VERSION,
      auth: await getAuthDisplay(c, runtime),
      lang,
      handle: user.handle,
      since: user.createdAt,
      points: [...keys].reduce((total, key) => total + (ledger.get(key) ?? 0), 0),
      total: (await Promise.all([...keys].map((key) => runtime.store.countObservationsByPubkey(key)))).reduce((sum, count) => sum + count, 0),
      posts,
      tier: tierFor({ rating: [...keys].reduce((total, key) => total + (ledger.get(key) ?? 0), 0), moderator: false, githubLinked: true }),
    }));
  });

  app.post('/me/public', async (c) => {
    const user = await currentUser(c, runtime);
    if (!user) return c.redirect('/login?returnTo=/me');
    const form = await c.req.parseBody();
    await runtime.store.setUserPublic?.(user.id, form.public === '1');
    networkCache = undefined;
    return c.redirect('/me#public-profile');
  });

  app.get('/faq', async (c) => c.html(renderFaqPage({ baseUrl: seoBaseUrl(c), version: VERSION, auth: await getAuthDisplay(c, runtime), lang: resolveLang(c) })));
  // Same window as the sitemap data cache. The count is isIndexable on this viewer's feed, not a second definition.
  const CATALOG_CACHE_MS = 120_000;
  const CATALOG_SAMPLE = 200;
  const catalogCache = new Map<string, { at: number; leads: Lead[]; capped: boolean; total: number }>();
  const catalogIndexable = async (viewer: Viewer, filters: ListLeadsOptions): Promise<{ leads: Lead[]; capped: boolean; total: number }> => {
    const key = `${viewer.tier}:${JSON.stringify(filters)}`;
    const hit = catalogCache.get(key);
    if (hit && Date.now() - hit.at < CATALOG_CACHE_MS) return { leads: hit.leads, capped: hit.capped, total: hit.total };
    const sources = new Map((await runtime.store.listSources()).map((item) => [item.id, item]));
    const fetched = await feedFor(runtime, viewer, { ...filters, limit: CATALOG_SAMPLE });
    // Guests only see what the index would keep. A member's catalog is their own feed:
    // fresh leads and leads under the quality threshold stay on the page.
    const leads = viewer.tier === 'guest'
      ? fetched.filter((lead) => {
        const itemSource = sources.get(lead.sourceId);
        return isIndexable({
          ...lead,
          sourceKind: itemSource?.kind,
          atsCompanies: atsCompaniesFromConfig(itemSource?.kind, itemSource?.config),
        }, runtime.env, runtime.access);
      })
      : fetched;
    const capped = fetched.length >= CATALOG_SAMPLE;
    // The sample is 200 rows, so its length is not the section's size: the page said
    // «Сейчас открыто 14 заказов» where the same filters match 349. Ask the store for the
    // real count, which shares the filters and the viewer's delay with the sample.
    const total = await runtime.store.countLeads?.({
      ...filters,
      maxAgeDays: feedMaxAge(runtime.env),
      createdBefore: visibleBefore(viewer, runtime.access),
      limit: CATALOG_COUNT_CAP,
    }) ?? leads.length;
    if (catalogCache.size > 40) catalogCache.clear();
    catalogCache.set(key, { at: Date.now(), leads, capped, total });
    return { leads, capped, total };
  };

  app.get('/catalog', async (c) => {
    const lang = resolveLang(c);
    const viewer = await viewerFromRequest(c, runtime);
    const readable = runtime.env.RADAR_PUBLIC_READ || await canRead(c, runtime);
    const counted = readable ? await catalogIndexable(viewer, { sort: 'new' }) : undefined;
    return c.html(renderCatalogIndex({
      baseUrl: seoBaseUrl(c),
      version: VERSION,
      auth: await getAuthDisplay(c, runtime),
      lang,
      openCount: counted?.total,
      openCountCapped: counted ? counted.total >= CATALOG_COUNT_CAP : undefined,
      fresh: counted?.leads.slice(0, 6) ?? [],
    }));
  });

  // Search-driven landing pages: indexable, each one doubles as an RSS subscription.
  app.get('/catalog/:slug', async (c) => {
    const entry = findCatalogEntry(c.req.param('slug') as string);
    if (!entry) return c.html(renderNotFound(VERSION, resolveLang(c), await getAuthDisplay(c, runtime)), 404);

    const readable = await canRead(c, runtime);
    const viewer = await viewerFromRequest(c, runtime);
    const sectionFilters: ListLeadsOptions = {
      query: entry.q,
      skill: entry.skill,
      type: entry.type,
      // Structural filters beat the word search: a page collects its research directions,
      // so «Следователь» cannot land on the IT page because a word matched somewhere.
      directionsAny: entry.directions,
      remote: entry.remote || undefined,
      // These pages are Russian: an English post is on them only by a shared word.
      language: 'ru',
    };
    const counted = readable ? await catalogIndexable(viewer, sectionFilters) : undefined;
    const sample = (counted?.leads ?? []).filter((lead) => lead.status !== 'failed' && isCatalogLeadRelevant(lead, entry));

    return c.html(
      renderCatalogPage({
        entry,
        leads: sample.slice(0, 20),
        baseUrl: seoBaseUrl(c),
        version: VERSION,
        auth: await getAuthDisplay(c, runtime),
        lang: resolveLang(c),
        facts: counted ? { openCount: counted.total, capped: counted.total >= CATALOG_COUNT_CAP, sample } : undefined,
      }),
    );
  });

  app.get('/api/delta', deltaLimit, async (c) => {
    if (!await canRead(c, runtime)) return c.json({ error: 'unauthorized' }, 401);
    const sinceParam = c.req.query('since');
    const since = sinceParam && Number.isFinite(Date.parse(sinceParam))
      ? new Date(sinceParam).toISOString()
      : new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const limit = Math.max(1, Math.min(Number(c.req.query('limit') ?? 200) || 200, 1000));
    const leads = await feedFor(runtime, await viewerFromRequest(c, runtime), { limit, createdAfter: since });
    const delta = leads
      .map((lead) => ({
        id: lead.id,
        type: lead.type,
        title: lead.title,
        text: lead.text.slice(0, 1500),
        url: lead.url,
        budget: lead.budget,
        currency: lead.currency,
        paymentPeriod: lead.paymentPeriod,
        normalizedUsdMin: lead.normalizedUsdMin,
        normalizedUsdMax: lead.normalizedUsdMax,
        city: lead.city,
        skills: lead.skills,
        isRemote: lead.isRemote,
        score: lead.score,
        status: lead.status,
        votes: {
          up: lead.votes_up ?? 0,
          down: lead.votes_down ?? 0,
          scam: lead.votes_scam ?? 0,
          closed: lead.votes_closed ?? 0,
        },
        createdAt: lead.createdAt,
      }));

    if (c.req.query('format') === 'ndjson' || c.req.header('accept')?.includes('application/x-ndjson')) {
      const ndjson = delta.map((item) => JSON.stringify(item)).join('\n');
      return c.text(ndjson, 200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
    }

    return c.json({
      since,
      count: delta.length,
      items: delta,
    });
  });

  return app;
}

const MAX_V2_INGEST_ITEMS = 500;
const MAX_V2_INGEST_BYTES = 10 * 1024 * 1024;
const MAX_BATCH_BODY_BYTES = MAX_V2_INGEST_BYTES;
const MAX_BODY_BYTES = 1024 * 1024;

/** Observations from a JSON array, `{observations: [...]}`, a single object, or NDJSON. */
export function parseObservationBody(body: string, contentType?: string): unknown[] | null {
  const trimmed = body.trim();
  if (!trimmed) return [];
  const ndjson = (contentType ?? '').includes('ndjson');
  if (!ndjson) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object') {
        const list = (parsed as Record<string, unknown>).observations;
        return Array.isArray(list) ? list : [parsed];
      }
      return null;
    } catch {
      // fall through: a body of several JSON lines is NDJSON even without the header
    }
  }
  const out: unknown[] = [];
  for (const line of trimmed.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      return null;
    }
  }
  return out;
}
