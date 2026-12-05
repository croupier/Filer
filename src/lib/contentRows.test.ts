import { describe, expect, it } from 'vitest';
import type { ContentHit } from './files';
import {
  CONTENT_LINE_HEIGHT,
  CONTENT_LINES_PER_ROW,
  contentDepth,
  contentHitCount,
  contentLinesHeight,
  contentListView,
  contentRows,
  mergeContentViews,
  patchContentIndex,
} from './contentRows';

const hit = (path: string, line: number, text = `закат ${line}`): ContentHit => ({ path, line, text });

describe('группировка находок по содержимому (TC 2.6)', () => {
  it('складывает совпадения одного файла в одну строку', () => {
    const rows = contentRows(
      [hit('/tmp/дерево/а.txt', 2), hit('/tmp/дерево/а.txt', 7), hit('/tmp/дерево/б.txt', 1)],
      '/tmp/дерево',
    );
    expect(rows.map((row) => row.name)).toEqual(['а.txt', 'б.txt']);
    expect(rows[0].lines.map((item) => item.line)).toEqual([2, 7]);
    expect(rows[0].hidden, 'полных строк меньше капа — прятать нечего').toBe(0);
  });

  it('прячет лишние совпадения и считает их', () => {
    const many = Array.from({ length: CONTENT_LINES_PER_ROW + 4 }, (_, index) =>
      hit('/tmp/дерево/а.txt', index + 1),
    );
    const rows = contentRows(many, '/tmp/дерево');
    expect(rows).toHaveLength(1);
    expect(rows[0].lines).toHaveLength(CONTENT_LINES_PER_ROW);
    expect(rows[0].hidden, 'свёрнутые совпадения не посчитаны').toBe(4);
  });

  it('нулевой кап оставляет файл без строк, но с числом совпадений', () => {
    const rows = contentRows([hit('/tmp/дерево/а.txt', 1), hit('/tmp/дерево/а.txt', 2)], '/tmp/дерево', 0);
    expect(rows[0].lines).toEqual([]);
    expect(rows[0].hidden).toBe(2);
  });

  it('повтор той же строки не становится вторым совпадением', () => {
    const rows = contentRows([hit('/tmp/дерево/а.txt', 3, 'раз'), hit('/tmp/дерево/а.txt', 3, 'раз')], '/tmp/дерево');
    expect(rows[0].lines).toHaveLength(1);
    expect(rows[0].hidden).toBe(0);
  });

  it('пустой путь не попадает в список', () => {
    const rows = contentRows([hit('', 1), hit('/tmp/дерево/а.txt', 1)], '/tmp/дерево');
    expect(rows.map((row) => row.path)).toEqual(['/tmp/дерево/а.txt']);
  });

  it('разносит одинаковые имена из разных папок', () => {
    const rows = contentRows(
      [hit('/tmp/a/x.txt', 1), hit('/tmp/b/x.txt', 1)],
      '/tmp',
    );
    expect(rows.map((row) => row.parent)).toEqual(['/tmp/a', '/tmp/b']);
    expect(rows.every((row) => row.name === 'x.txt')).toBe(true);
  });

  it('режет windows-путь по последнему разделителю', () => {
    const rows = contentRows([hit('D:\\Проекты\\src\\модуль.rs', 4)], 'D:\\Проекты');
    expect(rows[0].parent).toBe('D:\\Проекты\\src');
    expect(rows[0].name).toBe('модуль.rs');
    expect(rows[0].depth).toBe(1);
  });

  it('UNC-путь остаётся одним путём', () => {
    const rows = contentRows([hit('\\\\сервер\\шара\\каталог\\файл.txt', 9)], '\\\\сервер\\шара');
    expect(rows[0].parent).toBe('\\\\сервер\\шара\\каталог');
    expect(rows[0].name).toBe('файл.txt');
    expect(rows[0].depth).toBe(1);
  });

  it('файл в самом корне — нулевая глубина', () => {
    expect(contentDepth('/tmp/дерево', '/tmp/дерево/а.txt')).toBe(0);
    expect(contentDepth('/tmp/дерево', '/tmp/дерево/a/b/а.txt')).toBe(2);
    // Слэши обходчик мог отдать смешанными.
    expect(contentDepth('D:\\Проекты', 'D:/Проекты/a/b/а.txt')).toBe(2);
  });

  it('путь вне корня не получает выдуманной глубины', () => {
    expect(contentDepth('/tmp/дерево', '/другой/а.txt')).toBe(0);
    expect(contentDepth('', '/tmp/а.txt')).toBe(0);
  });

  it('файл без разделителя остаётся в текущем каталоге, а корень — корнем', () => {
    const plain = contentRows([hit('а.txt', 1)], '.');
    expect(plain[0].parent).toBe('.');
    expect(plain[0].name).toBe('а.txt');
    // Корень без имени рядом с ним:parent обязан остаться «/», а не пустой строкой,
    // иначе группировка по папке слипнется с относительным путём.
    const root = contentRows([hit('/а.txt', 1)], '/');
    expect(root[0].parent).toBe('/');
    expect(root[0].name).toBe('а.txt');
    const drive = contentRows([hit('D:\\а.txt', 1)], 'D:\\');
    expect(drive[0].parent).toBe('D:');
    expect(drive[0].name).toBe('а.txt');
  });

  it('разделитель корня не удваивается при подсчёте глубины', () => {
    expect(contentDepth('/tmp/дерево/', '/tmp/дерево/a/а.txt')).toBe(1);
  });

  it('надбавка высоты равна числу показанных совпадений', () => {
    const rows = contentRows(
      [hit('/tmp/дерево/а.txt', 1), hit('/tmp/дерево/а.txt', 2), hit('/tmp/дерево/б.txt', 1)],
      '/tmp/дерево',
    );
    expect(contentLinesHeight(rows[0].lines)).toBe(2 * CONTENT_LINE_HEIGHT);
    expect(contentLinesHeight(rows[1].lines)).toBe(CONTENT_LINE_HEIGHT);
    expect(contentLinesHeight(undefined)).toBe(0);
    expect(contentLinesHeight([])).toBe(0);
  });

  it('кап держит и надбавку высоты', () => {
    const many = Array.from({ length: CONTENT_LINES_PER_ROW + 3 }, (_, index) =>
      hit('/tmp/дерево/а.txt', index + 1),
    );
    const rows = contentRows(many, '/tmp/дерево');
    expect(contentLinesHeight(rows[0].lines)).toBe(CONTENT_LINES_PER_ROW * CONTENT_LINE_HEIGHT);
  });

  it('порядок файлов — по первой находке, а не по имени', () => {
    const rows = contentRows(
      [hit('/tmp/дерево/б.txt', 1), hit('/tmp/дерево/а.txt', 1), hit('/tmp/дерево/б.txt', 5)],
      '/tmp/дерево',
    );
    expect(rows.map((row) => row.name)).toEqual(['б.txt', 'а.txt']);
    expect(rows[0].lines.map((item) => item.line)).toEqual([1, 5]);
  });

  it('корень попадает в строку: панель группирует находки по точке обхода', () => {
    const rows = contentRows([hit('/tmp/дерево/а.txt', 1)], '/tmp/дерево');
    expect(rows[0].root).toBe('/tmp/дерево');
  });

  it('пустая выдача — пустой список', () => {
    expect(contentRows([], '/tmp/дерево')).toEqual([]);
    expect(mergeContentViews([]).hits).toEqual([]);
    expect(mergeContentViews([]).index.root).toBe('');
  });
});

describe('список панели из находок по содержимому (TC 2.6)', () => {
  it('строки панели несут те же пути, что и находки', () => {
    const view = contentListView(
      [hit('/tmp/дерево/а.txt', 2), hit('/tmp/дерево/под/б.txt', 1), hit('/tmp/дерево/а.txt', 7)],
      '/tmp/дерево',
    );
    expect(view.hits.map((item) => item.path)).toEqual(['/tmp/дерево/а.txt', '/tmp/дерево/под/б.txt']);
    expect(view.index.lines['/tmp/дерево/а.txt'].map((item) => item.line)).toEqual([2, 7]);
    expect(view.index.root).toBe('/tmp/дерево');
  });

  it('метаданные не выдумываются: размер и дата пустые', () => {
    const view = contentListView([hit('/tmp/дерево/а.txt', 1)], '/tmp/дерево');
    expect(view.hits[0].size).toBeNull();
    expect(view.hits[0].modified).toBeNull();
    expect(view.hits[0].isDir, 'совпадение бывает только в файле').toBe(false);
    expect(view.hits[0].name).toBe('а.txt');
  });

  it('родительский каталог абсолютный, глубина — от корня обхода', () => {
    const view = contentListView([hit('/tmp/дерево/под/глубоко/а.txt', 1)], '/tmp/дерево');
    expect(view.hits[0].parent).toBe('/tmp/дерево/под/глубоко');
    expect(view.hits[0].depth).toBe(2);
  });

  it('кап строк действует и в списке, а спрятанные считаются', () => {
    const many = Array.from({ length: CONTENT_LINES_PER_ROW + 3 }, (_, index) =>
      hit('/tmp/дерево/а.txt', index + 1),
    );
    const view = contentListView(many, '/tmp/дерево');
    expect(view.index.lines['/tmp/дерево/а.txt']).toHaveLength(CONTENT_LINES_PER_ROW);
    expect(view.index.hidden['/tmp/дерево/а.txt']).toBe(3);
  });

  it('карта спрятанных пуста, когда прятать нечего', () => {
    const view = contentListView([hit('/tmp/дерево/а.txt', 1)], '/tmp/дерево');
    expect(view.index.hidden).toEqual({});
  });

  it('пустая выдача — пустой список и пустая карта', () => {
    const view = contentListView([], '/tmp/дерево');
    expect(view.hits).toEqual([]);
    expect(view.index).toEqual({ root: '/tmp/дерево', lines: {}, hidden: {} });
  });

  it('корни склеиваются по порядку, и каждый остаётся своим', () => {
    const first = contentListView([hit('/tmp/один/а.txt', 1)], '/tmp/один');
    const second = contentListView([hit('/tmp/два/б.txt', 1)], '/tmp/два');
    const merged = mergeContentViews([first, second]);
    expect(merged.hits.map((item) => item.path)).toEqual(['/tmp/один/а.txt', '/tmp/два/б.txt']);
    expect(merged.hits.map((item) => item.root)).toEqual(['/tmp/один', '/tmp/два']);
    expect(merged.index.root).toBe('/tmp/один');
  });

  it('пересекающиеся корни не удваивают файл и его строки', () => {
    const outer = contentListView([hit('/tmp/дерево/под/а.txt', 1), hit('/tmp/дерево/под/а.txt', 4)], '/tmp/дерево');
    const inner = contentListView([hit('/tmp/дерево/под/а.txt', 4), hit('/tmp/дерево/под/а.txt', 9)], '/tmp/дерево/под');
    const merged = mergeContentViews([outer, inner]);
    expect(merged.hits.map((item) => item.path)).toEqual(['/tmp/дерево/под/а.txt']);
    expect(merged.index.lines['/tmp/дерево/под/а.txt'].map((item) => item.line)).toEqual([1, 4, 9]);
  });

  it('спрятанные совпадения складываются, а не перезаписываются', () => {
    const outer = contentListView(Array.from({ length: CONTENT_LINES_PER_ROW + 2 }, (_, i) => hit('/tmp/а.txt', i + 1)), '/tmp');
    const inner = contentListView(Array.from({ length: CONTENT_LINES_PER_ROW + 1 }, (_, i) => hit('/tmp/а.txt', i + 1)), '/tmp');
    const merged = mergeContentViews([outer, inner]);
    expect(merged.index.hidden['/tmp/а.txt']).toBe(3);
  });

  it('правка после задачи снимает строку вместе с её картами', () => {
    const view = contentListView(
      [hit('/tmp/дерево/а.txt', 1), hit('/tmp/дерево/б.txt', 1)],
      '/tmp/дерево',
    );
    const patched = patchContentIndex(view.index, {
      removed: ['/tmp/дерево/а.txt'],
      renamed: [],
      touched: ['/tmp/дерево'],
      incomplete: false,
    });
    expect(Object.keys(patched.lines)).toEqual(['/tmp/дерево/б.txt']);
    expect(patched.root, 'корень обхода остаётся').toBe('/tmp/дерево');
  });

  it('переименование уносит строки на новый путь', () => {
    const view = contentListView(
      Array.from({ length: CONTENT_LINES_PER_ROW + 1 }, (_, index) => hit('/tmp/дерево\\а.txt', index + 1)),
      '/tmp/дерево',
    );
    const patched = patchContentIndex(view.index, {
      removed: [],
      renamed: [{ from: '/tmp/дерево\\а.txt', to: '/tmp/дерево/закат.txt' }],
      touched: ['/tmp/дерево'],
      incomplete: false,
    });
    expect(Object.keys(patched.lines)).toEqual(['/tmp/дерево/закат.txt']);
    expect(patched.hidden['/tmp/дерево/закат.txt']).toBe(1);
    expect(patched.hidden['/tmp/дерево\\а.txt'], 'старого пути в картах остаться не должно').toBeUndefined();
  });
});

describe('счётчик совпадений для шапки списка (TC 2.6)', () => {
  it('считаются показанные строки и спрятанные за капом', () => {
    const view = contentListView(
      Array.from({ length: CONTENT_LINES_PER_ROW + 2 }, (_, index) => hit('/tmp/дерево/а.txt', index + 1)),
      '/tmp/дерево',
    );
    expect(contentHitCount(view.index)).toBe(CONTENT_LINES_PER_ROW + 2);
  });

  it('несколько файлов складываются, а не берутся из первого', () => {
    const view = contentListView(
      [hit('/tmp/дерево/а.txt', 1), hit('/tmp/дерево/а.txt', 2), hit('/tmp/дерево/б.txt', 1)],
      '/tmp/дерево',
    );
    expect(contentHitCount(view.index)).toBe(3);
  });

  it('пустая выдача даёт ноль', () => {
    expect(contentHitCount(contentListView([], '/tmp/дерево').index)).toBe(0);
    expect(contentHitCount({ root: '', lines: {}, hidden: {} })).toBe(0);
  });

  it('пересечение корней не удваивает счётчик', () => {
    const outer = contentListView([hit('/tmp/а.txt', 1), hit('/tmp/а.txt', 2)], '/tmp');
    const inner = contentListView([hit('/tmp/а.txt', 2), hit('/tmp/а.txt', 3)], '/tmp');
    const merged = mergeContentViews([outer, inner]);
    expect(contentHitCount(merged.index)).toBe(3);
  });

  it('правка после задачи сохраняет число совпадений перенесённого файла', () => {
    const view = contentListView(
      Array.from({ length: CONTENT_LINES_PER_ROW + 2 }, (_, index) => hit('/tmp/дерево/а.txt', index + 1)),
      '/tmp/дерево',
    );
    const patched = patchContentIndex(view.index, {
      removed: [],
      renamed: [{ from: '/tmp/дерево/а.txt', to: '/tmp/дерево/б.txt' }],
      touched: [],
      incomplete: false,
    });
    expect(contentHitCount(patched), 'перенос пути не теряет и не добавляет совпадений')
      .toBe(CONTENT_LINES_PER_ROW + 2);
  });

  it('снятый файл уходит и из счётчика', () => {
    const view = contentListView([hit('/tmp/дерево/а.txt', 1), hit('/tmp/дерево/б.txt', 1)], '/tmp/дерево');
    const patched = patchContentIndex(view.index, {
      removed: ['/tmp/дерево/а.txt'],
      renamed: [],
      touched: [],
      incomplete: false,
    });
    expect(contentHitCount(patched)).toBe(1);
  });
});
