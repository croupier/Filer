import { describe, expect, it } from 'vitest';
import {
  cellText,
  COLUMN_CHOICES,
  COLUMN_LIBRARY,
  columnSetForKey,
  columnSpecs,
  columnsLabel,
  DEFAULT_COLUMN_SET,
  gridColumnTemplate,
  isCustomColumnsKey,
  LOCKED_COLUMN,
  normalizeColumns,
} from '../lib/columns';

const file = {
  name: 'report.pdf',
  isDir: false,
  size: 2048,
  modified: null,
  extension: 'pdf',
};

const dir = { name: 'docs', isDir: true, size: null, modified: null, extension: null };

describe('наборы колонок панели (TC 1.9)', () => {
  it('по умолчанию подробный набор = прежние три колонки', () => {
    expect(DEFAULT_COLUMN_SET).toBe('detail');
    expect(columnSpecs('detail').map((column) => column.key)).toEqual(['name', 'size', 'modified']);
    expect(columnSpecs('detail').map((column) => column.label)).toEqual(['Имя', 'Размер', 'Изменён']);
  });

  it('краткий набор — имя и расширение, расширение не сортируется', () => {
    expect(columnSpecs('brief').map((column) => column.key)).toEqual(['name', 'extension']);
    expect(columnSpecs('brief').find((column) => column.key === 'extension')?.sortable).toBe(false);
  });

  it('шаблон сетки совпадает с набором колонок', () => {
    expect(gridColumnTemplate('detail')).toBe('minmax(0, 1fr) 92px 138px');
    expect(gridColumnTemplate('brief')).toBe('minmax(0, 1fr) 110px');
  });

  it('Ctrl+F1/F2 переключают наборы, остальные клавиши — нет', () => {
    expect(columnSetForKey('F1')).toBe('brief');
    expect(columnSetForKey('F2')).toBe('detail');
    expect(columnSetForKey('f1')).toBeNull();
    expect(columnSetForKey('F3')).toBeNull();
    expect(columnSetForKey('Enter')).toBeNull();
  });

  it('ячейки: размер каталога прочерк, дата без метки прочерк, расширение пустое у каталога', () => {
    expect(cellText('size', file)).toBe('2.00 КиБ');
    expect(cellText('size', dir)).toBe('—');
    expect(cellText('modified', file)).toBe('—');
    expect(cellText('extension', file)).toBe('pdf');
    expect(cellText('extension', dir)).toBe('');
    expect(cellText('name', file)).toBe('report.pdf');
  });
});

describe('пользовательский набор колонок (TC 3.6 шаг 1, чистый слой)', () => {
  it('справочник задаёт форму колонок, а пресеты собраны из его ключей', () => {
    // Ширина и сортируемость одной колонки в пресете и в своём наборе обязаны
    // совпадать: иначе панель меняла бы геометрию только потому, что набор свой.
    expect(COLUMN_CHOICES).toEqual(['name', 'size', 'modified', 'extension']);
    expect(COLUMN_LIBRARY.size.width).toBe('92px');
    expect(COLUMN_LIBRARY.modified.align).toBe('right');
    expect(COLUMN_LIBRARY.extension.sortable).toBe(false);
    expect(LOCKED_COLUMN).toBe('name');
    expect(columnSpecs('detail')).toEqual([COLUMN_LIBRARY.name, COLUMN_LIBRARY.size, COLUMN_LIBRARY.modified]);
    expect(columnSpecs('brief')).toEqual([COLUMN_LIBRARY.name, COLUMN_LIBRARY.extension]);
  });

  it('разбор набора: только справочник, без повторов, имя всегда первой', () => {
    expect(normalizeColumns(['size'])).toEqual(['name', 'size']);
    expect(normalizeColumns(['extension', 'size'])).toEqual(['name', 'size', 'extension']);
    expect(normalizeColumns(['size', 'size'])).toEqual(['name', 'size']);
    expect(normalizeColumns(['modified', 'нет-такой', 7, null, 'name'])).toEqual(['name', 'modified']);
    expect(normalizeColumns([])).toEqual(['name']);
  });

  it('разбор принимает только массив: без него своего набора нет', () => {
    for (const value of [null, undefined, 'name', { name: 1 }, 7, true]) {
      expect(normalizeColumns(value)).toBeNull();
    }
  });

  it('свой набор рисуется своими колонками и своим шаблоном сетки', () => {
    expect(columnSpecs('custom', ['name', 'extension']).map((column) => column.key)).toEqual([
      'name',
      'extension',
    ]);
    expect(columnSpecs('custom', ['name', 'size', 'extension']).map((column) => column.label)).toEqual([
      'Имя',
      'Размер',
      'Расширение',
    ]);
    expect(gridColumnTemplate('custom', ['name', 'extension'])).toBe('minmax(0, 1fr) 110px');
    expect(gridColumnTemplate('custom', ['name', 'size', 'modified'])).toBe(
      'minmax(0, 1fr) 92px 138px',
    );
  });

  it('пустой состав своего набора не остаётся пустой строкой', () => {
    expect(columnSpecs('custom', null).map((column) => column.key)).toEqual(['name']);
    expect(gridColumnTemplate('custom', null)).toBe('minmax(0, 1fr)');
    expect(columnSpecs('custom', [])).toEqual([COLUMN_LIBRARY.name]);
  });

  it('пресеты не смотрят в пользовательский состав', () => {
    expect(columnSpecs('brief', ['name', 'size'])).toEqual([COLUMN_LIBRARY.name, COLUMN_LIBRARY.extension]);
    expect(gridColumnTemplate('detail', ['name'])).toBe('minmax(0, 1fr) 92px 138px');
  });

  it('подпись набора называется подписями колонок, а не ключами', () => {
    expect(columnsLabel(null)).toBe('штатный набор');
    expect(columnsLabel(['name'])).toBe('Имя');
    expect(columnsLabel(['name', 'modified', 'size'])).toBe('Имя · Изменён · Размер');
  });

  it('Shift+F1 — единственный вход своего набора', () => {
    const press = (over: { key?: string; ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
      key: over.key ?? 'F1',
      ctrlKey: over.ctrl ?? false,
      metaKey: over.meta ?? false,
      altKey: over.alt ?? false,
      shiftKey: over.shift ?? false,
    });
    expect(isCustomColumnsKey(press({ shift: true }))).toBe(true);
    expect(isCustomColumnsKey(press())).toBe(false);
    expect(isCustomColumnsKey(press({ shift: true, ctrl: true }))).toBe(false);
    expect(isCustomColumnsKey(press({ shift: true, meta: true }))).toBe(false);
    expect(isCustomColumnsKey(press({ shift: true, alt: true }))).toBe(false);
    expect(isCustomColumnsKey(press({ key: 'F2', shift: true }))).toBe(false);
    expect(isCustomColumnsKey(press({ key: 'f1', shift: true }))).toBe(false);
  });

  it('клавиши пресетов свой набор не включают', () => {
    expect(columnSetForKey('F1')).toBe('brief');
    expect(columnSetForKey('F2')).toBe('detail');
    expect(columnSetForKey('F3')).toBeNull();
  });
});
