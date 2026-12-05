import { formatNumber } from './format';
import type { CompareSide, CompareVerdict, FileEntry } from '../types';

/// Правила выделения после «Сравнить каталоги» (TC 2.11, `Shift+F2`). Чистый модуль:
/// здесь нет ни IPC, ни React — он превращает ответ `compare_directories` в то, что
/// делает панель.
///
/// Донор отмечает не «всё разное». Из декомпилированной `TOTALCMD.CHM`
/// (`options_compare.htm`): «Newer files are selected. Files missing in one directory
/// are also selected in the other. Only newer files are marked, not all differing
/// files.» Поэтому `older` и `size_only` остаются без выделения, а `conflict` (каталог
/// против файла) добавлен от себя: перенос по такому выделению удаляет объект другого
/// типа, и молчать в этом месте нельзя.
export const markedVerdicts: ReadonlySet<CompareVerdict> = new Set<CompareVerdict>([
  'only_here',
  'newer',
  'conflict',
]);

export function isMarked(verdict: CompareVerdict | undefined): boolean {
  return verdict !== undefined && markedVerdicts.has(verdict);
}

/// Путь → вердикт. Ключ — абсолютный путь своей стороны, поэтому смешать панели
/// невозможно: одни и те же имена в двух каталогах дают разные ключи.
export function verdictMap(side: CompareSide): Map<string, CompareVerdict> {
  const map = new Map<string, CompareVerdict>();
  side.rows.forEach((row) => map.set(row.path, row.verdict));
  return map;
}

/// Помеченные строки как объекты списка. Панель загружает одну страницу, а
/// различия считаются по всему каталогу: без этих объектов вне страницы нечем
/// было бы наполнить выделение, и `F5` перенёс бы только видимую часть.
/// `hidden` выставлен по ответу сравнения — скрытые объекты в него не попали,
/// потому что читались с настройкой панели.
export function markedEntries(side: CompareSide): FileEntry[] {
  return side.rows
    .filter((row) => isMarked(row.verdict))
    .map((row) => ({
      name: row.name,
      path: row.path,
      isDir: row.isDir,
      size: row.size,
      modified: row.modified,
      readOnly: row.readOnly,
      hidden: false,
      extension: row.name.includes('.') ? row.name.split('.').pop()?.toLowerCase() ?? null : null,
      unavailable: false,
    }));
}

export function markedPaths(side: CompareSide): string[] {
  return markedEntries(side).map((entry) => entry.path);
}

/// Что скрывает режим «скрыть одинаковые» (TC «Mark newer, hide same»): ровно `same`.
/// `older` остаётся видимым — пользователь должен видеть, какую пару он пропускает,
/// а объекты, которых в ответе нет вовсе (новые с тех пор), тем более не скрываются.
export function hiddenSamePaths(side: CompareSide): Set<string> {
  const hidden = new Set<string>();
  side.rows.forEach((row) => {
    if (row.verdict === 'same') hidden.add(row.path);
  });
  return hidden;
}

export interface CompareTotals {
  differences: number;
  same: number;
  sizeOnly: number;
  conflict: number;
  missingThere: number;
}

export function compareTotals(side: CompareSide): CompareTotals {
  return {
    differences: side.counts.onlyHere + side.counts.newer + side.counts.conflict,
    same: side.counts.same,
    sizeOnly: side.counts.sizeOnly,
    conflict: side.counts.conflict,
    missingThere: side.counts.missingThere,
  };
}

/// Строка сводки для журнала и панели. Названы все корзины, включая те, что не
/// выделяются: иначе «различий 3» при десяти непохожих парах выглядит как ошибка счёта.
export function compareSummary(side: CompareSide, deep: boolean): string {
  const totals = compareTotals(side);
  const parts = [
    `отмечено ${formatNumber(totals.differences)}`,
    `отсутствует здесь ${formatNumber(side.counts.missingThere)}`,
    `новее ${formatNumber(side.counts.newer)}`,
    `совпадает ${formatNumber(side.counts.same)}`,
  ];
  if (side.counts.older > 0) parts.push(`старше ${formatNumber(side.counts.older)}`);
  if (totals.sizeOnly > 0) parts.push(`размер разный при том же времени ${formatNumber(totals.sizeOnly)}`);
  if (totals.conflict > 0) parts.push(`каталог против файла ${formatNumber(totals.conflict)}`);
  const scope = deep ? 'с подкаталогами' : 'в этом каталоге';
  const tail = side.truncated ? ' · список усечён потолком, сравнение неполное' : '';
  return `${scope}: ${parts.join(', ')}${tail}`;
}

/// Индекс ближайшей строки-различия от курсора. Обход кольцевой: после последней
/// строки продолжается с начала, иначе «к следующему отличию» упирается в конец
/// страницы и молчит. Строки без вердикта (появились после сравнения) не считаются.
export function nextDifferenceIndex(
  paths: string[],
  verdicts: Map<string, CompareVerdict>,
  from: number,
  forward = true,
): number | null {
  if (paths.length === 0) return null;
  const start = Math.max(0, Math.min(paths.length - 1, from));
  for (let step = 1; step <= paths.length; step += 1) {
    const index = forward ? (start + step) % paths.length : (start - step + paths.length * 2) % paths.length;
    if (isMarked(verdicts.get(paths[index]!))) return index;
  }
  return null;
}
