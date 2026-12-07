import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Download, Folder, ListChecks, Save, X } from 'lucide-react';

/// Строка окна списка вкладок: показываемое имя, путь и признак активности.
export interface TabListRow {
  id: string;
  label: string;
  path: string;
  active: boolean;
  /// Закреплённая вкладка (TC 2.7, #229 (а)): без знака окно вводит в
  /// заблуждение — путь у строки есть, а меняется он в другой вкладке.
  locked?: boolean;
  /// Мягкий замок стоит на другом каталоге (TC 2.7, #332 (б)): донорский «!».
  diverges?: boolean;
}

export interface TabListDialogProps {
  rows: TabListRow[];
  /// Показывать вместо имени каталога полный путь — и в окне, и на вкладках.
  showPaths: boolean;
  /// Показывать звёздочку у закреплённой вкладки (TC 2.7, #332 (а)) — то же
  /// значение, что у полосы вкладок: окно и полоса обязаны знак соглашать.
  showLockMark?: boolean;
  onActivate: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onRename: (tabId: string) => void;
  onTogglePaths: (next: boolean) => void;
  /// Донорские «Save tabs to file» / «Load tabs from file» (TC 2.7, #229 (д)).
  /// Путь приходит из поля окна: файловый диалог в этом приложении не поднят, а
  /// набор вкладок — обычный текст, который панель пишет и читает сама.
  onSaveSet: (file: string) => void;
  onLoadSet: (file: string) => void;
  /// Стартовое содержимое поля: каталог панели, пустая строка для удалённой
  /// панели — относительный путь иначе уехал бы в рабочую папку процесса.
  suggestedSetFile: string;
  onClose: () => void;
}

/// Окно «Вкладки панели» (`Ctrl+Shift+A`, TC 2.7, #229). Рисуется панелью, а не
/// `App`: вкладки и их состояние живут в панели, и наружу пришлось бы отдавать
/// id, которых в контракте `onTabsChange` сознательно нет.
export function TabListDialog({
  rows,
  showPaths,
  showLockMark = true,
  onActivate,
  onCloseTab,
  onRename,
  onTogglePaths,
  onSaveSet,
  onLoadSet,
  suggestedSetFile,
  onClose,
}: TabListDialogProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState(() => Math.max(0, rows.findIndex((row) => row.active)));
  const [setFile, setSetFile] = useState(suggestedSetFile);

  // Фокус на оболочку сразу: до первых стрелок он ещё у панели, и клавиши
  // ушли бы в список файлов.
  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  // Индекс уходит за конец списка, когда панель убрала вкладку под открытым
  // окном: строка и шаг стрелками считаются уже подтянутыми к последней строке,
  // иначе курсор повисает на несуществующей вкладке.
  const shown = Math.max(0, Math.min(cursor, rows.length - 1));
  const row = rows[shown];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Клавиши принадлежат окну: панель под ним иначе отреагирует на Escape,
    // стрелки и Enter как на список файлов.
    event.stopPropagation();
    if (event.key === 'Escape') {
      onClose();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (rows.length === 0) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setCursor((shown + delta + rows.length) % rows.length);
      return;
    }
    if (!row) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onActivate(row.id);
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      // Одна вкладка не закрывается: панель обязана остаться с каталогом.
      if (rows.length > 1) onCloseTab(row.id);
      return;
    }
    if (event.key === 'F2') {
      event.preventDefault();
      onRename(row.id);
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
        aria-label="Вкладки панели"
        aria-modal="true"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-cursor-tab={row?.id ?? ''}
        className="flex w-[min(560px,92%)] max-h-[70vh] flex-col overflow-hidden rounded-lg border border-white/12 bg-[#121720] text-[12px] text-slate-200 shadow-2xl outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-2">
          <ListChecks size={14} className="text-slate-500" />
          <span className="font-medium text-slate-100">Вкладки панели</span>
          <button
            type="button"
            aria-pressed={showPaths}
            onClick={() => onTogglePaths(!showPaths)}
            className={`ml-auto rounded-md border px-2 py-1 text-[11px] transition-colors ${
              showPaths ? 'border-blue-400/50 bg-blue-500/12 text-blue-200' : 'border-white/10 text-slate-400 hover:bg-white/6'
            }`}
          >
            Показывать полные пути
          </button>
          <button
            type="button"
            aria-label="Закрыть список вкладок"
            onClick={onClose}
            className="rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-1.5">
          <input
            type="text"
            value={setFile}
            onChange={(event) => setSetFile(event.target.value)}
            onKeyDown={(event) => {
              // Enter в поле остаётся пустым намеренно: в окне у него уже есть
              // смысл — переход на вкладку, а два действия на одну клавишу
              // молча записывали бы или затирали файл.
              event.stopPropagation();
              if (event.key === 'Enter') event.preventDefault();
            }}
            placeholder="Файл набора вкладок: /tmp/tabs.txt или macmini:/tmp/tabs.txt"
            aria-label="Файл набора вкладок"
            className="min-w-0 flex-1 rounded border border-white/10 bg-black/25 px-2 py-1 text-[11px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-blue-400/50"
          />
          <button
            type="button"
            disabled={!setFile.trim()}
            onClick={() => onSaveSet(setFile.trim())}
            className="flex shrink-0 items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:bg-white/6 disabled:opacity-40"
          >
            <Save size={12} />
            Сохранить набор
          </button>
          <button
            type="button"
            disabled={!setFile.trim()}
            onClick={() => onLoadSet(setFile.trim())}
            className="flex shrink-0 items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:bg-white/6 disabled:opacity-40"
          >
            <Download size={12} />
            Загрузить набор
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {rows.length === 0 && <p className="px-3 py-2 text-slate-500">Вкладок нет.</p>}
          {rows.map((item, index) => (
            <div
              key={item.id}
              data-tab-row={item.id}
              data-tab-locked={item.locked ? 'true' : undefined}
              data-cursor={index === shown ? 'true' : undefined}
              className={`group flex items-center gap-2 px-2 py-1 ${index === shown ? 'bg-white/6' : ''}`}
            >
              <button
                type="button"
                aria-label={`Перейти на вкладку ${item.label}`}
                aria-current={item.active ? 'true' : undefined}
                onClick={() => {
                  setCursor(index);
                  onActivate(item.id);
                }}
                className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-white/5"
              >
                <Folder size={13} className={`shrink-0 ${item.active ? 'text-amber-300' : 'text-slate-500'}`} />
                {/* Тот же донорский знак, что в полосе вкладок: «Locked tabs … are shown
                    with a * in front of them» (`.sandbox/tc-help/dlg_configfoldertabs.htm`). */}
                {showLockMark && item.locked && (
                  <span data-tab-lock-mark className="shrink-0 font-mono text-[12px] text-emerald-300" aria-hidden>
                    *
                  </span>
                )}
                {/* Тот же второй знак, что в полосе вкладок: окно обязано соглашать
                    расхождение, иначе оно показывает вкладку «дома», а панель — нет. */}
                {item.diverges && (
                  <span data-tab-diverge-mark className="shrink-0 font-mono text-[12px] text-amber-300" aria-hidden>
                    !
                  </span>
                )}
                <span className="truncate">{item.label}</span>
                {/* Путь нужен как подсказка, когда имя каталога не отличить от соседей. */}
                {item.label === item.path ? null : (
                  <span className="shrink-0 truncate text-slate-500">{item.path}</span>
                )}
              </button>
              {rows.length > 1 && (
                <button
                  type="button"
                  aria-label={`Убрать вкладку ${item.label}`}
                  title={item.locked ? 'Закреплённая вкладка не убирается — снимите закрепление' : undefined}
                  disabled={item.locked === true}
                  onClick={() => onCloseTab(item.id)}
                  className="shrink-0 rounded p-0.5 text-slate-600 opacity-0 transition-opacity hover:bg-white/8 hover:text-slate-200 group-hover:opacity-100 disabled:hover:bg-transparent disabled:hover:text-slate-600"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          ))}
        </div>

        <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500">
          ↑/↓ — выбор · Enter — перейти · Delete — закрыть · F2 — переименовать · Esc — закрыть окно.
          Строка с путём пишет и читает набор вкладок как текст.
        </p>
      </div>
    </div>
  );
}
