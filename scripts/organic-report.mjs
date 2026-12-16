#!/usr/bin/env node
const required = ['YANDEX_WEBMASTER_TOKEN', 'YANDEX_WEBMASTER_USER_ID', 'YANDEX_METRIKA_TOKEN'];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Missing env: ${missing.join(', ')}`);
  process.exit(1);
}
const wmToken = process.env.YANDEX_WEBMASTER_TOKEN;
const wmUser = process.env.YANDEX_WEBMASTER_USER_ID;
const metrikaToken = process.env.YANDEX_METRIKA_TOKEN;
const counterId = process.env.YANDEX_METRIKA_COUNTER_ID || '113821053';
const hostId = process.env.YANDEX_WEBMASTER_HOST_ID || 'https:openradar.fun:443';
const base = `https://api.webmaster.yandex.net/v4/user/${wmUser}/hosts/${encodeURIComponent(hostId)}`;
const wmHeaders = { Authorization: `OAuth ${wmToken}` };
const metrikaHeaders = { Authorization: `OAuth ${metrikaToken}` };
const iso = (date) => date.toISOString().slice(0, 10);
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000);

async function getJson(url, headers) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

const today = new Date();
const dateFrom = iso(daysAgo(14));
const dateTo = iso(today);

const [summary, sitemaps, events, indexing, searchVisits, searchEngines] = await Promise.all([
  getJson(`${base}/summary/`, wmHeaders),
  getJson(`${base}/sitemaps/`, wmHeaders).catch(() => ({ sitemaps: [] })),
  getJson(`${base}/search-urls/events/history/?date_from=${dateFrom}&date_to=${dateTo}`, wmHeaders).catch(() => ({ indicators: {} })),
  getJson(`${base}/indexing/history/?date_from=${iso(daysAgo(7))}&date_to=${dateTo}`, wmHeaders).catch(() => ({ indicators: {} })),
  getJson(
    `https://api-metrika.yandex.net/stat/v1/data?ids=${counterId}&metrics=ym:s:visits&dimensions=ym:s:date&date1=${iso(daysAgo(7))}&date2=${dateTo}&filters=${encodeURIComponent("ym:s:trafficSourceName=='Search engine traffic'")}`,
    metrikaHeaders,
  ),
  getJson(
    `https://api-metrika.yandex.net/stat/v1/data?ids=${counterId}&metrics=ym:s:visits&dimensions=ym:s:searchEngineRoot&date1=${iso(daysAgo(7))}&date2=${dateTo}&filters=${encodeURIComponent("ym:s:trafficSourceName=='Search engine traffic'")}`,
    metrikaHeaders,
  ),
]);

const lines = [];
lines.push(`openradar organic report — ${iso(today)}`);
lines.push('');
lines.push('Yandex Webmaster');
lines.push(`  in search: ${summary.searchable_pages_count ?? 'n/a'}, excluded: ${summary.excluded_pages_count ?? 'n/a'}, SQI/ИКС: ${summary.sqi ?? 'n/a'}`);
lines.push(`  sitemaps in Webmaster: ${(sitemaps.sitemaps ?? []).map((item) => item.url ?? item.sitemap_url ?? JSON.stringify(item)).join(', ') || 'none'}`);
for (const [name, points] of Object.entries(events.indicators ?? {})) {
  const last = points[points.length - 1];
  lines.push(`  ${name}: ${last ? `${last.value} (${last.date.slice(0, 10)})` : '0'}`);
}
const lastIndexDays = Object.entries(indexing.indicators ?? {}).slice(0, 1);
if (lastIndexDays.length) {
  lines.push('  YandexBot fetches (last 7 days):');
  for (const day of [...new Set(indexing.indicators.HTTP_2XX?.map((p) => p.date.slice(0, 10)) ?? [])].slice(-5)) {
    const values = Object.entries(indexing.indicators)
      .map(([code, points]) => {
        const point = points.find((item) => item.date.slice(0, 10) === day);
        return point ? `${code}=${point.value}` : null;
      })
      .filter(Boolean)
      .join(' ');
    lines.push(`    ${day}: ${values}`);
  }
}
lines.push('');
lines.push('Metrika search engine traffic (last 7 days)');
const byDate = new Map(searchVisits.data.map((row) => [row.dimensions[0].name, Math.round(row.metrics[0])]));
for (const [date, visits] of [...byDate.entries()].sort()) lines.push(`  ${date}: ${visits}`);
const byEngine = (searchEngines.data ?? []).map((row) => `${row.dimensions[0].name}=${Math.round(row.metrics[0])}`).join(', ');
lines.push(`  by engine: ${byEngine || 'none'}`);

console.log(lines.join('\n'));
