import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lead } from '../src/core/types.ts';
import { MemoryStore } from '../src/store/memory.ts';
import {
  digestKeyboard,
  digestTags,
  formatDigestHeader,
  formatDigestLead,
  runDigestIfDue,
  selectDigestLeads,
  sendDigestNow,
} from '../src/pipeline/digest.ts';
import { createLogger } from '../src/core/logger.ts';
import { testEnv } from './helpers.ts';

const env = testEnv({
  RADAR_DIGEST_CHAT_ID: '-100123',
  TELEGRAM_BOT_TOKEN: 'test-token',
  RADAR_DIGEST_INTERVAL_HOURS: 6,
  RADAR_PUBLIC_URL: 'https://openradar.fun/',
});
const logger = createLogger('error');
const PUBLIC_URL = 'https://openradar.fun/';
const okResponse = async (): Promise<Response> => new Response('{"ok":true,"result":{}}', { status: 200 });

function makeLead(id: string, createdAt: string, overrides: Partial<Lead> = {}): Lead {
  return {
    id,
    sourceId: 'source-1',
    externalId: `external-${id}`,
    title: `Заказ ${id}`,
    text: 'Нужен разработчик, бюджет 50000 ₽',
    publishedAt: createdAt,
    fingerprint: `fingerprint-${id}`,
    titleKey: `заказ ${id}`,
    status: 'new',
    score: 80,
    reasons: [],
    createdAt,
    type: 'gig',
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('group digest formatting', () => {
  it('escapes source text and adds an apply button to the lead page', () => {
    const lead = makeLead('abc123', '2026-11-01T00:00:00Z', {
      title: '<b>В Instructor </b> & coeff',
      text: 'Пишите на dev@example.com или @telegram_user, звоните +7 999 123-45-67. <script>alert(1)</script>',
      budget: 120000,
      currency: 'RUB',
      city: 'Москва',
      type: 'job',
      skills: ['React', 'TypeScript'],
    });
    const text = formatDigestLead(lead, PUBLIC_URL);
    expect(text).toContain('💼 Вакансия');
    expect(text).toMatch(/120\s000 ₽/);
    expect(text).toContain('React · TypeScript');
    expect(text).toContain('&lt;b&gt;');
    expect(text).not.toContain('<script>');
    expect(text).not.toContain('dev@example.com');
    expect(text).not.toContain('@telegram_user');
    expect(text).not.toContain('+7 999 123-45-67');
    expect(text).toContain('href="https://openradar.fun/leads/abc123"');
    expect(text).toContain('#вакансия');
    expect(text).toContain('#React');

    expect(digestKeyboard(lead, PUBLIC_URL)).toEqual({
      inline_keyboard: [[
        { text: 'Откликнуться ↗', url: 'https://openradar.fun/leads/abc123' },
        { text: 'Лента openradar', url: 'https://openradar.fun' },
      ]],
    });
  });

  it('adds tags for type, remote work, role and skills', () => {
    const lead = makeLead('tagged', '2026-11-01T00:00:00Z', {
      type: 'job',
      direction: 'Backend',
      skills: ['Node.js', 'C++', 'PostgreSQL'],
      isRemote: true,
      city: '',
    });
    expect(digestTags(lead)).toEqual(['#вакансия', '#удалённо', '#Backend', '#Node_js', '#C']);
  });

  it('signs the apply link when a share secret is configured', () => {
    const lead = makeLead('signed', '2026-11-01T00:00:00Z', { score: 90 });
    const signedEnv = testEnv({ RADAR_WEB_KEY_SECRET: 'secret' });
    const text = formatDigestLead(lead, PUBLIC_URL, signedEnv);
    const button = digestKeyboard(lead, PUBLIC_URL, signedEnv)?.inline_keyboard[0]?.[0];
    expect(text).toContain('/leads/signed?r=');
    expect(button?.url).toContain('/leads/signed?r=');
  });

  it('counts both kinds of leads in the header', () => {
    const leads = [
      makeLead('j1', '2026-11-01T00:00:00Z', { type: 'job' }),
      makeLead('j2', '2026-11-01T00:00:00Z', { type: 'job' }),
      makeLead('g1', '2026-11-01T00:00:00Z'),
    ];
    expect(formatDigestHeader(leads, 6, 'https://openradar.fun')).toContain('2 вакансии · 1 задача');
  });
});

describe('digest selection', () => {
  const now = Date.parse('2026-11-01T00:00:00Z');
  const at = (minutesAgo: number): string => new Date(now - minutesAgo * 60_000).toISOString();

  it('takes only public, active, single-offer leads above the score floor', () => {
    const leads = [
      makeLead('good', at(1)),
      makeLead('low', at(1), { score: 60 }),
      makeLead('hidden', at(1), { state: 'hidden_junk' }),
      makeLead('private', at(1), { sourceRef: { platform: 'telegram', channel: 'private', visibility: 'private' } }),
      makeLead('rejected', at(1), { status: 'rejected' }),
      makeLead('ad', at(1), { metadata: { qualityFlags: ['channel_ad'] } }),
      makeLead('old', at(600)),
    ];
    expect(selectDigestLeads(leads, 5, 75, now).map((lead) => lead.id)).toEqual(['good', 'old']);
  });

  it('balances jobs and gigs and fills the rest by score', () => {
    const leads = [
      makeLead('g1', at(1), { score: 96 }),
      makeLead('g2', at(2), { score: 95 }),
      makeLead('g3', at(3), { score: 94 }),
      makeLead('j1', at(4), { type: 'job', score: 93 }),
      makeLead('j2', at(5), { type: 'job', score: 92 }),
      makeLead('j3', at(6), { type: 'job', score: 91 }),
    ];
    const picked = selectDigestLeads(leads, 6, 75, now).map((lead) => lead.id);
    expect(picked).toHaveLength(6);
    expect(picked).toContain('j1');
    expect(picked).toContain('g3');
  });

  it('prefers a fresher lead when raw scores are equal', () => {
    const leads = [makeLead('old', at(120)), makeLead('fresh', at(5))];
    expect(selectDigestLeads(leads, 1, 75, now).map((lead) => lead.id)).toEqual(['fresh']);
  });
});

describe('digest watermark', () => {
  const store = new MemoryStore();
  let tempDir: string;
  let stateFile: string;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'radar-digest-watermark-'));
    stateFile = join(tempDir, 'digest-state.json');
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
    await store.close();
  });

  it('first tick only sets the baseline', async () => {
    const summary = await runDigestIfDue({ store, env, logger, fetchImpl: okResponse, stateFile });
    expect(summary).toEqual({ sent: false, leads: 0, skipped: 'not_due' });
    expect(JSON.parse(await readFile(stateFile, 'utf8'))).toHaveProperty('lastDigestAt');
  });

  it('a failed send keeps the window for the next tick', async () => {
    // Past the 6h interval; the lead was created inside the pending window.
    vi.setSystemTime(new Date('2026-11-01T07:00:00Z'));
    await store.insertLead(makeLead('digest-lead-1', '2026-11-01T03:00:00Z'));
    const summary = await runDigestIfDue({
      store,
      env,
      logger,
      fetchImpl: async () => new Response('', { status: 500 }),
      stateFile,
    });
    expect(summary.skipped).toBe('send_failed');
    expect(summary.leads).toBe(1);
  });

  it('the retry after a failure sends one card with a button', async () => {
    vi.setSystemTime(new Date('2026-11-01T07:00:00Z'));
    const bodies: Array<Record<string, unknown>> = [];
    const summary = await runDigestIfDue({
      store,
      env,
      logger,
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(String((init as RequestInit).body ?? '{}')) as Record<string, unknown>);
        return okResponse();
      },
      stateFile,
    });
    expect(summary.sent).toBe(true);
    expect(summary.leads).toBe(1);
    expect(summary.messages).toBe(1);
    expect(bodies).toHaveLength(1);
    expect(String(bodies[0]?.text)).toContain('digest-lead-1');
    expect(String(bodies[0]?.text)).not.toContain('лучшие за 6 ч');
    expect(bodies[0]?.reply_markup).toEqual({
      inline_keyboard: [[
        { text: 'Откликнуться ↗', url: 'https://openradar.fun/leads/digest-lead-1' },
        { text: 'Лента openradar', url: 'https://openradar.fun' },
      ]],
    });
  });

  it('an empty window advances the watermark too', async () => {
    vi.setSystemTime(new Date('2026-11-01T14:00:00Z'));
    const summary = await runDigestIfDue({ store, env, logger, fetchImpl: okResponse, stateFile });
    expect(summary.skipped).toBe('nothing_new');
    // Still inside the next interval: not due, so the empty window was consumed.
    const again = await runDigestIfDue({ store, env, logger, fetchImpl: okResponse, stateFile });
    expect(again.skipped).toBe('not_due');
  });

  it('a restart resumes the interval from the saved watermark', async () => {
    // A fresh state-file path simulates a new process: nothing is kept in memory.
    const restartedDir = await mkdtemp(join(tmpdir(), 'radar-digest-restart-'));
    const restartedFile = join(restartedDir, 'digest-state.json');
    const restartedStore = new MemoryStore();
    await writeFile(restartedFile, JSON.stringify({ lastDigestAt: Date.parse('2026-11-01T00:00:00Z') }), 'utf8');
    await restartedStore.insertLead(makeLead('restart-lead', '2026-11-01T06:30:00Z'));
    vi.setSystemTime(new Date('2026-11-01T07:00:00Z'));

    const summary = await runDigestIfDue({ store: restartedStore, env, logger, fetchImpl: okResponse, stateFile: restartedFile });
    expect(summary).toEqual({ sent: true, leads: 1, messages: 1 });
    await restartedStore.close();
    await rm(restartedDir, { recursive: true, force: true });
  });
});

describe('manual digest', () => {
  it('previews messages without calling Telegram', async () => {
    const store = new MemoryStore();
    await store.insertLead(makeLead('manual-1', '2026-11-01T00:00:00Z', { score: 90 }));
    const fetchImpl = vi.fn(async () => okResponse());
    const summary = await sendDigestNow({ store, env, logger, fetchImpl }, 6, { dryRun: true });
    expect(summary).toEqual({ sent: true, leads: 1, messages: 1 });
    expect(fetchImpl).not.toHaveBeenCalled();
    await store.close();
  });

  it('does nothing when no chat is configured', async () => {
    const summary = await sendDigestNow(
      { store: new MemoryStore(), env: testEnv({ TELEGRAM_BOT_TOKEN: 'token' }), logger, fetchImpl: okResponse },
      6,
    );
    expect(summary.skipped).toBe('not_configured');
  });

  it('a --chat probe to another group leaves the configured schedule alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'radar-digest-chat-'));
    const stateFile = join(dir, 'digest-state.json');
    const store = new MemoryStore();
    await store.insertLead(makeLead('probe-1', '2026-11-01T00:00:00Z', { score: 90 }));
    const deps = { store, env, logger, fetchImpl: okResponse, stateFile };

    vi.setSystemTime(new Date('2026-11-01T00:10:00Z'));
    expect((await sendDigestNow(deps, 6, { chatId: '-100999' })).sent).toBe(true);
    vi.setSystemTime(new Date('2026-11-01T00:20:00Z'));
    expect((await runDigestIfDue(deps)).skipped).toBe('not_due');
    const state = JSON.parse(await readFile(stateFile, 'utf8')) as { lastDigestAt: number };
    expect(state.lastDigestAt).toBe(Date.parse('2026-11-01T00:20:00Z'));
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('a manual send delays the next scheduled round', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'radar-digest-manual-'));
    const stateFile = join(dir, 'digest-state.json');
    const store = new MemoryStore();
    await store.insertLead(makeLead('manual-2', '2026-11-01T00:00:00Z', { score: 90 }));
    const deps = { store, env, logger, fetchImpl: okResponse, stateFile };

    expect((await sendDigestNow(deps, 6)).sent).toBe(true);
    const automatic = await runDigestIfDue(deps);
    expect(automatic.skipped).toBe('not_due');
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });
});
