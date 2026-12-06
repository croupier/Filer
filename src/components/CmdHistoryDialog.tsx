import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { History, Terminal, Trash2, X } from 'lucide-react';
import { historyRows } from '../lib/cmdHistory';

export interface CmdHistoryDialogProps {
  /// Хронологический список (старые в начале): порядок и индексы считает слой
  /// `historyRows`, окно держит только курсор.
  commands: string[];
  /// `at` — индекс строки в хронологическом списке: панель ставит его в
  /// навигацию стрелок, чтобы листать дальше от выбранной записи.
  onPick: (line: string, at: number) => void;
  onDrop: (at: number) => void;
  onClose: () => void;
}

/// Окно истории команд строки панели (TC 3.7, #255 (а), шаг 2): `Alt+F8` и
/// `Ctrl+↓`. Рисуется панелью, как окно каталогов, — поле строки и его
/// навигация живут там же.
///
/// Enter подставляет строку в поле и не запускает её: запуск остаётся у
/// командной строки, где есть проверка занятости панели, очистка поля и запись
/// в историю. Из окна команда, выполненная по Enter, обошла бы всё это.
export function CmdHistoryDialog({ commands, onPick, onDrop, onClose }: CmdHistoryDialogProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState(0);
  const rows = useMemo(() => historyRows(commands), [commands]);

  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  // Список мог укоротиться: удаление строки, новая команда сверху и вытеснение
  // за потолок меняют число строк под курсором. Без приведения курсор указал бы
  // в пустоту, а Enter не нашёл бы строку.
  useEffect(() => {
    setCursor((current) => Math.min(current, Math.max(0, rows.length - 1)));
  }, [rows.length]);

  const row = rows[cursor];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Клавиши принадлежат окну: панель под ним иначе отреагирует на Escape,
    // стрелки, Enter и Delete как на список файлов.
    event.stopPropagation();
    if (event.key === 'Escape') {
      onClose();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (rows.length === 0) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setCursor((cursor + delta + rows.length) % rows.length);
      return;
    }
    if (event.key === 'Delete') {
      // Донор снимает строку из истории по Shift+Del. Одиночный Del гасится явно:
      // в панели это удаление файлов, и просочиться он не имеет права.
      event.preventDefault();
      if (event.shiftKey && row) onDrop(row.at);
      return;
    }
    if (!row) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onPick(row.line, row.at);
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
        aria-label="История команд"
        aria-modal="true"
        tabIndex={-1}
        data-cmd-dialog="true"
        data-cmd-count={rows.length}
        onKeyDown={onKeyDown}
        className="flex w-[min(680px,92%)] max-h-[70vh] flex-col overflow-hidden rounded-lg border border-white/12 bg-[#121720] text-[12px] text-slate-200 shadow-2xl outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-2">
          <History size={14} className="text-slate-500" />
          <span className="font-medium text-slate-100">История команд</span>
          <span className="text-[11px] text-slate-500">самые свежие сверху</span>
          <button
            type="button"
            aria-label="Закрыть историю команд"
            onClick={onClose}
            className="ml-auto rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {rows.length === 0 && (
            <p className="px-3 py-2 text-slate-500">Команд в истории нет.</p>
          )}
          {rows.map((item, index) => (
            <div
              key={item.at}
              data-cmd-row={item.at}
              data-cmd-line={item.line}
              data-cmd-cursor={index === cursor ? 'true' : undefined}
              className={`flex items-center gap-2 px-2 py-1 ${index === cursor ? 'bg-white/6' : ''}`}
            >
              <button
                type="button"
                aria-label={`Подставить команду ${item.line}`}
                title="Подставить в командную строку (Enter)"
                onClick={() => onPick(item.line, item.at)}
                className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-white/5"
              >
                <Terminal size={13} className="shrink-0 text-slate-500" />
                <span className="truncate font-mono text-[11px]">{item.line}</span>
              </button>
              <button
                type="button"
                aria-label={`Убрать из истории ${item.line}`}
                title="Убрать строку из истории (Shift+Del)"
                onClick={() => onDrop(item.at)}
                className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-rose-300"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>

        <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500">
          ↑/↓ — выбор · Enter — подставить в строку панели (не запустить) · Shift+Del — убрать
          строку · Esc — закрыть окно.
        </p>
      </div>
    </div>
  );
}
