export type PanelSide = 'left' | 'right';

export type LogLevel = 'info' | 'success' | 'warning' | 'error';

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number | null;
  modified: number | null;
  readOnly: boolean;
  hidden: boolean;
  extension: string | null;
  unavailable: boolean;
}

export type DirectorySortKey = 'name' | 'size' | 'modified';
export type DirectorySortDirection = 'asc' | 'desc';

export interface DirectoryViewSettings {
  sort: DirectorySortKey;
  direction: DirectorySortDirection;
  query: string;
  showHidden: boolean;
}

export interface DirectoryQuery extends DirectoryViewSettings {
  offset: number;
  limit: number;
}

export interface DirectoryPage {
  entries: FileEntry[];
  total: number;
  offset: number;
  limit: number;
}

export interface SelectionScope {
  query: string;
  showHidden: boolean;
  total: number;
}

export interface PanelSelection {
  path: string;
  entries: FileEntry[];
  scope?: SelectionScope;
}

/// Скоуп в контракте перетаскивания: тот же backend-скоуп «выделен весь каталог»,
/// но с каталогом-источником — приёмник лежит в другом пути и без границ
/// отметки не восстановить (#254 (г)).
export type DragScope = SelectionScope & { path: string };

/// `tabs` — окно списка вкладок активной панели (`Ctrl+Shift+A`, TC 2.7),
/// `lock-tab` — закрепление активной вкладки (`Ctrl+Shift+L`, TC 2.7, #229 (а)).
/// `tree` — дерево каталогов вместо списка активной панели (`Ctrl+F8`, TC 2.9).
/// Отдельная колонка дерева (`Ctrl+Shift+F8`) — шаг 4 той же строки плана.
/// `history-recent`/`history-frequent` — окно истории каталогов активной панели
/// (`Alt+Shift+↓`/`Alt+Shift+↑`, TC 3.10): список считается по журналу входов.
/// `edit` — правка файла под курсором во внешнем редакторе (`F4`, TC 3.3): цель
/// знает только панель, поэтому команда уходит ей, а не разбирается в `App`.
/// `preview` — окно внутреннего просмотрщика (`F3`, TC 3.1 шаг 2): тот же повод —
/// файл под курсором и его строка живут в панели, `App` передаёт только команду.
/// `cmd-history` — окно истории команд строки панели (`Alt+F8`, TC 3.7, #255 (а)
/// шаг 2): список общий и живёт в `App`, но подставить строку может только та
/// панель, у которой поле.
/// `tab-revert` — ручной возврат активной вкладки на закреплённый каталог
/// (`Ctrl+\`, TC 2.7, #332 (в) шаг 3): сохранённый путь живёт в её `lockRoot`,
/// а список вкладок знает только панель.
/// `file-next`/`file-prev` — шаг курсором по строкам из быстрого просмотра (`n`/`p`,
/// TC 3.2, #331 (б)): у донора quick view — окно Lister, и его клавиши листают
/// каталог, чью строку показывают. Курсор и его прокрутку знает только панель,
/// поэтому поверхность отдаёт команду вверх, а не двигает список сама.
export type PanelCommandKind =
  | 'up'
  | 'back'
  | 'forward'
  | 'refresh'
  | 'search'
  | 'filter'
  | 'sort'
  | 'open'
  | 'tabs'
  | 'lock-tab'
  | 'tab-revert'
  | 'tree'
  | 'history-recent'
  | 'history-frequent'
  | 'cmd-history'
  | 'edit'
  | 'preview'
  | 'columns-custom'
  | 'file-next'
  | 'file-prev'
  /// Выделение (TC 1.5): инверсия, группа по расширению и окно группы по размеру,
  /// дате и атрибутам. Команды идут панели, а не разбираются в `App`: отметка
  /// считается по загруженной странице каталога, и её знает только панель.
  | 'invert-selection'
  | 'mark-by-extension'
  | 'mark-group'
  | 'unmark-group'
  /// Снимок отметки (TC 1.5, #348): `save-selection` — явная команда пункта меню,
  /// `auto-save-selection` — то же молча перед файловой операцией, `restore-selection`
  /// — возврат набора (`Num /`). Снимок живёт в панели: какие пути отмечены и что
  /// лежит на загруженной странице знает только она.
  | 'save-selection'
  | 'auto-save-selection'
  | 'restore-selection'
  /// Донорская пара «Save selection to file» / «Load selection from file» (TC 1.5,
  /// #349): набор путей уходит в текстовый файл и возвращается из него. Окно пути
  /// рисует панель, и отметку применяет она же.
  | 'save-selection-file'
  | 'load-selection-file';

export interface PanelCommand {
  side: PanelSide;
  kind: PanelCommandKind;
  path?: string;
  token: number;
}

export interface Bookmark {
  id: string;
  label: string;
  path: string;
}

/// Имя, уже занятое в приёмнике: результат пред-проверки перед копированием.
export interface Conflict {
  name: string;
  source: string;
  target: string;
  sourceIsDir: boolean;
  targetIsDir: boolean;
  /// Метаданные обеих сторон для диалога конфликта (TC 2.2). `null` — значение не
  /// снималось: размер у каталога и всё у удалённой стороны. Время — миллисекунды
  /// от эпохи, как в `FileEntry`.
  sourceSize: number | null;
  sourceModified: number | null;
  targetSize: number | null;
  targetModified: number | null;
}

export interface TransferBlock {
  source: string;
  reason: string;
}

export interface TransferPreflight {
  conflicts: Conflict[];
  blocked: TransferBlock[];
}

/// Вердикт побайтового сравнения двух локальных файлов (диалог конфликта, TC 2.2).
/// `tool` — утилита ОС, которая его вынесла: вывод не пересказывается, поэтому
/// пользователю важно видеть, чем именно сравнивали.
export interface CompareReport {
  equal: boolean;
  leftSize: number;
  rightSize: number;
  tool: string;
}

export interface TransferCapacity {
  requiredBytes: number | null;
  availableBytes: number | null;
  freeInodes: number | null;
  estimatedEntries: number | null;
  warnings: string[];
  blockedReason: string | null;
}

export interface RenamePreflight {
  exists: boolean;
  same: boolean;
  compatible: boolean;
}

export interface CreatePreflight {
  exists: boolean;
  compatible: boolean;
}

export interface LogEntry {
  id: number;
  time: string;
  level: LogLevel;
  message: string;
}

/// Зеркало Rust-структуры `RenamePair`: одна строка плана группового
/// переименования. `caseOnly` — имя отличается только регистром; на случай-
/// нечувствительной ФС шаг исполняется через промежуточное имя.
export interface RenamePair {
  from: string;
  to: string;
  caseOnly: boolean;
}

/// Имя приёмника для одного источника: «Новое имя» в диалоге конфликта (TC 2.2).
/// Источник остаётся на месте — в отличие от `RenamePair` меняется только цель.
export interface TransferName {
  source: string;
  name: string;
}

/// Зеркало Rust-enum `Task`: сериализуется как {"kind": "...", ...полей}.
/// `base` — каталог, относительно которого сохраняются подпапки (TC 2.3);
/// пустая строка означает плоские имена приёмника. `renamed` — имена приёмника
/// для отдельных источников (TC 2.2); пустой список означает обычный перенос.
/// Один вариант на строку: `ipc_contract` разбирает союз построчно.
export type Task =
  | { kind: 'copy'; sources: string[]; destination: string; overwrite: boolean; base: string; renamed: TransferName[] }
  | { kind: 'move'; sources: string[]; destination: string; overwrite: boolean; base: string; renamed: TransferName[] }
  | { kind: 'rename'; from: string; to: string; overwrite: boolean }
  | { kind: 'rename_many'; pairs: RenamePair[] }
  | { kind: 'mkdir'; path: string }
  | { kind: 'touch'; path: string; updateExisting: boolean }
  | { kind: 'delete'; paths: string[]; permanent: boolean }
  | { kind: 'hash'; paths: string[]; algorithm: string }
  | { kind: 'reveal'; path: string }
  | { kind: 'open'; path: string }
  | { kind: 'sync'; source: string; destination: string; delete: boolean; engine: SyncEngine; checksum: boolean };

export type SyncEngine = 'robocopy' | 'rsync' | 'tar_pipe';

export interface SyncPlanEntry {
  action: 'add' | 'update' | 'delete' | 'extra';
  path: string;
  isDir: boolean;
  size: number | null;
}

/// Результат dry-run: что именно изменится на приёмнике.
export interface SyncPlan {
  engine: SyncEngine;
  entries: SyncPlanEntry[];
  truncated: boolean;
  added: number;
  updated: number;
  deleted: number;
  extra: number;
  bytes: number;
  warnings: string[];
  canApply: boolean;
}

/// Вердикт строки одной стороны. Относительный: `newer` в левой панели и `older`
/// в правой — одно и то же различие, увидленное с каждой стороны. `size_only` и
/// `conflict` сводке принадлежат, а выделению — нет: донор по справке отмечает
/// только более новые и отсутствующие объекты.
export type CompareVerdict = 'same' | 'only_here' | 'newer' | 'older' | 'size_only' | 'conflict';

export interface CompareRow {
  /// Абсолютный путь на своей стороне: панель оперирует абсолютными путями.
  path: string;
  name: string;
  isDir: boolean;
  /// Миллисекунды от эпохи и размер, как в `FileEntry`: вне загруженной страницы
  /// панель собирает помеченный объект из строки сравнения, иначе `F5` затронул бы
  /// только видимую часть различий.
  size: number | null;
  modified: number | null;
  /// Флаг «только чтение» той же стороны, что и список панели: он нужен
  /// объекту, который панель отмечает вне загруженной страницы.
  readOnly: boolean;
  verdict: CompareVerdict;
}

/// Объект той стороны, которого нет здесь. Выделить его нельзя — пути здесь нет.
export interface CompareMissingRow {
  path: string;
  name: string;
  isDir: boolean;
}

export interface CompareCounts {
  same: number;
  onlyHere: number;
  newer: number;
  older: number;
  sizeOnly: number;
  conflict: number;
  missingThere: number;
}

export interface CompareSide {
  root: string;
  rows: CompareRow[];
  missing: CompareMissingRow[];
  counts: CompareCounts;
  /// Достигнут потолок записей или глубины: выделение по такому ответу неполное.
  truncated: boolean;
}

export interface CompareOutcome {
  left: CompareSide;
  right: CompareSide;
  deep: boolean;
  warnings: string[];
}
