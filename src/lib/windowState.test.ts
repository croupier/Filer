import { describe, expect, it } from 'vitest';
import {
  fitGeometry,
  geometryLabel,
  MAX_WINDOW_ENTRIES,
  MIN_VISIBLE_PX,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  monitorKey,
  parseWindowGeometries,
  parseWindowGeometry,
  rememberGeometry,
  windowGeometryForgetLog,
  windowGeometryRestoreLog,
  windowGeometrySaveLog,
  type MonitorRect,
  type WindowGeometryMap,
} from './windowState';

const screen: MonitorRect = { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 };
const left: MonitorRect = { x: -1920, y: 0, width: 1920, height: 1080, scaleFactor: 1.5 };

describe('подпись монитора (TC 3.2, #331 (г) шаг 2)', () => {
  it('повторяет донорскую форму monitor(x,y,dx,dy;dpi)', () => {
    expect(monitorKey(screen)).toBe('monitor(0,0,1920,1080;1)');
    expect(monitorKey(left)).toBe('monitor(-1920,0,1920,1080;1.5)');
  });

  it('округляет масштаб, иначе дробь породила бы новую запись на том же экране', () => {
    expect(monitorKey({ ...screen, scaleFactor: 1.5000000000000002 })).toBe(monitorKey({ ...screen, scaleFactor: 1.5 }));
    expect(monitorKey({ ...left, scaleFactor: 1.5000000000000002 })).toBe(monitorKey(left));
  });

  it('нулевой масштаб читается как единичный', () => {
    expect(monitorKey({ ...screen, scaleFactor: 0 })).toBe('monitor(0,0,1920,1080;1)');
  });
});

describe('разбор одной записи', () => {
  it('читает целые поля и признак развёрнутости', () => {
    expect(parseWindowGeometry({ x: 120.4, y: -80.6, width: 1280, height: 800, maximized: true }))
      .toEqual({ x: 120, y: -81, width: 1280, height: 800, maximized: true });
  });

  it('отрицательные координаты законны: второй монитор слева от главного', () => {
    expect(parseWindowGeometry({ x: -1600, y: 40, width: 1280, height: 800 })?.x).toBe(-1600);
  });

  it('развёрнутость обязана быть ровно истиной', () => {
    expect(parseWindowGeometry({ x: 0, y: 0, width: 1280, height: 800, maximized: 'yes' })?.maximized).toBe(false);
  });

  it('прямоугольник ниже минимума оболочки — битая запись', () => {
    expect(parseWindowGeometry({ x: 0, y: 0, width: MIN_WINDOW_WIDTH - 1, height: 800 })).toBeNull();
    expect(parseWindowGeometry({ x: 0, y: 0, width: 1280, height: MIN_WINDOW_HEIGHT - 1 })).toBeNull();
  });

  it('дробные и отсутствующие поля дают пустоту, а не NaN в координатах', () => {
    expect(parseWindowGeometry(null)).toBeNull();
    expect(parseWindowGeometry('monitor(0,0,1,1;1)')).toBeNull();
    expect(parseWindowGeometry({ x: 0, y: 0, width: 1280 })).toBeNull();
    expect(parseWindowGeometry({ x: NaN, y: 0, width: 1280, height: 800 })).toBeNull();
    expect(parseWindowGeometry({ x: 0, y: Infinity, width: 1280, height: 800 })).toBeNull();
  });
});

describe('разбор всей карты', () => {
  it('битые ключи и значения выпадают, годные остаются', () => {
    const map = parseWindowGeometries({
      'monitor(0,0,1920,1080;1)': { x: 10, y: 20, width: 1280, height: 800, maximized: false },
      'монитор без подписи': { x: 0, y: 0, width: 1280, height: 800 },
      'monitor(1920,0,1920,1080;1)': { x: 0, y: 0, width: 40, height: 40 },
    });
    expect(Object.keys(map)).toEqual(['monitor(0,0,1920,1080;1)']);
  });

  it('необъект читается пустой картой', () => {
    expect(parseWindowGeometries(null)).toEqual({});
    expect(parseWindowGeometries([])).toEqual({});
    expect(parseWindowGeometries('monitor(0,0,1,1;1)')).toEqual({});
  });

  it('записей не больше потолка, и держатся новшние', () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < MAX_WINDOW_ENTRIES + 3; i += 1) {
      many[`monitor(${i * 1920},0,1920,1080;1)`] = { x: i, y: 0, width: 1280, height: 800 };
    }
    const map = parseWindowGeometries(many);
    const keys = Object.keys(map);
    expect(keys).toHaveLength(MAX_WINDOW_ENTRIES);
    expect(keys[0]).toBe('monitor(5760,0,1920,1080;1)');
    expect(keys[keys.length - 1]).toBe(`monitor(${10 * 1920},0,1920,1080;1)`);
  });
});

describe('годность записи для живого монитора', () => {
  it('прямоугольник целиком на экране остаётся как есть', () => {
    expect(fitGeometry({ x: 100, y: 80, width: 1280, height: 800, maximized: false }, screen))
      .toEqual({ x: 100, y: 80, width: 1280, height: 800, maximized: false });
  });

  it('размер ужимается под экран, а развёрнутость переносится как есть', () => {
    expect(fitGeometry({ x: 0, y: 0, width: 4000, height: 3000, maximized: true }, screen))
      .toEqual({ x: 0, y: 0, width: 1920, height: 1080, maximized: true });
  });

  it('прямоугольник меньше минимума оболочки поднимается до минимума', () => {
    expect(fitGeometry({ x: 0, y: 0, width: 4, height: 4, maximized: false }, screen))
      .toEqual({ x: 0, y: 0, width: MIN_WINDOW_WIDTH, height: MIN_WINDOW_HEIGHT, maximized: false });
  });

  it('нижняя и верхняя грани экрана оставляют хватабельную полосу заголовка', () => {
    expect(fitGeometry({ x: 10, y: 1075, width: 1280, height: 800, maximized: false }, screen)?.y)
      .toBe(screen.height - MIN_VISIBLE_PX);
    expect(fitGeometry({ x: 10, y: -400, width: 1280, height: 800, maximized: false }, screen)?.y).toBe(0);
  });

  it('уход за правый край оставляет хватабельный заголовок', () => {
    const fitted = fitGeometry({ x: 1880, y: 100, width: 1280, height: 800, maximized: false }, screen);
    expect(fitted?.x).toBe(screen.width - MIN_VISIBLE_PX);
  });

  it('уход за левый край прижимается к началу экрана', () => {
    expect(fitGeometry({ x: -4000, y: 100, width: 1280, height: 800, maximized: false }, screen)?.x).toBe(0);
  });

  it('уход по вертикали за экран даёт отказ, а не окно без хватабельного заголовка', () => {
    expect(fitGeometry({ x: 0, y: 2000, width: 1280, height: 800, maximized: false }, screen)).toBeNull();
    expect(fitGeometry({ x: 0, y: -900, width: 1280, height: 800, maximized: false }, screen)).toBeNull();
  });

  it('экран меньше минимального окна даёт отказ, а не окно за пределами видимости', () => {
    expect(fitGeometry({ x: 0, y: 0, width: 1280, height: 800, maximized: false },
      { ...screen, width: 800, height: 600 })).toBeNull();
    expect(fitGeometry({ x: 0, y: 0, width: 1280, height: 800, maximized: false },
      { ...screen, width: 0, height: 0 })).toBeNull();
  });

  it('запись для второго монитора проверяется по его началу координат', () => {
    expect(fitGeometry({ x: -1600, y: 60, width: 1280, height: 800, maximized: false }, left))
      .toEqual({ x: -1600, y: 60, width: 1280, height: 800, maximized: false });
    expect(fitGeometry({ x: 800, y: 60, width: 1280, height: 800, maximized: false }, left)?.x)
      .toBe(left.x + left.width - MIN_VISIBLE_PX);
  });
});

describe('накопление записей', () => {
  const box = (x: number): WindowGeometryMap[string] => ({ x, y: 0, width: 1280, height: 800, maximized: false });

  it('та же подпись монитора перезаписывается, а не множит запись', () => {
    const key = monitorKey(screen);
    const once = rememberGeometry({}, key, box(10));
    const twice = rememberGeometry(once, key, box(20));
    expect(Object.keys(twice)).toEqual([key]);
    expect(twice[key].x).toBe(20);
  });

  it('свежий монитор уходит в конец, поэтому обрезка держит последние подписи', () => {
    const map = rememberGeometry(rememberGeometry({}, monitorKey(screen), box(10)), monitorKey(left), box(20));
    expect(Object.keys(map)).toEqual([monitorKey(screen), monitorKey(left)]);
  });

  it('битая геометрия не проходит и через накопление', () => {
    const map = rememberGeometry({}, monitorKey(screen), { x: 0, y: 0, width: 10, height: 10, maximized: false });
    expect(map).toEqual({});
  });
});

describe('строки журнала', () => {
  const geometry = { x: 120, y: 80, width: 1280, height: 800, maximized: false };

  it('подпись прямоугольника называет размер и положение', () => {
    expect(geometryLabel(geometry)).toBe('1280×800 в 120,80');
    expect(geometryLabel({ ...geometry, maximized: true })).toContain('1280×800');
  });

  it('сохранение называет число, а отказ — причину', () => {
    expect(windowGeometrySaveLog(geometry)).toBe('положение окна сохранено — 1280×800 в 120,80');
    expect(windowGeometrySaveLog({ ...geometry, maximized: true })).toContain('(развёрнуто)');
    expect(windowGeometrySaveLog(null)).toBe('положение окна не сохранено: оболочка не отдала геометрию окна');
    expect(windowGeometrySaveLog(null, 'экран меньше минимального размера окна'))
      .toBe('положение окна не сохранено: экран меньше минимального размера окна');
  });

  it('восстановление называет прямоугольник, а без записи — отсутствие записи', () => {
    expect(windowGeometryRestoreLog(geometry, null)).toBe('положение окна восстановлено — 1280×800 в 120,80');
    expect(windowGeometryRestoreLog(null, null)).toBe('положение окна не восстановлено: нет записи для этого монитора');
    expect(windowGeometryRestoreLog(null, 'оболочка не отдала экран'))
      .toBe('положение окна не восстановлено: оболочка не отдала экран');
  });

  it('забывание называет снятое число', () => {
    expect(windowGeometryForgetLog(0)).toBe('положения окон забыты — снято записей: 0');
    expect(windowGeometryForgetLog(2)).toBe('положения окон забыты — снято записей: 2');
  });
});
