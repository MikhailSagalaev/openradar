import { classifyRole } from '../research/derive.ts';
import { FEED_PRIORITY_DIRECTIONS } from '../core/feed-priority.ts';
import type { Store } from '../core/store.ts';

export interface ReclassifySummary {
  checked: number;
  changed: number;
  samples: Array<{ id: string; title: string; from: string; to: string }>;
}

/**
 * Re-runs `classifyRole` over stored leads and corrects the direction column.
 *
 * The classifier improves over time and ingest is its only caller, so leads classified under
 * older rules keep a stale direction forever. Measured on the hub: 355 active leads titled with
 * furniture and kitchens carried `design`, 68 more carried other physical trades, and the feed's
 * priority ranking then treated them as the digital design work the site is about — the front
 * page opened with «Менеджер-дизайнер корпусной мебели».
 *
 * Dry run by default: `apply` is required to write.
 */
export async function reclassifyLeads(
  store: Store,
  options: { days?: number; limit?: number; apply?: boolean; demoteOnly?: boolean } = {},
): Promise<ReclassifySummary> {
  const days = Math.max(1, options.days ?? 30);
  const limit = Math.max(1, Math.min(options.limit ?? 20_000, 400_000));
  const createdAfter = new Date(Date.now() - days * 86_400_000).toISOString();
  const summary: ReclassifySummary = { checked: 0, changed: 0, samples: [] };
  const priority = new Set<string>(FEED_PRIORITY_DIRECTIONS);
  // The store serves at most 5 000 rows per call AND clamps OFFSET to 10 000, so offset paging
  // walked in circles: the first full run reported 282 671 rows checked while only the newest
  // 15 000 were ever seen, and furniture designers beyond that slice kept direction=design.
  // Page by the feed's own order instead: newest first, the oldest row of a page is the cursor.
  const pageSize = 5_000;
  let cursor: string | undefined;
  let processed = 0;

  while (processed < limit) {
    const leads = await store.listLeads({ limit: pageSize, createdAfter, createdBefore: cursor });
    if (!leads.length) break;
    processed += leads.length;
    for (const lead of leads) {
      if (lead.state && lead.state !== 'active') continue;
      summary.checked++;
      const direction = classifyRole(lead.type ?? 'gig', lead.title, lead.text ?? '', lead.skills);
      if (direction === lead.direction) continue;
      // A dry run over 4 871 leads proposed 1 141 changes, and many went the wrong way: an
      // occupational therapist became `support`, a brand leader became `architect`. The classifier
      // is confident about physical work, which is the defect this job exists for, and noisy about
      // English business titles. So the default only demotes a false IT direction to `other` and
      // leaves every other proposal for a human to read in the dry run.
      if (options.demoteOnly !== false && !(lead.direction && priority.has(lead.direction) && direction === 'other')) continue;
      summary.changed++;
      if (summary.samples.length < 10) {
        summary.samples.push({ id: lead.id, title: lead.title, from: lead.direction ?? '-', to: direction });
      }
      if (options.apply) await store.setLeadDirection?.(lead.id, direction);
    }
    // `createdBefore` is inclusive, so the next page starts one millisecond earlier: otherwise a
    // page whose rows share a timestamp is served again and the same leads are counted twice.
    const oldest = leads[leads.length - 1]?.createdAt;
    const next = oldest ? new Date(Date.parse(oldest) - 1).toISOString() : undefined;
    if (!next || next === cursor) break;
    cursor = next;
  }
  return summary;
}
