import type { TreeDir, TreeLevel } from './files';
import type { SearchPatch } from './searchPatch';

/// Этап 136 (TC 2.9): состояние дерева каталогов — чистый слой без React и без
/// вызовов. Донор читает дерево по уровню: «By default, Total Commander only reads
/// the top level directories of the tree», а отдельная панель дерева «can show only
/// an expandable (but not a fully expanded) directory tree». Значит состояние —
/// карта уже прочитанных узлов, а не снимок дерева: спуск происходит по клику.
///
/// Всё это функции, а не хук: гонка ответов (узел успели закрыть, а ответ пришёл)
/// проверяется здесь, а не кликами в GUI, и три носителя дерева — панель, одна
/// отдельная колонка и две — получают ровно один и тот же набор правил.

export type TreeNodeStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface TreeNode {
  name: string;
  path: string;
  hidden: boolean;
  /// Реальный путь узла из ответа `tree.rs`: пустой, пока уровень не прочитан.
  /// Нужен, чтобы опознать симлинк на предка — путь ссылки его не называет.
  canonical: string;
  /// `idle` — детей ещё не читали; `loading` — запрос в полёте; `ready` — список
  /// узла лежит в `dirs`; `error` — узел видим, но пуст, с текстом отказа.
  status: TreeNodeStatus;
  dirs: TreeDir[];
  /// Все каталоги узла, включая тех, кого не отправили (потолок `tree.rs`).
  total: number;
  truncated: boolean;
  /// Сколько скрытых каталогов отрезала галка панели — нужно для плашки «+ N».
  hiddenSkipped: number;
  error: string;
  expanded: boolean;
}

export interface DirTreeState {
  /// Каталог, от которого растёт дерево: у панели он же и есть текущий путь.
  root: string;
  /// Узлы по пути. `Record`, а не `Map`, как в `contentRows`: состояние попадает
  /// в снимки тестов, и в нём должна быть видна ровно та data, что рисуется.
  nodes: Record<string, TreeNode>;
}

export interface TreeRow {
  /// Ключ строки: родитель + путь узла. Один и тот же каталог может попасть в
  /// список дважды (симлинк на ветку и сама ветка), и путь сам по себе ключом
  /// быть не может — React показал бы дубликат.
  key: string;
  path: string;
  name: string;
  depth: number;
  hidden: boolean;
  isRoot: boolean;
  expanded: boolean;
  /// Строка ведёт в узел, который уже стоит выше по этой же ветке: симлинк на
  /// предка. Совпадение ищется по реальному пути (`canonical`), а не по строке
  /// пути: ссылка называется иначе, чем её цель, и по пути цикл не поймать
  /// (замер живого GUI на Linux 06.12.2026 — узел-петля получил треугольник).
  /// Такая строка ведёт себя как лист — иначе переключение общего узла
  /// сворачивало бы самого предка, у которого видны дети.
  loop: boolean;
  status: TreeNodeStatus;
  error: string;
  truncated: boolean;
  hiddenSkipped: number;
  total: number;
  /// Сколько детей у узла вообще: `0`, пока список не прочитан. Развёрнут узел
  /// или свёрнут — отдельное поле: по этому числу строка рисует треугольник
  /// раскрытия, иначе у свёрнутой ветки кнопки не было бы.
  childCount: number;
}

/// Имя узла берётся из пути, а не из ответа обходчика: узел создаётся и по записи
/// из списка, и по пути панели, и в обоих случаях подпись строки обязана совпасть.
function baseNameOf(path: string): string {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return index < 0 ? path : path.slice(index + 1);
}

/// Сравнение путей не зависит от написания разделителя и лишних следов; само
/// написание остаётся в состоянии как пришло, иначе клик по строке ушёл бы по
/// пути, которого обходчик не отдавал.
function unified(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '');
}

/// Корень дерева — такой же узел, но раскрыт по умолчанию: свернув его, пользователь
/// остаётся с пустой колонкой, и непонятно, что читать.
function makeNode(path: string, name: string, hidden: boolean, expanded: boolean): TreeNode {
  return {
    name,
    path,
    hidden,
    canonical: '',
    status: 'idle',
    dirs: [],
    total: 0,
    truncated: false,
    hiddenSkipped: 0,
    error: '',
    expanded,
  };
}

export function emptyTree(): DirTreeState {
  return { root: '', nodes: {} };
}

/// Новый корень всегда с нуля: старые узлы относятся к другой папке, а их пути
/// могут случайно совпасть с новыми (та же ветка в другом месте дерева) и показать
/// чужой список как свой.
export function setRoot(state: DirTreeState, root: string): { state: DirTreeState; load: string[] } {
  if (!root) return { state: emptyTree(), load: [] };
  const key = nodeKey(state.nodes, root);
  if (unified(state.root) === unified(root) && state.nodes[key]) {
    return { state: { ...state, root: key }, load: [] };
  }
  // Корень заказывается этим же вызовом, поэтому узел создаётся уже читающимся:
  // иначе первая строка дерева показывает пустую папку вместо спиннера.
  const node = { ...makeNode(key, baseNameOf(key) || key, false, true), status: 'loading' as const };
  return { state: { root: key, nodes: { [key]: node } }, load: [key] };
}

/// Ключ узла — путь из состояния, а не из ответа: `tree.rs` возвращает путь, как
/// его просили, но повторный запрос по другому написанию (`/` на конце) обязан
/// обновить тот же узел, а не завести второй.
function nodeKey(nodes: Record<string, TreeNode>, path: string): string {
  if (nodes[path]) return path;
  const wanted = unified(path);
  for (const key of Object.keys(nodes)) {
    if (unified(key) === wanted) return key;
  }
  return path;
}

/// Узел ребёнка создаётся по записи из списка: `TreeDir` несёт имя, путь и
/// признак скрытости, и этого достаточно для строки до первого раскрытия.
function ensureNode(state: DirTreeState, path: string): { state: DirTreeState; key: string } {
  const key = nodeKey(state.nodes, path);
  if (state.nodes[key]) return { state, key };
  // Скрытость считается по имени самого узла, как `is_hidden` в списке панели:
  // ребёнок скрытого каталога сам по себе не скрыт.
  const name = baseNameOf(key);
  const node = makeNode(key, name || key, name.startsWith('.'), false);
  return { state: { ...state, nodes: { ...state.nodes, [key]: node } }, key };
}

/// Единственный источник перехода в `loading`: узел уже грузится или прочитан —
/// запроса нет. Без этого двойной клик по «+» делает два обхода одного узла, и
/// второй ответ перезаписывает первый. Повторное чтение заказывает `refreshNode`:
/// он возвращает узел в `idle`, и запрос проходит без отдельного флага силы.
function requestLoad(state: DirTreeState, path: string): { state: DirTreeState; load: string[] } {
  const { state: withNode, key } = ensureNode(state, path);
  const node = withNode.nodes[key];
  if (node.status === 'loading' || node.status === 'ready') {
    return { state: withNode, load: [] };
  }
  return {
    state: { ...withNode, nodes: { ...withNode.nodes, [key]: { ...node, status: 'loading', error: '' } } },
    load: [key],
  };
}

export function expandNode(state: DirTreeState, path: string): { state: DirTreeState; load: string[] } {
  const { state: withNode, key } = ensureNode(state, path);
  const node = withNode.nodes[key];
  const opened = { ...withNode, nodes: { ...withNode.nodes, [key]: { ...node, expanded: true } } };
  const request = requestLoad(opened, key);
  return request.load.length ? request : { state: opened, load: [] };
}

export function collapseNode(state: DirTreeState, path: string): DirTreeState {
  const key = nodeKey(state.nodes, path);
  const node = state.nodes[key];
  if (!node || !node.expanded) return state;
  return { ...state, nodes: { ...state.nodes, [key]: { ...node, expanded: false } } };
}

export function toggleNode(state: DirTreeState, path: string): { state: DirTreeState; load: string[] } {
  const key = nodeKey(state.nodes, path);
  return state.nodes[key]?.expanded ? { state: collapseNode(state, key), load: [] } : expandNode(state, key);
}

/// Повторное чтение узла — аналог `F2`/`Ctrl+R` у донора («Rescan the current
/// directory»). Список узла сбрасывается, чтобы старый не висел под новым запросом:
/// при 20 000 каталогов показывать вчерашнее содержимое молча — хуже, чем пустую
/// строку на время чтения.
export function refreshNode(state: DirTreeState, path: string): { state: DirTreeState; load: string[] } {
  const { state: withNode, key } = ensureNode(state, path);
  const node = withNode.nodes[key];
  const cleared: DirTreeState = {
    ...withNode,
    nodes: {
      ...withNode.nodes,
      [key]: { ...node, status: 'idle', dirs: [], total: 0, truncated: false, hiddenSkipped: 0, error: '' },
    },
  };
  return requestLoad(cleared, key);
}

/// Смена галки «Скрытые» (TC 2.9): прочитанный список зависит от неё, поэтому все
/// узлы возвращаются в `idle` со снятым списком, а раскрытые заказывают чтение
/// заново. Свёрнутые не читаются: иначе переключение галки порождает обход всей
/// известной глубины, хотя на экране только верхний уровень. Тот же вызов — для
/// `Ctrl+R` («перечитать дерево» у донора).
export function reloadTree(state: DirTreeState): { state: DirTreeState; load: string[] } {
  const cleared: DirTreeState = {
    root: state.root,
    nodes: Object.fromEntries(
      Object.entries(state.nodes).map(([path, node]) => [
        path,
        { ...node, status: 'idle', dirs: [], total: 0, truncated: false, hiddenSkipped: 0, error: '' },
      ]),
    ),
  };
  let next = cleared;
  const load: string[] = [];
  for (const node of Object.values(cleared.nodes)) {
    if (!node.expanded) continue;
    const request = expandNode(next, node.path);
    next = request.state;
    load.push(...request.load);
  }
  return { state: next, load };
}

/// Ответ обходчика. Узла в состоянии уже нет — значит корень сменили (или узла
/// коснулась задача), и поздний ответ обязан молчать, а не воскрешать ветку.
export function receiveLevel(state: DirTreeState, path: string, level: TreeLevel): DirTreeState {
  const key = nodeKey(state.nodes, path);
  const node = state.nodes[key];
  if (!node) return state;
  return {
    ...state,
    nodes: {
      ...state.nodes,
      [key]: {
        ...node,
        status: 'ready',
        // Реальный путь узла: у чтения через симлинк он совпадает с путём
        // предка, и именно по нему строка-петля становится листом.
        canonical: level.canonical || level.path,
        dirs: level.dirs,
        total: level.total,
        truncated: level.truncated,
        hiddenSkipped: level.hiddenSkipped,
        error: '',
      },
    },
  };
}

/// Отказ остаётся на узле: ветка видна, раскрывать нечего, текст объяснения рядом.
/// Молча вернуть пустой список — значит показать «каталог пустой» там, где нет прав.
export function failNode(state: DirTreeState, path: string, error: string): DirTreeState {
  const key = nodeKey(state.nodes, path);
  const node = state.nodes[key];
  if (!node) return state;
  return {
    ...state,
    nodes: { ...state.nodes, [key]: { ...node, status: 'error', dirs: [], total: 0, truncated: false, error } },
  };
}

/// Раскрытие по пути панели (отдельная колонка дерева следует за активной
/// панелью). Цепочка идёт сверху вниз и останавливается на первом узле, детей
/// которого ещё нет: глубже мы не знаем, какие пути существуют, — выдумывать их
/// по строчке пути значило бы раскрыть ветку, которой может не быть.
export function revealPath(state: DirTreeState, dir: string): { state: DirTreeState; load: string[] } {
  if (!state.root) return { state, load: [] };
  const base = unified(state.root);
  const target = unified(dir);
  if (!target.startsWith(`${base}/`) && target !== base) return { state, load: [] };
  const rest = target.slice(base.length + 1);
  const chain = rest ? rest.split('/').filter((part) => part.length > 0) : [];
  let current = state;
  const load: string[] = [];
  let walked = state.root;
  for (const part of chain) {
    const childPath = `${walked}/${part}`;
    const key = nodeKey(current.nodes, childPath);
    const node = current.nodes[key];
    if (!node) {
      const parentKey = nodeKey(current.nodes, walked);
      const parent = current.nodes[parentKey];
      if (!parent) return { state: current, load: [] };
      // Ребёнок есть в прочитанном списке родителя — просто узел ещё не заводили:
      // раскрываем и читаем его.
      const entry = parent.dirs.find((item) => unified(item.path) === unified(childPath));
      if (entry) return expandNode(current, entry.path);
      // Узла в списке нет: либо родителя ещё не читали, либо каталог создали после
      // чтения. Во втором случае родитель перечитывается и раскрывается — иначе
      // панель ушла в каталог, которого в дереве нет и который там никогда не
      // появится.
      if (parent.status === 'ready') {
        const opened = { ...current, nodes: { ...current.nodes, [parentKey]: { ...parent, expanded: true } } };
        return refreshNode(opened, parentKey);
      }
      return requestLoad(current, parentKey);
    }
    current = { ...current, nodes: { ...current.nodes, [key]: { ...node, expanded: true } } };
    if (node.status === 'idle' || node.status === 'error') {
      const request = requestLoad(current, key);
      return { state: request.state, load: request.load };
    }
    if (node.status === 'loading') return { state: current, load };
    walked = key;
  }
  return { state: current, load };
}

/// Строки для списка: обход в глубину от корня, дети только раскрытых узлов.
/// Порядок — как отдал `tree.rs` (natural-сортировка), здесь он не меняется:
/// две перестановки в двух местах разошлись бы с плашкой о потолке.
export function treeRows(state: DirTreeState): TreeRow[] {
  const rows: TreeRow[] = [];
  const root = state.nodes[state.root];
  if (!root) return rows;
  // Идентичность узла — его реальный путь, когда он известен: путь симлинка на
  // предка с путём предка не совпадает, и по строкам цикл не найти. Приоритет
  // слева направо: ответ самого узла, цель из списка родителя, запросленный путь.
  const idOf = (path: string, target: string, nodeCanonical: string) =>
    unified(nodeCanonical || target || path);
  const rootId = idOf(root.path, '', root.canonical);
  rows.push({
    key: `${state.root}#${state.root}`,
    path: root.path,
    name: root.name,
    depth: 0,
    hidden: false,
    isRoot: true,
    expanded: root.expanded,
    loop: false,
    status: root.status,
    error: root.error,
    truncated: root.truncated,
    hiddenSkipped: root.hiddenSkipped,
    total: root.total,
    childCount: root.status === 'ready' ? root.dirs.length : 0,
  });
  if (!root.expanded) return rows;
  // `branch` — узлы текущей ветки обхода. Симлинк на предка (на Windows это
  // классические `Application Data` и `Local Settings`) замыкает граф, и спуск
  // по такому узлу дал бы бесконечный список вместо дерева: строка остаётся
  // видимой, а вторичный спуск в тот же узел не делается.
  const walk = (parentPath: string, dirs: TreeDir[], depth: number, branch: Set<string>) => {
    for (const dir of dirs) {
      const key = nodeKey(state.nodes, dir.path);
      const node = state.nodes[key];
      const id = idOf(dir.path, dir.canonical ?? '', node?.canonical ?? '');
      // Узел уже выше по этой ветке — симлинк на предка. Строка остаётся, но
      // ведёт себя как лист: состояние у неё общее с предком, и раскрытие или
      // сворачивание такой строки тронуло бы самого предка с его детьми.
      const loop = branch.has(id);
      const expanded = !loop && (node?.expanded ?? false);
      rows.push({
        key: `${parentPath}#${dir.path}`,
        path: dir.path,
        name: dir.name,
        depth,
        hidden: dir.hidden,
        isRoot: false,
        expanded,
        loop,
        status: node?.status ?? 'idle',
        error: node?.error ?? '',
        truncated: loop ? false : node?.truncated ?? false,
        hiddenSkipped: loop ? 0 : node?.hiddenSkipped ?? 0,
        total: node?.total ?? 0,
        childCount: !loop && node?.status === 'ready' ? node.dirs.length : 0,
      });
      if (loop) continue;
      // Непустой `dirs` бывает только у `ready`: `refreshNode` и `failNode` чистят
      // список. Проверка статуса не даст обходу разойтись со списком, если это нарушат.
      if (expanded && node?.status === 'ready') walk(dir.path, node.dirs, depth + 1, new Set(branch).add(id));
    }
  };
  walk(state.root, root.dirs, 1, new Set([rootId]));
  return rows;
}

/// Правка состояния после задачи (тот же смысл, что `patchContentIndex` для
/// находок): переименованный каталог обязан остаться на месте с новыми детьми,
/// удалённый — исчезнуть вместе с поддеревом. Без этого в дереве висит ветка,
/// которой на диске уже нет, и раскрытие даёт ошибку вместо строки.
export function patchTree(
  state: DirTreeState,
  patch: SearchPatch,
): { state: DirTreeState; load: string[] } {
  // Пустое дерево править нечем: корня нет, и «восстановление» корневого узла ниже
  // завело бы запись с пустым путём и заказала чтение каталога «».
  if (!state.root) return { state, load: [] };
  const gone = patch.removed.map(unified).filter((path) => path.length > 0);
  const moved = patch.renamed.map((pair) => ({ from: unified(pair.from), to: pair.to }));
  const remap = (path: string): string => {
    const key = unified(path);
    for (const pair of moved) {
      if (key === pair.from) return pair.to;
      if (key.startsWith(`${pair.from}/`)) {
        // Разделитель берётся из исходного пути: правщик отдаёт `/`, обходчик на
        // Windows — `\`, и склейка через чужой разделитель дала бы узел, которого
        // `tree.rs` не найдёт.
        const rest = key.slice(pair.from.length + 1);
        const separator = path.includes('\\') ? '\\' : '/';
        return `${pair.to.replace(/\/+$/, '')}${separator}${rest.split('/').join(separator)}`;
      }
    }
    return path;
  };
  const isGone = (path: string): boolean => {
    const key = unified(path);
    return gone.some((prefix) => key === prefix || key.startsWith(`${prefix}/`));
  };

  const nodes: Record<string, TreeNode> = {};
  const load: string[] = [];
  let root = state.root;
  // Переименование самого корня (панель сделала `Ren` на своей папке) не должно
  // сбрасывать дерево: узел тот же, изменилось только написание пути.
  const renamedRoot = moved.find((pair) => pair.from === unified(root));
  if (renamedRoot) root = renamedRoot.to;
  for (const [path, node] of Object.entries(state.nodes)) {
    if (isGone(path)) continue;
    const nextPath = remap(path);
    nodes[nextPath] = {
      ...node,
      path: nextPath,
      name: baseNameOf(nextPath) || nextPath,
      // Реальный путь узла переименование меняет тоже: без правки он указывал бы
      // на несуществующую ветку, и петля перестала бы находиться после `Ren`.
      canonical: node.canonical ? remap(node.canonical) : '',
      dirs: node.dirs
        .filter((dir) => !isGone(dir.path))
        .map((dir) => ({
          ...dir,
          path: remap(dir.path),
          name: baseNameOf(remap(dir.path)),
          canonical: dir.canonical ? remap(dir.canonical) : dir.canonical,
        })),
    };
    const dropped = node.dirs.length - nodes[nextPath].dirs.length;
    if (dropped) {
      nodes[nextPath].total = Math.max(0, nodes[nextPath].total - dropped);
    }
  }
  // Корень удалён: узел перезаполняется с нуля, иначе панель покажет пустую
  // колонку вместо каталога, который ей уже отдали. Статус — сразу `loading`,
  // как в `setRoot`: чтение заказывается здесь же.
  if (!nodes[root]) {
    nodes[root] = { ...makeNode(root, baseNameOf(root) || root, false, true), status: 'loading' as const };
    load.push(root);
  }
  return { state: { root, nodes }, load };
}
