/**
 * The research section in English: the live and monthly reports, the openradar index and
 * the methodology. The figures are the same as on the Russian pages; only the words differ.
 * Findings are written here from the report's numbers, so frozen monthly reports read in
 * English too.
 */
import { escapeHtml, jsonForScript } from '../core/text.ts';
import { layout, type AuthDisplay } from '../server/ui.ts';
import { RESEARCH_ENHANCE_HEAD, renderResearchEnhancements } from './enhance.ts';
import { translateSkill, translateSourceTitle } from '../server/i18n.ts';
import type { IndexSeries, OpenradarIndex } from './index.ts';
import { lineChart, renderIntlIndexSection, renderPlatformIndexTable, renderWeekdayProfileSection } from './index-page.ts';
import { renderEconometricsSection,
  renderScientificSection,
  renderCrossMarketSection,
  renderIntlResearchSection,
  renderFormulaGallerySection,
  renderAcademicCitations,
  renderJumpNav,
  scholarMetaTags, renderGigBracketsSection, renderGradeMatrixSection, renderLanguageMatrixSection, renderRegionalComparisonSection,
  renderEditorialInsight, renderCartaSection, renderTaskTransformationSection, renderBumpChartSection, renderEmbedDialog, researchLabel,
  rangeChart as rangeChartOf, countBars as countBarsOf, kpi, quoteButton as quoteButtonOf, formatNum, ORIGIN_LABELS, LICENSE, REPO_URL, QUOTE_SCRIPT,
} from './pages.ts';
import { MIN_MEDIAN, MIN_QUARTILES, RELIABLE, REPORT_VERSION, rubMonthToUsdYear, type Dist, type Report, type Slice } from './report.ts';

export const ROLE_EN: Record<string, string> = {
  ai: 'AI engineering and vibe coding',
  '1c': '1C developer',
  security: 'Information security',
  qa: 'QA engineer',
  devops: 'DevOps and SRE',
  architect: 'Software architect',
  sysadmin: 'System administrator',
  'data-engineer': 'Data engineer',
  'analyst-system': 'Systems analyst',
  'analyst-business': 'Business analyst',
  'analyst-data': 'Data and product analyst',
  ml: 'Data science and ML',
  product: 'Product manager',
  project: 'Project manager',
  design: 'Designer',
  gamedev: 'Game developer',
  mobile: 'Mobile developer',
  fullstack: 'Fullstack developer',
  frontend: 'Frontend developer',
  embedded: 'Embedded developer',
  backend: 'Backend developer',
  education: 'Teaching and mentoring',
  support: 'Tech support',
  marketing: 'Marketing and ads',
  content: 'Writing and content',
  sales: 'Sales',
  hr: 'HR and recruiting',
  finance: 'Accounting and finance',
  engineering: 'Engineering and manufacturing',
  logistics: 'Logistics, warehouse and procurement',
  legal: 'Law and legal services',
  admin: 'Administrative staff',
  web: 'Websites',
  bots: 'Bots',
  parsing: 'Scraping and automation',
  marketplaces: 'Marketplaces',
  video: 'Video and animation',
  translation: 'Translation',
  'dev-other': 'Other development',
  other: 'Other',
};
const GRADE_EN: Record<string, string> = { intern: 'Intern', junior: 'Junior', middle: 'Middle', senior: 'Senior', lead: 'Lead' };
const REGION_EN: Record<string, string> = {
  Москва: 'Moscow',
  'Санкт-Петербург': 'Saint Petersburg',
  'Другие города': 'Other cities',
  'Не указан': 'Not stated',
};

const num = (value: number): string => formatNum(value, 'en');
const rub = (value: number): string => `₽${num(value)}`;
const pct = (value: number): string => `${value}%`;
const dateEn = (iso: string): string => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** «October 2026», «22–31 October 2026», «30 Sep – 29 Oct 2026». */
export function periodEn(report: Report): { label: string; phrase: string } {
  const from = report.period.from.slice(0, 10);
  const last = new Date(Date.parse(report.period.to) - (report.kind === 'live' ? 0 : 86_400_000)).toISOString().slice(0, 10);
  if (report.kind === 'month' && report.period.slug) {
    const month = new Date(`${report.period.slug}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const full = from.endsWith('-01');
    return full
      ? { label: month, phrase: `in ${month}` }
      : { label: `${month} (from ${Number(from.slice(8))} ${month.split(' ')[0]})`, phrase: `from ${dateEn(from)} to ${dateEn(last)}` };
  }
  return { label: `${dateEn(from)} – ${dateEn(last)}`, phrase: 'over the last 30 days' };
}

function translate(slices: Slice[], names: Record<string, string>, hrefOf?: (key: string) => string): Array<Slice & { href?: string }> {
  return slices.map((s) => ({ ...s, label: names[s.key] ?? s.label, href: hrefOf ? hrefOf(s.key) : undefined }));
}

const rangeChart = (rows: Array<{ label: string; href?: string; pay: Dist }>): string => rangeChartOf(rows, { lang: 'en', unit: rub });
const countBars = (rows: Array<{ label: string; n: number }>): string => countBarsOf(rows, 'en');
const quoteButton = (quote: string): string => quoteButtonOf(quote, 'en');

/** The editorial takeaway of the order block, written in English from the same figures (see report.computeEditorialInsight). */
export function editorialInsightEn(report: Report): Report['editorialInsight'] {
  const carta = report.cartaCapital ?? [];
  if (!report.editorialInsight) return undefined;
  const named = carta.filter((row) => row.label !== 'Другое' && row.label !== 'Другие направления');
  const total = carta.reduce((sum, row) => sum + row.n, 0);
  if (named.length < 2) return undefined;
  const byCount = [...named].sort((a, b) => b.n - a.n)[0]!;
  const byMoney = [...named].sort((a, b) => b.capitalShare - a.capitalShare)[0]!;
  const name = (label: string): string => researchLabel(label, 'en');
  const { phrase } = periodEn(report);
  const fact = `Most orders with a budget are in “${name(byCount.label)}” (${pct(byCount.nShare)}).`;
  if (byCount.label === byMoney.label) {
    return {
      fact,
      contrast: `The same role also takes the largest sum of budgets (${pct(byMoney.capitalShare)}).`,
      conclusion: 'Here the number of orders and the money coincide.',
      quote: `According to openradar, “${name(byCount.label)}” accounts for ${pct(byCount.nShare)} of orders with a stated budget and ${pct(byCount.capitalShare)} of the sum of those budgets (${phrase}, sample: ${num(total)} orders).`,
    };
  }
  return {
    fact,
    contrast: `The largest sum of budgets goes to “${name(byMoney.label)}”: ${pct(byMoney.capitalShare)} with ${pct(byMoney.nShare)} of orders.`,
    conclusion: 'Frequent orders and large budgets are different parts of the market. The sum is sensitive to single large orders.',
    quote: `According to openradar, “${name(byMoney.label)}” accounts for ${pct(byMoney.nShare)} of orders with a stated budget and ${pct(byMoney.capitalShare)} of the sum of those budgets; most orders are in “${name(byCount.label)}” (${phrase}, sample: ${num(total)} orders).`,
  };
}

/** The findings of the Russian report, written in English from the same figures. */
export function findingsEn(report: Report): Array<{ text: string; quote: string }> {
  const out: Array<{ text: string; quote: string }> = [];
  const { phrase } = periodEn(report);
  const cite = (text: string, n: number): string => `According to openradar, ${text} ${phrase} (sample: ${num(n)} vacancies).`;
  // An adjusted gap is matched within role × grade cells. Its `n` is the sum of the
  // smaller side of each cell, not a count of distinct vacancies: say so in quotes.
  const citeMatched = (text: string, n: number): string =>
    `According to openradar, ${text} ${phrase} (effective matched observations: ${num(n)}, the sum of the smaller side in each role-and-grade cell).`;
  const { jobs, gigs } = report;
  if (jobs.pay.median !== undefined) {
    out.push({
      text: `The median monthly pay in Russian-language vacancies that state it is ${rub(jobs.pay.median)}.`,
      quote: cite(`the median monthly pay offered in Russian-language vacancies was ${rub(jobs.pay.median)}`, jobs.pay.n),
    });
  }
  if (report.totals.jobs >= RELIABLE) {
    out.push({
      text: `${pct(jobs.payShare)} of vacancies state the pay.`,
      quote: `According to openradar, ${pct(jobs.payShare)} of Russian-language vacancies stated the pay ${phrase} (sample: ${num(report.totals.jobs)} vacancies).`,
    });
  }
  if (jobs.it?.median !== undefined) {
    out.push({ text: `In IT vacancies the median is ${rub(jobs.it.median)} a month.`, quote: cite(`the median monthly pay offered in Russian-language IT vacancies was ${rub(jobs.it.median)}`, jobs.it.n) });
  }
  const ranked = jobs.roles.filter((r) => r.pay.n >= RELIABLE).sort((a, b) => b.pay.median! - a.pay.median!);
  const top = ranked[0];
  if (top && ranked.length >= 3) {
    const name = ROLE_EN[top.slug] ?? top.label;
    const clear = (ranked[1]!.pay.ciHigh ?? Infinity) < (top.pay.ciLow ?? 0);
    out.push({
      text: `${name} vacancies offer ${clear ? 'the most' : 'among the most'}: a median of ${rub(top.pay.median!)}.`,
      quote: cite(`${name} vacancies offered ${clear ? 'the highest' : 'one of the highest'} median pay, ${rub(top.pay.median!)} a month`, top.pay.n),
    });
  }
  // The seniority table on the same page is IT-only. Use the same slice as the Russian
  // report so the quote never contradicts the table or the other language.
  const gradeSource =
    jobs.itByGrade?.some((s) => s.key === 'junior' && s.pay.median) &&
    jobs.itByGrade?.some((s) => s.key === 'senior' && s.pay.median)
      ? jobs.itByGrade
      : jobs.byGrade;
  const juniorSlice = gradeSource.find((s) => s.key === 'junior');
  const senior = gradeSource.find((s) => s.key === 'senior');
  const junior = juniorSlice?.pay;
  if (junior?.median && senior?.pay.median) {
    const ratio = Math.round((senior.pay.median / junior.median) * 10) / 10;
    out.push({
      text: `Senior roles are offered ${ratio} times as much as Junior ones: ${rub(senior.pay.median)} against ${rub(junior.median)}.`,
      quote: cite(`the median pay offered to Senior specialists (${rub(senior.pay.median)}) was ${ratio} times that of Juniors (${rub(junior.median)})`, senior.pay.n + (juniorSlice?.pay.n ?? 0)),
    });
  }
  const gap = (value: number): string => (value === 0 ? 'there is no difference' : `the difference is ${value > 0 ? '+' : '−'}${Math.abs(value)}%`);
  if (jobs.remote.remote.median && jobs.remote.office.median) {
    const adjusted = jobs.remote.adjusted;
    out.push({
      text: `${pct(jobs.remote.share)} of vacancies allow remote work. The median is ${rub(jobs.remote.remote.median)} against ${rub(jobs.remote.office.median)} on site${adjusted ? `, but at the same role and seniority ${gap(adjusted.pct)}` : ', which compares different vacancies'}.`,
      quote: adjusted
        ? citeMatched(`${pct(jobs.remote.share)} of vacancies allowed remote work; at the same role and seniority ${gap(adjusted.pct)} against on-site ones`, adjusted.n)
        : `According to openradar, ${pct(jobs.remote.share)} of vacancies allowed remote work ${phrase} (sample: ${num(report.totals.jobs)} vacancies).`,
    });
  }
  if (jobs.ai.with.median && jobs.ai.without.median) {
    const adjusted = jobs.ai.adjusted;
    out.push({
      text: `${pct(jobs.ai.share)} of vacancies mention AI${adjusted ? `; at the same role and seniority ${gap(adjusted.pct)} against the rest` : ''}.`,
      quote: adjusted
        ? citeMatched(`AI was mentioned in ${pct(jobs.ai.share)} of vacancies; at the same role and seniority ${gap(adjusted.pct)} against the rest`, adjusted.n)
        : `According to openradar, AI was mentioned in ${pct(jobs.ai.share)} of vacancies ${phrase} (sample: ${num(report.totals.jobs)} vacancies).`,
    });
  }
  const moscow = jobs.byRegion.find((s) => s.key === 'Москва')?.pay;
  const regions = jobs.byRegion.find((s) => s.key === 'Другие города')?.pay;
  if (moscow?.median && regions?.median) {
    const adjusted = jobs.moscowAdjusted;
    const text = `The median is ${rub(moscow.median)} in Moscow and ${rub(regions.median)} in other cities outside Saint Petersburg${adjusted ? `; at the same role and seniority the difference is ${gap(adjusted.pct)}` : ''}.`;
    out.push({
      text,
      quote: adjusted
        ? citeMatched(`the median pay offered in Moscow was ${rub(moscow.median)} against ${rub(regions.median)} in other cities outside Saint Petersburg; at the same role and seniority the difference was ${gap(adjusted.pct)}`, adjusted.n)
        : cite(`the median pay offered in Moscow was ${rub(moscow.median)} against ${rub(regions.median)} in other cities outside Saint Petersburg`, moscow.n + regions.n),
    });
  }
  if (jobs.bounds && jobs.bounds.range >= RELIABLE && jobs.bounds.medianSpreadPct) {
    out.push({
      text: `A full pay range (from and to) is stated in ${num(jobs.bounds.range)} vacancies; the typical spread inside a range is ±${jobs.bounds.medianSpreadPct}% of its midpoint.`,
      quote: cite(`a full pay range was stated in ${num(jobs.bounds.range)} vacancies and the median spread inside a range was ±${jobs.bounds.medianSpreadPct}% of its midpoint`, jobs.bounds.range),
    });
  }
  const topSkill = (jobs.skills ?? []).find((s) => s.n >= RELIABLE && (s.premiumPct ?? 0) >= 10 && s.pay.median !== undefined);
  if (topSkill) {
    const skill = translateSkill(topSkill.skill, 'en');
    out.push({
      text: `Among in-demand skills, ${skill} carries a substantial pay premium: median ${rub(topSkill.pay.median!)} (+${topSkill.premiumPct}%).`,
      quote: cite(`vacancies requiring ${skill} offered a median of ${rub(topSkill.pay.median!)} a month (+${topSkill.premiumPct}%)`, topSkill.n),
    });
  }
  if (gigs.budget.median !== undefined) {
    out.push({
      text: `The median freelance order budget is ${rub(gigs.budget.median)}; ${pct(gigs.budgetShare)} of orders state one.`,
      quote: `According to openradar, the median budget of freelance orders on Russian-language boards and Telegram channels ${phrase} was ${rub(gigs.budget.median)} (sample: ${num(gigs.budget.n)} orders).`,
    });
  }
  return out;
}

function enHead(description: string, canonical: string, ruPath: string, baseUrl: string): string {
  return `<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${escapeHtml(canonical)}">
<link rel="alternate" hreflang="ru" href="${escapeHtml(`${baseUrl}${ruPath}`)}">
<link rel="alternate" hreflang="en" href="${escapeHtml(canonical)}">
<link rel="alternate" hreflang="x-default" href="${escapeHtml(`${baseUrl}${ruPath}`)}">`;
}

export function renderReportPageEn(options: { report: Report; baseUrl: string; version: string; auth?: AuthDisplay; snapshots: Array<{ period: string }> }): string {
  const { report, baseUrl, version, snapshots } = options;
  const { jobs, gigs, totals } = report;
  const isLive = report.kind === 'live';
  const { label } = periodEn(report);
  const path = isLive ? '/en/research' : `/en/research/${report.period.slug}`;
  const ruPath = isLive ? '/research' : `/research/${report.period.slug}`;
  const title = isLive ? 'IT and freelance labour market in Russia' : `IT and freelance labour market in Russia: ${label}`;
  const findings = findingsEn(report);
  const intlMedian = jobs.intl.median;
  const ruPosts = totals.jobs + totals.gigs;
  const intlPosts = (totals.intlJobs ?? 0) + (totals.intlGigs ?? 0);
  const roleCovered = jobs.roles.reduce((sum, r) => sum + r.pay.n, 0);
  const boundFormEn: Record<string, string> = { range: 'full range', from: '“from” only', to: '“to” only', single: 'single amount' };
  const cite = `openradar, “IT and freelance labour market in Russia”, ${label}. ${baseUrl}${path}`;
  const body = `<nav class="crumbs" aria-label="Breadcrumbs"><a href="/">openradar</a> / ${isLive ? 'Research' : `<a href="/en/research">Research</a> / ${escapeHtml(label)}`}</nav>
<div class="page-head"><div>
  <h1>${escapeHtml(title)}</h1>
  <p class="muted small">${isLive ? `A live report on ${num(totals.posts)} posts, ${escapeHtml(label)}, recalculated every 15 minutes.` : `The report for ${escapeHtml(label)}: ${num(totals.posts)} posts. The figures are frozen.`}
  Pay offered in published Russian-language vacancies and freelance orders: hh.ru, Habr Career, the state portal Rabota Rossii, freelance boards and Telegram channels.</p>
  <p class="small muted">The headline figures use ${num(ruPosts)} Russian-language posts (${num(totals.jobs)} vacancies and ${num(totals.gigs)} orders). Another ${num(intlPosts)} English-language posts are reported separately: they do not enter the rouble medians, the remote-work share or the domestic employer ranking. <a href="/en/research/methodology">Methodology</a>.</p>
</div><div class="actions"><a class="btn ghost" href="/en/research/index">Index</a><a class="btn ghost" href="/en/research/methodology">Methodology</a><a class="btn ghost" href="/research/dataset.csv">CSV data</a></div></div>

<div class="rs-kpis">
  ${kpi(num(totals.jobs), 'vacancies')}
  ${kpi(pct(jobs.payShare), 'state the pay')}
  ${kpi(jobs.pay.median ? rub(jobs.pay.median) : '—', 'median monthly pay')}
  ${jobs.it?.median ? kpi(rub(jobs.it.median), 'median in IT vacancies') : ''}
  ${kpi(num(totals.gigs), 'freelance orders')}
  ${kpi(gigs.budget.median ? rub(gigs.budget.median) : '—', 'median order budget')}
  ${kpi(num(totals.companies), 'employers')}
</div>
<p class="small muted">Pay is in Russian roubles a month${report.fx?.USD ? ` (₽${num(Math.round(report.fx.USD))} ≈ $1, the Bank of Russia rate)` : ''}.</p>
${report.version === 2 && REPORT_VERSION > 2 ? `<p class="notice">This report is frozen under methodology version 2: p-values in the hypothesis-testing block are approximate, with no multiple-comparison adjustment and no effect-size threshold. All other figures are computed the same way. See the <a href="/en/research/methodology#versions">changes</a>.</p>` : report.version < REPORT_VERSION ? `<p class="notice">This report is frozen under an earlier version of the methodology (${report.version}): its order figures include English-language orders. The figures are kept so that links to them stay true. See the <a href="/en/research/methodology#versions">changes</a>.</p>` : ''}

${renderJumpNav('en')}

${findings.length ? `<section class="rs-section" id="findings">
  <h2>Key findings</h2>
  <ul class="rs-findings">${findings.map((f) => `<li><span>${escapeHtml(f.text)}</span>${quoteButton(f.quote)}</li>`).join('')}</ul>
  <p class="muted small">Each quote names the source, the period and the sample. Please link to ${escapeHtml(`${baseUrl}${path}`)}.</p>
</section>` : ''}

<section class="rs-section" id="roles-grades"><h2>Pay by role</h2>
  <p class="muted small">Vacancies in roubles that state the pay, a month. The role comes from the vacancy title. The table covers ${num(roleCovered)} of ${num(jobs.pay.n)} paid vacancies; the rest are classified as “Other” and are not shown.</p>
  ${rangeChart(translate(jobs.byRole.filter((s) => s.key !== 'other'), ROLE_EN, (key) => `/en/research/roles/${key}`))}</section>
<section class="rs-section"><h2>By seniority</h2><p class="muted small">Median and interquartile range (25th to 75th percentile) across IT seniority levels.</p>${rangeChart(translate(jobs.itByGrade?.some((s) => s.pay.median !== undefined) ? jobs.itByGrade : jobs.byGrade, GRADE_EN))}</section>
${renderGradeMatrixSection(jobs.gradeMatrix, (slug) => (jobs.roles.some((r) => r.slug === slug) ? `/en/research/roles/${slug}` : undefined), 'en')}
<section class="rs-section"><h2>By programming language</h2>${rangeChart(jobs.byLanguage)}${renderLanguageMatrixSection(jobs.languageMatrix, 'en')}</section>
<section class="rs-section"><h2>Location and remote work</h2>${rangeChart(translate(jobs.byRegion, REGION_EN))}
  <p class="small"><b>${pct(jobs.remote.share)}</b> of vacancies allow remote work.${jobs.remote.remote.median && jobs.remote.office.median ? ` Median: ${rub(jobs.remote.remote.median)} remote, ${rub(jobs.remote.office.median)} on site.` : ''}${jobs.remote.adjusted ? ` At the same role and seniority the difference is ${jobs.remote.adjusted.pct > 0 ? '+' : ''}${jobs.remote.adjusted.pct}% (effective matched observations: ${num(jobs.remote.adjusted.n)}, the sum of the smaller side in each role-and-grade cell).` : ''}</p></section>
${renderRegionalComparisonSection(jobs.regionalComparison, jobs.regionalMatrix, jobs.byCity, (slug) => (jobs.roles.some((r) => r.slug === slug) ? `/en/research/roles/${slug}` : undefined), 'en')}
<section class="rs-section" id="skills-ai"><h2>Skills and pay premium</h2><p class="muted small">Concrete technologies and tools in vacancies with stated pay (excluding umbrella categories), with stratified pay premiums at equal role and seniority.</p>${rangeChart(jobs.skills.map((s) => ({ label: s.premiumPct !== undefined && s.premiumPct !== 0 ? `${translateSkill(s.skill, 'en')} (${s.premiumPct > 0 ? '+' : ''}${s.premiumPct}%)` : translateSkill(s.skill, 'en'), pay: s.pay })))}</section>
<section class="rs-section"><h2>AI in vacancies</h2>
  <p class="small">Neural networks, LLMs, GPT, Cursor, Copilot or machine learning appear in <b>${pct(jobs.ai.share)}</b> of vacancies.</p>
  ${rangeChart([{ label: 'Mention AI', pay: jobs.ai.with }, { label: 'Do not', pay: jobs.ai.without }])}</section>
${renderBumpChartSection(report.bumpChart, baseUrl, 'en')}
${(jobs.itCompanies?.length || jobs.companies.length) ? `<section class="rs-section"><h2>Who hires most in IT</h2><p class="muted small">Employers with the highest number of open IT vacancies over the period.</p>${countBars((jobs.itCompanies?.length ? jobs.itCompanies : jobs.companies).slice(0, 12).map((c) => ({ label: translateSourceTitle(c.name, 'en'), n: c.n })))}</section>` : ''}
<section class="rs-section" id="freelance"><h2>Freelance order budgets</h2>
  <p class="small">Russian-language orders. <b>${pct(gigs.budgetShare)}</b> of them state a budget, for the whole project.${totals.intlGigs ? ` English-language orders (${num(totals.intlGigs)}) stay out.` : ''}</p>
  ${rangeChart(translate(gigs.byCategory.filter((s) => s.key !== 'other'), ROLE_EN))}
  ${renderGigBracketsSection(gigs.brackets, 'en')}</section>
${renderEditorialInsight(editorialInsightEn(report), 'en')}
${renderCartaSection(report.cartaCapital, baseUrl, 'en')}
${renderTaskTransformationSection(report.taskTransformation, baseUrl, 'en')}
${renderCrossMarketSection(jobs.crossMarket, (slug) => (jobs.roles.some((r) => r.slug === slug) ? `/en/research/roles/${slug}` : undefined), 'en')}
${renderIntlResearchSection(report, (slug) => (jobs.roles.some((r) => r.slug === slug) ? `/en/research/roles/${slug}` : undefined), 'en')}
${renderEconometricsSection(jobs.econometrics, 'en')}
${renderScientificSection(jobs.scientific, 'en')}
<section class="rs-section"><h2>Where the data comes from</h2>
  ${countBars(totals.platforms.slice(0, 12).map((p) => ({ label: p.key, n: p.n })))}
  ${totals.payOrigins && Object.keys(totals.payOrigins).length ? `<p class="small">Where the pay was read: ${Object.entries(totals.payOrigins).map(([o, n]) => `${escapeHtml(ORIGIN_LABELS.en[o] ?? o)} — ${num(n)}`).join(', ')}. This counter covers both the Russian-language and international markets, so it exceeds the number of paid vacancies in the rouble figures (${num(totals.jobsWithPay)}).${totals.excluded ? ` The model filtered out ${num(totals.excluded)} ads and irrelevant posts.` : ''}</p>` : ''}
  ${jobs.bounds ? `<p class="small">How the amount was stated: full range ${num(jobs.bounds.range)}, “from” only ${num(jobs.bounds.from)}, “to” only ${num(jobs.bounds.to)}, single amount ${num(jobs.bounds.single)}.${jobs.bounds.rangeMedian ? ` Median of full ranges alone: ${rub(jobs.bounds.rangeMedian)}.` : ''}${totals.foreignPayJobs ? ` Another ${num(totals.foreignPayJobs)} Russian-language vacancies pay in dollars or euros and stay out of the rouble median.` : ''}</p>` : ''}
  ${jobs.payBoundSensitivity ? `<p class="small"><b>Sensitivity to pay bounds:</b> current median ${rub(jobs.payBoundSensitivity.stated)}; reading every full range at its lower bound gives ${rub(jobs.payBoundSensitivity.lower)}, at its upper bound ${rub(jobs.payBoundSensitivity.upper)} (spread ${jobs.payBoundSensitivity.spreadPct}%). By form: ${jobs.payBoundSensitivity.byForm.map((f) => `${boundFormEn[f.form]} — ${f.median !== undefined ? rub(f.median) : '—'} (n = ${num(f.n)})`).join('; ')}. A one-sided figure cannot be interpreted beyond the published number, so it stays the same in both scenarios.</p>` : ''}
  ${report.validation ? `<p class="small"><b>Independent holdout:</b> ${num(report.validation.n)} labelled posts; role accuracy ${report.validation.accuracy.rulesRole.pct}%, pay accuracy ${report.validation.accuracy.rulesPay.pct}% (source: ${escapeHtml(report.validation.source)}; threshold ${Math.round(report.validation.threshold * 100)}% — ${report.validation.passed ? 'passed' : 'not passed'}). Per-role accuracy and the confusion matrix are in <code>report.json</code>.</p>` : ''}
  ${jobs.classificationSensitivity ? `<p class="small"><b>Sensitivity to classification errors:</b> at the observed role error rate of ${Math.round(jobs.classificationSensitivity.errorRate * 100)}%, the median across ${jobs.classificationSensitivity.draws} seeded draws spans ${rub(jobs.classificationSensitivity.median.low)} – ${rub(jobs.classificationSensitivity.median.high)} against ${rub(jobs.classificationSensitivity.median.stated)} published.</p>` : ''}
  ${jobs.coverage?.length ? `<p class="small"><b>Role coverage:</b> ${jobs.coverage.filter((r) => r.status === 'reliable').length} roles have at least ${RELIABLE} paid vacancies; ${jobs.coverage.filter((r) => r.status === 'low').length} are marked low-sample. The full table is in <code>report.json</code>.</p>` : ''}
</section>

<section class="rs-section prose"><h2>How to cite</h2>
  <p>openradar data is open under ${LICENSE}: use it in articles and research with a link to the source.</p>
  <p class="rs-cite"><code>${escapeHtml(cite)}</code> ${quoteButton(cite)}</p>
  ${renderAcademicCitations(report, baseUrl, 'en')}
  <ul>
    <li><a href="/en/research/methodology">Methodology</a>: sources, how pay is read, what is left out.</li>
    <li><a href="/research/dataset.csv">Vacancies and orders (CSV)</a>, without texts or contacts.</li>
    <li><a href="${isLive ? '/research/report.json' : `/research/${escapeHtml(report.period.slug ?? '')}.json`}">This report as JSON</a>.</li>
    <li>Need a cut for your topic? <a href="${REPO_URL}/issues" target="_blank" rel="noopener">Ask on GitHub</a>.</li>
  </ul>
  ${snapshots.length ? `<h2>Monthly reports</h2><div class="chip-links">${snapshots.map((s) => `<a href="/en/research/${escapeHtml(s.period)}">${escapeHtml(new Date(`${s.period}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }))}</a>`).join('')}</div>` : ''}
</section>

${renderEmbedDialog('en')}`;
  const dataset = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: title,
    description: `Pay and budgets in Russian-language IT vacancies and freelance orders: ${label}. Medians and quartiles by role, seniority, language, city and skill.`,
    url: `${baseUrl}${path}`,
    inLanguage: 'en',
    license: 'https://creativecommons.org/licenses/by/4.0/',
    creator: { '@type': 'Organization', name: 'openradar', url: `${baseUrl}/` },
    temporalCoverage: `${report.period.from.slice(0, 10)}/${report.period.to.slice(0, 10)}`,
    distribution: [{ '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: `${baseUrl}/research/dataset.csv` }],
  };
  const description = jobs.pay.median
    ? `Median pay in Russian-language IT vacancies: ${rub(jobs.pay.median)} a month; ${pct(jobs.payShare)} state the pay. By role, seniority, language and city; freelance budgets. ${label}.`
    : `Pay in Russian-language IT vacancies and freelance orders, by openradar: ${label}.`;
  return layout({
    title,
    version,
    active: 'research',
    body: body + renderResearchEnhancements('en'),
    lang: 'en',
    auth: options.auth,
    script: QUOTE_SCRIPT,
    head: `${RESEARCH_ENHANCE_HEAD}${scholarMetaTags({ title, baseUrl, path, dateIso: report.generatedAt, lang: 'en' })}
${enHead(description, `${baseUrl}${path}`, ruPath, baseUrl)}
<script type="application/ld+json">${jsonForScript(dataset)}</script>`,
  });
}

function headlineEn(s: IndexSeries, what: string): string {
  const latest = s.latest;
  const dm = (d: string): string => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  if (latest?.index !== undefined) {
    return kpi(num(latest.index), `${what}: index on ${dm(latest.date)}${s.weekChange !== undefined ? `, ${s.weekChange > 0 ? '+' : ''}${s.weekChange}% a week` : ''}`);
  }
  return kpi(num(latest?.count ?? 0), `${what} on ${latest ? dm(latest.date) : '—'}; the index needs 7 days of data`);
}

export function renderIndexPageEn(options: { index: OpenradarIndex; baseUrl: string; version: string; auth?: AuthDisplay }): string {
  const { index, baseUrl, version } = options;
  const roles = index.roles.filter((r) => r.latest?.index !== undefined);
  const baseNote = index.base.provisional
    ? `The base is provisional for now: the mean of every day since 30 October (${index.base.days} days). The final base is 9 November to 6 December 2026; it is fixed on 7 December and the values are recalculated.`
    : `The base is the mean number of posts a day from 9 November to 6 December 2026 (${index.base.days} days) = 100.`;
  const body = `<nav class="crumbs" aria-label="Breadcrumbs"><a href="/">openradar</a> / <a href="/en/research">Research</a> / Index</nav>
<div class="page-head"><div><h1>The openradar index</h1><p class="muted small">How many new vacancies and freelance orders appear each day against a base of 100 — tracked across both the Russian-language panel and the International (Global &amp; Remote) panel.</p></div>
<div class="actions"><a class="btn ghost" href="/en/research">Salary report</a><a class="btn ghost" href="/en/research/methodology#index">Methodology</a><a class="btn ghost" href="/research/index.csv">CSV</a><a class="btn ghost" href="/research/index.json">JSON</a></div></div>
<div class="rs-kpis">${headlineEn(index.jobs, 'Vacancies (RU)')}${index.itJobs?.latest?.index !== undefined ? headlineEn(index.itJobs, 'IT vacancies (RU)') : ''}${headlineEn(index.gigs, 'Orders (RU)')}${index.intl?.jobs.latest?.index !== undefined ? headlineEn(index.intl.jobs, 'Vacancies (Global)') : ''}${index.intl?.gigs.latest?.index !== undefined ? headlineEn(index.intl.gigs, 'Orders (Global)') : ''}</div>
<p class="small muted">${escapeHtml(baseNote)}</p>
<p class="small muted">${index.meta ? `Panel v${index.meta.panelVersion}, base v${index.meta.baseVersion}; gap days: ${index.meta.gapDays.length}. ` : ''}Bands around the rolling mean are approximate 95% intervals from a seeded resampling of daily counts; calendar effects are flagged, not removed.</p>
${index.meta?.calendarDays.length ? `<p class="small muted">Calendar periods flagged in the series: ${escapeHtml(index.meta.calendarDays.map((d) => `${d.day} — ${d.label}`).slice(-6).join('; '))}.</p>` : ''}
<section class="rs-section"><h2>Vacancies</h2><p class="small">Panel boards: ${escapeHtml(index.panel.job.join(', '))}.${index.jobs.latest?.avg7 !== undefined && index.jobs.base !== undefined ? ` Current 7-day flow: <b>${num(index.jobs.latest.avg7)}</b> vacancies/day vs <b>${num(index.jobs.base)}</b> in the base.` : ''}</p>${lineChart(index.jobs.points, 'openradar vacancy index', 'en')}</section>
<section class="rs-section"><h2>Freelance orders</h2><p class="small">Panel boards: ${escapeHtml(index.panel.gig.join(', '))}.${index.gigs.latest?.avg7 !== undefined && index.gigs.base !== undefined ? ` Current 7-day flow: <b>${num(index.gigs.latest.avg7)}</b> orders/day vs <b>${num(index.gigs.base)}</b> in the base.` : ''}</p>${lineChart(index.gigs.points, 'openradar order index', 'en')}</section>
${renderPlatformIndexTable(index.byPlatform, 'en')}
${roles.length ? `<section class="rs-section"><h2>By role</h2><p class="small">Roles with at least three vacancies per day in the base. Click any role for detailed salary analytics.</p><table class="table"><thead><tr><th>Role</th><th>Index</th><th>Week</th><th>Daily (7d avg)</th><th>A day in the base</th><th>Panel share</th></tr></thead><tbody>
${roles.map((r) => `<tr><td><a href="/en/research/roles/${escapeHtml(r.slug)}">${escapeHtml(ROLE_EN[r.slug] ?? r.label)}</a></td><td><b>${num(r.latest!.index!)}</b></td><td>${r.weekChange !== undefined ? `${r.weekChange > 0 ? '+' : ''}${r.weekChange}%` : '—'}</td><td>${r.latest?.avg7 !== undefined ? num(r.latest.avg7) : '—'}</td><td>${num(r.base)}</td><td>${r.sharePct !== undefined ? `${r.sharePct}%` : '—'}</td></tr>`).join('')}
</tbody></table></section>` : ''}
${renderWeekdayProfileSection(index.weekdayProfile, 'en')}
${renderIntlIndexSection(index.intl, 'en', (slug, fallback) => ROLE_EN[slug] ?? fallback)}
<section class="rs-section prose"><h2>How the index works</h2><ul>
  <li><b>Two independent fixed panels (Russian-language &amp; Global):</b> the Russian-language index tracks 8 constant reference feeds (<code>hh-it</code>, <code>hh-remote-project</code>, <code>habr-career</code>, <code>getmatch</code>, <code>trudvsem-remote</code>, <code>kwork-all</code>, <code>fl-all</code>, <code>freelancehunt</code>), while the International index tracks 10 global job boards and ATS feeds (<code>himalayas</code>, <code>arbeitnow</code>, <code>justjoin.it</code>, <code>jobicy</code>, <code>weworkremotely</code>, <code>remoteworker-uk</code>, <code>cryptojobslist</code>, <code>ats-ashby</code>, <code>ats-greenhouse</code>, <code>ats-lever</code>) plus <code>freelancer.com</code>. Feeds added later never enter either panel.</li>
  <li><b>Freshness Gate (no bumped vacancies):</b> an old vacancy raised in search is not counted as new. On hh.ru and Habr Career this is verified by the sequential vacancy ID (<code>Δid ≤ 230,000</code> on hh.ru and <code>≤ 100</code> on Habr Career — roughly 7 days of numbering).</li>
  <li><b>7-day rolling mean & onboarding spike Winsorization:</b> a day's value is the 7-day moving average (<code>MA_7</code>). Pre-base single-day feed onboarding bursts (<code>&gt; 2.5 × median</code>) are Winsorized in the rolling mean so initial feed backfills do not cause artificial drops 7 days later.</li>
  <li><b>Unadjusted seasonality:</b> holidays and year-end troughs appear as they are; the affected days are now flagged in JSON and CSV. The last two days are recalculated as late posts arrive.</li>
  <li><b>Uncertainty and versions:</b> MA<sub>7</sub> bands come from seeded resampling of daily counts. Panel/base versions, gap days and calendar flags are published in <code>index.json</code> and the extended CSV.</li>
</ul><p>Details are in the <a href="/en/research/methodology#index">methodology</a>. Open data under ${LICENSE}. Cite as: openradar, “The openradar index”. ${escapeHtml(baseUrl)}/en/research/index</p></section>`;
  return layout({
    title: 'The openradar index: vacancies and freelance orders in Russia',
    version,
    active: 'research',
    body: body + renderResearchEnhancements('en'),
    lang: 'en',
    auth: options.auth,
    head: RESEARCH_ENHANCE_HEAD + enHead('The daily openradar index: new vacancies and freelance orders in Russian-language IT against a base of 100. Open data, CC BY 4.0.', `${baseUrl}/en/research/index`, '/research/index', baseUrl),
  });
}

export function renderMethodologyPageEn(options: { baseUrl: string; version: string; auth?: AuthDisplay }): string {
  const { baseUrl, version } = options;
  const body = `<nav class="crumbs" aria-label="Breadcrumbs"><a href="/">openradar</a> / <a href="/en/research">Research</a> / Methodology</nav>
<div class="page-head"><div><h1>Methodology of Research & Index</h1><p class="muted small">Complete specification of data collection, pay range normalization, stratified statistics, and the openradar index.</p></div>
<div class="actions"><a class="btn ghost" href="/en/research">Report</a><a class="btn ghost" href="/en/research/index">Index</a><a class="btn ghost" href="/research/dataset.csv">CSV</a></div></div>
<section class="prose" style="margin-top:0">
  <h2>1. What is measured</h2>
  <p>openradar research measures the <b>demand side (employer and client offers)</b>: the compensation stated in published vacancies and project orders. It is neither a take-home pay survey nor tax registry data. Its strength is zero reporting lag: shifts in offered pay ranges, seniority demand, and freelance project pricing are captured in real time.</p>

  <h2>2. Summary of thresholds and parameters (Version 3)</h2>
  <div style="overflow-x:auto">
    <table class="table">
      <thead>
        <tr>
          <th>Parameter</th>
          <th>Value</th>
          <th>Role in calculations</th>
        </tr>
      </thead>
      <tbody>
        <tr><td><code>MIN_MEDIAN</code></td><td><b>${MIN_MEDIAN}</b> posts</td><td>Minimum paid posts required to publish a median and its 95% confidence interval</td></tr>
        <tr><td><code>MIN_QUARTILES</code></td><td><b>${MIN_QUARTILES}</b> posts</td><td>Minimum paid posts required to publish the 25th and 75th percentiles (IQR)</td></tr>
        <tr><td><code>RELIABLE</code></td><td><b>${RELIABLE}</b> posts</td><td>High-reliability threshold; slices with <code>n &lt; ${RELIABLE}</code> are marked “few” and excluded from key findings</td></tr>
        <tr><td><code>MIN_ADJUSTED</code></td><td><b>30</b> (min <b>3</b>/cell)</td><td>Minimum matched weight across <code>role × seniority</code> cells for Cochran–Mantel–Haenszel adjusted gaps</td></tr>
        <tr><td><code>BASKET_MIN / WEEK_CELL_MIN</code></td><td><b>30 / 10</b> posts</td><td>Thresholds for the fixed-basket Laspeyres weekly salary index (<code>weeklyIndexed</code>)</td></tr>
        <tr><td>Monthly pay bounds</td><td><b>₽12,000 – ₽3,000,000</b></td><td>Valid monthly salary corridor (ceiling for free-text extraction is <b>₽1,000,000</b>)</td></tr>
        <tr><td>Project budget bounds</td><td><b>₽300 – ₽20,000,000</b></td><td>Valid project budget corridor (ceiling for free-text sums on freelance boards is <b>₽150,000</b>)</td></tr>
        <tr><td>Panel Freshness Gate</td><td><b>Δid ≤ 230,000</b> (hh.ru)<br><b>Δid ≤ 100</b> (Habr)</td><td>Excludes older vacancies bumped in search (~7 days of sequential vacancy IDs)</td></tr>
        <tr><td>LLM confidence gate</td><td><b>confidence ≥ 0.70</b><br><b>agreement ≥ 85%</b></td><td>Model extraction only fills gaps above 70% confidence and 85% benchmark agreement</td></tr>
      </tbody>
    </table>
  </div>

  <h2>3. Sources and 3-tier deduplication</h2>
  <p>Vacancies and orders published on Russian boards (hh.ru, Habr Career, Rabota Rossii, getmatch, GeekJob, FL.ru, Kwork, Freelancehunt), Telegram channels, international boards and company career pages (Greenhouse, Lever, Ashby public APIs), and participant submissions. Duplicates are merged at three levels: 1) canonical URL and board ID; 2) normalized title + employer across platforms; 3) multi-city corporate postings (when one employer posts the same role, seniority, and pay across dozens of cities, it counts strictly <b>once</b> in salary medians).</p>

  <h2>4. Russian-language and international market separation</h2>
  <p>Main report figures cover the <b>Russian-language market</b> (posts with at least 25% Cyrillic characters in the title and opening 600 characters). English-language posts are isolated into the “International remote vacancies” section (reported in USD/year) and never enter Russian rouble medians, remote shares, or domestic employer rankings.</p>

  <h2>5. How pay is extracted and normalized</h2>
  <ul>
    <li><b>Priority order:</b> 1) vacancy page structured markup (<code>schema.org/JobPosting</code>); 2) on boards with their own budget field (Kwork, FL.ru, Freelancehunt, Freelancer.com) that field beats text, on other sources the text parser comes first; 3) contextual free-text pay parser; 4) verified LLM extraction. Annual amounts are divided by twelve.</li>
    <li><b>One-sided bounds:</b> about a third of paid vacancies state only “from” or only “to”; that boundary is taken as the stated amount, not adjusted into a range.</li>
    <li><b>Contextual guards:</b> numbers count only alongside currency symbols or explicit compensation keywords. Experience ranges (“3–5 years”), team sizes, advertising budgets, company revenue, referral bonuses, and course tuition fees are rejected.</li>
    <li><b>Range midpoints &amp; spread:</b> a two-sided range <code>[y_min, y_max]</code> yields its midpoint <code>y = (y_min + y_max) / 2</code>. Reports also publish how sums were stated, the median of two-sided ranges alone, and the typical half-spread <code>±(y_max − y_min) / (2·y) × 100%</code>.</li>
    <li><b>Exchange rates:</b> foreign currencies convert to RUB at the official Bank of Russia rate on the 1st of the publication month.</li>
  </ul>

  <h2>6. Statistical methods & Simpson's paradox adjustment</h2>
  <ul>
    <li><b>Order-statistic 95% confidence interval of the median:</b> for <code>n</code> sorted observations <code>x_(1) ≤ … ≤ x_(n)</code>, the non-parametric 95% confidence interval is <code>[x_(r), x_(s)]</code> where <code>r = round(n/2 − 0.98·√n)</code> and <code>s = round(n/2 + 1 + 0.98·√n)</code>.</li>
    <li><b>Stratified Cochran–Mantel–Haenszel adjustment (<code>adjustedGap</code>):</b> raw median gaps between remote and on-site jobs (or AI vs non-AI jobs) are heavily confounded by composition. openradar matches vacancies within homogeneous <code>c = (role, grade)</code> cells with at least 3 paid posts per side, weighting each cell by <code>w_c = min(n_{c,1}, n_{c,0})</code>:
      <p><code>adjustedGap = exp( ∑_c ( w_c · ln(median_{c,1} / median_{c,0}) ) / ∑_c w_c ) − 1</code></p>
      Published when total matched weight <code>∑ w_c ≥ 30</code>.</li>
    <li><b>Laspeyres fixed-basket weekly salary index (<code>weeklyIndexed</code>):</b> holds role weights <code>w_r = N_r / ∑ N_j</code> fixed across weeks so short-term shifts in source mix cannot masquerade as wage inflation.</li>
    <li><b>Gini coefficient (G), quartile dispersion (QCD), and Bowley–Kelley skewness:</b> pay inequality and dispersion are quantified via the <code>P90/P10</code> decile ratio, the non-parametric quartile coefficient of dispersion <code>QCD = (P75 − P25) / (P75 + P25)</code>, the Gini index <code>G = ∑_{i=1..n} (2i − n − 1)·x_(i) / (n · ∑ x_(i))</code>, and quantile skewness indices <code>S_B</code> and <code>S_K</code>. Employer demand concentration is measured via the Herfindahl–Hirschman Index (<code>HHI = ∑ s_i² × 10,000</code>).</li>
    <li><b>Mincerian log-wage regression (OLS with White HC1 robust standard errors) &amp; ANOVA (η²):</b> to isolate the pure ceteris paribus returns to seniority (Middle, Senior, Lead vs Junior/Intern), geography (Moscow, St. Petersburg vs regional offices), all-Russia remote work, and AI skills, openradar estimates a multi-factor OLS regression on <code>ln(W_i)</code> with White heteroskedasticity-consistent standard errors (<code>HC1</code>) and Halvorsen–Palmquist exact percentage effects <code>Δ% = (exp(β_j) − 1) × 100%</code>, alongside one-way ANOVA variance decomposition (<code>η² = SS_between / SS_total</code>) and non-parametric hypothesis tests (Mann–Whitney <code>U</code> with Cliff’s <code>δ</code>, Kruskal–Wallis <code>H</code> with <code>ε²</code>, and Spearman’s <code>ρ_s</code>).</li>
    <li><b>Statistical inference (report version 3):</b> all p-values are exact rather than read off a table of critical values. Kruskal–Wallis <code>H</code> is divided by the tie correction <code>1 − Σ(t³ − t) / (N³ − N)</code> and referred to χ² with the actual degrees of freedom <code>df = k − 1</code> (groups under five observations are dropped, so df varies); its effect size is <code>ε² = H / (N − 1)</code> (0.01 small, 0.08 medium, 0.26 large; Tomczak &amp; Tomczak, 2014). Mann–Whitney <code>U</code> uses the tie-corrected normal approximation, with Cliff’s δ as effect size (0.147 / 0.33 / 0.474; Romano et al., 2006). Spearman’s ρ is tested with <code>t = ρ·√((k − 2)/(1 − ρ²))</code> against Student t with k − 2 df, with |ρ| thresholds 0.1 / 0.3 / 0.5 (Cohen, 1988). Mincer coefficients use <code>t = β / SE(HC1)</code> and Student t with <code>df = n − k</code>; stars are derived from p (*** &lt; 0.001, ** &lt; 0.01, * &lt; 0.05). ANOVA and regression F tests use the F distribution. Hypotheses H1–H4 are tested on the same data, so the Holm–Bonferroni adjustment is applied across them and both raw and adjusted p are published. A hypothesis is confirmed only when the adjusted p &lt; 0.05, the effect is at least small, and it points the predicted way: with tens of thousands of observations almost any difference is significant, so significance alone is not evidence of a meaningful difference. p-values follow APA style (“&lt; 0.001” or three decimals). Dunn’s pairwise post-hoc comparisons are not published.</li>
  </ul>

  ${renderFormulaGallerySection('en')}

  <h2>7. Role, seniority and skill classification</h2>
  <p>Roles are assigned from the vacancy title (from the opening of the text when a Russian title is too vague) by regular-expression rules; orders use the title and the first 600 characters. When no rule matches and the model has no answer, the post is “Other” and is excluded from stratified comparisons. Seniority is detected for IT vacancies only — Intern, Junior, Middle, Senior, Lead — with non-IT retail ladders removed so that sales or support grades cannot distort the IT ladder. Skills come from the post's own tags and the first 3,000 characters; AI mentions are matched by a dedicated pattern covering LLMs, GPT, RAG, prompt work, Cursor/Copilot and Russian terms for neural networks.</p>

  <h2 id="index">8. The openradar index (Russian-language &amp; Global panels)</h2>
  <p>The index (<a href="/en/research/index">/en/research/index</a>) tracks daily new vacancies and freelance orders against a base of 100 (9 November – 6 December 2026) across two independent fixed panels: the 8-feed Russian-language panel (hh.ru, Habr Career, getmatch, Rabota Rossii, Kwork, FL.ru, Freelancehunt) and the 11-board International Global &amp; Remote panel (Himalayas, Arbeitnow, JustJoin, Jobicy, WeWorkRemotely, RemoteWorker UK, CryptoJobsList, Ashby, Greenhouse, Lever, and Freelancer.com). Sequential vacancy IDs on hh.ru (<code>Δid ≤ 230,000</code>) and Habr Career (<code>Δid ≤ 100</code>) filter out bumped older vacancies. Values are 7-day rolling averages (<code>MA_7</code>) with pre-base onboarding spike Winsorization (<code>2.5 × median</code>), accompanied by IT-vacancies sub-indices, per-board indices, role indices, and Monday–Sunday seasonality profiles.</p>

  <h2>9. Freelance orders and AI task transformation</h2>
  <p>All order calculations use Russian-language <b>project</b> orders only (<code>payPeriod = project</code>): a retainer paid monthly stays out of the project budgets. Orders are split into four budget tiers (under ₽3k, ₽3–15k, ₽15–50k, ₽50k+) and the share of orders is compared with the share of the total stated budget. The task-transformation block compares medians of routine work (copywriting, template layout, article translation, banners) with AI-era tasks (agent/RAG/n8n integrations, refactoring after Cursor/Lovable, LoRA/ComfyUI, Telegram Mini Apps). This is a difference between kinds of work, not a premium for a skill.</p>

  <h2>10. Data limitations</h2>
  <ul>
    <li><b>Disclosure bias:</b> pay is not disclosed at random — junior and mass roles publish ranges much more often than Senior/Staff. The role × grade matrices therefore show the pay-disclosure percentage in every cell.</li>
    <li><b>Gross vs net:</b> Telegram and some boards do not say whether the amount is before or after personal income tax; the two are not separated.</li>
    <li><b>Budget before negotiation:</b> a freelance budget is the client's starting estimate before bids.</li>
    <li><b>One-sided bounds:</b> roughly a third of paid vacancies state only “from” or only “to”; that boundary is used as the stated pay. The size of the resulting uncertainty is published: the report shows the median when full ranges are read at their lower and upper bounds, plus the spread, in <code>payBoundSensitivity</code> and on the “Where the data comes from” section.</li>
    <li><b>H3 tests differences, not monotonicity:</b> Kruskal–Wallis only answers whether grades differ; the Jonckheere–Terpstra trend test is not implemented.</li>
    <li><b>Model validation:</b> the model did not pass the 85% benchmark agreement (70% role accuracy on 27 posts, no pay answers), so the 0.70 confidence / 0.85 agreement pair is an admission gate, not a claim of validated accuracy. The model fills gaps left by rules and is used on a small fraction of records.</li>
    <li><b>Independent holdout:</b> a fresh hand-labelled sample is published as <code>report.validation</code>, with per-role accuracy and a confusion matrix; its observed error rate drives a Monte Carlo band on the median and the adjusted gap. When no holdout exists, the block is absent rather than invented.</li>
    <li><b>Intervals and versions:</b> adjusted gaps and PPP parity carry 95% intervals, and the versioned PPP factor, role coverage, pay units and platform mix are published in <code>report.json</code>. Employer names are joined on a normalized key before HHI/CR5.</li>
    <li><b>CSV coverage:</b> the public CSV withholds the newest calendar day. Its exclusive cutoff, row count and build time are returned in response headers and in the <code>dataset</code> field of the JSON report, so a lower row count than <code>totals.posts</code> is a declared rule, not missing data.</li>
  </ul>

  <h2 id="versions">11. Versions, Open Data Codebook &amp; Academic Citation</h2>
  <p><b>Report version 3 (November 2026).</b> Exact p-values instead of critical-value tables: χ² with the actual df for Kruskal–Wallis (previously the df = 3 thresholds were always used), Student t for Mincer coefficients and Spearman’s ρ (previously normal thresholds, and the intercept was always shown as p &lt; 0.001), the F distribution for F tests. Holm–Bonferroni adjustment across H1–H4, and a hypothesis is confirmed only when the adjusted p &lt; 0.05 and the effect is at least small. All other report figures are unchanged.</p>
  <p><b>Report version 2 and index version 2 (November 2026).</b> Russian-language order isolation, Bank of Russia monthly FX rates, order-statistic 95% CIs, stratified role-and-seniority gap adjustments, role × seniority salary heatmaps, Mincerian log-wage OLS regression (White HC1), ANOVA variance decomposition (η²), non-parametric hypothesis tests, and panel index freshness gating. Open data under ${LICENSE} (<a href="/research/dataset.csv">/research/dataset.csv</a> and <a href="/research/report.json">/research/report.json</a>).</p>
  <p><b>CSV Data Dictionary (<code>/research/dataset.csv</code>):</b> each row represents one deduplicated post with 19 standardized columns: <code>id</code>, <code>date</code> (UTC YYYY-MM-DD), <code>type</code> (<code>job</code> | <code>gig</code>), <code>platform</code>, <code>role</code> (39 specializations + <code>other</code>: <code>backend</code>, <code>frontend</code>, <code>devops</code>, <code>data-engineer</code>, <code>qa</code>, etc.), <code>grade</code> (<code>intern</code>..<code>lead</code>), <code>language</code>, <code>region</code>, <code>remote</code> (<code>0</code> | <code>1</code>), <code>company</code>, <code>pay_min_rub</code>, <code>pay_max_rub</code>, <code>pay_rub</code> (midpoint in RUB), <code>pay_period</code> (<code>month</code> | <code>project</code> | <code>hour</code>), <code>currency</code>, <code>pay_origin</code> (<code>page</code> | <code>budget</code> | <code>text</code> | <code>model</code>), <code>ai_mention</code> (<code>0</code> | <code>1</code>), <code>skills</code> (<code>;</code>-separated), and <code>scope</code> (<code>ru</code> | <code>intl</code>).</p>
  <h3>Citation in academic work</h3>
  <ul>
    <li><b>GOST R 7.0.5–2008 (for Russian-language theses and papers):</b> <code>Методика эмпирических исследований и панельного индекса рынка труда в IT и фрилансе [Электронный ресурс] // openradar: открытая исследовательская сеть рынка труда. — 2026. — URL: ${escapeHtml(baseUrl)}/research/methodology (Лицензия CC BY 4.0).</code></li>
    <li><b>APA 7th:</b> <code>openradar Research. (2026). Methodology of the Russian IT &amp; Freelance Labour Market Study and Panel Index (Version 3). openradar. ${escapeHtml(baseUrl)}/en/research/methodology</code></li>
    <li><b>Machine-readable sources:</b> <a href="/research/report.json">/research/report.json</a>, <a href="/research/dataset.csv">/research/dataset.csv</a>, <a href="/research/index.json">/research/index.json</a>, <a href="/openapi.json">/openapi.json</a>.</li>
  </ul>
</section>`;
  return layout({
    title: 'Methodology of openradar research & index',
    version,
    active: 'research',
    body: body + renderResearchEnhancements('en'),
    lang: 'en',
    auth: options.auth,
    head: RESEARCH_ENHANCE_HEAD + enHead('How openradar counts pay and budgets: sources, pay parsing, roles and seniority, 95% CIs, Simpson paradox adjustment, and the panel index.', `${baseUrl}/en/research/methodology`, '/research/methodology', baseUrl),
  });
}
