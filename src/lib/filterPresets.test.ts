import { describe, expect, it } from 'vitest';
import {
  FILTER_PRESETS,
  filterPreset,
  filterPresetForAction,
  filterPresetForKey,
  filterSubmenu,
} from './filterPresets';
import { parseQuery } from './matcher';

/// Пресеты — мост между клавиатурой/меню и полем фильтра: здесь закреплены
/// именно маски, которые уходят `matcher`, и сочетание клавиш, которое панель
/// обязана перехватывать и не обязана перехватывать чужое.

describe('пресеты фильтра панели', () => {
  it('три пресета с фиксированными клавишами Total Commander', () => {
    expect(FILTER_PRESETS.map((preset) => [preset.id, preset.shortcut])).toEqual([
      ['all', 'Ctrl+F10'],
      ['programs', 'Ctrl+F11'],
      ['extended', 'Ctrl+F12'],
    ]);
  });

  it('«Все файлы» — пустая маска, то есть снятие фильтра', () => {
    expect(filterPreset('all').mask).toBe('');
    expect(parseQuery('')).toEqual([]);
  });

  it('маски пресетов разбираются фильтром как перечисление масок', () => {
    const programs = filterPreset('programs');
    // Точка с запятой — тот же разделитель, что в ручном вводе.
    expect(programs.mask.split(';').length).toBe(parseQuery(programs.mask).length);
    expect(programs.mask).toContain('*.exe');
    // Кроссплатформенность: на macOS/Linux `.exe` бесполезны.
    expect(programs.mask).toContain('*.sh');
    expect(parseQuery(filterPreset('extended').mask)).toHaveLength(1);
  });

  it('клавиша F10–F12 даёт пресет, остальные — ничего', () => {
    expect(filterPresetForKey('F10')?.id).toBe('all');
    expect(filterPresetForKey('F11')?.id).toBe('programs');
    expect(filterPresetForKey('F12')?.id).toBe('extended');
    // F1/F2 заняты наборами колонок, F4–F6 — файловыми командами панели.
    expect(filterPresetForKey('F1')).toBeNull();
    expect(filterPresetForKey('F4')).toBeNull();
    expect(filterPresetForKey('f11')).toBeNull();
    expect(filterPresetForKey('Enter')).toBeNull();
  });

  it('действие меню разбирается в пресет, чужое действие — нет', () => {
    expect(filterPresetForAction('filter.preset:programs')?.id).toBe('programs');
    expect(filterPresetForAction('filter.preset:missing')).toBeNull();
    expect(filterPresetForAction('file.open')).toBeNull();
  });

  it('подменю «Фильтр» несёт действия детей, а не родителя', () => {
    const menu = filterSubmenu();
    expect(menu.label).toBe('Фильтр');
    // Родитель только раскрывает лист: иначе панель получила бы пустое действие.
    expect(menu.action).toBeUndefined();
    expect(menu.children?.map((item) => item.action)).toEqual([
      'filter.preset:all',
      'filter.preset:programs',
      'filter.preset:extended',
    ]);
    expect(menu.children?.map((item) => item.shortcut)).toEqual(['Ctrl+F10', 'Ctrl+F11', 'Ctrl+F12']);
  });
});
