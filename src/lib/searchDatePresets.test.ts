import { describe, expect, it } from 'vitest';
import {
  DATE_PRESETS,
  dateWindowNote,
  matchDatePreset,
} from './searchDatePresets';

/// Проверки слоя быстрых границ правки (остаток (а) строки 2.5 плана TC, #225).
/// Вход — всегда конкретная дата, потому что окна привязаны к суткам: без явного
/// «сейчас» проверки менялись бы вместе с календарём стенда.
///
/// Ожидаемые строки заданы литералами, а не выведены из `DATE_PRESETS`: проверка,
/// читающая допустимые значения из того же места, что и код, зеленеет на снятой
/// паре (правило Этапа 201).

const now = (year: number, month: number, day: number, hour = 9, minute = 30) =>
  new Date(year, month - 1, day, hour, minute);

const range = (id: string, date: Date) => {
  const preset = DATE_PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(`пресета ${id} нет в списке`);
  return preset.range(date);
};

describe('окна быстрых границ поиска (TC 2.5)', () => {
  it('подписи и порядок полосы границ заданы списком', () => {
    expect(DATE_PRESETS.map((preset) => preset.id)).toEqual(['today', 'last7', 'last30', 'thisYear']);
    expect(DATE_PRESETS.map((preset) => preset.label)).toEqual(['сегодня', '7 дней', '30 дней', 'этот год']);
  });

  it('подсказки границ объясняют включительность правой границы', () => {
    expect(DATE_PRESETS.map((preset) => preset.hint)).toEqual([
      'Одни сутки: левая граница равна правой, вечер сегодняшнего дня входит.',
      'Шесть суток назад по сегодня включительно, сегодня — целиком.',
      'Двадцать девять суток назад по сегодня включительно.',
      'От 1 января текущего года по сегодня: 31 декабря окно равно одним суткам.',
    ]);
  });

  it('окно «сегодня» держит обе границы одной датой', () => {
    expect(range('today', now(2026, 11, 17))).toEqual({ from: '2026-11-17', to: '2026-11-17' });
  });

  it('окно «7 дней» отстоит от правой границы на шесть суток', () => {
    expect(range('last7', now(2026, 11, 17))).toEqual({ from: '2026-11-11', to: '2026-11-17' });
  });

  it('окно «30 дней» переходит через границу месяца', () => {
    expect(range('last30', now(2026, 11, 17))).toEqual({ from: '2026-10-19', to: '2026-11-17' });
  });

  it('окно «этот год» начинается первым января того же года', () => {
    expect(range('thisYear', now(2026, 11, 17))).toEqual({ from: '2026-01-01', to: '2026-11-17' });
    expect(range('thisYear', now(2026, 1, 1))).toEqual({ from: '2026-01-01', to: '2026-01-01' });
  });

  it('семь суток назад через високосный февраль дают 24 февраля', () => {
    expect(range('last7', now(2024, 3, 1)).from).toBe('2024-02-24');
    expect(range('last7', now(2023, 3, 1)).from).toBe('2023-02-23');
  });

  it('сутки берутся по местному календарю, а не по всемирному', () => {
    /// Первый час ночи в поясе восточнее Гринвича — это ещё вчера по UTC:
    /// `getUTCDate` сдвинул бы обе границы на сутки назад.
    expect(range('today', now(2026, 11, 17, 0, 40))).toEqual({ from: '2026-11-17', to: '2026-11-17' });
    expect(range('last7', now(2026, 11, 17, 1, 5)).from).toBe('2026-11-11');
  });

  it('ширина окна не зависит от часа внутри суток', () => {
    const early = range('last7', now(2026, 11, 17, 0, 1));
    const late = range('last7', now(2026, 11, 17, 23, 59));
    expect(early).toEqual(late);
    expect(dateWindowNote(early)).toBe('окно 7 дней, вечер правой границы входит');
  });
});

describe('ширина окна границ правки (TC 2.5)', () => {
  it('плашка ширины считает сутки включительно', () => {
    expect(dateWindowNote({ from: '2026-11-17', to: '2026-11-17' })).toBe('окно 1 день, вечер правой границы входит');
    expect(dateWindowNote({ from: '2026-11-16', to: '2026-11-17' })).toBe('окно 2 дня, вечер правой границы входит');
    expect(dateWindowNote({ from: '2026-11-11', to: '2026-11-17' })).toBe('окно 7 дней, вечер правой границы входит');
  });

  it('согласование числительного держит одиннадцать, четырнадцать и двадцать один', () => {
    expect(dateWindowNote({ from: '2026-11-01', to: '2026-11-11' })).toBe('окно 11 дней, вечер правой границы входит');
    expect(dateWindowNote({ from: '2026-11-01', to: '2026-11-21' })).toBe('окно 21 день, вечер правой границы входит');
    expect(dateWindowNote({ from: '2026-11-01', to: '2026-11-24' })).toBe('окно 24 дня, вечер правой границы входит');
    expect(dateWindowNote({ from: '2026-11-01', to: '2026-11-14' })).toBe('окно 14 дней, вечер правой границы входит');
    expect(dateWindowNote({ from: '2026-11-01', to: '2026-11-05' })).toBe('окно 5 дней, вечер правой границы входит');
    expect(dateWindowNote({ from: '2026-01-01', to: '2026-04-21' })).toBe('окно 111 дней, вечер правой границы входит');
  });

  it('окно через конец года считается по календарю, а не по разнице месяцев', () => {
    expect(dateWindowNote({ from: '2025-12-22', to: '2026-01-01' })).toBe('окно 11 дней, вечер правой границы входит');
  });

  it('годовое окно на 31 декабря равно числу дней в году', () => {
    expect(dateWindowNote(range('thisYear', now(2026, 12, 31)))).toBe('окно 365 дней, вечер правой границы входит');
    expect(dateWindowNote(range('thisYear', now(2024, 12, 31)))).toBe('окно 366 дней, вечер правой границы входит');
  });
});

describe('узнавание активного окна границ (TC 2.5)', () => {
  it('поля равны окну — пресет узнаётся вместе с шириной', () => {
    const match = matchDatePreset({ modifiedAfter: '2026-11-11', modifiedBefore: '2026-11-17' }, now(2026, 11, 17));
    expect(match?.preset.id).toBe('last7');
    expect(match?.window).toEqual({ from: '2026-11-11', to: '2026-11-17' });
  });

  it('ручная правка левой границы не даёт ни одного пресета', () => {
    expect(matchDatePreset({ modifiedAfter: '2026-11-10', modifiedBefore: '2026-11-17' }, now(2026, 11, 17))).toBeNull();
  });

  it('пустые поля не считаются окном «сегодня»', () => {
    expect(matchDatePreset({ modifiedAfter: '', modifiedBefore: '' }, now(2026, 11, 17))).toBeNull();
  });

  it('форма поля обязательна: 2026-11-9 без нуля не узнаётся', () => {
    expect(matchDatePreset({ modifiedAfter: '2026-11-9', modifiedBefore: '2026-11-17' }, now(2026, 11, 17))).toBeNull();
  });

  it('на следующий день вчерашнее окно остаётся в полях, но уже не пресет', () => {
    expect(matchDatePreset({ modifiedAfter: '2026-11-11', modifiedBefore: '2026-11-17' }, now(2026, 11, 18))).toBeNull();
  });

  it('окно «этот год» узнаётся только на правой границе сегодня', () => {
    expect(matchDatePreset({ modifiedAfter: '2026-01-01', modifiedBefore: '2026-11-17' }, now(2026, 11, 17))?.preset.id)
      .toBe('thisYear');
    expect(matchDatePreset({ modifiedAfter: '2026-01-01', modifiedBefore: '2026-11-16' }, now(2026, 11, 17))).toBeNull();
  });
});
