import type { Store } from '../core/store.ts';
import { normalizeWhitespace, stripFormBoilerplate, stripHtml } from '../core/text.ts';
import type { Env, Logger } from '../core/types.ts';
import type { KeenableClient } from '../net/keenable.ts';
import { checkRobots } from '../net/robots.ts';
import { extractPageFacts, hasFacts, isType, jsonLdObjects } from '../research/facts.ts';
import { factsFill, fetchPage } from './liveness.ts';

/**
 * Feeds of some boards carry only a title and a line. The full vacancy sits on its page in
 * schema.org markup, the form boards publish for search engines. This reads it for short
 * posts, a page at a time and only where robots.txt allows.
 */

/** Boards whose pages carry JobPosting and answer the hub. */
export const ENRICH_HOSTS = [
  'hh.ru',
  'career.habr.com',
  'himalayas.app',
  'freelancehunt.com',
  'kwork.ru',
  'youdo.com',
  'dribbble.com',
  'jobicy.com',
  'remotive.com',
  'arbeitnow.com',
];
/** A post longer than this already says enough. */
export const SHORT_TEXT = 600;
const PAUSE_MS = 5000;
const MAX_TEXT = 8000;

export interface EnrichDeps {
  store: Store;
  env: Env;
  logger: Logger;
  fetchImpl: typeof fetch;
  pauseMs?: number;
  /** Opt-in Keenable client used as a cached-Markdown fallback when direct HTTP returns no vacancy text. */
  keenable?: KeenableClient;
}

/** Cleans Keenable-returned Markdown into plain vacancy text suitable for lead enrichment. */
export function markdownVacancyText(markdown: string): string | undefined {
  const cleaned = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[#>*\-\s]+/gm, '')
    .replace(/`{1,3}/g, '');
  const text = stripFormBoilerplate(normalizeWhitespace(cleaned));
  return text.length >= 100 ? text.slice(0, MAX_TEXT) : undefined;
}

/** The vacancy text of a page, with its paragraphs and lists. */
export function pageVacancyText(html: string): string | undefined {
  const posting = jsonLdObjects(html).find((node) => isType(node, 'JobPosting'));
  let rawDesc = typeof posting?.description === 'string' ? posting.description : '';
  if (!rawDesc || rawDesc.length < 80) {
    const match = html.match(/<(?:div|section|article)[^>]*(?:class|id)=["'][^"']*(?:job-description|vacancy-description|project-description|task-description|description__text|job_description)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|section|article)>/i);
    if (match?.[1]) {
      rawDesc = match[1];
    }
  }
  const text = stripFormBoilerplate(normalizeWhitespace(stripHtml(stripHtml(rawDesc))));
  return text.length >= 100 ? text.slice(0, MAX_TEXT) : undefined;
}

export async function runEnrichment(deps: EnrichDeps, limit: number): Promise<{ checked: number; filled: number; fallbackFilled?: number }> {
  const summary: { checked: number; filled: number; fallbackFilled?: number } = { checked: 0, filled: 0 };
  const { store, env } = deps;
  if (!store.listLeadsToEnrich || !store.saveLeadEnrichment) return summary;
  const pause = deps.pauseMs ?? PAUSE_MS;
  const fetchDeps = { fetchImpl: deps.fetchImpl, userAgent: env.RADAR_USER_AGENT, timeoutMs: env.RADAR_HTTP_TIMEOUT_MS };
  const fallbackCandidates: Array<{ id: string; url: string; text: string }> = [];

  for (const [i, lead] of (await store.listLeadsToEnrich(limit, ENRICH_HOSTS, SHORT_TEXT)).entries()) {
    if (i > 0 && pause) await new Promise((resolve) => setTimeout(resolve, pause));
    summary.checked++;
    try {
      const robots = await checkRobots(lead.url, env.RADAR_USER_AGENT, deps.fetchImpl);
      if (robots.verdict === 'disallowed') {
        await store.saveLeadEnrichment(lead.id);
        continue;
      }
      const page = await fetchPage(lead.url, fetchDeps);
      const text = page.status === 200 ? pageVacancyText(page.body) : undefined;
      if (text) {
        await store.saveLeadEnrichment(lead.id, `${lead.text}\n\n${text}`.slice(0, MAX_TEXT));
        summary.filled++;
        const facts = extractPageFacts(page.body);
        if (hasFacts(facts) && store.saveLeadFacts) await store.saveLeadFacts(lead.id, facts, factsFill(facts, 'job'));
      } else if (deps.keenable?.canSpend(1) && page.status !== 404 && page.status !== 410) {
        fallbackCandidates.push(lead);
      } else {
        await store.saveLeadEnrichment(lead.id);
      }
    } catch (error) {
      // A network error says nothing about the page: the post waits for the next round.
      deps.logger.warn('page not read', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  if (fallbackCandidates.length > 0 && deps.keenable) {
    try {
      const pages = await deps.keenable.fetchPages(fallbackCandidates.map((l) => l.url));
      const byUrl = new Map(pages.map((p) => [p.url, p]));
      let fallbackFilled = 0;
      for (const lead of fallbackCandidates) {
        const fetched = byUrl.get(lead.url);
        if (fetched?.error?.status === 429) {
          // Temporary budget/rate pause: leave lead unmarked for a later round.
          continue;
        }
        const mdText = fetched && !fetched.error && typeof fetched.content === 'string'
          ? markdownVacancyText(fetched.content)
          : undefined;
        if (mdText) {
          await store.saveLeadEnrichment(lead.id, `${lead.text}\n\n${mdText}`.slice(0, MAX_TEXT));
          summary.filled++;
          fallbackFilled++;
        } else {
          await store.saveLeadEnrichment(lead.id);
        }
      }
      if (fallbackFilled > 0) summary.fallbackFilled = fallbackFilled;
    } catch (error) {
      deps.logger.warn('keenable enrich fallback failed', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  return summary;
}
