import {
  ClipboardCopy,
  ClipboardPaste,
  Check,
  Columns3,
  Copy,
  CopyX,
  ExternalLink,
  File,
  Filter,
  Folder,
  FolderOpen,
  FolderPlus,
  Hash,
  History,
  Info,
  ListChecks,
  MonitorCog,
  Pencil,
  Palette,
  PanelTop,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Search,
  Settings2,
  ShieldCheck,
  SquareTerminal,
  Star,
  Trash,
  Upload,
  X,
} from 'lucide-react';
import type { MenuNode } from '../components/MenuSurface';
import { formatBytes, formatDateTime } from './format';
import { filterSubmenu } from './filterPresets';
import { hashSubmenu } from './hash';
import { checksumListSubmenu } from './checksums';
import { SESSION_PALETTE } from './sessionColor';
import type { ShellPlatform } from './files';
import type { FileEntry } from '../types';

/// Чистый построитель состава контекстного меню (docs/CONTEXT_MENU.md §3–§5).
/// Модуль не читает navigator, document и размеры окна: все признаки приходят
/// параметром, поэтому таблица пунктов проверяется тестом на любой машине.

export type MenuContext =
  | 'entry-local-one'
  | 'entry-local-multi'
  | 'entry-remote'
  | 'list-empty'
  | 'search-hit'
  | 'tab';

export interface MenuEntry {
  path: string;
  isDir: boolean;
}

export interface ContextMenuInput {
  context: MenuContext;
  /// Цели операции в порядке панели. Пусто допустимо только для `list-empty`.
  entries: MenuEntry[];
  platform: ShellPlatform;
  /// Панель показывает локальный каталог: для SSH-каталога терминал и меню
  /// оболочки построены быть не могут.
  localPanel: boolean;
  /// Внутренний буфер файлов: при пустом «Вставить» остаётся видимым и гасится.
  clipboardFilled: boolean;
  /// Правый клик по активной вкладке: её закрытие отключается, а не скрывается.
  activeTab: boolean;
  /// Сколько вкладок повторяют путь другой вкладки: без них «Закрыть
  /// дубликаты» отключён, а не скрыт, чтобы меню не меняло ширину.
  duplicateTabs?: number;
  /// Вкладка закреплена (TC 2.7, #229 (а)): состояние влияет только на
  /// подпись и знак, действие остаётся одно.
  tabLocked?: boolean;
  /// Режим замка вкладки (TC 2.7, #332 (в)): `keep` — донорское «Lock this tab»,
  /// `revert` — «Locked, but directory changes allowed», `null` — замок снят.
  /// Второй режим меняет подпись пункта и галочку, но не запрет закрытия.
  tabLockMode?: 'keep' | 'revert' | null;
  /// Цвет вкладки по подписи подключения (WINSCP 1.6, «Session color»): идентификатор из
  /// палитры `sessionColor.ts` или `null`, когда цвета нет. Нужен для галочки у текущего пункта
  /// и для того, чтобы «Без цвета» был отключён на неокрашенной вкладке: пункт иначе выглядел бы
  /// работающим над пустотой, а отказ — молчаливым.
  tabColorId?: string | null;
}

/// Один вызов на панель: `FilePanel` знает контекст клика, а `App` получает уже
/// готовое действие, поэтому маршрутизация путей через меню не нужна.
export function buildContextMenu(input: ContextMenuInput): MenuNode[] {
  const flags = readFlags(input);
  switch (input.context) {
    case 'tab':
      return tabMenu(input, flags);
    case 'list-empty':
      return emptyAreaMenu(input, flags);
    case 'search-hit':
      return searchHitMenu(flags, input.entries.length);
    case 'entry-remote':
      return remoteMenu(input, flags);
    case 'entry-local-multi':
      return localMenu(input, flags, true);
    case 'entry-local-one':
      return localMenu(input, flags, false);
  }
}

/// Контекст выбирается здесь, а не в панели: иначе шесть списков пунктов и их
/// классификация разъехались бы по разным файлам.
export function resolveContext(options: {
  onTab: boolean;
  onSearchHit: boolean;
  entries: MenuEntry[];
  directory: string;
  remote: boolean;
}): MenuContext {
  if (options.onTab) return 'tab';
  if (options.onSearchHit) return 'search-hit';
  if (options.entries.length === 0) return 'list-empty';
  if (options.remote) return 'entry-remote';
  return options.entries.length > 1 ? 'entry-local-multi' : 'entry-local-one';
}

export function menuEntries(entries: FileEntry[]): MenuEntry[] {
  return entries.map((entry) => ({ path: entry.path, isDir: entry.isDir }));
}

/// Пути для нативного меню и для буфера: порядок сохраняется, повторы убираются
/// (клик по строке и выделение могут пересечься на одном объекте).
export function menuPaths(entries: MenuEntry[]): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  entries.forEach((entry) => {
    if (seen.has(entry.path)) return;
    seen.add(entry.path);
    paths.push(entry.path);
  });
  return paths;
}

/// Текст в буфер обмена браузера: по одному пути на строку, как в Total Commander.
export function pathsToClipboard(entries: MenuEntry[]): string {
  return menuPaths(entries).join('\n');
}

/// Имя — последний сегмент пути. Разделители разные: `/` для POSIX и удалённых
/// адресов (`host:/a/b`), `\` для Windows. Двоеточие хоста не сегмент, поэтому
/// берётся только хвост после разделителя.
function basename(path: string): string {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return index >= 0 ? path.slice(index + 1) : path;
}

/// Имена объектов в буфер: только имя (с расширением), по одному на строку,
/// порядок и дедупликация — как у `pathsToClipboard` (TC «Copy filenames»).
export function namesToClipboard(entries: MenuEntry[]): string {
  return menuPaths(entries).map(basename).join('\n');
}

/// Содержимое видимых колонок панели (Имя · Размер · Изменён) одной TSV-таблицей:
/// TC вставляет список в табличный редактор, и здесь те же три колонки, что и на
/// экране. Каталоги остаются без размера (в панели у них прочерк), пустая дата —
/// прочерк как в UI. Полные записи приходят из панели: `MenuEntry` несёт только путь.
export function columnsToClipboard(
  entries: Array<Pick<FileEntry, 'name' | 'isDir' | 'size' | 'modified'>>,
): string {
  return entries
    .map((entry) => [entry.name, entry.isDir ? '' : formatBytes(entry.size), formatDateTime(entry.modified)].join('\t'))
    .join('\n');
}

interface Flags {
  windows: boolean;
  revealLabel: string;
  local: boolean;
  isDir: boolean;
}

function readFlags(input: ContextMenuInput): Flags {
  const { platform } = input;
  return {
    windows: platform === 'windows',
    revealLabel: platform === 'windows'
      ? 'Показать в проводнике'
      : platform === 'macos'
        ? 'Показать в Finder'
        : 'Открыть в файловом менеджере',
    local: input.localPanel,
    isDir: Boolean(input.entries[0]?.isDir),
  };
}

const DIVIDER: MenuNode = { separator: true };

/// Семейство отметки (TC 1.5) — общий список локального и удалённого меню. Одна
/// функция, а не два копированных блока: шесть пунктов уже стояли в обоих меню
/// дословно, и правка «у одного из них» уходит в чужой список (замер Этапа 203,
/// кейс c04). Удалённая панель участвует: файл набора лежит локально, а отметка
/// ставится на строках загруженной страницы, каких бы ОС они ни были.
function selectionItems(): MenuNode[] {
  return [
    { label: 'Инвертировать выделение', shortcut: 'Num*', action: 'selection.invert', icon: ListChecks },
    // #350: клавиши названы у всех пунктов семейства отметки — у модификаторных
    // сочетаний цифровой группы другого входа в интерфейс нет.
    { label: 'Выделить по расширению', shortcut: 'Alt+Num+', action: 'selection.by-ext', icon: Filter },
    // TC 1.5: донор зовёт эти пункты из меню Mark и с клавиш цифровой группы
    // (`.sandbox/tc-help/options_mark.htm`), многоточие называет открытие окна.
    { label: 'Отметить группу…', shortcut: 'Num+', action: 'selection.mark-group', icon: Check },
    { label: 'Снять отметку с группы…', shortcut: 'Num-', action: 'selection.unmark-group', icon: X },
    // #348: донорские «Save selection» и «Restore selection» (`.sandbox/tc-help/
    // proc_select.htm`) стоят в том же семействе отметки. Многоточия нет: обе команды
    // без окна, а отказ называется строкой журнала.
    { label: 'Сохранить выделение', action: 'selection.save', icon: Save },
    { label: 'Восстановить выделение', shortcut: 'Num/', action: 'selection.restore', icon: RotateCcw },
    // #349: донорские «Save selection to file» / «Load selection from file» — те же
    // объекты, что снимок, но через текст на диске. Многоточие называет окно пути.
    { label: 'Сохранить выделение в файл…', action: 'selection.save-file', icon: Save },
    { label: 'Загрузить выделение из файла…', action: 'selection.load-file', icon: RotateCcw },
  ];
}

/// Подменю «Система»: всё, что делает сама ОС. На macOS и Linux нативного API
/// для показа контекстного меню нет, поэтому пункт скрыт, а не отключён.
function systemSubmenu(flags: Flags): MenuNode[] {
  const items: MenuNode[] = [];
  if (flags.windows) {
    items.push({ label: 'Стандартное меню ОС…', action: 'shell.os-menu', icon: MonitorCog });
  }
  items.push({ label: flags.revealLabel, action: 'file.reveal', icon: ExternalLink });
  if (flags.local) {
    items.push({ label: 'Открыть в терминале', action: 'panel.terminal', icon: SquareTerminal });
  }
  return items;
}

function systemGroup(flags: Flags): MenuNode {
  return { label: 'Система', icon: MonitorCog, children: systemSubmenu(flags) };
}

function localMenu(input: ContextMenuInput, flags: Flags, multi: boolean): MenuNode[] {
  const items: MenuNode[] = [];
  if (!multi) {
    items.push(
      { label: flags.isDir ? 'Войти' : 'Открыть', shortcut: 'Enter', action: 'file.open', icon: flags.isDir ? FolderOpen : File },
      // Диалог «Открыть с помощью…» — механизм shell32, на других ОС его нет.
      ...(flags.windows ? [{ label: 'Открыть с помощью…', action: 'shell.open-with', icon: ExternalLink }] : []),
      DIVIDER,
      { label: 'Переименовать', shortcut: 'F2', action: 'file.rename', icon: Settings2 },
    );
  }
  items.push(
    // Групповое переименование (TC 2.1) доступно и для одного объекта: поля
    // шаблона и счётчик полезны не только при массовой правке.
    { label: 'Групповое переименование', shortcut: 'Ctrl+M', action: 'file.renameMany', icon: ListChecks },
    { label: 'Копировать', shortcut: 'F5', action: 'file.copy', icon: Copy },
    { label: 'Переместить', shortcut: 'F6', action: 'file.move', icon: Upload },
    { label: 'Удалить в корзину', shortcut: 'Del', action: 'file.delete', icon: Trash },
    DIVIDER,
    { label: 'Вырезать', shortcut: 'Ctrl+X', action: 'clipboard.cut', icon: Scissors },
    { label: 'Копировать в буфер', shortcut: 'Ctrl+C', action: 'clipboard.copy', icon: ClipboardCopy },
    {
      label: multi ? 'Скопировать пути' : 'Скопировать путь',
      action: 'entry.copy-path',
      icon: ClipboardCopy,
    },
    { label: 'Скопировать имена', action: 'entry.copy-name', icon: ClipboardCopy },
    { label: 'Скопировать колонки', action: 'entry.copy-columns', icon: ClipboardCopy },
    DIVIDER,
    ...selectionItems(),
    // Пресеты фильтра (TC 1.4) — состояние списка, выполняет их сама панель.
    { ...filterSubmenu(), icon: Filter },
    DIVIDER,
    { label: 'Свойства', shortcut: 'Alt+Enter', action: 'file.properties', icon: Info },
    // TC 1.11: донор ставит пункт сразу за «Properties» (`.sandbox/tc-help/menu_files.htm`).
    // В меню удалённой панели его нет: своего обхода по SSH у команды нет, и пункт,
    // который всегда отказывает, только плодил бы ложный вход (#341).
    { label: 'Подсчитать занимаемое место…', shortcut: 'Ctrl+L', action: 'file.space', icon: Info },
    // Подменю вместо одного SHA-256: пользователь выбирает алгоритм (TC 1.12).
    { ...hashSubmenu(), icon: Hash },
    // TC 1.12: тот же вход, что в меню «Файлы». В меню удалённой панели пункта нет:
    // список сумм читается и пишется локально, а всегда отказывающий пункт плодил бы
    // ложный вход.
    { ...checksumListSubmenu(), icon: ShieldCheck },
    { label: 'Проверить контрольные суммы…', action: 'file.verifyChecksums', icon: ShieldCheck },
    systemGroup(flags),
  );
  return items;
}

function remoteMenu(input: ContextMenuInput, flags: Flags): MenuNode[] {
  const multi = input.entries.length > 1;
  const items: MenuNode[] = [];
  // Открыть удалённый файл панель не умеет (нет просмотрщика), а переход в
  // каталог есть — пункт остаётся только для одного каталога.
  if (flags.isDir && !multi) {
    items.push({ label: 'Войти', shortcut: 'Enter', action: 'file.open', icon: FolderOpen }, DIVIDER);
  }
  if (!multi) {
    // `Task::Rename` работает и поверх SSH: переименование — та же удалённая
    // команда с подтверждением перезаписи, что и по F2 в панели.
    items.push({ label: 'Переименовать', shortcut: 'F2', action: 'file.rename', icon: Settings2 });
  }
  items.push(
    // Групповое переименование доступно и здесь: каждая строка плана — удалённый
    // `mv` в том же каталоге, приёмник плана — имя, а не путь (Task::RenameMany).
    { label: 'Групповое переименование', shortcut: 'Ctrl+M', action: 'file.renameMany', icon: ListChecks },
    { label: 'Копировать в локальную панель', shortcut: 'F5', action: 'file.copy', icon: Copy },
    { label: 'Переместить', shortcut: 'F6', action: 'file.move', icon: Upload },
    // У SSH-сервера нет корзины: удаление сразу безвозвратное, askDelete(true).
    { label: 'Удалить навсегда', shortcut: 'Del', action: 'file.delete', icon: Trash },
    DIVIDER,
    { label: 'Вырезать', shortcut: 'Ctrl+X', action: 'clipboard.cut', icon: Scissors },
    { label: 'Копировать в буфер', shortcut: 'Ctrl+C', action: 'clipboard.copy', icon: ClipboardCopy },
    { label: multi ? 'Скопировать пути' : 'Скопировать путь', action: 'entry.copy-path', icon: ClipboardCopy },
    { label: 'Скопировать имена', action: 'entry.copy-name', icon: ClipboardCopy },
    { label: 'Скопировать колонки', action: 'entry.copy-columns', icon: ClipboardCopy },
    DIVIDER,
    ...selectionItems(),
    { ...filterSubmenu(), icon: Filter },
    DIVIDER,
    { label: 'Свойства', shortcut: 'Alt+Enter', action: 'file.properties', icon: Info },
  );
  return items;
}

function emptyAreaMenu(input: ContextMenuInput, flags: Flags): MenuNode[] {
  return [
    { label: 'Создать каталог', shortcut: 'F7', action: 'new.folder', icon: FolderPlus },
    { label: 'Создать файл', shortcut: 'F4', action: 'new.file', icon: File },
    DIVIDER,
    {
      label: 'Вставить',
      shortcut: 'Ctrl+V',
      action: 'clipboard.paste',
      icon: ClipboardPaste,
      disabled: !input.clipboardFilled,
    },
    DIVIDER,
    { label: 'Выделить всё', shortcut: 'Ctrl+A', action: 'selection.all', icon: Check },
    { label: 'Снять выделение', shortcut: 'Ctrl+Num-', action: 'selection.none', icon: X },
    { label: 'Инвертировать выделение', shortcut: 'Num*', action: 'selection.invert', icon: ListChecks },
    DIVIDER,
    { label: 'Обновить', shortcut: 'Ctrl+R', action: 'panel.refresh', icon: RefreshCw },
    { label: 'Поиск', shortcut: 'Ctrl+F', action: 'panel.search', icon: Search },
    // #246 (б): окно истории вызывается и мышью. Журнал принадлежит активной
    // вкладке, поэтому пункты стоят в меню панели, а не в меню строки.
    { label: 'История каталогов', shortcut: 'Alt+Shift+Down', action: 'panel.history-recent', icon: History },
    { label: 'Часто используемые каталоги', shortcut: 'Alt+Shift+Up', action: 'panel.history-frequent', icon: Star },
    // TC 3.6, шаг 2: состав задаётся в окне настроек, а `Shift+F1` переключает
    // панель между своим набором и подробным. Оба входа стоят в меню, чтобы их
    // находили без справки.
    { label: 'Свой набор колонок', shortcut: 'Shift+F1', action: 'panel.columns-custom', icon: Columns3 },
    { label: 'Настроить колонки…', icon: Settings2, action: 'settings.columns' },
    // Пусто и из-за маски: «Все файлы» снимает фильтр, не трогая каталог.
    { ...filterSubmenu(), icon: Filter },
    // SSH-путь не существует для локальной оболочки: ни проводника, ни терминала.
    ...(flags.local ? [systemGroup(flags)] : []),
  ];
}

/// Меню строки результата поиска (TC 2.4). Цель — та же, что и у обычного
/// выделения: найденные объекты лежат в разных каталогах, поэтому «Показать в
/// каталоге» и переход имеют смысл только для одной строки, а пакетные операции
/// работают по всему выделению.
function searchHitMenu(flags: Flags, count: number): MenuNode[] {
  const multi = count > 1;
  return [
    ...(multi
      ? []
      : [
          { label: flags.isDir ? 'Войти' : 'Открыть', shortcut: 'Enter', action: 'file.open', icon: flags.isDir ? FolderOpen : File },
          { label: flags.revealLabel, action: 'file.reveal', icon: ExternalLink },
          DIVIDER,
        ]),
    { label: 'Копировать', shortcut: 'F5', action: 'file.copy', icon: Copy },
    { label: 'Переместить', shortcut: 'F6', action: 'file.move', icon: Upload },
    { label: 'Групповое переименование', shortcut: 'Ctrl+M', action: 'file.renameMany', icon: ListChecks },
    { label: 'Удалить в корзину', shortcut: 'Del', action: 'file.delete', icon: Trash },
    DIVIDER,
    { label: 'Вырезать', shortcut: 'Ctrl+X', action: 'clipboard.cut', icon: Scissors },
    { label: 'Копировать в буфер', shortcut: 'Ctrl+C', action: 'clipboard.copy', icon: ClipboardCopy },
    { label: multi ? 'Скопировать пути' : 'Скопировать путь', action: 'entry.copy-path', icon: ClipboardCopy },
    { label: 'Скопировать имена', action: 'entry.copy-name', icon: ClipboardCopy },
    DIVIDER,
    { label: 'Свойства', shortcut: 'Alt+Enter', action: 'file.properties', icon: Info },
    { ...hashSubmenu(), icon: Hash },
  ];
}

function tabMenu(input: ContextMenuInput, flags: Flags): MenuNode[] {
  return [
    { label: 'Обновить', action: 'tab.refresh', icon: RefreshCw },
    { label: 'Открыть в новой вкладке', action: 'tab.new-here', icon: Folder },
    {
      // Донор держит в меню обе команды закрепления: «Lock this tab» и «Locked, but
      // directory changes allowed» (`.sandbox/tc-help/foldertabs.htm`). Подпись
      // пункта говорит, что произойдёт с вкладкой: снятие своего режима или перевод
      // в другой.
      label:
        input.tabLockMode === 'keep'
          ? 'Открепить вкладку'
          : input.tabLockMode === 'revert'
            ? 'Закрепить без смены каталога'
            : 'Закрепить вкладку',
      shortcut: 'Ctrl+Shift+L',
      action: 'tab.lock',
      icon: input.tabLockMode === 'keep' ? PinOff : Pin,
    },
    {
      label: input.tabLockMode === 'revert' ? 'Открепить возврат каталога' : 'Закрепить с возвратом каталога',
      action: 'tab.lock-revert',
      icon: input.tabLockMode === 'revert' ? PinOff : RotateCcw,
    },
    { label: 'Переименовать вкладку', action: 'tab.rename', icon: Pencil },
    {
      // Донор ведёт цвет из меню уже открытого сеанса: «To change color of already opened
      // session go to Tabs > Color»
      // (https://winscp.net/eng/docs/task_connections#session_color), и Total Commander печатает
      // пункты цветов в контекстном меню текущей вкладки, когда печать цветов включена
      // («>0 - Show view mode tab colors and icons in main menu and current tab context menu»,
      // `.sandbox/tc-help/whats_new.htm`). Имена цветов — не украшение: живого прогона меню на
      // Windows нет (#247), и без имени признак был бы ненаблюдаем.
      label: 'Цвет вкладки',
      icon: Palette,
      children: [
        ...SESSION_PALETTE.map((color) => ({
          label: color.label,
          action: `tab.color.${color.id}`,
          checked: input.tabColorId === color.id,
        })),
        DIVIDER,
        // Донорский `-1=disabled` («ActiveTabColor=-1 — Color of active tab, RGB value,
        // -1=disabled», `.sandbox/tc-help/inisettings3.htm`): снятие цвета — отдельный пункт, а
        // не повторный выбор того же.
        { label: 'Без цвета', action: 'tab.color.none', disabled: !input.tabColorId },
      ],
    },
    { label: 'Список вкладок', action: 'tab.list', icon: ListChecks },
    DIVIDER,
    // Активную вкладку закрыть нельзя: пункт отключён, чтобы меню не меняло ширину.
    // Закреплённую нельзя по донору: «Locked tabs (these are tabs which cannot be
    // deleted)» (`.sandbox/tc-help/dlg_configfoldertabs.htm`).
    { label: 'Закрыть вкладку', action: 'tab.close', icon: X, disabled: input.activeTab || input.tabLocked === true },
    { label: 'Закрыть другие', action: 'tab.close-others', icon: PanelTop },
    { label: 'Закрыть дубликаты', action: 'tab.close-duplicates', icon: CopyX, disabled: (input.duplicateTabs ?? 0) === 0 },
    DIVIDER,
    { label: 'Скопировать путь', action: 'entry.copy-path', icon: ClipboardCopy },
    ...(flags.local ? [systemGroup(flags)] : []),
  ];
}
