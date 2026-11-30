-- 049_leads_remote_effective.sql
-- One stored flag for the feed's "remote" filter.
--
-- Measured on production 30.11.2026, 372k leads: of the 4.5 s a full-text search took, about 3 s
-- went to this five-branch OR. ParadeDB cannot push text regexes or COALESCE through its index,
-- so every candidate row is checked against the whole expression as a heap filter. Stored as one
-- boolean, the same filter costs a column read and the index can push it down.
--
-- The expression below is exactly the one the feed used before; the flag must stay equivalent.
-- The trigger keeps it right for rows the pipeline later reclassifies (workplace_type, city).

ALTER TABLE leads ADD COLUMN IF NOT EXISTS is_remote_effective boolean;

CREATE OR REPLACE FUNCTION leads_set_remote_effective() RETURNS trigger AS $$
BEGIN
  NEW.is_remote_effective := (
    NEW.is_remote IS TRUE
    OR NEW.workplace_type = 'remote'
    OR NEW.city ~* '^(онлайн|удал)'
    OR (COALESCE(NEW.type, 'gig') <> 'job' AND NEW.workplace_type IS NULL AND (NEW.city IS NULL OR btrim(NEW.city) = ''))
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS leads_remote_effective_trg ON leads;
CREATE TRIGGER leads_remote_effective_trg
  BEFORE INSERT OR UPDATE OF is_remote, workplace_type, city, type ON leads
  FOR EACH ROW EXECUTE FUNCTION leads_set_remote_effective();

-- Backfill once, with the same expression, so no row is left without a value.
UPDATE leads
   SET is_remote_effective = (
     is_remote IS TRUE
     OR workplace_type = 'remote'
     OR city ~* '^(онлайн|удал)'
     OR (COALESCE(type, 'gig') <> 'job' AND workplace_type IS NULL AND (city IS NULL OR btrim(city) = ''))
   )
 WHERE is_remote_effective IS NULL;

ALTER TABLE leads ALTER COLUMN is_remote_effective SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_leads_remote_effective ON leads (is_remote_effective) WHERE archived_at IS NULL;
