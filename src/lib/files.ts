import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  Bookmark,
  CreatePreflight,
  DirectoryPage,
  DirectoryQuery,
  FileEntry,
  RenamePreflight,
  SelectionScope,
  TransferCapacity,
  TransferPreflight,
} from '../types';

const isWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
const demoHome = isWindows ? 'C:\\Users\\Demo' : '/home/demo';

export function isTauri() {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function joinPath(base: string, name: string) {
  if (!base || base === '/') return `/${name}`;
  if (/[\\/]$/.test(base)) return `${base}${name}`;
  return `${base}${base.includes('\\') ? '\\' : '/'}${name}`;
}

export async function homeDirectory() {
  if (isTauri()) return invoke<string>('home_directory');
  await new Promise((resolve) => window.setTimeout(resolve, 80));
  return demoHome;
}

/// Вход по одному хосту: `macmini:` или `user@macmini:` без каталога. Возвращает
/// хост для такого адреса и `null` для пути с каталогом, локального пути и диска
/// Windows (`C:` — двоеточие на позиции 1, оно в `isRemotePath` отпадает).
export function hostOnlyEntry(path: string) {
  if (!isRemotePath(path)) return null;
  const separator = path.indexOf(':');
  return path.slice(separator + 1).trim() === '' ? path.slice(0, separator) : null;
}

/// Полный адрес домашнего каталога хоста — `macmini:/Users/a`. Нужен потому, что
/// `ssh host 'script'` стартует именно в home, и листинг `macmini:` возвращает
/// верный список, но панель при этом хранит пустую часть пути: метка вкладки,
/// «Наверх» и закладка описывали бы способ подключения, а не каталог.
export async function remoteHomePath(host: string) {
  if (isTauri()) {
    const home = await invoke<string>('remote_home', { host });
    return `${host}:${home.trim().replace(/\/+$/, '') || '/'}`;
  }
  await new Promise((resolve) => window.setTimeout(resolve, 60));
  return `${host}:${demoHome}`;
}

/// Удалённый путь — только форма `хост:/каталог`, как в scp/rsync.
/// Двоеточие на позиции 0 или 1 — это диск Windows (`C:\...`) или путь без
/// хоста; второе двоеточие означает порт/некорректную запись, а не хост. Если
/// «хост» содержит разделитель, перед нами локальный путь POSIX с двоеточием в
/// имени каталога (`/tmp/backups:2026`) — его категорически нельзя отправлять
/// в SSH.
export function isRemotePath(path: string) {
  const separator = path.indexOf(':');
  if (separator <= 1 || path.slice(separator + 1).includes(':')) return false;
  const host = path.slice(0, separator);
  return !host.includes('/') && !host.includes('\\');
}

export async function openTerminal(path: string) {
  if (!isTauri()) throw new Error('В демо-режиме терминал недоступен');
  await invoke('open_system_terminal', { path });
}

export async function exportBookmarks(path: string, bookmarks: Bookmark[]) {
  if (!isTauri()) throw new Error('В демо-режиме экспорт закладок отключён');
  await invoke('export_bookmarks', { path, bookmarks });
}

export async function importBookmarks(path: string): Promise<Bookmark[]> {
  if (!isTauri()) throw new Error('В демо-режиме импорт закладок отключён');
  return invoke<Bookmark[]>('import_bookmarks', { path });
}

export async function knownDirectory(kind: string) {
  if (isTauri()) return invoke<string | null>('known_directory', { kind });
  const paths: Record<string, string> = {
    home: demoHome,
    projects: `${demoHome}\\Проекты`,
    downloads: `${demoHome}\\Загрузки`,
    documents: `${demoHome}\\Документы`,
  };
  await new Promise((resolve) => window.setTimeout(resolve, 40));
  return paths[kind] ?? null;
}

export const DIRECTORY_PAGE_SIZE = 200;

/// Прогресс удалённого обхода (событие `remote://listing-progress`). Этапы идут
/// `connect → names → filter → metadata`; `total` — число видимых имён каталога,
/// его нет на `connect` и `names`, поэтому счётчик показываем как `scanned` либо
/// `scanned/total`. Знаменатель совпадает с `total` страницы: счётчик не имеет
/// права показывать больше, чем панель собиралась открыть.
export interface ListingProgress {
  requestId: string;
  path: string;
  stage: 'connect' | 'names' | 'filter' | 'metadata';
  scanned: number;
  total: number | null;
}

/// `requestId` делает удалённый обход отменяемым: бэкенд регистрирует процесс по
/// этому id. Для локального листинга id не нужен — там обход быстрый и отмены не
/// требует, а пустая строка намеренно означает «не регистрировать».
export async function listDirectory(
  path: string,
  query: DirectoryQuery,
  requestId = '',
): Promise<DirectoryPage> {
  if (isTauri()) {
    const args = {
      path,
      offset: query.offset,
      limit: query.limit,
      sort: query.sort,
      direction: query.direction,
      query: query.query,
      showHidden: query.showHidden,
    };
    return isRemotePath(path)
      ? invoke<DirectoryPage>('list_remote_directory', { ...args, requestId })
      : invoke<DirectoryPage>('list_directory', args);
  }
  await new Promise((resolve) => window.setTimeout(resolve, 120));
  const normalizedQuery = query.query.trim().toLocaleLowerCase('ru');
  const filtered = demoEntries(path).filter((entry) =>
    (query.showHidden || !entry.hidden)
    && (!normalizedQuery || entry.name.toLocaleLowerCase('ru').includes(normalizedQuery)),
  );
  filtered.sort((a, b) => {
    if (a.isDir !== b.isDir) return Number(b.isDir) - Number(a.isDir);
    const left = query.sort === 'name' ? a.name.toLocaleLowerCase('ru') : a[query.sort] ?? 0;
    const right = query.sort === 'name' ? b.name.toLocaleLowerCase('ru') : b[query.sort] ?? 0;
    const comparison = typeof left === 'string' && typeof right === 'string'
      ? left.localeCompare(right, 'ru')
      : Number(left) - Number(right);
    return (query.direction === 'desc' ? -comparison : comparison) || a.name.localeCompare(b.name, 'ru');
  });
  const total = filtered.length;
  const offset = Math.min(query.offset, total);
  const limit = Math.max(1, Math.min(query.limit || DIRECTORY_PAGE_SIZE, 1000));
  return { entries: filtered.slice(offset, offset + limit), total, offset, limit };
}

/// Останавливает удалённый обход по id запроса. `false` означает, что листинг
/// уже завершился сам, — панель не должна показывать это как ошибку отмены.
export async function cancelRemoteListing(requestId: string): Promise<boolean> {
  if (!isTauri() || !requestId) return false;
  return invoke<boolean>('cancel_remote_listing', { requestId });
}

/// Подписка на прогресс листинга. Возвращает отписку промисом: размонтирование
/// панели может случиться раньше, чем Tauri зарегистрирует listener, и cleanup
/// обязан отработать без неразрешённого промиса.
export async function subscribeToListingProgress(
  handler: (progress: ListingProgress) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  let disposed = false;
  const unlisten = await listen<ListingProgress>('remote://listing-progress', ({ payload }) => {
    if (!disposed) handler(payload);
  });
  if (disposed) {
    unlisten();
    return () => {};
  }
  return () => {
    disposed = true;
    unlisten();
  };
}

/// Осиротевшие временные объекты прежних запусков (`.filer-stage-*`,
/// `.filer-sync-*`, `.filer-merge-*`) в перечисленных локальных каталогах.
/// Операция только читает: удаление остаётся за штатным диалогом подтверждения,
/// а в демо-режиме файлового бэкенда нет и проверять нечего.
export async function findLeftoverArtifacts(paths: string[]): Promise<string[]> {
  if (!isTauri() || paths.length === 0) return [];
  return invoke<string[]>('find_leftover_artifacts', { paths });
}

/// Строка журнала про находку: счётчик и первые три пути. Список обрезаем,
/// потому что сотни остатков после сорванной задачи затопили бы журнал и
/// скрыли бы следующую запись; путь к действию назван в том же тексте.
export function leftoverSummary(found: string[]) {
  if (found.length === 0) return '';
  const shown = found.slice(0, 3).join('; ');
  const rest = found.length > 3 ? `, и ещё ${found.length - 3}` : '';
  return `Остатки прерванных задач — найдено ${found.length}: ${shown}${rest}. Удаление — обычным удалением с подтверждением.`;
}

export async function expandSelection(path: string, scope: SelectionScope): Promise<FileEntry[]> {
  if (isTauri()) {
    const args = { path, query: scope.query, showHidden: scope.showHidden };
    return isRemotePath(path)
      ? invoke<FileEntry[]>('resolve_remote_selection', args)
      : invoke<FileEntry[]>('resolve_local_selection', args);
  }
  await new Promise((resolve) => window.setTimeout(resolve, 40));
  const normalizedQuery = scope.query.trim().toLocaleLowerCase('ru');
  return demoEntries(path)
    .filter((entry) =>
      (scope.showHidden || !entry.hidden)
      && (!normalizedQuery || entry.name.toLocaleLowerCase('ru').includes(normalizedQuery)),
    )
    .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'ru'));
}

export async function parentDirectory(path: string) {
  if (isTauri()) {
    return isRemotePath(path)
      ? invoke<string | null>('remote_parent_directory', { path })
      : invoke<string | null>('parent_directory', { path });
  }
  await new Promise((resolve) => window.setTimeout(resolve, 40));
  return demoParent(path);
}

/// Проверка источника, приёмника и занятых имён до запуска copy/move.
/// Ошибка доступа — не пустой список конфликтов: операция должна остановиться.
export async function prepareTransfer(
  sources: string[],
  destination: string,
  moveFiles: boolean,
): Promise<TransferPreflight> {
  if (isTauri()) {
    if (isRemotePath(destination) || sources.some(isRemotePath)) {
      return invoke<TransferPreflight>('prepare_remote_transfer', { sources, destination, moveFiles });
    }
    return invoke<TransferPreflight>('prepare_transfer', { sources, destination, moveFiles });
  }
  return { conflicts: [], blocked: [] };
}

export async function checkTransferCapacity(
  sources: string[],
  destination: string,
  moveFiles: boolean,
): Promise<TransferCapacity> {
  if (isTauri()) {
    const args = { sources, destination, moveFiles };
    return isRemotePath(destination) || sources.some(isRemotePath)
      ? invoke<TransferCapacity>('remote_transfer_capacity', args)
      : invoke<TransferCapacity>('local_transfer_capacity', args);
  }
  return {
    requiredBytes: null,
    availableBytes: null,
    freeInodes: null,
    estimatedEntries: null,
    warnings: [],
    blockedReason: null,
  };
}

export async function prepareRename(from: string, to: string): Promise<RenamePreflight> {
  if (isTauri()) {
    return isRemotePath(from) || isRemotePath(to)
      ? invoke<RenamePreflight>('prepare_remote_rename', { from, to })
      : invoke<RenamePreflight>('prepare_rename', { from, to });
  }
  return { exists: false, same: false, compatible: true };
}

export async function prepareCreate(path: string, directory: boolean): Promise<CreatePreflight> {
  if (isTauri()) {
    return isRemotePath(path)
      ? invoke<CreatePreflight>('prepare_remote_create', { path, directory })
      : invoke<CreatePreflight>('prepare_create', { path, directory });
  }
  return { exists: false, compatible: true };
}

function demoParent(path: string) {
  const normalized = path.replace(/[\\/]+$/, '');
  if (!normalized || normalized === '/' || /^[A-Za-z]:$/.test(normalized)) return null;
  const separator = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
  if (separator < 0) return null;
  if (separator === 2 && /^[A-Za-z]:/.test(normalized)) return normalized.slice(0, 3);
  return normalized.slice(0, separator) || '/';
}

function demoEntries(path: string): FileEntry[] {
  const now = Date.now();
  const folder = (name: string, age: number): FileEntry => ({
    name,
    path: joinPath(path, name),
    isDir: true,
    size: null,
    modified: now - age,
    readOnly: false,
    hidden: name.startsWith('.'),
    extension: null,
    unavailable: false,
  });
  const file = (name: string, size: number, age: number): FileEntry => ({
    name,
    path: joinPath(path, name),
    isDir: false,
    size,
    modified: now - age,
    readOnly: false,
    hidden: name.startsWith('.'),
    extension: name.includes('.') ? name.split('.').pop()?.toLowerCase() ?? null : null,
    unavailable: false,
  });

  const normalized = path.toLowerCase();
  let entries: FileEntry[];

  if (normalized.endsWith('документы')) {
    entries = [
      folder('Отчёты', 86_400_000),
      folder('Договоры', 172_800_000),
      file('План работы.docx', 48_320, 3_600_000),
      file('Бюджет.xlsx', 182_400, 7_200_000),
      file('Заметки.txt', 4_120, 86_400_000),
    ];
  } else if (normalized.endsWith('загрузки')) {
    entries = [
      folder('Установщики', 86_400_000),
      folder('Архивы', 259_200_000),
      file('filer-prototype.zip', 24_680_448, 1_800_000),
      file('Руководство.pdf', 2_845_056, 7_200_000),
      file('Образ.dmg', 986_120_192, 86_400_000),
    ];
  } else if (normalized.endsWith('проекты')) {
    entries = [
      folder('Filer', 600_000),
      folder('landing', 3_600_000),
      folder('scripts', 86_400_000),
      file('README.md', 3_420, 1_200_000),
      file('.gitignore', 284, 7_200_000),
    ];
  } else if (normalized.endsWith('filer')) {
    entries = [
      folder('src', 300_000),
      folder('src-tauri', 420_000),
      folder('node_modules', 60_000),
      file('package.json', 824, 240_000),
      file('vite.config.ts', 612, 360_000),
      file('README.md', 2_840, 1_200_000),
    ];
  } else if (normalized.endsWith('изображения')) {
    entries = [
      folder('Скриншоты', 3_600_000),
      folder('Фото', 86_400_000),
      file('desktop.png', 1_284_096, 1_800_000),
      file('interface.jpg', 842_560, 7_200_000),
      file('icon.svg', 2_048, 86_400_000),
    ];
  } else {
    entries = [
      folder('Документы', 3_600_000),
      folder('Загрузки', 7_200_000),
      folder('Проекты', 1_800_000),
      folder('Изображения', 86_400_000),
      folder('Музыка', 172_800_000),
      file('README.md', 3_420, 1_200_000),
      file('Заметки.txt', 4_120, 86_400_000),
      file('Архив.zip', 18_452_480, 259_200_000),
      file('Скриншот.png', 1_284_096, 3_600_000),
      file('Бюджет.xlsx', 182_400, 7_200_000),
    ];
  }

  return entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'ru'));
}
