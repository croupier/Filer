import { useEffect, useMemo, type RefObject } from 'react';
import {
  footprintLabel,
  planQuickView,
  quickViewRefusal,
  quickViewDockKey,
  quickViewScrollTop,
  type FootprintState,
  type QuickViewEntry,
  type QuickViewOwner,
  type QuickViewSurface,
} from '../lib/quickView';
import type { PreviewView } from '../lib/preview';

/// Общий слой показа быстрого просмотра (TC 3.2, #331 (в)): док в ячейке панели (Этап 174)
/// и отдельное окно по `Ctrl+Shift+Q` описывают один и тот же объект одной и той же
/// разметкой, потому что у донора это один и тот же Lister: «CTRL+SHIFT+Q displays a
/// Separate Quick view window, which is also based on Lister»
/// (`.sandbox/tc-help/quick_view.htm`). Разнятся только рамка, заголовок и то, что делает
/// клавиша выключения.

/// Адрес объекта для `<img>`/`<audio>`/`<video>`: байты живут в памяти, а вебвью просит
/// URL. Та же схема, что в окне `F3` — адрес освобождается при смене тела.
function useBodyUrl(surface: QuickViewSurface): string | null {
  const bytes = surface.kind === 'image' || surface.kind === 'media' ? surface.bytes : null;
  const mime = surface.kind === 'image' || surface.kind === 'media' ? surface.mime : '';
  return useMemo(() => {
    if (bytes === null) return null;
    // Копия обязательна: `Blob` держит переданный буфер, а тело заменяется на каждом
    // шаге курсора, и освобождение старого адреса задело бы новое.
    return URL.createObjectURL(new Blob([bytes.slice()], { type: mime }));
  }, [bytes, mime]);
}

/// Форма показа по строке под курсором: отказ называет поверхность, потому что «нет строки
/// под курсором» док и окно обязаны сказать о себе, а не друг о друге.
export function quickViewSurfaceOf(
  entry: QuickViewEntry | null,
  view: PreviewView,
  owner: QuickViewOwner,
): QuickViewSurface {
  const refusal = quickViewRefusal(entry, owner);
  if (refusal !== null || entry === null) {
    return { kind: 'notice', bar: 'быстрый просмотр', text: refusal ?? '' };
  }
  return planQuickView(entry, view);
}

export interface QuickViewBodyProps {
  entry: QuickViewEntry | null;
  surface: QuickViewSurface;
  /// Занятость каталога под курсором (TC 3.2, #331 (а)): строка появляется только над
  /// директорией, для файла размер отдаёт строка панели.
  footprint: FootprintState;
  /// Ссылка на прокручиваемый блок — её держит владелец, потому что листать тело обязана
  /// клавиатура владельца, а не этот слой (TC 3.2, #331 (б)).
  bodyRef: RefObject<HTMLDivElement | null>;
}

export function QuickViewBody({ entry, surface, footprint, bodyRef }: QuickViewBodyProps) {
  const url = useBodyUrl(surface);
  /// Плашка усечения: ни док, ни окно не догружают по прокрутке, поэтому показ обязан
  /// назвать то же усечение, что называет окно `F3`, а не показать префикс как весь файл.
  const truncation = surface.kind === 'text' || surface.kind === 'image' || surface.kind === 'media'
    ? surface.notice
    : null;
  const footprintText = footprintLabel(entry, footprint);

  useEffect(() => {
    if (url === null) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);

  return (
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
      {/* Занятость каталога: отдельная строка, потому что размер строки панели у
          директории пустой, а эти числа считает обход. */}
      {footprintText !== null && (
        <p className="mt-2 text-slate-400" data-qv-footprint>{footprintText}</p>
      )}
    </div>
  );
}

/// Клавиши поверхности быстрого просмотра, пока фокус в ней (TC 3.2, #331 (б)). Прокрутку
/// поверхность исполняет сама, выключение и возврат фокуса отдаёт владельцу: док выключает
/// режим, окно закрывается. Прочие клавиши идут дальше, чтобы не отрывать `Ctrl+F` поиска
/// и акселераторы окна от их владельцев.
export function useQuickViewKeys(
  bodyRef: RefObject<HTMLDivElement | null>,
  onAction: (action: 'deactivate' | 'return') => void,
): (event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}) => void {
  return (event) => {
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
    onAction(action);
  };
}
