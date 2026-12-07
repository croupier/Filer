import { useEffect, useRef, useState } from 'react';
import { ListTodo, TerminalSquare, X } from 'lucide-react';
import { liveJobs, type JobEvent } from '../lib/jobs';
import type { LogEntry } from '../types';
import { TasksPanel } from './TasksPanel';

interface BottomDockProps {
  logs: LogEntry[];
  jobs: JobEvent[];
  onClearLogs: () => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  /// «Завершить текущий файл» (TC 2.8) — уходит в панель задач.
  onFinishFile: (id: string) => void;
}

export function BottomDock({ logs, jobs, onClearLogs, onPause, onResume, onCancel, onFinishFile }: BottomDockProps) {
  const [tab, setTab] = useState<'log' | 'tasks'>('log');
  const logEndRef = useRef<HTMLDivElement>(null);
  // Живая задача — тот же признак, что у подтверждения выхода (#333 (а)): одна копия
  // списка статусов, иначе счётчик дока и диалог разошлись бы.
  const activeCount = liveJobs(jobs).length;

  useEffect(() => {
    if (tab === 'log') logEndRef.current?.scrollIntoView({ block: 'nearest' });
  }, [logs, tab]);

  return (
    <section className="flex h-[116px] shrink-0 flex-col bg-[#0d1118]" aria-label="Журнал и задачи">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-white/6 px-2">
        <button
          type="button"
          onClick={() => setTab('log')}
          className={`flex h-6 items-center gap-1.5 rounded px-2 text-[11px] transition-colors ${tab === 'log' ? 'bg-white/7 text-slate-200' : 'text-slate-500 hover:bg-white/5 hover:text-slate-300'}`}
        >
          <TerminalSquare size={13} />
          Журнал
          <span className="rounded bg-white/5 px-1.5 text-[9px] tabular-nums text-slate-600">{logs.length}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('tasks')}
          className={`flex h-6 items-center gap-1.5 rounded px-2 text-[11px] transition-colors ${tab === 'tasks' ? 'bg-white/7 text-slate-200' : 'text-slate-500 hover:bg-white/5 hover:text-slate-300'}`}
        >
          <ListTodo size={13} />
          Задачи
          {activeCount > 0 && (
            <span className="rounded bg-blue-400/15 px-1.5 text-[9px] tabular-nums text-blue-300">{activeCount}</span>
          )}
        </button>
        {tab === 'log' && (
          <button
            type="button"
            onClick={onClearLogs}
            className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-600 transition-colors hover:bg-white/5 hover:text-slate-300"
          >
            <X size={11} />
            Очистить
          </button>
        )}
      </div>
      {tab === 'log' ? (
        <div className="min-h-0 flex-1 overflow-auto px-3 py-1.5 font-mono text-[10.5px] leading-5">
          {logs.length === 0 ? (
            <div className="flex h-full items-center justify-center text-slate-700">Журнал пуст</div>
          ) : (
            logs.map((entry) => <LogRow key={entry.id} entry={entry} />)
          )}
          <div ref={logEndRef} />
        </div>
      ) : (
        <TasksPanel jobs={jobs} onPause={onPause} onResume={onResume} onCancel={onCancel} onFinishFile={onFinishFile} />
      )}
    </section>
  );
}

function LogRow({ entry }: { entry: LogEntry }) {
  const color = entry.level === 'error'
    ? 'text-red-300'
    : entry.level === 'warning'
      ? 'text-amber-300'
      : entry.level === 'success'
        ? 'text-emerald-300'
        : 'text-slate-400';
  return (
    <div className="log-entry flex gap-2">
      <span className="shrink-0 text-slate-700">{entry.time}</span>
      <span className={`min-w-0 break-words ${color}`}>{entry.message}</span>
    </div>
  );
}
