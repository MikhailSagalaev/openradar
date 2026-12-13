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

function percentile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** The value between the two middle places of a list, as the median of an even list is. */
function middle(size: number, value: (k: number) => number): number {
  const pos = (size - 1) / 2;
  const lo = value(Math.floor(pos));
  const hi = value(Math.ceil(pos));
  return lo + (hi - lo) * (pos - Math.floor(pos));
}

/**
 * A list ready to be resampled many times. Its entries are drawn where they are, so every
 * draw is the draw a listed resample would make, and counted where their values belong, so
 * the median needs no sort of its own. A sort per draw took seconds of every report build.
 */
interface Sample {
  values: number[];
  /** The entries of the list in order of their value. */
  order: Int32Array;
  /** Where each entry of the list stands among them. */
  rank: Int32Array;
}

function toSample(values: number[]): Sample {
  const indices = Array.from({ length: values.length }, (_, i) => i).sort((x, y) => values[x]! - values[y]!);
  const order = Int32Array.from(indices);
  const rank = new Int32Array(values.length);
  for (let place = 0; place < order.length; place++) rank[order[place]!] = place;
  return { values, order, rank };
}

function medianOf(sample: Sample): number {
  return sample.values.length ? middle(sample.values.length, (k) => sample.values[sample.order[k]!]!) : NaN;
}

/** The median of one resample of the list with replacement. */
function resampleMedian(sample: Sample, rng: () => number): number {
  const size = sample.values.length;
  const counts = new Int32Array(size);
  for (let i = 0; i < size; i++) counts[sample.rank[Math.floor(rng() * size)]!]!++;
  return middle(size, (k) => {
    let seen = 0;
    for (let place = 0; place < size; place++) {
      seen += counts[place]!;
      if (seen > k) return sample.values[sample.order[place]!]!;
    }
    return sample.values[sample.order[size - 1]!]!;
  });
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
  const usable = cells
    .filter((c) => c.yes.length >= 3 && c.no.length >= 3)
    .map((c) => ({ yes: toSample(c.yes), no: toSample(c.no) }));
  const estimate = (list: Array<{ yes: Sample; no: Sample }>): { pct: number; n: number } | undefined => {
    let weight = 0;
    let sum = 0;
    for (const c of list) {
      const a = medianOf(c.yes);
      const b = medianOf(c.no);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) continue;
      const w = Math.min(c.yes.values.length, c.no.values.length);
      weight += w;
      sum += w * Math.log(a / b);
    }
    return weight >= minWeight ? { pct: (Math.exp(sum / weight) - 1) * 100, n: weight } : undefined;
  };
  const base = estimate(usable);
  if (!base) return undefined;
  const rng = mulberry32(seed);
  const boot: number[] = [];
  // Each draw is a cell's sides in turn, as a resample of lists would draw them, kept as its two medians and its weight.
  const estimatePoints = (list: Array<{ yes: number; no: number; n: number }>): { pct: number; n: number } | undefined => {
    let weight = 0;
    let sum = 0;
    for (const c of list) {
      if (!Number.isFinite(c.yes) || !Number.isFinite(c.no) || c.no <= 0) continue;
      const w = c.n;
      weight += w;
      sum += w * Math.log(c.yes / c.no);
    }
    return weight >= minWeight ? { pct: (Math.exp(sum / weight) - 1) * 100, n: weight } : undefined;
  };
  for (let d = 0; d < draws; d++) {
    const resampled = usable.map((c) => {
      const yes = resampleMedian(c.yes, rng);
      const no = resampleMedian(c.no, rng);
      return { yes, no, n: Math.min(c.yes.values.length, c.no.values.length) };
    });
    const value = estimatePoints(resampled);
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
  const first = toSample(a);
  const second = toSample(b);
  const ma = medianOf(first);
  const mb = medianOf(second);
  if (!Number.isFinite(ma) || !Number.isFinite(mb) || mb <= 0) return undefined;
  const rng = mulberry32(seed);
  const boot: number[] = [];
  for (let d = 0; d < draws; d++) {
    const ratio = resampleMedian(first, rng) / resampleMedian(second, rng);
    if (Number.isFinite(ratio)) boot.push(ratio);
  }
  boot.sort((x, y) => x - y);
  const round3 = (v: number): number => Math.round(v * 1000) / 1000;
  return {
    ratio: round3(ma / mb),
    ...(boot.length >= 20 ? { ciLow: round3(percentile(boot, 0.025)), ciHigh: round3(percentile(boot, 0.975)) } : {}),
  };
}
