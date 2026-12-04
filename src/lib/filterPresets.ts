import type { MenuNode } from '../components/MenuSurface';

/// Пресеты фильтра панели (TC 1.4): `Ctrl+F10` «Все файлы», `Ctrl+F11`
/// «Программы», `Ctrl+F12` «*.*». Модуль чистый — списки масок и соответствие
/// клавиш проверяются тестом без DOM, а панель только кладёт маску в поле
/// фильтра, где её разбирает `matcher` (включая `!`-исключения).
export type FilterPresetId = 'all' | 'programs' | 'extended';

export interface FilterPreset {
  id: FilterPresetId;
  label: string;
  /// Значение для поля фильтра панели: пустая строка — фильтр снят.
  mask: string;
  shortcut: string;
}

/// Список «Программы» взят из диалога фильтра Total Commander и дополнен
/// кроссплатформенно: панель работает и на macOS/Linux, где `.exe` бессмысленны.
export const FILTER_PRESETS: FilterPreset[] = [
  { id: 'all', label: 'Все файлы', mask: '', shortcut: 'Ctrl+F10' },
  {
    id: 'programs',
    label: 'Программы',
    mask: '*.exe;*.com;*.pif;*.bat;*.cmd;*.msi;*.msu;*.cpl;*.scr;*.vbs;*.wsf;*.wsh;*.jar;*.ps1;*.sh;*.appimage;*.deb;*.rpm',
    shortcut: 'Ctrl+F11',
  },
  { id: 'extended', label: '*.*', mask: '*.*', shortcut: 'Ctrl+F12' },
];

export function filterPreset(id: FilterPresetId): FilterPreset {
  return FILTER_PRESETS.find((preset) => preset.id === id) ?? FILTER_PRESETS[0];
}

/// Пресет по функциональной клавише: только F10–F12, остальные — `null`, чтобы
/// панель не перехватывала чужие сочетания.
export function filterPresetForKey(key: string): FilterPreset | null {
  return FILTER_PRESETS.find((preset) => preset.shortcut.endsWith(`+${key}`)) ?? null;
}

/// Пресет по действию меню (`filter.preset:<id>`).
export function filterPresetForAction(action: string): FilterPreset | null {
  if (!action.startsWith('filter.preset:')) return null;
  const id = action.slice('filter.preset:'.length);
  return FILTER_PRESETS.find((preset) => preset.id === id) ?? null;
}

/// Подменю «Фильтр»: лист на каждый пресет. Родитель действия не вызывает,
/// поэтому состав верхнего уровня контекстного меню не меняется — как у «Хеша».
export function filterSubmenu(): MenuNode {
  return {
    label: 'Фильтр',
    children: FILTER_PRESETS.map((preset) => ({
      label: preset.label,
      shortcut: preset.shortcut,
      action: `filter.preset:${preset.id}`,
    })),
  };
}
