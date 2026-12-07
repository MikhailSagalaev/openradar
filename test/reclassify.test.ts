import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../src/store/memory.ts';
import { reclassifyLeads } from '../src/pipeline/reclassify.ts';
import type { Lead } from '../src/core/types.ts';

function lead(over: Partial<Lead>): Lead {
  const id = over.id ?? 'x';
  return {
    id, sourceId: 's', externalId: id, title: 'T', titleKey: id, text: '', fingerprint: id,
    status: 'new', score: 60, reasons: [], createdAt: new Date().toISOString(), state: 'active', ...over,
  } as Lead;
}

async function storeWith(leads: Array<Partial<Lead>>): Promise<MemoryStore> {
  const store = new MemoryStore();
  const source = await store.createSource({ kind: 'telegram', title: 's', config: {} } as never);
  for (const item of leads) await store.insertLead(lead({ sourceId: source.id, ...item }));
  return store;
}

describe('reclassify corrects directions stored under older classifier rules', () => {
  it('moves a furniture designer out of design and keeps a UI designer in it', async () => {
    const store = await storeWith([
      { id: 'furniture', title: 'Менеджер-дизайнер корпусной мебели (кухни на заказ)', direction: 'design', type: 'job' },
      { id: 'ui', title: 'UI/UX дизайнер', direction: 'design', type: 'job' },
    ]);
    const dry = await reclassifyLeads(store, { days: 30, apply: false });
    expect(dry.changed).toBe(1);
    expect((await store.getLead('furniture'))?.direction).toBe('design');

    await reclassifyLeads(store, { days: 30, apply: true });
    expect((await store.getLead('furniture'))?.direction).toBe('other');
    expect((await store.getLead('ui'))?.direction).toBe('design');
  });

  it('leaves a lead alone when the classifier agrees', async () => {
    const store = await storeWith([
      { id: 'backend', title: 'Backend-разработчик (Python)', direction: 'backend', type: 'job' },
    ]);
    const summary = await reclassifyLeads(store, { days: 30, apply: true });
    expect(summary.changed).toBe(0);
    expect((await store.getLead('backend'))?.direction).toBe('backend');
  });

  it('does not apply a promotion the classifier is noisy about unless asked to', async () => {
    // A dry run over the hub proposed 1 141 changes, including «Occupational Therapist» → support
    // and «Enterprise Brand Leader» → architect. By default only false IT directions are demoted.
    const store = await storeWith([
      { id: 'therapist', title: 'New Mexico Licensed Occupational Therapist', direction: 'other', type: 'job' },
      { id: 'furniture', title: 'Выездной дизайнер мебели (кухни, шкафы)', direction: 'design', type: 'job' },
    ]);
    const summary = await reclassifyLeads(store, { days: 30, apply: true, demoteOnly: true });
    expect(summary.changed).toBe(1);
    expect((await store.getLead('therapist'))?.direction).toBe('other');
    expect((await store.getLead('furniture'))?.direction).toBe('other');
  });
});
