import { useEffect, useMemo, useRef } from 'react';
import { FileText, X } from 'lucide-react';
import {
  footprintLabel,
  planQuickView,
  quickViewBar,
  quickViewDockKey,
  quickViewRefusal,
  quickViewScrollTop,
  quickViewSizeLabel,
  QUICK_VIEW_HINT,
  type FootprintState,
  type QuickViewEntry,
  type QuickViewSurface,
} from '../lib/quickView';
import type { PreviewView } from '../lib/preview';
import type { PanelSide } from '../types';

/// Этап 174 (TC 3.2, #331 шаг 1): док быстрого просмотра — содержимое строки под курсором
/// панели-источника в ячейке противоположной панели.
///
/// Этап 187 (TC 3.2, #331 (б)): док принимает фокус по `Tab` и сам отвечает на свои
/// клавиши — выключение, возврат к списку и прокрутку тела. Пока фокус в списке, док
/// остаётся ведомым: стрелки панели листают каталог, и док следует за курсором. Активная
/// панель при этом не меняется — файловые операции по-прежнему относятся к источнику.

/// Плашка имени, когда в списке нечего показывать: имени файла нет, и строка обязана
/// остаться понятной, а не схлопнуться в пустой заголовок.
const QUICK_VIEW_EMPTY_BAR = 'быстрый просмотр — список пуст';

export interface QuickViewPaneProps {
  /// Сторона дока: она же сторона скрытой панели. Нужна разметке и проверкам, чтобы
  /// отличить док слева от дока справа — содержимое у них одинаковое.
  side: PanelSide;
  /// Строка под курсором панели-источника на момент последнего движения курсора. `null` —
  /// список пуст, и док обязан это назвать.
  entry: QuickViewEntry | null;
  /// Тело объекта: то же состояние, что у окна `F3` (`loading`/`error`/`ready` с байтами).
  view: PreviewView;
  /// Занятость каталога под курсором (TC 3.2, #331 (а)). Строка появляется только над
  /// директорией: для файла размер отдаёт строка панели, и второй цифры в доке не нужно.
  footprint: FootprintState;
  /// Ячейка сетки приложения (`layoutClasses().pane`): док стоит в ней, а не в потоке —
  /// иначе скрытая панель освобождает свою колонку, и док уезжает на рельс.
  className?: string;
  onClose: () => void;
  /// Клавиша дока, которую компонент не может исполнить сам: выключение и возврат фокуса
  /// к списку панели-источника (TC 3.2, #331 (б)).
  onDockKey: (action: 'deactivate' | 'return') => void;
}

/// Адрес объекта для `<img>`/`<audio>`/`<video>`: байты дока живут в памяти, а вебвью
/// просит URL. Та же схема, что в окне `F3` — адрес освобождается при смене тела.
function useBodyUrl(surface: QuickViewSurface | null): string | null {
  const bytes = surface !== null && (surface.kind === 'image' || surface.kind === 'media')
    ? surface.bytes
    : null;
  const mime = surface !== null && (surface.kind === 'image' || surface.kind === 'media')
    ? surface.mime
    : '';
  return useMemo(() => {
    if (bytes === null) return null;
    // Копия обязательна: `Blob` держит переданный буфер, а тело дока заменяется на каждом
    // шаге курсора, и освобождение старого адреса задело бы новое.
    return URL.createObjectURL(new Blob([bytes.slice()], { type: mime }));
  }, [bytes, mime]);
}

export function QuickViewPane({ side, entry, view, footprint, className, onClose, onDockKey }: QuickViewPaneProps) {
  const refusal = quickViewRefusal(entry);
  /// Плашка занятого места: `null` для файла, удалённого пути и пока обход не запускался.
  const footprintText = footprintLabel(entry, footprint);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const surface: QuickViewSurface | null = refusal !== null || entry === null
    ? { kind: 'notice', bar: 'быстрый просмотр', text: refusal ?? '' }
    : planQuickView(entry, view);

  const media = surface.kind === 'image' || surface.kind === 'media' ? surface : null;
  const url = useBodyUrl(media);
  /// Плашка усечения: док не догружает по прокрутке, поэтому он обязан назвать то же
  /// усечение, что называет окно, а не показать префикс как весь файл.
  const truncation = surface.kind === 'text' || surface.kind === 'image' || surface.kind === 'media'
    ? surface.notice
    : null;

  useEffect(() => {
    if (url === null) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);

  /// Клавиши дока, пока фокус в нём (TC 3.2, #331 (б)). Прокрутку док исполняет сам,
  /// выключение и возврат фокуса отдаёт вызывающей стороне; прочие клавиши идут дальше,
  /// чтобы не отрывать `Ctrl+F` поиска и акселераторы окна от их владельцев.
  const handleKeyDown = (event: {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    preventDefault: () => void;
    stopPropagation: () => void;
  }) => {
    const action = quickViewDockKey({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
    });
    if (action === 'none') return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'scroll') {
      const body = bodyRef.current;
      if (body === null) return;
      body.scrollTop = quickViewScrollTop(event.key, body.scrollTop, body.scrollHeight, body.clientHeight);
      return;
    }
    onDockKey(action);
  };

  return (
    <section
      data-quick-view-dock={side}
      role="region"
      tabIndex={0}
      aria-label={`Быстрый просмотр, панель ${side === 'left' ? 'левая' : 'правая'}`}
      onKeyDown={handleKeyDown}
      className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-white/8 bg-[#121720] text-[12px] text-slate-200 outline-none focus-visible:border-blue-400/60 focus-visible:ring-2 focus-visible:ring-blue-400/30${className ? ` ${className}` : ''}`}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-2">
        <FileText size={14} className="shrink-0 text-slate-500" />
        <span className="min-w-0 truncate font-medium text-slate-100" data-qv-bar>
          {entry === null ? QUICK_VIEW_EMPTY_BAR : quickViewBar(entry, surface)}
        </span>
        {entry !== null && (
          <span className="shrink-0 text-[11px] text-slate-500" data-qv-size>
            {quickViewSizeLabel(entry.size)}
          </span>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Выключить быстрый просмотр"
          className="ml-auto shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
        >
          <X size={14} />
        </button>
      </div>

      <div ref={bodyRef} data-qv-body className="min-h-0 flex-1 overflow-auto bg-[#0e1219] p-3">
        {surface.kind === 'notice' && (
          <p className="text-amber-300" data-qv-notice>{surface.text}</p>
        )}
        {surface.kind === 'empty' && (
          <p className="text-slate-400" data-qv-empty>{surface.text}</p>
        )}
        {surface.kind === 'text' && (
          <pre
            data-qv-text
            className="whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-slate-200"
          >
            {surface.text}
          </pre>
        )}
        {surface.kind === 'image' && url !== null && (
          <div className="flex justify-center" data-qv-image-wrap>
            <img
              src={url}
              alt={entry?.name ?? 'картинка'}
              data-qv-image
              className="max-w-full rounded-md bg-white/5"
            />
          </div>
        )}
        {surface.kind === 'media' && url !== null && (
          <div data-qv-media>
            {surface.element === 'audio' ? (
              <audio src={url} controls className="w-full" />
            ) : (
              <video src={url} controls className="max-h-[40vh] w-full rounded-md bg-black/40" />
            )}
          </div>
        )}
        {truncation !== null && (
          <p className="mt-2 text-amber-300" data-qv-truncated>{truncation}</p>
        )}
        {/* Занятость каталога (TC 3.2, #331 (а)): отдельная строка, потому что
            размер строки панели у директории пустой, а эти числа считает обход. */}
        {footprintText !== null && (
          <p className="mt-2 text-slate-400" data-qv-footprint>{footprintText}</p>
        )}
      </div>

      <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500" data-qv-hint>
        {QUICK_VIEW_HINT}
      </p>
    </section>
  );
}
