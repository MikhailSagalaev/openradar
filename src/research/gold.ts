/**
 * The gold set: posts a person labelled by hand, the only fair measure of the rules and the
 * model. Comparing them with each other says little, since the rules make mistakes too.
 * `research sample` writes a CSV to label; `research gold` scores both against it.
 */
import { createHash } from 'node:crypto';
import type { Lead } from '../core/types.ts';
import { deriveRecord, MIN_CONFIDENCE, normalizePay, OTHER_ROLE } from './derive.ts';
import type { StoredModelFacts } from './model.ts';

export const GOLD_COLUMNS = [
  'id', 'platform', 'type', 'title', 'text', 'rules_role', 'rules_pay', 'rules_period', 'model_role', 'model_pay', 'model_period',
  'gold_is_post', 'gold_role', 'gold_pay', 'gold_period',
] as const;

/** Pay figures this close count as the same. */
const PAY_TOLERANCE = 0.15;

function cell(value: unknown): string {
  const text = value === undefined || value === null ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * A sample in equal shares by platform and type; a hash of the salt and id orders it, so it repeats.
 * Rules are tuned on the default sample: a fresh holdout must always pass a non-empty salt.
 */
export function goldSample(leads: Lead[], size: number, salt = ''): Lead[] {
  const groups = new Map<string, Lead[]>();
  const rank = (id: string): string => createHash('sha256').update(`${salt}\u0000${id}`).digest('hex');
  for (const lead of [...leads].sort((a, b) => rank(a.id).localeCompare(rank(b.id)))) {
    const record = deriveRecord(lead, { useModel: false });
    const key = `${record.platform}|${record.type}|${record.scope}`;
    const list = groups.get(key);
    if (list) list.push(lead);
    else groups.set(key, [lead]);
  }
  const queues = [...groups.values()].sort((a, b) => b.length - a.length);
  const picked: Lead[] = [];
  for (let i = 0; picked.length < size && queues.some((q) => i < q.length); i++) {
    for (const queue of queues) {
      if (picked.length >= size) break;
      if (i < queue.length) picked.push(queue[i]!);
    }
  }
  return picked;
}

function modelAnswer(lead: Lead): { role?: string; pay?: number; period?: string } {
  const facts = (lead.metadata?.model as StoredModelFacts | undefined)?.facts;
  if (!facts || facts.confidence < MIN_CONFIDENCE) return {};
  const pay = facts.currency && facts.period
    ? normalizePay({ min: facts.payMin, max: facts.payMax, currency: facts.currency, period: facts.period, origin: 'model' }, lead.type ?? 'gig')
    : undefined;
  return { role: facts.role, pay: pay?.point, period: pay?.period };
}

export function goldCsv(leads: Lead[]): string {
  const rows = leads.map((lead) => {
    const rules = deriveRecord(lead, { useModel: false });
    const model = modelAnswer(lead);
    return [
      lead.id, rules.platform, rules.type, lead.title, lead.text.slice(0, 1500), rules.role, rules.pay, rules.payPeriod,
      model.role, model.pay, model.period, '', '', '', '',
    ].map(cell).join(',');
  });
  return `${GOLD_COLUMNS.join(',')}\n${rows.join('\n')}\n`;
}

export function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (c === '"') quoted = false;
      else value += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(value); value = ''; }
    else if (c === '\n') { row.push(value.replace(/\r$/, '')); rows.push(row); row = []; value = ''; }
    else value += c;
  }
  if (value || row.length) { row.push(value); rows.push(row); }
  const [head, ...body] = rows;
  if (!head) return [];
  return body.map((cells) => Object.fromEntries(head.map((name, i) => [name, cells[i] ?? ''])));
}

export interface GoldScore {
  n: number;
  /** Posts the person judged not to be vacancies or orders. */
  notPosts: number;
  rules: { role: Share; pay: Share };
  model: { role: Share; pay: Share };
  /** Accuracy by the human-labelled role slug; the number to publish next to role tables. */
  byRole: Record<string, { rules: Share; model: Share }>;
}

interface Share {
  n: number;
  right: number;
}

const closePay = (value: string, gold: string): boolean => Math.abs(Number(value) - Number(gold)) <= PAY_TOLERANCE * Number(gold);

/** How often each side matches the labels; a row counts once it has a label for that field. */
export function scoreGold(rows: Array<Record<string, string>>): GoldScore {
  const score: GoldScore = {
    n: 0, notPosts: 0,
    rules: { role: { n: 0, right: 0 }, pay: { n: 0, right: 0 } },
    model: { role: { n: 0, right: 0 }, pay: { n: 0, right: 0 } },
    byRole: {},
  };
  for (const row of rows) {
    if (!row.gold_is_post && !row.gold_role && !row.gold_pay) continue;
    score.n++;
    if (/^(0|no|нет)$/i.test(row.gold_is_post ?? '')) {
      score.notPosts++;
      continue;
    }
    if (row.gold_role) {
      const bucket = score.byRole[row.gold_role] ?? { rules: { n: 0, right: 0 }, model: { n: 0, right: 0 } };
      score.byRole[row.gold_role] = bucket;
      for (const target of [score.rules.role, bucket.rules]) {
        target.n++;
        if (row.rules_role === row.gold_role) target.right++;
      }
      // The model is judged on the posts it answered; the rules' «other» is a miss.
      if (row.model_role && row.model_role !== OTHER_ROLE.slug) {
        for (const target of [score.model.role, bucket.model]) {
          target.n++;
          if (row.model_role === row.gold_role) target.right++;
        }
      }
    }
    if (row.gold_pay) {
      score.rules.pay.n++;
      if (row.rules_pay && closePay(row.rules_pay, row.gold_pay)) score.rules.pay.right++;
      if (row.model_pay) {
        score.model.pay.n++;
        if (closePay(row.model_pay, row.gold_pay)) score.model.pay.right++;
      }
    }
  }
  return score;
}

/** Human-readable scorecard, including the per-role accuracy published next to role tables. */
export function goldScoreText(score: GoldScore, agreement: number): string {
  const pct = (s: Share): string => (s.n ? `${Math.round((s.right / s.n) * 100)}% (n = ${s.n})` : 'нет данных');
  const lines = [
    `Размечено: ${score.n}, не вакансии и не заказы: ${score.notPosts}`,
    `Правила: направление ${pct(score.rules.role)}, оплата ${pct(score.rules.pay)}`,
    `Модель: направление ${pct(score.model.role)}, оплата ${pct(score.model.pay)}`,
    '',
    'Точность по направлениям (только rules):',
  ];
  const roles = Object.entries(score.byRole)
    .filter(([, v]) => v.rules.n > 0)
    .sort((a, b) => b[1].rules.n - a[1].rules.n || a[0].localeCompare(b[0]));
  if (!roles.length) lines.push('  нет размеченных направлений');
  for (const [slug, v] of roles) {
    lines.push(`  ${slug}: ${pct(v.rules)}${v.model.n ? ` | модель ${pct(v.model)}` : ''}`);
  }
  const good = (s: Share): boolean => s.n >= 30 && s.right / s.n >= agreement;
  lines.push(good(score.model.role) && good(score.model.pay)
    ? `Модель прошла порог ${Math.round(agreement * 100)}%: можно включить RADAR_EXTRACT_APPLY=true.`
    : `Модель не прошла порог ${Math.round(agreement * 100)}% на 30+ постах: RADAR_EXTRACT_APPLY не включать.`);
  return lines.join('\n');
}
