/// Текстовый слой строки панели (TC 3.7, шаг 1). Ответ команды приходит из Rust
/// одним объектом, а журнал показывает по одной строке, поэтому здесь решается,
/// что именно видит пользователь: итог, строки вывода и всё, что в этом выводе
/// потеряно.
///
/// Почему вывод не показывается целиком: журнал хранит последние 100 записей
/// (`src/App.tsx:231` — `current.slice(-99)`), и одна команда с тысячестрочным
/// `dir /s` вытеснила бы из него историю всех предыдущих операций. Остаток
/// назван числом строк, а не молчанием.
import { formatBytes, formatNumber } from './format';
import type { CommandOutcome } from './files';

/// Потолок ожидания в секундах — то же значение, что `COMMAND_CEILING_MS` в
/// `src-tauri/src/cmdline.rs`. Здесь он называется текстом, иначе «снята» в
/// журнале висит без объяснения, сколько именно пришлось ждать.
export const COMMAND_CEILING_SECONDS = 60;

/// Сколько строк вывода уходит в журнал.
export const COMMAND_LOG_LINES = 20;

/// Потолок байт ответа: то же число, что `MAX_COMMAND_OUTPUT_BYTES` в
/// `src-tauri/src/cmdline.rs`. Окно полного вывода обязано называть его словами,
/// иначе усечённое тело пользователь примет за весь вывод команды.
export const COMMAND_OUTPUT_BYTE_LIMIT = 64 * 1024;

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
  // Снятие по запросу и потолок — разные причины: первая означает «я остановил»,
  // вторая — «команда не успела». Оба флага разом значат «сняли раньше стены»,
  // поэтому вторая формулировка вытесняется, а не добавляется к первой.
  if (outcome.cancelled) {
    notes.push(`снята по запросу пользователя раньше потолка ${formatNumber(COMMAND_CEILING_SECONDS)} с`);
  } else if (outcome.timedOut) {
    notes.push(`не уложилась в ${formatNumber(COMMAND_CEILING_SECONDS)} с и снята`);
  }
  if (outcome.truncated) notes.push('байт больше потолка — вывод обрезан');
  if (outcome.lossy) notes.push('часть байт не читается как текст');
  if (outcome.directory) notes.push(`переход: ${outcome.directory}`);
  // `остановлена пользователем` стоит выше `без кода возврата`: у снятого
  // процесса кода нет, и одна только фраза «без кода» не объясняла бы, почему.
  const finish = outcome.directory
    ? 'выполнена внутри'
    : outcome.cancelled
      ? 'остановлена пользователем'
      : outcome.exit === null
        ? 'без кода возврата'
        : `код ${formatNumber(outcome.exit)}`;
  const tail = notes.length > 0 ? ` · ${notes.join(' · ')}` : '';
  return `команда «${label}» — ${finish} · ${formatNumber(outcome.durationMs)} мс · строк вывода ${formatNumber(lines)}${tail}`;
}

/// Строки вывода для журнала: не больше `COMMAND_LOG_LINES`, остаток назван числом.
export function commandOutputLines(outcome: CommandOutcome, limit = COMMAND_LOG_LINES): string[] {
  const rows = commandBodyRows(outcome);
  if (rows.length <= limit) return rows;
  const rest = rows.length - limit;
  // Пометка — отдельная запись журнала: приклеенная к последней строке вывода,
  // она выглядела бы как напечатанная самой командой.
  return [...rows.slice(0, limit), `… и ещё ${formatNumber(rest)} строк(и) вывода`];
}

/// Полный вывод построчно. Отдельная функция, а не `outcome.output.split(...)`.
/// потому что пустой ответ — это ноль строк, а не одна пустая: окно по этому числу
/// решает, показывать тело или «Команда ничего не вывела».
export function commandBodyRows(outcome: CommandOutcome): string[] {
  return outcome.output ? outcome.output.split(/\r?\n/) : [];
}

/// Сколько строк журнал не показал: у окна и у кнопки панели один источник числа,
/// иначе плашка «+N» и пометка в журнале разошлись бы при переносе лимита.
export function commandHiddenLines(outcome: CommandOutcome, limit = COMMAND_LOG_LINES): number {
  return Math.max(0, commandBodyRows(outcome).length - limit);
}

/// Чем именно вывод неполон: три причины дают три разных хвоста, и слово
/// «обрезан» для всех трёх было бы неправдой.
///
/// Про усечение называется потолок, а не число прочитанных байт: Rust режет каждый
/// поток отдельно (`read_capped` в `src-tauri/src/cmdline.rs`), и тело со вставкой
/// «поток ошибок:» больше одного потока — «показаны первые N» по нему соврало бы.
export function commandOutputNotice(outcome: CommandOutcome): string | null {
  // Порядок веток значим: оба флага одновременно означают «сняли раньше, чем
  // кончился потолок», и называть такой ответ потолком было бы неправдой.
  if (outcome.cancelled) {
    return 'команда остановлена по запросу пользователя — вывод оборван на этом месте';
  }
  if (outcome.timedOut) {
    return `команда снята по потолку ${formatNumber(COMMAND_CEILING_SECONDS)} с — вывод оборван на этом месте`;
  }
  if (outcome.truncated) {
    return `оболочка отдала больше ${formatBytes(COMMAND_OUTPUT_BYTE_LIMIT)} на поток — часть вывода не попала в ответ`;
  }
  if (outcome.lossy) {
    return 'часть байт не читается как текст и показана заменителем';
  }
  return null;
}

/// Клавиша подстановки объекта под курсором (#255 (г), TC 3.7). Донор различает три
/// ENTER: «ENTER The command line is executed», «CTRL+ENTER The file under the cursor
/// in the source directory is added to the end of the command line» и «CTRL+SHIFT+ENTER
/// The file under the cursor including its path is added to the end of the command line»
/// (`.sandbox/tc-help/cmdline.htm`). Голый ENTER и ENTER с Alt остаются полевым поведением:
/// `Alt+Enter` — свойства, а не строка.
///
/// `metaKey` приравнен к `Ctrl`: на macOS это единственная клавиша-модификатор текста,
/// и поле строки должно отвечать ей так же, как на Windows и Linux.
export function commandLineInsertMode(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): 'name' | 'path' | null {
  if (event.key !== 'Enter') return null;
  if (event.altKey) return null;
  if (!event.ctrlKey && !event.metaKey) return null;
  return event.shiftKey ? 'path' : 'name';
}

/// Строка с подставленным объектом: `name` даёт имя, `path` — путь целиком. `null`
/// значит «править нечего»: курсор сошёл на нет (пустая панель, загрузка), и поле
/// обязано остаться с набранным, а не получить хвост из `undefined`.
///
/// Имя с пробелом или табом отдаётся в двойных кавычках: обе оболочки режут строку по
/// пробелам (`cmd.exe /C`, POSIX-шел), а двойные кавычки понимают обе — одинарные живут
/// только в POSIX. Кавычка внутри имени экранируется обратным слэшем: это читает POSIX,
/// а на Windows имя с `"` невозможно, так что второго владельца у правила нет.
export function commandLineWithEntry(
  line: string,
  entry: { name: string; path: string } | undefined,
  mode: 'name' | 'path',
): string | null {
  const value = entry ? (mode === 'path' ? entry.path : entry.name) : '';
  if (!value) return null;
  const needsQuotes = /[\s"]/.test(value);
  const piece = needsQuotes ? `"${value.replace(/"/g, '\\"')}"` : value;
  // Разделитель ставится только между словами: поле с конца пробелом уже разделено,
  // и второй пробел превратил бы подстановку в пустую строку аргумента.
  const gap = line.length === 0 || /\s$/.test(line) ? '' : ' ';
  return `${line}${gap}${piece}`;
}
