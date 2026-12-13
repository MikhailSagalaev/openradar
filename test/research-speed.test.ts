import { describe, expect, it } from 'vitest';
import type { Lead } from '../src/core/types.ts';
import { createTestStore } from './helpers.ts';
import { fitLogisticPatterns } from '../src/research/report.ts';
import { researchRecords } from '../src/research/service.ts';
import { bootstrapMedianRatio, mulberry32, stratifiedGap, type StratifiedCell } from '../src/research/uncertainty.ts';

/**
 * A report build held the thread for half a minute, and every request, poll and model call
 * waited behind it. The numbers it publishes must not move: each shortcut is held here to
 * the result of the calculation it replaced.
 */

describe('the disclosure model', () => {
  /** The regression as it was summed: one dense pass over every post. */
  const denseWeights = (rows: ReadonlyArray<{ active: readonly number[]; paid: number }>, features: number): number[] => {
    const weights = new Array<number>(features).fill(0);
    const sigmoid = (z: number): number => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
    for (let iter = 0; iter < 300; iter++) {
      const grad = new Array<number>(features).fill(0);
      for (const { active, paid } of rows) {
        const error = sigmoid(active.reduce((s, j) => s + weights[j]!, 0)) - paid;
        for (const j of active) grad[j]! += error;
      }
      for (let j = 0; j < features; j++) weights[j]! -= 0.25 * (grad[j]! / rows.length + 0.01 * weights[j]!);
    }
    return weights;
  };

  it('learns from feature patterns the weights it learned from every post', () => {
    // Three grades, four roles, three platforms, five regions, office or remote: 360 patterns.
    const rng = mulberry32(20261213);
    const patterns: Array<{ active: number[]; n: number; paid: number }> = [];
    const rows: Array<{ active: number[]; paid: number }> = [];
    for (let grade = 1; grade <= 3; grade++) {
      for (let role = 0; role < 4; role++) {
        for (let platform = 0; platform < 3; platform++) {
          for (let region = 0; region < 5; region++) {
            for (let remote = 0; remote < 2; remote++) {
              const active = [0, grade, 4 + role, 8 + platform, 11 + region, 16 + remote].sort((a, b) => a - b);
              const n = 5 + Math.floor(rng() * 60);
              // A senior remote developer says the pay more often than anyone else.
              const share = 0.08 + 0.2 * (role / 3) + 0.1 * remote + 0.05 * (grade / 3);
              let paid = 0;
              for (let i = 0; i < n; i++) {
                const isPaid = rng() < share ? 1 : 0;
                paid += isPaid;
                rows.push({ active, paid: isPaid });
              }
              patterns.push({ active, n, paid });
            }
          }
        }
      }
    }
    const learned = fitLogisticPatterns(patterns, 18, rows.length);
    const was = denseWeights(rows, 18);
    for (let j = 0; j < was.length; j++) expect(Math.abs(learned[j]! - was[j]!), `feature ${j}`).toBeLessThan(1e-9);
    // A model that learned nothing would pass that as well: the roles must differ.
    expect(Math.abs(learned[4]! - learned[7]!)).toBeGreaterThan(0.1);
  });
});

const medianOf = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) / 2;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
};

/** One resample with replacement, listed in the order it was drawn. */
const resample = (values: number[], rng: () => number): number[] => {
  const out = new Array<number>(values.length);
  for (let i = 0; i < values.length; i++) out[i] = values[Math.floor(rng() * values.length)]!;
  return out;
};

const percentileOf = (sorted: number[], q: number): number => {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
};

/** The stratified gap with every draw listed and every median sorted, as it was. */
function listedStratifiedGap(cells: StratifiedCell[], minWeight = 30, draws = 200, seed = 0x72616461) {
  const usable = cells.filter((c) => c.yes.length >= 3 && c.no.length >= 3);
  const estimate = (list: StratifiedCell[]): { pct: number; n: number } | undefined => {
    let weight = 0;
    let sum = 0;
    for (const c of list) {
      const a = medianOf(c.yes);
      const b = medianOf(c.no);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) continue;
      const w = Math.min(c.yes.length, c.no.length);
      weight += w;
      sum += w * Math.log(a / b);
    }
    return weight >= minWeight ? { pct: (Math.exp(sum / weight) - 1) * 100, n: weight } : undefined;
  };
  const base = estimate(usable);
  if (!base) return undefined;
  const rng = mulberry32(seed);
  const boot: number[] = [];
  for (let d = 0; d < draws; d++) {
    const value = estimate(usable.map((c) => ({ yes: resample(c.yes, rng), no: resample(c.no, rng) })));
    if (value) boot.push(value.pct);
  }
  boot.sort((a, b) => a - b);
  return {
    pct: Math.round(base.pct),
    n: base.n,
    ...(boot.length >= 20 ? { ciLow: Math.round(percentileOf(boot, 0.025)), ciHigh: Math.round(percentileOf(boot, 0.975)) } : {}),
  };
}

/** The median ratio with every draw listed and every median sorted, as it was. */
function listedMedianRatio(a: number[], b: number[], draws = 200, seed = 0x70707070) {
  const ma = medianOf(a);
  const mb = medianOf(b);
  if (!Number.isFinite(ma) || !Number.isFinite(mb) || mb <= 0) return undefined;
  const rng = mulberry32(seed);
  const boot: number[] = [];
  for (let d = 0; d < draws; d++) {
    const ratio = medianOf(resample(a, rng)) / medianOf(resample(b, rng));
    if (Number.isFinite(ratio)) boot.push(ratio);
  }
  boot.sort((x, y) => x - y);
  const round3 = (v: number): number => Math.round(v * 1000) / 1000;
  return {
    ratio: round3(ma / mb),
    ...(boot.length >= 20 ? { ciLow: round3(percentileOf(boot, 0.025)), ciHigh: round3(percentileOf(boot, 0.975)) } : {}),
  };
}

describe('the bootstrap intervals', () => {
  it('a stratified gap counted draw by draw is the one that was listed and sorted', () => {
    const rng = mulberry32(4242);
    const cells: StratifiedCell[] = Array.from({ length: 14 }, (_, cell) => ({
      yes: Array.from({ length: 3 + Math.floor(rng() * 300) }, () => Math.round(30_000 * Math.exp(cell / 10 + (rng() - 0.5)))),
      no: Array.from({ length: 3 + Math.floor(rng() * 300) }, () => Math.round(30_000 * Math.exp(cell / 20 + (rng() - 0.5)))),
    }));
    const gap = stratifiedGap(cells);
    expect(gap?.ciLow).toBeDefined();
    expect(gap).toEqual(listedStratifiedGap(cells));
  });

  it('a median ratio counted draw by draw is the one that was listed and sorted', () => {
    const rng = mulberry32(777);
    const a = Array.from({ length: 900 }, () => Math.round(50_000 * Math.exp((rng() - 0.5) * 0.8)));
    const b = Array.from({ length: 700 }, () => Math.round(40_000 * Math.exp((rng() - 0.5) * 0.6)));
    const ratio = bootstrapMedianRatio(a, b);
    expect(ratio?.ciLow).toBeDefined();
    expect(ratio).toEqual(listedMedianRatio(a, b));
  });
});

describe('deriving posts for a report', () => {
  it('gives the thread up on the way, a fraction of a page at a time', async () => {
    const store = createTestStore();
    const source = await store.createSource({ kind: 'rss', title: 'Feed' });
    const day = '2001-05-04';
    for (let i = 0; i < 1_100; i++) {
      const id = `turn-${i}`;
      await store.insertLead({
        id, sourceId: source.id, type: 'job', title: `Python-разработчик ${i}`, text: 'Удалённо, от 200 000 ₽',
        fingerprint: `fp-${id}`, externalId: `ext-${id}`, titleKey: `python turn ${i}`, status: 'new', score: 60, reasons: [],
        createdAt: `${day}T10:00:00.000Z`, publishedAt: `${day}T09:00:00.000Z`, currency: 'RUB', isRemote: true,
      } as Lead);
    }
    // Another task of the loop, asking for its turn all the while.
    let turns = 0;
    const tick = (): void => {
      turns++;
      if (turns < 100) setImmediate(tick);
    };
    setImmediate(tick);
    const records = await researchRecords(store, `${day}T00:00:00.000Z`, '2001-05-05T00:00:00.000Z', {}, 1_100);
    expect(records).toHaveLength(1_100);
    // Every 250 posts the thread is given up: without that, not one turn in a whole page.
    expect(turns).toBeGreaterThanOrEqual(4);
  });
});
