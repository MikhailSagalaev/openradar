/**
 * Personal Telegram sources: site members link their own Telegram by QR (src/server/tg-auth.ts)
 * and name a folder or a list of chats. This reader goes through them every quarter of an hour
 * and sends what it finds to the shared feed, credited to the member.
 *
 * Only public channels and groups (ones with a @username) are read. Private chats, chats
 * without a public link and dialogs with people are skipped before a single message of theirs
 * is asked for: their members never agreed to a public feed, and the hub would be publishing
 * someone's correspondence.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { IngestDeps, IngestOutcome } from './ingest.ts';
import { ingestRawLead } from './ingest.ts';
import type { TelegramClient } from '@mtcute/node';
import type { Logger, SourceRecord } from '../core/types.ts';
import type { Store, UserSourceRecord } from '../core/store.ts';
import { decryptTelegramSession } from '../core/crypto-session.ts';
import {
  folderChats,
  messageToRawLead,
  newTelegramClient,
  normalizeChat,
  toAccountMessage,
} from '../sources/telegram-account.ts';

export const USER_TELEGRAM_INTERVAL_MS = 15 * 60_000;
const SOURCES_PER_ROUND = 10;
const CHATS_PER_SOURCE = 30;
/** A busy group writes more than 30 posts between two rounds, and a skipped post is never read again. */
const MESSAGES_PER_CHAT = 100;
/** A connected account is kept for the next round and dropped after this long unused. */
export const CLIENT_IDLE_MS = 30 * 60_000;
/** A source that keeps failing is read this many intervals later, doubling, this long at most. */
export const FAILURE_BACKOFF_MAX_MS = 6 * 60 * 60_000;

/** The part of an mtcute message this reader looks at. */
export interface UserTelegramMessage {
  id: number;
  text: string;
  date: Date;
  link: string;
  isOutgoing: boolean;
  sender: { username: string | null; displayName: string };
  chat: { id: number; type: 'user' | 'chat'; username: string | null; displayName: string };
}

/** What the reader needs from a connected client; tests hand in a fake. */
export interface UserTelegramClient {
  getHistory(chat: string | number, params: { limit: number; minId: number }): Promise<UserTelegramMessage[]>;
  getFolders: TelegramClient['getFolders'];
  /**
   * A chat's public username, or null when it has none. Set by the real client: a private chat
   * is then known before any of its messages is read.
   */
  chatInfo?(chat: string | number): Promise<{ username: string | null } | null>;
  destroy(): Promise<void>;
}

export interface UserTelegramDeps {
  store: Store;
  ingest: IngestDeps;
  logger: Logger;
  /** RADAR_WEB_KEY_SECRET: the sessions are encrypted with keys derived from it. */
  masterSecret: string;
  /** Points for the member whose source brought the post (the hub's web key). */
  credit?: (userId: number, outcome: IngestOutcome) => Promise<void>;
  openClient?: (session: string) => Promise<UserTelegramClient>;
  now?: () => Date;
  /** False keeps a client open for the next round; an account is connected once per half hour, not once per read. */
  poolClients?: boolean;
}

export interface UserTelegramRound {
  sources: number;
  found: number;
  inserted: number;
  skipped: number;
  failed: number;
}

/** Telegram's answers for a session that no longer works: the member has to link it again. */
const DEAD_SESSION_RE = /AUTH_KEY_UNREGISTERED|AUTH_KEY_DUPLICATED|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED/;
/** A username names a public chat by itself; anything else (a numeric id, an invite link) has to be looked up. */
const USERNAME = /^[a-z][a-z0-9_]{3,31}$/i;

async function defaultOpenClient(session: string): Promise<UserTelegramClient> {
  const client = await newTelegramClient();
  try {
    await client.importSession(session);
    await client.connect();
    // The storage starts empty: reading the dialogs once lets folder chats be resolved by id.
    for await (const _dialog of client.iterDialogs({ limit: 1000 })) {
      // only fills the peer cache
    }
  } catch (error) {
    await client.destroy().catch(() => {});
    throw error;
  }
  // The messages are mtcute's own: readSource turns each into a plain one, where a chat with
  // no message link is a known case.
  return Object.assign(client as unknown as UserTelegramClient, {
    // The peer cache, not the network: the dialogs were read when the client connected.
    chatInfo: async (chat: string | number) => {
      const peer = await client.getPeer(Number(chat));
      return peer ? { username: peer.username ?? null } : null;
    },
  });
}

/** Connected accounts by session, waiting for the next round. The key is a hash: the session itself stays out of the key. */
const idleClients = new Map<string, { client: UserTelegramClient; idleSince: number }>();

/** Closes the accounts nobody read for half an hour; returns the clients still kept. */
async function releaseIdleClients(now: number): Promise<void> {
  for (const [key, idle] of idleClients) {
    if (now - idle.idleSince >= CLIENT_IDLE_MS) {
      idleClients.delete(key);
      await idle.client.destroy().catch(() => {});
    }
  }
}

/** Sources in a row that failed, and when the next try is. Forgotten on success and on restart. */
const backingOff = new Map<string, { failures: number; notBefore: number }>();

/** Tests only. */
export function resetUserTelegramState(): void {
  idleClients.clear();
  backingOff.clear();
}

const clientKey = (session: string): string => createHash('sha256').update(session).digest('hex').slice(0, 16);

/** The one passive source row the posts of all personal sources are filed under. */
export async function sharedUserTelegramSource(store: Store): Promise<SourceRecord> {
  const sources = await store.listSources();
  const found = sources.find((s) => s.kind === 'webhook' && s.config.userTelegram === true);
  if (found) return found;
  return store.createSource({
    kind: 'webhook',
    title: 'Telegram участников',
    // Not polled by the scheduler: this reader fills it.
    enabled: false,
    config: { userTelegram: true },
  });
}

export async function pollUserTelegramSources(deps: UserTelegramDeps): Promise<UserTelegramRound> {
  const round: UserTelegramRound = { sources: 0, found: 0, inserted: 0, skipped: 0, failed: 0 };
  const store = deps.store;
  if (!store.listDueUserSources || !store.getTelegramAccount || !store.updateUserSource) return round;
  const now = deps.now?.() ?? new Date();
  await releaseIdleClients(now.getTime());
  // More than a round's worth is asked for, so sources waiting out a failure do not hide the others.
  const due = await store.listDueUserSources(new Date(now.getTime() - USER_TELEGRAM_INTERVAL_MS).toISOString(), SOURCES_PER_ROUND * 3);
  const ready = due.filter((source) => (backingOff.get(source.id)?.notBefore ?? 0) <= now.getTime()).slice(0, SOURCES_PER_ROUND);
  if (!ready.length) return round;
  const shared = await sharedUserTelegramSource(store);
  for (const source of ready) {
    round.sources++;
    await readSource(source, shared, deps, round, now);
  }
  if (store.recordRun) {
    const allFailed = round.sources > 0 && round.failed === round.sources;
    const errorMsg = allFailed
      ? `${round.failed} источников/чатов завершились с ошибкой`
      : undefined;
    await store.recordRun({
      id: randomUUID(),
      sourceId: shared.id,
      startedAt: now.toISOString(),
      finishedAt: (deps.now?.() ?? new Date()).toISOString(),
      found: round.found,
      inserted: round.inserted,
      duplicates: 0,
      rejected: Math.max(0, round.found - round.inserted),
      delivered: round.inserted,
      error: errorMsg,
    }).catch((err) => {
      deps.logger.warn('personal Telegram source: could not record run', { error: err instanceof Error ? err.message : String(err) });
    });
  }
  return round;
}

async function readSource(
  source: UserSourceRecord,
  shared: SourceRecord,
  deps: UserTelegramDeps,
  round: UserTelegramRound,
  now: Date,
): Promise<void> {
  const store = deps.store;
  const finish = async (patch: { lastError: string | null; lastCount: number; cursors?: Record<string, number> }) => {
    await store.updateUserSource!(source.id, source.userId, { ...patch, lastPolledAt: now.toISOString() });
  };
  const account = await store.getTelegramAccount!(source.accountId, source.userId);
  if (!account || account.status !== 'active') return;

  let client: UserTelegramClient | undefined;
  let sessionKey: string | undefined;
  let failed = false;
  let keepForNextRound = false;
  try {
    const session = decryptTelegramSession(
      { session_encrypted: account.sessionEncrypted, iv: account.iv, tag: account.tag },
      deps.masterSecret,
      source.userId,
    );
    sessionKey = clientKey(session);
    const idle = idleClients.get(sessionKey);
    if (idle) idleClients.delete(sessionKey);
    client = idle?.client ?? await (deps.openClient ?? defaultOpenClient)(session);
    const fromFolder = source.folder ? await folderChats(client, `user:${source.id}`, source.folder) : [];
    const chats = [...new Set([...source.chats, ...fromFolder])].slice(0, CHATS_PER_SOURCE);
    const cursors = { ...source.cursors };
    let found = 0;
    let skippedChats = 0;
    const failedChats: string[] = [];
    for (let i = 0; i < chats.length; i++) {
      // The chat as the member wrote it keys its cursor; what Telegram is asked for is the normalised form.
      const chat = chats[i]!;
      const peer = normalizeChat(chat).toString();
      if (i > 0 && process.env.NODE_ENV !== 'test') {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }

      // A chat that is not named by a username is asked what it is first: a private one is
      // never read, not even to be discarded a moment later.
      if (!USERNAME.test(peer) && client.chatInfo) {
        let publicName: string | null | undefined;
        try {
          publicName = (await client.chatInfo(peer))?.username ?? null;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (DEAD_SESSION_RE.test(message)) throw error;
          publicName = null;
        }
        if (!publicName) {
          skippedChats++;
          round.skipped++;
          continue;
        }
      }

      let history: UserTelegramMessage[];
      try {
        history = await client.getHistory(normalizeChat(peer), { limit: MESSAGES_PER_CHAT, minId: cursors[chat] ?? 0 });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (DEAD_SESSION_RE.test(message)) throw error;
        const isFloodWait = /FLOOD_WAIT_?(\d+)/i.test(message) || /wait of (\d+) seconds/i.test(message);
        if (isFloodWait) {
          deps.logger.warn('personal Telegram source: hit FloodWait, aborting round to protect account', { source: source.id, error: message });
          break;
        }
        failedChats.push(chat);
        deps.logger.warn('personal Telegram source: chat skipped', { source: source.id, error: message });
        continue;
      }
      let skippedHere = false;
      for (const message of history) {
        cursors[chat] = Math.max(cursors[chat] ?? 0, message.id);
        if (message.isOutgoing) continue;
        // People, bots and chats without a public @username are never read.
        if (message.chat.type !== 'chat' || !message.chat.username) {
          skippedHere = true;
          continue;
        }
        const raw = messageToRawLead(toAccountMessage(message), shared);
        if (!raw) continue;
        found++;
        round.found++;
        try {
          const outcome = await ingestRawLead(raw, shared, deps.ingest);
          if (outcome.status === 'inserted' || outcome.status === 'delivered') {
            round.inserted++;
            await deps.credit?.(source.userId, outcome);
          }
        } catch (error) {
          round.failed++;
          deps.logger.warn('personal Telegram source: post not saved', { source: source.id, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (skippedHere) {
        skippedChats++;
        round.skipped++;
      }
    }
    const notes = [
      skippedChats ? `пропущено чатов без публичной ссылки: ${skippedChats}` : '',
      failedChats.length ? `не прочитаны: ${failedChats.slice(0, 5).join(', ')}` : '',
      !chats.length ? 'в папке нет каналов и групп' : '',
    ].filter(Boolean);
    await finish({ lastError: notes.length ? notes.join('; ') : null, lastCount: found, cursors });
    backingOff.delete(source.id);
    keepForNextRound = deps.poolClients !== false;
  } catch (error) {
    failed = true;
    round.failed++;
    const message = error instanceof Error ? error.message : String(error);
    if (DEAD_SESSION_RE.test(message)) {
      await store.setTelegramAccountStatus?.(account.id, 'auth_error');
      await finish({ lastError: 'Telegram отозвал сессию: подключите аккаунт заново', lastCount: 0 });
    } else {
      deps.logger.warn('personal Telegram source failed', { source: source.id, error: message });
      await finish({ lastError: message.startsWith('Telegram folder not found') ? 'папка не найдена в Telegram' : 'не удалось прочитать, попробуем позже', lastCount: 0 });
    }
    // A source that failed every fifteen minutes opened a connection each time, 92 a day.
    const failures = (backingOff.get(source.id)?.failures ?? 0) + 1;
    const wait = Math.min(USER_TELEGRAM_INTERVAL_MS * 2 ** Math.min(failures, 8), FAILURE_BACKOFF_MAX_MS);
    backingOff.set(source.id, { failures, notBefore: now.getTime() + wait });
  } finally {
    if (client && sessionKey && keepForNextRound && !failed) {
      idleClients.set(sessionKey, { client, idleSince: now.getTime() });
    } else {
      await client?.destroy().catch(() => {});
    }
  }
}
