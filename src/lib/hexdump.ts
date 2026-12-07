import { formatNumber } from './format';

/// Этап 158 (TC 3.1, #253 (в) шаг 1): hex-форма показанного тела просмотрщика.
///
/// Форма взята из донорского описания режима Hex («The following is shown (from left to
/// right): 32-bit-offset (distance in bytes from the beginning of the file), 16 characters
/// in hex, the same 16 characters as plain text», `.sandbox/tc-help/lister_menuoptions.htm`,
/// раздел «Display modes», пункт 3). Отсюда три колонки и 16 байт в строке.
///
/// Слой чистый и строковый: на вход накопленные байты, на выход — текст тела. Копирование
/// работает по обратному пути — выделение из этого же текста переводится в номера байт, —
/// поэтому обе донорские формы («the right-click context menu can be used to copy the
/// selection as text or hexadecimal characters», `.sandbox/tc-help/listercontents.htm`)
/// считаются от показанного, а не из DOM: `window.getSelection()` в jsdom нет, и
/// привязка к `Range` осталась бы непроверенной. Клавиатурное выделение (`Ctrl+A`,
/// `Shift+стрелки`) живёт в тех же координатах — позиция в `lines.join('\n')`, — поэтому
/// мышь и клавиатура отдают копированию один и тот же разбор колонок.
///
/// Молчаливые поведения, закрытые слоем:
/// - hex рендерится по всему накопленному телу (до 8 МиБ = 512 тыс. строк), а такой текст
///   в webview не отрисовывается; поэтому окно показывает первые `HEX_MAX_BYTES` байт и
///   обязано назвать срез — `hexDumpNotice` говорит и про срез, и про то, где догружать
///   остальные байты, иначе прокрутка вниз выглядела бы сломанной;
/// - выделение, которого нет в теле (захвачена плашка или футер), не копируется молча:
///   отказ возвращает `null`, и окно обязано назвать причину;
/// - выделение, обрезанное посреди пары или посреди колонки, теряет эти байты, а не
///   соседние: колонки считаются по позициям донорской раскладки, поэтому байт попадает в
///   выборку только когда затронут хотя бы один из его двух знаков;
/// - байты `00` в текстовой колонке показываются точкой, как у донора, и точка же
///   остаётся в форме «как текст»: восстановить `00` из `.` нельзя, зато копия всегда
///   равна тому, что пользователь видит.

/// Набор ширин строки — донорский «Bytes per line: 8, 16, 24, 32» из бинарного режима
/// сравнения по содержимому (`.sandbox/tc-help/dlg_compare_contents.htm`, ключ
/// `CompareBytesPerLine=8` в `.sandbox/tc-help/inisettings1.htm`). У самого Lister ручки
/// ширины нет: там «a fixed line width of 74 characters (default)»
/// (`.sandbox/tc-help/lister_menuoptions.htm`), поэтому окно предлагает набор донора,
/// а не выдуманный шаг или произвольное число: 24 и 32 байта остаются кратны донорской
/// сетке, колонки пар и смещения не разъезжаются между собой.
export const HEX_WIDTHS = [8, 16, 24, 32] as const;
export type HexWidth = typeof HEX_WIDTHS[number];

/// Байт в строке по умолчанию — донорские «16 characters in hex». Тип объявлен здесь:
/// иначе объект, куда значение попадает как есть, расширил бы своё поле до `number`,
/// и проверка ширины его не приняла бы.
export const HEX_DEFAULT_WIDTH: HexWidth = 16;

/// Значение из хранилища правит человек, поэтому неизвестная ширина не проходит:
/// `parseSettings` на ней возвращает штатную, а не `undefined` в раскладку строки.
export function isHexWidth(value: unknown): value is HexWidth {
  return HEX_WIDTHS.includes(value as HexWidth);
}

/// Разрядов смещения — донорский «32-bit-offset», то есть восемь шестнадцатеричных знаков.
/// Больше 0xFFFF_FFFF тело окна не бывает: потолок накопленного в `preview.ts` — 8 МиБ,
/// поэтому раскладка колонки не «плывёт» и разбор выделения остаётся позиционным.
const HEX_OFFSET_DIGITS = 8;

/// Разделитель колонок: две границы, как в донорской таблице.
const HEX_SEP = '  ';

/// Раскладка показанной строки для своей ширины. Колонки постоянны внутри одной формы, и
/// на них держится обратный разбор выделения: ширина меняется только вместе с `dump`.
export interface HexGeom {
  bytesPerLine: HexWidth;
  hexCol: number;
  hexColWidth: number;
  textCol: number;
  /// Длина строки полной ширины: смещение, пары и текстовая колонка.
  rowLength: number;
}

export function hexGeom(bytesPerLine: HexWidth = HEX_DEFAULT_WIDTH): HexGeom {
  const hexCol = HEX_OFFSET_DIGITS + HEX_SEP.length;
  const hexColWidth = bytesPerLine * 3 - 1;
  const textCol = hexCol + hexColWidth + HEX_SEP.length;
  return { bytesPerLine, hexCol, hexColWidth, textCol, rowLength: textCol + bytesPerLine };
}

/// Колонки штатной ширины: первая — смещение, вторая — пары, третья — те же символы текстом.
/// Экспортируются для проверок разбора, которым нужна одна раскладка; окно берёт колонки из
/// `dump` через `hexGeom`, потому что ширина своя у каждого показанного тела.
export const HEX_HEX_COL = hexGeom().hexCol;
export const HEX_TEXT_COL = hexGeom().textCol;

/// Сколько байт тела показывает hex: те же 64 КиБ при любой ширине. Граница выбрана по
/// объёму отрисовки, а не по размеру файла: 8 МиБ накопленного тела — это ~33 МБ текста,
/// что webview не рисует. Число строк при этом меняется с шириной (8192 строки по 8 байт,
/// 2048 строк по 32), а плашка среза остаётся одной и той же суммой байт: пользователю
/// важно, сколько тела показано, а не как оно разложено. Остаток файла называется плашкой,
/// а не остаётся незамеченным.
export const HEX_MAX_BYTES = 65_536;

/// Знак непечатного байта в текстовой колонке — точка, как у донора.
const HEX_UNPRINTABLE = '.';

export interface HexDump {
  /// Строки тела; позиции колонок в них постоянны, на них же держится разбор выделения.
  lines: string[];
  /// Ширина, которой построено тело: `bytesPerLine` нужно разбору выделения, чтобы
  /// посчитать смещение строки и не взять чужие байты после смены ширины.
  bytesPerLine: HexWidth;
  /// Сколько байт вошло в показанные строки.
  shownBytes: number;
  /// Тело длиннее окна: показаны не все байты.
  capped: boolean;
}

/// Hex-тело по накопленным байтам. `bytes` читаются с начала: смещение в донорской форме —
/// расстояние от начала файла, а окно копит тело подряд, поэтому первая строка = 0.
export function buildHexDump(bytes: Uint8Array, bytesPerLine: HexWidth = HEX_DEFAULT_WIDTH): HexDump {
  const geom = hexGeom(bytesPerLine);
  const shown = Math.min(bytes.length, HEX_MAX_BYTES);
  const lines: string[] = [];
  for (let offset = 0; offset < shown; offset += bytesPerLine) {
    const row = bytes.subarray(offset, Math.min(offset + bytesPerLine, shown));
    const pairs: string[] = [];
    const text: string[] = [];
    for (let i = 0; i < row.length; i += 1) {
      pairs.push(row[i].toString(16).toUpperCase().padStart(2, '0'));
      text.push(hexChar(row[i]));
    }
    // Колонка пар всегда полной ширины: иначе текстовая колонка у короткой последней
    // строки встала бы левее, и позиционный разбор выделения взял бы чужие знаки.
    lines.push(
      offset.toString(16).toUpperCase().padStart(HEX_OFFSET_DIGITS, '0')
      + HEX_SEP
      + pairs.join(' ').padEnd(geom.hexColWidth, ' ')
      + HEX_SEP
      + text.join(''),
    );
  }
  return { lines, bytesPerLine, shownBytes: shown, capped: bytes.length > shown };
}

function hexChar(byte: number): string {
  return byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : HEX_UNPRINTABLE;
}

/// Плашка среза: чем именно hex-показ не цел. `null`, когда тело влезло в окно целиком.
/// Числа — байты, а не `formatBytes`: граница окна (65 536) и показанное тело (65 552)
/// в КиБ округляются до «64.0 КиБ» и «64.0 КиБ», то есть плашка утверждала бы, что срезан
/// ноль байт.
export function hexDumpNotice(dump: HexDump, loaded: number): string | null {
  if (!dump.capped) return null;
  return `hex показывает первые ${formatNumber(HEX_MAX_BYTES)} байт из ${formatNumber(loaded)} — остальные байты догружаются в текстовом режиме`;
}

/// Смещение восемью знаками — та же колонка, что в теле строки. Плашке копирования оно
/// нужно, чтобы было видно, откуда взяты байты: строки из нулей в теле повторяются, и без
/// смещения копия выглядела бы одинаковой для любого выделения.
export function hexOffsetLabel(offset: number): string {
  return offset.toString(16).toUpperCase().padStart(HEX_OFFSET_DIGITS, '0');
}

/// Кусок выделения: байты одной строки тела и смещение первого из них. Окно всегда
/// начинает hex от начала файла, поэтому смещение равно номеру строки, умноженному на её
/// ширину.
export interface HexChunk {
  offset: number;
  bytes: number[];
}

/// Начало каждой показанной строки в координатах тела (`lines.join('\n')`): перевод строки
/// тоже часть тела, поэтому шаг между строками равен её длине плюс один.
///
/// Считается один раз на `dump` и держится в `WeakMap`: тело — до 8192 строк, а разрез по
/// выделению нужен каждой строке при каждой перерисовке. Без кэша подсветка стала бы
/// квадратичной по числу строк.
const startsCache = new WeakMap<HexDump, number[]>();

function rowStarts(dump: HexDump): number[] {
  const cached = startsCache.get(dump);
  if (cached) return cached;
  const starts: number[] = [];
  let cursor = 0;
  for (const line of dump.lines) {
    starts.push(cursor);
    cursor += line.length + 1;
  }
  startsCache.set(dump, starts);
  return starts;
}

/// Байты строки, затронутые показанным интервалом. Границы `lo`/`hi` — относительные
/// (внутри строки), потому что обе формы выделения приходят из колонок раскладки:
/// байт попадает в выборку только когда затронут хотя бы один из его двух знаков.
function rowBytesTouched(line: string, lo: number, hi: number, geom: HexGeom): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < geom.bytesPerLine; i += 1) {
    const pairStart = geom.hexCol + i * 3;
    const pairEnd = pairStart + 2;
    const textPos = geom.textCol + i;
    const touched = (lo < pairEnd && hi > pairStart) || (lo <= textPos && hi > textPos);
    if (!touched) continue;
    // Клетка колонки всегда либо две шестнадцатеричных цифры, либо два пробела хвоста
    // (строки короче ширины): `parseInt` от пробелов даёт `NaN`, и байт в выборку не
    // входит. Отдельная проверка формата здесь была бы недостижимой веткой.
    const value = Number.parseInt(line.slice(pairStart, pairEnd), 16);
    if (!Number.isNaN(value)) bytes.push(value);
  }
  return bytes;
}

/// Клавиатурное выделение hex-тела: две позиции в координатах показанных строк — `anchor`,
/// где выделение началось, и `head`, куда его дотянули. Тот же интервал рисзуется в теле и
/// тот же уходит в копирование, поэтому мышиная и клавиатурная формы не расходятся.
export interface HexSel {
  anchor: number;
  head: number;
}

/// Клавиши донорского текстового курсора, которые слой умеет считать: «You can use the
/// cursor keys and Home, End… With the text cursor you can select text with Shift+Arrow
/// keys» (`.sandbox/tc-help/listercontents.htm`). `PgUp`/`PgDn` у донора прокручивают тело,
/// а не двигают курсор, поэтому их здесь нет.
export const HEX_STEP_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'] as const;
export type HexStep = typeof HEX_STEP_KEYS[number];

/// Длина показанного тела в тех же координатах: `Ctrl+A` выделяет ровно её, а короткое
/// тело (одна строка из двух байт) остаётся коротким — выделение не обязано дотягиваться
/// до полной ширины строки.
export function hexBodyLength(dump: HexDump): number {
  const starts = rowStarts(dump);
  if (starts.length === 0) return 0;
  const last = starts.length - 1;
  return starts[last] + dump.lines[last].length;
}

/// Выделение всего тела — донорский «Select all: Selects the whole file for copying to the
/// clipboard. Shortcut: CTRL+A» (`.sandbox/tc-help/lister_menuedit.htm`).
export function hexSelectAll(dump: HexDump): HexSel {
  return { anchor: 0, head: hexBodyLength(dump) };
}

/// Сдвиг курсора по одной клавише. `extend` — с `Shift`: голова уходит, якорь остаётся.
/// Без `Shift` курсор схлопывается в новую точку, как в любом текстовом поле.
///
/// Вертикальный шаг сохраняет столбец строки, а не смещение в теле: строки hex-окна
/// равной ширины, и пользователю видно, что курсор встал под тем же знаком. На краях
/// тела клавиша не уходит за границу.
export function hexStepSel(
  dump: HexDump,
  sel: HexSel | null,
  step: HexStep,
  extend: boolean,
): HexSel {
  const starts = rowStarts(dump);
  const body = hexBodyLength(dump);
  const clamp = (value: number) => Math.max(0, Math.min(body, value));
  const base = sel ?? { anchor: 0, head: 0 };
  const from = clamp(base.head);
  // Номер строки, в которой стоит курсор: позиции идут по возрастанию, и `findLastIndex`
  // здесь не при чём — в `lib: ES2022` его нет.
  let row = -1;
  for (let i = 0; i < starts.length; i += 1) {
    if (starts[i] > from) break;
    row = i;
  }
  const column = row === -1 ? 0 : from - starts[row];
  let next: number;
  if (step === 'ArrowLeft') next = from - 1;
  else if (step === 'ArrowRight') next = from + 1;
  else if (step === 'Home') next = row === -1 ? 0 : starts[row];
  else if (step === 'End') next = row === -1 ? 0 : starts[row] + dump.lines[row].length;
  else if (step === 'ArrowUp') {
    // Переход через начало первой строки остаётся в теле: `Home` уже стоит на нуле.
    next = row <= 0 ? 0 : starts[row - 1] + Math.min(column, dump.lines[row - 1].length);
  } else {
    next = row >= starts.length - 1 ? body : starts[row + 1] + Math.min(column, dump.lines[row + 1].length);
  }
  const head = clamp(next);
  return extend ? { anchor: clamp(base.anchor), head } : { anchor: head, head };
}

/// Клавиатурное выделение → байты. Интервал симметричен: выделение тянут и снизу вверх,
/// и справа налево. Пустой массив — в интервале нет ни одного байта (колонка смещения,
/// разделитель колонок или пустой хвост короткой строки); окно обязано назвать отказ,
/// а не положить в буфер пусто.
export function hexRangeChunks(dump: HexDump, sel: HexSel): HexChunk[] {
  const starts = rowStarts(dump);
  const geom = hexGeom(dump.bytesPerLine);
  const lo = Math.max(0, Math.min(sel.anchor, sel.head));
  const hi = Math.min(hexBodyLength(dump), Math.max(sel.anchor, sel.head));
  const chunks: HexChunk[] = [];
  for (let row = 0; row < starts.length; row += 1) {
    const rowStart = starts[row];
    const rowEnd = rowStart + dump.lines[row].length;
    if (rowEnd <= lo || rowStart >= hi) continue;
    const bytes = rowBytesTouched(dump.lines[row], Math.max(lo, rowStart) - rowStart, Math.min(hi, rowEnd) - rowStart, geom);
    if (bytes.length === 0) continue;
    chunks.push({ offset: row * dump.bytesPerLine, bytes });
  }
  return chunks;
}

/// Разрез показанной строки по выделению: середина подсвечивается в окне. Без подсветки
/// клавиатурная выборка была бы невидимой, и пользователь узнал бы её границы только
/// после вставки.
export interface HexRowParts {
  before: string;
  picked: string;
  after: string;
}

export function hexRowParts(dump: HexDump, row: number, sel: HexSel | null): HexRowParts {
  const line = dump.lines[row] ?? '';
  const starts = rowStarts(dump);
  if (sel === null || row < 0 || row >= starts.length) return { before: line, picked: '', after: '' };
  const rowStart = starts[row];
  const lo = Math.max(Math.min(sel.anchor, sel.head) - rowStart, 0);
  const hi = Math.min(Math.max(sel.anchor, sel.head) - rowStart, line.length);
  if (hi <= lo) return { before: line, picked: '', after: '' };
  return { before: line.slice(0, lo), picked: line.slice(lo, hi), after: line.slice(hi) };
}

/// Выделение текста тела → байты, которые оно затрагивает.
///
/// `sel` ищется в `dump` с `anchorRow` — строки, в которой выделение началось. Подсказка
/// нужна не для скорости: повторяющиеся строки (`00 00 00 …`) встречаются в hex-теле
/// многократно, и первое совпадение дало бы чужие байты. Без подсказки (`null`) берётся
/// первое совпадение, и вызывающая сторона обязана это учитывать.
///
/// `null` — выделения нет в показанном теле либо из него не взято ни байта: копировать
/// нечего, и окно обязано назвать отказ, а не положить в буфер пусто.
export function hexSelectionChunks(
  dump: HexDump,
  sel: string,
  anchorRow: number | null = null,
): HexChunk[] | null {
  if (sel.length === 0) return null;
  const starts = rowStarts(dump);
  const geom = hexGeom(dump.bytesPerLine);
  const from = anchorRow !== null && anchorRow >= 0 && anchorRow < starts.length
    ? starts[anchorRow]
    : 0;
  const body = dump.lines.join('\n');
  let start = body.indexOf(sel, from);
  if (start === -1 && from !== 0) start = body.indexOf(sel);
  if (start === -1) return null;
  const end = start + sel.length;

  const chunks: HexChunk[] = [];
  for (let row = 0; row < dump.lines.length; row += 1) {
    const rowStart = starts[row];
    const rowEnd = rowStart + dump.lines[row].length;
    if (rowEnd <= start || rowStart >= end) continue;
    const bytes = rowBytesTouched(dump.lines[row], Math.max(start, rowStart) - rowStart, Math.min(end, rowEnd) - rowStart, geom);
    if (bytes.length === 0) continue;
    chunks.push({ offset: row * dump.bytesPerLine, bytes });
  }
  return chunks.length > 0 ? chunks : null;
}

/// Метка ширины — «24 байта»: её читают кнопки окна и сводка настроек. Две
/// формулировки одной величины пользователь принял бы за две разные настройки.
export function hexWidthLabel(width: HexWidth): string {
  return `${width} ${hexBytesWord(width)}`;
}

/// Падеж слова берётся от последней цифры, кроме 11–20: «8 байт», «24 байта»,
/// «32 байта», «15 байт».
function hexBytesWord(width: number): string {
  const tens = width % 100;
  const one = tens >= 10 && tens <= 20 ? 0 : tens % 10;
  return one === 1 ? 'байт' : one >= 2 && one <= 4 ? 'байта' : 'байт';
}

/// Форма «как шестнадцатеричные символы»: пары через пробел — та же запись, что донор
/// принимает в поиске («allows you to enter the search text as Hex, e.g. 00 FF 12»,
/// `.sandbox/tc-help/lister_menuedit.htm`). Строки тела не разделяются отдельным переносом:
/// выделение обычно захватывает подряд идущие байты, и вставка с переносом внутрь значения
/// заставила бы убирать его руками.
export function hexChunksAsHex(chunks: HexChunk[]): string {
  return chunks
    .flatMap((chunk) => chunk.bytes)
    .map((byte) => byte.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

/// Форма «как текст»: текстовая колонка показанных строк, то есть ровно те знаки, которые
/// пользователь видит. Строки разделяются переводом — иначе соседние строки склеились бы в
/// одну, и копия перестала бы совпадать с экраном.
export function hexChunksAsText(chunks: HexChunk[]): string {
  return chunks.map((chunk) => chunk.bytes.map(hexChar).join('')).join('\n');
}

/// Сколько байт вошло в выделение: окно обязано назвать число, иначе пустая копия
/// выглядела бы успехом, а не отказом.
export function hexChunksSize(chunks: HexChunk[]): number {
  return chunks.reduce((sum, chunk) => sum + chunk.bytes.length, 0);
}
