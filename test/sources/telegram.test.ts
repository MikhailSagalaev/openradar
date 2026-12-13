import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEAD_CHANNEL_AFTER_DAYS, DEFAULT_MAX_AGE_HOURS, parseTelegramPreview, telegramSource } from '../../src/sources/telegram.ts';
import { prepareRawLead } from '../../src/core/prepare.ts';
import { ingestRawLead } from '../../src/pipeline/ingest.ts';
import { createTestStore, makeSource, makeTestRuntime, pollContext, TEST_NOW } from '../helpers.ts';

/**
 * The t.me/s/ preview of a public channel. On production each poll re-read the channel's last
 * twenty posts (825,000 posts a week for 1,385 new ones), a limit kept the oldest of them,
 * service messages became leads, and the «Откликнуться» buttons were never read.
 */
function fixture(): string {
  return readFileSync(new URL('../fixtures/telegram-preview.html', import.meta.url), 'utf8');
}

const base = { sourceId: 's1', channel: 'jobs', limit: 30, notBefore: new Date(TEST_NOW.getTime() - DEFAULT_MAX_AGE_HOURS * 3600_000) };
const ids = (leads: Array<{ externalId?: string }>) => leads.map((lead) => lead.externalId);

describe('the Telegram preview page', () => {
  it('returns the newest post first and a limit keeps the newest', () => {
    const all = parseTelegramPreview(fixture(), base).leads;
    expect(ids(all)).toEqual(['tg:jobs:104', 'tg:jobs:103', 'tg:jobs:102', 'tg:jobs:101']);
    expect(ids(parseTelegramPreview(fixture(), { ...base, limit: 2 }).leads)).toEqual(['tg:jobs:104', 'tg:jobs:103']);
  });

  it('skips the channel log and posts older than three days', () => {
    const { leads, newestPostId, newestPublishedAt } = parseTelegramPreview(fixture(), base);
    expect(ids(leads)).not.toContain('tg:jobs:100');
    expect(ids(leads)).not.toContain('tg:jobs:105');
    expect(newestPostId).toBe(105);
    expect(newestPublishedAt).toBe('2026-10-05T11:00:00+00:00');
    // The age is the source's to set.
    expect(parseTelegramPreview(fixture(), { ...base, notBefore: undefined }).leads).toHaveLength(5);
  });

  it('reads an apply button as a link', () => {
    const [apply] = parseTelegramPreview(fixture(), base).leads.slice(-1);
    expect(apply?.links).toEqual([{ type: 'url', value: 'https://finder.work/vacancies/38781301?utm_source=telegram&utm_medium=messenger' }]);
    expect(apply?.relatedUrl).toBeUndefined();
    expect(apply?.title).toBe('Менеджер по развитию бизнеса / B2B Sales Manager (HR-услуги)');
    expect(apply?.url).toBe('https://t.me/jobs/101');
    expect(apply?.author).toBe('Jobs channel');
  });

  it('a preview of a job-board vacancy is the post own address', () => {
    const repost = parseTelegramPreview(fixture(), base).leads.find((lead) => lead.externalId === 'tg:jobs:102');
    expect(repost?.relatedUrl).toBe('https://hh.ru/vacancy/140247417');
    expect(repost?.links).toEqual([{ type: 'url', value: 'https://hh.ru/vacancy/140247417' }]);
  });

  it('a t.me button is a contact only when it says to write', () => {
    const { leads } = parseTelegramPreview(fixture(), base);
    expect(leads.find((lead) => lead.externalId === 'tg:jobs:103')?.links).toEqual([{ type: 'telegram', value: '@hr_anna' }]);
    // An invite link to a picture is neither a page nor a contact.
    expect(leads.find((lead) => lead.externalId === 'tg:jobs:104')?.links).toBeUndefined();
  });

  it('names the post, so every reader of the channel gives the same lead', () => {
    const post = parseTelegramPreview(fixture(), base).leads.find((lead) => lead.externalId === 'tg:jobs:101');
    expect(post?.sourceRef).toEqual({ platform: 'telegram', channel: 'jobs', channelTitle: 'Jobs channel', visibility: 'public', messageId: '101' });
  });

  it('reads the posts as t.me serves them: the class of every message is not a mark of a post without text', () => {
    // Taken from a live page. The release of 0.92.55 took no Telegram lead for an hour and a half.
    const message = (postId: number, text: string) => `<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="jobs/${postId}"><a class="tgme_widget_message_date"><time datetime="2026-10-21T10:0${postId}:00+00:00">10:0${postId}</time></a><div class="tgme_widget_message_text js-message_text" dir="auto">${text}</div></div></div>`;
    const page = `<html><body><div class="tgme_channel_history">${message(1, 'Нужен разработчик, бюджет 100 000 ₽')}${message(2, 'The poll is not supported by your version of Telegram Messenger.')}</div></body></html>`;
    const { leads, newestPostId } = parseTelegramPreview(page, base);
    expect(ids(leads)).toEqual(['tg:jobs:1']);
    expect(leads[0]?.url).toBe('https://t.me/jobs/1');
    expect(newestPostId).toBe(1);
  });

  it('reads the date of a video post, whose first time is the length of the video', () => {
    // Taken from a live page: 13 of the 20 posts of a channel are such, and came without a date.
    const page = `<html><body><div class="tgme_channel_history"><div class="tgme_widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="jobs/201"><div class="tgme_widget_message_video_player js-message_video_player"><time class="message_video_duration js-message_video_duration">1:02</time></div><div class="tgme_widget_message_text js-message_text" dir="auto">Ищем дизайнера, бюджет 80 000 ₽</div><a class="tgme_widget_message_date"><time datetime="2026-10-21T10:00:00+00:00">10:00</time></a></div></div></div></body></html>`;
    const [lead] = parseTelegramPreview(page, base).leads;
    expect(lead?.publishedAt).toBe('2026-10-21T10:00:00+00:00');
  });

  it('behind a cursor a limit keeps the oldest and leaves the cursor where it stopped', () => {
    const first = parseTelegramPreview(fixture(), { ...base, limit: 2, afterPostId: 100 });
    expect(ids(first.leads)).toEqual(['tg:jobs:102', 'tg:jobs:101']);
    expect(first.newestPostId).toBe(102);
    // The next poll starts there: nothing between the cursor and the page's end is lost.
    const second = parseTelegramPreview(fixture(), { ...base, limit: 2, afterPostId: 102 });
    expect(ids(second.leads)).toEqual(['tg:jobs:104', 'tg:jobs:103']);
    expect(second.newestPostId).toBe(105);
  });
});

describe('the Telegram source', () => {
  const html = fixture();
  let n = 0;
  const source = (config: Record<string, unknown> = {}) => makeSource({ id: `tg-source-${++n}`, kind: 'telegram', title: 'Jobs channel', config: { channel: '@jobs', ...config } });

  it('asks only for what came after the stored cursor', async () => {
    const store = createTestStore();
    const record = await store.createSource({ id: `tg-source-${++n}`, kind: 'telegram', title: 'Jobs channel', config: { channel: '@jobs' } });
    const ctx = { ...pollContext(html), store: store as never };
    const first = await telegramSource.poll!(record, ctx);
    expect(first).toHaveLength(4);
    // The cursor waits until the leads are stored.
    expect((await store.getSource(record.id))?.config.lastPostId).toBeUndefined();
    await ctx.commit!();
    expect((await store.getSource(record.id))?.config.lastPostId).toBe(105);
    // A restart reads the stored cursor: nothing is returned twice.
    const again = await telegramSource.poll!(makeSource({ ...record, config: { channel: '@jobs', lastPostId: 105 } }), { ...pollContext(html), store: store as never });
    expect(again).toHaveLength(0);
  });

  it('keeps the cursor while the leads are not stored', async () => {
    const first = await telegramSource.poll!(source(), pollContext(html));
    expect(first).toHaveLength(4);
    const second = await telegramSource.poll!(source({ lastPostId: 103 }), pollContext(html));
    expect(ids(second)).toEqual(['tg:jobs:104']);
  });

  it('fails a channel whose last post is three months old', async () => {
    const old = fixture().replaceAll('2026-10-21T', '2026-06-21T').replaceAll('2026-10-05T11:00:00+00:00', '2026-06-20T11:00:00+00:00');
    const first = parseTelegramPreview(old, { ...base, notBefore: new Date(TEST_NOW.getTime() - DEAD_CHANNEL_AFTER_DAYS * 86_400_000) });
    expect(first.newestPublishedAt).toBe('2026-06-20T11:00:00+00:00');
    await expect(telegramSource.poll!(source(), pollContext(old))).rejects.toThrow(/Telegram channel dead: last post \d+ days ago/);
  });

  it('a channel that posts photos without a caption is alive', async () => {
    // Its last post with a text is three months old, its last post is a photo of today.
    const old = fixture().replaceAll('2026-10-21T', '2026-06-21T').replaceAll('2026-10-05T11:00:00+00:00', '2026-06-20T11:00:00+00:00');
    await expect(telegramSource.poll!(source(), pollContext(old))).rejects.toThrow(/Telegram channel dead/);
    const photo = '<div class="tgme_widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="jobs/106"><a class="tgme_widget_message_date"><time datetime="2026-10-21T11:30:00+00:00">11:30</time></a></div></div>';
    const page = old.replace('</body>', `${photo}</body>`);
    const { newestPublishedAt, leads } = parseTelegramPreview(page, base);
    expect(newestPublishedAt).toBe('2026-10-21T11:30:00+00:00');
    // The texts are older than three days, the photo is not a lead.
    expect(leads).toHaveLength(0);
    await expect(telegramSource.poll!(source(), pollContext(page))).resolves.toHaveLength(0);
  });

  it('fails a channel without a public preview instead of returning nothing', async () => {
    // What t.me answers for a channel with the preview switched off, a private account and a
    // name that does not exist: 200, and not a post on the page.
    const page = (kind: string, name: string) => `<!DOCTYPE html><html><head><title>Telegram: ${kind} @${name}</title></head><body><div class="tgme_page_wrap"></div></body></html>`;
    const errors: string[] = [];
    for (const [kind, name, what] of [['View', 'yandexcareers', 'a channel without the web preview'], ['Contact', 'freeIT_job', 'private, missing, or without the web preview']]) {
      await telegramSource.poll!(source({ channel: name }), pollContext(page(kind!, name!))).catch((error: Error) => errors.push(error.message));
      expect(errors.at(-1)).toBe(`Telegram channel has no public preview: @${name} is ${what}`);
    }
  });
});

describe('a Telegram post with links', () => {
  const source = makeSource({ kind: 'telegram', title: 'Jobs channel', config: { channel: 'jobs' } });

  it('keeps its links with the contacts and apart from the cross-post merge', () => {
    const raw = parseTelegramPreview(fixture(), base).leads.find((lead) => lead.externalId === 'tg:jobs:102')!;
    const prepared = prepareRawLead(raw, source, TEST_NOW);
    expect(prepared.contacts).toEqual([{ type: 'url', value: 'https://hh.ru/vacancy/140247417' }]);
    expect(prepared.relatedCanonicalUrl).toBe('https://hh.ru/vacancy/140247417');
  });

  it('is one lead with the vacancy the board already delivered', async () => {
    const runtime = makeTestRuntime();
    const board = await runtime.store.createSource({ kind: 'rss', title: 'hh.ru', config: {} });
    const channel = await runtime.store.createSource({ kind: 'telegram', title: 'Jobs channel', config: { channel: 'jobs' } });
    const first = await ingestRawLead({
      sourceId: board.id, title: 'Backend-разработчик (Go)', text: 'Вакансия Backend-разработчик (Go), удалённо, от 250 000 ₽',
      url: 'https://hh.ru/vacancy/140247417',
    }, board, runtime);
    expect(first.status).toBe('inserted');
    const post = parseTelegramPreview(fixture(), base).leads.find((lead) => lead.externalId === 'tg:jobs:102')!;
    const second = await ingestRawLead({ ...post, sourceId: channel.id }, channel, runtime);
    expect(second.status).toBe('duplicate');
    expect(second.reasons).toEqual(['duplicate:related_url']);
  });
});
