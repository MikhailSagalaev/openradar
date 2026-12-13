import { describe, expect, it } from 'vitest';
import { PROBATIONS_PER_TICK, probationDueAt, pollAll, type PollDeps } from '../src/pipeline/poll.ts';
import type { SourceAdapter, SourceRecord } from '../src/core/types.ts';
import { createSourceRegistry } from '../src/sources/index.ts';
import { makeTestRuntime } from './helpers.ts';

/**
 * The hygiene check switches a source off and, before this, nothing ever switched it back:
 * hh.ru answered 502 for a day, seventy-one of its feeds were switched off, and eleven days
 * after hh.ru recovered they were still off.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const QUARANTINE_REASON = 'chronic_failure_24h (6/6 failed): HTTP 502 for https://hh.ru/search/vacancy/rss?text=x';

function depsWith(poll: SourceAdapter['poll']): PollDeps {
  const runtime = makeTestRuntime();
  // Replaces the RSS adapter of the registry: what the trial poll does is the test's to decide.
  const sources = createSourceRegistry().register({ kind: 'rss', access: 'public', description: 'trial', risks: [], poll });
  return { ...runtime, sources, logger: runtime.logger, env: runtime.env, sinks: runtime.sinks } as PollDeps;
}

async function switchedOff(deps: PollDeps, config: Record<string, unknown> = {}): Promise<SourceRecord> {
  return deps.store.createSource({
    kind: 'rss', title: 'hh.ru feed', enabled: false,
    config: { url: 'https://hh.ru/search/vacancy/rss?text=x', autoDisableReason: QUARANTINE_REASON, autoDisabledAt: new Date(Date.now() - 2 * HOUR).toISOString(), ...config },
  });
}

describe('when a switched-off source is tried again', () => {
  it('is an hour after, doubling after each failed trial, a day at most', () => {
    const disabledAt = Date.parse('2026-11-20T10:00:00Z');
    expect(probationDueAt({ autoDisableReason: QUARANTINE_REASON, autoDisabledAt: new Date(disabledAt).toISOString() })).toBe(disabledAt + HOUR);
    expect(probationDueAt({ autoDisableReason: QUARANTINE_REASON, autoDisabledAt: new Date(disabledAt).toISOString(), autoDisableCheckedAt: new Date(disabledAt + HOUR).toISOString(), autoDisableChecks: 1 })).toBe(disabledAt + 3 * HOUR);
    expect(probationDueAt({ autoDisableReason: QUARANTINE_REASON, autoDisabledAt: new Date(disabledAt).toISOString(), autoDisableCheckedAt: new Date(disabledAt + HOUR).toISOString(), autoDisableChecks: 9 })).toBe(disabledAt + HOUR + DAY);
    // A dead endpoint is tried again like any other of the check's own reasons.
    expect(probationDueAt({ autoDisableReason: 'dead_endpoint: HTTP 404 for https://x.test/feed', autoDisabledAt: new Date(disabledAt).toISOString() })).toBe(disabledAt + HOUR);
  });

  it('is never for a source a person or a cleanup switched off', () => {
    const at = new Date().toISOString();
    expect(probationDueAt({ autoDisableReason: 'zero_leads_30d_remediation_2026-12-11', autoDisabledAt: at })).toBeUndefined();
    expect(probationDueAt({})).toBeUndefined();
    expect(probationDueAt({ autoDisableReason: QUARANTINE_REASON })).toBeUndefined();
  });
});

describe('trial polls in the poll loop', () => {
  it('a feed that still fails waits longer, and one that answers comes back on', async () => {
    let answers = false;
    const deps = depsWith(async () => {
      if (!answers) throw new Error('HTTP 502 for https://hh.ru/search/vacancy/rss?text=x');
      return [{ sourceId: '', title: 'Вакансия', text: 'Вакансия разработчика, 200 000 ₽, удалённо', url: 'https://hh.ru/vacancy/1' }];
    });
    const source = await switchedOff(deps);
    await pollAll(deps);
    let stored = (await deps.store.getSource(source.id))!;
    expect(stored.enabled).toBe(false);
    expect(stored.config.autoDisableChecks).toBe(1);
    expect(Date.now() - Date.parse(String(stored.config.autoDisableCheckedAt))).toBeLessThan(60_000);

    // Still failing when the second trial comes (two hours after the first): the next one is four hours away.
    answers = false;
    await deps.store.updateSource(source.id, { config: { ...stored.config, autoDisableCheckedAt: new Date(Date.now() - 2 * HOUR - 1000).toISOString() } });
    await pollAll(deps);
    stored = (await deps.store.getSource(source.id))!;
    expect(stored.enabled).toBe(false);
    expect(stored.config.autoDisableChecks).toBe(2);

    // hh.ru is back: the poll answers, and the feed returns with the hygiene marks gone.
    answers = true;
    await deps.store.updateSource(source.id, { config: { ...stored.config, autoDisableCheckedAt: new Date(Date.now() - 4 * HOUR - 1000).toISOString() } });
    const summaries = await pollAll(deps);
    stored = (await deps.store.getSource(source.id))!;
    expect(stored.enabled).toBe(true);
    expect(stored.config.autoDisableReason).toBeUndefined();
    expect(stored.config.autoDisabledAt).toBeUndefined();
    expect(stored.config.autoDisableCheckedAt).toBeUndefined();
    expect(stored.config.autoDisableChecks).toBeUndefined();
    expect(stored.config.revivedAt).toBeDefined();
    // What the trial poll found is kept.
    expect(summaries.find((s) => s.sourceId === source.id)?.inserted).toBe(1);
  });

  it('keeps a config changed while the trial poll ran', async () => {
    let deps!: PollDeps;
    let source!: SourceRecord;
    deps = depsWith(async () => {
      // The feed is edited while its trial poll is in flight.
      await deps.store.updateSource(source.id, { config: { ...(await deps.store.getSource(source.id))!.config, intervalSec: 900 } });
      return [];
    });
    source = await switchedOff(deps);
    await pollAll(deps);
    const stored = (await deps.store.getSource(source.id))!;
    expect(stored.enabled).toBe(true);
    expect(stored.config.intervalSec).toBe(900);
    expect(stored.config.autoDisableReason).toBeUndefined();
  });

  it('does not switch back on a source a person switched off during its trial poll', async () => {
    let deps!: PollDeps;
    let source!: SourceRecord;
    deps = depsWith(async () => {
      // What the toggle writes: off, and no reason of the check's left.
      const { config } = (await deps.store.getSource(source.id))!;
      await deps.store.updateSource(source.id, { enabled: false, config: { ...config, autoDisableReason: undefined, autoDisabledAt: undefined, autoDisableCheckedAt: undefined, autoDisableChecks: undefined } });
      return [];
    });
    source = await switchedOff(deps);
    await pollAll(deps);
    expect((await deps.store.getSource(source.id))!.enabled).toBe(false);
  });

  it('tries a few per tick, not a whole outage at once', async () => {
    let polls = 0;
    const deps = depsWith(async () => {
      polls++;
      throw new Error('HTTP 502');
    });
    for (let i = 0; i < PROBATIONS_PER_TICK + 2; i++) await switchedOff(deps);
    await pollAll(deps);
    expect(polls).toBe(PROBATIONS_PER_TICK);
    // The rest go with the next tick, and nothing more before the hour is up.
    await pollAll(deps);
    expect(polls).toBe(PROBATIONS_PER_TICK + 2);
    await pollAll(deps);
    expect(polls).toBe(PROBATIONS_PER_TICK + 2);
  });

  it('leaves a cleanup decision alone', async () => {
    let polls = 0;
    const deps = depsWith(async () => {
      polls++;
      return [];
    });
    await switchedOff(deps, { autoDisableReason: 'zero_leads_30d_remediation_2026-12-11', autoDisabledAt: new Date(Date.now() - 10 * DAY).toISOString() });
    await pollAll(deps);
    expect(polls).toBe(0);
  });
});

describe('a source config patch', () => {
  it('removes a key named with undefined and keeps the rest, on either store', async () => {
    // The in-memory store replaces the config and the Postgres store merges it; until the merge
    // learned this, a revived source kept the reason it was switched off for.
    const { store } = makeTestRuntime();
    const source = await store.createSource({ kind: 'rss', title: 'Feed', config: { url: 'https://example.com/rss', lastPostId: 7 } });
    await store.updateSource(source.id, { config: { ...source.config, lastPostId: undefined } });
    const stored = (await store.getSource(source.id))!;
    expect(stored.config.lastPostId).toBeUndefined();
    expect(stored.config.url).toBe('https://example.com/rss');
  });

  it('merges a config that names a part and keeps the rest, on either store', async () => {
    // The admin API sends the part that changed: the Telegram cursor is not one of them.
    const { store } = makeTestRuntime();
    const source = await store.createSource({ kind: 'telegram', title: 'Channel', config: { channel: 'jobs', lastPostId: 7 } });
    await store.updateSource(source.id, { config: { intervalSec: 600 } });
    expect((await store.getSource(source.id))!.config).toEqual({ channel: 'jobs', lastPostId: 7, intervalSec: 600 });
  });
});
