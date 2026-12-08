import { describe, expect, it } from 'vitest';
import { isUnmodifiedFileHotkey, quitHelpRow, quitShortcutKey } from './hotkeys';

describe('isUnmodifiedFileHotkey', () => {
  it('разрешает обычные F-клавиши и Shift-варианты Filer', () => {
    expect(isUnmodifiedFileHotkey({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(true);
    expect(isUnmodifiedFileHotkey({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: true })).toBe(true);
  });

  it('не перехватывает Alt+F4, Ctrl+F5 и системные Meta-сочетания', () => {
    expect(isUnmodifiedFileHotkey({ ctrlKey: false, metaKey: false, altKey: true, shiftKey: false })).toBe(false);
    expect(isUnmodifiedFileHotkey({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBe(false);
    expect(isUnmodifiedFileHotkey({ ctrlKey: false, metaKey: true, altKey: false, shiftKey: false })).toBe(false);
  });
});

// Строка 3.12 (#333 (г)): донор называет клавишу выхода только для Windows, поэтому слой
// печатает её по платформе, а не держит в разметке меню и справки.
describe('quitShortcutKey', () => {
  it('печатает Alt+F4 только на Windows', () => {
    expect(quitShortcutKey('windows')).toBe('Alt+F4');
    expect(quitShortcutKey('macos')).toBeUndefined();
    expect(quitShortcutKey('linux')).toBeUndefined();
    expect(quitShortcutKey('unknown')).toBeUndefined();
  });
});

describe('quitHelpRow', () => {
  it('на Windows меткой стоит сама клавиша', () => {
    const row = quitHelpRow('windows');
    expect(row.label).toBe('Alt+F4');
    expect(row.value).toContain('не перехватывает');
    expect(row.value).toContain('один страж');
  });

  it('вне Windows меткой стоит пункт меню, а клавиша называется донорской', () => {
    for (const platform of ['macos', 'linux', 'unknown'] as const) {
      const row = quitHelpRow(platform);
      expect(row.label).toBe('Файл → «Закрыть»');
      expect(row.value).toContain('не обещается');
      expect(row.value).toContain('один страж');
    }
  });

  // Три разные платформы обязаны называть трёх разных владельцев закрытия: общий текст
  // для всех веток был бы обещанием сочетания, которого на платформе может не быть.
  it('каждая платформа называет своего владельца закрытия окна', () => {
    expect(quitHelpRow('macos').value).toContain('оболочка macOS');
    expect(quitHelpRow('linux').value).toContain('оконный менеджер');
    expect(quitHelpRow('unknown').value).toContain('оболочка окна');
    expect(quitHelpRow('windows').value).toContain('оболочка окна');
    expect(quitHelpRow('macos').value).not.toBe(quitHelpRow('linux').value);
    expect(quitHelpRow('unknown').value).not.toBe(quitHelpRow('linux').value);
  });
});
