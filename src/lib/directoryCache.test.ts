import { describe, expect, it } from 'vitest';
import {
  DIRECTORY_CACHE_LIMITS,
  directoryCacheStats,
  directoryPagesEqual,
  directoryViewKey,
  readCachedDirectoryPage,
  writeCachedDirectoryPage,
  type DirectorySessionCache,
} from './directoryCache';
import type { DirectoryPage, DirectoryViewSettings, FileEntry } from '../types';

const settings: DirectoryViewSettings = {
  sort: 'name',
  direction: 'asc',
  query: '',
  showHidden: true,
};

function entry(name: string): FileEntry {
  return {
    name,
    path: `/tmp/filer-x-check/${name}`,
    isDir: false,
    size: 1,
    modified: 1,
    readOnly: false,
    hidden: false,
    extension: null,
    unavailable: false,
  };
}

function page(offset: number, total = 401, limit = 200): DirectoryPage {
  return {
    entries: [entry(`file-${offset}`)],
    total,
    offset,
    limit,
  };
}

describe('session-кэш каталогов', () => {
  it('разделяет виды по пути, сортировке, поиску и скрытым файлам', () => {
    const base = directoryViewKey('/tmp/a', settings);
    expect(directoryViewKey('/tmp/a', { ...settings, query: ' file ' }))
      .toBe(directoryViewKey('/tmp/a', { ...settings, query: 'file' }));
    expect(directoryViewKey('/tmp/b', settings)).not.toBe(base);
    expect(directoryViewKey('/tmp/a', { ...settings, sort: 'size' })).not.toBe(base);
    expect(directoryViewKey('/tmp/a', { ...settings, direction: 'desc' })).not.toBe(base);
    expect(directoryViewKey('/tmp/a', { ...settings, showHidden: false })).not.toBe(base);
  });

  it('хранит несколько страниц одного вида и возвращает родителя', () => {
    const cache: DirectorySessionCache = new Map();
    const key = directoryViewKey('/tmp/a', settings);
    const first = page(0);
    const second = page(200);

    writeCachedDirectoryPage(cache, key, first, '/tmp');
    writeCachedDirectoryPage(cache, key, second);

    expect(readCachedDirectoryPage(cache, key, 0)).toEqual({ page: first, parent: '/tmp' });
    expect(readCachedDirectoryPage(cache, key, 200)).toEqual({ page: second, parent: '/tmp' });
    expect(readCachedDirectoryPage(cache, key, 400)).toBeNull();
  });

  it('сбрасывает старые страницы при изменении total или лимита', () => {
    const cache: DirectorySessionCache = new Map();
    const key = directoryViewKey('/tmp/a', settings);
    writeCachedDirectoryPage(cache, key, page(0));
    writeCachedDirectoryPage(cache, key, page(200));

    writeCachedDirectoryPage(cache, key, page(0, 402));
    expect(readCachedDirectoryPage(cache, key, 200)).toBeNull();
    expect(readCachedDirectoryPage(cache, key, 0)?.page.total).toBe(402);

    writeCachedDirectoryPage(cache, key, page(200, 402));
    writeCachedDirectoryPage(cache, key, page(0, 402, 100));
    expect(readCachedDirectoryPage(cache, key, 200)).toBeNull();
    expect(readCachedDirectoryPage(cache, key, 0)?.page.limit).toBe(100);
  });

  it('вытесняет наименее использованные страницы и виды', () => {
    const cache: DirectorySessionCache = new Map();
    const key = directoryViewKey('/tmp/a', settings);
    for (let index = 0; index < DIRECTORY_CACHE_LIMITS.pagesPerView; index += 1) {
      writeCachedDirectoryPage(cache, key, page(index * 200));
    }
    readCachedDirectoryPage(cache, key, 0);
    writeCachedDirectoryPage(cache, key, page(DIRECTORY_CACHE_LIMITS.pagesPerView * 200));

    expect(readCachedDirectoryPage(cache, key, 0)).not.toBeNull();
    expect(readCachedDirectoryPage(cache, key, 200)).toBeNull();

    for (let index = 0; index < DIRECTORY_CACHE_LIMITS.views; index += 1) {
      writeCachedDirectoryPage(cache, directoryViewKey(`/tmp/view-${index}`, settings), page(0));
    }
    expect(readCachedDirectoryPage(cache, key, 0)).toBeNull();
    expect(directoryCacheStats(cache).views).toBe(DIRECTORY_CACHE_LIMITS.views);
  });

  it('соблюдает бюджет записей, сохраняя текущую страницу', () => {
    const cache: DirectorySessionCache = new Map();
    const key = directoryViewKey('/tmp/a', settings);
    const largePage = (offset: number): DirectoryPage => ({
      offset,
      limit: 1_000,
      total: 4_000,
      entries: Array.from({ length: 600 }, (_, index) => entry(`file-${offset + index}`)),
    });
    for (let index = 0; index < 4; index += 1) {
      writeCachedDirectoryPage(cache, key, largePage(index * 1_000));
    }

    expect(directoryCacheStats(cache).entries).toBeLessThanOrEqual(DIRECTORY_CACHE_LIMITS.entries);
    expect(readCachedDirectoryPage(cache, key, 3_000)).not.toBeNull();
    expect(readCachedDirectoryPage(cache, key, 0)).toBeNull();
  });

  it('сравнивает total, границы страницы и все записи', () => {
    const first = page(0);
    expect(directoryPagesEqual(first, structuredClone(first))).toBe(true);
    expect(directoryPagesEqual(first, { ...first, total: first.total + 1 })).toBe(false);
    expect(directoryPagesEqual(first, { ...first, offset: 1 })).toBe(false);
    expect(directoryPagesEqual(first, { ...first, limit: 100 })).toBe(false);
    expect(directoryPagesEqual(first, { ...first, entries: [entry('other')] })).toBe(false);
  });
});
