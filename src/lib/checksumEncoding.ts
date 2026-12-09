import { decodePreview } from './preview';

/// Разбор байт списка сумм (TC 1.12, #343). Донор открывает на сверку списки в ANSI,
/// UTF-8 с знаком кодировки и UTF-16 «с BOM или без»
/// (`.sandbox/tc-help/dlg_verifysfv.htm`), а окно просмотра такие байты считает
/// двоичными, поэтому списку нужен свой разбор: у него есть форма, по которой догадка
/// проверяется, и цена неверной догадки — не кривая текстовка, а ложный вердикт суммы.
///
/// Способ распознавания у донора не документирован, поэтому здесь он свой и консервативный:
/// UTF-16 без знака кодировки признаётся только когда нулевые байты лежат ровно на одной
/// чётности и тело после разбора остаётся печатным. Любой другой случай — отказ словом,
/// а не молчаливое сравнение побайтового мусора.

/// Сколько нулевых байтов на одной стороне нужно, чтобы признать UTF-16. Ниже порога ноль
/// — свойство двоичного тела: `[61 20 00 62]` даёт один ноль на чётной стороне, и без
/// порога такой файл стал бы «UTF-16BE» с печатным восточным мусором вместо отказа
/// (замер TextDecoder 09.12.2026: непечатности восточных знаков не снимают).
export const CHECKSUM_LIST_MIN_NULS = 4;

export type Utf16Order = 'utf-16le' | 'utf-16be';

export interface ListDecoded {
  text: string;
  /// Порядок байтов, названный по чётности нулей. `null` значит, что слой ничего не
  /// решал сверх разбора просмотра, и журнал о догадке молчит: признак обязан
  /// появляться ровно там, где догадка есть.
  order: Utf16Order | null;
}

export type ListRead = ListDecoded | { refusal: string };

/// Знак кодировки UTF-16 в первых двух байтах. Со знаком угадка по чётности была бы ложью
/// о происхождении выбора, и журнал назвал бы читаемый файл угаданным.
export function utf16BomOf(bytes: Uint8Array): Utf16Order | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}

/// Сколько нулей стоит на чётных и на нечётных смещениях. Обход идёт по всему телу, а не
/// по окну: один ноль на чужой стороне означает смешанное тело, и отказаться в нём честнее,
/// чем решить по первым килобайтам.
export function nulParity(bytes: Uint8Array): { even: number; odd: number } {
  let even = 0;
  let odd = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] !== 0x00) continue;
    if (i % 2 === 0) even += 1;
    else odd += 1;
  }
  return { even, odd };
}

/// Порядок байтов, который тело позволяет назвать: ноль на каждой стороне либо ниже
/// порога — это `null`, и решение остаётся за слоем просмотра (двоичное тело).
export function utf16OrderOf(bytes: Uint8Array): Utf16Order | null {
  const { even, odd } = nulParity(bytes);
  if (odd >= CHECKSUM_LIST_MIN_NULS && even === 0) return 'utf-16le';
  if (even >= CHECKSUM_LIST_MIN_NULS && odd === 0) return 'utf-16be';
  return null;
}

/// Печатность тела: знак замены означает оборванный кодовый блок, а управляющие знаки кроме
/// табуляции и переводов строк в списке появляются только из неверного порядка байтов.
/// Разбор строк здесь не участвует: он читает этот же текст, и сверка с ним согласовала бы
/// проверку с кодом, а не с байтами.
export function printableListBody(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) return false;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false;
  }
  return true;
}

/// Текст списка либо причина отказа. Однобайтные страницы и UTF-8 идут через общий разбор
/// просмотра: признака, который слой решал бы сам, у них нет.
export function decodeChecksumList(
  bytes: Uint8Array,
  options: { truncated?: boolean } = {},
): ListRead {
  if (utf16BomOf(bytes) === null) {
    const order = utf16OrderOf(bytes);
    if (order !== null) {
      // Нечётный хвост на потолке чтения — середина кодового блока. Он снимается только
      // когда обрезка названа явно: без признака тот же байт был бы порченным файлом,
      // а не усечённым списком.
      const body =
        options.truncated === true && bytes.length % 2 === 1
          ? bytes.subarray(0, bytes.length - 1)
          : bytes;
      const text = new TextDecoder(order).decode(body);
      if (!printableListBody(text)) {
        return { refusal: 'похож на UTF-16 без знака кодировки, но тело после разбора непечатное' };
      }
      return { text, order };
    }
  }
  const decoded = decodePreview(bytes);
  if (decoded.binary) return { refusal: 'не похож на текстовый список' };
  return { text: decoded.text, order: null };
}

/// Название распознанного порядка для журнала. Функция принимает только два UTF-16 порядка:
/// однобайтные страницы и UTF-8 слой не выбирает сам, поэтому подписывать их нечем.
export function utf16OrderLabel(order: Utf16Order): string {
  return order === 'utf-16le'
    ? 'UTF-16 с прямым порядком байтов'
    : 'UTF-16 с обратным порядком байтов';
}
