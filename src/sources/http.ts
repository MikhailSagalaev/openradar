import { assertSafeUrl, safeFetchImpl } from '../core/ssrf.ts';
import { readTextLimited } from '../net/body.ts';
import { fetchTextViaProxy } from '../net/proxy.ts';
import type { PollContext } from '../core/types.ts';

/**
 * POST of a JSON body to a JSON API: the Workday career API, unlike the other ATS
 * systems, lists its jobs only this way. The same SSRF and size rules as fetchText;
 * a proxy set for the source would not carry POSTs, so it goes direct.
 */
export async function postJsonText(
  ctx: PollContext,
  url: string,
  body: unknown,
  extraHeaders?: Record<string, string>,
  maxBytes?: number,
): Promise<string> {
  await assertSafeUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
  try {
    const response = await safeFetchImpl(ctx.fetchImpl)(url, {
      method: 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': ctx.userAgent,
        'Content-Type': 'application/json',
        Accept: extraHeaders?.Accept ?? 'application/json',
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return await readTextLimited(response, maxBytes);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A busy board answers these for a moment; they are not a verdict on the URL.
 * 503 and 504 are deliberately absent: 503 means the service is down (a retry just burns the
 * tick) and 504 is our own gateway timeout, already bounded by timeoutMs.
 */
const RETRYABLE_STATUS = new Set([429, 502]);
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 1_000;
const MAX_RETRY_WAIT_MS = 5_000;

export async function fetchText(
  ctx: PollContext,
  initialUrl: string,
  extraHeaders?: Record<string, string>,
  /** Body ceiling; the default fits any page or feed, a few APIs need more. */
  maxBytes?: number,
): Promise<string> {
  if (ctx.proxyUrl) {
    return fetchTextViaProxy(initialUrl, {
      proxyUrl: ctx.proxyUrl,
      userAgent: ctx.userAgent,
      timeoutMs: ctx.timeoutMs,
      headers: extraHeaders,
      maxBytes,
    });
  }

  let currentUrl = initialUrl;
  let redirects = 0;
  let attempt = 0;
  const maxRedirects = 5;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);

  try {
    while (redirects <= maxRedirects) {
      // Защита от SSRF: резолв DNS и проверка на запрещенные приватные IP
      await assertSafeUrl(currentUrl);

      const response = await safeFetchImpl(ctx.fetchImpl)(currentUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': ctx.userAgent,
          Accept: extraHeaders?.Accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
          ...extraHeaders,
        },
      });

      // Ручная обработка редиректов с валидацией целевого адреса
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`HTTP ${response.status} redirect without Location header from ${currentUrl}`);
        }
        redirects++;
        if (redirects > maxRedirects) {
          throw new Error(`Too many redirects (max ${maxRedirects})`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      if (!response.ok) {
        // A 502 from a busy board is transient: measured on the hub, hh.ru answered 502 to
        // 1 344 polls in a day, in bursts of ~110 a minute, while the very same URLs answered
        // 200 minutes later. Without a retry every one of those became a failed run and the
        // source lost its poll. Retry-After is honoured when the board sends it.
        if (RETRYABLE_STATUS.has(response.status) && attempt < MAX_ATTEMPTS) {
          const retryAfter = Number(response.headers.get('retry-after'));
          const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, MAX_RETRY_WAIT_MS)
            : Math.min(RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_WAIT_MS);
          attempt++;
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          if (controller.signal.aborted) throw new Error(`HTTP ${response.status} for ${currentUrl}`);
          continue;
        }
        throw new Error(`HTTP ${response.status} for ${currentUrl}`);
      }

      return await readTextLimited(response, maxBytes);
    }

    throw new Error(`Too many redirects (max ${maxRedirects})`);
  } finally {
    clearTimeout(timer);
  }
}
