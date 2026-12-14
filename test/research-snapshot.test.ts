import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { liveSnapshotParts, loadLiveSnapshot, resetResearchCache, saveLiveSnapshot } from '../src/research/service.ts';
import { writeGzipJson } from '../src/research/snapshot-file.ts';
import type { Report } from '../src/research/report.ts';

/**
 * The disk snapshot that lets a restart serve /research before the first cold build
 * (measured 206 s on production with 336k posts). It is gzipped: the plain JSON was 121 MB.
 */
describe('live report snapshot', () => {
  const report = {
    period: { label: 'РЅРѕСЏР±СЂСЊ', from: '2026-11-01T00:00:00.000Z', to: '2026-11-30T12:00:00.000Z' },
    jobs: { total: 10 },
  } as unknown as Report;

  function writeSnapshot(dir: string, at: number): void {
    mkdirSync(join(dir, 'data', 'cache'), { recursive: true });
    const body = JSON.stringify({ at, report, records: [{ id: 'lead-1', date: '2026-11-29' }] });
    writeFileSync(join(dir, 'data', 'cache', 'live-report.json.gz'), gzipSync(Buffer.from(body, 'utf8')));
  }

  it('reads back a fresh compressed snapshot after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-snapshot-'));
    try {
      resetResearchCache();
      expect(await loadLiveSnapshot(new Date(), dir)).toBe(false);
      writeSnapshot(dir, Date.parse('2026-11-30T12:00:00Z'));
      expect(await loadLiveSnapshot(new Date('2026-11-30T13:00:00Z'), dir)).toBe(true);
    } finally {
      resetResearchCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores a snapshot older than a day', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-snapshot-'));
    try {
      resetResearchCache();
      writeSnapshot(dir, Date.parse('2026-11-28T12:00:00Z'));
      expect(await loadLiveSnapshot(new Date('2026-11-30T12:00:00Z'), dir)).toBe(false);
    } finally {
      resetResearchCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores a plain-JSON file from the first version and broken gzip', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-snapshot-'));
    try {
      resetResearchCache();
      mkdirSync(join(dir, 'data', 'cache'), { recursive: true });
      writeFileSync(join(dir, 'data', 'cache', 'live-report.json.gz'), 'not gzip');
      expect(await loadLiveSnapshot(new Date(), dir)).toBe(false);
    } finally {
      resetResearchCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes nothing when no report has been built', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-snapshot-'));
    try {
      resetResearchCache();
      await expect(saveLiveSnapshot(dir)).resolves.toBeUndefined();
      expect(await loadLiveSnapshot(new Date(), dir)).toBe(false);
    } finally {
      resetResearchCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The 121 MB of JSON used to be one string, gzipped on the main thread: the process stood
  // still for seconds and every request waiting for a database connection timed out at once.
  it('streams the parts to the bytes one JSON.stringify would write, and a restart reads them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-snapshot-'));
    try {
      const snapshot = {
        at: Date.parse('2026-11-30T12:00:00Z'),
        report,
        records: [{ id: 'lead-1', date: '2026-11-29' }, { id: 'lead-2', date: '2026-11-28', note: 'quote " and , bracket ]' }],
      };
      const file = join(dir, 'data', 'cache', 'live-report.json.gz');
      await writeGzipJson(file, () => liveSnapshotParts(snapshot as never));
      expect(JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'))).toEqual(snapshot);
      resetResearchCache();
      expect(await loadLiveSnapshot(new Date('2026-11-30T13:00:00Z'), dir)).toBe(true);
    } finally {
      resetResearchCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
