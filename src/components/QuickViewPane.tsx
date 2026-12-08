import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { FileText, X } from 'lucide-react';
import {
  HANDLE_CLASS,
  QUICK_VIEW_EMPTY_BAR,
  QUICK_VIEW_HINT,
  quickViewBar,
  quickViewBasePx,
  quickViewCoord,
  quickViewPxLabel,
  quickViewResizePx,
  quickViewSizeLabel,
  type FootprintState,
  type QuickViewEdge,
  type QuickViewEntry,
} from '../lib/quickView';
import { QuickViewBody, QuickViewSearchBar, quickViewScalePlaques, useQuickViewSurface, type QuickViewOwnerAction } from './QuickViewBody';
import type { PreviewView } from '../lib/preview';
import type { PanelSide } from '../types';

/// Этап 174 (TC 3.2, #331 шаг 1): док быстрого просмотра — содержимое строки под курсором
/// панели-источника в ячейке противоположной панели.
///
/// Этап 187 (TC 3.2, #331 (б)): док принимает фокус по `Tab` и сам отвечает на свои
/// клавиши — выключение, возврат к списку и прокрутку тела. Пока фокус в списке, док
/// остаётся ведомым: стрелки панели листают каталог, и док следует за курсором. Активная
/// панель при этом не меняется — файловые операции по-прежнему относятся к источнику.
///
/// Форма показа и клавиши общие с отдельным окном (TC 3.2, #331 (в)) — они живут в
/// `QuickViewBody.tsx`; здесь рамка, плашка имени и кнопка выключения режима.
///
/// Этап 192 (TC 3.2, #331 (г)): док имеет собственную ширину — ручка на грани, обращённой
/// к списку. Перетаскивание меняет только сеанс: в хранилище число попадает командой
/// «Вид → Сохранить ширину дока», той же схемой, что донорская `Configuration/Save
/// position` (`.sandbox/tc-help/quick_view.htm`).

export interface QuickViewPaneProps {
  /// Сторона дока: она же сторона скрытой панели. Нужна разметке и проверкам, чтобы
  /// отличить док слева от дока справа — содержимое у них одинаковое.
  side: PanelSide;
  /// Грань, за которую тянут ширину дока (TC 3.2, #331 (г)): зависит от ориентации
  /// панелей и от стороны источника, поэтому её знает владелец раскладки, а не док.
  edge: QuickViewEdge;
  /// Действующая ширина дока в пикселях: сохранённая или взятая из перетаскивания. `null` —
  /// ширины нет, док делит дорожку противоположной панели.
  width: number | null;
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
  /// Клавиша дока, которую компонент не может исполнить сам (TC 3.2, #331 (б), (г)):
  /// выключение и возврат фокуса к списку панели-источника, шаг по списку и перечитка тела.
  /// Зум и кодировку док держит при себе — они видны в плашках строки.
  onDockKey: (action: QuickViewOwnerAction) => void;
  /// Живое значение ширины во время перетаскивания (TC 3.2, #331 (г)). Ведётся к владельцу
  /// раскладки, потому что сетку задаёт `<main>`, а не док. На хранилище это не влияет:
  /// ширина сохраняется отдельной командой меню — донорская `Configuration/Save position`.
  onWidth: (px: number) => void;
}

export function QuickViewPane({
  side, edge, width, entry, view, footprint, className, onClose, onDockKey, onWidth,
}: QuickViewPaneProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLElement | null>(null);
  const quickView = useQuickViewSurface(shellRef, bodyRef, entry, view, 'dock', onDockKey);
  const { surface, zoom, mode } = quickView;
  const plaques = quickViewScalePlaques(zoom, mode, surface);
  /// Перетаскивание: стартовая ширина и стартовая координата мыши берутся на `mousedown`,
  /// дальше каждое движение отдаёт владельцу новое число. Состояние локальное, а не пропс:
  /// `width` во время движения меняется, и отсчитывать дельту от него значило бы
  /// накапливать смещение на каждом такте.
  const [drag, setDrag] = useState<{ startPx: number; startCoord: number } | null>(null);

  useEffect(() => {
    if (drag === null) return;
    // `globalThis`: имя `MouseEvent` в этом модуле занято реактивным событием, а
    // слушатель окна получает нативное.
    const onMove = (event: globalThis.MouseEvent) => {
      onWidth(quickViewResizePx(edge, drag.startPx, drag.startCoord, quickViewCoord(edge, event)));
    };
    const onUp = () => setDrag(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [drag, edge, onWidth]);

  const startDrag = (event: ReactMouseEvent) => {
    // Без preventDefault текст дока выделяется движением мыши, и выделение утаскивается
    // за пределы границы.
    event.preventDefault();
    event.stopPropagation();
    const rect = shellRef.current?.getBoundingClientRect();
    const measured = rect === undefined
      ? 0
      : (edge === 'left' || edge === 'right' ? rect.width : rect.height);
    setDrag({
      startPx: quickViewBasePx(width, measured),
      startCoord: quickViewCoord(edge, event),
    });
  };

  return (
    <section
      ref={shellRef}
      data-quick-view-dock={side}
      data-qv-width={width === null ? 'panel' : String(width)}
      role="region"
      tabIndex={0}
      aria-label={`Быстрый просмотр, панель ${side === 'left' ? 'левая' : 'правая'}`}
      onKeyDown={quickView.handleKeyDown}
      onWheel={quickView.handleWheel}
      className={`relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-white/8 bg-[#121720] text-[12px] text-slate-200 outline-none focus-visible:border-blue-400/60 focus-visible:ring-2 focus-visible:ring-blue-400/30${className ? ` ${className}` : ''}`}
    >
      <span
        role="separator"
        aria-orientation={edge === 'top' || edge === 'bottom' ? 'horizontal' : 'vertical'}
        aria-label={`Ширина дока быстрого просмотра: ${quickViewPxLabel(width)}`}
        title="Потяните, чтобы задать ширину дока. «Вид → Сохранить ширину дока» закрепляет её между запусками."
        data-qv-resize={edge}
        onMouseDown={startDrag}
        className={`absolute z-10 bg-transparent hover:bg-sky-400/40 ${HANDLE_CLASS[edge]}`}
      />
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
        {plaques.zoom !== null && (
          <span className="shrink-0 text-[11px] text-sky-300/80" data-qv-zoom>{plaques.zoom}</span>
        )}
        {plaques.mode !== null && (
          <span className="shrink-0 text-[11px] text-sky-300/80" data-qv-mode>{plaques.mode}</span>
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

      <QuickViewSearchBar
        owner="dock"
        search={quickView.search}
        fieldRef={quickView.fieldRef}
        onQuery={quickView.setQuery}
        onStep={quickView.stepSearch}
        onClose={quickView.closeSearch}
      />

      <QuickViewBody
        entry={entry}
        surface={surface}
        footprint={footprint}
        zoom={zoom}
        bodyRef={bodyRef}
        owner="dock"
        hit={quickView.hit}
        hitRef={quickView.hitRef}
      />

      <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500" data-qv-hint>
        {QUICK_VIEW_HINT}
      </p>
    </section>
  );
}
