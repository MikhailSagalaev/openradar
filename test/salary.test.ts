import { describe, expect, it } from 'vitest';
import { RUB_PER } from '../src/core/fx.ts';
import {
  detectCurrency,
  detectPaymentPeriod,
  extractAnchoredSalary,
  normalizeMoneyText,
  normalizeSalary,
  parseSalaryRange,
} from '../src/core/salary.ts';

describe('salary & currency normalization', () => {
  it('detects period correctly from job/gig context and keywords', () => {
    expect(detectPaymentPeriod('Ставка 2 500 руб/час на разработку')).toBe('hourly');
    expect(detectPaymentPeriod('Фиксированная оплата за проект 100 000 руб')).toBe('fixed');
    expect(detectPaymentPeriod('Оклад 250 000 в месяц')).toBe('monthly');
    expect(detectPaymentPeriod('Разработка сайта', 'gig')).toBe('fixed');
    expect(detectPaymentPeriod('Senior Java Developer', 'job')).toBe('monthly');
    // A monthly period beats ambiguous "fixed" boilerplate in a vacancy.
    expect(detectPaymentPeriod('Оплата 2 раза в месяц, фикс+KPI', 'job')).toBe('monthly');
    expect(detectPaymentPeriod('месячного дохода: от 70 000 ₽, работа под ключ', 'job')).toBe('monthly');
    expect(detectPaymentPeriod('Фиксированная оплата за проект 100 000 руб', 'gig')).toBe('fixed');
  });

  it('detects currencies accurately', () => {
    expect(detectCurrency('Зарплата $3500')).toBe('USD');
    expect(detectCurrency('Оплата 2500 EUR')).toBe('EUR');
    expect(detectCurrency('Вилка 800 000 тенге')).toBe('KZT');
    expect(detectCurrency('5000 BYN')).toBe('BYN');
    // Words that only contain a currency name are not money.
    expect(detectCurrency('Таргетолог: продвижение медицинских вебинаров в Европе, бюджет 35 000')).toBe('RUB');
    expect(detectCurrency('Курс в IT Academy, оплата 108 000')).toBe('RUB');
    expect(detectCurrency('Аудит рекламного кабинета, audience research, 20 000')).toBe('RUB');
    expect(detectCurrency('Офис во Франкфурте, 90 000 руб.')).toBe('RUB');
    expect(detectCurrency('Зарплата 120 000 руб. Без опыта')).toBe('RUB');
    expect(detectCurrency('Оплата 1500 евро в месяц')).toBe('EUR');
    expect(detectCurrency('2000 бел. руб.')).toBe('BYN');
    expect(detectCurrency('C$ 90,000 per year')).toBe('CAD');
    expect(detectCurrency('Salary 120000 CAD')).toBe('CAD');
    expect(detectCurrency('CA$120,000')).toBe('CAD');
    expect(detectCurrency('Оплата $500')).toBe('USD');
    expect(detectCurrency('150 000 рублей')).toBe('RUB');
  });

  it('parses salary ranges', () => {
    expect(parseSalaryRange('от 150 000 до 250 000 руб.')).toEqual({ min: 150000, max: 250000 });
    expect(parseSalaryRange('3000 - 5000 USD')).toEqual({ min: 3000, max: 5000 });
    expect(parseSalaryRange('$259,300 - $350,800 USD')).toEqual({ min: 259300, max: 350800 });
    expect(parseSalaryRange('$350,800')).toEqual({ min: 350800, max: 350800 });
    expect(parseSalaryRange('от 200 000 руб')).toEqual({ min: 200000 });
  });

  it('normalizes salary to canonical USD amounts', () => {
    const res = normalizeSalary({
      rawSalary: 'от 184 000 до 276 000 руб.',
      currency: 'RUB',
      type: 'job',
    });
    expect(res.paymentPeriod).toBe('monthly');
    expect(res.normalizedUsdMin).toBe(Math.round(184000 / RUB_PER.USD!));
    expect(res.normalizedUsdMax).toBe(Math.round(276000 / RUB_PER.USD!));
  });

  it('handles foreign currencies in USD calculation', () => {
    const res = normalizeSalary({
      rawSalary: '$3000 - $4000',
      type: 'job',
    });
    expect(res.currency).toBe('USD');
    expect(res.normalizedUsdMin).toBe(3000);
    expect(res.normalizedUsdMax).toBe(4000);
  });

  it('reads yearly pay of international boards as a monthly figure', () => {
    expect(normalizeSalary({ rawSalary: '$120,000 - $180,000', type: 'job' }).normalizedUsdMax).toBe(15000);
    expect(normalizeSalary({ rawSalary: '$259,300 - $350,800 USD', type: 'job' })).toMatchObject({
      currency: 'USD',
      normalizedUsdMin: 21608,
      normalizedUsdMax: 29233,
    });
    expect(normalizeSalary({ budget: 90000, currency: 'USD', text: 'Salary: 90000 USD per year', type: 'job' }).normalizedUsdMax).toBe(7500);
    // A gig budget is a total, never a yearly salary.
    expect(normalizeSalary({ budget: 30000, currency: 'USD', type: 'gig' }).normalizedUsdMax).toBe(30000);
  });

  it('says the period of yearly pay instead of calling it monthly', () => {
    // Allianz on the live feed: 34000–44000 EUR per year came out as 44 000 a month.
    const allianz = normalizeSalary({ rawSalary: '34000–44000 EUR per year', budget: 44000, currency: 'EUR', type: 'job' });
    expect(allianz.currency).toBe('EUR');
    expect(allianz.paymentPeriod).toBe('yearly');
    expect(allianz.normalizedUsdMin).toBe(Math.round((34000 * RUB_PER.EUR!) / RUB_PER.USD! / 12));
    expect(allianz.normalizedUsdMax).toBe(Math.round((44000 * RUB_PER.EUR!) / RUB_PER.USD! / 12));
    expect(allianz.rawSalary).toBe('34000–44000 EUR per year');
    // The salary the boards publish as a range keeps its scaled monthly figure.
    expect(normalizeSalary({ budget: 90000, currency: 'USD', text: 'Salary: 90000 USD per year', type: 'job' })).toMatchObject({
      paymentPeriod: 'yearly',
      normalizedUsdMax: 7500,
    });
  });

  it('reads a European range as a yearly figure', () => {
    const spanish = normalizeSalary({ rawSalary: '45 000 € brutos anuales', type: 'job' });
    expect(spanish.currency).toBe('EUR');
    expect(spanish.paymentPeriod).toBe('yearly');
    expect(spanish.normalizedUsdMax).toBe(Math.round((45000 * RUB_PER.EUR!) / RUB_PER.USD! / 12));

    const dollarRange = normalizeSalary({ rawSalary: '$102,100 - $202,200 per year', type: 'job' });
    expect(dollarRange.currency).toBe('USD');
    expect(dollarRange.paymentPeriod).toBe('yearly');
    expect(dollarRange.normalizedUsdMin).toBe(Math.round(102100 / 12));
    expect(dollarRange.normalizedUsdMax).toBe(Math.round(202200 / 12));
  });

  it('does not divide rouble monthly pay and keeps a bare monthly figure monthly', () => {
    const rub = normalizeSalary({ rawSalary: '150 000 руб. в месяц', currency: 'RUB', type: 'job' });
    expect(rub.paymentPeriod).toBe('monthly');
    expect(rub.normalizedUsdMin).toBe(Math.round(150000 / RUB_PER.USD!));

    const dollars = normalizeSalary({ rawSalary: '$8000 a month', budget: 8000, currency: 'USD', type: 'job' });
    expect(dollars.paymentPeriod).toBe('monthly');
    expect(dollars.normalizedUsdMax).toBe(8000);
  });

  it('reads €30.000 as thirty thousand, not thirty', () => {
    expect(normalizeMoneyText('€30.000')).toBe('€30 000');
    expect(parseSalaryRange('€30.000')).toEqual({ min: 30000, max: 30000 });
    const eur = normalizeSalary({ rawSalary: '€30.000', type: 'job' });
    expect(eur.currency).toBe('EUR');
    expect(eur.normalizedUsdMax).toBe(Math.round((30000 * RUB_PER.EUR!) / RUB_PER.USD! / 12));
    // A dot before three digits groups thousands on European boards: «€3.202» is 3 202 €,
    // the same rule that reads «€30.000». «3.2026» is a number the rule must not touch.
    expect(normalizeMoneyText('€3.202')).toBe('€3 202');
    expect(normalizeMoneyText('версия 3.2026')).toBe('версия 3.2026');
    expect(normalizeMoneyText('€1.500,50')).toBe('€1 500');
  });
});

describe('anchored salary extraction from free text', () => {
  it('ignores unanchored numbers like experience or team sizes', () => {
    expect(extractAnchoredSalary('Опыт 3 - 5 лет, команда 5 - 10 человек')).toEqual({});
    expect(extractAnchoredSalary('Звоните по номеру 8 999 123 45 67')).toEqual({});
  });

  it('extracts currency-anchored ranges and singles', () => {
    expect(extractAnchoredSalary('Вилка 150 000 - 250 000 руб')).toEqual({ min: 150000, max: 250000 });
    expect(extractAnchoredSalary('Бюджет проекта 80 000 ₽')).toEqual({ min: 80000, max: 80000 });
    expect(extractAnchoredSalary('от 200 000 руб. в месяц')).toEqual({ min: 200000, max: 200000 });
    expect(extractAnchoredSalary('Rate is $3000 - $5000 per month')).toEqual({ min: 3000, max: 5000 });
    expect(extractAnchoredSalary('Compensation: $259,300 - $350,800 USD')).toEqual({ min: 259300, max: 350800 });
    expect(extractAnchoredSalary('Annual base $350,800')).toEqual({ min: 350800, max: 350800 });
    expect(extractAnchoredSalary('Ставка 2500 ₸/час')).toEqual({ min: 2500, max: 2500 });
  });

  it('extracts marker-anchored amounts without a currency unit', () => {
    expect(extractAnchoredSalary('Оклад 180 000, оформление по ТК')).toEqual({ min: 180000, max: 180000 });
    expect(extractAnchoredSalary('вилка от 120 000 и выше')).toEqual({ min: 120000, max: 120000 });
  });

  it('does not turn free text into a salary in normalizeSalary', () => {
    const garbage = normalizeSalary({
      text: 'Требуется опыт 3 - 5 лет, команда из 5 - 10 человек',
      type: 'gig',
    });
    expect(garbage.normalizedUsdMin).toBeUndefined();
    expect(garbage.normalizedUsdMax).toBeUndefined();
  });

  it('reads commas as thousands only before three digits, not in lists', () => {
    expect(extractAnchoredSalary('$259,300 - $350,800')).toEqual({ min: 259300, max: 350800 });
    expect(extractAnchoredSalary('350,800 USD')).toEqual({ min: 350800, max: 350800 });
    expect(extractAnchoredSalary('Команда 5, 120 000 ₽')).toEqual({ min: 120000, max: 120000 });
    expect(extractAnchoredSalary('Требования: 2026, 150 000 руб')).toEqual({ min: 150000, max: 150000 });
  });

  it('prefers anchored text salary over nothing and keeps explicit budget otherwise', () => {
    const anchored = normalizeSalary({ text: 'Оплата 90 000 руб за этап', type: 'gig' });
    expect(anchored.normalizedUsdMin).toBe(Math.round(90000 / RUB_PER.USD!));

    const budgetOnly = normalizeSalary({ text: 'Опыт 3 - 5 лет', budget: 120000, type: 'gig' });
    expect(budgetOnly.normalizedUsdMin).toBe(Math.round(120000 / RUB_PER.USD!));
  });
});
