import type { ColumnSetId } from './columns';
import type { DirectorySortDirection, DirectorySortKey, SelectionScope } from '../types';

/// Состояние списка, которое вкладка хранит для себя (TC 2.7).
/// Донор, `foldertabs.htm`: «Settings like the sort order, brief/full details,
/// and the selections are preserved» — то есть сортировка, режим колонок и
/// выделение переживают уход с вкладки. Курсор и положение скролла добавлены
/// нами: список виртуальный, и без них возврат на вкладку всегда показывал бы
/// начало каталога, а не то место, откуда пользователь ушёл.
export interface TabView {
  sort: { key: DirectorySortKey; direction: DirectorySortDirection };
  /// `'brief' | 'detail'` — он же донорский «brief/full details».
  columnSet: ColumnSetId;
  /// Строка быстрого отсева (`Ctrl+F10`-пресеты пишут сюда же).
  query: string;
  /// Пути выделения. Объекты не храним: они лежат в общем кэше панели и
  /// протухают, а путь остаётся ключом и для внестраничных выделений.
  selection: string[];
  /// Счётчик «выделен весь каталог»: без него возврат на вкладку превращал бы
  /// выделение всего каталога в выделение видимой страницы.
  selectionScope: SelectionScope | null;
  /// Курсор — путь, а не индекс: между уходом и возвратом в каталоге могли
  /// появиться и исчезнуть строки, и индекс указал бы на чужой файл.
  cursorPath: string | null;
  scrollTop: number;
}

export interface LivePanelView {
  sort: TabView['sort'];
  columnSet: ColumnSetId;
  query: string;
  selection: Set<string>;
  selectionScope: SelectionScope | null;
  /// Индекс курсора в `entries`, какие панель уже посчитала.
  cursorIndex: number;
  entries: string[];
  scrollTop: number;
}

///Snapshot живого состояния в то, что вкладка уносит с собой.
export function captureTabView(live: LivePanelView): TabView {
  return {
    sort: { ...live.sort },
    columnSet: live.columnSet,
    query: live.query,
    selection: [...live.selection],
    selectionScope: live.selectionScope,
    cursorPath: live.entries[live.cursorIndex] ?? null,
    scrollTop: live.scrollTop,
  };
}

/// Вкладка, у которой ещё нет своей истории: берёт вид панели, но пустое
/// выделение и начало списка. Донорский `Ctrl+T` («opens a new tab, keeping the
/// current directory») наследует настройки, а не выделение старой вкладки.
export function freshTabView(view: TabView): TabView {
  return { ...view, selection: [], selectionScope: null, cursorPath: null, scrollTop: 0 };
}

/// Пустое состояние для первой вкладки панели, когда наследовать не от чего.
export function defaultTabView(sort: TabView['sort'], columnSet: ColumnSetId): TabView {
  return {
    sort,
    columnSet,
    query: '',
    selection: [],
    selectionScope: null,
    cursorPath: null,
    scrollTop: 0,
  };
}

/// Индекс курсора на свежепришедшей странице. `null` — курсора на странице нет,
/// панель оставляет предыдущий выбор сама; вне страницы курсор не восстанавливаем,
/// потому что строка может быть не загружена, а «прыжок» к ней — это отдельная
/// страница, не состояние вкладки.
export function restoredCursorIndex(view: TabView, entries: string[]): number | null {
  if (view.cursorPath === null) return null;
  const index = entries.indexOf(view.cursorPath);
  return index >= 0 ? index : null;
}

/// Положение скролла ограничено высотой нового содержимого: после удаления
/// файлов старый офсот показал бы пустоту вместо строк.
export function clampedScrollTop(saved: number, rows: number, rowHeight: number, viewport: number): number {
  const max = Math.max(0, rows * rowHeight - viewport);
  return Math.max(0, Math.min(saved, max));
}
