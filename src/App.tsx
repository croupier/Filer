import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowUpDown,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Copy,
  Move,
  RefreshCw,
  Settings,
  Trash2,
} from 'lucide-react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { BottomDock } from './components/BottomDock';
import { QuickViewPane } from './components/QuickViewPane';
import { QuickViewWindow } from './components/QuickViewWindow';
import type { QuickViewOwnerAction } from './components/QuickViewBody';
import { quickViewLog, quickViewSizeLog, quickWindowLog, type FootprintState, type QuickViewEntry } from './lib/quickView';
import { type PreviewView } from './lib/preview';
import { decodeChecksumList, utf16OrderLabel } from './lib/checksumEncoding';
import type { HexWidth } from './lib/hexdump';
import { FilePanel } from './components/FilePanel';
import { Dialog, type DialogRequest } from './components/Dialog';
import type { SettingsPage } from './components/SettingsDialog';
import { MenuBar } from './components/MenuBar';
import { Toolbar } from './components/Toolbar';
import { applyWindowFrame, buildChecksumLists, cancelBuildChecksumLists, cancelDirectoryFootprint, cancelSelectionFootprint, cancelVerifyChecksums, captureWindowFrame, checkTransferCapacity, closeAppWindow, compareDirectories, currentPlatform, destroyAppWindow, directoryFootprint, exportBookmarks, expandSelection, findLeftoverArtifacts, importBookmarks, isRemotePath, isTauri, joinPath, knownDirectory, leftoverSummary, onAppCloseRequested, openTerminal, openSshClient, prepareCreate, prepareRename, prepareTransfer, readPreviewBytes, refreshObject, remoteHostOf, rootDirectory, saveChecksumList, selectionFootprint, subscribeToBuildProgress, subscribeToSpaceProgress, subscribeToVerifyProgress, verifyChecksums, type SearchRequest } from './lib/files';
import { emptySearchFilter, requestToDraft, type SearchDraft } from './lib/searchFilter';
import {
  addPreset,
  loadSearchPresets,
  PRESET_LIMIT,
  removePreset,
  saveSearchPresets,
  type SearchPreset,
} from './lib/searchPresets';
import {
  addMarkPreset,
  loadMarkPresets,
  MARK_PRESET_LIMIT,
  removeMarkPreset,
  saveMarkPresets,
  type MarkPreset,
} from './lib/markGroupPresets';
import type { MarkGroupDraft } from './lib/markGroup';
import { patchFromTask, patchIsNoop, stalePatch, type SearchPatch } from './lib/searchPatch';
import { quitGuard, runTask, syncPlan, type JobEvent, type JobIdleEvent } from './lib/jobs';
import { useJobs } from './lib/useJobs';
import { baseName, formatBytes, formatCount, formatDateTime, formatNumber } from './lib/format';
import { APP_VERSION } from './lib/version';
import { isUnmodifiedFileHotkey, quitHelpRow } from './lib/hotkeys';
import { algorithmFromAction, DEFAULT_HASH_ALGORITHM, hashLabel } from './lib/hash';
import { multicopyTargets, structureBase } from './lib/transfer';
import { isFileOperation } from './lib/savedSelection';
import { entriesFromDroppedPaths, panelSideAtPoint } from './lib/dragDrop';
import {
  emptyWorkspace,
  parseWorkspace,
  updateWorkspacePanel,
  WORKSPACE_KEY,
  type WorkspaceState,
  type WorkspaceTab,
} from './lib/workspace';
import { layoutClasses, loadLayout, nextOrientation, orientationLabel, quickViewDragEdge, quickViewGridStyle, saveLayout, type PanelOrientation } from './lib/layout';
import { fitGeometry, monitorKey, rememberGeometry, windowGeometryForgetLog, windowGeometryRestoreLog, windowGeometrySaveLog } from './lib/windowState';
import { limitsAreDefault, limitsSummary, loadLimits, pushLimits, saveLimits, type TransferLimits } from './lib/jobLimits';
import {
  loadSettings,
  saveSettings,
  setHexWidth,
  setColumnWidth,
  setQuickViewWidth,
  setSessionColors,
  setSyncBrowse,
  setWindowGeometries,
  settingsSummary,
  type AppSettings,
} from './lib/settings';
import { findSessionColor, sessionKey, withSessionColor } from './lib/sessionColor';
import { sshClientPlan } from './lib/sshClient';
import {
  spaceCancelRequested,
  spaceFailed,
  spaceLogLine,
  spaceRequest,
  spaceStart,
  spaceWithEvent,
  spaceWithOutcome,
  type SpaceState,
} from './lib/occupiedSpace';
import {
  CHECKSUM_LIST_MAX_BYTES,
  algorithmFromListAction,
  buildCancelRequested,
  buildFailed,
  buildLogLine,
  buildNotWritten,
  buildStart,
  buildWithEvent,
  buildWithOutcome,
  buildWritten,
  checksumBuildRequest,
  checksumListDirectory,
  checksumListText,
  checksumListsRequest,
  checksumPlan,
  mergeChecksumPlans,
  parseChecksumList,
  verifyCancelRequested,
  verifyFailed,
  verifyLogLine,
  verifyStart,
  verifyTotals,
  verifyWithEvent,
  verifyWithOutcome,
  type ChecksumAlgorithmId,
  type ChecksumListPlan,
  type VerifyState,
  type BuildState,
} from './lib/checksums';
import {
  browseRefusal,
  browseStep,
  mirroredBrowsePath,
  sameBrowsePath,
} from './lib/syncBrowse';
import type { ColumnKey } from './lib/columns';
import { dropHistory, pushHistory } from './lib/cmdHistory';
import type { Bookmark, CompareOutcome, DragScope, FileEntry, LogEntry, LogLevel, PanelCommand, PanelSelection, PanelSide, Task, TransferCapacity, TransferName } from './types';
import type { RenameRule } from './lib/multiRename';
import {
  addTemplate,
  loadRenameTemplates,
  removeTemplate,
  saveRenameTemplates,
  type RenameTemplate,
} from './lib/renameTemplates';

const TEMPLATE_REFUSAL: Record<'duplicate' | 'empty' | 'full', string> = {
  empty: 'нужно имя',
  duplicate: 'такое имя уже занято',
  full: 'список заполнен',
};

/// Причины отказа сохранить профиль запроса (TC 2.5, страница «Search: Load/Save»).
/// Отказ называется строкой журнала: без неё молча незакрытая кнопка читается как
/// «сохранилось, но список не обновился».
const PRESET_REFUSAL: Record<'duplicate' | 'empty' | 'full', string> = {
  empty: 'нужно имя профиля',
  duplicate: 'такое имя уже занято',
  full: `список профилей заполнен (${PRESET_LIMIT})`,
};

/// Причины отказа сохранить набор условий окна группы (TC 1.5, #347 (в)). Пустые условия
/// отказывают отдельно от пустого имени: кнопка глушится только именем, поэтому ветка
/// «условий нет» достижима из интерфейса и обязана называть причину (правило Этапа 211).
const MARK_PRESET_REFUSAL: Record<'blank' | 'duplicate' | 'empty' | 'full', string> = {
  empty: 'нужно имя набора',
  blank: 'условия не заданы — набор не отметил бы ничего',
  duplicate: 'такое имя уже занято',
  full: `список наборов заполнен (${MARK_PRESET_LIMIT})`,
};

const emptySelection: PanelSelection = { path: '', entries: [] };

/// Статусы, после которых задача больше не трогает диск: правка списка находок
/// привязана к ним, а не к каждому событию прогресса.
const terminalJobStatuses = new Set(['done', 'failed', 'cancelled']);

function currentTime() {
  return new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/// Каталог, содержащий путь: нужен для переименования без лишнего IPC.
function directoryOf(path: string) {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  if (index < 0) return '.';
  if (index === 0) return path.slice(0, 1);
  if (index === 2 && /^[A-Za-z]:/.test(path)) return path.slice(0, 3);
  return path.slice(0, index);
}

function shortList(entries: FileEntry[]) {
  const names = entries.slice(0, 2).map((entry) => entry.name).join(', ');
  return entries.length > 2 ? `${names} и ещё ${entries.length - 2}` : names;
}

function capacitySummary(capacity?: TransferCapacity) {
  if (!capacity) return '';
  if (capacity.requiredBytes === null) {
    return capacity.availableBytes === null
      ? ''
      : ` Свободно: ${formatBytes(capacity.availableBytes)}; объём передачи не оценён.`;
  }
  const required = `Оценка объёма: ${formatBytes(capacity.requiredBytes)}`;
  const available = capacity.availableBytes === null
    ? ''
    : `; свободно ${formatBytes(capacity.availableBytes)}`;
  // Два независимых счётчика: `formatCount` сам добавляет склоняемое слово, поэтому
  // метка «объектов» не нужна, а иноды — не объекты, им нужно голое число. Раньше
  // пара печаталась только когда известны оба, и на ФС без инод число объектов
  // исчезало вместе с ними.
  const counts = [
    capacity.estimatedEntries !== null ? formatCount(capacity.estimatedEntries) : '',
    capacity.freeInodes !== null ? `свободных inodes ${formatNumber(capacity.freeInodes)}` : '',
  ].filter(Boolean).join(', ');
  const counters = counts ? `; ${counts}` : '';
  // Бэкенд сам помечает, что в оценку вошла временная копия перемещения:
  // без этой строки удвоенный объём выглядит ошибкой в диалоге.
  const staging = capacity.warnings?.find((warning) => warning.includes('временная копия'));
  return ` ${required}${available}${counters}.${staging ? ` ${staging}` : ''}`;
}

const BOOKMARK_KEY = 'filer.bookmarks.v1';

function loadBookmarks(): Bookmark[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(BOOKMARK_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter(
      (item): item is Bookmark =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.id === 'string' &&
        typeof item.label === 'string' &&
        typeof item.path === 'string',
    );
  } catch {
    return [];
  }
}

function loadWorkspaceState(): WorkspaceState {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? 'null');
    return parseWorkspace(value) ?? emptyWorkspace();
  } catch {
    return emptyWorkspace();
  }
}

/// Тело быстрого просмотра: байты читаемого файла и занятость каталога под курсором.
/// Слой общий у дока (TC 3.2, #331 шаг 1) и отдельного окна (#331 (в)): поверхности берут
/// разные строки — док ведёт сторона, включившая режим, окно та, что открыла его, — поэтому
/// и состояние у них независимое. Токен снимает идущий ответ после шага курсора и после
/// закрытия поверхности, иначе показ догнал бы старый файл, а снятый обход каталога
/// продолжал бы читать диск уже скрытой поверхности.
/// `reloadToken` (TC 3.2, #331 (б)) — донорская `F2` окна Lister: тот же объект читается
/// заново, поэтому счётчик обязан быть у каждой поверхности своим, иначе перечитка дока
/// перезапустила бы чтение окна.
function useQuickViewBody(entry: QuickViewEntry | null, reloadToken: number) {
  const [view, setView] = useState<PreviewView>({ status: 'loading' });
  const [footprint, setFootprint] = useState<FootprintState>({ status: 'idle' });
  const bodyToken = useRef(0);
  const footprintToken = useRef(0);

  useEffect(() => {
    const token = bodyToken.current + 1;
    bodyToken.current = token;
    // Отказ (каталог, удалённый путь, пустой список) называет слой показа, поэтому сюда
    // приходят только читаемые файлы.
    if (entry === null || entry.isDir || entry.remote) return;
    setView({ status: 'loading' });
    void readPreviewBytes(entry.path)
      .then((bytes) => {
        if (bodyToken.current !== token) return;
        setView({ status: 'ready', bytes });
      })
      .catch((error: unknown) => {
        if (bodyToken.current !== token) return;
        setView({
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      });
  }, [entry, reloadToken]);

  useEffect(() => {
    const token = footprintToken.current + 1;
    footprintToken.current = token;
    const requestId = `qv-fp-${token}`;
    if (entry === null || !entry.isDir || entry.remote) {
      setFootprint({ status: 'idle' });
      return;
    }
    setFootprint({ status: 'loading' });
    void directoryFootprint(entry.path, requestId)
      .then((footprint) => {
        if (footprintToken.current !== token) return;
        setFootprint({ status: 'ready', footprint });
      })
      .catch((error: unknown) => {
        if (footprintToken.current !== token) return;
        setFootprint({
          status: 'failed',
          message: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      // Возврат снятия не проверяется: живой обход уже найден флагом, а завершившийся
      // больше не читает диск, и повторный вызов — не ошибка пользователя.
      void cancelDirectoryFootprint(requestId).catch(() => {});
    };
    // Перечитка по `F2` касается и каталога: его занятость — то же тело, что показывает
    // поверхность, а не справочная цифра сбоку.
  }, [entry, reloadToken]);

  return { view, footprint };
}

export default function App() {
  /// TC 3.12, #333 (б): состояние панелей читается при монтаже один раз. Три
  /// ленивых инициализатора от одного снимка, а не три обращения к хранилищу:
  /// иначе сторона под курсором могла бы встать из записи, уже изменённой
  /// соседним полем этого же запуска.
  const [layoutInit] = useState(loadLayout);
  const [activePanel, setActivePanel] = useState<PanelSide>(layoutInit.active);
  const [selections, setSelections] = useState<Record<PanelSide, PanelSelection>>({
    left: emptySelection,
    right: emptySelection,
  });
  const [logs, setLogs] = useState<LogEntry[]>(() => [
    {
      id: 0,
      time: currentTime(),
      level: 'success',
      message: 'Filer: прототип интерфейса запущен. Панели показывают локальные каталоги.',
    },
  ]);
  const logId = useRef(1);
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  // TC 2.8: лимиты относятся к очереди целиком, а не к задаче. Задача держит то,
  // что ей обещано при постановке, поэтому настройка меняет только новые.
  const [limits, setLimits] = useState<TransferLimits>(() => loadLimits());
  // TC 3.5, шаг 1: своя программа для правки. Настройки читаются один раз при
  // старте и пишутся окном настроек; лимиты держатся отдельным состоянием,
  // потому что они уходят ещё и в очереди задач (`pushLimits`).
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  /// История командной строки (TC 3.7, #255 (а)): список один на обе панели и
  /// живёт до закрытия окна. На диск он попадает только по своей настройке
  /// `saveCmdHistory`, выключенной по умолчанию: в командную строку печатают
  /// пароли и токены аргументами, а настройки пишутся в localStorage открытым
  /// текстом. Стартовые строки читаются из уже разобранного `settings`, поэтому
  /// битый файл не добавляет в список `undefined` и не роняет запуск. Что попадает
  /// в список, решает слой (`pushHistory`): пустое и повтор подряд.
  const [cmdHistory, setCmdHistory] = useState<string[]>(() => settings.cmdHistory);
  const rememberCommand = (line: string) => setCmdHistory((prev) => pushHistory(prev, line));
  /// Shift+Del в окне истории: индекс, пришедший из окна, мог устареть (потолок
  /// снял запись, пока окно открыто), границу проверяет слой `dropHistory`.
  const forgetCommand = (at: number) => setCmdHistory((prev) => dropHistory(prev, at));
  const [reloadToken, setReloadToken] = useState(0);
  const [selectionCommand, setSelectionCommand] = useState<{
    side: PanelSide;
    kind: 'all' | 'none';
    token: number;
  }>({ side: 'left', kind: 'none', token: 0 });
  const [panelCommand, setPanelCommand] = useState<PanelCommand>({
    side: 'left',
    kind: 'refresh',
    token: 0,
  });
  // Условия из диалога «Расширенный поиск» (TC 2.5): уходят активной панели тем же
  // счётчиком токенов, что и остальные команды, — повторный запуск тех же условий
  // обязан состояться, а не совпасть с уже применённым токеном.
  const [searchCommand, setSearchCommand] = useState<{
    side: PanelSide;
    request: SearchRequest;
    token: number;
  } | null>(null);
  // BACKLOG #223: что сделать с открытым списком находок после задачи. Одна правка
  // уходит на обе панели — каждая решает сама, касается ли её обхода эта операция.
  const [searchPatch, setSearchPatch] = useState<{ patch: SearchPatch; token: number } | null>(null);
  // TC 2.11: ответ сравнения каталогов. Живёт здесь, а не в панели: один запуск
  // отмечает различия в обеих панелях, и режим «скрыть одинаковые» относится к
  // сравнению целиком. Токен тот же счётчик, что у остальных команд: повторный
  // запуск тех же каталогов обязан примениться заново.
  const [compareState, setCompareState] = useState<{
    outcome: CompareOutcome;
    token: number;
    hideSame: boolean;
  } | null>(null);
  // TC 1.6: «Показать только выделенные объекты» — режим панели, а не списка: у
  // донора опция меню Show стоит на активной панели, и две панели включают её
  // независимо. Флаг сессионный — отметки живут ровно столько же, а сохранённый
  // режим открыл бы пустой список на пустом выделении после перезапуска.
  const [selectedOnly, setSelectedOnly] = useState<Record<PanelSide, boolean>>({
    left: false,
    right: false,
  });
  // Задача живёт по своему id, а правка строится из её контракта: событие `JobEvent`
  // несёт подписи и счётчики, но не пути, которые были в задании.
  const jobTasks = useRef(new Map<string, Task>());
  const [showHidden, setShowHidden] = useState(true);
  const [singlePanel, setSinglePanel] = useState(layoutInit.mode === 'single');
  /// Быстрый просмотр (TC 3.2, #331 шаг 1): режим принадлежит окну, а не панели, и хранит
  /// сторону-источник — док занимает ячейку противоположной панели и показывает строку под
  /// курсором источника. `null` — режима нет. Панель при этом не размонтируется: её `hidden`
  /// только скрывает разметку, иначе шаг курсора терял бы вкладку и выделение списка.
  const [quickView, setQuickView] = useState<{ side: PanelSide } | null>(null);
  /// Строки под курсором обеих панелей: курсор живёт в списке, а решает показ приложение,
  /// поэтому панель отдаёт его вверх тем же тоном, что и выделение.
  const [cursorEntries, setCursorEntries] = useState<Record<PanelSide, QuickViewEntry | null>>({
    left: null,
    right: null,
  });
  /// Отдельное окно быстрого просмотра (TC 3.2, #331 (в)): окно живёт поверх обеих панелей и
  /// берёт строку под курсором активной панели, поэтому ему нужна только сторона-источник.
  /// Режим независим от дока: донор держит `Ctrl+Q` и `Ctrl+Shift+Q` разными переключателями.
  const [quickWindow, setQuickWindow] = useState<{ side: PanelSide } | null>(null);
  const [orientation, setOrientation] = useState<PanelOrientation>(layoutInit.orientation);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(loadBookmarks);
  const [renameTemplates, setRenameTemplates] = useState<RenameTemplate[]>(loadRenameTemplates);
  /// Сохранённые профили запроса (TC 2.5, страница «Search: Load/Save»). Список в
  /// диалоге читается через ref: объект диалога создаётся при открытии, и замыкание
  /// на состояние показывало бы список из того момента, пока диалог не закрыли.
  const [searchPresets, setSearchPresets] = useState<SearchPreset[]>(loadSearchPresets);
  const searchPresetsRef = useRef(searchPresets);
  searchPresetsRef.current = searchPresets;
  /// Именованные наборы условий окна группы (TC 1.5, #347 (в)). Ref-зеркало не нужно:
  /// окно рисует панель и перечитывает пропсы на каждый рендер, а список уходит ей
  /// значением — в отличие от диалога поиска, где объект запроса собирается один раз.
  const [markPresets, setMarkPresets] = useState<MarkPreset[]>(loadMarkPresets);
  const [workspace, setWorkspace] = useState<WorkspaceState>(loadWorkspaceState);
  const [fileClipboard, setFileClipboard] = useState<{ selection: PanelSelection; move: boolean } | null>(null);
  const [externalDropSide, setExternalDropSide] = useState<PanelSide | null>(null);

  useEffect(() => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify(workspace));
  }, [workspace]);

  // TC 2.10: ориентация переживает перезапуск — у донора для неё есть
  // ключ VerticalPanels в wincmd.ini. TC 3.12 (#333 (б)): рядом кладутся число
  // панелей и сторона под курсором; донор их не хранит, это наше решение
  // (docs/PARITY.md). Запись одна на три значения: «Закрыть активную панель»
  // меняет сторону и число в одном такте, и два отдельных эффекта оставили бы в
  // хранилище состояние, которого на экране не было.
  useEffect(() => {
    saveLayout({ orientation, mode: singlePanel ? 'single' : 'two', active: activePanel });
  }, [activePanel, orientation, singlePanel]);

  useEffect(() => {
    localStorage.setItem(BOOKMARK_KEY, JSON.stringify(bookmarks));
  }, [bookmarks]);

  useEffect(() => {
    saveRenameTemplates(renameTemplates);
  }, [renameTemplates]);

  useEffect(() => {
    saveSearchPresets(searchPresets);
  }, [searchPresets]);

  useEffect(() => {
    saveMarkPresets(markPresets);
  }, [markPresets]);

  const addLog = useCallback((message: string, level: LogLevel = 'info') => {
    const entry: LogEntry = { id: logId.current++, time: currentTime(), level, message };
    setLogs((current) => [...current.slice(-99), entry]);
  }, []);

  const applyOrientation = useCallback(
    (next: PanelOrientation) => {
      setOrientation(next);
      addLog(`Вид: ${orientationLabel(next)}`);
    },
    [addLog],
  );

  /// «Закрыть активную панель» (заказ 07.12, строка 3.7 плана TC). Отличие от
  /// «Одна панель»: там скрывается соседняя панель и курсор остаётся где был, здесь
  /// уходит сама активная, поэтому фокус передаётся живой — иначе панель под курсором
  /// осталась бы скрытой, а клавиши продолжали бы уходить ей.
  const closeActivePanel = useCallback(() => {
    if (singlePanel) {
      addLog('Активная панель единственная — закрытие снято, включите «Две панели»', 'warning');
      return;
    }
    const next: PanelSide = activePanel === 'left' ? 'right' : 'left';
    setSinglePanel(true);
    setActivePanel(next);
    addLog(
      `${activePanel === 'left' ? 'Левая' : 'Правая'} панель закрыта — видна ${next === 'left' ? 'левая' : 'правая'}`,
    );
  }, [activePanel, addLog, singlePanel]);

  // Настройка переживает перезапуск и сразу уходит в очередь: иначе перезапущенное
  // приложение молча вернулось бы к значениям по умолчанию, а пользователь видел бы
  // прежний значок в шапке (TC 2.8).
  useEffect(() => {
    saveLimits(limits);
    pushLimits(limits).catch((error: unknown) =>
      addLog(`Лимиты передачи: ${error instanceof Error ? error.message : String(error)}`, 'warning'),
    );
  }, [limits, addLog]);

  const applyTransferLimits = useCallback(
    (next: TransferLimits) => {
      setLimits(next);
      addLog(`Передача: ${limitsSummary(next)}`);
    },
    [addLog],
  );

  /// Настройка применяется тем значением, которое отдало окно, и сразу пишется в
  /// хранилище: иначе перезапущенное приложение вернулось бы к штатной программе,
  /// показывая в подсказке введённую. Чистит значение само окно (`parseSettings` в
  /// `SettingsPanel`), второй слой в `App` сделал бы мутант «состояние получает
  /// сырой ввод» неотличимым.
  const applySettings = useCallback(
    (next: AppSettings) => {
      setSettings(next);
      saveSettings(next);
      addLog(`Настройки: ${settingsSummary(next)}`);
    },
    [addLog],
  );

  /// Сохранение истории между запусками (TC 3.7, #255 (а), шаг 3): список пишется
  /// в хранилище тем же `saveSettings`, что и остальные настройки, — вторая копия
  /// настроек, записанная мимо слоя, разъехалась бы с первой на первом же
  /// изменении другой настройки. Выключенный флаг не пишет ничего: стирание
  /// сохранённых строк делает `setCmdHistoryPersistence` в момент снятия, и
  /// обратный ход — «флаг выключен, а на диске список» — не появляется.
  useEffect(() => {
    if (!settings.saveCmdHistory) return;
    saveSettings({ ...settings, cmdHistory });
  }, [cmdHistory, settings]);

  /// Ширина колонки из перетаскивания границы (TC 3.6, #252 (б)). Значение
  /// проходит через `setColumnWidth` и `applySettings` тем же путём, что и окно
  /// настроек: состояние, хранилище и строка журнала расходятся сразу же, если
  /// правка минует любой из трёх шагов. `px = null` — двойной щелчок по границе,
  /// колонка возвращается к справочной ширине.
  /// Ширина hex-строки из окна `F3` (TC 3.1, #253 (в) шаг 2): тот же путь, что у
  /// ширины колонки — значение проходит `setHexWidth` и `applySettings`, поэтому
  /// состояние, хранилище и журнал настроек не расходятся ни на одном шаге.
  const applyHexWidth = useCallback(
    (width: HexWidth) => applySettings(setHexWidth(settings, width)),
    [applySettings, settings],
  );

  const applyColumnWidth = useCallback(
    (side: PanelSide, key: ColumnKey, px: number | null) => {
      applySettings(setColumnWidth(settings, side, key, px));
    },
    [applySettings, settings],
  );

  // Стартовый осмотр восстановленных панелей: жёсткое завершение процесса между
  // шагами задачи оставляет рядом с приёмником `.filer-stage-*`, `.filer-sync-*`
  // и `.filer-merge-*`, а шаг очистки при убийстве не выполняется. Молча удалять
  // их нельзя (это меняющая операция), поэтому проверка только читает и сообщает
  // находку в журнале; удаление идёт штатным диалогом подтверждения. Набор
  // каталогов берём один раз при монтировании, и зависимости намеренно только
  // `addLog`: скан закрывает ровно то, что приложение восстановило с диска, а
  // повтор на каждую навигацию был бы лишним обходом каталогов и дублем записи.
  useEffect(() => {
    const initial = loadWorkspaceState();
    const local = Array.from(new Set([...initial.left.paths, ...initial.right.paths]))
      .filter((path) => !isRemotePath(path));
    if (local.length === 0) return;
    findLeftoverArtifacts(local)
      .then((found) => {
        const summary = leftoverSummary(found);
        if (summary) addLog(summary, 'warning');
      })
      .catch((error: unknown) => addLog(`Проверка остатков: ${error instanceof Error ? error.message : String(error)}`, 'warning'));
  }, [addLog]);

  const resolveSelection = useCallback(async (selection: PanelSelection): Promise<FileEntry[] | null> => {
    if (!selection.scope) return selection.entries;
    try {
      return await expandSelection(selection.path, selection.scope);
    } catch (error) {
      addLog(`Выделить всё: ${error instanceof Error ? error.message : String(error)}`, 'error');
      return null;
    }
  }, [addLog]);

  useEffect(() => {
    const handlePanelTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      // В полях пути и поиска Tab должен оставаться обычным переходом по контролам.
      if (target.closest('input, textarea, [contenteditable="true"]')) return;
      const panel = target.closest<HTMLElement>('[data-file-panel]');
      if (!panel) return;
      event.preventDefault();
      const nextSide: PanelSide = panel.dataset.filePanel === 'left' ? 'right' : 'left';
      // Док быстрого просмотра (TC 3.2, #331 (б)) занимает ячейку противоположной панели,
      // поэтому `Tab` из источника уходит в док, а активная панель не меняется: стрелки
      // дока листают его тело, а F5/F6 относятся к каталогу, чью строку сейчас видно.
      if (quickView !== null && nextSide !== quickView.side) {
        document.querySelector<HTMLElement>(`[data-quick-view-dock="${nextSide}"]`)?.focus();
        return;
      }
      setActivePanel(nextSide);
      document
        .querySelector<HTMLElement>(`[data-file-panel="${nextSide}"] [data-panel-focus]`)
        ?.focus();
    };
    document.addEventListener('keydown', handlePanelTab);
    return () => document.removeEventListener('keydown', handlePanelTab);
  }, [quickView]);

  // Панель отдаёт новый объект выделения при каждом изменении списка, поэтому
  // состояние обновляем только по содержательным различиям. Записи сравниваем
  // по путям, а не по ссылкам: после перезагрузки страницы FilePanel отдаёт те
  // же файлы другими объектами, и проверка по идентичности гоняла бы ререндер
  // всего приложения. Scope (строка поиска, скрытые, всего объектов) проверяем
  // по полям, а не целиком, — иначе отсутствие объекта и пустой скоуп считались
  // бы разным состоянием.
  const handleSelectionChange = useCallback((side: PanelSide, selection: PanelSelection) => {
    setSelections((current) => {
      const previous = current[side];
      const unchanged =
        previous.path === selection.path &&
        previous.entries.length === selection.entries.length &&
        previous.entries.every((entry, index) => entry.path === selection.entries[index]?.path) &&
        previous.scope?.query === selection.scope?.query &&
        previous.scope?.showHidden === selection.scope?.showHidden &&
        previous.scope?.total === selection.scope?.total;
      return unchanged ? current : { ...current, [side]: selection };
    });
  }, []);

  const handleTabsChange = useCallback((side: PanelSide, tabs: WorkspaceTab[]) => {
    setWorkspace((current) => updateWorkspacePanel(current, side, tabs));
  }, []);

  /// TC 3.2 (#331): панель отдаёт строку под курсором. Курсор живёт в списке, а док — в
  /// сетке приложения, поэтому состояние уходит вверх тем же тоном, что и выделение.
  const handleCursorChange = useCallback((side: PanelSide, entry: QuickViewEntry | null) => {
    setCursorEntries((current) => {
      const previous = current[side];
      const unchanged = previous === null
        ? entry === null
        : entry !== null
          && previous.path === entry.path
          && previous.size === entry.size
          && previous.isDir === entry.isDir;
      return unchanged ? current : { ...current, [side]: entry };
    });
  }, []);

  const quickViewSource = quickView?.side ?? null;
  const quickViewEntry = quickViewSource === null ? null : cursorEntries[quickViewSource];
  /// Сторона дока — противоположная источнику: у донора содержимое появляется в другой
  /// панели, а не поверх собственного списка.
  const quickViewPaneSide: PanelSide | null = quickViewSource === null
    ? null
    : quickViewSource === 'left' ? 'right' : 'left';

  /// Собственная ширина дока (TC 3.2, #331 (г)). Живое значение сеанса начинается с
  /// сохранённой настройки: перезапуск обязан дать тот же док, что пользователь закрепил.
  /// Перетаскивание меняет только это состояние — в хранилище число попадает командой
  /// «Вид → Сохранить ширину дока» (донорская `Configuration/Save position`), иначе
  /// случайное движение мыши меняло бы конфигурацию между запусками.
  const [dockWidth, setDockWidth] = useState<number | null>(() => settings.quickViewWidth);

  /// Сетка дока: инлайн-стиль на `<main>`, потому что числа из настроек нет в классах
  /// Tailwind. `null` — стиля нет: дока нет, или его ширина ещё идёт по дорожке панели.
  const dockGrid = quickViewSource === null
    ? null
    : quickViewGridStyle(orientation, quickViewSource, dockWidth);
  const dockEdge = quickViewSource === null ? 'left' : quickViewDragEdge(orientation, quickViewSource);

  /// Чтение тела и занятости каталога живут в `useQuickViewBody` (TC 3.2, #331 (в)): у дока и
  /// окна независимые токены, поэтому идущий ответ прежней строки одной поверхности не
  /// глушит чтение другой, и обе обязаны следовать за своими курсорами одновременно.
  /// Счётчики перечитки (`F2`, TC 3.2, #331 (б)) тоже независимы: «обновить» в доке не
  /// обязан трогать показ окна, открытого тем же файлом.
  const [dockReload, setDockReload] = useState(0);
  const [windowReload, setWindowReload] = useState(0);
  const dockQuickView = useQuickViewBody(quickViewEntry, dockReload);
  const quickWindowSource = quickWindow?.side ?? null;
  const quickWindowEntry = quickWindowSource === null ? null : cursorEntries[quickWindowSource];
  const windowQuickView = useQuickViewBody(quickWindowEntry, windowReload);

  /// `Ctrl+Q`: включить док над строкой под курсором активной панели и выключить повтором —
  /// «The shortcut key to enable Quick view is CTRL+Q. To disable Quick view press CTRL+Q
  /// again» (`.sandbox/tc-help/quick_view.htm`).
  /// Ожидание чтения ставит эффект выше, а не эта функция: включение всегда меняет
  /// `quickViewSource`, поэтому сброс тела здесь дублировал бы эффект.
  const toggleQuickView = useCallback(() => {
    if (quickView !== null) {
      setQuickView(null);
      addLog(quickViewLog(false, null), 'info');
      return;
    }
    const entry = cursorEntries[activePanel];
    setQuickView({ side: activePanel });
    addLog(quickViewLog(true, entry), 'info');
  }, [activePanel, addLog, cursorEntries, quickView]);

  /// Возврат фокуса списку панели-источника (TC 3.2, #331 (в)): окно обязано отдавать фокус
  /// обратно, иначе `Tab` и закрытие оставили бы его на `<body>`, и следующие стрелки не
  /// двигали бы курсор — тот же класс, что у дока в #331 (б).
  const focusQuickViewSource = useCallback((source: PanelSide) => {
    document
      .querySelector<HTMLElement>(`[data-file-panel="${source}"] [data-panel-focus]`)
      ?.focus();
  }, []);

  /// `Ctrl+Shift+Q`: отдельное окно поверх панелей (TC 3.2, #331 (в)) — у донора
  /// «CTRL+SHIFT+Q displays a Separate Quick view window, which is also based on Lister».
  /// Окно не перехватывает фокус при открытии: пока курсор живёт в списке панели, окно
  /// следует за ним, а файловые операции остаются за активной панелью. Источник — активная
  /// панель на момент включения, поэтому окно переживает смену активной панели так же, как док.
  const toggleQuickWindow = useCallback(() => {
    if (quickWindow !== null) {
      const source = quickWindow.side;
      setQuickWindow(null);
      addLog(quickWindowLog(false, null), 'info');
      focusQuickViewSource(source);
      return;
    }
    const entry = cursorEntries[activePanel];
    setQuickWindow({ side: activePanel });
    addLog(quickWindowLog(true, entry), 'info');
  }, [activePanel, addLog, cursorEntries, focusQuickViewSource, quickWindow]);

  /// Сторона команды: по умолчанию активная панель, потому что почти все клавиши
  /// приложения относятся к ней. Быстрому просмотру нужна явная сторона-источник (TC 3.2,
  /// #331 (б)): док и окно показывают строку той панели, что включила режим, а фокус при
  /// этом стоит на самой поверхности, и `activePanel` может уже отличаться.
  const runPanelCommand = useCallback(
    (kind: PanelCommand['kind'], path?: string, side?: PanelSide) => {
      setPanelCommand((current) => ({ side: side ?? activePanel, kind, path, token: current.token + 1 }));
    },
    [activePanel],
  );

  /// Клавиши дока, которые док не исполняет сам (TC 3.2, #331 (б)). `deactivate` выключает
  /// режим и возвращает фокус списку источника: после скрытия дока фокус остался бы на
  /// `<body>`, и следующие стрелки не двигали бы курсор. `return` оставляет режим включённым
  /// и только отдаёт фокус назад — у донора так работает выход из окна по `Esc`, когда
  /// содержимое остаётся на экране. `next`/`prev` (донорские `n`/`p` окна Lister) шагают
  /// курсором панели-источника — показ следует за курсором, поэтому команда идёт панели, а не
  /// читается заново отсюда. `reload` (`F2`) поднимает счётчик перечитки этой поверхности.
  const handleQuickViewDockKey = useCallback(
    (action: QuickViewOwnerAction) => {
      const source = quickView?.side ?? activePanel;
      if (action === 'deactivate') {
        toggleQuickView();
      } else if (action === 'next') {
        runPanelCommand('file-next', undefined, source);
        return;
      } else if (action === 'prev') {
        runPanelCommand('file-prev', undefined, source);
        return;
      } else if (action === 'reload') {
        setDockReload((current) => current + 1);
        return;
      }
      focusQuickViewSource(source);
    },
    [activePanel, focusQuickViewSource, quickView, runPanelCommand, toggleQuickView],
  );

  /// Те же клавиши для отдельного окна (TC 3.2, #331 (в), (б)): у донора обе поверхности —
  /// одно и то же окно Lister, «which is also based on Lister», поэтому отказ развести их
  /// показал бы две разные клавиатуры на одном донорском списке. Отличается выключение:
  /// `Esc` и `q` закрывают окно, а не переключают режим дока.
  const handleQuickViewWindowKey = useCallback(
    (action: QuickViewOwnerAction) => {
      const source = quickWindow?.side ?? activePanel;
      if (action === 'deactivate') {
        toggleQuickWindow();
        return;
      }
      if (action === 'next') {
        runPanelCommand('file-next', undefined, source);
        return;
      }
      if (action === 'prev') {
        runPanelCommand('file-prev', undefined, source);
        return;
      }
      if (action === 'reload') {
        setWindowReload((current) => current + 1);
        return;
      }
      focusQuickViewSource(source);
    },
    [activePanel, focusQuickViewSource, quickWindow, runPanelCommand, toggleQuickWindow],
  );

  const otherSide: PanelSide = activePanel === 'left' ? 'right' : 'left';
  const targetPath = selections[otherSide].path;

  /// Живая ширина из перетаскивания ручки дока (TC 3.2, #331 (г)). Отдельная функция,
  /// потому что слушатели движения в доке переподписываются на каждую смену `onWidth`:
  /// инлайн-стрелка в разметке пересоздавала бы их на каждый такт мыши.
  const handleDockWidth = useCallback((px: number) => setDockWidth(px), []);

  /// «Вид → Сохранить ширину дока» (TC 3.2, #331 (г)): живое значение уходит в настройки
  /// тем же путём, что ширина колонки, — через `setQuickViewWidth` и `applySettings`,
  /// поэтому состояние, хранилище и журнал не расходятся. Строка команды отдельная,
  /// потому что `settingsSummary` называет ширину только когда она сохранена, а снять её
  /// — тоже действие, которое журнал обязан назвать.
  const saveDockWidth = useCallback(() => {
    applySettings(setQuickViewWidth(settings, dockWidth));
    addLog(quickViewSizeLog(dockWidth), 'info');
  }, [addLog, applySettings, dockWidth, settings]);

  /// «Вид → Вернуть ширину дока по панели» (TC 3.2, #331 (г)). Снимается и живое значение:
  /// оставленное вернулось бы на экран при следующем включении дока, хотя настройка
  /// говорит «по панели», — расхождение было бы видно сразу после `Ctrl+Q`.
  const resetDockWidth = useCallback(() => {
    applySettings(setQuickViewWidth(settings, null));
    setDockWidth(null);
    addLog(quickViewSizeLog(null), 'info');
  }, [addLog, applySettings, settings]);

  /// «Цвет вкладки» из контекстного меню вкладки (WINSCP 1.6, «Session color»): цвет кладётся на
  /// подпись подключения, поэтому все вкладки этого сеанса окрашены одинаково и держат цвет при
  /// переходах по каталогам. Правка идёт через `setSessionColors` и `applySettings` — состояние,
  /// хранилище и журнал настроек не расходятся ни на одном шаге. Отказ назван уровнем `warning`:
  /// пункт меню, молча не изменивший оформление, читается как сломанный (замер Этапа 197 —
  /// уровень стоит в атрибуте `data-log`, и текст без него проверялся бы на слово).
  const applySessionColor = useCallback(
    (path: string, id: string | null) => {
      const next = withSessionColor(settings.sessionColors, path, id);
      const key = sessionKey(path) ?? path;
      if (next.refusal) {
        addLog(`Цвет вкладки: ${next.refusal} — ${key}`, 'warning');
        return;
      }
      applySettings(setSessionColors(settings, next.map));
      addLog(`Цвет вкладки: ${key} — ${findSessionColor(id)?.label ?? 'без цвета'}`, 'info');
    },
    [addLog, applySettings, settings],
  );

  /// «Вид → Сохранить положение окна» (TC 3.2, #331 (г) шаг 2): донорская
  /// `Configuration/Save position`. Запись кладётся под подпись живого монитора, поэтому
  /// перетянутое на другой экран окно ищет свою позицию, а не чужую за границей видимости.
  /// Прямоугольник прогоняется через `fitGeometry` и здесь: сохранённая запись обязана быть
  /// законной, иначе на следующем старте восстанавливать будет нечего.
  const saveWindowGeometry = useCallback(async () => {
    const frame = await captureWindowFrame();
    if (!frame) {
      addLog(windowGeometrySaveLog(null), 'warning');
      return;
    }
    const fitted = fitGeometry(frame.geometry, frame.monitor);
    if (!fitted) {
      addLog(windowGeometrySaveLog(null, 'экран меньше минимального размера окна'), 'warning');
      return;
    }
    const key = monitorKey(frame.monitor);
    applySettings(setWindowGeometries(settings, rememberGeometry(settings.windowGeometries, key, fitted)));
    addLog(windowGeometrySaveLog(fitted), 'info');
  }, [addLog, applySettings, settings]);

  /// «Вид → Забыть сохранённые положения окон»: снимаются все записи, а не только текущей
  /// мыши — чистка нужна после переподключения мониторов, когда позиции перестали совпадать.
  /// Счётчик читается до очистки, иначе журнал сказал бы «снято записей: 0».
  const forgetWindowGeometries = useCallback(() => {
    const entries = Object.keys(settings.windowGeometries).length;
    applySettings(setWindowGeometries(settings, {}));
    addLog(windowGeometryForgetLog(entries), 'info');
  }, [addLog, applySettings, settings]);

  /// Восстановление кадра на старте (TC 3.2, #331 (г) шаг 2). Страж на ref обязателен:
  /// сохранение позиции меняет `settings.windowGeometries`, и без него окно прыгнуло бы на
  /// сохранённые границы посреди работы. Пустая карта молчит: первый запуск касается всех,
  /// а строка журнала на старте превратилась бы в шум; отказ назван, потому что пользователь
  /// именно что сохранял окно и ждёт его на прежнем месте.
  const geometryRestoredRef = useRef(false);
  useEffect(() => {
    if (!isTauri() || geometryRestoredRef.current) return;
    // Страж ставится до проверки пустоты: попытка восстановления — одна на сеанс. Иначе
    // первое сохранение на пустом профиле меняло бы карту, эффект запускался бы второй раз и
    // применял ровно тот кадр, который только что снял, а журнал писал бы вторую строку —
    // «сохранено» следом за «восстановлено» (замер мутконтроля 08.12.2026, кейс a15).
    geometryRestoredRef.current = true;
    const stored = settings.windowGeometries;
    if (Object.keys(stored).length === 0) return;
    void (async () => {
      try {
        const frame = await captureWindowFrame();
        if (!frame) {
          addLog(windowGeometryRestoreLog(null, 'оболочка не отдала экран'), 'warning');
          return;
        }
        const saved = stored[monitorKey(frame.monitor)];
        if (!saved) {
          addLog(windowGeometryRestoreLog(null, null), 'info');
          return;
        }
        const fitted = fitGeometry(saved, frame.monitor);
        if (!fitted) {
          addLog(windowGeometryRestoreLog(null, 'сохранённый прямоугольник не помещается на экран'), 'warning');
          return;
        }
        await applyWindowFrame(fitted);
        addLog(windowGeometryRestoreLog(fitted, null), 'info');
      } catch (error) {
        // Без строки в журнале отказ неотличим от «сохранили и молча проигнорировали».
        addLog(
          `положение окна не восстановлено: ${error instanceof Error ? error.message : String(error)}`,
          'warning',
        );
      }
    })();
  }, [addLog, settings.windowGeometries]);

  const refreshPanels = useCallback(() => setReloadToken((token) => token + 1), []);

  const openPanelTerminal = useCallback(async () => {
    const path = selections[activePanel].path;
    if (!path) {
      addLog('Терминал: в активной панели не открыт каталог', 'warning');
      return;
    }
    try {
      await openTerminal(path);
      addLog(`Терминал открыт: ${path}`, 'success');
    } catch (error) {
      addLog(`Терминал: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }, [activePanel, addLog, selections]);

  /// Внешний SSH-клиент (WINSCP 1.7, «Open in PuTTY»). Активная панель обязана показывать
  /// удалённый каталог: клиент подключается к адресу, а локальному диску адреса нет. Пустая
  /// строка настройки — штатный клиент площадки, тот же запуск, что у «Открыть терминал».
  /// Отказ называется журналом, иначе пункт меню и `Ctrl+P` выглядели бы неработающими.
  const openPanelSshClient = useCallback(async () => {
    const path = selections[activePanel].path;
    const plan = sshClientPlan(settings.sshClient, path);
    if (plan.refusal) {
      addLog(`SSH-клиент: ${plan.refusal}`, 'warning');
      return;
    }
    try {
      await openSshClient(path, plan.program, plan.args);
      addLog(
        `SSH-клиент открыт: ${plan.program || 'штатный клиент площадки'} (${path})`,
        'success',
      );
    } catch (error) {
      addLog(`SSH-клиент: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }, [activePanel, addLog, selections, settings.sshClient]);

  /// Устаревший список находок чинится правкой, а не перезагрузкой панелей: обход
  /// под фильтром стоит секунды, и пользователь мог выделить в нём строки.
  const routeSearchPatch = useCallback((patch: SearchPatch) => {
    if (patchIsNoop(patch)) return;
    setSearchPatch((previous) => ({ patch, token: (previous?.token ?? 0) + 1 }));
  }, []);

  const handleJobEvent = useCallback((event: JobEvent) => {
    const task = jobTasks.current.get(event.id);
    if (task && terminalJobStatuses.has(event.status)) jobTasks.current.delete(event.id);
    // Снимается только то, что задача гарантированно сделала со старыми путями.
    // Повтор терминального события (снимок после подписки) безопасен: уже снятых
    // строк в списке нет, а флаг неполноты идемпотентен.
    if (task && event.status === 'done') routeSearchPatch(patchFromTask(task));
    if (task && (event.status === 'failed' || event.status === 'cancelled')) {
      routeSearchPatch(stalePatch(task));
    }
    if (event.status === 'done') {
      event.warnings.slice(0, 3).forEach((warning) => addLog(warning, 'warning'));
      if (event.label === 'Хеш') {
        event.output.slice(0, 20).forEach((line) => addLog(line));
        if (event.output.length > 20) addLog(`SHA-256: показано 20 из ${event.output.length} строк`, 'warning');
      }
      // total — число внешних команд, а не файлов: rsync идёт одной командой
      // на тысячу объектов, и «объектов 1» вводило бы в заблуждение.
      addLog(`${event.label}: готово, шагов ${event.total}`, 'success');
      refreshPanels();
    } else if (event.status === 'failed') {
      event.errors.slice(0, 3).forEach((error) => addLog(error, 'error'));
      addLog(
        `${event.label}: ошибки — ${event.errors.length}; завершено шагов: ${event.succeeded} из ${event.total}`,
        'error',
      );
      refreshPanels();
    } else if (event.status === 'cancelled') {
      addLog(
        `${event.label}: отменено; завершено шагов: ${event.succeeded} из ${event.total}. Изменения завершённых шагов сохранены.`,
        'warning',
      );
      refreshPanels();
    }
  }, [addLog, refreshPanels, routeSearchPatch]);

  const handleJobIdle = useCallback((idle: JobIdleEvent) => {
    addLog(
      `${idle.label}: нет вывода ${idle.quietSeconds} с; задача продолжает работать, отмена — Esc`,
      'warning',
    );
  }, [addLog]);

  const handleJobError = useCallback((error: unknown) => {
    addLog(`Задачи: ${error instanceof Error ? error.message : String(error)}`, 'error');
  }, [addLog]);

  const { jobs, activeJob, pause, resume, cancel, finishFile } = useJobs(handleJobEvent, handleJobIdle, handleJobError);

  /// Выход при живой задаче (TC 3.12, #333 (а)). Подтверждение с числами, а не отказ и
  /// не тихое закрытие: донор описывает диалоги только для файловых действий
  /// (`.sandbox/tc-help/dlg_configconfirmation.htm`), а тихий выход бросал передачу на
  /// середине и оставлял процесс живым вне окна. Отказ держать пользователя в
  /// окне строже, чем нужно: остановка начатой передачи — законное действие.
  const stopLiveJobsAndQuit = useCallback(async (ids: string[]) => {
    try {
      // Останавливаем до уничтожения окна: `destroy()` не даёт задаче шанса дописать
      // шаг, а `cancel_job` в Rust поднимает сигнал процессу шага синхронно.
      await Promise.all(ids.map((id) => cancel(id)));
      await destroyAppWindow();
      addLog('Выход: задачи остановлены, окно закрыто', 'success');
    } catch (error) {
      addLog(`Выход: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }, [addLog, cancel]);

  /// `true` — выход отложен, пользователь видит подтверждение. Возврат нужен обоим
  /// входам: пункту меню, чтобы не звать `close()` второй раз, и слушателю окна,
  /// чтобы снять закрытие.
  const askQuit = useCallback(() => {
    const guard = quitGuard(jobs);
    if (!guard.ask) return false;
    setDialog({
      kind: 'choice',
      title: 'Выход при активных задачах',
      message: guard.message,
      actions: [
        {
          label: 'Закрыть и остановить',
          danger: true,
          onSubmit: () => void stopLiveJobsAndQuit(guard.ids),
        },
      ],
    });
    return true;
  }, [jobs, setDialog, stopLiveJobsAndQuit]);

  /// «Закрыть» — донорский выход: «ALT+F4 Exit | Minimize
  /// (with option MinimizeOnClose in wincmd.ini)» (`.sandbox/tc-help/keyboard.htm`) и
  /// «Closes Total Commander and saves the current directories to the file wincmd.ini»
  /// (`.sandbox/tc-help/proc_quit.htm`). Отдельного шага сохранения перед закрытием нет:
  /// каталоги и вкладки панелей пишутся в `localStorage` при каждом изменении, поэтому
  /// строка журнала называет уже сделанное, а не обещает его сделать.
  const quitApp = useCallback(async () => {
    if (!isTauri()) {
      addLog('Закрытие окна доступно только в собранном приложении: в демо-режиме вкладку закрывает браузер', 'warning');
      return;
    }
    if (askQuit()) return;
    try {
      await closeAppWindow();
      addLog('Выход: каталоги и вкладки панелей сохранены', 'success');
    } catch (error) {
      addLog(`Выход: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }, [addLog, askQuit]);

  /// Слушатель закрытия окна: крестик, `Alt+F4` и `Cmd+Q` обязаны пройти через тот же
  /// страж, что и пункт меню, иначе сочетание клавиш осталось бы дырявым входом. Ref
  /// держит свежее замыкание: `onCloseRequested` регистрируется один раз при монтаже,
  /// а список задач меняется на каждом событии передачи.
  const askQuitRef = useRef(askQuit);
  useEffect(() => {
    askQuitRef.current = askQuit;
  }, [askQuit]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    void (async () => {
      try {
        unsubscribe = await onAppCloseRequested(() => askQuitRef.current());
        if (disposed) unsubscribe();
      } catch (error) {
        // Без слушателя закрытие идёт мимо стража — об этом обязано сказать окно журнала.
        addLog(
          `Выход: закрытие окна не перехвачено — ${error instanceof Error ? error.message : String(error)}`,
          'warning',
        );
      }
    })();
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [addLog]);

  /// Сохранение профиля запроса (TC 2.5, страница «Search: Load/Save»). Список
  /// читается из ref, а не из замыкания: диалог открыт, профиль сохранён, и второе
  /// сохранение того же сеанса обязано видеть первый, иначе оно вернуло бы в
  /// хранилище список без него.
  const saveSearchPreset = useCallback((name: string, draft: SearchDraft) => {
    const outcome = addPreset(searchPresetsRef.current, name, draft);
    if (outcome.kind !== 'ok') {
      addLog(`Поиск: профиль не сохранён — ${PRESET_REFUSAL[outcome.kind]}`, 'warning');
      return;
    }
    setSearchPresets(outcome.list);
    addLog(`Поиск: профиль «${outcome.preset.name}» сохранён`, 'success');
  }, [addLog]);

  /// Удаление профиля: имя приходит вместе с ключом от чипа, а не ищется по списку —
  /// поиск без попадания дал бы ветку, которую интерфейс не производит (правило
  /// наблюдаемого следствия). `removePreset` идемпотентен, поэтому повторный клик
  /// ничего не ломает.
  const deleteSearchPreset = useCallback((id: string, name: string) => {
    setSearchPresets(removePreset(searchPresetsRef.current, id));
    addLog(`Поиск: профиль «${name}» удалён`, 'info');
  }, [addLog]);

  /// Сохранение набора условий окна группы (TC 1.5, #347 (в)). Список читается из
  /// состояния, а не из ref: панель получает его пропом и перерисовывается на каждое
  /// изменение, поэтому второй вызов видит первый без зеркала.
  const saveMarkPreset = useCallback((name: string, draft: MarkGroupDraft) => {
    const outcome = addMarkPreset(markPresets, name, draft);
    if (outcome.kind !== 'ok') {
      addLog(`Группа: набор не сохранён — ${MARK_PRESET_REFUSAL[outcome.kind]}`, 'warning');
      return;
    }
    setMarkPresets(outcome.list);
    addLog(`Группа: набор «${outcome.preset.name}» сохранён`, 'success');
  }, [addLog, markPresets]);

  /// Удаление набора: имя приходит от чипа вместе с ключом — строка журнала называет
  /// снятый набор, а не ищет его по списку (правило наблюдаемого следствия).
  const deleteMarkPreset = useCallback((id: string, name: string) => {
    setMarkPresets(removeMarkPreset(markPresets, id));
    addLog(`Группа: набор «${name}» удалён`, 'info');
  }, [addLog, markPresets]);

  /// Диалог «Расширенный поиск» (строка 2.5 плана TC, `Alt+F7`). Условия собирает
  /// модалка, а обход запускает панель: только ей известны id запроса, пакеты и
  /// отмена. `prefill` приходит из заголовка результата — «Изменить условия».
  const askAdvancedSearch = useCallback((prefill?: SearchRequest) => {
    const side = activePanel;
    const neighbor = side === 'left' ? 'right' : 'left';
    const current = selections[side].path;
    const defaultRoots = current ? [current] : [];
    const request: SearchRequest = prefill ?? {
      roots: defaultRoots,
      query: '',
      showHidden,
      filter: emptySearchFilter(),
    };
    const candidates = [
      ...(selections[neighbor].path && selections[neighbor].path !== current
        ? [{ label: 'соседняя панель', path: selections[neighbor].path }]
        : []),
      ...bookmarks.slice(0, 6).map((bookmark) => ({ label: bookmark.label, path: bookmark.path })),
    ];
    setDialog({
      kind: 'search',
      title: 'Расширенный поиск',
      draft: requestToDraft(request, defaultRoots),
      candidates,
      presets: () => searchPresetsRef.current,
      onSavePreset: saveSearchPreset,
      onDeletePreset: deleteSearchPreset,
      onSubmit: (payload) => {
        if (payload.roots.length === 0) {
          addLog('Поиск: не задано ни одного каталога', 'warning');
          return;
        }
        setSearchCommand((previous) => ({ side, request: payload, token: (previous?.token ?? 0) + 1 }));
        addLog(`Поиск: ${payload.roots.join(' + ')}${payload.query ? ` · ${payload.query}` : ''}`);
      },
    });
  }, [activePanel, addLog, bookmarks, deleteSearchPreset, saveSearchPreset, selections, setDialog, showHidden]);

  const startTask = useCallback(
    async (task: Task, description: string) => {
      try {
        // Снимок отметки до операции (TC 1.5, #348): сторона — та панель, которая была
        // активной, когда операцию запросили. Диалог держит свой `startTask`, поэтому
        // смена фокуса, пока он открыт, снимок в чужую панель не уводит.
        if (isFileOperation(task)) runPanelCommand('auto-save-selection');
        // `description` идёт и в журнал, и в задачу: панель задач обязана показывать
        // то же имя объекта, что пользователь видит в строке лога (#213).
        const id = await runTask(task, description);
        // Правка списка находок строится из контракта задачи: событие задачи несёт
        // подписи и счётчики, но не пути, поэтому соответствие запоминается здесь.
        if (id) jobTasks.current.set(id, task);
        addLog(activeJob ? `${description} · добавлено в очередь` : `${description} · запущено`);
      } catch (error) {
        addLog(`${description}: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [activeJob, addLog, runPanelCommand],
  );

  const openKnownDirectory = useCallback(
    async (kind: string, label: string) => {
      try {
        const path = await knownDirectory(kind);
        if (!path) {
          addLog(`${label}: каталог не найден`, 'warning');
          return;
        }
        runPanelCommand('open', path);
      } catch (error) {
        addLog(`${label}: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [addLog, runPanelCommand],
  );

  /// WINSCP 1.5, донорское подменю «Go To» (https://winscp.net/eng/docs/ui_commander_menu).
  /// «На уровень вверх» дискаунтируется в `runPanelCommand('up')`: родительский путь и отказ
  /// на корне знает только панель, а у пункта и у `Backspace` обязан быть один владелец.
  /// Остальные три перехода считают путь приложениями: корень — свойство строки пути, домашний
  /// каталог — свойство источника (сервер или площадка), «другая панель» — живая строка соседа.
  const goToRoot = useCallback(() => {
    const current = selections[activePanel].path;
    if (!current) {
      addLog('Перейти: в активной панели не открыт каталог', 'warning');
      return;
    }
    const root = rootDirectory(current);
    if (!root) {
      addLog(`Перейти: ${current} уже корневой каталог`, 'warning');
      return;
    }
    runPanelCommand('open', root);
  }, [activePanel, addLog, runPanelCommand, selections]);

  /// «Home Directory»: локальная панель идёт в домашний каталог пользователя, SSH-панель —
  /// в домашний каталог сервера. Для сервера путь отдаётся в форме `хост:` — того же входа,
  /// что строка адреса: панель сама спросит у бэкенда home и назовёт отказ, если не получит.
  const goToHome = useCallback(async () => {
    const current = selections[activePanel].path;
    const host = remoteHostOf(current);
    if (host) {
      runPanelCommand('open', `${host}:`);
      return;
    }
    await openKnownDirectory('home', 'Домашняя папка');
  }, [activePanel, openKnownDirectory, runPanelCommand, selections]);

  /// «Path from Other Panel»: активная панель открывается на каталоге соседней. Каталог
  /// берётся из живой выдачи панели, а не из журнала вкладок, иначе переход уехал бы по
  /// пути, который сосед показывал до входа в другой каталог.
  const goToOtherPanelPath = useCallback(() => {
    const path = selections[otherSide].path;
    if (!path) {
      addLog('Перейти: в другой панели не открыт каталог', 'warning');
      return;
    }
    runPanelCommand('open', path);
  }, [addLog, otherSide, runPanelCommand, selections]);

  /// Зеркалирование навигации панелей (WINSCP 1.9, «Synchronize Browsing»). Режим переключают
  /// два входа — пункт меню и донорская `Ctrl+Alt+B`, — и обе ведут сюда, иначе меню и клавиша
  /// разошлись бы по состоянию. Значение ложится в хранилище: у донора состояние живёт на сайт
  /// и переживает запуск (https://winscp.net/eng/docs/task_navigate), здесь оно одно на обе
  /// панели, потому что объекта «сайт» с профилем поведения ещё нет.
  const toggleSyncBrowse = useCallback(() => {
    if (singlePanel) {
      addLog('Синхронизация навигации: включите две панели', 'warning');
      return;
    }
    const next = !settings.syncBrowse;
    applySettings(setSyncBrowse(settings, next));
    addLog(next
      ? 'Синхронизация навигации: включена — вторая панель повторяет вход и подъём'
      : 'Синхронизация навигации: выключена — панели ходят сами по себе');
  }, [addLog, applySettings, settings, singlePanel]);

  /// Прежние пути панелей: шаг навигации виден только в паре «откуда → куда», а выдача панели
  /// приходит уже новым путём.
  const browsePathsRef = useRef<Record<PanelSide, string>>({ left: '', right: '' });
  /// Защита от эха: команда приёмнику меняет его собственный путь, и без метки приёмник повёл
  /// бы назад панель-источник — тот же вход, применённый второй раз. Метка снимается на первом
  /// же ответе этой стороны, иначе отказ приёмника заглушил бы его следующую навигацию.
  const browseEchoRef = useRef<{ side: PanelSide; path: string } | null>(null);

  /// Эффект следит за обоими путями и зеркалит тот, что изменился. Ведущая — панель, которая
  /// двигалась, а не активная: у донора приёмник едет за источником в обеих сторонах.
  /// Переносится изменение, а не цель (пример донора: `/public_html` → `/public_html/wiki`
  /// открывает `D:\\documents\\www\\wiki`), поэтому прыжок на закладку, вкладку или в корень
  /// направления не имеет и приёмника не касается.
  useEffect(() => {
    const paths: Record<PanelSide, string> = { left: selections.left.path, right: selections.right.path };
    const previous = browsePathsRef.current;
    browsePathsRef.current = paths;
    if (!settings.syncBrowse || singlePanel) return;
    const follow = (side: PanelSide) => {
      const from = previous[side];
      const to = paths[side];
      // Первый листинг стороны — не навигация: из пустого пути направление не выводится.
      if (!from || from === to) return;
      const other: PanelSide = side === 'left' ? 'right' : 'left';
      const echo = browseEchoRef.current;
      if (echo && echo.side === side) {
        browseEchoRef.current = null;
        if (sameBrowsePath(echo.path, to)) return;
      }
      const otherName = other === 'left' ? 'левая' : 'правая';
      const step = browseStep(from, to);
      const target = mirroredBrowsePath(paths[other], step);
      if (target === null) {
        addLog(
          `Синхронизация навигации: ${browseRefusal(step, paths[other])} — ${otherName} панель осталась на ${paths[other] || 'пусто'}`,
          'warning',
        );
        return;
      }
      browseEchoRef.current = { side: other, path: target };
      runPanelCommand('open', target, other);
      addLog(`Синхронизация навигации: ${otherName} панель следует за ${side === 'left' ? 'левой' : 'правой'} — ${target}`);
    };
    follow('left');
    follow('right');
  }, [addLog, runPanelCommand, selections.left.path, selections.right.path, settings.syncBrowse, singlePanel]);

  const askAddBookmark = useCallback(() => {
    const path = selections[activePanel].path;
    if (!path) {
      addLog('Закладка: в активной панели не открыт каталог', 'warning');
      return;
    }
    setDialog({
      kind: 'prompt',
      title: 'Добавить закладку',
      label: 'Название',
      initial: baseName(path),
      submitLabel: 'Добавить',
      onSubmit: (label) => {
        const id = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `bookmark-${Date.now()}`;
        setBookmarks((current) => [...current, { id, label, path }]);
        addLog(`Закладка добавлена: ${label}`, 'success');
      },
    });
  }, [activePanel, addLog, selections]);

  const askBookmarkFile = useCallback(
    (importing: boolean) => {
      setDialog({
        kind: 'prompt',
        title: importing ? 'Импорт закладок' : 'Экспорт закладок',
        label: importing ? 'Путь к JSON-файлу' : 'Путь к JSON-файлу (существующий файл будет заменён)',
        initial: importing ? '' : 'bookmarks.json',
        submitLabel: importing ? 'Импортировать' : 'Экспортировать',
        onSubmit: async (path) => {
          try {
            if (importing) {
              const imported = await importBookmarks(path);
              setBookmarks(imported);
              addLog(`Закладки импортированы: ${imported.length}`, 'success');
            } else {
              await exportBookmarks(path, bookmarks);
              addLog(`Закладки экспортированы: ${bookmarks.length}`, 'success');
            }
          } catch (error) {
            addLog(`Закладки: ${error instanceof Error ? error.message : String(error)}`, 'error');
          }
        },
      });
    },
    [addLog, bookmarks],
  );

  const openEntry = useCallback(
    (entry: FileEntry) => {
      if (entry.isDir) {
        runPanelCommand('open', entry.path);
        return;
      }
      if (isRemotePath(entry.path)) {
        addLog(`Открыть: удалённые файлы пока только просматриваются`, 'warning');
        return;
      }
      void startTask({ kind: 'open', path: entry.path }, `Открыть: ${entry.name}`);
    },
    [runPanelCommand, startTask],
  );

  const askOpen = useCallback(async () => {
    const selection = selections[activePanel];
    if (selection.scope && selection.scope.total !== 1) {
      addLog('Открыть: для всего каталога выделите один объект', 'warning');
      return;
    }
    const entries = await resolveSelection(selection);
    if (!entries) return;
    if (entries.length !== 1) {
      addLog('Открыть: выделите один объект', 'warning');
      return;
    }
    openEntry(entries[0]);
  }, [activePanel, addLog, openEntry, resolveSelection, selections]);

  const askReveal = useCallback(async () => {
    const selection = selections[activePanel];
    if (selection.scope && selection.scope.total !== 1) {
      addLog('Показать в проводнике: выделите один объект', 'warning');
      return;
    }
    const entries = await resolveSelection(selection);
    if (!entries) return;
    if (entries.length !== 1) {
      addLog('Показать в проводнике: выделите один объект', 'warning');
      return;
    }
    const entry = entries[0];
    if (isRemotePath(entry.path)) {
      addLog('Показать в проводнике: удалённый объект недоступен локально', 'warning');
      return;
    }
    void startTask({ kind: 'reveal', path: entry.path }, `Показать: ${entry.name}`);
  }, [activePanel, addLog, resolveSelection, selections, startTask]);

  const askHash = useCallback(async (algorithm: string = DEFAULT_HASH_ALGORITHM) => {
    const label = hashLabel(algorithm);
    const entries = await resolveSelection(selections[activePanel]);
    if (!entries) return;
    if (entries.length === 0) {
      addLog(`${label}: сначала выделите файлы`, 'warning');
      return;
    }
    if (entries.some((entry) => entry.isDir || isRemotePath(entry.path))) {
      addLog(`${label}: выделите только локальные файлы`, 'warning');
      return;
    }
    const paths = entries.map((entry) => entry.path);
    void startTask({ kind: 'hash', paths, algorithm }, `${label}: ${shortList(entries)}`);
  }, [activePanel, addLog, resolveSelection, selections, startTask]);

  const runTransfer = useCallback(
    (
      entries: FileEntry[],
      destination: string,
      move: boolean,
      overwrite: boolean,
      base: string,
      renamed: TransferName[] = [],
    ) => {
      const sources = entries.map((entry) => entry.path);
      void startTask(
        { kind: move ? 'move' : 'copy', sources, destination, overwrite, base, renamed },
        `${move ? 'Переместить' : 'Скопировать'}: ${shortList(entries)} → ${destination}`,
      );
    },
    [startTask],
  );

  const confirmTransfer = useCallback(
    (
      entries: FileEntry[],
      destination: string,
      move: boolean,
      overwrite: boolean,
      capacity?: TransferCapacity,
      base = '',
      renamed: TransferName[] = [],
    ) => {
      const label = move ? 'Переместить' : 'Скопировать';
      setDialog({
        kind: 'confirm',
        danger: move || overwrite,
        title: `${label}?`,
        message: `${shortList(entries)} · ${formatCount(entries.length)} → ${destination}. ${
          overwrite ? 'Совпадающие объекты будут заменены.' : 'Существующие объекты не будут перезаписаны.'
        }${base ? ' Подпапки источника будут сохранены.' : ''}${
          renamed.length > 0 ? ' Часть объектов получит новое имя.' : ''
        }${capacitySummary(capacity)}`,
        submitLabel: label,
        onSubmit: () => runTransfer(entries, destination, move, overwrite, base, renamed),
      });
    },
    [runTransfer],
  );

  // Пред-проверка передачи асинхронная и идёт до появления диалога: без
  // флага повтор F5 или перетаскивание во время проверки поднимало бы второй
  // диалог, и одна операция запускалась дважды.
  const pendingPreflightRef = useRef(false);

  const runTransferChecks = useCallback(
    async (entries: FileEntry[], destination: string, move: boolean, base: string) => {
      const label = move ? 'Переместить' : 'Скопировать';
      let preflight: Awaited<ReturnType<typeof prepareTransfer>>;
      try {
        preflight = await prepareTransfer(
          entries.map((entry) => entry.path),
          destination,
          move,
          base,
        );
      } catch (error) {
        addLog(`${label}: ${error instanceof Error ? error.message : String(error)}`, 'error');
        return;
      }

      const blocked = new Set(preflight.blocked.map((entry) => entry.source));
      preflight.blocked.forEach((entry) => {
        const name = entries.find((candidate) => candidate.path === entry.source)?.name ?? entry.source;
        addLog(`${label}: ${name} пропущен — ${entry.reason}`, 'warning');
      });
      const eligible = entries.filter((entry) => !blocked.has(entry.path));
      if (eligible.length === 0) return;

      let capacity: TransferCapacity | undefined;
      try {
        capacity = await checkTransferCapacity(
          eligible.map((entry) => entry.path),
          destination,
          move,
        );
        capacity.warnings.forEach((warning) => addLog(`${label}: ${warning}`, 'warning'));
        if (capacity.blockedReason) {
          addLog(`${label}: ${capacity.blockedReason}`, 'error');
          return;
        }
      } catch (error) {
        addLog(`${label}: проверка места пропущена — ${error instanceof Error ? error.message : String(error)}`, 'warning');
      }

      const conflicts = preflight.conflicts;
      if (conflicts.length === 0) {
        confirmTransfer(eligible, destination, move, false, capacity, base);
        return;
      }

      setDialog({
        kind: 'conflict',
        title: `Имена уже заняты · ${formatCount(conflicts.length)}`,
        destination,
        conflicts,
        // Решение по каждому имени приходит из панели: «пропущенные» объекты
        // снимаются с операции, «заменить» даёт перезапись, «новое имя» уезжает
        // полем `renamed`. Остальные объекты (без конфликта) идут всегда, иначе
        // половина выделения исчезла бы молча.
        onApply: (decisions) => {
          setDialog(null);
          const dropped = new Set(
            decisions.filter((decision) => decision.action === 'skip').map((decision) => decision.source),
          );
          const kept = eligible.filter((entry) => !dropped.has(entry.path));
          if (kept.length === 0) {
            addLog(`${label}: все выбранные объекты уже в приёмнике`, 'warning');
            return;
          }
          const renamed: TransferName[] = decisions
            .filter((decision) => decision.action === 'rename' && decision.name)
            .map((decision) => ({ source: decision.source, name: decision.name ?? '' }));
          const overwrite = decisions.some((decision) => decision.action === 'overwrite');
          confirmTransfer(kept, destination, move, overwrite, capacity, base, renamed);
        },
      });
    },
    [addLog, confirmTransfer],
  );

  /// Одна операция = одна пред-проверка. Флаг снят только когда диалог уже
  /// открыт: пока асинхронные проверки идут, повтор F5 или перетаскивание обязан
  /// игнорироваться, иначе одна операция запускается дважды.
  const runChecksGuarded = useCallback(
    async (entries: FileEntry[], destination: string, move: boolean, base: string) => {
      const label = move ? 'Переместить' : 'Скопировать';
      if (pendingPreflightRef.current) {
        addLog(`${label}: проверка уже выполняется, дождитесь подтверждения`, 'warning');
        return;
      }
      pendingPreflightRef.current = true;
      try {
        await runTransferChecks(entries, destination, move, base);
      } finally {
        pendingPreflightRef.current = false;
      }
    },
    [addLog, runTransferChecks],
  );

  /// TC 2.3 «Keep relative paths»: вопрос появляется только когда часть объектов
  /// лежит глубже общего каталога. Если все объекты из одной папки, относительный
  /// путь совпадает с именем файла, и спрашивать не о чем.
  const askStructure = useCallback(
    (entries: FileEntry[], run: (base: string) => void) => {
      const base = structureBase(entries);
      if (!base) {
        run('');
        return;
      }
      setDialog({
        kind: 'choice',
        title: 'Сохранить структуру каталогов?',
        message: `Объекты взяты из подкаталогов ${base}. Сохранять подпапки в приёмнике или положить всё рядом?`,
        actions: [
          { label: 'Сохранять подпапки', onSubmit: () => run(base) },
          { label: 'Только имена', onSubmit: () => run('') },
        ],
      });
    },
    [setDialog],
  );

  const transferEntries = useCallback(
    (entries: FileEntry[], destination: string, move: boolean) => {
      const label = move ? 'Переместить' : 'Скопировать';
      if (entries.length === 0) {
        addLog(`${label}: сначала выделите объект`, 'warning');
        return;
      }
      if (!destination) {
        addLog(`${label}: в панели-приёмнике не открыт каталог`, 'warning');
        return;
      }
      askStructure(entries, (base) => void runChecksGuarded(entries, destination, move, base));
    },
    [addLog, askStructure, runChecksGuarded],
  );

  /// Перетаскивание (TC 1.6, #254 (г)): панель-источник отдаёт скоуп «выделен весь
  /// каталог». Строки загруженной страницы — не вся отметка, и без развёртки
  /// уехала бы её часть, причём выглядела бы целым: приёмник не знает, сколько
  /// объектов отмечено на других страницах. Развёртка та же, что у меню и F5/F6.
  const transferDropped = useCallback(
    async (entries: FileEntry[], destination: string, move: boolean, scope?: DragScope) => {
      const label = move ? 'Переместить' : 'Скопировать';
      if (!scope || scope.total <= entries.length) {
        transferEntries(entries, destination, move);
        return;
      }
      let expanded: FileEntry[];
      try {
        expanded = await expandSelection(scope.path, scope);
      } catch (error) {
        addLog(`${label}: ${error instanceof Error ? error.message : String(error)}`, 'error');
        return;
      }
      if (expanded.length === 0) {
        addLog(`${label}: выделенный каталог стал пуст — перетаскивание снято`, 'warning');
        return;
      }
      addLog(
        `${label}: перетаскивание берёт весь каталог — ${formatCount(expanded.length)}`,
        'info',
      );
      transferEntries(expanded, destination, move);
    },
    [addLog, transferEntries],
  );

  /// TC 2.3 Multicopy: одна задача на каждый выделенный каталог приёмника — так
  /// же, как это делает фоновый менеджер копирования Total Commander. Проверка
  /// идёт для каждой пары «источники → приёмник», а решение о перезаписи одно на
  /// всю выкладку: иначе диалог повторялся бы по числу папок.
  const runMulticopy = useCallback(
    async (entries: FileEntry[], destinations: string[], base: string) => {
      interface Leg {
        destination: string;
        eligible: FileEntry[];
        conflicts: number;
      }
      const legs: Leg[] = [];
      for (const destination of destinations) {
        let preflight: Awaited<ReturnType<typeof prepareTransfer>>;
        try {
          preflight = await prepareTransfer(
            entries.map((entry) => entry.path),
            destination,
            false,
            base,
          );
        } catch (error) {
          addLog(`Скопировать → ${destination}: ${error instanceof Error ? error.message : String(error)}`, 'error');
          continue;
        }
        const blocked = new Set(preflight.blocked.map((item) => item.source));
        preflight.blocked.forEach((item) => {
          const name = entries.find((candidate) => candidate.path === item.source)?.name ?? item.source;
          addLog(`Скопировать → ${destination}: ${name} пропущен — ${item.reason}`, 'warning');
        });
        const eligible = entries.filter((entry) => !blocked.has(entry.path));
        if (eligible.length === 0) continue;
        try {
          const capacity = await checkTransferCapacity(
            eligible.map((entry) => entry.path),
            destination,
            false,
          );
          capacity.warnings.forEach((warning) => addLog(`Скопировать → ${destination}: ${warning}`, 'warning'));
          if (capacity.blockedReason) {
            addLog(`Скопировать → ${destination}: ${capacity.blockedReason}`, 'error');
            continue;
          }
        } catch (error) {
          addLog(
            `Скопировать → ${destination}: проверка места пропущена — ${
              error instanceof Error ? error.message : String(error)
            }`,
            'warning',
          );
        }
        legs.push({ destination, eligible, conflicts: preflight.conflicts.length });
      }
      if (legs.length === 0) return;
      const conflicts = legs.reduce((total, leg) => total + leg.conflicts, 0);
      const submit = (overwrite: boolean) =>
        legs.forEach((leg) => runTransfer(leg.eligible, leg.destination, false, overwrite, base));
      if (conflicts === 0) {
        // Диалог «Скопировать во все папки?» уже был подтверждением: второй
        // вопрос нужен только там, где есть что перезаписывать.
        submit(false);
        return;
      }
      setDialog({
        kind: 'choice',
        title: 'Имена уже заняты',
        message: `${formatCount(conflicts)} занято в ${formatNumber(legs.length)} приёмниках. Перезаписать во всех или пропустить?`,
        actions: [
          { label: 'Перезаписать', danger: true, onSubmit: () => submit(true) },
          { label: 'Пропустить', onSubmit: () => submit(false) },
        ],
      });
    },
    [addLog, runTransfer, setDialog],
  );

  const transfer = useCallback(
    async (move: boolean) => {
      const label = move ? 'Переместить' : 'Скопировать';
      if (singlePanel) {
        addLog(`${label}: включите две панели`, 'warning');
        return;
      }
      const selection = selections[activePanel];
      if (selection.scope && selection.scope.total === 0) {
        addLog(`${label}: в выделении нет объектов`, 'warning');
        return;
      }
      const entries = await resolveSelection(selection);
      if (!entries) return;
      if (entries.length === 0) {
        addLog(`${label}: сначала выделите объект в активной панели`, 'warning');
        return;
      }
      if (!targetPath) {
        addLog(`${label}: во второй панели не открыт каталог`, 'warning');
        return;
      }
      // TC 2.3 Multicopy: если в панели-приёмнике выделено несколько папок, TC
      // предлагает выложить объекты в каждую. Перемещение так не работает —
      // объект мог бы оказаться в двух приёмниках одновременно.
      const targets = move ? [] : multicopyTargets(selections[otherSide].entries);
      if (targets.length > 0) {
        setDialog({
          kind: 'choice',
          title: 'Скопировать во все папки?',
          message: `${shortList(entries)} · ${formatCount(entries.length)} → ${formatNumber(targets.length)} выделенных папок: ${targets
            .map((path) => baseName(path))
            .join(', ')}.`,
          actions: [
            {
              label: `Во все ${formatNumber(targets.length)} папки`,
              onSubmit: () => askStructure(entries, (base) => void runMulticopy(entries, targets, base)),
            },
            { label: 'Только в текущую', onSubmit: () => void transferEntries(entries, targetPath, move) },
          ],
        });
        return;
      }
      await transferEntries(entries, targetPath, move);
    },
    [
      activePanel,
      addLog,
      askStructure,
      otherSide,
      resolveSelection,
      runMulticopy,
      selections,
      setDialog,
      singlePanel,
      targetPath,
      transferEntries,
    ],
  );

  const selectionsRef = useRef(selections);
  const transferEntriesRef = useRef(transferEntries);
  selectionsRef.current = selections;
  transferEntriesRef.current = transferEntries;

  const putSelectionOnClipboard = useCallback((move: boolean) => {
    const selection = selections[activePanel];
    const count = selection.scope?.total ?? selection.entries.length;
    if (count === 0) {
      addLog('Буфер обмена: сначала выделите объекты', 'warning');
      return;
    }
    setFileClipboard({ selection, move });
    addLog(
      `Буфер: ${selection.scope ? 'все объекты' : shortList(selection.entries)} · ${formatCount(count)} · ${
        move ? 'перемещение' : 'копирование'
      }`,
      'success',
    );
  }, [activePanel, addLog, selections]);

  const pasteClipboard = useCallback(async () => {
    if (!fileClipboard) {
      addLog('Буфер обмена: буфер пуст', 'warning');
      return;
    }
    if (singlePanel) {
      addLog('Буфер обмена: включите две панели', 'warning');
      return;
    }
    if (!targetPath) {
      addLog('Буфер обмена: вторая панель не открыта', 'warning');
      return;
    }
    const entries = await resolveSelection(fileClipboard.selection);
    if (!entries) return;
    if (entries.length === 0) {
      addLog('Буфер обмена: в выборе нет объектов', 'warning');
      return;
    }
    const move = fileClipboard.move;
    await transferEntries(entries, targetPath, move);
    if (move) {
      // Перемещение забирает объекты из источника, поэтому буфер гаснет сразу
      // после запуска: повторная вставка дала бы вторую операцию над уже
      // отсутствующими путями.
      setFileClipboard(null);
      addLog('Буфер: перемещение запущено, буфер очищен', 'info');
    }
  }, [addLog, fileClipboard, resolveSelection, singlePanel, targetPath, transferEntries]);

  useEffect(() => {
    // На Windows WebView2 drag-drop handler отключён ради внутреннего HTML5 DnD.
    if (!isTauri() || /Windows/i.test(navigator.userAgent)) return;
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    void (async () => {
      try {
        const scaleFactor = await getCurrentWindow().scaleFactor();
        unsubscribe = await getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) return;
          const payload = event.payload;
          if (payload.type === 'leave') {
            setExternalDropSide(null);
            return;
          }
          const position = payload.position.toLogical(scaleFactor);
          const side = panelSideAtPoint(position.x, position.y);
          if (payload.type === 'enter' || payload.type === 'over') {
            setExternalDropSide(side);
            return;
          }
          setExternalDropSide(null);
          if (!side) return;
          const destination = selectionsRef.current[side].path;
          if (!destination) {
            addLog('Drag & Drop: в панели-приёмнике не открыт каталог', 'warning');
            return;
          }
          const entries = entriesFromDroppedPaths(payload.paths);
          if (entries.length > 0) void transferEntriesRef.current(entries, destination, false);
        });
        if (disposed) {
          unsubscribe();
          unsubscribe = null;
        }
      } catch (error) {
        if (!disposed) addLog(`Drag & Drop: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    })();
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [addLog]);

  const askDelete = useCallback(
    async (permanent: boolean) => {
      const entries = await resolveSelection(selections[activePanel]);
      if (!entries) return;
      if (entries.length === 0) {
        addLog('Удалить: сначала выделите объект', 'warning');
        return;
      }
      if (entries.some((entry) => isRemotePath(entry.path)) && !permanent) {
        addLog('Удалить: у SSH-сервера пока нет корзины; используйте Shift+Delete для явного удаления', 'warning');
        return;
      }
      const paths = entries.map((entry) => entry.path);
      const summary = shortList(entries);
      setDialog({
        kind: 'confirm',
        danger: true,
        title: permanent ? 'Удалить с диска?' : 'Переместить в корзину?',
        message: `${summary} · ${formatCount(paths.length)}. ${
          permanent ? 'Объекты будут удалены безвозвратно.' : 'Объекты вернутся из корзины операционной системы.'
        }`,
        submitLabel: permanent ? 'Удалить' : 'В корзину',
        onSubmit: () => void startTask({ kind: 'delete', paths, permanent }, `Удалить: ${summary}`),
      });
    },
    [activePanel, addLog, resolveSelection, selections, startTask],
  );

  const askRename = useCallback(async () => {
    const selection = selections[activePanel];
    if (selection.scope && selection.scope.total !== 1) {
      addLog('Переименовать: выделите один объект', 'warning');
      return;
    }
    const entries = await resolveSelection(selection);
    if (!entries) return;
    if (entries.length !== 1) {
      addLog('Переименовать: выделите один объект', 'warning');
      return;
    }
    const entry = entries[0];
    const base = directoryOf(entry.path);
    const runRename = (name: string, overwrite: boolean) => {
      const to = joinPath(base, name);
      void startTask(
        { kind: 'rename', from: entry.path, to, overwrite },
        `Переименовать ${entry.name} → ${name}`,
      );
    };
    const confirmRename = (name: string, overwrite: boolean) => {
      setDialog({
        kind: 'confirm',
        danger: overwrite,
        title: 'Переименовать?',
        message: `${entry.name} → ${name}. ${overwrite ? 'Существующий объект будет заменён.' : 'Новое имя должно быть свободно.'}`,
        submitLabel: 'Переименовать',
        onSubmit: () => runRename(name, overwrite),
      });
    };
    setDialog({
      kind: 'prompt',
      title: 'Переименовать',
      label: `Новое имя для «${entry.name}»`,
      initial: entry.name,
      submitLabel: 'Переименовать',
      closeOnSubmit: false,
      onSubmit: async (name) => {
        if (/[\\/]/.test(name)) {
          addLog('Имя не должно содержать путь', 'error');
          return;
        }
        const to = joinPath(base, name);
        try {
          const preflight = await prepareRename(entry.path, to);
          if (preflight.same) {
            addLog('Переименовать: имя не изменилось', 'warning');
            setDialog(null);
            return;
          }
          if (!preflight.compatible) {
            addLog('Переименовать: в назначении объект другого типа', 'error');
            setDialog(null);
            return;
          }
          if (!preflight.exists) {
            confirmRename(name, false);
            return;
          }
          setDialog({
            kind: 'choice',
            title: 'Имя уже занято',
            message: `${to} уже существует. Перезаписать этот объект?`,
            actions: [
              {
                label: 'Перезаписать',
                danger: true,
                closeOnAction: false,
                onSubmit: () => confirmRename(name, true),
              },
            ],
          });
        } catch (error) {
          addLog(`Переименовать: ${error instanceof Error ? error.message : String(error)}`, 'error');
          setDialog(null);
        }
      },
    });
  }, [activePanel, addLog, resolveSelection, selections, startTask]);

  const saveRenameTemplate = useCallback((name: string, rule: RenameRule) => {
    const outcome = addTemplate(renameTemplates, name, rule);
    if (outcome.kind !== 'ok') {
      addLog(`Групповое переименование: шаблон не сохранён — ${TEMPLATE_REFUSAL[outcome.kind]}`, 'warning');
      return;
    }
    setRenameTemplates(outcome.list);
    addLog(`Групповое переименование: шаблон «${outcome.template.name}» сохранён`, 'success');
  }, [addLog, renameTemplates]);

  const deleteRenameTemplate = useCallback((id: string) => {
    const victim = renameTemplates.find((template) => template.id === id);
    if (!victim) return;
    setRenameTemplates(removeTemplate(renameTemplates, id));
    addLog(`Групповое переименование: шаблон «${victim.name}» удалён`, 'info');
  }, [addLog, renameTemplates]);

  /// Групповое переименование (TC 2.1, `Ctrl+M`). План строк и порядок шагов
  /// считает `lib/multiRename`; здесь — только выбор панели и запуск задачи.
  const askMultiRename = useCallback(async () => {
    const entries = await resolveSelection(selections[activePanel]);
    if (!entries) return;
    if (entries.length === 0) {
      addLog('Групповое переименование: сначала выделите файлы', 'warning');
      return;
    }
    // Площадка плана: у SSH-панели своя семантика (`remote`) — POSIX-наборы
    // символов и коллизии, посчитанные без учёта регистра. Другая машина может
    // быть как на случай-чувствительном ext4, так и на APFS без различения
    // регистра, поэтому исполнитель разводит регистровые строки через
    // промежуточное имя всегда (см. `remote::plan_task`).
    const remote = entries.length > 0 && entries.every((entry) => isRemotePath(entry.path));
    setDialog({
      kind: 'rename_many',
      title: `Групповое переименование · ${formatCount(entries.length)}`,
      entries,
      platform: remote ? 'remote' : currentPlatform(),
      templates: () => renameTemplates,
      onSaveTemplate: saveRenameTemplate,
      onDeleteTemplate: deleteRenameTemplate,
      onApply: (rows) => {
        const base = directoryOf(rows[0].path);
        const pairs = rows.map((row) => ({
          from: row.path,
          to: joinPath(base, row.to),
          caseOnly: row.caseOnly,
        }));
        setDialog(null);
        void startTask({ kind: 'rename_many', pairs }, `Групповое переименование: ${shortList(entries)}`);
      },
    });
  }, [activePanel, addLog, deleteRenameTemplate, renameTemplates, resolveSelection, saveRenameTemplate, selections, startTask]);

  /// Создание объекта. `target` — в панели-приёмнике (`Shift+F7`, как в TC), а не
  /// в активной. Имя всегда спрашивается: `F4` у донора правит, а не создаёт.
  const askCreate = useCallback(
    (directory: boolean, options: { target?: boolean } = {}) => {
      const inTarget = options.target === true;
      if (inTarget && singlePanel) {
        addLog('Создание: включите две панели', 'warning');
        return;
      }
      const base = inTarget ? targetPath : selections[activePanel].path;
      if (!base) {
        addLog(
          inTarget
            ? 'Создание: во второй панели не открыт каталог'
            : 'Создание: в активной панели не открыт каталог',
          'warning',
        );
        return;
      }
      const title = directory ? (inTarget ? 'Новый каталог в приёмнике' : 'Новый каталог') : 'Новый файл';
      setDialog({
        kind: 'prompt',
        title,
        label: 'Имя',
        initial: directory ? 'Новый каталог' : 'новый.txt',
        submitLabel: 'Создать',
        closeOnSubmit: false,
        onSubmit: async (name) => {
          if (/[\\/]/.test(name)) {
            addLog('Имя не должно содержать путь', 'error');
            return;
          }
          const path = joinPath(base, name);
          try {
            const preflight = await prepareCreate(path, directory);
            if (!preflight.exists) {
              setDialog({
                kind: 'confirm',
                title: directory ? 'Создать каталог?' : 'Создать файл?',
                message: `${path} будет создан ${inTarget ? 'в панели-приёмнике' : 'в активной панели'}.`,
                submitLabel: 'Создать',
                onSubmit: () =>
                  void startTask(
                    directory ? { kind: 'mkdir', path } : { kind: 'touch', path, updateExisting: false },
                    `${directory ? 'Каталог' : 'Файл'} ${name}`,
                  ),
              });
              return;
            }
            if (directory) {
              addLog(`Создание: ${path} уже существует`, 'error');
              setDialog(null);
              return;
            }
            if (!preflight.compatible) {
              addLog(`Создание: ${path} уже существует и не является файлом`, 'error');
              setDialog(null);
              return;
            }
            setDialog({
              kind: 'confirm',
              title: 'Файл уже существует',
              message: `${path} уже существует. Обновить только дату изменения? Содержимое файла не изменится.`,
              submitLabel: 'Обновить время',
              onSubmit: () =>
                void startTask(
                  { kind: 'touch', path, updateExisting: true },
                  `Файл ${name}: обновлено время изменения`,
                ),
            });
          } catch (error) {
            addLog(`Создание: ${error instanceof Error ? error.message : String(error)}`, 'error');
            setDialog(null);
          }
        },
      });
    },
    [activePanel, addLog, selections, singlePanel, startTask, targetPath],
  );

  const askProperties = useCallback(async () => {
    const selection = selections[activePanel];
    if (selection.scope && selection.scope.total !== 1) {
      setDialog({
        kind: 'info',
        title: 'Свойства выделения',
        rows: [
          { label: 'Объектов', value: formatNumber(selection.scope.total) },
          { label: 'Каталог', value: selection.path },
          { label: 'Размер файлов', value: 'не рассчитан' },
        ],
      });
      return;
    }
    const entries = await resolveSelection(selection);
    if (!entries) return;
    if (entries.length === 0) {
      addLog('Свойства: сначала выделите объект в активной панели', 'warning');
      return;
    }

    if (entries.length > 1) {
      const filesSize = entries.reduce((total, entry) => total + (entry.size ?? 0), 0);
      setDialog({
        kind: 'info',
        title: 'Свойства выделения',
        rows: [
          { label: 'Объектов', value: formatNumber(entries.length) },
          { label: 'Каталог', value: directoryOf(entries[0].path) },
          { label: 'Размер файлов', value: formatBytes(filesSize) },
        ],
      });
      return;
    }

    const entry = entries[0];
    const rows = [
      { label: 'Имя', value: entry.name },
      { label: 'Полный путь', value: entry.path },
      {
        label: 'Тип',
        value: entry.isDir ? 'Каталог' : entry.extension ? `Файл, .${entry.extension}` : 'Файл без расширения',
      },
      // Размер каталога — это рекурсивный обход; в диалоге оставляем прочерк,
      // панель обязана открываться мгновенно.
      { label: 'Размер', value: entry.isDir ? '—' : formatBytes(entry.size) },
      { label: 'Изменён', value: formatDateTime(entry.modified) },
      { label: 'Только чтение', value: entry.readOnly ? 'да' : 'нет' },
    ];
    if (entry.unavailable) rows.push({ label: 'Доступ', value: 'свойства недоступны' });
    setDialog({ kind: 'info', title: 'Свойства', rows });
  }, [activePanel, addLog, resolveSelection, selections]);

  /// Подсчёт занятого места выделения (TC 1.11, «Calculate occupied space...», `Ctrl+L`;
  /// `.sandbox/tc-help/keyboard.htm`, `.sandbox/tc-help/options_memory.htm`).
  ///
  /// Цель та же, что у других файловых команд: берётся зеркало выделения панели, а
  /// не курсор мыши, — донор считает помеченные файлы и каталоги целиком и только
  /// при пустом выделении берёт строку под курсором.
  ///
  /// Диалог открывается до ответа команды: обход живёт в фоновом потоке Rust и
  /// приходит строками через `space://progress`, поэтому список растёт, а листинг не
  /// фризуется. Запись в диалог идёт функциональным обновлением: окно могли закрыть
  /// или перезапустить подсчёт, и снимок `dialog` в замыкании вернул бы на экран
  /// устаревшее состояние. Кто владеет строками — решает слой слияния по `requestId`.
  const askSpace = useCallback(async () => {
    const selection = selections[activePanel];
    const entries = await resolveSelection(selection);
    if (!entries) return;
    const cursor = cursorEntries[activePanel];
    const request = spaceRequest(
      entries.map((entry) => ({ path: entry.path, name: entry.name })),
      cursor === null ? null : { path: cursor.path, name: cursor.name },
    );
    if ('refusal' in request) {
      addLog(`Подсчёт занятого места: ${request.refusal}`, 'warning');
      return;
    }
    const requestId = `space-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // Запись идёт функциональным обновлением: окно могли закрыть или перезапустить
    // подсчёт, и снимок `dialog` в замыкании вернул бы на экран устаревшее состояние.
    // Сверка id запроса здесь не нужна — её держит слой слияния (`spaceWithEvent` и
    // `spaceWithOutcome` смотрят на `requestId`), и второй страж только делал бы ветку
    // слоя ненаблюдаемой.
    const patch = (update: (state: SpaceState) => SpaceState) =>
      setDialog((current) =>
        current && current.kind === 'space'
          ? { ...current, state: update(current.state) }
          : current,
      );
    // Диалог ставится до подписки на поток: иначе первые строки обхода приходят в
    // ещё не открытое окно, и пользователь видит пустой список, а не рост строк.
    setDialog({
      kind: 'space',
      title: 'Занятое место',
      state: spaceStart(requestId, request.objects),
      onCancel: () => {
        patch(spaceCancelRequested);
        void cancelSelectionFootprint(requestId).catch(() => {});
      },
    });
    const unsubscribe = await subscribeToSpaceProgress((event) => {
      patch((state) => spaceWithEvent(state, event));
    });
    try {
      const outcome = await selectionFootprint(request.objects.map((object) => object.path), requestId);
      // Журнал считается по ответу бэкенда, а не по снимку диалога: окно могли закрыть,
      // а результат обхода пользователь обязан увидеть в списке действий.
      const final = spaceWithOutcome(spaceStart(requestId, request.objects), outcome);
      addLog(spaceLogLine(final), outcome.cancelled ? 'warning' : 'info');
      patch((state) => spaceWithOutcome(state, outcome));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      addLog(`Подсчёт занятого места: ${message}`, 'error');
      patch((state) => spaceFailed(state, message));
    } finally {
      unsubscribe();
    }
  }, [activePanel, addLog, cursorEntries, resolveSelection, selections]);

  /// Сверка сумм по файлам списков (TC 1.12, «Verify Checksums (from checksum files)»,
  /// `.sandbox/tc-help/dlg_verifysfv.htm`).
  ///
  /// Вход — файлы списков из выделения, а не объекты сверки: донор берёт помеченные
  /// `.sfv`/`.md5`, имена из строк разрешает относительно каталога самого списка, и
  /// именно поэтому форма отказа называется по строке списка, а не по индексу панели.
  ///
  /// Тело списка читается окном просмотра с потолком: «список прочитан не целиком»
  /// обязан попасть в состояние (`truncated` → `incomplete`), иначе короткий ответ
  /// команды выглядел бы как полное совпадение. Кодировку называет слой `checksumEncoding`:
  /// UTF-16 без знака кодировки открывается, когда порядок байтов однозначен, а спорное
  /// тело и двоичное остаются отказом словом — молча сравнить побайтовый мусор нельзя.
  const askVerifyChecksums = useCallback(async () => {
    const marked = await resolveSelection(selections[activePanel]);
    if (!marked) return;
    const cursor = cursorEntries[activePanel];
    const request = checksumListsRequest(
      marked.map((entry) => ({ path: entry.path, name: entry.name, isDir: entry.isDir })),
      cursor === null ? null : { path: cursor.path, name: cursor.name, isDir: cursor.isDir },
    );
    if ('refusal' in request) {
      addLog(`сверка сумм: ${request.refusal}`, 'warning');
      return;
    }
    const plans: ChecksumListPlan[] = [];
    for (const list of request.lists) {
      let bytes: Uint8Array;
      try {
        bytes = await readPreviewBytes(list.path, CHECKSUM_LIST_MAX_BYTES);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        addLog(`сверка сумм: список ${list.name} не читается — ${message}`, 'error');
        return;
      }
      const truncated = bytes.length >= CHECKSUM_LIST_MAX_BYTES;
      const read = decodeChecksumList(bytes, { truncated });
      if ('refusal' in read) {
        addLog(`сверка сумм: ${list.name} ${read.refusal}`, 'warning');
        return;
      }
      // Догадка о порядке байтов называется журналом: сверка по угаданному тексту не имеет
      // права выглядеть так, будто файл прочитан безусловно.
      if (read.order !== null) {
        addLog(
          `сверка сумм: ${list.name} прочитан как ${utf16OrderLabel(read.order)} без знака кодировки`,
          'info',
        );
      }
      const parse = parseChecksumList(read.text, {
        fileName: list.name,
        truncated,
      });
      plans.push({
        list: list.name,
        plan: checksumPlan(checksumListDirectory(list.path), parse),
      });
    }
    const plan = mergeChecksumPlans(plans);
    if (plan.targets.length === 0) {
      // Окно с пустым списком показывать нечем: причина отказа называется строкой
      // журнала, а не молчанием, иначе «0 совпало» читалось бы как результат.
      const first = plan.refused[0];
      addLog(
        first
          ? `сверка сумм: сверять нечего — ${first.text} — ${first.reason}`
          : 'сверка сумм: сверять нечего — в списках нет объектов',
        'warning',
      );
      return;
    }
    const requestId = `verify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const patch = (update: (state: VerifyState) => VerifyState) =>
      setDialog((current) =>
        current && current.kind === 'verify'
          ? { ...current, state: update(current.state) }
          : current,
      );
    // Диалог ставится до подписки на поток: первые вердикты приходят раньше, чем
    // успевает перерисоваться окно, и пользователь увидел бы пустой список.
    setDialog({
      kind: 'verify',
      title: 'Контрольные суммы',
      state: verifyStart(requestId, plan.targets, plan),
      onCancel: () => {
        patch(verifyCancelRequested);
        void cancelVerifyChecksums(requestId).catch(() => {});
      },
    });
    const unsubscribe = await subscribeToVerifyProgress((event) => {
      patch((state) => verifyWithEvent(state, event));
    });
    try {
      const entries = plan.targets.map((target) => ({
        name: target.name,
        path: target.path,
        digest: target.digest,
        algorithm: target.algorithm,
      }));
      const outcome = await verifyChecksums(entries, requestId);
      // Журнал считается по ответу бэкенда, а не по снимку диалога: окно могли закрыть,
      // а результат сверки пользователь обязан увидеть в списке действий.
      const final = verifyWithOutcome(verifyStart(requestId, plan.targets, plan), outcome);
      const totals = verifyTotals(final.rows);
      const bad = totals.failed + totals.missing + totals.errored;
      addLog(verifyLogLine(final), outcome.cancelled || bad > 0 ? 'warning' : 'info');
      patch((state) => verifyWithOutcome(state, outcome));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      addLog(`сверка сумм: ${message}`, 'error');
      patch((state) => verifyFailed(state, message));
    } finally {
      unsubscribe();
    }
  }, [activePanel, addLog, cursorEntries, resolveSelection, selections]);

  /// Расчёт списка сумм, от которого пользователь отказался закрытием окна: команда
  /// остаётся в пути, и без признака её итог записался бы на диск после отказа.
  const closedBuilds = useRef(new Set<string>());

  /// Расчёт отпечатков и запись файла списка. Отдельной функцией, потому что на него
  /// идут и прямой вход (имя свободно), и согласие перезаписать занятый список.
  const runChecksumBuild = useCallback(
    async (
      request: { files: { path: string; name: string }[]; listPath: string },
      algorithm: ChecksumAlgorithmId,
      overwrite: boolean,
    ) => {
      const requestId = `build-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      closedBuilds.current.delete(requestId);
      const initial = buildStart(requestId, request.files, {
        listPath: request.listPath,
        algorithm,
      });
      const patch = (update: (state: BuildState) => BuildState) =>
        setDialog((current) =>
          // `requestId` в страже обязателен: окно можно закрыть и тут же открыть новое
          // для другого выделения, а итог прежнего расчёта пришёл бы в чужой список.
          current && current.kind === 'checksum_build' && current.state.requestId === requestId
            ? { ...current, state: update(current.state) }
            : current,
        );
      // Локальное зеркало держит и строки потока, и снятие: итог команды сливается с ним,
      // поэтому отпечаток, пришедший раньше ответа, не подменяется поздней строкой ответа,
      // а отказ пользователя не перезаписывается бэкендом без признака снятия.
      let live = initial;
      // Диалог ставится до подписки на поток: первые отпечатки приходят раньше, чем
      // успевает перерисоваться окно, и пользователь увидел бы пустый список.
      setDialog({
        kind: 'checksum_build',
        title: 'Список контрольных сумм',
        state: initial,
        onCancel: () => {
          live = buildCancelRequested(live);
          patch(buildCancelRequested);
          void cancelBuildChecksumLists(requestId).catch(() => {});
        },
      });
      const unsubscribe = await subscribeToBuildProgress((event) => {
        live = buildWithEvent(live, event);
        patch((state) => buildWithEvent(state, event));
      });
      try {
        const outcome = await buildChecksumLists(
          request.files.map((file) => ({ name: file.name, path: file.path, algorithm })),
          requestId,
        );
        const counted = buildWithOutcome(live, outcome);
        const write = checksumListText(
          algorithm,
          counted.rows.map((row) => ({ name: row.name, digest: row.digest, error: row.error })),
        );
        if (closedBuilds.current.has(requestId) || counted.cancelled || write.written === 0) {
          // Снятый расчёт не записывается: файл с пропусками выглядит полным, а занятое
          // имя при следующем входе спросил бы о перезаписи уже посреди работы.
          const stopped = buildNotWritten(counted, write);
          addLog(buildLogLine(stopped), 'warning');
          patch((state) => buildNotWritten(buildWithOutcome(state, outcome), write));
          return;
        }
        let bytes: number;
        try {
          bytes = await saveChecksumList(request.listPath, write.text, overwrite);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          addLog(`список сумм: ${message}`, 'error');
          patch((state) => buildFailed(state, message));
          return;
        }
        // Журнал считается по ответу бэкенда, а не по снимку диалога: окно могли закрыть,
        // а имя записанного файла пользователь обязан увидеть в списке действий.
        addLog(
          buildLogLine(buildWritten(counted, write, bytes)),
          write.refused.length > 0 ? 'warning' : 'info',
        );
        patch((state) => buildWritten(buildWithOutcome(state, outcome), write, bytes));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        addLog(`список сумм: ${message}`, 'error');
        patch((state) => buildFailed(state, message));
      } finally {
        // Признак закрытия живёт до ответа команды: после него расчёт считать завершённым.
        closedBuilds.current.delete(requestId);
        unsubscribe();
      }
    },
    [addLog],
  );

  /// «Создать список сумм» (TC 1.12, «Create Checksum File(s)»): помеченные объекты,
  /// а без пометки — строка под курсором. Форма списка следует за методом, поэтому
  /// диалога с выбором формата нет, а есть подменю метода.
  const askChecksumList = useCallback(
    async (algorithm: ChecksumAlgorithmId) => {
      const marked = await resolveSelection(selections[activePanel]);
      if (!marked) return;
      const cursor = cursorEntries[activePanel];
      const request = checksumBuildRequest(
        marked.map((entry) => ({ path: entry.path, name: entry.name, isDir: entry.isDir })),
        cursor === null ? null : { path: cursor.path, name: cursor.name, isDir: cursor.isDir },
        selections[activePanel].path,
        algorithm,
      );
      if ('refusal' in request) {
        addLog(`список сумм: ${request.refusal}`, 'warning');
        return;
      }
      // Согласие на перезапись спрашивается до чтения дисков: иначе снятая по занятому
      // имени операция уже потратила минуты на отпечатки.
      const existing = await refreshObject(request.listPath).catch(() => null);
      if (existing !== null) {
        setDialog({
          kind: 'choice',
          title: 'Список уже существует',
          message: `${request.listPath} уже есть. Перезаписать его результатом этого расчёта?`,
          actions: [
            {
              label: 'Перезаписать',
              danger: true,
              // Ряд кнопок закрывает окно после `onSubmit`, а `closeDialog` снял бы
              // только что поставленный диалог расчёта: его заменяет сам `onSubmit`.
              // Отказом служит служебная «Отмена» строки кнопок — она просто гасит вопрос.
              closeOnAction: false,
              onSubmit: () => void runChecksumBuild(request, algorithm, true),
            },
          ],
        });
        return;
      }
      void runChecksumBuild(request, algorithm, false);
    },
    [activePanel, addLog, cursorEntries, resolveSelection, runChecksumBuild, selections],
  );

  /// Закрытие диалога. Для подсчёта занятого места это больше, чем снятие окна:
  /// обход читает диск в фоновом потоке, и без снятия он дочитывал бы выделение,
  /// которое пользователь уже перестал смотреть.
  const closeDialog = useCallback(() => {
    if (dialog && dialog.kind === 'space' && !dialog.state.finished) {
      void cancelSelectionFootprint(dialog.state.requestId).catch(() => {});
    }
    // Сверка читает диск по той же схеме: закрытие окна без снятия оставляло бы
    // список на тысячи объектов читающимся, пока пользователь уже смотрит в другое.
    if (dialog && dialog.kind === 'verify' && !dialog.state.finished) {
      void cancelVerifyChecksums(dialog.state.requestId).catch(() => {});
    }
    // Расчёт под списком читает диск тем же контуром: закрытие окна без снятия
    // оставляло бы сотни файлов посчитанными в никуда.
    if (dialog && dialog.kind === 'checksum_build' && !dialog.state.finished) {
      // Закрытое окно — отказ: пришедший позже ответ не имеет права писать файл,
      // пользователь его уже не ждёт.
      closedBuilds.current.add(dialog.state.requestId);
      void cancelBuildChecksumLists(dialog.state.requestId).catch(() => {});
    }
    setDialog(null);
  }, [dialog]);

  /// Окно «Настройки» открывается с двух входов: кнопка в шапке — со страницы
  /// «Правка», пункт меню «Настроить колонки…» — со страницы «Колонки». Форма
  /// запроса одна, поэтому она собрана здесь.
  const openSettings = useCallback(
    (page?: SettingsPage) => {
      setDialog({
        kind: 'settings',
        title: 'Настройки',
        settings,
        limits,
        cmdHistory,
        initialPage: page,
        onApplySettings: applySettings,
        onApplyLimits: applyTransferLimits,
      });
    },
    [settings, limits, cmdHistory, applySettings, applyTransferLimits],
  );

  const showHelp = useCallback((kind: 'start' | 'files' | 'navigation' | 'about') => {
    if (kind === 'about') {
      setDialog({
        kind: 'info',
        title: 'О программе',
        rows: [
          { label: 'Версия', value: APP_VERSION },
          { label: 'Основа', value: 'Tauri 2 · Rust · React 19' },
          { label: 'Файлы', value: 'Нативные команды ОС' },
          { label: 'Сеть', value: 'SSH/SFTP через OpenSSH и rsync' },
        ],
      });
      return;
    }
    const rows = kind === 'files'
      ? [
          { label: 'F2', value: 'Переименовать' },
          { label: 'F5', value: 'Копировать' },
          { label: 'F6', value: 'Переместить' },
          { label: 'F7', value: 'Новый каталог' },
          { label: 'Shift+F7', value: 'Новый каталог в панели-приёмнике' },
          { label: 'F3', value: 'Просмотр файла под курсором во внутреннем окне; соседние файлы — n и p, кодировка — цифры, закрытие — Esc или q' },
          { label: 'Ctrl+Q', value: 'Быстрый просмотр: содержимое строки под курсором в панели напротив; повтор выключает; Tab — фокус в док и обратно, Esc в доке выключает' },
          { label: 'Ctrl+Shift+Q', value: 'Отдельное окно быстрого просмотра поверх панелей: та же строка под курсором; повтор выключает, Tab — фокус панели, Esc в окне закрывает окно' },
          { label: 'F4', value: 'Правка файла под курсором: своя программа из настроек, иначе редактор ОС; строка обновляется по возврату' },
          { label: 'Shift+F4', value: 'Новый файл (имя спрашивается)' },
          { label: 'Delete', value: 'В корзину' },
          { label: 'Shift+Delete', value: 'Удалить безвозвратно' },
          { label: 'Alt+Enter', value: 'Свойства' },
          { label: 'Ctrl+L', value: 'Подсчитать занимаемое место: помеченные файлы и каталоги целиком, без пометки — строка под курсором. Удалённый путь отказывает: обхода по SSH у команды нет' },
          { label: 'Файлы → Проверить контрольные суммы…', value: 'Сверка списков сумм: помеченные файлы `.sfv`/`.md5`/`.sha*`, без пометки — строка под курсором. Имена из строк читаются относительно каталога самого списка; удалённый список и каталог отказывают. Донорская команда клавиши не называет, поэтому вход — только меню' },
          { label: 'Ctrl+F1', value: 'Краткий список колонок (Имя · Расширение)' },
          { label: 'Ctrl+F2', value: 'Подробный список колонок (Имя · Размер · Изменён)' },
          { label: 'Shift+F1', value: 'Свой набор колонок: панель переключается между сохранённым набором и подробным' },
          { label: 'Ctrl+F10', value: 'Фильтр: снять маску' },
          { label: 'Ctrl+F11', value: 'Фильтр: программы' },
          { label: 'Ctrl+F12', value: 'Фильтр: только с расширением (*.*)' },
        ]
      : kind === 'navigation'
        ? [
            { label: 'Enter', value: 'Открыть' },
            { label: 'Backspace', value: 'На уровень вверх' },
            { label: 'Ctrl+.', value: 'Путь из другой панели (Перейти): активная панель открывается на каталоге соседней' },
            { label: 'Перейти → В корень', value: 'Корень текущего пути: `/`, `C:\\`, шара `\\\\сервер\\шара` или `хост:/`. Донорскую клавишу `Ctrl+\\` здесь занял возврат закреплённой вкладки, поэтому переход — только меню' },
            { label: 'Перейти → Домашняя папка', value: 'Локальная панель — домашняя папка пользователя, SSH-панель — домашняя папка сервера (вход `хост:`). Донорская `Ctrl+H` занята скрытыми файлами, поэтому переход — только меню' },
            { label: 'Alt+Left', value: 'Назад по истории (или Alt+Down)' },
            { label: 'Alt+Right', value: 'Вперёд по истории (или Alt+Up)' },
            { label: 'Alt+Shift+Down', value: 'История каталогов с поиском' },
            { label: 'Alt+Shift+Up', value: 'Часто используемые каталоги' },
            { label: 'Tab', value: 'Сменить активную панель' },
            { label: 'Строка панели', value: 'Enter — команда в каталоге панели, пустая строка — объект под курсором; cd — переход внутри панели, принимает ~ и переменные окружения; после Enter фокус остаётся в строке, возвращают в список Esc и Tab' },
            { label: 'Стрелки в строке панели', value: 'История команд: вверх — старее, вниз — новее; начинается с пустого поля, на набранном тексте стрелка остаётся кареткой' },
            { label: 'Alt+F8', value: 'История команд строки панели: Enter подставляет в поле (не запускает), Shift+Del убирает строку из списка' },
            { label: 'Ctrl+Down в строке панели', value: 'Открыть окно истории команд' },
            { label: 'Ctrl+E в строке панели', value: 'Подставить последнюю выполненную команду' },
            { label: 'Ctrl+Up в строке панели', value: 'Показать весь вывод последней команды: окно с прокруткой и копированием (у донора вывод остаётся в окне консоли)' },
            { label: 'Ctrl+Enter в строке панели', value: 'Подставить имя объекта под курсором в конец строки: с пробелом имя отдаётся в двойных кавычках' },
            { label: 'Ctrl+Shift+Enter в строке панели', value: 'Подставить имя объекта под курсором вместе с путём' },
            { label: 'Правка строки панели', value: 'Ctrl+A — выделить всю строку, Ctrl+Y — очистить, оставаясь в поле, Ctrl+K — стереть до конца строки, Ctrl+W — слово слева от каретки, Ctrl+T — слово справа' },
            { label: 'Ctrl+A', value: 'Выделить все объекты каталога с учётом поиска; в строке панели та же клавиша выделяет саму строку' },
            { label: 'Ctrl+F', value: 'Поиск в панели' },
            { label: 'Ctrl+R', value: 'Обновить' },
            { label: 'Ctrl+H', value: 'Скрытые файлы' },
            { label: 'Ctrl+D', value: 'Добавить закладку' },
            { label: 'Ctrl+C', value: 'Копировать в буфер' },
            { label: 'Ctrl+X', value: 'Переместить в буфер' },
            { label: 'Ctrl+V', value: 'Вставить из буфера' },
            { label: 'Ctrl+M', value: 'Групповое переименование (локальная и SSH-панель)' },
            { label: 'Ctrl+Shift+A', value: 'Список вкладок активной панели' },
            { label: 'Ctrl+Shift+O', value: 'Панели: рядом ↔ одна над другой' },
            { label: 'Ctrl+Shift+L', value: 'Закрепить вкладку: вход в другой каталог уйдёт в новую' },
            { label: 'Ctrl+\\', value: 'Вернуть активную вкладку на закреплённый каталог (режим «Закрепить с возвратом каталога»)' },
            { label: 'Правый клик по вкладке → Цвет вкладки', value: 'Цвет держится на подключение: вкладки одного хоста, диска или шары окрашены одинаково и не меняются при переходах по каталогам. Палитра из восьми имён и пункт «Без цвета»: системного диалога выбора цвета в WebView2 нет' },
            { label: 'Ctrl+F8', value: 'Дерево каталогов вместо списка активной панели' },
            quitHelpRow(currentPlatform()),
            { label: 'Alt+S', value: 'Синхронизация' },
            { label: 'Ctrl+Alt+B', value: 'Зеркалирование навигации: вторая панель повторяет вход в подкаталог и подъём на уровень; переход без направления — закладка, вкладка, история, «В корень», «Путь из другой панели» — её не двигает' },
            { label: 'Ctrl+P', value: 'Внешний SSH-клиент на адрес активной панели; локальная панель — отказ, пустая строка настройки — штатный клиент площадки' },
            { label: 'Esc', value: 'Отменить задачу' },
          ]
        : [
            { label: 'Локально', value: 'Откройте каталог в адресной строке' },
            { label: 'SSH', value: 'Введите host:/path или user@host:/path; host: откроет домашний каталог' },
            { label: 'Большие каталоги', value: 'Список открывается постранично; Ctrl+A выделяет весь каталог, а пути разворачиваются только при операции' },
            { label: 'Кэш каталога', value: 'Повторное открытие показывает кэш и проверяет страницу в фоне; Ctrl+R обновляет принудительно' },
            { label: 'Перенос', value: 'F5/F6 или Ctrl+C/Ctrl+X/Ctrl+V; всегда с подтверждением' },
            { label: 'Синхронизация', value: 'Alt+S показывает план до применения' },
            { label: 'Терминал', value: 'Команды → Открыть терминал: локальный или SSH-каталог активной панели' },
            { label: 'Безопасность', value: 'Перезапись и удаление требуют подтверждения' },
          ];
    setDialog({ kind: 'info', title: kind === 'start' ? 'Быстрый старт' : 'Горячие клавиши', rows });
  }, []);

  useEffect(() => {
    const onHotkey = (event: KeyboardEvent) => {
      if (dialog) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]')) return;
      if (event.key === 'Escape' && activeJob) {
        void cancel(activeJob.id);
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        if (event.key.toLowerCase() === 'r') {
          event.preventDefault();
          refreshPanels();
        } else if (event.key.toLowerCase() === 'f') {
          event.preventDefault();
          // Поиск принадлежит панели, поэтому ищем её поле, а не заводим новое состояние.
          const input = document.querySelector<HTMLInputElement>(`[data-search-input="${activePanel}"]`);
          input?.focus();
          input?.select();
        } else if (event.key.toLowerCase() === 'h') {
          event.preventDefault();
          setShowHidden((current) => !current);
        } else if (event.key.toLowerCase() === 'd') {
          event.preventDefault();
          askAddBookmark();
        } else if (event.key.toLowerCase() === 'c') {
          event.preventDefault();
          putSelectionOnClipboard(false);
        } else if (event.key.toLowerCase() === 'x') {
          event.preventDefault();
          putSelectionOnClipboard(true);
        } else if (event.key.toLowerCase() === 'm') {
          event.preventDefault();
          void askMultiRename();
        } else if (event.key.toLowerCase() === 'a' && event.shiftKey) {
          // Ctrl+Shift+A (TC 2.7, #229): окно списка вкладок активной панели.
          // Повторное нажатие окно держит открытым — закрывают его Esc и клик мимо.
          event.preventDefault();
          runPanelCommand('tabs');
        } else if (event.key.toLowerCase() === 'l' && event.shiftKey) {
          // Ctrl+Shift+L (TC 2.7, #229 (а)): закрепить активную вкладку.
          // Команда идёт панели: замки живут в её списке вкладок.
          event.preventDefault();
          runPanelCommand('lock-tab');
        } else if (event.code === 'KeyL' && !event.shiftKey) {
          // Голый Ctrl+L (TC 1.11, «Calculate occupied space (of the selected files)»,
          // `.sandbox/tc-help/keyboard.htm`): диалог занятого места выделения. Сверка по
          // `code`, как у `Ctrl+.` ниже: на русской раскладке клавиша даёт другой символ.
          // Сдвиг отсекается не для порядка, а потому что ветка закрепления вкладки выше
          // сравнивает `key`, и на чужой раскладке она своё сочетание не находит.
          event.preventDefault();
          void askSpace();
        } else if (event.key === '\\') {
          // Ctrl+\ (TC 2.7, #332 (в) шаг 3): ручной возврат активной вкладки на
          // закреплённый каталог. Донорский третий вектор возврата, действует и при
          // снятой настройке автоматического возврата — иначе способ вернуться был
          // бы только у мыши.
          event.preventDefault();
          runPanelCommand('tab-revert');
        } else if (event.key.toLowerCase() === 'o' && event.shiftKey) {
          // Ctrl+Shift+O (TC 2.10): панели рядом ↔ одна над другой. У донора это
          // внутренняя команда cm_VerticalPanels без клавиши по умолчанию.
          event.preventDefault();
          applyOrientation(nextOrientation(orientation));
        } else if (event.key.toLowerCase() === 'f8' && !event.shiftKey) {
          // Ctrl+F8 (TC 2.9): дерево каталогов вместо списка активной панели. Сдвиг
          // отсекается явно — `Ctrl+Shift+F8` (отдельная колонка) приходит шагом 4.
          event.preventDefault();
          runPanelCommand('tree');
        } else if (event.key.toLowerCase() === 'q' && event.shiftKey) {
          // Ctrl+Shift+Q (TC 3.2, #331 (в)): отдельное окно быстрого просмотра поверх
          // панелей. У донора это соседняя, но независимая клавиша: «CTRL+SHIFT+Q displays a
          // Separate Quick view window» (`.sandbox/tc-help/quick_view.htm`), поэтому док от
          // неё не зависит — оба могут быть показаны одновременно.
          event.preventDefault();
          toggleQuickWindow();
        } else if (event.key.toLowerCase() === 'q' && !event.shiftKey) {
          // Ctrl+Q (TC 3.2, #331): быстрый просмотр — док над строкой под курсором
          // активной панели, повтор выключает. Сдвиг разбирается веткой выше.
          event.preventDefault();
          toggleQuickView();
        } else if (event.code === 'Period') {
          // WINSCP 1.5, «Path from Other Panel» — донорская `Ctrl+.`
          // (https://winscp.net/eng/docs/ui_commander_menu). Сочетание сверяется по `code`,
          // а не по символу: на русской раскладке точка лежит на другой клавише, и проверка
          // по `key` оставила бы жест работающим только для половины раскладок.
          event.preventDefault();
          goToOtherPanelPath();
        } else if (event.altKey && event.code === 'KeyB') {
          // WINSCP 1.9: донорская `Ctrl+Alt+B` — «Synchronize Browsing (Ctrl+Alt+B)»
          // (https://winscp.net/eng/docs/ui_commander_menu). Сверка по `code`, а не по символу,
          // как у `Ctrl+.` выше: на русской раскладке «б» занимает другую клавишу.
          event.preventDefault();
          toggleSyncBrowse();
        } else if (event.code === 'KeyP') {
          // WINSCP 1.7: донорская `Ctrl+P` — «Open in PuTTY (Ctrl+P)»
          // (https://winscp.net/eng/docs/ui_commander_menu, правка 2026-02-03). Сверка по `code`,
          // как у `Ctrl+.` выше: на русской раскладке на этой клавише лежит другой символ, и
          // проверка по `key` оставила бы сочетание рабочим только для половины раскладок.
          event.preventDefault();
          void openPanelSshClient();
        } else if (event.key.toLowerCase() === 'v') {
          event.preventDefault();
          void pasteClipboard();
        }
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        runPanelCommand('back');
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'ArrowRight') {
        event.preventDefault();
        runPanelCommand('forward');
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'F8') {
        // Alt+F8 (TC 3.7, #255 (а) шаг 2): окно истории команд активной панели.
        // Обработчик пропускает события из полей ввода, поэтому то же окно
        // открывает ветка в поле строки — у донора клавиша живёт там же.
        event.preventDefault();
        runPanelCommand('cmd-history');
        return;
      }
      // Alt+↓/↑ (TC 3.10): донор ведёт историю каталогов этими клавишами, а со
      // сдвигом открывает окно списка. Оба варианта — про активную панель.
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'ArrowDown') {
        event.preventDefault();
        runPanelCommand(event.shiftKey ? 'history-recent' : 'back');
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'ArrowUp') {
        event.preventDefault();
        runPanelCommand(event.shiftKey ? 'history-frequent' : 'forward');
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyS') {
        event.preventDefault();
        void syncFlowRef.current(false);
        return;
      }
      // Alt+F7 (TC): расширенный поиск. `isUnmodifiedFileHotkey` ниже его
      // отбрасывает — сочетание с Alt там сознательно запрещены.
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'F7') {
        event.preventDefault();
        askAdvancedSearch();
        return;
      }
      // Alt+Enter — «Свойства». Единственная клавиша, где Alt обязателен, поэтому ветка
      // стоит до стражи `isUnmodifiedFileHotkey`: та любой Alt отбрасывает, и ниже
      // переключателя `case 'Enter'` не доходил бы до обработчика никогда.
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'Enter') {
        event.preventDefault();
        askProperties();
        return;
      }
      if (!isUnmodifiedFileHotkey(event)) return;
      switch (event.key) {
        case 'F2':
          event.preventDefault();
          // Shift+F2 (TC `cm_CompareDirs`): сравнение каталогов панелей. Без Shift
          // остаётся переименование — донор разводит эти команды именно так.
          if (event.shiftKey) void compareFlowRef.current(false);
          else askRename();
          break;
        case 'F3':
          event.preventDefault();
          // У донора `F3` открывает Lister для строки под курсором, а не для
          // выделения; отметки при этом сохраняются. Цель чтения знает только
          // панель, поэтому клавиша уходит ей командой, как `F4`.
          if (!event.shiftKey) runPanelCommand('preview');
          break;
        case 'F4':
          event.preventDefault();
          // У донора `F4` правит файл под курсором, а новый файл создаётся по
          // `Shift+F4`. Цель правки известна только панели, поэтому она уходит
          // командой; окно создания остаётся в `App`.
          if (event.shiftKey) askCreate(false, {});
          else runPanelCommand('edit');
          break;
        case 'F5':
          event.preventDefault();
          void transfer(false);
          break;
        case 'F6':
          event.preventDefault();
          void transfer(true);
          break;
        case 'F7':
          event.preventDefault();
          // Shift+F7 (TC): каталог появляется в панели-приёмнике, а не в активной.
          askCreate(true, event.shiftKey ? { target: true } : {});
          break;
        case 'Delete':
          event.preventDefault();
          askDelete(event.shiftKey);
          break;
      }
    };
    window.addEventListener('keydown', onHotkey);
    return () => window.removeEventListener('keydown', onHotkey);
  }, [activePanel, activeJob, applyOrientation, askAddBookmark, askAdvancedSearch, askCreate, askDelete, askMultiRename, askProperties, askRename, askSpace, cancel, dialog, goToOtherPanelPath, orientation, pasteClipboard, putSelectionOnClipboard, refreshPanels, toggleQuickView, toggleQuickWindow, toggleSyncBrowse, transfer]);

  /// Действия сводки сравнения в панели и пунктов меню. Объявлены до обработчика
  /// меню: `handleMenuAction` берёт их в зависимости, а ссылка на позднюю константу
  /// в массиве зависимостей — это `ReferenceError` на рендере.
  const clearCompare = useCallback(() => {
    if (!compareState) {
      addLog('Сравнение: отметок различий нет');
      return;
    }
    setCompareState(null);
    addLog('Сравнение снято: отметки различий убраны');
  }, [addLog, compareState]);

  const toggleCompareHideSame = useCallback((next: boolean) => {
    setCompareState((current) => (current ? { ...current, hideSame: next } : current));
  }, []);
  // Срезы ответа по панелям держатся в мемизации: панель строит из пропа карты
  // вердиктов по всему списку, и новый объект-проп на каждый рендер пересчитывал
  // их впустую. `newer` и `older` при этом читаются каждой стороной про себя.
  const compareLeft = useMemo(
    () =>
      compareState
        ? {
            data: compareState.outcome.left,
            deep: compareState.outcome.deep,
            hideSame: compareState.hideSame,
            token: compareState.token,
          }
        : undefined,
    [compareState],
  );
  const compareRight = useMemo(
    () =>
      compareState
        ? {
            data: compareState.outcome.right,
            deep: compareState.outcome.deep,
            hideSame: compareState.hideSame,
            token: compareState.token,
          }
        : undefined,
    [compareState],
  );

  /// TC 1.6: переключатель режима «только выделенные». Кнопка плашки называет свою
  /// сторону, пункт меню «Вид» — активную панель: вход один и тот же, поэтому и
  /// состояние меняется одной функцией. Объявлена до обработчика меню, как и
  /// действия сравнения: ссылка на позднюю константу в зависимостях — это
  /// `ReferenceError` на рендере.
  const toggleSelectedOnly = useCallback(
    (side: PanelSide, next: boolean) => {
      setSelectedOnly((current) => (current[side] === next ? current : { ...current, [side]: next }));
      addLog(
        `${side === 'left' ? 'Левая' : 'Правая'} панель: ${
          next ? 'показаны только выделенные объекты' : 'показаны все объекты'
        }`,
      );
    },
    [addLog],
  );

  const handleMenuAction = useCallback(
    (action: string, path: string[]) => {
      addLog(`Меню: ${path.join(' → ')}`);
      // Подменю «Хеш» (TC 1.12): алгоритм приходит из действия `file.hash:<id>`.
      const hashAlgorithm = algorithmFromAction(action);
      if (hashAlgorithm) {
        void askHash(hashAlgorithm);
        return;
      }
      // Подменю «Создать список сумм» (TC 1.12): метод приходит из действия
      // `file.checksumList:<id>`, форма списка следует за ним.
      const listAlgorithm = algorithmFromListAction(action);
      if (listAlgorithm !== null) {
        void askChecksumList(listAlgorithm);
        return;
      }
      if (action.startsWith('bookmark.open:')) {
        const id = action.slice('bookmark.open:'.length);
        const bookmark = bookmarks.find((item) => item.id === id);
        if (bookmark) runPanelCommand('open', bookmark.path);
        return;
      }
      if (action.startsWith('bookmark.remove:')) {
        const id = action.slice('bookmark.remove:'.length);
        setBookmarks((current) => current.filter((item) => item.id !== id));
        return;
      }
      switch (action) {
        case 'new.folder':
          askCreate(true);
          break;
        case 'new.file':
          askCreate(false);
          break;
        case 'connection.sftp':
          showHelp('start');
          break;
        case 'file.open':
          askOpen();
          break;
        case 'file.rename':
          askRename();
          break;
        case 'file.renameMany':
          void askMultiRename();
          break;
        case 'file.copy':
          void transfer(false);
          break;
        case 'file.move':
          void transfer(true);
          break;
        case 'file.delete':
          askDelete(false);
          break;
        case 'file.properties':
          askProperties();
          break;
        // TC 1.11: у донора пункт стоит сразу после «Свойства», поэтому и действие
        // обрабатывается в том же порядке — третий вход (меню, контекст, клавиша)
        // обязан вести себя так же, как первые два.
        case 'file.space':
          void askSpace();
          break;
        case 'file.reveal':
          askReveal();
          break;
        case 'file.hash':
          askHash();
          break;
        // TC 1.12: два входа — меню «Файлы» и контекстное меню панели; донорская команда
        // клавишу не называет (`.sandbox/tc-help/dlg_verifysfv.htm`), поэтому и у нас
        // ускорителя нет.
        case 'file.verifyChecksums':
          void askVerifyChecksums();
          break;
        // WINSCP 1.5: подменю «Перейти». Родительский путь отдаётся панели — он её, и отказ
        // на корне она печатает тем же сообщением, что и `Backspace`.
        case 'goto.parent':
          runPanelCommand('up');
          break;
        case 'goto.root':
          goToRoot();
          break;
        case 'goto.home':
          void goToHome();
          break;
        case 'goto.other':
          goToOtherPanelPath();
          break;
        case 'bookmark.home':
          // Домашняя папка одна на оба входа: «Закладки» (TC) и «Перейти» (WINSCP 1.5).
          // Из SSH-панели она ведёт в домашний каталог сервера — иначе два пункта с одним
          // названием прыгали бы в разные каталоги, и пользователь не мог бы предсказать,
          // где окажется.
          void goToHome();
          break;
        case 'bookmark.projects':
          void openKnownDirectory('projects', 'Проекты');
          break;
        case 'bookmark.downloads':
          void openKnownDirectory('downloads', 'Загрузки');
          break;
        case 'bookmark.add':
          askAddBookmark();
          break;
        case 'bookmark.import':
          askBookmarkFile(true);
          break;
        case 'bookmark.export':
          askBookmarkFile(false);
          break;
        case 'help.start':
          showHelp('start');
          break;
        case 'help.keys.files':
        case 'help.keys.navigation':
          showHelp(action === 'help.keys.files' ? 'files' : 'navigation');
          break;
        case 'help.about':
          showHelp('about');
          break;
        case 'panel.refresh':
          refreshPanels();
          break;
        case 'panel.search':
          runPanelCommand('search');
          break;
        case 'panel.searchAdvanced':
          askAdvancedSearch();
          break;
        case 'clipboard.copy':
          putSelectionOnClipboard(false);
          break;
        case 'clipboard.cut':
          putSelectionOnClipboard(true);
          break;
        case 'clipboard.paste':
          void pasteClipboard();
          break;
        case 'selection.all':
        case 'selection.none':
          setSelectionCommand((current) => ({
            side: activePanel,
            kind: action === 'selection.all' ? 'all' : 'none',
            token: current.token + 1,
          }));
          break;
        // TC 1.5: эти четыре команды относятся к загруженной странице каталога,
        // а её знает панель, поэтому пункт меню только передаёт команду активной
        // панели. `selection.all`/`none` идут своим каналом: у них есть отдельная
        // ветка для открытого списка находок.
        case 'selection.invert':
          runPanelCommand('invert-selection');
          break;
        case 'selection.by-ext':
          runPanelCommand('mark-by-extension');
          break;
        case 'selection.mark-group':
          runPanelCommand('mark-group');
          break;
        case 'selection.unmark-group':
          runPanelCommand('unmark-group');
          break;
        // #348: снимок и возврат отметки тоже относятся к странице каталога, а её
        // знает панель. Явная команда отличается от автоматической строкой журнала.
        case 'selection.save':
          runPanelCommand('save-selection');
          break;
        case 'selection.restore':
          runPanelCommand('restore-selection');
          break;
        // #349: файл набора путей — та же отметка, что снимок, но через текст на
        // диске. Окно пути рисует панель, поэтому пункт только передаёт команду.
        case 'selection.save-file':
          runPanelCommand('save-selection-file');
          break;
        case 'selection.load-file':
          runPanelCommand('load-selection-file');
          break;
        case 'panel.sync':
          void syncFlowRef.current(false);
          break;
        // WINSCP 1.9: у пункта и у `Ctrl+Alt+B` один переключатель, иначе два входа разошлись
        // бы по состоянию режима и по строке журнала.
        case 'panel.syncBrowse':
          toggleSyncBrowse();
          break;
        case 'panel.compare':
          void compareFlowRef.current(false);
          break;
        case 'panel.compareDeep':
          void compareFlowRef.current(true);
          break;
        case 'panel.compareHideSame':
          toggleCompareHideSame(!(compareState?.hideSame ?? false));
          break;
        case 'panel.compareClear':
          clearCompare();
          break;
        case 'panel.terminal':
          void openPanelTerminal();
          break;
        // WINSCP 1.7: у пункта меню и у `Ctrl+P` один обработчик, иначе два входа разошлись бы
        // по отказу и по строке журнала.
        case 'panel.sshClient':
          void openPanelSshClient();
          break;
        case 'view.hidden':
          setShowHidden((current) => !current);
          break;
        // TC 1.6: у донора у опции нет сочетания клавиш, поэтому вход один — меню.
        case 'view.selectedOnly':
          toggleSelectedOnly(activePanel, !selectedOnly[activePanel]);
          break;
        case 'panel.columns-custom':
          runPanelCommand('columns-custom');
          break;
        case 'settings.columns':
          openSettings('columns');
          break;
        case 'view.equal':
          setSinglePanel(false);
          break;
        case 'view.stacked':
          applyOrientation('stacked');
          break;
        case 'view.sideBySide':
          applyOrientation('side-by-side');
          break;
        case 'view.single':
          setSinglePanel(true);
          break;
        // Строка 3.7 (заказ 07.12): отказа в виде отключённого пункта нет — команда
        // всегда активна и сама называет причину в журнале, иначе пользователь видел бы
        // некликабельный пункт без объяснения.
        case 'view.closeActivePanel':
          closeActivePanel();
          break;
        // Донорский «Quit» внизу меню Files («Menu Files … Quit», `.sandbox/tc-help/menu_files.htm`).
        // Строка 3.12 (#333 (г)): печать клавиши теперь идёт из слоя — на Windows пункт
        // держит напечатанную `Alt+F4`, вне Windows остаётся без клавиши, потому что донор
        // называет её только для Windows. В обоих случаях клавишу держит оболочка: перехват
        // оставил бы приложение с двумя значениями одной клавиши.
        case 'file.quit':
          void quitApp();
          break;
        // TC 3.2 (#331): тот же вход, что и клавиша — режим переключает одна функция,
        // иначе меню и `Ctrl+Q` разъехались бы по состоянию дока.
        case 'view.quickView':
          toggleQuickView();
          break;
        // TC 3.2 (#331 (в)): пункт меню повторяет `Ctrl+Shift+Q` — тот же переключатель,
        // иначе меню и клавиша разошлись бы по состоянию окна.
        case 'view.quickWindow':
          toggleQuickWindow();
          break;
        // TC 3.2 (#331 (г)): команда донорской `Configuration/Save position` — ширина,
        // полученная перетаскиванием, закрепляется между запусками только по ней.
        case 'view.saveQuickViewWidth':
          saveDockWidth();
          break;
        case 'view.resetQuickViewWidth':
          resetDockWidth();
          break;
        // TC 3.2 (#331 (г) шаг 2): положение и размер окна — донорская команда пишет их
        // отдельно для каждого экрана, поэтому вызов асинхронный и без `await` в диспетчере.
        case 'view.saveWindowGeometry':
          void saveWindowGeometry();
          break;
        case 'view.forgetWindowGeometries':
          forgetWindowGeometries();
          break;
      }
    },
    [activePanel, addLog, applyOrientation, askAddBookmark, askAdvancedSearch, askBookmarkFile, askChecksumList, askCreate, askDelete, askHash, askMultiRename, askOpen, askProperties, askReveal, askRename, askSpace, askVerifyChecksums, bookmarks, clearCompare, closeActivePanel, compareState, forgetWindowGeometries, goToHome, goToOtherPanelPath, goToRoot, openKnownDirectory, openPanelTerminal, orientation, openSettings, pasteClipboard, putSelectionOnClipboard, quitApp, refreshPanels, resetDockWidth, runPanelCommand, saveDockWidth, saveWindowGeometry, selectedOnly, showHelp, toggleCompareHideSame, toggleQuickView, toggleQuickWindow, toggleSelectedOnly, toggleSyncBrowse, transfer],
  );

  const handleToolbarAction = useCallback(
    (action: string, label: string) => {
      addLog(`Панель действий: ${label}`);
      switch (action) {
        case 'toolbar.up':
          runPanelCommand('up');
          break;
        case 'toolbar.refresh':
          refreshPanels();
          break;
        case 'toolbar.search':
          runPanelCommand('search');
          break;
        case 'toolbar.filter':
          runPanelCommand('filter');
          break;
        case 'toolbar.sort':
          runPanelCommand('sort');
          break;
        case 'toolbar.panels':
          setSinglePanel(false);
          break;
        case 'toolbar.single-panel':
          setSinglePanel(true);
          break;
        case 'toolbar.new-folder':
          askCreate(true);
          break;
        case 'toolbar.select-all':
          setSelectionCommand((current) => ({ side: activePanel, kind: 'all', token: current.token + 1 }));
          break;
        case 'toolbar.clear-selection':
          setSelectionCommand((current) => ({ side: activePanel, kind: 'none', token: current.token + 1 }));
          break;
      }
    },
    [activePanel, addLog, askCreate, refreshPanels, runPanelCommand],
  );

  /// Диалог плана открывается до применения, а «зеркалировать с удалением»
  /// пересчитывает тот же план в разрушающем режиме — отсюда ref вместо рекурсии.
  const syncFlowRef = useRef<(deleteFiles: boolean, checksum?: boolean) => Promise<void>>(async () => {});
  // Тот же приём, что у `syncFlowRef`: горячая клавиша и меню объявлены выше потока.
  const compareFlowRef = useRef<(deep: boolean) => Promise<void>>(async () => {});

  const syncFlow = useCallback(
    async (deleteFiles: boolean, checksum = false) => {
      if (singlePanel) {
        addLog('Синхронизация: включите две панели', 'warning');
        return;
      }
      const source = selections[activePanel].path;
      const destination = targetPath;
      if (!source || !destination) {
        addLog('Синхронизация: в обеих панелях должны быть открыты каталоги', 'warning');
        return;
      }
      if (source === destination) {
        addLog('Синхронизация: источник и приёмник — один и тот же каталог', 'warning');
        return;
      }
      try {
        const plan = await syncPlan(source, destination, deleteFiles, checksum);
        const task: Task = {
          kind: 'sync',
          source,
          destination,
          delete: deleteFiles,
          engine: plan.engine,
          checksum,
        };
        const description = `Синхронизация${deleteFiles ? ' (зеркало)' : ''}${checksum ? ' (по содержимому)' : ''}: ${source} → ${destination}`;
        const actions = deleteFiles
          ? [
              { label: 'Применить зеркало', danger: true, onSubmit: () => void startTask(task, description) },
              ...(!checksum && plan.engine === 'rsync'
                ? [{ label: 'Сравнить содержимое', onSubmit: () => void syncFlowRef.current(true, true) }]
                : []),
            ]
          : [
              { label: 'Синхронизировать', onSubmit: () => void startTask(task, description) },
              {
                label: 'Зеркалировать с удалением',
                danger: true,
                onSubmit: () => void syncFlowRef.current(true),
              },
              ...(!checksum && plan.engine === 'rsync'
                ? [{ label: 'Сравнить содержимое', onSubmit: () => void syncFlowRef.current(false, true) }]
                : []),
            ];
        if (!plan.canApply) actions.length = 0;
        setDialog({
          kind: 'plan',
          title: deleteFiles ? 'Зеркальная синхронизация' : 'Синхронизация каталогов',
          source,
          destination,
          engine: plan.engine,
          plan,
          checksum,
          actions,
        });
        addLog(
          `Синхронизация: план готов (${plan.engine}${checksum ? ', по содержимому' : ''}), затронется ${formatCount(
            plan.added + plan.updated + plan.deleted,
          )}`,
        );
        if (!plan.canApply) addLog('Синхронизация: план неполный, применение заблокировано', 'warning');
      } catch (error) {
        addLog(`Синхронизация: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [activePanel, addLog, selections, singlePanel, startTask, targetPath],
  );

  useEffect(() => {
    syncFlowRef.current = syncFlow;
  }, [syncFlow]);

  /// Сравнение каталогов панелей (TC 2.11, `Shift`+`F2`). Считает `compare_directories`
  /// в Rust, а здесь — запуск, журнал и состояние: панели получают одним токеном
  /// свою половину ответа. Правила отметки («новее», а не «всё разное») в
  /// `lib/compare.ts`; левая сторона — левая панель, поэтому вердикты `newer` и
  /// `older` читаются каждой панелью про себя.
  const compareFlow = useCallback(
    async (deep: boolean) => {
      if (singlePanel) {
        addLog('Сравнение: включите две панели', 'warning');
        return;
      }
      const left = selections.left.path;
      const right = selections.right.path;
      if (!left || !right) {
        addLog('Сравнение: в обеих панелях должны быть открыты каталоги', 'warning');
        return;
      }
      try {
        const outcome = await compareDirectories(left, right, deep, showHidden);
        setCompareState((previous) => ({
          outcome,
          token: (previous?.token ?? 0) + 1,
          hideSame: previous?.hideSame ?? false,
        }));
        addLog(`Сравнение: ${left} ↔ ${right}${deep ? ' (с подкаталогами)' : ''}`);
        // Ошибки чтения отдельных каталогов не отменяют сравнение: без этой строки
        // неполный ответ выглядел бы как полный список различий.
        outcome.warnings.slice(0, 3).forEach((warning) => addLog(`Сравнение: ${warning}`, 'warning'));
        if (outcome.warnings.length > 3) {
          addLog(`Сравнение: и ещё ${formatNumber(outcome.warnings.length - 3)} предупреждений`, 'warning');
        }
      } catch (error) {
        addLog(`Сравнение: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [addLog, selections, showHidden, singlePanel],
  );

  useEffect(() => {
    compareFlowRef.current = compareFlow;
  }, [compareFlow]);


  const runQuickAction = useCallback(
    (label: string) => {
      switch (label) {
        case 'Копировать':
          void transfer(false);
          break;
        case 'Переместить':
          void transfer(true);
          break;
        case 'Синхронизировать':
          void syncFlowRef.current(false);
          break;
        case 'Удалить':
          askDelete(false);
          break;
        default:
          addLog(`${label}: операция ещё не подключена`, 'warning');
      }
    },
    [addLog, askDelete, transfer],
  );

  const activeSelection = selections[activePanel];

  const layout = layoutClasses(orientation, singlePanel, quickViewSource);

  return (
    <div className="flex h-full min-h-[640px] flex-col overflow-hidden bg-[#0c0f15] text-slate-200">
      <header className="flex h-9 shrink-0 items-center border-b border-white/8 bg-[#0e1219] pl-2 pr-3">
        <div className="mr-3 flex items-center gap-2 border-r border-white/8 pr-3">
          <span
            aria-hidden="true"
            className="flex h-[26px] items-center justify-center rounded-md bg-blue-500/16 px-1.5 text-[10px] font-bold tracking-tight text-blue-300"
          >
            BMF
          </span>
          <span className="text-[12px] font-semibold tracking-wide text-slate-200">Filer</span>
        </div>
        <MenuBar
          onAction={handleMenuAction}
          showHidden={showHidden}
          bookmarks={bookmarks}
          compareActive={compareState !== null}
          compareHideSame={compareState?.hideSame ?? false}
          orientation={orientation}
          selectedOnly={selectedOnly[activePanel]}
          quickView={quickView !== null}
          quickWindow={quickWindow !== null}
          quickViewWidth={dockWidth}
          quickViewWidthSaved={settings.quickViewWidth}
          windowGeometryCount={Object.keys(settings.windowGeometries).length}
          syncBrowse={settings.syncBrowse}
        />
        <div className="ml-auto flex items-center gap-3">
          <span className="rounded-full border border-blue-400/15 bg-blue-500/8 px-2 py-0.5 text-[10px] font-medium text-blue-300">
            Прототип UI
          </span>
          {!limitsAreDefault(limits) && (
            <span
              data-transfer-limits={limitsSummary(limits)}
              className="rounded-full border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200"
            >
              {limitsSummary(limits)}
            </span>
          )}
          <button
            type="button"
            title="Справка"
            aria-label="Справка"
            onClick={() => showHelp('start')}
            className="text-slate-500 transition-colors hover:text-slate-200"
          >
            <CircleHelp size={15} />
          </button>
          <button
            type="button"
            title={settings.editor ? `Настройки — правка: ${settings.editor}` : 'Настройки'}
            aria-label="Настройки"
            onClick={() => openSettings()}
            className="text-slate-500 transition-colors hover:text-slate-200"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      <Toolbar onAction={handleToolbarAction} />

      <main className={layout.main} style={dockGrid ?? undefined} data-orientation={orientation} data-quick-view={quickViewSource ?? 'off'}>
        <FilePanel
          side="left"
          active={activePanel === 'left'}
          showHidden={showHidden}
          hidden={(singlePanel && activePanel !== 'left') || quickViewPaneSide === 'left'}
          onActivate={setActivePanel}
          onLog={addLog}
          onOpenEntry={openEntry}
          onSelectionChange={handleSelectionChange}
          onCursorChange={handleCursorChange}
          initialPaths={workspace.left.paths}
          initialVisits={workspace.left.visits}
          initialLocks={workspace.left.locks}
          initialActiveIndex={workspace.left.active}
          onTabsChange={handleTabsChange}
          onTransferEntries={transferDropped}
          dropActive={externalDropSide === 'left'}
          reloadToken={reloadToken}
          selectionCommand={selectionCommand}
          panelCommand={panelCommand}
          onMenuAction={handleMenuAction}
          clipboardFilled={fileClipboard !== null}
          editorProgram={settings.editor}
          showTabLockMark={settings.showTabLockMark}
          tabLockReturnOnSwitch={settings.tabLockReturnOnSwitch}
          sessionColors={settings.sessionColors}
          onSessionColor={applySessionColor}
          columnKeys={settings.columns.left}
          columnWidths={settings.columnWidths.left}
          onColumnWidth={applyColumnWidth}
          hexWidth={settings.hexBytesPerLine}
          onHexWidth={applyHexWidth}
          searchCommand={searchCommand ?? undefined}
          searchPatch={searchPatch ?? undefined}
          compare={compareLeft}
          onCompareClear={clearCompare}
          onCompareHideSame={toggleCompareHideSame}
          selectedOnly={selectedOnly.left}
          onSelectedOnlyChange={(next) => toggleSelectedOnly('left', next)}
          onAdvancedSearch={askAdvancedSearch}
          cmdHistory={cmdHistory}
          onCommandHistory={rememberCommand}
          onCommandHistoryDrop={forgetCommand}
          markPresets={markPresets}
          onSaveMarkPreset={saveMarkPreset}
          onDeleteMarkPreset={deleteMarkPreset}
        />

        <div className={layout.rail} data-rail={orientation}>
          <QuickAction icon={Copy} label="Копировать" onClick={() => runQuickAction('Копировать')} />
          <QuickAction icon={Move} label="Переместить" onClick={() => runQuickAction('Переместить')} />
          <QuickAction icon={RefreshCw} label="Синхронизировать" onClick={() => runQuickAction('Синхронизировать')} />
          <div className="my-1 h-px w-6 bg-white/8" />
          <QuickAction icon={Trash2} label="Удалить" danger onClick={() => runQuickAction('Удалить')} />
          <div className={`${layout.railHint} text-[9px] uppercase tracking-wider text-slate-600`} data-rail-hint>
            {orientation === 'stacked' ? <ArrowUpDown size={13} /> : <ArrowLeftRight size={13} />}
            <span>{activePanel === 'left' ? (orientation === 'stacked' ? 'L ↓ R' : 'L → R') : orientation === 'stacked' ? 'R ↑ L' : 'R → L'}</span>
          </div>
        </div>

        <FilePanel
          side="right"
          active={activePanel === 'right'}
          showHidden={showHidden}
          hidden={(singlePanel && activePanel !== 'right') || quickViewPaneSide === 'right'}
          onActivate={setActivePanel}
          onLog={addLog}
          onOpenEntry={openEntry}
          onSelectionChange={handleSelectionChange}
          onCursorChange={handleCursorChange}
          initialPaths={workspace.right.paths}
          initialVisits={workspace.right.visits}
          initialLocks={workspace.right.locks}
          initialActiveIndex={workspace.right.active}
          onTabsChange={handleTabsChange}
          onTransferEntries={transferDropped}
          dropActive={externalDropSide === 'right'}
          reloadToken={reloadToken}
          selectionCommand={selectionCommand}
          panelCommand={panelCommand}
          onMenuAction={handleMenuAction}
          clipboardFilled={fileClipboard !== null}
          editorProgram={settings.editor}
          showTabLockMark={settings.showTabLockMark}
          tabLockReturnOnSwitch={settings.tabLockReturnOnSwitch}
          sessionColors={settings.sessionColors}
          onSessionColor={applySessionColor}
          columnKeys={settings.columns.right}
          columnWidths={settings.columnWidths.right}
          onColumnWidth={applyColumnWidth}
          hexWidth={settings.hexBytesPerLine}
          onHexWidth={applyHexWidth}
          searchCommand={searchCommand ?? undefined}
          searchPatch={searchPatch ?? undefined}
          compare={compareRight}
          onCompareClear={clearCompare}
          onCompareHideSame={toggleCompareHideSame}
          selectedOnly={selectedOnly.right}
          onSelectedOnlyChange={(next) => toggleSelectedOnly('right', next)}
          onAdvancedSearch={askAdvancedSearch}
          cmdHistory={cmdHistory}
          onCommandHistory={rememberCommand}
          onCommandHistoryDrop={forgetCommand}
          markPresets={markPresets}
          onSaveMarkPreset={saveMarkPreset}
          onDeleteMarkPreset={deleteMarkPreset}
        />

        {quickView !== null && (
          <QuickViewPane
            side={quickViewPaneSide ?? 'right'}
            edge={dockEdge}
            width={dockWidth}
            entry={quickViewEntry}
            view={dockQuickView.view}
            footprint={dockQuickView.footprint}
            className={layout.pane}
            onClose={toggleQuickView}
            onDockKey={handleQuickViewDockKey}
            onWidth={handleDockWidth}
          />
        )}
        {/* Отдельное окно быстрого просмотра (TC 3.2, #331 (в)): `fixed`, поэтому не
            занимает ячейку сетки и не схлопывает панели — в отличие от дока, которому нужна
            дорожка противоположной панели. */}
        {quickWindow !== null && (
          <QuickViewWindow
            side={quickWindow.side}
            entry={quickWindowEntry}
            view={windowQuickView.view}
            footprint={windowQuickView.footprint}
            onClose={toggleQuickWindow}
            onWindowKey={handleQuickViewWindowKey}
          />
        )}
      </main>

      <div className="flex h-10 shrink-0 items-center gap-2 border-y border-white/7 bg-[#10141c] px-3">
        <span className="mr-1 text-[10px] font-medium uppercase tracking-[0.12em] text-slate-600">Быстрые действия</span>
        <CommandButton icon={Copy} label="Копировать" shortcut="F5" onClick={() => runQuickAction('Копировать')} />
        <CommandButton icon={Move} label="Переместить" shortcut="F6" onClick={() => runQuickAction('Переместить')} />
        <CommandButton icon={RefreshCw} label="Синхронизировать" shortcut="Alt+S" onClick={() => runQuickAction('Синхронизировать')} />
        <CommandButton icon={Trash2} label="Удалить" shortcut="Del" danger onClick={() => runQuickAction('Удалить')} />
        <div className="ml-auto flex min-w-0 items-center gap-2 text-[11px] text-slate-500">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-400" />
          <span className="truncate">
            {activeSelection.scope
              ? `${activePanel === 'left' ? 'Левая' : 'Правая'} панель: всего ${formatCount(activeSelection.scope.total)}`
              : activeSelection.entries.length > 0
                ? `${activePanel === 'left' ? 'Левая' : 'Правая'} панель: ${formatCount(activeSelection.entries.length)}`
                : 'Выделите объект в активной панели'}
          </span>
        </div>
      </div>

      <BottomDock
        logs={logs}
        jobs={jobs}
        onClearLogs={() => setLogs([])}
        onPause={pause}
        onResume={resume}
        onCancel={cancel}
        onFinishFile={finishFile}
      />

      <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-white/8 bg-[#111720] px-3 text-[10px] text-slate-500">
        <span className={`flex items-center gap-1.5 ${activeJob ? 'text-blue-300' : 'text-emerald-400'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${activeJob ? 'animate-pulse bg-blue-400' : 'bg-emerald-400'}`} />
          {activeJob ? 'Есть активная задача' : 'Готово'}
        </span>
        <span className="h-3 w-px bg-white/8" />
        <span className="min-w-0 flex-1 truncate">{activeSelection.path || 'Локальная файловая система'}</span>
        {activeJob && (
          <span className="flex items-center gap-2 text-blue-300">
            <span className="tabular-nums">
              {activeJob.label} {activeJob.step}/{activeJob.total}
            </span>
            <span className="h-1 w-24 overflow-hidden rounded-full bg-white/10">
              <span
                className="block h-full rounded-full bg-blue-400/70 transition-[width] duration-200"
                style={{ width: `${Math.round((activeJob.step / Math.max(activeJob.total, 1)) * 100)}%` }}
              />
            </span>
            <button
              type="button"
              onClick={() => void cancel(activeJob.id)}
              className="rounded border border-red-400/25 px-1.5 py-0.5 text-red-300 transition-colors hover:bg-red-500/12"
            >
              Отменить (Esc)
            </button>
          </span>
        )}
        <span className="flex items-center gap-1.5" data-layout-summary>
          <ChevronRight size={10} /> {singlePanel ? '1 панель' : '2 панели'} · {orientationLabel(orientation)}
        </span>
        <span className="hidden sm:inline">UTF-8</span>
        <span className="text-slate-600">v{APP_VERSION}</span>
      </footer>

      {dialog && <Dialog request={dialog} onClose={closeDialog} />}
    </div>
  );
}

interface QuickActionProps {
  icon: typeof Copy;
  label: string;
  danger?: boolean;
  onClick: () => void;
}

function QuickAction({ icon: Icon, label, danger, onClick }: QuickActionProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`relative flex h-8 w-8 items-center justify-center rounded-md border transition-colors ${
        danger
          ? 'border-transparent text-slate-500 hover:border-red-400/20 hover:bg-red-500/10 hover:text-red-300'
          : 'border-white/8 bg-[#151b24] text-slate-400 shadow-sm hover:border-blue-400/25 hover:bg-blue-500/12 hover:text-blue-300'
      }`}
    >
      <Icon size={15} strokeWidth={1.8} />
      <span
        title="Функция подключена"
        className="absolute -right-0.5 -top-0.5 flex h-3 w-3 items-center justify-center rounded-full bg-emerald-500 text-white shadow"
      >
        <CheckCircle2 size={9} strokeWidth={2.5} />
      </span>
    </button>
  );
}

interface CommandButtonProps {
  icon: typeof Copy;
  label: string;
  shortcut: string;
  danger?: boolean;
  onClick: () => void;
}

function CommandButton({ icon: Icon, label, shortcut, danger, onClick }: CommandButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors ${
        danger
          ? 'border-transparent text-slate-500 hover:border-red-400/20 hover:bg-red-500/10 hover:text-red-300'
          : 'border-white/8 bg-[#161c26] text-slate-300 hover:border-blue-400/25 hover:bg-blue-500/10 hover:text-blue-200'
      }`}
    >
      <Icon size={13} />
      <span>{label}</span>
      <CheckCircle2 size={10} className="text-emerald-400" aria-label="Функция подключена" />
      <span className="ml-1 text-[9px] text-slate-600">{shortcut}</span>
    </button>
  );
}
