import { emptyMarkGroupDraft, markGroupHasNoCondition, type MarkGroupDraft } from './markGroup';
import type { SearchKind } from './files';
import { parseDate, type SizeUnitId, type TriState } from './searchFilter';

/// Именованные наборы условий окна группы (строка 1.5 плана TC, остаток #347 (в)).
/// Донор: «Alternatively, you can select a predefined filter, which can be defined in
/// this dialog box through the 'define' button. This filter allows the same options as
/// the search function! … Use Shift+Del to remove no longer wanted entries from the
/// list» (`.sandbox/tc-help/proc_select.htm`). Список общий на обе панели, как история
/// команд: условие описывает выборку, а не каталог, где её сделали.
///
/// Хранится черновик окна, а не собранный `SearchFilter`: черновик держит то, что
/// пользователь видел в полях — «5» вместе с единицей, а не 5 242 880 байт (правило
/// Этапа 211). Профиль, собранный из фильтра, при загрузке показал бы килобайты
/// мегабайтами, а границы дат потеряли бы форму поля `type="date"`.
///
/// Набор условий отличается от профиля поиска составом полей: окно группы не предлагает
/// маски имён, поиска по содержимому, пустых каталогов и исключений обхода, потому что
/// список их не сообщает (#347 (а), (б)). Поэтому и ключ отдельный: профиль поиска,
/// кладённый в этот список, обещал бы условия, которых окно не рисует.

export const MARK_PRESET_KEY = 'filer.markPresets.v1';
export const MARK_PRESET_LIMIT = 24;
export const MARK_PRESET_NAME_LIMIT = 48;

export interface MarkPreset {
  id: string;
  name: string;
  draft: MarkGroupDraft;
}

/// Значения перечислены литералами, а не выведены из подписей диалога: проверка,
/// читающая допустимые значения из того же места, что и код, молча зеленеет на снятой
/// паре (правило Этапа 201).
const KINDS: readonly SearchKind[] = ['any', 'files', 'dirs'];
const TRIS: readonly TriState[] = ['any', 'yes', 'no'];
const UNITS: readonly SizeUnitId[] = ['b', 'kib', 'mib', 'gib'];

function textField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/// Число из поля приводится к строке: поле черновика — текст, и `minSize: 5` из
/// ручной правки ушёл бы в него числом, которое `parseSize` не разбирает.
function numberField(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : textField(value);
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/// Дата сверяется обратным ходом, а не только формой: `parseDate` принимает
/// `\d{4}-\d{2}-\d{2}`, а `new Date` досчитывает переполнение — «2026-13-45» становится
/// февралём 2027 года. Поле показало бы пустоту, отметка — условие (правило Этапа 211).
function dateField(value: unknown): string {
  const text = textField(value).trim();
  const stamp = parseDate(text, false);
  if (stamp === null) return '';
  const [year, month] = text.split('-').map(Number);
  const date = new Date(stamp);
  // День отдельно не сверяется: переполнение суток всегда сдвигает месяц, поэтому
  // совпадение года и месяца уже означает, что день влез. Перебор 1970–2099 годов по
  // всем формам ГГГГ-ММ-ДД — 1 300 000 входов, `.sandbox/probe-212-day.cjs` — не дал ни
  // одного случая, где год с месяцем совпадают, а день расходится: сравнение дня было
  // стражом без наблюдаемого следствия (правило Этапа 200).
  return date.getFullYear() === year && date.getMonth() === month - 1 ? text : '';
}

/// Черновик собирается заново поле за полем, с значениями по умолчанию из
/// `emptyMarkGroupDraft`. Лишние ключи отбрасываются: набор, записанный новой сборкой,
/// не должен протащить в окно поля, которых оно не рисует.
export function parseMarkDraft(value: unknown): MarkGroupDraft {
  const base = emptyMarkGroupDraft();
  // Остальные не-объекты отдельной ветки не требуют: строка, число и массив дают
  // пустые поля теми же `pick` и `textField`, что и мусор внутри объекта, а
  // `undefined` и `null` иначе обращаются к полям и бросают (страж без следствия
  // снимается — правило Этапа 200).
  if (value === null || value === undefined) return base;
  const raw = value as Record<string, unknown>;
  return {
    kind: pick(raw.kind, KINDS, base.kind),
    minSize: numberField(raw.minSize),
    maxSize: numberField(raw.maxSize),
    // Единица берётся по умолчанию у черновика, а не пишется здесь: «МиБ» — решение
    // диалога, и второй копии оно бы разошлось.
    sizeUnit: pick(raw.sizeUnit, UNITS, base.sizeUnit),
    modifiedAfter: dateField(raw.modifiedAfter),
    modifiedBefore: dateField(raw.modifiedBefore),
    hidden: pick(raw.hidden, TRIS, base.hidden),
    readOnly: pick(raw.readOnly, TRIS, base.readOnly),
  };
}

/// Наборы из хранилища: запись без имени или без `id` не показывает чип и не удаляется,
/// повтор `id` ломает ключ списка, поэтому такие строки отбрасываются поэлементно.
/// Потолок отрезает хвост — порядок здесь есть порядок сохранения, старые в начале.
export function parseMarkPresets(value: unknown): MarkPreset[] {
  // Страж наблюдается объектом, а не строкой: со снятым `Array.isArray` строка
  // перебирается по буквам и не бросает, а объект входит в цикл и даёт исключение.
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const list: MarkPreset[] = [];
  for (const item of value) {
    // Строка и число отдельной ветки не требуют: у них нет ни `name`, ни `id`, и они
    // отпадают ниже на проверке полей. `null` иначе обращается к свойствам и бросает.
    if (item === null) continue;
    const candidate = item as Record<string, unknown>;
    const name = textField(candidate.name).trim().slice(0, MARK_PRESET_NAME_LIMIT);
    const id = textField(candidate.id).trim();
    if (!name || !id || seen.has(id)) continue;
    seen.add(id);
    list.push({ id, name, draft: parseMarkDraft(candidate.draft) });
    if (list.length >= MARK_PRESET_LIMIT) break;
  }
  return list;
}

export function loadMarkPresets(): MarkPreset[] {
  try {
    return parseMarkPresets(JSON.parse(localStorage.getItem(MARK_PRESET_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export function saveMarkPresets(list: MarkPreset[]): void {
  localStorage.setItem(MARK_PRESET_KEY, JSON.stringify(list));
}

export function newMarkPresetId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `grp-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export type MarkPresetAddOutcome =
  | { kind: 'ok'; list: MarkPreset[]; preset: MarkPreset }
  | { kind: 'empty' }
  | { kind: 'blank' }
  | { kind: 'duplicate' }
  | { kind: 'full' };

/// Сохранение набора: имя обязательно, пустые условия отказывают отдельно — окно по
/// таким условиям не отметает ничего, и молча лежать в списке такой набор не должен, —
/// дубликат имени отказывает, переполнение отказывает, а не тихо вытесняет первый пункт.
/// Кнопка сохранения глушится только пустым именем, поэтому ветка «условий нет»
/// достижима из интерфейса (правило Этапа 211).
///
/// Черновик проходит через `parseMarkDraft`, поэтому в список попадает копия: поля окна
/// продолжают править после сохранения.
export function addMarkPreset(
  list: readonly MarkPreset[],
  rawName: string,
  draft: MarkGroupDraft,
): MarkPresetAddOutcome {
  const name = rawName.trim().slice(0, MARK_PRESET_NAME_LIMIT);
  if (!name) return { kind: 'empty' };
  if (markGroupHasNoCondition(draft)) return { kind: 'blank' };
  if (list.some((preset) => preset.name.toLowerCase() === name.toLowerCase())) return { kind: 'duplicate' };
  if (list.length >= MARK_PRESET_LIMIT) return { kind: 'full' };
  const preset: MarkPreset = { id: newMarkPresetId(), name, draft: parseMarkDraft(draft) };
  return { kind: 'ok', list: [...list, preset], preset };
}

export function removeMarkPreset(list: readonly MarkPreset[], id: string): MarkPreset[] {
  return list.filter((preset) => preset.id !== id);
}

/// Черновик набора для загрузки в окно — всегда копия: чип нажимают несколько раз
/// подряд, и правка поля не должна менять сохранённый набор.
export function markPresetDraft(preset: MarkPreset): MarkGroupDraft {
  return parseMarkDraft(preset.draft);
}
