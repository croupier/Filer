import { useEffect, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { Check, ChevronRight, type LucideIcon } from 'lucide-react';

/// Общая поверхность меню: строка меню (MenuBar) и контекстное меню (ContextMenu)
/// рисуют пункты одними и теми же компонентами, иначе вид и поведение пунктов
/// разъезжаются. Извлечение из MenuBar сделано без смены поведения: классы и
/// вложенность (глубина до двух уровней) остались прежними.

export interface MenuNode {
  label?: string;
  icon?: LucideIcon;
  shortcut?: string;
  action?: string;
  separator?: boolean;
  disabled?: boolean;
  checked?: boolean;
  children?: MenuNode[];
}

export interface MenuHandlers {
  onAction: (action: string, path: string[]) => void;
  onClose: () => void;
}

/// Всплывающее позиционирование: координаты верхнего уровня и сторона, в которую
/// раскрывать подменю, когда справа не хватает места.
export interface PopupPlacement {
  style: CSSProperties;
  submenuSide: 'left' | 'right';
}

interface MenuListProps extends MenuHandlers {
  items: MenuNode[];
  path: string[];
  depth?: number;
  /// Только для контекстного меню: строка меню его не передаёт.
  popup?: PopupPlacement;
  /// Растёт по Escape и стрелке влево: MenuItem закрывает своё подменю, и
  /// состояние раскрытия не нужно поднимать в родителя.
  closeSignal?: number;
  /// Нужен родителю, чтобы измерить оболочку верхнего уровня и зажать её в
  /// границах окна. Вложенные оболочки его не получают.
  shellRef?: RefObject<HTMLDivElement | null>;
}

export function MenuList({ items, path, depth = 0, onAction, onClose, popup, closeSignal, shellRef }: MenuListProps) {
  // Классы оболочки совпадают с прежними из MenuBar. Разница в способе
  // позиционирования: строка меню прилипает к своему пункту (absolute), а
  // контекстное меню верхнего уровня ставится по координатам курсора (fixed).
  const skin = 'z-50 rounded-lg border border-white/10 bg-[#171c25]/98 p-1 shadow-2xl shadow-black/45 backdrop-blur-xl';
  const shellClass = popup
    ? `menu-popover fixed ${skin} w-64 ${
        depth === 0
          // Потолок на 16 px меньше вьюпорта — ровно по двойному отступу
          // `EDGE_GAP` из ContextMenu: тогда зажим по краям окна оставляет
          // длинные меню целиком видимыми (#211).
          ? 'max-h-[calc(100vh-16px)] overflow-y-auto'
          : `absolute top-0 w-64 ${popup.submenuSide === 'left' ? 'right-full mr-1' : 'left-full ml-1'}`
      }`
    : `menu-popover absolute ${skin} w-60 ${depth === 0 ? 'left-0 top-full mt-1' : 'left-full top-0 ml-1'}`;

  return (
    <div
      ref={shellRef}
      role="menu"
      data-menu-depth={depth}
      className={shellClass}
      style={popup && depth === 0 ? popup.style : undefined}
    >
      {items.map((item, index) => (
        <MenuItem
          key={`${item.label ?? 'separator'}-${index}`}
          item={item}
          path={path}
          depth={depth}
          onAction={onAction}
          onClose={onClose}
          popup={popup}
          closeSignal={closeSignal}
        />
      ))}
    </div>
  );
}

interface MenuItemProps extends Omit<MenuListProps, 'items'> {
  item: MenuNode;
}

function MenuItem({ item, path, depth = 0, onAction, onClose, popup, closeSignal }: MenuItemProps) {
  const [open, setOpen] = useState(false);

  // Сигнал закрытия спускается вниз: Escape в подменю обязан закрыть подменю,
  // а не всё контекстное меню сразу.
  useEffect(() => {
    if (closeSignal !== undefined) setOpen(false);
  }, [closeSignal]);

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
        data-menu-parent={item.children ? 'true' : undefined}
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
          popup={popup}
          closeSignal={closeSignal}
        />
      )}
    </div>
  );
}
