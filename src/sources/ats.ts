import type { PollContext, RawLead, SourceAdapter, SourceRecord } from '../core/types.ts';
import type { Store } from '../core/store.ts';
import { decodeHtmlEntities, stripHtml } from '../core/text.ts';
import { fetchText, postJsonText } from './http.ts';

/**
 * Company career boards through the public job-board APIs of applicant tracking systems:
 * Greenhouse, Lever, Ashby, Workable, Recruitee and SmartRecruiters publish them for anyone
 * to read, without a key. One source holds a list of companies of one system; each poll
 * reads a few of them in turn.
 */
export type AtsProvider = 'greenhouse' | 'lever' | 'ashby' | 'workable' | 'recruitee' | 'smartrecruiters' | 'pinpoint' | 'bamboohr' | 'personio' | 'teamtailor' | 'workday';

export const ATS_PROVIDERS: AtsProvider[] = ['greenhouse', 'lever', 'ashby', 'workable', 'recruitee', 'smartrecruiters', 'pinpoint', 'bamboohr', 'personio', 'teamtailor', 'workday'];
export const ATS_LABELS: Record<AtsProvider, string> = {
  greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workable: 'Workable', recruitee: 'Recruitee', smartrecruiters: 'SmartRecruiters', pinpoint: 'Pinpoint', bamboohr: 'BambooHR', personio: 'Personio', teamtailor: 'Teamtailor', workday: 'Workday',
};
const PROVIDERS = ATS_PROVIDERS;
const MAX_TEXT = 8000;

/**
 * "gitlab" or "gitlab=GitLab": the board slug and, optionally, the name to show. Workday
 * entries carry the instance in the slug — "crowdstrike@wd5=CrowdStrike|crowdstrikecareers" —
 * because the same tenant name lives on different wd hosts.
 */
export function companiesOf(source: SourceRecord): Array<{ slug: string; name?: string }> {
  const raw = source.config.companies;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  return list
    .map((entry) => String(entry).trim())
    .filter((entry) => /^[a-z0-9][a-z0-9_.@-]{0,80}(=.{1,80})?$/i.test(entry))
    .map((entry) => {
      const [slug, name] = entry.split('=', 2) as [string, string | undefined];
      return { slug: slug.toLowerCase(), name: name?.trim() || undefined };
    });
}

/** Where the next poll of each source starts in its company list. */
const cursors = new Map<string, number>();

/**
 * `first` is where a list starts after a restart. A long list needs days to go round and the
 * node restarts on every deploy: starting from the top each time, its tail is never read.
 */
export function nextBatch<T>(sourceId: string, items: T[], size: number, first = 0): T[] {
  if (!items.length) return [];
  const start = (cursors.get(sourceId) ?? first) % items.length;
  const batch = Array.from({ length: Math.min(size, items.length) }, (_, i) => items[(start + i) % items.length]!);
  cursors.set(sourceId, start + batch.length);
  return batch;
}

function text(title: string, sections: Array<string | undefined>, body: string): string {
  const head = sections.filter(Boolean).join('\n');
  return `${title}\n\n${head}${head ? '\n\n' : ''}${body}`.slice(0, MAX_TEXT);
}

/** ATS locations come raw: codes («US-CA-Menlo Park») and multi-part («London, United Kingdom»). */
function cleanCity(location: string | undefined): string | undefined {
  const trimmed = location?.trim();
  if (!trimmed) return undefined;
  const withoutCode = trimmed.replace(/^[A-Z]{2}-[A-Z]{2}-/, '');
  return withoutCode.split(',')[0]!.trim() || trimmed;
}

/** The board sometimes names the company as the place («Deliveroo»): that is no city. */
function cityFor(location: string | undefined, company: string | undefined, remote: boolean): string | undefined {
  const city = cleanCity(location);
  if (city && company && city.toLowerCase() === company.toLowerCase()) return undefined;
  return remote ? 'Онлайн' : city;
}

const REMOTE = /\bremote\b|удал[её]нн/i;

interface GreenhouseJob {
  id?: number;
  title?: string;
  absolute_url?: string;
  company_name?: string;
  location?: { name?: string };
  first_published?: string;
  updated_at?: string | { absolute_time?: string };
  content?: string;
  departments?: Array<{ name?: string }>;
}

function fromGreenhouse(source: SourceRecord, slug: string, name: string | undefined, json: string): RawLead[] {
  const jobs = (JSON.parse(json) as { jobs?: GreenhouseJob[] }).jobs ?? [];
  return jobs.filter((j) => j.id && j.title?.trim()).map((j) => {
    const title = j.title!.trim();
    const company = name ?? j.company_name?.trim();
    const location = j.location?.name?.trim() ?? '';
    // The content field is HTML escaped once more.
    const body = stripHtml(decodeHtmlEntities(j.content ?? '')).trim();
    return {
      sourceId: source.id,
      type: 'job',
      externalId: `greenhouse:${slug}:${j.id}`,
      url: j.absolute_url,
      title,
      text: text(title, [company && `Company: ${company}`, location && `Location: ${location}`, j.departments?.[0]?.name && `Department: ${j.departments[0].name}`], body),
      author: company,
      city: cityFor(location, company, REMOTE.test(location)),
      isRemote: REMOTE.test(location),
      publishedAt: j.first_published ?? (typeof j.updated_at === 'string' ? j.updated_at : undefined),
      raw: { ats: 'greenhouse', board: slug },
    } satisfies RawLead;
  });
}

interface LeverPosting {
  id?: string;
  text?: string;
  hostedUrl?: string;
  createdAt?: number;
  workplaceType?: string;
  categories?: { location?: string; team?: string; commitment?: string };
  descriptionPlain?: string;
  lists?: Array<{ text?: string; content?: string }>;
  additionalPlain?: string;
  salaryRange?: { min?: number; max?: number; currency?: string; interval?: string };
}

function fromLever(source: SourceRecord, slug: string, name: string | undefined, json: string): RawLead[] {
  const postings = JSON.parse(json) as LeverPosting[];
  if (!Array.isArray(postings)) return [];
  return postings.filter((p) => p.id && p.text?.trim()).map((p) => {
    const title = p.text!.trim();
    const company = name ?? slug;
    const location = p.categories?.location?.trim() ?? '';
    const remote = p.workplaceType === 'remote' || REMOTE.test(location);
    const lists = (p.lists ?? []).map((l) => `${l.text ?? ''}\n${stripHtml(l.content ?? '')}`.trim());
    const body = [p.descriptionPlain, ...lists, p.additionalPlain].filter(Boolean).join('\n\n').trim();
    const salary = p.salaryRange;
    const yearly = salary?.interval?.includes('year');
    const monthly = salary?.interval?.includes('month');
    const hourly = salary?.interval?.includes('hour');
    const withPay = salary && (salary.min || salary.max) && salary.currency && (yearly || monthly || hourly);
    return {
      sourceId: source.id,
      type: 'job',
      externalId: `lever:${slug}:${p.id}`,
      url: p.hostedUrl,
      title,
      text: text(title, [`Company: ${company}`, location && `Location: ${location}`, p.categories?.team && `Team: ${p.categories.team}`, p.categories?.commitment && `Type: ${p.categories.commitment}`], body),
      author: company,
      city: cityFor(location, company, remote),
      isRemote: remote,
      rawSalary: withPay ? `${salary.min ?? ''}–${salary.max ?? ''} ${salary.currency} ${yearly ? 'per year' : monthly ? 'per month' : 'per hour'}` : undefined,
      publishedAt: p.createdAt ? new Date(p.createdAt).toISOString() : undefined,
      raw: { ats: 'lever', board: slug },
    } satisfies RawLead;
  });
}

interface AshbyComponent {
  compensationType?: string;
  interval?: string;
  currencyCode?: string | null;
  minValue?: number | null;
  maxValue?: number | null;
}

interface AshbyJob {
  id?: string;
  title?: string;
  jobUrl?: string;
  location?: string;
  department?: string;
  isRemote?: boolean;
  isListed?: boolean;
  workplaceType?: string;
  employmentType?: string;
  publishedAt?: string;
  descriptionPlain?: string;
  compensation?: { compensationTiers?: Array<{ components?: AshbyComponent[] }> };
}

function fromAshby(source: SourceRecord, slug: string, name: string | undefined, json: string): RawLead[] {
  const jobs = (JSON.parse(json) as { jobs?: AshbyJob[] }).jobs ?? [];
  return jobs.filter((j) => j.id && j.title?.trim() && j.isListed !== false).map((j) => {
    const title = j.title!.trim();
    const company = name ?? slug;
    const location = j.location?.trim() ?? '';
    const remote = Boolean(j.isRemote) || j.workplaceType === 'Remote';
    const salary = j.compensation?.compensationTiers?.flatMap((t) => t.components ?? [])
      .find((c) => c.compensationType === 'Salary' && c.currencyCode && (c.minValue || c.maxValue));
    const per = salary?.interval?.includes('YEAR') ? 'per year' : salary?.interval?.includes('MONTH') ? 'per month' : salary?.interval?.includes('HOUR') ? 'per hour' : undefined;
    return {
      sourceId: source.id,
      type: 'job',
      externalId: `ashby:${slug}:${j.id}`,
      url: j.jobUrl,
      title,
      text: text(title, [`Company: ${company}`, location && `Location: ${location}`, j.department && `Department: ${j.department}`, j.employmentType && `Type: ${j.employmentType}`], j.descriptionPlain?.trim() ?? ''),
      author: company,
      city: cityFor(location, company, remote),
      isRemote: remote,
      rawSalary: salary && per ? `${salary.minValue ?? ''}–${salary.maxValue ?? ''} ${salary.currencyCode} ${per}` : undefined,
      publishedAt: j.publishedAt,
      raw: { ats: 'ashby', board: slug },
    } satisfies RawLead;
  });
}

interface WorkableJob {
  title?: string;
  shortcode?: string;
  employment_type?: string;
  telecommuting?: boolean;
  department?: string;
  published_on?: string;
  created_at?: string;
  country?: string;
  city?: string;
  description?: string;
}

function fromWorkable(source: SourceRecord, slug: string, name: string | undefined, json: string): RawLead[] {
  const data = JSON.parse(json) as { name?: string; jobs?: WorkableJob[] };
  return (data.jobs ?? []).filter((j) => j.shortcode && j.title?.trim()).map((j) => {
    const title = j.title!.trim();
    const company = name ?? data.name?.trim() ?? slug;
    const location = [j.city, j.country].filter(Boolean).join(', ');
    const remote = Boolean(j.telecommuting) || REMOTE.test(title);
    return {
      sourceId: source.id,
      type: 'job',
      externalId: `workable:${slug}:${j.shortcode}`,
      // The board address names the company, so copies on aggregators join it (core/company.ts).
      url: `https://apply.workable.com/${slug}/j/${j.shortcode}/`,
      title,
      text: text(title, [`Company: ${company}`, location && `Location: ${location}`, j.department && `Department: ${j.department}`, j.employment_type && `Type: ${j.employment_type}`], stripHtml(j.description ?? '').trim()),
      author: company,
      city: remote ? 'Онлайн' : j.city?.trim().toLowerCase() === company?.toLowerCase() ? undefined : j.city?.trim() || undefined,
      isRemote: remote,
      publishedAt: j.published_on ?? j.created_at,
      raw: { ats: 'workable', board: slug },
    } satisfies RawLead;
  });
}

interface RecruiteeOffer {
  id?: number | string;
  title?: string;
  careers_url?: string;
  company_name?: string;
  city?: string;
  country?: string;
  location?: string;
  remote?: boolean;
  published_at?: string;
  created_at?: string;
  description?: string;
  requirements?: string;
  employment_type_code?: string;
  salary?: { min?: number | string | null; max?: number | string | null; period?: string | null; currency?: string | null };
}

function fromRecruitee(source: SourceRecord, slug: string, name: string | undefined, json: string): RawLead[] {
  const offers = (JSON.parse(json) as { offers?: RecruiteeOffer[] }).offers ?? [];
  return offers.filter((o) => o.id && o.title?.trim()).map((o) => {
    const title = o.title!.trim();
    const company = name ?? o.company_name?.trim() ?? slug;
    const location = o.location?.trim() || [o.city, o.country].filter(Boolean).join(', ');
    const remote = o.remote === true || REMOTE.test(location);
    const s = o.salary;
    const per = s?.period === 'year' ? 'per year' : s?.period === 'month' ? 'per month' : s?.period === 'hour' ? 'per hour' : undefined;
    const body = [o.description, o.requirements].map((part) => stripHtml(part ?? '').trim()).filter(Boolean).join('\n\n');
    return {
      sourceId: source.id,
      type: 'job',
      externalId: `recruitee:${slug}:${o.id}`,
      // careers_url may be the company's own domain; the Recruitee address names the company.
      url: `https://${slug}.recruitee.com/o/${String(o.careers_url ?? '').split('/o/')[1] ?? o.id}`,
      title,
      text: text(title, [`Company: ${company}`, location && `Location: ${location}`, o.employment_type_code && `Type: ${o.employment_type_code}`], body),
      author: company,
      city: cityFor(o.city?.trim() || location, company, remote),
      isRemote: remote,
      rawSalary: s && (s.min || s.max) && s.currency && per ? `${s.min ?? ''}–${s.max ?? ''} ${s.currency} ${per}` : undefined,
      // Recruitee writes «2026-10-30 16:32:58 UTC».
      publishedAt: (o.published_at ?? o.created_at)?.replace(' UTC', 'Z').replace(' ', 'T'),
      raw: { ats: 'recruitee', board: slug },
    } satisfies RawLead;
  });
}

interface SmartRecruitersPosting {
  id?: string;
  name?: string;
  releasedDate?: string;
  company?: { identifier?: string; name?: string };
  location?: { city?: string; country?: string; remote?: boolean; fullLocation?: string };
  function?: { label?: string };
  typeOfEmployment?: { label?: string };
  experienceLevel?: { label?: string };
}

/** The listing has no description: the title, function and level are what the post says. */
function fromSmartRecruiters(source: SourceRecord, slug: string, name: string | undefined, json: string): RawLead[] {
  const postings = (JSON.parse(json) as { content?: SmartRecruitersPosting[] }).content ?? [];
  return postings.filter((p) => p.id && p.name?.trim()).map((p) => {
    const title = p.name!.trim();
    const company = name ?? p.company?.name?.trim() ?? slug;
    const location = p.location?.fullLocation?.trim() || [p.location?.city, p.location?.country?.toUpperCase()].filter(Boolean).join(', ');
    const remote = p.location?.remote === true || REMOTE.test(location);
    return {
      sourceId: source.id,
      type: 'job',
      externalId: `smartrecruiters:${slug}:${p.id}`,
      url: `https://jobs.smartrecruiters.com/${encodeURIComponent(p.company?.identifier ?? slug)}/${p.id}`,
      title,
      text: text(title, [
        `Company: ${company}`, location && `Location: ${location}`, p.function?.label && `Function: ${p.function.label}`,
        p.experienceLevel?.label && `Level: ${p.experienceLevel.label}`, p.typeOfEmployment?.label && `Type: ${p.typeOfEmployment.label}`,
      ], ''),
      author: company,
      city: remote ? 'Онлайн' : p.location?.city?.trim() || undefined,
      isRemote: remote,
      publishedAt: p.releasedDate,
      raw: { ats: 'smartrecruiters', board: slug },
    } satisfies RawLead;
  });
}

interface PinpointPosting {
  id?: string;
  title?: string;
  url?: string;
  description?: string;
  key_responsibilities?: string;
  skills_knowledge_expertise?: string;
  benefits?: string;
  employment_type_text?: string;
  workplace_type?: string;
  compensation_visible?: boolean;
  compensation_minimum?: number | null;
  compensation_maximum?: number | null;
  compensation_currency?: string | null;
  compensation_frequency?: string | null;
  location?: { city?: string | null; name?: string | null };
}

function fromPinpoint(source: SourceRecord, slug: string, name: string | undefined, json: string): RawLead[] {
  const postings = (JSON.parse(json) as { data?: PinpointPosting[] }).data ?? [];
  return postings.filter((p) => p.id && p.title?.trim() && p.url).map((p) => {
    const title = p.title!.trim();
    const company = name ?? slug;
    const location = [p.location?.city, p.location?.name].filter(Boolean).join(', ');
    const remote = p.workplace_type === 'remote' || REMOTE.test(location);
    const body = [p.description, p.key_responsibilities, p.skills_knowledge_expertise, p.benefits].map((part) => stripHtml(part ?? '').trim()).filter(Boolean).join('\n\n');
    const per = p.compensation_frequency === 'year' ? 'per year' : p.compensation_frequency === 'month' ? 'per month' : undefined;
    const pay = p.compensation_visible && (p.compensation_minimum || p.compensation_maximum) && p.compensation_currency && per;
    return {
      sourceId: source.id,
      type: 'job',
      externalId: `pinpoint:${slug}:${p.id}`,
      url: p.url!,
      title,
      text: text(title, [`Company: ${company}`, location && `Location: ${location}`, p.employment_type_text && `Type: ${p.employment_type_text}`], body),
      author: company,
      city: remote ? 'Онлайн' : p.location?.city?.trim() || undefined,
      isRemote: remote,
      rawSalary: pay ? `${p.compensation_minimum ?? ''}–${p.compensation_maximum ?? ''} ${p.compensation_currency} ${per}` : undefined,
      raw: { ats: 'pinpoint', board: slug },
    } satisfies RawLead;
  });
}

interface BambooOpening {
  id?: string;
  jobOpeningName?: string;
  departmentLabel?: string | null;
  employmentStatusLabel?: string | null;
  isRemote?: boolean | null;
  location?: { city?: string | null; state?: string | null };
}

/** The listing has no description: the title, department and place are what the post says. */
function fromBambooHr(source: SourceRecord, slug: string, name: string | undefined, json: string): RawLead[] {
  const openings = (JSON.parse(json) as { result?: BambooOpening[] }).result ?? [];
  return openings.filter((o) => o.id && o.jobOpeningName?.trim()).map((o) => {
    const title = o.jobOpeningName!.trim();
    const company = name ?? slug;
    const location = [o.location?.city, o.location?.state].filter(Boolean).join(', ');
    const remote = o.isRemote === true || REMOTE.test(location);
    return {
      sourceId: source.id,
      type: 'job',
      externalId: `bamboohr:${slug}:${o.id}`,
      url: `https://${slug}.bamboohr.com/careers/${o.id}`,
      title,
      text: text(title, [
        `Company: ${company}`, location && `Location: ${location}`, o.departmentLabel ? `Department: ${o.departmentLabel}` : undefined,
        o.employmentStatusLabel ? `Type: ${o.employmentStatusLabel}` : undefined,
      ], ''),
      author: company,
      city: remote ? 'Онлайн' : o.location?.city?.trim() || undefined,
      isRemote: remote,
      raw: { ats: 'bamboohr', board: slug },
    } satisfies RawLead;
  });
}

function xmlTag(block: string, tag: string): string | undefined {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  if (!m) return undefined;
  return decodeHtmlEntities(m[1]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() || undefined;
}

function fromPersonio(source: SourceRecord, slug: string, name: string | undefined, xml: string): RawLead[] {
  const positions = [...xml.matchAll(/<position>([\s\S]*?)<\/position>/gi)].map((m) => m[1]!);
  return positions
    .map((pos): RawLead | undefined => {
      const id = xmlTag(pos, 'id');
      const title = xmlTag(pos, 'name');
      if (!id || !title) return undefined;
      const company = name ?? xmlTag(pos, 'subcompany') ?? slug;
      const office = xmlTag(pos, 'office');
      const department = xmlTag(pos, 'department') ?? xmlTag(pos, 'recruitingCategory');
      const schedule = xmlTag(pos, 'schedule') ?? xmlTag(pos, 'employmentType');
      const createdAt = xmlTag(pos, 'createdAt');
      const descParts: string[] = [];
      for (const dm of pos.matchAll(/<jobDescription>([\s\S]*?)<\/jobDescription>/gi)) {
        const dName = xmlTag(dm[1]!, 'name');
        const dVal = stripHtml(xmlTag(dm[1]!, 'value') ?? '').trim();
        if (dVal) descParts.push(dName ? `${dName}\n${dVal}` : dVal);
      }
      const remote = REMOTE.test(`${title} ${office ?? ''}`);
      return {
        sourceId: source.id,
        type: 'job',
        externalId: `personio:${slug}:${id}`,
        url: `https://${slug}.jobs.personio.de/job/${id}`,
        title,
        text: text(
          title,
          [
            `Company: ${company}`,
            office ? `Location: ${office}` : undefined,
            department ? `Department: ${department}` : undefined,
            schedule ? `Type: ${schedule}` : undefined,
          ],
          descParts.join('\n\n'),
        ),
        author: company,
        city: cityFor(office, company, remote),
        isRemote: remote,
        publishedAt: createdAt && !Number.isNaN(Date.parse(createdAt)) ? new Date(createdAt).toISOString() : undefined,
        raw: { ats: 'personio', board: slug },
      };
    })
    .filter((item): item is RawLead => item !== undefined);
}

/** Teamtailor serves a JSON Feed (jsonfeed.org): items with a schema.org JobPosting inside. */
interface TeamtailorItem {
  id?: string;
  title?: string;
  url?: string;
  date_published?: string;
  content_html?: string;
  _jobposting?: {
    datePosted?: string;
    employmentType?: string | string[];
    hiringOrganization?: { name?: string };
    jobLocation?: Array<{ address?: { addressLocality?: string; addressCountry?: string } }> | { address?: { addressLocality?: string; addressCountry?: string } };
  };
}

function fromTeamtailor(source: SourceRecord, slug: string, name: string | undefined, json: string): RawLead[] {
  const items = (JSON.parse(json) as { items?: TeamtailorItem[] }).items ?? [];
  return items.filter((it) => it.id && it.title?.trim() && it.url).map((it) => {
    const title = it.title!.trim();
    const posting = it._jobposting ?? {};
    const company = name ?? posting.hiringOrganization?.name?.trim() ?? slug;
    const places = Array.isArray(posting.jobLocation) ? posting.jobLocation : posting.jobLocation ? [posting.jobLocation] : [];
    const location = places.map((p) => [p.address?.addressLocality, p.address?.addressCountry].filter(Boolean).join(', ')).filter(Boolean).join('; ');
    const remote = REMOTE.test(`${title} ${location}`);
    const body = stripHtml(decodeHtmlEntities(it.content_html ?? '')).trim();
    const employment = Array.isArray(posting.employmentType) ? posting.employmentType.join(', ') : posting.employmentType;
    return {
      sourceId: source.id,
      type: 'job',
      externalId: `teamtailor:${slug}:${it.id}`,
      url: it.url,
      title,
      text: text(title, [`Company: ${company}`, location && `Location: ${location}`, employment && `Type: ${employment}`], body),
      author: company,
      city: cityFor(location, company, remote),
      isRemote: remote,
      publishedAt: posting.datePosted ?? it.date_published,
      raw: { ats: 'teamtailor', board: slug },
    } satisfies RawLead;
  });
}

/**
 * Workday is the system of the largest employers; its career API takes a POST and pages by
 * 20. The listing carries no description — the title, place and requisition id are what the
 * post says — like SmartRecruiters and BambooHR above.
 */
interface WorkdayPosting {
  title?: string;
  externalPath?: string;
  locationsText?: string;
  postedOn?: string;
  bulletFields?: string[];
}

/** "Posted Today | Yesterday | 3 Days Ago | 30+ Days Ago" — relative to the poll's now. */
function workdayPostedOn(text: string | undefined, now: Date): string | undefined {
  if (!text) return undefined;
  const lower = text.toLowerCase();
  if (lower.includes('today')) return now.toISOString();
  if (lower.includes('yesterday')) return new Date(now.getTime() - 86_400_000).toISOString();
  const days = lower.match(/(\d+)\+?\s*days?/);
  if (days) return new Date(now.getTime() - Number(days[1]) * 86_400_000).toISOString();
  return undefined;
}

/** "USA - Sunnyvale, CA" → Sunnyvale; "2 Locations" is no place to name. */
function workdayCity(location: string | undefined): string | undefined {
  if (!location?.trim() || /^\d+\s+locations?$/i.test(location.trim())) return undefined;
  const part = location.includes(' - ') ? location.split(' - ')[1]! : location;
  return part.split(',')[0]!.trim() || undefined;
}

const WORKDAY_PAGE = 20;

export function workdayBoardOf(slug: string, name: string | undefined): { tenant: string; wd: string; site: string; company: string } {
  const [tenant, wd = 'wd5'] = slug.split('@');
  const [label, site = tenant!] = (name ?? '').split('|');
  return { tenant: tenant!, wd, site, company: label?.trim() || tenant! };
}

function fromWorkday(source: SourceRecord, slug: string, name: string | undefined, json: string, now: Date): RawLead[] {
  const { tenant, wd, site, company } = workdayBoardOf(slug, name);
  const postings = (JSON.parse(json) as { jobPostings?: WorkdayPosting[] }).jobPostings ?? [];
  return postings
    .filter((p) => p.title?.trim() && p.externalPath)
    .map((p) => {
      const title = p.title!.trim();
      const location = p.locationsText?.trim() ?? '';
      const requisition = p.bulletFields?.find((f) => /^R-?\d+$/i.test(f)) ?? p.externalPath!.split('_').pop() ?? '';
      return {
        sourceId: source.id,
        type: 'job',
        externalId: `${boardIdPrefix('workday', slug)}${requisition || p.externalPath}`,
        url: `https://${tenant}.${wd}.myworkdayjobs.com/en-US/${site}${p.externalPath}`,
        title,
        text: text(title, [
          `Company: ${company}`,
          location && `Location: ${location}`,
          requisition && `Requisition: ${requisition}`,
        ], ''),
        author: company,
        city: workdayCity(location),
        isRemote: REMOTE.test(`${title} ${location}`),
        publishedAt: workdayPostedOn(p.postedOn, now),
        raw: { ats: 'workday', board: slug },
      } satisfies RawLead;
    });
}

/** One Workday board page by page, newest first, up to the per-company cap. */
async function pollWorkday(
  source: SourceRecord,
  slug: string,
  name: string | undefined,
  ctx: PollContext,
  perCompany: number,
): Promise<{ leads: RawLead[]; present: Set<string> | undefined }> {
  const { tenant, wd, site } = workdayBoardOf(slug, name);
  const url = `https://${tenant}.${wd}.myworkdayjobs.com/wday/cxs/${tenant}/${site}/jobs`;
  const leads: RawLead[] = [];
  // The CXS listing reports the real total only on the first page; later pages commonly say
  // 0. So the total is taken once (and only ever raised), and the offset advances by the raw
  // page size — fromWorkday drops postings without a title or path, which must not shift it.
  let total: number | undefined;
  let offset = 0;
  while (offset < perCompany && (total === undefined || offset < total)) {
    const json = await postJsonText(ctx, url, { appliedFacets: {}, limit: WORKDAY_PAGE, offset, searchText: '' });
    const page = JSON.parse(json) as { total?: number; jobPostings?: WorkdayPosting[] };
    if (typeof page.total === 'number' && page.total > 0 && (total === undefined || page.total > total)) total = page.total;
    const raw = page.jobPostings?.length ?? 0;
    if (!raw) break;
    leads.push(...fromWorkday(source, slug, name, json, ctx.now()));
    offset += raw;
    if (raw < WORKDAY_PAGE) break;
  }
  // The full board was read only when every posting of the first page's total came through:
  // a read cut by the cap, cut short by an empty page, or with no total at all would look
  // like removals to the ghost-job diff.
  const complete = total !== undefined && offset >= total;
  return { leads, present: complete ? new Set(leads.map((l) => l.externalId!).filter(Boolean)) : undefined };
}

const ENDPOINTS: Record<Exclude<AtsProvider, 'workday'>, (slug: string) => string> = {
  greenhouse: (slug) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`,
  lever: (slug) => `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`,
  ashby: (slug) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`,
  workable: (slug) => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}?details=true`,
  recruitee: (slug) => `https://${encodeURIComponent(slug)}.recruitee.com/api/offers/`,
  // Newest first; the listing pages by 100.
  smartrecruiters: (slug) => `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings?limit=100`,
  pinpoint: (slug) => `https://${encodeURIComponent(slug)}.pinpointhq.com/postings.json`,
  bamboohr: (slug) => `https://${encodeURIComponent(slug)}.bamboohr.com/careers/list`,
  personio: (slug) => `https://${encodeURIComponent(slug)}.jobs.personio.de/xml?language=en`,
  teamtailor: (slug) => `https://${encodeURIComponent(slug)}.teamtailor.com/jobs.json`,
};

/**
 * Big employers' boards are large: OpenAI's Ashby board is about 14 MB of job descriptions,
 * and Ashby has no lighter listing. ATS answers are JSON from known hosts, so they get more room.
 */
const ATS_MAX_BYTES = 40 * 1024 * 1024;

/** Tries per board: a stalled answer usually comes through on a new connection. */
const BOARD_ATTEMPTS = 3;
/** Detail reads in flight at once on one Greenhouse board; the vendor pace still spaces their starts. */
const GREENHOUSE_DETAIL_CONCURRENCY = 4;
const BROKEN_ANSWER = /abort|terminated|timed? ?out|fetch failed|socket|ECONNRESET/i;

/**
 * From Russian networks a foreign answer may freeze after its first 16 KB, on some requests
 * and not others, with curl too: the same board then reads in a second. An HTTP error is
 * the board's real answer and is not retried.
 */
/**
 * Vendor-global pacing and per-company parking, in memory on purpose: a restart
 * re-learns the board set in one cheap pass, and hot state must not outlive a deploy.
 */
const vendorLastCall = new Map<string, number>();
const vendorFails = new Map<string, number>();
const vendorParked = new Map<string, number>();
/** True while the vendor answers: pacing waits only after a good call, a failure storm fails fast. */
const vendorOk = new Map<string, boolean>();
/** Greenhouse light-read cache: `${sourceId}:${slug}` -> job id -> last update timestamp. */
const boardLight = new Map<string, Map<string, string>>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One shared clock per vendor, so sharded sources of one system never burst it. */
async function vendorWait(vendorKey: string, paceMs: number): Promise<void> {
  // Reserve the next slot before sleeping, so calls running in parallel keep their distance.
  const now = Date.now();
  const previous = vendorLastCall.get(vendorKey);
  const at = previous === undefined ? now : Math.max(now, previous + paceMs);
  vendorLastCall.set(vendorKey, at);
  if (at > now) await sleep(at - now);
}

function greenhouseUpdatedAt(job: GreenhouseJob): string {
  if (typeof job.updated_at === 'string') return job.updated_at;
  return job.updated_at?.absolute_time ?? job.first_published ?? '';
}

/**
 * Greenhouse two-phase read: a light listing (ids and dates, `content=false` is ~16×
 * smaller than the full read) and a detail fetch only for jobs whose timestamp changed
 * since the last rotation. After a restart the cache is cold, so only jobs inside the
 * freshness window are read in full, and ingest dedup absorbs the re-sends. A detail that
 * fails is dropped from the cache so the next rotation retries it; a failed listing makes
 * the caller fall back to the full read.
 */
async function greenhouseLight(
  source: SourceRecord,
  slug: string,
  name: string | undefined,
  ctx: PollContext,
  perCompany: number,
  since: string,
  vendorKey: string,
  paceMs: number,
  detailBudget: { remaining: number; endsAt: number },
): Promise<{ leads: RawLead[]; present: Set<string> }> {
  const boardUrl = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}`;
  const jobs = (JSON.parse(await fetchBoard(ctx, `${boardUrl}/jobs?content=false`)) as { jobs?: GreenhouseJob[] })
    .jobs?.filter((j) => j.id && j.title?.trim()) ?? [];
  const prev = boardLight.get(`${source.id}:${slug}`);
  const known = new Map<string, string>();
  const pending: GreenhouseJob[] = [];
  const listedIds = new Set<string>();
  for (const j of jobs) {
    const id = String(j.id);
    listedIds.add(`greenhouse:${slug}:${id}`);
    const updated = greenhouseUpdatedAt(j);
    if (prev?.get(id) === updated) {
      known.set(id, updated);
    } else if (updated >= since) {
      pending.push(j);
    } else {
      known.set(id, updated);
    }
  }
  const changed = pending
    .sort((a, b) => greenhouseUpdatedAt(b).localeCompare(greenhouseUpdatedAt(a)))
    .slice(0, perCompany);
  const leads: RawLead[] = [];
  // A cold cache reads every fresh job of a board: one by one, a big board held a poll for
  // minutes. A few in flight at once, with the shared vendor clock still spacing the starts,
  // and a per-poll cap and wall-clock budget so a huge board cannot hold a tick open.
  const workers = Math.min(changed.length, GREENHOUSE_DETAIL_CONCURRENCY);
  const readDetails = async (worker: number): Promise<void> => {
    for (let index = worker; index < changed.length; index += workers) {
      const j = changed[index]!;
      if (detailBudget.remaining <= 0 || Date.now() >= detailBudget.endsAt) break;
      detailBudget.remaining--;
      try {
        if (vendorOk.get(vendorKey) !== false) await vendorWait(vendorKey, paceMs);
        const detail = JSON.parse(await fetchBoard(ctx, `${boardUrl}/jobs/${j.id}?questions=false`)) as GreenhouseJob;
        leads.push(...fromGreenhouse(source, slug, name, JSON.stringify({ jobs: [detail] })));
        vendorOk.set(vendorKey, true);
        known.set(String(j.id), greenhouseUpdatedAt(j));
      } catch (error) {
        vendorOk.set(vendorKey, false);
        ctx.logger.warn('Greenhouse job detail failed, will retry next rotation', {
          provider: 'greenhouse', slug, id: j.id, error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, (_, worker) => readDetails(worker)));
  boardLight.set(`${source.id}:${slug}`, known);
  return { leads, present: listedIds };
}

async function fetchBoard(ctx: PollContext, url: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchText(ctx, url, { Accept: 'application/json' }, ATS_MAX_BYTES);
    } catch (error) {
      if (attempt >= BOARD_ATTEMPTS || !BROKEN_ANSWER.test(error instanceof Error ? error.message : String(error))) throw error;
    }
  }
}

const PARSERS: Record<Exclude<AtsProvider, 'workday'>, (source: SourceRecord, slug: string, name: string | undefined, json: string) => RawLead[]> = {
  greenhouse: fromGreenhouse,
  lever: fromLever,
  ashby: fromAshby,
  workable: fromWorkable,
  recruitee: fromRecruitee,
  smartrecruiters: fromSmartRecruiters,
  pinpoint: fromPinpoint,
  bamboohr: fromBambooHr,
  personio: fromPersonio,
  teamtailor: fromTeamtailor,
};

/**
 * Board diff (plan 021B): the store already holds every job this board ever gave us, so it
 * is the snapshot — no separate history to grow unbounded, and it survives a restart. A job
 * the board no longer lists is soft-closed (kept for dedup, never deleted); a job that comes
 * back is reopened, but only when the board itself closed it — a moderator's or model's
 * decision is never undone. Only a complete (untruncated) board read is diffed: a capped
 * list would look like removals. The age window is wider than the feed's so a job that ages
 * out of the flow is closed here rather than lingering active.
 */
export interface BoardDiffSummary {
  closed: number;
  reopened: number;
}

/**
 * The externalId prefix every job of one board carries — derived exactly as the parsers
 * build the ids. Workday ids name the tenant without its "@wdN" host, so its prefix does too.
 */
export function boardIdPrefix(provider: AtsProvider, slug: string): string {
  if (provider === 'workday') return `workday:${workdayBoardOf(slug, undefined).tenant}:`;
  return `${provider}:${slug}:`;
}

const DIFF_WINDOW_MULT = 2;
const DIFF_MAX_LEADS = 5000;

export async function diffBoard(
  store: Store,
  source: SourceRecord,
  provider: AtsProvider,
  slug: string,
  presentExternalIds: Set<string>,
  maxAgeDays: number,
  now: Date,
): Promise<BoardDiffSummary> {
  const summary: BoardDiffSummary = { closed: 0, reopened: 0 };
  if (!store.listBoardLeads || !store.updateLeadState) return summary;
  const prefix = boardIdPrefix(provider, slug);
  const createdAfter = new Date(now.getTime() - maxAgeDays * DIFF_WINDOW_MULT * 86_400_000).toISOString();
  const stored = await store.listBoardLeads({ sourceId: source.id, externalIdPrefix: prefix, createdAfter, limit: DIFF_MAX_LEADS });
  for (const lead of stored) {
    if (!lead.externalId) continue;
    const present = presentExternalIds.has(lead.externalId);
    if (!present && lead.state === 'active') {
      await store.setLeadDecision(lead.id, { state: 'closed', decidedBy: 'source', reason: 'removed from the board' });
      await store.updateLeadState(lead.id, 'closed');
      summary.closed++;
    } else if (present && lead.state === 'closed') {
      const decision = await store.getLeadDecision(lead.id);
      if (decision?.decidedBy === 'source') {
        await store.setLeadDecision(lead.id, null);
        await store.updateLeadState(lead.id, 'active');
        summary.reopened++;
      }
    }
  }
  return summary;
}

export const atsSource: SourceAdapter = {
  kind: 'ats',
  access: 'official',
  description:
    'Карьерные страницы компаний через публичные API систем найма (Greenhouse, Lever, Ashby, Workable, Recruitee, SmartRecruiters): компании публикуют их для всех, без ключа.',
  defaultPollIntervalSec: 3600, // the company rotation re-reads boards that rarely change
  risks: [
    'Список компаний ведётся вручную: компания, сменившая систему найма, перестаёт отдавать вакансии',
    'На доске компании все открытые вакансии, в том числе не IT и давно опубликованные',
  ],

  async poll(source: SourceRecord, ctx: PollContext): Promise<RawLead[]> {
    const provider = String(source.config.provider ?? '') as AtsProvider;
    if (!PROVIDERS.includes(provider)) throw new Error(`ATS source requires config.provider: ${PROVIDERS.join(', ')}`);
    const companies = companiesOf(source);
    if (!companies.length) throw new Error('ATS source requires config.companies');
    const perPoll = Math.max(1, Math.min(Number(source.config.perPoll ?? 5), 20));
    const perCompany = Math.max(1, Math.min(Number(source.config.perCompany ?? 100), 500));
    // Boards list every open job, years-old ones too: only fresh postings make the flow.
    const maxAgeDays = Math.max(1, Number(source.config.maxAgeDays ?? 30));
    const since = new Date(ctx.now().getTime() - maxAgeDays * 86_400_000).toISOString();

    // Through a slow proxy a large board needs longer than a page does: config.timeoutMs.
    const timeoutMs = Math.min(Math.max(1000, Number(source.config.timeoutMs) || ctx.timeoutMs), 120_000);
    const boardCtx = { ...ctx, timeoutMs };

    const configuredCap = Number(source.config.detailCap ?? 200);
    const detailCap = Number.isFinite(configuredCap) ? Math.max(0, Math.min(Math.floor(configuredCap), 1000)) : 200;
    const configuredBudget = Number(source.config.detailBudgetMs ?? 90_000);
    const detailBudgetMs = Number.isFinite(configuredBudget) ? Math.max(0, Math.min(Math.floor(configuredBudget), 600_000)) : 90_000;
    const detailBudget = { remaining: detailCap, endsAt: Date.now() + detailBudgetMs };

    const leads: RawLead[] = [];
    const hour = Math.floor(ctx.now().getTime() / 3_600_000);
    // Ghost-job detection (plan 021B): diff each fully-read board against the store.
    const ghostCheck = ctx.store && ctx.ghostCheck !== false && source.config.ghostCheck !== false;
    // One pace per vendor, not per source: sharded sources of one system share it, so a
    // burst of shards never trips the vendor's rate limits.
    const paceMs = Math.max(0, Math.min(Number(source.config.vendorPaceMs ?? 500), 5_000));
    const vendorKey = `ats:${provider}`;
    // Two boards whose ids share a prefix (one Workday tenant on two sites) cannot be told
    // apart by the diff: each would close the other's jobs, so neither is diffed.
    const prefixCount = new Map<string, number>();
    for (const c of companies) prefixCount.set(boardIdPrefix(provider, c.slug), (prefixCount.get(boardIdPrefix(provider, c.slug)) ?? 0) + 1);
    for (const { slug, name } of nextBatch(source.id, companies, perPoll, hour * perPoll)) {
      const parkKey = `${provider}:${slug}`;
      const parkedUntil = vendorParked.get(parkKey);
      if (parkedUntil !== undefined && parkedUntil > Date.now()) continue;
      if (vendorOk.get(vendorKey) !== false) await vendorWait(vendorKey, paceMs);
      try {
        // Greenhouse reads light by default: the full read is ~16× the bytes, and the store
        // does not need the text of a job it already has (config.lightPoll: false opts out).
        let parsed: RawLead[];
        let present: Set<string> | undefined;
        if (provider === 'workday') {
          const read = await pollWorkday(source, slug, name, boardCtx, perCompany);
          parsed = read.leads;
          present = read.present;
        } else if (provider === 'greenhouse' && source.config.lightPoll !== false) {
          const read = await greenhouseLight(source, slug, name, boardCtx, perCompany, since, vendorKey, paceMs, detailBudget);
          parsed = read.leads;
          present = read.present;
        } else {
          const json = await fetchBoard(boardCtx, ENDPOINTS[provider](slug));
          parsed = PARSERS[provider](source, slug, name, json);
        }
        if (present === undefined && ghostCheck && parsed.length < perCompany) {
          // A complete read: every job the board lists right now, before the freshness cut.
          present = new Set(parsed.map((lead) => lead.externalId).filter((id): id is string => Boolean(id)));
        }
        if (ghostCheck && present && prefixCount.get(boardIdPrefix(provider, slug)) === 1) {
          const diff = await diffBoard(ctx.store!, source, provider, slug, present, maxAgeDays, ctx.now());
          if (diff.closed || diff.reopened) ctx.logger.info('ATS board diff', { provider, slug, ...diff });
        }
        const found = parsed
          .filter((lead) => !lead.publishedAt || new Date(lead.publishedAt).toISOString() >= since)
          .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
          .slice(0, perCompany);
        leads.push(...found);
        vendorOk.set(vendorKey, true);
        vendorFails.delete(parkKey);
      } catch (error) {
        vendorOk.set(vendorKey, false);
        // One company that left the system must not stop the others. A board that failed
        // three rotations in a row parks for a day: dead links must not cost fetches forever.
        const fails = (vendorFails.get(parkKey) ?? 0) + 1;
        vendorFails.set(parkKey, fails);
        const parked = fails >= 3;
        if (parked) {
          vendorParked.set(parkKey, Date.now() + 24 * 3_600_000);
          vendorFails.delete(parkKey);
        }
        ctx.logger.warn('ATS board failed', { provider, slug, parked, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return leads;
  },
};
