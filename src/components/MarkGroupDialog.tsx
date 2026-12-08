import { useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { ListChecks, X } from 'lucide-react';
import { applyMarkGroup, markGroupButtonHint, markGroupDraftToFilter, markGroupHasNoCondition, markGroupProblems, type MarkGroupDraft, type MarkGroupMode } from '../lib/markGroup';
import type { SearchFilter, SearchKind } from '../lib/files';
import type { FileEntry } from '../types';
import { SIZE_UNITS, type SizeUnitId, type TriState } from '../lib/searchFilter';
import { AttributeSelect, Field } from './SearchDialog';

/// Окно «Отметить группу» / «Снять отметку с группы» (строка 1.5 плана TC,
/// донорские `Num +` и `Num -`, `.sandbox/tc-help/proc_select.htm`).
///
/// Поля те же, что у фильтра расширенного поиска: донор говорит про это окно
/// «the same options as the search function!», поэтому и условия, и их смысл
/// считаются одним слоем `searchFilter` через `markGroup.ts`. Окно не предлагает
/// «системный» атрибут и пустоту каталога: список их не сообщает, и условие
/// отвечало бы «нет» на любой строке (остаток строки — #347).
///
/// Окно рисует панель, а не `App`: группа считается по загруженной странице
/// каталога, и её знает только панель (#254 (б)).

const KIND_LABELS: Record<SearchKind, string> = {
  any: 'всё',
  files: 'файлы',
  dirs: 'каталоги',
};

const inputClass =
  'w-full rounded-md border border-white/10 bg-[#0e1219] px-2 py-1 text-[12px] text-slate-100 outline-none focus:border-blue-400/50';
const selectClass =
  'shrink-0 rounded-md border border-white/10 bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 outline-none focus:border-blue-400/50';

export interface MarkGroupDialogProps {
  mode: MarkGroupMode;
  /// Черновик живёт в панели: повторное открытие окна должно показывать те же
  /// границы, что пользователь набрал минуту назад, а не пустые поля.
  draft: MarkGroupDraft;
  onDraftChange: (draft: MarkGroupDraft) => void;
  /// Загруженная страница каталога и текущая отметка — на них считается предпросчёт.
  entries: FileEntry[];
  selected: Set<string>;
  directory: string;
  onApply: (mode: MarkGroupMode, filter: SearchFilter) => void;
  onClose: () => void;
}

const TITLE: Record<MarkGroupMode, string> = {
  add: 'Отметить группу',
  remove: 'Снять отметку с группы',
};

export function MarkGroupDialog({
  mode,
  draft,
  onDraftChange,
  entries,
  selected,
  directory,
  onApply,
  onClose,
}: MarkGroupDialogProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const filter = useMemo(() => markGroupDraftToFilter(draft), [draft]);
  const problems = useMemo(() => markGroupProblems(draft), [draft]);
  const hasCondition = !markGroupHasNoCondition(draft);
  const preview = useMemo(() => applyMarkGroup(entries, filter, mode, selected), [entries, filter, mode, selected]);
  const blocked = problems.length > 0 || !hasCondition;

  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  const patch = (changes: Partial<MarkGroupDraft>) => onDraftChange({ ...draft, ...changes });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Клавиши принадлежат окну: панель под ним иначе отреагирует на Esc,
    // стрелки и буквы быстрого перехода как на список файлов.
    event.stopPropagation();
    if (event.key === 'Escape') {
      onClose();
      return;
    }
    if (event.key === 'Enter' && !blocked) {
      event.preventDefault();
      onApply(mode, filter);
    }
  };

  return (
    <div
      className="fixed inset-0 z-30 flex items-start justify-center bg-black/45 pt-16"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={shellRef}
        role="dialog"
        aria-label={TITLE[mode]}
        aria-modal="true"
        tabIndex={-1}
        data-mark-group="true"
        data-mark-group-mode={mode}
        data-mark-group-matched={preview.matched}
        data-mark-group-changed={preview.changed}
        // Состав предзаполнен клавишей `Shift` (#350), и читать его надо по признаку:
        // `Field` оборачивает кнопки в `<label>`, поэтому доступное имя первой кнопки
        // складывается из всей подписи поля и по имени кнопки не находится.
        data-mark-group-kind={draft.kind}
        data-mark-group-blocked={blocked ? 'true' : undefined}
        onKeyDown={onKeyDown}
        className="flex w-[min(620px,94%)] max-h-[80vh] flex-col overflow-hidden rounded-lg border border-white/12 bg-[#121720] text-[12px] text-slate-200 shadow-2xl outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-2">
          <ListChecks size={14} className="text-slate-500" />
          <span className="font-medium text-slate-100">{TITLE[mode]}</span>
          <span className="truncate text-[11px] text-slate-500" title={directory}>
            {directory}
          </span>
          <button
            type="button"
            aria-label={`Закрыть окно «${TITLE[mode]}»`}
            onClick={onClose}
            className="ml-auto shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-2">
          <p className="text-[11px] text-slate-400">
            Группа считается по загруженной странице каталога: {entries.length} строк. Пока панель держит
            сообщение о всём каталоге, его объекты в окне не участвуют: пути остальных страниц не развёрнуты, и
            отметка по условию приложила бы к списку только показанное.
          </p>

          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
            <Field
              label="Тип объекта"
              hint="Каталоги проходят условия размера и даты всегда: у каталога этих значений в списке нет."
            >
              <div className="flex gap-1">
                {(Object.keys(KIND_LABELS) as SearchKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={draft.kind === kind}
                    onClick={() => patch({ kind })}
                    className={`flex-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                      draft.kind === kind
                        ? 'border-blue-400/50 bg-blue-500/20 text-blue-100'
                        : 'border-white/10 text-slate-400 hover:bg-white/5 hover:text-slate-200'
                    }`}
                  >
                    {KIND_LABELS[kind]}
                  </button>
                ))}
              </div>
            </Field>

            <Field label="Размер, от — до" hint="Только для файлов. Запятая читается как дробная точка: «1,5» — полторы единицы.">
              <div className="flex items-center gap-1.5">
                <input
                  value={draft.minSize}
                  onChange={(event) => patch({ minSize: event.target.value })}
                  inputMode="decimal"
                  placeholder="от"
                  aria-label="Минимальный размер группы"
                  className={inputClass}
                />
                <span className="shrink-0 text-slate-500">—</span>
                <input
                  value={draft.maxSize}
                  onChange={(event) => patch({ maxSize: event.target.value })}
                  inputMode="decimal"
                  placeholder="до"
                  aria-label="Максимальный размер группы"
                  className={inputClass}
                />
                <select
                  value={draft.sizeUnit}
                  onChange={(event) => patch({ sizeUnit: event.target.value as SizeUnitId })}
                  aria-label="Единица размера группы"
                  className={selectClass}
                >
                  {SIZE_UNITS.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.label}
                    </option>
                  ))}
                </select>
              </div>
            </Field>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
            <Field label="Изменён не раньше" hint="Граница включается и считается по местному времени: «с 1 января» — весь этот день.">
              <input
                type="date"
                value={draft.modifiedAfter}
                onChange={(event) => patch({ modifiedAfter: event.target.value })}
                aria-label="Дата изменения группы не раньше"
                className={inputClass}
              />
            </Field>
            <Field label="Изменён не позже" hint="Поле «до» включает сутки целиком, иначе последний день диапазона терялся бы в первый час.">
              <input
                type="date"
                value={draft.modifiedBefore}
                onChange={(event) => patch({ modifiedBefore: event.target.value })}
                aria-label="Дата изменения группы не позже"
                className={inputClass}
              />
            </Field>
          </div>

          <Field
            label="Атрибуты"
            hint="Скрытый и «только для чтения» приходят из листинга. Системного атрибута в списке нет, поэтому поля нет: условие отвечало бы «нет» на любой строке."
          >
            <div className="grid grid-cols-2 gap-2">
              <AttributeSelect label="Скрытый" value={draft.hidden} onChange={(hidden) => patch({ hidden })} />
              <AttributeSelect
                label="Только для чтения"
                value={draft.readOnly}
                onChange={(readOnly) => patch({ readOnly })}
              />
            </div>
          </Field>

          <div data-mark-group-problems="true" className="space-y-1">
            {problems.map((problem) => (
              <p key={problem} className="text-[11px] text-amber-300">
                {problem}
              </p>
            ))}
            {!hasCondition && problems.length === 0 && (
              <p className="text-[11px] text-amber-300">
                Не задано ни одного условия — отметка по группе ничего бы не изменила.
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-white/8 px-3 py-2 text-[11px] text-slate-400">
          <span data-mark-group-preview="true">
            {previewSummary(preview.matched, preview.changed, entries.length, hasCondition)}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <button
              type="button"
              disabled={blocked}
              aria-label={TITLE[mode]}
              title={markGroupButtonHint(mode, draft)}
              data-mark-group-apply="true"
              onClick={() => onApply(mode, filter)}
              className={`rounded-md border px-2 py-1 ${
                blocked
                  ? 'cursor-not-allowed border-white/8 text-slate-600'
                  : 'border-blue-400/50 bg-blue-500/20 text-blue-100 hover:bg-blue-500/30'
              }`}
            >
              {mode === 'add' ? 'Отметить' : 'Снять'}
            </button>
            <button
              type="button"
              aria-label="Закрыть окно группы без отметки"
              onClick={onClose}
              className="rounded-md border border-white/10 px-2 py-1 text-slate-300 hover:bg-white/5"
            >
              Отмена
            </button>
          </span>
        </div>

        <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500">
          Enter — {mode === 'add' ? 'отметить' : 'снять'} · Esc — закрыть без изменения · Num+ / Num− — открыть это окно из списка.
        </p>
      </div>
    </div>
  );
}

function previewSummary(matched: number, changed: number, total: number, hasCondition: boolean): string {
  if (!hasCondition) return 'Условия не заданы.';
  return `Подходит ${matched} из ${total} строк, отметка изменится у ${changed}.`;
}
