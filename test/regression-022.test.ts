import { describe, expect, it } from 'vitest';
import { RUB_PER } from '../src/core/fx.ts';
import {
  detectCurrency,
  extractAnchoredSalary,
  normalizeMoneyText,
  normalizeSalary,
  YEARLY_SALARY_FLOOR_USD,
} from '../src/core/salary.ts';
import { detectPostLang } from '../src/core/text.ts';
import { scopeOf } from '../src/research/derive.ts';

const eurMonthly = (amount: number) => Math.round((amount * RUB_PER.EUR!) / RUB_PER.USD! / 12);
const rubMonthly = (amount: number) => Math.round(amount / RUB_PER.USD!);

/** Cyrillic filler of `cyr` letters against Latin filler of `lat` letters: exact ratios for threshold checks. */
const mix = (cyr: number, lat: number) => `${'а'.repeat(cyr)} ${'b'.repeat(lat)}`;

describe('yearly pay: the numbers wave 0 promises', () => {
  it('keeps a quoted yearly figure out of the monthly column of the plan', () => {
    // The plan names these four strings; each one has to say «yearly» and land on a twelfth.
    const allianz = normalizeSalary({ rawSalary: '34000–44000 EUR per year', type: 'job' });
    expect(allianz.paymentPeriod).toBe('yearly');
    expect(allianz.normalizedUsdMin).toBe(eurMonthly(34000));
    expect(allianz.normalizedUsdMax).toBe(eurMonthly(44000));

    const spanish = normalizeSalary({ rawSalary: '45 000 € brutos anuales', type: 'job' });
    expect(spanish.paymentPeriod).toBe('yearly');
    expect(spanish.normalizedUsdMax).toBe(eurMonthly(45000));

    const dollars = normalizeSalary({ rawSalary: '$102,100 - $202,200 per year', type: 'job' });
    expect(dollars.paymentPeriod).toBe('yearly');
    expect(dollars.normalizedUsdMin).toBe(Math.round(102100 / 12));
    expect(dollars.normalizedUsdMax).toBe(Math.round(202200 / 12));
  });

  it('reads €30.000 as a yearly European figure, not as 30 000 a month', () => {
    const eur = normalizeSalary({ rawSalary: '€30.000', type: 'job' });
    expect(eur.currency).toBe('EUR');
    expect(eur.paymentPeriod).toBe('yearly');
    expect(eur.normalizedUsdMax).toBe(eurMonthly(30000));
  });

  it('never divides roubles and never turns a rouble figure into a yearly one', () => {
    const fromText = normalizeSalary({ text: 'Зарплата от 150 000 до 200 000 руб.', type: 'job' });
    expect(fromText.paymentPeriod).toBe('monthly');
    expect(fromText.normalizedUsdMin).toBe(rubMonthly(150000));
    expect(fromText.normalizedUsdMax).toBe(rubMonthly(200000));

    // A rouble post that names a year still pays by the month on Russian boards.
    const named = normalizeSalary({ rawSalary: '200 000 ₽ в год', type: 'job' });
    expect(named.paymentPeriod).toBe('monthly');
    expect(named.normalizedUsdMax).toBe(rubMonthly(200000));
  });

  it('keeps a gig a total, never a yearly salary', () => {
    const gig = normalizeSalary({ budget: 200000, currency: 'RUB', text: '200 000 руб. за проект', type: 'gig' });
    expect(gig.paymentPeriod).toBe('fixed');
    expect(gig.normalizedUsdMin).toBe(rubMonthly(200000));

    // Even when the order names a year, its budget stays a total and is not divided by twelve.
    const byYear = normalizeSalary({ text: 'Проект на 12 месяцев, 50000 EUR за год', type: 'gig' });
    expect(byYear.paymentPeriod).toBe('fixed');
    expect(byYear.normalizedUsdMax).toBe(Math.round((50000 * RUB_PER.EUR!) / RUB_PER.USD!));
  });
  it('leaves a monthly figure monthly, including one that sits next to a year of service', () => {
    for (const text of ['Join us for a year', 'Full time, 1 año de contrato', 'More than 3 years of experience', 'annual leave 20 days']) {
      expect(normalizeSalary({ rawSalary: '€4000 per month', text, type: 'job' }), text).toMatchObject({
        paymentPeriod: 'monthly',
        normalizedUsdMax: Math.round((4000 * RUB_PER.EUR!) / RUB_PER.USD!),
      });
    }
  });

  it('divides a yearly sum that was only inferred from its size, and survives a range above the ceiling', () => {
    // €30.000 without the «per year» words is still above the floor: it is a year, not a month.
    expect(normalizeSalary({ rawSalary: '€26000-27000 per year', type: 'job' }).paymentPeriod).toBe('yearly');

    const huge = normalizeSalary({ rawSalary: '$500,000 - $600,000 per year', type: 'job' });
    expect(huge.paymentPeriod).toBe('yearly');
    expect(huge.normalizedUsdMax).toBe(Math.round(600000 / 12));
    // A monthly pay nobody reaches is flagged, not silently divided twice.
    expect(huge.implausible).toBe(true);
    expect(YEARLY_SALARY_FLOOR_USD).toBe(25_000);
  });

  it('says «yearly» on a six-figure annual sum above the monthly ceiling, not «monthly» twice divided', () => {
    // After the division `period` is no longer «monthly», so the display rule in ui.ts and the
    // digest do not add a second «a month», and the fee never reads as a monthly salary.
    const sixFigures = normalizeSalary({ rawSalary: '$102,100 - $202,200 per year', type: 'job' });
    expect(sixFigures.paymentPeriod).toBe('yearly');
    expect(sixFigures.implausible).toBeUndefined();
    expect(sixFigures.normalizedUsdMax!).toBeLessThanOrEqual(35_000);
  });
});

describe('money text: European dots and the ,NN cap near line 96', () => {
  it('reads a dot group on both sides of a currency sign', () => {
    expect(normalizeMoneyText('€3.202')).toBe('€3 202');
    expect(normalizeMoneyText('€ 1.500')).toBe('€ 1 500');
    expect(normalizeMoneyText('€  1.500')).toBe('€  1 500');
    // The sign used to be required at the start of the text only after a space: a leading
    // currency on a line with «₽» keeps working, and so does the trailing unit.
    expect(normalizeMoneyText('150.000 ₽')).toBe('150 000 ₽');
    expect(normalizeMoneyText('150.000 руб')).toBe('150 000 руб');
    expect(normalizeMoneyText('1.234.567,89 ₽')).toBe('1 234 567 ₽');
  });

  it('keeps a decimal dot of a version number and a year', () => {
    expect(normalizeMoneyText('3.2026')).toBe('3.2026');
    expect(normalizeMoneyText('версия 3.2026')).toBe('версия 3.2026');
    expect(normalizeMoneyText('2.000 картин')).toBe('2.000 картин');
  });

  it('keeps the cents of €1.500,50 and drops the rest of the fraction', () => {
    expect(normalizeMoneyText('€1.500,50')).toBe('€1 500');
    expect(normalizeMoneyText('€1.500,00')).toBe('€1 500');
    expect(normalizeMoneyText('€ 30.000 за месяц')).toBe('€ 30 000 за месяц');
    expect(extractAnchoredSalary('€ 30.000 за месяц')).toEqual({ min: 30000, max: 30000 });
  });

  it('reads a comma-grouped dollar figure and its cents', () => {
    expect(normalizeMoneyText('1,500.50 USD')).toBe('1,500 USD');
    expect(extractAnchoredSalary('1,500.50 USD')).toEqual({ min: 1500, max: 1500 });
    expect(normalizeMoneyText('$1,234.56')).toBe('$1,234');
  });

  it('does not glue a thousands group to a longer fraction', () => {
    // A group followed by three or more digits is not cents: the amount must not become
    // 30 000 123 by concatenation, and must not lose its magnitude either.
    expect(extractAnchoredSalary('€30.000 за проект').min).toBe(30000);
    expect(extractAnchoredSalary('€1.500 за час').min).toBe(1500);
  });

  it('keeps a currency word glued to a dot group in lower case', () => {
    expect(normalizeMoneyText('150.000 eur')).toBe('150 000 eur');
    expect(normalizeMoneyText('1.500 zł')).toBe('1 500 zł');
    expect(normalizeMoneyText('1.500 тенге')).toBe('1 500 тенге');
  });
});

describe('the yearly statement words that are not about the amount', () => {
  it('does not read a bare «anual» line as a yearly salary', () => {
    // «anual» alone (a contract word, a form field) must not divide a monthly sum by twelve.
    // While it does, a €1.200-per-month post is reported as €1.200 a year, €111 a month.
    const monthly = normalizeSalary({ rawSalary: '€1.200 per month', text: 'pago anual', type: 'job' });
    expect(monthly.paymentPeriod).toBe('monthly');
    expect(monthly.normalizedUsdMax).toBe(Math.round((1200 * RUB_PER.EUR!) / RUB_PER.USD!));
  });

  it('reads the yearly words that name the pay itself', () => {
    for (const [raw, expected] of [
      ['40.000 € par an', 40000],
      ['45.000 € brutto/Jahr', 45000],
      ['€45k p.a.', 45000],
    ] as Array<[string, number]>) {
      expect(normalizeSalary({ rawSalary: raw, type: 'job' }), raw).toMatchObject({
        paymentPeriod: 'yearly',
        normalizedUsdMax: eurMonthly(expected),
      });
    }
  });
});

describe('post language against scopeOf', () => {
  it('agrees with scopeOf on the Cyrillic threshold for both sides of the boundary', () => {
    // Exactly a quarter, a little under it, and none at all: the same answer on both sides.
    for (const [cyr, lat] of [[25, 75], [24, 76], [40, 60], [1, 99], [0, 40]] as Array<[number, number]>) {
      const sample = mix(cyr, lat);
      const lang = detectPostLang('', sample);
      const scope = scopeOf('', sample);
      expect((lang === 'ru') === (scope === 'ru'), `${cyr}/${lat}: ${lang} vs ${scope}`).toBe(true);
      expect(lang, `${cyr}/${lat}`).toBe(cyr / (cyr + lat) >= 0.25 ? 'ru' : 'en');
    }
  });

  it('returns other only for a post that is neither Cyrillic nor Latin', () => {
    expect(detectPostLang('', '')).toBe('other');
    expect(detectPostLang('', '123 456 789 🚀🔥')).toBe('other');
    expect(detectPostLang('', 'Οι θέσεις νοσοκόμα')).toBe('other');
    expect(detectPostLang('', '我们需要一名后端工程师')).toBe('other');
    // Every Latin script, whatever the language, is en: the rule is a script rule, as in scopeOf.
    expect(detectPostLang('Senior PHP Entwickler', 'Wir suchen einen erfahrenen Entwickler in München')).toBe('en');
  });

  it('does not let the adapter label of a foreign company decide the language', () => {
    // «Компания: Яндекс» on an English body is an English post: the label is stripped first.
    const body = 'We are hiring a senior backend engineer to build our payments platform';
    expect(detectPostLang('Компания: Яндекс', body)).toBe('en');
    expect(scopeOf('Компания: Яндекс', body)).toBe('intl');
    expect(detectPostLang('Company: Booking.com', body)).toBe('en');
    // A Cyrillic title that is not a feed label weighs in, as in scopeOf, but the tag measures
    // the whole post as one sample: a short Cyrillic title over a long English body stays en.
    // Whether that is the right call for a Russian board with an English description is a
    // question for wave 1, when the language measure is compared with the source; the feed and
    // /research answer it the same way, which is the point of one shared rule.
    expect(detectPostLang('Ищем сиделку', body)).toBe('en');
    expect(scopeOf('Ищем сиделку', body)).toBe('intl');
    expect(detectPostLang('Ищем сиделку', 'Нужна сиделка для пожилой женщины, Москва, график 5/2')).toBe('ru');
  });

  it('weighs a mixed title and body as one sample, like scopeOf', () => {
    const title = 'Senior Python Developer — ищем в Москве';
    const body = 'Ищем Senior Python Developer в Москве, удалёнка';
    expect(detectPostLang(title, body)).toBe('ru');
    expect(scopeOf(title, body)).toBe('ru');
  });
});

describe('currency detection used by the yearly rule', () => {
  it('reads the currency of the strings the plan names', () => {
    expect(detectCurrency('34000–44000 EUR per year')).toBe('EUR');
    expect(detectCurrency('€30.000')).toBe('EUR');
    expect(detectCurrency('45 000 € brutos anuales')).toBe('EUR');
    expect(detectCurrency('$102,100 - $202,200 per year')).toBe('USD');
    expect(detectCurrency('45.000 € brutto/Jahr')).toBe('EUR');
  });
});
