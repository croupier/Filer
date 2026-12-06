import { describe, expect, it } from 'vitest';
import {
  buildHexDump,
  hexBodyLength,
  hexChunksAsHex,
  hexChunksAsText,
  hexChunksSize,
  hexDumpNotice,
  hexOffsetLabel,
  hexRangeChunks,
  hexRowParts,
  hexSelectAll,
  hexSelectionChunks,
  hexStepSel,
  HEX_BYTES_PER_LINE,
  HEX_HEX_COL,
  HEX_MAX_BYTES,
  HEX_TEXT_COL,
} from './hexdump';

/// Фикстуры собираются байтами, а не ожиданием строки из слоя: иначе проверка «колонки
/// на своих местах» превращается в повторение реализации.
function bytesOf(text: string): Uint8Array {
  return Uint8Array.from([...text].map((ch) => ch.codePointAt(0) ?? 0));
}

const LETTERS = bytesOf('ABCDEFGHIJKLMNOP');
const SEQUENCE = Uint8Array.from(Array.from({ length: 16 }, (_, i) => i));

describe('hex-форма тела просмотрщика (TC 3.1, #253 (в), шаг 1)', () => {
  it('строка выглядит как у донора: смещение, 16 пар, те же 16 символов', () => {
    const dump = buildHexDump(LETTERS);
    expect(dump.lines).toHaveLength(1);
    expect(dump.lines[0]).toBe(
      '00000000  41 42 43 44 45 46 47 48 49 4A 4B 4C 4D 4E 4F 50  ABCDEFGHIJKLMNOP',
    );
  });

  it('смещение — восемь знаков от начала файла, следующая строка на 16 байт дальше', () => {
    const dump = buildHexDump(Uint8Array.from(Array.from({ length: 32 }, (_, i) => i)));
    expect(dump.lines[0].slice(0, 8)).toBe('00000000');
    expect(dump.lines[1].slice(0, 8)).toBe('00000010');
    expect(dump.lines[1].slice(HEX_HEX_COL, HEX_HEX_COL + 2)).toBe('10');
  });

  it('непечатный байт становится точкой, печатный остаётся собой', () => {
    const dump = buildHexDump(Uint8Array.from([0x41, 0x20, 0x7e, 0x7f, 0x09, 0x00]));
    expect(dump.lines[0].slice(HEX_TEXT_COL)).toBe('A ~...');
    expect(dump.lines[0].slice(HEX_HEX_COL, HEX_HEX_COL + 17)).toBe('41 20 7E 7F 09 00');
  });

  it('короткая последняя строка сохраняет колонки полной ширины', () => {
    const dump = buildHexDump(bytesOf('ABC'));
    expect(dump.lines[0]).toHaveLength(HEX_TEXT_COL + 3);
    expect(dump.lines[0].slice(HEX_TEXT_COL)).toBe('ABC');
    expect(dump.lines[0].slice(HEX_TEXT_COL - 2, HEX_TEXT_COL)).toBe('  ');
  });

  it('пустое тело даёт пустое hex-окно без плашки среза', () => {
    const dump = buildHexDump(new Uint8Array(0));
    expect(dump.lines).toEqual([]);
    expect(dump.shownBytes).toBe(0);
    expect(dump.capped).toBe(false);
    expect(hexDumpNotice(dump, 0)).toBeNull();
  });

  it('окно ограничено 64 КиБ и обязано назвать срез точными байтами', () => {
    const dump = buildHexDump(new Uint8Array(HEX_MAX_BYTES + HEX_BYTES_PER_LINE));
    expect(dump.lines).toHaveLength(4096);
    expect(dump.shownBytes).toBe(65_536);
    expect(dump.capped).toBe(true);
    // Числа стоят байтами именно здесь: в КиБ граница окна и показанное тело совпадают
    // после округления, и плашка называла бы несрезанные байты срезанными.
    expect(hexDumpNotice(dump, HEX_MAX_BYTES + HEX_BYTES_PER_LINE)).toBe(
      'hex показывает первые 65\u202f536 байт из 65\u202f552 — остальные байты догружаются в текстовом режиме',
    );
  });

  it('влезшее в окно тело не получает плашки среза', () => {
    const dump = buildHexDump(LETTERS);
    expect(dump.capped).toBe(false);
    expect(hexDumpNotice(dump, LETTERS.length)).toBeNull();
  });

  it('вся строка выделяется в обе донорские формы сразу', () => {
    const dump = buildHexDump(SEQUENCE);
    const chunks = hexSelectionChunks(dump, dump.lines[0], 0);
    expect(chunks).not.toBeNull();
    expect(chunks?.[0].offset).toBe(0);
    expect(chunks?.[0].bytes).toEqual(Array.from({ length: 16 }, (_, i) => i));
    expect(hexChunksAsHex(chunks!)).toBe('00 01 02 03 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F');
    expect(hexChunksAsText(chunks!)).toBe('................');
    expect(hexChunksSize(chunks!)).toBe(16);
  });

  it('выделение пары в hex-колонке даёт ровно её байты', () => {
    const dump = buildHexDump(SEQUENCE);
    const chunks = hexSelectionChunks(dump, '02 03', 0);
    expect(chunks?.map((chunk) => chunk.bytes)).toEqual([[2, 3]]);
    expect(hexChunksAsHex(chunks!)).toBe('02 03');
    expect(hexChunksAsText(chunks!)).toBe('..');
  });

  it('выделение в текстовой колонке даёт те же байты, что и в hex-колонке', () => {
    const dump = buildHexDump(LETTERS);
    const fromText = hexSelectionChunks(dump, dump.lines[0].slice(HEX_TEXT_COL, HEX_TEXT_COL + 4), 0);
    const fromHex = hexSelectionChunks(dump, '41 42 43 44', 0);
    expect(fromText?.map((chunk) => chunk.bytes)).toEqual(fromHex?.map((chunk) => chunk.bytes));
    expect(hexChunksAsText(fromText!)).toBe('ABCD');
    expect(hexChunksAsHex(fromText!)).toBe('41 42 43 44');
  });

  it('пробел между парами не является байтом', () => {
    const dump = buildHexDump(LETTERS);
    expect(hexSelectionChunks(dump, ' ', 0)).toBeNull();
  });

  it('колонка смещения в буфер обмена не попадает', () => {
    const dump = buildHexDump(LETTERS);
    expect(hexSelectionChunks(dump, '00000000', 0)).toBeNull();
    expect(hexSelectionChunks(dump, dump.lines[0].slice(0, 8), 0)).toBeNull();
  });

  it('многострочное выделение склеивает hex и сохраняет строки в текстовой форме', () => {
    const dump = buildHexDump(bytesOf('ABCDEFGHIJKLMNOPQRST'));
    // Живое выделение через конец строки захватывает и колонку смещения второй строки:
    // она не даёт байтов, но определяет, где начинается интервал символов в теле.
    const sel = `${dump.lines[0].slice(HEX_HEX_COL)}\n${dump.lines[1].slice(0, HEX_HEX_COL + 11)}`;
    const chunks = hexSelectionChunks(dump, sel, 0);
    expect(chunks?.map((chunk) => chunk.offset)).toEqual([0, 16]);
    expect(hexChunksSize(chunks!)).toBe(20);
    expect(hexChunksAsHex(chunks!)).toBe(
      '41 42 43 44 45 46 47 48 49 4A 4B 4C 4D 4E 4F 50 51 52 53 54',
    );
    expect(hexChunksAsText(chunks!)).toBe('ABCDEFGHIJKLMNOP\nQRST');
  });

  it('строка-подсказка выбирает нужное совпадение среди одинаковых строк', () => {
    const dump = buildHexDump(new Uint8Array(32));
    const second = hexSelectionChunks(dump, '00 00', 1);
    expect(second?.[0].offset).toBe(16);
    expect(hexSelectionChunks(dump, '00 00', null)?.[0].offset).toBe(0);
  });

  it('выделение выше строки-подсказки всё равно находится', () => {
    // Первая строка — буквы, вторая — нули: совпадение есть только выше якоря. Якорь
    // приходит из DOM и может указывать на следующую строку (выделение тянут снизу вверх),
    // а поиск только от якоря оставил бы пользователя без копии.
    const dump = buildHexDump(Uint8Array.from([...LETTERS, ...new Uint8Array(16)]));
    expect(dump.lines).toHaveLength(2);
    expect(hexSelectionChunks(dump, '41 42', 1)?.[0].offset).toBe(0);
  });

  it('смещение в плашке копирования читается восемью знаками', () => {
    expect(hexOffsetLabel(16)).toBe('00000010');
    expect(hexOffsetLabel(0)).toBe('00000000');
  });

  it('строка без байтов не оставляет пустой кусок и лишний перенос в текстовой форме', () => {
    const dump = buildHexDump(bytesOf('ABCDEFGHIJKLMNOPQRST'));
    // Выделение дошло до колонки смещения второй строки: байтов там нет, и вторая строка
    // не должна порождать пустой кусок — иначе в текстовой форме появился бы лишний
    // перевод строки, которого на экране не было.
    const sel = `${dump.lines[0]}\n${dump.lines[1].slice(0, 8)}`;
    const chunks = hexSelectionChunks(dump, sel, 0);
    expect(chunks).toHaveLength(1);
    expect(chunks?.[0].offset).toBe(0);
    expect(hexChunksAsText(chunks!)).toBe('ABCDEFGHIJKLMNOP');
    expect(hexChunksSize(chunks!)).toBe(16);
  });

  it('выделения нет в показанном теле — копировать нечего', () => {
    const dump = buildHexDump(LETTERS);
    // Длиннее колонки смещения: короткая строка (`'ZZ'`) не доходит до колонок байт и
    // отказалась бы по границам строк, а не по отсутствию совпадения.
    expect(hexSelectionChunks(dump, 'ZZ ZZ ZZ ZZ ZZ', 0)).toBeNull();
    expect(hexSelectionChunks(dump, '', 0)).toBeNull();
  });

  it('обрезанное снаружи тела выделение не придумывает байты', () => {
    const dump = buildHexDump(LETTERS);
    // Выделение захватывает плашку под телом: в `dump` такой строки нет, и копия
    // обязана быть отказом, а не первыми подходящими байтами.
    expect(hexSelectionChunks(dump, 'ABCDEFGHIJKLMNOP\nhex показывает первые', 0)).toBeNull();
  });
});

/// `Ctrl+A` и `Shift+стрелки` у донора владеют тем же выделением, что и мышь: «Select all:
/// Selects the whole file for copying to the clipboard. Shortcut: CTRL+A»
/// (`.sandbox/tc-help/lister_menuedit.htm`), «With the text cursor you can select text with
/// Shift+Arrow keys, and copy with Ctrl+C to the clipboard»
/// (`.sandbox/tc-help/listercontents.htm`). Поэтому клавиатурная выборка считается в тех же
/// координатах, что и разбор мышиного текста, — позиция в `lines.join('\n')`.
describe('клавиатурное выделение hex-тела (TC 3.1, #253 (в), шаг 5)', () => {
  const TWO = buildHexDump(bytesOf('ABCDEFGHIJKLMNOPQRST'));
  /// Начало второй строки: первая занимает 75 знаков плюс перевод строки.
  const SECOND = 76;

  it('два ряда по 16 байт: длина тела — показанный текст вместе с переводами строк', () => {
    expect(TWO.lines).toHaveLength(2);
    expect(TWO.lines[0]).toHaveLength(75);
    expect(TWO.lines[1]).toHaveLength(63);
    expect(hexBodyLength(TWO)).toBe(139);
  });

  it('выделение всего тела берёт обе строки целиком', () => {
    expect(hexSelectAll(TWO)).toEqual({ anchor: 0, head: 139 });
    const chunks = hexRangeChunks(TWO, hexSelectAll(TWO));
    expect(chunks.map((chunk) => chunk.offset)).toEqual([0, 16]);
    expect(hexChunksSize(chunks)).toBe(20);
    expect(hexChunksAsText(chunks)).toBe('ABCDEFGHIJKLMNOP\nQRST');
  });

  it('клавиатурное выделение отдаёт те же байты, что мышиное по тому же интервалу', () => {
    // Инвариант формы: у окна один разбор колонок, а не два. Иначе `Ctrl+A` и протянутая
    // мышью строка скопировали бы разное, и проверка видела бы только одну из половин.
    expect(hexRangeChunks(TWO, hexSelectAll(TWO))).toEqual(
      hexSelectionChunks(TWO, TWO.lines.join('\n'), 0),
    );
  });

  it('стрелка с Shift тянет голову, без Shift курсор схлопывается', () => {
    const one = hexStepSel(TWO, null, 'ArrowRight', true);
    expect(one).toEqual({ anchor: 0, head: 1 });
    const two = hexStepSel(TWO, one, 'ArrowRight', true);
    expect(two).toEqual({ anchor: 0, head: 2 });
    expect(hexStepSel(TWO, two, 'ArrowLeft', false)).toEqual({ anchor: 1, head: 1 });
    // Якорь при протягивании не двигается: иначе выделение «убегало» бы за курсором.
    expect(hexStepSel(TWO, { anchor: 40, head: 44 }, 'ArrowLeft', true)).toEqual({ anchor: 40, head: 43 });
  });

  it('выделение в колонке смещения не даёт байтов', () => {
    expect(hexRangeChunks(TWO, { anchor: 0, head: 2 })).toEqual([]);
    expect(hexRangeChunks(TWO, { anchor: 0, head: 8 })).toEqual([]);
  });

  it('Home и End берут границы своей строки', () => {
    const inSecond = { anchor: SECOND + 5, head: SECOND + 5 };
    expect(hexStepSel(TWO, inSecond, 'Home', false).head).toBe(SECOND);
    // Конец короткой последней строки — это и конец тела: пустой хвост колонок курсор
    // не проходит, иначе `End` выглядел бы провалившимся.
    expect(hexStepSel(TWO, inSecond, 'End', false).head).toBe(139);
    // Конец первой строки — её собственный последний знак, без перевода строки: `End`
    // обязан оставить курсор на строке, иначе следующая оказалась бы захвачена молча.
    expect(hexStepSel(TWO, { anchor: 5, head: 5 }, 'End', false).head).toBe(75);
    expect(hexStepSel(TWO, { anchor: 3, head: 3 }, 'Home', true)).toEqual({ anchor: 3, head: 0 });
  });

  it('вертикальный шаг сохраняет столбец и не выходит за края тела', () => {
    expect(hexStepSel(TWO, { anchor: 12, head: 12 }, 'ArrowDown', true)).toEqual({
      anchor: 12,
      head: SECOND + 12,
    });
    expect(hexStepSel(TWO, { anchor: SECOND + 12, head: SECOND + 12 }, 'ArrowUp', true)).toEqual({
      anchor: SECOND + 12,
      head: 12,
    });
    expect(hexStepSel(TWO, { anchor: 0, head: 0 }, 'ArrowUp', false).head).toBe(0);
    expect(hexStepSel(TWO, { anchor: 0, head: 139 }, 'ArrowDown', false).head).toBe(139);
  });

  it('выделение справа налево копирует те же байты, что слева направо', () => {
    expect(hexRangeChunks(TWO, { anchor: 20, head: 10 })).toEqual(hexRangeChunks(TWO, { anchor: 10, head: 20 }));
    // Интервал обрывается посреди пары: затронут один из её знаков — байт в выборке.
    expect(hexChunksAsHex(hexRangeChunks(TWO, { anchor: 10, head: 16 }))).toBe('41 42');
  });

  it('пустой хвост короткой строки байтов не добавляет', () => {
    // Последняя строка короче 16 байт: колонка пар добита пробелами, и эти пробелы — не
    // значения. Без фильтра в копию уехали бы `NaN` и лишние точки текстовой формы.
    const tail = hexRangeChunks(TWO, { anchor: SECOND + 10, head: SECOND + 63 });
    expect(hexChunksSize(tail)).toBe(4);
    expect(hexChunksAsHex(tail)).toBe('51 52 53 54');
    expect(hexChunksAsText(tail)).toBe('QRST');
  });

  it('строка режется по выделению, и её текст не меняется', () => {
    const parts = hexRowParts(TWO, 0, { anchor: 10, head: 14 });
    expect(parts.picked).toBe('41 4');
    expect(parts.before + parts.picked + parts.after).toBe(TWO.lines[0]);
    // Строка вне интервала остаётся целой: подсветка не имеет права резать чужие строки.
    expect(hexRowParts(TWO, 1, { anchor: 10, head: 14 })).toEqual({
      before: TWO.lines[1],
      picked: '',
      after: '',
    });
    expect(hexRowParts(TWO, 0, null)).toEqual({ before: TWO.lines[0], picked: '', after: '' });
  });

  it('выделение доходит до конца короткой строки без выдуманных знаков', () => {
    const parts = hexRowParts(TWO, 1, hexSelectAll(TWO));
    expect(parts.picked).toBe(TWO.lines[1]);
    expect(parts.after).toBe('');
  });

  it('пустое тело не даёт ни длины, ни курсора, ни байтов', () => {
    const empty = buildHexDump(new Uint8Array(0));
    expect(hexBodyLength(empty)).toBe(0);
    expect(hexSelectAll(empty)).toEqual({ anchor: 0, head: 0 });
    expect(hexRangeChunks(empty, hexSelectAll(empty))).toEqual([]);
    expect(hexStepSel(empty, null, 'ArrowRight', true)).toEqual({ anchor: 0, head: 0 });
    expect(hexRowParts(empty, 0, hexSelectAll(empty))).toEqual({ before: '', picked: '', after: '' });
  });

  it('выделение после перечитки более короткого файла остаётся в теле', () => {
    const short = buildHexDump(bytesOf('AB'));
    expect(hexBodyLength(short)).toBe(61);
    expect(hexRangeChunks(short, { anchor: 0, head: 400 }).map((chunk) => chunk.bytes))
      .toEqual([[0x41, 0x42]]);
    expect(hexStepSel(short, { anchor: 400, head: 400 }, 'ArrowLeft', true)).toEqual({
      anchor: 61,
      head: 60,
    });
  });
});
