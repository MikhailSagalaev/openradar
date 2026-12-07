/**
 * Which directions the default feed puts first.
 *
 * openradar promises «IT, digital и креатив», but the ranking only knew `score`, and the score
 * measures how complete a post is, not whether it belongs here. Measured on the hub: leads whose
 * title named non-IT work («менеджер по продажам», «менеджер по маркетплейсам», «помогите продать
 * кухню») averaged 70.6 against 65.7 for backend/frontend/devops, so the front page showed sales
 * above development and 17 of 608 visitors ever opened a lead card.
 *
 * The list is deliberately generous: sales, HR and finance stay in the base and remain reachable
 * by search, they just do not win the first screen. An empty or unknown direction ranks with them.
 */
export const FEED_PRIORITY_DIRECTIONS = [
  'backend', 'frontend', 'fullstack', 'devops', 'ml', 'ai', 'qa', 'mobile', 'gamedev',
  'sysadmin', 'security', '1c', 'analyst-data', 'analyst-system', 'data', 'parsing',
  'design', 'marketing', 'content', 'video', 'seo', 'smm', 'product', 'project', 'engineering',
] as const;

/** 0 for a direction the site is about, 1 for everything else. Mirrors the SQL below. */
export function feedPriorityRank(direction: string | undefined): number {
  return direction && (FEED_PRIORITY_DIRECTIONS as readonly string[]).includes(direction) ? 0 : 1;
}

/**
 * The same rank as an SQL expression. It must match the indexed expression in
 * `migrations/053_feed_priority_index.sql` byte for byte in meaning, or the feed falls back from
 * an index scan (0.85 ms) to a 300 000-row sort (measured 677 ms).
 */
export const FEED_PRIORITY_SQL =
  `CASE WHEN direction IN (${FEED_PRIORITY_DIRECTIONS.map((d) => `'${d}'`).join(', ')}) THEN 0 ELSE 1 END`;
