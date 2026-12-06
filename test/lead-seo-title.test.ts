import { describe, expect, it } from 'vitest';
import { leadSeoTitle, leadTitle } from '../src/server/ui.ts';
import type { Lead } from '../src/core/types.ts';

function lead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'id',
    fingerprint: 'f',
    titleKey: 't',
    status: 'delivered',
    score: 70,
    reasons: [],
    createdAt: '2026-12-05T10:00:00.000Z',
    sourceId: 's',
    type: 'job',
    title: 'Менеджер по продажам',
    text: 'Описание вакансии.',
    ...overrides,
  } as Lead;
}

describe('leadSeoTitle', () => {
  it('adds the employer and the city, so a generic title stops colliding', () => {
    const a = leadSeoTitle(lead({ company: 'Флант', city: 'Москва' }));
    const b = leadSeoTitle(lead({ company: 'Этажи', city: 'Казань' }));
    expect(a).toBe('Менеджер по продажам — Флант — Москва');
    expect(b).toBe('Менеджер по продажам — Этажи — Казань');
    expect(a).not.toBe(b);
  });

  it('leaves a title that already disambiguates untouched', () => {
    const unique = 'Старший Golang-разработчик в Lamoda Tech';
    expect(leadSeoTitle(lead({ title: unique }))).toBe(unique);
  });

  it('does not name a city that only says «remote»', () => {
    const title = leadSeoTitle(lead({ company: 'Флант', city: 'Онлайн' }));
    expect(title).toBe('Менеджер по продажам — Флант');
  });

  it('skips a placeholder employer', () => {
    expect(leadSeoTitle(lead({ company: 'openradar' }))).toBe('Менеджер по продажам');
  });

  it('trims a long title to the snippet budget instead of dropping the qualifiers', () => {
    const long = 'Очень длинное описание вакансии которое само по себе уже занимает почти весь лимит поискового заголовка';
    const title = leadSeoTitle(lead({ title: long, company: 'Компания С Длинным Названием', city: 'Санкт-Петербург' }));
    // The caller appends « · openradar», so the title itself has to fit the snippet budget.
    expect(title.length).toBeLessThanOrEqual(55);
    expect(title).not.toMatch(/[\s—–\-,.;:]$/u);
    expect(long.startsWith(title)).toBe(true);
  });

  it('keeps the base title unchanged for callers that do not need disambiguation', () => {
    expect(leadTitle(lead())).toBe('Менеджер по продажам');
  });
});
