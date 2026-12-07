import { fireEvent, render, screen } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { QuickViewWindow } from './QuickViewWindow';
import type { QuickViewEntry } from '../lib/quickView';
import type { DirectoryFootprint } from '../lib/files';
import type { PreviewView } from '../lib/preview';

/// Этап 191 (TC 3.2, #331 (в)): отдельное окно быстрого просмотра по `Ctrl+Shift+Q`.
///
/// Форма показа общая с доком, и её проверяет `QuickViewPane.test.tsx`; здесь проверяется
/// только то, чем окно отличается: донорский знак отличия в заголовке, роль диалога, отказ,
/// называющий себя окном, закрытие вместо выключения режима и то, что `Ctrl+Shift+Q` не
/// глотается самим окном — иначе повторная клавиша не смогла бы его закрыть.

const utf8 = new TextEncoder();

const file = (over: Partial<QuickViewEntry> = {}): QuickViewEntry => ({
  name: 'notes.txt',
  path: 'D:\\notes\\notes.txt',
  size: 12,
  isDir: false,
  remote: false,
  ...over,
});

const textView = (content = 'привет\nworld'): PreviewView => ({
  status: 'ready',
  bytes: utf8.encode(content),
  endReached: true,
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);

let created: { url: string; type: string; size: number }[] = [];
let revoked: string[] = [];
let mounted: RenderResult | null = null;

beforeEach(() => {
  created = [];
  revoked = [];
  mounted = null;
  vi.stubGlobal('URL', {
    createObjectURL: (blob: Blob) => {
      const url = `blob:quickwindow/${created.length}`;
      created.push({ url, type: blob.type, size: blob.size });
      return url;
    },
    revokeObjectURL: (url: string) => {
      revoked.push(url);
    },
  });
});

afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
});

function renderWindow(over: Partial<ComponentProps<typeof QuickViewWindow>> = {}) {
  const onClose = vi.fn();
  const onFocusPanel = vi.fn();
  const props: ComponentProps<typeof QuickViewWindow> = {
    side: 'right',
    entry: file(),
    view: textView(),
    footprint: { status: 'idle' },
    onClose,
    onFocusPanel,
  };
  mounted = render(<QuickViewWindow {...props} {...over} />);
  const rerenderProps = (next: Partial<ComponentProps<typeof QuickViewWindow>> = {}) =>
    mounted?.rerender(<QuickViewWindow {...props} {...over} {...next} />);
  return { ...mounted, rerenderProps, onClose, onFocusPanel };
}

const shell = () => screen.getByRole('dialog', { name: 'Быстрый просмотр *' });
const bar = () => document.querySelector('[data-qv-bar]')?.textContent;
const bodyText = () => document.querySelector('[data-qv-text]')?.textContent;
const notice = () => document.querySelector('[data-qv-notice]')?.textContent;
const query = (selector: string) => document.querySelector(selector);

const measured = (over: Partial<Omit<DirectoryFootprint, 'path'>> = {}): DirectoryFootprint => ({
  path: 'D:\\notes\\docs',
  bytes: 4096,
  files: 12,
  dirs: 3,
  scanned: 15,
  incomplete: false,
  cancelled: false,
  error: null,
  ...over,
});

describe('отдельное окно быстрого просмотра (TC 3.2, #331 (в))', () => {
  it('это диалог с донорским знаком отличия в заголовке', () => {
    renderWindow();
    expect(query('[data-quick-view-window]')?.getAttribute('data-quick-view-window')).toBe('right');
    expect(query('[data-qw-title]')?.textContent).toBe('Быстрый просмотр *');
    // Знак отличия держит и доступное имя: у донора он в строке заголовка окна.
    expect(shell().getAttribute('aria-label')).toBe('Быстрый просмотр *');
  });

  it('сторона источника помечена в разметке', () => {
    renderWindow({ side: 'left' });
    expect(query('[data-quick-view-window]')?.getAttribute('data-quick-view-window')).toBe('left');
  });

  it('отказ называет себя окном, а не доком', () => {
    renderWindow({ entry: null });
    expect(bar()).toBe('быстрый просмотр — список пуст');
    expect(notice()).toContain('окно показывает файл из списка панели');
    expect(notice()).not.toContain('док');
    expect(query('[data-qv-size]')).toBeNull();
  });

  it('каталог показывает занятое место, файл — нет', () => {
    const dir = file({ name: 'docs', isDir: true, size: null });
    const { rerenderProps } = renderWindow({
      entry: dir,
      footprint: { status: 'ready', footprint: measured() },
    });
    expect(query('[data-qv-footprint]')?.textContent)
      .toBe('занятое место: 4.00 КиБ, 12 файлов, 3 каталога');
    // Каталог остаётся отказом, даже когда обход дошёл: занятость показана рядом, а не
    // вместо отказа, и тело под директорию не рисуется.
    expect(notice()).toContain('каталог: быстрый просмотр показывает файлы');
    expect(query('[data-qv-text]')).toBeNull();

    rerenderProps({ entry: file(), footprint: { status: 'ready', footprint: measured() } });
    expect(query('[data-qv-footprint]')).toBeNull();
  });

  it('тело и плашка общие с доком: текст показан, размер назван', () => {
    renderWindow({ entry: file({ size: 2048 }) });
    expect(bar()).toBe('notes.txt — текст UTF-8');
    expect(bodyText()).toBe('привет\nworld');
    expect(query('[data-qv-size]')?.textContent).toBe('2.00 КиБ');
  });

  it('картинка берёт адрес из показанных байт, а смена тела снимает старый', () => {
    const { rerenderProps } = renderWindow({
      entry: file({ name: 'shot.png', size: PNG.length }),
      view: { status: 'ready', bytes: PNG, endReached: true },
    });
    expect(bar()).toBe('shot.png — картинка PNG');
    expect(created[0]?.type).toBe('image/png');
    expect(query('[data-qv-image]')?.getAttribute('src')).toBe(created[0]?.url);
    rerenderProps({ view: textView('не картинка') });
    expect(revoked).toEqual([created[0]?.url]);
    expect(bodyText()).toBe('не картинка');
  });

  it('кнопка закрытия названа и зовёт закрытие один раз', () => {
    const { onClose } = renderWindow();
    fireEvent.click(shell().querySelector('button') as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(query('[aria-label="Закрыть отдельное окно быстрого просмотра"]')).toBeTruthy();
  });

  it('окно принимает фокус, но не перехватывает его при открытии', () => {
    renderWindow();
    expect(shell().getAttribute('tabindex')).toBe('0');
    // Пока фокус в списке панели, окно только показывает: оно не просит фокус себе.
    expect(document.activeElement).not.toBe(shell());
  });

  it('Esc и Ctrl+Q в окне закрывают окно, Tab возвращает фокус панели', () => {
    const { onClose, onFocusPanel } = renderWindow();
    expect(fireEvent.keyDown(shell(), { key: 'Escape' })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(shell(), { key: 'q', ctrlKey: true })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(fireEvent.keyDown(shell(), { key: 'Tab' })).toBe(false);
    expect(onFocusPanel).toHaveBeenCalledTimes(1);
    // Возврат фокуса не закрывает окно: у дока та же семантика.
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('Ctrl+Shift+Q не глотается окном: клавиша доходит до переключателя режима', () => {
    const { onClose, onFocusPanel } = renderWindow();
    expect(fireEvent.keyDown(shell(), { key: 'q', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(onFocusPanel).not.toHaveBeenCalled();
  });

  it('стрелки и страницы листают тело окна сами, без вызова наружу', () => {
    const { onClose, onFocusPanel } = renderWindow();
    const box = query('[data-qv-body]') as HTMLElement;
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 400 });

    expect(fireEvent.keyDown(shell(), { key: 'ArrowDown' })).toBe(false);
    expect(box.scrollTop).toBe(24);
    expect(fireEvent.keyDown(shell(), { key: 'PageDown' })).toBe(false);
    expect(box.scrollTop).toBe(424);
    expect(fireEvent.keyDown(shell(), { key: 'F3' })).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(onFocusPanel).not.toHaveBeenCalled();
  });

  it('подвал окна называет его клавишу и независимость от дока', () => {
    renderWindow();
    const hint = query('[data-qw-hint]')?.textContent ?? '';
    expect(hint).toContain('Ctrl+Shift+Q');
    expect(hint).toContain('окно следует за курсором');
    expect(hint).toContain('Esc — закрытие');
    expect(hint).toContain('Tab — фокус панели');
  });
});
