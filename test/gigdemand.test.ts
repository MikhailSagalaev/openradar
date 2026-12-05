import { describe, expect, it } from 'vitest';
import { buildGigDemand } from '../src/server/gigdemand.ts';
import type { Lead } from '../src/core/types.ts';

function gig(overrides: Partial<Lead> = {}): Lead {
  return {
    id: '9f3c2a1b-0000-4000-8000-000000000001',
    fingerprint: 'f',
    titleKey: 't',
    status: 'delivered',
    score: 80,
    reasons: [],
    createdAt: '2026-12-05T10:00:00.000Z',
    sourceId: 'src',
    type: 'gig',
    title: 'Нужен лендинг на Tilda',
    text: 'Нужен лендинг на Tilda под запуск курса, три экрана и форма заявки.',
    ...overrides,
  } as Lead;
}

describe('schema.org Demand for gigs', () => {
  it('builds a Demand with itemOffered Service and the card URL', () => {
    const schema = buildGigDemand(gig(), { baseUrl: 'https://openradar.fun' });
    expect(schema?.['@type']).toBe('Demand');
    expect(schema?.name).toBe('Нужен лендинг на Tilda');
    expect(schema?.itemOffered).toEqual({ '@type': 'Service', name: 'Нужен лендинг на Tilda' });
    expect(schema?.url).toBe('https://openradar.fun/leads/9f3c2a1b-0000-4000-8000-000000000001');
    expect(schema?.availabilityStarts).toBe('2026-12-05T10:00:00.000Z');
  });

  it('adds a price specification only when the post carries both budget and currency', () => {
    const withBudget = buildGigDemand(gig({ budget: 15000, currency: 'rub' }));
    expect(withBudget?.priceSpecification).toEqual({
      '@type': 'PriceSpecification',
      price: 15000,
      priceCurrency: 'RUB',
    });
    const withoutCurrency = buildGigDemand(gig({ budget: 15000 }));
    expect(withoutCurrency?.priceSpecification).toBeUndefined();
    const withoutBudget = buildGigDemand(gig({ currency: 'RUB' }));
    expect(withoutBudget?.priceSpecification).toBeUndefined();
  });

  it('marks a remote order as open everywhere instead of naming a fake city', () => {
    const remote = buildGigDemand(gig({ isRemote: true }));
    expect(remote?.eligibleRegion).toEqual({ '@type': 'Place', name: 'Worldwide' });
    const online = buildGigDemand(gig({ city: 'онлайн' }));
    expect(online?.eligibleRegion).toEqual({ '@type': 'Place', name: 'Worldwide' });
    const city = buildGigDemand(gig({ city: 'Казань' }));
    expect(city?.eligibleRegion).toEqual({ '@type': 'Place', name: 'Казань' });
  });

  it('never marks a vacancy as a Demand', () => {
    expect(buildGigDemand(gig({ type: 'job' }))).toBeUndefined();
  });

  it('skips a card whose title is too short to describe anything', () => {
    expect(buildGigDemand(gig({ title: 'Заказ' }))).toBeUndefined();
  });
});
