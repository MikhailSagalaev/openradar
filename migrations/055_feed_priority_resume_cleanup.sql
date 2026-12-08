-- 055_feed_priority_resume_cleanup.sql
-- `parsing` left the priority list: it held 2 018 live leads classified by coincidence (a sales
-- manager with amoCRM in the skills, a reseller profile, a school's tech specialist), and on the
-- hub two of them opened the front page as `gig`. The direction is not what the site promises.
--
-- 053 and 054 indexed the older lists; both are superseded and only cost write time now.
DROP INDEX IF EXISTS idx_leads_feed_priority_rank;
DROP INDEX IF EXISTS idx_leads_feed_type_balance_rank;

CREATE INDEX IF NOT EXISTS idx_leads_feed_type_balance_rank
  ON leads (
    (CASE WHEN direction IN (
      'backend', 'frontend', 'fullstack', 'devops', 'ml', 'ai', 'qa', 'mobile', 'gamedev',
      'sysadmin', 'security', '1c', 'analyst-data', 'analyst-system', 'data',
      'design', 'marketing', 'content', 'video', 'seo', 'smm', 'product', 'project', 'engineering'
    ) THEN 0 ELSE 1 END),
    ((score - CASE WHEN type = 'job' THEN 12 ELSE 0 END)::double precision
      + EXTRACT(EPOCH FROM (created_at AT TIME ZONE 'UTC')) / 21600.0) DESC,
    created_at DESC,
    id DESC
  )
  WHERE archived_at IS NULL AND state = 'active' AND status <> 'rejected';
