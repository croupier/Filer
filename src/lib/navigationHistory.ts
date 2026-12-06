export interface NavigationHistory {
  paths: string[];
  index: number;
  visits: Visit[];
}

const HISTORY_LIMIT = 100;

export interface Visit {
  path: string;
  visits: number;
}

// Последний элемент — самый свежий: повторный вход переносит запись в конец,
// поэтому порядок массива заменяет отдельную метку времени.
export type VisitLog = Visit[];

export function countVisit(log: VisitLog, path: string): VisitLog {
  const previous = log.find((visit) => visit.path === path);
  const next = [
    ...log.filter((visit) => visit.path !== path),
    { path, visits: (previous?.visits ?? 0) + 1 },
  ];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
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
