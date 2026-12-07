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
import { QuickViewBody, quickViewSurfaceOf, useQuickViewKeys } from './QuickViewBody';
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

export interface QuickViewWindowProps {
  /// Сторона-источник: чей курсор показывает окно. Нужна разметке, чтобы проверка отличила
  /// окно, открытое из левой панели, от окна правой.
  side: PanelSide;
  entry: QuickViewEntry | null;
  view: PreviewView;
  footprint: FootprintState;
  onClose: () => void;
  /// `Tab` в окне: фокус возвращается к списку панели-источника, режим окна при этом
  /// остаётся — так же, как у дока (TC 3.2, #331 (б)).
  onFocusPanel: () => void;
}

export function QuickViewWindow({ side, entry, view, footprint, onClose, onFocusPanel }: QuickViewWindowProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const surface = quickViewSurfaceOf(entry, view, 'window');
  const handleKeyDown = useQuickViewKeys(bodyRef, (action) => {
    if (action === 'deactivate') onClose();
    else onFocusPanel();
  });

  return (
    <section
      data-quick-view-window={side}
      role="dialog"
      aria-label={quickWindowTitle()}
      tabIndex={0}
      onKeyDown={handleKeyDown}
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
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрыть отдельное окно быстрого просмотра"
          className="ml-auto shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
        >
          <X size={14} />
        </button>
      </div>

      <QuickViewBody entry={entry} surface={surface} footprint={footprint} bodyRef={bodyRef} />

      <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500" data-qw-hint>
        {QUICK_WINDOW_HINT}
      </p>
    </section>
  );
}
