import { describe, expect, it } from 'vitest';
import pg from 'pg';

/**
 * Migration 049 stores the feed's "remote" filter as one boolean. The whole point is that the
 * stored flag means exactly what the old five-branch expression meant, so this compares them
 * row by row on the edge cases (city markers, gigs without a workplace, hybrid, onsite).
 * Postgres-only: the in-memory store has no SQL.
 */
const pgMode = process.env.RADAR_TEST_STORE === 'postgres';
const url = process.env.DATABASE_URL || 'postgres://radar:radar@127.0.0.1:5432/radar_test';

const OLD_EXPRESSION = `(l.is_remote IS TRUE
  OR l.workplace_type = 'remote'
  OR l.city ~* '^(онлайн|удал)'
  OR (COALESCE(l.type, 'gig') <> 'job' AND l.workplace_type IS NULL AND (l.city IS NULL OR btrim(l.city) = '')))`;

describe.skipIf(!pgMode)('leads.is_remote_effective', () => {
  it('stores exactly the feed’s old five-branch expression', async () => {
    const pool = new pg.Pool({ connectionString: url });
    try {
      await pool.query(`INSERT INTO sources (id, kind, title) VALUES ('src-remote-test', 'rss', 'test') ON CONFLICT DO NOTHING`);
      const cases: Array<{ city: string | null; workplace: string | null; type: string; isRemote: boolean }> = [
        { city: 'Москва', workplace: 'onsite', type: 'job', isRemote: false },
        { city: 'онлайн', workplace: null, type: 'job', isRemote: false },
        { city: 'Удалённо', workplace: 'remote', type: 'job', isRemote: false },
        { city: 'ОНЛАЙН', workplace: 'onsite', type: 'job', isRemote: false },
        { city: null, workplace: null, type: 'gig', isRemote: false },
        { city: '', workplace: null, type: 'gig', isRemote: false },
        { city: '   ', workplace: null, type: 'gig', isRemote: false },
        { city: null, workplace: null, type: 'job', isRemote: false },
        { city: 'Москва', workplace: null, type: 'job', isRemote: false },
        { city: 'Казань', workplace: 'hybrid', type: 'job', isRemote: true },
      ];
      let i = 0;
      for (const c of cases) {
        i++;
        await pool.query(
          `INSERT INTO leads (id, source_id, external_id, url, title, text, type, state, status, city, workplace_type, is_remote, fingerprint, title_key)
           VALUES ($1, 'src-remote-test', $1, 'https://example.com/' || $1, 't', 't', $2, 'active', 'new', $3, $4, $5, $6, 'k' || $1)`,
          [`lead-${i}`, c.type, c.city, c.workplace, c.isRemote, `fp-${i}`],
        );
      }

      // Migration 049 fills new rows from the trigger; older rows are filled by the batch command.
      const mismatched = await pool.query(`SELECT count(*)::int AS n FROM leads l WHERE l.is_remote_effective IS DISTINCT FROM ${OLD_EXPRESSION}`);
      expect(mismatched.rows[0].n).toBe(0);

      // The feed's predicate (new) and the old one select the same rows.
      const viaFlag = await pool.query(
        `SELECT l.id FROM leads l WHERE l.archived_at IS NULL AND l.state = 'active' AND l.status <> 'rejected' AND l.is_remote_effective = true ORDER BY l.id`,
      );
      const viaOld = await pool.query(
        `SELECT l.id FROM leads l WHERE l.archived_at IS NULL AND l.state = 'active' AND l.status <> 'rejected' AND ${OLD_EXPRESSION} ORDER BY l.id`,
      );
      expect(viaFlag.rows.map((r) => r.id)).toEqual(viaOld.rows.map((r) => r.id));
    } finally {
      await pool.end();
    }
  });

  it('keeps the flag right when the pipeline reclassifies a lead', async () => {
    const pool = new pg.Pool({ connectionString: url });
    try {
      await pool.query(`INSERT INTO sources (id, kind, title) VALUES ('src-remote-test', 'rss', 'test') ON CONFLICT DO NOTHING`);
      await pool.query(
        `INSERT INTO leads (id, source_id, external_id, url, title, text, type, state, status, city, workplace_type, is_remote, fingerprint, title_key)
         VALUES ('lead-move', 'src-remote-test', 'lead-move', 'https://example.com/move', 't', 't', 'job', 'active', 'new', 'Москва', 'onsite', false, 'fp-move', 'k-move')`,
      );
      const before = await pool.query(`SELECT is_remote_effective FROM leads WHERE id = 'lead-move'`);
      expect(before.rows[0].is_remote_effective).toBe(false);

      await pool.query(`UPDATE leads SET city = 'Удалённо' WHERE id = 'lead-move'`);
      const after = await pool.query(`SELECT is_remote_effective FROM leads WHERE id = 'lead-move'`);
      expect(after.rows[0].is_remote_effective).toBe(true);
    } finally {
      await pool.end();
    }
  });

  it('fills rows written before the backfill, and the feed still matches the old expression meanwhile', async () => {
    const pool = new pg.Pool({ connectionString: url });
    try {
      await pool.query(`INSERT INTO sources (id, kind, title) VALUES ('src-remote-test', 'rss', 'test') ON CONFLICT DO NOTHING`);
      // A row from before 049: no flag yet, exactly like the 372k existing leads.
      await pool.query(
        `INSERT INTO leads (id, source_id, external_id, url, title, text, type, state, status, city, workplace_type, is_remote, fingerprint, title_key, is_remote_effective)
         VALUES ('lead-old', 'src-remote-test', 'lead-old', 'https://example.com/old', 't', 't', 'gig', 'active', 'new', NULL, NULL, false, 'fp-old', 'k-old', NULL)`,
      );
      // The feed predicate keeps the old expression for rows the backfill has not reached.
      const feedPredicate = `(l.is_remote_effective = true OR (l.is_remote_effective IS NULL AND ${OLD_EXPRESSION}))`;
      const hidden = await pool.query(`SELECT count(*)::int AS n FROM leads l WHERE NOT ${feedPredicate} AND l.id = 'lead-old'`);
      expect(hidden.rows[0].n).toBe(0);

      const { PostgresStore } = await import('../src/store/postgres.ts');
      const store = new PostgresStore(url);
      try {
        const filled = await store.backfillRemoteEffective(2);
        expect(filled).toBeGreaterThanOrEqual(1);
      } finally {
        await store.close();
      }
      const filledRow = await pool.query(`SELECT is_remote_effective FROM leads WHERE id = 'lead-old'`);
      expect(filledRow.rows[0].is_remote_effective).toBe(true);
    } finally {
      await pool.end();
    }
  });
});
