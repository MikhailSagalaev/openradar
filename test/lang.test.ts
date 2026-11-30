import { describe, expect, it } from 'vitest';
import { prepareRawLead } from '../src/core/prepare.ts';
import { detectPostLang } from '../src/core/text.ts';
import { makeSource, TEST_NOW } from './helpers.ts';

const RU_TITLE = 'Ищу сиделку для мамы';
const RU_TEXT =
  'Нужна сиделка с опытом ухода за пожилым человеком. График 5/2, оплата 1500 рублей за смену. '
  + 'Обязанности: помощь в передвижении, приготовление еды, контроль лекарств. Пишите в личные сообщения.';

const EN_TITLE = 'Senior Backend Engineer';
const EN_TEXT =
  'We are hiring a senior backend engineer to build our payments platform. '
  + 'You will design services in Go and TypeScript, own the database schema and work with the product team. '
  + 'Remote within Europe, full time, competitive salary. Apply with your CV and a short note about yourself.';

const ES_TITLE = 'Cuidadora de personas mayores';
const ES_TEXT =
  'Buscamos cuidadora con experiencia en atención a personas mayores para trabajar por horas. '
  + 'Funciones: compañía, higiene personal, preparación de comidas y administración de medicamentos. '
  + 'Se ofrece contrato temporal y horario flexible. Interesadas escribir por mensaje privado.';

const EL_TEXT = 'Ζητείται νοσοκόμα για ηλικιωμένους, πρόγραμμα ευέλικτο, καλή αμοιβή.';

describe('detectPostLang', () => {
  it('tags a Russian post as ru', () => {
    expect(detectPostLang(RU_TITLE, RU_TEXT)).toBe('ru');
  });

  it('tags an English post as en', () => {
    expect(detectPostLang(EN_TITLE, EN_TEXT)).toBe('en');
  });

  // The script rule cannot see the difference between Spanish and English: both are all Latin.
  it('tags a Spanish post as en, since its letters are all Latin (script rule, not a language model)', () => {
    expect(detectPostLang(ES_TITLE, ES_TEXT)).toBe('en');
  });

  it('tags a script that is neither Cyrillic nor Latin as other', () => {
    expect(detectPostLang('Νοσοκόμα', EL_TEXT)).toBe('other');
  });

  it('lets a Cyrillic title weigh in against a longer English body', () => {
    const body = 'We are hiring a senior backend engineer to build our payments platform. You will design services in Go and TypeScript.';
    expect(detectPostLang('вакансия программист ищу сиделку для мамы', body)).toBe('ru');
  });

  it('tags a text of about a tenth of Cyrillic as en: below the quarter threshold', () => {
    expect(detectPostLang('', `${'vacancy '.repeat(9)}вакансия`)).toBe('en');
  });

  it('tags a text of fifteen percent Cyrillic as ru', () => {
    expect(detectPostLang('', 'lorem ipsum dolor sit amet, вакансия программист')).toBe('ru');
  });

  it('tags an empty post as other', () => {
    expect(detectPostLang('', '')).toBe('other');
    expect(detectPostLang('123 456', '!!! ###')).toBe('other');
  });

  it('looks only at the first 600 characters of the text', () => {
    expect(detectPostLang('', `${'a'.repeat(600)} Нужна сиделка`)).toBe('en');
  });

  it('keeps the scopeOf threshold: a quarter of the letters is already ru', () => {
    expect(detectPostLang('', 'vacancy vacancy vacancy вакансия')).toBe('ru');
  });
});

describe('prepareRawLead lang tag', () => {
  it('carries the post language of a Spanish board post into the prepared lead', () => {
    const lead = prepareRawLead(
      { sourceId: 'source-1', title: ES_TITLE, text: ES_TEXT, url: 'https://jobboard.agilefluent.ru/vacancy/1' },
      makeSource(),
      TEST_NOW,
    );
    expect(lead.lang).toBe('en');
    expect(lead.type).toBe('job');
  });

  it('tags an integrated English vacancy as en', () => {
    const lead = prepareRawLead(
      { sourceId: 'source-1', title: EN_TITLE, text: EN_TEXT, url: 'https://jsjobbs.com/jobs/1' },
      makeSource(),
      TEST_NOW,
    );
    expect(lead.lang).toBe('en');
  });

  it('tags a Russian post as ru', () => {
    const lead = prepareRawLead(
      { sourceId: 'source-1', title: RU_TITLE, text: RU_TEXT, url: 'https://t.me/somechannel/1' },
      makeSource(),
      TEST_NOW,
    );
    expect(lead.lang).toBe('ru');
  });
});
