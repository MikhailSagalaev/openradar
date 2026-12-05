import { describe, expect, it } from 'vitest';
import { normalizeSalary } from '../src/core/salary.ts';
import { canonicalizeUrl } from '../src/core/url.ts';
import { rulesFor } from '../src/net/robots.ts';

describe('salary: an hourly rate below the monthly floor', () => {
  it('keeps a $50/hour rate instead of dropping it', () => {
    const pay = normalizeSalary({ rawSalary: '$50/hour', type: 'gig' });
    expect(pay.paymentPeriod).toBe('hourly');
    expect(pay.normalizedUsdMin).toBe(50);
  });

  it('reads the amount of «80 USD per hour»', () => {
    const pay = normalizeSalary({ text: 'Rate: 80 USD per hour', type: 'job' });
    expect(pay.paymentPeriod).toBe('hourly');
    expect(pay.normalizedUsdMin).toBe(80);
  });

  it('reads ruble hourly pay', () => {
    const pay = normalizeSalary({ text: 'Оплата 1 200 ₽/час', type: 'gig' });
    expect(pay.paymentPeriod).toBe('hourly');
    expect(pay.normalizedUsdMin).toBeGreaterThan(0);
  });
});

describe('url canonicalization: scheme and default port', () => {
  it('hashes http and https of one page to the same key', () => {
    expect(canonicalizeUrl('http://example.com/a/')).toBe('https://example.com/a');
  });

  it('drops the default HTTPS port', () => {
    expect(canonicalizeUrl('https://example.com:443/a')).toBe('https://example.com/a');
  });
});

describe('robots: a group named with a version still applies', () => {
  it('matches by product token, not the whole User-agent value', () => {
    const rules = rulesFor('User-agent: RadarBot/1.0\nDisallow: /private\n', 'RadarBot/2.0 (+https://example.com)');
    expect(rules.map((rule) => rule.path)).toEqual(['/private']);
  });
});
