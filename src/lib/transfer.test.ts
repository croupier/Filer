import { describe, expect, it } from 'vitest';
import { commonAncestor, multicopyTargets, structureBase } from './transfer';
import type { FileEntry } from '../types';

function entry(path: string, isDir = false): FileEntry {
  return {
    name: path.split(/[\\/]/).pop() ?? path,
    path,
    isDir,
    size: null,
    modified: null,
    readOnly: false,
    hidden: false,
    extension: null,
    unavailable: false,
  };
}

describe('база относительного переноса (TC 2.3)', () => {
  it('молчит, когда все объекты лежат в одном каталоге', () => {
    expect(structureBase([entry('/tmp/src/a.txt'), entry('/tmp/src/b.txt')])).toBe('');
    expect(structureBase([entry('/tmp/src/tree', true)])).toBe('');
    expect(structureBase([])).toBe('');
  });

  it('берёт общий предок, когда объекты из разных подкаталогов', () => {
    expect(structureBase([entry('/tmp/a/x.txt'), entry('/tmp/b/y.txt')])).toBe('/tmp');
    expect(structureBase([entry('/tmp/a/deep/x.txt'), entry('/tmp/a/b.txt')])).toBe('/tmp/a');
    // Разные ветки одного тома: база — корень, а не пустая строка.
    expect(structureBase([entry('/a/x.txt'), entry('/b/y.txt')])).toBe('/');
    // Один путь: его относительный путь от собственного родителя — то же имя,
    // поэтому перестройки структуры не происходит и вопрос не задаётся.
    expect(structureBase([entry('/tmp/a/deep/x.txt')])).toBe('');
  });

  it('сохраняет запись пути: диск, UNC и адрес SSH', () => {
    expect(structureBase([entry('C:\\base\\a\\x.txt'), entry('C:\\base\\b\\y.txt')])).toBe('C:\\base');
    expect(structureBase([entry('\\\\server\\share\\a\\x.txt'), entry('\\\\server\\share\\b\\y.txt')])).toBe(
      '\\\\server\\share',
    );
    expect(
      structureBase([
        entry('macmini:/srv/Отпуск/2024/IMG.jpg'),
        entry('macmini:/srv/Отпуск/2025/IMG.jpg'),
      ]),
    ).toBe('macmini:/srv/Отпуск');
    // Два разных хоста не имеют общего предка: остаётся плоский перенос.
    expect(
      structureBase([entry('macmini:/srv/a/x.txt'), entry('other:/srv/b/y.txt')]),
    ).toBe('');
  });

  it('общий предок считается и для одного пути', () => {
    expect(commonAncestor(['/tmp/a/x.txt', '/tmp/a/y.txt'])).toBe('/tmp/a');
    expect(commonAncestor(['/tmp/a/x.txt', '/other/b/y.txt'])).toBe('/');
    expect(commonAncestor([])).toBe('');
  });
});

describe('папки для выкладки во все выделенные (TC 2.3)', () => {
  it('требует минимум два выделенных каталога', () => {
    expect(multicopyTargets([entry('/dst/one', true), entry('/dst/two', true)])).toEqual([
      '/dst/one',
      '/dst/two',
    ]);
    expect(multicopyTargets([entry('/dst/one', true)])).toEqual([]);
    expect(multicopyTargets([entry('/dst/one', true), entry('/dst/a.txt')])).toEqual([]);
  });

  it('убирает повторы и пустые пути', () => {
    expect(multicopyTargets([entry('/dst/one', true), entry('/dst/one', true), entry('  ', true), entry('/dst/two', true)])).toEqual([
      '/dst/one',
      '/dst/two',
    ]);
  });
});
