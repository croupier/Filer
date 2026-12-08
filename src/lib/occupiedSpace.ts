//! Подсчёт занятого места выделения (TC 1.11, «Подсчитать занимаемое место», `Ctrl+L`).
//!
//! Слой чистый: отбор объектов, слияние потока строк и тексты. Обход делает Rust
//! (`selection_footprint`), а здесь только то, что проверяется без приложения.

import { formatBytes, formatCount, formatNumber, pluralize } from './format';
import { isRemotePath } from './files';
import type { DirectoryFootprint, SpaceOutcome, SpaceProgress } from './files';

/// Объект, который пользователь дал подсчёту: путь и имя для строки списка.
export interface SpaceObject {
  path: string;
  name: string;
}

/// Результат отбора: список путей либо причина, по которой считать нечего.
/// Причина — строка, а не исключение: отказ показывается в том же диалоге, что и
/// числа, и журнал обязан назвать его одним тоном.
export type SpaceRequest = { objects: SpaceObject[] } | { refusal: string };

/// Правила донора (`.sandbox/tc-help/context_menu.htm`): считаются помеченные файлы
/// и каталоги целиком; если ничего не помечено — объект под курсором.
///
/// Дубликаты снимаются по обрезанному пути: бэкенд считает путь после `trim()` и
/// тем же строкой отвечает в `row.path`, поэтому нормализация обязана случиться до
/// слияния — иначе повторный путь дал бы две строки на один замер.
///
/// Удалённый путь отказывает намеренно: своего обхода по SSH у команды нет, а «0 Б»
/// вместо ответа соврало бы о чужом диске (#341).
export function spaceRequest(marked: SpaceObject[], cursor: SpaceObject | null): SpaceRequest {
  const picked = marked.length > 0 ? marked : cursor === null ? [] : [cursor];
  if (picked.length === 0) {
    return { refusal: 'нечего считать: ни один объект не помечен и курсор не стоит на строке' };
  }
  const remote = picked.find((object) => isRemotePath(object.path));
  if (remote !== undefined) {
    return { refusal: `занятое место удалённого объекта не считается: ${remote.name}` };
  }
  const seen = new Set<string>();
  const objects: SpaceObject[] = [];
  for (const object of picked) {
    const path = object.path.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    objects.push({ path, name: object.name || path });
  }
  if (objects.length === 0) {
    return { refusal: 'нечего считать: пути выделения пусты' };
  }
  return { objects };
}

/// Одна строка диалога. `footprint === null` значит, что ответа по пути ещё нет:
/// список показывается сразу, и пользователю видно, до скольких объектов не дошло.
export interface SpaceRow {
  path: string;
  name: string;
  footprint: DirectoryFootprint | null;
}

export interface SpaceState {
  requestId: string;
  rows: SpaceRow[];
  /// Ответ команды получен: новых строк уже не будет.
  finished: boolean;
  /// Снятие запрошено пользователем либо пришло с бэкенда.
  cancelled: boolean;
  /// Отказ команды (демо-режим, прерванный обход) — текст вместо чисел.
  error: string | null;
  /// Позиция обхода с бэкенда: сколько путей он уже отдал и сколько осталось.
  /// Строка прогресса читает эти числа, а не пересчитывает список, пока запрос в
  /// пути: снятие видно по потоку раньше, чем разрешится промис команды.
  seen: number;
  queue: number;
}

export function spaceInitialRows(objects: SpaceObject[]): SpaceRow[] {
  return objects.map((object) => ({ path: object.path, name: object.name, footprint: null }));
}

/// Начальное состояние запроса: строки по списку пользователя, счётчики обнулены.
export function spaceStart(requestId: string, objects: SpaceObject[]): SpaceState {
  return {
    requestId,
    rows: spaceInitialRows(objects),
    finished: false,
    cancelled: false,
    error: null,
    seen: 0,
    queue: objects.length,
  };
}

/// Снятие запрошено: до ответа команды строка обязана называть действие, иначе
/// «отменено» неотличимо от «считаю».
export function spaceCancelRequested(state: SpaceState): SpaceState {
  return state.cancelled ? state : { ...state, cancelled: true };
}

/// Слияние события потока в строки. Событие чужого запроса отбрасывается: подсчёт
/// можно перезапустить, не закрывая диалог, и старый поток не обязан портить новый
/// список. Слияние по пути, а не по `index`: бэкенд снимает дубликаты, и порядки
/// списков могут разойтись.
export function spaceWithEvent(state: SpaceState, event: SpaceProgress): SpaceState {
  if (event.requestId !== state.requestId) return state;
  const rows = state.rows.map((row) =>
    row.path === event.row.path && row.footprint === null
      ? { ...row, footprint: event.row }
      : row,
  );
  return { ...state, rows, seen: event.index + 1, queue: event.remaining };
}

/// Итоговый ответ команды: дописывает строки, которых поток не коснулся, и закрывает
/// запрос. Порядок строк не меняется — список построен по запросу пользователя.
export function spaceWithOutcome(state: SpaceState, outcome: SpaceOutcome): SpaceState {
  if (outcome.requestId !== state.requestId) return state;
  const byPath = new Map(outcome.rows.map((row) => [row.path, row]));
  const rows = state.rows.map((row) =>
    row.footprint === null ? { ...row, footprint: byPath.get(row.path) ?? row.footprint } : row,
  );
  return {
    ...state,
    rows,
    finished: true,
    queue: 0,
    seen: rows.reduce((count, row) => count + (row.footprint === null ? 0 : 1), 0),
    cancelled: state.cancelled || outcome.cancelled,
  };
}

export function spaceFailed(state: SpaceState, message: string): SpaceState {
  return { ...state, finished: true, error: message };
}

/// Сводка по посчитанным строкам. Суммы считаются по списку, а не берутся из ответа:
/// пользователь видит строки, и итог, не совпадающий с напечатанным выше, был бы
/// хуже округлённого числа.
export interface SpaceTotals {
  bytes: number;
  files: number;
  dirs: number;
  /// Строк без ответа: обход до них не дошёл.
  pending: number;
  /// Строк с отказом чтения самого объекта.
  failed: number;
  /// Хоть одна посчитанная строка обошла не всё.
  floored: boolean;
}

export function spaceTotals(rows: SpaceRow[]): SpaceTotals {
  const totals: SpaceTotals = { bytes: 0, files: 0, dirs: 0, pending: 0, failed: 0, floored: false };
  for (const row of rows) {
    const footprint = row.footprint;
    if (footprint === null) {
      totals.pending += 1;
      continue;
    }
    if (footprint.error !== null) totals.failed += 1;
    if (footprint.incomplete) totals.floored = true;
    totals.bytes += footprint.bytes;
    totals.files += footprint.files;
    totals.dirs += footprint.dirs;
  }
  return totals;
}

/// Текст строки объекта: числа либо состояние. `finished` и `cancelled` нужны для
/// честного слова: незакрытая строка во время обхода — «считаю», а после отказа
/// команды — «не посчитано», и это разные ситуации.
export function spaceRowLabel(row: SpaceRow, state: SpaceState): string {
  const footprint = row.footprint;
  if (footprint === null) {
    if (!state.finished) return 'считаю…';
    return state.cancelled ? 'не посчитано: подсчёт снят' : 'не посчитано';
  }
  if (footprint.error !== null) return `нет доступа: ${footprint.error}`;
  const bound = footprint.incomplete ? 'не менее ' : '';
  return `${bound}${formatBytes(footprint.bytes)}, ${
    pluralize(footprint.files, 'файл', 'файла', 'файлов')}, ${
    pluralize(footprint.dirs, 'каталог', 'каталога', 'каталогов')}`;
}

/// Строка итога под списком. Нижняя граница называется обязательно: без «не менее»
/// число читается как точный объём занятого места.
export function spaceSummaryLabel(state: SpaceState): string {
  if (state.error !== null) return `итог неизвестен: ${state.error}`;
  const totals = spaceTotals(state.rows);
  const parts = [
    `итог: ${totals.floored ? 'не менее ' : ''}${formatBytes(totals.bytes)}`,
    pluralize(totals.files, 'файл', 'файла', 'файлов'),
    pluralize(totals.dirs, 'каталог', 'каталога', 'каталогов'),
  ];
  if (totals.pending > 0) parts.push(`${formatCount(totals.pending)} не посчитано`);
  if (totals.failed > 0) parts.push(`${formatCount(totals.failed)} без доступа`);
  return parts.join(', ');
}

/// Строка над списком: место обхода по числам бэкенда. Пока запрос в пути, это
/// позиция из потока; после ответа — сколько строк реально получили числа.
export function spaceProgressLabel(state: SpaceState): string {
  if (!state.finished) {
    return `занятое место: считаю ${formatNumber(state.seen)} из ${formatNumber(state.seen + state.queue)}`;
  }
  const measured = state.rows.reduce((count, row) => count + (row.footprint === null ? 0 : 1), 0);
  const tail = ` ${formatNumber(measured)} из ${formatNumber(state.rows.length)}`;
  if (state.cancelled) return `занятое место: подсчёт снят на${tail}`;
  return `занятое место: посчитано${tail}`;
}

/// Строка журнала на закрытие подсчёта: действие называет результат, а не имя команды.
export function spaceLogLine(state: SpaceState): string {
  const totals = spaceTotals(state.rows);
  if (state.error !== null) return `подсчёт занятого места: ${state.error}`;
  const bound = totals.floored ? 'не менее ' : '';
  const tail = state.cancelled ? ' (снято)' : '';
  return `подсчёт занятого места: ${bound}${formatBytes(totals.bytes)}, ${
    pluralize(totals.files, 'файл', 'файла', 'файлов')} на ${
    formatCount(state.rows.length)}${tail}`;
}
