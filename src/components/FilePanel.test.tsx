import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type {
  CommandOutcome,
  ContentBatch,
  ContentHit,
  ContentQuery,
  ContentResult,
  ListingProgress,
  SearchBatch,
  SearchHit,
  SearchRequest,
  TreeLevel,
} from '../lib/files';
import { emptySearchFilter } from '../lib/searchFilter';
import type { MarkGroupDraft } from '../lib/markGroup';
import type { MarkPreset } from '../lib/markGroupPresets';
import { emptyPatch, type SearchPatch } from '../lib/searchPatch';
import { FILTER_PRESETS } from '../lib/filterPresets';
import { formatNumber } from '../lib/format';
import type { ColumnKey, ColumnWidths } from '../lib/columns';
import { hexGeom, type HexWidth } from '../lib/hexdump';
import type { QuickViewEntry } from '../lib/quickView';
import type { CompareRow, CompareSide, CompareVerdict, DirectoryPage, FileEntry, PanelCommand } from '../types';
import type { Visit } from '../lib/navigationHistory';
import type { TabLock } from '../lib/workspace';
import { FilePanel } from './FilePanel';

const mocks = vi.hoisted(() => ({
  homeDirectory: vi.fn(),
  listDirectory: vi.fn(),
  parentDirectory: vi.fn(),
  isTauri: vi.fn(),
  cancelRemoteListing: vi.fn(),
  remoteHomePath: vi.fn(),
  runCommandLine: vi.fn(),
  cancelCommandLine: vi.fn(),
  subscribeToListingProgress: vi.fn(),
  searchDirectory: vi.fn(),
  searchContent: vi.fn(),
  cancelContentSearch: vi.fn(),
  cancelLocalSearch: vi.fn(),
  exportFileList: vi.fn(),
  importFileList: vi.fn(),
  importTabSet: vi.fn(),
  // #349: запись набора разворачивает объявленную область через обход каталога.
  expandSelection: vi.fn(),
  openShellContextMenu: vi.fn(),
  openShellOpenWith: vi.fn(),
  openInEditor: vi.fn(),
  openLink: vi.fn(),
  readPreviewBytes: vi.fn(),
  refreshObject: vi.fn(),
  currentPlatform: vi.fn(),
  treeChildren: vi.fn(),
}));

vi.mock('../lib/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/files')>();
  return {
    ...actual,
    homeDirectory: mocks.homeDirectory,
    listDirectory: mocks.listDirectory,
    parentDirectory: mocks.parentDirectory,
    isTauri: mocks.isTauri,
    cancelRemoteListing: mocks.cancelRemoteListing,
    remoteHomePath: mocks.remoteHomePath,
    runCommandLine: mocks.runCommandLine,
    cancelCommandLine: mocks.cancelCommandLine,
    subscribeToListingProgress: mocks.subscribeToListingProgress,
    searchDirectory: mocks.searchDirectory,
    searchContent: mocks.searchContent,
    cancelContentSearch: mocks.cancelContentSearch,
    cancelLocalSearch: mocks.cancelLocalSearch,
    exportFileList: mocks.exportFileList,
    importFileList: mocks.importFileList,
    importTabSet: mocks.importTabSet,
    expandSelection: mocks.expandSelection,
    openShellContextMenu: mocks.openShellContextMenu,
    openShellOpenWith: mocks.openShellOpenWith,
    openInEditor: mocks.openInEditor,
    openLink: mocks.openLink,
    readPreviewBytes: mocks.readPreviewBytes,
    refreshObject: mocks.refreshObject,
    currentPlatform: mocks.currentPlatform,
    treeChildren: mocks.treeChildren,
  };
});

function entry(name: string): FileEntry {
  return {
    name,
    path: `/tmp/home/${name}`,
    isDir: false,
    size: 1,
    modified: 1,
    readOnly: false,
    hidden: false,
    extension: null,
    unavailable: false,
  };
}

function page(offset = 0, total = 401): DirectoryPage {
  return {
    entries: [entry(`file-${offset}`)],
    total,
    offset,
    limit: 200,
  };
}

/// Строка рекурсивного поиска: `parent` — префикс относительно точки обхода,
/// пустая строка означает саму эту точку. `root` совпадает с каталогом панели,
/// когда тест не проверяет несколько точек обхода (TC 2.5).
function hit(name: string, parent: string, root = '/tmp/home'): SearchHit {
  return {
    name,
    path: `${root}${parent ? `/${parent}` : ''}/${name}`,
    root,
    isDir: false,
    size: 12,
    modified: 1,
    hidden: false,
    depth: parent ? 1 : 0,
    parent,
  };
}

function renderPanel(options: {
  initialPaths?: string[];
  initialVisits?: (Visit[] | null)[];
  /// TC 2.7, #232: замок той же позиции, что путь и журнал.
  initialLocks?: (TabLock | null)[];
  initialActiveIndex?: number;
  onTabsChange?: (
    side: 'left' | 'right',
    tabs: { path: string; active: boolean; visits?: Visit[]; lock?: TabLock | null }[],
  ) => void;
  onTransferEntries?: (entries: FileEntry[], destination: string, move: boolean, scope?: unknown) => void;
  onMenuAction?: (action: string, path: string[]) => void;
  clipboardFilled?: boolean;
  editorProgram?: string;
  side?: 'left' | 'right';
  columnKeys?: ColumnKey[] | null;
  columnWidths?: ColumnWidths | null;
  onColumnWidth?: (side: 'left' | 'right', key: ColumnKey, px: number | null) => void;
  /// Ширина hex-строки и её обработчик (TC 3.1, #253 (в), шаг 2): живут в
  /// приложении, панель только передаёт их окну.
  hexWidth?: HexWidth;
  onHexWidth?: (width: HexWidth) => void;
  /// TC 2.7, #332 (а): показывать ли звёздочку у закреплённой вкладки.
  showTabLockMark?: boolean;
  /// WINSCP 1.6 («Session color»): карта цветов по подписям подключения и запись выбора.
  /// Оба значения живут в `App` — панель только рисует и отдаёт путь вкладки.
  sessionColors?: Record<string, string>;
  onSessionColor?: (path: string, id: string | null) => void;
  /// TC 2.7, #332 (в) шаг 3: возвращать ли мягкую вкладку на сохранённый каталог
  /// при смене вкладки. Снятое оставляет возврат ручным — клик по активной,
  /// кнопка `\` в полосе и команда `tab-revert`.
  tabLockReturnOnSwitch?: boolean;
  searchCommand?: { side: 'left' | 'right'; request: SearchRequest; token: number };
  panelCommand?: PanelCommand;
  showHidden?: boolean;
  searchPatch?: { patch: SearchPatch; token: number };
  onAdvancedSearch?: (prefill: SearchRequest) => void;
  compare?: { data: CompareSide; deep: boolean; hideSame: boolean; token: number };
  onCompareClear?: () => void;
  onCompareHideSame?: (next: boolean) => void;
  selectedOnly?: boolean;
  onSelectedOnlyChange?: (next: boolean) => void;
  cmdHistory?: string[];
  onCommandHistory?: (line: string) => void;
  onCommandHistoryDrop?: (at: number) => void;
  /// TC 1.5, #347 (в): наборы условий окна группы держит приложение, панель только
  /// передаёт их окну и отдаёт обратно сохранение и снятие.
  markPresets?: MarkPreset[];
  onSaveMarkPreset?: (name: string, draft: MarkGroupDraft) => void;
  onDeleteMarkPreset?: (id: string, name: string) => void;
  /// Строка под курсором для дока быстрого просмотра (TC 3.2, #331 шаг 1): панель отдаёт
  /// её наверх, приложение рисует док в своей сетке.
  onCursorChange?: (side: 'left' | 'right', entry: QuickViewEntry | null) => void;
} = {}) {
  const props = {
    side: 'left' as const,
    active: true,
    showHidden: true,
    onActivate: vi.fn(),
    onLog: vi.fn(),
    onOpenEntry: vi.fn(),
    onSelectionChange: vi.fn(),
    onCursorChange: vi.fn(),
    onMenuAction: vi.fn(),
    cmdHistory: [] as string[],
    onCommandHistory: vi.fn(),
    onCommandHistoryDrop: vi.fn(),
    markPresets: [] as MarkPreset[],
    onSaveMarkPreset: vi.fn(),
    onDeleteMarkPreset: vi.fn(),
    onColumnWidth: vi.fn(),
    onSessionColor: vi.fn(),
    ...options,
  };
  return { ...render(<FilePanel {...props} />), props };
}

/// Последний вызов `onTabsChange` без журналов вкладок. Счётчики входов уехали в
/// этот же payload (#246 (а)), и оставь их в сравнении — каждая проверка
/// полоски стала бы зависеть от числа перерисовок панели. Сторона остаётся.
function lastTabs(mock: { mock: { calls: unknown[][] } }): ['left' | 'right', Record<string, unknown>[]] {
  const call = mock.mock.calls.at(-1) ?? [];
  const tabs = ((call[1] ?? []) as Record<string, unknown>[]).map(({ visits: _visits, ...tab }) => tab);
  return [call[0] as 'left' | 'right', tabs];
}

beforeEach(() => {
  mocks.homeDirectory.mockReset().mockResolvedValue('/tmp/home');
  mocks.parentDirectory.mockReset().mockResolvedValue('/tmp');
  mocks.listDirectory.mockReset().mockImplementation(async (_path, query) => page(query.offset));
  // Демо-режим по умолчанию: иначе проверка «отмены нет у локального запроса»
  // зависела бы от порядка тестов.
  mocks.isTauri.mockReset().mockReturnValue(false);
  mocks.cancelRemoteListing.mockReset().mockResolvedValue(true);
  // Обычных вызовов быть не должно: адрес с каталогом не отправляется за home.
  mocks.remoteHomePath.mockReset().mockImplementation(async (host: string) => `${host}:/Users/a`);
  mocks.subscribeToListingProgress.mockReset().mockResolvedValue(() => {});
  // Обход по умолчанию сразу отдаёт пакет и завершается: панель в режиме
  // результатов обязана показывать группы без ожидания живого бэкенда.
  mocks.searchDirectory.mockReset().mockImplementation(
    async (_roots: string[], _query: string, _hidden: boolean, requestId: string, onBatch: (batch: SearchBatch) => void) => {
      const hits = [hit('readme.txt', ''), hit('main.rs', 'src')];
      onBatch({ requestId, root: '/tmp/home', hits, scanned: 12, found: 2, done: false });
      onBatch({ requestId, root: '/tmp/home', hits: [], scanned: 12, found: 2, done: true });
      return { hits, scanned: 12, truncated: false, cancelled: false, skipped: 0, unreachable: [] };
    },
  );
  mocks.cancelLocalSearch.mockReset().mockResolvedValue(true);
  // Список файлов (TC 2.4): по умолчанию пусто и ноль записанных строк — тесты
  // подменяют результат, когда им важно содержимое.
  mocks.exportFileList.mockReset().mockResolvedValue(0);
  mocks.importFileList.mockReset().mockResolvedValue([]);
  // Набор вкладок (TC 2.7): по умолчанию пустой файл — тесты подменяют строки,
  // когда им важен состав загруженного набора.
  mocks.importTabSet.mockReset().mockResolvedValue([]);
  // Развёртка области «весь каталог» (#349): по умолчанию обход ничего не приносит —
  // проверки подменяют список, когда им важен состав файла набора.
  mocks.expandSelection.mockReset().mockResolvedValue([]);
  // Нативное меню оболочки: по умолчанию «закрыто без выбора» — тест на глагол
  // подставляет свой ответ явно.
  mocks.openShellContextMenu.mockReset().mockResolvedValue(null);
  mocks.openShellOpenWith.mockReset().mockResolvedValue(undefined);
  // Возврат из редактора: по умолчанию сверять нечего — ответ `null` означает
  // демо-режим, иначе проверка зависла бы на незапрошенном stat.
  mocks.refreshObject.mockReset().mockResolvedValue(null);
  // Строка панели (TC 3.7): по умолчанию команда завершается успешно и без
  // вывода — проверки подменяют ответ, когда им важно содержимое.
  // Снятие по умолчанию найдено и принято: проверки подменяют ответ, когда им
  // важно, дошёл ли запрос до оболочки.
  mocks.cancelCommandLine.mockReset().mockResolvedValue(true);
  mocks.runCommandLine.mockReset().mockResolvedValue({
    exit: 0,
    output: '',
    truncated: false,
    timedOut: false,
    cancelled: false,
    lossy: false,
    durationMs: 5,
    directory: null,
  });
  // Тесты идут на зеркале macOS, а состав меню зависит от платформы: признак
  // подменяется явно, иначе проверка «Стандартного меню ОС» зависела бы от хоста.
  mocks.currentPlatform.mockReset().mockReturnValue('windows');
});

describe('FilePanel', () => {
  it('при повторном открытии сразу показывает кэш и откладывает IPC-сверку', async () => {
    renderPanel();
    await screen.findByText('file-0');
    expect(mocks.listDirectory).toHaveBeenCalledOnce();
    mocks.listDirectory.mockClear();

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Путь' }), { key: 'Enter' });

    expect(screen.getByText('file-0')).toBeVisible();
    expect(mocks.listDirectory).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledOnce());
  });

  it('кнопка Обновить принудительно обходит кэш', async () => {
    renderPanel();
    await screen.findByText('file-0');
    mocks.listDirectory.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));

    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledOnce());
    expect(mocks.listDirectory.mock.calls[0]?.[1]).toMatchObject({ offset: 0, limit: 200 });
  });

  it('показывает прогресс удалённого обхода и снимает его по кнопке отмены', async () => {
    mocks.isTauri.mockReturnValue(true);
    // Счётчик событий держим в объекте, а не в переменной: замыкание из
    // mockImplementation присваивает поле, и TypeScript не сужает его до null.
    const sink: { handler?: (progress: ListingProgress) => void } = {};
    mocks.subscribeToListingProgress.mockImplementation(async (handler: (progress: ListingProgress) => void) => {
      sink.handler = handler;
      return () => {};
    });
    let requestId = '';
    mocks.listDirectory.mockImplementation(async (_path, _query, id: string) => {
      requestId = id;
      return new Promise<DirectoryPage>(() => {});
    });

    renderPanel({ initialPaths: ['macmini:/tmp/filer-x-check'] });
    const cancel = await screen.findByRole('button', { name: 'Отмена' });
    const chipText = () => cancel.parentElement?.textContent ?? '';
    // Id выдаёт только отменяемый удалённый запрос: по нему панель сверяет
    // прогресс и его же передаёт в cancel_remote_listing.
    expect(requestId).toBeTruthy();
    expect(mocks.listDirectory).toHaveBeenCalledWith(
      'macmini:/tmp/filer-x-check',
      expect.objectContaining({ offset: 0 }),
      requestId,
    );

    // Разряды форматуем тем же formatNumber: тонкий пробел невидим в исходнике,
    // и ожидаемая строка, переписанная вручную, ломалась бы при смене формата.
    act(() => sink.handler?.({ requestId: 'другой-запрос', path: 'macmini:/tmp/other', stage: 'metadata', scanned: 9_999, total: 10_000 }));
    expect(chipText()).toBe('ЗагрузкаОтмена');

    act(() => sink.handler?.({ requestId, path: 'macmini:/tmp/filer-x-check', stage: 'connect', scanned: 0, total: null }));
    // До прохода имён числа нет, и ноль в чипе выглядел бы как пустой каталог.
    expect(chipText()).toBe('Загрузка: подключениеОтмена');

    act(() => sink.handler?.({ requestId, path: 'macmini:/tmp/filer-x-check', stage: 'names', scanned: 5_000, total: null }));
    expect(chipText()).toContain(`Загрузка: имена ${formatNumber(5_000)}`);

    act(() => sink.handler?.({ requestId, path: 'macmini:/tmp/filer-x-check', stage: 'metadata', scanned: 4_000, total: 5_000 }));
    expect(chipText()).toContain(`Загрузка: метаданные ${formatNumber(4_000)} / ${formatNumber(5_000)}`);

    fireEvent.click(cancel);
    expect(mocks.cancelRemoteListing).toHaveBeenCalledWith(requestId);
  });

  it('отменённый листинг уходит в журнал предупреждением и не красит панель', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.listDirectory.mockRejectedValue(new Error('Удалённый листинг отменён'));
    const { props } = renderPanel({ initialPaths: ['macmini:/tmp/filer-x-check'] });

    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('листинг отменён'),
      'warning',
    ));
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('отменён'), 'error');
    expect(screen.queryByText('Удалённый листинг отменён')).toBeNull();
  });

  // Enter поднимает строку поиска от фильтра текущей папки до обхода всего
  // дерева: находки идут группами по подкаталогу, и имя остаётся главным.
  it('Enter в строке поиска запускает обход дерева и группирует находки по префиксам', async () => {
    renderPanel();
    await screen.findByText('file-0');

    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(mocks.searchDirectory).toHaveBeenCalledWith(
      // Обход запрашивается списком каталогов: у поиска их может быть несколько
      // (TC 2.5), и панель всегда отдаёт массив, даже когда корень один.
      ['/tmp/home'],
      'main',
      true,
      expect.any(String),
      expect.any(Function),
      expect.any(Function),
    );
    expect(await screen.findByText('main.rs')).toBeTruthy();
    // Точка «.» — сама папка обхода, `/src` — вложенная ветка: путь стал
    // заголовком группы вместо префикса в каждой строке.
    expect(screen.getByText('.')).toBeTruthy();
    expect(screen.getByText('/src')).toBeTruthy();
    expect(screen.getByText('уровень 1')).toBeTruthy();
    // Страница каталога скрыта: смешивать её строки с результатом нельзя.
    expect(screen.queryByText('file-0')).toBeNull();
  });

  // TC 2.5: у обхода может быть несколько точек. Одинаковый относительный
  // префикс из разных корней обязан остаться двумя группами, иначе файл одной
  // папки показывается под заголовком другой.
  it('находки из разных корней не сливаются в одну группу', async () => {
    const hits = [
      hit('note.txt', '', '/tmp/left'),
      hit('memo.txt', '', '/tmp/right'),
      hit('left.rs', 'src', '/tmp/left'),
      hit('right.rs', 'src', '/tmp/right'),
    ];
    mocks.searchDirectory.mockImplementation(
      async (_roots: string[], _query: string, _hidden: boolean, requestId: string, onBatch: (batch: SearchBatch) => void) => {
        onBatch({ requestId, root: '/tmp/left', hits, scanned: 4, found: 4, done: false });
        onBatch({ requestId, root: '/tmp/left', hits: [], scanned: 4, found: 4, done: true });
        return { hits, scanned: 4, truncated: false, cancelled: false, skipped: 0, unreachable: [] };
      },
    );
    renderPanel();
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'note' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(await screen.findByText('right.rs')).toBeTruthy();
    expect(screen.getAllByText('/src')).toHaveLength(2);
    expect(screen.getByTitle('/tmp/left/src')).toBeTruthy();
    expect(screen.getByTitle('/tmp/right/src')).toBeTruthy();
    // Верхний уровень при нескольких корнях подписывается именем своего корня:
    // две точки «.» рядом не объясняют, где какая находка.
    expect(screen.getByText('left/')).toBeTruthy();
    expect(screen.getByText('right/')).toBeTruthy();
  });

  // Недоступный корень — не «ноль находок»: без подписи пользователь винит в
  // пустом списке фильтр вместо отвалившегося диска.
  it('недоступный корень попадает в подпись результата', async () => {
    mocks.searchDirectory.mockImplementation(
      async (_roots: string[], _query: string, _hidden: boolean, requestId: string, onBatch: (batch: SearchBatch) => void) => {
        onBatch({ requestId, root: '/tmp/home', hits: [], scanned: 0, found: 0, done: true });
        return {
          hits: [],
          scanned: 0,
          truncated: false,
          cancelled: false,
          skipped: 0,
          unreachable: ['/Volumes/Отвалился', '/Volumes/И второй'],
        };
      },
    );
    renderPanel();
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'note' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const note = await screen.findByText(/каталогов недоступно: 2/);
    expect(note.textContent).toContain('/Volumes/Отвалился');
    expect(note.textContent).toContain('/Volumes/И второй');
  });

  // Диалог «Расширенный поиск» живёт в `App`, панель получает условия командой:
  // повторный запуск и чипы описывают ровно тот обход, что сейчас на экране.
  it('команда расширенного поиска обходит все каталоги и подписывает условия', async () => {
    const request: SearchRequest = {
      roots: ['/tmp/left', '/tmp/right'],
      query: '*.log',
      showHidden: false,
      filter: { ...emptySearchFilter(), kind: 'files', minSize: 2 * 1024 * 1024 * 1024 },
    };
    const panel = renderPanel();
    // Команда приходит, когда каталог уже открыт: смена пути закрывает прежний
    // результат, и запуск до загрузки не показал бы ничего.
    await screen.findByText('file-0');
    panel.rerender(<FilePanel {...panel.props} searchCommand={{ side: 'left', request, token: 7 }} />);

    await waitFor(() =>
      expect(mocks.searchDirectory).toHaveBeenCalledWith(
        ['/tmp/left', '/tmp/right'],
        '*.log',
        false,
        expect.any(String),
        expect.any(Function),
        expect.any(Function),
        request.filter,
      ),
    );
    expect(screen.getByText(/корней 2/)).toBeTruthy();
    const chips = document.querySelector('[data-filter-chips]');
    expect(chips?.textContent).toContain('только файлы');
    expect(chips?.textContent).toContain('размер ≥ 2 ГиБ');
  });

  it('«Изменить условия» возвращает в диалог тот же запрос, а не пустую форму', async () => {
    const request: SearchRequest = {
      roots: ['/tmp/home'],
      query: 'main',
      showHidden: true,
      filter: { ...emptySearchFilter(), emptyDirsOnly: true },
    };
    const onAdvancedSearch = vi.fn();
    const panel = renderPanel({ onAdvancedSearch });
    await screen.findByText('file-0');
    panel.rerender(<FilePanel {...panel.props} searchCommand={{ side: 'left', request, token: 3 }} />);
    await screen.findByText('main.rs');

    fireEvent.click(screen.getByRole('button', { name: 'Изменить условия' }));
    expect(onAdvancedSearch).toHaveBeenCalledWith(request);
  });

  // Удалённый каталог в списке корней обход не должен молча обнулять весь
  // запрос: локальные ветки идут, а пропущенная называется.
  it('удалённый каталог в запросе пропускается, а локальные обходятся', async () => {
    const request: SearchRequest = {
      roots: ['macmini:/tmp/filer-x-check', '/tmp/left'],
      query: '*.log',
      showHidden: true,
      filter: emptySearchFilter(),
    };
    const panel = renderPanel();
    await screen.findByText('file-0');
    panel.rerender(<FilePanel {...panel.props} searchCommand={{ side: 'left', request, token: 11 }} />);

    await waitFor(() =>
      expect(mocks.searchDirectory).toHaveBeenCalledWith(
        ['/tmp/left'],
        '*.log',
        true,
        expect.any(String),
        expect.any(Function),
        expect.any(Function),
      ),
    );
    expect(panel.props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('удалённый каталог пропущен в обходе'),
      'warning',
    );
  });

  it('отмена обхода сохраняет показанные находки, а Escape возвращает каталог', async () => {
    let emit: ((batch: SearchBatch) => void) | null = null;
    mocks.searchDirectory.mockImplementation(
      async (_roots: string[], _query: string, _hidden: boolean, _requestId: string, onBatch: (batch: SearchBatch) => void) => {
        emit = onBatch;
        // Обход «висит»: результат приходит пакетами, команда ещё не вернулась.
        return new Promise<never>(() => {});
      },
    );
    renderPanel();
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const cancel = await screen.findByRole('button', { name: 'Отмена' });
    const requestId = mocks.searchDirectory.mock.calls[0][3] as string;
    act(() => emit?.({ requestId, root: '/tmp/home', hits: [hit('readme.txt', '')], scanned: 4, found: 1, done: false }));
    expect(screen.getByText('readme.txt')).toBeTruthy();

    fireEvent.click(cancel);
    expect(mocks.cancelLocalSearch).toHaveBeenCalledWith(requestId);
    // Частичный список остаётся видимым: отмена — не «ничего не найдено».
    expect(screen.getByText('readme.txt')).toBeTruthy();

    fireEvent.keyDown(screen.getByRole('listbox', { name: /Результаты поиска/ }), { key: 'Escape' });
    expect(await screen.findByText('file-0')).toBeTruthy();
    expect(screen.queryByText('readme.txt')).toBeNull();
  });

  // BACKLOG #223: завершённая задача правит открытый список находок, а не оставляет
  // в нём строки на несуществующие пути.
  describe('правка результата поиска после задачи', () => {
    const request = (query: string): SearchRequest => ({
      roots: ['/tmp/home'],
      query,
      showHidden: true,
      filter: emptySearchFilter(),
    });
    const patch = (over: Partial<SearchPatch>): SearchPatch => ({
      removed: [],
      renamed: [],
      touched: [],
      incomplete: false,
      ...over,
    });
    const shownPaths = () => Array.from(
      document.querySelectorAll('[data-search-hit-path]'),
      (node) => node.getAttribute('data-search-hit-path'),
    );

    /// Обход уже показал строки: панель в этот момент не занята, и правка
    /// применяется сразу.
    const settled = async (query = '') => {
      const panel = renderPanel();
      await screen.findByText('file-0');
      panel.rerender(
        <FilePanel {...panel.props} searchCommand={{ side: 'left', request: request(query), token: 21 }} />,
      );
      await screen.findByText('main.rs');
      return panel;
    };

    it('снятый путь уходит из списка, а счётчик описывает показанное', async () => {
      const panel = await settled();
      panel.rerender(<FilePanel {...panel.props}
        searchCommand={{ side: 'left', request: request(''), token: 21 }}
        searchPatch={{ token: 1, patch: patch({ removed: ['/tmp/home/src/main.rs'], touched: ['/tmp/home/src'], incomplete: true }) }} />);
      await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/readme.txt']));
      expect(screen.getByText(/найдено 1 · просмотрено 12/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Перезапустить обход' })).toBeTruthy();
      expect(panel.props.onLog).toHaveBeenCalledWith(
        'Левая панель: список поиска уточнён после задачи — снято 1',
        'info',
      );
      expect(panel.props.onLog).toHaveBeenCalledWith(
        'Левая панель: список поиска может быть неполным — перезапустите обход',
        'warning',
      );
    });

    it('переименование меняет путь строки, не трогая группу и счётчик', async () => {
      const panel = await settled();
      panel.rerender(<FilePanel {...panel.props}
        searchCommand={{ side: 'left', request: request(''), token: 21 }}
        searchPatch={{ token: 2, patch: patch({ renamed: [{ from: '/tmp/home/readme.txt', to: '/tmp/home/README.md' }] }) }} />);
      await waitFor(() => expect(shownPaths()).toContain('/tmp/home/README.md'));
      expect(shownPaths().sort()).toEqual(['/tmp/home/README.md', '/tmp/home/src/main.rs']);
      expect(screen.getByText(/найдено 2 · просмотрено 12/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Перезапустить обход' })).toBeNull();
    });

    it('новое имя вне маски запроса уходит вместе с путём', async () => {
      const panel = await settled('readme');
      panel.rerender(<FilePanel {...panel.props}
        searchCommand={{ side: 'left', request: request('readme'), token: 21 }}
        searchPatch={{ token: 3, patch: patch({ renamed: [{ from: '/tmp/home/readme.txt', to: '/tmp/home/notes.md' }] }) }} />);
      await waitFor(() => expect(shownPaths()).not.toContain('/tmp/home/notes.md'));
      expect(shownPaths()).toEqual(['/tmp/home/src/main.rs']);
      expect(screen.getByText(/найдено 1 ·/)).toBeTruthy();
    });

    it('чужой каталог список не касается: ни правки, ни плашки', async () => {
      const panel = await settled();
      panel.rerender(<FilePanel {...panel.props}
        searchCommand={{ side: 'left', request: request(''), token: 21 }}
        searchPatch={{ token: 4, patch: patch({ touched: ['/tmp/other'], incomplete: true }) }} />);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(shownPaths().sort()).toEqual(['/tmp/home/readme.txt', '/tmp/home/src/main.rs']);
      expect(screen.queryByRole('button', { name: 'Перезапустить обход' })).toBeNull();
      expect(panel.props.onLog).not.toHaveBeenCalledWith(
        expect.stringContaining('список поиска'),
        expect.anything(),
      );
    });

    it('список из файла правится без плашки: перезапускать обход нечего', async () => {
      mocks.importFileList.mockResolvedValue([
        { ...entry('note.txt'), path: '/tmp/other/note.txt' },
        { ...entry('log.txt'), path: '/tmp/other/log.txt' },
      ]);
      const panel = renderPanel();
      await screen.findByText('file-0');
      fireEvent.click(screen.getByRole('button', { name: 'Список файлов' }));
      fireEvent.click(screen.getByRole('button', { name: 'Загрузить список' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Файл со списком путей' }), {
        target: { value: '/tmp/home/find-list.txt' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Загрузить' }));
      await screen.findByRole('listbox', { name: 'Список файлов из /tmp/home/find-list.txt' });
      panel.rerender(<FilePanel {...panel.props}
        searchPatch={{ token: 7, patch: patch({ removed: ['/tmp/other/note.txt'], touched: ['/tmp/other'], incomplete: true }) }} />);
      await waitFor(() => expect(shownPaths()).toEqual(['/tmp/other/log.txt']));
      expect(screen.queryByRole('button', { name: 'Перезапустить обход' })).toBeNull();
      expect(panel.props.onLog).not.toHaveBeenCalledWith(
        expect.stringContaining('может быть неполным'),
        expect.anything(),
      );
    });

    it('правка ждёт конца обхода и применяется после', async () => {
      let emit: ((batch: SearchBatch) => void) | null = null;
      let finish: (() => void) | null = null;
      mocks.searchDirectory.mockImplementation(
        async (_roots: string[], _query: string, _hidden: boolean, _requestId: string, onBatch: (batch: SearchBatch) => void) => {
          emit = onBatch;
          // Обход «висит» до явного разрешения: панель обязана отличать его от готового списка.
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
          return { hits: [], scanned: 9, truncated: false, cancelled: false, skipped: 0, unreachable: [] };
        },
      );
      const panel = renderPanel();
      await screen.findByText('file-0');
      panel.rerender(<FilePanel {...panel.props} searchCommand={{ side: 'left', request: request(''), token: 31 }} />);
      const requestId = mocks.searchDirectory.mock.calls[0][3] as string;
      act(() => emit?.({
        requestId,
        root: '/tmp/home',
        hits: [hit('readme.txt', ''), hit('main.rs', 'src')],
        scanned: 9,
        found: 2,
        done: false,
      }));
      panel.rerender(<FilePanel {...panel.props}
        searchCommand={{ side: 'left', request: request(''), token: 31 }}
        searchPatch={{ token: 5, patch: patch({ removed: ['/tmp/home/src/main.rs'] }) }} />);
      // Пока обход идёт, список не правим: его пакеты придут по свежему снимку диска.
      expect(shownPaths()).toContain('/tmp/home/src/main.rs');
      act(() => finish?.());
      await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/readme.txt']));
    });

    it('«Перезапустить обход» повторяет запрос теми же условиями и снимает плашку', async () => {
      const panel = await settled();
      panel.rerender(<FilePanel {...panel.props}
        searchCommand={{ side: 'left', request: request(''), token: 21 }}
        searchPatch={{ token: 6, patch: patch({ removed: ['/tmp/home/src/main.rs'], touched: ['/tmp/home/src'], incomplete: true }) }} />);
      const button = await screen.findByRole('button', { name: 'Перезапустить обход' });
      fireEvent.click(button);
      await waitFor(() => expect(mocks.searchDirectory).toHaveBeenCalledTimes(2));
      expect(mocks.searchDirectory).toHaveBeenLastCalledWith(
        ['/tmp/home'],
        '',
        true,
        expect.any(String),
        expect.any(Function),
        expect.any(Function),
      );
      await screen.findByText('main.rs');
      expect(screen.queryByRole('button', { name: 'Перезапустить обход' })).toBeNull();
    });
  });

  it('выделение в результатах поиска становится зеркалом операций панели', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('main.rs');

    const list = screen.getByRole('listbox', { name: /Результаты поиска/ });
    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/readme.txt"]')!);
    await waitFor(() =>
      expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual(['/tmp/home/readme.txt']),
    );

    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/src/main.rs"]')!, { ctrlKey: true });
    expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual([
      '/tmp/home/readme.txt',
      '/tmp/home/src/main.rs',
    ]);
    expect(screen.getByText('выделено 2')).toBeTruthy();

    // `Shift`+клик от якоря (`main.rs`) тянет диапазон вверх по порядку списка.
    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/readme.txt"]')!, { shiftKey: true });
    expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual([
      '/tmp/home/readme.txt',
      '/tmp/home/src/main.rs',
    ]);

    // Закрыли результаты — зеркало возвращается к выделению каталога.
    fireEvent.keyDown(list, { key: 'Escape' });
    await waitFor(() => expect(lastSelection(props.onSelectionChange)).toHaveLength(0));
  });

  it('`Ctrl`+`A` и `Insert` выделяют строки результатов, а не спрятанный каталог', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('main.rs');

    const list = screen.getByRole('listbox', { name: /Результаты поиска/ });
    fireEvent.keyDown(list, { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual([
        '/tmp/home/readme.txt',
        '/tmp/home/src/main.rs',
      ]),
    );

    // `Insert` переключает строку под курсором, а курсор после `Ctrl`+`A` уехал на
    // последнюю выделенную строку — снимается именно `main.rs`.
    fireEvent.keyDown(list, { key: 'Insert' });
    await waitFor(() =>
      expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual(['/tmp/home/readme.txt']),
    );
    // Счётчик в шапке и в нижней строке панели обязан совпадать со списком.
    expect(screen.getByText('выделено 1')).toBeTruthy();
    expect(
      screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent === '1 / 2'),
    ).toBeTruthy();
  });

  // TC 2.4: находки уезжают в соседнюю панель тем же внутренним перетаскиванием,
  // что и строки каталога, — отдельного контракта для списка результатов нет.
  it('перетаскивание строки находок тянет всё выделение списка', async () => {
    renderPanel();
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('main.rs');

    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/readme.txt"]')!);
    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/src/main.rs"]')!, { ctrlKey: true });

    const stored: Record<string, string> = {};
    const dataTransfer = {
      setData: vi.fn((type: string, value: string) => { stored[type] = value; }),
      getData: vi.fn((type: string) => stored[type] ?? ''),
      effectAllowed: 'copyMove',
      dropEffect: 'copy',
    };
    fireEvent.dragStart(document.querySelector('[data-search-hit-path="/tmp/home/src/main.rs"]')!, { dataTransfer });

    const payload = JSON.parse(stored['application/x-filer-paths']) as {
      sourceSide: string;
      entries: { path: string; isDir: boolean }[];
    };
    expect(payload.sourceSide).toBe('left');
    expect(payload.entries.map((item) => item.path)).toEqual(['/tmp/home/readme.txt', '/tmp/home/src/main.rs']);
    // Запасной формат для чужих обработчиков: обычные пути построчно.
    expect(stored['text/plain']).toBe('/tmp/home/readme.txt\n/tmp/home/src/main.rs');
  });

  it('панель со списком находок не принимает перетаскивание вместо скрытого каталога', async () => {
    const onTransferEntries = vi.fn();
    const { props } = renderPanel({ onTransferEntries });
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('main.rs');

    const dataTransfer = {
      setData: vi.fn(),
      getData: vi.fn(() => JSON.stringify({ sourceSide: 'right', entries: [entry('foreign.txt')] })),
      effectAllowed: 'copyMove',
      dropEffect: 'copy',
    };
    fireEvent.drop(screen.getByRole('region', { name: 'Левая панель' }), { dataTransfer });

    expect(onTransferEntries).not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('результаты поиска'), 'warning');
  });

  // TC 2.4 «поиск в результатах»: вторая маска не читает диск, а сжимает список.
  it('строка запроса после обхода сужает список и снимает выделение с невидимых строк', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('main.rs');

    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/readme.txt"]')!);
    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/src/main.rs"]')!, { ctrlKey: true });
    await waitFor(() => expect(lastSelection(props.onSelectionChange)).toHaveLength(2));
    const list = screen.getByRole('listbox', { name: /Результаты поиска/ });
    expect(list).toBeTruthy();

    // Та же маска, что уже применил обход, ничего не убирает: список полный.
    fireEvent.change(input, { target: { value: 'main.rs' } });
    expect(await screen.findByText('main.rs')).toBeTruthy();
    expect(screen.queryByText('readme.txt')).toBeNull();
    expect(screen.getByText('в списке 1 из 2')).toBeTruthy();
    // Строка под фильтр не должна остаться целью операций.
    await waitFor(() =>
      expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual([
        '/tmp/home/src/main.rs',
      ]),
    );
    // `Ctrl`+`A` берёт видимую часть, а не весь результат обхода.
    fireEvent.keyDown(list, { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual([
        '/tmp/home/src/main.rs',
      ]),
    );
  });

  it('сохраняет выделение находок списком в файл (TC 2.4 `SAVELIST`)', async () => {
    mocks.exportFileList.mockResolvedValue(2);
    renderPanel();
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('main.rs');
    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/readme.txt"]')!);
    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/src/main.rs"]')!, { ctrlKey: true });

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить список' }));
    const field = await screen.findByRole('textbox', { name: 'Файл для списка' });
    // Предложение пути — каталог обхода: относительный путь иначе уехал бы в
    // рабочую папку процесса, а не туда, где пользователь искал.
    expect((field as HTMLInputElement).value).toBe('/tmp/home/find-list.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Записать' }));

    await waitFor(() =>
      expect(mocks.exportFileList).toHaveBeenCalledWith('/tmp/home/find-list.txt', [
        '/tmp/home/readme.txt',
        '/tmp/home/src/main.rs',
      ]),
    );
  });

  it('кнопка «Список файлов» открывает загрузку без предварительного поиска (TC 2.4 `LOADLIST`)', async () => {
    mocks.importFileList.mockResolvedValue([
      { ...entry('note.txt'), path: '/tmp/other/note.txt' },
      { ...entry('gone.txt'), path: '/tmp/other/gone.txt', unavailable: true },
      { ...entry('remote.bin'), path: 'macmini:/srv/remote.bin' },
    ]);
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.click(screen.getByRole('button', { name: 'Список файлов' }));
    expect(screen.getByText('Задайте путь текстовому файлу: по одному пути на строку')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить список' }));
    const field = screen.getByRole('textbox', { name: 'Файл со списком путей' });
    fireEvent.change(field, { target: { value: '/tmp/home/find-list.txt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить' }));

    const list = await screen.findByRole('listbox', { name: 'Список файлов из /tmp/home/find-list.txt' });
    expect(list).toBeTruthy();
    expect(screen.getByText('note.txt')).toBeTruthy();
    expect(screen.getByText('gone.txt')).toBeTruthy();
    // Удалённая строка в локальную панель не попадает — и это сказано в шапке.
    expect(screen.queryByText('remote.bin')).toBeNull();
    expect(screen.getByText('строк 2')).toBeTruthy();
    expect(screen.getByText(/удалённых строк пропущено: 1/)).toBeTruthy();
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('Список загружен: /tmp/home/find-list.txt'),
        'success',
      ),
    );

    // Зеркало отдаёт пути загруженного списка, поэтому команды панели работают по нему.
    fireEvent.keyDown(list, { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual([
        '/tmp/other/note.txt',
        '/tmp/other/gone.txt',
      ]),
    );
  });

  it('на SSH-панели Enter не запускает обход, а называет границу', async () => {
    const { props } = renderPanel({ initialPaths: ['macmini:/tmp/filer-x-check'] });
    await screen.findByText('file-0');

    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(mocks.searchDirectory).not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('рекурсивный поиск по SSH ещё не подключён'),
      'info',
    );
  });

  // `macmini:` — вход по одному хосту. Панель обязана перейти на настоящий
  // домашний путь: с пустой частью пути «Наверх» отсутствует, а вкладка и
  // закладка описывают способ подключения вместо каталога.
  it('заход по одному хосту раскрывает домашний каталог в адресной строке', async () => {
    mocks.isTauri.mockReturnValue(true);
    const { props } = renderPanel();
    await screen.findByText('file-0');
    mocks.remoteHomePath.mockResolvedValue('macmini:/Users/a');
    mocks.parentDirectory.mockResolvedValue('macmini:/Users');

    const pathInput = screen.getByRole('textbox', { name: 'Путь' });
    fireEvent.change(pathInput, { target: { value: 'macmini:' } });
    fireEvent.keyDown(pathInput, { key: 'Enter' });

    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('macmini:/Users/a'));
    expect(mocks.remoteHomePath).toHaveBeenCalledWith('macmini');
    expect(mocks.listDirectory).toHaveBeenCalledWith('macmini:/Users/a', expect.anything(), expect.any(String));
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('не определён'), 'warning');
  });

  // Отказ `remote_home` — не причина терять вход: листинг `macmini:` верен и без
  // отдельного `pwd`, поэтому идём по набранному адресу и честно предупреждаем.
  it('без домашнего каталога входит в host: и пишет предупреждение вместо ошибки', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.remoteHomePath.mockRejectedValue(new Error('SSH macmini: соединение не установлено'));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    const pathInput = screen.getByRole('textbox', { name: 'Путь' });
    fireEvent.change(pathInput, { target: { value: 'macmini:' } });
    fireEvent.keyDown(pathInput, { key: 'Enter' });

    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledWith('macmini:', expect.anything(), expect.any(String)));
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('домашний каталог macmini не определён'),
      'warning',
    );
    expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('macmini:');
    expect(screen.queryByText('SSH macmini: соединение не установлено')).toBeNull();
  });

  it('локальный листинг не предлагает отмену и идёт без id', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.listDirectory.mockImplementation(() => new Promise<DirectoryPage>(() => {}));

    renderPanel();
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalled());

    expect(mocks.listDirectory.mock.calls[0]?.[2]).toBe('');
    expect(screen.queryByRole('button', { name: 'Отмена' })).toBeNull();
  });

  it('переходит на следующую страницу большим каталогом через backend offset', async () => {
    renderPanel();
    await screen.findByText('file-0');

    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));

    await screen.findByText('file-200');
    expect(mocks.listDirectory).toHaveBeenLastCalledWith('/tmp/home', expect.objectContaining({ offset: 200 }), '');
  });

  it('без фильтра позиция и размер остаются по каталогу со смещением страницы', async () => {
    mocks.listDirectory.mockImplementation(async (_path, query) => {
      const offset = query.offset ?? 0;
      return {
        ...page(offset, 401),
        entries: [entry(`file-${offset}`), entry(`file-${offset + 1}`)],
      };
    });
    renderPanel();
    await screen.findByText('file-0');

    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
    await screen.findByText('file-201');

    // Со скрытием строк пара сжимается до показанного набора, без него — держит
    // глобальную позицию и размер каталога (#254 (в)).
    expect(screen.getByRole('option', { name: /file-200/ })).toHaveAttribute('aria-posinset', '201');
    expect(screen.getByRole('option', { name: /file-200/ })).toHaveAttribute('aria-setsize', '401');
    expect(screen.getByRole('option', { name: /file-201/ })).toHaveAttribute('aria-posinset', '202');
  });

  it('Ctrl+A создаёт backend-скоуп всего каталога, а не только страницы', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });

    expect(screen.getByRole('option')).toHaveAttribute('aria-selected', 'true');
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('весь каталог'), 'info');
    expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      scope: { query: '', showHidden: true, total: 401 },
    }));

    fireEvent.click(screen.getByRole('option'));
    expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      scope: undefined,
    }));
  });

  it('после перезагрузки страницы убирает исчезнувшие пути из выделения', async () => {
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      ...page(query.offset, 401),
      entries: [entry('file-0'), entry('gone.txt')],
    }));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.click(screen.getByRole('option', { name: /gone\.txt/ }));
    await waitFor(() => expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      entries: [expect.objectContaining({ name: 'gone.txt' })],
    })));

    // Объект удалили вне панели: после «Обновить» он обязан выйти и из
    // выделения, и из кэша выбранных записей, иначе попадёт в следующую задачу.
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      ...page(query.offset, 400),
      entries: [entry('file-0')],
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));

    await waitFor(() => expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      entries: [],
    })));
    expect(screen.queryByRole('option', { name: /gone\.txt/ })).toBeNull();
  });

  it('быстрый переход по буквам двигает курсор к следующему совпадению', async () => {
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      offset: query.offset,
      limit: 200,
      total: 4,
      entries: [entry('apple.txt'), entry('banana.txt'), entry('cherry.txt'), entry('avocado.txt')],
    }));
    renderPanel();
    await screen.findByText('apple.txt');

    const listbox = screen.getByRole('listbox');
    // «b» — к первому имени на b от текущей позиции.
    fireEvent.keyDown(listbox, { key: 'b' });
    expect(screen.getByRole('option', { name: /banana/ })).toHaveAttribute('aria-selected', 'true');
    // «c»+«h» = «ch» — cherry.txt; расширение префикса сужает переход.
    fireEvent.keyDown(listbox, { key: 'c' });
    fireEvent.keyDown(listbox, { key: 'h' });
    expect(screen.getByRole('option', { name: /cherry/ })).toHaveAttribute('aria-selected', 'true');
    // «a»: «cha» не совпадает → откат на одиночную «a» и поиск по кругу → avocado.txt.
    fireEvent.keyDown(listbox, { key: 'a' });
    expect(screen.getByRole('option', { name: /avocado/ })).toHaveAttribute('aria-selected', 'true');
    // Буква без совпадения буфер сбрасывает и курсор не двигает.
    fireEvent.keyDown(listbox, { key: 'z' });
    expect(screen.getByRole('option', { name: /avocado/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('Insert отмечает объект и спускает курсор, повтор снимает отметку', async () => {
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      offset: query.offset,
      limit: 200,
      total: 3,
      entries: [entry('apple.txt'), entry('banana.txt'), entry('cherry.txt')],
    }));
    const { props } = renderPanel();
    await screen.findByText('apple.txt');

    const listbox = screen.getByRole('listbox');
    fireEvent.keyDown(listbox, { key: 'Insert' });
    expect(screen.getByRole('option', { name: /apple/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: /banana/ })).toHaveAttribute('data-cursor', 'true');

    // Отметки накапливаются: курсор уходит вниз, отмеченное остаётся.
    fireEvent.keyDown(listbox, { key: 'Insert' });
    fireEvent.keyDown(listbox, { key: 'Insert' });
    for (const name of ['apple', 'banana', 'cherry']) {
      expect(screen.getByRole('option', { name: new RegExp(name) })).toHaveAttribute('aria-selected', 'true');
    }
    // Спуск за конец списка курсор не уводит: третья строка остаётся последней.
    expect(screen.getByRole('option', { name: /cherry/ })).toHaveAttribute('data-cursor', 'true');
    await waitFor(() => expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      entries: expect.arrayContaining([
        expect.objectContaining({ name: 'apple.txt' }),
        expect.objectContaining({ name: 'banana.txt' }),
        expect.objectContaining({ name: 'cherry.txt' }),
      ]),
    })));

    // Повтор на отмеченной строке снимает отметку и курсор оставляет на месте.
    fireEvent.keyDown(listbox, { key: 'Insert' });
    expect(screen.getByRole('option', { name: /cherry/ })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('option', { name: /cherry/ })).toHaveAttribute('data-cursor', 'true');
  });

  /// Клик оставляет в выделении ровно курсорную строку. Отличить её от отметки,
  /// поставленной Insert, можно только по размеру выделения: без этого первый
  /// Insert после клика снимал отметку, и выделение схлопывалось до нуля (#209).
  it('Insert после клика сохраняет отметку и начинает набор выделения', async () => {
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      offset: query.offset,
      limit: 200,
      total: 3,
      entries: [entry('apple.txt'), entry('banana.txt'), entry('cherry.txt')],
    }));
    const { props } = renderPanel();
    await screen.findByText('apple.txt');

    const listbox = screen.getByRole('listbox');
    fireEvent.click(screen.getByRole('option', { name: /apple/ }));
    fireEvent.keyDown(listbox, { key: 'Insert' });

    expect(screen.getByRole('option', { name: /apple/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: /banana/ })).toHaveAttribute('data-cursor', 'true');

    fireEvent.keyDown(listbox, { key: 'Insert' });
    await waitFor(() => expect(lastSelection(props.onSelectionChange).map((item) => item.name))
      .toEqual(['apple.txt', 'banana.txt']));
  });

  it('строка состояния показывает набранное для быстрого поиска', async () => {
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      offset: query.offset,
      limit: 200,
      total: 3,
      entries: [entry('apple.txt'), entry('banana.txt'), entry('bandana.txt')],
    }));
    renderPanel();
    await screen.findByText('apple.txt');

    const listbox = screen.getByRole('listbox');
    fireEvent.keyDown(listbox, { key: 'b' });
    fireEvent.keyDown(listbox, { key: 'a' });

    // Буфер показан дословно, вместе с целью и числом совпадений.
    const strip = document.querySelector('[data-quick-search]');
    expect(strip).not.toBeNull();
    expect(strip!.getAttribute('data-quick-search')).toBe('ba');
    expect(strip).toHaveTextContent('banana.txt');
    expect(strip).toHaveTextContent('совпадений 2');
    // Индикатор — отдельная строка: счётчик выделения под ним не пропадает.
    expect(screen.getByText(/Выделено/)).toBeInTheDocument();

    // Escape буфер сбрасывает — строка уходит.
    fireEvent.keyDown(listbox, { key: 'Escape' });
    expect(document.querySelector('[data-quick-search]')).toBeNull();
  });

  it('обновляет счётчик backend-скоупа при фоновой сверке', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      scope: { query: '', showHidden: true, total: 401 },
    })));

    mocks.listDirectory.mockImplementation(async (_path, query) => page(query.offset, 250));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));

    await waitFor(() => expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      scope: { query: '', showHidden: true, total: 250 },
    })));
  });

  it('переходит назад и вперёд по истории активной вкладки', async () => {
    mocks.listDirectory.mockImplementation(async (path) => ({ ...page(0, 1), entries: [entry(path.split('/').at(-1) || 'home')] }));
    renderPanel();
    const pathInput = screen.getByRole('textbox', { name: 'Путь' });
    // Ждём загрузки домашнего каталога по строке списка: имя `home` теперь
    // встречается и в крошках пути, точечный запрос по тексту стал бы неоднозначным.
    await screen.findByRole('option');
    expect(screen.getByRole('button', { name: 'Назад' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Вперёд' })).toBeDisabled();

    fireEvent.focus(pathInput);
    fireEvent.change(pathInput, { target: { value: '/tmp/a' } });
    await waitFor(() => expect(pathInput).toHaveValue('/tmp/a'));
    fireEvent.keyDown(pathInput, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('option')).toHaveTextContent('a'));
    const nextInput = screen.getByRole('textbox', { name: 'Путь' });
    fireEvent.change(nextInput, { target: { value: '/tmp/b' } });
    await waitFor(() => expect(nextInput).toHaveValue('/tmp/b'));
    fireEvent.keyDown(nextInput, { key: 'Enter' });
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenLastCalledWith('/tmp/b', expect.objectContaining({ offset: 0 }), ''));
    await waitFor(() => expect(screen.getByRole('option')).toHaveTextContent('b'));

    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    await waitFor(() => expect(screen.getByRole('option')).toHaveTextContent('a'));
    expect(nextInput).toHaveValue('/tmp/a');
    fireEvent.click(screen.getByRole('button', { name: 'Вперёд' }));
    await waitFor(() => expect(screen.getByRole('option')).toHaveTextContent('b'));
    expect(nextInput).toHaveValue('/tmp/b');
  });

  it('восстанавливает сохранённые вкладки и активную вкладку', async () => {
    const onTabsChange = vi.fn();
    renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 1, onTabsChange });

    await screen.findByRole('button', { name: 'b' });
    expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('/tmp/b');
    await waitFor(() => expect(lastTabs(onTabsChange)).toEqual(['left', [
      { path: '/tmp/a', active: false },
      { path: '/tmp/b', active: true },
    ]]));
  });

  describe('состояние на вкладку (TC 2.7)', () => {
    // Каталог отдаёт строки с учётом присланной сортировки и фильтра: иначе
    // проверка «вернулись ли настройки» свелась бы к чтению состояния панели
    // вместо настоящего запроса списка.
    const dirs: Record<string, string[]> = {
      '/tmp/a': ['a-1.log', 'a-2.txt', 'a-3.log', 'a-4.txt'],
      '/tmp/b': ['b-1.txt', 'b-2.txt'],
      // Две страницы по 200 записей: на них проверяется возврат на свою
      // страницу, а не на начало каталога.
      '/tmp/c': Array.from({ length: 260 }, (_, i) => `c-${String(i).padStart(3, '0')}.txt`),
    };
    const rowOf = (path: string, name: string): FileEntry => ({
      name,
      path: `${path}/${name}`,
      isDir: false,
      size: name.endsWith('.log') ? 5 : 1,
      modified: name.endsWith('.log') ? 200 : 100,
      readOnly: false,
      hidden: false,
      extension: name.slice(name.lastIndexOf('.') + 1),
      unavailable: false,
    });
    const listing = async (
      path: string,
      query: { offset?: number; sort?: string; direction?: string; query?: string },
    ) => {
      const mask = query.query ?? '';
      let names = (dirs[path] ?? []).slice();
      if (mask) {
        const re = new RegExp(`^${mask.replace(/\./g, '\\.').replace(/\*/g, '.*')}$`);
        names = names.filter((name) => re.test(name));
      }
      if (query.sort === 'size') {
        // `size` у строки списка бывает null (каталог на SSH): сравнение
        // считаем от нуля, порядок при этом остаётся детерминированным.
        const size = (name: string) => rowOf(path, name).size ?? 0;
        names.sort((x, y) => size(x) - size(y));
      }
      if (query.direction === 'desc') names.reverse();
      const offset = query.offset ?? 0;
      return {
        entries: names.slice(offset, offset + 200).map((name) => rowOf(path, name)),
        total: names.length,
        offset,
        limit: 200,
      };
    };

    const row = (path: string) => document.querySelector<HTMLElement>(`[data-entry-path="${path}"]`);
    const filterInput = () => screen.getByRole('textbox', { name: 'Поиск в панели' });
    const cursorPath = () => document.querySelector('[data-cursor]')?.getAttribute('data-entry-path') ?? null;
    const lastPayload = () => (props.onSelectionChange.mock.calls.at(-1)?.[1] ?? {}) as {
      entries?: FileEntry[];
      scope?: { query: string; showHidden: boolean; total: number } | null;
    };
    let props: ReturnType<typeof renderPanel>['props'];

    it('возврат на вкладку приносит её фильтр, сортировку, выделение и курсор', async () => {
      mocks.listDirectory.mockImplementation(listing);
      props = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0 }).props;
      await screen.findByText('a-1.log');

      fireEvent.change(filterInput(), { target: { value: '*.log' } });
      await screen.findByText('a-3.log');
      // Первый клик по новому столбцу — по возрастанию (правило панели),
      // убывание получается вторым кликом.
      fireEvent.click(screen.getByRole('button', { name: /^Размер/ }));
      fireEvent.click(screen.getByRole('button', { name: /^Размер/ }));
      await waitFor(() => expect(mocks.listDirectory).toHaveBeenLastCalledWith(
        '/tmp/a',
        expect.objectContaining({ sort: 'size', direction: 'desc', query: '*.log' }),
        expect.any(String),
      ));
      // Курсор оставляем на строке с индексом 1 (страница отсортирована по
      // убыванию размера, оба `.log` равны → [a-3, a-1]): на b курсор будет на
      // нулевом, и возврат отличит восстановление по пути от совпавшего номера.
      fireEvent.click(row('/tmp/a/a-3.log')!, { ctrlKey: true });
      fireEvent.click(row('/tmp/a/a-1.log')!, { ctrlKey: true });
      await waitFor(() => expect(cursorPath()).toBe('/tmp/a/a-1.log'));
      await waitFor(() => expect(lastPayload().entries?.map((entry) => entry.name).sort())
        .toEqual(['a-1.log', 'a-3.log']));

      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await screen.findByText('b-1.txt');
      // У вкладки b своей истории нет: пустой фильтр и пустое выделение, а не
      // чужие отметки. Сортировка наследована от панели, маска — нет: фильтр
      // прячет строки, и чужая маска в незнакомой вкладке выглядела бы пустым
      // каталогом без причины.
      expect(filterInput()).toHaveValue('');
      expect(lastPayload().entries).toEqual([]);
      expect(mocks.listDirectory).toHaveBeenLastCalledWith(
        '/tmp/b',
        expect.objectContaining({ query: '', sort: 'size', direction: 'desc' }),
        expect.any(String),
      );
      // Курсор на b ставим на нулевую строку: на a сохранён индекс 1.
      fireEvent.click(row('/tmp/b/b-1.txt')!);
      await waitFor(() => expect(cursorPath()).toBe('/tmp/b/b-1.txt'));

      fireEvent.click(screen.getByRole('button', { name: 'a' }));
      await screen.findByText('a-1.log');
      expect(filterInput()).toHaveValue('*.log');
      expect(lastPayload().entries?.map((entry) => entry.name).sort()).toEqual(['a-1.log', 'a-3.log']);
      // Страница взята из кэша вкладки, поэтому запрос появляется только на
      // фоновой сверке — и он обязан нести восстановленные настройки. Локальной
      // сверке id не нужен: отменять нечего, список читается на месте.
      await waitFor(() => expect(mocks.listDirectory).toHaveBeenLastCalledWith(
        '/tmp/a',
        expect.objectContaining({ sort: 'size', direction: 'desc', query: '*.log' }),
        '',
      ));
      // Курсор — по пути: на a он сохранён под индексом 1, а на b стоял на 0.
      expect(cursorPath()).toBe('/tmp/a/a-1.log');
    });

    it('возврат на вкладку остаётся на её странице', async () => {
      mocks.listDirectory.mockImplementation(listing);
      props = renderPanel({ initialPaths: ['/tmp/a', '/tmp/c'], initialActiveIndex: 0 }).props;
      await screen.findByText('a-1.log');

      fireEvent.click(screen.getByRole('button', { name: 'c' }));
      await screen.findByText('c-000.txt');
      fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
      await screen.findByText('c-200.txt');
      // Курсор уводим на индекс 3: на вкладке a он окажется под другим индексом,
      // и возврат обязан восстановить строку по пути, а не по номеру.
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
      await waitFor(() => expect(cursorPath()).toBe('/tmp/c/c-203.txt'));

      fireEvent.click(screen.getByRole('button', { name: 'a' }));
      await screen.findByText('a-1.log');
      // Курсор на a — нулевой строкой: возврат на c обязан поднять индекс 3, а не
      // оставить номер строки чужой вкладки.
      fireEvent.click(row('/tmp/a/a-1.log')!);
      await waitFor(() => expect(cursorPath()).toBe('/tmp/a/a-1.log'));
      fireEvent.click(screen.getByRole('button', { name: 'c' }));
      // Смещение страницы — часть состояния вкладки: без него возврат показал бы
      // начало каталога, хотя пользователь был на второй странице.
      await screen.findByText('c-203.txt');
      expect(cursorPath()).toBe('/tmp/c/c-203.txt');
      await waitFor(() => expect(mocks.listDirectory).toHaveBeenLastCalledWith(
        '/tmp/c',
        expect.objectContaining({ offset: 200 }),
        '',
      ));
    });

    it('«выделен весь каталог» переживает уход с вкладки и возврат', async () => {
      mocks.listDirectory.mockImplementation(listing);
      props = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0 }).props;
      await screen.findByText('a-1.log');

      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
      await waitFor(() => expect(lastPayload().scope).toMatchObject({ total: 4 }));

      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await screen.findByText('b-1.txt');
      expect(lastPayload().scope ?? null).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'a' }));
      await waitFor(() => expect(lastPayload().entries?.length).toBe(4));
      // Без пропуска эффекта сброса счётчик обнулился бы на том же рендере, и
      // операция пошла бы по четырём видимым строкам вместо всего каталога.
      expect(lastPayload().scope).toMatchObject({ total: 4, query: '' });
    });

    it('«выделен весь каталог» под своим фильтром переживает возврат', async () => {
      mocks.listDirectory.mockImplementation(listing);
      props = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0 }).props;
      await screen.findByText('a-1.log');

      fireEvent.change(filterInput(), { target: { value: '*.log' } });
      await screen.findByText('a-3.log');
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
      await waitFor(() => expect(lastPayload().scope).toMatchObject({ total: 2, query: '*.log' }));

      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await screen.findByText('b-1.txt');
      await waitFor(() => expect(lastPayload().scope ?? null).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: 'a' }));
      await waitFor(() => expect(lastPayload().entries?.length).toBe(2));
      // Возврат меняет строку фильтра ('' → '*.log'), и обычный эффект сброса
      // скоупа сработал бы на этом же рендере: операция ушла бы по двум
      // видимым строкам вместо «весь каталог под этим фильтром».
      expect(lastPayload().scope).toMatchObject({ total: 2, query: '*.log' });
    });

    it('новый фильтр после возврата всё же снимает «выделен весь каталог»', async () => {
      mocks.listDirectory.mockImplementation(listing);
      props = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0 }).props;
      await screen.findByText('a-1.log');

      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
      await waitFor(() => expect(lastPayload().scope).toMatchObject({ total: 4 }));
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await screen.findByText('b-1.txt');
      fireEvent.click(screen.getByRole('button', { name: 'a' }));
      await waitFor(() => expect(lastPayload().scope).toMatchObject({ total: 4 }));

      fireEvent.change(filterInput(), { target: { value: '*.log' } });
      await waitFor(() => expect(lastPayload().scope ?? null).toBeNull());
    });

    it('новая вкладка наследует вид, но начинает без выделения', async () => {
      mocks.listDirectory.mockImplementation(listing);
      props = renderPanel({ initialPaths: ['/tmp/a'], initialActiveIndex: 0 }).props;
      await screen.findByText('a-1.log');

      fireEvent.change(filterInput(), { target: { value: '*.log' } });
      await screen.findByText('a-3.log');
      fireEvent.click(row('/tmp/a/a-1.log')!, { ctrlKey: true });
      await waitFor(() => expect(lastPayload().entries?.map((entry) => entry.name)).toEqual(['a-1.log']));

      fireEvent.click(screen.getByRole('button', { name: 'Новая вкладка' }));
      // Донорский `Ctrl+T`: та же папка во второй вкладке, имя с суффиксом.
      await waitFor(() => expect(screen.getByRole('button', { name: 'a (2)' })).toBeTruthy());
      expect(filterInput()).toHaveValue('*.log');
      expect(lastPayload().entries).toEqual([]);
      expect(lastPayload().scope ?? null).toBeNull();
    });

    it('закрытие активной вкладки не переносит её выделение в соседнюю', async () => {
      mocks.listDirectory.mockImplementation(listing);
      props = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0 }).props;
      await screen.findByText('a-1.log');

      fireEvent.click(row('/tmp/a/a-2.txt')!, { ctrlKey: true });
      await waitFor(() => expect(lastPayload().entries?.map((entry) => entry.name)).toEqual(['a-2.txt']));

      fireEvent.click(screen.getByRole('button', { name: 'Закрыть вкладку a' }));
      await screen.findByText('b-1.txt');
      await waitFor(() => expect(lastPayload().entries).toEqual([]));
      expect(cursorPath()).toBe('/tmp/b/b-1.txt');
    });

    it('фоновая сверка оставляет курсор на том же объекте', async () => {
      mocks.listDirectory.mockImplementation(listing);
      dirs['/tmp/ins'] = ['x-1.txt', 'x-2.txt', 'x-3.txt'];
      props = renderPanel({ initialPaths: ['/tmp/ins', '/tmp/b'], initialActiveIndex: 0 }).props;
      await screen.findByText('x-2.txt');

      fireEvent.click(row('/tmp/ins/x-2.txt')!);
      await waitFor(() => expect(cursorPath()).toBe('/tmp/ins/x-2.txt'));
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await screen.findByText('b-1.txt');
      fireEvent.click(screen.getByRole('button', { name: 'ins' }));
      await waitFor(() => expect(cursorPath()).toBe('/tmp/ins/x-2.txt'));
      // Строка появляется между возвратом на вкладку (кэш отдаёт прежний
      // список) и фоновой сверкой через `DIRECTORY_REVALIDATE_DELAY`: прежний
      // индекс теперь смотрит на соседа сверху.
      dirs['/tmp/ins'].unshift('x-0.txt');

      await screen.findByText('x-0.txt');
      await waitFor(() => expect(cursorPath()).toBe('/tmp/ins/x-2.txt'));
    });

    it('исчезнувший объект под курсором не сбрасывает список в начало', async () => {
      mocks.listDirectory.mockImplementation(listing);
      dirs['/tmp/gone'] = ['g-1.txt', 'g-2.txt', 'g-3.txt'];
      props = renderPanel({ initialPaths: ['/tmp/gone', '/tmp/b'], initialActiveIndex: 0 }).props;
      await screen.findByText('g-2.txt');

      fireEvent.click(row('/tmp/gone/g-2.txt')!);
      await waitFor(() => expect(cursorPath()).toBe('/tmp/gone/g-2.txt'));
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await screen.findByText('b-1.txt');
      fireEvent.click(screen.getByRole('button', { name: 'gone' }));
      await waitFor(() => expect(cursorPath()).toBe('/tmp/gone/g-2.txt'));
      dirs['/tmp/gone'].splice(1, 1);

      await waitFor(() => expect(screen.queryByText('g-2.txt')).toBeNull());
      await waitFor(() => expect(cursorPath()).toBe('/tmp/gone/g-3.txt'));
    });

    it('фоновая сверка удалённой страницы отменяется при уходе с вкладки', async () => {
      // Перечитка SSH — такой же листинг, как вход в каталог: без id её нечем
      // остановить, и осиротевший ssh дочитывает страницу, которая уже не нужна (#230).
      mocks.isTauri.mockReturnValue(true);
      dirs['macmini:/rv'] = ['r-1.txt', 'r-2.txt'];
      dirs['macmini:/nb'] = ['n-1.txt'];
      // Ответ висит только у сверки этой вкладки: соседняя завершается сама, и
      // её id не должен попасть в отмену.
      const rvIds: string[] = [];
      mocks.listDirectory.mockImplementation(async (path, query, id?: string) => {
        if (!id?.includes('-rv-')) return listing(path, query);
        if (path === 'macmini:/rv') {
          rvIds.push(id);
          return new Promise<DirectoryPage>(() => {});
        }
        return listing(path, query);
      });

      const goTo = async (target: string) => {
        await act(async () => {
          const box = screen.getByRole('textbox', { name: 'Путь' });
          fireEvent.change(box, { target: { value: target } });
          fireEvent.keyDown(box, { key: 'Enter' });
        });
      };

      const { unmount } = renderPanel({ initialPaths: ['macmini:/rv'] });
      await screen.findByText('r-1.txt');
      await goTo('macmini:/nb');
      await screen.findByText('n-1.txt');
      await goTo('macmini:/rv');
      await waitFor(() => expect(rvIds.length).toBe(1));
      // Тот же третий аргумент, что и у блокирующего входа: по нему Rust ищет
      // процесс для cancel_remote_listing.
      expect(mocks.listDirectory).toHaveBeenCalledWith(
        'macmini:/rv',
        expect.objectContaining({ offset: 0 }),
        rvIds[0],
      );

      await goTo('macmini:/nb');
      await waitFor(() => expect(mocks.cancelRemoteListing).toHaveBeenCalledWith(rvIds[0]));

      // Размонтирование панели — тот же случай: ssh не должен пережить компонент
      // и остаться висеть в реестре активных листингов.
      await goTo('macmini:/rv');
      await waitFor(() => expect(rvIds.length).toBe(2));
      act(() => unmount());
      // Отменены ровно висевшие листинги: завершившаяся сверка соседней вкладки
      // снимает свой id сама, иначе отмена ушла бы в уже мёртвый запрос.
      expect(mocks.cancelRemoteListing.mock.calls.map(([id]) => id)).toEqual([rvIds[0], rvIds[1]]);
    });

    it('локальная сверка обходится без id и не зовёт отмену', async () => {
      // Отмена нужна только ssh: локальный список читается на месте, и пустой
      // id в cancel_remote_listing означал бы отмену несуществующего запроса.
      mocks.listDirectory.mockImplementation(listing);
      dirs['/tmp/lv'] = ['l-1.txt', 'l-2.txt'];
      props = renderPanel({ initialPaths: ['/tmp/lv', '/tmp/b'], initialActiveIndex: 0 }).props;
      await screen.findByText('l-1.txt');

      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await screen.findByText('b-1.txt');
      fireEvent.click(screen.getByRole('button', { name: 'lv' }));
      await waitFor(() => expect(mocks.listDirectory).toHaveBeenLastCalledWith(
        '/tmp/lv',
        expect.objectContaining({ offset: 0 }),
        '',
      ));
      expect(mocks.cancelRemoteListing).not.toHaveBeenCalled();
    });
  });

  describe('имя вкладки (TC 2.7)', () => {
    // Проверки идут на стандартном списке: содержимое каталога на имя вкладки
    // не влияет, а поле переименования ищется по служебному aria-label.
    const tabField = () => screen.getByRole('textbox', { name: /Имя вкладки/ });

    it('двойной клик даёт своё имя, и оно переживает переход', async () => {
      renderPanel({ initialPaths: ['/tmp/a'], initialActiveIndex: 0 });
      await screen.findByRole('button', { name: 'a' });

      fireEvent.doubleClick(screen.getByRole('button', { name: 'a' }));
      fireEvent.change(tabField(), { target: { value: 'Черновик' } });
      fireEvent.keyDown(tabField(), { key: 'Enter' });

      expect(screen.getByRole('button', { name: 'Черновик' })).toBeTruthy();
      expect(screen.queryByRole('textbox', { name: /Имя вкладки/ })).toBeNull();

      // Переход в другой каталог той же вкладки: без своего имени ярлык
      // переписался бы на «b».
      fireEvent.change(screen.getByRole('textbox', { name: 'Путь' }), { target: { value: '/tmp/b' } });
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Путь' }), { key: 'Enter' });

      await screen.findByRole('button', { name: 'Черновик' });
      expect(screen.queryByRole('button', { name: 'b' })).toBeNull();
    });

    it('пустое имя возвращает вкладку к названию каталога', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });

      fireEvent.doubleClick(screen.getByRole('button', { name: 'a' }));
      fireEvent.change(tabField(), { target: { value: 'Проект' } });
      fireEvent.keyDown(tabField(), { key: 'Enter' });

      fireEvent.doubleClick(screen.getByRole('button', { name: 'Проект' }));
      fireEvent.change(tabField(), { target: { value: '   ' } });
      fireEvent.keyDown(tabField(), { key: 'Enter' });

      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
    });

    it('Esc оставляет прежнее имя', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });

      fireEvent.doubleClick(screen.getByRole('button', { name: 'a' }));
      fireEvent.change(tabField(), { target: { value: 'Не надо' } });
      fireEvent.keyDown(tabField(), { key: 'Escape' });

      expect(screen.queryByRole('textbox', { name: /Имя вкладки/ })).toBeNull();
      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
    });

    it('уход фокуса из поля сохраняет имя', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });

      fireEvent.doubleClick(screen.getByRole('button', { name: 'a' }));
      fireEvent.change(tabField(), { target: { value: 'Архив' } });
      fireEvent.blur(tabField());

      expect(screen.getByRole('button', { name: 'Архив' })).toBeTruthy();
    });

    it('переименование не трогает соседнюю вкладку и не делает перехода', async () => {
      const onTabsChange = vi.fn();
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0, onTabsChange });
      await screen.findByRole('button', { name: 'b' });

      fireEvent.doubleClick(screen.getByRole('button', { name: 'b' }));
      fireEvent.change(tabField(), { target: { value: 'Логи' } });
      fireEvent.keyDown(tabField(), { key: 'Enter' });

      expect(screen.getByRole('button', { name: 'Логи' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
      // Соседняя вкладка осталась активной, состав вкладок не изменился.
      expect(lastTabs(onTabsChange)).toEqual(['left', [
        { path: '/tmp/a', active: true },
        { path: '/tmp/b', active: false },
      ]]);
    });

    it('переключение вкладки закрывает поле без сохранения черновика', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0 });
      await screen.findByRole('button', { name: 'b' });

      fireEvent.doubleClick(screen.getByRole('button', { name: 'a' }));
      fireEvent.change(tabField(), { target: { value: 'Черновик' } });
      fireEvent.click(screen.getByRole('button', { name: 'b' }));

      // Черновик не становится именем: сохранение — только по Enter или уходу
      // фокуса, а переход во вкладку обязан снять режим правки.
      expect(screen.queryByRole('textbox', { name: /Имя вкладки/ })).toBeNull();
      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
    });
  });

  describe('дубликаты вкладок (TC 2.7)', () => {
    // Пункт зовётся из меню любой вкладки: количество дубликатов считается по
    // всему списку, а не по той, по которой кликнули.
    const duplicatesItem = async () => {
      rightClick(document.querySelectorAll('[data-tab-id]')[0]);
      return screen.findByRole('menuitem', { name: /Закрыть дубликаты/ });
    };
    const tabCount = () => document.querySelectorAll('[data-tab-id]').length;

    it('пункт меню убирает повторы, оставляя первые вхождения', async () => {
      const onTabsChange = vi.fn();
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b', '/tmp/a'], initialActiveIndex: 0, onTabsChange });
      await screen.findByRole('button', { name: 'a (2)' });

      fireEvent.click(await duplicatesItem());

      expect(screen.queryByRole('button', { name: 'a (2)' })).toBeNull();
      expect(tabCount()).toBe(2);
      await waitFor(() => expect(lastTabs(onTabsChange)).toEqual(['left', [
        { path: '/tmp/a', active: true },
        { path: '/tmp/b', active: false },
      ]]));
    });

    it('переименованная копия того же пути считается дубликатом, и поле правки снимается', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/a'], initialActiveIndex: 0 });
      await screen.findByRole('button', { name: 'a (2)' });

      fireEvent.doubleClick(screen.getByRole('button', { name: 'a (2)' }));
      fireEvent.change(screen.getByRole('textbox', { name: /Имя вкладки/ }), { target: { value: 'Логи' } });
      // Без Enter: черновик ещё не имя, а поле открыто на вкладке, которую сейчас закроют.
      fireEvent.click(await duplicatesItem());

      expect(screen.queryByRole('textbox', { name: /Имя вкладки/ })).toBeNull();
      expect(tabCount()).toBe(1);
      expect(screen.getAllByRole('button', { name: 'a' })).toHaveLength(1);
    });

    it('активная копия отдаёт путь первому вхождению вместе с его состоянием', async () => {
      const onTabsChange = vi.fn();
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/a'], initialActiveIndex: 0, onTabsChange });
      await screen.findByRole('button', { name: 'a (2)' });

      const filter = () => screen.getByRole('textbox', { name: 'Поиск в панели' });
      fireEvent.change(filter(), { target: { value: '*.log' } });
      await waitFor(() => expect(mocks.listDirectory).toHaveBeenLastCalledWith(
        '/tmp/a',
        expect.objectContaining({ query: '*.log' }),
        expect.any(String),
      ));

      // Копия своей истории не имеет: маска её вкладки пустая.
      fireEvent.click(screen.getByRole('button', { name: 'a (2)' }));
      await waitFor(() => expect(mocks.listDirectory).toHaveBeenLastCalledWith(
        '/tmp/a',
        expect.objectContaining({ query: '' }),
        expect.any(String),
      ));

      rightClick(document.querySelectorAll('[data-tab-id]')[1]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Закрыть дубликаты/ }));

      // Возврат именно через enterTab: иначе маска первого вхождения не вернулась бы.
      await waitFor(() => expect(filter()).toHaveValue('*.log'));
      expect(document.querySelector('[data-tab-id]')?.getAttribute('data-active')).toBe('true');
      await waitFor(() => expect(lastTabs(onTabsChange)).toEqual(['left', [{ path: '/tmp/a', active: true }]]));
    });

    it('без повторов пункт отключён, и список вкладок не меняется', async () => {
      const onTabsChange = vi.fn();
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0, onTabsChange });
      await screen.findByRole('button', { name: 'b' });

      const item = await duplicatesItem();
      expect((item as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(item);

      expect(tabCount()).toBe(2);
      expect(onTabsChange).toHaveBeenCalledTimes(1);
    });
  });

  describe('окно списка вкладок (TC 2.7)', () => {
    // Здесь проверяется связка «панель ↔ окно»: команда `App`, пункт меню и то,
    // что выбор в окне действительно переходит в полоску вкладок. Само окно
    // разобрано поведенчески в `TabListDialog.test.tsx`.
    const dialog = () => screen.findByRole('dialog', { name: 'Вкладки панели' });
    const rows = () => Array.from(document.querySelectorAll('[data-tab-row]'));
    const openViaMenu = async () => {
      await waitFor(() => expect(document.querySelectorAll('[data-tab-id]').length).toBeGreaterThan(0));
      rightClick(document.querySelectorAll('[data-tab-id]')[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Список вкладок/ }));
      return dialog();
    };

    it('команда `tabs` открывает окно внутри своей панели', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 1, panelCommand: { side: 'left', kind: 'tabs', token: 1 } });
      const surface = await dialog();
      expect(surface.closest('[data-file-panel]')).not.toBeNull();
      expect(rows()).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'Перейти на вкладку b' }).getAttribute('aria-current')).toBe('true');
    });

    it('Ctrl+Shift+A на списке не выделяет каталог', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await screen.findByText('file-0');
      const before = props.onSelectionChange.mock.calls.length;

      // Окно висит над панелью, а фокус может остаться у списка: сочетание не
      // имеет права ещё и выделять весь каталог.
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true, shiftKey: true });
      expect(props.onSelectionChange).toHaveBeenCalledTimes(before);

      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
      expect(props.onSelectionChange).toHaveBeenCalledTimes(before + 1);
    });

    it('Ctrl+Shift+A на выдаче поиска не выделяет находки', async () => {
      const { props } = renderPanel();
      await screen.findByText('file-0');
      const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
      fireEvent.change(input, { target: { value: 'main' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await screen.findByText('main.rs');
      const before = props.onSelectionChange.mock.calls.length;

      const hits = screen.getByRole('listbox', { name: /Результаты поиска/ });
      fireEvent.keyDown(hits, { key: 'a', ctrlKey: true, shiftKey: true });
      expect(props.onSelectionChange).toHaveBeenCalledTimes(before);

      // То же без Shift остаётся обычным «выделить все находки».
      fireEvent.keyDown(hits, { key: 'a', ctrlKey: true });
      await waitFor(() => expect(lastSelection(props.onSelectionChange)).toHaveLength(2));
    });

    it('команда чужой панели окно не открывает', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], panelCommand: { side: 'right', kind: 'tabs', token: 1 } });
      await screen.findByRole('button', { name: 'b' });
      expect(screen.queryByRole('dialog', { name: 'Вкладки панели' })).toBeNull();
    });

    it('пункт меню открывает окно, Enter переходит на вкладку', async () => {
      const onTabsChange = vi.fn();
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0, onTabsChange });
      const surface = await openViaMenu();
      const first = rows()[0]?.getAttribute('data-tab-row');
      fireEvent.keyDown(surface, { key: 'ArrowDown' });
      const second = surface.getAttribute('data-cursor-tab');
      expect(second).toBeTruthy();
      expect(second).not.toBe(first);
      fireEvent.keyDown(surface, { key: 'Enter' });
      expect(screen.queryByRole('dialog', { name: 'Вкладки панели' })).toBeNull();
      await waitFor(() => expect(lastTabs(onTabsChange)).toEqual(['left', [
        { path: '/tmp/a', active: false },
        { path: '/tmp/b', active: true },
      ]]));
    });

    it('Delete в окне убирает вкладку из полоски', async () => {
      const onTabsChange = vi.fn();
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b', '/tmp/c'], onTabsChange });
      const surface = await openViaMenu();
      fireEvent.keyDown(surface, { key: 'ArrowDown' });
      fireEvent.keyDown(surface, { key: 'Delete' });
      expect(rows()).toHaveLength(2);
      expect(rows().map((row) => row.querySelector('span')?.textContent)).toEqual(['a', 'c']);
      await waitFor(() => expect(lastTabs(onTabsChange)).toEqual(['left', [
        { path: '/tmp/a', active: true },
        { path: '/tmp/c', active: false },
      ]]));
    });

    it('F2 из окна отдаёт правку выбранной вкладке', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      const surface = await openViaMenu();
      fireEvent.keyDown(surface, { key: 'ArrowDown' });
      fireEvent.keyDown(surface, { key: 'F2' });
      expect(screen.queryByRole('dialog', { name: 'Вкладки панели' })).toBeNull();
      expect(screen.getByRole('textbox', { name: /Имя вкладки/ })).toHaveValue('b');
    });

    it('переключатель путей меняет подписи и в окне, и в полоске', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await openViaMenu();
      // Пока показаны имена каталога, путь рядом с именем — единственная подсказка,
      // по которой окно отличает «a» от «a» из другого каталога.
      expect(rows().map((row) => row.querySelector('span')?.textContent)).toEqual(['a', 'b']);
      expect(screen.getByRole('button', { name: 'Перейти на вкладку a' }).textContent).toContain('/tmp/a');
      const toggle = screen.getByRole('button', { name: 'Показывать полные пути' });
      expect(toggle.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(toggle);
      expect(screen.getByRole('button', { name: 'Показывать полные пути' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('button', { name: 'Перейти на вкладку /tmp/a' })).toBeTruthy();
      expect(rows().map((row) => row.querySelector('span')?.textContent)).toEqual(['/tmp/a', '/tmp/b']);
      expect(screen.getByRole('button', { name: '/tmp/b' })).toBeTruthy();
    });

    it('локальная панель предлагает свой каталог', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await openViaMenu();
      // Каталог обхода — обычное место для набора: путь уже написан, остаётся
      // только нажать кнопку.
      expect(screen.getByRole('textbox', { name: /Файл набора вкладок/ })).toHaveValue('/tmp/a/tabs.txt');
      expect(screen.getByRole('button', { name: /Сохранить набор/ })).toBeEnabled();
    });

    it('у удалённой панели поле пустое и кнопки выключены', async () => {
      renderPanel({ initialPaths: ['macmini:/tmp/filer-x-check'] });
      await openViaMenu();
      // Предложения нет: относительный путь ушёл бы в рабочую папку процесса,
      // а не на хост вкладки. Полный путь пользователь пишет сам.
      expect(screen.getByRole('textbox', { name: /Файл набора вкладок/ })).toHaveValue('');
      expect(screen.getByRole('button', { name: /Сохранить набор/ })).toBeDisabled();
      expect(screen.getByRole('button', { name: /Загрузить набор/ })).toBeDisabled();
    });

    it('набор вкладок пишется одним списком путей без повторов', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b', '/tmp/a'] });
      await openViaMenu();
      expect(document.querySelectorAll('[data-tab-row]')).toHaveLength(3);
      fireEvent.click(screen.getByRole('button', { name: /Сохранить набор/ }));
      await waitFor(() => expect(mocks.exportFileList).toHaveBeenCalledWith('/tmp/a/tabs.txt', ['/tmp/a', '/tmp/b']));
    });

    it('загрузка заменяет набор и входит в первый каталог', async () => {
      mocks.importTabSet.mockResolvedValue(['/tmp/x', 'readme.txt', '/tmp/y', '/tmp/x']);
      const { props } = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await openViaMenu();
      fireEvent.click(screen.getByRole('button', { name: /Загрузить набор/ }));
      expect(await screen.findByRole('button', { name: 'x' })).toBeTruthy();
      expect(document.querySelectorAll('[data-tab-id]')).toHaveLength(2);
      expect(screen.queryByRole('button', { name: 'a' })).toBeNull();
      // Первый каталог набора становится активным: панель обязана показать его
      // содержимое, а не остаться на снятой вкладке.
      expect(mocks.listDirectory.mock.calls.at(-1)?.[0]).toBe('/tmp/x');
      await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('набор вкладок загружен: 2, повторов: 1, отклонено строк: 1'),
      ));
    });

    it('пустой файл набора оставляет вкладки нетронутыми', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await openViaMenu();
      fireEvent.click(screen.getByRole('button', { name: /Загрузить набор/ }));
      await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('Набор вкладок: файл пуст'),
        'warning',
      ));
      expect(document.querySelectorAll('[data-tab-id]')).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
    });

    it('файл без каталогов не меняет набор и называется в логе', async () => {
      mocks.importTabSet.mockResolvedValue(['readme.txt', 'Заметка про вкладки']);
      const { props } = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await openViaMenu();
      fireEvent.click(screen.getByRole('button', { name: /Загрузить набор/ }));
      await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('каталогов в файле нет (строк: 2)'),
        'warning',
      ));
      expect(document.querySelectorAll('[data-tab-id]')).toHaveLength(2);
    });

    it('отказ записи и чтения набора приходит в лог ошибки', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a'] });
      mocks.exportFileList.mockRejectedValueOnce(new Error('диск занят'));
      await openViaMenu();
      fireEvent.click(screen.getByRole('button', { name: /Сохранить набор/ }));
      await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('диск занят'),
        'error',
      ));
      mocks.importTabSet.mockRejectedValueOnce(new Error('файл не читается'));
      fireEvent.click(screen.getByRole('button', { name: /Загрузить набор/ }));
      await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('файл не читается'),
        'error',
      ));
    });
  });

  describe('закрепление вкладки (TC 2.7, #229 (а))', () => {
    // Замок держит каталог вкладки, а не запрещает переход: проверки идут по
    // всем векторам входа — поле пути, «Наверх», истории, «Закрыть другие» и
    // «Закрыть дубликаты».
    const strip = () => Array.from(document.querySelectorAll('[data-tab-id]'));
    const lockedAttr = (index = 0) => strip()[index]?.getAttribute('data-tab-locked') ?? null;
    const lock = async (name: RegExp) => {
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name }));
    };

    const go = async (path: string) => {
      const field = screen.getByRole('textbox', { name: 'Путь' });
      fireEvent.change(field, { target: { value: path } });
      fireEvent.keyDown(field, { key: 'Enter' });
      await waitFor(() => expect(mocks.listDirectory.mock.calls.at(-1)?.[0]).toBe(path));
    };

    it('пункт меню закрепляет вкладку и отпускает её обратно', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      await lock(/Закрепить вкладку/);
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('закреплена — держит каталог'));

      // Открепление — тот же пункт с другой подписью: спрятать его означало бы
      // оставить замок без мышиного снятия.
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Открепить вкладку/ }));
      await waitFor(() => expect(lockedAttr()).toBeNull());
      expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('откреплена'));
    });

    it('команда `lock-tab` закрепляет активную вкладку, а не первую', async () => {
      renderPanel({
        initialPaths: ['/tmp/a', '/tmp/b'],
        initialActiveIndex: 1,
        panelCommand: { side: 'left', kind: 'lock-tab', token: 1 },
      });
      await waitFor(() => expect(lockedAttr(1)).toBe('true'));
      expect(lockedAttr(0)).toBeNull();
      // Отметка замка в полоске — единственный видимый признак закреплённой
      // вкладки: `Folder` нарисован у всех.
      expect(document.querySelectorAll('[data-tab-lock-mark]')).toHaveLength(1);
    });

    it('вход из закреплённой вкладки открывается в новой вкладке', async () => {
      const { props } = renderPanel({
        initialPaths: ['/tmp/a'],
        panelCommand: { side: 'left', kind: 'lock-tab', token: 1 },
      });
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      await go('/tmp/elsewhere');
      await waitFor(() => expect(strip()).toHaveLength(2));
      expect(lockedAttr()).toBe('true');
      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'elsewhere' })).toBeTruthy();
      // Новая вкладка активна и незакреплена: дальше панель работает в ней,
      // а закреплённая остаётся отдельной строкой со своим списком.
      expect(strip()[1]?.getAttribute('data-active')).toBe('true');
      expect(lockedAttr(1)).toBeNull();
      expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('открыт в новой вкладке'));
    });

    it('«Наверх» из закреплённой вкладки не двигает её', async () => {
      renderPanel({
        initialPaths: ['/tmp/a'],
        panelCommand: { side: 'left', kind: 'lock-tab', token: 1 },
      });
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      fireEvent.click(screen.getByTitle('На уровень вверх'));
      await waitFor(() => expect(strip()).toHaveLength(2));
      expect(lockedAttr()).toBe('true');
      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'tmp' })).toBeTruthy();
    });

    it('«Назад» по истории уходит в новую вкладку, замок остаётся на своём пути', async () => {
      const panel = renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await go('/tmp/b');
      // История вкладки: /tmp/a → /tmp/b. Закрепляем её на /tmp/b и идём назад.
      panel.rerender(<FilePanel {...panel.props} panelCommand={{ side: 'left', kind: 'lock-tab', token: 2 }} />);
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      panel.rerender(<FilePanel {...panel.props} panelCommand={{ side: 'left', kind: 'back', token: 3 }} />);
      await waitFor(() => expect(strip()).toHaveLength(2));
      expect(lockedAttr()).toBe('true');
      expect(strip()[1]?.getAttribute('data-active')).toBe('true');
      expect(lockedAttr(1)).toBeNull();
    });

    it('«Закрыть другие» щадит закреплённую вкладку', async () => {
      const onTabsChange = vi.fn();
      renderPanel({
        initialPaths: ['/tmp/a', '/tmp/b', '/tmp/c'],
        onTabsChange,
        panelCommand: { side: 'left', kind: 'lock-tab', token: 1 },
      });
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      rightClick(strip()[1]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Закрыть другие/ }));
      await waitFor(() => expect(lastTabs(onTabsChange)).toEqual(['left', [
        // Замок отдаётся наверх тем же полем, что приходит из хранилища: без него
        // закреплённая вкладка ушла бы обычной, и снимок перезаписал бы замок (#232).
        { path: '/tmp/a', active: false, lock: { mode: 'keep' } },
        { path: '/tmp/b', active: true },
      ]]));
    });

    it('закреплённая копия пути не закрывается как дубликат', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/a'] });
      await screen.findByRole('button', { name: 'a (2)' });
      // Замок на втором вхождении: без него именно оно ушло бы как повтор.
      rightClick(strip()[1]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Закрепить вкладку/ }));
      await waitFor(() => expect(lockedAttr(1)).toBe('true'));
      rightClick(strip()[0]);
      const item = await screen.findByRole('menuitem', { name: /Закрыть дубликаты/ });
      expect((item as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(item);
      expect(strip()).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'a (2)' })).toBeTruthy();
    });

    it('окно списка вкладок показывает закреплённую вкладку', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      await lock(/Закрепить вкладку/);
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Список вкладок/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Вкладки панели' });
      // id вкладок случайны, поэтому знак проверяем по количеству помеченных рядов:
      // закреплена ровно одна, и в полоске, и в окне.
      expect(dialog.querySelectorAll('[data-tab-locked="true"]')).toHaveLength(1);
      expect(dialog.querySelectorAll('[data-tab-lock-mark]')).toHaveLength(1);
    });

    it('знаком закреплённой вкладки служит звёздочка перед именем', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      await lock(/Закрепить вкладку/);
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      // Донор рисует именно звёздочку: «Locked tabs … are shown with a * in front of
      // them» (`.sandbox/tc-help/dlg_configfoldertabs.htm`), а не произвольный значок.
      const mark = strip()[0].querySelector('[data-tab-lock-mark]');
      expect(mark?.textContent?.trim()).toBe('*');
      expect(strip()[0].textContent).toBe('*a');
      // Незакреплённая вкладка знака не получает: иначе полоска лжёт о замке там,
      // где каталог можно менять.
      expect(strip()[1].querySelector('[data-tab-lock-mark]')).toBeNull();
      expect(strip()[1].textContent).toBe('b');
    });

    it('скрытый настройкой знак не трогает замок', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], showTabLockMark: false });
      await screen.findByRole('button', { name: 'b' });
      await lock(/Закрепить вкладку/);
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      // Настройка убирает оформление, а не защиту: ряд помечен, крестик отключён
      // и подсказка называет причину, клик по крестику вкладку не закрывает.
      expect(document.querySelectorAll('[data-tab-lock-mark]')).toHaveLength(0);
      expect(strip()[0].textContent).toBe('a');
      const closeBtn = screen.getByRole('button', { name: 'Закрыть вкладку a' }) as HTMLButtonElement;
      expect(closeBtn.disabled).toBe(true);
      expect(closeBtn.getAttribute('title')).toContain('не закрывается');
      fireEvent.click(closeBtn);
      expect(strip()).toHaveLength(2);
    });

    it('окно списка вкладок уважает ту же настройку знака', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], showTabLockMark: false });
      await screen.findByRole('button', { name: 'b' });
      await lock(/Закрепить вкладку/);
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Список вкладок/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Вкладки панели' });
      expect(dialog.querySelectorAll('[data-tab-locked="true"]')).toHaveLength(1);
      expect(dialog.querySelectorAll('[data-tab-lock-mark]')).toHaveLength(0);
      expect((screen.getByRole('button', { name: 'Убрать вкладку a' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('мышью закреплённую вкладку не закрыть: крестик, пункт меню и кнопка окна отключены', async () => {
      // Закреплена неактивная вкладка, активна третья: иначе отключение пункта
      // меню списалось бы на активность, а не на замок.
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b', '/tmp/c'], initialActiveIndex: 2 });
      await screen.findByRole('button', { name: 'c' });
      await lock(/Закрепить вкладку/);
      await waitFor(() => expect(lockedAttr()).toBe('true'));

      // Крестик в полоске: только у закреплённой.
      expect((screen.getByRole('button', { name: 'Закрыть вкладку a' }) as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByRole('button', { name: 'Закрыть вкладку b' }) as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'Закрыть вкладку a' }));
      expect(strip()).toHaveLength(3);

      // Пункт меню: закреплённая — гаснет, свободная неактивная — живая.
      rightClick(strip()[0]);
      const item = await screen.findByRole('menuitem', { name: /Закрыть вкладку/ });
      expect((item as HTMLButtonElement).disabled).toBe(true);
      rightClick(strip()[1]);
      expect(((await screen.findByRole('menuitem', { name: /Закрыть вкладку/ })) as HTMLButtonElement).disabled).toBe(false);

      // Кнопка ряда в окне списка вкладок.
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Список вкладок/ }));
      await screen.findByRole('dialog', { name: 'Вкладки панели' });
      expect((screen.getByRole('button', { name: 'Убрать вкладку a' }) as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByRole('button', { name: 'Убрать вкладку b' }) as HTMLButtonElement).disabled).toBe(false);
      // Отключённая кнопка обязана объяснять почему: без подсказки ряд выглядит
      // сломанным, а не защищённым замком.
      expect(screen.getByRole('button', { name: 'Убрать вкладку a' }).getAttribute('title'))
        .toContain('не убирается');
      expect(screen.getByRole('button', { name: 'Закрыть вкладку a' }).getAttribute('title'))
        .toContain('не закрывается');
      expect(screen.getByRole('button', { name: 'Закрыть вкладку b' }).getAttribute('title')).toBeNull();
    });

    it('Delete в окне списка зовёт закрытие, и панель называет отказ в журнале', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 1 });
      await screen.findByRole('button', { name: 'b' });
      await lock(/Закрепить вкладку/);
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Список вкладок/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Вкладки панели' });
      // Курсор окна стартует на активной «b»; стрелка вверх ставит его на закреплённую «a».
      fireEvent.keyDown(dialog, { key: 'ArrowUp' });
      const lockedRow = document.querySelector('[data-tab-row][data-tab-locked="true"]')?.getAttribute('data-tab-row');
      expect(dialog.getAttribute('data-cursor-tab')).toBe(lockedRow);
      fireEvent.keyDown(dialog, { key: 'Delete' });
      expect(strip()).toHaveLength(2);
      expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('закреплена — закрытие снято'), 'warning');
    });
  });

  describe('мягкий замок вкладки: смена каталога разрешена (TC 2.7, #332 (в))', () => {
    // Донор разделяет два замка: «Lock this tab: You cannot change dirs on locked
    // tabs» и «Locked, but directory changes allowed: Reverts to the saved dir when
    // switching to a different tab and back, or when clicking … on the tab header
    // when the tab is already active» (`.sandbox/tc-help/foldertabs.htm`). Второй
    // режим здесь: вкладка принимает чужой каталог и возвращается на сохранённый.
    const strip = () => Array.from(document.querySelectorAll('[data-tab-id]'));
    const lockedAttr = (index = 0) => strip()[index]?.getAttribute('data-tab-locked') ?? null;
    const lastLoad = () => mocks.listDirectory.mock.calls.at(-1)?.[0] as string;

    const lockRevert = async (index = 0) => {
      rightClick(strip()[index]);
      // `getByRole`, а не `findByRole`: контекстное меню рисуется синхронно в ответ на
      // правый клик (тот же приём в проверках пунктов списка ниже по этому же файлу), а
      // ожидание с таймером на 2 с превращает защиту от порядка отрисовки в защиту от
      // загрузки машины — на полном стенде кейсы мягкого замка падали именно на таймере
      // (класс #242, замер 08.12.2026).
      fireEvent.click(screen.getByRole('menuitem', { name: /^Закрепить с возвратом каталога$/ }));
    };

    const go = async (path: string) => {
      const field = screen.getByRole('textbox', { name: 'Путь' });
      fireEvent.change(field, { target: { value: path } });
      fireEvent.keyDown(field, { key: 'Enter' });
      await waitFor(() => expect(lastLoad()).toBe(path));
      // Правило 4 (`FilePanel.tsx`): навигация закрывает меню эффектом по сменившемуся
      // пути. Ждать только запроса мало — коммит приходит позже правого клика и снимает
      // уже открытое меню, поэтому ждём, пока панель применит каталог.
      await waitFor(() => expect(field).toHaveValue(path));
    };

    it('второй пункт закрепляет с сохранённым каталогом и не мешает входу', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('закреплена с возвратом каталога — сохранён /tmp/a'),
      );
      // Вкладка не плодится: донор разрешает смену каталога, и возврат будет по
      // сохранённому пути, а не через новую вкладку.
      await go('/tmp/elsewhere');
      expect(strip()).toHaveLength(1);
      expect(lockedAttr()).toBe('true');
      expect(screen.getByRole('button', { name: 'elsewhere' })).toBeTruthy();
    });

    it('вход в мягкую вкладку возвращает её на сохранённый каталог', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      await lockRevert();
      await go('/tmp/elsewhere');
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/b'));
      fireEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('вернулась на закреплённый каталог /tmp/a'),
      );
      // Метка снова авто-имя сохранённого пути: вкладка физически вернулась.
      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
    });

    it('клик по уже активной мягкой вкладке возвращает её на сохранённый каталог', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      fireEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
    });

    it('клик по активной мягкой вкладке на своём пути не сбрасывает вид', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      // Снимок снимается только вместе с настоящей сменой каталога: клик по вкладке,
      // которая уже стоит на сохранённом пути, не имеет права выглядеть возвратом и
      // терять выделение — иначе один лишний клик сбрасывает подготовку операции.
      fireEvent.click(screen.getByRole('option', { name: /file-0/ }));
      await waitFor(() => expect(lastSelection(props.onSelectionChange)).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: 'a' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      expect(props.onLog).not.toHaveBeenCalledWith(
        expect.stringContaining('вернулась на закреплённый каталог'),
      );
      await waitFor(() => expect(lastSelection(props.onSelectionChange)).toHaveLength(1));
    });

    it('возврат называет вкладку по сохранённому пути, пока листинг в пути', async () => {
      // Первая загрузка не приходит: у вкладки нет снимка списка, и возврат обязан
      // перечитать путь. Иначе проверка подтверждала бы готовую страницу из кэша, а не
      // метку, которую ставит сам возврат (замер 07.12.2026, m06).
      mocks.listDirectory.mockRejectedValueOnce(new Error('ssh: closed'));
      const { props } = renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      let release: (value: DirectoryPage) => void = () => {};
      mocks.listDirectory.mockImplementationOnce(
        () => new Promise<DirectoryPage>((resolve) => {
          release = resolve;
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
      await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('вернулась на закреплённый каталог /tmp/a')));
      // Пока страница не пришла, метка уже честная: чужое имя врёт о том, где стоит
      // вкладка, и живому пользователю это видно весь медленный ssh-листинг.
      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
      expect(strip()[0]?.getAttribute('data-active')).toBe('true');
      release(page());
      await waitFor(() => expect(screen.getByRole('option', { name: /file-0/ })).toBeTruthy());
      expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
    });

    it('возврат снимает выделение чужого каталога', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      await lockRevert();
      await go('/tmp/elsewhere');
      // Строки мока живут под `/tmp/home` независимо от запрошенного каталога,
      // поэтому выделение берём из единственной доступной строки.
      fireEvent.click(screen.getByRole('option', { name: /file-0/ }));
      await waitFor(() => expect(lastSelection(props.onSelectionChange)).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/b'));
      fireEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      // Снимок чужого каталога не переносится: выделение относится к тому списку,
      // из которого вкладка ушла, и живым оно ушло бы в операцию над другими путями.
      expect(lastSelection(props.onSelectionChange)).toHaveLength(0);
    });

    it('жёсткий замок вторым пунктом переводится в мягкий', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      rightClick(strip()[0]);
      // Доступное имя пункта держит `Ctrl+Shift+L`, поэтому поиск без якоря по
      // концу: «Закрепить с возвратом каталога» и «Закрепить без смены каталога»
      // клавиши не обещают и различаются началом.
      fireEvent.click(await screen.findByRole('menuitem', { name: /Закрепить вкладку/ }));
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      // Второй режим сохраняет тот каталог, где вкладка стоит в момент выбора.
      await go('/tmp/elsewhere');
      expect(strip()).toHaveLength(2);
      rightClick(strip()[1]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Закрепить с возвратом каталога$/ }));
      await waitFor(() => expect(lockedAttr(1)).toBe('true'));
      expect(props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('закреплена с возвратом каталога — сохранён /tmp/elsewhere'),
      );
      // После перевода вход остаётся в этой вкладке: жёсткая ветка больше не действует.
      await go('/tmp/deeper');
      expect(strip()).toHaveLength(2);
    });

    it('повторный пункт снимает мягкий замок', async () => {
      const { props } = renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await waitFor(() => expect(lockedAttr()).toBe('true'));
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Открепить возврат каталога$/ }));
      await waitFor(() => expect(lockedAttr()).toBeNull());
      expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('откреплена'));
    });

    it('закрытие активной вкладки возвращает мягкий замок соседней', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      await lockRevert();
      await go('/tmp/elsewhere');
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/b'));
      // Закрытие «b» делает активной соседнюю: это смена вкладки, и мягкий замок
      // обязан показаться на своём сохранённом пути, а не на чужом.
      fireEvent.click(screen.getByRole('button', { name: 'Закрыть вкладку b' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
    });

    it('мягкий замок не закрывается и остаётся при «Закрыть другие»', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      await lockRevert();
      expect((screen.getByRole('button', { name: 'Закрыть вкладку a' }) as HTMLButtonElement).disabled).toBe(true);
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Закрыть другие/ }));
      await waitFor(() => expect(strip()).toHaveLength(1));
      expect(lockedAttr()).toBe('true');
    });
  });
  describe('знак «!» у вкладки не на сохранённом каталоге (TC 2.7, #332 (б))', () => {
    // Донор: «When the current directory differs from the locked tab, an exclamation
    // mark "!" will be shown in front of the tab title»
    // (`.sandbox/tc-help/dlg_configfoldertabs.htm`). Знак читает пару `lockRoot`/`path`,
    // которая появилась на Этапе 188, поэтому относится только к мягкому замку.
    const strip = () => Array.from(document.querySelectorAll('[data-tab-id]'));
    const lastLoad = () => mocks.listDirectory.mock.calls.at(-1)?.[0] as string;
    const mark = (index = 0) => strip()[index]?.querySelector('[data-tab-diverge-mark]') ?? null;

    const lockRevert = async (index = 0) => {
      rightClick(strip()[index]);
      // `getByRole`, а не `findByRole`: контекстное меню рисуется синхронно в ответ на
      // правый клик (тот же приём в проверках пунктов списка ниже по этому же файлу), а
      // ожидание с таймером на 2 с превращает защиту от порядка отрисовки в защиту от
      // загрузки машины — на полном стенде кейсы мягкого замка падали именно на таймере
      // (класс #242, замер 08.12.2026).
      fireEvent.click(screen.getByRole('menuitem', { name: /^Закрепить с возвратом каталога$/ }));
    };

    const go = async (path: string) => {
      const field = screen.getByRole('textbox', { name: 'Путь' });
      fireEvent.change(field, { target: { value: path } });
      fireEvent.keyDown(field, { key: 'Enter' });
      await waitFor(() => expect(lastLoad()).toBe(path));
      // То же ожидание, что на Этапе 188: правило 4 закрывает меню эффектом по пути,
      // поэтому только запрос `listDirectory` не подтверждает применённый каталог.
      await waitFor(() => expect(field).toHaveValue(path));
    };

    it('знак появляется, когда мягкая вкладка ушла с сохранённого пути', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await waitFor(() => expect(strip()[0]?.getAttribute('data-tab-locked')).toBe('true'));
      // На своём пути знака нет: вкладка ничего не потеряла, и «!» лгал бы.
      expect(mark()).toBeNull();
      expect(strip()[0]?.textContent).toBe('*a');
      await go('/tmp/elsewhere');
      expect(mark()?.textContent?.trim()).toBe('!');
      // Конец строки — кнопка ручного возврата `\` (Этап 190): она стоит в том же
      // ряду и читается текстом строки.
      expect(strip()[0]?.textContent).toBe('*!elsewhere\\');
    });

    it('возврат на сохранённый каталог снимает знак', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      await waitFor(() => expect(mark()).not.toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      // Путь снова совпал с сохранённым — значит, и знака остаться не должно: он
      // описывает расхождение, а не сам замок.
      await waitFor(() => expect(mark()).toBeNull());
      expect(strip()[0]?.textContent).toBe('*a');
    });

    it('жёсткий замок знака не получает', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Закрепить вкладку/ }));
      await waitFor(() => expect(strip()[0]?.getAttribute('data-tab-locked')).toBe('true'));
      // Вход ушёл в новую вкладку, закреплённая стоит на своём пути: расхождения нет,
      // и знак появился бы только у мягкой.
      await go('/tmp/elsewhere');
      await waitFor(() => expect(strip()).toHaveLength(2));
      expect(mark(0)).toBeNull();
      expect(mark(1)).toBeNull();
      expect(strip()[0]?.textContent).toBe('*a');
      expect(strip()[1]?.textContent).toBe('elsewhere');
    });

    it('снятие мягкого замка убирает знак', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      await waitFor(() => expect(mark()).not.toBeNull());
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Открепить возврат каталога$/ }));
      await waitFor(() => expect(strip()[0]?.getAttribute('data-tab-locked')).toBeNull());
      // Без замка сохранённого пути нет, и знак остался бы висеть над обычной вкладкой.
      expect(mark()).toBeNull();
      expect(strip()[0]?.textContent).toBe('elsewhere');
    });

    it('неактивная мягкая вкладка держит знак, пока стоит на чужом пути', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      await lockRevert();
      await go('/tmp/elsewhere');
      await waitFor(() => expect(mark()).not.toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/b'));
      // Возврат исполняется при входе во вкладку, а не при уходе из неё: полоска
      // обязана показывать, какая из вкладок сейчас не дома.
      expect(mark(0)?.textContent?.trim()).toBe('!');
      expect(strip()[1]?.getAttribute('data-active')).toBe('true');
      fireEvent.click(strip()[0].querySelector('button')!);
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      await waitFor(() => expect(mark(0)).toBeNull());
    });

    it('знак расхождения не зависит от настройки звёздочки', async () => {
      renderPanel({ initialPaths: ['/tmp/a'], showTabLockMark: false });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      // Настройка скрывает знак замка, а не факт расхождения пути: без «!» полоса
      // молчала бы о том, что вкладка стоит не на сохранённом каталоге.
      expect(strip()[0]?.querySelector('[data-tab-lock-mark]')).toBeNull();
      expect(mark()?.textContent?.trim()).toBe('!');
      expect(strip()[0]?.textContent).toBe('!elsewhere\\');
    });

    it('знак не попадает в доступное имя вкладки', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      await waitFor(() => expect(mark()).not.toBeNull());
      // Иначе поиск по имени и скринридер получили бы «! elsewhere»: знак —
      // оформление, как звёздочка Этапа 175.
      expect(screen.getByRole('button', { name: 'elsewhere' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /!/ })).toBeNull();
      expect(mark()?.getAttribute('aria-hidden')).toBe('true');
    });

    it('окно списка вкладок показывает тот же знак', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      await lockRevert();
      await go('/tmp/elsewhere');
      await waitFor(() => expect(mark()).not.toBeNull());
      // Вторая вкладка закрепляется на своём пути: у неё есть звёздочка, но нет
      // расхождения. Без неё окно проверяло бы только количество рядов со знаком и
      // не отличало бы «знак по замку» от «знака по другому пути».
      rightClick(strip()[1]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Закрепить вкладку/ }));
      await waitFor(() => expect(strip()[1]?.getAttribute('data-tab-locked')).toBe('true'));
      rightClick(strip()[1]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /Список вкладок/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Вкладки панели' });
      // Рядов два, оба закреплённые, расхождение — у первого: окно обязано соглашать
      // знак полосы, иначе оно показывает вкладку «дома», а панель — нет.
      expect(dialog.querySelectorAll('[data-tab-lock-mark]')).toHaveLength(2);
      expect(dialog.querySelectorAll('[data-tab-diverge-mark]')).toHaveLength(1);
      expect(dialog.querySelector('[data-tab-diverge-mark]')?.textContent?.trim()).toBe('!');
      expect(dialog.querySelector('[data-tab-diverge-mark]')?.parentElement?.textContent).toContain('elsewhere');
    });
  });

  // TC 2.7, #232: замок вкладки переживает перезапуск тем же слоем workspace, что
  // и журналы. Без восстановленного замка закреплённая вкладка становится обычной:
  // пользователь теряет ровно то, что закреплял ради безопасности.
  describe('восстановление замка из хранилища (TC 2.7, #232)', () => {
    const strip = () => Array.from(document.querySelectorAll('[data-tab-id]'));
    const lastLoad = () => mocks.listDirectory.mock.calls.at(-1)?.[0] as string;
    const lockedAttr = (index = 0) => strip()[index]?.getAttribute('data-tab-locked') ?? null;
    const mark = (index = 0) => strip()[index]?.querySelector('[data-tab-diverge-mark]') ?? null;

    const go = async (path: string) => {
      const field = screen.getByRole('textbox', { name: 'Путь' });
      fireEvent.change(field, { target: { value: path } });
      fireEvent.keyDown(field, { key: 'Enter' });
      await waitFor(() => expect(lastLoad()).toBe(path));
      // То же ожидание, что на Этапе 188: правило 4 закрывает меню эффектом по пути,
      // поэтому только запрос `listDirectory` не подтверждает применённый каталог.
      await waitFor(() => expect(field).toHaveValue(path));
    };

    it('жёсткий замок из хранилища держит вкладку закрытой для навигации', async () => {
      renderPanel({
        initialPaths: ['/tmp/a', '/tmp/b'],
        initialActiveIndex: 1,
        initialLocks: [null, { mode: 'keep' }],
      });
      await screen.findByRole('button', { name: 'b' });
      // Позиция замка — позиция пути: без сверки по индексу закреплённой оказалась бы
      // первая вкладка, а не вторая.
      expect(lockedAttr(0)).toBeNull();
      expect(lockedAttr(1)).toBe('true');
      // Закрыть закреплённую нельзя: признак виден и отключённой кнопкой ряда.
      expect((screen.getByRole('button', { name: 'Закрыть вкладку b' }) as HTMLButtonElement).disabled).toBe(true);
      await go('/tmp/elsewhere');
      await waitFor(() => expect(strip()).toHaveLength(3));
      // Восстановленный замок ведёт себя как поставленный в этой сессии: вход ушёл
      // в новую вкладку, а закреплённая осталась на своём каталоге.
      expect(strip()[1]?.textContent).toContain('b');
      expect(lockedAttr(1)).toBe('true');
      expect(lastLoad()).toBe('/tmp/elsewhere');
    });

    it('мягкий замок из хранилища держит сохранённый путь и возвращает по кнопке', async () => {
      renderPanel({ initialPaths: ['/tmp/a'], initialLocks: [{ mode: 'revert', root: '/tmp/2025' }] });
      await screen.findByRole('button', { name: 'a' });
      expect(lockedAttr()).toBe('true');
      // Жёсткий замок дал бы тот же `data-tab-locked`, но ни знака, ни возврата: без
      // восстановленного `lockRoot` вкладка осталась бы на текущем каталоге.
      expect(mark()?.textContent?.trim()).toBe('!');
      fireEvent.click(strip()[0].querySelector('[data-tab-revert-button]')!);
      await waitFor(() => expect(lastLoad()).toBe('/tmp/2025'));
    });

    it('запись старше шага замков восстанавливает обычные вкладки', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'b' });
      // Ключа `locks` в хранилище нет — все вкладки без закрепления, а не отказ сессии.
      expect(strip().map((row) => row.getAttribute('data-tab-locked'))).toEqual([null, null]);
      expect(document.querySelectorAll('[data-tab-diverge-mark]')).toHaveLength(0);
    });

    it('восстановленный замок отдаётся наверх тем же полем', async () => {
      const onTabsChange = vi.fn();
      renderPanel({
        initialPaths: ['/tmp/a', '/tmp/b'],
        initialLocks: [{ mode: 'keep' }, { mode: 'revert', root: '/tmp/a/2025' }],
        onTabsChange,
      });
      await screen.findByRole('button', { name: 'b' });
      // Отдача наверх — вторая половина круга: без неё хранилище перезаписалось бы
      // списком без замков при первой же смене вкладок.
      await waitFor(() => expect(lastTabs(onTabsChange)).toEqual(['left', [
        { path: '/tmp/a', active: true, lock: { mode: 'keep' } },
        { path: '/tmp/b', active: false, lock: { mode: 'revert', root: '/tmp/a/2025' } },
      ]]));
    });

    it('снятие восстановленного замка уходит наверх', async () => {
      const onTabsChange = vi.fn();
      renderPanel({ initialPaths: ['/tmp/a'], initialLocks: [{ mode: 'keep' }], onTabsChange });
      await screen.findByRole('button', { name: 'a' });
      // Предпосылка отрицания: восстановленный замок уже уехал наверх. Без неё
      // снятие утверждало бы отсутствие признака, которого не было и до клика.
      await waitFor(() => expect(lastTabs(onTabsChange)).toEqual(['left', [
        { path: '/tmp/a', active: true, lock: { mode: 'keep' } },
      ]]));
      rightClick(strip()[0]);
      // Доступное имя пункта держит горячую клавишу («Открепить вкладку Ctrl+Shift+L»),
      // поэтому якорь только по началу строки (правило Этапа 188).
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Открепить вкладку/ }));
      await waitFor(() => expect(lockedAttr()).toBeNull());
      // Тот же список путей без поля: `undefined` читается хранилищем как снятие, и
      // именно это отличает отказ от закрепления от молчания.
      await waitFor(() => expect(lastTabs(onTabsChange)).toEqual(['left', [{ path: '/tmp/a', active: true }]]));
    });
  });

  describe('возврат при смене вкладки и ручные векторы (TC 2.7, #332 (в) шаг 3)', () => {
    // Донор: «Return to locked tab root directory on tab change … If this option is not
    // checked, you have to click on the already active tab or the "\" button, or press
    // Ctrl+\ to return to the locked directory» (`.sandbox/tc-help/dlg_configfoldertabs.htm`).
    const strip = () => Array.from(document.querySelectorAll('[data-tab-id]'));
    const lastLoad = () => mocks.listDirectory.mock.calls.at(-1)?.[0] as string;
    const mark = (index = 0) => strip()[index]?.querySelector('[data-tab-diverge-mark]') ?? null;
    const revertButton = (index = 0) => strip()[index]?.querySelector('[data-tab-revert-button]') ?? null;

    const lockRevert = async (index = 0) => {
      rightClick(strip()[index]);
      // `getByRole`, а не `findByRole`: контекстное меню рисуется синхронно в ответ на
      // правый клик (тот же приём в проверках пунктов списка ниже по этому же файлу), а
      // ожидание с таймером на 2 с превращает защиту от порядка отрисовки в защиту от
      // загрузки машины — на полном стенде кейсы мягкого замка падали именно на таймере
      // (класс #242, замер 08.12.2026).
      fireEvent.click(screen.getByRole('menuitem', { name: /^Закрепить с возвратом каталога$/ }));
    };

    const go = async (path: string) => {
      const field = screen.getByRole('textbox', { name: 'Путь' });
      fireEvent.change(field, { target: { value: path } });
      fireEvent.keyDown(field, { key: 'Enter' });
      await waitFor(() => expect(lastLoad()).toBe(path));
      await waitFor(() => expect(field).toHaveValue(path));
    };

    it('включённая настройка возвращает вкладку при входе', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/b'));
      fireEvent.click(strip()[0].querySelector('button')!);
      // Штатное значение настройки — то же поведение, что было до появления флажка.
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      expect(mark(0)).toBeNull();
    });

    it('снятая настройка держит вкладку на чужом пути при входе', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], tabLockReturnOnSwitch: false });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/b'));
      const calls = mocks.listDirectory.mock.calls.length;
      fireEvent.click(strip()[0].querySelector('button')!);
      await waitFor(() => expect(strip()[0]?.getAttribute('data-active')).toBe('true'));
      // Вход остаётся на том пути, где вкладка стоит: возврат теперь дело рук
      // пользователя, а не следствие смены вкладки. Сохранённый каталог после клика
      // не запрашивается ни разу — на это и смотрит срез вызовов.
      expect(mocks.listDirectory.mock.calls.slice(calls).map((call) => call[0])).not.toContain('/tmp/a');
      expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('/tmp/elsewhere');
      expect(strip()[0]?.textContent).toBe('*!elsewhere\\');
    });

    it('снятая настройка не возвращает и преемника закрытой вкладки', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], tabLockReturnOnSwitch: false });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/b'));
      const calls = mocks.listDirectory.mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Закрыть вкладку b' }));
      // Переход на соседа — тоже смена вкладки: без настройки он приходит на своём
      // пути, и «!» остаётся видимым.
      await waitFor(() => expect(strip()[0]?.getAttribute('data-active')).toBe('true'));
      expect(mocks.listDirectory.mock.calls.slice(calls).map((call) => call[0])).not.toContain('/tmp/a');
      expect(mark(0)?.textContent?.trim()).toBe('!');
      expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('/tmp/elsewhere');
    });

    it('клик по активной вкладке возвращает и при снятой настройке', async () => {
      renderPanel({ initialPaths: ['/tmp/a'], tabLockReturnOnSwitch: false });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      fireEvent.click(strip()[0].querySelector('button')!);
      // Донорский первый ручной вектор: вкладка уже активна, и переход — не смена
      // вкладки, поэтому настройка его не отключает.
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      expect(mark()).toBeNull();
      expect(revertButton()).toBeNull();
    });

    it('кнопка «\\» показана у активной ушедшей вкладки и названа', async () => {
      renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], tabLockReturnOnSwitch: false });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      expect(revertButton(0)?.textContent?.trim()).toBe('\\');
      expect(revertButton(0)?.getAttribute('aria-label')).toBe('Вернуть вкладку elsewhere на закреплённый каталог');
      fireEvent.click(screen.getByRole('button', { name: 'b' }));
      await waitFor(() => expect(lastLoad()).toBe('/tmp/b'));
      // Кнопка принадлежит активной вкладке: у ушедшей, но невидимой сейчас, возврат
      // делает вход, а две кнопки в полосе обещали бы действие не там, где курсор.
      expect(revertButton(1)).toBeNull();
      expect(revertButton(0)).toBeNull();
      expect(mark(0)?.textContent?.trim()).toBe('!');
    });

    it('клик по кнопке возвращает на сохранённый каталог и убирает знак', async () => {
      renderPanel({ initialPaths: ['/tmp/a'], tabLockReturnOnSwitch: false });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      fireEvent.click(revertButton(0)!);
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      await waitFor(() => expect(mark()).toBeNull());
      // Возврат снимает и саму кнопку: расхождения больше нет.
      expect(revertButton()).toBeNull();
      expect(strip()[0]?.textContent).toBe('*a');
    });

    it('кнопка работает и при включённой настройке', async () => {
      renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      // Пока вкладка активна, настройка её не возвращает — возврат происходит при
      // смене, а ручный вектор доступен в любой момент.
      expect(revertButton(0)?.textContent?.trim()).toBe('\\');
      fireEvent.click(revertButton(0)!);
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      expect(mark()).toBeNull();
    });

    it('команда tab-revert возвращает активную вкладку', async () => {
      const panel = renderPanel({ initialPaths: ['/tmp/a'], tabLockReturnOnSwitch: false });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      panel.rerender(<FilePanel {...panel.props} panelCommand={{ side: 'left', kind: 'tab-revert', token: 1 }} />);
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      expect(mark()).toBeNull();
    });

    it('повторная команда tab-revert на вкладке дома названа в журнале', async () => {
      const panel = renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      await lockRevert();
      await go('/tmp/elsewhere');
      panel.rerender(<FilePanel {...panel.props} panelCommand={{ side: 'left', kind: 'tab-revert', token: 1 }} />);
      await waitFor(() => expect(lastLoad()).toBe('/tmp/a'));
      panel.rerender(<FilePanel {...panel.props} panelCommand={{ side: 'left', kind: 'tab-revert', token: 2 }} />);
      // Вкладка уже дома: второй вызов обязан отказаться словом в журнале, а не
      // промолчать, перерисовав тот же список под видом действия.
      await waitFor(() => expect(panel.props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('возврат не выполнен'),
        'warning',
      ));
      expect(revertButton()).toBeNull();
    });

    it('команда tab-revert на вкладке без сохранённого каталога названа в журнале', async () => {
      const panel = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 1 });
      await screen.findByRole('button', { name: 'b' });
      panel.rerender(<FilePanel {...panel.props} panelCommand={{ side: 'left', kind: 'tab-revert', token: 1 }} />);
      // Отказ назван, а не проглочен: клавишу нажимают, чтобы перейти, и молчание
      // читалось бы как сбой.
      await waitFor(() => expect(panel.props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('возврат не выполнен'),
        'warning',
      ));
      expect(lastLoad()).toBe('/tmp/b');
      expect(strip()[1]?.querySelector('[data-tab-revert-button]')).toBeNull();
    });

    it('жёсткий замок не даёт ни кнопки, ни возврата по команде', async () => {
      const panel = renderPanel({ initialPaths: ['/tmp/a'] });
      await screen.findByRole('button', { name: 'a' });
      rightClick(strip()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Закрепить вкладку/ }));
      await waitFor(() => expect(strip()[0]?.getAttribute('data-tab-locked')).toBe('true'));
      await go('/tmp/elsewhere');
      await waitFor(() => expect(strip()).toHaveLength(2));
      // Сохранённого каталога у жёсткой вкладки нет: `lockRoot` пишется только
      // мягким замком, и возврат по команде обязан отказаться, а не вести в `undefined`.
      expect(strip()[1]?.querySelector('[data-tab-revert-button]')).toBeNull();
      panel.rerender(<FilePanel {...panel.props} panelCommand={{ side: 'left', kind: 'tab-revert', token: 1 }} />);
      await waitFor(() => expect(panel.props.onLog).toHaveBeenCalledWith(
        expect.stringContaining('возврат не выполнен'),
        'warning',
      ));
      expect(lastLoad()).toBe('/tmp/elsewhere');
    });
  });
  it('сообщает о недоступном родительском каталоге вместо молчаливого «Наверх»', async () => {
    mocks.parentDirectory.mockRejectedValue(new Error('ssh: connection closed'));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('родительский каталог недоступен'),
      'warning',
    ));
    expect(screen.queryByRole('button', { name: 'На уровень вверх' })).toBeNull();
  });

  it('передаёт внутренний drag в существующий сценарий переноса', async () => {
    const onTransferEntries = vi.fn();
    renderPanel({ onTransferEntries });
    await screen.findByText('file-0');
    const dragged = entry('file-0');
    const stored: Record<string, string> = {};
    const dataTransfer = {
      setData: vi.fn((type: string, value: string) => { stored[type] = value; }),
      getData: vi.fn((type: string) => stored[type] ?? ''),
      effectAllowed: 'copyMove',
      dropEffect: 'copy',
    };

    fireEvent.dragStart(screen.getByRole('option'), { dataTransfer });
    expect(stored['application/x-filer-paths']).toContain('"sourceSide":"left"');
    stored['application/x-filer-paths'] = JSON.stringify({ sourceSide: 'right', entries: [dragged] });
    const panel = screen.getByRole('region', { name: 'Левая панель' });
    const dropEvent = createEvent.drop(panel, { dataTransfer });
    Object.defineProperty(dropEvent, 'shiftKey', { value: true });
    fireEvent(panel, dropEvent);

    // Скоуп в контракте с #254 (г): чужое перетаскивание без границ отдаёт
    // `undefined` четвёртым аргументом — приложение обязано перенести сами строки.
    expect(onTransferEntries).toHaveBeenCalledWith([dragged], '/tmp/home', true, undefined);
  });

  // TC 1.6, #254 (г): под «выделен весь каталог» загруженная страница — не вся
  // отметка. Список по умолчанию отдаёт одну строку из 401, поэтому границы
  // видны в самом payload, а не только в развёртке приложения.
  it('перетаскивание отмеченной строки отдаёт границы «выделен весь каталог»', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual(['/tmp/home/file-0']),
    );

    const stored: Record<string, string> = {};
    const dataTransfer = {
      setData: vi.fn((type: string, value: string) => { stored[type] = value; }),
      getData: vi.fn((type: string) => stored[type] ?? ''),
      effectAllowed: 'copyMove',
      dropEffect: 'copy',
    };
    fireEvent.dragStart(screen.getByRole('option'), { dataTransfer });

    const payload = JSON.parse(stored['application/x-filer-paths']) as {
      scope?: { path: string; query: string; showHidden: boolean; total: number };
    };
    expect(payload.scope).toEqual({ path: '/tmp/home', query: '', showHidden: true, total: 401 });
    // Запасной формат для чужих приёмников остаётся построчным: скоуп они не читают.
    expect(stored['text/plain']).toBe('/tmp/home/file-0');
  });

  it('перетаскивание без «выделен весь каталог» не отдаёт скоуп', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    // `Ctrl`+клик отмечает строку на странице, но скоуп всего каталога не ставит.
    fireEvent.click(screen.getByRole('option'), { ctrlKey: true });
    await waitFor(() =>
      expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual(['/tmp/home/file-0']),
    );

    const stored: Record<string, string> = {};
    const dataTransfer = {
      setData: vi.fn((type: string, value: string) => { stored[type] = value; }),
      getData: vi.fn((type: string) => stored[type] ?? ''),
      effectAllowed: 'copyMove',
      dropEffect: 'copy',
    };
    fireEvent.dragStart(screen.getByRole('option'), { dataTransfer });

    expect(stored['application/x-filer-paths']).not.toContain('"scope"');
  });

  it('приём перетаскивания отдаёт скоуп приложению вместе со строками', async () => {
    const onTransferEntries = vi.fn();
    renderPanel({ onTransferEntries });
    await screen.findByText('file-0');
    const scope = { path: '/tmp/home', query: '*.log', showHidden: false, total: 401 };
    const dataTransfer = {
      setData: vi.fn(),
      getData: vi.fn(() => JSON.stringify({
        sourceSide: 'right',
        entries: [entry('foreign.txt')],
        scope,
      })),
      effectAllowed: 'copyMove',
      dropEffect: 'copy',
    };

    fireEvent.drop(screen.getByRole('region', { name: 'Левая панель' }), { dataTransfer });

    expect(onTransferEntries).toHaveBeenCalledWith([entry('foreign.txt')], '/tmp/home', false, scope);
  });

  it('битый скоуп в чужом перетаскивании не подменяет обычный перенос строк', async () => {
    const onTransferEntries = vi.fn();
    renderPanel({ onTransferEntries });
    await screen.findByText('file-0');
    const broken = [
      { path: 1, query: '', showHidden: true, total: 401 },
      { path: '/tmp/home', query: 2, showHidden: true, total: 401 },
      { path: '/tmp/home', query: '', showHidden: 'yes', total: 401 },
      { path: '/tmp/home', query: '', showHidden: true, total: '401' },
      { path: '/tmp/home', query: '', showHidden: true, total: null },
      'скоуп',
      null,
      { path: '/tmp/home', query: '', showHidden: true },
    ];
    for (const scope of broken) {
      const dataTransfer = {
        setData: vi.fn(),
        getData: vi.fn(() => JSON.stringify({
          sourceSide: 'right',
          entries: [entry('foreign.txt')],
          scope,
        })),
        effectAllowed: 'copyMove',
        dropEffect: 'copy',
      };
      fireEvent.drop(screen.getByRole('region', { name: 'Левая панель' }), { dataTransfer });
    }

    expect(onTransferEntries).toHaveBeenCalledTimes(broken.length);
    expect(onTransferEntries.mock.calls.every((call) => call[3] === undefined)).toBe(true);
  });

  it('нулевой счётчик скоупа остаётся скоупом: пустой каталог — не битая форма', async () => {
    const onTransferEntries = vi.fn();
    renderPanel({ onTransferEntries });
    await screen.findByText('file-0');
    const scope = { path: '/tmp/home', query: '', showHidden: true, total: 0 };
    const dataTransfer = {
      setData: vi.fn(),
      getData: vi.fn(() => JSON.stringify({
        sourceSide: 'right',
        entries: [entry('foreign.txt')],
        scope,
      })),
      effectAllowed: 'copyMove',
      dropEffect: 'copy',
    };

    fireEvent.drop(screen.getByRole('region', { name: 'Левая панель' }), { dataTransfer });

    expect(onTransferEntries).toHaveBeenCalledWith([entry('foreign.txt')], '/tmp/home', false, scope);
  });

  it('снятая после обновления строка не тянет скоуп «выделен весь каталог»', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual(['/tmp/home/file-0']),
    );

    // «Обновить» держит скоуп и счётчик, но состав страницы меняет: свежий
    // объект не отмечен, и без проверки отметки уехал бы весь каталог.
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      ...page(query.offset, 401),
      entries: [entry('fresh.txt')],
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await screen.findByText('fresh.txt');

    const stored: Record<string, string> = {};
    const dataTransfer = {
      setData: vi.fn((type: string, value: string) => { stored[type] = value; }),
      getData: vi.fn((type: string) => stored[type] ?? ''),
      effectAllowed: 'copyMove',
      dropEffect: 'copy',
    };
    fireEvent.dragStart(screen.getByRole('option'), { dataTransfer });

    const payload = JSON.parse(stored['application/x-filer-paths']) as { scope?: unknown };
    expect(payload.scope).toBeUndefined();
    expect(stored['text/plain']).toBe('/tmp/home/fresh.txt');
  });

  it('не применяет ответ загрузки к закрытой вкладке', async () => {
    const pending: { finish?: (value: DirectoryPage) => void } = {};
    mocks.listDirectory.mockImplementation(async (path, query) => {
      if (path === '/tmp/b') {
        return new Promise((resolve) => {
          pending.finish = resolve;
        });
      }
      return { ...page(query.offset, 1), entries: [entry(`shown-${path.split('/').at(-1)}`)] };
    });
    const onTabsChange = vi.fn();
    renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 1, onTabsChange });

    // Активная вкладка «b» ещё не получила список: ответ висит. После её
    // закрытия панель переключается на «a», и поздний ответ не имеет права
    // перерисовать список закрытой вкладки — пользователь уже видит другой
    // каталог, а подстановка чужого содержимого выглядит как потеря файлов.
    await waitFor(() => expect(pending.finish).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть вкладку b' }));
    await screen.findByText('shown-a');

    act(() => {
      pending.finish?.({ ...page(0, 1), entries: [entry('ghost-b')] });
    });
    expect(screen.queryByText('ghost-b')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('/tmp/a');
    expect(lastTabs(onTabsChange)).toEqual(['left', [{ path: '/tmp/a', active: true }]]);
  });

  it('гасит backend-скоуп при изменении строки поиска', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    const lastScope = () => (props.onSelectionChange.mock.calls.at(-1)?.[1] as {
      scope?: { query: string; showHidden: boolean; total: number };
    }).scope;

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(lastScope()).toEqual({ query: '', showHidden: true, total: 401 }));

    // Скоуп описывает конкретный запрос: «весь каталог» считается с учётом
    // фильтра и скрытых. Как только фильтр меняется, старое число объектов
    // перестаёт относиться к выделению и обязано уйти, иначе в диалог
    // подтверждения уедет разорванное «выделено 401» при другом списке.
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск в панели' }), { target: { value: 'file-' } });
    await waitFor(() => expect(lastScope()).toBeUndefined());
  });

  it('breadcrumb-бар ведёт по сегментам пути', async () => {
    renderPanel();
    await screen.findByText('file-0');
    // Дом `/tmp/home` даёт крошки `/ · tmp · home`; текущий каталог погашен.
    expect(document.querySelector('[data-crumb-path="/tmp/home"]')).toHaveAttribute('disabled');
    const crumb = await screen.findByRole('button', { name: 'Перейти: /tmp' });

    mocks.listDirectory.mockClear();
    fireEvent.click(crumb);

    // `listDirectory(path, query, session)` — проверяем именно переход по пути.
    await waitFor(() => expect(mocks.listDirectory.mock.calls.some((call) => call[0] === '/tmp')).toBe(true));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('/tmp'));
  });
});

/// Правый клик по узлу: координаты важны, потому что попадание в подменю и
/// зажим по краям окна считаются от курсора, а не от индекса строки.
function rightClick(node: Element | null) {
  if (!node) throw new Error('узел для правого клика не найден');
  fireEvent.contextMenu(node, { clientX: 40, clientY: 60 });
}

const lastSelection = (onSelectionChange: ReturnType<typeof vi.fn>) =>
  (onSelectionChange.mock.calls.at(-1)?.[1] as { entries: FileEntry[] }).entries;

describe('контекстное меню панели', () => {
  // Две строки нужны, чтобы проверить и сохранение выделения, и его сужение.
  const twoFiles = async (_path: string, query: { offset?: number }) => ({
    entries: [entry('one.txt'), entry('two.txt')],
    total: 2,
    offset: query.offset ?? 0,
    limit: 200,
  });

  it('правый клик по невыделенной строке сужает выделение до неё', async () => {
    mocks.listDirectory.mockImplementation(twoFiles);
    const { props } = renderPanel();
    await screen.findByText('two.txt');
    fireEvent.click(screen.getByRole('option', { name: /two\.txt/ }));
    expect(lastSelection(props.onSelectionChange).map((item) => item.name)).toEqual(['two.txt']);

    rightClick(document.querySelector('[data-entry-path="/tmp/home/one.txt"]'));

    expect(await screen.findByRole('menu')).toBeTruthy();
    // Один объект: путь во единственном числе, переименование на месте.
    expect(screen.getByRole('menuitem', { name: /^Переименовать/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Скопировать путь$/ })).toBeTruthy();
    await waitFor(() => expect(lastSelection(props.onSelectionChange).map((item) => item.name)).toEqual(['one.txt']));
  });

  it('правый клик по выделенной строке сохраняет множественное выделение', async () => {
    mocks.listDirectory.mockImplementation(twoFiles);
    const { props } = renderPanel();
    await screen.findByText('two.txt');
    fireEvent.click(screen.getByRole('option', { name: /one\.txt/ }));
    fireEvent.click(screen.getByRole('option', { name: /two\.txt/ }), { ctrlKey: true });

    rightClick(document.querySelector('[data-entry-path="/tmp/home/one.txt"]'));

    await screen.findByRole('menu');
    // Несколько целей: переименование и открытие скрыты, путь — во множественном числе.
    expect(screen.queryByRole('menuitem', { name: /^Переименовать/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /Скопировать пути/ })).toBeTruthy();
    expect(lastSelection(props.onSelectionChange)).toHaveLength(2);
  });

  it('пункт «Скопировать путь» пишет путь в буфер обмена ОС', async () => {
    mocks.listDirectory.mockImplementation(twoFiles);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { props } = renderPanel();
    await screen.findByText('one.txt');

    rightClick(document.querySelector('[data-entry-path="/tmp/home/two.txt"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Скопировать путь$/ }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('/tmp/home/two.txt'));
    expect(props.onMenuAction).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('пункт «Скопировать имена» пишет в буфер только имя, без каталога', async () => {
    mocks.listDirectory.mockImplementation(twoFiles);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { props } = renderPanel();
    await screen.findByText('one.txt');

    rightClick(document.querySelector('[data-entry-path="/tmp/home/two.txt"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Скопировать имена/ }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('two.txt'));
    expect(props.onMenuAction).not.toHaveBeenCalled();
  });

  it('пункт «Скопировать колонки» пишет TSV имя/размер в буфер', async () => {
    mocks.listDirectory.mockImplementation(twoFiles);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPanel();
    await screen.findByText('one.txt');

    rightClick(document.querySelector('[data-entry-path="/tmp/home/two.txt"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Скопировать колонки/ }));

    // Дата зависит от часовой зоны зеркала, поэтому сверяем префикс «имя TAB размер».
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0] as string).toMatch(/^two\.txt\t1 Б\t/);
  });

  it('«Инвертировать выделение» меняет выделение на остальные строки', async () => {
    mocks.listDirectory.mockImplementation(twoFiles);
    const { props } = renderPanel();
    await screen.findByText('two.txt');
    fireEvent.click(screen.getByRole('option', { name: /one\.txt/ }));
    expect(lastSelection(props.onSelectionChange).map((item) => item.name)).toEqual(['one.txt']);

    // Клик по уже выделенной строке сужения не даёт: инверсия считается от {one}.
    rightClick(document.querySelector('[data-entry-path="/tmp/home/one.txt"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Инвертировать выделение/ }));

    await waitFor(() => expect(lastSelection(props.onSelectionChange).map((item) => item.name)).toEqual(['two.txt']));
  });

  it('«Выделить по расширению» добавляет файлы той же маски', async () => {
    const withExt = (name: string, extension: string): FileEntry => ({ ...entry(name), extension });
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [withExt('a.txt', 'txt'), withExt('b.log', 'log'), withExt('c.txt', 'txt')],
      total: 3,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const { props } = renderPanel();
    await screen.findByText('b.log');

    rightClick(document.querySelector('[data-entry-path="/tmp/home/a.txt"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Выделить по расширению/ }));

    // Целевая строка остаётся, к ней добавляются только `.txt`: `b.log` вне группы.
    await waitFor(() => expect(lastSelection(props.onSelectionChange).map((item) => item.name)).toEqual(['a.txt', 'c.txt']));
  });

  it('Ctrl+F1/Ctrl+F2 переключают набор колонок, строки не меняются', async () => {
    const withExt = (name: string, extension: string): FileEntry => ({ ...entry(name), extension });
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [withExt('a.txt', 'txt'), withExt('b.log', 'log')],
      total: 2,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    renderPanel();
    await screen.findByText('b.log');

    // Подробный набор — прежние три колонки: размер и дата на месте.
    expect(screen.getByText('Размер')).toBeInTheDocument();
    expect(screen.getAllByText(/1 Б/)).toHaveLength(2);

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F1', ctrlKey: true });

    // Краткий: расширению соответствует вторая колонка, размера и даты нет,
    // количество строк и их порядок — те же.
    expect(screen.getByText('Расширение')).toBeInTheDocument();
    expect(screen.queryByText('Размер')).not.toBeInTheDocument();
    expect(screen.queryByText(/1 Б/)).not.toBeInTheDocument();
    expect(screen.getByText('txt')).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(2);

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F2', ctrlKey: true });

    expect(screen.getByText('Размер')).toBeInTheDocument();
    expect(screen.getAllByText(/1 Б/)).toHaveLength(2);
  });

  it('Ctrl+F10/F11/F12 кладут маску пресета в поле фильтра', async () => {
    renderPanel();
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    const programs = FILTER_PRESETS.find((preset) => preset.id === 'programs')?.mask;

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F11', ctrlKey: true });

    // Клавиша не трогает список сама: она заполняет поле, а перезагрузку делает
    // тот же эффект `query`, что и ручной ввод.
    expect(input).toHaveValue(programs);
    await waitFor(() =>
      expect(mocks.listDirectory).toHaveBeenLastCalledWith(
        '/tmp/home',
        expect.objectContaining({ query: programs }),
        expect.any(String),
      ),
    );

    // «Все файлы» — пустая маска, то есть снятие фильтра.
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F10', ctrlKey: true });
    expect(input).toHaveValue('');
  });

  it('пункт «Фильтр» выполняет панель, а не App', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    rightClick(document.querySelector('[data-entry-path="/tmp/home/file-0"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Фильтр$/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Программы/ }));

    expect(screen.getByRole('textbox', { name: 'Поиск в панели' })).toHaveValue(
      FILTER_PRESETS.find((preset) => preset.id === 'programs')?.mask,
    );
    // Маска — состояние списка: действие не уходит в App, как файловые команды.
    expect(props.onMenuAction).not.toHaveBeenCalledWith('filter.preset:programs', expect.anything());
  });

  it('подменю «Хеш» делегирует выбранный алгоритм в App', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    rightClick(document.querySelector('[data-entry-path="/tmp/home/file-0"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Хеш$/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^SHA-512$/ }));

    // Панель не считает хеш сама: алгоритм уходит командой, цели берёт App из зеркала.
    expect(props.onMenuAction).toHaveBeenCalledWith('file.hash:sha512', expect.anything());
  });

  it('подменю «Система» вызывает меню оболочки и пишет выполненный глагол', async () => {
    mocks.openShellContextMenu.mockResolvedValue({ verb: 'Копировать', skipped: 1 });
    const { props } = renderPanel();
    await screen.findByText('file-0');

    rightClick(document.querySelector('[data-entry-path="/tmp/home/file-0"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Система$/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Стандартное меню ОС/ }));

    await waitFor(() => expect(mocks.openShellContextMenu).toHaveBeenCalledWith(['/tmp/home/file-0']));
    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('«Копировать»')));
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('пропущено вне каталога первого пути: 1'));
  });

  it('закрытие меню оболочки без выбора ничего не перечитывает', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    mocks.listDirectory.mockClear();

    rightClick(document.querySelector('[data-entry-path="/tmp/home/file-0"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Система$/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Стандартное меню ОС/ }));

    await waitFor(() => expect(mocks.openShellContextMenu).toHaveBeenCalled());
    expect(mocks.listDirectory).not.toHaveBeenCalled();
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('оболочка выполнила'));
  });

  it('Escape внутри меню закрывает его, не передавая команду в App', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    rightClick(document.querySelector('[data-entry-path="/tmp/home/file-0"]'));
    // Первый активный пункт берём из DOM, а не по имени: доступное имя кнопки
    // включает подсказку значка «Функция подключена», и точное сравнение с ним
    // ломалось бы на каждой правке разметки меню.
    const menu = await screen.findByRole('menu');
    const first = menu.querySelector<HTMLButtonElement>('button[role="menuitem"]:not([disabled])');
    // Фокус уходит в меню сама: иначе стрелки и Escape не работали бы до клика.
    expect(first).toHaveFocus();

    fireEvent.keyDown(first as HTMLButtonElement, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(props.onMenuAction).not.toHaveBeenCalled();
  });

  it('правый клик по полю пути не открывает файловое меню', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    rightClick(screen.getByRole('textbox', { name: 'Путь' }));

    expect(screen.queryByRole('menu')).toBeNull();
    expect(props.onMenuAction).not.toHaveBeenCalled();
  });

  it('пустой список даёт меню каталога, а вставка гасится без буфера', async () => {
    mocks.listDirectory.mockImplementation(async () => ({ entries: [], total: 0, offset: 0, limit: 200 }));
    // Пустой каталог: плашку «Папка пуста» панель показывает только без строки
    // «на уровень вверх», поэтому родитель подменяется на пустой.
    mocks.parentDirectory.mockResolvedValue('');
    renderPanel();
    await screen.findByText('Папка пуста');

    rightClick(document.querySelector('[data-panel-menu="list"]'));

    const items = await screen.findAllByRole('menuitem');
    expect(items.some((item) => item.textContent?.includes('Создать каталог'))).toBe(true);
    const paste = items.find((item) => item.textContent?.includes('Вставить'));
    expect((paste as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('menuitem', { name: /Скопировать путь$/ })).toBeNull();
  });

  it('заполненный буфер включает «Вставить»', async () => {
    mocks.listDirectory.mockImplementation(async () => ({ entries: [], total: 0, offset: 0, limit: 200 }));
    mocks.parentDirectory.mockResolvedValue('');
    const onMenuAction = vi.fn();
    renderPanel({ clipboardFilled: true, onMenuAction });
    await screen.findByText('Папка пуста');

    rightClick(document.querySelector('[data-panel-menu="list"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Вставить/ }));

    // Хлебные крошки пункта: панель их не переопределяет.
    expect(onMenuAction).toHaveBeenCalledWith('clipboard.paste', ['Контекстное меню', 'Вставить']);
  });

  it('меню результата поиска наводит операцию на найденный путь и возвращает выделение', async () => {
    const onMenuAction = vi.fn();
    const { props } = renderPanel({ onMenuAction });
    await screen.findByText('file-0');
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск в панели' }), { target: { value: 'main' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Поиск в панели' }), { key: 'Enter' });
    await screen.findByText('main.rs');

    rightClick(document.querySelector('[data-search-hit-path="/tmp/home/src/main.rs"]'));
    await screen.findByRole('menu');
    // Цель живёт вне страницы списка: зеркало выделения подменяется на время меню.
    await waitFor(() => expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual(['/tmp/home/src/main.rs']));
    expect(screen.queryByRole('menuitem', { name: /^Переименовать/ })).toBeNull();

    fireEvent.click(screen.getByRole('menuitem', { name: /^Свойства/ }));
    expect(onMenuAction).toHaveBeenCalledWith('file.properties', expect.arrayContaining(['Контекстное меню']));
    // Правый клик сузил выделение результатов до этой строки — зеркало остаётся
    // на ней, а не возвращается к пустому выделению каталога.
    await waitFor(() => expect(lastSelection(props.onSelectionChange).map((item) => item.path)).toEqual(['/tmp/home/src/main.rs']));
    // Меню отдаёт в App ровно один пункт: служебные действия остаются в панели.
    expect(onMenuAction).toHaveBeenCalledTimes(1);
  });

  // TC 2.4: список результатов — рабочая панель. Её выделение уходит в то же
  // зеркало, из которого App берёт цели для F5/F6/Del/Ctrl+M.
  it('меню по выделенной строке результатов наводит операцию на всё выделение', async () => {
    const onMenuAction = vi.fn();
    const { props } = renderPanel({ onMenuAction });
    await screen.findByText('file-0');
    const input = screen.getByRole('textbox', { name: 'Поиск в панели' });
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('main.rs');

    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/readme.txt"]')!);
    fireEvent.click(document.querySelector('[data-search-hit-path="/tmp/home/src/main.rs"]')!, { ctrlKey: true });
    rightClick(document.querySelector('[data-search-hit-path="/tmp/home/src/main.rs"]'));
    await screen.findByRole('menu');

    // Две строки: переход и «Показать в каталоге» спорны, групповые операции — нет.
    expect(screen.queryByRole('menuitem', { name: /^Открыть/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Войти|Показать/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /^Групповое переименование/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /^Скопировать пути/ })).toBeTruthy();

    // Доступное имя пункта склеивает подпись и подсказку клавиш без пробела, поэтому «Копировать»
    // берём с опережением: простой префикс захватил бы «Копировать в буферCtrl+C».
    fireEvent.click(screen.getByRole('menuitem', { name: /^Копировать(?! )/ }));
    expect(onMenuAction).toHaveBeenCalledWith('file.copy', expect.arrayContaining(['Контекстное меню']));
    // Зеркало на момент команды содержит обе находки: операция идёт по выделению.
    await waitFor(() => expect(lastSelection(props.onSelectionChange)).toHaveLength(2));
  });

  it('SSH-панель не предлагает пунктов локальной оболочки', async () => {
    renderPanel();
    await screen.findByText('file-0');
    mocks.listDirectory.mockImplementation(async () => ({
      entries: [{ ...entry('app.log'), path: 'macmini:/var/log/app.log' }],
      total: 1,
      offset: 0,
      limit: 200,
    }));
    await act(async () => {
      fireEvent.change(screen.getByRole('textbox', { name: 'Путь' }), { target: { value: 'macmini:/var/log' } });
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Путь' }), { key: 'Enter' });
    });
    await screen.findByText('app.log');

    rightClick(document.querySelector('[data-entry-path="macmini:/var/log/app.log"]'));
    const items = await screen.findAllByRole('menuitem');

    expect(items.some((item) => item.textContent?.includes('Система'))).toBe(false);
    expect(items.some((item) => item.textContent?.includes('Хеш'))).toBe(false);
    expect(items.some((item) => item.textContent?.includes('Удалить навсегда'))).toBe(true);
  });

  it('меню вкладки закрывает другие вкладки, активную — запрещает', async () => {
    const onTabsChange = vi.fn();
    renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 1, onTabsChange });
    await screen.findByRole('button', { name: 'b' });

    rightClick(document.querySelectorAll('[data-tab-id]')[1]);
    await screen.findByRole('menu');
    expect((screen.getByRole('menuitem', { name: /Закрыть вкладку/ }) as HTMLButtonElement).disabled).toBe(true);

    rightClick(document.querySelectorAll('[data-tab-id]')[0]);
    fireEvent.click(await screen.findByRole('menuitem', { name: /Закрыть другие/ }));
    await waitFor(() => expect(onTabsChange).toHaveBeenLastCalledWith('left', [{ path: '/tmp/a', active: true }]));
  });

  it('меню вкладки переименовывает неактивную вкладку', async () => {
    renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 0 });
    await screen.findByRole('button', { name: 'b' });

    rightClick(document.querySelectorAll('[data-tab-id]')[1]);
    fireEvent.click(await screen.findByRole('menuitem', { name: /Переименовать вкладку/ }));

    const field = await screen.findByRole('textbox', { name: 'Имя вкладки /tmp/b' });
    fireEvent.change(field, { target: { value: 'Логи' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(screen.getByRole('button', { name: 'Логи' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
  });

  it('смена каталога закрывает открытое меню', async () => {
    renderPanel();
    await screen.findByText('file-0');
    rightClick(document.querySelector('[data-entry-path="/tmp/home/file-0"]'));
    await screen.findByRole('menu');

    fireEvent.change(screen.getByRole('textbox', { name: 'Путь' }), { target: { value: '/tmp' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Путь' }), { key: 'Enter' });

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});

describe('сравнение каталогов в панели (TC 2.11)', () => {
  function compareRow(name: string, verdict: CompareVerdict, over: Partial<CompareRow> = {}): CompareRow {
    return {
      path: `/tmp/home/${name}`,
      name,
      isDir: false,
      size: 9,
      modified: 2_000,
      readOnly: false,
      verdict,
      ...over,
    };
  }

  function sideData(rows: CompareRow[], over: Partial<CompareSide> = {}): CompareSide {
    return {
      root: '/tmp/home',
      rows,
      missing: [],
      counts: {
        same: rows.filter((item) => item.verdict === 'same').length,
        onlyHere: rows.filter((item) => item.verdict === 'only_here').length,
        newer: rows.filter((item) => item.verdict === 'newer').length,
        older: rows.filter((item) => item.verdict === 'older').length,
        sizeOnly: rows.filter((item) => item.verdict === 'size_only').length,
        conflict: rows.filter((item) => item.verdict === 'conflict').length,
        missingThere: 0,
      },
      truncated: false,
      ...over,
    };
  }

  /// Список панели и ответ сравнения намеренно расходятся: `four.txt` есть в
  /// различиях, но не загружен на страницу — по нему и проверяется, что отметка
  /// не зависит от прокрутки.
  const threeFiles = async (_path: string, query: { offset?: number }) => ({
    entries: [entry('one.txt'), entry('two.txt'), entry('three.txt')],
    total: 3,
    offset: query.offset ?? 0,
    limit: 200,
  });

  const rows = () => [
    compareRow('one.txt', 'same'),
    compareRow('two.txt', 'newer'),
    compareRow('three.txt', 'size_only'),
    compareRow('four.txt', 'only_here'),
  ];

  const shownPaths = () =>
    Array.from(document.querySelectorAll('[data-entry-path]'), (node) => node.getAttribute('data-entry-path'));

  const marked = (name: string) =>
    document.querySelector(`[data-entry-path="/tmp/home/${name}"]`)?.getAttribute('aria-selected');

  it('отмечает различия всего каталога, а не загруженной страницы', async () => {
    mocks.listDirectory.mockImplementation(threeFiles);
    const panel = renderPanel();
    await screen.findByText('three.txt');
    panel.props.onSelectionChange.mockClear();

    panel.rerender(
      <FilePanel
        {...panel.props}
        compare={{ data: sideData(rows()), deep: false, hideSame: false, token: 5 }}
      />,
    );

    await waitFor(() =>
      expect(lastSelection(panel.props.onSelectionChange).map((item) => item.path)).toEqual([
        '/tmp/home/two.txt',
        '/tmp/home/four.txt',
      ]),
    );
    // Строка знает вердикт: по нему панель рисует отметку и подпись различия.
    expect(document.querySelector('[data-entry-path="/tmp/home/two.txt"]')?.getAttribute('data-compare')).toBe('newer');
    expect(marked('two.txt')).toBe('true');
    // «совпадает» и «размер разный при том же времени» донор не отмечает.
    expect(marked('one.txt')).toBe('false');
    expect(marked('three.txt')).toBe('false');
    expect(document.querySelector('[data-entry-path="/tmp/home/three.txt"]')?.textContent).toContain('размер ≠');
    // Вне страницы объект собирается из строки сравнения: иначе `F5` перенёс бы
    // только видимую часть различий.
    expect(lastSelection(panel.props.onSelectionChange)[1]).toMatchObject({
      name: 'four.txt',
      size: 9,
      modified: 2_000,
      isDir: false,
    });
    // Различия не подменяют скоуп «выделен весь каталог»: операция берёт ровно
    // помеченные объекты.
    expect(panel.props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({ scope: undefined }));
    expect(panel.props.onLog).toHaveBeenCalledWith(expect.stringContaining('отмечено 2'), 'info');
    expect(screen.getByRole('button', { name: 'К следующему отличию' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Снять сравнение' })).toBeTruthy();
  });

  it('«скрыть одинаковые» убирает из списка только совпавшие строки', async () => {
    mocks.listDirectory.mockImplementation(threeFiles);
    const panel = renderPanel();
    await screen.findByText('three.txt');

    panel.rerender(
      <FilePanel {...panel.props} compare={{ data: sideData(rows()), deep: false, hideSame: false, token: 6 }} />,
    );
    await waitFor(() => expect(shownPaths()).toHaveLength(3));
    expect(shownPaths()).toEqual(['/tmp/home/one.txt', '/tmp/home/two.txt', '/tmp/home/three.txt']);

    panel.rerender(
      <FilePanel {...panel.props} compare={{ data: sideData(rows()), deep: false, hideSame: true, token: 6 }} />,
    );

    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/two.txt', '/tmp/home/three.txt']));
    // Тот же токен: режим меняет вид, а не отметку, и выделение остаётся.
    expect(lastSelection(panel.props.onSelectionChange).map((item) => item.path)).toEqual([
      '/tmp/home/two.txt',
      '/tmp/home/four.txt',
    ]);
  });

  it('под «скрыть одинаковые» позиция и размер тоже по показанным строкам', async () => {
    mocks.listDirectory.mockImplementation(threeFiles);
    const panel = renderPanel();
    await screen.findByText('three.txt');

    // Скрыта средняя строка: позиция обязана считаться по показанному списку, а
    // размер — по его длине, иначе читатель объявляет третий объект каталога
    // четвёркой (#254 (в)).
    panel.rerender(
      <FilePanel
        {...panel.props}
        compare={{
          data: sideData([
            compareRow('one.txt', 'newer'),
            compareRow('two.txt', 'same'),
            compareRow('three.txt', 'size_only'),
          ]),
          deep: false,
          hideSame: true,
          token: 11,
        }}
      />,
    );
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/one.txt', '/tmp/home/three.txt']));

    expect(screen.getByRole('option', { name: /one\.txt/ })).toHaveAttribute('aria-posinset', '1');
    expect(screen.getByRole('option', { name: /one\.txt/ })).toHaveAttribute('aria-setsize', '2');
    expect(screen.getByRole('option', { name: /three\.txt/ })).toHaveAttribute('aria-posinset', '2');
    expect(screen.getByRole('option', { name: /three\.txt/ })).toHaveAttribute('aria-setsize', '2');
  });

  it('снятие сравнения убирает свои отметки и оставляет ручное выделение', async () => {
    mocks.listDirectory.mockImplementation(threeFiles);
    const panel = renderPanel();
    await screen.findByText('three.txt');
    fireEvent.click(screen.getByRole('option', { name: /one\.txt/ }));

    panel.rerender(
      <FilePanel {...panel.props} compare={{ data: sideData(rows()), deep: false, hideSame: false, token: 8 }} />,
    );
    await waitFor(() =>
      expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name)).toEqual([
        'one.txt',
        'two.txt',
        'four.txt',
      ]),
    );

    panel.rerender(<FilePanel {...panel.props} compare={undefined} />);

    await waitFor(() =>
      expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name)).toEqual(['one.txt']),
    );
    expect(shownPaths()).toEqual(['/tmp/home/one.txt', '/tmp/home/two.txt', '/tmp/home/three.txt']);
    expect(screen.queryByText(/Сравнение каталогов/)).toBeNull();
  });

  it('ответ про другой каталог не трогает список и объясняет почему', async () => {
    mocks.listDirectory.mockImplementation(threeFiles);
    const panel = renderPanel();
    await screen.findByText('three.txt');

    panel.rerender(
      <FilePanel
        {...panel.props}
        compare={{ data: sideData(rows(), { root: '/tmp/other' }), deep: true, hideSame: true, token: 9 }}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(shownPaths()).toEqual(['/tmp/home/one.txt', '/tmp/home/two.txt', '/tmp/home/three.txt']);
    expect(lastSelection(panel.props.onSelectionChange)).toHaveLength(0);
    expect(screen.queryByText(/Сравнение каталогов/)).toBeNull();
    expect(panel.props.onLog).toHaveBeenCalledWith(
      'Левая панель: сравнение относится к «/tmp/other» — отметка встанет, когда этот каталог откроется',
      'info',
    );
  });

  it('плашка ведёт курсор по отличиям и отдаёт режимы панели, а не App', async () => {
    // Четыре строки, три из них отмечены: с двумя различиями шаг вперёд и шаг
    // назад дают один и тот же ответ, и перепутанное направление осталось бы незамеченным.
    const fourFiles = async (_path: string, query: { offset?: number }) => ({
      entries: [entry('one.txt'), entry('two.txt'), entry('three.txt'), entry('four.txt')],
      total: 4,
      offset: query.offset ?? 0,
      limit: 200,
    });
    mocks.listDirectory.mockImplementation(fourFiles);
    const onCompareClear = vi.fn();
    const onCompareHideSame = vi.fn();
    const panel = renderPanel({ onCompareClear, onCompareHideSame });
    await screen.findByText('four.txt');

    const cursorPath = () => document.querySelector('[data-cursor]')?.getAttribute('data-entry-path');
    expect(cursorPath()).toBe('/tmp/home/one.txt');

    panel.rerender(
      <FilePanel
        {...panel.props}
        compare={{
          data: sideData([
            compareRow('one.txt', 'same'),
            compareRow('two.txt', 'newer'),
            compareRow('three.txt', 'conflict'),
            compareRow('four.txt', 'only_here'),
          ]),
          deep: false,
          hideSame: false,
          token: 11,
        }}
      />,
    );
    await waitFor(() => expect(screen.queryAllByText(/Сравнение каталогов/).length).toBeGreaterThan(0));

    // Обход идёт по отмеченным строкам и не трогает выделение: у донора переход
    // по отличиям переставляет курсор, а отметки остаются рабочей выборкой.
    fireEvent.click(screen.getByRole('button', { name: 'К следующему отличию' }));
    expect(cursorPath()).toBe('/tmp/home/two.txt');
    fireEvent.click(screen.getByRole('button', { name: 'К следующему отличию' }));
    expect(cursorPath()).toBe('/tmp/home/three.txt');
    fireEvent.click(screen.getByRole('button', { name: 'К предыдущему отличию' }));
    expect(cursorPath()).toBe('/tmp/home/two.txt');
    // Назад от второй строки — не первая (она совпала), а последняя отмеченная:
    // обход круговой, как у донора.
    fireEvent.click(screen.getByRole('button', { name: 'К предыдущему отличию' }));
    expect(cursorPath()).toBe('/tmp/home/four.txt');
    expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name)).toEqual([
      'two.txt',
      'three.txt',
      'four.txt',
    ]);

    // Режимы скрытия и снятия живут в App: панель рисует ответ, но не решает,
    // какой корень и какой токен в него придёт.
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть одинаковые' }));
    expect(onCompareHideSame).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Снять сравнение' }));
    expect(onCompareClear).toHaveBeenCalledOnce();
    expect(panel.props.onMenuAction).not.toHaveBeenCalled();
  });

  it('отметки сравнения снимают режим «выделен весь каталог», не трогая ручное выделение', async () => {
    mocks.listDirectory.mockImplementation(threeFiles);
    const panel = renderPanel();
    await screen.findByText('three.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(panel.props.onSelectionChange).toHaveBeenLastCalledWith(
        'left',
        // Скоуп «выделен весь каталог» — объект с маской и числом объектов, а не
        // строка: по нему операция разворачивает пути за загруженной страницей.
        expect.objectContaining({ scope: expect.objectContaining({ total: 3 }) }),
      ),
    );

    panel.rerender(
      <FilePanel
        {...panel.props}
        compare={{
          data: sideData([
            compareRow('one.txt', 'same'),
            compareRow('two.txt', 'newer'),
            compareRow('three.txt', 'conflict'),
          ]),
          deep: false,
          hideSame: false,
          token: 13,
        }}
      />,
    );

    // Ручное выделение остаётся, к нему добавляются различия: `one.txt` совпал, но
    // пользователь отметил его сам до `Shift`+`F2`.
    await waitFor(() =>
      expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name)).toEqual([
        'one.txt',
        'two.txt',
        'three.txt',
      ]),
    );
    // А вот скоуп снимается: иначе `F5` ушёл бы по всему каталогу, тогда как в
    // журнале честное «отмечено 2», и число объектов не значилось бы ни в одном из наборов.
    expect(panel.props.onSelectionChange).toHaveBeenLastCalledWith(
      'left',
      expect.objectContaining({ scope: undefined }),
    );
  });
});

// TC 2.6: режим содержимого идёт другим обходчиком, но выдаёт тот же список
// находок: панели важны те же выделение, перетаскивание и `SAVELIST`, поэтому
// проверяем здесь именно маршрутизацию запроса, ключи прогонов и правку списка.
describe('панель в режиме поиска по содержимому (TC 2.6)', () => {
  const contentRequest = (over: Partial<SearchRequest> = {}): SearchRequest => ({
    roots: ['/tmp/left', '/tmp/right'],
    query: '*.log; !vendor',
    showHidden: false,
    filter: emptySearchFilter(),
    content: {
      pattern: 'закат',
      fixed: true,
      caseSensitive: false,
      wholeWord: false,
      includeMasks: ['*.log'],
      excludeMasks: ['vendor'],
      excludeDirs: ['node_modules'],
    },
    ...over,
  });

  const contentOutcome = (over: Partial<ContentResult> = {}): ContentResult => ({
    hits: [],
    truncated: false,
    cancelled: false,
    partial: false,
    notes: [],
    notesDropped: 0,
    ...over,
  });

  const linesShown = () => Array.from(
    document.querySelectorAll('[data-content-line]'),
    (node) => node.getAttribute('data-content-line'),
  );
  const pathsShown = () => Array.from(
    document.querySelectorAll('[data-search-hit-path]'),
    (node) => node.getAttribute('data-search-hit-path'),
  );

  async function startWith(request: SearchRequest) {
    const panel = renderPanel();
    await screen.findByText('file-0');
    panel.rerender(<FilePanel {...panel.props} searchCommand={{ side: 'left', request, token: 5 }} />);
    return panel;
  }

  beforeEach(() => {
    // По умолчанию обходчик отдаёт по находке на корень и завершается без
    // замечаний: отдельный тест подменяет выдачу, когда важен исход прогона.
    mocks.searchContent.mockReset().mockImplementation(
      async (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        const hits: ContentHit[] = [{ path: `${query.root}/закат.log`, line: 3, text: 'вечерний закат  ' }];
        onBatch({ requestId, root: query.root, hits, found: hits.length, done: false });
        return contentOutcome({ hits });
      },
    );
    mocks.cancelContentSearch.mockReset().mockResolvedValue(true);
  });

  it('режим содержимого ведёт обходчик по содержимому, а не обход имён', async () => {
    const panel = await startWith(contentRequest());
    await waitFor(() => expect(mocks.searchContent).toHaveBeenCalledTimes(2));
    expect(mocks.searchDirectory, 'обычный обход в этом режиме не запускается').not.toHaveBeenCalled();
    // Корень подставляется на каждый прогон, остальные поля — из диалога как есть.
    expect(mocks.searchContent.mock.calls[0][0]).toEqual({
      root: '/tmp/left', pattern: 'закат', fixed: true, caseSensitive: false, wholeWord: false,
      includeMasks: ['*.log'], excludeMasks: ['vendor'], excludeDirs: ['node_modules'],
    });
    expect(mocks.searchContent.mock.calls[1][0].root).toBe('/tmp/right');
    // Реестр бэкенда хранит один процесс на ключ: `id:номер` корня, иначе второй
    // прогон перезаписал бы первый и остался бы живым после «отмены».
    const keys = mocks.searchContent.mock.calls.map((call) => call[1] as string);
    expect(keys.map((key) => key.split(':').pop())).toEqual(['0', '1']);
    expect(new Set(keys.map((key) => key.split(':')[0])).size).toBe(1);
    panel.unmount();
  });

  it('находки разных корней склеиваются в один список с совпадениями под файлом', async () => {
    await startWith(contentRequest());
    expect(await screen.findByText(/Содержимое файлов в \/tmp\/left/)).toBeTruthy();
    expect(screen.getByText(/образец «закат»/)).toBeTruthy();
    expect(screen.getByText(/корней 2/)).toBeTruthy();
    // Обходчик по содержимому просмотренных объектов не считает — счётчик другой.
    expect(screen.getByText('совпадений 2 · файлов 2')).toBeTruthy();
    expect(pathsShown()).toEqual(['/tmp/left/закат.log', '/tmp/right/закат.log']);
    expect(linesShown()).toEqual(['3', '3']);
    // Список называется образцом содержимого, а не маской имени: «совпадения в
    // содержимом «*.log»» обещала бы найти маску внутри файла.
    expect(screen.getByRole('listbox', { name: /Совпадения в содержимом «закат»/ })).toBeTruthy();
    expect(document.querySelector('[data-content-line="3"]')?.textContent).toContain('вечерний закат');
    expect(document.querySelector('[data-content-line="3"]')?.textContent, 'хвостовые пробелы не нужны').not.toMatch(/закат  $/);
    // Металюдейность находки показана прочерком, а не выдуманным значением.
    expect(document.querySelector('[data-search-hit-path="/tmp/left/закат.log"]')?.textContent).toContain('—');
  });

  it('лишние совпадения файла прячутся за капом и считаются в плашке', async () => {
    mocks.searchContent.mockImplementation(
      async (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        const hits: ContentHit[] = [1, 2, 3, 4, 5].map((line) => ({
          path: '/tmp/left/а.log', line, text: `строка ${line}`,
        }));
        onBatch({ requestId, root: query.root, hits, found: hits.length, done: false });
        return contentOutcome({ hits });
      },
    );
    await startWith(contentRequest({ roots: ['/tmp/left'] }));
    expect(await screen.findByText('совпадений 5 · файлов 1')).toBeTruthy();
    // Кап — часть раскладки виртуального списка: выше трёх строк файл не растёт.
    expect(linesShown()).toEqual(['1', '2', '3']);
    // Строка обязана вырасти на свои совпадения: без надбавки текст залез бы под
    // следующую строку, а виртуализация посчитала бы высоту чужого ряда.
    // 28 — высота ряда файла, 17 — `CONTENT_LINE_HEIGHT` совпадения.
    const row = document.querySelector('[data-search-hit-path="/tmp/left/а.log"]') as HTMLElement;
    expect(row.style.height).toBe(`${28 + 3 * 17}px`);
    expect(document.querySelector('[data-content-hidden]')?.getAttribute('data-content-hidden')).toBe('2');
    expect(screen.getByText('+2')).toBeTruthy();
    expect(pathsShown()).toEqual(['/tmp/left/а.log']);
  });

  it('несколько пакетов одного корня не удваивают строку файла', async () => {
    mocks.searchContent.mockImplementation(
      async (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        const first: ContentHit[] = [{ path: '/tmp/left/а.log', line: 1, text: 'раз' }];
        const second: ContentHit[] = [
          { path: '/tmp/left/а.log', line: 1, text: 'раз' },
          { path: '/tmp/left/а.log', line: 2, text: 'два' },
        ];
        onBatch({ requestId, root: query.root, hits: first, found: 1, done: false });
        onBatch({ requestId, root: query.root, hits: second, found: 2, done: false });
        return contentOutcome({ hits: [...first, ...second] });
      },
    );
    await startWith(contentRequest({ roots: ['/tmp/left'] }));
    // Три строки пришли, а совпадений два: счётчик считается по списку.
    expect(await screen.findByText('совпадений 2 · файлов 1')).toBeTruthy();
    expect(linesShown(), 'повтор той же строки — не второе совпадение').toEqual(['1', '2']);
    expect(document.querySelector('[data-content-hidden]')).toBeNull();
    expect(pathsShown()).toEqual(['/tmp/left/а.log']);
  });

  it('отмена закрывает все прогоны запроса и оставляет показанное', async () => {
    let release: ((value: ContentResult) => void) | null = null;
    const started: string[] = [];
    mocks.searchContent.mockImplementation(
      (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        started.push(requestId);
        onBatch({
          requestId,
          root: query.root,
          hits: [{ path: `${query.root}/а.log`, line: 1, text: 'закат' }],
          found: 1,
          done: false,
        });
        return new Promise<ContentResult>((resolve) => { release = resolve; });
      },
    );
    const panel = await startWith(contentRequest());
    await waitFor(() => expect(mocks.searchContent).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(mocks.cancelContentSearch).toHaveBeenCalledTimes(1);
    expect(mocks.cancelContentSearch).toHaveBeenCalledWith(started[0]);
    expect(mocks.cancelLocalSearch, 'ключ содержимого не отдаётся отменыю имён').not.toHaveBeenCalled();
    // Второй корень под отменой не запускается: показанное остаётся, а не растёт.
    act(() => release?.(contentOutcome({ cancelled: true })));
    expect(await screen.findByText(/обход остановлен вручную/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Отмена' })).toBeNull());
    expect(mocks.searchContent).toHaveBeenCalledTimes(1);
    expect(pathsShown()).toEqual(['/tmp/left/а.log']);
    panel.unmount();
  });

  it('предел и замечания обходчика называются в плашке, а не молчат', async () => {
    mocks.searchContent.mockImplementation(
      async (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        onBatch({
          requestId,
          root: query.root,
          hits: [{ path: '/tmp/left/а.log', line: 7, text: 'закат' }],
          found: 1,
          done: false,
        });
        return contentOutcome({
          truncated: true,
          partial: true,
          notes: ['skip: /tmp/left/диск', 'binary file matches /tmp/left/б.bin'],
          notesDropped: 4,
        });
      },
    );
    await startWith(contentRequest({ roots: ['/tmp/left'] }));
    const note = await screen.findByText(/Результат неполный/);
    expect(note.textContent).toContain('достигнут предел совпадений');
    expect(note.textContent).toContain('часть файлов не читалась');
    expect(note.textContent).toContain('skip: /tmp/left/диск');
    expect(note.textContent).toContain('ещё 4');
    // Находка при этом остаётся в списке: плашка про неполноту, а не про пустоту.
    expect(linesShown()).toEqual(['7']);
  });

  it('журнал обрезается тремя строками и считает спрятанные', async () => {
    mocks.searchContent.mockImplementation(
      async (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        onBatch({
          requestId,
          root: query.root,
          hits: [{ path: '/tmp/left/а.log', line: 2, text: 'закат' }],
          found: 1,
          done: false,
        });
        return contentOutcome({
          partial: true,
          notes: ['пропуск а', 'пропуск б', 'пропуск в', 'пропуск г', 'пропуск д'],
          notesDropped: 1,
        });
      },
    );
    await startWith(contentRequest({ roots: ['/tmp/left'] }));
    const note = await screen.findByText(/Обходчик:/);
    expect(note.textContent).toContain('пропуск а / пропуск б / пропуск в');
    expect(note.textContent, 'четвёртая строка уже не помещается').not.toContain('пропуск г');
    // «ещё» = обрезанные здесь плюс отброшенные бэкендом: 2 + 1. Иначе число
    // описывало бы только половину спрятанного журнала.
    expect(note.textContent).toContain('ещё 3');
  });

  it('отменённый вне панели прогон не поднимает следующий корень', async () => {
    const started: string[] = [];
    mocks.searchContent.mockImplementation(
      async (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        started.push(requestId);
        onBatch({
          requestId,
          root: query.root,
          hits: [{ path: `${query.root}/а.log`, line: 1, text: 'закат' }],
          found: 1,
          done: false,
        });
        // Первый корень закрылся сам (процесс убит вне панели), второй ещё жив.
        return contentOutcome({ cancelled: started.length === 1 });
      },
    );
    const panel = await startWith(contentRequest());
    expect(await screen.findByText(/обход остановлен вручную/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Отмена' })).toBeNull());
    expect(started, 'под отменённым первым корнем второй не запускается').toEqual([
      expect.stringMatching(/:0$/),
    ]);
    expect(mocks.cancelContentSearch, 'панель ничего не отменяла — ключи не закрываются заново').not.toHaveBeenCalled();
    expect(pathsShown()).toEqual(['/tmp/left/а.log']);
    panel.unmount();
  });

  it('перезапуск закрывает прежний обходчик, а не оставляет его читать диск', async () => {
    const keys: string[] = [];
    mocks.searchContent.mockImplementation(
      (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        keys.push(requestId);
        onBatch({
          requestId,
          root: query.root,
          hits: [{ path: `${query.root}/а.log`, line: 1, text: 'закат' }],
          found: 1,
          done: false,
        });
        // Ответ висит: прогон живёт процессом, пока его явно не закроют.
        return new Promise<ContentResult>(() => {});
      },
    );
    const panel = await startWith(contentRequest({ roots: ['/tmp/left'] }));
    await waitFor(() => expect(keys).toHaveLength(1));
    panel.rerender(<FilePanel {...panel.props} searchCommand={{ side: 'left', request: contentRequest({ roots: ['/tmp/left'] }), token: 6 }} />);
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0].split(':')[0], 'новый запуск — новый запрос').not.toBe(keys[1].split(':')[0]);
    expect(mocks.cancelContentSearch).toHaveBeenCalledWith(keys[0]);
    panel.unmount();
  });

  it('упавший обходчик не оставляет панель в «идёт поиск»', async () => {
    mocks.searchContent.mockRejectedValueOnce(new Error('grep не найден'));
    const panel = await startWith(contentRequest());
    expect(await screen.findByText(/grep не найден/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Отмена' })).toBeNull());
    panel.unmount();
  });

  it('«Перезапустить обход» повторяет запрос содержимого с новыми ключами', async () => {
    const panel = await startWith(contentRequest({ roots: ['/tmp/left'] }));
    await screen.findByText('совпадений 1 · файлов 1');
    // Только правка: новый объект `searchCommand` поднял бы второй обход, и число
    // вызовов перестало бы описывать именно перезапуск.
    panel.rerender(<FilePanel {...panel.props}
      searchPatch={{ token: 2, patch: { removed: [], renamed: [], touched: ['/tmp/left'], incomplete: true } }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Перезапустить обход' }));
    await waitFor(() => expect(mocks.searchContent).toHaveBeenCalledTimes(2));
    const before = mocks.searchContent.mock.calls[0][1] as string;
    const after = mocks.searchContent.mock.calls[1][1] as string;
    expect(after, 'новый прогон — новый ключ, иначе отмена снимет прошлый реестр').not.toBe(before);
    expect(mocks.searchContent.mock.calls[1][0].root).toBe('/tmp/left');
    // Плашка относится к конкретному списку: свежий обход её снимает.
    await waitFor(() => expect(screen.queryByText(/мог разойтись с диском/)).toBeNull());
    panel.unmount();
  });

  it('правка не теряется, если список подменён в том же рендере', async () => {
    const panel = await startWith(contentRequest({ roots: ['/tmp/left'] }));
    await screen.findByText('совпадений 1 · файлов 1');
    // Новый токен команды поднимает второй обход в той же порции эффектов, где
    // приходит правка списка: правка обязана дождаться его результата — иначе она
    // уходит в отменённый обход, а свежий список показывается не помеченным.
    let round = 0;
    mocks.searchContent.mockImplementation(
      async (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        round += 1;
        const hits: ContentHit[] = [{ path: `${query.root}/второй-${round}.log`, line: 9, text: 'закат' }];
        onBatch({ requestId, root: query.root, hits, found: hits.length, done: false });
        return contentOutcome({ hits });
      },
    );
    panel.rerender(<FilePanel {...panel.props}
      searchCommand={{ side: 'left', request: contentRequest({ roots: ['/tmp/left'] }), token: 6 }}
      searchPatch={{ token: 2, patch: { removed: [], renamed: [], touched: ['/tmp/left'], incomplete: true } }} />);
    await waitFor(() => expect(pathsShown()).toEqual(['/tmp/left/второй-1.log']));
    expect(await screen.findByText(/мог разойтись с диском/), 'правка догнала новый список').toBeTruthy();
    expect(screen.getByRole('button', { name: 'Перезапустить обход' })).toBeTruthy();
    panel.unmount();
  });

  // Правка списка после задачи (TC 2.4) обязана догонять и карту совпадений:
  // переименованный файл без строк читался бы как файл без находок.
  it('правка после задачи переносит совпадения на новый путь', async () => {
    const panel = await startWith(contentRequest({ roots: ['/tmp/left'] }));
    await screen.findByText('совпадений 1 · файлов 1');
    panel.rerender(<FilePanel {...panel.props}
      searchCommand={{ side: 'left', request: contentRequest({ roots: ['/tmp/left'] }), token: 5 }}
      searchPatch={{
        token: 9,
        patch: {
          removed: [],
          renamed: [{ from: '/tmp/left/закат.log', to: '/tmp/left/закат-2.log' }],
          touched: ['/tmp/left'],
          incomplete: false,
        },
      }} />);
    await waitFor(() => expect(pathsShown()).toEqual(['/tmp/left/закат-2.log']));
    expect(linesShown(), 'строки остались на новом пути').toEqual(['3']);
    expect(screen.getByText('закат-2.log')).toBeTruthy();
  });

  it('удалённый файл уходит из списка вместе со своими строками', async () => {
    mocks.searchContent.mockImplementation(
      async (query: ContentQuery, requestId: string, onBatch: (batch: ContentBatch) => void) => {
        const hits: ContentHit[] = [
          { path: '/tmp/left/а.log', line: 1, text: 'раз' },
          { path: '/tmp/left/б.log', line: 2, text: 'два' },
        ];
        onBatch({ requestId, root: query.root, hits, found: hits.length, done: false });
        return contentOutcome({ hits });
      },
    );
    const panel = await startWith(contentRequest({ roots: ['/tmp/left'] }));
    await screen.findByText('совпадений 2 · файлов 2');
    panel.rerender(<FilePanel {...panel.props}
      searchCommand={{ side: 'left', request: contentRequest({ roots: ['/tmp/left'] }), token: 5 }}
      searchPatch={{
        token: 3,
        patch: { removed: ['/tmp/left/б.log'], renamed: [], touched: [], incomplete: false },
      }} />);
    await waitFor(() => expect(pathsShown()).toEqual(['/tmp/left/а.log']));
    expect(linesShown()).toEqual(['1']);
  });
});

describe('дерево каталогов в панели (TC 2.9, проводка `Ctrl+F8`)', () => {
  const treeLevel = (path: string, names: string[]) => ({
    path,
    canonical: path,
    dirs: names.map((name) => ({ name, path: `${path}/${name}`, hidden: name.startsWith('.') })),
    total: names.length,
    truncated: false,
    hiddenSkipped: 0,
  });
  const tree = () => document.querySelector('[data-tree-shell]');
  const treeRows = () => Array.from(document.querySelectorAll('[data-tree-row]')).map((row) => row.getAttribute('data-tree-row'));
  const command = (token: number): PanelCommand => ({ side: 'left', kind: 'tree', token });

  beforeEach(() => {
    mocks.treeChildren.mockReset().mockImplementation(
      (path: string) => Promise.resolve(treeLevel(path, ['ветка', '.скрытая'])) as Promise<TreeLevel>,
    );
  });

  it('команда tree вытесняет список и наследует галку скрытых', async () => {
    const { props } = renderPanel({ panelCommand: command(1) });
    await waitFor(() => expect(treeRows()).toEqual(['/tmp/home', '/tmp/home/ветка', '/tmp/home/.скрытая']));
    expect(screen.queryByText('file-0'), 'дерево заняло место списка').toBeNull();
    // Галка панели уходит в обходчик: дерево показывает те же ветки, что и список.
    expect(mocks.treeChildren).toHaveBeenCalledWith('/tmp/home', true);
    expect(props.onLog).toHaveBeenCalledWith('Левая панель: дерево каталогов', 'info');
  });

  it('повторная команда возвращает список файлов', async () => {
    const { rerender, props } = renderPanel({ panelCommand: command(1) });
    await waitFor(() => expect(tree()).not.toBeNull());
    rerender(<FilePanel {...props} panelCommand={command(2)} />);
    await waitFor(() => expect(tree()).toBeNull());
    expect(await screen.findByText('file-0')).toBeInTheDocument();
    expect(props.onLog).toHaveBeenLastCalledWith('Левая панель: список файлов', 'info');
  });

  it('Esc в дереве возвращает список', async () => {
    renderPanel({ panelCommand: command(1) });
    await waitFor(() => expect(tree()).not.toBeNull());
    fireEvent.keyDown(tree()!, { key: 'Escape' });
    await waitFor(() => expect(tree()).toBeNull());
    expect(await screen.findByText('file-0')).toBeInTheDocument();
  });

  it('выбор узла открывает каталог и закрывает дерево', async () => {
    renderPanel({ panelCommand: command(1) });
    await waitFor(() => expect(treeRows()).toHaveLength(3));
    fireEvent.doubleClick(document.querySelector('[data-tree-row="/tmp/home/ветка"]')!);
    await waitFor(() => expect(tree()).toBeNull());
    expect(mocks.listDirectory.mock.calls.map((call) => call[0])).toContain('/tmp/home/ветка');
    expect(await screen.findByText('file-0')).toBeInTheDocument();
  });

  it('правка после задачи доходит до дерева', async () => {
    const { rerender, props } = renderPanel({ panelCommand: command(1) });
    await waitFor(() => expect(treeRows()).toHaveLength(3));
    // Снимается узел: пока ветка не раскрыта, её нет в состоянии, и счётчик
    // узлов не меняется — правка задевает только список детей корня.
    fireEvent.click(document.querySelector('[data-tree-toggle="/tmp/home/ветка"]')!);
    await waitFor(() => expect(treeRows()).toHaveLength(5));
    rerender(
      <FilePanel
        {...props}
        searchPatch={{ patch: { ...emptyPatch(), removed: ['/tmp/home/ветка'] }, token: 5 }}
      />,
    );
    await waitFor(() => expect(treeRows()).toEqual(['/tmp/home', '/tmp/home/.скрытая']));
    expect(props.onLog).toHaveBeenCalledWith('дерево каталогов: правка после задачи — снято узлов: 1', 'info');
  });

  it('смена галки скрытых в панели перечитывает дерево', async () => {
    const { rerender, props } = renderPanel({ panelCommand: command(1), showHidden: false });
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenLastCalledWith('/tmp/home', false));
    rerender(<FilePanel {...props} showHidden />);
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenLastCalledWith('/tmp/home', true));
    expect(tree(), 'дерево остаётся открытым — перечитывание не закрывает режим').not.toBeNull();
  });

  it('на удалённой панели дерево не открывается', async () => {
    const { rerender, props } = renderPanel({ initialPaths: ['macmini:/tmp/filer-x-check'] });
    // Ждём, пока панель реально встанет на удалённый путь: гейт читает текущий путь.
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={command(1)} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(tree(), 'рекурсия по SSH — отдельная задача (#205)').toBeNull();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: дерево каталогов доступно только для локальных каталогов',
      'warning',
    );
    expect(mocks.treeChildren).not.toHaveBeenCalled();
  });
});

describe('история каталогов в панели (TC 3.10)', () => {
  // Повторный вход отдаётся из кэша каталога, поэтому ждать вызова
  // `listDirectory` нельзя: он молчит. Дождаться надо видимого состояния —
  // метки активной вкладки, которая меняется вместе с применённой страницей.
  const activeLabel = () => Array.from(document.querySelectorAll('[data-tab-id]'))
    .find((node) => node.getAttribute('data-active') === 'true')
    ?.textContent ?? '';
  const enter = async (path: string) => {
    const field = screen.getByRole('textbox', { name: 'Путь' });
    fireEvent.change(field, { target: { value: path } });
    fireEvent.keyDown(field, { key: 'Enter' });
    const leaf = path.split('/').filter(Boolean).at(-1) ?? path;
    await waitFor(() => expect(activeLabel()).toContain(leaf));
  };
  const rows = () => Array.from(document.querySelectorAll('[data-history-row]')).map((node) => node.getAttribute('data-history-row'));
  const visitsOf = (path: string) => document.querySelector(`[data-history-row="${path}"] [data-history-visits]`)?.textContent;

  it('команда history-recent показывает посещённые каталоги от свежего входа', async () => {
    const { props, rerender } = renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByRole('button', { name: 'a' });
    await enter('/tmp/b');
    await enter('/tmp/a');
    rerender(<FilePanel {...props} panelCommand={{ side: 'left', kind: 'history-recent', token: 1 }} />);
    await screen.findByRole('dialog', { name: 'История каталогов' });
    expect(rows()).toEqual(['/tmp/a', '/tmp/b']);
    expect(visitsOf('/tmp/a')).toBe('2');
    expect(visitsOf('/tmp/b')).toBe('1');
  });

  it('history-frequent ставит число входов выше свежести', async () => {
    const { props, rerender } = renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByRole('button', { name: 'a' });
    await enter('/tmp/b');
    await enter('/tmp/a');
    fireEvent.click(screen.getByTitle('На уровень вверх'));
    await waitFor(() => expect(activeLabel()).toBe('tmp'));

    rerender(<FilePanel {...props} panelCommand={{ side: 'left', kind: 'history-frequent', token: 1 }} />);
    await screen.findByRole('dialog', { name: 'Часто используемые каталоги' });
    // Входы: /tmp/a — два, /tmp/b и /tmp — по одному. «Недавние» начали бы со
    // свежего /tmp; здесь первым стоит /tmp/a, а ничья частот решается
    // последним входом: /tmp свеж, чем /tmp/b.
    expect(rows()).toEqual(['/tmp/a', '/tmp', '/tmp/b']);
  });

  it('Tab в окне переключает список, журнал остаётся тем же', async () => {
    const { props, rerender } = renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByRole('button', { name: 'a' });
    await enter('/tmp/b');
    rerender(<FilePanel {...props} panelCommand={{ side: 'left', kind: 'history-recent', token: 1 }} />);
    const dialog = await screen.findByRole('dialog', { name: 'История каталогов' });

    fireEvent.keyDown(dialog, { key: 'Tab' });
    await screen.findByRole('dialog', { name: 'Часто используемые каталоги' });
    // Равная частота (по одному входу) решается последним входом: /tmp/b свеж.
    expect(rows()).toEqual(['/tmp/b', '/tmp/a']);
    expect(dialog.getAttribute('data-cursor-path')).toBe('/tmp/b');
  });

  it('Enter в окне ведёт в каталог под курсором и закрывает окно', async () => {
    const onTabsChange = vi.fn();
    const { props, rerender } = renderPanel({ initialPaths: ['/tmp/a'], onTabsChange });
    await screen.findByRole('button', { name: 'a' });
    await enter('/tmp/b');
    await enter('/tmp/a');
    rerender(<FilePanel {...props} panelCommand={{ side: 'left', kind: 'history-recent', token: 1 }} />);
    const dialog = await screen.findByRole('dialog', { name: 'История каталогов' });

    fireEvent.keyDown(dialog, { key: 'ArrowDown' });
    expect(dialog.getAttribute('data-cursor-path')).toBe('/tmp/b');
    fireEvent.keyDown(dialog, { key: 'Enter' });

    // Счётчики проверяются именно здесь, а не в полоске: этот вход — четвёртый
    // в панели, и журнал обязан показать по два входа в каждый каталог. Строка
    // `cursor` — имя единственной записи списка: тестовый каталог отдаёт
    // `file-0` независимо от пути, и журнал помит именно её (#246 (в)).
    await waitFor(() => expect(onTabsChange).toHaveBeenLastCalledWith('left', [{
      path: '/tmp/b',
      active: true,
      visits: [
        { path: '/tmp/a', visits: 2, cursor: 'file-0' },
        { path: '/tmp/b', visits: 2, cursor: 'file-0' },
      ],
    }]));
    expect(screen.queryByRole('dialog', { name: 'История каталогов' })).toBeNull();
  });

  it('журнал принадлежит вкладке: каждая вкладка видит свои каталоги', async () => {
    const { props, rerender } = renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByRole('button', { name: 'a' });
    await enter('/tmp/b');
    // `Ctrl+T` донора: та же папка во второй вкладке, журнал начинается с нуля.
    fireEvent.click(screen.getByRole('button', { name: 'Новая вкладка' }));
    await screen.findByRole('button', { name: 'b (2)' });
    await enter('/tmp/c');

    rerender(<FilePanel {...props} panelCommand={{ side: 'left', kind: 'history-recent', token: 1 }} />);
    await screen.findByRole('dialog', { name: 'История каталогов' });
    expect(rows()[0]).toBe('/tmp/c');
    expect(rows()).not.toContain('/tmp/a');
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть История каталогов' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Переключение — по внутренней кнопке ярлыка: сам `div[data-tab-id]`
    // обработчика не имеет.
    fireEvent.click(document.querySelector('[data-tab-id] button') as HTMLElement);
    await waitFor(() => expect(activeLabel()).toBe('b'));
    rerender(<FilePanel {...props} panelCommand={{ side: 'left', kind: 'history-recent', token: 2 }} />);
    await screen.findByRole('dialog', { name: 'История каталогов' });
    expect(rows()).toContain('/tmp/a');
    expect(rows()).not.toContain('/tmp/c');
  });

  it('кнопка в шапке пути открывает журнал без клавиш (#246 (б))', async () => {
    renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByRole('button', { name: 'a' });
    await enter('/tmp/b');

    fireEvent.click(screen.getByRole('button', { name: 'История каталогов' }));
    const dialog = await screen.findByRole('dialog', { name: 'История каталогов' });
    expect(rows()).toEqual(['/tmp/b', '/tmp/a']);
    expect(dialog.getAttribute('data-cursor-path')).toBe('/tmp/b');
  });

  it('пункты меню панели открывают каждый свой список (#246 (б))', async () => {
    renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByRole('button', { name: 'a' });
    await enter('/tmp/b');

    rightClick(document.querySelector('[data-panel-menu="list"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^История каталогов/ }));
    const recent = await screen.findByRole('dialog', { name: 'История каталогов' });
    expect(recent.getAttribute('data-cursor-path')).toBe('/tmp/b');
    expect(recent.textContent).toContain('/tmp/a');
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть История каталогов' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    rightClick(document.querySelector('[data-panel-menu="list"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Часто используемые каталоги/ }));
    await screen.findByRole('dialog', { name: 'Часто используемые каталоги' });
    expect(rows()).toEqual(['/tmp/b', '/tmp/a']);
  });

  it('журнал из хранилища возвращается в окно счётчиками (#246 (а))', async () => {
    renderPanel({
      initialPaths: ['/tmp/a', '/tmp/b'],
      initialVisits: [[{ path: '/old/x', visits: 4 }, { path: '/tmp/a', visits: 2 }], null],
    });
    await screen.findByRole('button', { name: 'a' });
    fireEvent.click(screen.getByRole('button', { name: 'История каталогов' }));
    await screen.findByRole('dialog', { name: 'История каталогов' });
    // Стартовый вход восстановленной вкладки — тот же каталог, что уже стоит
    // последним в её журнале: счётчик обязан остаться 2, а не стать 3.
    expect(rows()).toEqual(['/tmp/a', '/old/x']);
    expect(visitsOf('/tmp/a')).toBe('2');
    expect(visitsOf('/old/x')).toBe('4');
  });

  it('возврат на вкладку не поднимает её счётчик (#246 (а))', async () => {
    renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 1 });
    await screen.findByRole('button', { name: 'b' });
    const labels = () => document.querySelectorAll('[data-tab-id] button');

    fireEvent.click(labels()[0]);
    await waitFor(() => expect(activeLabel()).toBe('a'));
    fireEvent.click(labels()[1]);
    await waitFor(() => expect(activeLabel()).toBe('b'));

    fireEvent.click(screen.getByRole('button', { name: 'История каталогов' }));
    await screen.findByRole('dialog', { name: 'История каталогов' });
    expect(rows()).toEqual(['/tmp/b']);
    expect(visitsOf('/tmp/b')).toBe('1');
  });

  it('панель отдаёт журнал вверх вместе со списком вкладок (#246 (а))', async () => {
    const onTabsChange = vi.fn();
    renderPanel({ initialPaths: ['/tmp/a'], onTabsChange });
    await screen.findByRole('button', { name: 'a' });
    await enter('/tmp/b');

    const tabs = onTabsChange.mock.calls.at(-1)?.[1] as { path: string; visits?: Visit[] }[];
    expect(tabs.map((tab) => tab.path)).toEqual(['/tmp/b']);
    expect(tabs[0].visits).toEqual([
      { path: '/tmp/a', visits: 1, cursor: 'file-0' },
      { path: '/tmp/b', visits: 1 },
    ]);
  });
});

describe('возврат из окна истории помнит строку каталога (TC 3.10, #246 (в))', () => {
  // Каталог обязан отдавать свои строки: курсор возвращается по полному пути, и
  // единый синтетический список на все пути не отличил бы возврат от совпадения
  // индексов.
  const base = {
    '/tmp/a': ['a-1.log', 'a-2.txt', 'a-3.log'],
    '/tmp/b': ['b-1.txt', 'b-2.txt'],
  } as Record<string, string[]>;
  let dirs: Record<string, string[]> = { ...base };
  const rowOf = (path: string, name: string): FileEntry => ({
    name,
    path: `${path}/${name}`,
    isDir: false,
    size: 1,
    modified: 100,
    readOnly: false,
    hidden: false,
    extension: name.slice(name.lastIndexOf('.') + 1),
    unavailable: false,
  });
  const listing = async (path: string, query: { offset?: number }) => {
    const names = dirs[path] ?? [];
    const offset = query.offset ?? 0;
    return {
      entries: names.slice(offset, offset + 200).map((name) => rowOf(path, name)),
      total: names.length,
      offset,
      limit: 200,
    };
  };

  const row = (path: string) => document.querySelector<HTMLElement>(`[data-entry-path="${path}"]`);
  const cursorPath = () => document.querySelector('[data-cursor]')?.getAttribute('data-entry-path') ?? null;
  const activeLabel = () => Array.from(document.querySelectorAll('[data-tab-id]'))
    .find((node) => node.getAttribute('data-active') === 'true')
    ?.textContent ?? '';
  const enter = async (path: string) => {
    const field = screen.getByRole('textbox', { name: 'Путь' });
    fireEvent.change(field, { target: { value: path } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(activeLabel()).toContain(path.split('/').at(-1) ?? path));
  };
  const openLog = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'История каталогов' }));
    return screen.findByRole('dialog', { name: 'История каталогов' });
  };
  // Каталог в окне — второй строкой: первый всегда свежий вход (текущий). Сверка
  // курсора окна нужна, иначе проверка могла бы вести не тот каталог.
  const pickOther = async (dialog: HTMLElement, path: string) => {
    fireEvent.keyDown(dialog, { key: 'ArrowDown' });
    expect(dialog.getAttribute('data-cursor-path')).toBe(path);
    fireEvent.keyDown(dialog, { key: 'Enter' });
  };

  beforeEach(() => {
    dirs = { ...base };
    mocks.listDirectory.mockImplementation(listing);
  });

  it('Enter в окне ставит курсор на запомненную строку каталога', async () => {
    renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByText('a-1.log');
    fireEvent.click(row('/tmp/a/a-3.log')!);
    await waitFor(() => expect(cursorPath()).toBe('/tmp/a/a-3.log'));

    await enter('/tmp/b');
    await screen.findByText('b-1.txt');
    expect(cursorPath()).toBe('/tmp/b/b-1.txt');

    const dialog = await openLog();
    expect(dialog.getAttribute('data-cursor-path')).toBe('/tmp/b');
    await pickOther(dialog, '/tmp/a');
    await waitFor(() => expect(cursorPath()).toBe('/tmp/a/a-3.log'));
    expect(screen.queryByRole('dialog', { name: 'История каталогов' })).toBeNull();
  });

  it('клик по строке окна ведёт на тот же запомненный объект', async () => {
    renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByText('a-1.log');
    fireEvent.click(row('/tmp/a/a-2.txt')!);
    await waitFor(() => expect(cursorPath()).toBe('/tmp/a/a-2.txt'));

    await enter('/tmp/b');
    const dialog = await openLog();
    fireEvent.click(screen.getByRole('button', { name: 'Перейти в /tmp/a' }));
    await waitFor(() => expect(cursorPath()).toBe('/tmp/a/a-2.txt'));
  });

  it('выбор текущего каталога не двигает курсор с его строки', async () => {
    renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByText('a-1.log');
    await enter('/tmp/b');
    await enter('/tmp/a');
    fireEvent.click(row('/tmp/a/a-3.log')!);
    await waitFor(() => expect(cursorPath()).toBe('/tmp/a/a-3.log'));

    const dialog = await openLog();
    // Первый вход поднял счётчик текущего каталога до двух, и окно показывает
    // его же первой строкой: выбор обязан остаться на месте, а не прыгнуть на
    // запомненную ранее строку того же списка.
    expect(dialog.getAttribute('data-cursor-path')).toBe('/tmp/a');
    fireEvent.keyDown(dialog, { key: 'Enter' });
    await waitFor(() => expect(activeLabel()).toBe('a'));
    expect(cursorPath()).toBe('/tmp/a/a-3.log');
  });

  it('запись старой формы без имени оставляет курсор на первой строке', async () => {
    renderPanel({ initialPaths: ['/tmp/b'], initialVisits: [[{ path: '/tmp/a', visits: 5 }]] });
    await screen.findByText('b-1.txt');

    const dialog = await openLog();
    await pickOther(dialog, '/tmp/a');
    await waitFor(() => expect(cursorPath()).toBe('/tmp/a/a-1.log'));
  });

  it('исчезнувший объект запомненной строки оставляет первую строку', async () => {
    dirs['/tmp/a'] = ['a-1.log', 'a-2.txt'];
    renderPanel({
      initialPaths: ['/tmp/b'],
      initialVisits: [[{ path: '/tmp/a', visits: 5, cursor: 'a-3.log' }]],
    });
    await screen.findByText('b-1.txt');

    const dialog = await openLog();
    await pickOther(dialog, '/tmp/a');
    await waitFor(() => expect(activeLabel()).toBe('a'));
    expect(cursorPath()).toBe('/tmp/a/a-1.log');
  });

  it('журнал отдаёт имя запомненной строки вверх вместе с вкладками', async () => {
    const onTabsChange = vi.fn();
    renderPanel({ initialPaths: ['/tmp/a'], onTabsChange });
    await screen.findByText('a-1.log');
    fireEvent.click(row('/tmp/a/a-2.txt')!);
    await enter('/tmp/b');

    const tabs = onTabsChange.mock.calls.at(-1)?.[1] as { path: string; visits?: Visit[] }[];
    expect(tabs[0].path).toBe('/tmp/b');
    expect(tabs[0].visits).toEqual([
      { path: '/tmp/a', visits: 1, cursor: 'a-2.txt' },
      { path: '/tmp/b', visits: 1 },
    ]);
  });

  it('переключение вкладок не пишет чужой курсор в журнал пришедшей', async () => {
    const onTabsChange = vi.fn();
    renderPanel({
      initialPaths: ['/tmp/a', '/tmp/b'],
      initialVisits: [null, [{ path: '/tmp/a', visits: 5 }, { path: '/tmp/b', visits: 1 }]],
      initialActiveIndex: 0,
      onTabsChange,
    });
    await screen.findByText('a-1.log');
    fireEvent.click(row('/tmp/a/a-3.log')!);
    await waitFor(() => expect(cursorPath()).toBe('/tmp/a/a-3.log'));

    fireEvent.click(screen.getByRole('button', { name: 'b' }));
    await screen.findByText('b-1.txt');

    // Журнал пришедшей вкладки описывает её собственные выходы: строка ушедшей
    // вкладки сюда не попадает, иначе возврат из её окна повёл бы не туда.
    const tabs = onTabsChange.mock.calls.at(-1)?.[1] as { path: string; visits?: Visit[] }[];
    expect(tabs.find((tab) => tab.path === '/tmp/b')?.visits)
      .toEqual([{ path: '/tmp/a', visits: 5 }, { path: '/tmp/b', visits: 1 }]);
  });
});

describe('правка файла под курсором (TC 3.3, шаг 1)', () => {
  const edit = (token: number): PanelCommand => ({ side: 'left', kind: 'edit', token });
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });

  beforeEach(() => {
    mocks.openInEditor.mockReset().mockResolvedValue(undefined);
  });

  it('команда edit отдаёт редактору файл под курсором', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={edit(1)} />);
    await waitFor(() => expect(mocks.openInEditor).toHaveBeenCalledWith('/tmp/home/file-0', ''));
    expect(props.onLog).toHaveBeenCalledWith('Правка: file-0', 'success');
  });

  it('правка берёт строку под курсором, а не выделение', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([entry('а.txt'), entry('б.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
    rerender(<FilePanel {...props} panelCommand={edit(1)} />);
    await waitFor(() => expect(mocks.openInEditor).toHaveBeenCalledWith('/tmp/home/б.txt', ''));
    expect(props.onLog).toHaveBeenCalledWith('Правка: б.txt', 'success');
  });

  it('правка отдаёт редактору сохранённую программу из настроек', async () => {
    const { rerender, props } = renderPanel({ editorProgram: 'notepad2.exe' });
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={edit(1)} />);
    await waitFor(() =>
      expect(mocks.openInEditor).toHaveBeenCalledWith('/tmp/home/file-0', 'notepad2.exe'),
    );
  });

  it('правка берёт программу, действующую на момент нажатия', async () => {
    const { rerender, props } = renderPanel({ editorProgram: 'a.exe' });
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={edit(1)} />);
    await waitFor(() => expect(mocks.openInEditor).toHaveBeenCalledWith('/tmp/home/file-0', 'a.exe'));
    mocks.openInEditor.mockClear();

    // Настройка меняется, не пересоздавая панель: старый обработчик клавиши
    // вернул бы прежнюю программу, и пользователь правил бы не тем редактором.
    rerender(<FilePanel {...props} editorProgram="micro" panelCommand={edit(2)} />);
    await waitFor(() => expect(mocks.openInEditor).toHaveBeenCalledWith('/tmp/home/file-0', 'micro'));
  });

  it('пустой каталог отвечает подсказкой, а не падением', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    // Курсор без строк — то, что видит пользователь в пустом каталоге: править
    // нечего, и обращение к строке не должно уронить панель. Загрузка снята
    // вместе со строками, поэтому дальше говорит только охрана пустого списка.
    mocks.listDirectory.mockImplementation(async () => rows([]));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(screen.queryByText('file-0')).toBeNull());

    rerender(<FilePanel {...props} panelCommand={edit(1)} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.openInEditor, 'в пустом каталоге файла под курсором нет').not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: правка — нужен файл под курсором',
      'warning',
    );
  });

  it('каталог под курсором остаётся без редактора с подсказкой', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([{ ...entry('ветка'), isDir: true }]));
    const { rerender, props } = renderPanel();
    await screen.findByText('ветка');
    rerender(<FilePanel {...props} panelCommand={edit(1)} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.openInEditor, 'у каталога нет текста для правки').not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: ветка — каталог, править нечего',
      'warning',
    );
  });

  it('удалённая строка правку не получает', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([{ ...entry('remote.bin'), path: 'macmini:/srv/remote.bin' }]));
    const { rerender, props } = renderPanel();
    await screen.findByText('remote.bin');
    rerender(<FilePanel {...props} panelCommand={edit(1)} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.openInEditor, 'SFTP-правка — отдельная строка плана').not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: remote.bin — удалённый файл, правка не реализована',
      'warning',
    );
  });

  it('отказ редактора уходит в журнал ошибкой', async () => {
    mocks.openInEditor.mockRejectedValue(new Error('не удалось открыть редактор: spawn failed'));
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={edit(1)} />);
    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
      'Правка: не удалось открыть редактор: spawn failed',
      'error',
    ));
  });

  it('во время загрузки каталога правка не запускается', async () => {
    let release: (value: DirectoryPage) => void = () => {};
    mocks.listDirectory.mockImplementation(
      () => new Promise<DirectoryPage>((resolve) => {
        release = resolve;
      }),
    );
    const { rerender, props } = renderPanel();
    rerender(<FilePanel {...props} panelCommand={edit(1)} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.openInEditor, 'курсор ещё не знает ни одной строки').not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: дождитесь завершения загрузки каталога',
      'warning',
    );
    release(page());
  });
});

describe('возврат из редактора (TC 3.3, шаг 2)', () => {
  const edit = (token: number): PanelCommand => ({ side: 'left', kind: 'edit', token });
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    mocks.openInEditor.mockReset().mockResolvedValue(undefined);
  });

  /// Правка, дошедшая до редактора: журнал `Правка: имя` ставится в том же
  /// промисе, что и запоминаемый снимок, поэтому он и служит признаком того, что
  /// цель сверки зарегистрирована.
  const applyEdit = async (
    rerender: ReturnType<typeof render>['rerender'],
    panelProps: ComponentProps<typeof FilePanel>,
  ) => {
    await act(async () => {
      rerender(<FilePanel {...panelProps} panelCommand={edit(1)} />);
    });
    await waitFor(() => expect(panelProps.onLog).toHaveBeenCalledWith('Правка: а.txt', 'success'));
  };

  it('изменённый файл перечитывает страницу, сохраняя выделение и курсор по пути', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([entry('а.txt'), entry('б.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    // Цель — строка под курсором и выделением: перечитка обязана вернуть и то и
    // другое, а не сбросить вид.
    fireEvent.click(screen.getByRole('option', { name: /а\.txt/ }));
    await applyEdit(rerender, props);
    mocks.listDirectory.mockClear();
    // Перечитка приносит новые метаданные и другой порядок строк: иначе
    // «строка обновлена» осталась бы обещанием без результата, а курсор по
    // индексу указал бы на чужой файл.
    mocks.listDirectory.mockImplementationOnce(async () =>
      rows([{ ...entry('б.txt'), size: 8 }, { ...entry('а.txt'), size: 42 }]));
    // Размер изменился, время то же: правка уложилась в такт часов файловой
    // системы, и сверка по одной только дате её бы не заметила.
    mocks.refreshObject.mockResolvedValue({ ...entry('а.txt'), size: 42 });

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: а.txt изменён после правки — строка обновлена',
      'info',
    ));
    expect(mocks.refreshObject).toHaveBeenCalledWith('/tmp/home/а.txt');
    // Обход кэша обязателен: иначе панель показала бы тот же снимок и сверка
    // осталась бы косметикой. Отложенная фоновая перечитка здесь не помощник —
    // она наступает позже и по другому пути.
    expect(mocks.listDirectory, 'страница должна быть перечитана сразу').toHaveBeenCalledOnce();
    expect(document.querySelector('[data-cursor]')?.getAttribute('data-entry-path')).toBe(
      '/tmp/home/а.txt',
    );
    expect(screen.getByRole('option', { name: /а\.txt/ })).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.getByRole('option', { name: /а\.txt/ }).textContent,
      'строка обязана показать новый размер',
    ).toContain('42');
  });

  it('новая дата без изменения размера тоже считается правкой', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    await applyEdit(rerender, props);
    mocks.listDirectory.mockClear();
    // Тот же размер, другое время: правка строки той же длины.
    mocks.refreshObject.mockResolvedValue({ ...entry('а.txt'), modified: 7 });

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledOnce());
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: а.txt изменён после правки — строка обновлена',
      'info',
    );
  });

  it('неизменённый файл каталог не перечитывает', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    await applyEdit(rerender, props);
    mocks.listDirectory.mockClear();
    // Тот же размер и то же время: редактор открыли и закрыли без записи.
    mocks.refreshObject.mockResolvedValue(entry('а.txt'));

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();

    expect(mocks.refreshObject).toHaveBeenCalledWith('/tmp/home/а.txt');
    expect(mocks.listDirectory, 'пустая сверка не должна дёргать диск').not.toHaveBeenCalled();
    expect(props.onLog).not.toHaveBeenCalledWith(
      expect.stringContaining('изменён после правки'),
      expect.anything(),
    );
  });

  it('исчезнувший за время правки объект уходит из списка', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    await applyEdit(rerender, props);
    mocks.refreshObject.mockResolvedValue({ ...entry('а.txt'), unavailable: true });
    mocks.listDirectory.mockImplementation(async () => rows([]));

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: а.txt исчез после правки — строка обновлена',
      'info',
    ));
    await waitFor(() => expect(screen.queryByText('а.txt')).toBeNull());
  });

  it('сменивший вид каталог остаётся нетронутым', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    await applyEdit(rerender, props);
    // Пользователь вышел из каталога, пока редактор был открыт: строки на
    // экране нет, и перечитывать чужой вид нельзя.
    fireEvent.click(screen.getByRole('button', { name: 'Наверх' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('/tmp'));
    mocks.listDirectory.mockClear();
    mocks.refreshObject.mockResolvedValue({ ...entry('а.txt'), size: 42 });

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();

    expect(mocks.listDirectory, 'сверка не имеет права трогать другой каталог').not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith('Левая панель: а.txt изменён после правки', 'info');
  });

  it('отказ сверки уходит в журнал предупреждением', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    await applyEdit(rerender, props);
    mocks.listDirectory.mockClear();
    mocks.refreshObject.mockRejectedValue(new Error('отказ stat'));

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: правка — сверка не удалась: отказ stat',
      'warning',
    ));
    expect(mocks.listDirectory, 'на отказе перечитка не запускается').not.toHaveBeenCalled();
  });

  it('смена видимости окна тоже возвращает панель к сверке', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    await applyEdit(rerender, props);
    mocks.refreshObject.mockResolvedValue({ ...entry('а.txt'), modified: 9 });

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(mocks.refreshObject).toHaveBeenCalledWith('/tmp/home/а.txt'));
  });

  it('повторный возврат окна сверку не повторяет', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    await applyEdit(rerender, props);
    mocks.refreshObject.mockResolvedValue(entry('а.txt'));

    act(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();

    expect(mocks.refreshObject, 'на одну правку — одна сверка').toHaveBeenCalledOnce();
    // Снятая цель не должна превращаться в ложную ошибку: без охраны пустого
    // снимка второй возврат окна звал бы stat с пути `undefined`.
    expect(props.onLog).not.toHaveBeenCalledWith(
      expect.stringContaining('сверка не удалась'),
      'warning',
    );
  });

  it('в демо-режиме список остаётся в покое', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    await applyEdit(rerender, props);
    mocks.listDirectory.mockClear();
    // `null` — ответ обёртки вне Tauri: диска под синтетическим списком нет.
    mocks.refreshObject.mockResolvedValue(null);

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();

    expect(mocks.listDirectory).not.toHaveBeenCalled();
    expect(props.onLog).not.toHaveBeenCalledWith(
      expect.stringContaining('после правки'),
      expect.anything(),
    );
  });
});

// Плашки, кодировка и закрытие окна проверяются в своём файле
// (`PreviewDialog.test.tsx`); здесь — только проводка команды и чтения.
const previewShell = () => screen.getByRole('dialog', { name: /Просмотр / });
const previewText = () => document.querySelector('[data-preview-text]')?.textContent;
const previewStatus = () => previewShell().getAttribute('data-preview-status');

describe('окно просмотра в панели (TC 3.1, шаг 2)', () => {
  const preview = (token: number, side: 'left' | 'right' = 'left'): PanelCommand => ({
    side,
    kind: 'preview',
    token,
  });
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  const flush = () =>
    act(async () => {
      await Promise.resolve();
    });

  beforeEach(() => {
    mocks.readPreviewBytes.mockReset().mockResolvedValue(new TextEncoder().encode('тело'));
  });

  it('команда preview читает файл под курсором и показывает его текст', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenCalledWith('/tmp/home/file-0');
    expect(previewStatus()).toBe('ready');
    expect(previewText()).toBe('тело');
  });

  it('до ответа чтения окно открыто в состоянии загрузки', async () => {
    let release: (bytes: Uint8Array) => void = () => {};
    mocks.readPreviewBytes.mockImplementation(
      () => new Promise<Uint8Array>((resolve) => { release = resolve; }),
    );
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    expect(previewStatus()).toBe('loading');
    expect(screen.getByText('Читаю файл…')).toBeTruthy();
    release(new TextEncoder().encode('готово'));
    await flush();
    expect(previewText()).toBe('готово');
  });

  it('размер для плашки усечения берётся показанный в строке', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([{ ...entry('big.txt'), size: 5000 }]));
    // «тело» в UTF-8 — 8 байт, строка показывает 5 000: окно обязано сказать,
    // что показана только часть файла, иначе пользователь примет усечение за конец.
    const { rerender, props } = renderPanel();
    await screen.findByText('big.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(document.querySelector('[data-preview-truncated]')?.textContent).toBe(
      'показаны первые 8 Б из 4.88 КиБ',
    );
  });

  it('просмотр берёт строку под курсором, курсор и отметки не трогает', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt'), entry('б.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Insert' });
    mocks.listDirectory.mockClear();
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenCalledWith('/tmp/home/б.txt');
    // Закрытие не двигает ни курсор, ни выделение: донор в Lister оставляет
    // панель ровно на той же строке, с которой открыли просмотр.
    fireEvent.keyDown(previewShell(), { key: 'q' });
    expect(screen.queryByRole('dialog', { name: /Просмотр / })).toBeNull();
    expect(document.querySelector('[data-cursor]')?.getAttribute('data-entry-path')).toBe('/tmp/home/б.txt');
    expect(document.querySelectorAll('[role="option"][aria-selected="true"]').length).toBe(1);
    expect(mocks.listDirectory, 'просмотр не обязан перечитывать каталог').not.toHaveBeenCalled();
  });

  it('каталог под курсором остаётся без окна с подсказкой', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([{ ...entry('ветка'), isDir: true }]));
    const { rerender, props } = renderPanel();
    await screen.findByText('ветка');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(mocks.readPreviewBytes, 'у каталога нет байтов для показа').not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Просмотр / })).toBeNull();
    expect(props.onLog).toHaveBeenCalledWith('Левая панель: ветка — каталог, показывать нечего', 'warning');
  });

  it('удалённая строка просмотра не получает', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([{ ...entry('remote.bin'), path: 'macmini:/srv/remote.bin' }]));
    const { rerender, props } = renderPanel();
    await screen.findByText('remote.bin');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(mocks.readPreviewBytes, 'чтение по SFTP — отдельная строка плана').not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Просмотр / })).toBeNull();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: remote.bin — удалённый файл, просмотр не реализован',
      'warning',
    );
  });

  it('пустой каталог в просмотре отвечает подсказкой, а не падением', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    mocks.listDirectory.mockImplementation(async () => rows([]));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(screen.queryByText('file-0')).toBeNull());

    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(mocks.readPreviewBytes, 'в пустом каталоге файла под курсором нет').not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith('Левая панель: просмотр — нужен файл под курсором', 'warning');
  });

  it('идущая загрузка каталога просмотр не открывает', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    // Список уже на экране, а перечитка идёт: снятую охрану обязан выдать именно
    // запрос чтения, а не молчание или чужая подсказка про пустой список.
    let releaseRows: (value: DirectoryPage) => void = () => {};
    mocks.listDirectory.mockImplementation(
      () => new Promise<DirectoryPage>((resolve) => { releaseRows = resolve; }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await flush();
    mocks.readPreviewBytes.mockClear();
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(props.onLog).toHaveBeenCalledWith('Левая панель: дождитесь завершения загрузки каталога', 'warning');
    expect(props.onLog, 'отвечает охрана загрузки, а не поиск строки').not.toHaveBeenCalledWith(
      'Левая панель: просмотр — нужен файл под курсором',
      'warning',
    );
    expect(mocks.readPreviewBytes, 'пока листинг не закончился, читать нельзя').not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Просмотр / })).toBeNull();
    releaseRows(rows([entry('дождался.txt')]));
    await flush();
    // Команда не встаёт в очередь: `F3` нажат во время загрузки, а не тогда, когда
    // строки появятся. Иначе окно поднялось бы само, без нового нажатия.
    expect(screen.queryByRole('dialog', { name: /Просмотр / })).toBeNull();
  });

  it('отказ чтения показан в окне, а не в молчании', async () => {
    mocks.readPreviewBytes.mockRejectedValue(new Error('В демо-режиме просмотр объекта недоступен'));
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    await flush();
    expect(previewStatus()).toBe('error');
    expect(document.querySelector('[data-preview-error]')?.textContent).toBe(
      'В демо-режиме просмотр объекта недоступен',
    );
  });

  it('закрытое окно позднее чтение не поднимает', async () => {
    let release: (bytes: Uint8Array) => void = () => {};
    mocks.readPreviewBytes.mockImplementation(
      () => new Promise<Uint8Array>((resolve) => { release = resolve; }),
    );
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    fireEvent.keyDown(previewShell(), { key: 'Escape' });
    release(new TextEncoder().encode('позднее'));
    await flush();
    await flush();
    expect(screen.queryByRole('dialog', { name: /Просмотр / })).toBeNull();
  });

  it('закрытое окно позднему отказу чтения не возвращается', async () => {
    let reject: (reason: Error) => void = () => {};
    mocks.readPreviewBytes.mockImplementation(
      () => new Promise<Uint8Array>((_resolve, fail) => { reject = fail; }),
    );
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    fireEvent.keyDown(previewShell(), { key: 'Escape' });
    reject(new Error('файл занят другой программой'));
    await flush();
    await flush();
    expect(screen.queryByRole('dialog', { name: /Просмотр / })).toBeNull();
  });

  it('команда другой панели файл не читает', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={preview(1, 'right')} />);
    await flush();
    expect(mocks.readPreviewBytes).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Просмотр / })).toBeNull();
  });

  it('закрытое окно новой командой открывается над другим файлом', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt'), entry('б.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/а.txt');
    fireEvent.keyDown(previewShell(), { key: 'q' });
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
    rerender(<FilePanel {...props} panelCommand={preview(2)} />);
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/б.txt');
    expect(previewText()).toBe('тело');
  });
});

describe('перебор файлов в окне просмотра (TC 3.1, шаг 3)', () => {
  const preview = (token: number, side: 'left' | 'right' = 'left'): PanelCommand => ({
    side,
    kind: 'preview',
    token,
  });
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  // Два прохода: ответ чтения попадает в состояние через микросвязку после
  // разрешённого промиса, один `act` его не догоняет.
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };
  const position = () => document.querySelector('[data-preview-position]')?.textContent;

  beforeEach(() => {
    mocks.readPreviewBytes.mockReset();
    // Ответ = имя файла: по тексту видно, какой именно строке списка принадлежит
    // показанное содержимое, а не только то, что чтение случилось.
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      new TextEncoder().encode(path.split('/').at(-1) ?? ''));
  });

  it('n читает следующий файл списка и двигает плашку положения', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([entry('а.txt'), entry('б.txt'), entry('в.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(previewText()).toBe('а.txt');
    expect(position()).toBe('файл 1 из 3');
    fireEvent.keyDown(previewShell(), { key: 'n' });
    expect(previewStatus()).toBe('loading');
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/б.txt');
    expect(previewText()).toBe('б.txt');
    // Заголовок окна обязан уйти за строкой перебора: иначе пользователь листает
    // один файл, глядя на имя другого.
    expect(previewShell().getAttribute('aria-label')).toBe('Просмотр б.txt');
    expect(position()).toBe('файл 2 из 3');
    expect(props.onLog, 'шаг по списку не обязан ничего сообщать').not.toHaveBeenCalledWith(
      'Левая панель: в списке больше нет файлов для просмотра',
      'warning',
    );
  });

  it('p с первой строки уходит в конец списка, а не молчит', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([entry('а.txt'), entry('б.txt'), entry('в.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.keyDown(previewShell(), { key: 'p' });
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/в.txt');
    expect(previewText()).toBe('в.txt');
    expect(position()).toBe('файл 3 из 3');
    // Донор за краем молчит — здесь край обязан быть виден, поэтому цикл, а не
    // тихий отказ или зависшая плашка.
    expect(previewStatus()).toBe('ready');
    expect(props.onLog).not.toHaveBeenCalledWith(
      'Левая панель: в списке больше нет файлов для просмотра',
      'warning',
    );
  });

  it('каталоги и удалённые строки из перебора исключены', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([
        { ...entry('ветка'), isDir: true },
        entry('а.txt'),
        { ...entry('remote.bin'), path: 'macmini:/srv/remote.bin' },
        entry('б.txt'),
      ]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(previewText()).toBe('а.txt');
    expect(position()).toBe('файл 1 из 2');
    fireEvent.keyDown(previewShell(), { key: 'n' });
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/б.txt');
    expect(previewText()).toBe('б.txt');
    // Шаг по списку не должен сообщать про удалённую строку: её в переборе нет.
    expect(props.onLog).not.toHaveBeenCalledWith(
      'Левая панель: remote.bin — удалённый файл, просмотр не реализован',
      'warning',
    );
  });

  it('один файл в списке шага не даёт и отвечает подсказкой', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    mocks.readPreviewBytes.mockClear();
    fireEvent.keyDown(previewShell(), { key: 'n' });
    fireEvent.keyDown(previewShell(), { key: 'p' });
    expect(mocks.readPreviewBytes, 'ходить некуда — нового чтения быть не должно').not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: в списке больше нет файлов для просмотра',
      'warning',
    );
    // Окно остаётся: подсказка объясняет отказ, а не закрывает просмотр.
    expect(previewStatus()).toBe('ready');
    expect(position()).toBeUndefined();
  });

  it('F2 перечитывает тот же файл через состояние загрузки', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt'), entry('б.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(previewText()).toBe('а.txt');
    // Перечитка относится к показанному файлу, а не к началу списка: шагаем вперёд
    // и уже там жмём `F2`.
    fireEvent.keyDown(previewShell(), { key: 'n' });
    await flush();
    expect(previewText()).toBe('б.txt');
    let release: (bytes: Uint8Array) => void = () => {};
    mocks.readPreviewBytes.mockImplementation(
      () => new Promise<Uint8Array>((resolve) => { release = resolve; }),
    );
    fireEvent.keyDown(previewShell(), { key: 'F2' });
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/б.txt');
    // Правка легла на диск между ответами: окно обязано показать ожидание, иначе
    // пользователь увидит прежний текст и решит, что перечитки не было.
    expect(previewStatus()).toBe('loading');
    expect(previewText()).toBeUndefined();
    release(new TextEncoder().encode('правку видно'));
    await flush();
    expect(previewText()).toBe('правку видно');
    expect(position()).toBe('файл 2 из 2');
    expect(previewShell().getAttribute('aria-label')).toBe('Просмотр б.txt');
  });

  it('список перебора — снимок на момент открытия', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt'), entry('б.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    // Панель перелисталась и показала другой набор: окно не имеет права на следующий
    // шаг взять строку из нового списка — пользователь листает то, что видел.
    mocks.listDirectory.mockImplementation(async () => rows([entry('г.txt'), entry('д.txt')]));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await screen.findByText('г.txt');
    fireEvent.keyDown(previewShell(), { key: 'n' });
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/б.txt');
    expect(previewText()).toBe('б.txt');
    expect(position()).toBe('файл 2 из 2');
    // Второй шаг после перелистывания обязывает список остаться снимком: после
    // первого шага состояние окна обновилось, и правка «брать живые строки панели»
    // на этом месте уже видна — на первом шаге она прячется за старым замыканием.
    fireEvent.keyDown(previewShell(), { key: 'n' });
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/а.txt');
    expect(previewText()).toBe('а.txt');
    expect(position()).toBe('файл 1 из 2');
    expect(previewShell().getAttribute('aria-label')).toBe('Просмотр а.txt');
  });

  it('поздний ответ прежнего файла новый шаг не подменяет', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt'), entry('б.txt')]));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    let releaseFirst: (bytes: Uint8Array) => void = () => {};
    mocks.readPreviewBytes.mockImplementationOnce(
      () => new Promise<Uint8Array>((resolve) => { releaseFirst = resolve; }),
    );
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    expect(previewStatus()).toBe('loading');
    fireEvent.keyDown(previewShell(), { key: 'n' });
    await flush();
    expect(previewText()).toBe('б.txt');
    releaseFirst(new TextEncoder().encode('прежний файл'));
    await flush();
    expect(previewText()).toBe('б.txt');
    expect(position()).toBe('файл 2 из 2');
  });
});

describe('выбор кодировки в окне просмотра (TC 3.1, шаг 4)', () => {
  const preview = (token: number, side: 'left' | 'right' = 'left'): PanelCommand => ({
    side,
    kind: 'preview',
    token,
  });
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  // Два прохода: ответ чтения попадает в состояние через микросвязку после
  // разрешённого промиса, один act его не догоняет.
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };
  const modeSelect = () =>
    document.querySelector('[data-preview-encoding-select]') as HTMLSelectElement;
  const encoding = () => document.querySelector('[data-preview-encoding]')?.textContent;

  beforeEach(() => {
    mocks.readPreviewBytes.mockReset();
    // Ответ = имя файла: по тексту видно, какой строке списка принадлежит показанное
    // содержимое; ASCII читается одинаково в любой странице, поэтому смену кодировки
    // наблюдают по плашке и по селектору, а не по буквам.
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      new TextEncoder().encode(path.split('/').at(-1) ?? ''));
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt'), entry('б.txt')]));
  });

  it('выбранная страница называется в шапке вместо автоопределения', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(encoding()).toBe('кодировка: UTF-8 · авто');
    fireEvent.keyDown(previewShell(), { key: '2' });
    expect(modeSelect().value).toBe('ibm866');
    expect(encoding()).toBe('кодировка: OEM (866)');
  });

  it('смена кодировки не читает файл заново', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    mocks.readPreviewBytes.mockClear();
    fireEvent.change(modeSelect(), { target: { value: 'koi8-r' } });
    expect(mocks.readPreviewBytes, 'байты уже в окне — диск трогать не нужно').not.toHaveBeenCalled();
    expect(encoding()).toBe('кодировка: KOI8-R');
  });

  it('ручная кодировка доживает до шага по списку', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.keyDown(previewShell(), { key: '3' });
    fireEvent.keyDown(previewShell(), { key: 'n' });
    await flush();
    // «б.txt» в UTF-8 — это байты D0 B1..., и в KOI8-R они читаются как «п╠.txt»:
    // ручной режим обязан остаться в силе и для нового файла, иначе переключатель
    // живёт только до первой стрелки.
    expect(previewText()).toBe('п╠.txt');
    expect(modeSelect().value).toBe('koi8-r');
    expect(encoding()).toBe('кодировка: KOI8-R');
  });

  it('закрытие окна возвращает автоопределение', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.keyDown(previewShell(), { key: '2' });
    expect(modeSelect().value).toBe('ibm866');
    fireEvent.keyDown(previewShell(), { key: 'Escape' });
    rerender(<FilePanel {...props} panelCommand={preview(2)} />);
    await flush();
    expect(modeSelect().value).toBe('auto');
    expect(encoding()).toBe('кодировка: UTF-8 · авто');
  });
});

describe('hex-форма окна просмотра (TC 3.1, #253 (в) шаг 1)', () => {
  const preview = (token: number): PanelCommand => ({ side: 'left', kind: 'preview', token });
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };
  const hexRows = () => document.querySelectorAll('[data-hex-row]');
  const toggle = () => document.querySelector('[data-preview-hex-toggle]') as HTMLElement;
  const format = () => document.querySelector('[data-preview-format]')?.textContent;
  const logTexts = (onLog: unknown) =>
    ((onLog as { mock: { calls: unknown[][] } }).mock.calls ?? []).map((call) => String(call[0]));

  beforeEach(() => {
    mocks.readPreviewBytes.mockReset();
    // Фикстура — два печатных байта: их hex-пара известна заранее, и копирование
    // проверяется на ней же, на какой проверяется показ.
    mocks.readPreviewBytes.mockImplementation(async () => new TextEncoder().encode('AB'));
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt'), entry('б.txt')]));
  });

  it('переключатель окна меняет форму тела на строки байт', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(previewText()).toBe('AB');
    fireEvent.click(toggle());
    await flush();
    expect(previewText()).toBeUndefined();
    expect(hexRows()).toHaveLength(1);
    expect(hexRows()[0].textContent).toBe(`00000000  41 42${' '.repeat(42)}  AB`);
    expect(format()).toContain('формат: hex');
  });

  it('повторное нажатие возвращает текстовый показ', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(toggle());
    await flush();
    expect(hexRows()).toHaveLength(1);
    fireEvent.click(toggle());
    await flush();
    expect(hexRows()).toHaveLength(0);
    expect(previewText()).toBe('AB');
  });

  it('hex-форма доживает до шага по списку файлов', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(toggle());
    fireEvent.keyDown(previewShell(), { key: 'n' });
    await flush();
    expect(hexRows()).toHaveLength(1);
    expect(document.querySelector('[data-preview-position]')?.textContent).toBe('файл 2 из 2');
  });

  it('закрытие окна снимает hex-форму', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(toggle());
    expect(hexRows()).toHaveLength(1);
    fireEvent.keyDown(previewShell(), { key: 'Escape' });
    rerender(<FilePanel {...props} panelCommand={preview(2)} />);
    await flush();
    expect(hexRows()).toHaveLength(0);
    expect(previewText()).toBe('AB');
  });

  it('панель пишет hex-выделение в буфер обмена ОС и называет это в журнале', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(window, 'getSelection', {
      value: () => ({ toString: () => '41 42', anchorNode: hexRows()[0].firstChild }),
      configurable: true,
    });
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать выделение как шестнадцатеричные символы' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('41 42'));
    expect(logTexts(props.onLog)).toContain(
      'Левая панель: в буфер обмена ОС скопировано выделение окна просмотра — 5 знаков',
    );
  });

  it('отказ буфера обмена не объявляет копирование удавшимся', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('занято')) },
      configurable: true,
    });
    Object.defineProperty(window, 'getSelection', {
      value: () => ({ toString: () => '41 42', anchorNode: hexRows()[0].firstChild }),
      configurable: true,
    });
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать выделение как текст' }));
    await waitFor(() =>
      expect(document.querySelector('[data-preview-hex-copy="fail"]')?.textContent).toBeTruthy(),
    );
    expect(document.querySelector('[data-preview-hex-copy="ok"]')).toBeNull();
    expect(props.onLog).toHaveBeenCalledWith('Левая панель: буфер обмена ОС недоступен', 'error');
    expect(logTexts(props.onLog)).toContain('Левая панель: буфер обмена ОС недоступен');
  });
});
describe('показ HTML без тегов в панели (TC 3.1, #253 (д) шаг 1)', () => {
  const preview = (token: number): PanelCommand => ({ side: 'left', kind: 'preview', token });
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };
  const htmlBody = () => document.querySelector('[data-preview-html-body]');
  const hexRows = () => document.querySelectorAll('[data-hex-row]');
  const htmlToggle = () =>
    screen.getByRole('button', { name: 'Показать HTML без тегов' }) as HTMLElement;
  const hexToggle = () => document.querySelector('[data-preview-hex-toggle]') as HTMLElement;
  const link = (name: string) =>
    screen.getByRole('button', { name: `Ссылка (файл): ${name}` }) as HTMLElement;
  const pathPlate = () => document.querySelector('[data-preview-path]')?.textContent;
  // Тело с разметкой: по нему видно и снятие тегов, и переход по ссылке.
  const markup = '<h1>За</h1><p>Смотри <a href="б.txt">сюда</a>.</p>';
  const stripped = 'За\nСмотри сюда.';

  beforeEach(() => {
    mocks.readPreviewBytes.mockReset();
    mocks.readPreviewBytes.mockImplementation(async () => new TextEncoder().encode(markup));
    mocks.openLink.mockReset().mockResolvedValue('Адрес передан браузеру по умолчанию: https://e.ru/x');
    mocks.listDirectory.mockImplementation(async () =>
      rows([entry('а.txt'), entry('б.txt'), entry('в.txt')]));
  });

  it('HTML-форма окна появляется по кнопке заголовка', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    expect(htmlBody()).toBeNull();
    // Пока режим выключен, окно показывает исходную разметку, как обычный текст.
    expect(previewText()).toBe(markup);
    fireEvent.click(htmlToggle());
    expect(htmlBody()?.textContent).toBe(stripped);
    const onButton = screen.getByRole('button', { name: 'Вернуть обычный показ' });
    expect(onButton.getAttribute('aria-pressed')).toBe('true');
    expect(onButton.textContent).toBe('Текст');
  });

  it('режимы переключаются по очереди, а не показываются двумя формами', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(htmlToggle());
    expect(hexRows()).toHaveLength(0);
    fireEvent.click(hexToggle());
    expect(htmlBody()).toBeNull();
    expect(hexRows().length).toBeGreaterThan(0);
    fireEvent.click(htmlToggle());
    expect(hexRows()).toHaveLength(0);
    expect(htmlBody()?.textContent).toBe(stripped);
  });

  it('ссылка показывает связанный файл того же списка', async () => {
    // Первый файл остаётся со ссылкой, у остальных тело известно заранее: по нему
    // видно, какое именно окно списка поднял переход.
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      path.endsWith('а.txt')
        ? new TextEncoder().encode(markup)
        : new TextEncoder().encode(`<p>из ${path.split('/').at(-1)}</p>`));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(htmlToggle());
    fireEvent.click(link('б.txt'));
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/б.txt');
    expect(htmlBody()?.textContent).toBe('из б.txt');
    expect(previewShell().getAttribute('aria-label')).toBe('Просмотр б.txt');
    // Список перебора обязан остаться каталожным: иначе шаг `n` ушёл бы в никуда
    // после первого же перехода по ссылке.
    expect(document.querySelector('[data-preview-position]')?.textContent).toBe('файл 2 из 3');
    fireEvent.keyDown(previewShell(), { key: 'n' });
    await flush();
    expect(htmlBody()?.textContent).toBe('из в.txt');
  });

  it('ссылка на файл вне списка показывается одной строкой', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('а.txt')]));
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      path.endsWith('чужой.txt')
        ? new TextEncoder().encode('<p>далеко</p>')
        : new TextEncoder().encode('<p><a href="чужой.txt">туда</a></p>'));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(htmlToggle());
    fireEvent.click(link('чужой.txt'));
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/чужой.txt');
    expect(htmlBody()?.textContent).toBe('далеко');
    expect(pathPlate()).toBe('/tmp/home/чужой.txt');
    // Одна строка вместо каталожного списка: плашка положения не обещает перебор,
    // которого панель не выдумывала.
    expect(document.querySelector('[data-preview-position]')).toBeNull();
  });

  // Внешняя ссылка (#253 (д) шаг 2): браузер открывается вне окна, и без строки журнала
  // пользователь не видел бы, что клик дошёл до системы.
  it('сайт из HTML-показа уходит системе, её ответ пишется в журнал', async () => {
    mocks.readPreviewBytes.mockImplementation(async () =>
      new TextEncoder().encode('<p><a href="https://e.ru/x">в</a></p>'));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(htmlToggle());
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    expect(mocks.openLink).toHaveBeenCalledTimes(1);
    expect(mocks.openLink).toHaveBeenCalledWith('https://e.ru/x');
    expect(document.querySelector('[data-preview-html-notice]')?.textContent).toBe(
      'Открываю сайт: https://e.ru/x',
    );
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Ссылка: Адрес передан браузеру по умолчанию: https://e.ru/x',
      ),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-preview-html-notice]')?.textContent).toBe(
        'Адрес передан браузеру по умолчанию: https://e.ru/x',
      ),
    );
  });

  it('отказ системы пишется в журнал ошибкой и остаётся плашкой окна', async () => {
    mocks.openLink.mockRejectedValue(new Error('программа сайта отказала (1): нет приложения для схемы'));
    mocks.readPreviewBytes.mockImplementation(async () =>
      new TextEncoder().encode('<p><a href="https://e.ru/x">в</a></p>'));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(htmlToggle());
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Ссылка: программа сайта отказала (1): нет приложения для схемы',
        'error',
      ),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-preview-html-notice]')?.textContent).toBe(
        'Сайт https://e.ru/x не открыт: программа сайта отказала (1): нет приложения для схемы',
      ),
    );
  });

  // Ссылка, которую окно не передаёт системе, не должна доходить до команды: иначе отказ
  // схемы зависел бы от того, какая программа назначена `ftp:` на машине пользователя.
  it('чужая схема отказывает до команды системе', async () => {
    mocks.readPreviewBytes.mockImplementation(async () =>
      new TextEncoder().encode('<p><a href="ftp://e.ru/x">ф</a></p>'));
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(htmlToggle());
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (иное): ftp://e.ru/x' }));
    expect(mocks.openLink).not.toHaveBeenCalled();
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('Ссылка:'), 'error');
    await waitFor(() =>
      expect(document.querySelector('[data-preview-html-notice]')?.textContent).toContain(
        'Схема ftp:',
      ),
    );
  });

  it('Ctrl+M из окна проходит через панель, закрытие снимает форму', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.keyDown(previewShell(), { key: 'm', ctrlKey: true });
    expect(htmlBody()?.textContent).toBe(stripped);
    fireEvent.keyDown(previewShell(), { key: 'Escape' });
    rerender(<FilePanel {...props} panelCommand={preview(2)} />);
    await flush();
    expect(htmlBody()).toBeNull();
    expect(previewText()).toBe(markup);
  });
});

describe('пользовательский набор колонок панели (TC 3.6 шаг 1)', () => {

  const header = () => document.querySelector('[data-column-set]');
  const columnSet = () => header()?.getAttribute('data-column-set');
  const template = () => (header() as HTMLElement | null)?.style.gridTemplateColumns ?? '';
  // jsdom приводит minmax(0, 1fr) к minmax(0px, 1fr), когда значение попадает в style,
  // поэтому ожидание пишется в приведённой форме: ширины всё равно приходят из
  // справочника через панель.

  it('без своего набора панель остаётся на подробном', async () => {
    renderPanel();
    await screen.findByText('file-0');

    expect(columnSet()).toBe('detail');
    expect(template()).toBe('minmax(0px, 1fr) 92px 138px');
    expect(screen.getByText('Изменён')).toBeInTheDocument();
  });

  it('свой набор включается самой своей доставкой', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');

    rerender(<FilePanel {...props} columnKeys={['name', 'size']} />);
    await screen.findByText('file-0');

    expect(columnSet()).toBe('custom');
    expect(template()).toBe('minmax(0px, 1fr) 92px');
    expect(screen.getByText('Размер')).toBeInTheDocument();
    expect(screen.queryByText('Изменён')).not.toBeInTheDocument();
    expect(screen.getAllByText(/1 Б/)).toHaveLength(1);
  });

  it('свой набор доживает до монтирования новой панели', async () => {
    // Тот же путь, что и перезапуск: настройки читаются до первого рендера, и
    // панель обязана показать свой набор сразу, а не после перерисовки.
    renderPanel({ columnKeys: ['name', 'extension'] });
    await screen.findByText('file-0');

    expect(columnSet()).toBe('custom');
    expect(screen.getByText('Расширение')).toBeInTheDocument();
    expect(screen.queryByText('Размер')).not.toBeInTheDocument();
  });

  it('пустой состав своего набора не оставляет панель без колонок', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('file-0');

    rerender(<FilePanel {...props} columnKeys={[]} />);
    await screen.findByText('file-0');

    expect(columnSet()).toBe('custom');
    expect(template()).toBe('minmax(0px, 1fr)');
    expect(screen.getAllByText('Имя')).toHaveLength(1);
  });

  it('снятие набора возвращает панель на подробный', async () => {
    const { rerender, props } = renderPanel({ columnKeys: ['name', 'size'] });
    await screen.findByText('file-0');
    expect(columnSet()).toBe('custom');

    rerender(<FilePanel {...props} columnKeys={null} />);
    await screen.findByText('file-0');

    expect(columnSet()).toBe('detail');
    expect(screen.getByText('Изменён')).toBeInTheDocument();
  });

  it('клавиши пресетов переключают панель поверх своего набора', async () => {
    const { rerender, props } = renderPanel({ columnKeys: ['name', 'size'] });
    await screen.findByText('file-0');

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F1', ctrlKey: true });
    expect(columnSet()).toBe('brief');
    expect(screen.getByText('Расширение')).toBeInTheDocument();

    // Новый состав из настроек включает свой набор обратно: пользователь только
    // что применил его в окне, и молча оставаться на кратком — значит потерять
    // применённую настройку.
    rerender(<FilePanel {...props} columnKeys={['name', 'size', 'modified']} />);
    await screen.findByText('file-0');
    expect(columnSet()).toBe('custom');
    expect(template()).toBe('minmax(0px, 1fr) 92px 138px');
  });

  it('шапка и строки рисуются одним набором', async () => {
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [
        { ...entry('a.txt'), extension: 'txt', size: 2 },
        { ...entry('b.log'), extension: 'log', size: 3 },
      ],
      total: 2,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    renderPanel({ columnKeys: ['name', 'extension'] });
    await screen.findByText('b.log');

    expect(screen.getAllByRole('option')).toHaveLength(2);
    // Клеток второй колонки ровно по одной на строку: шапка и строки сходятся
    // составом, иначе часть списка ехала бы по колодкам.
    expect(screen.getAllByText('txt')).toHaveLength(1);
    expect(screen.getAllByText('log')).toHaveLength(1);
    expect(screen.queryByText('Размер')).not.toBeInTheDocument();
    expect(screen.queryByText('2 Б')).not.toBeInTheDocument();
    // Шаблон сетки строки совпадает с шапкой: клетки должны стоять под своими
    // заголовками, а не только совпадать составом.
    const row = screen.getAllByRole('option')[0] as HTMLElement;
    expect(row.style.gridTemplateColumns).toBe(template());
  });
});

describe('вход в свой набор колонок (TC 3.6 шаг 2)', () => {
  const header = () => document.querySelector('[data-column-set]');
  const columnSet = () => header()?.getAttribute('data-column-set');
  const shiftF1 = () => fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F1', shiftKey: true });

  it('Shift+F1 переключает панель между своим набором и подробным', async () => {
    renderPanel({ columnKeys: ['name', 'size'] });
    await screen.findByText('file-0');
    expect(columnSet()).toBe('custom');

    shiftF1();
    expect(columnSet()).toBe('detail');
    expect(screen.getByText('Изменён')).toBeInTheDocument();

    shiftF1();
    expect(columnSet()).toBe('custom');
    expect(screen.queryByText('Изменён')).not.toBeInTheDocument();
  });

  it('без своего набора клавиша оставляет список как был и говорит, где набор задать', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    shiftF1();
    expect(columnSet()).toBe('detail');
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('своего набора колонок нет'),
      'warning',
    );
  });

  it('связки с другими модификаторами остаются свободными', async () => {
    renderPanel({ columnKeys: ['name', 'size'] });
    await screen.findByText('file-0');

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F1', shiftKey: true, ctrlKey: true });
    expect(columnSet()).toBe('custom');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F1', shiftKey: true, altKey: true });
    expect(columnSet()).toBe('custom');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F1', shiftKey: true, metaKey: true });
    expect(columnSet()).toBe('custom');
  });

  it('команда панели переключает набор без клавиатуры', async () => {
    const { rerender, props } = renderPanel({ columnKeys: ['name', 'size'] });
    await screen.findByText('file-0');

    rerender(<FilePanel {...props} panelCommand={{ side: 'left', kind: 'columns-custom', token: 1 }} />);
    expect(columnSet()).toBe('detail');
  });

  it('пункт меню панели переключает свою панель, а не активную', async () => {
    const onMenuAction = vi.fn();
    renderPanel({ columnKeys: ['name', 'size'], onMenuAction });
    await screen.findByText('file-0');

    rightClick(document.querySelector('[data-panel-menu="list"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Свой набор колонок/ }));

    expect(columnSet()).toBe('detail');
    // Меню панели не должно уходить в App: переключение живёт в самой панели.
    expect(onMenuAction).not.toHaveBeenCalledWith('panel.columns-custom', expect.anything());
  });

  it('пункт «Настроить колонки…» уходит в App, а не в список', async () => {
    const onMenuAction = vi.fn();
    const { props } = renderPanel({ columnKeys: ['name', 'size'], onMenuAction });
    await screen.findByText('file-0');

    rightClick(document.querySelector('[data-panel-menu="list"]'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Настроить колонки…/ }));

    expect(onMenuAction).toHaveBeenCalledWith('settings.columns', expect.anything());
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('своего набора'), 'warning');
  });

  it('свой набор включается обратно после перехода на пресет', async () => {
    const { rerender, props } = renderPanel({ columnKeys: ['name', 'size'] });
    await screen.findByText('file-0');

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F1', ctrlKey: true });
    expect(columnSet()).toBe('brief');

    shiftF1();
    expect(columnSet()).toBe('custom');

    rerender(<FilePanel {...props} columnKeys={null} />);
    await screen.findByText('file-0');
    shiftF1();
    expect(columnSet()).toBe('detail');
  });
});

// TC 1.6: «Only selected files» из меню Show. Донор — «This option hides all files
// which aren't currently selected» (.sandbox/tc-help/only_selected.htm), и у опции нет
// своей клавиши, поэтому здесь проверяется только слой панели: маршрутом пункта
// меню занимается App.test.tsx, а живой вход остаётся за GUI-контуром.
describe('режим «только выделенные» в панели (TC 1.6)', () => {
  const fourFiles = async (_path: string, query: { offset?: number }) => ({
    entries: ['a.txt', 'b.txt', 'c.txt', 'd.txt'].map((name) => entry(name)),
    total: 4,
    offset: query.offset ?? 0,
    limit: 200,
  });

  const shownPaths = () =>
    Array.from(document.querySelectorAll('[data-entry-path]'), (node) => node.getAttribute('data-entry-path'));
  const cursorPath = () =>
    document.querySelector('[data-cursor]')?.getAttribute('data-entry-path') ?? null;
  const strip = () => document.querySelector('[data-selected-only]')?.textContent ?? '';
  const row = (name: string) => document.querySelector(`[data-entry-path="/tmp/home/${name}"]`);

  it('режим оставляет в списке только отмеченные строки', async () => {
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel();
    await screen.findByText('c.txt');

    fireEvent.click(row('c.txt')!);
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);

    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/c.txt']));
    expect(row('c.txt')?.getAttribute('aria-selected')).toBe('true');
    // Числа в плашке на месте: без них «обрезанный» список неотличим от
    // усечённого ответа бэкенда.
    expect(strip()).toContain('1 из 4 на странице');
  });

  it('кнопка плашки выходит из режима, потому что своей клавиши у него нет', async () => {
    const onSelectedOnlyChange = vi.fn();
    mocks.listDirectory.mockImplementation(fourFiles);
    renderPanel({ onSelectedOnlyChange, selectedOnly: true });
    // Строки скрыты до отметок, поэтому ждать приходится плашку, а не имя файла.
    await waitFor(() => expect(strip()).toContain('0 из 4 на странице'));

    expect(shownPaths()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Показать все объекты' }));
    expect(onSelectedOnlyChange).toHaveBeenCalledWith(false);
  });

  it('стрелки ходят по видимым строкам и не сбрасывают набранные отметки', async () => {
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel();
    await screen.findByText('d.txt');

    fireEvent.click(row('a.txt')!);
    fireEvent.click(row('c.txt')!, { ctrlKey: true });
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/a.txt', '/tmp/home/c.txt']));

    // Курсор был на индексе 2 полного списка: в фильтрованном он обрезан до
    // последней видимой строки, а не уехал в начало каталога.
    expect(cursorPath()).toBe('/tmp/home/c.txt');
    expect(row('c.txt')?.getAttribute('aria-posinset')).toBe('2');
    const list = screen.getByRole('listbox');

    fireEvent.keyDown(list, { key: 'ArrowUp' });
    expect(cursorPath()).toBe('/tmp/home/a.txt');
    // Вне режима обычная стрелка оставляет в выделении одну строку. Здесь тот же
    // сброс спрятал бы весь список под курсором, поэтому отметки держатся.
    expect(shownPaths()).toEqual(['/tmp/home/a.txt', '/tmp/home/c.txt']);
    expect(strip()).toContain('2 из 4 на странице');

    fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(cursorPath()).toBe('/tmp/home/c.txt');
  });

  it('под режимом экранный читатель слышит показанные строки, а не каталог', async () => {
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel();
    await screen.findByText('d.txt');

    fireEvent.click(row('a.txt')!);
    fireEvent.click(row('c.txt')!, { ctrlKey: true });
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/a.txt', '/tmp/home/c.txt']));

    // Пара `aria-posinset`/`aria-setsize` обязана описывать тот набор, который
    // реально листается: пара «2 из 4» при двух строках объявляет объекты, которых
    // на экране нет (#254 (в)).
    expect(row('a.txt')?.getAttribute('aria-posinset')).toBe('1');
    expect(row('a.txt')?.getAttribute('aria-setsize')).toBe('2');
    expect(row('c.txt')?.getAttribute('aria-posinset')).toBe('2');
    expect(row('c.txt')?.getAttribute('aria-setsize')).toBe('2');
  });

  it('под режимом на второй странице смещение не смешивается с фильтром', async () => {
    mocks.listDirectory.mockImplementation(async (_path, query) => {
      const offset = query.offset ?? 0;
      return {
        entries: [entry(`file-${offset}`), entry(`file-${offset + 1}`), entry(`file-${offset + 2}`)],
        total: 401,
        offset,
        limit: 200,
      };
    });
    const panel = renderPanel();
    await screen.findByText('file-0');

    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
    await screen.findByText('file-201');
    // Третья строка остаётся неотмеченной: иначе сокрытию нечего прятать, и
    // счётчик продолжил бы показывать каталог — проверка прошла бы молча.
    fireEvent.click(row('file-200')!);
    fireEvent.click(row('file-201')!, { ctrlKey: true });
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/file-200', '/tmp/home/file-201']));

    // Смещение страницы (200) относится к полному списку: под сокрытием оно даёт
    // позиции 201 и 202 при двух показанных строках — читатель ушёл бы за край.
    expect(row('file-200')?.getAttribute('aria-posinset')).toBe('1');
    expect(row('file-200')?.getAttribute('aria-setsize')).toBe('2');
    expect(row('file-201')?.getAttribute('aria-posinset')).toBe('2');
  });

  it('снятие отметки по `Insert` прячет строку обратно', async () => {
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel();
    await screen.findByText('d.txt');

    fireEvent.click(row('a.txt')!);
    fireEvent.click(row('c.txt')!, { ctrlKey: true });
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/a.txt', '/tmp/home/c.txt']));
    const list = screen.getByRole('listbox');

    fireEvent.keyDown(list, { key: 'Insert' });
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/a.txt']));
    expect(strip()).toContain('1 из 4 на странице');

    // Второй `Insert` на единственной видимой строке — то же правило, что сняло
    // отметку с кликнутого файла (#209): строка остаётся помеченной.
    fireEvent.keyDown(list, { key: 'Insert' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(shownPaths()).toEqual(['/tmp/home/a.txt']);
  });

  it('список результатов поиска режим не прячет и плашку не показывает', async () => {
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel({ selectedOnly: true });
    await waitFor(() => expect(document.querySelector('[data-selected-only]')).toBeTruthy());

    // Обход запускается командой, а не строкой в поле: с фильтром каталог под
    // режимом опустел бы сам, и проверка меряла бы не режим.
    panel.rerender(
      <FilePanel
        {...panel.props}
        searchCommand={{
          side: 'left',
          request: { roots: ['/tmp/home'], query: '', showHidden: true, filter: emptySearchFilter() },
          token: 21,
        }}
      />,
    );
    await screen.findByText('main.rs');

    // Находки живут своим списком: отметок каталога на них не распространяют,
    // иначе результат обхода исчезал бы молча.
    expect(document.querySelectorAll('[data-search-hit-path]')).toHaveLength(2);
    expect(document.querySelector('[data-selected-only]')).toBeNull();

    // Строка под курсором остаётся каталожной: сокрытые поверх находок отдали бы
    // правку отмеченной строке списка вместо той, что пользователь видит.
    mocks.openInEditor.mockReset().mockResolvedValue(undefined);
    panel.rerender(
      <FilePanel {...panel.props} panelCommand={{ side: 'left', kind: 'edit', token: 1 }} />,
    );
    await waitFor(() => expect(mocks.openInEditor).toHaveBeenCalledWith('/tmp/home/a.txt', ''));
  });

  it('выделенный весь каталог не даёт режиму спрятать страницу', async () => {
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel();
    await screen.findByText('d.txt');

    fireEvent.click(row('a.txt')!);
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/a.txt']));

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(shownPaths()).toHaveLength(4));
    // Скоуп «весь каталог» описывает отметки вне страницы: сокрытие по нему
    // обнулило бы следующую страницу, поэтому список остаётся и объясняется.
    expect(strip()).toContain('выделен весь каталог — список не меняем');
    expect(panel.props.onSelectionChange).toHaveBeenLastCalledWith(
      'left',
      expect.objectContaining({ scope: { query: '', showHidden: true, total: 4 } }),
    );
  });

  it('пустой каталог при включённом режиме остаётся пустым', async () => {
    mocks.parentDirectory.mockResolvedValue('');
    mocks.listDirectory.mockResolvedValue({ entries: [], total: 0, offset: 0, limit: 200 });
    renderPanel({ selectedOnly: true });

    // Прятать нечего: режим не должен присваивать себе чужую пустоту.
    expect(await screen.findByText('Папка пуста')).toBeTruthy();
    expect(screen.queryByText('Нет выделенных объектов')).toBeNull();
  });

  it('каталог без отметок объясняет пустой список режимом', async () => {
    mocks.parentDirectory.mockResolvedValue('');
    mocks.listDirectory.mockImplementation(fourFiles);
    renderPanel({ selectedOnly: true });

    await waitFor(() => expect(screen.getByText('Нет выделенных объектов')).toBeTruthy());
  });

  it('«выделить всё» из пустого режима отмечает страницу, а не только объявляет каталог', async () => {
    mocks.parentDirectory.mockResolvedValue('');
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel({ selectedOnly: true });
    await waitFor(() => expect(strip()).toContain('0 из 4 на странице'));
    expect(shownPaths()).toEqual([]);

    // Режим прячет всё, поэтому показанный список пуст: команда обязана брать
    // страницу каталога, иначе она не отметила бы ни строки, но объявила бы весь
    // каталог выделенным, и следующая операция ушла бы по нему (#254 (б)).
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });

    await waitFor(() => expect(shownPaths()).toHaveLength(4));
    expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name))
      .toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
    // Скоуп «весь каталог» плашка показывает и после отметки: страница здесь равна
    // каталогу, и выход из режима остаётся кнопкой, а не числом строк.
    expect(strip()).toContain('выделен весь каталог — список не меняем');
    // Порог развёртывания считается по странице каталога, а не по показанному:
    // здесь разворачивать нечего, и журнал не должен обещать развёртку путей.
    expect(panel.props.onLog).not.toHaveBeenCalledWith(
      expect.stringContaining('пути будут развёрнуты'),
      'info',
    );
  });

  /// Сравнение и режим живут в одном списке: сопоставляются отметки с вердиктами,
  /// поэтому фикстура своя, а не из блока сравнения.
  const compareRow = (name: string, verdict: CompareVerdict): CompareRow => ({
    path: `/tmp/home/${name}`,
    name,
    isDir: false,
    size: 9,
    modified: 2_000,
    readOnly: false,
    verdict,
  });
  const compareSide = (verdicts: [string, CompareVerdict][]): CompareSide => {
    const rows = verdicts.map(([name, verdict]) => compareRow(name, verdict));
    const count = (verdict: CompareVerdict) => rows.filter((row) => row.verdict === verdict).length;
    return {
      root: '/tmp/home',
      rows,
      missing: [],
      counts: {
        same: count('same'),
        onlyHere: count('only_here'),
        newer: count('newer'),
        older: count('older'),
        sizeOnly: count('size_only'),
        conflict: count('conflict'),
        missingThere: 0,
      },
      truncated: false,
    };
  };

  it('режим не возвращает строки, скрытые сравнением', async () => {
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel();
    await screen.findByText('d.txt');

    fireEvent.click(row('a.txt')!);
    fireEvent.click(row('c.txt')!, { ctrlKey: true });
    panel.rerender(
      <FilePanel
        {...panel.props}
        selectedOnly
        compare={{
          data: compareSide([
            ['a.txt', 'same'],
            ['b.txt', 'same'],
            ['c.txt', 'newer'],
            ['d.txt', 'size_only'],
          ]),
          deep: false,
          hideSame: true,
          token: 6,
        }}
      />,
    );

    // `a.txt` отмечен, но совпал в сравнении: сокрытие одинаковых сильнее режима,
    // иначе отметка возвращала бы строку, которую пользователь только что убрал.
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/c.txt']));
    expect(strip()).toContain('1 из 4 на странице');
  });

  it('под режимом на неполной странице «выделить всё» обещает развёртку путей', async () => {
    mocks.parentDirectory.mockResolvedValue('');
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [entry('a.txt'), entry('b.txt'), entry('c.txt'), entry('d.txt')],
      total: 9,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const panel = renderPanel({ selectedOnly: true });
    await screen.findByText('Нет выделенных объектов');
    expect(shownPaths()).toEqual([]);

    // Страница неполная (4 из 9): журнал обязан пообещать, что под операцией
    // развёрнутся пути всех страниц. На полной странице этого обещания нет, и
    // без него порог и уровень `info` можно убрать молча.
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(shownPaths()).toHaveLength(4));
    expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name))
      .toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
    expect(panel.props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('выделен весь каталог — 9 объектов; пути будут развёрнуты'),
      'info',
    );
  });

  it('под режимом «выделить всё» отмечает и скрытые строки страницы', async () => {
    mocks.parentDirectory.mockResolvedValue('');
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel();
    await screen.findByText('d.txt');

    fireEvent.click(row('a.txt')!);
    fireEvent.click(row('c.txt')!, { ctrlKey: true });
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/a.txt', '/tmp/home/c.txt']));

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });

    // Вне режима команда ничего не меняла бы: показанный список равен странице.
    // Под сокрытием две показанные строки уже отмечены, и «выделить всё» по ним
    // не добавила бы ни одного объекта (#254 (б)).
    await waitFor(() =>
      expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name))
        .toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']));
    expect(shownPaths()).toHaveLength(4);
  });

  it('под режимом инверсия меняет отметки, а не стирает их', async () => {
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel();
    await screen.findByText('d.txt');

    fireEvent.click(row('a.txt')!);
    fireEvent.click(row('c.txt')!, { ctrlKey: true });
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/a.txt', '/tmp/home/c.txt']));

    rightClick(row('a.txt'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Инвертировать выделение/ }));

    // Инверсия по показанному списку дала бы пустой набор: каждая видимая строка
    // под режимом уже отмечена. Скрытые строки страницы становятся отмеченными,
    // и список перестраивается на них.
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/b.txt', '/tmp/home/d.txt']));
    expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name))
      .toEqual(['b.txt', 'd.txt']);
    expect(strip()).toContain('2 из 4 на странице');
  });

  it('под режимом «выделить по расширению» берёт и скрытые строки группы', async () => {
    const withExt = (name: string, extension: string): FileEntry => ({ ...entry(name), extension });
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [withExt('a.txt', 'txt'), withExt('b.log', 'log'), withExt('c.txt', 'txt')],
      total: 3,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const panel = renderPanel();
    await screen.findByText('c.txt');

    fireEvent.click(row('a.txt')!);
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/a.txt']));

    rightClick(row('a.txt'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Выделить по расширению/ }));

    // Группа считается по странице: `c.txt` под режимом скрыт, потому что не
    // отмечен, — по показанному списку команда не добавила бы ничего.
    await waitFor(() =>
      expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name))
        .toEqual(['a.txt', 'c.txt']));
    expect(shownPaths()).toEqual(['/tmp/home/a.txt', '/tmp/home/c.txt']);
    expect(strip()).toContain('2 из 3 на странице');
  });

  it('под «скрыть одинаковые» инверсия тоже считает страницу каталога', async () => {
    mocks.listDirectory.mockImplementation(fourFiles);
    const panel = renderPanel();
    await screen.findByText('d.txt');

    fireEvent.click(row('c.txt')!);
    panel.rerender(
      <FilePanel
        {...panel.props}
        compare={{
          data: compareSide([
            ['a.txt', 'same'],
            ['b.txt', 'same'],
            ['c.txt', 'newer'],
            ['d.txt', 'size_only'],
          ]),
          deep: false,
          hideSame: true,
          token: 7,
        }}
      />,
    );
    await waitFor(() => expect(shownPaths()).toEqual(['/tmp/home/c.txt', '/tmp/home/d.txt']));

    rightClick(row('c.txt'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Инвертировать выделение/ }));

    // Показанное здесь не различает две семантики: без режима список режет только
    // сравнение, поэтому отмеченные строки видны ровно в зеркале выделения.
    await waitFor(() =>
      expect(lastSelection(panel.props.onSelectionChange).map((item) => item.name))
        .toEqual(['a.txt', 'b.txt', 'd.txt']));
    expect(shownPaths()).toEqual(['/tmp/home/c.txt', '/tmp/home/d.txt']);
  });
});


describe('командная строка панели (TC 3.7, шаг 1)', () => {
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const cmd = () => document.querySelector<HTMLInputElement>('[data-cmdline="left"]');
  const list = () => document.querySelector('[data-panel-focus]');
  const logTexts = (onLog: unknown) =>
    ((onLog as { mock: { calls: unknown[][] } }).mock.calls ?? []).map((call) => String(call[0]));

  /// Набор строк вывода: ответ бэкенда с указанными полями.
  const answer = (patch: Partial<CommandOutcome> = {}) => ({
    exit: 0,
    output: '',
    truncated: false,
    timedOut: false,
    cancelled: false,
    lossy: false,
    durationMs: 5,
    directory: null,
    ...patch,
  });

  it('поле показывает каталог панели, пока пустое', async () => {
    renderPanel();
    await screen.findByText('file-0');
    expect(cmd()?.getAttribute('placeholder')).toBe('/tmp/home');
    expect(cmd()?.getAttribute('aria-label')).toBe('Командная строка');
    expect(cmd()?.disabled).toBe(false);
  });

  it('Enter запускает команду в каталоге панели и перечитывает список', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    mocks.listDirectory.mockClear();

    fireEvent.change(cmd()!, { target: { value: 'ls -l' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    // Третий аргумент — ключ снятия: без него команда была бы неостановимой,
    // и пустая строка на этом месте означала бы «канал отмены не запрошен».
    const [runDir, runLine, runId] = mocks.runCommandLine.mock.calls[0];
    expect([runDir, runLine]).toEqual(['/tmp/home', 'ls -l']);
    expect(typeof runId).toBe('string');
    expect(runId).not.toBe('');
    // Команда могла создать или удалить файлы: список обязан сойтись с диском.
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledWith(
      '/tmp/home',
      expect.objectContaining({ offset: 0 }),
      '',
    ));
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('команда «ls -l» запускается в /tmp/home'));
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('код 0'), 'success');
  });

  it('вывод уходит в журнал построчно', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ output: 'раз\nдва' }));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'dir' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    const logs = logTexts(props.onLog);
    expect(logs).toContain('Левая панель: раз');
    expect(logs).toContain('Левая панель: два');
    expect(logs.some((line) => line.includes('раз\nдва'))).toBe(false);
  });

  it('ненулевой код помечен предупреждением, усечение — названо', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ exit: 2, output: 'a', truncated: true }));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'fc a b' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('байт больше потолка — вывод обрезан'),
      'warning',
    );
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('код 2'), 'warning');
  });

  it('внутренний cd переводит панель без обновления прежнего каталога', async () => {
    mocks.runCommandLine.mockResolvedValue(
      answer({ exit: null, output: '/tmp/home/src', directory: '/tmp/home/src' }),
    );
    const { props } = renderPanel();
    await screen.findByText('file-0');
    mocks.listDirectory.mockClear();

    fireEvent.change(cmd()!, { target: { value: 'cd src' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledWith(
      '/tmp/home/src',
      expect.objectContaining({ offset: 0 }),
      '',
    ));
    expect(mocks.listDirectory.mock.calls.filter((call) => call[0] === '/tmp/home')).toHaveLength(0);
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('выполнена внутри'), 'success');
  });

  it('SSH-панель отказывает, не запуская локальную оболочку', async () => {
    const { props } = renderPanel({ initialPaths: ['macmini:/tmp/filer-x-check'] });
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'ls' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    expect(mocks.runCommandLine).not.toHaveBeenCalled();
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('работает с локальным каталогом — macmini недоступен'),
      'warning',
    );
  });

  it('пустой Enter открывает объект под курсором, не забирая фокус у поля', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('readme.txt')]));
    const { props } = renderPanel();
    await screen.findByText('readme.txt');
    cmd()!.focus();

    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    expect(mocks.runCommandLine).not.toHaveBeenCalled();
    expect(props.onOpenEntry).toHaveBeenCalledWith(expect.objectContaining({ name: 'readme.txt' }));
    // Донор возвращает фокус в список клавишами Esc («put cursor back in file window»)
    // и Tab («Puts the cursor back to the source directory»), а для ENTER возврата не
    // описывает, поэтому поле остаётся владельцем клавиатуры (#255 (з)).
    expect(document.activeElement).toBe(cmd());
  });

  it('пустой Enter входит в каталог под курсором, а не зовёт программу открытия', async () => {
    mocks.listDirectory.mockImplementation(async (path: string) =>
      path === '/tmp/home' ? rows([{ ...entry('docs'), isDir: true }]) : rows([]),
    );
    const { props } = renderPanel();
    await screen.findByText('docs');
    cmd()!.focus();

    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    // `openEntry` для каталога ведёт панель через `loadDirectory`, а не через `onOpenEntry`:
    // подмена заметна именно по списку `/tmp/home/docs`.
    expect(mocks.listDirectory.mock.calls.some((call) => call[0] === '/tmp/home/docs')).toBe(true);
    expect(props.onOpenEntry).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(cmd());
  });

  it('Enter с командой тоже оставляет фокус в поле', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    cmd()!.focus();
    fireEvent.change(cmd()!, { target: { value: 'dir' } });

    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    expect(mocks.runCommandLine.mock.calls[0][1]).toBe('dir');
    expect(cmd()?.value).toBe('');
    expect(document.activeElement).toBe(cmd());
    expect(props.onOpenEntry).not.toHaveBeenCalled();
  });

  it('Esc очищает строку и возвращает фокус списку', async () => {
    renderPanel();
    await screen.findByText('file-0');
    fireEvent.change(cmd()!, { target: { value: 'dir /s' } });
    cmd()!.focus();
    expect(cmd()?.value).toBe('dir /s');

    fireEvent.keyDown(cmd()!, { key: 'Escape' });

    expect(cmd()?.value).toBe('');
    expect(document.activeElement).toBe(list());
    expect(mocks.runCommandLine).not.toHaveBeenCalled();
  });

  it('Tab остаётся в списке этой панели, а не уходит на соседнюю', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    cmd()!.focus();

    fireEvent.keyDown(cmd()!, { key: 'Tab' });

    expect(document.activeElement).toBe(list());
    expect(props.onActivate).not.toHaveBeenCalledWith('right');
  });

  it('вторая команда во время запуска не стартует', async () => {
    const sink: { release?: (value: CommandOutcome) => void } = {};
    mocks.runCommandLine.mockImplementation(
      () => new Promise<CommandOutcome>((resolve) => { sink.release = resolve; }),
    );
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'ping host' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();
    fireEvent.change(cmd()!, { target: { value: 'dir' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    expect(mocks.runCommandLine).toHaveBeenCalledTimes(1);
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('предыдущая команда ещё выполняется'),
      'warning',
    );
    // Строка обязана называть ожидание числом: без плашки «зависло» и «работает»
    // выглядят для пользователя одинаково.
    // Узел держится, а не ищется заново: снятый атрибут выводит плашку из-
    // под селектора, и повторный поиск вернул бы undefined вместо ответа.
    const badge = document.querySelector('[data-cmdline-state]');
    expect(badge?.getAttribute('data-cmdline-state')).toBe('running');
    expect(badge?.textContent).toContain('выполняется до 60 с');
    act(() => sink.release?.(answer()));
    await flush();
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('код 0'), 'success');
    // Снятая команда возвращает обычную подпись строки: иначе плашка осталась бы
    // висеть после ответа.
    expect(badge?.getAttribute('data-cmdline-state')).toBeNull();
    expect(badge?.textContent).toContain('Локально');
  });

  it('ответ позднего запуска не двигает панель и не перечитывает каталог', async () => {
    const sink: { release?: (value: CommandOutcome) => void } = {};
    mocks.runCommandLine.mockImplementation(
      () => new Promise<CommandOutcome>((resolve) => { sink.release = resolve; }),
    );
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'cd src' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();
    // Пока команда шла, панель ушла наверх: применять ответ прежнего каталога нельзя.
    fireEvent.click(screen.getByRole('button', { name: 'Наверх' }));
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledWith(
      '/tmp',
      expect.objectContaining({ offset: 0 }),
      '',
    ));
    mocks.listDirectory.mockClear();

    act(() => sink.release?.(answer({ exit: null, output: '/tmp/home/src', directory: '/tmp/home/src' })));
    await flush();

    expect(mocks.listDirectory.mock.calls.filter((call) => call[0] === '/tmp/home/src')).toHaveLength(0);
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('результат команды не применяется'),
      'warning',
    );
  });

  it('снятая команда помечена в журнале, а не показана нулевым кодом', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ exit: null, timedOut: true }));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'net share' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('не уложилась в 60 с и снята'),
      'warning',
    );
    expect(logTexts(props.onLog).some((line) => line.includes('код 0'))).toBe(false);
  });

  // ── Снятие выполняющейся команды (TC 3.7, #255 (в), шаг 1) ───────────────

  /// Запуск, который не отвечает, пока тест не отпустит его: так проверяется
  /// поведение строки панели в окне, пока команда жива.
  const pendingRun = () => {
    const sink: { release?: (value: CommandOutcome) => void } = {};
    mocks.runCommandLine.mockImplementation(
      () => new Promise<CommandOutcome>((resolve) => { sink.release = resolve; }),
    );
    return sink;
  };

  const startRun = (line: string) => {
    fireEvent.change(cmd()!, { target: { value: line } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
  };

  const stopButton = () => document.querySelector<HTMLButtonElement>('[data-cmd-cancel]');

  it('кнопка снятия живёт только во время запуска', async () => {
    const sink = pendingRun();
    renderPanel();
    await screen.findByText('file-0');
    // Пока команды нет, кнопки тоже нет: висящая «Остановить» обещала бы действие,
    // которое некому выполнить.
    expect(stopButton()).toBeNull();

    startRun('ping host');
    await flush();
    expect(stopButton()).not.toBeNull();
    // Имя кнопки обязано быть доступным: снятие ищут не только мышью по
    // `data-cmd-cancel`, но и с клавиатуры, и скринридером.
    expect(screen.getAllByRole('button', { name: 'Остановить команду' })).toHaveLength(1);

    act(() => sink.release?.(answer()));
    await flush();
    expect(stopButton()).toBeNull();
    expect(mocks.cancelCommandLine).not.toHaveBeenCalled();
  });

  it('снятие шлёт id того же запуска, что ушёл в оболочку', async () => {
    const sink = pendingRun();
    const { props } = renderPanel();
    await screen.findByText('file-0');

    startRun('ping host');
    await flush();
    const requestId = mocks.runCommandLine.mock.calls[0][2];
    expect(requestId).toBeTruthy();

    fireEvent.click(stopButton()!);
    await flush();

    expect(mocks.cancelCommandLine).toHaveBeenCalledWith(requestId);
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('команда «ping host» останавливается по запросу пользователя'),
    );

    act(() => sink.release?.(answer({ exit: null, cancelled: true })));
    await flush();
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('остановлена пользователем'),
      'warning',
    );
    // Снятая команда перечитывает каталог: до снятия она успела что-то изменить.
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledWith(
      '/tmp/home',
      expect.objectContaining({ offset: 0 }),
      '',
    ));
  });

  it('снятие, дошедшее после ответа, названо лишним', async () => {
    // Гонка настоящая: оболочка ответила раньше, чем отрисовка успела на клик.
    mocks.cancelCommandLine.mockResolvedValue(false);
    const sink = pendingRun();
    const { props } = renderPanel();
    await screen.findByText('file-0');

    startRun('dir /s');
    await flush();
    fireEvent.click(stopButton()!);
    await flush();

    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('уже завершилась — снятие не потребовалось'),
      'warning',
    );
    act(() => sink.release?.(answer()));
    await flush();
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('код 0'), 'success');
  });

  it('несошедшийся запрос снятия назван ошибкой, а не молчанием', async () => {
    mocks.cancelCommandLine.mockRejectedValue(new Error('канал закрыт'));
    const sink = pendingRun();
    const { props } = renderPanel();
    await screen.findByText('file-0');

    startRun('robocopy a b');
    await flush();
    fireEvent.click(stopButton()!);
    await flush();

    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('не снята — канал закрыт'),
      'error',
    );
    act(() => sink.release?.(answer()));
    await flush();
  });

  it('каждый запуск получает собственный ключ снятия', async () => {
    // Кнопка обязана указывать на новый процесс: прежний ключ снял бы команду,
    // которой уже нет.
    const { props } = renderPanel();
    await screen.findByText('file-0');
    mocks.runCommandLine.mockResolvedValueOnce(answer({ output: 'первый' }));
    startRun('dir');
    await flush();
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('первый'));

    const sink = pendingRun();
    startRun('ping host');
    await flush();

    const ids = mocks.runCommandLine.mock.calls.map((call) => call[2]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);

    fireEvent.click(stopButton()!);
    await flush();
    expect(mocks.cancelCommandLine).toHaveBeenCalledWith(ids[1]);
    act(() => sink.release?.(answer({ exit: null, cancelled: true })));
    await flush();
  });

  it('запрет второй команды называет кнопку снятия', async () => {
    pendingRun();
    const { props } = renderPanel();
    await screen.findByText('file-0');

    startRun('ping host');
    await flush();
    startRun('dir');
    await flush();

    expect(mocks.runCommandLine).toHaveBeenCalledTimes(1);
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('снимите её кнопкой «Остановить» или подождите 60 с'),
      'warning',
    );
  });

  it('остановленная команда сохраняет напечатанное и названа в окне вывода', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ exit: null, cancelled: true, output: 'раз\nдва' }));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    startRun('ping host');
    await flush();

    const logs = logTexts(props.onLog);
    expect(logs).toContain('Левая панель: раз');
    expect(logs).toContain('Левая панель: два');

    // Окно полного вывода открывается на том же теле и объясняет остановку: снятие
    // не обнуляет ответ и не оставляет его без причины.
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-cmd-out="left"]')!);
    const notice = await screen.findByText(/остановлена по запросу пользователя/);
    expect(notice.hasAttribute('data-cmdout-notice')).toBe(true);
  });

  // ── История командной строки (TC 3.7, #255 (а), шаг 1) ───────────────────

  it('запуск уходит в историю и очищает поле', async () => {
    mocks.runCommandLine.mockResolvedValue(answer());
    const { props } = renderPanel({ cmdHistory: ['dir'] });
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'net use' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    expect(props.onCommandHistory).toHaveBeenCalledWith('net use');
    // Набранное переехало в список: держать его в поле — значит показывать одну
    // команду в двух местах.
    expect(cmd()?.value).toBe('');
  });

  it('отказанная SSH-панелью строка в историю не попадает', async () => {
    const { props } = renderPanel({ initialPaths: ['macmini:/tmp/filer-x-check'] });
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'ls' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    // Команда не выполнялась, и в списке её быть не должно: иначе стрелка вернёт
    // строку, которая никогда не работала.
    expect(props.onCommandHistory).not.toHaveBeenCalled();
    expect(mocks.runCommandLine).not.toHaveBeenCalled();
  });

  it('пробельная строка командой не считается', async () => {
    mocks.runCommandLine.mockResolvedValue(answer());
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: '   ' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();

    expect(props.onCommandHistory).not.toHaveBeenCalled();
    expect(mocks.runCommandLine).not.toHaveBeenCalled();
  });

  it('стрелка вверх с пустого поля подставляет свежую команду', async () => {
    renderPanel({ cmdHistory: ['git status', 'dir /s'] });
    await screen.findByText('file-0');

    expect(fireEvent.keyDown(cmd()!, { key: 'ArrowUp' })).toBe(false);

    expect(cmd()?.value).toBe('dir /s');
    // Каретка в конце: правка после подстановки продолжает команду, а не впихивает
    // текст в её начало.
    expect(cmd()?.selectionStart).toBe(6);
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBe('true');
  });

  it('стрелки листают историю и выходят из неё за последней записью', async () => {
    renderPanel({ cmdHistory: ['a', 'b', 'c'] });
    await screen.findByText('file-0');
    const up = () => fireEvent.keyDown(cmd()!, { key: 'ArrowUp' });
    const down = () => fireEvent.keyDown(cmd()!, { key: 'ArrowDown' });

    expect(up()).toBe(false);
    expect(cmd()?.value).toBe('c');
    up();
    expect(cmd()?.value).toBe('b');
    up();
    expect(cmd()?.value).toBe('a');
    // Ниже самого старого хода пустоты нет: стрелка остаётся на первой записи.
    up();
    expect(cmd()?.value).toBe('a');
    down();
    expect(cmd()?.value).toBe('b');
    down();
    expect(cmd()?.value).toBe('c');
    // За свежей записью навигация кончается пустым полем: черновика у стрелок не
    // было, вспоминать нечего.
    down();
    expect(cmd()?.value).toBe('');
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBeNull();
  });

  it('на набранном тексте стрелка остаётся кареткой', async () => {
    renderPanel({ cmdHistory: ['a', 'b'] });
    await screen.findByText('file-0');
    fireEvent.change(cmd()!, { target: { value: 'git ' } });

    // true = клавиша не взята: нативное редактирование поля важнее истории
    // (решение #255 (д)).
    expect(fireEvent.keyDown(cmd()!, { key: 'ArrowUp' })).toBe(true);
    expect(cmd()?.value).toBe('git ');
  });

  it('правка вызванной строки снимает навигацию', async () => {
    renderPanel({ cmdHistory: ['a', 'b'] });
    await screen.findByText('file-0');
    fireEvent.keyDown(cmd()!, { key: 'ArrowUp' });
    expect(cmd()?.value).toBe('b');

    fireEvent.change(cmd()!, { target: { value: 'b | more' } });
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBeNull();

    // Дальше вниз — нативная стрелка, а не возврат к пустому полю: иначе правка
    // пропала бы от одного нажатия.
    expect(fireEvent.keyDown(cmd()!, { key: 'ArrowDown' })).toBe(true);
    expect(cmd()?.value).toBe('b | more');
  });

  it('пустая история оставляет стрелку нативной', async () => {
    renderPanel({ cmdHistory: [] });
    await screen.findByText('file-0');

    expect(fireEvent.keyDown(cmd()!, { key: 'ArrowUp' })).toBe(true);
    expect(cmd()?.value).toBe('');
  });

  it('datalist отдаёт строки от свежих и связан с полем', async () => {
    const { container } = renderPanel({ cmdHistory: ['старая', 'свежая'] });
    await screen.findByText('file-0');
    const list = container.querySelector('datalist');

    expect(cmd()?.getAttribute('list')).toBe('bmf-cmd-history-left');
    expect([...(list?.querySelectorAll('option') ?? [])].map((node) => node.value)).toEqual(['свежая', 'старая']);
    expect(cmd()?.getAttribute('data-cmd-history')).toBe('2');
  });

  it('подсказка поля называет потолок истории числом', async () => {
    renderPanel({ cmdHistory: ['a'] });
    await screen.findByText('file-0');

    // Литерал: перенос потолка в другое число обязан оставить проверку красной
    // (урок Этапа 146).
    expect(cmd()?.getAttribute('title')).toContain('(50 последних команд)');
  });

  it('Ctrl+Enter подставляет имя объекта под курсором и не запускает строку', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'git add' } });
    // `false` — клавиша взята на себя: без `preventDefault` ENTER ушёл бы нативному
    // поведению поля, а подстановка осталась бы необъявленной.
    expect(fireEvent.keyDown(cmd()!, { key: 'Enter', ctrlKey: true })).toBe(false);

    expect(cmd()?.value).toBe('git add file-0');
    expect(mocks.runCommandLine).not.toHaveBeenCalled();
    expect(props.onLog).not.toHaveBeenCalledWith(
      expect.stringContaining('запускается'),
      expect.anything(),
    );
  });

  it('Ctrl+Shift+Enter подставляет имя вместе с путём', async () => {
    renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'scp' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter', ctrlKey: true, shiftKey: true });

    expect(cmd()?.value).toBe('scp /tmp/home/file-0');
    expect(mocks.runCommandLine).not.toHaveBeenCalled();
  });

  it('голый Enter по-прежнему выполняет набранную строку', async () => {
    renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'ls -l' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter', ctrlKey: false, shiftKey: false });
    await flush();

    // Выполненная строка из поля уходит (правило шага 1), поэтому здесь важно само
    // обращение к оболочке с набранным текстом, а не имя под курсором.
    expect(mocks.runCommandLine.mock.calls[0][1]).toBe('ls -l');
    expect(cmd()?.value).toBe('');
  });

  it('Alt+Enter подстановку снимает: строка остаётся за выполнением', async () => {
    // `Alt+Enter` — свойства окна, а не поле: ветка обязана пропускать клавишу,
    // иначе сочетания разъехались бы по интерфейсу.
    renderPanel();
    await screen.findByText('file-0');

    fireEvent.change(cmd()!, { target: { value: 'dir' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter', altKey: true, ctrlKey: true });
    await flush();

    // Подставленного имени в команде нет, и поле после выполнения пусто как всегда.
    expect(mocks.runCommandLine.mock.calls[0][1]).toBe('dir');
    expect(cmd()?.value).toBe('');
  });

  it('имя с пробелом подставляется в кавычках, путь — тоже', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([entry('отчёт за год.txt')]));
    renderPanel();
    await screen.findByText('отчёт за год.txt');

    fireEvent.keyDown(cmd()!, { key: 'Enter', ctrlKey: true });
    expect(cmd()?.value).toBe('"отчёт за год.txt"');

    fireEvent.keyDown(cmd()!, { key: 'Enter', ctrlKey: true, shiftKey: true });
    expect(cmd()?.value).toBe('"отчёт за год.txt" "/tmp/home/отчёт за год.txt"');
  });

  it('пустая панель: подстановка оставляет поле как есть', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([]));
    renderPanel();
    await flush();

    fireEvent.change(cmd()!, { target: { value: 'git add' } });
    fireEvent.keyDown(cmd()!, { key: 'Enter', ctrlKey: true });

    expect(cmd()?.value).toBe('git add');
    expect(mocks.runCommandLine).not.toHaveBeenCalled();
  });

  it('подстановка снимает навигацию по истории', async () => {
    renderPanel({ cmdHistory: ['старая', 'свежая'] });
    await screen.findByText('file-0');

    fireEvent.keyDown(cmd()!, { key: 'ArrowUp' });
    expect(cmd()?.value).toBe('свежая');
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBe('true');

    fireEvent.keyDown(cmd()!, { key: 'Enter', ctrlKey: true });
    expect(cmd()?.value).toBe('свежая file-0');
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBeNull();

    // Сброс наблюдаем именно стрелкой: без него навигация осталась бы на индексе
    // вызванной строки, следующая `ArrowUp` взяла бы «старая» и стёрла подстановку.
    // На непустом поле стрелка обязана оставаться кареткой (#255 (д)).
    fireEvent.keyDown(cmd()!, { key: 'ArrowUp' });
    expect(cmd()?.value).toBe('свежая file-0');
  });

  it('подсказка поля называет обе клавиши подстановки', async () => {
    renderPanel();
    await screen.findByText('file-0');

    const title = cmd()?.getAttribute('title') ?? '';
    expect(title).toContain('Ctrl+Enter — подставить имя объекта под курсором');
    expect(title).toContain('Ctrl+Shift+Enter — имя с путём');
  });
});


describe('окно истории команд строки панели (TC 3.7, #255 (а), шаг 2)', () => {
  const cmd = () => document.querySelector<HTMLInputElement>('[data-cmdline="left"]');
  const dialog = () => screen.queryByRole('dialog', { name: 'История команд' });
  const rows = () => Array.from(document.querySelectorAll('[data-cmd-row]')).map((node) => node.getAttribute('data-cmd-row'));
  const cursor = () => document.querySelector('[data-cmd-cursor="true"]')?.getAttribute('data-cmd-row');

  it('Alt+F8 в поле открывает окно истории', async () => {
    renderPanel({ cmdHistory: ['dir /s', 'git status'] });
    await screen.findByText('file-0');
    expect(dialog()).toBeNull();

    fireEvent.keyDown(cmd()!, { key: 'F8', altKey: true });
    expect(await screen.findByRole('dialog', { name: 'История команд' })).toBeTruthy();
    // Окно перечисляет от свежей, а индексы держит хронологические.
    expect(rows()).toEqual(['1', '0']);
  });

  it('Alt+Shift+F8 в поле окно не открывает', async () => {
    // Сдвиг у F8 занят другими клавишами плана. `App` отсекает его в своей ветке,
    // и поле обязано вести себя так же: иначе одна клавиша открыла бы два окна.
    renderPanel({ cmdHistory: ['dir /s'] });
    await screen.findByText('file-0');

    expect(fireEvent.keyDown(cmd()!, { key: 'F8', altKey: true, shiftKey: true })).toBe(true);
    expect(dialog()).toBeNull();
  });

  it('стрелка вниз с Ctrl открывает окно, без Ctrl — листает историю', async () => {
    renderPanel({ cmdHistory: ['dir /s', 'git status'] });
    await screen.findByText('file-0');

    fireEvent.keyDown(cmd()!, { key: 'ArrowDown', ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: 'История команд' })).toBeTruthy();
  });

  it('обычная стрелка вниз окно не открывает', async () => {
    renderPanel({ cmdHistory: ['dir /s', 'git status'] });
    await screen.findByText('file-0');

    fireEvent.keyDown(cmd()!, { key: 'ArrowDown' });
    expect(dialog()).toBeNull();
    // С пустого поля стрелка вниз вне навигации остаётся кареткой.
    expect(cmd()?.value).toBe('');
  });

  it('кнопка строки открывает окно, пустая история её глушит', async () => {
    const empty = renderPanel({ cmdHistory: [] });
    await screen.findByText('file-0');
    const button = screen.getByRole('button', { name: 'История команд' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    empty.unmount();

    renderPanel({ cmdHistory: ['dir /s'] });
    await screen.findByText('file-0');
    fireEvent.click(screen.getByRole('button', { name: 'История команд' }));
    expect(await screen.findByRole('dialog', { name: 'История команд' })).toBeTruthy();
  });

  it('команда App открывает окно у той панели, которой она адресована', async () => {
    renderPanel({ cmdHistory: ['dir /s'], panelCommand: { side: 'right', kind: 'cmd-history', token: 3 } as PanelCommand });
    await screen.findByText('file-0');
    expect(dialog()).toBeNull();

    renderPanel({ cmdHistory: ['dir /s'], panelCommand: { side: 'left', kind: 'cmd-history', token: 4 } as PanelCommand });
    await screen.findByText('file-0');
    expect(dialog()).toBeTruthy();
  });

  it('выбор из окна встаёт в поле, закрывает окно и продолжает навигацию от своей строки', async () => {
    renderPanel({ cmdHistory: ['старая', 'средняя', 'свежая'] });
    await screen.findByText('file-0');
    fireEvent.keyDown(cmd()!, { key: 'ArrowDown', ctrlKey: true });
    await screen.findByRole('dialog', { name: 'История команд' });

    fireEvent.click(screen.getByRole('button', { name: 'Подставить команду средняя' }));
    expect(cmd()?.value).toBe('средняя');
    expect(dialog()).toBeNull();
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBe('true');
    // Навигация встала на выбранный индекс, а не на конец списка: вверх — старее.
    fireEvent.keyDown(cmd()!, { key: 'ArrowUp' });
    expect(cmd()?.value).toBe('старая');
  });

  it('подстановка из окна возвращает фокус в поле строки', async () => {
    renderPanel({ cmdHistory: ['dir /s'] });
    await screen.findByText('file-0');
    fireEvent.keyDown(cmd()!, { key: 'F8', altKey: true });
    const box = await screen.findByRole('dialog', { name: 'История команд' });
    expect(document.activeElement).toBe(box);

    fireEvent.click(screen.getByRole('button', { name: 'Подставить команду dir /s' }));
    expect(document.activeElement).toBe(cmd());
  });

  it('Shift+Del при набранном черновике оставляет навигацию выключенной', async () => {
    // Окно снимает запись, а поле держит то, что пользователь набрал сам. Если бы
    // снятие включило навигацию, следующая стрелка стёрла бы черновик.
    let history = ['старая', 'свежая'];
    let update: (next: string[]) => void = () => {};
    const result = renderPanel({
      cmdHistory: history,
      onCommandHistoryDrop: (at: number) => {
        history = history.filter((_, index) => index !== at);
        update(history);
      },
    });
    update = (next) => result.rerender(<FilePanel {...result.props} cmdHistory={next} />);
    await screen.findByText('file-0');
    fireEvent.change(cmd()!, { target: { value: 'мой черновик' } });

    fireEvent.keyDown(cmd()!, { key: 'F8', altKey: true });
    const box = await screen.findByRole('dialog', { name: 'История команд' });
    fireEvent.keyDown(box, { key: 'Delete', shiftKey: true });

    expect(cmd()?.value).toBe('мой черновик');
    expect(fireEvent.keyDown(cmd()!, { key: 'ArrowUp' })).toBe(true);
    expect(cmd()?.value).toBe('мой черновик');
  });

  it('Shift+Del в окне просит снять строку под курсором по её индексу', async () => {
    const { props } = renderPanel({ cmdHistory: ['a', 'b', 'c'] });
    await screen.findByText('file-0');
    fireEvent.keyDown(cmd()!, { key: 'F8', altKey: true });
    const box = await screen.findByRole('dialog', { name: 'История команд' });

    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(cursor()).toBe('1');
    fireEvent.keyDown(box, { key: 'Delete', shiftKey: true });
    expect(props.onCommandHistoryDrop).toHaveBeenCalledWith(1);
  });

  it('Del без Shift в окне ничего не снимает', async () => {
    const { props } = renderPanel({ cmdHistory: ['a', 'b'] });
    await screen.findByText('file-0');
    fireEvent.keyDown(cmd()!, { key: 'F8', altKey: true });
    const box = await screen.findByRole('dialog', { name: 'История команд' });

    fireEvent.keyDown(box, { key: 'Delete' });
    expect(props.onCommandHistoryDrop).not.toHaveBeenCalled();
  });

  it('навигация стрелок следует за снятой записью', async () => {
    // Окно живёт над списком в `App`, поэтому после снятия индексы сдвигаются:
    // без сдвига стрелка вверх вернула бы удалённую строку вместо соседней.
    let history = ['старая', 'средняя', 'свежая'];
    let update: (next: string[]) => void = () => {};
    const result = renderPanel({
      cmdHistory: history,
      onCommandHistoryDrop: (at: number) => {
        history = history.filter((_, index) => index !== at);
        update(history);
      },
    });
    update = (next) => result.rerender(<FilePanel {...result.props} cmdHistory={next} />);
    await screen.findByText('file-0');

    fireEvent.keyDown(cmd()!, { key: 'ArrowUp' });
    fireEvent.keyDown(cmd()!, { key: 'ArrowUp' });
    expect(cmd()?.value).toBe('средняя');

    fireEvent.keyDown(cmd()!, { key: 'F8', altKey: true });
    const box = await screen.findByRole('dialog', { name: 'История команд' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(cursor()).toBe('0');
    fireEvent.keyDown(box, { key: 'Delete', shiftKey: true });

    expect(cmd()?.value).toBe('средняя');
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBe('true');
    fireEvent.keyDown(cmd()!, { key: 'ArrowDown' });
    expect(cmd()?.value).toBe('свежая');
  });

  it('Ctrl+E подставляет последнюю выполненную команду', async () => {
    renderPanel({ cmdHistory: ['старая', 'свежая'] });
    await screen.findByText('file-0');

    fireEvent.keyDown(cmd()!, { key: 'e', ctrlKey: true });
    expect(cmd()?.value).toBe('свежая');
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBe('true');
  });

  it('Ctrl+E на пустой истории оставляет поле в покое', async () => {
    renderPanel({ cmdHistory: [] });
    await screen.findByText('file-0');

    expect(fireEvent.keyDown(cmd()!, { key: 'e', ctrlKey: true })).toBe(true);
    expect(cmd()?.value).toBe('');
  });

  it('datalist не спорит ключами на повторе не подряд', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { container } = renderPanel({ cmdHistory: ['git status', 'dir /s', 'git status'] });
      await screen.findByText('file-0');
      const options = [...container.querySelectorAll<HTMLOptionElement>('datalist option')];
      expect(options.map((node) => node.value)).toEqual([
        'git status',
        'dir /s',
        'git status',
      ]);
      expect(spy.mock.calls.map((call) => String(call[0])).filter((text) => /key/i.test(text))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('подсказка поля называет окно истории и его клавиши', async () => {
    renderPanel({ cmdHistory: ['a'] });
    await screen.findByText('file-0');
    const title = cmd()?.getAttribute('title') ?? '';

    expect(title).toContain('Ctrl+↓');
    expect(title).toContain('Alt+F8');
    expect(title).toContain('Ctrl+E');
  });
});


describe('окно полного вывода команды (TC 3.7, #255 (б), шаг 1)', () => {
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const cmd = () => document.querySelector<HTMLInputElement>('[data-cmdline="left"]');
  const outBtn = () => document.querySelector<HTMLButtonElement>('[data-cmd-out="left"]');
  const outShell = () => screen.queryByRole('dialog', { name: 'Вывод команды' });
  const outText = () => document.querySelector('[data-cmdout-text]')?.textContent ?? null;
  const logTexts = (onLog: unknown) =>
    ((onLog as { mock: { calls: unknown[][] } }).mock.calls ?? []).map((call) => String(call[0]));
  const answer = (patch: Partial<CommandOutcome> = {}) => ({
    exit: 0,
    output: '',
    truncated: false,
    timedOut: false,
    cancelled: false,
    lossy: false,
    durationMs: 5,
    directory: null,
    ...patch,
  });
  /// Тело за журнальным пределом: 25 строк, из них в журнале 20.
  const many = Array.from({ length: 25 }, (_, index) => `строка ${index + 1}`).join('\n');
  const run = async (line: string) => {
    fireEvent.change(cmd()!, { target: { value: line } });
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await flush();
  };

  it('кнопка вывода выключена, пока ни одна команда не ответила', async () => {
    renderPanel();
    await screen.findByText('file-0');
    expect(outBtn()?.disabled).toBe(true);
    expect(outBtn()?.title).toContain('Вывода ещё не было');

    fireEvent.keyDown(cmd()!, { key: 'ArrowUp', ctrlKey: true });
    expect(outShell()).toBeNull();
  });

  it('кнопка становится активной после команды и называет её в подсказке', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ output: 'раз\nдва' }));
    renderPanel();
    await screen.findByText('file-0');
    await run('dir');

    expect(outBtn()?.disabled).toBe(false);
    expect(outBtn()?.title).toContain('dir');
    // Все строки влезли в журнал — счётчик скрытых не рисуется.
    expect(document.querySelector('[data-cmd-out-hidden]')).toBeNull();
  });

  it('число строк за журналом видно на кнопке', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ output: many }));
    renderPanel();
    await screen.findByText('file-0');
    await run('dir /s');

    expect(outBtn()?.querySelector('[data-cmd-out-hidden]')?.textContent).toBe('5');
  });

  it('Ctrl+Up открывает окно с телом целиком', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ output: many }));
    renderPanel();
    await screen.findByText('file-0');
    await run('dir /s');

    // Клавиша гасится: без `preventDefault` стрелка ушла бы в ветку навигации
    // истории, которая стоит ниже.
    expect(fireEvent.keyDown(cmd()!, { key: 'ArrowUp', ctrlKey: true })).toBe(false);
    const shell = await screen.findByRole('dialog', { name: 'Вывод команды' });
    expect(shell.getAttribute('data-cmdout-rows')).toBe('25');
    expect(shell.getAttribute('data-cmdout-hidden')).toBe('5');
    expect(outText()).toContain('строка 25');
  });

  it('стрелка вверх без Ctrl окно не открывает', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ output: 'раз' }));
    renderPanel();
    await screen.findByText('file-0');
    await run('dir');
    expect(fireEvent.keyDown(cmd()!, { key: 'ArrowUp' })).toBe(true);
    expect(outShell()).toBeNull();
  });

  it('кнопка в плашке открывает то же окно', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ output: 'раз\nдва' }));
    renderPanel();
    await screen.findByText('file-0');
    await run('dir');

    fireEvent.click(outBtn()!);
    expect(await screen.findByRole('dialog', { name: 'Вывод команды' })).toBeTruthy();
    expect(outText()).toBe('раз\nдва');
  });

  it('окно показывает вывод последней команды, а не первой', async () => {
    mocks.runCommandLine.mockResolvedValueOnce(answer({ output: 'старое' }));
    renderPanel();
    await screen.findByText('file-0');
    await run('dir');
    mocks.runCommandLine.mockResolvedValueOnce(answer({ output: 'новое' }));
    await run('type a.txt');

    fireEvent.click(outBtn()!);
    await screen.findByRole('dialog', { name: 'Вывод команды' });
    expect(outText()).toBe('новое');
  });

  it('пустой вывод называется пустым, окно всё равно открывается', async () => {
    renderPanel();
    await screen.findByText('file-0');
    await run('mkdir tmp');

    fireEvent.click(outBtn()!);
    await screen.findByRole('dialog', { name: 'Вывод команды' });
    expect(screen.getByText('Команда ничего не вывела.')).toBeTruthy();
  });

  it('окно держит каталог запуска, даже когда панель уже ушла', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ output: 'готово', directory: '/tmp/home/src' }));
    renderPanel();
    await screen.findByText('file-0');
    await run('cd src');
    await flush();

    fireEvent.click(outBtn()!);
    await screen.findByRole('dialog', { name: 'Вывод команды' });
    expect(document.querySelector('[data-cmdout-dir]')?.textContent).toBe('/tmp/home');
  });

  it('копирование из окна пишет всё тело в буфер и считает строки в журнале', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mocks.runCommandLine.mockResolvedValue(answer({ output: many }));
    const { props } = renderPanel();
    await screen.findByText('file-0');
    await run('dir /s');

    fireEvent.click(outBtn()!);
    await screen.findByRole('dialog', { name: 'Вывод команды' });
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать вывод' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(many));
    expect(logTexts(props.onLog)).toContain(
      'Левая панель: в буфер обмена ОС скопирован вывод команды — 25 строк',
    );
  });

  it('отказ буфера обмена назван в журнале, а не промолчан', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('занято')) },
      configurable: true,
    });
    mocks.runCommandLine.mockResolvedValue(answer({ output: 'раз' }));
    const { props } = renderPanel();
    await screen.findByText('file-0');
    await run('dir');

    fireEvent.click(outBtn()!);
    await screen.findByRole('dialog', { name: 'Вывод команды' });
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать вывод' }));

    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: буфер обмена ОС недоступен',
      'error',
    ));
  });

  it('Esc в окне закрывает окно, поле строки остаётся', async () => {
    mocks.runCommandLine.mockResolvedValue(answer({ output: 'раз' }));
    renderPanel();
    await screen.findByText('file-0');
    await run('dir');
    fireEvent.click(outBtn()!);
    await screen.findByRole('dialog', { name: 'Вывод команды' });

    fireEvent.keyDown(outShell()!, { key: 'Escape' });
    await waitFor(() => expect(outShell()).toBeNull());
    expect(cmd()).toBeTruthy();
  });

  it('подсказка поля называет Ctrl+Up', async () => {
    renderPanel();
    await screen.findByText('file-0');
    expect(cmd()?.getAttribute('title')).toContain('Ctrl+↑');
  });
});

describe('догрузка тела при прокрутке окна (TC 3.1, #253 (б) шаг 2)', () => {
  const preview = (token: number): PanelCommand => ({ side: 'left', kind: 'preview', token });
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  // Два прохода: ответ догрузки приходит через микросвязку после разрешённого промиса.
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };
  const body = () => document.querySelector('[data-preview-body]') as HTMLElement;
  const scroll = () => fireEvent.scroll(body());
  const hint = () =>
    Array.from(document.querySelectorAll('p')).find((node) => node.textContent?.startsWith('Esc или q'))?.textContent;
  const enc = (value: string) => new TextEncoder().encode(value);

  /// Потолок первого чтения живёт в Rust (`MAX_PREVIEW_BYTES` = 2 МиБ) и панели неизвестен,
  /// поэтому в фикстуре он подделан маленьким числом: окно обязано догружать по размеру
  /// строки списка, а не по размеру ответа. Ответы дальше режут байты так же, как команда.
  let firstWindow = 4;
  let content = 'x';

  beforeEach(() => {
    firstWindow = 4;
    content = 'a'.repeat(200);
    mocks.readPreviewBytes.mockReset();
    mocks.readPreviewBytes.mockImplementation(async (_path: string, maxBytes?: number, offset?: number) => {
      const all = enc(content);
      const from = offset ?? 0;
      return all.slice(from, from + (maxBytes ?? firstWindow));
    });
  });

  const open = async (size: number) => {
    mocks.listDirectory.mockImplementation(async () => rows([{ ...entry('log.txt'), size }]));
    const view = renderPanel();
    await screen.findByText('log.txt');
    view.rerender(<FilePanel {...view.props} panelCommand={preview(1)} />);
    await flush();
    return view;
  };

  it('прокрутка к концу читает следующее окно по смещению и копит тело', async () => {
    await open(200);
    expect(previewText()).toBe('aaaa');
    expect(document.querySelector('[data-preview-truncated]')?.textContent).toBe('показаны первые 4 Б из 200 Б');
    scroll();
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/log.txt', 196, 4);
    expect(previewText()).toBe(content);
    expect(document.querySelector('[data-preview-loading-more]')).toBeNull();
    expect(document.querySelector('[data-preview-truncated]'), 'тело цело — плашка усечения снята').toBeNull();
  });

  it('окно не объявляет файл дочитанным, когда ответ равен запрошенному', async () => {
    content = 'b'.repeat(400);
    await open(400);
    scroll();
    await flush();
    expect(previewText()).toBe(content);
    expect(hint()).not.toContain('Файл прочитан до конца.');
    expect(document.querySelector('[data-preview-load-error]')).toBeNull();
  });

  it('короткий ответ ставит точку: следующая прокрутка не читает', async () => {
    content = 'c'.repeat(12);
    await open(200);
    scroll();
    await flush();
    expect(previewText()).toBe(content);
    expect(hint()).toContain('Файл прочитан до конца.');
    mocks.readPreviewBytes.mockClear();
    scroll();
    await flush();
    expect(mocks.readPreviewBytes, 'ответ короче запрошенного — конец файла').not.toHaveBeenCalled();
  });

  it('полностью прочитанный файл прокруткой не перечитывается', async () => {
    content = 'd'.repeat(12);
    firstWindow = 12;
    await open(12);
    expect(previewText()).toBe(content);
    mocks.readPreviewBytes.mockClear();
    scroll();
    await flush();
    expect(mocks.readPreviewBytes, 'размер строки уже прочитан — просить нечего').not.toHaveBeenCalled();
    expect(document.querySelector('[data-preview-loading-more]')).toBeNull();
  });

  it('идущая догрузка не множится повторными прокрутками', async () => {
    await open(200);
    let release: (bytes: Uint8Array) => void = () => {};
    mocks.readPreviewBytes.mockImplementation(
      () => new Promise<Uint8Array>((resolve) => { release = resolve; }),
    );
    scroll();
    expect(document.querySelector('[data-preview-loading-more]')?.textContent).toBe('Догружаю…');
    scroll();
    scroll();
    await flush();
    expect(mocks.readPreviewBytes, 'одно окно — один запрос').toHaveBeenCalledTimes(2);
    release(enc('a'.repeat(196)));
    await flush();
    expect(previewText()).toBe(content);
  });

  it('отказ догрузки сохраняет показанное тело и называется', async () => {
    await open(200);
    mocks.readPreviewBytes.mockRejectedValue(new Error('файл занят другой программой'));
    scroll();
    await flush();
    expect(previewText()).toBe('aaaa');
    expect(document.querySelector('[data-preview-load-error]')?.textContent).toBe(
      'Догрузка оборвалась: файл занят другой программой. Показано 4 Б.',
    );
    // Обрыв — тоже конец запроса: плашка «Догружаю…» обязана сняться, а не висеть вечно.
    expect(document.querySelector('[data-preview-loading-more]')).toBeNull();
    // «Файл прочитан до конца» при оборванном чтении было бы ложью: плашка об ошибке
    // отменяет это утверждение, а не дополняет его.
    expect(hint()).not.toContain('Файл прочитан до конца.');
    mocks.readPreviewBytes.mockClear();
    scroll();
    await flush();
    expect(mocks.readPreviewBytes, 'оборванная догрузка не повторяется на каждую прокрутку').not.toHaveBeenCalled();
  });

  it('шаг по списку сбрасывает накопленное тело и окна догрузки', async () => {
    mocks.listDirectory.mockImplementation(async () =>
      rows([{ ...entry('a.txt'), size: 12 }, { ...entry('b.txt'), size: 12 }]));
    mocks.readPreviewBytes.mockImplementation(async (path: string, maxBytes?: number, offset?: number) => {
      const all = enc((path.split('/').at(-1) ?? '').padEnd(12, '.'));
      const from = offset ?? 0;
      return all.slice(from, from + (maxBytes ?? firstWindow));
    });
    const view = renderPanel();
    await screen.findByText('a.txt');
    view.rerender(<FilePanel {...view.props} panelCommand={preview(1)} />);
    await flush();
    scroll();
    await flush();
    expect(previewText()).toBe('a.txt.......');
    mocks.readPreviewBytes.mockClear();
    fireEvent.keyDown(previewShell(), { key: 'n' });
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenCalledTimes(1);
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/b.txt');
    expect(previewText()).toBe('b.tx');
    expect(document.querySelector('[data-preview-load-error]')).toBeNull();
    expect(document.querySelector('[data-preview-loading-more]')).toBeNull();
  });

  it('прокрутка во время первого чтения догрузку не просит', async () => {
    // Пока нет тела, нечего и догружать: без охраны запрос ушёл бы со смещением
    // undefined, то есть перечитал файл целиком вместо следующего окна.
    let release: (bytes: Uint8Array) => void = () => {};
    mocks.listDirectory.mockImplementation(async () => rows([{ ...entry('log.txt'), size: 200 }]));
    mocks.readPreviewBytes.mockImplementation(
      () => new Promise<Uint8Array>((resolve) => { release = resolve; }),
    );
    const view = renderPanel();
    await screen.findByText('log.txt');
    view.rerender(<FilePanel {...view.props} panelCommand={preview(1)} />);
    scroll();
    expect(previewStatus()).toBe('loading');
    release(enc(content));
    await flush();
    expect(mocks.readPreviewBytes, 'прокрутка до ответа чтения читает один раз').toHaveBeenCalledTimes(1);
    expect(previewText()).toBe(content);
  });

  it('поздний ответ догрузки прежнего сеанса не попадает в новое окно', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([{ ...entry('log.txt'), size: 200 }]));
    // Запросы записываются со своими аргументами: номера вызовов полагаться нельзя,
    // а различить первое чтение и догрузку можно именно по смещению.
    const calls: { path: string; offset: number; resolve: (bytes: Uint8Array) => void }[] = [];
    mocks.readPreviewBytes.mockImplementation((path: string, _maxBytes?: number, offset?: number) => {
      let resolve: (bytes: Uint8Array) => void = () => {};
      const pending = new Promise<Uint8Array>((res) => { resolve = res; });
      calls.push({ path, offset: offset ?? 0, resolve });
      return pending;
    });
    const pick = (offset: number, after = 0) =>
      calls.slice(after).find((call) => call.offset === offset);
    const view = renderPanel();
    await screen.findByText('log.txt');
    view.rerender(<FilePanel {...view.props} panelCommand={preview(1)} />);
    expect(calls.map((call) => call.offset)).toEqual([0]);
    pick(0)?.resolve(enc(content.slice(0, 4)));
    await flush();
    expect(previewText()).toBe('aaaa');
    scroll();
    await flush();
    expect(calls.map((call) => call.offset)).toEqual([0, 4]);
    fireEvent.keyDown(previewShell(), { key: 'Escape' });
    view.rerender(<FilePanel {...view.props} panelCommand={preview(2)} />);
    expect(calls.map((call) => call.offset)).toEqual([0, 4, 0]);
    pick(0, 1)?.resolve(enc(content.slice(0, 4)));
    await flush();
    expect(previewText()).toBe('aaaa');
    // Окно открыто заново, а ответ прежнего сеанса ещё в пути: токен обязан сбросить
    // его, иначе тело нового окна начнётся с чужого куска.
    pick(4)?.resolve(enc(content.slice(4, 200)));
    await flush();
    expect(previewText()).toBe('aaaa');
  });

  it('переоткрытое окно позднему отказу прежней догрузки не верит', async () => {
    mocks.listDirectory.mockImplementation(async () => rows([{ ...entry('log.txt'), size: 200 }]));
    const calls: { offset: number; settle: () => void; break_: (reason: Error) => void }[] = [];
    mocks.readPreviewBytes.mockImplementation((_path: string, _maxBytes?: number, offset?: number) => {
      let resolve: (bytes: Uint8Array) => void = () => {};
      let reject: (reason: Error) => void = () => {};
      const settled = new Promise<Uint8Array>((res, fail) => {
        resolve = res;
        reject = fail;
      });
      calls.push({ offset: offset ?? 0, settle: () => resolve(enc(content.slice(0, 4))), break_: reject });
      return settled;
    });
    const view = renderPanel();
    await screen.findByText('log.txt');
    view.rerender(<FilePanel {...view.props} panelCommand={preview(1)} />);
    const first = calls.find((call) => call.offset === 0);
    first?.settle();
    await flush();
    scroll();
    await flush();
    const stale = calls.find((call) => call.offset === 4);
    fireEvent.keyDown(previewShell(), { key: 'Escape' });
    view.rerender(<FilePanel {...view.props} panelCommand={preview(2)} />);
    const again = calls.filter((call) => call.offset === 0).at(-1);
    again?.settle();
    await flush();
    expect(previewText()).toBe('aaaa');
    stale?.break_(new Error('файл закрылся'));
    await flush();
    // Отказ относится к прежнему сеансу: новое окно обязана интересовать только своя догрузка.
    expect(document.querySelector('[data-preview-load-error]')).toBeNull();
    expect(previewStatus()).toBe('ready');
  });

  it('F2 снимает плашку оборванной догрузки и начинает тело заново', async () => {
    await open(200);
    mocks.readPreviewBytes.mockRejectedValueOnce(new Error('файл занят другой программой'));
    scroll();
    await flush();
    expect(document.querySelector('[data-preview-load-error]')).toBeTruthy();
    fireEvent.keyDown(previewShell(), { key: 'F2' });
    await flush();
    expect(previewText()).toBe('aaaa');
    expect(document.querySelector('[data-preview-load-error]')).toBeNull();
    expect(document.querySelector('[data-preview-loading-more]')).toBeNull();
  });

  it('F2 возвращает догрузку после короткого ответа', async () => {
    // Короткий ответ закрыл окно, но файл на диске мог вырасти: перечитка обязана
    // снять точку, иначе «прочитано до конца» осталось бы навсегда.
    content = 'c'.repeat(12);
    await open(200);
    scroll();
    await flush();
    expect(previewText()).toBe(content);
    expect(hint()).toContain('Файл прочитан до конца.');
    fireEvent.keyDown(previewShell(), { key: 'F2' });
    await flush();
    expect(hint()).not.toContain('Файл прочитан до конца.');
    mocks.readPreviewBytes.mockClear();
    scroll();
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/log.txt', 196, 4);
  });

  it('закрытое окно позднему ответу догрузки не возвращается', async () => {
    await open(200);
    let release: (bytes: Uint8Array) => void = () => {};
    mocks.readPreviewBytes.mockImplementation(
      () => new Promise<Uint8Array>((resolve) => { release = resolve; }),
    );
    scroll();
    await flush();
    fireEvent.keyDown(previewShell(), { key: 'Escape' });
    release(enc('a'.repeat(196)));
    await flush();
    expect(screen.queryByRole('dialog', { name: /Просмотр / })).toBeNull();
  });

  it('перечитка по F2 начинает окно заново, а не дописывает в старое тело', async () => {
    await open(200);
    scroll();
    await flush();
    expect(previewText()).toBe(content);
    content = 'z'.repeat(200);
    mocks.readPreviewBytes.mockClear();
    fireEvent.keyDown(previewShell(), { key: 'F2' });
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenCalledTimes(1);
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/home/log.txt');
    expect(previewText()).toBe('zzzz');
  });
});

describe('перетаскивание границы колонки (TC 3.6 шаг 4, #252 (б))', () => {
  const header = () => document.querySelector('[data-column-set]') as HTMLElement;
  const template = () => header().style.gridTemplateColumns;
  // jsdom приводит `minmax(0, 1fr)` к `minmax(0px, 1fr)`, когда значение попадает
  // в style, поэтому ожидание пишется в приведённой форме.
  const elastic = 'minmax(0px, 1fr)';
  const handle = (label: string, dative = 'левой панели') =>
    screen.getByRole('separator', { name: `Ширина колонки ${label} в ${dative}` });
  const drag = (label: string, from: number, to: number) => {
    fireEvent.mouseDown(handle(label), { clientX: from });
    fireEvent.mouseMove(window, { clientX: to });
  };

  it('ручка есть у каждой колонки, кроме упругого имени', async () => {
    renderPanel();
    await screen.findByText('file-0');

    expect(header().querySelectorAll('[data-column-resize]')).toHaveLength(2);
    expect(handle('Размер')).toBeInTheDocument();
    expect(handle('Изменён')).toBeInTheDocument();
    expect(header().querySelector('[data-column-resize="name"]')).toBeNull();
  });

  it('сохранённая ширина доходит до шапки и строк одним значением', async () => {
    renderPanel({ columnWidths: { size: 150 } });
    await screen.findByText('file-0');

    expect(template()).toBe(`${elastic} 150px 138px`);
    const row = screen.getAllByRole('option')[0] as HTMLElement;
    expect(row.style.gridTemplateColumns).toBe(template());
  });

  it('перетаскивание ведёт сетку под курсором и пишет ширину на отпускании', async () => {
    const commit = vi.fn();
    renderPanel({ onColumnWidth: commit });
    await screen.findByText('file-0');

    drag('Размер', 300, 360);
    expect(template()).toBe(`${elastic} 152px 138px`);

    fireEvent.mouseUp(window, { clientX: 360 });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith('left', 'size', 152);
    // Живое значение снимается: дальше ширину задаёт настройка, а не состояние
    // перетаскивания.
    expect(template()).toBe(`${elastic} 92px 138px`);
  });

  it('дельта считается от нажатия, а не от предыдущего движения', async () => {
    renderPanel();
    await screen.findByText('file-0');

    fireEvent.mouseDown(handle('Размер'), { clientX: 300 });
    fireEvent.mouseMove(window, { clientX: 360 });
    expect(template()).toBe(`${elastic} 152px 138px`);
    fireEvent.mouseMove(window, { clientX: 320 });
    expect(template()).toBe(`${elastic} 112px 138px`);
    fireEvent.mouseUp(window, { clientX: 320 });
  });

  it('мышь уходит за пределы шапки — ширина всё равно коммитится', async () => {
    // Слушатели висят на окне: иначе жест, начатый в шапке и отпущенный над
    // списком или за краем экрана, оставил бы панель с живой шириной навсегда.
    const commit = vi.fn();
    renderPanel({ onColumnWidth: commit });
    await screen.findByText('file-0');

    drag('Изменён', 500, 560);
    fireEvent.mouseUp(document.body, { clientX: 560 });
    expect(commit).toHaveBeenCalledWith('left', 'modified', 198);
  });

  it('клик по границе без движения настройку не пишет', async () => {
    const commit = vi.fn();
    renderPanel({ onColumnWidth: commit });
    await screen.findByText('file-0');

    fireEvent.mouseDown(handle('Размер'), { clientX: 300 });
    fireEvent.mouseUp(window, { clientX: 300 });
    expect(commit).not.toHaveBeenCalled();
  });

  it('границы не пускают колонку ближе 64 и дальше 1200 пикселей', async () => {
    const commit = vi.fn();
    renderPanel({ onColumnWidth: commit });
    await screen.findByText('file-0');

    drag('Размер', 300, -4000);
    expect(template()).toBe(`${elastic} 64px 138px`);
    fireEvent.mouseUp(window, { clientX: -4000 });
    expect(commit).toHaveBeenLastCalledWith('left', 'size', 64);

    commit.mockClear();
    drag('Размер', 300, 9000);
    expect(template()).toBe(`${elastic} 1200px 138px`);
    fireEvent.mouseUp(window, { clientX: 9000 });
    expect(commit).toHaveBeenLastCalledWith('left', 'size', 1200);
  });

  it('отсчёт идёт от сохранённой ширины, а не от справочной', async () => {
    const commit = vi.fn();
    renderPanel({ columnWidths: { size: 200 }, onColumnWidth: commit });
    await screen.findByText('file-0');

    drag('Размер', 100, 150);
    expect(template()).toBe(`${elastic} 250px 138px`);
    fireEvent.mouseUp(window, { clientX: 150 });
    expect(commit).toHaveBeenCalledWith('left', 'size', 250);
  });

  it('двойной щелчок снимает сохранённую ширину', async () => {
    const commit = vi.fn();
    renderPanel({ columnWidths: { size: 200 }, onColumnWidth: commit });
    await screen.findByText('file-0');
    expect(template()).toBe(`${elastic} 200px 138px`);

    fireEvent.doubleClick(handle('Размер'));
    expect(commit).toHaveBeenCalledWith('left', 'size', null);
  });

  it('смена набора придвинутую колонку оставляет придвинутой', async () => {
    renderPanel({ columnKeys: ['name', 'extension', 'size'], columnWidths: { size: 150, extension: 70 } });
    await screen.findByText('file-0');
    expect(template()).toBe(`${elastic} 70px 150px`);

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F1', ctrlKey: true });
    expect(header().getAttribute('data-column-set')).toBe('brief');
    expect(template()).toBe(`${elastic} 70px`);

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'F2', ctrlKey: true });
    expect(header().getAttribute('data-column-set')).toBe('detail');
    expect(template()).toBe(`${elastic} 150px 138px`);
  });

  it('правая панель называет свою сторону и ей же отдаёт ширину', async () => {
    const commit = vi.fn();
    renderPanel({ side: 'right', onColumnWidth: commit });
    await screen.findByText('file-0');

    expect(header().querySelectorAll('[data-column-resize]')).toHaveLength(2);
    fireEvent.mouseDown(handle('Размер', 'правой панели'), { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 140 });
    fireEvent.mouseUp(window, { clientX: 140 });
    expect(commit).toHaveBeenCalledWith('right', 'size', 132);
  });

  it('без обработчика панель не падает и живую ширину держит до конца движения', async () => {
    renderPanel({ onColumnWidth: undefined });
    await screen.findByText('file-0');

    drag('Размер', 100, 140);
    expect(template()).toBe(`${elastic} 132px 138px`);
    fireEvent.mouseUp(window, { clientX: 140 });
    expect(header()).toBeInTheDocument();
  });
});

describe('порядок колонок в панели (TC 3.6 шаг 5, #252 (в))', () => {
  // jsdom приводит `minmax(0, 1fr)` к `minmax(0px, 1fr)` внутри style.
  const elastic = 'minmax(0px, 1fr)';
  const header = () => document.querySelector('[data-column-set]');
  const template = () => (header() as HTMLElement | null)?.style.gridTemplateColumns ?? '';
  const cellKeys = () =>
    Array.from(document.querySelectorAll('[data-column-cell]')).map((node) => node.getAttribute('data-column-cell'));
  const rowCells = () =>
    Array.from((screen.getAllByRole('option')[0] as HTMLElement).children).map((node) => (node.textContent ?? '').trim());

  it('шапка идёт в сохранённом порядке набора', async () => {
    renderPanel({ columnKeys: ['name', 'extension', 'size'] });
    await screen.findByText('file-0');

    expect(cellKeys()).toEqual(['name', 'extension', 'size']);
    expect(template()).toBe(`${elastic} 110px 92px`);
  });

  it('строки рисуются тем же списком: размер встаёт последней ячейкой', async () => {
    renderPanel({ columnKeys: ['name', 'modified', 'size'] });
    await screen.findByText('file-0');

    const cells = rowCells();
    expect(cells[0]).toBe('file-0');
    expect(cells[2]).toBe('1 Б');
    expect(cells[1]).not.toBe('1 Б');
  });

  it('в обратном порядке тот же объект стоит второй ячейкой', async () => {
    renderPanel({ columnKeys: ['name', 'size', 'modified'] });
    await screen.findByText('file-0');

    expect(template()).toBe(`${elastic} 92px 138px`);
    expect(rowCells()[1]).toBe('1 Б');
    expect(rowCells()[2]).not.toBe('1 Б');
  });

  it('перестановка не снимает сортируемость и не делает её у статичной колонки', async () => {
    renderPanel({ columnKeys: ['name', 'extension', 'size'] });
    await screen.findByText('file-0');

    expect(screen.getByRole('button', { name: 'Размер' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Имя' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Расширение' })).toBeNull();
  });

  it('границы ширинок остаются у своих колонок после перестановки', async () => {
    renderPanel({ columnKeys: ['name', 'extension', 'size'] });
    await screen.findByText('file-0');

    expect(Array.from(header()?.querySelectorAll('[data-column-resize]') ?? []).map((node) => node.getAttribute('data-column-resize'))).toEqual([
      'extension',
      'size',
    ]);
    expect(header()?.querySelector('[data-column-resize="name"]')).toBeNull();
  });
});

/// Проводка ширины hex-строки через панель (TC 3.1, #253 (в), шаг 2). Раскладку тела и
/// список ширин считает окно и слой (`PreviewDialog.test.tsx`, `hexdump.test.ts`); здесь
/// проверяется только обещание панели: показать тело своей шириной и отдать выбор наверх.
describe('ширина hex-строки в окне панели (TC 3.1, #253 (в) шаг 2)', () => {
  const preview = (token: number): PanelCommand => ({ side: 'left', kind: 'preview', token });
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };
  const hexRows = () => Array.from(document.querySelectorAll('[data-hex-row]'))
    .map((node) => node.textContent ?? '');
  const toggle = () => document.querySelector('[data-preview-hex-toggle]') as HTMLElement;
  const chip = (label: string) => screen.getByRole('button', { name: `Ширина hex-строки: ${label}` });

  beforeEach(() => {
    mocks.readPreviewBytes.mockReset();
    // Два печатных байта: текстовая колонка известна заранее при любой ширине, и именно
    // её сдвиг заметен, если панель подставит не своё значение.
    mocks.readPreviewBytes.mockResolvedValue(new TextEncoder().encode('AB'));
    mocks.listDirectory.mockReset().mockImplementation(async () => rows([entry('а.txt')]));
  });

  it('панель передаёт окну свою ширину: колонки считаются по ней', async () => {
    const { rerender, props } = renderPanel({ hexWidth: 8 });
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(toggle());
    await flush();
    expect(chip('8 байт').getAttribute('aria-pressed')).toBe('true');
    expect(hexRows()[0].slice(hexGeom(8).textCol)).toBe('AB');
    expect(hexRows()[0]).toHaveLength(hexGeom(8).textCol + 2);
  });

  it('панель без своей ширины показывает тело штатной', async () => {
    // Проп факультативный: вне приложения панель живёт в демо и в этих проверках, и
    // отсутствие значения обязано означать штатную ширину, а не первую из набора.
    const { rerender, props } = renderPanel();
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(toggle());
    await flush();
    expect(chip('16 байт').getAttribute('aria-pressed')).toBe('true');
    expect(hexRows()[0]).toHaveLength(hexGeom(16).textCol + 2);
  });

  it('кнопка ширины уходит обработчику панели, а не остаётся в окне', async () => {
    const onHexWidth = vi.fn();
    const { rerender, props } = renderPanel({ hexWidth: 16, onHexWidth });
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(toggle());
    await flush();
    fireEvent.click(chip('32 байта'));
    expect(onHexWidth).toHaveBeenCalledWith(32);
  });

  it('панель без обработчика не роняет окно: показ остаётся на своей ширине', async () => {
    const { rerender, props } = renderPanel({ hexWidth: 8 });
    await screen.findByText('а.txt');
    rerender(<FilePanel {...props} panelCommand={preview(1)} />);
    await flush();
    fireEvent.click(toggle());
    await flush();
    // Проп факультативный: вне приложения окно существует (демо и тесты панели), и
    // клик по кнопке не имеет права остаться неиспользованным вызовом или падением.
    // Исключение внутри обработчика вебвью не бросает наружу, поэтому слушается
    // ошибка окна и запись в консоли, а не сам вызов клика.
    const noise: string[] = [];
    const onError = (event: Event) => noise.push((event as ErrorEvent).message);
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      noise.push(args.map(String).join(' '));
    });
    window.addEventListener('error', onError);
    fireEvent.click(chip('24 байта'));
    window.removeEventListener('error', onError);
    const captured = [...noise];
    spy.mockRestore();
    expect(captured.filter((line) => /is not a function/.test(line))).toEqual([]);
    expect(hexRows()[0]).toHaveLength(hexGeom(8).textCol + 2);
  });
});

/// Проводка строки под курсором наверх (TC 3.2, #331 шаг 1). Отбор строки, отказ по
/// каталогу и подписи дока относятся к слою (`quickView.test.ts`) и к доку
/// (`QuickViewPane.test.tsx`); здесь проверяется только обещание панели: назвать курсор
/// после загрузки, проследить за его шагом и не повторять вызов на рендерах, где курсор
/// не менялся — иначе док перечитывал бы тот же файл на каждом обновлении списка.
describe('строка под курсором для дока (TC 3.2, #331 шаг 1)', () => {
  const rows = (items: FileEntry[]): DirectoryPage => ({
    entries: items,
    total: items.length,
    offset: 0,
    limit: 200,
  });
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const list = () => screen.getByRole('listbox');
  const refresh = (token: number): PanelCommand => ({ side: 'left', kind: 'refresh', token });
  const calls = (mock: unknown) => ((mock as { mock: { calls: unknown[][] } }).mock.calls ?? []);
  const named = (mock: unknown) => calls(mock).map((call) => (call[1] === null ? null : (call[1] as QuickViewEntry).name));

  const fileRow = (name: string, size: number, over: Partial<FileEntry> = {}): FileEntry => ({
    ...entry(name),
    path: `/tmp/home/${name}`,
    size,
    ...over,
  });

  beforeEach(() => {
    mocks.listDirectory.mockResolvedValue(rows([
      fileRow('a.txt', 11),
      fileRow('b.txt', 22),
      fileRow('docs', 0, { isDir: true }),
    ]));
  });

  it('после загрузки названа первая строка со своими полями', async () => {
    const { props } = renderPanel();
    await screen.findByText('a.txt');
    await flush();
    expect(props.onCursorChange).toHaveBeenCalledTimes(1);
    expect(props.onCursorChange).toHaveBeenCalledWith('left', {
      name: 'a.txt',
      path: '/tmp/home/a.txt',
      size: 11,
      isDir: false,
      remote: false,
    });
  });

  it('шаг курсора отдаёт наверх следующую строку', async () => {
    const { props } = renderPanel();
    await screen.findByText('a.txt');
    await flush();
    fireEvent.keyDown(list(), { key: 'ArrowDown' });
    await flush();
    expect(props.onCursorChange).toHaveBeenLastCalledWith('left', expect.objectContaining({ name: 'b.txt' }));
    expect(named(props.onCursorChange)).toEqual(['a.txt', 'b.txt']);
  });

  it('каталог под курсором уходит с своим признаком, а не как файл', async () => {
    const { props } = renderPanel();
    await screen.findByText('a.txt');
    await flush();
    fireEvent.keyDown(list(), { key: 'ArrowDown' });
    fireEvent.keyDown(list(), { key: 'ArrowDown' });
    await flush();
    expect(props.onCursorChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      name: 'docs',
      isDir: true,
    }));
  });

  it('перерисовка панели без движения курсора не повторяет вызов', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('a.txt');
    await flush();
    const before = calls(props.onCursorChange).length;
    rerender(<FilePanel {...props} active={false} showHidden={false} />);
    await flush();
    expect(props.onCursorChange).toHaveBeenCalledTimes(before);
  });

  it('перечитывание того же списка не повторяет вызов', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('a.txt');
    await flush();
    const before = calls(props.onCursorChange).length;
    mocks.listDirectory.mockResolvedValue(rows([
      fileRow('a.txt', 11),
      fileRow('b.txt', 22),
      fileRow('docs', 0, { isDir: true }),
    ]));
    rerender(<FilePanel {...props} panelCommand={refresh(2)} />);
    await flush();
    await screen.findByText('a.txt');
    expect(props.onCursorChange).toHaveBeenCalledTimes(before);
  });

  it('смена размера той же строки называется заново', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('a.txt');
    await flush();
    mocks.listDirectory.mockResolvedValue(rows([fileRow('a.txt', 999), fileRow('b.txt', 22)]));
    rerender(<FilePanel {...props} panelCommand={refresh(3)} />);
    await flush();
    expect(props.onCursorChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      name: 'a.txt',
      size: 999,
    }));
  });

  it('пустой список после наполненного снимает строку дока', async () => {
    const { rerender, props } = renderPanel();
    await screen.findByText('a.txt');
    await flush();
    mocks.listDirectory.mockResolvedValue(rows([]));
    rerender(<FilePanel {...props} panelCommand={refresh(4)} />);
    await flush();
    expect(props.onCursorChange).toHaveBeenLastCalledWith('left', null);
  });

  it('пустой список с самого начала не зовёт панель наверх: курсора нет и в приложении', async () => {
    mocks.listDirectory.mockResolvedValue(rows([]));
    const { props } = renderPanel();
    await screen.findByRole('listbox');
    await flush();
    expect(props.onCursorChange).not.toHaveBeenCalled();
  });

  it('последняя строка не отдаёт курсор за границу списка', async () => {
    mocks.listDirectory.mockResolvedValue(rows([fileRow('a.txt', 11), fileRow('b.txt', 22)]));
    const { props } = renderPanel();
    await screen.findByText('a.txt');
    await flush();
    fireEvent.keyDown(list(), { key: 'ArrowDown' });
    fireEvent.keyDown(list(), { key: 'ArrowDown' });
    fireEvent.keyDown(list(), { key: 'ArrowEnd' });
    await flush();
    const reported = named(props.onCursorChange).filter((name) => name !== null);
    expect(reported.every((name) => ['a.txt', 'b.txt'].includes(name as string))).toBe(true);
    expect(props.onCursorChange).toHaveBeenLastCalledWith('left', expect.objectContaining({ name: 'b.txt' }));
  });

  it('правая панель называет сторону в сообщении о курсоре', async () => {
    const { props } = renderPanel({ side: 'right' });
    await screen.findByText('a.txt');
    await flush();
    expect(props.onCursorChange).toHaveBeenCalledWith('right', expect.objectContaining({ name: 'a.txt' }));
  });

  it('удалённый путь помечается удалённым, локальный — нет', async () => {
    mocks.listDirectory.mockResolvedValue(rows([
      { ...fileRow('onhost.txt', 5), path: 'mac:/tmp/onhost.txt' },
      fileRow('local.txt', 6),
    ]));
    const { props } = renderPanel();
    await screen.findByText('onhost.txt');
    await flush();
    expect(props.onCursorChange).toHaveBeenCalledWith('left', expect.objectContaining({
      name: 'onhost.txt',
      remote: true,
    }));
    fireEvent.keyDown(list(), { key: 'ArrowDown' });
    await flush();
    expect(props.onCursorChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      name: 'local.txt',
      remote: false,
    }));
  });
});


describe('донорские клавиши правки строки панели (TC 3.7, #255 (д))', () => {
  const cmd = () => document.querySelector<HTMLInputElement>('[data-cmdline="left"]');
  const type = (value: string) => fireEvent.change(cmd()!, { target: { value } });
  // Каретку ставим сами: без этого поле после набора стоит в конце, и правка
  // середины строки была бы непроверяемой.
  const caret = (from: number, to = from) => {
    const field = cmd()!;
    field.focus();
    field.setSelectionRange(from, to);
  };
  const sel = () => [cmd()?.selectionStart ?? -1, cmd()?.selectionEnd ?? -1];

  it('Ctrl+A выделяет всю строку и не выпускает фокус из поля', async () => {
    renderPanel({ cmdHistory: ['dir /s'] });
    await screen.findByText('file-0');
    type('net use \\srv\\share');
    caret(3);

    // preventDefault обязателен: без него клавиша ушла бы вверх, к «выделить файлы».
    expect(fireEvent.keyDown(cmd()!, { key: 'a', ctrlKey: true })).toBe(false);
    expect(sel()).toEqual([0, 'net use \\srv\\share'.length]);
    expect(document.activeElement).toBe(cmd());
  });

  it('Ctrl+Y очищает строку, каретка остаётся в поле', async () => {
    renderPanel({ cmdHistory: ['dir /s'] });
    await screen.findByText('file-0');
    type('net use pass=w0rd');
    caret(4);

    // Донор: «CTRL+Y Clears the command line, cursor stays in command line».
    expect(fireEvent.keyDown(cmd()!, { key: 'y', ctrlKey: true })).toBe(false);
    expect(cmd()?.value).toBe('');
    expect(sel()).toEqual([0, 0]);
    // Возврат в список — отдельная клавиша (Esc), сюда он уходить не должен.
    expect(document.activeElement).toBe(cmd());
  });

  it('Ctrl+K стирает от каретки до конца строки', async () => {
    renderPanel({ cmdHistory: [] });
    await screen.findByText('file-0');
    type('cd /d D:\\tmp');
    caret(6);

    expect(fireEvent.keyDown(cmd()!, { key: 'k', ctrlKey: true })).toBe(false);
    expect(cmd()?.value).toBe('cd /d ');
    expect(sel()).toEqual([6, 6]);
  });

  it('Ctrl+W убирает слово слева вместе с пробелом у каретки', async () => {
    renderPanel({ cmdHistory: [] });
    await screen.findByText('file-0');
    type('git commit ');
    caret(11);

    expect(fireEvent.keyDown(cmd()!, { key: 'w', ctrlKey: true })).toBe(false);
    expect(cmd()?.value).toBe('git ');
    expect(sel()).toEqual([4, 4]);
  });

  it('Ctrl+T убирает слово справа вместе с пробелом у каретки', async () => {
    renderPanel({ cmdHistory: [] });
    await screen.findByText('file-0');
    type('git commit -m');
    caret(3);

    expect(fireEvent.keyDown(cmd()!, { key: 't', ctrlKey: true })).toBe(false);
    expect(cmd()?.value).toBe('git -m');
    expect(sel()).toEqual([3, 3]);
  });

  it('Ctrl+K при выделении убирает выделенное и хвост', async () => {
    renderPanel({ cmdHistory: [] });
    await screen.findByText('file-0');
    type('robocopy src dst /MIR');
    caret(9, 16);

    expect(fireEvent.keyDown(cmd()!, { key: 'k', ctrlKey: true })).toBe(false);
    expect(cmd()?.value).toBe('robocopy ');
    expect(sel()).toEqual([9, 9]);
  });

  it('правка снимает навигацию по истории', async () => {
    renderPanel({ cmdHistory: ['старая', 'свежая'] });
    await screen.findByText('file-0');

    fireEvent.keyDown(cmd()!, { key: 'ArrowUp' });
    expect(cmd()?.value).toBe('свежая');
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBe('true');

    caret(3);
    fireEvent.keyDown(cmd()!, { key: 'k', ctrlKey: true });
    expect(cmd()?.value).toBe('све');
    expect(cmd()?.getAttribute('data-cmd-recalled')).toBeNull();

    // Сброс наблюдаем именно стрелкой: без него навигация осталась бы на индексе
    // вызванной строки, и следующая `ArrowUp` вернула бы «старая» вместо каретки.
    fireEvent.keyDown(cmd()!, { key: 'ArrowUp' });
    expect(cmd()?.value).toBe('све');
  });

  it('Enter после правки берёт текст, который остался в поле', async () => {
    renderPanel({ cmdHistory: [] });
    await screen.findByText('file-0');
    type('dir /s лишнее');
    caret(6);

    fireEvent.keyDown(cmd()!, { key: 'k', ctrlKey: true });
    expect(cmd()?.value).toBe('dir /s');
    // Состояние поля и напечатанное в нём обязаны совпадать: иначе Enter выполнил бы
    // стёртый хвост, который пользователь уже не видит.
    fireEvent.keyDown(cmd()!, { key: 'Enter' });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.runCommandLine.mock.calls[0]?.[1]).toBe('dir /s');
  });

  it('сдвиг и Alt оставляют клавишу нативному поведению', async () => {
    renderPanel({ cmdHistory: ['dir /s'] });
    await screen.findByText('file-0');
    type('ping host');
    caret(2);

    // `Ctrl+Shift+A` открывает окно закрепления вкладок, `Ctrl+Alt+K` никем в поле
    // не занят — ни одна из связок не имеет права править строку.
    expect(fireEvent.keyDown(cmd()!, { key: 'a', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(cmd()?.value).toBe('ping host');
    expect(sel()).toEqual([2, 2]);

    expect(fireEvent.keyDown(cmd()!, { key: 'k', ctrlKey: true, altKey: true })).toBe(true);
    expect(cmd()?.value).toBe('ping host');
    expect(sel()).toEqual([2, 2]);
  });

  it('буква без модификатора остаётся набором текста', async () => {
    renderPanel({ cmdHistory: [] });
    await screen.findByText('file-0');
    type('dir k');
    caret(3);

    expect(fireEvent.keyDown(cmd()!, { key: 'k' })).toBe(true);
    expect(cmd()?.value).toBe('dir k');
    expect(sel()).toEqual([3, 3]);
  });

  it('подсказка поля называет пять донорских клавиш', async () => {
    renderPanel();
    await screen.findByText('file-0');
    const title = cmd()?.getAttribute('title') ?? '';
    expect(title).toContain('Ctrl+A выделяет всю строку');
    expect(title).toContain('Ctrl+Y очищает её, оставляя каретку в поле');
    expect(title).toContain('Ctrl+K стирает до конца');
    expect(title).toContain('Ctrl+W — слово слева от каретки');
    expect(title).toContain('Ctrl+T — справа');
  });

  it('подсказка поля называет раскрытие каталога перехода', async () => {
    renderPanel();
    await screen.findByText('file-0');
    const title = cmd()?.getAttribute('title') ?? '';
    expect(title).toContain('cd выполняется внутри');
    // Подсказка — единственное место, где клавиша видит пользователь до ввода:
    // без этой строки про ~ и переменные никто не узнает до ввода.
    expect(title).toContain('~ и переменные окружения');
  });
});
// Этап 194 (TC 3.2, #331 (б)): `n`/`p` быстрого просмотра шагают курсором этого списка.
// Команда идёт панели, а не читается поверх неё из `App`: позицию курсора, прокрутку строки и
// отметки знает только список.
describe('шаг курсора командой из быстрого просмотра (TC 3.2, #331 (б))', () => {
  const step = (kind: 'file-next' | 'file-prev', token: number): PanelCommand => ({
    side: 'left', kind, token,
  });
  const cursorPath = () => document.querySelector('[data-cursor]')?.getAttribute('data-entry-path') ?? null;

  function threeRows() {
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      offset: query.offset,
      limit: 200,
      total: 3,
      entries: [entry('apple.txt'), entry('banana.txt'), entry('cherry.txt')],
    }));
  }

  it('file-next и file-prev двигают курсор на строку', async () => {
    threeRows();
    const { rerender, props } = renderPanel();
    await screen.findByText('apple.txt');
    expect(cursorPath()).toBe('/tmp/home/apple.txt');

    rerender(<FilePanel {...props} panelCommand={step('file-next', 1)} />);
    expect(cursorPath()).toBe('/tmp/home/banana.txt');
    expect(screen.getByRole('option', { name: /banana/ })).toHaveAttribute('aria-selected', 'true');
    expect(props.onCursorChange).toHaveBeenLastCalledWith(
      'left',
      expect.objectContaining({ name: 'banana.txt' }),
    );

    rerender(<FilePanel {...props} panelCommand={step('file-prev', 2)} />);
    expect(cursorPath()).toBe('/tmp/home/apple.txt');
  });

  it('тот же токен не двигает курсор дважды', async () => {
    threeRows();
    const { rerender, props } = renderPanel();
    await screen.findByText('apple.txt');
    rerender(<FilePanel {...props} panelCommand={step('file-next', 1)} />);
    expect(cursorPath()).toBe('/tmp/home/banana.txt');
    // Перерисовка с уже применённым счётчиком — не новое нажатие.
    rerender(<FilePanel {...props} panelCommand={step('file-next', 1)} />);
    expect(cursorPath()).toBe('/tmp/home/banana.txt');
  });

  it('команда чужой панели курсор не трогает', async () => {
    threeRows();
    const { rerender, props } = renderPanel();
    await screen.findByText('apple.txt');
    rerender(<FilePanel {...props} panelCommand={{ side: 'right', kind: 'file-next', token: 1 }} />);
    expect(cursorPath()).toBe('/tmp/home/apple.txt');
  });

  it('краи списка держат курсор: за границу команда не уходит', async () => {
    threeRows();
    const { rerender, props } = renderPanel();
    await screen.findByText('apple.txt');
    rerender(<FilePanel {...props} panelCommand={step('file-prev', 1)} />);
    expect(cursorPath()).toBe('/tmp/home/apple.txt');

    for (let token = 2; token <= 5; token += 1) {
      rerender(<FilePanel {...props} panelCommand={step('file-next', token)} />);
    }
    expect(cursorPath()).toBe('/tmp/home/cherry.txt');
  });

  it('шаг из быстрого просмотра снимает набранное отметкой выделение', async () => {
    threeRows();
    const { rerender, props } = renderPanel();
    await screen.findByText('apple.txt');
    const listbox = screen.getByRole('listbox');
    // `Insert` набирает выделение на нескольких строках…
    fireEvent.keyDown(listbox, { key: 'Insert' });
    fireEvent.keyDown(listbox, { key: 'Insert' });
    expect(screen.getByRole('option', { name: /apple/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: /banana/ })).toHaveAttribute('aria-selected', 'true');
    expect(cursorPath()).toBe('/tmp/home/cherry.txt');
    // …а `file-prev` ведёт себя как стрелка вверх: курсор становится единственным
    // выделением — тот же признак, что у `ArrowUp` в списке, иначе показ и будущая
    // операция разошлись бы.
    rerender(<FilePanel {...props} panelCommand={step('file-prev', 1)} />);
    expect(cursorPath()).toBe('/tmp/home/banana.txt');
    expect(screen.getByRole('option', { name: /banana/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: /apple/ })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('option', { name: /cherry/ })).toHaveAttribute('aria-selected', 'false');
  });
});

describe('цвет вкладки на подключение (WINSCP 1.6, «Session color»)', () => {
  const strip = () => Array.from(document.querySelectorAll('[data-tab-id]'));
  /// Инлайн-стиль читается через объект `style`, а не через атрибут (замер Этапа 192). Форма
  /// значения нормализуется к одному виду, чтобы сверка не зависела от того, как jsdom
  /// сериализует цвет, но сама величина оставалась проверяемой.
  const edgeColor = (node: Element | undefined) =>
    ((node as HTMLElement | undefined)?.style.borderTopColor ?? '').replace(/\s+/g, ' ');
  const openColorMenu = async (index = 0) => {
    rightClick(strip()[index]);
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Цвет вкладки$/ }));
  };
  const checkedMark = (item: HTMLElement) => item.querySelector('svg.text-blue-400') !== null;

  it('красит верхнюю грань всех вкладок одного подключения', async () => {
    // Донор держит цвет на сеанс: «If you like, you can associate color with each session. The
    // color will influence file panels, tab...», поэтому у двух вкладок локальной панели
    // (подпись `/`) грань одна и та же.
    renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], sessionColors: { '/': 'red' } });
    await screen.findByRole('button', { name: 'a' });
    expect(strip()[0]?.getAttribute('data-tab-color')).toBe('red');
    expect(edgeColor(strip()[0])).toMatch(/^(#ef4444|rgb\(239, 68, 68\))$/);
    expect(strip()[1]?.getAttribute('data-tab-color')).toBe('red');
    expect(edgeColor(strip()[1])).toMatch(/^(#ef4444|rgb\(239, 68, 68\))$/);
  });

  it('не ставит знак и грань, когда окрашено другое подключение', async () => {
    renderPanel({ initialPaths: ['/tmp/a'], sessionColors: { 'macmini:': 'red' } });
    await screen.findByRole('button', { name: 'a' });
    // Пустой атрибут и пустое значение стиля — «своего цвета нет»: иначе вкладка получила бы
    // грань чужого подключения.
    expect(strip()[0]?.getAttribute('data-tab-color')).toBeNull();
    expect(edgeColor(strip()[0])).toBe('');
  });

  it('грань берётся из пути вкладки, а не из пути панели', async () => {
    // Панель стоит в локальном каталоге, вторая вкладка — на хосте: цвет подписи `/` обязана
    // получить только первая. Подмена пути панели превратила бы окраску в «активна эта панель».
    renderPanel({ initialPaths: ['/tmp/a', 'macmini:/tmp/b'], sessionColors: { '/': 'red' } });
    await screen.findByRole('button', { name: 'a' });
    expect(strip()[0]?.getAttribute('data-tab-color')).toBe('red');
    expect(strip()[1]?.getAttribute('data-tab-color')).toBeNull();
  });

  it('подпись вкладки называет цвет словом', async () => {
    renderPanel({ initialPaths: ['/tmp/a'], sessionColors: { '/': 'red' } });
    const button = await screen.findByRole('button', { name: 'a' });
    // Живого прогона меню на Windows нет (#247), и различение по одному тону недоступно
    // проверке: имя цвета в подсказке делает признак наблюдаемым.
    expect(button.getAttribute('title')).toBe('/tmp/a · цвет вкладки: Красный');
  });

  it('переименованная вкладка без цвета остаётся с прежней подсказкой', async () => {
    // Страж подсказки смотрит на имя и на цвет вместе: без ветки по имени у переименованной
    // вкладки подсказка пропала бы, хотя путь в ней нужен и без окраски.
    renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByRole('button', { name: 'a' });
    fireEvent.doubleClick(screen.getByRole('button', { name: 'a' }));
    const field = screen.getByRole('textbox', { name: /Имя вкладки/ });
    fireEvent.change(field, { target: { value: 'Черновик' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(screen.getByRole('button', { name: 'Черновик' }).getAttribute('title'))
      .toBe('Черновик — /tmp/a');
  });

  it('окрашивает подложку строки пути той же панели', async () => {
    renderPanel({ initialPaths: ['/tmp/a'], sessionColors: { '/': 'blue' } });
    await screen.findByRole('button', { name: 'a' });
    const bar = document.querySelector('[data-breadcrumb="left"]') as HTMLElement;
    expect(bar.getAttribute('data-panel-color')).toBe('blue');
    // Прозрачная подложка, а не сплошной цвет: донор красит фон панели целиком, но сплошной
    // цвет под светлыми строками списка съедает контраст имён файлов.
    expect(bar.style.backgroundColor.replace(/\s+/g, ' ')).toBe('rgba(59, 130, 246, 0.16)');
  });

  it('галочка читается по вкладке, а не по пути панели', async () => {
    // Панель стоит в `/tmp/a`, меню открыто на удалённой вкладке: подпись `macmini:` обязана
    // дать галочку на «Синий». Чтение пути панели оставило бы подменю без галочки — и пользователь
    // выбрал бы цвет поверх уже стоящего.
    renderPanel({
      initialPaths: ['/tmp/a', 'macmini:/tmp/b'],
      initialActiveIndex: 0,
      sessionColors: { 'macmini:': 'blue' },
    });
    await screen.findByRole('button', { name: 'a' });
    await openColorMenu(1);
    const items = await screen.findAllByRole('menuitem', { name: /^(Синий|Красный)$/ });
    expect(items.filter((item) => checkedMark(item)).map((item) => item.textContent)).toEqual(['Синий']);
  });

  it('подложка берётся из пути панели, а не из первой вкладки', async () => {
    // Первая вкладка — на хосте, панель стоит во второй (локальной): подложка не обязана
    // переезжать за первой вкладкой, иначе цвет чужого подключения виден на локальном каталоге.
    renderPanel({
      initialPaths: ['macmini:/tmp/a', '/tmp/b'],
      initialActiveIndex: 1,
      sessionColors: { 'macmini:': 'red' },
    });
    await screen.findByRole('button', { name: 'b' });
    const bar = document.querySelector('[data-breadcrumb="left"]') as HTMLElement;
    expect(bar.getAttribute('data-panel-color')).toBeNull();
    expect(bar.style.backgroundColor).toBe('');
  });

  it('пункт «Без цвета» гасится на неокрашенной вкладке', async () => {
    renderPanel({ initialPaths: ['/tmp/a'] });
    await screen.findByRole('button', { name: 'a' });
    await openColorMenu();
    // Снятие там, где цвета нет, отключено: пункт иначе читался бы как работающий над пустотой.
    expect(await screen.findByRole('menuitem', { name: /^Без цвета$/ })).toBeDisabled();
  });

  it('пункт «Без цвета» снимает цвет нулём', async () => {
    const { props } = renderPanel({ initialPaths: ['/tmp/a'], sessionColors: { '/': 'green' } });
    await screen.findByRole('button', { name: 'a' });
    await openColorMenu();
    const none = await screen.findByRole('menuitem', { name: /^Без цвета$/ });
    expect(none).toBeEnabled();
    fireEvent.click(none);
    expect(props.onSessionColor).toHaveBeenCalledWith('/tmp/a', null);
  });

  it('подменю отдаёт наверх путь вкладки, а не путь панели', async () => {
    const { props } = renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'] });
    await screen.findByRole('button', { name: 'a' });
    // Панель не правит настройки: цвет принадлежит подключению, а хранилище и журнал живут в App.
    await openColorMenu(1);
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Красный$/ }));
    expect(props.onSessionColor).toHaveBeenCalledWith('/tmp/b', 'red');
  });

  it('галочка подменю стоит ровно на текущем цвете', async () => {
    renderPanel({ initialPaths: ['/tmp/a'], sessionColors: { '/': 'green' } });
    await screen.findByRole('button', { name: 'a' });
    await openColorMenu();
    const items = await screen.findAllByRole('menuitem', {
      name: /^(Красный|Оранжевый|Жёлтый|Зелёный|Голубой|Синий|Фиолетовый|Серый)$/,
    });
    expect(items.length).toBe(8);
    expect(items.filter((item) => checkedMark(item)).map((item) => item.textContent)).toEqual(['Зелёный']);
  });
});

describe('окно «Отметить группу» (TC 1.5, донорские Num+ / Num− / Num*)', () => {
  const MIB = 1024 * 1024;

  // Три строки нужны, чтобы условие по размеру разделил страницу: файл выше
  // границы, файл ниже и каталог, у которого размера в списке нет.
  const threeRows = async (_path: string, query: { offset?: number }) => ({
    entries: [
      { ...entry('big.bin'), extension: 'bin', size: 5 * MIB },
      { ...entry('small.txt'), extension: 'txt', size: 1024 },
      { ...entry('sub'), isDir: true, extension: null, size: null, modified: null },
    ],
    total: 3,
    offset: query.offset ?? 0,
    limit: 200,
  });

  const shell = () => document.querySelector<HTMLElement>('[data-mark-group]');
  const minField = () => screen.getByRole('textbox', { name: 'Минимальный размер группы' });
  const maxField = () => screen.getByRole('textbox', { name: 'Максимальный размер группы' });
  const unitField = () => screen.getByLabelText('Единица размера группы');
  const afterField = () => screen.getByLabelText('Дата изменения группы не раньше');
  const hiddenField = () => screen.getByLabelText('Атрибут: Скрытый');
  const applyButton = () => document.querySelector<HTMLButtonElement>('[data-mark-group-apply]');
  const row = (name: string) => document.querySelector(`[data-entry-path="/tmp/home/${name}"]`);
  const shownNames = () =>
    Array.from(document.querySelectorAll('[data-entry-path]')).map((node) =>
      node.getAttribute('data-entry-path')?.split('/').pop(),
    );
  const payload = (onSelectionChange: ReturnType<typeof vi.fn>) =>
    onSelectionChange.mock.calls.at(-1)?.[1] as { entries: FileEntry[]; scope?: unknown };
  const names = (onSelectionChange: ReturnType<typeof vi.fn>) =>
    payload(onSelectionChange).entries.map((item) => item.name);
  const openBy = (code: 'NumpadAdd' | 'NumpadSubtract', modifiers: Record<string, boolean> = {}) =>
    fireEvent.keyDown(screen.getByRole('listbox'), { code, key: code === 'NumpadAdd' ? '+' : '-', ...modifiers });

  it('Num+ открывает окно, где ни одного условия не задано', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');

    openBy('NumpadAdd');

    expect(shell()?.getAttribute('data-mark-group-mode')).toBe('add');
    expect(shell()?.getAttribute('data-mark-group-blocked')).toBe('true');
    expect(applyButton()).toBeDisabled();
    expect(screen.getByText('Условия не заданы.')).toBeInTheDocument();
    // Причина отказа стоит на кнопке: без подсказки мёртвая кнопка выглядит сломанной поверхностью.
    expect(applyButton()?.title).toContain('Не задано ни одного условия');
    // Подвал называет глагол той же формы, что и кнопка: «отметить» для отметки.
    expect(shell()?.textContent).toContain('Enter — отметить · Esc — закрыть без изменения');
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('Группа'), expect.anything());
  });

  it('Num− открывает снятие отметки с группы', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    renderPanel();
    await screen.findByText('small.txt');

    openBy('NumpadSubtract');

    expect(screen.getByRole('dialog', { name: 'Снять отметку с группы' })).toBeInTheDocument();
    expect(shell()?.getAttribute('data-mark-group-mode')).toBe('remove');
    expect(applyButton()?.textContent).toBe('Снять');
    expect(shell()?.textContent).toContain('Enter — снять · Esc — закрыть без изменения');
  });

  it('Enter без условий не трогает выделение и оставляет окно открытым', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadAdd');
    fireEvent.click(row('big.bin')!);
    const calls = props.onSelectionChange.mock.calls.length;

    fireEvent.keyDown(shell() as Element, { key: 'Enter' });

    expect(screen.queryByRole('dialog', { name: 'Отметить группу' })).toBeInTheDocument();
    expect(props.onSelectionChange.mock.calls.length).toBe(calls);
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('Группа'), expect.anything());
  });

  it('Num* обращает выделение без окна', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');

    fireEvent.keyDown(screen.getByRole('listbox'), { code: 'NumpadMultiply', key: '*' });

    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['big.bin', 'small.txt', 'sub']));
    expect(shell()).toBeNull();
  });

  it('Alt+Num+ отмечает по расширению и не открывает окно', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    fireEvent.click(row('big.bin')!);

    openBy('NumpadAdd', { altKey: true });

    // Снятая проверка `altKey` открыла бы окно вместо группы по маске — здесь это
    // видно по тому, что поверхности окна нет вовсе.
    expect(names(props.onSelectionChange)).toEqual(['big.bin']);
    expect(shell()).toBeNull();

    // Alt+Num* — донорской команды нет: страж ветки умножения не даёт обращению
    // сработать поверх группы по расширению. Отрицание построено на том же входе,
    // что и зелёный `Num*` выше, иначе снятый страж остался бы невидим.
    const calls = props.onSelectionChange.mock.calls.length;
    fireEvent.keyDown(screen.getByRole('listbox'), { code: 'NumpadMultiply', key: '*', altKey: true });
    expect(props.onSelectionChange.mock.calls.length).toBe(calls);
  });

  it('размер от 2 МиБ отмечает файл выше границы и каталог, журнал называет счётчики', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadAdd');

    fireEvent.change(minField(), { target: { value: '2' } });

    expect(shell()?.getAttribute('data-mark-group-blocked')).toBeNull();
    expect(applyButton()).toBeEnabled();
    expect(screen.getByText('Подходит 2 из 3 строк, отметка изменится у 2.')).toBeInTheDocument();

    fireEvent.click(applyButton() as HTMLButtonElement);

    // Каталог проходит условие по размеру: у него значения нет в списке, и
    // отсеивание такой строки молча сузило бы группу до файлов.
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['big.bin', 'sub']));
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: отмечено 2 из 3 строк, подошло 2 · размер ≥ 2 МиБ',
      'info',
    );
    expect(shownNames()).toEqual(['big.bin', 'small.txt', 'sub']);
  });

  it('ни одна строка не подходит — журнал пишет отказ уровнем warning', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadAdd');

    // Тип «файлы» обязателен: каталог условие размера проходит всегда, и с типом
    // «всё» нулевой счётчик означал бы лишь то, что границы выбраны неверно.
    fireEvent.click(within(shell() as HTMLElement).getByRole('button', { name: 'файлы' }));
    fireEvent.change(minField(), { target: { value: '900' } });

    expect(shell()?.getAttribute('data-mark-group-matched')).toBe('0');
    expect(shell()?.getAttribute('data-mark-group-blocked')).toBeNull();
    expect(applyButton()).toBeEnabled();

    fireEvent.click(applyButton() as HTMLButtonElement);

    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: ни одна строка не подходит · только файлы · размер ≥ 900 МиБ · строк 3',
      'warning',
    );
    expect(names(props.onSelectionChange)).toEqual([]);
    expect(shell()).toBeNull();
  });

  it('отказ пустой группы при объявленной области называет и её снятие', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(payload(props.onSelectionChange).scope).toBeTruthy());
    props.onLog.mockClear();

    openBy('NumpadSubtract');
    fireEvent.click(within(shell() as HTMLElement).getByRole('button', { name: 'файлы' }));
    fireEvent.change(minField(), { target: { value: '900' } });
    fireEvent.click(applyButton() as HTMLButtonElement);

    // Отметка не изменилась, а область всё равно снята: без второй фразы журнал
    // описывал бы чистый отказ там, где выделение каталога исчезло.
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: ни одна строка не подходит · только файлы · размер ≥ 900 МиБ · строк 3 · область «весь каталог» снята',
      'warning',
    );
    expect(payload(props.onSelectionChange).scope).toBeUndefined();
  });

  it('снятие убирает только подходящие строки, остальное выделение живёт', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    fireEvent.click(row('big.bin')!);
    fireEvent.click(row('small.txt')!, { ctrlKey: true });
    openBy('NumpadSubtract');

    fireEvent.change(minField(), { target: { value: '2' } });

    // Подошло 2 (big.bin и каталог), а изменится 1: каталог не был отмечен.
    expect(shell()?.getAttribute('data-mark-group-matched')).toBe('2');
    expect(shell()?.getAttribute('data-mark-group-changed')).toBe('1');
    expect(screen.getByText('Подходит 2 из 3 строк, отметка изменится у 1.')).toBeInTheDocument();

    fireEvent.click(applyButton() as HTMLButtonElement);

    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['small.txt']));
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: снято 1 из 3 строк, подошло 2 · размер ≥ 2 МиБ',
      'info',
    );
  });

  it('мусор в поле размера блокирует кнопку и называет поле, пустое поле ведёт отказ по-другому', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadAdd');

    fireEvent.change(minField(), { target: { value: 'abc' } });

    expect(screen.getByText('«Размер от»: «abc» — не число')).toBeInTheDocument();
    // Причина другая, и подписываться она обязана другой строкой: «условий нет»
    // поверх битого поля скрыло бы, что пользователь именно опечатался.
    expect(screen.queryByText(/Не задано ни одного условия — отметка/)).toBeNull();
    expect(shell()?.getAttribute('data-mark-group-blocked')).toBe('true');
    expect(applyButton()).toBeDisabled();
    fireEvent.keyDown(shell() as Element, { key: 'Enter' });
    expect(shell()).not.toBeNull();

    // Оба отказа рисуются по-разному: «нет условий» и «условие неразборчиво» —
    // разные причины, и подмена одной другой молчала бы о настоящем.
    fireEvent.change(minField(), { target: { value: '' } });
    expect(screen.queryByText(/не число/)).toBeNull();
    expect(screen.getByText('Условия не заданы.')).toBeInTheDocument();
    expect(shell()?.getAttribute('data-mark-group-blocked')).toBe('true');
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('Группа'), expect.anything());
  });

  it('верхняя граница размера и смена единицы меняют состав группы', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadAdd');

    fireEvent.change(maxField(), { target: { value: '1' } });

    // Файл выше границы отсеивается, каталог остаётся: «до 1 МиБ» берётся из
    // правого поля, а не из левого.
    expect(screen.getByText('Подходит 2 из 3 строк, отметка изменится у 2.')).toBeInTheDocument();
    fireEvent.click(applyButton() as HTMLButtonElement);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['small.txt', 'sub']));
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: отмечено 2 из 3 строк, подошло 2 · размер ≤ 1 МиБ',
      'info',
    );

    openBy('NumpadAdd');
    fireEvent.change(unitField(), { target: { value: 'b' } });

    // Та же цифра в другой единице — другое условие: с зашитой «МиБ» переключатель
    // поля ничего бы не менял.
    expect(screen.getByText('Подходит 1 из 3 строк, отметка изменится у 0.')).toBeInTheDocument();
    fireEvent.click(applyButton() as HTMLButtonElement);
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: подошло 1 из 3 строк, отмечать нечего · размер ≤ 1 Б',
      'warning',
    );
  });

  it('тип «каталоги» и дата «не раньше» отсеивают файлы страницы', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadAdd');

    fireEvent.click(within(shell() as HTMLElement).getByRole('button', { name: 'каталоги' }));
    fireEvent.change(afterField(), { target: { value: '2026-12-01' } });

    expect(screen.getByText('Подходит 1 из 3 строк, отметка изменится у 1.')).toBeInTheDocument();
    fireEvent.click(applyButton() as HTMLButtonElement);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['sub']));
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: отмечено 1 из 3 строк, подошло 1 · только каталоги · изменён с 2026-12-01',
      'info',
    );
  });

  it('условие по скрытому атрибуту уходит в фильтр тем же полем', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadAdd');

    fireEvent.change(hiddenField(), { target: { value: 'yes' } });

    // Ни одна строка страницы не скрыта: условие обязано дать нулевой счётчик, а
    // не молча отметить весь каталог.
    expect(shell()?.getAttribute('data-mark-group-matched')).toBe('0');
    fireEvent.click(applyButton() as HTMLButtonElement);
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: ни одна строка не подходит · скрытый: да · строк 3',
      'warning',
    );
    expect(names(props.onSelectionChange)).toEqual([]);
  });

  it('окно забирает фокус сразу и закрывается кликом по подложке', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadAdd');
    const calls = props.onSelectionChange.mock.calls.length;

    // Без начального фокуса первые клавиши ушли бы списку: `Esc` закрыл бы панель,
    // а не окно, и `Enter` отметил бы строку под курсором.
    expect(shell()).toHaveFocus();

    fireEvent.pointerDown(shell() as Element);
    expect(shell()).not.toBeNull();
    fireEvent.pointerDown(shell()?.parentElement as Element);
    expect(shell()).toBeNull();
    expect(props.onSelectionChange.mock.calls.length).toBe(calls);
  });

  it('группа считается по загруженной странице, а не по показанному списку', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const panel = renderPanel();
    await screen.findByText('small.txt');
    fireEvent.click(row('big.bin')!);
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(shownNames()).toEqual(['big.bin']));

    openBy('NumpadAdd');
    fireEvent.change(minField(), { target: { value: '2' } });

    // Предпросмотр окна тоже обязан смотреть страницу: срез на показанный список
    // дал бы «1 из 1» — каталог `sub` скрыт режимом и в нём нечего было бы отметить.
    expect(shell()?.getAttribute('data-mark-group-matched')).toBe('2');
    expect(screen.getByText('Подходит 2 из 3 строк, отметка изменится у 1.')).toBeInTheDocument();

    fireEvent.click(applyButton() as HTMLButtonElement);

    // `sub` скрыт режимом «только выделенные», потому что ещё не отмечен: по
    // показанному списку команда не добавила бы ничего.
    await waitFor(() => expect(shownNames()).toEqual(['big.bin', 'sub']));
    expect(names(panel.props.onSelectionChange)).toEqual(['big.bin', 'sub']);
  });

  it('отметка группы снимает объявленную область выделения', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(payload(props.onSelectionChange).scope).toBeTruthy());
    props.onLog.mockClear();

    openBy('NumpadAdd');
    fireEvent.change(minField(), { target: { value: '2' } });
    fireEvent.click(applyButton() as HTMLButtonElement);

    // Каталог на 401 объект остаётся целиком неразвёрнутым: сообщение «выделен
    // весь каталог» после отметки по странице врало бы о размере операции.
    await waitFor(() => expect(payload(props.onSelectionChange).scope ?? null).toBeNull());
    // Оба охвата здесь nonzero: страница недогружена (400 объектов вне неё) и область
    // снята — называется только снятая область, и строка группа печатает сама, а не
    // молчит вместе с исчезнувшей плашкой.
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: ни одна строка не подходит · размер ≥ 2 МиБ · строк 1 · область «весь каталог» снята',
      'warning',
    );
  });

  it('недогруженная страница называется в строке группы без объявленной области', async () => {
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [
        { ...entry('big.bin'), extension: 'bin', size: 5 * MIB },
        { ...entry('small.txt'), extension: 'txt', size: 1024 },
        { ...entry('sub'), isDir: true, extension: null, size: null, modified: null },
      ],
      total: 9,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    props.onLog.mockClear();

    openBy('NumpadAdd');
    fireEvent.change(minField(), { target: { value: '2' } });
    fireEvent.click(applyButton() as HTMLButtonElement);

    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['big.bin', 'sub']));
    // Область не объявлена, поэтому хвост про остаток страницы обязано печатать:
    // «отмечено 2 из 3 строк» без него читается как отметка всего каталога.
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: отмечено 2 из 3 строк, подошло 2 · размер ≥ 2 МиБ · вне страницы ещё 6 объектов',
      'info',
    );
  });

  it('все подходящие уже отмечены — журнал говорит «отмечать нечего»', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    openBy('NumpadAdd');

    fireEvent.change(minField(), { target: { value: '2' } });

    expect(screen.getByText('Подходит 2 из 3 строк, отметка изменится у 0.')).toBeInTheDocument();

    fireEvent.click(applyButton() as HTMLButtonElement);

    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: подошло 2 из 3 строк, отмечать нечего · размер ≥ 2 МиБ · область «весь каталог» снята',
      'warning',
    );
  });

  it('снятие на пустом выделении говорит «снимать нечего»', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadSubtract');

    fireEvent.change(minField(), { target: { value: '2' } });

    fireEvent.click(applyButton() as HTMLButtonElement);

    // Отдельная форма для съёма: «отмечать нечего» на снятии описывало бы не ту команду.
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: подошло 2 из 3 строк, снимать нечего · размер ≥ 2 МиБ',
      'warning',
    );
    expect(names(props.onSelectionChange)).toEqual([]);
  });

  it('Esc закрывает окно, возвращает фокус списку и не уходит наружу', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');
    fireEvent.click(row('big.bin')!);
    const calls = props.onSelectionChange.mock.calls.length;
    let leaked = 0;
    const spy = () => {
      leaked += 1;
    };

    openBy('NumpadAdd');
    // Слушатель навешивается после открытия: клавиша, которая сама открыла окно,
    // тоже уходит в `window`, и счётчик утечки ловил бы её.
    window.addEventListener('keydown', spy);
    // Предпосылка возврата фокуса: пока клавиши у окна, `Esc` читается ему. Клик
    // по строке сам ставит фокус на список, поэтому он обязан быть ДО открытия —
    // иначе снятие возврата фокуса остаётся невидимым.
    expect(shell()).toHaveFocus();

    fireEvent.keyDown(shell() as Element, { key: 'Escape' });
    window.removeEventListener('keydown', spy);

    expect(leaked).toBe(0);
    expect(shell()).toBeNull();
    expect(screen.getByRole('listbox')).toHaveFocus();
    expect(props.onSelectionChange.mock.calls.length).toBe(calls);
  });

  it('повторное открытие окна показывает набранные границы', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    renderPanel();
    await screen.findByText('small.txt');
    openBy('NumpadAdd');
    fireEvent.change(minField(), { target: { value: '2' } });
    fireEvent.keyDown(shell() as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    openBy('NumpadSubtract');

    // Черновик живёт в панели: сброс при закрытии стирал бы границу, которую
    // пользователь набрал для второй команды подряд.
    expect(minField()).toHaveValue('2');
    // В снятии при пустом выделении меняется только глагол предпросчёта:
    // подходящих строк два, а отметку снимает не с чего.
    expect(screen.getByText('Подходит 2 из 3 строк, отметка изменится у 0.')).toBeInTheDocument();
  });

  it('пункты контекстного меню открывают обе формы окна', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    renderPanel();
    await screen.findByText('small.txt');

    rightClick(row('big.bin'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Отметить группу/ }));
    expect(screen.getByRole('dialog', { name: 'Отметить группу' })).toBeInTheDocument();
    fireEvent.keyDown(shell() as Element, { key: 'Escape' });

    rightClick(row('small.txt'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Снять отметку с группы/ }));
    expect(shell()?.getAttribute('data-mark-group-mode')).toBe('remove');

    // Отрицание держит `break` своего случая: без него пункт проваливается в
    // соседнюю ветку оболочки, и снятие отметки ещё и открывает системное меню.
    expect(mocks.openShellContextMenu).not.toHaveBeenCalled();
  });

  it('команда приложения выбирает форму окна по виду команды', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props, rerender } = renderPanel();
    await screen.findByText('small.txt');

    // Команда подаётся после загрузки: брошенная на монтировании, она упёрлась бы
    // в страж загрузки и отказала бы журналом вместо окна.
    rerender(<FilePanel {...props} panelCommand={{ side: 'left', kind: 'mark-group', token: 1 }} />);
    expect(shell()?.getAttribute('data-mark-group-mode')).toBe('add');

    rerender(<FilePanel {...props} panelCommand={{ side: 'left', kind: 'unmark-group', token: 2 }} />);
    expect(shell()?.getAttribute('data-mark-group-mode')).toBe('remove');

    // Чужая сторона команду не исполняет: панель читает только свою, и окно
    // остаётся в прежней форме.
    rerender(<FilePanel {...props} panelCommand={{ side: 'right', kind: 'mark-group', token: 3 }} />);
    expect(shell()?.getAttribute('data-mark-group-mode')).toBe('remove');
  });

  it('пустой каталог отказывает без окна', async () => {
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [],
      total: 0,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const { props } = renderPanel();
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalled());

    openBy('NumpadAdd');

    // Пустая страница не имеет наблюдаемого результата, а молчание читалось бы
    // как «группа отмечена».
    expect(shell()).toBeNull();
    expect(props.onLog).toHaveBeenCalledWith('Левая панель: группа — каталог пуст', 'warning');
  });

  it('незавершённая загрузка отказывает без окна', async () => {
    mocks.listDirectory.mockImplementation(threeRows);
    const { props } = renderPanel();
    await screen.findByText('small.txt');

    // Курсор на каталоге: вход в него подвешивает запрос, и панель в этот момент
    // показывает строки прежнего пути — группа отметила бы не тот каталог.
    fireEvent.click(row('sub')!);
    mocks.listDirectory.mockImplementationOnce(() => new Promise<DirectoryPage>(() => {}));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' });
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledTimes(2));

    openBy('NumpadSubtract');

    expect(shell()).toBeNull();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: дождитесь завершения загрузки каталога',
      'warning',
    );
  });
});

describe('наборы условий окна группы (TC 1.5, #347 (в))', () => {
  const MIB = 1024 * 1024;

  const rows = async (_path: string, query: { offset?: number }) => ({
    entries: [
      { ...entry('big.bin'), extension: 'bin', size: 5 * MIB },
      { ...entry('small.txt'), extension: 'txt', size: 1024 },
      { ...entry('sub'), isDir: true, extension: null, size: null, modified: null },
    ],
    total: 3,
    offset: query.offset ?? 0,
    limit: 200,
  });

  const shell = () => document.querySelector<HTMLElement>('[data-mark-group]');
  const minField = () => screen.getByRole('textbox', { name: 'Минимальный размер группы' });
  const hiddenField = () => screen.getByLabelText('Атрибут: Скрытый');
  const nameField = () => document.querySelector('[data-mark-preset-name]') as HTMLInputElement;
  const saveButton = () => document.querySelector('[data-mark-preset-save]') as HTMLButtonElement;
  /// Чип ищется по якорю и тексту имени: доступное имя кнопки загрузки — само имя
  /// набора (`title` в расчёт не идёт), поэтому по роли нашёлся бы любой другой
  /// «Логи» в DOM, а по `data-mark-preset` — ровно чип этого набора.
  const chip = (name: string) =>
    Array.from(document.querySelectorAll('[data-mark-preset]')).find((node) => (node.textContent ?? '') === name) ?? null;

  const preset = (over: Partial<MarkGroupDraft> = {}, name = 'Логи'): MarkPreset => ({
    id: 'p1',
    name,
    draft: {
      kind: 'files',
      minSize: '2',
      maxSize: '',
      sizeUnit: 'mib',
      modifiedAfter: '',
      modifiedBefore: '',
      hidden: 'yes',
      readOnly: 'any',
      ...over,
    },
  });

  /// Окно открывается `Num+` после загрузки страницы: до первого листинга панель
  /// держит отказ «каталог пуст», и проверки видели бы его вместо полосы наборов.
  async function openWindow(options: Parameters<typeof renderPanel>[0] = {}) {
    mocks.listDirectory.mockImplementation(rows);
    const rendered = renderPanel(options);
    await screen.findByText('small.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { code: 'NumpadAdd', key: '+' });
    return rendered;
  }

  it('пока наборов нет, полоса называет себя пустой', async () => {
    await openWindow();

    expect(shell()).not.toBeNull();
    expect(document.querySelector('[data-mark-preset-empty]')).not.toBeNull();
    expect(document.querySelectorAll('[data-mark-preset]').length).toBe(0);
    // Поле и кнопка живут и при пустом списке: иначе отказ «сохранить нечего» был бы
    // отсутствием входа, а не строкой журнала.
    expect(nameField()).not.toBeNull();
    expect(saveButton()).not.toBeNull();
  });

  it('набор из приложения показан чипом с кнопкой снятия', async () => {
    await openWindow({ markPresets: [preset(), { ...preset({ minSize: '9' }, 'Исходники'), id: 'p2' }] });

    expect(chip('Логи')).not.toBeNull();
    // Полоса рисует весь список, а не первый пункт: иначе второй набор пропал бы
    // молча, и проверка ниже утверждала бы отсутствие признака.
    expect(chip('Исходники')).not.toBeNull();
    expect(document.querySelector('[data-mark-preset-empty]')).toBeNull();
    // Снятие стоит отдельной кнопкой внутри чипа: без якоря проверки читали бы
    // загрузку вместо удаления.
    expect(document.querySelector('[data-mark-preset-remove="p1"]')).not.toBeNull();
    expect(document.querySelector('[data-mark-preset-remove="p2"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Удалить набор Логи' })).toBeInTheDocument();
    expect(chip('Логи')?.getAttribute('title')).toContain('Логи');
  });

  it('клик по чипу загружает в окно весь набор, а не одно поле', async () => {
    await openWindow({ markPresets: [preset()] });
    fireEvent.change(minField(), { target: { value: '7' } });

    fireEvent.click(chip('Логи')!);

    expect((minField() as HTMLInputElement).value).toBe('2');
    expect(shell()?.getAttribute('data-mark-group-kind')).toBe('files');
    expect((hiddenField() as HTMLSelectElement).value).toBe('yes');
  });

  it('сохранение отдаёт имя без пробелов и весь черновик окна, поле очищается', async () => {
    const { props } = await openWindow();
    fireEvent.change(minField(), { target: { value: '3' } });
    fireEvent.change(nameField(), { target: { value: ' Логи ' } });

    fireEvent.click(saveButton());

    expect(props.onSaveMarkPreset).toHaveBeenCalledWith('Логи', expect.objectContaining({ minSize: '3', kind: 'any' }));
    expect(nameField().value).toBe('');
  });

  it('пустое имя глушит кнопку, занятое оставляет её нажимаемой с подсказкой', async () => {
    const { props } = await openWindow({ markPresets: [preset()] });

    expect(saveButton().disabled).toBe(true);

    // Пробельное имя — тоже пустое: кнопка глушится по обрезанному значению, иначе
    // «сохранение» ушло бы в отказ «нужно имя набора» из набранного пробела.
    fireEvent.change(nameField(), { target: { value: '   ' } });
    expect(saveButton().disabled).toBe(true);

    // Занятое имя кнопку не глушит: отказ обязан дойти до журнала, а не спрятаться
    // под неактивной кнопкой (правило Этапа 211 про ветку отказа).
    fireEvent.change(nameField(), { target: { value: 'логи' } });
    expect(saveButton().disabled).toBe(false);
    expect(document.querySelector('[data-mark-preset-taken]')).not.toBeNull();

    fireEvent.click(saveButton());
    expect(props.onSaveMarkPreset).toHaveBeenCalledWith('логи', expect.objectContaining({ minSize: '' }));
  });

  it('список наборов перечитывается без повторного открытия окна', async () => {
    const { props, rerender } = await openWindow();
    expect(chip('Логи')).toBeNull();

    // Набор появляется, пока окно открыто: панель обязана читать проп на каждый
    // рендер, иначе сохранение минут назад всплыло бы только после `Esc` и `Num+`.
    rerender(<FilePanel {...props} markPresets={[preset({}, 'Логи')]} />);

    expect(shell()).not.toBeNull();
    expect(chip('Логи')).not.toBeNull();
    expect(document.querySelector('[data-mark-preset-empty]')).toBeNull();
  });

  it('снятие отдаёт ключ и имя набора, загрузка их не трогает', async () => {
    const { props } = await openWindow({ markPresets: [preset()] });

    fireEvent.click(chip('Логи')!);
    expect(props.onDeleteMarkPreset).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Удалить набор Логи' }));
    expect(props.onDeleteMarkPreset).toHaveBeenCalledWith('p1', 'Логи');
  });
});

describe('снимок отметки и её возврат (TC 1.5, #348)', () => {
  const rows = async (_path: string, query: { offset?: number }) => ({
    entries: [entry('a.txt'), entry('b.txt'), entry('c.txt')],
    total: 3,
    offset: query.offset ?? 0,
    limit: 200,
  });
  const row = (name: string) => document.querySelector(`[data-entry-path="/tmp/home/${name}"]`);
  const payload = (onSelectionChange: ReturnType<typeof vi.fn>) =>
    onSelectionChange.mock.calls.at(-1)?.[1] as { entries: FileEntry[]; scope?: unknown };
  const names = (onSelectionChange: ReturnType<typeof vi.fn>) =>
    payload(onSelectionChange).entries.map((item) => item.name);
  const command = (token: number, kind: PanelCommand['kind']) => ({ side: 'left' as const, kind, token });
  // Событие поднимается только по `code`: донорская клавиша — черта цифровой группы, и
  // разбор по коду проверяется здесь, а не попутно. Мутант на `event.key === '/'` при
  // обоих полях выжил бы (замер серии 205: мутант обязан менять наблюдаемый вход).
  const restore = () => fireEvent.keyDown(screen.getByRole('listbox'), { code: 'NumpadDivide' });
  // Отметка кликами, а не `Ctrl+A`: у «выделить всё» есть объявленная область, и её
  // возврат печатается в строке журнала, мешая читать числа путей.
  const markRows = (...items: string[]) =>
    items.forEach((name, index) =>
      fireEvent.click(row(name)!, index === 0 ? undefined : { ctrlKey: true }),
    );

  it('без снимка клавиша отказывает названием и не трогает отметку', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props } = renderPanel();
    await screen.findByText('b.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));

    restore();

    expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение: восстанавливать нечего — снимка нет', 'warning');
    // Отказ обязан держать и отметку: снятие выделения «заодно» стёрло бы набор,
    // который пользователь только что собрал.
    expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']);
  });

  it('клавиша возврата гасится списком и не включает быстрый переход', async () => {
    mocks.listDirectory.mockImplementation(rows);
    renderPanel();
    await screen.findByText('b.txt');

    // Утечка читается по возврату события: `false` доказывает `preventDefault`
    // (замер серии 194, кейс b06). Всплытие наружу панель не гасит намеренно —
    // так же ведут себя `Num+`, `Num−` и `Num*`, а приложения-слушателя на «/» нет.
    const handled = fireEvent.keyDown(screen.getByRole('listbox'), { code: 'NumpadDivide', key: '/' });

    expect(handled).toBe(false);
    // Быстрый переход набранного символа не видит: плашка поиска не появляется.
    expect(document.querySelector('[data-quick-search]')).toBeNull();
  });

  it('черта основной строки и модификаторы возврат не поднимают', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt', 'b.txt', 'c.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));
    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение: сохранено 3 объекта', 'info'),
    );

    fireEvent.click(row('c.txt')!);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['c.txt']));
    props.onLog.mockClear();

    // Разбор идёт по `code` (TC 1.5, #348): без NumLock та же клавиша отдаёт «Delete»,
    // а черта из основной строки — знак ввода, а не команда. Модификаторы у донора
    // заняты другими действиями цифровой группы, поэтому и они возврат не поднимают.
    const presses: KeyboardEventInit[] = [
      { code: 'Slash', key: '/' },
      { code: 'NumpadDivide', altKey: true },
      { code: 'NumpadDivide', ctrlKey: true },
      { code: 'NumpadDivide', metaKey: true },
    ];
    for (const init of presses) fireEvent.keyDown(screen.getByRole('listbox'), init);

    expect(props.onLog).not.toHaveBeenCalled();
    expect(names(props.onSelectionChange)).toEqual(['c.txt']);
  });

  it('команда сохранения молчит при автоматическом снимке и возвращает снятую отметку', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt', 'b.txt', 'c.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));

    rerender(<FilePanel {...props} panelCommand={command(1, 'auto-save-selection')} />);

    // Автоматический снимок поднимается на каждую файловую операцию и молчит:
    // строка на каждую `F5` затопила бы журнал.
    expect(props.onLog).not.toHaveBeenCalled();

    fireEvent.click(row('c.txt')!);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['c.txt']));
    props.onLog.mockClear();

    restore();

    expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение: восстановлено 3 объекта из 3 строк', 'info');
  });

  it('пустая отметка отказывает явной команде и сохраняет прежний снимок', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt', 'b.txt', 'c.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));
    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение: сохранено 3 объекта', 'info'),
    );

    // Снятие выделения тулбар-командой: панель показывает пустую отметку.
    rerender(<FilePanel {...props} selectionCommand={{ side: 'left', kind: 'none', token: 1 }} />);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual([]));
    props.onLog.mockClear();

    rerender(<FilePanel {...props} panelCommand={command(2, 'save-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение: сохранять нечего — объекты не отмечены',
        'warning',
      ),
    );

    // Отказ пустой команды не пишет поверх прежнего снимка: иначе вторая команда
    // стёрла бы набор, к которому пользователь мог вернуться.
    rerender(<FilePanel {...props} panelCommand={command(3, 'restore-selection')} />);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));
  });

  it('снимок из другого каталога восстанавливаться не уходит', async () => {
    mocks.listDirectory.mockImplementation(async (path: string, query: { offset?: number }) =>
      path === '/tmp/home'
        ? {
            entries: [entry('a.txt'), { ...entry('sub'), isDir: true, extension: null }],
            total: 2,
            offset: query.offset ?? 0,
            limit: 200,
          }
        : { entries: [entry('deep.txt')], total: 1, offset: query.offset ?? 0, limit: 200 },
    );
    const { props, rerender } = renderPanel();
    await screen.findByText('a.txt');
    // Отметка кликами, а не `Ctrl+A`: снимок держится только на путях, и строка
    // сохранения не смешивается с возвратом объявленной области.
    markRows('a.txt', 'sub');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'sub']));
    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение: сохранено 2 объекта', 'info'),
    );
    props.onLog.mockClear();

    fireEvent.click(row('sub')!);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' });
    await screen.findByText('deep.txt');

    restore();

    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Выделение: снимок из другого каталога (/tmp/home), в списке (/tmp/home/sub) восстановление невозможно',
      'warning',
    );
    expect(names(props.onSelectionChange)).toEqual([]);
  });

  it('пути, которых нет на странице, не возвращаются, но называются', async () => {
    const full = async (_path: string, query: { offset?: number }) => ({
      entries: [entry('a.txt'), entry('b.txt'), entry('c.txt')],
      total: 3,
      offset: query.offset ?? 0,
      limit: 200,
    });
    // Перезагрузка без средней строки: так выглядит каталог после удаления файла,
    // пока панель перечитывается после операции.
    const shrunk = async (_path: string, query: { offset?: number }) => ({
      entries: [entry('a.txt'), entry('c.txt')],
      total: 2,
      offset: query.offset ?? 0,
      limit: 200,
    });
    mocks.listDirectory.mockImplementation(full);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt', 'b.txt', 'c.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));
    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение: сохранено 3 объекта', 'info'),
    );
    props.onLog.mockClear();

    mocks.listDirectory.mockImplementation(shrunk);
    rerender(<FilePanel {...props} panelCommand={command(2, 'refresh')} />);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'c.txt']));
    props.onLog.mockClear();

    rerender(<FilePanel {...props} panelCommand={command(3, 'restore-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение: восстановлено 2 объекта из 2 строк · вне страницы 1 объект',
        'info',
      ),
    );
    // Удалённый файл обратно не отмечается: отметка невидимой строки ушла бы в `F5`.
    expect(names(props.onSelectionChange)).toEqual(['a.txt', 'c.txt']);
    expect(row('b.txt')).toBeNull();
  });

  it('пустое пересечение отказывает и оставляет отметку пустой', async () => {
    const alpha = async (_path: string, query: { offset?: number }) => ({
      entries: [entry('a.txt')],
      total: 1,
      offset: query.offset ?? 0,
      limit: 200,
    });
    const beta = async (_path: string, query: { offset?: number }) => ({
      entries: [entry('z.txt')],
      total: 1,
      offset: query.offset ?? 0,
      limit: 200,
    });
    mocks.listDirectory.mockImplementation(alpha);
    const { props, rerender } = renderPanel();
    await screen.findByText('a.txt');
    markRows('a.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt']));
    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение: сохранено 1 объект', 'info'),
    );
    props.onLog.mockClear();

    // Тот же каталог, но страница состоит из других строк — отказа по стороне пути
    // здесь нет, и решает только пересечение со страницей.
    mocks.listDirectory.mockImplementation(beta);
    rerender(<FilePanel {...props} panelCommand={command(2, 'refresh')} />);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual([]));
    props.onLog.mockClear();

    rerender(<FilePanel {...props} panelCommand={command(3, 'restore-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение: ни одного объекта из снимка нет на загруженной странице (снимок: 1 объект)',
        'warning',
      ),
    );
    // Отказ не трогает отметку: пустая страница осталась пустой, а не «a.txt».
    expect(names(props.onSelectionChange)).toEqual([]);
  });

  it('объявленная область возвращается при живых условиях фильтра', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(payload(props.onSelectionChange).scope).toEqual({
      query: '',
      showHidden: true,
      total: 3,
    }));
    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение: сохранено 3 объекта, включая объявленную область', 'info'),
    );

    fireEvent.click(row('a.txt')!);
    await waitFor(() => expect(payload(props.onSelectionChange).scope).toBeUndefined());
    props.onLog.mockClear();

    restore();

    expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(payload(props.onSelectionChange).scope).toEqual({ query: '', showHidden: true, total: 3 });
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Выделение: восстановлено 3 объекта из 3 строк · объявленная область возвращена',
      'info',
    );
  });

  it('изменённый фильтр возвращает пути, но не объявленную область', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));
    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение: сохранено 3 объекта, включая объявленную область',
        'info',
      ),
    );

    fireEvent.click(row('c.txt')!);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['c.txt']));
    props.onLog.mockClear();

    rerender(<FilePanel {...props} showHidden={false} />);
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledTimes(2));
    props.onLog.mockClear();

    restore();

    expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(payload(props.onSelectionChange).scope).toBeUndefined();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Выделение: восстановлено 3 объекта из 3 строк · область не возвращена: условия фильтра изменились',
      'info',
    );
  });

  it('незавершённая загрузка отказывает и оставляет отметку', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    // Тот же вход, что у остальных проверок блока: отметка кликами, иначе строка
    // сохранения называет ещё и объявленную область.
    markRows('a.txt', 'b.txt', 'c.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));
    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection')} />);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение: сохранено 3 объекта', 'info'),
    );
    props.onLog.mockClear();

    fireEvent.click(row('c.txt')!);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['c.txt']));
    mocks.listDirectory.mockImplementationOnce(() => new Promise<DirectoryPage>(() => {}));
    // Перезагрузка того же каталога, а не `Enter` по строке файла: курсор стоит на
    // файле, и клавиша открыла бы объект вместо зависшего обхода списка.
    rerender(<FilePanel {...props} panelCommand={command(2, 'refresh')} />);
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledTimes(2));
    props.onLog.mockClear();

    restore();

    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: дождитесь завершения загрузки каталога',
      'warning',
    );
    expect(names(props.onSelectionChange)).toEqual(['c.txt']);
  });
});

describe('модификаторы цифровой группы (TC 1.5, #350)', () => {
  const MIB = 1024 * 1024;

  // Страница из трёх файлов и каталога: обе донорские пары различают состав отметки
  // («files» или «files+folders»), поэтому каталог обязан быть среди строк. `total`
  // больше страницы — отметка по клавише относится к загруженной странице, и остаток
  // обязан называться, а не молчать.
  const mixed = async (_path: string, query: { offset?: number }) => ({
    entries: [
      { ...entry('a.txt'), extension: 'txt' },
      { ...entry('b.log'), extension: 'log' },
      { ...entry('c.txt'), extension: 'txt' },
      { ...entry('sub'), isDir: true, extension: null, size: null, modified: null },
    ],
    total: 9,
    offset: query.offset ?? 0,
    limit: 200,
  });

  const shell = () => document.querySelector<HTMLElement>('[data-mark-group]');
  const applyButton = () => document.querySelector<HTMLButtonElement>('[data-mark-group-apply]');
  const minField = () => screen.getByRole('textbox', { name: 'Минимальный размер группы' });
  const row = (name: string) => document.querySelector(`[data-entry-path="/tmp/home/${name}"]`);
  const payload = (onSelectionChange: ReturnType<typeof vi.fn>) =>
    onSelectionChange.mock.calls.at(-1)?.[1] as { entries: FileEntry[]; scope?: unknown };
  const names = (onSelectionChange: ReturnType<typeof vi.fn>) =>
    payload(onSelectionChange).entries.map((item) => item.name);
  const KEY_BY_CODE: Record<string, string> = {
    NumpadAdd: '+',
    NumpadSubtract: '-',
    NumpadMultiply: '*',
    NumpadDivide: '/',
    Minus: '-',
    Equal: '+',
    Slash: '/',
  };
  // Разбор идёт по `code` (слой `numpadSelection.ts`), символ передаётся тот же,
  // что отдаёт клавиатура при включённом NumLock.
  const press = (code: string, modifiers: Record<string, boolean> = {}) =>
    fireEvent.keyDown(screen.getByRole('listbox'), { code, key: KEY_BY_CODE[code] ?? '', ...modifiers });
  const markRows = (...items: string[]) =>
    items.forEach((name, index) =>
      fireEvent.click(row(name)!, index === 0 ? undefined : { ctrlKey: true }),
    );

  it('Ctrl+Num+ равна Ctrl+A: весь каталог с объявленной областью', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');

    press('NumpadAdd', { ctrlKey: true });

    await waitFor(() =>
      expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.log', 'c.txt', 'sub']),
    );
    expect(payload(props.onSelectionChange).scope).toEqual({ query: '', showHidden: true, total: 9 });
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: выделен весь каталог — 9 объектов; пути будут развёрнуты при операции',
      'info',
    );
    expect(shell()).toBeNull();

    // Та же цель у `Ctrl+A`: две команды одного донорского действия обязаны совпадать
    // и по составу, и по строке журнала, иначе клавиша молча делала бы меньше меню.
    props.onLog.mockClear();
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(payload(props.onSelectionChange).scope).toEqual({ query: '', showHidden: true, total: 9 }),
    );
    expect(props.onLog).toHaveBeenLastCalledWith(
      'Левая панель: выделен весь каталог — 9 объектов; пути будут развёрнуты при операции',
      'info',
    );
  });

  it('Ctrl+Shift+Num+ отмечает страницу только файлами без объявления области', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');

    press('NumpadAdd', { ctrlKey: true, shiftKey: true });

    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.log', 'c.txt']));
    expect(payload(props.onSelectionChange).scope).toBeUndefined();
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Отметка: отмечено 3 из 4 строк, подошло 3 · только файлы · вне страницы ещё 5 объектов',
      'info',
    );
    expect(shell()).toBeNull();
  });

  it('отметка по цифре берёт загруженную страницу, а не показанный список', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const panel = renderPanel();
    await screen.findByText('b.log');
    markRows('a.txt');
    await waitFor(() => expect(names(panel.props.onSelectionChange)).toEqual(['a.txt']));
    panel.rerender(<FilePanel {...panel.props} selectedOnly />);
    await waitFor(() => expect(document.querySelectorAll('[data-entry-path]').length).toBe(1));
    panel.props.onLog.mockClear();

    press('NumpadAdd', { ctrlKey: true, shiftKey: true });

    // Скрытые режимом «только выделенные» файлы остаются частью страницы: отметка по
    // клавише относится к загруженной странице. Показанный список дал бы «отмечено 0»
    // там, где команда всё же отметила два файла, и журнал назвал бы отказ.
    await waitFor(() =>
      expect(names(panel.props.onSelectionChange)).toEqual(['a.txt', 'b.log', 'c.txt']),
    );
    expect(panel.props.onLog).toHaveBeenCalledWith(
      'Левая панель: Отметка: отмечено 2 из 4 строк, подошло 3 · только файлы · вне страницы ещё 5 объектов',
      'info',
    );
  });

  it('Ctrl+Num− снимает и каталог, Ctrl+Shift+Num− оставляет его', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');

    // Донор: «Ctrl+Num - ALWAYS unselects all files and folders», «Ctrl+Shift+Num -
    // always unselects just the files» — разница только в составе.
    markRows('a.txt', 'b.log', 'c.txt', 'sub');
    await waitFor(() =>
      expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.log', 'c.txt', 'sub']),
    );
    props.onLog.mockClear();

    press('NumpadSubtract', { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['sub']));
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Отметка: снято 3 из 4 строк, подошло 3 · только файлы · вне страницы ещё 5 объектов',
      'info',
    );

    markRows('a.txt', 'b.log', 'c.txt', 'sub');
    await waitFor(() =>
      expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.log', 'c.txt', 'sub']),
    );
    props.onLog.mockClear();

    press('NumpadSubtract', { ctrlKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual([]));
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Отметка: снято 4 из 4 строк, подошло 4 · файлы и каталоги · вне страницы ещё 5 объектов',
      'info',
    );
    expect(shell()).toBeNull();
  });

  it('снятие объявленной области называется строкой, а не молчит', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(payload(props.onSelectionChange).scope).toEqual({ query: '', showHidden: true, total: 9 }),
    );
    props.onLog.mockClear();

    press('NumpadAdd', { ctrlKey: true, shiftKey: true });

    // Область «весь каталог» отметила и недогруженные строки; команда по странице
    // её снимает, и без фразы журнал обещал бы отметку там, где её больше нет.
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Отметка: подошло 3 из 4 строк, отмечать нечего · только файлы · область «весь каталог» снята',
      'warning',
    );
    // Обе фразы про охват исключают друг друга в одной строке: страница здесь
    // недогружена (5 объектов вне неё), но называется только снятая область.
    expect(props.onLog.mock.calls.some(([text]) => text.includes('вне страницы ещё'))).toBe(false);
    expect(payload(props.onSelectionChange).scope).toBeUndefined();
    expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.log', 'c.txt', 'sub']);
  });

  it('Shift+Num* обращает только файлы, голая Num* обращает и каталог', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');

    // Каталог начинается неотмеченным: под «только файлы» инверсия сохраняет его
    // состояние, а не переводит в отмеченное. С предпосылкой «каталог уже отмечен»
    // обе формы дают одно и то же, и отметка каталога при `Shift` осталась бы
    // непроверенной (замер серии 208, кейс c10).
    markRows('a.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt']));

    press('NumpadMultiply', { shiftKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['b.log', 'c.txt']));
    expect(names(props.onSelectionChange)).not.toContain('sub');

    // Каталог добавляется к отметке отдельным `Ctrl`-кликом: голого клика хватило бы,
    // чтобы снять отметку с показанных файлов, и предпосылка второго прохода перестала
    // бы соответствовать ожидаемым числам.
    fireEvent.click(row('sub')!, { ctrlKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['b.log', 'c.txt', 'sub']));
    props.onLog.mockClear();

    // Второй проход меняет файлы обратно и оставляет каталог отмеченным: сохранение
    // отметки — вторая половина того же правила.
    press('NumpadMultiply', { shiftKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'sub']));
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Инверсия: отмечено 1, снято 2 из 4 строк, подошло 3 · только файлы · вне страницы ещё 5 объектов',
      'info',
    );
    props.onLog.mockClear();

    // Разница между двумя формами — отметка каталога: без неё `target` никто бы не читал.
    press('NumpadMultiply');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['b.log', 'c.txt']));
    expect(names(props.onSelectionChange)).not.toContain('sub');
  });

  it('инверсия называет оба числа и строки вне страницы', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');
    markRows('a.txt', 'sub');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'sub']));
    props.onLog.mockClear();

    press('NumpadMultiply');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['b.log', 'c.txt']));

    // Оба числа обязательны: «отмечено 2» без «снято 2» описывало бы отметку там,
    // где команда ещё и убрала отметку с двух строк.
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Инверсия: отмечено 2, снято 2 из 4 строк, подошло 4 · файлы и каталоги · вне страницы ещё 5 объектов',
      'info',
    );
  });

  it('инверсия только файлами не считает каталог среди подошедших строк', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');
    markRows('a.txt', 'sub');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'sub']));
    props.onLog.mockClear();

    press('NumpadMultiply', { shiftKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['b.log', 'c.txt', 'sub']));

    // Тот же вход, что и в зелёной проверке выше: разница только в числе
    // подошедших строк и в снятом числе. Подмена состава на «всё» дал бы здесь
    // «подошло 4, снято 2» и «sub» вне отметки.
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Инверсия: отмечено 2, снято 1 из 4 строк, подошло 3 · только файлы · вне страницы ещё 5 объектов',
      'info',
    );
  });

  it('инверсия после объявленной области называет её снятие, а не остаток страницы', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(payload(props.onSelectionChange).scope).toEqual({ query: '', showHidden: true, total: 9 }),
    );
    props.onLog.mockClear();

    press('NumpadMultiply');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual([]));

    // Оба охвата здесь nonzero (5 объектов вне страницы и снятая область), поэтому
    // строка обязана назвать только снятую область: без неё инверсия выглядела бы
    // съёмом отметки ровно с показанных строк.
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Инверсия: отмечено 0, снято 4 из 4 строк, подошло 4 · файлы и каталоги · область «весь каталог» снята',
      'info',
    );
    expect(props.onLog.mock.calls.some(([text]) => text.includes('вне страницы ещё'))).toBe(false);
  });

  it('пустая страница отказывает инверсии той же формой итога', async () => {
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [],
      total: 0,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const { props } = renderPanel();
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalled());
    props.onLog.mockClear();
    props.onSelectionChange.mockClear();

    press('NumpadMultiply');

    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Инверсия: ни одна строка не подходит · файлы и каталоги · строк 0',
      'warning',
    );
    // Отрицание на том же входе: отказа с пояснением быть не может, и наверх не
    // уходит ни одна отмеченная строка.
    expect(props.onLog.mock.calls.length).toBe(1);
    expect(payload(props.onSelectionChange).entries).toEqual([]);
  });

  it('Alt+Num− снимает отметку по расширению файла под курсором без окна', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');
    markRows('a.txt', 'b.log', 'c.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.log', 'c.txt']));
    props.onLog.mockClear();

    // Курсор на `c.txt` (последний клик), расширение `.txt`: снимаются оба файла
    // этой маски, `b.log` и неотмеченный каталог остаются как были. До этого шага
    // клавиша звала окно снятия группы — донор отдаёт её команде «unselect all with
    // same extension» (`.sandbox/tc-help/proc_select.htm`).
    press('NumpadSubtract', { altKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['b.log']));
    expect(shell()).toBeNull();

    press('NumpadAdd', { altKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['b.log', 'a.txt', 'c.txt']));
    expect(shell()).toBeNull();
  });

  it('файл без расширения не тянет каталог в группу по расширению', async () => {
    // У каталога `extension === null`, как у файла без точки, поэтому группа строится
    // только по файловым строкам: без стража по `isDir` `Alt+Num+` молча отметил бы
    // каталог, а снимается он другой клавишей (`Ctrl+Num−`).
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [
        entry('notes'),
        entry('todo'),
        { ...entry('a.txt'), extension: 'txt' },
        { ...entry('sub'), isDir: true, extension: null, size: null, modified: null },
      ],
      total: 4,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const { props } = renderPanel();
    await screen.findByText('notes');

    markRows('notes');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['notes']));

    press('NumpadAdd', { altKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['notes', 'todo']));
    expect(names(props.onSelectionChange)).not.toContain('sub');
    expect(shell()).toBeNull();

    press('NumpadSubtract', { altKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual([]));
    expect(shell()).toBeNull();
  });

  it('снятие по расширению называет маску, а пустой съём переводит строку в warning', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');
    markRows('a.txt', 'b.log', 'c.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.log', 'c.txt']));
    props.onLog.mockClear();

    // Курсор на `c.txt` (последний клик), поэтому группа — `.txt`: два файла
    // страницы, `b.log` и каталог вне неё.
    press('NumpadSubtract', { altKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['b.log']));
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Расширение: снято 2 из 4 строк, подошло 2 · .txt · вне страницы ещё 5 объектов',
      'info',
    );

    // Тот же вход второй раз: снимать нечего, и строка обязана отличаться уровнем,
    // иначе повторный жест читался бы как снятие.
    props.onLog.mockClear();
    press('NumpadSubtract', { altKey: true });
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Расширение: подошло 2 из 4 строк, снимать нечего · .txt · вне страницы ещё 5 объектов',
      'warning',
    );
  });

  it('файл без точки называется условием итога, а не пустой маской', async () => {
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [
        entry('notes'),
        entry('todo'),
        { ...entry('a.txt'), extension: 'txt' },
        { ...entry('sub'), isDir: true, extension: null, size: null, modified: null },
      ],
      total: 4,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const { props } = renderPanel();
    await screen.findByText('notes');
    markRows('notes');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['notes']));
    props.onLog.mockClear();

    press('NumpadAdd', { altKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['notes', 'todo']));

    // `extension === null` даёт «файлы без точки»: голая точка в журнале означала бы
    // маску «всё подряд», а страница целая — хвоста про охват здесь нет.
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Расширение: отмечено 1 из 4 строк, подошло 2 · файлы без точки',
      'info',
    );
  });

  it('расширение после объявленной области называет её снятие, а не остаток страницы', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() =>
      expect(payload(props.onSelectionChange).scope).toEqual({ query: '', showHidden: true, total: 9 }),
    );
    props.onLog.mockClear();

    // Всё уже отмечено, поэтому ветка «отмечать нечего», а не итог: снятая область
    // обязана попасть и в неё — объекты других страниц отметка потеряла именно здесь.
    press('NumpadAdd', { altKey: true });
    await waitFor(() => expect(names(props.onSelectionChange).sort()).toEqual(['a.txt', 'b.log', 'c.txt', 'sub']));

    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Расширение: подошло 2 из 4 строк, отмечать нечего · .txt · область «весь каталог» снята',
      'warning',
    );
    expect(props.onLog.mock.calls.some(([text]) => text.includes('вне страницы ещё'))).toBe(false);
  });

  it('команда приложения «Выделить по расширению» отмечает группу, а не снимает', async () => {
    // У пункта «Файл → Команды» свой вход: команда приходит в панель объектом
    // `panelCommand`, а не кликом по списку, и режим в этой ветке не читается ни из
    // контекстного меню, ни с `Alt+Num+`.
    mocks.listDirectory.mockImplementation(mixed);
    const panel = renderPanel();
    await screen.findByText('b.log');
    panel.props.onSelectionChange.mockClear();

    panel.rerender(
      <FilePanel
        {...panel.props}
        panelCommand={{ side: 'left', kind: 'mark-by-extension', token: 1 }}
      />,
    );

    // Курсор стоит на `a.txt`, поэтому группа та же, что у клавиши: `.txt` с той же
    // страницы, каталог вне её.
    await waitFor(() =>
      expect(names(panel.props.onSelectionChange)).toEqual(['a.txt', 'c.txt']),
    );
    expect(shell()).toBeNull();
  });

  it('пустой показ «только выделенные» отказывает отметке по расширению', async () => {
    // Сокрытие непустой страницы не оставляет строк под курсором, поэтому объекта у
    // клавиши нет: отказ называется уровнем warning, а файлы без точки не отмечаются.
    // Без стража `Alt+Num+` брала расширение у ничегонеопределённой строки и молча
    // отметила бы `notes` с `todo` — та же недогруженная плашка, что у отказов окна.
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [entry('notes'), entry('todo'), { ...entry('a.txt'), extension: 'txt' }],
      total: 3,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const { props } = renderPanel({ selectedOnly: true });
    // Строки скрыты до отметок, поэтому ждать приходится плашку, а не имя файла.
    await waitFor(() =>
      expect(
        document.querySelector('[data-selected-only]')?.textContent,
      ).toContain('0 из 3 на странице'),
    );
    props.onSelectionChange.mockClear();

    press('NumpadAdd', { altKey: true });

    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: нет строки под курсором — расширение брать не откуда',
      'warning',
    );
    expect(props.onSelectionChange).not.toHaveBeenCalled();
  });

  it('Shift+Num+ предзаполняет окно составом «только файлы»', async () => {
    const three = async (_path: string, query: { offset?: number }) => ({
      entries: [
        { ...entry('big.bin'), extension: 'bin', size: 5 * MIB },
        { ...entry('small.txt'), extension: 'txt', size: 1024 },
        { ...entry('sub'), isDir: true, extension: null, size: null, modified: null },
      ],
      total: 3,
      offset: query.offset ?? 0,
      limit: 200,
    });
    mocks.listDirectory.mockImplementation(three);
    const { props } = renderPanel();
    await screen.findByText('small.txt');

    press('NumpadAdd');
    expect(shell()?.getAttribute('data-mark-group-kind')).toBe('any');
    fireEvent.change(minField(), { target: { value: '2' } });
    expect(screen.getByText('Подходит 2 из 3 строк, отметка изменится у 2.')).toBeInTheDocument();
    fireEvent.keyDown(shell() as Element, { key: 'Escape' });

    press('NumpadAdd', { shiftKey: true });
    // Состав читается по признаку оболочки, а не по доступному имени кнопки: `Field`
    // оборачивает кнопки в `<label>`, и имя первой складывается из всей подписи поля.
    expect(shell()?.getAttribute('data-mark-group-kind')).toBe('files');
    // То же условие даёт другой состав: каталог из группы выпадает, и предпросчёт
    // обязан это показать до применения.
    expect(screen.getByText('Подходит 1 из 3 строк, отметка изменится у 1.')).toBeInTheDocument();
    fireEvent.click(applyButton() as HTMLButtonElement);
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['big.bin']));
    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: Группа: отмечено 1 из 3 строк, подошло 1 · только файлы · размер ≥ 2 МиБ',
      'info',
    );

    // Повторный вход без Shift возвращает нейтральный состав: предзаполка относится
    // к нажатию, а не к окну, иначе `Num+` молча держала бы прошлый выбор. Окно после
    // применения закрыто само, поэтому отдельного выхода клавишей здесь нет.
    props.onLog.mockClear();
    press('NumpadAdd');
    expect(shell()?.getAttribute('data-mark-group-kind')).toBe('any');

    // `Num−` держит тот же состав по умолчанию: клавиша отличается только режимом
    // окна, иначе `Shift` менял бы сторону снятия молча.
    fireEvent.keyDown(shell() as Element, { key: 'Escape' });
    press('NumpadSubtract', { shiftKey: true });
    expect(shell()?.getAttribute('data-mark-group-kind')).toBe('files');
  });

  it('несвязанные сочетания не гасятся и ничего не меняют', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');
    markRows('a.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt']));
    props.onLog.mockClear();

    const free: { code: string; modifiers?: Record<string, boolean> }[] = [
      { code: 'NumpadMultiply', modifiers: { ctrlKey: true } },
      { code: 'NumpadMultiply', modifiers: { altKey: true } },
      { code: 'NumpadAdd', modifiers: { ctrlKey: true, altKey: true } },
      { code: 'NumpadSubtract', modifiers: { ctrlKey: true, altKey: true } },
      { code: 'NumpadAdd', modifiers: { altKey: true, shiftKey: true } },
      { code: 'NumpadSubtract', modifiers: { altKey: true, shiftKey: true } },
      { code: 'NumpadDivide', modifiers: { shiftKey: true } },
      { code: 'Minus' },
      { code: 'Equal' },
      { code: 'Slash' },
    ];
    for (const item of free) {
      const handled = fireEvent.keyDown(screen.getByRole('listbox'), {
        code: item.code,
        key: KEY_BY_CODE[item.code] ?? '',
        ...item.modifiers,
      });
      // Признак «клавиша свободна» — непринятое событие: снятый страж в таблице
      // отдал бы её отметке, и проверка увидела бы это по `handled`.
      expect(handled, `${item.code} ${JSON.stringify(item.modifiers ?? {})}`).toBe(true);
    }

    expect(names(props.onSelectionChange)).toEqual(['a.txt']);
    expect(shell()).toBeNull();
    expect(props.onLog).not.toHaveBeenCalled();
  });

  it('загружаемый каталог отказывает отметке «всё» тем же журналом, что и окно группы', async () => {
    mocks.listDirectory.mockImplementation(mixed);
    const { props } = renderPanel();
    await screen.findByText('b.log');
    fireEvent.click(row('sub')!);
    mocks.listDirectory.mockImplementationOnce(() => new Promise<DirectoryPage>(() => {}));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' });
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledTimes(2));

    press('NumpadSubtract', { ctrlKey: true });

    expect(props.onLog).toHaveBeenCalledWith(
      'Левая панель: дождитесь завершения загрузки каталога',
      'warning',
    );
    expect(names(props.onSelectionChange)).toEqual(['sub']);
    expect(shell()).toBeNull();
  });
});

describe('файл набора выделения (TC 1.5, #349)', () => {
  // Потолок чтения набора назван в проверке числом, а не константой `selectionFile.ts`:
  // проверка, которая берёт ожидаемое значение из того же места, что и код, молчит на
  // мутанте, снявшем сам потолок (замер Этапа 201).
  const MAX_BYTES = 4_194_304;
  const rows = async (_path: string, query: { offset?: number }) => ({
    entries: [entry('a.txt'), entry('b.txt'), entry('c.txt')],
    total: 3,
    offset: query.offset ?? 0,
    limit: 200,
  });
  // Каталог `sub` нужен отказу «список ещё грузится»: вход в него подвешивает запрос.
  const dirRows = async (_path: string, query: { offset?: number }) => ({
    entries: [entry('a.txt'), { ...entry('sub'), isDir: true, extension: null, size: null }, entry('c.txt')],
    total: 3,
    offset: query.offset ?? 0,
    limit: 200,
  });
  const row = (name: string) => document.querySelector(`[data-entry-path="/tmp/home/${name}"]`);
  const payload = (onSelectionChange: ReturnType<typeof vi.fn>) =>
    (onSelectionChange.mock.calls.at(-1)?.[1] ?? { entries: [] }) as { entries: FileEntry[]; scope?: unknown };
  const names = (onSelectionChange: ReturnType<typeof vi.fn>) =>
    payload(onSelectionChange).entries.map((item) => item.name);
  const command = (token: number, kind: PanelCommand['kind'], side: 'left' | 'right' = 'left') => ({
    side,
    kind,
    token,
  });
  const shell = () => document.querySelector('[data-selection-file="true"]');
  const mode = () => shell()?.getAttribute('data-selection-file-mode');
  const field = () => document.querySelector('[data-selection-file-path]') as HTMLInputElement | null;
  const applyButton = () => document.querySelector('[data-selection-file-apply]') as HTMLButtonElement | null;
  const body = (text: string) => new TextEncoder().encode(text);
  // Отметка кликами, а не `Ctrl+A`: у «выделить всё» есть объявленная область, и её
  // развёртка печатается в строке журнала, мешая читать состав путей.
  const markRows = (...items: string[]) =>
    items.forEach((name, index) =>
      fireEvent.click(row(name)!, index === 0 ? undefined : { ctrlKey: true }),
    );
  const typeFile = (value: string) => fireEvent.change(field()!, { target: { value } });
  const pressEnter = () => fireEvent.keyDown(shell() as Element, { key: 'Enter' });
  // Правый клик обязателен по уже отмеченной строке: по неотмеченной панель сузит
  // отметку до неё (`narrowSelection`), и предпосылка «отмечено ровно это» перестала
  // бы быть предпосылкой.
  const openBy = async (label: RegExp) => {
    rightClick(row('a.txt'));
    fireEvent.click(await screen.findByRole('menuitem', { name: label }));
  };

  it('пункт меню открывает окно записи с именем набора в каталоге панели', async () => {
    mocks.listDirectory.mockImplementation(rows);
    renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt', 'c.txt');

    await openBy(/^Сохранить выделение в файл/);

    expect(mode()).toBe('save');
    // Стартовое значение — каталог панели: набор ложится в него, чтобы файл появился
    // в том же списке, откуда отмечен.
    expect(field()?.value).toBe('/tmp/home/selection.txt');
    // Число отмеченных входит в заголовок: состав виден до обращения к диску.
    expect(screen.getByRole('dialog', { name: 'Сохранить выделение в файл (2 объекта)' })).toBeTruthy();
    expect(screen.getByText('Отмечено 2 объекта — в файл уйдёт по одному пути на строку.')).toBeTruthy();
  });

  it('удалённая панель открывает окно без имени набора в поле', async () => {
    // Адрес длиннее одной буквы: `a:/tmp` разбирается как диск Windows `A:\`, и сторона
    // проверялась бы на чужом признаке (замер Этапа 199).
    mocks.listDirectory.mockImplementation(async (_path: string, query: { offset?: number }) => ({
      entries: [
        { ...entry('a.txt'), path: 'macmini:/tmp/a.txt' },
        { ...entry('b.txt'), path: 'macmini:/tmp/b.txt' },
      ],
      total: 2,
      offset: query.offset ?? 0,
      limit: 200,
    }));
    const { props, rerender } = renderPanel({ initialPaths: ['macmini:/tmp'] });
    await screen.findByText('b.txt');
    fireEvent.click(document.querySelector('[data-entry-path="macmini:/tmp/a.txt"]')!);

    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection-file')} />);
    await waitFor(() => expect(mode()).toBe('save'));

    // Набор пишется на локальный диск, поэтому удалённая панель не получает имени в
    // поле: подставленное `macmini:/tmp/selection.txt` отказало бы на самой команде.
    expect(field()?.value).toBe('');
    // Подсказка тоже локальная: удалённая форма в ней прочиталась бы как разрешённый путь.
    expect(field()?.placeholder).toBe('/tmp/selection.txt');
  });

  it('запись отдаёт пути в порядке списка, а не в порядке кликов', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    // Клики: сначала `c`, потом `a`. Зеркало выделения хранит порядок нажатий, и
    // порядок обхода `marks` вместо порядка страницы дал бы в файле `c` раньше `a`.
    markRows('c.txt', 'a.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['c.txt', 'a.txt']));

    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection-file')} />);
    await waitFor(() => expect(mode()).toBe('save'));
    typeFile('/tmp/s.txt');
    pressEnter();

    await waitFor(() =>
      expect(mocks.exportFileList).toHaveBeenCalledWith('/tmp/s.txt', ['/tmp/home/a.txt', '/tmp/home/c.txt']),
    );
    // Строка итога — после ответа команды: до неё «сохранён» врал бы о результате.
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение в файл: сохранён /tmp/s.txt · записано 2 объекта',
        'success',
      ),
    );
    expect(shell()).toBeNull();
  });

  it('без отметки кнопка и Enter глушатся, клик по строке разблокирует окно', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    props.onLog.mockClear();

    // Окно открывается командой, а не пунктом меню: правый клик по неотмеченной строке
    // сам ставит на ней отметку, и блокировка проверялась бы на другой предпосылке.
    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection-file')} />);
    await waitFor(() => expect(mode()).toBe('save'));

    expect(shell()?.getAttribute('data-selection-file-blocked')).toBe('true');
    expect(applyButton()?.disabled).toBe(true);
    expect(screen.getByText('Ни один объект не отмечен — в файл писать нечего.')).toBeTruthy();
    pressEnter();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.exportFileList).not.toHaveBeenCalled();
    expect(props.onLog).not.toHaveBeenCalled();

    // Разблокировка читается на том же открытом окне: `markCount` приходит пропом, и
    // снятие этой связи оставило бы кнопку мёртвой до пересоздания панели.
    markRows('a.txt');
    await waitFor(() => expect(shell()?.getAttribute('data-selection-file-blocked')).toBeNull());
    expect(applyButton()?.disabled).toBe(false);
  });

  it('команда чужой стороны не открывает окно набора', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    props.onLog.mockClear();

    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection-file', 'right')} />);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(shell()).toBeNull();
    expect(props.onLog).not.toHaveBeenCalled();
  });

  it('удалённая форма пути отказывает обоим входам и держит окно открытым', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt');

    rerender(<FilePanel {...props} panelCommand={command(1, 'load-selection-file')} />);
    await waitFor(() => expect(mode()).toBe('load'));
    typeFile('macmini:/tmp/s.txt');
    fireEvent.click(applyButton()!);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение из файла: набор лежит на локальном диске, а указано macmini:/tmp/s.txt',
        'warning',
      ),
    );
    expect(shell()).toBeTruthy();
    expect(mocks.readPreviewBytes).not.toHaveBeenCalled();

    // Второй вход — пункт меню записи: у команды два входа, и расхождение текстов
    // спрятало бы причину отказа за одним из них.
    fireEvent.keyDown(shell() as Element, { key: 'Escape' });
    await waitFor(() => expect(shell()).toBeNull());
    props.onLog.mockClear();
    await openBy(/^Сохранить выделение в файл/);
    typeFile('macmini:/tmp/s.txt');
    pressEnter();
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение в файл: набор лежит на локальном диске, а указано macmini:/tmp/s.txt',
        'warning',
      ),
    );
    expect(mocks.exportFileList).not.toHaveBeenCalled();
    expect(shell()).toBeTruthy();
  });

  it('чтение заменяет отметку и называет вне страницы, снятое и пустую строку', async () => {
    mocks.listDirectory.mockImplementation(rows);
    // Тело с переводом на конце: пустая строка стоит внутри, потому что конец тела
    // строку не добавляет.
    mocks.readPreviewBytes.mockResolvedValue(body('/tmp/home/c.txt\n\n/other/x\n'));
    const { props } = renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt', 'b.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt']));

    await openBy(/^Загрузить выделение из файла/);
    expect(mode()).toBe('load');
    typeFile('/tmp/s.txt');
    pressEnter();

    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['c.txt']));
    // Потолок чтения передаётся явно: без него панель прочитала бы файл целиком.
    expect(mocks.readPreviewBytes).toHaveBeenCalledWith('/tmp/s.txt', MAX_BYTES);
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение из файла: отмечено 1 объект · вне страницы: 1 объект · снято: 2 объекта · пустых строк: 1',
        'success',
      ),
    );
    expect(shell()).toBeNull();
  });

  it('пути чужого каталога отказывают числом, отметка остаётся прежней', async () => {
    mocks.listDirectory.mockImplementation(rows);
    mocks.readPreviewBytes.mockResolvedValue(body('/other/x\n/other/y\n'));
    const { props } = renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt']));
    props.onLog.mockClear();

    await openBy(/^Загрузить выделение из файла/);
    typeFile('/tmp/s.txt');
    pressEnter();

    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение из файла: ни один путь не относится к списку каталога (путей: 2, строк страницы: 3)',
        'warning',
      ),
    );
    // Отказ обязан держать прежний набор: «ничего не применили» означает «как было».
    expect(names(props.onSelectionChange)).toEqual(['a.txt']);
    expect(shell()).toBeNull();
  });

  it('двоичное тело называется подменой файла, а не пустым набором', async () => {
    mocks.listDirectory.mockImplementation(rows);
    mocks.readPreviewBytes.mockResolvedValue(new Uint8Array([47, 116, 0, 109, 112]));
    const { props } = renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt']));
    props.onLog.mockClear();

    await openBy(/^Загрузить выделение из файла/);
    typeFile('/tmp/s.txt');
    pressEnter();

    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение из файла: /tmp/s.txt не похож на текстовый набор путей',
        'warning',
      ),
    );
    expect(names(props.onSelectionChange)).toEqual(['a.txt']);
    expect(shell()).toBeNull();
  });

  it('тело ровно в потолок чтения не применяется: отметка описала бы не файл', async () => {
    mocks.listDirectory.mockImplementation(rows);
    // Строка весит 16 байт, поэтому 262 144 повторов дают размер, равный потолку:
    // признак обрезки ставится по нему, а не по превышению.
    mocks.readPreviewBytes.mockResolvedValue(body('/tmp/home/a.txt\n'.repeat(MAX_BYTES / 16)));
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    markRows('b.txt');
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['b.txt']));
    props.onLog.mockClear();

    // Окно зовётся командой, а не пунктом меню: правый клик по неотмеченной строке
    // сужает отметку до неё, и предпосылка «набор — b.txt» исчезла бы до отказа.
    rerender(<FilePanel {...props} panelCommand={command(1, 'load-selection-file')} />);
    await waitFor(() => expect(mode()).toBe('load'));
    typeFile('/tmp/s.txt');
    pressEnter();

    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение из файла: тело длиннее 4 194 304 байт (/tmp/s.txt) — набор не применяется',
        'warning',
      ),
    );
    // Первая строка обрезанного тела относится к списку, поэтому снятый флаг обрезки
    // применила бы отметку и печатала «отмечено 1 объект» вместо отказа.
    expect(names(props.onSelectionChange)).toEqual(['b.txt']);
    expect(shell()).toBeNull();
  });

  it('сбой чтения идёт уровнем error, а не предупреждением об отказе', async () => {
    mocks.listDirectory.mockImplementation(rows);
    mocks.readPreviewBytes.mockRejectedValueOnce(new Error('файл не читается'));
    const { props } = renderPanel();
    await screen.findByText('b.txt');
    markRows('a.txt');
    props.onLog.mockClear();

    await openBy(/^Загрузить выделение из файла/);
    typeFile('/tmp/s.txt');
    pressEnter();

    // Уровень стоит в признаке строки, поэтому поиск подстроки по тексту держал бы
    // мутант «error заменён на warning» зелёным (замер серии 197, кейс k19).
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение из файла: файл не читается', 'error'),
    );
    expect(shell()).toBeNull();
  });

  it('область „весь каталог“ разворачивается до записи, а не после', async () => {
    mocks.listDirectory.mockImplementation(rows);
    // `d.txt` вне загруженной страницы: без развёртки файл описал бы страницу, а
    // журнал назвал бы её отметкой всего каталога.
    mocks.expandSelection.mockResolvedValue([entry('a.txt'), entry('d.txt')]);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));
    expect(payload(props.onSelectionChange).scope).toEqual({ query: '', showHidden: true, total: 3 });
    props.onLog.mockClear();

    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection-file')} />);
    await waitFor(() => expect(mode()).toBe('save'));
    typeFile('/tmp/s.txt');
    pressEnter();

    await waitFor(() =>
      expect(mocks.expandSelection).toHaveBeenCalledWith('/tmp/home', { query: '', showHidden: true, total: 3 }),
    );
    await waitFor(() =>
      expect(mocks.exportFileList).toHaveBeenCalledWith('/tmp/s.txt', [
        '/tmp/home/a.txt',
        '/tmp/home/d.txt',
        '/tmp/home/b.txt',
        '/tmp/home/c.txt',
      ]),
    );
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение в файл: сохранён /tmp/s.txt · записано 4 объекта · область „весь каталог“ развёрнута',
        'success',
      ),
    );
  });

  it('отказ развёртки области и отказ записи различаются текстом и уровнем', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props, rerender } = renderPanel();
    await screen.findByText('b.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt', 'b.txt', 'c.txt']));
    props.onLog.mockClear();
    mocks.expandSelection.mockRejectedValueOnce(new Error('обход сорвался'));

    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection-file')} />);
    await waitFor(() => expect(mode()).toBe('save'));
    typeFile('/tmp/s.txt');
    pressEnter();
    // Отказ обхода не должен превратиться в запись страницы: файл вышел бы целым
    // набором, которого на самом деле никто не читал.
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение в файл: обход сорвался', 'error'),
    );
    expect(mocks.exportFileList).not.toHaveBeenCalled();
    expect(shell()).toBeNull();

    // Вторая команда — та же область, но сбой уже у самой записи файла.
    rerender(<FilePanel {...props} panelCommand={command(2, 'save-selection-file')} />);
    await waitFor(() => expect(mode()).toBe('save'));
    props.onLog.mockClear();
    mocks.exportFileList.mockRejectedValueOnce(new Error('диск занят'));
    typeFile('/tmp/s.txt');
    pressEnter();
    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: Выделение в файл: диск занят', 'error'),
    );
    expect(shell()).toBeNull();
  });

  it('загружаемый набор снимает объявленную область и говорит об этом', async () => {
    mocks.listDirectory.mockImplementation(rows);
    mocks.readPreviewBytes.mockResolvedValue(body('/tmp/home/a.txt'));
    const { props } = renderPanel();
    await screen.findByText('b.txt');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(payload(props.onSelectionChange).scope).toBeTruthy());
    props.onLog.mockClear();

    await openBy(/^Загрузить выделение из файла/);
    typeFile('/tmp/s.txt');
    pressEnter();

    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith(
        'Левая панель: Выделение из файла: отмечено 1 объект · снято: 2 объекта · область „весь каталог“ снята',
        'success',
      ),
    );
    // Снятая область читается зеркалом выделения: без неё `F5` унёс бы весь каталог,
    // хотя пользователь видит набор из одной строки.
    await waitFor(() => expect(names(props.onSelectionChange)).toEqual(['a.txt']));
    expect(payload(props.onSelectionChange).scope).toBeUndefined();
  });

  it('незавершённая загрузка отказывает окну набора без окна', async () => {
    mocks.listDirectory.mockImplementation(dirRows);
    const { props, rerender } = renderPanel();
    await screen.findByText('c.txt');

    // Курсор на каталоге: вход в него подвешивает запрос, и панель показывает строки
    // прежнего пути — набор ушёл бы в файл чужого каталога.
    fireEvent.click(row('sub')!);
    mocks.listDirectory.mockImplementationOnce(() => new Promise<DirectoryPage>(() => {}));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' });
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledTimes(2));
    props.onLog.mockClear();

    rerender(<FilePanel {...props} panelCommand={command(1, 'save-selection-file')} />);

    await waitFor(() =>
      expect(props.onLog).toHaveBeenCalledWith('Левая панель: дождитесь завершения загрузки каталога', 'warning'),
    );
    expect(shell()).toBeNull();
    expect(mocks.exportFileList).not.toHaveBeenCalled();
  });

  it('клавиши окна не уходят наружу, Esc возвращает фокус списку', async () => {
    mocks.listDirectory.mockImplementation(rows);
    const { props } = renderPanel();
    await screen.findByText('b.txt');
    // Предпосылка возврата фокуса: клик по строке сам ставит фокус на список, и он
    // обязан быть ДО открытия — иначе снятие возврата невидимо (замер Этапа 205).
    fireEvent.click(row('a.txt')!);
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveFocus());
    props.onLog.mockClear();

    await openBy(/^Сохранить выделение в файл/);
    let leaked = 0;
    const spy = () => {
      leaked += 1;
    };
    // Слушатель навешивается после открытия: клавиша, которой окно только что
    // открыли, попала бы в собственный счётчик (замер серии 205, кейс f18).
    window.addEventListener('keydown', spy);
    expect(shell()).toBeTruthy();

    // Пустой путь глушит и кнопку, и Enter: отказ по пути не должен трогать диск.
    typeFile('');
    expect(shell()?.getAttribute('data-selection-file-blocked')).toBe('true');
    fireEvent.keyDown(field() as Element, { key: 'b' });
    fireEvent.keyDown(field() as Element, { key: 'Enter' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(leaked).toBe(0);
    // Быстрый переход панели не набирает символ из поля: плашка поиска не появляется.
    expect(document.querySelector('[data-quick-search]')).toBeNull();
    expect(mocks.exportFileList).not.toHaveBeenCalled();
    expect(props.onLog).not.toHaveBeenCalled();

    fireEvent.keyDown(shell() as Element, { key: 'Escape' });
    window.removeEventListener('keydown', spy);
    expect(leaked).toBe(0);
    expect(shell()).toBeNull();
    expect(screen.getByRole('listbox')).toHaveFocus();
  });
});
