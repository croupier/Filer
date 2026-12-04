import { describe, expect, it } from 'vitest';
import { naturalCompare } from './natural';

// Компаратор обязан совпадать с Rust `natural_cmp`: панель сортирует бэкенд, а
// демонстрационный режим строит тот же порядок локально.
describe('естественное сравнение имён', () => {
  const sorted = (names: string[]) => [...names].sort(naturalCompare);

  it('читает числовые группы по разрядам', () => {
    expect(naturalCompare('img2', 'img10')).toBeLessThan(0);
    expect(naturalCompare('img10', 'img2')).toBeGreaterThan(0);
    expect(sorted(['img10.png', 'img2.png', 'img1.png', 'notes.txt'])).toEqual([
      'img1.png',
      'img2.png',
      'img10.png',
      'notes.txt',
    ]);
  });

  it('игнорирует ведущие нули и регистр', () => {
    expect(naturalCompare('a01', 'a1')).toBe(0);
    expect(naturalCompare('Chapter 2', 'chapter 10')).toBeLessThan(0);
  });

  it('работает с кириллицей', () => {
    expect(naturalCompare('файл9.txt', 'файл10.txt')).toBeLessThan(0);
    expect(sorted(['Яблок', 'арбуз', 'Яблоко'])).toEqual(['арбуз', 'Яблок', 'Яблоко']);
  });

  it('более короткое имя-префикс идёт раньше', () => {
    expect(naturalCompare('file', 'file-2')).toBeLessThan(0);
  });

  it('без цифр остаётся порядковым сравнением', () => {
    expect(naturalCompare('Beta', 'alpha')).toBeGreaterThan(0);
  });
});
