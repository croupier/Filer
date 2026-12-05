import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TreeDir, TreeLevel } from '../lib/files';
import { emptyPatch, type SearchPatch } from '../lib/searchPatch';
import { DirTree } from './DirTree';

const mocks = vi.hoisted(() => ({ treeChildren: vi.fn() }));

/// Дерево читается только через `tree_children`, и этот вызов здесь граница:
/// форма аргументов проверяется на панели (см. `files.test.ts`), а поведение
/// дерева — на контракте вызова.
vi.mock('../lib/files', () => ({ treeChildren: mocks.treeChildren }));

const ROOT = '/tmp/дерево';

const dir = (parent: string, name: string): TreeDir => ({
  name,
  path: `${parent}/${name}`,
  hidden: name.startsWith('.'),
});

const level = (path: string, names: string[], extra: Partial<TreeLevel> = {}): TreeLevel => ({
  path,
  canonical: path,
  dirs: names.map((name) => dir(path, name)),
  total: names.length,
  truncated: false,
  hiddenSkipped: 0,
  ...extra,
});

const patch = (over: Partial<SearchPatch>) => ({ ...emptyPatch(), ...over });

type TreeProps = Parameters<typeof DirTree>[0];

function treeProps(over: Partial<TreeProps> = {}): TreeProps {
  return {
    root: ROOT,
    showHidden: false,
    onPick: vi.fn(),
    onClose: vi.fn(),
    onLog: vi.fn(),
    ...over,
  };
}

/// Сервер обхода: карта «путь → имена детей», всё остальное — пустые уровни.
function serve(map: Record<string, string[]>) {
  mocks.treeChildren.mockImplementation(
    (path: string) => Promise.resolve(level(path, map[path] ?? [])) as Promise<TreeLevel>,
  );
}

function renderTree(over: Partial<TreeProps> = {}) {
  const props = treeProps(over);
  /// Приложение живёт под `StrictMode` (`main.tsx`), и двойной проход эффектов —
  /// проверяемое поведение, а не деталь окружения.
  const view = render(
    <StrictMode>
      <DirTree {...props} />
    </StrictMode>,
  );
  /// Перерисовка держит те же шпионы: иначе проверка `onLog` смотрит на замыкание,
  /// которое компонент уже не использует.
  const withProps = (next: Partial<TreeProps>) => {
    Object.assign(props, next);
    view.rerender(
      <StrictMode>
        <DirTree {...props} />
      </StrictMode>,
    );
    return props;
  };
  return { view, props, withProps };
}

const shell = () => document.querySelector<HTMLElement>('[data-tree-shell]')!;
const rowsOf = () => Array.from(document.querySelectorAll<HTMLElement>('[data-tree-row]'));
const names = () => rowsOf().map((row) => row.querySelector('[data-tree-name]')?.textContent ?? '');
const rowOf = (path: string) => document.querySelector<HTMLElement>(`[data-tree-row="${path}"]`);
const toggleOf = (path: string) => document.querySelector<HTMLElement>(`[data-tree-toggle="${path}"]`);
const cursorOf = () => document.querySelector<HTMLElement>('[data-tree-row][data-cursor]')?.getAttribute('data-tree-row') ?? '';

beforeEach(() => {
  mocks.treeChildren.mockReset();
});

describe('дерево каталогов в панели (TC 2.9, Ctrl+F8)', () => {
  it('корень читается при открытии ровно один раз', async () => {
    serve({ [ROOT]: ['ветка', '.скрытая'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', '.скрытая']));
    expect(mocks.treeChildren).toHaveBeenCalledWith(ROOT, false);
    expect(mocks.treeChildren).toHaveBeenCalledTimes(1);
    // Скрытость видна и как флаг строки, и как её стиль: GUI-контур ищет узлы по флагу.
    expect(rowOf(`${ROOT}/.скрытая`)?.hasAttribute('data-tree-hidden'), 'скрытая ветка не помечена').toBe(true);
    expect(rowOf(`${ROOT}/.скрытая`)?.className).toContain('text-slate-500');
    expect(rowOf(`${ROOT}/ветка`)?.hasAttribute('data-tree-hidden')).toBe(false);
  });

  it('перерисовка того же корня не заказаывает повторного чтения', async () => {
    serve({ [ROOT]: ['ветка'] });
    const { withProps } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    // Тот же каталог в новых пропсах: `setRoot` обязан распознать корень и не
    // заказывать чтение второй раз.
    withProps({});
    act(() => undefined);
    expect(mocks.treeChildren).toHaveBeenCalledTimes(1);
  });

  it('без каталога дерево молчит и не заказывает чтения', () => {
    serve({});
    renderTree({ root: '' });
    expect(mocks.treeChildren).not.toHaveBeenCalled();
    expect(names(), 'строк нет, пока нечего показывать').toEqual([]);
    expect(shell().textContent).toContain('каталог не открыт');
    expect(document.querySelector('[data-tree-root]')?.textContent).toBe('каталог не открыт');
    // Подпись зоны не может оставаться пустой: по ней GUI-контур различает дерево.
    expect(screen.getByRole('tree')).toHaveAttribute('aria-label', 'Дерево каталогов без каталога');
  });

  it('пустое дерево гасит стрелки и Enter, не вызывая выбор', () => {
    serve({});
    const { props } = renderTree({ root: '' });
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter']) {
      const handled = fireEvent.keyDown(shell(), { key });
      expect(handled, `${key} обязан гаситься, а не крутить страницу`).toBe(false);
    }
    expect(props.onPick).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(mocks.treeChildren).not.toHaveBeenCalled();
  });

  it('правка без каталога не заказывает чтения пустого пути', () => {
    serve({});
    const { withProps } = renderTree({ root: '' });
    withProps({ patch: { patch: patch({ removed: [ROOT] }), token: 3 } });
    act(() => undefined);
    expect(mocks.treeChildren, 'чтение каталога «» вместо дерева').not.toHaveBeenCalled();
  });

  it('дерево получает фокус, остаётся целью переключения панелей и подписана его зона', () => {
    serve({ [ROOT]: ['ветка'] });
    renderTree();
    expect(document.activeElement).toBe(shell());
    expect(shell().hasAttribute('data-panel-focus')).toBe(true);
    // Подписи нужны живому GUI-контуру: без `aria-label` и строки состояния
    // проверка «дерево открыто» превращается в поиск по косвенным признакам.
    expect(screen.getByRole('tree')).toHaveAttribute('aria-label', `Дерево каталогов ${ROOT}`);
    expect(document.querySelector('[data-tree-root]')?.textContent).toBe(ROOT);
    const wrap = shell().parentElement!;
    expect(wrap.textContent).toContain('дерево каталогов');
    expect(wrap.textContent).toContain('Esc — список файлов');
  });

  it('треугольник читает уровень и раскрывает ветку', async () => {
    serve({ [ROOT]: ['ветка'], [`${ROOT}/ветка`]: ['глубже'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    // Прочитанный уровень — 2 строки; у нераскрытой ветки треугольник виден, и её
    // строка уже сдвинута на уровень.
    expect(document.querySelector('[data-tree-count]')?.textContent).toContain('строк: 2');
    expect(rowOf(`${ROOT}/ветка`)?.getAttribute('aria-expanded'), 'дети ещё не читаны — узел свёрнут').toBe('false');
    expect(toggleOf(`${ROOT}/ветка`)?.className).not.toContain('invisible');
    expect(rowOf(`${ROOT}/ветка`)?.style.paddingLeft).toBe('19px');
    expect(toggleOf(`${ROOT}/ветка`)?.getAttribute('aria-label')).toBe('развернуть узел');
    expect(shell().textContent, 'детей полно — подсказки про пустоту нет').not.toContain('нет подкаталогов');
    fireEvent.click(toggleOf(`${ROOT}/ветка`)!);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'глубже']));
    expect(mocks.treeChildren).toHaveBeenLastCalledWith(`${ROOT}/ветка`, false);
    expect(rowOf(`${ROOT}/ветка`)?.getAttribute('aria-expanded')).toBe('true');
    expect(toggleOf(`${ROOT}/ветка`)?.getAttribute('aria-label'), 'доступное имя нужно живому GUI-контуру').toBe('свернуть узел');
    expect(toggleOf(`${ROOT}/ветка`)?.querySelector('.rotate-90')).not.toBeNull();
    expect(rowOf(`${ROOT}/ветка/глубже`)?.getAttribute('aria-level')).toBe('3');
    expect(rowOf(`${ROOT}/ветка/глубже`)?.style.paddingLeft).toBe('32px');
  });

  it('клик по строке переставляет курсор, но не открывает каталог', async () => {
    serve({ [ROOT]: ['ветка', 'другая'] });
    const { props } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'другая']));
    fireEvent.click(rowOf(`${ROOT}/другая`)!);
    expect(cursorOf()).toBe(`${ROOT}/другая`);
    expect(props.onPick).not.toHaveBeenCalled();
    expect(mocks.treeChildren).toHaveBeenCalledTimes(1);
  });

  it('двойной клик и Enter отдают выбор панели', async () => {
    serve({ [ROOT]: ['ветка'] });
    const { props } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.doubleClick(rowOf(`${ROOT}/ветка`)!);
    expect(props.onPick).toHaveBeenCalledWith(`${ROOT}/ветка`);
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorOf()).toBe(`${ROOT}/ветка`);
    fireEvent.keyDown(shell(), { key: 'Enter' });
    expect(props.onPick).toHaveBeenLastCalledWith(`${ROOT}/ветка`);
  });

  it('Esc возвращает список файлов', async () => {
    serve({ [ROOT]: ['ветка'] });
    const { props } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.keyDown(shell(), { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('стрелки ведут по строкам: вправо — вход, влево — сворачивание и родитель', async () => {
    serve({ [ROOT]: ['ветка'], [`${ROOT}/ветка`]: ['глубже'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    expect(cursorOf(), 'курсор стартует на корне').toBe(ROOT);
    fireEvent.keyDown(shell(), { key: 'ArrowRight' });
    expect(cursorOf(), 'раскрытый корень — шаг к первому ребёнку').toBe(`${ROOT}/ветка`);
    fireEvent.keyDown(shell(), { key: 'ArrowRight' });
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'глубже']));
    expect(cursorOf(), 'раскрытие не уводит курсор с узла').toBe(`${ROOT}/ветка`);
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorOf()).toBe(`${ROOT}/ветка/глубже`);
    fireEvent.keyDown(shell(), { key: 'ArrowLeft' });
    expect(cursorOf(), 'у листа нет детей — курсор уходит к родителю').toBe(`${ROOT}/ветка`);
    fireEvent.keyDown(shell(), { key: 'ArrowLeft' });
    expect(names()).toEqual(['дерево', 'ветка']);
    fireEvent.keyDown(shell(), { key: 'ArrowLeft' });
    expect(cursorOf()).toBe(ROOT);
  });

  it('стрелки не уводят курсор за конец списка', async () => {
    serve({ [ROOT]: ['ветка'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorOf()).toBe(`${ROOT}/ветка`);
    fireEvent.keyDown(shell(), { key: 'ArrowUp' });
    fireEvent.keyDown(shell(), { key: 'ArrowUp' });
    fireEvent.keyDown(shell(), { key: 'ArrowUp' });
    expect(cursorOf()).toBe(ROOT);
  });

  it('влево на свёрнутом соседе курсор уходит к родителю, а не к предыдущей строке', async () => {
    serve({ [ROOT]: ['ветка', 'целая'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'целая']));
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorOf()).toBe(`${ROOT}/целая`);
    fireEvent.keyDown(shell(), { key: 'ArrowLeft' });
    expect(cursorOf(), 'сосед той же глубины — не родитель').toBe(ROOT);
  });

  it('вправо на пустой раскрытой ветке курсор не перепрыгивает на соседа', async () => {
    serve({ [ROOT]: ['ветка', 'целая'], [`${ROOT}/ветка`]: [] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'целая']));
    fireEvent.click(toggleOf(`${ROOT}/ветка`)!);
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenCalledTimes(2));
    // Конец чтения: у ветки нет детей, и треугольника с `aria-expanded` тоже нет.
    await waitFor(() => expect(rowOf(`${ROOT}/ветка`)?.hasAttribute('aria-expanded')).toBe(false));
    expect(toggleOf(`${ROOT}/ветка`)?.className, 'пустая ветка не зовёт раскрывать').toContain('invisible');
    expect(cursorOf()).toBe(`${ROOT}/ветка`);
    fireEvent.keyDown(shell(), { key: 'ArrowRight' });
    expect(cursorOf(), 'раскрывать нечего — курсор держится на узле').toBe(`${ROOT}/ветка`);
  });

  it('плюс и минус раскрывают и сворачивают узел под курсором', async () => {
    serve({ [ROOT]: ['ветка'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.keyDown(shell(), { key: '-' });
    expect(names()).toEqual(['дерево']);
    expect(mocks.treeChildren, 'сворачивание чтения не заказаёт').toHaveBeenCalledTimes(1);
    fireEvent.keyDown(shell(), { key: '+' });
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    expect(mocks.treeChildren, 'прочитанный узел раскрывается без повтора').toHaveBeenCalledTimes(1);
  });

  it('F2 перечитывает узел под курсором', async () => {
    serve({ [ROOT]: ['ветка'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.keyDown(shell(), { key: 'F2' });
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenCalledTimes(2));
    expect(mocks.treeChildren).toHaveBeenLastCalledWith(ROOT, false);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
  });

  it('Ctrl+R перечитывает раскрытые узлы, а не всё дерево', async () => {
    serve({ [ROOT]: ['ветка', 'тихая'], [`${ROOT}/ветка`]: ['глубже'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'тихая']));
    fireEvent.click(toggleOf(`${ROOT}/ветка`)!);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'глубже', 'тихая']));
    expect(mocks.treeChildren).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(shell(), { key: 'r', ctrlKey: true });
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenCalledTimes(4));
    const paths = mocks.treeChildren.mock.calls.map((call) => call[0]);
    expect(paths, 'свёрнутая «тихая» не читается').toEqual([ROOT, `${ROOT}/ветка`, ROOT, `${ROOT}/ветка`]);
  });

  it('исчезновение строки с курсором возвращает курсор на первую строку', async () => {
    serve({ [ROOT]: ['ветка'], [`${ROOT}/ветка`]: ['лист'] });
    const { withProps } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.click(toggleOf(`${ROOT}/ветка`)!);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'лист']));
    fireEvent.click(rowOf(`${ROOT}/ветка/лист`)!);
    expect(cursorOf(), 'клик по строке не переставил курсор').toBe(`${ROOT}/ветка/лист`);
    // Правка после задачи снимает строку, на которой стоит курсор: курсор обязан
    // сесть на первую видимую, иначе стрелки висят без цели до первого клика мышью.
    withProps({ patch: { patch: patch({ removed: [`${ROOT}/ветка`] }), token: 3 } });
    await waitFor(() => expect(names()).toEqual(['дерево']));
    expect(rowsOf().filter((row) => row.hasAttribute('data-cursor'))).toHaveLength(1);
    expect(cursorOf(), 'курсор повис на снятой строке').toBe(ROOT);
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorOf(), 'на единственной строке курсор ушёл').toBe(ROOT);
  });

  it('кнопка перечитывания делает то же, что Ctrl+R', async () => {
    serve({ [ROOT]: ['ветка'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    // Фокус уводим заранее: при монтировании дерево уже его получает, и сверка
    // после клика на незаблокированном элементе прошла бы и без возврата фокуса
    // (замер 06.12.2026 — так переживал мутант без `focus()` в `reloadAll`).
    document.querySelector<HTMLElement>('[data-tree-close]')!.focus();
    expect(document.activeElement, 'фокус не сошёл с дерева до клика').not.toBe(shell());
    fireEvent.click(document.querySelector('[data-tree-refresh]')!);
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenCalledTimes(2));
    expect(document.activeElement, 'фокус возвращается на дерево').toBe(shell());
  });

  it('кнопка закрытия отдаёт команду панели', async () => {
    serve({ [ROOT]: ['ветка'] });
    const { props } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.click(document.querySelector('[data-tree-close]')!);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('галка скрытых перечитывает раскрытые узлы с новым аргументом', async () => {
    serve({ [ROOT]: ['ветка'], [`${ROOT}/ветка`]: ['глубже'] });
    const { withProps } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.click(toggleOf(`${ROOT}/ветка`)!);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'глубже']));
    withProps({ showHidden: true });
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenLastCalledWith(`${ROOT}/ветка`, true));
    expect(mocks.treeChildren.mock.calls.map((call) => call[0])).toEqual([
      ROOT,
      `${ROOT}/ветка`,
      ROOT,
      `${ROOT}/ветка`,
    ]);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'глубже']));
  });

  it('ответ прежнего перечитывания не попадает в узел', async () => {
    const first = { resolve: (_: TreeLevel) => {} };
    mocks.treeChildren
      .mockImplementationOnce(
        () => new Promise<TreeLevel>((resolve) => { first.resolve = resolve; }) as Promise<TreeLevel>,
      )
      .mockImplementation(
        (path: string, hidden: boolean) =>
          Promise.resolve(hidden ? level(path, ['новая']) : level(path, ['старая'])) as Promise<TreeLevel>,
      );
    const { withProps } = renderTree();
    withProps({ showHidden: true });
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(names()).toEqual(['дерево', 'новая']));
    act(() => {
      first.resolve(level(ROOT, ['старая']));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(names(), 'поздний ответ снятой галки').toEqual(['дерево', 'новая']);
  });

  it('отказ прежнего перечитывания не пишет ошибку в узел', async () => {
    const first = { reject: (_: unknown) => {} };
    mocks.treeChildren
      .mockImplementationOnce(
        () => new Promise<TreeLevel>((_resolve, reject) => { first.reject = reject; }) as Promise<TreeLevel>,
      )
      .mockImplementation(
        (path: string) => Promise.resolve(level(path, ['новая'])) as Promise<TreeLevel>,
      );
    const { withProps } = renderTree();
    withProps({ showHidden: true });
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(names()).toEqual(['дерево', 'новая']));
    act(() => {
      first.reject(new Error('поздний отказ'));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(rowOf(ROOT)?.textContent, 'старый отказ не должен прерывать свежее чтение').not.toContain('поздний отказ');
    expect(names()).toEqual(['дерево', 'новая']);
  });

  it('узел, попавший в дерево дважды, остаётся двумя строками', async () => {
    // Симлинк на предка — на Windows это «Application Data»: `tree.rs` отдаёт его как
    // каталог. Обход не спускается во второй вход (иначе список расходится
    // бесконечно), а ключ строки различает входы (иначе React показал бы одну строку).
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    mocks.treeChildren.mockImplementation(
      (path: string) =>
        Promise.resolve(
          path === ROOT
            ? level(path, ['ветка'], { total: 40, truncated: true, hiddenSkipped: 5 })
            : { path, canonical: path, dirs: [{ name: 'цикл', path: ROOT, hidden: false }], total: 1, truncated: false, hiddenSkipped: 0 },
        ) as Promise<TreeLevel>,
    );
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.click(toggleOf(`${ROOT}/ветка`)!);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'цикл']));
    expect(rowsOf(), 'оба входа в корень видны').toHaveLength(3);
    expect(new Set(rowsOf().map((row) => row.getAttribute('data-tree-key'))).size).toBe(3);
    // Ключ строки, а не путь: путь у петли общий с предком, и React иначе выбросил
    // бы вторую строку с предупреждением о дубликате.
    expect(warn.mock.calls.flat().map(String).join(' '), 'дубликат ключа в списке строк').not.toContain('same key');
    warn.mockRestore();
    // Курсор один: по пути он попал бы на обе строки сразу.
    expect(rowsOf().filter((row) => row.hasAttribute('data-cursor'))).toHaveLength(1);
    // Плашки предка не переносятся на петлю: детей у строки нет.
    expect(rowOf(ROOT)?.querySelector('[data-tree-truncated]'), 'предок потерял плашку потолка').not.toBeNull();
    const loopRow = rowsOf()[2]!;
    expect(loopRow.getAttribute('data-tree-row'), 'строка петли ведёт в предка').toBe(ROOT);
    expect(loopRow.querySelector('[data-tree-truncated]'), 'петля повторяет плашку предка').toBeNull();
    expect(loopRow.querySelector('[data-tree-hidden-skipped]'), 'петля повторяет плашку сокрытых').toBeNull();
    expect(loopRow.getAttribute('aria-expanded'), 'петля не может ни раскрыться, ни свернуться').toBeNull();
    expect(loopRow.querySelector('[data-tree-toggle]')?.hasAttribute('disabled'), 'у петли есть рабочий треугольник').toBe(true);
    expect(rowOf(ROOT)?.querySelector('[data-tree-toggle]')?.hasAttribute('disabled'), 'треугольник предка пропал').toBe(false);
    // Стрелки ведут курсор по строкам, а не по путям: вниз от «ветки» — петля.
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorOf(), 'клавиша возврата курсора прыгнула на предка').toBe(ROOT);
    expect(rowsOf().findIndex((row) => row.hasAttribute('data-cursor')), 'подсветка ушла с петли').toBe(2);
    // Прокрутка идёт по тому же ключу: по пути цель прокрутки совпала бы с предком.
    expect(scrollSpy.mock.instances.at(-1), 'прокрутка повела курсор к предку').toBe(rowsOf()[2]);
    // Раскрытие и сворачивание на петле гасятся: общий узел — сам предок.
    // Клавиши проверяются по одной, а не «сначала все, потом сверка»: свернув
    // корень, предыдущая клавиша снимает строку петли, курсор падает на предка,
    // и следующая же клавиша восстановила бы список (замер 06.12.2026 — так
    // пакетный цикл пропускал мутанта без гейта у `-`).
    for (const key of ['+', '=', 'ArrowRight', '-', '_']) {
      fireEvent.keyDown(shell(), { key });
      expect(names(), `клавиша ${key} тронула детей предка`).toEqual(['дерево', 'ветка', 'цикл']);
      expect(rowsOf()[0]?.getAttribute('aria-expanded'), `предок свернулся через петлю (${key})`).toBe('true');
      expect(rowsOf().findIndex((row) => row.hasAttribute('data-cursor')), `курсор ушёл с петли (${key})`).toBe(2);
      expect(mocks.treeChildren, `петля заказала чтение общего узла (${key})`).toHaveBeenCalledTimes(2);
    }
    scrollSpy.mockRestore();
  });

  it('симлинк на предка с собственным путём остаётся листом', async () => {
    // Форма живого ответа обходчика: у ссылки свой путь, цель лежит в `canonical`.
    // По строке пути петля не видна вовсе, и в GUI на Linux узел получил треугольник,
    // а спуск повторял корень (замер 06.12.2026, `scripts/gui-linux/run.py`).
    const ветка = `${ROOT}/ветка`;
    const цикл = `${ветка}/цикл`;
    mocks.treeChildren.mockImplementation(
      (path: string) =>
        Promise.resolve(
          path === ROOT
            ? level(ROOT, ['ветка'])
            : {
                path,
                // `ветка` — обычный каталог: её реальный путь совпадает с путём
                // строки. Петля — ребёнок, у которого цель указывает на корень.
                canonical: path,
                dirs: [{ name: 'цикл', path: цикл, hidden: false, canonical: ROOT }],
                total: 1,
                truncated: false,
                hiddenSkipped: 0,
              },
        ) as Promise<TreeLevel>,
    );
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.click(toggleOf(ветка)!);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'цикл']));
    const loopRow = rowsOf()[2]!;
    expect(loopRow.getAttribute('data-tree-row'), 'путь петли переписан на предка').toBe(цикл);
    expect(loopRow.getAttribute('aria-expanded'), 'петля числится раскрытой').toBeNull();
    expect(loopRow.querySelector('[data-tree-toggle]')?.hasAttribute('disabled'), 'у петли есть рабочий треугольник').toBe(true);
    // Чтений ровно два: корень и «ветка». Третье означало бы спуск в тот же узел.
    expect(mocks.treeChildren).toHaveBeenCalledTimes(2);
    fireEvent.click(loopRow);
    expect(cursorOf(), 'курсор не встал на петлю').toBe(цикл);
    for (const key of ['+', '=', 'ArrowRight']) {
      fireEvent.keyDown(shell(), { key });
      expect(names(), `клавиша ${key} раскрыла петлю`).toEqual(['дерево', 'ветка', 'цикл']);
      expect(mocks.treeChildren, `петля заказала чтение (${key})`).toHaveBeenCalledTimes(2);
    }
  });

  it('отказ остаётся в строке и перечитывается по F2', async () => {
    mocks.treeChildren.mockRejectedValueOnce(new Error('отказано в доступе'));
    renderTree();
    await waitFor(() => expect(rowOf(ROOT)?.textContent).toContain('отказано в доступе'));
    expect(rowOf(ROOT)?.getAttribute('title'), 'подсказка строки несёт отказ, а не путь').toBe('отказано в доступе');
    expect(names(), 'отказ — не «пустой каталог»').toEqual(['дерево']);
    serve({ [ROOT]: ['ветка'] });
    fireEvent.keyDown(shell(), { key: 'F2' });
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    expect(rowOf(ROOT)?.textContent).not.toContain('отказано в доступе');
  });

  it('плашки о потолке и сокрытых ветках показываются в строке', async () => {
    mocks.treeChildren.mockImplementation(
      (path: string) =>
        Promise.resolve(level(path, ['ветка'], { total: 2500, truncated: true, hiddenSkipped: 30 })) as Promise<TreeLevel>,
    );
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    expect(rowOf(ROOT)?.querySelector('[data-tree-truncated]')?.getAttribute('data-tree-truncated')).toBe('2 499');
    expect(rowOf(ROOT)?.querySelector('[data-tree-hidden-skipped]')?.getAttribute('data-tree-hidden-skipped')).toBe('30');
    expect(rowOf(ROOT)?.querySelector('[data-tree-truncated]')?.textContent).toContain('ещё 2 499');
    // Обычная строка без плашек: иначе «сокрыто 0» висело бы на каждом узле.
    expect(rowOf(`${ROOT}/ветка`)?.querySelector('[data-tree-truncated]')).toBeNull();
    expect(rowOf(`${ROOT}/ветка`)?.querySelector('[data-tree-hidden-skipped]')).toBeNull();
  });

  it('пустой каталог подписан, а читающийся корень крутится', async () => {
    let release: (value: TreeLevel) => void = () => {};
    serve({ [ROOT]: [] });
    mocks.treeChildren.mockImplementationOnce(
      () => new Promise<TreeLevel>((resolve) => { release = resolve; }) as Promise<TreeLevel>,
    );
    renderTree();
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenCalledTimes(1));
    expect(rowOf(ROOT)?.querySelector('.animate-spin'), 'строка корня показывает чтение').not.toBeNull();
    expect(shell().textContent).not.toContain('нет подкаталогов');
    release(level(ROOT, []));
    await waitFor(() => expect(rowOf(ROOT)?.querySelector('.animate-spin')).toBeNull());
    expect(shell().textContent, 'пустое дерево объяснено, а не молчит').toContain('нет подкаталогов');
    fireEvent.keyDown(shell(), { key: 'r', ctrlKey: true });
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenCalledTimes(2));
    expect(names(), 'перечитывание не удваивает строку корня').toEqual(['дерево']);
  });

  it('раскрываемая ветка во время чтения показывает спиннер', async () => {
    let release: (value: TreeLevel) => void = () => {};
    mocks.treeChildren.mockImplementation(
      (path: string) =>
        path === ROOT
          ? (Promise.resolve(level(path, ['ветка'])) as Promise<TreeLevel>)
          : (new Promise<TreeLevel>((resolve) => { release = resolve; }) as Promise<TreeLevel>),
    );
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.click(toggleOf(`${ROOT}/ветка`)!);
    await waitFor(() => expect(rowOf(`${ROOT}/ветка`)?.querySelector('.animate-spin')).not.toBeNull());
    expect(document.querySelector('[data-tree-count]')?.textContent).toContain('строк: 2');
    release(level(`${ROOT}/ветка`, ['глубже']));
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'глубже']));
    expect(rowOf(`${ROOT}/ветка`)?.querySelector('.animate-spin'), 'прочитанный узел перестал крутиться').toBeNull();
  });

  it('курсор прокручивает свою строку в зону видимости', async () => {
    serve({ [ROOT]: ['ветка', 'другая'] });
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    try {
      renderTree();
      await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'другая']));
      spy.mockClear();
      fireEvent.keyDown(shell(), { key: 'ArrowDown' });
      await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      expect(spy).toHaveBeenCalledWith({ block: 'nearest' });
    } finally {
      spy.mockRestore();
    }
  });

  it('правка после задачи снимает ветку и пишет счётчик в журнал', async () => {
    serve({ [ROOT]: ['ветка', 'целая'], [`${ROOT}/ветка`]: ['глубже'] });
    const { props, withProps } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'целая']));
    fireEvent.click(toggleOf(`${ROOT}/ветка`)!);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'глубже', 'целая']));
    withProps({ patch: { patch: patch({ removed: [`${ROOT}/ветка`] }), token: 7 } });
    await waitFor(() => expect(names()).toEqual(['дерево', 'целая']));
    expect(props.onLog).toHaveBeenCalledWith('дерево каталогов: правка после задачи — снято узлов: 1', 'info');
    expect(mocks.treeChildren, 'живой корень не перечитывается').toHaveBeenCalledTimes(2);
  });

  it('правка с удалённым корнем перечитывает дерево и не повторяется по тому же токену', async () => {
    serve({ [ROOT]: ['ветка'] });
    const { props, withProps } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    const command = { patch: patch({ removed: [ROOT] }), token: 11 };
    withProps({ patch: command });
    await waitFor(() => expect(mocks.treeChildren).toHaveBeenCalledTimes(2));
    // Тот же токен в новом объекте: правка уже израсходована, второго чтения нет.
    withProps({ patch: { ...command } });
    act(() => undefined);
    expect(mocks.treeChildren).toHaveBeenCalledTimes(2);
    expect(props.onLog, 'узел корня восстановлен тем же путём — снятых узлов нет').not.toHaveBeenCalled();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
  });

  it('смена корня читает новый каталог и выбрасывает старые строки', async () => {
    serve({ [ROOT]: ['ветка'], [`${ROOT}/ветка`]: ['глубже'], '/tmp/другое': ['иная'] });
    const { withProps } = renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    fireEvent.click(toggleOf(`${ROOT}/ветка`)!);
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка', 'глубже']));
    withProps({ root: '/tmp/другое' });
    await waitFor(() => expect(names()).toEqual(['другое', 'иная']));
    expect(mocks.treeChildren).toHaveBeenLastCalledWith('/tmp/другое', false);
  });

  it('клавиши дерева не доходят до обработчика приложения', async () => {
    serve({ [ROOT]: ['ветка'] });
    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(event.key);
    document.addEventListener('keydown', listener);
    try {
      renderTree();
      await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
      // `F2` без остановки всплытия открыл бы диалог переименования файла:
      // приложение слушает клавиатуру на `window`, а не под панелью.
      for (const key of ['F2', 'Enter', 'Escape', 'ArrowDown', 'Delete']) {
        fireEvent.keyDown(shell(), { key });
      }
    } finally {
      document.removeEventListener('keydown', listener);
    }
    expect(seen).toEqual([]);
  });

  it('оконные Ctrl-комбинации проходят сквозь дерево', async () => {
    serve({ [ROOT]: ['ветка'] });
    renderTree();
    await waitFor(() => expect(names()).toEqual(['дерево', 'ветка']));
    // Замер живого GUI на Linux 06.12.2026: при фокусе на дереве повторный
    // `Ctrl+F8` его не закрыл — обработчик останавливал всплытие всех клавиш, и
    // окно не получало ни одной. Наружу уходит всё, что дерево не умеет само.
    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(`${event.key}${event.ctrlKey ? '+ctrl' : ''}`);
    window.addEventListener('keydown', listener);
    try {
      fireEvent.keyDown(shell(), { key: 'f8', ctrlKey: true });
      expect(seen, 'Ctrl+F8 не дошла до окна — дерево её проглотило').toEqual(['f8+ctrl']);
      // `Ctrl+R` дерево перечитывает собой, стрелки — его курсор: наружу их
      // отдавать нельзя, иначе панель под деревом отреагирует второй раз.
      fireEvent.keyDown(shell(), { key: 'r', ctrlKey: true });
      fireEvent.keyDown(shell(), { key: 'R', ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(shell(), { key: 'ArrowDown' });
      expect(seen, 'дерево отдало окну свою клавишу').toEqual(['f8+ctrl']);
    } finally {
      window.removeEventListener('keydown', listener);
    }
  });
});
