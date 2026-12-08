import { describe, expect, it } from 'vitest';
import {
  appendPreviewBytes,
  decodePreview,
  previewLoadLimitNotice,
  previewModeOfDigit,
  previewMoreRequest,
  previewNearBodyEnd,
  previewNextWindow,
  previewTruncationNotice,
  previewWindowReachedEnd,
  PREVIEW_CHUNK_BYTES,
  PREVIEW_DEFAULT_ENCODING,
  PREVIEW_ENCODING_CHOICES,
  PREVIEW_LOAD_AHEAD_PX,
  PREVIEW_LOADED_LIMIT_BYTES,
  type PreviewEncoding,
} from './preview';

/// Байты фикстур собираются таблицей однобайтовых декодеров: тест знает только
/// «как выглядит текст в кодировке», но не знает слой разбора.
function legacyBytes(text: string, encoding: PreviewEncoding): Uint8Array {
  const decoder = new TextDecoder(encoding);
  const table = new Map<string, number>();
  for (let byte = 0; byte < 256; byte += 1) {
    const ch = decoder.decode(Uint8Array.from([byte]));
    if (ch.length === 1 && !table.has(ch)) table.set(ch, byte);
  }
  return Uint8Array.from([...text].map((ch) => table.get(ch) ?? 0x3f));
}

// «еще» без «ё»: в OEM-странице 866 буквы «ё» нет, и фикстура поехала бы на знаке вопроса.
const PHRASE = 'Съешь еще этих мягких французских булок, да выпей чаю';

// Рамка псевграфики из .nfo: байты C8 CD CD BA — это «╚══║» в странице 866.
const OEM_FRAME = Uint8Array.from([
  0xc8, 0xcd, 0xcd, 0xba, 0x4d, 0x45, 0x4e, 0x55, 0xba, 0xbc,
  0xba, 0x31, 0x2e, 0x20, 0x53, 0x54, 0x41, 0x52, 0x54, 0xb3,
]);

describe('decodePreview', () => {
  it('пустой ввод — не двоичный файл', () => {
    const decoded = decodePreview(new Uint8Array(0));
    expect(decoded).toEqual({
      text: '', encoding: PREVIEW_DEFAULT_ENCODING, auto: true, binary: false, tailCut: false,
    });
  });

  it('UTF-8 читается без BOM и называется UTF-8', () => {
    const bytes = new TextEncoder().encode(PHRASE);
    const decoded = decodePreview(bytes);
    // Ответ сверяется целиком: признаки `auto` и `tailCut` иначе можно было бы
    // переворачивать на целом файле без единой упавшей проверки.
    expect(decoded).toEqual({ text: PHRASE, encoding: 'utf-8', auto: true, binary: false, tailCut: false });
  });

  it('BOM UTF-8 не попадает в текст', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('закат')]);
    const decoded = decodePreview(bytes);
    expect(decoded.text).toBe('закат');
    expect(decoded.encoding).toBe('utf-8');
    // Тот же BOM снимается и при явном выборе: его читает декодер, а не слой разбора.
    expect(decodePreview(bytes, 'utf-8').text).toBe('закат');
  });

  it('UTF-16 LE и BE определяются по BOM', () => {
    const le = new Uint8Array([0xff, 0xfe, 0x30, 0x04, 0x31, 0x04, 0x32, 0x04]);
    const be = new Uint8Array([0xfe, 0xff, 0x04, 0x30, 0x04, 0x31, 0x04, 0x32]);
    expect(decodePreview(le)).toMatchObject({ text: 'абв', encoding: 'utf-16le', binary: false });
    expect(decodePreview(be)).toMatchObject({ text: 'абв', encoding: 'utf-16be', binary: false });
    // Файл из одного BOM — не «любые два байта»: окно показывает пустой текст UTF-16 LE.
    expect(decodePreview(new Uint8Array([0xff, 0xfe]))).toMatchObject({ text: '', encoding: 'utf-16le' });
    // Латиница в UTF-16 несёт ноль в каждом втором байте: BOM обязан разбираться раньше
    // правила про двоичное тело, иначе окно показало бы «двоичный файл» вместо текста.
    const leLatin = new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x62, 0x00, 0x63, 0x00]);
    const beLatin = new Uint8Array([0xfe, 0xff, 0x00, 0x61, 0x00, 0x62, 0x00, 0x63]);
    expect(decodePreview(leLatin)).toMatchObject({ text: 'abc', encoding: 'utf-16le', binary: false });
    expect(decodePreview(beLatin)).toMatchObject({ text: 'abc', encoding: 'utf-16be', binary: false });
  });

  // Донор сам не перебирает однобайтные страницы: без BOM и без валидного UTF-8 он
  // берёт локальную кодировку, а кодировку выбирает сам пользователь через меню Encoding.
  it('однобайтные страницы не угадываются: без признака берётся ANSI', () => {
    for (const encoding of ['windows-1251', 'ibm866', 'koi8-r'] as PreviewEncoding[]) {
      const decoded = decodePreview(legacyBytes(PHRASE, encoding));
      expect(decoded.encoding, encoding).toBe(PREVIEW_DEFAULT_ENCODING);
      expect(decoded.auto, encoding).toBe(true);
      expect(decoded.binary, encoding).toBe(false);
    }
    expect(decodePreview(legacyBytes(PHRASE, 'ibm866')).text).not.toBe(PHRASE);
    expect(decodePreview(legacyBytes(PHRASE, 'koi8-r')).text).not.toBe(PHRASE);
  });

  it('каждая страница меню возвращает свою фикстуру при явном выборе', () => {
    for (const encoding of ['windows-1251', 'ibm866', 'koi8-r'] as PreviewEncoding[]) {
      const decoded = decodePreview(legacyBytes(PHRASE, encoding), encoding);
      expect(decoded.text, encoding).toBe(PHRASE);
      expect(decoded.encoding, encoding).toBe(encoding);
      expect(decoded.auto, encoding).toBe(false);
      expect(decoded.binary, encoding).toBe(false);
      // Явный выбор не «дорезает» хвост: окно показывает ровно те байты, что прочитало.
      expect(decoded.tailCut, encoding).toBe(false);
    }
    expect(decodePreview(new TextEncoder().encode(PHRASE), 'utf-8').text).toBe(PHRASE);
  });

  it('байты «привет» закреплены явно, чтобы таблица фикстур не разъехалась', () => {
    expect(Array.from(legacyBytes('привет', 'windows-1251'))).toEqual([0xef, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
    expect(Array.from(legacyBytes('привет', 'ibm866'))).toEqual([0xaf, 0xe0, 0xa8, 0xa2, 0xa5, 0xe2]);
    expect(Array.from(legacyBytes('привет', 'koi8-r'))).toEqual([0xd0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4]);
  });

  it('чистая ASCII-текстовка остаётся UTF-8: байты во всех страницах одинаковы', () => {
    const line = 'log4j:WARN No appenders could be found';
    const decoded = decodePreview(new TextEncoder().encode(line));
    expect(decoded.text).toBe(line);
    expect(decoded.encoding).toBe('utf-8');
    expect(decoded.binary).toBe(false);
  });

  it('обрыв многобайтного символа на границе префикса не уводит в ANSI', () => {
    const bytes = new TextEncoder().encode(PHRASE);
    // «ю» — два байта: снимаем один, чтобы на хвосте остался висячий ведущий байт.
    const cut = bytes.subarray(0, bytes.length - 1);
    const decoded = decodePreview(cut);
    expect(decoded.encoding).toBe('utf-8');
    expect(decoded.tailCut).toBe(true);
    expect(decoded.binary).toBe(false);
    // Снят ровно один байт: точное имя текста не даёт снять лишний символ.
    expect(decoded.text).toBe(PHRASE.slice(0, -1));
  });

  it('два висячих байта снимаются двумя, а не одним', () => {
    // «€» — три байта: у отсечки на два остаются ведущие E2 82, целый символ один.
    const bytes = new TextEncoder().encode('a€€').subarray(0, 6);
    const decoded = decodePreview(bytes);
    expect(decoded).toMatchObject({ encoding: 'utf-8', binary: false, tailCut: true });
    expect(decoded.text).toBe('a€');
  });

  it('три висячих байта четырёхбайтного символа тоже снимаются', () => {
    // Эмодзи — четыре байта: на отсечке внутри него остаются F0 9F 98.
    const bytes = new TextEncoder().encode('ab😀').subarray(0, 5);
    const decoded = decodePreview(bytes);
    expect(decoded).toMatchObject({ encoding: 'utf-8', binary: false, tailCut: true });
    expect(decoded.text).toBe('ab');
  });

  // Файл целиком из оборванного символа: доля управляющих считается по пустому тексту,
  // и она обязана быть нулевой, иначе окно показало бы «двоичный файл» вместо пустого.
  it('файл из одного оборванного символа — пустой текст, а не двоичный', () => {
    const decoded = decodePreview(Uint8Array.from([0xf0, 0x9f]));
    expect(decoded).toEqual({ text: '', encoding: 'utf-8', auto: true, binary: false, tailCut: true });
  });

  it('ноль в начале — двоичный файл, а не пустой текст', () => {
    const decoded = decodePreview(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02]));
    expect(decoded.binary).toBe(true);
    expect(decoded.text).toBe('');
  });

  it('ноль в теле — тоже двоичный файл, даже когда вокруг сплошной текст', () => {
    const bytes = new TextEncoder().encode('x'.repeat(200));
    bytes[100] = 0x00;
    expect(decodePreview(bytes).binary).toBe(true);
  });

  it('сплошные управляющие байты — тоже двоичный файл', () => {
    const bytes = Uint8Array.from(Array.from({ length: 64 }, (_, i) => 0x01 + (i % 0x1e)));
    expect(decodePreview(bytes).binary).toBe(true);
  });

  // Нюх смотрит на начало файла: ноль в глубине длинного лога не должен переводить его
  // в «двоичный» — иначе окно отказывало бы там, где донор показывает текст.
  it('ноль за пределами окна нюха остаётся текстом', () => {
    const bytes = new TextEncoder().encode('step '.repeat(1250));
    bytes[4500] = 0x00;
    const decoded = decodePreview(bytes);
    expect(decoded.binary).toBe(false);
    expect(decoded.encoding).toBe('utf-8');
    expect(decoded.text.length).toBe(6250);
  });

  // Порог живёт на реальных логах: без печатных исключаций файл из строк уехал бы в
  // «двоичный», а без самого порога поток управляющих байтов показали бы как текст.
  // Разделители берутся по одному образцу на тип: в смеси с текстом доля одного перевода
  // строки не переходит порог, и мутант «перестать исключать CR» выживает.
  it('переводы строк и табуляция печатные: лог остаётся текстом', () => {
    const samples = ['шаг\n'.repeat(24), 'шаг\r\n'.repeat(24), 'а\tб\tв\tг\tд\tе\n'.repeat(12)];
    for (const sample of samples) {
      const decoded = decodePreview(new TextEncoder().encode(sample));
      expect(decoded.binary, JSON.stringify(sample.slice(0, 6))).toBe(false);
      expect(decoded.text.length, JSON.stringify(sample.slice(0, 6))).toBe([...sample].length);
    }
  });

  it('текст с частыми пробелами остаётся текстом: пробел печатный', () => {
    const line = 'а; б; в; г; д; е; ж; з; и; к; л; м; н; о; п; р';
    expect(decodePreview(new TextEncoder().encode(line)).binary).toBe(false);
  });

  it('редкие ESC в раскрашенном выводе не переводят файл в двоичные', () => {
    const line = '\u001b[31mошибка\u001b[39m: сборка упала в src/lib/preview.ts\n';
    const decoded = decodePreview(new TextEncoder().encode(line));
    expect(decoded.binary).toBe(false);
    expect(decoded.text).toContain('сборка упала');
  });

  it('DEL вперемешку с буквами — двоичный файл', () => {
    const bytes = Uint8Array.from(Array.from({ length: 64 }, (_, i) => (i % 2 ? 0x7f : 0x41)));
    expect(decodePreview(bytes).binary).toBe(true);
  });

  it('C1-зона в UTF-8 тоже считается управляющей', () => {
    // 0xC2 0x80…0x9F — валидный UTF-8, но печатных символов в этой зоне нет.
    const bytes = Uint8Array.from(Array.from({ length: 32 }, (_, i) => (i % 2 ? 0x80 + (i % 0x1f) : 0xc2)));
    expect(decodePreview(bytes).binary).toBe(true);
  });

  it('UTF-16 без BOM считается двоичным: признака кодировки нет', () => {
    const bytes = new Uint8Array([0x30, 0x04, 0x31, 0x04, 0x32, 0x04]);
    expect(decodePreview(bytes).binary).toBe(true);
  });

  it('управляющая доля на ANSI тоже делает файл двоичным', () => {
    // Русские байты вперемешку с 0x01: UTF-8 не проходит, а страница 1251 показала бы
    // «текст» с невидимыми символами вместо «двоичный файл».
    const letters = legacyBytes('привет', 'windows-1251');
    const pairs: number[] = [];
    for (const byte of Array.from(letters)) pairs.push(byte, 0x01);
    const bytes = Uint8Array.from(pairs);
    expect(decodePreview(bytes).binary).toBe(true);
  });

  it('рамка псевграфики остаётся текстом, а переключатель на OEM рисует рамку', () => {
    const decoded = decodePreview(OEM_FRAME);
    expect(decoded.binary).toBe(false);
    expect(decoded.auto).toBe(true);
    expect(decoded.text).not.toBe('');
    // Автоопределение не перескакивает на OEM: байты показываются страницей по умолчанию.
    expect(decoded.text).toBe(new TextDecoder('windows-1251').decode(OEM_FRAME));
    expect(decodePreview(OEM_FRAME, 'ibm866').text).toContain('╚');
  });

  it('явная кодировка перекрывает автоопределение и не объявляет файл двоичным', () => {
    const koi8 = legacyBytes(PHRASE, 'koi8-r');
    const forced = decodePreview(koi8, 'windows-1251');
    expect(forced.auto).toBe(false);
    expect(forced.encoding).toBe('windows-1251');
    expect(forced.text).not.toBe(PHRASE);
    // Двоичное тело по явной просьбе показывается байтами той же страницы.
    const binary = decodePreview(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]), 'ibm866');
    expect(binary.binary).toBe(false);
    expect(binary.text).toContain('ELF');
  });

  // Неполная пара байт — обычное дело для усечённого префикса: декодер не строгий,
  // иначе окно падало бы на последнем символе вместо того чтобы показать прочитанное.
  it('обрезанный UTF-16 на нечётном байте показывает текст, а не роняет окно', () => {
    const decoded = decodePreview(Uint8Array.from([0x30, 0x04, 0x31, 0x04, 0x32]), 'utf-16le');
    expect(decoded.text).toBe('аб\uFFFD');
    expect(decoded.auto).toBe(false);
    expect(decoded.binary).toBe(false);
  });
});

describe('PREVIEW_ENCODING_CHOICES', () => {
  it('предлагает ровно те страницы, которые умеет слой', () => {
    expect(PREVIEW_ENCODING_CHOICES.map((choice) => choice.id)).toEqual([
      'windows-1251', 'ibm866', 'koi8-r', 'utf-8', 'utf-16le', 'utf-16be',
    ]);
  });

  it('подписи называют кодировку так же, как донорское меню', () => {
    expect(PREVIEW_ENCODING_CHOICES.map((choice) => choice.label)).toEqual([
      'ANSI (1251)', 'OEM (866)', 'KOI8-R', 'UTF-8', 'UTF-16 LE', 'UTF-16 BE',
    ]);
  });

  it('страница по умолчанию стоит в списке предложения первой', () => {
    expect(PREVIEW_ENCODING_CHOICES[0].id).toBe(PREVIEW_DEFAULT_ENCODING);
  });

  // Литерал закреплён отдельно: иначе слой мог бы называть «ANSI» любую страницу, и
  // проверки выше сверялись бы сами с собой.
  it('страница по умолчанию — локальная кодировка 1251, а не UTF-8', () => {
    expect(PREVIEW_DEFAULT_ENCODING).toBe('windows-1251');
  });
});

describe('previewTruncationNotice', () => {
  it('молчит, когда файл влез целиком', () => {
    expect(previewTruncationNotice(1024, 1024)).toBeNull();
    expect(previewTruncationNotice(10, 0)).toBeNull();
    // Граница на один байт обязана быть видима: «усечение на байт» — тоже усечение.
    // Разряды форматируются тонким пробелом, поэтому он здесь экранирован.
    expect(previewTruncationNotice(1023, 1024)).toBe('показаны первые 1\u202f023 Б из 1.00 КиБ');
  });

  it('называет прочитанное и полное размеры, когда файл не влез', () => {
    expect(previewTruncationNotice(1024, 4096)).toBe('показаны первые 1.00 КиБ из 4.00 КиБ');
    expect(previewTruncationNotice(2 * 1024 * 1024, 8 * 1024 * 1024)).toBe('показаны первые 2.00 МиБ из 8.00 МиБ');
  });
});

describe('догрузка тела окна (TC 3.1, #253 (б), шаг 1)', () => {
  const MEB = 1024 * 1024;

  // Литералы закреплены нарочно: оба числа выбирают цену разбора и отрисовки, и их
  // перенос обязан выглядеть решением, а не совпадением с той же константой в проверке.
  it('размер догрузки и потолок накопленного стоят заявленными числами', () => {
    expect(PREVIEW_CHUNK_BYTES).toBe(1024 * 1024);
    expect(PREVIEW_LOADED_LIMIT_BYTES).toBe(8 * 1024 * 1024);
    expect(PREVIEW_CHUNK_BYTES).toBeLessThan(PREVIEW_LOADED_LIMIT_BYTES);
  });

  it('следующее окно начинается ровно за прочитанным и просит кусок', () => {
    expect(previewNextWindow(2 * MEB, 12 * MEB, false)).toEqual({ offset: 2 * MEB, maxBytes: MEB });
  });

  it('последнее окно у конца файла просит остаток, а не целый кусок', () => {
    expect(previewNextWindow(3 * MEB, 4 * MEB, false)).toEqual({ offset: 3 * MEB, maxBytes: MEB });
    expect(previewNextWindow(4 * MEB - 100, 4 * MEB, false)).toEqual({ offset: 4 * MEB - 100, maxBytes: 100 });
  });

  it('прочитанный файл, неизвестный размер и конец файла догрузку не просят', () => {
    expect(previewNextWindow(2 * MEB, 2 * MEB, false)).toBeNull();
    expect(previewNextWindow(2 * MEB, 1 * MEB, false)).toBeNull();
    expect(previewNextWindow(2 * MEB, null, false)).toBeNull();
    expect(previewNextWindow(0, 12 * MEB, true)).toBeNull();
  });

  it('потолок накопленного останавливает догрузку раньше конца файла', () => {
    expect(previewNextWindow(8 * MEB, 12 * MEB, false)).toBeNull();
    expect(previewNextWindow(8 * MEB - 1, 12 * MEB, false)).toEqual({ offset: 8 * MEB - 1, maxBytes: 1 });
  });

  it('окно не переползает через потолок накопленного', () => {
    expect(previewNextWindow(7 * MEB, 64 * MEB, false)?.maxBytes).toBe(MEB);
    expect(previewNextWindow(8 * MEB - 4096, 64 * MEB, false)?.maxBytes).toBe(4096);
  });

  it('ответ короче запрошенного значит конец файла', () => {
    expect(previewWindowReachedEnd(MEB - 1, MEB)).toBe(true);
    expect(previewWindowReachedEnd(0, MEB)).toBe(true);
    // Ровно потолок — не конец: байт в файле ещё может быть, и проверка обязана это видеть.
    expect(previewWindowReachedEnd(MEB, MEB)).toBe(false);
  });

  it('склейка добавляет окно к накопленному телу', () => {
    const head = Uint8Array.from([1, 2, 3]);
    const joined = appendPreviewBytes(head, Uint8Array.from([4, 5]));
    expect(Array.from(joined)).toEqual([1, 2, 3, 4, 5]);
    expect(Array.from(head)).toEqual([1, 2, 3]);
  });

  it('пустой ответ оставляет прежнее тело, а не пустое', () => {
    const head = Uint8Array.from([1, 2, 3]);
    expect(appendPreviewBytes(head, new Uint8Array(0))).toBe(head);
    expect(Array.from(appendPreviewBytes(new Uint8Array(0), Uint8Array.from([9])))).toEqual([9]);
  });

  it('плашка предела называет потолок, показанное и полное размеры', () => {
    expect(previewLoadLimitNotice(8 * MEB, 12 * MEB))
      .toBe('окно догружает до 8.00 МиБ — показано 8.00 МиБ из 12.0 МиБ');
  });

  it('плашка молчит о пределе, когда файл влез или размера нет', () => {
    expect(previewLoadLimitNotice(2 * MEB, 12 * MEB)).toBeNull();
    expect(previewLoadLimitNotice(8 * MEB, 8 * MEB)).toBeNull();
    expect(previewLoadLimitNotice(8 * MEB, null)).toBeNull();
    expect(previewLoadLimitNotice(0, 12 * MEB)).toBeNull();
  });

  // Запас догружается пикселями, а не строками: высота строки знает окно, и привязка к
  // строкам сделала бы правило зависимым от масштаба вебвью.
  it('запас прокрутки стоит заявленными пикселями', () => {
    expect(PREVIEW_LOAD_AHEAD_PX).toBe(240);
  });

  it('до конца тела считается расстояние от нижней кромки видимой части', () => {
    // 3 760 + 400 = 4 160 ниже низа файла на 240 px — ровно запас, и дальше просим.
    expect(previewNearBodyEnd(3_760, 400, 4_000)).toBe(true);
    expect(previewNearBodyEnd(3_360, 400, 4_000)).toBe(true);
    // Пиксель выше запаса — до конца ещё далеко, и читать рано.
    expect(previewNearBodyEnd(3_359, 400, 4_000)).toBe(false);
    expect(previewNearBodyEnd(0, 400, 4_000)).toBe(false);
  });

  it('тело без прокрутки считается дошедшим до конца', () => {
    // В jsdom вся геометрия нулевая, и на нулях правило обязано давать «у конца»:
    // окно с коротким файлом не листается, а план дальше сам отказывает в запросе.
    expect(previewNearBodyEnd(0, 0, 0)).toBe(true);
    expect(previewNearBodyEnd(0, 400, 400)).toBe(true);
  });
});

describe('отказ догрузки по состоянию тела (TC 3.1, #253 (б), шаг 2)', () => {
  const MEB = 1024 * 1024;
  const bytes = (count: number) => new Uint8Array(count);
  // Плашки передаются состоянием, а не отдельными аргументами: если окно и панель решают
  // об одном по-разному, пользователь видит «Догружаю…» там, где ничего не грузится.
  it('готовое тело без плашек просит окно по плану', () => {
    expect(previewMoreRequest({ status: 'ready', bytes: bytes(2 * MEB) }, 12 * MEB))
      .toEqual({ offset: 2 * MEB, maxBytes: MEB });
  });

  it('не готовое состояние ничего не просит', () => {
    expect(previewMoreRequest({ status: 'loading' }, 12 * MEB)).toBeNull();
    expect(previewMoreRequest({ status: 'error', message: 'нет файла' }, 12 * MEB)).toBeNull();
  });

  it('идущая догрузка и оборванная не складываются в две', () => {
    const body = { status: 'ready' as const, bytes: bytes(2 * MEB) };
    expect(previewMoreRequest({ ...body, loadingMore: true }, 12 * MEB)).toBeNull();
    expect(previewMoreRequest({ ...body, loadError: 'файл занят другой программой' }, 12 * MEB)).toBeNull();
    // Пустая строка ошибки — тоже отказ: «плашка есть» и «ошибки нет» читаются одинаково.
    expect(previewMoreRequest({ ...body, loadError: '' }, 12 * MEB)).toEqual({ offset: 2 * MEB, maxBytes: MEB });
    expect(previewMoreRequest({ ...body, loadError: null }, 12 * MEB)).toEqual({ offset: 2 * MEB, maxBytes: MEB });
  });

  it('флаг конца файла глушит запрос там, где план ещё дал бы окно', () => {
    expect(previewNextWindow(2 * MEB, 12 * MEB, false)).not.toBeNull();
    expect(previewMoreRequest({ status: 'ready', bytes: bytes(2 * MEB), endReached: true }, 12 * MEB)).toBeNull();
    expect(previewMoreRequest({ status: 'ready', bytes: bytes(2 * MEB), endReached: false }, 12 * MEB))
      .toEqual({ offset: 2 * MEB, maxBytes: MEB });
  });

  it('прочитанный файл, неизвестный размер и потолок накопленного отказывают через состояние', () => {
    const body = { status: 'ready' as const, bytes: bytes(2 * MEB) };
    expect(previewMoreRequest(body, 2 * MEB)).toBeNull();
    expect(previewMoreRequest(body, null)).toBeNull();
    expect(previewMoreRequest({ status: 'ready', bytes: bytes(8 * MEB) }, 64 * MEB)).toBeNull();
  });
});

// Этап 194 (TC 3.2, #331 (б)): нумерация страниц переехала из окна `F3` в общий слой, потому
// что тот же список нужен поверхностям быстрого просмотра. Проверка держит связь «цифра →
// пункт списка», иначе док и окно начали бы считать страницы по-разному.
describe('цифра клавиатуры → страница разбора (TC 3.1, TC 3.2, #331 (б))', () => {
  it('единица берёт первый пункт, последняя цифра списка — последний', () => {
    expect(previewModeOfDigit('1')).toBe(PREVIEW_ENCODING_CHOICES[0].id);
    expect(previewModeOfDigit('6')).toBe(PREVIEW_ENCODING_CHOICES[5].id);
    // Порядок списка проверяется числами, а не строками: перестановка пункта меняет значащую
    // клавишу, и «цифра 3 → KOI8-R» обязана быть видна именно как договорённость.
    expect(previewModeOfDigit('3')).toBe('koi8-r');
    expect(previewModeOfDigit('4')).toBe('utf-8');
  });

  it('ноль возвращает автоопределение', () => {
    expect(previewModeOfDigit('0')).toBe('auto');
  });

  it('цифра вне списка и нецифра не выбирают страницу', () => {
    expect(previewModeOfDigit('7')).toBeNull();
    expect(previewModeOfDigit('9')).toBeNull();
    expect(previewModeOfDigit('a')).toBeNull();
    expect(previewModeOfDigit('')).toBeNull();
    // Дробная строка — не клавиша: `Number('1.5') - 1` дал бы нецелой индекс.
    expect(previewModeOfDigit('1.5')).toBeNull();
  });
});
