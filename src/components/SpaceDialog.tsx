import {
  spaceProgressLabel,
  spaceRowLabel,
  spaceSummaryLabel,
  type SpaceState,
} from '../lib/occupiedSpace';

const ghostButton =
  'rounded-md border border-white/10 px-3 py-1 text-[11px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200';

/// «Подсчитать занимаемое место» (TC 1.11, `Ctrl+L`): список объектов выделения и
/// числа по мере обхода.
///
/// Панель не запускает ничего сама — состояние приходит из приложения, потому что
/// поток строк и промис команды живут выше: закрытие диалога обязано снять обход,
/// а не оставить его висеть на диске.
export function SpacePanel({
  state,
  onCancel,
  onClose,
}: {
  state: SpaceState;
  onCancel: () => void;
  onClose: () => void;
}) {
  const running = !state.finished;
  return (
    <div className="space-y-2 text-[12px]" data-space-state={running ? 'running' : 'done'}>
      <div data-space-progress className="text-slate-400">
        {spaceProgressLabel(state)}
      </div>
      <ul className="max-h-[45vh] space-y-1 overflow-y-auto rounded-md border border-white/8 bg-[#0e1219] p-2">
        {state.rows.map((row) => (
          <li
            key={row.path}
            data-space-row={
              row.footprint === null ? 'pending' : row.footprint.error !== null ? 'error' : 'ready'
            }
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-2"
          >
            <span data-space-name className="break-all text-slate-200">
              {row.name}
            </span>
            <span data-space-value className="break-all text-slate-400">
              {spaceRowLabel(row, state)}
            </span>
          </li>
        ))}
      </ul>
      <div data-space-summary className="text-slate-300">
        {spaceSummaryLabel(state)}
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          data-space-cancel
          onClick={onCancel}
          // Снятие рисковать нечем: после ответа команды обхода уже нет, а повторный
          // вызов только стёр бы слово «снято» из строки прогресса.
          disabled={!running || state.cancelled}
          className={!running || state.cancelled ? `${ghostButton} cursor-not-allowed opacity-60` : ghostButton}
        >
          Отмена
        </button>
        <button type="button" data-space-close onClick={onClose} className={ghostButton}>
          Закрыть
        </button>
      </div>
    </div>
  );
}
