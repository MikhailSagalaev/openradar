#!/usr/bin/env node
/**
 * Offline career-site & ATS board discovery powered by Keenable Search (plan 023).
 *
 * Searches Keenable's web index for public Ashby, Greenhouse, and Lever job boards,
 * subtracts companies already listed in src/sources/ats-companies.ts, and optionally
 * probes each board's public JSON API to verify live job counts before you add them.
 *
 * Usage:
 *   KEENABLE_API_KEY=... node scripts/discover-careers.mjs
 *   KEENABLE_API_KEY=... node scripts/discover-careers.mjs --provider ashby --query "remote engineering" --probe
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const ATS_COMPANIES_FILE = path.join(REPO_ROOT, 'src', 'sources', 'ats-companies.ts');

const PROVIDERS = {
  ashby: {
    site: 'jobs.ashbyhq.com',
    extractSlug: (url) => {
      const m = url.pathname.match(/^\/([a-z0-9][a-z0-9-]{1,60})(?:\/|$)/i);
      return m ? m[1].toLowerCase() : null;
    },
    probeUrl: (slug) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`,
    countJobs: (json) => (Array.isArray(json?.jobs) ? json.jobs.length : 0),
  },
  greenhouse: {
    site: 'boards.greenhouse.io',
    extractSlug: (url) => {
      const m = url.pathname.match(/^\/([a-z0-9][a-z0-9_-]{1,60})(?:\/|$)/i);
      return m ? m[1].toLowerCase() : null;
    },
    probeUrl: (slug) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`,
    countJobs: (json) => (Array.isArray(json?.jobs) ? json.jobs.length : 0),
  },
  lever: {
    site: 'jobs.lever.co',
    extractSlug: (url) => {
      const m = url.pathname.match(/^\/([a-z0-9][a-z0-9-]{1,60})(?:\/|$)/i);
      return m ? m[1].toLowerCase() : null;
    },
    probeUrl: (slug) => `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`,
    countJobs: (json) => (Array.isArray(json) ? json.length : 0),
  },
};

function parseArgs(argv) {
  const args = { provider: 'all', query: 'senior engineer remote', maxResults: 20, probe: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--provider' && argv[i + 1]) args.provider = argv[++i];
    else if (token === '--query' && argv[i + 1]) args.query = argv[++i];
    else if (token === '--max' && argv[i + 1]) args.maxResults = Math.min(20, Math.max(1, Number(argv[++i]) || 20));
    else if (token === '--probe') args.probe = true;
  }
  return args;
}

function loadExistingSlugs() {
  const src = fs.readFileSync(ATS_COMPANIES_FILE, 'utf8');
  const existing = { ashby: new Set(), greenhouse: new Set(), lever: new Set() };
  for (const key of Object.keys(existing)) {
    const blockMatch = src.match(new RegExp(`${key}:\\s*\\[([\\s\\S]*?)\\],`));
    if (!blockMatch) continue;
    for (const m of blockMatch[1].matchAll(/'([^'=]+)=/g)) {
      existing[key].add(m[1].toLowerCase());
    }
  }
  return existing;
}

function prettyNameFromSlug(slug, title) {
  const cleanedTitle = (title || '').split(/[-|@–—]/)[0]?.trim();
  if (cleanedTitle && cleanedTitle.length >= 2 && cleanedTitle.length <= 40 && !/jobs?|careers?/i.test(cleanedTitle)) {
    return cleanedTitle;
  }
  return slug
    .split(/[-_]+/)
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
    .join(' ');
}

async function keenableSearch(baseUrl, apiKey, query, maxResults) {
  const res = await fetch(`${baseUrl}/v1/search`, {
    method: 'POST',
    headers: {
      'X-API-Key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query, max_results: maxResults, snippet_max_length: 200 }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Keenable search failed (${res.status}): ${text.slice(0, 300)}`);
  }
  const data = await res.json();
  return Array.isArray(data.results) ? data.results : [];
}

async function probeBoard(providerDef, slug) {
  try {
    const res = await fetch(providerDef.probeUrl(slug), {
      headers: { Accept: 'application/json', 'User-Agent': 'OpenRadar-Discovery/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, status: res.status, jobs: 0 };
    const json = await res.json();
    const jobs = providerDef.countJobs(json);
    return { ok: jobs > 0, status: res.status, jobs };
  } catch (err) {
    return { ok: false, status: 0, jobs: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

async function main() {
  const apiKey = (process.env.KEENABLE_API_KEY || '').trim();
  if (!apiKey) {
    console.error('Set KEENABLE_API_KEY in the environment to run career-site discovery.');
    process.exit(1);
  }
  const baseUrl = (process.env.KEENABLE_BASE_URL || 'https://api.keenable.ai').replace(/\/+$/, '');
  const args = parseArgs(process.argv.slice(2));
  const existing = loadExistingSlugs();

  const targetProviders = args.provider === 'all' ? Object.keys(PROVIDERS) : [args.provider];
  for (const name of targetProviders) {
    const def = PROVIDERS[name];
    if (!def) {
      console.error(`Unknown provider "${name}". Use ashby, greenhouse, lever, or all.`);
      process.exit(1);
    }

    const q = `site:${def.site} ${args.query}`.trim();
    console.error(`\n[${name}] searching: ${q}`);
    const hits = await keenableSearch(baseUrl, apiKey, q, args.maxResults);
    const discovered = new Map();

    for (const hit of hits) {
      if (typeof hit.url !== 'string') continue;
      let parsed;
      try {
        parsed = new URL(hit.url);
      } catch {
        continue;
      }
      const slug = def.extractSlug(parsed);
      if (!slug || existing[name].has(slug) || discovered.has(slug)) continue;
      discovered.set(slug, { slug, name: prettyNameFromSlug(slug, hit.title), sampleUrl: hit.url });
    }

    console.log(`\n// ${name}: ${discovered.size} new candidate(s)`);
    for (const candidate of discovered.values()) {
      if (!args.probe) {
        console.log(`    '${candidate.slug}=${candidate.name}', // ${candidate.sampleUrl}`);
        continue;
      }
      const result = await probeBoard(def, candidate.slug);
      if (result.ok) {
        console.log(`    '${candidate.slug}=${candidate.name}', // verified: ${result.jobs} live jobs`);
      } else {
        console.error(`  skip ${candidate.slug} (status=${result.status}, jobs=${result.jobs})`);
      }
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
