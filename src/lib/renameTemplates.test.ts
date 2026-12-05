import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_RULE } from './multiRename';
import {
  TEMPLATE_LIMIT,
  addTemplate,
  loadRenameTemplates,
  matchTemplate,
  parseRule,
  parseTemplates,
  removeTemplate,
  sameRule,
  saveRenameTemplates,
  TEMPLATE_KEY,
  type RenameTemplate,
} from './renameTemplates';

/// Проверки разбора: в хранилище лежит то, что оставила прошлая сборка, поэтому
/// важнее не круг «сохранил и прочитал», а отказ приводить мусор к числам и
/// режимам, которых планировщик не понимает.

const rule = { ...DEFAULT_RULE, template: '[base]-[n].[ext]' };

beforeEach(() => {
  localStorage.clear();
});

describe('разбор сохранённого правила', () => {
  it('неизвестный режим, регистр и нечисловые поля возвращают значения по умолчанию', () => {
    const parsed = parseRule({ mode: 'fuzzy', caseMode: 'title', start: '10', step: null, digits: 12 });
    expect(parsed.mode).toBe(DEFAULT_RULE.mode);
    expect(parsed.caseMode).toBe(DEFAULT_RULE.caseMode);
    expect(parsed.start).toBe(DEFAULT_RULE.start);
    expect(parsed.step).toBe(DEFAULT_RULE.step);
    expect(parsed.digits).toBe(9);
  });

  it('необработанные дробные номера счётчика превращаются в целые', () => {
    expect(parseRule({ start: 2.7, step: -1.4 }).start).toBe(2);
    expect(parseRule({ start: 2.7, step: -1.4 }).step).toBe(-1);
  });

  it('правило вне объекта разбирается в дефолт, а не в исключение', () => {
    expect(parseRule('текст')).toEqual(DEFAULT_RULE);
    expect(parseRule(null)).toEqual(DEFAULT_RULE);
  });
});

describe('список шаблонов', () => {
  it('строки без имени и без id выпадают, дубль id остаётся один', () => {
    const list = parseTemplates([
      { id: 'a', name: '  ', rule },
      { id: '', name: 'Без id', rule },
      { name: 'Без id', rule },
      { id: 'b', name: 'Первый', rule },
      { id: 'b', name: 'Второй', rule },
    ]);
    expect(list.map((template) => template.name)).toEqual(['Первый']);
  });

  it('хвост списка за пределом лимита отрезается', () => {
    const padded = Array.from({ length: TEMPLATE_LIMIT + 5 }, (_, index) => ({
      id: `id-${index}`,
      name: `шаблон ${index}`,
      rule,
    }));
    expect(parseTemplates(padded)).toHaveLength(TEMPLATE_LIMIT);
  });

  it('битое JSON-содержимое читается как пустой список', () => {
    localStorage.setItem(TEMPLATE_KEY, '{не json');
    expect(loadRenameTemplates()).toEqual([]);
    localStorage.setItem(TEMPLATE_KEY, JSON.stringify({ not: 'array' }));
    expect(loadRenameTemplates()).toEqual([]);
  });

  it('сохранённый список возвращается без потерь полей правила', () => {
    const stored: RenameTemplate[] = [
      { id: 'x', name: 'Отпуск', rule: { ...rule, mode: 'regex', search: '(\\d+)', digits: 3, start: 10, step: 5, caseMode: 'lower', ops: 'CNjpg' } },
    ];
    saveRenameTemplates(stored);
    expect(loadRenameTemplates()).toEqual(stored);
  });
});

describe('добавление и поиск шаблона', () => {
  it('пустое имя отказывает, а не создаёт безымянный чип', () => {
    expect(addTemplate([], '   ', rule).kind).toBe('empty');
  });

  it('дубль имени отказывает независимо от регистра', () => {
    const first = addTemplate([], 'Отпуск', rule);
    expect(first.kind).toBe('ok');
    if (first.kind !== 'ok') return;
    expect(addTemplate(first.list, 'оТПУСК', rule).kind).toBe('duplicate');
  });

  it('переполненный список отказывает, первый шаблон остаётся на месте', () => {
    const full = Array.from({ length: TEMPLATE_LIMIT }, (_, index) => ({
      id: `id-${index}`,
      name: `шаблон ${index}`,
      rule,
    }));
    const outcome = addTemplate(full, 'ещё', rule);
    expect(outcome.kind).toBe('full');
    expect(removeTemplate(full, 'id-0').length).toBe(TEMPLATE_LIMIT - 1);
  });

  it('совпадение ищется по полям, а не по порядку ключей в JSON', () => {
    const stored = parseTemplates(JSON.parse(JSON.stringify([{ id: 'a', name: 'Шаблон', rule }])));
    expect(matchTemplate(stored, { ...rule })).not.toBeNull();
    expect(sameRule({ ...rule, digits: 2 }, rule)).toBe(false);
    expect(matchTemplate(stored, { ...rule, digits: 2 })).toBeNull();
  });

  it('удаление по id не задевает остальные строки', () => {
    const list = parseTemplates([
      { id: 'a', name: 'один', rule },
      { id: 'b', name: 'два', rule },
    ]);
    expect(removeTemplate(list, 'a').map((template) => template.name)).toEqual(['два']);
  });
});
