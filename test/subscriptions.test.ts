import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  feedQuery,
  formatSubscriptionDigest,
  MAX_DELIVERY_FAILURES,
  savedFiltersFrom,
  signWebhook,
  subscriptionName,
  type SubscriptionRecord,
} from '../src/core/subscriptions.ts';
import type { Lead } from '../src/core/types.ts';
import { deliverDueSubscriptions, handleTelegramUpdate, pollTelegramUpdates, type SubscriptionDeps } from '../src/pipeline/subscriptions.ts';
import { createApp, startSubscriptionBot, subscriptionDeps } from '../src/server/app.ts';
import { MemoryStore } from '../src/store/memory.ts';
import { createTestStore, makeTestRuntime, makeUserSession } from './helpers.ts';

const T0 = new Date('2026-10-30T12:00:00.000Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

function lead(id: string, at: Date, title = `Бот на Python ${id}`): Lead {
  return {
    id, sourceId: 's', title, text: 'Подробности', fingerprint: `fp-${id}`, titleKey: id, status: 'new', score: 60,
    reasons: [], createdAt: at.toISOString(), budget: 30_000, currency: 'RUB', type: 'gig',
  };
}

function subscription(overrides: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    id: 'sub1', userId: 7, name: 'Python', filters: { skill: 'Python' }, channel: 'webhook',
    target: 'https://93.184.215.14/hook', secret: 'key', paused: false, cursorAt: T0.toISOString(),
    failures: 0, createdAt: T0.toISOString(), ...overrides,
  };
}

/** Creates the owner first: PostgreSQL holds subscriptions to existing users. */
async function addSubscription(store: ReturnType<typeof makeTestRuntime>['store'], overrides: Partial<SubscriptionRecord> = {}): Promise<SubscriptionRecord> {
  const owner = await store.upsertGitHubUser!({ githubId: 700, handle: 'subscriber' });
  const created = subscription({ userId: owner.id, ...overrides });
  await store.createSubscription!(created);
  return created;
}

/** A fake world: leads visible to the user up to `until`, a recording fetch. */
function world(options: { leads?: Lead[]; until?: Date; status?: number; telegramStatus?: number } = {}) {
  // Delivery logic runs on its own in-memory store: a shared test database would hand it every
  // other test's subscriptions. The SQL is covered by the store test below.
  const runtime = { ...makeTestRuntime({ TELEGRAM_BOT_TOKEN: 'bot-token', RADAR_SUBSCRIPTION_BOT: true, RADAR_PUBLIC_URL: 'https://hub.example' }), store: new MemoryStore() };
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), headers: init.headers as Record<string, string>, body: String(init.body) });
    if (String(url).startsWith('https://api.telegram.org')) {
      const status = options.telegramStatus ?? 200;
      return new Response(JSON.stringify({ ok: status === 200, description: status === 403 ? 'Forbidden: bot was blocked by the user' : undefined }), { status });
    }
    return new Response('ok', { status: options.status ?? 200 });
  }) as unknown as typeof fetch;
  let now = minutes(20);
  const deps: SubscriptionDeps = {
    store: runtime.store,
    env: runtime.env,
    logger: runtime.logger,
    fetchImpl,
    now: () => now,
    async leadsForUser(_userId, _filters, createdAfter, limit) {
      const until = (options.until ?? now).toISOString();
      const leads = (options.leads ?? [])
        .filter((l) => l.createdAt >= createdAfter && l.createdAt <= until)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);
      return { leads, until };
    },
    projectLead: (l) => ({ id: l.id, title: l.title }),
  };
  return { runtime, deps, calls, setNow: (d: Date) => { now = d; } };
}

describe('saved filters', () => {
  it('reads the feed form and names the subscription', () => {
    const filters = savedFiltersFrom({ q: ' бот ', skill: 'Python', remote: '1', it: '1', budget: '50000', language: '', default_language: 'ru', sort: 'score', junk: 'x' });
    expect(filters).toEqual({ q: 'бот', skill: 'Python', remote: true, it: true, budgetRub: 50_000, language: 'ru' });
    expect(savedFiltersFrom({ language: 'all', default_language: 'ru', skill: 'Go' })).toEqual({ skill: 'Go' });
    // Intl groups thousands with a non-breaking space.
    expect(subscriptionName(filters).replace(/\s/g, ' ')).toBe('«бот» · IT · Python · удалённо · от 50 000 ₽ · на русском');
    expect(feedQuery(filters)).toBe('q=%D0%B1%D0%BE%D1%82&sort=new&budget=50000&skill=Python&language=ru&remote=1&it=1');
  });

  it('signs a webhook as HMAC of «timestamp.body»', () => {
    expect(signWebhook('key', '1700000000', '{"a":1}')).toBe(`sha256=${createHmac('sha256', 'key').update('1700000000.{"a":1}').digest('hex')}`);
  });

  it('escapes post titles in the Telegram digest', () => {
    const text = formatSubscriptionDigest({ name: 'Python', filters: { skill: 'Python' } }, [lead('a', T0, 'Бот <script>')], true, 'https://hub.example');
    expect(text).toContain('Бот &lt;script&gt;');
    expect(text).toContain('1+ новый');
    expect(text).toContain('https://hub.example/?sort=new&amp;skill=Python');
  });
});

describe('subscription delivery', () => {
  it('sends new visible leads once, signed, and moves the cursor', async () => {
    const leads = [lead('old', minutes(-5)), lead('a', minutes(5)), lead('b', minutes(10))];
    const { runtime, deps, calls, setNow } = world({ leads });
    await addSubscription(runtime.store);

    expect(await deliverDueSubscriptions(deps)).toEqual({ checked: 1, sent: 1, failed: 0 });
    expect(calls).toHaveLength(1);
    const body = JSON.parse(calls[0]!.body);
    expect(body.leads.map((l: { id: string }) => l.id)).toEqual(['b', 'a']);
    expect(calls[0]!.headers['x-openradar-signature']).toBe(signWebhook('key', calls[0]!.headers['x-openradar-timestamp']!, calls[0]!.body));

    // Checked a minute later: not due. Twenty minutes later: due, but nothing new.
    setNow(minutes(21));
    expect((await deliverDueSubscriptions(deps)).checked).toBe(0);
    setNow(minutes(40));
    expect(await deliverDueSubscriptions(deps)).toEqual({ checked: 1, sent: 0, failed: 0 });
    expect(calls).toHaveLength(1);
  });

  it('never sends a lead before the tier delay lets the user see it', async () => {
    const leads = [lead('seen', minutes(5)), lead('delayed', minutes(15))];
    const { runtime, deps, calls } = world({ leads, until: minutes(10) });
    await addSubscription(runtime.store);
    await deliverDueSubscriptions(deps);
    expect(JSON.parse(calls[0]!.body).leads.map((l: { id: string }) => l.id)).toEqual(['seen']);
    expect((await runtime.store.getSubscription!('sub1'))!.cursorAt).toBe(minutes(10).toISOString());
  });

  it('delivers a GitHub administrator\'s subscription without the member delay', async () => {
    // The feed shows an admin every lead at once; the digest must not hold them back for 3 hours.
    const runtime = makeTestRuntime({ RADAR_PUBLIC_READ: true, RADAR_MODE: 'hub', RADAR_ADMIN_GITHUB: '583231' });
    const app = createApp(runtime);
    const session = await makeUserSession(runtime); // GitHub id 583231
    const user = (await runtime.store.getUserBySession!(session))!;
    const source = await runtime.store.createSource({ kind: 'rss', title: 'Feed' });
    const fresh = new Date(Date.now() - 60_000).toISOString();
    await runtime.store.insertLead({
      id: 'admin-fresh', sourceId: source.id, externalId: 'admin-fresh', titleKey: 'admin-fresh', fingerprint: 'fp-admin-fresh',
      title: 'Свежая вакансия Go', text: 'Свежая вакансия Go', type: 'job', status: 'new', score: 60, reasons: [], createdAt: fresh,
    });
    const deps = subscriptionDeps(runtime);
    const adminView = await deps.leadsForUser(user.id, { type: 'job' }, new Date(Date.now() - 3600_000).toISOString(), 10);
    expect(adminView.leads.map((l) => l.id)).toContain('admin-fresh');

    // The same lead through an ordinary member's saved search is still behind the tier delay.
    const member = await runtime.store.upsertGitHubUser!({ githubId: 900_001, handle: 'member' });
    const memberView = await deps.leadsForUser(member.id, { type: 'job' }, new Date(Date.now() - 3600_000).toISOString(), 10);
    expect(memberView.leads.map((l) => l.id)).not.toContain('admin-fresh');
    await runtime.store.close();
  });

  it('keeps the cursor on a failed send and pauses after repeated failures', async () => {
    const { runtime, deps, setNow } = world({ leads: [lead('a', minutes(5))], status: 500 });
    await addSubscription(runtime.store, { failures: MAX_DELIVERY_FAILURES - 2 });
    expect((await deliverDueSubscriptions(deps)).failed).toBe(1);
    let stored = (await runtime.store.getSubscription!('sub1'))!;
    expect(stored.cursorAt).toBe(T0.toISOString());
    expect(stored.lastError).toBe('webhook: HTTP 500');
    expect(stored.paused).toBe(false);
    setNow(minutes(40));
    await deliverDueSubscriptions(deps);
    stored = (await runtime.store.getSubscription!('sub1'))!;
    expect(stored.paused).toBe(true);
  });

  it('refuses a webhook into the internal network', async () => {
    const { runtime, deps, calls } = world({ leads: [lead('a', minutes(5))] });
    await addSubscription(runtime.store, { target: 'https://169.254.169.254/latest' });
    expect((await deliverDueSubscriptions(deps)).failed).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it('skips Telegram until it is linked, then forgets a chat that blocked the bot', async () => {
    const { runtime, deps, calls, setNow } = world({ leads: [lead('a', minutes(5)), lead('b', minutes(30))], telegramStatus: 403 });
    const user = await runtime.store.upsertGitHubUser!({ githubId: 1, handle: 'u' });
    await runtime.store.createSubscription!(subscription({ userId: user.id, channel: 'telegram', target: undefined, secret: undefined }));
    expect(await deliverDueSubscriptions(deps)).toEqual({ checked: 1, sent: 0, failed: 0 });
    expect(calls).toHaveLength(0);

    await runtime.store.setTelegramLinkCode!(user.id, 'code-12345', minutes(60).toISOString());
    expect(await runtime.store.linkTelegramChat!('code-12345', '555', minutes(21).toISOString())).toBe(user.id);
    setNow(minutes(40));
    expect((await deliverDueSubscriptions(deps)).failed).toBe(1);
    expect(calls[0]!.url).toContain('/sendMessage');
    expect(await runtime.store.getTelegramChat!(user.id)).toBeNull();
  });
});

describe('subscription store', () => {
  it('saves, finds due, updates and deletes subscriptions; links a chat once', async () => {
    const store = createTestStore();
    await store.init?.();
    const owner = await store.upsertGitHubUser!({ githubId: 900_000 + Math.floor(Math.random() * 99_999), handle: `owner-${randomUUID().slice(0, 6)}` });
    const id = randomUUID();
    const created = subscription({ id, userId: owner.id, filters: { skill: 'Python', it: true }, checkedAt: undefined });
    await store.createSubscription!(created);

    expect(await store.getSubscription!(id)).toMatchObject({ id, userId: owner.id, filters: { skill: 'Python', it: true }, channel: 'webhook', paused: false, failures: 0 });
    expect((await store.listSubscriptions!(owner.id)).map((s) => s.id)).toEqual([id]);
    expect((await store.listDueSubscriptions!(minutes(0).toISOString(), 1000)).map((s) => s.id)).toContain(id);

    await store.updateSubscription!(id, { checkedAt: minutes(5).toISOString(), cursorAt: minutes(5).toISOString(), lastError: 'x', failures: 2, filters: { skill: 'Go' } });
    const updated = (await store.getSubscription!(id))!;
    expect(updated).toMatchObject({ checkedAt: minutes(5).toISOString(), cursorAt: minutes(5).toISOString(), lastError: 'x', failures: 2, filters: { skill: 'Go' } });
    expect((await store.listDueSubscriptions!(minutes(1).toISOString(), 1000)).map((s) => s.id)).not.toContain(id);
    await store.updateSubscription!(id, { lastError: undefined });
    expect((await store.getSubscription!(id))!.lastError).toBeUndefined();

    const code = `code-${randomUUID()}`;
    await store.setTelegramLinkCode!(owner.id, code, minutes(60).toISOString());
    expect(await store.linkTelegramChat!(code, '4242', minutes(70).toISOString())).toBeNull();
    expect(await store.linkTelegramChat!(code, '4242', minutes(10).toISOString())).toBe(owner.id);
    expect(await store.linkTelegramChat!(code, '4243', minutes(11).toISOString())).toBeNull();
    expect(await store.getTelegramChat!(owner.id)).toBe('4242');
    expect(await store.unlinkTelegramChat!('4242')).toBe(owner.id);
    expect(await store.getTelegramChat!(owner.id)).toBeNull();

    expect(await store.deleteSubscription!(id, owner.id + 1)).toBe(false);
    expect(await store.deleteSubscription!(id, owner.id)).toBe(true);
    expect(await store.getSubscription!(id)).toBeNull();
    await store.close();
  });
});

describe('telegram bot', () => {
  it('links a private chat by a fresh code and unlinks it on /stop', async () => {
    const { runtime, deps, calls } = world();
    const user = await runtime.store.upsertGitHubUser!({ githubId: 2, handle: 'v' });
    await runtime.store.setTelegramLinkCode!(user.id, 'fresh-code-1', minutes(60).toISOString());
    await handleTelegramUpdate({ message: { chat: { id: 99, type: 'group' }, text: '/start fresh-code-1' } }, deps);
    expect(await runtime.store.getTelegramChat!(user.id)).toBeNull();
    await handleTelegramUpdate({ message: { chat: { id: 99, type: 'private' }, text: '/start fresh-code-1' } }, deps);
    expect(await runtime.store.getTelegramChat!(user.id)).toBe('99');
    expect(JSON.parse(calls.at(-1)!.body).text).toContain('Telegram подключён');
    // The code is single-use.
    expect(await runtime.store.linkTelegramChat!('fresh-code-1', '100', minutes(21).toISOString())).toBeNull();
    await handleTelegramUpdate({ message: { chat: { id: 99, type: 'private' }, text: '/stop' } }, deps);
    expect(await runtime.store.getTelegramChat!(user.id)).toBeNull();
  });

  it('long-polls messages and moves the offset past them', async () => {
    const runtime = { ...makeTestRuntime({ TELEGRAM_BOT_TOKEN: 'bot-token', RADAR_SUBSCRIPTION_BOT: true }), store: new MemoryStore() };
    const user = await runtime.store.upsertGitHubUser!({ githubId: 3, handle: 'w' });
    await runtime.store.setTelegramLinkCode!(user.id, 'poll-code-1', new Date(Date.now() + 3600_000).toISOString());
    const bodies: Array<{ method: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const method = String(url).split('/').pop()!;
      bodies.push({ method, body: JSON.parse(String(init.body)) });
      const result = method === 'getUpdates'
        ? [{ update_id: 41, message: { chat: { id: 7, type: 'private' }, text: '/start poll-code-1' } }, { update_id: 42, message: { chat: { id: 8, type: 'private' }, text: 'привет' } }]
        : true;
      return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    }) as unknown as typeof fetch;
    const deps = { store: runtime.store, env: runtime.env, logger: runtime.logger, fetchImpl };

    const first = await pollTelegramUpdates(deps, undefined);
    expect(first).toBe(43);
    expect(await runtime.store.getTelegramChat!(user.id)).toBe('7');
    expect(bodies[0]).toMatchObject({ method: 'getUpdates', body: { timeout: 25, allowed_updates: ['message'] } });
    expect(bodies.filter((b) => b.method === 'sendMessage')).toHaveLength(2);
    await pollTelegramUpdates(deps, 43);
    expect(bodies.filter((b) => b.method === 'getUpdates').at(-1)?.body.offset).toBe(43);
  });
});

describe('subscription routes', () => {
  const post = (path: string, session: string, form: Record<string, string> = {}) => ({
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `radar_session=${session}`, origin: 'http://localhost' },
    body: new URLSearchParams(form).toString(),
  });

  it('follows the filters on screen, lists, pauses, moves to a webhook and deletes', async () => {
    const runtime = makeTestRuntime({ RADAR_ADMIN_TOKEN: 'secret', RADAR_PUBLIC_READ: true });
    const app = createApp(runtime);
    const session = await makeUserSession(runtime);

    const feed = await (await app.request('/?skill=Python', { headers: { cookie: `radar_session=${session}` } })).text();
    expect(feed).toContain('formaction="/subscriptions"');
    expect(feed).toContain('name="default_language" value="ru"');

    const created = await app.request('/subscriptions', post('/subscriptions', session, { skill: 'Python', remote: '1', default_language: 'ru' }));
    expect(created.headers.get('location')).toBe('/me?subscriptions=created#subscriptions');
    const [sub] = await runtime.store.listSubscriptions!((await runtime.store.upsertGitHubUser!({ githubId: 583231, handle: 'octocat' })).id);
    expect(sub!.filters).toEqual({ skill: 'Python', remote: true, language: 'ru' });
    expect(sub!.name).toBe('Python · удалённо · на русском');
    const again = await app.request('/subscriptions', post('/subscriptions', session, { skill: 'Python', remote: '1', default_language: 'ru' }));
    expect(again.headers.get('location')).toBe('/me?subscriptions=exists#subscriptions');

    const me = await (await app.request('/me', { headers: { cookie: `radar_session=${session}` } })).text();
    expect(me).toContain('id="subscriptions"');
    expect(me).toContain('Python · удалённо · на русском');

    await app.request(`/subscriptions/${sub!.id}/pause`, post('', session));
    expect((await runtime.store.getSubscription!(sub!.id))!.paused).toBe(true);

    const internal = await app.request(`/subscriptions/${sub!.id}/channel`, post('', session, { target: 'https://127.0.0.1/hook' }));
    expect(internal.headers.get('location')).toContain('bad_url');
    const plain = await app.request(`/subscriptions/${sub!.id}/channel`, post('', session, { target: 'http://93.184.215.14/hook' }));
    expect(plain.headers.get('location')).toContain('bad_url');
    await app.request(`/subscriptions/${sub!.id}/channel`, post('', session, { target: 'https://93.184.215.14/hook' }));
    const moved = (await runtime.store.getSubscription!(sub!.id))!;
    expect(moved.channel).toBe('webhook');
    expect(moved.secret).toMatch(/^[0-9a-f]{48}$/);

    // Someone else's subscription is out of reach.
    const other = await runtime.store.upsertGitHubUser!({ githubId: 999, handle: 'other' });
    await runtime.store.createSession!('other-session', new Date(Date.now() + 3600_000).toISOString(), other.id);
    await app.request(`/subscriptions/${sub!.id}/delete`, post('', 'other-session'));
    expect(await runtime.store.getSubscription!(sub!.id)).not.toBeNull();

    await app.request(`/subscriptions/${sub!.id}/delete`, post('', session));
    expect(await runtime.store.getSubscription!(sub!.id)).toBeNull();
    await runtime.store.close();
  });

  it('refuses an empty filter and a guest', async () => {
    const runtime = makeTestRuntime({ RADAR_ADMIN_TOKEN: 'secret', RADAR_PUBLIC_READ: true });
    const app = createApp(runtime);
    const session = await makeUserSession(runtime);
    const empty = await app.request('/subscriptions', post('', session, { sort: 'score', default_language: 'ru' }));
    expect(empty.headers.get('location')).toContain('subscriptions=empty');
    const guest = await app.request('/subscriptions', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost' }, body: 'skill=Python' });
    expect(guest.headers.get('location')).toContain('/login');
    const page = await (await app.request('/?skill=Python')).text();
    expect(page).toContain('href="/login?returnTo=%2F%3Fskill%3DPython"');
    await runtime.store.close();
  });

  it('renders direct tg://, t.me and manual /start code on /me/telegram and redirects smoothly on rate limit', async () => {
    const runtime = makeTestRuntime({ TELEGRAM_BOT_TOKEN: 'bot-token', RADAR_SUBSCRIPTION_BOT: true, RADAR_PUBLIC_READ: true });
    const ctrl = new AbortController();
    runtime.fetchImpl = (async (url: string) => {
      const endpoint = String(url).split('/').pop();
      if (endpoint === 'getMe') {
        return new Response(JSON.stringify({ ok: true, result: { username: 'openradarsbot' } }), { status: 200 });
      }
      if (endpoint === 'getUpdates') {
        ctrl.abort();
        return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }) as typeof fetch;

    await startSubscriptionBot(runtime, ctrl.signal);
    const app = createApp(runtime);
    const session = await makeUserSession(runtime);

    const getRes = await app.request('/me/telegram');
    expect(getRes.status).toBe(302);
    expect(getRes.headers.get('location')).toBe('/me#subscriptions');

    let lastHtml = '';
    for (let i = 0; i < 20; i++) {
      const res = await app.request('/me/telegram', post('/me/telegram', session, {}));
      expect(res.status).toBe(200);
      lastHtml = await res.text();
    }
    expect(lastHtml).toContain('tg://resolve?domain=openradarsbot&amp;start=');
    expect(lastHtml).toContain('https://t.me/openradarsbot?start=');
    expect(lastHtml).toContain('/start ');

    const limited = await app.request('/me/telegram', post('/me/telegram', session, {}));
    expect(limited.status).toBe(302);
    expect(limited.headers.get('location')).toBe('/me?subscriptions=rate_limited#subscriptions');
    await runtime.store.close();
  });

  it('hands out a Telegram link code as soon as a subscription is created for an unlinked account', async () => {
    const runtime = makeTestRuntime({ TELEGRAM_BOT_TOKEN: 'bot-token', RADAR_SUBSCRIPTION_BOT: true, RADAR_PUBLIC_READ: true });
    const ctrl = new AbortController();
    runtime.fetchImpl = (async (url: string) => {
      const endpoint = String(url).split('/').pop();
      if (endpoint === 'getMe') {
        return new Response(JSON.stringify({ ok: true, result: { username: 'openradarsbot' } }), { status: 200 });
      }
      if (endpoint === 'getUpdates') {
        ctrl.abort();
        return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }) as typeof fetch;
    await startSubscriptionBot(runtime, ctrl.signal);
    const app = createApp(runtime);
    const session = await makeUserSession(runtime);

    const created = await app.request('/subscriptions', post('/subscriptions', session, { skill: 'Python', remote: '1', default_language: 'ru' }));
    expect(created.status).toBe(200);
    const html = await created.text();
    expect(html).toContain('Подписка создана');
    expect(html).toContain('tg://resolve?domain=openradarsbot&amp;start=');
    expect(html).toContain('https://t.me/openradarsbot?start=');

    // Repeating the same follow keeps the card: without a linked chat the subscription cannot deliver.
    const again = await app.request('/subscriptions', post('/subscriptions', session, { skill: 'Python', remote: '1', default_language: 'ru' }));
    expect(again.status).toBe(200);
    expect(await again.text()).toContain('tg://resolve?domain=openradarsbot&amp;start=');
    await runtime.store.close();
  });

});
