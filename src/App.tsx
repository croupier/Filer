import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Copy,
  Info,
  Move,
  PanelsTopLeft,
  RefreshCw,
  Settings,
  TerminalSquare,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { FilePanel } from './components/FilePanel';
import { MenuBar } from './components/MenuBar';
import { Toolbar } from './components/Toolbar';
import { formatCount } from './lib/format';
import type { LogEntry, LogLevel, PanelSelection, PanelSide } from './types';

const emptySelection: PanelSelection = { path: '', entries: [] };

function currentTime() {
  return new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export default function App() {
  const [activePanel, setActivePanel] = useState<PanelSide>('left');
  const [selections, setSelections] = useState<Record<PanelSide, PanelSelection>>({
    left: emptySelection,
    right: emptySelection,
  });
  const [logs, setLogs] = useState<LogEntry[]>(() => [
    {
      id: 0,
      time: currentTime(),
      level: 'success',
      message: 'Filer: прототип интерфейса запущен. Панели показывают локальные каталоги.',
    },
  ]);
  const logId = useRef(1);
  const logEndRef = useRef<HTMLDivElement>(null);

  const addLog = useCallback((message: string, level: LogLevel = 'info') => {
    const entry: LogEntry = { id: logId.current++, time: currentTime(), level, message };
    setLogs((current) => [...current.slice(-99), entry]);
  }, []);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: 'nearest' });
  }, [logs]);

  useEffect(() => {
    const handlePanelTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      // В полях пути и поиска Tab должен оставаться обычным переходом по контролам.
      if (target.closest('input, textarea, [contenteditable="true"]')) return;
      const panel = target.closest<HTMLElement>('[data-file-panel]');
      if (!panel) return;
      event.preventDefault();
      const nextSide: PanelSide = panel.dataset.filePanel === 'left' ? 'right' : 'left';
      setActivePanel(nextSide);
      document
        .querySelector<HTMLElement>(`[data-file-panel="${nextSide}"] [data-panel-focus]`)
        ?.focus();
    };
    document.addEventListener('keydown', handlePanelTab);
    return () => document.removeEventListener('keydown', handlePanelTab);
  }, []);

  const handleSelectionChange = useCallback((side: PanelSide, selection: PanelSelection) => {
    setSelections((current) => {
      const previous = current[side];
      const unchanged =
        previous.path === selection.path &&
        previous.entries.length === selection.entries.length &&
        previous.entries.every((entry, index) => entry.path === selection.entries[index]?.path);
      return unchanged ? current : { ...current, [side]: selection };
    });
  }, []);

  const handleMenuAction = useCallback(
    (_action: string, path: string[]) => {
      addLog(`Меню: ${path.join(' → ')}`);
    },
    [addLog],
  );

  const handleToolbarAction = useCallback(
    (_action: string, label: string) => {
      addLog(`Панель действий: ${label}`);
    },
    [addLog],
  );

  const runQuickAction = useCallback(
    (label: string) => {
      const sourceName = activePanel === 'left' ? 'левая' : 'правая';
      const targetName = activePanel === 'left' ? 'правая' : 'левая';
      const selected = selections[activePanel].entries;
      if (selected.length === 0) {
        addLog(`${label}: сначала выделите объект в ${sourceName} панели`, 'warning');
        return;
      }
      const names = selected.slice(0, 2).map((entry) => entry.name).join(', ');
      const suffix = selected.length > 2 ? ` и ещё ${selected.length - 2}` : '';
      if (label === 'Удалить') {
        addLog(`${label}: ${names}${suffix} — операция пока не выполняется`, 'warning');
      } else {
        addLog(`${label}: ${names}${suffix} · ${sourceName} → ${targetName}`);
      }
    },
    [activePanel, addLog, selections],
  );

  const activeSelection = selections[activePanel];

  return (
    <div className="flex h-full min-h-[640px] flex-col overflow-hidden bg-[#0c0f15] text-slate-200">
      <header className="flex h-9 shrink-0 items-center border-b border-white/8 bg-[#0e1219] pl-2 pr-3">
        <div className="mr-3 flex items-center gap-2 border-r border-white/8 pr-3">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-500/16 text-blue-400">
            <PanelsTopLeft size={15} />
          </span>
          <span className="text-[12px] font-semibold tracking-wide text-slate-200">Filer</span>
        </div>
        <MenuBar onAction={handleMenuAction} />
        <div className="ml-auto flex items-center gap-3">
          <span className="rounded-full border border-blue-400/15 bg-blue-500/8 px-2 py-0.5 text-[10px] font-medium text-blue-300">
            Прототип UI
          </span>
          <button
            type="button"
            title="Справка"
            aria-label="Справка"
            onClick={() => addLog('Справка: нажмите на элементы интерфейса — они пока только фиксируют действие')}
            className="text-slate-500 transition-colors hover:text-slate-200"
          >
            <CircleHelp size={15} />
          </button>
          <button
            type="button"
            title="Настройки"
            aria-label="Настройки"
            onClick={() => addLog('Настройки: раздел появится в следующей итерации')}
            className="text-slate-500 transition-colors hover:text-slate-200"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      <Toolbar onAction={handleToolbarAction} />

      <main className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_46px_minmax(0,1fr)] gap-2 p-2">
        <FilePanel
          side="left"
          active={activePanel === 'left'}
          onActivate={setActivePanel}
          onLog={addLog}
          onSelectionChange={handleSelectionChange}
        />

        <div className="flex flex-col items-center gap-1.5 pt-12">
          <QuickAction icon={Copy} label="Копировать" onClick={() => runQuickAction('Копировать')} />
          <QuickAction icon={Move} label="Переместить" onClick={() => runQuickAction('Переместить')} />
          <QuickAction icon={RefreshCw} label="Синхронизировать" onClick={() => runQuickAction('Синхронизировать')} />
          <div className="my-1 h-px w-6 bg-white/8" />
          <QuickAction icon={Trash2} label="Удалить" danger onClick={() => runQuickAction('Удалить')} />
          <div className="mt-auto mb-1 flex flex-col items-center gap-1 text-[9px] uppercase tracking-wider text-slate-600">
            <ArrowLeftRight size={13} />
            <span>{activePanel === 'left' ? 'L → R' : 'R → L'}</span>
          </div>
        </div>

        <FilePanel
          side="right"
          active={activePanel === 'right'}
          onActivate={setActivePanel}
          onLog={addLog}
          onSelectionChange={handleSelectionChange}
        />
      </main>

      <div className="flex h-10 shrink-0 items-center gap-2 border-y border-white/7 bg-[#10141c] px-3">
        <span className="mr-1 text-[10px] font-medium uppercase tracking-[0.12em] text-slate-600">Быстрые действия</span>
        <CommandButton icon={Copy} label="Копировать" shortcut="F5" onClick={() => runQuickAction('Копировать')} />
        <CommandButton icon={Move} label="Переместить" shortcut="F6" onClick={() => runQuickAction('Переместить')} />
        <CommandButton icon={RefreshCw} label="Синхронизировать" shortcut="Alt+S" onClick={() => runQuickAction('Синхронизировать')} />
        <CommandButton icon={Trash2} label="Удалить" shortcut="Del" danger onClick={() => runQuickAction('Удалить')} />
        <div className="ml-auto flex min-w-0 items-center gap-2 text-[11px] text-slate-500">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-400" />
          <span className="truncate">
            {activeSelection.entries.length > 0
              ? `${activePanel === 'left' ? 'Левая' : 'Правая'} панель: ${formatCount(activeSelection.entries.length)}`
              : 'Выделите объект в активной панели'}
          </span>
        </div>
      </div>

      <section className="flex h-[116px] shrink-0 flex-col bg-[#0d1118]" aria-label="Журнал событий">
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-white/6 px-3">
          <TerminalSquare size={13} className="text-slate-500" />
          <span className="text-[11px] font-medium text-slate-400">Журнал</span>
          <span className="rounded bg-white/5 px-1.5 text-[9px] tabular-nums text-slate-600">{logs.length}</span>
          <button
            type="button"
            onClick={() => setLogs([])}
            className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-600 transition-colors hover:bg-white/5 hover:text-slate-300"
          >
            <X size={11} />
            Очистить
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-3 py-1.5 font-mono text-[10.5px] leading-5">
          {logs.length === 0 ? (
            <div className="flex h-full items-center justify-center text-slate-700">Журнал пуст</div>
          ) : (
            logs.map((entry) => <LogRow key={entry.id} entry={entry} />)
          )}
          <div ref={logEndRef} />
        </div>
      </section>

      <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-white/8 bg-[#111720] px-3 text-[10px] text-slate-500">
        <span className="flex items-center gap-1.5 text-emerald-400">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          Готово
        </span>
        <span className="h-3 w-px bg-white/8" />
        <span className="min-w-0 flex-1 truncate">{activeSelection.path || 'Локальная файловая система'}</span>
        <span className="flex items-center gap-1.5"><ChevronRight size={10} /> 2 панели</span>
        <span className="hidden sm:inline">UTF-8</span>
        <span className="text-slate-600">v0.1 prototype</span>
      </footer>
    </div>
  );
}

interface QuickActionProps {
  icon: typeof Copy;
  label: string;
  danger?: boolean;
  onClick: () => void;
}

function QuickAction({ icon: Icon, label, danger, onClick }: QuickActionProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`flex h-8 w-8 items-center justify-center rounded-md border transition-colors ${
        danger
          ? 'border-transparent text-slate-500 hover:border-red-400/20 hover:bg-red-500/10 hover:text-red-300'
          : 'border-white/8 bg-[#151b24] text-slate-400 shadow-sm hover:border-blue-400/25 hover:bg-blue-500/12 hover:text-blue-300'
      }`}
    >
      <Icon size={15} strokeWidth={1.8} />
    </button>
  );
}

interface CommandButtonProps {
  icon: typeof Copy;
  label: string;
  shortcut: string;
  danger?: boolean;
  onClick: () => void;
}

function CommandButton({ icon: Icon, label, shortcut, danger, onClick }: CommandButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors ${
        danger
          ? 'border-transparent text-slate-500 hover:border-red-400/20 hover:bg-red-500/10 hover:text-red-300'
          : 'border-white/8 bg-[#161c26] text-slate-300 hover:border-blue-400/25 hover:bg-blue-500/10 hover:text-blue-200'
      }`}
    >
      <Icon size={13} />
      <span>{label}</span>
      <span className="ml-1 text-[9px] text-slate-600">{shortcut}</span>
    </button>
  );
}

function LogRow({ entry }: { entry: LogEntry }) {
  const config: Record<LogLevel, { icon: typeof Info; className: string }> = {
    info: { icon: Info, className: 'text-slate-400' },
    success: { icon: CheckCircle2, className: 'text-emerald-400' },
    warning: { icon: AlertTriangle, className: 'text-amber-400' },
    error: { icon: XCircle, className: 'text-red-400' },
  };
  const { icon: Icon, className } = config[entry.level];
  return (
    <div className="log-entry flex items-start gap-2">
      <span className="shrink-0 tabular-nums text-slate-600">{entry.time}</span>
      <Icon size={12} className={`mt-1 shrink-0 ${className}`} />
      <span className={entry.level === 'error' ? 'text-red-300' : entry.level === 'warning' ? 'text-amber-200' : 'text-slate-400'}>
        {entry.message}
      </span>
    </div>
  );
}
