import type { FileEntry } from '../types';

/// Пути разбираются по обоим разделителям: панель показывает локальные пути
/// площадки, а удалённые и сброшенные из проводника приходят с косой чертой.
interface SplitPath {
  head: string;
  rooted: boolean;
  unc: boolean;
  sep: string;
  segments: string[];
}

function splitPath(path: string): SplitPath {
  const colon = path.indexOf(':');
  let head = '';
  let rest = path;
  // Одна буква перед «:» — это диск Windows (`C:`), а не имя хоста.
  if (colon > 1 && !path.slice(0, colon).includes('/') && !path.slice(0, colon).includes('\\')) {
    head = path.slice(0, colon);
    rest = path.slice(colon + 1);
  }
  const back = rest.includes('\\');
  const slash = rest.includes('/');
  const sep = back && !slash ? '\\' : '/';
  return {
    head,
    rooted: rest.startsWith('/') || rest.startsWith('\\'),
    unc: rest.startsWith('\\\\'),
    sep,
    segments: rest.split(/[\\/]/).filter((segment) => segment !== '' && segment !== '.'),
  };
}

function joinPathParts(parts: SplitPath, segments: string[]): string {
  const body = segments.join(parts.sep);
  if (parts.head) return `${parts.head}:${parts.rooted ? parts.sep : ''}${body}`;
  if (parts.unc) return `\\\\${body}`;
  if (parts.rooted) return `${parts.sep}${body}`;
  return body;
}

/// Наименьший общий предок набора путей, в той же записи, что и сами пути.
export function commonAncestor(paths: string[]): string {
  const parts = paths.map(splitPath);
  if (parts.length === 0) return '';
  if (parts.some((item) => item.head !== parts[0].head)) return '';
  const limit = Math.min(...parts.map((item) => item.segments.length));
  const shared: string[] = [];
  for (let index = 0; index < limit; index += 1) {
    const segment = parts[0].segments[index];
    if (!parts.every((item) => item.segments[index] === segment)) break;
    shared.push(segment);
  }
  return joinPathParts(parts[0], shared);
}

/// База для переноса с сохранением структуры (TC 2.3, «Keep relative paths»).
///
/// Пустая строка означает плоские имена. База возвращается только когда
/// сохранение структуры действительно меняет приёмник: если все объекты лежат
/// в одном каталоге, относительный путь совпадает с именем файла, и спрашивать
/// пользователя не о чем.
///
/// Сравнение сегментов чувствительно к регистру. На случай-нечувствительной ФС
/// база с другим регистром не совпадёт, и бэкенд для таких источников вернётся
/// к плоскому имени — то есть к поведению до этой опции.
export function structureBase(entries: FileEntry[]): string {
  if (entries.length === 0) return '';
  const parts = entries.map((entry) => splitPath(entry.path));
  if (parts.some((item) => item.head !== parts[0].head)) return '';
  // Родитель каждого объекта: последний сегмент — имя, а не каталог.
  const limit = Math.min(...parts.map((item) => item.segments.length - 1));
  const shared: string[] = [];
  for (let index = 0; index < limit; index += 1) {
    const segment = parts[0].segments[index];
    if (!parts.every((item) => item.segments[index] === segment)) break;
    shared.push(segment);
  }
  if (!parts.some((item) => item.segments.length - 1 > shared.length)) return '';
  return joinPathParts(parts[0], shared);
}

/// Папки-приёмники для выкладки во все выделенные папки (TC 2.3, Multicopy):
/// каталоги, выделенные в панели-приёмнике. Один каталог — обычная операция.
export function multicopyTargets(entries: FileEntry[]): string[] {
  const dirs: string[] = [];
  for (const entry of entries) {
    if (!entry.isDir) continue;
    const path = entry.path.trim();
    if (path && !dirs.includes(path)) dirs.push(path);
  }
  return dirs.length > 1 ? dirs : [];
}
