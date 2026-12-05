/**
 * Employer names as published in the report. The deduplication pipeline already keeps a
 * company key; here the same key joins differently written names (legal forms, quotes,
 * casing) so HHI, CR5 and employer tables describe employers rather than spellings.
 */
import { normalizeCompany } from '../core/company.ts';

export interface EmployerCount {
  name: string;
  n: number;
  key: string;
}

/** A comparable key for a company name; undefined for placeholders. */
export function employerKey(name: string | undefined): string | undefined {
  return name ? normalizeCompany(name) : undefined;
}

/**
 * Count posts per employer key, keeping the most frequent written form as the label.
 * Ties are resolved alphabetically so two identical runs publish the same table.
 */
export function employerCounts(names: Array<string | undefined>): EmployerCount[] {
  const groups = new Map<string, { names: Map<string, number>; n: number }>();
  for (const name of names) {
    const key = employerKey(name);
    if (!key) continue;
    const group = groups.get(key) ?? { names: new Map<string, number>(), n: 0 };
    group.n++;
    const label = name!.trim();
    group.names.set(label, (group.names.get(label) ?? 0) + 1);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .map(([key, group]) => {
      const label = [...group.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
      return { key, name: label, n: group.n };
    })
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}
