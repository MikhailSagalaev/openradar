/**
 * schema.org Demand for a freelance order (a `gig` lead).
 *
 * A job has JobPosting, but an order is a client looking for a contractor: Google's rich
 * results ignore it, while AI answer engines and schema consumers use it to say what is
 * wanted, for how much and where. Only fields the post actually carries go in — the same
 * discipline as jobposting.ts: a placeholder budget is worse than no budget.
 */
import type { Lead } from '../core/types.ts';

export interface GigDemandOptions {
  /** Public site root; the card's own URL is derived from it. */
  baseUrl?: string;
  /** Localised title, when the card shows one. */
  title?: string;
  /** ISO instant the page was measured, for reproducibility in tests. */
  now?: number;
}

const PLACEHOLDER_CITY = /^(?:online|онлайн|remote|удал[её]нн?(?:о|ая)?|удаленка|anywhere|worldwide|global|не\s*указан(?:о|а)?|n\/?a|—|–|-)$/i;

/** A city field that only says «remotely»: the order is open everywhere, not in a place. */
const REMOTE_MARKER = /^(?:online|онлайн|remote|удал[её]нн?(?:о|ая|ый)?|удаленка|удалёнка|anywhere|worldwide|global)$/i;

function cleanText(value: string | undefined, max: number): string | undefined {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!text || text.length < 8) return undefined;
  return text.slice(0, max);
}

export function buildGigDemand(lead: Lead, options: GigDemandOptions = {}): Record<string, unknown> | undefined {
  if ((lead.type ?? 'gig') !== 'gig') return undefined;
  const title = cleanText(options.title ?? lead.title, 160);
  if (!title) return undefined;

  const base = options.baseUrl?.replace(/\/$/, '');
  const url = base ? `${base}/leads/${lead.id}` : undefined;
  const demand: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Demand',
    name: title,
    itemOffered: { '@type': 'Service', name: title },
  };

  const description = cleanText(lead.text, 300);
  if (description) demand.description = description;
  if (url) demand.url = url;
  demand.identifier = lead.id;
  demand.availabilityStarts = lead.publishedAt ?? lead.createdAt;

  if (typeof lead.budget === 'number' && lead.budget > 0 && lead.currency) {
    demand.priceSpecification = {
      '@type': 'PriceSpecification',
      price: lead.budget,
      priceCurrency: lead.currency.toUpperCase(),
    };
  }

  const city = lead.city?.trim();
  // A city field reading «онлайн» / «remote» is a remote marker, not a place name: the order
  // is open everywhere, and naming it as a city would be a false location.
  if (city && REMOTE_MARKER.test(city)) {
    demand.eligibleRegion = { '@type': 'Place', name: 'Worldwide' };
  } else if (city && !PLACEHOLDER_CITY.test(city)) {
    demand.eligibleRegion = { '@type': 'Place', name: city.slice(0, 80) };
  } else if (lead.isRemote || lead.workplaceType === 'remote') {
    demand.eligibleRegion = { '@type': 'Place', name: 'Worldwide' };
  }

  return demand;
}
