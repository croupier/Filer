import { describe, expect, it } from 'vitest';
import { isUnmodifiedFileHotkey } from './hotkeys';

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
