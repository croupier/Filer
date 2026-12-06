import { formatBytes } from './format';

/// Этап 168 (TC 3.1, #253 (г) шаг 1): растровые картинки и зум во внутреннем просмотрщике.
///
/// Донор показывает растры в том же окне `F3`: «allows you to view files of almost any
/// size … in text, Unicode, HTML, binary or hex format, bitmap graphics (bmp, jpg, gif,
/// png), multimedia files, and also RTF files» — и прямо называет исключение для них: «It
/// keeps only a small part of the file in memory (except for bitmaps)»
/// (`.sandbox/tc-help/listercontents.htm`). Значит картинку нельзя показать из префикса:
/// нужен целый файл, и потолок чтения обязан быть назван до первого вывода, а не после
/// половинки картинки. Отсюда `planImagePreview`: он решает «показывать или назвать
/// причину» по байтам, по размеру из списка и по признаку дочитанности — и решает один
/// раз, чтобы окно не додумывало.
///
/// Форматы узнаются по магическим знакам, а не по расширению: окно уже держит байты, а
/// расширение расходится с содержимым чаще, чем кодировка с текстом. Список сознательно
/// донорский (bmp, jpg, gif, png) плюс webp, который движок рисует из того же тела без
/// нового зависимого кода. WMF не принимается — от него отказался сам донор: «WMF images
/// have been disabled in Lister+Thumbnails for security reasons (security hole in
/// Windows)» (`.sandbox/tc-help/listercontents.htm`).
///
/// Зум — донорский: «Images can be zoomed in or out using the +/- keys on the numeric
/// keypad or Ctrl+mouse wheel. The current zoom factor in percent is shown on the right
/// side of the menu bar. Ctrl+0 resets the zoom factor to 100%». Лестница процентов
/// задана списком, а не множителем: `100 * 1.25^n` уходит в дробь, и «текущий
/// коэффициент» перестал бы совпадать с подписью после нескольких шагов.
///
/// Молчаливые поведения, закрытые слоем:
/// - картинка больше потолка чтения не показывается частично: обрезанный PNG или JPEG
///   движок либо рисует «до половины», либо отказывает молча, поэтому причина называется
///   числом прочитанного и числом потолка;
/// - дочитанность определяется по размеру объекта и по признаку конца файла, а не по
///   длине ответа: объект с нулевым размером в `metadata` выглядит как «прочитано всё»,
///   хотя байтов нет;
/// - пустое тело — не картинка: нюх по нулю байт возвращает `null`, и окно остаётся на
///   плашке «Файл пуст»;
/// - зум ограничен краями лестницы: шаг за верхним краем возвращает тот же процент, и
///   плашка не может разойтись с фактическим размером.

/// Распознанные растровые форматы — только те, что движок рисует из тела без внешних
/// декодеров и без нового зависимого кода.
export type RasterKind = 'png' | 'jpeg' | 'gif' | 'bmp' | 'webp';

/// MIME по формату: уходит в `Blob`, потому что `<img>` смотрит на тип содержимого
/// объекта, а не на расширение файла.
const RASTER_MIME: Record<RasterKind, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
};

/// Подпись формата в плашке: `JPEG`, а не `jpeg` — пользователь читает её как название.
const RASTER_LABEL: Record<RasterKind, string> = {
  png: 'PNG',
  jpeg: 'JPEG',
  gif: 'GIF',
  bmp: 'BMP',
  webp: 'WEBP',
};

export function rasterMime(kind: RasterKind): string {
  return RASTER_MIME[kind];
}

export function rasterLabel(kind: RasterKind): string {
  return RASTER_LABEL[kind];
}

/// Потолок, который команда `preview_object` отдаёт за один ответ (см. `MAX_PREVIEW_BYTES`
/// в `src-tauri/src/preview.rs`). Картинка обязана целиком в него попасть: растр читается
/// весь, а догрузка по прокрутке — свойство текстового показа.
export const PREVIEW_IMAGE_LIMIT_BYTES = 2 * 1024 * 1024;

const startsWith = (bytes: Uint8Array, head: number[]) => {
  if (bytes.length < head.length) return false;
  for (let i = 0; i < head.length; i += 1) if (bytes[i] !== head[i]) return false;
  return true;
};

const ascii = (bytes: Uint8Array, at: number, text: string) => {
  if (bytes.length < at + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[at + i] !== text.charCodeAt(i)) return false;
  }
  return true;
};

/// Формат по первым байтам. От самых специфичных к самым коротким: у JPEG обязательны три
/// байта, у WEBP надо смотреть ещё и смещение 8, а «BM» — два байта, поэтому он последний.
export function sniffRasterKind(bytes: Uint8Array): RasterKind | null {
  if (bytes.length === 0) return null;
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return 'gif';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'webp';
  if (ascii(bytes, 0, 'BM')) return 'bmp';
  return null;
}

export interface ImagePlan {
  kind: RasterKind;
  mime: string;
  /// Картинка показывается: тело цело и не пусто.
  show: boolean;
  /// Причина отказа — готовая строка плашки. `null` только когда показывать можно.
  notice: string | null;
}

/// Решает про показ растра. `size` — размер из строки панели (его может не быть),
/// `endReached` — подтверждение, что следующего окна нет. `null` возвращается, когда байты
/// не раст: окно остаётся на текстовом или двоичном показе и ничего не обещает.
export function planImagePreview(
  bytes: Uint8Array,
  size: number | null,
  endReached: boolean,
): ImagePlan | null {
  const kind = sniffRasterKind(bytes);
  if (kind === null) return null;
  const label = RASTER_LABEL[kind];
  const mime = RASTER_MIME[kind];

  // Байт меньше размера объекта — значит в окне лежал префикс, а не файл.
  if (size !== null && bytes.length < size) {
    return {
      kind,
      mime,
      show: false,
      notice: `${label}: прочитано ${formatBytes(bytes.length)} из ${formatBytes(size)} — `
        + `целый файл в потолок чтения ${formatBytes(PREVIEW_IMAGE_LIMIT_BYTES)} не влез`,
    };
  }
  // Размер неизвестен и конец не подтверждён: остановка на потолке неотличима от конца.
  if (size === null && !endReached) {
    return {
      kind,
      mime,
      show: false,
      notice: `${label}: размер объекта неизвестен, а чтение не подтверждено до конца — `
        + 'показываем только целые файлы',
    };
  }
  return { kind, mime, show: true, notice: null };
}

/// Проценты зума по донорской лестнице: шаг всегда соседнее значение списка, поэтому
/// коэффициент — целое число, а не накопленная дробь.
export const ZOOM_STEPS = [25, 50, 75, 100, 150, 200, 300, 400, 600, 800];

/// 100 % — донорское состояние до первого шага: «Ctrl+0 resets the zoom factor to 100%».
export const ZOOM_DEFAULT = 100;

export const ZOOM_MIN = ZOOM_STEPS[0];
export const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];

/// Клавиши зума: основная строка (`+` и `=` на ней же), цифровая клавиатура и её имена в
/// части движков (`Add`/`Subtract`).
const ZOOM_IN_KEYS = ['+', '=', 'Add'];
const ZOOM_OUT_KEYS = ['-', 'Subtract'];

/// Шаг зума по клавише: `1` — приблизить, `-1` — отдалить, `null` — клавиша не про зум.
export function zoomStepOfKey(key: string): 1 | -1 | null {
  if (ZOOM_IN_KEYS.includes(key)) return 1;
  if (ZOOM_OUT_KEYS.includes(key)) return -1;
  return null;
}

/// Соседний процент по лестнице. За краями возвращается тот же процент: окно по нему
/// видит, что двигать картинку некуда, и не меняет состояние впустую.
export function zoomByStep(percent: number, delta: 1 | -1): number {
  if (delta > 0) {
    const higher = ZOOM_STEPS.find((step) => step > percent);
    return higher ?? ZOOM_MAX;
  }
  const lower = [...ZOOM_STEPS].reverse().find((step) => step < percent);
  return lower ?? ZOOM_MIN;
}

/// Зум по колесу с `Ctrl` — второй донорский вход. Направление берётся из знака `deltaY`:
/// колесо вверх приближает. Нулевой ход — не жест, а пустое событие.
export function zoomByWheel(deltaY: number): 1 | -1 | null {
  if (deltaY === 0) return null;
  return deltaY < 0 ? 1 : -1;
}

/// Подпись коэффициента: донор держит проценты в правой части строки меню.
export function formatZoomLabel(percent: number): string {
  return `${percent} %`;
}

/// Размер картинки в пикселях при текущем коэффициенте. Округление до целого: дробные
/// `width`/`height` движок рисует размытием по границе пикселя.
export function zoomedSize(
  natural: { width: number; height: number },
  percent: number,
): { width: number; height: number } {
  const factor = percent / 100;
  return { width: Math.round(natural.width * factor), height: Math.round(natural.height * factor) };
}
