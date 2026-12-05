import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { AlertCircle, ChevronRight, FolderOpen, LoaderCircle, RefreshCw, X } from 'lucide-react';
import {
  collapseNode,
  emptyTree,
  expandNode,
  failNode,
  patchTree,
  receiveLevel,
  refreshNode,
  reloadTree,
  setRoot,
  toggleNode,
  treeRows,
  type DirTreeState,
} from '../lib/dirTree';
import { formatNumber } from '../lib/format';
import { treeChildren } from '../lib/files';
import type { SearchPatch } from '../lib/searchPatch';
import type { LogLevel } from '../types';

interface DirTreeProps {
  /// Каталог, с которого растёт дерево: текущий путь панели для `Ctrl+F8` (шаг 4
  /// отдаёт сюда же путь активной панели для отдельных колонок дерева).
  root: string;
  showHidden: boolean;
  /// Следствие завершённой задачи: те же правки, что у списка находок. Без них в
  /// дереве висит ветка, которой на диске уже нет, и раскрытие даёт отказ.
  patch?: { patch: SearchPatch; token: number };
  /// Выбор узла: панель открывает каталог и выходит из режима дерева — так же
  /// делает донор (`Enter` в дереве каталогов переключает панель).
  onPick: (path: string) => void;
  onClose: () => void;
  onLog: (message: string, level?: LogLevel) => void;
}

/// Дерево каталогов (TC 2.9). Состояние живёт в `dirTree.ts`, здесь только
/// вызовы, фокус и строки: три носителя дерева (панель, одна колонка, две)
/// должны получать ровно один и тот же набор правил.
export function DirTree({ root, showHidden, patch, onPick, onClose, onLog }: DirTreeProps) {
  const [state, setState] = useState<DirTreeState>(emptyTree);
  /// Курсор держится за ключ строки, а не за путь: у симлинка на предка путь
  /// совпадает с путём предка, и по пути курсор возвращался бы наверх, не доходя
  /// до строки петли.
  const [cursorKey, setCursorKey] = useState('');
  const rows = useMemo(() => treeRows(state), [state]);
  const shellRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  /// Состояние читаем из зеркала: ответы обходчика приходят пачками, и каждый
  /// обязан ложиться на самый свежий снимок узлов, а не на тот, что был при заказе.
  const stateRef = useRef(state);
  stateRef.current = state;
  /// Галку скрытых читаем в момент запроса, а не в момент заказа: ответ зависит
  /// от неё, а между заказом и ответом пользователь успевает её переключить.
  const hiddenRef = useRef(showHidden);
  hiddenRef.current = showHidden;
  /// Поколение запросов растёт, когда дерево заказывает новое чтение. Ответ
  /// прежнего поколения отбрасывается: иначе перечитывание после смены галки
  /// молча подставило бы старый список как новый.
  const epochRef = useRef(0);
  /// Режим «Скрытые», под которым дерево читалось. Отличается от `showHidden` —
  /// значит список протух. Флаг «первый проход» здесь не годится: StrictMode
  /// монтирует эффекты дважды, и второй проход заказал бы перечитывание всего дерева.
  const readHiddenRef = useRef<boolean | null>(null);
  const appliedPatchRef = useRef(0);

  const settle = useCallback((next: DirTreeState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const fetchLevel = useCallback(
    (path: string, epoch: number) => {
      void (async () => {
        let message = '';
        try {
          const level = await treeChildren(path, hiddenRef.current);
          if (epochRef.current !== epoch) return;
          // Узла больше нет — корень сменили или правка сняла ветку. Молча мимо.
          if (!stateRef.current.nodes[path]) return;
          settle(receiveLevel(stateRef.current, path, level));
          return;
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        if (epochRef.current !== epoch) return;
        if (!stateRef.current.nodes[path]) return;
        settle(failNode(stateRef.current, path, message));
      })();
    },
    [settle],
  );

  const apply = useCallback(
    (request: { state: DirTreeState; load: string[] }) => {
      settle(request.state);
      // Поколение поднимаем только когда заказали чтение: иначе повторный проход
      // по тому же корню (React.StrictMode монтирует эффект дважды) снял бы
      // ответ первого прохода, и узел повис в `loading`.
      if (request.load.length > 0) epochRef.current += 1;
      const epoch = epochRef.current;
      for (const path of request.load) fetchLevel(path, epoch);
    },
    [fetchLevel, settle],
  );

  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  useEffect(() => {
    apply(setRoot(stateRef.current, root));
    // Галку читаем из зеркала: корневой заказ уходит уже с новым режимом, и
    // перечитывание ниже тогда не нужно.
    readHiddenRef.current = hiddenRef.current;
    setCursorKey('');
  }, [apply, root]);

  useEffect(() => {
    if (readHiddenRef.current === showHidden) return;
    readHiddenRef.current = showHidden;
    apply(reloadTree(stateRef.current));
  }, [apply, showHidden]);

  // Токен правки расходуем только на готовое дерево: заявка на пустом состоянии
  // родила бы корневой узел с пустым путём, а заказанный вызов читал бы каталог «».
  useEffect(() => {
    if (!patch || patch.token === appliedPatchRef.current || !stateRef.current.root) return;
    appliedPatchRef.current = patch.token;
    const before = Object.keys(stateRef.current.nodes).length;
    const request = patchTree(stateRef.current, patch.patch);
    const after = Object.keys(request.state.nodes).length;
    apply(request);
    if (after < before) {
      onLog(`дерево каталогов: правка после задачи — снято узлов: ${formatNumber(before - after)}`, 'info');
    }
  }, [apply, onLog, patch]);

  useEffect(() => {
    const cursor = rows.find((row) => row.key === cursorKey) ?? rows[0];
    if (cursor) rowRefs.current.get(cursor.key)?.scrollIntoView({ block: 'nearest' });
  }, [cursorKey, rows]);

  const cursorRow = rows.find((row) => row.key === cursorKey) ?? rows[0];
  const cursorIndex = cursorRow ? rows.indexOf(cursorRow) : -1;

  const moveCursor = (step: number) => {
    const next = rows[Math.min(rows.length - 1, Math.max(0, cursorIndex + step))];
    if (next) setCursorKey(next.key);
  };

  const parentRowOf = (index: number) => {
    const depth = rows[index]?.depth ?? 0;
    for (let step = index - 1; step >= 0; step -= 1) {
      if ((rows[step]?.depth ?? 0) < depth) return rows[step];
    }
    return undefined;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Оконные горячие клавиши (`Ctrl+F8`, `Ctrl+H`, `Ctrl+D`…) нужны `App` и
    // тогда, когда фокус стоит на дереве: иначе повторный `Ctrl+F8` дерево не
    // закрывает (замер живого GUI на Linux 06.12.2026). Наружу уходит всё, кроме
    // `Ctrl+R` — её дерево перечитывает собой.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() !== 'r') return;
    // Клавиши принадлежат дереву: панель под ним иначе отреагирует на `Enter`,
    // стрелки и `F2` как на список файлов, а `F2` у донора в дереве — перезапись
    // узла, а не переименование.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      apply(reloadTree(stateRef.current));
      return;
    }
    if (!cursorRow) {
      // Дерево ещё читается: стрелки и `Enter` гасим, чтобы не крутить страницу.
      if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(event.key)) {
        event.preventDefault();
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveCursor(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveCursor(-1);
        break;
      case 'ArrowRight': {
        event.preventDefault();
        if (cursorRow.expanded) {
          const child = rows[cursorIndex + 1];
          if (child && child.depth > cursorRow.depth) setCursorKey(child.key);
        } else if (!cursorRow.loop) {
          // Петля — лист: раскрывать общий узел нельзя, иначе свернут предок.
          apply(expandNode(stateRef.current, cursorRow.path));
        }
        break;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        if (cursorRow.expanded) {
          settle(collapseNode(stateRef.current, cursorRow.path));
        } else {
          const parent = parentRowOf(cursorIndex);
          if (parent) setCursorKey(parent.key);
        }
        break;
      }
      case 'Enter':
        event.preventDefault();
        onPick(cursorRow.path);
        break;
      case '+':
      case '=': {
        event.preventDefault();
        if (cursorRow.loop) break;
        apply(expandNode(stateRef.current, cursorRow.path));
        break;
      }
      case '-':
      case '_':
        event.preventDefault();
        if (!cursorRow.loop) settle(collapseNode(stateRef.current, cursorRow.path));
        break;
      case 'F2':
        // `F2` у донора в дереве — «Rescan the current directory».
        event.preventDefault();
        apply(refreshNode(stateRef.current, cursorRow.path));
        break;
      default:
        break;
    }
  };

  const reloadAll = () => {
    apply(reloadTree(stateRef.current));
    shellRef.current?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#11161e]">
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-white/7 bg-[#151a23] px-3 text-[10px] uppercase tracking-[0.08em] text-slate-500">
        <FolderOpen size={12} className="shrink-0 text-sky-300/80" />
        <span className="shrink-0">дерево каталогов</span>
        <span data-tree-root className="truncate normal-case tracking-normal text-slate-400" title={root}>
          {root || 'каталог не открыт'}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            title="Перечитать раскрытые узлы (Ctrl+R)"
            aria-label="Перечитать дерево"
            data-tree-refresh
            onClick={reloadAll}
            className="rounded p-1 text-slate-400 hover:bg-white/8 hover:text-white"
          >
            <RefreshCw size={12} />
          </button>
          <button
            type="button"
            title="Вернуть список файлов (Esc)"
            aria-label="Закрыть дерево"
            data-tree-close
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-white/8 hover:text-white"
          >
            <X size={12} />
          </button>
        </span>
      </div>

      <div
        ref={shellRef}
        data-panel-focus
        data-tree-shell
        tabIndex={0}
        role="tree"
        aria-label={`Дерево каталогов ${root || 'без каталога'}`}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-auto px-1 py-1 outline-none"
      >
        {!root && <div className="px-2 py-2 text-[12px] text-slate-600">каталог не открыт</div>}
        {/* Строка корня появляется сразу и крутится во время чтения, поэтому
            «читается» здесь показать нельзя. Подсказка нужна, когда прочитано
            пустое: без неё дерево выглядит сломанным, а не пустым. */}
        {state.nodes[state.root]?.status === 'ready' && state.nodes[state.root].dirs.length === 0 && (
          <div className="px-2 py-1 text-[11px] text-slate-600">нет подкаталогов</div>
        )}
        {rows.map((row) => {
          const isCursor = row.key === cursorRow?.key;
          // Треугольник есть у любого узла, детей которого ещё не видели: список
          // детей становится известен только после чтения уровня. Петля (симлинк на
          // предка) — лист: узел общий, и раскрытие свернуло бы предка вместе с ним.
          const expandable = !row.loop && (row.status !== 'ready' || row.childCount > 0);
          return (
            <div
              key={row.key}
              ref={(node) => {
                if (node) rowRefs.current.set(row.key, node);
                else rowRefs.current.delete(row.key);
              }}
              role="treeitem"
              aria-level={row.depth + 1}
              aria-selected={isCursor}
              aria-expanded={expandable ? row.expanded : undefined}
              data-tree-row={row.path}
              data-tree-key={row.key}
              data-cursor={isCursor || undefined}
              data-tree-hidden={row.hidden || undefined}
              title={row.error || row.path}
              onClick={() => setCursorKey(row.key)}
              onDoubleClick={() => onPick(row.path)}
              style={{ paddingLeft: 6 + row.depth * 13 }}
              className={`flex h-[26px] cursor-default items-center gap-1.5 rounded pr-2 text-[12px] ${
                isCursor ? 'bg-white/6 text-slate-100' : 'text-slate-300 hover:bg-white/4'
              } ${row.hidden ? 'text-slate-500' : ''}`}
            >
              <button
                type="button"
                tabIndex={-1}
                disabled={!expandable}
                aria-label={row.expanded ? 'свернуть узел' : 'развернуть узел'}
                title={row.expanded ? 'Свернуть' : 'Развернуть'}
                data-tree-toggle={row.path}
                onClick={(event) => {
                  event.stopPropagation();
                  setCursorKey(row.key);
                  apply(toggleNode(stateRef.current, row.path));
                }}
                className={`flex h-4 w-4 shrink-0 items-center justify-center text-slate-400 hover:text-white ${
                  expandable ? '' : 'invisible'
                }`}
              >
                <ChevronRight size={12} className={row.expanded ? 'rotate-90' : ''} />
              </button>
              {row.status === 'loading' ? (
                <LoaderCircle size={13} className="shrink-0 animate-spin text-sky-300/80" />
              ) : (
                <FolderOpen size={13} className={`shrink-0 ${row.hidden ? 'text-slate-600' : 'text-sky-300/70'}`} />
              )}
              <span data-tree-name className="min-w-0 flex-1 truncate">{row.name}</span>
              {row.truncated && (
                <span
                  data-tree-truncated={formatNumber(Math.max(0, row.total - row.childCount))}
                  title="Обходчик отдал не все каталоги уровня — список обрезан потолком"
                  className="shrink-0 rounded bg-amber-500/15 px-1 text-[9px] normal-case text-amber-300"
                >
                  ещё {formatNumber(Math.max(0, row.total - row.childCount))}
                </span>
              )}
              {row.hiddenSkipped > 0 && (
                <span
                  data-tree-hidden-skipped={formatNumber(row.hiddenSkipped)}
                  title="Скрытые каталоги не показаны: включите галку «Скрытые» в панели"
                  className="shrink-0 rounded bg-white/6 px-1 text-[9px] normal-case text-slate-400"
                >
                  сокрыто {formatNumber(row.hiddenSkipped)}
                </span>
              )}
              {row.status === 'error' && (
                <span className="flex min-w-0 items-center gap-1 text-[10px] text-red-300">
                  <AlertCircle size={11} className="shrink-0" />
                  <span className="truncate">{row.error}</span>
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-t border-white/7 bg-[#121720] px-3 text-[10px] text-slate-500">
        <span data-tree-count className="shrink-0 tabular-nums">
          строк: {formatNumber(rows.length)}
        </span>
        <span className="truncate">Enter — открыть · +/- раскрыть · F2 — перечитать узел · Esc — список файлов</span>
      </div>
    </div>
  );
}
