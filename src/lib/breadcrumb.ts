import { isRemotePath } from './files';

/// Разбиение пути на «крошки» для breadcrumb-бара (TC 1.8). Модуль чистый и не
/// читает DOM/ОС: на входе строка пути в любом из трёх стилей — Windows (`C:\a`),
/// POSIX (`/a/b`, в т.ч. демо `/tmp/home`) и удалённый (`host:/a/b`), на выходе —
/// список сегментов. Полю `path` можно напрямую звать `loadDirectory`, поэтому
/// клик по крошке ведёт ровно туда, куда показывает подпись.

export interface PathCrumb {
  /// Подпись сегмента: имя каталога, диск (`C:`), корень (`/`) или хост (`macmini`).
  label: string;
  /// Полный путь до этого сегмента — аргумент перехода.
  path: string;
}

export function pathCrumbs(path: string): PathCrumb[] {
  if (!path) return [];
  return isRemotePath(path) ? remoteCrumbs(path) : localCrumbs(path);
}

/// Удалённый адрес: первый сегмент — хост (`host:` = домашний каталог), дальше
/// POSIX-ветки. Разделитель всегда `/`; двоеточие после хоста сохраняем в пути.
function remoteCrumbs(path: string): PathCrumb[] {
  const separator = path.indexOf(':');
  const host = path.slice(0, separator);
  const rest = path.slice(separator + 1);
  const home = `${host}:`;
  const crumbs: PathCrumb[] = [{ label: host, path: home }];
  let acc = home;
  for (const segment of rest.split('/').filter(Boolean)) {
    acc = acc === home ? `${host}:/${segment}` : `${acc}/${segment}`;
    crumbs.push({ label: segment, path: acc });
  }
  return crumbs;
}

/// Локальный путь. Корень зависит от стиля: диск Windows (`C:\`), раздел (`\\сервер\общий`),
/// корень POSIX (`/`) или относительная запись без ведущего разделителя.
function localCrumbs(path: string): PathCrumb[] {
  const windows = /^[A-Za-z]:/.test(path) || path.startsWith('\\\\') || (path.includes('\\') && !path.startsWith('/'));
  const separator = windows ? '\\' : '/';

  let root = '';
  let body = path;
  if (/^[A-Za-z]:/.test(path)) {
    root = `${path.slice(0, 2)}${separator}`;
    body = path.slice(2);
  } else if (path.startsWith('\\\\')) {
    const parts = path.replace(/^\\+/, '').split(/\\+/);
    root = `\\\\${parts[0]}${parts.length > 1 ? `\\${parts[1]}` : ''}`;
    body = parts.slice(2).join(separator);
  } else if (path.startsWith('/')) {
    root = '/';
    body = path.slice(1);
  }

  const crumbs: PathCrumb[] = [];
  if (root) crumbs.push({ label: rootLabel(root), path: root });
  let acc = root;
  for (const segment of body.split(/[\\/]+/).filter(Boolean)) {
    acc = acc ? `${acc}${acc.endsWith(separator) ? '' : separator}${segment}` : segment;
    crumbs.push({ label: segment, path: acc });
  }
  return crumbs;
}

/// Подпись корня: диск показываем как `C:`, POSIX-корень — как `/`, UNC — как есть.
function rootLabel(root: string): string {
  if (root === '/') return '/';
  if (/^[A-Za-z]:/.test(root)) return root.slice(0, 2);
  return root;
}
