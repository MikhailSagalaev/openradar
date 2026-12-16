import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config.ts';
import { createLogger } from '../src/core/logger.ts';
import { runLiveXRay, XRayLiveCache } from '../src/core/xray.ts';
import { handleMcpRequest } from '../src/mcp/server.ts';
import {
  KeenableClient,
  KeenableError,
  verifyKeenableWebhookSignature,
} from '../src/net/keenable.ts';
import { runEnrichment } from '../src/pipeline/enrich.ts';
import { createRuntime } from '../src/runtime.ts';
import { createApp } from '../src/server/app.ts';
import { parseKeenableWebhookEvent } from '../src/sources/keenable-monitor.ts';
import { MemoryStore } from '../src/store/memory.ts';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function signWebhook(body: string, id: string, timestamp: number, secret: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const sig = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return `v1,${sig}`;
}

describe('Keenable client', () => {
  it('runs search, enforces daily credit cap, and resets on UTC day rollover', async () => {
    let nowMs = Date.UTC(2026, 11, 16, 23, 59, 0);
    let calls = 0;
    const fetchMock: typeof fetch = async (input, init) => {
      calls++;
      expect(String(input)).toBe('https://api.keenable.ai/v1/search');
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers['X-API-Key']).toBe('keen_test');
      return jsonResponse({
        query: 'test',
        results: [{ title: 'Result 1', url: 'https://example.com/1', snippet: 'hello' }],
      });
    };

    const client = new KeenableClient({
      apiKey: 'keen_test',
      dailyCredits: 2,
      fetchImpl: fetchMock,
      now: () => nowMs,
    });

    const r1 = await client.search('query one');
    const r2 = await client.search('query two');
    expect(r1.results).toHaveLength(1);
    expect(r2.results).toHaveLength(1);
    expect(calls).toBe(2);
    expect(client.canSpend(1)).toBe(false);

    await expect(client.search('query three')).rejects.toThrow(KeenableError);
    expect(calls).toBe(2);

    // Advance past UTC midnight: daily budget resets.
    nowMs = Date.UTC(2026, 11, 17, 0, 0, 5);
    expect(client.canSpend(1)).toBe(true);
    const r3 = await client.search('query next day');
    expect(r3.results).toHaveLength(1);
    expect(calls).toBe(3);
  });

  it('parks client on 402 insufficient_credits and honours 429 Retry-After', async () => {
    let nowMs = Date.UTC(2026, 11, 16, 10, 0, 0);
    const client402 = new KeenableClient({
      apiKey: 'keen_test',
      dailyCredits: 100,
      now: () => nowMs,
      fetchImpl: async () =>
        jsonResponse({ error: { code: 'insufficient_credits', message: 'out of credits' } }, 402),
    });

    await expect(client402.search('x')).rejects.toThrow(/out of credits/);
    expect(client402.canSpend(1)).toBe(false);
    expect(client402.stats().parkReason).toBe('insufficient_credits');

    const client429 = new KeenableClient({
      apiKey: 'keen_test',
      dailyCredits: 100,
      now: () => nowMs,
      fetchImpl: async () =>
        jsonResponse({ error: { code: 'rate_limit', message: 'slow down' } }, 429, { 'retry-after': '30' }),
    });

    await expect(client429.search('y')).rejects.toThrow(/slow down/);
    expect(client429.canSpend(1)).toBe(false);
    nowMs += 31_000;
    expect(client429.canSpend(1)).toBe(true);
  });

  it('chunks fetchPages into batches of 20 URLs', async () => {
    const batchSizes: number[] = [];
    const client = new KeenableClient({
      apiKey: 'keen_test',
      dailyCredits: 50,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { urls: string[] };
        batchSizes.push(body.urls.length);
        return jsonResponse({
          results: body.urls.map((u) => ({ url: u, title: 'Page', content: 'Markdown content' })),
        });
      },
    });

    const urls = Array.from({ length: 25 }, (_, i) => `https://example.com/job/${i}`);
    const pages = await client.fetchPages(urls);
    expect(batchSizes).toEqual([20, 5]);
    expect(pages).toHaveLength(25);
    expect(client.stats().creditsUsed).toBe(25);
  });
});

describe('Standard Webhooks verification', () => {
  const secret = `whsec_${Buffer.from('super-secret-signing-key-32bytes').toString('base64')}`;

  it('accepts a valid v1 signature and supports space-separated rotation headers', () => {
    const nowSec = 1_765_876_000;
    const raw = JSON.stringify({ id: 'evt_1', type: 'monitor.delivered' });
    const sig = signWebhook(raw, 'evt_1', nowSec, secret);

    expect(
      verifyKeenableWebhookSignature(
        raw,
        { id: 'evt_1', timestamp: String(nowSec), signature: `v1,deadbeef ${sig}` },
        secret,
        nowSec * 1000 + 15_000,
      ),
    ).toEqual({ ok: true });
  });

  it('rejects tampered bodies, wrong secrets, and expired timestamps', () => {
    const nowSec = 1_765_876_000;
    const raw = JSON.stringify({ id: 'evt_1', type: 'monitor.delivered' });
    const sig = signWebhook(raw, 'evt_1', nowSec, secret);

    expect(
      verifyKeenableWebhookSignature(
        raw + ' ',
        { id: 'evt_1', timestamp: String(nowSec), signature: sig },
        secret,
        nowSec * 1000,
      ).ok,
    ).toBe(false);

    expect(
      verifyKeenableWebhookSignature(
        raw,
        { id: 'evt_1', timestamp: String(nowSec - 400), signature: sig },
        secret,
        nowSec * 1000,
      ),
    ).toEqual({ ok: false, reason: 'expired_timestamp' });

    const otherSecret = `whsec_${Buffer.from('wrong-secret-key').toString('base64')}`;
    expect(
      verifyKeenableWebhookSignature(
        raw,
        { id: 'evt_1', timestamp: String(nowSec), signature: sig },
        otherSecret,
        nowSec * 1000,
      ).ok,
    ).toBe(false);
  });
});

describe('Live X-Ray lookup', () => {
  it('degrades gracefully when Keenable is not configured', async () => {
    const res = await runLiveXRay({ company: 'Ozon', role: 'Senior Go Developer' });
    expect(res.cleanCompany).toBe('Ozon');
    expect(res.dorks.length).toBeGreaterThan(0);
    expect(res.live).toEqual({
      enabled: false,
      reason: 'keenable_not_configured',
      platformsQueried: [],
      hits: [],
    });
  });

  it('searches platforms, deduplicates URLs, and serves cached results without spending credits', async () => {
    let searchCalls = 0;
    const client = new KeenableClient({
      apiKey: 'keen_test',
      dailyCredits: 20,
      fetchImpl: async (_url, init) => {
        searchCalls++;
        const { query } = JSON.parse(String(init?.body)) as { query: string };
        if (query.includes('linkedin.com')) {
          return jsonResponse({
            query,
            results: [
              { title: 'Alice — Go Lead at Ozon', url: 'https://linkedin.com/in/alice/?utm_source=x', snippet: 'Leading Go platform' },
              { title: 'Alice dup', url: 'https://linkedin.com/in/alice', snippet: 'dup' },
            ],
          });
        }
        return jsonResponse({
          query,
          results: [{ title: 'Ozon GitHub', url: 'https://github.com/ozonru', snippet: 'Engineering org' }],
        });
      },
    });

    const cache = new XRayLiveCache();
    const first = await runLiveXRay(
      { company: 'Ozon', role: 'Senior Go Developer' },
      client,
      { platforms: ['linkedin', 'github'], cache },
    );
    expect(first.live.enabled).toBe(true);
    expect(first.live.cached).toBe(false);
    expect(first.live.hits).toHaveLength(2);
    expect(searchCalls).toBe(2);

    const second = await runLiveXRay(
      { company: 'Ozon', role: 'Senior Go Developer' },
      client,
      { platforms: ['linkedin', 'github'], cache },
    );
    expect(second.live.cached).toBe(true);
    expect(second.live.hits).toHaveLength(2);
    expect(searchCalls).toBe(2);
  });
});

describe('Keenable webhook & HTTP/MCP routes', () => {
  const secret = `whsec_${Buffer.from('webhook-test-secret-bytes-123456').toString('base64')}`;

  it('parses monitor.delivered payload into RawLeads', () => {
    const parsed = parseKeenableWebhookEvent(
      {
        id: 'evt_del_99',
        type: 'monitor.delivered',
        created_at: '2026-12-16T08:00:00Z',
        data: {
          monitor_id: 'mon_abc',
          delivery: {
            id: 'dlv_99',
            delivered_at: '2026-12-16T08:00:00Z',
            results: [
              {
                id: 'hit_1',
                url: 'https://startup.example.com/careers/senior-rust',
                title: 'Senior Rust Engineer (Remote)',
                snippet: 'Building distributed search infrastructure. Salary $160k-$200k.',
                published_at: '2026-12-16T07:50:00Z',
                importance: 'notable',
              },
            ],
          },
        },
      },
      'keenable-jobs',
      { defaultType: 'job' },
    );

    expect(parsed?.eventType).toBe('monitor.delivered');
    expect(parsed?.leads).toHaveLength(1);
    expect(parsed?.leads[0]?.externalId).toBe('hit_1');
    expect(parsed?.leads[0]?.type).toBe('job');
    expect(parsed?.leads[0]?.metadata).toMatchObject({
      via: 'keenable-monitor',
      keenableMonitorId: 'mon_abc',
      keenableDeliveryId: 'dlv_99',
    });
  });

  it('verifies signature, ingests monitor.delivered leads, and deduplicates retried webhook-id', async () => {
    const store = new MemoryStore();
    await store.createSource({
      id: 'keenable-watch',
      kind: 'webhook',
      title: 'Keenable Live Monitor',
      enabled: true,
      config: { webhookSecret: secret, leadType: 'job' },
    });

    const env = loadEnv({ RADAR_CONSOLE_SINK: false });
    const runtime = await createRuntime(env, { store });
    const app = createApp(runtime);

    const payload = JSON.stringify({
      id: 'evt_del_1',
      type: 'monitor.delivered',
      created_at: '2026-12-16T08:10:00Z',
      data: {
        monitor_id: 'mon_1',
        delivery: {
          id: 'dlv_1',
          delivered_at: '2026-12-16T08:10:00Z',
          results: [
            {
              id: 'hit_42',
              url: 'https://acme.example.com/careers/backend-go',
              title: 'Senior Go Backend Engineer — Acme',
              snippet: 'Remote Go/PostgreSQL engineer needed to build high-load APIs. $150k-$180k/year, apply via careers@acme.example.com',
              published_at: '2026-12-16T08:05:00Z',
              importance: 'notable',
            },
          ],
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signWebhook(payload, 'evt_del_1', ts, secret);

    // Invalid signature rejected with 400 (even without Origin header — CSRF exempt).
    const badRes = await app.request('http://localhost/api/webhooks/keenable/keenable-watch', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': 'evt_del_1',
        'webhook-timestamp': String(ts),
        'webhook-signature': 'v1,invalid',
      },
      body: payload,
    });
    expect(badRes.status).toBe(400);

    // Valid signature accepted and ingested.
    const okRes = await app.request('http://localhost/api/webhooks/keenable/keenable-watch', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': 'evt_del_1',
        'webhook-timestamp': String(ts),
        'webhook-signature': sig,
      },
      body: payload,
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { ok: boolean; received: number };
    expect(okJson.ok).toBe(true);
    expect(okJson.received).toBe(1);

    // Retried webhook-id is acknowledged as duplicate without re-ingesting.
    const retryRes = await app.request('http://localhost/api/webhooks/keenable/keenable-watch', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': 'evt_del_1',
        'webhook-timestamp': String(ts),
        'webhook-signature': sig,
      },
      body: payload,
    });
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toMatchObject({ ok: true, duplicateEvent: true });

    // Non-delivery lifecycle event acknowledged cleanly.
    const pausedBody = JSON.stringify({
      id: 'evt_pause_1',
      type: 'monitor.paused',
      created_at: '2026-12-16T08:11:00Z',
      data: { monitor_id: 'mon_1', paused_reason: 'client' },
    });
    const pausedRes = await app.request('http://localhost/api/webhooks/keenable/keenable-watch', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': 'evt_pause_1',
        'webhook-timestamp': String(ts),
        'webhook-signature': signWebhook(pausedBody, 'evt_pause_1', ts, secret),
      },
      body: pausedBody,
    });
    expect(pausedRes.status).toBe(200);
    expect(await pausedRes.json()).toMatchObject({ ok: true, ignored: 'monitor.paused' });
  });

  it('serves GET /api/xray and MCP xray_generate_dorks with live=true when Keenable is configured', async () => {
    const fetchMock: typeof fetch = async (input) => {
      expect(String(input)).toContain('/v1/search');
      return jsonResponse({
        query: 'q',
        results: [{ title: 'Jane Doe — CTO at Mindbox', url: 'https://linkedin.com/in/jane-doe', snippet: 'CTO at Mindbox' }],
      });
    };

    const store = new MemoryStore();
    const env = loadEnv({ KEENABLE_API_KEY: 'keen_live_test', RADAR_CONSOLE_SINK: false });
    const runtime = await createRuntime(env, { store, fetchImpl: fetchMock });
    const app = createApp(runtime);

    const httpRes = await app.request('http://localhost/api/xray?company=Mindbox&role=Senior+Backend&live=1&platforms=linkedin');
    expect(httpRes.status).toBe(200);
    const httpJson = (await httpRes.json()) as { cleanCompany: string; live: { enabled: boolean; hits: Array<{ url: string }> } };
    expect(httpJson.cleanCompany).toBe('Mindbox');
    expect(httpJson.live.enabled).toBe(true);
    expect(httpJson.live.hits[0]?.url).toBe('https://linkedin.com/in/jane-doe');

    const mcpResp = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'xray_generate_dorks', arguments: { company: 'Mindbox', role: 'CTO', live: true, platforms: ['linkedin'] } },
      },
      {
        listLeads: async () => [],
        getLead: async () => null,
        searchXRay: (target, opts) => runLiveXRay(target, runtime.keenable, opts),
      },
    );
    const mcpResult = mcpResp?.result as { content?: Array<{ text: string }> } | undefined;
    const mcpContent = mcpResult?.content?.[0]?.text ?? '{}';
    const mcpParsed = JSON.parse(mcpContent) as { live: { enabled: boolean; hits: Array<{ url: string }> } };
    expect(mcpParsed.live.enabled).toBe(true);
    expect(mcpParsed.live.hits[0]?.url).toBe('https://linkedin.com/in/jane-doe');
  });
});

describe('Enrichment Keenable fallback', () => {
  it('falls back to Keenable cached Markdown on direct 403 while still obeying robots.txt Disallow', async () => {
    const store = new MemoryStore();
    await store.createSource({ id: 'board-1', kind: 'rss', title: 'Board', enabled: true, config: {} });

    const allowedUrl = 'https://remotive.com/remote-jobs/software-dev/senior-ts-123';
    const disallowedUrl = 'https://jobicy.com/private/job-999';
    await store.insertLead({
      id: 'lead-allowed',
      sourceId: 'board-1',
      externalId: 'job-1',
      url: allowedUrl,
      title: 'Senior TypeScript Engineer',
      titleKey: 'senior typescript engineer',
      text: 'Short teaser',
      type: 'job',
      status: 'new',
      score: 60,
      reasons: [],
      skills: ['TypeScript'],
      isRemote: true,
      contacts: [],
      fingerprint: 'fp-1',
      createdAt: new Date().toISOString(),
    });
    await store.insertLead({
      id: 'lead-disallowed',
      sourceId: 'board-1',
      externalId: 'job-2',
      url: disallowedUrl,
      title: 'Private Job',
      titleKey: 'private job',
      text: 'Short teaser',
      type: 'job',
      status: 'new',
      score: 60,
      reasons: [],
      skills: [],
      isRemote: true,
      contacts: [],
      fingerprint: 'fp-2',
      createdAt: new Date().toISOString(),
    });

    const keenableUrlsFetched: string[] = [];
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === 'https://remotive.com/robots.txt') {
        return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      }
      if (url === 'https://jobicy.com/robots.txt') {
        return new Response('User-agent: *\nDisallow: /private/\n', { status: 200 });
      }
      if (url.startsWith('https://remotive.com/remote-jobs/')) {
        // Direct HTTP blocked by WAF/bot wall
        return new Response('Forbidden', { status: 403 });
      }
      if (url === 'https://api.keenable.ai/v1/fetch') {
        const body = JSON.parse(String(init?.body)) as { urls: string[] };
        keenableUrlsFetched.push(...body.urls);
        return jsonResponse({
          results: body.urls.map((u) => ({
            url: u,
            title: 'Senior TypeScript Engineer',
            content:
              '# Senior TypeScript Engineer\n\nWe are looking for a senior engineer with deep Node.js, PostgreSQL, and distributed systems experience. Fully remote team, competitive salary, flexible schedule.',
          })),
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const env = loadEnv({ RADAR_CONSOLE_SINK: false });
    const keenable = new KeenableClient({ apiKey: 'keen_test', dailyCredits: 50, fetchImpl: fetchMock });

    const summary = await runEnrichment(
      {
        store,
        env,
        logger: createLogger('error'),
        fetchImpl: fetchMock,
        pauseMs: 0,
        keenable,
      },
      10,
    );

    expect(summary.checked).toBe(2);
    expect(summary.filled).toBe(1);
    expect(summary.fallbackFilled).toBe(1);
    // Disallowed URL must NEVER be sent to Keenable.
    expect(keenableUrlsFetched).toEqual([allowedUrl]);

    const updatedAllowed = await store.getLead('lead-allowed');
    expect(updatedAllowed?.text).toContain('PostgreSQL, and distributed systems experience');
    const updatedDisallowed = await store.getLead('lead-disallowed');
    expect(updatedDisallowed?.text).toBe('Short teaser');
  });
});
