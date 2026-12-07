/// Этап 133 (TC 2.10): ориентация панелей — рядом или одна над другой.
///
/// Классы считает функция, а не разметка: иначе проверка утверждала бы порядок
/// строк в JSX, а не то, что сетка действительно делит окно по другой оси.
///
/// Этап 183 (TC 3.12, #333 (б)): вместе с ориентацией хранятся число панелей и
/// сторона под курсором. Ключ поднят до `v2`, потому что запись стала объектом:
/// прежняя строка не читается, и приложение один раз стартует со штатной
/// раскладки. Ветка «а если там старая строка» оставила бы в слое код, который
/// ни стенд, ни пользователь вызвать не могут.
import { clampQuickViewPx, type QuickViewEdge } from './quickView';
import type { PanelSide } from '../types';

export type PanelOrientation = 'side-by-side' | 'stacked';
/// Число видимых панелей: «Одна панель» и «Закрыть активную панель» дают одно и
/// то же состояние сетки, поэтому и хранится оно одним значением.
export type PanelMode = 'two' | 'single';

export interface LayoutState {
  orientation: PanelOrientation;
  mode: PanelMode;
  /// Сторона под курсором: под одной панелью это и есть видимая сторона.
  active: PanelSide;
}

export const LAYOUT_KEY = 'filer.layout.v2';
export const DEFAULT_ORIENTATION: PanelOrientation = 'side-by-side';

export const DEFAULT_LAYOUT: LayoutState = {
  orientation: DEFAULT_ORIENTATION,
  mode: 'two',
  active: 'left',
};

/// Тот же рельс с командой копирования: 46 px в ширину рядом, 34 px в высоту в стопке.
export const RAIL_COL_PX = 46;
export const RAIL_ROW_PX = 34;

/// Неизвестное значение на любой из трёх границ (битый JSON, чужая сборка,
/// будущая третья сторона) сворачивается в штатное: сетка обязана описывать
/// только те состояния, которые она умеет раскладывать.
export function parseLayout(value: unknown): LayoutState {
  if (typeof value !== 'object' || value === null) return DEFAULT_LAYOUT;
  const candidate = value as { orientation?: unknown; mode?: unknown; active?: unknown };
  return {
    orientation: candidate.orientation === 'stacked' ? 'stacked' : DEFAULT_ORIENTATION,
    mode: candidate.mode === 'single' ? 'single' : 'two',
    active: candidate.active === 'right' ? 'right' : 'left',
  };
}

export function loadLayout(): LayoutState {
  try {
    return parseLayout(JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? 'null'));
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function saveLayout(next: LayoutState): void {
  localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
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
  /// Ячейка дока быстрого просмотра (TC 3.2): `hidden`, когда дока нет, иначе явное
  /// место в сетке. Явное, а не «встанет после скрытой панели»: порядок детей зависит от
  /// того, какая сторона занята доком, и без явной позиции док поехал бы на рельс.
  pane: string;
}

/// Быстрый просмотр (TC 3.2, #331): сторона, чей список остаётся источником строки под
/// курсором. Док занимает ячейку противоположной панели — донор прячет её список точно
/// так же («the contents of the file under the cursor are shown in the other panel»,
/// `.sandbox/tc-help/quick_view.htm`).
///
/// `singlePanel` при активном доке сетку не сводит: доку нужна вторая дорожка, а скрытая
/// панель остаётся скрытой собственной разметкой.
export function layoutClasses(
  orientation: PanelOrientation,
  singlePanel: boolean,
  quickViewSide: PanelSide | null = null,
): PanelLayoutClasses {
  if (singlePanel && quickViewSide === null) {
    return {
      main: 'grid min-h-0 flex-1 gap-2 p-2 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]',
      rail: 'hidden',
      railHint: 'hidden',
      pane: 'hidden',
    };
  }
  const pane = quickViewSide === null
    ? 'hidden'
    : quickViewSide === 'left'
      ? orientation === 'stacked' ? 'row-start-3 col-start-1' : 'row-start-1 col-start-3'
      : 'row-start-1 col-start-1';
  if (orientation === 'stacked') {
    return {
      main: `grid min-h-0 flex-1 gap-2 p-2 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_${RAIL_ROW_PX}px_minmax(0,1fr)]`,
      // Рельс стоит на своей дорожке явно: автоне раскладка обходила бы его, когда левая
      // панель скрыта под доком, и рельс уехал бы в первую ячейку вместо второй.
      rail: 'flex flex-row items-center justify-center gap-1.5 px-2 row-start-2 col-start-1',
      railHint: 'flex flex-row items-center gap-1 px-2',
      pane,
    };
  }
  return {
    main: `grid min-h-0 flex-1 gap-2 p-2 grid-cols-[minmax(0,1fr)_${RAIL_COL_PX}px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]`,
    rail: 'flex flex-col items-center gap-1.5 pt-12 row-start-1 col-start-2',
    railHint: 'mt-auto mb-1 flex flex-col items-center gap-1',
    pane,
  };
}

/// Грань дока (TC 3.2, #331 (г)): сторона, за которую тянут ширину. Док стоит в ячейке
/// противоположной панели: при источнике слева он прижат к правому краю окна, поэтому
/// граница между ним и списком — его левая грань; зеркально — правая; в стопке — верхняя
/// и нижняя.
export function quickViewDragEdge(
  orientation: PanelOrientation,
  sourceSide: PanelSide,
): QuickViewEdge {
  if (orientation === 'stacked') {
    return sourceSide === 'left' ? 'top' : 'bottom';
  }
  return sourceSide === 'left' ? 'left' : 'right';
}

/// Собственная ширина дока (TC 3.2, #331 (г)). Донор: «If you make the Quick view panel
/// larger and select the menu option Configuration/Save position, Total Commander will
/// use this width for the Quick view panel independent from panel sizes»
/// (`.sandbox/tc-help/quick_view.htm`).
///
/// Уходит инлайн-стилом, а не классом: Tailwind собирает классы из литералов исходника,
/// поэтому `grid-cols-[…_437px]` под числом из настроек stylesheet не знает, и док
/// вернулся бы к упругой дорожке. `null` — стиля нет: док живёт в дорожке
/// противоположной панели, как было до этой строки плана.
///
/// В стопке то же число держит высоту дока: панель быстрая занимает ту же дорожку, что
/// и противоположная панель, а дорожки в стопке идут по вертикали (уточнение названо в
/// `docs/PARITY.md`).
export function quickViewGridStyle(
  orientation: PanelOrientation,
  sourceSide: PanelSide,
  px: number | null,
): { gridTemplateColumns?: string; gridTemplateRows?: string } | null {
  if (px === null) return null;
  const size = `${clampQuickViewPx(px)}px`;
  const elastic = 'minmax(0px, 1fr)';
  if (orientation === 'stacked') {
    return {
      gridTemplateRows: sourceSide === 'left'
        ? `${elastic} ${RAIL_ROW_PX}px ${size}`
        : `${size} ${RAIL_ROW_PX}px ${elastic}`,
    };
  }
  return {
    gridTemplateColumns: sourceSide === 'left'
      ? `${elastic} ${RAIL_COL_PX}px ${size}`
      : `${size} ${RAIL_COL_PX}px ${elastic}`,
  };
}
