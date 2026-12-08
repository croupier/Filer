import type { Conflict } from '../types';

/// Массовые правила диалога конфликта (строка 2.2 плана TC, остаток #224 (д)).
/// Донор — «More Options» окна Overwrite (`.sandbox/tc-help/_proc_overwrite.txt`):
/// «Overwrite all older — Overwrites all older files, which means that only newer
/// files will be copied», «Overwrite all older and of the same age — Like "Overwrites
/// all older", but additionally all files with the same age will be copied/moved too»,
/// «Copy all larger (overwrite smaller) — Only files which are larger than the existing
/// target files will be copied/moved», «Copy all smaller (overwrite larger)».
///
/// Правило решает по одной паре значений и никогда не пишет на диск: оно отдаёт
/// решение по каждой строке, а строка без данных остаётся в прежнем состоянии. У
/// диалога нет права догадываться, какой объект новее или больше, поэтому «без
/// решения» — отдельный счётчик, названный в строке итога: иначе половина списка
/// ушла бы молча (класс молчаливого частичного результата).
///
/// Равные значения тоже называются отдельно: правило «более старые» их пропускает,
/// а «более старые и равные» заменяет. Разница ровно в этом, и без счётчика равных
/// пар два правила наблюдаемо не отличались бы.
///
/// Донор перед датой правки смотрит внутренний номер версии EXE/DLL. Слоя чтения
/// версий PE-файла в проекте нет, поэтому правила решают только по метаданным
/// списка — остаток вынесен в BACKLOG.md отдельной задачей.

export type BulkRule = 'older' | 'olderSame' | 'larger' | 'smaller';

export type BulkChoice = 'overwrite' | 'skip';

/// Порядок кнопок в панели: сначала правила по времени, потом по размеру.
export const BULK_RULES: readonly BulkRule[] = ['older', 'olderSame', 'larger', 'smaller'];

export const BULK_LABELS: Record<BulkRule, string> = {
  older: 'Заменить более старые',
  olderSame: 'Заменить более старые и равные',
  larger: 'Заменить, если источник больше',
  smaller: 'Заменить, если источник меньше',
};

export interface BulkOutcome {
  rule: BulkRule;
  /// Решения только для строк, где правилу было чем решать. Ключ — `Conflict.source`,
  /// тот же, что у `ConflictDecision`: панель отдаёт вызывающей стороне путь источника.
  choices: Record<string, BulkChoice>;
  overwrite: number;
  skip: number;
  /// Строки, которых правило не тронуло: нужного значения нет хотя бы с одной стороны.
  blind: number;
  /// Строки, где значения обеих сторон совпали: для них правила расходятся.
  ties: number;
  total: number;
}

interface RuleSpec {
  /// Поле, которое правило читает: время правки или размер. Правила по времени не
  /// смотрят на размеры, и наоборот: пара может быть новее и одновременно меньше.
  field: 'modified' | 'size';
  /// Источник заменяет приёмник, когда его значение больше цели («older», «olderSame»,
  /// «larger») или меньше («smaller»).
  direction: 'greater' | 'less';
  /// Равные значения тоже заменяются — донорское «and of the same age».
  tiesOverwrite: boolean;
}

const RULES: Record<BulkRule, RuleSpec> = {
  older: { field: 'modified', direction: 'greater', tiesOverwrite: false },
  olderSame: { field: 'modified', direction: 'greater', tiesOverwrite: true },
  larger: { field: 'size', direction: 'greater', tiesOverwrite: false },
  smaller: { field: 'size', direction: 'less', tiesOverwrite: false },
};

const FIELD_PHRASES: Record<RuleSpec['field'], { compare: string; missing: string; equal: string }> = {
  modified: {
    compare: 'Сравнит время правки',
    missing: 'нет времени правки хотя бы у одной стороны',
    equal: 'равных по времени',
  },
  size: {
    compare: 'Сравнит размер',
    missing: 'нет размера хотя бы у одной стороны',
    equal: 'равных по размеру',
  },
};

/// Значения пары для поля правила. `null` — правилу нечем решать: у каталога нет
/// размера, у удалённой стороны — метаданных этой проверки (`Conflict` описывает это
/// значением `null`, а не догадкой).
function pairValues(conflict: Conflict, field: RuleSpec['field']): [number, number] | null {
  const source = field === 'size' ? conflict.sourceSize : conflict.sourceModified;
  const target = field === 'size' ? conflict.targetSize : conflict.targetModified;
  return source === null || target === null ? null : [source, target];
}

function decide(conflict: Conflict, spec: RuleSpec): { choice: BulkChoice; tie: boolean } | null {
  const pair = pairValues(conflict, spec.field);
  if (pair === null) return null;
  const [source, target] = pair;
  if (source === target) return { choice: spec.tiesOverwrite ? 'overwrite' : 'skip', tie: true };
  const wins = spec.direction === 'greater' ? source > target : source < target;
  return { choice: wins ? 'overwrite' : 'skip', tie: false };
}

/// Решение правила по всему списку. Строки без данных в `choices` отсутствуют —
/// вызывающая панель оставляет их как было, а счётчики называют и решённые, и
/// нетронутые, и равные.
export function applyBulkRule(conflicts: readonly Conflict[], rule: BulkRule): BulkOutcome {
  const spec = RULES[rule];
  const choices: Record<string, BulkChoice> = {};
  let overwrite = 0;
  let skip = 0;
  let blind = 0;
  let ties = 0;
  for (const conflict of conflicts) {
    const outcome = decide(conflict, spec);
    if (outcome === null) {
      blind += 1;
      continue;
    }
    choices[conflict.source] = outcome.choice;
    if (outcome.choice === 'overwrite') overwrite += 1;
    else skip += 1;
    if (outcome.tie) ties += 1;
  }
  return { rule, choices, overwrite, skip, blind, ties, total: conflicts.length };
}

/// Подсказка кнопки: чем правило решает и сколько строк сможет решить сейчас. При
/// нуле подсказка объясняет глухую кнопку — иначе нажатие кажется сломанным.
export function bulkHint(outcome: BulkOutcome): string {
  const phrases = FIELD_PHRASES[RULES[outcome.rule].field];
  const decided = outcome.overwrite + outcome.skip;
  if (decided === 0) return `Нечем решать: ${phrases.missing}`;
  const tail = outcome.blind > 0 ? ` · без решения: ${outcome.blind}` : '';
  return `${phrases.compare}: строк с решением ${decided} из ${outcome.total}${tail}`;
}

/// Строка итога после применения правила: исход по всем счётчикам, включая равные
/// пары и строки, которых правило не тронуло. Формы «счётчик: число» — как у строки
/// счётчиков панели, чтобы согласование числительного не портило текст при N = 1.
export function bulkNote(outcome: BulkOutcome): string {
  const spec = RULES[outcome.rule];
  const phrases = FIELD_PHRASES[spec.field];
  const parts = [
    `правило «${BULK_LABELS[outcome.rule]}»`,
    `строк с решением: ${outcome.overwrite + outcome.skip} из ${outcome.total}`,
    `заменится: ${outcome.overwrite}`,
    `пропустится: ${outcome.skip}`,
  ];
  if (outcome.ties > 0) {
    parts.push(`${phrases.equal}: ${outcome.ties}, они ${spec.tiesOverwrite ? 'заменятся' : 'пропустятся'}`);
  }
  if (outcome.blind > 0) parts.push(`без решения: ${outcome.blind} — ${phrases.missing}`);
  return parts.join(' · ');
}
