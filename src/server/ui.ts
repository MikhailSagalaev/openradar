import { createHash } from 'node:crypto';
import type { AccessKind, Contact, Lead, LeadVoteSignal, RunRecord, SourceHealth, SourceRecord, Stats } from '../core/types.ts';
import { decodeHtmlEntities, escapeHtml, firstLine, jsonForScript, truncate } from '../core/text.ts';
import { type SupportedLang, getTranslations, translateCity, translateSkill, translateSourceTitle } from './i18n.ts';
import { renderLogo } from './logo.ts';
import { themeStyleBlock } from './theme.ts';
import { type AnalyticsConfig, analyticsBody, analyticsHead } from './analytics.ts';
import { formatLeadText } from './format.ts';
import { activeFilterCount, budgetStepsFor, type FeedFilters, hasActiveFilters, rankedWindowApplies } from './filters.ts';
import { SEO_CATALOG, localizeCatalogEntry } from './seo.ts';
import { qualityFlagsOf } from '../core/quality.ts';
import type { AccessPolicy } from '../core/access.ts';
import { DEFAULT_TTL_ENV, isIndexable, NODE_INDEX_POLICY, type TtlEnv } from '../core/indexable.ts';
import { atsCompaniesFromConfig, employerLabel, statedDeadline } from '../core/lead-quality.ts';
import { buildJobPosting } from './jobposting.ts';
import { buildGigDemand } from './gigdemand.ts';
import { explainLead } from '../core/explain.ts';
import { BROKEN_AFTER, sourceState, type SourceState } from '../core/source-health.ts';
import { feedQuery, type SubscriptionRecord } from '../core/subscriptions.ts';
import type { SourceRobots } from '../pipeline/robots-audit.ts';
import { salaryLooksWrong } from '../core/salary-sanity.ts';
import type { SourcePreset } from '../sources/presets.ts';
import { ATS_LABELS, ATS_PROVIDERS } from '../sources/ats.ts';
import { ROLES, roleLabel } from '../research/derive.ts';
import { DECISION_GRADES } from '../core/decisions.ts';
import type { LeadSort } from '../core/store.ts';
import { leadOgImageAlt, leadOgImagePath } from './og-card.ts';

export interface AuthDisplay {
  /** GitHub handle when the session belongs to a registered user. */
  handle?: string;
  isAdmin?: boolean;
}

export interface LeadsPageData {
  stats: Stats;
  health: SourceHealth[];
  leads: Lead[];
  query: string;
  status: string;
  type?: string;
  version: string;
  auth?: AuthDisplay;
  lang?: SupportedLang;
  /** Feed delay for this viewer in minutes (hub mode); 0 = real time. */
  delayMinutes?: number;
  /** Operator view: pipeline statuses and their filters. Everyone else sees the public feed. */
  isAdmin?: boolean;
  /** GitHub sign-in is configured: the guest intro links to it. */
  githubEnabled?: boolean;
  filters?: FeedFilters;
  /** Most frequent skills of the last week, for search suggestions. */
  popularSkills?: Array<{ name: string; count: number }>;
  /** Directions/roles with counts for faceted filter. */
  directions?: Array<{ slug: string; label: string; count?: number }>;
  /** Grades with counts for faceted filter. */
  popularGrades?: Array<{ slug: string; total: number }>;
  /** No lead matched the whole query; these match some of its words. */
  partialMatch?: boolean;
  /** 1-based page of the feed and whether another page follows. */
  page?: number;
  hasMore?: boolean;
}

export interface SourcesPageData {
  health: SourceHealth[];
  version: string;
  auth?: AuthDisplay;
  lang?: SupportedLang;
  isAdmin?: boolean;
}

export interface SourceCatalogPageData {
  items: Array<{ preset: SourcePreset; sourceId?: string; enabled?: boolean }>;
  version: string;
  auth?: AuthDisplay;
  lang?: SupportedLang;
}

export interface SourcePageData {
  source: SourceRecord;
  health: SourceHealth;
  leads: Lead[];
  runs: RunRecord[];
  version: string;
  notice?: string;
  auth?: AuthDisplay;
  lang?: SupportedLang;
  isAdmin?: boolean;
  /** The last daily robots.txt audit of this source (admin only). */
  robots?: { at: string; item: SourceRobots };
}

export interface LeadPageData {
  lead: Lead;
  source?: SourceRecord;
  version: string;
  auth?: AuthDisplay;
  lang?: SupportedLang;
  myVote?: LeadVoteSignal | null;
  /** The viewer is a guest: contacts were removed from the lead. */
  contactsHidden?: boolean;
  /** A few leads like this one, already filtered for the viewer. */
  similar?: Lead[];
  /** Older than the feed keeps leads of its type. */
  expired?: boolean;
  /** Feed age limits. Omitted renders use the same defaults as the process (14 / 30 days). */
  indexEnv?: TtlEnv;
  /** Current instant for indexability checks. Omitted uses the wall clock. */
  now?: Date;
  /** Guest visibility, including the delay. Omitted renders use node mode (no delay). */
  access?: AccessPolicy;
  /** Other addresses where the same post was seen (migration 027). */
  sightings?: Array<{ url: string }>;
}

export interface SourceFormValues {
  kind: string;
  title: string;
  url: string;
  channel: string;
  categoryId: string;
  city: string;
  includeKeywords: string;
  excludeKeywords: string;
  minBudget: string;
  limit: string;
  host: string;
  port: string;
  user: string;
  passwordEnv: string;
  mailbox: string;
  sinceDays: string;
  subjectIncludes: string;
  chats: string;
  folder: string;
  sessionEnv: string;
  /** Search query: hh.ru, Работа России, RemoteOK tag. */
  query: string;
  /** hh.ru region id. */
  area: string;
  /** Remotive category. */
  remotiveCategory: string;
  /** ATS: one of ATS_PROVIDERS (sources/ats.ts). */
  provider: string;
  /** ATS: company slugs, "slug" or "slug=Name". */
  companies: string;
  /** Poll pacing: seconds between polls; empty = the adapter's own. */
  intervalSec: string;
  /** Poll pacing: items per poll for rotating sources (ATS, sitemap). */
  perPoll: string;
  /** Poll pacing: posts leave the feed after this many days (0 = never). */
  maxAgeDays: string;
  /** Sitemap: regex that picks vacancy pages. */
  pattern: string;
  /** Alexandria: job titles to include, comma-separated. */
  titles: string;
  /** Alexandria: ISO country codes, comma-separated. */
  countries: string;
  /** Alexandria: only postings of the last N days (1–90). */
  lastDays: string;
  /** Alexandria: records per poll (1–100, credit guard). */
  maxResults: string;
  /** Send leads of this source to the hub. */
  share?: boolean;
}

export interface NewSourcePageData {
  version: string;
  kinds: string[];
  values: SourceFormValues;
  mode: 'create' | 'edit';
  action: string;
  submitLabel: string;
  sourceId?: string;
  error?: string;
  auth?: AuthDisplay;
  lang?: SupportedLang;
}

export interface CreatedSourcePageData {
  version: string;
  source: SourceRecord;
  token: string;
  lang?: SupportedLang;
}

export interface ExtensionPageData {
  version: string;
  /** Version of the extension this server hands out (extension/manifest.json). */
  extensionVersion?: string;
  webhookSources: SourceRecord[];
  auth?: AuthDisplay;
  lang?: SupportedLang;
  isAuthed?: boolean;
}

const REPO_URL = 'https://github.com/MikhailSagalaev/openradar';

const KIND_LABELS: Record<string, string> = {
  rss: 'RSS / Atom',
  telegram: 'Telegram',
  'telegram-account': 'Telegram (свой аккаунт)',
  kwork: 'Kwork',
  imap: 'IMAP',
  webhook: 'Webhook',
  trudvsem: 'Работа России',
  hh: 'HeadHunter',
  remoteok: 'RemoteOK',
  remotive: 'Remotive',
  workingnomads: 'Working Nomads',
  arbeitnow: 'Arbeitnow',
  hn: 'Hacker News — Who is hiring',
  ats: 'Карьерные страницы компаний',
  sitemap: 'Карта сайта (JobPosting)',
  alexandria: 'Alexandria (Firecrawl)',
};

/**
 * How each source type reaches its posts, as its adapter declares `access` in src/sources.
 * A static copy so the page renderer does not pull in every adapter; a test keeps it in step.
 */
export const KIND_ACCESS: Record<string, AccessKind> = {
  rss: 'official',
  adzuna: 'official',
  alexandria: 'auth-required',
  telegram: 'public',
  'telegram-account': 'user-provided',
  kwork: 'public',
  imap: 'user-provided',
  webhook: 'user-provided',
  trudvsem: 'official',
  hh: 'official',
  remoteok: 'official',
  remotive: 'official',
  workingnomads: 'official',
  arbeitnow: 'official',
  hn: 'official',
  ats: 'official',
  sitemap: 'public',
  json: 'public',
};

/** A webhook counts as a direct channel only when the operator trusts it this much. */
const DIRECT_WEBHOOK_TRUST = 8;

/**
 * «Прямой заказчик»: the post comes from the one who hires, not from a reposter.
 * Boards and APIs publish what the employer filed there; the operator's own mailbox and
 * Telegram account are channels they picked. Scraped public pages repost anyone, and a
 * webhook takes whatever is sent to it unless the operator marked it trusted.
 * No source (similar-lead lists) means no claim.
 */
export function isDirectEmployerSource(source?: Pick<SourceRecord, 'kind' | 'config'>, author?: string): boolean {
  if (!source) return false;
  // An agency or recruiter is never the direct client, whatever the board.
  if (author && AGENCY_RE.test(author)) return false;
  if (typeof source.config?.direct === 'boolean') return source.config.direct;
  if (source.kind === 'webhook') return Number(source.config?.trust ?? 0) >= DIRECT_WEBHOOK_TRUST;
  if (DIRECT_KINDS.has(source.kind)) return true;
  // Feeds of boards where the employer or client posts the lead themself; aggregator feeds
  // repost other sites and are not direct.
  if (source.kind === 'rss' && typeof source.config?.url === 'string') {
    try {
      return DIRECT_RSS_HOSTS.has(new URL(source.config.url).hostname.replace(/^www\./, ''));
    } catch {
      return false;
    }
  }
  return false;
}

/** Boards where the employer or client posts the lead itself. */
const DIRECT_KINDS = new Set(['hh', 'trudvsem', 'ats', 'kwork']);
const DIRECT_RSS_HOSTS = new Set(['fl.ru', 'career.habr.com', 'hh.ru', 'freelancehunt.com']);
const AGENCY_RE = /агентств|кадров|рекрут|hr-?агент|recruit|staffing|talent agency/i;

function scoreCell(score: number, lang: SupportedLang): string {
  return `<span class="score" title="${escapeHtml(getTranslations(lang).scoreHint)}">${score}</span>`;
}

/** What each source type is for, one line on its card in the type picker. */
const KIND_HINTS: Record<string, string> = {
  rss: 'Лента RSS или Atom: биржа, блог, поиск hh.ru или Хабр Карьеры',
  telegram: 'Публичный канал, читается без аккаунта',
  'telegram-account': 'Закрытые каналы и группы через ваш аккаунт',
  imap: 'Почтовый ящик с рассылками заказов',
  webhook: 'Приём от расширения, скрипта или другого узла',
  kwork: 'Заказы Kwork, все или одной рубрики',
  hh: 'Вакансии hh.ru по поисковому запросу',
  trudvsem: 'Открытый API портала «Работа России»',
  remoteok: 'Удалённые вакансии RemoteOK',
  remotive: 'Удалённые вакансии Remotive',
  workingnomads: 'Удалённые вакансии Working Nomads',
  arbeitnow: 'Вакансии Германии и ЕС',
  hn: 'Ежемесячный тред «Who is hiring?»',
  ats: 'Компании на Greenhouse, Lever, Ashby, Workable, Recruitee или SmartRecruiters',
  sitemap: 'Страницы вакансий с разметкой JobPosting',
  alexandria: 'Международные вакансии BlitzAPI через Firecrawl; нужен свой ключ, кредиты за запись',
};
const KIND_GROUPS: Array<{ title: string; kinds: string[] }> = [
  { title: 'Ленты и каналы', kinds: ['rss', 'telegram', 'telegram-account', 'imap', 'webhook'] },
  { title: 'Биржи и сайты вакансий', kinds: ['kwork', 'hh', 'trudvsem', 'remoteok', 'remotive', 'workingnomads', 'arbeitnow', 'hn', 'alexandria'] },
  { title: 'Сайты компаний', kinds: ['ats', 'sitemap'] },
];

const STATUS_LABELS: Record<string, string> = {
  new: 'новый',
  interesting: 'интересно',
  applied: 'откликнулся',
  in_work: 'в работе',
  delivered: 'доставлен',
  rejected: 'отклонён',
  failed: 'ошибка',
};

const STYLE = `
${themeStyleBlock()}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; color-scheme: light dark; }
/* Every text field, select and textarea looks the same unless a component says otherwise:
   :where() keeps these rules at zero specificity, so a class rule always wins. */
:where(input:not([type=checkbox], [type=radio], [type=hidden], [type=range], [type=file], [type=submit], [type=button], [type=color]), select, textarea) {
  min-height: var(--control-h);
  padding: 0 14px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--bg);
  color: var(--ink);
  font: inherit;
  font-size: 13px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
:where(textarea) { padding: 10px 14px; border-radius: 14px; line-height: 1.5; }
:where(input, select, textarea):hover { border-color: var(--line-strong); }
:where(input, select, textarea):focus { outline: none; border-color: var(--muted); box-shadow: var(--focus-ring); }
:where(input, select, textarea):disabled { background: var(--soft); color: var(--muted); }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PT Sans", "Noto Sans", "DejaVu Sans", "Helvetica Neue", Arial, sans-serif;
  letter-spacing: -0.01em;
  -webkit-font-smoothing: antialiased;
  font-variant-numeric: tabular-nums;
}
@keyframes fadeIn {
  from { opacity: 0; transform: translateY(3px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes pulse-dot {
  0% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.45); }
  70% { box-shadow: 0 0 0 5px rgba(16, 185, 129, 0); }
  100% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0); }
}
/* Layout grid: header, main content, and footer share the exact same bounds */
.top,
main,
footer {
  max-width: 1040px;
  width: 100%;
  margin-left: auto;
  margin-right: auto;
  box-sizing: border-box;
  padding-left: 24px;
  padding-right: 24px;
}
main {
  padding-top: 0;
  padding-bottom: 80px;
  min-height: calc(100vh - 180px);
  display: flex;
  flex-direction: column;
}
.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-top: 14px;
  padding-bottom: 0;
  margin-bottom: 14px;
}
.top-brand-group {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.brand {
  text-decoration: none;
  color: var(--ink);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: opacity 0.15s ease;
}
.brand:hover { opacity: 0.8; }
.brand-logo-svg {
  height: 24px;
  width: auto;
  display: block;
}
.source-error-tooltip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--bad-ink);
  background: var(--bad-soft);
  border: 1px solid var(--bad-line);
  border-radius: 3px;
  padding: 2px 6px;
  margin-top: 4px;
  cursor: help;
  max-width: 100%;
}
.source-error-tooltip .info-icon {
  font-weight: 700;
  border: 1px solid currentColor;
  border-radius: 50%;
  width: 12px;
  height: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  line-height: 1;
}
.nav { display: flex; gap: 20px; margin-left: 12px; align-items: center; }
.nav a {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--muted);
  text-decoration: none;
  padding: 1px 0 2px;
  border-bottom: 2px solid transparent;
  transition: color 0.15s ease, border-color 0.15s ease;
}
.nav a:hover { color: var(--ink); text-decoration: none; }
.nav a.active { color: var(--ink); border-color: var(--ink); }
/* One-button color theme toggle in the header: shows the icon of the theme a click leads to. */
.theme-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  flex: none;
  transition: color 0.15s ease;
}
.theme-btn:hover { color: var(--ink); background: transparent; }
.theme-btn:focus-visible { outline: none; box-shadow: var(--focus-ring); }
.theme-icon-moon { display: none; }
:root[data-theme="dark"] .theme-icon-moon { display: block; }
:root[data-theme="dark"] .theme-icon-sun { display: none; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .theme-icon-moon { display: block; }
  :root:not([data-theme="light"]) .theme-icon-sun { display: none; }
}
.actions { margin-left: auto; display: flex; gap: 8px; align-items: center; }
.btn-submit {
  height: 34px;
  min-height: 34px;
  padding: 0 14px 0 10px;
  border-radius: 9999px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 500;
  box-sizing: border-box;
}
.btn-submit .btn-plus {
  font-size: 16px;
  font-weight: 600;
  line-height: 1;
  display: inline-block;
}
.btn-submit .btn-label {
  display: inline;
}
.auth-handle { font-size: 12.5px; font-weight: 600; color: var(--ink); }
.user-menu-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.user-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  min-height: 34px;
  padding: 0 12px 0 5px;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: 9999px;
  color: var(--ink);
  cursor: pointer;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  box-sizing: border-box;
  transition: background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.user-pill:hover, .user-pill[aria-expanded="true"] {
  border-color: var(--ink);
  background: var(--bg);
  box-shadow: var(--shadow-sm);
}
.user-avatar-badge {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--ink);
  color: var(--bg);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  flex-shrink: 0;
}
.user-handle-text {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chevron-svg {
  color: var(--muted);
  transition: transform 0.15s ease;
}
.user-pill[aria-expanded="true"] .chevron-svg {
  transform: rotate(180deg);
}
.user-menu-dropdown {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  min-width: 220px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 6px;
  box-shadow: var(--shadow-md);
  z-index: 100;
}
.user-menu-info {
  padding: 8px 10px;
}
.user-menu-name {
  font-weight: 600;
  font-size: 13px;
  color: var(--ink);
}
.user-menu-role {
  font-size: 11px;
  color: var(--muted);
  margin-top: 2px;
}
.user-menu-sep {
  height: 1px;
  background: var(--line);
  margin: 4px 0;
}
.user-menu-link {
  display: block;
  padding: 7px 10px;
  border-radius: 5px;
  font-size: 12.5px;
  color: var(--ink);
  text-decoration: none;
  transition: background 0.1s ease;
}
.user-menu-link:hover {
  background: var(--surface-hover);
  text-decoration: none;
}
.user-menu-link.danger {
  color: var(--bad-ink);
}
.user-menu-link.danger:hover {
  background: var(--bad-soft);
}
.user-menu-logout {
  margin: 0;
}
.user-menu-logout .user-menu-link {
  width: 100%;
  border: 0;
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.user-menu-logout .user-menu-link:hover {
  background: var(--bad-soft);
}
.auth-signin-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 16px;
  border-radius: 9999px;
  font-size: 12.5px;
  font-weight: 500;
}
.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 24px;
}
h1 {
  font-size: 26px;
  line-height: 1.2;
  letter-spacing: -0.03em;
  margin: 0 0 4px;
  font-weight: 600;
}
h2 {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  margin: 0 0 10px;
  font-weight: 600;
}
p { margin: 0; }
a { color: var(--ink); text-decoration: none; transition: color 0.15s ease; }
a:hover { text-decoration: underline; }
.muted { color: var(--muted); }
.small { font-size: 12px; }
.filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 0;
  min-width: 0;
}
.metrics { display: flex; flex-wrap: wrap; gap: 32px; margin: 0 0 32px; }
.metric b {
  display: block;
  font-size: 24px;
  line-height: 1.15;
  letter-spacing: -0.03em;
  font-weight: 700;
}
.metric span { font-size: 12px; color: var(--muted); margin-top: 2px; display: block; }
.inline { display: inline; }
.chips { display: flex; gap: 14px; flex-wrap: wrap; min-width: 0; align-items: center; }
.chip {
  font-size: 12px;
  font-weight: 500;
  border: none;
  border-radius: 0;
  padding: 2px 0;
  text-decoration: none;
  color: var(--muted);
  background: transparent;
  white-space: nowrap;
  transition: color 0.15s ease;
}
.chip:hover {
  color: var(--ink);
  text-decoration: underline;
  text-underline-offset: 3px;
  background: transparent;
}
.chip:active { transform: none; }
.chip.active {
  background: transparent;
  color: var(--ink);
  border: none;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
  box-shadow: none;
}
.search { display: flex; gap: 6px; margin-left: auto; }
.search input { width: 200px; min-width: 0; min-height: 32px; font-size: 12.5px; }
.search button { flex: 0 0 auto; }
@keyframes skeletonShimmer {
  0% { background-position: -200% 0; }
  100% { background-position: 200% 0; }
}
.skeleton {
  background: linear-gradient(90deg, var(--line) 25%, var(--surface-hover) 50%, var(--line) 75%);
  background-size: 200% 100%;
  animation: skeletonShimmer 1.5s ease-in-out infinite;
  border-radius: 4px;
}
dialog[open] {
  animation: modalEntrance 0.12s ease-out;
}
@keyframes modalEntrance {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
dialog::backdrop {
  background: var(--backdrop);
}
.list { border-top: 1px solid var(--line); }
.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 16px;
  padding: 11px 0;
  border-bottom: 1px solid var(--line);
  text-decoration: none;
  color: inherit;
  transition: opacity 0.15s ease;
}
/* Hover only where there is a pointer: on a phone the tap state would stick. */
@media (hover: hover) {
  .row:hover { text-decoration: none; opacity: 0.72; }
  .row:hover .row-title { text-decoration: underline; }
}
.row-title {
  font-weight: 600;
  font-size: 14.5px;
  line-height: 1.32;
  letter-spacing: -0.015em;
}
.row-meta {
  color: var(--muted);
  font-size: 12px;
  margin-top: 2px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.row-side {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
}
.score {
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-weight: 700;
  color: var(--ink);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.dot {
  display: inline-block;
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  margin-right: 6px;
  vertical-align: 1px;
  background: var(--dot-muted);
}
.dot.ok {
  background: var(--emerald);
  animation: pulse-dot 2.4s infinite cubic-bezier(0.45, 0, 0.55, 1);
}
.dot.err {
  background: var(--rose);
  box-shadow: 0 0 0 2px var(--bad-line);
}
.dot.warn { background: var(--amber); }
.dot.info { background: var(--info); }
.search-hero {
  margin: 4px 0 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.search-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}
.search-bar {
  display: flex;
  align-items: center;
  position: relative;
  width: 100%;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 9999px;
  padding: 5px 6px 5px 8px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.search-bar:focus-within {
  border-color: var(--muted);
  box-shadow: var(--focus-ring);
}
.search-input-wrap {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  align-items: center;
}
.search-input-wrap input {
  width: 100%;
  padding: 8px 36px 8px 36px;
  border: none;
  border-radius: 9999px;
  font: inherit;
  font-size: 13.5px;
  background: transparent;
  color: var(--ink);
  outline: none;
  /* The pill around it shows focus; the field itself stays bare. */
  box-shadow: none;
  min-height: 0;
}
.search-icon-svg {
  position: absolute;
  left: 10px;
  color: var(--muted);
  pointer-events: none;
}
.search-kbd {
  position: absolute;
  right: 8px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  color: var(--muted);
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 9999px;
  padding: 1px 7px;
  pointer-events: none;
  line-height: 1.4;
}
.search-clear-btn {
  position: absolute;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  color: var(--muted);
  text-decoration: none;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.search-clear-btn:hover {
  color: var(--ink);
  background: var(--surface-hover);
  text-decoration: none;
}
.search-actions-inside {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-right: 2px;
}
.search-btn-inside {
  padding: 6px 16px;
  font-size: 12.5px;
  border-radius: 9999px;
  white-space: nowrap;
}
.search-rss-inside {
  padding: 6px 14px;
  font-size: 12px;
  border-radius: 9999px;
  white-space: nowrap;
}
.search-meta-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  padding: 6px 2px 2px;
  color: var(--muted);
}
.search-meta-bar strong {
  color: var(--ink);
}
.search-meta-clear {
  color: var(--muted);
  font-size: 12px;
  text-decoration: underline;
  margin-left: auto;
}
.search-meta-clear:hover {
  color: var(--ink);
}
.search-suggestions {
  display: none;
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 12px 14px;
  box-shadow: var(--shadow-md);
  z-index: 90;
}
.search-suggestions.active {
  display: block;
}
.suggestions-header {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
  margin-bottom: 8px;
  padding: 0 4px;
}
.suggestions-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.suggestions-group + .suggestions-group { margin-top: 12px; }
.sug-count { color: var(--muted); font-size: 11px; }
.sug-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 12px;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: 9999px;
  font-size: 12px;
  color: var(--ink);
  text-decoration: none;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.sug-chip:hover {
  background: var(--bg);
  border-color: var(--ink);
  text-decoration: none;
}
.funnel-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  padding: 14px 0;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  background: transparent;
  margin-bottom: 28px;
}
.funnel-btn {
  background: transparent;
  border: 1px solid var(--line-strong);
  border-radius: 9999px;
  padding: 5px 14px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.funnel-btn:hover {
  color: var(--ink);
  border-color: var(--ink);
}
.funnel-btn.active {
  background: var(--surface);
  color: var(--ink);
  border-color: var(--ink);
  font-weight: 600;
}
.type-tabs {
  display: flex;
  gap: 20px;
  align-items: center;
  width: 100%;
  margin-bottom: 2px;
}
.type-tab {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--muted);
  text-decoration: none;
  padding: 4px 0;
  transition: color 0.15s ease;
}
.type-tab:hover {
  color: var(--ink);
  text-decoration: underline;
  text-underline-offset: 4px;
}
.mesh-lag-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 10px 16px;
  margin: 0;
  font-size: 13px;
  color: var(--muted);
}
.mesh-lag-notice strong {
  color: var(--ink);
}
.type-tab.active {
  color: var(--ink);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 4px;
}
.community-votes {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.vote-btn {
  background: transparent;
  border: 1px solid var(--line-strong);
  border-radius: 9999px;
  padding: 5px 14px;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  color: var(--ink);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.vote-btn:hover {
  background: var(--bg);
  border-color: var(--ink);
}
.vote-btn:active {
  transform: scale(0.97);
}
.vote-btn .vote-count {
  font-variant-numeric: tabular-nums;
  color: var(--muted);
  font-size: 11px;
}
.vote-btn-danger:hover {
  border-color: var(--bad-ink);
  color: var(--bad-ink);
}
.vote-btn.active {
  background: var(--ink);
  color: var(--bg);
  border-color: var(--ink);
}
.vote-btn.active .vote-count {
  color: var(--bg);
  opacity: 0.85;
}
.vote-btn-danger.active {
  background: var(--bad-ink);
  color: var(--bg);
  border-color: var(--bad-ink);
}
.vote-btn-danger.active .vote-count {
  color: var(--bg);
  opacity: 0.85;
}
.feed-title {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.01em;
  line-height: 1.25;
  margin: 0;
}
.intro {
  position: relative;
  display: grid;
  gap: 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  padding: 16px 18px;
  margin-bottom: 8px;
}
.intro p {
  margin: 0;
  padding-right: 56px;
  max-width: 720px;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--muted);
}
.intro-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.intent-prompt {
  display: grid;
  gap: 10px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  padding: 14px 18px;
  margin-bottom: 8px;
}
.intent-prompt p {
  margin: 0;
  max-width: 720px;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--muted);
}
.intent-prompt .btn { justify-self: start; }
.intro-action {
  display: inline-flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg);
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
}
.intro-action:hover { border-color: var(--line-strong); background: var(--surface-hover); }
.intro-action span { font-size: 12px; font-weight: 400; color: var(--muted); }
.intro-action.primary { background: var(--ink); border-color: var(--ink); color: var(--bg); }
.intro-action.primary span { color: inherit; opacity: 0.75; }
.intro-close {
  position: absolute;
  top: 12px;
  right: 14px;
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  font-size: 12px;
  color: var(--muted);
  cursor: pointer;
}
.intro-close:hover { color: var(--ink); }
.score-legend { margin: 0; font-size: 12px; color: var(--muted); }
.feed-meta { margin: 0; font-size: 13px; color: var(--muted); }
.feed-meta strong { color: var(--ink); }
.feed-meta a { color: var(--muted); text-decoration: underline; text-underline-offset: 3px; }
.score-help { font-size: 12px; color: var(--muted); }
.score-help summary { cursor: pointer; width: max-content; }
.score-help p { margin: 6px 0 0; max-width: 720px; }
.profile { max-width: 760px; display: grid; gap: 14px; }
.profile h2 { font-size: 15px; margin: 10px 0 0; }
.profile-tier { font-size: 15px; margin: 0; }
.profile-steps { margin: 0; padding-left: 20px; display: grid; gap: 6px; font-size: 13.5px; }
.tier-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.tier-table th, .tier-table td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); }
.tier-table th { color: var(--muted); font-weight: 500; }
.tier-table tr.current td { font-weight: 600; background: var(--surface); }
.sources-intro { max-width: 720px; margin: 0 0 18px; color: var(--muted); font-size: 13.5px; line-height: 1.6; }
.source-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 12px; }
.source-card { border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; display: grid; gap: 6px; min-width: 0; }
.source-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; min-width: 0; }
.source-card-title { font-weight: 600; color: var(--ink); text-decoration: none; overflow-wrap: anywhere; }
.source-card-title:hover { text-decoration: underline; }
.source-scope { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.source-card-meta { font-size: 12.5px; color: var(--muted); }
.source-card-meta strong { color: var(--ink); }
.source-card-meta a { color: var(--muted); }
.sources-cta { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 20px; }
.admin-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; }
.admin-tile { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; }
.admin-tile-label { font-size: 12px; color: var(--muted); }
.admin-tile-value { font-size: 24px; font-weight: 700; letter-spacing: -0.02em; margin-top: 2px; }
.admin-tile-hint { font-size: 12px; color: var(--muted); }
.admin-section { margin-top: 32px; }
.admin-nav { margin: 12px 0 20px; }
.admin-section h2 { font-size: 15px; margin: 0 0 10px; }
.admin-chart { display: flex; align-items: flex-end; gap: 6px; height: 180px; padding-top: 8px; border-bottom: 1px solid var(--line); }
.admin-bar { flex: 1; display: flex; flex-direction: column; align-items: center; height: 100%; }
.admin-bar-stack { flex: 1; width: 100%; display: flex; flex-direction: column; justify-content: flex-end; }
.admin-bar-day { font-size: 11px; color: var(--muted); margin-top: 4px; }
.seg { display: block; width: 100%; }
.seg.gigs { background: var(--ink); }
.seg.jobs { background: var(--muted); }
.seg.rejected { background: var(--rose); opacity: 0.6; }
.admin-legend { display: flex; gap: 10px; align-items: center; font-size: 12px; color: var(--muted); margin-bottom: 6px; }
.admin-legend .seg { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.admin-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.admin-table th, .admin-table td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); }
.admin-table th { color: var(--muted); font-weight: 500; }
.admin-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.activity-table .activity-group td { color: var(--muted); font-size: 12px; padding-top: 14px; }
.admin-links { display: flex; flex-wrap: wrap; gap: 8px; }
.connect-card { max-width: 520px; margin: 40px auto; border: 1px solid var(--line); border-radius: 12px; padding: 24px; display: grid; gap: 10px; }
.connect-card h1 { font-size: 20px; margin: 0; }
.connect-card p { margin: 0; line-height: 1.6; }
.similar { margin-top: 40px; }
.similar h2 { font-size: 15px; margin: 0 0 4px; }
.lead-facts, .lead-origin { margin: 0 0 22px; }
.lead-facts h2, .lead-origin h2 { font-size: 15px; margin: 0 0 8px; }
.fact-list { margin: 0; }
.fact-list > div {
  display: grid;
  grid-template-columns: 9rem minmax(0, 1fr);
  gap: 8px 16px;
  padding: 5px 0;
  border-bottom: 1px solid var(--line);
  font-size: 13.5px;
}
.fact-list dt { color: var(--muted); margin: 0; }
.fact-list dd { margin: 0; overflow-wrap: anywhere; }
.similar-links { list-style: none; padding: 0; margin: 8px 0 0; display: grid; gap: 8px; }
.similar-links a { color: var(--ink); }
.catalog-facts { margin: 8px 0 0; line-height: 1.55; max-width: 68ch; }
.load-more a.loading { opacity: 0.5; pointer-events: none; }
.load-more { display: flex; justify-content: center; padding: 20px 0 8px; }
.btn-plus { display: none; }
.filters > summary { display: none; }
.filter-rss { display: none; }
.filter-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin-top: 2px; }
.custom-dropdown {
  position: relative;
  display: inline-block;
}
.custom-dropdown-btn {
  height: 28px;
  min-height: 28px;
  padding: 0 6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;
  transition: color 0.15s ease, background 0.15s ease;
  white-space: nowrap;
}
.custom-dropdown-btn:hover,
.custom-dropdown-btn[aria-expanded="true"] {
  color: var(--ink);
  background: var(--surface-hover);
}
.custom-dropdown-btn.active {
  color: var(--ink);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 4px;
}
.custom-dropdown-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.custom-dropdown-chevron {
  color: var(--muted);
  transition: transform 0.15s ease;
  flex-shrink: 0;
}
.custom-dropdown-btn[aria-expanded="true"] .custom-dropdown-chevron {
  transform: rotate(180deg);
}
.custom-dropdown-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  min-width: 100%;
  max-width: 280px;
  max-height: 280px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 8px;
  box-shadow: var(--shadow-md);
  z-index: 120;
  padding: 4px;
  overflow-y: auto;
  box-sizing: border-box;
}
.dropdown-filter-search {
  width: 100%;
  padding: 6px 9px;
  font-size: 12px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--bg);
  color: var(--ink);
  margin-bottom: 4px;
  box-sizing: border-box;
  outline: none;
}
.dropdown-filter-search:focus {
  border-color: var(--line-strong);
}
.custom-dropdown-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border-radius: 5px;
  border: none;
  background: transparent;
  font: inherit;
  font-size: 12.5px;
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
  transition: background 0.1s ease;
}
.custom-dropdown-item:hover {
  background: var(--surface-hover);
}
.custom-dropdown-item.selected {
  font-weight: 600;
  background: var(--soft);
}
.custom-dropdown-count {
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: var(--muted);
  background: transparent;
  border: none;
  padding: 0;
  line-height: 1.5;
  margin-left: auto;
}
.custom-dropdown-item .check-svg {
  color: var(--ink);
  flex-shrink: 0;
  margin-left: auto;
}
.filter-bar select {
  height: 28px;
  min-height: 28px;
  padding: 0 24px 0 6px;
  border: none;
  border-radius: 5px;
  background: transparent url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%2371717a' stroke-width='1.5'/%3E%3C/svg%3E") no-repeat right 6px center;
  color: var(--muted);
  font: inherit;
  font-size: 12.5px;
  appearance: none;
  cursor: pointer;
}
.filter-bar select:hover { color: var(--ink); background-color: var(--surface-hover); }
.filter-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  min-height: 28px;
  padding: 0 6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;
  transition: color 0.15s ease, background 0.15s ease, font-weight 0.15s ease;
}
.filter-check:hover {
  color: var(--ink);
  background: var(--surface-hover);
}
.filter-check.active {
  color: var(--ink);
  font-weight: 600;
}
.filter-check input { margin: 0; accent-color: var(--ink); }
.filter-reset { font-size: 13px; color: var(--muted); }
.filter-apply { display: none; }
.active-filters {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 10px;
  margin: 0 0 8px;
  font-size: 12.5px;
  color: var(--muted);
}
.active-filters-label { font-weight: 600; color: var(--ink); white-space: nowrap; }
.active-filter-list { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.active-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 24px;
  padding: 2px 5px 2px 8px;
  border: 1px solid var(--line);
  border-radius: 9999px;
  background: var(--soft);
  color: var(--ink);
  white-space: nowrap;
}
.active-filter-chip-label { color: var(--muted); font-size: 11.5px; }
.active-filter-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-left: 1px;
  border-radius: 50%;
  color: var(--muted);
  font-size: 11px;
  line-height: 1;
  text-decoration: none;
}
.active-filter-remove:hover { color: var(--ink); background: var(--surface-hover); }
.active-filters-reset { color: var(--muted); font-size: 12.5px; white-space: nowrap; }
@media (max-width: 640px) {
  .filter-bar select { flex: 1 1 calc(50% - 4px); min-width: 0; height: 40px; padding: 0 34px 0 12px; }
  .filter-check { height: 40px; }
}
.score[title] { cursor: help; }
/* Keyboard focus is always visible; the search pill shows it on the whole bar instead. */
/* Keyboard focus on links, buttons and boxes; text fields show the soft ring instead (above). */
a:focus-visible, button:focus-visible, summary:focus-visible, input[type=checkbox]:focus-visible, input[type=radio]:focus-visible {
  outline: 2px solid var(--muted);
  outline-offset: 2px;
}
.search-input-wrap input:focus-visible { outline: none; }
.skip-link {
  position: absolute;
  left: 16px;
  top: -48px;
  z-index: 1000;
  padding: 8px 14px;
  border-radius: 6px;
  background: var(--ink);
  color: var(--bg);
  font-weight: 600;
  text-decoration: none;
}
.skip-link:focus { top: 12px; }
.main-content { display: flex; flex-direction: column; }
.main-content:focus { outline: none; }
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
}
.icon-btn svg {
  flex-shrink: 0;
}
.icon-btn.icon-only {
  width: 36px;
  height: 36px;
  padding: 0;
  justify-content: center;
}
.lead-actions { display: flex; flex-direction: row; align-items: center; gap: 8px; flex-wrap: nowrap; }
.lead-actions .btn { white-space: nowrap; }
.icon-btn.done {
  color: var(--ok-ink);
  border-color: var(--ok-ink);
}
.text-warn {
  color: var(--bad-ink);
  font-weight: 500;
}
.text-ok {
  color: var(--ok-ink);
  font-weight: 500;
}
.row-sub {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.38;
  margin-top: 2px;
}
.caution-banner {
  border-left: 2px solid var(--bad-ink);
  padding: 8px 12px;
  color: var(--bad-ink);
  font-size: 13px;
  margin: 16px 0;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 8px;
}
/* Explainable scoring: a full-width card under the facts list. Tones come from the
   shared token block, so every pass/fail mark keeps readable contrast in both themes. */
.verdict {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 11px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.verdict-ok { background: var(--ok-soft); color: var(--ok-ink); }
.verdict-warn { background: var(--warn-soft); color: var(--warn-ink); }
.verdict-bad { background: var(--bad-soft); color: var(--bad-ink); }
.explain-card {
  margin: 16px 0 0;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
}
.explain-card.explain-ok { border-color: var(--ok-line); background: linear-gradient(180deg, var(--ok-soft), var(--surface) 72%); }
.explain-card.explain-warn { border-color: var(--warn-line); background: linear-gradient(180deg, var(--warn-soft), var(--surface) 72%); }
.explain-card.explain-bad { border-color: var(--bad-line); background: linear-gradient(180deg, var(--bad-soft), var(--surface) 72%); }
.explain-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.explain-head h2 { margin: 0; font-size: 13px; letter-spacing: .02em; }
.explain-group { margin-top: 12px; }
.explain-label {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: .07em;
  text-transform: uppercase;
  color: var(--muted);
}
.explain-count { font-weight: 500; letter-spacing: .02em; text-transform: none; }
.explain-line { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
.explain-item {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 4px;
  border: none;
  border-radius: 4px;
  background: transparent;
  font-size: 12px;
  color: var(--ink);
  cursor: help;
  white-space: nowrap;
}
.explain-item.pass { color: var(--ink); }
.explain-item.fail { color: var(--muted); }
.explain-mark { font-weight: 700; }
.explain-item.pass .explain-mark { color: var(--ok-ink); }
.explain-item.fail .explain-mark { color: var(--bad-ink); }
.explain-item:focus-visible { outline: none; box-shadow: var(--focus-ring); }
/* Reason tooltip: hover and keyboard focus; the note also lives in data-tip for AT. */
.explain-item::after {
  content: attr(data-tip);
  position: absolute;
  left: 0;
  bottom: calc(100% + 7px);
  z-index: 40;
  width: max-content;
  max-width: 230px;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--ink);
  color: var(--bg);
  font-size: 11.5px;
  font-weight: 400;
  line-height: 1.45;
  white-space: normal;
  text-align: left;
  box-shadow: var(--shadow-pop);
  display: none;
  opacity: 0;
  visibility: hidden;
  transform: translateY(3px);
  transition: opacity .12s ease, transform .12s ease, visibility .12s;
  pointer-events: none;
}
.explain-item:hover::after, .explain-item:focus::after { display: block; opacity: 1; visibility: visible; transform: translateY(0); }
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--surface);
  color: var(--ink);
  border: 1px solid var(--line-strong);
  border-radius: 9999px;
  padding: 6px 16px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  letter-spacing: -0.01em;
  cursor: pointer;
  text-decoration: none;
  line-height: 1.4;
  box-shadow: none;
  transition: background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.btn:hover {
  background: var(--bg);
  border-color: var(--ink);
  color: var(--ink);
  text-decoration: none;
  box-shadow: var(--shadow-sm);
}
.btn:active { transform: scale(0.97); }
.btn.btn-sm {
  padding: 4px 12px;
  font-size: 11.5px;
}
.btn.ghost {
  background: transparent;
  color: var(--ink);
  border: 1px solid var(--line-strong);
  box-shadow: none;
}
.btn.ghost:hover {
  background: var(--surface-hover);
  border-color: var(--ink);
  color: var(--ink);
  box-shadow: var(--shadow-xs);
}
.btn.ghost:active { transform: scale(0.97); }
.btn.danger { border-style: dashed; }
.btn.danger:hover { border-color: var(--bad-ink); color: var(--bad-ink); }
.btn:disabled { opacity: 0.4; cursor: default; }
.empty {
  border: 1px dashed var(--line);
  border-radius: 4px;
  padding: 44px 20px;
  text-align: center;
  color: var(--muted);
  background: transparent;
}
.empty h2 {
  color: var(--ink);
  font-size: 15px;
  text-transform: none;
  letter-spacing: -0.01em;
  margin-bottom: 6px;
}
.empty p { max-width: 460px; margin: 0 auto 16px; font-size: 13px; }
.crumbs { font-size: 12.5px; color: var(--muted); margin-bottom: 10px; }
.crumbs a { color: var(--muted); }
.prose { max-width: 720px; margin-top: 36px; }
/* Contribute page: three connect-a-source cards. */
.paths { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 16px; }
@media (max-width: 900px) { .paths { grid-template-columns: minmax(0, 1fr); } }
.path { border: 1px solid var(--line); border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.path-head { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 13.5px; }
.path-icon { color: var(--ok-ink); font-weight: 700; }
.path-time { margin-left: auto; font-size: 11px; color: var(--muted); background: var(--soft); border-radius: 5px; padding: 2px 7px; white-space: nowrap; }
.path p { margin: 0; font-size: 12.5px; color: var(--muted); }
.path pre { margin: 0; background: var(--soft); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; font: 12px/1.6 ui-monospace, "SF Mono", Consolas, monospace; overflow-x: auto; }
.path-get { margin-top: auto; font-size: 12px; color: var(--muted); border-top: 1px dashed var(--line); padding-top: 8px; }
.path-get b { color: var(--ink); font-weight: 500; }
.prose h2 { font-size: 17px; text-transform: none; letter-spacing: -0.01em; color: var(--ink); margin: 28px 0 8px; }
.prose p, .prose li { font-size: 14px; line-height: 1.65; color: var(--ink); }
.prose p { margin: 0 0 12px; }
.prose ul { margin: 0 0 12px; padding-left: 20px; }
.prose pre { overflow-x: auto; max-width: 100%; -webkit-overflow-scrolling: touch; }
.faq details { border-bottom: 1px solid var(--line); padding: 12px 0; }
.faq summary { cursor: pointer; font-weight: 600; font-size: 14px; }
.faq details p { margin: 8px 0 0; }
.chip-links { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.chip-links a { border: 1px solid var(--line); border-radius: 9999px; padding: 5px 12px; font-size: 13px; color: var(--ink); text-decoration: none; }
.chip-links a:hover { background: var(--surface-hover); }
/* SEO catalog index (/catalog): title stacked ABOVE the description. Scoped to
   .catalog-grid so the sources catalog (which reuses .catalog-card as a flex row
   with a side action) keeps its own layout — the two used to collide. */
.catalog-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; margin-top: 12px; }
.catalog-grid .catalog-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  color: var(--ink);
  text-decoration: none;
  transition: border-color .15s ease, box-shadow .15s ease, transform .15s ease;
}
.catalog-grid .catalog-card:hover {
  border-color: var(--line-strong);
  background: var(--surface-hover);
  transform: translateY(-1px);
  box-shadow: var(--shadow-sm);
}
.catalog-grid .catalog-card:focus-visible { outline: none; box-shadow: var(--focus-ring); }
.catalog-card-title { display: block; font-size: 14px; font-weight: 600; line-height: 1.35; }
.catalog-card-desc { display: block; font-size: 12.5px; color: var(--muted); line-height: 1.5; }
.rs-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 8px 0 8px; }
.rs-kpi { border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; }
.rs-kpi b { display: block; font-size: 22px; letter-spacing: -0.02em; color: var(--ink); }
.rs-kpi span { font-size: 12.5px; color: var(--muted); }
.rs-section { margin-top: 36px; }
.rs-section > h2 { font-size: 17px; text-transform: none; letter-spacing: -0.01em; color: var(--ink); margin-bottom: 6px; }
.rs-chart { margin-top: 12px; }
.rs-row { display: grid; grid-template-columns: minmax(110px, 30%) 1fr minmax(96px, auto); align-items: center; gap: 12px; padding: 7px 0; border-bottom: 1px solid var(--line); }
.rs-label { font-size: 13px; line-height: 1.3; overflow-wrap: anywhere; }
.rs-label a { color: var(--ink); }
.rs-track { position: relative; height: 12px; background: var(--soft); border-radius: 9999px; }
.rs-band { position: absolute; top: 0; bottom: 0; background: color-mix(in srgb, var(--emerald) 35%, transparent); border-radius: 9999px; }
.rs-fill { position: absolute; left: 0; top: 0; bottom: 0; background: color-mix(in srgb, var(--emerald) 55%, transparent); border-radius: 9999px; }
.rs-dot { position: absolute; top: 50%; width: 12px; height: 12px; margin: -6px 0 0 -6px; background: var(--emerald); border: 2px solid var(--bg); border-radius: 50%; box-sizing: border-box; }
.rs-ci { position: absolute; top: 50%; height: 2px; margin-top: -1px; background: var(--ink); border-radius: 1px; }
.rs-val { text-align: right; font-size: 13px; white-space: nowrap; }
.rs-val b { display: block; color: var(--ink); }
.rs-n { font-size: 11.5px; color: var(--muted); }
.rs-legend { font-size: 12px; color: var(--muted); margin-top: 8px; }
.rs-dot-key, .rs-band-key, .rs-ci-key { display: inline-block; vertical-align: middle; margin: 0 4px 0 8px; }
.rs-ci-key { width: 22px; height: 2px; background: var(--ink); }
.rs-dot-key { width: 9px; height: 9px; border-radius: 50%; background: var(--emerald); }
.rs-band-key { width: 22px; height: 9px; border-radius: 9999px; background: color-mix(in srgb, var(--emerald) 35%, transparent); }
.rs-hist { display: flex; align-items: flex-end; gap: 4px; height: 180px; margin-top: 12px; }
.rs-hist-col { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; height: 100%; min-width: 0; }
.rs-hist-bar { width: 100%; background: color-mix(in srgb, var(--emerald) 55%, transparent); border-radius: 3px 3px 0 0; min-height: 1px; }
.rs-hist-n { font-size: 11px; color: var(--muted); margin-bottom: 3px; }
.rs-hist-x { font-size: 11px; color: var(--muted); margin-top: 4px; }
.rs-findings { list-style: none; padding: 0; margin: 10px 0; }
.rs-findings li { display: flex; gap: 12px; align-items: baseline; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid var(--line); font-size: 14px; line-height: 1.5; }
.rs-quote { flex: none; border: 1px solid var(--line); background: transparent; color: var(--muted); border-radius: 9999px; padding: 3px 10px; font-size: 12px; cursor: pointer; }
.rs-quote:hover { color: var(--ink); background: var(--surface-hover); }
.rs-cite code { font-size: 12.5px; overflow-wrap: anywhere; }
.rs-section-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 12px; }
.rs-head-actions { display: flex; align-items: center; gap: 8px; }
.rs-toggle-group { display: inline-flex; border: 1px solid var(--line); border-radius: 9999px; padding: 2px; background: var(--surface); }
.rs-toggle-pill { border: none; background: transparent; padding: 4px 12px; font-size: 11.5px; border-radius: 9999px; color: var(--muted); cursor: pointer; transition: all 0.15s ease; font-family: inherit; }
.rs-toggle-pill.active { background: var(--ink); color: var(--bg); font-weight: 600; }
.rs-dual-table { border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; background: var(--bg); }
.rs-dual-head { display: grid; grid-template-columns: minmax(140px, 35%) 1fr 1fr; font-size: 11.5px; font-weight: 600; color: var(--muted); padding-bottom: 6px; border-bottom: 1px solid var(--line); }
.rs-dual-row { display: grid; grid-template-columns: minmax(140px, 35%) 1fr 1fr; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 12.5px; }
.rs-dual-row:last-child { border-bottom: none; }
.rs-dual-vol, .rs-dual-cap { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.rs-bar-vol-wrap { width: 90px; height: 8px; border-radius: 9999px; background: var(--soft); overflow: hidden; display: flex; justify-content: flex-end; }
.rs-bar-vol { height: 100%; background: var(--ink); border-radius: 9999px; transition: width 0.6s cubic-bezier(0.16, 1, 0.3, 1); }
.rs-bar-cap-wrap { width: 110px; height: 10px; border-radius: 9999px; background: var(--soft); border: 1px solid var(--ink); padding: 1px; }
.rs-bar-cap { height: 100%; background: var(--emerald); border-radius: 9999px; transition: width 0.6s cubic-bezier(0.16, 1, 0.3, 1); }
.rs-transform-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.rs-transform-col { border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; background: var(--bg); }
.rs-transform-title { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 600; padding-bottom: 8px; border-bottom: 1px solid var(--line); margin-bottom: 8px; }
.rs-transform-list { list-style: none; padding: 0; margin: 0; font-size: 12.5px; }
.rs-transform-list li { display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid var(--line); }
.rs-transform-list li:last-child { border-bottom: none; }
.rs-diff-down { color: var(--bad-ink); font-weight: 600; font-family: monospace; }
.rs-diff-up { color: var(--ok-ink); font-weight: 600; font-family: monospace; }
.rs-bump-box { border: 1px solid var(--line); border-radius: 8px; padding: 16px; background: var(--bg); overflow-x: auto; }
.rs-bump-svg { width: 100%; height: auto; display: block; }
.bump-spline { transition: d 0.45s cubic-bezier(0.4, 0, 0.2, 1); }
.rs-insight-card { border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; background: var(--bg); margin: 16px 0; }
.rs-insight-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.rs-insight-tag { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
.rs-insight-text { font-size: 13px; line-height: 1.6; color: var(--ink); margin: 0; }
.rs-mono { font-family: monospace; }
@media (max-width: 640px) {
  .rs-transform-grid { grid-template-columns: 1fr; }
  .rs-dual-head, .rs-dual-row { grid-template-columns: 1fr; gap: 6px; }
  .rs-dual-vol, .rs-dual-cap { justify-content: flex-start; }
  .rs-row { grid-template-columns: 1fr minmax(84px, auto); }
  .rs-track { grid-column: 1 / -1; grid-row: 2; }
  .rs-findings li { flex-direction: column; }
  .rs-hist-n { display: none; }
}
.detail-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 260px;
  gap: 36px;
  margin-top: 26px;
}
.detail-grid > * { min-width: 0; }
.lead-text {
  font-size: 15px;
  line-height: 1.7;
  margin: 10px 0 0;
  color: var(--ink);
  max-width: 72ch;
  overflow-wrap: anywhere;
}
.lead-text p { margin: 0 0 12px; }
.lead-text ul { margin: 0 0 12px; padding-left: 20px; }
.lead-text li { margin: 2px 0; }
.lead-text a { color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }
.lead-text .lead-heading { margin-bottom: 4px; font-weight: 600; }
.lead-text .redacted { padding: 0 6px; border-radius: 4px; background: var(--soft); color: var(--muted); font-size: 13px; }
.lead-text .redacted-btn {
  display: inline-block;
  vertical-align: middle;
  padding: 1px 8px;
  border: 1px dashed var(--line-strong);
  border-radius: 4px;
  background: var(--soft);
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.lead-text .redacted-btn:hover {
  background: var(--surface-hover);
  color: var(--ink);
  border-color: var(--ink);
}
.contacts-hidden-link {
  color: var(--muted);
  text-decoration: underline;
  text-decoration-style: dotted;
  cursor: pointer;
}
.contacts-hidden-link:hover {
  color: var(--ink);
}
.lead-tags { display: flex; flex-wrap: wrap; gap: 4px 10px; margin-top: 4px; }
.lead-tags .tag { padding: 0; border: none; background: transparent; font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-style: normal; font-size: 12px; color: var(--muted); }
.meta-list { margin: 0; }
.meta-list div {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
}
.meta-list dt { color: var(--muted); }
.meta-list dd { margin: 0; text-align: right; word-break: break-word; font-weight: 500; }
.meta-list a { color: var(--ink); }
.reasons { margin: 8px 0 0; padding-left: 18px; font-size: 12px; color: var(--muted); }
.reasons li { margin: 3px 0; }
section { margin-bottom: 32px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th {
  text-align: left;
  font-size: 10.5px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  font-weight: 600;
  padding: 0 10px 10px;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
td { padding: 10px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
tr:last-child td { border-bottom: 0; }
table a { color: inherit; text-decoration: none; }
table a:hover { text-decoration: underline; }
.error { color: var(--bad-ink); font-weight: 600; }
.back {
  display: inline-block;
  margin-bottom: 16px;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 500;
  transition: all 0.15s ease;
}
.back:hover { color: var(--ink); text-decoration: none; transform: translateX(-2px); }
.form { display: grid; gap: 14px; max-width: 720px; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.field { display: grid; gap: 5px; color: var(--muted); font-size: 12px; }
.field input, .field select, .field textarea { width: 100%; }
fieldset {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 16px;
  margin: 0;
  display: grid;
  gap: 12px;
  background: var(--surface);
}
legend {
  font-size: 10.5px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  font-weight: 600;
  padding: 0 6px;
}
.hint { color: var(--muted); font-size: 12px; }
.kind-picker { display: grid; gap: 14px; }
.profile-progress { border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 16px; background: var(--surface); }
.profile-progress-head { margin-bottom: 8px; }
.profile-bar { height: 6px; border-radius: 3px; background: var(--soft); overflow: hidden; }
.profile-bar span { display: block; height: 100%; background: var(--ink); }
.profile { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; }
.profile-table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
.profile-table td { padding: 8px 6px; border-top: 1px solid var(--line); vertical-align: top; }
.profile-points { font-weight: 600; white-space: nowrap; width: 48px; }
.profile-points.neg { color: var(--danger); }
.profile-status.credited { color: var(--ok-ink); }
.profile-status.hidden { color: var(--bad-ink); }
.ui-icon { flex: none; vertical-align: -3px; }
.btn .ui-icon { margin-right: 6px; }
.btn.icon-only .ui-icon { margin-right: 0; }
.tg-explain { border: 1px solid var(--line); border-radius: 10px; padding: 10px 14px; background: var(--surface); }
.tg-explain summary { cursor: pointer; color: var(--muted); }
.tg-explain[open] summary { margin-bottom: 8px; }
.tg-explain p { margin: 0; }
.tg-explain ul { margin: 6px 0 0; padding-left: 18px; }
.tg-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 6px; }
.tg-head h3 { margin: 0; font-size: 13px; color: var(--muted); font-weight: 600; }
.tg-list { list-style: none; padding: 0; margin: 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
.tg-row { display: flex; align-items: center; gap: 12px; padding: 10px 14px; flex-wrap: wrap; }
.tg-row + .tg-row { border-top: 1px solid var(--line); }
.tg-row-icon { flex: none; width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; background: var(--soft); color: var(--ink); font-size: 13px; font-weight: 600; }
.tg-row-main { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
.tg-row-meta { font-size: 12px; color: var(--muted); text-align: right; }
.tg-row .profile-status { font-size: 12px; }
.tg-empty { color: var(--muted); font-size: 13px; margin: 0; }
.tg-connect:empty { display: none; }
.tg-qr { margin-top: 12px; display: grid; gap: 8px; justify-items: start; }
.tg-qr[hidden], .tg-qr [hidden] { display: none; }
.tg-qr img { background: var(--qr-bg); border-radius: 8px; border: 1px solid var(--line); max-width: 100%; height: auto; }
.tg-qr ol { margin: 0; padding-left: 18px; }
.tg-source-form { display: grid; gap: 10px; border: 1px solid var(--line); border-radius: 10px; padding: 14px; }
.tg-source-form[hidden] { display: none; }
.spinner { display: inline-block; width: 18px; height: 18px; border: 2px solid var(--line); border-top-color: var(--ink); border-radius: 50%; animation: spin 0.8s linear infinite; vertical-align: middle; }
.spinner.tiny { width: 12px; height: 12px; border-width: 1.5px; }
@keyframes spin { to { transform: rotate(360deg); } }
.tg-qr-placeholder { width: 220px; height: 220px; border-radius: 8px; border: 1px dashed var(--line); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; background: var(--surface); color: var(--muted); font-size: 13px; text-align: center; padding: 16px; box-sizing: border-box; }
.tg-qr-placeholder[hidden] { display: none; }
.tg-folders-loading { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; }
.tg-folders-loading[hidden] { display: none; }
.tg-source-form label { display: grid; gap: 4px; font-size: 13px; }
.tg-source-form .tg-form-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.tg-folders-container { margin: -4px 0 2px; }
.tg-folders-chips { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 4px; }
.tg-folder-chip { font-size: 12px; padding: 3px 8px; border-radius: 6px; border: 1px dashed var(--line); background: var(--surface); color: var(--ink); cursor: pointer; transition: all 0.15s ease; }
.tg-folder-chip:hover { border-color: var(--ink); background: var(--soft); }
.confirm-dialog { border: 1px solid var(--line); border-radius: 12px; padding: 20px; max-width: min(420px, calc(100vw - 32px)); background: var(--bg); color: var(--ink); }
.confirm-dialog::backdrop { background: var(--backdrop); }
.confirm-dialog h3 { margin: 0 0 6px; font-size: 16px; }
.confirm-dialog p { margin: 0 0 16px; font-size: 13px; color: var(--muted); }
.confirm-dialog .confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
/* Shared dialog shell. Replaces per-dialog inline style strings so every modal
   inherits the theme tokens and the same elevation. */
.dialog-card {
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--bg);
  color: var(--ink);
  padding: 24px;
  max-width: 480px;
  width: calc(100vw - 32px);
  box-shadow: var(--shadow-dialog);
}
.dialog-card.compact { max-width: 400px; }
.dialog-card::backdrop { background: var(--backdrop); }
.dialog-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.dialog-head h3 { margin: 0; font-size: 16px; font-weight: 600; }
.dialog-close { background: none; border: 0; color: var(--muted); cursor: pointer; font-size: 22px; line-height: 1; padding: 0; }
.dialog-close.compact { font-size: 18px; }
.dialog-intro { font-size: 13px; line-height: 1.55; margin: 0 0 20px; }
.dialog-actions { display: grid; gap: 12px; }
.dialog-github { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 10px 14px; font-size: 13.5px; font-weight: 600; text-decoration: none; }
.form-grid { display: grid; gap: 14px; }
.form-row { display: grid; gap: 5px; }
.form-label { font-size: 12px; color: var(--muted); }
.form-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
/* Toast: dynamic state is a class, not inline CSS. */
.toast {
  position: fixed;
  bottom: 24px;
  right: 24px;
  z-index: 9999;
  max-width: 360px;
  padding: 12px 18px;
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.4;
  box-shadow: var(--shadow-pop);
  background: var(--ink);
  color: var(--bg);
  opacity: 0;
  transform: translateY(8px);
  transition: opacity 0.2s ease, transform 0.2s ease;
  pointer-events: none;
}
.toast.error { background: var(--bad-ink); }
.toast.visible { opacity: 1; transform: translateY(0); }
.footer-desc { margin: 8px 0 0; }
.center-actions { display: flex; gap: 8px; justify-content: center; margin-top: 14px; }
.form-max { max-width: 760px; }
.notice-inline { color: var(--muted); margin-top: 2px; }
/* Sources catalog (/sources/catalog): a row with a side action. Scoped away from
   the SEO .catalog-grid cards so the shared class names never override each other. */
.sources-catalog .catalog-grid { grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 10px; }
.sources-catalog .catalog-card { display: flex; flex-direction: row; gap: 12px; align-items: flex-start; justify-content: space-between; padding: 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
.sources-catalog .catalog-card-body { min-width: 0; }
.sources-catalog .catalog-card-title { font-weight: 600; font-size: 14px; }
.sources-catalog .catalog-card-meta { font-size: 12px; color: var(--muted); margin-top: 2px; }
.sources-catalog .catalog-card-desc { font-size: 13px; color: var(--muted); margin: 6px 0 0; line-height: 1.45; }
.sources-catalog .catalog-card-side { flex: none; }
.kind-group-title { font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin-bottom: 6px; }
.kind-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
.kind-card { position: relative; display: grid; gap: 3px; padding: 10px 12px 10px 34px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); cursor: pointer; }
.kind-card:hover { border-color: var(--muted); }
.kind-card:has(input:checked) { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }
.kind-card input { position: absolute; left: 12px; top: 12px; margin: 0; accent-color: var(--ink); }
.kind-card-name { font-weight: 600; font-size: 13.5px; color: var(--ink); }
.kind-card-hint { font-size: 12px; color: var(--muted); line-height: 1.4; }
.type-selector {
  display: inline-flex;
  gap: 16px;
  align-items: center;
}
.radio-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--ink);
  cursor: pointer;
  user-select: none;
}
.radio-label input[type="radio"] {
  width: auto;
  margin: 0;
  accent-color: var(--ink);
  cursor: pointer;
}
.preview-card {
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  background: transparent;
  padding: 24px 0 32px;
  display: grid;
  gap: 16px;
  margin-top: 16px;
  margin-bottom: 48px;
}
.error-box {
  border: 1px solid var(--bad-line);
  background: var(--bad-soft);
  padding: 10px 12px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--bad-ink);
}
.lead-state-notice { margin: 12px 0 0; }
/* Extension page */
.ext-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
.ext-head .muted { margin: 6px 0 0; max-width: 620px; }
.ext-version { margin: 8px 0 0; }
.ext-download { display: inline-flex; align-items: center; gap: 7px; font-weight: 600; text-decoration: none; }
.install-steps { list-style: none; margin: 0 0 16px; padding: 0; }
.install-step { position: relative; display: flex; gap: 16px; padding-bottom: 28px; }
.install-step:last-child { padding-bottom: 0; }
.install-step:not(:last-child)::before {
  content: ''; position: absolute; left: 11.5px; top: 30px; bottom: 6px; width: 1px; background: var(--line);
}
.install-step-num {
  flex: none; width: 24px; height: 24px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--line); background: var(--surface); color: var(--ink); font-weight: 600; font-size: 12px;
}
.install-step-body { padding-top: 2px; min-width: 0; }
.install-step-title { font-weight: 600; margin-bottom: 4px; }
.ext-features { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-bottom: 28px; }
@media (max-width: 640px) { .ext-features { grid-template-columns: 1fr; } }
.ext-feature { border: 1px solid var(--line); border-radius: 10px; padding: 14px; background: var(--surface); }
.ext-feature-title { font-weight: 600; margin-bottom: 4px; }
.ext-privacy { margin: 0 0 28px; }
.ext-ping { font-size: 12px; font-weight: 600; color: var(--muted); margin: 10px 0 4px; }
.ext-ping.ok { color: var(--ok-ink); }
.ext-subhead { font-size: 13px; margin: 18px 0 0; }
.ext-source { border-top: 1px solid var(--line); padding: 12px 0; display: grid; gap: 6px; min-width: 0; }
.ext-source-title { font-weight: 600; font-size: 13px; }
.ext-source-id { display: block; font-size: 12px; padding: 6px 8px; border-radius: 6px; overflow-wrap: anywhere; word-break: break-all; }
.ext-copy { justify-self: start; font-size: 12px; padding: 5px 12px; text-decoration: none; }
.notice {
  border: 1px solid var(--line);
  background: var(--surface);
  padding: 12px 14px;
  border-radius: 6px;
  font-size: 13px;
  margin-bottom: 20px;
}
.subscription { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-bottom: 1px solid var(--line); }
.subscription code { overflow-wrap: anywhere; }
.subscription-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.subscription-actions .inline-form { display: flex; gap: 6px; margin: 0; }
.subscription-actions input[type=url] { width: 220px; max-width: 100%; min-height: 30px; font-size: 12px; padding: 0 12px; }
.btn.small { font-size: 12px; padding: 4px 10px; }
.filter-bar .btn.ghost.filter-follow {
  height: 28px;
  min-height: 28px;
  padding: 0 8px;
  font-size: 12.5px;
  border: none;
  background: transparent;
  color: var(--muted);
  box-sizing: border-box;
}
.filter-bar .btn.ghost.filter-follow:hover {
  color: var(--ink);
  background: var(--surface-hover);
  box-shadow: none;
}
.tg-connect-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 0 0 14px; }
.tg-link-card { display: grid; gap: 10px; border: 1px solid var(--line); border-radius: 10px; padding: 14px; background: var(--surface); margin-bottom: 16px; }
.tg-link-title { font-size: 13px; font-weight: 600; }
.code-block { overflow-x: auto; margin: 8px 0 12px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 14px; background: var(--soft); font-size: 12px; line-height: 1.5; }
.follow-form { display: inline; margin: 0; }
.ai-box {
  background: transparent;
  border-left: 2px solid var(--ink);
  padding: 2px 0 2px 16px;
  margin-bottom: 28px;
}
.tag,
.tag-inline {
  display: inline;
  font-style: normal;
  color: var(--muted);
  font-size: 12px;
}
.tag-grade {
  display: inline;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 11.5px;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0;
  color: var(--muted);
  line-height: 1.3;
}
pre.token {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 12px;
  overflow: auto;
  font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
  color: var(--ink);
}
[hidden] { display: none !important; }
footer {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
  margin-top: auto;
  padding-top: 72px;
  padding-bottom: 32px;
}
.footer-wrap {
  display: grid;
  grid-template-columns: 1.1fr 1.8fr 0.9fr 0.9fr;
  gap: 36px;
  align-items: flex-start;
}
@media (max-width: 900px) {
  .footer-wrap {
    grid-template-columns: 1fr;
    gap: 28px;
  }
}
.footer-bottom {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin-top: 40px;
  font-size: 12px;
  color: var(--muted);
}
.lead-company { margin: 4px 0 2px; font-size: 15px; }
.review-picker { display: inline-flex; align-items: center; min-width: 0; flex: 0 1 auto; }
.review-picker .custom-dropdown-btn { width: auto; height: 26px; min-height: 26px; padding: 0 6px; font-size: 13px; color: var(--ink); font-weight: 500; }
.review-picker .custom-dropdown-menu { max-height: 320px; min-width: 240px; max-width: min(260px, calc(100vw - 32px)); }
.review-picker a.custom-dropdown-item { text-decoration: none; color: inherit; }
.review-picker-search { width: 100%; box-sizing: border-box; margin-bottom: 4px; }
.review-nav { display: flex; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 2px 0 8px; border-bottom: 1px solid var(--line); margin-bottom: 8px; flex-shrink: 0; font-size: 13px; flex-wrap: wrap; }
.review-nav-left { display: inline-flex; align-items: center; gap: 8px; flex-wrap: nowrap; min-width: 0; }
.review-nav .back { margin-bottom: 0; min-height: 0; display: inline-flex; align-items: center; white-space: nowrap; line-height: 1.2; }
.review-nav-sep { color: var(--line-strong); }
.review-nav-right { display: flex; align-items: center; gap: 14px; font-size: 13px; color: var(--muted); flex-shrink: 0; }
.review-counter strong { color: var(--ink); }
.review-undo-inline { display: inline-flex; margin: 0; }
.review-undo-inline .link-btn, .review-help-trigger { background: none; border: 0; padding: 0; color: var(--muted); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; font: inherit; font-size: 13px; }
.review-undo-inline .link-btn:hover, .review-help-trigger:hover { color: var(--ink); }
.review-head { margin-bottom: 8px; flex-shrink: 0; }
.review-head h1 { font-size: 21px; line-height: 1.25; margin: 0 0 3px; }
.review-grid { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 32px; margin-top: 8px; }
.review-lead-col { margin-bottom: 0; }
.review-lead-scroll { }
.review-actions-col { }
.review-form { display: flex; flex-direction: column; margin: 0; padding: 0; border: 0; }
.review-shown { margin-bottom: 8px; font-size: 12.5px; color: var(--muted); line-height: 1.4; }
.review-shown strong { color: var(--ink); font-weight: 600; }
.review-fix { margin-top: 4px; font-size: 12px; }
.review-fix summary { cursor: pointer; color: var(--muted); font-size: 11.5px; text-decoration: underline; text-underline-offset: 2px; }
.review-fix summary:hover { color: var(--ink); }
.review-fix-body { padding: 4px 0 0; }
.review-fix-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.review-fix-label { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--ink); cursor: pointer; user-select: none; }
.review-answers { display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; }
.review-ans-btn { display: flex; align-items: center; justify-content: flex-start; text-align: left; gap: 10px; width: 100%; padding: 6px 12px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); color: var(--ink); cursor: pointer; box-sizing: border-box; font: inherit; transition: border-color .15s ease, background .15s ease, transform .05s ease; }
.review-ans-btn:hover, .review-ans-btn:focus, .review-ans-btn:focus-visible { outline: none; border-color: var(--ink); background: var(--bg); }
.review-ans-btn:active { transform: scale(0.99); }
.review-ans-btn-primary { border-color: var(--ink); }
.review-ans-btn-skip { border-style: dashed; }
.review-ans-num { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12.5px; font-weight: 700; color: var(--muted); width: 14px; text-align: left; flex-shrink: 0; }
.review-ans-btn:hover .review-ans-num, .review-ans-btn:focus .review-ans-num { color: var(--ink); }
.review-ans-text { display: flex; flex-direction: column; align-items: flex-start; text-align: left; min-width: 0; gap: 1px; }
.review-ans-text strong { font-size: 12.5px; font-weight: 600; line-height: 1.25; color: var(--ink); text-align: left; }
.review-ans-text small { font-size: 11px; color: var(--muted); line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: left; }
.review-issues-title { margin-top: 2px; }
.review-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 8px; }
.review-chip { display: inline-flex; align-items: center; border: 1px solid var(--line-strong); border-radius: 9999px; padding: 3px 9px; font-size: 11.5px; font-weight: 500; cursor: pointer; user-select: none; background: var(--surface); color: var(--muted); transition: all .15s ease; }
.review-chip input { display: none; }
.review-chip:has(input:checked) { background: var(--ink); color: var(--bg); border-color: var(--ink); }
.review-chip:hover { border-color: var(--ink); color: var(--ink); }
.review-note { width: 100%; box-sizing: border-box; padding: 6px 10px; font-size: 12px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); color: var(--ink); font-family: inherit; transition: border-color .15s ease; }
.review-note:focus { outline: none; border-color: var(--ink); }
.review-modal { position: fixed; inset: 0; z-index: 100; display: flex; align-items: center; justify-content: center; padding: 16px; }
.review-modal-backdrop { position: absolute; inset: 0; background: var(--backdrop); }
.review-modal-card { position: relative; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; max-width: 480px; width: 100%; padding: 20px 24px; box-shadow: var(--shadow-md); }
.review-modal-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid var(--line); }
.review-modal-head h3 { margin: 0; font-size: 16px; font-weight: 600; }
.review-help-list { margin: 0; padding-left: 18px; display: grid; gap: 6px; font-size: 13px; line-height: 1.5; color: var(--ink); }
.review-empty { margin-top: 24px; }

@media (min-width: 860px) {
  body.page-review, body:has(.review-grid) { overflow: hidden; height: 100vh; display: flex; flex-direction: column; }
  body.page-review .top, body:has(.review-grid) .top { margin-bottom: 0; padding-bottom: 8px; flex-shrink: 0; }
  body.page-review main, body:has(.review-grid) main { padding-top: 0; padding-bottom: 0; min-height: 0; flex: 1 1 auto; display: flex; flex-direction: column; overflow: hidden; }
  body.page-review footer, body:has(.review-grid) footer { display: none; }
  .review-grid { flex: 1 1 auto; min-height: 0; margin-top: 0; }
  .review-lead-col { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
  .review-lead-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding-right: 14px; }
  .review-actions-col { display: flex; flex-direction: column; min-height: 0; overflow: visible; }
}

@media (max-width: 859px) {
  .review-nav { flex-direction: row; align-items: center; justify-content: space-between; gap: 6px 12px; }
  .review-nav-left { justify-content: flex-start; flex-wrap: wrap; gap: 6px; }
  .review-nav-right { justify-content: flex-end; gap: 12px; }
  .review-picker { flex: 0 1 auto; min-width: 0; }
  .review-picker .custom-dropdown-btn { width: auto; height: 28px; min-height: 28px; font-size: 13px; padding: 0 6px; }
  .review-nav .back { min-height: 0; margin-bottom: 0; }
  .review-grid { grid-template-columns: 1fr; gap: 18px; }
  .review-lead-scroll { max-height: 42vh; overflow-y: auto; }
}
.employer-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; margin: 0 0 20px; }
.employer-stat { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; }
.employer-stat strong { display: block; font-size: 22px; font-weight: 600; line-height: 1.2; }
.employer-stat span { color: var(--muted); font-size: 12.5px; }
.employer-facts { margin: 0 0 20px; display: grid; gap: 6px; font-size: 14px; }
.employer-facts dt { display: inline; color: var(--muted); }
.employer-facts dd { display: inline; margin: 0 0 0 6px; }
.footer-lang { display: inline-flex; gap: 6px; align-items: center; }
.footer-lang a { color: var(--muted); text-decoration: none; }
.footer-lang a.current { color: var(--ink); font-weight: 600; }
.footer-col-brand {
  max-width: 320px;
}
.footer-brand {
  margin: 0 0 4px;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.45;
}
.footer-col-title {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-weight: 600;
  color: var(--ink);
  margin-bottom: 12px;
}
.footer-catalog-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px 24px;
}

@media (max-width: 640px) {
  .footer-catalog-grid {
    grid-template-columns: 1fr;
  }
}
.footer-links-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.footer-catalog-grid a, .footer-links-grid a {
  color: var(--muted);
  text-decoration: none;
  font-size: 12.5px;
  transition: color 0.15s ease;
  line-height: 1.45;
}
.footer-catalog-grid a:hover, .footer-links-grid a:hover {
  color: var(--ink);
  text-decoration: underline;
}
@media (prefers-reduced-motion: reduce) {
  *, ::before, ::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
@media (max-width: 700px) {
  .top,
  main,
  footer {
    padding-left: 16px;
    padding-right: 16px;
  }
  main {
    padding-top: 0;
    padding-bottom: 56px;
  }
  .top {
    flex-wrap: wrap;
    gap: 12px;
    padding-top: 14px;
    padding-bottom: 0;
    margin-bottom: 18px;
  }
  .nav {
    order: 3;
    width: 100%;
    margin-left: 0;
    padding-top: 8px;
    border-top: 1px solid var(--line);
    gap: 16px;
  }
  .actions {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  /* Mobile header: plus button and user avatar button are identical 34px circles.
     The .top prefix outranks the generic .btn{min-height:40px} rule below, so no
     !important is needed. */
  .top .btn-submit {
    width: 34px;
    height: 34px;
    min-width: 34px;
    min-height: 34px;
    padding: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
  }
  .top .btn-submit .btn-label {
    display: none;
  }
  .top .btn-submit .btn-plus {
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 18px;
    line-height: 1;
    margin: 0;
  }
  .top .user-pill {
    width: 34px;
    height: 34px;
    min-width: 34px;
    min-height: 34px;
    padding: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
  }
  .top .user-handle-text {
    display: none;
  }
  .top .user-pill .chevron-svg {
    display: none;
  }
  .top .user-avatar-badge {
    width: 24px;
    height: 24px;
    margin: 0;
  }
  .top .auth-signin-btn {
    height: 34px;
    min-height: 34px;
    padding: 0 14px;
    font-size: 12.5px;
    border-radius: 9999px;
  }
  .page-head { flex-direction: column; align-items: flex-start; gap: 14px; }
  .lead-actions { width: 100%; display: flex; gap: 8px; }
  .lead-actions .btn { flex: 1 1 auto; text-align: center; padding: 8px 12px; }
  .lead-actions .icon-only { flex: 0 0 40px; height: 40px; padding: 0; }
  .detail-grid { grid-template-columns: minmax(0, 1fr); gap: 28px; }
  .grid { grid-template-columns: 1fr; }
  .search-hero { margin: 4px 0 12px; gap: 8px; }
  .search-form { display: flex; flex-direction: column; gap: 12px; width: 100%; }
  .intro { padding: 12px 14px; gap: 10px; }
  .intro p { font-size: 13px; padding-right: 48px; }
  .intro-action { flex: 1 1 auto; padding: 8px 10px; }
  .intro-action span { display: none; }
  .type-tab, .chip { min-height: 40px; display: inline-flex; align-items: center; }
  .filters { display: block; margin: 0; }
  .filters > summary {
    display: inline-flex; align-items: center; gap: 8px; height: 38px; padding: 0 14px;
    border: 1px solid var(--line); border-radius: 9999px; font-size: 13px; font-weight: 500;
    color: var(--ink); cursor: pointer; list-style: none; user-select: none;
  }
  .filters > summary::-webkit-details-marker { display: none; }
  .filters[open] > summary { border-color: var(--line-strong); }
  .filters[open] .filters-chevron { transform: rotate(180deg); }
  .filters-chevron { transition: transform 0.15s ease; color: var(--muted); }
  .filters-count { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9999px; background: var(--ink); color: var(--bg); font-size: 11px; font-weight: 600; }
  .filter-bar { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .custom-dropdown { flex: 1 1 calc(50% - 4px); min-width: 130px; }
  .custom-dropdown-btn { width: 100%; justify-content: space-between; height: 38px; min-height: 38px; font-size: 14px; }
  .custom-dropdown-menu { max-width: calc(100vw - 32px); width: 100%; }
  .filter-check { flex: 1 1 calc(50% - 4px); justify-content: center; height: 38px; min-height: 38px; }
  .filter-bar .btn.ghost.filter-follow { height: 38px; min-height: 38px; padding: 0 14px; }
  .filter-rss { display: inline-flex; align-items: center; height: 38px; padding: 0 14px; border: 1px solid var(--line); border-radius: 9999px; font-size: 13px; color: var(--ink); }
  .filter-apply { display: inline-flex; align-items: center; justify-content: center; flex: 1 1 100%; height: 40px; min-height: 40px; border: 1px solid var(--ink); border-radius: 9999px; background: var(--ink); color: var(--bg); font-size: 14px; font-weight: 600; }
  .active-filters { display: block; margin-bottom: 12px; font-size: 13px; }
  .active-filters-label { font-size: 13px; }
  .active-filter-list { margin-top: 8px; }
  .active-filter-chip { min-height: 32px; padding: 4px 6px 4px 11px; font-size: 13px; }
  .active-filter-chip-label { font-size: 12px; }
  .active-filter-remove { width: 24px; height: 24px; font-size: 12px; }
  .active-filters-reset { display: inline-block; margin-top: 8px; font-size: 13px; }
  .search-bar .search-kbd, .search-bar .search-rss-inside { display: none; }
  /* The feed starts higher: a smaller title and tighter gaps above it. */
  .feed-title { font-size: 20px; }
  /* Fingers need 40 px: buttons, nav links, the back link, votes. */
  .btn { min-height: 40px; display: inline-flex; align-items: center; justify-content: center; }
  .search-input-wrap input { padding: 8px 10px 8px 30px; }
  .search-icon-svg { left: 8px; }
  .search-btn-inside { min-height: 0; padding: 6px 10px; font-size: 13px; }
  .nav a { padding: 10px 0 9px; }
  .nav { padding-top: 0; }
  .back { display: inline-flex; align-items: center; min-height: 40px; }
  .community-votes { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; overflow: visible; }
  .vote-btn { min-height: 40px; justify-content: center; }
  /* 16 px fields: iOS zooms into anything smaller. */
  .filter-bar select, .search-bar input, .field input, .field select { font-size: 16px; }
  .page-head .actions { margin-left: 0; }
  .sources-cta { display: grid; }
  .sources-cta .btn { width: 100%; }
  .search-bar { width: 100%; }
  .search-bar input { flex: 1 1 0; min-width: 0; }
  .type-tabs { overflow-x: auto; -webkit-overflow-scrolling: touch; padding-bottom: 4px; }
  .chips { overflow-x: auto; -webkit-overflow-scrolling: touch; flex-wrap: nowrap; padding-bottom: 4px; width: 100%; }
  .chip { white-space: nowrap; }
  .row { gap: 10px; padding: 10px 0; }
  .row-side { align-items: flex-start; padding-top: 1px; }
  .funnel-bar { flex-direction: column; align-items: stretch; gap: 12px; }
}
`;

/** Analytics tags for every page; empty unless the deployment configures counters. */
let analyticsHeadHtml = '';
let analyticsBodyHtml = '';
export function setAnalytics(config: AnalyticsConfig): void {
  analyticsHeadHtml = analyticsHead(config);
  analyticsBodyHtml = analyticsBody(config);
}

/**
 * Color theme: an early bootstrap that applies the saved choice before first paint
 * (no flash), and a one-button toggle in the header — light ↔ dark, persisted under
 * the same 'openradar-theme' key the research pages' bootstrap reads.
 */
const THEME_HEAD = `<script>
(function(){
  try {
    var t = localStorage.getItem('openradar-theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) {}
})();
function toggleTheme() {
  var doc = document.documentElement;
  var mode = doc.getAttribute('data-theme');
  var darkNow = mode === 'dark' || (mode !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  var next = darkNow ? 'light' : 'dark';
  doc.setAttribute('data-theme', next);
  try { localStorage.setItem('openradar-theme', next); } catch (e) {}
  var b = document.getElementById('theme-toggle');
  if (b) b.setAttribute('aria-label', next === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
}
</script>`;

/** Absolute public URL (RADAR_PUBLIC_URL) for og:image and og:url; unset on a private node. */
let publicBaseUrl: string | undefined;
export function setPublicBaseUrl(url: string | undefined): void {
  publicBaseUrl = url?.replace(/\/+$/, '') || undefined;
}

/** The footer lists the first catalog pages; the rest are one click away on /catalog. */
const FOOTER_CATALOG_SIZE = 12;

/** Quick searches under the search box. */
const QUICK_QUERIES: Record<SupportedLang, string[]> = {
  ru: ['Парсер', 'Telegram-бот', 'Лендинг', 'Дизайн', 'Тексты', 'Видео'],
  en: ['Parser', 'Telegram bot', 'Landing page', 'Design', 'Copywriting', 'Video'],
};

/** Skills offered in the feed filter: canonical names from extractTechSkills(). */
const FILTER_SKILLS = ['Python', 'JavaScript', 'TypeScript', 'React', 'Node.js', 'PHP', 'Java', 'Golang', '1С', 'Битрикс', 'WordPress', 'Tilda', 'Figma', 'SQL', 'Telegram Bot', 'Нейросети'];

/** The stylesheet is served from a content-hashed path so browsers cache it across pages. */
export const STYLE_PATH = `/assets/app.${createHash('sha256').update(STYLE).digest('hex').slice(0, 10)}.css`;
export { STYLE };

export function layout(input: {
  title: string;
  version: string;
  active?: 'leads' | 'sources' | 'extension' | 'research' | 'network' | 'employers';
  body: string;
  actions?: string;
  script?: string;
  auth?: AuthDisplay;
  lang?: SupportedLang;
  /** Extra <head> content: canonical, meta description, feed discovery. */
  head?: string;
  /** Per-page social preview. Defaults to the brand card; lead pages override it. */
  og?: {
    title?: string;
    description?: string;
    type?: string;
    url?: string;
    image?: string;
    imageAlt?: string;
  };
  bodyClass?: string;
}): string {
  const lang = input.lang ?? 'ru';
  const t = getTranslations(lang);
  const ogImagePath = lang === 'en' ? '/og-en.png' : '/og.png';
  const ogImage = input.og?.image ?? (publicBaseUrl ? `${publicBaseUrl}${ogImagePath}` : undefined);
  const ogTitle = input.og?.title ?? `${input.title} · openradar`;
  const ogType = input.og?.type ?? 'website';
  const ogAlt = input.og?.imageAlt ?? ogTitle;
  const twitterTitle = input.og?.title ?? input.title;
  const nav = (key: 'leads' | 'sources' | 'extension' | 'research' | 'network' | 'employers', label: string, href: string): string =>
    `<a href="${href}"${input.active === key ? ' class="active"' : ''}>${label}</a>`;

  const isMember = Boolean(input.auth?.handle || input.auth?.isAdmin);
  const authWidget = input.auth
    ? `
      <div class="user-menu-wrap">
        <button type="button" class="user-pill" id="user-menu-trigger" aria-haspopup="true" aria-expanded="false" onclick="
          const m = document.getElementById('user-menu-dropdown');
          if (m) {
            const exp = m.style.display !== 'none';
            m.style.display = exp ? 'none' : 'block';
            this.setAttribute('aria-expanded', String(!exp));
          }
        ">
          <span class="user-avatar-badge">${escapeHtml((input.auth.handle || 'A').slice(0, 1).toUpperCase())}</span>
          <span class="user-handle-text">${escapeHtml(input.auth.handle ? '@' + input.auth.handle : 'Admin')}</span>
          <svg class="chevron-svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div class="user-menu-dropdown" id="user-menu-dropdown" style="display:none">
          <div class="user-menu-info">
            <div class="user-menu-name">${escapeHtml(input.auth.handle ? '@' + input.auth.handle : 'Администратор')}</div>
            <div class="user-menu-role">${input.auth.isAdmin ? (lang === 'ru' ? 'Администратор' : 'Administrator') : lang === 'ru' ? 'Участник' : 'Member'}</div>
          </div>
          <div class="user-menu-sep"></div>
          ${input.auth.isAdmin ? `<a class="user-menu-link" href="/admin">${escapeHtml(lang === 'ru' ? 'Админка' : 'Admin')}</a>` : ''}
          <a class="user-menu-link" href="/me">${escapeHtml(t.navProfile)}</a>
          <a class="user-menu-link" href="/submit">${escapeHtml(lang === 'ru' ? 'Добавить по ссылке' : 'Submit by URL')}</a>
          <a class="user-menu-link" href="/extension">${escapeHtml(lang === 'ru' ? 'Браузерное расширение' : 'Browser Extension')}</a>
          <div class="user-menu-sep"></div>
          <form method="post" action="/logout" class="user-menu-logout">
            <button type="submit" class="user-menu-link danger">${escapeHtml(t.signOut)}</button>
          </form>
        </div>
      </div>
    `
    : `<button type="button" class="btn auth-signin-btn" onclick="openLoginModal()">${escapeHtml(t.signIn)}</button>`;

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(input.title)} · openradar</title>
<meta property="og:site_name" content="openradar">
<meta property="og:title" content="${escapeHtml(ogTitle)}">
<meta property="og:type" content="${escapeHtml(ogType)}">
<meta property="og:locale" content="${lang === 'en' ? 'en_US' : 'ru_RU'}">
${THEME_HEAD}
${ogImage ? `<meta property="og:image" content="${escapeHtml(ogImage)}">
<meta property="og:image:secure_url" content="${escapeHtml(ogImage)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${escapeHtml(ogAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(twitterTitle)}">
<meta name="twitter:image" content="${escapeHtml(ogImage)}">
<meta name="twitter:image:alt" content="${escapeHtml(ogAlt)}">` : `<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${escapeHtml(twitterTitle)}">`}
${input.og?.description ? `<meta property="og:description" content="${escapeHtml(input.og.description)}">
<meta name="twitter:description" content="${escapeHtml(input.og.description)}">` : ''}
${input.og?.url ? `<meta property="og:url" content="${escapeHtml(input.og.url)}">` : ''}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="alternate" type="application/rss+xml" title="${lang === 'en' ? 'openradar — fresh gigs and jobs' : 'openradar — свежие заказы и вакансии'}" href="/feed.rss">
${input.head ?? ''}
<link rel="stylesheet" href="${STYLE_PATH}">
${analyticsHeadHtml}
</head>
<body${input.bodyClass ? ` class="${escapeHtml(input.bodyClass)}"` : ''}>
<a class="skip-link" href="#main">${escapeHtml(t.skipToFeed)}</a>
${analyticsBodyHtml}
<header class="top">
  <div class="top-brand-group">
    <a class="brand" href="/" aria-label="openradar">${renderLogo({ height: 24 })}</a>
  </div>
  <nav class="nav">
    ${nav('leads', t.navLeads, '/')}
    ${nav('research', lang === 'ru' ? 'Исследования' : 'Research', '/research')}
    ${nav('sources', t.navSources, '/sources')}
    ${nav('network', lang === 'ru' ? 'Участники' : 'Participants', '/network')}
  </nav>
  <div class="actions">
    <button type="button" id="theme-toggle" class="theme-btn" onclick="toggleTheme()" aria-label="${lang === 'ru' ? 'Переключить светлую и тёмную тему' : 'Switch between light and dark theme'}" title="${lang === 'ru' ? 'Тема' : 'Theme'}">
      <svg class="theme-icon theme-icon-sun" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>
      <svg class="theme-icon theme-icon-moon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
    </button>
    ${input.actions ?? ''}${authWidget}
  </div>
</header>
<main class="main-content" id="main" tabindex="-1">
${input.body}
</main>
<footer>
  <div class="footer-wrap">
    <div class="footer-col footer-col-brand">
      <p class="footer-brand"><a href="/" aria-label="openradar">${renderLogo({ height: 16 })}</a></p>
      <p class="footer-desc">${escapeHtml(t.footerDesc)}</p>
    </div>
    <div class="footer-col">
      <div class="footer-col-title">${escapeHtml(lang === 'ru' ? 'Категории' : 'Categories')}</div>
      <div class="footer-catalog-grid">
        ${SEO_CATALOG.slice(0, FOOTER_CATALOG_SIZE).map((raw) => { const entry = localizeCatalogEntry(raw, lang); return `<a href="/catalog/${escapeHtml(entry.slug)}">${escapeHtml((entry.title.split('—')[0] ?? entry.h1).trim())}</a>`; }).join('')}
        <a href="/catalog">${escapeHtml(lang === 'ru' ? 'Все категории →' : 'All categories →')}</a>
      </div>
    </div>
    <div class="footer-col">
      <div class="footer-col-title">${escapeHtml(lang === 'ru' ? 'Проект' : 'Project')}</div>
      <div class="footer-links-grid">
        <a href="${REPO_URL}/blob/main/docs/${lang === 'en' ? 'GETTING_STARTED_EN.md' : 'GETTING_STARTED.md'}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.guideLink)}</a>
        <a href="/research">${escapeHtml(lang === 'ru' ? 'Исследования рынка' : 'Market research')}</a>
        <a href="/employers">${escapeHtml(lang === 'ru' ? 'Работодатели' : 'Employers')}</a>
        <a href="/review">${escapeHtml(lang === 'ru' ? 'Разбор постов' : 'Review posts')}</a>
        <a href="/about">${escapeHtml(lang === 'ru' ? 'О проекте' : 'About')}</a>
        <a href="/docs">${escapeHtml(lang === 'ru' ? 'HTTP API' : 'HTTP API')}</a>
        <a href="/trust">${escapeHtml(lang === 'ru' ? 'Данные и доверие' : 'Trust & data')}</a>
        <a href="/faq">${escapeHtml(lang === 'ru' ? 'Вопросы и ответы' : 'FAQ')}</a>
        <a href="/extension">${escapeHtml(t.extensionGuide)}</a>
        <a href="/sources">${escapeHtml(t.navSources)}</a>
        <a href="/feed.rss">${escapeHtml(t.rssFeed)}</a>
        <a href="${REPO_URL}/blob/main/docs/PROTOCOL.md" target="_blank" rel="noopener noreferrer">${escapeHtml(t.protocolLink)}</a>
      </div>
    </div>
    <div class="footer-col">
      <div class="footer-col-title">${escapeHtml(lang === 'ru' ? 'Участвовать' : 'Contribute')}</div>
      <div class="footer-links-grid">
        <a href="${REPO_URL}" target="_blank" rel="noopener noreferrer">${escapeHtml(lang === 'ru' ? 'GitHub — поставить звезду' : 'GitHub — star the project')}</a>
        <a href="/contribute">${escapeHtml(lang === 'ru' ? 'Запустить свой узел' : 'Run your own node')}</a>
        <a href="/contribute">${escapeHtml(lang === 'ru' ? 'Предложить источник' : 'Suggest a source')}</a>
        <a href="${REPO_URL}/issues" target="_blank" rel="noopener noreferrer">${escapeHtml(lang === 'ru' ? 'Сообщить о проблеме' : 'Report a problem')}</a>
      </div>
    </div>
  </div>
  <div class="footer-bottom">
    <span>${escapeHtml(t.footerLicense)}</span>
    <span class="footer-lang">
      <a href="/lang/ru"${lang === 'ru' ? ' class="current"' : ''}>RU</a>
      <span aria-hidden="true">/</span>
      <a href="/lang/en"${lang === 'en' ? ' class="current"' : ''}>EN</a>
    </span>
  </div>
</footer>
<dialog id="auth-vote-dialog" class="dialog-card compact">
  <div class="dialog-head">
    <div>${renderLogo({ height: 28 })}</div>
    <button type="button" class="dialog-close" onclick="document.getElementById('auth-vote-dialog').close()" aria-label="${escapeHtml(t.closeDialog)}" title="${escapeHtml(t.closeDialog)}">&times;</button>
  </div>
  <p class="muted dialog-intro">
    ${escapeHtml(lang === 'ru' ? 'Войдите через GitHub для голосования, оценки качества и участия в сети.' : 'Sign in with GitHub to vote, curate leads and see contacts.')}
  </p>
  <div class="dialog-actions">
    <a class="btn primary dialog-github" id="auth-vote-github-btn" href="/auth/github">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/></svg>
      <span>${escapeHtml(t.signInGithub)}</span>
    </a>
  </div>
</dialog>
<script>
function openLoginModal(customReturnTo) {
  const dlg = document.getElementById('auth-vote-dialog');
  const btn = document.getElementById('auth-vote-github-btn');
  const target = typeof customReturnTo === 'string' && customReturnTo
    ? customReturnTo
    : (window.location.pathname + window.location.search);
  if (btn) {
    btn.href = '/auth/github?returnTo=' + encodeURIComponent(target);
  }
  if (dlg && typeof dlg.showModal === 'function') {
    dlg.showModal();
  } else {
    window.location.href = '/login?returnTo=' + encodeURIComponent(target);
  }
}
function openAuthVoteModal(customReturnTo) {
  openLoginModal(customReturnTo);
}
function setupBackdropClose(id) {
  const dlg = document.getElementById(id);
  if (!dlg) return;
  dlg.addEventListener('click', function(e) {
    const rect = dlg.getBoundingClientRect();
    const inDialog = (
      rect.top <= e.clientY &&
      e.clientY <= rect.top + rect.height &&
      rect.left <= e.clientX &&
      e.clientX <= rect.left + rect.width
    );
    if (!inDialog) dlg.close();
  });
}
setupBackdropClose('auth-vote-dialog');
setupBackdropClose('add-source-dialog');
document.addEventListener('click', function(e) {
  const trigger = document.getElementById('user-menu-trigger');
  const menu = document.getElementById('user-menu-dropdown');
  if (trigger && menu && !trigger.contains(e.target) && !menu.contains(e.target)) {
    menu.style.display = 'none';
    trigger.setAttribute('aria-expanded', 'false');
  }
});
</script>
<dialog id="add-source-dialog" class="dialog-card">
  <div class="dialog-head">
    <h3>${escapeHtml(t.addSource)}</h3>
    <button type="button" class="dialog-close compact" onclick="document.getElementById('add-source-dialog').close()" aria-label="${escapeHtml(t.closeDialog)}" title="${escapeHtml(t.closeDialog)}">&times;</button>
  </div>
  <form method="post" action="/sources" class="form-grid">
    <div class="form-row">
      <label class="form-label">${escapeHtml(t.protocol)}</label>
      <select name="kind" id="dlg-kind" onchange="
        const val = this.value;
        document.getElementById('dlg-url-grp').style.display = val === 'rss' ? 'grid' : 'none';
        document.getElementById('dlg-tg-grp').style.display = val === 'telegram' ? 'grid' : 'none';
      ">
        <option value="rss">RSS / Atom</option>
        <option value="webhook">Webhook</option>
        <option value="telegram">Telegram</option>
        <option value="imap">IMAP</option>
      </select>
    </div>
    <div class="form-row">
      <label class="form-label">${escapeHtml(t.sourceName)}</label>
      <input name="title" required placeholder="${lang === 'en' ? 'E.g. My blog or Private newsletter' : 'Например: Мой блог или Закрытая рассылка'}">
    </div>
    <div id="dlg-url-grp" class="form-row">
      <label class="form-label">${escapeHtml(t.urlFeed)}</label>
      <input name="url" placeholder="https://example.com/feed.xml">
    </div>
    <div id="dlg-tg-grp" class="form-row" style="display:none">
      <label class="form-label">${escapeHtml(t.channelTelegram)}</label>
      <input name="channel" placeholder="freelance_orders">
    </div>
    <div class="form-actions">
      <button class="btn ghost" type="button" onclick="document.getElementById('add-source-dialog').close()">${escapeHtml(t.cancel)}</button>
      <button class="btn" type="submit">${escapeHtml(t.createSource)}</button>
    </div>
  </form>
</dialog>
${input.script ?? ''}
</body>
</html>`;
}

const POLL_SCRIPT = `<script>
function showToast(message, isError) {
  let toast = document.getElementById('global-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'global-toast';
    document.body.appendChild(toast);
  }
  toast.className = 'toast' + (isError ? ' error' : '');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => toast.classList.remove('visible'), 4000);
}

async function poll(url, button) {
  if (!button) return;
  button.disabled = true;
  try {
    const response = await fetch(url, { method: 'POST', headers: { accept: 'application/json' } });
    if (!response.ok) {
      showToast((document.documentElement.lang === 'en' ? 'Error: ' : 'Ошибка: ') + (await response.text()).slice(0, 300), true);
      return;
    }
    location.reload();
  } catch (err) {
    showToast((document.documentElement.lang === 'en' ? 'Error: ' : 'Ошибка: ') + (err && err.message ? err.message : (document.documentElement.lang === 'en' ? 'network unavailable' : 'сеть недоступна')), true);
  } finally {
    button.disabled = false;
  }
}
document.querySelectorAll('[data-poll]').forEach((button) => {
  button.addEventListener('click', () => poll(button.dataset.poll, button));
});
</script>`;

export function formatRelative(value: string | undefined, lang: SupportedLang = 'ru'): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const diffSec = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  const t = getTranslations(lang);
  if (diffSec < 60) return t.justNow;
  if (diffSec < 3600) return t.minsAgo(Math.floor(diffSec / 60));
  if (diffSec < 86_400) return t.hoursAgo(Math.floor(diffSec / 3600));
  return t.daysAgo(Math.floor(diffSec / 86_400));
}

function formatDate(value: string | undefined, lang: SupportedLang = 'ru'): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

const CURRENCY_SIGNS: Record<string, string> = { RUB: '₽', RUR: '₽', USD: '$', EUR: '€', GBP: '£', UAH: '₴', KZT: '₸', BYN: 'Br' };

export function formatBudget(value: number | undefined, currency = 'RUB'): string {
  if (typeof value !== 'number') return '—';
  const code = currency.toUpperCase();
  return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(value)} ${CURRENCY_SIGNS[code] ?? code}`;
}

function plural(value: number, forms: [string, string, string]): string {
  const mod10 = value % 10;
  const mod100 = value % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}

function statusLabel(status: string, lang: SupportedLang = 'ru'): string {
  const t = getTranslations(lang);
  switch (status) {
    case 'new': return t.statusNew;
    case 'interesting': return t.statusInteresting;
    case 'applied': return t.statusApplied;
    case 'in_work': return t.statusInWork;
    case 'delivered': return t.statusDelivered;
    case 'rejected': return t.statusRejected;
    case 'failed': return t.statusFailed;
    default: return STATUS_LABELS[status] ?? status;
  }
}

function statusDot(status: string, lang: SupportedLang = 'ru'): string {
  const cls =
    status === 'in_work' || status === 'delivered'
      ? 'ok'
      : status === 'interesting' || status === 'applied'
        ? 'info'
        : status === 'failed'
          ? 'warn'
          : status === 'rejected'
            ? 'err'
            : '';
  return `<span class="dot ${cls}"></span>${escapeHtml(statusLabel(status, lang))}`;
}

/** Dot and words for each source state (src/core/source-health.ts): the operator's and the reader's. */
const SOURCE_STATE_VIEW: Record<SourceState, { dot: string; admin: string; reader: string }> = {
  ok: { dot: 'ok', admin: 'работает', reader: 'работает' },
  empty: { dot: '', admin: 'пусто за сутки', reader: 'нет новых данных' },
  unstable: { dot: 'warn', admin: 'сбой опроса', reader: 'временно недоступен' },
  error: { dot: 'err', admin: `сломан: ${BROKEN_AFTER} сбоя подряд`, reader: 'не работает' },
  blocked: { dot: 'err', admin: 'блокирует нас', reader: 'закрыл доступ' },
  disabled: { dot: '', admin: 'выключен', reader: 'выключен' },
  waiting: { dot: '', admin: 'нет запусков', reader: 'ожидает первого опроса' },
};

const SOURCE_STATE_VIEW_EN: Record<SourceState, { admin: string; reader: string }> = {
  ok: { admin: 'working', reader: 'working' },
  empty: { admin: 'empty in 24h', reader: 'no new posts' },
  unstable: { admin: 'poll failed', reader: 'temporarily unavailable' },
  error: { admin: `broken: ${BROKEN_AFTER} failures in a row`, reader: 'down' },
  blocked: { admin: 'blocking us', reader: 'access blocked' },
  disabled: { admin: 'disabled', reader: 'disabled' },
  waiting: { admin: 'no runs yet', reader: 'awaiting first poll' },
};

function healthStatus(health: SourceHealth, lang: SupportedLang = 'ru'): { dot: string; label: string } {
  const state = sourceState(health);
  if (state === 'waiting' && health.source.kind === 'webhook') {
    return { dot: '', label: lang === 'en' ? 'awaiting data' : 'ожидает данных' };
  }
  return {
    dot: SOURCE_STATE_VIEW[state].dot,
    label: lang === 'en' ? SOURCE_STATE_VIEW_EN[state].admin : SOURCE_STATE_VIEW[state].admin,
  };
}

/** Source state for readers who are not the operator: no raw errors. */
function publicHealthStatus(health: SourceHealth, lang: SupportedLang = 'ru'): { dot: string; label: string } {
  const state = sourceState(health);
  if (state === 'waiting' && health.source.kind === 'webhook') {
    return { dot: '', label: lang === 'en' ? 'accepting data' : 'принимает данные' };
  }
  return {
    dot: SOURCE_STATE_VIEW[state].dot,
    label: lang === 'en' ? SOURCE_STATE_VIEW_EN[state].reader : SOURCE_STATE_VIEW[state].reader,
  };
}

function newLeadsLabel(count: number, lang: SupportedLang = 'ru'): string {
  if (lang === 'en') return `${count} new in 24 h`;
  return `${count} ${plural(count, ['новый', 'новых', 'новых'])} за 24 ч`;
}

function metric(value: string | number, label: string): string {
  return `<div class="metric"><b>${escapeHtml(String(value))}</b><span>${escapeHtml(label)}</span></div>`;
}

function metricRow(values: Array<{ value: string | number; label: string }>): string {
  return `<div class="metrics">${values.map((item) => metric(item.value, item.label)).join('')}</div>`;
}

export function leadTitle(lead: Lead): string {
  let title = lead.title.trim() || firstLine(lead.text, 100) || 'Без заголовка';
  title = decodeHtmlEntities(title);
  // Strip hh.ru multi-line metadata suffixes like "— Вакансия компании: ..."
  title = title.replace(/(?:\s*[-–—|·]\s*)?Вакансия\s+компании\s*:[\s\S]*$/iu, '');
  title = title.replace(/\r?\n+/g, ' · ');
  // Strip glued metadata labels like "Компания: ...", "Формат: ..."
  title = title.replace(/(?:\s+|[a-zа-яё0-9\)])(?:Компания|Город|Регион|Работодатель|Создана|Company|City|Location|Формат\s+работы|Формат|Локация|Уровень|Занятость|Вилка|ЗП|Зарплата)\s*:[^·\n]*/iu, '');
  // Strip leading/trailing noise characters like bullets, pipes, colons, braille blanks
  title = title.replace(/^[\s\u2800«"„“—–·•|*:-]+|[\s\u2800»"”\.…—–·•|*:-]+$/g, '').trim();
  return title || 'Без заголовка';
}

/**
 * The page title for search results.
 *
 * 51 597 active leads share a generic title with five or more others («Менеджер по продажам»
 * alone: 3 098), so «… · openradar» reads as a duplicate page to a crawler and competes with
 * itself in the index. The employer and the city disambiguate the same way they do in a job
 * board's own listing — appended only when the post carries them, never as a placeholder.
 */
export function leadSeoTitle(lead: Lead): string {
  const base = leadTitle(lead);
  const city = lead.city?.trim();
  const place = city && !/^(?:online|онлайн|remote|удал[её]нн?(?:о|ая)?|удаленка|anywhere|worldwide|global)$/i.test(city)
    ? city.slice(0, 40)
    : undefined;
  const parts = [base];
  const company = lead.company?.trim();
  if (company && company.length >= 2 && company !== 'openradar') parts.push(company.slice(0, 50));
  if (place && !parts.some((part) => part.toLowerCase() === place.toLowerCase())) parts.push(place);
  // Google truncates a snippet title past roughly 60 characters; with « · openradar»
  // appended by the caller, 63 of 121 sampled pages ran longer than 60 and 41 longer than
  // 70, so the employer and the city that disambiguate the post were cut off. Build within
  // the budget and trim the longest part on a word boundary instead of dropping qualifiers.
  const budget = TITLE_SNIPPET_BUDGET - TITLE_SUFFIX.length;
  let title = parts.join(' — ');
  while (title.length > budget && parts.length > 1) {
    parts.pop();
    title = parts.join(' — ');
  }
  if (title.length <= budget) return title;
  let cut = title.slice(0, budget);
  const space = cut.lastIndexOf(' ');
  if (space > budget * 0.6) cut = cut.slice(0, space);
  return cut.replace(/[\s—–\-,.;:]+$/u, '');
}

/** Roughly what a search snippet shows before truncation; the caller adds « · openradar». */
const TITLE_SNIPPET_BUDGET = 65;
const TITLE_SUFFIX = ' · openradar';

/** The day counter counts up to this many leads; above it the page says «5 000+». */
export const FOUND_TODAY_CAP = 5000;

/**
 * The text a search snippet and a social preview are built from.
 *
 * Aggregated posts open with their source's own labels — «**NL** Компания: Carglass Город:
 * Gent» — so the first 160 characters described the board's markup instead of the vacancy.
 * Those label runs are dropped from the head, markdown emphasis is flattened, and a text
 * that is nothing but labels falls back to the title-and-type line the caller already has.
 */
export function cleanLeadDescription(text: string): string {
  // Metadata labels («Компания:», «Город:», «Формат:») say nothing to a reader: the values
  // stay, the label goes. `\b` is ASCII-only in JS and never fires before Cyrillic, so the
  // boundary is an explicit separator run; the label may also open the string after markdown
  // emphasis was stripped («**NL** Компания: …»).
  const LABELS = 'Компания|Город|Регион|Работодатель|Формат(?:\\s+работы)?|Локация|Занятость|Опыт(?:\\s+работы)?|Создана|Company|City|Location|Salary|Type|Format';
  const label = new RegExp(`(^|[\\s|·•—–,;|]+)(?:${LABELS})\\s*:\\s*`, 'giu');
  return (text || '')
    // Markdown emphasis: `**X**` and `_X_` keep their words, lose their markers.
    .replace(/\*\*|__/g, '')
    .replace(/(^|\s)_([^_\n]+)_(?=\s|$)/g, '$1$2')
    .replace(label, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The grey line under a lead title: type, source, category, place, pay, age. Shared by the feed
 * and the SEO pages so both show the same thing; an absurd salary (salaryLooksWrong) is left out.
 */
export function leadMetaLine(lead: Lead, lang: SupportedLang = 'ru', source?: SourceRecord): string {
  const t = getTranslations(lang);
  const money = typeof lead.budget === 'number' ? formatBudget(lead.budget, lead.currency) : lead.rawSalary;
  const displayCity = translateCity(lead.city, lang);
  const locationLabel = lead.workplaceType === 'hybrid'
    ? (displayCity ? `${displayCity} (${t.hybridFormat})` : t.hybridFormat)
    : (lead.isRemote ? (displayCity ?? t.remote) : displayCity);
  return [
    lead.type === 'job' ? t.jobType : t.gigType,
    source?.title ? translateSourceTitle(source.title, lang) : undefined,
    lead.category ? translateSkill(lead.category, lang) : undefined,
    locationLabel,
    salaryLooksWrong(lead) ? undefined : money,
    formatRelative(lead.createdAt, lang),
  ]
    .filter(Boolean)
    .join(' · ');
}

function leadRow(lead: Lead, source?: SourceRecord, lang: SupportedLang = 'ru', admin = true): string {
  const t = getTranslations(lang);
  // An absurd salary stays off the feed: the row says «проверить» instead of the number.
  const salarySuspect = salaryLooksWrong(lead);
  const meta = leadMetaLine(lead, lang, source);

  const signals: string[] = [];
  if (salarySuspect) {
    signals.push(`<span class="text-warn" title="${escapeHtml(t.salaryCheckHint)}">${escapeHtml(t.salaryCheck)}</span>`);
  } else if (lead.normalizedUsdMin || lead.budget || lead.rawSalary) {
    signals.push(t.signalMarketBudget);
  }
  if (isDirectEmployerSource(source, lead.author)) {
    signals.push(t.signalDirectEmployer);
  }
  if ((lead.votes_scam ?? 0) >= 1 && lead.status !== 'rejected') {
    signals.push(`<span class="text-warn">${escapeHtml(t.signalPossibleScam)}</span>`);
  }
  for (const flag of qualityFlagsOf(lead)) {
    signals.push(`<span class="text-warn">${escapeHtml(t.qualityFlag[flag])}</span>`);
  }

  const details: string[] = [];
  if (lead.grade) {
    details.push(`<span class="tag-grade">${escapeHtml(lead.grade.toUpperCase())}</span>`);
  }
  if (signals.length) {
    details.push(signals.join(', '));
  }
  if (lead.skills?.length) {
    details.push(`<span class="tag-inline">${escapeHtml(lead.skills.slice(0, 5).map((s) => translateSkill(s, lang)).join(', '))}</span>`);
  }

  const subLine = details.length
    ? `<div class="row-sub">${details.join(' · ')}</div>`
    : '';

  return `<a class="row" href="/leads/${escapeHtml(lead.id)}">
    <div>
      <div class="row-title">${escapeHtml(leadTitle(lead))}</div>
      <div class="row-meta">${escapeHtml(meta)}</div>
      ${subLine}
    </div>
    <div class="row-side">
      ${scoreCell(lead.score, lang)}
      ${admin ? `<span>${statusDot(lead.status, lang)}</span>` : ''}
    </div>
  </a>`;
}

function leadsTable(leads: Lead[], sourceById?: Map<string, SourceRecord>, lang: SupportedLang = 'ru'): string {
  const t = getTranslations(lang);
  if (!leads.length) return `<div class="empty">${escapeHtml(t.emptyTitle)}</div>`;
  const rows = leads
    .map((lead) => {
      const source = sourceById?.get(lead.sourceId);
      return `<tr>
        <td class="muted">${lead.score}</td>
        <td><a href="/leads/${escapeHtml(lead.id)}">${escapeHtml(leadTitle(lead))}</a>
          <div class="small muted">${escapeHtml([source?.title ? translateSourceTitle(source.title, lang) : undefined, translateCity(lead.city, lang)].filter(Boolean).join(' · '))}</div>
        </td>
        <td class="small">${formatBudget(lead.budget, lead.currency)}</td>
        <td class="small">${statusDot(lead.status, lang)}</td>
        <td class="small muted">${formatRelative(lead.createdAt, lang)}</td>
      </tr>`;
    })
    .join('');
  return `<table>
    <thead><tr><th>${escapeHtml(t.score)}</th><th>${escapeHtml(t.gigType)}</th><th>${escapeHtml(t.budget)}</th><th>${lang === 'en' ? 'Status' : 'Статус'}</th><th>${escapeHtml(t.published)}</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function runsTable(
  runs: RunRecord[],
  sourceById?: Map<string, SourceRecord>,
  showSource = true,
  lang: SupportedLang = 'ru',
): string {
  const t = getTranslations(lang);
  if (!runs.length) return `<div class="empty">${lang === 'en' ? 'No runs yet.' : 'Запусков ещё не было.'}</div>`;
  const rows = runs
    .map((run) => {
      const source = sourceById?.get(run.sourceId);
      return `<tr>
        ${showSource ? `<td>${source ? escapeHtml(translateSourceTitle(source.title, lang)) : escapeHtml(run.sourceId)}</td>` : ''}
        <td>${run.found}</td>
        <td>${run.inserted}</td>
        <td>${run.duplicates}</td>
        <td>${run.rejected}</td>
        <td>${run.delivered}</td>
        <td class="small muted">${formatRelative(run.startedAt, lang)}</td>
        <td class="small error">${escapeHtml(run.error ?? '')}</td>
      </tr>`;
    })
    .join('');
  return `<table>
    <thead><tr>${showSource ? `<th>${escapeHtml(t.source)}</th>` : ''}${lang === 'en' ? '<th>Found</th><th>New</th><th>Duplicates</th><th>Rejected</th><th>Delivered</th><th>When</th><th>Error</th>' : '<th>Найдено</th><th>Новых</th><th>Дубли</th><th>Отклонено</th><th>Доставлено</th><th>Когда</th><th>Ошибка</th>'}</tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

export function renderLeadsPage(data: LeadsPageData): string {
  const { stats, health, leads, query = '', status = '', type = '', version, lang = 'ru' } = data;
  const t = getTranslations(lang);
  const admin = data.isAdmin === true;
  const sourceById = new Map(health.map((item) => [item.source.id, item.source]));

  const typeTabs: Array<{ key: string; label: string }> = [
    { key: '', label: t.all },
    { key: 'gig', label: t.gigs },
    { key: 'job', label: t.jobs },
  ];

  // Pipeline statuses are the operator's working state: only the admin filters by them.
  const statusFilters: Array<{ key: string; label: string }> = !admin
    ? []
    : [
        { key: '', label: t.statusAll },
        { key: 'new', label: t.statusNew },
        { key: 'interesting', label: t.statusInteresting },
        { key: 'applied', label: t.statusApplied },
        { key: 'in_work', label: t.statusInWork },
        { key: 'delivered', label: t.statusDelivered },
        { key: 'rejected', label: t.statusRejected },
      ];

  const filters: FeedFilters = data.filters ?? { sort: 'new', remote: false };
  // Filter and search URLs are combinations of the same feed: they canonicalise to the
  // clean page and must not enter the index as separate thin pages. Type tabs and pagination
  // keep their normal indexable canonical.
  const hasNarrowingQuery =
    Boolean(query) ||
    Boolean(status) ||
    Boolean(filters.skill || filters.direction || filters.grade || filters.budgetRub || filters.remote || filters.it) ||
    (filters.language !== undefined && filters.language !== filters.defaultLanguage) ||
    filters.sort !== (filters.defaultSort ?? 'new');
  const robotsMeta = hasNarrowingQuery ? '<meta name="robots" content="noindex, follow">' : '';
  const popular = data.popularSkills ?? [];
  // One builder for every link on the page, so switching a tab keeps the search and filters.
  const hrefWith = (overrides: Record<string, string | undefined>, base = '/'): string => {
    const values: Record<string, string | undefined> = {
      type,
      status,
      q: query,
      sort: filters.sort === (filters.defaultSort ?? 'new') ? undefined : filters.sort,
      budget: filters.budgetRub ? String(filters.budgetRub) : undefined,
      skill: filters.skill,
      direction: filters.direction,
      grade: filters.grade,
      language: filters.language === filters.defaultLanguage ? undefined : (filters.language ?? 'all'),
      remote: filters.remote ? '1' : undefined,
      it: filters.it ? '1' : undefined,
      ...overrides,
    };
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
    const suffix = params.toString();
    return suffix ? `${base}?${suffix}` : base;
  };
  const hrefForType = (nextType: string): string => hrefWith({ type: nextType });
  const hrefForStatus = (nextStatus: string): string => hrefWith({ status: nextStatus });
  const hrefForQuery = (nextQ: string): string => hrefWith({ q: nextQ });
  // RSS has no default language: it gets the one this page shows.
  const rssHref = hrefWith({ sort: undefined, language: filters.language }, '/feed.rss');

  interface DropdownItem {
    value: string;
    label: string;
    displayLabel?: string;
    count?: number;
    selected: boolean;
  }

  const renderDropdown = (name: string, ariaLabel: string, items: DropdownItem[], isFilterActive?: boolean, searchable?: boolean): string => {
    const selectedItem = items.find((i) => i.selected) ?? items[0];
    const active = isFilterActive ?? Boolean(selectedItem && selectedItem.value !== '' && selectedItem.value !== 'all');
    const triggerLabel = selectedItem ? (selectedItem.displayLabel ?? selectedItem.label) : '';
    const needsSearch = searchable ?? (items.length > 8);

    return `<div class="custom-dropdown" data-name="${escapeHtml(name)}">
      <select name="${escapeHtml(name)}" class="native-filter-select sr-only" tabindex="-1" aria-hidden="true" onchange="this.form.submit()">
        ${items.map((i) => `<option value="${escapeHtml(i.value)}"${i.selected ? ' selected' : ''}>${escapeHtml(i.count !== undefined ? `${i.label} (${i.count})` : i.label)}</option>`).join('')}
      </select>
      <button type="button" class="custom-dropdown-btn${active ? ' active' : ''}" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeHtml(ariaLabel)}">
        <span class="custom-dropdown-label">${escapeHtml(triggerLabel)}</span>
        <svg class="custom-dropdown-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <div class="custom-dropdown-menu" role="listbox" style="display:none">
        ${needsSearch ? `<input type="search" class="dropdown-filter-search" placeholder="${lang === 'en' ? 'Search...' : 'Поиск...'}" autocomplete="off">` : ''}
        ${items.map((i) => `
          <button type="button" class="custom-dropdown-item${i.selected ? ' selected' : ''}" role="option" aria-selected="${i.selected}" data-value="${escapeHtml(i.value)}" data-label="${escapeHtml(i.label)}">
            <span class="custom-dropdown-item-text">${escapeHtml(i.label)}</span>
            ${i.count !== undefined ? `<span class="custom-dropdown-count">${i.count}</span>` : ''}
            ${i.selected ? `<svg class="check-svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 6 9 17l-5-5"/></svg>` : ''}
          </button>
        `).join('')}
      </div>
    </div>`;
  };

  const sorts: LeadSort[] = query ? ['relevance', 'score', 'new', 'budget'] : ['score', 'new', 'budget'];
  const sortLabelMap: Record<LeadSort, string> = { new: t.sortNew, score: t.sortScore, budget: t.sortBudget, relevance: t.sortRelevance };
  const sortItems: DropdownItem[] = sorts.map((sort) => ({
    value: sort === (filters.defaultSort ?? 'new') ? '' : sort,
    label: sortLabelMap[sort],
    selected: filters.sort === sort,
  }));
  const sortSelect = renderDropdown('sort', t.sortSelectLabel, sortItems, Boolean(filters.sort && filters.sort !== (filters.defaultSort ?? 'new')));

  const directionItems: DropdownItem[] = [
    { value: '', label: t.directionAny, selected: !filters.direction },
    ...(data.directions ?? ROLES.map((r) => ({ slug: r.slug, label: roleLabel(r.slug, lang) }))).map((d) => ({
      value: d.slug,
      label: d.label,
      count: 'count' in d ? (d as { count?: number }).count : undefined,
      selected: filters.direction === d.slug,
    })),
  ];
  const directionSelect = renderDropdown('direction', t.directionSelectLabel, directionItems, Boolean(filters.direction), true);

  const gradeLabelMap: Record<string, string> = {
    intern: t.gradeIntern,
    junior: t.gradeJunior,
    middle: t.gradeMiddle,
    senior: t.gradeSenior,
    lead: t.gradeLead,
  };
  const gradeCountsMap = new Map(data.popularGrades?.map((g) => [g.slug, g.total]) ?? []);
  const gradeItems: DropdownItem[] = [
    { value: '', label: t.gradeAny, selected: !filters.grade },
    ...DECISION_GRADES.map((g) => ({
      value: g,
      label: gradeLabelMap[g] ?? g,
      count: gradeCountsMap.get(g),
      selected: filters.grade === g,
    })),
  ];
  const gradeSelect = renderDropdown('grade', t.gradeSelectLabel, gradeItems, Boolean(filters.grade));

  const budgetSteps = budgetStepsFor(type === 'gig' || type === 'job' ? type : undefined);
  const budgetItems: DropdownItem[] = [
    { value: '', label: t.budgetAny, selected: !filters.budgetRub },
    ...budgetSteps.map((rub) => ({
      value: String(rub),
      label: t.budgetFrom.replace('{n}', formatBudget(rub).replace(/\s*₽$/, '')),
      selected: filters.budgetRub === rub,
    })),
    ...(filters.budgetRub && !budgetSteps.includes(filters.budgetRub)
      ? [{
          value: String(filters.budgetRub),
          label: t.budgetFrom.replace('{n}', formatBudget(filters.budgetRub).replace(/\s*₽$/, '')),
          selected: true,
        }]
      : []),
  ];
  const budgetSelect = renderDropdown('budget', t.budgetSelectLabel, budgetItems, Boolean(filters.budgetRub));

  // Dynamic filter skills: populated from actual active leads (popularSkills), with count,
  // falling back to FILTER_SKILLS when no recent leads are indexed.
  const dynamicSkillItems: Array<{ name: string; count?: number }> = data.popularSkills?.length
    ? data.popularSkills
    : FILTER_SKILLS.map((name) => ({ name }));
  const hasCurrentSkill = filters.skill && dynamicSkillItems.some((s) => s.name.toLowerCase() === filters.skill!.toLowerCase());
  const skillItems = filters.skill && !hasCurrentSkill
    ? [{ name: filters.skill }, ...dynamicSkillItems]
    : dynamicSkillItems;
  const skillDropdownItems: DropdownItem[] = [
    { value: '', label: t.skillAny, selected: !filters.skill },
    ...skillItems.map((item) => ({
      value: item.name,
      label: translateSkill(item.name, lang),
      count: item.count,
      selected: filters.skill?.toLowerCase() === item.name.toLowerCase(),
    })),
  ];
  const skillSelect = renderDropdown('skill', t.skillSelectLabel, skillDropdownItems, Boolean(filters.skill), true);

  const languageDropdownItems: DropdownItem[] = ([['all', t.langAny], ['ru', t.langRu], ['en', t.langEn]] as const).map(([value, label]) => ({
    value: (value === 'all' ? undefined : value) === filters.defaultLanguage ? '' : value,
    label,
    selected: (filters.language ?? 'all') === value,
  }));
  const languageSelect = renderDropdown(
    'language',
    t.langSelectLabel,
    languageDropdownItems,
    Boolean(filters.language && filters.language !== filters.defaultLanguage)
  );

  interface ActiveFilterChip {
    key: string;
    label: string;
    value: string;
    href: string;
  }
  const activeFilterChips: ActiveFilterChip[] = [];
  if (filters.sort !== (filters.defaultSort ?? 'new')) {
    activeFilterChips.push({
      key: 'sort',
      label: t.sortSelectLabel,
      value: sortLabelMap[filters.sort] ?? filters.sort,
      href: hrefWith({ sort: undefined, page: undefined }),
    });
  }
  if (filters.direction) {
    activeFilterChips.push({
      key: 'direction',
      label: t.directionSelectLabel,
      value: directionItems.find((i) => i.value === filters.direction)?.label ?? filters.direction,
      href: hrefWith({ direction: undefined, page: undefined }),
    });
  }
  if (filters.grade) {
    activeFilterChips.push({
      key: 'grade',
      label: t.gradeSelectLabel,
      value: gradeLabelMap[filters.grade] ?? filters.grade,
      href: hrefWith({ grade: undefined, page: undefined }),
    });
  }
  if (filters.budgetRub) {
    activeFilterChips.push({
      key: 'budget',
      label: t.budgetSelectLabel,
      value: t.budgetFrom.replace('{n}', formatBudget(filters.budgetRub).replace(/\s*₽$/, '')),
      href: hrefWith({ budget: undefined, page: undefined }),
    });
  }
  if (filters.skill) {
    activeFilterChips.push({
      key: 'skill',
      label: t.skillSelectLabel,
      value: translateSkill(filters.skill, lang),
      href: hrefWith({ skill: undefined, page: undefined }),
    });
  }
  if (filters.language && filters.language !== filters.defaultLanguage) {
    activeFilterChips.push({
      key: 'language',
      label: t.langSelectLabel,
      value: filters.language === 'ru' ? t.langRu : t.langEn,
      href: hrefWith({ language: undefined, page: undefined }),
    });
  }
  if (filters.it) {
    activeFilterChips.push({
      key: 'it',
      label: t.itOnly,
      value: t.itOnly,
      href: hrefWith({ it: undefined, page: undefined }),
    });
  }
  if (filters.remote) {
    activeFilterChips.push({
      key: 'remote',
      label: t.remoteOnly,
      value: t.remoteOnly,
      href: hrefWith({ remote: undefined, page: undefined }),
    });
  }
  const resetFiltersHref = hrefWith({
    sort: undefined,
    direction: undefined,
    grade: undefined,
    budget: undefined,
    skill: undefined,
    language: undefined,
    remote: undefined,
    it: undefined,
    page: undefined,
  });
  const activeFiltersBar = activeFilterChips.length
    ? `<section class="active-filters" aria-label="${escapeHtml(t.activeFilters)}">
  <span class="active-filters-label">${escapeHtml(t.activeFilters)}</span>
  <div class="active-filter-list">
    ${activeFilterChips.map((chip) => `<span class="active-filter-chip"><span class="active-filter-chip-label">${escapeHtml(chip.label)}${chip.value !== chip.label ? ':' : ''}</span>${chip.value !== chip.label ? ` ${escapeHtml(chip.value)}` : ''}<a class="active-filter-remove" href="${escapeHtml(chip.href)}" aria-label="${escapeHtml(`${t.filterRemove}: ${chip.label}${chip.value !== chip.label ? ` — ${chip.value}` : ''}`)}" title="${escapeHtml(t.filterRemove)}">✕</a></span>`).join('')}
  </div>
  <a class="active-filters-reset" href="${escapeHtml(resetFiltersHref)}">${escapeHtml(t.filterRemoveAll)}</a>
</section>`
    : '';

  // «Следить» submits the same form by POST: the subscription takes exactly the filters on screen.
  // The default language rides on the button, so a plain search URL stays clean.
  const following = Boolean(query) || hasActiveFilters(filters) || Boolean(type);
  const followControl = !following
    ? ''
    : data.auth?.handle
      ? `<button class="btn ghost small filter-follow" type="submit" formmethod="post" formaction="/subscriptions" name="default_language" value="${escapeHtml(filters.defaultLanguage ?? '')}" title="${escapeHtml(t.followHint)}">${escapeHtml(t.follow)}</button>`
      : `<a class="btn ghost small filter-follow" href="${escapeHtml(`/login?returnTo=${encodeURIComponent(hrefWith({}))}`)}" title="${escapeHtml(t.followHint)}">${escapeHtml(t.follow)}</a>`;

  // A guest who just searched or filtered has shown intent but has no account: registering
  // loses the query and most never come back. This keeps the search as the payoff.
  const intentPrompt = data.auth || admin || !following
    ? ''
    : (() => {
        const returnTo = hrefWith({});
        const signIn = data.githubEnabled
          ? `<a class="btn small" href="${escapeHtml(`/auth/github?returnTo=${encodeURIComponent(returnTo)}`)}">${escapeHtml(t.intentSignIn)}</a>`
          : '';
        const follow = data.githubEnabled
          ? `<a class="intro-action" href="${escapeHtml(`/auth/github?returnTo=${encodeURIComponent(returnTo)}`)}">${escapeHtml(t.intentFollow)}<span>${escapeHtml(t.intentFollowHint)}</span></a>`
          : '';
        return `<section class="intent-prompt">
  <p>${escapeHtml(t.intentText)}</p>
  <div class="intro-actions">${follow}<a class="intro-action" href="${escapeHtml(`/feed.rss${query ? `?q=${encodeURIComponent(query)}` : ''}`)}" target="_blank" rel="noopener">${escapeHtml(t.intentRss)}<span>${escapeHtml(t.intentRssHint)}</span></a></div>
  ${signIn}
</section>`;
      })();
  // On phones the filters fold under one button unless some are set (see the script below).
  const activeCount = activeFilterCount(filters);
  const filterApplyControl = `<button class="filter-apply" type="button" onclick="document.getElementById('feed-filters')?.removeAttribute('open')">${escapeHtml(t.filterApply)}</button>`;
  const filterBar = `${activeFiltersBar}<details class="filters" id="feed-filters"${hasActiveFilters(filters) ? ' open' : ''}><summary class="filters-toggle"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>${escapeHtml(t.filtersTitle)}${activeCount ? `<span class="filters-count">${activeCount}</span>` : ''}<svg class="filters-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary><div class="filter-bar">
    ${sortSelect}${directionSelect}${gradeSelect}${budgetSelect}${skillSelect}${languageSelect}
    <label class="filter-check${filters.it ? ' active' : ''}"><input type="checkbox" name="it" value="1"${filters.it ? ' checked' : ''}>${escapeHtml(t.itOnly)}</label>
    <label class="filter-check${filters.remote ? ' active' : ''}"><input type="checkbox" name="remote" value="1"${filters.remote ? ' checked' : ''}>${escapeHtml(t.remoteOnly)}</label>
    ${filterApplyControl}
    ${hasActiveFilters(filters) ? `<a class="filter-reset" href="${escapeHtml(resetFiltersHref)}">${escapeHtml(t.resetFilters)}</a>` : ''}
    ${followControl}
    <a class="filter-rss" href="${escapeHtml(rssHref)}" target="_blank" rel="noopener">RSS</a>
  </div></details>
  ${rankedWindowApplies(filters) ? `<p class="score-legend">${escapeHtml(t.rankedWindow)}</p>` : ''}
  ${hasActiveFilters(filters) ? '' : `<script>try{if(!matchMedia('(max-width: 640px)').matches){document.getElementById('feed-filters').open=true}}catch(e){}</script>`}`;

  const tabs = typeTabs
    .map(
      (item) =>
        `<a class="type-tab${item.key === type ? ' active' : ''}" href="${escapeHtml(hrefForType(item.key))}">${item.label}</a>`,
    )
    .join('');

  const chips = statusFilters
    .map(
      (item) =>
        `<a class="chip${item.key === status ? ' active' : ''}" href="${escapeHtml(hrefForStatus(item.key))}">${item.label}</a>`,
    )
    .join('');

  const rows = leads.map((lead) => leadRow(lead, sourceById.get(lead.sourceId), lang, admin)).join('');

  const empty =
    stats.sources === 0
      ? `<div class="empty">
          <h2>${escapeHtml(t.emptyTitle)}</h2>
          <p>${escapeHtml(t.emptyDesc)}</p>
          <button class="btn" type="button" onclick="document.getElementById('add-source-dialog')?.showModal()">${escapeHtml(t.addSource)}</button>
        </div>`
      : `<div class="empty">
          <h2>${escapeHtml(t.emptyTitle)}</h2>
          <p>${escapeHtml(t.emptyDesc)}</p>
          ${admin ? `<button class="btn" data-poll="/api/poll">${escapeHtml(t.pollAll)}</button>` : ''}
        </div>`;

  const delay = data.delayMinutes ?? 0;
  const delayLabel = delay >= 60 ? `${Math.round(delay / 60)} ${lang === 'ru' ? 'ч' : 'h'}` : `${delay} ${lang === 'ru' ? 'мин' : 'min'}`;
  // One quiet line instead of a banner: today's volume, and the viewer's delay if any.
  const feedMeta = [
    // The number leads to /sources, where it breaks down by platform.
    `<a class="found-today" href="/sources" title="${escapeHtml(t.foundTodayHint)}">${t.feedFoundToday.replace('{n}', `<strong>${new Intl.NumberFormat('ru-RU').format(stats.last24h)}${stats.last24h >= FOUND_TODAY_CAP ? '+' : ''}</strong>`)}</a>`,
    delay > 0 ? escapeHtml(t.feedDelayNote.replace('{d}', delayLabel)) + (data.auth ? '' : `, ${escapeHtml(t.contactsHiddenShort)}`) : '',
    delay > 0 ? `<a href="${REPO_URL}/blob/main/docs/${lang === 'en' ? 'GETTING_STARTED_EN.md#5-sharing-with-the-hub-and-earning-reputation' : 'GETTING_STARTED.md#5-делиться-с-хабом-и-получать-рейтинг'}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.removeDelay)}</a>` : '',
  ].filter(Boolean).join(' · ');
  const pageNo = data.page ?? 1;
  const loadMore = data.hasMore
    ? `<div class="load-more"><a class="btn ghost" href="${escapeHtml(hrefWith({ page: String(pageNo + 1) }))}">${escapeHtml(t.loadMore)}</a></div>`
    : '';

  // First visit without an account: what this is and how to take part. Hidden once dismissed.
  const githubHref = data.githubEnabled ? '/auth/github' : undefined;
  const intro = data.auth || admin
    ? ''
    : `<section class="intro" id="feed-intro">
  <button type="button" class="intro-close" onclick="try{localStorage.setItem('openradar_intro_hidden','1')}catch(e){};this.parentElement.remove()">${escapeHtml(t.heroDismiss)}</button>
  <p>${escapeHtml(t.heroText)}</p>
  <div class="intro-actions">
    ${githubHref ? `<a class="intro-action primary" href="${githubHref}">${escapeHtml(t.heroSignIn)}<span>${escapeHtml(t.heroSignInHint)}</span></a>` : ''}
    <a class="intro-action" href="${REPO_URL}/blob/main/docs/${lang === 'en' ? 'GETTING_STARTED_EN.md' : 'GETTING_STARTED.md'}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.heroNode)}<span>${escapeHtml(t.heroNodeHint)}</span></a>
    <a class="intro-action" href="${REPO_URL}/blob/main/docs/PROTOCOL.md" target="_blank" rel="noopener noreferrer">${escapeHtml(t.heroSend)}<span>${escapeHtml(t.heroSendHint)}</span></a>
  </div>
</section>
<script>try{if(localStorage.getItem('openradar_intro_hidden')==='1'){document.getElementById('feed-intro')?.remove()}}catch(e){}</script>`;

  const body = `
${intro}
${intentPrompt}
<h1 class="page-title">${escapeHtml(t.feedHeading)}</h1>
<div class="search-hero">
  <div class="type-tabs">${tabs}</div>
  <p class="feed-meta">${feedMeta}</p>
  <form class="search-form" method="get" action="/">
    ${type ? `<input type="hidden" name="type" value="${escapeHtml(type)}">` : ''}
    ${status ? `<input type="hidden" name="status" value="${escapeHtml(status)}">` : ''}
    <div class="search-bar" id="search-bar-wrap">
      <div class="search-input-wrap">
        <svg class="search-icon-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
        <input name="q" id="search-input" value="${escapeHtml(query)}" placeholder="${escapeHtml(t.searchPlaceholder)}" aria-label="${escapeHtml(t.searchBtn)}" autocomplete="off">
        ${query ? `<a class="search-clear-btn" href="${escapeHtml(hrefForQuery(''))}" aria-label="${escapeHtml(t.resetSearch)}" title="${escapeHtml(t.resetSearch)}">✕</a>` : `<kbd class="search-kbd">/</kbd>`}
      </div>
      <div class="search-actions-inside">
        <button class="btn search-btn-inside" type="submit">${escapeHtml(t.searchBtn)}</button>
        <a class="btn ghost search-rss-inside" href="${escapeHtml(rssHref)}" target="_blank" rel="noopener" title="RSS">RSS</a>
      </div>
      <div class="search-suggestions" id="search-suggestions">
        <div class="suggestions-group" id="recent-searches" hidden>
          <div class="suggestions-header">${escapeHtml(t.recentSearches)}</div>
          <div class="suggestions-chips" id="recent-chips"></div>
        </div>
        ${popular.length ? `<div class="suggestions-group">
          <div class="suggestions-header">${escapeHtml(t.popularSkills)}</div>
          <div class="suggestions-chips">
            ${popular.slice(0, 20).map((item) => `<a class="sug-chip" href="${escapeHtml(hrefWith({ skill: item.name, page: undefined }))}">${escapeHtml(translateSkill(item.name, lang))} <span class="sug-count">${item.count}</span></a>`).join('')}
          </div>
        </div>` : ''}
        <div class="suggestions-group">
          <div class="suggestions-header">${escapeHtml(t.suggestionsTitle)}</div>
          <div class="suggestions-chips">
            <a class="sug-chip" href="${escapeHtml(hrefWith({ remote: '1' }))}">${escapeHtml(t.remoteOnly)}</a>
            ${QUICK_QUERIES[lang].map((q) => `<a class="sug-chip" href="${escapeHtml(hrefWith({ q }))}">${escapeHtml(q)}</a>`).join('')}
          </div>
        </div>
      </div>
    </div>
    ${filterBar}
    ${query ? `
    <div class="search-meta-bar">
      ${data.partialMatch ? `<span>${escapeHtml(t.partialMatch)}</span>` : ''}
      <span>${escapeHtml(t.foundCount)}: <strong>${leads.length}${data.hasMore ? '+' : ''}</strong></span>
      <span>${escapeHtml(t.forQuery)} «<strong>${escapeHtml(query)}</strong>»</span>
      <a class="search-meta-clear" href="${escapeHtml(hrefForQuery(''))}">✕ ${escapeHtml(t.resetSearch)}</a>
    </div>` : ''}
  </form>
  ${chips ? `<div class="chips">${chips}</div>` : `<details class="score-help"><summary>${escapeHtml(t.scoreWhat)}</summary><p>${escapeHtml(t.scoreHint)}</p></details>`}
</div>

<div class="list">${rows || empty}</div>
${loadMore}`;

  const searchHotkeyScript = `
${POLL_SCRIPT}
<script>
(function() {
  const input = document.getElementById('search-input');
  const bar = document.getElementById('search-bar-wrap');
  const suggestions = document.getElementById('search-suggestions');

  // «Показать ещё» appends the next page in place; without JS it stays a plain link.
  document.addEventListener('click', async (event) => {
    const link = event.target instanceof Element ? event.target.closest('.load-more a') : null;
    if (!link) return;
    event.preventDefault();
    const box = link.closest('.load-more');
    const list = document.querySelector('.list');
    link.setAttribute('aria-busy', 'true');
    link.classList.add('loading');
    try {
      const res = await fetch(link.href, { headers: { accept: 'text/html' } });
      if (!res.ok) throw new Error(String(res.status));
      const next = new DOMParser().parseFromString(await res.text(), 'text/html');
      const rows = next.querySelector('.list');
      if (!rows || !list) throw new Error('no list');
      list.append(...Array.from(rows.children).filter((row) => !row.classList.contains('empty')));
      const more = next.querySelector('.load-more');
      if (more) box.replaceWith(more); else box.remove();
    } catch (e) {
      window.location.href = link.href;
    }
  });

  // Recent searches live only in this browser.
  const RECENT_KEY = 'openradar_recent_searches';
  const readRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (e) { return []; } };
  const recent = readRecent();
  const recentBox = document.getElementById('recent-searches');
  const recentChips = document.getElementById('recent-chips');
  if (recent.length && recentBox && recentChips) {
    for (const q of recent) {
      const a = document.createElement('a');
      a.className = 'sug-chip';
      a.href = '/?q=' + encodeURIComponent(q);
      a.textContent = q;
      recentChips.append(a);
    }
    recentBox.hidden = false;
  }
  const stripEmptyFormFields = (form) => {
    if (!(form instanceof HTMLFormElement)) return;
    form.querySelectorAll('input, select').forEach((el) => {
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) {
        if (el.classList.contains('dropdown-filter-search') || !el.name || !el.value.trim()) {
          el.disabled = true;
        }
      }
    });
  };
  const submitCleanForm = (form) => {
    if (!(form instanceof HTMLFormElement)) return;
    stripEmptyFormFields(form);
    form.submit();
  };

  input?.form?.addEventListener('submit', () => {
    const q = input.value.trim();
    if (q) {
      try { localStorage.setItem(RECENT_KEY, JSON.stringify([q, ...readRecent().filter((x) => x !== q)].slice(0, 6))); } catch (e) {}
    }
    if (input.form) stripEmptyFormFields(input.form);
  });

  document.addEventListener('change', (e) => {
    const cb = e.target instanceof Element ? e.target.closest('.filter-check input[type="checkbox"]') : null;
    if (cb instanceof HTMLInputElement && cb.form) {
      submitCleanForm(cb.form);
    }
  });

  if (input && suggestions && bar) {
    input.addEventListener('focus', () => {
      suggestions.classList.add('active');
    });

    document.addEventListener('click', (e) => {
      if (!bar.contains(e.target)) {
        suggestions.classList.remove('active');
      }
    });
  }

  // Custom filter dropdowns: interactive popover menus
  document.addEventListener('click', (e) => {
    const trigger = e.target instanceof Element ? e.target.closest('.custom-dropdown-btn') : null;
    if (trigger) {
      const wrap = trigger.closest('.custom-dropdown');
      const menu = wrap?.querySelector('.custom-dropdown-menu');
      if (menu instanceof HTMLElement) {
        const isOpen = menu.style.display !== 'none';
        document.querySelectorAll('.custom-dropdown-menu').forEach((m) => { if (m instanceof HTMLElement) m.style.display = 'none'; });
        document.querySelectorAll('.custom-dropdown-btn').forEach((b) => { b.setAttribute('aria-expanded', 'false'); });
        if (!isOpen) {
          menu.style.left = '0';
          menu.style.right = 'auto';
          menu.style.display = 'block';
          const rect = menu.getBoundingClientRect();
          if (rect.right > window.innerWidth - 12) {
            menu.style.left = 'auto';
            menu.style.right = '0';
          }
          trigger.setAttribute('aria-expanded', 'true');
          const searchInput = menu.querySelector('.dropdown-filter-search');
          if (searchInput instanceof HTMLInputElement) {
            searchInput.value = '';
            menu.querySelectorAll('.custom-dropdown-item').forEach((it) => { if (it instanceof HTMLElement) it.style.display = ''; });
            setTimeout(() => searchInput.focus(), 10);
          }
        }
      }
      return;
    }

    const item = e.target instanceof Element ? e.target.closest('.custom-dropdown-item') : null;
    if (item) {
      const wrap = item.closest('.custom-dropdown');
      const val = item.getAttribute('data-value') ?? '';
      const select = wrap?.querySelector('.native-filter-select');
      if (select instanceof HTMLSelectElement) {
        select.value = val;
        if (select.form) submitCleanForm(select.form);
      }
      return;
    }

    if (!(e.target instanceof Element && e.target.closest('.custom-dropdown'))) {
      document.querySelectorAll('.custom-dropdown-menu').forEach((m) => { if (m instanceof HTMLElement) m.style.display = 'none'; });
      document.querySelectorAll('.custom-dropdown-btn').forEach((b) => { b.setAttribute('aria-expanded', 'false'); });
    }
  });

  document.addEventListener('input', (e) => {
    const search = e.target instanceof Element ? e.target.closest('.dropdown-filter-search') : null;
    if (search instanceof HTMLInputElement) {
      const query = search.value.trim().toLowerCase();
      const menu = search.closest('.custom-dropdown-menu');
      if (menu) {
        menu.querySelectorAll('.custom-dropdown-item').forEach((item) => {
          if (item instanceof HTMLElement) {
            const text = item.getAttribute('data-label') || item.textContent || '';
            item.style.display = (!query || text.toLowerCase().includes(query)) ? '' : 'none';
          }
        });
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    const search = e.target instanceof Element ? e.target.closest('.dropdown-filter-search') : null;
    if (search instanceof HTMLInputElement && e.key === 'Enter') {
      e.preventDefault();
      const menu = search.closest('.custom-dropdown-menu');
      const firstVisible = Array.from(menu?.querySelectorAll('.custom-dropdown-item') || []).find((el) => el instanceof HTMLElement && el.style.display !== 'none');
      if (firstVisible instanceof HTMLElement) firstVisible.click();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.custom-dropdown-menu').forEach((m) => { if (m instanceof HTMLElement) m.style.display = 'none'; });
      document.querySelectorAll('.custom-dropdown-btn').forEach((b) => { b.setAttribute('aria-expanded', 'false'); });
    }
    if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
      e.preventDefault();
      input?.focus();
      input?.select();
      suggestions?.classList.add('active');
    } else if (e.key === 'Escape' && document.activeElement === input) {
      suggestions?.classList.remove('active');
      input?.blur();
    }
  });
})();
</script>`;

  const pageTitle = query
    ? `${query} — ${t.searchBtn}`
    : type === 'job'
    ? t.jobs
    : type === 'gig'
    ? t.gigs
    : lang === 'ru'
    ? 'Заказы и вакансии в IT, digital и креативе — открытая лента'
    : 'IT, digital and creative jobs and freelance orders — an open feed';

  const typeParam = type ? `?type=${encodeURIComponent(type)}` : '';
  const siteUrl = publicBaseUrl ?? 'https://openradar.fun';
  // Paginated feed pages carry different leads. A canonical pointing at page 1 turned every
  // page 2+ into a duplicate of the first fifty cards, so those leads were never indexed on
  // their own; each page now points at itself.
  const pageParam = pageNo > 1 ? `${typeParam ? '&' : '?'}page=${pageNo}` : '';
  const pageCanonical = `${siteUrl}/${typeParam}${pageParam}`;
  const metaDesc = lang === 'ru'
    ? 'openradar — открытая база заказов и вакансий в IT, digital и креативе: свежие проекты с бирж и Telegram-каналов, вилки зарплат, фильтры по стеку и RSS на любой запрос.'
    : 'openradar — open decentralized feed of IT jobs and digital/creative freelance gigs from boards, career sites, Telegram channels and RSS feeds.';
  const websiteSchema = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'openradar',
    url: siteUrl,
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${siteUrl}/?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
  // AI answer engines (ChatGPT Search, Perplexity, Claude, Gemini) recognise the site itself
  // through Organization/SoftwareApplication, not through WebSite alone: the entity name, the
  // free open-source positioning and the licence decide whether the domain is cited as a source.
  const siteEntitySchema = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${siteUrl}/#organization`,
        name: 'openradar',
        url: siteUrl,
        logo: `${siteUrl}/og.png`,
        description: lang === 'ru'
          ? 'Открытая база заказов и вакансий в IT, digital и креативе: биржи, сайты вакансий и Telegram-каналы в одной ленте.'
          : 'Open feed of IT, digital and creative jobs and freelance orders from boards, career sites and Telegram channels.',
        sameAs: [REPO_URL],
      },
      {
        '@type': 'WebApplication',
        '@id': `${siteUrl}/#app`,
        name: 'openradar',
        url: siteUrl,
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web',
        description: metaDesc,
        isAccessibleForFree: true,
        license: `${REPO_URL}/blob/main/LICENSE`,
        publisher: { '@id': `${siteUrl}/#organization` },
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'RUB' },
      },
    ],
  };

  return layout({
    title: pageTitle,
    version,
    active: 'leads',
    body,
    actions: `<a class="btn btn-submit" href="/submit" aria-label="${escapeHtml(t.submitByUrl)}" title="${escapeHtml(t.submitByUrl)}"><span class="btn-plus" aria-hidden="true">+</span><span class="btn-label">${escapeHtml(t.submitByUrl)}</span></a>`,
    script: searchHotkeyScript,
    auth: data.auth,
    lang,
    head: `<link rel="canonical" href="${escapeHtml(pageCanonical)}">
${robotsMeta}
<meta name="description" content="${escapeHtml(metaDesc)}">
<meta property="og:description" content="${escapeHtml(metaDesc)}">
<meta property="og:url" content="${escapeHtml(pageCanonical)}">
<meta name="twitter:description" content="${escapeHtml(metaDesc)}">
${publicBaseUrl ? `<script type="application/ld+json">
${jsonForScript({ '@context': 'https://schema.org', '@type': 'WebPage', url: pageCanonical, primaryImageOfPage: `${publicBaseUrl}${lang === 'en' ? '/og-en.png' : '/og.png'}` })}
</script>` : ''}
<link rel="alternate" hreflang="ru" href="${escapeHtml(`${siteUrl}${typeParam}`)}">
<link rel="alternate" hreflang="en" href="${escapeHtml(`${siteUrl}${typeParam ? `${typeParam}&` : '?'}lang=en`)}">
<link rel="alternate" hreflang="x-default" href="${escapeHtml(`${siteUrl}${typeParam}`)}">
<script type="application/ld+json">
${jsonForScript(websiteSchema)}
</script>
<script type="application/ld+json">
${jsonForScript(siteEntitySchema)}
</script>`,
  });
}

export function safeHttpUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {}
  return undefined;
}

/** «184 800–302 500 $ в год» from a stored range; one sum alone is left to formatBudget. */
export function salaryRange(lead: Lead, lang: SupportedLang): string | undefined {
  const match = /^(\d+)[–-](\d+)\s+([A-Z]{3})(\s+per year)?/.exec(lead.rawSalary ?? '');
  if (!match) return undefined;
  const year = match[4] ? (lang === 'en' ? ' a year' : ' в год') : '';
  return `${new Intl.NumberFormat('ru-RU').format(Number(match[1]))}–${formatBudget(Number(match[2]), match[3])}${year}`;
}

/** One link per board, by host: «hh.ru, career.habr.com». */
function alsoPublished(sightings: Array<{ url: string }> | undefined, label: string): string {
  const byHost = new Map<string, string>();
  for (const s of sightings ?? []) {
    const url = safeHttpUrl(s.url);
    if (!url) continue;
    const host = new URL(url).hostname.replace(/^www\./, '');
    if (!byHost.has(host)) byHost.set(host, url);
  }
  if (!byHost.size) return '';
  const links = [...byHost].slice(0, 8).map(([host, url]) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(host)}</a>`);
  return `<div><dt>${escapeHtml(label)}</dt><dd>${links.join(', ')}</dd></div>`;
}

function factRow(label: string, value: string): string {
  return `<div><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`;
}

/** Structured fields the lead already has. A row with nothing to say is left out. */
function renderLeadFacts(lead: Lead, lang: SupportedLang): string {
  const t = getTranslations(lang);
  const rows: string[] = [];
  if (lead.type === 'job' || lead.type === 'gig') {
    rows.push(factRow(t.type, escapeHtml(lead.type === 'job' ? t.jobType : t.gigType)));
  }
  const money = salaryRange(lead, lang)
    ?? (typeof lead.budget === 'number' ? formatBudget(lead.budget, lead.currency) : '');
  const rawPay = !money && lead.rawSalary ? escapeHtml(lead.rawSalary) : '';
  if (money || rawPay) rows.push(factRow(t.budget, money || rawPay));
  const deadline = statedDeadline(lead);
  if (deadline) rows.push(factRow(t.deadline, escapeHtml(deadline)));
  if (lead.skills?.length) {
    rows.push(factRow(t.skills, escapeHtml(lead.skills.map((skill) => translateSkill(skill, lang)).join(', '))));
  }
  const city = translateCity(lead.city, lang);
  const place = city ?? (lead.isRemote ? t.remote : undefined);
  if (place) rows.push(factRow(t.location, escapeHtml(place)));
  const when = lead.publishedAt || lead.createdAt;
  if (when && !Number.isNaN(Date.parse(when))) rows.push(factRow(t.published, escapeHtml(formatDate(when, lang))));
  if (!rows.length) return '';
  return `<section class="lead-facts">
  <h2>${escapeHtml(t.atAGlance)}</h2>
  <dl class="fact-list">${rows.join('')}</dl>
</section>`;
}

/** Platform, original link, and the client or employer when the lead names one. */
function renderLeadOrigin(lead: Lead, source: SourceRecord | undefined, lang: SupportedLang): string {
  const t = getTranslations(lang);
  const rows: string[] = [];
  const platform = source
    ? translateSourceTitle(source.title, lang)
    : (lead.sourceRef?.channelTitle || lead.sourceRef?.platform || lead.sourceRef?.channel || '');
  if (platform) {
    const name = escapeHtml(platform);
    const linked = source ? `<a href="/sources/${escapeHtml(source.id)}">${name}</a>` : name;
    rows.push(factRow(t.platform, linked));
  }
  const original = safeHttpUrl(lead.url);
  if (original) {
    rows.push(factRow(
      t.original,
      `<a href="${escapeHtml(original)}" target="_blank" rel="noopener noreferrer">${escapeHtml(original)}</a>`,
    ));
  }
  const employer = employerLabel({
    ...lead,
    sourceKind: source?.kind,
    atsCompanies: atsCompaniesFromConfig(source?.kind, source?.config),
  });
  if (employer) rows.push(factRow(lead.type === 'job' ? t.employer : t.client, escapeHtml(employer)));
  if (!rows.length) return '';
  return `<section class="lead-origin">
  <h2>${escapeHtml(t.originHeading)}</h2>
  <dl class="fact-list">${rows.join('')}</dl>
</section>`;
}

function renderSimilarLinks(leads: Lead[], lang: SupportedLang): string {
  if (!leads.length) return '';
  const t = getTranslations(lang);
  const items = leads.map((item) => {
    const bits = [
      item.type === 'job' ? t.jobType : item.type === 'gig' ? t.gigType : '',
      typeof item.budget === 'number' ? formatBudget(item.budget, item.currency) : '',
      translateCity(item.city, lang) ?? (item.isRemote ? t.remote : ''),
    ].filter(Boolean);
    const meta = bits.length ? ` <span class="muted">· ${escapeHtml(bits.join(' · '))}</span>` : '';
    return `<li><a href="/leads/${escapeHtml(item.id)}">${escapeHtml(leadTitle(item))}</a>${meta}</li>`;
  }).join('');
  return `<section class="similar">
  <h2>${escapeHtml(t.similarLeads)}</h2>
  <ul class="similar-links">${items}</ul>
</section>`;
}

export function renderLeadPage(data: LeadPageData): string {
  const { lead, source, version, auth, lang = 'ru' } = data;
  const t = getTranslations(lang);
  const isUser = Boolean(auth?.handle);
  const isAdminSession = Boolean(auth) && !auth?.handle;
  const copyScript = `<script>
// Icon buttons confirm with a colour flash and a changed tooltip; the icon stays.
function flashDone(button, label) {
  button.classList.add('done');
  button.title = label;
  setTimeout(() => { button.classList.remove('done'); button.title = button.dataset.title; }, 1600);
}
document.getElementById('copy-lead')?.addEventListener('click', async (event) => {
  const button = event.currentTarget;
  try {
    await navigator.clipboard.writeText(document.getElementById('lead-text')?.innerText ?? '');
    flashDone(button, '${escapeHtml(t.copied)}');
  } catch {
    flashDone(button, '${escapeHtml(t.copyFailed)}');
  }
});
document.getElementById('share-lead')?.addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const url = window.location.href;
  try {
    if (navigator.share) {
      await navigator.share({ title: document.title, url });
      return;
    }
    await navigator.clipboard.writeText(url);
    flashDone(button, '${escapeHtml(t.linkCopied)}');
  } catch {}
});
</script>`;

  const aiSummary = lead.reasons.find((r) => r.startsWith('llm:summary:'))?.slice(12);
  const aiCategory = lead.reasons.find((r) => r.startsWith('llm:category:'))?.slice(13);
  const aiSkills = lead.reasons.find((r) => r.startsWith('llm:skills:'))?.slice(11);
  const aiUrgency = lead.reasons.find((r) => r.startsWith('llm:urgency:'))?.slice(12);
  const aiConfidence = lead.reasons.find((r) => r.startsWith('llm:lead:'))?.slice(9);

  const aiBox = (aiSummary || aiCategory || aiSkills)
    ? `<div class="ai-box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
          <span style="font-weight:700;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)">${escapeHtml(t.aiAnalysis)}</span>
          ${aiConfidence ? `<span class="muted small">${Math.round(Number(aiConfidence) * 100)}% ${escapeHtml(t.aiMatch)}</span>` : ''}
        </div>
        ${aiSummary ? `<p style="font-weight:600;margin:0 0 10px">${escapeHtml(aiSummary)}</p>` : ''}
        <div class="muted small" style="margin-top:6px;line-height:1.5">
          ${[
            aiCategory ? `${escapeHtml(t.category)}: <b style="color:var(--ink)">${escapeHtml(aiCategory)}</b>` : '',
            aiUrgency ? `${escapeHtml(t.urgency)}: <b style="color:var(--ink)">${escapeHtml(aiUrgency)}</b>` : '',
            aiSkills ? `${escapeHtml(t.stack)}: ${escapeHtml(aiSkills.split(',').map((s) => s.trim()).join(', '))}` : '',
          ].filter(Boolean).join(' · ')}
        </div>
      </div>`
    : '';

  const cleanUrl = safeHttpUrl(lead.url);

  // Visa sponsorship: a fact from the UK public register, never a promise about the role.
  const visaNote = (lead.metadata as Record<string, unknown> | undefined)?.visaSponsor as
    { register?: string; name?: string; route?: string; city?: string; registerDate?: string; matched?: string } | undefined;
  const visaRow = lead.type === 'job' && visaNote?.register === 'uk' && typeof visaNote.name === 'string'
    ? `<div><dt>${escapeHtml(t.visaSponsorLabel)}</dt><dd><b>${escapeHtml(visaNote.name)}</b>${visaNote.route ? ` · ${escapeHtml(visaNote.route)}` : ''}${visaNote.city ? ` · ${escapeHtml(visaNote.city)}` : ''}<div class="muted small" style="margin-top:4px">${escapeHtml(t.visaSponsorHint)}${visaNote.registerDate ? ` (${escapeHtml(visaNote.registerDate)})` : ''} <a href="https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers" rel="noopener" target="_blank">gov.uk</a></div></dd></div>`
    : '';

  // Explainable scoring (plan 021A): named checks, binary gates and the verdict they imply.
  // Rendered as a full-width card under the facts list — a right-aligned dl row squeezed the
  // verdict, the chips and the hint into one narrow column. Each chip carries its reason in a
  // CSS tooltip (hover AND keyboard focus), so the explanation is readable on touch too.
  const explanation = explainLead(lead, lang);
  const verdictLabel = t.verdict[explanation.verdict];
  const verdictClass = explanation.verdict === 'strong' ? 'ok' : explanation.verdict === 'stretch' ? 'warn' : 'bad';
  const verdictIcon = explanation.verdict === 'strong' ? '✓' : explanation.verdict === 'stretch' ? '!' : '✗';
  const explainItem = (item: { name: string; pass: boolean; note: string }, label: string): string =>
    `<span class="explain-item ${item.pass ? 'pass' : 'fail'}" tabindex="0" data-tip="${escapeHtml(item.note)}"><span class="explain-mark" aria-hidden="true">${item.pass ? '✓' : '✗'}</span>${escapeHtml(label)}</span>`;
  const gateRows = explanation.gates.map((g) => explainItem(g, t.gateName[g.name] ?? g.name)).join('');
  const checkRows = explanation.checks.map((ch) => explainItem(ch, t.checkName[ch.name] ?? ch.name)).join('');
  const checksPassed = explanation.checks.filter((ch) => ch.pass).length;
  const explainCard = `<section class="explain-card explain-${verdictClass}" aria-label="${escapeHtml(t.explainLabel)}">
    <div class="explain-head">
      <h2>${escapeHtml(t.explainLabel)}</h2>
      <span class="verdict verdict-${verdictClass}"><span aria-hidden="true">${verdictIcon}</span>${escapeHtml(verdictLabel)}</span>
    </div>
    <div class="explain-group">
      <div class="explain-label">${escapeHtml(t.explainGates)}</div>
      <div class="explain-line">${gateRows}</div>
    </div>
    <div class="explain-group">
      <div class="explain-label">${escapeHtml(t.explainChecks)} <span class="explain-count">${escapeHtml(t.explainPassed(checksPassed, explanation.checks.length))}</span></div>
      <div class="explain-line">${checkRows}</div>
    </div>
  </section>`;

  const cautionBanner = ((lead.votes_scam ?? 0) >= 1 && lead.status !== 'rejected')
    ? `<div class="caution-banner">
        ${escapeHtml(t.cautionFlag)}
      </div>`
    : '';

  const salaryDisplay = salaryRange(lead, lang) ?? (typeof lead.budget === 'number'
    ? formatBudget(lead.budget, lead.currency)
    : lead.rawSalary ? escapeHtml(lead.rawSalary) : '—');
  const usdEstimate = (lead.normalizedUsdMin
    ? ` <span class="muted small">(≈ $${lead.normalizedUsdMin}${lead.normalizedUsdMax && lead.normalizedUsdMax !== lead.normalizedUsdMin ? `–$${lead.normalizedUsdMax}` : ''}${lead.type === 'job' && lead.paymentPeriod === 'monthly' ? (lang === 'en' ? ' a month' : ' в месяц') : ''})</span>`
    : '') + (salaryLooksWrong(lead) ? `<div class="small text-warn">${escapeHtml(t.salaryCheckHint)}</div>` : '');

  const adminControls = isAdminSession
    ? `<form method="post" action="/leads/${escapeHtml(lead.id)}/status" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
    <span class="small muted" style="margin-right:4px">${escapeHtml(t.details)}:</span>
    <button name="status" value="new" class="funnel-btn ${lead.status === 'new' ? 'active' : ''}">${escapeHtml(t.statusNew)}</button>
    <button name="status" value="interesting" class="funnel-btn ${lead.status === 'interesting' ? 'active' : ''}">${escapeHtml(t.statusInteresting)}</button>
    <button name="status" value="applied" class="funnel-btn ${lead.status === 'applied' ? 'active' : ''}">${escapeHtml(t.statusApplied)}</button>
    <button name="status" value="in_work" class="funnel-btn ${lead.status === 'in_work' ? 'active' : ''}">${escapeHtml(t.statusInWork)}</button>
    <button name="status" value="rejected" class="funnel-btn ${lead.status === 'rejected' ? 'active' : ''}">${escapeHtml(t.statusRejected)}</button>
  </form>
  <form method="post" action="/leads/${escapeHtml(lead.id)}/feedback" style="display:flex;gap:6px;align-items:center">
    <span class="small muted" style="margin-right:4px">${escapeHtml(t.score)}:</span>
    <button name="feedback" value="up" class="btn ghost small" title="${lang === 'en' ? 'Good fit' : 'Подходит'}">+10</button>
    <button name="feedback" value="down" class="btn ghost small" title="${lang === 'en' ? 'Junk' : 'Мусор'}">-20</button>
  </form>`
    : '';

  const formatted = formatLeadText(lead.text, lang, lead.title);
  const myVote = data.myVote;
  const undoVoteTitle = lang === 'en' ? 'Click to undo your vote' : 'Нажмите, чтобы отменить свой голос';
  const facts = renderLeadFacts(lead, lang);
  const origin = renderLeadOrigin(lead, source, lang);
  // The route already chose these for the current viewer. Do not narrow them to the guest feed here.
  const similar = (data.similar ?? []).filter((item) => item.id !== lead.id).slice(0, 6);

  const voteControls = isUser
    ? `<form method="post" action="/leads/${escapeHtml(lead.id)}/vote" class="community-votes">
    <button name="signal" value="useful" class="vote-btn ${myVote === 'useful' ? 'active' : ''}" type="submit" title="${myVote === 'useful' ? undoVoteTitle : ''}">${escapeHtml(t.useful)} <span class="vote-count">${lead.votes_up ?? 0}</span></button>
    <button name="signal" value="junk" class="vote-btn ${myVote === 'junk' ? 'active' : ''}" type="submit" title="${myVote === 'junk' ? undoVoteTitle : ''}">${escapeHtml(t.junk)} <span class="vote-count">${lead.votes_down ?? 0}</span></button>
    <button name="signal" value="scam" class="vote-btn vote-btn-danger ${myVote === 'scam' ? 'active' : ''}" type="submit" title="${myVote === 'scam' ? undoVoteTitle : ''}">${escapeHtml(t.scam)} <span class="vote-count">${lead.votes_scam ?? 0}</span></button>
    <button name="signal" value="closed" class="vote-btn ${myVote === 'closed' ? 'active' : ''}" type="submit" title="${myVote === 'closed' ? undoVoteTitle : ''}">${escapeHtml(t.closed)} <span class="vote-count">${lead.votes_closed ?? 0}</span></button>
  </form>`
    : `<div class="community-votes" title="${escapeHtml(t.signInToVote)}">
    <button type="button" class="vote-btn" onclick="openAuthVoteModal()">${escapeHtml(t.useful)} <span class="vote-count">${lead.votes_up ?? 0}</span></button>
    <button type="button" class="vote-btn" onclick="openAuthVoteModal()">${escapeHtml(t.junk)} <span class="vote-count">${lead.votes_down ?? 0}</span></button>
    <button type="button" class="vote-btn vote-btn-danger" onclick="openAuthVoteModal()">${escapeHtml(t.scam)} <span class="vote-count">${lead.votes_scam ?? 0}</span></button>
    <button type="button" class="vote-btn" onclick="openAuthVoteModal()">${escapeHtml(t.closed)} <span class="vote-count">${lead.votes_closed ?? 0}</span></button>
  </div>`;

  const body = `
<a class="back" href="/">${escapeHtml(t.backToLeads)}</a>
<div class="page-head">
  <div>
    <h1>${escapeHtml(leadTitle(lead))}</h1>
    ${lead.companyKey && lead.company ? `<p class="lead-company"><a href="/employers/${escapeHtml(encodeURIComponent(lead.companyKey))}">${escapeHtml(lead.company)}</a></p>` : ''}
    <p class="muted small">${isAdminSession ? `${statusDot(lead.status, lang)} · ` : ''}${formatRelative(lead.createdAt, lang)}</p>
    ${lead.state === 'closed' ? `<p class="notice lead-state-notice">${escapeHtml(t.leadClosedNotice)}</p>` : data.expired ? `<p class="notice lead-state-notice">${escapeHtml(t.leadExpiredNotice)}</p>` : ''}
  </div>
  <div class="actions lead-actions">
    ${cleanUrl ? `<a class="btn" href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.openOriginal)}</a>` : ''}
    <button class="btn icon-btn icon-only" id="copy-lead" type="button" title="${escapeHtml(t.copyText)}" aria-label="${escapeHtml(t.copyText)}" data-title="${escapeHtml(t.copyText)}">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
    </button>
    <button class="btn icon-btn icon-only" id="share-lead" type="button" title="${escapeHtml(t.shareLead)}" aria-label="${escapeHtml(t.shareLead)}" data-title="${escapeHtml(t.shareLead)}">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path><polyline points="16 6 12 2 8 6"></polyline><line x1="12" y1="2" x2="12" y2="15"></line></svg>
    </button>
  </div>
</div>

<div class="funnel-bar">
  ${adminControls}
  ${voteControls}
</div>

${cautionBanner}

<div class="detail-grid">
  <section>
    ${facts}
    ${origin}
    ${aiBox}
    <h2>${escapeHtml(t.leadDescription)}</h2>
    <div class="lead-text" id="lead-text">${formatted.html}</div>
    ${formatted.tags.length ? `<div class="lead-tags">${formatted.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
    ${isAdminSession && lead.reasons.length ? `<h2 style="margin-top:26px">${escapeHtml(t.scoreReasons)}</h2><ul class="reasons">${lead.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>` : ''}
  </section>
  <aside>
    <h2>${escapeHtml(t.details)}</h2>
    <dl class="meta-list">
      <div><dt>${escapeHtml(t.type)}</dt><dd>${lead.type === 'job' ? escapeHtml(t.jobType) : escapeHtml(t.gigType)}</dd></div>
      <div><dt>${escapeHtml(t.source)}</dt><dd>${source ? `<a href="/sources/${escapeHtml(source.id)}">${escapeHtml(translateSourceTitle(source.title, lang))}</a>` : escapeHtml(lead.sourceId)}</dd></div>
      ${lead.category ? `<div><dt>${escapeHtml(t.category)}</dt><dd><b>${escapeHtml(translateSkill(lead.category, lang))}</b></dd></div>` : ''}
      <div><dt>${escapeHtml(t.location)}</dt><dd>${escapeHtml(translateCity(lead.city, lang) ?? (lead.isRemote ? t.remote : '—'))}</dd></div>
      <div><dt>${escapeHtml(t.format)}</dt><dd>${lead.workplaceType === 'hybrid' ? escapeHtml(t.hybridFormat) : (lead.isRemote ? escapeHtml(t.remoteFormat) : escapeHtml(t.onsiteFormat))}</dd></div>
      ${lead.grade ? `<div><dt>${escapeHtml(lang === 'en' ? 'Seniority' : 'Грейд')}</dt><dd><span class="tag-grade">${escapeHtml(lead.grade.toUpperCase())}</span></dd></div>` : ''}
      <div><dt>${escapeHtml(t.budget)}</dt><dd>${salaryDisplay}${usdEstimate}</dd></div>
      <div><dt>${escapeHtml(t.score)}</dt><dd>${scoreCell(lead.score, lang)}</dd></div>
      <div><dt>${escapeHtml(t.published)}</dt><dd>${formatDate(lead.publishedAt, lang)}</dd></div>
      ${Math.abs(Date.parse(lead.createdAt) - Date.parse(lead.publishedAt ?? lead.createdAt)) > 30 * 60_000 ? `<div><dt>${escapeHtml(t.added)}</dt><dd>${formatDate(lead.createdAt, lang)}</dd></div>` : ''}
      ${lead.author ? `<div><dt>${escapeHtml(t.author)}</dt><dd>${lead.companyKey ? `<a href="/employers/${escapeHtml(encodeURIComponent(lead.companyKey))}">${escapeHtml(lead.author)}</a>` : escapeHtml(lead.author)}</dd></div>` : ''}
      ${visaRow}
      ${alsoPublished(data.sightings, t.alsoPublished)}
      ${lead.sourceRef ? `<div><dt>${escapeHtml(t.channel)}</dt><dd>${escapeHtml(lead.sourceRef.channelTitle || lead.sourceRef.channel)}${lead.sourceRef.visibility !== 'public' ? ` (${escapeHtml(t.privateChannel)})` : ''}</dd></div>` : ''}
      ${data.contactsHidden
        ? `<div><dt>${escapeHtml(t.contacts)}</dt><dd><a href="/login" onclick="openLoginModal();return false;" class="contacts-hidden-link">${escapeHtml(t.contactsHidden)}</a></dd></div>`
        : lead.contacts?.length
          ? `<div><dt>${escapeHtml(t.contacts)}</dt><dd>${lead.contacts.map(renderContact).join('<br>')}</dd></div>`
          : ''}
    </dl>
    <details class="score-help" style="margin-top:10px"><summary>${escapeHtml(t.scoreWhat)}</summary><p>${escapeHtml(t.scoreHint)}</p></details>
    ${explainCard}
    ${lead.skills?.length ? `
      <h2 style="margin-top:20px">${escapeHtml(t.skills)}</h2>
      <div style="margin-top:8px;line-height:1.6">
        ${lead.skills.map((s) => `<span class="tag">${escapeHtml(translateSkill(s, lang))}</span>`).join(', ')}
      </div>` : ''}
  </aside>
</div>
${renderSimilarLinks(similar, lang)}`;

  const textWithoutTags = (lead.text || '').replace(/^(?:\s*#[\wа-яё_-]+)+/giu, '').trim();
  const cleanText = cleanLeadDescription(textWithoutTags).slice(0, 160);
  // Closed and expired leads stay readable by link and leave the index. The same
  // isIndexable decision drops JobPosting, so the markup cannot outlive the page.
  const ttlEnv = data.indexEnv ?? DEFAULT_TTL_ENV;
  const access = data.access ?? NODE_INDEX_POLICY;
  const now = data.now?.getTime();
  const indexable = isIndexable({
    ...lead,
    sourceKind: source?.kind,
    atsCompanies: atsCompaniesFromConfig(source?.kind, source?.config),
  }, ttlEnv, access, now) && !data.expired;
  const closedCard = !indexable || Boolean(data.expired);
  const canonical = publicBaseUrl ? `${publicBaseUrl}/leads/${encodeURIComponent(lead.id)}` : undefined;
  const imageUrl = publicBaseUrl ? `${publicBaseUrl}${leadOgImagePath(lead, lang, closedCard)}` : undefined;
  const ogDescription = leadOgImageAlt(lead, lang);
  const posting = indexable
    ? buildJobPosting(lead, {
      env: ttlEnv,
      policy: access,
      baseUrl: publicBaseUrl,
      title: leadTitle(lead) || lead.title,
      source,
      ...(now !== undefined ? { now } : {}),
    })
    : undefined;
  // Freelance orders have no JobPosting twin: schema.org Demand says what a client wants,
  // for how much and where. Only the same indexable cards carry it, so the markup cannot
  // outlive the page.
  const demand = indexable
    ? buildGigDemand(lead, {
      baseUrl: publicBaseUrl,
      title: leadTitle(lead) || lead.title,
    })
    : undefined;
  if (posting && imageUrl) (posting as Record<string, unknown>).image = imageUrl;
  const headExtra = `
<meta name="description" content="${escapeHtml(cleanText)}">
${canonical ? `<link rel="canonical" href="${escapeHtml(canonical)}">` : ''}
${indexable ? '' : '<meta name="robots" content="noindex">'}
${posting ? `<script type="application/ld+json">\n${jsonForScript(posting)}\n</script>` : ''}${demand ? `<script type="application/ld+json">\n${jsonForScript(demand)}\n</script>` : ''}
${canonical && imageUrl ? `<script type="application/ld+json">
${jsonForScript({ '@context': 'https://schema.org', '@type': 'WebPage', url: canonical, primaryImageOfPage: imageUrl })}
</script>` : ''}`;

  return layout({
    title: indexable ? leadSeoTitle(lead) : leadTitle(lead),
    version,
    active: 'leads',
    body,
    head: headExtra,
    script: copyScript,
    auth: data.auth,
    lang,
    og: {
      description: ogDescription,
      type: 'article',
      url: canonical,
      image: imageUrl,
      imageAlt: ogDescription,
    },
  });
}

function formatSourceError(errStr: string, kind: string): string {
  if (!errStr) return '';
  const lower = errStr.toLowerCase();
  let explanation = '';
  let hint = '';

  if (kind === 'telegram' || lower.includes('telegram') || lower.includes('fetch failed')) {
    if (lower.includes('fetch failed') || lower.includes('econnreset') || lower.includes('etimedout')) {
      explanation = 'Сбой сети или ограничение Telegram API';
      hint = 'Канал временно недоступен или IP-сервера временно ограничен со стороны Telegram. Рекомендуется повторить опрос через 5-10 минут или проверить доступность канала.';
    } else if (lower.includes('flood') || lower.includes('429')) {
      explanation = 'Превышен лимит запросов (Rate Limit)';
      hint = 'Telegram временно ограничил частые обращения (FLOOD_WAIT). Подождите несколько минут перед повторным опросом.';
    } else {
      explanation = errStr.length > 50 ? `${errStr.slice(0, 48)}...` : errStr;
      hint = errStr;
    }
  } else if (lower.includes('404') || lower.includes('not found')) {
    explanation = 'Адрес не найден (404 Not Found)';
    hint = 'Удаленная страница или RSS-фид удален или перемещен. Проверьте правильность URL в настройках.';
  } else if (lower.includes('403') || lower.includes('401') || lower.includes('forbidden')) {
    explanation = 'Доступ запрещен (WAF / Cloudflare или неверный токен)';
    hint = 'Сайт заблокировал обращение сервера через защитный экран Cloudflare/WAF. Рекомендуется отправлять лиды через браузерное расширение.';
  } else {
    explanation = errStr.length > 50 ? `${errStr.slice(0, 48)}...` : errStr;
    hint = errStr;
  }

  return `<div class="source-error-tooltip" title="${escapeHtml(hint)}"><span class="info-icon">?</span> <span>${escapeHtml(explanation)}</span></div>`;
}

/** Public home of a source: the board itself, not our feed URL. */
function sourceHomepage(source: SourceRecord): string | undefined {
  const config = source.config;
  if (source.kind === 'telegram' && typeof config.channel === 'string') return `https://t.me/s/${config.channel}`;
  const fixed: Partial<Record<string, string>> = {
    kwork: 'https://kwork.ru/projects', trudvsem: 'https://trudvsem.ru', hh: 'https://hh.ru', remoteok: 'https://remoteok.com',
  };
  if (fixed[source.kind]) return fixed[source.kind];
  if (typeof config.url === 'string') {
    try {
      return new URL(config.url).origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Where leads come from, for readers: boards, what part of each, how much today. */
function renderPublicSources(data: SourcesPageData, health: SourceHealth[]): string {
  const lang = data.lang ?? 'ru';
  const t = getTranslations(lang);
  const ru = lang === 'ru';
  const sorted = [...health].sort((a, b) => b.last24h.inserted - a.last24h.inserted);
  const total = sorted.reduce((sum, item) => sum + item.last24h.inserted, 0);
  const cards = sorted
    .map((item) => {
      const displaySourceTitle = translateSourceTitle(item.source.title, lang);
      const [platform, scope] = displaySourceTitle.split(/\s+—\s+/, 2);
      const fromPeople = item.source.kind === 'webhook';
      const home = fromPeople ? undefined : sourceHomepage(item.source);
      const down = Boolean(item.lastRun?.error);
      return `<div class="source-card">
        <div class="source-card-head">
          <a class="source-card-title" href="/sources/${escapeHtml(item.source.id)}">${escapeHtml(platform ?? displaySourceTitle)}</a>
          ${scope ? `<span class="source-scope">${escapeHtml(scope)}</span>` : fromPeople ? `<span class="source-scope">${ru ? 'от участников' : 'from participants'}</span>` : ''}
        </div>
        <div class="source-card-meta">
          <strong>${item.last24h.inserted}</strong> ${ru ? plural(item.last24h.inserted, ['новый', 'новых', 'новых']) + ' за сутки' : 'new in 24 h'}
          ${down ? ` · <span class="text-warn">${ru ? 'временно недоступен' : 'temporarily unavailable'}</span>` : ''}
          ${home ? ` · <a href="${escapeHtml(home)}" target="_blank" rel="noopener noreferrer">${escapeHtml(new URL(home).hostname.replace(/^www\./, ''))} ↗</a>` : ''}
        </div>
      </div>`;
    })
    .join('');
  const body = `
<div class="page-head">
  <div>
    <h1>${ru ? 'Откуда заказы' : 'Where leads come from'}</h1>
    <p class="muted small">${sorted.length} ${ru ? plural(sorted.length, ['источник', 'источника', 'источников']) : 'sources'} · ${total} ${ru ? plural(total, ['новый', 'новых', 'новых']) + ' за сутки' : 'new in 24 h'}</p>
  </div>
</div>
<p class="sources-intro">${ru
    ? 'Хаб сам читает открытые ленты бирж — заказы и вакансии всех направлений, от разработки до дизайна, текстов и маркетинга, — а участники присылают заказы со своих узлов и парсеров. Дубли с разных площадок склеиваются в один заказ.'
    : 'The hub reads open board feeds itself, gigs and jobs of every trade from development to design, writing and marketing, and participants send leads from their nodes and parsers. Duplicates across boards are merged into one lead.'}</p>
<div class="source-grid">${cards}</div>
<div class="sources-cta">
  <a class="btn ghost" href="${REPO_URL}/issues/new?template=source-request.yml" target="_blank" rel="noopener noreferrer">${ru ? 'Предложить источник' : 'Suggest a source'}</a>
  <a class="btn ghost" href="${REPO_URL}/blob/main/docs/${ru ? 'GETTING_STARTED.md#5-делиться-с-хабом-и-получать-рейтинг' : 'GETTING_STARTED_EN.md#5-sharing-with-the-hub-and-earning-reputation'}" target="_blank" rel="noopener noreferrer">${ru ? 'Подключить свой узел или парсер' : 'Connect your node or parser'}</a>
</div>`;
  return layout({ title: t.navSources, version: data.version, active: 'sources', body, auth: data.auth, lang, head: `<meta name="description" content="${escapeHtml(ru
    ? `Площадки, с которых openradar собирает заказы и вакансии: ${sorted.length} источников, ${total} новых публикаций за сутки. Открытые ленты бирж и узлы участников.`
    : `The boards openradar reads: ${sorted.length} sources, ${total} new posts in the last 24 hours. Open board feeds and participant nodes.`)}">
<link rel="canonical" href="${escapeHtml(`${publicBaseUrl ?? ''}/sources`)}">` });
}

/** Russian-language boards; the rest of the boards are foreign. */
const RU_PRESETS = new Set(['fl-all', 'habr-career', 'kwork-all', 'trudvsem-remote', 'hh-it', 'hh-remote-project', 'freelancehunt', 'getmatch']);
const CATALOG_GROUPS: Array<{ titleRu: string; titleEn: string; test: (preset: SourcePreset) => boolean }> = [
  { titleRu: 'Российские биржи и вакансии', titleEn: 'Russian boards and vacancies', test: (preset) => RU_PRESETS.has(preset.id) },
  { titleRu: 'Зарубежные доски', titleEn: 'International boards', test: (preset) => !RU_PRESETS.has(preset.id) && preset.kind !== 'ats' },
  { titleRu: 'Карьерные страницы компаний', titleEn: 'Company career pages', test: (preset) => preset.kind === 'ats' },
];

/** Ready-made platforms: what each one is and whether this node already reads it. */
export function renderSourceCatalogPage(data: SourceCatalogPageData): string {
  const lang = data.lang ?? 'ru';
  const ru = lang !== 'en';
  const missing = data.items.filter((item) => !item.sourceId).length;
  const groups = CATALOG_GROUPS.map((group) => ({
    title: ru ? group.titleRu : group.titleEn,
    items: data.items.filter((item) => group.test(item.preset)),
  })).filter((group) => group.items.length);
  const card = (item: SourceCatalogPageData['items'][number]): string => `<div class="catalog-card">
    <div class="catalog-card-body">
      <div class="catalog-card-title">${escapeHtml(translateSourceTitle(item.preset.title, lang))}</div>
      <div class="catalog-card-meta">${escapeHtml(KIND_LABELS[item.preset.kind] ?? item.preset.kind)}</div>
      <p class="catalog-card-desc">${escapeHtml(item.preset.description)}</p>
    </div>
    <div class="catalog-card-side">${item.sourceId
      ? `<a class="btn ghost" href="/sources/${escapeHtml(item.sourceId)}">${item.enabled ? (ru ? 'Подключено' : 'Connected') : (ru ? 'Выключено' : 'Off')}</a>`
      : `<form method="post" action="/sources/catalog/${escapeHtml(item.preset.id)}"><button class="btn" type="submit">${ru ? 'Подключить' : 'Connect'}</button></form>`}</div>
  </div>`;
  const body = `
<a class="back" href="/sources">← ${ru ? 'Источники' : 'Sources'}</a>
<div class="page-head">
  <div>
    <h1>${ru ? 'Каталог площадок' : 'Platform catalog'}</h1>
    <p class="muted small">${ru ? 'Готовые настройки проверенных бирж и досок. Подключённая площадка становится источником этого узла и опрашивается сразу.' : 'Preconfigured settings for vetted boards and job sites. A connected platform becomes a source of this node and is polled immediately.'}</p>
  </div>
  ${missing ? `<div class="actions"><form method="post" action="/sources/presets"><button class="btn ghost" type="submit">${ru ? `Подключить все (${missing})` : `Connect all (${missing})`}</button></form></div>` : ''}
</div>
<div class="sources-catalog">${groups.map((group) => `<section><h2>${escapeHtml(group.title)}</h2><div class="catalog-grid">${group.items.map(card).join('')}</div></section>`).join('')}</div>`;
  return layout({ title: ru ? 'Каталог площадок' : 'Platform catalog', version: data.version, active: 'sources', body, auth: data.auth, lang: data.lang });
}

export function renderSourcesPage(data: SourcesPageData): string {
  const { version, lang = 'ru', isAdmin } = data;
  const t = getTranslations(lang);
  // Readers see the sources that work for the feed; disabled ones are the operator's business.
  const health = isAdmin ? data.health : data.health.filter((item) => item.source.enabled);
  if (!isAdmin) return renderPublicSources(data, health);
  const rows = health
    .map((item) => {
      const status = healthStatus(item, lang);
      const error = item.lastRun?.error;
      return `<a class="row" href="/sources/${escapeHtml(item.source.id)}">
        <div>
          <div class="row-title">${escapeHtml(translateSourceTitle(item.source.title, lang))}</div>
          <div class="row-meta">${escapeHtml(KIND_LABELS[item.source.kind] ?? item.source.kind)} · <span class="dot ${status.dot}"></span>${status.label} · ${formatRelative(item.lastRun?.startedAt, lang)}</div>
          ${error ? formatSourceError(error, item.source.kind) : ''}
        </div>
        <div class="row-side">${item.last24h.found} / ${item.last24h.inserted} / ${item.last24h.delivered}</div>
      </a>`;
    })
    .join('');
  const newTotal = health.reduce((sum, item) => sum + item.last24h.inserted, 0);
  const subtitle = isAdmin
    ? `${health.length} ${plural(health.length, ['источник', 'источника', 'источников'])} · ${health.filter((item) => item.source.enabled).length} активных · 24ч: найдено / новых / доставлено`
    : `${health.length} ${plural(health.length, ['источник', 'источника', 'источников'])} · ${newLeadsLabel(newTotal)}`;

  const empty = `<div class="empty">
    <h2>Источников пока нет</h2>
    <p>Подключите площадки из каталога (FL.ru, Хабр Карьера, Kwork, hh.ru, зарубежные доски) или добавьте свой источник вручную.</p>
    <div class="center-actions">
      <a class="btn" href="/sources/catalog">Открыть каталог</a>
      <a class="btn ghost" href="/sources/new">Добавить вручную</a>
    </div>
  </div>`;

  const body = `
<div class="page-head">
  <div>
    <h1>${escapeHtml(t.navSources)}</h1>
    <p class="muted small"><a href="/sources/quality">${lang === 'ru' ? 'Качество источников' : 'Source quality'}</a></p>
    <p class="muted small">${subtitle}</p>
  </div>
  <div class="actions"><a class="btn ghost" href="/sources/catalog">Каталог площадок</a><a class="btn" href="/sources/new">${escapeHtml(t.addSource)}</a></div>
</div>
<div class="list">${rows || empty}</div>`;

  return layout({
    title: t.navSources,
    version,
    active: 'sources',
    body,
    auth: data.auth,
    lang,
  });
}

export function renderSourcePage(data: SourcePageData): string {
  const { source, health, leads, runs, version, notice, lang = 'ru' } = data;
  const t = getTranslations(lang);
  const displaySourceTitle = translateSourceTitle(source.title, lang);
  if (!data.isAdmin) {
    const publicStatus = publicHealthStatus(health, lang);
    const rows = leads.map((lead) => leadRow(lead, source, lang, false)).join('');
    return layout({
      title: displaySourceTitle,
      version,
      active: 'sources',
      body: `
<a class="back" href="/sources">← ${escapeHtml(t.navSources)}</a>
<div class="page-head">
  <div>
    <h1>${escapeHtml(displaySourceTitle)}</h1>
    <p class="muted small">${escapeHtml(KIND_LABELS[source.kind] ?? source.kind)} · <span class="dot ${publicStatus.dot}"></span>${publicStatus.label} · ${newLeadsLabel(health.last24h.inserted, lang)}</p>
  </div>
</div>
<div class="list">${rows || `<div class="empty">${escapeHtml(t.emptyTitle)}</div>`}</div>`,
      auth: data.auth,
      lang,
    });
  }
  const status = healthStatus(health);
  const config = configEntries(source.config)
    .map(([key, value]) => `<div><dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join('');

  const isUserTelegram = source.config.userTelegram === true;
  const webhook = source.kind === 'webhook' && !isUserTelegram
    ? `<p class="hint" style="margin-top:12px">Приём: <code>POST /api/ingest/${escapeHtml(source.id)}</code> с заголовком <code>x-radar-token</code>.</p>`
    : '';
  const robotsVerdict = data.robots?.item.robots;
  const robots = isUserTelegram || source.kind === 'webhook'
    ? ''
    : !data.robots
      ? '<p class="muted small">robots.txt ещё не проверялся: проверка идёт раз в сутки, вручную — <code>radar robots</code>.</p>'
      : !robotsVerdict
        ? `<p class="muted small">robots.txt не применяется: ${escapeHtml(data.robots.item.note ?? '')}.</p>`
        : `<p class="small">${robotsVerdict.verdict === 'disallowed'
            ? `<span class="text-warn">robots.txt запрещает этот адрес</span> (<code>${escapeHtml(robotsVerdict.rule ?? '')}</code>). Защиту сайтов не обходим: источник стоит отложить или перевести на разрешённый адрес.`
            : robotsVerdict.verdict === 'allowed'
              ? `robots.txt разрешает этот адрес${robotsVerdict.rule ? ` (<code>${escapeHtml(robotsVerdict.rule)}</code>)` : ''}.`
              : `robots.txt проверить не удалось: ${escapeHtml(robotsVerdict.reason ?? '')}.`}
          <span class="muted">Проверено ${formatRelative(data.robots.at, lang)}.</span></p>`;

  const userTelegramBanner = isUserTelegram
    ? `<div class="notice" style="margin-top:14px">${lang === 'ru'
        ? 'Агрегирующий системный источник для персональных Telegram-папок участников. Опрос выполняется в фоне каждые 15 минут через MTProto-сессии подключённых аккаунтов. Статистика по каналам и управление личными источниками — в <a href="/me">вашем профиле</a>.'
        : 'System aggregator for members\' personal Telegram folders. Polling runs every 15 minutes in the background via members\' MTProto sessions. Per-channel statistics and personal folder management are located in <a href="/me">your profile</a>.'}</div>`
    : '';

  const body = `
<a class="back" href="/sources">← ${escapeHtml(t.navSources)}</a>
${notice ? `<div class="notice">${escapeHtml(notice)}</div>` : ''}
${userTelegramBanner}
<div class="page-head">
  <div>
    <h1>${escapeHtml(source.title)}</h1>
    <p class="muted small">${escapeHtml(KIND_LABELS[source.kind] ?? source.kind)} · ${source.enabled ? 'включён' : 'выключен'} · <span class="dot ${status.dot}"></span>${status.label}</p>
  </div>
  <div class="actions">
    <button class="btn" data-poll="/api/sources/${escapeHtml(source.id)}/poll">Опросить</button>
    <a class="btn ghost" href="/sources/${escapeHtml(source.id)}/edit">Редактировать</a>
    <form class="inline" method="post" action="/sources/${escapeHtml(source.id)}/toggle">
      <button class="btn ghost" type="submit">${source.enabled ? 'Выключить' : 'Включить'}</button>
    </form>
    <form class="inline" method="post" action="/sources/${escapeHtml(source.id)}/delete" onsubmit="return confirm('Удалить источник?')">
      <button class="btn ghost danger" type="submit">Удалить</button>
    </form>
  </div>
</div>

${metricRow([
  { value: health.last24h.found, label: 'найдено за 24ч' },
  { value: health.last24h.inserted, label: 'новых' },
  { value: health.last24h.delivered, label: 'доставлено' },
  { value: health.last24h.rejected, label: 'отклонено' },
  { value: `${health.successRate}%`, label: 'успешных запусков' },
  { value: formatRelative(health.lastRun?.startedAt, lang), label: 'последний запуск' },
])}

<section>
  <h2>Конфигурация</h2>
  <dl class="meta-list">${config || '<div><dt>—</dt><dd>пусто</dd></div>'}</dl>
  ${webhook}
  ${robots}
</section>

<section>
  <h2>Лиды источника</h2>
  ${leadsTable(leads, undefined, lang)}
</section>

<section>
  <h2>Запуски</h2>
  ${runsTable(runs, undefined, false, lang)}
</section>`;

  return layout({
    title: source.title,
    version,
    active: 'sources',
    body,
    script: POLL_SCRIPT,
    auth: data.auth,
    lang,
  });
}

function configEntries(config: SourceRecord['config']): Array<[string, string]> {
  const hidden = new Set(['token', 'password', 'pass', 'secret']);
  return Object.entries(config)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => {
      if (hidden.has(key)) return [key, 'скрыто'];
      if (key === 'passwordEnv') return [key, `env: ${String(value)}`];
      if (Array.isArray(value)) return [key, value.join(', ')];
      if (typeof value === 'object') return [key, JSON.stringify(value)];
      if (typeof value === 'boolean') return [key, value ? 'да' : 'нет'];
      return [key, String(value)];
    });
}

function textField(
  name: string,
  label: string,
  value: string,
  placeholder = '',
  type = 'text',
  hint?: string,
  disabled = false,
): string {
  return `<label class="field">${escapeHtml(label)}
    <input type="${escapeHtml(type)}" name="${escapeHtml(name)}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}"${disabled ? ' disabled' : ''}>
    ${hint ? `<span class="hint">${escapeHtml(hint)}</span>` : ''}
  </label>`;
}

export function renderNewSourcePage(data: NewSourcePageData): string {
  const { kinds, values, error, version, mode, action, submitLabel, sourceId } = data;
  const editing = mode === 'edit';
  const known = new Set(KIND_GROUPS.flatMap((group) => group.kinds));
  const groups = [...KIND_GROUPS, { title: 'Другие', kinds: kinds.filter((kind) => !known.has(kind)) }]
    .map((group) => ({ ...group, kinds: group.kinds.filter((kind) => kinds.includes(kind) && (!editing || kind === values.kind)) }))
    .filter((group) => group.kinds.length);
  const picker = groups
    .map((group) => `<div class="kind-group">
      ${editing ? '' : `<div class="kind-group-title">${escapeHtml(group.title)}</div>`}
      <div class="kind-grid">${group.kinds
        .map((kind) => `<label class="kind-card">
          <input type="radio" name="kind" value="${escapeHtml(kind)}"${kind === values.kind ? ' checked' : ''}${editing ? ' readonly' : ''}>
          <span class="kind-card-name">${escapeHtml(KIND_LABELS[kind] ?? kind)}</span>
          ${KIND_HINTS[kind] ? `<span class="kind-card-hint">${escapeHtml(KIND_HINTS[kind]!)}</span>` : ''}
        </label>`)
        .join('')}</div>
    </div>`)
    .join('');

  const body = `
<a class="back" href="${editing && sourceId ? `/sources/${escapeHtml(sourceId)}` : '/sources'}">← Источники</a>
<div class="page-head">
  <div>
    <h1>${editing ? 'Редактировать источник' : 'Новый источник'}</h1>
    <p class="muted small">${editing ? 'Название и фильтры можно менять. Тип источника фиксирован.' : 'Источник опрашивается этим узлом, и найденное попадает в его ленту. Известные биржи и доски уже настроены в <a href="/sources/catalog">каталоге площадок</a>: там их подключают одной кнопкой.'}</p>
  </div>
</div>
${error ? `<div class="error-box" style="margin-bottom:16px">${escapeHtml(error)}</div>` : ''}

<form class="form" method="post" action="${escapeHtml(action)}">
  <fieldset class="kind-picker">
    <legend>Тип</legend>
    ${picker}
  </fieldset>
  <label class="field">Название
    <input name="title" value="${escapeHtml(values.title)}" placeholder="Например, Городские чаты" required>
  </label>

  <div data-kind="rss">
    ${textField('url', 'URL фида', values.url, 'https://example.com/rss', 'url', 'RSS или Atom. Самый безопасный источник.')}
  </div>

  <div data-kind="telegram">
    ${textField('channel', 'Публичный канал', values.channel, 'stavropol_jobs', 'text', 'Без @. Читается только публичный preview t.me/s/.')}
  </div>

  <div data-kind="telegram-account">
    <fieldset>
      <legend>Telegram через свой аккаунт</legend>
      <p class="hint">Читает каналы и чаты, где состоит аккаунт, в том числе закрытые. Один раз выполните на сервере <code>radar telegram login</code> и положите сессию в <code>.env</code>; список чатов покажет <code>radar telegram chats</code>. Посты из закрытых чатов станут видны в ленте этого узла: добавляйте только чаты для заказов и вакансий.</p>
      ${textField('folder', 'Папка Telegram', values.folder, 'openradar', 'text', 'Удобнее всего: создайте в Telegram папку и перетаскивайте в неё рабочие каналы и группы — источник сам подхватит их в течение получаса. Личные переписки не читаются, даже если лежат в папке.')}
      ${textField('chats', 'Каналы и чаты', values.chats, '@freelance_jobs, -1001234567890', 'text', 'Необязательно, если указана папка. Через запятую: @имя, ссылка t.me или числовой ID.')}
      ${textField('sessionEnv', 'Переменная с сессией', values.sessionEnv || 'RADAR_TELEGRAM_SESSION', 'RADAR_TELEGRAM_SESSION', 'text', 'Для второго аккаунта — RADAR_TELEGRAM_SESSION_ИМЯ латиницей.')}
    </fieldset>
  </div>

  <div data-kind="kwork">
    ${textField('categoryId', 'ID рубрики Kwork', values.categoryId, '11', 'text', 'Необязательно. Пусто — все проекты.')}
  </div>

  <div data-kind="hh">
    <div class="grid">
      ${textField('query', 'Поисковый запрос', values.query, 'python OR golang', 'text', 'Как в поиске hh.ru. Пусто — все вакансии.')}
      ${textField('area', 'Регион', values.area, '113', 'text', 'ID региона hh.ru: 113 — Россия, 1 — Москва, 2 — Санкт-Петербург.')}
    </div>
  </div>

  <div data-kind="trudvsem">
    ${textField('query', 'Поисковый запрос', values.query, 'программист', 'text', 'Пусто — все вакансии портала.')}
  </div>

  <div data-kind="remoteok">
    ${textField('query', 'Тег', values.query, 'dev', 'text', 'Тег RemoteOK, например dev, design, marketing. Пусто — все вакансии.')}
  </div>

  <div data-kind="remotive">
    ${textField('remotiveCategory', 'Категория', values.remotiveCategory, 'software-dev', 'text', 'Категория Remotive, например software-dev, design. Пусто — все.')}
  </div>

  <div data-kind="arbeitnow">
    <p class="hint">Настраивать нечего: источник читает свежие вакансии открытого API Arbeitnow.</p>
  </div>

  <div data-kind="hn">
    <p class="hint">Настраивать нечего: источник находит тред текущего месяца и читает его комментарии.</p>
  </div>

  <div data-kind="ats">
    <label class="field">Система найма
      <select name="provider">
        ${ATS_PROVIDERS.map((provider) => `<option value="${provider}"${values.provider === provider ? ' selected' : ''}>${ATS_LABELS[provider]}</option>`).join('')}
      </select>
    </label>
    ${textField('companies', 'Компании', values.companies, 'gitlab=GitLab, cloudflare=Cloudflare', 'text', 'Через запятую: имя компании в адресе её доски (boards.greenhouse.io/gitlab → gitlab), после «=» — название для ленты. За опрос читается несколько компаний по кругу.')}
  </div>

  <div data-kind="sitemap">
    ${textField('url', 'Адрес карты сайта', values.url, 'https://example.com/sitemap.xml', 'url', 'sitemap.xml площадки; вложенные карты читаются тоже.')}
    ${textField('pattern', 'Шаблон страниц вакансий', values.pattern, '/vacancies/(\\d+)', 'text', 'Регулярное выражение для адресов вакансий; группа в скобках — номер вакансии. Новые страницы читаются с паузой, разметка JobPosting даёт зарплату и компанию.')}
  </div>

  <div data-kind="alexandria">
    <fieldset>
      <legend>Alexandria (Firecrawl)</legend>
      <p class="hint">Международные вакансии BlitzAPI через официальный API Firecrawl. Ключ FIRECRAWL_API_KEY задаётся в переменных окружения узла (не здесь); кредиты Firecrawl списываются за запись, пустые ответы бесплатны. Ключ получить на firecrawl.dev.</p>
      ${textField('titles', 'Должности', values.titles, 'Product Manager, Data Scientist', 'text', 'Через запятую. Пусто — все должности.')}
      ${textField('countries', 'Страны', values.countries, 'US, GB, DE', 'text', 'ISO-коды через запятую. Пусто — все страны.')}
      <div class="grid">
        ${textField('lastDays', 'Свежесть, дней', values.lastDays || '30', '30', 'number', 'От 1 до 90.')}
        ${textField('maxResults', 'Записей за опрос', values.maxResults || '20', '20', 'number', 'От 1 до 100: каждая запись тратит кредиты.')}
      </div>
    </fieldset>
  </div>

  <div data-kind="webhook">
    <p class="hint">${editing ? 'Токен источника не меняется. Он остался тем же, что был при создании.' : 'Токен источника будет сгенерирован автоматически и показан один раз после создания.'}</p>
  </div>

  <div data-kind="imap">
    <fieldset>
      <legend>IMAP</legend>
      <div class="grid">
        ${textField('host', 'Хост', values.host, 'imap.example.com')}
        ${textField('port', 'Порт', values.port || '993', '993', 'number')}
        ${textField('user', 'Пользователь', values.user, 'radar@example.com')}
        ${textField('passwordEnv', 'Переменная с паролем', values.passwordEnv, 'RADAR_IMAP_PASSWORD', 'text', 'Имя env-переменной, не сам пароль.')}
        ${textField('mailbox', 'Папка', values.mailbox || 'INBOX', 'INBOX')}
        ${textField('sinceDays', 'Дней назад', values.sinceDays || '7', '7', 'number')}
      </div>
      ${textField('subjectIncludes', 'Фильтр по теме', values.subjectIncludes, 'заказ, срочно', 'text', 'Через запятую. Пусто — все письма.')}
    </fieldset>
  </div>

  <fieldset>
    <legend>Общие фильтры</legend>
    <div class="grid">
      ${textField('city', 'Город', values.city, 'Ставрополь')}
      ${textField('minBudget', 'Минимальный бюджет, ₽', values.minBudget, '1000', 'number')}
      ${textField('limit', 'Лимит за опрос', values.limit, '20', 'number')}
    </div>
    ${textField('includeKeywords', 'Обязательные слова', values.includeKeywords, 'сантехник, электрик', 'text', 'Через запятую. Лид без них будет отклонён.')}
    ${textField('excludeKeywords', 'Стоп-слова', values.excludeKeywords, 'бесплатно, вакансия', 'text', 'Через запятую.')}
    <label class="field" style="display:flex;gap:8px;align-items:center">
      <input type="checkbox" name="share" value="on"${values.share ? ' checked' : ''} style="accent-color:var(--ink);width:16px;height:16px">
      <span>Отправлять лиды в хаб (нужны RADAR_HUB_URL и RADAR_NODE_KEY)</span>
    </label>
  </fieldset>

  <fieldset>
    <legend>Опрос и жизнь поста</legend>
    <div class="grid">
      ${textField('intervalSec', 'Интервал опроса, сек', values.intervalSec, '', 'number', 'Пусто — собственный темп адаптера: у медленных бордов он уже снижен, чтобы не перекачивать одни и те же посты.')}
      ${textField('perPoll', 'Элементов за опрос', values.perPoll, '', 'number', 'Для ротации компаний и sitemap: сколько читать за один тик.')}
      ${textField('maxAgeDays', 'Жизнь поста, дней', values.maxAgeDays, '', 'number', 'Заказы и вакансии уходят из ленты через столько дней. 0 — не удалять.')}
    </div>
  </fieldset>

  <div>
    <button class="btn" type="submit">${escapeHtml(submitLabel)}</button>
  </div>
</form>

<script>
function syncKind() {
  const kind = document.querySelector('input[name="kind"]:checked')?.value;
  for (const group of document.querySelectorAll('[data-kind]')) {
    group.hidden = group.dataset.kind !== kind;
    // Several types share field names (url, query): only the shown group is sent.
    for (const field of group.querySelectorAll('input, select')) field.disabled = group.hidden;
  }
}
for (const radio of document.querySelectorAll('input[name="kind"]')) radio.addEventListener('change', syncKind);
syncKind();
</script>`;

  return layout({
    title: editing ? 'Редактировать источник' : 'Новый источник',
    version,
    active: 'sources',
    body,
    auth: data.auth,
    lang: data.lang,
  });
}

export function renderSourceCreatedPage(data: CreatedSourcePageData): string {
  const { source, token, version, lang } = data;
  const body = `
<a class="back" href="/sources">← Источники</a>
<div class="page-head">
  <div>
    <h1>Источник создан</h1>
    <p class="muted small">Токен показывается один раз. Сохраните его — он понадобится расширению или внешнему сервису.</p>
  </div>
</div>
<pre class="token">${escapeHtml(token)}</pre>
<p style="margin-top:16px"><a class="btn" href="/sources/${escapeHtml(source.id)}">Открыть источник</a></p>`;

  return layout({
    title: 'Источник создан',
    version,
    active: 'sources',
    body,
    lang,
  });
}

export interface ProfilePageData {
  version: string;
  auth?: AuthDisplay;
  lang?: SupportedLang;
  tier: 'guest' | 'member' | 'active' | 'core' | 'admin';
  /** Feed delay per tier in minutes (hub mode); empty on a node without delays. */
  delays: Partial<Record<'guest' | 'member' | 'active' | 'core', number>>;
  hubMode: boolean;
  pubkey?: string;
  rating?: number;
  /** Points of the last 30 days, newest first. */
  ledger?: Array<{ leadId: string; kind: string; points: number; createdAt: string; title?: string }>;
  /** What the account brought, newest first. */
  posts?: Array<{ leadId: string; title: string; receivedAt: string; first: boolean; status: 'credited' | 'waiting' | 'hidden' }>;
  /** Saved searches of a signed-in GitHub user. */
  subscriptions?: {
    list: SubscriptionRecord[];
    telegramLinked: boolean;
    /** The hub runs a subscription bot (RADAR_SUBSCRIPTION_BOT). */
    botAvailable: boolean;
    botUsername?: string;
    /** Fresh one-time link code for /start in the bot, shown right after clicking Connect. */
    linkCode?: string;
    /** Result of the last action: created, deleted, limit, bad_url… */
    notice?: string;
  };
  /** The account's public page and whether it shows. */
  publicProfile?: { handle: string; on: boolean };
  /** Where the account's orders come from. */
  sourcesActivity?: Array<{ title: string; group: 'boards' | 'telegram'; href?: string; day: number; week: number; total: number; lastAt?: string }>;
  /** Members' own Telegram accounts and sources; set only when RADAR_USER_TELEGRAM is on. */
  telegram?: {
    accounts: Array<{ id: string; tgUserId: number; tgUsername: string | null; displayName: string | null; status: string }>;
    sources: Array<{ id: string; title: string; folder: string | null; chats: string[]; lastPolledAt: string | null; lastCount: number; lastError: string | null }>;
  };
  /** The personal token an AI agent uses on /mcp. */
  agent?: {
    hasToken: boolean;
    /** A token issued in this response, shown once. */
    newToken?: string;
    mcpUrl: string;
    revoked?: boolean;
  };
}

/** Members' own Telegram: accounts linked by QR and the folders or chats read from them. */
/** Line icons in the text colour: the interface has no emoji. */
const ICON_PATHS: Record<string, string> = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
};

function icon(name: string): string {
  return `<svg class="ui-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
}

/**
 * One dialog for everything that cannot be undone. A form or button with data-confirm asks
 * first; data-confirm-text and data-confirm-action fill the details. Cancel has the focus.
 */
function confirmDialog(lang: SupportedLang): string {
  const cancel = lang === 'ru' ? 'Отмена' : 'Cancel';
  return `<dialog class="confirm-dialog" id="confirm-dialog" aria-labelledby="confirm-title">
  <h3 id="confirm-title"></h3><p id="confirm-text"></p>
  <div class="confirm-actions"><button class="btn ghost" type="button" data-confirm-no autofocus>${cancel}</button><button class="btn" type="button" data-confirm-yes></button></div>
</dialog>
<script>(() => {
  const dialog = document.getElementById('confirm-dialog');
  const yes = dialog.querySelector('[data-confirm-yes]');
  const no = dialog.querySelector('[data-confirm-no]');
  window.askConfirm = (el) => new Promise((resolve) => {
    document.getElementById('confirm-title').textContent = el.dataset.confirm;
    const text = document.getElementById('confirm-text');
    text.textContent = el.dataset.confirmText || '';
    text.hidden = !el.dataset.confirmText;
    yes.textContent = el.dataset.confirmAction;
    const done = (answer) => { yes.onclick = no.onclick = dialog.oncancel = null; dialog.close(); resolve(answer); };
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
    dialog.oncancel = (event) => { event.preventDefault(); done(false); };
    dialog.showModal();
    no.focus();
  });
  document.querySelectorAll('form[data-confirm]').forEach((form) => form.addEventListener('submit', async (event) => {
    if (form.dataset.confirmed) return;
    event.preventDefault();
    if (!await window.askConfirm(form)) return;
    form.dataset.confirmed = '1';
    if (form.dataset.inPlace) form.dispatchEvent(new Event('in-place'));
    else form.submit();
  }));
})();</script>`;
}

function confirmAttrs(title: string, action: string, text = ''): string {
  return `data-confirm="${escapeHtml(title)}" data-confirm-action="${escapeHtml(action)}"${text ? ` data-confirm-text="${escapeHtml(text)}"` : ''}`;
}

function renderSourcesActivity(rows: NonNullable<ProfilePageData['sourcesActivity']>, lang: SupportedLang): string {
  const ru = lang === 'ru';
  const line = (row: (typeof rows)[number]): string => `<tr>
      <td>${row.href ? `<a href="${escapeHtml(row.href)}">${escapeHtml(row.title)}</a>` : escapeHtml(row.title)}</td>
      <td class="num">${row.day}</td>
      <td class="num">${row.week}</td>
      <td class="num">${row.total}</td>
      <td class="muted small">${row.lastAt ? formatRelative(row.lastAt, lang) : (ru ? 'ещё нет' : 'none yet')}</td>
    </tr>`;
  const part = (group: 'boards' | 'telegram', title: string): string => {
    const list = rows.filter((row) => row.group === group);
    return list.length ? `<tr class="activity-group"><td colspan="5">${title}</td></tr>${list.map(line).join('')}` : '';
  };
  return `<h2 id="sources-activity">${ru ? 'Откуда приходят заказы' : 'Where orders come from'}</h2>
  <table class="admin-table activity-table">
    <thead><tr><th>${ru ? 'Источник' : 'Source'}</th><th class="num">${ru ? 'Сутки' : 'Day'}</th><th class="num">${ru ? '7 дней' : '7 days'}</th><th class="num">${ru ? 'Всего' : 'Total'}</th><th>${ru ? 'Последний' : 'Latest'}</th></tr></thead>
    <tbody>${part('boards', ru ? 'Площадки: сбор через расширение' : 'Boards: collected by the extension')}${part('telegram', ru ? 'Telegram: каналы вашей папки и других участников' : 'Telegram: channels of your folder and other members')}</tbody>
  </table>`;
}

function renderUserTelegram(data: NonNullable<ProfilePageData['telegram']>, lang: SupportedLang): string {
  const ru = lang === 'ru';
  const when = (iso: string | null): string => (iso ? formatRelative(iso, lang) : (ru ? 'ещё не читали' : 'not read yet'));
  const accounts = data.accounts.map((a) => {
    const name = a.displayName ?? String(a.tgUserId);
    return `<li class="tg-row">
      <span class="tg-row-icon" aria-hidden="true">${escapeHtml(name.slice(0, 1).toUpperCase())}</span>
      <div class="tg-row-main"><strong>${escapeHtml(name)}</strong>${a.tgUsername ? ` <span class="muted">@${escapeHtml(a.tgUsername)}</span>` : ''}
        <div>${a.status === 'active'
          ? `<span class="profile-status credited">${ru ? 'подключён' : 'linked'}</span>`
          : `<span class="profile-status hidden">${ru ? 'сессия отозвана — подключите заново' : 'session revoked — link again'}</span>`}</div></div>
      <button class="btn ghost small" type="button" data-tg-unlink="${escapeHtml(a.id)}" ${confirmAttrs(
        ru ? `Отключить ${name}?` : `Unlink ${name}?`,
        ru ? 'Отключить' : 'Unlink',
        ru ? 'Сессия завершится в Telegram, а источники этого аккаунта удалятся. Найденные заказы останутся в ленте.' : 'The session ends in Telegram and this account\'s sources are deleted. Orders already found stay in the feed.',
      )}>${icon('logout')}${ru ? 'Отключить' : 'Unlink'}</button>
    </li>`;
  }).join('');
  const sources = data.sources.map((s) => {
    const what = [s.folder ? `${ru ? 'папка' : 'folder'} «${escapeHtml(s.folder)}»` : '', s.chats.length ? escapeHtml(s.chats.join(', ')) : ''].filter(Boolean).join(' · ');
    return `<li class="tg-row">
      <span class="tg-row-icon" aria-hidden="true">${icon('folder')}</span>
      <div class="tg-row-main"><strong>${escapeHtml(s.title)}</strong><div class="muted small">${what}</div>${s.lastError ? `<div class="small notice-inline">${escapeHtml(s.lastError)}</div>` : ''}</div>
      <div class="tg-row-meta">${s.lastPolledAt ? `${s.lastCount} ${ru ? plural(s.lastCount, ['пост', 'поста', 'постов']) : 'posts'}<br>` : ''}${when(s.lastPolledAt)}</div>
      <button class="btn ghost small icon-only" type="button" title="${ru ? 'Удалить' : 'Delete'}" aria-label="${ru ? `Удалить источник ${escapeHtml(s.title)}` : `Delete source ${escapeHtml(s.title)}`}" data-tg-source-delete="${escapeHtml(s.id)}" ${confirmAttrs(
        ru ? `Удалить источник «${s.title}»?` : `Delete source «${s.title}»?`,
        ru ? 'Удалить' : 'Delete',
        ru ? 'openradar перестанет его читать. Найденные заказы останутся в ленте.' : 'openradar stops reading it. Orders already found stay in the feed.',
      )}>${icon('trash')}</button>
    </li>`;
  }).join('');
  const active = data.accounts.filter((a) => a.status === 'active');
  const form = active.length ? `<form class="tg-source-form" data-tg-source-form${data.sources.length ? ' hidden' : ''}>
      ${active.length > 1 ? `<label>${ru ? 'Аккаунт' : 'Account'} <select name="accountId">${active.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.displayName ?? String(a.tgUserId))}</option>`).join('')}</select></label>` : `<input type="hidden" name="accountId" value="${escapeHtml(active[0]!.id)}">`}
      <label>${ru ? 'Название' : 'Name'} <input name="title" required maxlength="200" placeholder="${ru ? 'Каналы с заказами' : 'Job channels'}"></label>
      <label>${ru ? 'Папка в Telegram' : 'Telegram folder'}
        <input name="folder" maxlength="200" list="tg-folders-datalist" placeholder="${ru ? 'например, Работа' : 'e.g. Work'}" autocomplete="off">
        <datalist id="tg-folders-datalist"></datalist>
      </label>
      <div class="tg-folders-container" data-tg-folders-container hidden>
        <div class="muted small tg-folders-loading" data-tg-folders-loading hidden><span class="spinner tiny" aria-hidden="true"></span> ${ru ? 'Загрузка папок из Telegram…' : 'Loading folders from Telegram…'}</div>
        <span class="muted small" data-tg-folders-hint hidden>${ru ? 'Папки в аккаунте (нажмите для выбора):' : 'Folders in your account (click to select):'}</span>
        <div class="tg-folders-chips" data-tg-folders-list></div>
      </div>
      <label>${ru ? 'Или чаты, по одному в строке' : 'Or chats, one per line'} <textarea name="chats" rows="3" placeholder="@remote_jobs&#10;https://t.me/freelance_orders"></textarea></label>
      <p class="muted small">${ru ? 'Нужна папка или хотя бы один чат. Читаем раз в 15 минут.' : 'A folder or at least one chat. Read every 15 minutes.'}</p>
      <div class="tg-form-actions">
        <button class="btn" type="submit">${ru ? 'Сохранить' : 'Save'}</button>
        ${data.sources.length ? `<button class="btn ghost" type="button" data-tg-source-cancel>${ru ? 'Отмена' : 'Cancel'}</button>` : ''}
        <span class="small" data-tg-source-status></span>
      </div>
    </form>` : '';
  return `<h2 id="telegram-sources">${ru ? 'Telegram-источники' : 'Telegram sources'}</h2>
  <details class="tg-explain small"${data.accounts.length ? '' : ' open'}>
    <summary>${ru ? 'Как это работает и что видит сервер' : 'How it works and what the server sees'}</summary>
    <p>${ru
      ? 'Подключите свой Telegram, и openradar будет каждые 15 минут читать выбранную папку или каналы и добавлять найденные заказы в общую ленту от вашего имени — за них начисляются очки.'
      : 'Link your Telegram and openradar reads the folder or channels you pick every 15 minutes and adds the orders it finds to the shared feed in your name, for points.'}</p>
    <ul>
      <li>${ru ? 'Читаются <strong>только публичные</strong> каналы и группы — с адресом вида @name. Закрытые чаты и переписка с людьми не читаются никогда.' : 'Only <strong>public</strong> channels and groups (with an @name) are read. Private chats and conversations with people are never read.'}</li>
      <li>${ru ? 'Сервер получает доступ к аккаунту: сессия хранится зашифрованной (AES-256-GCM) и расшифровывается только на время чтения. В сам аккаунт сервер ничего не пишет: не отправляет сообщений и не отмечает чаты прочитанными.' : 'The server gets access to the account: the session is stored encrypted (AES-256-GCM) and decrypted only while reading. It never writes anything to the account: no messages sent, no chats marked as read.'}</li>
      <li>${ru ? '«Отключить» завершает сессию в самом Telegram и удаляет её отсюда. Её же видно и можно закрыть в Telegram: Настройки → Устройства.' : 'Unlink ends the session in Telegram itself and deletes it here. It is also listed in Telegram: Settings → Devices.'}</li>
    </ul>
  </details>
  ${accounts ? `<div class="tg-head"><h3>${ru ? 'Аккаунты' : 'Accounts'}</h3></div><ul class="tg-list">${accounts}</ul>` : ''}
  <div class="tg-connect" data-tg-connect>
    <button class="btn ${accounts ? 'ghost small' : ''}" type="button" data-tg-start>${icon('plus')}${accounts ? (ru ? 'Подключить ещё аккаунт' : 'Link another account') : (ru ? 'Подключить аккаунт Telegram' : 'Link a Telegram account')}</button>
    <div class="tg-qr" data-tg-qr hidden>
      <div class="tg-qr-placeholder" data-tg-qr-loading>
        <span class="spinner" aria-hidden="true"></span>
        <div>${ru ? 'Подключение к Telegram…' : 'Connecting to Telegram…'}<br><span class="muted small">${ru ? 'Генерируем QR-код для входа' : 'Generating login QR code'}</span></div>
      </div>
      <img data-tg-qr-img alt="${ru ? 'QR-код для входа в Telegram' : 'Telegram login QR code'}" width="220" height="220" hidden>
      <ol class="small">
        <li>${ru ? 'Откройте Telegram на телефоне' : 'Open Telegram on your phone'}</li>
        <li>${ru ? 'Настройки → Устройства → Подключить устройство' : 'Settings → Devices → Link Desktop Device'}</li>
        <li>${ru ? 'Наведите камеру на этот код' : 'Point the camera at this code'}</li>
      </ol>
      <form data-tg-password hidden>
        <label>${ru ? 'Облачный пароль Telegram (двухэтапная проверка)' : 'Telegram cloud password (two-step verification)'} <input type="password" name="password" autocomplete="off" required></label>
        <button class="btn small" type="submit">${ru ? 'Продолжить' : 'Continue'}</button>
      </form>
      <p class="small" data-tg-state></p>
      <button class="btn ghost small" type="button" data-tg-cancel>${ru ? 'Отмена' : 'Cancel'}</button>
    </div>
  </div>
  ${active.length || sources ? `<div class="tg-head"><h3>${ru ? 'Откуда читать' : 'What to read'}</h3>${active.length && sources ? `<button class="btn ghost small" type="button" data-tg-source-add>${icon('plus')}${ru ? 'Добавить источник' : 'Add a source'}</button>` : ''}</div>` : ''}
  ${sources ? `<ul class="tg-list">${sources}</ul>` : ''}
  ${form}
  <script>${userTelegramScript(lang)}</script>`;
}

function userTelegramScript(lang: SupportedLang): string {
  const ru = lang === 'ru';
  const text = {
    waiting: ru ? 'Ждём сканирования…' : 'Waiting for the scan…',
    scanned: ru ? 'Код отсканирован, входим…' : 'Scanned, signing in…',
    password: ru ? 'На аккаунте включена двухэтапная проверка: введите облачный пароль.' : 'Two-step verification is on: enter the cloud password.',
    done: ru ? 'Готово! Обновляем страницу…' : 'Done! Reloading…',
    expired: ru ? 'Код устарел. Нажмите «Подключить» ещё раз.' : 'The code expired. Press Link again.',
    error: ru ? 'Не получилось войти. Попробуйте ещё раз.' : 'Sign-in failed. Try again.',
    unavailable: ru ? 'Подключение сейчас недоступно.' : 'Linking is not available right now.',
    need: ru ? 'Укажите папку или хотя бы один чат.' : 'Give a folder or at least one chat.',
    failed: ru ? 'Не сохранилось, проверьте поля.' : 'Not saved, check the fields.',
  };
  return `(() => {
  const T = ${JSON.stringify(text)};
  const root = document.querySelector('[data-tg-connect]');
  if (!root) return;
  const qr = root.querySelector('[data-tg-qr]');
  const img = root.querySelector('[data-tg-qr-img]');
  const state = root.querySelector('[data-tg-state]');
  const pwd = root.querySelector('[data-tg-password]');
  const start = root.querySelector('[data-tg-start]');
  let id = null, timer = null, shown = '';
  const json = (url, method, body) => fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const stop = () => { if (timer) clearInterval(timer); timer = null; };
  const show = (s) => { state.textContent = s; };
  const poll = async () => {
    if (!id) return;
    const res = await fetch('/api/tg/auth/status/' + id, { credentials: 'same-origin' });
    if (!res.ok) { stop(); show(T.expired); return; }
    const st = await res.json();
    if (st.qrUrl && st.qrUrl !== shown) { shown = st.qrUrl; img.src = '/api/tg/auth/qr/' + id + '?v=' + Date.now(); }
    if (st.status === 'waiting_qr') show(T.waiting);
    else if (st.status === 'scanned') show(T.scanned);
    else if (st.status === 'waiting_password') { pwd.hidden = false; show(st.error || T.password); }
    else if (st.status === 'authenticated') { stop(); show(T.done); setTimeout(() => location.reload(), 800); }
    else if (st.status === 'expired') { stop(); show(T.expired); start.hidden = false; }
    else if (st.status === 'error') { stop(); show(st.error || T.error); start.hidden = false; }
  };
  const placeholder = root.querySelector('[data-tg-qr-loading]');
  start.addEventListener('click', async () => {
    start.hidden = true;
    qr.hidden = false;
    img.hidden = true;
    if (placeholder) placeholder.hidden = false;
    show(T.waiting);
    try {
      const res = await json('/api/tg/auth/start', 'POST');
      if (!res.ok) {
        if (placeholder) placeholder.hidden = true;
        qr.hidden = true;
        start.hidden = false;
        show(T.unavailable);
        return;
      }
      const data = await res.json();
      id = data.authSessionId; shown = data.qrUrl;
      img.onload = () => {
        if (placeholder) placeholder.hidden = true;
        img.hidden = false;
      };
      img.src = '/api/tg/auth/qr/' + id + '?v=' + Date.now();
      pwd.hidden = true;
      stop(); timer = setInterval(poll, 2000);
    } catch (_) {
      if (placeholder) placeholder.hidden = true;
      qr.hidden = true;
      start.hidden = false;
      show(T.unavailable);
    }
  });
  pwd.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = pwd.querySelector('input');
    await json('/api/tg/auth/password', 'POST', { authSessionId: id, password: input.value });
    input.value = ''; pwd.hidden = true; show(T.scanned);
  });
  root.querySelector('[data-tg-cancel]').addEventListener('click', async () => {
    stop();
    if (id) await json('/api/tg/auth/cancel', 'POST', { authSessionId: id });
    id = null; qr.hidden = true; start.hidden = false;
    if (placeholder) placeholder.hidden = true;
    img.hidden = true;
  });
  document.querySelectorAll('[data-tg-unlink]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await window.askConfirm(b))) return;
    b.disabled = true;
    await json('/api/tg/accounts/' + b.dataset.tgUnlink, 'DELETE');
    location.reload();
  }));
  document.querySelectorAll('[data-tg-source-delete]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await window.askConfirm(b))) return;
    await json('/api/user-sources/' + b.dataset.tgSourceDelete, 'DELETE');
    location.reload();
  }));
  const form = document.querySelector('[data-tg-source-form]');
  const add = document.querySelector('[data-tg-source-add]');
  const loadFolders = async () => {
    if (!form) return;
    const accountSelect = form.querySelector('select[name=accountId]');
    const accountInput = form.querySelector('input[name=accountId]');
    const accId = accountSelect ? accountSelect.value : (accountInput ? accountInput.value : '');
    const container = form.querySelector('[data-tg-folders-container]');
    const list = form.querySelector('[data-tg-folders-list]');
    const datalist = form.querySelector('#tg-folders-datalist');
    const loading = form.querySelector('[data-tg-folders-loading]');
    const hint = form.querySelector('[data-tg-folders-hint]');
    if (!container || !list) return;

    const render = (folders) => {
      if (!folders || !folders.length) return;
      if (datalist) {
        datalist.innerHTML = folders.map((f) => '<option value="' + f.title.replace(/"/g, '&quot;') + '">').join('');
      }
      list.innerHTML = folders.map((f) => {
        const title = f.title.replace(/"/g, '&quot;');
        const label = (f.emoticon ? f.emoticon + ' ' : '') + f.title + (f.peers ? ' (' + f.peers + ')' : '');
        return '<button type="button" class="tg-folder-chip" data-folder="' + title + '">' + label.replace(/</g, '&lt;') + '</button>';
      }).join('');
      if (loading) loading.hidden = true;
      if (hint) hint.hidden = false;
      container.hidden = false;
      list.querySelectorAll('[data-folder]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const folderInput = form.querySelector('input[name=folder]');
          const titleInput = form.querySelector('input[name=title]');
          if (folderInput) folderInput.value = btn.dataset.folder;
          if (titleInput && !titleInput.value.trim()) titleInput.value = btn.dataset.folder;
        });
      });
    };

    try {
      const cached = localStorage.getItem('tg_folders_' + accId);
      if (cached) render(JSON.parse(cached));
    } catch (_) {}

    if (list.children.length === 0) {
      container.hidden = false;
      if (loading) loading.hidden = false;
      if (hint) hint.hidden = true;
    }

    try {
      const res = await fetch('/api/tg/folders' + (accId ? '?accountId=' + encodeURIComponent(accId) : ''), { credentials: 'same-origin' });
      if (!res.ok) {
        if (loading) loading.hidden = true;
        return;
      }
      const data = await res.json();
      if (data.folders && data.folders.length) {
        try { localStorage.setItem('tg_folders_' + accId, JSON.stringify(data.folders)); } catch (_) {}
        render(data.folders);
      } else {
        if (loading) loading.hidden = true;
        if (list.children.length === 0) container.hidden = true;
      }
    } catch (_) {
      if (loading) loading.hidden = true;
    }
  };
  if (add) add.addEventListener('click', () => {
    form.hidden = false;
    add.hidden = true;
    form.querySelector('input[name=title]').focus();
    loadFolders();
  });
  if (form && !form.hidden) loadFolders();
  const accSelect = form ? form.querySelector('select[name=accountId]') : null;
  if (accSelect) accSelect.addEventListener('change', loadFolders);
  const close = document.querySelector('[data-tg-source-cancel]');
  if (close) close.addEventListener('click', () => { form.hidden = true; if (add) add.hidden = false; });
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const chats = String(f.get('chats') || '').split(/[\\s,]+/).map((c) => c.trim()).filter(Boolean);
    const folder = String(f.get('folder') || '').trim();
    const status = form.querySelector('[data-tg-source-status]');
    if (!folder && !chats.length) { status.textContent = T.need; return; }
    const res = await json('/api/user-sources', 'POST', { accountId: f.get('accountId'), title: f.get('title'), folder, chats });
    if (res.ok) location.reload(); else status.textContent = T.failed;
  });
})();`;
}

function renderAgentToken(data: NonNullable<ProfilePageData['agent']>, lang: SupportedLang): string {
  const ru = lang === 'ru';
  const config = JSON.stringify({ mcpServers: { openradar: { url: data.mcpUrl, headers: { Authorization: `Bearer ${data.newToken ?? 'mcp_…'}` } } } }, null, 2);
  const fresh = data.newToken
    ? `<p class="notice">${ru ? 'Скопируйте токен сейчас: больше он показан не будет. Новый токен отменяет старый.' : 'Copy the token now: it will not be shown again. A new token revokes the old one.'}</p>
  <pre class="code-block"><code>${escapeHtml(config)}</code></pre>`
    : '';
  const state = data.revoked
    ? `<p class="notice">${ru ? 'Токен отозван: агенты с ним больше не войдут.' : 'Token revoked: agents can no longer use it.'}</p>`
    : '';
  return `<h2 id="agent">${ru ? 'Токен для ИИ-агента' : 'Token for an AI agent'}</h2>
  ${state}
  <p class="small">${ru
    ? 'С этим токеном агент (Claude, ChatGPT, Cursor) подключается к MCP-серверу openradar от вашего имени: видит ленту с вашей задержкой и контактами и может подписать вас на поиск инструментом <code>save_search</code>. Больше он ничего не может: ни голосовать, ни менять профиль.'
    : 'With this token an agent (Claude, ChatGPT, Cursor) connects to the openradar MCP server as you: it sees the feed with your delay and contacts and can subscribe you to a search with <code>save_search</code>. Nothing else: no voting, no profile changes.'}</p>
  <div data-agent-result>${fresh}</div>
  <div class="subscription-actions">
    <form method="post" action="/me/agent-token#agent" data-in-place="1" data-agent-form class="inline-form"${data.hasToken ? ` ${confirmAttrs(ru ? 'Выпустить новый токен?' : 'Issue a new token?', ru ? 'Выпустить' : 'Issue', ru ? 'Старый токен перестанет работать, агентов придётся настроить заново.' : 'The old token stops working and agents need setting up again.')}` : ''}><button class="btn ghost small" type="submit">${data.hasToken ? (ru ? 'Выпустить новый' : 'Issue a new one') : (ru ? 'Выпустить токен' : 'Issue a token')}</button></form>
    ${data.hasToken ? `<form method="post" action="/me/agent-token/delete" class="inline-form" ${confirmAttrs(ru ? 'Отозвать токен?' : 'Revoke the token?', ru ? 'Отозвать' : 'Revoke', ru ? 'Агенты с ним больше не смогут войти.' : 'Agents can no longer use it.')}><button class="btn ghost small" type="submit">${ru ? 'Отозвать' : 'Revoke'}</button></form>` : ''}
  </div>
  <script>(() => {
    const form = document.querySelector('[data-agent-form]');
    const result = document.querySelector('[data-agent-result]');
    const issue = async () => {
      delete form.dataset.confirmed;
      const response = await fetch('/me/agent-token', { method: 'POST', headers: { accept: 'application/json' } });
      if (!response.ok) return form.submit();
      const { token, config } = await response.json();
      const note = document.createElement('p');
      note.className = 'notice';
      note.textContent = ${JSON.stringify(ru ? 'Скопируйте токен сейчас: больше он показан не будет. Новый токен отменяет старый.' : 'Copy the token now: it will not be shown again. A new token revokes the old one.')};
      const code = document.createElement('pre');
      code.className = 'code-block';
      code.textContent = config;
      result.replaceChildren(note, code);
      void token;
    };
    form.addEventListener('in-place', issue);
    form.addEventListener('submit', (event) => {
      if (form.dataset.confirm) return;
      event.preventDefault();
      issue();
    });
  })();</script>`;
}

const SUBSCRIPTION_NOTICES: Record<SupportedLang, Record<string, string>> = {
  ru: {
    created: 'Подписка создана. Новые заказы по ней придут не раньше, чем появятся в вашей ленте.',
    deleted: 'Подписка удалена.',
    paused: 'Подписка на паузе.',
    resumed: 'Подписка снова работает: придут заказы, которые появятся с этой минуты.',
    webhook: 'Подписка шлёт на вебхук. Секрет для проверки подписи — ниже.',
    telegram: 'Подписка шлёт в Telegram.',
    limit: 'Больше 20 подписок завести нельзя: удалите ненужные.',
    exists: 'Подписка с такими фильтрами уже есть.',
    empty: 'Чтобы следить, выберите в ленте хотя бы один фильтр или введите запрос.',
    bad_url: 'Адрес вебхука не подходит: нужен https-адрес в интернете, не во внутренней сети.',
    no_bot: 'На этом узле Telegram-бот не настроен.',
    not_found: 'Такой подписки нет.',
    rate_limited: 'Слишком много попыток — подождите минуту и попробуйте снова.',
  },
  en: {
    created: 'Subscription created. Its new leads arrive no earlier than they appear in your feed.',
    deleted: 'Subscription deleted.',
    paused: 'Subscription paused.',
    resumed: 'Subscription resumed: leads that appear from now on will arrive.',
    webhook: 'The subscription posts to a webhook. The signing secret is below.',
    telegram: 'The subscription posts to Telegram.',
    limit: 'At most 20 subscriptions: delete some first.',
    exists: 'You already follow these filters.',
    empty: 'To follow, set at least one filter or a search in the feed.',
    bad_url: 'That webhook URL will not do: it must be a public https address.',
    no_bot: 'This node has no Telegram bot.',
    not_found: 'No such subscription.',
    rate_limited: 'Too many attempts — wait a minute and try again.',
  },
};

function renderSubscriptions(data: NonNullable<ProfilePageData['subscriptions']>, lang: SupportedLang): string {
  const ru = lang === 'ru';
  const notice = data.notice ? SUBSCRIPTION_NOTICES[lang][data.notice] : undefined;
  const bot = data.botUsername ? `@${data.botUsername}` : (ru ? 'бот' : 'the bot');
  const linkCard = data.linkCode && data.botUsername
    ? (() => {
        const deepLink = `tg://resolve?domain=${encodeURIComponent(data.botUsername)}&start=${encodeURIComponent(data.linkCode)}`;
        const webLink = `https://t.me/${encodeURIComponent(data.botUsername)}?start=${encodeURIComponent(data.linkCode)}`;
        return `<div class="tg-link-card">
          <div class="tg-link-title">${ru ? 'Код привязки готов' : 'Link code ready'} <span class="muted small">· ${ru ? 'действует 1 час' : 'valid for 1 hour'}</span></div>
          <div class="subscription-actions">
            <a class="btn small" href="${escapeHtml(deepLink)}">${ru ? 'Открыть в Telegram' : 'Open in Telegram'}</a>
            <a class="btn ghost small" href="${escapeHtml(webLink)}" target="_blank" rel="noopener noreferrer">${ru ? 'Через браузер (t.me)' : 'Open via t.me'}</a>
          </div>
          <div class="muted small">${ru ? `Если клиент не открылся — отправьте ${escapeHtml(bot)} вручную:` : `If the app did not open, send ${escapeHtml(bot)}:`} <code>/start ${escapeHtml(data.linkCode)}</code></div>
        </div>`;
      })()
    : '';
  const telegram = data.telegramLinked
    ? `<p class="small">${ru ? `Подписки приходят в Telegram от ${escapeHtml(bot)}. Отключить — командой /stop боту.` : `Subscriptions arrive in Telegram from ${escapeHtml(bot)}. Unlink with /stop to the bot.`}</p>`
    : linkCard || (data.botAvailable
      ? `<form method="post" action="/me/telegram" class="tg-connect-row"><button class="btn ghost small" type="submit">${ru ? 'Получать подписки в Telegram' : 'Get subscriptions in Telegram'}</button><span class="muted small">${ru ? `бот ${escapeHtml(bot)}` : `via ${escapeHtml(bot)}`}</span></form>`
      : `<p class="muted small">${ru ? 'Telegram-бот на этом узле не настроен: подписки можно получать на вебхук.' : 'This node has no Telegram bot: use a webhook.'}</p>`);
  const rows = data.list.map((s) => {
    const feed = `/?${feedQuery(s.filters)}`;
    const where = s.channel === 'webhook'
      ? `${ru ? 'вебхук' : 'webhook'} <code>${escapeHtml(truncate(s.target ?? '', 48))}</code>`
      : 'Telegram';
    const state = s.paused
      ? `<span class="text-warn">${ru ? 'на паузе' : 'paused'}</span>`
      // A Telegram subscription without a linked chat never sends: the row said it was
      // "waiting for new leads", which reads as healthy. Measured on the hub: 23 subscriptions
      // across 14 accounts, none with a linked chat, and not one delivery ever attempted.
      : s.channel === 'telegram' && !data.telegramLinked
        ? `<span class="text-warn">${ru ? 'Telegram не привязан — доставки не будет' : 'Telegram not linked — nothing will be sent'}</span>`
        : s.lastError
          ? `<span class="text-warn" title="${escapeHtml(s.lastError)}">${ru ? `ошибка доставки (${s.failures})` : `delivery failed (${s.failures})`}</span>`
          : s.lastSentAt
            ? `${ru ? 'последняя отправка' : 'last sent'} ${formatRelative(s.lastSentAt, lang)}`
            : (ru ? 'ждёт новых заказов' : 'waiting for new leads');
    const secret = s.channel === 'webhook' && s.secret
      ? `<details class="small"><summary>${ru ? 'Секрет подписи' : 'Signing secret'}</summary><code>${escapeHtml(s.secret)}</code><div class="muted">${ru ? 'Заголовок X-OpenRadar-Signature: sha256=HMAC(секрет, «X-OpenRadar-Timestamp.тело»).' : 'X-OpenRadar-Signature: sha256=HMAC(secret, "X-OpenRadar-Timestamp.body").'}</div></details>`
      : '';
    return `<div class="subscription">
      <div><a href="${escapeHtml(feed)}"><strong>${escapeHtml(s.name)}</strong></a>
        <div class="muted small">${where} · ${state}</div>${secret}</div>
      <div class="subscription-actions">
        <form method="post" action="/subscriptions/${escapeHtml(s.id)}/channel" class="inline-form">
          ${s.channel === 'webhook'
            ? `<input type="hidden" name="channel" value="telegram"><button class="btn ghost small" type="submit">${ru ? 'В Telegram' : 'To Telegram'}</button>`
            : `<input type="url" name="target" placeholder="https://…" required aria-label="${ru ? 'Адрес вебхука' : 'Webhook URL'}"><button class="btn ghost small" type="submit">${ru ? 'На вебхук' : 'To webhook'}</button>`}
        </form>
        <form method="post" action="/subscriptions/${escapeHtml(s.id)}/pause" class="inline-form"><button class="btn ghost small" type="submit">${s.paused ? (ru ? 'Возобновить' : 'Resume') : (ru ? 'Пауза' : 'Pause')}</button></form>
        <form method="post" action="/subscriptions/${escapeHtml(s.id)}/delete" class="inline-form" ${confirmAttrs(ru ? `Удалить подписку «${s.name}»?` : `Delete subscription «${s.name}»?`, ru ? 'Удалить' : 'Delete')}><button class="btn ghost small icon-only" type="submit" title="${ru ? 'Удалить' : 'Delete'}" aria-label="${ru ? 'Удалить подписку' : 'Delete subscription'}">${icon('trash')}</button></form>
      </div>
    </div>`;
  }).join('');
  const unlinkedTelegram = !data.telegramLinked && data.botAvailable
    && data.list.some((s) => s.channel === 'telegram' && !s.paused);
  return `<h2 id="subscriptions">${ru ? 'Подписки' : 'Subscriptions'}</h2>
  ${notice ? `<p class="notice">${escapeHtml(notice)}</p>` : ''}
  ${unlinkedTelegram ? `<p class="notice text-warn">${ru ? 'Telegram не привязан: подписки существуют, но отправляться некуда. Нажмите кнопку выше — бот привяжет чат к аккаунту.' : 'Telegram is not linked: the subscriptions exist but there is nowhere to send them. Use the button above to link a chat.'}</p>` : ''}
  ${telegram}
  ${rows || `<p class="muted">${ru ? 'Подписок нет. Выберите в ленте фильтры или запрос и нажмите «Следить»: новые заказы будут приходить сюда раз в 15 минут.' : 'No subscriptions. Set filters or a search in the feed and press Follow: new leads arrive every 15 minutes.'}</p>`}`;
}

/** People see points: the rating ×10, whole numbers. */
const POINTS_SCALE = 10;
const LEDGER_LABELS: Record<SupportedLang, Record<string, string>> = {
  ru: { first: 'найдено первым', confirm: 'подтверждение', signal_match: 'верный голос', hidden_first: 'скрыто как мусор', hidden_confirm: 'подтвердили мусор' },
  en: { first: 'found first', confirm: 'confirmation', signal_match: 'vote matched', hidden_first: 'hidden as junk', hidden_confirm: 'confirmed junk' },
};

const TIER_NAMES: Record<SupportedLang, Record<ProfilePageData['tier'], string>> = {
  ru: { guest: 'Гость', member: 'Участник', active: 'Активный', core: 'Ядро', admin: 'Администратор' },
  en: { guest: 'Guest', member: 'Member', active: 'Active', core: 'Core', admin: 'Administrator' },
};

/** Who I am in the network: tier, delay, rating and how to move up. */
export function renderProfilePage(data: ProfilePageData): string {
  const lang = data.lang ?? 'ru';
  const t = getTranslations(lang);
  const ru = lang === 'ru';
  const names = TIER_NAMES[lang];
  const delay = (minutes: number | undefined): string =>
    !minutes ? (ru ? 'без задержки' : 'no delay') : minutes >= 60 ? `${Math.round(minutes / 60)} ${ru ? 'ч' : 'h'}` : `${minutes} ${ru ? 'мин' : 'min'}`;
  const rows: Array<['guest' | 'member' | 'active' | 'core', string]> = [
    ['guest', ru ? 'не вошли' : 'not signed in'],
    ['member', ru ? 'вход через GitHub или рейтинг от 1' : 'GitHub sign-in or rating 1+'],
    ['active', ru ? 'рейтинг от 10 за 30 дней' : 'rating 10+ over 30 days'],
    ['core', ru ? 'рейтинг от 50 или модератор' : 'rating 50+ or moderator'],
  ];
  const table = data.hubMode
    ? `<table class="tier-table"><thead><tr><th>${ru ? 'Уровень' : 'Tier'}</th><th>${ru ? 'Как получить' : 'How'}</th><th>${ru ? 'Задержка' : 'Delay'}</th><th>${ru ? 'Контакты' : 'Contacts'}</th></tr></thead><tbody>
      ${rows.map(([tier, how]) => `<tr${tier === data.tier ? ' class="current"' : ''}><td>${escapeHtml(names[tier])}</td><td>${escapeHtml(how)}</td><td>${escapeHtml(delay(data.delays[tier]))}</td><td>${tier === 'guest' ? '—' : '✓'}</td></tr>`).join('')}
    </tbody></table>`
    : '';
  const keyBlock = data.pubkey
    ? `<p>${ru ? 'Ключ участника' : 'Participant key'}: <code>${escapeHtml(data.pubkey.slice(0, 12))}…${escapeHtml(data.pubkey.slice(-6))}</code> · ${ru ? 'очки за 30 дней' : 'points over 30 days'}: <strong>${Math.round((data.rating ?? 0) * POINTS_SCALE)}</strong></p>`
    : `<p class="muted">${ru
        ? 'Ключ участника к аккаунту не привязан: рейтинг копится на ключе, которым подписаны ваши наблюдения.'
        : 'No participant key is linked to this account: rating accrues to the key that signs your observations.'}</p>`;
  const rating = data.rating ?? 0;
  const points = Math.round(rating * POINTS_SCALE);
  const next = data.tier === 'core' || data.tier === 'admin' ? undefined
    : data.tier === 'active' ? { name: names.core, at: 50, delay: data.delays.core }
    : { name: names.active, at: 10, delay: data.delays.active };
  const progress = data.hubMode && next ? `<div class="profile-progress">
    <div class="profile-progress-head"><strong>${points} ${ru ? plural(points, ['очко', 'очка', 'очков']) : 'points'}</strong> ${ru ? 'за 30 дней' : 'over 30 days'}
      <span class="muted">· ${ru ? `ещё ${Math.max(0, next.at * POINTS_SCALE - points)} до уровня «${escapeHtml(next.name)}»` : `${Math.max(0, next.at * POINTS_SCALE - points)} more to ${escapeHtml(next.name)}`}${next.delay !== undefined ? ` (${ru ? 'задержка' : 'delay'} ${escapeHtml(delay(next.delay))})` : ''}</span></div>
    <div class="profile-bar"><span style="width:${Math.min(100, Math.round((rating / next.at) * 100))}%"></span></div>
  </div>` : '';
  const ledgerRows = (data.ledger ?? []).map((entry) => `<tr>
      <td class="profile-points ${entry.points < 0 ? 'neg' : ''}">${entry.points > 0 ? '+' : ''}${Math.round(entry.points * POINTS_SCALE)}</td>
      <td><a href="/leads/${escapeHtml(entry.leadId)}">${escapeHtml(entry.title ?? entry.leadId)}</a><div class="muted small">${escapeHtml(LEDGER_LABELS[lang][entry.kind] ?? entry.kind)}</div></td>
      <td class="muted small">${formatRelative(entry.createdAt, lang)}</td>
    </tr>`).join('');
  const statusLabel = (status: 'credited' | 'waiting' | 'hidden'): string =>
    status === 'credited' ? (ru ? 'очки начислены' : 'credited') : status === 'hidden' ? (ru ? 'скрыт' : 'hidden') : (ru ? 'очки позже' : 'points later');
  const postRows = (data.posts ?? []).map((post) => `<tr>
      <td><a href="/leads/${escapeHtml(post.leadId)}">${escapeHtml(post.title)}</a>${post.first ? '' : `<div class="muted small">${ru ? 'уже был в базе' : 'already in the base'}</div>`}</td>
      <td class="small"><span class="profile-status ${post.status}">${statusLabel(post.status)}</span></td>
      <td class="muted small">${formatRelative(post.receivedAt, lang)}</td>
    </tr>`).join('');
  const activity = data.hubMode ? `
  <h2>${ru ? 'Начисления' : 'Points'}</h2>
  ${ledgerRows ? `<table class="profile-table">${ledgerRows}</table>` : `<p class="muted">${ru ? 'Пока пусто. Очки приходят, когда добавленный вами заказ подтверждают другие участники или он сутки висит без жалоб.' : 'Nothing yet. Points come when others confirm a lead you added, or it stays a day without complaints.'}</p>`}
  <h2>${ru ? 'Ваши публикации' : 'Your posts'}</h2>
  <p class="muted small">${ru ? '«Очки позже»: пост уже в ленте. Очки придут, когда его подтвердит другой участник или кто-то отметит «полезно». Без подтверждения через сутки начисляется половина.' : '«Points later»: the post is in the feed. Points come when another participant confirms it or someone marks it useful. With no confirmation, half is credited after a day.'}</p>
  ${postRows ? `<table class="profile-table">${postRows}</table>` : `<p class="muted">${ru ? 'Добавьте заказ <a href="/submit">по ссылке</a> или через <a href="/extension">расширение</a> — он появится здесь.' : 'Add a lead <a href="/submit">by link</a> or with the <a href="/extension">extension</a> and it shows up here.'}</p>`}` : '';
  const body = `
<div class="page-head"><div><h1>${escapeHtml(t.profileTitle)}</h1>
  <p class="muted small">${escapeHtml(data.auth?.handle ? '@' + data.auth.handle : names[data.tier])}</p></div></div>
<section class="profile">
  ${progress}
  <p class="profile-tier">${ru ? 'Уровень' : 'Tier'}: <strong>${escapeHtml(names[data.tier])}</strong>${data.hubMode && data.tier !== 'admin' ? ` · ${ru ? 'задержка ленты' : 'feed delay'}: <strong>${escapeHtml(delay(data.delays[data.tier]))}</strong>` : ''}</p>
  ${data.subscriptions ? renderSubscriptions(data.subscriptions, lang) : ''}
  ${data.telegram ? renderUserTelegram(data.telegram, lang) : ''}
  ${data.agent ? renderAgentToken(data.agent, lang) : ''}
  ${data.sourcesActivity ? renderSourcesActivity(data.sourcesActivity, lang) : ''}
  ${data.publicProfile ? `<h2 id="public-profile">${ru ? 'Публичный профиль' : 'Public profile'}</h2>
  <p class="small">${data.publicProfile.on
    ? `${ru ? 'Вы видны в рейтинге участников, ваша страница' : 'You are in the participant rating, your page is'} <a href="/u/${escapeHtml(encodeURIComponent(data.publicProfile.handle))}">/u/${escapeHtml(data.publicProfile.handle)}</a>.`
    : (ru ? 'Вы скрыты: в рейтинге стоит только короткий ключ, страницы нет.' : 'You are hidden: the rating shows a short key and there is no page.')}</p>
  <form method="post" action="/me/public" class="inline-form"><input type="hidden" name="public" value="${data.publicProfile.on ? '0' : '1'}"><button class="btn ghost small" type="submit">${data.publicProfile.on ? (ru ? 'Скрыть меня' : 'Hide me') : (ru ? 'Показывать меня' : 'Show me')}</button></form>` : ''}
  ${data.subscriptions || data.telegram || data.agent ? confirmDialog(lang) : ''}
  ${activity}
  ${table}
  <h2>${ru ? 'Как получить очки' : 'How to earn points'}</h2>
  <ol class="profile-steps">
    <li>${ru ? 'Добавляйте заказы и вакансии <a href="/submit">по ссылке</a> или через <a href="/extension">расширение</a>: +10 очков за подтверждённый заказ, который вы принесли первым.' : 'Add leads <a href="/submit">by link</a> or with the <a href="/extension">extension</a>: +10 points for a confirmed lead you brought first.'}</li>
    <li>${ru ? 'Из закрытых каналов очков в полтора раза больше: подключите свой узел с Telegram и включите «делиться».' : 'Private channels earn half as much again: run your node with Telegram and turn on sharing.'}</li>
    <li>${ru ? 'Голосуйте «полезно», «мусор», «закрыто» — так мусор и мошенники быстрее уходят из ленты. Если заказ принёс участник сети, голос, совпавший с итогом, даёт +1. Свои заказы, скрытые как мусор, отнимают очки.' : 'Vote useful, junk, closed: junk and scams leave the feed sooner. On a lead a network participant brought, a vote that matches the outcome gives +1. Your own leads hidden as junk cost points.'}</li>
    <li>${ru ? 'Очки считаются за 30 дней: уровень держится, пока вы приносите заказы.' : 'Points count over 30 days: the tier holds while you keep bringing leads.'}</li>
  </ol>
  ${keyBlock}
  <p><a href="${REPO_URL}/blob/main/docs/GETTING_STARTED.md#5-делиться-с-хабом-и-получать-рейтинг" target="_blank" rel="noopener noreferrer">${ru ? 'Подробно — в руководстве' : 'Step by step in the guide'}</a></p>
</section>`;
  return layout({ title: t.profileTitle, version: data.version, body, auth: data.auth, lang });
}

/** Consent before the browser extension gets a token that submits leads as this user. */
export function renderExtensionConnectPage(data: {
  version: string;
  lang?: SupportedLang;
  auth?: AuthDisplay;
  handle: string;
  redirectUri: string;
  state: string;
}): string {
  const lang = data.lang ?? 'ru';
  const ru = lang === 'ru';
  const body = `
<div class="connect-card">
  <h1>${ru ? 'Подключить расширение' : 'Connect the extension'}</h1>
  <p>${ru
    ? `Расширение openradar сможет добавлять заказы от имени <strong>@${escapeHtml(data.handle)}</strong>. Других прав у него не будет: ни голосования, ни настроек, ни доступа к аккаунту GitHub.`
    : `The openradar extension will add leads as <strong>@${escapeHtml(data.handle)}</strong>. Nothing else: no voting, no settings, no access to your GitHub account.`}</p>
  <p class="muted small">${ru ? 'Отключить можно в самом расширении кнопкой «Выйти».' : 'Disconnect it in the extension with «Выйти».'}</p>
  <form method="post" action="/extension/connect">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(data.redirectUri)}">
    <input type="hidden" name="state" value="${escapeHtml(data.state)}">
    <button class="btn" type="submit">${ru ? 'Разрешить' : 'Allow'}</button>
  </form>
</div>`;
  return layout({ title: ru ? 'Подключить расширение' : 'Connect the extension', version: data.version, body, auth: data.auth, lang });
}

export function renderNotFound(version: string, lang: SupportedLang = 'ru', auth?: AuthDisplay): string {
  const t = getTranslations(lang);
  return layout({
    title: t.notFoundTitle,
    version,
    auth,
    body: `<div class="page-head"><div><h1>${escapeHtml(t.notFoundTitle)}</h1><p class="muted small">${escapeHtml(t.notFoundDesc)}</p></div></div><div><a class="btn" href="/">${escapeHtml(t.backToLeads)}</a></div>`,
    lang,
  });
}

export function renderExtensionPage(data: ExtensionPageData): string {
  const { version, webhookSources, auth, lang = 'ru', isAuthed } = data;
  const isEn = lang === 'en';

  const texts = isEn
    ? {
        title: 'Browser extension',
        subtitle: 'Send a vacancy or an order from any site to openradar in one click, and see what similar work pays.',
        downloadZip: 'Download extension.zip',
        current: 'Current version',
        updateNote: 'When a newer version is out, the extension says so at the top of its window.',
        installTitle: 'Install in four steps',
        steps: [
          ['Download and unpack', 'Press <b>Download extension.zip</b> and unpack the archive into a folder you will keep.'],
          ['Turn on developer mode', 'Open <code>chrome://extensions</code> (Yandex Browser: <code>browser://extensions</code>) and switch on <b>Developer mode</b> in the corner.'],
          ['Load the folder', 'Press <b>Load unpacked</b> and pick the unpacked folder. Pin the openradar icon to the toolbar.'],
          ['Sign in with GitHub', 'Click the icon, press <b>Sign in with GitHub</b> and allow the extension. Nothing to type: leads go to the shared base under your GitHub name.'],
        ],
        storeSoon: 'Coming to the Chrome Web Store: one-click install and automatic updates.',
        usageTitle: 'What it does',
        features: [
          ['Send the page', 'On a vacancy or an order press <b>Alt+Shift+R</b> or the toolbar icon. Title, link and text are read from the page; with <code>schema.org/JobPosting</code> markup also salary, company, city and skills.'],
          ['Send a selection', 'Select text in a chat or on a board, right-click and choose <b>Send order to openradar</b> or <b>Send vacancy to openradar</b>. A notification links to the new lead.'],
          ['Market pay', '<b>Estimate market pay</b> shows the median and the middle half of pay for similar leads over 90 days, and whether the pay on the page is below, within or above it.'],
          ['Updates', 'A newer version shows a bar at the top of the extension window: <b>Update</b> for a store install, <b>Download</b> for an unpacked one.'],
        ],
        privacyTitle: 'Privacy',
        privacyDesc: 'Nothing is read or sent while you browse: only the open tab and only on your click or shortcut. The market estimate sends only the title, the type and the skills. No analytics. <a href="https://github.com/MikhailSagalaev/openradar/blob/main/extension/PRIVACY.md" target="_blank" rel="noopener">Privacy policy</a>.',
        nodeTitle: 'Your own node (optional)',
        nodeDesc: 'Leads go to the shared hub by default. To send them to your own openradar server, open <b>Your own node</b> in the extension and enter the address and a webhook source.',
        pingChecking: 'Checking the server...',
        serverUrl: 'Server address',
        copyUrl: 'Copy address',
        webhookSourcesTitle: 'Webhook sources',
        copyId: 'Copy ID',
        noSourcesTitle: 'No webhook source yet',
        noSourcesDesc: 'Create one to receive leads from the extension on this server.',
        createSource: 'Create a webhook source',
        authRequiredDesc: 'Sign in as the operator to see webhook sources and their IDs.',
        signInLink: 'Sign in →',
        whereTokenTitle: 'Source token',
        whereTokenDesc: 'Shown once when the source is created. Lost it? Create a new webhook source.',
        copied: 'Copied',
      }
    : {
        title: 'Расширение для браузера',
        subtitle: 'Отправляет вакансию или заказ с любого сайта в openradar в один клик и показывает, сколько платят за такую работу.',
        downloadZip: 'Скачать extension.zip',
        current: 'Актуальная версия',
        updateNote: 'Когда выйдет новая версия, расширение само скажет об этом вверху своего окна.',
        installTitle: 'Установка в четыре шага',
        steps: [
          ['Скачайте и распакуйте', 'Нажмите <b>«Скачать extension.zip»</b> и распакуйте архив в папку, которую не будете удалять.'],
          ['Включите режим разработчика', 'Откройте <code>chrome://extensions</code> (в Яндекс Браузере — <code>browser://extensions</code>) и включите <b>«Режим разработчика»</b> в углу страницы.'],
          ['Загрузите папку', 'Нажмите <b>«Загрузить распакованное расширение»</b> и выберите распакованную папку. Закрепите значок openradar на панели.'],
          ['Войдите через GitHub', 'Нажмите на значок, затем <b>«Войти через GitHub»</b> и разрешите расширение. Ничего вводить не нужно: заказы добавляются в общую базу от вашего имени на GitHub.'],
        ],
        storeSoon: 'Скоро в Chrome Web Store: установка в один клик и обновления без переустановки.',
        usageTitle: 'Что умеет',
        features: [
          ['Отправить страницу', 'На странице вакансии или заказа нажмите <b>Alt+Shift+R</b> или значок на панели. Заголовок, ссылка и текст берутся со страницы, а при разметке <code>schema.org/JobPosting</code> — ещё зарплата, компания, город и навыки.'],
          ['Отправить фрагмент', 'Выделите текст в чате или на бирже, нажмите правой кнопкой и выберите <b>«Отправить заказ в openradar»</b> или <b>«Отправить вакансию в openradar»</b>. Уведомление откроет новую карточку.'],
          ['Оплата на рынке', '<b>«Оценить оплату на рынке»</b> показывает медиану и середину разброса оплаты по похожим заказам за 90 дней и где оплата на странице: ниже рынка, в рынке или выше.'],
          ['Обновления', 'Если вышла новая версия, вверху окна расширения появится плашка: <b>«Обновить»</b> для версии из магазина, <b>«Скачать»</b> для распакованной.'],
        ],
        privacyTitle: 'Приватность',
        privacyDesc: 'Пока вы просто листаете сайты, расширение ничего не читает и не отправляет: только открытую вкладку и только по вашему клику или сочетанию клавиш. Для оценки оплаты уходят лишь заголовок, тип и навыки. Без аналитики. <a href="https://github.com/MikhailSagalaev/openradar/blob/main/extension/PRIVACY.md" target="_blank" rel="noopener">Политика конфиденциальности</a>.',
        nodeTitle: 'Свой узел (необязательно)',
        nodeDesc: 'По умолчанию заказы уходят в общий хаб. Чтобы отправлять их на свой сервер openradar, откройте в расширении <b>«Свой узел»</b> и укажите адрес и webhook-источник.',
        pingChecking: 'Проверяем сервер...',
        serverUrl: 'Адрес сервера',
        copyUrl: 'Скопировать адрес',
        webhookSourcesTitle: 'Webhook-источники',
        copyId: 'Скопировать ID',
        noSourcesTitle: 'Webhook-источника пока нет',
        noSourcesDesc: 'Создайте его, чтобы принимать заказы из расширения на этом сервере.',
        createSource: 'Создать webhook-источник',
        authRequiredDesc: 'Список webhook-источников и их ID видит оператор сервера после входа.',
        signInLink: 'Войти →',
        whereTokenTitle: 'Токен источника',
        whereTokenDesc: 'Показывается один раз при создании источника. Потеряли — создайте новый webhook-источник.',
        copied: 'Скопировано',
      };

  const script = `<script>
document.addEventListener('DOMContentLoaded', () => {
  const urlEl = document.getElementById('detected-url');
  if (urlEl) urlEl.textContent = window.location.origin;

  fetch('/api/ping')
    .then((r) => r.json())
    .then((d) => {
      const pingEl = document.getElementById('ping-status');
      if (pingEl && d.ok) {
        pingEl.textContent = '${isEn ? 'Server online (v' : 'Сервер онлайн (v'}' + (d.version || '') + ')';
        pingEl.classList.add('ok');
      }
    })
    .catch(() => {});

  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = document.getElementById(btn.getAttribute('data-copy'));
      if (!target) return;
      await navigator.clipboard.writeText(target.textContent || '');
      const prev = btn.textContent;
      btn.textContent = '${texts.copied}';
      setTimeout(() => { btn.textContent = prev; }, 1600);
    });
  });
});
</script>`;

  const steps = texts.steps
    .map(
      ([title, desc], i) => `
      <li class="install-step">
        <span class="install-step-num" aria-hidden="true">${i + 1}</span>
        <div class="install-step-body">
          <div class="install-step-title">${escapeHtml(title ?? "")}</div>
          <div class="muted small">${desc ?? ""}</div>
        </div>
      </li>`,
    )
    .join('');

  const features = texts.features
    .map(
      ([title, desc]) => `
      <div class="ext-feature">
        <div class="ext-feature-title">${escapeHtml(title ?? "")}</div>
        <div class="muted small">${desc ?? ""}</div>
      </div>`,
    )
    .join('');

  const sourcesList = isAuthed
    ? webhookSources.length
      ? webhookSources
          .map(
            (s) => `
        <div class="ext-source">
          <div class="ext-source-title">${escapeHtml(s.title)}</div>
          <code class="ext-source-id" id="src-id-${escapeHtml(s.id)}">${escapeHtml(s.id)}</code>
          <button class="btn ghost ext-copy" data-copy="src-id-${escapeHtml(s.id)}" type="button">${escapeHtml(texts.copyId)}</button>
        </div>`,
          )
          .join('')
      : `<div class="ext-source">
          <div class="ext-source-title">${escapeHtml(texts.noSourcesTitle)}</div>
          <div class="muted small">${escapeHtml(texts.noSourcesDesc)}</div>
          <a class="btn ghost ext-copy" href="/sources/new">${escapeHtml(texts.createSource)}</a>
        </div>`
    : `<div class="ext-source">
        <div class="muted small">${escapeHtml(texts.authRequiredDesc)}</div>
        <a class="btn ghost ext-copy" href="/login">${escapeHtml(texts.signInLink)}</a>
      </div>`;

  const body = `
<div class="page-head ext-head">
  <div>
    <h1>${escapeHtml(texts.title)}</h1>
    <p class="muted">${escapeHtml(texts.subtitle)}</p>
    ${data.extensionVersion ? `<p class="small ext-version">${escapeHtml(texts.current)}: <strong>${escapeHtml(data.extensionVersion)}</strong>. ${escapeHtml(texts.updateNote)}</p>` : ''}
  </div>
  <a class="btn primary ext-download" href="/extension/download">
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
    ${escapeHtml(texts.downloadZip)}
  </a>
</div>

<div class="detail-grid">
  <section>
    <h2>${escapeHtml(texts.installTitle)}</h2>
    <ol class="install-steps">${steps}</ol>
    <p class="notice">${escapeHtml(texts.storeSoon)}</p>

    <h2>${escapeHtml(texts.usageTitle)}</h2>
    <div class="ext-features">${features}</div>

    <h2>${escapeHtml(texts.privacyTitle)}</h2>
    <p class="muted small ext-privacy">${texts.privacyDesc}</p>
  </section>

  <aside>
    <h2>${escapeHtml(texts.nodeTitle)}</h2>
    <p class="muted small">${texts.nodeDesc}</p>
    <div id="ping-status" class="ext-ping">${escapeHtml(texts.pingChecking)}</div>
    <div class="ext-source">
      <div class="ext-source-title">${escapeHtml(texts.serverUrl)}</div>
      <code class="ext-source-id" id="detected-url">http://127.0.0.1:8787</code>
      <button class="btn ghost ext-copy" data-copy="detected-url" type="button">${escapeHtml(texts.copyUrl)}</button>
    </div>
    <h3 class="ext-subhead">${escapeHtml(texts.webhookSourcesTitle)}</h3>
    ${sourcesList}
    <div class="ext-source">
      <div class="ext-source-title">${escapeHtml(texts.whereTokenTitle)}</div>
      <div class="muted small">${escapeHtml(texts.whereTokenDesc)}</div>
    </div>
  </aside>
</div>`;

  return layout({
    title: texts.title,
    version,
    active: 'extension',
    body,
    script,
    auth,
    lang,
    head: `<meta name="description" content="${escapeHtml(texts.subtitle)}">
${publicBaseUrl ? `<link rel="canonical" href="${escapeHtml(publicBaseUrl)}/extension">` : ''}`,
  });
}

export interface SubmitPageData {
  version: string;
  auth?: AuthDisplay;
  userHandle?: string;
  githubEnabled?: boolean;
  lang?: SupportedLang;
}

export function renderSubmitPage(data: SubmitPageData): string {
  const { version, userHandle, githubEnabled, lang = 'ru' } = data;
  const t = getTranslations(lang);

  if (!userHandle) {
    const githubButton = githubEnabled
      ? `<a class="btn" href="/auth/github">${escapeHtml(t.signInGithub)}</a>`
      : `<p class="muted small">${escapeHtml(t.noOAuthConfig)}</p>`;
    const guestBody = `
<a class="back" href="/">${escapeHtml(t.backToLeads)}</a>
<div class="empty" style="margin-top:24px">
  <h2>${escapeHtml(t.submitGuestTitle)}</h2>
  <p>${escapeHtml(t.submitGuestDesc)}</p>
  <div class="center-actions">${githubButton}</div>
</div>`;
    return layout({
      title: t.submitTitle,
      version,
      active: 'leads',
      body: guestBody,
      auth: data.auth,
      lang,
    });
  }

  const body = `
<a class="back" href="/">${escapeHtml(t.backToLeads)}</a>
<div class="page-head">
  <div>
    <h1>${escapeHtml(t.submitTitle)}</h1>
    <p class="muted small">${escapeHtml(t.submitSubtitle)}</p>
  </div>
</div>

<form id="submit-form" method="post" action="/submit" class="form form-max">
  <div class="search-bar">
    <div class="search-input-wrap">
      <svg class="search-icon-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
      <input id="url-input" name="url" type="url" placeholder="${escapeHtml(t.urlPlaceholder)}" aria-label="${escapeHtml(t.urlPlaceholder)}" required autofocus autocomplete="off">
    </div>
    <div class="search-actions-inside">
      <button id="fetch-btn" type="button" class="btn search-btn-inside">${escapeHtml(t.fetchData)}</button>
    </div>
  </div>
  <div id="fetch-status" class="hint" style="margin:6px 0 0 16px;min-height:18px"></div>

  <div id="preview-skeleton" style="display:none;padding:24px 0 32px;border-top:1px solid var(--line);border-bottom:1px solid var(--line)">
    <div class="skeleton" style="height:18px;width:30%;margin-bottom:18px"></div>
    <div class="skeleton" style="height:36px;width:100%;margin-bottom:14px"></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px">
      <div class="skeleton" style="height:34px;width:100%"></div>
      <div class="skeleton" style="height:34px;width:100%"></div>
    </div>
    <div class="skeleton" style="height:100px;width:100%"></div>
  </div>

  <div id="preview-card" class="preview-card">
    <div style="display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);padding-bottom:12px">
      <span style="font-size:11px;text-transform:uppercase;letter-spacing:0.08em;font-weight:600;color:var(--muted)">${escapeHtml(t.previewHeader)}</span>
      <div class="type-selector">
        <label class="radio-label">
          <input type="radio" name="leadType" value="gig" id="type-gig" checked>
          <span>${escapeHtml(t.gigType)}</span>
        </label>
        <label class="radio-label">
          <input type="radio" name="leadType" value="job" id="type-job">
          <span>${escapeHtml(t.jobType)}</span>
        </label>
      </div>
    </div>

    <div class="field">
      <label for="title-input">${escapeHtml(t.titleLabel)}</label>
      <input id="title-input" name="title" required placeholder="${lang === 'en' ? 'e.g. Senior Frontend Developer' : 'Например, Разработчик веб-интерфейсов'}">
    </div>

    <div class="grid">
      <div class="field">
        <label for="author-input">${escapeHtml(t.authorLabel)}</label>
        <input id="author-input" name="author" placeholder="${lang === 'en' ? 'Company or client name' : 'Компания или заказчик'}">
      </div>
      <div class="field">
        <label for="category-input">${escapeHtml(t.categoryLabel)}</label>
        <input id="category-input" name="category" placeholder="${lang === 'en' ? 'e.g. Development & IT, Design, Marketing...' : 'Например: Разработка и IT, Дизайн, Маркетинг...'}">
      </div>
    </div>

    <div class="grid">
      <div class="field">
        <label for="city-input">${escapeHtml(t.locationLabel)}</label>
        <input id="city-input" name="city" placeholder="${lang === 'en' ? 'Remote, London, Berlin...' : 'Москва, Ставрополь или Удалённо'}">
      </div>
      <div class="field" style="display:flex;align-items:center;padding-top:20px">
        <label class="radio-label" style="font-size:13px;cursor:pointer">
          <input type="checkbox" id="is-remote-input" name="isRemote" value="true" checked style="accent-color:var(--ink);width:16px;height:16px">
          <span>${escapeHtml(t.isRemoteLabel)}</span>
        </label>
      </div>
    </div>

    <div class="grid">
      <div class="field">
        <label for="budget-input">${escapeHtml(t.budgetLabel)}</label>
        <input id="budget-input" name="budget" type="number" placeholder="${lang === 'en' ? 'e.g. 150000' : 'Например, 150000'}">
      </div>
      <div class="field">
        <label for="currency-input">${escapeHtml(t.currencyLabel)}</label>
        <input id="currency-input" name="currency" value="RUB" placeholder="RUB, USD, EUR">
      </div>
    </div>

    <div class="field">
      <label for="skills-input">${escapeHtml(t.skillsLabel)}</label>
      <input id="skills-input" name="skills" placeholder="TypeScript, React, Node.js, PostgreSQL...">
    </div>

    <div class="field">
      <label for="text-input">${escapeHtml(t.descLabel)}</label>
      <textarea id="text-input" name="text" rows="8" required placeholder="${lang === 'en' ? 'Vacancy or order description...' : 'Описание вакансии или проекта...'}" style="width:100%;resize:vertical"></textarea>
    </div>

    <div style="display:flex;align-items:center;justify-content:space-between;padding-top:16px;margin-top:12px">
      <div id="submit-status" style="font-size:12px;color:var(--muted)"></div>
      <button id="submit-btn" type="button" class="btn" style="padding:10px 24px;font-size:13.5px">${escapeHtml(t.publish)}</button>
    </div>
  </div>
</form>`;

  const script = `<script>
(function() {
  const urlInput = document.getElementById('url-input');
  const fetchBtn = document.getElementById('fetch-btn');
  const fetchStatus = document.getElementById('fetch-status');
  const previewCard = document.getElementById('preview-card');
  const previewSkeleton = document.getElementById('preview-skeleton');
  const titleInput = document.getElementById('title-input');
  const authorInput = document.getElementById('author-input');
  const categoryInput = document.getElementById('category-input');
  const cityInput = document.getElementById('city-input');
  const isRemoteInput = document.getElementById('is-remote-input');
  const budgetInput = document.getElementById('budget-input');
  const currencyInput = document.getElementById('currency-input');
  const skillsInput = document.getElementById('skills-input');
  const textInput = document.getElementById('text-input');
  const typeJob = document.getElementById('type-job');
  const typeGig = document.getElementById('type-gig');
  const submitBtn = document.getElementById('submit-btn');
  const submitStatus = document.getElementById('submit-status');

  let lastUrl = '';
  let fetching = false;

  async function fetchPreview(manualUrl) {
    const raw = (manualUrl || urlInput.value || '').trim();
    if (!raw || fetching) return;
    if (!/^https?:\\/\\//i.test(raw)) {
      fetchStatus.textContent = '${lang === 'en' ? 'Please enter a URL starting with http:// or https://' : 'Укажите ссылку, начиная с http:// или https://'}';
      fetchStatus.style.color = 'var(--rose)';
      return;
    }
    if (raw === lastUrl) return;

    fetching = true;
    lastUrl = raw;
    fetchBtn.disabled = true;
    fetchStatus.textContent = '${escapeHtml(t.fetching)}';
    fetchStatus.style.color = 'var(--muted)';
    if (previewSkeleton) previewSkeleton.style.display = 'block';
    if (previewCard) previewCard.style.opacity = '0.5';

    try {
      const res = await fetch('/api/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: raw }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'fetch_failed' }));
        throw new Error(err.error || ('HTTP ' + res.status));
      }
      const data = await res.json();
      const p = data.preview || data;
      if (p.type === 'job') {
        typeJob.checked = true;
      } else if (p.type === 'gig') {
        typeGig.checked = true;
      }
      if (p.title) titleInput.value = p.title;
      if (p.author || p.company) authorInput.value = p.author || p.company;
      if (p.category) categoryInput.value = p.category;
      if (p.city) cityInput.value = p.city;
      if (typeof p.isRemote === 'boolean') isRemoteInput.checked = p.isRemote;
      if (p.budget !== undefined && p.budget !== null) budgetInput.value = p.budget;
      if (p.currency) currencyInput.value = p.currency;
      if (Array.isArray(p.skills) && p.skills.length) skillsInput.value = p.skills.join(', ');
      if (p.text) textInput.value = p.text;

      fetchStatus.textContent = '${lang === 'en' ? 'Data fetched successfully.' : 'Данные успешно загружены.'}';
      fetchStatus.style.color = 'var(--emerald)';
    } catch (err) {
      fetchStatus.textContent = '${lang === 'en' ? 'Failed to fetch data: ' : 'Не удалось извлечь данные: '}' + err.message;
      fetchStatus.style.color = 'var(--rose)';
    } finally {
      fetching = false;
      fetchBtn.disabled = false;
      if (previewSkeleton) previewSkeleton.style.display = 'none';
      if (previewCard) previewCard.style.opacity = '1';
    }
  }

  fetchBtn.addEventListener('click', () => fetchPreview());

  urlInput.addEventListener('paste', () => {
    setTimeout(() => fetchPreview(), 50);
  });

  urlInput.addEventListener('blur', () => {
    if (urlInput.value.trim() && urlInput.value.trim() !== lastUrl) {
      fetchPreview();
    }
  });

  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      fetchPreview();
    }
  });

  async function submitLead() {
    const url = urlInput.value.trim();
    const title = titleInput.value.trim();
    const text = textInput.value.trim();

    if (!url) {
      submitStatus.textContent = '${lang === 'en' ? 'Enter a URL.' : 'Введите URL.'}';
      submitStatus.style.color = 'var(--rose)';
      urlInput.focus();
      return;
    }
    if (!title) {
      submitStatus.textContent = '${lang === 'en' ? 'Enter a title.' : 'Укажите заголовок.'}';
      submitStatus.style.color = 'var(--rose)';
      titleInput.focus();
      return;
    }
    if (!text) {
      submitStatus.textContent = '${lang === 'en' ? 'Enter a description.' : 'Укажите описание.'}';
      submitStatus.style.color = 'var(--rose)';
      textInput.focus();
      return;
    }

    submitBtn.disabled = true;
    submitStatus.textContent = '${escapeHtml(t.publishing)}';
    submitStatus.style.color = 'var(--muted)';

    const payload = {
      url,
      title,
      text,
      type: typeJob.checked ? 'job' : 'gig',
      author: authorInput.value.trim() || undefined,
      category: categoryInput.value.trim() || undefined,
      city: cityInput.value.trim() || undefined,
      budget: budgetInput.value ? Number(budgetInput.value) : undefined,
      currency: currencyInput.value.trim() || 'RUB',
      skills: skillsInput.value.trim() ? skillsInput.value.split(/[,;\\n]+/).map((s) => s.trim()).filter(Boolean) : undefined,
      isRemote: isRemoteInput.checked,
    };

    try {
      const res = await fetch('/api/submit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'submit_failed' }));
        throw new Error(err.error || ('HTTP ' + res.status));
      }
      const data = await res.json();
      const leadId = data.leadId || data.lead?.id || data.id;
      if (leadId) {
        window.location.href = '/leads/' + encodeURIComponent(leadId);
      } else {
        window.location.href = '/';
      }
    } catch (err) {
      submitStatus.textContent = '${lang === 'en' ? 'Publish failed: ' : 'Ошибка публикации: '}' + err.message;
      submitStatus.style.color = 'var(--rose)';
      submitBtn.disabled = false;
    }
  }

  submitBtn.addEventListener('click', submitLead);
  document.getElementById('submit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitLead();
  });
})();
</script>`;

  return layout({
    title: t.submitTitle,
    version,
    active: 'leads',
    body,
    script,
    auth: data.auth,
    lang,
  });
}

/** One contact as a link where the scheme is safe, otherwise as text. */
function renderContact(contact: Contact): string {
  const value = escapeHtml(contact.value);
  switch (contact.type) {
    case 'telegram':
      return /^@[a-z0-9_]{3,64}$/.test(contact.value)
        ? `<a href="https://t.me/${escapeHtml(contact.value.slice(1))}" rel="nofollow noopener" target="_blank">${value}</a>`
        : value;
    case 'email':
      return `<a href="mailto:${encodeURIComponent(contact.value).replace(/%40/g, '@')}">${value}</a>`;
    case 'phone':
      return /^\+\d{7,15}$/.test(contact.value) ? `<a href="tel:${escapeHtml(contact.value)}">${value}</a>` : value;
    case 'url':
      return /^https?:\/\//i.test(contact.value)
        ? `<a href="${value}" rel="nofollow noopener ugc" target="_blank">${value}</a>`
        : value;
    default:
      return `${escapeHtml(contact.type)}: ${value}`;
  }
}
