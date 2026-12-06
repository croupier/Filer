import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Folder, History, Search, Star, X } from 'lucide-react';
import { historyList, type HistoryListKind, type Visit } from '../lib/navigationHistory';

export interface HistoryDialogProps {
  /// `recent` — «История каталогов» (`Alt+Shift+↓`), `frequent` — «часто
  /// используемые» (`Alt+Shift+↑`). Порядок и фильтр считает библиотека, окно
  /// хранит только запрос и курсор.
  kind: HistoryListKind;
  visits: Visit[];
  /// Каталог активной вкладки: он помечен в списке, иначе окно предлагает
  /// «перейти» туда, где пользователь уже стоит.
  currentPath: string | null;
  onPick: (path: string) => void;
  onSwitch: (kind: HistoryListKind) => void;
  onClose: () => void;
}

const TITLES: Record<HistoryListKind, string> = {
  recent: 'История каталогов',
  frequent: 'Часто используемые каталоги',
};

/// Окно истории каталогов (TC 3.10). Рисуется панелью, а не `App`: журнал
/// посещений живёт в вкладках панели, и наружу пришлось бы отдавать их состояние.
export function HistoryDialog({ kind, visits, currentPath, onPick, onSwitch, onClose }: HistoryDialogProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  const items = useMemo(() => historyList(visits, kind, query), [visits, kind, query]);
  const row = items[cursor];

  // Смена режима или запроса меняет список под курсором: без сброса он остался
  // бы на том же индексе, но уже на другом каталоге.
  useEffect(() => {
    setCursor(0);
  }, [kind, query]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Клавиши принадлежат окну: панель под ним иначе отреагирует на Escape,
    // стрелки и Enter как на список файлов.
    event.stopPropagation();
    if (event.key === 'Escape') {
      onClose();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      // Пустой список: шаг дал бы `% 0` и NaN в состоянии курсора, который
      // снялся бы только следующим сбросом.
      if (items.length === 0) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setCursor((cursor + delta + items.length) % items.length);
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      onSwitch(kind === 'recent' ? 'frequent' : 'recent');
      return;
    }
    if (!row) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onPick(row.path);
    }
  };

  return (
    <div
      className="fixed inset-0 z-30 flex items-start justify-center bg-black/45 pt-16"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={shellRef}
        role="dialog"
        aria-label={TITLES[kind]}
        aria-modal="true"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-cursor-path={row?.path ?? ''}
        className="flex w-[min(620px,92%)] max-h-[70vh] flex-col overflow-hidden rounded-lg border border-white/12 bg-[#121720] text-[12px] text-slate-200 shadow-2xl outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-2">
          {kind === 'recent' ? <History size={14} className="text-slate-500" /> : <Star size={14} className="text-amber-300" />}
          <span className="font-medium text-slate-100">{TITLES[kind]}</span>
          <button
            type="button"
            onClick={() => onSwitch(kind === 'recent' ? 'frequent' : 'recent')}
            className="ml-auto rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:bg-white/6"
          >
            {kind === 'recent' ? 'Часто используемые' : 'История каталогов'}
          </button>
          <button
            type="button"
            aria-label={`Закрыть ${TITLES[kind]}`}
            onClick={onClose}
            className="rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-1.5">
          <Search size={13} className="shrink-0 text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Escape') {
                event.preventDefault();
                // Первая Escape чистит запрос, вторая закрывает окно: поле ищет
                // на каждом нажатии, и сброс фильтра не должен стоить окна.
                if (query) setQuery('');
                else onClose();
                return;
              }
              if (event.key === 'Enter' && row) {
                event.preventDefault();
                onPick(row.path);
              }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                // Из поля поиска стрелки обязаны идти тому же курсору, что и в
                // оболочке, иначе клавиатура упирается в неактивную строку.
                event.preventDefault();
                if (items.length === 0) return;
                const delta = event.key === 'ArrowDown' ? 1 : -1;
                setCursor((cursor + delta + items.length) % items.length);
              }
            }}
            placeholder="Поиск по пути каталога"
            aria-label="Поиск по истории каталогов"
            className="min-w-0 flex-1 rounded border border-white/10 bg-black/25 px-2 py-1 text-[11px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-blue-400/50"
          />
          <span className="shrink-0 text-[11px] text-slate-500" data-history-count>
            {items.length}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {items.length === 0 && (
            <p className="px-3 py-2 text-slate-500">
              {visits.length === 0 ? 'Каталогов в истории нет.' : 'Ничего не найдено по запросу.'}
            </p>
          )}
          {items.map((item, index) => (
            <div
              key={item.path}
              data-history-row={item.path}
              data-cursor={index === cursor ? 'true' : undefined}
              className={`flex items-center gap-2 px-2 py-1 ${index === cursor ? 'bg-white/6' : ''}`}
            >
              <button
                type="button"
                aria-label={`Перейти в ${item.path}`}
                aria-current={item.path === currentPath ? 'true' : undefined}
                onClick={() => onPick(item.path)}
                className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-white/5"
              >
                <Folder size={13} className={`shrink-0 ${item.path === currentPath ? 'text-amber-300' : 'text-slate-500'}`} />
                <span className="truncate">{item.path}</span>
              </button>
              <span className="shrink-0 text-[11px] text-slate-500" data-history-visits={String(item.visits)}>
                {item.visits}
              </span>
            </div>
          ))}
        </div>

        <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500">
          ↑/↓ — выбор · Enter — перейти · Tab — другой список · Esc — закрыть окно. Справа от пути —
          число входов.
        </p>
      </div>
    </div>
  );
}
