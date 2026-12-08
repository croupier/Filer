import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../types';
import type { MarkGroupOutcome } from './markGroup';
import {
  numpadSelectionAction,
  wholeMarkFilter,
  wholeMarkLog,
  wholeMarkOutcome,
  type MarkTarget,
  type NumpadKeyEvent,
} from './numpadSelection';

function file(name: string, overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    name,
    path: `/tmp/filer-x-check/${name}`,
    isDir: false,
    size: 1024,
    modified: Date.UTC(2026, 10, 15),
    readOnly: false,
    hidden: false,
    extension: name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : null,
    unavailable: false,
    ...overrides,
  };
}

function dir(name: string): FileEntry {
  return file(name, { isDir: true, size: null, modified: null, extension: null });
}

/// У события цифровой группы все пять признаков модификаторов обязательны: таблица
/// ветвится по ним, и пропущенный флаг означал бы «свободное» сочетание.
function key(code: string, modifiers: Partial<Omit<NumpadKeyEvent, 'code'>> = {}): NumpadKeyEvent {
  return { code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...modifiers };
}

function outcome(paths: string[], matched: number, changed: number): MarkGroupOutcome {
  return { paths: new Set<string>(paths), matched, changed };
}

describe('таблица клавиш цифровой группы (#350)', () => {
  it('голые Num+ и Num− зовут окно группы с составом «файлы и каталоги»', () => {
    expect(numpadSelectionAction(key('NumpadAdd'))).toEqual({ kind: 'group', mode: 'add', target: 'all' });
    expect(numpadSelectionAction(key('NumpadSubtract'))).toEqual({
      kind: 'group',
      mode: 'remove',
      target: 'all',
    });
  });

  it('Shift у окна группы меняет только предзаполку состава', () => {
    expect(numpadSelectionAction(key('NumpadAdd', { shiftKey: true }))).toEqual({
      kind: 'group',
      mode: 'add',
      target: 'files',
    });
    expect(numpadSelectionAction(key('NumpadSubtract', { shiftKey: true }))).toEqual({
      kind: 'group',
      mode: 'remove',
      target: 'files',
    });
  });

  it('Ctrl+Num+ совпадает с Ctrl+A, и meta ведёт себя так же', () => {
    // Донор: «Press Ctrl and the Num + … or choose Select all from the menu Mark» —
    // это команда на весь каталог, а не на загруженную страницу.
    expect(numpadSelectionAction(key('NumpadAdd', { ctrlKey: true }))).toEqual({ kind: 'all' });
    expect(numpadSelectionAction(key('NumpadAdd', { metaKey: true }))).toEqual({ kind: 'all' });
  });

  it('Ctrl+Shift+Num+ добавляет страницу только файлами', () => {
    expect(numpadSelectionAction(key('NumpadAdd', { ctrlKey: true, shiftKey: true }))).toEqual({
      kind: 'whole',
      mode: 'add',
      target: 'files',
    });
  });

  it('Ctrl+Num− снимает и файлы, и каталоги, а Ctrl+Shift снимает только файлы', () => {
    // Дословно донор: «Ctrl+Num - ALWAYS unselects all files and folders»,
    // «Ctrl+Shift+Num - always unselects just the files».
    expect(numpadSelectionAction(key('NumpadSubtract', { ctrlKey: true }))).toEqual({
      kind: 'whole',
      mode: 'remove',
      target: 'all',
    });
    expect(numpadSelectionAction(key('NumpadSubtract', { ctrlKey: true, shiftKey: true }))).toEqual({
      kind: 'whole',
      mode: 'remove',
      target: 'files',
    });
  });

  it('Num* обращает страницу, Shift+Num* обращает только файлы', () => {
    expect(numpadSelectionAction(key('NumpadMultiply'))).toEqual({ kind: 'invert', target: 'all' });
    expect(numpadSelectionAction(key('NumpadMultiply', { shiftKey: true }))).toEqual({
      kind: 'invert',
      target: 'files',
    });
  });

  it('Alt+Num± берут расширение под курсором, а Alt+Num− именно снимают', () => {
    expect(numpadSelectionAction(key('NumpadAdd', { altKey: true }))).toEqual({
      kind: 'extension',
      mode: 'add',
    });
    expect(numpadSelectionAction(key('NumpadSubtract', { altKey: true }))).toEqual({
      kind: 'extension',
      mode: 'remove',
    });
  });

  it('голая Num/ поднимает возврат снимка', () => {
    expect(numpadSelectionAction(key('NumpadDivide'))).toEqual({ kind: 'restore' });
  });

  it('сочетания, которых у донора нет, остаются свободными', () => {
    const free: NumpadKeyEvent[] = [
      key('NumpadMultiply', { ctrlKey: true }),
      key('NumpadMultiply', { altKey: true }),
      key('NumpadAdd', { ctrlKey: true, altKey: true }),
      key('NumpadSubtract', { ctrlKey: true, altKey: true }),
      key('NumpadAdd', { altKey: true, shiftKey: true }),
      key('NumpadSubtract', { altKey: true, shiftKey: true }),
      key('NumpadDivide', { shiftKey: true }),
      key('NumpadDivide', { ctrlKey: true }),
      key('NumpadDivide', { altKey: true }),
      key('NumpadDivide', { metaKey: true }),
    ];
    for (const event of free) expect(numpadSelectionAction(event)).toBeNull();
  });

  it('чужие клавиши не попадают ни в одну ветку', () => {
    // Черта, плюс и минус основной строки — знаки ввода, а не команды цифровой
    // группы; `Add` и `Subtract` с основной клавиатуры — то же самое.
    for (const code of ['Slash', 'Minus', 'Equal', 'Add', 'Subtract', 'Digit4', 'KeyA', 'Delete']) {
      expect(numpadSelectionAction(key(code))).toBeNull();
      expect(numpadSelectionAction(key(code, { ctrlKey: true, shiftKey: true }))).toBeNull();
    }
  });

  it('символ клавиши таблица не читает', () => {
    // Без NumLock та же клавиша отдаёт «Insert» вместо «+», поэтому символ не вход:
    // панель обязана реагировать на код, а быстрая прокрутка по «/» — не отмечать
    // группу. Проверка передаёт широкое событие, какое приходит из DOM.
    const withoutNumLock = { ...key('NumpadAdd'), key: 'Insert' };
    expect(numpadSelectionAction(withoutNumLock)).toEqual({ kind: 'group', mode: 'add', target: 'all' });
    const asDelete = { ...key('NumpadDivide'), key: 'Delete' };
    expect(numpadSelectionAction(asDelete)).toEqual({ kind: 'restore' });
    expect(numpadSelectionAction(key('Insert'))).toBeNull();
  });
});

describe('отметка «всё» по цифровой группе (#350)', () => {
  const rows: FileEntry[] = [file('a.txt'), dir('sub'), file('b.log')];
  const names = (set: Set<string>) => [...set].map((path) => path.split('/').pop());

  it('состав задаётся одним полем типа, без границ и атрибутов', () => {
    const all: MarkTarget = 'all';
    expect(wholeMarkFilter(all)).toEqual({
      minSize: null,
      maxSize: null,
      modifiedAfter: null,
      modifiedBefore: null,
      kind: 'any',
      emptyDirsOnly: false,
      excludeDirs: [],
      attributes: { hidden: null, system: null, readOnly: null },
    });
    expect(wholeMarkFilter('files').kind).toBe('files');
  });

  it('отметка «все» берёт каталог страницы, «только файлы» — нет', () => {
    const all = wholeMarkOutcome(rows, 'all', 'add', new Set<string>());
    expect([all.matched, all.changed]).toEqual([3, 3]);
    expect(names(all.paths)).toEqual(['a.txt', 'sub', 'b.log']);

    const onlyFiles = wholeMarkOutcome(rows, 'files', 'add', new Set<string>());
    expect([onlyFiles.matched, onlyFiles.changed]).toEqual([2, 2]);
    expect(onlyFiles.paths.has('/tmp/filer-x-check/sub')).toBe(false);
  });

  it('снятие «все» убирает и каталог, снятие «только файлы» оставляет его', () => {
    const current = new Set(rows.map((item) => item.path));
    const all = wholeMarkOutcome(rows, 'all', 'remove', current);
    expect([all.matched, all.changed, all.paths.size]).toEqual([3, 3, 0]);

    const onlyFiles = wholeMarkOutcome(rows, 'files', 'remove', current);
    expect([onlyFiles.matched, onlyFiles.changed]).toEqual([2, 2]);
    expect(names(onlyFiles.paths)).toEqual(['sub']);
  });

  it('подходящие строки считаются отдельно от изменивших отметку', () => {
    // Каталог уже отмечен, файлы нет: «подошло 3», а изменится 2 — без разделения
    // журнал обещал бы отметку там, где её не было.
    const marked = new Set(['/tmp/filer-x-check/sub']);
    const added = wholeMarkOutcome(rows, 'all', 'add', marked);
    expect([added.matched, added.changed]).toEqual([3, 2]);

    const nothing = wholeMarkOutcome(rows, 'all', 'add', new Set(rows.map((item) => item.path)));
    expect([nothing.matched, nothing.changed]).toEqual([3, 0]);
  });

  it('страница из одних каталогов под состав «только файлы» не даёт ни одной строки', () => {
    const dirs = [dir('one'), dir('two')];
    const empty = wholeMarkOutcome(dirs, 'files', 'add', new Set<string>());
    expect([empty.matched, empty.changed, empty.paths.size]).toEqual([0, 0, 0]);
  });

  it('отметка не трогает пути, которых на странице нет', () => {
    const outside = new Set(['/tmp/elsewhere/keep.txt']);
    const added = wholeMarkOutcome(rows, 'all', 'add', outside);
    expect(added.matched).toBe(3);
    expect(names(added.paths)).toEqual(['keep.txt', 'a.txt', 'sub', 'b.log']);
  });
});

describe('строка журнала отметки «всё» (#350)', () => {
  it('отметка называет глагол, счётчики и состав', () => {
    expect(wholeMarkLog('add', 'all', outcome([], 3, 2), 3, 0, false)).toEqual({
      text: 'Отметка: отмечено 2 из 3 строк, подошло 3 · файлы и каталоги',
      level: 'info',
    });
    expect(wholeMarkLog('remove', 'files', outcome([], 2, 0), 3, 0, false)).toEqual({
      text: 'Отметка: подошло 2 из 3 строк, снимать нечего · только файлы',
      level: 'warning',
    });
  });

  it('пустая выборка отказывает уровнем warning и называет строки страницы', () => {
    const line = wholeMarkLog('remove', 'files', outcome([], 0, 0), 7, 0, false);
    expect(line).toEqual({
      text: 'Отметка: ни одна строка не подходит · только файлы · строк 7',
      level: 'warning',
    });
    // Отметка «все» на непустой странице не даёт этого отказа: нулевой счётчик
    // здесь означал бы лишь отсутствие подходящих строк.
    expect(wholeMarkLog('add', 'all', outcome([], 1, 1), 1, 0, false).level).toBe('info');
  });

  it('отметка «без изменений» называется иначе, чем пустая выборка', () => {
    // Оба случая дают нулевое изменение, но причины разные: в первой строке
    // подошли 0 строк, во второй — все, и отмечать было нечего.
    expect(wholeMarkLog('add', 'all', outcome([], 3, 0), 3, 0, false).text).toBe(
      'Отметка: подошло 3 из 3 строк, отмечать нечего · файлы и каталоги',
    );
    expect(wholeMarkLog('add', 'all', outcome([], 0, 0), 3, 0, false).level).toBe('warning');
  });

  it('строки вне страницы называются числом объектов', () => {
    // Разделитель разрядов — тонкий пробел слоя `formatCount`, поэтому он назван
    // кодовой точкой, а не переписан пробелом.
    expect(wholeMarkLog('add', 'all', outcome([], 3, 3), 3, 1200, false).text).toBe(
      'Отметка: отмечено 3 из 3 строк, подошло 3 · файлы и каталоги · вне страницы ещё 1 200 объектов',
    );
    // Нулевой остаток фразу не печатает: «вне страницы ещё 0 объектов» читается
    // как сомнение в собственном счётчике.
    expect(wholeMarkLog('add', 'all', outcome([], 3, 3), 3, 0, false).text).not.toContain('вне страницы');
  });

  it('снятая область «весь каталог» вытесняет фразу о недогруженной странице', () => {
    const line = wholeMarkLog('add', 'files', outcome([], 2, 2), 3, 1200, true);
    expect(line.text).toBe('Отметка: отмечено 2 из 3 строк, подошло 2 · только файлы · область «весь каталог» снята');
    expect(line.text).not.toContain('вне страницы ещё');
    // Отказ по пустой выборке остаётся отказом: область там не при чём.
    expect(wholeMarkLog('add', 'files', outcome([], 0, 0), 3, 1200, true).level).toBe('warning');
  });
});
