/// Этап 133 (TC 2.10): ориентация панелей — рядом или одна над другой.
///
/// Классы считает функция, а не разметка: иначе проверка утверждала бы порядок
/// строк в JSX, а не то, что сетка действительно делит окно по другой оси.
export type PanelOrientation = 'side-by-side' | 'stacked';

export const LAYOUT_KEY = 'filer.layout.v1';
export const DEFAULT_ORIENTATION: PanelOrientation = 'side-by-side';

/// Тот же рельс с командой копирования: 46 px в ширину рядом, 34 px в высоту в стопке.
export const RAIL_COL_PX = 46;
export const RAIL_ROW_PX = 34;

/// Неизвестное значение (битый JSON, чужая сборка, будущая третья ориентация)
/// не роняет приложение и не остаётся в разметке: схема всегда известная.
export function parseOrientation(value: unknown): PanelOrientation {
  return value === 'stacked' ? 'stacked' : DEFAULT_ORIENTATION;
}

export function loadOrientation(): PanelOrientation {
  try {
    return parseOrientation(JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? 'null'));
  } catch {
    return DEFAULT_ORIENTATION;
  }
}

export function saveOrientation(orientation: PanelOrientation): void {
  localStorage.setItem(LAYOUT_KEY, JSON.stringify(orientation));
}

export function nextOrientation(current: PanelOrientation): PanelOrientation {
  return current === 'stacked' ? DEFAULT_ORIENTATION : 'stacked';
}

/// Для журнала: состояние как результат действия («панели одна над другой»),
/// а не имя команды.
export function orientationLabel(orientation: PanelOrientation): string {
  return orientation === 'stacked' ? 'панели одна над другой' : 'панели рядом';
}

/// Пункт меню показывает то, что получится после нажатия: у переключателя нет
/// «текущего» состояния на подписи, иначе две строки выглядели бы одинаково.
export function orientationMenuItem(current: PanelOrientation): { label: string; action: string } {
  return current === 'stacked'
    ? { label: 'Панели рядом', action: 'view.sideBySide' }
    : { label: 'Панели одна над другой', action: 'view.stacked' };
}

export interface PanelLayoutClasses {
  /// Разметка `<main>`: сетка и направление дорожек.
  main: string;
  /// Рельс между панелями: колонка кнопок рядом, строка — в стопке.
  rail: string;
  /// Индикатор направления операции внизу (рядом) или сбоку (в стопке) рельса.
  railHint: string;
}

/// Одна панель — одна дорожка в любой ориентации: пустая ячейка сетки не должна
/// съедать половину окна, когда вторая панель скрыта.
export function layoutClasses(orientation: PanelOrientation, singlePanel: boolean): PanelLayoutClasses {
  if (singlePanel) {
    return {
      main: 'grid min-h-0 flex-1 gap-2 p-2 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]',
      rail: 'hidden',
      railHint: 'hidden',
    };
  }
  if (orientation === 'stacked') {
    return {
      main: `grid min-h-0 flex-1 gap-2 p-2 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_${RAIL_ROW_PX}px_minmax(0,1fr)]`,
      rail: 'flex flex-row items-center justify-center gap-1.5 px-2',
      railHint: 'flex flex-row items-center gap-1 px-2',
    };
  }
  return {
    main: `grid min-h-0 flex-1 gap-2 p-2 grid-cols-[minmax(0,1fr)_${RAIL_COL_PX}px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]`,
    rail: 'flex flex-col items-center gap-1.5 pt-12',
    railHint: 'mt-auto mb-1 flex flex-col items-center gap-1',
  };
}
