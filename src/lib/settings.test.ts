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
    expect(parseSettings({ editor: 'notepad2.exe' })).toEqual({ editor: 'notepad2.exe', columns: null });
    expect(parseSettings({ editor: '  code  ' })).toEqual({ editor: 'code', columns: null });
    expect(parseSettings({ editor: 'micro', лишнее: 1 })).toEqual({ editor: 'micro', columns: null });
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
    saveSettings({ editor: '  notepad2.exe  ', columns: null });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe('{"editor":"notepad2.exe","columns":null}');
    expect(loadSettings()).toEqual({ editor: 'notepad2.exe', columns: null });
  });

  it('сохранение не оставляет в хранилище ничего кроме схемы', () => {
    saveSettings({ editor: '', columns: null });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe('{"editor":"","columns":null}');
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
    expect(settingsSummary(DEFAULT_SETTINGS)).toBe('правка: штатная программа ОС · колонки: штатный набор');
    expect(settingsSummary({ editor: 'micro', columns: null })).toBe('правка: micro · колонки: штатный набор');
  });
});

describe('набор колонок в настройках (TC 3.6 шаг 1, чистый слой)', () => {
  it('набор приходит массивом и всегда начинается с имени', () => {
    expect(parseSettings({ columns: ['size', 'extension'] })).toEqual({
      editor: '',
      columns: ['name', 'size', 'extension'],
    });
    expect(parseSettings({ columns: ['modified'] })).toEqual({ editor: '', columns: ['name', 'modified'] });
    expect(parseSettings({ columns: [] })).toEqual({ editor: '', columns: ['name'] });
  });

  it('порядок набора задаёт справочник, а не хранилище', () => {
    // Иначе сохранённый список мог бы поставить «Размер» раньше «Имени» и столбец
    // с галочками в окне рисовал бы не то, что видит панель.
    expect(parseSettings({ columns: ['extension', 'size'] })).toEqual({
      editor: '',
      columns: ['name', 'size', 'extension'],
    });
  });

  it('повторы и чужие ключи набора схлопываются', () => {
    expect(parseSettings({ columns: ['size', 'size', 'modified'] })).toEqual({
      editor: '',
      columns: ['name', 'size', 'modified'],
    });
    expect(parseSettings({ columns: ['нет-такой', 7, null, 'size'] })).toEqual({
      editor: '',
      columns: ['name', 'size'],
    });
  });

  it('набора вне массива не бывает: панели остаётся штатный набор', () => {
    for (const value of [null, undefined, 'name', 'size', { name: 1 }, true, 7]) {
      expect(parseSettings({ editor: 'micro', columns: value })).toEqual({ editor: 'micro', columns: null });
    }
    expect(parseSettings({ editor: 'micro', columns: ['name'] })).toEqual({ editor: 'micro', columns: ['name'] });
  });

  it('набор доживает до перезапуска кругом через хранилище', () => {
    saveSettings({ editor: '', columns: ['name', 'extension'] });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe('{"editor":"","columns":["name","extension"]}');
    expect(loadSettings()).toEqual({ editor: '', columns: ['name', 'extension'] });

    // Ключ, дописанный в хранилище человеком, наружу не выходит: панель рисуется
    // по колонкам справочника, и чужое имя означало бы пустую колонку без подписи.
    localStorage.setItem(SETTINGS_KEY, '{"editor":"","columns":["name","размер"]}');
    expect(loadSettings()).toEqual({ editor: '', columns: ['name'] });
  });

  it('сводка перечисляет сохранённые колонки подписями', () => {
    expect(settingsSummary({ editor: '', columns: ['name', 'modified'] })).toBe(
      'правка: штатная программа ОС · колонки: Имя · Изменён',
    );
    expect(settingsSummary({ editor: '', columns: ['name'] })).toBe(
      'правка: штатная программа ОС · колонки: Имя',
    );
  });
});
