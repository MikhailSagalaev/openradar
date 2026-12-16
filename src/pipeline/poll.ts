import {
  DEFAULT_ERROR_BASE_INTERVAL_SEC,
  MAX_BACKOFF_INTERVAL_SEC,
  pollBackoffFactor,
  QUIET_MAX_INTERVAL_SEC,
  quietBackoffFactor,
  shouldQuarantineSource,
} from '../core/source-health.ts';
import { randomUUID } from 'node:crypto';
import type { PollContext, SourceRecord } from '../core/types.ts';
import { sourceProxyUrl } from '../net/proxy.ts';
import type { SourceRegistry } from '../sources/index.ts';
import type { KeenableClient } from '../net/keenable.ts';
import { type IngestDeps, ingestRawLeads } from './ingest.ts';

export interface PollDeps extends IngestDeps {
  sources: SourceRegistry;
  /** Optional Keenable client for enrich fallback. */
  keenable?: KeenableClient;
}

export interface PollSummary {
  sourceId: string;
  sourceTitle: string;
  found: number;
  inserted: number;
  duplicates: number;
  rejected: number;
  delivered: number;
  failed: number;
  durationMs: number;
  error?: string;
}

export async function pollSource(
  source: SourceRecord,
  deps: PollDeps,
): Promise<PollSummary> {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const logger = deps.logger.child(`source:${source.id}`);
  const empty: PollSummary = {
    sourceId: source.id,
    sourceTitle: source.title,
    found: 0,
    inserted: 0,
    duplicates: 0,
    rejected: 0,
    delivered: 0,
    failed: 0,
    durationMs: 0,
  };

  const adapter = deps.sources.get(source.kind);
  if (!adapter) {
    const error = `No adapter registered for kind "${source.kind}"`;
    await deps.store.recordRun({
      id: randomUUID(),
      sourceId: source.id,
      startedAt,
      finishedAt: new Date().toISOString(),
      found: 0,
      inserted: 0,
      duplicates: 0,
      rejected: 0,
      delivered: 0,
      error,
    });
    return { ...empty, durationMs: Date.now() - startedMs, error };
  }

  if (!adapter.poll) {
    const error = `Source "${source.id}" is not pollable; POST to /api/ingest/${source.id}`;
    await deps.store.recordRun({
      id: randomUUID(),
      sourceId: source.id,
      startedAt,
      finishedAt: new Date().toISOString(),
      found: 0,
      inserted: 0,
      duplicates: 0,
      rejected: 0,
      delivered: 0,
      error,
    });
    return { ...empty, durationMs: Date.now() - startedMs, error };
  }

  const ctx: PollContext = {
    fetchImpl: deps.fetchImpl ?? fetch,
    userAgent: deps.env.RADAR_USER_AGENT,
    timeoutMs: deps.env.RADAR_HTTP_TIMEOUT_MS,
    logger,
    now: deps.now ?? (() => new Date()),
    proxyUrl: sourceProxyUrl(source.config),
    store: deps.store,
    ghostCheck: deps.env.RADAR_ATS_GHOST_CHECK !== false,
  };

  try {
    const raws = await adapter.poll(source, ctx);
    const summary = await ingestRawLeads(raws, source, deps);
    // An adapter's cursor moves only now: a poll that fails on the way to the store is repeated.
    await ctx.commit?.().catch(() => {});
    const result: PollSummary = {
      sourceId: source.id,
      sourceTitle: source.title,
      found: summary.found,
      inserted: summary.inserted,
      duplicates: summary.duplicates,
      rejected: summary.rejected,
      delivered: summary.delivered,
      failed: summary.failed,
      durationMs: Date.now() - startedMs,
    };

    await deps.store.recordRun({
      id: randomUUID(),
      sourceId: source.id,
      startedAt,
      finishedAt: new Date().toISOString(),
      found: result.found,
      inserted: result.inserted,
      duplicates: result.duplicates,
      rejected: result.rejected,
      delivered: result.delivered,
    });

    logger.info('poll finished', result);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('poll failed', { error: message });
    await deps.store.recordRun({
      id: randomUUID(),
      sourceId: source.id,
      startedAt,
      finishedAt: new Date().toISOString(),
      found: 0,
      inserted: 0,
      duplicates: 0,
      rejected: 0,
      delivered: 0,
      error: message,
    });
    return { ...empty, durationMs: Date.now() - startedMs, error: message };
  }
}

export function pLimit(concurrency: number) {
  const queue: Array<() => void> = [];
  let active = 0;

  const next = () => {
    active--;
    if (queue.length > 0) {
      active++;
      const fn = queue.shift()!;
      fn();
    }
  };

  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= concurrency) {
      await new Promise<void>((resolve) => queue.push(resolve));
    } else {
      active++;
    }
    try {
      return await fn();
    } finally {
      next();
    }
  };
}

/** When each source was last started in this process; drives the order and per-source intervals. */
const lastPolledAt = new Map<string, number>();
const quietStreaks = new Map<string, number>();

function notePollResult(summary: PollSummary): void {
  if (summary.error) return;
  if (summary.inserted > 0) {
    quietStreaks.delete(summary.sourceId);
    return;
  }
  quietStreaks.set(summary.sourceId, (quietStreaks.get(summary.sourceId) ?? 0) + 1);
}

export const HEAVY_LANE_CONCURRENCY = 4;

export interface PollAllOptions {
  /** Do not start sources after this moment (epoch ms); the rest go first on the next run. */
  deadline?: number;
}

/**
 * Polls the enabled sources, the longest-waiting first. A source may set `config.intervalSec`
 * to be polled less often than every tick. With a deadline, a slow run stops starting new
 * sources instead of growing longer than the tick.
 */
export async function pollAll(deps: PollDeps, options: PollAllOptions = {}): Promise<PollSummary[]> {
  const [allSources, healthList] = await Promise.all([
    deps.store.listSources(),
    deps.store.getSourceHealth ? deps.store.getSourceHealth().catch(() => []) : Promise.resolve([]),
  ]);
  const healthById = new Map(healthList.map((h) => [h.source.id, h]));
  const now = Date.now();
  const eligible: SourceRecord[] = [];

  for (const source of allSources) {
    if (!source.enabled) continue;
    const adapter = deps.sources.get(source.kind);
    if (!adapter?.poll) continue;

    const health = healthById.get(source.id);
    const isHhCompanyRss = source.kind === 'rss' && typeof source.config.url === 'string' &&
      /hh\.ru\/search\/vacancy\/rss\?(?:.*(?:employer_id|search_field=company_name))/i.test(source.config.url);
    const baseIntervalSec = Number(source.config.intervalSec) || (isHhCompanyRss ? 7200 : adapter.defaultPollIntervalSec) || 0;
    if (health) {
      // The base interval scales the quarantine minimum to the polls the backoff leaves it.
      const q = shouldQuarantineSource(health, { baseIntervalSec, now: new Date(now) });
      if (q.quarantine && q.reason) {
        await deps.store.updateSource(source.id, {
          enabled: false,
          config: {
            ...source.config,
            autoDisabledAt: new Date(now).toISOString(),
            autoDisableReason: q.reason,
          },
        }).catch(() => {});
        deps.logger.warn('source auto-disabled by hygiene check', {
          sourceId: source.id,
          title: source.title,
          reason: q.reason,
        });
        continue;
      }
    }

    const factor = pollBackoffFactor(health);
    const errorIntervalSec = factor > 1
      ? Math.min((baseIntervalSec || DEFAULT_ERROR_BASE_INTERVAL_SEC) * factor, MAX_BACKOFF_INTERVAL_SEC)
      : baseIntervalSec;
    const quietFactor = quietBackoffFactor(quietStreaks.get(source.id) ?? 0);
    const quietIntervalSec = quietFactor > 1
      ? Math.min((baseIntervalSec || DEFAULT_ERROR_BASE_INTERVAL_SEC) * quietFactor, QUIET_MAX_INTERVAL_SEC)
      : baseIntervalSec;
    const effectiveIntervalSec = Math.max(baseIntervalSec, errorIntervalSec, quietIntervalSec);

    const last = lastPolledAt.get(source.id);
    if (effectiveIntervalSec > 0 && last !== undefined && now - last < effectiveIntervalSec * 1000) {
      continue;
    }
    eligible.push(source);
  }

  const sources = eligible.sort((a, b) => (lastPolledAt.get(a.id) ?? 0) - (lastPolledAt.get(b.id) ?? 0));

  const concurrency = Math.max(1, deps.env.RADAR_POLL_CONCURRENCY ?? 16);
  const fastLimit = pLimit(concurrency);
  const proxyLimit = pLimit(Math.max(1, Math.min(concurrency, 4)));
  const heavyLimit = pLimit(Math.max(1, Math.min(concurrency, HEAVY_LANE_CONCURRENCY)));
  const laneFor = (source: SourceRecord) => {
    if (source.kind === 'ats' || source.kind === 'sitemap') return heavyLimit;
    if (source.kind === 'telegram' || sourceProxyUrl(source.config)) return proxyLimit;
    return fastLimit;
  };
  // A few switched-off sources are tried again per tick, oldest due first.
  const onProbation = allSources
    .filter((source) => !source.enabled && dueForProbation(source.config, now))
    .sort((a, b) => probationDueAt(a.config)! - probationDueAt(b.config)!)
    .slice(0, PROBATIONS_PER_TICK);
  const results = await Promise.all([
    ...sources.map((source) =>
      laneFor(source)(async () => {
        if (options.deadline !== undefined && Date.now() > options.deadline) return null;
        lastPolledAt.set(source.id, Date.now());
        const result = await pollSource(source, deps);
        notePollResult(result);
        return result;
      }),
    ),
    ...onProbation.map((source) =>
      laneFor(source)(async () => {
        const result = await pollSource(source, deps);
        notePollResult(result);
        await settleProbation(source, result, deps);
        return result;
      }),
    ),
  ]);
  const skipped = results.filter((r) => r === null).length;
  if (skipped) deps.logger.warn('poll run hit its deadline; the remaining sources go first next time', { skipped });
  return results.filter((r): r is PollSummary => r !== null);
}

/** How soon a source the hygiene check switched off is tried again: an hour, then doubling, a day at most. */
export const PROBATION_FIRST_MS = 60 * 60_000;
export const PROBATION_MAX_MS = 24 * 60 * 60_000;
/** Tried per tick, so an outage that switched off eighty sources does not wake them all at once. */
export const PROBATIONS_PER_TICK = 4;

/** The reasons the hygiene check switches a source off for: only they are retried. */
const CHECK_REASON = /^(?:dead_endpoint:|chronic_failure_24h \()/;

/**
 * When a source switched off by the hygiene check is due for a trial poll, or undefined. Only
 * the check's own reasons are retried: a source a person switched off, or one parked by a
 * cleanup («zero_leads_30d_…»), stays off until someone turns it back on.
 *
 * Nothing retried them before: hh.ru answered 502 for a day, seventy-one feeds were switched
 * off, and eleven days after hh.ru recovered they were still off.
 */
export function probationDueAt(config: Record<string, unknown>): number | undefined {
  const reason = typeof config.autoDisableReason === 'string' ? config.autoDisableReason : '';
  if (!CHECK_REASON.test(reason)) return undefined;
  const disabledAt = Date.parse(typeof config.autoDisabledAt === 'string' ? config.autoDisabledAt : '');
  if (!Number.isFinite(disabledAt)) return undefined;
  const checkedAt = Date.parse(typeof config.autoDisableCheckedAt === 'string' ? config.autoDisableCheckedAt : '');
  const checks = typeof config.autoDisableChecks === 'number' && config.autoDisableChecks >= 0 ? config.autoDisableChecks : 0;
  return (Number.isFinite(checkedAt) ? checkedAt : disabledAt) + Math.min(PROBATION_FIRST_MS * 2 ** Math.min(checks, 8), PROBATION_MAX_MS);
}

function dueForProbation(config: Record<string, unknown>, now: number): boolean {
  const due = probationDueAt(config);
  return due !== undefined && due <= now;
}

/** A trial poll that answers brings the source back; one that fails moves the next trial further away. */
async function settleProbation(source: SourceRecord, result: PollSummary, deps: PollDeps): Promise<void> {
  const now = new Date().toISOString();
  // Read again: the poll took its time, and the config may have changed since it began. What
  // is written is the source as it is now, not as the poll found it.
  const fresh = (await deps.store.getSource(source.id).catch(() => undefined)) ?? source;
  if (result.error) {
    const checks = typeof fresh.config.autoDisableChecks === 'number' ? fresh.config.autoDisableChecks : 0;
    await deps.store.updateSource(source.id, {
      config: { ...fresh.config, autoDisableCheckedAt: now, autoDisableChecks: checks + 1 },
    }).catch(() => {});
    return;
  }
  // Switched off by a person meanwhile: the toggle leaves no reason of the check's, and wins.
  if (!CHECK_REASON.test(typeof fresh.config.autoDisableReason === 'string' ? fresh.config.autoDisableReason : '')) return;
  // Named with undefined, so both stores remove the keys: the reason to stay off is gone.
  await deps.store.updateSource(source.id, {
    enabled: true,
    config: { ...fresh.config, autoDisableReason: undefined, autoDisabledAt: undefined, autoDisableCheckedAt: undefined, autoDisableChecks: undefined, revivedAt: now },
  }).catch(() => {});
  deps.logger.info('source revived by a trial poll', { sourceId: source.id, title: fresh.title, wasOffSince: fresh.config.autoDisabledAt });
}
