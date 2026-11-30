import { useEffect, useRef, useState } from 'react';
import type { Bookmark as BookmarkEntry } from '../types';
import {
  Bookmark,
  Check,
  ChevronRight,
  CircleHelp,
  ClipboardPaste,
  Copy,
  File,
  Folder,
  FolderPlus,
  Hash,
  LayoutPanelTop,
  ListTree,
  MonitorCog,
  PanelsTopLeft,
  Plus,
  Scissors,
  Settings2,
  SquareTerminal,
  Upload,
  type LucideIcon,
} from 'lucide-react';

interface MenuNode {
  label?: string;
  icon?: LucideIcon;
  shortcut?: string;
  action?: string;
  separator?: boolean;
  disabled?: boolean;
  checked?: boolean;
  children?: MenuNode[];
}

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
      { label: 'Копировать', icon: File, shortcut: 'F5', action: 'file.copy' },
      { label: 'Переместить', icon: Upload, shortcut: 'F6', action: 'file.move' },
      { label: 'Удалить', icon: Folder, shortcut: 'Del', action: 'file.delete' },
      { separator: true },
      { label: 'Свойства', icon: ListTree, shortcut: 'Alt+Enter', action: 'file.properties' },
      { label: 'Показать в проводнике', icon: Folder, action: 'file.reveal' },
      { label: 'Хеш SHA-256', icon: Hash, action: 'file.hash' },
    ],
  },
  {
    label: 'Команды',
    icon: SquareTerminal,
    items: [
      { label: 'Выделить всё', icon: Check, shortcut: 'Ctrl+A', action: 'selection.all' },
      { label: 'Снять выделение', icon: Settings2, action: 'selection.none' },
      { label: 'Обновить', icon: PanelsTopLeft, shortcut: 'Ctrl+R', action: 'panel.refresh' },
      { label: 'Поиск', icon: ListTree, shortcut: 'Ctrl+F', action: 'panel.search' },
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
      { label: 'Открыть терминал', icon: SquareTerminal, action: 'panel.terminal' },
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
        ],
      },
      { label: 'Показывать скрытые', icon: File, checked: true, action: 'view.hidden' },
      { label: 'Крупные значки', icon: LayoutPanelTop, checked: false, action: 'view.icons', disabled: true },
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
}

export function MenuBar({ onAction, showHidden, bookmarks }: MenuBarProps) {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const hoverOpenedRef = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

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
        const items = menu.items.map((item) =>
          item.action === 'view.hidden' ? { ...item, checked: showHidden } : item,
        );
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

interface MenuListProps {
  items: MenuNode[];
  path: string[];
  depth?: number;
  onAction: (action: string, path: string[]) => void;
  onClose: () => void;
}

function MenuList({ items, path, depth = 0, onAction, onClose }: MenuListProps) {
  return (
    <div
      role="menu"
      className={`menu-popover absolute z-50 w-60 rounded-lg border border-white/10 bg-[#171c25]/98 p-1 shadow-2xl shadow-black/45 backdrop-blur-xl ${
        depth === 0 ? 'left-0 top-full mt-1' : 'left-full top-0 ml-1'
      }`}
    >
      {items.map((item, index) => (
        <MenuItem
          key={`${item.label ?? 'separator'}-${index}`}
          item={item}
          path={path}
          depth={depth}
          onAction={onAction}
          onClose={onClose}
        />
      ))}
    </div>
  );
}

interface MenuItemProps extends Omit<MenuListProps, 'items'> {
  item: MenuNode;
}

function MenuItem({ item, path, depth = 0, onAction, onClose }: MenuItemProps) {
  const [open, setOpen] = useState(false);
  if (item.separator) return <div className="my-1 h-px bg-white/8" role="separator" />;

  const Icon = item.icon;
  const nextPath = item.label ? [...path, item.label] : path;
  const content = (
    <>
      <span className="flex w-4 shrink-0 items-center justify-center">
        {item.checked ? <Check size={15} className="text-blue-400" /> : Icon ? <Icon size={15} /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
      {!item.disabled && (item.action || item.children) && (
        <span
          title="Функция подключена"
          className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-300"
        >
          <Check size={9} strokeWidth={2.5} />
        </span>
      )}
      {item.shortcut && <span className="ml-4 text-[11px] tabular-nums text-slate-500">{item.shortcut}</span>}
      {item.children && <ChevronRight size={14} className="ml-2 text-slate-500" />}
    </>
  );

  return (
    <div className="relative" onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        role="menuitem"
        aria-haspopup={item.children ? 'menu' : undefined}
        aria-expanded={item.children ? open : undefined}
        disabled={item.disabled}
        onClick={() => {
          if (item.children) setOpen(true);
          else if (item.action) {
            onAction(item.action, nextPath);
            onClose();
          }
        }}
        onMouseEnter={() => !item.disabled && item.children && setOpen(true)}
        className={`flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-[13px] transition-colors ${
          item.children && open ? 'bg-blue-500/15 text-blue-100' : 'text-slate-200 hover:bg-blue-500/15 hover:text-white'
        } disabled:cursor-default disabled:opacity-40`}
      >
        {content}
      </button>
      {item.children && !item.disabled && open && depth < 2 && (
        <MenuList
          items={item.children}
          path={nextPath}
          depth={depth + 1}
          onAction={onAction}
          onClose={onClose}
        />
      )}
    </div>
  );
}
