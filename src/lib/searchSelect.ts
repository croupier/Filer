/// Выделение в списке результатов поиска (TC 2.4).
///
/// Порядок задаёт вызывающий код: в результатах это порядок обхода, и перемешивать
/// его нельзя. Возвращаются тоже пути в этом порядке, чтобы зеркало выделения в
/// `FilePanel` отдавало операции ровно тот список, который видит пользователь.
import { matchesName, parseQuery } from './matcher';

export interface SearchPickOptions {
  ctrl: boolean;
  shift: boolean;
}

export interface SearchSelection {
  paths: string[];
  anchor: string | null;
}

const EMPTY: SearchSelection = { paths: [], anchor: null };

/// Индексы двух строк в порядке списка: `[меньший, больший]` или `null`, если хотя
/// бы одной строки там уже нет (список мог измениться между нажатиями).
function span(order: string[], a: string, b: string): [number, number] | null {
  const from = order.indexOf(a);
  const to = order.indexOf(b);
  if (from < 0 || to < 0) return null;
  return from <= to ? [from, to] : [to, from];
}

function ordered(order: string[], picked: Set<string>): string[] {
  return order.filter((path) => picked.has(path));
}

/// Клик или стрелка с модификатором. Одиночный клик выделяет одну строку,
/// `Ctrl` переключает строку, `Shift` берёт диапазон от якоря: как в списке
/// панели, потому что два разных поведения в одном списке путают пользователя.
export function pickSearchRow(
  order: string[],
  current: SearchSelection,
  path: string,
  options: SearchPickOptions,
): SearchSelection {
  if (options.shift) {
    const anchor = current.anchor;
    const bounds = anchor ? span(order, anchor, path) : null;
    if (!bounds) return { paths: [path], anchor: path };
    const range = order.slice(bounds[0], bounds[1] + 1);
    return { paths: range, anchor };
  }
  if (options.ctrl) {
    const picked = new Set(current.paths);
    if (picked.has(path)) picked.delete(path);
    else picked.add(path);
    return { paths: ordered(order, picked), anchor: path };
  }
  return { paths: [path], anchor: path };
}

/// `Insert` — та же инверсия строки, что и `Ctrl`+клик, но якорь остаётся на месте:
/// в TC клавиша нужна для медленного ручного набора выделения без мыши.
export function toggleSearchRow(order: string[], current: SearchSelection, path: string): SearchSelection {
  const picked = new Set(current.paths);
  if (picked.has(path)) picked.delete(path);
  else picked.add(path);
  return { paths: ordered(order, picked), anchor: current.anchor };
}

/// `Ctrl`+`A` — весь список, включая то, что ещё не дорисовано виртуализацией.
export function selectAllSearchRows(order: string[], anchor: string | null): SearchSelection {
  return { paths: [...order], anchor: anchor ?? order[0] ?? null };
}

export function clearSearchSelection(): SearchSelection {
  return { ...EMPTY };
}

/// Строка, до которой тянется выделение при `Shift`+`End`/`Home` и при клике мимо
/// всего списка. Возвращает `null` для пустого порядка.
export function edgeSearchRow(order: string[], end: boolean): string | null {
  if (order.length === 0) return null;
  return end ? order[order.length - 1] : order[0];
}

/// «Поиск в результатах» (TC 2.4): тот же диалект масок, что у фильтра каталога,
/// но применяется к уже найденным строкам — диск при этом не читается.
export function filterSearchHits<T extends { name: string }>(hits: T[], query: string): T[] {
  const patterns = parseQuery(query);
  if (patterns.length === 0) return hits;
  return hits.filter((hit) => matchesName(hit.name, patterns));
}

/// Сузил список фильтром — строки вне вида не должны остаться в выделении:
/// зеркало операций отдаёт ровно то, что пользователь видит. Объект возвращается
/// тот же, если обрезать нечего, чтобы эффект в панели не зациклился.
export function pruneSearchSelection(order: string[], current: SearchSelection): SearchSelection {
  const visible = new Set(order);
  if (current.paths.every((path) => visible.has(path))) return current;
  return {
    paths: current.paths.filter((path) => visible.has(path)),
    anchor: current.anchor && visible.has(current.anchor) ? current.anchor : null,
  };
}

