import type { SelectionScope, Task } from '../types';
import { formatCount, pluralize } from './format';

/// Строка 1.5 плана TC, остаток #348: донорские «Save selection» и «Restore
/// selection» (`Num /`, `.sandbox/tc-help/proc_select.htm`). Смысл пары — «вернуть
/// отметку, которая была до последней файловой операции», поэтому автоматический
/// снимок привязан к операции, а не к навигации: переход в другой каталог отметку
/// стирает, но прежним набором там делать нечего.
///
/// Снимок живёт в панели: какие пути отмечены и что лежит на странице знает
/// только она, а `App` видит зеркало выделения без границ страницы.

/// Донорские «file operation» — команды, после которых прежний набор имеет смысл
/// вернуть. `hash`, `reveal` и `open` диск не меняют: снимок после них совпал бы
/// с текущей отметкой и стёр бы прежний.
const FILE_OPERATIONS: readonly Task['kind'][] = [
  'copy',
  'move',
  'rename',
  'rename_many',
  'mkdir',
  'touch',
  'delete',
  'sync',
];

export function isFileOperation(task: Task): boolean {
  return FILE_OPERATIONS.includes(task.kind);
}

export interface SelectionSnapshot {
  /// Каталог, в котором набор был отмечен: вне него пути не восстановимы.
  dir: string;
  paths: string[];
  /// Объявленная область «выделен весь каталог» вместе со своими условиями:
  /// без них восстановленный скоуп солгал бы о составе отметки.
  scope: SelectionScope | null;
}

/// Снимок есть только когда есть что сохранять: пустая отметка без объявленной
/// области — отказ явной команды и молчание автоматической.
export function captureSnapshot(
  dir: string,
  selected: Iterable<string>,
  scope: SelectionSnapshot['scope'],
): SelectionSnapshot | null {
  const paths = [...new Set(selected)];
  if (!dir) return null;
  if (scope === null && paths.length === 0) return null;
  return { dir, paths, scope };
}

export interface RestoreLive {
  dir: string;
  query: string;
  showHidden: boolean;
  pagePaths: Iterable<string>;
}

/// Числа отказа и числа успеха описывают разные вещи: размер снимка и размер
/// страницы. Общий флаг на оба случая читался бы двусмысленно.
export type RestorePlan =
  | {
      ok: true;
      paths: string[];
      restored: number;
      /// Пути снимка, которых на странице нет: отметка невидимого превратила бы
      /// `F5` в копирование того, что пользователь не видит.
      dropped: number;
      scope: SelectionScope | null;
      scopeDropped: boolean;
      pageRows: number;
    }
  | { ok: false; reason: 'none'; liveDir: string }
  | { ok: false; reason: 'other-dir'; snapshotDir: string; liveDir: string; snapshotPaths: number }
  | { ok: false; reason: 'off-page'; snapshotDir: string; liveDir: string; snapshotPaths: number };

export function planRestore(snapshot: SelectionSnapshot | null, live: RestoreLive): RestorePlan {
  if (snapshot === null) return { ok: false, reason: 'none', liveDir: live.dir };
  if (snapshot.dir !== live.dir) {
    return {
      ok: false,
      reason: 'other-dir',
      snapshotDir: snapshot.dir,
      liveDir: live.dir,
      snapshotPaths: snapshot.paths.length,
    };
  }
  const page = new Set(live.pagePaths);
  const paths = snapshot.paths.filter((path) => page.has(path));
  const restorableScope =
    snapshot.scope !== null && snapshot.scope.query === live.query && snapshot.scope.showHidden === live.showHidden
      ? snapshot.scope
      : null;
  // Пустая страница убивает и возврат области: скоуп при нуле строк описывает
  // пустой набор, а строка журнала при этом сказала бы «восстановлено», оставив
  // над списком плашку «выделен весь каталог» без единой видимой отметки.
  if (paths.length === 0 && (restorableScope === null || page.size === 0)) {
    return {
      ok: false,
      reason: 'off-page',
      snapshotDir: snapshot.dir,
      liveDir: live.dir,
      snapshotPaths: snapshot.paths.length,
    };
  }
  return {
    ok: true,
    paths,
    restored: paths.length,
    dropped: snapshot.paths.length - paths.length,
    scope: restorableScope,
    scopeDropped: snapshot.scope !== null && restorableScope === null,
    pageRows: page.size,
  };
}

export type SaveSource = 'auto' | 'menu';

/// Автоматический снимок молчит: он происходит на каждую файловую операцию и
/// затопил бы журнал командами. Явная команда обязана назвать результат,
/// включая отказ.
export function saveSnapshotLog(
  snapshot: SelectionSnapshot | null,
  source: SaveSource,
): { text: string; level: 'info' | 'warning' } | null {
  if (source === 'auto') return null;
  if (snapshot === null) {
    return { text: 'Выделение: сохранять нечего — объекты не отмечены', level: 'warning' };
  }
  const scope = snapshot.scope ? ', включая объявленную область' : '';
  return { text: `Выделение: сохранено ${formatCount(snapshot.paths.length)}${scope}`, level: 'info' };
}

export function restoreLog(plan: RestorePlan): { text: string; level: 'info' | 'warning' } {
  if (!plan.ok) {
    if (plan.reason === 'none') {
      return { text: 'Выделение: восстанавливать нечего — снимка нет', level: 'warning' };
    }
    if (plan.reason === 'other-dir') {
      return {
        text: `Выделение: снимок из другого каталога (${plan.snapshotDir}), в списке (${plan.liveDir}) восстановление невозможно`,
        level: 'warning',
      };
    }
    return {
      text: `Выделение: ни одного объекта из снимка нет на загруженной странице (снимок: ${formatCount(plan.snapshotPaths)})`,
      level: 'warning',
    };
  }
  // Форма после «из» — родительный падеж: «из 1 строки», «из 2 строк».
  const parts = [`восстановлено ${formatCount(plan.restored)} из ${pluralize(plan.pageRows, 'строки', 'строк', 'строк')}`];
  if (plan.dropped > 0) parts.push(`вне страницы ${formatCount(plan.dropped)}`);
  if (plan.scope !== null) parts.push('объявленная область возвращена');
  if (plan.scopeDropped) parts.push('область не возвращена: условия фильтра изменились');
  return { text: `Выделение: ${parts.join(' · ')}`, level: 'info' };
}
