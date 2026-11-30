import type { DirectoryPage, DirectoryViewSettings } from '../types';

// Кэш живёт только в памяти открытой вкладки. Он не заменяет backend-пагинацию,
// а позволяет мгновенно вернуться к уже увиденным страницам и проверить их позже.
export const DIRECTORY_REVALIDATE_DELAY = 300;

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
  view.pages.set(page.offset, page);
  cache.set(key, view);
}

// Фоновая сверка должна быть тихой: перерисовываем страницу только при реальном
// отличии total, границ или записей, сохраняя прокрутку и выделение пользователя.
export function directoryPagesEqual(left: DirectoryPage, right: DirectoryPage) {
  return left.total === right.total
    && left.offset === right.offset
    && left.limit === right.limit
    && JSON.stringify(left.entries) === JSON.stringify(right.entries);
}
