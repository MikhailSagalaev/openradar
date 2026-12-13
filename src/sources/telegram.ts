import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';
import { normalizeContact } from '../core/contacts.ts';
import { isJobBoardUrl } from '../core/prepare.ts';
import { firstLine } from '../core/text.ts';
import type { Contact, PollContext, RawLead, SourceAdapter } from '../core/types.ts';
import { fetchText } from './http.ts';
import { fetchTextViaProxy, resolveProxyUrl } from '../net/proxy.ts';

function normalizeChannel(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\/t\.me\/(s\/)?/i, '')
    .replace(/^@/, '')
    .replace(/\/+$/, '');
}

/** A channel whose newest post is this old is dead; the hygiene check switches it off. */
export const DEAD_CHANNEL_AFTER_DAYS = 90;
/**
 * Posts older than this never reach the feed. A preview is the channel's last twenty posts
 * whatever their age: on production a third of the Telegram leads were days or years old, the
 * first poll of an abandoned channel adding twenty of them at a time.
 */
export const DEFAULT_MAX_AGE_HOURS = 72;
/** Links one post may add: its buttons and its link preview. */
const MAX_LINKS = 4;

/** «Channel created», «Channel name was changed»: the channel's log, not a post. */
const SERVICE_TEXT = /^(?:Channel|Group|Supergroup) (?:created|history cleared|name was changed|photo (?:updated|changed)|description (?:updated|changed)|signed messages (?:enabled|disabled))\b/i;
/** A poll or a quiz, which the preview cannot show: the page says so in place of the text. */
const UNSUPPORTED_TEXT = /not supported by (?:your version of )?Telegram|не поддерживается (?:вашей версией )?Telegram/i;
/** A file the post is attached to: a link to it is not a way to answer. */
const MEDIA_PATH = /\.(?:jpe?g|png|gif|webp|svg|mp4|mpeg|mov|webm|avi|mp3|ogg|m4a)\b/i;
/** A button that leads to another community, not to the person to write to. */
const COMMUNITY_BUTTON = /канал|чат|групп|обсуд|телеграм|telegram|\btg\b|channel|group|community|discussion|join/i;
/** A t.me button that opens a dialogue with a person or a bot. */
const WRITE_BUTTON = /отклик|откликн|написать|ответить|заявк|резюм|контакт|связ|личн|сообщен|\bcv\b|contact|apply|respond|write|message|\bdm\b|send/i;

/**
 * The link behind a button. An invite link, a link to a post or to the channel itself is
 * navigation; a bare t.me username is whom to write to; anything else is where to apply.
 */
function contactFromButton(href: string | undefined, label: string, channel: string): Contact | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (/(?:^|\.)t\.me$|telegram\.me$/i.test(url.hostname)) {
    // A bot deep link (t.me/bot?start=…), a post or an invite link is not a username.
    const name = /^\/([A-Za-z][A-Za-z0-9_]{3,31})\/?$/.exec(url.pathname)?.[1];
    if (!name || url.search || name.toLowerCase() === channel.toLowerCase()) return null;
    if (!WRITE_BUTTON.test(label)) return null;
    return normalizeContact('telegram', name);
  }
  if (COMMUNITY_BUTTON.test(label) || MEDIA_PATH.test(url.pathname)) return null;
  return normalizeContact('url', url.href);
}

/** The page a link preview points at, when it is a page and not a file or another chat. */
function previewPage(href: string | undefined): string | undefined {
  if (!href || href.length > 500) return undefined;
  try {
    const url = new URL(href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (/(?:^|\.)t\.me$|telegram\.me$|telesco\.pe$/i.test(url.hostname) || MEDIA_PATH.test(url.pathname)) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

export interface TelegramPreviewOptions {
  sourceId: string;
  channel: string;
  limit: number;
  /** Highest post id already returned; posts up to it are skipped. */
  afterPostId?: number;
  /** Posts published before this moment are skipped. */
  notBefore?: Date;
}

export interface TelegramPreview {
  leads: RawLead[];
  /** The newest post of the page, whatever the filters kept; behind a lagging cursor, of the posts returned. */
  newestPostId?: number;
  /** The date of the page's last post, with a text or without one. */
  newestPublishedAt?: string;
}

/**
 * The posts of a t.me/s/ preview page. The page lists the channel's last twenty posts from the
 * oldest to the newest, so the newest come first: a limit keeps the newest, not the oldest.
 */
export function parseTelegramPreview(html: string, options: TelegramPreviewOptions): TelegramPreview {
  // As text, before parsing: a replaced node can be lost next to inline tags.
  const $ = cheerio.load(html.replace(/<br\s*\/?>/gi, '\n'));
  const channelTitle = $('.tgme_channel_info_header_title').text().trim() || options.channel;
  const channel = options.channel;
  const posts: Array<{ postId?: number; publishedAt?: string; build: () => RawLead }> = [];
  // The date of the page's last post, a photo without a caption included.
  let newestPublishedAt: string | undefined;

  $('.tgme_widget_message_wrap').each((_index, element) => {
    // text_not_supported_wrap is on every message of the page, not on the ones without text:
    // skipping by it left not a single post (the release of 0.92.55 took no Telegram lead).
    const message = $(element).find('.tgme_widget_message');
    if (message.hasClass('service_message')) return;
    // A video post carries a second <time> for the length of the video, and it comes first:
    // read without the attribute, 13 of the 20 posts of a live channel had no date at all.
    const publishedAt = $(element).find('time[datetime]').first().attr('datetime') ?? undefined;
    if (publishedAt) newestPublishedAt = publishedAt;
    const textEl = message.find('.tgme_widget_message_text');
    // text() joins blocks with nothing between them: «рублейПредстоит».
    textEl.find('p, div, li, blockquote, pre, h1, h2, h3, h4').after('\n');
    const text = textEl.text().trim();
    if (!text || SERVICE_TEXT.test(text) || UNSUPPORTED_TEXT.test(text)) return;

    const postAttr = message.attr('data-post') ?? '';
    const parsed = postAttr.includes('/') ? Number(postAttr.split('/').pop()) : NaN;
    const postId = Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;

    posts.push({
      postId,
      publishedAt,
      build: () => {
        // «Откликнуться» buttons and the link preview under the post: where the post sends the
        // reader. They were never read, and 62% of Telegram leads had no contact at all.
        const links: Contact[] = [];
        const add = (contact: Contact | null): void => {
          if (contact && links.length < MAX_LINKS && !links.some((c) => c.type === contact.type && c.value === contact.value)) links.push(contact);
        };
        for (const button of message.find('.tgme_widget_message_inline_button').toArray()) {
          add(contactFromButton($(button).attr('href'), $(button).text().trim(), channel));
        }
        // A preview of a vacancy on a job board is the post's own address: the same vacancy
        // arrives from the board's feed too, and the two are one lead.
        let relatedUrl: string | undefined;
        for (const preview of message.find('a.tgme_widget_message_link_preview').toArray()) {
          const page = previewPage($(preview).attr('href'));
          if (!page) continue;
          if (isJobBoardUrl(page)) relatedUrl ??= page;
          add(normalizeContact('url', page));
        }
        const hash = createHash('sha1').update(text).digest('hex').slice(0, 10);
        return {
          sourceId: options.sourceId,
          externalId: `tg:${channel}:${postId || hash}`,
          url: postAttr ? `https://t.me/${postAttr}` : `https://t.me/${channel}`,
          title: firstLine(text, 140),
          text,
          author: channelTitle,
          publishedAt,
          ...(links.length ? { links } : {}),
          ...(relatedUrl ? { relatedUrl } : {}),
          // The same post is one lead whatever source delivered it, a personal reader included.
          ...(postId ? { sourceRef: { platform: 'telegram', channel, channelTitle, visibility: 'public' as const, messageId: String(postId) } } : {}),
          raw: { channel, postId },
        };
      },
    });
  });

  const preview: TelegramPreview = { leads: [] };
  const after = options.afterPostId ?? 0;
  const last = posts.at(-1);
  preview.newestPostId = last?.postId;
  preview.newestPublishedAt = newestPublishedAt;
  const fresh = posts.filter((post) => {
    if (post.postId !== undefined && post.postId <= after) return false;
    return !(post.publishedAt && options.notBefore && Date.parse(post.publishedAt) < options.notBefore.getTime());
  });
  // More new posts than the limit keeps, behind a cursor: the oldest go first and the cursor
  // stops at what was returned, so the rest are still ahead of the next poll. The newest with
  // the cursor at the page's end lost the posts between them for good.
  const catchingUp = fresh.length > options.limit && after > 0;
  const kept = catchingUp ? fresh.slice(0, options.limit) : fresh.slice(-options.limit);
  if (catchingUp) {
    preview.newestPostId = kept.reduce<number | undefined>(
      (newest, post) => (post.postId !== undefined && (newest === undefined || post.postId > newest) ? post.postId : newest),
      undefined,
    ) ?? preview.newestPostId;
  }
  preview.leads = kept.reverse().map((post) => post.build());
  return preview;
}

/**
 * A channel without the web preview, a private account, a name that does not exist: t.me leaves
 * the preview address for a page of its own, 200 and not a post in it. Polled twice an hour,
 * such a source never yields and never fails; on production it sat at zero for weeks.
 */
export function noPublicPreview(html: string): string | undefined {
  if (html.includes('tgme_channel_history')) return undefined;
  const page = /<title>Telegram:\s*(View|Contact)\s*@([^<]+)<\/title>/i.exec(html);
  if (!page) return undefined;
  // «Contact @name» is also what a public group with the preview switched off answers with.
  const what = page[1]!.toLowerCase() === 'view' ? 'a channel without the web preview' : 'private, missing, or without the web preview';
  return `Telegram channel has no public preview: @${page[2]!.trim()} is ${what}`;
}

/** Highest post id already returned, per source: a poll asks only for what came after it. */
const cursors = new Map<string, number>();

export const telegramSource: SourceAdapter = {
  kind: 'telegram',
  access: 'public',
  description:
    'Public Telegram channel through the t.me/s/ preview. Read-only, no account required.',
  risks: [
    'Telegram may rate-limit or change the preview markup',
    'private channels are not readable this way',
    'the preview is the last twenty posts: a channel posting more than that between two polls loses some',
  ],
  defaultPollIntervalSec: 1800, // 30 minutes: telegram channels post a few times a day; avoids 429 rate limits
  async poll(source, ctx): Promise<RawLead[]> {
    const rawChannel =
      typeof source.config.channel === 'string'
        ? source.config.channel
        : typeof source.config.url === 'string'
          ? source.config.url
          : '';
    const channel = normalizeChannel(rawChannel);
    if (!channel) throw new Error('Telegram source requires config.channel');

    // RADAR_PROXY_URL (or per-source config.proxyUrl) routes the fetch through
    // a proxy: required on hosts where t.me is network-blocked.
    const proxyUrl = resolveProxyUrl(source.config);
    const html = proxyUrl
      ? await fetchTextViaProxy(`https://t.me/s/${channel}`, {
          proxyUrl,
          userAgent: ctx.userAgent,
          timeoutMs: ctx.timeoutMs,
        })
      : await fetchText(ctx, `https://t.me/s/${channel}`);
    const noPreview = noPublicPreview(html);
    if (noPreview) throw new Error(noPreview);

    const maxAgeHours = Number(source.config.maxAgeHours) > 0 ? Number(source.config.maxAgeHours) : DEFAULT_MAX_AGE_HOURS;
    const afterPostId = cursors.get(source.id) ?? (typeof source.config.lastPostId === 'number' ? source.config.lastPostId : 0);
    const preview = parseTelegramPreview(html, {
      sourceId: source.id,
      channel,
      limit: Math.max(1, Math.min(Number(source.config.limit ?? 30), 100)),
      afterPostId,
      notBefore: new Date(ctx.now().getTime() - maxAgeHours * 3600_000),
    });
    // A channel that stopped posting years ago is still polled twice an hour; its newest post says so.
    if (preview.newestPublishedAt) {
      const ageDays = (ctx.now().getTime() - Date.parse(preview.newestPublishedAt)) / 86_400_000;
      if (ageDays >= DEAD_CHANNEL_AFTER_DAYS) {
        throw new Error(`Telegram channel dead: last post ${Math.floor(ageDays)} days ago (${preview.newestPublishedAt.slice(0, 10)})`);
      }
    }

    const newest = preview.newestPostId;
    if (newest !== undefined && newest > afterPostId) {
      // Kept only once the leads are stored: a poll that fails on the way to the database repeats.
      ctx.commit = async () => {
        cursors.set(source.id, newest);
        if (ctx.store?.updateSource && ctx.store.getSource) {
          const fresh = (await ctx.store.getSource(source.id)) ?? source;
          await ctx.store.updateSource(source.id, { config: { ...fresh.config, lastPostId: newest } }).catch(() => {});
        }
      };
    }
    return preview.leads;
  },
};
