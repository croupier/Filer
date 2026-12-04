/// Готовые наборы колонок списка панели (TC 1.9: «Краткий» / «Подробный»,
/// `Ctrl+F1`/`Ctrl+F2`). Модуль чистый: задаёт, какие колонки рисовать, их
/// ширину, выравнивание и сортируемость, но не трогает DOM и виртуализацию —
/// набор меняет только содержимое строк, их индексы и высота не зависят от
/// выбранного набора.

import { formatBytes, formatDateTime } from './format';

export type ColumnSetId = 'brief' | 'detail';

export type ColumnKey = 'name' | 'size' | 'modified' | 'extension';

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

export const COLUMN_SETS: Record<ColumnSetId, ColumnSpec[]> = {
  detail: [
    { key: 'name', label: 'Имя', width: 'minmax(0, 1fr)', align: 'left', sortable: true },
    { key: 'size', label: 'Размер', width: '92px', align: 'right', sortable: true },
    { key: 'modified', label: 'Изменён', width: '138px', align: 'right', sortable: true },
  ],
  brief: [
    { key: 'name', label: 'Имя', width: 'minmax(0, 1fr)', align: 'left', sortable: true },
    { key: 'extension', label: 'Расширение', width: '110px', align: 'left', sortable: false },
  ],
};

/// По умолчанию — подробный набор: он же был единственным до 1.9, поэтому
/// поведение и ширина колонок у панелей не меняются.
export const DEFAULT_COLUMN_SET: ColumnSetId = 'detail';

export function columnSpecs(set: ColumnSetId): ColumnSpec[] {
  return COLUMN_SETS[set];
}

export function gridColumnTemplate(set: ColumnSetId): string {
  return COLUMN_SETS[set].map((column) => column.width).join(' ');
}

/// Переключатель `Ctrl+F1`/`Ctrl+F2`: какой набор соответствует функциональной
/// клавише (в TC это короткие имена колонок).
export function columnSetForKey(key: string): ColumnSetId | null {
  if (key === 'F1') return 'brief';
  if (key === 'F2') return 'detail';
  return null;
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
