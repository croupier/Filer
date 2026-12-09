import { describe, expect, it } from 'vitest';

import {
  CHECKSUM_LIST_MIN_NULS,
  decodeChecksumList,
  nulParity,
  printableListBody,
  utf16BomOf,
  utf16OrderLabel,
  utf16OrderOf,
} from './checksumEncoding';

const utf8 = new TextEncoder();

/// Кодирование UTF-16 по кодовым единицам: `TextEncoder` умеет только UTF-8, а тела списков
/// побайтно, чтобы знак кодировки и чётность нулей зависели от теста, а не от среды.
/// Суррогатные пары идут двумя единицами, как и требует формат.
function le(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes.push(code & 0xff, code >> 8);
  }
  return new Uint8Array(bytes);
}

function be(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes.push(code >> 8, code & 0xff);
  }
  return new Uint8Array(bytes);
}

const withBom = (head: number[], body: Uint8Array) =>
  new Uint8Array([...head, ...body]);

/// Список, в котором одних только нулей на нужной стороне больше порога: имена файлов,
/// два пробела и шестнадцатеричная сумма.
const LIST = 'a.txt  4a3f1b2c\nb.txt  deadbeef\n';

describe('знак кодировки UTF-16', () => {
  it('прямой порядок узнаётся по первым байтам FF FE', () => {
    expect(utf16BomOf(withBom([0xff, 0xfe], le(LIST)))).toBe('utf-16le');
  });

  it('обратный порядок узнаётся по первым байтам FE FF', () => {
    expect(utf16BomOf(withBom([0xfe, 0xff], be(LIST)))).toBe('utf-16be');
  });

  it('однобайтовая страница и тело из одного знака знаком не считаются', () => {
    expect(utf16BomOf(utf8.encode('ff.txt  abcd\n'))).toBeNull();
    expect(utf16BomOf(new Uint8Array([0xff]))).toBeNull();
    expect(utf16BomOf(new Uint8Array([0xff, 0x41]))).toBeNull();
  });
});

describe('чётность нулевых байтов', () => {
  it('нули считаются на каждой стороне своим числом', () => {
    expect(nulParity(new Uint8Array([0x00, 0x41, 0x00, 0x00, 0x42]))).toEqual({ even: 2, odd: 1 });
  });

  it('тело без нулей даёт нули на обеих сторонах', () => {
    expect(nulParity(utf8.encode(LIST))).toEqual({ even: 0, odd: 0 });
  });

  it('прямой порядок тела без знака узнаётся по нечётным нулям', () => {
    expect(utf16OrderOf(le(LIST))).toBe('utf-16le');
  });

  it('обратный порядок тела без знака узнаётся по чётным нулям', () => {
    expect(utf16OrderOf(be(LIST))).toBe('utf-16be');
  });

  it('кириллическое имя не ломает распознавание порядка', () => {
    const cyrillic = 'файл-отчёт.tar  9c3e2a17\n';
    expect(utf16OrderOf(le(cyrillic))).toBe('utf-16le');
    expect(utf16OrderOf(be(cyrillic))).toBe('utf-16be');
  });

  it('тело ниже порога нулей порядок не называет', () => {
    expect(CHECKSUM_LIST_MIN_NULS).toBe(4);
    expect(utf16OrderOf(le('a\n'))).toBeNull();
    expect(utf16OrderOf(le('\n\n\n'))).toBeNull();
  });

  it('четыре нуля — порог, на котором порядок ещё называется', () => {
    expect(utf16OrderOf(le('a\nb\n'))).toBe('utf-16le');
    expect(utf16OrderOf(be('a\nb\n'))).toBe('utf-16be');
  });

  it('ноль на чужой стороне снимает распознавание', () => {
    const mixed = new Uint8Array([...le(LIST), 0x00]);
    expect(nulParity(mixed).even).toBe(1);
    expect(utf16OrderOf(mixed)).toBeNull();
  });

  it('нули считаются по всему телу, а не по первым килобайтам', () => {
    // Ноль чужой стороны стоит за пределами первой тысячи байтов: обход по окну назвал бы
    // порядок, хотя тело смешанное. Признак держит именно утверждение docblock слоя.
    const long = le(LIST.repeat(40));
    expect(long.length).toBeGreaterThan(1024);
    const mixed = new Uint8Array(long.length + 2);
    mixed.set(long, 0);
    mixed[long.length] = 0x00;
    expect(nulParity(mixed).even).toBe(1);
    expect(utf16OrderOf(mixed)).toBeNull();
    // Тот же вход уходит в разбор просмотра, а он видит ноль и отказывает: догадка по
    // окну вместо тела открыла бы этот файл как список.
    expect(decodeChecksumList(mixed)).toEqual({ refusal: 'не похож на текстовый список' });
  });

  it('обратный порядок с нулём на чужой стороне тоже не называется', () => {
    // Зеркальный вход: здесь чужая сторона — нечётная, и без своего стража тело с одним
    // чужим нулём стало бы «UTF-16BE» с мусорным текстом вместо отказа.
    const mixed = new Uint8Array([...be(LIST), 0x41, 0x00]);
    expect(nulParity(mixed).odd).toBe(1);
    expect(utf16OrderOf(mixed)).toBeNull();
  });

  it('двоичное тело со смещёнными нулями порядка не называет', () => {
    expect(utf16OrderOf(new Uint8Array([0, 0, 1, 0, 0, 2, 0, 0]))).toBeNull();
  });
});

describe('печатность разобранного тела', () => {
  it('печатное тело с табуляцией и переводами строки остаётся печатным', () => {
    expect(printableListBody('a.txt\t4a3f1b2c\nb\r\nc')).toBe(true);
  });

  it('знак замены делает тело непечатным', () => {
    expect(printableListBody('a\uFFFDb')).toBe(false);
  });

  it('управляющий знак вне табуляции делает тело непечатным', () => {
    expect(printableListBody('a\u0007b')).toBe(false);
    expect(printableListBody('a\u0000b')).toBe(false);
  });

  it('отсечка печатности держит весь диапазон управляющих знаков', () => {
    // Убегание (`ESC`) и «информационный разделитель» стоят выше `0x10`, и сужение отсечки
    // до первых шестнадцати знаков открыло бы такой список как печатный. Пробел — граница
    // с другой стороны: он печатный, иначе список с колонками отказывает.
    expect(printableListBody('a\u001Bb')).toBe(false);
    expect(printableListBody('a\u001Fb')).toBe(false);
    expect(printableListBody('a b')).toBe(true);
    const body = le('a\u001Bb  4a3f1b2c\n\u001Fc\n\u001Bd\n\u001Be\n');
    expect(utf16OrderOf(body)).toBe('utf-16le');
    expect(decodeChecksumList(body)).toEqual({
      refusal: 'похож на UTF-16 без знака кодировки, но тело после разбора непечатное',
    });
  });

  it('имя вне базовой плоскости с нулём на чужой стороне остаётся отказом', () => {
    // `😀` — единицы D83D DE00: в прямом порядке нулевой байт второй единицы стоит на
    // чётном смещении, то есть на стороне обратного порядка. Смешанное тело признак
    // снимает, и список уходит в разбор просмотра, где ноль делает его двоичным.
    const body = le(`\u{1F600}  4a3f1b2c\n${LIST}`);
    expect(nulParity(body).even).toBe(1);
    expect(utf16OrderOf(body)).toBeNull();
    expect(decodeChecksumList(body)).toEqual({ refusal: 'не похож на текстовый список' });
  });

  it('эмодзи без нуля на чужой стороне читается угаданным порядком', () => {
    // `💩` — единицы D83D DCA9: нулевых байтов в самой паре нет, поэтому чётность держится
    // и тело читается как UTF-16LE целиком, включая имя. Отказ тут был бы отказом по
    // признаку, которого в теле нет.
    const text = `\u{1F4A9}  4a3f1b2c\n${LIST}`;
    const body = le(text);
    expect(nulParity(body).even).toBe(0);
    expect(utf16OrderOf(body)).toBe('utf-16le');
    expect(decodeChecksumList(body)).toEqual({ text, order: 'utf-16le' });
  });
});

describe('разбор тела списка', () => {
  it('пустое тело не отказывает: список назовёт разбор строк', () => {
    expect(decodeChecksumList(new Uint8Array())).toEqual({ text: '', order: null });
  });

  it('utf-8 без знака читается текстом и без догадки о порядке', () => {
    const read = decodeChecksumList(utf8.encode(LIST));
    expect(read).toEqual({ text: LIST, order: null });
  });

  it('utf-8 со знаком кодировки не оставляет знак в тексте', () => {
    const body = withBom([0xef, 0xbb, 0xbf], utf8.encode('файл  abc\n'));
    const read = decodeChecksumList(body);
    expect(read).toEqual({ text: 'файл  abc\n', order: null });
  });

  it('utf-16 со знаком кодировки читается без догадки о порядке', () => {
    expect(decodeChecksumList(withBom([0xff, 0xfe], le(LIST)))).toEqual({ text: LIST, order: null });
    expect(decodeChecksumList(withBom([0xfe, 0xff], be(LIST)))).toEqual({ text: LIST, order: null });
  });

  it('utf-16 без знака открывается текстом и названным порядком', () => {
    expect(decodeChecksumList(le(LIST))).toEqual({ text: LIST, order: 'utf-16le' });
    expect(decodeChecksumList(be(LIST))).toEqual({ text: LIST, order: 'utf-16be' });
  });

  it('кириллический список без знака читается с сохранённым именем', () => {
    const cyrillic = 'файл-отчёт.tar  9c3e2a17\nвторой.bin  00112233\n';
    expect(decodeChecksumList(le(cyrillic))).toEqual({ text: cyrillic, order: 'utf-16le' });
  });

  it('усечённый нечётный хвост снимается, когда обрезка названа', () => {
    const cut = new Uint8Array([...le(LIST), 0x61]);
    const read = decodeChecksumList(cut, { truncated: true });
    expect(read).toEqual({ text: LIST, order: 'utf-16le' });
  });

  it('чётное тело при названной обрезке остаётся целым', () => {
    expect(decodeChecksumList(le(LIST), { truncated: true })).toEqual({
      text: LIST,
      order: 'utf-16le',
    });
  });

  it('нечётный хвост без обрезки остаётся отказом', () => {
    const cut = new Uint8Array([...le(LIST), 0x61]);
    const read = decodeChecksumList(cut);
    expect('refusal' in read ? read.refusal : null).toBe(
      'похож на UTF-16 без знака кодировки, но тело после разбора непечатное',
    );
  });

  it('непечатное тело под признаком UTF-16 отказывает словом', () => {
    const dirty = le('a.txt  4a3b\n\u0007c\n\u0007d\n\u0007e\n');
    const read = decodeChecksumList(dirty);
    expect('refusal' in read ? read.refusal : null).toBe(
      'похож на UTF-16 без знака кодировки, но тело после разбора непечатное',
    );
  });

  it('непечатный знак в конце длинного тела тоже делает отказ', () => {
    // Управляющий знак стоит за пределами первых десятков знаков: проверка по префиксу
    // тела открыла бы такой список как печатный.
    const long = le(`${LIST}${';'.repeat(400)}\n\u0007`);
    expect(long.length).toBeGreaterThan(128);
    const read = decodeChecksumList(long);
    expect('refusal' in read ? read.refusal : null).toBe(
      'похож на UTF-16 без знака кодировки, но тело после разбора непечатное',
    );
  });

  it('длинное однобайтное тело читается целиком, а не по окну', () => {
    // Разбор просмотра получает всё тело: окно в 4 КиБ отрезало бы хвост списка, и цели
    // из конца файла просто исчезли бы из сверки без единого отказа.
    const long = utf8.encode(LIST.repeat(200));
    expect(long.length).toBeGreaterThan(4096);
    expect(decodeChecksumList(long)).toEqual({ text: LIST.repeat(200), order: null });
  });

  it('двоичное тело сохраняет прежнюю форму отказа', () => {
    const read = decodeChecksumList(new Uint8Array([0x61, 0x20, 0x00, 0x62]));
    expect('refusal' in read ? read.refusal : null).toBe('не похож на текстовый список');
  });

  it('однобайтовая страница читается без догадки о порядке', () => {
    const cp1251 = new Uint8Array([0xf4, 0xe0, 0xe9, 0xeb, 0x2e, 0x74, 0x78, 0x74, 0x20, 0x34, 0x61, 0x0a]);
    const read = decodeChecksumList(cp1251);
    expect(read).toEqual({ text: 'файл.txt 4a\n', order: null });
  });
});

describe('название порядка для журнала', () => {
  it('прямой и обратный порядок называются разными строками', () => {
    expect(utf16OrderLabel('utf-16le')).toBe('UTF-16 с прямым порядком байтов');
    expect(utf16OrderLabel('utf-16be')).toBe('UTF-16 с обратным порядком байтов');
  });
});
