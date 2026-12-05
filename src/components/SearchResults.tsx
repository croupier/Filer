import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  AlertCircle,
  File,
  FileArchive,
  FileCode2,
  FileText,
  Film,
  Folder,
  Image as ImageIcon,
  LoaderCircle,
  Music2,
  Search,
  X,
} from 'lucide-react';
import type { SearchHit, SearchRequest } from '../lib/files';
import {
  CONTENT_LINE_HEIGHT,
  contentLinesHeight,
  type ContentIndex,
} from '../lib/contentRows';
import { formatBytes, formatDateTime, formatNumber } from '../lib/format';
import {
  clearSearchSelection,
  edgeSearchRow,
  pickSearchRow,
  selectAllSearchRows,
  toggleSearchRow,
  type SearchSelection,
} from '../lib/searchSelect';

/// Строка результата: имя остаётся главным, путь уходит в заголовок группы.
/// Порядок групп — по мере обхода (сначала текущий каталог, затем уровни
/// вложенности), поэтому префиксы читаются как оглавление найденного.
interface SearchGroup {
  /// Точка обхода этой ветки: у запроса их может быть несколько, и одинаковые
  /// `parent` из разных корней — разные группы.
  root: string;
  parent: string;
  depth: number;
  hits: SearchHit[];
}

export interface SearchState {
  requestId: string;
  /// Первый корень запроса: по нему выбирают разделитель и заголовок списка.
  root: string;
  query: string;
  hits: SearchHit[];
  scanned: number;
  found: number;
  running: boolean;
  note: string | null;
  /// Строки пришли не с диска, а из файла списка (TC 2.4 `LOADLIST`): заголовок
  /// обязан сказать, откуда список, иначе его принимают за результат обхода.
  /// `null` — результат обхода, `''` — список ещё только ждут.
  listFile: string | null;
  /// Условия, которыми список получен (TC 2.5): по ним рисуются чипы фильтра и
  /// повторно открывается диалог. У загруженного списка их нет.
  request?: SearchRequest;
  /// После задачи список правился (BACKLOG #223): строки сняты или переименованы,
  /// и под корнями могли появиться объекты, которых в обходе нет.
  stale?: boolean;
  /// TC 2.6: список получен по содержимому файлов. Строки `hits` — файлы, а
  /// совпавшие строки текста лежат здесь; без них строка выглядела бы находкой
  /// по имени.
  content?: ContentIndex;
}

interface SearchResultsProps {
  state: SearchState;
  /// Выделение живёт в панели: оттуда уходит в зеркало операций `App`, поэтому
  /// список результатов только меняет его по клику и клавишам (TC 2.4).
  selection: SearchSelection;
  onSelectionChange: (next: SearchSelection) => void;
  onCancel: () => void;
  onClose: () => void;
  /// Повторить обход с теми же условиями (BACKLOG #223): кнопка у плашки
  /// устаревшего списка. Есть только у списка, полученного из обхода.
  onRestart?: () => void;
  onOpen: (hit: SearchHit) => void;
  /// Внутренний drag строки: панель собирает из него тот же контракт, что и для
  /// строк каталога, поэтому приёмник работает без отдельного кода (TC 2.4).
  onDragHit: (event: DragEvent<HTMLDivElement>, hit: SearchHit) => void;
  /// Сколько строк было до фильтра строки запроса: без этой цифры «поиск в
  /// результатах» читается как «найдено меньше» (TC 2.4).
  unfilteredCount: number;
  onSaveList: (path: string) => void;
  onLoadList: (path: string) => void;
  /// Каталог, который панель подставляет в поле пути при сохранении.
  defaultListName: string;
  /// Подписи применённых ограничений (TC 2.5): пустой массив — фильтр не задан.
  filterChips: string[];
  /// Открыть диалог условий с текущими значениями: без панели модалка живёт в `App`.
  onEditFilter?: () => void;
}

type ResultRow =
  | { kind: 'group'; key: string; group: SearchGroup }
  | { kind: 'hit'; key: string; hit: SearchHit };

const HIT_ROW_HEIGHT = 28;
const GROUP_ROW_HEIGHT = 26;
const OVERSCAN = 8;

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'heic']);
const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'rs', 'py', 'go', 'php', 'sh', 'json', 'yaml', 'yml', 'toml', 'css']);
const ARCHIVE_EXTENSIONS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz']);
const DOCUMENT_EXTENSIONS = new Set(['doc', 'docx', 'pdf', 'txt', 'md', 'odt', 'rtf', 'xlsx', 'xls']);
const MEDIA_EXTENSIONS = new Set(['mp3', 'wav', 'flac', 'ogg', 'm4a']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'mkv', 'avi', 'webm']);

function HitGlyph({ hit }: { hit: SearchHit }) {
  const extension = hit.name.includes('.') ? hit.name.split('.').pop()?.toLowerCase() ?? '' : '';
  if (hit.isDir) return <Folder size={16} className="shrink-0 text-sky-300/80" />;
  if (IMAGE_EXTENSIONS.has(extension)) return <ImageIcon size={16} className="shrink-0 text-violet-300/80" />;
  if (CODE_EXTENSIONS.has(extension)) return <FileCode2 size={16} className="shrink-0 text-emerald-300/80" />;
  if (ARCHIVE_EXTENSIONS.has(extension)) return <FileArchive size={16} className="shrink-0 text-amber-300/80" />;
  if (DOCUMENT_EXTENSIONS.has(extension)) return <FileText size={16} className="shrink-0 text-blue-300/80" />;
  if (MEDIA_EXTENSIONS.has(extension)) return <Music2 size={16} className="shrink-0 text-pink-300/80" />;
  if (VIDEO_EXTENSIONS.has(extension)) return <Film size={16} className="shrink-0 text-orange-300/80" />;
  return <File size={16} className="shrink-0 text-slate-400" />;
}

/// Группировка по родительскому префиксу. `hits` уже идут в порядке обхода,
/// поэтому группа — это непрерывный отрезок списка, а не пересортировка:
/// перемешивать уровни нельзя, иначе «сначала текущая папка» теряется.
function groupHits(hits: SearchHit[]): SearchGroup[] {
  const groups: SearchGroup[] = [];
  let current: SearchGroup | null = null;
  for (const hit of hits) {
    // `root` в паре с `parent`: при нескольких корнях обхода префикс `src`
    // встречается в каждом, и одна группа на них троих показывала бы файлы
    // чужой папки.
    if (!current || current.parent !== hit.parent || current.root !== hit.root) {
      current = { root: hit.root, parent: hit.parent, depth: hit.depth, hits: [] };
      groups.push(current);
    }
    current.hits.push(hit);
  }
  return groups;
}

/// Каталог группы целиком: `parent` из обхода относительный, а из загруженного
/// списка (TC 2.4) — уже абсолютный, и второй разделитель к нему не ставится.
function groupDirectory(group: SearchGroup): string {
  const separator = group.root.includes('\\') ? '\\' : '/';
  if (!group.parent) return group.root;
  if (group.parent.startsWith('/') || group.parent.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(group.parent)) {
    return group.parent;
  }
  return `${group.root}${separator}${group.parent}`;
}

/// Подпись группы: точка обхода показывается своим именем только когда корней
/// несколько, иначе список пестрит одинаковыми префиксами.
function groupLabel(group: SearchGroup, multiRoot: boolean): string {
  if (!group.parent) {
    if (!multiRoot) return '.';
    const separator = group.root.includes('\\') ? '\\' : '/';
    const parts = group.root.split(/[\\/]+/).filter((part) => part.length > 0);
    return `${parts.at(-1) ?? group.root}${separator}`;
  }
  if (group.parent.startsWith('/') || group.parent.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(group.parent)) {
    return group.parent;
  }
  const separator = group.root.includes('\\') ? '\\' : '/';
  return `${separator}${group.parent}`;
}

export function SearchResults({
  state,
  selection,
  onSelectionChange,
  onCancel,
  onClose,
  onRestart,
  onOpen,
  onDragHit,
  unfilteredCount,
  onSaveList,
  onLoadList,
  defaultListName,
  filterChips,
  onEditFilter,
}: SearchResultsProps) {
  const [cursor, setCursor] = useState(0);
  // Поле пути для `SAVELIST`/`LOADLIST` открывается по кнопке и живёт локально:
  // список — не файловая операция, тащить его в общий диалог `App` незачем.
  const [listMode, setListMode] = useState<'none' | 'save' | 'load'>('none');
  const [listPath, setListPath] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(300);
  const listRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  // Сколько корней реально представлено в списке — а не сколько запросила
  // панель: строки загруженного списка (TC 2.4) приходят из разных каталогов,
  // и подпись группы обязана это показывать.
  const multiRoot = useMemo(() => new Set(state.hits.map((item) => item.root)).size > 1, [state.hits]);
  const groups = useMemo(() => groupHits(state.hits), [state.hits]);
  const rows = useMemo<ResultRow[]>(() => {
    const list: ResultRow[] = [];
    for (const group of groups) {
      // Ключ группы — пара (корень, префикс): иначе два одинаковых `src` из
      // разных точек поиска получили бы один и тот же ключ в списке.
      list.push({ kind: 'group', key: `g:${group.root}\u0000${group.parent}`, group });
      for (const hit of group.hits) list.push({ kind: 'hit', key: hit.path, hit });
    }
    return list;
  }, [groups]);
  /// Порядок находок без заголовков групп: по нему считаются диапазоны `Shift` и
  /// `Ctrl`+`A`, поэтому виртуализация списка не влияет на выделение.
  const order = useMemo(
    () => rows.flatMap((row) => (row.kind === 'hit' ? [row.hit.path] : [])),
    [rows],
  );
  const chosen = useMemo(() => new Set(selection.paths), [selection.paths]);
  /// Список по содержимому (TC 2.6): строка файла несёт ещё и его совпавшие
  /// строки, поэтому высота разная — и виртуализация обязана считать окно по ней.
  const content = state.content ?? null;
  const rowHeight = useCallback(
    (row: ResultRow): number =>
      row.kind === 'group'
        ? GROUP_ROW_HEIGHT
        : HIT_ROW_HEIGHT + (content ? contentLinesHeight(content.lines[row.hit.path]) : 0),
    [content],
  );
  const { offsets, totalHeight } = useMemo(() => {
    const values: number[] = [];
    let top = 0;
    for (const row of rows) {
      values.push(top);
      top += rowHeight(row);
    }
    return { offsets: values, totalHeight: top };
  }, [rows, rowHeight]);
  const firstVisible = Math.max(0, binaryRow(scrollTop, offsets) - OVERSCAN);
  let lastVisible = firstVisible;
  const windowBottom = scrollTop + viewportHeight;
  while (lastVisible < rows.length && (offsets[lastVisible] ?? 0) < windowBottom) lastVisible += 1;
  const visibleRows = rows.slice(firstVisible, Math.min(rows.length, lastVisible + OVERSCAN));
  const hitCursor = Math.min(cursor, Math.max(rows.length - 1, 0));

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.focus();
    const update = () => setViewportHeight(list.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setCursor((current) => Math.min(current, Math.max(rows.length - 1, 0)));
  }, [rows.length]);

  useEffect(() => {
    const row = rows[hitCursor];
    if (!row) return;
    const top = offsets[hitCursor] ?? 0;
    const height = rowHeight(row);
    const list = listRef.current;
    if (!list) return;
    if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 4);
    else if (top + height > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + height - list.clientHeight + 4;
    }
  }, [hitCursor, offsets, rows, rowHeight]);

  /// Строка-находка под курсором: заголовок группы курсором быть не может.
  const hitRow = (index: number): SearchHit | null => {
    const row = rows[index];
    return row && row.kind === 'hit' ? row.hit : null;
  };

  // Курсор не должен оставаться на заголовке группы: первая строка списка —
  // именно он, и без нормализации `Insert` и `Enter` срабатывали бы вхолостую.
  useEffect(() => {
    if (rows.length === 0 || rows[hitCursor]?.kind === 'hit') return;
    for (let index = hitCursor + 1; index < rows.length; index += 1) {
      if (rows[index]?.kind === 'hit') {
        setCursor(index);
        return;
      }
    }
    for (let index = hitCursor - 1; index >= 0; index -= 1) {
      if (rows[index]?.kind === 'hit') {
        setCursor(index);
        return;
      }
    }
  }, [hitCursor, rows]);
  const rowIndexOf = (path: string): number => rows.findIndex((row) => row.kind === 'hit' && row.hit.path === path);

  useEffect(() => {
    // Выделение мог сузить или расширить внешний код (контекстное меню, `Ctrl`+`A`
    // тулбара): курсор переезжает на последнюю выделенную строку, иначе стрелки
    // продолжают счёт от невидимой позиции.
    const last = selection.paths[selection.paths.length - 1];
    if (!last) return;
    const index = rowIndexOf(last);
    if (index >= 0) setCursor((current) => (hitRow(current)?.path === last ? current : index));
  }, [rows, selection.paths]);

  /// Шаг стрелкой: перепрыгивает заголовки групп в обе стороны.
  const stepFrom = (index: number, step: number): number => {
    let next = index + step;
    while (next >= 0 && next < rows.length && rows[next]?.kind === 'group') next += step;
    return next;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    const modifiers = { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey };
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = stepFrom(hitCursor, event.key === 'ArrowDown' ? 1 : -1);
      if (next < 0 || next >= rows.length) return;
      setCursor(next);
      const path = hitRow(next)?.path;
      // `Shift`+стрелка расширяет выделение до новой строки — иначе клавиша
      // двигает курсор молча, и набор выделения без мыши невозможен.
      if (event.shiftKey && path) onSelectionChange(pickSearchRow(order, selection, path, modifiers));
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      const path = edgeSearchRow(order, event.key === 'End');
      if (!path) return;
      event.preventDefault();
      const index = rowIndexOf(path);
      if (index < 0) return;
      setCursor(index);
      onSelectionChange(
        event.shiftKey
          ? pickSearchRow(order, selection, path, { ctrl: false, shift: true })
          : pickSearchRow(order, selection, path, { ctrl: false, shift: false }),
      );
      return;
    }
    // `Ctrl+Shift+A` отдаётся окну списка вкладок: выдача не должна ещё и
    // выделять все находки.
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      onSelectionChange(selectAllSearchRows(order, hitRow(hitCursor)?.path ?? null));
      return;
    }
    if (event.key === 'Insert') {
      // TC: `Insert` переключает строку и переставляет курсор на следующую — так
      // выбираются объекты через один пробел клавиш.
      event.preventDefault();
      const path = hitRow(hitCursor)?.path;
      if (!path) return;
      onSelectionChange(toggleSearchRow(order, selection, path));
      const next = stepFrom(hitCursor, 1);
      if (next >= 0 && next < rows.length) setCursor(next);
      return;
    }
    if (event.key === 'Enter') {
      const hit = hitRow(hitCursor);
      if (!hit) return;
      event.preventDefault();
      onOpen(hit);
    }
  };

  const submitListPath = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const path = listPath.trim();
    if (!path) return;
    if (listMode === 'save') onSaveList(path);
    else if (listMode === 'load') onLoadList(path);
  };

  const fromList = state.listFile !== null;
  // Пустая маска в диалоге означает «любые имена», а не «пользователь забыл ввести»:
  // поиск по размеру или атрибутам запускают именно так.
  const maskLabel = state.query ? `«${state.query}»` : 'любые имена';
  // В режиме содержимого образец чтения и маска имён — разные строки. Подпись с
  // маской обещала бы найти «*.log» внутри файла, а без образца пользователь не
  // видит, чем именно список порождён.
  const contentPattern = state.request?.content?.pattern ?? '';
  const heading = state.listFile === ''
    ? 'Список ждёт файл с путями'
    : state.listFile
      ? `Список из ${state.listFile}`
      : content
        ? `Содержимое файлов в ${state.root} · образец «${contentPattern}»${state.query ? ` · имена ${state.query}` : ''}`
        : `Рекурсивно в ${state.root} · ${maskLabel}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#11161e]">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-white/7 bg-[#151a23] px-3 text-[11px] text-slate-400">
        <Search size={12} className="shrink-0 text-blue-300/80" />
        <span className="truncate" title={fromList ? state.listFile || 'файл ещё не выбран' : state.root}>
          {heading}
        </span>
        <span className="shrink-0 tabular-nums text-slate-500">
          {fromList
            ? `строк ${formatNumber(state.hits.length)}`
            : content
              ? // Обходчик по содержимому не считает просмотренные объекты —
                // «просмотрено 0» под живым списком читалось бы сломанным счётчиком.
                `совпадений ${formatNumber(state.found)} · файлов ${formatNumber(state.hits.length)}`
              : `найдено ${formatNumber(state.found)} · просмотрено ${formatNumber(state.scanned)}`}
        </span>
        {unfilteredCount !== state.hits.length && (
          <span className="shrink-0 tabular-nums text-slate-500">
            в списке {formatNumber(state.hits.length)} из {formatNumber(unfilteredCount)}
          </span>
        )}
        {state.request && state.request.roots.length > 1 && (
          <span
            className="shrink-0 tabular-nums text-slate-500"
            title={state.request.roots.join('\n')}
          >
            корней {formatNumber(state.request.roots.length)}
          </span>
        )}
        {/* Ограничения кроме имени видны постоянно: без них список сужен выглядит
            как «поиск ничего не нашёл». */}
        {filterChips.length > 0 && (
          <span
            data-filter-chips
            title={`Применены ограничения: ${filterChips.join(' · ')}`}
            className="min-w-0 shrink truncate text-amber-200/85"
          >
            {filterChips.join(' · ')}
          </span>
        )}
        {selection.paths.length > 0 && (
          <span
            className="shrink-0 tabular-nums text-blue-300"
            title="Ctrl — добавить строку, Shift — диапазон, Insert — переключить, Ctrl+A — весь список"
          >
            выделено {formatNumber(selection.paths.length)}
          </span>
        )}
        {state.running && (
          <span className="flex shrink-0 items-center gap-1 text-blue-300">
            <LoaderCircle size={12} className="animate-spin" />
            поиск
          </span>
        )}
        {state.running && (
          <button
            type="button"
            title="Остановить обход: показанное останется в списке"
            onClick={onCancel}
            className="shrink-0 rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            Отмена
          </button>
        )}
        {selection.paths.length > 0 && (
          <button
            type="button"
            title="Снять выделение со всех строк"
            onClick={() => onSelectionChange(clearSearchSelection())}
            className="shrink-0 rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            Снять
          </button>
        )}
        <button
          type="button"
          title="Закрыть результаты и вернуться к каталогу"
          onClick={onClose}
          className="ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-white/10 hover:text-white"
        >
          <X size={12} />
        </button>
      </div>

      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-white/7 bg-[#121822] px-3 text-[11px] text-slate-500">
        <button
          type="button"
          title="Сохранить показанные строки текстовым файлом: по пути на строку. Сохраняет выделение, а если ничего не выделено — весь список."
          onClick={() => {
            const next = listMode === 'save' ? 'none' : 'save';
            setListMode(next);
            setListPath(next === 'save' ? defaultListName : '');
          }}
          className="shrink-0 rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 hover:text-white"
        >
          Сохранить список
        </button>
        <button
          type="button"
          title="Показать в панели содержимое текстового файла со списком путей — как LOADLIST в Total Commander."
          onClick={() => {
            const next = listMode === 'load' ? 'none' : 'load';
            setListMode(next);
            setListPath(next === 'load' ? '' : defaultListName);
          }}
          className="shrink-0 rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 hover:text-white"
        >
          Загрузить список
        </button>
        {onEditFilter && (
          <button
            type="button"
            data-edit-filter
            title="Открыть диалог с этими же условиями: Alt+F7"
            onClick={onEditFilter}
            className="shrink-0 rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            Изменить условия
          </button>
        )}
        {listMode !== 'none' ? (
          <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={submitListPath}>
            <input
              value={listPath}
              onChange={(event) => setListPath(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setListMode('none');
                }
              }}
              spellCheck={false}
              aria-label={listMode === 'save' ? 'Файл для списка' : 'Файл со списком путей'}
              placeholder={listMode === 'save' ? 'куда записать список' : 'путь к файлу со списком'}
              className="min-w-0 flex-1 rounded border border-white/8 bg-[#0d1118] px-2 py-0.5 text-[11px] text-slate-200 outline-none focus:border-blue-400/45"
            />
            <button
              type="submit"
              disabled={!listPath.trim()}
              className="shrink-0 rounded bg-blue-500/20 px-2 py-0.5 text-blue-100 hover:bg-blue-500/30 disabled:cursor-default disabled:opacity-40"
            >
              {listMode === 'save' ? 'Записать' : 'Загрузить'}
            </button>
          </form>
        ) : (
          <span title="Строка запроса над списком сужает уже найденное без чтения диска; Enter запускает новый обход.">
            фильтр строки запроса сужает этот список
          </span>
        )}
      </div>

      {/* BACKLOG #223: список правился после задачи. Причина на виду и действие
          рядом — иначе расхождение замечают только тогда, когда строка перестаёт
          открываться. */}
      {state.stale && (
        <div className="flex shrink-0 items-center gap-2 border-b border-sky-400/15 bg-sky-500/10 px-3 py-1.5 text-[11px] text-sky-200">
          <AlertCircle size={13} className="shrink-0" />
          <span className="min-w-0 break-words" title="Снятые строки вели на исчезнувшие пути, а новых объектов под корнями в списке может не быть">
            после задачи список мог разойтись с диском
          </span>
          {onRestart && (
            <button
              type="button"
              data-restart-search
              title="Запустить обход заново с теми же условиями"
              onClick={onRestart}
              className="ml-auto shrink-0 rounded bg-sky-500/20 px-2 py-0.5 hover:bg-sky-500/30"
            >
              Перезапустить обход
            </button>
          )}
        </div>
      )}

      {state.note && (
        <div className="flex shrink-0 items-start gap-2 border-b border-amber-400/15 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
          <AlertCircle size={13} className="mt-0.5 shrink-0" />
          <span className="break-words">{state.note}</span>
        </div>
      )}

      <div
        ref={listRef}
        tabIndex={0}
        role="listbox"
        aria-multiselectable
        aria-label={
          fromList
            ? `Список файлов${state.listFile ? ` из ${state.listFile}` : ''}`
            : content
              ? `Совпадения в содержимом «${contentPattern || state.query}» в ${state.root}`
              : `Результаты поиска «${state.query}» в ${state.root}`
        }
        onKeyDown={onKeyDown}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className="relative min-h-0 flex-1 overflow-auto outline-none"
      >
        {rows.length === 0 && !state.running ? (
          <div className="flex h-full min-h-32 flex-col items-center justify-center gap-2 text-slate-600">
            <Search size={28} strokeWidth={1.3} />
            <span className="text-[13px]">
              {state.listFile === ''
                ? 'Задайте путь текстовому файлу: по одному пути на строку'
                : fromList
                  ? 'В файле списка нет строк'
                  : content
                    ? 'Совпадений в содержимом подходящих файлов нет'
                    : 'Ничего не найдено во всей папке'}
            </span>
          </div>
        ) : (
          <div className="relative py-1" style={{ height: totalHeight }}>
            {visibleRows.map((row, index) => {
              const absolute = firstVisible + index;
              const top = offsets[absolute] ?? 0;
              if (row.kind === 'group') {
                return (
                  <div
                    key={row.key}
                    style={{ position: 'absolute', top, height: GROUP_ROW_HEIGHT }}
                    className="flex w-full items-center gap-2 px-3 text-[11px] text-slate-500"
                  >
                    <Folder size={12} className="shrink-0 text-slate-600" />
                    <span className="truncate font-medium" title={groupDirectory(row.group)}>
                      {groupLabel(row.group, multiRoot)}
                    </span>
                    <span className="shrink-0 tabular-nums text-slate-600">
                      {formatNumber(row.group.hits.length)}
                    </span>
                    {row.group.depth > 0 && (
                      <span className="shrink-0 rounded bg-white/6 px-1 tabular-nums text-slate-500">
                        уровень {row.group.depth}
                      </span>
                    )}
                  </div>
                );
              }
              const selected = chosen.has(row.hit.path);
              const lines = content ? content.lines[row.hit.path] ?? [] : [];
              const hidden = content ? content.hidden[row.hit.path] ?? 0 : 0;
              return (
                <div
                  key={row.key}
                  ref={(node) => {
                    if (node) rowRefs.current.set(row.hit.path, node);
                    else rowRefs.current.delete(row.hit.path);
                  }}
                  role="option"
                  data-search-hit-path={row.hit.path}
                  aria-selected={selected}
                  title={row.hit.path}
                  onClick={(event) => {
                    setCursor(absolute);
                    onSelectionChange(pickSearchRow(order, selection, row.hit.path, {
                      ctrl: event.ctrlKey || event.metaKey,
                      shift: event.shiftKey,
                    }));
                  }}
                  onDoubleClick={() => onOpen(row.hit)}
                  draggable
                  onDragStart={(event) => onDragHit(event, row.hit)}
                  style={{ position: 'absolute', top, height: rowHeight(row) }}
                  className={`w-full cursor-default transition-colors ${
                    selected ? 'bg-blue-500/22 text-blue-50' : 'text-slate-300 hover:bg-white/4'
                  } ${absolute === hitCursor && !selected ? 'bg-white/6' : ''}`}
                >
                  <div
                    className="grid w-full grid-cols-[minmax(0,1fr)_92px_138px] items-center px-3 text-[12px]"
                    style={{ height: HIT_ROW_HEIGHT }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <HitGlyph hit={row.hit} />
                      <span className={`truncate ${row.hit.hidden ? 'text-slate-500' : ''}`}>{row.hit.name}</span>
                      {hidden > 0 && (
                        <span
                          data-content-hidden={hidden}
                          title={`ещё ${hidden} совпадений этого файла не показаны`}
                          className="shrink-0 rounded bg-white/8 px-1 tabular-nums text-[10px] text-slate-400"
                        >
                          +{hidden}
                        </span>
                      )}
                    </div>
                    <span className="text-right tabular-nums text-slate-500">
                      {row.hit.isDir ? '—' : formatBytes(row.hit.size)}
                    </span>
                    <span className="text-right tabular-nums text-slate-500">
                      {formatDateTime(row.hit.modified)}
                    </span>
                  </div>
                  {/* Совпавшие строки — продолжение той же записи: выделение,
                      перетаскивание и открытие остаются на файле, а не на строке. */}
                  {lines.map((line) => (
                    <div
                      key={`${row.key}:${line.line}`}
                      data-content-line={line.line}
                      title={`${row.hit.path}:${line.line}`}
                      className="flex items-center gap-2 px-3 text-[11px]"
                      style={{ height: CONTENT_LINE_HEIGHT }}
                    >
                      <span className="w-14 shrink-0 text-right tabular-nums text-slate-600">{line.line}</span>
                      <span className="truncate font-mono text-slate-400">{line.text.trimEnd()}</span>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/// Первая строка, нижний край которой ещё не покинул верх окна просмотра.
/// Смещения монотонны, поэтому бинарный поиск вместо полного перебора списка:
/// на пяти тысячах находок линейный скан работал бы на каждый кадр прокрутки.
function binaryRow(scrollTop: number, offsets: number[]) {
  let low = 0;
  let high = offsets.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((offsets[middle] ?? 0) <= scrollTop) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, low - 1);
}
