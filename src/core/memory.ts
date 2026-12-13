/**
 * What the process looks like from the inside: heap against its limit, and how long timers
 * waited behind other work. On production the app twice ran out of heap after half a day and
 * nothing said so until the crash; now both figures are in the log every ten minutes and in
 * /health, and a heap close to its limit warns before it gets there.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import type { Logger } from './types.ts';
import type { ServiceMonitor } from './services.ts';

const mb = (bytes: number): number => Math.round(bytes / 1048576);

/** Heap figures in megabytes. `heapLimitMb` is where V8 gives up with «heap out of memory». */
export function memoryStats(): { rssMb: number; heapUsedMb: number; heapTotalMb: number; heapLimitMb: number; externalMb: number } {
  const usage = process.memoryUsage();
  return {
    rssMb: mb(usage.rss),
    heapUsedMb: mb(usage.heapUsed),
    heapTotalMb: mb(usage.heapTotal),
    heapLimitMb: mb(getHeapStatistics().heap_size_limit),
    externalMb: mb(usage.external),
  };
}

/** Share of the heap limit in use: 0.9 means ten percent is left before the process dies. */
export function heapPressure(): number {
  const stats = memoryStats();
  return stats.heapLimitMb > 0 ? stats.heapUsedMb / stats.heapLimitMb : 0;
}

const histogram = monitorEventLoopDelay({ resolution: 20 });
histogram.enable();

/** Event-loop delay since the last reset, in milliseconds: how long a timer waited behind other work. */
export function eventLoopLag(): { p50Ms: number; p99Ms: number; maxMs: number } {
  return {
    p50Ms: Math.round(histogram.percentile(50) / 1e6),
    p99Ms: Math.round(histogram.percentile(99) / 1e6),
    maxMs: Math.round(histogram.max / 1e6),
  };
}

/**
 * The event loop standing still for seconds: everything in flight times out the moment the
 * loop runs again, and that is no word about the far end. The proxy's circuit breaker asks
 * before it counts a failure.
 */
export const FREEZE_MS = 2000;
/** A failure this close after a freeze was the freeze's doing, not the network's. */
export const FREEZE_GRACE_MS = 30_000;

export function createFreezeWatch(options: { freezeMs?: number; graceMs?: number; now?: () => number } = {}) {
  const freezeMs = options.freezeMs ?? FREEZE_MS;
  const graceMs = options.graceMs ?? FREEZE_GRACE_MS;
  const now = options.now ?? Date.now;
  let lastTick = 0;
  let freezeEndedAt = 0;
  return {
    /** On a timer: notes a standstill since the call before it. */
    tick(): void {
      const at = now();
      if (lastTick && at - lastTick >= freezeMs) freezeEndedAt = at;
      lastTick = at;
    },
    /** Whether the loop stood still shortly before `at`. */
    frozeJustBefore(at: number = now()): boolean {
      return at - freezeEndedAt < graceMs;
    },
  };
}

const freezeWatch = createFreezeWatch();
// Twice a second, so that the first turn of the loop after a standstill sees it.
setInterval(() => freezeWatch.tick(), 500).unref?.();

/** True when the event loop stood still within the last half minute. */
export function frozeJustNow(at?: number): boolean {
  return freezeWatch.frozeJustBefore(at);
}

export const MEMORY_LOG_INTERVAL_MS = 10 * 60_000;
/** Above this share of the heap limit the operator hears about it, once per cooldown. */
export const HEAP_WARN_PRESSURE = 0.85;

/**
 * Logs memory and event-loop lag every `intervalMs` and warns when the heap nears its limit.
 * The timer never keeps the process alive.
 */
export function startMemoryWatch(
  logger: Logger,
  options: { intervalMs?: number; services?: ServiceMonitor; warnPressure?: number } = {},
): void {
  const intervalMs = options.intervalMs ?? MEMORY_LOG_INTERVAL_MS;
  const warnPressure = options.warnPressure ?? HEAP_WARN_PRESSURE;
  let lastWarnAt = 0;
  const timer = setInterval(() => {
    const stats = memoryStats();
    const lag = eventLoopLag();
    histogram.reset();
    const pressure = stats.heapLimitMb > 0 ? stats.heapUsedMb / stats.heapLimitMb : 0;
    logger.info('memory', { ...stats, heapPressure: Number(pressure.toFixed(2)), ...lag });
    if (pressure >= warnPressure && Date.now() - lastWarnAt >= 6 * 60 * 60_000) {
      lastWarnAt = Date.now();
      const message = `[openradar] Куча занята на ${Math.round(pressure * 100)}% (${stats.heapUsedMb} из ${stats.heapLimitMb} МБ), RSS ${stats.rssMb} МБ. Без перезапуска процесс упадёт.`;
      logger.warn('heap near its limit', { heapUsedMb: stats.heapUsedMb, heapLimitMb: stats.heapLimitMb, uptimeSec: Math.round(process.uptime()) });
      void options.services?.notify('heap', message, 6 * 60 * 60_000).catch(() => {});
    }
  }, intervalMs);
  timer.unref?.();
}
