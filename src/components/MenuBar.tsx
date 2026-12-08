import { useEffect, useRef, useState } from 'react';
import type { Bookmark as BookmarkEntry } from '../types';
import type { MenuNode } from './MenuSurface';
import { MenuList } from './MenuSurface';
import { orientationMenuItem, type PanelOrientation } from '../lib/layout';
import { currentPlatform } from '../lib/files';
import { quitShortcutKey } from '../lib/hotkeys';
import { checksumListSubmenu } from '../lib/checksums';
import {
  ArrowLeftRight,
  ArrowUp,
  Bookmark,
  Check,
  CircleHelp,
  ClipboardPaste,
  Columns3,
  Copy,
  EyeOff,
  File,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  Hash,
  House,
  LayoutPanelTop,
  ListChecks,
  ListTree,
  MonitorCog,
  PanelsTopLeft,
  Plus,
  Repeat,
  RotateCcw,
  Rows3,
  Save,
  Scissors,
  ScanEye,
  Settings2,
  ShieldCheck,
  SquareTerminal,
  Terminal,
  Trash2,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react';

interface MenuDefinition {
  label: string;
  icon: LucideIcon;
  items: MenuNode[];
}

const menus: MenuDefinition[] = [
  {
    label: 'Файл',
    icon: File,
    items: [
      {
        label: 'Новый',
        icon: Plus,
        children: [
          { label: 'Каталог', icon: FolderPlus, shortcut: 'F7', action: 'new.folder' },
          { label: 'Файл', icon: File, shortcut: 'F4', action: 'new.file' },
          {
            label: 'Подключение',
            icon: MonitorCog,
            children: [
              { label: 'SFTP', icon: SquareTerminal, action: 'connection.sftp' },
              { label: 'FTP', icon: Upload, action: 'connection.ftp', disabled: true },
            ],
          },
        ],
      },
      { label: 'Открыть', icon: Folder, shortcut: 'Enter', action: 'file.open' },
      { separator: true },
      { label: 'Переименовать', icon: Settings2, shortcut: 'F2', action: 'file.rename' },
      // TC 2.1: тот же диалог доступен и для одного файла — счётчик и дата нужны
      // не только при массовой правке.
      { label: 'Групповое переименование', icon: ListChecks, shortcut: 'Ctrl+M', action: 'file.renameMany' },
      { label: 'Копировать', icon: File, shortcut: 'F5', action: 'file.copy' },
      { label: 'Переместить', icon: Upload, shortcut: 'F6', action: 'file.move' },
      { label: 'Удалить', icon: Folder, shortcut: 'Del', action: 'file.delete' },
      { separator: true },
      { label: 'Свойства', icon: ListTree, shortcut: 'Alt+Enter', action: 'file.properties' },
      // TC 1.11: донор держит пункт сразу за «Properties» («Properties», «Calculate occupied
      // space...», «Multi-rename tool...», `.sandbox/tc-help/menu_files.htm`), а клавишу
      // называет свою — `Ctrl+L` (`.sandbox/tc-help/keyboard.htm`).
      { label: 'Подсчитать занимаемое место…', icon: ListTree, shortcut: 'Ctrl+L', action: 'file.space' },
      { label: 'Показать в проводнике', icon: Folder, action: 'file.reveal' },
      { label: 'Хеш SHA-256', icon: Hash, action: 'file.hash' },
      // TC 1.12: донор держит блок сумм перед разделителем и «Quit» («Create Checksum
      // File(s) (CRC32, MD5, SHA1)...», «Verify CRC checksums (from SFV files)»,
      // `.sandbox/tc-help/menu_files.htm`). Ускорителя в меню донора нет, поэтому и здесь
      // клавиша не печатается. Название шире донорского: сверка читает не только SFV.
      // Метод выбирается подменю, а не диалогом: форма списка следует за методом, и
      // пункты остаются в том же порядке, что `CHECKSUM_ALGORITHMS`.
      { ...checksumListSubmenu(), icon: ShieldCheck },
      { label: 'Проверить контрольные суммы…', icon: ShieldCheck, action: 'file.verifyChecksums' },
      { separator: true },
      // Донорский «Quit» — последний пункт меню Files («Menu Files … Quit»,
      // `.sandbox/tc-help/menu_files.htm`). Клавишу выхода донор называет только для
      // Windows («File operations … ALT+F4 Exit», `.sandbox/tc-help/menu_fileoperations.htm`),
      // поэтому её печатает слой `quitShortcutKey` по платформе, а не разметка меню.
      { label: 'Закрыть', icon: X, action: 'file.quit' },
    ],
  },
  {
    // WINSCP 1.5: донор держит эти четыре перехода в подменю «Go To» обеих панелей
    // (https://winscp.net/eng/docs/ui_commander_menu — «Parent Directory (BkSp)»,
    // «Root Directory (Ctrl+\)», «Home Directory (Ctrl+H)», «Path from Other Panel (Ctrl+.)»).
    // Меню одно, потому что переход относится к активной панели: у донора сторона выбирается
    // тем, в каком меню стоит курсор, а здесь сторона — свойство самой панели.
    // У «В корень» и «Домашняя папка» клавиши не напечатано: донорские `Ctrl+\` и `Ctrl+H`
    // здесь заняты возвратом закреплённой вкладки и скрытыми файлами. Пункты не тухнут —
    // отказ называет приложение журналом, как это делает `Backspace` на корне.
    label: 'Перейти',
    icon: FolderOpen,
    items: [
      { label: 'На уровень вверх', icon: ArrowUp, shortcut: 'Backspace', action: 'goto.parent' },
      { label: 'В корень', icon: FolderUp, action: 'goto.root' },
      { label: 'Домашняя папка', icon: House, action: 'goto.home' },
      { separator: true },
      { label: 'Путь из другой панели', icon: ArrowLeftRight, shortcut: 'Ctrl+.', action: 'goto.other' },
    ],
  },
  {
    label: 'Команды',
    icon: SquareTerminal,
    items: [
      { label: 'Выделить всё', icon: Check, shortcut: 'Ctrl+A', action: 'selection.all' },
      { label: 'Снять выделение', icon: Settings2, shortcut: 'Ctrl+Num-', action: 'selection.none' },
      // TC 1.5: донорские клавиши — цифровая группа (`Num +`, `Num -`, `Num *`,
      // `Alt+Num +`, `.sandbox/tc-help/keyboard.htm`). Пункты зовут те же обработчики,
      // что и клавиши: у команды с окном два входа с разными отказами быть не должно.
      { label: 'Обратить выделение', icon: ListChecks, shortcut: 'Num*', action: 'selection.invert' },
      { label: 'Выделить по расширению', icon: ListChecks, shortcut: 'Alt+Num+', action: 'selection.by-ext' },
      { label: 'Отметить группу…', icon: ListChecks, shortcut: 'Num+', action: 'selection.mark-group' },
      { label: 'Снять отметку с группы…', icon: X, shortcut: 'Num-', action: 'selection.unmark-group' },
      // #348: та же команда, что у контекстного пункта и у `Num /` — два входа у
      // одной команды обязаны совпадать и по отказу, и по строке журнала.
      { label: 'Сохранить выделение', icon: Save, action: 'selection.save' },
      { label: 'Восстановить выделение', icon: RotateCcw, shortcut: 'Num/', action: 'selection.restore' },
      // #349: донорская пара «Save selection to file» / «Load selection from file».
      // Пункт зовёт то же окно, что и контекстный: у команды с окном не должно быть
      // двух входов с разными отказами.
      { label: 'Сохранить выделение в файл…', icon: Save, action: 'selection.save-file' },
      { label: 'Загрузить выделение из файла…', icon: RotateCcw, action: 'selection.load-file' },
      { label: 'Обновить', icon: PanelsTopLeft, shortcut: 'Ctrl+R', action: 'panel.refresh' },
      { label: 'Поиск', icon: ListTree, shortcut: 'Ctrl+F', action: 'panel.search' },
      { label: 'Расширенный поиск', icon: ListChecks, shortcut: 'Alt+F7', action: 'panel.searchAdvanced' },
      {
        label: 'Буфер обмена',
        icon: ClipboardPaste,
        children: [
          { label: 'Копировать', icon: Copy, shortcut: 'Ctrl+C', action: 'clipboard.copy' },
          { label: 'Переместить', icon: Scissors, shortcut: 'Ctrl+X', action: 'clipboard.cut' },
          { label: 'Вставить', icon: ClipboardPaste, shortcut: 'Ctrl+V', action: 'clipboard.paste' },
        ],
      },
      { separator: true },
      { label: 'Синхронизировать', icon: Upload, action: 'panel.sync' },
      // WINSCP 1.9: донор ставит «Synchronize Browsing (Ctrl+Alt+B)» соседним пунктом сразу за
      // «Synchronize (Ctrl+S)» (https://winscp.net/eng/docs/ui_commander_menu), поэтому слежение
      // за навигацией живёт рядом с синхронизацией файлов, а не в «Виде». Флажок показывает
      // включённый режим: без него переключатель неотличим от однократной команды.
      { label: 'Синхронизировать навигацию панелей', icon: Repeat, shortcut: 'Ctrl+Alt+B', action: 'panel.syncBrowse' },
      // TC 2.11: сравнение каталогов панелей. Плоское — на горячей клавише, рекурсивное
      // только в меню: у донора для `cm_CompareDirsWithSubdirs` сочетания по умолчанию нет.
      { label: 'Сравнить каталоги', icon: ArrowLeftRight, shortcut: 'Shift+F2', action: 'panel.compare' },
      { label: 'Сравнить с подкаталогами', icon: ListTree, action: 'panel.compareDeep' },
      { label: 'Скрыть одинаковые', icon: EyeOff, action: 'panel.compareHideSame' },
      { label: 'Снять сравнение', icon: X, action: 'panel.compareClear' },
      { label: 'Открыть терминал', icon: SquareTerminal, action: 'panel.terminal' },
      // WINSCP 1.7: донор ставит «Open in PuTTY (Ctrl+P)» сразу за «Open Terminal (Shift+Ctrl+T)»
      // (https://winscp.net/eng/docs/ui_commander_menu, правка 2026-02-03), поэтому внешний клиент
      // живёт рядом со штатным терминалом, а не в меню панели. Пункт не дублирует терминал: у
      // терминала программа площадки, у этого пункта — строка из настроек, если она заполнена.
      { label: 'Открыть в SSH-клиенте', icon: Terminal, shortcut: 'Ctrl+P', action: 'panel.sshClient' },
      {
        label: 'Очередь передач',
        icon: LayoutPanelTop,
        disabled: true,
        children: [
          { label: 'Показать очередь', icon: ListTree, action: 'queue.show' },
          { label: 'Приостановить', icon: Settings2, action: 'queue.pause' },
          { label: 'Очистить', icon: File, action: 'queue.clear' },
        ],
      },
    ],
  },
  {
    label: 'Вид',
    icon: LayoutPanelTop,
    items: [
      {
        label: 'Панели',
        icon: PanelsTopLeft,
        children: [
          { label: 'Две панели', icon: LayoutPanelTop, action: 'view.equal' },
          { label: 'Одна панель', icon: PanelsTopLeft, action: 'view.single' },
          // Строка 3.7 (заказ 07.12): «Одна панель» скрывает соседнюю, этот пункт убирает
          // ту, в которой стоит курсор, и передаёт фокус живой.
          { label: 'Закрыть активную панель', icon: X, action: 'view.closeActivePanel' },
        ],
      },
      {
        label: 'Панели одна над другой',
        icon: Rows3,
        action: 'view.stacked',
        shortcut: 'Ctrl+Shift+O',
      },
      { label: 'Показывать скрытые', icon: File, checked: true, action: 'view.hidden' },
      // TC 1.6: «Only selected files» стоит в меню Show без сочетания клавиш, и
      // переключается по активной панели — флажок ниже берётся из её состояния.
      { label: 'Только выделенные', icon: EyeOff, action: 'view.selectedOnly' },
      // TC 3.2 (#331): док быстрого просмотра в ячейке напротив активной панели. Сочетание
      // донорское — «The shortcut key to enable Quick view is CTRL+Q».
      { label: 'Быстрый просмотр', icon: ScanEye, shortcut: 'Ctrl+Q', action: 'view.quickView' },
      // TC 3.2, #331 (в): отдельное окно того же Lister — у донора соседняя клавиша и
      // независимый режим, поэтому пункты рядом, но каждый со своим флажком.
      { label: 'Отдельное окно быстрого просмотра', icon: ScanEye, shortcut: 'Ctrl+Shift+Q', action: 'view.quickWindow' },
      // TC 3.2, #331 (г): донорская `Configuration/Save position` в объёме дока —
      // перетащить границу можно и без неё, но между запусками остаётся только
      // сохранённая ширина.
      { label: 'Сохранить ширину дока', icon: Save, action: 'view.saveQuickViewWidth' },
      { label: 'Вернуть ширину дока по панели', icon: RotateCcw, action: 'view.resetQuickViewWidth' },
      // TC 3.2, #331 (г) шаг 2: та же донорская `Configuration/Save position` для окна
      // целиком. Пункт — глагол, а не переключатель: донор тоже пишет положение по команде,
      // отдельно для каждого экрана, и не держит настройку «запоминать всегда».
      { label: 'Сохранить положение окна', icon: Save, action: 'view.saveWindowGeometry' },
      { label: 'Забыть сохранённые положения окон', icon: Trash2, action: 'view.forgetWindowGeometries' },
      { label: 'Крупные значки', icon: LayoutPanelTop, checked: false, action: 'view.icons', disabled: true },
      // TC 3.6, шаг 2: первый пункт переключает активную панель, второй открывает
      // окно настроек сразу на странице «Колонки».
      { label: 'Свой набор колонок', icon: Columns3, shortcut: 'Shift+F1', action: 'panel.columns-custom' },
      { label: 'Настроить колонки…', icon: Settings2, action: 'settings.columns' },
      { separator: true },
      { label: 'Тёмная тема', icon: SquareTerminal, checked: true, action: 'view.dark', disabled: true },
      { label: 'Полноэкранный режим', icon: MonitorCog, shortcut: 'F11', action: 'view.fullscreen', disabled: true },
    ],
  },
  {
    label: 'Закладки',
    icon: Bookmark,
    items: [
      { label: 'Домашняя папка', icon: Folder, action: 'bookmark.home' },
      { label: 'Проекты', icon: Folder, action: 'bookmark.projects' },
      { label: 'Загрузки', icon: Folder, action: 'bookmark.downloads' },
      { separator: true },
      { label: 'Добавить закладку', icon: Plus, shortcut: 'Ctrl+D', action: 'bookmark.add' },
      {
        label: 'Управление',
        icon: Settings2,
        children: [
          { label: 'Импорт', icon: Upload, action: 'bookmark.import' },
          { label: 'Экспорт', icon: File, action: 'bookmark.export' },
        ],
      },
    ],
  },
  {
    label: 'Справка',
    icon: CircleHelp,
    items: [
      { label: 'Быстрый старт', icon: CircleHelp, action: 'help.start' },
      {
        label: 'Горячие клавиши',
        icon: ListTree,
        children: [
          { label: 'Файловые операции', icon: File, action: 'help.keys.files' },
          { label: 'Навигация', icon: Folder, action: 'help.keys.navigation' },
        ],
      },
      { separator: true },
      { label: 'О программе', icon: MonitorCog, action: 'help.about' },
    ],
  },
];

interface MenuBarProps {
  onAction: (action: string, path: string[]) => void;
  showHidden: boolean;
  bookmarks: BookmarkEntry[];
  /** TC 2.11: сравнение активно — иначе «скрыть одинаковые» и «снять» не о чём. */
  compareActive?: boolean;
  /** Флажок режима: список скрытых совпадений влияет на вид, а не на отметку. */
  compareHideSame?: boolean;
  /** TC 2.10: текущая ориентация — пункт показывает целевое состояние. */
  orientation?: PanelOrientation;
  /** TC 1.6: режим «только выделенные» на активной панели — флажок у текущего
   *  состояния, подпись остаётся одна: у донора опция называется одинаково. */
  selectedOnly?: boolean;
  /** TC 3.2 (#331): док быстрого просмотра открыт — флажок пункта «Вид». */
  quickView?: boolean;
  /** TC 3.2 (#331 (в)): отдельное окно быстрого просмотра открыто — флажок второго пункта. */
  quickWindow?: boolean;
  /** TC 3.2 (#331 (г)): живая ширина дока — перетаскивание уже было, сохранять есть что. */
  quickViewWidth?: number | null;
  /** TC 3.2 (#331 (г)): ширина, сохранённая в настройках — снимать есть что. */
  quickViewWidthSaved?: number | null;
  /** TC 3.2 (#331 (г) шаг 2): сколько положений окна запомнено — пункт «Забыть» нужен,
   *  только когда есть что стирать; «Сохранить» активно всегда, оно пишет новую запись. */
  windowGeometryCount?: number;
  /** WINSCP 1.9: включённое зеркалирование навигации — флажок у пункта «Команды». Режим
   *  двигает вторую панель без запроса, поэтому пользователь обязан видеть, что он включён. */
  syncBrowse?: boolean;
}

export function MenuBar({
  onAction,
  showHidden,
  bookmarks,
  compareActive = false,
  compareHideSame = false,
  orientation = 'side-by-side',
  selectedOnly = false,
  quickView = false,
  quickWindow = false,
  quickViewWidth = null,
  quickViewWidthSaved = null,
  windowGeometryCount = 0,
  syncBrowse = false,
}: MenuBarProps) {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const hoverOpenedRef = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const platform = currentPlatform();

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      hoverOpenedRef.current = null;
      setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        hoverOpenedRef.current = null;
        setOpenMenu(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <div ref={rootRef} className="flex h-full items-center gap-0.5" role="menubar">
      {menus.map((menu) => {
        const Icon = menu.icon;
        const isOpen = openMenu === menu.label;
        const items = menu.items.map((item) => {
          // TC 3.12, #333 (г): клавиша выхода печатается по платформе — донор называет
          // её только для Windows, на macOS и Linux пункт остаётся без клавиши.
          if (item.action === 'file.quit') return { ...item, shortcut: quitShortcutKey(platform) };
          if (item.action === 'view.hidden') return { ...item, checked: showHidden };
          if (item.action === 'view.selectedOnly') return { ...item, checked: selectedOnly };
          if (item.action === 'view.quickView') return { ...item, checked: quickView };
          if (item.action === 'view.quickWindow') return { ...item, checked: quickWindow };
          // WINSCP 1.9: режим переключается и клавишей, и пунктом, поэтому флажок обязан
          // показывать состояние настроек, а не только последний клик мышью.
          if (item.action === 'panel.syncBrowse') return { ...item, checked: syncBrowse };
          // TC 3.2, #331 (г): «Сохранить» активна, когда есть живая ширина (док открыт и
          // её перетащили либо она пришла из настроек); «Вернуть» — когда есть что снимать.
          if (item.action === 'view.saveQuickViewWidth') return { ...item, disabled: quickViewWidth === null };
          if (item.action === 'view.resetQuickViewWidth') return { ...item, disabled: quickViewWidthSaved === null };
          // TC 3.2, #331 (г) шаг 2: «Забыть» тухо, если сохранено ровно ноль положений —
          // иначе пункт обещает действие, которое ничего не меняет.
          if (item.action === 'view.forgetWindowGeometries') return { ...item, disabled: windowGeometryCount === 0 };
          if (item.action === 'view.stacked') {
            const next = orientationMenuItem(orientation);
            return { ...item, ...next, icon: orientation === 'stacked' ? Columns3 : Rows3, checked: orientation === 'stacked' };
          }
          if (item.action === 'panel.compareHideSame') {
            return { ...item, checked: compareHideSame, disabled: !compareActive };
          }
          if (item.action === 'panel.compareClear') return { ...item, disabled: !compareActive };
          return item;
        });
        const bookmarkItems = menu.label === 'Закладки'
          ? [
              ...items.slice(0, 3),
              ...bookmarks.map((bookmark) => ({
                label: bookmark.label,
                icon: Bookmark,
                action: `bookmark.open:${bookmark.id}`,
              })),
              ...items.slice(3).map((item) =>
                item.label === 'Управление' && item.children
                  ? {
                      ...item,
                      children: [
                        ...bookmarks.map((bookmark) => ({
                          label: `Удалить «${bookmark.label}»`,
                          icon: Bookmark,
                          action: `bookmark.remove:${bookmark.id}`,
                        })),
                        ...item.children,
                      ],
                    }
                  : item,
              ),
            ]
          : items;
        return (
          <div key={menu.label} className="relative h-full">
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={isOpen}
              onClick={() => {
                // Наведение уже переключило меню — клик по такому пункту не должен его закрывать.
                const openedByHover = hoverOpenedRef.current === menu.label;
                hoverOpenedRef.current = null;
                setOpenMenu(openMenu === menu.label && !openedByHover ? null : menu.label);
              }}
              onMouseEnter={() => {
                if (!openMenu || openMenu === menu.label) return;
                hoverOpenedRef.current = menu.label;
                setOpenMenu(menu.label);
              }}
              className={`flex h-8 items-center gap-2 rounded-md px-2.5 text-[13px] transition-colors ${
                isOpen ? 'bg-blue-500/15 text-blue-200' : 'text-slate-300 hover:bg-white/6 hover:text-white'
              }`}
            >
              <Icon size={15} strokeWidth={1.8} />
              {menu.label}
            </button>
            {isOpen && (
              <MenuList
                items={bookmarkItems}
                path={[menu.label]}
                onAction={onAction}
                onClose={() => {
                  hoverOpenedRef.current = null;
                  setOpenMenu(null);
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
