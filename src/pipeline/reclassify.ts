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
  // The store serves at most 5 000 rows per call, so a single listLeads({limit}) only ever saw
  // the newest slice: measured on the hub, 253 917 active leads existed in the window and the
  // first run read 5 000 of them, leaving 346 furniture designers untouched. Page through it.
  const pageSize = 5_000;

  for (let offset = 0; offset < limit; offset += pageSize) {
    const leads = await store.listLeads({ limit: pageSize, offset, createdAfter });
    if (!leads.length) break;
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
  }
  return summary;
}
