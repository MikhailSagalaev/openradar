/**
 * Per-lead OpenGraph images.
 *
 * The image is generated from the same public fields the feed shows: no text body,
 * no contacts, no private lead state. Satori renders JSX-like nodes to SVG without
 * a browser; resvg turns that SVG into a 1200x630 PNG. Both run locally, so testing
 * this module never makes a network request.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import { salaryLooksWrong } from '../core/salary-sanity.ts';
import type { Lead } from '../core/types.ts';
import type { SupportedLang } from './i18n.ts';

const FONT_DIR = path.resolve(process.cwd(), 'assets/fonts');
const CACHE_LIMIT = 256;
const cache = new Map<string, Uint8Array>();

type Node = { type: string; props: Record<string, unknown> };

const el = (type: string, style: Record<string, unknown>, children: unknown): Node => ({
  type,
  props: { style, children },
});

function fontFile(name: string): Buffer {
  return fs.readFileSync(path.join(FONT_DIR, name));
}

function fonts(): Array<{ name: string; data: Buffer; weight: 400 | 700; style: 'normal' }> {
  // Satori does not fall back between fonts for a single text run: the Latin and
  // Cyrillic subsets are merged at build time so both scripts live in one face.
  return [
    { name: 'Inter', data: fontFile('inter-400.woff'), weight: 400, style: 'normal' },
    { name: 'Inter', data: fontFile('inter-700.woff'), weight: 700, style: 'normal' },
  ];
}

function cardTitle(lead: Lead): string {
  return (lead.title || '').replace(/[\u2800]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 86) || 'Без заголовка';
}

function money(lead: Lead, lang: SupportedLang): string | undefined {
  if (salaryLooksWrong(lead)) return undefined;
  if (typeof lead.budget === 'number' && lead.budget > 0) {
    const amount = new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'ru-RU').format(Math.round(lead.budget));
    return `${amount} ${lead.currency || 'RUB'}`;
  }
  return lead.rawSalary?.slice(0, 40) || undefined;
}

/** A content hash: Meta caches by URL, so a changed card needs a new URL. */
export function leadOgVersion(lead: Lead, lang: SupportedLang, closed = false): string {
  return createHash('sha256')
    .update(JSON.stringify([
      lead.id, lead.title, lead.company, lead.city, lead.budget, lead.currency,
      lead.rawSalary, lead.type, lead.isRemote, lead.state, closed, lang,
    ]))
    .digest('hex')
    .slice(0, 8);
}

export function leadOgImagePath(lead: Lead, lang: SupportedLang, closed = false): string {
  return `/og/leads/${encodeURIComponent(lead.id)}.png?v=${leadOgVersion(lead, lang, closed)}`;
}

export function leadOgImageAlt(lead: Lead, lang: SupportedLang): string {
  const place = lead.city || (lead.isRemote ? (lang === 'en' ? 'Remote' : 'Удалённо') : '');
  const pay = money(lead, lang);
  return [cardTitle(lead), place, pay].filter(Boolean).join(' · ');
}

const COLORS = {
  bg: '#0b1020',
  panel: '#141c33',
  accent: '#6ee7ff',
  text: '#ffffff',
  muted: '#a9b6d3',
  line: '#2b3b5c',
};

function chip(label: string, accent = false): Node {
  return el('div', {
    display: 'flex',
    alignItems: 'center',
    padding: '10px 20px',
    borderRadius: 999,
    border: `1px solid ${accent ? COLORS.accent : COLORS.line}`,
    color: accent ? COLORS.accent : COLORS.muted,
    fontSize: 25,
    fontWeight: 400,
    lineHeight: 1.2,
  }, label);
}

export async function renderLeadOgPng(lead: Lead, lang: SupportedLang = 'ru', closed = false): Promise<Uint8Array> {
  const key = `${leadOgVersion(lead, lang, closed)}:${lang}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const title = cardTitle(lead);
  const pay = money(lead, lang);
  const place = lead.city || (lead.isRemote ? (lang === 'en' ? 'Remote' : 'Удалённо') : undefined);
  const kicker = lang === 'en'
    ? (lead.type === 'job' ? 'VACANCY' : 'FREELANCE ORDER')
    : (lead.type === 'job' ? 'ВАКАНСИЯ' : 'ЗАКАЗ');
  const closedLabel = lang === 'en' ? 'Role closed — see similar' : 'Публикация закрыта — похожие';

  const tree: Node = el('div', {
    width: 1200, height: 630, display: 'flex', backgroundColor: COLORS.bg, color: COLORS.text,
    fontFamily: 'Inter',
  }, [
    el('div', {
      width: 1072, height: 518, marginLeft: 64, marginTop: 56,
      display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
    }, [
      el('div', {
        width: 1072, height: 42, display: 'flex', alignItems: 'center',
        justifyContent: 'space-between', borderBottom: `1px solid ${COLORS.line}`,
      }, [
        el('div', { display: 'flex', fontSize: 28, fontWeight: 700, color: COLORS.text }, 'openradar'),
        el('div', { display: 'flex', fontSize: 20, fontWeight: 700, color: COLORS.accent }, kicker),
      ]),
      el('div', {
        width: 1072, display: 'flex', flexDirection: 'column', backgroundColor: COLORS.panel,
        borderRadius: 18, padding: '26px 30px',
      }, [
        el('div', { display: 'flex', fontSize: 52, fontWeight: 700, lineHeight: 1.15, maxHeight: 152, overflow: 'hidden' }, title),
        ...(lead.company
          ? [el('div', { display: 'flex', fontSize: 26, fontWeight: 400, lineHeight: 1.3, color: COLORS.muted, marginTop: 12 },
            lead.company.slice(0, 90))]
          : []),
      ]),
      el('div', { width: 1072, display: 'flex', flexDirection: 'column' }, [
        el('div', { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }, [
          ...(place ? [chip(place)] : []),
          ...(pay ? [chip(pay, true)] : []),
          ...(lead.isRemote ? [chip(lang === 'en' ? 'Remote' : 'Удалённо')] : []),
          ...(closed ? [chip(closedLabel)] : []),
        ]),
        el('div', {
          width: 1072, display: 'flex', alignItems: 'flex-end',
          marginTop: 18, paddingTop: 14, borderTop: `1px solid ${COLORS.line}`,
          fontSize: 18, color: COLORS.muted,
        }, `openradar.fun · ${lang === 'en' ? 'Jobs and gigs in one open feed' : 'Заказы и вакансии в одной ленте'}`),
      ]),
    ]),
  ]);

  const svg = await satori(tree as Parameters<typeof satori>[0], {
    width: 1200,
    height: 630,
    fonts: fonts(),
  });
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng();
  const bytes = new Uint8Array(png);
  if (cache.size >= CACHE_LIMIT) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, bytes);
  return bytes;
}
