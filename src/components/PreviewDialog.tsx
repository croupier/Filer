import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, FileText, RefreshCw, X } from 'lucide-react';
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
  /// Местоположение в списке файлов панели: донор листает именно его (`n`, `p`,
  /// `Alt+←`/`Alt+→`), и пользователь обязан видеть, сколько шагов ему осталось.
  index: number;
  total: number;
  view: PreviewView;
  onNext: () => void;
  onPrev: () => void;
  onReload: () => void;
  onClose: () => void;
}

function encodingLabel(decoded: PreviewDecoded) {
  const choice = PREVIEW_ENCODING_CHOICES.find((item) => item.id === decoded.encoding);
  return `${choice?.label ?? decoded.encoding}${decoded.auto ? ' · авто' : ''}`;
}

/// Окно внутреннего просмотрщика (TC 3.1, шаги 2–3). Шаг 2 дал контур «файл под
/// курсором → его текст», шаг 3 — перебор файлов списка (`n`, `p`, `Alt+←`/`Alt+→`)
/// и перечитку (`F2`): у донора «you can switch from one file to the next/previous
/// using the keys n (next) and p (previous file). Alternatively you can use
/// Alt+Arrow Left and Alt+Arrow Right» и «Press F2 to refresh the content of a file»
/// (`.sandbox/tc-help/listercontents.htm`).
///
/// Список файлов даёт панель — окно знает только свою позицию в нём. Каталог и
/// удалённые пути из перебора исключены на стороне панели: чтение у них отказывает,
/// и листатель не должен наступать на отказ.
///
/// Menu Encoding, hex и картинки остаются за этой границей (#253), поэтому
/// подсказка внизу обещает перебор, перечитку и закрытие.
///
/// Байты в окно приходят целиком: разделение «слой чтения / окно» осталось с Этапа
/// 146, и здесь оно нужно — декодирование обязано быть перерисовкой, а не новым
/// обращением к диску.
///
/// `Alt+F4` из донорского списка закрытий («Keys: ESC or q or ALT+F4»,
/// `.sandbox/tc-help/lister_menufile.htm`) не перехватываем: на Windows это клавиша
/// самой оболочки окна, и в её перехвате нужды нет — `Esc` и `q` закрывают просмотр.
export function PreviewDialog({
  entry,
  index,
  total,
  view,
  onNext,
  onPrev,
  onReload,
  onClose,
}: PreviewDialogProps) {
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
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
    if (plain && event.key.toLowerCase() === 'q') {
      event.preventDefault();
      onClose();
      return;
    }
    // `F2` внутри окна — перечитка, а не переименование панели: у донора клавиша
    // значит разное в разных окнах, и окно обязано забрать свою.
    if (plain && event.key === 'F2') {
      event.preventDefault();
      onReload();
      return;
    }
    // `Alt+←`/`Alt+→` у панелей — история каталогов, у Lister — соседние файлы.
    if (event.altKey && !event.ctrlKey && !event.metaKey
      && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      if (event.key === 'ArrowRight') onNext();
      else onPrev();
      return;
    }
    if (!plain) return;
    const letter = event.key.toLowerCase();
    // Буквы `n`/`p` панель под окном использует как быстрый поиск; здесь это
    // перебор файлов, и молчание было бы хуже подсказки.
    if (letter === 'n') {
      event.preventDefault();
      onNext();
    } else if (letter === 'p') {
      event.preventDefault();
      onPrev();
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
            aria-label="Прежний файл"
            title="Прежний файл списка (p, Alt+←)"
            onClick={onPrev}
            disabled={total < 2}
            className="ml-auto shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200 disabled:opacity-35"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            aria-label="Следующий файл"
            title="Следующий файл списка (n, Alt+→)"
            onClick={onNext}
            disabled={total < 2}
            className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200 disabled:opacity-35"
          >
            <ChevronRight size={14} />
          </button>
          <button
            type="button"
            aria-label="Перечитать файл"
            title="Перечитать файл (F2)"
            onClick={onReload}
            className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            aria-label="Закрыть просмотр"
            onClick={onClose}
            className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/8 px-3 py-1.5 text-[11px] text-slate-400">
          <span className="min-w-0 break-all" data-preview-path>
            {entry.path}
          </span>
          {total > 1 && (
            <span className="shrink-0" data-preview-position>{`файл ${index + 1} из ${total}`}</span>
          )}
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
          Esc или q — закрыть окно · n и p или Alt+←/→ — соседние файлы списка · F2 — перечитать.
          Выбор кодировки, догрузка при прокрутке, hex и картинки — следующие шаги
          просмотрщика (#253).
        </p>
      </div>
    </div>
  );
}
