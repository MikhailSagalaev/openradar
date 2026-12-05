import { describe, expect, it, vi } from 'vitest';
import {
  INDEXNOW_MAX_URLS,
  indexNowKeyUrl,
  isValidIndexNowKey,
  submitIndexNow,
} from '../src/net/indexnow.ts';

const SITE = 'https://openradar.fun';
const KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

describe('IndexNow', () => {
  it('accepts hex keys of 8–128 characters and rejects anything else', () => {
    expect(isValidIndexNowKey(KEY)).toBe(true);
    expect(isValidIndexNowKey('a1b2c3d')).toBe(false);
    expect(isValidIndexNowKey('ключ-с-кириллицей')).toBe(false);
    expect(isValidIndexNowKey('a'.repeat(129))).toBe(false);
    expect(isValidIndexNowKey('has space')).toBe(false);
  });

  it('serves the proof file at /{key}.txt on the site root', () => {
    expect(indexNowKeyUrl(SITE, KEY)).toBe(`${SITE}/${KEY}.txt`);
    expect(indexNowKeyUrl('https://openradar.fun/base/', KEY)).toBe(`${SITE}/${KEY}.txt`);
  });

  it('posts host, key, keyLocation and a deduplicated urlList', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 202 });
    });

    const result = await submitIndexNow({
      siteUrl: SITE,
      key: KEY,
      urls: [`${SITE}/leads/1`, `${SITE}/leads/1`, `${SITE}/leads/2`],
      fetchImpl: fetchImpl as never,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe(202);
    expect(result.submitted).toBe(2);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toContain('api.indexnow.org/indexnow');
    expect(call?.url).toContain(`key=${KEY}`);
    const body = JSON.parse(String(call?.init.body));
    expect(body.host).toBe('openradar.fun');
    expect(body.key).toBe(KEY);
    expect(body.keyLocation).toBe(`${SITE}/${KEY}.txt`);
    expect(body.urlList).toEqual([`${SITE}/leads/1`, `${SITE}/leads/2`]);
  });

  it('caps the batch at the IndexNow limit of 10 000 URLs', async () => {
    const urls = Array.from({ length: INDEXNOW_MAX_URLS + 25 }, (_, i) => `${SITE}/leads/${i}`);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    const result = await submitIndexNow({
      siteUrl: SITE,
      key: KEY,
      urls,
      fetchImpl: fetchImpl as never,
    });
    expect(result.submitted).toBe(INDEXNOW_MAX_URLS);
  });

  it('retries 429 and 5xx, and gives up after three attempts', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 429 }));
    const result = await submitIndexNow({
      siteUrl: SITE,
      key: KEY,
      urls: [`${SITE}/leads/1`],
      fetchImpl: fetchImpl as never,
      sleep: async () => {},
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('does not retry a 4xx: that is a configuration error, not load', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 403 }));
    const result = await submitIndexNow({
      siteUrl: SITE,
      key: KEY,
      urls: [`${SITE}/leads/1`],
      fetchImpl: fetchImpl as never,
      sleep: async () => {},
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(403);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('recovers when a retry finally succeeds', async () => {
    let attempt = 0;
    const fetchImpl = vi.fn(async () => {
      attempt += 1;
      return new Response(null, { status: attempt === 1 ? 503 : 202 });
    });
    const result = await submitIndexNow({
      siteUrl: SITE,
      key: KEY,
      urls: [`${SITE}/leads/1`],
      fetchImpl: fetchImpl as never,
      sleep: async () => {},
    });
    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('refuses an invalid key without touching the network', async () => {
    const fetchImpl = vi.fn();
    const result = await submitIndexNow({
      siteUrl: SITE,
      key: 'bad',
      urls: [`${SITE}/leads/1`],
      fetchImpl: fetchImpl as never,
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('treats an empty list as nothing to do', async () => {
    const fetchImpl = vi.fn();
    const result = await submitIndexNow({ siteUrl: SITE, key: KEY, urls: [], fetchImpl: fetchImpl as never });
    expect(result.ok).toBe(true);
    expect(result.submitted).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
