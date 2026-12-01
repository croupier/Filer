/// Зеркало `src-tauri/src/matcher.rs` для демо-режима браузера.
///
/// Держим копию сознательно: без Tauri панель фильтрует свой список сама, и если
/// правила разойдутся, один и тот же запрос в собранном приложении и в превью
/// даст разные наборы. Правки вносят в оба файла одновременно.

const GLOB_METACHARS = ['*', '?', '['];
const PATTERN_SEPARATOR = ';';

export type QueryPattern =
  | { kind: 'substring'; value: string }
  | { kind: 'glob'; value: string };

/// Пустой массив — фильтра нет: пустая строка, пробелы и строка из одних
/// разделителей не должны обнулять список.
export function parseQuery(query: string): QueryPattern[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  return trimmed
    .split(PATTERN_SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => (GLOB_METACHARS.some((ch) => part.includes(ch))
      ? { kind: 'glob' as const, value: part }
      : { kind: 'substring' as const, value: part }));
}

/// Любой предикат достаточно для совпадения; регистр не учитывается.
export function matchesName(name: string, patterns: QueryPattern[]): boolean {
  if (patterns.length === 0) return true;
  return patterns.some((pattern) => pattern.kind === 'substring'
    ? name.toLowerCase().includes(pattern.value.toLowerCase())
    : globToRegExp(pattern.value).test(name));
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
