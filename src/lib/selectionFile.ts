//! Донорская пара «Save selection to file» / «Load selection from file» (TC 1.5,
//! `.sandbox/tc-help/proc_select.htm`): «Saves the current selection to a plain
//! text file», «Restores the selection from a plain text file». Файл переносит
//! отметку между каталогами, машинами и перезапусками — в отличие от снимка
//! Этапа 206, который живёт в состоянии панели и стирается закрытием вкладки.
//!
//! Формат общий с `SAVELIST` и набором вкладок: текстовый файл, по пути на строку,
//! UTF-8, без заголовка и экранирования. Разбор тела держит ту же пару потолков,
//! что списки контрольных сумм (байты чтения и число строк), и тот же отказ на
//! двоичном теле; строка обрезается по краям, пустая строка не отказ.
//!
//! Слой чистый: здесь отбор строк, планы и тексты журнала. Чтение и запись файла
//! делают `preview_object` и `export_file_list`, а отметку применяет панель —
//! вне загруженной страницы пути невидимы, и решение о них называется здесь.

import { isRemotePath } from './files';
import { isPathLine } from './tabSet';
import { CHECKSUM_LIST_MAX_BYTES } from './checksums';
import { formatCount, formatNumber, pluralize } from './format';

/// Имя файла по умолчанию: набор ложится в каталог панели, чтобы появился в том же
/// списке, откуда отмечен.
export const SELECTION_FILE_NAME = 'selection.txt';

/// Потолки тела — та же пара, что у списков контрольных сумм: чтение ограничено
/// байтами, разбор — строками. Запись держит те же числа, иначе панель создала бы
/// файл, который сама же отказывается читать обратно.
export const SELECTION_FILE_MAX_LINES = 20_000;
export const SELECTION_FILE_MAX_BYTES = CHECKSUM_LIST_MAX_BYTES;

/// Стартовое содержимое поля пути. Для удалённой панели — пустая строка: файл
/// набора лежит на локальном диске, а относительный путь уехал бы в рабочую
/// папку процесса, а не в каталог `host:/tmp`.
export function selectionFileSuggestion(dir: string, remote: boolean): string {
  if (!dir || remote) return '';
  const separator = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return `${dir.replace(/[\\/]+$/, '')}${separator}${SELECTION_FILE_NAME}`;
}

/// Путь из поля: пустое значение и удалённая форма отказывают до всякого
/// обращения к диску — у `preview_object` и `export_file_list` удалённого доступа нет.
export type SelectionFileTarget =
  | { ok: true; path: string }
  | { ok: false; reason: 'no-file' | 'remote-file' };

export function selectionFileTarget(file: string): SelectionFileTarget {
  const path = file.trim();
  if (!path) return { ok: false, reason: 'no-file' };
  if (isRemotePath(path)) return { ok: false, reason: 'remote-file' };
  return { ok: true, path };
}

/// Что пойдёт в файл: отмеченные строки в порядке списка, затем отмеченные пути
/// вне страницы. `expanded` — список, развёрнутый из объявленной области «весь
/// каталог»: этих путей у панели нет, и без развёртки файл описывал бы страницу,
/// а не отметку, которую видит пользователь. Записываются все отмеченные пути,
/// невидимые тоже: иначе файл потерял бы часть набора, а загрузка назвала бы его
/// целым.
export function selectionToSave(
  pagePaths: Iterable<string>,
  selected: Iterable<string>,
  expanded: string[] | null,
): string[] {
  const marks = [...new Set(selected)];
  const markSet = new Set(marks);
  const taken = new Set<string>();
  const paths: string[] = [];
  const push = (path: string) => {
    if (taken.has(path)) return;
    taken.add(path);
    paths.push(path);
  };
  // Без области порядок берётся из списка: файл читается как отметка страницы,
  // а не как порядок кликов, — то же решение, что у списка найденных объектов.
  if (expanded === null) {
    for (const path of pagePaths) if (markSet.has(path)) push(path);
  } else {
    for (const path of expanded) push(path);
  }
  for (const path of marks) push(path);
  return paths;
}

export type SelectionSavePlan =
  | { ok: true; file: string; paths: string[]; expanded: boolean }
  // `empty` и `over-lines` — отдельные ветки: у союзного значения в `reason`
  // сужение до `over-bytes` не снимается, и `plan.bytes` в сборщике строки не
  // компилируется.
  | { ok: false; reason: 'empty'; count: number }
  | { ok: false; reason: 'over-lines'; count: number }
  | { ok: false; reason: 'over-bytes'; count: number; bytes: number };

/// План записи. Нулевой набор отказывает, а не затирает ранее сохранённый файл —
/// то же правило, что у `export_file_list` на стороне Rust.
export function planSelectionSave(
  file: string,
  paths: string[],
  expanded: boolean,
): SelectionSavePlan {
  const count = paths.length;
  if (count === 0) return { ok: false, reason: 'empty', count };
  if (count > SELECTION_FILE_MAX_LINES) return { ok: false, reason: 'over-lines', count };
  const bytes = paths.reduce((total, path) => total + path.length + 1, 0);
  if (bytes > SELECTION_FILE_MAX_BYTES) return { ok: false, reason: 'over-bytes', count, bytes };
  return { ok: true, file, paths, expanded };
}

/// Разбор тела файла набора. `truncated` — признак, что чтение упёрлось в потолок
/// байт: тело неполное, и применять его как отметку нельзя.
export interface SelectionFileBody {
  paths: string[];
  /// Строк в теле всего — по ней читается и число пустых строк, и отказ по потолку.
  lines: number;
  blanks: number;
  duplicates: number;
  /// Строк, которые путями не являются: относительные пути, заголовки, случайный
  /// текст. Молчаливый пропуск такой строки означал бы потерю части набора.
  invalid: number;
  truncated: boolean;
  overLines: boolean;
}

export function parseSelectionBody(text: string, options: { truncated?: boolean } = {}): SelectionFileBody {
  // Последний перевод строки оканчивает последнюю строку, а не начинает новую:
  // без отсечения обычный файл «/tmp/a\n» печатал бы «пустых строк: 1» и отказ
  // называл бы на строку больше, чем в наборе. `split` всегда отдаёт хотя бы одну
  // строку, поэтому пустое тело приходит как «» и после отсечения становится 0.
  const rows = text.split(/\r\n|\n|\r/);
  if (rows[rows.length - 1] === '') rows.pop();
  const seen = new Set<string>();
  const paths: string[] = [];
  let blanks = 0;
  let duplicates = 0;
  let invalid = 0;
  for (const raw of rows) {
    const line = raw.trim();
    if (!line) {
      blanks += 1;
      continue;
    }
    if (!isPathLine(line)) {
      invalid += 1;
      continue;
    }
    if (seen.has(line)) {
      duplicates += 1;
      continue;
    }
    seen.add(line);
    paths.push(line);
  }
  return {
    paths,
    lines: rows.length,
    blanks,
    duplicates,
    invalid,
    truncated: options.truncated === true,
    overLines: paths.length > SELECTION_FILE_MAX_LINES,
  };
}

export interface SelectionLoadLive {
  file: string;
  /// Пути загруженной страницы: отметку получают только они.
  pagePaths: Iterable<string>;
  /// Текущая отметка панели — по ней считается «снято», потому что загрузка
  /// заменяет набор, а не дополняет его (донорский глагол — «restores»).
  selected: Iterable<string>;
  /// Панель держит объявленную область «весь каталог».
  hadScope: boolean;
}

export type SelectionLoadPlan =
  | {
      ok: true;
      file: string;
      paths: string[];
      marked: number;
      unmarked: number;
      outside: number;
      blanks: number;
      duplicates: number;
      invalid: number;
      droppedScope: boolean;
    }
  | { ok: false; reason: 'truncated'; file: string; bytes: number }
  | { ok: false; reason: 'over-lines'; file: string; count: number }
  | { ok: false; reason: 'no-paths'; file: string; lines: number; blanks: number; invalid: number }
  | { ok: false; reason: 'off-page'; file: string; count: number; pageRows: number };

/// Что даёт загрузка: отметку получают только строки загруженной страницы. Решение
/// то же, что у возврата снимка (Этап 206): отметка невидимого превратила бы `F5`
/// в копирование того, чего пользователь не видит, — а файл из другого каталога
/// как раз и обязан назвать принятую часть числом. Прежняя отметка при этом
/// заменяется целиком, поэтому «снято» считает все снятые пути, а не только
/// видимые.
export function planSelectionLoad(body: SelectionFileBody, live: SelectionLoadLive): SelectionLoadPlan {
  if (body.truncated) {
    return { ok: false, reason: 'truncated', file: live.file, bytes: SELECTION_FILE_MAX_BYTES };
  }
  if (body.overLines) {
    return { ok: false, reason: 'over-lines', file: live.file, count: body.paths.length };
  }
  if (body.paths.length === 0) {
    return {
      ok: false,
      reason: 'no-paths',
      file: live.file,
      lines: body.lines,
      blanks: body.blanks,
      invalid: body.invalid,
    };
  }
  const page = new Set(live.pagePaths);
  const paths = body.paths.filter((path) => page.has(path));
  if (paths.length === 0) {
    return {
      ok: false,
      reason: 'off-page',
      file: live.file,
      count: body.paths.length,
      pageRows: page.size,
    };
  }
  const taken = new Set(paths);
  let unmarked = 0;
  for (const path of live.selected) if (!taken.has(path)) unmarked += 1;
  return {
    ok: true,
    file: live.file,
    paths,
    marked: paths.length,
    unmarked,
    outside: body.paths.length - paths.length,
    blanks: body.blanks,
    duplicates: body.duplicates,
    invalid: body.invalid,
    droppedScope: live.hadScope,
  };
}

export function selectionSaveLog(plan: SelectionSavePlan): { text: string; level: 'success' | 'warning' } {
  if (!plan.ok) {
    if (plan.reason === 'empty') {
      return { text: 'Выделение в файл: сохранять нечего — объекты не отмечены', level: 'warning' };
    }
    if (plan.reason === 'over-lines') {
      return {
        text: `Выделение в файл: объектов больше ${formatNumber(SELECTION_FILE_MAX_LINES)}, набор не пишется (отмечено: ${formatNumber(plan.count)})`,
        level: 'warning',
      };
    }
    return {
      text: `Выделение в файл: тело вышло бы ${formatNumber(plan.bytes)} байт при потолке ${formatNumber(SELECTION_FILE_MAX_BYTES)} — панель не прочитала бы такой набор целиком (отмечено: ${formatNumber(plan.count)})`,
      level: 'warning',
    };
  }
  const parts = [`сохранён ${plan.file}`, `записано ${formatCount(plan.paths.length)}`];
  if (plan.expanded) parts.push('область „весь каталог“ развёрнута');
  return { text: `Выделение в файл: ${parts.join(' · ')}`, level: 'success' };
}

/// Строка итога загрузки: принятая часть называется всегда, отказ — числами, из-за
/// которых он случился.
export function selectionLoadLog(plan: SelectionLoadPlan): { text: string; level: 'success' | 'warning' } {
  if (!plan.ok) {
    if (plan.reason === 'truncated') {
      return {
        text: `Выделение из файла: тело длиннее ${formatNumber(plan.bytes)} байт (${plan.file}) — набор не применяется`,
        level: 'warning',
      };
    }
    if (plan.reason === 'over-lines') {
      return {
        text: `Выделение из файла: путей больше ${formatNumber(SELECTION_FILE_MAX_LINES)} (в файле: ${formatNumber(plan.count)}) — набор не применяется`,
        level: 'warning',
      };
    }
    if (plan.reason === 'no-paths') {
      const notes = [`строк: ${formatNumber(plan.lines)}`];
      if (plan.blanks > 0) notes.push(`пустых: ${formatNumber(plan.blanks)}`);
      if (plan.invalid > 0) notes.push(`без пути: ${formatNumber(plan.invalid)}`);
      return { text: `Выделение из файла: путей нет (${notes.join(', ')})`, level: 'warning' };
    }
    return {
      text: `Выделение из файла: ни один путь не относится к списку каталога (путей: ${formatNumber(plan.count)}, строк страницы: ${formatNumber(plan.pageRows)})`,
      level: 'warning',
    };
  }
  const parts = [`отмечено ${formatCount(plan.marked)}`];
  if (plan.outside > 0) parts.push(`вне страницы: ${formatCount(plan.outside)}`);
  if (plan.unmarked > 0) parts.push(`снято: ${formatCount(plan.unmarked)}`);
  // Счётчики строк печатаются числом, а не формой «1 объект»: существительное уже
  // стоит в подписи, а род у них разный — то же решение, что у повторов набора
  // вкладок (`src/components/FilePanel.tsx:3092`).
  if (plan.duplicates > 0) parts.push(`повторов: ${formatNumber(plan.duplicates)}`);
  if (plan.invalid > 0) parts.push(`строк без пути: ${formatNumber(plan.invalid)}`);
  if (plan.blanks > 0) parts.push(`пустых строк: ${formatNumber(plan.blanks)}`);
  if (plan.droppedScope) parts.push('область „весь каталог“ снята');
  return { text: `Выделение из файла: ${parts.join(' · ')}`, level: 'success' };
}

/// Отказ по пути из поля — общий у обоих входов: у команды два входа (меню панели
/// и «Файл → Команды»), и тексты обязаны совпадать.
export function selectionFileTargetLog(
  mode: 'save' | 'load',
  reason: 'no-file' | 'remote-file',
  file: string,
): { text: string; level: 'warning' } {
  const subject = mode === 'save' ? 'Выделение в файл' : 'Выделение из файла';
  if (reason === 'no-file') return { text: `${subject}: путь файла не задан`, level: 'warning' };
  return {
    text: `${subject}: набор лежит на локальном диске, а указано ${file}`,
    level: 'warning',
  };
}

/// Двоичное тело названо отказом, а не пустым списком: у просмотрщика такой файл
/// тоже не текст, и молчаливое «путей нет» скрыло бы подмену файла.
export function selectionBinaryLog(file: string): { text: string; level: 'warning' } {
  return { text: `Выделение из файла: ${file} не похож на текстовый набор путей`, level: 'warning' };
}

export function selectionFailureLog(mode: 'save' | 'load', error: unknown): { text: string; level: 'error' } {
  const subject = mode === 'save' ? 'Выделение в файл' : 'Выделение из файла';
  return {
    text: `${subject}: ${error instanceof Error ? error.message : String(error)}`,
    level: 'error',
  };
}

/// Форма «N строк» для заголовка окна: слово подбирается по числу, а не по роду
/// команды, иначе подпись менялась бы от порядка открытия.
export function selectionFileHeading(mode: 'save' | 'load', count: number): string {
  return mode === 'save'
    ? `Сохранить выделение в файл (${pluralize(count, 'объект', 'объекта', 'объектов')})`
    : 'Загрузить выделение из файла';
}
