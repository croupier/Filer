/// Зеркало `src-tauri/src/matcher.rs` для демо-режима браузера.
///
/// Держим копию сознательно: без Tauri панель фильтрует свой список сама, и если
/// правила разойдутся, один и тот же запрос в собранном приложении и в превью
/// даст разные наборы. Правки вносят в оба файла одновременно.
///
/// Тот же диалект, что и в бэкенде: подстрока без мета-символов, маска с `*`,
/// `?`, `[...]`, разделитель `;` и `!` в начале маски — исключение.

const GLOB_METACHARS = ['*', '?', '['];
const PATTERN_SEPARATOR = ';';
/// Префикс исключающей маски (`*.log; !access.log`) — как `!` в `.gitignore`.
const NEGATION_PREFIX = '!';

export type QueryPattern =
  | { kind: 'substring'; value: string; negated: boolean }
  | { kind: 'glob'; value: string; negated: boolean };

/// Пустой массив — фильтра нет: пустая строка, пробелы и строка из одних
/// разделителей не должны обнулять список. Одиночная `!` без маски тоже
/// игнорируется: иначе она исключала бы всё подряд.
export function parseQuery(query: string): QueryPattern[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  return trimmed
    .split(PATTERN_SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const negated = part.startsWith(NEGATION_PREFIX);
      const value = (negated ? part.slice(NEGATION_PREFIX.length) : part).trim();
      return { value, negated };
    })
    .filter((part) => part.value.length > 0)
    .map((part) => (GLOB_METACHARS.some((ch) => part.value.includes(ch))
      ? { kind: 'glob' as const, value: part.value, negated: part.negated }
      : { kind: 'substring' as const, value: part.value, negated: part.negated }));
}

/// Любой «включающий» предикат достаточно для совпадения; «исключающие»
/// отбрасывают имя, даже если оно прошло включения. Регистр не учитывается.
export function matchesName(name: string, patterns: QueryPattern[]): boolean {
  if (patterns.length === 0) return true;
  const lowered = name.toLowerCase();
  const hits = (pattern: QueryPattern) => pattern.kind === 'substring'
    ? lowered.includes(pattern.value.toLowerCase())
    : globToRegExp(pattern.value).test(name);
  const positives = patterns.filter((pattern) => !pattern.negated);
  if (positives.length > 0 && !positives.some(hits)) return false;
  return !patterns.filter((pattern) => pattern.negated).some(hits);
}

/// Совпадение имени с исключающей маской каталога — зеркало `matcher::mask_matches`
/// (строка 2.5 плана TC). Работают те же `* ? [ ]`; `!...` внутри исключения
/// сознательно игнорируется: отрицание в поле «исключить» означало бы
/// «исключить всё, кроме».
export function maskMatches(name: string, patterns: QueryPattern[]): boolean {
  const lowered = name.toLowerCase();
  return patterns.some((pattern) => !pattern.negated && (pattern.kind === 'substring'
    ? lowered.includes(pattern.value.toLowerCase())
    : globToRegExp(pattern.value).test(name)));
}

/// Кэш собранных регулярных выражений: фильтр вызывается на каждое имя
/// перерисовки списка, а сборка RegExp дороже самого сопоставления.
const globCache = new Map<string, RegExp>();

function globToRegExp(glob: string): RegExp {
  const cached = globCache.get(glob);
  if (cached) return cached;
  const expression = `^${translateGlob(glob)}$`;
  // Ошибку сборки не глотаем молча: диалект JS-регулярок строже POSIX ERE,
  // и молчаливый отказ выглядел бы как «файлов не найдено».
  const built = new RegExp(expression, 'i');
  if (globCache.size > 64) globCache.clear();
  globCache.set(glob, built);
  return built;
}

function translateGlob(glob: string): string {
  let out = '';
  let index = 0;
  while (index < glob.length) {
    const ch = glob[index];
    if (ch === '*') {
      out += '.*';
      index += 1;
      continue;
    }
    if (ch === '?') {
      out += '.';
      index += 1;
      continue;
    }
    if (ch === '[') {
      const closed = glob.indexOf(']', index + 2);
      if (closed > index) {
        const body = glob.slice(index + 1, closed);
        out += `[${(body.startsWith('!') || body.startsWith('^'))
          ? `^${escapeClass(body.slice(1))}`
          : escapeClass(body)}]`;
        index = closed + 1;
        continue;
      }
      // Незакрытая скобка — обычный символ имени, как в fnmatch.
      out += '\\[';
      index += 1;
      continue;
    }
    out += escapeLiteral(ch);
    index += 1;
  }
  return out;
}

function escapeLiteral(ch: string): string {
  return '\\.+*?[](){}|^$\\'.includes(ch) ? `\\${ch}` : ch;
}

function escapeClass(body: string): string {
  return body.replace(/\\/g, '\\\\');
}
