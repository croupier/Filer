import { describe, expect, it } from 'vitest';
import {
  formatVolumeLabel,
  planMediaPreview,
  PREVIEW_MEDIA_LIMIT_BYTES,
  sniffMediaKind,
  VOLUME_BIG_STEP_PERCENT,
  VOLUME_DEFAULT_PERCENT,
  VOLUME_STEP_PERCENT,
  volumeByStep,
  volumeRatio,
  volumeStepOfKey,
} from './mediaPreview';

// Байты собираются литералами, а не фикстурами: подпись формата — ровно несколько первых
// байт, и проверка обязана показывать их глазами. Хвосты — нули, как в реальном теле.
const bytes = (...head: number[]) => new Uint8Array(head);
const ascii = (text: string) => Array.from(text).map((ch) => ch.charCodeAt(0));
const tail = (n: number) => Array.from({ length: n }, () => 0x00);

const ID3 = [...ascii('ID3'), 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x21];
const MP3_FRAME = [0xff, 0xfb, 0x90, 0x64, ...tail(4)];
const WAV = [...ascii('RIFF'), 0x24, 0x00, 0x00, 0x00, ...ascii('WAVE'), ...tail(4)];
const FLAC = [...ascii('fLaC'), ...tail(4)];
const OGG = [...ascii('OggS'), 0x00, 0x02, ...tail(6)];
const M4A = [0x00, 0x00, 0x00, 0x18, ...ascii('ftyp'), ...ascii('M4A '), ...tail(4)];
const MP4 = [0x00, 0x00, 0x00, 0x18, ...ascii('ftyp'), ...ascii('isom'), ...tail(4)];
const WEBM = [0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00, ...ascii('webm'), ...tail(4)];
const MKV = [0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00, ...ascii('matroska'), ...tail(4)];
const AVI = [...ascii('RIFF'), 0x24, 0x00, 0x00, 0x00, ...ascii('AVI '), ...tail(4)];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, ...tail(4)];

describe('понюх мультимедиа по первым байтам', () => {
  it('узнаёт каждый из девяти контейнеров', () => {
    expect(sniffMediaKind(bytes(...ID3))).toBe('mp3');
    expect(sniffMediaKind(bytes(...MP3_FRAME))).toBe('mp3');
    expect(sniffMediaKind(bytes(...WAV))).toBe('wav');
    expect(sniffMediaKind(bytes(...FLAC))).toBe('flac');
    expect(sniffMediaKind(bytes(...OGG))).toBe('ogg');
    expect(sniffMediaKind(bytes(...M4A))).toBe('m4a');
    expect(sniffMediaKind(bytes(...MP4))).toBe('mp4');
    expect(sniffMediaKind(bytes(...WEBM))).toBe('webm');
    expect(sniffMediaKind(bytes(...MKV))).toBe('mkv');
    expect(sniffMediaKind(bytes(...AVI))).toBe('avi');
  });

  it('различает аудио и видео по телу, а не по расширению', () => {
    // Один и тот же `ftyp` с разными брендами: `M4A ` играет звуком, `isom` — картинкой.
    expect(planMediaPreview(bytes(...M4A), M4A.length, true)?.element).toBe('audio');
    expect(planMediaPreview(bytes(...MP4), MP4.length, true)?.element).toBe('video');
    expect(planMediaPreview(bytes(...WAV), WAV.length, true)?.element).toBe('audio');
    expect(planMediaPreview(bytes(...AVI), AVI.length, true)?.element).toBe('video');
  });

  it('у EBML ищет DocType: webm отличается от mkv, а обрыв заголовка остаётся mkv', () => {
    expect(sniffMediaKind(bytes(...WEBM))).toBe('webm');
    expect(sniffMediaKind(bytes(...MKV))).toBe('mkv');
    // Только четыре байта EBML без DocType: окно не имеет права обещать `video/webm`.
    expect(sniffMediaKind(bytes(0x1a, 0x45, 0xdf, 0xa3))).toBe('mkv');
  });

  it('JPEG остаётся картинкой, а текст — текстом', () => {
    // `ff d8 ff e0` — синхрословение JPEG: три старших бита второго байта там тоже единицы,
    // поэтому слой обязан отсеивать картинку зарезервированным значением версии.
    expect(sniffMediaKind(bytes(...JPEG))).toBeNull();
    expect(sniffMediaKind(bytes(...ascii('hello world')))).toBeNull();
    expect(sniffMediaKind(bytes(...ascii('RIFF')))).toBeNull();
    expect(sniffMediaKind(bytes(...ascii('ftyp')))).toBeNull();
  });

  it('порядковая метка UTF-16 не превращает текст в трек', () => {
    // `FF FE` проходит и как синхронное слово MPEG-кадра: без явного исключения файл
    // «привет» в UTF-16 открылся бы плашкой про не влезший в потолок MP3.
    expect(sniffMediaKind(bytes(0xff, 0xfe, 0x61, 0x00, 0x62, 0x00))).toBeNull();
    expect(sniffMediaKind(bytes(0xfe, 0xff, 0x00, 0x61))).toBeNull();
  });

  it('пустое тело — не медиа', () => {
    expect(sniffMediaKind(bytes())).toBeNull();
    expect(sniffMediaKind(new Uint8Array(0))).toBeNull();
  });
});

describe('решение о показе мультимедиа', () => {
  it('целый файл показывается с подписью, mime и элементом', () => {
    const plan = planMediaPreview(bytes(...ID3), ID3.length, true);
    expect(plan).not.toBeNull();
    expect(plan?.show).toBe(true);
    expect(plan?.notice).toBeNull();
    expect(plan?.kind).toBe('mp3');
    expect(plan?.mime).toBe('audio/mpeg');
    expect(plan?.element).toBe('audio');
  });

  it('разные контейнеры уходят движку со своими mime', () => {
    const cases: [number[], string, string][] = [
      [WAV, 'WAV', 'audio/wave'],
      [FLAC, 'FLAC', 'audio/flac'],
      [OGG, 'OGG', 'audio/ogg'],
      [M4A, 'M4A', 'audio/mp4'],
      [MP4, 'MP4', 'video/mp4'],
      [WEBM, 'WEBM', 'video/webm'],
      [MKV, 'MKV', 'video/x-matroska'],
      [AVI, 'AVI', 'video/x-msvideo'],
    ];
    for (const [head, label, mime] of cases) {
      const plan = planMediaPreview(bytes(...head), head.length, true);
      expect(plan?.label).toBe(label);
      expect(plan?.mime).toBe(mime);
    }
  });

  it('префикс вместо файла называется прочитанным и полным размером', () => {
    const plan = planMediaPreview(bytes(...ID3), 4 * 1024 * 1024, false);
    expect(plan?.show).toBe(false);
    expect(plan?.notice).toContain('MP3');
    expect(plan?.notice).toContain('10 Б из 4.00 МиБ');
    expect(plan?.notice).toContain('2.00 МиБ');
  });

  it('неизвестный размер без подтверждения конца — отказ', () => {
    const plan = planMediaPreview(bytes(...WAV), null, false);
    expect(plan?.show).toBe(false);
    expect(plan?.notice).toContain('размер объекта неизвестен');
    expect(plan?.notice).toContain('WAV');
  });

  it('неизвестный размер с подтверждённым концом показывается', () => {
    expect(planMediaPreview(bytes(...WAV), null, true)?.show).toBe(true);
  });

  it('равный размеру теле показывается, а не считается префиксом', () => {
    // Граница: `bytes.length === size` — файл дочитан целиком, отсекаем строго меньше.
    expect(planMediaPreview(bytes(...OGG), OGG.length, false)?.show).toBe(true);
  });

  it('потолок медиа совпадает с потолком картинки: одно число на обе формы', () => {
    expect(PREVIEW_MEDIA_LIMIT_BYTES).toBe(2 * 1024 * 1024);
  });
});

describe('громкость по донорским шагам', () => {
  it('стрелка даёт один процент, Ctrl и Shift — десять', () => {
    expect(VOLUME_STEP_PERCENT).toBe(1);
    expect(VOLUME_BIG_STEP_PERCENT).toBe(10);
    expect(volumeByStep(50, -1, false)).toBe(49);
    expect(volumeByStep(50, 1, false)).toBe(51);
    expect(volumeByStep(50, -1, true)).toBe(40);
    expect(volumeByStep(50, 1, true)).toBe(60);
  });

  it('шаг не выходит за края шкалы', () => {
    expect(volumeByStep(0, -1, false)).toBe(0);
    expect(volumeByStep(0, -1, true)).toBe(0);
    expect(volumeByStep(100, 1, true)).toBe(100);
    expect(volumeByStep(2, -1, true)).toBe(0);
    expect(volumeByStep(95, 1, true)).toBe(100);
  });

  it('чужая клавиша не считается шагом громкости', () => {
    expect(volumeStepOfKey('ArrowUp')).toBe(1);
    expect(volumeStepOfKey('ArrowDown')).toBe(-1);
    expect(volumeStepOfKey('ArrowLeft')).toBeNull();
    expect(volumeStepOfKey('PageDown')).toBeNull();
    expect(volumeStepOfKey('m')).toBeNull();
  });

  it('проценты переводятся в долю элемента, а шкала стартует со ста', () => {
    expect(VOLUME_DEFAULT_PERCENT).toBe(100);
    expect(volumeRatio(100)).toBe(1);
    expect(volumeRatio(0)).toBe(0);
    expect(volumeRatio(40)).toBeCloseTo(0.4, 5);
  });

  it('выключенный звук называет и себя, и процент', () => {
    expect(formatVolumeLabel(40, false)).toBe('громкость 40 %');
    expect(formatVolumeLabel(40, true)).toBe('звук выключен, громкость 40 %');
    expect(formatVolumeLabel(0, true)).toBe('звук выключен, громкость 0 %');
  });
});
