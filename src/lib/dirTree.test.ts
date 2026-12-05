import { describe, expect, it } from 'vitest';
import type { TreeDir, TreeLevel } from './files';
import { emptyPatch, type SearchPatch } from './searchPatch';
import {
  collapseNode,
  emptyTree,
  expandNode,
  failNode,
  patchTree,
  receiveLevel,
  refreshNode,
  reloadTree,
  revealPath,
  setRoot,
  toggleNode,
  treeRows,
} from './dirTree';
import type { DirTreeState } from './dirTree';

const ROOT = '/tmp/дерево';

const child = (path: string, name: string): TreeDir => ({
  name,
  path: `${path}/${name}`,
  hidden: name.startsWith('.'),
});

/// Ответ `tree.rs`: путь узла возвращается как просили, дети — со своими путями.
const level = (path: string, names: string[], extra: Partial<TreeLevel> = {}): TreeLevel => ({
  path,
  canonical: path,
  dirs: names.map((name) => child(path, name)),
  total: names.length,
  truncated: false,
  hiddenSkipped: 0,
  ...extra,
});

/// Правка задачи приходит полным `SearchPatch`: без `touched`/`incomplete` тест
/// проверял бы половину контракта.
const patch = (over: Partial<SearchPatch>) => ({ ...emptyPatch(), ...over });

const opened = (names: string[], extra: Partial<TreeLevel> = {}) =>
  receiveLevel(setRoot(emptyTree(), ROOT).state, ROOT, level(ROOT, names, extra));

/// Петля в дереве по совпадению путей: узел отдан тем же путём, что уже стоит
/// выше. Собирается вручную — цикл проявляется только когда прочитаны оба конца,
/// и заказ через `load` добавил бы лишь лишний вызов. Живой обходчик так не
/// отвечает (у симлинка свой путь), для него — отдельная проверка ниже.
const withLoop = (): DirTreeState => {
  const branch = `${ROOT}/ветка`;
  // Плашки на корне нужны, чтобы проверить: строка-петля ведёт себя как лист, а
  // не повторяет подпись общего узла с детьми и «ещё N».
  const loading = expandNode(opened(['ветка'], { total: 40, truncated: true, hiddenSkipped: 5 }), branch);
  return receiveLevel(loading.state, branch, {
    path: branch,
    canonical: branch,
    dirs: [{ name: 'цикл', path: ROOT, hidden: false }],
    total: 1,
    truncated: false,
    hiddenSkipped: 0,
  });
};

describe('состояние ленивого дерева каталогов (TC 2.9)', () => {
  it('корень создаётся раскрытым и требует ровно одного чтения', () => {
    const { state, load } = setRoot(emptyTree(), ROOT);
    expect(state.root).toBe(ROOT);
    expect(load, 'дерево без чтения корня — пустая колонка').toEqual([ROOT]);
    expect(Object.keys(state.nodes)).toEqual([ROOT]);
    // `loading`, а не `idle`: чтение корня заказано этим же вызовом, и строка
    // обязана показать спиннер, а не пустую папку.
    expect(state.nodes[ROOT]).toMatchObject({ status: 'loading', expanded: true, dirs: [] });
    expect(treeRows(emptyTree()), 'пустое состояние не рисует строк').toEqual([]);
  });

  it('тот же корень не перечитывается, новое написание пути не сбивает узел', () => {
    const state = opened(['ветка']);
    expect(setRoot(state, ROOT)).toEqual({ state, load: [] });
    expect(setRoot(state, `${ROOT}/`)).toEqual({ state, load: [] });
  });

  it('смена корня выбрасывает старые узлы', () => {
    const state = opened(['ветка']);
    const other = `${ROOT}/ветка`;
    const next = setRoot(state, other);
    expect(next.load).toEqual([other]);
    expect(Object.keys(next.state.nodes), 'узел старой папки остался в состоянии').toEqual([other]);
    expect(next.state.nodes[ROOT]).toBeUndefined();
  });

  it('пустой путь не превращается в корень', () => {
    const state = opened(['ветка']);
    expect(setRoot(state, '')).toEqual({ state: emptyTree(), load: [] });
  });

  it('двойное раскрытие делает один запрос', () => {
    const state = opened(['ветка']);
    const path = `${ROOT}/ветка`;
    const first = expandNode(state, path);
    expect(first.load).toEqual([path]);
    expect(first.state.nodes[path]).toMatchObject({ status: 'loading', expanded: true });
    const second = expandNode(first.state, path);
    expect(second.load, 'узел уже грузится — второй обход того же пути').toEqual([]);
    expect(second.state.nodes[path]).toMatchObject({ status: 'loading', expanded: true });
  });

  it('прочитанный узел при повторном раскрытии не перечитывается', () => {
    const state = receiveLevel(expandNode(opened(['ветка']), `${ROOT}/ветка`).state, `${ROOT}/ветка`, level(`${ROOT}/ветка`, []));
    const ready = receiveLevel(state, `${ROOT}/ветка`, level(`${ROOT}/ветка`, []));
    expect(ready.nodes[`${ROOT}/ветка`]?.status).toBe('ready');
    const again = expandNode(ready, `${ROOT}/ветка`);
    expect(again.load).toEqual([]);
  });

  it('сворачивание скрывает детей, разворот не перечитывает', () => {
    const path = `${ROOT}/ветка`;
    const expanded = receiveLevel(expandNode(opened(['ветка']), path).state, path, level(path, ['лист']));
    expect(treeRows(expanded).map((row) => row.name)).toEqual(['дерево', 'ветка', 'лист']);

    const collapsed = collapseNode(expanded, path);
    expect(collapsed.nodes[path]?.expanded).toBe(false);
    expect(treeRows(collapsed).map((row) => row.name), 'дети свёрнутого узла остались в списке').toEqual([
      'дерево',
      'ветка',
    ]);
    // Свёрнутая ветка обязана сохранить признак детей: по нему строка рисует
    // треугольник, без него ветку нельзя развернуть мышью.
    expect(treeRows(collapsed)[1]?.childCount, 'у свёрнутой ветки пропал треугольник раскрытия').toBe(1);
    expect(treeRows(collapseNode(expanded, ROOT)).map((row) => row.name), 'свёрнутый корень показал детей').toEqual([
      'дерево',
    ]);

    const back = toggleNode(collapsed, path);
    expect(back.load, 'список узла уже прочитан — второй обход ни к чему').toEqual([]);
    expect(treeRows(back.state).map((row) => row.name)).toEqual(['дерево', 'ветка', 'лист']);
  });

  it('узел из списка показан свёрнутым и без детей до чтения', () => {
    const rows = treeRows(opened(['ветка', '.скрытый']));
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 1]);
    expect(rows[1]).toMatchObject({ name: 'ветка', status: 'idle', expanded: false, childCount: 0 });
    expect(rows[2], 'скрытость приходит из записи обходчика, а не вычисляется').toMatchObject({
      name: '.скрытый',
      hidden: true,
    });
    // Узел создаётся по той же скрытости, что и строка: иначе раскрытая скрытая
    // ветка потеряла бы признак, а строка выше него — смысл.
    const hidden = expandNode(opened(['ветка', '.скрытый']), `${ROOT}/.скрытый`);
    expect(hidden.state.nodes[`${ROOT}/.скрытый`]).toMatchObject({ hidden: true, expanded: true });
  });

  it('потолок и счётчик скрытых доходят до строки', () => {
    const rows = treeRows(opened(['ветка', 'ещё'], { truncated: true, total: 4021, hiddenSkipped: 3 }));
    expect(rows[0]).toMatchObject({
      isRoot: true,
      truncated: true,
      total: 4021,
      hiddenSkipped: 3,
      childCount: 2,
    });
  });

  it('поздний ответ в несуществующий узел молчит', () => {
    const state = opened(['ветка']);
    expect(receiveLevel(state, `${ROOT}/потеряна`, level(`${ROOT}/потеряна`, ['а']))).toBe(state);
    expect(failNode(state, `${ROOT}/потеряна`, 'нет доступа')).toBe(state);
  });

  it('ответ по другому написанию пути обновляет тот же узел', () => {
    const { state } = setRoot(emptyTree(), ROOT);
    const updated = receiveLevel(state, `${ROOT}/`, level(ROOT, ['ветка']));
    expect(Object.keys(updated.nodes)).toEqual([ROOT]);
    expect(updated.nodes[ROOT]?.status).toBe('ready');
    expect(treeRows(updated).map((row) => row.name)).toEqual(['дерево', 'ветка']);
  });

  it('отказ остаётся на узле и позволяет повторить чтение', () => {
    const path = `${ROOT}/ветка`;
    // Отказ приходит узлу, который уже успели прочитать: старый список обязан уйти,
    // иначе строки остаются висеть под «нет доступа».
    const loaded = receiveLevel(expandNode(opened(['ветка']), path).state, path, level(path, ['лист']));
    const failed = failNode(loaded, path, 'Каталог дерева недоступен: нет прав');
    expect(failed.nodes[path]).toMatchObject({ status: 'error', dirs: [], error: 'Каталог дерева недоступен: нет прав' });
    const rows = treeRows(failed);
    expect(rows[1], 'узла с отказом не должно быть в списке').toMatchObject({ status: 'error', childCount: 0 });
    expect(rows[1].error).toContain('нет прав');

    const retry = expandNode(failed, path);
    expect(retry.load).toEqual([path]);
    expect(retry.state.nodes[path]).toMatchObject({ status: 'loading', error: '' });
    // Ответ без промежуточной загрузки (события пришли в другом порядке).
    const healed = receiveLevel(failed, path, level(path, ['лист']));
    expect(healed.nodes[path], 'текст отказа висит под прочитанным списком').toMatchObject({ status: 'ready', error: '' });
  });

  it('цепочка повторяет чтение узла, который отвергся', () => {
    const path = `${ROOT}/ветка`;
    const state = failNode(expandNode(opened(['ветка']), path).state, path, 'Каталог дерева недоступен');
    const revealed = revealPath(state, path);
    expect(revealed.load).toEqual([path]);
    expect(revealed.state.nodes[path]).toMatchObject({ status: 'loading', error: '' });
  });

  it('повторное чтение сбрасывает старый список', () => {
    const path = `${ROOT}/ветка`;
    const loaded = receiveLevel(
      expandNode(opened(['ветка']), path).state,
      path,
      level(path, ['лист'], { truncated: true, total: 4021, hiddenSkipped: 3 }),
    );
    expect(loaded.nodes[path]?.dirs).toHaveLength(1);
    const again = refreshNode(loaded, path);
    expect(again.load).toEqual([path]);
    expect(again.state.nodes[path]).toMatchObject({
      status: 'loading',
      dirs: [],
      total: 0,
      truncated: false,
      hiddenSkipped: 0,
      error: '',
    });
    expect(treeRows(again.state)[1]?.childCount, 'старый список висит под новым запросом').toBe(0);
  });

  it('цепочка раскрытия следует за панелью и останавливается на непрочитанном', () => {
    const path = `${ROOT}/ветка`;
    const deep = `${path}/лист`;
    const state = receiveLevel(expandNode(opened(['ветка']), path).state, path, level(path, ['лист']));
    expect(state.nodes[path]?.status).toBe('ready');

    // Узел есть в прочитанном списке родителя, но его детей ещё не читали.
    const first = revealPath(state, deep);
    expect(first.load).toEqual([deep]);
    expect(first.state.nodes[deep]).toMatchObject({ status: 'loading', expanded: true });
    // Повторный вызов не плодит запрос: узел уже грузится.
    expect(revealPath(first.state, deep).load).toEqual([]);

    const withLeaf = receiveLevel(first.state, deep, level(deep, ['нижний']));
    expect(withLeaf.nodes[deep], 'ответ свернул узел, который только что раскрыли').toMatchObject({
      expanded: true,
      hidden: false,
      name: 'лист',
    });
    const revealed = revealPath(withLeaf, deep);
    expect(revealed.load, 'всё прочитано — лишних обходов нет').toEqual([]);
    // Вложенность считается от корня: без неё отступ строк сошёлся бы в один уровень.
    expect(treeRows(revealed.state).map((row) => row.name)).toEqual(['дерево', 'ветка', 'лист', 'нижний']);
    expect(treeRows(revealed.state).map((row) => row.depth)).toEqual([0, 1, 2, 3]);
    expect(revealed.state.nodes[path]?.expanded).toBe(true);
    expect(revealed.state.nodes[deep]?.expanded).toBe(true);

    // Путя нет в прочитанном списке родителя: родитель перечитывается, иначе
    // панель ушла бы в каталог, которого в дереве никогда не появится.
    const beyond = revealPath(revealed.state, `${deep}/нет-такого`);
    expect(beyond.load).toEqual([deep]);
    expect(beyond.state.nodes[deep]).toMatchObject({ status: 'loading', dirs: [] });
  });

  it('раскрытие перечитывает родителя, если узла в его списке нет', () => {
    const state = opened(['ветка']);
    const fresh = revealPath(state, `${ROOT}/создан-после-чтения`);
    expect(fresh.load, 'новый каталог не появится, если не перечитать узел').toEqual([ROOT]);
    expect(fresh.state.nodes[ROOT]).toMatchObject({ status: 'loading', dirs: [], expanded: true });
  });

  it('путь вне корня ничего не меняет', () => {
    const state = opened(['ветка']);
    expect(revealPath(state, '/tmp/другая-папка')).toEqual({ state, load: [] });
    expect(revealPath(state, ROOT)).toEqual({ state, load: [] });
    expect(revealPath(state, `${ROOT}/`)).toEqual({ state, load: [] });
    // Сосед с общим префиксом имени — не ветка этого дерева.
    expect(revealPath(state, `${ROOT}-ещё`)).toEqual({ state, load: [] });
    const noRoot = emptyTree();
    expect(revealPath(noRoot, ROOT)).toEqual({ state: noRoot, load: [] });
  });

  it('симлинк на уже прочитанную ветку остаётся отдельным узлом', () => {
    const ветка = `${ROOT}/ветка`;
    const двойник = `${ROOT}/двойник`;
    const state = opened(['ветка', 'двойник']);
    // Симлинк указывает на ту же папку, но путь у него свой: узлы не слипаются.
    const first = receiveLevel(expandNode(state, ветка).state, ветка, { path: ветка, canonical: ветка, dirs: [child(ветка, 'лист')], total: 1, truncated: false, hiddenSkipped: 0 });
    const second = receiveLevel(expandNode(first, двойник).state, двойник, { path: двойник, canonical: двойник, dirs: [child(двойник, 'лист')], total: 1, truncated: false, hiddenSkipped: 0 });
    const rows = treeRows(second);
    expect(rows.map((row) => row.key)).toEqual([
      `${ROOT}#${ROOT}`,
      `${ROOT}#${ветка}`,
      `${ветка}#${ветка}/лист`,
      `${ROOT}#${двойник}`,
      `${двойник}#${двойник}/лист`,
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it('симлинк на предка даёт строку, а не бесконечный обход', () => {
    const rows = treeRows(withLoop());
    expect(rows.map((row) => row.name), 'ветка повторилась под собственным симлинком').toEqual(['дерево', 'ветка', 'цикл']);
    expect(rows[2]).toMatchObject({ path: ROOT, depth: 2 });
    // Петля помечена и оформлена как лист: общее с предком состояние не показано,
    // иначе строка обещает детей, которых у неё нет, и переключение трогает предка.
    expect(rows[2]).toMatchObject({ loop: true, expanded: false, childCount: 0, truncated: false, hiddenSkipped: 0 });
    expect(rows[0]).toMatchObject({ loop: false, expanded: true, childCount: 1, truncated: true, hiddenSkipped: 5 });
    expect(rows[1]).toMatchObject({ loop: false });
    expect(new Set(rows.map((row) => row.key)).size, 'дубли ключа — React показал бы одну строку').toBe(3);
  });

  /// Живая форма ответа: `tree.rs` даёт симлинку его собственный путь, а цель
  /// кладёт в `canonical`, поэтому совпадения строк путей не бывает вовсе. Без цели
  /// узел-петля получал треугольник и позволял спускаться в себя (замер живого GUI
  /// на Linux 06.12.2026: `цикл` -> корень песочницы раскрылся в новый уровень).
  it('петля по реальному пути ловится, пока путь строки не совпадает', () => {
    const real = '/private/tmp/дерево';
    const state = receiveLevel(setRoot(emptyTree(), ROOT).state, ROOT, {
      path: ROOT,
      // Корень сам отдан через симлинк: реальный путь отличается от запросленного,
      // и сравнение с путём строки петли его бы не нашло.
      canonical: real,
      dirs: [
        { name: 'ветка', path: `${ROOT}/ветка`, hidden: false },
        { name: 'цикл', path: `${ROOT}/цикл`, hidden: false, canonical: real },
        { name: 'двойник', path: `${ROOT}/двойник`, hidden: false, canonical: `${real}/ветка` },
      ],
      total: 3,
      truncated: false,
      hiddenSkipped: 0,
    });
    const rows = treeRows(state);
    expect(rows.map((row) => row.name)).toEqual(['дерево', 'ветка', 'цикл', 'двойник']);
    expect(rows[2]).toMatchObject({ loop: true, expanded: false, childCount: 0 });
    expect(rows[2].path, 'путь петли переписан на предка').toBe(`${ROOT}/цикл`);
    // Ссылка на соседа петлёй не становится: цель стоит вне текущей ветки, и детей
    // у неё смотреть можно.
    expect(rows[1].loop).toBe(false);
    expect(rows[3].loop).toBe(false);
  });

  /// Петля смыкается не только на корне: `ветка/назад` -> `ветка`. Ветка к этому
  /// моменту прочитана, поэтому её реальный путь уже известен из ответа узла.
  it('петля на середине ветки ловится по ответу самого узла', () => {
    const ветка = `${ROOT}/ветка`;
    const state = receiveLevel(expandNode(opened(['ветка']), ветка).state, ветка, {
      path: ветка,
      canonical: ветка,
      dirs: [{ name: 'назад', path: `${ветка}/назад`, hidden: false, canonical: ветка }],
      total: 1,
      truncated: false,
      hiddenSkipped: 0,
    });
    const rows = treeRows(state);
    expect(rows.map((row) => row.name)).toEqual(['дерево', 'ветка', 'назад']);
    expect(rows[2]).toMatchObject({ loop: true, depth: 2, childCount: 0 });
    expect(rows[1]).toMatchObject({ loop: false, expanded: true, childCount: 1 });
  });

  /// Переименование меняет и реальный путь узла. `canonical` обязан уехать за ним
  /// синхронно на обеих сторонах: если предок переименован, а цель ссылки осталась
  /// старой (или наоборот), совпадение пропадает, и строка-петля снова получает
  /// треугольник.
  it('правка переименования сохраняет опознание петли', () => {
    const ветка = `${ROOT}/ветка`;
    const loaded = receiveLevel(expandNode(opened(['ветка']), ветка).state, ветка, {
      path: ветка,
      canonical: ветка,
      dirs: [{ name: 'назад', path: `${ветка}/назад`, hidden: false, canonical: ветка }],
      total: 1,
      truncated: false,
      hiddenSkipped: 0,
    });
    expect(treeRows(loaded).map((row) => row.loop)).toEqual([false, false, true]);
    const moved = `${ROOT}/ветка-новая`;
    const { state: patched } = patchTree(loaded, patch({ renamed: [{ from: ветка, to: moved }] }));
    const rows = treeRows(patched);
    expect(rows.map((row) => row.name)).toEqual(['дерево', 'ветка-новая', 'назад']);
    expect(rows[2].path, 'путь петли не уехал за переименованием').toBe(`${moved}/назад`);
    expect(rows[2].loop, 'после переименования петля перестала быть петлёй').toBe(true);
    expect(rows[2].childCount).toBe(0);
  });

  it('два симлинка на одну ветку держат детей в каждой ветке', () => {
    const левая = `${ROOT}/левая`;
    const правая = `${ROOT}/правая`;
    const цель = `${ROOT}/цель`;
    const link = (parent: string) => ({ path: parent, canonical: parent, dirs: [{ name: 'ссылка', path: цель, hidden: false }], total: 1, truncated: false, hiddenSkipped: 0 });
    const state = opened(['левая', 'правая']);
    const left = receiveLevel(expandNode(state, левая).state, левая, link(левая));
    // Общий узел прочитан один раз: обе ветки указывают на `цель`, и обход не имеет
    // права «потратить» её детей на первую ветку.
    const shared = receiveLevel(expandNode(left, цель).state, цель, { path: цель, canonical: цель, dirs: [child(цель, 'лист')], total: 1, truncated: false, hiddenSkipped: 0 });
    const right = receiveLevel(expandNode(shared, правая).state, правая, link(правая));
    expect(treeRows(right).map((row) => row.name)).toEqual([
      'дерево', 'левая', 'ссылка', 'лист', 'правая', 'ссылка', 'лист',
    ]);
    expect(treeRows(right).map((row) => row.depth)).toEqual([0, 1, 2, 3, 1, 2, 3]);
    // Общий узел в двух разных ветках — не петля: `branch` содержит только текущую
    // ветку, иначе вторая «ссылка» потеряла бы детей.
    expect(treeRows(right).map((row) => row.loop)).toEqual([false, false, false, false, false, false, false]);
  });

  it('переименование корня ведёт дерево за ним без перечитывания', () => {
    const path = `${ROOT}/ветка`;
    const state = receiveLevel(expandNode(opened(['ветка']), path).state, path, level(path, ['лист']));
    const moved = '/tmp/новое-имя';
    const { state: patched, load } = patchTree(state, patch({ renamed: [{ from: ROOT, to: moved }] }));
    expect(load, 'корень — тот же узел, перечитывать нечего').toEqual([]);
    expect(patched.root).toBe(moved);
    expect(patched.nodes[ROOT], 'старое написание корня осталось в состоянии').toBeUndefined();
    expect(treeRows(patched).map((row) => row.name)).toEqual(['новое-имя', 'ветка', 'лист']);
    expect(patched.nodes[`${moved}/ветка`]?.status).toBe('ready');
  });

  it('правка после задачи ведёт поддеревья за переименованным узлом', () => {
    const path = `${ROOT}/ветка`;
    const state = receiveLevel(expandNode(opened(['ветка']), path).state, path, level(path, ['лист']));
    const renamed = `${ROOT}/привет`;
    const { state: patched, load } = patchTree(state, patch({ renamed: [{ from: path, to: renamed }] }));
    expect(load).toEqual([]);
    // Узлов для детей ещё нет — они появятся при раскрытии; важна запись в списке
    // переименованного узла: её путь читается командой дерева.
    expect(Object.keys(patched.nodes).sort()).toEqual([ROOT, renamed]);
    expect(patched.nodes[renamed]).toMatchObject({ name: 'привет', status: 'ready' });
    expect(patched.nodes[renamed]?.dirs[0]).toMatchObject({ name: 'лист', path: `${renamed}/лист` });
    expect(treeRows(patched).map((row) => row.name)).toEqual(['дерево', 'привет', 'лист']);
  });

  it('правка на Windows-разделителе склеивает путь тем же разделителем', () => {
    const root = 'C:\\Users\\a\\дерево';
    const state = receiveLevel(setRoot(emptyTree(), root).state, root, {
      path: root,
      canonical: root,
      dirs: [{ name: 'ветка', path: `${root}\\ветка`, hidden: false }],
      total: 1,
      truncated: false,
      hiddenSkipped: 0,
    });
    // `to` приходит из слоя задач с нативными разделителями; склейка через `/`
    // дала бы путь, которого `tree.rs` не найдёт.
    const moved = `${root}\\привет`;
    const { state: patched } = patchTree(state, patch({ renamed: [{ from: `${root}/ветка`, to: moved }] }));
    const row = treeRows(patched).find((item) => item.depth === 1);
    expect(row).toMatchObject({ name: 'привет', path: moved });
    expect(row?.path).not.toContain('/');
    expect(patched.nodes[root]?.dirs[0]?.path).toBe(moved);
  });

  it('правка снимает удалённый узел вместе с поддеревом', () => {
    const path = `${ROOT}/ветка`;
    const state = receiveLevel(expandNode(opened(['ветка', 'сосед']), path).state, path, level(path, ['лист']));
    // Удалённый узел мог быть и раскрыт: его дети-узлы обязаны уйти вместе с ним.
    const leaf = `${path}/лист`;
    const deeper = receiveLevel(expandNode(state, leaf).state, leaf, level(leaf, ['нижний']));
    expect(Object.keys(deeper.nodes).sort()).toEqual([ROOT, leaf, path].sort());
    const { state: patched, load } = patchTree(deeper, patch({ removed: [path] }));
    expect(load).toEqual([]);
    expect(Object.keys(patched.nodes).sort(), 'дети удалённого узла остались висеть').toEqual([ROOT]);
    expect(treeRows(patched).map((row) => row.name)).toEqual(['дерево', 'сосед']);
    expect(patched.nodes[ROOT]?.total, 'счётчик узла не пересчитан после удаления').toBe(1);
  });

  it('узлы находят по чужому написанию пути', () => {
    const root = 'C:\\Users\\a\\дерево';
    const ветка = `${root}\\ветка`;
    const winLevel = (path: string, names: string[]): TreeLevel => ({
      path,
      canonical: path,
      dirs: names.map((name) => ({ name, path: `${path}\\${name}`, hidden: false })),
      total: names.length,
      truncated: false,
      hiddenSkipped: 0,
    });
    const first = receiveLevel(setRoot(emptyTree(), root).state, root, winLevel(root, ['ветка']));
    const opened = expandNode(first, ветка);
    // Ответ мог прийти косой чертой (путь склеила панель) и с лишним разделителем:
    // узел тот же, второго списка на экране не появляется.
    const answered = receiveLevel(opened.state, 'C:/Users/a/дерево/ветка', winLevel(ветка, ['лист']));
    const doubled = receiveLevel(answered, 'C:\\Users\\a\\дерево//ветка', winLevel(ветка, ['лист', 'ещё']));
    expect(Object.keys(doubled.nodes).sort()).toEqual([root, ветка].sort());
    expect(doubled.nodes[ветка]).toMatchObject({ status: 'ready' });
    expect(treeRows(doubled).map((row) => row.name)).toEqual(['дерево', 'ветка', 'лист', 'ещё']);
  });

  it('перечитывание неизвестного узла создаёт его свёрнутым', () => {
    const path = `${ROOT}/ветка`;
    const again = refreshNode(opened(['ветка']), path);
    expect(again.load).toEqual([path]);
    expect(again.state.nodes[path], 'узла не было — дерево не должно само его разворачивать').toMatchObject({
      status: 'loading',
      expanded: false,
    });
  });

  it('цепочка раскрывает свёрнутый корень', () => {
    const state = collapseNode(opened(['ветка']), ROOT);
    const fresh = revealPath(state, `${ROOT}/создан-после-чтения`);
    expect(fresh.load).toEqual([ROOT]);
    expect(fresh.state.nodes[ROOT], 'корень остался свёрнут — новой строки не видно').toMatchObject({
      status: 'loading',
      expanded: true,
      dirs: [],
    });
  });

  it('цепочка раскрывает свёрнутого родителя', () => {
    const ветка = `${ROOT}/ветка`;
    const loaded = receiveLevel(expandNode(opened(['ветка']), ветка).state, ветка, level(ветка, ['лист']));
    const state = collapseNode(loaded, ветка);
    const fresh = revealPath(state, `${ветка}/создан-после-чтения`);
    expect(fresh.load).toEqual([ветка]);
    expect(fresh.state.nodes[ветка], 'родитель остался свёрнут — новой строки не видно').toMatchObject({
      status: 'loading',
      expanded: true,
      dirs: [],
    });
  });

  it('без узла корня цепочка останавливается', () => {
    // Состояние рассогласовано: корень назван, узла под ним нет.
    const state: DirTreeState = { root: ROOT, nodes: {} };
    expect(revealPath(state, `${ROOT}/ветка`)).toEqual({ state, load: [] });
  });

  it('правка снимает узлы по границе имени, а не по подстроке', () => {
    const ветка = `${ROOT}/ветка`;
    const state = receiveLevel(expandNode(opened(['ветка', 'ветка-ещё']), ветка).state, ветка, level(ветка, ['лист']));
    // Пустой путь в списке удалённых не должен съесть всё дерево.
    const { state: patched, load } = patchTree(state, patch({ removed: [ветка, ''] }));
    expect(load).toEqual([]);
    expect(Object.keys(patched.nodes).sort()).toEqual([ROOT]);
    expect(treeRows(patched).map((row) => row.name), 'сосед по префиксу имени пропал вместе с узлом').toEqual([
      'дерево',
      'ветка-ещё',
    ]);
  });

  it('правка на Windows-разделителе переводит и вложенные узлы', () => {
    const root = 'C:\\Users\\a\\дерево';
    const dirs = (path: string, names: string[]): TreeLevel => ({
      path,
      canonical: path,
      dirs: names.map((name) => ({ name, path: `${path}\\${name}`, hidden: false })),
      total: names.length,
      truncated: false,
      hiddenSkipped: 0,
    });
    const ветка = `${root}\\ветка`;
    const лист = `${ветка}\\лист`;
    const first = expandNode(receiveLevel(setRoot(emptyTree(), root).state, root, dirs(root, ['ветка'])), ветка);
    const second = expandNode(receiveLevel(first.state, ветка, dirs(ветка, ['лист'])), лист);
    const state = receiveLevel(second.state, лист, dirs(лист, ['глубже']));
    const moved = `${root}\\привет`;
    // Правщик отдаёт `from` косой чертой, обходчик — обратной: склейка обязана
    // остаться в написании пути, иначе узел станет недостижим для чтения.
    const { state: patched } = patchTree(state, patch({ renamed: [{ from: `${root}/ветка`, to: moved }] }));
    expect(Object.keys(patched.nodes).sort()).toEqual([moved, `${moved}\\лист`, root].sort());
    expect(treeRows(patched).map((row) => row.path)).toEqual([
      root,
      moved,
      `${moved}\\лист`,
      `${moved}\\лист\\глубже`,
    ]);
    expect(treeRows(patched).map((row) => row.name)).toEqual(['дерево', 'привет', 'лист', 'глубже']);
    expect(patched.nodes[moved]?.dirs[0]?.path).toBe(`${moved}\\лист`);
  });

  it('удаление корня перечитывает дерево заново', () => {
    const state = opened(['ветка']);
    const { state: patched, load } = patchTree(state, patch({ removed: [`${ROOT}/ветка`, ROOT] }));
    expect(load).toEqual([ROOT]);
    expect(patched.nodes[ROOT]).toMatchObject({ status: 'loading', expanded: true, dirs: [] });
    expect(treeRows(patched).map((row) => row.name)).toEqual(['дерево']);
  });

  it('правка без корня не заводит узла с пустым путём', () => {
    const state = emptyTree();
    expect(patchTree(state, patch({ removed: ['/tmp'] })), 'чтение каталога «» вместо правки').toEqual({
      state,
      load: [],
    });
  });
});

describe('перечитывание дерева (галка скрытых и Ctrl+R)', () => {
  it('списки снимаются, читаются только раскрытые узлы', () => {
    const branch = `${ROOT}/ветка`;
    // Ветка прочитана с устаревшими плашками и отказом: перечитывание обязано снять
    // их вместе со списком, иначе «ещё 40» висело бы над новым ответом.
    const openedState = receiveLevel(
      expandNode(opened(['ветка', 'другая']), branch).state,
      branch,
      level(branch, ['глубже'], { total: 40, truncated: true, hiddenSkipped: 5 }),
    );
    const { state: reloaded, load } = reloadTree(openedState);
    expect(load, 'порядок заказов детерминирован: как заходили в узлы').toEqual([ROOT, branch]);
    expect(reloaded.nodes[ROOT]).toMatchObject({
      status: 'loading',
      expanded: true,
      dirs: [],
      total: 0,
      truncated: false,
      hiddenSkipped: 0,
      error: '',
    });
    expect(reloaded.nodes[branch]).toMatchObject({
      status: 'loading',
      expanded: true,
      dirs: [],
      total: 0,
      truncated: false,
      hiddenSkipped: 0,
    });
    // Строки старого чтения не должны пережить заказ нового: под старой галкой
    // скрытые ветки показаны быть не могут.
    expect(treeRows(reloaded).map((row) => row.name)).toEqual(['дерево']);
  });

  it('свёрнутый узел дочитывается по клику, а не при перечитывании', () => {
    const branch = `${ROOT}/ветка`;
    const collapsed = collapseNode(
      receiveLevel(expandNode(opened(['ветка']), branch).state, branch, level(branch, ['глубже'])),
      branch,
    );
    const { state: reloaded, load } = reloadTree(collapsed);
    expect(load, 'обход всей известной глубины вместо одного экрана').toEqual([ROOT]);
    expect(reloaded.nodes[branch]).toMatchObject({ status: 'idle', expanded: false, dirs: [], total: 0 });
    expect(expandNode(reloaded, branch).load).toEqual([branch]);
  });

  it('отказ узла снимается вместе со списком', () => {
    const broken = failNode(opened(['ветка']), ROOT, 'отказано в доступе');
    expect(treeRows(broken)[0]).toMatchObject({ status: 'error', error: 'отказано в доступе' });
    const { state: reloaded, load } = reloadTree(broken);
    expect(load).toEqual([ROOT]);
    expect(reloaded.nodes[ROOT]).toMatchObject({ status: 'loading', error: '', dirs: [] });
  });

  it('пустое дерево перечитывание не трогает', () => {
    expect(reloadTree(emptyTree())).toEqual({ state: { root: '', nodes: {} }, load: [] });
  });
});
