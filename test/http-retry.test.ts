import { describe, expect, it } from 'vitest';
import { fetchText } from '../src/sources/http.ts';
import type { PollContext } from '../src/core/types.ts';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {}, child() { return silentLogger; } } as unknown as PollContext['logger'];

function context(fetchImpl: typeof fetch, timeoutMs = 5_000): PollContext {
  return {
    fetchImpl,
    userAgent: 'openradar-test/1.0',
    timeoutMs,
    logger: silentLogger,
    now: () => new Date('2026-12-07T00:00:00.000Z'),
  } as PollContext;
}

function answer(status: number, body = 'ok', headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

describe('fetchText retries a transient board failure', () => {
  it('returns the body after a 502 that clears on the next attempt', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return calls === 1 ? answer(502) : answer(200, '<rss>fresh</rss>');
    }) as unknown as typeof fetch;

    await expect(fetchText(context(fetchImpl), 'https://hh.ru/search/vacancy/rss?text=python')).resolves.toBe('<rss>fresh</rss>');
    expect(calls).toBe(2);
  });

  it('gives up after the attempts run out and names the status', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return answer(502);
    }) as unknown as typeof fetch;

    await expect(fetchText(context(fetchImpl), 'https://hh.ru/search/vacancy/rss?text=python')).rejects.toThrow('HTTP 502');
    expect(calls).toBe(3);
  });

  it('does not retry a 404: a missing page stays missing', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return answer(404);
    }) as unknown as typeof fetch;

    await expect(fetchText(context(fetchImpl), 'https://example.com/gone')).rejects.toThrow('HTTP 404');
    expect(calls).toBe(1);
  });

  it('honours Retry-After when the board sends one', async () => {
    let calls = 0;
    const started = Date.now();
    const fetchImpl = (async () => {
      calls++;
      return calls === 1 ? answer(429, 'slow down', { 'retry-after': '1' }) : answer(200, 'body');
    }) as unknown as typeof fetch;

    await expect(fetchText(context(fetchImpl), 'https://example.com/feed')).resolves.toBe('body');
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  }, 10_000);
});
