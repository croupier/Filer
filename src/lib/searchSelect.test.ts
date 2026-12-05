import { describe, expect, it } from 'vitest';
import {
  clearSearchSelection,
  edgeSearchRow,
  pickSearchRow,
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
});
