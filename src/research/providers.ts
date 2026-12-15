/**
 * Extraction provider rotation: the same idea as the decide key pool. Endpoints are tried in
 * order; one that answers 401/402/403 (bad key, no credits, no access) is parked and the next
 * takes over the same post. Free tiers with a one-time token grant go first, paid packages
 * last, so the grant is spent before the package. Parked providers are retried after the
 * cooldown — a top-up brings the same endpoint back without a restart.
 */
import type { Env, ExtractProvider } from '../core/types.ts';

const GIGACHAT_MODEL = 'GigaChat-2-Pro';

/**
 * Pool order: the JSON list, then the legacy single OpenAI provider unless already listed, and
 * last the GigaChat endpoint when its key is set. GigaChat is the last resort: it is asked only
 * once every other endpoint is parked, and drops back out as soon as one of them returns.
 */
export function extractProviders(env: Env): ExtractProvider[] {
  // GigaChat has its own token flow and busy handling; the pool is OpenAI-compatible only.
  if (env.RADAR_EXTRACT_PROVIDER === 'gigachat') return [];
  const list = [...(env.RADAR_EXTRACT_PROVIDERS ?? [])];
  const legacyKey = env.OPENAI_API_KEY;
  if (legacyKey) {
    const fallback = env.RADAR_EXTRACT_FALLBACK_MODEL?.trim();
    const legacy: ExtractProvider = {
      baseUrl: env.OPENAI_BASE_URL,
      apiKey: legacyKey,
      model: env.RADAR_EXTRACT_MODEL || env.OPENAI_MODEL,
      ...(fallback ? { fallbackModel: fallback } : {}),
    };
    if (!list.some((p) => p.baseUrl === legacy.baseUrl && p.apiKey === legacy.apiKey)) list.push(legacy);
  }
  if (env.GIGACHAT_AUTH_KEY && !list.some((p) => p.gigachat)) {
    list.push({ baseUrl: env.GIGACHAT_BASE_URL, apiKey: env.GIGACHAT_AUTH_KEY, model: GIGACHAT_MODEL, gigachat: true });
  }
  return list;
}

const identity = (p: ExtractProvider): string => `${p.baseUrl}|${p.apiKey}`;

/** The most recent park: which endpoint, with what status and what the endpoint said. */
export interface ParkedProvider {
  provider: ExtractProvider;
  status: number;
  reason?: string;
}

export interface ExtractProviderPool {
  /** First provider not parked, or undefined when every provider is parked. */
  current(): ExtractProvider | undefined;
  /** Park a dead provider; current() skips it until the cooldown passes. */
  park(provider: ExtractProvider, status: number, reason?: string): void;
  /** Put one provider on a short 429 pause; current() skips it until the pause passes. */
  pause(provider: ExtractProvider, ms: number): void;
  /** Milliseconds until the soonest rate-limited provider can be tried, or undefined when none is. */
  rateLimitWaitMs(): number | undefined;
  /** Status that parked the most recent provider — the batch's stop reason when all are parked. */
  parkedStatus(): number | undefined;
  /** The most recent park, for the log and /health. */
  lastPark(): ParkedProvider | undefined;
  /** Endpoints parked right now. */
  parkedCount(): number;
  readonly size: number;
}

/** Shared across rounds so an exhausted provider is not retried every batch. */
export function newExtractProviders(env: Env, now: () => number = Date.now): ExtractProviderPool {
  const providers = extractProviders(env);
  const cooldownMs = (env.RADAR_EXTRACT_PROVIDER_COOLDOWN_MIN ?? 60) * 60_000;
  const parkedUntil = new Map<string, number>();
  const rateLimitedUntil = new Map<string, number>();
  let last: ParkedProvider | undefined;
  return {
    size: providers.length,
    current() {
      const at = now();
      for (const provider of providers) {
        const id = identity(provider);
        const rateLimited = rateLimitedUntil.get(id);
        if (rateLimited !== undefined) {
          if (rateLimited > at) continue;
          rateLimitedUntil.delete(id);
        }
        const until = parkedUntil.get(id);
        if (until === undefined) return provider;
        if (until <= at) {
          parkedUntil.delete(id);
          return provider;
        }
      }
      return undefined;
    },
    park(provider, status, reason) {
      parkedUntil.set(identity(provider), now() + cooldownMs);
      last = { provider, status, ...(reason ? { reason } : {}) };
    },
    pause(provider, ms) {
      const id = identity(provider);
      const at = now();
      rateLimitedUntil.set(id, Math.max(rateLimitedUntil.get(id) ?? 0, at + ms));
    },
    rateLimitWaitMs() {
      const at = now();
      let wait: number | undefined;
      for (const provider of providers) {
        const until = rateLimitedUntil.get(identity(provider));
        if (until === undefined) continue;
        if (until <= at) {
          rateLimitedUntil.delete(identity(provider));
          continue;
        }
        const remaining = until - at;
        if (wait === undefined || remaining < wait) wait = remaining;
      }
      return wait;
    },
    parkedStatus() {
      return last?.status;
    },
    lastPark() {
      return last;
    },
    parkedCount() {
      const at = now();
      let count = 0;
      for (const provider of providers) {
        const until = parkedUntil.get(identity(provider));
        if (until !== undefined && until > at) count++;
      }
      return count;
    },
  };
}
