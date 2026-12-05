/// Групповое переименование (TC 2.1, `Ctrl+M`): план новых имён без обращения к
/// диску и к IPC. Правило состоит из трёх полей, как в окне TC: набор операций
/// (`* ** C R N`), поиск с режимом «маска / подстрока / regex» и поле нового имени
/// с полями `[name] [base] [ext] [n] [date] [time]`. Модуль возвращает строки
/// «было → стало» в порядке исполнения и список проблем — диалог обязан показать
/// последствия до первой записи.
///
/// Порядок шагов — часть результата, а не деталь реализации: в наборе
/// «1.txt → 2.txt, 2.txt → 3.txt» первый шаг разрешён только после второго, иначе
/// приёмник занят и план падает на пустом месте.

export type RenameMode = 'glob' | 'contains' | 'regex';
export type RenameCase = 'keep' | 'lower' | 'upper';
export type RenamePlatform = 'windows' | 'macos' | 'linux';

export interface RenameRule {
  mode: RenameMode;
  /// Пустой поиск означает «задать имя целиком»: шаблон становится новым именем.
  search: string;
  /// Набор операций TC (`*` `**` `C` `R` `N` `[текст]`): применяется к имени первым,
  /// пустое поле означает «имя как в панели», а не «сбросить всё».
  ops: string;
  /// Шаблон нового имени: поля `[name] [base] [ext] [n] [date] [time]` (или `$base`),
  /// ссылки на группы маски `$1…$9` и `%n`, счётчик `%n`/`%03n`, а `[[` и `]]` —
  /// фигурные скобки в имени. Пустой шаблон при непустом поиске удаляет найденное.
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

/// Поля шаблона в скобках — как поля списка панели (TC 1.9), и имена совпадают с
/// `ColumnKey`/`SortKey`, чтобы пользователь не держал в голове второй словарь.
/// Пустое `[ext]` убирает точку перед собой, а `?` после поля — любой символ перед
/// ним: `[date?]` не оставляет висячий дефис у файла без даты.
const PLACEHOLDERS = ['name', 'base', 'ext', 'n', 'counter', 'date', 'time'] as const;

const WINDOWS_FORBIDDEN = '<>:"|?*';
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

interface TemplateContext {
  name: string;
  base: string;
  ext: string;
  /// Строка счётчика для `{n}`/`{counter}`/`$counter` — уже нужной ширины.
  counter: string;
  /// Число счётчика для `%3n`: ширину задаёт сам шаблон, а не поле диалога.
  counterNumber: number;
  date: string;
  time: string;
  groups: string[];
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

/// Подстановка полей и ссылок. Скобка — синтаксис, поэтому для скобки в имени
/// служат `[[` и `]]`: «имя без расширения в скобках» пишется как `[[base]]`, а
/// одиночная `[base]` остаётся полем. Неизвестное поле — не текст имени, а проблема
/// строки: `[countr]` молча уехал бы в сотни файлов.
export function renderTemplate(
  template: string,
  ctx: TemplateContext,
): { text: string; unknown: string[] } {
  let text = '';
  const unknown: string[] = [];
  for (let i = 0; i < template.length; i += 1) {
    const ch = template[i];
    if (ch === '[') {
      if (template[i + 1] === '[') {
        text += '[';
        i += 1;
        continue;
      }
      const close = template.indexOf(']', i + 1);
      const word = close < 0 ? '' : template.slice(i + 1, close).replace(/\?$/, '');
      if (close > 0 && (PLACEHOLDERS as readonly string[]).includes(word)) {
        const value = word === 'name' ? ctx.name
          : word === 'base' ? ctx.base
          : word === 'ext' ? ctx.ext
          : word === 'n' || word === 'counter' ? ctx.counter
          : word === 'date' ? ctx.date
          : ctx.time;
        // Пустое поле съедает символ перед собой: `?` убирает любой (разделитель
        // пользователь выбрал сам), а у `[ext]` без расширения убирает точку —
        // иначе «имя.» осело бы во всех файлах без расширения.
        if (!value && (template[close - 1] === '?' || (word === 'ext' && text.endsWith('.')))) {
          text = text.slice(0, -1);
        }
        text += value;
        i = close;
        continue;
      }
      // Одиночный символ в скобках — литератор (`[.]`, `[-]`, `[ ]`): так в имя
      // попадает разделитель, не похожий на имя поля. Многобуквенное неизвестное
      // слово — опечатка: `[countr]` молча уехал бы в сотни файлов.
      if (close > 0 && word.length === 1) {
        text += word;
        i = close;
        continue;
      }
      if (close < 0) unknown.push(template.slice(i));
      else unknown.push(template.slice(i, close + 1));
      text += ch;
      continue;
    }
    if (ch === ']' && template[i + 1] === ']') {
      text += ']';
      i += 1;
      continue;
    }
    if (ch === '%') {
      // `%n` — счётчик шириной как в плане; `%3n` и `%03n` — печатают 3 знака.
      const padded = /^%0*(\d+)n/.exec(template.slice(i));
      if (padded) {
        text += pad(ctx.counterNumber, Number(padded[1]));
        i += padded[0].length - 1;
        continue;
      }
      if (/^%n/.test(template.slice(i))) {
        text += ctx.counter;
        i += 1;
        continue;
      }
      const groups = /^%([1-9])/.exec(template.slice(i));
      if (groups) {
        text += ctx.groups[Number(groups[1]) - 1] ?? '';
        i += groups[0].length - 1;
        continue;
      }
    }
    if (ch === '$') {
      // `$1` — группа маски; `$base`, `$NN` — то же, что поля в скобках.
      const digit = /^\$([1-9])/.exec(template.slice(i));
      if (digit) {
        text += ctx.groups[Number(digit[1]) - 1] ?? '';
        i += digit[0].length - 1;
        continue;
      }
      const named = /^\$(name|base|ext|n|counter|date|time)/.exec(template.slice(i));
      if (named) {
        text += named[1] === 'name' ? ctx.name
          : named[1] === 'base' ? ctx.base
          : named[1] === 'ext' ? ctx.ext
          : named[1] === 'n' || named[1] === 'counter' ? ctx.counter
          : named[1] === 'date' ? ctx.date
          : ctx.time;
        i += named[0].length - 1;
        continue;
      }
    }
    text += ch;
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
): RenamePlan {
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
    const { base, ext } = splitName(set.text);
    const ctx: TemplateContext = {
      name: set.text,
      base,
      ext,
      counter: pad(counterNumber, width),
      counterNumber,
      date: dateText(input.modified),
      time: timeText(input.modified),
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
