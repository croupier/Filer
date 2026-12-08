import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MAX_EDITOR_LENGTH,
  SETTINGS_KEY,
  cleanProgram,
  editorLabel,
  hexWidthNote,
  loadSettings,
  parseSettings,
  saveSettings,
  setCmdHistoryPersistence,
  setColumnWidth,
  setHexWidth,
  setTabLockMark,
  setQuickViewWidth,
  setSessionColors,
  setSyncBrowse,
  setTabLockReturn,
  setWindowGeometries,
  syncBrowseNote,
  settingsSummary,
  windowGeometryNote,
} from './settings';
import { MAX_QUICK_VIEW_PX, MIN_QUICK_VIEW_PX } from './quickView';

/// Оба набора пусты: стороны панели без своего набора остаются на пресете.
const NO_COLUMNS = { left: null, right: null };
/// Ширины не заданы ни на одной стороне — то же самое, что поле отсутствующее.
const NO_WIDTHS = { left: {}, right: {} };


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
    // Ожидание собирается от штатных настроек: поле ширинок добавилось к схеме, и
    // перечислять все поля значило бы переписывать каждую проверку на каждом шаге.
    expect(parseSettings({ editor: 'notepad2.exe' })).toEqual({ ...DEFAULT_SETTINGS, editor: 'notepad2.exe' });
    expect(parseSettings({ editor: '  code  ' })).toEqual({ ...DEFAULT_SETTINGS, editor: 'code' });
    expect(parseSettings({ editor: 'micro', лишнее: 1 })).toEqual({ ...DEFAULT_SETTINGS, editor: 'micro' });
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
    saveSettings({ ...DEFAULT_SETTINGS, editor: '  notepad2.exe  ', columnWidths: { left: { size: 140 }, right: {} } });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(
      '{"editor":"notepad2.exe","columns":{"left":null,"right":null},"columnWidths":{"left":{"size":140},"right":{}},"hexBytesPerLine":16,"saveCmdHistory":false,"cmdHistory":[],"showTabLockMark":true,"tabLockReturnOnSwitch":true,"quickViewWidth":null,"windowGeometries":{},"syncBrowse":false,"sessionColors":{},"sshClient":""}',
    );
    expect(loadSettings()).toEqual({
      editor: 'notepad2.exe',
      columns: NO_COLUMNS,
      columnWidths: { left: { size: 140 }, right: {} },
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
    });
  });

  it('сохранение не оставляет в хранилище ничего кроме схемы', () => {
    saveSettings({ editor: '', columns: NO_COLUMNS, columnWidths: NO_WIDTHS, hexBytesPerLine: 16, saveCmdHistory: false, cmdHistory: [], showTabLockMark: true, tabLockReturnOnSwitch: true, quickViewWidth: null, windowGeometries: {}, syncBrowse: false, sessionColors: {}, sshClient: '' });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(
      '{"editor":"","columns":{"left":null,"right":null},"columnWidths":{"left":{},"right":{}},"hexBytesPerLine":16,"saveCmdHistory":false,"cmdHistory":[],"showTabLockMark":true,"tabLockReturnOnSwitch":true,"quickViewWidth":null,"windowGeometries":{},"syncBrowse":false,"sessionColors":{},"sshClient":""}',
    );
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
    expect(settingsSummary({ ...DEFAULT_SETTINGS, editor: 'micro' })).toBe(
      'правка: micro · колонки: левая — штатный набор, правая — штатный набор',
    );
  });
});

describe('наборы колонок по панелям в настройках (TC 3.6 шаг 3, #252 (а))', () => {
  it('набор панели приходит массивом и всегда начинается с имени', () => {
    expect(parseSettings({ columns: { left: ['size', 'extension'], right: null } })).toEqual({
      ...DEFAULT_SETTINGS,
      columns: { left: ['name', 'size', 'extension'], right: null },
    });
    expect(parseSettings({ columns: { left: [], right: ['modified'] } })).toEqual({
      ...DEFAULT_SETTINGS,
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
      ...DEFAULT_SETTINGS,
      columns: { left: ['name', 'size'], right: null },
    });
    expect(parseSettings({ columns: { right: ['extension'] } })).toEqual({
      ...DEFAULT_SETTINGS,
      columns: { left: null, right: ['name', 'extension'] },
    });
  });

  it('порядок набора хранится, а имя остаётся первым', () => {
    // TC 3.6 шаг 5: порядок — данные настройки. Разбор сохраняет его как есть,
    // кроме имени: строка панели рисует его фиксированной первой ячейкой.
    expect(parseSettings({ columns: { left: ['extension', 'size'] } })).toEqual({
      ...DEFAULT_SETTINGS,
      columns: { left: ['name', 'extension', 'size'], right: null },
    });
    expect(parseSettings({ columns: { left: ['size', 'name'] } })).toEqual({
      ...DEFAULT_SETTINGS,
      columns: { left: ['name', 'size'], right: null },
    });
  });

  it('повторы и чужие ключи набора схлопываются', () => {
    expect(parseSettings({ columns: { left: ['size', 'size', 'modified'], right: ['нет-такой', 7, null, 'size'] } })).toEqual({
      ...DEFAULT_SETTINGS,
      columns: { left: ['name', 'size', 'modified'], right: ['name', 'size'] },
    });
  });

  it('набора вне массива и объекта не бывает: панели остаётся штатный набор', () => {
    for (const value of [null, undefined, 'name', 'size', { name: 1 }, true, 7]) {
      expect(parseSettings({ editor: 'micro', columns: value })).toEqual({ ...DEFAULT_SETTINGS, editor: 'micro' });
    }
    expect(parseSettings({ editor: 'micro', columns: { left: ['name'] } })).toEqual({
      ...DEFAULT_SETTINGS,
      editor: 'micro',
      columns: { left: ['name'], right: null },
    });
  });

  it('старая форма — один массив — переносится на обе панели, а не выбрасывается', () => {
    // Сборки с общим набором уже выпущены: после обновления пользователь должен
    // получить свой состав, а не штатный набор.
    expect(parseSettings({ editor: 'micro', columns: ['name', 'extension'] })).toEqual({
      ...DEFAULT_SETTINGS,
      editor: 'micro',
      columns: { left: ['name', 'extension'], right: ['name', 'extension'] },
    });
    expect(parseSettings({ columns: [] })).toEqual({ ...DEFAULT_SETTINGS, columns: { left: ['name'], right: ['name'] } });
    expect(parseSettings({ columns: ['размер'] })).toEqual({
      ...DEFAULT_SETTINGS,
      columns: { left: ['name'], right: ['name'] },
    });
  });

  it('наборы доживают до перезапуска кругом через хранилище', () => {
    saveSettings({
      editor: '',
      columns: { left: ['name', 'extension'], right: ['name', 'size'] },
      columnWidths: NO_WIDTHS,
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
    });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(
      '{"editor":"","columns":{"left":["name","extension"],"right":["name","size"]},"columnWidths":{"left":{},"right":{}},"hexBytesPerLine":16,"saveCmdHistory":false,"cmdHistory":[],"showTabLockMark":true,"tabLockReturnOnSwitch":true,"quickViewWidth":null,"windowGeometries":{},"syncBrowse":false,"sessionColors":{},"sshClient":""}',
    );
    expect(loadSettings()).toEqual({
      ...DEFAULT_SETTINGS,
      columns: { left: ['name', 'extension'], right: ['name', 'size'] },
    });

    // Ключ, дописанный в хранилище человеком, наружу не выходит: панель рисуется
    // по колонкам справочника, и чужое имя означало бы пустую колонку без подписи.
    localStorage.setItem(SETTINGS_KEY, '{"editor":"","columns":{"left":["name","размер"],"right":null}}');
    expect(loadSettings()).toEqual({ ...DEFAULT_SETTINGS, columns: { left: ['name'], right: null } });
  });

  it('сводка перечисляет колонки каждой панели отдельно', () => {
    expect(settingsSummary({ ...DEFAULT_SETTINGS, columns: { left: ['name', 'modified'], right: null } })).toBe(
      'правка: штатная программа ОС · колонки: левая — Имя · Изменён, правая — штатный набор',
    );
    expect(settingsSummary({ ...DEFAULT_SETTINGS, columns: { left: ['name'], right: ['name', 'size', 'extension'] } })).toBe(
      'правка: штатная программа ОС · колонки: левая — Имя, правая — Имя · Размер · Расширение',
    );
  });
});

describe('ширины колонок по панелям в настройках (TC 3.6 шаг 4, #252 (б))', () => {
  it('обе стороны читаются независимо и только своей формой', () => {
    expect(parseSettings({ columnWidths: { left: { size: 140 }, right: { modified: 160 } } })).toEqual({
      ...DEFAULT_SETTINGS,
      columnWidths: { left: { size: 140 }, right: { modified: 160 } },
    });
    expect(parseSettings({ columnWidths: { left: { size: 140 } } })).toEqual({
      ...DEFAULT_SETTINGS,
      columnWidths: { left: { size: 140 }, right: {} },
    });
  });

  it('ширина другой панели остаётся нетронутой', () => {
    // Тот же смысл, что у независимых наборов: левая панель не имеет права
    // двигать колонки правой.
    const parsed = parseSettings({ columnWidths: { left: { size: 140 }, right: { size: 200 } } });
    expect(parsed.columnWidths.left).toEqual({ size: 140 });
    expect(parsed.columnWidths.right).toEqual({ size: 200 });
  });

  it('чужая форма поля даёт пустые ширины обеих панелей', () => {
    // Старой формы у поля нет, поэтому непривычный ввод возвращается пустым, а не
    // перенесённым на обе панели: угаданная сторона означала бы чужую правку.
    for (const value of [null, undefined, 'size', 7, [], { size: 140 }]) {
      expect(parseSettings({ columnWidths: value }).columnWidths).toEqual({ left: {}, right: {} });
    }
    // Сторона без карты — пустая карта, а не карта другой стороны.
    expect(parseSettings({ columnWidths: { left: { size: 140 }, right: 'x' } }).columnWidths).toEqual({
      left: { size: 140 },
      right: {},
    });
  });

  it('границы ширинок применяются при разборе', () => {
    expect(parseSettings({ columnWidths: { left: { size: 1 }, right: { size: 99999 } } })).toEqual({
      ...DEFAULT_SETTINGS,
      columnWidths: { left: { size: 64 }, right: { size: 1200 } },
    });
    expect(parseSettings({ columnWidths: { left: { name: 400, size: 120 } } })).toEqual({
      ...DEFAULT_SETTINGS,
      columnWidths: { left: { size: 120 }, right: {} },
    });
  });

  it('правка одной ширины не трогает ни соседнюю колонку, ни другую панель', () => {
    const start = { ...DEFAULT_SETTINGS, columnWidths: { left: { size: 100, modified: 150 }, right: { size: 200 } } };
    expect(setColumnWidth(start, 'left', 'extension', 90).columnWidths).toEqual({
      left: { size: 100, modified: 150, extension: 90 },
      right: { size: 200 },
    });
    expect(setColumnWidth(start, 'right', 'size', 210).columnWidths).toEqual({
      left: { size: 100, modified: 150 },
      right: { size: 210 },
    });
    // Остальные поля настроек правка сохраняет: ширина пишется тем же объектом.
    const withEditor = { ...start, editor: 'micro' };
    expect(setColumnWidth(withEditor, 'left', 'size', 110).editor).toBe('micro');
  });

  it('снятие ширины возвращает колонку к справочнику', () => {
    // Двойной щелчок по границе отдаёт `null`: значение обязано исчезнуть из
    // карты, а не остаться нулём или штатным числом — иначе сводка соврёт.
    const start = { ...DEFAULT_SETTINGS, columnWidths: { left: { size: 100 }, right: { size: 200 } } };
    const unset = setColumnWidth(start, 'left', 'size', null).columnWidths;
    expect(unset).toEqual({ left: {}, right: { size: 200 } });
    // Собственные ключи, а не `toEqual`: снятое значение обязано исчезнуть из
    // карты. `undefined` под `toEqual` не виден, но попадает в сводку как
    // «нет ширины» лишь случайно, а хранилище молча чинит его сериализацией.
    expect(Object.keys(unset.left)).toEqual([]);
    expect(Object.keys(unset.right)).toEqual(['size']);
    expect(setColumnWidth(start, 'left', 'modified', null).columnWidths).toEqual(start.columnWidths);
  });

  it('правка ширины проходит границы на записи', () => {
    expect(setColumnWidth(DEFAULT_SETTINGS, 'left', 'size', 99999).columnWidths.left).toEqual({ size: 1200 });
    expect(setColumnWidth(DEFAULT_SETTINGS, 'left', 'size', 3).columnWidths.left).toEqual({ size: 64 });
  });

  it('сводка называет придвинутые колонки и молчит о штатных', () => {
    expect(settingsSummary(DEFAULT_SETTINGS)).toBe(
      'правка: штатная программа ОС · колонки: левая — штатный набор, правая — штатный набор',
    );
    expect(settingsSummary(setColumnWidth(DEFAULT_SETTINGS, 'left', 'size', 140))).toBe(
      'правка: штатная программа ОС · колонки: левая — штатный набор, правая — штатный набор' +
        ' · ширины: левая — Размер 140 px, правая — штатные',
    );
    const both = setColumnWidth(setColumnWidth(DEFAULT_SETTINGS, 'left', 'size', 140), 'right', 'modified', 160);
    expect(settingsSummary(both)).toBe(
      'правка: штатная программа ОС · колонки: левая — штатный набор, правая — штатный набор' +
        ' · ширины: левая — Размер 140 px, правая — Изменён 160 px',
    );
  });

  it('ширины доживают до перезапуска кругом через хранилище', () => {
    saveSettings(setColumnWidth(setColumnWidth(DEFAULT_SETTINGS, 'right', 'extension', 80), 'left', 'size', 140));
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(
      '{"editor":"","columns":{"left":null,"right":null},"columnWidths":{"left":{"size":140},"right":{"extension":80}},"hexBytesPerLine":16,"saveCmdHistory":false,"cmdHistory":[],"showTabLockMark":true,"tabLockReturnOnSwitch":true,"quickViewWidth":null,"windowGeometries":{},"syncBrowse":false,"sessionColors":{},"sshClient":""}',
    );
    expect(loadSettings().columnWidths).toEqual({ left: { size: 140 }, right: { extension: 80 } });
  });

  it('хранилище без поля ширин читается штатным значением', () => {
    // Сборки до этого шага поля не писали: отсутствие ключа — не битое
    // хранилище, и панели обязаны остаться на справочных ширинах.
    localStorage.setItem(SETTINGS_KEY, '{"editor":"micro","columns":{"left":["name","size"],"right":null}}');
    expect(loadSettings()).toEqual({
      editor: 'micro',
      columns: { left: ['name', 'size'], right: null },
      columnWidths: NO_WIDTHS,
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      // Новое поле в старом хранилище отсутствует — читается штатным выключенным значением.
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
    });
  });
});

describe('порядок набора в хранилище (TC 3.6 шаг 5, #252 (в))', () => {
  it('сохранённый порядок возвращается без изменений', () => {
    saveSettings({
      editor: '',
      columns: { left: ['name', 'extension', 'size'], right: null },
      columnWidths: NO_WIDTHS,
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
    });
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(
      '{"editor":"","columns":{"left":["name","extension","size"],"right":null},"columnWidths":{"left":{},"right":{}},"hexBytesPerLine":16,"saveCmdHistory":false,"cmdHistory":[],"showTabLockMark":true,"tabLockReturnOnSwitch":true,"quickViewWidth":null,"windowGeometries":{},"syncBrowse":false,"sessionColors":{},"sshClient":""}',
    );
    expect(loadSettings().columns.left).toEqual(['name', 'extension', 'size']);
  });

  it('сводка называет колонки в сохранённом порядке', () => {
    expect(settingsSummary(parseSettings({ columns: { left: ['extension', 'size'], right: null } }))).toBe(
      'правка: штатная программа ОС · колонки: левая — Имя · Расширение · Размер, правая — штатный набор',
    );
  });
});

/// Ширина hex-строки в настройках (TC 3.1, #253 (в), шаг 2). Величина одна на обе
/// панели: просмотрщик показывает файл, а не сторону.
describe('ширина hex-строки в настройках (TC 3.1, #253 (в), шаг 2)', () => {
  it('штатное значение — 16, и оно ничего не добавляет в сводку', () => {
    expect(DEFAULT_SETTINGS.hexBytesPerLine).toBe(16);
    expect(parseSettings({}).hexBytesPerLine).toBe(16);
    expect(settingsSummary(DEFAULT_SETTINGS)).not.toContain('hex:');
  });

  it('известная ширина проходит разбор, неизвестная садится на штатную', () => {
    expect(parseSettings({ hexBytesPerLine: 32 }).hexBytesPerLine).toBe(32);
    // Поле правит человек, и значение могло остаться от сборки с другим набором
    // ширин: наружу обязана выйти только известная схема.
    for (const bad of [12, '16', 0, 64, null, undefined, {}, -8]) {
      expect(parseSettings({ hexBytesPerLine: bad }).hexBytesPerLine).toBe(16);
    }
  });

  it('setter трогает только ширину и не правит прежнее значение', () => {
    const next = setHexWidth(DEFAULT_SETTINGS, 24);
    expect(DEFAULT_SETTINGS.hexBytesPerLine).toBe(16);
    expect(next).toEqual({ ...DEFAULT_SETTINGS, hexBytesPerLine: 24 });
  });

  it('сводка называет ширину только когда она не штатная', () => {
    // Метка общая с кнопками окна (`hexWidthLabel`): две формулировки одной величины
    // пользователь прочёл бы как две разные настройки.
    expect(hexWidthNote(24)).toBe(' · hex: 24 байта в строке');
    expect(hexWidthNote(16)).toBe('');
    expect(settingsSummary(setHexWidth(DEFAULT_SETTINGS, 8))).toContain('hex: 8 байт в строке');
    expect(settingsSummary(setHexWidth(DEFAULT_SETTINGS, 24))).toContain('hex: 24 байта в строке');
  });

  it('сохранение идёт через разбор: сырое поле в хранилище не попадает', () => {
    saveSettings(setHexWidth(DEFAULT_SETTINGS, 32));
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}'))
      .toEqual({ ...DEFAULT_SETTINGS, hexBytesPerLine: 32 });
    expect(loadSettings().hexBytesPerLine).toBe(32);
  });
});

describe('сохранение истории команд (TC 3.7, #255 (а), шаг 3)', () => {
  it('штатно выключено и пусто', () => {
    expect(DEFAULT_SETTINGS.saveCmdHistory).toBe(false);
    expect(DEFAULT_SETTINGS.cmdHistory).toEqual([]);
    expect(loadSettings().saveCmdHistory).toBe(false);
    expect(loadSettings().cmdHistory).toEqual([]);
  });

  it('флаг читается строго как true: всё остальное не включает запись', () => {
    for (const junk of [undefined, null, 'yes', 1, {}, []]) {
      const parsed = parseSettings({ saveCmdHistory: junk, cmdHistory: ['whoami'] });
      expect(parsed.saveCmdHistory).toBe(false);
      // Список при выключенном флаге не живёт: «выключено» обязано значить «на
      // диске ничего не осталось», а не «лежит, но не видно».
      expect(parsed.cmdHistory).toEqual([]);
    }
    expect(parseSettings({ saveCmdHistory: true, cmdHistory: ['whoami'] }).saveCmdHistory).toBe(true);
  });

  it('включённый флаг сохраняет список через слой разбора', () => {
    expect(parseSettings({ saveCmdHistory: true, cmdHistory: ['  ', 'a', 'a', ' b ', 5, null] })).toEqual({
      ...DEFAULT_SETTINGS,
      saveCmdHistory: true,
      cmdHistory: ['a', 'b'],
    });
  });

  it('переключение берёт живой список при включении и стирает при снятии', () => {
    const live = ['git status'];
    const on = setCmdHistoryPersistence(DEFAULT_SETTINGS, true, live);
    expect(on).toEqual({ ...DEFAULT_SETTINGS, saveCmdHistory: true, cmdHistory: ['git status'] });

    // Копия, а не тот же буфер: состояние приложения и хранилище не имеют права
    // делить один массив, иначе следующая команда правила бы уже сохранённое.
    expect(on.cmdHistory).not.toBe(live);
    live.push('dir');
    expect(on.cmdHistory).toEqual(['git status']);

    expect(setCmdHistoryPersistence(on, false, ['git status'])).toEqual({
      ...DEFAULT_SETTINGS,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
    });
  });

  it('сводка называет сохранение только когда оно включено', () => {
    expect(settingsSummary(DEFAULT_SETTINGS)).not.toContain('история команд');
    expect(
      settingsSummary({ ...DEFAULT_SETTINGS, saveCmdHistory: true, cmdHistory: ['a', 'b'] }),
    ).toContain('история команд: сохраняется (2)');
    // Выключенный флаг со списком на руках тоже молчит: на диск ничего не пишется.
    expect(settingsSummary({ ...DEFAULT_SETTINGS, saveCmdHistory: false, cmdHistory: ['a'] })).not.toContain(
      'история команд',
    );
  });

  it('хранилище переживает перезапуск и пустеет после снятия флага', () => {
    saveSettings({ ...DEFAULT_SETTINGS, saveCmdHistory: true, cmdHistory: ['whoami', 'net user'] });
    expect(loadSettings().cmdHistory).toEqual(['whoami', 'net user']);

    saveSettings(setCmdHistoryPersistence({ ...DEFAULT_SETTINGS, saveCmdHistory: true, cmdHistory: ['whoami', 'net user'] }, false, ['whoami']));
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}').cmdHistory).toEqual([]);
    expect(loadSettings().cmdHistory).toEqual([]);
    expect(loadSettings().saveCmdHistory).toBe(false);
  });
});

describe('знак закреплённой вкладки как настройка (TC 2.7, #332 (а))', () => {
  it('штатно показан: пустое хранилище и отсутствующее поле дают включённое', () => {
    expect(DEFAULT_SETTINGS.showTabLockMark).toBe(true);
    expect(parseSettings({}).showTabLockMark).toBe(true);
    localStorage.setItem(SETTINGS_KEY, '{"editor":"micro"}');
    expect(loadSettings().showTabLockMark).toBe(true);
  });

  it('испорченное значение даёт штатное включённое, снятое переживает перезапуск', () => {
    for (const bad of ['нет', 0, 1, null, 'true', [], {}]) {
      expect(parseSettings({ showTabLockMark: bad }).showTabLockMark).toBe(true);
    }
    expect(parseSettings({ showTabLockMark: false }).showTabLockMark).toBe(false);

    saveSettings(setTabLockMark(DEFAULT_SETTINGS, false));
    expect(localStorage.getItem(SETTINGS_KEY)).toContain('"showTabLockMark":false');
    expect(loadSettings().showTabLockMark).toBe(false);
  });

  it('правка трогает одно поле и не задевает историю команд', () => {
    const base = { ...DEFAULT_SETTINGS, saveCmdHistory: true, cmdHistory: ['whoami'] };
    expect(setTabLockMark(base, false)).toEqual({ ...base, showTabLockMark: false });
    expect(setTabLockMark(base, true)).toEqual(base);
  });

  it('сводка молчит о знаке, пока он показан, и называет скрытый', () => {
    expect(settingsSummary(parseSettings({}))).not.toContain('звёздочк');
    expect(settingsSummary(setTabLockMark(DEFAULT_SETTINGS, false)))
      .toContain('вкладки: без звёздочки, замок действует');
  });
});

describe('возврат при смене вкладки как настройка (TC 2.7, #332 (в) шаг 3)', () => {
  it('штатно включён: пустое хранилище и отсутствующее поле дают включённое', () => {
    expect(DEFAULT_SETTINGS.tabLockReturnOnSwitch).toBe(true);
    expect(parseSettings({}).tabLockReturnOnSwitch).toBe(true);
    // Старые сборки поля не писали: отсутствие ключа — не битое хранилище, и
    // панель обязана остаться на автоматическом возврате, а не на ручном.
    localStorage.setItem(SETTINGS_KEY, '{"editor":"micro"}');
    expect(loadSettings().tabLockReturnOnSwitch).toBe(true);
  });

  it('испорченное значение возврата даёт штатное включённое, снятое переживает перезапуск', () => {
    for (const bad of ['нет', 0, 1, null, 'false', [], {}]) {
      expect(parseSettings({ tabLockReturnOnSwitch: bad }).tabLockReturnOnSwitch).toBe(true);
    }
    expect(parseSettings({ tabLockReturnOnSwitch: false }).tabLockReturnOnSwitch).toBe(false);

    saveSettings(setTabLockReturn(DEFAULT_SETTINGS, false));
    expect(localStorage.getItem(SETTINGS_KEY)).toContain('"tabLockReturnOnSwitch":false');
    expect(loadSettings().tabLockReturnOnSwitch).toBe(false);
  });

  it('правка трогает одно поле и не задевает знак вкладки', () => {
    const base = { ...DEFAULT_SETTINGS, showTabLockMark: false };
    expect(setTabLockReturn(base, false)).toEqual({ ...base, tabLockReturnOnSwitch: false });
    expect(setTabLockReturn(base, true)).toEqual(base);
  });

  it('сводка молчит о возврате, пока он включён, и называет ручные векторы', () => {
    expect(settingsSummary(parseSettings({}))).not.toContain('возврат при смене');
    expect(settingsSummary(setTabLockReturn(DEFAULT_SETTINGS, false)))
      .toContain('вкладки: возврат при смене снят — кнопка \\ и Ctrl+\\');
  });
});

/// Сохранённая ширина дока быстрого просмотра (TC 3.2, #331 (г)). Сама арифметика —
/// слой `quickView.test.ts`; здесь проверяется хранилище: поле ездит туда и обратно,
/// битое значение сворачивается в «не сохранено», а сводка настроек молчит, пока
/// пользователь не закрепил ширину командой.
describe('сохранённая ширина дока в настройках (TC 3.2, #331 (г))', () => {
  it('число ездит в хранилище и обратно', () => {
    saveSettings(setQuickViewWidth(DEFAULT_SETTINGS, 437));
    expect(loadSettings().quickViewWidth).toBe(437);
    expect(localStorage.getItem(SETTINGS_KEY)).toContain('"quickViewWidth":437');
  });

  it('старое хранилище без поля читается как «своей ширины нет»', () => {
    localStorage.setItem(SETTINGS_KEY, '{"editor":"micro"}');
    expect(loadSettings().quickViewWidth).toBeNull();
    expect(parseSettings({}).quickViewWidth).toBeNull();
  });

  it('строка, нуль и не-конечное число сворачиваются в снятое значение', () => {
    for (const bad of ['437', null, undefined, NaN, Infinity, -Infinity, {}, []]) {
      expect(parseSettings({ quickViewWidth: bad }).quickViewWidth).toBeNull();
    }
  });

  it('дробное и запредельное число садится на границу', () => {
    expect(parseSettings({ quickViewWidth: 437.6 }).quickViewWidth).toBe(438);
    expect(parseSettings({ quickViewWidth: 50 }).quickViewWidth).toBe(MIN_QUICK_VIEW_PX);
    expect(parseSettings({ quickViewWidth: 9999 }).quickViewWidth).toBe(MAX_QUICK_VIEW_PX);
  });

  it('сеттер сохраняет то же число, что разбор, и снимает его нулём', () => {
    expect(setQuickViewWidth(DEFAULT_SETTINGS, 40).quickViewWidth).toBe(MIN_QUICK_VIEW_PX);
    expect(setQuickViewWidth(DEFAULT_SETTINGS, 4000).quickViewWidth).toBe(MAX_QUICK_VIEW_PX);
    const fixed = setQuickViewWidth(DEFAULT_SETTINGS, 437);
    expect(fixed.quickViewWidth).toBe(437);
    expect(setQuickViewWidth(fixed, null).quickViewWidth).toBeNull();
    // Копия, а не тот же буфер: состояние приложения и хранилище не имеют права делить один объект.
    expect(fixed).not.toBe(DEFAULT_SETTINGS);
  });

  it('сводка называет ширину только когда она сохранена', () => {
    expect(settingsSummary(DEFAULT_SETTINGS)).not.toContain('док:');
    expect(settingsSummary(setQuickViewWidth(DEFAULT_SETTINGS, 437))).toContain(' · док: 437 px');
  });
});

/// Сохранённые положения окна (TC 3.2, #331 (г) шаг 2). Разбор и подгонка прямоугольника —
/// слой `windowState.test.ts`; здесь проверяется хранилище: карта ездит туда и обратно,
/// чужие ключи и битые записи в неё не попадают, а сводка молчит, пока ничего не сохранено.
describe('сохранённые положения окна в настройках (TC 3.2, #331 (г) шаг 2)', () => {
  const key = 'monitor(0,0,1920,1080;1)';
  const box = { x: 120, y: 80, width: 1280, height: 800, maximized: false };

  it('старое хранилище без поля читается пустой картой', () => {
    localStorage.setItem(SETTINGS_KEY, '{"editor":"micro"}');
    expect(loadSettings().windowGeometries).toEqual({});
    expect(parseSettings({}).windowGeometries).toEqual({});
  });

  it('карта ездит в хранилище и обратно без потерь', () => {
    saveSettings(setWindowGeometries(DEFAULT_SETTINGS, { [key]: box }));
    expect(localStorage.getItem(SETTINGS_KEY)).toContain('"windowGeometries"');
    expect(loadSettings().windowGeometries).toEqual({ [key]: box });
  });

  it('битые ключи и записи не доживают до перезапуска', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      windowGeometries: { [key]: box, 'editor': box, 'monitor(0,0,1,1;1)': { x: 0, y: 0, width: 4, height: 4 } },
    }));
    expect(loadSettings().windowGeometries).toEqual({ [key]: box });
  });

  it('сеттер отдаёт копию, а не тот же буфер', () => {
    const next = setWindowGeometries(DEFAULT_SETTINGS, { [key]: box });
    expect(next.windowGeometries[key]).toEqual(box);
    expect(next).not.toBe(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.windowGeometries).toEqual({});
    expect(setWindowGeometries(next, {}).windowGeometries).toEqual({});
  });

  it('сводка называет число записей только когда они есть', () => {
    expect(settingsSummary(DEFAULT_SETTINGS)).not.toContain('окна:');
    expect(windowGeometryNote({})).toBe('');
    expect(settingsSummary(setWindowGeometries(DEFAULT_SETTINGS, { [key]: box })))
      .toContain(' · окна: сохранено 1');
    expect(windowGeometryNote({ [key]: box, 'monitor(1920,0,2560,1440;1)': box })).toBe(" · окна: сохранено 2");
  });
});

describe('зеркалирование навигации как настройка (WINSCP 1.9)', () => {
  it('штатно выключено и читается из отсутствующего поля', () => {
    expect(DEFAULT_SETTINGS.syncBrowse).toBe(false);
    expect(parseSettings({}).syncBrowse).toBe(false);
    expect(loadSettings().syncBrowse).toBe(false);
  });

  it('испорченное значение не включает слежение', () => {
    for (const bad of ['да', 1, 0, null, undefined, {}, []]) {
      expect(parseSettings({ syncBrowse: bad }).syncBrowse).toBe(false);
    }
    expect(parseSettings({ syncBrowse: true }).syncBrowse).toBe(true);
    expect(parseSettings({ syncBrowse: false }).syncBrowse).toBe(false);
  });

  it('включённый режим доживает до перезапуска кругом через хранилище', () => {
    saveSettings(setSyncBrowse(DEFAULT_SETTINGS, true));
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}')).toMatchObject({ syncBrowse: true });
    expect(loadSettings().syncBrowse).toBe(true);
  });

  it('сеттер слежения отдаёт копию, а не тот же буфер', () => {
    const next = setSyncBrowse(DEFAULT_SETTINGS, true);
    expect(next.syncBrowse).toBe(true);
    expect(next).not.toBe(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.syncBrowse).toBe(false);
    expect(setSyncBrowse(next, false).syncBrowse).toBe(false);
  });

  it('сводка называет режим только когда он включён', () => {
    expect(settingsSummary(DEFAULT_SETTINGS)).not.toContain('следят');
    expect(syncBrowseNote(DEFAULT_SETTINGS)).toBe('');
    expect(syncBrowseNote(setSyncBrowse(DEFAULT_SETTINGS, true)))
      .toBe(' · навигация: панели следят друг за другом');
    expect(settingsSummary(setSyncBrowse(DEFAULT_SETTINGS, true)))
      .toContain(' · навигация: панели следят друг за другом');
  });
});

describe('цвет вкладок на подключение как настройка (WINSCP 1.6)', () => {
  it('карта штатно пуста и читается из отсутствующего поля', () => {
    expect(DEFAULT_SETTINGS.sessionColors).toEqual({});
    expect(parseSettings({}).sessionColors).toEqual({});
    expect(loadSettings().sessionColors).toEqual({});
  });

  it('испорченное поле даёт пустую карту, а не половину записей', () => {
    for (const bad of ['red', 5, null, undefined, true, ['red']]) {
      expect(parseSettings({ sessionColors: bad }).sessionColors).toEqual({});
    }
    // Неизвестный идентификатор и не-строка снимаются поштучно: вкладка не обязана получать
    // цвет, которого в палитре нет, даже если соседняя запись цела.
    expect(parseSettings({ sessionColors: { 'macmini:': 'magenta', '/': 'blue', 'C:\\': 7 } })
      .sessionColors).toEqual({ '/': 'blue' });
  });

  it('записей сверх потолка не остаётся, и снимаются старые', () => {
    const filled: Record<string, string> = {};
    for (const id of ['red', 'blue', 'green', 'cyan', 'violet', 'orange', 'yellow', 'gray']) {
      filled[`${id}:`] = id;
    }
    filled['host8:'] = 'red';
    filled['host9:'] = 'blue';
    filled['host10:'] = 'green';
    filled['host11:'] = 'cyan';
    // Тринадцать записей при потолке 12: снимается первая, внесённая раньше остальных.
    filled['host12:'] = 'violet';
    const parsed = parseSettings({ sessionColors: filled }).sessionColors;
    expect(Object.keys(parsed).length).toBe(12);
    expect(parsed['red:']).toBeUndefined();
    expect(parsed['host12:']).toBe('violet');
  });

  it('карта цветов доживает до перезапуска кругом через хранилище', () => {
    saveSettings(setSessionColors(DEFAULT_SETTINGS, { 'macmini:': 'red', '/': 'blue' }));
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}'))
      .toMatchObject({ sessionColors: { 'macmini:': 'red', '/': 'blue' } });
    expect(loadSettings().sessionColors).toEqual({ 'macmini:': 'red', '/': 'blue' });
  });

  it('сеттер цветов отдаёт копию, а не тот же буфер', () => {
    const next = setSessionColors(DEFAULT_SETTINGS, { '/': 'red' });
    expect(next.sessionColors).toEqual({ '/': 'red' });
    expect(next).not.toBe(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.sessionColors).toEqual({});
    expect(setSessionColors(next, {}).sessionColors).toEqual({});
  });

  it('сводка называет число окрашенных подписей только когда они есть', () => {
    expect(settingsSummary(DEFAULT_SETTINGS)).not.toContain('окрашено');
    const painted = setSessionColors(DEFAULT_SETTINGS, { 'macmini:': 'red', '/': 'red' });
    expect(settingsSummary(painted)).toContain(' · вкладки: окрашено 2 (цвета: Красный)');
  });
});

// WINSCP 1.7: строка запуска внешнего клиента — настройка, а не вызов `putty.exe`: поле обязано
// переживать перезапуск и попадать в сводку, иначе пользователь не видит, что он назначил.
describe('внешний SSH-клиент как настройка (WINSCP 1.7)', () => {
  it('поле штатно пусто и читается из отсутствующего ключа', () => {
    expect(DEFAULT_SETTINGS.sshClient).toBe('');
    expect(parseSettings({}).sshClient).toBe('');
    expect(loadSettings().sshClient).toBe('');
  });

  it('испорченное поле снимается до штатного клиента площадки, а не до половины строки', () => {
    for (const bad of [7, null, undefined, true, {}, ['putty.exe'], 'putty.exe\n-t !H', 'x'.repeat(513)]) {
      expect(parseSettings({ sshClient: bad }).sshClient).toBe('');
    }
    expect(parseSettings({ sshClient: '  putty.exe -load !H  ' }).sshClient).toBe('putty.exe -load !H');
  });

  it('строка доживает до перезапуска кругом через хранилище', () => {
    saveSettings({ ...DEFAULT_SETTINGS, sshClient: 'wt.exe ssh !H' });
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}')).toMatchObject({ sshClient: 'wt.exe ssh !H' });
    expect(loadSettings().sshClient).toBe('wt.exe ssh !H');
  });

  it('сводка называет клиента только когда поле заполнено', () => {
    expect(settingsSummary(DEFAULT_SETTINGS)).not.toContain('внешний SSH-клиент');
    expect(settingsSummary({ ...DEFAULT_SETTINGS, sshClient: 'putty.exe -load !H' }))
      .toContain(' · внешний SSH-клиент: putty.exe');
    // Строка идёт после карты цветов: сводка читается как перечень полей схемы, и перестановка
    // хвоста меняла бы смысл последней части без изменения самих значений.
    expect(settingsSummary({
      ...DEFAULT_SETTINGS,
      sshClient: 'putty.exe !H',
      sessionColors: { 'macmini:': 'red' },
    })).toMatch(/окрашено 1[^·]*· внешний SSH-клиент: putty\.exe$/);
  });
});
