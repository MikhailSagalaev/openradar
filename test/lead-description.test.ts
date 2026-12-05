import { describe, expect, it } from 'vitest';
import { cleanLeadDescription } from '../src/server/ui.ts';

describe('cleanLeadDescription', () => {
  it('drops the board labels but keeps their values', () => {
    const raw = 'Service Medewerker Autoruiten Gent**NL** Компания: Carglass Город: Gent Bij Carglass Belux herstellen, vervangen en kalibreren we autoruiten.';
    const out = cleanLeadDescription(raw);
    expect(out).not.toContain('Компания:');
    expect(out).not.toContain('Город:');
    expect(out).not.toContain('**');
    expect(out).toContain('Bij Carglass Belux herstellen');
    expect(out).toContain('Carglass');
    expect(out).toContain('Gent');
  });

  it('removes several labels in a row, keeping the sentence that follows', () => {
    const raw = 'Компания: Ozon Город: Москва Формат: удалённо Мы ищем backend-разработчика в команду логистики.';
    const out = cleanLeadDescription(raw);
    expect(out).toBe('Ozon Москва удалённо Мы ищем backend-разработчика в команду логистики.');
  });

  it('keeps a text that has no labels untouched', () => {
    const raw = 'Нужен лендинг на Tilda под запуск курса, три экрана и форма заявки.';
    expect(cleanLeadDescription(raw)).toBe(raw);
  });

  it('flattens markdown emphasis without losing the words', () => {
    const out = cleanLeadDescription('Ищем **Senior** разработчика в _команду_ платформы.');
    expect(out).toBe('Ищем Senior разработчика в команду платформы.');
  });

  it('does not eat a normal sentence that happens to contain a colon', () => {
    const raw = 'Задача: собрать дашборд по продажам за квартал.';
    expect(cleanLeadDescription(raw)).toBe(raw);
  });

  it('collapses the whitespace the removed labels leave behind', () => {
    const out = cleanLeadDescription('Компания:  Ozon   Город:   Москва   Мы ищем разработчика.');
    expect(out).toBe('Ozon Москва Мы ищем разработчика.');
  });
});
