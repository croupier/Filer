import { describe, expect, it } from 'vitest';
import {
  cellText,
  columnSetForKey,
  columnSpecs,
  DEFAULT_COLUMN_SET,
  gridColumnTemplate,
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
