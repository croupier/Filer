import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow, currentMonitor, PhysicalPosition, PhysicalSize } from '@tauri-apps/api/window';
import type { MonitorRect, WindowGeometry } from './windowState';
import type {
  Bookmark,
  CompareOutcome,
  CompareReport,
  CreatePreflight,
  DirectoryPage,
  DirectoryQuery,
  FileEntry,
  RenamePreflight,
  SelectionScope,
  TransferCapacity,
  TransferPreflight,
} from '../types';
import { matchesName, parseQuery } from './matcher';
import { naturalCompare } from './natural';
import {
  dirExcluded,
  emptySearchFilter,
  excludePatterns,
  hitPassesFilter,
  type FilterProbe,
} from './searchFilter';

const isWindows = currentPlatform() === 'windows';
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

/// Хост удалённого пути без каталога: `macmini:/tmp` → `macmini`, `user@macmini:/tmp` →
/// `user@macmini`; для локального пути — `null`. Нужен донорскому «Home Directory»
/// (WINSCP 1.5): на удалённой панели домашний — это каталог сервера, а вход в него — тот
/// же `хост:`, что и в строке адреса.
export function remoteHostOf(path: string) {
  if (!isRemotePath(path)) return null;
  return path.slice(0, path.indexOf(':'));
}

/// Корень пути — донорский «Root Directory» (WINSCP 1.5,
/// https://winscp.net/eng/docs/ui_commander_menu): POSIX — `/`, диск Windows — `C:\`,
/// UNC — шара `\\сервер\шара`, дальше которой только пространство имён сервера, а его
/// панель не перечисляет; удалённый путь — `хост:/`. `null` означает «идти некуда»: пути
/// нет или он уже стоит в корне. Отказ обязан называть вызывающий — молчаливая перезагрузка
/// того же каталога выглядела бы как неработающий пункт.
export function rootDirectory(path: string): string | null {
  const trimmed = path.trim();
  if (!trimmed) return null;
  if (isRemotePath(trimmed)) {
    const separator = trimmed.indexOf(':');
    const raw = trimmed.slice(separator + 1);
    // Голый `хост:` — это домашний каталог, а не корень: у него свой корень `хост:/` есть.
    // `хост:/` и `хост://` — уже корень, идти некуда.
    if (raw && !raw.replace(/\/+$/, '')) return null;
    return `${trimmed.slice(0, separator)}:/`;
  }
  if (trimmed.startsWith('\\\\')) {
    const parts = trimmed.replace(/^\\+/, '').split(/\\+/).filter(Boolean);
    return parts.length >= 3 ? `\\\\${parts[0]}\\${parts[1]}` : null;
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return trimmed.replace(/[\\/]+$/, '').length > 2 ? `${trimmed.slice(0, 2)}\\` : null;
  }
  return trimmed === '/' ? null : '/';
}

export async function openTerminal(path: string) {
  if (!isTauri()) throw new Error('В демо-режиме терминал недоступен');
  await invoke('open_system_terminal', { path });
}

/// Запуск внешнего SSH-клиента (WINSCP 1.7, «Open in PuTTY»). План собран слоем `sshClient.ts`,
/// здесь только вызов: пустая `program` означает «штатный клиент площадки», и площадка решает сама,
/// какой программой заходить по адресу. Адрес передаётся целиком, потому что на стороне площадки
/// он проверяется как SSH-подключение — команда не превращается в произвольный запуск программы.
export async function openSshClient(path: string, program: string, args: string[]) {
  if (!isTauri()) throw new Error('В демо-режиме внешний клиент недоступен');
  await invoke('open_ssh_client', { path, program, args });
}

/// Закрытие окна приложения (пункт «Закрыть» с `Alt+F4`, строка 3.7 плана TC). Оболочка
/// даёт его только в собранном виде, поэтому проверка — та же `isTauri`, что у прочих
/// системных вызовов: в демо-режиме отказа не было бы видно, а кнопка меню молчала бы.
export async function closeAppWindow() {
  if (!isTauri()) throw new Error('В демо-режиме окно приложения недоступно');
  await getCurrentWindow().close();
}

/// Уничтожение окна без запроса на закрытие (TC 3.12, #333 (а)). Нужно после
/// подтверждения: `closeAppWindow()` снова ушёл бы в обработчик и спросил бы ещё раз.
export async function destroyAppWindow() {
  if (!isTauri()) throw new Error('В демо-режиме окно приложения недоступно');
  await getCurrentWindow().destroy();
}

/// Кадр окна: собственные границы в физических пикселях и экран, на котором окно
/// стоит (TC 3.2, #331 (г) шаг 2). `null` — оболочка не отдала монитор: без него
/// нечем назвать ключ записи, и сохранять нечего. В демо-режиме окна нет, и это не
/// отказ, а отсутствие оболочки — как у `refreshObject`.
export async function captureWindowFrame(): Promise<{ geometry: WindowGeometry; monitor: MonitorRect } | null> {
  if (!isTauri()) return null;
  const win = getCurrentWindow();
  const [position, size, monitor] = await Promise.all([win.outerPosition(), win.outerSize(), currentMonitor()]);
  if (!position || !size || !monitor) return null;
  return {
    geometry: {
      x: position.x,
      y: position.y,
      width: size.width,
      height: size.height,
      maximized: await win.isMaximized(),
    },
    monitor: {
      x: monitor.position.x,
      y: monitor.position.y,
      width: monitor.size.width,
      height: monitor.size.height,
      scaleFactor: monitor.scaleFactor,
    },
  };
}

/// Восстановление кадра (TC 3.2, #331 (г) шаг 2). Размер идёт раньше позиции: окно
/// упирается в границы экрана, и координата, посчитанная для прежнего размера,
/// иначе уехала бы за нижний край. Развёрнутое состояние меняется только когда оно
/// и вправду расходится — `unmaximize()` по развёрнутому окну иначе сбросил бы его
/// при каждом запуске.
export async function applyWindowFrame(geometry: WindowGeometry): Promise<void> {
  if (!isTauri()) throw new Error('В демо-режиме окно приложения недоступно');
  const win = getCurrentWindow();
  await win.setSize(new PhysicalSize(geometry.width, geometry.height));
  await win.setPosition(new PhysicalPosition(geometry.x, geometry.y));
  const maximized = await win.isMaximized();
  if (maximized === geometry.maximized) return;
  if (geometry.maximized) await win.maximize();
  else await win.unmaximize();
}

/// Слушатель закрытия окна оболочкой: крестик, `Alt+F4`, `Cmd+Q` (TC 3.12, #333 (а)).
/// Без слушателя Tauri закрывает окно сам; с слушателем закрытие снято, и API сам
/// вызывает `destroy()`, если обработчик не позвал `preventDefault()` — поэтому окно
/// обязано уметь уничтожаться (`core:window:allow-destroy`). `intercept` вызывается
/// синхронно и читает свежее состояние через ref. Возвращает отписку; в демо-режиме —
/// пустая, там окно закрывает браузер.
export async function onAppCloseRequested(intercept: () => boolean): Promise<() => void> {
  if (!isTauri()) return () => {};
  return getCurrentWindow().onCloseRequested((event) => {
    if (intercept()) event.preventDefault();
  });
}

/// Правка файла: `program` — своя программа из настроек (TC 3.5, шаг 1). Пустое
/// значение уходит как `null`, и редактор выбирает сама ОС: Блокнот, `open -t`,
/// `$VISUAL`/`$EDITOR`, иначе `xdg-open`.
export async function openInEditor(path: string, program = '') {
  if (!isTauri()) throw new Error('В демо-режиме редактор недоступен');
  await invoke('open_editor', { path, program: program.trim() || null });
}

/// Ссылка наружу: `http`/`https` — браузеру по умолчанию, `mailto` — почтовой программе.
/// Ответ команды — текст системы, которым окно отчитывается о клике: у отказа оболочки есть
/// причина, и прятать её за молчанием нельзя (#253 (д), шаг 2). Прочие схемы Rust-слой
/// отклоняет до запуска.
export async function openLink(url: string): Promise<string> {
  if (!isTauri()) throw new Error('В демо-режиме адрес системе не передаётся');
  return invoke<string>('open_link', { url });
}

/// Снимок одного объекта с диска: размер и время нужно панели, чтобы узнать,
/// изменился ли файл после `F4`, не перечитывая весь каталог. В демо-режиме
/// списки синтетические и сверять нечего, поэтому null вместо отказа.
export async function refreshObject(path: string): Promise<FileEntry | null> {
  if (!isTauri()) return null;
  return invoke<FileEntry>('refresh_object', { path });
}

/// Платформа для состава меню: в браузере (демо-режим) признак неизвестен, и
/// построитель прячет платформенные пункты. Читается один раз при старте.
export type ShellPlatform = 'windows' | 'macos' | 'linux' | 'unknown';

export function currentPlatform(): ShellPlatform {
  if (typeof navigator === 'undefined') return 'unknown';
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macos';
  if (/Linux|X11/i.test(ua)) return 'linux';
  return 'unknown';
}

/// Нативное контекстное меню оболочки: ответ — метка выполненного глагола и число
/// объектов вне каталога первого пути либо null, если меню закрыли без выбора.
export type ShellMenuOutcome = { verb: string; skipped: number };

export async function openShellContextMenu(paths: string[]): Promise<ShellMenuOutcome | null> {
  if (!isTauri()) throw new Error('В демо-режиме меню оболочки недоступно');
  return invoke<ShellMenuOutcome | null>('shell_context_menu', { paths });
}

export async function openShellOpenWith(path: string) {
  if (!isTauri()) throw new Error('В демо-режиме диалог «Открыть с помощью…» недоступен');
  await invoke('shell_open_with', { path });
}

export async function exportBookmarks(path: string, bookmarks: Bookmark[]) {
  if (!isTauri()) throw new Error('В демо-режиме экспорт закладок отключён');
  await invoke('export_bookmarks', { path, bookmarks });
}

export async function importBookmarks(path: string): Promise<Bookmark[]> {
  if (!isTauri()) throw new Error('В демо-режиме импорт закладок отключён');
  return invoke<Bookmark[]>('import_bookmarks', { path });
}

/// TC 2.4 `SAVELIST`: список путей как текст, по строке на путь.
export async function exportFileList(path: string, paths: string[]): Promise<number> {
  if (!isTauri()) throw new Error('В демо-режиме сохранение списка отключено');
  return invoke<number>('export_file_list', { path, paths });
}

/// TC 2.4 `LOADLIST`: текст обратно в список. Несуществующие пути приходят с
/// флагом `unavailable`, а не пропадают.
export async function importFileList(path: string): Promise<FileEntry[]> {
  if (!isTauri()) throw new Error('В демо-режиме загрузка списка отключена');
  return invoke<FileEntry[]>('import_file_list', { path });
}

/// TC 2.7 «Load tabs from file»: строки файла без проверки на диске — пути
/// остаются как написаны, включая удалённую форму `хост:/каталог`.
export async function importTabSet(path: string): Promise<string[]> {
  if (!isTauri()) throw new Error('В демо-режиме загрузка набора вкладок отключена');
  return invoke<string[]>('import_tab_set', { path });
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

/// Потолки демо-обхода: синтетическое дерево маленькое, но числа держим теми же
/// смысловыми границами, что и в Rust, чтобы превью не расходилось с приложением.
const DEMO_SEARCH_DEPTH = 6;
const DEMO_SEARCH_MAX_HITS = 5_000;
const DEMO_SEARCH_MAX_VISITED = 20_000;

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
  const patterns = parseQuery(query.query);
  const filtered = demoEntries(path).filter((entry) =>
    (query.showHidden || !entry.hidden) && matchesName(entry.name, patterns),
  );
  filtered.sort((a, b) => {
    if (a.isDir !== b.isDir) return Number(b.isDir) - Number(a.isDir);
    const comparison = query.sort === 'name'
      ? naturalCompare(a.name, b.name)
      : Number(a[query.sort] ?? 0) - Number(b[query.sort] ?? 0);
    return (query.direction === 'desc' ? -comparison : comparison) || naturalCompare(a.name, b.name);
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

/// Одна строка рекурсивного поиска. В отличие от `FileEntry`, здесь есть `depth`
/// и `parent` относительно точки обхода: панель группирует строки по каталогу,
/// а имя остаётся главным. Точек обхода может быть несколько (TC 2.5), поэтому
/// строка хранит и свой `root`: два `src` из разных корней — разные группы.
export interface SearchHit {
  name: string;
  path: string;
  root: string;
  isDir: boolean;
  size: number | null;
  modified: number | null;
  hidden: boolean;
  depth: number;
  parent: string;
}

/// Тип искомого объекта — зеркало `search::SearchKind`.
export type SearchKind = 'any' | 'files' | 'dirs';

/// Проверка атрибута: `null` — не проверять, `true` — требуется, `false` —
/// запрещён. Зеркало `search::SearchAttributes`: системный атрибут есть только
/// в Windows, на POSIX «только системные» не находит ничего.
export interface SearchAttributes {
  hidden: boolean | null;
  system: boolean | null;
  readOnly: boolean | null;
}

/// Ограничения поиска кроме имени — зеркало `search::SearchFilter` (строка 2.5).
/// Размер в байтах, время в миллисекундах от эпохи: те же единицы, что в
/// `SearchHit`, поэтому конвертация на границе IPC не нужна.
export interface SearchFilter {
  minSize: number | null;
  maxSize: number | null;
  modifiedAfter: number | null;
  modifiedBefore: number | null;
  kind: SearchKind;
  emptyDirsOnly: boolean;
  excludeDirs: string[];
  attributes: SearchAttributes;
}

/// Запуск обхода из диалога «Расширенный поиск» (строка 2.5): панель получает
/// условия целиком, чтобы повторный запуск и чип в заголовке показывали ровно то,
/// что пользователь оставил в диалоге, а не «последний запрос без фильтра».
export interface SearchRequest {
  roots: string[];
  query: string;
  showHidden: boolean;
  filter: SearchFilter;
  /// TC 2.6: маска `query` ищет файлы, а этот образец — их содержимое. Корень
  /// здесь не нужен: обходчик запускается на каждый корень своим процессом.
  content?: Omit<ContentQuery, 'root'>;
}

/// Пакет обхода: `hits` — только новые совпадения, `found` — счётчик всего
/// найденного. `done` приходит последним и содержит пустой `hits`.
export interface SearchBatch {
  requestId: string;
  /// Первый корень запроса — только для заголовка; строки несут свой `root`.
  root: string;
  hits: SearchHit[];
  scanned: number;
  found: number;
  done: boolean;
}

export interface SearchResult {
  hits: SearchHit[];
  scanned: number;
  truncated: boolean;
  cancelled: boolean;
  skipped: number;
  /// Корни, оказавшиеся недоступны как каталоги: без них «ничего не найдено»
  /// читалось бы ответом там, где обход одной ветки вообще не начинался.
  unreachable: string[];
}

/// Рекурсивный поиск по локальному дереву (одному или нескольким каталогам).
/// Пакеты приходят событием во время обхода, поэтому `onBatch` обязана быть
/// идемпотентной к переключению панели: компоненты отписываются размонтированием.
/// `requestId` делает обход отменяемым — тот же механизм, что у удалённого
/// листинга. `filter` — ограничения строки 2.5; без него обход прежний.
export async function searchDirectory(
  roots: string[],
  query: string,
  showHidden: boolean,
  requestId: string,
  onBatch: (batch: SearchBatch) => void,
  isCancelled: () => boolean = () => false,
  filter?: SearchFilter,
): Promise<SearchResult> {
  if (isTauri()) {
    const unlisten = await listen<SearchBatch>('search://results', ({ payload }) => {
      if (payload.requestId === requestId) onBatch(payload);
    });
    try {
      const outcome = await invoke<SearchResult>('search_local_directory', {
        roots,
        query,
        showHidden,
        requestId,
        ...(filter ? { filter } : {}),
      });
      return outcome;
    } finally {
      unlisten();
    }
  }
  // Демо-режим обходит тот же синтетический набор, что и листинг: порядок —
  // уровнями, отмена проверяется между уровнями, поэтому превью показывает
  // группировку и счётчик без отдельной мок-иерархии.
  await new Promise((resolve) => window.setTimeout(resolve, 90));
  const patterns = parseQuery(query);
  // Ограничения применяем и в демо: список превью обязан совпадать с тем, что
  // даст обход в Rust, иначе «только каталоги от 1 МиБ» показывал бы в превью
  // файлы. Без `filter` ведём себя как до строки 2.5.
  const active = filter ?? emptySearchFilter();
  const excludes = excludePatterns(active.excludeDirs);
  const probeOf = (entry: FileEntry): FilterProbe => ({
    isDir: entry.isDir,
    size: entry.size,
    modified: entry.modified,
    hidden: entry.hidden,
    // Системного атрибута в демо нет ни на одной платформе — как в нативном
    // обходе вне Windows, где «только системные» означает «ничего».
    system: false,
    readOnly: entry.readOnly,
    // Содержимое смотрим только ради галки «пустые каталоги»: иначе каждая
    // строка списка обходила бы дерево второй раз.
    empty: entry.isDir && active.emptyDirsOnly ? demoEntries(entry.path).length === 0 : null,
  });
  const hits: SearchHit[] = [];
  const unreachable: string[] = [];
  const alive: string[] = [];
  // Пустой путь — тот же недоступный корень, что и в Rust: `Path::new("")` там
  // не каталог, и демо не должно вести себя иначе.
  for (const root of roots) (root.trim() ? alive : unreachable).push(root);
  let scanned = 0;
  let truncated = false;
  let cancelled = false;
  let queue: { path: string; root: string; parent: string; depth: number }[] = alive.map((root) => ({
    path: root,
    root,
    parent: '',
    depth: 0,
  }));
  const separatorOf = (path: string) => (path.includes('\\') ? '\\' : '/');
  while (queue.length > 0) {
    if (isCancelled()) {
      cancelled = true;
      break;
    }
    const next: typeof queue = [];
    const fresh: SearchHit[] = [];
    for (const branch of queue) {
      const separator = separatorOf(branch.root);
      for (const entry of demoEntries(branch.path)) {
        if (!showHidden && entry.hidden) continue;
        scanned += 1;
        // Исключение ветки работает до отбора строки и снимает ещё и спуск:
        // «кроме vendor» не должен находить содержимое vendor на глубине 2.
        const cut = entry.isDir && dirExcluded(entry.name, excludes);
        if (
          !cut
          && matchesName(entry.name, patterns)
          && hitPassesFilter(probeOf(entry), active)
        ) {
          const hit: SearchHit = {
            name: entry.name,
            path: entry.path,
            root: branch.root,
            isDir: entry.isDir,
            size: entry.size,
            modified: entry.modified,
            hidden: entry.hidden,
            depth: branch.depth,
            parent: branch.parent,
          };
          hits.push(hit);
          fresh.push(hit);
        }
        if (entry.isDir && !cut && branch.depth + 1 < DEMO_SEARCH_DEPTH) {
          next.push({
            path: entry.path,
            root: branch.root,
            parent: branch.parent ? `${branch.parent}${separator}${entry.name}` : entry.name,
            depth: branch.depth + 1,
          });
        }
      }
      if (hits.length >= DEMO_SEARCH_MAX_HITS || scanned >= DEMO_SEARCH_MAX_VISITED) {
        truncated = true;
        break;
      }
    }
    if (fresh.length > 0) {
      onBatch({ requestId, root: alive[0] ?? '', hits: fresh, scanned, found: hits.length, done: false });
    }
    queue = next;
  }
  onBatch({ requestId, root: alive[0] ?? '', hits: [], scanned, found: hits.length, done: true });
  return { hits, scanned, truncated, cancelled, skipped: 0, unreachable };
}

/// Останавливает обход по id запроса. `false` — поиск уже завершился, и это не
/// ошибка отмены.
export async function cancelLocalSearch(requestId: string): Promise<boolean> {
  if (!isTauri() || !requestId) return false;
  return invoke<boolean>('cancel_local_search', { requestId });
}

/// Находка поиска по содержимому: файл, номер строки и текст строки.
export interface ContentHit {
  path: string;
  line: number;
  text: string;
}

/// Что ищем в содержимом файлов. `includeMasks` и `excludeDirs` — по одному
/// значению на переключатель обходчика: списком через запятую он не говорит.
/// `root` обязан быть существующим каталогом: симлинк на каталог обходчик
/// проходит молча, и «ничего не найдено» читалось бы ответом.
export interface ContentQuery {
  root: string;
  pattern: string;
  /// Буквальный текст вместо регулярки.
  fixed?: boolean;
  caseSensitive?: boolean;
  /// Только целые слова.
  wholeWord?: boolean;
  includeMasks?: string[];
  /// Маски имён, которые не читаются вовсе — зеркало `--exclude` обходчика.
  excludeMasks?: string[];
  excludeDirs?: string[];
}

export interface ContentBatch {
  requestId: string;
  root: string;
  hits: ContentHit[];
  /// Разобрано на момент пакета: счётчик опережает строки, а не отстаёт.
  found: number;
  done: boolean;
}

export interface ContentResult {
  hits: ContentHit[];
  truncated: boolean;
  cancelled: boolean;
  /// Обходчик вернулся кодом 2: часть файлов не читалась. Показанное валидно, но
  /// говорить «не найдено» на этот случай нельзя.
  partial: boolean;
  notes: string[];
  notesDropped: number;
}

/// Поиск по содержимому дерева (TC 2.6). Пакеты приходят событием во время
/// прогона, поэтому `onBatch` обязана быть идемпотентной к переключению панели:
/// компоненты отписываются размонтированием. В демо-режиме файлового бэкенда
/// нет — отдаём пустой список с подсказкой, а не выдуманные находки.
export async function searchContent(
  query: ContentQuery,
  requestId: string,
  onBatch: (batch: ContentBatch) => void,
): Promise<ContentResult> {
  if (!isTauri()) {
    return {
      hits: [],
      truncated: false,
      cancelled: false,
      partial: false,
      notes: ['Поиск по содержимому требует файлового бэкенда'],
      notesDropped: 0,
    };
  }
  const unlisten = await listen<ContentBatch>('search://content', ({ payload }) => {
    if (payload.requestId === requestId) onBatch(payload);
  });
  try {
    return await invoke<ContentResult>('search_in_content', { query, requestId });
  } finally {
    unlisten();
  }
}

/// Останавливает прогон по id. `false` — поиск уже завершился сам.
export async function cancelContentSearch(requestId: string): Promise<boolean> {
  if (!isTauri() || !requestId) return false;
  return invoke<boolean>('cancel_content_search', { requestId });
}

/// Узел дерева каталогов: имя, полный путь и признак скрытости. `hidden` приходит
/// и при включённой галке — панель по нему рисует метку, а не решает, показывать ли.
/// `canonical` заполнен только для симлинка на каталог: путь самой ссылки всегда
/// отличается от пути предка, и без цели петля в дереве невидима.
export interface TreeDir {
  name: string;
  path: string;
  hidden: boolean;
  canonical?: string | null;
}

/// Один уровень дерева. `total` считает все каталоги узла, `dirs` умещается в
/// потолок `MAX_TREE_CHILDREN`, поэтому `truncated` — часть ответа, а не исключения.
/// `canonical` — тот же узел без симлинок: им дерево опознаёт возврат на предка.
export interface TreeLevel {
  path: string;
  canonical: string;
  dirs: TreeDir[];
  total: number;
  truncated: boolean;
  hiddenSkipped: number;
}

/// Дети одного каталога для дерева (`Ctrl+F8`, `Ctrl+Shift+F8`). Уровень читает
/// Rust, а не внешняя команда: запуск процесса на раскрытие стоил бы ~1.5 мс.
/// Спускаемся по клику, поэтому уровень никогда не обходит дерево сам — но петлю
/// симлинка на предка всё равно должен видеть фронтенд, и для этого есть `canonical`.
export async function treeChildren(path: string, showHidden: boolean): Promise<TreeLevel> {
  if (!isTauri()) throw new Error('В демо-режиме дерево каталогов недоступно');
  return invoke<TreeLevel>('tree_children', { path, showHidden });
}

/// Байты объекта для внутреннего просмотрщика (`F3`). Ответ приходит сырым
/// телом, поэтому `invoke` отдаёт `ArrayBuffer`, а не JSON: массив чисел на две МиБ
/// стал бы ~8 МБ текста и другим типом ответа. `maxBytes` — потолок чтения; без него
/// команда берёт общий потолок, и повторный вызов отдаёт те же байты. Каталог и
/// удалённый путь команда отказывает текстом: просмотрщик обязан назвать причину,
/// а не показать пустой файл.
///
/// `offset` (TC 3.1, #253 (б)) читает окно `[offset, offset + maxBytes)`: догрузка при
/// прокрутке просит следующий кусок, а не весь файл заново. Смещение в байтах от начала
/// файла — окно копит байты и разбирает их целиком, поэтому шов догрузки может придти на
/// середину символа, и это решает слой `preview.ts`, а не команда.
export async function readPreviewBytes(
  path: string,
  maxBytes?: number,
  offset?: number,
): Promise<Uint8Array> {
  if (!isTauri()) throw new Error('В демо-режиме просмотр объекта недоступен');
  const body = await invoke<ArrayBuffer>('preview_object', { path, maxBytes, offset });
  return new Uint8Array(body);
}

/// Занятость каталога под курсором (TC 3.2, #331 (а)) — зеркало `Footprint` из
/// `src-tauri/src/capacity.rs`. `incomplete` значит, что показанные числа являются
/// нижней границей: обход упёрся в бюджет времени или в потолок объектов либо не
/// смог прочитать вложенный каталог.
export interface DirectoryFootprint {
  path: string;
  bytes: number;
  files: number;
  dirs: number;
  scanned: number;
  incomplete: boolean;
  cancelled: boolean;
  error: string | null;
}

/// Сколько каталог занимает на диске. Строка панели отдаёт размер только файла,
/// поэтому для каталога нужен отдельный обход, и он ограничен по времени: док
/// обязан открыться, пока пользователь читает предыдущую строку.
///
/// Нечитаемые подкаталоги здесь терпятся, а не называют отказом: предпроверка
/// передачи, которой нужен точный ответ, — другая команда
/// (`local_transfer_capacity`), и она сдаётся на первой же ошибке.
///
/// `requestId` — ключ снятия: бэкенд регистрирует обход до старта фонового
/// потока, поэтому снятие, пришедшее сразу после шага курсора, тоже находит его.
export async function directoryFootprint(path: string, requestId: string): Promise<DirectoryFootprint> {
  if (!isTauri()) throw new Error('В демо-режиме занятое место каталога не измеряется');
  return invoke<DirectoryFootprint>('directory_footprint', { path, requestId });
}

/// Досрочное снятие обхода (шаг курсора, выключение дока). `false` — обход с этим
/// id уже завершился, и это не ошибка отмены: диск больше не читается.
export async function cancelDirectoryFootprint(requestId: string): Promise<boolean> {
  if (!isTauri() || !requestId) return false;
  return invoke<boolean>('cancel_directory_footprint', { requestId });
}

/// Одна строка подсчёта занятого места (TC 1.11): завершившийся путь плюс его
/// место в списке запроса. `remaining` нужен диалогу, а не бэкенду: снятие
/// обязано назвать, сколько объектов осталось немеренными, иначе «отменено»
/// выглядит как «посчитали всё и получилось мало».
export interface SpaceProgress {
  requestId: string;
  row: DirectoryFootprint;
  index: number;
  remaining: number;
}

/// Итог подсчёта: строки по путям и сводка как сумма строк. `incomplete` и
/// `cancelled` обязывают фронт назвать показанное число нижней границей.
export interface SpaceOutcome {
  requestId: string;
  rows: DirectoryFootprint[];
  bytes: number;
  files: number;
  dirs: number;
  scanned: number;
  incomplete: boolean;
  cancelled: boolean;
  skipped: number;
}

/// «Подсчитать занимаемое место» для списка путей выделения. Промис разрешается
/// только в конце, а строки приходят отдельным потоком, поэтому диалог растёт по
/// мере обхода и листинг не фризуется: тяжёлое чтение остаётся на стороне Rust.
///
/// Реестр снятия общий с доком, а ключ — свой: снятие по `requestId` обрывает именно
/// этот подсчёт, а не зависевший замер строки курсора у того же пути.
export async function selectionFootprint(paths: string[], requestId: string): Promise<SpaceOutcome> {
  if (!isTauri()) throw new Error('В демо-режиме занятое место выделения не измеряется');
  return invoke<SpaceOutcome>('selection_footprint', { paths, requestId });
}

/// Снятие подсчёта по id запроса. `false` — подсчёт уже завершился сам.
export async function cancelSelectionFootprint(requestId: string): Promise<boolean> {
  if (!isTauri() || !requestId) return false;
  return invoke<boolean>('cancel_selection_footprint', { requestId });
}

/// Подписка на строки подсчёта. Отписка возвращается промисом, как у листинга:
/// диалог закрывают кнопкой, а слушатель Tauri живёт до `unlisten`. Флага «уже
/// отписались» здесь нет нарочно: до разрешения `listen` отписаться нечем, и ветка
/// с таким флагом не наблюдалась бы ни одной проверкой.
export async function subscribeToSpaceProgress(
  handler: (event: SpaceProgress) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const unlisten = await listen<SpaceProgress>('space://progress', ({ payload }) => handler(payload));
  return () => unlisten();
}

/// Одна строка сверки сумм (TC 1.12): объект из списка, ожидаемый отпечаток и то,
/// что посчитал бэкенд. Зеркало `VerifyRow` из `src-tauri/src/checksums.rs`.
///
/// `state` — вердикт, а не булево «совпало»: «объекта нет на диске» и «нет
/// доступа» значат разное для пользователя, и обе формы отличаются от «не
/// посчитано» незакрытой сверки. `actual` заполнен только при расхождении и
/// называется в строке: без посчитанного значения расхождение нечем проверить.
export interface ChecksumRow {
  path: string;
  name: string;
  algorithm: string;
  expected: string;
  actual: string | null;
  state: 'pending' | 'ok' | 'fail' | 'missing' | 'error';
  error: string | null;
}

/// Одна строка потока сверки. `remaining` нужен диалогу, а не бэкенду: снятая
/// сверка обязана назвать, сколько объектов осталось несопоставленным.
export interface VerifyProgress {
  requestId: string;
  row: ChecksumRow;
  index: number;
  remaining: number;
}

/// Итог сверки: строки по списку и сводка. `cancelled` ставится и со снятия, и с
/// прерванного чтения, поэтому фронт обязан назвать показанное partial'ом.
export interface VerifyOutcome {
  requestId: string;
  rows: ChecksumRow[];
  ok: number;
  failed: number;
  missing: number;
  errored: number;
  cancelled: boolean;
}

/// Сверка списков контрольных сумм (`verify_checksums`). Промис разрешается в
/// конце, строки приходят отдельным потоком — список на тысячи объектов не должен
/// выглядеть зависшим диалогом.
///
/// Один объект сверки: путь, ожидаемый отпечаток и метод. Зеркало `VerifyEntry` из
/// `src-tauri/src/checksums.rs`. Разрешение имён списка в пути делает фронтенд
/// (`checksumPlan`): только он знает, где лежит сам список, и отказ по `..` обязан
/// появиться до обращения к диску.
export interface VerifyEntry {
  name: string;
  path: string;
  digest: string;
  algorithm: string;
}

export async function verifyChecksums(entries: VerifyEntry[], requestId: string): Promise<VerifyOutcome> {
  if (!isTauri()) throw new Error('В демо-режиме сверка контрольных сумм недоступна');
  return invoke<VerifyOutcome>('verify_checksums', { entries, requestId });
}

/// Снятие сверки по id запроса. `false` — сверка уже завершилась сама.
export async function cancelVerifyChecksums(requestId: string): Promise<boolean> {
  if (!isTauri() || !requestId) return false;
  return invoke<boolean>('cancel_verify_checksums', { requestId });
}

/// Подписка на строки сверки. Отписка — промисом, как у листинга и подсчёта места:
/// диалог закрывают кнопкой, а слушатель Tauri живёт до `unlisten`.
export async function subscribeToVerifyProgress(
  handler: (event: VerifyProgress) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const unlisten = await listen<VerifyProgress>('verify://progress', ({ payload }) => handler(payload));
  return () => unlisten();
}

/// Один объект расчёта: имя для строки списка, путь для чтения и метод. Ожидания здесь
/// нет — в отличие от сверки, список сумм только что считается. Зеркало `BuildEntry`
/// из `src-tauri/src/checksums.rs`.
export interface BuildEntry {
  name: string;
  path: string;
  algorithm: string;
}

/// Строка расчёта: отпечаток либо причина, по которой его нет. `digest === null` —
/// объекта нет на диске, чтение снято, либо утилита площадки отказала.
export interface BuildRow {
  path: string;
  name: string;
  digest: string | null;
  error: string | null;
}

export interface BuildProgress {
  requestId: string;
  row: BuildRow;
  index: number;
  remaining: number;
}

export interface BuildOutcome {
  requestId: string;
  rows: BuildRow[];
  counted: number;
  errored: number;
  /// Снятие найдено в реестре: часть списка не посчитана, и текст списка по такому
  /// ответу пишется с пропусками, которые обязан увидеть пользователь.
  cancelled: boolean;
}

/// «Создать списки сумм» (TC 1.12): отпечатки объектов для будущего файла списка.
/// Сам текст собирает фронтенд (`checksumListText`), потому что форма списка —
/// зеркало разборщика, а здесь считается только содержимое.
export async function buildChecksumLists(entries: BuildEntry[], requestId: string): Promise<BuildOutcome> {
  if (!isTauri()) throw new Error('В демо-режиме расчёт контрольных сумм недоступен');
  return invoke<BuildOutcome>('build_checksum_lists', { entries, requestId });
}

/// Снятие расчёта по id запроса. `false` — расчёт уже завершился сам.
export async function cancelBuildChecksumLists(requestId: string): Promise<boolean> {
  if (!isTauri() || !requestId) return false;
  return invoke<boolean>('cancel_build_checksum_lists', { requestId });
}

/// Подписка на строки расчёта: тот же контур, что у сверки и подсчёта места.
export async function subscribeToBuildProgress(
  handler: (event: BuildProgress) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const unlisten = await listen<BuildProgress>('build://progress', ({ payload }) => handler(payload));
  return () => unlisten();
}

/// Запись готового текста списка на диск. `overwrite` — согласие пользователя поверх
/// существующего файла: без него занятая цель отказывает, а не затирается молча.
export async function saveChecksumList(
  path: string,
  text: string,
  overwrite: boolean,
): Promise<number> {
  if (!isTauri()) throw new Error('В демо-режиме запись списка недоступна');
  return invoke<number>('save_checksum_list', { path, text, overwrite });
}

/// Ответ строки панели: что напечатано, с каким кодом завершилось и куда уйти.
/// Формы совпадают с `CommandOutcome` из `src-tauri/src/cmdline.rs`: `exit` —
/// `null`, когда кода нет (команда снята стеной или выполнена внутри), `directory`
/// — каталог внутреннего `cd`, которого у запущенного процесса не бывает.
export interface CommandOutcome {
  exit: number | null;
  output: string;
  truncated: boolean;
  timedOut: boolean;
  cancelled: boolean;
  lossy: boolean;
  durationMs: number;
  directory: string | null;
}

/// Запуск строки панели (TC 3.7, шаг 1) в каталоге этой панели.
///
/// Почему промис, а не задача в `Jobs`: вывод читается из труб запущенного процесса,
/// и держать их может только тот, кто ждёт ответа. Длительную операцию пользователь
/// запускает сам — `robocopy` из строки панели кончится через минуту ожидания, и
/// это названо в журнале, а не превращено в тихий обрезок (#255).
///
/// `requestId` — ключ снятия (#255 (в)): бэкенд регистрирует запуск до старта
/// фонового потока, поэтому запрос, пришедший сразу после Enter, тоже находится.
/// Пустой id означает запуск без канала отмены.
export async function runCommandLine(
  dir: string,
  line: string,
  requestId = '',
): Promise<CommandOutcome> {
  if (!isTauri()) throw new Error('В демо-режиме командная строка отключена');
  return invoke<CommandOutcome>('run_command_line', { dir, line, requestId });
}

/// Досрочное снятие команды строки панели (TC 3.7, #255 (в)). `true` — живой
/// запуск с этим id найден и флаг поднят; мёртв ли уже процесс, отвечает поток,
/// который его ждёт, а не этот ответ.
export async function cancelCommandLine(requestId: string): Promise<boolean> {
  if (!isTauri() || !requestId) return false;
  return invoke<boolean>('cancel_command_line', { requestId });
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
  const patterns = parseQuery(scope.query);
  return demoEntries(path)
    .filter((entry) =>
      (scope.showHidden || !entry.hidden) && matchesName(entry.name, patterns),
    )
    .sort((a, b) => Number(b.isDir) - Number(a.isDir) || naturalCompare(a.name, b.name));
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
/// `base` — каталог относительно которого сохраняются подпапки (TC 2.3).
export async function prepareTransfer(
  sources: string[],
  destination: string,
  moveFiles: boolean,
  base = '',
): Promise<TransferPreflight> {
  if (isTauri()) {
    if (isRemotePath(destination) || sources.some(isRemotePath)) {
      return invoke<TransferPreflight>('prepare_remote_transfer', { sources, destination, moveFiles, base });
    }
    return invoke<TransferPreflight>('prepare_transfer', { sources, destination, moveFiles, base });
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

/// Побайтовое сравнение двух локальных файлов штатной утилитой ОС. Нужно диалогу
/// конфликта, чтобы показать разницу там, где размер и дата совпадают. В демо-
/// режиме файловой подсистемы нет, поэтому команда недоступна, а не врёт.
export async function compareContents(left: string, right: string): Promise<CompareReport> {
  if (!isTauri()) throw new Error('В демо-режиме сравнение содержимого недоступно');
  return invoke<CompareReport>('compare_contents', { left, right });
}

/// Сравнение каталогов двух панелей (TC 2.11, `Shift+F2`). Оба дерева читает Rust:
/// панель держит только загруженную страницу, а отмечать донор обязан весь состав,
/// иначе `F5` по выделению перенёс бы половину различий. `showHidden` передаётся
/// панелями: счётчики обязаны совпадать с тем, что пользователь видит.
export async function compareDirectories(
  left: string,
  right: string,
  deep: boolean,
  showHidden: boolean,
): Promise<CompareOutcome> {
  if (!isTauri()) throw new Error('В демо-режиме сравнение каталогов недоступно');
  return invoke<CompareOutcome>('compare_directories', { left, right, deep, showHidden });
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

  return entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || naturalCompare(a.name, b.name));
}
