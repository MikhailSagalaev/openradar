#!/usr/bin/env node
// Maintainer tool: capture one live day of the public feed as a test fixture (plan 022, wave 1.1).
// NOT part of the poll loop and never run in tests: it makes one real network call by design.
//
// Usage:
//   node scripts/capture-feed-fixture.mjs [--limit 300] [--text 1200]
//     [--url https://openradar.fun/v2/feed] [--out test/fixtures/feed-day.json]
//
// The fixture keeps only what the audit reads: a stable, small slice of the day, so the
// measurement in test/feed-audit.test.ts is reproducible offline. The capture is a snapshot
// of public data, not a claim about the whole base.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};

const limit = Number(arg('limit', '300'));
const textLimit = Number(arg('text', '1200'));
const base = arg('url', 'https://openradar.fun/v2/feed');
const out = resolve(arg('out', 'test/fixtures/feed-day.json'));

const url = new URL(base);
url.searchParams.set('limit', String(limit));

const res = await fetch(url, { headers: { accept: 'application/json' } });
if (!res.ok) {
  console.error(`capture failed: HTTP ${res.status}`);
  process.exit(1);
}
const body = await res.json();
const leads = Array.isArray(body.leads) ? body.leads : [];
if (leads.length === 0) {
  console.error('capture failed: the feed returned no leads');
  process.exit(1);
}

const str = (value, cap) => (typeof value === 'string' ? value.slice(0, cap) : undefined);

const trimmed = leads.map((lead) => ({
  id: lead.id,
  type: lead.type,
  title: str(lead.title, 200),
  text: str(lead.text, textLimit),
  url: lead.url,
  currency: lead.currency,
  paymentPeriod: lead.paymentPeriod,
  publishedAt: lead.publishedAt,
}));

const fixture = {
  capturedAt: new Date().toISOString(),
  source: url.toString(),
  tier: body.tier,
  count: trimmed.length,
  leads: trimmed,
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(fixture, null, 1)}\n`, 'utf8');
console.log(`wrote ${trimmed.length} leads to ${out}`);
