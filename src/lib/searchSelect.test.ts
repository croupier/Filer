import { describe, expect, it } from 'vitest';
import {
  clearSearchSelection,
  edgeSearchRow,
  filterSearchHits,
  pickSearchRow,
  pruneSearchSelection,
  selectAllSearchRows,
  toggleSearchRow,
  type SearchSelection,
} from './searchSelect';

const ORDER = ['a/x.txt', 'a/y.txt', 'b/z.txt', 'c/w.txt'];
const at = (paths: string[], anchor: string | null = null): SearchSelection => ({ paths, anchor });

describe('выделение в результатах поиска', () => {
  it('одинарный клик оставляет одну строку и становится якорем', () => {
    const next = pickSearchRow(ORDER, at(['a/x.txt'], 'a/x.txt'), 'b/z.txt', { ctrl: false, shift: false });
    expect(next).toEqual({ paths: ['b/z.txt'], anchor: 'b/z.txt' });
  });

  it('Ctrl переключает строку и сохраняет порядок списка', () => {
    const added = pickSearchRow(ORDER, at(['a/y.txt'], 'a/y.txt'), 'a/x.txt', { ctrl: true, shift: false });
    expect(added.paths).toEqual(['a/x.txt', 'a/y.txt']);
    expect(added.anchor).toBe('a/x.txt');
    const removed = pickSearchRow(ORDER, added, 'a/y.txt', { ctrl: true, shift: false });
    expect(removed.paths).toEqual(['a/x.txt']);
  });

  it('Ctrl не оставляет путей, которых уже нет в списке', () => {
    // Поиск перезапущен, прежние находки исчезли: зеркало не должно отдавать операции
    // выделенный мусор — иначе задача уйдёт на несуществующий путь.
    const stale = pickSearchRow(['a/x.txt'], at(['gone.txt', 'a/x.txt'], 'a/x.txt'), 'a/x.txt', {
      ctrl: true,
      shift: false,
    });
    expect(stale.paths).toEqual([]);
  });

  it('Shift тянет диапазон от якоря в обе стороны и заменяет выделение', () => {
    const forward = pickSearchRow(ORDER, at(['c/w.txt'], 'b/z.txt'), 'c/w.txt', { ctrl: false, shift: true });
    expect(forward.paths).toEqual(['b/z.txt', 'c/w.txt']);
    expect(forward.anchor).toBe('b/z.txt');
    const backward = pickSearchRow(ORDER, at([], 'c/w.txt'), 'a/x.txt', { ctrl: false, shift: true });
    expect(backward.paths).toEqual(['a/x.txt', 'a/y.txt', 'b/z.txt', 'c/w.txt']);
  });

  it('Shift с исчезнувшим якорем не выделяет всё подряд', () => {
    const next = pickSearchRow(ORDER, at(['a/x.txt'], 'gone.txt'), 'b/z.txt', { ctrl: false, shift: true });
    expect(next).toEqual({ paths: ['b/z.txt'], anchor: 'b/z.txt' });
  });

  it('Insert переключает строку, но якорь остаётся', () => {
    const next = toggleSearchRow(ORDER, at(['a/x.txt'], 'a/x.txt'), 'c/w.txt');
    expect(next.paths).toEqual(['a/x.txt', 'c/w.txt']);
    expect(next.anchor).toBe('a/x.txt');
    const back = toggleSearchRow(ORDER, next, 'a/x.txt');
    expect(back.paths).toEqual(['c/w.txt']);
  });

  it('выделение целиком снимается до пустого состояния', () => {
    expect(selectAllSearchRows(ORDER, null).paths).toEqual(ORDER);
    expect(selectAllSearchRows(ORDER, 'b/z.txt').anchor).toBe('b/z.txt');
    expect(clearSearchSelection()).toEqual({ paths: [], anchor: null });
  });

  it('крайние строки считаются по порядку списка', () => {
    expect(edgeSearchRow(ORDER, false)).toBe('a/x.txt');
    expect(edgeSearchRow(ORDER, true)).toBe('c/w.txt');
    expect(edgeSearchRow([], true)).toBeNull();
  });

  it('фильтр сужает находки тем же диалектом масок', () => {
    const hits = [{ name: 'main.rs' }, { name: 'readme.md' }, { name: 'server.log' }];
    expect(filterSearchHits(hits, '').length).toBe(3);
    expect(filterSearchHits(hits, 'main').map((item) => item.name)).toEqual(['main.rs']);
    expect(filterSearchHits(hits, '*.log').map((item) => item.name)).toEqual(['server.log']);
    // `!` исключает: маска без включающей части оставляет всё остальное.
    expect(filterSearchHits(hits, '!*.md').map((item) => item.name)).toEqual(['main.rs', 'server.log']);
    expect(filterSearchHits(hits, ';').length).toBe(3);
  });

  it('фильтр не оставляет в выделении невидимые строки', () => {
    const visible = ['a/x.txt', 'b/z.txt'];
    expect(pruneSearchSelection(visible, at(ORDER, 'a/x.txt'))).toEqual({
      paths: ['a/x.txt', 'b/z.txt'],
      anchor: 'a/x.txt',
    });
    // Якорь исчез из вида — его нет смысла держать: `Shift` от него всё равно не работает.
    expect(pruneSearchSelection(visible, at(['c/w.txt'], 'c/w.txt'))).toEqual({ paths: [], anchor: null });
    const untouched = at(['a/x.txt'], 'a/x.txt');
    expect(pruneSearchSelection(visible, untouched)).toBe(untouched);
  });
});
