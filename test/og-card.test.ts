import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.ts';
import type { Runtime } from '../src/runtime.ts';
import type { Env, Lead } from '../src/core/types.ts';
import { leadOgImagePath, leadOgVersion, renderLeadOgPng } from '../src/server/og-card.ts';
import { leadSeoTitle } from '../src/server/ui.ts';
import { makeTestRuntime } from './helpers.ts';

const openRuntimes: Runtime[] = [];
afterEach(async () => {
  for (const runtime of openRuntimes.splice(0)) await runtime.store.close().catch(() => undefined);
});

function makeRuntime(overrides: Partial<Env> = {}): Runtime {
  const base = makeTestRuntime({ RADAR_ADMIN_TOKEN: 'secret', RADAR_PUBLIC_READ: true, RADAR_PUBLIC_URL: 'https://hub.example', ...overrides });
  const runtime: Runtime = {
    env: base.env,
    logger: base.logger,
    store: base.store,
    sources: base.sources,
    sinks: base.sinks,
    fetchImpl: fetch,
    access: base.access,
  };
  openRuntimes.push(runtime);
  return runtime;
}

async function seedSource(runtime: Runtime): Promise<void> {
  await runtime.store.createSource({ id: 'source-1', kind: 'rss', title: 'Test source' });
}

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'og-lead-1',
    sourceId: 'source-1',
    title: 'Разработчик frontend',
    text: '#вакансия frontend Компания: Яндекс Лавка\nИщем фронтенд-разработчика на витрину магазина: '
      + 'React, TypeScript, работа с дизайн-системой и код-ревью. Команда продуктовой разработки, '
      + 'гибридный формат, задачи обсуждаются в чате. В отклике нужны примеры похожих проектов.',
    url: 'https://example.com/1',
    type: 'job',
    status: 'new',
    score: 80,
    city: 'Москва',
    budget: 250_000,
    currency: 'RUB',
    company: 'Яндекс Лавка',
    createdAt: new Date().toISOString(),
    fingerprint: 'og-fp-1',
    titleKey: 'разработчик frontend',
    reasons: [],
    ...overrides,
  } as Lead;
}

describe('per-lead OpenGraph card', () => {
  it('renders a 1200x630 PNG with no network calls', async () => {
    const png = await renderLeadOgPng(makeLead(), 'ru');
    expect(Buffer.from(png.slice(0, 8)).toString('hex')).toBe('89504e470d0a1a0a');
    const header = Buffer.from(png.slice(16, 24));
    expect([header.readUInt32BE(0), header.readUInt32BE(4)]).toEqual([1200, 630]);
    expect(png.length).toBeGreaterThan(10_000);
  });

  it('versions the URL by the fields printed on the card', () => {
    const lead = makeLead();
    const url = leadOgImagePath(lead, 'ru');
    expect(url).toContain('/og/leads/og-lead-1.png?v=');
    expect(leadOgVersion(lead, 'ru')).not.toBe(leadOgVersion(makeLead({ title: 'Другой заголовок' }), 'ru'));
    expect(leadOgVersion(lead, 'ru')).not.toBe(leadOgVersion(lead, 'en'));
  });

  it('serves the image only for guest-visible leads, with immutable caching', async () => {
    const runtime = makeRuntime();
    await seedSource(runtime);
    await runtime.store.insertLead(makeLead());
    await runtime.store.insertLead(makeLead({ id: 'og-hidden', state: 'hidden_junk' }));
    const app = createApp(runtime);

    const ok = await app.request('/og/leads/og-lead-1.png');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await ok.arrayBuffer()).byteLength).toBeGreaterThan(10_000);

    expect((await app.request('/og/leads/og-hidden.png')).status).toBe(404);
    expect((await app.request('/og/leads/missing.png')).status).toBe(404);
    expect((await app.request('/og/leads/og-lead-1.jpg')).status).toBe(404);
  });

  it('puts one full set of social tags on the lead page', async () => {
    const runtime = makeRuntime();
    await seedSource(runtime);
    await runtime.store.insertLead(makeLead());
    const app = createApp(runtime);
    const res = await app.request('/leads/og-lead-1');
    // Intl.NumberFormat uses a non-breaking space in Russian numbers.
    const html = (await res.text()).replace(/\u00a0/g, ' ');
    const stored = (await runtime.store.getLead('og-lead-1'))!;

    expect(res.headers.get('vary')).toContain('Cookie');
    expect(html).toContain('<meta property="og:type" content="article">');
    expect(html).toContain('<meta property="og:locale" content="ru_RU">');
    expect(html).toContain(`content="https://hub.example${leadOgImagePath(stored, 'ru')}"`);
    expect(html).toContain('<meta property="og:image:alt" content="Разработчик frontend · Москва · 250 000 RUB">');
    expect(html).toContain('<meta property="og:image:width" content="1200">');
    expect(html).toContain(`<meta name="twitter:title" content="${leadSeoTitle(stored)}">`);
    expect(html).toContain('<meta name="twitter:image:alt"');
    expect(html).toContain('"primaryImageOfPage"');
    expect(html.match(/property="og:title"/g)).toHaveLength(1);
    expect(html.match(/property="og:url"/g)).toHaveLength(1);
  });

  it('adds the new global tags to the feed and keeps the brand card', async () => {
    const app = createApp(makeRuntime());
    const html = await (await app.request('/', { headers: { cookie: 'openradar_lang=en' } })).text();
    expect(html).toContain('<meta property="og:locale" content="en_US">');
    expect(html).toContain('<meta name="twitter:title" content="IT, digital and creative jobs and freelance orders — an open feed">');
    expect(html).toContain('<meta property="og:image:alt"');
    expect(html).toContain('content="https://hub.example/og-en.png"');
  });
});

describe('animated preview option', () => {
  it('emits og:video, a fallback image and VideoObject on /video', async () => {
    const app = createApp(makeRuntime());
    const html = await (await app.request('/video')).text();
    expect(html).toContain('<meta property="og:video" content="https://hub.example/og-video.mp4">');
    expect(html).toContain('<meta property="og:video:secure_url" content="https://hub.example/og-video.mp4">');
    expect(html).toContain('<meta property="og:video:type" content="video/mp4">');
    expect(html).toContain('<meta property="og:video:width" content="1200">');
    expect(html).toContain('content="https://hub.example/og.png"');
    expect(html).toContain('"@type": "VideoObject"');
    expect(html).not.toContain('twitter:player');
  });

  it('serves the clip with byte ranges', async () => {
    const app = createApp(makeRuntime());
    const full = await app.request('/og-video.mp4');
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('video/mp4');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    const total = Number(full.headers.get('content-length'));
    expect(total).toBeGreaterThan(10_000);

    const part = await app.request('/og-video.mp4', { headers: { range: 'bytes=0-99' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 0-99/${total}`);
    expect((await part.arrayBuffer()).byteLength).toBe(100);

    const bad = await app.request('/og-video.mp4', { headers: { range: `bytes=${total}-${total + 10}` } });
    expect(bad.status).toBe(416);
  });
});
