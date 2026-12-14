import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { loadIndexSnapshot, resetIndexCache, saveIndexSnapshot } from '../src/research/index.ts';
import type { OpenradarIndex } from '../src/research/index.ts';

/**
 * The index snapshot that lets a restart serve /research/index before the first build
 * (measured 50 s on production: the first build re-reads a month of posts).
 */
describe('index snapshot', () => {
  const index = { version: 2, updatedAt: '2026-11-30T12:00:00.000Z', base: { from: '2026-11-09', to: '2026-12-07', provisional: true, days: 21 } } as unknown as OpenradarIndex;

  function writeSnapshot(dir: string, at: number): void {
    mkdirSync(join(dir, 'data', 'cache'), { recursive: true });
    const body = JSON.stringify({ at, index });
    writeFileSync(join(dir, 'data', 'cache', 'openradar-index.json.gz'), gzipSync(Buffer.from(body, 'utf8')));
  }

  it('reads back a fresh snapshot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-index-'));
    try {
      resetIndexCache();
      expect(await loadIndexSnapshot(new Date(), dir)).toBe(false);
      writeSnapshot(dir, Date.parse('2026-11-30T12:00:00Z'));
      expect(await loadIndexSnapshot(new Date('2026-11-30T13:00:00Z'), dir)).toBe(true);
    } finally {
      resetIndexCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores a snapshot older than a day', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-index-'));
    try {
      resetIndexCache();
      writeSnapshot(dir, Date.parse('2026-11-28T12:00:00Z'));
      expect(await loadIndexSnapshot(new Date('2026-11-30T12:00:00Z'), dir)).toBe(false);
    } finally {
      resetIndexCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores broken gzip and writes nothing without a built index', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-index-'));
    try {
      resetIndexCache();
      expect(() => saveIndexSnapshot(dir)).not.toThrow();
      mkdirSync(join(dir, 'data', 'cache'), { recursive: true });
      writeFileSync(join(dir, 'data', 'cache', 'openradar-index.json.gz'), 'not gzip');
      expect(await loadIndexSnapshot(new Date(), dir)).toBe(false);
    } finally {
      resetIndexCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
