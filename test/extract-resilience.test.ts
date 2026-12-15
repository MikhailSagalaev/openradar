import { describe, expect, it } from 'vitest';
import { MODEL_EXTRACT_VERSION, runModelExtraction } from '../src/research/model.ts';
import { makeTestRuntime } from './helpers.ts';

const facts = { isPost: true, confidence: 0.9, role: 'bots', payMin: 15000, payMax: 15000, currency: 'RUB', period: 'project' };
const okBody = (model?: string) =>
  JSON.stringify({ ...(model ? { model } : {}), choices: [{ message: { content: JSON.stringify(facts) } }] });

function captureLogger(): { logger: never; warnings: Array<{ message: string; meta?: unknown }> } {
  const warnings: Array<{ message: string; meta?: unknown }> = [];
  const logger = {
    info() {},
    debug() {},
    error() {},
    warn(message: string, meta?: unknown) {
      warnings.push({ message, meta });
    },
    child() {
      return logger;
    },
  };
  return { logger: logger as never, warnings };
}

function envWith(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    RADAR_EXTRACT_ENABLED: true,
    OPENAI_API_KEY: 'test-key',
    OPENAI_BASE_URL: 'https://llm.test/v1',
    RADAR_EXTRACT_MODEL: 'primary-model',
    ...extra,
  };
}

async function withLead(extra: Record<string, unknown> = {}) {
  const runtime = makeTestRuntime(envWith(extra) as never);
  const source = await runtime.store.createSource({ kind: 'telegram', title: 'tg', config: { channel: 'jobs' } });
  await runtime.store.insertLead({
    id: 'm1',
    sourceId: source.id,
    type: 'gig',
    title: 'Нужен бот',
    text: 'Бот для записи клиентов, плачу 15 тысяч',
    fingerprint: 'fm1',
    titleKey: 'km1',
    status: 'new',
    score: 50,
    reasons: [],
    skills: [],
    createdAt: new Date().toISOString(),
  } as never);
  return runtime;
}

describe('model provenance and transient failures', () => {
  it('saves the model reported by the provider and warns when it differs from the request', async () => {
    const runtime = await withLead();
    const { logger, warnings } = captureLogger();
    const models: string[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      models.push((JSON.parse(String(init?.body)) as { model: string }).model);
      return new Response(okBody('cheaperinference/muse-ember-1.1'), { status: 200 });
    }) as typeof fetch;

    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl }, { limit: 10, pauseMs: 0 });
    expect(summary).toMatchObject({ asked: 1, saved: 1, failed: 0 });
    expect(models).toEqual(['primary-model']);
    const stored = (await runtime.store.getLead('m1'))!.metadata as { model?: { model?: string; v?: number } };
    expect(stored.model?.model).toBe('cheaperinference/muse-ember-1.1');
    expect(stored.model?.v).toBe(MODEL_EXTRACT_VERSION);
    expect(warnings.some((w) => w.message.includes('substituted model'))).toBe(true);
    await runtime.store.close();
  });

  it('keeps the provider-reported model on the batched path too', async () => {
    const runtime = await withLead({ RADAR_EXTRACT_BATCH: 2 });
    const { logger, warnings } = captureLogger();
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ model: 'batch-actual', choices: [{ message: { content: JSON.stringify({ results: [facts] }) } }] }),
        { status: 200 },
      )) as typeof fetch;

    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl }, { limit: 10, pauseMs: 0 });
    expect(summary).toMatchObject({ asked: 1, saved: 1, failed: 0 });
    const stored = (await runtime.store.getLead('m1'))!.metadata as { model?: { model?: string } };
    expect(stored.model?.model).toBe('batch-actual');
    expect(warnings.some((w) => w.message.includes('substituted model'))).toBe(true);
    await runtime.store.close();
  });

  it('falls back to the next model id when the primary throws a timeout/network error', async () => {
    const runtime = await withLead({ RADAR_EXTRACT_FALLBACK_MODEL: 'fallback-model' });
    const { logger } = captureLogger();
    const models: string[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const model = (JSON.parse(String(init?.body)) as { model: string }).model;
      models.push(model);
      if (model === 'primary-model') throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
      return new Response(okBody('fallback-actual'), { status: 200 });
    }) as typeof fetch;

    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl }, { limit: 10, pauseMs: 0 });
    expect(summary).toMatchObject({ asked: 1, saved: 1, failed: 0 });
    expect(models).toEqual(['primary-model', 'fallback-model']);
    const stored = (await runtime.store.getLead('m1'))!.metadata as { model?: { model?: string } };
    expect(stored.model?.model).toBe('fallback-actual');
    await runtime.store.close();
  });

  it('falls back to the next model id when the primary answers HTTP 5xx', async () => {
    const runtime = await withLead({ RADAR_EXTRACT_FALLBACK_MODEL: 'fallback-model' });
    const { logger } = captureLogger();
    const models: string[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const model = (JSON.parse(String(init?.body)) as { model: string }).model;
      models.push(model);
      if (model === 'primary-model') return new Response('bad gateway', { status: 502 });
      return new Response(okBody(), { status: 200 });
    }) as typeof fetch;

    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl }, { limit: 10, pauseMs: 0 });
    expect(summary).toMatchObject({ asked: 1, saved: 1, failed: 0 });
    expect(models).toEqual(['primary-model', 'fallback-model']);
    const stored = (await runtime.store.getLead('m1'))!.metadata as { model?: { model?: string } };
    expect(stored.model?.model).toBe('fallback-model');
    await runtime.store.close();
  });

  it('leaves a post queued on a transient failure instead of marking it failed', async () => {
    const runtime = await withLead();
    const { logger } = captureLogger();
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;

    const first = await runModelExtraction({ ...runtime, logger, fetchImpl }, { limit: 10, pauseMs: 0 });
    expect(first).toMatchObject({ asked: 1, saved: 0, failed: 0 });
    const metadata = (await runtime.store.getLead('m1'))!.metadata as { model?: unknown } | undefined;
    expect((metadata?.model as { failed?: boolean } | undefined)?.failed).toBeUndefined();

    const second = await runModelExtraction({ ...runtime, logger, fetchImpl }, { limit: 10, pauseMs: 0 });
    expect(second.asked).toBe(1);
    await runtime.store.close();
  });

  it('treats HTTP 5xx as transient, not as a permanent failure', async () => {
    const runtime = await withLead();
    const { logger } = captureLogger();
    const fetchImpl = (async () => new Response('bad gateway', { status: 502 })) as typeof fetch;

    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl }, { limit: 10, pauseMs: 0 });
    expect(summary).toMatchObject({ asked: 1, saved: 0, failed: 0 });
    const metadata = (await runtime.store.getLead('m1'))!.metadata as { model?: unknown } | undefined;
    expect((metadata?.model as { failed?: boolean } | undefined)?.failed).toBeUndefined();
    await runtime.store.close();
  });

  it('marks a post failed on HTTP 200 with unusable JSON', async () => {
    const runtime = await withLead();
    const { logger } = captureLogger();
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: 'sorry, I cannot help' } }] }), { status: 200 })) as typeof fetch;

    const summary = await runModelExtraction({ ...runtime, logger, fetchImpl }, { limit: 10, pauseMs: 0 });
    expect(summary).toMatchObject({ asked: 1, saved: 0, failed: 1 });
    const stored = (await runtime.store.getLead('m1'))!.metadata as { model?: { failed?: boolean } };
    expect(stored.model?.failed).toBe(true);
    const after = await runModelExtraction({ ...runtime, logger, fetchImpl }, { limit: 10, pauseMs: 0 });
    expect(after.asked).toBe(0);
    await runtime.store.close();
  });

  it('keeps 401 as a stop and 429 as a pause', async () => {
    const runtime401 = await withLead();
    const { logger } = captureLogger();
    const f401 = (async () => new Response('{}', { status: 401 })) as typeof fetch;
    const s401 = await runModelExtraction({ ...runtime401, logger, fetchImpl: f401 }, { limit: 10, pauseMs: 0 });
    expect(s401.stopped).toBe(401);
    expect(s401.saved).toBe(0);
    expect((await runtime401.store.getLead('m1'))!.metadata?.model).toBeUndefined();
    await runtime401.store.close();

    const runtime429 = await withLead();
    const f429 = (async () => new Response('{}', { status: 429, headers: { 'retry-after': '30' } })) as typeof fetch;
    const s429 = await runModelExtraction({ ...runtime429, logger, fetchImpl: f429 }, { limit: 10, pauseMs: 0 });
    expect(s429.stopped).toBeUndefined();
    expect(s429.pausedMs).toBe(30_000);
    expect(s429.saved).toBe(0);
    await runtime429.store.close();
  });
});
