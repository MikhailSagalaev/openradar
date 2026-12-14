/**
 * The openradar index: how many new vacancies and orders appear each day, against a base
 * period of 100, on a fixed panel of feeds. A post counts when a panel feed saw it, so a feed
 * added later changes nothing, and a post first met through another feed still counts. On
 * boards that number vacancies, an old vacancy raised in search is not a new one.
 *
 * The raw material is the daily table (research_daily): counts by type, platform, role and
 * market scope, saved once a day is over and redone for the last few days, since posts can
 * arrive a little late.
 */
import type { ResearchDailyRow, Store } from '../core/store.ts';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gunzip, gzipSync } from 'node:zlib';
import { promisify } from 'node:util';
import { SOURCE_PRESETS, presetSource } from '../sources/presets.ts';
import { OTHER_ROLE, roleDef, type DeriveOptions, type ResearchRecord } from './derive.ts';
import { TECH_ROLES } from './report.ts';
import { researchRecords } from './service.ts';
import { mulberry32 } from './uncertainty.ts';

export const INDEX_VERSION = 2;
/** Bump when a feed joins or leaves either fixed panel. */
export const PANEL_VERSION = 2;
/** Bump when the base window or its rules change. */
export const BASE_VERSION = 2;
/** The first day all panel feeds were polled in full. */
export const PANEL_START = '2026-10-30';
/** Four whole weeks after the rules of 0.44 settled make 100; until they are over, the base is provisional. */
export const BASE = { from: '2026-11-09', to: '2026-12-07' };
/** The boards of the Russian-language panel, for the pages. */
export const PANEL: Record<'job' | 'gig', string[]> = {
  job: ['hh.ru', 'career.habr.com', 'getmatch.ru', 'trudvsem.ru'],
  gig: ['kwork.ru', 'fl.ru', 'freelancehunt.com'],
};
/** The boards of the international (English-language & global remote) panel. */
export const INTL_PANEL: Record<'job' | 'gig', string[]> = {
  job: [
    'himalayas.app',
    'arbeitnow.com',
    'justjoin.it',
    'jobicy.com',
    'weworkremotely.com',
    'remoteworker.co.uk',
    'cryptojobslist.com',
    'jobs.ashbyhq.com',
    'job-boards.greenhouse.io',
    'jobs.lever.co',
  ],
  gig: ['freelancer.com'],
};
const RU_PANEL_BOARDS = new Set<string>([...PANEL.job, ...PANEL.gig]);
const INTL_PANEL_BOARDS = new Set<string>([
  ...INTL_PANEL.job,
  ...INTL_PANEL.gig,
  'boards.greenhouse.io',
  'job-boards.eu.greenhouse.io',
]);
/** The feeds of both panels. Other feeds of the same boards do not belong to them. */
const PANEL_PRESETS = [
  'hh-it',
  'hh-remote-project',
  'habr-career',
  'getmatch',
  'trudvsem-remote',
  'kwork-all',
  'fl-all',
  'freelancehunt',
  'himalayas',
  'arbeitnow',
  'jobicy',
  'weworkremotely',
  'remoteworker-uk',
  'cryptojobslist',
  'ats-ashby',
  'ats-greenhouse',
  'ats-lever',
  'freelancer',
];
/**
 * How far behind the newest number a vacancy may be and still be new: about seven days of
 * numbers (hh.ru hands out some 32 000 a day to all its vacancies, Habr Career about 13).
 */
const FRESH_NUMBERS: Record<string, number> = { hh: 230_000, habr: 100 };
/** Days read before the first redone one, for the newest number so far. */
const NUMBER_LOOKBACK_DAYS = 2;
const MIN_BASE_DAYS = 7;
/** A role gets an index of its own from three vacancies a day in the base. */
const ROLE_MIN_BASE = 3;
/** Days redone on each run: late posts of the last days still arrive. */
const REDO_DAYS = 2;

const DAY_MS = 86_400_000;

/** Calendar effects are flagged, not removed: two years of history are needed to estimate them. */
export const CALENDAR_FLAGS: Array<{ from: string; to: string; label: string }> = [
  { from: '2025-12-30', to: '2026-01-08', label: 'Новогодние каникулы / New Year holidays' },
  { from: '2026-02-21', to: '2026-02-23', label: 'День защитника Отечества / Defender of the Fatherland Day' },
  { from: '2026-03-07', to: '2026-03-09', label: 'Международный женский день / Women’s Day' },
  { from: '2026-05-01', to: '2026-05-10', label: 'Майские праздники / May holidays' },
  { from: '2026-06-11', to: '2026-06-14', label: 'День России / Russia Day' },
  { from: '2026-11-03', to: '2026-11-04', label: 'День народного единства / National Unity Day' },
];

export function calendarFlag(day: string): string | undefined {
  return CALENDAR_FLAGS.find((flag) => day >= flag.from && day <= flag.to)?.label;
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** One day's records to its rows of counts; posts the model left out are not counted. */
export function aggregateDay(day: string, records: ResearchRecord[], inPanel: (r: ResearchRecord) => boolean = () => false): ResearchDailyRow[] {
  const counts = new Map<string, ResearchDailyRow>();
  for (const r of records) {
    if (r.excluded) continue;
    const key = `${r.type}|${r.platform}|${r.role}|${r.scope}`;
    const row = counts.get(key) ?? { day, type: r.type, platform: r.platform, role: r.role, scope: r.scope, n: 0, panelN: 0 };
    row.n++;
    if (inPanel(r)) row.panelN!++;
    counts.set(key, row);
  }
  return [...counts.values()];
}

async function panelSourceIds(store: Store): Promise<Set<string>> {
  const sources = await store.listSources();
  const ids = PANEL_PRESETS.flatMap((id) => {
    const preset = SOURCE_PRESETS.find((p) => p.id === id);
    const source = preset ? presetSource(preset, sources) : undefined;
    return source ? [source.id] : [];
  });
  return new Set(ids);
}

/** A panel feed saw the post, and it is not an old vacancy raised in search. */
export function isPanelPost(r: ResearchRecord, panel: Set<string>, newest: Map<string, number>): boolean {
  const seen = (r.sourceId !== undefined && panel.has(r.sourceId)) || (r.seenBy ?? []).some((id) => panel.has(id));
  if (!seen) return false;
  if (!r.number) return true;
  return (newest.get(r.number.board) ?? r.number.id) - r.number.id <= (FRESH_NUMBERS[r.number.board] ?? Infinity);
}

function noteNewest(records: ResearchRecord[], newest: Map<string, number>): void {
  for (const r of records) {
    if (r.number && r.number.id > (newest.get(r.number.board) ?? 0)) newest.set(r.number.board, r.number.id);
  }
}

/** Observed age of the newest board number, to recalibrate the configured freshness gate. */
export function freshnessDiagnostics(records: ResearchRecord[]): FreshnessDiagnostic[] {
  const newest = new Map<string, number>();
  noteNewest(records, newest);
  const boards = new Map<string, number[]>();
  for (const r of records) {
    if (!r.number) continue;
    const delta = (newest.get(r.number.board) ?? r.number.id) - r.number.id;
    if (delta < 0) continue;
    const list = boards.get(r.number.board) ?? [];
    list.push(delta);
    boards.set(r.number.board, list);
  }
  const percentile = (sorted: number[], q: number): number => {
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return Math.round(sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo));
  };
  return [...boards.entries()]
    .map(([board, values]) => {
      const sorted = values.sort((a, b) => a - b);
      const threshold = FRESH_NUMBERS[board] ?? Infinity;
      return {
        board,
        threshold: Number.isFinite(threshold) ? threshold : 0,
        n: sorted.length,
        p50: percentile(sorted, 0.5),
        p95: percentile(sorted, 0.95),
        overThresholdPct: Math.round((sorted.filter((v) => v > threshold).length / sorted.length) * 1000) / 10,
      };
    })
    .sort((a, b) => b.n - a.n);
}

/** Saves the days that are over and not saved yet, and redoes the last few. Returns the days saved. */
export async function ensureDailyCounts(store: Store, now: Date = new Date(), options: DeriveOptions = {}): Promise<string[]> {
  if (!store.saveResearchDaily || !store.lastResearchDay) return [];
  const today = now.toISOString().slice(0, 10);
  const last = await store.lastResearchDay();
  let day = last && last >= PANEL_START ? addDays(last, -REDO_DAYS) : PANEL_START;
  if (day < PANEL_START) day = PANEL_START;
  const saved: string[] = [];
  if (day >= today) return saved;
  const panel = await panelSourceIds(store);
  const newest = new Map<string, number>();
  noteNewest(await researchRecords(store, `${addDays(day, -NUMBER_LOOKBACK_DAYS)}T00:00:00.000Z`, `${day}T00:00:00.000Z`, options), newest);
  for (; day < today && saved.length < 60; day = addDays(day, 1)) {
    const records = await researchRecords(store, `${day}T00:00:00.000Z`, `${addDays(day, 1)}T00:00:00.000Z`, options);
    noteNewest(records, newest);
    await store.saveResearchDaily(day, aggregateDay(day, records.filter((r) => r.date === day), (r) => isPanelPost(r, panel, newest)));
    saved.push(day);
  }
  return saved;
}

export interface IndexPoint {
  date: string;
  count: number;
  /**
   * A panel feed was polled that day and saw posts. When no feed was polled, the day is a gap:
   * it is neither shown as zero nor used in the seven-day mean, so a collector restart or a
   * delayed run does not read as a market crash and then as a 7-day spike when it leaves the window.
   */
  sampled?: boolean;
  /** Mean of the last seven days, only over days that were polled. */
  avg7?: number;
  /** avg7 against the base, base = 100. */
  index?: number;
  /** A known calendar effect; the index is flagged, not seasonally adjusted. */
  calendar?: string;
  /** Approximate 95% band of the 7-day mean from a seeded Poisson-style resampling. */
  avg7Low?: number;
  avg7High?: number;
  indexLow?: number;
  indexHigh?: number;
}

export interface IndexMetadata {
  panelVersion: number;
  baseVersion: number;
  sampledDays: number;
  gapDays: string[];
  calendarDays: Array<{ day: string; label: string }>;
}

export interface FreshnessGateInfo {
  thresholds: Record<string, number>;
  lookbackDays: number;
  redoDays: number;
}

export interface FreshnessDiagnostic {
  board: string;
  threshold: number;
  n: number;
  p50: number;
  p95: number;
  overThresholdPct: number;
}

export interface IndexSeries {
  points: IndexPoint[];
  base?: number;
  latest?: IndexPoint;
  /** Change of the seven-day mean against a week before, in percent. */
  weekChange?: number;
}

export interface RoleIndex {
  slug: string;
  label: string;
  base: number;
  sharePct?: number;
  latest?: IndexPoint;
  weekChange?: number;
  recentCounts?: number[];
}

export interface PlatformIndex {
  platform: string;
  type: 'job' | 'gig';
  base: number;
  latest?: IndexPoint;
  weekChange?: number;
}

export interface WeekdayPoint {
  /** 1 = Mon ... 7 = Sun */
  isoDay: number;
  label: string;
  labelEn: string;
  jobAvg: number;
  gigAvg: number;
  jobPctOfMean: number;
  gigPctOfMean: number;
}

export interface MarketSubIndex {
  panel: typeof PANEL;
  jobs: IndexSeries;
  itJobs?: IndexSeries;
  gigs: IndexSeries;
  roles: RoleIndex[];
  byPlatform: PlatformIndex[];
  weekdayProfile: WeekdayPoint[];
}

export interface OpenradarIndex {
  version: number;
  updatedAt: string;
  base: { from: string; to: string; provisional: boolean; days: number };
  panel: typeof PANEL;
  jobs: IndexSeries;
  itJobs?: IndexSeries;
  gigs: IndexSeries;
  roles: RoleIndex[];
  byPlatform?: PlatformIndex[];
  weekdayProfile?: WeekdayPoint[];
  /** International (global & remote English-language) market index. */
  intl?: MarketSubIndex;
  /** Panel and base versions, gaps and calendar flags needed to reproduce the series. */
  meta?: IndexMetadata;
  /** Configured freshness-gate thresholds; observed deltas come from `research freshness`. */
  freshnessGate?: FreshnessGateInfo;
}

const round1 = (v: number): number => Math.round(v * 10) / 10;

/** A seven-day mean needs at least this many polled days in the window, so one gap does not fake a crash. */
const MIN_AVG_DAYS = 4;

function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Box–Muller standard normal; with a Poisson count the variance is approximately the mean. */
function normalSample(rng: () => number): number {
  const u = Math.max(1e-9, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Seeded, approximate 95% band for a mean of daily counts; no extra store reads. */
function bootstrapMeanBand(values: number[], seed: number, draws = 100): { low: number; high: number } | undefined {
  if (values.length < 2) return undefined;
  const rng = mulberry32(seed);
  const means: number[] = [];
  for (let d = 0; d < draws; d++) {
    let sum = 0;
    for (const value of values) {
      const sd = Math.sqrt(Math.max(1, value));
      sum += Math.max(0, value + sd * normalSample(rng));
    }
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  return {
    low: means[Math.floor(means.length * 0.025)]!,
    high: means[Math.floor(means.length * 0.975)]!,
  };
}

/**
 * Computes 7-day rolling averages and index series.
 * Single-day pre-base feed onboarding spikes (> 2.5x the series median before BASE.from)
 * are Winsorized in the rolling mean so initial feed backfill bursts do not create artificial
 * -70% crashes seven days later when exiting the window, while raw daily counts stay untouched.
 * Days in `notPolled` are gaps: no zero, no place in the mean, no index.
 */
function series(days: string[], counts: Map<string, number>, baseDays: string[], notPolled?: Set<string>): IndexSeries {
  const polled = (d: string): boolean => !notPolled?.has(d);
  const rawValues = days.map((d) => counts.get(d) ?? 0);
  const pos = days.reduce<number[]>((acc, d, i) => (polled(d) && rawValues[i]! > 0 ? (acc.push(rawValues[i]!), acc) : acc), []).sort((a, b) => a - b);
  const med = pos.length >= MIN_BASE_DAYS ? pos[Math.floor(pos.length / 2)] : undefined;
  const spikeThreshold = med !== undefined ? med * 2.2 : Infinity;
  const smoothedInput = days.map((d, i) => (d < BASE.from && polled(d) && rawValues[i]! > spikeThreshold ? med! : rawValues[i]!));
  const baseIndexByDay = new Map(days.map((d, i) => [d, smoothedInput[i]!]));
  const baseValues = baseDays.filter(polled).map((d) => baseIndexByDay.get(d) ?? counts.get(d) ?? 0);
  const base = baseValues.length >= MIN_BASE_DAYS ? baseValues.reduce((a, b) => a + b, 0) / baseValues.length : undefined;
  const points: IndexPoint[] = days.map((date, i) => {
    if (!polled(date)) return { date, count: 0, sampled: false };
    const point: IndexPoint = { date, count: rawValues[i]!, sampled: true };
    const flag = calendarFlag(date);
    if (flag) point.calendar = flag;
    const window = days.slice(Math.max(0, i - 6), i + 1).filter(polled);
    if (window.length >= MIN_AVG_DAYS) {
      const bandValues = window.map((d) => baseIndexByDay.get(d) ?? 0);
      point.avg7 = round1(bandValues.reduce((a, v) => a + v, 0) / bandValues.length);
      const band = bootstrapMeanBand(bandValues, hashString(date));
      if (band) {
        point.avg7Low = round1(band.low);
        point.avg7High = round1(band.high);
      }
      if (base) {
        point.index = round1((point.avg7 / base) * 100);
        if (band) {
          point.indexLow = round1((band.low / base) * 100);
          point.indexHigh = round1((band.high / base) * 100);
        }
      }
    }
    return point;
  });
  const latest = points.at(-1);
  const weekAgo = points.at(-8);
  const weekChange = latest?.avg7 && weekAgo?.avg7 ? round1(((latest.avg7 - weekAgo.avg7) / weekAgo.avg7) * 100) : undefined;
  return { points, base: base === undefined ? undefined : round1(base), latest, weekChange };
}

const WEEKDAYS_RU = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const WEEKDAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function buildWeekdayProfile(days: string[], jobCounts: Map<string, number>, gigCounts: Map<string, number>, notPolled?: Set<string>): WeekdayPoint[] {
  if (days.length < MIN_BASE_DAYS) return [];
  const sampled = days.filter((d) => !notPolled?.has(d));
  if (sampled.length < MIN_BASE_DAYS) return [];
  const buckets = Array.from({ length: 7 }, (_, i) => ({
    isoDay: i + 1,
    label: WEEKDAYS_RU[i]!,
    labelEn: WEEKDAYS_EN[i]!,
    jobs: [] as number[],
    gigs: [] as number[],
  }));
  for (const d of sampled) {
    const utcDay = new Date(`${d}T12:00:00Z`).getUTCDay();
    const idx = (utcDay + 6) % 7;
    buckets[idx]!.jobs.push(jobCounts.get(d) ?? 0);
    buckets[idx]!.gigs.push(gigCounts.get(d) ?? 0);
  }
  const avg = (arr: number[]): number => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const overallJobMean = avg(sampled.map((d) => jobCounts.get(d) ?? 0));
  const overallGigMean = avg(sampled.map((d) => gigCounts.get(d) ?? 0));
  return buckets.map((b) => {
    const jobAvg = round1(avg(b.jobs));
    const gigAvg = round1(avg(b.gigs));
    return {
      isoDay: b.isoDay,
      label: b.label,
      labelEn: b.labelEn,
      jobAvg,
      gigAvg,
      jobPctOfMean: overallJobMean > 0 ? Math.round((jobAvg / overallJobMean) * 100) : 0,
      gigPctOfMean: overallGigMean > 0 ? Math.round((gigAvg / overallGigMean) * 100) : 0,
    };
  });
}

export function buildIndex(rows: ResearchDailyRow[], now: Date = new Date()): OpenradarIndex {
  const today = now.toISOString().slice(0, 10);
  const days: string[] = [];
  for (let d = PANEL_START; d < today; d = addDays(d, 1)) days.push(d);
  // The base is final once November is over; before that, every day so far stands in for it.
  const provisional = today < BASE.to;
  const baseDays = provisional ? days : days.filter((d) => d >= BASE.from && d < BASE.to);
  // A day with no saved rows at all was not collected: a gap, not a zero.
  const sampledDays = new Set(rows.map((r) => r.day));
  const notPolled = new Set(days.filter((d) => !sampledDays.has(d)));

  const panelRows = rows.filter((r) => r.scope === 'ru' && (r.type === 'job' || r.type === 'gig') && RU_PANEL_BOARDS.has(r.platform) && (r.panelN ?? 0) > 0);
  const countsOf = (filter: (r: ResearchDailyRow) => boolean): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const r of panelRows) if (filter(r)) counts.set(r.day, (counts.get(r.day) ?? 0) + r.panelN!);
    return counts;
  };

  const jobCounts = countsOf((r) => r.type === 'job');
  const gigCounts = countsOf((r) => r.type === 'gig');
  const jobsSeries = series(days, jobCounts, baseDays, notPolled);
  const itJobsSeries = series(days, countsOf((r) => r.type === 'job' && TECH_ROLES.has(r.role)), baseDays, notPolled);
  const gigsSeries = series(days, gigCounts, baseDays, notPolled);
  const totalJobBase = jobsSeries.base ?? 0;

  const roleSlugs = [...new Set(panelRows.filter((r) => r.type === 'job' && r.role !== OTHER_ROLE.slug).map((r) => r.role))];
  const roles: RoleIndex[] = roleSlugs
    .map((slug) => ({ slug, s: series(days, countsOf((r) => r.type === 'job' && r.role === slug), baseDays, notPolled) }))
    .filter(({ s }) => s.base !== undefined && s.base >= ROLE_MIN_BASE)
    .map(({ slug, s }) => ({
      slug,
      label: roleDef(slug)?.label ?? slug,
      base: s.base!,
      sharePct: totalJobBase > 0 ? round1((s.base! / totalJobBase) * 100) : undefined,
      latest: s.latest,
      weekChange: s.weekChange,
      recentCounts: s.points.slice(-7).map((p) => p.count),
    }))
    .sort((a, b) => b.base - a.base);

  const platformKeys = [...new Set(panelRows.map((r) => `${r.type}|${r.platform}`))];
  const byPlatform: PlatformIndex[] = platformKeys
    .map((key) => {
      const [type, platform] = key.split('|') as ['job' | 'gig', string];
      const s = series(days, countsOf((r) => r.type === type && r.platform === platform), baseDays, notPolled);
      return { platform, type, s };
    })
    .filter(({ s }) => s.base !== undefined && s.base >= 0.5)
    .map(({ platform, type, s }) => ({
      platform,
      type,
      base: s.base!,
      latest: s.latest,
      weekChange: s.weekChange,
    }))
    .sort((a, b) => (a.type === b.type ? b.base - a.base : a.type === 'job' ? -1 : 1));

  // International panel: uses panelN when present, or n on dedicated international reference boards
  // so historical daily rows saved before international presets joined PANEL_PRESETS are preserved seamlessly.
  const intlRows = rows.filter(
    (r) =>
      r.scope === 'intl' &&
      (r.type === 'job' || r.type === 'gig') &&
      INTL_PANEL_BOARDS.has(r.platform) &&
      ((r.panelN ?? 0) > 0 || r.n > 0),
  );
  const intlVal = (r: ResearchDailyRow): number => ((r.panelN ?? 0) > 0 ? r.panelN! : r.n);
  const intlPlatformKey = (platform: string): string =>
    platform === 'boards.greenhouse.io' || platform === 'job-boards.eu.greenhouse.io'
      ? 'job-boards.greenhouse.io'
      : platform;
  const intlCountsOf = (filter: (r: ResearchDailyRow) => boolean): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const r of intlRows) if (filter(r)) counts.set(r.day, (counts.get(r.day) ?? 0) + intlVal(r));
    return counts;
  };
  const intlJobCounts = intlCountsOf((r) => r.type === 'job');
  const intlGigCounts = intlCountsOf((r) => r.type === 'gig');
  const intlJobsSeries = series(days, intlJobCounts, baseDays, notPolled);
  const intlItJobsSeries = series(days, intlCountsOf((r) => r.type === 'job' && TECH_ROLES.has(r.role)), baseDays, notPolled);
  const intlGigsSeries = series(days, intlGigCounts, baseDays, notPolled);
  const intlTotalJobBase = intlJobsSeries.base ?? 0;

  const intlRoleSlugs = [...new Set(intlRows.filter((r) => r.type === 'job' && r.role !== OTHER_ROLE.slug).map((r) => r.role))];
  const intlRoles: RoleIndex[] = intlRoleSlugs
    .map((slug) => ({ slug, s: series(days, intlCountsOf((r) => r.type === 'job' && r.role === slug), baseDays, notPolled) }))
    .filter(({ s }) => s.base !== undefined && s.base >= ROLE_MIN_BASE)
    .map(({ slug, s }) => ({
      slug,
      label: roleDef(slug)?.label ?? slug,
      base: s.base!,
      sharePct: intlTotalJobBase > 0 ? round1((s.base! / intlTotalJobBase) * 100) : undefined,
      latest: s.latest,
      weekChange: s.weekChange,
      recentCounts: s.points.slice(-7).map((p) => p.count),
    }))
    .sort((a, b) => b.base - a.base);

  const intlPlatformKeys = [...new Set(intlRows.map((r) => `${r.type}|${intlPlatformKey(r.platform)}`))];
  const intlByPlatform: PlatformIndex[] = intlPlatformKeys
    .map((key) => {
      const [type, platform] = key.split('|') as ['job' | 'gig', string];
      const s = series(days, intlCountsOf((r) => r.type === type && intlPlatformKey(r.platform) === platform), baseDays, notPolled);
      return { platform, type, s };
    })
    .filter(({ s }) => s.base !== undefined && s.base >= 0.5)
    .map(({ platform, type, s }) => ({
      platform,
      type,
      base: s.base!,
      latest: s.latest,
      weekChange: s.weekChange,
    }))
    .sort((a, b) => (a.type === b.type ? b.base - a.base : a.type === 'job' ? -1 : 1));

  return {
    version: INDEX_VERSION,
    updatedAt: now.toISOString(),
    meta: {
      panelVersion: PANEL_VERSION,
      baseVersion: BASE_VERSION,
      sampledDays: sampledDays.size,
      gapDays: [...notPolled],
      calendarDays: days.flatMap((day) => {
        const label = calendarFlag(day);
        return label ? [{ day, label }] : [];
      }),
    },
    freshnessGate: {
      thresholds: { ...FRESH_NUMBERS },
      lookbackDays: NUMBER_LOOKBACK_DAYS,
      redoDays: REDO_DAYS,
    },
    base: { ...BASE, provisional, days: baseDays.length },
    panel: PANEL,
    jobs: jobsSeries,
    itJobs: itJobsSeries,
    gigs: gigsSeries,
    roles,
    byPlatform,
    weekdayProfile: buildWeekdayProfile(days, jobCounts, gigCounts, notPolled),
    intl: {
      panel: INTL_PANEL,
      jobs: intlJobsSeries,
      itJobs: intlItJobsSeries,
      gigs: intlGigsSeries,
      roles: intlRoles,
      byPlatform: intlByPlatform,
      weekdayProfile: buildWeekdayProfile(days, intlJobCounts, intlGigCounts, notPolled),
    },
  };
}

let cached: { at: number; index: OpenradarIndex } | undefined;
const CACHE_MS = 60 * 60_000;

let building: Promise<OpenradarIndex> | undefined;

/**
 * The built index is kept on disk too. The daily counts it is made of survive restarts, but the
 * first build after one still re-reads a month of posts and took 50 s on production, while the
 * report page has a snapshot. Same shape, same gzip, same 26-hour freshness rule.
 */
const SNAPSHOT_FILE = join('data', 'cache', 'openradar-index.json.gz');

export function saveIndexSnapshot(dir = '.'): void {
  if (!cached) return;
  try {
    const file = join(dir, SNAPSHOT_FILE);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, gzipSync(Buffer.from(JSON.stringify({ at: cached.at, index: cached.index })), { level: 6 }));
    renameSync(tmp, file);
  } catch {
    // A snapshot is a convenience: a full disk must not break the index.
  }
}

/** Load a snapshot written by saveIndexSnapshot, if it is fresh enough to show. */
export async function loadIndexSnapshot(now: Date = new Date(), dir = '.'): Promise<boolean> {
  try {
    const packed = await readFile(join(dir, SNAPSHOT_FILE));
    const raw = JSON.parse((await promisify(gunzip)(packed)).toString('utf8')) as { at?: number; index?: OpenradarIndex };
    if (!raw.at || !raw.index) return false;
    if (now.getTime() - raw.at > 26 * 60 * 60_000) return false;
    cached = { at: raw.at, index: raw.index };
    return true;
  } catch {
    return false;
  }
}

export function resetIndexCache(): void {
  cached = undefined;
  building = undefined;
}

/** Like the live report: a stale index is served at once while the next one is built. */
export async function openradarIndex(store: Store, now: Date = new Date(), options: DeriveOptions = {}): Promise<OpenradarIndex> {
  if (cached && now.getTime() - cached.at < CACHE_MS) return cached.index;
  building ??= buildOpenradarIndex(store, now, options).finally(() => {
    building = undefined;
  });
  if (cached) {
    building.catch(() => {});
    return cached.index;
  }
  return building;
}

async function buildOpenradarIndex(store: Store, now: Date, options: DeriveOptions): Promise<OpenradarIndex> {
  await ensureDailyCounts(store, now, options);
  const rows = (await store.listResearchDaily?.(PANEL_START, now.toISOString().slice(0, 10))) ?? [];
  const index = buildIndex(rows, now);
  cached = { at: now.getTime(), index };
  saveIndexSnapshot();
  return index;
}

export function indexCsv(index: OpenradarIndex): string {
  const cell = (value: unknown): string => {
    const text = value === undefined || value === null ? '' : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = ['date,type,count,avg7,index,sampled,calendar,avg7_low,avg7_high,index_low,index_high'];
  const streams: Array<[string, IndexSeries]> = [['job', index.jobs], ['gig', index.gigs]];
  if (index.intl?.jobs.points.some((p) => p.count > 0)) streams.push(['intl-job', index.intl.jobs]);
  if (index.intl?.gigs.points.some((p) => p.count > 0)) streams.push(['intl-gig', index.intl.gigs]);
  for (const [type, s] of streams) {
    for (const p of s.points) {
      lines.push([
        p.date,
        type,
        p.sampled === false ? '' : p.count,
        p.avg7 ?? '',
        p.index ?? '',
        p.sampled === false ? '0' : '1',
        p.calendar ?? '',
        p.avg7Low ?? '',
        p.avg7High ?? '',
        p.indexLow ?? '',
        p.indexHigh ?? '',
      ].map(cell).join(','));
    }
  }
  return `${lines.join('\n')}\n`;
}
