import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { auditFeed, gigBoardAsJob } from '../src/core/feed-audit.ts';
import type { AuditedPost } from '../src/core/feed-audit.ts';

// Plan 022, wave 1.1: one captured day of the public feed, measured offline. The fixture is a
// snapshot (scripts/capture-feed-fixture.mjs), so these numbers are a floor, not a moving target:
// a change that makes a stored post disagree with the rules more often fails the test.

interface Fixture {
  capturedAt: string;
  count: number;
  leads: AuditedPost[];
}

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/feed-day.json', import.meta.url), 'utf8'),
) as Fixture;

describe('the captured feed day', () => {
  it('holds enough posts to measure anything', () => {
    expect(fixture.count).toBe(fixture.leads.length);
    expect(fixture.leads.length).toBeGreaterThanOrEqual(100);
  });

  it('keeps every post attributable to a source', () => {
    const withoutUrl = fixture.leads.filter((lead) => !lead.url);
    expect(withoutUrl).toHaveLength(0);
  });
});

describe('auditFeed', () => {
  const audit = auditFeed(fixture.leads);

  it('counts every post exactly once', () => {
    const byType = Object.values(audit.storedTypes).reduce((sum, n) => sum + n, 0);
    const byPeriod = Object.values(audit.storedPeriods).reduce((sum, n) => sum + n, 0);
    const byLang = Object.values(audit.languages).reduce((sum, n) => sum + n, 0);
    expect(byType).toBe(fixture.leads.length);
    expect(byPeriod).toBe(fixture.leads.length);
    expect(byLang).toBe(fixture.leads.length);
  });

  it('keeps every share between zero and one', () => {
    for (const item of [audit.payPeriodDrift, audit.jobBoardAsGig, audit.latinScript]) {
      expect(item.share).toBeGreaterThanOrEqual(0);
      expect(item.share).toBeLessThanOrEqual(1);
      expect(item.share).toBeCloseTo(item.count / fixture.leads.length, 10);
    }
  });

  it('reads a stored pay period the same way the rules do on most posts', () => {
    // The stored period is what normalization wrote on ingest; a large drift means the feed
    // has not been re-processed since a rule changed, not that the rule is wrong.
    expect(audit.payPeriodDrift.share).toBeLessThan(0.5);
  });

  it('names the host behind every non-Cyrillic post', () => {
    for (const host of audit.latinScript.byHost) {
      expect(host.other).toBeGreaterThan(0);
      expect(host.other).toBeLessThanOrEqual(host.count);
      expect(host.host).toMatch(/[a-z0-9-]/);
    }
    const covered = audit.latinScript.byHost.reduce((sum, host) => sum + host.other, 0);
    expect(covered).toBeLessThanOrEqual(audit.latinScript.count);
  });
});

describe('auditFeed on hand-made posts', () => {
  it('sees a yearly figure that normalization no longer files as monthly', () => {
    const audit = auditFeed([
      {
        id: 'a',
        type: 'job',
        title: 'Financial analyst',
        text: 'Salary: 34000-44000 EUR per year',
        url: 'https://himalayas.app/companies/x/jobs/y',
        currency: 'EUR',
        paymentPeriod: 'monthly',
      },
    ]);
    expect(audit.payPeriodDrift.count).toBe(1);
    expect(audit.payPeriodDrift.examples[0]?.recomputed).toBe('yearly');
  });

  it('sees a job-board vacancy stored as an order', () => {
    const audit = auditFeed([
      {
        id: 'b',
        type: 'gig',
        title: 'Azure Developer',
        text: 'Microsoft is hiring',
        url: 'https://jobs.lever.co/microsoft/1',
        paymentPeriod: 'monthly',
      },
    ]);
    expect(audit.jobBoardAsGig.count).toBe(1);
    expect(audit.jobBoardAsGig.examples[0]?.recomputed).toBe('job (job board)');
  });

  it('counts a post written in Latin script as it can see it', () => {
    // `detectPostLang` separates Cyrillic from Latin only: a Spanish post is tagged `en` and
    // still counted here as non-Cyrillic. Telling Spanish from English is wave 2 work.
    const audit = auditFeed([
      {
        id: 'c',
        type: 'job',
        title: 'Se busca cuidador',
        text: 'Se busca cuidador para persona mayor, contrato anual.',
        url: 'https://jobboard.agilefluent.ru/jobs/1',
      },
    ]);
    expect(audit.latinScript.count).toBe(1);
    expect(audit.languages.en).toBe(1);
    expect(audit.latinScript.byHost).toEqual([]);
  });

  it('takes an empty feed without dividing by zero', () => {
    const audit = auditFeed([]);
    expect(audit.total).toBe(0);
    expect(audit.latinScript.share).toBe(0);
    expect(audit.payPeriodDrift.share).toBe(0);
  });

  it('reports the mirror defect: a gig board post stored as a job', () => {
    const share = gigBoardAsJob([
      { id: 'd', type: 'job', title: 'Сверстать лендинг', url: 'https://kwork.ru/projects/1' },
    ]);
    expect(share.count).toBe(1);
    expect(share.examples[0]?.recomputed).toBe('gig (gig board)');
  });
});
