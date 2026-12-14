/**
 * Optional outbound proxy support (RADAR_PROXY_URL or per-source config.proxyUrl).
 * Used by adapters whose target hosts are unreachable from the server network
 * (e.g. Telegram previews). The proxy bypasses assertSafeUrl deliberately:
 * the target host is fixed by the adapter and the channel name is validated,
 * so the SSRF surface is unchanged.
 */

import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { readTextLimited } from './body.ts';
import { frozeJustNow } from '../core/memory.ts';
import { assertSafeUrl } from '../core/ssrf.ts';

const agentCache = new Map<string, ProxyAgent>();
const MAX_CACHED_AGENTS = 50;
let proxyIndex = 0;

/** A busy site answers these for a moment: the same statuses fetchText retries. */
const RETRYABLE_STATUS = new Set([429, 502]);
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 1_000;
const MAX_RETRY_WAIT_MS = 5_000;

/**
 * A proxy that failed to connect twice in a row is left alone for this long. Every Telegram
 * source goes through one proxy: when it went down, each of 165 polls waited out its own
 * fifteen-second timeout, one after another, for four days.
 */
export const PROXY_DOWN_MS = 2 * 60_000;
const FAILURES_BEFORE_DOWN = 2;
/** The proxy's own failures: no connection, a dropped connection, no answer before the timeout. */
const PROXY_FAILURE = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR_CONNECT|UND_ERR_SOCKET|TimeoutError|aborted due to timeout|other side closed|socket hang up/i;

interface ProxyHealth {
  failures: number;
  downUntil: number;
}
const health = new Map<string, ProxyHealth>();

/** The proxy as it may appear in a log: its host, never its credentials. */
export function proxyLabel(proxyUrl: string): string {
  try {
    const url = new URL(proxyUrl);
    return `${url.protocol}//${url.host}`;
  } catch {
    return 'proxy';
  }
}

/** Thrown at once while the proxy's circuit is open: the poll would only wait out its timeout. */
export class ProxyUnavailableError extends Error {
  constructor(
    readonly proxyUrl: string,
    readonly retryInMs: number,
  ) {
    super(`Proxy unavailable: ${proxyLabel(proxyUrl)} (retrying in ${Math.ceil(retryInMs / 1000)} s)`);
  }
}

function isUp(proxyUrl: string, now = Date.now()): boolean {
  const state = health.get(proxyUrl);
  return !state || state.downUntil <= now;
}

function assertUp(proxyUrl: string): void {
  const downUntil = health.get(proxyUrl)?.downUntil ?? 0;
  if (downUntil > Date.now()) throw new ProxyUnavailableError(proxyUrl, downUntil - Date.now());
}

function noteFailure(proxyUrl: string, now = Date.now()): void {
  const failures = (health.get(proxyUrl)?.failures ?? 0) + 1;
  health.set(proxyUrl, { failures, downUntil: failures >= FAILURES_BEFORE_DOWN ? now + PROXY_DOWN_MS : 0 });
}

/** Tests only: forgets every proxy's failures. */
export function resetProxyHealth(): void {
  health.clear();
}

/** A proxy that answers is healthy again; one that fails to connect is a step closer to being skipped. */
function track<T>(request: Promise<T>, proxyUrl: string): Promise<T> {
  return request.then(
    (value) => {
      health.delete(proxyUrl);
      return value;
    },
    (error: unknown) => {
      const err = (error ?? {}) as { name?: string; code?: string; message?: string; cause?: { code?: string; message?: string } };
      const text = `${err.name ?? ''} ${err.code ?? ''} ${err.message ?? ''} ${err.cause?.code ?? ''} ${err.cause?.message ?? ''}`;
      // A request that timed out because the process itself stood still is no word on the proxy:
      // each freeze of the loop opened the breaker, and the next two minutes of decisions failed.
      if (PROXY_FAILURE.test(text) && !frozeJustNow()) noteFailure(proxyUrl);
      throw error;
    },
  );
}

/**
 * Extracts proxy URLs (https://, http://, socks5://) and picks the next one (round-robin).
 * A proxy whose circuit is open is skipped; when every one is down the turn is still taken.
 * With RADAR_PROXY_FALLBACK=true the first one that is up takes every request: the rest are a spare.
 */
export function selectProxyUrl(rawUrl: string): string {
  if (!rawUrl || !rawUrl.trim()) return '';
  const matches = rawUrl.match(/(?:https?|socks5?):\/\/[^\s,]+/gi);
  if (!matches || matches.length === 0) return '';
  if (matches.length === 1) return matches[0]!;
  if (process.env.RADAR_PROXY_FALLBACK === 'true') return matches.find((selected) => isUp(selected)) ?? matches[0]!;
  for (let i = 0; i < matches.length; i++) {
    const selected = matches[proxyIndex % matches.length]!;
    proxyIndex = (proxyIndex + 1) % matches.length;
    if (isUp(selected)) return selected;
  }
  return matches[(proxyIndex + matches.length - 1) % matches.length]!;
}

/**
 * The proxy a source asked for: its own `config.proxyUrl`, or RADAR_PROXY_URL with
 * `config.proxy: true`. Boards reachable directly stay direct.
 */
export function sourceProxyUrl(config?: Record<string, unknown>): string | undefined {
  if (typeof config?.proxyUrl === 'string' && config.proxyUrl.trim()) return selectProxyUrl(config.proxyUrl.trim());
  const env = process.env.RADAR_PROXY_URL?.trim();
  return config?.proxy === true && env ? selectProxyUrl(env) : undefined;
}

export function resolveProxyUrl(config?: Record<string, unknown>): string | undefined {
  const fromConfig = typeof config?.proxyUrl === 'string' ? config.proxyUrl.trim() : '';
  const raw = fromConfig || process.env.RADAR_PROXY_URL?.trim() || '';
  if (!raw) return undefined;
  return selectProxyUrl(raw);
}

export function getProxyAgent(proxyUrl: string): ProxyAgent {
  let agent = agentCache.get(proxyUrl);
  if (!agent) {
    if (agentCache.size >= MAX_CACHED_AGENTS) {
      const firstKey = agentCache.keys().next().value;
      if (firstKey) {
        const old = agentCache.get(firstKey);
        agentCache.delete(firstKey);
        void old?.destroy().catch(() => {});
      }
    }
    agent = new ProxyAgent(proxyUrl);
    agentCache.set(proxyUrl, agent);
  }
  return agent;
}

/** A fetch that sends every request through one of the configured proxies. */
export function proxiedFetch(proxyUrl: string): typeof fetch {
  const selected = selectProxyUrl(proxyUrl);
  const agent = getProxyAgent(selected);
  return ((input: Parameters<typeof undiciFetch>[0], init?: Parameters<typeof undiciFetch>[1]) => {
    if (!isUp(selected)) return Promise.reject(new ProxyUnavailableError(selected, (health.get(selected)?.downUntil ?? 0) - Date.now()));
    return track(undiciFetch(input, { ...init, dispatcher: agent }), selected);
  }) as unknown as typeof fetch;
}

export interface ProxiedTextOptions {
  proxyUrl: string;
  userAgent: string;
  timeoutMs: number;
  headers?: Record<string, string>;
  maxRedirects?: number;
  maxBytes?: number;
}

/**
 * Fetches a URL through the configured proxy with manual redirect handling —
 * the same contract as fetchText, but over undici's ProxyAgent: a 429 or 502 gets the same
 * two retries, and a proxy that is down fails at once instead of after the timeout.
 */
export async function fetchTextViaProxy(
  initialUrl: string,
  options: ProxiedTextOptions,
  fetchImpl: typeof fetch = undiciFetch as unknown as typeof fetch,
): Promise<string> {
  const agent = getProxyAgent(options.proxyUrl);
  const maxRedirects = options.maxRedirects ?? 5;
  let currentUrl = initialUrl;
  let redirects = 0;
  let attempt = 0;

  while (redirects <= maxRedirects) {
    assertUp(options.proxyUrl);
    const response = await track(
      fetchImpl(currentUrl, {
        dispatcher: agent,
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs),
        headers: {
          'User-Agent': options.userAgent,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
          ...options.headers,
        },
      } as never),
      options.proxyUrl,
    );

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`HTTP ${response.status} redirect without Location header from ${currentUrl}`);
      }
      redirects++;
      if (redirects > maxRedirects) {
        throw new Error(`Too many redirects (max ${maxRedirects})`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      // Guard against SSRF to private/internal networks or cloud metadata on redirects
      await assertSafeUrl(currentUrl);
      continue;
    }

    if (!response.ok) {
      // A busy site answers 502 for a moment: the very same URL answers 200 minutes later.
      if (RETRYABLE_STATUS.has(response.status) && attempt < MAX_ATTEMPTS) {
        const retryAfter = Number(response.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, MAX_RETRY_WAIT_MS)
          : Math.min(RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_WAIT_MS);
        attempt++;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        continue;
      }
      throw new Error(`HTTP ${response.status} for ${currentUrl}`);
    }

    return await readTextLimited(response, options.maxBytes);
  }

  throw new Error(`Too many redirects (max ${maxRedirects})`);
}
