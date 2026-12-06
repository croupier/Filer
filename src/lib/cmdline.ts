/// Текстовый слой строки панели (TC 3.7, шаг 1). Ответ команды приходит из Rust
/// одним объектом, а журнал показывает по одной строке, поэтому здесь решается,
/// что именно видит пользователь: итог, строки вывода и всё, что в этом выводе
/// потеряно.
///
/// Почему вывод не показывается целиком: журнал хранит последние 100 записей
/// (`src/App.tsx:231` — `current.slice(-99)`), и одна команда с тысячестрочным
/// `dir /s` вытеснила бы из него историю всех предыдущих операций. Остаток
/// назван числом строк, а не молчанием.
import { formatNumber } from './format';
import type { CommandOutcome } from './files';

/// Потолок ожидания в секундах — то же значение, что `COMMAND_CEILING_MS` в
/// `src-tauri/src/cmdline.rs`. Здесь он называется текстом, иначе «снята» в
/// журнале висит без объяснения, сколько именно пришлось ждать.
export const COMMAND_CEILING_SECONDS = 60;

/// Сколько строк вывода уходит в журнал.
export const COMMAND_LOG_LINES = 20;

/// Команда в подписи: строка может быть в несколько сотен символов, и целиком она
/// вытеснила бы из записи журнала всё остальное.
export function commandLabel(line: string, limit = 60): string {
  const trimmed = line.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit)}…`;
}

/// Сколько строк в выводе: пустой ответ — это ноль строк, а не одна пустая.
export function commandLineCount(outcome: CommandOutcome): number {
  if (!outcome.output) return 0;
  return outcome.output.split(/\r?\n/).length;
}

/// Одна строка итога: чем завершилось, сколько заняло и что в выводе не целое.
/// `directory` отличает внутренний `cd` от запуска процесса: у перехода нет кода
/// возврата, и «без кода» было бы правдой без смысла.
export function commandSummary(outcome: CommandOutcome, label: string): string {
  const lines = commandLineCount(outcome);
  const notes: string[] = [];
  if (outcome.timedOut) notes.push(`не уложилась в ${formatNumber(COMMAND_CEILING_SECONDS)} с и снята`);
  if (outcome.truncated) notes.push('байт больше потолка — вывод обрезан');
  if (outcome.lossy) notes.push('часть байт не читается как текст');
  if (outcome.directory) notes.push(`переход: ${outcome.directory}`);
  const finish = outcome.directory
    ? 'выполнена внутри'
    : outcome.exit === null
      ? 'без кода возврата'
      : `код ${formatNumber(outcome.exit)}`;
  const tail = notes.length > 0 ? ` · ${notes.join(' · ')}` : '';
  return `команда «${label}» — ${finish} · ${formatNumber(outcome.durationMs)} мс · строк вывода ${formatNumber(lines)}${tail}`;
}

/// Строки вывода для журнала: не больше `COMMAND_LOG_LINES`, остаток назван числом.
export function commandOutputLines(outcome: CommandOutcome, limit = COMMAND_LOG_LINES): string[] {
  const rows = outcome.output ? outcome.output.split(/\r?\n/) : [];
  if (rows.length <= limit) return rows;
  const rest = rows.length - limit;
  // Пометка — отдельная запись журнала: приклеенная к последней строке вывода,
  // она выглядела бы как напечатанная самой командой.
  return [...rows.slice(0, limit), `… и ещё ${formatNumber(rest)} строк(и) вывода`];
}
