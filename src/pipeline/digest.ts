import { SCORE_DECAY_PER_HOUR, type Store } from '../core/store.ts';
import { digestMoney } from '../core/subscriptions.ts';
import { qualityFlagsOf } from '../core/quality.ts';
import { leadShareUrl } from '../core/share-link.ts';
import { escapeHtml, normalizeWhitespace, toPlainText, truncate } from '../core/text.ts';
import type { Env, Lead, Logger } from '../core/types.ts';
import { telegramApi } from './subscriptions.ts';

export interface DigestDeps {
  store: Store;
  env: Env;
  logger: Logger;
  fetchImpl: typeof fetch;
}

export interface DigestSummary {
  sent: boolean;
  leads: number;
  messages?: number;
  skipped?: 'not_configured' | 'not_due' | 'nothing_new' | 'send_failed';
}

interface InlineButton {
  text: string;
  url: string;
}

export interface DigestMessage {
  text: string;
  reply_markup?: { inline_keyboard: InlineButton[][] };
}

const DEFAULT_PUBLIC_URL = 'https://openradar.fun';
/** Cards in one digest: enough for a group without turning it into a spam channel. */
const DEFAULT_MAX_LEADS = 5;
/** Raw score floor — the digest is for the best of the fresh stream, not for everything. */
const DEFAULT_MIN_SCORE = 75;
/** Post body kept in a card; Telegram's HTML limit is 4096 characters per message. */
const MAX_SNIPPET = 280;
const MAX_TITLE = 110;
const BLOCKED_FLAGS = new Set(['channel_ad', 'digest', 'mlm', 'mystery_shopper']);
const EXCLUDED_STATUSES = new Set(['rejected', 'failed', 'duplicate', 'applied', 'in_work']);

let lastDigestAt: number | undefined;

function publicBase(env: Pick<Env, 'RADAR_PUBLIC_URL'>): string {
  return (env.RADAR_PUBLIC_URL || DEFAULT_PUBLIC_URL).replace(/\/+$/, '');
}

/** A card must never carry an email, phone or @handle from the source text into a public group. */
function snippet(text: string): string {
  const clean = toPlainText(text)
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '•••')
    .replace(/(?:https?:\/\/)?(?:t\.me\/|telegram\.me\/)[\w]+/gi, '•••')
    .replace(/(?<![\w.+-])@[\w]{3,}/g, '•••')
    .replace(/(?:\+?\d[\d\s()\-]{7,}\d)/g, '•••')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return clean ? truncate(clean, MAX_SNIPPET) : '';
}

function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** Same age penalty as the ranked feed: a strong fresh post beats an old one with equal score. */
function rank(lead: Lead, now: number): number {
  return lead.score - ((now - Date.parse(lead.createdAt)) / 3_600_000) * SCORE_DECAY_PER_HOUR;
}

/**
 * Public, active, single-offer posts only. Private participant chats, rejected posts and
 * channel ads are not broadcast. Types are balanced so a digest always shows both jobs and gigs
 * when the window has both, and the remainder is filled by score.
 */
export function selectDigestLeads(
  candidates: Lead[],
  max: number,
  minScore: number,
  now = Date.now(),
): Lead[] {
  const eligible = candidates.filter(
    (lead) =>
      EXCLUDED_STATUSES.has(lead.status) === false &&
      (lead.state ?? 'active') === 'active' &&
      !lead.archivedAt &&
      lead.sourceRef?.visibility !== 'private' &&
      lead.score >= minScore &&
      !qualityFlagsOf(lead).some((flag) => BLOCKED_FLAGS.has(flag)),
  );
  const sorted = eligible.sort((a, b) => rank(b, now) - rank(a, now) || b.createdAt.localeCompare(a.createdAt));
  const half = Math.ceil(max / 2);
  const jobs = sorted.filter((lead) => lead.type === 'job').slice(0, half);
  const gigs = sorted.filter((lead) => lead.type !== 'job').slice(0, half);
  const chosen = [...jobs, ...gigs];
  const used = new Set(chosen.map((lead) => lead.id));
  for (const lead of sorted) {
    if (chosen.length >= max) break;
    if (!used.has(lead.id)) chosen.push(lead);
  }
  return chosen.sort((a, b) => rank(b, now) - rank(a, now)).slice(0, max);
}

/** Header of a group digest; the cards that follow carry the individual apply buttons. */
export function formatDigestHeader(leads: Lead[], hours: number, publicUrl: string): string {
  const jobs = leads.filter((lead) => lead.type === 'job').length;
  const gigs = leads.length - jobs;
  const parts = [
    jobs ? `${jobs} ${plural(jobs, 'вакансия', 'вакансии', 'вакансий')}` : '',
    gigs ? `${gigs} ${plural(gigs, 'задача', 'задачи', 'задач')}` : '',
  ].filter(Boolean);
  return [
    `<b>openradar — лучшие за ${hours} ч</b>`,
    parts.length ? escapeHtml(parts.join(' · ')) : '',
    `<a href="${escapeHtml(publicBase({ RADAR_PUBLIC_URL: publicUrl }))}">Все вакансии и задачи</a>`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** One Telegram-native lead card: type, pay, place, skills, short body and a site link. */
export function formatDigestLead(lead: Lead, publicUrl: string, env: Pick<Env, 'RADAR_WEB_KEY_SECRET' | 'RADAR_ADMIN_TOKEN'> = {}): string {
  const base = publicBase({ RADAR_PUBLIC_URL: publicUrl });
  const title = escapeHtml(truncate(normalizeWhitespace(lead.title) || 'Без названия', MAX_TITLE));
  const kind = lead.type === 'job' ? '💼 Вакансия' : '📋 Задача';
  const place = [
    lead.company ? truncate(normalizeWhitespace(lead.company), 45) : '',
    lead.city ? truncate(normalizeWhitespace(lead.city), 45) : lead.isRemote || lead.workplaceType === 'remote' ? 'удалённо' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const pay = digestMoney(lead);
  const skills = (lead.skills ?? []).slice(0, 6).map((skill) => truncate(normalizeWhitespace(skill), 24)).filter(Boolean);
  const body = snippet(lead.text);
  return [
    `<b>${kind}</b> · <b>${title}</b>`,
    place ? escapeHtml(place) : '',
    pay ? `💰 ${escapeHtml(pay)}` : '',
    skills.length ? `🧩 ${escapeHtml(skills.join(' · '))}` : '',
    body ? escapeHtml(body) : '',
    `<a href="${escapeHtml(leadShareUrl(lead, env, base))}">Открыть на сайте</a>`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The apply button goes straight to the lead page, where the source and response links are. */
export function digestKeyboard(lead: Lead, publicUrl: string, env: Pick<Env, 'RADAR_WEB_KEY_SECRET' | 'RADAR_ADMIN_TOKEN'> = {}): DigestMessage['reply_markup'] {
  const base = publicBase({ RADAR_PUBLIC_URL: publicUrl });
  return {
    inline_keyboard: [
      [
        { text: 'Откликнуться ↗', url: leadShareUrl(lead, env, base) },
        { text: 'Лента openradar', url: base },
      ],
    ],
  };
}

/** Build everything a digest round wants to send, before touching the Telegram API. */
export async function buildDigestMessages(
  store: Store,
  env: Env,
  hours: number,
  now = Date.now(),
): Promise<{ leads: Lead[]; messages: DigestMessage[] }> {
  const max = env.RADAR_DIGEST_MAX_LEADS;
  const minScore = env.RADAR_DIGEST_MIN_SCORE;
  const candidates = await store.listLeads({
    createdAfter: new Date(now - hours * 3_600_000).toISOString(),
    sort: 'score',
    limit: Math.max(100, max * 25),
  });
  const leads = selectDigestLeads(candidates, max, minScore, now);
  if (!leads.length) return { leads, messages: [] };
  const base = publicBase(env);
  return {
    leads,
    messages: [
      { text: formatDigestHeader(leads, hours, base) },
      ...leads.map((lead) => ({ text: formatDigestLead(lead, base, env), reply_markup: digestKeyboard(lead, base, env) })),
    ],
  };
}

export interface SendDigestOptions {
  /** Do not call Telegram: used by `radar digest --dry-run`. */
  dryRun?: boolean;
  /** Override the configured chat, e.g. to try a different group. */
  chatId?: string;
}

/** Send a digest round now, independently of the interval watermark. */
export async function sendDigestNow(deps: DigestDeps, hours: number, options: SendDigestOptions = {}): Promise<DigestSummary> {
  const chatId = options.chatId || deps.env.RADAR_DIGEST_CHAT_ID;
  const token = deps.env.TELEGRAM_BOT_TOKEN;
  if (!chatId || (!token && !options.dryRun)) return { sent: false, leads: 0, skipped: 'not_configured' };

  const { leads, messages } = await buildDigestMessages(deps.store, deps.env, hours);
  if (!messages.length) return { sent: false, leads: 0, skipped: 'nothing_new' };
  if (options.dryRun) return { sent: true, leads: leads.length, messages: messages.length };

  let sent = 0;
  try {
    for (const message of messages) {
      const result = await telegramApi(
        deps.env,
        'sendMessage',
        {
          chat_id: chatId,
          text: message.text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          ...(message.reply_markup ? { reply_markup: message.reply_markup } : {}),
        },
        deps.fetchImpl,
        15_000,
      );
      if (!result.ok) throw new Error(`telegram: ${result.status} ${result.description ?? ''}`.trim());
      sent += 1;
    }
  } catch (error) {
    deps.logger.warn('digest send failed', {
      sent,
      total: messages.length,
      error: error instanceof Error ? error.message : String(error),
    });
    return { sent: false, leads: leads.length, messages: sent, skipped: 'send_failed' };
  }
  deps.logger.info('digest sent', { leads: leads.length, messages: sent, chatId });
  return { sent: true, leads: leads.length, messages: sent };
}

/**
 * Periodic Telegram digest: top fresh leads every RADAR_DIGEST_INTERVAL_HOURS.
 * Enabled when RADAR_DIGEST_CHAT_ID and TELEGRAM_BOT_TOKEN are configured.
 * The first tick only sets the baseline so a fresh deploy does not resend history.
 */
export async function runDigestIfDue(deps: DigestDeps): Promise<DigestSummary> {
  const hours = deps.env.RADAR_DIGEST_INTERVAL_HOURS;
  const now = Date.now();
  if (lastDigestAt === undefined) {
    lastDigestAt = now;
    return { sent: false, leads: 0, skipped: 'not_due' };
  }
  if (now - lastDigestAt < hours * 3_600_000) return { sent: false, leads: 0, skipped: 'not_due' };

  // The watermark advances only after a successful send: a failed window is retried, not lost.
  const summary = await sendDigestNow(deps, hours);
  if (summary.skipped === 'not_configured' || summary.skipped === 'nothing_new') lastDigestAt = now;
  if (summary.sent) lastDigestAt = now;
  return summary;
}
