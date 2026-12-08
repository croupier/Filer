import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject, type WheelEvent as ReactWheelEvent } from 'react';
import {
  footprintLabel,
  planQuickView,
  quickViewCaps,
  quickViewDockKey,
  quickViewFontPx,
  quickViewModeLabel,
  quickViewRefusal,
  quickViewScrollTop,
  quickViewWheelZoom,
  quickViewZoomable,
  quickViewZoomOfKey,
  type FootprintState,
  type QuickViewEntry,
  type QuickViewOwner,
  type QuickViewSurface,
} from '../lib/quickView';
import { formatZoomLabel, ZOOM_DEFAULT, zoomedSize } from '../lib/imagePreview';
import { previewModeOfDigit, type PreviewMode, type PreviewView } from '../lib/preview';

/// Общий слой показа быстрого просмотра (TC 3.2, #331 (в)): док в ячейке панели (Этап 174)
/// и отдельное окно по `Ctrl+Shift+Q` описывают один и тот же объект одной и той же
/// разметкой, потому что у донора это один и тот же Lister: «CTRL+SHIFT+Q displays a
/// Separate Quick view window, which is also based on Lister»
/// (`.sandbox/tc-help/quick_view.htm`). Разнятся только рамка, заголовок и то, что делает
/// клавиша выключения.
///
/// Масштаб и страница разбора живут здесь же (TC 3.2, #331 (б)): у донора обе поверхности —
/// окна Lister, а у Lister и кегль, и кодировка меняются с клавиатуры в самом окне.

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
  mode: PreviewMode = 'auto',
): QuickViewSurface {
  const refusal = quickViewRefusal(entry, owner);
  if (refusal === null && entry !== null) {
    return planQuickView(entry, view, mode);
  }
  return { kind: 'notice', bar: 'быстрый просмотр', text: refusal ?? '' };
}

export interface QuickViewBodyProps {
  entry: QuickViewEntry | null;
  surface: QuickViewSurface;
  /// Занятость каталога под курсором (TC 3.2, #331 (а)): строка появляется только над
  /// директорией, для файла размер отдаёт строка панели.
  footprint: FootprintState;
  /// Процент масштаба тела (TC 3.2, #331 (б)): текст множит кегль, растр — размер
  /// картинки в пикселях. `ZOOM_DEFAULT` — показ без множителя.
  zoom: number;
  /// Ссылка на прокручиваемый блок — её держит владелец, потому что листать тело обязана
  /// клавиатура владельца, а не этот слой (TC 3.2, #331 (б)).
  bodyRef: RefObject<HTMLDivElement | null>;
}

export function QuickViewBody({ entry, surface, footprint, zoom, bodyRef }: QuickViewBodyProps) {
  const url = useBodyUrl(surface);
  /// Плашка усечения: ни док, ни окно не догружают по прокрутке, поэтому показ обязан
  /// назвать то же усечение, что называет окно `F3`, а не показать префикс как весь файл.
  const truncation = surface.kind === 'text' || surface.kind === 'image' || surface.kind === 'media'
    ? surface.notice
    : null;
  const footprintText = footprintLabel(entry, footprint);
  const font = surface.kind === 'text' ? quickViewFontPx(zoom) : null;
  /// Натуральный размер картинки: без него нечего умножать на процент, и до первой
  /// загрузки масштаб виден только в плашке. Снимается на каждом новом адресе, иначе
  /// вторая картинка рисовалась бы размером первой.
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    if (url === null) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);

  useEffect(() => {
    setNatural(null);
  }, [url]);

  return (
    <div ref={bodyRef} data-qv-body className="min-h-0 flex-1 overflow-auto bg-[#0e1219] p-3">
      {surface.kind === 'notice' && (
        <p className="text-amber-300" data-qv-notice>{surface.text}</p>
      )}
      {surface.kind === 'empty' && (
        <p className="text-slate-400" data-qv-empty>{surface.text}</p>
      )}
      {surface.kind === 'text' && font !== null && (
        <pre
          data-qv-text
          style={{ fontSize: `${font.fontPx}px`, lineHeight: `${font.linePx}px` }}
          className="whitespace-pre-wrap break-words font-mono text-slate-200"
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
            onLoad={(event) => {
              const node = event.currentTarget;
              setNatural({ width: node.naturalWidth, height: node.naturalHeight });
            }}
            style={natural !== null ? zoomedSize(natural, zoom) : { maxWidth: '100%' }}
            className="rounded-md bg-white/5"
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

/// Что поверхность просит у владельца: выключение и возврат фокуса исполняет владелец,
/// шаг по списку и перечитка — тоже он (док и окно держат только показ, а список и чтение
/// живут в панели и в хуке тела).
export type QuickViewOwnerAction = 'deactivate' | 'return' | 'next' | 'prev' | 'reload';

export interface QuickViewSurfaceState {
  /// Форма показа по выбранной странице: её считает сам хук, потому что страница живёт
  /// здесь же, а без неё разбор клавиш не знает, что поверхность принимает.
  surface: QuickViewSurface;
  zoom: number;
  mode: PreviewMode;
  handleKeyDown: (event: ReactKeyboardEvent) => void;
  handleWheel: (event: ReactWheelEvent) => void;
}

/// Клавиши и колесо поверхности быстрого просмотра (TC 3.2, #331 (б)). Прокрутку, зум и
/// страницу поверхность исполняет сама, выключение, возврат фокуса, шаг по списку и
/// перечитку отдаёт владельцу. Прочие клавиши идут дальше, чтобы не отрывать `Ctrl+F`
/// поиска и акселераторы окна от их владельцев.
export function useQuickViewSurface(
  bodyRef: RefObject<HTMLDivElement | null>,
  entry: QuickViewEntry | null,
  view: PreviewView,
  owner: QuickViewOwner,
  onAction: (action: QuickViewOwnerAction) => void,
): QuickViewSurfaceState {
  const [zoom, setZoom] = useState(ZOOM_DEFAULT);
  const [mode, setMode] = useState<PreviewMode>('auto');
  const surface = useMemo(
    () => quickViewSurfaceOf(entry, view, owner, mode),
    [entry, view, owner, mode],
  );
  const caps = quickViewCaps(view, surface);
  const shownPath = entry?.path ?? null;

  /// Масштаб снимается на новом объекте: картинка в 400 % после шага по списку была бы
  /// худшим из возможных «памятных» состояний, а окно `F3` делает ровно то же
  /// (`setZoom(ZOOM_DEFAULT)` на смене тела). Страница разбора при этом остаётся:
  /// пользователь выбрал её для чтения подряд, и сброс на каждом шаге обнулил бы выбор.
  useEffect(() => {
    setZoom(ZOOM_DEFAULT);
  }, [shownPath]);

  const handleKeyDown = (event: ReactKeyboardEvent) => {
    const action = quickViewDockKey(event);
    if (action === 'none') return;
    if (action === 'zoom-in' || action === 'zoom-out' || action === 'zoom-reset') {
      if (!caps.zoom) return;
      const next = quickViewZoomOfKey(zoom, action);
      if (next === null) return;
      event.preventDefault();
      event.stopPropagation();
      setZoom(next);
      return;
    }
    if (action === 'encoding') {
      if (!caps.mode) return;
      const picked = previewModeOfDigit(event.key);
      if (picked === null) return;
      event.preventDefault();
      event.stopPropagation();
      setMode(picked);
      return;
    }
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

  /// Колесо с `Ctrl` — второй донорский вход зума («… or Ctrl+mouse wheel»). Без признака
  /// колесо остаётся прокруткой тела: `preventDefault` на каждом событии лишил бы док
  /// единственного мышиного способа листать текст.
  const handleWheel = (event: ReactWheelEvent) => {
    if (!caps.zoom) return;
    const delta = quickViewWheelZoom(event);
    if (delta === null) return;
    const next = quickViewZoomOfKey(zoom, delta > 0 ? 'zoom-in' : 'zoom-out');
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    setZoom(next);
  };

  return { surface, zoom, mode, handleKeyDown, handleWheel };
}

/// Плашки изменённого состояния в строке над содержимым (TC 3.2, #331 (б)): масштаб виден,
/// когда он не штатный, страница — когда её выбрал пользователь и когда она на этом показе
/// вообще что-то меняет. Штатные значения молчат, иначе строка дока превратилась бы в
/// описание настроек, а плашка кодировки над картинкой обещала бы то, чего клавиши не делают.
export function quickViewScalePlaques(zoom: number, mode: PreviewMode, surface: QuickViewSurface): {
  zoom: string | null;
  mode: string | null;
} {
  const modeLabel = quickViewModeLabel(mode);
  // Плашка нужна там, где выбор меняет показанные байты: только текст декодируется заново.
  // Отказ «двоичное тело» цифрой действительно снимается, но тогда форма уже `text`, а
  // каталог, удалённый файл и «не прочитать» страницей не становятся телом — плашка над
  // ними обещала бы действие, которого клавиши не делают (мутант b07, замер 08.12.2026).
  const takesMode = surface.kind === 'text';
  return {
    zoom: zoom !== ZOOM_DEFAULT && quickViewZoomable(surface) ? `масштаб ${formatZoomLabel(zoom)}` : null,
    mode: modeLabel !== null && takesMode ? `кодировка ${modeLabel}` : null,
  };
}
