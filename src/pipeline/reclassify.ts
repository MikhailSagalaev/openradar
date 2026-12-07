import { classifyRole } from '../research/derive.ts';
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
  options: { days?: number; limit?: number; apply?: boolean } = {},
): Promise<ReclassifySummary> {
  const days = Math.max(1, options.days ?? 30);
  const limit = Math.max(1, Math.min(options.limit ?? 20_000, 200_000));
  const createdAfter = new Date(Date.now() - days * 86_400_000).toISOString();
  const leads = await store.listLeads({ limit, createdAfter });
  const summary: ReclassifySummary = { checked: 0, changed: 0, samples: [] };

  for (const lead of leads) {
    if (lead.state && lead.state !== 'active') continue;
    summary.checked++;
    const direction = classifyRole(lead.type ?? 'gig', lead.title, lead.text ?? '', lead.skills);
    if (direction === lead.direction) continue;
    summary.changed++;
    if (summary.samples.length < 10) {
      summary.samples.push({ id: lead.id, title: lead.title, from: lead.direction ?? '-', to: direction });
    }
    if (options.apply) await store.setLeadDirection?.(lead.id, direction);
  }
  return summary;
}
