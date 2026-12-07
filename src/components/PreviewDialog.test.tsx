import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { hexGeom, HEX_DEFAULT_WIDTH, type HexWidth } from '../lib/hexdump';
import { PreviewDialog } from './PreviewDialog';

const utf8 = new TextEncoder();

// Флаги догрузки — часть состояния тела, а не отдельные аргументы окна, поэтому тесты
// правят их вместе с байтами: иначе окно имело бы второе решение о том, что читается.
function readyView(
  content = 'привет\nworld',
  flags: { endReached?: boolean; loadingMore?: boolean; loadError?: string | null } = {},
) {
  return { status: 'ready' as const, bytes: utf8.encode(content), ...flags };
}

function renderDialog(over: Partial<ComponentProps<typeof PreviewDialog>> = {}) {
  const onClose = vi.fn();
  const onNext = vi.fn();
  const onPrev = vi.fn();
  const onReload = vi.fn();
  const onMode = vi.fn();
  const onHex = vi.fn();
  const onHexWidth = vi.fn();
  const onHtml = vi.fn();
  const onOpenLink = vi.fn();
  const onOpenUrl = vi.fn().mockResolvedValue('Адрес передан браузеру по умолчанию: https://e.ru/x');
  const onCopyHex = vi.fn().mockResolvedValue(true);
  const onLoadMore = vi.fn();
  const props: ComponentProps<typeof PreviewDialog> = {
    entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 12 },
    index: 1,
    total: 3,
    view: readyView(),
    mode: 'auto',
    hex: false,
    hexWidth: HEX_DEFAULT_WIDTH,
    html: false,
    onNext,
    onPrev,
    onReload,
    onMode,
    onHex,
    onHexWidth,
    onHtml,
    onOpenLink,
    onOpenUrl,
    onCopyHex,
    onLoadMore,
    onClose,
  };
  const result = render(<PreviewDialog {...props} {...over} />);
  /// Перерисовка с сохранением базовых пропсов: иначе тест смены файла обязан был бы
  /// перечислять весь список и молча потерять новый пропс при его добавлении.
  const rerenderProps = (next: Partial<ComponentProps<typeof PreviewDialog>> = {}) =>
    result.rerender(<PreviewDialog {...props} {...over} {...next} />);
  return {
    ...result,
    rerenderProps,
    onClose,
    onHexWidth,
    onNext,
    onPrev,
    onReload,
    onMode,
    onHex,
    onHtml,
    onOpenLink,
    onOpenUrl,
    onCopyHex,
    onLoadMore,
  };
}

const shell = () => screen.getByRole('dialog', { name: 'Просмотр notes.txt' });
const status = () => shell().getAttribute('data-preview-status');
const text = () => document.querySelector('[data-preview-text]')?.textContent;
const encoding = () => document.querySelector('[data-preview-encoding]')?.textContent;
const position = () => document.querySelector('[data-preview-position]')?.textContent;
const modeSelect = () => document.querySelector('[data-preview-encoding-select]') as HTMLSelectElement;
const replacement = () => document.querySelector('[data-preview-replacement]')?.textContent;
const hint = () =>
  Array.from(document.querySelectorAll('p')).find((node) => node.textContent?.startsWith('Esc или q'))?.textContent;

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
          mode="auto"
          hex={false}
          html={false}
          hexWidth={HEX_DEFAULT_WIDTH}
          onHex={vi.fn()}
          onHexWidth={vi.fn()}
          onHtml={vi.fn()}
          onOpenLink={vi.fn()}
          onOpenUrl={async () => 'Адрес передан браузеру по умолчанию: https://e.ru/x'}
          onCopyHex={async () => true}
          onNext={vi.fn()}
          onPrev={vi.fn()}
          onReload={vi.fn()}
          onMode={vi.fn()}
          onLoadMore={vi.fn()}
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

  it('подсказка обещает перебор, перечитку, цифры кодировки, hex, HTML и догрузку', () => {
    renderDialog();
    expect(hint()).toBe(
      'Esc или q — закрыть окно · n и p или Alt+←/→ — соседние файлы списка · F2 — перечитать ·'
        + ' 0 и цифры — кодировка · Ctrl+H — hex-форма · Ctrl+M — HTML без тегов · прокрутка вниз — догрузить.'
        + ' Показаны не все байты.',
    );
  });

  it('включённый HTML-показ меняет подсказку: возврат тегов и клик по ссылке', () => {
    renderDialog({ html: true });
    expect(hint()).toContain('Ctrl+M — вернуть теги');
    expect(hint()).toContain('клик по подчёркнутому — открыть связанный файл');
    expect(hint()).not.toContain('Ctrl+H — hex-форма');
  });

  it('дочитанный файл называется прочитанным до конца, а не следующим шагом', () => {
    renderDialog({ view: readyView('привет\nworld', { endReached: true }) });
    expect(hint()).toContain('Файл прочитан до конца.');
    expect(hint()).not.toContain('следующий шаг');
  });

  it('оборванная догрузка не объявляет файл прочитанным до конца', () => {
    renderDialog({ view: readyView('привет\nworld', { endReached: true, loadError: 'файл занят другой программой' }) });
    expect(hint()).not.toContain('Файл прочитан до конца.');
    expect(hint()).toContain('Показаны не все байты.');
  });
});

describe('догрузка при прокрутке окна (TC 3.1, #253 (б) шаг 2)', () => {
  /// Геометрия тела в jsdom нулевая, и правило близости к концу на нулях даёт «у конца».
  /// Поэтому далёкий прокрут подделывается измеримыми числами, иначе проверка не могла бы
  /// отличить «просим» от «не просим».
  function scrollBody(over: Partial<ComponentProps<typeof PreviewDialog>> = {}, geometry: { top: number; height: number; full: number }) {
    const view = renderDialog({ view: { status: 'ready', bytes: utf8.encode('тело') }, ...over });
    const body = document.querySelector('[data-preview-body]') as HTMLElement;
    Object.defineProperty(body, 'scrollTop', { configurable: true, value: geometry.top });
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: geometry.height });
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: geometry.full });
    fireEvent.scroll(body);
    return view;
  }

  it('прокрутка к концу тела просит следующее окно', () => {
    const { onLoadMore } = scrollBody({}, { top: 100, height: 400, full: 420 });
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('далеко от конца тела не просит', () => {
    const { onLoadMore } = scrollBody({}, { top: 0, height: 400, full: 4_000 });
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('запас в 240 px считается от нижней кромки видимой части, а не от низа файла', () => {
    // Ровно на границе запаса (4 000 − (3 360 + 400) = 240) уже просим, на пиксель выше — нет.
    expect(scrollBody({}, { top: 3_360, height: 400, full: 4_000 }).onLoadMore).toHaveBeenCalledTimes(1);
    expect(scrollBody({}, { top: 3_359, height: 400, full: 4_000 }).onLoadMore).not.toHaveBeenCalled();
  });

  it('идущая догрузка подписана, чтобы короткое тело не выглядело целым файлом', () => {
    renderDialog({ view: readyView('привет\nworld', { loadingMore: true }) });
    expect(document.querySelector('[data-preview-loading-more]')?.textContent).toBe('Догружаю…');
  });

  it('без идущей догрузки плашки «Догружаю…» нет', () => {
    renderDialog();
    expect(document.querySelector('[data-preview-loading-more]')).toBeNull();
  });

  it('потолок окна назван байтами, а не молчит', () => {
    const loaded = 8 * 1024 * 1024;
    renderDialog({
      entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 20 * 1024 * 1024 },
      view: { status: 'ready', bytes: new Uint8Array(loaded) },
    });
    expect(document.querySelector('[data-preview-load-limit]')?.textContent).toBe(
      'окно догружает до 8.00 МиБ — показано 8.00 МиБ из 20.0 МиБ',
    );
  });

  it('тело ниже потолка не получает плашку предела', () => {
    renderDialog({
      entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 20 * 1024 * 1024 },
      view: { status: 'ready', bytes: new Uint8Array(1024) },
    });
    expect(document.querySelector('[data-preview-load-limit]')).toBeNull();
  });

  it('оборвавшаяся догрузка сохраняет показанное тело и называется словами', () => {
    renderDialog({ view: readyView('первая\nвторая\n', { loadError: 'нет доступа' }) });
    expect(text()).toBe('первая\nвторая\n');
    expect(document.querySelector('[data-preview-load-error]')?.textContent).toBe(
      'Догрузка оборвалась: нет доступа. Показано 26 Б.',
    );
  });

  it('ошибка первого чтения не даёт плашек догрузки', () => {
    // Флаги догрузки — часть готового состояния, поэтому отказ не может притащить чужую
    // ошибку окна: проверка держит все три производные величины пустыми.
    renderDialog({ view: { status: 'error', message: 'нет файла' } });
    expect(document.querySelector('[data-preview-error]')?.textContent).toBe('нет файла');
    expect(document.querySelector('[data-preview-load-error]')).toBeNull();
    expect(document.querySelector('[data-preview-loading-more]')).toBeNull();
    expect(document.querySelector('[data-preview-load-limit]')).toBeNull();
  });
});

describe('выбор кодировки в окне просмотра (TC 3.1, шаг 4)', () => {
  const repl = String.fromCodePoint(0xfffd);
  // «привет» в UTF-8: восемь байт, которые страница 1251 читает двумя буквами на байт.
  const utf8Hello = new TextEncoder().encode('привет');

  it('ручной режим перебивает автоопределение и снимает пометку авто', () => {
    renderDialog({ mode: 'windows-1251', view: { status: 'ready', bytes: utf8Hello } });
    expect(encoding()).toBe('кодировка: ANSI (1251)');
    // Ручная страница читает байты как есть: восемь байт UTF-8 дают восемь символов, а не шесть.
    const shown = text() ?? '';
    expect(shown).not.toBe('привет');
    expect(shown.length).toBe(utf8Hello.length);
  });

  it('автоопределение остаётся подписанным, пока режим не выбран', () => {
    renderDialog({ view: { status: 'ready', bytes: utf8Hello } });
    expect(encoding()).toBe('кодировка: UTF-8 · авто');
    expect(text()).toBe('привет');
  });

  it('селект держит текущий режим и называет пункты их цифрами', () => {
    renderDialog({ mode: 'koi8-r' });
    expect(modeSelect().value).toBe('koi8-r');
    const labels = Array.from(modeSelect().options).map((option) => option.textContent);
    expect(labels[0]).toBe('авто (0)');
    expect(labels).toContain('KOI8-R (3)');
    expect(labels).toContain('UTF-16 BE (6)');
  });

  it('смена пункта отдаёт выбор панели, а не читает файл заново', () => {
    const { onMode, onReload } = renderDialog();
    fireEvent.change(modeSelect(), { target: { value: 'ibm866' } });
    expect(onMode).toHaveBeenCalledTimes(1);
    expect(onMode).toHaveBeenCalledWith('ibm866');
    expect(onReload).not.toHaveBeenCalled();
  });

  it('цифры выбирают страницу, 0 возвращает автоопределение', () => {
    const { onMode } = renderDialog();
    fireEvent.keyDown(shell(), { key: '3' });
    expect(onMode).toHaveBeenLastCalledWith('koi8-r');
    fireEvent.keyDown(shell(), { key: '0' });
    expect(onMode).toHaveBeenLastCalledWith('auto');
    fireEvent.keyDown(shell(), { key: '1' });
    expect(onMode).toHaveBeenLastCalledWith('windows-1251');
    expect(onMode).toHaveBeenCalledTimes(3);
  });

  it('цифра вне списка и связка с Ctrl кодировку не меняют', () => {
    const { onMode } = renderDialog();
    fireEvent.keyDown(shell(), { key: '7' });
    fireEvent.keyDown(shell(), { key: '9', ctrlKey: true });
    fireEvent.keyDown(shell(), { key: '2', altKey: true });
    expect(onMode).not.toHaveBeenCalled();
  });

  it('байты вне выбранной страницы показаны заменителем — окно говорит об этом', () => {
    // 0xff не начинает ни один символ UTF-8: декодер ставит U+FFFD, и молчать об этом
    // нельзя — пользователь видит квадратик и не понимает, что страница выбрана чужая.
    renderDialog({ mode: 'utf-8', view: { status: 'ready', bytes: new Uint8Array([0xff, 0x41]) } });
    expect(text()).toBe(`${repl}A`);
    expect(replacement()).toBe(
      'байты вне выбранной страницы показаны заменителем — попробуйте другую кодировку',
    );
  });

  it('читаемый текст плашки про заменитель не получает', () => {
    renderDialog({ view: { status: 'ready', bytes: utf8Hello } });
    expect(replacement()).toBeUndefined();
  });

  it('двоичное тело в ручном режиме плашки про заменитель не получает', () => {
    renderDialog({ mode: 'koi8-r', view: { status: 'ready', bytes: new Uint8Array([0x4d, 0x5a, 0x00, 0x01]) } });
    expect(replacement()).toBeUndefined();
  });

  it('пустой файл в ручном режиме называет выбранную страницу', () => {
    renderDialog({ mode: 'utf-16be', view: { status: 'ready', bytes: new Uint8Array(0) } });
    expect(screen.getByText('Файл пуст.')).toBeTruthy();
    expect(encoding()).toBe('кодировка: UTF-16 BE');
  });

  it('клавиши кодировки панель под окном не получают', () => {
    let leaked = 0;
    render(
      <div onKeyDown={() => { leaked += 1; }}>
        <PreviewDialog
          entry={{ name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 12 }}
          index={0}
          total={2}
          view={{ status: 'ready', bytes: utf8.encode('текст') }}
          mode="auto"
          hex={false}
          html={false}
          hexWidth={HEX_DEFAULT_WIDTH}
          onHex={vi.fn()}
          onHexWidth={vi.fn()}
          onHtml={vi.fn()}
          onOpenLink={vi.fn()}
          onOpenUrl={async () => 'Адрес передан браузеру по умолчанию: https://e.ru/x'}
          onCopyHex={async () => true}
          onNext={vi.fn()}
          onPrev={vi.fn()}
          onReload={vi.fn()}
          onMode={vi.fn()}
          onLoadMore={vi.fn()}
          onClose={vi.fn()}
        />
      </div>,
    );
    fireEvent.keyDown(shell(), { key: '4' });
    expect(leaked).toBe(0);
  });
});

/// `window.getSelection` в jsdom нет, поэтому тест подставляет выделение сам: текст,
/// узел-якорь и сброс выделения (его зовёт «Снять выделение» из меню правого клика).
/// Окно берёт из DOM только номер строки (`data-hex-row`), а сопоставление
/// знаков с байтами делает слой — оно и проверяется здесь на тех же строках, что в юзите.
let clearedSelection: (() => void)[] = [];
function mockSelection(sel: string, row: number | null) {
  const host = row === null ? null : document.querySelector(`[data-hex-row="${row}"]`);
  const removeAllRanges = () => {
    clearedSelection.push(removeAllRanges);
  };
  const value = { toString: () => sel, anchorNode: host?.firstChild ?? null, removeAllRanges };
  Object.defineProperty(window, 'getSelection', { value: () => value, configurable: true });
}

const hexRows = () => document.querySelectorAll('[data-hex-row]');
const hexNotice = () => document.querySelector('[data-preview-hex-notice]')?.textContent;
const hexCopyPlate = () => document.querySelector('[data-preview-hex-copy]');
const formatPlate = () => document.querySelector('[data-preview-format]')?.textContent;
const bodyEl = () => document.querySelector('[data-preview-body]') as HTMLElement;
/// Строка двух байт: колонка пар всегда полной ширины (47 знаков), поэтому между `41 42`
/// и текстовой колонкой 42 пробела.
const AB_LINE = `00000000  41 42${' '.repeat(42)}  AB`;

describe('hex-форма тела и копирование выделения (TC 3.1, #253 (в) шаг 1)', () => {
  it('переключатель рисует строки донорской формы вместо расшифрованного текста', () => {
    renderDialog({ hex: true, view: { status: 'ready', bytes: utf8.encode('AB') } });
    expect(text()).toBeUndefined();
    expect(hexRows()).toHaveLength(1);
    expect(hexRows()[0].textContent).toBe(AB_LINE);
  });

  it('кнопка формы называется текущим действием, а не режимом', () => {
    const { onHex } = renderDialog();
    const toggle = screen.getByRole('button', { name: 'Показать шестнадцатеричные байты' });
    expect(toggle.textContent).toBe('HEX');
    fireEvent.click(toggle);
    expect(onHex).toHaveBeenCalledTimes(1);
  });

  it('в hex-форме та же кнопка предлагает вернуть текст', () => {
    renderDialog({ hex: true });
    const toggle = screen.getByRole('button', { name: 'Вернуть текстовый показ' });
    expect(toggle.textContent).toBe('Текст');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('Ctrl+H переключает форму и не уходит панели под окном', () => {
    let leaked = 0;
    const onHex = vi.fn();
    render(
      <div onKeyDown={() => { leaked += 1; }}>
        <PreviewDialog
          entry={{ name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 12 }}
          index={0}
          total={2}
          view={{ status: 'ready', bytes: utf8.encode('текст') }}
          mode="auto"
          hex={false}
          html={false}
          hexWidth={HEX_DEFAULT_WIDTH}
          onHex={onHex}
          onHexWidth={vi.fn()}
          onHtml={vi.fn()}
          onOpenLink={vi.fn()}
          onOpenUrl={async () => 'Адрес передан браузеру по умолчанию: https://e.ru/x'}
          onCopyHex={async () => true}
          onNext={vi.fn()}
          onPrev={vi.fn()}
          onReload={vi.fn()}
          onMode={vi.fn()}
          onLoadMore={vi.fn()}
          onClose={vi.fn()}
        />
      </div>,
    );
    fireEvent.keyDown(shell(), { key: 'h', ctrlKey: true });
    expect(onHex).toHaveBeenCalledTimes(1);
    expect(leaked).toBe(0);
  });

  it('плашка кодировки уступает место плашке формата', () => {
    renderDialog({ hex: true });
    expect(encoding()).toBeUndefined();
    expect(formatPlate()).toContain('формат: hex');
  });

  it('двоичное тело в hex получает строки байт, а не плашку отказа', () => {
    renderDialog({
      hex: true,
      html: false,
      view: { status: 'ready', bytes: Uint8Array.from([0x00, 0x01, 0x41]) },
    });
    expect(document.querySelector('[data-preview-binary]')).toBeNull();
    expect(hexRows()[0].textContent).toBe(`00000000  00 01 41${' '.repeat(39)}  ..A`);
  });

  it('окно hex ограничено 64 КиБ и называет срез', () => {
    renderDialog({ hex: true, view: { status: 'ready', bytes: new Uint8Array(65_552) } });
    expect(hexRows()).toHaveLength(4096);
    expect(hexNotice()).toBe(
      'hex показывает первые 65\u202f536 байт из 65\u202f552 — остальные байты догружаются в текстовом режиме',
    );
  });

  it('короткое тело в hex не получает плашку среза', () => {
    renderDialog({ hex: true, view: { status: 'ready', bytes: utf8.encode('ABCD') } });
    expect(hexRows()).toHaveLength(1);
    expect(hexNotice()).toBeUndefined();
  });

  it('прокрутка в hex не просит следующее окно байт', () => {
    const { onLoadMore } = renderDialog({ hex: true });
    fireEvent.scroll(bodyEl());
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('кнопки копирования появляются только в hex-форме', () => {
    renderDialog();
    expect(screen.queryByRole('button', { name: 'Скопировать выделение как текст' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Скопировать выделение как шестнадцатеричные символы' })).toBeNull();
  });

  it('обе донорские формы копирования доступны кнопкой', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: { status: 'ready', bytes: utf8.encode('ABCD') } });
    mockSelection('41 42', 0);
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать выделение как шестнадцатеричные символы' }));
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('41 42'));
    mockSelection('AB', 0);
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать выделение как текст' }));
    await waitFor(() => expect(onCopyHex).toHaveBeenLastCalledWith('AB'));
  });

  it('Ctrl+C копирует выделение текстом, Ctrl+Shift+C — шестнадцатеричными символами', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: { status: 'ready', bytes: utf8.encode('ABCD') } });
    mockSelection('41 42', 0);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('AB'));
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(onCopyHex).toHaveBeenLastCalledWith('41 42'));
  });

  it('успешное копирование названо числом байт и формой', async () => {
    renderDialog({ hex: true, view: { status: 'ready', bytes: utf8.encode('ABCD') } });
    mockSelection('41 42', 0);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(hexCopyPlate()?.textContent).toBeTruthy());
    expect(hexCopyPlate()?.getAttribute('data-preview-hex-copy')).toBe('ok');
    expect(hexCopyPlate()?.textContent).toBe(
      'в буфер обмена ОС скопировано 2 Б со смещения 00000000 — шестнадцатеричными символами',
    );
  });

  it('плашка называет смещение первой скопированной строки', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: { status: 'ready', bytes: new Uint8Array(32) } });
    // Строки из нулей в теле одинаковы, кроме колонки смещения: без якоря копия второй
    // строки неотличилась бы от копии первой, и проверка не видела бы разницы.
    mockSelection('00 00', 1);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('00 00'));
    expect(hexCopyPlate()?.textContent).toContain('со смещения 00000010');
  });

  it('в текстовом режиме Ctrl+C остаётся нативным копированием', async () => {
    const { onCopyHex } = renderDialog({ view: { status: 'ready', bytes: utf8.encode('ABCD') } });
    mockSelection('AB', null);
    // `fireEvent` возвращает `false`, когда обработчик снял действие нативного копирования:
    // в текстовом режиме окно не владеет `Ctrl+C`, и перехват молча ломал бы обычное
    // выделение мышью в теле.
    const native = fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(native).toBe(true);
    expect(onCopyHex).not.toHaveBeenCalled();
    expect(hexCopyPlate()).toBeNull();
  });

  it('плашка копирования не доживает до обратного включения hex-формы', async () => {
    const props = {
      entry: { name: 'notes.txt', path: 'D:\\notes\\a.txt', size: 2 },
      index: 0,
      total: 2,
      view: { status: 'ready' as const, bytes: utf8.encode('AB') },
      mode: 'auto' as const,
      hex: true,
      html: false,
      onNext: vi.fn(),
      onPrev: vi.fn(),
      onReload: vi.fn(),
      onMode: vi.fn(),
      onHex: vi.fn(),
      hexWidth: HEX_DEFAULT_WIDTH,
      onHexWidth: vi.fn(),
      onHtml: vi.fn(),
      onOpenLink: vi.fn(),
      onOpenUrl: async () => 'Адрес передан браузеру по умолчанию: https://e.ru/x',
      onCopyHex: async () => true,
      onLoadMore: vi.fn(),
      onClose: vi.fn(),
    };
    const { rerender } = render(<PreviewDialog {...props} />);
    mockSelection('41 42', 0);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(hexCopyPlate()?.textContent).toBeTruthy());
    rerender(<PreviewDialog {...props} hex={false} />);
    expect(hexCopyPlate()).toBeNull();
    // Обратное включение формы — новый показ: прежний результат копирования относится к
    // прошлому выделению, и плашка не должна возвращаться вместе со строками.
    rerender(<PreviewDialog {...props} hex={props.hex} />);
    expect(hexCopyPlate()).toBeNull();
  });

  it('пустое выделение не копируется и называется отказом', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: { status: 'ready', bytes: utf8.encode('ABCD') } });
    mockSelection('', 0);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(hexCopyPlate()?.textContent).toBeTruthy());
    expect(onCopyHex).not.toHaveBeenCalled();
    expect(hexCopyPlate()?.getAttribute('data-preview-hex-copy')).toBe('fail');
    expect(hexCopyPlate()?.textContent).toBe('Ничего не выделено: в буфер обмена ничего не пошло');
  });

  it('выделение не из hex-тела не копируется', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: { status: 'ready', bytes: utf8.encode('ABCD') } });
    mockSelection('ZZ ZZ', 0);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(hexCopyPlate()?.textContent).toBeTruthy());
    expect(onCopyHex).not.toHaveBeenCalled();
    expect(hexCopyPlate()?.textContent).toContain('копировать нечего');
  });

  it('отказ буфера обмена называется, а не скрывается', async () => {
    renderDialog({
      hex: true,
      html: false,
      view: { status: 'ready', bytes: utf8.encode('ABCD') },
      onCopyHex: async () => false,
    });
    mockSelection('41 42', 0);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(hexCopyPlate()?.textContent).toBeTruthy());
    expect(hexCopyPlate()?.getAttribute('data-preview-hex-copy')).toBe('fail');
    expect(hexCopyPlate()?.textContent).toBe('Буфер обмена ОС недоступен: копирование не удалось');
  });

  it('плашка копирования снимается при шаге по списку файлов', async () => {
    const props = {
      entry: { name: 'notes.txt', path: 'D:\\notes\\a.txt', size: 2 },
      index: 0,
      total: 2,
      view: { status: 'ready' as const, bytes: utf8.encode('AB') },
      mode: 'auto' as const,
      hex: true,
      html: false,
      onNext: vi.fn(),
      onPrev: vi.fn(),
      onReload: vi.fn(),
      onMode: vi.fn(),
      onHex: vi.fn(),
      hexWidth: HEX_DEFAULT_WIDTH,
      onHexWidth: vi.fn(),
      onHtml: vi.fn(),
      onOpenLink: vi.fn(),
      onOpenUrl: async () => 'Адрес передан браузеру по умолчанию: https://e.ru/x',
      onCopyHex: async () => true,
      onLoadMore: vi.fn(),
      onClose: vi.fn(),
    };
    const { rerender } = render(<PreviewDialog {...props} />);
    mockSelection('41 42', 0);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(hexCopyPlate()?.textContent).toBeTruthy());
    rerender(<PreviewDialog {...props} entry={{ ...props.entry, path: 'D:\\notes\\b.txt' }} />);
    expect(hexCopyPlate()).toBeNull();
  });

  it('подсказка внизу называет клавиши hex-формы', () => {
    renderDialog({ hex: true });
    expect(hint()).toContain('Ctrl+H — обратно в текст');
    expect(hint()).toContain('Ctrl+Shift+C');
    expect(hint()).toContain('Ctrl+A — выделить всё');
    expect(hint()).toContain('Shift+стрелки');
    expect(hint()).not.toContain('прокрутка вниз — догрузить');
  });
});

/// Клавиатурное выделение hex-тела (`Ctrl+A`, `Shift+стрелки`, `Home`/`End`): арифметику
/// интервалов считает слой и проверяет `hexdump.test.ts`, здесь проверяется то, чего слой
/// не видит, — перехват клавиш, подсветка в теле и выбор между клавиатурной и мышиной
/// формой на одном и том же копировании.
describe('клавиатурное выделение hex-тела (TC 3.1, #253 (в), шаг 5)', () => {
  const hexBodyEl = () => document.querySelector('[data-preview-hex]') as HTMLElement;
  const pickedNodes = () => Array.from(document.querySelectorAll('[data-hex-sel]'));
  const pickedText = () => pickedNodes().map((node) => node.textContent ?? '').join('\n');
  const bodyOf = (content: string) => ({ status: 'ready' as const, bytes: utf8.encode(content) });

  it('Ctrl+A подсвечивает всё показанное тело и копирует его целиком', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: bodyOf('ABCDEFGHIJKLMNOPQRST') });
    expect(pickedNodes()).toHaveLength(0);
    // `false` — окно забрало клавишу: без перехвата нативный select-all выделяет всю
    // оболочку, и копирование отвечало бы «выделение взято не из hex-тела».
    expect(fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true })).toBe(false);
    expect(pickedNodes()).toHaveLength(2);
    expect(pickedText()).toBe(Array.from(hexRows()).map((row) => row.textContent).join('\n'));
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('ABCDEFGHIJKLMNOP\nQRST'));
    expect(hexCopyPlate()?.textContent).toBe(
      'в буфер обмена ОС скопировано 20 Б со смещения 00000000 — текстом',
    );
    // Чужой модификатор клавишу не забирает: `Ctrl+Alt+A` у окна не занят, и окно не
    // должно молча гасить системное сочетание.
    expect(fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true, altKey: true })).toBe(true);
  });

  it('Shift+стрелки тянут выделение по одному знаку', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: bodyOf('ABCD') });
    for (let i = 0; i < 11; i += 1) {
      fireEvent.keyDown(shell(), { key: 'ArrowRight', shiftKey: true });
    }
    expect(pickedText()).toBe('00000000  4');
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('A'));
    expect(hexCopyPlate()?.textContent).toBe(
      'в буфер обмена ОС скопировано 1 Б со смещения 00000000 — текстом',
    );
  });

  it('выделение в колонке смещения называется отказом, а не пустой копией', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: bodyOf('ABCD') });
    fireEvent.keyDown(shell(), { key: 'ArrowRight', shiftKey: true });
    fireEvent.keyDown(shell(), { key: 'ArrowRight', shiftKey: true });
    expect(pickedText()).toBe('00');
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(hexCopyPlate()?.textContent).toBeTruthy());
    expect(onCopyHex).not.toHaveBeenCalled();
    expect(hexCopyPlate()?.getAttribute('data-preview-hex-copy')).toBe('fail');
    expect(hexCopyPlate()?.textContent).toBe(
      'В выделении нет байтов (колонка смещения или пустой хвост строки): копировать нечего',
    );
  });

  it('стрелка без Shift снимает выделение, и копирование зовёт отказ', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: bodyOf('ABCD') });
    fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true });
    fireEvent.keyDown(shell(), { key: 'ArrowRight' });
    expect(pickedNodes()).toHaveLength(0);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(hexCopyPlate()?.textContent).toBeTruthy());
    expect(onCopyHex).not.toHaveBeenCalled();
    expect(hexCopyPlate()?.textContent).toBe('Ничего не выделено: в буфер обмена ничего не пошло');
  });

  it('без клавиатурного выделения стрелки остаются нативной прокруткой тела', () => {
    renderDialog({ hex: true, view: bodyOf('ABCD') });
    expect(fireEvent.keyDown(shell(), { key: 'ArrowDown' })).toBe(true);
    expect(fireEvent.keyDown(shell(), { key: 'Home' })).toBe(true);
    // С активным выделением та же клавиша принадлежит курсору: у донора `Home` и стрелки
    // значат прокрутку только пока курсора нет.
    fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true });
    expect(fireEvent.keyDown(shell(), { key: 'ArrowDown' })).toBe(false);
    // `Ctrl+стрелка` — переход словами, это следующий шаг: окно её не забирает и выделение
    // не двигает.
    const before = pickedText();
    expect(fireEvent.keyDown(shell(), { key: 'ArrowRight', ctrlKey: true })).toBe(true);
    expect(pickedText()).toBe(before);
  });

  it('выделение через границу строк захватывает оба ряда и сохраняет перенос', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: bodyOf('ABCDEFGHIJKLMNOPQRST') });
    fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true });
    // Стрелка без Shift снимает выделение в курсор на его конце, а `Shift+ArrowUp` тянет
    // назад до столбца той же ширины — до 63-го знака первой строки.
    fireEvent.keyDown(shell(), { key: 'ArrowRight' });
    fireEvent.keyDown(shell(), { key: 'ArrowUp', shiftKey: true });
    expect(pickedNodes()).toHaveLength(2);
    expect(pickedText()).toBe(`${hexRows()[0].textContent?.slice(63)}\n${hexRows()[1].textContent}`);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('EFGHIJKLMNOP\nQRST'));
  });

  it('клик мышью снимает клавиатурное выделение, и копируется мышиное', async () => {
    const { onCopyHex } = renderDialog({ hex: true, view: bodyOf('ABCD') });
    fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true });
    expect(pickedNodes()).toHaveLength(1);
    fireEvent.pointerDown(hexBodyEl());
    expect(pickedNodes()).toHaveLength(0);
    mockSelection('42', 0);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('B'));
  });

  it('Ctrl+A на незагруженном hex-теле остаётся нативным', () => {
    renderDialog({ hex: true, view: { status: 'loading' } });
    expect(fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true })).toBe(true);
    expect(pickedNodes()).toHaveLength(0);
  });

  it('Ctrl+A в текстовом режиме остаётся нативным выделением окна', () => {
    renderDialog({ view: bodyOf('ABCD') });
    expect(fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true })).toBe(true);
    expect(pickedNodes()).toHaveLength(0);
  });

  it('выделение не доживает ни до шага по списку, ни до возврата в текст', () => {
    const props = {
      entry: { name: 'notes.txt', path: 'D:\\notes\\a.txt', size: 4 },
      index: 0,
      total: 2,
      view: bodyOf('ABCD'),
      mode: 'auto' as const,
      hex: true,
      html: false,
      onNext: vi.fn(),
      onPrev: vi.fn(),
      onReload: vi.fn(),
      onMode: vi.fn(),
      onHex: vi.fn(),
      hexWidth: HEX_DEFAULT_WIDTH,
      onHexWidth: vi.fn(),
      onHtml: vi.fn(),
      onOpenLink: vi.fn(),
      onOpenUrl: async () => 'Адрес передан браузеру по умолчанию: https://e.ru/x',
      onCopyHex: async () => true,
      onLoadMore: vi.fn(),
      onClose: vi.fn(),
    };
    const { rerender } = render(<PreviewDialog {...props} />);
    fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true });
    expect(pickedNodes()).toHaveLength(1);
    rerender(<PreviewDialog {...props} entry={{ ...props.entry, path: 'D:\\notes\\b.txt' }} />);
    expect(pickedNodes()).toHaveLength(0);
    // Обратное включение формы — новый показ: прежние позиции относятся к прошлому телу.
    rerender(<PreviewDialog {...props} entry={{ ...props.entry, path: 'D:\\notes\\a.txt' }} />);
    fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true });
    rerender(<PreviewDialog {...props} hex={false} />);
    rerender(<PreviewDialog {...props} hex={props.hex} />);
    expect(pickedNodes()).toHaveLength(0);
  });

  it('перечитка снимает выделение: те же позиции на новом теле значат другие байты', async () => {
    const props = {
      entry: { name: 'notes.txt', path: 'D:\\notes\\a.txt', size: 4 },
      index: 0,
      total: 2,
      view: bodyOf('ABCD'),
      mode: 'auto' as const,
      hex: true,
      html: false,
      onNext: vi.fn(),
      onPrev: vi.fn(),
      onReload: vi.fn(),
      onMode: vi.fn(),
      onHex: vi.fn(),
      hexWidth: HEX_DEFAULT_WIDTH,
      onHexWidth: vi.fn(),
      onHtml: vi.fn(),
      onOpenLink: vi.fn(),
      onOpenUrl: async () => 'Адрес передан браузеру по умолчанию: https://e.ru/x',
      onCopyHex: vi.fn().mockResolvedValue(true),
      onLoadMore: vi.fn(),
      onClose: vi.fn(),
    };
    const { rerender } = render(<PreviewDialog {...props} />);
    fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true });
    expect(pickedNodes()).toHaveLength(1);
    // `F2` перечитывает тот же путь: панель отдаёт другое тело, а подсветка осталась бы на
    // прежних числах — копирование унесло бы байты, которые пользователь не выбирал.
    rerender(<PreviewDialog {...props} view={bodyOf('ABCDEFGHIJKLMNOPQRST')} />);
    expect(pickedNodes()).toHaveLength(0);
    mockSelection('', null);
    fireEvent.keyDown(shell(), { key: 'c', ctrlKey: true });
    await waitFor(() => expect(hexCopyPlate()?.textContent).toBe(
      'Ничего не выделено: в буфер обмена ничего не пошло',
    ));
    expect(props.onCopyHex).not.toHaveBeenCalled();
  });
});

/// Растровый показ (TC 3.1, #253 (г) шаг 1). Арифметику зума, нюх подписей и формулировки
/// отказа проверяет `imagePreview.test.ts`; здесь проверяется то, чего слой не видит: что
/// окно берёт объект-URL из показанных байт, снимает его при смене тела, перехватывает
/// клавиши и колесо только на картинке и не оставляет пустое место вместо отказа декодера.
describe('растровые картинки и зум (TC 3.1, #253 (г) шаг 1)', () => {
  // В jsdom нет ни `URL.createObjectURL`, ни декодера картинок: `<img>` не загружается
  // сам и никогда не зовёт `load`/`error`. Без подставок окно падало бы на первом же
  // растре, и ни одна проверка не дошла бы до зума.
  let created: { url: string; type: string }[] = [];
  let revoked: string[] = [];

  beforeEach(() => {
    created = [];
    revoked = [];
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob) => {
        const url = `blob:preview/${created.length}`;
        created.push({ url, type: blob.type });
        return url;
      },
      revokeObjectURL: (url: string) => {
        revoked.push(url);
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const raster = (kind: 'png' | 'jpeg' | 'gif' | 'bmp' | 'webp', tail = 4) => {
    const head = kind === 'png'
      ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
      : kind === 'jpeg'
        ? [0xff, 0xd8, 0xff, 0xe0]
        : kind === 'gif'
          ? [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]
          : kind === 'bmp'
            ? [0x42, 0x4d, 0x00, 0x00]
            : [0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];
    // Хвост — нулевые байты: настоящий растр набит нулями, и слой считает такое тело
    // двоичным. Именно на этой смеси видно, что окно оставляет одно объяснение — картинку,
    // а не складывает под неё плашку «двоичный файл».
    return new Uint8Array([...head, ...Array.from({ length: tail }, () => 0x00)]);
  };

  const bodyOf = (bytes: Uint8Array, endReached = true) => ({
    status: 'ready' as const, bytes, endReached,
  });

  // Файл сознательно называется `.txt`: понюх идёт по первым байтам, и проверка не должна
  // подсказывать себе ответ расширением.
  const picture = (kind: 'png' | 'jpeg' | 'gif' | 'bmp' | 'webp' = 'png', tail = 4) => {
    const bytes = raster(kind, tail);
    return {
      bytes,
      view: bodyOf(bytes),
      entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: bytes.length },
    };
  };

  const renderPicture = (shot: ReturnType<typeof picture>, over = {}) => {
    const props = {
      entry: shot.entry,
      index: 0,
      total: 2,
      view: shot.view,
      mode: 'auto' as const,
      hex: false,
      html: false,
      onNext: vi.fn(),
      onPrev: vi.fn(),
      onReload: vi.fn(),
      onMode: vi.fn(),
      onHex: vi.fn(),
      hexWidth: HEX_DEFAULT_WIDTH,
      onHexWidth: vi.fn(),
      onHtml: vi.fn(),
      onOpenLink: vi.fn(),
      onOpenUrl: async () => 'Адрес передан браузеру по умолчанию: https://e.ru/x',
      onCopyHex: vi.fn().mockResolvedValue(true),
      onLoadMore: vi.fn(),
      onClose: vi.fn(),
      ...over,
    };
    return { props, ...render(<PreviewDialog {...props} />) };
  };

  const imageEl = () => document.querySelector('[data-preview-image] img') as HTMLImageElement | null;
  const refusal = () => document.querySelector('[data-preview-image-refusal]')?.textContent;
  const decodeError = () => document.querySelector('[data-preview-image-error]')?.textContent;
  const zoomPlate = () => document.querySelector('[data-preview-zoom]')?.textContent;

  const loadPicture = (width = 800, height = 600) => {
    const node = imageEl() as HTMLImageElement;
    Object.defineProperty(node, 'naturalWidth', { value: width, configurable: true });
    Object.defineProperty(node, 'naturalHeight', { value: height, configurable: true });
    fireEvent.load(node);
    return node;
  };

  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    act(() => {
      bodyEl().dispatchEvent(event);
    });
    return event;
  };

  it('целый растр становится картинкой, а не плашкой двоичного тела', () => {
    const shot = picture('png');
    const { unmount } = renderDialog({ entry: shot.entry, view: shot.view });
    const node = imageEl() as HTMLImageElement;
    expect(node).toBeTruthy();
    expect(node.getAttribute('src')).toBe('blob:preview/0');
    expect(node.getAttribute('alt')).toBe('Изображение notes.txt');
    // Тип объекта берётся из подписи в байтах: `.txt` в имени для движка ничего не значит.
    expect(created).toEqual([{ url: 'blob:preview/0', type: 'image/png' }]);
    expect(document.querySelector('[data-preview-binary]')).toBeNull();
    expect(document.querySelector('[data-preview-text]')).toBeNull();
    expect(refusal()).toBeUndefined();
    expect(status()).toBe('ready');
    unmount();
    // Каждый формат уходит движку со своим MIME. Общий «image/png» на jpeg и gif означал бы,
    // что окно отдаёт тело с чужой подписью: в браузере картинка либо не декодируется, либо
    // декодируется вопреки заявленному типу.
    const types = (['jpeg', 'gif', 'webp', 'bmp'] as const).map((kind) => {
      const other = picture(kind, 2);
      const { unmount: leave } = renderPicture(other);
      const type = created[created.length - 1]?.type;
      leave();
      return `${kind} → ${type}`;
    });
    expect(types).toEqual([
      'jpeg → image/jpeg',
      'gif → image/gif',
      'webp → image/webp',
      'bmp → image/bmp',
    ]);
  });

  it('плашка зума называет формат, размер картинки и коэффициент', () => {
    const shot = picture('jpeg');
    renderDialog({ entry: shot.entry, view: shot.view });
    expect(zoomPlate()).toBe('JPEG · размер неизвестен · 100 %');
    loadPicture(640, 480);
    expect(zoomPlate()).toBe('JPEG · 640×480 · 100 %');
  });

  it('клавиши + и − двигают процент по донорской лестнице и меняют размер', () => {
    const shot = picture('png');
    renderDialog({ entry: shot.entry, view: shot.view });
    const node = loadPicture(800, 600);
    expect(node.style.width).toBe('800px');
    expect(fireEvent.keyDown(shell(), { key: '+' })).toBe(false);
    expect(zoomPlate()).toBe('PNG · 800×600 · 150 %');
    expect(node.style.width).toBe('1200px');
    // `=` — та же клавиша на основной строке без Shift: донорский вход, а не опечатка.
    fireEvent.keyDown(shell(), { key: '=' });
    expect(zoomPlate()).toBe('PNG · 800×600 · 200 %');
    fireEvent.keyDown(shell(), { key: '-' });
    expect(zoomPlate()).toBe('PNG · 800×600 · 150 %');
    expect(node.style.height).toBe('900px');
  });

  it('клавиши цифровой клавиатуры Add и Subtract дают тот же зум', () => {
    const shot = picture('bmp');
    renderDialog({ entry: shot.entry, view: shot.view });
    loadPicture(320, 200);
    fireEvent.keyDown(shell(), { key: 'Add' });
    expect(zoomPlate()).toBe('BMP · 320×200 · 150 %');
    fireEvent.keyDown(shell(), { key: 'Subtract' });
    expect(zoomPlate()).toBe('BMP · 320×200 · 100 %');
  });

  it('за краями лестницы процент не меняется, и картинка не растёт в никуда', () => {
    const shot = picture('gif');
    renderDialog({ entry: shot.entry, view: shot.view });
    const node = loadPicture(100, 100);
    fireEvent.keyDown(shell(), { key: '-' });
    expect(zoomPlate()).toBe('GIF · 100×100 · 75 %');
    for (let i = 0; i < 4; i += 1) fireEvent.keyDown(shell(), { key: '-' });
    expect(zoomPlate()).toBe('GIF · 100×100 · 25 %');
    expect(node.style.width).toBe('25px');
    fireEvent.keyDown(shell(), { key: '-' });
    expect(zoomPlate()).toBe('GIF · 100×100 · 25 %');
  });

  it('Ctrl+0 сбрасывает зум, а цифра без Ctrl остаётся выбором кодировки', () => {
    const shot = picture('gif');
    const { onMode } = renderDialog({ entry: shot.entry, view: shot.view });
    loadPicture(320, 200);
    fireEvent.keyDown(shell(), { key: '+' });
    expect(zoomPlate()).toBe('GIF · 320×200 · 150 %');
    expect(fireEvent.keyDown(shell(), { key: '0', ctrlKey: true })).toBe(false);
    expect(zoomPlate()).toBe('GIF · 320×200 · 100 %');
    expect(onMode).not.toHaveBeenCalled();
    // Без Ctrl та же цифра — донорский выбор кодировки: на картинке его снимать нельзя.
    fireEvent.keyDown(shell(), { key: '0' });
    expect(onMode).toHaveBeenCalledWith('auto');
    expect(zoomPlate()).toBe('GIF · 320×200 · 100 %');
  });

  it('Ctrl+колесо двигает зум и гасит прокрутку, колесо без Ctrl остаётся прокруткой', () => {
    const shot = picture('png');
    renderDialog({ entry: shot.entry, view: shot.view });
    const node = loadPicture(800, 600);
    expect(wheel({ deltaY: -120, ctrlKey: true }).defaultPrevented).toBe(true);
    expect(zoomPlate()).toBe('PNG · 800×600 · 150 %');
    expect(wheel({ deltaY: 120, ctrlKey: true }).defaultPrevented).toBe(true);
    expect(zoomPlate()).toBe('PNG · 800×600 · 100 %');
    // Ход без Ctrl — обычная прокрутка: окно не имеет права её перехватывать.
    expect(wheel({ deltaY: -120 }).defaultPrevented).toBe(false);
    expect(zoomPlate()).toBe('PNG · 800×600 · 100 %');
    expect(node.style.width).toBe('800px');
    // Нулевой ход — не жест.
    expect(wheel({ deltaY: 0, ctrlKey: true }).defaultPrevented).toBe(false);
  });

  it('картинка не догружается: прокрутка тела не просит следующее окно байт', () => {
    const shot = picture('webp');
    const { onLoadMore } = renderDialog({ entry: shot.entry, view: shot.view });
    loadPicture(400, 300);
    fireEvent.scroll(bodyEl());
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('обрезанный по потолку растр не показывается, а отказ назван числами', () => {
    renderDialog({
      entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 1024 },
      view: bodyOf(raster('png', 4), false),
    });
    expect(imageEl()).toBeNull();
    expect(refusal()).toBe(
      'PNG: прочитано 12 Б из 1.00 КиБ — целый файл в потолок чтения 2.00 МиБ не влез',
    );
    // Двоичная плашка уступает: отказ уже назвал формат и причину, вторая противоречила бы.
    expect(document.querySelector('[data-preview-binary]')).toBeNull();
    expect(hint()).not.toContain('зум по донорской лестнице');
  });

  it('растр без размера и без подтверждения конца называется отказом, а не половинкой', () => {
    renderDialog({
      entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: null },
      view: { status: 'ready', bytes: raster('bmp') },
    });
    expect(imageEl()).toBeNull();
    expect(refusal()).toBe(
      'BMP: размер объекта неизвестен, а чтение не подтверждено до конца — показываем только целые файлы',
    );
    expect(created).toEqual([]);
  });

  it('отказ декодера называется плашкой, а не пустым местом в теле', () => {
    const shot = picture('jpeg');
    renderDialog({ entry: shot.entry, view: shot.view });
    fireEvent.error(imageEl() as HTMLImageElement);
    expect(imageEl()).toBeNull();
    expect(decodeError()).toBe(
      'Декодер браузера не смог разобрать эти байты. Подпись JPEG, прочитано 8 Б.',
    );
    // Плашка зума исчезает вместе с картинкой: «100 %» на том, чего нет, было бы обещанием.
    expect(zoomPlate()).toBeUndefined();
    expect(refusal()).toBeUndefined();
  });

  it('шаг по списку снимает картинку предыдущего файла и освобождает её адрес', () => {
    const shot = picture('png');
    const { props, rerender } = renderPicture(shot);
    loadPicture(640, 480);
    fireEvent.keyDown(shell(), { key: '+' });
    expect(zoomPlate()).toBe('PNG · 640×480 · 150 %');
    // Отказ декодера относится к одной картинке: перенесённый на следующий файл, он оставил
    // бы весь перебор списка «битым» — поэтому шаг проверяется именно с ним.
    fireEvent.error(imageEl() as HTMLImageElement);
    expect(decodeError()).toContain('Подпись PNG');
    const other = picture('gif', 8);
    rerender(<PreviewDialog {...props} entry={{ ...props.entry, path: 'D:\\notes\\other.gif' }} view={other.view} />);
    expect(revoked).toEqual(['blob:preview/0']);
    expect(created.map((item) => item.url)).toEqual(['blob:preview/0', 'blob:preview/1']);
    expect((imageEl() as HTMLImageElement).getAttribute('src')).toBe('blob:preview/1');
    expect(decodeError()).toBeUndefined();
    // Новый показ начинается со ста процентов: прежний коэффициент относился к другой картинке.
    expect(zoomPlate()).toBe('GIF · размер неизвестен · 100 %');
  });

  it('перечитка того же файла сбрасывает зум: показ начинается заново', () => {
    const shot = picture('png');
    const { props, rerender } = renderPicture(shot);
    loadPicture(800, 600);
    fireEvent.keyDown(shell(), { key: '+' });
    expect(zoomPlate()).toBe('PNG · 800×600 · 150 %');
    rerender(<PreviewDialog {...props} view={bodyOf(shot.bytes)} />);
    expect(zoomPlate()).toBe('PNG · размер неизвестен · 100 %');
  });

  it('hex-форма остаётся hex-формой и на растре: картинки в ней нет', () => {
    const shot = picture('png');
    renderDialog({ entry: shot.entry, view: shot.view, hex: true });
    expect(document.querySelector('[data-preview-hex]')).toBeTruthy();
    expect(imageEl()).toBeNull();
    expect(zoomPlate()).toBeUndefined();
    expect(created).toEqual([]);
  });

  it('WMF остаётся двоичной плашкой: донор снял его из-за дыры в Windows', () => {
    const bytes = new Uint8Array([0xd7, 0xcd, 0xc6, 0x9a, 0x00, 0x00, 0x00, 0x00, 0x00]);
    renderDialog({
      entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: bytes.length },
      view: bodyOf(bytes),
    });
    expect(imageEl()).toBeNull();
    expect(refusal()).toBeUndefined();
    expect(document.querySelector('[data-preview-binary]')).toBeTruthy();
  });

  it('подсказка внизу называет клавиши зума на картинке и молчит о них в тексте', () => {
    const shot = picture('png');
    const { container } = renderDialog({ entry: shot.entry, view: shot.view });
    const hintOf = (root: HTMLElement) => Array.from(root.querySelectorAll('p'))
      .find((node) => node.textContent?.startsWith('Esc или q'))?.textContent;
    expect(hintOf(container)).toContain('+ и − — зум по донорской лестнице');
    const plainShot = renderDialog();
    expect(hintOf(plainShot.container)).not.toContain('зум по донорской');
    expect(hintOf(plainShot.container)).toContain('Ctrl+M — HTML без тегов');
  });
});

describe('показ HTML без тегов (TC 3.1, #253 (д) шаг 1)', () => {
  const markup = '<p>Смотри <a href="b.html">сюда</a> и <a href="https://e.ru/x">сайт</a>.</p>';
  const htmlBody = () => document.querySelector('[data-preview-html-body]')?.textContent;
  const htmlPlate = () => document.querySelector('[data-preview-html]')?.textContent;
  const charsetPlate = () => document.querySelector('[data-preview-html-charset]')?.textContent;
  const notice = () => document.querySelector('[data-preview-html-notice]')?.textContent;

  it('выключенный режим показывает теги и не плодит плашек', () => {
    renderDialog({ view: readyView(markup) });
    expect(text()).toBe(markup);
    expect(htmlBody()).toBeUndefined();
    expect(htmlPlate()).toBeUndefined();
  });

  it('кнопка режима имеет доступное имя, состояние и зовёт onHtml', () => {
    const { onHtml } = renderDialog({ view: readyView(markup) });
    const button = screen.getByRole('button', { name: 'Показать HTML без тегов' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.getAttribute('title')).toBe('HTML без тегов (Ctrl+M)');
    fireEvent.click(button);
    expect(onHtml).toHaveBeenCalledTimes(1);
  });

  it('включённый режим показывает снятый текст и держит ссылки кликабельными', () => {
    renderDialog({ view: readyView(markup), html: true });
    expect(htmlBody()).toBe('Смотри сюда и сайт.');
    expect(document.querySelector('[data-preview-text]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ссылка (файл): b.html' }).textContent).toBe('сюда');
    expect(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }).textContent).toBe('сайт');
  });

  it('плашка режима считает снятые теги и ссылки', () => {
    renderDialog({ view: readyView(markup), html: true });
    expect(htmlPlate()).toContain('снято 6 тегов');
    expect(htmlPlate()).toContain('ссылок 2');
  });

  it('Ctrl+M принадлежит окну и зовёт onHtml, а не onHex', () => {
    const { onHtml, onHex } = renderDialog({ view: readyView(markup) });
    fireEvent.keyDown(shell(), { key: 'm', ctrlKey: true });
    expect(onHtml).toHaveBeenCalledTimes(1);
    expect(onHex).not.toHaveBeenCalled();
  });

  it('hex и HTML не показываются одновременно: план считается только над текстом', () => {
    renderDialog({ view: readyView(markup), html: true, hex: true });
    expect(htmlBody()).toBeUndefined();
    expect(htmlPlate()).toBeUndefined();
    expect(document.querySelector('[data-preview-hex]')).not.toBeNull();
  });

  it('текст без разметки остаётся обычным показом с названной причиной', () => {
    renderDialog({ view: readyView('обычный текст'), html: true });
    expect(text()).toBe('обычный текст');
    expect(htmlBody()).toBeUndefined();
    expect(htmlPlate()).toContain('разметки в показанном теле нет');
  });

  it('двоичное тело остаётся плашкой двоичного файла, а не HTML-показом', () => {
    const bytes = new Uint8Array([...utf8.encode('<p>а</p>'), 0, ...utf8.encode('<b>в</b>')]);
    renderDialog({ view: { status: 'ready', bytes }, html: true });
    expect(document.querySelector('[data-preview-binary]')).not.toBeNull();
    expect(htmlBody()).toBeUndefined();
    expect(htmlPlate()).toBeUndefined();
  });

  it('клик по файловой ссылке отдаёт панели разрешённый путь и не оставляет плашки', () => {
    const { onOpenLink } = renderDialog({ view: readyView(markup), html: true });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (файл): b.html' }));
    expect(onOpenLink).toHaveBeenCalledTimes(1);
    expect(onOpenLink).toHaveBeenCalledWith('D:\\notes\\b.html');
    expect(notice()).toBeUndefined();
  });

  it('внешняя ссылка не зовёт панель, а уходит системе адресом из разметки', async () => {
    const { onOpenLink, onOpenUrl } = renderDialog({ view: readyView(markup), html: true });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    expect(onOpenLink).not.toHaveBeenCalled();
    expect(onOpenUrl).toHaveBeenCalledTimes(1);
    expect(onOpenUrl).toHaveBeenCalledWith('https://e.ru/x');
    // Пока оболочка отвечает, окно не молчит: плашка называет действие, а ответ системы
    // заменяет его своим текстом.
    expect(notice()).toBe('Открываю сайт: https://e.ru/x');
    await waitFor(() =>
      expect(notice()).toBe('Адрес передан браузеру по умолчанию: https://e.ru/x'),
    );
  });

  it('почтовая ссылка уходит системе тем же порядком', async () => {
    const { onOpenLink, onOpenUrl } = renderDialog({
      view: readyView('<p><a href="mailto:a@b.c">письмо</a></p>'),
      html: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (почта): mailto:a@b.c' }));
    expect(onOpenLink).not.toHaveBeenCalled();
    expect(onOpenUrl).toHaveBeenCalledWith('mailto:a@b.c');
    expect(notice()).toBe('Открываю почту: mailto:a@b.c');
  });

  it('отказ системы показан адресом и её причиной', async () => {
    const onOpenUrl = vi
      .fn()
      .mockRejectedValue(new Error('программа сайта отказала (1): нет приложения для схемы'));
    renderDialog({ view: readyView(markup), html: true, onOpenUrl });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    await waitFor(() =>
      expect(notice()).toBe(
        'Сайт https://e.ru/x не открыт: программа сайта отказала (1): нет приложения для схемы',
      ),
    );
  });

  // Ответ оболочки приходит позже клика: смена файла обязана сбросить и плашку, и идущий
  // ответ, иначе окно вернулось бы с текстом прежней ссылки над другим телом.
  it('запоздалый ответ системы не возвращается под другим файлом', async () => {
    let settle: (text: string) => void = () => {};
    const onOpenUrl = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          settle = resolve;
        }),
    );
    const { rerenderProps } = renderDialog({ view: readyView(markup), html: true, onOpenUrl });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    expect(notice()).toBe('Открываю сайт: https://e.ru/x');
    rerenderProps({ entry: { name: 'other.html', path: 'D:\\notes\\other.html', size: 40 } });
    expect(notice()).toBeUndefined();
    settle('Адрес передан браузеру по умолчанию: https://e.ru/x');
    // Отрицательная проверка не терпит `waitFor`: тот проверяет условие в первом же такте,
    // а ответ ссылки приходит микрозадачей позже. Без сброса микрозадач проверка прошла бы
    // и при снятой охране номера.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(notice()).toBeUndefined();
  });

  // Отказ приходит той же цепочкой, что и успех, и охраняется отдельно: без проверки
  // номера под другим файлом показалась бы чужая ошибка.
  it('запоздалый отказ не возвращается под другим файлом', async () => {
    let reject: (error: unknown) => void = () => {};
    const onOpenUrl = vi.fn(
      () =>
        new Promise<string>((_resolve, fail) => {
          reject = fail;
        }),
    );
    const { rerenderProps } = renderDialog({ view: readyView(markup), html: true, onOpenUrl });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    expect(notice()).toBe('Открываю сайт: https://e.ru/x');
    rerenderProps({ entry: { name: 'other.html', path: 'D:\\notes\\other.html', size: 40 } });
    expect(notice()).toBeUndefined();
    reject(new Error('программа сайта отказала (1): нет приложения для схемы'));
    // Та же причина, что у успеха: отказ — отдельная ветка, и её охрана проверяется
    // сброшенными микрозадачами, а не первым тактом `waitFor`.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(notice()).toBeUndefined();
  });

  it('второй клик по другой ссылке не ждёт ответа прежней', async () => {
    let first: (text: string) => void = () => {};
    const onOpenUrl = vi.fn(
      (url: string) =>
        new Promise<string>((resolve) => {
          if (url === 'https://e.ru/x') first = resolve;
          else resolve('Адрес передан почтовой программе: mailto:a@b.c');
        }),
    );
    const page = '<a href="https://e.ru/x">в</a> <a href="mailto:a@b.c">п</a>';
    renderDialog({ view: readyView(page), html: true, onOpenUrl });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (почта): mailto:a@b.c' }));
    await waitFor(() => expect(notice()).toBe('Адрес передан почтовой программе: mailto:a@b.c'));
    first('Адрес передан браузеру по умолчанию: https://e.ru/x');
    // Ответ прежней ссылки не имеет права заменить плашку второй: проверка обязана дождаться
    // микрозадач, иначе она засчитала бы зелёный до того, как запоздалый ответ дойдёт до окна.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(notice()).toBe('Адрес передан почтовой программе: mailto:a@b.c');
  });

  it('якорь и недоступные схемы называются каждая своим текстом', () => {
    const page = '<a href="#top">я</a> <a href="javascript:x">с</a> <a href="/z">к</a>';
    const { onOpenUrl } = renderDialog({ view: readyView(page), html: true });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (якорь): #top' }));
    expect(notice()).toContain('Якорь #top');
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (иное): javascript:x' }));
    expect(notice()).toContain('Схема javascript:');
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (иное): /z' }));
    expect(notice()).toContain('от корня сайта');
    expect(onOpenUrl).not.toHaveBeenCalled();
  });

  it('плашка отказа снимается кликом по файловой ссылке и сменой файла', () => {
    const { onOpenLink, rerenderProps } = renderDialog({ view: readyView(markup), html: true });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    expect(notice()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (файл): b.html' }));
    expect(onOpenLink).toHaveBeenCalledTimes(1);
    expect(notice()).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    expect(notice()).toBeTruthy();
    rerenderProps({ entry: { name: 'other.html', path: 'D:\\notes\\other.html', size: 40 } });
    expect(notice()).toBeUndefined();
  });

  // Ответ ссылки относится к форме, а не к файлу: вернуться в неё — значит увидеть тело,
  // а не прошлый отказ. Эффект сброса висит на флагах режима, и это его проверка.
  it('плашка отказа не возвращается при повторном включении HTML-формы и hex', () => {
    const { rerenderProps } = renderDialog({ view: readyView(markup), html: true });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    expect(notice()).toBeTruthy();
    rerenderProps({ html: false });
    rerenderProps({ html: true });
    expect(notice()).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка (сайт): https://e.ru/x' }));
    expect(notice()).toBeTruthy();
    rerenderProps({ hex: true });
    rerenderProps({ hex: false });
    expect(notice()).toBeUndefined();
  });

  it('кодировка из meta называется и предлагается кнопкой, если страница есть в списке', () => {
    const { onMode } = renderDialog({
      view: readyView('<html><head><meta charset="cp1251"></head><body><p>Текст</p></body></html>'),
      html: true,
      mode: 'utf-8',
    });
    expect(charsetPlate()).toContain('декодировано иначе');
    fireEvent.click(screen.getByRole('button', { name: 'Показать тело в кодировке из разметки: windows-1251' }));
    expect(onMode).toHaveBeenCalledWith('windows-1251');
  });

  it('совпавшая с показом кодировка не предлагает кнопку', () => {
    renderDialog({ view: readyView('<meta charset="utf-8"><p>Текст</p>'), html: true, mode: 'utf-8' });
    expect(charsetPlate()).toContain('Кодировка из разметки: utf-8');
    expect(document.querySelector('[data-preview-html-charset-apply]')).toBeNull();
  });

  it('чужая страница названа, но переключения не предлагается', () => {
    renderDialog({ view: readyView('<meta charset="iso-8859-1"><p>Текст</p>'), html: true });
    expect(charsetPlate()).toContain('такой страницы в списке окна нет');
    expect(document.querySelector('[data-preview-html-charset-apply]')).toBeNull();
  });

  it('в HTML-показе прокрутка к концу тела продолжает догрузку', () => {
    const { onLoadMore } = renderDialog({ view: readyView(markup), html: true });
    const body = document.querySelector('[data-preview-body]') as HTMLElement;
    Object.defineProperty(body, 'scrollTop', { configurable: true, value: 100 });
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 420 });
    fireEvent.scroll(body);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});

/// Меню правого клика в hex-теле (TC 3.1, #253 (в) шаг 1). Наличие выделения, порядок
/// глаголов и формулировки отказа проверяет `hexMenu.test.ts`; здесь проверяется то, чего
/// слой не видит: что окно раскрывает меню по клику именно в теле, держит снимок выделения,
/// отдаёт `Esc` меню, а не окну, и не отдаёт правый клик панели под окном.
describe('меню правого клика в hex-теле (TC 3.1, #253 (в) шаг 1)', () => {
  const hexBody = () => document.querySelector('[data-preview-hex]') as HTMLElement;
  const menu = () => screen.queryByRole('menu');
  const items = () => screen.getAllByRole('menuitem') as HTMLButtonElement[];
  const item = (name: RegExp) => screen.getByRole('menuitem', { name }) as HTMLButtonElement;
  const rightClick = (el: HTMLElement) => {
    // Настоящий правый клик — это и `pointerdown`, и `contextmenu`: по первому тело
    // снимало бы клавиатурное выделение, и проверка должна ловить именно такую пару.
    fireEvent.pointerDown(el, { button: 2, clientX: 120, clientY: 64 });
    return fireEvent.contextMenu(el, { clientX: 120, clientY: 64 });
  };
  const hexBytes = () => ({ hex: true, view: { status: 'ready' as const, bytes: utf8.encode('ABCD') } });

  it('правый клик по телу раскрывает меню с тремя донорскими глаголами', () => {
    renderDialog(hexBytes());
    mockSelection('41 42', 0);
    expect(menu()).toBeNull();
    rightClick(hexBody());
    expect(items()).toHaveLength(3);
    expect(item(/как текст/).textContent).toContain('Ctrl+C');
    expect(item(/шестнадцатеричными символами/).textContent).toContain('Ctrl+Shift+C');
  });

  it('меню забирает правый клик себе и не оставляет нативное меню вебвью', () => {
    renderDialog(hexBytes());
    mockSelection('41 42', 0);
    // `fireEvent` возвращает `false`, когда обработчик снял действие по умолчанию: без
    // `preventDefault` под своим меню окно подняло бы системное меню браузера.
    expect(rightClick(hexBody())).toBe(false);
    expect(menu()).not.toBeNull();
  });

  it('в текстовом показе правый клик меню не раскрывает', () => {
    renderDialog({ view: { status: 'ready', bytes: utf8.encode('ABCD') } });
    rightClick(document.querySelector('[data-preview-text]') as HTMLElement);
    expect(menu()).toBeNull();
  });

  it('без выделения пункты неактивны, а причину называет плашка', async () => {
    const { onCopyHex } = renderDialog(hexBytes());
    mockSelection('', 0);
    rightClick(hexBody());
    expect(items().map((node) => node.disabled)).toEqual([true, true, true]);
    // Текст отказа принадлежит плашке, а не правой колонке пункта: иначе в меню было бы
    // три одинаковых длинных строки вместо трёх глаголов.
    expect(items().every((node) => !node.textContent?.includes('Ничего не выделено'))).toBe(true);
    expect(items().every((node) => !node.textContent?.includes('копировать нечего'))).toBe(true);
    expect(hexCopyPlate()?.getAttribute('data-preview-hex-copy')).toBe('fail');
    expect(hexCopyPlate()?.textContent).toBe('Ничего не выделено: в буфер обмена ничего не пошло');
    await act(async () => {
      await Promise.resolve();
    });
    expect(onCopyHex).not.toHaveBeenCalled();
  });

  it('выделение вне hex-тела отказывает другими словами', () => {
    renderDialog(hexBytes());
    mockSelection('Просмотр', null);
    rightClick(hexBody());
    expect(items().map((node) => node.disabled)).toEqual([true, true, true]);
    expect(hexCopyPlate()?.textContent).toContain('не из hex-тела');
    expect(items().every((node) => !node.textContent?.includes('не из hex-тела'))).toBe(true);
  });

  it('пункт «как текст» копирует снимок, даже когда вебвью уже сбросило выделение', async () => {
    const { onCopyHex } = renderDialog(hexBytes());
    mockSelection('41 42', 0);
    rightClick(hexBody());
    // Клик по пункту меню в настоящем браузере снимает нативное выделение до того, как
    // до него дойдёт `onClick`: окно обязано копировать то, что показало в самих пунктах.
    mockSelection('', null);
    fireEvent.click(item(/как текст/));
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('AB'));
    expect(menu()).toBeNull();
  });

  it('пункт «шестнадцатеричными символами» отдаёт hex-форму', async () => {
    const { onCopyHex } = renderDialog(hexBytes());
    mockSelection('41 42', 0);
    rightClick(hexBody());
    fireEvent.click(item(/шестнадцатеричными символами/));
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('41 42'));
    expect(hexCopyPlate()?.textContent).toContain('шестнадцатеричными символами');
  });

  it('пункт меню держит номер строки-якоря: копия второй строки называет её смещение', async () => {
    // Строки из нулей в теле различаются только колонкой смещения, поэтому снимок без
    // номера строки скопировал бы первую строку вместо второй — и молча.
    const { onCopyHex } = renderDialog({ hex: true, view: { status: 'ready', bytes: new Uint8Array(32) } });
    mockSelection('00 00', 1);
    rightClick(hexBody());
    mockSelection('', null);
    fireEvent.click(item(/шестнадцатеричными символами/));
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('00 00'));
    expect(hexCopyPlate()?.textContent).toContain('со смещения 00000010');
  });

  it('выделение через границу строк копируется байтами обеих строк', async () => {
    const { onCopyHex } = renderDialog({
      hex: true,
      view: { status: 'ready', bytes: utf8.encode('ABCDEFGHIJKLMNOPQRSTUVWXYZ') },
    });
    const rows = Array.from(document.querySelectorAll('[data-hex-row]')).map((node) => node.textContent ?? '');
    expect(rows).toHaveLength(2);
    // Мышь тянет выделение через перенос строки, и `toString()` отдаёт обе строки сразу:
    // окно обязано разложить их по рядам, а не искать совпадение в одной строке.
    mockSelection(`${rows[0]}\n${rows[1]}`, 0);
    rightClick(hexBody());
    fireEvent.click(item(/как текст/));
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('ABCDEFGHIJKLMNOP\nQRSTUVWXYZ'));
  });

  it('правый клик не снимает клавиатурное выделение, а «Снять выделение» снимает', async () => {
    const { onCopyHex } = renderDialog(hexBytes());
    clearedSelection = [];
    mockSelection('', null);
    fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true });
    expect(document.querySelector('[data-hex-sel]')).not.toBeNull();
    rightClick(hexBody());
    expect(document.querySelector('[data-hex-sel]')).not.toBeNull();
    expect(items()[0]?.disabled).toBe(false);
    fireEvent.click(item(/Снять выделение/));
    expect(document.querySelector('[data-hex-sel]')).toBeNull();
    expect(clearedSelection).toHaveLength(1);
    await act(async () => {
      await Promise.resolve();
    });
    expect(onCopyHex).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
  });

  it('первый Esc закрывает меню, второй — окно', () => {
    const { onClose } = renderDialog(hexBytes());
    mockSelection('41 42', 0);
    rightClick(hexBody());
    fireEvent.keyDown(shell(), { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(shell(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Esc с фокусом на пункте закрывает меню и не трогает окно', () => {
    const { onClose } = renderDialog(hexBytes());
    mockSelection('41 42', 0);
    rightClick(hexBody());
    fireEvent.keyDown(items()[0] as HTMLElement, { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('клик мимо тела закрывает меню, окно остаётся', () => {
    const { onClose } = renderDialog(hexBytes());
    mockSelection('41 42', 0);
    rightClick(hexBody());
    fireEvent.pointerDown(document.body, { button: 0 });
    expect(menu()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('шаг по списку файлов закрывает меню со снимком старого тела', async () => {
    const { onCopyHex, rerenderProps } = renderDialog(hexBytes());
    mockSelection('41 42', 0);
    rightClick(hexBody());
    rerenderProps({ entry: { name: 'other.txt', path: 'D:\notes\other.txt', size: 4 } });
    expect(menu()).toBeNull();
    mockSelection('', null);
    await act(async () => {
      await Promise.resolve();
    });
    expect(onCopyHex).not.toHaveBeenCalled();
  });

  it('правый клик по телу не уходит панели под окном', () => {
    let leaked = 0;
    render(
      <div onContextMenu={() => { leaked += 1; }}>
        <PreviewDialog
          entry={{ name: 'notes.txt', path: 'D:\notes\notes.txt', size: 4 }}
          index={0}
          total={2}
          view={{ status: 'ready', bytes: utf8.encode('ABCD') }}
          mode="auto"
          hex={true}
          html={false}
          hexWidth={HEX_DEFAULT_WIDTH}
          onNext={vi.fn()}
          onPrev={vi.fn()}
          onReload={vi.fn()}
          onMode={vi.fn()}
          onHex={vi.fn()}
          onHexWidth={vi.fn()}
          onHtml={vi.fn()}
          onOpenLink={vi.fn()}
          onOpenUrl={async () => 'ок'}
          onCopyHex={async () => true}
          onLoadMore={vi.fn()}
          onClose={vi.fn()}
        />
      </div>,
    );
    mockSelection('41 42', 0);
    rightClick(hexBody());
    expect(leaked).toBe(0);
    expect(menu()).not.toBeNull();
  });

  it('подсказка окна называет правый клик наравне с клавишами копирования', () => {
    renderDialog(hexBytes());
    expect(hint()).toContain('правый клик по телу — меню тех же глаголов');
  });
});

/// Ширина hex-строки в окне (TC 3.1, #253 (в), шаг 2). Раскладку тела считает слой
/// (`hexdump.test.ts`); здесь проверяется то, что видит пользователь: кнопки в подвале,
/// их доступные имена, передача выбора панели и снятие выделения при смене ширины.
describe('ширина hex-строки в окне (TC 3.1, #253 (в), шаг 2)', () => {
  const ramp = (n: number) => Uint8Array.from(Array.from({ length: n }, (_, i) => i));
  const hexAt = (bytes: Uint8Array, width: HexWidth) => ({
    hex: true,
    hexWidth: width,
    view: { status: 'ready' as const, bytes },
  });
  const chips = () => screen.getAllByRole('button', { name: /^Ширина hex-строки/ });
  const rows = () => Array.from(document.querySelectorAll('[data-hex-row]')).map((node) => node.textContent ?? '');
  const picked = () => document.querySelectorAll('[data-hex-sel]');

  it('в hex-подвале четыре донорские ширины, текущая нажата', () => {
    renderDialog(hexAt(ramp(40), 16));
    expect(chips().map((chip) => chip.textContent)).toEqual(['8', '16', '24', '32']);
    expect(chips().map((chip) => chip.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false']);
  });

  it('кнопка отдаёт панели свою ширину и не трогает соседние', () => {
    const { onHexWidth } = renderDialog(hexAt(ramp(40), 16));
    fireEvent.click(screen.getByRole('button', { name: 'Ширина hex-строки: 24 байта' }));
    expect(onHexWidth).toHaveBeenCalledTimes(1);
    expect(onHexWidth).toHaveBeenCalledWith(24);
  });

  it('тело перестраивается по переданной ширине', () => {
    renderDialog(hexAt(ramp(64), 32));
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toHaveLength(hexGeom(32).rowLength);
    expect(rows()[1].slice(0, 8)).toBe('00000020');
  });

  it('в текстовом показе кнопок ширины нет', () => {
    renderDialog({ view: { status: 'ready', bytes: utf8.encode('текст') } });
    expect(screen.queryByRole('button', { name: /^Ширина hex-строки/ })).toBeNull();
  });

  it('смена ширины снимает клавиатурное выделение: позиции старого тела недействительны', () => {
    const { rerenderProps } = renderDialog(hexAt(ramp(48), 8));
    fireEvent.keyDown(shell(), { key: 'a', ctrlKey: true });
    expect(picked().length).toBeGreaterThan(0);
    // Строки стали другой длины — те же номера знаков указывали бы на чужие байты,
    // поэтому окно обязано остаться без выделения, а не дорисовать его к новому телу.
    rerenderProps({ hexWidth: 24 });
    expect(picked()).toHaveLength(0);
  });

  it('копия при узкой строке называет смещение своей строки', async () => {
    const { onCopyHex } = renderDialog(hexAt(ramp(48), 8));
    const geom = hexGeom(8);
    mockSelection(rows()[1].slice(geom.hexCol, geom.hexCol + 23), 1);
    fireEvent.click(screen.getByRole('button', { name: /шестнадцатеричные символы/ }));
    await waitFor(() => expect(onCopyHex).toHaveBeenCalledWith('08 09 0A 0B 0C 0D 0E 0F'));
    expect(hexCopyPlate()?.textContent).toContain('со смещения 00000008');
  });

  it('подсказка окна называет кнопки ширины', () => {
    renderDialog(hexAt(ramp(16), 16));
    expect(hint()).toContain('байт в строке');
  });
});

describe('мультимедиа во внутреннем просмотрщике (TC 3.1, #253 (д) шаг 3)', () => {
  // Как и с картинкой: в jsdom нет ни `URL.createObjectURL`, ни кодеков. Плеер не играет сам,
  // поэтому проверки берут то, что окно обязано показать глазами — элемент, шкалу, отказ.
  let created: { url: string; type: string }[] = [];
  let revoked: string[] = [];

  beforeEach(() => {
    created = [];
    revoked = [];
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob) => {
        const url = `blob:preview/${created.length}`;
        created.push({ url, type: blob.type });
        return url;
      },
      revokeObjectURL: (url: string) => {
        revoked.push(url);
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const ID3 = [0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x21];
  const WAV = [0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45];
  const MP4 = [0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d];

  const mediaShot = (
    head: number[],
    flags: { size?: number | null; endReached?: boolean; name?: string } = {},
  ) => {
    const bytes = new Uint8Array([...head, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    return {
      bytes,
      view: { status: 'ready' as const, bytes, endReached: flags.endReached ?? true },
      entry: {
        name: flags.name ?? 'notes.txt',
        path: 'D:\\notes\\notes.txt',
        size: flags.size === undefined ? bytes.length : flags.size,
      },
    };
  };

  const audioEl = () => document.querySelector('[data-preview-media-audio]') as HTMLAudioElement | null;
  const videoEl = () => document.querySelector('[data-preview-media-video]') as HTMLVideoElement | null;
  const mediaPlate = () => document.querySelector('[data-preview-media]')?.textContent;
  const refusalPlate = () => document.querySelector('[data-preview-media-refusal]')?.textContent;
  const errorPlate = () => document.querySelector('[data-preview-media-error]')?.textContent;
  const ended = (node: Element) => {
    act(() => {
      node.dispatchEvent(new Event('ended', { bubbles: true }));
    });
  };

  it('звуковой файл становится плеером, а не плашкой двоичного тела', () => {
    const shot = mediaShot(ID3);
    const { unmount } = renderDialog({ entry: shot.entry, view: shot.view });
    const node = audioEl() as HTMLAudioElement | null;
    expect(node).toBeTruthy();
    expect(node?.getAttribute('src')).toBe('blob:preview/0');
    expect(node?.getAttribute('aria-label')).toBe('Проигрыватель notes.txt');
    expect(node?.hasAttribute('controls')).toBe(true);
    expect(created).toEqual([{ url: 'blob:preview/0', type: 'audio/mpeg' }]);
    expect(document.querySelector('[data-preview-binary]')).toBeNull();
    expect(document.querySelector('[data-preview-text]')).toBeNull();
    expect(refusalPlate()).toBeUndefined();
    expect(errorPlate()).toBeUndefined();
    expect(mediaPlate()).toBe('MP3 · громкость 100 %');
    expect(audioEl()?.volume).toBe(1);
    unmount();
    expect(revoked).toEqual(['blob:preview/0']);
  });

  it('видео получает видеоплеер, а шкала называется форматом тела', () => {
    const shot = mediaShot(MP4);
    renderDialog({ entry: shot.entry, view: shot.view });
    expect(videoEl()).toBeTruthy();
    expect(audioEl()).toBeNull();
    expect(created).toEqual([{ url: 'blob:preview/0', type: 'video/mp4' }]);
    expect(mediaPlate()).toBe('MP4 · громкость 100 %');
  });

  it('префикс вместо файла называется числами, а не играется обрезком', () => {
    const shot = mediaShot(ID3, { size: 4 * 1024 * 1024, endReached: false });
    renderDialog({ entry: shot.entry, view: shot.view });
    expect(audioEl()).toBeNull();
    expect(mediaPlate()).toBeUndefined();
    expect(refusalPlate()).toContain('MP3: прочитано 16 Б из 4.00 МиБ');
    expect(refusalPlate()).toContain('2.00 МиБ');
    expect(created).toEqual([]);
    // Хвост подсказки обязан называть незакрытость байтов: окно уже играет, и старая
    // формулировка обещала мультимедиа как не сделанное.
    expect(hint()).toContain('Показаны не все байты.');
  });

  it('неизвестный размер без подтверждения конца — отказ', () => {
    const shot = mediaShot(WAV, { size: null, endReached: false });
    renderDialog({ entry: shot.entry, view: shot.view });
    expect(audioEl()).toBeNull();
    expect(refusalPlate()).toContain('WAV: размер объекта неизвестен');
  });

  it('стрелки двигают громкость на один процент, Ctrl и Shift — на десять', () => {
    const shot = mediaShot(WAV);
    renderDialog({ entry: shot.entry, view: shot.view });
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(mediaPlate()).toBe('WAV · громкость 99 %');
    fireEvent.keyDown(shell(), { key: 'ArrowDown', ctrlKey: true });
    expect(mediaPlate()).toBe('WAV · громкость 89 %');
    fireEvent.keyDown(shell(), { key: 'ArrowUp' });
    expect(mediaPlate()).toBe('WAV · громкость 90 %');
    fireEvent.keyDown(shell(), { key: 'ArrowUp', shiftKey: true });
    // 90 + 10:Shift без Ctrl обязана давать тот же крупный шаг, что Ctrl, иначе часть
    // донорских клавиш остаётся мелкой и до ста нужно десять нажатий.
    expect(mediaPlate()).toBe('WAV · громкость 100 %');
    expect(audioEl()?.volume).toBe(1);
    // `Alt+стрелка` листает список и обрабатывается выше по обработчику: проверка
    // сначала убавляет звук, иначе возврат к ста процентам спрятался бы за краем шкалы.
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(mediaPlate()).toBe('WAV · громкость 99 %');
    fireEvent.keyDown(shell(), { key: 'ArrowUp', altKey: true });
    expect(mediaPlate()).toBe('WAV · громкость 99 %');
    const gesture = new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true });
    shell().dispatchEvent(gesture);
    expect(gesture.defaultPrevented).toBe(false);
  });

  it('шкала держится краёв: сто и ноль не перешагиваются', () => {
    const shot = mediaShot(WAV);
    renderDialog({ entry: shot.entry, view: shot.view });
    fireEvent.keyDown(shell(), { key: 'ArrowUp' });
    expect(mediaPlate()).toBe('WAV · громкость 100 %');
    for (let i = 0; i < 12; i += 1) fireEvent.keyDown(shell(), { key: 'ArrowDown', ctrlKey: true });
    expect(mediaPlate()).toBe('WAV · громкость 0 %');
    expect(audioEl()?.volume).toBe(0);
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(mediaPlate()).toBe('WAV · громкость 0 %');
  });

  it('M выключает звук, не трогая шкалу, и включает обратно', () => {
    const shot = mediaShot(WAV);
    const { onHtml } = renderDialog({ entry: shot.entry, view: shot.view });
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'm' });
    expect(mediaPlate()).toBe('WAV · звук выключен, громкость 99 %');
    expect(audioEl()?.muted).toBe(true);
    fireEvent.keyDown(shell(), { key: 'M', shiftKey: true });
    expect(mediaPlate()).toBe('WAV · громкость 99 %');
    expect(audioEl()?.muted).toBe(false);
    // `Ctrl+M` остаётся переключателем HTML-показа: иначе звук забрал бы чужую клавишу.
    fireEvent.keyDown(shell(), { key: 'm', ctrlKey: true });
    expect(onHtml).toHaveBeenCalledTimes(1);
    expect(mediaPlate()).toBe('WAV · громкость 99 %');
    // `M` берётся только чистой клавишей: с `Alt` и `Meta` она глушила бы звук вместо
    // незадействованного сочетания, и окно молча меняло бы слышимость.
    fireEvent.keyDown(shell(), { key: 'm', altKey: true });
    expect(mediaPlate()).toBe('WAV · громкость 99 %');
    fireEvent.keyDown(shell(), { key: 'm', metaKey: true });
    expect(mediaPlate()).toBe('WAV · громкость 99 %');
  });

  it('в конце файла окно переходит к следующему, а один файл в списке — нет', () => {
    const shot = mediaShot(ID3);
    const many = renderDialog({ entry: shot.entry, view: shot.view });
    ended(audioEl() as Element);
    expect(many.onNext).toHaveBeenCalledTimes(1);
    // Донорский переход — вперёд по списку: `onPrev` вместо `onNext` дал бы зацикливание
    // на двух файлах, и проверка на количестве вызовов его бы не поймала.
    expect(many.onPrev).not.toHaveBeenCalled();
    many.unmount();

    const single = renderDialog({ entry: shot.entry, view: shot.view, index: 0, total: 1 });
    ended(audioEl() as Element);
    expect(single.onNext).not.toHaveBeenCalled();
  });

  it('отказ кодека называется подписью и числом байт, а не тишиной', () => {
    const shot = mediaShot(ID3);
    renderDialog({ entry: shot.entry, view: shot.view });
    fireEvent.error(audioEl() as Element);
    expect(audioEl()).toBeNull();
    expect(mediaPlate()).toBeUndefined();
    expect(errorPlate()).toBe('Кодек движка не смог разобрать эти байты. Подпись MP3, прочитано 16 Б.');
    expect(document.querySelector('[data-preview-media-refusal]')).toBeNull();
  });

  it('hex-форма и HTML-показ не играют телом', () => {
    const shot = mediaShot(ID3);
    const first = renderDialog({ entry: shot.entry, view: shot.view, hex: true });
    expect(document.querySelector('[data-preview-media-player]')).toBeNull();
    expect(mediaPlate()).toBeUndefined();
    expect(document.querySelector('[data-preview-hex]')).toBeTruthy();
    first.unmount();

    renderDialog({ entry: shot.entry, view: shot.view, html: true });
    expect(audioEl()).toBeNull();
    expect(mediaPlate()).toBeUndefined();
  });

  it('шаг по списку отдаёт плееру новое тело, а прежний объект освобождает', () => {
    const mp3 = mediaShot(ID3);
    const wav = mediaShot(WAV, { name: 'notes.txt' });
    const view = renderDialog({ entry: mp3.entry, view: mp3.view });
    // Пользователь убавил звук и выключил его: донорский переход по списку ведёт тот
    // же плеер, поэтому шкала обязана пережить и паузу загрузки, и новое тело.
    fireEvent.keyDown(shell(), { key: 'ArrowDown', ctrlKey: true });
    fireEvent.keyDown(shell(), { key: 'ArrowDown', ctrlKey: true });
    fireEvent.keyDown(shell(), { key: 'm' });
    expect(mediaPlate()).toBe('MP3 · звук выключен, громкость 80 %');
    view.rerenderProps({ view: { status: 'loading' } });
    view.rerenderProps({
      entry: { name: 'notes.txt', path: 'D:\\notes\\two.wav', size: wav.bytes.length },
      view: wav.view,
    });
    expect(created).toEqual([
      { url: 'blob:preview/0', type: 'audio/mpeg' },
      { url: 'blob:preview/1', type: 'audio/wave' },
    ]);
    expect(revoked).toEqual(['blob:preview/0']);
    expect(mediaPlate()).toBe('WAV · звук выключен, громкость 80 %');
    expect(audioEl()?.volume).toBe(0.8);
    expect(audioEl()?.muted).toBe(true);
  });

  it('прокрутка на плеере не просит догрузку: медиа показывается целым файлом', () => {
    const shot = mediaShot(ID3);
    const view = renderDialog({ entry: shot.entry, view: shot.view });
    const body = document.querySelector('[data-preview-body]') as HTMLElement;
    Object.defineProperty(body, 'scrollTop', { configurable: true, value: 0 });
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 10 });
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 12 });
    fireEvent.scroll(body);
    expect(view.onLoadMore).not.toHaveBeenCalled();
  });

  it('подсказка на плеере перечисляет клавиши громкости и переход по списку', () => {
    const shot = mediaShot(ID3);
    renderDialog({ entry: shot.entry, view: shot.view });
    expect(hint()).toContain('↑ и ↓ — громкость на 1 %');
    expect(hint()).toContain('M — выключить звук');
    expect(hint()).toContain('в конце файла окно переходит к следующему');
    expect(hint()).not.toContain('Мультимедиа — следующий шаг');
  });

  it('без плеера стрелки остаются прокруткой, а подсказка — прежней', () => {
    renderDialog();
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(mediaPlate()).toBeUndefined();
    expect(hint()).not.toContain('громкость');
    const gesture = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    shell().dispatchEvent(gesture);
    // Без обработанного жеста иначе не отличить «окно отдало стрелку прокрутке» от
    // «окно тихонько двигает шкалу у невидимого плеера».
    expect(gesture.defaultPrevented).toBe(false);
  });
  it('чужое тело сбрасывает шкалу: следующий плеер стартует со ста процентов', () => {
    const mp3 = mediaShot(ID3);
    const wav = mediaShot(WAV);
    const view = renderDialog({ entry: mp3.entry, view: mp3.view });
    fireEvent.keyDown(shell(), { key: 'ArrowDown', ctrlKey: true });
    fireEvent.keyDown(shell(), { key: 'ArrowDown', ctrlKey: true });
    fireEvent.keyDown(shell(), { key: 'm' });
    expect(mediaPlate()).toBe('MP3 · звук выключен, громкость 80 %');
    // Текст между двумя треками — уже не плеер: шкала обязана вернуться, иначе второй
    // файл открылся бы тихим и глухим без всякой причины.
    view.rerenderProps({
      entry: { name: 'notes.txt', path: 'D:\\notes\\readme.txt', size: 44 },
      view: readyView('обычный текст без медиа'),
    });
    expect(mediaPlate()).toBeUndefined();
    view.rerenderProps({
      entry: { name: 'notes.txt', path: 'D:\\notes\\two.wav', size: wav.bytes.length },
      view: wav.view,
    });
    expect(mediaPlate()).toBe('WAV · громкость 100 %');
    expect(audioEl()?.volume).toBe(1);
    expect(audioEl()?.muted).toBe(false);
  });

  it('тело, которое читается как текст, не получает текстовую плашку под плеером', () => {
    // `ID3` в начале печатью читаемых знаков: расшифровка такое тело двоичным не считает,
    // поэтому без охраны плана под плеером лёг бы тот же байтовый мусор второй копией.
    const bytes = new Uint8Array(Array.from('ID3tag plain ascii body 0123456789').map((ch) => ch.charCodeAt(0)));
    const shot = {
      bytes,
      view: { status: 'ready' as const, bytes, endReached: true },
      entry: { name: 'notes.txt', path: 'D:\\notes\\notes.mp3', size: bytes.length },
    };
    renderDialog({ entry: shot.entry, view: shot.view });
    expect(audioEl()).toBeTruthy();
    expect(text()).toBeUndefined();
    expect(document.querySelector('[data-preview-binary]')).toBeNull();
  });

});
