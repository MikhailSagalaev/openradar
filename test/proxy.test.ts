import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROXY_DOWN_MS, ProxyUnavailableError, fetchTextViaProxy, resetProxyHealth, resolveProxyUrl, selectProxyUrl, sourceProxyUrl } from '../src/net/proxy.ts';
import { BROKEN_AFTER, shouldQuarantineSource } from '../src/core/source-health.ts';
import type { SourceHealth, SourceRecord } from '../src/core/types.ts';

const loop = vi.hoisted(() => ({ frozen: false }));
// Before it blames the proxy, the breaker asks whether the loop itself stood still; the test answers.
vi.mock('../src/core/memory.ts', async (load) => ({
  ...await load<typeof import('../src/core/memory.ts')>(),
  frozeJustNow: () => loop.frozen,
}));

/**
 * Every Telegram source is read through one proxy, and t.me is blocked without it. When the
 * proxy went down (30.11–04.12) each of 165 polls waited out its own timeout one after another,
 * a 502 from the far end was never retried, and nothing skipped the dead proxy.
 */
const refused = () => Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
const options = { proxyUrl: 'http://proxy.test:8080', userAgent: 'radar-test', timeoutMs: 5_000 };

describe('source proxy', () => {
  const saved = process.env.RADAR_PROXY_URL;
  beforeEach(() => resetProxyHealth());
  afterEach(() => {
    vi.useRealTimers();
    if (saved === undefined) delete process.env.RADAR_PROXY_URL;
    else process.env.RADAR_PROXY_URL = saved;
  });

  it('is opt-in per source', () => {
    process.env.RADAR_PROXY_URL = 'http://127.0.0.1:9080';
    expect(sourceProxyUrl({ url: 'https://example.com/rss' })).toBeUndefined();
    expect(sourceProxyUrl({ proxy: true })).toBe('http://127.0.0.1:9080');
    expect(sourceProxyUrl({ proxy: true, proxyUrl: 'http://proxy.local:8080' })).toBe('http://proxy.local:8080');
    delete process.env.RADAR_PROXY_URL;
    expect(sourceProxyUrl({ proxy: true })).toBeUndefined();
  });

  it('rotates through comma-separated proxy list round-robin', () => {
    process.env.RADAR_PROXY_URL = 'http://127.0.0.1:9081, http://127.0.0.1:9082, http://127.0.0.1:9083';
    const first = resolveProxyUrl();
    const second = resolveProxyUrl();
    const third = resolveProxyUrl();
    const fourth = resolveProxyUrl();

    expect([first, second, third]).toEqual([
      'http://127.0.0.1:9081',
      'http://127.0.0.1:9082',
      'http://127.0.0.1:9083',
    ]);
    expect(fourth).toBe('http://127.0.0.1:9081');
  });

  // A cloud relay and Tor behind it: the relay takes every request while it works, and Tor is
  // used only while the relay's circuit is open. Shared round-robin, half the polls would still
  // leave through Tor.
  it('with RADAR_PROXY_FALLBACK the first proxy that is up takes every request', async () => {
    process.env.RADAR_PROXY_URL = 'http://127.0.0.1:9180, http://127.0.0.1:9080';
    process.env.RADAR_PROXY_FALLBACK = 'true';
    try {
      expect([resolveProxyUrl(), resolveProxyUrl(), resolveProxyUrl()]).toEqual([
        'http://127.0.0.1:9180',
        'http://127.0.0.1:9180',
        'http://127.0.0.1:9180',
      ]);
      const relay = { ...options, proxyUrl: 'http://127.0.0.1:9180' };
      const failing = (async () => {
        throw refused();
      }) as unknown as typeof fetch;
      await expect(fetchTextViaProxy('https://t.me/s/jobs', relay, failing)).rejects.toThrow('fetch failed');
      await expect(fetchTextViaProxy('https://t.me/s/jobs', relay, failing)).rejects.toThrow('fetch failed');
      expect([resolveProxyUrl(), resolveProxyUrl()]).toEqual(['http://127.0.0.1:9080', 'http://127.0.0.1:9080']);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + PROXY_DOWN_MS + 1);
      expect(resolveProxyUrl()).toBe('http://127.0.0.1:9180');
    } finally {
      vi.useRealTimers();
      delete process.env.RADAR_PROXY_FALLBACK;
    }
  });

  it('handles empty or whitespace raw proxy strings', () => {
    expect(selectProxyUrl('')).toBe('');
    expect(selectProxyUrl('   ')).toBe('');
    expect(selectProxyUrl('http://single.local:8080')).toBe('http://single.local:8080');
  });
});

describe('a fetch through the proxy', () => {
  beforeEach(() => {
    resetProxyHealth();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('retries a 502 once and returns the body after a 200', async () => {
    const bodies = [new Response('busy', { status: 502 }), new Response('<html>ok</html>', { status: 200 })];
    let calls = 0;
    const fetchImpl = (async () => bodies[calls++]!) as unknown as typeof fetch;
    const pending = fetchTextViaProxy('https://t.me/s/jobs', options, fetchImpl);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toBe('<html>ok</html>');
    expect(calls).toBe(2);
  });

  it('names the status when the retries are refused too', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response('busy', { status: 502 });
    }) as unknown as typeof fetch;
    const outcome = fetchTextViaProxy('https://t.me/s/jobs', options, fetchImpl).then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    // The same budget as fetchText: the first try and two retries.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await outcome).toBe('HTTP 502 for https://t.me/s/jobs');
    expect(calls).toBe(3);
  });

  it('a proxy that refuses twice is skipped for two minutes, then tried again', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      throw refused();
    }) as unknown as typeof fetch;
    // The first two polls see the proxy's own error.
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, fetchImpl)).rejects.toThrow('fetch failed');
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, fetchImpl)).rejects.toThrow('fetch failed');
    // The rest of the tick does not wait out a timeout it cannot survive.
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, fetchImpl)).rejects.toBeInstanceOf(ProxyUnavailableError);
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, fetchImpl)).rejects.toThrow('Proxy unavailable: http://proxy.test:8080');
    expect(calls).toBe(2);
    // Half-open after the pause: the next request goes through.
    vi.setSystemTime(Date.now() + PROXY_DOWN_MS + 1);
    const recovered = (async () => new Response('back', { status: 200 })) as unknown as typeof fetch;
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, recovered)).resolves.toBe('back');
  });

  it('one refused connection is not an outage', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      if (++calls === 1) throw refused();
      return new Response('fine', { status: 200 });
    }) as unknown as typeof fetch;
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, fetchImpl)).rejects.toThrow('fetch failed');
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, fetchImpl)).resolves.toBe('fine');
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, fetchImpl)).resolves.toBe('fine');
  });

  it('does not blame the proxy for requests that timed out while the loop stood still', async () => {
    // Every freeze of the loop timed out all that was in flight at once, the breaker read it as a
    // dead proxy, and the decisions of the next two minutes failed on the spot.
    const timedOut = (async () => {
      throw Object.assign(new Error('This operation was aborted due to timeout'), { name: 'TimeoutError' });
    }) as unknown as typeof fetch;
    loop.frozen = true;
    for (let i = 0; i < 4; i++) await expect(fetchTextViaProxy('https://t.me/s/jobs', options, timedOut)).rejects.toThrow('aborted');
    loop.frozen = false;
    // Not one of them counted: the proxy is still tried, and two of its own failures open the breaker.
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, timedOut)).rejects.toThrow('aborted');
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, timedOut)).rejects.toThrow('aborted');
    await expect(fetchTextViaProxy('https://t.me/s/jobs', options, timedOut)).rejects.toBeInstanceOf(ProxyUnavailableError);
  });

  it('round-robin skips the proxy whose circuit is open', async () => {
    const dead = { ...options, proxyUrl: 'http://dead.test:8080' };
    const failing = (async () => {
      throw refused();
    }) as unknown as typeof fetch;
    await expect(fetchTextViaProxy('https://t.me/s/jobs', dead, failing)).rejects.toThrow('fetch failed');
    await expect(fetchTextViaProxy('https://t.me/s/jobs', dead, failing)).rejects.toThrow('fetch failed');
    const list = 'http://dead.test:8080, http://live.test:8080';
    expect([selectProxyUrl(list), selectProxyUrl(list), selectProxyUrl(list)]).toEqual([
      'http://live.test:8080',
      'http://live.test:8080',
      'http://live.test:8080',
    ]);
  });

  it('the proxy outage never switches a source off', () => {
    const source = { id: 's', kind: 'telegram', title: 'Jobs', enabled: true, config: { channel: 'jobs' }, createdAt: '', updatedAt: '' } as SourceRecord;
    const error = 'Proxy unavailable: http://proxy.test:8080 (retrying in 120 s)';
    const health: SourceHealth = {
      source,
      lastRun: { id: 'r', sourceId: 's', startedAt: '', found: 0, inserted: 0, duplicates: 0, rejected: 0, delivered: 0, error },
      last24h: { found: 0, inserted: 0, duplicates: 0, rejected: 0, delivered: 0, errors: 20, runs: 20 },
      successRate: 0,
      failedInRow: BROKEN_AFTER + 5,
    };
    expect(shouldQuarantineSource(health)).toEqual({ quarantine: false });
    // The same day of failures with any other error is a dead source.
    expect(shouldQuarantineSource({ ...health, lastRun: { ...health.lastRun!, error: 'HTTP 502 for https://t.me/s/jobs' } }).quarantine).toBe(true);
  });
});
