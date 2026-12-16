export type SourceKind = 'rss' | 'telegram' | 'kwork' | 'webhook' | 'imap' | 'trudvsem' | 'hh' | 'remoteok' | (string & {});
export type AccessKind = 'official' | 'public' | 'user-provided' | 'auth-required';
export type LeadType = 'job' | 'gig';
export type LeadVoteSignal = 'useful' | 'junk' | 'scam' | 'closed';
export type LeadStatus =
  | 'new'
  | 'delivered'
  | 'duplicate'
  | 'rejected'
  | 'failed'
  | 'interesting'
  | 'applied'
  | 'in_work';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
/** Pay period as stored on a post. `yearly` marks pay stated for the whole year, never totalled as a month. */
export type PaymentPeriodValue = 'monthly' | 'hourly' | 'fixed' | 'yearly';
/** The language of a post itself. `other` is a real tag: a post that is neither Russian nor English. */
export type PostLangValue = 'ru' | 'en' | 'other';

export interface Logger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
  child(scope: string): Logger;
}

/** One OpenAI-compatible extraction endpoint in the RADAR_EXTRACT_PROVIDERS pool. */
export interface ExtractProvider {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Second model tried on the same endpoint when the primary returns nothing usable. */
  fallbackModel?: string;
  /** Minimum pause between requests: rate-limited free tiers need a slower pace. */
  pauseMs?: number;
  concurrency?: number;
  /** Optional outbound proxy for this provider endpoint only (e.g. http://proxy:8080). */
  proxyUrl?: string;
  /** Marks the GigaChat endpoint the pool keeps as its last resort (set by the code, not the env). */
  gigachat?: true;
}

export interface Env {
  NODE_ENV: 'development' | 'production' | 'test';
  DATABASE_URL?: string;
  RADAR_ADMIN_TOKEN?: string;
  RADAR_HOST_PORT?: number;
  RADAR_USER_AGENT: string;
  RADAR_HTTP_TIMEOUT_MS: number;
  RADAR_POLL_INTERVAL_SEC: number;
  RADAR_POLL_CONCURRENCY: number;
  /** Feed scope: 'it_digital' filters out non-IT/offline/blue-collar trades; 'all' accepts any trade. */
  RADAR_DOMAIN_FOCUS?: 'all' | 'it_digital';
  RADAR_LLM_ENABLED: boolean;
  RADAR_LLM_TIMEOUT_MS?: number;
  RADAR_EXTRACT_ENABLED: boolean;
  RADAR_EXTRACT_MODEL?: string;
  /** Second OpenAI-compatible model tried when the primary returns nothing usable. */
  RADAR_EXTRACT_FALLBACK_MODEL?: string;
  /** Optional proxy dedicated to extraction calls only (leaves general scrapers and Tor untouched). */
  RADAR_EXTRACT_PROXY_URL?: string;
  RADAR_EXTRACT_PER_HOUR: number;
  RADAR_EXTRACT_APPLY: boolean;
  /** Ordered pool of OpenAI-compatible extraction endpoints; a parked one is skipped for the cooldown. */
  RADAR_EXTRACT_PROVIDERS?: ExtractProvider[];
  /** Minutes a parked extract provider waits before it is tried again. 0 tries every round. */
  RADAR_EXTRACT_PROVIDER_COOLDOWN_MIN: number;
  /** Leads per extraction request: ≥2 groups posts into one batched call (0/1 = one lead per call). */
  RADAR_EXTRACT_BATCH: number;
  RADAR_DECIDE_ENABLED?: boolean;
  RADAR_DECIDE_URL?: string;
  RADAR_DECIDE_MODEL?: string;
  RADAR_DECIDE_PER_HOUR?: number;
  RADAR_DECIDE_KEY?: string;
  RADAR_DECIDE_APPLY?: boolean;
  RADAR_ENRICH_PER_HOUR?: number;
  /** UK sponsor-register matching for vacancies (plan 021D); off stops the download. */
  RADAR_VISA_SPONSORS?: boolean;
  /** ATS board-diff: soft-close jobs removed from their board, reopen returned ones (plan 021B). */
  RADAR_ATS_GHOST_CHECK?: boolean;
  SUBQ_API_KEY?: string;
  /** Comma-separated pool of SubQ keys; a key that answers 401/402/403 is parked and the next one takes over. */
  SUBQ_API_KEYS?: string;
  /** Minutes a parked decision key waits before it is tried again (credits may be topped up). 0 tries every round. */
  RADAR_DECIDE_KEY_COOLDOWN_MIN: number;
  /** Site visitors may link their own Telegram account by QR (sessions stored encrypted). */
  RADAR_USER_TELEGRAM: boolean;
  RADAR_EXTRACT_PROVIDER: 'openai' | 'gigachat';
  GIGACHAT_AUTH_KEY?: string;
  GIGACHAT_SCOPE: string;
  GIGACHAT_BASE_URL: string;
  GIGACHAT_OAUTH_URL: string;
  /** Agnes AI: a free OpenAI-compatible endpoint that joins the extraction pool as a reserve. */
  AGNES_API_KEY?: string;
  AGNES_BASE_URL: string;
  AGNES_MODEL: string;
  /** Opt-in Keenable search/fetch/monitors integration (plan 023). */
  KEENABLE_API_KEY?: string;
  KEENABLE_BASE_URL?: string;
  KEENABLE_DAILY_CREDITS?: number;
  KEENABLE_WEBHOOK_SECRET?: string;
  OPENAI_API_KEY?: string;
  OPENAI_BASE_URL: string;
  OPENAI_MODEL: string;
  OPENAI_EXTRA_BODY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  RADAR_ADMIN_CHAT_ID?: string;
  WEBHOOK_URL?: string;
  WEBHOOK_SECRET?: string;
  RADAR_CONSOLE_SINK: boolean;
  RADAR_PUBLIC_READ: boolean;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  RADAR_PUBLIC_URL?: string;
  /** Honor X-Forwarded-For / X-Real-IP for rate-limit keys only behind a proxy that appends the client IP. */
  RADAR_TRUSTED_PROXY?: boolean;
  /** GitHub accounts with admin rights: comma-separated numeric ids or logins. */
  RADAR_ADMIN_GITHUB?: string;
  /** Optional web analytics and search console verification (see src/server/analytics.ts). */
  RADAR_YANDEX_METRIKA_ID?: string;
  RADAR_GA_ID?: string;
  RADAR_GOOGLE_SITE_VERIFICATION?: string;
  RADAR_YANDEX_VERIFICATION?: string;
  /** IndexNow key: served at /{key}.txt and signs URL submissions to Bing, Yandex, Seznam, Naver. */
  RADAR_INDEXNOW_KEY?: string;
  /** `node` (self-hosted, no delays) or `hub` (shared network hub with tiered delays). */
  RADAR_MODE: 'node' | 'hub';
  /** Tier delays in minutes, e.g. `guest=720,member=180,active=30,core=0`. */
  RADAR_TIER_DELAYS?: string;
  /** Comma-separated hex pubkeys of hub moderators. */
  RADAR_MODERATORS?: string;
  /** Secret the hub derives web participant keys from; the admin token when unset. */
  RADAR_WEB_KEY_SECRET?: string;
  /** Node: hub to send shared sources to, e.g. https://openradar.fun. */
  RADAR_HUB_URL?: string;
  /** Node: participant key (hex or nsec) that signs observations sent to the hub. */
  RADAR_NODE_KEY?: string;
  RADAR_PROXY_URL?: string;
  RADAR_DIGEST_CHAT_ID?: string;
  RADAR_DIGEST_INTERVAL_HOURS: number;
  /** Cards per digest; each card carries its own Telegram apply button. */
  RADAR_DIGEST_MAX_LEADS: number;
  /** Raw score floor for a lead to be broadcast to the group. */
  RADAR_DIGEST_MIN_SCORE: number;
  RADAR_RETENTION_DAYS: number;
  /** Leads older than this hide from the feed/API (warm: archived_at, full row kept). */
  RADAR_LEADS_HOT_DAYS: number;
  /** What happens past RADAR_RETENTION_DAYS: compact (default), delete (legacy) or off. */
  RADAR_RETENTION_MODE?: 'compact' | 'delete' | 'off';
  /** Where the monthly gz JSONL exports of archived leads land. */
  RADAR_ARCHIVE_DIR: string;
  RADAR_CHECK_CLOSED: boolean;
  /** Hub: the TELEGRAM_BOT_TOKEN bot takes /start codes and sends saved-search digests (sets its webhook). */
  RADAR_SUBSCRIPTION_BOT: boolean;
  RADAR_GIG_TTL_DAYS: number;
  RADAR_JOB_TTL_DAYS: number;
  /**
   * How many `leadQuality` checks (0–4) a lead must pass before it is indexed.
   * `0` turns the quality gate off. Closed and expired leads stay out either way.
   */
  RADAR_INDEXABLE_MIN_QUALITY: number;
  /**
   * Fewer characters of body text than this and the post is a headline, not a page:
   * it leaves the index and the sitemap. `0` turns the floor off.
   */
  RADAR_INDEXABLE_MIN_TEXT: number;
  RADAR_FEED_RATE_PER_MIN: number;
  RADAR_RSS_RATE_PER_MIN: number;
  RADAR_DELTA_RATE_PER_MIN: number;
  RADAR_SITEMAP_RATE_PER_MIN: number;
  /** Concurrent ?q= search reads per IP on the feed and RSS; excess requests get 429 before the store. */
  RADAR_SEARCH_CONCURRENCY: number;
  /** Recycle pooled PG connections after this many seconds (0 = never); see PostgresStore. */
  RADAR_PG_CONN_MAX_AGE_SEC: number;
  /** Recycle pooled PG connections after this many queries (0 = never). */
  RADAR_PG_CONN_MAX_USES: number;
  /** Maximum pooled PG connections (default 25). */
  RADAR_PG_POOL_MAX: number;
  /** SET LOCAL statement_timeout for web reads, ms (0 = off). */
  RADAR_WEB_STATEMENT_TIMEOUT_MS: number;
  /** Anonymous lead-card HTML cache TTL, seconds (0 = off). */
  RADAR_LEAD_CACHE_SEC: number;
  RADAR_LOG_LEVEL: LogLevel;
  PORT: number;
  RADAR_BIND: string;
}

export interface SourceConfig {
  url?: string;
  channel?: string;
  categoryId?: string;
  city?: string;
  includeKeywords?: string[];
  excludeKeywords?: string[];
  minBudget?: number;
  maxAgeHours?: number;
  limit?: number;
  token?: string;
  /** Set false on a specific source to bypass RADAR_DOMAIN_FOCUS=it_digital filtering. */
  domainFilter?: boolean;
  [key: string]: unknown;
}

export interface SourceRecord {
  id: string;
  kind: SourceKind;
  title: string;
  enabled: boolean;
  config: SourceConfig;
  createdAt: string;
  updatedAt: string;
}

export type ContactType = 'telegram' | 'phone' | 'email' | 'whatsapp' | 'vk' | 'url' | 'other';

export interface Contact {
  type: ContactType;
  /** Normalised value: `@handle`, E.164 phone, lower-case email, absolute URL. */
  value: string;
}

export type SourceVisibility = 'public' | 'private' | 'invite';

/** Where exactly a post was observed (radar/2 observation `source`). */
export interface SourceRef {
  platform: string;
  channel: string;
  channelTitle?: string;
  visibility: SourceVisibility;
  messageId?: string;
}

export interface RawLead {
  sourceId: string;
  type?: LeadType;
  externalId?: string;
  url?: string;
  title: string;
  text: string;
  author?: string;
  city?: string;
  budget?: number;
  currency?: string;
  paymentPeriod?: PaymentPeriodValue;
  rawSalary?: string;
  normalizedUsdMin?: number;
  normalizedUsdMax?: number;
  category?: string;
  skills?: string[];
  isRemote?: boolean;
  workplaceType?: 'remote' | 'hybrid' | 'onsite';
  /** The language of the post itself: `other` is a real tag, not an absence of one. */
  lang?: PostLangValue;
  grade?: string;
  publishedAt?: string;
  metadata?: Record<string, unknown>;
  raw?: Record<string, unknown>;
  contacts?: Contact[];
  /**
   * Where the post sends the reader: buttons, a link preview. Stored with the contacts, but two
   * posts sharing such a link are not one post: a recruiter's «apply» button sits under every
   * vacancy they post.
   */
  links?: Contact[];
  /** The vacancy's own address elsewhere (a job board the post points at); a lead already there is the same vacancy. */
  relatedUrl?: string;
  sourceRef?: SourceRef;
}

export type VoteSignal = 'useful' | 'junk' | 'scam' | 'closed';

export interface VoteResult {
  votes_up: number;
  votes_down: number;
  votes_scam: number;
  votes_closed: number;
  score: number;
}

/**
 * Visibility state of a lead in the feed (radar/2). Only `active` leads are
 * shown to non-admin viewers; the other states are reversible decisions.
 */
export type LeadState = 'active' | 'suspect' | 'hidden_junk' | 'hidden_scam' | 'closed';

/** Access level of whoever reads the feed. Only the delay and contact visibility differ. */
export type ViewerTier = 'admin' | 'core' | 'active' | 'member' | 'guest';

export interface Viewer {
  tier: ViewerTier;
  /** GitHub user id of a logged-in web user. */
  userId?: number;
  /** Participant key (hub mode, NIP-98). */
  pubkey?: string;
}

export interface Lead extends RawLead {
  /** Research only: the other sources that saw this post (lead_sightings). */
  seenBy?: string[];
  id: string;
  canonicalUrl?: string;
  fingerprint: string;
  titleKey: string;
  status: LeadStatus;
  score: number;
  reasons: string[];
  createdAt: string;
  deliveredAt?: string;
  /** Soft archive: set once the lead leaves the hot window (feed/API hide it, data stays). */
  archivedAt?: string;
  /** Cold compaction: text cut to the research head, contacts/embedding cleared (full copy in the month file). */
  compactedAt?: string;
  votes_up?: number;
  votes_down?: number;
  votes_scam?: number;
  votes_closed?: number;
  /** MinHash sketch of the text (base64url), used for near-duplicate clustering. */
  minhash_sketch?: string;
  state?: LeadState;
  /** The employer of a vacancy: the name to show and the form employer pages group by. */
  company?: string;
  companyKey?: string;
  /** Field of work: the research role, what readers pick and correct. */
  direction?: string;
  /** Hub: when the lead was first confirmed (another observer or useful signals); sticky. */
  confirmedAt?: string;
}

export interface PollContext {
  fetchImpl: typeof fetch;
  userAgent: string;
  timeoutMs: number;
  logger: Logger;
  now: () => Date;
  /** Set for sources with config.proxy: every fetchText of the poll goes through it. */
  proxyUrl?: string;
  /**
   * Store access for adapters that diff a board against what is already stored (ATS
   * ghost-job detection, plan 021B). Optional: adapters that do not need it ignore it.
   */
  store?: import('./store.ts').Store;
  /** ATS ghost-job detection enabled (RADAR_ATS_GHOST_CHECK); a source may opt out via config.ghostCheck. */
  ghostCheck?: boolean;
  /** Set by an adapter that keeps a cursor: called once the returned leads are stored. */
  commit?: () => Promise<void>;
}

export interface SourceAdapter {
  kind: SourceKind;
  access: AccessKind;
  description: string;
  risks: string[];
  /**
   * Seconds this source wants between polls when its config carries no explicit
   * `intervalSec`: slow boards re-read the same offers for days, and the dedup
   * cost of an aggressive poll far outweighs the freshness.
   */
  defaultPollIntervalSec?: number;
  /** Webhook sources have no poll function; they are fed by the HTTP API. */
  poll?(source: SourceRecord, ctx: PollContext): Promise<RawLead[]>;
}

export interface SinkContext {
  fetchImpl: typeof fetch;
  logger: Logger;
  env: Env;
}

export interface SinkAdapter {
  kind: string;
  /** Optional filter: when it returns false the lead is not queued for this sink. */
  accepts?(lead: Lead, source: SourceRecord): boolean;
  deliver(lead: Lead, ctx: SinkContext): Promise<void>;
}

export interface Classification {
  isLead: boolean;
  confidence: number;
  category?: string;
  city?: string;
  summary?: string;
  skills?: string[];
  estimatedBudget?: number;
  urgency?: 'low' | 'medium' | 'high';
}

export interface ClassifierInput {
  title: string;
  text: string;
  city?: string;
  budget?: number;
}

export interface Classifier {
  classify(lead: ClassifierInput): Promise<Classification | null>;
}

export interface RunRecord {
  id: string;
  sourceId: string;
  startedAt: string;
  finishedAt?: string;
  found: number;
  inserted: number;
  duplicates: number;
  rejected: number;
  delivered: number;
  error?: string;
}

export interface Stats {
  sources: number;
  enabledSources: number;
  leads: number;
  newLeads: number;
  deliveredLeads: number;
  rejectedLeads: number;
  last24h: number;
}

export interface SourceHealth {
  source: SourceRecord;
  lastRun?: RunRecord;
  last24h: {
    found: number;
    inserted: number;
    duplicates: number;
    rejected: number;
    delivered: number;
    errors: number;
    runs: number;
  };
  successRate: number;
  /** Failed polls in a row at the head of the run history, up to 3 (see source-health.ts). */
  failedInRow?: number;
}
