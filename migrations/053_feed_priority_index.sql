-- 053_feed_priority_index.sql
-- The default feed ranked non-IT posts above the work the site is about: leads whose title named
-- sales, marketplaces or other trades averaged score 70.6, backend/frontend/devops averaged 65.7.
-- The feed now sorts by (direction priority, hot rank) so IT, digital and creative work opens the
-- page, while every other direction stays in the base and stays reachable by search.
--
-- Sorting by the CASE alone turns the feed into a full sort of 300 000 rows (measured 677 ms
-- against 0.85 ms through idx_leads_feed_active_hot_rank), so the exact ordering expression is
-- indexed here. On production create it CONCURRENTLY so the 4.5 GB table is never write-locked.

CREATE INDEX IF NOT EXISTS idx_leads_feed_priority_rank
  ON leads (
    (CASE WHEN direction IN (
      'backend', 'frontend', 'fullstack', 'devops', 'ml', 'ai', 'qa', 'mobile', 'gamedev',
      'sysadmin', 'security', '1c', 'analyst-data', 'analyst-system', 'data', 'parsing',
      'design', 'marketing', 'content', 'video', 'seo', 'smm', 'product', 'project', 'engineering'
    ) THEN 0 ELSE 1 END),
    (score::double precision + EXTRACT(EPOCH FROM (created_at AT TIME ZONE 'UTC')) / 21600.0) DESC,
    created_at DESC,
    id DESC
  )
  WHERE archived_at IS NULL AND state = 'active' AND status <> 'rejected';
