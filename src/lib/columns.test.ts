import { describe, expect, it } from 'vitest';
import {
  baseWidthPx,
  cellText,
  clampColumnWidth,
  COLUMN_CHOICES,
  COLUMN_LIBRARY,
  columnSetForKey,
  columnSpecs,
  columnWidthPx,
  columnsLabel,
  DEFAULT_COLUMN_SET,
  gridColumnTemplate,
  isCustomColumnsKey,
  LOCKED_COLUMN,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  moveColumn,
  normalizeColumns,
  parseColumnWidths,
  widthsLabel,
  type ColumnKey,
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
    // TC 3.6 шаг 5: порядок — часть настройки, поэтому сохранённый список
    // доходит до панели как сохранённый, а не пересобирается по справочнику.
    expect(normalizeColumns(['extension', 'size'])).toEqual(['name', 'extension', 'size']);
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

describe('сохранённые ширины колонок (TC 3.6 шаг 4, #252 (б))', () => {
  it('шаблон отдаёт сохранённую ширину вместо справочной', () => {
    expect(gridColumnTemplate('detail', null, { size: 120, modified: 160 })).toBe('minmax(0, 1fr) 120px 160px');
  });

  it('ширина имени не превращает упругую колонку в числовую', () => {
    // Панель без упругой колонки оставляет справа пустоту, и строки разъезжаются
    // с шапкой, поэтому имя всегда остаётся minmax(0, 1fr).
    expect(gridColumnTemplate('detail', null, { name: 400, size: 120 })).toBe('minmax(0, 1fr) 120px 138px');
  });

  it('ширина живёт рядом с составом своего набора', () => {
    expect(gridColumnTemplate('custom', ['name', 'extension'], { extension: 90 })).toBe('minmax(0, 1fr) 90px');
    // Колонка без сохранённого значения берёт ширину справочника.
    expect(gridColumnTemplate('custom', ['name', 'extension', 'size'], { extension: 90 })).toBe(
      'minmax(0, 1fr) 90px 92px',
    );
  });

  it('переключение набора ширину не сбрасывает', () => {
    // У донора ширины лежат в отдельных ключах: Ctrl+F1 меняет состав, а не
    // придвинутые колонки.
    expect(gridColumnTemplate('brief', null, { size: 140, extension: 70 })).toBe('minmax(0, 1fr) 70px');
    expect(gridColumnTemplate('detail', null, { size: 140, extension: 70 })).toBe('minmax(0, 1fr) 140px 138px');
  });

  it('пустые ширины дают тот же шаблон, что справочник', () => {
    expect(gridColumnTemplate('detail')).toBe('minmax(0, 1fr) 92px 138px');
    expect(gridColumnTemplate('detail', null, {})).toBe('minmax(0, 1fr) 92px 138px');
    expect(gridColumnTemplate('detail', null, null)).toBe('minmax(0, 1fr) 92px 138px');
  });

  it('разбор принимает числа и округляет их', () => {
    expect(parseColumnWidths({ size: 120, modified: 160 })).toEqual({ size: 120, modified: 160 });
    // Дробное — то же число пикселей в сетке; хранить его двумя способами нельзя.
    expect(parseColumnWidths({ size: 120.6 })).toEqual({ size: 121 });
  });

  it('границы ширинок стоят на своих местах', () => {
    // Литералы, а не константы: проверка обязана заметить смену самого лимита.
    expect(MIN_COLUMN_WIDTH).toBe(64);
    expect(MAX_COLUMN_WIDTH).toBe(1200);
    expect(parseColumnWidths({ size: 1 })).toEqual({ size: 64 });
    expect(parseColumnWidths({ size: 99999 })).toEqual({ size: 1200 });
    expect(clampColumnWidth(-5)).toBe(64);
    expect(clampColumnWidth(100500)).toBe(1200);
    expect(clampColumnWidth(300.4)).toBe(300);
  });

  it('чужие колонки, имя и не-числа в разбор не проходят', () => {
    expect(parseColumnWidths({ name: 400 })).toEqual({});
    expect(parseColumnWidths({ размер: 100, нет: 'x' })).toEqual({});
    for (const value of ['120', null, undefined, true, {}, [], Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parseColumnWidths({ size: value })).toEqual({});
    }
    for (const value of [null, undefined, 'x', 7, []]) {
      expect(parseColumnWidths(value)).toEqual({});
    }
  });

  it('действующая ширина берётся из сохранённой, иначе из справочника', () => {
    expect(columnWidthPx('size', { size: 150 })).toBe(150);
    expect(columnWidthPx('size', {})).toBe(92);
    expect(columnWidthPx('modified', null)).toBe(138);
    expect(columnWidthPx('extension', { modified: 160 })).toBe(110);
    // У имени ширины нет: граница между ним и соседом не двигается.
    expect(baseWidthPx('name')).toBeNull();
    expect(columnWidthPx('name', { name: 400 })).toBeNull();
  });

  it('подпись ширин пустой настройки не бывает', () => {
    expect(widthsLabel({})).toBeNull();
    expect(widthsLabel({ size: 120 })).toBe('Размер 120 px');
    // Порядок — справочника колонок, а не порядок ключей объекта.
    expect(widthsLabel({ modified: 160, size: 120 })).toBe('Размер 120 px · Изменён 160 px');
  });
});

describe('порядок колонок в составе (TC 3.6 шаг 5, #252 (в))', () => {
  it('разбор держит сохранённый порядок и всё равно ставит имя первым', () => {
    // Строка панели рисует имя фиксированной первой ячейкой, поэтому разбор
    // обязан вернуть его первым даже для перевёрнутого хранилища.
    expect(normalizeColumns(['size', 'name', 'modified'])).toEqual(['name', 'size', 'modified']);
    expect(normalizeColumns(['extension', 'name', 'size'])).toEqual(['name', 'extension', 'size']);
  });

  it('стрелки двигают колонку внутри состава', () => {
    const order: ColumnKey[] = ['name', 'size', 'modified', 'extension'];
    expect(moveColumn(order, 'extension', -1)).toEqual(['name', 'size', 'extension', 'modified']);
    expect(moveColumn(order, 'size', 1)).toEqual(['name', 'modified', 'size', 'extension']);
    expect(moveColumn(order, 'size', -2)).toEqual(['name', 'size', 'modified', 'extension']);
  });

  it('имя не двигается, а на границах возвращается тот же список', () => {
    const order: ColumnKey[] = ['name', 'size', 'modified'];
    expect(moveColumn(order, 'name', 1)).toBe(order);
    expect(moveColumn(order, 'size', -1)).toBe(order);
    expect(moveColumn(order, 'modified', 1)).toBe(order);
    expect(moveColumn(order, 'нет-такой' as ColumnKey, 1)).toBe(order);
    // Возврат того же массива — не косметика: по нему окно определяет, что
    // черновик не менялся, и не пишет лишнюю строку в сводку настройки.
    expect(order).toEqual(['name', 'size', 'modified']);
  });

  it('подпись состава пересказывает сохранённый порядок', () => {
    expect(columnsLabel(['name', 'extension', 'size'])).toBe('Имя · Расширение · Размер');
  });
});
