import { describe, expect, it } from 'vitest';
import type { ResearchDailyRow } from '../src/core/store.ts';
import type { ResearchRecord } from '../src/research/derive.ts';
import { employerCounts } from '../src/research/employer.ts';
import { addDays, buildIndex, calendarFlag, freshnessDiagnostics, indexCsv, PANEL_START } from '../src/research/index.ts';
import { pppVintageOf } from '../src/research/ppp.ts';
import { buildReport, livePeriod } from '../src/research/report.ts';
import { bootstrapMedianRatio, stratifiedGap } from '../src/research/uncertainty.ts';
import { roleErrorRateOf, validationFromGold } from '../src/research/validation.ts';
import { syntheticRecords } from './fixtures/research-synthetic.ts';

function rows(day: string): ResearchDailyRow[] {
  return [
    { day, type: 'job', platform: 'hh.ru', role: 'backend', scope: 'ru', n: 100, panelN: 100 },
    { day, type: 'gig', platform: 'kwork.ru', role: 'bots', scope: 'ru', n: 12, panelN: 12 },
  ];
}

describe('research uncertainty and data quality', () => {
  it('computes a deterministic stratified interval', () => {
    const cells = Array.from({ length: 10 }, (_, i) => ({
      yes: [100 + i, 110 + i, 120 + i, 130 + i],
      no: [80 + i, 85 + i, 90 + i, 95 + i],
    }));
    const a = stratifiedGap(cells, 10, 60);
    const b = stratifiedGap(cells, 10, 60);
    expect(a).toEqual(b);
    expect(a!.pct).toBeGreaterThan(0);
    expect(a!.ciLow!).toBeLessThan(a!.pct);
    expect(a!.ciHigh!).toBeGreaterThan(a!.pct);
  });

  it('produces a median-ratio interval from two samples', () => {
    const a = [100, 110, 120, 130, 140];
    const b = [80, 85, 90, 95, 100];
    const first = bootstrapMedianRatio(a, b, 60, 7);
    const second = bootstrapMedianRatio(a, b, 60, 7);
    expect(first).toEqual(second);
    expect(first!.ciLow).toBeLessThanOrEqual(first!.ratio);
    expect(first!.ciHigh).toBeGreaterThanOrEqual(first!.ratio);
  });

  it('joins differently written employer names before counting concentration', () => {
    const counts = employerCounts(['ООО «Ромашка»', 'Ромашка', 'Ромашка LLC', 'Яндекс']);
    expect(counts[0]).toMatchObject({ n: 3 });
    expect(counts.map((c) => c.key)).toContain('ромашка');
  });

  it('publishes the PPP vintage instead of a bare constant', () => {
    const vintage = pppVintageOf('2026-11-30');
    expect(vintage.factor).toBe(2.55);
    expect(vintage.label).toContain('IMF');
    expect(vintage.source).toContain('World Bank');
  });

  it('turns a hand-labelled CSV into a publication artifact', () => {
    const lines = ['id,gold_is_post,gold_role,rules_role,gold_pay,rules_pay'];
    for (let i = 0; i < 30; i++) {
      const role = i < 6 ? 'frontend' : 'backend';
      lines.push(`p${i},1,backend,${role},150000,150000`);
    }
    const validation = validationFromGold(`${lines.join('\n')}\n`, 'holdout-v1.csv', new Date('2026-12-05T12:00:00Z'));
    expect(validation.n).toBe(30);
    expect(validation.accuracy.rulesRole.pct).toBe(80);
    expect(roleErrorRateOf(validation)).toBeCloseTo(0.2, 5);
    expect(validation.confusion.rules.some((c) => c.actual === 'backend' && c.predicted === 'frontend' && c.n === 6)).toBe(true);
  });

  it('adds coverage, pay units, source mix, IPW covariates and validation to a report', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    const lines = ['id,gold_is_post,gold_role,rules_role,gold_pay,rules_pay'];
    for (let i = 0; i < 30; i++) lines.push(`p${i},1,backend,${i < 6 ? 'frontend' : 'backend'},150000,150000`);
    const validation = validationFromGold(`${lines.join('\n')}\n`, 'holdout-v1.csv', now);
    const report = buildReport(syntheticRecords(), livePeriod(now), 'live', now, validation);
    expect(report.validation?.source).toBe('holdout-v1.csv');
    expect(report.jobs.classificationSensitivity?.errorRate).toBeGreaterThan(0);
    expect(report.jobs.coverage!.length).toBeGreaterThan(0);
    expect(report.jobs.payBasis!.some((b) => b.basis === 'month')).toBe(true);
    expect(report.jobs.sourceComposition!.length).toBeGreaterThan(0);
    expect(report.jobs.econometrics!.ipwCorrectedIt!.features).toContain('platform');
    expect(report.jobs.crossMarket!.pppVintage.factor).toBe(2.55);
  });
});

describe('index reproducibility metadata', () => {
  it('publishes panel versions, gaps, bands and calendar flags', () => {
    const data = Array.from({ length: 14 }, (_, i) => rows(addDays(PANEL_START, i))).flat();
    const index = buildIndex(data, new Date(`${addDays(PANEL_START, 14)}T12:00:00Z`));
    expect(index.meta).toMatchObject({ panelVersion: 2, baseVersion: 2, sampledDays: 14 });
    expect(index.jobs.latest!.avg7Low!).toBeLessThanOrEqual(index.jobs.latest!.avg7!);
    expect(index.jobs.latest!.avg7High!).toBeGreaterThanOrEqual(index.jobs.latest!.avg7!);
    expect(indexCsv(index)).toContain('sampled,calendar,avg7_low,avg7_high,index_low,index_high');
    expect(calendarFlag('2026-05-01')).toContain('Майские');
  });

  it('measures observed board-number age against the freshness gate', () => {
    const records = [100, 90, 0].map((id, i) => ({ id: `v${i}`, number: { board: 'hh', id } })) as ResearchRecord[];
    const diagnostics = freshnessDiagnostics(records);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ board: 'hh', n: 3, threshold: 230_000 });
    expect(diagnostics[0]!.p95).toBeGreaterThanOrEqual(diagnostics[0]!.p50);
  });
});
