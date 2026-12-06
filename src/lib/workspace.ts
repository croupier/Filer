import { parseVisitLog, type Visit } from './navigationHistory';

export const WORKSPACE_KEY = 'filer.workspace.v1';
export const WORKSPACE_TAB_LIMIT = 20;

export interface WorkspacePanel {
  paths: string[];
  active: number;
  /// Журнал входов на каждую вкладку, тем же индексом, что и `paths`. `null` —
  /// вкладка без журнала: создана только что либо запись старше шага,
  /// который начал хранить счётчики.
  visits: (Visit[] | null)[];
}

export interface WorkspaceState {
  left: WorkspacePanel;
  right: WorkspacePanel;
}

export interface WorkspaceTab {
  path: string;
  active: boolean;
  /// Панель отдаёт журнал активной и всех остальных вкладок: стек переходов не
  /// сохраняется, а счётчики переживают перезапуск.
  visits?: Visit[];
}

export function emptyWorkspace(): WorkspaceState {
  return {
    left: { paths: [], active: 0, visits: [] },
    right: { paths: [], active: 0, visits: [] },
  };
}

function sameVisitLog(a: Visit[] | null, b: Visit[] | null) {
  if (a === null || b === null) return a === b;
  return a.length === b.length
    && a.every((visit, index) => b[index].path === visit.path && b[index].visits === visit.visits
      // Запомненная строка входит в сверку: счётчик входов при уходе из каталога
      // не меняется, и короткое замыкание по счётчикам не пустило бы имя в
      // хранилище (#246 (в)).
      && b[index].cursor === visit.cursor);
}

function sameVisitLogs(a: (Visit[] | null)[], b: (Visit[] | null)[]) {
  return a.length === b.length && a.every((log, index) => sameVisitLog(log, b[index]));
}

function parsePanel(value: unknown): WorkspacePanel | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as { paths?: unknown; active?: unknown; visits?: unknown };
  if (!Array.isArray(candidate.paths)) return null;
  const paths = candidate.paths
    .filter((path): path is string => typeof path === 'string' && path.length > 0 && !path.includes('\0'))
    .slice(0, WORKSPACE_TAB_LIMIT);
  if (paths.length === 0) return null;
  const active = typeof candidate.active === 'number' && Number.isInteger(candidate.active)
    ? Math.max(0, Math.min(candidate.active, paths.length - 1))
    : 0;
  // Журналы привязаны к вкладке по позиции, поэтому читаются тем же срезом, что
  // и пути: лишние элементы хранилища отбрасываются, недостающие становятся `null`.
  const raw = Array.isArray(candidate.visits) ? candidate.visits : [];
  const visits = paths.map((_, index) => parseVisitLog(raw[index]));
  return { paths, active, visits };
}

export function parseWorkspace(value: unknown): WorkspaceState | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as { left?: unknown; right?: unknown };
  const left = parsePanel(candidate.left);
  const right = parsePanel(candidate.right);
  return left && right ? { left, right } : null;
}

export function updateWorkspacePanel(
  workspace: WorkspaceState,
  side: 'left' | 'right',
  tabs: WorkspaceTab[],
): WorkspaceState {
  if (tabs.length === 0) return workspace;
  const kept = tabs.slice(0, WORKSPACE_TAB_LIMIT);
  const paths = kept.map((tab) => tab.path);
  const active = Math.max(0, kept.findIndex((tab) => tab.active));
  const visits = kept.map((tab) => (tab.visits?.length ? tab.visits : null));
  const previous = workspace[side];
  // Сверка обязана включать журналы: счётчик входов растёт и когда список
  // вкладок не меняется, а короткое замыкание по путям съело бы весь прогресс.
  if (previous.paths.length === paths.length
    && previous.paths.every((path, index) => path === paths[index])
    && previous.active === active
    && sameVisitLogs(previous.visits, visits)) {
    return workspace;
  }
  return { ...workspace, [side]: { paths, active, visits } };
}
