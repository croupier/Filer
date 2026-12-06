export interface NavigationHistory {
  paths: string[];
  index: number;
  visits: Visit[];
}

const HISTORY_LIMIT = 100;

export interface Visit {
  path: string;
  visits: number;
  /// Имя объекта, на котором стоял курсор при уходе из каталога. Возврат из окна
  /// истории ведёт на эту строку, а не на начало списка (#246 (в)). Отсутствует —
  /// запись старой формы либо выход без курсора.
  cursor?: string;
}

// Последний элемент — самый свежий: повторный вход переносит запись в конец,
// поэтому порядок массива заменяет отдельную метку времени.
export type VisitLog = Visit[];

export function countVisit(log: VisitLog, path: string): VisitLog {
  const previous = log.find((visit) => visit.path === path);
  // Запомненная строка переживает повторный вход: иначе журнал терял бы позицию
  // каждый раз, когда пользователь выходит из каталога и возвращается в него, а
  // новая строка пишется отдельным `setVisitCursor` уже на выходе.
  const next = [
    ...log.filter((visit) => visit.path !== path),
    { path, visits: (previous?.visits ?? 0) + 1, ...(previous?.cursor ? { cursor: previous.cursor } : {}) },
  ];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}

/// Каталог, показанный панели, запоминает строку, с которой из него уходят: имя
/// объекта, а не полный путь — возврат собирает путь из каталога записи, и
/// разное написание префикса (регистр, удалённый адрес) не теряет строку.
/// Запись обновляется на месте: перенос в конец сделал бы каталог «свежим» для
/// списка «последние», хотя в него не входили.
/// Тот же массив возвращается, когда менять нечего: запись вызывается на каждом
/// входе, а лишняя копия журнала поднимает перезапись хранилища.
export function setVisitCursor(log: VisitLog, path: string | null, name: string | null): VisitLog {
  if (path === null || name === null) return log;
  const index = log.findIndex((visit) => visit.path === path);
  if (index < 0) return log;
  const current = log[index];
  if (current.cursor === name) return log;
  const next = [...log];
  next[index] = { ...current, cursor: name };
  return next;
}

/// Имя объекта для возврата в каталог из окна истории: `null` — записи нет, она
/// старше шага, или объект был удалён вместе с именем.
export function visitCursor(log: VisitLog, path: string): string | null {
  return log.find((visit) => visit.path === path)?.cursor ?? null;
}

export function createNavigationHistory(path: string): NavigationHistory {
  return { paths: [path], index: 0, visits: [] };
}

export function pushNavigation(history: NavigationHistory, path: string): NavigationHistory {
  if (history.paths[history.index] === path) return history;
  const paths = [...history.paths.slice(0, history.index + 1), path];
  if (paths.length > HISTORY_LIMIT) paths.splice(0, paths.length - HISTORY_LIMIT);
  return { paths, index: paths.length - 1, visits: history.visits };
}

/// Каталог показан панели: журнал обновляется на любом способе входа — и по
/// новому пути, и по возврату назад/вперёд, иначе «часто используемые» считает
/// только первые визиты.
export function recordVisit(history: NavigationHistory, path: string): NavigationHistory {
  return { ...history, visits: countVisit(history.visits, path) };
}

/// Журнал принадлежит вкладке и до этого шага жил только в её памяти. Разбор
/// нужен внешний: сохранённое значение приходит из хранилища, где вместо массива
/// может лежать что угодно, и доверять ему нельзя.
/// `null` — журнала нет (старые записи workspace, битое поле); пустой массив
/// не отличается от отсутствующего, потому что пустой журнал не пишется вовсе.
export function parseVisitLog(value: unknown): Visit[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const log: Visit[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const visit = item as { path?: unknown; visits?: unknown; cursor?: unknown };
    const path = visit.path;
    if (typeof path !== 'string' || path.length === 0 || path.includes('\0')) continue;
    // Повтор пути в сохранённом журнале означал бы две строки в окне и две
    // цели для перехода: оставляем первую, у неё счётчик честнее.
    if (seen.has(path)) continue;
    const count = typeof visit.visits === 'number' && Number.isInteger(visit.visits) && visit.visits > 0
      ? visit.visits
      : 1;
    // Имя обязано быть голым: сохранённое значение приходит из хранилища, и путь
    // с разделителем вернулся бы в чужой каталог — `joinPath` склеил бы его
    // молча. Пустое и нулевой символ отбрасываются тем же движком, что и путь.
    const cursor = typeof visit.cursor === 'string'
      && visit.cursor.length > 0 && !visit.cursor.includes('\0')
      && !visit.cursor.includes('/') && !visit.cursor.includes('\\')
      ? visit.cursor
      : null;
    seen.add(path);
    log.push(cursor === null ? { path, visits: count } : { path, visits: count, cursor });
  }
  // Порядок = от древнего к свежему, поэтому переполнение снимает голову, как
  // это делает `countVisit`, а не хвост. Пустой результат равен отсутствию
  // журнала: восстанавливать панели нечего, цикл начнётся с первого входа.
  if (log.length === 0) return null;
  return log.length > HISTORY_LIMIT ? log.slice(log.length - HISTORY_LIMIT) : log;
}

export function canGoBack(history: NavigationHistory | undefined) {
  return (history?.index ?? 0) > 0;
}

export function canGoForward(history: NavigationHistory | undefined) {
  return history !== undefined && history.index < history.paths.length - 1;
}

export function navigationTarget(
  history: NavigationHistory | undefined,
  direction: 'back' | 'forward',
) {
  if (!history) return null;
  const index = history.index + (direction === 'back' ? -1 : 1);
  return history.paths[index] ?? null;
}

export type HistoryListKind = 'recent' | 'frequent';

export function historyList(log: VisitLog, kind: HistoryListKind, query: string): Visit[] {
  const needle = query.trim().toLowerCase();
  const matched = log.filter((visit) => visit.path.toLowerCase().includes(needle));
  if (kind === 'recent') return [...matched].reverse();
  // Частота первична, свежесть разрешает ничью: два каталога с равным числом
  // входов идут по последнему входу, а не в алфавите.
  return [...matched].sort((a, b) => b.visits - a.visits || matched.indexOf(b) - matched.indexOf(a));
}
