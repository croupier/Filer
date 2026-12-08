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

/// Что показывает слой разбора: автоопределение либо страница, выбранная пользователем.
/// Тип живёт здесь, а не в окне `F3`, потому что та же шкала нужна поверхностям быстрого
/// просмотра (TC 3.2, #331 (б)): у дока и окна свои клавиши, но тот же разбор байт.
export type PreviewMode = PreviewEncoding | 'auto';

/// Цифра клавиатуры → режим: позиция страницы в списке `PREVIEW_ENCODING_CHOICES`. Числом
/// подписан каждый пункт и у донора (`.sandbox/tc-help/lister__encoding_menu.htm`), но там в
/// скобках номер кодовой страницы — «ANSI (local codepage) (0)», «Cyrillic KOI8-R (20866)»,
/// а не порядок в меню, поэтому нумерация своя и с донорскими числами не совпадает.
/// Нуль — возврат к автоопределению: своего пункта у донора нет, но без выхода из ручного
/// режима цифра 0 была бы ловушкой.
export function previewModeOfDigit(digit: string): PreviewMode | null {
  if (digit === '0') return 'auto';
  const index = Number(digit) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= PREVIEW_ENCODING_CHOICES.length) return null;
  return PREVIEW_ENCODING_CHOICES[index].id;
}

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

/// Сколько байт просит одна догрузка (TC 3.1, #253 (б)). Меньше потолка первого
/// чтения нарочно: тело окна копится, а разбор идёт по всему накопленному буферу,
/// поэтому каждая догрузка стоит дороже предыдущей. По замеру на macOS-зеркале
/// (`.sandbox/probe-155.mjs`, 06.12.2026) 1 МиБ разбирается за 2.9 мс, 2 МиБ — за 5.2 мс.
export const PREVIEW_CHUNK_BYTES = 1024 * 1024;

/// Потолок накопленного тела окна. Дальше догрузка не идёт, и окно обязана назвать это
/// словами: молча остановиться на 8 МиБ стотысяц-строчного лога значило бы выдать
/// начало за целый файл. Выбран по тому же замеру: 8 МиБ разбираются за 20.6 мс и дают
/// ~144 тыс. строк, 16 МиБ — уже 32.2 мс. Цена отрисовки такого тела в webview
/// живым прогоном не измерена и остаётся в #253.
export const PREVIEW_LOADED_LIMIT_BYTES = 8 * 1024 * 1024;

/// Запрос следующего окна чтения: смещение в байтах от начала файла и потолок ответа.
/// `null` значит «догружать нечего»: файл прочитан до конца, упёрся в потолок окна, а
/// размер неизвестен и планировать не от чего.
export interface PreviewWindowRequest {
  offset: number;
  maxBytes: number;
}

export function previewNextWindow(
  loaded: number,
  size: number | null,
  endReached: boolean,
): PreviewWindowRequest | null {
  // Короткий ответ — верный признак конца файла, и он важнее размера из списка:
  // файл мог сократиться после листинга, и тогда «догружай» уходило бы в вечный ноль.
  if (endReached) return null;
  if (size === null || loaded >= size) return null;
  if (loaded >= PREVIEW_LOADED_LIMIT_BYTES) return null;
  const room = Math.min(size - loaded, PREVIEW_LOADED_LIMIT_BYTES - loaded);
  return { offset: loaded, maxBytes: Math.min(PREVIEW_CHUNK_BYTES, room) };
}

/// Дочитался ли файл этим окном: ответ короче запрошенного может означать только конец,
/// потому что команда упирается в потолок, только когда байт хватает.
export function previewWindowReachedEnd(chunkLength: number, maxBytes: number): boolean {
  return chunkLength < maxBytes;
}

/// Накопленное тело: старое окно плюс новое. Отдельная функция, а не `concat` в окне,
/// потому что пустой ответ обязан оставить прежнее тело тем же типом, а не `undefined`.
export function appendPreviewBytes(head: Uint8Array, chunk: Uint8Array): Uint8Array {
  if (chunk.length === 0) return head;
  const joined = new Uint8Array(head.length + chunk.length);
  joined.set(head);
  joined.set(chunk, head.length);
  return joined;
}

/// Плашка предела догрузки: чем именно тело не цело, когда окно остановилось на своём
/// потолке, а не на конце файла. `null` — догружать было нечего или файл влез целиком.
export function previewLoadLimitNotice(loaded: number, size: number | null): string | null {
  if (size === null) return null;
  if (loaded < PREVIEW_LOADED_LIMIT_BYTES) return null;
  if (loaded >= size) return null;
  return `окно догружает до ${formatBytes(PREVIEW_LOADED_LIMIT_BYTES)} — показано ${formatBytes(loaded)} из ${formatBytes(size)}`;
}

/// Сколько пикселей тела остаётся до конца, чтобы попросить следующее окно. Запас нужен:
/// колесо мыши идёт рывками, и без него пользователь каждый раз ждал бы новый ответ
/// посреди экрана. 240 px — примерно 15 строк тела при высоте строки 16 px.
export const PREVIEW_LOAD_AHEAD_PX = 240;

/// Дошёл ли прокрут до конца тела. Тело, которое целиком видно без прокрутки, считается
/// дошедшим: отдельного способа листать его нет, а следующий запрос слой всё равно
/// отклоняет, когда файл прочитан.
export function previewNearBodyEnd(scrollTop: number, clientHeight: number, scrollHeight: number): boolean {
  return scrollHeight - (scrollTop + clientHeight) <= PREVIEW_LOAD_AHEAD_PX;
}

/// Состояние тела окна: что читается, а что уже нельзя. `ready` держит байты и три флага
/// догрузки; отсутствие флага читается как «не дочитано, не грузится, без ошибки», поэтому
/// первое чтение не обязано выдумывать их значения.
export type PreviewView =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
    status: 'ready';
    bytes: Uint8Array;
    /// Ответ был короче запрошенного или окно упёрлось в потолок: байтов больше нет.
    endReached?: boolean;
    /// В пути ответ за следующим окном.
    loadingMore?: boolean;
    /// Догрузка оборвалась; показанное тело при этом остаётся.
    loadError?: string | null;
  };

/// Просить ли следующее окно для текущего состояния тела. Здесь собраны все отказы,
/// иначе окно и панель решали бы одно по-разному: окно не знает потолка накопленного,
/// а панель не знает, что ответ ещё в пути.
export function previewMoreRequest(view: PreviewView, size: number | null): PreviewWindowRequest | null {
  if (view.status !== 'ready') return null;
  if (view.loadingMore || view.loadError) return null;
  return previewNextWindow(view.bytes.length, size, view.endReached ?? false);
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
