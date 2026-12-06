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
    expect(parseSettings({ editor: 'notepad2.exe' })).toEqual({ editor: 'notepad2.exe' });
    expect(parseSettings({ editor: '  code  ' })).toEqual({ editor: 'code' });
    expect(parseSettings({ editor: 'micro', лишнее: 1 })).toEqual({ editor: 'micro' });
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
    saveSettings({ editor: '  notepad2.exe  ' });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe('{"editor":"notepad2.exe"}');
    expect(loadSettings()).toEqual({ editor: 'notepad2.exe' });
  });

  it('сохранение не оставляет в хранилище ничего кроме схемы', () => {
    saveSettings({ editor: '' });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe('{"editor":""}');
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
    expect(settingsSummary(DEFAULT_SETTINGS)).toBe('правка: штатная программа ОС');
    expect(settingsSummary({ editor: 'micro' })).toBe('правка: micro');
  });
});
