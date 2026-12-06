import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MAX_EDITOR_LENGTH,
  SETTINGS_KEY,
  cleanProgram,
  editorLabel,
  loadSettings,
  parseSettings,
  saveSettings,
  settingsSummary,
} from './settings';

/// Оба набора пусты: стороны панели без своего набора остаются на пресете.
const NO_COLUMNS = { left: null, right: null };

beforeEach(() => {
  localStorage.clear();
});

describe('настройки правки (TC 3.5 шаг 1, чистый слой)', () => {
  it('ключ хранилища закреплён за схемой версии один', () => {
    // Смена ключа молча теряет сохранённую программу пользователя, поэтому она
    // меняется только вместе с переносом старого значения.
    expect(SETTINGS_KEY).toBe('filer.settings.v1');
  });

  it('известное поле проходит, незнакомые отсекаются', () => {
    expect(parseSettings({ editor: 'notepad2.exe' })).toEqual({ editor: 'notepad2.exe', columns: NO_COLUMNS });
    expect(parseSettings({ editor: '  code  ' })).toEqual({ editor: 'code', columns: NO_COLUMNS });
    expect(parseSettings({ editor: 'micro', лишнее: 1 })).toEqual({ editor: 'micro', columns: NO_COLUMNS });
  });

  it('мусор в хранилище не проходит дальше схемы', () => {
    const junk = [
      null,
      undefined,
      'micro',
      7,
      [],
      {},
      { editor: 42 },
      { editor: {} },
      { editor: ['micro'] },
      { editor: true },
      { columns: 42 },
      { columns: 'size' },
      { columns: { size: 1 } },
      { columns: { left: 'size', right: 42 } },
    ];
    for (const value of junk) {
      expect(parseSettings(value)).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('пустое и пробельное значение означает штатную программу', () => {
    for (const value of ['', '   ', '\t\n']) {
      expect(cleanProgram(value)).toBe('');
      expect(parseSettings({ editor: value })).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('управляющие символы значением программы не считаются', () => {
    // Перевод строки внутри значения означал бы вставку команды, а не имя файла.
    expect(cleanProgram('notepad.exe\rC:\\evil.exe')).toBe('');
    expect(cleanProgram('notepad.exe\0')).toBe('');
    expect(cleanProgram('notepad\u007f.exe')).toBe('');
    expect(cleanProgram('micro editor')).toBe('micro editor');
  });

  it('слишком длинное значение снимается до штатной программы', () => {
    expect(cleanProgram('x'.repeat(MAX_EDITOR_LENGTH))).toBe('x'.repeat(MAX_EDITOR_LENGTH));
    expect(cleanProgram('x'.repeat(MAX_EDITOR_LENGTH + 1))).toBe('');
    expect(MAX_EDITOR_LENGTH).toBe(512);
  });

  it('сохранение пишет наружу ровно то, что читает', () => {
    saveSettings({ editor: '  notepad2.exe  ', columns: NO_COLUMNS });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe('{"editor":"notepad2.exe","columns":{"left":null,"right":null}}');
    expect(loadSettings()).toEqual({ editor: 'notepad2.exe', columns: NO_COLUMNS });
  });

  it('сохранение не оставляет в хранилище ничего кроме схемы', () => {
    saveSettings({ editor: '', columns: NO_COLUMNS });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe('{"editor":"","columns":{"left":null,"right":null}}');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('пустое хранилище и битый JSON дают штатную программу', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    localStorage.setItem(SETTINGS_KEY, 'не json');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    localStorage.setItem(SETTINGS_KEY, '{"editor":{"вложено":1}}');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('сводка называет сохранённую программу, а не факт настройки', () => {
    expect(editorLabel(DEFAULT_SETTINGS)).toBe('штатная программа ОС');
    expect(settingsSummary(DEFAULT_SETTINGS)).toBe(
      'правка: штатная программа ОС · колонки: левая — штатный набор, правая — штатный набор',
    );
    expect(settingsSummary({ editor: 'micro', columns: NO_COLUMNS })).toBe(
      'правка: micro · колонки: левая — штатный набор, правая — штатный набор',
    );
  });
});

describe('наборы колонок по панелям в настройках (TC 3.6 шаг 3, #252 (а))', () => {
  it('набор панели приходит массивом и всегда начинается с имени', () => {
    expect(parseSettings({ columns: { left: ['size', 'extension'], right: null } })).toEqual({
      editor: '',
      columns: { left: ['name', 'size', 'extension'], right: null },
    });
    expect(parseSettings({ columns: { left: [], right: ['modified'] } })).toEqual({
      editor: '',
      columns: { left: ['name'], right: ['name', 'modified'] },
    });
  });

  it('наборы панелей независимы: правка одного не трогает другой', () => {
    // У донора составы лежат в разных ключах (`LeftDefColumns`, `RightDefColumns`),
    // поэтому общий набор на обе панели лишил бы пользователя правой настройки.
    const parsed = parseSettings({ columns: { left: ['size'], right: ['extension'] } });
    expect(parsed.columns.left).toEqual(['name', 'size']);
    expect(parsed.columns.right).toEqual(['name', 'extension']);
  });

  it('отсутствующая сторона означает штатный набор, а не набор другой', () => {
    expect(parseSettings({ columns: { left: ['size'] } })).toEqual({
      editor: '',
      columns: { left: ['name', 'size'], right: null },
    });
    expect(parseSettings({ columns: { right: ['extension'] } })).toEqual({
      editor: '',
      columns: { left: null, right: ['name', 'extension'] },
    });
  });

  it('порядок набора задаёт справочник, а не хранилище', () => {
    // Иначе сохранённый список мог бы поставить «Размер» раньше «Имени» и столбец
    // с галочками в окне рисовал бы не то, что видит панель.
    expect(parseSettings({ columns: { left: ['extension', 'size'] } })).toEqual({
      editor: '',
      columns: { left: ['name', 'size', 'extension'], right: null },
    });
  });

  it('повторы и чужие ключи набора схлопываются', () => {
    expect(parseSettings({ columns: { left: ['size', 'size', 'modified'], right: ['нет-такой', 7, null, 'size'] } })).toEqual({
      editor: '',
      columns: { left: ['name', 'size', 'modified'], right: ['name', 'size'] },
    });
  });

  it('набора вне массива и объекта не бывает: панели остаётся штатный набор', () => {
    for (const value of [null, undefined, 'name', 'size', { name: 1 }, true, 7]) {
      expect(parseSettings({ editor: 'micro', columns: value })).toEqual({ editor: 'micro', columns: NO_COLUMNS });
    }
    expect(parseSettings({ editor: 'micro', columns: { left: ['name'] } })).toEqual({
      editor: 'micro',
      columns: { left: ['name'], right: null },
    });
  });

  it('старая форма — один массив — переносится на обе панели, а не выбрасывается', () => {
    // Сборки с общим набором уже выпущены: после обновления пользователь должен
    // получить свой состав, а не штатный набор.
    expect(parseSettings({ editor: 'micro', columns: ['name', 'extension'] })).toEqual({
      editor: 'micro',
      columns: { left: ['name', 'extension'], right: ['name', 'extension'] },
    });
    expect(parseSettings({ columns: [] })).toEqual({ editor: '', columns: { left: ['name'], right: ['name'] } });
    expect(parseSettings({ columns: ['размер'] })).toEqual({ editor: '', columns: { left: ['name'], right: ['name'] } });
  });

  it('наборы доживают до перезапуска кругом через хранилище', () => {
    saveSettings({ editor: '', columns: { left: ['name', 'extension'], right: ['name', 'size'] } });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(
      '{"editor":"","columns":{"left":["name","extension"],"right":["name","size"]}}',
    );
    expect(loadSettings()).toEqual({
      editor: '',
      columns: { left: ['name', 'extension'], right: ['name', 'size'] },
    });

    // Ключ, дописанный в хранилище человеком, наружу не выходит: панель рисуется
    // по колонкам справочника, и чужое имя означало бы пустую колонку без подписи.
    localStorage.setItem(SETTINGS_KEY, '{"editor":"","columns":{"left":["name","размер"],"right":null}}');
    expect(loadSettings()).toEqual({ editor: '', columns: { left: ['name'], right: null } });
  });

  it('сводка перечисляет колонки каждой панели отдельно', () => {
    expect(settingsSummary({ editor: '', columns: { left: ['name', 'modified'], right: null } })).toBe(
      'правка: штатная программа ОС · колонки: левая — Имя · Изменён, правая — штатный набор',
    );
    expect(settingsSummary({ editor: '', columns: { left: ['name'], right: ['name', 'size', 'extension'] } })).toBe(
      'правка: штатная программа ОС · колонки: левая — Имя, правая — Имя · Размер · Расширение',
    );
  });
});
