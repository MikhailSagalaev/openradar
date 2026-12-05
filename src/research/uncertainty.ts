/**
 * Deterministic resampling helpers for the research report.
 *
 * Every function here is seeded: a published report must not change between two builds
 * with the same inputs. The draws are cheap enough to run on every report build.
 */

/** Small, fast, reproducible PRNG (mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function median(values: number[]): number {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) / 2;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function percentile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function sample(values: number[], rng: () => number): number[] {
  const out = new Array<number>(values.length);
  for (let i = 0; i < values.length; i++) out[i] = values[Math.floor(rng() * values.length)]!;
  return out;
}

export interface StratifiedCell {
  yes: number[];
  no: number[];
}

export interface StratifiedGap {
  /** Geometric mean of cell median ratios, in percent. */
  pct: number;
  /** Effective matched weight: Σ min(yes, no) over contributing cells. */
  n: number;
  /** 95% percentile interval from cell-wise bootstrap resampling. */
  ciLow?: number;
  ciHigh?: number;
}

/**
 * A stratified gap with an honest 95% interval. Cells with fewer than three posts on a
 * side are ignored both in the point estimate and in every bootstrap draw.
 */
export function stratifiedGap(cells: StratifiedCell[], minWeight = 30, draws = 200, seed = 0x72616461): StratifiedGap | undefined {
  const usable = cells.filter((c) => c.yes.length >= 3 && c.no.length >= 3);
  const estimate = (list: StratifiedCell[]): { pct: number; n: number } | undefined => {
    let weight = 0;
    let sum = 0;
    for (const c of list) {
      const a = median(c.yes);
      const b = median(c.no);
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
    const resampled = usable.map((c) => ({ yes: sample(c.yes, rng), no: sample(c.no, rng) }));
    const value = estimate(resampled);
    if (value) boot.push(value.pct);
  }
  boot.sort((a, b) => a - b);
  // Keep the published point estimate at whole percent, as report version 3 did.
  const roundPct = (v: number): number => Math.round(v);
  return {
    pct: roundPct(base.pct),
    n: base.n,
    ...(boot.length >= 20 ? { ciLow: roundPct(percentile(boot, 0.025)), ciHigh: roundPct(percentile(boot, 0.975)) } : {}),
  };
}

export interface RatioInterval {
  ratio: number;
  ciLow?: number;
  ciHigh?: number;
}

/** Median ratio of two samples with a deterministic percentile interval. */
export function bootstrapMedianRatio(a: number[], b: number[], draws = 200, seed = 0x70707070): RatioInterval | undefined {
  const ma = median(a);
  const mb = median(b);
  if (!Number.isFinite(ma) || !Number.isFinite(mb) || mb <= 0) return undefined;
  const rng = mulberry32(seed);
  const boot: number[] = [];
  for (let d = 0; d < draws; d++) {
    const ratio = median(sample(a, rng)) / median(sample(b, rng));
    if (Number.isFinite(ratio)) boot.push(ratio);
  }
  boot.sort((x, y) => x - y);
  const round3 = (v: number): number => Math.round(v * 1000) / 1000;
  return {
    ratio: round3(ma / mb),
    ...(boot.length >= 20 ? { ciLow: round3(percentile(boot, 0.025)), ciHigh: round3(percentile(boot, 0.975)) } : {}),
  };
}
