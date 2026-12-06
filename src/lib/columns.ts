/// Готовые наборы колонок списка панели (TC 1.9: «Краткий» / «Подробный»,
/// `Ctrl+F1`/`Ctrl+F2`) и пользовательский набор (TC 3.6, строка 3.6 шаг 1).
/// Модуль чистый: задаёт, какие колонки рисовать, их ширину, выравнивание и
/// сортируемость, но не трогает DOM и виртуализацию — набор меняет только
/// содержимое строк, их индексы и высота не зависят от выбранного набора.

import { formatBytes, formatDateTime } from './format';

export type ColumnKey = 'name' | 'size' | 'modified' | 'extension';

/// `'custom'` — набор, который собрал пользователь; его состав приходит из
/// настроек, а не из таблицы пресетов.
export type ColumnSetId = 'brief' | 'detail' | 'custom';

export type PresetId = Exclude<ColumnSetId, 'custom'>;

export interface ColumnSpec {
  key: ColumnKey;
  label: string;
  /// Значение для CSS `grid-template-columns`.
  width: string;
  align: 'left' | 'right';
  /// Сортировка есть только у колонок, поддержанных бэкенд-сортировкой; у
  /// расширения отдельного ключа сортировки нет — колонка статична.
  sortable: boolean;
}

/// Единственный источник формы колонки: и пресеты, и свой набор собираются отсюда,
/// поэтому ширина, подпись и сортируемость одной колонки не разъезжаются между
/// режимами.
export const COLUMN_LIBRARY: Record<ColumnKey, ColumnSpec> = {
  name: { key: 'name', label: 'Имя', width: 'minmax(0, 1fr)', align: 'left', sortable: true },
  size: { key: 'size', label: 'Размер', width: '92px', align: 'right', sortable: true },
  modified: { key: 'modified', label: 'Изменён', width: '138px', align: 'right', sortable: true },
  extension: { key: 'extension', label: 'Расширение', width: '110px', align: 'left', sortable: false },
};

/// Справочник колонок и их штатный порядок: он же порядок строк в окне
/// настроек для снятых колонок и место новой колонки, когда своего порядка ещё
/// нет. Сам набор хранит позиции (TC 3.6, шаг 5), поэтому колонок не может быть
/// больше, чем в справочнике, и случайная вставка не расширяет состав.
export const COLUMN_CHOICES: ColumnKey[] = ['name', 'size', 'modified', 'extension'];

/// Колонка имени не снимается: у донора список без имени не существует, а строка
/// панели без имени не на что ни навести, ни отметить.
export const LOCKED_COLUMN: ColumnKey = 'name';

/// Составы пресетов. Ключи, а не спеки: форма колонки живёт в справочнике.
export const COLUMN_SETS: Record<PresetId, ColumnKey[]> = {
  detail: ['name', 'size', 'modified'],
  brief: ['name', 'extension'],
};

/// По умолчанию — подробный набор: он же был единственным до 1.9, поэтому
/// поведение и ширина колонок у панелей не меняются.
export const DEFAULT_COLUMN_SET: PresetId = 'detail';

/// Ширины, заданные пользователем (TC 3.6, шаг 4, #252 (б)). Хранятся пиксели, а
/// не CSS-строка: значение приходит от мыши, и `auto` или `2em` не должны уехать
/// в `grid-template-columns` куском стиля.
export type ColumnWidths = Partial<Record<ColumnKey, number>>;

/// Границы перетаскивания. Уже 64 px колонка не показывает ни одной сигнатуры
/// заголовка, шире 1200 px — выпадает из панели окна разумной ширины, а значение
/// из битого хранилища обязано вернуться в эти границы, а не тянуть сетку.
export const MIN_COLUMN_WIDTH = 64;
export const MAX_COLUMN_WIDTH = 1200;

export function clampColumnWidth(px: number): number {
  return Math.min(Math.max(Math.round(px), MIN_COLUMN_WIDTH), MAX_COLUMN_WIDTH);
}

/// Разбор сохранённых ширин: наружу выходят только известные колонки и только
/// числа в допустимых границах. Колонка имени пропускается намеренно — её ширина
/// упругая, и сохранённое число съело бы остаток панели при любом наборе.
/// Незнакомое поле, строка и `null` означают «своей ширины нет», а не «ширина
/// равна нулю»: колонка остаётся на справочнике.
export function parseColumnWidths(value: unknown): ColumnWidths {
  if (typeof value !== 'object' || value === null) return {};
  const raw = value as Record<string, unknown>;
  const widths: ColumnWidths = {};
  for (const key of COLUMN_CHOICES) {
    if (key === LOCKED_COLUMN) continue;
    const px = raw[key];
    // Строка, `null` и не-конечное число — это «своей ширины нет», а не ширина:
    // иначе `NaNpx` уехал бы в `grid-template-columns` и обнулил бы сетку панели.
    if (typeof px !== 'number' || !Number.isFinite(px)) continue;
    widths[key] = clampColumnWidth(px);
  }
  return widths;
}

/// Штатная ширина колонки в пикселях, если справочник задаёт её пикселями. У
/// имени возвращается `null`: перетаскивать упругую колонку нечем, отсчитывать
/// дельту мыши не от чего.
export function baseWidthPx(key: ColumnKey): number | null {
  const literal = /^\d+(?:\.\d+)?px$/.exec(COLUMN_LIBRARY[key].width);
  return literal === null ? null : Number(literal[0].slice(0, -2));
}

/// Действующая ширина колонки: сохранённая, иначе справочная. `null` — у колонки
/// ширины нет вовсе.
export function columnWidthPx(key: ColumnKey, widths: ColumnWidths | null): number | null {
  const base = baseWidthPx(key);
  // Упругая колонка ширины не получает ни откуда: число вместо `minmax(0, 1fr)`
  // оставило бы справа пустоту, и строки разъехались бы с шапкой.
  return base === null ? null : (widths?.[key] ?? base);
}

/// Подпись сохранённых ширин для сводки настроек. `null`, когда пользователь не
/// сдвинул ни одной колонки: сводка не обязана пересказывать штатное значение.
/// Порядок — справочника колонок, поэтому одна и та же настройка описывается
/// одним и тем же текстом.
export function widthsLabel(widths: ColumnWidths): string | null {
  const parts = COLUMN_CHOICES.filter((key) => widths[key] !== undefined).map(
    (key) => `${COLUMN_LIBRARY[key].label} ${widths[key]} px`,
  );
  return parts.length === 0 ? null : parts.join(' · ');
}

/// Разбор сохранённого состава: наружу выходят только колонки из справочника,
/// без повторов и в том порядке, в котором их сохранили (TC 3.6, шаг 5,
/// #252 (в)). Порядок — часть настройки, а не косметика: шапка рисует колонки
/// по этому списку, и перестановка в окне должна доходить до панели.
/// Исключение одно: имя всегда первое. Строка панели держит имя фиксированной
/// первой ячейкой (иконка, обрезка, замок), поэтому шапка с другой колонкой
/// впереди разъехалась бы со строками. Незнакомые ключи (колонку сняли с
/// другой версии) отбрасываются, `null` и не-массив означают «своего набора
/// нет» — панель остаётся на пресете. Потолка длины нет: его задаёт
/// `COLUMN_CHOICES`.
export function normalizeColumns(value: unknown): ColumnKey[] | null {
  if (!Array.isArray(value)) return null;
  const order: ColumnKey[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== 'string' || !COLUMN_CHOICES.includes(item as ColumnKey)) continue;
    const key = item as ColumnKey;
    if (key === LOCKED_COLUMN || order.includes(key)) continue;
    order.push(key);
  }
  return [LOCKED_COLUMN, ...order];
}

/// Сдвиг колонки внутри состава (TC 3.6, шаг 5, #252 (в)): `delta` — минус
/// одна вверх, плюс одна вниз. Границы — единица и конец списка: имя
/// не двигается вовсе, а остальным некуда уходить за первую позицию. Чужая
/// колонка и отсутствующая возвращают тот же список, потому что кнопка
/// не имеет права ни переписать состав, ни оставить его без имени.
export function moveColumn(columns: ColumnKey[], key: ColumnKey, delta: number): ColumnKey[] {
  if (key === LOCKED_COLUMN) return columns;
  const from = columns.indexOf(key);
  if (from < 0) return columns;
  const to = Math.min(Math.max(from + Math.trunc(delta), 1), columns.length - 1);
  if (to === from) return columns;
  const next = columns.filter((item) => item !== key);
  next.splice(to, 0, key);
  return next;
}

/// Подписи состава для журнала и сводки: пользователь должен видеть, что именно
/// сохранено, а не что «настройка задана».
export function columnsLabel(columns: ColumnKey[] | null): string {
  if (columns === null) return 'штатный набор';
  return columns.map((key) => COLUMN_LIBRARY[key].label).join(' · ');
}

export function columnSpecs(set: ColumnSetId, columns: ColumnKey[] | null = null): ColumnSpec[] {
  // Пустой состав не остаётся списком без колонок: строка панели обязана показывать
  // имя, иначе список превращается в пустую полосу без строк выбора.
  const keys = set === 'custom' ? (columns && columns.length > 0 ? columns : [LOCKED_COLUMN]) : COLUMN_SETS[set];
  return keys.map((key) => COLUMN_LIBRARY[key]);
}

/// Шаблон сетки панели. Ширины из справочника, кроме колонок с сохранённой
/// шириной; упругая колонка имени остаётся `minmax(0, 1fr)` при любых сохранённых
/// значениях — иначе панель с одной придвинутой колонкой потеряла бы остаток
/// ширины, и строки разъехались бы с шапкой.
export function gridColumnTemplate(
  set: ColumnSetId,
  columns: ColumnKey[] | null = null,
  widths: ColumnWidths | null = null,
): string {
  return columnSpecs(set, columns)
    .map((column) => {
      const px = column.key === LOCKED_COLUMN ? undefined : widths?.[column.key];
      return px === undefined ? column.width : `${px}px`;
    })
    .join(' ');
}


/// Переключатель `Ctrl+F1`/`Ctrl+F2`: какой пресет соответствует функциональной
/// клавише (в TC это короткие имена колонок). Свой набор этими клавишами не
/// включается: у него свой вход — `Shift+F1` ниже.
export function columnSetForKey(key: string): PresetId | null {
  if (key === 'F1') return 'brief';
  if (key === 'F2') return 'detail';
  return null;
}

/// Вход строки 3.6, шаг 2: `Shift+F1` переключает панель между своим набором и
/// штатным подробным. Модификаторы проверяются целиком — `Ctrl+Shift+F1` и
/// `Alt+Shift+F1` остаются свободными, а не отъедают чужие связки. Форма события,
/// а не само событие: хватает ключа и четырёх флагов модификаторов.
export function isCustomColumnsKey(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  return event.key === 'F1' && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

export interface CellEntry {
  name: string;
  isDir: boolean;
  size: number | null;
  modified: number | null;
  extension: string | null;
}

/// Текст ячейки второй и последующих колонок строки. Колонку `name` панель
/// рисует сама (иконка, обрезка, замок «только для чтения»).
export function cellText(column: ColumnKey, entry: CellEntry): string {
  switch (column) {
    case 'name':
      return entry.name;
    case 'size':
      return entry.isDir ? '—' : formatBytes(entry.size);
    case 'modified':
      return formatDateTime(entry.modified);
    case 'extension':
      return entry.extension ?? '';
  }
}
