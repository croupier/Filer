import { baseName } from './format';
import type { FileEntry, PanelSide } from '../types';

export function panelSideAtPoint(x: number, y: number): PanelSide | null {
  const element = document.elementFromPoint(x, y);
  const side = element?.closest<HTMLElement>('[data-file-panel]')?.dataset.filePanel;
  return side === 'left' || side === 'right' ? side : null;
}

// Реальный тип объекта определяет backend-preflight; здесь нужны только путь и имя
// для подтверждения, чтобы не скачивать метаданные всего выделения заранее.
export function entriesFromDroppedPaths(paths: string[]): FileEntry[] {
  return [...new Set(paths.filter((path) => path.length > 0 && !path.includes('\0')))]
    .map((path) => ({
      name: baseName(path),
      path,
      isDir: false,
      size: null,
      modified: null,
      readOnly: false,
      hidden: false,
      extension: null,
      unavailable: false,
    }));
}
