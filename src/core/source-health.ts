import type { Store } from './store.ts';
import type { Logger, SourceHealth } from './types.ts';
import type { ServiceMonitor } from './services.ts';

/**
 * What a source is doing, in one word. «Broken» and «empty» are different answers: a feed that
 * answers with nothing new is fine, a feed that does not answer is not, and a site that refuses
 * us (403, 429, a captcha) needs a different fix from a site that is down. One failed poll is
 * noise: foreign boards drop out for a few hours at night. A source is broken after
 * BROKEN_AFTER failed polls in a row.
 */
export type SourceState = 'ok' | 'empty' | 'unstable' | 'error' | 'blocked' | 'disabled' | 'waiting';

/** Failed polls in a row before a source counts as broken. */
export const BROKEN_AFTER = 3;

/** Minimum failed polls over the last 24h before chronic-failure auto-quarantine triggers. */
export const QUARANTINE_MIN_RUNS_24H = 12;

/** Minimum failed polls over the last 24h for permanent HTTP 404/410/DNS dead endpoints. */
export const DEAD_ENDPOINT_MIN_RUNS_24H = 6;

/** The poller's failure backoff: the multiplier tops out here, and the stretched interval at the cap. */
export const MAX_BACKOFF_FACTOR = 8;
export const MAX_BACKOFF_INTERVAL_SEC = 6 * 3600;
/** The interval a failing source with no interval of its own backs off from. */
export const DEFAULT_ERROR_BASE_INTERVAL_SEC = 300;
/** The longest quiet sources are stretched to, whatever their base interval. */
export const QUIET_MAX_INTERVAL_SEC = 4 * 3600;

const DAY_MS = 86_400_000;

/** Answers that mean «the site refuses us», not «the site is down». */
const BLOCKED_ERROR = /HTTP\s+(?:401|403|429|451)\b|captcha|cloudflare|access\s+denied|forbidden|too\s+many\s+requests|FLOOD_WAIT|AUTH_KEY|SESSION_REVOKED/i;

/** Answers that mean the endpoint itself is gone or invalid (404, 410, NXDOMAIN), or a channel that stopped posting or has no preview. */
const DEAD_SOURCE_ERROR = /HTTP\s+(?:404|410)\b|ENOTFOUND|EAI_AGAIN|NXDOMAIN|ERR_INVALID_URL|no\s+longer\s+exists|Telegram channel (?:dead|has no public preview)/i;

export function sourceState(health: Pick<SourceHealth, 'source' | 'lastRun' | 'last24h' | 'failedInRow'>): SourceState {
  if (!health.source.enabled) return 'disabled';
  if (!health.lastRun) return 'waiting';
  const failed = health.failedInRow ?? (health.lastRun.error ? 1 : 0);
  if (failed > 0) {
    if (health.lastRun.error && BLOCKED_ERROR.test(health.lastRun.error)) return 'blocked';
    return failed >= BROKEN_AFTER ? 'error' : 'unstable';
  }
  if (health.last24h.runs > 0 && health.last24h.found === 0) return 'empty';
  return 'ok';
}

/** Failed runs at the head of a newest-first list of runs, up to BROKEN_AFTER. */
export function countFailedInRow(runs: Array<{ error?: string }>): number {
  let failed = 0;
  for (const run of runs.slice(0, BROKEN_AFTER)) {
    if (!run.error) break;
    failed += 1;
  }
  return failed;
}

/**
 * Adaptive polling backoff multiplier for unstable, blocked, or broken sources.
 * Healthy sources return 1; failing sources back off (2x, 3x, 4x, 8x) so the poller
 * does not hammer dead or rate-limiting servers.
 */
export function pollBackoffFactor(health?: Pick<SourceHealth, 'failedInRow' | 'lastRun' | 'last24h'>): number {
  if (!health) return 1;
  const failed = health.failedInRow ?? (health.lastRun?.error ? 1 : 0);
  if (failed <= 0) return 1;
  if (failed === 1) return 2;
  if (failed === 2) return 3;
  if (health.last24h.runs >= DEAD_ENDPOINT_MIN_RUNS_24H && health.last24h.errors === health.last24h.runs) {
    return MAX_BACKOFF_FACTOR;
  }
  return 4;
}

/**
 * Poll backoff multiplier for a source that answers but inserts nothing: six empty polls
 * start stretching the interval, then every further threshold doubles it up to 16×.
 */
export function quietBackoffFactor(emptyPollsInRow: number): number {
  if (emptyPollsInRow < 6) return 1;
  if (emptyPollsInRow < 15) return 2;
  if (emptyPollsInRow < 30) return 4;
  if (emptyPollsInRow < 60) return 8;
  return 16;
}

/**
 * How many polls a source that fails all day is sure to make in 24 hours, once the backoff
 * has stretched its interval as far as it goes (less one for where the window falls).
 */
export function failingRunsPerDay(baseIntervalSec: number): number {
  const stretched = Math.min((baseIntervalSec || DEFAULT_ERROR_BASE_INTERVAL_SEC) * MAX_BACKOFF_FACTOR, MAX_BACKOFF_INTERVAL_SEC);
  return Math.floor(DAY_MS / 1000 / stretched) - 1;
}

/**
 * Decides whether a source should be automatically disabled (quarantined) because it has been
 * continuously failing with 0 leads found over the last 24h.
 *
 * The run minimums assume a source polled every few minutes. The backoff stretches a failing
 * source's interval up to 8× (at most six hours), so a source polled every 15 minutes or
 * slower could never make 12 polls a day while failing, and was never quarantined. With its
 * base interval known, the minimum is scaled to the polls it is sure to make in a day of
 * failures (never under BROKEN_AFTER). That lower bar applies only to a source older than a
 * day: every poll of the last 24 hours must have failed, so a healthy-but-slow source, or one
 * that broke a few hours ago, still has its good runs in the window and is never caught.
 */
export function shouldQuarantineSource(
  health: Pick<SourceHealth, 'source' | 'failedInRow' | 'lastRun' | 'last24h'>,
  options: { baseIntervalSec?: number; now?: Date } = {},
): { quarantine: boolean; reason?: string } {
  if (!health.source.enabled) return { quarantine: false };
  if (health.source.config?.hygieneExempt === true) return { quarantine: false };
  const failed = health.failedInRow ?? (health.lastRun?.error ? 1 : 0);
  if (failed < BROKEN_AFTER) return { quarantine: false };
  // The shared proxy is down: every proxied source fails the same way, and none is broken.
  if (/^Proxy unavailable:/i.test(health.lastRun?.error ?? '')) return { quarantine: false };

  const err = health.lastRun?.error ?? '';
  const allFailed24h = health.last24h.runs > 0 && health.last24h.errors === health.last24h.runs && health.last24h.found === 0;

  let deadMin = DEAD_ENDPOINT_MIN_RUNS_24H;
  let chronicMin = QUARANTINE_MIN_RUNS_24H;
  const createdAt = Date.parse(health.source.createdAt ?? '');
  const dayOld = Number.isFinite(createdAt) && (options.now ?? new Date()).getTime() - createdAt >= DAY_MS;
  if (options.baseIntervalSec !== undefined && dayOld) {
    const sure = Math.max(BROKEN_AFTER, failingRunsPerDay(options.baseIntervalSec));
    deadMin = Math.min(deadMin, sure);
    chronicMin = Math.min(chronicMin, sure);
  }

  if (allFailed24h && DEAD_SOURCE_ERROR.test(err) && health.last24h.runs >= deadMin) {
    return { quarantine: true, reason: `dead_endpoint: ${err.slice(0, 120)}` };
  }
  if (allFailed24h && health.last24h.runs >= chronicMin) {
    return { quarantine: true, reason: `chronic_failure_24h (${health.last24h.errors}/${health.last24h.runs} failed): ${err.slice(0, 120)}` };
  }
  return { quarantine: false };
}

export interface SourceHygieneSummary {
  checked: number;
  backedOff: Array<{ sourceId: string; title: string; factor: number; state: SourceState }>;
  autoDisabled: Array<{ sourceId: string; title: string; reason: string }>;
}

/**
 * Evaluates all sources' health and automatically disables chronically dead sources
 * while reporting sources currently under adaptive backoff.
 */
export async function runSourceHygiene(store: Store, now = new Date()): Promise<SourceHygieneSummary> {
  const healthList = await store.getSourceHealth();
  const backedOff: SourceHygieneSummary['backedOff'] = [];
  const autoDisabled: SourceHygieneSummary['autoDisabled'] = [];

  for (const h of healthList) {
    if (!h.source.enabled) continue;
    // No adapter registry here: the source's own interval, when it sets one.
    const q = shouldQuarantineSource(h, { baseIntervalSec: Number(h.source.config.intervalSec) || undefined, now });
    if (q.quarantine && q.reason) {
      await store.updateSource(h.source.id, {
        enabled: false,
        config: {
          ...h.source.config,
          autoDisabledAt: now.toISOString(),
          autoDisableReason: q.reason,
        },
      });
      autoDisabled.push({ sourceId: h.source.id, title: h.source.title, reason: q.reason });
      continue;
    }
    const factor = pollBackoffFactor(h);
    if (factor > 1) {
      backedOff.push({
        sourceId: h.source.id,
        title: h.source.title,
        factor,
        state: sourceState(h),
      });
    }
  }

  return {
    checked: healthList.length,
    backedOff,
    autoDisabled,
  };
}

/** One window of a source's poll flow: how many polls, how many failed, how many new posts. */
export interface SourceFlowWindow {
  runs: number;
  errors: number;
  inserted: number;
}

/** A source's flow over the last `days` (recent) and the `days` before them (previous). */
export interface SourceFlowStats {
  sourceId: string;
  title: string;
  enabled: boolean;
  recent: SourceFlowWindow;
  previous: SourceFlowWindow;
}

export interface SilentDrop {
  sourceId: string;
  title: string;
  inserted: number;
  previousInserted: number;
  ratio: number;
}

/**
 * A source that still answers but stopped bringing posts: the hh-1C case, where a feed URL
 * drifted to a generic firehose and dedup absorbed everything, so inserts collapsed while
 * polls stayed green. Errors are a different story (quarantine handles them); here the polls
 * must be alive (few failures) and the previous window must have carried real volume, so a
 * small or seasonal source is not cried wolf over. Only enabled sources count.
 */
export function detectSilentDrops(
  stats: SourceFlowStats[],
  opts: { minPrevious?: number; ratio?: number; minRuns?: number } = {},
): SilentDrop[] {
  const minPrevious = opts.minPrevious ?? 100;
  const ratio = opts.ratio ?? 0.2;
  const minRuns = opts.minRuns ?? 10;
  const drops: SilentDrop[] = [];
  for (const s of stats) {
    if (!s.enabled) continue;
    if (s.previous.inserted < minPrevious) continue;
    if (s.recent.runs < minRuns) continue;
    if (s.recent.errors > s.recent.runs * 0.2) continue;
    if (s.recent.inserted < ratio * s.previous.inserted) {
      drops.push({
        sourceId: s.sourceId,
        title: s.title,
        inserted: s.recent.inserted,
        previousInserted: s.previous.inserted,
        ratio: s.recent.inserted / s.previous.inserted,
      });
    }
  }
  return drops.sort((a, b) => a.ratio - b.ratio);
}

/** A source that brought nothing for the whole window: the /research index counts that silence as zero. */
export interface ZeroFlowSource {
  sourceId: string;
  title: string;
  lastSuccessAt?: string;
}

/**
 * Sources that are still polled but inserted nothing over the last `hours`. A disabled source is
 * not called silent: it is switched off on purpose, and the quarantine already handles the
 * sources it takes out. Read-only: it takes whatever the caller gathered and answers with a list.
 */
export function zeroFlowSources(
  healthList: Array<Pick<SourceHealth, 'source' | 'lastRun' | 'last24h'>>,
  hours = 48,
): ZeroFlowSource[] {
  const windowHours = Number.isFinite(hours) && hours > 0 ? hours : 48;
  const zero: ZeroFlowSource[] = [];
  for (const h of healthList) {
    if (!h.source.enabled) continue;
    const runs = h.last24h.runs;
    const recent = runs * 24 <= windowHours ? runs : Math.round((runs * windowHours) / 24);
    if (h.last24h.inserted > 0) continue;
    if (recent === 0) continue;
    zero.push({ sourceId: h.source.id, title: h.source.title, lastSuccessAt: h.lastRun?.finishedAt ?? h.lastRun?.startedAt });
  }
  return zero;
}

/**
 * Runs the silent-drop check and surfaces it: a warning per source, a degraded service entry
 * the admin sees on /health, and one Telegram notice per day. Recording «ok» when nothing
 * dropped clears a previous degraded entry. A store without getFlowStats is skipped.
 */
export async function reportSilentDrops(
  store: Store,
  services: ServiceMonitor | undefined,
  logger: Logger,
  opts: { days?: number; ratio?: number; minPrevious?: number } = {},
): Promise<SilentDrop[]> {
  if (!store.getFlowStats) return [];
  const stats = await store.getFlowStats(opts.days ?? 7);
  const drops = detectSilentDrops(stats, opts);
  if (drops.length === 0) {
    services?.record('source-flow', 'Поток источников', 'ok');
    return drops;
  }
  for (const d of drops) {
    logger.warn('source flow silently dropped', {
      sourceId: d.sourceId,
      title: d.title,
      inserted: d.inserted,
      previousInserted: d.previousInserted,
      ratio: Number(d.ratio.toFixed(2)),
    });
  }
  const summary = `${drops.length} источник(ов) тихо просели: ${drops
    .slice(0, 5)
    .map((d) => `${d.title} (${d.previousInserted}→${d.inserted})`)
    .join('; ')}`;
  services?.record('source-flow', 'Поток источников', 'degraded', { error: summary });
  await services?.notify(
    'source-flow',
    `[openradar] Тихая просадка потока.\n${summary}\nОпросы живы, но новых постов почти нет — проверьте URL и выдачу источников.`,
  );
  return drops;
}
