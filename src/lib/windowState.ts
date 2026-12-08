// Положение и размер окна приложения (TC 3.2, #331 (г) шаг 2).
//
// Донор хранит геометрию отдельно для каждого монитора: «monitor(x,y,dx,dy;dpi)=
// x,y,dx,dy — Position and size saved separately for multiple monitors (in the section
// for the main monitor). The values in round brackets are the position, size and dots
// per inch of the monitor» (`.sandbox/tc-help/inisettings3.htm`, строка 104). Поэтому
// подпись монитора — часть ключа записи, а не деталь хранения: на другом экране окно
// обязано получить свои координаты, а не прежние с первого монитора.
//
// Единицы — физические пиксели: `outerPosition()` и `outerSize()` отдают
// `PhysicalPosition`/`PhysicalSize`, `setPosition()`/`setSize()` принимают их же, а
// `Monitor.position`/`Monitor.size` — тоже физические. Пересчёт через `scaleFactor`
// только добавил бы дробное накопление ошибки при каждом сохранении.

/// Значения из `src-tauri/tauri.conf.json` (`minWidth`, `minHeight`): меньше оболочка
/// окно не пустит, поэтому сохранённый прямоугольник ниже границ — битая запись.
export const MIN_WINDOW_WIDTH = 1000;
export const MIN_WINDOW_HEIGHT = 660;

/// Потолок записей в хранилище: список мониторов растёт вместе с числом подключённых
/// экранов и док-станций, а старые подписи остаются навсегда. Новшние побеждают.
export const MAX_WINDOW_ENTRIES = 8;

/// Сколько заголовка обязано остаться внутри экрана. Меньше — и окно восстановится так,
/// что его нельзя ни схватить, ни передвинуть: донор в этом случае берёт положение по
/// умолчанию, и здесь тот же отказ.
export const MIN_VISIBLE_PX = 80;

export interface WindowGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

/// Физический прямоугольник монитора и его масштаб — всё, что нужно для подписи и
/// проверки годности. `name` в ключ не входит: имя монитора Windows меняет при
/// перетыкании кабеля, а геометрия экрана остаётся той же.
export interface MonitorRect {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
}

export type WindowGeometryMap = Record<string, WindowGeometry>;

function rounded(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null;
}

/// Ключ записи — донорская форма `monitor(x,y,dx,dy;dpi)`. Масштаб округляется до
/// сотых: `1.5000000000000002` из `scaleFactor()` иначе породило бы новую запись на
/// том же мониторе при каждом запуске.
export function monitorKey(monitor: MonitorRect): string {
  const scale = Math.round((monitor.scaleFactor || 1) * 100) / 100;
  return `monitor(${monitor.x},${monitor.y},${monitor.width},${monitor.height};${scale})`;
}

/// Разбор одной записи. Отрицательные `x`/`y` законны: второй монитор слева от
/// главного имеет отрицательное начало, и снятие их в `null` значит потерять позицию.
export function parseWindowGeometry(raw: unknown): WindowGeometry | null {
  if (raw === null || typeof raw !== 'object') return null;
  const box = raw as Record<string, unknown>;
  const x = rounded(box.x);
  const y = rounded(box.y);
  const width = rounded(box.width);
  const height = rounded(box.height);
  if (x === null || y === null || width === null || height === null) return null;
  if (width < MIN_WINDOW_WIDTH || height < MIN_WINDOW_HEIGHT) return null;
  return { x, y, width, height, maximized: box.maximized === true };
}

/// Разбор всей карты: битые ключи и значения выпадают, записей остаётся не больше
/// `MAX_WINDOW_ENTRIES` (новшные побеждают), чтобы список мониторов не рос бесконечно.
export function parseWindowGeometries(raw: unknown): WindowGeometryMap {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const out: WindowGeometryMap = {};
  for (const key of Object.keys(source)) {
    if (!key.startsWith('monitor(')) continue;
    const geometry = parseWindowGeometry(source[key]);
    if (geometry) out[key] = geometry;
  }
  const keys = Object.keys(out);
  if (keys.length <= MAX_WINDOW_ENTRIES) return out;
  const trimmed: WindowGeometryMap = {};
  for (const key of keys.slice(keys.length - MAX_WINDOW_ENTRIES)) trimmed[key] = out[key];
  return trimmed;
}

/// Годность записи для живого монитора: прямоугольник ужимается под экран, а позиция
/// сдвигается так, чтобы заголовок остался хватабельным. `null` — восстановление
/// бессмысленно, окно получает положение из конфигурации.
export function fitGeometry(geometry: WindowGeometry, monitor: MonitorRect): WindowGeometry | null {
  // Один отказ на весь экран: нулевой и отрицательный прямоугольник монитора сюда же —
  // он тоньше минимального окна, и окна на нём поместиться не может (замер мутконтроля
  // 08.12.2026: отдельная проверка на нуль убивалась тем же отказом и была мёртвым кодом).
  if (monitor.width < MIN_WINDOW_WIDTH || monitor.height < MIN_WINDOW_HEIGHT) return null;
  const width = Math.min(Math.max(geometry.width, MIN_WINDOW_WIDTH), monitor.width);
  const height = Math.min(Math.max(geometry.height, MIN_WINDOW_HEIGHT), monitor.height);
  const left = monitor.x;
  const right = monitor.x + monitor.width;
  const top = monitor.y;
  const bottom = monitor.y + monitor.height;
  if (geometry.y >= bottom || geometry.y + geometry.height <= top) return null;
  const x = Math.min(Math.max(geometry.x, left), right - MIN_VISIBLE_PX);
  const y = Math.min(Math.max(geometry.y, top), bottom - MIN_VISIBLE_PX);
  return { x, y, width, height, maximized: geometry.maximized };
}

/// Запись поверх прежней: свежий монитор уходит в конец, чтобы порядок ключей был
/// порядком использования, а обрезка держала потолок записей.
export function rememberGeometry(
  map: WindowGeometryMap,
  key: string,
  geometry: WindowGeometry,
): WindowGeometryMap {
  const next: WindowGeometryMap = {};
  for (const existing of Object.keys(map)) if (existing !== key) next[existing] = map[existing];
  next[key] = geometry;
  return parseWindowGeometries(next);
}

export function geometryLabel(geometry: WindowGeometry): string {
  return `${geometry.width}×${geometry.height} в ${geometry.x},${geometry.y}`;
}

export function windowGeometrySaveLog(geometry: WindowGeometry | null, reason: string | null = null): string {
  if (geometry) {
    return `положение окна сохранено — ${geometryLabel(geometry)}${geometry.maximized ? ' (развёрнуто)' : ''}`;
  }
  return `положение окна не сохранено: ${reason ?? 'оболочка не отдала геометрию окна'}`;
}

export function windowGeometryRestoreLog(geometry: WindowGeometry | null, reason: string | null): string {
  if (geometry) {
    return `положение окна восстановлено — ${geometryLabel(geometry)}${geometry.maximized ? ' (развёрнуто)' : ''}`;
  }
  return `положение окна не восстановлено: ${reason ?? 'нет записи для этого монитора'}`;
}

export function windowGeometryForgetLog(entries: number): string {
  return `положения окон забыты — снято записей: ${entries}`;
}
