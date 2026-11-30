-- 050_drop_remote_effective.sql
-- Remove the stored remote flag of migration 049.
--
-- The flag was measured on the production node on 30.11.2026 and did not speed up the feed's
-- full-text search: the search itself stayed around 1.2 s with the plain expression, and with
-- the flag it was slower (1.5-1.8 s). The speedup came from the wide BM25 index instead (577 MB,
-- ~1.2 s against 4.2-4.5 s before). The backfill also rewrote rows into that index and never
-- finished. Nothing reads the column any more, so it and its trigger go.

DROP TRIGGER IF EXISTS leads_remote_effective_trg ON leads;
DROP FUNCTION IF EXISTS leads_set_remote_effective();
DROP INDEX IF EXISTS idx_leads_remote_effective;
ALTER TABLE leads DROP COLUMN IF EXISTS is_remote_effective;
