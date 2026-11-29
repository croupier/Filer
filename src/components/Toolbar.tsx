import {
  ArrowDownAZ,
  ArrowUp,
  Check,
  CheckCheck,
  Columns2,
  FolderPlus,
  ListFilter,
  RefreshCw,
  Search,
  Square,
  X,
  type LucideIcon,
} from 'lucide-react';

interface ToolbarProps {
  onAction: (action: string, label: string) => void;
}

export function Toolbar({ onAction }: ToolbarProps) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-white/7 bg-[#11151d] px-3">
      <ToolbarButton icon={ArrowUp} label="На уровень вверх" shortcut="Backspace" onClick={() => onAction('toolbar.up', 'На уровень вверх')} />
      <ToolbarButton icon={RefreshCw} label="Обновить" shortcut="Ctrl+R" onClick={() => onAction('toolbar.refresh', 'Обновить')} />
      <ToolbarButton icon={FolderPlus} label="Новый каталог" shortcut="F7" onClick={() => onAction('toolbar.new-folder', 'Новый каталог')} />
      <div className="mx-1 h-5 w-px bg-white/8" />
      <ToolbarButton icon={Search} label="Поиск" shortcut="Ctrl+F" onClick={() => onAction('toolbar.search', 'Поиск')} />
      <ToolbarButton icon={ListFilter} label="Фильтр" onClick={() => onAction('toolbar.filter', 'Фильтр')} />
      <ToolbarButton icon={ArrowDownAZ} label="Сортировка" onClick={() => onAction('toolbar.sort', 'Сортировка')} />
      <div className="mx-1 h-5 w-px bg-white/8" />
      <ToolbarButton icon={Columns2} label="Две панели" onClick={() => onAction('toolbar.panels', 'Две панели')} />
      <ToolbarButton icon={Square} label="Одна панель" onClick={() => onAction('toolbar.single-panel', 'Одна панель')} />
      <div className="mx-1 h-5 w-px bg-white/8" />
      <ToolbarButton icon={CheckCheck} label="Выделить всё" withText onClick={() => onAction('toolbar.select-all', 'Выделить всё')} />
      <ToolbarButton icon={X} label="Снять выделение" withText onClick={() => onAction('toolbar.clear-selection', 'Снять выделение')} />
      <div className="ml-auto flex items-center gap-2 text-[11px] text-slate-500">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.55)]" />
        Локальная сессия
      </div>
    </div>
  );
}

interface ToolbarButtonProps {
  icon: LucideIcon;
  label: string;
  shortcut?: string;
  withText?: boolean;
  onClick: () => void;
}

function ToolbarButton({ icon: Icon, label, shortcut, withText, onClick }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      title={shortcut ? `${label} · ${shortcut}` : label}
      aria-label={label}
      onClick={onClick}
      className={`relative flex h-8 items-center justify-center gap-2 rounded-md text-[12px] text-slate-300 transition-colors hover:bg-white/7 hover:text-white active:bg-blue-500/20 ${
        withText ? 'px-2.5' : 'w-8'
      }`}
    >
      <Icon size={16} strokeWidth={1.8} />
      {withText && <span>{label}</span>}
      <span
        title="Функция подключена"
        className="absolute -right-0.5 -top-0.5 flex h-3 w-3 items-center justify-center rounded-full bg-emerald-500 text-white shadow"
      >
        <Check size={8} strokeWidth={3} />
      </span>
    </button>
  );
}
