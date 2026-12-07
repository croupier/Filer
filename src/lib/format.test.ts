import { describe, expect, it } from 'vitest';
import { formatCount, formatNumber, pluralize } from './format';

describe('форма существительного при числе (числа подтверждения выхода)', () => {
  it('разряды через тонкий пробел, согласование по остаткам', () => {
    expect(pluralize(1, 'задачу', 'задачи', 'задач')).toBe('1 задачу');
    expect(pluralize(4, 'задачу', 'задачи', 'задач')).toBe('4 задачи');
    expect(pluralize(5, 'задачу', 'задачи', 'задач')).toBe('5 задач');
    expect(pluralize(11, 'задачу', 'задачи', 'задач')).toBe('11 задач');
    expect(pluralize(21, 'задачу', 'задачи', 'задач')).toBe('21 задачу');
    expect(pluralize(111, 'задачу', 'задачи', 'задач')).toBe('111 задач');
    expect(pluralize(121, 'задачу', 'задачи', 'задач')).toBe('121 задачу');
    expect(pluralize(0, 'задачу', 'задачи', 'задач')).toBe('0 задач');
  });

  it('форматCount — то же согласование, что до выноса общей функции', () => {
    for (const [count, text] of [[0, '0 объектов'], [1, '1 объект'], [2, '2 объекта'], [5, '5 объектов'], [11, '11 объектов'], [21, '21 объект'], [104, '104 объекта']] as const) {
      expect(formatCount(count)).toBe(text);
      expect(formatNumber(count)).toBe(String(count).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f'));
    }
  });
});
