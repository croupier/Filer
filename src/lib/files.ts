import { invoke } from '@tauri-apps/api/core';
import type { Bookmark, CreatePreflight, FileEntry, RenamePreflight, TransferPreflight } from '../types';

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

export function isRemotePath(path: string) {
  const separator = path.indexOf(':');
  if (separator <= 1 || path.slice(separator + 1).includes(':')) return false;
  const host = path.slice(0, separator);
  return !host.includes('/') && !host.includes('\\');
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

export async function listDirectory(path: string): Promise<FileEntry[]> {
  if (isTauri()) {
    return isRemotePath(path)
      ? invoke<FileEntry[]>('list_remote_directory', { path })
      : invoke<FileEntry[]>('list_directory', { path });
  }
  await new Promise((resolve) => window.setTimeout(resolve, 120));
  return demoEntries(path);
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
