import { useState } from 'react';
import {
  verifyProgressLabel,
  verifyRowLabel,
  verifySummaryLabel,
  verifyVisibleRows,
  type VerifyState,
} from '../lib/checksums';

const ghostButton =
  'rounded-md border border-white/10 px-3 py-1 text-[11px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200';

/// «Проверить контрольные суммы» (TC 1.12, «Verify Checksums (from checksum files)»,
/// `.sandbox/tc-help/dlg_verifysfv.htm`): список объектов из файлов списков и вердикты
/// по мере чтения.
///
/// Как и в подсчёте занятого места, состояние приходит из приложения: поток строк и
/// промис команды живут выше, потому что закрытие окна обязано снять чтение диска, а не
/// оставить его висеть на списке, который пользователь уже закрыл.
///
/// «Только ошибки» — донорская галка `Only Errors` (там же в справке). Она держится
/// здесь, а не в состоянии приложения: это способ смотреть на список, а не результат
/// сверки, и после закрытия окна он обязан вернуться к полному виду.
export function ChecksumPanel({
  state,
  onCancel,
  onClose,
}: {
  state: VerifyState;
  onCancel: () => void;
  onClose: () => void;
}) {
  const [onlyErrors, setOnlyErrors] = useState(false);
  const running = !state.finished;
  const rows = verifyVisibleRows(state.rows, onlyErrors, running);
  return (
    <div className="space-y-2 text-[12px]" data-verify-state={running ? 'running' : 'done'}>
      <div data-verify-progress className="text-slate-400">
        {verifyProgressLabel(state)}
      </div>
      <label className="flex items-center gap-2 text-slate-400">
        <input
          type="checkbox"
          data-verify-filter
          checked={onlyErrors}
          onChange={(event) => setOnlyErrors(event.target.checked)}
        />
        Только ошибки
      </label>
      <ul className="max-h-[40vh] space-y-1 overflow-y-auto rounded-md border border-white/8 bg-[#0e1219] p-2">
        {rows.length === 0 ? (
          <li data-verify-empty className="text-slate-500">
            {onlyErrors
              ? 'расхождений нет — снимите галку, чтобы увидеть весь список'
              : 'объектов в списке нет'}
          </li>
        ) : null}
        {rows.map((row) => (
          <li
            key={row.path}
            data-verify-row={row.state}
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-2"
          >
            <span data-verify-name className="break-all text-slate-200">
              {row.name}
            </span>
            <span
              data-verify-value
              className={
                row.state === 'fail' || row.state === 'error'
                  ? 'break-all text-red-300'
                  : row.state === 'missing'
                    ? 'break-all text-amber-300'
                    : 'break-all text-slate-400'
              }
            >
              {verifyRowLabel(row, state)}
            </span>
          </li>
        ))}
      </ul>
      {state.parseRefused.length > 0 ? (
        <div data-verify-refused className="space-y-1">
          <div className="text-slate-500">
            Строки списка, которые не сверялись: {state.parseRefused.length}
          </div>
          <ul className="max-h-[14vh] space-y-1 overflow-y-auto">
            {state.parseRefused.map((refusal, index) => (
              <li key={`${refusal.text}-${index}`} className="break-all text-amber-300">
                {refusal.text} — {refusal.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {state.duplicates.length > 0 ? (
        <div data-verify-duplicates className="text-slate-500">
          Повторов снято: {state.duplicates.length}
        </div>
      ) : null}
      <div data-verify-summary className="text-slate-300">
        {verifySummaryLabel(state)}
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          data-verify-cancel
          onClick={onCancel}
          // Тот же повод, что у подсчёта места: после ответа команды чтения уже нет, а
          // повторный вызов только стёр бы слово «снята» из строки прогресса.
          disabled={!running || state.cancelled}
          className={!running || state.cancelled ? `${ghostButton} cursor-not-allowed opacity-60` : ghostButton}
        >
          Отмена
        </button>
        <button type="button" data-verify-close onClick={onClose} className={ghostButton}>
          Закрыть
        </button>
      </div>
    </div>
  );
}
