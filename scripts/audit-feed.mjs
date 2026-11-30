#!/usr/bin/env node
// Maintainer tool: measure the three defect classes of plan 022, wave 1.1 on a captured day.
// NOT part of the poll loop and never run in tests: it reads a fixture, no network.
//
// Usage:
//   node --experimental-transform-types scripts/audit-feed.mjs [--in test/fixtures/feed-day.json]
//                                                         [--json]
//
// Capture the day first, then read it:
//   node scripts/capture-feed-fixture.mjs --out test/fixtures/feed-day.json
//   node --experimental-transform-types scripts/audit-feed.mjs
//
// The figures are a snapshot: the fixture is one page of the public feed, the stored posts are
// what normalization wrote on ingest. Both are floor numbers, not the state of the whole base.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { auditFeed, gigBoardAsJob } from '../src/core/feed-audit.ts';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};

const input = resolve(arg('in', 'test/fixtures/feed-day.json'));
const asJson = args.includes('--json');

const fixture = JSON.parse(readFileSync(input, 'utf8'));
const audit = auditFeed(fixture.leads ?? []);
const mirror = gigBoardAsJob(fixture.leads ?? []);

if (asJson) {
  console.log(JSON.stringify({ fixture: fixture.capturedAt, ...audit, gigBoardAsJob: mirror }, null, 1));
} else {
  const pct = (value) => `${(value * 100).toFixed(1)}%`;
  const lines = [];
  lines.push(`captured ${fixture.capturedAt}  (${audit.total} posts)`);
  lines.push('');
  lines.push('stored types:   ' + Object.entries(audit.storedTypes).map(([k, n]) => `${k} ${n}`).join(', '));
  lines.push('stored periods: ' + Object.entries(audit.storedPeriods).map(([k, n]) => `${k} ${n}`).join(', '));
  lines.push('languages:      ' + Object.entries(audit.languages).map(([k, n]) => `${k} ${n}`).join(', '));
  lines.push('');
  lines.push(`A. pay period drifts from the rules: ${audit.payPeriodDrift.count} (${pct(audit.payPeriodDrift.share)})`);
  for (const item of audit.payPeriodDrift.examples) {
    lines.push(`   ${item.stored} -> ${item.recomputed}  ${item.title}`);
  }
  lines.push(`B. non-Cyrillic posts: ${audit.latinScript.count} (${pct(audit.latinScript.share)})`);
  for (const host of audit.latinScript.byHost) {
    lines.push(`   ${host.host}: ${host.other} of ${host.count} posts`);
  }
  lines.push(`C. a job board stored as a gig: ${audit.jobBoardAsGig.count} (${pct(audit.jobBoardAsGig.share)})`);
  for (const item of audit.jobBoardAsGig.examples) {
    lines.push(`   ${item.stored} -> ${item.recomputed}  ${item.title}`);
  }
  lines.push(`D. a gig board stored as a job: ${mirror.count} (${pct(mirror.share)})`);
  for (const item of mirror.examples) {
    lines.push(`   ${item.stored} -> ${item.recomputed}  ${item.title}`);
  }
  console.log(lines.join('\n'));
}
