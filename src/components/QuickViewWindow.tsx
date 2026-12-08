import { useRef } from 'react';
import { FileText, X } from 'lucide-react';
import {
  QUICK_VIEW_EMPTY_BAR,
  QUICK_WINDOW_HINT,
  quickViewBar,
  quickViewSizeLabel,
  quickWindowTitle,
  type FootprintState,
  type QuickViewEntry,
} from '../lib/quickView';
import { QuickViewBody, QuickViewSearchBar, quickViewScalePlaques, useQuickViewSurface, type QuickViewOwnerAction } from './QuickViewBody';
import type { PreviewView } from '../lib/preview';
import type { PanelSide } from '../types';

/// Этап 191 (TC 3.2, #331 (в)): отдельное окно быстрого просмотра по `Ctrl+Shift+Q`.
///
/// Донор (`.sandbox/tc-help/quick_view.htm`): «CTRL+SHIFT+Q displays a Separate Quick view
/// window, which is also based on Lister. In the title bar of a Separate Quick view window,
/// an asterisk (*) is displayed after the text "Lister" to differentiate it from normal
/// Lister windows». Форма показа та же, что у дока, — общий слой в `QuickViewBody.tsx`;
/// окно живёт поверх сетки, не перекрывает панели и не перехватывает фокус у списка,
/// поэтому курсор продолжает вести показ.
///
/// Этап 194 (TC 3.2, #331 (б)): клавиши Lister действуют и здесь, потому что у донора
/// поверхность одна и та же — «which is also based on Lister». Зум, страница разбора, шаг
/// по списку и перечитка берутся из того же хука, что у дока; разнятся рамка, заголовок и
/// то, что делает клавиша выключения.
///
/// Этап 195 (TC 3.2, #331 (б), шаг 7): там же живёт и поиск по телу (`Ctrl+F`, `F7`). Для
/// окна он важнее, чем для дока: у донора отдельное окно Quick View — полноценный Lister,
/// а `Esc` внутри строки снимает именно строку, потому что тот же `Esc` вне её закрывает окно.

export interface QuickViewWindowProps {
  /// Сторона-источник: чей курсор показывает окно. Нужна разметке, чтобы проверка отличила
  /// окно, открытое из левой панели, от окна правой.
  side: PanelSide;
  entry: QuickViewEntry | null;
  view: PreviewView;
  footprint: FootprintState;
  onClose: () => void;
  /// Клавиша окна, которую окно не исполняет само (TC 3.2, #331 (б)): `Tab` возвращает фокус
  /// списку панели-источника, `n`/`p` двигают курсор этого списка, `F2` перечитывает тело.
  /// Зум и кодировку окно держит при себе — они видны в плашках строки, как у дока.
  onWindowKey: (action: QuickViewOwnerAction) => void;
}

export function QuickViewWindow({ side, entry, view, footprint, onClose, onWindowKey }: QuickViewWindowProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLElement | null>(null);
  const quickView = useQuickViewSurface(shellRef, bodyRef, entry, view, 'window', onWindowKey);
  const { surface, zoom, mode } = quickView;
  const plaques = quickViewScalePlaques(zoom, mode, surface);

  return (
    <section
      ref={shellRef}
      data-quick-view-window={side}
      role="dialog"
      aria-label={quickWindowTitle()}
      tabIndex={0}
      onKeyDown={quickView.handleKeyDown}
      onWheel={quickView.handleWheel}
      className="fixed bottom-14 right-4 z-40 flex max-h-[60vh] w-[420px] min-w-0 flex-col overflow-hidden rounded-lg border border-white/12 bg-[#121720] text-[12px] text-slate-200 shadow-xl outline-none focus-visible:border-blue-400/60 focus-visible:ring-2 focus-visible:ring-blue-400/30"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-2">
        <FileText size={14} className="shrink-0 text-slate-500" />
        <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-slate-500" data-qw-title>
          {quickWindowTitle()}
        </span>
        <span className="min-w-0 truncate font-medium text-slate-100" data-qv-bar>
          {entry === null ? QUICK_VIEW_EMPTY_BAR : quickViewBar(entry, surface)}
        </span>
        {entry !== null && (
          <span className="shrink-0 text-[11px] text-slate-500" data-qv-size>
            {quickViewSizeLabel(entry.size)}
          </span>
        )}
        {plaques.zoom !== null && (
          <span className="shrink-0 text-[11px] text-sky-300/80" data-qw-zoom>{plaques.zoom}</span>
        )}
        {plaques.mode !== null && (
          <span className="shrink-0 text-[11px] text-sky-300/80" data-qw-mode>{plaques.mode}</span>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрыть отдельное окно быстрого просмотра"
          className="ml-auto shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
        >
          <X size={14} />
        </button>
      </div>

      <QuickViewSearchBar
        owner="window"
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
        owner="window"
        hit={quickView.hit}
        hitRef={quickView.hitRef}
      />

      <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500" data-qw-hint>
        {QUICK_WINDOW_HINT}
      </p>
    </section>
  );
}
