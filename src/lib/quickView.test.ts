import { describe, expect, it } from 'vitest';
import {
  clampQuickViewPx,
  footprintLabel,
  HANDLE_CLASS,
  MAX_QUICK_VIEW_PX,
  MIN_QUICK_VIEW_PX,
  planQuickView,
  QUICK_VIEW_FIRST_DRAG_PX,
  QUICK_VIEW_SEARCH_MAX_HITS,
  quickViewBar,
  quickViewBasePx,
  quickViewCaps,
  quickViewCoord,
  quickViewDockKey,
  quickViewEntryOf,
  quickViewFontPx,
  quickViewFieldKey,
  quickViewFieldOwns,
  quickViewHitStep,
  quickViewHitWraps,
  quickViewHits,
  quickViewLog,
  quickViewModeLabel,
  quickViewPxLabel,
  quickViewRefusal,
  quickViewResizePx,
  quickViewScrollTop,
  quickViewSearchLabel,
  quickViewSizeLabel,
  quickViewSizeLog,
  quickViewWheelZoom,
  quickViewZoomable,
  quickViewZoomOfKey,
  quickWindowLog,
  quickWindowTitle,
  QUICK_VIEW_EMPTY_BAR,
  QUICK_VIEW_FONT_MAX_PX,
  QUICK_VIEW_FONT_MIN_PX,
  QUICK_VIEW_FONT_PX,
  QUICK_VIEW_HINT,
  QUICK_VIEW_LINE_PX,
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
    // Голая `q` — донорская клавиша закрытия Lister: «Close: Closes lister. Keys: ESC or q
    // or ALT+F4» (`.sandbox/lister-donor-text.txt:45`). Обе наши поверхности — тот же
    // Lister, поэтому `q` выключает и док, и окно, а не остаётся необработанной.
    expect(quickViewDockKey(bare('q'))).toBe('deactivate');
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
    expect(quickViewDockKey(withCtrl('p'))).toBe('none');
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

// Этап 194 (#331 (б)): обе поверхности читаются как окно Lister, поэтому клавиши берутся из
// донорских строк, а не из догадки: «you can switch from one file to the next/previous using
// the keys n (next) and p (previous file)» и «Reload file Reloads the currently displayed
// file. Hotkey: F2» (`.sandbox/lister-donor-text.txt`, строки 7 и 44).
describe('клавиши Lister в поверхности: шаг, перечитка, зум, кодировка (TC 3.2, #331 (б))', () => {
  const bare = (key: string): QuickViewKeySignal => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  });
  const withCtrl = (key: string): QuickViewKeySignal => ({ ...bare(key), ctrlKey: true });

  it('шаг по списку — голые n и p, прочие сочетания остаются владельцам', () => {
    expect(quickViewDockKey(bare('n'))).toBe('next');
    expect(quickViewDockKey(bare('p'))).toBe('prev');
    // Регистр не меняет клавишу: `N` с Caps Lock та же донорская команда.
    expect(quickViewDockKey(bare('N'))).toBe('next');
    expect(quickViewDockKey(bare('P'))).toBe('prev');
    // `Ctrl+A` — выделение текста у own-слоя, `Alt+←/→` — запасной донорский шаг окна Lister,
    // а он остаётся приложению; с `Shift`Letter у поверхности своих команд нет.
    expect(quickViewDockKey(withCtrl('n'))).toBe('none');
    expect(quickViewDockKey({ ...bare('n'), altKey: true })).toBe('none');
    expect(quickViewDockKey({ ...bare('n'), shiftKey: true })).toBe('none');
    expect(quickViewDockKey({ ...bare('p'), metaKey: true })).toBe('none');
  });

  it('перечитка — голый F2, со сдвигом и с Ctrl клавиша чужая', () => {
    expect(quickViewDockKey(bare('F2'))).toBe('reload');
    // `Shift+F2` в списке значит сравнение каталогов: перехват менял бы команду окна.
    expect(quickViewDockKey({ ...bare('F2'), shiftKey: true })).toBe('none');
    expect(quickViewDockKey(withCtrl('F2'))).toBe('none');
    expect(quickViewDockKey({ ...bare('F2'), altKey: true })).toBe('none');
  });

  it('масштаб берётся с основной клавиатуры и с цифровой', () => {
    // Донор: «The font size can be increased or decreased using the +/- keys on the numeric
    // keypad or with Ctrl+mouse wheel. Ctrl+0 resets the font size to the stored size».
    expect(quickViewDockKey(bare('+'))).toBe('zoom-in');
    expect(quickViewDockKey(bare('='))).toBe('zoom-in');
    expect(quickViewDockKey(bare('-'))).toBe('zoom-out');
    expect(quickViewDockKey(bare('Add'))).toBe('zoom-in');
    expect(quickViewDockKey(bare('Subtract'))).toBe('zoom-out');
    expect(quickViewDockKey(withCtrl('0'))).toBe('zoom-reset');
    // С `Ctrl` клавиши не масштабируют: `Ctrl+=` принадлежит акселераторам окна, а
    // `Ctrl+Shift+0` — ничего донорского.
    expect(quickViewDockKey(withCtrl('+'))).toBe('none');
    expect(quickViewDockKey(withCtrl('-'))).toBe('none');
    expect(quickViewDockKey({ ...withCtrl('0'), shiftKey: true })).toBe('none');
    expect(quickViewDockKey({ ...bare('+'), altKey: true })).toBe('none');
  });

  it('цифра выбирает страницу разбора, вне списка страниц — молчание', () => {
    for (const digit of ['1', '2', '3', '4', '5', '6']) {
      expect(quickViewDockKey(bare(digit))).toBe('encoding');
    }
    // `0` — возврат к автоопределению: своего пункта у донора нет, но без выхода из ручного
    // режима цифра стала бы ловушкой.
    expect(quickViewDockKey(bare('0'))).toBe('encoding');
    // Пунктов шесть — седьмая цифра не должна ставить первую попавшуюся страницу.
    expect(quickViewDockKey(bare('7'))).toBe('none');
    expect(quickViewDockKey(bare('9'))).toBe('none');
    expect(quickViewDockKey(withCtrl('1'))).toBe('none');
    expect(quickViewDockKey({ ...bare('1'), shiftKey: true })).toBe('none');
  });

  it('кегль текста растёт с процентом и упирается в границы', () => {
    expect(quickViewFontPx(100)).toEqual({ fontPx: QUICK_VIEW_FONT_PX, linePx: QUICK_VIEW_LINE_PX });
    expect(quickViewFontPx(200).fontPx).toBe(QUICK_VIEW_FONT_PX * 2);
    // Промежуточный шаг лестницы округляется до целого пикселя.
    expect(quickViewFontPx(150).fontPx).toBe(Math.round(QUICK_VIEW_FONT_PX * 1.5));
    expect(quickViewFontPx(25).fontPx).toBe(QUICK_VIEW_FONT_MIN_PX);
    expect(quickViewFontPx(800).fontPx).toBe(QUICK_VIEW_FONT_MAX_PX);
    // Межстрочный держит пропорцию к базовой паре, иначе строки склеились бы на 400 %.
    expect(quickViewFontPx(400).linePx).toBeGreaterThan(quickViewFontPx(400).fontPx);
    expect(quickViewFontPx(400).linePx).toBe(Math.round(QUICK_VIEW_FONT_MAX_PX * (QUICK_VIEW_LINE_PX / QUICK_VIEW_FONT_PX)));
  });

  it('колесо масштабирует только голый Ctrl', () => {
    const wheel = (over: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; deltaY: number }> = {}) => ({
      ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, deltaY: -120, ...over,
    });
    expect(quickViewWheelZoom(wheel({ ctrlKey: true }))).toBe(1);
    expect(quickViewWheelZoom(wheel({ ctrlKey: true, deltaY: 120 }))).toBe(-1);
    // Голым колесом док листают: `preventDefault` на каждом событии лишил бы поверхность
    // единственного мышиного способа прокрутить текст.
    expect(quickViewWheelZoom(wheel())).toBeNull();
    expect(quickViewWheelZoom(wheel({ ctrlKey: true, metaKey: true }))).toBeNull();
    expect(quickViewWheelZoom(wheel({ ctrlKey: true, altKey: true }))).toBeNull();
    // `Shift+колесо` у донора — горизонтальная прокрутка («scroll … horizontally using
    // Shift+mouse wheel»), а не жест масштаба.
    expect(quickViewWheelZoom(wheel({ ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(quickViewWheelZoom(wheel({ ctrlKey: true, deltaY: 0 }))).toBeNull();
  });

  it('зум принимают текст и растр, отказ и плеер — нет', () => {
    expect(quickViewZoomable({ kind: 'text', bar: 'текст', text: 'x', notice: null })).toBe(true);
    expect(quickViewZoomable({
      kind: 'image', bar: 'картинка', mime: 'image/png', label: 'PNG',
      bytes: new Uint8Array(4), notice: null,
    })).toBe(true);
    expect(quickViewZoomable({ kind: 'notice', bar: 'читаю', text: 'читаю файл…' })).toBe(false);
    expect(quickViewZoomable({ kind: 'empty', bar: 'пустой файл', text: 'файл пуст' })).toBe(false);
    expect(quickViewZoomable({
      kind: 'media', bar: 'аудио', mime: 'audio/mpeg', element: 'audio', label: 'MP3',
      bytes: new Uint8Array(4), notice: null,
    })).toBe(false);
  });

  it('клавиши разрешаются готовым телом и той формой, что на экране', () => {
    const text = ready(utf8Text);
    expect(quickViewCaps(text, planQuickView(entry(), text))).toEqual({ zoom: true, mode: true, search: true });
    // Пока файл читается, ни масштаб, ни страница не видны: клавиша меняла бы невидимое
    // состояние, и журнал показал бы действие без результата.
    expect(quickViewCaps({ status: 'loading' }, planQuickView(entry(), { status: 'loading' })))
      .toEqual({ zoom: false, mode: false, search: false });
    // Плеер не масштабируется, но страница ему тоже чужая: звук разбора байт не касается.
    const audioBytes = new Uint8Array(ID3);
    const audio = ready(audioBytes, { endReached: true });
    expect(quickViewCaps(audio, planQuickView(entry({ name: 'a.mp3', path: '/tmp/src/a.mp3', size: audioBytes.length }), audio)))
      .toEqual({ zoom: false, mode: false, search: false });
    // Двоичное тело — отказ по строке разбора, но цифра как раз обязана его снять: явный
    // выбор показывается как есть, иначе переключатель был бы декорацией.
    const binary = ready(BINARY);
    expect(quickViewCaps(binary, planQuickView(entry({ name: 'a.bin', path: '/tmp/src/a.bin', size: BINARY.length }), binary)))
      .toEqual({ zoom: false, mode: true, search: false });
  });

  it('поиск разрешён только текстовому показу', () => {
    // Над отказом, пустым файлом, растром и плеером поля нет: клавиша остаётся панели,
    // иначе `Ctrl+F` открывал бы строку, которая никогда ничего не найдёт.
    const image = { kind: 'image', bar: 'картинка', mime: 'image/png', label: 'PNG', bytes: new Uint8Array(4), notice: null } as const;
    const media = { kind: 'media', bar: 'аудио', mime: 'audio/mpeg', element: 'audio', label: 'MP3', bytes: new Uint8Array(4), notice: null } as const;
    expect(quickViewCaps(ready(utf8Text), image)).toEqual({ zoom: true, mode: false, search: false });
    expect(quickViewCaps(ready(utf8Text), media)).toEqual({ zoom: false, mode: false, search: false });
    // Отказ по строке разбора остаётся текстовым телом для цифры: страница снимает сам
    // отказ (Этап 194), поэтому `mode` здесь true, а поля поиска всё равно нет.
    expect(quickViewCaps(ready(utf8Text), { kind: 'notice', bar: 'читаю', text: 'читаю файл…' }))
      .toEqual({ zoom: false, mode: true, search: false });
    expect(quickViewCaps(ready(utf8Text), { kind: 'empty', bar: 'пустой файл', text: 'файл пуст' }))
      .toEqual({ zoom: false, mode: false, search: false });
  });

  it('подпись страницы молчит об автоопределении и называет ручной выбор', () => {
    expect(quickViewModeLabel('auto')).toBeNull();
    expect(quickViewModeLabel('koi8-r')).toBe('KOI8-R');
    expect(quickViewModeLabel('utf-16be')).toBe('UTF-16 BE');
  });

  it('процент зума: шаг лестницей, сброс на штатный, край — отказ', () => {
    expect(quickViewZoomOfKey(100, 'zoom-in')).toBeGreaterThan(100);
    expect(quickViewZoomOfKey(100, 'zoom-out')).toBeLessThan(100);
    expect(quickViewZoomOfKey(400, 'zoom-reset')).toBe(100);
    expect(quickViewZoomOfKey(100, 'scroll')).toBeNull();
    expect(quickViewZoomOfKey(100, 'encoding')).toBeNull();
    expect(quickViewZoomOfKey(100, 'next')).toBeNull();
    // За верхом лестницы состояние не обязано обновляться впустую: иначе плашка масштаба
    // появилась бы при нажатии `+` на 800 %.
    expect(quickViewZoomOfKey(800, 'zoom-in')).toBeNull();
    expect(quickViewZoomOfKey(25, 'zoom-out')).toBeNull();
  });

  it('страница из поверхности меняет разбор байт, а не только плашку', () => {
    // KOI8-R и windows-1251 дают из этих байт разный текст: проверка по слову, а не по
    // длине строки, иначе оба разбора сошлись бы на «мусоре» одинаковой длины. Байты —
    // «привет» в KOI8-R: п=D0 р=D2 и=C9 в=D7 е=C5 т=D4.
    const koi8 = new Uint8Array([0xd0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4]);
    const view = ready(koi8);
    const target = entry({ name: 'k.txt', path: '/tmp/src/k.txt', size: koi8.length });
    const auto = planQuickView(target, view);
    const manual = planQuickView(target, view, 'koi8-r');
    expect(auto.kind).toBe('text');
    expect(manual.kind).toBe('text');
    if (auto.kind === 'text' && manual.kind === 'text') {
      expect(manual.text).toBe('привет');
      expect(auto.text).not.toBe(manual.text);
    }
    // Плашка называет только ручной выбор: автоопределение уже читается в строке над телом.
    expect(quickViewModeLabel('auto')).toBeNull();
    expect(quickViewBar(target, manual)).toContain('KOI8-R');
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

// Шаг 7 (Этап 195, TC 3.2, #331 (б)): поиск по показанному тексту. Числа и подписи
// считает чистый слой, поэтому совпадения, переход через край, потолок и клавиши поля
// проверяются здесь — в компонентах те же границы были бы только косвенным следом.
describe('поиск по тексту поверхности (TC 3.2, #331 (б), шаг 7)', () => {
  const bare = (key: string): QuickViewKeySignal => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  });
  const withCtrl = (key: string): QuickViewKeySignal => ({ ...bare(key), ctrlKey: true });
  const label = (over: Partial<Parameters<typeof quickViewSearchLabel>[0]> = {}) => quickViewSearchLabel({
    open: true, query: 'ab', total: 3, at: 0, capped: false, wrapped: false, direction: 1, ...over,
  });

  it('совпадения ищутся без регистра и по всем вхождениям', () => {
    expect(quickViewHits('aA b', 'a')).toEqual([{ start: 0, end: 1 }, { start: 1, end: 2 }]);
    expect(quickViewHits('арбуз АРБУЗ', 'арбуз')).toEqual([{ start: 0, end: 5 }, { start: 6, end: 11 }]);
    expect(quickViewHits('хх', 'а')).toEqual([]);
    expect(quickViewHits('что угодно', '')).toEqual([]);
  });

  it('запрос — буквальный текст, а не регулярное выражение', () => {
    // Без экранирования точка искала бы «любой символ», и счётчик показал бы всё тело.
    expect(quickViewHits('a.b axb', '.')).toEqual([{ start: 1, end: 2 }]);
    expect(quickViewHits('x+y x*y x?z', 'x*')).toEqual([{ start: 4, end: 6 }]);
    expect(quickViewHits('a\\b', '\\')).toEqual([{ start: 1, end: 2 }]);
  });

  it('число совпадений ограничено потолком, и он достижим', () => {
    const many = `a${'b'.repeat(10)}a`.repeat(10);
    expect(quickViewHits(many, 'a').length).toBe(20);
    const huge = 'a'.repeat(QUICK_VIEW_SEARCH_MAX_HITS * 2);
    expect(quickViewHits(huge, 'a')).toHaveLength(QUICK_VIEW_SEARCH_MAX_HITS);
  });

  it('шаг идёт по кругу в обе стороны и стоит на одном совпадении', () => {
    expect(quickViewHitStep(0, -1, 1)).toBeNull();
    expect(quickViewHitStep(0, 2, -1)).toBeNull();
    // Пока пользователь ещё не выбирал (`at` = -1), первое `Enter` даёт начало списка.
    expect(quickViewHitStep(3, -1, 1)).toBe(0);
    expect(quickViewHitStep(3, -1, -1)).toBe(2);
    expect(quickViewHitStep(3, 0, 1)).toBe(1);
    expect(quickViewHitStep(3, 2, 1)).toBe(0);
    expect(quickViewHitStep(3, 0, -1)).toBe(2);
    expect(quickViewHitStep(1, 0, 1)).toBe(0);
    expect(quickViewHitStep(1, 0, -1)).toBe(0);
  });

  it('переход через край называется, а обычный шаг — нет', () => {
    expect(quickViewHitWraps(0, -1, 1)).toBe(false);
    // Пустой список не замыкается ни в какую сторону: «совпадений нет» и переход — взаимоисключающие
    // строки статуса, иначе счётчик обещал бы круг там, где идти некуда.
    expect(quickViewHitWraps(0, 0, 1)).toBe(false);
    expect(quickViewHitWraps(0, 2, -1)).toBe(false);
    expect(quickViewHitWraps(3, -1, 1)).toBe(false);
    expect(quickViewHitWraps(3, 1, 1)).toBe(false);
    expect(quickViewHitWraps(3, 1, -1)).toBe(false);
    expect(quickViewHitWraps(3, 2, 1)).toBe(true);
    expect(quickViewHitWraps(3, 0, -1)).toBe(true);
    // Одно совпадение — всегда круг: пользователю важно, что дальше идти некуда.
    expect(quickViewHitWraps(1, 0, 1)).toBe(true);
  });

  it('строка статуса называет счётчик, отказ и границу потолка', () => {
    expect(quickViewSearchLabel({ open: false, query: 'ab', total: 3, at: 0, capped: false, wrapped: false, direction: 1 })).toBeNull();
    expect(label({ query: '' })).toBe('введите текст поиска');
    expect(label({ total: 0, at: -1 })).toBe('совпадений нет');
    expect(label()).toBe('1 из 3');
    expect(label({ at: 2 })).toBe('3 из 3');
    // Число за подписью — фактический счётчик, а не константа: «не менее» обязана
    // совпадать с тем, что слой реально нашёл.
    expect(label({ capped: true, total: QUICK_VIEW_SEARCH_MAX_HITS }))
      .toBe(`1 из не менее ${QUICK_VIEW_SEARCH_MAX_HITS}`);
    expect(label({ wrapped: true })).toBe('1 из 3 · с начала');
    expect(label({ at: 2, wrapped: true, direction: -1 })).toBe('3 из 3 · с конца');
  });

  it('поле ввода имеет приоритет над клавишами поверхности', () => {
    expect(quickViewFieldKey(bare('Enter'))).toBe('next');
    expect(quickViewFieldKey({ ...bare('Enter'), shiftKey: true })).toBe('prev');
    expect(quickViewFieldKey(bare('Escape'))).toBe('close');
    expect(quickViewFieldKey(withCtrl('f'))).toBe('again');
    expect(quickViewFieldKey(bare('F7'))).toBe('again');
    // Набор текста — буквы и свои клавиши браузера: поверхность обязана их не трогать.
    for (const key of ['n', 'p', 'q', '1', 'ArrowDown', 'Tab', 'Backspace', ' ']) {
      expect(quickViewFieldKey(bare(key))).toBe('none');
    }
    expect(quickViewFieldKey({ ...bare('F7'), shiftKey: true })).toBe('none');
    expect(quickViewFieldKey({ ...bare('F7'), altKey: true })).toBe('none');
    // `Ctrl+Shift+F` донорским не считается: со сдвигом поле читает только голый ввод, иначе
    // строка перехватила бы клавишу, которую поверхность не просит.
    expect(quickViewFieldKey({ ...withCtrl('f'), shiftKey: true })).toBe('none');
    expect(quickViewFieldKey({ ...withCtrl('f'), metaKey: true })).toBe('none');
    expect(quickViewFieldKey({ ...withCtrl('f'), altKey: true })).toBe('none');
    expect(quickViewFieldKey({ ...bare('Enter'), altKey: true })).toBe('none');
    expect(quickViewFieldKey({ ...withCtrl('a'), })).toBe('none');
    expect(quickViewFieldKey({ ...bare('Escape'), ctrlKey: true })).toBe('none');
  });

  it('владение клавишами определяется якорем поля, а не тегом', () => {
    const input = document.createElement('input');
    expect(quickViewFieldOwns(input)).toBe(false);
    input.setAttribute('data-qv-field', '');
    expect(quickViewFieldOwns(input)).toBe(true);
    expect(quickViewFieldOwns(null)).toBe(false);
    expect(quickViewFieldOwns(document.createElement('div'))).toBe(false);
  });

  it('поверхность берёт донорские клавиши поиска', () => {
    // «CTRL+F (or F7) to search» — `.sandbox/lister-donor-text.txt:52`.
    expect(quickViewDockKey(withCtrl('f'))).toBe('search');
    expect(quickViewDockKey(withCtrl('F'))).toBe('search');
    expect(quickViewDockKey({ ...bare('f'), metaKey: true })).toBe('search');
    expect(quickViewDockKey(bare('F7'))).toBe('search');
    // Сдвиг и `Alt` остаются своими владельцами: `Shift+F7` — каталог в приёмнике,
    // `Alt+F7` — расширенный поиск, `Ctrl+Shift+F` — ничего из донорского списка.
    expect(quickViewDockKey({ ...bare('F7'), shiftKey: true })).toBe('none');
    expect(quickViewDockKey({ ...bare('F7'), altKey: true })).toBe('none');
    // `Ctrl+F7` в списке донора не значится: с `Ctrl` поверхность читает только `F`.
    expect(quickViewDockKey({ ...bare('F7'), ctrlKey: true })).toBe('none');
    expect(quickViewDockKey({ ...withCtrl('f'), shiftKey: true })).toBe('none');
    expect(quickViewDockKey(bare('f'))).toBe('none');
  });

  it('подвалы обеих поверхностей называют поиск', () => {
    expect(QUICK_VIEW_HINT).toContain('Ctrl+F и F7 — поиск по тексту');
    expect(QUICK_WINDOW_HINT).toContain('Ctrl+F и F7 — поиск по тексту');
    expect(QUICK_VIEW_HINT).toContain('Shift+Enter — предыдущее');
    expect(QUICK_WINDOW_HINT).toContain('Shift+Enter — предыдущее');
  });
});
