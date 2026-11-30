import { afterEach, describe, expect, it, vi } from 'vitest';
import { entriesFromDroppedPaths, panelSideAtPoint } from './dragDrop';

afterEach(() => {
  Reflect.deleteProperty(document, 'elementFromPoint');
});

describe('external drag and drop', () => {
  it('определяет панель по точке Drop', () => {
    const panel = document.createElement('section');
    panel.dataset.filePanel = 'right';
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn().mockReturnValue(panel) });
    expect(panelSideAtPoint(120, 80)).toBe('right');
  });

  it('игнорирует Drop вне панелей', () => {
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn().mockReturnValue(null) });
    expect(panelSideAtPoint(0, 0)).toBeNull();
  });

  it('удаляет дубликаты и опасные пути', () => {
    const entries = entriesFromDroppedPaths(['/tmp/a b.txt', '/tmp/a b.txt', '', '/tmp/bad\0name']);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ name: 'a b.txt', path: '/tmp/a b.txt', isDir: false });
  });
});
