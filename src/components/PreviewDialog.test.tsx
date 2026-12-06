import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { PreviewDialog } from './PreviewDialog';

const utf8 = new TextEncoder();

function renderDialog(over: Partial<ComponentProps<typeof PreviewDialog>> = {}) {
  const onClose = vi.fn();
  const onNext = vi.fn();
  const onPrev = vi.fn();
  const onReload = vi.fn();
  const props: ComponentProps<typeof PreviewDialog> = {
    entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 12 },
    index: 1,
    total: 3,
    view: { status: 'ready', bytes: utf8.encode('привет\nworld') },
    onNext,
    onPrev,
    onReload,
    onClose,
  };
  const result = render(<PreviewDialog {...props} {...over} />);
  return { ...result, onClose, onNext, onPrev, onReload };
}

const shell = () => screen.getByRole('dialog', { name: 'Просмотр notes.txt' });
const status = () => shell().getAttribute('data-preview-status');
const text = () => document.querySelector('[data-preview-text]')?.textContent;
const encoding = () => document.querySelector('[data-preview-encoding]')?.textContent;
const position = () => document.querySelector('[data-preview-position]')?.textContent;

describe('окно «Просмотр» (TC 3.1, шаги 2–3)', () => {
  it('показывает имя, путь и размер строки и берёт фокус на себя', () => {
    renderDialog();
    expect(shell().textContent).toContain('notes.txt');
    expect(document.querySelector('[data-preview-path]')?.textContent).toBe('D:\\notes\\notes.txt');
    expect(document.querySelector('[data-preview-size]')?.textContent).toBe('12 Б');
    expect(document.activeElement).toBe(shell());
    expect(status()).toBe('ready');
  });

  it('отдаёт текст как есть, с переносом строк', () => {
    renderDialog({ view: { status: 'ready', bytes: utf8.encode('первая\nвторая\n') } });
    expect(text()).toBe('первая\nвторая\n');
  });

  it('называет определённую автокодером кодировку и помечает автовыбор', () => {
    renderDialog();
    expect(encoding()).toBe('кодировка: UTF-8 · авто');
  });

  it('однобайтовую страницу показывает её же именем, а не перебивает UTF-8', () => {
    // «ПРИВЕТ» в CP1251: байты не читаются как UTF-8, поэтому побеждает страница по умолчанию.
    renderDialog({ view: { status: 'ready', bytes: new Uint8Array([0xcf, 0xd0, 0xc8, 0xc2, 0xc5, 0xd2]) } });
    expect(text()).toBe('ПРИВЕТ');
    expect(encoding()).toBe('кодировка: ANSI (1251) · авто');
  });

  it('UTF-16 с BOM разбирается без признака двоичного тела', () => {
    // «aр» в UTF-16 LE: байты содержат ноль, и без BOM файл выглядел бы двоичным.
    const bom = new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x40, 0x04]);
    renderDialog({ view: { status: 'ready', bytes: bom } });
    expect(text()).toBe('aр');
    expect(encoding()).toBe('кодировка: UTF-16 LE · авто');
    expect(document.querySelector('[data-preview-binary]')).toBeNull();
  });

  it('пустой файл называется пустым, а не двоичным', () => {
    renderDialog({ view: { status: 'ready', bytes: new Uint8Array(0) } });
    expect(screen.getByText('Файл пуст.')).toBeTruthy();
    expect(document.querySelector('[data-preview-binary]')).toBeNull();
    expect(document.querySelector('[data-preview-text]')).toBeNull();
  });

  it('двоичное тело называется двоичным и говорит объём прочитанного', () => {
    renderDialog({ view: { status: 'ready', bytes: new Uint8Array([0x4d, 0x5a, 0x00, 0x01]) } });
    expect(document.querySelector('[data-preview-binary]')?.textContent).toBe(
      'Двоичный файл: текст не показываем, 4 Б прочитано.',
    );
    expect(document.querySelector('[data-preview-text]')).toBeNull();
  });

  it('префикс длинного файла сопровождается плашкой усечения', () => {
    renderDialog({
      entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 5000 },
      view: { status: 'ready', bytes: utf8.encode('abc') },
    });
    expect(document.querySelector('[data-preview-truncated]')?.textContent).toBe(
      'показаны первые 3 Б из 4.88 КиБ',
    );
  });

  it('целый файл плашки усечения не получает', () => {
    renderDialog();
    expect(document.querySelector('[data-preview-truncated]')).toBeNull();
  });

  it('обрезок символа на границе префикса виден отдельной плашкой', () => {
    const full = utf8.encode('окно');
    renderDialog({ view: { status: 'ready', bytes: full.slice(0, full.length - 1) } });
    expect(text()).toBe('окн');
    expect(document.querySelector('[data-preview-tailcut]')?.textContent).toBe('обрезок символа в конце снят');
  });

  it('загрузка показывает ожидание и не рисует текст', () => {
    renderDialog({ view: { status: 'loading' } });
    expect(status()).toBe('loading');
    expect(screen.getByText('Читаю файл…')).toBeTruthy();
    expect(document.querySelector('[data-preview-text]')).toBeNull();
    expect(encoding()).toBeUndefined();
  });

  it('ошибка чтения показана в окне своим текстом', () => {
    renderDialog({ view: { status: 'error', message: 'В демо-режиме просмотр объекта недоступен' } });
    expect(status()).toBe('error');
    expect(document.querySelector('[data-preview-error]')?.textContent).toBe(
      'В демо-режиме просмотр объекта недоступен',
    );
    // Отказ не имеет права выглядеть вечной загрузкой: «Читаю файл…» под плашкой
    // означает, что пользователь ждёт результат, которого не будет.
    expect(screen.queryByText('Читаю файл…')).toBeNull();
  });

  it('закрытие — Esc, q и Q; с Ctrl клавиша остаётся своей', () => {
    const { onClose } = renderDialog();
    fireEvent.keyDown(shell(), { key: 'q' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(shell(), { key: 'Q', shiftKey: true });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(shell(), { key: 'q', ctrlKey: true });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(shell(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('стрелки и буквы панель под окном не получают', () => {
    let leaked = 0;
    render(
      <div onKeyDown={() => { leaked += 1; }}>
        <PreviewDialog
          entry={{ name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 12 }}
          index={0}
          total={2}
          view={{ status: 'ready', bytes: utf8.encode('текст') }}
          onNext={vi.fn()}
          onPrev={vi.fn()}
          onReload={vi.fn()}
          onClose={vi.fn()}
        />
      </div>,
    );
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'Insert' });
    fireEvent.keyDown(shell(), { key: 'Enter' });
    expect(leaked).toBe(0);
  });

  it('плашка положения считает от единицы и прячется при одном файле', () => {
    const first = renderDialog();
    expect(position()).toBe('файл 2 из 3');
    first.unmount();
    renderDialog({ index: 0, total: 1 });
    expect(position()).toBeUndefined();
  });

  it('n и p идут по списку, с Ctrl и Alt остаются своими клавишами', () => {
    const { onNext, onPrev } = renderDialog();
    fireEvent.keyDown(shell(), { key: 'n' });
    expect(onNext).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(shell(), { key: 'P', shiftKey: true });
    expect(onPrev).toHaveBeenCalledTimes(1);
    // Alt+буква — чужая связка (у панели Alt+стрелки заняты историей каталогов),
    // `Ctrl+n` — своя клавиша панели; окно не имеет права их подменять.
    fireEvent.keyDown(shell(), { key: 'n', ctrlKey: true });
    fireEvent.keyDown(shell(), { key: 'n', altKey: true });
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrev).toHaveBeenCalledTimes(1);
  });

  it('Alt+← и Alt+→ дают прежний и следующий файл', () => {
    const { onNext, onPrev } = renderDialog();
    fireEvent.keyDown(shell(), { key: 'ArrowRight', altKey: true });
    expect(onNext).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(shell(), { key: 'ArrowLeft', altKey: true });
    expect(onPrev).toHaveBeenCalledTimes(1);
    // Голые стрелки — движение по списку панели: окно их не перехватывает.
    fireEvent.keyDown(shell(), { key: 'ArrowRight' });
    expect(onNext).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(shell(), { key: 'ArrowLeft' });
    expect(onPrev).toHaveBeenCalledTimes(1);
  });

  it('F2 перечитывает файл вместо переименования панели', () => {
    const { onReload } = renderDialog();
    fireEvent.keyDown(shell(), { key: 'F2' });
    expect(onReload).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(shell(), { key: 'F2', ctrlKey: true });
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('кнопки шага в шапке работают и выключаются при одном файле', () => {
    const first = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Следующий файл' }));
    expect(first.onNext).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Прежний файл' }));
    expect(first.onPrev).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Перечитать файл' }));
    expect(first.onReload).toHaveBeenCalledTimes(1);
    first.unmount();
    renderDialog({ total: 1 });
    expect((screen.getByRole('button', { name: 'Следующий файл' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Прежний файл' }) as HTMLButtonElement).disabled).toBe(true);
    // Перечитка доступна и когда идти некуда: файл на диске мог измениться.
    expect((screen.getByRole('button', { name: 'Перечитать файл' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('крестик и клик по подложке закрывают окно, клик внутри — нет', () => {
    const { onClose } = renderDialog();
    fireEvent.pointerDown(shell());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть просмотр' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(document.querySelector('.fixed.inset-0') as Element);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('подсказка обещает перебор и перечитку и не обещает кодировку с hex', () => {
    renderDialog();
    const hint = Array.from(document.querySelectorAll('p')).find((node) => node.textContent?.startsWith('Esc или q'));
    expect(hint?.textContent).toBe(
      'Esc или q — закрыть окно · n и p или Alt+←/→ — соседние файлы списка · F2 — перечитать.'
        + ' Выбор кодировки, догрузка при прокрутке, hex и картинки — следующие шаги просмотрщика (#253).',
    );
  });
});
