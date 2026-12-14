/**
 * Builds reports from the store: the live one over the last 30 days (cached for a while)
 * and frozen monthly snapshots, saved once the month is over.
 */
import type { Store } from '../core/store.ts';
import { readFile } from 'node:fs/promises';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { setImmediate as turnOfTheLoop } from 'node:timers/promises';
import { deriveRecord, type DeriveOptions, type ResearchRecord } from './derive.ts';
import { writeGzipJson } from './snapshot-file.ts';
import { ratesOf } from './fx.ts';
import { MONTHS_GEN, buildReport, livePeriod, monthPeriod, REPORT_VERSION, type DatasetCoverage, type Report } from './report.ts';
import { loadValidation } from './validation.ts';

/** Posts are read and derived a page at a time, so only one page of full texts is in memory. */
const PAGE = 2_000;
/** How many posts are derived before the thread is given up: about half a second of work. */
const DERIVE_CHUNK = 250;
const MAX_LEADS = 500_000;
const LIVE_DAYS = 30;
const CACHE_MS = 15 * 60_000;
/** A month with fewer vacancies than this gets no report of its own. */
const MIN_MONTH_JOBS = 300;

export async function researchRecords(store: Store, from: string, to: string, options: DeriveOptions = {}, pageSize = PAGE): Promise<ResearchRecord[]> {
  if (!store.listLeadsForResearch) return [];
  const records: ResearchRecord[] = [];
  const derive = { ...options, fx: options.fx ?? (await store.listFxRates?.()) };
  let afterId: string | undefined;
  while (records.length < MAX_LEADS) {
    const page = await store.listLeadsForResearch({ from, to, limit: pageSize, afterId });
    // A page takes seconds to derive, and behind it everything waits: the site, the polls, the
    // model calls. The turn is given up on the way, a fraction of a page at a time.
    for (const [index, lead] of page.entries()) {
      records.push(deriveRecord(lead, derive));
      if ((index + 1) % DERIVE_CHUNK === 0) await turnOfTheLoop();
    }
    if (page.length < pageSize) break;
    afterId = page.at(-1)!.id;
  }
  // Newest first, as the dataset and the ties of the report expect.
  return records.sort((a, b) => b.date.localeCompare(a.date) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

let cached: { at: number; report: Report; records: ResearchRecord[] } | undefined;
let cachedRecordsMap: Map<string, ResearchRecord> | undefined;
let cachedRecordsPeriod: { from: string; to: string } | undefined;

/**
 * The report and its records are kept on disk too. A cold build derives a month of posts and
 * takes minutes (measured 206 s on production with 336k posts), so a restart would otherwise
 * leave every /research visitor waiting for it. The snapshot is served until the fresh build wins.
 * It is gzipped: the plain JSON was 121 MB, which is both disk and the whole read into a string.
 */
const SNAPSHOT_FILE = join('data', 'cache', 'live-report.json.gz');

type Snapshot = { at: number; report: Report; records: ResearchRecord[] };

/** The snapshot as JSON in parts: what one JSON.stringify of the whole object would write. */
export function* liveSnapshotParts(snapshot: Snapshot): Generator<string> {
  yield '{"at":';
  yield JSON.stringify(snapshot.at);
  yield ',"report":';
  yield JSON.stringify(snapshot.report);
  yield ',"records":[';
  for (const [index, record] of snapshot.records.entries()) {
    if (index) yield ',';
    yield JSON.stringify(record);
  }
  yield ']}';
}

/**
 * Save the built report and records so a restart serves them before the first live build.
 * Compressed off the main thread, one record at a time.
 */
export async function saveLiveSnapshot(dir = '.'): Promise<void> {
  const snapshot = cached;
  if (!snapshot) return;
  try {
    await writeGzipJson(join(dir, SNAPSHOT_FILE), () => liveSnapshotParts(snapshot));
  } catch {
    // A snapshot is a convenience: a full disk must not break the live report.
  }
}

/** Load a snapshot written by saveLiveSnapshot, if it is fresh enough to show. */
export async function loadLiveSnapshot(now: Date = new Date(), dir = '.'): Promise<boolean> {
  try {
    const packed = await readFile(join(dir, SNAPSHOT_FILE));
    const raw = JSON.parse((await promisify(gunzip)(packed)).toString('utf8')) as { at?: number; report?: Report; records?: ResearchRecord[] };
    if (!raw.at || !raw.report || !Array.isArray(raw.records)) return false;
    if (now.getTime() - raw.at > 26 * 60 * 60_000) return false;
    cached = { at: raw.at, report: raw.report, records: raw.records };
    return true;
  } catch {
    return false;
  }
}

export function resetResearchCache(): void {
  cached = undefined;
  building = undefined;
  csvCache = undefined;
  cachedRecordsMap = undefined;
  cachedRecordsPeriod = undefined;
}

function withRates(report: Report, fx: Record<string, Record<string, number>> | undefined, at: string): Report {
  return { ...report, fx: ratesOf(at.slice(0, 7), fx) };
}

/** The build under way: callers wait for one build, never start a second. */
let building: Promise<{ report: Report; records: ResearchRecord[] }> | undefined;

/**
 * The live report. Building it takes seconds (deriving a month of posts), so a stale report
 * is served at once while a new one is built behind it; only the very first call waits.
 */
export async function liveReport(store: Store, now: Date = new Date(), options: DeriveOptions = {}): Promise<{ report: Report; records: ResearchRecord[] }> {
  if (cached && now.getTime() - cached.at < CACHE_MS) return cached;
  building ??= buildLive(store, now, options).finally(() => {
    building = undefined;
  });
  if (cached) {
    building.catch(() => {});
    return cached;
  }
  return building;
}

async function buildLive(store: Store, now: Date, options: DeriveOptions): Promise<{ report: Report; records: ResearchRecord[] }> {
  const period = livePeriod(now, LIVE_DAYS);
  let records: ResearchRecord[];

  const existingMap = cachedRecordsMap;
  const existingPeriod = cachedRecordsPeriod;
  const canUseIncremental = existingMap !== undefined
    && existingPeriod !== undefined
    && period.to >= existingPeriod.to;

  if (canUseIncremental && existingMap && existingPeriod) {
    // 1. Evict records that fell out of the rolling 30-day window
    const minDate = period.from.slice(0, 10);
    for (const [id, r] of existingMap.entries()) {
      if (r.date < minDate) {
        existingMap.delete(id);
      }
    }

    // 2. Query only the delta since the previous fetch (with 10-minute safety buffer)
    const deltaFrom = new Date(Date.parse(existingPeriod.to) - 10 * 60_000).toISOString();
    const newRecords = await researchRecords(store, deltaFrom, period.to, options);
    for (const r of newRecords) {
      existingMap.set(r.id, r);
    }

    // 3. Collect and sort (newest first, identical to researchRecords)
    records = Array.from(existingMap.values()).sort(
      (a, b) => b.date.localeCompare(a.date) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    );
  } else {
    records = await researchRecords(store, period.from, period.to, options);
    cachedRecordsMap = new Map();
    for (const r of records) {
      cachedRecordsMap.set(r.id, r);
    }
  }
  cachedRecordsPeriod = { from: period.from, to: period.to };

  // The base is younger than the window: say from when the data really starts.
  const first = records.reduce<string | undefined>((min, r) => (!min || r.date < min ? r.date : min), undefined);
  if (first && first > period.from.slice(0, 10)) {
    const clamped = livePeriod(now, Math.max(1, Math.ceil((now.getTime() - Date.parse(`${first}T00:00:00Z`)) / 86_400_000)));
    period.label = clamped.label;
    period.from = `${first}T00:00:00.000Z`;
  }
  const report = withRates(buildReport(records, period, 'live', now, loadValidation(now)), await store.listFxRates?.(), period.to);
  report.dataset = datasetCoverageOf(records, now);
  cached = { at: now.getTime(), report, records };
  void saveLiveSnapshot();
  return cached;
}

/** The dataset CSV of one live build: built once per report build, not per request. */
let csvCache: { build: object; csv: string; coverage: DatasetCoverage } | undefined;

/** The newest calendar day is withheld; the cutoff is exclusive. */
export function datasetCutoff(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function datasetCoverageOf(records: ResearchRecord[], now: Date): DatasetCoverage {
  const cutoff = datasetCutoff(now);
  return {
    asOf: now.toISOString(),
    cutoff,
    rows: records.filter((r) => r.date < cutoff).length,
    posts: records.length,
  };
}

/**
 * The live dataset as CSV, cached next to the live report and rebuilt only when the report
 * is. Both the CSV and its coverage are measured from the build time, not the request time.
 */
export async function liveDataset(store: Store, now: Date = new Date(), options: DeriveOptions = {}): Promise<{ csv: string; coverage: DatasetCoverage }> {
  const build = await liveReport(store, now, options);
  if (csvCache?.build === build) return { csv: csvCache.csv, coverage: csvCache.coverage };
  const at = 'at' in build && typeof build.at === 'number' ? new Date(build.at) : now;
  const coverage = datasetCoverageOf(build.records, at);
  const csv = datasetCsv(build.records, at);
  csvCache = { build, csv, coverage };
  return { csv, coverage };
}

export async function liveDatasetCsv(store: Store, now: Date = new Date(), options: DeriveOptions = {}): Promise<string> {
  return (await liveDataset(store, now, options)).csv;
}

export function previousMonth(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export async function buildMonthReport(store: Store, slug: string, now: Date = new Date(), options: DeriveOptions = {}): Promise<Report> {
  const period = monthPeriod(slug);
  const records = await researchRecords(store, period.from, period.to, options);
  // A month the base did not cover from its first day says which days it covers.
  const first = records.reduce<string | undefined>((min, r) => (!min || r.date < min ? r.date : min), undefined);
  if (first && first > period.from.slice(0, 10)) {
    const last = new Date(Date.parse(period.to) - 86_400_000);
    const day = (iso: string): number => Number(iso.slice(8, 10));
    const month = MONTHS_GEN[last.getUTCMonth()]!;
    period.from = `${first}T00:00:00.000Z`;
    period.label = `${period.label} (с ${day(first)} ${month})`;
    period.phrase = `с ${day(first)} по ${last.getUTCDate()} ${month} ${last.getUTCFullYear()} года`;
  }
  const report = withRates(buildReport(records, period, 'month', now, loadValidation(now)), await store.listFxRates?.(), new Date(Date.parse(period.to) - 86_400_000).toISOString());
  // A finished month has no withheld day: the CSV of that snapshot would contain all of it.
  report.dataset = {
    asOf: now.toISOString(),
    cutoff: period.to.slice(0, 10),
    rows: records.filter((r) => r.date < period.to.slice(0, 10)).length,
    posts: records.length,
  };
  return report;
}

/** Saves last month's report once; returns the period when a new snapshot was made. */
export async function ensureMonthlySnapshot(store: Store, now: Date = new Date(), options: DeriveOptions = {}): Promise<string | undefined> {
  if (!store.getResearchSnapshot || !store.saveResearchSnapshot) return undefined;
  const slug = previousMonth(now);
  if (await store.getResearchSnapshot(slug)) return undefined;
  const report = await buildMonthReport(store, slug, now, options);
  if (report.totals.jobs < MIN_MONTH_JOBS) return undefined;
  await store.saveResearchSnapshot(slug, report);
  return slug;
}

export async function monthSnapshot(store: Store, slug: string): Promise<Report | undefined> {
  const saved = await store.getResearchSnapshot?.(slug);
  const report = saved?.report as Report | undefined;
  return report && report.version <= REPORT_VERSION ? report : undefined;
}

const CSV_COLUMNS = [
  'id', 'date', 'type', 'platform', 'role', 'grade', 'language', 'region', 'remote', 'company',
  'pay_min_rub', 'pay_max_rub', 'pay_rub', 'pay_period', 'currency', 'pay_origin', 'ai_mention', 'skills', 'scope',
] as const;

function csvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  const text = Array.isArray(value) ? value.join(';') : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Derived fields only: no post text and no contacts, so the dataset carries the
 * figures and not the boards' content. The newest day is held back like the guest feed.
 */
export function datasetCsv(records: ResearchRecord[], now: Date = new Date()): string {
  const cutoff = datasetCutoff(now);
  const rows = records
    .filter((r) => r.date < cutoff)
    .map((r) => [
      r.id, r.date, r.type, r.platform, r.role, r.grade, r.language, r.region, r.remote ? 1 : 0, r.company,
      r.payMin, r.payMax, r.pay, r.payPeriod, r.currency, r.payOrigin, r.ai ? 1 : 0, r.skills, r.scope,
    ].map(csvCell).join(','));
  return `${CSV_COLUMNS.join(',')}\n${rows.join('\n')}\n`;
}

/**
 * The newest `limit` rows of the dataset, for a reader that will not download 46 MB. The full
 * file is the archive; a sample is what an agent or a crawler can actually fetch and quote.
 */
export function datasetCsvSample(csv: string, limit: number): string {
  const [header, ...rows] = csv.split('\n');
  const body = rows.filter(Boolean).slice(0, limit);
  return `${header}\n${body.join('\n')}\n`;
}

