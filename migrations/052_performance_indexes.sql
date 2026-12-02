-- 052_performance_indexes.sql
-- Eliminate full sequential scans on hot background workers and public views,
-- enable ParadeDB TopK scan on (created_at DESC, id COLLATE "C" DESC),
-- and disable unused tsvector recalculation when pg_search is active.

-- 1. Lowercased skills array helper + GIN index for skill filters and /leads/:id "similar"
CREATE OR REPLACE FUNCTION lead_skills_lower(p_skills jsonb) RETURNS text[] AS $$
  SELECT CASE
    WHEN p_skills IS NULL OR jsonb_typeof(p_skills) <> 'array' THEN '{}'::text[]
    ELSE ARRAY(SELECT lower(elem) FROM jsonb_array_elements_text(p_skills) AS elem)
  END;
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE;

CREATE INDEX IF NOT EXISTS idx_leads_skills_lower_gin
  ON leads USING gin (lead_skills_lower(skills_json))
  WHERE archived_at IS NULL AND state = 'active' AND status <> 'rejected';

-- 2. Liveness checker index keyed by extracted URL host
CREATE INDEX IF NOT EXISTS idx_leads_liveness_host
  ON leads ((lower(substring(url from '^https?://([^/:]+)'))), checked_at NULLS FIRST, created_at DESC)
  WHERE state = 'active' AND url IS NOT NULL;

-- 3. Partial indexes for backfill & unapplied model decisions
CREATE INDEX IF NOT EXISTS idx_leads_need_direction
  ON leads (id)
  WHERE direction IS NULL OR direction = '' OR direction = 'other';

CREATE INDEX IF NOT EXISTS idx_leads_need_grade
  ON leads (id)
  WHERE state = 'active' AND status <> 'rejected' AND (grade IS NULL OR grade = '');

CREATE INDEX IF NOT EXISTS idx_model_decisions_unapplied
  ON model_decisions (decided_at DESC)
  WHERE applied IS NULL AND NOT overruled;

-- 4. Partial index for LLM salary extraction queue (listLeadsForModel)
CREATE INDEX IF NOT EXISTS idx_leads_model_queue
  ON leads ((COALESCE((metadata_json->'model'->>'v')::int, 0)), type, created_at DESC)
  WHERE state NOT IN ('hidden_junk', 'hidden_scam')
    AND status NOT IN ('rejected', 'failed')
    AND normalized_usd_min IS NULL
    AND normalized_usd_max IS NULL;

-- 5. Drop dead / unused heavy indexes
DROP INDEX IF EXISTS idx_leads_community_score;
DROP INDEX IF EXISTS idx_leads_title_trgm;

-- 6. Allow ParadeDB hubs to opt out of tsvector maintenance via radar.skip_search_vector = 'on'
--    (applied by scripts/pg-memory-budgets.sh) while keeping tsvector active for fallback/tests,
--    and rebuild idx_leads_paradedb with literal id/direction/grade + numeric fields for TopK.
CREATE OR REPLACE FUNCTION leads_search_vector_trigger() RETURNS trigger AS $$
BEGIN
  IF current_setting('radar.skip_search_vector', true) = 'on' THEN
    NEW.search_vector := NULL;
    RETURN NEW;
  END IF;
  NEW.search_vector := leads_generate_search_vector(
    NEW.title,
    NEW.skills_json,
    NEW.direction,
    NEW.category,
    NEW.text
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_search') THEN
    EXECUTE 'DROP INDEX IF EXISTS idx_leads_paradedb';
    EXECUTE 'CREATE INDEX idx_leads_paradedb ON leads USING bm25 (
      (id::pdb.literal),
      title,
      skills_json,
      (direction::pdb.literal),
      text,
      created_at,
      archived_at,
      (state::pdb.literal),
      (status::pdb.literal),
      (type::pdb.literal),
      (workplace_type::pdb.literal),
      (grade::pdb.literal),
      normalized_usd_min,
      normalized_usd_max,
      score
    )';
  END IF;
END $do$;
