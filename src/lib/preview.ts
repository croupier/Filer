import { formatBytes } from './format';

/// Этап 146 (TC 3.1, шаг 1): разбор байт объекта для внутреннего просмотрщика.
///
/// Слой чистый: на вход `Uint8Array` (его отдаёт `readPreviewBytes` из `files.ts`, а там
/// — команда `preview_object`), на выход — текст с названной кодировкой. Байты читаются
/// префиксом, поэтому здесь нет ни асинхронности, ни обращения к файловой системе:
/// усечение считается по размеру объекта из списка панели, потому что команда отдаёт
/// только байты.
///
/// Сырое тело выбрано не ради скорости: `Vec<u8>` через JSON — это массив чисел, ~8 МБ
/// текста на 2 МиБ байт, и тип ответа во фронтенде тоже стал бы другим.
///
/// Автоопределение повторяет донора, а не превосходит его. Lister сам разбирает только
/// явные признаки — BOM UTF-16 и валидность UTF-8 (`.sandbox/tc-help/
/// lister__encoding_menu.htm`, `.sandbox/tc-help/dialog_choose_encoding.htm`); однобайтные
/// страницы он берёт локальной кодировкой по умолчанию и предоставляет пользователю меню
/// Encoding с пунктами «ANSI (local codepage) (0)», «ASCII/DOS (local codepage) (1)»,
/// «Cyrillic KOI8-R (20866)». Угадывать между ANSI, OEM и KOI8-R по «читаемости» мы не
/// стали: замер на фикстурах (`.sandbox/probe-146.mjs`, 06.12.2026) показал, что баллы
/// читаемости не меняют победителя ни на одном образце, а рамка псевграфики из-за них
/// наоборот получала чужую страницу. Переключение страницы — окно (#253).
///
/// Молчаливые поведения, закрытые этим слоем:
/// - UTF-16 без BOM неотличим от двоичного файла (`п\0р\0и\0`), поэтому BOM решает, а
///   явный режим пользователя перекрывает автоопределение;
/// - префикс обрывается на середине многобайтного символа: последние до трёх байт
///   снимаются, и файл остаётся UTF-8 с признаком `tailCut`, иначе русская текстовка на
///   границе 2 МиБ уехала бы в ANSI побайтовым мусором;
/// - двоичный файл — отдельный признак, а не пустой текст: окно обязано сказать
///   «двоичный файл», а не «пустой файл»; ноль в теле ловится по всему окну нюха, а не
///   по доле непечатного, иначе однобайтовая страница скрыла бы ноль за буквой;
/// - файл из одной псевграфики остаётся текстом: .nfo-рамка — не двоичное тело.

export type PreviewEncoding =
  | 'utf-8'
  | 'utf-16le'
  | 'utf-16be'
  | 'windows-1251'
  | 'ibm866'
  | 'koi8-r';

/// Страница по умолчанию, когда байты не дают ни одного признака: локальная кодировка,
/// как у донора. Однобайтные страницы переключает пользователь, а не слой разбора.
export const PREVIEW_DEFAULT_ENCODING: PreviewEncoding = 'windows-1251';

/// Что показывает автоопределение и что предлагает пользователю окно просмотра.
/// Порядок — как в донорском меню Encoding: сначала однобайтные страницы, затем Unicode.
export const PREVIEW_ENCODING_CHOICES: { id: PreviewEncoding; label: string }[] = [
  { id: 'windows-1251', label: 'ANSI (1251)' },
  { id: 'ibm866', label: 'OEM (866)' },
  { id: 'koi8-r', label: 'KOI8-R' },
  { id: 'utf-8', label: 'UTF-8' },
  { id: 'utf-16le', label: 'UTF-16 LE' },
  { id: 'utf-16be', label: 'UTF-16 BE' },
];

export interface PreviewDecoded {
  text: string;
  encoding: PreviewEncoding;
  /// `false`, когда кодировку выбрал пользователь: тогда текст показывается как есть,
  /// даже если он похож на мусор, — иначе переключатель был бы бесполезен.
  auto: boolean;
  binary: boolean;
  /// Хвост префикса приходился на середину символа и был снят.
  tailCut: boolean;
}

/// Сколько байт нюхается на ноль: UTF-16 и двоичные тела обнаруживаются по началу
/// файла, читать для этого весь префикс не нужно.
const BINARY_SNIFF_BYTES = 4096;

/// Доля управляющих символов, после которой текст считается двоичным.
const BINARY_CONTROL_SHARE = 0.15;

/// Строка «показаны первые … из …»: `null`, когда файл влез целиком. Размер берётся
/// из списка панели — команда отдаёт только байты.
export function previewTruncationNotice(bytesRead: number, size: number): string | null {
  if (!(size > bytesRead)) return null;
  return `показаны первые ${formatBytes(bytesRead)} из ${formatBytes(size)}`;
}

export function decodePreview(bytes: Uint8Array, mode: PreviewEncoding | 'auto' = 'auto'): PreviewDecoded {
  if (bytes.length === 0) {
    // Пустой файл не имеет признаков, но назван обязан быть выбранной страницей:
    // иначе переключатель на пустом файле показал бы кодировку, которой никто не выбирал.
    return {
      text: '',
      encoding: mode === 'auto' ? PREVIEW_DEFAULT_ENCODING : mode,
      auto: mode === 'auto',
      binary: false,
      tailCut: false,
    };
  }
  if (mode !== 'auto') {
    // Явный выбор показывается как есть: окно не имеет права «исправлять» его своим
    // решением, иначе переключатель кодировки стал бы декорацией.
    return { text: decode(bytes, mode), encoding: mode, auto: false, binary: false, tailCut: false };
  }

  const utf16 = utf16Bom(bytes);
  if (utf16) {
    return { text: decode(bytes, utf16), encoding: utf16, auto: true, binary: false, tailCut: false };
  }
  if (hasNul(bytes)) {
    return { text: '', encoding: PREVIEW_DEFAULT_ENCODING, auto: true, binary: true, tailCut: false };
  }

  const utf8 = decodeUtf8Strict(bytes);
  if (utf8) {
    const binary = shareIsBinary(utf8.text);
    return {
      text: binary ? '' : utf8.text,
      encoding: 'utf-8',
      auto: true,
      binary,
      tailCut: utf8.tailCut,
    };
  }

  const text = decode(bytes, PREVIEW_DEFAULT_ENCODING);
  if (shareIsBinary(text)) {
    return { text: '', encoding: PREVIEW_DEFAULT_ENCODING, auto: true, binary: true, tailCut: false };
  }
  return { text, encoding: PREVIEW_DEFAULT_ENCODING, auto: true, binary: false, tailCut: false };
}

function decode(bytes: Uint8Array, encoding: PreviewEncoding): string {
  // `fatal: false`: байт вне страницы становится U+FFFD, и виден он как мусор, а не как
  // исключение — окно обязано показать файл, а не упасть.
  return new TextDecoder(encoding).decode(bytes);
}

function utf16Bom(bytes: Uint8Array): PreviewEncoding | null {
  if (bytes.length < 2) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}

function hasNul(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < end; i += 1) if (bytes[i] === 0x00) return true;
  return false;
}

/// UTF-8 проверяется строго: это единственный признак, который у однобайтовой страницы
/// и UTF-8 не общий. Обрезанный на границе префикса символ снимается по байту — до трёх,
/// длиннее в UTF-8 не бывает.
function decodeUtf8Strict(bytes: Uint8Array): { text: string; tailCut: boolean } | null {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let cut = 0; cut <= 3; cut += 1) {
    const head = cut === 0 ? bytes : bytes.subarray(0, Math.max(0, bytes.length - cut));
    try {
      return { text: decoder.decode(head), tailCut: cut > 0 };
    } catch {
      // не UTF-8 (или отрезанный хвост) — пробуем снять ещё байт
    }
  }
  return null;
}

function shareIsBinary(text: string): boolean {
  return controlShare(text) > BINARY_CONTROL_SHARE;
}

/// Доля управляющих символов: перевод строки и табуляция печатными не считаются.
/// `0x80`–`0x9f` — управляющая зона Windows-1251, она не появляется в осмысленном тексте.
function controlShare(text: string): number {
  if (text.length === 0) return 0;
  let controls = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if ((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || c === 0x7f || (c >= 0x80 && c <= 0x9f)) controls += 1;
  }
  return controls / text.length;
}
