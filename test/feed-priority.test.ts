import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../src/store/memory.ts';
import { FEED_PRIORITY_DIRECTIONS, feedPriorityRank } from '../src/core/feed-priority.ts';
import type { Lead } from '../src/core/types.ts';

function lead(over: Partial<Lead>): Lead {
  const id = over.id ?? 'x';
  return {
    id, sourceId: 's', externalId: id, title: 'T', titleKey: id, text: '', fingerprint: id,
    status: 'new', score: 60, reasons: [], createdAt: '2026-12-07T10:00:00.000Z', ...over,
  } as Lead;
}

async function storeWith(leads: Array<Partial<Lead>>): Promise<MemoryStore> {
  const store = new MemoryStore();
  const source = await store.createSource({ kind: 'telegram', title: 's', config: {} } as never);
  for (const item of leads) await store.insertLead(lead({ sourceId: source.id, ...item }));
  return store;
}

describe('the default feed puts the work the site is about first', () => {
  it('ranks a backend lead above a better-scored sales lead', async () => {
    // Measured on the hub: sales and marketplaces averaged score 70.6, backend/frontend/devops
    // 65.7, so score alone opened the front page with «менеджер по продажам».
    const store = await storeWith([
      { id: 'sales', title: 'Менеджер по продажам', direction: 'sales', score: 99 },
      { id: 'backend', title: 'Backend-разработчик', direction: 'backend', score: 60 },
    ]);
    const feed = await store.getLeadsForFeed({ sort: 'score', limit: 10 });
    expect(feed.map((l) => l.id)).toEqual(['backend', 'sales']);
  });

  it('still ranks by score inside one group', async () => {
    const store = await storeWith([
      { id: 'strong', title: 'Senior backend', direction: 'backend', score: 90 },
      { id: 'weak', title: 'Junior backend', direction: 'backend', score: 40 },
      { id: 'sales', title: 'Менеджер по продажам', direction: 'sales', score: 99 },
    ]);
    const feed = await store.getLeadsForFeed({ sort: 'score', limit: 10 });
    expect(feed.map((l) => l.id)).toEqual(['strong', 'weak', 'sales']);
  });

  it('treats an unknown or missing direction as the lower group', () => {
    expect(feedPriorityRank('backend')).toBe(0);
    expect(feedPriorityRank('design')).toBe(0);
    expect(feedPriorityRank('sales')).toBe(1);
    expect(feedPriorityRank(undefined)).toBe(1);
    expect(FEED_PRIORITY_DIRECTIONS).toContain('ml');
  });

  it('keeps orders on the first screen next to slightly better-scored vacancies', async () => {
    // Vacancies average 67.3 against 61.5 for orders: on the hub, direction priority alone filled
    // the first 50 rows with vacancies while 45 000 orders were live.
    const store = await storeWith([
      { id: 'job', title: 'Backend-разработчик', direction: 'backend', type: 'job', score: 78 },
      { id: 'gig', title: 'Нужен backend на Python', direction: 'backend', type: 'gig', score: 70 },
    ]);
    const feed = await store.getLeadsForFeed({ sort: 'score', limit: 10 });
    expect(feed.map((l) => l.id)).toEqual(['gig', 'job']);
  });

  it('still lets a clearly better vacancy win', async () => {
    const store = await storeWith([
      { id: 'job', title: 'Senior backend', direction: 'backend', type: 'job', score: 95 },
      { id: 'gig', title: 'Нужен backend', direction: 'backend', type: 'gig', score: 60 },
    ]);
    const feed = await store.getLeadsForFeed({ sort: 'score', limit: 10 });
    expect(feed.map((l) => l.id)).toEqual(['job', 'gig']);
  });
});
