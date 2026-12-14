import { DECISION_QUESTIONS, decisionAction, parseDecision, scoreShift, type ModelDecision } from '../core/decisions.ts';
import { ReplayCache, idempotencyKey } from '../core/replay.ts';
import type { Store } from '../core/store.ts';
import type { Env, Logger } from '../core/types.ts';
import { truncate } from '../core/text.ts';
import { scrubContacts } from '../server/collector.ts';

/**
 * Asks the decision model about new posts in the background. Contacts are cut before a post
 * leaves the node, and posts of private channels never leave it. With RADAR_DECIDE_APPLY sure
 * answers act on the feed, and every step can be taken back on /admin/decisions.
 */

/**
 * Enough to tell what a post is: salary and contacts usually sit at the end, so the limit
 * must clear the long half of the corpus (2 500 characters cut 39% of posts mid-sentence).
 */
const MAX_TEXT = 6000;
const PARALLEL = 4;
/** An answer takes under a second. A silent connection stays silent, so a new one is quicker. */
const REQUEST_MS = 10_000;
const ATTEMPTS = 3;

function decideKey(env: Env): string | undefined {
  return env.RADAR_DECIDE_KEY ?? env.SUBQ_API_KEY;
}

/** Ordered, deduplicated pool: explicit override first, then the comma list, then the single key. */
export function decideKeys(env: Env): string[] {
  const raw = [env.RADAR_DECIDE_KEY, ...(env.SUBQ_API_KEYS?.split(',') ?? []), env.SUBQ_API_KEY];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const entry of raw) {
    const key = entry?.trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

/** A key that answers one of these is dead until the cooldown passes: bad key, no credits, no access. */
const KEY_DEAD = new Set([401, 402, 403]);
/**
 * A forbidden answer is about the route more often than about the key: on the production node
 * every key was refused at once five times a day and every key worked an hour later. So the
 * first refusal parks a key for minutes, and only an answer that keeps coming parks it longer.
 */
const FORBIDDEN_COOLDOWN_MIN = 5;
/** Too many requests is a limit of the minute; an hour's pause used to cost 59 of them. */
export const RATE_LIMIT_PAUSE_MS = 10 * 60_000;

export interface DecisionKeyPool {
  /** First key not parked, or undefined when every key is parked. */
  current(): string | undefined;
  /** Park a dead key; the next current() skips it until the cooldown passes. */
  park(key: string, status: number): void;
  /** The key answered: a later refusal counts as the first one again. */
  answered(key: string): void;
  /** Status that parked the most recent key — the batch's stop reason when all keys are parked. */
  parkedStatus(): number | undefined;
  /** Time until the first parked key is worth asking again; undefined while some key is free. */
  retryInMs(): number | undefined;
  readonly size: number;
}

/**
 * Shared across rounds so an exhausted key stays parked instead of being retried every batch.
 * SubQ credits are a prepaid balance with no timed reset, but a top-up (or a fresh grant on the
 * account) brings the same key back, so parked keys are retried once the cooldown passes.
 */
export function newDecisionKeys(env: Env, now: () => number = Date.now): DecisionKeyPool {
  const keys = decideKeys(env);
  const cooldownMs = (env.RADAR_DECIDE_KEY_COOLDOWN_MIN ?? 60) * 60_000;
  const parkedUntil = new Map<string, number>();
  const refusals = new Map<string, number>();
  let lastStatus: number | undefined;
  return {
    size: keys.length,
    current() {
      const at = now();
      for (const key of keys) {
        const until = parkedUntil.get(key);
        if (until === undefined) return key;
        if (until <= at) {
          parkedUntil.delete(key);
          return key;
        }
      }
      return undefined;
    },
    park(key, status) {
      // Four workers refused together are one answer, not four: the pause stays what the first one set.
      if (status === 403 && parkedUntil.has(key)) {
        lastStatus = status;
        return;
      }
      let pauseMs = cooldownMs;
      if (status === 403) {
        const strikes = (refusals.get(key) ?? 0) + 1;
        refusals.set(key, strikes);
        pauseMs = Math.min(cooldownMs, FORBIDDEN_COOLDOWN_MIN * 60_000 * 2 ** (strikes - 1));
      }
      parkedUntil.set(key, now() + pauseMs);
      lastStatus = status;
    },
    answered(key) {
      refusals.delete(key);
    },
    parkedStatus() {
      return lastStatus;
    },
    retryInMs() {
      const at = now();
      let soonest: number | undefined;
      for (const key of keys) {
        const until = parkedUntil.get(key);
        if (until === undefined || until <= at) return undefined;
        if (soonest === undefined || until < soonest) soonest = until;
      }
      return soonest === undefined ? undefined : soonest - at;
    },
  };
}

/** Never log a full key: the prefix is enough to tell the pool's keys apart. */
function maskKey(key: string): string {
  return `${key.slice(0, 10)}…`;
}

export function decisionsEnabled(env: Env): boolean {
  return Boolean(env.RADAR_DECIDE_ENABLED && decideKeys(env).length > 0);
}

export interface DecideDeps {
  store: Store;
  env: Env;
  logger: Logger;
  fetchImpl: typeof fetch;
  now?: () => Date;
  /** Idempotency cache for the paid call (plan 021E); the runner shares one across rounds. */
  replay?: ReplayCache<ModelDecision | number | undefined>;
  /** Key pool shared across rounds; without it the single configured key is used as before. */
  keys?: DecisionKeyPool;
}

export interface DecideSummary {
  asked: number;
  saved: number;
  failed: number;
  tokens: number;
  /** Replays served from the idempotency cache instead of paying the model again (plan 021E). */
  replayed: number;
  /** The service said to stop: no credits, a bad key or too many requests. */
  stopped?: number;
  /** When a stopped round should run again: until the first parked key is free, if the pool knows. */
  retryInMs?: number;
}

/** The text the model sees: contacts cut, and a long post cut at a word boundary. */
function modelState(lead: { title: string; text: string }): string {
  return scrubContacts(`${lead.title}\n\n${truncate(lead.text, MAX_TEXT)}`);
}

const STOP = new Set([401, 402, 403, 429]);

/**
 * Idempotency for the paid model call (plan 021E): keyed by model + the scrubbed payload, so
 * a retry or an overlapping round replays the cached answer instead of double-charging. The
 * durable answer lives in the store; this guards the in-flight window before it is saved.
 * The runner shares one cache across rounds; a caller without one gets a fresh cache.
 * Only answers are remembered: an HTTP status (a 429 above all) or an unparsable reply must
 * not stop every round for the whole window — the next round asks again.
 */
export function newDecisionReplay(): ReplayCache<ModelDecision | number | undefined> {
  return new ReplayCache<ModelDecision | number | undefined>({
    windowMs: 10 * 60_000,
    maxEntries: 5000,
    shouldCache: (value) => typeof value === 'object' && value !== null,
  });
}

async function askOne(lead: { id: string; title: string; text: string }, deps: DecideDeps): Promise<ModelDecision | number | undefined> {
  const { env } = deps;
  const state = modelState(lead);
  for (;;) {
    const key = deps.keys ? deps.keys.current() : decideKey(env);
    // Every key is parked: report the status that killed the last one without a network call.
    if (!key) return deps.keys?.parkedStatus() ?? 402;
    const response = await deps.fetchImpl(env.RADAR_DECIDE_URL!, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.RADAR_DECIDE_MODEL, state, questions: DECISION_QUESTIONS }),
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    if (!response.ok) {
      if (deps.keys && KEY_DEAD.has(response.status)) {
        deps.keys.park(key, response.status);
        deps.logger.warn('decision key parked, rotating', { key: maskKey(key), status: response.status, left: deps.keys.size });
        continue;
      }
      if (response.status >= 500) {
        throw new Error(`Transient decision HTTP ${response.status}`);
      }
      return response.status;
    }
    const decidedAt = (deps.now?.() ?? new Date()).toISOString();
    const decision = parseDecision(await response.json(), lead.id, env.RADAR_DECIDE_MODEL!, decidedAt);
    deps.keys?.answered(key);
    return decision;
  }
}

async function withRetry<T>(ask: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask();
    } catch (error) {
      if (attempt >= ATTEMPTS) throw error;
      const delay = Math.min(2000, 250 * Math.pow(2, attempt - 1));
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** Acts on stored answers. Each post once: an answer a person overruled stays overruled. */
export async function applyDecisions(deps: DecideDeps, limit: number): Promise<{ hidden: number; closed: number; moved: number; directed: number }> {
  const summary = { hidden: 0, closed: 0, moved: 0, directed: 0 };
  const { store, env } = deps;
  if (!env.RADAR_DECIDE_APPLY || !store.listDecisionsToApply || !store.markDecisionApplied) return summary;
  for (const { decision, score } of await store.listDecisionsToApply(limit)) {
    const action = decisionAction(decision);
    const shift = scoreShift(decision);
    if (action) {
      await store.setLeadDecision(decision.leadId, { state: action, decidedBy: 'model', reason: `model ${decision.model}: scam ${decision.scam.toFixed(2)}, closed ${decision.closed.toFixed(2)}, ${decision.kind}` });
      await store.updateLeadState!(decision.leadId, action);
      if (action === 'closed') summary.closed++;
      else summary.hidden++;
    }
    if (shift) {
      await store.updateLeadScore?.(decision.leadId, Math.max(0, Math.min(100, score + shift)));
      summary.moved++;
    }
    // A sure non-other direction fills an empty one or replaces "other" from the rules.
    if (
      decision.direction
      && decision.direction !== 'other'
      && (decision.directionConfidence ?? 0) >= 0.8
      && store.applyLeadDirection
    ) {
      await store.applyLeadDirection(decision.leadId, decision.direction);
      summary.directed++;
    }
    // Seniority grade from the model
    if (
      decision.grade
      && ['intern', 'junior', 'middle', 'senior', 'lead'].includes(decision.grade)
      && store.applyLeadGrade
    ) {
      await store.applyLeadGrade(decision.leadId, decision.grade);
    }
    // Only fill workplace when rules left it empty: SubQ remote is noul, not hybrid-aware.
    if (decision.remote !== undefined && store.applyLeadWorkplace) {
      let wp: 'remote' | 'hybrid' | 'onsite' | undefined;
      if (typeof decision.remote === 'string') {
        const val = decision.remote.toLowerCase();
        wp = val === 'office' || val === 'onsite'
          ? 'onsite'
          : val === 'hybrid'
          ? 'hybrid'
          : 'remote';
      } else if (typeof decision.remote === 'number') {
        if (decision.remote >= 0.8) wp = 'remote';
        else if (decision.remote <= 0.2) wp = 'onsite';
      }
      if (wp) {
        await store.applyLeadWorkplace(decision.leadId, wp, wp === 'remote');
      }
    }
    await store.markDecisionApplied(decision.leadId, action ?? 'scored');
  }
  return summary;
}

export async function runDecisions(deps: DecideDeps, limit: number): Promise<DecideSummary> {
  const summary: DecideSummary = { asked: 0, saved: 0, failed: 0, tokens: 0, replayed: 0 };
  if (!decisionsEnabled(deps.env) || !deps.store.listLeadsToDecide || !deps.store.saveModelDecision) return summary;
  const leads = await deps.store.listLeadsToDecide(limit);
  const replay = deps.replay ?? newDecisionReplay();
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < leads.length && summary.stopped === undefined) {
      const lead = leads[next++]!;
      summary.asked++;
      try {
        // The paid call is idempotent: same model + scrubbed payload replays, never re-bills.
        const payload = modelState(lead);
        const key = idempotencyKey(deps.env.RADAR_DECIDE_MODEL ?? 'model', payload);
        const { value: answer, replayed } = await replay.run(key, () => withRetry(() => askOne(lead, deps)));
        if (replayed) summary.replayed++;
        if (typeof answer === 'number') {
          summary.failed++;
          if (STOP.has(answer)) summary.stopped = answer;
          else deps.logger.warn('decision refused', { status: answer });
        } else if (answer) {
          // The cached answer is about the text, not the post: another post with the same
          // text gets it under its own id, so neither post stays undecided.
          const decision = answer.leadId === lead.id
            ? answer
            : { ...answer, leadId: lead.id, decidedAt: (deps.now?.() ?? new Date()).toISOString() };
          await deps.store.saveModelDecision!(decision);
          summary.saved++;
          summary.tokens += answer.tokens;
        } else {
          summary.failed++;
        }
      } catch (error) {
        summary.failed++;
        deps.logger.warn('decision failed', { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }));
  if (summary.stopped !== undefined) summary.retryInMs = deps.keys?.retryInMs();
  return summary;
}
