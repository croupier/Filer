import {
  buildCounts,
  buildLogLine,
  buildProgressLabel,
  buildRowLabel,
  buildSummaryLabel,
  checksumLabel,
  type BuildState,
} from '../lib/checksums';

const ghostButton =
  'rounded-md border border-white/10 px-3 py-1 text-[11px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200';

/// «Создать список сумм» (TC 1.12, «Create Checksum File(s) (CRC32, MD5, SHA1)»,
/// `.sandbox/tc-help/dlg_createsfv.htm`): объекты считаются по одному, строки идут
/// потоком, итог называет записанный файл.
///
/// Состояние, как у сверки и подсчёта места, приходит из приложения: поток строк и
/// промисы команд живут выше перерисовок, а закрытие окна обязано снять чтение диска.
///
/// Форму списка панель не спрашивает: она определяется методом (CRC32 — SFV, остальные
/// — GNU), а поле целевого пути, рекурсия и отдельные списки на файл у донора есть, но
/// в этот вход не входят (#343).
export function ChecksumBuildPanel({
  state,
  onCancel,
  onClose,
}: {
  state: BuildState;
  onCancel: () => void;
  onClose: () => void;
}) {
  const running = !state.finished;
  const counts = buildCounts(state.rows);
  return (
    <div className="space-y-2 text-[12px]" data-build-state={running ? 'running' : 'done'}>
      <div data-build-progress className="text-slate-400">
        {buildProgressLabel(state)}
      </div>
      <div data-build-method className="text-slate-500">
        Метод: {checksumLabel(state.algorithm)} · список: {state.listPath}
      </div>
      <ul className="max-h-[40vh] space-y-1 overflow-y-auto rounded-md border border-white/8 bg-[#0e1219] p-2">
        {state.rows.length === 0 ? (
          <li data-build-empty className="text-slate-500">
            объектов для списка не осталось
          </li>
        ) : null}
        {state.rows.map((row) => (
          <li
            key={row.path}
            data-build-row={row.state}
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-2"
          >
            <span data-build-name className="break-all text-slate-200">
              {row.name}
            </span>
            <span
              data-build-value
              className={
                row.state === 'error'
                  ? 'break-all text-amber-300'
                  : row.state === 'ok'
                    ? 'break-all text-slate-400'
                    : 'break-all text-slate-500'
              }
            >
              {buildRowLabel(row, state)}
            </span>
          </li>
        ))}
      </ul>
      {state.writeRefused.length > 0 ? (
        <div data-build-refused className="space-y-1">
          <div className="text-slate-500">
            Объектов не вошло в список: {state.writeRefused.length}
          </div>
          <ul className="max-h-[14vh] space-y-1 overflow-y-auto">
            {state.writeRefused.map((refusal, index) => (
              <li key={`${refusal.name}-${index}`} className="break-all text-amber-300">
                {refusal.name} — {refusal.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div data-build-summary className="text-slate-300">
        {buildSummaryLabel(state)}
      </div>
      {/* Строка журнала появляется вместе с итогом: пока расчёт в пути, её нечем
          заполнить — бэкенд ещё не ответил, и «не записан» врал бы о результате. */}
      {state.finished ? (
        <div data-build-log className="break-all text-slate-500">
          {buildLogLine(state)}
        </div>
      ) : null}
      <div className="flex justify-end gap-2 pt-1">
        <span data-build-counts className="mr-auto text-slate-500">
          посчитано {counts.ok}, отказов {counts.errored}, без ответа {counts.pending}
        </span>
        <button
          type="button"
          data-build-cancel
          onClick={onCancel}
          // После ответа команды чтения уже нет, а повторный вызов только стёр бы слово
          // «снято» из строки прогресса — тот же повод, что у подсчёта места.
          disabled={!running || state.cancelled}
          className={!running || state.cancelled ? `${ghostButton} cursor-not-allowed opacity-60` : ghostButton}
        >
          Отмена
        </button>
        <button type="button" data-build-close onClick={onClose} className={ghostButton}>
          Закрыть
        </button>
      </div>
    </div>
  );
}
