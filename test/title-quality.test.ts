import { describe, expect, it } from 'vitest';
import { cleanTitle } from '../src/core/extract.ts';

describe('channel-post titles: hashtag rows are tags, not titles', () => {
  it('a hashtag-only first line gives way to the first content line', () => {
    const title = cleanTitle('#ищу', '#ищу\nИщем менеджера по продажам / диагноста\nНиша: нейросети');
    expect(title).toContain('Ищем менеджера по продажам');
    expect(title).not.toContain('#ищу');
    expect(title).not.toContain('\n');
  });

  it('leading hashtags are stripped, the real title stays', () => {
    const title = cleanTitle('#ищу # ассистент #smm-специалист ИЩЕМ АССИСТЕНТА В ПРОДЮСЕРСКИЙ ЦЕНТР');
    expect(title).not.toMatch(/^#/);
    expect(title).toContain('ИЩЕМ АССИСТЕНТА В ПРОДЮСЕРСКИЙ ЦЕНТР');
  });

  it('a trailing channel tag is stripped, tags between words stay', () => {
    expect(cleanTitle('Вакансия: Руководитель направления #смм')).toBe('Вакансия: Руководитель направления');
    expect(cleanTitle('Нужен #смм специалист на канал')).toBe('Нужен #смм специалист на канал');
  });

  it('a normal title passes untouched', () => {
    expect(cleanTitle('Разработчик на Python в команду аналитики')).toBe(
      'Разработчик на Python в команду аналитики',
    );
  });

  // On production one Telegram title in twenty had lost its first word: «по проверке карточек
  // товаров», «медиапроектов», «в Южной Корее для иностранных студентов».
  it('a hashtag glued to a lower-case continuation is the first word of the title', () => {
    expect(cleanTitle('#Специалист по проверке карточек товаров', 'Приглашаем кандидатов на позицию.')).toBe('Специалист по проверке карточек товаров');
    expect(cleanTitle('#Удаленка #Дизайнер медиапроектов')).toBe('Дизайнер медиапроектов');
    expect(cleanTitle('#Senior backend engineer needed')).toBe('Senior backend engineer needed');
    expect(cleanTitle('#Удалёнка Вакансия: контент-менеджер')).toBe('Вакансия: контент-менеджер');
  });

  it('a topic tag before a lower-case title is still a tag', () => {
    expect(cleanTitle('#вакансия удаленный менеджер по продажам')).toBe('удаленный менеджер по продажам');
    expect(cleanTitle('#ищу #вакансия ищем ассистента')).toBe('ищем ассистента');
  });

  it('skips a pure location or city first line to find the actual title', () => {
    const title = cleanTitle('Санкт-Петербург', 'Санкт-Петербург\nТребуется веб-дизайнер для редизайна сайта');
    expect(title).toBe('Требуется веб-дизайнер для редизайна сайта');
  });

  it('joins multiline titles with delimiters and cleans Braille / leading dashes', () => {
    const raw = ' ⠀ — ⠀ В проект врача диетолога\nтребуется технический специалист ';
    const title = cleanTitle(raw);
    expect(title).toBe('В проект врача диетолога · требуется технический специалист');
  });

  it('keeps the last letter when a metadata label is glued to the title', () => {
    expect(cleanTitle('РазработчикКомпания: Acme')).toContain('Разработчик');
    expect(cleanTitle('РазработчикКомпания: Acme')).not.toContain('Разработчи ');
    expect(cleanTitle('Python DeveloperCompany: Acme')).toContain('Developer');
    expect(cleanTitle('Python Developer Company: Acme')).toContain('Developer');
    expect(cleanTitle('Дизайнер Формат: удалённо')).toContain('Дизайнер');
    expect(cleanTitle('Разработчик Компания: Acme')).toBe('Разработчик');
  });

  it('strips Markdown bold markers and boilerplate section headings when augmenting short titles', () => {
    expect(
      cleanTitle('Rgm', '**Company Description** Staab Management is an insurance company operating across the Midwest.'),
    ).toBe('Rgm — Staab Management is an insurance company operating across the Midwest');
    expect(
      cleanTitle('Caretaker', '**About The Role:**\nMaintain school premises and facilities in safe condition.'),
    ).toBe('Caretaker — Maintain school premises and facilities in safe condition');
  });
});
