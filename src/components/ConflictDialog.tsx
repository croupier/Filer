import { useState } from 'react';
import type { Conflict } from '../types';
import { compareContents, isRemotePath } from '../lib/files';
import { formatBytes, formatDateTime, formatNumber } from '../lib/format';
import {
  applyBulkRule,
  BULK_LABELS,
  BULK_RULES,
  bulkHint,
  bulkNote,
  type BulkOutcome,
  type BulkRule,
} from '../lib/conflictRules';

/// Диалог конфликта уровня Total Commander (TC 2.2): занятое имя показывается
/// вместе с двумя объектами, а решение принимается по каждому имени отдельно —
/// «заменить», «пропустить» или «новое имя». Кнопки «применить ко всем» экономят
/// клики на длинном списке, сравнение по содержимому снимает главный вопрос
/// диалога: «это тот же файл?».
///
/// Массовые правила («более старые», «более старые и равные», «больше», «меньше»)
/// живут в `lib/conflictRules` и решают только по строкам, где есть обе стороны
/// сравниваемого поля. Остальные строки остаются с прежним решением, а их число
/// показывает строка правила под кнопками: молча пропустить половину списка диалог
/// не имеет права.

export interface ConflictDecision {
  source: string;
  action: 'overwrite' | 'skip' | 'rename';
  /// Только для `rename`: имя приёмника, одно имя без пути (`Task::renamed`).
  name?: string;
}

type Mode = ConflictDecision['action'];

const MODES: Mode[] = ['overwrite', 'skip', 'rename'];

const MODE_LABELS: Record<Mode, string> = {
  overwrite: 'Заменить',
  skip: 'Пропустить',
  rename: 'Новое имя',
};

/// Имя объекта, а не путь: бэкенд подменяет им последнее имя цели, поэтому
/// разделитель, `.` и `..` здесь означали бы запись вне приёмника. Тот же набор
/// правил держит `platform::validate_transfer_names` — граница IPC обязана
/// проверять сама, фронтенд лишь не даёт отправить заведомо плохое имя.
function nameProblem(raw: string) {
  const name = raw.trim();
  if (!name) return 'имя пустое';
  if (name === '.' || name === '..') return 'нельзя ссылаться на каталог';
  if (/[\\/]/.test(name)) return 'имя не должно содержать путь';
  if (name.includes('\u0000')) return 'в имени есть нулевой символ';
  return null;
}

/// Предлагаемое имя по образцу TC: `Отчёт (1).pdf`. Счётчик поднимается, пока
/// предложение не станет свободно среди уже выбранных имён этого диалога.
function suggestName(conflict: Conflict, taken: Set<string>) {
  const dot = conflict.name.lastIndexOf('.');
  const base = dot > 0 ? conflict.name.slice(0, dot) : conflict.name;
  const ext = dot > 0 ? conflict.name.slice(dot) : '';
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    const candidate = `${base} (${attempt})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} (50)${ext}`;
}

/// Сравнение содержимого имеет смысл только для двух локальных файлов: у каталога
/// нет побайтового эквивалента, а у удалённой стороны — метаданных этой проверки.
function comparable(conflict: Conflict) {
  return (
    !conflict.sourceIsDir &&
    !conflict.targetIsDir &&
    !isRemotePath(conflict.source) &&
    !isRemotePath(conflict.target)
  );
}

export function ConflictPanel({
  conflicts,
  destination,
  onApply,
  onClose,
}: {
  conflicts: Conflict[];
  destination: string;
  onApply: (decisions: ConflictDecision[]) => void;
  onClose: () => void;
}) {
  // Занятое имя по умолчанию не трогается: молча перезаписать объект диалог не
  // имеет права, а «пропустить» обратимо — источник остаётся на месте.
  const [modes, setModes] = useState<Record<string, Mode>>(() =>
    Object.fromEntries(conflicts.map((conflict) => [conflict.source, 'skip' as Mode])),
  );
  const [names, setNames] = useState<Record<string, string>>(() => {
    const taken = new Set(conflicts.map((conflict) => conflict.name.toLowerCase()));
    return Object.fromEntries(conflicts.map((conflict) => [conflict.source, suggestName(conflict, taken)]));
  });
  const [verdicts, setVerdicts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string | null>(null);
  // Последнее применённое правило: его строка итога висит под кнопками, пока
  // пользователь не решит какую-то строку руками — иначе панель показывала бы
  // счётчики правила, которое уже ни к чему не применялось.
  const [bulk, setBulk] = useState<BulkOutcome | null>(null);

  const setMode = (source: string, mode: Mode) => {
    setBulk(null);
    setModes((current) => ({ ...current, [source]: mode }));
  };

  const setAll = (mode: Mode) => {
    setBulk(null);
    setModes(Object.fromEntries(conflicts.map((conflict) => [conflict.source, mode])));
  };

  /// Правило отдаёт решение по своей паре значений. Строки, которым нечем решать
  /// (каталог без размера, удалённая сторона без метаданных), сохраняют прежний
  /// выбор: у диалога нет права догадываться, какой объект новее или больше.
  const runBulk = (rule: BulkRule) => {
    const outcome = applyBulkRule(conflicts, rule);
    setModes((current) => {
      const next = { ...current };
      for (const [source, choice] of Object.entries(outcome.choices)) next[source] = choice;
      return next;
    });
    setBulk(outcome);
  };

  const compare = async (conflict: Conflict) => {
    setPending(conflict.source);
    try {
      const report = await compareContents(conflict.source, conflict.target);
      setVerdicts((current) => ({
        ...current,
        [conflict.source]: report.equal
          ? `содержимое совпадает (${report.tool})`
          : `содержимое различается: ${formatBytes(report.leftSize)} против ${formatBytes(report.rightSize)} (${report.tool})`,
      }));
    } catch (error) {
      setVerdicts((current) => ({
        ...current,
        [conflict.source]: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setPending(null);
    }
  };

  const errors: Record<string, string> = {};
  // Имена всех строк диалога заняты в приёмнике по определению. Если отдать
  // новому имени одно из них — в том числе своё прежнее, — публикация с
  // no-clobber молча пропустит объект, поэтому проверка шире, чем список строк
  // «новое имя». Регистр игнорируется на всех площадках: предложение,
  // отличающееся только регистром, хуже принятого имени не делает.
  const occupants = new Map<string, string>(
    conflicts.map((conflict) => [conflict.name.toLowerCase(), conflict.name]),
  );
  const claimed = new Map<string, string>();
  for (const conflict of conflicts) {
    if (modes[conflict.source] !== 'rename') continue;
    const raw = names[conflict.source] ?? '';
    const problem = nameProblem(raw);
    if (problem) {
      errors[conflict.source] = problem;
      continue;
    }
    const name = raw.trim();
    const key = name.toLowerCase();
    const rival = claimed.get(key);
    if (rival) {
      errors[conflict.source] = `имя уже отдано объекту «${rival}»`;
      continue;
    }
    const occupant = occupants.get(key);
    if (occupant) {
      errors[conflict.source] = `имя «${occupant}» уже занято в приёмнике`;
      continue;
    }
    claimed.set(key, conflict.name);
  }

  const counts = conflicts.reduce(
    (total, conflict) => {
      const mode = modes[conflict.source];
      if (mode === 'overwrite') total.overwrite += 1;
      if (mode === 'skip') total.skip += 1;
      if (mode === 'rename') total.rename += 1;
      return total;
    },
    { overwrite: 0, skip: 0, rename: 0 },
  );
  const merges = conflicts.filter((conflict) => conflict.sourceIsDir && conflict.targetIsDir).length;
  const invalid = Object.keys(errors).length;
  // «Применить» доступно всегда, кроме случаев с битым именем: отказ принять
  // решение «пропустить всё» лишает пользователя старого поведения «занятое
  // оставить, остальное скопировать» — «Отмена» означает полный отказ от операции.
  const canApply = invalid === 0;
  const writesNothing = counts.overwrite + counts.rename === 0;

  const apply = () => {
    if (!canApply) return;
    onApply(
      conflicts.map((conflict) => {
        const action = modes[conflict.source];
        return action === 'rename'
          ? { source: conflict.source, action, name: (names[conflict.source] ?? '').trim() }
          : { source: conflict.source, action };
      }),
    );
  };

  return (
    <div className="space-y-2 text-[12px]">
      {/* Число после двоеточия: связка «N имён заняты» ломается на согласовании
          при N = 1, а счётчик уже есть в заголовке диалога. */}
      <p className="text-[11px] text-slate-400">
        Имена уже заняты в {destination}: {formatNumber(conflicts.length)}. Решение по каждому имени: заменить объект, оставить
        приёмник как есть или положить источник под другим именем.
        {merges > 0 ? ' Для пары каталогов «заменить» означает объединение: содержимое приёмника сохраняется.' : ''}
      </p>

      <div className="flex flex-wrap gap-1">
        <button type="button" data-conflict-all="overwrite" onClick={() => setAll('overwrite')} className={bulkClass}>
          Перезаписать всё
        </button>
        <button type="button" data-conflict-all="skip" onClick={() => setAll('skip')} className={bulkClass}>
          Пропустить всё
        </button>
        {BULK_RULES.map((rule) => {
          const preview = applyBulkRule(conflicts, rule);
          const muted = preview.overwrite + preview.skip === 0;
          return (
            <button
              key={rule}
              type="button"
              data-conflict-rule={rule}
              onClick={() => runBulk(rule)}
              disabled={muted}
              title={bulkHint(preview)}
              className={muted ? disabledBulkClass : bulkClass}
            >
              {BULK_LABELS[rule]}
            </button>
          );
        })}
      </div>

      {bulk && (
        <p data-conflict-bulk-note className="text-[11px] text-slate-400">
          {bulkNote(bulk)}
        </p>
      )}

      <div data-conflict-list className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-white/8 bg-[#0e1219] p-1">
        {conflicts.map((conflict) => {
          const mode = modes[conflict.source];
          return (
            <div key={conflict.source} data-conflict-row={conflict.source} className="rounded-md border border-white/5 px-2 py-1.5">
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate font-medium text-slate-100" title={conflict.name}>
                  {conflict.name}
                </span>
                <span className="shrink-0 text-[11px] text-slate-500">{conflict.sourceIsDir ? 'каталог' : 'файл'}</span>
              </div>
              <div className="mt-0.5 grid grid-cols-2 gap-2 text-[11px]">
                <div className="min-w-0">
                  <span className="text-slate-500">источник </span>
                  <span className="text-slate-300" title={conflict.source}>
                    {formatBytes(conflict.sourceSize)}
                  </span>
                  <span className="text-slate-500"> · </span>
                  <span className="text-slate-300">{formatDateTime(conflict.sourceModified)}</span>
                </div>
                <div className="min-w-0">
                  <span className="text-slate-500">приёмник </span>
                  <span className="text-slate-300" title={conflict.target}>
                    {formatBytes(conflict.targetSize)}
                  </span>
                  <span className="text-slate-500"> · </span>
                  <span className="text-slate-300">{formatDateTime(conflict.targetModified)}</span>
                </div>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {MODES.map((option) => (
                  <button
                    key={option}
                    type="button"
                    data-conflict-mode={option}
                    data-conflict-source={conflict.source}
                    onClick={() => setMode(conflict.source, option)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                      mode === option
                        ? option === 'overwrite'
                          ? 'border-red-400/50 bg-red-500/20 text-red-100'
                          : 'border-blue-400/50 bg-blue-500/20 text-slate-100'
                        : 'border-white/10 text-slate-400 hover:bg-white/5 hover:text-slate-200'
                    }`}
                  >
                    {option === 'overwrite' && conflict.sourceIsDir && conflict.targetIsDir ? 'Объединить' : MODE_LABELS[option]}
                  </button>
                ))}
                {comparable(conflict) && (
                  <button
                    type="button"
                    data-conflict-compare={conflict.source}
                    onClick={() => void compare(conflict)}
                    disabled={pending === conflict.source}
                    className="ml-auto rounded-md border border-white/10 px-2 py-0.5 text-[11px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200 disabled:text-slate-600"
                  >
                    {pending === conflict.source ? 'Сравниваю…' : 'Сравнить'}
                  </button>
                )}
              </div>
              {mode === 'rename' && (
                <div className="mt-1">
                  <input
                    data-conflict-name={conflict.source}
                    value={names[conflict.source] ?? ''}
                    onChange={(event) => setNames((current) => ({ ...current, [conflict.source]: event.target.value }))}
                    className={`w-full rounded-md border bg-[#0e1219] px-2 py-1 text-[12px] text-slate-100 outline-none ${
                      errors[conflict.source] ? 'border-red-400/60' : 'border-white/10 focus:border-blue-400/50'
                    }`}
                  />
                  {errors[conflict.source] && (
                    <p data-conflict-error={conflict.source} className="mt-0.5 text-[11px] text-red-300">
                      {errors[conflict.source]}
                    </p>
                  )}
                </div>
              )}
              {verdicts[conflict.source] && (
                <p data-conflict-verdict={conflict.source} className="mt-0.5 text-[11px] text-slate-400">
                  {verdicts[conflict.source]}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-md border border-white/8 bg-[#0e1219] px-2 py-1.5 text-[11px]">
        <span className="text-red-300">заменится: {counts.overwrite}</span>
        <span className="text-slate-400">пропустится: {counts.skip}</span>
        <span className="text-sky-300">получит новое имя: {counts.rename}</span>
        {invalid > 0 && <span data-conflict-invalid className="text-red-300">ошибок в именах: {invalid}</span>}
        {writesNothing && (
          <span data-conflict-none className="text-amber-300">
            ни одно занятое имя не изменится
          </span>
        )}
      </div>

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
          data-conflict-apply
          autoFocus
          disabled={!canApply}
          onClick={apply}
          className={`rounded-md px-3 py-1 text-[11px] font-medium transition-colors ${
            canApply ? 'bg-blue-500/85 text-white hover:bg-blue-500' : 'cursor-not-allowed bg-white/5 text-slate-500'
          }`}
        >
          Применить
        </button>
      </div>
    </div>
  );
}

const bulkClass =
  'rounded-md border border-white/10 px-2 py-0.5 text-[11px] text-slate-300 transition-colors hover:bg-white/5 hover:text-slate-100';
const disabledBulkClass =
  'cursor-not-allowed rounded-md border border-white/5 px-2 py-0.5 text-[11px] text-slate-600';
