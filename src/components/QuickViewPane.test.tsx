import { fireEvent, render, screen } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { QuickViewPane } from './QuickViewPane';
import {
  MAX_QUICK_VIEW_PX,
  MIN_QUICK_VIEW_PX,
  QUICK_VIEW_FIRST_DRAG_PX,
} from '../lib/quickView';
import type { QuickViewEntry } from '../lib/quickView';
import type { DirectoryFootprint } from '../lib/files';
import type { PreviewView } from '../lib/preview';

/// Этап 174 (TC 3.2, #331 шаг 1): док быстрого просмотра.
///
/// Решения «что показать» и «почему отказ» проверяет `quickView.test.ts`; здесь проверяется
/// то, чего чистый слой не видит: что док остаётся областью, а не окном, не забирает клавиши
/// у списка, берёт адрес объекта из показанных байт, снимает его при смене тела и зовёт
/// выключение кнопкой с доступным именем.

const utf8 = new TextEncoder();

const file = (over: Partial<QuickViewEntry> = {}): QuickViewEntry => ({
  name: 'notes.txt',
  path: 'D:\\notes\\notes.txt',
  size: 12,
  isDir: false,
  remote: false,
  ...over,
});

// Флаги только готового тела: `Partial<PreviewView>` размывает бы `status` в union из трёх
// состояний, и конструктор не сходился бы с возвращаемым типом.
type ReadyView = Extract<PreviewView, { status: 'ready' }>;
const textView = (
  content = 'привет\nworld',
  over: Omit<ReadyView, 'status' | 'bytes'> = {},
): PreviewView => ({
  status: 'ready',
  bytes: utf8.encode(content),
  ...over,
});

const body = (bytes: Uint8Array): PreviewView => ({ status: 'ready', bytes, endReached: true });

// Растр и медиа: в jsdom нет ни `URL.createObjectURL`, ни декодеров, поэтому адрес
// подставляется, а тип читается из `Blob` — именно тип решает, нарисует ли `<img>` картинку.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x21, 0x00, 0x00]);
const MP4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

let created: { url: string; type: string; size: number }[] = [];
let revoked: string[] = [];
let mounted: RenderResult | null = null;

beforeEach(() => {
  created = [];
  revoked = [];
  mounted = null;
  vi.stubGlobal('URL', {
    createObjectURL: (blob: Blob) => {
      const url = `blob:quickview/${created.length}`;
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

function renderPane(over: Partial<ComponentProps<typeof QuickViewPane>> = {}) {
  const onClose = vi.fn();
  const onDockKey = vi.fn();
  // Живая ширина (TC 3.2, #331 (г)): док отдаёт число владельцу раскладки, и кейсы ниже
  // считают, на каких движениях оно уходит наружу.
  const onWidth = vi.fn();
  const props: ComponentProps<typeof QuickViewPane> = {
    side: 'right',
    // Док справа от источника: грань между ним и списком — левая (`quickViewDragEdge`).
    edge: 'left',
    width: null,
    entry: file(),
    view: textView(),
    // Занятость каталога док спрашивает отдельно (шаг #331 (а)): по умолчанию её нет,
    // и кейсы ниже подставляют то состояние, которое проверяют.
    footprint: { status: 'idle' },
    onClose,
    // Клавиши, которые док не исполняет сам (шаг #331 (б)): вызов observable — проверки
    // считают, какие из них док отдаёт наружу, а какие держит при себе.
    onDockKey,
    onWidth,
  };
  mounted = render(<QuickViewPane {...props} {...over} />);
  const rerenderProps = (next: Partial<ComponentProps<typeof QuickViewPane>> = {}) =>
    mounted?.rerender(<QuickViewPane {...props} {...over} {...next} />);
  return { ...mounted, rerenderProps, onClose, onDockKey, onWidth };
}

const shell = () => screen.getByRole('region', { name: 'Быстрый просмотр, панель правая' });
const bar = () => document.querySelector('[data-qv-bar]')?.textContent;
const bodyText = () => document.querySelector('[data-qv-text]')?.textContent;
const notice = () => document.querySelector('[data-qv-notice]')?.textContent;
const query = (selector: string) => document.querySelector(selector);

// Ответ команды замера каталога (шаг #331 (а)) конструктором, а не литералом в каждом
// кейсе: поле `scanned` в строку дока не входит вовсе, и его отсутствие в тесте не
// должно означать, что его нет в ответе.
const measured = (
  over: Partial<Omit<DirectoryFootprint, 'path'>> = {},
): DirectoryFootprint => ({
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

describe('док быстрого просмотра (TC 3.2, шаг 1)', () => {
  it('это область, а не окно: список остаётся владельцем клавиш, пока фокус не в доке', () => {
    renderPane();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(shell().getAttribute('data-quick-view-dock')).toBe('right');
  });

  it('сторона дока отличается в разметке и в доступном имени', () => {
    renderPane({ side: 'left' });
    expect(screen.getByRole('region', { name: 'Быстрый просмотр, панель левая' })
      .getAttribute('data-quick-view-dock')).toBe('left');
  });

  it('сеточная ячейка из разметки приложения попадает на оболочку дока', () => {
    const { rerenderProps } = renderPane({ className: 'row-start-1 col-start-3' });
    expect(shell().className).toContain('row-start-1 col-start-3');
    // Свои классы оболочки при этом остаются: док обязан и стоять в ячейке, и быть панелью.
    expect(shell().className).toContain('flex-col');
    rerenderProps({ className: undefined });
    expect(shell().className).not.toContain('col-start');
  });

  it('текст показывается телом, а плашка имени называет разбор', () => {
    renderPane();
    expect(bar()).toBe('notes.txt — текст UTF-8');
    expect(bodyText()).toBe('привет\nworld');
    expect(notice()).toBeUndefined();
    expect(query('[data-qv-truncated]')).toBeNull();
  });

  it('размер берётся из строки панели и называется числом', () => {
    renderPane({ entry: file({ size: 2048 }) });
    expect(query('[data-qv-size]')?.textContent).toBe('2.00 КиБ');
  });

  it('отсутствующий размер назван, а не оставлен прочерком', () => {
    renderPane({ entry: file({ size: null }) });
    expect(query('[data-qv-size]')?.textContent).toBe('размер неизвестен');
  });

  it('пустой список назван в плашке, а не схлопнут в пустой заголовок', () => {
    renderPane({ entry: null });
    expect(bar()).toBe('быстрый просмотр — список пуст');
    expect(notice()).toContain('под курсором нет строки');
    // Шаг #331 (в): отказ называет поверхность. Док обязан говорить о себе, а не об окне.
    expect(notice()).toContain('док показывает файл из списка панели');
    expect(query('[data-qv-size]')).toBeNull();
    expect(query('[data-qv-text]')).toBeNull();
  });

  it('каталог остаётся отказом даже с готовым телом', () => {
    renderPane({ entry: file({ name: 'docs', isDir: true }), view: textView('тело каталога?') });
    expect(bar()).toContain('docs');
    expect(notice()).toContain('каталог');
    expect(query('[data-qv-text]')).toBeNull();
    // Обход не запущен (`idle`), и строки о занятом месте в доке быть не должно.
    expect(query('[data-qv-footprint]')).toBeNull();
  });

  /// Шаг #331 (а) (Этап 186): донор показывает занятое место, когда курсор на папке.
  it('каталог показывает занятое место, файл — нет', () => {
    const dir = file({ name: 'docs', isDir: true, size: null });
    const { rerenderProps } = renderPane({
      entry: dir,
      footprint: { status: 'ready', footprint: measured() },
    });
    expect(query('[data-qv-footprint]')?.textContent)
      .toBe('занятое место: 4.00 КиБ, 12 файлов, 3 каталога');

    // Тот же ответ под файлом показать нельзя: у файла есть размер строки панели,
    // и вторая цифра означала бы другой объект.
    rerenderProps({ entry: file(), footprint: { status: 'ready', footprint: measured() } });
    expect(query('[data-qv-footprint]')).toBeNull();
  });

  it('недошедший обход назван нижней границей, а не точным числом', () => {
    renderPane({
      entry: file({ name: 'docs', isDir: true, size: null }),
      footprint: { status: 'ready', footprint: measured({ incomplete: true }) },
    });
    expect(query('[data-qv-footprint]')?.textContent)
      .toBe('занятое место: не менее 4.00 КиБ, 12 файлов, 3 каталога');
  });

  it('ожидание обхода и его отказ названы строкой, а не пустотой', () => {
    const dir = file({ name: 'docs', isDir: true, size: null });
    const { rerenderProps } = renderPane({ entry: dir, footprint: { status: 'loading' } });
    expect(query('[data-qv-footprint]')?.textContent).toBe('занятое место: считаю…');

    rerenderProps({ footprint: { status: 'failed', message: 'В демо-режиме занятое место каталога не измеряется' } });
    expect(query('[data-qv-footprint]')?.textContent)
      .toBe('занятое место неизвестно: В демо-режиме занятое место каталога не измеряется');

    // Команда вернула причину на своей стороне: она обязана дойти до пользователя.
    rerenderProps({ footprint: { status: 'ready', footprint: measured({ error: 'отказ доступа' }) } });
    expect(query('[data-qv-footprint]')?.textContent).toBe('занятое место неизвестно: отказ доступа');
  });

  it('удалённый файл назван нереализованным, а не пустым', () => {
    renderPane({ entry: file({ name: 'song.mp3', remote: true }), view: { status: 'loading' } });
    expect(notice()).toContain('удалённый файл');
    expect(notice()).toContain('не реализован');
  });

  it('чтение названо состоянием, а не пустотой', () => {
    renderPane({ view: { status: 'loading' } });
    expect(notice()).toBe('читаю файл…');
    expect(bar()).toBe('notes.txt — читаю файл');
  });

  it('ошибка чтения названа причиной из команды', () => {
    renderPane({ view: { status: 'error', message: 'нет доступа' } });
    expect(notice()).toBe('не прочитать: нет доступа');
  });

  it('двоичное тело отправляет за побайтовым показом в окно F3', () => {
    renderPane({
      entry: file({ size: 8 }),
      view: body(new Uint8Array([0, 1, 0, 2, 0, 3, 0, 4])),
    });
    expect(query('[data-qv-text]')).toBeNull();
    expect(notice()).toContain('двоичное тело');
    expect(notice()).toContain('Ctrl+H');
  });

  it('пустой файл назван пустым, а не текстом нулевой длины', () => {
    renderPane({ entry: file({ size: 0 }), view: body(new Uint8Array([])) });
    expect(query('[data-qv-empty]')?.textContent).toBe('файл пуст');
    expect(bar()).toBe('notes.txt — пустой файл');
  });

  it('усечённый текст назван плашкой, а не показан целым', () => {
    renderPane({
      entry: file({ size: 4096 }),
      view: { status: 'ready', bytes: utf8.encode('длинное тело'), endReached: false },
    });
    expect(bodyText()).toBe('длинное тело');
    expect(query('[data-qv-truncated]')?.textContent).toContain('показаны первые');
  });

  it('картинка берёт адрес из показанных байт и называет формат', () => {
    renderPane({ entry: file({ name: 'shot.png', size: PNG.length }), view: body(PNG) });
    expect(bar()).toBe('shot.png — картинка PNG');
    expect(created).toHaveLength(1);
    expect(created[0]?.type).toBe('image/png');
    expect(created[0]?.size).toBe(PNG.length);
    expect(query('[data-qv-image]')?.getAttribute('src')).toBe(created[0]?.url);
    expect(query('[data-qv-image]')?.getAttribute('alt')).toBe('shot.png');
  });

  it('картинка больше потолка чтения остаётся отказом без адреса', () => {
    renderPane({
      entry: file({ name: 'shot.png', size: PNG.length + 5_000_000 }),
      view: { status: 'ready', bytes: PNG, endReached: false },
    });
    expect(created).toHaveLength(0);
    expect(query('[data-qv-image]')).toBeNull();
    expect(notice()).toContain('не влез');
  });

  it('аудио получает плеер со своими органами управления', () => {
    renderPane({ entry: file({ name: 'voice.mp3', size: MP3.length }), view: body(MP3) });
    expect(bar()).toBe('voice.mp3 — аудио MP3');
    expect(query('[data-qv-media] audio[controls]')).toBeTruthy();
    expect(created[0]?.type).toBe('audio/mpeg');
  });

  it('видео получает видеоэлемент', () => {
    renderPane({ entry: file({ name: 'clip.mp4', size: MP4.length }), view: body(MP4) });
    expect(query('[data-qv-media] video[controls]')).toBeTruthy();
  });

  it('смена тела с картинки на текст снимает старый адрес объекта', () => {
    const { rerenderProps } = renderPane({
      entry: file({ name: 'shot.png', size: PNG.length }),
      view: body(PNG),
    });
    expect(revoked).toHaveLength(0);
    rerenderProps({ view: textView('не картинка') });
    expect(revoked).toEqual([created[0]?.url]);
    expect(query('[data-qv-image]')).toBeNull();
    expect(bodyText()).toBe('не картинка');
  });

  it('кнопка выключения названа и зовёт закрытие один раз', () => {
    const { onClose } = renderPane();
    fireEvent.click(screen.getByRole('button', { name: 'Выключить быстрый просмотр' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('подвал называет клавишу выключения и остающуюся у списка навигацию', () => {
    renderPane();
    const hint = query('[data-qv-hint]')?.textContent ?? '';
    expect(hint).toContain('Ctrl+Q');
    expect(hint).toContain('док следует за курсором');
    // Шаг #331 (б): подписи у собственных клавиш дока — без них пользователь не узнает,
    // что фокус перешёл в док и что листать тело можно не мышью.
    expect(hint).toContain('Tab — войти в док');
    expect(hint).toContain('PgUp/PgDn');
    expect(hint).toContain('Esc и Tab — выход');
    // Шаг #331 (б) (Этап 194): собственные клавиши Lister названы в том же подвале.
    expect(hint).toContain('+/- и Ctrl+0 — масштаб');
    expect(hint).toContain('цифры — кодировка');
    expect(hint).toContain('n и p — соседние файлы');
    expect(hint).toContain('F2 — перечитать');
  });

  /// Шаг #331 (б) (Этап 187): собственные клавиши дока, пока фокус в нём.
  it('оболочка дока принимает фокус', () => {
    renderPane();
    expect(shell().getAttribute('tabindex')).toBe('0');
    shell().focus();
    expect(document.activeElement).toBe(shell());
  });

  it('Esc и Ctrl+Q в доке отдаются наружу как выключение, прочие клавиши — нет', () => {
    const { onDockKey } = renderPane();

    expect(fireEvent.keyDown(shell(), { key: 'Escape' })).toBe(false);
    expect(onDockKey).toHaveBeenLastCalledWith('deactivate');
    expect(fireEvent.keyDown(shell(), { key: 'q', ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(shell(), { key: 'Q', metaKey: true })).toBe(false);
    expect(onDockKey).toHaveBeenCalledTimes(3);

    // Голый `Ctrl+S` и `F3` принадлежат другим владельцам: док их не глотает.
    expect(fireEvent.keyDown(shell(), { key: 's', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(shell(), { key: 'F3' })).toBe(true);
    expect(onDockKey).toHaveBeenCalledTimes(3);
    // Шаг #331 (в): `Ctrl+Shift+Q` — отдельное окно. Док обязан пропустить клавишу, иначе
    // фокус в доке сделал бы её недоступной.
    expect(fireEvent.keyDown(shell(), { key: 'q', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(onDockKey).toHaveBeenCalledTimes(3);
  });

  it('Tab в доке возвращает фокус наружу, а не выходит из режима', () => {
    const { onDockKey } = renderPane();
    expect(fireEvent.keyDown(shell(), { key: 'Tab' })).toBe(false);
    expect(onDockKey).toHaveBeenCalledWith('return');
    expect(onDockKey).not.toHaveBeenCalledWith('deactivate');
  });

  it('стрелки и страницы листают тело дока сами, без вызова наружу', () => {
    const { onDockKey } = renderPane();
    const box = query('[data-qv-body]') as HTMLElement;
    // jsdom не считает геометрию прокрутки, поэтому размеры подставляются: слой
    // `quickViewScrollTop` получает именно их.
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 400 });

    const steps: [string, number][] = [
      ['ArrowDown', 24], ['ArrowDown', 48], ['PageDown', 448], ['End', 1600],
      ['ArrowUp', 1576], ['PageUp', 1176], ['Home', 0], [' ', 400],
    ];
    for (const [key, next] of steps) {
      expect(fireEvent.keyDown(shell(), { key })).toBe(false);
      expect(box.scrollTop).toBe(next);
    }
    expect(onDockKey).not.toHaveBeenCalled();
  });

  it('модифицированные стрелки остаются панели: док их не прокручивает', () => {
    const { onDockKey } = renderPane();
    const box = query('[data-qv-body]') as HTMLElement;
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 400 });

    expect(fireEvent.keyDown(shell(), { key: 'ArrowDown', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(shell(), { key: 'PageDown', shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(shell(), { key: 'Tab', altKey: true })).toBe(true);
    expect(box.scrollTop).toBe(0);
    expect(onDockKey).not.toHaveBeenCalled();
  });

  /// Растр масштабируется тем же процентом, что и текст (донор: «Zoom in/out: ... or the
  /// keyboard's plus and minus»). Без этой проверки мутант «стиль картинки не зависит от
  /// масштаба» выживал: остальные кейсы смотрят только на кегль текста.
  it('растр множит тот же процент: стиль картинки держит размер от масштаба', () => {
    renderPane({ entry: file({ name: 'shot.png', size: PNG.length }), view: body(PNG) });
    const img = query('[data-qv-image]') as HTMLImageElement;
    // jsdom не декодирует растр: натуральный размер задаётся руками, как браузер делает
    // это до `onLoad`. Без него картинка остаётся `maxWidth: 100 %`, и сверять нечего.
    Object.defineProperty(img, 'naturalWidth', { value: 40, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 20, configurable: true });
    fireEvent.load(img);
    expect(img.style.width).toBe('40px');
    expect(img.style.height).toBe('20px');
    expect(query('[data-qv-zoom]')).toBeNull();

    expect(fireEvent.keyDown(shell(), { key: '+' })).toBe(false);
    expect(img.style.width).toBe('60px');
    expect(img.style.height).toBe('30px');
    expect(query('[data-qv-zoom]')?.textContent).toBe('масштаб 150 %');

    // Шаг вниз из 150 % встаёт на 100 %, а не на 75 %: лестница масштаба дискретна
    // (`ZOOM_STEPS`), поэтому до уменьшения картинки нужен второй жест (замер серии 194).
    expect(fireEvent.keyDown(shell(), { key: '-' })).toBe(false);
    expect(img.style.width).toBe('40px');
    expect(img.style.height).toBe('20px');
    expect(query('[data-qv-zoom]')).toBeNull();

    expect(fireEvent.keyDown(shell(), { key: 'Subtract' })).toBe(false);
    expect(img.style.width).toBe('30px');
    expect(img.style.height).toBe('15px');
    expect(query('[data-qv-zoom]')?.textContent).toBe('масштаб 75 %');
  });

  /// Этап 194 (#331 (б)): док — окно Lister, и его клавиши читают тело, а не просятся наружу.
  /// Кегль сверяется через объект `style`: jsdom разбирает инлайн-стиль в свойства, а
  /// `getAttribute('style')` отдаёт строку React и не подтверждает, что число применено.
  it('плюс и минус множат кегль текста, плашка называет процент', () => {
    const { onDockKey } = renderPane();
    const text = () => query('[data-qv-text]') as HTMLElement;
    expect(text().style.fontSize).toBe('11px');
    expect(text().style.lineHeight).toBe('16px');
    expect(query('[data-qv-zoom]')).toBeNull();

    // 100 % → 150 %: 11 px × 1.5 = 16.5 → 17 px, межстрочный держит пропорцию 16/11.
    expect(fireEvent.keyDown(shell(), { key: '+' })).toBe(false);
    expect(text().style.fontSize).toBe('17px');
    expect(text().style.lineHeight).toBe('25px');
    expect(query('[data-qv-zoom]')?.textContent).toBe('масштаб 150 %');

    expect(fireEvent.keyDown(shell(), { key: '-' })).toBe(false);
    expect(text().style.fontSize).toBe('11px');
    expect(query('[data-qv-zoom]')).toBeNull();

    // 75 % дали бы 8.25 px — кегль упирается в нижнюю границу слоя, а процент остаётся
    // настоящим: плашка обязана показывать именно шаг лестницы, а не то, что нарисовалось.
    expect(fireEvent.keyDown(shell(), { key: 'Subtract' })).toBe(false);
    expect(text().style.fontSize).toBe('9px');
    expect(query('[data-qv-zoom]')?.textContent).toBe('масштаб 75 %');

    expect(fireEvent.keyDown(shell(), { key: '0', ctrlKey: true })).toBe(false);
    expect(text().style.fontSize).toBe('11px');
    expect(query('[data-qv-zoom]')).toBeNull();
    // Зум — дело самого дока: наружу уходят только чужие клавиши.
    expect(onDockKey).not.toHaveBeenCalled();
  });

  it('цифра меняет разбор тела, 0 возвращает автоопределение', () => {
    // Байты «привет» в KOI8-R: автоопределение отдаёт их windows-1251, цифра `3` — KOI8-R.
    const koi8 = new Uint8Array([0xd0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4]);
    const { onDockKey } = renderPane({
      // Один показ на проверку: второй `renderPane` дал бы вторую панель в том же `document`,
      // и `getByRole` нашёл бы два региона вместо одного (замер серии 194, фильтр p_digit).
      entry: file({ size: koi8.length }),
      view: { status: 'ready', bytes: koi8, endReached: true },
    });
    expect(bodyText()).not.toBe('привет');
    expect(query('[data-qv-mode]')).toBeNull();

    expect(fireEvent.keyDown(shell(), { key: '3' })).toBe(false);
    expect(bodyText()).toBe('привет');
    expect(query('[data-qv-mode]')?.textContent).toBe('кодировка KOI8-R');
    expect(bar()).toContain('KOI8-R');

    expect(fireEvent.keyDown(shell(), { key: '0' })).toBe(false);
    expect(bodyText()).not.toBe('привет');
    expect(query('[data-qv-mode]')).toBeNull();
    expect(onDockKey).not.toHaveBeenCalled();
  });

  it('страница переживает шаг курсора, масштаб — нет', () => {
    const koi8 = new Uint8Array([0xd0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4]);
    const props = {
      entry: file({ size: koi8.length }),
      view: { status: 'ready' as const, bytes: koi8, endReached: true },
    };
    const { rerenderProps } = renderPane(props);
    expect(fireEvent.keyDown(shell(), { key: '+' })).toBe(false);
    expect(fireEvent.keyDown(shell(), { key: '3' })).toBe(false);
    expect(query('[data-qv-zoom]')).not.toBeNull();

    // Шаг по списку: новый объект читается заново, и масштаб первой картинки не обязан
    // доезжать до второй, а выбранная страница остаётся — пользователь выбрал её для
    // чтения подряд.
    rerenderProps({ entry: file({ name: 'other.txt', path: 'D:\\notes\\other.txt', size: koi8.length }) });
    expect(query('[data-qv-zoom]')).toBeNull();
    expect(query('[data-qv-mode]')?.textContent).toBe('кодировка KOI8-R');
    expect(bodyText()).toBe('привет');
  });

  it('колесо с Ctrl масштабит, голое колесо остаётся прокруткой тела', () => {
    const { onDockKey } = renderPane();
    // Возвращаемое значение события не смотрят: React регистрирует `wheel` пассивным
    // слушателем, и `preventDefault` внутри него пустой и в браузере, и в jsdom. Видимое
    // состояние — единственный наблюдаемый признак жеста (замер серии 194, кейс b11).
    fireEvent.wheel(shell(), { deltaY: -120, ctrlKey: true });
    expect(query('[data-qv-zoom]')?.textContent).toBe('масштаб 150 %');
    expect((query('[data-qv-text]') as HTMLElement).style.fontSize).toBe('17px');

    // Голым колесом док листают: перехват каждого события лишил бы поверхность
    // единственного мышиного способа прокрутить текст. Признак — неизменный процент.
    fireEvent.wheel(shell(), { deltaY: 120 });
    expect(query('[data-qv-zoom]')?.textContent).toBe('масштаб 150 %');
    // `Shift+колесо` у донора — горизонтальная прокрутка, поэтому и оно остаётся прокруткой.
    fireEvent.wheel(shell(), { deltaY: -120, ctrlKey: true, shiftKey: true });
    expect(query('[data-qv-zoom]')?.textContent).toBe('масштаб 150 %');
    expect(onDockKey).not.toHaveBeenCalled();
  });

  it('n, p и F2 уходят владельцу, голая q выключает режим', () => {
    const { onDockKey } = renderPane();
    expect(fireEvent.keyDown(shell(), { key: 'n' })).toBe(false);
    expect(onDockKey).toHaveBeenLastCalledWith('next');
    expect(fireEvent.keyDown(shell(), { key: 'p' })).toBe(false);
    expect(onDockKey).toHaveBeenLastCalledWith('prev');
    expect(fireEvent.keyDown(shell(), { key: 'F2' })).toBe(false);
    expect(onDockKey).toHaveBeenLastCalledWith('reload');
    expect(fireEvent.keyDown(shell(), { key: 'q' })).toBe(false);
    expect(onDockKey).toHaveBeenLastCalledWith('deactivate');
    expect(onDockKey).toHaveBeenCalledTimes(4);
  });

  it('обработанная клавиша дока не уходит наружу: слушатель окна её не видит', () => {
    // Приложение слушает `keydown` на `window`: там `F2` — переименование, а стрелки —
    // история команд. `false` из `fireEvent` доказывает только `preventDefault`, который док
    // ставит и на тех клавишах, что исполняет сам, поэтому здесь смотрят на распространение
    // (TC 3.2, #331 (б), мутант b06).
    const seen: string[] = [];
    const spy = (event: KeyboardEvent) => {
      seen.push(event.key);
    };
    const { onDockKey } = renderPane();
    window.addEventListener('keydown', spy);
    try {
      fireEvent.keyDown(shell(), { key: 'ArrowDown' });
      fireEvent.keyDown(shell(), { key: 'n' });
      fireEvent.keyDown(shell(), { key: 'F2' });
      fireEvent.keyDown(shell(), { key: '+' });
      expect(seen).toEqual([]);
      // Чужая клавиша обязана дожить до приложения: док не имеет права глушить окно.
      fireEvent.keyDown(shell(), { key: 'F5' });
      expect(seen).toEqual(['F5']);
    } finally {
      window.removeEventListener('keydown', spy);
    }
    expect(onDockKey).toHaveBeenCalledTimes(2);
  });

  it('клавиши масштаба и страницы молчат там, где показ их не принимает', () => {
    // Плеер: растра нет, а кодировка звука ничего не меняет (TC 3.2, #331 (б)).
    const { onDockKey } = renderPane({
      entry: file({ name: 'song.mp3', path: 'D:\\notes\\song.mp3', size: MP3.length }),
      view: body(MP3),
    });
    expect(fireEvent.keyDown(shell(), { key: '+' })).toBe(true);
    expect(fireEvent.keyDown(shell(), { key: '1' })).toBe(true);
    expect(fireEvent.keyDown(shell(), { key: '0', ctrlKey: true })).toBe(true);
    expect(query('[data-qv-zoom]')).toBeNull();
    expect(query('[data-qv-mode]')).toBeNull();
    expect(onDockKey).not.toHaveBeenCalled();
  });

  it('пока файл читается, зум и страница не меняют невидимое состояние', () => {
    const { onDockKey } = renderPane({ view: { status: 'loading' } });
    expect(fireEvent.keyDown(shell(), { key: '+' })).toBe(true);
    expect(fireEvent.keyDown(shell(), { key: '1' })).toBe(true);
    expect(query('[data-qv-zoom]')).toBeNull();
    expect(query('[data-qv-mode]')).toBeNull();
    // Выключение при этом обязано работать: отказ по клавиатуре — не ловушка.
    expect(fireEvent.keyDown(shell(), { key: 'Escape' })).toBe(false);
    expect(onDockKey).toHaveBeenLastCalledWith('deactivate');
  });

  it('двоичное тело остаётся отказом для масштаба и встаёт текстом от цифры', () => {
    // Страница разбора — единственный способ прочитать файл, который автоопределение посчитало
    // двоичным: цифра обязана снять отказ, а не остаться декорацией (TC 3.2, #331 (б)).
    const bytes = new Uint8Array([0, 1, 0, 2, 0, 3, 0, 4]);
    const { onDockKey } = renderPane({
      entry: file({ name: 'raw.bin', path: 'D:\\notes\\raw.bin', size: bytes.length }),
      view: body(bytes),
    });
    expect(notice()).toContain('двоичное тело');
    expect(query('[data-qv-text]')).toBeNull();
    // Масштаб отказу чужой: клавиша обязана остаться владельцу, а не менять невидимое состояние.
    expect(fireEvent.keyDown(shell(), { key: '+' })).toBe(true);
    expect(query('[data-qv-zoom]')).toBeNull();
    // Колесо с `Ctrl` на отказе масштаба не даёт: жест не должен менять невидимое
    // состояние (TC 3.2, #331 (б)). Возврат события не смотрят — колесо пассивное.
    fireEvent.wheel(shell(), { deltaY: -120, ctrlKey: true });
    expect(query('[data-qv-zoom]')).toBeNull();

    expect(fireEvent.keyDown(shell(), { key: '1' })).toBe(false);
    expect(query('[data-qv-text]')).not.toBeNull();
    expect(query('[data-qv-mode]')?.textContent).toBe('кодировка ANSI (1251)');
    expect(onDockKey).not.toHaveBeenCalled();
  });
  it('колесо на двоичном отказе не двигает масштаб: цифра встаёт на штатный процент', () => {
    // Возвращаемое значение колеса ничего не утверждает: React вешает его пассивным
    // слушателем, и `preventDefault` внутри игнорируется и браузером, и jsdom. Смотрят на
    // состояние: жест, который док проигнорировал на отказе, не должен всплыть плашкой,
    // когда цифра снимет отказ (TC 3.2, #331 (б), мутант b10).
    const bytes = new Uint8Array([0, 1, 0, 2, 0, 3, 0, 4]);
    renderPane({
      entry: file({ name: 'raw.bin', path: 'D:\\notes\\raw.bin', size: bytes.length }),
      view: body(bytes),
    });
    expect(notice()).toContain('двоичное тело');
    fireEvent.wheel(shell(), { deltaY: -120, ctrlKey: true });
    expect(query('[data-qv-zoom]')).toBeNull();

    expect(fireEvent.keyDown(shell(), { key: '1' })).toBe(false);
    expect(query('[data-qv-text]')).not.toBeNull();
    expect(query('[data-qv-zoom]')).toBeNull();
  });

  it('пустой файл не принимает ни масштаб, ни страницу', () => {
    // Ни байт, ни форма не зависят от выбора: клавиша обязана остаться владельцу списка.
    const { onDockKey } = renderPane({ entry: file({ size: 0 }), view: body(new Uint8Array([])) });
    expect(query('[data-qv-empty]')?.textContent).toBe('файл пуст');
    expect(fireEvent.keyDown(shell(), { key: '+' })).toBe(true);
    // Колесо пассивное, поэтому здесь тоже только плашки: жест не имеет права менять состояние.
    fireEvent.wheel(shell(), { deltaY: -120, ctrlKey: true });
    expect(fireEvent.keyDown(shell(), { key: '3' })).toBe(true);
    expect(query('[data-qv-zoom]')).toBeNull();
    expect(query('[data-qv-mode]')).toBeNull();
    expect(onDockKey).not.toHaveBeenCalled();
  });

  it('плашка страницы скрыта там, где разбор ничего не меняет, и возвращается к тексту', () => {
    const koi8 = new Uint8Array([0xd0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4]);
    const props = {
      entry: file({ size: koi8.length }),
      view: { status: 'ready' as const, bytes: koi8, endReached: true },
    };
    const { rerenderProps } = renderPane(props);
    fireEvent.keyDown(shell(), { key: '3' });
    expect(query('[data-qv-mode]')?.textContent).toBe('кодировка KOI8-R');

    // Растр и пустой файл разбору не подлежат: плашка не должна обещать действие, которого
    // нет. Выбранная страница при этом остаётся — показ к ней вернётся вместе с текстом.
    rerenderProps({
      entry: file({ name: 'shot.png', path: 'D:\\notes\\shot.png', size: PNG.length }),
      view: body(PNG),
    });
    expect(query('[data-qv-mode]')).toBeNull();
    rerenderProps({ entry: file({ size: 0 }), view: body(new Uint8Array([])) });
    expect(query('[data-qv-mode]')).toBeNull();

    // Каталог страницей не становится телом: цифра меняет только выбранную страницу,
    // и она же не имеет права появляться над отказом, где разбор не применим (мутант b07).
    rerenderProps({ entry: file({ name: 'docs', path: 'D:\\notes\\docs', isDir: true }) });
    expect(notice()).toContain('каталог');
    expect(fireEvent.keyDown(shell(), { key: '3' })).toBe(false);
    expect(query('[data-qv-text]')).toBeNull();
    expect(query('[data-qv-mode]')).toBeNull();

    rerenderProps(props);
    expect(query('[data-qv-mode]')?.textContent).toBe('кодировка KOI8-R');
  });
});

describe('ширина дока быстрого просмотра (TC 3.2, #331 (г), компонент)', () => {
  // Нативное событие окна: слушатель вешается на `window`, а не на ручку, иначе
  // курсор, ушедший за 8-пиксельную полосу, рвал бы перетаскивание.
  const handle = () => screen.getByRole('separator');

  const measure = (px: number, py = px) => {
    vi.spyOn(shell(), 'getBoundingClientRect').mockReturnValue({
      width: px,
      height: py,
    } as DOMRect);
  };

  it('ручка называет грань и ось, по которой её тянут', () => {
    const { rerenderProps } = renderPane({ edge: 'left' });
    expect(handle().getAttribute('data-qv-resize')).toBe('left');
    expect(handle().getAttribute('aria-orientation')).toBe('vertical');
    expect(handle().className).toContain('cursor-col-resize');

    rerenderProps({ edge: 'bottom' });
    expect(handle().getAttribute('data-qv-resize')).toBe('bottom');
    expect(handle().getAttribute('aria-orientation')).toBe('horizontal');
    expect(handle().className).toContain('cursor-row-resize');
  });

  it('сохранённое число видно в разметке и в доступном имени ручки', () => {
    const { rerenderProps } = renderPane({ width: null });
    expect(shell().getAttribute('data-qv-width')).toBe('panel');
    expect(handle().getAttribute('aria-label')).toBe('Ширина дока быстрого просмотра: по панели');

    rerenderProps({ width: 437 });
    expect(shell().getAttribute('data-qv-width')).toBe('437');
    expect(handle().getAttribute('aria-label')).toBe('Ширина дока быстрого просмотра: 437 px');
  });

  it('перетаскивание считает ширину от измеренного дока', () => {
    const { onWidth } = renderPane({ edge: 'left', width: null });
    measure(420);
    fireEvent.mouseDown(handle(), { clientX: 500, clientY: 220 });
    fireEvent.mouseMove(window, { clientX: 460, clientY: 220 });
    // Левая грань: курсор ушёл на 40 px влево — док стал шире на те же 40.
    expect(onWidth).toHaveBeenLastCalledWith(460);
  });

  it('сохранённая ширина важнее измеренной: база берётся из настроек', () => {
    const { onWidth } = renderPane({ edge: 'left', width: 500 });
    // Растр 420 — это ширина дока, доведённая перетаскиванием в текущем сеансе, но
    // базой обязана быть сохранённая 500: иначе второе движение отсчитывалось бы от
    // первого и док «прыгал» бы при каждом нажатии.
    measure(420);
    fireEvent.mouseDown(handle(), { clientX: 500, clientY: 220 });
    fireEvent.mouseMove(window, { clientX: 540, clientY: 220 });
    expect(onWidth).toHaveBeenLastCalledWith(460);
  });

  it('первое движение при пустом растре стартует от константы, а не от нуля', () => {
    const { onWidth } = renderPane({ edge: 'left', width: null });
    // Без замера `getBoundingClientRect` даёт нуль, и нулевая база сделала бы из дока
    // полосу в `MIN_QUICK_VIEW_PX` на первом же движении.
    measure(0);
    fireEvent.mouseDown(handle(), { clientX: 100, clientY: 220 });
    fireEvent.mouseMove(window, { clientX: 40, clientY: 220 });
    expect(onWidth).toHaveBeenLastCalledWith(QUICK_VIEW_FIRST_DRAG_PX + 60);
  });

  it('в стопке базой служит высота дока, а не его ширина', () => {
    const { onWidth } = renderPane({ edge: 'top', width: null });
    // Растр намеренно разный: 900 на 300. При перепутанной оси базой стала бы 900,
    // и это число отличает одну ось от другой без сверки классов.
    measure(900, 300);
    fireEvent.mouseDown(handle(), { clientX: 300, clientY: 400 });
    fireEvent.mouseMove(window, { clientX: 300, clientY: 340 });
    expect(onWidth).toHaveBeenLastCalledWith(360);
  });

  it('правая грань тянется вперёд, левая — назад', () => {
    const { rerenderProps, onWidth } = renderPane({ edge: 'left', width: 500 });
    measure(500);
    fireEvent.mouseDown(handle(), { clientX: 100, clientY: 220 });
    fireEvent.mouseMove(window, { clientX: 160, clientY: 220 });
    expect(onWidth).toHaveBeenLastCalledWith(440);
    fireEvent.mouseUp(window);

    rerenderProps({ edge: 'right' });
    fireEvent.mouseDown(handle(), { clientX: 100, clientY: 220 });
    fireEvent.mouseMove(window, { clientX: 160, clientY: 220 });
    expect(onWidth).toHaveBeenLastCalledWith(560);
  });

  it('в стопке координата читается по вертикали', () => {
    const { onWidth } = renderPane({ edge: 'bottom', width: 300 });
    measure(300);
    fireEvent.mouseDown(handle(), { clientX: 120, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 999, clientY: 200 });
    // Горизонтальное движение при нижней грани ширину не меняет: иначе в стопке док
    // реагировал бы на пронос курсора через окно.
    expect(onWidth).toHaveBeenLastCalledWith(300);
    fireEvent.mouseMove(window, { clientX: 999, clientY: 320 });
    expect(onWidth).toHaveBeenLastCalledWith(420);
  });

  it('границы длины держит слой, а не курсор', () => {
    const { onWidth } = renderPane({ edge: 'left', width: 500 });
    measure(500);
    fireEvent.mouseDown(handle(), { clientX: 1000, clientY: 220 });
    fireEvent.mouseMove(window, { clientX: 0, clientY: 220 });
    expect(onWidth).toHaveBeenLastCalledWith(MAX_QUICK_VIEW_PX);
    fireEvent.mouseMove(window, { clientX: 3000, clientY: 220 });
    expect(onWidth).toHaveBeenLastCalledWith(MIN_QUICK_VIEW_PX);
  });

  it('нажатие без движения ширину не меняет и не закрывает док', () => {
    const { onWidth, onClose } = renderPane({ edge: 'left', width: 500 });
    measure(500);
    // `false` — событие помечено обработанным: без `preventDefault` движение мыши
    // выделяло бы текст тела дока.
    expect(fireEvent.mouseDown(handle(), { clientX: 500, clientY: 220 })).toBe(false);
    fireEvent.mouseUp(window);
    expect(onWidth).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('после отпускания движения окна владельца не зовут', () => {
    const { onWidth } = renderPane({ edge: 'left', width: 500 });
    measure(500);
    fireEvent.mouseDown(handle(), { clientX: 500, clientY: 220 });
    fireEvent.mouseMove(window, { clientX: 460, clientY: 220 });
    expect(onWidth).toHaveBeenCalledTimes(1);
    fireEvent.mouseUp(window);
    fireEvent.mouseMove(window, { clientX: 200, clientY: 220 });
    expect(onWidth).toHaveBeenCalledTimes(1);
  });

  it('снятие дока снимает и слушатели окна', () => {
    const { onWidth, unmount } = renderPane({ edge: 'left', width: 500 });
    measure(500);
    fireEvent.mouseDown(handle(), { clientX: 500, clientY: 220 });
    unmount();
    fireEvent.mouseMove(window, { clientX: 300, clientY: 220 });
    expect(onWidth).not.toHaveBeenCalled();
  });
});

// Шаг 7 (Этап 195, TC 3.2, #331 (б)): поиск по телу дока. Чистый слой считает числа,
// здесь проверяется то, чего слой не видит: что строка появляется от своей клавиши, поле
// получает фокус, набор текста не исполняет клавиши поверхности и что найденное подсвечено.
describe('док: поиск по тексту (TC 3.2, #331 (б), шаг 7)', () => {
  const barEl = () => query('[data-qv-search-bar]');
  const field = () => document.querySelector<HTMLInputElement>('[data-qv-field]');
  const status = () => query('[data-qv-search-status]')?.textContent;
  const hitText = () => query('[data-qv-hit]')?.textContent;
  const hits = () => document.querySelectorAll('[data-qv-hit]');

  it('пока поиск не позван, строки и подсветки нет', () => {
    renderPane({ view: textView('раз два три\nраз') });
    expect(barEl()).toBeNull();
    expect(hits()).toHaveLength(0);
  });

  it('Ctrl+F и F7 открывают строку и не уходят владельцу', () => {
    const { onDockKey } = renderPane({ view: textView('раз два три\nраз') });
    expect(fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true })).toBe(false);
    expect(barEl()).not.toBeNull();
    expect(field()).not.toBeNull();
    expect(onDockKey).not.toHaveBeenCalled();
    // `F7` — та же донорская клавиша: без сдвига и `Alt` её берёт док, а не «Новый каталог».
    // Строка снимается своей кнопкой: `Esc` на оболочке относится к выключению режима, а не
    // к поиску, и закрытия строки от него не наступает.
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть поиск в быстром просмотре' }));
    expect(barEl()).toBeNull();
    expect(fireEvent.keyDown(shell(), { key: 'F7' })).toBe(false);
    expect(barEl()).not.toBeNull();
    expect(onDockKey).not.toHaveBeenCalled();
  });

  it('поле получает фокус, и клавиши поверхности внутри поля — набор текста', () => {
    const { onDockKey } = renderPane({ view: textView('раз два три\nраз') });
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    const input = field();
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    fireEvent.change(input!, { target: { value: 'раз' } });
    expect(status()).toBe('1 из 2');
    expect(hitText()).toBe('раз');
    // `n`, `p`, `q`, `F2` и цифры — команды дока; внутри поля это буквы, и док
    // не имеет права их ни исполнять, ни глушить.
    for (const key of ['n', 'p', 'q', '1', 'F2']) {
      expect(fireEvent.keyDown(input!, { key })).toBe(true);
    }
    expect(onDockKey).not.toHaveBeenCalled();
    expect(status(), 'буква в поле не сбивает выбранное совпадение').toBe('1 из 2');
  });

  it('Enter и Shift+Enter шагают по совпадениям через край', () => {
    const { onDockKey } = renderPane({ view: textView('раз два три\nраз') });
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    const input = field()!;
    fireEvent.change(input, { target: { value: 'раз' } });
    expect(status()).toBe('1 из 2');
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect(status()).toBe('2 из 2');
    // Переход через край назван: без подписи пользователь не понял бы, что список замкнулся.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(status()).toBe('1 из 2 · с начала');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(status()).toBe('2 из 2 · с конца');
    expect(onDockKey).not.toHaveBeenCalled();
    expect(hits()).toHaveLength(1);
  });

  it('найденное подсвечено, и тело от поиска не изменилось', () => {
    const content = 'раз два три\nраз';
    renderPane({ view: textView(content) });
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    fireEvent.change(field()!, { target: { value: 'два' } });
    expect(hitText()).toBe('два');
    expect(bodyText(), 'подсветка не имеет права править показанные байты').toBe(content);
  });

  it('пустой запрос и его отсутствие названы строкой, а не молчанием', () => {
    renderPane({ view: textView('раз два три\nраз') });
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    expect(status()).toBe('введите текст поиска');
    fireEvent.change(field()!, { target: { value: 'кошка' } });
    expect(status()).toBe('совпадений нет');
    expect(hits()).toHaveLength(0);
  });

  it('повторный Ctrl+F в поле перебирает счётчик с начала', () => {
    renderPane({ view: textView('раз два три\nраз') });
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    const input = field()!;
    fireEvent.change(input, { target: { value: 'раз' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(status()).toBe('2 из 2');
    fireEvent.keyDown(input, { key: 'f', ctrlKey: true });
    expect(status()).toBe('1 из 2');
  });

  it('Esc снимает строку, оставляет поверхность открытой и возвращает фокус доку', () => {
    const { onClose, onDockKey } = renderPane({ view: textView('раз два три\nраз') });
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    const input = field()!;
    fireEvent.change(input, { target: { value: 'раз' } });
    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false);
    expect(barEl()).toBeNull();
    expect(hits(), 'гаснет и подсветка: строки нет, а указала бы она на чужой кадр').toHaveLength(0);
    expect(onDockKey, 'Esc внутри строки — не выключение режима').not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement, 'фокус обязан остаться в доке, а не упасть в body').toBe(shell());
    // Снятие строки не стирает набор: повторный вызов возвращает прошлый запрос выделенным
    // целиком, как донорская строка Lister, что помнит предыдущий поиск (`replace 1`).
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    expect(field()?.value).toBe('раз');
    expect(field()?.selectionStart, 'набор выделен: ввод сразу заменяет прошлый запрос').toBe(0);
    expect(field()?.selectionEnd).toBe(3);
  });

  it('кнопки строки шагают и закрывают поиск', () => {
    const { onDockKey } = renderPane({ view: textView('раз два три\nраз') });
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    fireEvent.change(field()!, { target: { value: 'раз' } });
    fireEvent.click(screen.getByRole('button', { name: 'Следующее совпадение' }));
    expect(status()).toBe('2 из 2');
    fireEvent.click(screen.getByRole('button', { name: 'Предыдущее совпадение' }));
    expect(status()).toBe('1 из 2');
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть поиск в быстром просмотре' }));
    expect(barEl()).toBeNull();
    expect(document.activeElement).toBe(shell());
    expect(onDockKey).not.toHaveBeenCalled();
  });

  it('поиск берётся только на тексте: растр оставляет клавишу панели', () => {
    const { onDockKey } = renderPane({
      entry: file({ name: 'shot.png', path: 'D:\\notes\\shot.png', size: PNG.length }),
      view: body(PNG),
    });
    const seen: string[] = [];
    const spy = (event: KeyboardEvent) => {
      seen.push(event.key);
    };
    window.addEventListener('keydown', spy);
    try {
      expect(fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true })).toBe(true);
      expect(fireEvent.keyDown(shell(), { key: 'F7' })).toBe(true);
    } finally {
      window.removeEventListener('keydown', spy);
    }
    expect(barEl()).toBeNull();
    expect(seen, 'на растре клавиша обязана дожить до приложения').toEqual(['f', 'F7']);
    expect(onDockKey).not.toHaveBeenCalled();
  });

  it('смена запроса начинает счётчик с первого совпадения', () => {
    renderPane({ view: textView('раз два три\nраз') });
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    const input = field()!;
    fireEvent.change(input, { target: { value: 'а' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(status()).toBe('2 из 3');
    // Узкий запрос короче прошлой позиции: счётчик обязан вернуться на первое совпадение,
    // иначе он показал бы «2 из 1» и подсветка указала бы в пустоту.
    fireEvent.change(input, { target: { value: 'два' } });
    expect(status()).toBe('1 из 1');
    expect(hitText()).toBe('два');
  });

  it('новое тело начинает счётчик заново', () => {
    const { rerenderProps } = renderPane({ view: textView('раз два три\nраз') });
    fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
    fireEvent.change(field()!, { target: { value: 'раз' } });
    fireEvent.keyDown(field()!, { key: 'Enter' });
    expect(status()).toBe('2 из 2');
    // Шаг курсора по списку: запрос живёт, но позиция считается по новому телу.
    rerenderProps({ view: textView('раз\nраз\nраз') });
    expect(status()).toBe('1 из 3');
    // Первый шаг после смены тела обязан считаться от первого совпадения нового файла:
    // без признака тела он продолзил бы позицию прошлого («3 из 3») и подсветка указала бы
    // в другую строку того же слова.
    fireEvent.keyDown(field()!, { key: 'Enter' });
    expect(status()).toBe('1 из 3');
    fireEvent.keyDown(field()!, { key: 'Enter' });
    expect(status()).toBe('2 из 3');
    expect(hitText()).toBe('раз');
  });

  it('прокрутка к совпадению идёт после подсветки', () => {
    const calls: Element[] = [];
    const proto = Element.prototype as unknown as { scrollIntoView?: (this: Element) => void };
    const prev = proto.scrollIntoView;
    proto.scrollIntoView = function scrollIntoView(this: Element) {
      calls.push(this);
    };
    try {
      renderPane({ view: textView('раз два три\nраз') });
      fireEvent.keyDown(shell(), { key: 'f', ctrlKey: true });
      expect(calls, 'без совпадений прокрутки быть не может').toHaveLength(0);
      fireEvent.change(field()!, { target: { value: 'раз' } });
      expect(calls).toHaveLength(1);
      fireEvent.keyDown(field()!, { key: 'Enter' });
      expect(calls).toHaveLength(2);
    } finally {
      if (prev === undefined) delete proto.scrollIntoView;
      else proto.scrollIntoView = prev;
    }
  });
});
