import { useEffect, useRef, type KeyboardEvent } from 'react';
import { Copy, ScrollText, X } from 'lucide-react';
import {
  commandBodyRows,
  commandHiddenLines,
  commandLabel,
  commandOutputNotice,
  commandSummary,
  COMMAND_LOG_LINES,
} from '../lib/cmdline';
import { formatNumber } from '../lib/format';
import type { CommandOutcome } from '../lib/files';

export interface CmdOutputDialogProps {
  /// Строка, как её набрал пользователь: журнал режет её до 60 символов, окно — нет.
  line: string;
  /// Каталог запуска: тот же вывод в другом каталоге значит другое.
  dir: string;
  outcome: CommandOutcome;
  /// Копирование делает панель: у неё есть журнал, и отказ буфера обмена обязан
  /// появиться там же, где остальные отказы.
  onCopy: () => void;
  onClose: () => void;
}

/// Окно полного вывода команды (TC 3.7, #255 (б), шаг 1). Журнал держит 20 строк,
/// потому что одна `dir /s` вытеснила бы из него историю всех предыдущих операций;
/// здесь тело показывается целиком — всё, что вернула оболочка.
///
/// У донора отдельного окна вывода нет: консольная программа оставляет своё окно, а
/// FAQ советует `SHIFT+ENTER`, чтобы оно не закрылось
/// (`.sandbox/tc-help/frequentlyaskedquestions.htm`). Мы читаем трубы сами, поэтому
/// окно своё и клавиша своя — `Ctrl+↑` в строке панели.
///
/// Тело не пересобирается: команды печатают выравнивание пробелами, поэтому
/// `whitespace-pre` с горизонтальным прокрутом, а не перенос по ширине. Номеров строк
/// нет — это отдельный пункт строки 3.7.
export function CmdOutputDialog({ line, dir, outcome, onCopy, onClose }: CmdOutputDialogProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const rows = commandBodyRows(outcome);
  const hidden = commandHiddenLines(outcome);
  const notice = commandOutputNotice(outcome);
  const empty = rows.length === 0;

  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Клавиши принадлежат окну: панель под ним иначе ответила бы на Escape и на
    // стрелки так, будто фокус стоит в списке файлов.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    // Копирование всего тела одной буквой: выделение мышью остаётся за штатным
    // `Ctrl+C`, и связка с Ctrl здесь обязана пройти нативному копированию.
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      if (!empty) onCopy();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const body = bodyRef.current;
    if (!body) return;
    // Стрелки листают тело окна, а не список под ним: до строк ниже видимой части
    // иначе не добраться, кроме как мышью в два жеста.
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      body.scrollTop += event.key === 'ArrowDown' ? 20 : -20;
      return;
    }
    if (event.key === 'PageDown' || event.key === 'PageUp') {
      event.preventDefault();
      body.scrollTop += event.key === 'PageDown' ? body.clientHeight : -body.clientHeight;
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      body.scrollTop = event.key === 'End' ? body.scrollHeight : 0;
    }
  };

  return (
    <div
      className="fixed inset-0 z-30 flex items-start justify-center bg-black/45 pt-10"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={shellRef}
        role="dialog"
        aria-label="Вывод команды"
        aria-modal="true"
        tabIndex={-1}
        data-cmdout-dialog="true"
        data-cmdout-rows={rows.length}
        data-cmdout-hidden={hidden}
        onKeyDown={onKeyDown}
        className="flex w-[min(860px,94%)] max-h-[82vh] flex-col overflow-hidden rounded-lg border border-white/12 bg-[#121720] text-[12px] text-slate-200 shadow-2xl outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-2">
          <ScrollText size={14} className="shrink-0 text-slate-500" />
          <span className="min-w-0 break-all font-mono text-[11px] text-slate-100" data-cmdout-line>
            {line}
          </span>
          <button
            type="button"
            aria-label="Скопировать вывод"
            title="Скопировать весь вывод в буфер обмена ОС (c)"
            onClick={onCopy}
            disabled={empty}
            className="ml-auto flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-slate-500 hover:bg-white/6 hover:text-slate-200 disabled:opacity-35"
          >
            <Copy size={13} />
            <span className="text-[11px]">копировать</span>
          </button>
          <button
            type="button"
            aria-label="Закрыть вывод команды"
            onClick={onClose}
            className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex shrink-0 flex-col gap-0.5 border-b border-white/8 px-3 py-1.5 text-[11px] text-slate-400">
          <span className="min-w-0 break-all" data-cmdout-dir>
            {dir}
          </span>
          <span data-cmdout-summary>{commandSummary(outcome, commandLabel(line))}</span>
          {hidden > 0 && (
            <span data-cmdout-journal>
              журнал показал {formatNumber(COMMAND_LOG_LINES)} строк(и) из {formatNumber(rows.length)}
            </span>
          )}
          {notice && (
            <span className="text-amber-300" data-cmdout-notice>
              {notice}
            </span>
          )}
        </div>

        <div ref={bodyRef} data-cmdout-body className="min-h-0 flex-1 overflow-auto bg-[#0e1219] p-3">
          {empty ? (
            <p className="text-slate-500" data-cmdout-empty>
              Команда ничего не вывела.
            </p>
          ) : (
            <pre
              data-cmdout-text
              className="whitespace-pre font-mono text-[11px] leading-4 text-slate-200"
            >
              {outcome.output}
            </pre>
          )}
        </div>

        <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500">
          ↑/↓ и PgUp/PgDn — прокрутка · Home/End — начало и конец · c — копировать весь вывод ·
          Esc — закрыть окно. Журнал по-прежнему держит {formatNumber(COMMAND_LOG_LINES)} строк(и).
        </p>
      </div>
    </div>
  );
}
