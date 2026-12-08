import { remoteHostOf } from './files';

/// Цвет вкладки на подключение (WINSCP 1.6, «Session color»). Донор привязывает цвет к сеансу, а
/// не к каталогу: «If you like, you can associate color with each session. The color will
/// influence file panels, tab, site item in site list and well as initial color of associated
/// internal editors» (https://winscp.net/eng/docs/task_connections#session_color), и назначает
/// его либо сайту, либо уже открытому сеансу — «To change color of already opened session go to
/// Tabs > Color». Объекта «сайт» с профилем поведения в Filer нет (это волна 2, заблокированная
/// `BatchMode=yes`), поэтому слой привязывает цвет к подписи подключения, которую панель умеет
/// вывести из пути сама: `хост:` для SSH, корень диска для локального пути, шара для UNC.
/// Второй донорский смысл — Total Commander красит вкладку и фон панели по правилу режима
/// просмотра: «Tab color and icon: If you work with folder tabs (Ctrl+T), you can define a color
/// and icon here» и «Background: Set a background color for the file panel. ... it's useful to
/// define a different background color for FTP connections or plugins. This allows you to see
/// immediately when a file panel shows such a location»
/// (`.sandbox/tc-help/dlg_configviewmode.htm`).

/// Палитра вместо донорского диалога цвета: в WebView2 системный выбор цвета требует отдельного
/// плагина, а свободное поле HEX завело бы проверку на разбор строки вместо поведения. Имена
/// печатаются в журнал и в доступное имя вкладки — цвет не единственный признак (замер Этапа
/// 113: `Ctrl` до WebView2 не доходит, живого прогона меню нет, и без имени признак был бы
/// ненаблюдаем).
export interface SessionColor {
  id: string;
  label: string;
  hex: string;
}

export const SESSION_PALETTE: SessionColor[] = [
  { id: 'red', label: 'Красный', hex: '#ef4444' },
  { id: 'orange', label: 'Оранжевый', hex: '#f97316' },
  { id: 'yellow', label: 'Жёлтый', hex: '#eab308' },
  { id: 'green', label: 'Зелёный', hex: '#22c55e' },
  { id: 'cyan', label: 'Голубой', hex: '#06b6d4' },
  { id: 'blue', label: 'Синий', hex: '#3b82f6' },
  { id: 'violet', label: 'Фиолетовый', hex: '#8b5cf6' },
  { id: 'gray', label: 'Серый', hex: '#94a3b8' },
];

/// Потолок записей — тот же приём, что у положений окон (Этап 193): хранилище не обязано расти
/// без границы, а лишнее снимается со старой стороны порядка вставки.
export const SESSION_COLOR_CEILING = 12;

export function findSessionColor(id: string | null | undefined): SessionColor | null {
  // Отдельной проверки на пустоту нет: пустой идентификатор не совпадает ни с одним именем
  // палитры, и `?? null` даёт тот же результат (замер 08.12.2026 — страж без наблюдаемого
  // следствия снимается, Этап 195).
  return SESSION_PALETTE.find((color) => color.id === id) ?? null;
}

/// Подключение, к которому относится путь. `null` — подписи нет: пути нет, это относительная
/// запись (панель такой строки не открывает, но разбор хранилища обязан её пережить) или UNC без
/// шары, где за `\\сервер` стоит уже пространство имён, а не подключение.
/// Форма ключа совпадает с формой корня из `rootDirectory`: `хост:`, `C:\`, `/`,
/// `\\сервер\шара`. Отличие сознательное: `rootDirectory` отдаёт `null` на `\\сервер\шара`,
/// потому что идти вверх некуда, а подпись подключения там есть — панель стоит в шаре и цвет
/// обязана сохранить. Диск нормализуется по регистру буквы: Windows не различает `c:\` и `C:\`,
/// и без нормализации одна и та же панель получила бы две записи цвета.
export function sessionKey(path: string): string | null {
  const trimmed = path.trim();
  // Ветки для пустого пути нет: «хост» из неё не выводится (двоеточие раньше второй позиции),
  // форма UNC и диск не совпадают, начального слэша тоже нет — пустая строка уходит в null сама
  // (замер 08.12.2026: страж без наблюдаемого следствия снимается, Этап 195).
  const host = remoteHostOf(trimmed);
  if (host !== null) return `${host}:`;
  if (trimmed.startsWith('\\\\')) {
    const parts = trimmed.replace(/^\\+/, '').split(/\\+/).filter(Boolean);
    if (parts.length < 2) return null;
    return `\\\\${parts[0]}\\${parts[1]}`;
  }
  const drive = /^([A-Za-z]:)/.exec(trimmed);
  if (drive) return `${drive[1].toUpperCase()}\\`;
  if (trimmed.startsWith('/')) return '/';
  return null;
}

/// Цвет подписи из хранилища. Возвращает запись палитры или `null`: хранящееся значение могло
/// прийти из прошлой версии или из испорченной строки, и неизвестный идентификатор не имеет
/// права превратиться в цвет.
export function sessionColorOf(map: Record<string, string>, path: string): SessionColor | null {
  const key = sessionKey(path);
  if (!key) return null;
  return findSessionColor(map[key]);
}

/// Новый снимок карты после смены цвета. `null` снимает запись (донорский `-1=disabled`:
/// «Color of active tab, RGB value, -1=disabled», `.sandbox/tc-help/inisettings3.htm`).
/// Возвращает и причину отказа: путь без подписи, неизвестный цвет и повтор уже выбранного дают
/// неизменную карту, а молчаливый возврат выглядел бы как неработающий пункт меню.
export function withSessionColor(
  map: Record<string, string>,
  path: string,
  id: string | null,
): { map: Record<string, string>; refusal: string | null } {
  const key = sessionKey(path);
  if (key === null) return { map, refusal: 'путь не относится к подключению' };
  if (id !== null && findSessionColor(id) === null) return { map, refusal: 'цвета нет в палитре' };
  // Повторный выбор того же цвета и снятие цвета там, где его нет, — изменения нет. Отказ
  // возвращается, а не глотается: пункт меню иначе выглядит неработающим, а журнал молчит
  // (то же требование, что у отказа `rootDirectory` на Этапе 197).
  if ((map[key] ?? null) === id) return { map, refusal: 'цвет уже такой' };
  const next: Record<string, string> = {};
  for (const [existing, value] of Object.entries(map)) {
    if (existing === key) continue;
    if (findSessionColor(value) === null) continue;
    next[existing] = value;
  }
  if (id !== null) next[key] = id;
  const keys = Object.keys(next);
  if (keys.length > SESSION_COLOR_CEILING) {
    // Новая запись становится последней, поэтому снимается первая: порядок ключей объекта
    // держит порядок вставки, и сброс предсказуем для проверки.
    for (const stale of keys.slice(0, keys.length - SESSION_COLOR_CEILING)) delete next[stale];
  }
  return { map: next, refusal: null };
}

/// Разбор хранилища: оставляются только пары «подпись → цвет из палитры», и не больше потолка.
/// Форма та же, что у положений окон (Этап 193) — массив, строка и объект с битыми записями дают
/// пустую карту, а лишние записи снимаются со старой стороны: неизвестный ключ или битое значение
/// не должны дожить до рендера.
export function cleanSessionColors(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'string') continue;
    if (findSessionColor(value) === null) continue;
    if (!key.trim()) continue;
    out[key] = value;
  }
  const keys = Object.keys(out);
  if (keys.length <= SESSION_COLOR_CEILING) return out;
  const kept: Record<string, string> = {};
  for (const key of keys.slice(keys.length - SESSION_COLOR_CEILING)) kept[key] = out[key];
  return kept;
}

/// Прозрачная подложка для панели: донор красит фон панели файлов («Background: Set a background
/// color for the file panel»), но сплошной цвет поверх строк списка съедает контраст имён, поэтому
/// берётся тот же цвет низкой плотностью. Значение читается проверкой через объект `style`
/// (замер Этапа 192), а не через атрибут.
export function sessionTint(color: SessionColor | null, alpha = 0.16): string {
  if (!color) return '';
  const red = Number.parseInt(color.hex.slice(1, 3), 16);
  const green = Number.parseInt(color.hex.slice(3, 5), 16);
  const blue = Number.parseInt(color.hex.slice(5, 7), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

/// Часть сводки настроек: сколько подписей окрашено и какие имена используются. Пустая карта —
/// штатное значение, и в журнале она ничего не добавляет. Список имён, а не подписей: подписи —
/// это пути, и в сводке они только шумят, а имя цвета пользователь сверяет с вкладкой.
export function sessionColorsNote(map: Record<string, string>): string {
  const entries = Object.keys(map);
  if (entries.length === 0) return '';
  const labels = [...new Set(entries.map((key) => findSessionColor(map[key])?.label ?? ''))]
    .filter(Boolean);
  return ` · вкладки: окрашено ${entries.length} (цвета: ${labels.join(', ')})`;
}
