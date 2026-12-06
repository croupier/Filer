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

/// Порядок колонок в диалоге состава — он же порядок в наборе: набор хранит
/// ключи, а не позиции, поэтому колонок не может быть больше, чем в справочнике,
/// и случайная вставка не расширяет состав.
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

/// Разбор сохранённого состава: наружу выходит только то, что есть в
/// справочнике, и всегда в порядке справочника. Повторы схлопываются одним
/// проходом, незнакомые ключи (колонку сняли с другой версии) отбрасываются,
/// `null` и не-массив означают «своего набора нет» — панель остаётся на
/// пресете. Отдельного потолка длины нет: его задаёт `COLUMN_CHOICES`.
export function normalizeColumns(value: unknown): ColumnKey[] | null {
  if (!Array.isArray(value)) return null;
  const raw = value as unknown[];
  return COLUMN_CHOICES.filter((key) => key === LOCKED_COLUMN || raw.includes(key));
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

export function gridColumnTemplate(set: ColumnSetId, columns: ColumnKey[] | null = null): string {
  return columnSpecs(set, columns)
    .map((column) => column.width)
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
