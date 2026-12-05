import { useMemo, useState, type ReactNode } from 'react';
import type { FileEntry } from '../types';
import {
  DEFAULT_RULE,
  ISSUE_LABELS,
  planRenames,
  type RenameCase,
  type RenameMode,
  type RenamePlatform,
  type RenameRow,
  type RenameRule,
} from '../lib/multiRename';
import { matchTemplate, type RenameTemplate } from '../lib/renameTemplates';

/// Панель «Групповое переименование» (TC 2.1). Само правило и порядок шагов
/// считаются в `lib/multiRename.ts`, здесь только поля и предпросмотр: план
/// пользователь обязан увидеть до того, как имена начнут меняться.

const MODE_LABELS: Record<RenameMode, { label: string; placeholder: string; hint: string }> = {
  glob: {
    label: 'Маска',
    placeholder: 'IMG_*.jpg',
    hint: '`*` — любая длина, `?` — один символ, `[abc]` и `[!abc]` — классы; `!` в начале исключает',
  },
  contains: {
    label: 'Подстрока',
    placeholder: '2024',
    hint: 'заменяются все вхождения подстроки, спецсимволы трактуются как текст',
  },
  regex: {
    label: 'Регэксп',
    placeholder: '(\\d{4})-(\\d{2})',
    hint: 'группы в скобках доступны в шаблоне как $1, $2 …',
  },
};

const CASE_LABELS: Record<RenameCase, string> = {
  keep: 'как в шаблоне',
  lower: 'нижний',
  upper: 'верхний',
};

const FIELDS_HINT =
  'поля: [A] [N] [E] со срезами (например, [N2-5]) · [C] счётчик ([C10+5:3], [C:a]) · [S] размер · [c] число файлов · путь [P] [G] [B0] [B+0] · дата [T1] [T2] [T3] и буквы [Y] [M] [D] [h] [m] [s] · регистр [U] [L] [F] [f] [n] · короткие: [name] [base] [ext] [date] [time] · группы $1 · счётчик %n, %3n';
const SETS_HINT = 'операции: * исходное имя · ** до C · C снять хвостовые цифры · Rтекст добавить · Nрасш задать расширение';

/// В демо-режиме браузера площадка неизвестна. Берём терпимую проверку: лишние
/// запреты Windows пользователь увидел бы как отказ править нормальные имена.
/// `'remote'` остаётся как есть: у SSH-панели свои правила коллизий (см. тип).
function normalizePlatform(platform: RenamePlatform | 'unknown'): RenamePlatform {
  return platform === 'windows' || platform === 'macos' || platform === 'remote' ? platform : 'linux';
}

export function MultiRenamePanel({
  entries,
  platform,
  templates = [],
  onSaveTemplate,
  onDeleteTemplate,
  onApply,
  onClose,
}: {
  entries: FileEntry[];
  platform: RenamePlatform | 'unknown';
  /// Сохранённые правила (аналог списка «Entry names» в TC). Список держит
  /// вызывающая сторона: он переживает закрытие диалога и перезапуск.
  templates?: RenameTemplate[];
  onSaveTemplate?: (name: string, rule: RenameRule) => void;
  onDeleteTemplate?: (id: string) => void;
  /// Строки плана в порядке исполнения. `to` — имя, а не путь: каталог знает
  /// вызывающая сторона, там же живёт `joinPath` и `directoryOf`.
  onApply: (rows: RenameRow[]) => void;
  onClose: () => void;
}) {
  const [rule, setRule] = useState<RenameRule>({ ...DEFAULT_RULE, search: '', template: '[name]' });
  const [templateName, setTemplateName] = useState('');
  // `[T2]` и `[T3]` из окна TC: дата открытия диалога и дата последней правки
  // правила. Без них поле молча показывало бы время файла.
  const openedAt = useMemo(() => Date.now(), []);
  const [optionsAt, setOptionsAt] = useState(() => Date.now());
  const patch = (part: Partial<RenameRule>) => {
    setOptionsAt(Date.now());
    setRule((current) => ({ ...current, ...part }));
  };
  const applyRule = (next: RenameRule) => {
    setOptionsAt(Date.now());
    setRule(next);
  };

  const plan = useMemo(
    () =>
      planRenames(
        entries.map((entry) => ({
          path: entry.path,
          name: entry.name,
          modified: entry.modified,
          // [S] в шаблоне обязан совпадать с колонкой размера панели, иначе поле
          // «размер» в имени будет расходиться с тем, что видит пользователь.
          size: entry.size ?? null,
          isDir: entry.isDir,
        })),
        rule,
        normalizePlatform(platform),
        { opened: openedAt, optionsChanged: optionsAt },
      ),
    [entries, platform, rule, openedAt, optionsAt],
  );

  const blocked = plan.blocked > 0 || plan.patternError !== null;
  const canApply = plan.rows.length > 0 && !blocked;

  // Сохранение возможно только под свободным именем: два одинаковых чипа в
  // списке не различимы, а молча перезаписать прошлый шаблон — значит потерять
  // правило, которое пользователь мог править в другой сессии.
  const activeTemplate = matchTemplate(templates, rule);
  const trimmedTemplateName = templateName.trim();
  const nameTaken = templates.some((template) => template.name.toLowerCase() === trimmedTemplateName.toLowerCase());
  const canSaveTemplate = Boolean(trimmedTemplateName) && !nameTaken;

  const number = (raw: string, fallback: number) => {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  return (
    <div className="space-y-2 text-[12px]">
      <div className="flex gap-1">
        {(Object.keys(MODE_LABELS) as RenameMode[]).map((mode) => (
          <button
            key={mode}
            type="button"
            data-rename-mode={mode}
            onClick={() => patch({ mode })}
            className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
              rule.mode === mode
                ? 'border-blue-400/50 bg-blue-500/20 text-slate-100'
                : 'border-white/10 text-slate-400 hover:bg-white/5 hover:text-slate-200'
            }`}
          >
            {MODE_LABELS[mode].label}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-1 text-[11px] text-slate-400">
          регистр
          <select
            value={rule.caseMode}
            onChange={(event) => patch({ caseMode: event.target.value as RenameCase })}
            className="rounded-md border border-white/10 bg-[#0e1219] px-1 py-0.5 text-[11px] text-slate-200 outline-none"
          >
            {(Object.keys(CASE_LABELS) as RenameCase[]).map((mode) => (
              <option key={mode} value={mode}>
                {CASE_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="grid gap-2">
        <Field label={rule.mode === 'contains' ? 'Что заменить' : 'Поиск'} hint={MODE_LABELS[rule.mode].hint}>
          <input
            data-rename-search
            value={rule.search}
            placeholder={MODE_LABELS[rule.mode].placeholder}
            onChange={(event) => patch({ search: event.target.value })}
            className={inputClass}
          />
        </Field>
        <Field label="Новое имя" hint={FIELDS_HINT}>
          <input
            data-rename-template
            value={rule.template}
            placeholder="[base]-[C].[ext]"
            onChange={(event) => patch({ template: event.target.value })}
            className={inputClass}
          />
        </Field>
        <Field label="Операции" hint={SETS_HINT}>
          <input
            data-rename-ops
            value={rule.ops}
            placeholder="CNmd"
            onChange={(event) => patch({ ops: event.target.value })}
            className={inputClass}
          />
        </Field>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <NumberField field="start" label="Старт" value={rule.start} onChange={(start) => patch({ start })} onNumber={number} />
        <NumberField field="step" label="Шаг" value={rule.step} onChange={(step) => patch({ step })} onNumber={number} />
        <NumberField field="digits" label="Цифр" value={rule.digits} onChange={(digits) => patch({ digits })} onNumber={number} />
      </div>

      <div className="flex flex-wrap items-center gap-1 rounded-md border border-white/8 bg-[#0e1219] px-2 py-1.5">
        <span className="text-[11px] text-slate-500">шаблоны:</span>
        {templates.length === 0 && (
          <span data-rename-tpl-empty className="text-[11px] text-slate-500">
            пока нет — соберите правило и сохраните его под именем
          </span>
        )}
        {templates.map((template) => (
          <span
            key={template.id}
            className={`flex items-center gap-0.5 rounded-md border text-[11px] ${
              activeTemplate?.id === template.id
                ? 'border-blue-400/50 bg-blue-500/20 text-slate-100'
                : 'border-white/10 text-slate-300'
            }`}
          >
            <button
              type="button"
              data-rename-tpl={template.id}
              title={`${template.rule.template}${template.rule.search ? ` · поиск: ${template.rule.search}` : ''}`}
              onClick={() => applyRule(template.rule)}
              className="px-1.5 py-0.5 transition-colors hover:bg-white/5"
            >
              {template.name}
            </button>
            <button
              type="button"
              data-rename-tpl-remove={template.id}
              aria-label={`Удалить шаблон ${template.name}`}
              onClick={() => onDeleteTemplate?.(template.id)}
              className="px-1 py-0.5 text-slate-500 transition-colors hover:text-red-300"
            >
              ×
            </button>
          </span>
        ))}
        <input
          data-rename-tpl-name
          value={templateName}
          placeholder="имя нового шаблона"
          onChange={(event) => setTemplateName(event.target.value)}
          className="min-w-32 flex-1 rounded-md border border-white/10 bg-[#0e1219] px-2 py-0.5 text-[11px] text-slate-100 outline-none focus:border-blue-400/50"
        />
        <button
          type="button"
          data-rename-tpl-save
          disabled={!canSaveTemplate}
          onClick={() => {
            onSaveTemplate?.(trimmedTemplateName, rule);
            setTemplateName('');
          }}
          className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
            canSaveTemplate
              ? 'border-white/10 text-slate-200 hover:bg-white/5'
              : 'cursor-not-allowed border-white/5 text-slate-600'
          }`}
        >
          Сохранить правило
        </button>
        {activeTemplate && (
          <span data-rename-tpl-active className="text-[11px] text-slate-500">
            применён: {activeTemplate.name}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-md border border-white/8 bg-[#0e1219] px-2 py-1.5">
        <span className="text-slate-300">меняется: {plan.rows.length}</span>
        <span className="text-slate-500">без изменений: {plan.untouched}</span>
        {plan.blocked > 0 && <span className="text-red-300">заблокировано: {plan.blocked}</span>}
      </div>

      {plan.patternError && (
        <p data-rename-error className="text-[11px] text-red-300">
          Поиск не разобран: {plan.patternError}
        </p>
      )}
      {plan.rows.length === 0 && !plan.patternError && (
        <p className="text-[11px] text-slate-400">
          {entries.length === 0 ? 'Выделите файлы в панели.' : 'Правило не меняет ни одного имени.'}
        </p>
      )}

      {plan.rows.length > 0 && (
        <div
          data-rename-preview
          className="max-h-52 overflow-y-auto rounded-md border border-white/8 bg-[#0e1219] p-1"
        >
          {plan.rows.map((row, index) => (
            <div key={`${row.from}:${index}`} className="flex gap-2 px-1 py-0.5">
              <span className="w-6 shrink-0 text-right text-slate-500">{index + 1}</span>
              <span className="w-1/2 shrink-0 truncate text-slate-400" title={row.from}>
                {row.from}
              </span>
              <span className="min-w-0 flex-1 truncate text-slate-100" title={row.to || '(пусто)'}>
                {row.to || '(пусто)'}
              </span>
              <span className="ml-auto shrink-0 text-[11px]">
                {row.issues.length > 0 ? (
                  <span className="text-red-300">{row.issues.map((issue) => ISSUE_LABELS[issue]).join(' · ')}</span>
                ) : row.caseOnly ? (
                  <span className="text-amber-300">только регистр</span>
                ) : null}
              </span>
            </div>
          ))}
          <p className="px-1 py-0.5 text-[11px] text-slate-500">
            Нумерация — порядок исполнения: шаг, освобождающий занятое имя, идёт раньше шага, который его занимает.
          </p>
        </div>
      )}

      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-white/10 px-3 py-1 text-[11px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200"
        >
          Отмена
        </button>
        <button
          type="button"
          data-rename-apply
          disabled={!canApply}
          onClick={() => onApply(plan.rows)}
          className={`rounded-md px-3 py-1 text-[11px] font-medium transition-colors ${
            canApply ? 'bg-blue-500/85 text-white hover:bg-blue-500' : 'cursor-not-allowed bg-white/5 text-slate-500'
          }`}
        >
          Переименовать {plan.rows.length > 0 ? plan.rows.length : ''}
        </button>
      </div>
    </div>
  );
}

const inputClass =
  'w-full rounded-md border border-white/10 bg-[#0e1219] px-2 py-1.5 text-[12px] text-slate-100 outline-none focus:border-blue-400/50';

function Field({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <label className="block text-[11px] text-slate-400">
      {label}
      {children}
      <span className="mt-0.5 block text-[10px] text-slate-500">{hint}</span>
    </label>
  );
}

function NumberField({
  field,
  label,
  value,
  onChange,
  onNumber,
}: {
  field: string;
  label: string;
  value: number;
  onChange: (next: number) => void;
  onNumber: (raw: string, fallback: number) => number;
}) {
  return (
    <label className="flex items-center gap-1 text-[11px] text-slate-400">
      {label}
      <input
        type="number"
        data-rename-field={field}
        value={value}
        onChange={(event) => onChange(onNumber(event.target.value, value))}
        className="w-20 rounded-md border border-white/10 bg-[#0e1219] px-2 py-1 text-[12px] text-slate-100 outline-none focus:border-blue-400/50"
      />
    </label>
  );
}
