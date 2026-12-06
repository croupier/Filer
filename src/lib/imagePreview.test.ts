import { describe, expect, it } from 'vitest';
import {
  PREVIEW_IMAGE_LIMIT_BYTES,
  ZOOM_DEFAULT,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEPS,
  formatZoomLabel,
  planImagePreview,
  rasterLabel,
  rasterMime,
  sniffRasterKind,
  zoomByStep,
  zoomByWheel,
  zoomStepOfKey,
  zoomedSize,
} from './imagePreview';

const bytes = (...groups: (number[] | Uint8Array)[]) =>
  new Uint8Array(groups.reduce<number[]>((all, group) => all.concat(Array.from(group)), []));
const text = (value: string) => new Uint8Array(Array.from(value).map((ch) => ch.charCodeAt(0)));

const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [1, 2, 3]);
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0], [4, 5, 6]);
const GIF = bytes(text('GIF89a'), [7, 8]);
const WEBP = bytes(text('RIFF'), [9, 0, 0, 0], text('WEBP'), [1, 2]);
const BMP = bytes(text('BM'), [3, 4, 5]);

describe('нюх растровых форматов', () => {
  it('каждый донорский формат узнаётся по своим первым байтам', () => {
    expect(sniffRasterKind(PNG)).toBe('png');
    expect(sniffRasterKind(JPEG)).toBe('jpeg');
    expect(sniffRasterKind(GIF)).toBe('gif');
    expect(sniffRasterKind(BMP)).toBe('bmp');
    expect(sniffRasterKind(WEBP)).toBe('webp');
  });

  it('старая подпись GIF87a тоже растр', () => {
    expect(sniffRasterKind(bytes(text('GIF87a'), [1]))).toBe('gif');
  });

  it('текст с именем формата внутри остаётся не растром', () => {
    expect(sniffRasterKind(text('PNG это не картинка'))).toBeNull();
    expect(sniffRasterKind(text('Это BM-подпись не в начале'))).toBeNull();
  });

  it('пустое тело — не картинка', () => {
    expect(sniffRasterKind(new Uint8Array(0))).toBeNull();
  });

  it('неполная подпись не принимается: JPEG без третьего байта и RIFF не с WEBP', () => {
    expect(sniffRasterKind(bytes([0xff, 0xd8, 0xfe, 1, 2]))).toBeNull();
    expect(sniffRasterKind(bytes(text('RIFF'), [1, 0, 0, 0], text('AVI '), [2]))).toBeNull();
    expect(sniffRasterKind(bytes(text('RIFF'), [1, 0]))).toBeNull();
  });

  it('короткое тело короче подписи не падает и не становится растром', () => {
    expect(sniffRasterKind(bytes([0x89, 0x50]))).toBeNull();
    expect(sniffRasterKind(bytes([0xff]))).toBeNull();
  });

  it('WMF не нюхается: донор снял его из-за дыры в Windows', () => {
    // Подпись placeable/WMF — `D7 CD C6 9A`. Она сознательно не принята: «WMF images have
    // been disabled in Lister+Thumbnails for security reasons (security hole in Windows)».
    expect(sniffRasterKind(bytes([0xd7, 0xcd, 0xc6, 0x9a], [1, 2, 3]))).toBeNull();
  });

  it('первый байт «B» и обрезанный «GIF8» подписью не считаются', () => {
    // Короткие подписи — место, где нюх цепляет мусор чаще всего: «BM» занимает два байта,
    // «GIF87a» шесть, и проверяется каждая граница, а не только самая длинная подпись.
    expect(sniffRasterKind(text('B'))).toBeNull();
    expect(sniffRasterKind(text('GIF8'))).toBeNull();
  });

  it('mime и подпись формата соответствуют донорским названиям', () => {
    expect(rasterMime('jpeg')).toBe('image/jpeg');
    expect(rasterMime('png')).toBe('image/png');
    expect(rasterLabel('jpeg')).toBe('JPEG');
    expect(rasterLabel('webp')).toBe('WEBP');
  });
});

describe('решение о показе картинки', () => {
  it('целый файл показывается', () => {
    const plan = planImagePreview(PNG, PNG.length, true);
    expect(plan).not.toBeNull();
    expect(plan?.show).toBe(true);
    expect(plan?.notice).toBeNull();
    expect(plan?.mime).toBe('image/png');
  });

  it('префикс вместо файла называется прочитанным и полным размером', () => {
    const plan = planImagePreview(JPEG, 1024, false);
    expect(plan?.show).toBe(false);
    expect(plan?.notice).toContain('JPEG');
    expect(plan?.notice).toContain('7 Б из 1.00 КиБ');
    expect(plan?.notice).toContain('2.00 МиБ');
  });

  it('неизвестный размер без подтверждения конца — отказ', () => {
    const plan = planImagePreview(GIF, null, false);
    expect(plan?.show).toBe(false);
    expect(plan?.notice).toContain('размер объекта неизвестен');
  });

  it('неизвестный размер с подтверждённым концом показывается', () => {
    expect(planImagePreview(GIF, null, true)?.show).toBe(true);
  });

  it('не раст не получает ни плана, ни отказа', () => {
    expect(planImagePreview(text('просто текст'), 1024, false)).toBeNull();
  });

  it('потолок одного ответа равен лимиту команды чтения', () => {
    // Литерал закреплён: значение обязано совпадать с MAX_PREVIEW_BYTES в Rust, иначе
    // отказ окна обещал бы не тот размер.
    expect(PREVIEW_IMAGE_LIMIT_BYTES).toBe(2 * 1024 * 1024);
  });
});

describe('зум по донорской лестнице', () => {
  it('шаг вверх и вниз идёт по соседним процентам', () => {
    expect(zoomByStep(100, 1)).toBe(150);
    expect(zoomByStep(100, -1)).toBe(75);
    expect(zoomByStep(150, -1)).toBe(100);
  });

  it('процент между ступенями идёт к следующей ступени в свою сторону', () => {
    expect(zoomByStep(120, 1)).toBe(150);
    expect(zoomByStep(120, -1)).toBe(100);
  });

  it('за краями лестницы процент не меняется', () => {
    expect(zoomByStep(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
    expect(zoomByStep(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
  });

  it('клавиши зума — плюс, минус и их имена цифровой клавиатуры', () => {
    expect(zoomStepOfKey('+')).toBe(1);
    expect(zoomStepOfKey('=')).toBe(1);
    expect(zoomStepOfKey('Add')).toBe(1);
    expect(zoomStepOfKey('-')).toBe(-1);
    expect(zoomStepOfKey('Subtract')).toBe(-1);
    expect(zoomStepOfKey('0')).toBeNull();
    expect(zoomStepOfKey('ArrowUp')).toBeNull();
  });

  it('колесо вверх приближает, вниз отдаляет, нулевой ход — не жест', () => {
    expect(zoomByWheel(-120)).toBe(1);
    expect(zoomByWheel(120)).toBe(-1);
    expect(zoomByWheel(0)).toBeNull();
  });

  it('сброс зума и границы лестницы зафиксированы', () => {
    expect(ZOOM_STEPS).toContain(ZOOM_DEFAULT);
    expect(ZOOM_DEFAULT).toBe(100);
    expect(ZOOM_MIN).toBe(25);
    expect(ZOOM_MAX).toBe(800);
    expect(formatZoomLabel(ZOOM_DEFAULT)).toBe('100 %');
  });

  it('размер картинки при коэффициенте округляется до целых пикселей', () => {
    expect(zoomedSize({ width: 800, height: 600 }, 150)).toEqual({ width: 1200, height: 900 });
    expect(zoomedSize({ width: 800, height: 600 }, 50)).toEqual({ width: 400, height: 300 });
    expect(zoomedSize({ width: 101, height: 101 }, 75)).toEqual({ width: 76, height: 76 });
  });
});
