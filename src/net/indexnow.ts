import { fetch as undiciFetch } from 'undici';
import { getProxyAgent } from './proxy.ts';

/**
 * IndexNow (indexnow.org): one POST tells Bing, Yandex, Seznam and Naver that URLs changed.
 *
 * The key proves the submitter controls the host: it must be served as `/{key}.txt` with the
 * key itself as the body. Search engines fetch that file once and remember it, so a wrong
 * answer does not fail loudly — it silently stops the notifications.
 *
 * Retry policy: a 202/200 is final. 429/5xx is retried twice with backoff — crawlers answer
 * these when their queue is full, not because the URL is wrong. 4xx is a configuration error
 * (bad key, host mismatch) and is reported, not retried.
 */

export interface IndexNowResult {
  ok: boolean;
  status: number;
  /** Number of URLs in the request; the body caps at 10 000 per IndexNow spec. */
  submitted: number;
  error?: string;
}

export const INDEXNOW_MAX_URLS = 10_000;

/** The key format the spec allows: 8–128 characters of hex, digits and dashes. */
export const INDEXNOW_KEY_PATTERN = /^[A-Za-z0-9-]{8,128}$/;

export function isValidIndexNowKey(key: string): boolean {
  return INDEXNOW_KEY_PATTERN.test(key);
}

/**
 * The URL that proves ownership, `https://host/{key}.txt`. Derived from the site root rather
 * than from the submitted URL: IndexNow checks the key file on the host of each URL.
 */
export function indexNowKeyUrl(siteUrl: string, key: string): string {
  return new URL(`/${key}.txt`, siteUrl).href;
}

export async function submitIndexNow(options: {
  siteUrl: string;
  key: string;
  urls: string[];
  fetchImpl?: typeof undiciFetch;
  /** Outbound proxy (RADAR_PROXY_URL); unset sends the request directly. */
  proxyUrl?: string;
  /** Injected for tests; production uses the real clock. */
  sleep?: (ms: number) => Promise<void>;
}): Promise<IndexNowResult> {
  const { siteUrl, key, urls } = options;
  const unique = [...new Set(urls)].slice(0, INDEXNOW_MAX_URLS);
  if (!unique.length) return { ok: true, status: 202, submitted: 0 };
  if (!isValidIndexNowKey(key)) {
    return { ok: false, status: 400, submitted: 0, error: 'invalid IndexNow key' };
  }

  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const host = new URL(siteUrl).host;
  const endpoint = `https://api.indexnow.org/indexnow?key=${encodeURIComponent(key)}`;
  const body = JSON.stringify({
    host,
    key,
    keyLocation: indexNowKeyUrl(siteUrl, key),
    urlList: unique,
  });
  const doFetch = options.fetchImpl ?? undiciFetch;
  const proxyUrl = options.proxyUrl;
  const dispatcher = proxyUrl ? getProxyAgent(proxyUrl) : undefined;
  let last: IndexNowResult = { ok: false, status: 0, submitted: 0, error: 'no attempt' };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await sleep(1000 * 2 ** attempt);
    try {
      const response = await doFetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body,
        ...(dispatcher ? { dispatcher } : {}),
      });
      const status = response.status;
      if (status === 200 || status === 202) {
        return { ok: true, status, submitted: unique.length };
      }
      last = { ok: false, status, submitted: unique.length, error: `HTTP ${status}` };
      if (status !== 429 && status < 500) return last;
    } catch (error) {
      last = {
        ok: false,
        status: 0,
        submitted: unique.length,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return last;
}
