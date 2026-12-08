import type { FileEntry } from '../types';
import type { SearchFilter, SearchKind } from './files';
import { formatCount } from './format';
import {
  describeFilter,
  hitPassesFilter,
  isFilterEmpty,
  parseDate,
  parseSize,
  type FilterProbe,
  type SizeUnitId,
  type TriState,
} from './searchFilter';

/// Строка 1.5 плана TC: «Отметить группу» / «Снять отметку с группы» (донорские
/// `Num +` и `Num -`, `.sandbox/tc-help/proc_select.htm`).
///
/// Условия группы — те же, что у фильтра расширенного поиска: донор прямо
/// говорит про окно отметки «This filter allows the same options as the search
/// function!», поэтому слой не вводит второй язык условий, а собирает
/// `SearchFilter` и проверяет строки тем же `hitPassesFilter`. Один вход —
/// одинаковый смысл: «размер от 1 МиБ» в поиске и в отметке отсеивает одно и то же.

export type MarkGroupMode = 'add' | 'remove';

/// Состояние окна — строки, как у `SearchDraft`: поле «размер» бывает пустым,
/// а бывает недописанным, и свести недописанное к «без ограничения» нельзя:
/// «размер от 12» означало бы тогда весь каталог.
export interface MarkGroupDraft {
  kind: SearchKind;
  minSize: string;
  maxSize: string;
  sizeUnit: SizeUnitId;
  modifiedAfter: string;
  modifiedBefore: string;
  hidden: TriState;
  readOnly: TriState;
}

export function emptyMarkGroupDraft(): MarkGroupDraft {
  return {
    kind: 'any',
    minSize: '',
    maxSize: '',
    sizeUnit: 'mib',
    modifiedAfter: '',
    modifiedBefore: '',
    hidden: 'any',
    readOnly: 'any',
  };
}

/// Поля, в которых пользователь написал нечто неразборчивое. Пустое поле — не
/// ошибка, а «без ограничения»; непустое, из которого слой не собрал число, —
/// ошибка, потому что иначе «размер от abc» означало бы «отметить весь каталог».
export function markGroupProblems(draft: MarkGroupDraft): string[] {
  const problems: string[] = [];
  const sizeFields: [string, string][] = [
    ['«Размер от»', draft.minSize],
    ['«Размер до»', draft.maxSize],
  ];
  for (const [label, text] of sizeFields) {
    const value = text.trim();
    if (value && parseSize(value, draft.sizeUnit) === null) problems.push(`${label}: «${value}» — не число`);
  }
  const dateFields: [string, string, boolean][] = [
    ['«Изменён не раньше»', draft.modifiedAfter, false],
    ['«Изменён не позже»', draft.modifiedBefore, true],
  ];
  for (const [label, text, endOfDay] of dateFields) {
    const value = text.trim();
    if (value && parseDate(value, endOfDay) === null) problems.push(`${label}: «${value}» — не дата`);
  }
  const after = parseDate(draft.modifiedAfter, false);
  const before = parseDate(draft.modifiedBefore, true);
  if (after !== null && before !== null && after > before) {
    problems.push('Границы дат перевёрнуты: «не раньше» позже «не позже»');
  }
  return problems;
}

export function markGroupDraftToFilter(draft: MarkGroupDraft): SearchFilter {
  const tri = (value: TriState): boolean | null => (value === 'any' ? null : value === 'yes');
  return {
    minSize: parseSize(draft.minSize, draft.sizeUnit),
    maxSize: parseSize(draft.maxSize, draft.sizeUnit),
    modifiedAfter: parseDate(draft.modifiedAfter, false),
    modifiedBefore: parseDate(draft.modifiedBefore, true),
    kind: draft.kind,
    // Пустоту каталога листинг не отдаёт: условие «только пустые каталоги» в
    // окне группы не предлагается, чтобы не отметать всё молча.
    emptyDirsOnly: false,
    // Исключающие маски каталогов — свойство обхода, а не строки списка.
    excludeDirs: [],
    attributes: {
      hidden: tri(draft.hidden),
      // Системного атрибута у `FileEntry` нет: оконный список сообщает только
      // скрытый и «только для чтения». Окно не предлагает поле, которое может
      // ответить лишь «нет» (остаток строки 1.5 — #347).
      system: null,
      readOnly: tri(draft.readOnly),
    },
  };
}

export function markGroupHasNoCondition(draft: MarkGroupDraft): boolean {
  return isFilterEmpty(markGroupDraftToFilter(draft));
}

/// Срез строки списка для той же проверки, что применяет обходчик поиска.
/// `unavailable` — объект пропал или его метаданные не сняты: размер и время
/// приходят `null`, и условие по ним такую строку отсеивает, а не пропускает.
export function entryProbe(entry: FileEntry): FilterProbe {
  return {
    isDir: entry.isDir,
    size: entry.size,
    modified: entry.modified,
    hidden: entry.hidden,
    system: null,
    readOnly: entry.readOnly,
    // Содержимое списка не читается: пуст каталог или нет — неизвестно.
    empty: null,
  };
}

export interface MarkGroupOutcome {
  paths: Set<string>;
  /// Сколько строк страницы подходят под условия.
  matched: number;
  /// Сколько из них изменили отметку: из «подошло 12» снятие может изменить 3.
  changed: number;
}

/// Группа считается по загруженной странице каталога, а не по показанному
/// списку — то же решение, что у инверсии и «по расширению» (#254 (б)): под
/// сокрытием неотмеченные строки скрыты, и отметка по показанному не добавила
/// бы ничего.
export function applyMarkGroup(
  entries: FileEntry[],
  filter: SearchFilter,
  mode: MarkGroupMode,
  current: Set<string>,
): MarkGroupOutcome {
  const next = new Set(current);
  let matched = 0;
  let changed = 0;
  for (const entry of entries) {
    if (!hitPassesFilter(entryProbe(entry), filter)) continue;
    matched += 1;
    const marked = next.has(entry.path);
    if (mode === 'add' && !marked) {
      next.add(entry.path);
      changed += 1;
    } else if (mode === 'remove' && marked) {
      next.delete(entry.path);
      changed += 1;
    }
  }
  return { paths: next, matched, changed };
}

/// Одна форма итога отметки (#351): окно группы, отметка по цифре, инверсия и
/// группа по расширению называют одни и те же величины — что изменилось, сколько
/// подошло, по каким условиям и какой охват. Нулевой результат уходит уровнем
/// `warning`: молчание пользователь прочёл бы как «группа отмечена».
///
/// Число изменений разделено типом, а не проверкой: у отметки по условию сторона
/// ровно одна — набор либо пополняется, либо очищается, — и вторая в строке не
/// печатается ни при каком входе. Держать для неё ноль означало бы иметь поле,
/// которое ни одна правка не делает наблюдаемым. У инверсии сторон две: одна
/// команда переводит строки в обе стороны сразу, и обе печатаются.
export interface MarkTallyBody {
  /// Название команды в начале строки: «Группа», «Отметка», «Инверсия», «Расширение».
  subject: string;
  /// Что применялось: условия окна, состав отметки или расширение под курсором.
  conditions: string;
  matched: number;
  total: number;
  /// Строки каталога вне загруженной страницы: отметка до них не доходит.
  outside: number;
  /// Панель снимала объявленную область «весь каталог».
  scopeDropped: boolean;
}

export type MarkTally =
  | (MarkTallyBody & { mode: 'invert'; added: number; removed: number })
  | (MarkTallyBody & { mode: MarkGroupMode; changed: number });

export function markTallyLog(tally: MarkTally): { text: string; level: 'info' | 'warning' } {
  const { subject, conditions, matched, total, outside, scopeDropped } = tally;
  // Фразы охвата касаются одного множества, поэтому выбирается одна: либо область
  // снята и объекты остальных страниц перестали быть отмечены, либо страницы
  // хватало и недогруженные строки просто не участвовали.
  const scope = scopeDropped
    ? ' · область «весь каталог» снята'
    : outside > 0
      ? ` · вне страницы ещё ${formatCount(outside)}`
      : '';
  if (matched === 0) {
    // Охват называется и здесь: снятая область убирает отметку с объектов других
    // страниц даже когда на странице не подошло ничего, и без фразы журнал
    // описывал бы чистый отказ там, где выделение всё же изменилось.
    return {
      text: `${subject}: ни одна строка не подходит · ${conditions} · строк ${total}${scope}`,
      level: 'warning',
    };
  }
  // Инверсия в ветку «менять нечего» не входит: она переворачивает каждую
  // подошедшую строку, поэтому изменений у неё столько же, сколько подошедших.
  if (tally.mode !== 'invert' && tally.changed === 0) {
    const idle = tally.mode === 'add' ? 'отмечать нечего' : 'снимать нечего';
    return {
      text: `${subject}: подошло ${matched} из ${total} строк, ${idle} · ${conditions}${scope}`,
      level: 'warning',
    };
  }
  const verb =
    tally.mode === 'invert'
      ? `отмечено ${tally.added}, снято ${tally.removed}`
      : tally.mode === 'add'
        ? `отмечено ${tally.changed}`
        : `снято ${tally.changed}`;
  return { text: `${subject}: ${verb} из ${total} строк, подошло ${matched} · ${conditions}${scope}`, level: 'info' };
}

/// Строка журнала: чем закончилась группа, по каким условиям и сколько строк
/// страницы в этом участвовало. Нулевая отметка называется отдельно — молчание
/// пользователь прочёл бы как «сработало».
export function markGroupLog(
  mode: MarkGroupMode,
  filter: SearchFilter,
  outcome: MarkGroupOutcome,
  total: number,
  outside: number,
  scopeDropped: boolean,
): { text: string; level: 'info' | 'warning' } {
  return markTallyLog({
    subject: 'Группа',
    conditions: describeFilter(filter),
    mode,
    changed: outcome.changed,
    matched: outcome.matched,
    total,
    outside,
    scopeDropped,
  });
}

/// Подсказка кнопки окна: что именно произойдёт по этому нажатию.
export function markGroupButtonHint(mode: MarkGroupMode, draft: MarkGroupDraft): string {
  const filter = markGroupDraftToFilter(draft);
  if (markGroupHasNoCondition(draft)) {
    return 'Не задано ни одного условия: отметка по группе ничего бы не изменила';
  }
  const verb = mode === 'add' ? 'Добавить к выделению' : 'Убрать из выделения';
  return `${verb} строки страницы каталога, подходящие под: ${describeFilter(filter)}.`
    + ' Размер и дата проверяются только у файлов: у каталога их в списке нет.';
}
