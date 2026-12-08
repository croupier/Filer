import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../types';
import {
  applyMarkGroup,
  emptyMarkGroupDraft,
  entryProbe,
  markGroupButtonHint,
  markGroupDraftToFilter,
  markGroupHasNoCondition,
  markGroupLog,
  markGroupProblems,
  markTallyLog,
  type MarkGroupDraft,
  type MarkGroupMode,
  type MarkTallyBody,
} from './markGroup';

function file(
  name: string,
  overrides: Partial<Pick<FileEntry, 'size' | 'modified' | 'hidden' | 'readOnly' | 'isDir' | 'unavailable'>> = {},
): FileEntry {
  return {
    name,
    path: `/tmp/filer-x-check/${name}`,
    isDir: false,
    size: 2 * 1024 * 1024,
    modified: Date.UTC(2026, 10, 15),
    readOnly: false,
    hidden: false,
    extension: name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : null,
    unavailable: false,
    ...overrides,
  };
}

function draft(overrides: Partial<MarkGroupDraft> = {}): MarkGroupDraft {
  return { ...emptyMarkGroupDraft(), ...overrides };
}

const MIB = 1024 * 1024;

/// Чипы условий печатает слой поиска (`describeFilter`); тесты называют их литералом, чтобы
/// перенос подписи в `filterChips` не оставлял проверки зелёными.
const CONDITIONS = 'только файлы · размер ≥ 1 МиБ';

describe('markGroupDraftToFilter', () => {
  it('пустой черновик собирает фильтр без единого условия', () => {
    expect(markGroupDraftToFilter(draft())).toEqual({
      minSize: null,
      maxSize: null,
      modifiedAfter: null,
      modifiedBefore: null,
      kind: 'any',
      emptyDirsOnly: false,
      excludeDirs: [],
      attributes: { hidden: null, system: null, readOnly: null },
    });
    expect(markGroupHasNoCondition(draft())).toBe(true);
  });

  it('единица размера общая для обеих границ', () => {
    const filter = markGroupDraftToFilter(draft({ minSize: '1', maxSize: '2,5', sizeUnit: 'mib' }));
    expect(filter.minSize).toBe(MIB);
    expect(filter.maxSize).toBe(2621440);
  });

  it('три состояния атрибута дают «не проверять», «да» и «нет»', () => {
    expect(markGroupDraftToFilter(draft({ hidden: 'any' })).attributes.hidden).toBeNull();
    expect(markGroupDraftToFilter(draft({ hidden: 'yes' })).attributes.hidden).toBe(true);
    expect(markGroupDraftToFilter(draft({ readOnly: 'no' })).attributes.readOnly).toBe(false);
  });

  it('поле «дата» задаёт границы через те же сутки, что и поиск', () => {
    const filter = markGroupDraftToFilter(draft({ modifiedAfter: '2026-12-01', modifiedBefore: '2026-12-01' }));
    expect(filter.modifiedAfter).toBe(new Date(2026, 11, 1, 0, 0, 0, 0).getTime());
    expect(filter.modifiedBefore).toBe(new Date(2026, 11, 1, 23, 59, 59, 999).getTime());
  });

  it('системный атрибут и пустота каталога в фильтр не попадают', () => {
    const filter = markGroupDraftToFilter(draft({ kind: 'dirs', hidden: 'no' }));
    expect(filter.attributes.system).toBeNull();
    expect(filter.emptyDirsOnly).toBe(false);
    expect(filter.excludeDirs).toEqual([]);
    expect(filter.attributes.hidden).toBe(false);
  });
});

describe('markGroupHasNoCondition', () => {
  it('считает условием и тип, и атрибут, а не только размер с датой', () => {
    expect(markGroupHasNoCondition(draft({ kind: 'files' }))).toBe(false);
    expect(markGroupHasNoCondition(draft({ readOnly: 'yes' }))).toBe(false);
    expect(markGroupHasNoCondition(draft({ modifiedAfter: '2026-12-01' }))).toBe(false);
    expect(markGroupHasNoCondition(draft({ sizeUnit: 'gib' }))).toBe(true);
  });
});

describe('markGroupProblems', () => {
  it('пустые поля ошибкой не считает', () => {
    expect(markGroupProblems(draft())).toEqual([]);
  });

  it('называет неразборчивое поле размера по имени', () => {
    expect(markGroupProblems(draft({ minSize: 'пара' }))).toEqual(['«Размер от»: «пара» — не число']);
    expect(markGroupProblems(draft({ maxSize: '-1' }))).toEqual(['«Размер до»: «-1» — не число']);
  });

  it('неразборчивое поле даты отличает от поля размера', () => {
    expect(markGroupProblems(draft({ modifiedAfter: '15.11.2026' }))).toEqual([
      '«Изменён не раньше»: «15.11.2026» — не дата',
    ]);
    expect(markGroupProblems(draft({ modifiedBefore: 'вчера' }))).toEqual(['«Изменён не позже»: «вчера» — не дата']);
  });

  it('перевёрнутый диапазон дат называет отдельной строкой', () => {
    expect(markGroupProblems(draft({ modifiedAfter: '2026-12-01', modifiedBefore: '2026-11-01' }))).toEqual([
      'Границы дат перевёрнуты: «не раньше» позже «не позже»',
    ]);
  });

  it('собирает все битые поля за один проход', () => {
    expect(markGroupProblems(draft({ minSize: 'abc', modifiedBefore: 'xyz' }))).toEqual([
      '«Размер от»: «abc» — не число',
      '«Изменён не позже»: «xyz» — не дата',
    ]);
  });

  it('равные границы диапазона переворотом не считает', () => {
    expect(markGroupProblems(draft({ modifiedAfter: '2026-12-01', modifiedBefore: '2026-12-01' }))).toEqual([]);
  });

  it('битое число в поле размера условием не становится', () => {
    const filter = markGroupDraftToFilter(draft({ minSize: 'пара' }));
    expect(filter.minSize).toBeNull();
    expect(markGroupProblems(draft({ minSize: 'пара' }))).toHaveLength(1);
  });
});

describe('entryProbe', () => {
  it('отдаёт списочные метаданные, а неизвестные признаки — null', () => {
    expect(entryProbe(file('a.txt', { size: 7, modified: 11, hidden: true, readOnly: true }))).toEqual({
      isDir: false,
      size: 7,
      modified: 11,
      hidden: true,
      system: null,
      readOnly: true,
      empty: null,
    });
  });

  it('каталог остаётся каталогом с пустыми метаданными', () => {
    const probe = entryProbe(file('sub', { isDir: true, size: null, modified: null }));
    expect(probe.isDir).toBe(true);
    expect(probe.size).toBeNull();
    expect(probe.empty).toBeNull();
  });
});

describe('applyMarkGroup', () => {
  const entries = [
    file('big.bin', { size: 5 * MIB }),
    file('small.txt', { size: 1024 }),
    file('sub', { isDir: true, size: null, modified: null }),
    file('gone.tmp', { size: null, modified: null, unavailable: true }),
  ];

  it('отмечает подходящие файлы страницы и оставляет прежние отметки', () => {
    const current = new Set([entries[1]!.path]);
    const outcome = applyMarkGroup(
      entries,
      markGroupDraftToFilter(draft({ kind: 'files', minSize: '1', sizeUnit: 'mib' })),
      'add',
      current,
    );
    expect(outcome.matched).toBe(1);
    expect(outcome.changed).toBe(1);
    expect([...outcome.paths].sort()).toEqual([entries[0]!.path, entries[1]!.path].sort());
  });

  it('снятие убирает отметку только с отмеченных подходящих строк', () => {
    const current = new Set([entries[0]!.path, entries[2]!.path]);
    const outcome = applyMarkGroup(
      entries,
      markGroupDraftToFilter(draft({ kind: 'files', maxSize: '10', sizeUnit: 'gib' })),
      'remove',
      current,
    );
    expect(outcome.matched).toBe(2);
    expect(outcome.changed).toBe(1);
    expect(outcome.paths.has(entries[0]!.path)).toBe(false);
    expect(outcome.paths.has(entries[2]!.path)).toBe(true);
  });

  it('границы размера не отсеивают каталоги', () => {
    const outcome = applyMarkGroup(
      entries,
      markGroupDraftToFilter(draft({ minSize: '1', sizeUnit: 'gib' })),
      'add',
      new Set(),
    );
    expect([...outcome.paths]).toEqual([entries[2]!.path]);
    expect(outcome.matched).toBe(1);
  });

  it('строка без снятого размера под условие размера не попадает', () => {
    const outcome = applyMarkGroup(
      [entries[3]!],
      markGroupDraftToFilter(draft({ maxSize: '10', sizeUnit: 'gib' })),
      'add',
      new Set(),
    );
    expect(outcome.matched).toBe(0);
    expect(outcome.paths.size).toBe(0);
  });

  it('повторная отметка той же группы меняет ноль строк', () => {
    const filter = markGroupDraftToFilter(draft({ kind: 'files' }));
    const first = applyMarkGroup(entries, filter, 'add', new Set());
    const second = applyMarkGroup(entries, filter, 'add', first.paths);
    expect(first.changed).toBe(3);
    expect(second.changed).toBe(0);
    expect(second.matched).toBe(3);
    expect([...second.paths].sort()).toEqual([...first.paths].sort());
  });

  it('атрибут скрытого читается по строке страницы, а не по показанному списку', () => {
    const hiddenFile = file('secret.dat', { hidden: true, size: 4096 });
    const outcome = applyMarkGroup(
      [entries[1]!, hiddenFile],
      markGroupDraftToFilter(draft({ hidden: 'yes' })),
      'add',
      new Set(),
    );
    expect([...outcome.paths]).toEqual([hiddenFile.path]);
  });

  it('дата проверяется только у файлов: каталог без времени остаётся', () => {
    const outcome = applyMarkGroup(
      entries,
      markGroupDraftToFilter(draft({ modifiedAfter: '2026-12-01' })),
      'add',
      new Set(),
    );
    expect(outcome.matched).toBe(1);
    expect([...outcome.paths]).toEqual([entries[2]!.path]);

    // Обратный вход: граница раньше дат страницы — файлы подходят, и проверка
    // утверждает не только молчание отсеивания.
    const inside = applyMarkGroup(
      entries,
      markGroupDraftToFilter(draft({ modifiedAfter: '2026-11-01' })),
      'add',
      new Set(),
    );
    expect(inside.matched).toBe(3);
  });

  it('пустой результат не отдаёт тот же набор, что пришёл', () => {
    const current = new Set([entries[0]!.path]);
    const outcome = applyMarkGroup(entries, markGroupDraftToFilter(draft({ kind: 'dirs', hidden: 'yes' })), 'add', current);
    expect(outcome.matched).toBe(0);
    expect(outcome.paths).not.toBe(current);
    expect([...outcome.paths]).toEqual([...current]);
  });

  it('пустой список страницы ничего не меняет', () => {
    const current = new Set([entries[0]!.path]);
    const outcome = applyMarkGroup([], markGroupDraftToFilter(draft({ kind: 'files' })), 'add', current);
    expect(outcome).toEqual({ paths: current, matched: 0, changed: 0 });
  });
});

describe('markGroupLog', () => {
  const entries = [
    file('a.txt', { size: 2 * MIB }),
    file('b.bin', { size: 9 * MIB }),
    file('sub', { isDir: true, size: null }),
  ];
  const filter = markGroupDraftToFilter(draft({ kind: 'files', minSize: '1', sizeUnit: 'mib' }));

  it('пустую выборку называет предупреждением с числом строк страницы', () => {
    const empty = markGroupDraftToFilter(draft({ kind: 'dirs', hidden: 'yes' }));
    const outcome = applyMarkGroup(entries, empty, 'add', new Set());
    const log = markGroupLog('add', empty, outcome, entries.length, 0, false);
    expect(log.level).toBe('warning');
    expect(log.text).toBe('Группа: ни одна строка не подходит · только каталоги · скрытый: да · строк 3');
  });

  it('печатает отмеченные, подходящие и объём страницы рядом с условиями', () => {
    const outcome = applyMarkGroup(entries, filter, 'add', new Set());
    expect(outcome.changed).toBe(2);
    expect(markGroupLog('add', filter, outcome, entries.length, 0, false).text).toBe(
      `Группа: отмечено 2 из 3 строк, подошло 2 · ${CONDITIONS}`,
    );
  });

  it('отличает снятие от отметки в той же строке', () => {
    const marked = new Set(entries.map((item) => item.path));
    const outcome = applyMarkGroup(entries, filter, 'remove', marked);
    expect(markGroupLog('remove', filter, outcome, entries.length, 0, false).text).toBe(
      `Группа: снято 2 из 3 строк, подошло 2 · ${CONDITIONS}`,
    );
  });

  it('говорит «отмечать нечего», когда группа уже отмечена целиком', () => {
    const marked = new Set([entries[0]!.path, entries[1]!.path]);
    const outcome = applyMarkGroup(entries, filter, 'add', marked);
    const log = markGroupLog('add', filter, outcome, entries.length, 0, false);
    expect(log.level).toBe('warning');
    expect(log.text).toBe(`Группа: подошло 2 из 3 строк, отмечать нечего · ${CONDITIONS}`);
    expect(outcome.changed).toBe(0);
  });

  it('в режиме снятия та же группа называет «снимать нечего»', () => {
    // Отмечен только каталог, а фильтр идёт по файлам: снимать нечего, хотя
    // строки под условия на странице есть.
    const marked = new Set([entries[2]!.path]);
    const outcome = applyMarkGroup(entries, filter, 'remove', marked);
    const log = markGroupLog('remove', filter, outcome, entries.length, 0, false);
    expect(log.text).toBe(`Группа: подошло 2 из 3 строк, снимать нечего · ${CONDITIONS}`);
    expect(outcome.changed).toBe(0);
    expect(outcome.paths).toEqual(marked);
  });

  it('строка журнала называет условия, а не только числа', () => {
    const outcome = applyMarkGroup(entries, filter, 'add', new Set());
    const log = markGroupLog('add', filter, outcome, entries.length, 0, false);
    expect(log.text.includes(CONDITIONS)).toBe(true);
  });

  it('окно группы передаёт охват в общую форму итога', () => {
    const outcome = applyMarkGroup(entries, filter, 'add', new Set());
    expect(markGroupLog('add', filter, outcome, entries.length, 7, false).text).toBe(
      `Группа: отмечено 2 из 3 строк, подошло 2 · ${CONDITIONS} · вне страницы ещё 7 объектов`,
    );
    expect(markGroupLog('add', filter, outcome, entries.length, 7, true).text).toBe(
      `Группа: отмечено 2 из 3 строк, подошло 2 · ${CONDITIONS} · область «весь каталог» снята`,
    );
  });
});

type AddTally = MarkTallyBody & { mode: MarkGroupMode; changed: number };
type FlipTally = MarkTallyBody & { mode: 'invert'; added: number; removed: number };

/// Черновик итога для одного режима отметки: сторона ровно одна, поэтому и
/// счётчик один — вторая величина у этого члена объединения не существует.
function tally(overrides: Partial<AddTally> = {}): AddTally {
  return {
    subject: 'Группа',
    conditions: 'только файлы',
    mode: 'add',
    changed: 2,
    matched: 2,
    total: 4,
    outside: 0,
    scopeDropped: false,
    ...overrides,
  };
}

/// Черновик итога инверсии: одна команда меняет строки в обе стороны, поэтому
/// здесь оба числа.
function invertTally(overrides: Partial<FlipTally> = {}): FlipTally {
  return {
    subject: 'Инверсия',
    conditions: 'только файлы',
    mode: 'invert',
    added: 2,
    removed: 1,
    matched: 3,
    total: 4,
    outside: 0,
    scopeDropped: false,
    ...overrides,
  };
}

describe('markTallyLog', () => {
  it('общая форма итога ставит название команды в начало строки', () => {
    expect(markTallyLog(invertTally({ added: 1, removed: 3, matched: 4 })).text).toBe(
      'Инверсия: отмечено 1, снято 3 из 4 строк, подошло 4 · только файлы',
    );
    expect(markTallyLog(tally({ subject: 'Расширение', conditions: '.txt' })).text).toBe(
      'Расширение: отмечено 2 из 4 строк, подошло 2 · .txt',
    );
  });

  it('охват называет одним из двух: число строк вне страницы либо снятую область', () => {
    expect(markTallyLog(tally({ outside: 5 })).text).toBe(
      'Группа: отмечено 2 из 4 строк, подошло 2 · только файлы · вне страницы ещё 5 объектов',
    );
    expect(markTallyLog(tally({ outside: 5, scopeDropped: true })).text).toBe(
      'Группа: отмечено 2 из 4 строк, подошло 2 · только файлы · область «весь каталог» снята',
    );
    // Граница «одна строка вне страницы»: перевёрнутый знак в сравнении молчал бы
    // ровно на ней, а не на круглом числе.
    expect(markTallyLog(tally({ outside: 1 })).text).toBe(
      'Группа: отмечено 2 из 4 строк, подошло 2 · только файлы · вне страницы ещё 1 объект',
    );
  });

  it('хвоста про охват нет, когда страница целая и область не снималась', () => {
    const text = markTallyLog(tally()).text;
    expect(text).toBe('Группа: отмечено 2 из 4 строк, подошло 2 · только файлы');
    expect(text.includes('вне страницы')).toBe(false);
    expect(text.includes('снята')).toBe(false);
  });

  it('инверсия печатает нулевую сторону вместо пустого съёма', () => {
    // Инверсия переворачивает каждую подошедшую строку, поэтому ветки «менять
    // нечего» у неё нет: нулевое снятие — это факт, а не отказ.
    const log = markTallyLog(invertTally({ added: 3, removed: 0, matched: 3 }));
    expect(log.level).toBe('info');
    expect(log.text).toBe('Инверсия: отмечено 3, снято 0 из 4 строк, подошло 3 · только файлы');
    expect(log.text.includes('нечего')).toBe(false);
  });

  it('пустой съём на недогруженной странице называет и остаток строк', () => {
    expect(markTallyLog(tally({ changed: 0, matched: 2, outside: 7 })).text).toBe(
      'Группа: подошло 2 из 4 строк, отмечать нечего · только файлы · вне страницы ещё 7 объектов',
    );
    expect(markTallyLog(tally({ changed: 0, matched: 2, outside: 7, scopeDropped: true })).text).toBe(
      'Группа: подошло 2 из 4 строк, отмечать нечего · только файлы · область «весь каталог» снята',
    );
  });

  it('пустой выборке тоже нужен охват: область снимается и без подходящих строк', () => {
    const page = markTallyLog(tally({ matched: 0, changed: 0, outside: 9 }));
    expect(page.level).toBe('warning');
    expect(page.text).toBe('Группа: ни одна строка не подходит · только файлы · строк 4 · вне страницы ещё 9 объектов');
    const dropped = markTallyLog(tally({ matched: 0, changed: 0, outside: 9, scopeDropped: true }));
    expect(dropped.text).toBe('Группа: ни одна строка не подходит · только файлы · строк 4 · область «весь каталог» снята');
    // Целая страница без снятой области остаётся голой: «вне страницы ещё 0 объектов»
    // читалось бы как сомнение в собственном счётчике.
    expect(markTallyLog(tally({ matched: 0, changed: 0 })).text).toBe(
      'Группа: ни одна строка не подходит · только файлы · строк 4',
    );
    expect(markTallyLog(invertTally({ matched: 0, added: 0, removed: 0 })).text).toBe(
      'Инверсия: ни одна строка не подходит · только файлы · строк 4',
    );
  });

  it('изменение отметки решает уровень: предупреждение без изменённых строк', () => {
    expect(markTallyLog(tally({ changed: 0 })).level).toBe('warning');
    expect(markTallyLog(tally({ mode: 'remove', changed: 0 })).level).toBe('warning');
    expect(markTallyLog(tally({ mode: 'remove', changed: 2 })).text).toBe(
      'Группа: снято 2 из 4 строк, подошло 2 · только файлы',
    );
    expect(markTallyLog(invertTally({ added: 1, removed: 1 })).level).toBe('info');
  });
});

describe('markGroupButtonHint', () => {
  it('отсутствующие условия называет вместо подсказки к действию', () => {
    expect(markGroupButtonHint('add', draft())).toBe(
      'Не задано ни одного условия: отметка по группе ничего бы не изменила',
    );
  });

  it('подсказка отметки перечисляет условия и границу размера по файлам', () => {
    const hint = markGroupButtonHint('add', draft({ kind: 'files', minSize: '1', sizeUnit: 'mib' }));
    expect(hint.startsWith(`Добавить к выделению строки страницы каталога, подходящие под: ${CONDITIONS}.`)).toBe(true);
    expect(hint.includes('Размер и дата проверяются только у файлов')).toBe(true);
  });

  it('подсказка снятия начинается с другого глагола', () => {
    const withCondition = draft({ kind: 'files' });
    expect(markGroupButtonHint('remove', withCondition).startsWith('Убрать из выделения')).toBe(true);
    expect(markGroupButtonHint('add', withCondition).startsWith('Убрать из выделения')).toBe(false);
  });

  it('битое поле остаётся вне перечня условий', () => {
    const hint = markGroupButtonHint('add', draft({ kind: 'files', minSize: 'пара' }));
    expect(hint.includes('размер')).toBe(false);
    expect(markGroupHasNoCondition(draft({ kind: 'files', minSize: 'пара' }))).toBe(false);
  });
});
