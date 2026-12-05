/**
 * Publication of the independent human-labelled holdout.
 *
 * `research gold` scores a labelled CSV on the command line; `research publish-validation`
 * turns the same CSV into a small JSON artifact that the live report publishes. Keeping the
 * artifact on disk (not in git) means the texts of hand-labelled posts never leave the server.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OTHER_ROLE } from './derive.ts';
import { parseCsv, scoreGold } from './gold.ts';

export interface ValidationShare {
  n: number;
  right: number;
  pct: number;
}

export interface ValidationRoleAccuracy {
  role: string;
  n: number;
  rulesPct: number;
  modelPct?: number;
}

export interface ValidationConfusion {
  actual: string;
  predicted: string;
  n: number;
}

export interface ResearchValidation {
  generatedAt: string;
  source: string;
  n: number;
  notPosts: number;
  /** Share of rule/model answers correct among labelled posts. */
  accuracy: {
    rulesRole: ValidationShare;
    rulesPay: ValidationShare;
    modelRole: ValidationShare;
    modelPay: ValidationShare;
  };
  byRole: ValidationRoleAccuracy[];
  confusion: { rules: ValidationConfusion[]; model: ValidationConfusion[] };
  threshold: number;
  passed: boolean;
}

const VALIDATION_FILE = join('data', 'research-validation.json');
const share = (right: number, n: number): ValidationShare => ({
  n,
  right,
  pct: n ? Math.round((right / n) * 1000) / 10 : 0,
});

function confusionOf(rows: Array<Record<string, string>>, actualKey: string, predictedKey: string): ValidationConfusion[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const actual = row[actualKey]?.trim();
    const predicted = row[predictedKey]?.trim();
    if (!actual || !predicted) continue;
    const key = `${actual}\u0000${predicted}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, n]) => {
      const [actual, predicted] = key.split('\u0000') as [string, string];
      return { actual, predicted, n };
    })
    .sort((a, b) => b.n - a.n || a.actual.localeCompare(b.actual));
}

/** Turn a hand-labelled gold CSV into the artifact published with the report. */
export function validationFromGold(
  csv: string,
  source = 'gold-holdout.csv',
  now: Date = new Date(),
  threshold = 0.85,
): ResearchValidation {
  const rows = parseCsv(csv);
  const score = scoreGold(rows);
  const labeled = rows.filter((row) => row.gold_role && row.gold_role !== OTHER_ROLE.slug);
  const byRole = Object.entries(score.byRole)
    .map(([role, value]) => ({
      role,
      n: value.rules.n,
      rulesPct: share(value.rules.right, value.rules.n).pct,
      ...(value.model.n ? { modelPct: share(value.model.right, value.model.n).pct } : {}),
    }))
    .sort((a, b) => b.n - a.n || a.role.localeCompare(b.role));
  const accuracy = {
    rulesRole: share(score.rules.role.right, score.rules.role.n),
    rulesPay: share(score.rules.pay.right, score.rules.pay.n),
    modelRole: share(score.model.role.right, score.model.role.n),
    modelPay: share(score.model.pay.right, score.model.pay.n),
  };
  return {
    generatedAt: now.toISOString(),
    source,
    n: score.n,
    notPosts: score.notPosts,
    accuracy,
    byRole,
    confusion: {
      rules: confusionOf(labeled, 'gold_role', 'rules_role'),
      model: confusionOf(labeled, 'gold_role', 'model_role'),
    },
    threshold,
    passed:
      accuracy.rulesRole.n >= 30 &&
      accuracy.rulesPay.n >= 30 &&
      accuracy.rulesRole.pct / 100 >= threshold &&
      accuracy.rulesPay.pct / 100 >= threshold,
  };
}

/** Rule-level role error rate, from 0 to 1; undefined when there is no usable holdout. */
export function roleErrorRateOf(validation: ResearchValidation | undefined): number | undefined {
  if (!validation || validation.accuracy.rulesRole.n < 30) return undefined;
  return Math.min(0.95, Math.max(0, 1 - validation.accuracy.rulesRole.pct / 100));
}

export function saveValidation(validation: ResearchValidation, dir = '.'): void {
  const file = join(dir, VALIDATION_FILE);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(validation, null, 2));
  renameSync(tmp, file);
}

/** A stale artifact is not silently published as current accuracy. */
export function loadValidation(now: Date = new Date(), dir = '.', maxAgeDays = 180): ResearchValidation | undefined {
  try {
    const value = JSON.parse(readFileSync(join(dir, VALIDATION_FILE), 'utf8')) as ResearchValidation;
    if (!value.generatedAt || !value.accuracy || Date.parse(value.generatedAt) > now.getTime()) return undefined;
    if (now.getTime() - Date.parse(value.generatedAt) > maxAgeDays * 86_400_000) return undefined;
    return value;
  } catch {
    return undefined;
  }
}
