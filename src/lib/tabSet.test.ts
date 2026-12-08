import { describe, expect, it } from 'vitest';
import { acceptTabSet, isPathLine, tabSetLines } from './tabSet';

describe('набор вкладок как файл (TC 2.7, #229)', () => {
  // Распознаватель общий у двух форматов файлов (#229 (д) и #349), поэтому у него
  // есть собственный признак: без прямой проверки снятие `macmini:` из списка слоёв
  // молчало бы — обе читалки принимают его через `isRemotePath`.
  it('распознаватель принимает абсолютную форму обеих ОС и адрес хоста', () => {
    expect(
      ['/', '\\', '/tmp/a', 'C:/work', 'C:\\work', '\\\\server\\share', 'macmini:/tmp', 'macmini:'].map(isPathLine),
    ).toEqual([true, true, true, true, true, true, true, true]);
  });

  it('распознаватель отказывает относительной строке, домашней форме и диску без разделителя', () => {
    expect(['', 'tmp/logs', '~/Downloads', 'документы', 'C:work', 'macmini'].map(isPathLine)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it('строки идут в порядке вкладок', () => {
    expect(tabSetLines([{ path: '/tmp/b' }, { path: '/tmp/a' }])).toEqual(['/tmp/b', '/tmp/a']);
  });

  it('повтор пути сворачивается в первое вхождение, пустой путь не попадает в файл', () => {
    expect(tabSetLines([{ path: '/tmp/a' }, { path: '/tmp/a' }, { path: '' }, { path: '/tmp/c' }])).toEqual([
      '/tmp/a',
      '/tmp/c',
    ]);
  });

  it('принимаются абсолютные пути обеих семейств ОС и удалённая форма', () => {
    const accepted = acceptTabSet([
      '/tmp/a',
      'C:\\work\\logs',
      'D:/tmp/b',
      '\\\\server\\share',
      'macmini:/tmp',
      'macmini:',
    ]);
    expect(accepted).toEqual({
      paths: ['/tmp/a', 'C:\\work\\logs', 'D:/tmp/b', '\\\\server\\share', 'macmini:/tmp', 'macmini:'],
      duplicates: 0,
      invalid: 0,
    });
  });

  it('относительная строка и домашняя форма отклоняются со счётчиком', () => {
    const accepted = acceptTabSet(['tmp/logs', '~/Downloads', '..', 'документы']);
    expect(accepted.paths).toEqual([]);
    expect(accepted.duplicates).toBe(0);
    expect(accepted.invalid).toBe(4);
  });

  it('строка с двоеточием в имени каталога остаётся локальным путём', () => {
    // `isRemotePath` бережёт именно это: `/tmp/backups:2026` — каталог, а не хост.
    const accepted = acceptTabSet(['/tmp/backups:2026']);
    expect(accepted.paths).toEqual(['/tmp/backups:2026']);
    expect(accepted.invalid).toBe(0);
  });

  it('повторы считаются дубликатами, мусор — отдельно, пустая строка игнорируется', () => {
    // Пустые строки снимает читатель (`import_tab_set`), здесь они не должны
    // превращаться ни в каталог, ни в счётчик отклонённого.
    const accepted = acceptTabSet(['/tmp/a', '  /tmp/a  ', '', '   ', 'мусор']);
    expect(accepted.paths).toEqual(['/tmp/a']);
    expect(accepted.duplicates).toBe(1);
    expect(accepted.invalid).toBe(1);
  });

  it('пробелы по краям снимаются, внутренняя часть пути остаётся', () => {
    expect(acceptTabSet(['  /tmp/мой каталог  ']).paths).toEqual(['/tmp/мой каталог']);
  });

  it('круг через файл сохраняет набор без изменений', () => {
    const tabs = [{ path: 'macmini:/tmp' }, { path: 'C:\\work' }, { path: 'macmini:/tmp' }];
    expect(acceptTabSet(tabSetLines(tabs)).paths).toEqual(['macmini:/tmp', 'C:\\work']);
  });
});
