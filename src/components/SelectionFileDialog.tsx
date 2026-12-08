import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Download, FileDown, FileUp, Save, X } from 'lucide-react';
import { selectionFileHeading, selectionFileSuggestion } from '../lib/selectionFile';
import { formatCount } from '../lib/format';

/// Окно донорской пары «Save selection to file» / «Load selection from file»
/// (TC 1.5, #349, `.sandbox/tc-help/proc_select.htm`).
///
/// Файловый диалог в этом приложении не поднят, поэтому путь приходит полем ввода —
/// тот же вход, что у набора вкладок (`TabListDialog`), но окно отдельное: у команд
/// разный глагол, и у записи есть число отмеченных объектов, которое надо показать
/// до обращения к диску.
///
/// Окно рисует панель: отметку, загруженную страницу и объявленную область знает
/// только она.

const inputClass =
  'w-full rounded-md border border-white/10 bg-[#0e1219] px-2 py-1 text-[12px] text-slate-100 outline-none placeholder:text-slate-600 focus:border-blue-400/50';

export interface SelectionFileDialogProps {
  mode: 'save' | 'load';
  /// Каталог панели — из него берётся стартовое имя набора.
  directory: string;
  remote: boolean;
  /// Сколько объектов отмечено сейчас: без отметки записывать нечего, и окно
  /// обязано сказать это до нажатия кнопки.
  markCount: number;
  onApply: (mode: 'save' | 'load', file: string) => void;
  onClose: () => void;
}

export function SelectionFileDialog({
  mode,
  directory,
  remote,
  markCount,
  onApply,
  onClose,
}: SelectionFileDialogProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [file, setFile] = useState(() => selectionFileSuggestion(directory, remote));
  const path = file.trim();
  const blocked = path === '' || (mode === 'save' && markCount === 0);

  // Фокус на поле сразу: до первого набора клавиши ушли бы списку файлов под окном.
  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Клавиши принадлежат окну: панель под ним иначе отреагирует на Esc и буквы
    // быстрого перехода как на список файлов.
    event.stopPropagation();
    if (event.key === 'Escape') {
      onClose();
      return;
    }
    if (event.key === 'Enter' && !blocked) {
      event.preventDefault();
      onApply(mode, path);
    }
  };

  const title = selectionFileHeading(mode, markCount);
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
        aria-label={title}
        aria-modal="true"
        tabIndex={-1}
        data-selection-file="true"
        data-selection-file-mode={mode}
        data-selection-file-blocked={blocked ? 'true' : undefined}
        onKeyDown={onKeyDown}
        className="flex w-[min(560px,94%)] flex-col gap-2 rounded-lg border border-white/12 bg-[#121720] text-[12px] text-slate-200 shadow-2xl outline-none"
      >
        <div className="flex items-center gap-2 border-b border-white/8 px-3 py-2">
          {mode === 'save' ? (
            <FileUp size={14} className="text-slate-500" />
          ) : (
            <FileDown size={14} className="text-slate-500" />
          )}
          <span className="font-medium text-slate-100">{title}</span>
          <button
            type="button"
            aria-label={`Закрыть окно «${title}»`}
            onClick={onClose}
            className="ml-auto shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="space-y-2 px-3 py-2">
          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">Файл набора путей</span>
            <input
              type="text"
              value={file}
              onChange={(event) => setFile(event.target.value)}
              data-selection-file-path="true"
              aria-label="Файл набора путей"
              placeholder={remote ? '/tmp/selection.txt' : directory || '/tmp/selection.txt'}
              className={inputClass}
            />
          </label>
          <p className="text-[11px] text-slate-500">
            {mode === 'save'
              ? markCount === 0
                ? 'Ни один объект не отмечен — в файл писать нечего.'
                : `Отмечено ${formatCount(markCount)} — в файл уйдёт по одному пути на строку.`
              : 'Отметку получат только строки загруженной страницы: пути из другого каталога окно назовёт числом.'}
          </p>
        </div>

        <div className="flex items-center gap-2 border-t border-white/8 px-3 py-2 text-[11px] text-slate-400">
          <span className="ml-auto flex items-center gap-2">
            <button
              type="button"
              disabled={blocked}
              data-selection-file-apply="true"
              onClick={() => onApply(mode, path)}
              className={`flex items-center gap-1 rounded-md border px-2 py-1 ${
                blocked
                  ? 'cursor-not-allowed border-white/8 text-slate-600'
                  : 'border-blue-400/50 bg-blue-500/20 text-blue-100 hover:bg-blue-500/30'
              }`}
            >
              <Download size={12} />
              {mode === 'save' ? 'Записать' : 'Применить'}
            </button>
            <button
              type="button"
              aria-label="Закрыть окно набора без обращения к файлу"
              onClick={onClose}
              className="rounded-md border border-white/10 px-2 py-1 text-slate-300 hover:bg-white/5"
            >
              Отмена
            </button>
          </span>
        </div>

        <p className="border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500">
          Enter — {mode === 'save' ? 'записать набор' : 'прочитать и отметить'} · Esc — закрыть без обращения к
          файлу. Набор лежит на локальном диске.
        </p>
      </div>
    </div>
  );
}
