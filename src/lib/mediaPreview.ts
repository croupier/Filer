import { formatBytes } from './format';
import { PREVIEW_IMAGE_LIMIT_BYTES } from './imagePreview';

/// Этап 173 (TC 3.1, #253 (д) шаг 3): мультимедиа во внутреннем просмотрщике.
///
/// Донорский Lister играет звук и видео сам: «Media player mode: The built-in media player
/// uses the installed Windows media codecs to play music and video… When viewing multimedia
/// files or listening to music, Lister will switch at the end of a file automatically to the
/// next file (playlist function)» и перечисляет клавиши — «M =Mute», «Arrow up/down =change
/// volume in 1% steps», «Ctrl/Shift+up/down =change volume in 10% steps»
/// (`.sandbox/tc-help/listercontents.htm`). Здесь тот же приём, что с растром на Этапе 168:
/// окно получает байты, а движок вебвью играет их через `Blob` — нового зависимого кода и
/// своего декодера не появляется.
///
/// Форматы узнаются по магическим знакам, а не по расширению — окно уже держит байты, а
/// расширение расходится с содержимым. Взяты те контейнеры, которые движок играет из тела
/// без внешних кодеков: MPEG-1 Layer III, WAV, FLAC, Ogg, MP4/M4A, WebM, Matroska, AVI.
///
/// Молчаливые поведения, закрытые слоем:
/// - обрезанный по потолку чтения файл не играется молча: плеер на усечённом теле либо
///   встаёт на первой секунде, либо не отвечает вовсе, поэтому отказ назван прочитанными
///   байтами и потолком — той же формулировкой, что у растра;
/// - размер объекта неизвестен и конец не подтверждён: остановка на потолке неотличима от
///   конца файла, и показывать такое как целый трек нельзя;
/// - шаг громкости не выходит за края шкалы: 0 % и 100 % остаются собой, иначе плашка
///   разошлась бы с фактической громкостью элемента;
/// - выключенный звук не меняет шкалу: `mute` снимает слышимость, а не процент, поэтому
///   плашка называет и то, и другое.

/// Распознанные контейнеры. `m4a` отделён от `mp4`, потому что у них разные подписи в
/// бренде `ftyp`, а элемент нужен разный: аудио без видеодорожки выглядит пустым окном.
export type MediaKind = 'mp3' | 'wav' | 'flac' | 'ogg' | 'm4a' | 'mp4' | 'webm' | 'mkv' | 'avi';

export type MediaElement = 'audio' | 'video';

const MEDIA_LABEL: Record<MediaKind, string> = {
  mp3: 'MP3',
  wav: 'WAV',
  flac: 'FLAC',
  ogg: 'OGG',
  m4a: 'M4A',
  mp4: 'MP4',
  webm: 'WEBM',
  mkv: 'MKV',
  avi: 'AVI',
};

/// MIME уходит в `Blob`: элемент смотрит на тип содержимого объекта, а не на расширение.
const MEDIA_MIME: Record<MediaKind, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wave',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
};

const MEDIA_ELEMENT: Record<MediaKind, MediaElement> = {
  mp3: 'audio',
  wav: 'audio',
  flac: 'audio',
  ogg: 'audio',
  m4a: 'audio',
  mp4: 'video',
  webm: 'video',
  mkv: 'video',
  avi: 'video',
};

export function mediaLabel(kind: MediaKind): string {
  return MEDIA_LABEL[kind];
}

/// Потолок одного ответа `preview_object` — тот же, что у растра: медиа, как и картинка,
/// показывается целым файлом, а догрузка по прокрутке остаётся свойством текста.
export const PREVIEW_MEDIA_LIMIT_BYTES = PREVIEW_IMAGE_LIMIT_BYTES;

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

/// Ищет подпись формата в первых байтах — так устроено поле `DocType` у Matroska и WebM:
/// оно идёт в заголовке, но не на фиксированном смещении.
const findAscii = (bytes: Uint8Array, text: string, span: number) => {
  const limit = Math.min(bytes.length - text.length, span);
  for (let i = 0; i <= limit; i += 1) if (ascii(bytes, i, text)) return true;
  return false;
};

/// Синхронное слово кадра MPEG: первый байт целиком из единиц, три старших бита второго
/// тоже, а версии, скорости потока и частоты обязан быть не зарезервированным значением.
/// Проверка держится трёх байтов: больше у короткого тела нет, и четвёртый менять смысла
/// нет — он переносит данные кадра, а не признак формата.
function looksLikeMp3Frame(bytes: Uint8Array): boolean {
  if (bytes.length < 3) return false;
  const b1 = bytes[1];
  const b2 = bytes[2];
  return bytes[0] === 0xff
    && (b1 & 0xe0) === 0xe0
    && (b1 & 0x18) !== 0x00
    && (b2 & 0xf0) !== 0xf0
    && (b2 & 0x0c) !== 0x0c;
}

/// Формат по первым байтам. От самых специфичных подписей к коротким: у `RIFF` обязательны
/// ещё четыре знака на смещении 8, а `ID3` предшествует первому кадру MP3 не всегда.
export function sniffMediaKind(bytes: Uint8Array): MediaKind | null {
  if (bytes.length === 0) return null;
  // Порядковая метка UTF-16 (`FF FE`) проходит и как синхронное слово MPEG-кадра: текстовый
  // файл с BOM иначе стал бы треком. `FE FF` отсекается самим первым байтом.
  if (startsWith(bytes, [0xff, 0xfe])) return null;
  if (ascii(bytes, 0, 'ID3')) return 'mp3';
  if (ascii(bytes, 0, 'fLaC')) return 'flac';
  if (ascii(bytes, 0, 'OggS')) return 'ogg';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE')) return 'wav';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'AVI ')) return 'avi';
  if (ascii(bytes, 4, 'ftyp')) return ascii(bytes, 8, 'M4A ') ? 'm4a' : 'mp4';
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    return findAscii(bytes, 'webm', 64) ? 'webm' : 'mkv';
  }
  if (looksLikeMp3Frame(bytes)) return 'mp3';
  return null;
}

export interface MediaPlan {
  kind: MediaKind;
  label: string;
  mime: string;
  element: MediaElement;
  /// Файл показывается: тело цело и не пусто.
  show: boolean;
  /// Причина отказа — готовая строка плашки. `null` только когда показывать можно.
  notice: string | null;
}

/// Решает про показ мультимедиа. `size` — размер из строки панели (его может не быть),
/// `endReached` — подтверждение, что следующего окна нет. `null` возвращается, когда байты
/// не медиа: окно остаётся на текстовом или двоичном показе и ничего не обещает.
export function planMediaPreview(
  bytes: Uint8Array,
  size: number | null,
  endReached: boolean,
): MediaPlan | null {
  const kind = sniffMediaKind(bytes);
  if (kind === null) return null;
  const label = MEDIA_LABEL[kind];
  const mime = MEDIA_MIME[kind];
  const element = MEDIA_ELEMENT[kind];

  // Байт меньше размера объекта — значит в окне лежал префикс, а не файл.
  if (size !== null && bytes.length < size) {
    return {
      kind,
      label,
      mime,
      element,
      show: false,
      notice: `${label}: прочитано ${formatBytes(bytes.length)} из ${formatBytes(size)} — `
        + `целый файл в потолок чтения ${formatBytes(PREVIEW_MEDIA_LIMIT_BYTES)} не влез`,
    };
  }
  // Размер неизвестен и конец не подтверждён: остановка на потолке неотличима от конца.
  if (size === null && !endReached) {
    return {
      kind,
      label,
      mime,
      element,
      show: false,
      notice: `${label}: размер объекта неизвестен, а чтение не подтверждено до конца — `
        + 'показываем только целые файлы',
    };
  }
  return { kind, label, mime, element, show: true, notice: null };
}

/// Громкость по донорским шагам: стрелка — 1 %, `Ctrl`/`Shift`+стрелка — 10 %
/// («change volume in 1% steps», «change volume in 10% steps», `.sandbox/tc-help/listercontents.htm`).
export const VOLUME_STEP_PERCENT = 1;
export const VOLUME_BIG_STEP_PERCENT = 10;

/// Шкала элемента — доли, а плашка — проценты: граница держится в слое, чтобы окно
/// не переводило их по месту и не расходилось с подписью.
export const VOLUME_MIN_PERCENT = 0;
export const VOLUME_MAX_PERCENT = 100;

/// 100 % — состояние до первого шага: элемент играет на системную громкость, и окно не
/// имеет права тихонько её снижать при открытии.
export const VOLUME_DEFAULT_PERCENT = 100;

/// Шаг по клавише: `1` — громче, `-1` — тише, `null` — клавиша не про громкость.
/// Таблица живёт здесь, а не в обработчике окна: `preventDefault` обязан ставиться
/// только после ответа «клавиша наша», иначе чужая стрелка лишится прокрутки тела.
export function volumeStepOfKey(key: string): 1 | -1 | null {
  if (key === 'ArrowUp') return 1;
  if (key === 'ArrowDown') return -1;
  return null;
}

/// Соседний процент по шкале. За краями возвращается тот же процент: окно по нему видит,
/// что двигать громкость некуда, и не меняет состояние впустую.
export function volumeByStep(percent: number, delta: 1 | -1, big: boolean): number {
  const step = (big ? VOLUME_BIG_STEP_PERCENT : VOLUME_STEP_PERCENT) * delta;
  return Math.max(VOLUME_MIN_PERCENT, Math.min(VOLUME_MAX_PERCENT, percent + step));
}

/// Проценты шкалы → свойство элемента.
export function volumeRatio(percent: number): number {
  return percent / VOLUME_MAX_PERCENT;
}

/// Подпись громкости: выключенный звук называет и себя, и процент, иначе пользователь не
/// понял бы, чем «0 %» отличается от «звук выключен при 40 %».
export function formatVolumeLabel(percent: number, muted: boolean): string {
  if (muted) return `звук выключен, громкость ${percent} %`;
  return `громкость ${percent} %`;
}
