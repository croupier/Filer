import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  File,
  FileArchive,
  FileCode2,
  FileText,
  Film,
  Folder,
  FolderClosed,
  FolderOpen,
  FolderUp,
  HardDrive,
  History,
  Image as ImageIcon,
  LoaderCircle,
  List,
  LockKeyhole,
  Music2,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Square,
  X,
} from 'lucide-react';
import {
  cancelCommandLine,
  cancelContentSearch,
  cancelLocalSearch,
  cancelRemoteListing,
  currentPlatform,
  DIRECTORY_PAGE_SIZE,
  expandSelection,
  exportFileList,
  homeDirectory,
  hostOnlyEntry,
  importFileList,
  importTabSet,
  isRemotePath,
  isTauri,
  joinPath,
  listDirectory,
  openInEditor,
  openLink,
  openShellContextMenu,
  openShellOpenWith,
  parentDirectory,
  readPreviewBytes,
  refreshObject,
  remoteHomePath,
  runCommandLine,
  searchContent,
  searchDirectory,
  subscribeToListingProgress,
  type CommandOutcome,
  type ContentHit,
  type ContentResult,
  type ListingProgress,
  type SearchFilter,
  type SearchHit,
  type SearchRequest,
  type SearchResult,
} from '../lib/files';
import {
  commandBodyRows,
  commandLineEditAction,
  commandLineEditMode,
  commandHiddenLines,
  commandLabel,
  commandLineInsertMode,
  commandLineWithEntry,
  commandOutputLines,
  commandSummary,
  COMMAND_CEILING_SECONDS,
} from '../lib/cmdline';
import { COMMAND_HISTORY_LIMIT, stepHistory } from '../lib/cmdHistory';
import { emptySearchFilter, filterChips, isFilterEmpty } from '../lib/searchFilter';
import { applyPatch, patchAffectsList, type SearchPatch } from '../lib/searchPatch';
import { contentHitCount, contentListView, mergeContentViews, patchContentIndex } from '../lib/contentRows';
import {
  captureTabView,
  defaultTabView,
  freshTabView,
  type LivePanelView,
  restoredCursorIndex,
  type TabView,
} from '../lib/tabView';
import { acceptTabSet, tabSetLines } from '../lib/tabSet';
import { parseQuery } from '../lib/matcher';
import {
  buildContextMenu,
  columnsToClipboard,
  menuEntries,
  menuPaths,
  namesToClipboard,
  pathsToClipboard,
  resolveContext,
  type MenuContext,
  type MenuEntry,
} from '../lib/contextMenu';
import { HEX_DEFAULT_WIDTH, type HexWidth } from '../lib/hexdump';
import { ContextMenu } from './ContextMenu';
import { TabListDialog } from './TabListDialog';
import { HistoryDialog } from './HistoryDialog';
import { CmdHistoryDialog } from './CmdHistoryDialog';
import { CmdOutputDialog } from './CmdOutputDialog';
import { MarkGroupDialog } from './MarkGroupDialog';
import { SelectionFileDialog } from './SelectionFileDialog';
import {
  applyMarkGroup,
  emptyMarkGroupDraft,
  markGroupLog,
  markTallyLog,
  type MarkGroupDraft,
  type MarkGroupMode,
} from '../lib/markGroup';
import type { MarkPreset } from '../lib/markGroupPresets';
import {
  captureSnapshot,
  planRestore,
  restoreLog,
  saveSnapshotLog,
  type SaveSource,
  type SelectionSnapshot,
} from '../lib/savedSelection';
import {
  parseSelectionBody,
  planSelectionLoad,
  planSelectionSave,
  SELECTION_FILE_MAX_BYTES,
  selectionBinaryLog,
  selectionFileTarget,
  selectionFileTargetLog,
  selectionFailureLog,
  selectionLoadLog,
  selectionSaveLog,
  selectionToSave,
} from '../lib/selectionFile';
import {
  numpadSelectionAction,
  wholeMarkLog,
  wholeMarkOutcome,
  type MarkTarget,
  type NumpadSelectionAction,
} from '../lib/numpadSelection';
import { PreviewDialog } from './PreviewDialog';
import type { MenuNode } from './MenuSurface';
import { SearchResults, type SearchState } from './SearchResults';
import { DirTree } from './DirTree';
import {
  DIRECTORY_REVALIDATE_DELAY,
  directoryPagesEqual,
  directoryViewKey,
  readCachedDirectoryPage,
  writeCachedDirectoryPage,
  type DirectorySessionCache,
} from '../lib/directoryCache';
import { baseName, formatBytes, formatCount, formatDateTime, formatNumber } from '../lib/format';
import {
  appendPreviewBytes,
  decodePreview,
  previewMoreRequest,
  previewWindowReachedEnd,
  type PreviewMode,
  type PreviewView,
} from '../lib/preview';
import { quickViewEntryOf, type QuickViewEntry } from '../lib/quickView';
import { sessionColorOf, sessionTint } from '../lib/sessionColor';
import {
  clearSearchSelection,
  filterSearchHits,
  pruneSearchSelection,
  selectAllSearchRows,
  type SearchSelection,
} from '../lib/searchSelect';
import { pathCrumbs } from '../lib/breadcrumb';
import {
  cellText,
  clampColumnWidth,
  columnSetForKey,
  columnSpecs,
  columnWidthPx,
  DEFAULT_COLUMN_SET,
  gridColumnTemplate,
  isCustomColumnsKey,
  type ColumnKey,
  type ColumnSetId,
  type ColumnWidths,
} from '../lib/columns';
import {
  compareSummary,
  hiddenSamePaths,
  markedEntries,
  nextDifferenceIndex,
  verdictMap,
} from '../lib/compare';
import {
  filterPresetForKey,
  filterPresetForAction,
  type FilterPreset,
} from '../lib/filterPresets';
import { WORKSPACE_TAB_LIMIT, type TabLock, type WorkspaceTab } from '../lib/workspace';
import {
  canGoBack,
  canGoForward,
  createNavigationHistory,
  navigationTarget,
  pushNavigation,
  recordVisit,
  setVisitCursor,
  visitCursor,
  type HistoryListKind,
  type NavigationHistory,
  type Visit,
} from '../lib/navigationHistory';
import type {
  CompareSide,
  CompareVerdict,
  DirectoryPage,
  DirectorySortDirection,
  DirectorySortKey,
  DirectoryViewSettings,
  FileEntry,
  LogLevel,
  PanelCommand,
  PanelSelection,
  PanelSide,
  SelectionScope,
  DragScope,
} from '../types';

/// Дательный падеж стороны для доступных имён ручек ширины: обе панели рисуют
/// одинаковые подписи, и без стороны проверка не отличила бы левую ручку от
/// правой — переименование панели при этом осталось бы невидимым.
const PANEL_DATIVE: Record<PanelSide, string> = { left: 'левой панели', right: 'правой панели' };

interface FilePanelProps {
  side: PanelSide;
  active: boolean;
  showHidden: boolean;
  hidden?: boolean;
  onActivate: (side: PanelSide) => void;
  onLog: (message: string, level?: LogLevel) => void;
  onOpenEntry: (entry: FileEntry) => void;
  onSelectionChange: (side: PanelSide, selection: PanelSelection) => void;
  /** Строка под курсором для дока быстрого просмотра (TC 3.2, #331). Курсор живёт в
   *  списке, а сетку дока рисует `App`, поэтому значение уходит вверх тем же тоном, что
   *  и выделение: панель не решает, показывать ли док. */
  onCursorChange?: (side: PanelSide, entry: QuickViewEntry | null) => void;
  /** Счётчик внешних обновлений: Ctrl+R и завершение фоновой задачи. */
  reloadToken?: number;
  /** Команда глобального тулбара: применяется только панелью, указанной в side. */
  selectionCommand?: { side: PanelSide; kind: 'all' | 'none'; token: number };
  panelCommand?: PanelCommand;
  initialPaths?: string[];
  /** Журналы входов тех же вкладок, что и `initialPaths`, позициями. Нужны,
   *  чтобы «часто используемые» переживали перезапуск (#246 (а)). */
  initialVisits?: (Visit[] | null)[];
  /** Замки тех же вкладок, что и `initialPaths`, позициями. Без них закреплённая
   *  вкладка после перезапуска становится обычной, и пользователь теряет ровно то,
   *  что закреплял (#232). */
  initialLocks?: (TabLock | null)[];
  initialActiveIndex?: number;
  onTabsChange?: (side: PanelSide, tabs: WorkspaceTab[]) => void;
  onTransferEntries?: (entries: FileEntry[], destination: string, move: boolean, scope?: DragScope) => void;
  dropActive?: boolean;
  /** Действие пункта меню, которое панель не обрабатывает сама: совпадает по
   *  сигнатуре с обработчиком строки меню в `App`, поэтому одна и та же команда
   *  из строки и из контекста приходит в один и тот же код. */
  onMenuAction?: (action: string, path: string[]) => void;
  /** Внутренний буфер заполнен: без него «Вставить» гасится, а не скрывается. */
  clipboardFilled?: boolean;
  /** Своя программа для правки (TC 3.5, шаг 1): пусто — редактор выбирает ОС.
   *  Значение приходит из настроек `App`: панель не читает хранилище сама, иначе
   *  две панели правили бы один ключ независимо. */
  editorProgram?: string;
  /** Пользовательский набор колонок (TC 3.6, шаг 1): `null` — своего набора нет,
   *  и панель остаётся на пресете `Ctrl+F1`/`Ctrl+F2`. Состав приходит из настроек
   *  `App`, как и программа правки: две панели не должны редактировать один ключ. */
  columnKeys?: ColumnKey[] | null;
  /** Сохранённые ширины колонок этой панели (TC 3.6, #252 (б)). Как и состав,
   *  приходят из настроек `App`: панель не читает хранилище сама. Ширины
   *  независимы от набора, поэтому `Ctrl+F1`/`Ctrl+F2` их не меняют. */
  columnWidths?: ColumnWidths | null;
  /** Перетаскивание границы колонки: число пикселей либо `null` — вернуть
   *  штатную ширину. Записывает значение `App`, потому что там живут и
   *  хранилище, и журнал настроек. Сторона приходит аргументом, как у
   *  `onSelectionChange`: обработчик у обеих панелей один. */
  onColumnWidth?: (side: PanelSide, key: ColumnKey, px: number | null) => void;
  /** Байт в hex-строке окна `F3` (TC 3.1, #253 (в) шаг 2): значение живёт в
   *  настройке `App`, панель только отдаёт его окну. Обе панели читают одно
   *  значение — просмотрщик показывает файл, а не сторону. */
  hexWidth?: HexWidth;
  /** Запись ширины: как `onColumnWidth`, пишет `App`, потому что там хранилище и
   *  строка журнала настроек. */
  onHexWidth?: (width: HexWidth) => void;
  /** Знак закреплённой вкладки (TC 2.7, #332 (а)): звёздочка показана, только
   *  когда настройка включена. Значение приходит из настроек `App`, как ширина
   *  hex: замок при скрытом знаке действует — настройка меняет оформление. */
  showTabLockMark?: boolean;
  /** Возврат мягко закреплённой вкладки на сохранённый каталог при смене вкладки
   *  (TC 2.7, #332 (в) шаг 3): значение живёт в настройках `App`, как знак вкладки.
   *  Снятое отключает только автоматический возврат — клик по активной вкладке,
   *  кнопка `\` и `Ctrl+\` остаются. */
  tabLockReturnOnSwitch?: boolean;
  /** Команда «Расширенный поиск» (TC 2.5): условия собирает диалог в `App`, а
   *  обход запускает панель — там живут результат и счётчики. */
  searchCommand?: { side: PanelSide; request: SearchRequest; token: number };
  /** BACKLOG #223: следствие завершённой задачи для открытого списка находок.
   *  Правка приходит обеим панелям одним токеном: обход у каждой свой, и решает
   *  панель — касается ли её списка эта операция. */
  searchPatch?: { patch: SearchPatch; token: number };
  /** Сравнение каталогов (TC 2.11): ответ `compare_directories` для своей стороны.
   *  Отметка различий ставится один раз на токен, а «скрыть одинаковые» панель
   *  применяет к списку на каждом рендере — это вид, а не событие. */
  compare?: { data: CompareSide; deep: boolean; hideSame: boolean; token: number };
  /** Кнопка сводки: снять сравнение. Состояние живёт в `App`, поэтому панели не
   *  хватает собственного `setSelectedPaths` — иначе отметки вернулись бы при
   *  первом же обновлении списка. */
  onCompareClear?: () => void;
  /** Кнопка сводки: включить/выключить режим «скрыть одинаковые». */
  onCompareHideSame?: (next: boolean) => void;
  /** Режим «только выделенные» (TC 1.6): панель показывает строки с отметкой.
   *  Флаг живёт в `App` по одному на сторону — у донора опция меню Show относится
   *  к панели, а не к списку, и переключается она на активной панели. */
  selectedOnly?: boolean;
  /** Кнопка плашки: выйти из режима «только выделенные» для своей стороны. */
  onSelectedOnlyChange?: (next: boolean) => void;
  /** Открыть диалог расширенного поиска с этими условиями — кнопка в заголовке
   *  результата. Модалку рисует не панель, а общий слой `Dialog` в `App`. */
  onAdvancedSearch?: (prefill: SearchRequest) => void;
  /** История команд строки (TC 3.7, #255 (а)). Список живёт в `App` и он один на
   *  обе панели: команда описывает действие пользователя, а не каталог, где его
   *  сделали. Разделённый список удвоил бы число стрелок до нужной строки. */
  cmdHistory: string[];
  /** Запуск ушёл в оболочку: панель просит `App` добавить строку. Сама панель
   *  список не хранит — иначе вторая панель не увидела бы первую половину. */
  onCommandHistory: (line: string) => void;
  /** Shift+Del в окне истории: снять запись по её хронологическому индексу.
   *  Панель список не правит — он общий, и устаревший индекс окна не должен
   *  удалить соседнюю строку (слой на это проверяет границу). */
  onCommandHistoryDrop: (at: number) => void;
  /** Именованные наборы условий окна группы (TC 1.5, #347 (в)). Список живёт в `App` и
   *  он один на обе панели, как история команд: набор описывает выборку, а не каталог,
   *  где её сделали. Панель хранилище не читает — иначе вторая панель перезаписала бы
   *  общий ключ своим снимком. */
  markPresets?: MarkPreset[];
  /** Кнопка «Сохранить набор»: панель отдаёт имя и свой черновик, список правит `App`. */
  onSaveMarkPreset?: (name: string, draft: MarkGroupDraft) => void;
  /** Крестик чипа: снять набор по id. Имя уходит вместе с ним — строка журнала называет
   *  удалённый набор, а не его ключ. */
  onDeleteMarkPreset?: (id: string, name: string) => void;
  /** Цвета вкладок по подписям подключения (WINSCP 1.6, «Session color»). Карта живёт в
   *  настройках `App`, как ширины колонок: цвет принадлежит подключению, а его видят обе панели,
   *  поэтому править хранилище из панели нельзя. Пустая карта — ни одно подключение не окрашено. */
  sessionColors?: Record<string, string>;
  /** Выбор цвета: пишет `App`, потому что там хранилище и строка журнала настроек. Путь — путь
   *  вкладки: подпись подключения из неё выводит общий слой, а не сторона панели. */
  onSessionColor?: (path: string, id: string | null) => void;
}

/// Открытое контекстное меню панели. `targets` — цели на момент раскрытия: их
/// читают нативные команды оболочки и копирование путей, а остальные действия
/// уходят в `App` через существующее зеркало выделения.
interface PanelMenu {
  items: MenuNode[];
  x: number;
  y: number;
  context: MenuContext;
  targets: MenuEntry[];
  tabId?: string;
}

interface PanelTab {
  id: string;
  label: string;
  path: string;
  /// Своё имя вкладки (TC 2.7): переживает переходы по каталогам и не участвует
  /// в авто-счётчике имён — пустое поле в диалоге возврата к авто-метке.
  custom?: string;
  /// Закреплённая вкладка (TC 2.7, #229 (а)): держит свой каталог, и любой
  /// вход в другой уходит в новую вкладку. Замок переживает перезапуск:
  /// рабочее пространство пишет его позицией рядом с путём (#232).
  locked?: boolean;
  /// Мягкий замок (TC 2.7, #332 (в)): путь, сохранённый при закреплении. Если он
  /// есть, вкладка принимает другой каталог, но возвращается к этому пути, когда в
  /// неё входят снова или когда по ней кликают, будучи активной: «Locked, but
  /// directory changes allowed: Reverts to the saved dir when switching to a
  /// different tab and back, or when clicking the root button, or when clicking on
  /// the tab header when the tab is already active»
  /// (`.sandbox/tc-help/foldertabs.htm`).
  lockRoot?: string;
}

type SortDirection = DirectorySortDirection;

const FILER_DRAG_MIME = 'application/x-filer-paths';

/// Пустые производные сравнения нужны постоянной ссылкой: мемизация без неё
/// каждый рендер выдавала бы новый `Map`/`Set`, и списки пересобирались бы
/// впустую, когда сравнения нет.
const NO_VERDICTS = new Map<string, CompareVerdict>();
const NO_PATHS = new Set<string>();

/// Подписи этапов удалённого обхода — те же имена, что печатает скрипт листинга
/// в `FILER-PROGRESS`. Русские, потому что счётчик видит пользователь, а не лог.
const LISTING_STAGE_LABELS: Record<ListingProgress['stage'], string> = {
  connect: 'подключение',
  names: 'имена',
  filter: 'фильтр',
  metadata: 'метаданные',
};

interface FileDragPayload {
  sourceSide: PanelSide;
  entries: FileEntry[];
  /// Скоуп «выделен весь каталог»: строки загруженной страницы — не всё,
  /// что отмечено, и без границ приёмник перенёс бы часть выделения молча
  /// (#254 (г)).
  scope?: DragScope;
}

/// Форма скоупа из чужого drag: разворачивает его приложение, здесь только
/// проверка полей — битый скоуп не должен подменять собой обычный перенос строк.
function readDragScope(value: unknown): DragScope | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const candidate = value as { path?: unknown; query?: unknown; showHidden?: unknown; total?: unknown };
  if (typeof candidate.path !== 'string' || typeof candidate.query !== 'string') return undefined;
  if (typeof candidate.showHidden !== 'boolean') return undefined;
  if (typeof candidate.total !== 'number') return undefined;
  return {
    path: candidate.path,
    query: candidate.query,
    showHidden: candidate.showHidden,
    total: candidate.total,
  };
}

/// Почему список не полный: обрыв по отмене, по потолку совпадений/обхода и
/// пропущенные имена вне UTF-8 — три разные причины, и пользователь должен
/// видеть конкретную, а не «ничего не найдено».
function searchOutcomeNote(outcome: SearchResult) {
  const reasons: string[] = [];
  if (outcome.cancelled) reasons.push('обход остановлен вручную');
  if (outcome.truncated) reasons.push('достигнут предел обхода — часть совпадений не показана');
  if (outcome.skipped > 0) reasons.push(`имён вне UTF-8 пропущено: ${formatNumber(outcome.skipped)}`);
  // Недоступный корень — не «ноль находок»: без этой строки пользователь винит
  // фильтр вместо отвалившегося диска.
  if (outcome.unreachable.length > 0) {
    const listed = outcome.unreachable.slice(0, 3).join(', ');
    const more = outcome.unreachable.length > 3 ? ' …' : '';
    reasons.push(`каталогов недоступно: ${formatNumber(outcome.unreachable.length)} (${listed}${more})`);
  }
  return reasons.length > 0 ? `Результат неполный: ${reasons.join('; ')}.` : null;
}

/// То же для обходчика по содержимому (TC 2.6): у него нет счётчика просмотренных
/// объектов и есть журнал строк stderr — именно он объясняет «мало найдено» в
/// дереве с нечитаемыми файлами.
function contentOutcomeNote(outcome: ContentResult) {
  const reasons: string[] = [];
  if (outcome.cancelled) reasons.push('обход остановлен вручную');
  if (outcome.truncated) reasons.push('достигнут предел совпадений — часть не показана');
  if (outcome.partial) reasons.push('часть файлов не читалась');
  const note = reasons.length > 0 ? `Результат неполный: ${reasons.join('; ')}.` : null;
  if (outcome.notes.length === 0) return note;
  // «ещё» считает все строки, которых нет в подписи: и отброшенные бэкендом, и
  // обрезанные здесь — иначе плашка обещает больше журнала, чем показывает.
  const shown = outcome.notes.slice(0, 3);
  const hidden = outcome.notes.length - shown.length + outcome.notesDropped;
  const more = hidden > 0 ? ` …ещё ${formatNumber(hidden)}` : '';
  const journal = `Обходчик: ${shown.join(' / ')}${more}`;
  return note ? `${note} ${journal}` : journal;
}

/// Находка рекурсивного поиска превращается в запись списка: у открытия файла и
/// у команд выделения один формат объекта, поля `depth` и `parent` им не нужны.
function hitAsEntry(hit: SearchHit): FileEntry {
  return {
    name: hit.name,
    path: hit.path,
    isDir: hit.isDir,
    size: hit.size,
    modified: hit.modified,
    readOnly: false,
    hidden: hit.hidden,
    extension: hit.name.includes('.') ? hit.name.split('.').pop()?.toLowerCase() ?? null : null,
    unavailable: false,
  };
}

/// Строка загруженного списка (TC 2.4) наоборот: запись становится находкой.
/// Родителем становится абсолютный каталог пути, поэтому группы показывают, откуда
/// именно взята строка, а не относительный префикс одного обхода.
function hitFromListEntry(entry: FileEntry): SearchHit {
  const separator = entry.path.includes('\\') ? '\\' : '/';
  const cut = entry.path.lastIndexOf(separator);
  const parent = cut > 0 ? entry.path.slice(0, cut) : '';
  return {
    name: entry.name,
    path: entry.path,
    // У загруженного списка своей точки обхода нет: абсолютный каталог строки
    // становится и её «корнем», поэтому одноимённые папки из разных мест не
    // сливаются в одну группу.
    root: parent,
    isDir: entry.isDir,
    size: entry.size,
    modified: entry.modified,
    hidden: entry.hidden,
    depth: parent ? parent.split(separator).filter((part) => part.length > 0).length : 0,
    parent,
  };
}

/// Высота строки списка — нужна, чтобы считать размер страницы для PageUp/PageDown.
const ROW_HEIGHT = 30;
const VIRTUAL_OVERSCAN = 6;

/// Строка, которую умеет показать просмотрщик: имя, путь и показанный размер.
type PreviewTarget = { name: string; path: string; size: number | null };

/// Список перебора для окна просмотрщика (TC 3.1 шаг 3): только локальные файлы.
/// Каталог показывать нечем, а удалённый читается через SSH — это строка плана
/// WINSCP, и листатель не должен наступать на отказ чтения.
function previewFilesOf(items: FileEntry[]): PreviewTarget[] {
  return items
    .filter((item) => !item.isDir && !isRemotePath(item.path))
    .map((item) => ({ name: item.name, path: item.path, size: item.size ?? null }));
}

function createId() {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function tabLabel(path: string) {
  return baseName(path) || 'Корень';
}

/// Две вкладки одной папки иначе не отличить: к имени добавляется счётчик.
function uniqueTabLabel(path: string, tabs: PanelTab[], ownId: string, home: string) {
  const base = path === home ? 'Домашняя' : tabLabel(path);
  let label = base;
  let index = 2;
  while (tabs.some((tab) => tab.id !== ownId && tab.label === label)) {
    label = `${base} (${index})`;
    index += 1;
  }
  return label;
}

/// Донорский второй знак полосы вкладок: «When the current directory differs from
/// the locked tab, an exclamation mark "!" will be shown in front of the tab title»
/// (`.sandbox/tc-help/dlg_configfoldertabs.htm`). `lockRoot` живёт только у мягкого
/// замка — `toggleTabLock` пишет его вместе с признаком `locked` и снимает вместе с
/// ним, поэтому отдельная проверка замка была бы мёртвым условием. Жёсткая вкладка
/// расходиться не может: вход в чужой каталог уходит в новую вкладку.
function tabDivergesFromLock(tab: PanelTab) {
  return tab.lockRoot !== undefined && tab.path !== tab.lockRoot;
}

/// Ключ SSH-сессии, к которой принадлежит путь. Локальный каталог и каталог на
/// другом хосте — разные миры: при смене сессии прежний снимок списка обязан
/// быть сброшен, иначе панель покажет содержимое чужого сервера.
function directorySessionKey(path: string) {
  return isRemotePath(path) ? `ssh:${path.slice(0, path.indexOf(':'))}` : 'local';
}

function isFileEntry(value: unknown): value is FileEntry {
  return typeof value === 'object' && value !== null
    && typeof (value as { path?: unknown }).path === 'string'
    && typeof (value as { name?: unknown }).name === 'string'
    && typeof (value as { isDir?: unknown }).isDir === 'boolean';
}

interface LoadOptions {
  /** Обновление той же папки: выделение и строку поиска сохраняем. */
  keepSelection?: boolean;
  offset?: number;
  force?: boolean;
  navigation?: 'push' | 'back' | 'forward' | 'none';
  /**
   * Курсор по пути (TC 2.7): возврат на вкладку ищет строку на пришедшей
   * странице, а не доверяет индексу из прошлого состояния.
   */
  cursorPath?: string | null;
}

export function FilePanel({
  side,
  active,
  showHidden,
  hidden = false,
  onActivate,
  onLog,
  onOpenEntry,
  onSelectionChange,
  onCursorChange,
  reloadToken = 0,
  selectionCommand,
  panelCommand,
  initialPaths,
  initialVisits,
  initialLocks,
  initialActiveIndex = 0,
  onTabsChange,
  onTransferEntries,
  dropActive = false,
  onMenuAction,
  clipboardFilled = false,
  editorProgram = '',
  columnKeys = null,
  columnWidths = null,
  onColumnWidth,
  hexWidth = HEX_DEFAULT_WIDTH,
  onHexWidth,
  showTabLockMark = true,
  tabLockReturnOnSwitch = true,
  sessionColors,
  onSessionColor,
  searchCommand,
  searchPatch,
  compare,
  onCompareClear,
  onCompareHideSame,
  selectedOnly = false,
  onSelectedOnlyChange,
  onAdvancedSearch,
  cmdHistory,
  onCommandHistory,
  onCommandHistoryDrop,
  markPresets = [],
  onSaveMarkPreset,
  onDeleteMarkPreset,
}: FilePanelProps) {
  const [tabs, setTabs] = useState<PanelTab[]>([]);
  // Переименование живёт на одном ярлыке: id вкладки и её черновик. Esc обязан
  // вернуть прежнее имя, поэтому черновик отдельно от состояния вкладки.
  const [renamingTabId, setRenamingTabId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  // Окно `Ctrl+Shift+A` и переключатель «путь вместо имени каталога» (TC 2.7).
  const [tabsDialog, setTabsDialog] = useState(false);
  // Окно истории каталогов (TC 3.10, `Alt+Shift+↓`/`Alt+Shift+↑`). Список
  // снимается в момент открытия: модальное окно не переживает вход в каталог,
  // поэтому журнал за время его жизни не меняется, а читать ref в рендере —
  // значит рисовать состояние, которого React не видит.
  const [historyDialog, setHistoryDialog] = useState<{ kind: HistoryListKind; visits: Visit[] } | null>(null);
  // Окно внутреннего просмотрщика (`F3`, TC 3.1 шаги 2–3). Список файлов снимается
  // в момент открытия, как журнал истории: модальное окно не переживает движение
  // по списку, и `n`/`p` не уводят на строку, которой было под курсором. Ответ
  // чтения приходит позже закрытия и позже нового шага — его отличает токен
  // запроса (`previewTokenRef`), поэтому окно хранит и состояние загрузки.
  const [previewDialog, setPreviewDialog] = useState<{
    files: PreviewTarget[];
    index: number;
    view: PreviewView;
  } | null>(null);
  /// Кодировка, выбранная в окне (TC 3.1, шаг 4). Живёт, пока открыто окно: ручную
  /// страницу применяют ко всему каталогу подряд, а закрытие возвращает автоопределение.
  const [previewMode, setPreviewMode] = useState<PreviewMode>('auto');
  /// Hex-форма показанного тела (TC 3.1, #253 (в) шаг 1). Тоже живёт до закрытия окна:
  /// двоичные файлы смотрят подряд, и сброс на каждом шаге списка заставил бы
  /// переключать форму заново.
  const [previewHex, setPreviewHex] = useState(false);
  /// Показ HTML без тегов (TC 3.1, #253 (д) шаг 1). Тот же срок жизни, что у hex-формы:
  /// страницы каталога смотрят подряд. Формы «текст», «hex» и «HTML» включаются по одной —
  /// переключатели ниже снимают соседнюю, иначе окно спорило бы с самим собой о теле.
  const [previewHtml, setPreviewHtml] = useState(false);
  /// Строка панели (TC 3.7, шаг 1): набранное и факт запуска. Текст принадлежит
  /// панели и переживает вход в другой каталог — как у донора, где строка висит
  /// под списком и не чистится при навигации.
  const [cmdLine, setCmdLine] = useState('');
  /// Живой запуск строки панели (TC 3.7, #255 (в)): ключ снятия и подпись для
  /// журнала. Одно состояние вместо флага «идёт» плюс ref с id: плашка, кнопка и
  /// отказ второй команде смотрят на один объект, поэтому состояния «команда идёт,
  /// а снимать нечем» не существует ни в каком порядке перерисовок.
  const [cmdRun, setCmdRun] = useState<{ id: string; label: string } | null>(null);
  /// Позиция в истории: `null` — навигации нет, в поле набранное. Отдельное
  /// состояние, а не вывод из `cmdLine`: ту же команду бывает и набрать
  /// вручную, и вызвать стрелкой, а стрелка вниз обязана эти случаи различать.
  const [cmdNavAt, setCmdNavAt] = useState<number | null>(null);
  /// Окно истории команд (`Alt+F8`, `Ctrl+↓`): список держит `App`, окно только
  /// показывает его и передаёт выбор и удаление.
  const [cmdDialog, setCmdDialog] = useState(false);
  /// Окно группы (TC 1.5, донорские `Num +` и `Num -`): какой режим открыт.
  /// Черновик условий живёт в панели между открытиями — набирать границы заново
  /// после каждой отметки пользователь не просил, а в настройки они не попадают
  /// по той же причине, что и история строки: условия меняют список, а не вид.
  const [groupDialog, setGroupDialog] = useState<MarkGroupMode | null>(null);
  const [groupDraft, setGroupDraft] = useState<MarkGroupDraft>(emptyMarkGroupDraft);
  /// Окно донорской пары «Save selection to file» / «Load selection from file»
  /// (TC 1.5, #349): какое действие открыто. Путь между открытиями не держится —
  /// набор лежит рядом с каталогом панели, а он меняется вместе с навигацией.
  const [selectionFileDialog, setSelectionFileDialog] = useState<'save' | 'load' | null>(null);
  /// Ответ последней завершённой команды: окно полного вывода (TC 3.7, #255 (б))
  /// показывает тело целиком, а журнал — только его начало. Живёт в панели, а не в
  /// `App`: вывод относится к каталогу запуска, и на другой панели он другой. В
  /// настройки не попадает по той же причине, что и история — в строку печатают
  /// секреты аргументами.
  const [cmdLast, setCmdLast] = useState<{ line: string; dir: string; outcome: CommandOutcome } | null>(null);
  const [cmdOutOpen, setCmdOutOpen] = useState(false);

  // Дерево каталогов вместо списка (`Ctrl+F8`, TC 2.9): режим просмотра панели.
  // Само дерево и его узлы живут в `DirTree`, здесь только включение и выключение.
  const [treeOn, setTreeOn] = useState(false);
  const [showTabPaths, setShowTabPaths] = useState(false);
  const [activeTabId, setActiveTabId] = useState('');
  const [currentPath, setCurrentPath] = useState('');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [pathDraft, setPathDraft] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [totalEntries, setTotalEntries] = useState(0);
  const [pageOffset, setPageOffset] = useState(0);
  const [pageLimit, setPageLimit] = useState(DIRECTORY_PAGE_SIZE);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [selectionScope, setSelectionScope] = useState<SelectionScope | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: DirectorySortKey; direction: SortDirection }>({ key: 'name', direction: 'asc' });
  // Набор колонок (TC 1.9): «Подробный» — Имя/Размер/Изменён, «Краткий» —
  // Имя/Расширение. Меняет только наполнение строк, индексы и высота не зависят.
  const [columnSet, setColumnSet] = useState<ColumnSetId>(DEFAULT_COLUMN_SET);
  // Пользовательский набор (TC 3.6, шаг 1): как только настройки его задали,
  // панель переходит на него — эффект прогоняется и на монтировании, поэтому
  // набор переживает перезапуск. `null` возвращает подробный набор: рисовать
  // `custom` без состава означало бы оставить панель с одной колонкой имени.
  useEffect(() => {
    if (columnKeys !== null) {
      setColumnSet('custom');
      return;
    }
    setColumnSet((current) => (current === 'custom' ? DEFAULT_COLUMN_SET : current));
  }, [columnKeys]);
  // Перетаскивание границы колонки (TC 3.6, #252 (б)): startX и стартовая ширина
  // нужны, чтобы дельта считалась от момента нажатия, а не от каждого следующего
  // движения мыши. `px` — живое значение для сетки: пользователь видит результат
  // во время движения, а в настройки и журнал уходит только отпускание кнопки.
  const [widthDrag, setWidthDrag] = useState<{
    key: ColumnKey;
    startX: number;
    startPx: number;
    px: number;
  } | null>(null);
  const startWidthDrag = useCallback(
    (key: ColumnKey, clientX: number) => {
      const start = columnWidthPx(key, columnWidths);
      // `null` — упругая колонка: у имени нет ширины, от которой можно отсчитать
      // дельту, и граница между именем и следующей колонкой не двигается.
      if (start === null) return;
      setWidthDrag({ key, startX: clientX, startPx: start, px: start });
    },
    [columnWidths],
  );
  useEffect(() => {
    if (widthDrag === null) return;
    // `globalThis`: имя `MouseEvent` в этом модуле занято реактивным событием, а
    // слушатель окна получает нативное.
    const onMove = (event: globalThis.MouseEvent) => {
      setWidthDrag({ ...widthDrag, px: clampColumnWidth(widthDrag.startPx + (event.clientX - widthDrag.startX)) });
    };
    const onUp = () => {
      // Отпускание без движения — случайный клик по границе, а не правка
      // ширины: запись в настройки добавила бы в журнал строку «Настройки: …»
      // без всякого изменения.
      if (widthDrag.px !== widthDrag.startPx) onColumnWidth?.(side, widthDrag.key, widthDrag.px);
      setWidthDrag(null);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [onColumnWidth, side, widthDrag]);
  const [cursor, setCursor] = useState(0);
  // Быстрый переход по буквам (TC QuickSearchMatchBeginning): буфер набранных
  // символов и таймер сброса. Живёт только пока пользователь печатает подряд.
  const [quickSearch, setQuickSearch] = useState('');
  const quickResetRef = useRef<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(300);
  const [navigationAvailability, setNavigationAvailability] = useState({ back: false, forward: false });
  const [dragOver, setDragOver] = useState(false);
  const [listingProgress, setListingProgress] = useState<ListingProgress | null>(null);
  const [search, setSearch] = useState<SearchState | null>(null);
  /// Выделение списка результатов (TC 2.4): живёт в панели, потому что именно
  /// панель отдаёт цели операций в `App` через зеркало `onSelectionChange`.
  const [searchSelection, setSearchSelection] = useState<SearchSelection>(clearSearchSelection);
  const anchorRef = useRef(0);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const activeTabIdRef = useRef('');
  const requestSeqRef = useRef(0);
  // Id отменяемого удалённого обхода этой панели: null означает, что просить
  // об отмене нечего — запрос уже снят, путь локальный или включён демо-режим.
  const listingIdRef = useRef<string | null>(null);
  // Флаг отмены обхода: в Tauri отмена живёт в реестре бэкенда и уходит командой,
  // но демо-цикл читает именно эту переменную — иначе в превью кнопка «Отмена»
  // выглядела бы неработающей.
  const searchAbortRef = useRef(false);
  // Ключи прогонов обходчика по содержимому (TC 2.6): их несколько на один запрос
  // — по процессу на корень, — и отменить панель обязана все, а не первый.
  const contentKeysRef = useRef<string[]>([]);
  // `requestId` последнего запущенного обхода: в состоянии он появится только на
  // следующем рендере, а правке после задачи нужно замечать подмену списка в этой
  // же порции эффектов — иначе её токен уйдёт на уже отменённый обход.
  const searchRunIdRef = useRef<string | null>(null);
  const searchRef = useRef<SearchState | null>(null);
  const currentPathRef = useRef('');
  const pathEditingRef = useRef(false);
  const pageOffsetRef = useRef(0);
  const homeRef = useRef('');
  const queryRef = useRef('');
  const sortRef = useRef(sort);
  const showHiddenRef = useRef(showHidden);
  const selectedEntryCacheRef = useRef(new Map<string, FileEntry>());
  const selectedPathsRef = useRef(selectedPaths);
  // Пути, отданные под текущую страницу: нужны, чтобы при перезагрузке той же
  // страницы отличить исчезнувший объект от выбранного на соседней странице.
  const pagePathsRef = useRef(new Set<string>());
  // Курсор на последнем рендере: фоновая сверка страницы обязана переснять
  // подсветку по пути, а не оставить прежний индекс (#230).
  const cursorMirrorRef = useRef<{ index: number; path: string | null; dir: string | null; name: string | null }>({
    index: 0,
    path: null,
    dir: null,
    name: null,
  });
  const listRef = useRef<HTMLDivElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const appliedCommandRef = useRef(0);
  const appliedPanelCommandRef = useRef(0);
  const appliedSearchCommandRef = useRef(0);
  const appliedSearchPatchRef = useRef(0);
  const appliedCompareRef = useRef(0);
  const compareMarksRef = useRef(new Set<string>());
  const pendingCursorRef = useRef<number | null>(null);
  // Файл, отданный редактору (`F4`): показанные строкой размер и время нужны,
  // чтобы при возврате в окно отличить правку от простого переключения фокуса.
  // `directory` фиксирует каталог, для которого строка была показана.
  const pendingEditRef = useRef<{
    path: string;
    name: string;
    size: number | null;
    modified: number | null;
    directory: string;
  } | null>(null);
  // Номер открытого окна просмотрщика: `F3` нажимается подряд по разным файлам,
  // и ответ медленного чтения обязан уходить в то окно, ради которого был начат.
  const previewTokenRef = useRef(0);

  const tabCachesRef = useRef(new Map<string, DirectorySessionCache>());
  const tabSessionsRef = useRef(new Map<string, string>());
  // Состояние списка на вкладку (TC 2.7): донор сохраняет сортировку, режим
  // колонок и выделение, мы добавили курсор и страницу. Живёт в памяти панели,
  // не в рабочем пространстве: пути выделения после перезапуска устарели бы,
  // а донор в файл таба пишет адрес и имя, не отметки.
  const tabViewsRef = useRef(new Map<string, TabView>());
  // Эффекты сброса (курсор при смене пути/фильтра/сортировки, снятие «выделен
  // весь каталог», отложенная перечитка при смене фильтра) срабатывают ровно на
  // тот рендер, который устроил сам возврат, и съели бы только что
  // восстановленное. Имена пропусков живут до конца флаша эффектов.
  const restoreGuardsRef = useRef<Set<string>>(new Set());
  /// Возврат на вкладку считается состоявшимся, только когда восстановленные
  /// значения дошли до рендера: панель успевает нарисоваться и со старыми.
  const restorePendingRef = useRef<{
    tabId: string;
    path: string;
    query: string;
    sort: TabView['sort'];
  } | null>(null);
  const navigationHistoryRef = useRef(new Map<string, NavigationHistory>());
  // `loadDirectory` собран без зависимостей от состояния, а замок читается
  // именно в нём: список вкладок и создатель обходной вкладки держим в ref
  // рядом с остальными зеркалами рендера.
  const tabsRef = useRef<PanelTab[]>([]);
  const addTabAtRef = useRef<(path: string) => void>(() => {});
  const revalidateTimerRef = useRef<number | null>(null);
  const revalidateTabIdRef = useRef<string | null>(null);
  // Удалённая фоновая сверка — такой же листинг, как обычный вход в каталог:
  // без id её нечем отменить, и осиротевший ssh продолжает читать сервер и
  // держит канал (#230). В `listingIdRef` она не попадает намеренно: чип
  // «Загрузка» и блокировка Ctrl+A/F5 описывают блокирующий вход, а не сверку.
  const revalidateIdRef = useRef<{ tabId: string; id: string } | null>(null);
  const initialPathsRef = useRef(initialPaths);
  const initialVisitsRef = useRef(initialVisits);
  const initialLocksRef = useRef(initialLocks);
  const initialActiveIndexRef = useRef(initialActiveIndex);
  const viewSettingsReadyRef = useRef(false);
  const panelName = side === 'left' ? 'Левая панель' : 'Правая панель';
  const remoteHost = isRemotePath(currentPath) ? currentPath.slice(0, currentPath.indexOf(':')) : null;
  /// Цвет подписи подключения, в которой стоит панель (WINSCP 1.6): красит верхнюю грань вкладки
  /// и подложку строки пути. Донор задаёт фон панели целиком («Background: Set a background color
  /// for the file panel. ... allows you to see immediately when a file panel shows such a
  /// location», `.sandbox/tc-help/dlg_configviewmode.htm`), но сплошной цвет под светлыми строками
  /// списка съедает контраст имён файлов, поэтому подложка прозрачная, а грань — полная.
  const panelColor = sessionColorOf(sessionColors ?? {}, currentPath);
  queryRef.current = query;
  searchRef.current = search;
  sortRef.current = sort;
  showHiddenRef.current = showHidden;
  selectedPathsRef.current = selectedPaths;
  tabsRef.current = tabs;

  /// Пропуск одного сброса ради возврата на вкладку (TC 2.7): возврат меняет
  /// путь, фильтр и сортировку разом, и эффекты сброса сработали бы на том же
  /// рендере, съев только что восстановленные курсор, скоуп и страницу. Стражи
  /// ставятся только у вкладки со своей записью: без неё сбросы и нужны. Живёт
  /// набор до рендера, где восстановленные значения сошлись с состоянием.
  const skipRestoreOnce = (name: string, path?: string) => {
    if (!restoreGuardsRef.current.has(name)) return false;
    // Курсор ждём на том рендере, где страница цели уже применена: сброс на
    // предыдущем безвреден (это ещё вид ушедшей вкладки), а сброс после
    // восстановления стёр бы возврат — кэш ложится асинхронно, и порядок
    // этих рендеров зависел от загрузки машины (#230).
    if (path !== undefined && restorePendingRef.current?.path !== path) return false;
    restoreGuardsRef.current.delete(name);
    return true;
  };

  const refreshNavigationAvailability = useCallback((tabId: string) => {
    const history = navigationHistoryRef.current.get(tabId);
    setNavigationAvailability({ back: canGoBack(history), forward: canGoForward(history) });
  }, []);

  const commitNavigation = useCallback((
    path: string,
    tabId: string,
    mode: LoadOptions['navigation'] = 'push',
  ) => {
    const current = navigationHistoryRef.current.get(tabId);
    let next = current ?? createNavigationHistory(path);
    if (mode === 'push') next = pushNavigation(next, path);
    else if (mode === 'back') next = { ...next, index: Math.max(0, next.index - 1) };
    else if (mode === 'forward') next = { ...next, index: Math.min(next.paths.length - 1, next.index + 1) };
    // Вход в тот же каталог, что уже стоит последним в журнале, счётчик не
    // поднимает: иначе стартовый вход восстановленной вкладки и возврат на неё
    // надували бы «часто используемые» на каждом перезапуске и переключении.
    if (next.visits.at(-1)?.path !== path) next = recordVisit(next, path);
    // Строка уходящего каталога: зеркало описывает тот список, который ещё стоит
    // на экране, — ref обновляется на рендере, а этот вызов идёт сразу за
    // `applyDirectoryPage`. Режим `none` пропускается намеренно: это стартовая
    // загрузка и переключение вкладок, где из каталога выходит не эта вкладка, а
    // чужая, и её курсор не имеет права лечь в журнал пришедшей (#246 (в)).
    const left = mode === 'none' ? null : cursorMirrorRef.current;
    if (left?.dir && left.name) {
      const visits = setVisitCursor(next.visits, left.dir, left.name);
      if (visits !== next.visits) next = { ...next, visits };
    }
    if (next !== current) navigationHistoryRef.current.set(tabId, next);
    refreshNavigationAvailability(tabId);
  }, [refreshNavigationAvailability]);

  const applyDirectoryPage = useCallback((
    path: string,
    targetTabId: string,
    page: DirectoryPage,
    parent: string | null,
    keepSelection: boolean,
    requestedCursor: number | null,
    cursorPath: string | null = null,
  ) => {
    const nextEntries = page.entries;
    const previousOffset = pageOffsetRef.current;
    const previousPath = currentPathRef.current;
    if (!keepSelection) {
      selectedEntryCacheRef.current.clear();
      setSelectionScope(null);
    }
    // Кэш объектов нужен, чтобы операция знала размер и тип выбранного файла
    // даже после перехода на другую страницу: заново читать список только ради
    // метаданных выбранного пути дороже, чем держать последние просмотренные
    // записи. В кэш попадают все пути новой страницы, но в `selectedEntries`,
    // а следом в диалог подтверждения, выходят только пути из выделения.
    nextEntries.forEach((entry) => selectedEntryCacheRef.current.set(entry.path, entry));
    const available = new Set(nextEntries.map((entry) => entry.path));
    const retained = keepSelection ? selectedPathsRef.current : new Set<string>();
    selectedEntryCacheRef.current.forEach((_entry, entryPath) => {
      if (!available.has(entryPath) && !retained.has(entryPath)) selectedEntryCacheRef.current.delete(entryPath);
    });
    // Выбранные пути вне текущей страницы сохраняем намеренно: «выделить всё»
    // и многостраничное выделение опираются на них при разворачивании. Гасим
    // только те, что лежали на этой же странице и исчезли при перезагрузке,
    // иначе удалённый объект остаётся в выделении и молча попадает в операцию.
    if (keepSelection && pagePathsRef.current.size > 0) {
      const disappeared = [...pagePathsRef.current].filter((path) => !available.has(path));
      if (disappeared.length > 0) {
        setSelectedPaths((current) => {
          const next = new Set(current);
          disappeared.forEach((path) => next.delete(path));
          return next.size === current.size ? current : next;
        });
      }
    }
    setEntries(nextEntries);
    if (cursorPath !== null) {
      // Возврат на вкладку (TC 2.7) и фоновая сверка (#230): курсор ищем по
      // пути на этой странице — индекс из прошлого состояния после вставки
      // строки указал бы на чужой файл. Если путь исчез, позицию держим
      // индексом: прыжок в начало списка потерял бы место в каталоге.
      const index = restoredCursorIndex(cursorPath, nextEntries.map((entry) => entry.path));
      const fallback = Math.min(Math.max(requestedCursor ?? 0, 0), Math.max(0, nextEntries.length - 1));
      const next = index ?? fallback;
      setCursor(next);
      anchorRef.current = next;
    } else if (requestedCursor !== null) {
      const index = Math.min(requestedCursor, Math.max(0, nextEntries.length - 1));
      setCursor(index);
      anchorRef.current = index;
    } else if (page.offset !== previousOffset || path !== previousPath) {
      // Смена каталога без запрошенного курсора — всегда первая строка. Держать
      // это только на эффекте сброса нельзя: закэшированная страница
      // применяется в том же такте, и порядок эффекта с применением зависел от
      // загрузки машины (курсор оставался на индексе ушедшей вкладки).
      setCursor(0);
      anchorRef.current = 0;
    }
    // Свежий снимок страницы: по нему в следующий раз узнаём исчезнувшие пути.
    pagePathsRef.current = available;
    setTotalEntries(page.total);
    // Счётчик «выделено всё» берётся из backend-скоупа: если после операции
    // объектов стало меньше, старое число уехало бы в диалог подтверждения.
    if (keepSelection) {
      setSelectionScope((current) =>
        current && current.total !== page.total ? { ...current, total: page.total } : current,
      );
    }
    setPageOffset(page.offset);
    pageOffsetRef.current = page.offset;
    setPageLimit(page.limit);
    setParentPath(parent);
    setCurrentPath(path);
    currentPathRef.current = path;
    setPathDraft(path);
    if (page.offset !== previousOffset || path !== previousPath) {
      setScrollTop(0);
      listRef.current?.scrollTo({ top: 0 });
    }
    if (!keepSelection) {
      setSelectedPaths(new Set());
      setQuery('');
      queryRef.current = '';
    }
    setTabs((current) =>
      current.map((tab) =>
        tab.id === targetTabId
          ? { ...tab, path, label: uniqueTabLabel(path, current, tab.id, homeRef.current) }
          : tab,
      ),
    );
  }, []);

  /// Снимает отложенную перечитку страницы, а если она уже ушла в ssh — отменяет
  /// листинг: молча, потому что отказ означает лишь то, что процесс завершился сам.
  const dropRevalidation = useCallback(() => {
    if (revalidateTimerRef.current !== null) {
      window.clearTimeout(revalidateTimerRef.current);
      revalidateTimerRef.current = null;
    }
    revalidateTabIdRef.current = null;
    const pending = revalidateIdRef.current;
    revalidateIdRef.current = null;
    if (pending) void cancelRemoteListing(pending.id).catch(() => {});
  }, []);

  const loadDirectory = useCallback(
    async (requestedPath: string, tabId?: string, options: LoadOptions = {}) => {
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      // Прежний обход этой панели больше не нужен: его страница не попадёт в UI,
      // а ssh-процесс продолжает читать сервер и занял бы канал у нового запроса.
      const superseded = listingIdRef.current;
      listingIdRef.current = null;
      setListingProgress(null);
      if (superseded) {
        // Молча: отказ означает, что процесс уже завершился сам.
        void cancelRemoteListing(superseded).catch(() => {});
      }
      // `macmini:` без каталога — вход по одному хосту: ssh стартует в домашнем
      // каталоге, и листинг такого адреса верен, но панель хранит не путь, а
      // способ подключения. Спрашиваем home один раз и дальше идём по настоящему
      // пути — тогда работают «Наверх» из домашнего каталога, метка вкладки и
      // закладка. Отказ не теряем: оставляем набранный адрес и предупреждаем.
      const host = hostOnlyEntry(requestedPath);
      let path = requestedPath;
      if (host) {
        setLoading(true);
        try {
          path = await remoteHomePath(host);
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason);
          onLog(`${panelName}: домашний каталог ${host} не определён — вход в ${requestedPath}: ${message}`, 'warning');
        }
        // За время ssh-раундтрипа панель могла успеть уйти на другую папку.
        if (seq !== requestSeqRef.current) return;
      }
      dropRevalidation();
      const targetTabId = tabId ?? activeTabIdRef.current;
      // Закреплённая вкладка (TC 2.7, #229 (а)) держит свой каталог: вход,
      // пришедший в неё из дерева, по «Наверх», из истории, по закладке или по
      // двойному клику, уходит в новую незакреплённую вкладку. Молча отказать
      // нельзя — панель выглядела бы зависшей, а повторный клик по дереву так и
      // вовсе привёл бы к «закреплённая вкладка уехала».
      //
      // Мягкий замок (TC 2.7, #332 (в)) в этом правиле не участвует: донор прямо
      // разделяет «You cannot change dirs on locked tabs» и «Locked, but directory
      // changes allowed», поэтому вкладка с сохранённым корнем принимает каталог
      // себя, а возвращается на него позже.
      const locked = tabsRef.current.find(
        (tab) => tab.id === targetTabId && tab.locked && tab.lockRoot === undefined,
      );
      if (locked && locked.path !== path) {
        if (tabsRef.current.length >= WORKSPACE_TAB_LIMIT) {
          onLog(`${panelName}: вход в ${path} не выполнен — вкладок уже ${WORKSPACE_TAB_LIMIT}, а закреплённая держит ${locked.path}`, 'warning');
          return;
        }
        addTabAtRef.current(path);
        onLog(`${panelName}: вкладка ${locked.path} закреплена — ${path} открыт в новой вкладке`);
        return;
      }
      const requestedCursor = pendingCursorRef.current;
      pendingCursorRef.current = null;
      const keepSelection = options.keepSelection === true;
      const nextOffset = options.offset ?? (keepSelection ? pageOffsetRef.current : 0);
      const settings: DirectoryViewSettings = {
        sort: sortRef.current.key,
        direction: sortRef.current.direction,
        query: keepSelection ? queryRef.current : '',
        showHidden: showHiddenRef.current,
      };
      const cacheKey = directoryViewKey(path, settings);
      const sessionKey = directorySessionKey(path);
      // Кэш привязан к вкладке, а не к сессии: одна вкладка за свою жизнь
      // успевает посмотреть локальный диск и SSH. Как только сессия меняется,
      // старые ключи списка перестают описывать этот путь, поэтому кэш гасим
      // целиком — иначе «Наверх» или повторный вход показали бы чужой снимок.
      if (tabSessionsRef.current.get(targetTabId) !== sessionKey) {
        tabCachesRef.current.set(targetTabId, new Map());
        tabSessionsRef.current.set(targetTabId, sessionKey);
      }
      const cache = tabCachesRef.current.get(targetTabId)!;
      setError(null);
      const cached = options.force ? null : readCachedDirectoryPage(cache, cacheKey, nextOffset);
      if (cached) {
        applyDirectoryPage(path, targetTabId, cached.page, cached.parent, keepSelection, requestedCursor, options.cursorPath ?? null);
        commitNavigation(path, targetTabId, options.navigation);
        setLoading(false);
        revalidateTabIdRef.current = targetTabId;
        revalidateTimerRef.current = window.setTimeout(() => {
          revalidateTimerRef.current = null;
          revalidateTabIdRef.current = null;
          void (async () => {
            // Id нужен, чтобы сверку можно было отменить при уходе с вкладки
            // или при новом входе (#230).
            const requestId = isRemotePath(path) && isTauri() ? `${side}-rv-${seq}` : '';
            if (requestId) revalidateIdRef.current = { tabId: targetTabId, id: requestId };
            try {
              const fresh = await listDirectory(path, {
                ...settings,
                offset: nextOffset,
                limit: DIRECTORY_PAGE_SIZE,
              }, requestId);
              if (seq !== requestSeqRef.current || targetTabId !== activeTabIdRef.current) return;
              if (tabSessionsRef.current.get(targetTabId) !== sessionKey) return;
              const current = readCachedDirectoryPage(cache, cacheKey, nextOffset);
              if (current && directoryPagesEqual(current.page, fresh)) return;
              writeCachedDirectoryPage(cache, cacheKey, fresh);
              // Курсор переснимается по пути: сверка могла принести строку
              // выше, и прежний индекс указал бы на чужой объект (#230). Если
              // объект под курсором исчез, держим хотя бы место — индекс с
              // видимого списка, поэтому при скрытых совпадениях он близкий.
              // Путь обязан жить в перечитываемой странице, иначе зеркало
              // пришло из другой вкладки, которую панель показала мгновение
              // назад, и курсор уехал бы на её индекс.
              const live = cursorMirrorRef.current;
              const anchored = live.path !== null
                && cached.page.entries.some((entry) => entry.path === live.path);
              applyDirectoryPage(
                path,
                targetTabId,
                fresh,
                cached.parent,
                true,
                anchored ? live.index : null,
                anchored ? live.path : null,
              );
            } catch (reason) {
              if (seq !== requestSeqRef.current || targetTabId !== activeTabIdRef.current) return;
              const message = reason instanceof Error ? reason.message : String(reason);
              onLog(`${panelName}: фоновая сверка не удалась: ${message}`, 'warning');
            } finally {
              if (revalidateIdRef.current?.id === requestId) revalidateIdRef.current = null;
            }
          })();
        }, DIRECTORY_REVALIDATE_DELAY);
        return;
      }
      setLoading(true);
      // Id нужен до запроса: по нему приходят события прогресса и по нему же
      // работает отмена. Для локального пути и демо-режима id пустой — там
      // обход не запускает внешний процесс, который было бы чего останавливать.
      const requestId = isRemotePath(path) && isTauri() ? `${panelName}-${seq}` : '';
      listingIdRef.current = requestId || null;
      try {
        // Родительский путь спрашиваем отдельно: без него панель остаётся без
        // «Наверх», и пользователь обязан видеть причину, а не молчаливый
        // отказ кнопки (особенно на SSH, где parent недоступен целиком).
        const parentRequest = parentDirectory(path).catch((reason) => {
          const message = reason instanceof Error ? reason.message : String(reason);
          onLog(`${panelName}: родительский каталог недоступен — «Наверх» отключён: ${message}`, 'warning');
          return null;
        });
        const [page, parent] = await Promise.all([
          listDirectory(path, {
            ...settings,
            offset: nextOffset,
            limit: DIRECTORY_PAGE_SIZE,
          }, requestId),
          parentRequest,
        ]);
        if (seq !== requestSeqRef.current || targetTabId !== activeTabIdRef.current) return;
        writeCachedDirectoryPage(cache, cacheKey, page, parent);
        applyDirectoryPage(path, targetTabId, page, parent, keepSelection, requestedCursor, options.cursorPath ?? null);
        commitNavigation(path, targetTabId, options.navigation);
      } catch (reason) {
        if (seq !== requestSeqRef.current) return;
        const message = reason instanceof Error ? reason.message : String(reason);
        // Отмена — штатное действие пользователя, а не сбой: список оставляем
        // прежний, в журнале ставим предупреждение вместо красной ошибки.
        if (message.includes('отменён')) {
          onLog(`${panelName}: удалённый листинг отменён`, 'warning');
        } else {
          setError(message);
          onLog(`${panelName}: ${message}`, 'error');
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          listingIdRef.current = null;
          setListingProgress(null);
        }
      }
    },
    [applyDirectoryPage, commitNavigation, dropRevalidation, onLog, panelName],
  );

  // Прогресс приходит из Rust асинхронно, поэтому id запроса сверяем на месте:
  // счётчик снятого или уже завершённого обхода не имеет права оживить чип
  // «Загрузка» — панель к этому времени смотрит другой каталог.
  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    void subscribeToListingProgress((progress) => {
      if (disposed || listingIdRef.current !== progress.requestId) return;
      setListingProgress(progress);
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
        return;
      }
      unsubscribe = unlisten;
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  const cancelListing = useCallback(() => {
    const id = listingIdRef.current;
    if (!id) return;
    void cancelRemoteListing(id)
      .then((stopped) => {
        // «Опоздали»: страница уже собрана и идёт в панель. Молчаливый отказ
        // выглядел бы как зависшая кнопка, поэтому причину пишем в журнал.
        if (!stopped) onLog(`${panelName}: листинг завершился раньше отмены`, 'warning');
      })
      .catch((reason) => {
        const message = reason instanceof Error ? reason.message : String(reason);
        onLog(`${panelName}: не удалось остановить листинг: ${message}`, 'warning');
      });
  }, [onLog, panelName]);

  /// TC 2.6: обходчик по содержимому идёт одним процессом на корень и
  /// последовательно: параллельные обходчики на одном диске только делят очередь
  /// чтения, а выигрыш от второго процесса не окупает смешанную выдачу. Ключ
  /// прогона — `requestId:номер`, потому что реестр бэкенда хранит один процесс на
  /// ключ, а отменить панель обязана все.
  const runContentSearch = useCallback((roots: string[], request: SearchRequest, requestId: string) => {
    const content = request.content;
    if (!content) return;
    const buckets: ContentHit[][] = roots.map(() => []);
    const keys: string[] = [];
    const notes: string[] = [];
    contentKeysRef.current = keys;
    const publish = (running: boolean, note?: string | null) =>
      setSearch((current) => {
        if (current?.requestId !== requestId) return current;
        const view = mergeContentViews(
          buckets.map((hits, index) => contentListView(hits, roots[index])),
        );
        return {
          ...current,
          hits: view.hits,
          content: view.index,
          // Счётчик считается по списку, а не по числу пакетов: повторная строка
          // того же файла схлопывается, и «найдено» стало бы больше показанного.
          found: contentHitCount(view.index),
          running,
          ...(note === undefined ? {} : { note }),
        };
      });
    void (async () => {
      for (const [index, root] of roots.entries()) {
        if (searchAbortRef.current) {
          publish(false, 'Результат неполный: обход остановлен вручную.');
          return;
        }
        const key = `${requestId}:${index}`;
        keys.push(key);
        const outcome = await searchContent({ ...content, root }, key, (batch) => {
          // Пакет `done` приходит без находок: обновлять список на нём незачем.
          if (batch.hits.length === 0) return;
          buckets[index].push(...batch.hits);
          publish(true);
        });
        const note = contentOutcomeNote(outcome);
        if (note) notes.push(`${baseName(root) || root}: ${note}`);
        // Отменённый прогон — отменённый запрос: остальные корни под отменой
        // запускать нельзя, а показанное остаётся в списке.
        if (outcome.cancelled) break;
      }
      publish(false, notes.length > 0 ? notes.join(' ') : null);
    })().catch((reason: unknown) => {
      const message = reason instanceof Error ? reason.message : String(reason);
      setSearch((current) => (current?.requestId !== requestId ? current : { ...current, running: false, note: message }));
    });
  }, []);

  /// Один проход для двух входов: Enter в строке фильтра и диалог «Расширенный
  /// поиск» (TC 2.5). Запрос хранится в результате целиком, поэтому чипы над
  /// списком и повторное открытие диалога показывают ровно те условия, которыми
  /// список был получен, а не «последний фильтр по умолчанию».
  const runSearch = useCallback((request: SearchRequest) => {
    const roots = request.roots.map((root) => root.trim()).filter((root) => root.length > 0);
    if (roots.length === 0) return;
    const remote = roots.filter(isRemotePath);
    // Рекурсия по SSH — отдельный этап: там обход идёт на сервере, и показывать
    // пустой список вместо честного «не подключено» нельзя.
    if (remote.length === roots.length) {
      onLog(`${panelName}: рекурсивный поиск по SSH ещё не подключён — строка фильтрует текущий каталог`, 'info');
      return;
    }
    if (remote.length > 0) {
      onLog(`${panelName}: удалённый каталог пропущен в обходе: ${remote.join(', ')}`, 'warning');
    }
    const local = roots.filter((root) => !isRemotePath(root));
    const requestId = createId();
    searchRunIdRef.current = requestId;
    searchAbortRef.current = false;
    // Прошлый прогон содержимого — живой обходчик: без остановки он дочитывал бы
    // диск, когда список уже заменён новым запросом.
    const staleKeys = contentKeysRef.current;
    contentKeysRef.current = [];
    for (const key of staleKeys) {
      void cancelContentSearch(key).catch(() => {});
    }
    // Новый запуск всегда с чистого списка: два обхода разными id дали бы одну
    // смесь пакетов, и счётчик «найдено» перестал бы описывать показанное.
    setSearch({
      requestId,
      root: local[0],
      query: request.query,
      hits: [],
      scanned: 0,
      found: 0,
      running: true,
      note: null,
      listFile: null,
      request: { ...request, roots: local },
    });
    setSearchSelection(clearSearchSelection());
    if (request.content) {
      runContentSearch(local, request, requestId);
      return;
    }
    // Пустой фильтр на границу не уходит: обход без него и с пустым `SearchFilter`
    // одинаков, а лишних полей в вызове меньше.
    const filter = isFilterEmpty(request.filter) ? undefined : request.filter;
    void searchDirectory(
      local,
      request.query,
      request.showHidden,
      requestId,
      (batch) => setSearch((current) => current?.requestId !== requestId
        ? current
        : {
            ...current,
            // `done` приходит с пустым `hits` и итоговыми счётчиками: дописывать
            // его некуда, а вот скан и находки берём именно из него.
            hits: batch.done ? current.hits : [...current.hits, ...batch.hits],
            scanned: batch.scanned,
            found: batch.found,
            running: !batch.done,
          }),
      () => searchAbortRef.current,
      ...(filter ? [filter] : []),
    )
      .then((outcome) => setSearch((current) => current?.requestId !== requestId
        ? current
        : { ...current, running: false, note: searchOutcomeNote(outcome) }))
      .catch((reason: unknown) => setSearch((current) => current?.requestId !== requestId
        ? current
        : {
            ...current,
            running: false,
            note: reason instanceof Error ? reason.message : String(reason),
          }));
  }, [onLog, panelName, runContentSearch]);

  const startRecursiveSearch = useCallback(() => {
    const root = currentPathRef.current;
    const needle = queryRef.current.trim();
    if (!root) return;
    if (!needle) {
      setSearch(null);
      return;
    }
    runSearch({ roots: [root], query: needle, showHidden: showHiddenRef.current, filter: emptySearchFilter() });
  }, [runSearch]);

  const cancelSearch = useCallback(() => {
    const state = searchRef.current;
    if (!state?.running) return;
    searchAbortRef.current = true;
    const keys = contentKeysRef.current;
    if (keys.length > 0) {
      // Один запрос — несколько прогонов: живым оставшийся обходчик дописывает
      // список после «отменено», и плашка про отмену становится неправдой.
      Promise.all(keys.map((key) => cancelContentSearch(key).catch(() => false)))
        .then((stopped) => {
          if (isTauri() && !stopped.some(Boolean)) {
            onLog(`${panelName}: поиск по содержимому завершился раньше отмены`, 'info');
          }
        })
        .catch(() => {});
      return;
    }
    void cancelLocalSearch(state.requestId)
      .then((stopped) => {
        if (!stopped && isTauri()) {
          onLog(`${panelName}: поиск завершился раньше отмены`, 'info');
        }
      })
      .catch((reason: unknown) => {
        const message = reason instanceof Error ? reason.message : String(reason);
        onLog(`${panelName}: не удалось остановить поиск: ${message}`, 'warning');
      });
  }, [onLog, panelName]);

  /// «Перезапустить обход» из плашки устаревшего списка (BACKLOG #223): условия
  /// берутся из сохранённого запроса, поэтому повтор даёт тот же фильтр и те же
  /// корни, а не то, что панель показывает под строкой быстрого отсева.
  const restartSearch = useCallback(() => {
    const state = searchRef.current;
    if (!state?.request) return;
    runSearch(state.request);
  }, [runSearch]);

  const closeSearch = useCallback(() => {
    searchAbortRef.current = true;
    const state = searchRef.current;
    const keys = contentKeysRef.current;
    contentKeysRef.current = [];
    if (keys.length > 0) {
      for (const key of keys) void cancelContentSearch(key).catch(() => {});
    } else if (state?.running) {
      void cancelLocalSearch(state.requestId).catch(() => {});
    }
    setSearch(null);
    setSearchSelection(clearSearchSelection());
  }, []);

  /// TC 2.4 `LOADLIST` без предварительного обхода: панель сразу открывает вид
  /// списка, где остаётся задать путь файлу.
  const openFileList = useCallback(() => {
    searchRunIdRef.current = 'list:new';
    setSearch({
      requestId: 'list:new',
      root: currentPathRef.current,
      query: '',
      hits: [],
      scanned: 0,
      found: 0,
      running: false,
      note: null,
      listFile: '',
    });
    setSearchSelection(clearSearchSelection());
  }, []);

  /// Каталог из результата — переход в него, файл — открытие связанной
  /// программой: путь из вложенной ветки для этих команд ничем не отличается от
  /// пути со страницы списка.
  const openSearchHit = useCallback((hit: SearchHit) => {
    if (hit.isDir) {
      void loadDirectory(hit.path);
      return;
    }
    onOpenEntry(hitAsEntry(hit));
  }, [loadDirectory, onOpenEntry]);

  useEffect(() => {
    // Смена каталога — другой контекст: результат прежнего поиска поверх нового
    // пути читался бы как содержимое папки.
    setSearch(null);
    setSearchSelection(clearSearchSelection());
  }, [currentPath]);

  const listingLabel = useMemo(() => {
    if (!listingProgress) return 'Загрузка';
    const stageLabel = LISTING_STAGE_LABELS[listingProgress.stage];
    // На «подключении» счётчика ещё нет: «подключение 0» читалось бы как ноль
    // найденных объектов, хотя обход ещё не начинался.
    if (listingProgress.stage === 'connect') return `Загрузка: ${stageLabel}`;
    const scanned = formatNumber(listingProgress.scanned);
    // total появляется только после прохода имён: до него показываем один счётчик,
    // чтобы «0 / —» не выглядело как сломанный прогресс.
    const counts = listingProgress.total === null
      ? scanned
      : `${scanned} / ${formatNumber(listingProgress.total)}`;
    return `Загрузка: ${stageLabel} ${counts}`;
  }, [listingProgress]);

  const moveInHistory = useCallback((direction: 'back' | 'forward') => {
    const tabId = activeTabIdRef.current;
    const target = navigationTarget(navigationHistoryRef.current.get(tabId), direction);
    if (target) void loadDirectory(target, undefined, { navigation: direction });
  }, [loadDirectory]);

  const openHistoryDialog = useCallback((kind: HistoryListKind) => {
    const log = navigationHistoryRef.current.get(activeTabIdRef.current)?.visits ?? [];
    setHistoryDialog({ kind, visits: log });
  }, []);

  /// Каталог выбран в окне истории: ведём в него и ставим строку на объект, с
  /// которого из него вышли (TC 3.10, #246 (в)). Окно остаётся глупым и отдаёт
  /// путь — имя берётся из журнала той же вкладки, чей список оно показывает.
  /// Выбор текущего каталога курсор не двигает: пользователь уже смотрит на
  /// список, а не возвращается в него.
  const pickHistoryVisit = useCallback((path: string) => {
    const remembered = visitCursor(historyDialog?.visits ?? [], path);
    setHistoryDialog(null);
    if (!remembered || path === currentPath) {
      void loadDirectory(path);
      return;
    }
    // Смена каталога сбрасывает курсор на первую строку эффектом, а он идёт после
    // `applyDirectoryPage` и съел бы возврат. Пропуск ставится тем же механизмом,
    // что и возврат на вкладку (TC 2.7): имя `cursor` и запрос, который вход
    // обязательно установит пустым.
    restoreGuardsRef.current = new Set(['cursor']);
    restorePendingRef.current = {
      tabId: activeTabIdRef.current,
      path,
      query: '',
      sort: sortRef.current,
    };
    void loadDirectory(path, undefined, { cursorPath: joinPath(path, remembered) });
  }, [currentPath, historyDialog, loadDirectory]);

  useEffect(() => {
    let cancelled = false;
    const initialize = async () => {
      try {
        const home = await homeDirectory();
        if (cancelled) return;
        homeRef.current = home;
        // Родитель дома нужен только для второй стартовой вкладки: отказ
        // parentDirectory не имеет права превращать открытие панели в ошибку.
        const parent = await parentDirectory(home).catch(() => null);
        if (cancelled) return;
        const saved = (initialPathsRef.current ?? [])
          .map((path, index) => ({
            path,
            visits: initialVisitsRef.current?.[index] ?? null,
            lock: initialLocksRef.current?.[index],
          }))
          .filter((tab) => tab.path.length > 0 && !tab.path.includes('\0'))
          .slice(0, WORKSPACE_TAB_LIMIT);
        const paths = saved.length > 0
          ? saved.map((tab) => tab.path)
          : [home, parent].filter((path): path is string => Boolean(path));
        const initialTabs: PanelTab[] = [];
        for (const [index, path] of paths.entries()) {
          const id = createId();
          // Замок — та же позиция, что путь и журнал: у вкладки без записи в
          // хранилище (и у стартовой пары) его нет, и вкладка остаётся обычной (#232).
          const lock = saved[index]?.lock;
          initialTabs.push({
            id,
            path,
            label: uniqueTabLabel(path, initialTabs, id, home),
            locked: lock ? true : undefined,
            lockRoot: lock?.mode === 'revert' ? lock.root : undefined,
          });
          // Журнал восстанавливается только у вкладок из хранилища: у стартовой
          // пары `[дом, родитель] своего журнала нет, и стек начинается с нуля.
          const visits = saved[index]?.visits;
          if (visits?.length) {
            navigationHistoryRef.current.set(id, { ...createNavigationHistory(path), visits });
          }
        }
        const activeIndex = Math.max(0, Math.min(initialActiveIndexRef.current, initialTabs.length - 1));
        const firstId = initialTabs[activeIndex].id;
        activeTabIdRef.current = firstId;
        setActiveTabId(firstId);
        setTabs(initialTabs);
        await loadDirectory(initialTabs[activeIndex].path, firstId, { navigation: 'none' });
      } catch (reason) {
        if (cancelled) return;
        const message = reason instanceof Error ? reason.message : String(reason);
        setError(message);
        setLoading(false);
        onLog(`${panelName}: ${message}`, 'error');
      }
    };
    void initialize();
    return () => {
      cancelled = true;
    };
  }, [loadDirectory, onLog, panelName]);

  useEffect(() => {
    if (!activeTabId || tabs.length === 0) return;
    // Журнал лежит в `ref`, поэтому эффект обязан идти после входа: каждый
    // `commitNavigation` вызывается сразу за `applyDirectoryPage`, а тот отдаёт
    // панелям новый массив вкладок — на нём и перезапускается эта отдача.
    onTabsChange?.(side, tabs.map((tab) => {
      const log = navigationHistoryRef.current.get(tab.id)?.visits;
      return {
        path: tab.path,
        active: tab.id === activeTabId,
        // Пустой журнал отдаётся как отсутствие поля: `workspace.ts` всё равно
        // пишет из него `null`, а отличие `[]` от `undefined` заставило бы
        // каждую проверку полоски вкладок предсказывать счётчики.
        visits: log?.length ? log : undefined,
        // Замок отдаётся той же формой, что держит панель: `keep` без пути,
        // `revert` с путём на момент закрепления. Снятие — `undefined` по той же
        // причине, что и пустой журнал: `workspace.ts` пишет из него `null`, а
        // голое `null` заставило бы каждую проверку полоски вкладок предсказывать
        // замки (замер 08.12, Этап 210).
        lock: tab.locked !== true ? undefined
          : tab.lockRoot === undefined ? { mode: 'keep' } : { mode: 'revert', root: tab.lockRoot },
      };
    }));
  }, [activeTabId, onTabsChange, side, tabs]);

  useEffect(() => () => {
    dropRevalidation();
    if (quickResetRef.current !== null) window.clearTimeout(quickResetRef.current);
    tabCachesRef.current.clear();
    tabSessionsRef.current.clear();
    navigationHistoryRef.current.clear();
    tabViewsRef.current.clear();
    restorePendingRef.current = null;
  }, [dropRevalidation]);

  useEffect(() => {
    if (!pathEditingRef.current) setPathDraft(currentPath);
  }, [currentPath]);

  useEffect(() => {
    const activeTab = tabStripRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  // Внешнее обновление (Ctrl+R, конец фоновой задачи): принудительно перечитываем ту же папку.
  useEffect(() => {
    if (!reloadToken || !currentPathRef.current) return;
    void loadDirectory(currentPathRef.current, undefined, { keepSelection: true, force: true });
  }, [reloadToken, loadDirectory]);

  // `entries` в списке зависимостей не читается телом мемизации — он там
  // намеренно: кэш выбранных записей живёт в ref и обновляется вместе со
  // страницей, без этой зависимости useMemo вернул бы устаревшие объекты после
  // перезагрузки списка.
  const selectedEntries = useMemo(() => {
    const selected: FileEntry[] = [];
    selectedPaths.forEach((path) => {
      const entry = selectedEntryCacheRef.current.get(path);
      if (entry) selected.push(entry);
    });
    return selected;
  }, [entries, selectedPaths]);

  /// «Поиск в результатах» (TC 2.4): строка запроса после запуска обхода сужает уже
  /// найденное, не читая диск. Диалект масок тот же, что у фильтра каталога, но
  /// фильтр включается только когда строка ушла от маски обхода: расхождение двух
  /// реализаций сопоставления иначе спрятало бы законные находки.
  const searchVisibleHits = useMemo(() => {
    if (!search) return [];
    const needle = query.trim();
    return filterSearchHits(search.hits, needle === search.query ? '' : needle);
  }, [query, search]);
  const searchVisiblePaths = useMemo(
    () => searchVisibleHits.map((hit) => hit.path),
    [searchVisibleHits],
  );
  const searchView = useMemo(
    () => (search ? { ...search, hits: searchVisibleHits } : null),
    [search, searchVisibleHits],
  );
  /// Каталог обхода — обычное место для списка; у удалённого корня поля пути
  /// остаются пустыми, чтобы относительный путь не уехал в рабочую папку процесса.
  const searchListDefault = useMemo(
    () => (search && !isRemotePath(search.root) ? joinPath(search.root, 'find-list.txt') : ''),
    [search],
  );

  // Строка уехала под фильтр — она не должна остаться в зеркале операций: команда
  // иначе действует на невидимые файлы.
  useEffect(() => {
    setSearchSelection((current) => pruneSearchSelection(searchVisiblePaths, current));
  }, [searchVisiblePaths]);

  /// Найденные объекты в порядке списка: зеркало отдаёт операции ровно то, что
  /// видит пользователь, а не порядок кликов.
  const searchSelectionEntries = useMemo(() => {
    const picked = new Set(searchSelection.paths);
    return searchVisibleHits.filter((hit) => picked.has(hit.path)).map(hitAsEntry);
  }, [searchSelection.paths, searchVisibleHits]);
  const searchSelectionSize = searchSelectionEntries.reduce((total, entry) => total + (entry.size ?? 0), 0);

  /// TC 2.4 `SAVELIST`: список живёт текстовым файлом — по пути на строку. Пишем
  /// выделение, а без него весь видимый список: как в TC, где `SAVELIST` сохраняет
  /// помеченные файлы, а без пометок — все.
  const saveSearchList = useCallback(
    async (file: string) => {
      const picked = searchSelectionEntries.length > 0
        ? searchSelectionEntries
        : searchVisibleHits.map((hit) => hitAsEntry(hit));
      if (picked.length === 0) {
        onLog('Список: сохранять нечего — список пуст', 'warning');
        return;
      }
      try {
        const written = await exportFileList(file, picked.map((entry) => entry.path));
        onLog(`Список сохранён: ${file} (${formatNumber(written)})`, 'success');
      } catch (error) {
        onLog(`Список: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [onLog, searchSelectionEntries, searchVisibleHits],
  );

  /// TC 2.4 `LOADLIST`: строки файла становятся содержимым списка. Удалённые пути
  /// пропускаем: команды над `host:/file` идут через другой слой, и молча принять
  /// их в локальную панель нельзя.
  const loadSearchList = useCallback(
    async (file: string) => {
      try {
        const listed = await importFileList(file);
        const local = listed.filter((entry) => !isRemotePath(entry.path));
        const skipped = listed.length - local.length;
        const missing = local.filter((entry) => entry.unavailable).length;
        if (local.length === 0) {
          onLog(
            skipped > 0
              ? 'Список: в файле только удалённые пути — панель показывает локальный диск'
              : 'Список: в файле нет ни одного пути',
            'warning',
          );
          return;
        }
        const reasons: string[] = [];
        if (skipped > 0) reasons.push(`удалённых строк пропущено: ${formatNumber(skipped)}`);
        if (missing > 0) reasons.push(`исчезло с диска: ${formatNumber(missing)}`);
        searchRunIdRef.current = `list:${file}`;
        setSearch({
          requestId: `list:${file}`,
          root: currentPathRef.current,
          query: '',
          hits: local.map(hitFromListEntry),
          scanned: local.length,
          found: listed.length,
          running: false,
          listFile: file,
          note: reasons.length > 0 ? `Загружено из ${file}: ${reasons.join('; ')}.` : null,
        });
        setSearchSelection(clearSearchSelection());
        onLog(`Список загружен: ${file} (${formatNumber(local.length)})`, 'success');
      } catch (error) {
        onLog(`Список: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [onLog],
  );

  // Сравнение каталогов (TC 2.11) живо, только пока панель стоит на том же корне:
  // ответ считает относительные пути своего каталога, и на другой странице метка
  // означала бы различие несуществующей пары.
  const compareLive = compare && compare.data.root === currentPath ? compare : null;
  const compareVerdicts = useMemo(
    () => (compareLive ? verdictMap(compareLive.data) : NO_VERDICTS),
    [compareLive],
  );
  // «Скрыть одинаковые» — вид, а не событие: список пересобирается на каждый
  // рендер, поэтому режим переключается без нового токена.
  const compareHidden = useMemo(
    () => (compareLive?.hideSame ? hiddenSamePaths(compareLive.data) : NO_PATHS),
    [compareLive],
  );
  // TC 1.6 «Only selected files»: «This option hides all files which aren't currently
  // selected» (.sandbox/tc-help/only_selected.htm). Сокрытие — вид, а не событие, как
  // у «скрыть одинаковые»: список пересобирается на каждый рендер, поэтому и курсор,
  // и `aria-posinset`, и высота виртуализации считаются уже по фильтрованному списку.
  // Над списком находок режим молчит: `Enter`, `F4` и `Insert` берут строку из
  // `visibleEntries` по индексу курсора, и под фильтром этот индекс указывал бы на
  // отмеченную строку каталога вместо строки, которую пользователь видит.
  // Backend-скоуп «выделен весь каталог» сокрытие пропускает: отметка тогда живёт вне
  // загруженной страницы, и на второй странице скрылись бы все строки (#254).
  const selectedOnlyLive = !search && selectedOnly && !selectionScope;
  const shownEntries = compareHidden.size > 0
    ? entries.filter((entry) => !compareHidden.has(entry.path))
    : entries;
  const visibleEntries = selectedOnlyLive
    ? shownEntries.filter((entry) => selectedPaths.has(entry.path))
    : shownEntries;

  // Индекс курсора живёт в списке, а список страничный: чтобы фоновая сверка
  // вернула подсветку на тот же объект, путь под курсором запоминаем на каждом
  // рендере (#230). Каталог и имя того же объекта нужны журналу входов: на выходе
  // из папки `commitNavigation` читает зеркало до следующего рендера, поэтому там
  // оно ещё описывает каталог, который пользователь покидает (#246 (в)).
  useEffect(() => {
    const index = Math.min(cursor, Math.max(0, visibleEntries.length - 1));
    const entry = visibleEntries[index];
    cursorMirrorRef.current = {
      index,
      path: entry?.path ?? null,
      dir: currentPath,
      name: entry?.name ?? null,
    };
  });

  // TC 3.2 (#331): строка под курсором уходит в `App`, потому что док рисует сетка
  // приложения. Сравнение по пути и размеру, а не по объекту: список пересобирается на
  // каждом рендере, и без него док перечитывал бы тот же файл при каждом обновлении панели.
  const quickCursorEntry = quickViewEntryOf(visibleEntries, cursor, isRemotePath);
  const cursorReportRef = useRef<string>('');
  useEffect(() => {
    const key = quickCursorEntry === null
      ? ''
      : `${quickCursorEntry.path}\n${quickCursorEntry.size ?? ''}\n${quickCursorEntry.isDir ? 'dir' : 'file'}`;
    if (key === cursorReportRef.current) return;
    cursorReportRef.current = key;
    onCursorChange?.(side, quickCursorEntry);
  });

  // Крошки пути для breadcrumb-бара: пересчитываются только при смене каталога.
  const crumbs = useMemo(() => pathCrumbs(currentPath), [currentPath]);

  useEffect(() => {
    if (showHidden) return;
    setSelectedPaths((current) => {
      const next = new Set<string>();
      let changed = false;
      current.forEach((path) => {
        const entry = selectedEntryCacheRef.current.get(path);
        if (entry?.hidden) changed = true;
        else next.add(path);
      });
      return changed ? next : current;
    });
  }, [entries, showHidden]);

  useEffect(() => {
    // Возврат на вкладку приносит и скоуп выделения (TC 2.7): он был посчитан
    // для того же фильтра, поэтому этот сброс пропускаем.
    if (skipRestoreOnce('scope')) return;
    setSelectionScope(null);
  }, [query, showHidden]);

  useEffect(() => {
    // Возврат на вкладку уже загрузил свою страницу со своим фильтром и
    // сортировкой (TC 2.7): отложенная перечитка с нулевого смещения вернула бы
    // начало списка вместо сохранённой страницы.
    if (skipRestoreOnce('reload')) return;
    if (!viewSettingsReadyRef.current) {
      viewSettingsReadyRef.current = true;
      return;
    }
    if (!currentPathRef.current) return;
    const delay = query.trim() ? 180 : 0;
    const timer = window.setTimeout(() => {
      void loadDirectory(currentPathRef.current, undefined, { keepSelection: true, offset: 0 });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [loadDirectory, query, showHidden, sort]);

  const selectedSize = selectedEntries.reduce((total, entry) => total + (entry.size ?? 0), 0);

  // #254 (б): «выделить всё» относится к странице каталога, а не к показанному
  // списку. Под сокрытием `visibleEntries` — это уже отмеченные строки, и команда
  // не добавляла ни одного объекта, но объявляла весь каталог выделенным.
  const selectAll = useCallback(() => {
    if (loading) {
      onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
      return;
    }
    setSelectedPaths(new Set(entries.map((entry) => entry.path)));
    setSelectionScope({
      query: queryRef.current,
      showHidden: showHiddenRef.current,
      total: totalEntries,
    });
    if (totalEntries > entries.length) {
      onLog(
        `${panelName}: выделен весь каталог — ${formatCount(totalEntries)}; пути будут развёрнуты при операции`,
        'info',
      );
    }
  }, [entries, loading, onLog, panelName, totalEntries]);

  /// «Выделить всё» для списка результатов: строки виртуализированы, поэтому
  /// порядок берётся из всех найденных объектов, а не из нарисованных.
  const selectAllSearchRowsOfHits = useCallback(() => {
    if (!search) return;
    // `Ctrl`+`A` берёт видимую часть: под фильтр строки запроса попадают не все находки.
    setSearchSelection(selectAllSearchRows(searchVisiblePaths, searchSelection.anchor));
  }, [search, searchSelection.anchor, searchVisiblePaths]);

  /// Зеркало выделения для `App` — единый источник целей операций (правило 2 из
  /// docs/CONTEXT_MENU.md): меню и горячие клавиши передают только команду, а
  /// объекты берутся отсюда. Контекстное меню результата поиска подменяет зеркало
  /// найденным объектом, потому что тот лежит вне текущей страницы списка.
  const publishSelection = useCallback(
    (override?: FileEntry) => {
      onSelectionChange(
        side,
        override
          ? { path: currentPathRef.current, entries: [override], scope: undefined }
          : search
            // Пока открыты результаты, панель оперирует найденными объектами:
            // копирование, корзина и `Ctrl`+`M` берут пути отсюда (TC 2.4).
            ? { path: search.root, entries: searchSelectionEntries, scope: undefined }
            : { path: currentPath, entries: selectedEntries, scope: selectionScope ?? undefined },
      );
    },
    [
      currentPath,
      onSelectionChange,
      search,
      searchSelectionEntries,
      selectedEntries,
      selectionScope,
      side,
    ],
  );

  useEffect(() => {
    publishSelection();
  }, [currentPath, publishSelection]);

  /// Инверсия относится к загруженной странице каталога, а не к показанному списку
  /// (#254 (б)): под сокрытием каждая видимая строка уже отмечена, и инверсия по
  /// показанному обнулила бы выделение — скрытые неотмеченные строки не стали бы
  /// отмеченными. Объекты вне загруженной страницы (backend-скоуп «весь каталог»)
  /// сбрасываются: инвертировать их нельзя, пока пути не развёрнуты.
  /// `target: 'files'` — донорский `Shift+Num *`: каталоги остаются такими, какими
  /// их оставила предыдущая команда, иначе «противоположный состав» отнимал бы
  /// отметку у каталогов молча.
  const invertSelection = useCallback(
    (target: MarkTarget) => {
      if (loading) {
        onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
        return;
      }
      const next = new Set<string>();
      let added = 0;
      let removed = 0;
      let matched = 0;
      entries.forEach((item) => {
        const marked = selectedPaths.has(item.path);
        if (target === 'files' && item.isDir) {
          // Каталог под «только файлы» остаётся таким, каким его оставила
          // предыдущая команда, и в счётчик подходящих не входит.
          if (marked) next.add(item.path);
          return;
        }
        matched += 1;
        if (!marked) {
          next.add(item.path);
          added += 1;
        } else {
          removed += 1;
        }
      });
      const scopeDropped = selectionScope !== null;
      setSelectedPaths(next);
      setSelectionScope(null);
      const line = markTallyLog({
        subject: 'Инверсия',
        conditions: target === 'files' ? 'только файлы' : 'файлы и каталоги',
        mode: 'invert',
        added,
        removed,
        matched,
        total: entries.length,
        outside: Math.max(0, totalEntries - entries.length),
        scopeDropped,
      });
      onLog(`${panelName}: ${line.text}`, line.level);
    },
    [entries, loading, onLog, panelName, selectionScope, selectedPaths, totalEntries],
  );

  /// TC `F4`: правится файл под курсором, а не выделение — донор отметки для
  /// правки не учитывает. Каталог и удалённый путь получают подсказку, а не
  /// молчание: локального редактора каталога не существует, а SFTP-правка
  /// («скачать → изменить → загрузить») — отдельная строка плана WINSCP.
  const editUnderCursor = useCallback(() => {
    if (loading) {
      onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
      return;
    }
    const entry = visibleEntries[Math.min(cursor, Math.max(0, visibleEntries.length - 1))];
    if (!entry) {
      onLog(`${panelName}: правка — нужен файл под курсором`, 'warning');
      return;
    }
    if (entry.isDir) {
      onLog(`${panelName}: ${entry.name} — каталог, править нечего`, 'warning');
      return;
    }
    if (isRemotePath(entry.path)) {
      onLog(`${panelName}: ${entry.name} — удалённый файл, правка не реализована`, 'warning');
      return;
    }
    void openInEditor(entry.path, editorProgram)
      .then(() => {
        // TC 3.3, шаг 2 (#247 (а)): редактор живёт дольше запроса, и строка
        // панели остаётся снимком на момент листинга. Запоминаем показанные
        // размер и время и каталог — возврат в окно не должен трогать вид,
        // который пользователь успел сменить.
        pendingEditRef.current = {
          path: entry.path,
          name: entry.name,
          size: entry.size ?? null,
          modified: entry.modified ?? null,
          directory: currentPathRef.current,
        };
        onLog(`Правка: ${entry.name}`, 'success');
      })
      .catch((error: unknown) => {
        onLog(`Правка: ${error instanceof Error ? error.message : String(error)}`, 'error');
      });
  }, [cursor, editorProgram, loading, onLog, panelName, visibleEntries]);

  /// Чтение строки перебора: токен поднимается до запроса, поэтому поздний ответ
  /// старого файла не подменяет новый и не поднимает закрытое окно.
  const readPreviewTarget = useCallback((files: PreviewTarget[], index: number) => {
    const token = previewTokenRef.current + 1;
    previewTokenRef.current = token;
    setPreviewDialog({ files, index, view: { status: 'loading' } });
    void readPreviewBytes(files[index].path)
      .then((bytes) => {
        // Окно уже закрыто или открыто над другим файлом: идущее чтение иначе
        // вернуло бы закрытое окно и показало бы текст прежнего файла.
        if (previewTokenRef.current !== token) return;
        setPreviewDialog({ files, index, view: { status: 'ready', bytes } });
      })
      .catch((error: unknown) => {
        if (previewTokenRef.current !== token) return;
        setPreviewDialog({
          files,
          index,
          view: { status: 'error', message: error instanceof Error ? error.message : String(error) },
        });
      });
  }, []);

  /// «текст», «hex» и «HTML» включаются по одной: окно показывает одно тело, и две формы
  /// сразу спорили бы о том, что рисовать.
  const togglePreviewHex = useCallback(() => {
    setPreviewHex((current) => !current);
    setPreviewHtml(false);
  }, []);
  const togglePreviewHtml = useCallback(() => {
    setPreviewHtml((current) => !current);
    setPreviewHex(false);
  }, []);

  /// Переход по относительной ссылке показанного HTML (TC 3.1, #253 (д) шаг 1): у донора
  /// связанная открывается в том же окне («Relative links will open lister with the linked
  /// file»). Файл из списка перебора остаётся в списке — шаг `n`/`p` обязан идти по тому же
  /// каталогу; вне списка показывается один объект, выдумывать соседний список панель не вправе.
  const openPreviewLink = useCallback((path: string) => {
    const files = previewFilesOf(visibleEntries);
    const index = files.findIndex((file) => file.path === path);
    if (index >= 0) {
      readPreviewTarget(files, index);
      return;
    }
    readPreviewTarget([{ name: baseName(path), path, size: null }], 0);
  }, [readPreviewTarget, visibleEntries]);

  /// Внешняя ссылка из HTML-показа: адрес уходит системе, её ответ пишется в журнал и
  /// возвращается окну для плашки. Журнал нужен, что и у «Правка:»: браузер открывается вне
  /// окна, и без строки пользователь не увидел бы, что клик дошёл до системы. Отказ тоже
  /// пишется — и остаётся ошибкой, чтобы окно назвало его своим текстом со своим уровнем.
  const openPreviewUrl = useCallback((url: string) => {
    return openLink(url).then(
      (answer) => {
        onLog(`Ссылка: ${answer}`);
        return answer;
      },
      (error: unknown) => {
        onLog(`Ссылка: ${error instanceof Error ? error.message : String(error)}`, 'error');
        throw error;
      },
    );
  }, [onLog]);

  /// Догрузка при прокрутке (TC 3.1, #253 (б) шаг 2): окно просит следующее окно байт
  /// и копит тело, а не перечитывает файл заново. Окно само ничего не решает — план и
  /// накопление живут в `preview.ts`, поэтому потолок `PREVIEW_LOADED_LIMIT_BYTES`
  /// проверяется до запроса, а не после ответа.
  const loadMorePreview = useCallback(() => {
    if (!previewDialog) return;
    const view = previewDialog.view;
    // Сужение нужно типам: тело есть только у готового состояния, а отказ слой
    // формулирует сам (ниже) — двух решений об одном состоянии здесь нет.
    if (view.status !== 'ready') return;
    const target = previewDialog.files[previewDialog.index];
    // Слой отказывает сам — на загрузке, при идущем ответе, после обрыва, у конца
    // файла и у потолка окна: два решения об одном состоянии означали бы разнобой.
    const plan = previewMoreRequest(view, target.size);
    if (!plan) return;
    const token = previewTokenRef.current;
    setPreviewDialog({ ...previewDialog, view: { ...view, loadingMore: true } });
    void readPreviewBytes(target.path, plan.maxBytes, plan.offset)
      .then((chunk) => {
        if (previewTokenRef.current !== token) return;
        setPreviewDialog((current) => {
          if (!current || current.files[current.index]?.path !== target.path) return current;
          if (current.view.status !== 'ready') return current;
          return {
            ...current,
            view: {
              ...current.view,
              bytes: appendPreviewBytes(current.view.bytes, chunk),
              endReached: previewWindowReachedEnd(chunk.length, plan.maxBytes),
              loadingMore: false,
            },
          };
        });
      })
      .catch((error: unknown) => {
        if (previewTokenRef.current !== token) return;
        setPreviewDialog((current) => {
          if (!current || current.files[current.index]?.path !== target.path) return current;
          if (current.view.status !== 'ready') return current;
          // `endReached` не трогаем: «файл кончился» и «чтение оборвалось» — разные
          // плашки, и первая из них обязана оставаться правдой.
          return {
            ...current,
            view: { ...current.view, loadingMore: false, loadError: error instanceof Error ? error.message : String(error) },
          };
        });
      });
  }, [previewDialog]);

  /// TC `F3`: окно просмотрщика над файлом под курсором. Отметки и курсор не
  /// меняются — донор в Lister оставляет панель на той же строке. Каталог
  /// показывать нечем, а удалённый читается через SSH («скачать → показать») —
  /// это строка плана WINSCP, поэтому оба случая дают подсказку, а не молчание.
  const previewUnderCursor = useCallback(() => {
    if (loading) {
      onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
      return;
    }
    const entry = visibleEntries[Math.min(cursor, Math.max(0, visibleEntries.length - 1))];
    if (!entry) {
      onLog(`${panelName}: просмотр — нужен файл под курсором`, 'warning');
      return;
    }
    if (entry.isDir) {
      onLog(`${panelName}: ${entry.name} — каталог, показывать нечего`, 'warning');
      return;
    }
    if (isRemotePath(entry.path)) {
      onLog(`${panelName}: ${entry.name} — удалённый файл, просмотр не реализован`, 'warning');
      return;
    }
    // Строка под курсором заведомо попадает в перебор (она не каталог и не сеть),
    // поэтому позиция находится всегда.
    const files = previewFilesOf(visibleEntries);
    readPreviewTarget(files, files.findIndex((item) => item.path === entry.path));
  }, [cursor, loading, onLog, panelName, readPreviewTarget, visibleEntries]);

  /// Шаг перебора (`n`/`p`, `Alt+→`/`Alt+←`). Донор про край списка молчит
  /// («switch from one file to the next/previous using the keys n (next) and p
  /// (previous file)» — только про сам шаг), а неопределённое поведение ловим на
  /// этапе реализации: здесь шаг циклический, поэтому край виден, а не угадывается.
  /// Один файл в списке даёт подсказку — окно остаётся, и пользователь понимает,
  /// почему ничего не произошло.
  const stepPreview = useCallback(
    (delta: number) => {
      if (!previewDialog) return;
      const files = previewDialog.files;
      if (files.length < 2) {
        onLog(`${panelName}: в списке больше нет файлов для просмотра`, 'warning');
        return;
      }
      const next = (previewDialog.index + delta + files.length) % files.length;
      readPreviewTarget(files, next);
    },
    [onLog, panelName, previewDialog, readPreviewTarget],
  );

  /// TC «Re-read» (`F2`): перечитать тот же файл, не закрывая окно, чтобы увидеть
  /// правку из редактора. Панель при этом не перелистываем — вид остаётся тот же.
  const reloadPreview = useCallback(() => {
    if (!previewDialog) return;
    readPreviewTarget(previewDialog.files, previewDialog.index);
  }, [previewDialog, readPreviewTarget]);

  /// Закрытие снимает токен: идущее чтение иначе подняло бы окно обратно после
  /// `Esc` — пользователь нажал закрыть, а не открыл просмотр заново. Ручная
  /// кодировка, hex-форма и HTML-показ снимаются тем же шагом: новый просмотр начинается с
  /// автоопределения и текстового показа, как у донора при открытии файла.
  const closePreview = useCallback(() => {
    previewTokenRef.current += 1;
    setPreviewDialog(null);
    setPreviewMode('auto');
    setPreviewHex(false);
    setPreviewHtml(false);
  }, []);

  /// Возврат из редактора: сверка стоит одного `stat`, а не перечитки каталога.
  /// Страницу перезаписываем только когда файл реально изменился или исчез —
  /// иначе каждое переключение окна дёргало бы диск, а на сетевой шаре ещё и
  /// висяло бы панель. Курсор держим по пути, выделение — как при «Обновить».
  const checkEditedFile = useCallback(() => {
    const target = pendingEditRef.current;
    if (!target) return;
    pendingEditRef.current = null;
    void (async () => {
      let fresh: FileEntry | null;
      try {
        fresh = await refreshObject(target.path);
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : String(reason);
        onLog(`${panelName}: правка — сверка не удалась: ${message}`, 'warning');
        return;
      }
      // Демо-режим: список синтетический, диска под ним нет.
      if (!fresh) return;
      const gone = fresh.unavailable;
      const changed = gone || fresh.size !== target.size || fresh.modified !== target.modified;
      if (!changed) return;
      const outcome = `${target.name} ${gone ? 'исчез' : 'изменён'} после правки`;
      if (target.directory !== currentPathRef.current) {
        // Панель показывает другой вид: строку править негде, а при следующем
        // входе в каталог страница снимается заново, поэтому здесь только журнал.
        onLog(`${panelName}: ${outcome}`, 'info');
        return;
      }
      await loadDirectory(target.directory, undefined, {
        keepSelection: true,
        force: true,
        cursorPath: target.path,
      });
      onLog(`${panelName}: ${outcome} — строка обновлена`, 'info');
    })();
  }, [loadDirectory, onLog, panelName]);

  /// Окно получает `focus` (или становится видимым) после `Alt+Tab` из редактора:
  /// именно на этом событии панель узнаёт результат правки.
  useEffect(() => {
    const handleReturn = () => {
      if (document.visibilityState === 'hidden') return;
      checkEditedFile();
    };
    window.addEventListener('focus', handleReturn);
    document.addEventListener('visibilitychange', handleReturn);
    return () => {
      window.removeEventListener('focus', handleReturn);
      document.removeEventListener('visibilitychange', handleReturn);
    };
  }, [checkEditedFile]);

  /// «Выделить по расширению» (TC): к выделению добавляются все файлы страницы с
  /// тем же расширением, что у целевой строки. Каталог — отдельная группа, файлы
  /// без точки попадают в группу `extension === null`. Группа берётся из страницы
  /// каталога, а не из показанного списка (#254 (б)): под сокрытием иначе
  /// добавлялись только уже отмеченные строки, и команда молчала.
  /// `Alt+Num +` и `Alt+Num -` (донор «Select all with same extension»): расширение
  /// берётся у строки под курсором либо у переданной строки меню. `mode: 'remove'`
  /// снимает отметку только с тех же файлов — каталоги под расширение не подходят.
  const selectByExtension = useCallback(
    (targetPath: string | undefined, mode: 'add' | 'remove') => {
      if (loading) {
        onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
        return;
      }
      const source =
        visibleEntries.find((item) => item.path === targetPath) ??
        visibleEntries[Math.min(cursor, visibleEntries.length - 1)];
      // Строки под курсором нет — показ «только выделенные» при нулевой отметке
      // оставляет список пустым, а страницу каталога полной: без отказа клавиша
      // взяла бы расширение у ничегонеопределённого объекта и молча отметила бы все
      // файлы без точки. Прежнее `source?.extension ?? null` эту ветку не различало.
      if (!source) {
        onLog(`${panelName}: нет строки под курсором — расширение брать не откуда`, 'warning');
        return;
      }
      const extension = source.extension;
      const next = new Set(selectedPaths);
      let changed = 0;
      let matched = 0;
      entries.forEach((item) => {
        // Каталог под расширение не подходит: поля `extension` у строки каталога нет.
        if (item.isDir || item.extension !== extension) return;
        matched += 1;
        // Сторона у этой команды одна: режим выбран до обхода, поэтому второй счётчик
        // здесь был бы полем, которое ни одна строка журнала не печатает.
        if (mode === 'add' ? !next.has(item.path) : next.has(item.path)) {
          if (mode === 'add') next.add(item.path);
          else next.delete(item.path);
          changed += 1;
        }
      });
      const scopeDropped = selectionScope !== null;
      setSelectedPaths(next);
      setSelectionScope(null);
      const line = markTallyLog({
        subject: 'Расширение',
        conditions: extension ? `.${extension}` : 'файлы без точки',
        mode,
        changed,
        matched,
        total: entries.length,
        outside: Math.max(0, totalEntries - entries.length),
        scopeDropped,
      });
      onLog(`${panelName}: ${line.text}`, line.level);
    },
    [cursor, entries, loading, onLog, panelName, selectionScope, selectedPaths, totalEntries, visibleEntries],
  );

  /// Окно группы (TC 1.5, донорские `Num +` и `Num -`). На пустой странице окно не
  /// открывается: отметка по условиям не имеет наблюдаемого результата, а молчание
  /// пользователь прочёл бы как «группа отмечена». Во время загрузки страница ещё
  /// описывает прошлый каталог — тот же страж, что у инверсии и `Alt+Num +`.
  /// `target` — донорский `Shift`: он не меняет ни состав условий, ни порядок
  /// применения, а предзаполняет поле «Тип объекта» противоположным значением.
  const openMarkGroup = useCallback(
    (mode: MarkGroupMode, target: MarkTarget) => {
      if (loading) {
        onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
        return;
      }
      if (entries.length === 0) {
        onLog(`${panelName}: группа — каталог пуст`, 'warning');
        return;
      }
      setGroupDraft((current) => ({ ...current, kind: target === 'files' ? 'files' : 'any' }));
      setGroupDialog(mode);
    },
    [entries.length, loading, onLog, panelName],
  );

  const closeMarkGroup = useCallback(() => {
    setGroupDialog(null);
    // Клавиши списка должны вернуться к списку: без этого стрелки и `Num+` после
    // закрытия уходят `body`, и следующая комбинация молчит.
    listRef.current?.focus();
  }, []);

  /// Группа применяется к загруженной странице и снимает backend-скоуп: после
  /// отметки по условию сообщение «выделен весь каталог» значило бы, что условия
  /// прошли и объекты остальных страниц (#254 (б)).
  const applyMarkGroupDraft = useCallback(
    (mode: MarkGroupMode, filter: SearchFilter) => {
      const outcome = applyMarkGroup(entries, filter, mode, selectedPaths);
      const scopeDropped = selectionScope !== null;
      setSelectedPaths(outcome.paths);
      setSelectionScope(null);
      const line = markGroupLog(
        mode,
        filter,
        outcome,
        entries.length,
        Math.max(0, totalEntries - entries.length),
        scopeDropped,
      );
      onLog(`${panelName}: ${line.text}`, line.level);
      closeMarkGroup();
    },
    [closeMarkGroup, entries, onLog, panelName, selectionScope, selectedPaths, totalEntries],
  );

  /// Снимок отметки (TC 1.5, #348): живёт в панели, потому что какие пути отмечены
  /// и что лежит на загруженной странице знает только она. Автоматический снимок
  /// поднимает `App` перед файловой операцией, явный — пункт меню.
  const savedSelectionRef = useRef<SelectionSnapshot | null>(null);

  const saveSelection = useCallback(
    (source: SaveSource) => {
      const snapshot = captureSnapshot(currentPathRef.current, selectedPaths, selectionScope);
      const line = saveSnapshotLog(snapshot, source);
      if (line) onLog(`${panelName}: ${line.text}`, line.level);
      // Отказ явной команды прежний снимок не трогает: пустая отметка стёрла бы
      // набор, к которому пользователь мог вернуться.
      if (snapshot) savedSelectionRef.current = snapshot;
    },
    [onLog, panelName, selectionScope, selectedPaths],
  );

  /// «Восстановить выделение» (донорская `Num /`): пути берутся из снимка, но
  /// отметку получают только строки загруженной страницы — иначе `F5` унёс бы то,
  /// чего пользователь не видит.
  const restoreSelection = useCallback(() => {
    if (loading) {
      onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
      return;
    }
    const plan = planRestore(savedSelectionRef.current, {
      dir: currentPathRef.current,
      query: queryRef.current,
      showHidden: showHiddenRef.current,
      pagePaths: entries.map((entry) => entry.path),
    });
    const line = restoreLog(plan);
    onLog(`${panelName}: ${line.text}`, line.level);
    if (!plan.ok) return;
    setSelectedPaths(new Set(plan.paths));
    setSelectionScope(plan.scope);
  }, [entries, loading, onLog, panelName]);

  /// Файл набора путей (TC 1.5, #349). Окно открывается только на готовом списке:
  /// во время загрузки страница описывает прошлый каталог, и запись унесла бы в
  /// файл отметку того, чего пользователь уже не видит — тот же страж, что у
  /// возврата снимка. Пустая страница окну не отказ: записывать нечего, и это
  /// называется строкой журнала на самой команде.
  const openSelectionFile = useCallback(
    (mode: 'save' | 'load') => {
      if (loading) {
        onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
        return;
      }
      setSelectionFileDialog(mode);
    },
    [loading, onLog, panelName],
  );

  const closeSelectionFile = useCallback(() => {
    setSelectionFileDialog(null);
    // Клавиши списка должны вернуться к списку: без этого стрелки после закрытия
    // уходят `body`, и следующая команда молчит.
    listRef.current?.focus();
  }, []);

  /// И запись, и чтение идут через окно: у команды два входа (пункт меню и
  /// «Файл → Команды»), и отказ на пустом пути не должен различаться по источнику.
  /// Объявленная область «весь каталог» разворачивается перед записью — иначе файл
  /// описал бы страницу, а не отметку (тот же смысл, что у `publishSelection`).
  const applySelectionFile = useCallback(
    async (mode: 'save' | 'load', file: string) => {
      const target = selectionFileTarget(file);
      if (!target.ok) {
        const line = selectionFileTargetLog(mode, target.reason, file);
        onLog(`${panelName}: ${line.text}`, line.level);
        // Окно остаётся открытым: путь правится на месте, а закрытие выбросило бы
        // то, что пользователь только что набрал.
        return;
      }
      const pagePaths = entries.map((entry) => entry.path);
      if (mode === 'save') {
        let expanded: string[] | null = null;
        if (selectionScope) {
          try {
            const listed = await expandSelection(currentPathRef.current, selectionScope);
            expanded = listed.map((entry) => entry.path);
          } catch (error) {
            onLog(`${panelName}: ${selectionFailureLog('save', error).text}`, 'error');
            closeSelectionFile();
            return;
          }
        }
        const plan = planSelectionSave(
          target.path,
          selectionToSave(pagePaths, selectedPaths, expanded),
          selectionScope !== null,
        );
        if (plan.ok) {
          try {
            // Строка итога — после ответа команды: до него «сохранён» врал бы о
            // результате, как это делает запись списка сумм.
            await exportFileList(plan.file, plan.paths);
            const line = selectionSaveLog(plan);
            onLog(`${panelName}: ${line.text}`, line.level);
          } catch (error) {
            onLog(`${panelName}: ${selectionFailureLog('save', error).text}`, 'error');
          }
        } else {
          const line = selectionSaveLog(plan);
          onLog(`${panelName}: ${line.text}`, line.level);
        }
        closeSelectionFile();
        return;
      }
      try {
        const bytes = await readPreviewBytes(target.path, SELECTION_FILE_MAX_BYTES);
        const decoded = decodePreview(bytes);
        if (decoded.binary) {
          const line = selectionBinaryLog(target.path);
          onLog(`${panelName}: ${line.text}`, line.level);
          closeSelectionFile();
          return;
        }
        const plan = planSelectionLoad(
          // Ровное окно чтения значит, что тело могло упереться в потолок: у
          // обрезанного набора отметка описала бы его целиком.
          parseSelectionBody(decoded.text, { truncated: bytes.length >= SELECTION_FILE_MAX_BYTES }),
          {
            file: target.path,
            pagePaths,
            selected: selectedPaths,
            hadScope: selectionScope !== null,
          },
        );
        const line = selectionLoadLog(plan);
        onLog(`${panelName}: ${line.text}`, line.level);
        if (plan.ok) {
          setSelectedPaths(new Set(plan.paths));
          if (plan.droppedScope) setSelectionScope(null);
        }
      } catch (error) {
        onLog(`${panelName}: ${selectionFailureLog('load', error).text}`, 'error');
      }
      closeSelectionFile();
    },
    [closeSelectionFile, entries, onLog, panelName, selectedPaths, selectionScope],
  );

  /// Отметка «всё» по цифровой группе (`Ctrl+Shift+Num +`, `Ctrl+Num -`,
  /// `Ctrl+Shift+Num -`): в отличие от `Ctrl+A` область «весь каталог» не
  /// объявляется — команда относится к загруженной странице, и число строк вне
  /// неё называется отдельной фразой, а не молчит. Прежняя объявленная область
  /// снимается, и журнал говорит об этом: у отметки по условию нет состава «только
  /// файлы» на весь каталог, поэтому объекты остальных страниц остаются неотмеченными.
  const applyWholeMark = useCallback(
    (mode: 'add' | 'remove', target: MarkTarget) => {
      if (loading) {
        onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
        return;
      }
      const outcome = wholeMarkOutcome(entries, target, mode, selectedPaths);
      const scopeDropped = selectionScope !== null;
      setSelectedPaths(outcome.paths);
      setSelectionScope(null);
      const line = wholeMarkLog(
        mode,
        target,
        outcome,
        entries.length,
        Math.max(0, totalEntries - entries.length),
        scopeDropped,
      );
      onLog(`${panelName}: ${line.text}`, line.level);
    },
    [entries, loading, onLog, panelName, selectionScope, selectedPaths, totalEntries],
  );

  const applyNumpadAction = useCallback(
    (action: NumpadSelectionAction) => {
      switch (action.kind) {
        case 'group':
          openMarkGroup(action.mode, action.target);
          return;
        case 'all':
          selectAll();
          return;
        case 'whole':
          applyWholeMark(action.mode, action.target);
          return;
        case 'invert':
          invertSelection(action.target);
          return;
        case 'extension':
          selectByExtension(undefined, action.mode);
          return;
        case 'restore':
          restoreSelection();
          return;
      }
    },
    [applyWholeMark, invertSelection, openMarkGroup, restoreSelection, selectAll, selectByExtension],
  );

  /// Пресет фильтра (TC 1.4): маска ложится в поле фильтра, перезагрузку списка
  /// делает эффект `query`. «Все файлы» — пустая маска, то есть снятие фильтра.
  const applyFilterPreset = useCallback(
    (preset: FilterPreset) => {
      if (loading) {
        onLog(`${panelName}: дождитесь завершения загрузки каталога`, 'warning');
        return;
      }
      setQuery(preset.mask);
      onLog(`${panelName}: фильтр — ${preset.mask || 'снят'}`, 'info');
    },
    [loading, onLog, panelName],
  );

  useEffect(() => {
    const command = selectionCommand;
    if (!command || command.side !== side || command.token === appliedCommandRef.current) return;
    appliedCommandRef.current = command.token;
    // Открытый список результатов — активный список панели, поэтому команды
    // тулбара относятся к нему, а не к спрятанному содержимому каталога.
    if (command.kind === 'all') {
      if (search) selectAllSearchRowsOfHits();
      else selectAll();
    } else if (search) {
      setSearchSelection(clearSearchSelection());
    } else {
      setSelectedPaths(new Set());
      setSelectionScope(null);
    }
  }, [selectAll, selectAllSearchRowsOfHits, search, selectionCommand, side]);

  const cursorIndex = Math.min(cursor, Math.max(visibleEntries.length - 1, 0));
  const cursorEntry = visibleEntries[cursorIndex];
  // Сколько имён начинаются с набранного префикса — для строки состояния поиска.
  const quickMatches = quickSearch
    ? visibleEntries.filter((item) => item.name.toLowerCase().startsWith(quickSearch.toLowerCase())).length
    : 0;
  const pageCount = Math.max(1, Math.ceil(totalEntries / pageLimit));
  const currentPage = Math.floor(pageOffset / pageLimit) + 1;
  const hasPreviousPage = pageOffset > 0;
  const hasNextPage = pageOffset + entries.length < totalEntries;

  /// Переход по страницам того же каталога. `cursor` — строка, на которую
  /// переносим выделение после загрузки; `Number.MAX_SAFE_INTEGER` в вызовах
  /// означает «самая последняя строка страницы»: длину нового ответа мы ещё не
  /// знаем, а `applyDirectoryPage` обрезает курсор до фактического конца списка.
  const goToPage = (offset: number, cursor?: number) => {
    if (!currentPathRef.current) return;
    pendingCursorRef.current = cursor ?? null;
    void loadDirectory(currentPathRef.current, undefined, {
      keepSelection: true,
      offset: Math.max(0, Math.min(offset, Math.max(0, totalEntries - 1))),
    });
  };

  useEffect(() => {
    if (skipRestoreOnce('cursor', currentPath)) return;
    setCursor(0);
    anchorRef.current = 0;
  }, [currentPath, query, sort]);

  useEffect(() => {
    if (!cursorEntry) return;
    const list = listRef.current;
    if (list) {
      const rowTop = 4 + (parentPath ? ROW_HEIGHT : 0) + cursorIndex * ROW_HEIGHT;
      const rowBottom = rowTop + ROW_HEIGHT;
      if (rowTop < list.scrollTop) list.scrollTop = Math.max(0, rowTop - 4);
      else if (rowBottom > list.scrollTop + list.clientHeight) {
        list.scrollTop = rowBottom - list.clientHeight + 4;
      }
    }
    rowRefs.current.get(cursorEntry.path)?.scrollIntoView({ block: 'nearest' });
  }, [cursorEntry, cursorIndex, parentPath]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => setViewportHeight(list.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  const scrollRowIntoView = (index: number) => {
    const list = listRef.current;
    if (!list) return;
    const rowTop = 4 + (parentPath ? ROW_HEIGHT : 0) + index * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    if (rowTop < list.scrollTop) list.scrollTop = Math.max(0, rowTop - 4);
    else if (rowBottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = rowBottom - list.clientHeight + 4;
    }
  };

  const moveCursor = (nextIndex: number, extend: boolean) => {
    if (visibleEntries.length === 0) return;
    setSelectionScope(null);
    const index = Math.max(0, Math.min(visibleEntries.length - 1, nextIndex));
    setCursor(index);
    const entry = visibleEntries[index];
    if (!entry) return;
    scrollRowIntoView(index);
    if (extend) {
      const from = Math.min(anchorRef.current, index, visibleEntries.length - 1);
      const to = Math.max(anchorRef.current, index);
      setSelectedPaths(new Set(visibleEntries.slice(from, to + 1).map((item) => item.path)));
    } else if (selectedOnlyLive) {
      // TC 1.6: в режиме «только выделенные» обычный сброс отметок на курсорную
      // строку спрятал бы весь список под ногами — стрелки двигают курсор, а
      // набранное выделение остаётся (у донора курсор и отметка разведены).
      anchorRef.current = index;
    } else {
      anchorRef.current = index;
      setSelectedPaths(new Set([entry.path]));
    }
  };

  /// Курсор без смены выделения: `moveCursor` без `extend` сбрасывает отметки на
  /// один объект, а Insert (TC) обязан набирать выделение, спускаясь по строкам.
  const moveCursorKeepingSelection = (nextIndex: number) => {
    if (visibleEntries.length === 0) return;
    const index = Math.max(0, Math.min(visibleEntries.length - 1, nextIndex));
    setCursor(index);
    anchorRef.current = index;
    scrollRowIntoView(index);
  };

  /// «К следующему отличию» (TC 2.11): обход загруженной страницы. Курсор ставим
  /// без смены выделения — отметки различий должны остаться на месте.
  const jumpToDifference = (forward: boolean) => {
    if (!compareLive || visibleEntries.length === 0) return;
    const index = nextDifferenceIndex(
      visibleEntries.map((entry) => entry.path),
      compareVerdicts,
      cursorIndex,
      forward,
    );
    if (index === null) {
      onLog(`${panelName}: на загруженной странице отличий больше нет`, 'info');
      return;
    }
    moveCursorKeepingSelection(index);
  };

  /// Снимок уходящей вкладки (TC 2.7): что запоминается — решает слой
  /// `lib/tabView`, здесь только живые значения панели.
  const stashActiveView = (): TabView | null => {
    const id = activeTabIdRef.current;
    if (!id) return null;
    const live: LivePanelView = {
      sort,
      columnSet,
      query,
      selection: selectedPaths,
      selectionScope,
      cursorIndex: cursor,
      entries: visibleEntries.map((entry) => entry.path),
      offset: pageOffset,
    };
    const view = captureTabView(live);
    tabViewsRef.current.set(id, view);
    return view;
  };

  /// Вход во вкладку: применяем её сохранённый вид и грузим её страницу. У
  /// вкладки без записи состояние начинается с настроек панели, но без чужого
  /// выделения, курсора и страницы. Запись вкладается в реестр до вызова — там
  /// единственный источник правды.
  const enterTab = (tab: PanelTab) => {
    setRenamingTabId('');
    const saved = tabViewsRef.current.get(tab.id) ?? null;
    const nextSort = saved?.sort ?? sort;
    const nextQuery = saved?.query ?? '';
    const nextOffset = saved?.offset ?? 0;
    const nextSelection = new Set(saved ? saved.selection : []);
    // Эффекты сброса читают refs на этом же рендере, поэтому обновляем их до
    // загрузки: `loadDirectory` строит запрос именно по ним.
    sortRef.current = nextSort;
    queryRef.current = nextQuery;
    pageOffsetRef.current = nextOffset;
    selectedPathsRef.current = nextSelection;
    // Стражи нужны только когда возвращать есть что: у вкладки без записи
    // курсор, скоуп и страница должны встать в начало, а не остаться чужими.
    restoreGuardsRef.current = saved ? new Set(['scope', 'reload', 'cursor']) : new Set();
    restorePendingRef.current = saved
      ? { tabId: tab.id, path: tab.path, query: nextQuery, sort: nextSort }
      : null;
    setSort(nextSort);
    setColumnSet(saved?.columnSet ?? columnSet);
    setQuery(nextQuery);
    setSelectedPaths(nextSelection);
    setSelectionScope(saved?.selectionScope ?? null);
    activeTabIdRef.current = tab.id;
    setActiveTabId(tab.id);
    refreshNavigationAvailability(tab.id);
    void loadDirectory(tab.path, tab.id, {
      navigation: 'none',
      keepSelection: true,
      offset: nextOffset,
      cursorPath: saved?.cursorPath ?? null,
    });
  };

  /// Возврат мягко закреплённой вкладки на сохранённый каталог (TC 2.7, #332 (в)).
  /// Снимок вкладки снимается вместе с путём: курсор и выделение относятся к
  /// каталогу, из которого вкладка ушла, а оставшись живыми они перенеслись бы в
  /// другой список — выделение невидимых путей превратило бы `F5` в копию того, что
  /// пользователь не видит.
  const revertLockedTab = (tab: PanelTab): PanelTab => {
    const root = tab.lockRoot;
    if (root === undefined || tab.path === root) return tab;
    const reverted: PanelTab = { ...tab, path: root };
    // Метка пересчитывается по свежему списку: здесь вкладка уже могла лишиться
    // соседней, и авто-имя «projects» обязано учесть то, что осталось в полосе.
    setTabs((current) =>
      current.map((item) =>
        item.id === tab.id
          ? { ...item, path: root, label: uniqueTabLabel(root, current, item.id, homeRef.current) }
          : item,
      ),
    );
    tabViewsRef.current.delete(tab.id);
    onLog(`${panelName}: вкладка ${shownTabLabel(reverted)} вернулась на закреплённый каталог ${root}`);
    return reverted;
  };

  const activateTab = (tab: PanelTab) => {
    stashActiveView();
    // Клик по уже активной вкладке — ручной вектор донора: «you have to click on the
    // already active tab or the "\" button, or press Ctrl+\ to return to the locked
    // directory» (`.sandbox/tc-help/dlg_configfoldertabs.htm`). Он действует при любой
    // настройке: смена вкладки тут ни при чём, пользователь вернулся сам.
    // Собственно смена вкладки возвращается только со включённой опцией.
    const manual = tab.id === activeTabId;
    enterTab(manual || tabLockReturnOnSwitch ? revertLockedTab(tab) : tab);
  };

  /// Ручной возврат активной вкладки (TC 2.7, #332 (в) шаг 3): кнопка `\` в полосе
  /// вкладок и `Ctrl+\`. Работает при любой настройке — донор перечисляет его как
  /// способ вернуться именно тогда, когда автоматический возврат снят. Отказ назван
  /// в журнале: на вкладке без сохранённого каталога клавиша иначе молчала бы, а её
  /// нажимают, чтобы перейти к другому списку.
  const revertActiveTabLock = () => {
    const tab = tabs.find((item) => item.id === activeTabId);
    if (!tab || tab.lockRoot === undefined || tab.path === tab.lockRoot) {
      onLog(`${panelName}: возврат не выполнен — активная вкладка не закреплена с сохранением каталога`, 'warning');
      return;
    }
    enterTab(revertLockedTab(tab));
  };

  /// Вкладка по любому пути: `addTab` открывает текущий каталог, контекстное
  /// меню вкладки — каталог той вкладки, по которой пришёл правый клик.
  const addTabAt = (path: string) => {
    if (!path) return;
    const id = createId();
    const tab: PanelTab = {
      id,
      path,
      label: uniqueTabLabel(path, tabs, id, homeRef.current),
    };
    // Донорский `Ctrl+T` наследует вид панели, но не выделение: новая вкладка —
    // это чистый список в том же каталоге.
    const inherited = freshTabView(stashActiveView() ?? defaultTabView(sort, columnSet));
    setTabs((current) => [...current, tab]);
    tabViewsRef.current.set(id, inherited);
    enterTab(tab);
    onLog(`${panelName}: открыта новая вкладка`);
  };

  const addTab = () => addTabAt(currentPath);

  // См. `tabsRef`: обходной вход закреплённой вкладки запускается из
  // `loadDirectory` и обязан видеть свежий список, а не замыкание первого рендера.
  addTabAtRef.current = addTabAt;

  /// Показываемое имя: своё слово пользователя важнее авто-метки, а авто-метка
  /// бывает именем каталога или полным путём — переключатель в окне `Ctrl+Shift+A`.
  const shownTabLabel = (tab: PanelTab) => tab.custom ?? (showTabPaths ? tab.path : tab.label);
  /// Атрибуты цвета вкладки (WINSCP 1.6): пустой набор, когда цвета нет, — тогда класс
  /// `border-x border-t` остаётся на штатной обводке. `data-tab-color` читают проверки, `style`
  /// даёт оформление; две вкладки одного подключения окрашены одинаково, потому что цвет держится
  /// на сеанс, а не на вкладку.
  const tabColorAttrs = (path: string) => {
    const color = sessionColorOf(sessionColors ?? {}, path);
    if (!color) return {};
    return { 'data-tab-color': color.id, style: { borderTopColor: color.hex } };
  };
  /// Подсказка вкладки: имя, путь и название цвета словом. Различие по одному тону недоступно ни
  /// проверке, ни пользователю с дефицитом цвета, поэтому цвет назван. Без имени и цвета
  /// подсказки нет — как и раньше.
  const tabHint = (tab: PanelTab) => {
    const color = sessionColorOf(sessionColors ?? {}, tab.path);
    if (!tab.custom && !color) return undefined;
    const base = tab.custom ? `${tab.custom} — ${tab.path}` : tab.path;
    return color ? `${base} · цвет вкладки: ${color.label}` : base;
  };

  /// Закрепление вкладки (TC 2.7, #229 (а) и #332 (в)): пункт меню вкладки и
  /// `Ctrl+Shift+L`. Закрепляем ту вкладку, по которой пришёл клик, а не активную:
  /// правый клик по соседней вкладке иначе закреплял бы чужую.
  ///
  /// Режим `keep` — донорское «Lock this tab: You cannot change dirs on locked
  /// tabs», вход уходит в новую вкладку. Режим `revert` — «Locked, but directory
  /// changes allowed»: вкладка принимает другой каталог, а сохранённый путь
  /// возвращается при входе в неё и по клику на активной. Выбор режима — одно
  /// переключение: повторный вызов того же режима снимает замок, другой режим
  /// заменяет его, поэтому у вкладки не бывает двух состояний сразу.
  const toggleTabLock = (tabId?: string, mode: 'keep' | 'revert' = 'keep') => {
    const target = tabs.find((tab) => tab.id === (tabId ?? activeTabId));
    if (!target) return;
    const modeNow = target.locked === true ? (target.lockRoot !== undefined ? 'revert' : 'keep') : null;
    const next = modeNow === mode ? null : mode;
    setTabs((rows) =>
      rows.map((tab) =>
        tab.id === target.id
          ? {
              ...tab,
              locked: next !== null,
              lockRoot: next === 'revert' ? tab.path : undefined,
            }
          : tab,
      ),
    );
    const label = shownTabLabel(target);
    const message =
      next === null
        ? 'откреплена'
        : next === 'revert'
          ? `закреплена с возвратом каталога — сохранён ${target.path}`
          : 'закреплена — держит каталог';
    onLog(`${panelName}: вкладка ${label} ${message}`);
  };

  const startTabRename = (tabId: string) => {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab) return;
    setRenameDraft(shownTabLabel(tab));
    setRenamingTabId(tabId);
  };

  /// Пустое значение — возврат к авто-метке: донор так же снимает своё имя,
  /// если оставить поле пустым, а не рисует вкладку без заголовка.
  const commitTabRename = () => {
    const tabId = renamingTabId;
    setRenamingTabId('');
    if (!tabId) return;
    const value = renameDraft.trim();
    setTabs((current) =>
      current.map((tab) => (tab.id === tabId ? { ...tab, custom: value || undefined } : tab)),
    );
  };

  /// Закреплённая вкладка не закрывается — донор определяет её именно так: «Locked tabs
  /// (these are tabs which cannot be deleted)» (`.sandbox/tc-help/dlg_configfoldertabs.htm`).
  /// Отказ назван в журнале, а не молчит: крестик и пункт меню отключены, но команда
  /// приходит и из них, и из любого места вызова.
  const closeTab = (tabId: string) => {
    if (tabs.length === 1) return;
    const target = tabs.find((tab) => tab.id === tabId);
    if (!target) return;
    if (target.locked) {
      onLog(`${panelName}: вкладка ${shownTabLabel(target)} закреплена — закрытие снято`, 'warning');
      return;
    }
    tabCachesRef.current.delete(tabId);
    tabSessionsRef.current.delete(tabId);
    navigationHistoryRef.current.delete(tabId);
    tabViewsRef.current.delete(tabId);
    const index = tabs.findIndex((tab) => tab.id === tabId);
    const nextTabs = tabs.filter((tab) => tab.id !== tabId);
    setTabs(nextTabs);
    if (activeTabId === tabId) {
      const nextTab = nextTabs[Math.min(index, nextTabs.length - 1)];
      // `enterTab`, а не `activateTab`: активная вкладка умирает, и её живое
      // состояние некуда сохранять — снимок вернул бы в реестр удалённый id.
      // Возврат мягкого замка остаётся: переход на соседнюю вкладку — это смена
      // вкладки, а не перезаход в ту же. Снятая опция его отключает на том же
      // основании, что и обычный переход: преемник держит свой путь.
      enterTab(tabLockReturnOnSwitch ? revertLockedTab(nextTab) : nextTab);
    }
  };

  /// «Закрыть другие» из контекстного меню вкладки: одна замена списка, иначе на
  /// каждую закрытую вкладку пришлась бы перечитка каталога. Закреплённые (TC 2.7,
  /// #229 (а)) остаются в полосе: команда убирает мешающее, а не то, что пользователь
  /// просил держать.
  const closeOtherTabs = (tabId: string) => {
    const keep = tabs.find((tab) => tab.id === tabId);
    if (!keep || tabs.length === 1) return;
    const survivors = tabs.filter((tab) => tab.id === tabId || tab.locked === true);
    tabs.forEach((tab) => {
      if (survivors.includes(tab)) return;
      tabCachesRef.current.delete(tab.id);
      tabSessionsRef.current.delete(tab.id);
      navigationHistoryRef.current.delete(tab.id);
      tabViewsRef.current.delete(tab.id);
    });
    setTabs(survivors);
    enterTab(keep);
    const closed = tabs.length - survivors.length;
    if (closed === 0) onLog(`${panelName}: остальные вкладки закреплены — не закрыто ничего`, 'warning');
    else onLog(`${panelName}: закрыто вкладок: ${closed}${survivors.length > 1 ? `, закреплённые остались: ${survivors.length - 1}` : ''}`);
  };
  /// Дубликаты пути в полосе вкладок — донорский «Close Duplicate Tabs» (TC 2.7, #229).
  /// Сравнение по пути, а не по заголовку: переименованная вкладка того же
  /// каталога остаётся дубликатом. Регистр не приводим — вкладки создаёт сама
  /// панель (`addTabAt`, история, закладки), а для ssh `/Tmp` и `/tmp` разные.
  /// Закреплённая вкладка (TC 2.7, #229 (а)) дубликатом не становится: её держат
  /// именно за то, что она должна остаться, и закрывать её попутно нельзя.
  const doomedDuplicateTabs = () => {
    const seen = new Set<string>();
    const doomed: string[] = [];
    for (const tab of tabs) {
      if (tab.locked) {
        seen.add(tab.path);
        continue;
      }
      if (seen.has(tab.path)) doomed.push(tab.id);
      else seen.add(tab.path);
    }
    return doomed;
  };

  /// Одна замена списка, как в `closeOtherTabs`: на каждую снятую вкладку
  /// пришлась бы перечитка каталога. Если активной была именно копия, путь
  /// переходит к первому вхождению — оно всегда остаётся в списке.
  const closeDuplicateTabs = () => {
    const doomed = new Set(doomedDuplicateTabs());
    if (doomed.size === 0) {
      onLog(`${panelName}: дубликатов вкладок нет`);
      return;
    }
    const active = tabs.find((tab) => tab.id === activeTabId);
    const activeDoomedPath = active && doomed.has(active.id) ? active.path : '';
    const keepActive = activeDoomedPath
      ? tabs.find((tab) => !doomed.has(tab.id) && tab.path === activeDoomedPath)
      : undefined;
    tabs.forEach((tab) => {
      if (!doomed.has(tab.id)) return;
      tabCachesRef.current.delete(tab.id);
      tabSessionsRef.current.delete(tab.id);
      navigationHistoryRef.current.delete(tab.id);
      tabViewsRef.current.delete(tab.id);
    });
    setTabs(tabs.filter((tab) => !doomed.has(tab.id)));
    if (keepActive) enterTab(keepActive);
    onLog(`${panelName}: закрыто дубликатов вкладок: ${doomed.size}`);
  };

  /// TC 2.7 «Save tabs to file»: набор вкладок — обычный текст, по каталогу на
  /// строку. Формат общий с `SAVELIST`, поэтому и команда та же: файл читается
  /// редактором, `Get-Content` и другой панелью без переноса между машинами.
  const saveTabSet = useCallback(
    async (file: string) => {
      const lines = tabSetLines(tabs);
      if (lines.length === 0) {
        onLog('Набор вкладок: сохранять нечего — панель без вкладок', 'warning');
        return;
      }
      try {
        const written = await exportFileList(file, lines);
        onLog(`Набор вкладок сохранён: ${file} (${formatNumber(written)})`, 'success');
      } catch (error) {
        onLog(`Набор вкладок: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [onLog, tabs],
  );

  /// TC 2.7 «Load tabs from file»: строки файла становятся набором панели. Это
  /// замена, а не добавление: старый набор снимается целиком вместе с кэшами,
  /// сессиями, историей и видами, иначе на новых вкладках воскрес бы чужой фильтр.
  const loadTabSet = useCallback(
    async (file: string) => {
      try {
        const lines = await importTabSet(file);
        const accepted = acceptTabSet(lines);
        if (accepted.paths.length === 0) {
          onLog(
            lines.length === 0
              ? `Набор вкладок: файл пуст (${file})`
              : `Набор вкладок: каталогов в файле нет (строк: ${formatNumber(lines.length)})`,
            'warning',
          );
          return;
        }
        // Снимок уходящей активной вкладки нужен только как источник сортировки и
        // колонок для новых вкладок: сам id всё равно снимается с реестра ниже.
        const base = stashActiveView() ?? defaultTabView(sort, columnSet);
        const next: PanelTab[] = [];
        for (const path of accepted.paths) {
          const id = createId();
          next.push({ id, path, label: uniqueTabLabel(path, next, id, homeRef.current) });
          tabViewsRef.current.set(id, freshTabView(base));
        }
        tabs.forEach((tab) => {
          tabCachesRef.current.delete(tab.id);
          tabSessionsRef.current.delete(tab.id);
          navigationHistoryRef.current.delete(tab.id);
          tabViewsRef.current.delete(tab.id);
        });
        setTabs(next);
        enterTab(next[0]);
        const notes: string[] = [];
        if (accepted.duplicates > 0) notes.push(`повторов: ${formatNumber(accepted.duplicates)}`);
        if (accepted.invalid > 0) notes.push(`отклонено строк: ${formatNumber(accepted.invalid)}`);
        onLog(
          `${panelName}: набор вкладок загружен: ${formatNumber(next.length)}` +
            (notes.length > 0 ? `, ${notes.join(', ')}` : ''),
        );
      } catch (error) {
        onLog(`Набор вкладок: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [columnSet, onLog, panelName, sort, tabs],
  );

  const goUp = useCallback(async () => {
    if (parentPath) await loadDirectory(parentPath);
    else if (currentPath) onLog(`${panelName}: уже открыт корневой каталог`);
  }, [currentPath, loadDirectory, onLog, panelName, parentPath]);

  /// Вход строки 3.6, шаг 2: `Shift+F1` и пункт меню переключают панель между
  /// сохранённым набором и штатным подробным. Без сохранённого набора переключать
  /// нечего: панель остаётся на своём и говорит, где набор задаётся.
  const toggleCustomColumns = useCallback(() => {
    if (columnKeys === null) {
      onLog(`${panelName}: своего набора колонок нет — задайте его в «Настройки» на странице «Колонки»`, 'warning');
      return;
    }
    setColumnSet((current) => (current === 'custom' ? DEFAULT_COLUMN_SET : 'custom'));
  }, [columnKeys, onLog, panelName]);

  const openEntry = (entry: FileEntry) => {
    if (entry.isDir) void loadDirectory(entry.path);
    else onOpenEntry(entry);
  };

  useEffect(() => {
    const command = panelCommand;
    if (!command || command.side !== side || command.token === appliedPanelCommandRef.current) return;
    // Вкладки рождаются асинхронно, и закреплённая SSH-панель может принять
    // `Ctrl+Shift+L` раньше первого списка. Команду не помечаем выполненной:
    // эффект вернётся к ней на рендере, где вкладка уже есть.
    if (command.kind === 'lock-tab' && tabs.length === 0) return;
    appliedPanelCommandRef.current = command.token;
    if (command.kind === 'up') {
      void goUp();
    } else if (command.kind === 'back' || command.kind === 'forward') {
      moveInHistory(command.kind);
    } else if (command.kind === 'refresh') {
      void loadDirectory(currentPathRef.current, undefined, { keepSelection: true, force: true });
    } else if (command.kind === 'search' || command.kind === 'filter') {
      if (command.kind === 'filter') setQuery('');
      const input = document.querySelector<HTMLInputElement>(`[data-search-input="${side}"]`);
      input?.focus();
      input?.select();
    } else if (command.kind === 'sort') {
      setSort((current) => {
        const key: DirectorySortKey = current.key === 'name' ? 'size' : current.key === 'size' ? 'modified' : 'name';
        return { key, direction: 'asc' };
      });
    } else if (command.kind === 'open' && command.path) {
      void loadDirectory(command.path);
    } else if (command.kind === 'tabs') {
      setTabsDialog(true);
    } else if (command.kind === 'lock-tab') {
      toggleTabLock();
    } else if (command.kind === 'tab-revert') {
      // `Ctrl+\` (TC 2.7, #332 (в) шаг 3): ручной возврат активной вкладки. Команда
      // идёт панели, а не разбирается в `App`: сохранённый путь знает только её список.
      revertActiveTabLock();
    } else if (command.kind === 'tree') {
      // Обход по SSH — отдельная работа (#205): по удалённому пути дерево не
      // открывается, иначе панель зависнет на рекурсии без статуса и отмены.
      if (isRemotePath(currentPathRef.current)) {
        onLog(`${panelName}: дерево каталогов доступно только для локальных каталогов`, 'warning');
      } else {
        const next = !treeOn;
        setTreeOn(next);
        onLog(`${panelName}: ${next ? 'дерево каталогов' : 'список файлов'}`, 'info');
      }
    } else if (command.kind === 'cmd-history') {
      // TC 3.7, #255 (а) шаг 2: `Alt+F8` из `App` доходит до активной панели —
      // окно знает её поле, а журнал команд держит `App`.
      setCmdDialog(true);
    } else if (command.kind === 'history-recent' || command.kind === 'history-frequent') {
      // TC 3.10: окно открывается на активном журнале вкладки. Удалённая панель
      // тоже участвует — список строится по уже показанным путям, обхода нет.
      openHistoryDialog(command.kind === 'history-recent' ? 'recent' : 'frequent');
    } else if (command.kind === 'edit') {
      editUnderCursor();
    } else if (command.kind === 'preview') {
      // TC 3.1 шаг 2: цель чтения — строка под курсором, её знает только панель.
      previewUnderCursor();
    } else if (command.kind === 'columns-custom') {
      toggleCustomColumns();
    } else if (command.kind === 'mark-group' || command.kind === 'unmark-group') {
      // TC 1.5: у пункта меню и у клавиши один вход в окно — иначе отказ на
      // загружаемом каталоге и строка журнала разошлись бы по источникам.
      openMarkGroup(command.kind === 'mark-group' ? 'add' : 'remove', 'all');
    } else if (command.kind === 'invert-selection') {
      // Тот же общий вход для `Num *` и пункта «Команды» → «Обратить выделение».
      invertSelection('all');
    } else if (command.kind === 'mark-by-extension') {
      selectByExtension(undefined, 'add');
    } else if (command.kind === 'save-selection') {
      saveSelection('menu');
    } else if (command.kind === 'auto-save-selection') {
      // Снимок перед файловой операцией: тот же вход, что у явной команды, но без
      // строки журнала — он поднимается на каждую `F5` и затопил бы журнал.
      saveSelection('auto');
    } else if (command.kind === 'restore-selection') {
      restoreSelection();
    } else if (command.kind === 'save-selection-file') {
      // #349: пункт меню и клавиша зовут одно открытие окна — иначе два входа
      // разошлись бы по отказу и по строке журнала.
      openSelectionFile('save');
    } else if (command.kind === 'load-selection-file') {
      openSelectionFile('load');
    } else if (command.kind === 'file-next' || command.kind === 'file-prev') {
      // TC 3.2, #331 (б): `n`/`p` быстрого просмотра двигают курсор списка так же,
      // как стрелки самой панели, — с той же прокруткой и тем же сбросом отметок на
      // строку курсора. Иначе шаг по списку из дока показывал бы другой объект, чем
      // покажут стрелки, и «следующий файл» зависел бы от того, где стоял фокус.
      moveCursor(command.kind === 'file-next' ? cursorIndex + 1 : cursorIndex - 1, false);
    }
  }, [cursorIndex, editUnderCursor, goUp, invertSelection, loadDirectory, moveCursor, moveInHistory, onLog, openHistoryDialog, openMarkGroup, openSelectionFile, panelName, previewUnderCursor, restoreSelection, revertActiveTabLock, saveSelection, selectByExtension, side, toggleCustomColumns, toggleTabLock, treeOn]);

  // Диалог «Расширенный поиск» открыт из `App`: панель применяет условия как их
  // задал пользователь, включая список каталогов.
  useEffect(() => {
    const command = searchCommand;
    if (!command || command.side !== side || command.token === appliedSearchCommandRef.current) return;
    appliedSearchCommandRef.current = command.token;
    runSearch(command.request);
  }, [runSearch, searchCommand, side]);

  // BACKLOG #223: задача изменила диск под корнями открытого обхода. Снимаем строки,
  // которых гарантированно нет на старом пути, и помечаем список неполным, если под
  // корнями могли появиться новые. Токен расходуем только на готовом списке: пакеты
  // идущего обхода приходят со свежего снимка диска, и правка по чужому контракту
  // удвоила бы строки — такая правка дождётся, пока обход не завершится.
  useEffect(() => {
    const command = searchPatch;
    const state = searchRef.current;
    if (!command || command.token === appliedSearchPatchRef.current) return;
    if (!state || state.running) return;
    // Новый обход поднят в этой же порции эффектов: правка легла бы на список,
    // который уже отменён, а токен скрыл бы потерю. Ждём готовности нового списка.
    if (searchRunIdRef.current !== state.requestId) return;
    appliedSearchPatchRef.current = command.token;
    const roots = state.request?.roots ?? [state.root];
    if (!patchAffectsList(command.patch, state.hits, roots)) return;
    const outcome = applyPatch(state.hits, command.patch, parseQuery(state.query));
    const walk = state.request !== undefined;
    setSearch((current) => (current?.requestId !== state.requestId
      ? current
      : {
          ...current,
          hits: outcome.hits,
          // Список по содержимому (TC 2.6): карта строк правится вместе со
          // строками, иначе переименованный файл остаётся без совпадений.
          ...(current.content ? { content: patchContentIndex(current.content, command.patch) } : {}),
          // Счётчик обязан описывать показанное, иначе «найдено 12» над десятью
          // строками читается как сбой фильтра.
          found: Math.max(0, current.found - outcome.dropped),
          // Плашка означает «перезапусти обход»: у списка, загруженного из файла,
          // обхода нет, поэтому строки правятся, а предложение — нет.
          stale: walk && (current.stale === true || command.patch.incomplete),
        }));
    const changes = [
      outcome.dropped > 0 ? `снято ${formatNumber(outcome.dropped)}` : '',
      outcome.renamed > 0 ? `переименовано ${formatNumber(outcome.renamed)}` : '',
    ].filter(Boolean).join(', ');
    if (changes) onLog(`${panelName}: список поиска уточнён после задачи — ${changes}`, 'info');
    if (walk && command.patch.incomplete) {
      onLog(`${panelName}: список поиска может быть неполным — перезапустите обход`, 'warning');
    }
  }, [onLog, panelName, search, searchPatch]);

  // TC 2.11: отметка различий. Берём строки ответа, а не видимые файлы: различия
  // считаются по всему каталогу, а на экране одна страница списка. Операция потом
  // работает с выделением как с обычным — вне страницы объекты наполняются метаданными
  // из строки сравнения, иначе `F5` перенёс бы только видимую часть различий.
  // Токен расходуем только на совпавшем каталоге: переход в нужный корень ставит
  // отметку, а повторный рендер её не сбрасывает и не множит строки журнала.
  useEffect(() => {
    // Отметки сравнения снимаем ровно те, что поставили сами: ручное выделение до
    // запуска `Shift`+`F2` и после него остаётся нетронутым.
    const dropMarks = () => {
      const marks = compareMarksRef.current;
      compareMarksRef.current = new Set();
      if (marks.size === 0) return;
      setSelectedPaths((current) => {
        const next = new Set<string>();
        current.forEach((path) => {
          if (!marks.has(path)) next.add(path);
        });
        return next.size === current.size ? current : next;
      });
    };
    if (!compare) {
      dropMarks();
      appliedCompareRef.current = 0;
      return;
    }
    if (compare.token === appliedCompareRef.current) return;
    if (compare.data.root !== currentPath) {
      onLog(
        `${panelName}: сравнение относится к «${compare.data.root}» — отметка встанет, когда этот каталог откроется`,
        'info',
      );
      return;
    }
    appliedCompareRef.current = compare.token;
    dropMarks();
    const marked = markedEntries(compare.data);
    compareMarksRef.current = new Set(marked.map((entry) => entry.path));
    marked.forEach((entry) => selectedEntryCacheRef.current.set(entry.path, entry));
    // Скоуп «выделен весь каталог» и отметка различий описывают разные наборы:
    // вместе они дали бы операции число объектов, которого нет ни в одном из них.
    setSelectionScope(null);
    setSelectedPaths((current) => {
      const next = new Set(current);
      marked.forEach((entry) => next.add(entry.path));
      return next;
    });
    onLog(`${panelName}: ${compareSummary(compare.data, compare.deep)}`, 'info');
    const missing = compare.data.counts.missingThere;
    if (missing > 0) {
      const shown = compare.data.missing.slice(0, 3).map((row) => row.name).join(', ');
      const rest = missing - Math.min(3, compare.data.missing.length);
      onLog(
        `${panelName}: здесь нет ${formatNumber(missing)}${shown ? `: ${shown}${rest > 0 ? `, и ещё ${formatNumber(rest)}` : ''}` : ''}`,
        'info',
      );
    }
  }, [compare, currentPath, onLog, panelName]);

  const selectEntry = (event: MouseEvent, entry: FileEntry) => {
    listRef.current?.focus();
    onActivate(side);
    setSelectionScope(null);
    const index = visibleEntries.findIndex((item) => item.path === entry.path);
    if (index >= 0) {
      setCursor(index);
      if (!event.shiftKey) anchorRef.current = index;
    }
    setSelectedPaths((current) => {
      const next = new Set(current);
      if (event.shiftKey && index >= 0) {
        const from = Math.min(anchorRef.current, index);
        const to = Math.max(anchorRef.current, index);
        const range = visibleEntries.slice(from, to + 1).map((item) => item.path);
        if (event.ctrlKey || event.metaKey) range.forEach((path) => next.add(path));
        else return new Set(range);
      } else if (event.ctrlKey || event.metaKey) {
        if (next.has(entry.path)) next.delete(entry.path);
        else next.add(entry.path);
      } else {
        next.clear();
        next.add(entry.path);
      }
      return next;
    });
  };

  const startEntryDrag = (event: DragEvent<HTMLDivElement>, entry: FileEntry) => {
    const dragged = selectedPaths.has(entry.path) ? selectedEntries : [entry];
    const payload: FileDragPayload = { sourceSide: side, entries: dragged };
    // Строка без отметки (снятая, различия) тянет только себя — скоуп отдаём
    // вместе с отметкой, а не вместо неё.
    if (selectionScope && selectedPaths.has(entry.path)) {
      payload.scope = { ...selectionScope, path: currentPath };
    }
    event.dataTransfer.setData(FILER_DRAG_MIME, JSON.stringify(payload));
    event.dataTransfer.setData('text/plain', dragged.map((item) => item.path).join('\n'));
    event.dataTransfer.effectAllowed = 'copyMove';
  };

  const startSearchHitDrag = (event: DragEvent<HTMLDivElement>, hit: SearchHit) => {
    // Тот же контракт, что у строк каталога: выделенная строка тянет всё выделение
    // находок, иначе — только себя (TC 2.4).
    const dragged = searchSelection.paths.includes(hit.path) && searchSelectionEntries.length > 1
      ? searchSelectionEntries
      : [hitAsEntry(hit)];
    const payload: FileDragPayload = { sourceSide: side, entries: dragged };
    event.dataTransfer.setData(FILER_DRAG_MIME, JSON.stringify(payload));
    event.dataTransfer.setData('text/plain', dragged.map((item) => item.path).join('\n'));
    event.dataTransfer.effectAllowed = 'copyMove';
  };

  const dropEntries = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragOver(false);
    const destination = currentPathRef.current;
    if (!destination || !onTransferEntries) return;
    if (search) {
      // Виден список находок, а не содержимое каталога: молча положить файлы в
      // скрытый каталог нельзя — приём только после закрытия списка.
      onLog('Перетаскивание: панель показывает результаты поиска, закройте список (Esc) и повторите', 'warning');
      return;
    }
    try {
      const payload: unknown = JSON.parse(event.dataTransfer.getData(FILER_DRAG_MIME));
      if (typeof payload !== 'object' || payload === null) return;
      const candidate = payload as { sourceSide?: unknown; entries?: unknown; scope?: unknown };
      if (candidate.sourceSide === side || !Array.isArray(candidate.entries)) return;
      const entries = candidate.entries.filter(isFileEntry);
      if (entries.length > 0) {
        onTransferEntries(entries, destination, event.shiftKey === true, readDragScope(candidate.scope));
      }
    } catch {
      // Чужой drag не содержит наш контракт и не должен запускать файловую операцию.
    }
  };

  const changeSort = (key: DirectorySortKey) => {
    setSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc',
    }));
  };

  /// Запуск строки панели (TC 3.7, шаг 1): оболочка ОС в каталоге этой панели,
  /// вывод и итог — в журнал, внутренний `cd` — переход панели.
  ///
  /// Почему ответ идёт в журнал, а не в отдельное окно: у донора вывод консольной
  /// команды показывается в её собственном окне, а здесь команда запускается без
  /// консоли, и пользователю нужно видеть хотя бы текст и код возврата. Окно
  /// вывода с прокруткой — #255.
  const runPanelCommand = async (raw: string) => {
    const line = raw.trim();
    const dir = currentPath;
    if (!line) {
      // Пустая строка у донора запускает объект под курсором: «otherwise, the
      // program under the cursor in the source window is started». Фокус при этом
      // остаётся в поле: страница клавишей ENTER возврат в список не описывает, а
      // называет его словами для других клавиш — «ESC … put cursor back in file
      // window» и «TAB Puts the cursor back to the source directory», противопоставляя
      // им «CTRL+Y Clears the command line, cursor stays in command line»
      // (`.sandbox/tc-help/cmdline.htm`). Значит, ENTER ведёт себя как Ctrl+Y: правит
      // положение дел в строке, но из строки не выгоняет.
      if (cursorEntry) openEntry(cursorEntry);
      return;
    }
    if (!dir) {
      onLog(`${panelName}: командная строка ждёт каталог панели`, 'warning');
      return;
    }
    if (remoteHost) {
      // Команду выполняет локальная оболочка, а путь `host:/tmp` она прочитала бы
      // как каталог с именем `host:` — отказ вместо списка из несуществующей папки.
      onLog(
        `${panelName}: командная строка работает с локальным каталогом — ${remoteHost} недоступен`,
        'warning',
      );
      return;
    }
    if (cmdRun) {
      // Вторая команда одновременно не запускается: у строки панели один живой
      // запуск, и снять нужно именно его — кнопкой или потолком ожидания в
      // `src-tauri/src/cmdline.rs`.
      onLog(
        `${panelName}: предыдущая команда ещё выполняется — снимите её кнопкой «Остановить» или подождите ${COMMAND_CEILING_SECONDS} с`,
        'warning',
      );
      return;
    }
    // Строка попадает в историю до ответа оболочки: отказ команды (нет такой
    // программы, неверный путь) пользователь ищет повтором — это тоже ввод,
    // а не только удачный запуск.
    onCommandHistory(line);
    // Поле очищается: набранное переехало в список, и держать его строкой ниже
    // означало бы искать ту же команду дважды — в поле и на первой стрелке.
    setCmdLine('');
    setCmdNavAt(null);
    const label = commandLabel(line);
    // Ключ готовится до обращения: команду можно остановить и пока бэкенд только
    // регистрирует процесс.
    const requestId = `cmd-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setCmdRun({ id: requestId, label });
    onLog(`${panelName}: команда «${label}» запускается в ${dir}`);
    try {
      const outcome = await runCommandLine(dir, line, requestId);
      // Тело остаётся панели до ответа: журнал его уже не держит целиком, а окно
      // обязано показать ровно то, что вернула оболочка, а не перечитывать поток.
      setCmdLast({ line, dir, outcome });
      for (const row of commandOutputLines(outcome)) onLog(`${panelName}: ${row}`);
      // Снятие — тоже отказ, а не тишина: кода у остановленной команды нет, и
      // без этой ветки журнал показал бы «остановлена пользователем» зелёным.
      const failed = outcome.cancelled || outcome.timedOut || (outcome.exit ?? 0) !== 0;
      onLog(
        `${panelName}: ${commandSummary(outcome, label)}`,
        failed ? 'warning' : 'success',
      );
      if (currentPathRef.current !== dir) {
        // Панель ушла на другой каталог, пока команда работала: входить в её
        // каталог или перечитывать прежний список уже некому.
        onLog(
          `${panelName}: панель уже в другом каталоге — результат команды не применяется`,
          'warning',
        );
        return;
      }
      if (outcome.directory) {
        // Внутренний `cd`: панель уходит туда же, куда уходит донорская.
        void loadDirectory(outcome.directory);
        return;
      }
      // Перечитка обязательна: `md`, `del` и `robocopy` меняют список, а без неё
      // панель показывала бы исчезнувшие файлы как настоящие.
      void loadDirectory(dir, undefined, { keepSelection: true, force: true });
    } catch (error) {
      onLog(`${panelName}: ${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      // Запуск закрыт: вместе с ним уходит и ключ, иначе кнопка осталась бы
      // висеть на уже завершившейся команде.
      setCmdRun(null);
    }
  };

  /// Снятие выполняющейся команды (TC 3.7, #255 (в)). Донор снимает Ctrl+C в своём
  /// окне консоли; здесь консольного окна нет, а `Ctrl+C` в строке означает
  /// «копировать», поэтому вход — кнопка.
  const cancelPanelCommand = (run: { id: string; label: string }) => {
    onLog(`${panelName}: команда «${run.label}» останавливается по запросу пользователя`);
    void cancelCommandLine(run.id)
      .then((found) => {
        // `false` — команда успела ответить между отрисовкой кнопки и нажатием.
        if (!found) {
          onLog(`${panelName}: команда «${run.label}» уже завершилась — снятие не потребовалось`, 'warning');
        }
      })
      .catch((error) => {
        // Отмена не дошла: без этого журнал показал бы виснетшую команду как
        // обычное ожидание потолка.
        onLog(
          `${panelName}: команда «${run.label}» не снята — ${error instanceof Error ? error.message : String(error)}`,
          'error',
        );
      });
  };

  /// Порядок для `datalist`: раскрывающийся список показывает начало, поэтому
  /// свежие команды идут первыми. Потолок держит слой истории (`cmdHistory.ts`),
  /// здесь только разворот. Метка «та же строка уже в поле» считается отдельно:
  /// она нужна подсказке, а не содержимому списка.
  const cmdRows = useMemo(() => [...cmdHistory].reverse(), [cmdHistory]);
  const cmdRecalled = cmdNavAt !== null && cmdHistory[cmdNavAt] === cmdLine;

  /// Выбор из окна истории: строка встаёт в поле, навигация стрелок — на её
  /// индекс, чтобы листать дальше от неё, а не с конца. Окно закрывается, фокус
  /// возвращается в поле: подставленное правят сразу, и Enter в списке под окном
  /// отреагировал бы как открытие файла.
  const applyHistoryLine = (line: string, at: number) => {
    setCmdDialog(false);
    setCmdLine(line);
    setCmdNavAt(at);
    document.querySelector<HTMLInputElement>(`[data-cmdline="${side}"]`)?.focus();
  };

  /// Строка под курсором окна обязана оставаться доступной стрелкам после
  /// Shift+Del: список укорачивается, и хронологический индекс смещается.
  const dropHistoryLine = (at: number) => {
    onCommandHistoryDrop(at);
    setCmdNavAt((current) => (current === null ? null : current > at ? current - 1 : current));
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Ctrl+Shift+A открывает окно списка вкладок, и оно не должно ещё и
    // выделять весь каталог: выделение остаётся за обычным Ctrl+A.
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      selectAll();
      return;
    }
    // Клавиши цифровой группы (TC 1.5, #350): донор называет именно её, а не
    // символ — `event.key` на той же клавише меняется от NumLock («+» и «Insert»),
    // поэтому разбор идёт по `event.code`. Вся таблица сочетаний живёт в слое
    // `numpadSelection.ts`: здесь только «гасим ли клавишу» и «какое действие».
    const numpad = numpadSelectionAction(event);
    if (numpad) {
      event.preventDefault();
      applyNumpadAction(numpad);
      return;
    }
    // TC 3.6, шаг 2: Shift+F1 — свой набор колонок, повтор возвращает подробный.
    if (isCustomColumnsKey(event)) {
      event.preventDefault();
      toggleCustomColumns();
      return;
    }
    // Наборы колонок (TC 1.9): Ctrl+F1 — краткий, Ctrl+F2 — подробный.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      const nextSet = columnSetForKey(event.key);
      if (nextSet) {
        event.preventDefault();
        setColumnSet(nextSet);
        return;
      }
      // Пресеты фильтра (TC 1.4): Ctrl+F10/F11/F12 кладут маску в поле фильтра.
      const preset = filterPresetForKey(event.key);
      if (preset) {
        event.preventDefault();
        applyFilterPreset(preset);
        return;
      }
    }
    const armQuickReset = () => {
      if (quickResetRef.current !== null) window.clearTimeout(quickResetRef.current);
      quickResetRef.current = window.setTimeout(() => setQuickSearch(''), 1200);
    };
    // Esc снимает незавершённый быстрый переход, не трогая остальные обработчики.
    if (event.key === 'Escape') {
      if (quickSearch) {
        setQuickSearch('');
        if (quickResetRef.current !== null) window.clearTimeout(quickResetRef.current);
        event.preventDefault();
      }
      return;
    }
    // Быстрый переход по буквам: печать букв/цифр без модификаторов перемещает
    // курсор к следующему имени, начинающемуся с набранного префикса. Совпадение
    // ищем от текущей позиции по кругу — так повторный набор того же символа
    // перебирает кандидатов, а не возвращается к началу.
    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      event.key.length === 1 &&
      /[\p{L}\p{N}]/u.test(event.key) &&
      visibleEntries.length > 0
    ) {
      const findPrefix = (prefix: string) => {
        for (let step = 0; step < visibleEntries.length; step += 1) {
          const index = (cursorIndex + step) % visibleEntries.length;
          if (visibleEntries[index]!.name.toLowerCase().startsWith(prefix)) return index;
        }
        return -1;
      };
      let term = (quickSearch + event.key).toLowerCase();
      let target = findPrefix(term);
      if (target === -1 && term.length > 1) {
        term = event.key.toLowerCase();
        target = findPrefix(term);
      }
      event.preventDefault();
      if (target !== -1) {
        moveCursor(target, false);
        setQuickSearch(term);
        armQuickReset();
      } else {
        setQuickSearch('');
      }
      return;
    }
    if (event.key === 'Backspace') {
      event.preventDefault();
      void goUp();
      return;
    }
    if (event.key === 'Enter') {
      if (!cursorEntry) return;
      event.preventDefault();
      openEntry(cursorEntry);
      return;
    }
    if (event.key === ' ') {
      if (!cursorEntry) return;
      event.preventDefault();
      setSelectionScope(null);
      setSelectedPaths((current) => {
        const next = new Set(current);
        if (next.has(cursorEntry.path)) next.delete(cursorEntry.path);
        else next.add(cursorEntry.path);
        return next;
      });
      return;
    }
    // Insert (TC): отмечает объект под курсором и спускает курсор на строку ниже —
    // так выделение набирают без мыши. Повторный Insert отметку снимает и остаётся
    // на строке: спуск после снятия уводил бы курсор от последнего отмеченного.
    if (event.key === 'Insert') {
      if (!cursorEntry) return;
      event.preventDefault();
      setSelectionScope(null);
      // Клик и стрелка оставляют в выделении ровно курсорную строку, поэтому по
      // одному `selectedPaths` «отмечено Insert» неотличимо от «курсор здесь».
      // Toggle по этому признаку на живом прогоне снимал отметку с кликнутого
      // файла вместо набора выделения — выделение схлопывалось до нуля (#209).
      const navigatedOnly = selectedPaths.size === 1 && selectedPaths.has(cursorEntry.path);
      const unmark = !navigatedOnly && selectedPaths.has(cursorEntry.path);
      setSelectedPaths((current) => {
        const next = new Set(current);
        if (unmark) next.delete(cursorEntry.path);
        else next.add(cursorEntry.path);
        return next;
      });
      if (!unmark) moveCursorKeepingSelection(cursorIndex + 1);
      return;
    }
    const page = Math.max(1, Math.floor((listRef.current?.clientHeight ?? 300) / ROW_HEIGHT) - 1);
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (cursorIndex === visibleEntries.length - 1 && hasNextPage && !loading && !event.shiftKey) {
          goToPage(pageOffset + pageLimit, 0);
        } else {
          moveCursor(cursorIndex + 1, event.shiftKey);
        }
        break;
      case 'ArrowUp':
        event.preventDefault();
        if (cursorIndex === 0 && hasPreviousPage && !loading && !event.shiftKey) {
          goToPage(pageOffset - pageLimit, Number.MAX_SAFE_INTEGER);
        } else {
          moveCursor(cursorIndex - 1, event.shiftKey);
        }
        break;
      case 'PageDown':
        event.preventDefault();
        if (cursorIndex + page >= visibleEntries.length && hasNextPage && !loading && !event.shiftKey) {
          goToPage(pageOffset + pageLimit, 0);
        } else {
          moveCursor(cursorIndex + page, event.shiftKey);
        }
        break;
      case 'PageUp':
        event.preventDefault();
        if (cursorIndex - page < 0 && hasPreviousPage && !loading && !event.shiftKey) {
          goToPage(pageOffset - pageLimit, Number.MAX_SAFE_INTEGER);
        } else {
          moveCursor(cursorIndex - page, event.shiftKey);
        }
        break;
      case 'Home':
        event.preventDefault();
        if (hasPreviousPage && !loading && !event.shiftKey) goToPage(0, 0);
        else moveCursor(0, event.shiftKey);
        break;
      case 'End':
        event.preventDefault();
        if (hasNextPage && !loading && !event.shiftKey) {
          goToPage((pageCount - 1) * pageLimit, Number.MAX_SAFE_INTEGER);
        } else {
          moveCursor(visibleEntries.length - 1, event.shiftKey);
        }
        break;
    }
  };

  // Виртуализация списка: в DOM живут только строки в зоне видимости, иначе
  // каталог на десятки тысяч файлов вешает WebView. 4px — верхний отступ
  // контейнера (py-1), плюс строка ROW_HEIGHT под «На уровень вверх», когда
  // она показана: без этой поправки строки списка считались бы со сдвигом.
  // Несколько строк за краями видимости рисуем с запасом (VIRTUAL_OVERSCAN),
  // чтобы при прокрутке не мигали пустые области.
  const virtualContentTop = 4 + (parentPath ? ROW_HEIGHT : 0);
  const virtualScrollTop = Math.max(0, scrollTop - virtualContentTop);
  const virtualStart = Math.max(
    0,
    Math.floor(virtualScrollTop / ROW_HEIGHT) - VIRTUAL_OVERSCAN,
  );
  const virtualEnd = Math.min(
    visibleEntries.length,
    Math.ceil((virtualScrollTop + viewportHeight) / ROW_HEIGHT) + VIRTUAL_OVERSCAN,
  );
  const renderedEntries = visibleEntries.slice(virtualStart, virtualEnd);

  // #254 (в): под фильтром позиция и размер обязаны описывать один и тот же набор —
  // тот, который экранный читатель реально листает. `pageOffset` и `totalEntries`
  // считают скрытые строки, поэтому их пара объявляла объекты, которых на экране нет:
  // «2 из 4» при двух показанных строках.
  const rowsHidden = visibleEntries.length < entries.length;
  const ariaSetSize = rowsHidden ? visibleEntries.length : totalEntries;
  const ariaShift = rowsHidden ? 0 : pageOffset;

  // ── Контекстное меню панели (Этап 106, docs/CONTEXT_MENU.md) ───────────────
  const [menu, setMenu] = useState<PanelMenu | null>(null);
  // Нужен обработчику действия: пункт выбирается другим событием, и к этому
  // моменту state ещё мог не обновиться, а цели меню обязаны быть теми же, для
  // каких список пунктов строился.
  const menuRef = useRef<PanelMenu | null>(null);
  const applyMenu = useCallback((next: PanelMenu | null) => {
    menuRef.current = next;
    setMenu(next);
  }, []);

  const closeMenu = useCallback(() => {
    // Правила 1 и 2: зеркало выделения, подменённое ради результата поиска,
    // возвращается и при закрытии без действия (Escape, клик мимо).
    if (menuRef.current?.context === 'search-hit') publishSelection();
    applyMenu(null);
  }, [applyMenu, publishSelection]);

  useEffect(() => {
    // Правило 4: навигация закрывает меню — его цели остались в другом каталоге,
    // и команда по устаревшему пути опаснее лишнего движения мыши.
    applyMenu(null);
  }, [applyMenu, currentPath]);

  /// Сужение выделения правым кликом (правило 1): если строка под курсором не
  /// входила в выделение, операцией становится она одна.
  const narrowSelection = (entry: FileEntry) => {
    const index = visibleEntries.findIndex((item) => item.path === entry.path);
    if (index >= 0) {
      setCursor(index);
      anchorRef.current = index;
    }
    setSelectionScope(null);
    setSelectedPaths(new Set([entry.path]));
  };

  /// Весь вывод последней команды в буфер обмена ОС (окно #255 (б)). Отдельная
  /// ветка, а не вызов копирования имён: здесь копируется тело целиком, включая
  /// строки, которые в журнал не влезли.
  const copyCommandOutput = async () => {
    if (!cmdLast) return;
    const rows = commandBodyRows(cmdLast.outcome);
    try {
      await navigator.clipboard.writeText(cmdLast.outcome.output);
      onLog(`${panelName}: в буфер обмена ОС скопирован вывод команды — ${formatNumber(rows.length)} строк`);
    } catch {
      onLog(`${panelName}: буфер обмена ОС недоступен`, 'error');
    }
  };

  /// Копирование выделения из hex-окна (TC 3.1, #253 (в) шаг 1): окно отдаёт готовую
  /// донорскую форму, панель пишет её в буфер обмена ОС и отвечает, удалось ли — окно
  /// обязано показать отказ, а не молча оставить прежнюю плашку. Тот же порядок, что с
  /// выводом команды (#255 (б)).
  const copyPreviewHex = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onLog(`${panelName}: в буфер обмена ОС скопировано выделение окна просмотра — ${formatNumber(text.length)} знаков`);
      return true;
    } catch {
      onLog(`${panelName}: буфер обмена ОС недоступен`, 'error');
      return false;
    }
  }, [panelName, onLog]);

  const copyPathsToOs = async (targets: MenuEntry[]) => {
    const paths = menuPaths(targets);
    try {
      await navigator.clipboard.writeText(paths.join('\n'));
      onLog(`${panelName}: в буфер обмена ОС скопировано ${formatNumber(paths.length)} пут${paths.length === 1 ? 'ь' : 'е'}`);
    } catch {
      onLog(`${panelName}: буфер обмена ОС недоступен`, 'error');
    }
  };

  /// Копирование имён (без каталога) — TC «Copy filenames»: в буфер уходят
  /// последние сегменты путей, по одному на строку.
  const copyNamesToOs = async (targets: MenuEntry[]) => {
    const text = namesToClipboard(targets);
    const count = text ? text.split('\n').length : 0;
    try {
      await navigator.clipboard.writeText(text);
      onLog(`${panelName}: в буфер обмена ОС скопировано ${formatNumber(count)} имён`);
    } catch {
      onLog(`${panelName}: буфер обмена ОС недоступен`, 'error');
    }
  };

  /// Копирование содержимого колонок (TC 1.7): полные записи берём из кэша/видимого
  /// списка по пути цели, иначе колонки размера и даты были бы недоступны (`MenuEntry`
  /// несёт только путь). Порядок — как в меню (за целями), повторы убраны.
  const copyColumnsToOs = async (targets: MenuEntry[]) => {
    const rows: FileEntry[] = [];
    menuPaths(targets).forEach((path) => {
      const full = selectedEntryCacheRef.current.get(path) ?? visibleEntries.find((item) => item.path === path);
      if (full) rows.push(full);
    });
    if (rows.length === 0) {
      onLog(`${panelName}: нечего копировать — объект вне загруженной страницы`, 'warning');
      return;
    }
    try {
      await navigator.clipboard.writeText(columnsToClipboard(rows));
      onLog(`${panelName}: в буфер обмена ОС скопировано содержимое колонок — ${formatNumber(rows.length)} строк`);
    } catch {
      onLog(`${panelName}: буфер обмена ОС недоступен`, 'error');
    }
  };

  /// Стандартное меню Windows: список глаголов строит shell32, мы получаем лишь
  /// выполненный глагол. Частичный успех здесь норма — меню могло закрыть и без
  /// выбора, поэтому перечитываем каталог только после действия.
  const runShellMenu = async (targets: MenuEntry[]) => {
    const paths = menuPaths(targets);
    try {
      const outcome = await openShellContextMenu(paths);
      if (!outcome) return;
      const skipped = outcome.skipped > 0 ? `, пропущено вне каталога первого пути: ${formatNumber(outcome.skipped)}` : '';
      onLog(`${panelName}: оболочка выполнила «${outcome.verb}»${skipped}`);
      void loadDirectory(currentPathRef.current, undefined, { keepSelection: true, force: true });
    } catch (error) {
      onLog(`${panelName}: меню оболочки недоступно — ${String(error)}`, 'error');
    }
  };

  const runOpenWith = async (path: string) => {
    try {
      await openShellOpenWith(path);
    } catch (error) {
      onLog(`${panelName}: диалог выбора программы недоступен — ${String(error)}`, 'error');
    }
  };

  const openPanelMenu = (event: MouseEvent<HTMLElement>) => {
    const source = event.target instanceof HTMLElement ? event.target : null;
    if (!source) return;
    const tabNode = source.closest('[data-tab-id]');
    const hitNode = source.closest('[data-search-hit-path]');
    const rowNode = source.closest('[data-entry-path]');
    // Поля ввода и кнопки тулбара остаются без нашего меню: там правый клик
    // относится к тексту, а не к файлу. Меню показываем и для пустого списка.
    if (!tabNode && !hitNode && !rowNode && !source.closest('[data-panel-menu="list"]')) return;
    event.preventDefault();
    onActivate(side);
    const remote = isRemotePath(currentPathRef.current);
    let context: MenuContext;
    let targets: MenuEntry[] = [];
    let hitFile: FileEntry | undefined;
    let tabId: string | undefined;
    let isActiveTab = false;
    let tabLocked = false;
    let tabLockMode: 'keep' | 'revert' | null = null;
    let tabColorId: string | null = null;
    let localPanel = !remote;

    if (tabNode) {
      tabId = tabNode.getAttribute('data-tab-id') ?? '';
      const tab = tabs.find((item) => item.id === tabId);
      if (!tab) return;
      context = 'tab';
      targets = [{ path: tab.path, isDir: true }];
      isActiveTab = tab.id === activeTabId;
      tabLocked = tab.locked === true;
      // Режим замка (TC 2.7, #332 (в)): свободная вкладка остаётся без режима,
      // иначе пункт меню предложил бы «закрепить без смены каталога» там, где нужно
      // обычное «Закрепить вкладку». Мягкий замок отличается сохранённым корнем.
      tabLockMode = tab.locked !== true ? null : tab.lockRoot !== undefined ? 'revert' : 'keep';
      // Цвет читается по подписи подключения, а не по вкладке: две вкладки на одном хосте
      // окрашены одинаково — донор держит цвет на сеанс («If you like, you can associate color
      // with each session», https://winscp.net/eng/docs/task_connections#session_color).
      tabColorId = sessionColorOf(sessionColors ?? {}, tab.path)?.id ?? null;
      localPanel = !isRemotePath(tab.path);
    } else if (hitNode) {
      const path = hitNode.getAttribute('data-search-hit-path') ?? '';
      const hit = search?.hits.find((item) => item.path === path);
      if (!hit) return;
      context = 'search-hit';
      if (searchSelection.paths.includes(path) && searchSelectionEntries.length > 1) {
        // Клик по выделенной строке оставляет целями всё выделение: иначе
        // пакетная операция над десятью находками требует десять правых кликов.
        targets = menuEntries(searchSelectionEntries);
      } else {
        hitFile = hitAsEntry(hit);
        targets = menuEntries([hitFile]);
        setSearchSelection({ paths: [path], anchor: path });
      }
    } else if (rowNode) {
      const path = rowNode.getAttribute('data-entry-path') ?? '';
      const entry = entries.find((item) => item.path === path);
      if (!entry) return;
      if (selectedPaths.has(path) && selectedEntries.length > 0) {
        targets = menuEntries(selectedEntries);
      } else {
        targets = menuEntries([entry]);
        narrowSelection(entry);
      }
      context = resolveContext({
        onTab: false,
        onSearchHit: false,
        entries: targets,
        directory: currentPathRef.current,
        remote,
      });
    } else {
      context = 'list-empty';
      targets = currentPath ? [{ path: currentPath, isDir: true }] : [];
    }

    applyMenu({
      items: buildContextMenu({
        context,
        entries: targets,
        platform: currentPlatform(),
        localPanel,
        clipboardFilled,
        activeTab: isActiveTab,
        duplicateTabs: doomedDuplicateTabs().length,
        tabLocked,
        tabLockMode,
        tabColorId,
      }),
      x: event.clientX,
      y: event.clientY,
      context,
      targets,
      tabId,
    });
    // Цель поиска живёт вне страницы списка: пока меню открыто, операции App
    // должны видеть именно её.
    if (hitFile) publishSelection(hitFile);
  };

  const pickMenuItem = (action: string, trail: string[]) => {
    const current = menuRef.current;
    const targets = current?.targets ?? [];
    const tab = current?.tabId ? tabs.find((item) => item.id === current.tabId) : undefined;
    // Цвет принадлежит подключению, а запись о нём живёт в настройках `App`, поэтому панель только
    // отдаёт путь вкладки: подпись из него выводит общий слой. Действий палитры больше двух,
    // поэтому разбор по префиксу, а не ветки `switch`. Отказ и строка журнала — на стороне `App`.
    if (action.startsWith('tab.color.')) {
      if (!tab) return;
      const id = action.slice('tab.color.'.length);
      onSessionColor?.(tab.path, id === 'none' ? null : id);
      return;
    }
    switch (action) {
      case 'entry.copy-path':
        void copyPathsToOs(targets);
        break;
      case 'entry.copy-name':
        void copyNamesToOs(targets);
        break;
      case 'entry.copy-columns':
        void copyColumnsToOs(targets);
        break;
      case 'selection.invert':
        invertSelection('all');
        break;
      case 'selection.by-ext':
        selectByExtension(targets[0]?.path, 'add');
        break;
      // TC 1.5: пункты зовут то же открытие окна, что и клавиши цифровой группы,
      // поэтому отказ на загружаемом каталоге и строка журнала у них общие.
      case 'selection.mark-group':
        openMarkGroup('add', 'all');
        break;
      case 'selection.unmark-group':
        openMarkGroup('remove', 'all');
        break;
      // #349: пункт зовёт то же открытие окна, что и «Файл → Команды» (команда
      // приходит через `panelCommand`), — иначе два входа разошлись бы по отказу.
      case 'selection.save-file':
        openSelectionFile('save');
        break;
      case 'selection.load-file':
        openSelectionFile('load');
        break;
      case 'shell.os-menu':
        void runShellMenu(targets);
        break;
      case 'shell.open-with':
        if (targets[0]) void runOpenWith(targets[0].path);
        break;
      case 'panel.refresh':
        void loadDirectory(currentPathRef.current, undefined, { keepSelection: true, force: true });
        break;
      case 'panel.history-recent':
        openHistoryDialog('recent');
        break;
      case 'panel.history-frequent':
        openHistoryDialog('frequent');
        break;
      case 'panel.columns-custom':
        // Меню принадлежит этой панели, а активная может быть другой: набор
        // переключает та панель, у которой открыли пункт.
        toggleCustomColumns();
        break;
      case 'tab.refresh':
        if (tab) {
          if (tab.id === activeTabId) void loadDirectory(tab.path, tab.id, { keepSelection: true, force: true });
          else activateTab(tab);
        }
        break;
      case 'tab.new-here':
        if (tab) addTabAt(tab.path);
        break;
      case 'tab.lock':
        toggleTabLock(tab?.id);
        break;
      case 'tab.lock-revert':
        toggleTabLock(tab?.id, 'revert');
        break;
      case 'tab.rename':
        if (tab) startTabRename(tab.id);
        break;
      case 'tab.list':
        setTabsDialog(true);
        break;
      case 'tab.close':
        if (tab) closeTab(tab.id);
        break;
      case 'tab.close-others':
        if (tab) closeOtherTabs(tab.id);
        break;
      case 'tab.close-duplicates':
        closeDuplicateTabs();
        break;
      default: {
        // Пресеты фильтра (TC 1.4) живёт в панели: маска — состояние списка, а не
        // команда App. Действия меню собраны как `filter.preset:<id>`.
        const preset = filterPresetForAction(action);
        if (preset) {
          applyFilterPreset(preset);
          break;
        }
        // Остальные действия совпадают с командами строки меню: цели берутся из
        // зеркала выделения, пути через меню не передаются.
        onMenuAction?.(action, trail);
      }
    }
    if (current?.context === 'search-hit') publishSelection();
  };

  // Объявлен последним намеренно: пассивные эффекты идут в порядке объявления,
  // поэтому снятие набора пропусков должно случиться уже после эффектов сброса
  // курсора, скоупа и отложенной перечитки (TC 2.7).
  useEffect(() => {
    const pending = restorePendingRef.current;
    if (!pending) return;
    if (pending.tabId !== activeTabId || pending.path !== currentPath) return;
    if (pending.query !== query) return;
    if (pending.sort.key !== sort.key || pending.sort.direction !== sort.direction) return;
    restorePendingRef.current = null;
    restoreGuardsRef.current = new Set();
  });

  // Шапка, строка родителя и строки списка рисуются одним набором: локальные
  // значения держат их в согласии, иначе шапка и строки могли бы разойтись
  // составом при смене набора на пользовательский. Ширины идут тем же путём:
  // живое значение перетаскивания подмешивается к сохранённым, поэтому сетка
  // меняется под курсором мыши, а `App` получает результат только на отпускании.
  const panelColumns = columnSpecs(columnSet, columnKeys);
  const panelWidths: ColumnWidths =
    widthDrag === null ? (columnWidths ?? {}) : { ...columnWidths, [widthDrag.key]: widthDrag.px };
  const panelTemplate = gridColumnTemplate(columnSet, columnKeys, panelWidths);

  return (
    <section
      data-file-panel={side}
      data-drop-active={dropActive || undefined}
      onContextMenu={openPanelMenu}
      onMouseDown={() => onActivate(side)}
      onFocusCapture={() => onActivate(side)}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = event.shiftKey ? 'move' : 'copy';
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={dropEntries}
      className={`${hidden ? 'hidden' : 'flex'} min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-[#121720] transition-colors ${
        dragOver || dropActive ? 'border-blue-400/70 bg-blue-500/5' : active ? 'border-blue-400/45 shadow-[0_0_0_1px_rgba(96,165,250,0.08)]' : 'border-white/9'
      }`}
      aria-label={panelName}
    >
      <div className="flex h-9 shrink-0 items-end gap-1 border-b border-white/7 bg-[#0f131b] px-1.5">
        <div ref={tabStripRef} className="tab-scroll flex min-w-0 flex-1 items-end gap-1 overflow-x-auto pt-1">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              data-tab-id={tab.id}
              {...tabColorAttrs(tab.path)}
              data-tab-locked={tab.locked ? 'true' : undefined}
              data-active={tab.id === activeTabId}
              className={`group flex h-8 w-40 shrink-0 items-center rounded-t-md border-x border-t px-2.5 text-[12px] transition-colors ${
                tab.id === activeTabId
                  ? 'border-white/10 bg-[#171d27] text-slate-100'
                  : 'border-transparent bg-transparent text-slate-500 hover:bg-white/4 hover:text-slate-300'
              }`}
            >
              {renamingTabId === tab.id ? (
                <input
                  autoFocus
                  data-tab-rename={tab.id}
                  aria-label={`Имя вкладки ${tab.path}`}
                  value={renameDraft}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onBlur={commitTabRename}
                  onKeyDown={(event) => {
                    // Enter и Esc принадлежат полю: иначе Esc уехал бы в общий
                    // обработщик панели и свернул бы не то окно.
                    event.stopPropagation();
                    if (event.key === 'Enter') commitTabRename();
                    if (event.key === 'Escape') setRenamingTabId('');
                  }}
                  className="min-w-0 flex-1 rounded bg-[#0c1017] px-1 text-[12px] text-slate-100 outline outline-1 outline-blue-400/60"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => activateTab(tab)}
                  onDoubleClick={() => startTabRename(tab.id)}
                  title={tabHint(tab)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <Folder size={14} className={`shrink-0 ${tab.id === activeTabId ? 'text-amber-300' : 'text-slate-500'}`} />
                  {/* Донорский знак закреплённой вкладки — звёздочка перед заголовком:
                      «Locked tabs … are shown with a * in front of them»
                      (`.sandbox/tc-help/dlg_configfoldertabs.htm`). Показан и у неактивной
                      вкладки: именно она продолжит держать каталог, когда панель уйдёт
                      смотреть другое. */}
                  {showTabLockMark && tab.locked && (
                    <span data-tab-lock-mark className="shrink-0 font-mono text-[12px] text-emerald-300" aria-hidden>
                      *
                    </span>
                  )}
                  {/* Второй донорский знак: «!» стоит там, где вкладка уже не на
                      сохранённом каталоге. Настройку звёздочки не уважает — она про
                      замок, а этот знак про расхождение пути. */}
                  {tabDivergesFromLock(tab) && (
                    <span data-tab-diverge-mark className="shrink-0 font-mono text-[12px] text-amber-300" aria-hidden>
                      !
                    </span>
                  )}
                  <span className="truncate">{shownTabLabel(tab)}</span>
                </button>
              )}
              {/* Ручной вектор возврата (TC 2.7, #332 (в) шаг 3) — донорская кнопка
                  `\`. Показана у активной вкладки и только когда путь разошёлся:
                  постоянная кнопка обещала бы действие без дела, а у неактивной
                  вкладки возврат делает сам вход. */}
              {tab.id === activeTabId && tabDivergesFromLock(tab) && (
                <button
                  type="button"
                  data-tab-revert-button={tab.id}
                  aria-label={`Вернуть вкладку ${shownTabLabel(tab)} на закреплённый каталог`}
                  title="Вернуться на закреплённый каталог (Ctrl+\)"
                  onClick={revertActiveTabLock}
                  className="ml-0.5 shrink-0 rounded p-0.5 font-mono text-[12px] text-amber-300 hover:bg-white/8"
                >
                  {'\\'}
                </button>
              )}
              {tabs.length > 1 && (
                <button
                  type="button"
                  aria-label={`Закрыть вкладку ${shownTabLabel(tab)}`}
                  title={tab.locked ? 'Закреплённая вкладка не закрывается — снимите закрепление' : undefined}
                  disabled={tab.locked === true}
                  onClick={() => closeTab(tab.id)}
                  className="ml-1 shrink-0 rounded p-0.5 text-slate-600 opacity-0 transition-opacity hover:bg-white/8 hover:text-slate-200 group-hover:opacity-100 disabled:hover:bg-transparent disabled:hover:text-slate-600"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
        <button
          type="button"
          title="Новая вкладка"
          aria-label="Новая вкладка"
          onClick={addTab}
          className="mb-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-white/6 hover:text-slate-200"
        >
          <Plus size={15} />
        </button>
      </div>

      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-white/7 px-2">
        <button type="button" title="Назад (Alt+Left)" aria-label="Назад" disabled={!navigationAvailability.back || loading} onClick={() => moveInHistory('back')} className="panel-icon-button">
          <ArrowLeft size={15} />
        </button>
        <button type="button" title="Вперёд (Alt+Right)" aria-label="Вперёд" disabled={!navigationAvailability.forward || loading} onClick={() => moveInHistory('forward')} className="panel-icon-button">
          <ArrowRight size={15} />
        </button>
        <button type="button" title="Наверх" aria-label="Наверх" onClick={() => void goUp()} className="panel-icon-button">
          <ArrowUp size={15} />
        </button>
        {/* #246 (б): у донора список посещённых каталогов вызывается и мышью, а не
            только `Alt+Shift+↓`. Кнопка ведёт в «недавние», «часто используемые»
            достаются `Tab` внутри окна. */}
        <button type="button" title="История каталогов (Alt+Shift+Down)" aria-label="История каталогов" onClick={() => openHistoryDialog('recent')} className="panel-icon-button">
          <History size={15} />
        </button>
        <button type="button" title="Обновить" aria-label="Обновить" onClick={() => void loadDirectory(currentPath, undefined, { keepSelection: true, force: true })} className="panel-icon-button">
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </button>
        <button type="button" title="Список файлов из текстового файла (LOADLIST): строки становятся содержимым панели" aria-label="Список файлов" onClick={openFileList} className="panel-icon-button">
          <List size={14} />
        </button>
        <div className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md border border-white/8 bg-[#0d1118] px-2 focus-within:border-blue-400/45">
          <HardDrive size={14} className="shrink-0 text-slate-500" />
          <input
            value={pathDraft}
            onChange={(event) => setPathDraft(event.target.value)}
            onFocus={() => { pathEditingRef.current = true; }}
            onBlur={() => { pathEditingRef.current = false; }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && pathDraft.trim()) {
                pathEditingRef.current = false;
                void loadDirectory(pathDraft.trim());
              }
            }}
            spellCheck={false}
            aria-label="Путь"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-slate-300 outline-none placeholder:text-slate-600"
          />
        </div>
        <div className="flex h-7 w-40 items-center gap-1.5 rounded-md border border-white/8 bg-[#0d1118] px-2 focus-within:border-blue-400/45 max-[1180px]:w-32">
          <Search size={13} className="shrink-0 text-slate-500" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                startRecursiveSearch();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                if (searchRef.current) closeSearch();
                else setQuery('');
              }
            }}
            placeholder="Фильтр · Enter — рекурсивно"
            title="Строка фильтрует текущий каталог (маски `*`, `?`, `;`, `!` — исключение); Enter ищет во всей папке и показывает результаты группами по подкаталогам. Пока открыт список находок, та же строка сужает его без чтения диска. Ctrl+F10/F11/F12 — готовые маски."
            aria-label="Поиск в панели"
            data-search-input={side}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-slate-300 outline-none placeholder:text-slate-600"
          />
          {query && (
            <button type="button" aria-label="Очистить поиск" onClick={() => setQuery('')} className="text-slate-600 hover:text-slate-200">
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {crumbs.length > 0 && (
        <div
          data-breadcrumb={side}
          data-panel-color={panelColor?.id}
          style={{ backgroundColor: sessionTint(panelColor) }}
          aria-label="Путь по сегментам"
          className="flex h-7 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-white/7 bg-[#0f131b] px-2 text-[11px]"
        >
          {crumbs.map((crumb, index) => {
            const isLast = index === crumbs.length - 1;
            return (
              <span key={`${crumb.path}#${index}`} className="flex shrink-0 items-center gap-0.5">
                {index > 0 && <ChevronRight size={11} className="text-slate-600" />}
                {/* Текущий каталог и загрузка: кнопка погашена, ширина не прыгает. */}
                <button
                  type="button"
                  data-crumb-path={crumb.path}
                  aria-label={`Перейти: ${crumb.path}`}
                  disabled={isLast || loading}
                  onClick={() => void loadDirectory(crumb.path)}
                  className={`max-w-[14rem] truncate rounded px-1 py-0.5 transition-colors ${
                    isLast ? 'text-slate-300' : 'text-slate-400 hover:bg-white/8 hover:text-slate-100'
                  }`}
                >
                  {crumb.label}
                </button>
              </span>
            );
          })}
        </div>
      )}

      {treeOn ? (
        <DirTree
          root={currentPath}
          showHidden={showHidden}
          patch={searchPatch}
          onPick={(path) => {
            // Выбор узла — та же команда панели, что и двойной клик в списке:
            // каталог открывается, а дерево уступает место списку (так делает донор).
            setTreeOn(false);
            void loadDirectory(path);
          }}
          onClose={() => setTreeOn(false)}
          onLog={onLog}
        />
      ) : search && searchView ? (
        <SearchResults
          state={searchView}
          selection={searchSelection}
          onSelectionChange={setSearchSelection}
          onCancel={cancelSearch}
          onClose={closeSearch}
          onRestart={search.request ? restartSearch : undefined}
          onOpen={openSearchHit}
          onDragHit={startSearchHitDrag}
          unfilteredCount={search.hits.length}
          onSaveList={(file) => void saveSearchList(file)}
          onLoadList={(file) => void loadSearchList(file)}
          defaultListName={searchListDefault}
          filterChips={search.request ? filterChips(search.request.filter) : []}
          onEditFilter={
            search.request && onAdvancedSearch
              ? () => {
                  if (search.request) onAdvancedSearch(search.request);
                }
              : undefined
          }
        />
      ) : (
        <>
      <div
        className="grid h-8 shrink-0 items-center border-b border-white/7 bg-[#151a23] px-3 text-[10px] font-medium uppercase tracking-[0.08em] text-slate-500"
        style={{ gridTemplateColumns: panelTemplate }}
        data-column-set={columnSet}
      >
        {panelColumns.map((column) => (
          <div
            key={column.key}
            data-column-cell={column.key}
            className={`relative flex h-full min-w-0 items-center ${
              column.align === 'right' ? 'justify-end' : 'justify-start'
            }`}
          >
            {column.sortable ? (
              <SortButton
                label={column.label}
                sortKey={column.key as DirectorySortKey}
                sort={sort}
                onSort={changeSort}
                align={column.align}
              />
            ) : (
              <span>{column.label}</span>
            )}
            {column.key !== 'name' && (
              <span
                role="separator"
                aria-orientation="vertical"
                aria-label={`Ширина колонки ${column.label} в ${PANEL_DATIVE[side]}`}
                title="Потяните, чтобы задать ширину. Двойной щелчок возвращает штатную."
                data-column-resize={column.key}
                onMouseDown={(event) => {
                  // Без preventDefault текст заголовка выделяется движением мыши,
                  // и выделение утаскивается за пределы колонки.
                  event.preventDefault();
                  event.stopPropagation();
                  startWidthDrag(column.key, event.clientX);
                }}
                onDoubleClick={() => onColumnWidth?.(side, column.key, null)}
                className="absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize rounded bg-transparent hover:bg-sky-400/40"
              />
            )}
          </div>
        ))}
      </div>

      <div
        ref={listRef}
        data-panel-focus
        data-panel-menu="list"
        tabIndex={0}
        role="listbox"
        aria-multiselectable="true"
        aria-label={`Содержимое каталога ${currentPath || 'загружается'}`}
        onKeyDown={onListKeyDown}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className="relative min-h-0 flex-1 overflow-auto bg-[#11161e] outline-none"
      >
        {error && (
          <div className="sticky top-0 z-10 flex items-start gap-2 border-b border-red-400/15 bg-red-500/10 px-3 py-2 text-[12px] text-red-200">
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        )}
        {visibleEntries.length === 0 && !loading && !error && !parentPath ? (
          <div className="flex h-full min-h-36 flex-col items-center justify-center gap-3 text-slate-600">
            <FolderOpen size={34} strokeWidth={1.3} />
            {/* Пустой каталог обязан называться пустым и при включённом режиме:
                списку нечего прятать, и винить в этом фильтр было бы обманом. */}
            <span className="text-[13px]">
              {selectedOnlyLive && shownEntries.length > 0
                ? 'Нет выделенных объектов'
                : query ? 'Ничего не найдено' : 'Папка пуста'}
            </span>
          </div>
        ) : (
          <div className="py-1">
            {parentPath && (
              <button
                type="button"
                title="На уровень вверх"
                onClick={() => void loadDirectory(parentPath)}
                data-parent-row
                style={{ gridTemplateColumns: panelTemplate }}
                className="grid h-[30px] w-full items-center px-3 text-left text-[12px] text-slate-400 transition-colors hover:bg-white/4 hover:text-white"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <FolderUp size={16} className="shrink-0 text-sky-300/80" />
                  <span>...</span>
                </span>
                {panelColumns
                  .filter((column) => column.key !== 'name')
                  .map((column) => (
                    <span
                      key={column.key}
                      className={`tabular-nums text-slate-600 ${column.align === 'right' ? 'text-right' : ''}`}
                    >
                      —
                    </span>
                  ))}
              </button>
            )}
            <div className="relative" style={{ height: visibleEntries.length * ROW_HEIGHT }}>
              {renderedEntries.map((entry, renderedIndex) => {
                const index = virtualStart + renderedIndex;
                const selected = selectedPaths.has(entry.path);
                const isCursor = index === cursorIndex;
                const verdict = compareVerdicts.get(entry.path);
                return (
                  <div
                    key={entry.path}
                    ref={(node) => {
                      if (node) rowRefs.current.set(entry.path, node);
                      else rowRefs.current.delete(entry.path);
                    }}
                    role="option"
                    aria-selected={selected}
                    aria-posinset={ariaShift + index + 1}
                    aria-setsize={ariaSetSize}
                    data-cursor={isCursor || undefined}
                    data-entry-path={entry.path}
                    data-compare={verdict}
                    title={entry.unavailable ? `${entry.path} — метаданные недоступны` : entry.path}
                    draggable={!entry.unavailable}
                    onDragStart={(event) => startEntryDrag(event, entry)}
                    onClick={(event) => selectEntry(event, entry)}
                    onDoubleClick={() => openEntry(entry)}
                    style={{
                      position: 'absolute',
                      top: index * ROW_HEIGHT,
                      height: ROW_HEIGHT,
                      gridTemplateColumns: panelTemplate,
                    }}
                    className={`grid w-full cursor-default items-center px-3 text-[12px] transition-colors ${
                      selected ? 'bg-blue-500/22 text-blue-50' : 'text-slate-300 hover:bg-white/4'
                    } ${isCursor && !selected ? 'bg-white/6' : ''}`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileGlyph entry={entry} />
                      <span className={`truncate ${entry.unavailable || entry.name.startsWith('.') ? 'text-slate-500' : ''}`}>
                        {entry.name}
                      </span>
                      {entry.readOnly && <LockKeyhole size={11} className="shrink-0 text-slate-600" />}
                      {/* Различия, которые донор не отмечает, подписываем текстом: без
                          строки пользователь видит «отмечено 3» при десяти непохожих
                          парах и считает остальное сбоем сравнения. */}
                      {verdict === 'size_only' && (
                        <span
                          title="Время совпадает, а размер разный — донор такой объект не отмечает"
                          className="shrink-0 rounded bg-amber-500/15 px-1 text-[9px] text-amber-300"
                        >
                          размер ≠
                        </span>
                      )}
                      {verdict === 'conflict' && (
                        <span
                          title="По этому пути с одной стороны каталог, с другой — файл"
                          className="shrink-0 rounded bg-rose-500/15 px-1 text-[9px] text-rose-300"
                        >
                          каталог/файл
                        </span>
                      )}
                    </div>
                    {panelColumns
                      .filter((column) => column.key !== 'name')
                      .map((column) => (
                        <span
                          key={column.key}
                          className={`truncate tabular-nums text-slate-500 ${column.align === 'right' ? 'text-right' : ''}`}
                        >
                          {cellText(column.key, entry)}
                        </span>
                      ))}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {loading && (
          <div className="pointer-events-none absolute right-3 top-2 flex items-center gap-2 rounded-full border border-white/8 bg-[#171d27]/95 px-2.5 py-1 text-[11px] text-slate-400 shadow-lg">
            <LoaderCircle size={12} className="animate-spin text-blue-400" />
            <span className="tabular-nums">{listingLabel}</span>
            {listingIdRef.current && (
              <button
                type="button"
                title="Остановить удалённый обход каталога"
                onClick={cancelListing}
                className="pointer-events-auto rounded px-1 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                Отмена
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t border-white/7 bg-[#11161e] px-2 text-[10px] text-slate-500">
        <button
          type="button"
          aria-label="Предыдущая страница"
          title="Предыдущая страница"
          disabled={!hasPreviousPage || loading}
          onClick={() => goToPage(pageOffset - pageLimit, Number.MAX_SAFE_INTEGER)}
          className="flex h-6 items-center gap-1 rounded px-2 text-slate-400 hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-35"
        >
          <ChevronLeft size={12} />
          Назад
          <span
            title="Функция подключена"
            className="flex h-3 w-3 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-300"
          >
            <Check size={8} strokeWidth={2.5} />
          </span>
        </button>
        <span className="tabular-nums" title="Всего объектов в каталоге с учётом фильтра">
          Страница {currentPage} из {pageCount} · {formatCount(totalEntries)}
        </span>
        <button
          type="button"
          aria-label="Следующая страница"
          title="Следующая страница"
          disabled={!hasNextPage || loading}
          onClick={() => goToPage(pageOffset + pageLimit, 0)}
          className="flex h-6 items-center gap-1 rounded px-2 text-slate-400 hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-35"
        >
          <span
            title="Функция подключена"
            className="flex h-3 w-3 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-300"
          >
            <Check size={8} strokeWidth={2.5} />
          </span>
          Далее
          <ChevronRight size={12} />
        </button>
      </div>
        </>
      )}

      {quickSearch && cursorEntry && (
        // Набранное видно пользователю: без этой строки клавиши принимаются молча,
        // и курсор переставляется «сам по себе» (#212).
        <div
          data-quick-search={quickSearch}
          className="flex h-6 shrink-0 items-center gap-1.5 border-t border-white/7 bg-[#121720] px-3 text-[10px] text-sky-300"
        >
          <Search size={10} className="shrink-0" />
          <span className="shrink-0">поиск</span>
          <span className="shrink-0 text-slate-100">{quickSearch}</span>
          <span className="truncate">→ {cursorEntry.name} · совпадений {quickMatches}</span>
        </div>
      )}

      {compareLive && (
        // Сводка сравнения живёт в панели, а не только в журнале: отмечено сотни
        // объектов, и пользователь должен видеть, чем именно они отличаются, не
        // листая лог. Кнопки — тот же набор действий, что в меню «Каталоги».
        <div className="flex h-7 shrink-0 items-center gap-2 border-t border-white/7 bg-[#121720] px-3 text-[10px] text-slate-400">
          <span
            data-compare-summary
            className="truncate text-slate-300"
            title={compareLive.data.truncated
              ? 'Сравнение упёрлось в потолок записей или глубины: список неполный'
              : 'Что отмечено, что совпало и чего не хватает с той стороны'}
          >
            {compareLive.deep ? 'Сравнение с подкаталогами' : 'Сравнение каталогов'} ·{' '}
            {compareSummary(compareLive.data, compareLive.deep)}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-label="К предыдущему отличию"
              title="К предыдущему отличию на этой странице"
              onClick={() => jumpToDifference(false)}
              className="flex h-5 w-6 items-center justify-center rounded text-slate-400 hover:bg-white/5 hover:text-white"
            >
              <ArrowUp size={11} />
            </button>
            <button
              type="button"
              aria-label="К следующему отличию"
              title="К следующему отличию на этой странице"
              onClick={() => jumpToDifference(true)}
              className="flex h-5 w-6 items-center justify-center rounded text-slate-400 hover:bg-white/5 hover:text-white"
            >
              <ArrowDown size={11} />
            </button>
            <button
              type="button"
              aria-label={compareLive.hideSame ? 'Показать одинаковые' : 'Скрыть одинаковые'}
              title="Скрыть или показать строки, совпавшие с той стороной"
              onClick={() => onCompareHideSame?.(!compareLive.hideSame)}
              className={`flex h-5 items-center gap-1 rounded px-1.5 hover:bg-white/5 ${
                compareLive.hideSame ? 'text-sky-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              {compareLive.hideSame && <Check size={10} strokeWidth={2.5} />}
              {compareLive.hideSame ? 'показать одинаковые' : 'скрыть одинаковые'}
            </button>
            <button
              type="button"
              aria-label="Снять сравнение"
              title="Снять отметки различий и вернуть список"
              onClick={() => onCompareClear?.()}
              className="flex h-5 items-center gap-1 rounded px-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
            >
              <X size={11} />
              снять
            </button>
          </span>
        </div>
      )}

      {selectedOnly && !search && (
        // Плашка режима: без неё список выглядел бы обрезанным молча. Кнопка — тот
        // же выход, что и пункт меню «Вид»: у донора сочетания клавиш у опции нет.
        <div
          data-selected-only
          className="flex h-7 shrink-0 items-center gap-2 border-t border-white/7 bg-[#121720] px-3 text-[10px] text-slate-400"
        >
          <span
            className="truncate text-slate-300"
            title={selectionScope
              ? 'Отметка всего каталога живёт вне загруженной страницы: какие строки скрывать — неизвестно (#254)'
              : 'Скрыты строки без отметки; отметку ставят мышь, Insert или «выделить всё»'}
          >
            {selectionScope
              ? 'Только выделенные · выделен весь каталог — список не меняем'
              : `Только выделенные · ${formatNumber(visibleEntries.length)} из ${formatNumber(entries.length)} на странице`}
          </span>
          <button
            type="button"
            aria-label="Показать все объекты"
            title="Вернуть строки без отметки"
            onClick={() => onSelectedOnlyChange?.(false)}
            className="ml-auto flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-sky-300 hover:bg-white/5"
          >
            <X size={11} />
            показать все
          </button>
        </div>
      )}

      <div className="flex h-7 shrink-0 items-center justify-between border-t border-white/7 bg-[#151a23] px-3 text-[10px] text-slate-500">
        <span className="truncate">
          {search
            ? searchSelectionEntries.length > 0
              ? `Выделено в результатах: ${formatCount(searchSelectionEntries.length)} · ${formatBytes(searchSelectionSize)}`
              : 'Выделено в результатах: ничего'
            : selectionScope
              ? `Выделено всё: ${formatCount(selectionScope.total)}`
              : selectedEntries.length > 0
                ? `Выделено: ${formatCount(selectedEntries.length)} · ${formatBytes(selectedSize)}`
                : 'Выделено: ничего'}
        </span>
        <span className="ml-3 shrink-0 tabular-nums">
          {search
            ? `${formatNumber(searchSelectionEntries.length)} / ${formatNumber(searchVisibleHits.length)}`
            : `${selectionScope ? formatCount(selectionScope.total) : selectedEntries.length} / ${formatCount(totalEntries)}`}
        </span>
      </div>
      <div className="flex h-7 shrink-0 items-center gap-2 border-t border-white/7 bg-[#0f131b] px-3 text-[10px] text-slate-500">
        <HardDrive size={11} className="shrink-0 text-emerald-400/80" />
        {/* Строка панели (TC 3.7, шаг 1): каталог показан подсказкой, пока поле
            пустое, — как у донора, где под списком висит путь, а набранная команда
            его заменяет. */}
        {/* Родительский `list` даёт штатную стрелку раскрытия: свои кнопки
            рисовать нечем, WebView2 показывает этот список нативно. */}
        <datalist id={`bmf-cmd-history-${side}`}>
          {cmdRows.map((row, index) => (
            // Ключ по позиции: повтор не подряд — это две строки списка, и
            // одинаковый ключ слил бы их в один узел.
            <option key={`cmd-${index}-${row}`} value={row} />
          ))}
        </datalist>
        <input
          list={`bmf-cmd-history-${side}`}
          data-cmdline={side}
          value={cmdLine}
          onChange={(event) => {
            setCmdLine(event.target.value);
            // Набранное снимает навигацию: следующая стрелка обязана идти от
            // конца списка, а не от строки, которую пользователь уже поправил.
            setCmdNavAt(null);
          }}
          onFocus={() => onActivate(side)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              // `Ctrl+Enter` и `Ctrl+Shift+Enter` подставляют в поле объект под
              // курсором вместо выполнения (#255 (г)): голый ENTER остаётся за
              // выполнением, а правило клавиш держит слой `cmdline.ts`.
              const insert = commandLineInsertMode(event);
              if (insert) {
                event.preventDefault();
                const next = commandLineWithEntry(cmdLine, cursorEntry, insert);
                if (next !== null) {
                  setCmdLine(next);
                  // Подстановка — правка поля, поэтому навигация по истории снимается:
                  // стрелка обязана идти от конца списка, а не от вызванной строки.
                  setCmdNavAt(null);
                }
                return;
              }
              event.preventDefault();
              void runPanelCommand(cmdLine);
              return;
            }
            if (event.key === 'Escape') {
              // Донор: «ESC Clears the command line, put cursor back in file window».
              event.preventDefault();
              setCmdLine('');
              listRef.current?.focus();
              return;
            }
            if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === 'ArrowUp') {
              // `Ctrl+↑` — окно полного вывода последней команды. Связка с `Ctrl+↓`
              // (история) выбранная нами, а не донорская: у донора вывод остаётся в
              // окне консоли, которого у нас нет. Сдвиг не отсекается: `Ctrl+Shift+↑`
              // ничем в строке не занят, а стрелка без Ctrl остаётся историей ниже.
              event.preventDefault();
              if (cmdLast) setCmdOutOpen(true);
              return;
            }
            if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === 'ArrowDown') {
              // Донор: `Ctrl+↓` в командной строке раскрывает список истории.
              // Стрелка без модификатора — навигация по записям (ветка ниже),
              // поэтому ветка окна стоит выше неё.
              event.preventDefault();
              setCmdDialog(true);
              return;
            }
            if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'F8') {
              // `Alt+F8` ловится и здесь, и в `App`: обработчик `App` пропускает
              // события из полей ввода, а у донора клавиша работает, даже когда
              // каретка стоит в строке. Сдвиг отсекается там и здесь одинаково.
              event.preventDefault();
              setCmdDialog(true);
              return;
            }
            if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'e') {
              // Донор: `Ctrl+E` возвращает последнюю выполненную команду. Тот же
              // шаг, что стрелка вверх с пустого поля, — список один, и правила
              // считает слой.
              const step = stepHistory(cmdHistory, null, -1);
              if (!step) return;
              event.preventDefault();
              setCmdLine(step.value);
              setCmdNavAt(step.at);
              return;
            }
            const editMode = commandLineEditMode(event);
            if (editMode) {
              // Донорские клавиши правки строки (#255 (д)): выделить всё, очистить,
              // оставаясь в поле, и три удаления. `preventDefault` нужен и там, где
              // браузер ничего не делает: без него `Ctrl+W` и `Ctrl+T` уходят
              // акселераторам WebView2, а `Ctrl+Y` — нативному повтору отменённого.
              event.preventDefault();
              const field = event.currentTarget;
              const action = commandLineEditAction(
                editMode,
                cmdLine,
                field.selectionStart ?? 0,
                field.selectionEnd ?? 0,
              );
              // Текстовое поле пишем сами до сеттера: React видит совпадающий `value`
              // и не трогает узел, поэтому каретка не уезжает на конец строки.
              if (field.value !== action.value) field.value = action.value;
              field.setSelectionRange(action.from, action.to);
              setCmdLine(action.value);
              // Правка снимает навигацию: следующая стрелка обязана идти от конца
              // списка, а не от вызванной строки, которую пользователь укоротил.
              setCmdNavAt(null);
              return;
            }
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              // Навигация начинается с пустого поля и продолжается, пока в поле
              // стоит вызванная строка. На набранном тексте стрелка остаётся
              // кареткой: в строке работает нативное редактирование (#255 (д)).
              if (cmdNavAt === null && cmdLine !== '') return;
              const step = stepHistory(cmdHistory, cmdNavAt, event.key === 'ArrowUp' ? -1 : 1);
              if (!step) return;
              event.preventDefault();
              // Каретку в конец ставит сам сеттер `value`: React перезаписывает поле
              // вызванной строкой, и спецификация схлопывает выделение на её конец.
              setCmdLine(step.value);
              setCmdNavAt(step.at);
              return;
            }
            if (event.key === 'Tab') {
              // Донор: «TAB Puts the cursor back to the source directory» — Tab
              // возвращается в список этой панели, а не уходит на другую.
              event.preventDefault();
              listRef.current?.focus();
              return;
            }
          }}
          placeholder={currentPath || 'Загрузка…'}
          aria-label="Командная строка"
          data-cmd-history={cmdHistory.length}
          data-cmd-recalled={cmdRecalled ? 'true' : undefined}
          title={`Командная строка (TC 3.7): Enter — выполнить в каталоге панели, пустой Enter — запустить объект под курсором, Ctrl+Enter — подставить имя объекта под курсором, Ctrl+Shift+Enter — имя с путём, Esc — очистить и вернуться в список, Tab — вернуться в список. Стрелки над пустым полем листают историю (${COMMAND_HISTORY_LIMIT} последних команд), Ctrl+↓ и Alt+F8 открывают её окном, Ctrl+E подставляет последнюю команду, Ctrl+↑ показывает весь вывод последней команды. Ctrl+A выделяет всю строку, Ctrl+Y очищает её, оставляя каретку в поле, Ctrl+K стирает до конца, Ctrl+W — слово слева от каретки, Ctrl+T — справа. Выполняет оболочка ОС (cmd.exe, zsh, sh); cd выполняется внутри и меняет каталог панели, в нём работают ~ и переменные окружения (%WINDIR%, $HOME).`}
          spellCheck={false}
          autoComplete="off"
          disabled={!currentPath}
          className={`min-w-0 flex-1 bg-transparent text-[11px] outline-none placeholder:text-slate-600 ${
            cmdRun ? 'text-amber-200' : 'text-slate-200'
          }`}
        />
        <span className="shrink-0" data-cmdline-state={cmdRun ? 'running' : undefined}>
          {cmdRun
            ? `выполняется до ${COMMAND_CEILING_SECONDS} с`
            : remoteHost ? `SSH · ${remoteHost}` : 'Локально · UTF-8'}
        </span>
        {/* Снятие живого запуска (#255 (в)): кнопка появляется только во время
            команды, чтобы не оставлять мёртвую affordance в строке состояния. */}
        {cmdRun && (
          <button
            type="button"
            title="Остановить выполняющуюся команду"
            aria-label="Остановить команду"
            data-cmd-cancel={side}
            onClick={() => cancelPanelCommand(cmdRun)}
            className="flex h-5 shrink-0 items-center gap-1 rounded px-1 text-amber-300 hover:bg-white/6 hover:text-amber-100"
          >
            <Square size={9} />
            Остановить
          </button>
        )}
        {/* Кликовый вход в окно истории: у донора есть только клавиша, и без
            кнопки список остаётся возможностью, о которой не догадаться. */}
        <button
          type="button"
          title="История команд (Alt+F8, Ctrl+Down)"
          aria-label="История команд"
          data-cmd-open={side}
          disabled={cmdHistory.length === 0}
          onClick={() => setCmdDialog(true)}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-white/6 hover:text-slate-200 disabled:text-slate-700"
        >
          <History size={11} />
        </button>
        {/* Кликовый вход в окно вывода: у донора такого окна нет, и без кнопки и
            числа скрытых строк пользователь видел бы только обрезок в журнале. */}
        <button
          type="button"
          title={cmdLast
            ? `Вывод команды «${commandLabel(cmdLast.line)}» целиком (Ctrl+Up)`
            : 'Вывода ещё не было — выполните команду'}
          aria-label="Полный вывод последней команды"
          data-cmd-out={side}
          disabled={!cmdLast}
          onClick={() => setCmdOutOpen(true)}
          className="flex h-5 shrink-0 items-center gap-1 rounded px-1 text-slate-500 hover:bg-white/6 hover:text-slate-200 disabled:text-slate-700"
        >
          <ScrollText size={11} />
          {cmdLast && commandHiddenLines(cmdLast.outcome) > 0 && (
            <span className="text-[9px] tabular-nums" data-cmd-out-hidden>
              {formatNumber(commandHiddenLines(cmdLast.outcome))}
            </span>
          )}
        </button>
      </div>

      {menu && (
        <ContextMenu items={menu.items} x={menu.x} y={menu.y} onAction={pickMenuItem} onClose={closeMenu} />
      )}
      {tabsDialog && (
        <TabListDialog
          rows={tabs.map((tab) => ({ id: tab.id, label: shownTabLabel(tab), path: tab.path, active: tab.id === activeTabId, locked: tab.locked === true, diverges: tabDivergesFromLock(tab) }))}
          showPaths={showTabPaths}
          showLockMark={showTabLockMark}
          onActivate={(tabId) => {
            const target = tabs.find((tab) => tab.id === tabId);
            setTabsDialog(false);
            if (target) activateTab(target);
          }}
          onCloseTab={closeTab}
          onRename={(tabId) => {
            // Переименование остаётся на вкладке: окно закрывается, поле открывается
            // там же, где и по двойному клику.
            setTabsDialog(false);
            startTabRename(tabId);
          }}
          onTogglePaths={setShowTabPaths}
          suggestedSetFile={currentPath && !isRemotePath(currentPath) ? joinPath(currentPath, 'tabs.txt') : ''}
          onSaveSet={(file) => void saveTabSet(file)}
          onLoadSet={(file) => void loadTabSet(file)}
          onClose={() => setTabsDialog(false)}
        />
      )}
      {cmdDialog && (
        <CmdHistoryDialog
          commands={cmdHistory}
          onPick={applyHistoryLine}
          onDrop={dropHistoryLine}
          onClose={() => setCmdDialog(false)}
        />
      )}
      {groupDialog && (
        <MarkGroupDialog
          mode={groupDialog}
          draft={groupDraft}
          onDraftChange={setGroupDraft}
          entries={entries}
          selected={selectedPaths}
          directory={currentPath}
          presets={markPresets}
          onSavePreset={onSaveMarkPreset}
          onDeletePreset={onDeleteMarkPreset}
          onApply={applyMarkGroupDraft}
          onClose={closeMarkGroup}
        />
      )}
      {selectionFileDialog && (
        <SelectionFileDialog
          mode={selectionFileDialog}
          directory={currentPath}
          remote={isRemotePath(currentPath)}
          markCount={selectedPaths.size}
          onApply={(mode, file) => void applySelectionFile(mode, file)}
          onClose={closeSelectionFile}
        />
      )}
      {historyDialog && (
        <HistoryDialog
          kind={historyDialog.kind}
          visits={historyDialog.visits}
          currentPath={currentPath}
          onPick={pickHistoryVisit}
          onSwitch={(kind) => setHistoryDialog((current) => (current ? { ...current, kind } : current))}
          onClose={() => setHistoryDialog(null)}
        />
      )}
      {cmdOutOpen && cmdLast && (
        <CmdOutputDialog
          line={cmdLast.line}
          dir={cmdLast.dir}
          outcome={cmdLast.outcome}
          onCopy={copyCommandOutput}
          onClose={() => setCmdOutOpen(false)}
        />
      )}
      {previewDialog && (
        <PreviewDialog
          entry={previewDialog.files[previewDialog.index]}
          index={previewDialog.index}
          total={previewDialog.files.length}
          view={previewDialog.view}
          mode={previewMode}
          onMode={setPreviewMode}
          hex={previewHex}
          onHex={togglePreviewHex}
          hexWidth={hexWidth}
          onHexWidth={(width) => onHexWidth?.(width)}
          html={previewHtml}
          onHtml={togglePreviewHtml}
          onOpenLink={openPreviewLink}
          onOpenUrl={openPreviewUrl}
          onCopyHex={copyPreviewHex}
          onLoadMore={loadMorePreview}
          onNext={() => stepPreview(1)}
          onPrev={() => stepPreview(-1)}
          onReload={reloadPreview}
          onClose={closePreview}
        />
      )}
    </section>
  );
}

interface SortButtonProps {
  label: string;
  sortKey: DirectorySortKey;
  sort: { key: DirectorySortKey; direction: SortDirection };
  onSort: (key: DirectorySortKey) => void;
  align?: 'left' | 'right';
}

function SortButton({ label, sortKey, sort, onSort, align = 'left' }: SortButtonProps) {
  const active = sort.key === sortKey;
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className={`flex h-full items-center gap-1 hover:text-slate-200 ${align === 'right' ? 'justify-end' : 'justify-start'}`}
    >
      {label}
      {active && (sort.direction === 'asc' ? <ChevronUp size={11} /> : <ChevronDown size={11} />)}
    </button>
  );
}

function FileGlyph({ entry }: { entry: FileEntry }) {
  if (entry.unavailable) return <AlertCircle size={16} className="shrink-0 text-red-400/70" />;
  if (entry.isDir) return <FolderClosed size={16} className="shrink-0 text-amber-300/90" fill="rgba(251,191,36,0.09)" />;
  const extension = entry.extension ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(extension)) {
    return <ImageIcon size={16} className="shrink-0 text-violet-300" />;
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(extension)) {
    return <FileArchive size={16} className="shrink-0 text-orange-300" />;
  }
  if (['ts', 'tsx', 'js', 'jsx', 'rs', 'py', 'json', 'html', 'css', 'toml'].includes(extension)) {
    return <FileCode2 size={16} className="shrink-0 text-sky-300" />;
  }
  if (['md', 'txt', 'pdf', 'doc', 'docx', 'xls', 'xlsx'].includes(extension)) {
    return <FileText size={16} className="shrink-0 text-blue-300" />;
  }
  if (['mp3', 'wav', 'flac', 'm4a'].includes(extension)) {
    return <Music2 size={16} className="shrink-0 text-pink-300" />;
  }
  if (['mp4', 'mkv', 'avi', 'mov'].includes(extension)) {
    return <Film size={16} className="shrink-0 text-fuchsia-300" />;
  }
  return <File size={16} className="shrink-0 text-slate-400" />;
}
