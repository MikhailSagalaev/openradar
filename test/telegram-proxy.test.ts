import { describe, expect, it, vi } from 'vitest';

const proxyAgentUrls: string[] = [];

vi.mock('undici', () => ({
  fetch: vi.fn(async () => new Response(JSON.stringify({ ok: true, result: { username: 'openradarsbot' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })),
  ProxyAgent: class {
    constructor(url: string) {
      proxyAgentUrls.push(url);
    }
  },
}));

import { telegramApi } from '../src/pipeline/subscriptions.ts';

describe('telegramApi proxy selection', () => {
  it('passes one proxy URL from a list to ProxyAgent', async () => {
    const result = await telegramApi(
      {
        TELEGRAM_BOT_TOKEN: 'bot-token',
        RADAR_PROXY_URL: 'http://127.0.0.1:9180, http://127.0.0.1:9080',
      } as never,
      'getMe',
      {},
    );

    expect(result.ok).toBe(true);
    expect(proxyAgentUrls).toContain('http://127.0.0.1:9180');
    expect(proxyAgentUrls.every((url) => !url.includes(','))).toBe(true);
  });
});
