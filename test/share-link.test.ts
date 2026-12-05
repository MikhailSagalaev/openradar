import { describe, expect, it } from 'vitest';
import { isSharedLeadLink, leadShareUrl, shareToken } from '../src/core/share-link.ts';
import type { Lead } from '../src/core/types.ts';

const env = { RADAR_WEB_KEY_SECRET: 'test-secret', RADAR_ADMIN_TOKEN: 'other-secret' };
const noSecret = { RADAR_WEB_KEY_SECRET: undefined, RADAR_ADMIN_TOKEN: undefined };
const lead = {
  id: 'lead-1',
  createdAt: '2026-12-05T16:00:00.000Z',
  state: 'active' as const,
  status: 'delivered' as Lead['status'],
};

describe('signed group-digest links', () => {
  it('adds a token that verifies against the same lead', () => {
    const url = leadShareUrl(lead, env, 'https://openradar.fun/');
    expect(url).toMatch(/^https:\/\/openradar\.fun\/leads\/lead-1\?r=[\w-]+$/);
    expect(isSharedLeadLink(lead, new URL(url).searchParams.get('r') ?? undefined, env)).toBe(true);
  });

  it('rejects tampered tokens, other leads and hidden posts', () => {
    const token = shareToken(lead, env);
    expect(isSharedLeadLink(lead, `${token}x`, env)).toBe(false);
    expect(isSharedLeadLink({ ...lead, id: 'lead-2' }, token, env)).toBe(false);
    expect(isSharedLeadLink({ ...lead, createdAt: '2026-12-05T16:01:00.000Z' }, token, env)).toBe(false);
    expect(isSharedLeadLink({ ...lead, state: 'hidden_junk' }, token, env)).toBe(false);
    expect(isSharedLeadLink({ ...lead, status: 'rejected' }, token, env)).toBe(false);
  });

  it('falls back to a plain URL when no secret is configured', () => {
    expect(leadShareUrl(lead, noSecret, 'https://openradar.fun')).toBe('https://openradar.fun/leads/lead-1');
    expect(shareToken(lead, noSecret)).toBeUndefined();
    expect(isSharedLeadLink(lead, 'anything', noSecret)).toBe(false);
  });
});
