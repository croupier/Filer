import { isRemotePath } from './files';

/// Донорские «Save tabs to file» / «Load tabs from file» (TC 2.7, #229 (д)).
/// Формат — тот же, что у `SAVELIST`: текстовый файл, по каталогу на строку,
/// без заголовка и экранирования, чтобы его читали любой редактор и
/// `Get-Content`, а набор вкладок переезжал между панелями и машинами.

const ABSOLUTE = /^([/\\]|[A-Za-z]:[\\/])/;

/// Строка является путём: абсолютная форма обеих семейств ОС либо донорская
/// `хост:/каталог`. Тот же признак читает и файл набора выделения
/// (`src/lib/selectionFile.ts`), чтобы две поверхности одного формата не
/// расходились в том, что они считают случайным текстом.
export function isPathLine(line: string): boolean {
  return ABSOLUTE.test(line) || isRemotePath(line);
}

/// Строки для записи: порядок вкладок как есть, повторы свёрнуты в первое
/// вхождение. Файл правится руками, и вторая строка того же каталога означала бы
/// дубликат, который панель тут же предложила бы закрыть.
export function tabSetLines(tabs: { path: string }[]): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const tab of tabs) {
    if (!tab.path || seen.has(tab.path)) continue;
    seen.add(tab.path);
    lines.push(tab.path);
  }
  return lines;
}

export interface AcceptedTabSet {
  paths: string[];
  /// Строки, повторившие уже принятый каталог.
  duplicates: number;
  /// Строки, которые каталогами не являются: относительные пути, заголовки,
  /// случайный текст. Молча сделать из них вкладку с нерабочим путём хуже, чем
  /// сказать пользователю про число строк.
  invalid: number;
}

/// Что становится вкладкой. Принимаются абсолютные локальные пути (`/…`,
/// `C:\…`, `\\сервер\шара`) и донорская форма `хост:/каталог`, включая `хост:`
/// без каталога — панель раскроет её в домашний. `~/…` не принимаем:
/// раскрытие домашнего каталога здесь зависело бы от ОС читающей машины.
export function acceptTabSet(lines: string[]): AcceptedTabSet {
  const seen = new Set<string>();
  const paths: string[] = [];
  let duplicates = 0;
  let invalid = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || seen.has(line)) {
      if (line) duplicates += 1;
      continue;
    }
    if (!isPathLine(line)) {
      invalid += 1;
      continue;
    }
    seen.add(line);
    paths.push(line);
  }
  return { paths, duplicates, invalid };
}
