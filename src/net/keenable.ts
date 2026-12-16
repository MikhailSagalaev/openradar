/**
 * Opt-in HTTP client for Keenable (api.keenable.ai): web search, batched Markdown page fetch,
 * Live Monitors management, and Standard Webhooks HMAC-SHA256 signature verification.
 *
 * Strictly zero-dependency and guarded by a daily UTC credit cap + 402/429 circuit breaker so
 * an unattended node never burns through its allowance unexpectedly.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Env, Logger } from '../core/types.ts';

export const KEENABLE_DEFAULT_BASE_URL = 'https://api.keenable.ai';
export const KEENABLE_MAX_FETCH_BATCH = 20;
const WEBHOOK_TOLERANCE_SEC = 300;
const DEFAULT_TIMEOUT_MS = 15_000;

export interface KeenableSearchOptions {
  maxResults?: number;
  snippetMaxLength?: number;
  mode?: 'pro' | 'realtime';
  publishedAfter?: string;
}

export interface KeenableSearchHit {
  title: string;
  url: string;
  snippet?: string;
  published_at?: string;
  acquired_at?: string;
}

export interface KeenableSearchResponse {
  query: string;
  mode?: string;
  results: KeenableSearchHit[];
}

export interface KeenableFetchOptions {
  /** Indexed copy max age in hours. Omit for any stored copy; -1 forces cache-only; 0 forces live. */
  maxAgeHours?: number;
  /** Optional LLM extraction prompt instead of raw Markdown. */
  prompt?: string;
}

export interface KeenableFetchPageResult {
  url: string;
  title?: string;
  content?: string;
  truncated?: boolean;
  total_chars?: number;
  published_at?: string;
  error?: {
    status?: number;
    code?: string;
    message?: string;
  };
}

export interface KeenableMonitorCreateRequest {
  search: {
    query: string;
    objective?: string;
  };
  name?: string;
  min_importance?: 'regular' | 'notable' | 'major';
  max_results?: number;
  snippet_max_length?: number;
  deduplicate?: boolean;
  schedule?: 'live' | { interval: string } | { cron: string; timezone?: string };
  webhook?: {
    url: string;
    events?: string[];
    headers?: Record<string, string>;
  };
  metadata?: Record<string, string>;
}

export interface KeenableMonitor {
  id: string;
  name?: string;
  status: string;
  search?: { query: string; objective?: string };
  webhook?: {
    url: string;
    events?: string[];
    secret?: string;
  } | null;
}

export interface KeenableClientOptions {
  apiKey: string;
  baseUrl?: string;
  dailyCredits?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  logger?: Logger;
  now?: () => number;
}

export interface KeenableStats {
  day: string;
  creditsUsed: number;
  dailyCredits: number;
  parkedUntilMs: number;
  parkReason?: string;
}

export class KeenableError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'KeenableError';
  }
}

function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function nextUtcMidnightMs(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

function parseRetryAfterSec(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Math.max(1, Number(trimmed));
  const at = Date.parse(trimmed);
  if (Number.isFinite(at)) return Math.max(1, Math.ceil((at - Date.now()) / 1000));
  return undefined;
}

export class KeenableClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly dailyCredits: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: Logger;
  private readonly now: () => number;

  private day: string;
  private creditsUsed = 0;
  private parkedUntilMs = 0;
  private parkReason: string | undefined;

  constructor(options: KeenableClientOptions) {
    this.apiKey = options.apiKey.trim();
    this.baseUrl = (options.baseUrl || KEENABLE_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.dailyCredits = Math.max(0, options.dailyCredits ?? 2000);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.logger = options.logger;
    this.now = options.now ?? (() => Date.now());
    this.day = utcDayKey(this.now());
  }

  private rolloverDay(): void {
    const today = utcDayKey(this.now());
    if (today !== this.day) {
      this.day = today;
      this.creditsUsed = 0;
      if (this.parkReason === 'daily_budget' || this.parkReason === 'insufficient_credits') {
        this.parkedUntilMs = 0;
        this.parkReason = undefined;
      }
    }
  }

  /** Whether the client can spend `cost` credits right now without tripping budget/circuit breaker. */
  canSpend(cost = 1): boolean {
    if (!this.apiKey || this.dailyCredits <= 0) return false;
    this.rolloverDay();
    const now = this.now();
    if (now < this.parkedUntilMs) return false;
    return this.creditsUsed + cost <= this.dailyCredits;
  }

  stats(): KeenableStats {
    this.rolloverDay();
    return {
      day: this.day,
      creditsUsed: this.creditsUsed,
      dailyCredits: this.dailyCredits,
      parkedUntilMs: this.parkedUntilMs,
      parkReason: this.parkReason,
    };
  }

  private reserveCredits(cost: number): boolean {
    this.rolloverDay();
    if (!this.canSpend(cost)) {
      if (this.dailyCredits > 0 && this.creditsUsed + cost > this.dailyCredits && this.now() >= this.parkedUntilMs) {
        this.parkReason = 'daily_budget';
        this.parkedUntilMs = nextUtcMidnightMs(this.now());
        this.logger?.warn('keenable daily credit cap reached', {
          used: this.creditsUsed,
          cap: this.dailyCredits,
          day: this.day,
        });
      }
      return false;
    }
    this.creditsUsed += cost;
    return true;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = {
        'X-API-Key': this.apiKey,
        Accept: 'application/json',
        ...extraHeaders,
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const raw = await res.text();
      let parsed: Record<string, unknown> | undefined;
      if (raw) {
        try {
          parsed = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          parsed = undefined;
        }
      }

      if (!res.ok) {
        const errObj = (parsed?.error as Record<string, unknown> | undefined) ?? parsed;
        const code = typeof errObj?.code === 'string' ? errObj.code : undefined;
        const message =
          typeof errObj?.message === 'string'
            ? errObj.message
            : `Keenable ${method} ${path} failed with HTTP ${res.status}`;
        const retryAfterSec = parseRetryAfterSec(res.headers.get('retry-after'));

        if (res.status === 402 || code === 'insufficient_credits') {
          this.parkReason = 'insufficient_credits';
          this.parkedUntilMs = nextUtcMidnightMs(this.now());
          this.logger?.warn('keenable out of credits (402); parked until next UTC day', { code });
        } else if (res.status === 429 && code !== 'public_domain_requires_api_key') {
          const waitSec = Math.min(3600, Math.max(5, retryAfterSec ?? 60));
          this.parkReason = 'rate_limited';
          this.parkedUntilMs = this.now() + waitSec * 1000;
          this.logger?.warn('keenable rate limited (429); cooling down', { waitSec, code });
        } else if (res.status === 401 || res.status === 403) {
          this.logger?.warn('keenable auth/permission error', { status: res.status, code });
        }

        throw new KeenableError(message, res.status, code, retryAfterSec);
      }

      return (parsed ?? {}) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Run one web search against Keenable's index (1 credit). */
  async search(query: string, options: KeenableSearchOptions = {}): Promise<KeenableSearchResponse> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return { query: '', results: [] };
    if (!this.reserveCredits(1)) {
      throw new KeenableError('Keenable client is paused or daily credit budget exhausted', 429, this.parkReason ?? 'budget_exhausted');
    }

    const payload: Record<string, unknown> = {
      query: cleanQuery,
      max_results: Math.min(20, Math.max(1, options.maxResults ?? 8)),
    };
    if (options.snippetMaxLength !== undefined) payload.snippet_max_length = options.snippetMaxLength;
    if (options.mode) payload.mode = options.mode;
    if (options.publishedAfter) payload.published_after = options.publishedAfter;

    const data = await this.requestJson<Partial<KeenableSearchResponse>>('POST', '/v1/search', payload);
    const results = Array.isArray(data.results)
      ? data.results.filter((r): r is KeenableSearchHit => Boolean(r && typeof r.url === 'string' && typeof r.title === 'string'))
      : [];
    return {
      query: typeof data.query === 'string' ? data.query : cleanQuery,
      mode: data.mode,
      results,
    };
  }

  /**
   * Fetch up to any number of URLs as Markdown (automatically chunked into batches of ≤20).
   * Each URL consumes 1 credit from the daily cap; URLs beyond the remaining budget are skipped.
   */
  async fetchPages(urls: string[], options: KeenableFetchOptions = {}): Promise<KeenableFetchPageResult[]> {
    const unique = [...new Set(urls.map((u) => u.trim()).filter(Boolean))];
    if (!unique.length) return [];

    const out: KeenableFetchPageResult[] = [];
    for (let i = 0; i < unique.length; i += KEENABLE_MAX_FETCH_BATCH) {
      const chunk = unique.slice(i, i + KEENABLE_MAX_FETCH_BATCH);
      if (!this.reserveCredits(chunk.length)) {
        for (const url of chunk) {
          out.push({
            url,
            error: { status: 429, code: this.parkReason ?? 'budget_exhausted', message: 'Keenable daily credit budget exhausted or paused' },
          });
        }
        break;
      }

      const payload: Record<string, unknown> = { urls: chunk };
      if (options.maxAgeHours !== undefined) {
        payload.retrieval = { max_age_hours: options.maxAgeHours };
      }
      if (options.prompt) {
        payload.content = { prompt: options.prompt };
      }

      const data = await this.requestJson<{ results?: KeenableFetchPageResult[] }>('POST', '/v1/fetch', payload);
      if (Array.isArray(data.results)) {
        out.push(...data.results);
      }
    }
    return out;
  }

  /** Create a Live Monitor on /v2/monitors. */
  async createMonitor(spec: KeenableMonitorCreateRequest, idempotencyKey?: string): Promise<KeenableMonitor> {
    const headers = idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined;
    return this.requestJson<KeenableMonitor>('POST', '/v2/monitors', spec, headers);
  }

  /** List active Live Monitors on /v2/monitors. */
  async listMonitors(): Promise<KeenableMonitor[]> {
    const data = await this.requestJson<{ data?: KeenableMonitor[]; monitors?: KeenableMonitor[] }>('GET', '/v2/monitors');
    if (Array.isArray(data.data)) return data.data;
    if (Array.isArray(data.monitors)) return data.monitors;
    return [];
  }
}

export function createKeenableClient(
  env: Pick<Env, 'KEENABLE_API_KEY' | 'KEENABLE_BASE_URL' | 'KEENABLE_DAILY_CREDITS' | 'RADAR_HTTP_TIMEOUT_MS'>,
  fetchImpl: typeof fetch = fetch,
  logger?: Logger,
): KeenableClient | undefined {
  const apiKey = env.KEENABLE_API_KEY?.trim();
  if (!apiKey) return undefined;
  return new KeenableClient({
    apiKey,
    baseUrl: env.KEENABLE_BASE_URL,
    dailyCredits: env.KEENABLE_DAILY_CREDITS ?? 2000,
    timeoutMs: env.RADAR_HTTP_TIMEOUT_MS,
    fetchImpl,
    logger: logger?.child('keenable'),
  });
}

export interface StandardWebhookHeaders {
  id: string;
  timestamp: string;
  signature: string;
}

/**
 * Verifies a Keenable Live Monitor webhook delivery under the Standard Webhooks scheme:
 * HMAC-SHA256 over `<webhook-id>.<webhook-timestamp>.<rawBody>` keyed with base64-decoded
 * `secret` (after stripping the `whsec_` prefix), with a ±5 min timestamp replay window.
 */
export function verifyKeenableWebhookSignature(
  rawBody: Buffer | string,
  headers: StandardWebhookHeaders,
  secret: string,
  nowMs: number = Date.now(),
): { ok: true } | { ok: false; reason: string } {
  const trimmedSecret = secret.trim();
  if (!trimmedSecret) return { ok: false, reason: 'missing_secret' };

  const id = headers.id.trim();
  const timestamp = headers.timestamp.trim();
  const signatures = headers.signature.trim();
  if (!id || !timestamp || !signatures) return { ok: false, reason: 'missing_headers' };

  if (!/^\d+$/.test(timestamp)) return { ok: false, reason: 'invalid_timestamp' };
  const tsSec = Number(timestamp);
  if (Math.abs(nowMs / 1000 - tsSec) > WEBHOOK_TOLERANCE_SEC) {
    return { ok: false, reason: 'expired_timestamp' };
  }

  const keyMaterial = trimmedSecret.startsWith('whsec_')
    ? trimmedSecret.slice('whsec_'.length)
    : trimmedSecret;
  const key = Buffer.from(keyMaterial, 'base64');
  if (key.length === 0) return { ok: false, reason: 'invalid_secret' };

  const bodyBuf = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.`)
    .update(bodyBuf)
    .digest();

  const matched = signatures.split(/\s+/).some((entry) => {
    const comma = entry.indexOf(',');
    if (comma <= 0) return false;
    const version = entry.slice(0, comma);
    const sigB64 = entry.slice(comma + 1);
    if (version !== 'v1' || !sigB64) return false;
    const given = Buffer.from(sigB64, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });

  return matched ? { ok: true } : { ok: false, reason: 'invalid_signature' };
}
