-- 054_feed_type_balance.sql
-- With direction priority alone the front page filled with 50 vacancies while 45 000 orders were
-- live: vacancies average score 67.3 against 61.5 for orders, because a vacancy carries a company,
-- a city and a stated salary. A freelancer who came for orders saw none. The feed now ranks by
-- direction priority, then by a score with a 12-point vacancy handicap (twice the average gap),
-- which balances the first screen at 26 orders and 24 vacancies.
--
-- Sorting by this expression without an index costs a 677 ms sort of 300 000 rows against a
-- sub-millisecond index scan, so the exact ordering expression is indexed here. Create it
-- CONCURRENTLY on production so the 4.5 GB table is never write-locked.

CREATE INDEX IF NOT EXISTS idx_leads_feed_type_balance_rank
  ON leads (
    (CASE WHEN direction IN (
      'backend', 'frontend', 'fullstack', 'devops', 'ml', 'ai', 'qa', 'mobile', 'gamedev',
      'sysadmin', 'security', '1c', 'analyst-data', 'analyst-system', 'data', 'parsing',
      'design', 'marketing', 'content', 'video', 'seo', 'smm', 'product', 'project', 'engineering'
    ) THEN 0 ELSE 1 END),
    ((score - CASE WHEN type = 'job' THEN 12 ELSE 0 END)::double precision
      + EXTRACT(EPOCH FROM (created_at AT TIME ZONE 'UTC')) / 21600.0) DESC,
    created_at DESC,
    id DESC
  )
  WHERE archived_at IS NULL AND state = 'active' AND status <> 'rejected';
