import { describe, expect, it } from 'vitest';
import {
  clampQuickViewPx,
  footprintLabel,
  HANDLE_CLASS,
  MAX_QUICK_VIEW_PX,
  MIN_QUICK_VIEW_PX,
  planQuickView,
  QUICK_VIEW_FIRST_DRAG_PX,
  quickViewBar,
  quickViewBasePx,
  quickViewCoord,
  quickViewDockKey,
  quickViewEntryOf,
  quickViewLog,
  quickViewPxLabel,
  quickViewRefusal,
  quickViewResizePx,
  quickViewScrollTop,
  quickViewSizeLabel,
  quickViewSizeLog,
  quickWindowLog,
  quickWindowTitle,
  QUICK_VIEW_EMPTY_BAR,
  QUICK_VIEW_HINT,
  QUICK_VIEW_PAGE_STEP,
  QUICK_VIEW_SCROLL_STEP,
  QUICK_WINDOW_HINT,
  QUICK_WINDOW_MARK,
  type FootprintState,
  type QuickViewEntry,
  type QuickViewKeySignal,
} from './quickView';
import type { DirectoryFootprint } from './files';
import type { PreviewView } from './preview';

// Байты, как в соседних слоях, собираются литералами: подпись формата — ровно несколько
// первых байт, и проверка обязана показывать их глазами.
const bytes = (...head: number[]) => new Uint8Array(head);
const ascii = (text: string) => Array.from(text).map((ch) => ch.charCodeAt(0));
const tail = (n: number) => Array.from({ length: n }, () => 0x00);

const ID3 = [...ascii('ID3'), 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x21, ...tail(4)];
const BINARY = new Uint8Array([0x00, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00, 0x04]);

const utf8Text = new TextEncoder().encode('привет мир');

const entry = (over: Partial<QuickViewEntry> = {}): QuickViewEntry => ({
  name: 'a.txt',
  path: '/tmp/src/a.txt',
  size: utf8Text.length,
  isDir: false,
  remote: false,
  ...over,
});
// Флаги только готового тела: `Partial<PreviewView>` размывает бы `status` в union из трёх
// состояний, и конструктор не сходился бы с возвращаемым типом показа.
type ReadyView = Extract<PreviewView, { status: 'ready' }>;
const ready = (
  body: Uint8Array,
  over: Omit<ReadyView, 'status' | 'bytes'> = {},
): PreviewView => ({
  status: 'ready',
  bytes: body,
  ...over,
});

describe('строка под курсором для дока', () => {
  it('пустой список даёт null: док обязан назвать отсутствие строки', () => {
    expect(quickViewEntryOf([], 0, () => false)).toBeNull();
  });

  it('индекс за краем списка зажимается в последнюю строку', () => {
    const rows = [{ name: 'a', path: '/tmp/a', size: 1, isDir: false }];
    expect(quickViewEntryOf(rows, 7, () => false)?.name).toBe('a');
  });

  it('отрицательный индекс не выходит за начало списка', () => {
    const rows = [{ name: 'a', path: '/tmp/a', size: 1, isDir: false }, { name: 'b', path: '/tmp/b', size: 2, isDir: false }];
    expect(quickViewEntryOf(rows, -3, () => false)?.name).toBe('a');
  });

  it('размер неизвестного объекта уходит в запись нулём, а не нулевым байтом', () => {
    const rows = [{ name: 'big', path: '/tmp/big', size: null, isDir: false }];
    expect(quickViewEntryOf(rows, 0, () => false)?.size).toBeNull();
  });

  it('классификатор удалённого пути вызывается на пути строки, а не на имени', () => {
    const rows = [{ name: 'a.txt', path: 'host:/tmp/a.txt', size: 3, isDir: false }];
    const seen: string[] = [];
    const result = quickViewEntryOf(rows, 0, (path) => {
      seen.push(path);
      return path.includes(':');
    });
    expect(result?.remote).toBe(true);
    expect(seen).toEqual(['host:/tmp/a.txt']);
  });
});

describe('почему док не показывает содержимое', () => {
  it('каталог называется каталогом, а не пустым файлом', () => {
    expect(quickViewRefusal(entry({ isDir: true, name: 'src', size: null })))
      .toBe('src — каталог: быстрый просмотр показывает файлы');
  });

  it('удалённый путь называется нереализованным, а не ошибкой чтения', () => {
    expect(quickViewRefusal(entry({ remote: true, path: 'host:/tmp/a.txt' })))
      .toBe('a.txt — удалённый файл: быстрый просмотр не реализован');
  });

  it('пустой список называется отсутствием строки', () => {
    expect(quickViewRefusal(null)).toBe('под курсором нет строки — док показывает файл из списка панели');
  });

  it('обычный файл отказа не получает', () => {
    expect(quickViewRefusal(entry())).toBeNull();
  });
});

describe('что показывает док', () => {
  it('идущее чтение названо ожиданием, а не пустотой', () => {
    const plan = planQuickView(entry(), { status: 'loading' });
    expect(plan.kind).toBe('notice');
    expect(plan.bar).toBe('читаю файл');
  });

  it('отказ команды уходит в док текстом команды', () => {
    const plan = planQuickView(entry(), { status: 'error', message: 'нет доступа' });
    expect(plan.kind).toBe('notice');
    expect(plan.kind === 'notice' && plan.text).toContain('нет доступа');
  });

  it('текст называется распознанной страницей', () => {
    const plan = planQuickView(entry({ size: utf8Text.length }), ready(utf8Text));
    expect(plan.kind).toBe('text');
    expect(plan.bar).toBe('текст UTF-8');
    expect(plan.kind === 'text' && plan.text).toBe('привет мир');
  });

  it('UTF-16 с BOM остаётся UTF-16, а не уходит в картинку по байту FF', () => {
    const body = new Uint8Array([0xff, 0xfe, ...ascii('ab'), 0x00, 0x00]);
    const plan = planQuickView(entry({ size: body.length }), ready(body, { endReached: true }));
    expect(plan.kind).toBe('text');
    expect(plan.bar).toContain('UTF-16 LE');
  });

  it('пустое тело называется пустым файлом', () => {
    const plan = planQuickView(entry({ size: 0 }), ready(new Uint8Array(0)));
    expect(plan.kind).toBe('empty');
    expect(plan.kind === 'empty' && plan.text).toBe('файл пуст');
  });

  it('двоичное тело отправляет побайтовый показ в окно F3', () => {
    const plan = planQuickView(entry({ size: BINARY.length }), ready(BINARY));
    expect(plan.kind).toBe('notice');
    expect(plan.bar).toBe('двоичное тело');
    expect(plan.kind === 'notice' && plan.text).toContain('F3');
    expect(plan.kind === 'notice' && plan.text).toContain('Ctrl+H');
  });

  it('целая картинка показывается с её форматом', () => {
    const body = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...tail(3)]);
    const plan = planQuickView(entry({ name: 'p.png', size: body.length }), ready(body, { endReached: true }));
    expect(plan.kind).toBe('image');
    expect(plan.bar).toBe('картинка PNG');
    expect(plan.kind === 'image' && plan.mime).toBe('image/png');
    expect(plan.kind === 'image' && plan.bytes.length).toBe(body.length);
  });

  it('обрезанная по потолку картинка называется отказом с числами', () => {
    const body = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...tail(3)]);
    const plan = planQuickView(entry({ name: 'p.png', size: body.length + 4096 }), ready(body));
    expect(plan.kind).toBe('notice');
    expect(plan.kind === 'notice' && plan.text).toContain('прочитано');
    expect(plan.kind === 'notice' && plan.text).toContain('не влез');
  });

  it('картинка без размера и без подтверждения конца остаётся отказом', () => {
    const body = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...tail(3)]);
    const plan = planQuickView(entry({ name: 'p.png', size: null }), ready(body));
    expect(plan.kind).toBe('notice');
    expect(plan.bar).toBe('картинка PNG');
    expect(plan.kind === 'notice' && plan.text).toContain('размер объекта неизвестен');
  });

  it('целый аудиотрек получает элемент audio', () => {
    const body = new Uint8Array(ID3);
    const plan = planQuickView(entry({ name: 's.mp3', size: body.length }), ready(body, { endReached: true }));
    expect(plan.kind).toBe('media');
    expect(plan.bar).toBe('аудио MP3');
    expect(plan.kind === 'media' && plan.element).toBe('audio');
  });

  it('медиа без размера и без подтверждения конца остаётся отказом', () => {
    const body = new Uint8Array(ID3);
    const plan = planQuickView(entry({ name: 's.mp3', size: null }), ready(body));
    expect(plan.kind).toBe('notice');
    expect(plan.bar).toBe('аудио MP3');
    expect(plan.kind === 'notice' && plan.text).toContain('размер объекта неизвестен');
  });

  it('текст длиннее размера строки получает плашку усечения', () => {
    const body = new TextEncoder().encode('abc');
    const plan = planQuickView(entry({ size: 1024 }), ready(body));
    expect(plan.kind === 'text' && plan.notice).toContain('показаны первые');
  });

  it('символ на границе префикса назван, а не показан заменителем молча', () => {
    const full = new TextEncoder().encode('привет');
    const prefix = full.slice(0, full.length - 1);
    const plan = planQuickView(entry({ size: prefix.length }), ready(prefix));
    expect(plan.kind === 'text' && plan.notice).toContain('символ на границе усечён');
  });
});

describe('подписи дока', () => {
  it('плашка имени повторяет донорский порядок: имя, затем чем показано', () => {
    const plan = planQuickView(entry(), ready(utf8Text));
    expect(quickViewBar(entry(), plan)).toBe('a.txt — текст UTF-8');
  });

  it('неизвестный размер называется словами, а не нулём', () => {
    expect(quickViewSizeLabel(null)).toBe('размер неизвестен');
    expect(quickViewSizeLabel(2048)).toContain('2');
  });

  it('строка журнала называет включение объектом, а выключение — фактом', () => {
    expect(quickViewLog(true, entry())).toBe('быстрый просмотр включён: a.txt');
    expect(quickViewLog(false, entry())).toBe('быстрый просмотр выключен');
  });

  it('включение над каталогом записывается в журнал тем же отказом, что и док', () => {
    const dir = entry({ isDir: true, name: 'src', size: null });
    expect(quickViewLog(true, dir)).toContain('каталог');
  });

  it('подвал дока называет клавишу выключения и клавиши самого дока', () => {
    expect(QUICK_VIEW_HINT).toContain('Ctrl+Q');
    expect(QUICK_VIEW_HINT).toContain('Tab — войти в док');
    expect(QUICK_VIEW_HINT).toContain('Esc и Tab — выход');
  });
});

// Шаг #331 (а) (Этап 186): донор показывает сведения о занятом месте, когда курсор
// стоит на папке. Ответ обхода приходит одним числом и двумя флагами, а форма строки —
// здесь: у слоя нет ни Tauri, ни DOM, и проверка обязана видеть текст целиком.
describe('занятое место каталога под курсором (TC 3.2, #331 (а))', () => {
  const dir = entry({ name: 'src', path: '/tmp/src', size: null, isDir: true });
  const answer = (over: Partial<DirectoryFootprint> = {}): DirectoryFootprint => ({
    path: '/tmp/src',
    bytes: 4096,
    files: 12,
    dirs: 3,
    scanned: 15,
    incomplete: false,
    cancelled: false,
    error: null,
    ...over,
  });
  const ready = (over: Partial<DirectoryFootprint> = {}): FootprintState => ({
    status: 'ready',
    footprint: answer(over),
  });

  it('строка относится к каталогу и появляется только с запрошенным обходом', () => {
    expect(footprintLabel(dir, { status: 'idle' })).toBeNull();
    expect(footprintLabel(dir, { status: 'loading' })).toBe('занятое место: считаю…');
    expect(footprintLabel(entry(), ready())).toBeNull();
    expect(footprintLabel(null, ready())).toBeNull();
  });

  it('дошедший обход назван точными числами', () => {
    expect(footprintLabel(dir, ready())).toBe('занятое место: 4.00 КиБ, 12 файлов, 3 каталога');
    expect(footprintLabel(dir, ready({ bytes: 1, files: 1, dirs: 1, scanned: 2 })))
      .toBe('занятое место: 1 Б, 1 файл, 1 каталог');
    expect(footprintLabel(dir, ready({ bytes: 0, files: 0, dirs: 0, scanned: 0 })))
      .toBe('занятое место: 0 Б, 0 файлов, 0 каталогов');
  });

  it('недошедший обход назван нижней границей', () => {
    expect(footprintLabel(dir, ready({ incomplete: true })))
      .toBe('занятое место: не менее 4.00 КиБ, 12 файлов, 3 каталога');
  });

  it('разряды счётчиков разделяются тонким пробелом', () => {
    // Разделитель берётся кодовой точкой, а не литералом: U+202f глазом не
    // отличается от пробела, и напечатанный текст проверки молчал бы в обе стороны.
    const thin = String.fromCharCode(0x202f);
    expect(footprintLabel(dir, ready({ bytes: 1_536, files: 1004, dirs: 101 })))
      .toBe(`занятое место: 1.50 КиБ, 1${thin}004 файла, 101 каталог`);
  });

  it('отказ команды и отказ самого каталога названы причиной, а не нулём', () => {
    expect(footprintLabel(dir, { status: 'failed', message: 'обход прерван' }))
      .toBe('занятое место неизвестно: обход прерван');
    expect(footprintLabel(dir, ready({ error: 'нет такого каталога', bytes: 0, files: 0, dirs: 0, scanned: 0 })))
      .toBe('занятое место неизвестно: нет такого каталога');
  });
});

// Шаг #331 (б) (Этап 187): пока фокус в доке, его клавиши слушает док. Что отвечает
// каждой клавише решает чистый слой: у компонента нет ни модификаторов от акселераторов
// окна, ни раскладки, поэтому границы прокрутки проверяются числом.
describe('клавиши дока, пока фокус в нём (TC 3.2, #331 (б))', () => {
  const bare = (key: string): QuickViewKeySignal => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  });
  const withCtrl = (key: string): QuickViewKeySignal => ({ ...bare(key), ctrlKey: true });

  it('выключение отдаётся одной клавишей, а не случаем', () => {
    expect(quickViewDockKey(bare('Escape'))).toBe('deactivate');
    expect(quickViewDockKey(withCtrl('q'))).toBe('deactivate');
    expect(quickViewDockKey(withCtrl('Q'))).toBe('deactivate');
    expect(quickViewDockKey({ ...bare('q'), metaKey: true })).toBe('deactivate');
    expect(quickViewDockKey(bare('q'))).toBe('none');
    expect(quickViewDockKey(withCtrl('Escape'))).toBe('none');
  });

  it('возврат фокуса — только голый Tab и Shift+Tab', () => {
    expect(quickViewDockKey(bare('Tab'))).toBe('return');
    expect(quickViewDockKey({ ...bare('Tab'), shiftKey: true })).toBe('return');
    // Системный переход по контролам и акселераторы окна принадлежат не доку.
    expect(quickViewDockKey(withCtrl('Tab'))).toBe('none');
    expect(quickViewDockKey({ ...bare('Tab'), metaKey: true })).toBe('none');
    expect(quickViewDockKey({ ...bare('Tab'), altKey: true })).toBe('none');
  });

  it('прокрутка — голые клавиши списка, прочие остаются своим владельцам', () => {
    for (const key of ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']) {
      expect(quickViewDockKey(bare(key))).toBe('scroll');
    }
    expect(quickViewDockKey(withCtrl('ArrowDown'))).toBe('none');
    expect(quickViewDockKey({ ...bare('PageDown'), shiftKey: true })).toBe('none');
    expect(quickViewDockKey({ ...bare('ArrowDown'), altKey: true })).toBe('none');
    expect(quickViewDockKey(bare('F3'))).toBe('none');
    expect(quickViewDockKey(withCtrl('f'))).toBe('none');
  });

  it('шаг и страница берутся из констант слоя', () => {
    expect(QUICK_VIEW_SCROLL_STEP).toBeGreaterThan(0);
    expect(QUICK_VIEW_PAGE_STEP).toBeGreaterThan(QUICK_VIEW_SCROLL_STEP);
  });

  it('стрелка сдвигает на шаг, страница — на видимую высоту', () => {
    expect(quickViewScrollTop('ArrowDown', 100, 2000, 400)).toBe(100 + QUICK_VIEW_SCROLL_STEP);
    expect(quickViewScrollTop('ArrowUp', 100, 2000, 400)).toBe(100 - QUICK_VIEW_SCROLL_STEP);
    expect(quickViewScrollTop('PageDown', 100, 2000, 400)).toBe(500);
    expect(quickViewScrollTop(' ', 100, 2000, 400)).toBe(500);
    expect(quickViewScrollTop('PageUp', 500, 2000, 400)).toBe(100);
    // Пока высота окна не известна (док без макета), страницей считается константа.
    expect(quickViewScrollTop('PageDown', 0, 2000, 0)).toBe(QUICK_VIEW_PAGE_STEP);
    expect(quickViewScrollTop('PageUp', QUICK_VIEW_PAGE_STEP, 2000, 0)).toBe(0);
  });

  it('краи списка и выход за них', () => {
    expect(quickViewScrollTop('Home', 900, 2000, 400)).toBe(0);
    expect(quickViewScrollTop('End', 0, 2000, 400)).toBe(1600);
    expect(quickViewScrollTop('ArrowUp', 10, 2000, 400)).toBe(0);
    expect(quickViewScrollTop('ArrowDown', 1590, 2000, 400)).toBe(1600);
    expect(quickViewScrollTop('PageDown', 1590, 2000, 400)).toBe(1600);
    // Содержимое короче окна: нижней границы нет, и прокрутка обязана остаться на нуле.
    expect(quickViewScrollTop('End', 0, 120, 400)).toBe(0);
    expect(quickViewScrollTop('PageDown', 0, 120, 400)).toBe(0);
    expect(quickViewScrollTop('ArrowDown', 0, 0, 0)).toBe(0);
  });

  it('клавиша вне списка не двигает тело', () => {
    expect(quickViewScrollTop('a', 137, 2000, 400)).toBe(137);
    expect(quickViewScrollTop('Enter', 137, 2000, 400)).toBe(137);
  });
});

/// Шаг #331 (в) (Этап 191): отдельное окно того же Lister по `Ctrl+Shift+Q`. Форма показа
/// общая с доком, поэтому проверяется только то, чем поверхности отличаются: слово о себе в
/// отказе и в журнале, донорский знак отличия в заголовке и клавиша, которую соседняя
/// поверхность не имеет права глотать.
describe('отдельное окно быстрого просмотра (TC 3.2, #331 (в))', () => {
  const bare = (key: string): QuickViewKeySignal => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  });

  it('отказ называет поверхность, а не соседя: пустой список у окна — про окно', () => {
    expect(quickViewRefusal(null, 'window'))
      .toBe('под курсором нет строки — окно показывает файл из списка панели');
    expect(quickViewRefusal(null)).toBe('под курсором нет строки — док показывает файл из списка панели');
    expect(quickViewRefusal(null, 'window')).not.toContain('док');
  });

  it('каталог и удалённый путь называются одинаково для обеих поверхностей', () => {
    const dir = entry({ isDir: true, name: 'src', size: null });
    const remote = entry({ remote: true, path: 'host:/tmp/a.txt' });
    expect(quickViewRefusal(dir, 'window')).toBe(quickViewRefusal(dir, 'dock'));
    expect(quickViewRefusal(remote, 'window')).toBe(quickViewRefusal(remote, 'dock'));
  });

  it('заголовок окна держит донорский знак отличия после названия режима', () => {
    expect(quickWindowTitle()).toBe('Быстрый просмотр *');
    expect(QUICK_WINDOW_MARK).toBe('*');
  });

  it('журнал окна отличим от журнала дока на обоих концах действия', () => {
    expect(quickWindowLog(true, entry())).toBe('отдельное окно быстрого просмотра открыто: a.txt');
    expect(quickWindowLog(false, entry())).toBe('отдельное окно быстрого просмотра закрыто');
    expect(quickWindowLog(true, entry())).not.toBe(quickViewLog(true, entry()));
    expect(quickWindowLog(false, null)).not.toBe(quickViewLog(false, null));
  });

  it('открытие над пустым списком записывает в журнал отказ окна, а не дока', () => {
    // Строка журнала — единственный след того, что поверхность отказала, а не прочитала:
    // «док показывает файл» в журнале открытого окна означало бы чужую поверхность.
    expect(quickWindowLog(true, null))
      .toBe('отдельное окно быстрого просмотра открыто: под курсором нет строки — окно показывает файл из списка панели');
  });

  it('открытие над каталогом записывается тем же отказом, что показывает окно', () => {
    const dir = entry({ isDir: true, name: 'src', size: null });
    expect(quickWindowLog(true, dir)).toContain('каталог');
    expect(quickWindowLog(true, dir)).toContain('отдельное окно быстрого просмотра открыто');
  });

  it('подвал окна называет его клавишу и не зовёт клавишу дока', () => {
    expect(QUICK_WINDOW_HINT).toContain('Ctrl+Shift+Q');
    expect(QUICK_WINDOW_HINT).toContain('окно следует за курсором');
    expect(QUICK_WINDOW_HINT).toContain('Tab — фокус панели');
    expect(QUICK_WINDOW_HINT).not.toBe(QUICK_VIEW_HINT);
  });

  it('плитка имени пустого списка общая: обе поверхности берут строку из списка панели', () => {
    expect(QUICK_VIEW_EMPTY_BAR).toBe('быстрый просмотр — список пуст');
  });

  it('Ctrl+Shift+Q не принадлежит поверхности: клавиша доходит до переключателя', () => {
    expect(quickViewDockKey({ ...bare('q'), ctrlKey: true, shiftKey: true })).toBe('none');
    expect(quickViewDockKey({ ...bare('q'), ctrlKey: true, shiftKey: true, metaKey: true })).toBe('none');
    // Голый `Ctrl+Q` по-прежнему выключает саму поверхность.
    expect(quickViewDockKey({ ...bare('q'), ctrlKey: true })).toBe('deactivate');
  });
});

describe('ширина дока быстрого просмотра (TC 3.2, #331 (г))', () => {
  it('границы ширины держат и чрезмерное число, и дробное от мыши', () => {
    expect(clampQuickViewPx(10)).toBe(MIN_QUICK_VIEW_PX);
    expect(clampQuickViewPx(9000)).toBe(MAX_QUICK_VIEW_PX);
    // Дельта приходит из `clientX`, дробной она бывает при масштабировании экрана.
    expect(clampQuickViewPx(437.4)).toBe(437);
    expect(clampQuickViewPx(437.6)).toBe(438);
  });

  it('база перетаскивания: сохранённая ширина важнее измеренной', () => {
    expect(quickViewBasePx(500, 300)).toBe(500);
    // Измеренное дробное число округляется: в стиль уходит целое, а не `480.6px`.
    expect(quickViewBasePx(null, 480.6)).toBe(481);
    // Сохранённое за границами садится на границу, а не на константу первого движения:
    // иначе «сохранено 9000» и «ничего не сохранено» дали бы один и тот же док.
    expect(quickViewBasePx(9000, 300)).toBe(MAX_QUICK_VIEW_PX);
  });

  it('база первого движения берётся из константы, когда измерить нечего', () => {
    expect(quickViewBasePx(null, 0)).toBe(QUICK_VIEW_FIRST_DRAG_PX);
    expect(quickViewBasePx(null, Number.NaN)).toBe(QUICK_VIEW_FIRST_DRAG_PX);
    // Отрицательная ширина невозможна: это «нет измерения», а не «схлопнуть док».
    expect(quickViewBasePx(null, -400)).toBe(QUICK_VIEW_FIRST_DRAG_PX);
  });

  it('ось движения задаёт грань дока, а не порядок цифр в событии', () => {
    expect(quickViewCoord('left', { clientX: 11, clientY: 22 })).toBe(11);
    expect(quickViewCoord('right', { clientX: 11, clientY: 22 })).toBe(11);
    expect(quickViewCoord('top', { clientX: 11, clientY: 22 })).toBe(22);
    expect(quickViewCoord('bottom', { clientX: 11, clientY: 22 })).toBe(22);
  });

  it('левая и верхняя границы растут назад, правая и нижняя — вперёд', () => {
    expect(quickViewResizePx('left', 400, 300, 260)).toBe(440);
    expect(quickViewResizePx('top', 400, 300, 260)).toBe(440);
    expect(quickViewResizePx('right', 400, 300, 340)).toBe(440);
    expect(quickViewResizePx('bottom', 400, 300, 340)).toBe(440);
    // Обратное движение сужает док теми же пикселями, а не оставляет его на месте.
    expect(quickViewResizePx('left', 400, 300, 340)).toBe(360);
    expect(quickViewResizePx('bottom', 400, 300, 260)).toBe(360);
  });

  it('перетаскивание не выносит ширину за границы окна', () => {
    expect(quickViewResizePx('left', 200, 0, 1000)).toBe(MIN_QUICK_VIEW_PX);
    expect(quickViewResizePx('right', 1000, 0, 1000)).toBe(MAX_QUICK_VIEW_PX);
  });

  it('подпись называет число или «по панели»', () => {
    expect(quickViewPxLabel(null)).toBe('по панели');
    expect(quickViewPxLabel(437)).toBe('437 px');
  });

  it('журнал называет сохранённое число, а снятие — целевым состоянием', () => {
    expect(quickViewSizeLog(437)).toContain('437 px');
    expect(quickViewSizeLog(437)).toContain('сохранена');
    expect(quickViewSizeLog(null)).toContain('снята');
    expect(quickViewSizeLog(null)).toContain('по панели');
  });

  it('ручка каждой грани своей оси и классы не повторяются', () => {
    expect(HANDLE_CLASS.left).toContain('cursor-col-resize');
    expect(HANDLE_CLASS.right).toContain('cursor-col-resize');
    expect(HANDLE_CLASS.top).toContain('cursor-row-resize');
    expect(HANDLE_CLASS.bottom).toContain('cursor-row-resize');
    // Четыре разных набора: одинаковый класс на двух гранях схлопнул бы ручку внутрь дока.
    expect(new Set(Object.values(HANDLE_CLASS)).size).toBe(4);
  });
});
