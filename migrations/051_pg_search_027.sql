-- 051_pg_search_027.sql
-- Move pg_search to 0.27 and rebuild the BM25 index for it.
--
-- 0.27 pushes an OR of indexable filters into a BitmapOr instead of checking every candidate
-- row against the whole expression (#4678). That OR is exactly the feed's remote filter, which
-- cost 3 s of a 4.5 s full-text search before the wide index cut it to ~1.2 s.
--
-- 0.27 also changes the on-disk layout of some structures, so the index is rebuilt below rather
-- than left to the old format. The rebuild is DROP + CREATE (not CONCURRENTLY: the migration
-- runner wraps each file in a transaction); the window is the deploy stop, as for every migration.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_search')
     AND (SELECT extversion FROM pg_extension WHERE extname = 'pg_search') <> '0.27.1' THEN
    EXECUTE 'ALTER EXTENSION pg_search UPDATE TO ''0.27.1''';
  END IF;
END $do$;

DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_search') THEN
    EXECUTE 'DROP INDEX IF EXISTS idx_leads_paradedb';
    EXECUTE 'CREATE INDEX idx_leads_paradedb ON leads USING bm25 (id, title, skills_json, direction, text, created_at, archived_at, (state::pdb.literal), (status::pdb.literal), (type::pdb.literal), (workplace_type::pdb.literal))';
  END IF;
END $do$;
