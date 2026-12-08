import { describe, expect, it } from 'vitest';
import type { Conflict } from '../types';
import { applyBulkRule, bulkHint, bulkNote } from './conflictRules';

/// Массовые правила диалога конфликта (строка 2.2 плана TC, #224 (д)). Важнее всего
/// здесь не «кнопка нажалась», а две вещи, которые иначе уходят молча: правило читает
/// своё поле (пара может быть новее и одновременно меньше приёмника), и строка, которую
/// правилу нечем решить, остаётся нетронутой и названной — иначе половина списка
/// получила бы решение «пропустить» без единого слова об этом.

/// Источник больше и новее приёмника: «более старые» и «больше» заменяют, «меньше»
/// пропускает. Ожидания в проверках — литералы целиком, а не выжимка из таблицы
/// правил: проверка, читающая ожидаемое из проверяемого места, зеленеет на снятой паре.
const conflict = (name: string, over: Partial<Conflict> = {}): Conflict => ({
  name,
  source: `/tmp/src/${name}`,
  target: `/tmp/dst/${name}`,
  sourceIsDir: false,
  targetIsDir: false,
  sourceSize: 4_096,
  sourceModified: 2_000,
  targetSize: 1_024,
  targetModified: 1_000,
  ...over,
});

describe('правила диалога конфликта', () => {
  it('правило по времени решает по паре времён и не смотрит на размеры', () => {
    // Источник новее, но меньше приёмника: время ведёт, размер правила по времени не читает.
    const rows = [conflict('a.txt', { sourceSize: 512, sourceModified: 2_000, targetSize: 4_096, targetModified: 1_000 })];
    expect(applyBulkRule(rows, 'older').choices).toEqual({ '/tmp/src/a.txt': 'overwrite' });
    expect(applyBulkRule(rows, 'larger').choices).toEqual({ '/tmp/src/a.txt': 'skip' });
    expect(applyBulkRule(rows, 'smaller').choices).toEqual({ '/tmp/src/a.txt': 'overwrite' });
  });

  it('правило по размеру решает по паре размеров, когда времена равны', () => {
    const rows = [conflict('a.txt', { sourceModified: 1_500, targetModified: 1_500 })];
    expect(applyBulkRule(rows, 'larger').choices).toEqual({ '/tmp/src/a.txt': 'overwrite' });
    expect(applyBulkRule(rows, 'larger').ties).toBe(0);
    // Равное время — не равный размер: у правила по размеру совпадение совсем другое.
    expect(applyBulkRule(rows, 'older').ties).toBe(1);
  });

  it('правило «меньше» берёт обратное сравнение, а не повторяет «больше»', () => {
    const rows = [conflict('a.txt', { sourceSize: 512, targetSize: 4_096 })];
    expect(applyBulkRule(rows, 'smaller').choices).toEqual({ '/tmp/src/a.txt': 'overwrite' });
    expect(applyBulkRule(rows, 'smaller').overwrite).toBe(1);
    expect(applyBulkRule(rows, 'smaller').skip).toBe(0);
    expect(applyBulkRule(rows, 'larger').choices).toEqual({ '/tmp/src/a.txt': 'skip' });
  });

  it('равные значения заменяются только правилом с равными', () => {
    const rows = [conflict('a.txt', { sourceSize: 2_048, targetSize: 2_048, sourceModified: 900, targetModified: 900 })];
    expect(applyBulkRule(rows, 'older').choices).toEqual({ '/tmp/src/a.txt': 'skip' });
    expect(applyBulkRule(rows, 'olderSame').choices).toEqual({ '/tmp/src/a.txt': 'overwrite' });
    expect(applyBulkRule(rows, 'larger').choices).toEqual({ '/tmp/src/a.txt': 'skip' });
    expect(applyBulkRule(rows, 'smaller').choices).toEqual({ '/tmp/src/a.txt': 'skip' });
    expect(applyBulkRule(rows, 'older').ties).toBe(1);
    expect(applyBulkRule(rows, 'olderSame').ties).toBe(1);
    // Время равное, размер разный: правило с равными обязана смотреть на время, а не
    // на размер той же строки — иначе два поля таблицы схлопнулись бы незаметно.
    const byTime = [conflict('b.txt', { sourceSize: 512, targetSize: 4_096, sourceModified: 900, targetModified: 900 })];
    expect(applyBulkRule(byTime, 'olderSame').choices).toEqual({ '/tmp/src/b.txt': 'overwrite' });
    expect(applyBulkRule(byTime, 'olderSame').ties).toBe(1);
    expect(applyBulkRule(byTime, 'larger').choices).toEqual({ '/tmp/src/b.txt': 'skip' });
  });

  it('строка без нужного поля остаётся без решения и считается слепой', () => {
    // Времени нет, размер есть: времявым правилам нечем решать, размерные решают.
    const rows = [conflict('a.txt', { sourceModified: null, targetModified: null })];
    const blind = applyBulkRule(rows, 'older');
    expect(blind.choices).toEqual({});
    expect(blind.blind).toBe(1);
    expect(blind.overwrite).toBe(0);
    expect(blind.skip).toBe(0);
    expect(applyBulkRule(rows, 'larger').choices).toEqual({ '/tmp/src/a.txt': 'overwrite' });
    // Слепая строка — не «равная»: счётчики обязаны не смешиваться.
    expect(applyBulkRule(rows, 'older').ties).toBe(0);
    // Одной отсутствующей стороны достаточно: пары без сравнения не бывает.
    const oneSided = applyBulkRule([conflict('a.txt', { targetSize: null })], 'larger');
    expect(oneSided.choices).toEqual({});
    expect(oneSided.blind).toBe(1);
  });

  it('ключ решения — путь источника, а не приёмника', () => {
    const rows = [conflict('a.txt'), conflict('b.txt', { sourceSize: 128, targetSize: 4_096 })];
    expect(Object.keys(applyBulkRule(rows, 'larger').choices).sort()).toEqual(['/tmp/src/a.txt', '/tmp/src/b.txt']);
  });

  it('пары без метаданных ни одним правилом не решаются', () => {
    // Удалённая сторона: `Conflict` несёт четыре `null`.
    const rows = [
      conflict('a.txt', { sourceSize: null, sourceModified: null, targetSize: null, targetModified: null }),
    ];
    for (const rule of ['older', 'olderSame', 'larger', 'smaller'] as const) {
      const outcome = applyBulkRule(rows, rule);
      expect(outcome.choices).toEqual({});
      expect(outcome.blind).toBe(1);
      expect(outcome.ties).toBe(0);
      expect(bulkHint(outcome)).toContain('Нечем решать');
    }
  });

  it('итог считает все строки списка, а не только решённые', () => {
    const rows = [
      conflict('a.txt'),
      conflict('b.txt', { sourceModified: null, targetModified: null }),
      conflict('c.txt', { sourceModified: 700, targetModified: 700 }),
    ];
    const outcome = applyBulkRule(rows, 'older');
    expect(outcome.total).toBe(3);
    expect(outcome.overwrite).toBe(1);
    expect(outcome.skip).toBe(1);
    expect(outcome.blind).toBe(1);
    expect(outcome.ties).toBe(1);
  });
});

describe('подсказки и строка итога правил', () => {
  const mixed = (): Conflict[] => [
    conflict('a.txt'),
    conflict('b.txt', { sourceSize: 1_024, targetSize: 4_096 }),
    // Совпали оба поля: у правила по времени и у правила по размеру свой счётчик равных.
    conflict('c.txt', { sourceSize: 2_048, targetSize: 2_048, sourceModified: 500, targetModified: 500 }),
    conflict('d.txt', { sourceSize: null, sourceModified: null, targetSize: null, targetModified: null }),
  ];

  it('подсказка называет поле сравнения и число решаемых строк', () => {
    expect(bulkHint(applyBulkRule(mixed(), 'older'))).toBe(
      'Сравнит время правки: строк с решением 3 из 4 · без решения: 1',
    );
    expect(bulkHint(applyBulkRule(mixed(), 'larger'))).toBe(
      'Сравнит размер: строк с решением 3 из 4 · без решения: 1',
    );
  });

  it('подсказка при нуле решаемых строк объясняет глухую кнопку', () => {
    const rows = [conflict('a.txt', { sourceSize: null, targetSize: null })];
    expect(bulkHint(applyBulkRule(rows, 'larger'))).toBe(
      'Нечем решать: нет размера хотя бы у одной стороны',
    );
    expect(bulkHint(applyBulkRule(rows, 'older'))).toBe(
      'Сравнит время правки: строк с решением 1 из 1',
    );
    // Зеркальный вход: без дат правило по времени глухо, и подсказка обязана назвать
    // именно время правки, иначе отказ одной кнопки звучал бы как отказ другой.
    const blind = [conflict('a.txt', { sourceModified: null, targetModified: null })];
    expect(bulkHint(applyBulkRule(blind, 'older'))).toBe(
      'Нечем решать: нет времени правки хотя бы у одной стороны',
    );
    expect(bulkHint(applyBulkRule(blind, 'larger'))).toBe(
      'Сравнит размер: строк с решением 1 из 1',
    );
  });

  it('строка итога называет равные значения и их исход для каждого поля', () => {
    expect(bulkNote(applyBulkRule(mixed(), 'older'))).toBe(
      'правило «Заменить более старые» · строк с решением: 3 из 4 · заменится: 2 · пропустится: 1 · равных по времени: 1, они пропустятся · без решения: 1 — нет времени правки хотя бы у одной стороны',
    );
    expect(bulkNote(applyBulkRule(mixed(), 'larger'))).toBe(
      'правило «Заменить, если источник больше» · строк с решением: 3 из 4 · заменится: 1 · пропустится: 2 · равных по размеру: 1, они пропустятся · без решения: 1 — нет размера хотя бы у одной стороны',
    );
  });

  it('правило с равными отдаёт им замену, и строка итога это называет', () => {
    expect(bulkNote(applyBulkRule(mixed(), 'olderSame'))).toBe(
      'правило «Заменить более старые и равные» · строк с решением: 3 из 4 · заменится: 3 · пропустится: 0 · равных по времени: 1, они заменятся · без решения: 1 — нет времени правки хотя бы у одной стороны',
    );
  });

  it('строка итога молчит о равных и слепых, когда их нет', () => {
    const rows = [conflict('a.txt'), conflict('b.txt', { sourceSize: 1_024, targetSize: 4_096 })];
    expect(bulkNote(applyBulkRule(rows, 'larger'))).toBe(
      'правило «Заменить, если источник больше» · строк с решением: 2 из 2 · заменится: 1 · пропустится: 1',
    );
    expect(bulkNote(applyBulkRule(rows, 'older'))).toBe(
      'правило «Заменить более старые» · строк с решением: 2 из 2 · заменится: 2 · пропустится: 0',
    );
  });
});
