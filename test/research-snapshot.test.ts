import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { loadLiveSnapshot, resetResearchCache, saveLiveSnapshot } from '../src/research/service.ts';
import type { Report } from '../src/research/report.ts';

/**
 * The disk snapshot that lets a restart serve /research before the first cold build
 * (measured 206 s on production with 336k posts). It is gzipped: the plain JSON was 121 MB.
 */
describe('live report snapshot', () => {
  const report = {
    period: { label: 'ноябрь', from: '2026-11-01T00:00:00.000Z', to: '2026-11-30T12:00:00.000Z' },
    jobs: { total: 10 },
  } as unknown as Report;

  function writeSnapshot(dir: string, at: number): void {
    mkdirSync(join(dir, 'data', 'cache'), { recursive: true });
    const body = JSON.stringify({ at, report, records: [{ id: 'lead-1', date: '2026-11-29' }] });
    writeFileSync(join(dir, 'data', 'cache', 'live-report.json.gz'), gzipSync(Buffer.from(body, 'utf8')));
  }

  it('reads back a fresh compressed snapshot after a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-snapshot-'));
    try {
      resetResearchCache();
      expect(loadLiveSnapshot(new Date(), dir)).toBe(false);
      writeSnapshot(dir, Date.parse('2026-11-30T12:00:00Z'));
      expect(loadLiveSnapshot(new Date('2026-11-30T13:00:00Z'), dir)).toBe(true);
    } finally {
      resetResearchCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores a snapshot older than a day', () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-snapshot-'));
    try {
      resetResearchCache();
      writeSnapshot(dir, Date.parse('2026-11-28T12:00:00Z'));
      expect(loadLiveSnapshot(new Date('2026-11-30T12:00:00Z'), dir)).toBe(false);
    } finally {
      resetResearchCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores a plain-JSON file from the first version and broken gzip', () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-snapshot-'));
    try {
      resetResearchCache();
      mkdirSync(join(dir, 'data', 'cache'), { recursive: true });
      writeFileSync(join(dir, 'data', 'cache', 'live-report.json.gz'), 'not gzip');
      expect(loadLiveSnapshot(new Date(), dir)).toBe(false);
    } finally {
      resetResearchCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes nothing when no report has been built', () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-snapshot-'));
    try {
      resetResearchCache();
      expect(() => saveLiveSnapshot(dir)).not.toThrow();
      expect(loadLiveSnapshot(new Date(), dir)).toBe(false);
    } finally {
      resetResearchCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
