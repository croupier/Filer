/// Групповое переименование (TC 2.1, `Ctrl+M`): план новых имён без обращения к
/// диску и к IPC. Правило состоит из трёх полей, как в окне TC: набор операций
/// (`* ** C R N`), поиск с режимом «маска / подстрока / regex» и поле нового имени
/// с полями. Модуль возвращает строки «было → стало» в порядке исполнения и список
/// проблем — диалог обязан показать последствия до первой записи.
///
/// Порядок шагов — часть результата, а не деталь реализации: в наборе
/// «1.txt → 2.txt, 2.txt → 3.txt» первый шаг разрешён только после второго, иначе
/// приёмник занят и план падает на пустом месте.

export type RenameMode = 'glob' | 'contains' | 'regex';
export type RenameCase = 'keep' | 'lower' | 'upper';
/// `'remote'` — SSH-панель: файловая система другой машины нам неизвестна,
/// поэтому имя проверяется по POSIX-набору (Windows-запреты чужому каталогу не
/// относятся), а коллизии и регистровые строки считаются как на случай-
/// нечувствительной системе. Такой выбор строже нужного на Linux и мягче на
/// macOS: он может блокировать законную смену регистра, но не может silently
/// записать один файл другим.
export type RenamePlatform = 'windows' | 'macos' | 'linux' | 'remote';

export interface RenameRule {
  mode: RenameMode;
  /// Пустой поиск означает «задать имя целиком»: шаблон становится новым именем.
  search: string;
  /// Набор операций TC (`*` `**` `C` `R` `N` `[текст]`): применяется к имени первым,
  /// пустое поле означает «имя как в панели», а не «сбросить всё».
  ops: string;
  /// Шаблон нового имени: поля `[A] [N] [E] [C] [S] [c] [P] [G] [B0..] [T1..] [YMD]`,
  /// наши алиасы `[name] [base] [ext] [counter] [date] [time]`, ссылки на группы
  /// маски `$1…$9` и `%n`, `%3n`, а `[[` и `]]` — фигурные скобки в имени.
  /// Пустой шаблон при непустом поиске удаляет найденное.
  template: string;
  caseMode: RenameCase;
  start: number;
  step: number;
  /// Разрядность счётчика; 0 — ширина по наибольшему номеру набора.
  digits: number;
}

export interface RenameInput {
  path: string;
  name: string;
  modified: number | null;
  size?: number | null;
  isDir?: boolean;
}

export type RenameIssue =
  | 'empty'
  | 'separator'
  | 'forbidden'
  | 'tooLong'
  | 'unknown'
  | 'collision'
  | 'cycle';

export const ISSUE_LABELS: Record<RenameIssue, string> = {
  empty: 'имя получилось пустым',
  separator: 'имя содержит разделитель пути',
  forbidden: 'имя содержит запрещённый символ или зарезервировано',
  tooLong: 'имя длиннее 255 символов',
  unknown: 'неизвестное поле или операция в шаблоне',
  collision: 'такое имя уже занято',
  cycle: 'имена образуют цикл',
};

export interface RenameRow {
  path: string;
  from: string;
  to: string;
  issues: RenameIssue[];
  /// Имя меняется только по регистру. На случай-нечувствительной файловой системе
  /// это запись поверх себя, и исполнять такой шаг надо через промежуточное имя.
  caseOnly: boolean;
}

export interface RenamePlan {
  /// Строки в порядке исполнения.
  rows: RenameRow[];
  /// Файлы, которых правило не коснулось: маска не совпала или имя не изменилось.
  untouched: number;
  /// Строки с проблемами — их исполнять нельзя.
  blocked: number;
  patternError: string | null;
}

export const DEFAULT_RULE: RenameRule = {
  mode: 'glob',
  search: '',
  template: '[name]',
  ops: '',
  caseMode: 'keep',
  start: 1,
  step: 1,
  digits: 0,
};

/// Поля шаблона взяты из окна группового переименования TC 9 (список —
/// `TOTALCMD.CHM`, «Dialog Box - Multi-rename tool»). Регистр буквы значим, как в
/// TC: `[N]` — имя без расширения, а `[n]` — снять переключатель регистра.
/// Многословные алиасы `[name] [base] [ext] [counter] [date] [time]` совпадают с
/// именами колонок панели (TC 1.9) и с TC-буквами не спорят.
const ALIAS_FIELDS: Record<string, (ctx: TemplateContext, st: FieldState) => string> = {
  name: (ctx) => ctx.name,
  base: (ctx, st) => nameParts(ctx, st).base,
  ext: (ctx, st) => nameParts(ctx, st).ext,
  counter: (ctx) => ctx.counter,
  // Формат колонок панели, но от выбранного источником времени поля: `[T2][date]`
  // печатает дату открытия диалога, а не дату файла.
  date: (ctx, st) => dateText(st.stamp),
  time: (ctx, st) => timeText(st.stamp),
};

/// Буквенные поля TC, к которым применим срез символа: `[N2-5]`, `[E1]`, `[A2-]`,
/// `[P2-5]`, `[G2-]`. Поля пути берутся из `dirs`/`root`, которые считает
/// `splitPath`. Значения — функция, потому что `[N]` и `[E]` зависят от
/// переключателя `[I]`, а дата — от выбранного источника времени.
const LETTER_FIELDS: Record<string, (ctx: TemplateContext, st: FieldState) => string> = {
  A: (ctx) => ctx.name,
  N: (ctx, st) => nameParts(ctx, st).base,
  E: (ctx, st) => nameParts(ctx, st).ext,
  P: (ctx) => ctx.dirs[ctx.dirs.length - 1] ?? '',
  G: (ctx) => ctx.dirs[ctx.dirs.length - 2] ?? '',
};

/// Дата и время по буквам TC: `[Y] [y] [M] [D] [h] [H] [i] [m] [s]`. `[d]` и `[t]`
/// — формат текущей локали, как в окне TC (`/` и `:` в имя файла не попадают).
const DATE_FIELDS: Record<string, (d: Date) => string> = {
  Y: (d) => String(d.getFullYear()),
  y: (d) => pad(d.getFullYear() % 100, 2),
  M: (d) => pad(d.getMonth() + 1, 2),
  D: (d) => pad(d.getDate(), 2),
  h: (d) => pad(d.getHours(), 2),
  H: (d) => pad(d.getHours() % 12 || 12, 2),
  m: (d) => pad(d.getMinutes(), 2),
  s: (d) => pad(d.getSeconds(), 2),
  i: (d) => (d.getHours() < 12 ? 'am' : 'pm'),
  i1: (d) => (d.getHours() < 12 ? 'a' : 'p'),
  d: (d) => d.toLocaleDateString().replace(/\//g, '-'),
  t: (d) => d.toLocaleTimeString().replace(/:/g, '.'),
};

const CASE_SWITCHES: Record<string, CaseMode> = {
  U: 'upper',
  L: 'lower',
  F: 'title',
  f: 'titleEnglish',
  n: 'keep',
};

/// Разделители слов для «каждое слово с большой»: пробел и обе косые черты
/// (TC 9.0, fix 29.09.21: слэши тоже разделители).
const WORD_SEPARATOR = /[\s/\\]/;
const TITLE_SMALL_WORDS = new Set([
  'a', 'an', 'the', 'at', 'by', 'for', 'in', 'of', 'on', 'to', 'from', 'up', 'and', 'as', 'but', 'or', 'nor', 'yet', 'so', 'vs',
]);

type CaseMode = 'keep' | 'upper' | 'lower' | 'title' | 'titleEnglish';

const WINDOWS_FORBIDDEN = '<>:"|?*';
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export interface TemplateContext {
  /// Путь целиком: на него ссылается срез без буквы поля (`[2-5]` в TC — символы
  /// имени вместе с путём и расширением).
  path: string;
  /// Имя после набора операций: `[A]`, а `[N]`/`[E]` — его же разбор точкой, если
  /// переключатель `[I]` не выключил его для папки.
  name: string;
  /// Строка счётчика из диалога — уже нужной ширины.
  counter: string;
  /// Число счётчика для `%3n`: ширину задаёт сам шаблон, а не поле диалога.
  counterNumber: number;
  /// Поля «Старт», «Шаг», «Цифр»: их переопределяет `[C10+5:3]`.
  sequence: { start: number; step: number; digits: number };
  /// Номер файла в списке, от нуля: по нему считается `[C…]`.
  index: number;
  fileCount: number;
  lastCounter: number;
  size: number | null;
  /// Файл это или папка: поле `[I]` меняет разбор точки только для папок.
  isDir: boolean;
  /// Каталоги пути сверху вниз, без имени файла, и корень (`C:` или `/`) — для
  /// `[P] [G] [B0..] [B+0..]`.
  dirs: string[];
  root: string;
  /// Источники поля `[T1] [T2] [T3]`: время изменения файла, момент открытия
  /// диалога и момент последней правки правила. `mtime` — null, когда даты нет.
  stamps: { mtime: number | null; opened: number; options: number };
  groups: string[];
}

/// Состояние переключателей внутри одной маски: `[I]` меняет разбор точки, а
/// `[T1..T3]` выбирает источник даты для всех полей времени после него.
interface FieldState {
  ignoreDots: boolean;
  /// Время, выбранное последним `[T…]`; null — ни одного значения получить нельзя.
  stamp: number | null;
}

/// Имя и расширение с учётом `[I]`: у папки точка перестаёт разделять поля, у
/// файла поле `[E]` остаётся как есть (TC 9).
function nameParts(ctx: TemplateContext, st: FieldState): { base: string; ext: string } {
  if (ctx.isDir && st.ignoreDots) return { base: ctx.name, ext: '' };
  return splitName(ctx.name);
}

/// Значение выбранного источника с прибавленным смещением `[T1+60m]`. Часы и
/// календарь считаются раздельно: «+1M» — это следующий месяц, а не 30 суток.
const OFFSET_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 };
const OFFSET_UNIT: Record<string, 'FullYear' | 'Month' | 'Date'> = {
  Y: 'FullYear',
  M: 'Month',
  D: 'Date',
};

/// Дата выбранного источника: поля времени без значения дают пустое поле, а не
/// «1970» — пустое имя видно как проблему строки, дата из нуля была бы тихой
/// подделкой.
function stampDate(st: FieldState): Date | null {
  return st.stamp === null ? null : new Date(st.stamp);
}

function shiftStamp(ms: number, raw: string | undefined): number {
  if (!raw) return ms;
  const amount = Number(raw.slice(0, -1));
  const unit = raw.slice(-1);
  const calendar = OFFSET_UNIT[unit];
  if (!calendar) return ms + amount * (OFFSET_MS[unit.toLowerCase()] ?? 0);
  const date = new Date(ms);
  date[`set${calendar}`](date[`get${calendar}`]() + amount);
  return date.getTime();
}

/// Корень и каталоги пути. Обратный слэш считается разделителем всегда: поле
/// `[B+0]` пользователь пишет глядя на адрес панели, а там обе черты возможны.
export function splitPath(path: string): { dirs: string[]; root: string } {
  // SSH-адрес панели — `хост:/каталог`. Хост обязан отделиться до разбора: `[P]`
  // и `[G]` описывают каталог на той машине, а двоеточие на POSIX — легальный
  // символ имени, поэтому «macmini:» уехало бы в новое имя тихой подстановкой.
  // Форму диска (`C:/`) и UNC (`//server/share`) регулярка не трогает.
  const unified = path.replace(/\\/g, '/').replace(/^([^/]{2,}?):(?=\/)/, '');
  const drive = /^([A-Za-z]:)\//.exec(unified);
  const root = drive ? drive[1] : unified.startsWith('//') ? `//${unified.slice(2).split('/')[0]}` : unified.startsWith('/') ? '/' : '';
  const body = unified.slice(root.length).replace(/^\/+/, '');
  const parts = body.split('/').filter(Boolean);
  // Последний элемент — имя объекта, каталоги берутся до него.
  return { dirs: parts.slice(0, -1), root };
}


export function splitName(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf('.');
  // Точка в начале — часть имени (`.gitignore`), а не расширение.
  if (dot <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, dot), ext: name.slice(dot + 1) };
}

function pad(value: number, digits: number): string {
  const text = String(Math.trunc(value));
  return digits > 0 ? text.padStart(digits, '0') : text;
}

/// Дата и время локальные: пользователь сверяется со списком панели, где время
/// тоже местное. Дефис в часах вместо двоеточия — `:` запрещён в именах Windows.
function dateText(ms: number | null): string {
  if (ms === null) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
}

function timeText(ms: number | null): string {
  if (ms === null) return '';
  const d = new Date(ms);
  return `${pad(d.getHours(), 2)}-${pad(d.getMinutes(), 2)}`;
}

/// Срез символа имени по TC: `[N2-5]`, `[N1]`, `[N2,5]`, `[N2-]`, `[N02-9]`
/// (дополнение нулями), `[N 2-9]` (пробелами), `[N-8,5]`, `[N-8-5]`, `[N2--5]`,
/// `[N-5-]`. Отрицательная позиция считает с конца. В форме `a-b` TC опускает знак
/// у второго числа, если первое уже отрицательное: `[-8-5]` — «с 8-го с конца по
/// 5-й с конца», а `2--5` — «со 2-го по 5-й с конца».
interface Slice {
  from: number;
  to?: number;
  length?: number;
  fill?: '0' | ' ';
}

const SLICE_RE = /^([0 ])?(-?\d+)(?:(-)(-?\d+)?|(,)(-?\d+))?$/;

type Parsed = Slice | 'bad' | null;

function parseSlice(raw: string): Parsed {
  if (!raw) return null;
  const found = SLICE_RE.exec(raw);
  if (!found) return 'bad';
  const from = Number(found[2]);
  const slice: Slice = { from };
  if (found[1] === '0') slice.fill = '0';
  if (found[1] === ' ') slice.fill = ' ';
  if (found[3] === undefined && found[5] === undefined) {
    // Одиночная позиция: `[N1]` — один символ, а не «от 1-го до конца».
    slice.length = 1;
  } else if (found[5] !== undefined) {
    slice.length = Number(found[6]);
  } else if (found[4] !== undefined) {
    const to = Number(found[4]);
    slice.to = from < 0 && to > 0 ? -to : to;
  }
  return slice;
}

function takeSlice(value: string, slice: Slice): string {
  const chars = [...value];
  // Позиции TC считаются с единицы, отрицательные — с конца.
  const at = (pos: number) => (pos < 0 ? chars.length + pos : pos - 1);
  const from = at(slice.from);
  const to =
    slice.length !== undefined
      ? from + slice.length - 1
      : slice.to === undefined
        ? chars.length - 1
        : at(slice.to);
  // Ширина считается по запрошенному диапазону, а не по тому, что влезло в имя:
  // `[N02-9]` от «abc» даёт «000000bc» именно потому, что просят 8 символов.
  const width = Math.max(to - from + 1, 0);
  if (to < from) return slice.fill ? ''.padStart(width, slice.fill) : '';
  const taken = chars.slice(Math.max(from, 0), Math.min(to, chars.length - 1) + 1).join('');
  if (!slice.fill || taken.length >= width) return taken;
  return taken.padStart(width, slice.fill);
}

/// Параметры счётчика внутри `[C…]`: `[C]`, `[C10]`, `[C+5]`, `[C:3]`,
/// `[C10+5:3]`, `[C:a]` (ширина по числу файлов), `[C+1/100]` (шаг раз в N файлов).
/// Буквенный счётчик TC (`[Caa+1]`) полем не принимается: неизвестный токен виден
/// как проблема строки, а буквенный молча дал бы числа.
interface CounterSpec {
  start?: number;
  step?: number;
  digits?: number | 'auto';
  every?: number;
}

const COUNTER_RE = /^C(?:(\d+))?([+-]\d+)?(?::(\d+|a))?(?:\/(\d+))?$/;

function parseCounter(raw: string): CounterSpec | 'bad' {
  const found = COUNTER_RE.exec(raw);
  if (!found) return 'bad';
  const spec: CounterSpec = {};
  if (found[1] !== undefined) spec.start = Number(found[1]);
  if (found[2] !== undefined) spec.step = Number(found[2]);
  if (found[3] === 'a') spec.digits = 'auto';
  else if (found[3] !== undefined) spec.digits = Number(found[3]);
  if (found[4] !== undefined) spec.every = Math.max(1, Number(found[4]));
  return spec;
}

function counterText(spec: CounterSpec, ctx: TemplateContext): string {
  const start = spec.start ?? ctx.sequence.start;
  const step = spec.step ?? ctx.sequence.step;
  const value = start + step * Math.floor(ctx.index / (spec.every ?? 1));
  const autoWidth = String(Math.trunc(start + step * Math.max(ctx.fileCount - 1, 0))).length;
  const digits = spec.digits === 'auto'
    ? autoWidth
    : typeof spec.digits === 'number'
      ? spec.digits
      : ctx.counter.length;
  return pad(value, digits);
}

/// Регистр по переключателю `[U] [L] [F] [f]`. Границы слов считаются внутри
/// куска: слово, начатое ещё до переключателя, с большой буквы не продолжается.
function applyCase(text: string, mode: CaseMode, prevChar: string): string {
  if (mode === 'upper') return text.toUpperCase();
  if (mode === 'lower') return text.toLowerCase();
  if (mode !== 'title' && mode !== 'titleEnglish') return text;
  const words = /([^\s/\\]+)([\s/\\]*)/g;
  let out = '';
  let last = prevChar;
  let match: RegExpExecArray | null = words.exec(text);
  while (match) {
    const word = match[1];
    const rest = match[2];
    const startsWord = !last || WORD_SEPARATOR.test(last);
    const endsText = words.lastIndex >= text.length;
    // «First of each word uppercase (English in Titles)»: служебные слова
    // остаются строчными, кроме первого и последнего слова куска.
    const small = mode === 'titleEnglish' && TITLE_SMALL_WORDS.has(word.toLowerCase());
    const capital = startsWord && !(small && out !== '' && !endsText);
    out += `${capital ? word.slice(0, 1).toUpperCase() : word.slice(0, 1).toLowerCase()}${word.slice(1).toLowerCase()}${rest}`;
    last = rest ? rest[rest.length - 1] : word[word.length - 1];
    match = words.exec(text);
  }
  return out;
}

type Field =
  | { kind: 'value'; text: string }
  | { kind: 'mode'; mode: CaseMode }
  /// Переключатели `[I]` и `[T1..T3]`: меняют состояние маски, в имя не попадают.
  | { kind: 'dots' }
  | { kind: 'stamp'; stamp: number | null }
  | { kind: 'bad' };

const TIME_SOURCE_RE = /^T([123])([+-]\d+[smhdDMyY])?$/;
const DIR_FIELD_RE = /^B(\+?)(\d)(?:_(.+))?$/;

/// Разбор содержимого скобок: сначала алиасы и поля TC целиком, потом поля с
/// диапазоном, потом счётчик с параметрами. Нечитаемое содержимое — `bad`:
/// подставить его текстом значит молча испортить сотни имён.
function resolveField(body: string, ctx: TemplateContext, st: FieldState): Field {
  const alias = ALIAS_FIELDS[body];
  if (alias) return { kind: 'value', text: alias(ctx, st) };
  const mode = CASE_SWITCHES[body];
  if (mode) return { kind: 'mode', mode };
  if (body === 'I') return { kind: 'dots' };
  const source = TIME_SOURCE_RE.exec(body);
  if (source) {
    const base = source[1] === '1' ? ctx.stamps.mtime : source[1] === '2' ? ctx.stamps.opened : ctx.stamps.options;
    // `[T4]` — дата EXIF: слой метаданных отдельной задачей, поэтому четвёртый
    // источник сюда не входит и остаётся неизвестным полем, а не датой файла.
    return { kind: 'stamp', stamp: base === null ? null : shiftStamp(base, source[2]) };
  }
  const date = DATE_FIELDS[body];
  if (date) {
    const at = stampDate(st);
    return { kind: 'value', text: at ? date(at) : '' };
  }
  if (body === 'S') return { kind: 'value', text: ctx.size === null ? '' : String(ctx.size) };
  if (body === 'c' || body === 'c1') return { kind: 'value', text: String(ctx.fileCount) };
  // `[c2]` — то же число, но шириной из поля «Цифр» (в TC), а не по фактическому
  // счётчику: пользователь задал её сам и ожидает те же разряды.
  if (body === 'c2') {
    return { kind: 'value', text: pad(ctx.fileCount, ctx.sequence.digits || ctx.counter.length) };
  }
  if (body === 'c3') return { kind: 'value', text: String(ctx.lastCounter) };
  // `[B0]` — родитель, `[B1]` — папка выше него, `[B+0]` — корень, `[B+1]` —
  // первый каталог после корня; диапазон задаётся через подчёркивание.
  const dir = DIR_FIELD_RE.exec(body);
  if (dir) {
    const index = Number(dir[2]);
    // `[B+0]` — корень (диск или `/`), `[B+1]` — первая папка; без плюса счёт
    // идёт от файла: `[B0]` — родитель, `[B1]` — папка выше.
    const value = dir[1]
      ? index === 0
        ? ctx.root
        : ctx.dirs[index - 1] ?? ''
      : ctx.dirs[ctx.dirs.length - 1 - index] ?? '';
    const slice = parseSlice(dir[3] ?? '');
    if (slice === 'bad') return { kind: 'bad' };
    return { kind: 'value', text: slice ? takeSlice(value, slice) : value };
  }
  const letter = LETTER_FIELDS[body[0]];
  if (letter) {
    const rest = body.slice(1);
    // После буквы поля возможен только диапазон: `[Nx]` — опечатка, а не имя.
    if (rest && !/[0-9\- ,]/.test(rest[0])) return { kind: 'bad' };
    const slice = parseSlice(rest);
    if (slice === 'bad') return { kind: 'bad' };
    const value = letter(ctx, st);
    return { kind: 'value', text: slice ? takeSlice(value, slice) : value };
  }
  if (body[0] === 'C') {
    const spec = parseCounter(body);
    if (spec === 'bad') return { kind: 'bad' };
    return { kind: 'value', text: counterText(spec, ctx) };
  }
  // Срез без буквы поля: `[2-5]` — символы пути вместе с именем и расширением.
  if (/[0-9]/.test(body[0] ?? '')) {
    const slice = parseSlice(body);
    if (slice === 'bad') return { kind: 'bad' };
    return { kind: 'value', text: slice ? takeSlice(ctx.path, slice) : ctx.path };
  }
  if (body.length === 1 && !/[A-Za-z]/.test(body)) {
    // Одиночный не-буквенный символ — литератор (`[.]`, `[-]`, `[ ]`): так в имя
    // попадает разделитель, не похожий на имя поля.
    return { kind: 'value', text: body };
  }
  return { kind: 'bad' };
}

/// Подстановка полей и ссылок. Скобка — синтаксис, поэтому для скобки в имени
/// служат `[[` и `]]`: «имя без расширения в скобках» пишется как `[[base]]`, а
/// одиночная `[base]` остаётся полем.
export function renderTemplate(
  template: string,
  ctx: TemplateContext,
): { text: string; unknown: string[] } {
  /// Текст маски по зонам регистра: граница слова для `[F]` и `[f]` видно только по
  /// всему куску, поэтому буквы не переключаются порознь.
  const parts: { text: string; mode: CaseMode }[] = [];
  /// Текст до подстановки регистра — по нему решается, съедать ли разделитель
  /// перед пустым полем.
  let raw = '';
  const unknown: string[] = [];
  let mode: CaseMode = 'keep';
  /// Переключатели маски: источник даты по умолчанию `[T1]` (время изменения),
  /// точки в имени папки разделяют расширение, как без `[I]`.
  const st: FieldState = { ignoreDots: false, stamp: ctx.stamps.mtime };
  const dropLast = (value: string) => [...value].slice(0, -1).join('');

  const literal = (value: string) => {
    if (!value) return;
    const last = parts[parts.length - 1];
    if (last && last.mode === mode) last.text += value;
    else parts.push({ text: value, mode });
    raw += value;
  };

  const emit = (value: string, field: string, optional = false) => {
    // Пустое поле съедает символ перед собой: `?` в конце поля убирает любой
    // разделитель (пользователь выбрал сам), а у `[E]` без расширения убирает
    // точку — иначе «имя.» осело бы во всех файлах без расширения.
    if (!value && (optional || (field === 'ext' || field === 'E') && raw.endsWith('.'))) {
      raw = dropLast(raw);
      const last = parts[parts.length - 1];
      if (last) {
        last.text = dropLast(last.text);
        if (!last.text) parts.pop();
      }
      return;
    }
    literal(value);
  };

  for (let i = 0; i < template.length; i += 1) {
    const ch = template[i];
    if (ch === '[') {
      if (template[i + 1] === '[') {
        literal('[');
        i += 1;
        continue;
      }
      const close = template.indexOf(']', i + 1);
      if (close < 0) {
        unknown.push(template.slice(i));
        literal(ch);
        continue;
      }
      const raw = template.slice(i + 1, close);
      const body = raw.replace(/\?$/, '');
      const field = resolveField(body, ctx, st);
      if (field.kind === 'value') {
        emit(field.text, body, body !== raw);
        i = close;
        continue;
      }
      if (field.kind === 'mode') {
        mode = field.mode;
        i = close;
        continue;
      }
      if (field.kind === 'dots') {
        st.ignoreDots = !st.ignoreDots;
        i = close;
        continue;
      }
      if (field.kind === 'stamp') {
        st.stamp = field.stamp;
        i = close;
        continue;
      }
      // Неизвестное поле — опечатка: `[countr]` и `[Z]` молча уехали бы в сотни
      // файлов, поэтому это проблема строки, а не текст имени.
      unknown.push(template.slice(i, close + 1));
      literal(ch);
      continue;
    }
    if (ch === ']' && template[i + 1] === ']') {
      literal(']');
      i += 1;
      continue;
    }
    if (ch === '%') {
      // `%n` — счётчик шириной как в плане; `%3n` и `%03n` — печатают 3 знака.
      const padded = /^%0*(\d+)n/.exec(template.slice(i));
      if (padded) {
        emit(pad(ctx.counterNumber, Number(padded[1])), 'n');
        i += padded[0].length - 1;
        continue;
      }
      if (/^%n/.test(template.slice(i))) {
        emit(ctx.counter, 'n');
        i += 1;
        continue;
      }
      const groups = /^%([1-9])/.exec(template.slice(i));
      if (groups) {
        emit(ctx.groups[Number(groups[1]) - 1] ?? '', 'group');
        i += groups[0].length - 1;
        continue;
      }
    }
    if (ch === '$') {
      // `$1` — группа маски; `$base` — то же, что поле в скобках.
      const digit = /^\$([1-9])/.exec(template.slice(i));
      if (digit) {
        emit(ctx.groups[Number(digit[1]) - 1] ?? '', 'group');
        i += digit[0].length - 1;
        continue;
      }
      const named = /^\$(name|base|ext|counter|date|time)/.exec(template.slice(i));
      if (named) {
        emit(ALIAS_FIELDS[named[1]](ctx, st), named[1]);
        i += named[0].length - 1;
        continue;
      }
    }
    literal(ch);
  }
  let text = '';
  for (const part of parts) {
    text += applyCase(part.text, part.mode, text[text.length - 1] ?? '');
  }
  return { text, unknown };
}

/// Маска имени в выражение на всю строку: `*` и `?` становятся группами, поэтому
/// `$1` в шаблоне получает ровно ту часть, которую пользователь выделил маской.
/// Класс `[abc]` — тоже одна группа, `!` или `^` внутри — отрицание. Скобки
/// собраны как в фильтре панели (`matcher.ts`): экранируется только обратный
/// слэш, иначе `[bc]` превращался в класс из управляющих `\b` и `\c`.
export function maskToRegExp(mask: string): RegExp {
  let source = '^';
  for (let i = 0; i < mask.length; i += 1) {
    const ch = mask[i];
    if (ch === '*') source += '(.*)';
    else if (ch === '?') source += '(.)';
    else if (ch === '[') {
      // `]` сразу после `[` или после знака отрицания — символ класса, как в fnmatch.
      const close = mask.indexOf(']', i + 2 + (mask[i + 1] === '!' || mask[i + 1] === '^' ? 1 : 0));
      if (close < 0) {
        source += '\\[';
        continue;
      }
      const body = mask.slice(i + 1, close);
      const negated = body.startsWith('!') || body.startsWith('^');
      const chars = (negated ? body.slice(1) : body).replace(/\\/g, '\\\\');
      source += `([${negated ? '^' : ''}${chars}])`;
      i = close;
    } else source += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${source}$`, 'i');
}

function escapeLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface SetPlan {
  /// Имя после набора операций: на него уже смотрит шаблон.
  text: string;
  /// Имя перед последней операцией `C` — на него ссылается `**`.
  preStrip: string;
  /// Имя, которое дал пользователь (до операций) — на него ссылается `*`.
  original: string;
  /// Неизвестная буква операции. Пропустить её молча значит переименовать не так,
  /// как написано в поле, поэтому это проблема строки, а не предупреждение.
  error: string | null;
}

/// Набор операций над именем (поле «Паттерн» в TC 2.1): `*` — вернуть исходное
/// имя, `**` — вернуть имя до снятия цифр, `C` — снять хвостовые цифры,
/// `Rтекст` — добавить текст (`n` или `c` в нём — номер строки), `Nрасш` — новое
/// расширение, пустое — без расширения. Аргумент `R`/`N` читается до следующей
/// буквы операции, поэтому `CR1R2` означает «снять цифры, добавить «1», добавить
/// «2»». Пустое поле операции — это имя панели без изменений, то есть
/// `Nmd` меняет только расширение.
export function applySets(ops: string | null, name: string, counter = 1): SetPlan {
  const plan: SetPlan = { text: name, preStrip: name, original: name, error: null };
  const source = (ops ?? '').trim();
  if (!source) return plan;
  let index = 0;
  while (index < source.length) {
    const ch = source[index];
    index += 1;
    if (ch === '*') {
      if (source[index] === '*') {
        index += 1;
        plan.text = plan.preStrip;
      } else plan.text = plan.original;
      continue;
    }
    if (ch === 'C') {
      plan.preStrip = plan.text;
      plan.text = plan.text.replace(/\d+$/, '');
      continue;
    }
    let arg = '';
    while (index < source.length && !'*CRN'.includes(source[index])) {
      arg += source[index];
      index += 1;
    }
    if (ch === 'R') plan.text += arg ? arg.replace(/[nc]/g, () => String(counter)) : String(counter);
    else if (ch === 'N') plan.text = `${splitName(plan.text).base}${arg ? `.${arg}` : ''}`;
    else {
      plan.error = ch;
      return plan;
    }
  }
  return plan;
}

function validate(name: string, platform: RenamePlatform): RenameIssue[] {
  if (!name) return ['empty'];
  const issues: RenameIssue[] = [];
  if (name.length > 255) issues.push('tooLong');
  if (/[\u0000-\u001f]/.test(name)) issues.push('forbidden');
  if (name.includes('/') || (platform === 'windows' && name.includes('\\'))) issues.push('separator');
  if (platform === 'windows') {
    if ([...name].some((ch) => WINDOWS_FORBIDDEN.includes(ch))) issues.push('forbidden');
    if (/[. ]$/.test(name)) issues.push('forbidden');
    if (WINDOWS_RESERVED.test(splitName(name).base)) issues.push('forbidden');
  }
  return [...new Set(issues)];
}

/// Сортировка Кана по зависимости «моё имя освободит чужой приёмник». Строки,
/// которые не встали ни в один проход, — цикл: обмен двумя именами не исполняется
/// ни одной последовательностью переименований без промежуточного файла.
function orderRows(rows: RenameRow[], key: (name: string) => string): void {
  const bySource = new Map<string, RenameRow[]>();
  for (const row of rows) {
    const list = bySource.get(key(row.from));
    if (list) list.push(row);
    else bySource.set(key(row.from), [row]);
  }
  const done = new Set<RenameRow>();
  const sequence: RenameRow[] = [];
  while (sequence.length < rows.length) {
    let moved = false;
    for (const row of rows) {
      if (done.has(row)) continue;
      const blockers = bySource.get(key(row.to)) ?? [];
      if (blockers.some((other) => !done.has(other) && other !== row)) continue;
      done.add(row);
      sequence.push(row);
      moved = true;
    }
    if (!moved) break;
  }
  for (const row of rows) {
    if (!done.has(row)) row.issues.push('cycle');
  }
  if (sequence.length === rows.length) {
    rows.splice(0, rows.length, ...sequence);
  }
}

export function planRenames(
  inputs: RenameInput[],
  rule: RenameRule,
  platform: RenamePlatform,
  /// Времена для `[T2]` и `[T3]`: открытие диалога и последняя правка правила. Без
  /// них поля берут текущий момент — план перестал бы быть чистой функцией только
  /// в тех шаблонах, где пользователь их не просил.
  stamps?: { opened?: number; optionsChanged?: number },
): RenamePlan {
  const opened = stamps?.opened ?? Date.now();
  const options = stamps?.optionsChanged ?? Date.now();
  const caseInsensitive = platform !== 'linux';
  const key = (name: string) => (caseInsensitive ? name.toLowerCase() : name);

  let anchored: RegExp | null = null;
  let rolling: RegExp | null = null;
  let patternError: string | null = null;
  if (rule.search) {
    try {
      if (rule.mode === 'glob') anchored = maskToRegExp(rule.search);
      else rolling = new RegExp(rule.mode === 'contains' ? escapeLiteral(rule.search) : rule.search, 'gi');
    } catch (error) {
      patternError = error instanceof Error ? error.message : String(error);
    }
  }

  const rows: RenameRow[] = [];
  let untouched = 0;
  // Ширина счётчика одна на весь план: явная в `%03n`, иначе поле диалога, иначе
  // длина наибольшего номера набора — как в TC, где 1…100 печатается 001…100.
  const lastCounter = rule.start + rule.step * Math.max(inputs.length - 1, 0);
  const explicitWidth = /%0*(\d+)n/.exec(rule.template);
  const width = explicitWidth
    ? Number(explicitWidth[1])
    : rule.digits > 0
      ? rule.digits
      : String(Math.trunc(lastCounter)).length;
  let produced = 0;
  inputs.forEach((input) => {
    if (patternError) return;
    const counterNumber = rule.start + rule.step * produced;
    const set = applySets(rule.ops, input.name, counterNumber);
    // Поля и маска смотрят на имя после операций: `C` снимает цифры, и шаблон
    // обязан собрать имя без них, а не по исходной строке.
    const { dirs, root } = splitPath(input.path);
    const ctx: TemplateContext = {
      path: input.path,
      name: set.text,
      counter: pad(counterNumber, width),
      counterNumber,
      sequence: { start: rule.start, step: rule.step, digits: rule.digits },
      index: produced,
      fileCount: inputs.length,
      lastCounter,
      size: input.size ?? null,
      isDir: input.isDir ?? false,
      dirs,
      root,
      stamps: { mtime: input.modified, opened, options },
      groups: [],
    };
    if (set.error) {
      rows.push({
        path: input.path,
        from: input.name,
        to: set.text,
        issues: ['unknown'],
        caseOnly: key(input.name) === key(set.text),
      });
      produced += 1;
      return;
    }
    const unknown = new Set<string>();
    let to: string;
    if (rule.mode === 'glob') {
      // Маска задаёт имя целиком: совпала — имя перестраивается, нет — файл ждут.
      const found = anchored ? anchored.exec(set.text) : null;
      if (anchored && !found) {
        untouched += 1;
        return;
      }
      ctx.groups = found ? found.slice(1).map((part) => part ?? '') : [];
      const rendered = renderTemplate(rule.search ? rule.template : rule.template || '[name]', ctx);
      to = rendered.text;
      rendered.unknown.forEach((item) => unknown.add(item));
    } else if (!rule.search) {
      const rendered = renderTemplate(rule.template || '[name]', ctx);
      to = rendered.text;
      rendered.unknown.forEach((item) => unknown.add(item));
    } else {
      // Поиск по подстроке меняет только найденные куски: «2024» в
      // `отчёт-2024.pdf` не обязан утаскивать за собой всё имя. Пустой шаблон
      // здесь значит «удалить найденное», а не «вернуть имя целиком».
      const expression = rolling as RegExp;
      expression.lastIndex = 0;
      to = set.text.replace(expression, (...args: string[]) => {
        ctx.groups = args.slice(1, -2);
        const rendered = renderTemplate(rule.template, ctx);
        rendered.unknown.forEach((item) => unknown.add(item));
        return rendered.text;
      });
    }
    if (rule.caseMode === 'lower') to = to.toLowerCase();
    if (rule.caseMode === 'upper') to = to.toUpperCase();
    if (to === input.name) {
      untouched += 1;
      return;
    }
    const issues = [...validate(to, platform)];
    if (unknown.size) issues.push('unknown');
    rows.push({ path: input.path, from: input.name, to, issues, caseOnly: key(input.name) === key(to) });
    produced += 1;
  });

  if (!patternError) orderRows(rows, key);

  if (!patternError) {
    const live = new Map<string, number>();
    for (const input of inputs) live.set(key(input.name), (live.get(key(input.name)) ?? 0) + 1);
    for (const row of rows) {
      live.set(key(row.from), Math.max((live.get(key(row.from)) ?? 1) - 1, 0));
      if ((live.get(key(row.to)) ?? 0) > 0) row.issues.push('collision');
      live.set(key(row.to), (live.get(key(row.to)) ?? 0) + 1);
    }
  }

  return { rows, untouched, blocked: rows.filter((row) => row.issues.length > 0).length, patternError };
}
