import { describe, expect, it } from 'vitest';
import {
  captureTabView,
  clampedScrollTop,
  defaultTabView,
  freshTabView,
  restoredCursorIndex,
  type LivePanelView,
} from './tabView';

const live = (over: Partial<LivePanelView> = {}): LivePanelView => ({
  sort: { key: 'name', direction: 'asc' },
  columnSet: 'detail',
  query: '',
  selection: new Set(['b.txt', 'a.txt']),
  selectionScope: null,
  cursorIndex: 1,
  entries: ['a.txt', 'b.txt', 'c.txt'],
  scrollTop: 120,
  ...over,
});

describe('состояние на вкладку (TC 2.7)', () => {
  it('снимок хранит курсор путём, а не индексом', () => {
    const view = captureTabView(live());
    expect(view.cursorPath).toBe('b.txt');
    // Индекс в снимке отсутствующий — иначе возврат после вставки строки
    // поставил бы курсор на соседний файл.
    expect(JSON.stringify(view)).not.toContain('cursorIndex');
  });

  it('курсор вне загруженной страницы не выдумывается', () => {
    expect(captureTabView(live({ cursorIndex: 7 })).cursorPath).toBeNull();
    expect(captureTabView(live({ cursorIndex: -1 })).cursorPath).toBeNull();
  });

  it('снимок уносит выделение, его скоуп, фильтр, колонки и скролл', () => {
    const scope = { query: '', showHidden: false, total: 3 };
    const view = captureTabView(live({
      query: '*.log',
      columnSet: 'brief',
      selectionScope: scope,
      sort: { key: 'size', direction: 'desc' },
    }));
    expect(view).toEqual({
      sort: { key: 'size', direction: 'desc' },
      columnSet: 'brief',
      query: '*.log',
      selection: ['b.txt', 'a.txt'],
      selectionScope: scope,
      cursorPath: 'b.txt',
      scrollTop: 120,
    });
  });

  it('снимок не остаётся ссылкой на живую сортировку панели', () => {
    const source = live();
    const view = captureTabView(source);
    source.sort.key = 'modified';
    expect(view.sort.key).toBe('name');
  });

  it('новая вкладка наследует вид, но не выделение ушедшей', () => {
    const view = freshTabView(captureTabView(live({ query: '*.log' })));
    expect({ view: view.columnSet, sort: view.sort, query: view.query }).toEqual({
      view: 'detail',
      sort: { key: 'name', direction: 'asc' },
      query: '*.log',
    });
    expect({ s: view.selection, scope: view.selectionScope, c: view.cursorPath, top: view.scrollTop })
      .toEqual({ s: [], scope: null, c: null, top: 0 });
  });

  it('первая вкладка получает пустое состояние с настройками панели', () => {
    expect(defaultTabView({ key: 'modified', direction: 'desc' }, 'brief')).toEqual({
      sort: { key: 'modified', direction: 'desc' },
      columnSet: 'brief',
      query: '',
      selection: [],
      selectionScope: null,
      cursorPath: null,
      scrollTop: 0,
    });
  });

  it('курсор возвращается по индексу найденного пути, включая смещение', () => {
    const view = captureTabView(live());
    expect(restoredCursorIndex(view, ['a.txt', 'b.txt', 'c.txt'])).toBe(1);
    // В каталог вставили строку выше — тот же путь теперь под другим индексом.
    expect(restoredCursorIndex(view, ['new.txt', 'a.txt', 'b.txt', 'c.txt'])).toBe(2);
  });

  it('исчезнувший курсор и снятый курсор не двигают список', () => {
    const view = captureTabView(live());
    expect(restoredCursorIndex(view, ['a.txt', 'c.txt'])).toBeNull();
    expect(restoredCursorIndex(freshTabView(view), ['a.txt', 'b.txt'])).toBeNull();
  });

  it('скролл ограничен высотой нового содержимого', () => {
    // Было 30 строк, стало 4 (высота 120 меньше вьюпорта 300): офсет 900
    // показал бы пустоту вместо строк.
    expect(clampedScrollTop(900, 4, 30, 300)).toBe(0);
    expect(clampedScrollTop(900, 10, 30, 300)).toBe(0);
    expect(clampedScrollTop(120, 10, 30, 300)).toBe(0);
    // Внутри новой высоты офсет остаётся как был.
    expect(clampedScrollTop(250, 30, 30, 300)).toBe(250);
    // 30 строк по 30 = 900, вьюпорт 300 → потолок 600.
    expect(clampedScrollTop(700, 30, 30, 300)).toBe(600);
  });

  it('отрицательный скролл и пустой список дают ноль', () => {
    expect(clampedScrollTop(-50, 30, 30, 300)).toBe(0);
    expect(clampedScrollTop(400, 0, 30, 300)).toBe(0);
  });
});
