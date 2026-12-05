import { CheckCheck, Clock3, ListTodo, Pause, Play, X } from 'lucide-react';
import { useRef } from 'react';
import { formatBytes, formatDuration } from '../lib/format';
import type { JobEvent, JobStatus } from '../lib/jobs';
import { JobRates } from '../lib/jobRate';

interface TasksPanelProps {
  jobs: JobEvent[];
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  /// «Завершить текущий файл» (TC 2.8): начатый шаг доделывается, следующие не
  /// запускаются — в отличие от отмены, которая обрывает процесс.
  onFinishFile: (id: string) => void;
}

const statusLabels: Record<JobStatus, string> = {
  queued: 'В очереди',
  started: 'Запуск',
  running: 'Выполняется',
  pausing: 'Пауза после шага',
  paused: 'Пауза',
  done: 'Готово',
  failed: 'Ошибка',
  cancelled: 'Отменено',
};

const statusColors: Record<JobStatus, string> = {
  queued: 'text-slate-400',
  started: 'text-blue-300',
  running: 'text-blue-300',
  pausing: 'text-amber-300',
  paused: 'text-amber-300',
  done: 'text-emerald-300',
  failed: 'text-red-300',
  cancelled: 'text-slate-500',
};

function isActive(status: JobStatus) {
  return status === 'queued' || status === 'started' || status === 'running' || status === 'pausing' || status === 'paused';
}

// Окно образцов живёт в ref, а не в состоянии: события прогресса приходят часто, и
// пересборка React-состояния на каждое из них перерисовывала бы весь список.
export function TasksPanel({ jobs, onPause, onResume, onCancel, onFinishFile }: TasksPanelProps) {
  const rates = useRef(new JobRates()).current;

  if (jobs.length === 0) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[11px] text-slate-600">
        <ListTodo size={14} />
        Очередь задач пуста
      </div>
    );
  }

  return (
    <div className="tab-scroll min-h-0 flex-1 overflow-auto">
      <table className="w-full border-collapse text-left text-[10.5px]">
        <thead className="sticky top-0 z-10 bg-[#0d1118] text-[9px] uppercase tracking-[0.08em] text-slate-600">
          <tr>
            <th className="px-3 py-1.5 font-medium">Задача</th>
            <th className="w-28 px-2 py-1.5 font-medium">Состояние</th>
            <th className="w-40 px-2 py-1.5 font-medium">Прогресс</th>
            <th className="w-24 px-2 py-1.5 font-medium">Время</th>
            <th className="w-36 px-2 py-1.5 font-medium">Данные</th>
            <th className="w-28 px-3 py-1.5 text-right font-medium">Действия</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => {
            const progress = job.total > 0 ? Math.round((job.step / job.total) * 100) : 0;
            // Скорость — по окну последних наблюдений (TC 2.8): средняя за всю
            // задачу не отличает «медленно» от «встало».
            const rate = rates.rateFor(job);
            const speed = rate.speedPerSec;
            // ETA — оценка, а не обещание: она появляется только когда известны и
            // переданные байты, и общий объём из сводки rsync/Robocopy. Живые байты
            // без сводки дают счётчик, но не знаменатель.
            const remaining = rate.etaMs;
            return (
              <tr key={job.id} className="border-t border-white/5 align-middle hover:bg-white/[0.025]">
                <td className="max-w-0 px-3 py-2">
                  <div className="truncate font-medium text-slate-300" title={job.title}>{job.title}</div>
                  <div className="mt-0.5 truncate font-mono text-[9px] text-slate-600" title={job.label}>
                    {job.label} · {job.id} · шагов {job.succeeded}/{job.total}
                    {job.failed > 0 ? ` · ошибок ${job.failed}` : ''}
                  </div>
                </td>
                <td className={`px-2 py-2 whitespace-nowrap ${statusColors[job.status]}`}>
                  <span className="inline-flex items-center gap-1.5">
                    <span className={`h-1.5 w-1.5 rounded-full ${isActive(job.status) ? 'animate-pulse bg-current' : 'bg-current opacity-60'}`} />
                    {statusLabels[job.status]}
                  </span>
                  {job.finishing && (
                    <div className="mt-0.5 font-mono text-[9px] text-sky-300/80">
                      остановка после текущего файла
                    </div>
                  )}
                </td>
                <td className="px-2 py-2">
                  <div className="flex items-center gap-2">
                    <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-white/8">
                      <span
                        className={`block h-full rounded-full transition-[width] duration-200 ${job.status === 'failed' ? 'bg-red-400/70' : job.status === 'done' ? 'bg-emerald-400/70' : 'bg-blue-400/70'}`}
                        style={{ width: `${job.status === 'done' ? 100 : progress}%` }}
                      />
                    </span>
                    <span className="w-8 text-right font-mono text-[9px] tabular-nums text-slate-500">
                      {job.status === 'done' ? 100 : progress}%
                    </span>
                  </div>
                  {job.step > 0 && job.total > 0 && (
                    <div className="mt-1 font-mono text-[9px] text-slate-600">шаг {job.step} из {job.total}</div>
                  )}
                </td>
                <td className="px-2 py-2 whitespace-nowrap font-mono text-[10px] tabular-nums text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Clock3 size={11} className="text-slate-600" />
                    {formatDuration(job.activeMs)}
                  </span>
                  {job.pausedMs > 0 && (
                    <div className="mt-0.5 pl-4 text-[9px] text-amber-500/80">пауза {formatDuration(job.pausedMs)}</div>
                  )}
                </td>
                <td className="px-2 py-2 whitespace-nowrap font-mono text-[10px] tabular-nums text-slate-400">
                  {job.bytesDone === null ? (
                    <span className="text-slate-600">нет данных</span>
                  ) : (
                    <>
                      <div>{formatBytes(job.bytesDone)}{job.bytesTotal !== null ? ` / ${formatBytes(job.bytesTotal)}` : ''}</div>
                      {speed !== null && <div className="mt-0.5 text-[9px] text-slate-600">{formatBytes(speed)}/с</div>}
                      {remaining !== null && <div className="mt-0.5 text-[9px] text-slate-600">осталось ~{formatDuration(remaining)}</div>}
                    </>
                  )}
                </td>
                <td className="px-3 py-2">
                  <div className="flex justify-end gap-1">
                    {job.status === 'paused' || job.status === 'pausing' ? (
                      <button
                        type="button"
                        onClick={() => onResume(job.id)}
                        className="panel-icon-button !h-6 !w-6 text-emerald-400"
                        title="Возобновить"
                        aria-label="Возобновить задачу"
                      >
                        <Play size={12} />
                      </button>
                    ) : isActive(job.status) && job.status !== 'queued' ? (
                      <button
                        type="button"
                        onClick={() => onPause(job.id)}
                        className="panel-icon-button !h-6 !w-6 text-amber-300"
                        title="Пауза после текущего шага"
                        aria-label="Поставить задачу на паузу"
                      >
                        <Pause size={12} />
                      </button>
                    ) : null}
                    {isActive(job.status) && !job.finishing && (
                      <button
                        type="button"
                        onClick={() => onFinishFile(job.id)}
                        className="panel-icon-button !h-6 !w-6 text-sky-300"
                        title="Завершить текущий файл и остановиться"
                        aria-label="Завершить текущий файл"
                      >
                        <CheckCheck size={12} />
                      </button>
                    )}
                    {isActive(job.status) && (
                      <button
                        type="button"
                        onClick={() => onCancel(job.id)}
                        className="panel-icon-button !h-6 !w-6 text-red-300"
                        title="Отменить задачу"
                        aria-label="Отменить задачу"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
