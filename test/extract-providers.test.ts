import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config.ts';
import { extractionEnabled, runModelExtraction } from '../src/research/model.ts';
import { extractProviders, newExtractProviders } from '../src/research/providers.ts';
import { makeTestRuntime, testEnv } from './helpers.ts';

const facts = { isPost: true, confidence: 0.9, role: 'bots', payMin: 15000, payMax: 15000, currency: 'RUB', period: 'project' };
const okBody = JSON.stringify({ choices: [{ message: { content: JSON.stringify(facts) } }] });
const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } } as never;

const dead = { baseUrl: 'https://dead.test/v1', apiKey: 'dk', model: 'dead-model' };
const live = { baseUrl: 'https://live.test/v1', apiKey: 'lk', model: 'live-model' };

// loadEnv merges overrides after schema parsing, so tests pass the parsed shape (an array).
function envWith(providers: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { RADAR_EXTRACT_ENABLED: true, RADAR_EXTRACT_PROVIDERS: providers, ...extra };
}

async function withLead(envOver: Record<string, unknown>, id = 'm1') {
  const runtime = makeTestRuntime(envOver as never);
  const source = await runtime.store.createSource({ kind: 'telegram', title: 'tg', config: { channel: 'jobs' } });
  await runtime.store.insertLead({
    id, sourceId: source.id, type: 'gig', title: 'Нужен бот', text: 'Бот для записи клиентов, плачу 15 тысяч',
    fingerprint: `f${id}`, titleKey: `k${id}`, status: 'new', score: 50, reasons: [], skills: [], createdAt: new Date().toISOString(),
  } as never);
  return runtime;
}

/** Routes by URL: dead endpoints answer with the given status, live ones return facts. */
function fetchByHost(deadStatus: Map<string, number>) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    calls.push(url);
    for (const [host, status] of deadStatus) if (url.startsWith(host)) return new Response('{}', { status });
    return new Response(okBody, { status: 200 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe('the provider list', () => {
  it('puts the JSON pool first and appends the legacy provider once', () => {
    const env = testEnv(envWith([live], { OPENAI_API_KEY: 'legacy', OPENAI_BASE_URL: 'https://legacy.test/v1', OPENAI_MODEL: 'lm', RADAR_EXTRACT_FALLBACK_MODEL: 'lf' }) as never);
    expect(extractProviders(env)).toEqual([
      live,
      { baseUrl: 'https://legacy.test/v1', apiKey: 'legacy', model: 'lm', fallbackModel: 'lf' },
    ]);
  });

  it('does not duplicate the legacy endpoint already in the pool', () => {
    const env = testEnv(envWith([{ ...live }], { OPENAI_API_KEY: 'lk', OPENAI_BASE_URL: 'https://live.test/v1' }) as never);
    expect(extractProviders(env)).toHaveLength(1);
  });

  it('is empty for gigachat and without any key', () => {
    expect(extractProviders(testEnv({ RADAR_EXTRACT_PROVIDER: 'gigachat', GIGACHAT_AUTH_KEY: 'k', ...envWith([live]) } as never))).toEqual([]);
    expect(extractProviders(testEnv())).toEqual([]);
  });

  it('parses the JSON env and rejects malformed values at config load', () => {
    const prev = process.env.RADAR_EXTRACT_PROVIDERS;
    try {
      process.env.RADAR_EXTRACT_PROVIDERS = JSON.stringify([live]);
      expect(loadEnv().RADAR_EXTRACT_PROVIDERS).toEqual([live]);
      process.env.RADAR_EXTRACT_PROVIDERS = 'not-json';
      expect(() => loadEnv()).toThrow();
      process.env.RADAR_EXTRACT_PROVIDERS = '[{"baseUrl":"nope"}]';
      expect(() => loadEnv()).toThrow();
    } finally {
      if (prev === undefined) delete process.env.RADAR_EXTRACT_PROVIDERS;
      else process.env.RADAR_EXTRACT_PROVIDERS = prev;
    }
  });

  it('enables extraction with only the pool configured', () => {
    expect(extractionEnabled(testEnv(envWith([live]) as never))).toBe(true);
    expect(extractionEnabled(testEnv({ RADAR_EXTRACT_ENABLED: true }))).toBe(false);
  });

  // The paid plan lapsed on production and answered 403 for days while the one fallback left
  // was a gone free model (404): nothing was extracted and every queued post was marked failed.
  it('keeps GigaChat as the last resort when its key is set', () => {
    const withKey = extractProviders(testEnv(envWith([dead, live], { GIGACHAT_AUTH_KEY: 'gk' }) as never));
    expect(withKey.slice(0, 2)).toEqual([dead, live]);
    expect(withKey[2]).toMatchObject({ apiKey: 'gk', model: 'GigaChat-2-Pro', gigachat: true });
    expect(extractProviders(testEnv(envWith([dead, live]) as never))).toHaveLength(2);
    expect(extractionEnabled(testEnv({ RADAR_EXTRACT_ENABLED: true, GIGACHAT_AUTH_KEY: 'gk' } as never))).toBe(true);
    expect(extractionEnabled(testEnv({ RADAR_EXTRACT_ENABLED: false, GIGACHAT_AUTH_KEY: 'gk' } as never))).toBe(false);
  });
});

describe('the provider pool', () => {
  it('parks a dead provider until the cooldown passes', () => {
    let at = 1_000_000;
    const env = testEnv(envWith([dead, live], { RADAR_EXTRACT_PROVIDER_COOLDOWN_MIN: 10 }) as never);
    const pool = newExtractProviders(env, () => at);
    expect(pool.current()).toEqual(dead);
    pool.park(dead, 402);
    expect(pool.current()).toEqual(live);
    pool.park(live, 401);
    expect(pool.current()).toBeUndefined();
    expect(pool.parkedStatus()).toBe(401);
    expect(pool.parkedCount()).toBe(2);
    at += 10 * 60_000;
    expect(pool.current()).toEqual(dead);
    expect(pool.parkedCount()).toBe(0);
  });

  it('pauses a rate-limited provider and reports the nearest retry', () => {
    let at = 1_000_000;
    const env = testEnv(envWith([dead, live]) as never);
    const pool = newExtractProviders(env, () => at);
    pool.pause(dead, 30_000);
    expect(pool.current()).toEqual(live);
    expect(pool.rateLimitWaitMs()).toBe(30_000);
    pool.pause(live, 10_000);
    expect(pool.current()).toBeUndefined();
    expect(pool.rateLimitWaitMs()).toBe(10_000);
    at += 10_000;
    expect(pool.current()).toEqual(live);
    expect(pool.rateLimitWaitMs()).toBe(20_000);
    at += 20_000;
    expect(pool.current()).toEqual(dead);
    expect(pool.rateLimitWaitMs()).toBeUndefined();
  });
});

describe('rotating providers in a batch', () => {
  it('a dead endpoint hands the same post to the next one', async () => {
    const runtime = await withLead(envWith([dead, live]));
    const { calls, fetchImpl } = fetchByHost(new Map([['https://dead.test', 402]]));
    const providers = newExtractProviders(runtime.env);
    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(summary).toMatchObject({ asked: 1, saved: 1, failed: 0 });
    expect(summary.stopped).toBeUndefined();
    expect(calls[0]).toBe('https://dead.test/v1/chat/completions');
    expect(calls[1]).toBe('https://live.test/v1/chat/completions');
    // The stored facts name the model that actually answered.
    const stored = (await runtime.store.getLead('m1'))!.metadata as { model?: { model?: string } };
    expect(stored.model?.model).toBe('live-model');
    // Next round: the dead endpoint stays parked, only the live one is called.
    await runtime.store.insertLead({
      id: 'm2', sourceId: (await runtime.store.listSources())[0]!.id, type: 'gig', title: 'Нужен сайт', text: 'Лендинг, бюджет 20 тысяч',
      fingerprint: 'fm2', titleKey: 'km2', status: 'new', score: 50, reasons: [], skills: [], createdAt: new Date().toISOString(),
    } as never);
    calls.length = 0;
    const second = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(second.saved).toBe(1);
    expect(calls).toEqual(['https://live.test/v1/chat/completions']);
  });

  it('stops with the parking status when every endpoint is dead, without extra calls', async () => {
    const runtime = await withLead(envWith([dead, live]));
    const { calls, fetchImpl } = fetchByHost(new Map([['https://dead.test', 402], ['https://live.test', 401]]));
    const providers = newExtractProviders(runtime.env);
    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(summary.stopped).toBe(401);
    calls.length = 0;
    const again = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(again.stopped).toBe(401);
    expect(calls.length).toBe(0);
  });

  it('a rate-limited endpoint pauses for a while and hands the post to the next', async () => {
    const runtime = await withLead(envWith([dead, live]));
    const { calls, fetchImpl } = fetchByHost(new Map([['https://dead.test', 429]]));
    const providers = newExtractProviders(runtime.env);
    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(summary).toMatchObject({ asked: 1, saved: 1, failed: 0 });
    expect(summary.pausedMs).toBeUndefined();
    expect(calls).toEqual(['https://dead.test/v1/chat/completions', 'https://live.test/v1/chat/completions']);
    await runtime.store.insertLead({
      id: 'm2', sourceId: (await runtime.store.listSources())[0]!.id, type: 'gig', title: 'Нужен сайт', text: 'Лендинг, бюджет 20 тысяч',
      fingerprint: 'fm2', titleKey: 'km2', status: 'new', score: 50, reasons: [], skills: [], createdAt: new Date().toISOString(),
    } as never);
    calls.length = 0;
    const second = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(second.saved).toBe(1);
    expect(calls).toEqual(['https://live.test/v1/chat/completions']);
  });

  it('pauses for the shortest wait when every endpoint is rate-limited', async () => {
    const runtime = await withLead(envWith([dead, live]));
    const { calls, fetchImpl } = fetchByHost(new Map([['https://dead.test', 429], ['https://live.test', 429]]));
    const providers = newExtractProviders(runtime.env);
    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(summary.stopped).toBeUndefined();
    expect(summary.pausedMs).toBeGreaterThan(0);
    expect(calls).toHaveLength(2);
    calls.length = 0;
    const second = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(second.pausedMs).toBeGreaterThan(0);
    expect(calls).toHaveLength(0);
  });

  it('a 429 pauses the batch but does not park the endpoint', async () => {
    const runtime = await withLead(envWith([live]));
    const { calls, fetchImpl } = fetchByHost(new Map([['https://live.test', 429]]));
    const providers = newExtractProviders(runtime.env);
    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(summary.stopped).toBeUndefined();
    expect(summary.pausedMs).toBeGreaterThanOrEqual(0);
    const before = calls.length;
    await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(calls.length).toBeGreaterThan(before);
  });

  it('records the cascade fallback model when the primary returns nothing usable', async () => {
    const runtime = await withLead(envWith([{ ...live, fallbackModel: 'live-fallback' }]));
    const calls: string[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      calls.push(body.model);
      if (body.model === 'live-model') return new Response(JSON.stringify({ choices: [{ message: { content: 'not json' } }] }), { status: 200 });
      return new Response(okBody, { status: 200 });
    }) as typeof fetch;
    const providers = newExtractProviders(runtime.env);
    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(summary.saved).toBe(1);
    expect(calls).toEqual(['live-model', 'live-fallback']);
    const stored = (await runtime.store.getLead('m1'))!.metadata as { model?: { model?: string } };
    expect(stored.model?.model).toBe('live-fallback');
  });

  // On production the paid plan lapsed (403) and the only fallback was a gone free model (404):
  // for days nothing was extracted, every queued post was marked failed, and /health stayed green.
  it('a lapsed plan and a gone model hand the post to GigaChat, and the reasons are kept', async () => {
    const runtime = await withLead(envWith([dead, live], { GIGACHAT_AUTH_KEY: 'gk' }));
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = input.toString();
      calls.push(new URL(url).host);
      if (url.startsWith('https://dead.test')) return new Response(JSON.stringify({ error: { message: 'Access to model denied.', code: 'AccessDenied.Unpurchased' } }), { status: 403 });
      if (url.startsWith('https://live.test')) return new Response(JSON.stringify({ error: { message: "The free promotion for 'gpt' is not available. Add credits." } }), { status: 404 });
      if (url.startsWith('https://ngw.devices.sberbank.ru')) return new Response(JSON.stringify({ access_token: 'tok', expires_at: Date.now() + 280_000 }), { status: 200 });
      return new Response(okBody, { status: 200 });
    }) as typeof fetch;
    const providers = newExtractProviders(runtime.env);
    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0, concurrency: 1 });
    expect(summary).toMatchObject({ asked: 1, saved: 1, failed: 0 });
    expect(summary.stopped).toBeUndefined();
    expect(calls).toEqual(['dead.test', 'live.test', 'ngw.devices.sberbank.ru:9443', 'gigachat.devices.sberbank.ru']);
    // The last park names what the endpoint said, not only the status.
    expect(providers.lastPark()).toMatchObject({ status: 404, reason: "The free promotion for 'gpt' is not available. Add credits." });
    expect(providers.parkedCount()).toBe(2);
    const stored = (await runtime.store.getLead('m1'))!.metadata as { model?: { model?: string } };
    expect(stored.model?.model).toBe('GigaChat-2-Pro');
  });

  it('an endpoint that does not answer marks no post failed', async () => {
    const runtime = await withLead(envWith([live]), 'm1');
    const source = (await runtime.store.listSources())[0]!;
    await runtime.store.insertLead({
      id: 'm2', sourceId: source.id, type: 'gig', title: 'Нужен сайт', text: 'Лендинг, бюджет 20 тысяч',
      fingerprint: 'fm2', titleKey: 'km2', status: 'new', score: 50, reasons: [], skills: [], createdAt: new Date().toISOString(),
    } as never);
    const { fetchImpl } = fetchByHost(new Map([['https://live.test', 503]]));
    const providers = newExtractProviders(runtime.env);
    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0, concurrency: 1 });
    // One miss moves on, the second in a row pauses the rest; neither is the post's fault.
    expect(summary).toMatchObject({ asked: 2, saved: 0, failed: 0, pausedMs: 5 * 60_000 });
    for (const id of ['m1', 'm2']) {
      const metadata = (await runtime.store.getLead(id))!.metadata as { model?: unknown } | undefined;
      expect(metadata?.model).toBeUndefined();
    }
  });

  it('the stop says what the last endpoint said', async () => {
    const runtime = await withLead(envWith([dead, live]));
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('https://dead.test')) return new Response(JSON.stringify({ error: { code: 'AccessDenied.Unpurchased' } }), { status: 403 });
      return new Response(JSON.stringify({ error: { message: 'Insufficient balance' } }), { status: 402 });
    }) as typeof fetch;
    const providers = newExtractProviders(runtime.env);
    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl, providers }, { limit: 10, pauseMs: 0 });
    expect(summary.stopped).toBe(402);
    expect(summary.stoppedReason).toBe('Insufficient balance');
  });
});