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
/// привязка к `Range` осталась бы непроверенной.
///
/// Молчаливые поведения, закрытые слоем:
/// - hex рендерится по всему накопленному телу (до 8 МиБ = 512 тыс. строк), а такой текст
///   в webview не отрисовывается; поэтому окно показывает первые `HEX_MAX_LINES` строк и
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

/// Байт в строке — донорские «16 characters in hex».
export const HEX_BYTES_PER_LINE = 16;

/// Разрядов смещения — донорский «32-bit-offset», то есть восемь шестнадцатеричных знаков.
/// Больше 0xFFFF_FFFF тело окна не бывает: потолок накопленного в `preview.ts` — 8 МиБ,
/// поэтому раскладка колонки не «плывёт» и разбор выделения остаётся позиционным.
const HEX_OFFSET_DIGITS = 8;

/// Разделитель колонок: две границы, как в донорской таблице.
const HEX_SEP = '  ';

/// Колонки строки: первая — смещение, вторая — пары, третья — те же символы текстом.
/// Вторую и третью использует разбор выделения, поэтому они экспортируются.
export const HEX_HEX_COL = HEX_OFFSET_DIGITS + HEX_SEP.length;
const HEX_HEX_COL_WIDTH = HEX_BYTES_PER_LINE * 3 - 1;
export const HEX_TEXT_COL = HEX_HEX_COL + HEX_HEX_COL_WIDTH + HEX_SEP.length;

/// Сколько строк hex показывает окно: 4096 строк по 16 байт = 64 КиБ тела. Граница
/// выбрана по объёму отрисовки, а не по размеру файла: 8 МиБ накопленного тела в этой
/// форме — это ~33 МБ текста и 512 тыс. строк, что webview не рисует. Остаток файла
/// называется плашкой, а не остаётся незамеченным.
export const HEX_MAX_LINES = 4096;
export const HEX_MAX_BYTES = HEX_MAX_LINES * HEX_BYTES_PER_LINE;

/// Знак непечатного байта в текстовой колонке — точка, как у донора.
const HEX_UNPRINTABLE = '.';

export interface HexDump {
  /// Строки тела; позиции колонок в них постоянны, на них же держится разбор выделения.
  lines: string[];
  /// Сколько байт вошло в показанные строки.
  shownBytes: number;
  /// Тело длиннее окна: показаны не все байты.
  capped: boolean;
}

/// Hex-тело по накопленным байтам. `bytes` читаются с начала: смещение в донорской форме —
/// расстояние от начала файла, а окно копит тело подряд, поэтому первая строка = 0.
export function buildHexDump(bytes: Uint8Array): HexDump {
  const shown = Math.min(bytes.length, HEX_MAX_BYTES);
  const lines: string[] = [];
  for (let offset = 0; offset < shown; offset += HEX_BYTES_PER_LINE) {
    const row = bytes.subarray(offset, Math.min(offset + HEX_BYTES_PER_LINE, shown));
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
      + pairs.join(' ').padEnd(HEX_HEX_COL_WIDTH, ' ')
      + HEX_SEP
      + text.join(''),
    );
  }
  return { lines, shownBytes: shown, capped: bytes.length > shown };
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
/// начинает hex от начала файла, поэтому смещение равно номеру строки, умноженному на 16.
export interface HexChunk {
  offset: number;
  bytes: number[];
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
  const starts: number[] = [];
  let cursor = 0;
  for (const line of dump.lines) {
    starts.push(cursor);
    cursor += line.length + 1; // перевод строки тоже часть тела
  }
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
    const lo = Math.max(start, rowStart) - rowStart;
    const hi = Math.min(end, rowEnd) - rowStart;
    const bytes: number[] = [];
    for (let i = 0; i < HEX_BYTES_PER_LINE; i += 1) {
      const pairStart = HEX_HEX_COL + i * 3;
      const pairEnd = pairStart + 2;
      const textPos = HEX_TEXT_COL + i;
      const touched = (lo < pairEnd && hi > pairStart) || (lo <= textPos && hi > textPos);
      if (!touched) continue;
      const pair = dump.lines[row].slice(pairStart, pairEnd);
      // Клетка колонки всегда либо две шестнадцатеричных цифры, либо два пробела хвоста
      // (строки короче 16 байт): `parseInt` от пробелов даёт `NaN`, и байт в выборку не
      // входит. Отдельная проверка формата здесь была бы недостижимой веткой.
      const value = Number.parseInt(pair, 16);
      if (!Number.isNaN(value)) bytes.push(value);
    }
    if (bytes.length === 0) continue;
    chunks.push({ offset: row * HEX_BYTES_PER_LINE, bytes });
  }
  return chunks.length > 0 ? chunks : null;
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
