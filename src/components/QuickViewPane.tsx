import { useRef } from 'react';
import { FileText, X } from 'lucide-react';
import {
  QUICK_VIEW_EMPTY_BAR,
  QUICK_VIEW_HINT,
  quickViewBar,
  quickViewSizeLabel,
  type FootprintState,
  type QuickViewEntry,
} from '../lib/quickView';
import { QuickViewBody, quickViewSurfaceOf, useQuickViewKeys } from './QuickViewBody';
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

export function QuickViewPane({ side, entry, view, footprint, className, onClose, onDockKey }: QuickViewPaneProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const surface = quickViewSurfaceOf(entry, view, 'dock');
  const handleKeyDown = useQuickViewKeys(bodyRef, onDockKey);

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

      <QuickViewBody entry={entry} surface={surface} footprint={footprint} bodyRef={bodyRef} />

      <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500" data-qv-hint>
        {QUICK_VIEW_HINT}
      </p>
    </section>
  );
}
