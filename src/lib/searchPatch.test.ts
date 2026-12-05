import { describe, expect, it } from 'vitest';
import { parseQuery } from './matcher';
import type { SearchHit } from './files';
import type { Task } from '../types';
import {
  applyPatch,
  emptyPatch,
  patchAffectsList,
  patchFromTask,
  patchIsNoop,
  stalePatch,
  underPath,
} from './searchPatch';

/// Отдельная функция, а не `Partial<Task>`: союз дискриминантный, и развёрнутый
/// `over` даёт объект с полями сразу двух вариантов, который TS не принимает.
const copyTask = (destination = 'D:\\Свалка'): Task => ({
  kind: 'copy',
  sources: ['D:\\Проекты\\a.txt'],
  destination,
  overwrite: false,
  base: '',
  renamed: [],
});

const hit = (path: string, over: Partial<SearchHit> = {}): SearchHit => ({
  name: path.split(/[\\/]/).pop() as string,
  path,
  root: 'D:\\Проекты',
  isDir: false,
  size: 10,
  modified: 1_700_000_000_000,
  hidden: false,
  depth: 1,
  parent: path.split(/[\\/]/).slice(0, -1).join('\\'),
  ...over,
});

describe('patchFromTask', () => {
  it('удаление снимает строки и не делает список неполным', () => {
    const patch = patchFromTask({ kind: 'delete', paths: ['D:\\a\\b.txt', 'D:\\c'], permanent: false });
    expect(patch.removed).toEqual(['D:\\a\\b.txt', 'D:\\c']);
    expect(patch.touched).toEqual(['D:\\a', 'D:']);
    expect(patch.renamed).toEqual([]);
    expect(patch.incomplete).toBe(false);
  });

  it('перемещение снимает источник и помечает список неполным', () => {
    const patch = patchFromTask({
      kind: 'move',
      sources: ['D:\\a\\b.txt'],
      destination: 'D:\\b',
      overwrite: false,
      base: 'D:\\a',
      renamed: [],
    });
    expect(patch.removed).toEqual(['D:\\a\\b.txt']);
    expect(patch.touched).toEqual(['D:\\b', 'D:\\a']);
    expect(patch.incomplete).toBe(true);
  });

  it('копирование ничего не снимает: источник остаётся на месте', () => {
    const patch = patchFromTask(copyTask());
    expect(patch.removed).toEqual([]);
    expect(patch.touched).toEqual(['D:\\Свалка']);
    expect(patch.incomplete).toBe(true);
  });

  it('переименование одиночное и групповое даёт пары и родителя источника', () => {
    expect(patchFromTask({ kind: 'rename', from: 'D:\\a\\b.txt', to: 'D:\\a\\c.txt', overwrite: false })).toEqual({
      removed: [],
      renamed: [{ from: 'D:\\a\\b.txt', to: 'D:\\a\\c.txt' }],
      touched: ['D:\\a'],
      incomplete: false,
    });
    const group = patchFromTask({
      kind: 'rename_many',
      pairs: [
        { from: 'D:\\a\\1.txt', to: 'D:\\a\\x.txt', caseOnly: false },
        { from: 'D:\\b\\2.txt', to: 'D:\\b\\y.txt', caseOnly: false },
        { from: 'D:\\a\\3.txt', to: 'D:\\a\\z.txt', caseOnly: false },
      ],
    });
    expect(group.renamed).toHaveLength(3);
    expect(group.touched.sort()).toEqual(['D:\\a', 'D:\\b']);
    expect(group.incomplete).toBe(false);
  });

  it('создание, обновление метки и синхронизация только помечают неполноту', () => {
    expect(patchFromTask({ kind: 'mkdir', path: 'D:\\a\\new' })).toEqual({
      removed: [],
      renamed: [],
      touched: ['D:\\a'],
      incomplete: true,
    });
    expect(patchFromTask({ kind: 'touch', path: 'D:\\a\\b.txt', updateExisting: true }).incomplete).toBe(true);
    const sync = patchFromTask({
      kind: 'sync',
      source: 'D:\\src',
      destination: 'D:\\dst',
      delete: true,
      engine: 'robocopy',
      checksum: false,
    });
    expect(sync.removed).toEqual([]);
    expect(sync.touched).toEqual(['D:\\dst']);
    expect(sync.incomplete).toBe(true);
  });

  it('хеш, показ в проводнике и открытие не меняют список', () => {
    expect(patchIsNoop(patchFromTask({ kind: 'hash', paths: ['D:\\a'], algorithm: 'sha256' }))).toBe(true);
    expect(patchIsNoop(patchFromTask({ kind: 'reveal', path: 'D:\\a' }))).toBe(true);
    expect(patchIsNoop(patchFromTask({ kind: 'open', path: 'D:\\a' }))).toBe(true);
    expect(patchIsNoop(emptyPatch())).toBe(true);
  });
});

describe('stalePatch', () => {
  it('прерванная задача не снимает строк, но помечает неполноту', () => {
    const patch = stalePatch({ kind: 'delete', paths: ['D:\\a\\b.txt'], permanent: false });
    expect(patch.removed).toEqual([]);
    expect(patch.renamed).toEqual([]);
    expect(patch.touched).toEqual(['D:\\a']);
    expect(patch.incomplete).toBe(true);
  });

  it('прерванная группа переименований оставляет оба родителя в затронутых', () => {
    const patch = stalePatch({
      kind: 'rename_many',
      pairs: [{ from: 'D:\\a\\1.txt', to: 'D:\\b\\1.txt', caseOnly: false }],
    });
    expect(patch.touched).toEqual(['D:\\a', 'D:\\b']);
    expect(patchIsNoop(patch)).toBe(false);
  });

  it('хеш и показ в проводнике не устаревают даже при сбое', () => {
    expect(patchIsNoop(stalePatch({ kind: 'hash', paths: ['D:\\a'], algorithm: 'sha256' }))).toBe(true);
    expect(patchIsNoop(stalePatch({ kind: 'reveal', path: 'D:\\a' }))).toBe(true);
    expect(patchIsNoop(stalePatch({ kind: 'open', path: 'D:\\a' }))).toBe(true);
  });
});

describe('underPath', () => {
  it('разделитель не важен, корень и слэш на конце тоже', () => {
    expect(underPath('D:\\a\\b\\c.txt', 'D:/a/b')).toBe(true);
    expect(underPath('D:/a/b', 'D:\\a\\b\\')).toBe(true);
    expect(underPath('D:\\a', 'D:')).toBe(true);
    expect(underPath('D:\\ab', 'D:\\a')).toBe(false);
    expect(underPath('D:\\other', 'D:\\a')).toBe(false);
    expect(underPath('D:\\a', '')).toBe(false);
  });

  it('дубли слэшей из склейки пути не ломают сравнение', () => {
    expect(underPath('D:/a//b/c.txt', 'D://a/b')).toBe(true);
  });
});

describe('patchAffectsList', () => {
  const hits = [hit('D:\\Проекты\\Filer\\a.txt'), hit('D:\\Проекты\\b.log')];

  it('строка под снятием — список затрагивается, даже без флага неполноты', () => {
    const patch = { ...emptyPatch(), removed: ['D:/Проекты/b.log'] };
    expect(patchAffectsList(patch, hits, ['D:\\Проекты'])).toBe(true);
  });

  it('изменённый каталог внутри корня обхода делает список устаревшим', () => {
    const patch = patchFromTask(copyTask('D:\\Проекты\\Filer'));
    expect(patchAffectsList(patch, hits, ['D:\\Проекты'])).toBe(true);
  });

  it('изменённый каталог над корнем тоже: содержимое под корнем поменялось', () => {
    const patch = patchFromTask({ kind: 'mkdir', path: 'D:\\Проекты\\new' });
    expect(patchAffectsList({ ...patch, touched: ['D:\\'] }, hits, ['D:\\Проекты'])).toBe(true);
  });

  it('чужой каталог без попавших строк список не касается', () => {
    const patch = patchFromTask(copyTask('D:\\Отчёты'));
    expect(patchAffectsList(patch, hits, ['D:\\Проекты'])).toBe(false);
  });

  it('пустая правка не касается ничего, даже при совпадающем корне', () => {
    expect(patchAffectsList(emptyPatch(), hits, ['D:\\Проекты'])).toBe(false);
  });
});

describe('applyPatch', () => {
  it('пустая правка сохраняет строки как есть', () => {
    const hits = [hit('D:\\Проекты\\a.txt'), hit('D:\\Проекты\\b.log')];
    const result = applyPatch(hits, emptyPatch());
    expect(result.hits).toEqual(hits);
    expect(result).toEqual({ hits, dropped: 0, renamed: 0 });
  });

  it('снятая строка уходит, одноимённая из другого каталога остаётся', () => {
    const hits = [hit('D:\\Проекты\\src\\a.txt'), hit('D:\\Проекты\\docs\\a.txt')];
    const result = applyPatch(hits, { ...emptyPatch(), removed: ['D:/Проекты/src/a.txt'] });
    expect(result.hits.map((row) => row.path)).toEqual(['D:\\Проекты\\docs\\a.txt']);
    expect(result.dropped).toBe(1);
  });

  it('переименование меняет путь и имя, но не группу', () => {
    const hits = [hit('D:\\Проекты\\src\\a.txt', { parent: 'D:\\Проекты\\src' })];
    const result = applyPatch(hits, {
      ...emptyPatch(),
      renamed: [{ from: 'D:\\Проекты\\src\\a.txt', to: 'D:\\Проекты\\src\\b.txt' }],
    });
    expect(result.hits).toEqual([
      expect.objectContaining({ path: 'D:\\Проекты\\src\\b.txt', name: 'b.txt', parent: 'D:\\Проекты\\src' }),
    ]);
    expect(result.renamed).toBe(1);
    expect(result.dropped).toBe(0);
  });

  it('новое имя вне маски имени уходит из списка', () => {
    const hits = [hit('D:\\Проекты\\a.log'), hit('D:\\Проекты\\b.log')];
    const result = applyPatch(
      hits,
      { ...emptyPatch(), renamed: [{ from: 'D:\\Проекты\\a.log', to: 'D:\\Проекты\\a.txt' }] },
      parseQuery('*.log'),
    );
    expect(result.hits.map((row) => row.name)).toEqual(['b.log']);
    expect(result).toEqual(expect.objectContaining({ dropped: 1, renamed: 1 }));
  });

  it('объекты без изменений не теряют метаданные', () => {
    const hits = [hit('D:\\Проекты\\a.txt', { size: 4_096, hidden: true })];
    const result = applyPatch(hits, patchFromTask(copyTask()));
    expect(result.hits[0]).toEqual(hits[0]);
  });
});
