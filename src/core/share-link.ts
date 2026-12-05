import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Env, Lead } from './types.ts';

/**
 * A signed link for leads shared to Telegram before the viewer tier delay has passed.
 * It opens the public card immediately but does not unlock contacts: contact projection still
 * follows the viewer tier. Without a secret the link degrades to the ordinary delayed URL.
 */
const CONTEXT = 'radar-group-digest-share';

type SecretEnv = Pick<Env, 'RADAR_WEB_KEY_SECRET' | 'RADAR_ADMIN_TOKEN'>;

function signingSecret(env: SecretEnv): string | undefined {
  return env.RADAR_WEB_KEY_SECRET?.trim() || env.RADAR_ADMIN_TOKEN?.trim() || undefined;
}

export function shareToken(lead: Pick<Lead, 'id' | 'createdAt'>, env: SecretEnv): string | undefined {
  const secret = signingSecret(env);
  if (!secret) return undefined;
  return createHmac('sha256', secret)
    .update(`${CONTEXT}\u0000${lead.id}\u0000${lead.createdAt}`)
    .digest('base64url');
}

/** Lead URL used in group messages; carries a signature when the operator configured a secret. */
export function leadShareUrl(lead: Pick<Lead, 'id' | 'createdAt'>, env: SecretEnv, publicUrl: string): string {
  const base = (publicUrl || 'https://openradar.fun').replace(/\/+$/, '');
  const url = `${base}/leads/${encodeURIComponent(lead.id)}`;
  const token = shareToken(lead, env);
  return token ? `${url}?r=${token}` : url;
}

/** A shared card stays readable early only while it is a live, non-rejected offer. */
export function isSharedLeadLink(lead: Pick<Lead, 'id' | 'createdAt' | 'state' | 'status'>, token: string | undefined, env: SecretEnv): boolean {
  const state = lead.state ?? 'active';
  if ((state !== 'active' && state !== 'closed') || lead.status === 'rejected') return false;
  const expected = shareToken(lead, env);
  if (!expected || !token) return false;
  const actual = Buffer.from(token);
  const reference = Buffer.from(expected);
  return actual.length === reference.length && timingSafeEqual(actual, reference);
}
