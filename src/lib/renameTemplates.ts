import {
  DEFAULT_RULE,
  type RenameCase,
  type RenameMode,
  type RenameRule,
} from './multiRename';

/// Сохранённые правила группового переименования (аналог «F2 Load/save settings»
/// в окне TC 2.1). Правило живёт в `localStorage` так же, как закладки и вкладки:
/// приложение не имеет своего каталога настроек для фронтенда, а список шаблонов
/// должен переживать перезапуск без обращения к IPC.
///
/// Разбор сделан полями, а не приведением типов: в хранилище попадает то, что
/// оставила более старая сборка, и молча принять `start: "10"` нельзя — план
/// начал бы считать счётчик строкой.

export const TEMPLATE_KEY = 'filer.renameTemplates.v1';
export const TEMPLATE_LIMIT = 24;
export const TEMPLATE_NAME_LIMIT = 48;

export interface RenameTemplate {
  id: string;
  name: string;
  rule: RenameRule;
}

const MODES: readonly RenameMode[] = ['glob', 'contains', 'regex'];
const CASES: readonly RenameCase[] = ['keep', 'lower', 'upper'];

function stringField(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function numberField(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

/// Правило из хранилища: неизвестный режим или регистр возвращают значение по
/// умолчанию, числа зажимаются в диапазоны, которые понимает планировщик.
export function parseRule(value: unknown): RenameRule {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_RULE };
  const candidate = value as Record<string, unknown>;
  const mode = MODES.includes(candidate.mode as RenameMode) ? (candidate.mode as RenameMode) : DEFAULT_RULE.mode;
  const caseMode = CASES.includes(candidate.caseMode as RenameCase)
    ? (candidate.caseMode as RenameCase)
    : DEFAULT_RULE.caseMode;
  return {
    mode,
    caseMode,
    search: stringField(candidate.search, DEFAULT_RULE.search),
    template: stringField(candidate.template, DEFAULT_RULE.template),
    ops: stringField(candidate.ops, DEFAULT_RULE.ops),
    start: Math.max(-999_999, Math.min(999_999, numberField(candidate.start, DEFAULT_RULE.start))),
    step: Math.max(-999_999, Math.min(999_999, numberField(candidate.step, DEFAULT_RULE.step))),
    // 0 — ширина по наибольшему номеру, как в поле «Цифр»; TC не печатает
    // счётчик шире разумного, поэтому потолок тот же, что у `%03n`.
    digits: Math.max(0, Math.min(9, numberField(candidate.digits, DEFAULT_RULE.digits))),
  };
}

export function parseTemplates(value: unknown): RenameTemplate[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const list: RenameTemplate[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const candidate = item as Record<string, unknown>;
    const name = stringField(candidate.name, '').trim().slice(0, TEMPLATE_NAME_LIMIT);
    const id = stringField(candidate.id, '').trim();
    // Пустое имя или пустой `id` — чип нельзя ни показать, ни удалить; дубль id
    // ломает ключ списка в диалоге.
    if (!name || !id || seen.has(id)) continue;
    seen.add(id);
    list.push({ id, name, rule: parseRule(candidate.rule) });
    if (list.length >= TEMPLATE_LIMIT) break;
  }
  return list;
}

export function loadRenameTemplates(): RenameTemplate[] {
  try {
    return parseTemplates(JSON.parse(localStorage.getItem(TEMPLATE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export function saveRenameTemplates(list: RenameTemplate[]): void {
  localStorage.setItem(TEMPLATE_KEY, JSON.stringify(list));
}

export function newTemplateId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tpl-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/// Одно и то же правило, записанное двумя способами (`[name]` и `имя`), даёт одну
/// и ту же строку: сравнение по полям, а не по JSON, иначе порядок ключей в
/// хранилище породил бы «дубликаты».
export function sameRule(a: RenameRule, b: RenameRule): boolean {
  return a.mode === b.mode
    && a.caseMode === b.caseMode
    && a.search === b.search
    && a.template === b.template
    && a.ops === b.ops
    && a.start === b.start
    && a.step === b.step
    && a.digits === b.digits;
}

export type AddOutcome =
  | { kind: 'ok'; list: RenameTemplate[]; template: RenameTemplate }
  | { kind: 'empty' }
  | { kind: 'duplicate' }
  | { kind: 'full' };

/// Добавление шаблона: имя обязательно, дубликаты имени отсекаются (в списке
/// диалога имя — единственное, что видит пользователь), переполнение отказывает,
/// а не тихо вытесняет первый пункт.
export function addTemplate(list: RenameTemplate[], rawName: string, rule: RenameRule): AddOutcome {
  const name = rawName.trim().slice(0, TEMPLATE_NAME_LIMIT);
  if (!name) return { kind: 'empty' };
  if (list.some((template) => template.name.toLowerCase() === name.toLowerCase())) return { kind: 'duplicate' };
  if (list.length >= TEMPLATE_LIMIT) return { kind: 'full' };
  const template: RenameTemplate = { id: newTemplateId(), name, rule: parseRule(rule) };
  return { kind: 'ok', list: [...list, template], template };
}

export function removeTemplate(list: RenameTemplate[], id: string): RenameTemplate[] {
  return list.filter((template) => template.id !== id);
}

/// Имя сохранённого правила, совпадающего с текущим: диалог показывает, что
/// чип уже применён, и не даёт сохранить то же самое под новым именем молча.
export function matchTemplate(list: RenameTemplate[], rule: RenameRule): RenameTemplate | null {
  return list.find((template) => sameRule(template.rule, rule)) ?? null;
}
