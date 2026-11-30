import type { DirectoryPage, DirectoryViewSettings } from '../types';

// Кэш живёт только в памяти открытой вкладки. Он не заменяет backend-пагинацию,
// а позволяет мгновенно вернуться к уже увиденным страницам и проверить их позже.
export const DIRECTORY_REVALIDATE_DELAY = 300;

export const DIRECTORY_CACHE_LIMITS = {
  views: 12,
  pagesPerView: 8,
  entries: 2_000,
} as const;

export interface CachedDirectoryView {
  parent: string | null;
  total: number;
  limit: number;
  pages: Map<number, DirectoryPage>;
}

export type DirectorySessionCache = Map<string, CachedDirectoryView>;

// Backend обрезает пробелы поискового запроса, поэтому ключ должен делать то же
// самое: иначе «file» и « file » создают два независимых вида одного каталога.
export function directoryViewKey(path: string, settings: DirectoryViewSettings) {
  return JSON.stringify([path, settings.sort, settings.direction, settings.query.trim(), settings.showHidden]);
}

export function readCachedDirectoryPage(cache: DirectorySessionCache, key: string, offset: number) {
  const view = cache.get(key);
  const page = view?.pages.get(offset);
  if (!view || !page) return null;
  cache.delete(key);
  cache.set(key, view);
  view.pages.delete(offset);
  view.pages.set(offset, page);
  return { page, parent: view.parent };
}

export function writeCachedDirectoryPage(
  cache: DirectorySessionCache,
  key: string,
  page: DirectoryPage,
  parent?: string | null,
) {
  const previous = cache.get(key);
  // Смена total или лимита меняет границы всего набора страниц. Сохранять старые
  // offset'ы нельзя: они могут указывать уже на другие объекты после вставки/удаления.
  const view: CachedDirectoryView = previous && previous.total === page.total && previous.limit === page.limit
    ? previous
    : {
        parent: parent === undefined ? previous?.parent ?? null : parent,
        total: page.total,
        limit: page.limit,
        pages: new Map(),
      };
  if (parent !== undefined) view.parent = parent;
  view.total = page.total;
  view.limit = page.limit;
  view.pages.delete(page.offset);
  view.pages.set(page.offset, page);
  while (view.pages.size > DIRECTORY_CACHE_LIMITS.pagesPerView) {
    const oldest = view.pages.keys().next().value;
    if (oldest === undefined) break;
    view.pages.delete(oldest);
  }
  cache.delete(key);
  cache.set(key, view);
  trimCache(cache);
}

export function directoryCacheStats(cache: DirectorySessionCache) {
  let pages = 0;
  let entries = 0;
  cache.forEach((view) => {
    pages += view.pages.size;
    view.pages.forEach((page) => { entries += page.entries.length; });
  });
  return { views: cache.size, pages, entries };
}

function trimCache(cache: DirectorySessionCache) {
  while (cache.size > DIRECTORY_CACHE_LIMITS.views) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  while (directoryCacheStats(cache).entries > DIRECTORY_CACHE_LIMITS.entries) {
    const oldestView = cache.keys().next().value;
    if (oldestView === undefined) break;
    const view = cache.get(oldestView)!;
    const oldestPage = view.pages.keys().next().value;
    if (oldestPage === undefined) {
      cache.delete(oldestView);
      continue;
    }
    view.pages.delete(oldestPage);
    if (view.pages.size === 0) cache.delete(oldestView);
  }
}

// Фоновая сверка должна быть тихой: перерисовываем страницу только при реальном
// отличии total, границ или записей, сохраняя прокрутку и выделение пользователя.
export function directoryPagesEqual(left: DirectoryPage, right: DirectoryPage) {
  return left.total === right.total
    && left.offset === right.offset
    && left.limit === right.limit
    && JSON.stringify(left.entries) === JSON.stringify(right.entries);
}
