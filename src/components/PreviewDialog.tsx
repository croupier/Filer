import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { FileText, X } from 'lucide-react';
import {
  decodePreview,
  PREVIEW_ENCODING_CHOICES,
  previewTruncationNotice,
  type PreviewDecoded,
} from '../lib/preview';
import { formatBytes } from '../lib/format';

export type PreviewView =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; bytes: Uint8Array };

export interface PreviewDialogProps {
  /// Объект, ради которого открыто окно: имя, путь и размер из строки панели. Размер
  /// нужен именно показанный в списке, потому что команда отдаёт только байты, а
  /// «показаны первые … из …» сравнивает прочитанное с полным размером файла.
  entry: { name: string; path: string; size: number | null };
  view: PreviewView;
  onClose: () => void;
}

function encodingLabel(decoded: PreviewDecoded) {
  const choice = PREVIEW_ENCODING_CHOICES.find((item) => item.id === decoded.encoding);
  return `${choice?.label ?? decoded.encoding}${decoded.auto ? ' · авто' : ''}`;
}

/// Окно внутреннего просмотрщика (TC 3.1, шаг 2). Шаг 2 — сам контур: файл под
/// курсором, его текст, плашки состояния и закрытие. Перебор файлов (`n`/`p`),
/// перечитка (`F2`), меню Encoding, hex и картинки остаются за этой границей (#253),
/// поэтому подсказка внизу обещает только закрытие.
///
/// Байты в окно приходят целиком: разделение «слой чтения / окно» осталось с Этапа
/// 146, и здесь оно нужно — декодирование обязано быть перерисовкой, а не новым
/// обращением к диску.
///
/// `Alt+F4` из донорского списка закрытий («Keys: ESC or q or ALT+F4»,
/// `.sandbox/tc-help/lister_menufile.htm`) не перехватываем: на Windows это клавиша
/// самой оболочки окна, и в её перехвате нужды нет — `Esc` и `q` закрывают просмотр.
export function PreviewDialog({ entry, view, onClose }: PreviewDialogProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const decoded = useMemo(
    () => (view.status === 'ready' ? decodePreview(view.bytes) : null),
    [view],
  );

  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Клавиши принадлежат окну: панель под ним иначе ответила бы на Escape и на
    // буквы быстрого поиска так, будто список в фокусе.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key.toLowerCase() === 'q' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      onClose();
    }
  };

  const truncation =
    decoded && view.status === 'ready' ? previewTruncationNotice(view.bytes.length, entry.size ?? view.bytes.length) : null;

  return (
    <div
      className="fixed inset-0 z-30 flex items-start justify-center bg-black/45 pt-12"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={shellRef}
        role="dialog"
        aria-label={`Просмотр ${entry.name}`}
        aria-modal="true"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-preview-status={view.status}
        className="flex w-[min(860px,94%)] max-h-[80vh] flex-col overflow-hidden rounded-lg border border-white/12 bg-[#121720] text-[12px] text-slate-200 shadow-2xl outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-2">
          <FileText size={14} className="text-slate-500" />
          <span className="truncate font-medium text-slate-100">{entry.name}</span>
          <span className="shrink-0 text-[11px] text-slate-500" data-preview-size>
            {entry.size === null ? '' : formatBytes(entry.size)}
          </span>
          <button
            type="button"
            aria-label="Закрыть просмотр"
            onClick={onClose}
            className="ml-auto shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/8 px-3 py-1.5 text-[11px] text-slate-400">
          <span className="min-w-0 break-all" data-preview-path>
            {entry.path}
          </span>
          {decoded && (
            <span data-preview-encoding>{`кодировка: ${encodingLabel(decoded)}`}</span>
          )}
          {truncation && <span data-preview-truncated>{truncation}</span>}
          {decoded?.tailCut && <span data-preview-tailcut>обрезок символа в конце снят</span>}
        </div>

        <div className="min-h-0 flex-1 overflow-auto bg-[#0e1219] p-3">
          {view.status === 'loading' && (
            <p className="text-slate-400" data-preview-loading>
              Читаю файл…
            </p>
          )}
          {view.status === 'error' && (
            <p className="text-amber-300" data-preview-error>
              {view.message}
            </p>
          )}
          {view.status === 'ready' && decoded?.binary && (
            <p className="text-amber-300" data-preview-binary>
              Двоичный файл: текст не показываем, {formatBytes(view.bytes.length)} прочитано.
            </p>
          )}
          {view.status === 'ready' && decoded && !decoded.binary && view.bytes.length === 0 && (
            <p className="text-slate-500" data-preview-empty>
              Файл пуст.
            </p>
          )}
          {view.status === 'ready' && decoded && !decoded.binary && view.bytes.length > 0 && (
            <pre
              data-preview-text
              className="whitespace-pre font-mono text-[11px] leading-4 text-slate-200"
            >
              {decoded.text}
            </pre>
          )}
        </div>

        <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500">
          Esc или q — закрыть окно. Перебор файлов, перечитка, выбор кодировки и hex — следующие
          шаги просмотрщика (#253).
        </p>
      </div>
    </div>
  );
}
