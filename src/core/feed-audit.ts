import type { LeadType } from './types.ts';
import { detectPostLang } from './text.ts';
import { normalizeSalary } from './salary.ts';
import { isGigBoardUrl, isJobBoardUrl } from './prepare.ts';

/** The slice of a public feed post the audit reads (see scripts/capture-feed-fixture.mjs). */
export interface AuditedPost {
  id?: string;
  type?: string;
  title?: string;
  text?: string;
  url?: string;
  currency?: string;
  paymentPeriod?: string;
  publishedAt?: string;
}

/** One post that shows a defect, small enough to print in a report. */
export interface AuditExample {
  id?: string;
  title: string;
  url?: string;
  stored: string;
  recomputed: string;
}

export interface AuditShare {
  count: number;
  /** `count / total`, or 0 on an empty feed. */
  share: number;
  examples: AuditExample[];
}

export interface FeedAudit {
  total: number;
  /** Posts by the `type` stored on them. */
  storedTypes: Record<string, number>;
  /** Posts by the `paymentPeriod` stored on them. */
  storedPeriods: Record<string, number>;
  /** Posts by the language of the post itself. */
  languages: Record<string, number>;
  /** The stored pay period disagrees with what the current rules read from the text. */
  payPeriodDrift: AuditShare;
  /** A job-board post stored as an order: the defect class behind a vacancy shown as a gig. */
  jobBoardAsGig: AuditShare;
  /**
   * A post whose script is not Cyrillic: the external-market share as far as the tag can tell.
   *
   * `detectPostLang` splits Cyrillic from Latin and nothing more, so a Spanish or Portuguese
   * post is tagged `en`. This share therefore measures "written in Latin script", not "written
   * in English"; telling the two apart needs a real language detector (plan 022, wave 2).
   */
  latinScript: AuditShare & { byHost: Array<{ host: string; count: number; other: number }> };
}

const EXAMPLES = 5;

function hostOf(url: string | undefined): string {
  if (!url) return '(none)';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '(invalid)';
  }
}

function share(count: number, total: number): number {
  return total === 0 ? 0 : count / total;
}

function tally(values: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const value of values) out[value] = (out[value] ?? 0) + 1;
  return out;
}

function exampleOf(post: AuditedPost, stored: string, recomputed: string): AuditExample {
  return {
    id: post.id,
    title: (post.title ?? '').slice(0, 120),
    url: post.url,
    stored,
    recomputed,
  };
}

/**
 * Measures the three known defect classes on a captured feed day.
 *
 * It recomputes what the current rules read from a post and compares that with what the
 * post carries, so a stale row is visible: the pipeline fixed a rule, the stored post did
 * not change until it was re-processed.
 */
export function auditFeed(posts: AuditedPost[]): FeedAudit {
  const total = posts.length;

  const payPeriodDrift: AuditExample[] = [];
  let payDriftCount = 0;
  const jobBoardAsGig: AuditExample[] = [];
  let jobBoardAsGigCount = 0;
  const langByHost = new Map<string, { count: number; other: number }>();
  let latinCount = 0;
  const langs: string[] = [];

  for (const post of posts) {
    const storedType = post.type === 'job' ? 'job' : post.type === 'gig' ? 'gig' : undefined;
    const title = post.title ?? '';
    const text = post.text ?? '';

    const recomputed = normalizeSalary({
      text: `${title}\n${text}`,
      currency: post.currency,
      type: (storedType ?? 'gig') as LeadType,
    }).paymentPeriod;
    if (post.paymentPeriod && post.paymentPeriod !== recomputed) {
      payDriftCount += 1;
      if (payPeriodDrift.length < EXAMPLES) {
        payPeriodDrift.push(exampleOf(post, post.paymentPeriod, recomputed));
      }
    }

    if (storedType === 'gig' && isJobBoardUrl(post.url)) {
      jobBoardAsGigCount += 1;
      if (jobBoardAsGig.length < EXAMPLES) {
        jobBoardAsGig.push(exampleOf(post, 'gig', 'job (job board)'));
      }
    }

    const lang = detectPostLang(title, text);
    langs.push(lang);
    const host = hostOf(post.url);
    const bucket = langByHost.get(host) ?? { count: 0, other: 0 };
    bucket.count += 1;
    if (lang !== 'ru') {
      bucket.other += 1;
      latinCount += 1;
    }
    langByHost.set(host, bucket);
  }

  const byHost = [...langByHost.entries()]
    .filter(([, bucket]) => bucket.count >= 3 && bucket.other > 0)
    .map(([host, bucket]) => ({ host, count: bucket.count, other: bucket.other }))
    .sort((a, b) => b.other - a.other || b.count - a.count);

  return {
    total,
    storedTypes: tally(posts.map((post) => post.type ?? '(none)')),
    storedPeriods: tally(posts.map((post) => post.paymentPeriod ?? '(none)')),
    languages: tally(langs),
    payPeriodDrift: {
      count: payDriftCount,
      share: share(payDriftCount, total),
      examples: payPeriodDrift,
    },
    jobBoardAsGig: {
      count: jobBoardAsGigCount,
      share: share(jobBoardAsGigCount, total),
      examples: jobBoardAsGig,
    },
    latinScript: {
      count: latinCount,
      share: share(latinCount, total),
      examples: [],
      byHost,
    },
  };
}

/** A gig-board post stored as a job is the mirror defect of `jobBoardAsGig`. */
export function gigBoardAsJob(posts: AuditedPost[]): AuditShare {
  const examples: AuditExample[] = [];
  let count = 0;
  for (const post of posts) {
    if (post.type === 'job' && isGigBoardUrl(post.url)) {
      count += 1;
      if (examples.length < EXAMPLES) examples.push(exampleOf(post, 'job', 'gig (gig board)'));
    }
  }
  return { count, share: share(count, posts.length), examples };
}
