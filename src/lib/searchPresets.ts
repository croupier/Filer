import { emptyDraft, parseDate, type SearchDraft, type SizeUnitId, type TriState } from './searchFilter';
import type { SearchKind } from './files';

/// Сохранённые профили запроса (TC 2.5, страница «Search: Load/Save»: «This page
/// allows you to save search parameters for frequent searches», список
/// «Previous searches» и кнопки Load / Save / Delete — `.sandbox/tc-help/
/// dlg_srch_loadsave.htm`). Профиль живёт в `localStorage` так же, как шаблоны
/// переименования и закладки: своего каталога настроек у фронтенда нет, а список
/// обязан переживать перезапуск без обращения к IPC.
///
/// В хранилище кладётся черновик целиком, а не собранный запрос: черновик хранит то,
/// что пользователь видел в полях — «5» вместе с выбранной единицей, а не 5 242 880
/// байт. Профиль, собранный из запроса, при загрузке показал бы в поле килобайты
/// мегабайтами.
///
/// Разбор сделан полями, а не приведением типов: в хранилище попадает то, что
/// оставила более старая сборка, и молча принять `kind: "fil"` нельзя — диалог
/// показал бы невыбранный переключатель, а обход получил бы неизвестный режим.

export const PRESET_KEY = 'filer.searchPresets.v1';
export const PRESET_LIMIT = 24;
export const PRESET_NAME_LIMIT = 48;

export interface SearchPreset {
  id: string;
  name: string;
  draft: SearchDraft;
}

/// Допустимые значения перечислены литералами, а не выведены из `SIZE_UNITS` и
/// подписей диалога: проверка, читающая разрешённые значения из того же места, что и
/// код, молча зеленеет на снятой паре (правило Этапа 201). Тип фиксирует, что
/// литерал не разошёлся с объявлением.
const KINDS: readonly SearchKind[] = ['any', 'files', 'dirs'];
const TRIS: readonly TriState[] = ['any', 'yes', 'no'];
const UNITS: readonly SizeUnitId[] = ['b', 'kib', 'mib', 'gib'];

function textField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function flagField(value: unknown): boolean {
  return value === true;
}

/// Число из поля приводится к строке: поле черновика — текст, и `minSize: 5` из
/// ручной правки ушёл бы в него числом, которое `parseSize` не разбирает.
function numberField(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : textField(value);
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/// Дата нормализуется к форме поля `type="date"` или к пустой строке — не ради
/// косметики: браузер рисует пустой ввод на значении, которое поле не понимает, но
/// в состоянии его держит, и условие осталось бы невидимым для пользователя. Размер
/// такой правки не требует: текстовое поле показывает своё содержимое, и набранное
/// видно.
///
/// Сверка идёт обратным ходом, а не только по `parseDate`: тот принимает форму
/// `\d{4}-\d{2}-\d{2}`, а `new Date` досчитывает переполнение — «2026-13-45»
/// становится февралём 2027 года. Поле показало бы пустоту, обход — условие.
function dateField(value: unknown): string {
  const text = textField(value).trim();
  const stamp = parseDate(text, false);
  if (stamp === null) return '';
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(stamp);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? text : '';
}

/// Черновик из хранилища собирается заново, поле за полем, с значениями по
/// умолчанию из `emptyDraft`. Лишние ключи отбрасываются: профиль, записанный новой
/// сборкой, не должен протащить в диалог поля, которых тот не рисует.
export function parseDraft(value: unknown): SearchDraft {
  const base = emptyDraft([], false);
  if (typeof value !== 'object' || value === null) return base;
  const raw = value as Record<string, unknown>;
  return {
    roots: Array.isArray(raw.roots)
      ? raw.roots.map(textField).map((root) => root.trim()).filter((root) => root.length > 0)
      : [],
    query: textField(raw.query),
    kind: pick(raw.kind, KINDS, base.kind),
    minSize: numberField(raw.minSize),
    maxSize: numberField(raw.maxSize),
    // Значение по умолчанию берётся у `emptyDraft`, а не пишется здесь: единица
    // «МиБ» — решение диалога, и второй копии оно бы разошлось.
    sizeUnit: pick(raw.sizeUnit, UNITS, base.sizeUnit),
    modifiedAfter: dateField(raw.modifiedAfter),
    modifiedBefore: dateField(raw.modifiedBefore),
    emptyDirsOnly: flagField(raw.emptyDirsOnly),
    excludeDirs: textField(raw.excludeDirs),
    hidden: pick(raw.hidden, TRIS, base.hidden),
    system: pick(raw.system, TRIS, base.system),
    readOnly: pick(raw.readOnly, TRIS, base.readOnly),
    showHidden: flagField(raw.showHidden),
    inContent: flagField(raw.inContent),
    contentPattern: textField(raw.contentPattern),
    contentFixed: flagField(raw.contentFixed),
    contentCase: flagField(raw.contentCase),
    contentWord: flagField(raw.contentWord),
  };
}

/// Профили из хранилища: запись без имени или без `id` не показывает чип и не
/// удаляется, повтор `id` ломает ключ списка, поэтому такие строки отбрасываются
/// поэлементно. Потолок отрезает хвост — порядок здесь есть порядок сохранения, и
/// самые старые стоят в начале.
export function parsePresets(value: unknown): SearchPreset[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const list: SearchPreset[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const candidate = item as Record<string, unknown>;
    const name = textField(candidate.name).trim().slice(0, PRESET_NAME_LIMIT);
    const id = textField(candidate.id).trim();
    if (!name || !id || seen.has(id)) continue;
    seen.add(id);
    list.push({ id, name, draft: parseDraft(candidate.draft) });
    if (list.length >= PRESET_LIMIT) break;
  }
  return list;
}

export function loadSearchPresets(): SearchPreset[] {
  try {
    return parsePresets(JSON.parse(localStorage.getItem(PRESET_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export function saveSearchPresets(list: SearchPreset[]): void {
  localStorage.setItem(PRESET_KEY, JSON.stringify(list));
}

export function newPresetId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `prf-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export type PresetAddOutcome =
  | { kind: 'ok'; list: SearchPreset[]; preset: SearchPreset }
  | { kind: 'empty' }
  | { kind: 'duplicate' }
  | { kind: 'full' };

/// Сохранение профиля: имя обязательно, дубликат имени отказывает (в списке диалога
/// имя — единственное, что видит пользователь), переполнение отказывает, а не тихо
/// вытесняет первый пункт. Черновик проходит через `parseDraft`, поэтому в список
/// попадает копия: поля диалога продолжают править, и общий массив каталогов
/// переписал бы профиль под курсором.
export function addPreset(list: readonly SearchPreset[], rawName: string, draft: SearchDraft): PresetAddOutcome {
  const name = rawName.trim().slice(0, PRESET_NAME_LIMIT);
  if (!name) return { kind: 'empty' };
  if (list.some((preset) => preset.name.toLowerCase() === name.toLowerCase())) return { kind: 'duplicate' };
  if (list.length >= PRESET_LIMIT) return { kind: 'full' };
  const preset: SearchPreset = { id: newPresetId(), name, draft: parseDraft(draft) };
  return { kind: 'ok', list: [...list, preset], preset };
}

export function removePreset(list: readonly SearchPreset[], id: string): SearchPreset[] {
  return list.filter((preset) => preset.id !== id);
}

/// Черновик профиля для загрузки в диалог — всегда копия: чип нажимают несколько раз
/// подряд, и правка поля не должна менять сохранённый профиль.
export function presetDraft(preset: SearchPreset): SearchDraft {
  return parseDraft(preset.draft);
}
