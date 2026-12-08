import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject, type WheelEvent as ReactWheelEvent } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import {
  footprintLabel,
  planQuickView,
  quickViewCaps,
  quickViewDockKey,
  quickViewFieldKey,
  quickViewFieldOwns,
  quickViewFontPx,
  quickViewHitStep,
  quickViewHitWraps,
  quickViewHits,
  quickViewModeLabel,
  quickViewRefusal,
  quickViewScrollTop,
  quickViewSearchLabel,
  quickViewWheelZoom,
  quickViewZoomable,
  quickViewZoomOfKey,
  QUICK_VIEW_SEARCH_MAX_HITS,
  type FootprintState,
  type QuickViewEntry,
  type QuickViewHit,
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
///
/// Поиск по телу — тот же слой (TC 3.2, #331 (б), шаг 7): у донора он принадлежит окну
/// Lister, а не панели, поэтому обе поверхности получают одну строку ввода, одну подсветку
/// и один разбор клавиш; различаются только якоря разметки.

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
  /// Кому принадлежит показ: якоря поиска разные у дока и у окна, потому что две открытые
  /// поверхности дают два поля и две подсветки (замер Этапа 191).
  owner: QuickViewOwner;
  /// Выбранное совпадение поиска (TC 3.2, #331 (б), шаг 7): донор показывает найденное
  /// обращённым цветом — «shows the string inverted» (`.sandbox/lister-donor-text.txt:52`).
  hit: QuickViewHit | null;
  hitRef: RefObject<HTMLElement | null>;
}

/// Состояние строки поиска поверхности: поле, счётчик и признаки. Живёт в хуке, потому что
/// клавиши и тело держатся там же, а строка рисует только числа.
export interface QuickViewSearchView {
  open: boolean;
  query: string;
  /// Индекс выбранного совпадения; `-1` — запрос пуст или совпадений нет.
  at: number;
  total: number;
  /// Совпадений больше потолка: число называется нижней границей, а не точным.
  capped: boolean;
  /// Последний шаг перешёл через край списка совпадений; `direction` — его знак, он же
  /// подписывает переход в строке статуса («с начала»/«с конца»).
  wrapped: boolean;
  direction: 1 | -1;
  label: string | null;
}

export const QUICK_VIEW_SEARCH_CLOSED: QuickViewSearchView = {
  open: false,
  query: '',
  at: -1,
  total: 0,
  capped: false,
  wrapped: false,
  direction: 1,
  label: null,
};

/// Якоря разметки поиска: `data-qv-field` стоит на `<input>` обеих поверхностей (по нему
/// разбор клавиш понимает, что цель события — поле), а именованные якоря различают док и окно,
/// иначе `querySelector` нашёл бы чужое поле (замер Этапа 191).
const SEARCH_ANCHORS: Record<QuickViewOwner, Record<string, string>> = {
  dock: {
    bar: 'data-qv-search-bar',
    field: 'data-qv-search',
    status: 'data-qv-search-status',
    next: 'data-qv-search-next',
    prev: 'data-qv-search-prev',
    close: 'data-qv-search-close',
    hit: 'data-qv-hit',
  },
  window: {
    bar: 'data-qw-search-bar',
    field: 'data-qw-search',
    status: 'data-qw-search-status',
    next: 'data-qw-search-next',
    prev: 'data-qw-search-prev',
    close: 'data-qw-search-close',
    hit: 'data-qw-hit',
  },
};

export function QuickViewBody({
  entry, surface, footprint, zoom, bodyRef, owner, hit, hitRef,
}: QuickViewBodyProps) {
  const url = useBodyUrl(surface);
  /// Плашка усечения: ни док, ни окно не догружают по прокрутке, поэтому показ обязан
  /// назвать то же усечение, что называет окно `F3`, а не показать префикс как весь файл.
  const truncation = surface.kind === 'text' || surface.kind === 'image' || surface.kind === 'media'
    ? surface.notice
    : null;
  const footprintText = footprintLabel(entry, footprint);
  const font = surface.kind === 'text' ? quickViewFontPx(zoom) : null;
  /// Подсветка: три среза того же текста вместо пересборки строк — тело показывается ровно
  /// те байты, что разобрал слой, и поиск не имеет права его править.
  const parts = surface.kind === 'text' && hit !== null
    ? [surface.text.slice(0, hit.start), surface.text.slice(hit.start, hit.end), surface.text.slice(hit.end)]
    : null;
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
          {parts === null
            ? surface.text
            : (
              <>
                {parts[0]}
                <mark
                  ref={hitRef}
                  className="bg-sky-400/40 text-white"
                  {...{ [SEARCH_ANCHORS[owner].hit]: true }}
                >
                  {parts[1]}
                </mark>
                {parts[2]}
              </>
            )}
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

/// Строка поиска поверхности (TC 3.2, #331 (б), шаг 7). Стоит над телом и вне прокручиваемого
/// блока: у донора поиск — часть окна Lister, и строка, уехавшая с прокруткой, потеряла бы
/// счётчик ровно там, где он нужен. Рисует и числа, и отказ: «совпадений нет» обязан быть
/// назван, а не показать тело без изменений.
export function QuickViewSearchBar({
  owner, search, fieldRef, onQuery, onStep, onClose,
}: {
  owner: QuickViewOwner;
  search: QuickViewSearchView;
  fieldRef: RefObject<HTMLInputElement | null>;
  onQuery: (value: string) => void;
  onStep: (delta: 1 | -1) => void;
  onClose: () => void;
}) {
  if (!search.open) return null;
  const a = SEARCH_ANCHORS[owner];
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-white/8 bg-[#0e1219] px-3 py-1.5 text-[11px]" {...{ [a.bar]: true }}>
      <Search size={13} className="shrink-0 text-slate-500" />
      <input
        ref={fieldRef}
        data-qv-field
        {...{ [a.field]: true }}
        type="text"
        value={search.query}
        onChange={(event) => onQuery(event.target.value)}
        aria-label={owner === 'dock' ? 'Текст поиска в доке быстрого просмотра' : 'Текст поиска в окне быстрого просмотра'}
        placeholder="Найти в тексте"
        className="min-w-0 flex-1 rounded-md border border-white/10 bg-[#121720] px-2 py-1 text-slate-100 outline-none focus-visible:border-blue-400/60"
      />
      <span className="shrink-0 text-slate-400" {...{ [a.status]: true }}>{search.label}</span>
      <button
        type="button"
        onClick={() => onStep(-1)}
        aria-label="Предыдущее совпадение"
        title="Предыдущее совпадение (Shift+Enter)"
        {...{ [a.prev]: true }}
        className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
      >
        <ChevronUp size={14} />
      </button>
      <button
        type="button"
        onClick={() => onStep(1)}
        aria-label="Следующее совпадение"
        title="Следующее совпадение (Enter)"
        {...{ [a.next]: true }}
        className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
      >
        <ChevronDown size={14} />
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label="Закрыть поиск в быстром просмотре"
        title="Закрыть поиск (Esc) — поверхность остаётся открытой"
        {...{ [a.close]: true }}
        className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
      >
        <X size={14} />
      </button>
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
  /// Поиск по тексту поверхности (TC 3.2, #331 (б), шаг 7): состояние строки, выбранное
  /// совпадение и ссылки на поле с подсветкой.
  search: QuickViewSearchView;
  hit: QuickViewHit | null;
  fieldRef: RefObject<HTMLInputElement | null>;
  hitRef: RefObject<HTMLElement | null>;
  setQuery: (value: string) => void;
  stepSearch: (delta: 1 | -1) => void;
  closeSearch: () => void;
  handleKeyDown: (event: ReactKeyboardEvent) => void;
  handleWheel: (event: ReactWheelEvent) => void;
}

/// Встроенный поиск по тексту поверхности (TC 3.2, #331 (б), шаг 7). Состояние живёт
/// отдельным хуком, потому что его читают три места: разбор клавиш, строка над телом и
/// подсветка внутри тела. У донора ищет именно окно Lister — «you can search for text
/// strings … with CTRL+F, F7 or by the Search menu» (`.sandbox/lister-donor-text.txt:49`),
/// а не панель, курсор которой стоит рядом.
function useQuickViewSearch(
  bodyText: string,
  shellRef: RefObject<HTMLElement | null>,
) {
  const [query, setQueryState] = useState('');
  /// `text` — тело, для которого считаются `at` и `wrapped`: на новом объекте счётчик
  /// начинается заново, а не продолжается от позиции прошлого файла. Сравнение держит
  /// переход через край названным, а не молча возвращает пользователя в начало.
  const [cursor, setCursor] = useState<{ text: string; at: number; wrapped: boolean; direction: 1 | -1 }>({
    text: '',
    at: -1,
    wrapped: false,
    direction: 1,
  });
  const [open, setOpen] = useState(false);
  const fieldRef = useRef<HTMLInputElement | null>(null);
  const hitRef = useRef<HTMLElement | null>(null);
  const hits = useMemo(() => quickViewHits(bodyText, query), [bodyText, query]);
  const total = hits.length;
  /// Совпадений больше потолка: число называется нижней границей, а не точным.
  const capped = total >= QUICK_VIEW_SEARCH_MAX_HITS;
  /// Индекс выбранного совпадения: на новом теле и после пустого ответа счётчик начинается
  /// с первого, а не указывает в пустоту. Отдельной подтяжки к концу списка нет: `cursor.at`
  /// записан тем же телом и тем же запросом, из которых считается `total`, а отрицательный
  /// индекс закрыт условием `fresh` выше — clamp на этом входе был мёртвым условием.
  const fresh = cursor.text !== bodyText || cursor.at < 0;
  const at = !open || total === 0 ? -1 : fresh ? 0 : cursor.at;
  const wrapped = open && !fresh && cursor.wrapped;
  const hit = at === -1 ? null : hits[at];
  const search: QuickViewSearchView = {
    open,
    query,
    at,
    total,
    capped,
    wrapped,
    direction: cursor.direction,
    label: quickViewSearchLabel({ open, query, total, at, capped, wrapped, direction: cursor.direction }),
  };

  /// Фокус поля: `Ctrl+F` обязан привести пользователя туда, где он набирает запрос, иначе
  /// строка поиска открылась бы «рядом» с фокусом, который остался на списке или на теле.
  /// Текст выделяется: повторный ввод заменяет прошлый запрос, как у донорского диалога,
  /// где строка помнит предыдущий поиск.
  useEffect(() => {
    if (!open) return;
    const field = fieldRef.current;
    if (field === null) return;
    field.focus();
    field.setSelectionRange(0, field.value.length);
  }, [open]);

  /// Найденное видно: прокрутка к совпадению идёт после того, как `mark` попал в разметку.
  /// Признак готовности — само совпадение: при закрытой строке `at` равен `-1`, поэтому `hit`
  /// и так `null`, и второй страж был бы мёртвым кодом. В jsdom `scrollIntoView` нет, поэтому
  /// вызов опциональный — в живом браузере он обязателен, и проверка подменяет метод заглушкой.
  useEffect(() => {
    if (hit === null) return;
    hitRef.current?.scrollIntoView?.({ block: 'center' });
  }, [hit, bodyText]);

  const setQuery = useCallback((value: string) => {
    setQueryState(value);
    const next = quickViewHits(bodyText, value);
    setCursor({ text: bodyText, at: next.length === 0 ? -1 : 0, wrapped: false, direction: 1 });
  }, [bodyText]);

  const stepSearch = useCallback((delta: 1 | -1) => {
    const next = quickViewHits(bodyText, query);
    const base = cursor.text === bodyText ? cursor.at : -1;
    const target = quickViewHitStep(next.length, base, delta);
    setCursor({
      text: bodyText,
      at: target === null ? -1 : target,
      wrapped: quickViewHitWraps(next.length, base, delta),
      direction: delta,
    });
  }, [bodyText, query, cursor.text, cursor.at]);

  const openSearch = useCallback(() => {
    setOpen(true);
    const next = quickViewHits(bodyText, query);
    setCursor({ text: bodyText, at: next.length === 0 ? -1 : 0, wrapped: false, direction: 1 });
  }, [bodyText, query]);

  /// Закрытие снимает поле с экрана, поэтому фокус отдаётся оболочке: если активного элемента
  /// не стало вместе со строкой, фокус падает в `<body>`, и следующая клавиша уходит не
  /// поверхности, а документу. Запрос остаётся: подсветка гаснет, а повторный `Ctrl+F`
  /// открывает строку с прошлым набором, выделенным целиком.
  const closeSearch = useCallback(() => {
    setOpen(false);
    setCursor({ text: '', at: -1, wrapped: false, direction: 1 });
    shellRef.current?.focus();
  }, [shellRef]);

  return { search, hit, fieldRef, hitRef, setQuery, stepSearch, openSearch, closeSearch };
}

/// Клавиши и колесо поверхности быстрого просмотра (TC 3.2, #331 (б)). Прокрутку, зум,
/// страницу и поиск поверхность исполняет сама, выключение, возврат фокуса, шаг по списку и
/// перечитку отдаёт владельцу. Прочие клавиши идут дальше: `Ctrl+F` принадлежит поверхности
/// только на текстовом показе и только пока она в фокусе, иначе поиском заведует панель.
export function useQuickViewSurface(
  shellRef: RefObject<HTMLElement | null>,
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
  const bodyText = surface.kind === 'text' ? surface.text : '';
  const find = useQuickViewSearch(bodyText, shellRef);

  /// Масштаб снимается на новом объекте: картинка в 400 % после шага по списку была бы
  /// худшим из возможных «памятных» состояний, а окно `F3` делает ровно то же
  /// (`setZoom(ZOOM_DEFAULT)` на смене тела). Страница разбора при этом остаётся:
  /// пользователь выбрал её для чтения подряд, и сброс на каждом шаге обнулил бы выбор.
  useEffect(() => {
    setZoom(ZOOM_DEFAULT);
  }, [shownPath]);

  const handleKeyDown = (event: ReactKeyboardEvent) => {
    /// Поле ввода имеет приоритет: клавиши, которые поверхность читает как команды (`n`, `p`,
    /// цифры, `q`), внутри поля набор текста, а не действия поверхности. Кроме своих клавиш
    /// поле ничего не отдаёт наверх и не глушит: `Tab` остаётся владельцу фокуса — он уводит
    /// курсор из строки в список панели, и поверхности нечего там возражать.
    if (quickViewFieldOwns(event.target)) {
      const fieldKey = quickViewFieldKey(event);
      if (fieldKey === 'none') return;
      event.preventDefault();
      event.stopPropagation();
      if (fieldKey === 'close') {
        find.closeSearch();
        return;
      }
      if (fieldKey === 'again') {
        find.openSearch();
        return;
      }
      find.stepSearch(fieldKey === 'next' ? 1 : -1);
      return;
    }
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
    // Поиск берётся только там, где он что-то ищет: над отказом, растром и плеером поля нет,
    // и клавиша остаётся владельцу — панельному поиску (TC 3.2, #331 (б), шаг 7).
    if (action === 'search') {
      if (!caps.search) return;
      event.preventDefault();
      event.stopPropagation();
      find.openSearch();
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

  return {
    surface, zoom, mode,
    search: find.search,
    hit: find.hit,
    fieldRef: find.fieldRef,
    hitRef: find.hitRef,
    setQuery: find.setQuery,
    stepSearch: find.stepSearch,
    closeSearch: find.closeSearch,
    handleKeyDown, handleWheel,
  };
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
