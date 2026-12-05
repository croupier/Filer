import { describe, expect, it } from 'vitest';
import {
  compareSummary,
  compareTotals,
  hiddenSamePaths,
  isMarked,
  markedEntries,
  markedPaths,
  nextDifferenceIndex,
  verdictMap,
} from './compare';
import type { CompareCounts, CompareRow, CompareSide, CompareVerdict } from '../types';

function row(name: string, verdict: CompareVerdict, root = 'D:\\a', over: Partial<CompareRow> = {}): CompareRow {
  return {
    path: `${root}\\${name}`,
    name,
    isDir: false,
    size: 4,
    modified: 1_700_000_000_000,
    readOnly: false,
    verdict,
    ...over,
  };
}

function side(over: Partial<CompareSide> & { rows?: CompareRow[] } = {}): CompareSide {
  const rows = over.rows ?? [];
  const counts: CompareCounts = {
    same: rows.filter((item) => item.verdict === 'same').length,
    onlyHere: rows.filter((item) => item.verdict === 'only_here').length,
    newer: rows.filter((item) => item.verdict === 'newer').length,
    older: rows.filter((item) => item.verdict === 'older').length,
    sizeOnly: rows.filter((item) => item.verdict === 'size_only').length,
    conflict: rows.filter((item) => item.verdict === 'conflict').length,
    missingThere: over.missing?.length ?? 0,
  };
  return {
    root: over.root ?? 'D:\\a',
    rows,
    missing: over.missing ?? [],
    counts,
    truncated: over.truncated ?? false,
  };
}

describe('правила выделения после сравнения каталогов', () => {
  it('отмечает отсутствующий, более новый и конфликт — и только их', () => {
    expect(isMarked('only_here')).toBe(true);
    expect(isMarked('newer')).toBe(true);
    expect(isMarked('conflict')).toBe(true);
    // «старше» и «тот же час, другой размер» донор не отмечает (options_compare.htm).
    expect(isMarked('older')).toBe(false);
    expect(isMarked('size_only')).toBe(false);
    expect(isMarked('same')).toBe(false);
    expect(isMarked(undefined)).toBe(false);
  });

  it('ключит вердикты абсолютным путём своей стороны', () => {
    const left = side({ rows: [row('note.txt', 'newer', 'D:\\a')] });
    const right = side({ rows: [row('note.txt', 'older', 'D:\\b')] });
    expect(verdictMap(left).get('D:\\a\\note.txt')).toBe('newer');
    expect(verdictMap(right).has('D:\\a\\note.txt')).toBe(false);
    expect(verdictMap(right).get('D:\\b\\note.txt')).toBe('older');
  });

  it('список отмеченных сохраняет порядок строк и отсеивает прочие корзины', () => {
    const checked = side({
      rows: [
        row('a.txt', 'same'),
        row('b.txt', 'only_here'),
        row('c.txt', 'older'),
        row('d.txt', 'newer'),
        row('e.txt', 'size_only'),
        row('f.txt', 'conflict'),
      ],
    });
    expect(markedPaths(checked)).toEqual(['D:\\a\\b.txt', 'D:\\a\\d.txt', 'D:\\a\\f.txt']);
  });

  it('отмеченная строка становится объектом списка целиком', () => {
    const checked = side({
      rows: [
        row('a.txt', 'same'),
        row('b.txt', 'newer', 'D:\\a', { size: 7, modified: 1_900_000_000_000, readOnly: true }),
        row('dir', 'only_here', 'D:\\a', { isDir: true, size: null }),
        row('c.tar.gz', 'conflict'),
      ],
    });
    const entries = markedEntries(checked);
    expect(entries.map((entry) => entry.path)).toEqual(['D:\\a\\b.txt', 'D:\\a\\dir', 'D:\\a\\c.tar.gz']);
    // Размер и время переходят как есть: вне загруженной страницы это единственный
    // источник, из которого панель узнаёт объект переноса.
    expect(entries[0]).toMatchObject({ size: 7, modified: 1_900_000_000_000, readOnly: true, isDir: false });
    // У каталога размера нет — прочерк в списке, а не ноль.
    expect(entries[1]).toMatchObject({ isDir: true, size: null, extension: null });
    // Расширение — последний сегмент имени, как в сборке находок.
    expect(entries[2]!.extension).toBe('gz');
    expect(entries.every((entry) => !entry.unavailable && !entry.hidden)).toBe(true);
    // Порядок совпадает с `markedPaths`: второй источник порядка не заводится.
    expect(markedPaths(checked)).toEqual(entries.map((entry) => entry.path));
  });

  it('режим «скрыть одинаковые» трогает ровно same', () => {
    const checked = side({
      rows: [
        row('a.txt', 'same'),
        row('b.txt', 'only_here'),
        row('c.txt', 'older'),
        row('g.txt', 'size_only'),
      ],
    });
    const hidden = hiddenSamePaths(checked);
    expect([...hidden]).toEqual(['D:\\a\\a.txt']);
    // Строки, которых нет в ответе сравнения (появились позже), не скрываются.
    expect(hidden.has('D:\\a\\fresh.txt')).toBe(false);
    expect(hidden.has('D:\\a\\c.txt')).toBe(false);
  });

  it('сводка считает различия как сумму выделенных корзин', () => {
    const checked = side({
      rows: [
        row('a.txt', 'same'),
        row('b.txt', 'only_here'),
        row('c.txt', 'only_here'),
        row('d.txt', 'newer'),
        row('e.txt', 'older'),
        row('f.txt', 'size_only'),
        row('g.txt', 'conflict'),
      ],
      missing: [{ path: 'D:\\b\\gone.txt', name: 'gone.txt', isDir: false }],
    });
    expect(compareTotals(checked)).toEqual({
      differences: 4,
      same: 1,
      sizeOnly: 1,
      conflict: 1,
      missingThere: 1,
    });
  });

  it('строка сводки называет все корзины и неполноту', () => {
    const flat = side({ rows: [row('b.txt', 'only_here'), row('e.txt', 'size_only')] });
    const text = compareSummary(flat, false);
    expect(text).toContain('в этом каталоге');
    expect(text).toContain('отмечено 1');
    expect(text).toContain('размер разный при том же времени 1');
    // Пустые корзины в текст не лезут.
    expect(text).not.toContain('старше');
    expect(text).not.toContain('каталог против файла');
    expect(text).not.toContain('усечён');

    const deep = side({ rows: [row('d.txt', 'newer'), row('c.txt', 'older')], truncated: true });
    const deepText = compareSummary(deep, true);
    expect(deepText).toContain('с подкаталогами');
    expect(deepText).toContain('старше 1');
    expect(deepText).toContain('усечён');
  });
});

describe('переход к следующему отличию', () => {
  const rows = [
    row('a.txt', 'same'),
    row('b.txt', 'only_here'),
    row('c.txt', 'older'),
    row('d.txt', 'newer'),
    row('e.txt', 'same'),
  ];
  const checked = side({ rows });
  const paths = rows.map((item) => item.path);
  const verdicts = verdictMap(checked);

  it('идёт вперёд по кругу', () => {
    expect(nextDifferenceIndex(paths, verdicts, 0)).toBe(1);
    expect(nextDifferenceIndex(paths, verdicts, 1)).toBe(3);
    // После последнего различия — снова первое, а не молчание.
    expect(nextDifferenceIndex(paths, verdicts, 3)).toBe(1);
  });

  it('идёт назад по кругу', () => {
    expect(nextDifferenceIndex(paths, verdicts, 3, false)).toBe(1);
    expect(nextDifferenceIndex(paths, verdicts, 1, false)).toBe(3);
  });

  it('не находит различий, если их нет', () => {
    const equal = [row('a.txt', 'same'), row('c.txt', 'older'), row('e.txt', 'size_only')];
    expect(nextDifferenceIndex(equal.map((item) => item.path), verdictMap(side({ rows: equal })), 0)).toBeNull();
  });

  it('пропускает строки без вердикта и не падает на пустом списке', () => {
    const mixed = [...paths, 'D:\\a\\позже.txt'];
    expect(nextDifferenceIndex(mixed, verdicts, 4)).toBe(1);
    expect(nextDifferenceIndex([], verdicts, 0)).toBeNull();
    // Курсор за концом страницы приводится внутрь: отсчёт от последней строки.
    expect(nextDifferenceIndex(paths, verdicts, 99)).toBe(1);
  });
});
