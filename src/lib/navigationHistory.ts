export interface NavigationHistory {
  paths: string[];
  index: number;
}

const HISTORY_LIMIT = 100;

export function createNavigationHistory(path: string): NavigationHistory {
  return { paths: [path], index: 0 };
}

export function pushNavigation(history: NavigationHistory, path: string): NavigationHistory {
  if (history.paths[history.index] === path) return history;
  const paths = [...history.paths.slice(0, history.index + 1), path];
  if (paths.length > HISTORY_LIMIT) paths.splice(0, paths.length - HISTORY_LIMIT);
  return { paths, index: paths.length - 1 };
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
