import { parseVisitLog, type Visit } from './navigationHistory';

export const WORKSPACE_KEY = 'filer.workspace.v1';
export const WORKSPACE_TAB_LIMIT = 20;

/// Замок вкладки, переживающий перезапуск (TC 2.7, #232). Два донорских режима
/// различаются наличием сохранённого пути: «Lock this tab: You cannot change dirs on
/// locked tabs» — `keep`, путь менять нельзя, своего корня у замка нет; «Locked, but
/// directory changes allowed: Reverts to the saved dir when switching …» — `revert`,
/// путь на момент закрепления и есть тот корень, к которому вкладка возвращается.
/// Формы разведены типом, а не флагом с необязательным полем: у `keep` корня быть не
/// может, и пара `{ locked: true, lockRoot: undefined }` не оставила бы второй ветке
/// наблюдаемого различия (замер 08.12, Этап 204, класс `saved`/`savedBytes`).
export type TabLock = { mode: 'keep' } | { mode: 'revert'; root: string };

export interface WorkspacePanel {
  paths: string[];
  active: number;
  /// Журнал входов на каждую вкладку, тем же индексом, что и `paths`. `null` —
  /// вкладка без журнала: создана только что либо запись старше шага,
  /// который начал хранить счётчики.
  visits: (Visit[] | null)[];
  /// Замок той же позиции, что `paths` и `visits`. `null` — вкладка не закреплена:
  /// создана только что либо запись старше шага, который начал хранить замки.
  locks: (TabLock | null)[];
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
  /// И замок той же вкладки: без него закреплённая вкладка после перезапуска
  /// становится обычной, и пользователь теряет ровно то, что закреплял
  /// ради безопасности (#232).
  lock?: TabLock | null;
}

export function emptyWorkspace(): WorkspaceState {
  return {
    left: { paths: [], active: 0, visits: [], locks: [] },
    right: { paths: [], active: 0, visits: [], locks: [] },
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
  // Длины массивов не сравниваются: оба строятся тем же срезом, что и пути, а сверка
  // путей стоит в условии выше и уже решает случай разного состава вкладок. Страж,
  // которого ни один вход не делает решающим, — мёртвый код (правило Этапов 195/200/203).
  return a.every((log, index) => sameVisitLog(log, b[index]));
}

/// Сохранённый путь есть только у мягкого замка, поэтому сравнение идёт парой
/// признаков: режим и корень.
function lockRoot(lock: TabLock | null): string | null {
  return lock === null ? null : lock.mode === 'revert' ? lock.root : null;
}

function sameLock(a: TabLock | null, b: TabLock | null) {
  if (a === null || b === null) return a === b;
  return a.mode === b.mode && lockRoot(a) === lockRoot(b);
}

function sameLocks(a: (TabLock | null)[], b: (TabLock | null)[]) {
  return a.every((lock, index) => sameLock(lock, b[index]));
}

/// Замок читается с любой записи хранилища: неизвестный режим, пустой или с NUL
/// сохранённый путь, лишние поля — всё это отсутствие замка, а не отказ всей сессии.
function parseLock(value: unknown): TabLock | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as { mode?: unknown; root?: unknown };
  if (candidate.mode === 'keep') return { mode: 'keep' };
  if (candidate.mode !== 'revert') return null;
  const root = candidate.root;
  if (typeof root !== 'string' || root.length === 0 || root.includes('\0')) return null;
  return { mode: 'revert', root };
}

function parsePanel(value: unknown): WorkspacePanel | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as { paths?: unknown; active?: unknown; visits?: unknown; locks?: unknown };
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
  // Замки — те же позиции: запись старше шага, который начал их хранить, даёт `null`
  // у всех вкладок, и сессия восстанавливается без закреплений, а не отказом.
  const rawLocks = Array.isArray(candidate.locks) ? candidate.locks : [];
  const locks = paths.map((_, index) => parseLock(rawLocks[index]));
  return { paths, active, visits, locks };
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
  const locks = kept.map((tab) => tab.lock ?? null);
  const previous = workspace[side];
  // Сверка обязана включать и журналы, и замки: счётчик входов растёт и когда список
  // вкладок не меняется, а закрепление не меняет ни пути, ни журналы — короткое
  // замыкание по путям съело бы весь прогресс и оставило замок в памяти панели.
  if (previous.paths.length === paths.length
    && previous.paths.every((path, index) => path === paths[index])
    && previous.active === active
    && sameVisitLogs(previous.visits, visits)
    && sameLocks(previous.locks, locks)) {
    return workspace;
  }
  return { ...workspace, [side]: { paths, active, visits, locks } };
}
