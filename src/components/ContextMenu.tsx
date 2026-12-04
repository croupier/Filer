import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MenuNode } from './MenuSurface';
import { MenuList } from './MenuSurface';

/// Попап контекстного меню: позиционирование по координатам курсора с зажимом по
/// краям окна, переворот подменю и клавиатурная навигация (правила 4–6 из
/// docs/CONTEXT_MENU.md). Состав меню здесь не определяется — он приходит из
/// `src/lib/contextMenu.ts` и остаётся проверяемым без браузера.

export interface ContextMenuProps {
  items: MenuNode[];
  x: number;
  y: number;
  onAction: (action: string, path: string[]) => void;
  onClose: () => void;
}

const EDGE_GAP = 8;
/// Ширина оболочки подменю в пикселях (w-64): по ней решается, влезает ли
/// подменю справа от курсора, до его раскрытия.
const SUBMENU_WIDTH = 256;

export function ContextMenu({ items, x, y, onAction, onClose }: ContextMenuProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [closeSignal, setCloseSignal] = useState(0);
  const [submenuSide, setSubmenuSide] = useState<'left' | 'right'>('right');
  const [origin, setOrigin] = useState({ left: x, top: y });

  // Измерение постфактум: высота меню известна только после первой отрисовки, а
  // зажим по краям окна — единственная гарантия, что пункты не обрежет.
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const left = clamp(x, rect.width, window.innerWidth);
    const top = clamp(y, rect.height, window.innerHeight);
    setOrigin({ left, top });
    setSubmenuSide(left + rect.width + SUBMENU_WIDTH > window.innerWidth - EDGE_GAP ? 'left' : 'right');
  }, [x, y, items]);

  useEffect(() => {
    shellRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus();
  }, [items]);

  useEffect(() => {
    // Слушатели на document, а не на оболочке: захват нужен и для кликов, и для
    // клавиш, пока фокус ещё не внутри меню.
    const onPointerDown = (event: PointerEvent) => {
      const shell = shellRef.current;
      if (shell && event.target instanceof Node && shell.contains(event.target)) {
        // Клик внутри меню не должен доходить до onMouseDown панели и менять
        // активную панель; закрытие происходит по действию пункта.
        event.stopPropagation();
        return;
      }
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const shell = shellRef.current;
      const active = event.target instanceof HTMLElement ? event.target : null;
      if (!shell || !active || !shell.contains(active)) return;
      handleKeyDown(event, shell, active, onClose, setCloseSignal);
    };
    // Прокрутка уносит якорь меню: закрываем, как это делает проводник Windows.
    // Свою прокрутку оболочки не считаем — именно ею пользуется клавиатура
    // (`focus()` на невидимом пункте) и колесо мыши над меню (#211).
    const onScroll = (event: Event) => {
      const shell = shellRef.current;
      if (shell && event.target instanceof Node && shell.contains(event.target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [onClose]);

  return (
    <MenuList
      items={items}
      path={['Контекстное меню']}
      onAction={onAction}
      onClose={onClose}
      shellRef={shellRef}
      closeSignal={closeSignal}
      popup={{ style: { left: origin.left, top: origin.top }, submenuSide }}
    />
  );
}

function clamp(coord: number, size: number, extent: number) {
  const max = Math.max(EDGE_GAP, extent - size - EDGE_GAP);
  return Math.max(EDGE_GAP, Math.min(coord, max));
}

/// Навигация держится на DOM, а не на состоянии: раскрытие подменю живёт внутри
/// MenuItem, и поднятие этого состояния изменило бы поведение строки меню.
function handleKeyDown(
  event: KeyboardEvent,
  shell: HTMLElement,
  active: HTMLElement,
  onClose: () => void,
  setCloseSignal: (next: (current: number) => number) => void,
) {
  const surface = (active.closest('[role="menu"]') ?? shell) as HTMLElement;
  const nested = surface.dataset.menuDepth !== '0';

  if (event.key === 'Escape' || event.key === 'ArrowLeft') {
    if (event.key === 'ArrowLeft' && !nested) return;
    if (event.key === 'ArrowLeft' && active.dataset.menuParent === 'true') return;
    event.preventDefault();
    if (nested) {
      // Первый Escape (и стрелка влево) закрывает подменю, второй — всё меню.
      setCloseSignal((current) => current + 1);
      focusOwner(surface);
      return;
    }
    onClose();
    return;
  }

  if (event.key === 'ArrowRight') {
    if (active.dataset.menuParent !== 'true') return;
    event.preventDefault();
    active.click();
    // Подменю появляется после рендера, поэтому фокус переносим следующим тиком.
    window.setTimeout(() => focusFirstChild(shell), 0);
    return;
  }

  const buttons = itemsOf(surface);
  if (buttons.length === 0) return;
  const index = Math.max(0, buttons.indexOf(active as HTMLButtonElement));
  const target = event.key === 'ArrowDown'
    ? (index + 1) % buttons.length
    : event.key === 'ArrowUp'
      ? (index - 1 + buttons.length) % buttons.length
      : event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : -1;
  if (target < 0) return;
  event.preventDefault();
  buttons[target]?.focus();
}

/// Только пункты этой оболочки: вложенная оболочка лежит глубже, и селектор по
/// прямому потомку её содержимое не подбирает.
function itemsOf(surface: HTMLElement) {
  return Array.from(surface.querySelectorAll<HTMLButtonElement>(':scope > div > button[role="menuitem"]:not([disabled])'));
}

function focusOwner(surface: HTMLElement) {
  surface.parentElement?.querySelector<HTMLButtonElement>(':scope > button[role="menuitem"]')?.focus();
}

function focusFirstChild(shell: HTMLElement) {
  const nested = shell.querySelector<HTMLElement>('[role="menu"][data-menu-depth="1"]');
  if (nested) itemsOf(nested)[0]?.focus();
}
