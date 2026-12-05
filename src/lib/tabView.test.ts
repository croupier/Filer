import { describe, expect, it } from 'vitest';
import {
  captureTabView,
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
  offset: 0,
  ...over,
});

describe('состояние на вкладку (TC 2.7)', () => {
  it('снимок хранит курсор путём, а не индексом', () => {
    const view = captureTabView(live());
    expect(view.cursorPath).toBe('b.txt');
    // Индекса в снимке нет: он указал бы на чужой файл после вставки строки.
    expect(JSON.stringify(view)).not.toContain('cursorIndex');
    expect(JSON.stringify(view)).not.toContain('scrollTop');
  });

  it('курсор вне загруженной страницы не выдумывается', () => {
    expect(captureTabView(live({ cursorIndex: 7 })).cursorPath).toBeNull();
    expect(captureTabView(live({ cursorIndex: -1 })).cursorPath).toBeNull();
  });

  it('снимок уносит выделение, его скоуп, фильтр, колонки и страницу', () => {
    const scope = { query: '', showHidden: false, total: 3 };
    const view = captureTabView(live({
      query: '*.log',
      columnSet: 'brief',
      selectionScope: scope,
      sort: { key: 'size', direction: 'desc' },
      offset: 200,
    }));
    expect(view).toEqual({
      sort: { key: 'size', direction: 'desc' },
      columnSet: 'brief',
      query: '*.log',
      selection: ['b.txt', 'a.txt'],
      selectionScope: scope,
      cursorPath: 'b.txt',
      offset: 200,
    });
  });

  it('сортировка снимка не остаётся ссылкой на живое состояние панели', () => {
    const source = live();
    const view = captureTabView(source);
    source.sort.key = 'modified';
    expect(view.sort.key).toBe('name');
  });

  it('выделение снимка — копии путей, а не живого множества', () => {
    const source = live();
    const view = captureTabView(source);
    source.selection.add('d.txt');
    expect(view.selection).toEqual(['b.txt', 'a.txt']);
  });

  it('новая вкладка наследует вид, но не выделение ушедшей', () => {
    // Скоуп и курсор в исходном снимке ненулевые: иначе проверка того, что
    // свежая вкладка их обнуляет, ничего не отличает.
    const source = captureTabView(live({
      query: '*.log',
      offset: 400,
      selectionScope: { query: '*.log', showHidden: true, total: 9 },
    }));
    expect(source.selectionScope).not.toBeNull();
    const view = freshTabView(source);
    expect({ columnSet: view.columnSet, sort: view.sort, query: view.query }).toEqual({
      columnSet: 'detail',
      sort: { key: 'name', direction: 'asc' },
      query: '*.log',
    });
    expect(view).toMatchObject({ selection: [], selectionScope: null, cursorPath: null, offset: 0 });
  });

  it('первая вкладка получает пустое состояние с настройками панели', () => {
    expect(defaultTabView({ key: 'modified', direction: 'desc' }, 'brief')).toEqual({
      sort: { key: 'modified', direction: 'desc' },
      columnSet: 'brief',
      query: '',
      selection: [],
      selectionScope: null,
      cursorPath: null,
      offset: 0,
    });
  });

  it('курсор возвращается по индексу найденного пути, включая смещение', () => {
    const view = captureTabView(live());
    expect(restoredCursorIndex(view.cursorPath, ['a.txt', 'b.txt', 'c.txt'])).toBe(1);
    // В каталог вставили строку выше — тот же путь теперь под другим индексом.
    expect(restoredCursorIndex(view.cursorPath, ['new.txt', 'a.txt', 'b.txt', 'c.txt'])).toBe(2);
  });

  it('исчезнувший курсор и снятый курсор не двигают список', () => {
    const view = captureTabView(live());
    expect(restoredCursorIndex(view.cursorPath, ['a.txt', 'c.txt'])).toBeNull();
    expect(restoredCursorIndex(freshTabView(view).cursorPath, ['a.txt', 'b.txt'])).toBeNull();
  });
});
