import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptTelegramSession } from '../src/core/crypto-session.ts';
import { pollUserTelegramSources, resetUserTelegramState, type UserTelegramClient, type UserTelegramMessage } from '../src/pipeline/user-telegram.ts';
import { makeTestRuntime } from './helpers.ts';

const masterSecret = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-11-03T12:00:00Z');

beforeEach(() => resetUserTelegramState());

function message(id: number, chat: Partial<UserTelegramMessage['chat']>, text = 'Ищем Python-разработчика на проект парсинга маркетплейсов, бюджет 80 000 ₽'): UserTelegramMessage {
  return {
    id,
    text,
    date: new Date(NOW.getTime() - 60_000),
    link: `https://t.me/${chat.username ?? 'c'}/${id}`,
    isOutgoing: false,
    sender: { username: 'client', displayName: 'Client' },
    chat: { id: 100, type: 'chat', username: 'jobs_public', displayName: 'Jobs', ...chat },
  };
}

async function setup(chats: string[], history: Record<string, UserTelegramMessage[]>, options: { folder?: string; poolClients?: boolean; chatInfo?: UserTelegramClient['chatInfo'] } = {}) {
  const runtime = makeTestRuntime();
  const store = runtime.store;
  const user = await store.upsertGitHubUser!({ githubId: 777, handle: 'member' });
  const encrypted = encryptTelegramSession('session-string', masterSecret, user.id);
  const account = await store.upsertTelegramAccount!({
    userId: user.id, tgUserId: 1, displayName: 'Member',
    sessionEncrypted: encrypted.session_encrypted, iv: encrypted.iv, tag: encrypted.tag,
  });
  const source = await store.createUserSource!({ userId: user.id, accountId: account.id, title: 'Мои каналы', chats, ...(options.folder ? { folder: options.folder } : {}) });
  const calls: Array<{ chat: string | number; minId: number }> = [];
  const client: UserTelegramClient = {
    getHistory: vi.fn(async (chat: string | number, params: { limit: number; minId: number }) => {
      calls.push({ chat, minId: params.minId });
      return (history[String(chat)] ?? []).filter((m) => m.id > params.minId);
    }),
    getFolders: vi.fn(async () => ({ _: 'messages.dialogFilters', filters: [], tagsEnabled: false })) as unknown as UserTelegramClient['getFolders'],
    ...(options.chatInfo ? { chatInfo: vi.fn(options.chatInfo) } : {}),
    destroy: vi.fn(async () => {}),
  };
  const sessions: string[] = [];
  const credit = vi.fn(async (_userId: number, _outcome: unknown) => {});
  const deps = {
    store,
    ingest: { store, sinks: runtime.sinks, logger: runtime.logger, env: runtime.env, now: () => NOW },
    logger: runtime.logger,
    masterSecret,
    credit,
    openClient: async (session: string) => {
      sessions.push(session);
      return client;
    },
    now: () => NOW,
    poolClients: options.poolClients ?? false,
  };
  return { runtime, store, user, account, source, client, calls, sessions, credit, deps };
}

const minutesLater = (deps: Awaited<ReturnType<typeof setup>>['deps'], minutes: number) => ({ ...deps, now: () => new Date(NOW.getTime() + minutes * 60_000) });

describe('personal Telegram sources', () => {
  it('reads public channels with the decrypted session and credits the member', async () => {
    const t = await setup(['@jobs_public'], { jobs_public: [message(5, {}), message(6, {}, 'Нужен дизайнер лендинга для студии йоги, оплата 30 000 ₽ за проект')] });
    const round = await pollUserTelegramSources(t.deps);
    expect(t.sessions).toEqual(['session-string']);
    expect(round).toMatchObject({ sources: 1, found: 2, failed: 0 });
    expect(round.inserted).toBe(2);
    expect(t.credit).toHaveBeenCalledTimes(2);
    expect(t.credit.mock.calls[0]![0]).toBe(t.user.id);
    expect(t.client.destroy).toHaveBeenCalled();

    const saved = await t.store.getUserSource!(t.source.id, t.user.id);
    expect(saved?.cursors).toEqual({ '@jobs_public': 6 });
    expect(saved?.lastCount).toBe(2);
    expect(saved?.lastError).toBeNull();
    expect(saved?.lastPolledAt).toBe(NOW.toISOString());

    // Read again only after the interval, and then only newer messages.
    expect((await pollUserTelegramSources(t.deps)).sources).toBe(0);
    const later = { ...t.deps, now: () => new Date(NOW.getTime() + 16 * 60_000) };
    await pollUserTelegramSources(later);
    expect(t.calls.at(-1)).toEqual({ chat: 'jobs_public', minId: 6 });
  });

  it('does not award credit for duplicate posts (Sybil farming prevention)', async () => {
    const msg = message(10, {}, 'Уникальный проект для проверки антифарминга очков, бюджет 50 000 ₽');
    const t = await setup(['@jobs_public'], { jobs_public: [msg] });
    
    // First round inserts the lead and awards credit
    const round1 = await pollUserTelegramSources(t.deps);
    expect(round1.inserted).toBe(1);
    expect(t.credit).toHaveBeenCalledTimes(1);

    // Reset cursor manually to simulate seeing the same message or duplicate
    await t.store.updateUserSource!(t.source.id, t.user.id, { cursors: {} });
    t.credit.mockClear();

    const later = { ...t.deps, now: () => new Date(NOW.getTime() + 16 * 60_000) };
    const round2 = await pollUserTelegramSources(later);
    expect(round2.found).toBe(1);
    expect(round2.inserted).toBe(0);
    // Credit must NOT be called for duplicate
    expect(t.credit).not.toHaveBeenCalled();
  });

  it('never reads dialogs with people or chats without a public link', async () => {
    const t = await setup(['@friend', '-1001234', '@jobs_public'], {
      friend: [message(1, { type: 'user', username: 'friend' }, 'Привет! Нужен разработчик для моего проекта, обсудим цену завтра?')],
      '-1001234': [message(2, { username: null }, 'В закрытом чате: ищем тестировщика на месяц, оплата 60 000 ₽ в месяц')],
      jobs_public: [message(3, {})],
    });
    const round = await pollUserTelegramSources(t.deps);
    expect(round.found).toBe(1);
    expect(round.skipped).toBe(2);
    const saved = await t.store.getUserSource!(t.source.id, t.user.id);
    expect(saved?.lastError).toContain('без публичной ссылки: 2');
    const leads = await t.store.listLeads({ limit: 50 });
    expect(leads.some((l) => l.text.includes('Привет') || l.text.includes('закрытом'))).toBe(false);
    expect(leads).toHaveLength(1);
    expect(leads.every((l) => l.sourceRef?.visibility === 'public')).toBe(true);
  });

  it('marks the account when Telegram revoked the session and stops reading it', async () => {
    const t = await setup(['@jobs_public'], {});
    (t.client.getHistory as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('AUTH_KEY_UNREGISTERED'));
    const round = await pollUserTelegramSources(t.deps);
    expect(round.failed).toBe(1);
    expect((await t.store.getTelegramAccount!(t.account.id, t.user.id))?.status).toBe('auth_error');
    expect((await t.store.getUserSource!(t.source.id, t.user.id))?.lastError).toContain('подключите аккаунт заново');
    const later = { ...t.deps, now: () => new Date(NOW.getTime() + 60 * 60_000) };
    expect((await pollUserTelegramSources(later)).sources).toBe(0);
  });

  it('files the posts under one passive source that manual submits do not use', async () => {
    const t = await setup(['@jobs_public'], { jobs_public: [message(9, {})] });
    await pollUserTelegramSources(t.deps);
    const sources = await t.store.listSources();
    const shared = sources.filter((s) => s.config.userTelegram === true);
    expect(shared).toHaveLength(1);
    expect(shared[0]).toMatchObject({ kind: 'webhook', enabled: false });
  });

  // On production one source failed every fifteen minutes, 92 times a day, and each time
  // opened a new connection and read the account's whole dialog list.
  it('keeps the account connected between rounds and closes it after half an hour unused', async () => {
    const t = await setup(['@jobs_public'], { jobs_public: [message(5, {})] }, { poolClients: true });
    await pollUserTelegramSources(t.deps);
    expect(t.sessions).toHaveLength(1);
    expect(t.client.destroy).not.toHaveBeenCalled();
    await pollUserTelegramSources(minutesLater(t.deps, 16));
    expect(t.sessions).toHaveLength(1);
    expect(t.client.destroy).not.toHaveBeenCalled();
    await pollUserTelegramSources(minutesLater(t.deps, 48));
    // Idle since minute 16: closed at the start of the next round, then opened again.
    expect(t.client.destroy).toHaveBeenCalledTimes(1);
    expect(t.sessions).toHaveLength(2);
  });

  it('a source that keeps failing is tried further and further apart', async () => {
    const t = await setup([], {}, { folder: 'Работа' });
    expect((await pollUserTelegramSources(t.deps)).failed).toBe(1);
    expect((await t.store.getUserSource!(t.source.id, t.user.id))?.lastError).toBe('папка не найдена в Telegram');
    expect((await pollUserTelegramSources(minutesLater(t.deps, 16))).sources).toBe(0);
    expect((await pollUserTelegramSources(minutesLater(t.deps, 31))).sources).toBe(1);
    // The second failure doubles the wait to an hour.
    expect((await pollUserTelegramSources(minutesLater(t.deps, 47))).sources).toBe(0);
    expect((await pollUserTelegramSources(minutesLater(t.deps, 92))).sources).toBe(1);
    expect(t.client.destroy).toHaveBeenCalledTimes(3);
  });

  it('a private chat of a folder is never asked for its messages', async () => {
    const t = await setup(['-1001234', '-1005678', '@jobs_public'], {
      '-1005678': [message(7, { id: 5678, username: 'public_group' })],
      jobs_public: [message(8, {})],
    }, {
      chatInfo: async (chat) => (String(chat) === '-1005678' ? { username: 'public_group' } : { username: null }),
    });
    const round = await pollUserTelegramSources(t.deps);
    expect(round).toMatchObject({ found: 2, skipped: 1, failed: 0 });
    expect(t.calls.map((call) => String(call.chat))).toEqual(['-1005678', 'jobs_public']);
    expect((await t.store.getUserSource!(t.source.id, t.user.id))?.lastError).toContain('без публичной ссылки: 1');
  });
});
