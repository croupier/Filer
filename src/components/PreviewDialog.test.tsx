import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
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
  const onLoadMore = vi.fn();
  const props: ComponentProps<typeof PreviewDialog> = {
    entry: { name: 'notes.txt', path: 'D:\\notes\\notes.txt', size: 12 },
    index: 1,
    total: 3,
    view: readyView(),
    mode: 'auto',
    onNext,
    onPrev,
    onReload,
    onMode,
    onLoadMore,
    onClose,
  };
  const result = render(<PreviewDialog {...props} {...over} />);
  return { ...result, onClose, onNext, onPrev, onReload, onMode, onLoadMore };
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

  it('подсказка обещает перебор, перечитку, цифры кодировки и догрузку, но не hex', () => {
    renderDialog();
    expect(hint()).toBe(
      'Esc или q — закрыть окно · n и p или Alt+←/→ — соседние файлы списка · F2 — перечитать ·'
        + ' 0 и цифры — кодировка · прокрутка вниз — догрузить. hex и картинки — следующие шаги просмотрщика (#253).',
    );
  });

  it('дочитанный файл называется прочитанным до конца, а не следующим шагом', () => {
    renderDialog({ view: readyView('привет\nworld', { endReached: true }) });
    expect(hint()).toContain('Файл прочитан до конца.');
    expect(hint()).not.toContain('следующие шаги');
  });

  it('оборванная догрузка не объявляет файл прочитанным до конца', () => {
    renderDialog({ view: readyView('привет\nworld', { endReached: true, loadError: 'файл занят другой программой' }) });
    expect(hint()).not.toContain('Файл прочитан до конца.');
    expect(hint()).toContain('следующие шаги');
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
