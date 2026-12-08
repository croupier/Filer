import { describe, expect, it } from 'vitest';
import {
  emptyWorkspace,
  parseWorkspace,
  updateWorkspacePanel,
  WORKSPACE_TAB_LIMIT,
} from './workspace';

describe('workspace', () => {
  it('восстанавливает только безопасные пути и ограничивает активную вкладку', () => {
    const parsed = parseWorkspace({
      left: { paths: ['/a', '', 7, '/bad\0path', '/b'], active: 99 },
      right: { paths: ['/c'], active: -1 },
    });
    expect(parsed).toEqual({
      // Журналов в этих записях нет: вкладка без `visits` читается как `null`,
      // а не как пустой список, иначе панель восстанавливала бы пустой цикл.
      // Замки — те же позиции и то же правило (запись старше шага, который начал
      // их хранить).
      left: { paths: ['/a', '/b'], active: 1, visits: [null, null], locks: [null, null] },
      right: { paths: ['/c'], active: 0, visits: [null], locks: [null] },
    });
  });

  it('пустая конфигурация держит по четыре поля на каждую сторону', () => {
    // `locks: []` нужно не для вида: панель читает предыдущую сторону при первой же
    // отдаче вкладок, и без поля `sameLocks` упал бы на `undefined` — старт с пустого
    // хранилища превратился бы в отказ приложения.
    expect(emptyWorkspace()).toEqual({
      left: { paths: [], active: 0, visits: [], locks: [] },
      right: { paths: [], active: 0, visits: [], locks: [] },
    });
  });

  it('читает журнал каждой вкладки и не падает на битом', () => {
    const parsed = parseWorkspace({
      left: {
        paths: ['/a', '/b', '/c'],
        active: 0,
        visits: [[{ path: '/a', visits: 4 }], 'не массив', [{ path: '/c', visits: 2 }, { path: '/x' }]],
      },
      right: { paths: ['/r'], active: 0 },
    });
    expect(parsed?.left.visits).toEqual([
      [{ path: '/a', visits: 4 }],
      null,
      [{ path: '/c', visits: 2 }, { path: '/x', visits: 1 }],
    ]);
    expect(parsed?.right.visits).toEqual([null]);
  });

  it('читает оба донорских замка и не падает на битом', () => {
    const parsed = parseWorkspace({
      left: {
        paths: ['/a', '/b', '/c', '/d', '/e', '/f', '/g'],
        active: 0,
        locks: [
          { mode: 'keep' },
          { mode: 'revert', root: '/b/parent' },
          { mode: 'revert', root: '' },
          'не объект',
          { mode: 'unknown', root: '/e' },
          // NUL в сохранённом пути — тот же отказ, что в пути вкладки: строка
          // доходит до оболочки и до файловой операции, где ломается молча.
          { mode: 'revert', root: '/f\0' },
          // Сохранённый путь обязан быть строкой: числовой корень дал бы исключение
          // в сравнении строк, а не отказ замка.
          { mode: 'revert', root: 7 },
        ],
      },
      right: { paths: ['/r'], active: 0 },
    });
    expect(parsed?.left.locks).toEqual([
      { mode: 'keep' },
      { mode: 'revert', root: '/b/parent' },
      null,
      null,
      null,
      null,
      null,
    ]);
    // Правка «мягкий замок читается как жёсткий» оставила бы вкладку без сохранённого
    // пути: возврат по клику и знак «!» исчезнут молча.
    expect(parsed?.left.locks[1]).toEqual({ mode: 'revert', root: '/b/parent' });
    // Запись старше шага замков: ключа нет — все вкладки без закрепления, а не отказ сессии.
    expect(parsed?.right.locks).toEqual([null]);
  });

  it('отклоняет повреждённую или пустую конфигурацию', () => {
    expect(parseWorkspace(null)).toBeNull();
    expect(parseWorkspace({ left: { paths: [] }, right: { paths: ['/c'] } })).toBeNull();
  });

  it('обновляет только изменившуюся панель', () => {
    const initial = emptyWorkspace();
    const next = updateWorkspacePanel(initial, 'left', [
      { path: '/a', active: false },
      { path: '/b', active: true },
    ]);
    expect(next.left).toEqual({ paths: ['/a', '/b'], active: 1, visits: [null, null], locks: [null, null] });
    expect(next.right).toBe(initial.right);
    expect(updateWorkspacePanel(next, 'left', [
      { path: '/a', active: false },
      { path: '/b', active: true },
    ])).toBe(next);
  });

  it('закрепление без смены вкладок всё равно уходит в хранилище', () => {
    const first = updateWorkspacePanel(emptyWorkspace(), 'left', [
      { path: '/a', active: true },
      { path: '/b', active: false },
    ]);
    // Пути, активная вкладка и журналы идентичны: без сверки замков короткое
    // замыкание по путям вернуло бы прежнюю ссылку, и `localStorage` остался бы
    // без закреплённой вкладки — ровно тот дефект, который закрывает этап.
    const second = updateWorkspacePanel(first, 'left', [
      { path: '/a', active: true, lock: { mode: 'keep' } },
      { path: '/b', active: false },
    ]);
    expect(second).not.toBe(first);
    expect(second.left.locks).toEqual([{ mode: 'keep' }, null]);
    // Тот же замок второй раз — та же ссылка: письмо в хранилище лишнее.
    expect(updateWorkspacePanel(second, 'left', [
      { path: '/a', active: true, lock: { mode: 'keep' } },
      { path: '/b', active: false },
    ])).toBe(second);
    // Снятие замка — тоже изменение: иначе отказ от закрепления не дожил бы до перезапуска.
    const third = updateWorkspacePanel(second, 'left', [
      { path: '/a', active: true },
      { path: '/b', active: false },
    ]);
    expect(third).not.toBe(second);
    expect(third.left.locks).toEqual([null, null]);
  });

  it('режим замка и его сохранённый путь — разные признаки', () => {
    const hard = updateWorkspacePanel(emptyWorkspace(), 'left', [
      { path: '/a', active: true, lock: { mode: 'keep' } },
    ]);
    // Сверка только по режиму съела бы смену сохранённого пути: вкладка вернулась бы
    // не туда, где её закрепили, а список путей и журнал не изменились бы ни на такт.
    const moved = updateWorkspacePanel(hard, 'left', [
      { path: '/a', active: true, lock: { mode: 'revert', root: '/a/2025' } },
    ]);
    expect(moved).not.toBe(hard);
    expect(moved.left.locks).toEqual([{ mode: 'revert', root: '/a/2025' }]);
    const sameRoot = updateWorkspacePanel(moved, 'left', [
      { path: '/a', active: true, lock: { mode: 'revert', root: '/a/2025' } },
    ]);
    expect(sameRoot).toBe(moved);
    const otherRoot = updateWorkspacePanel(moved, 'left', [
      { path: '/a', active: true, lock: { mode: 'revert', root: '/a/2026' } },
    ]);
    expect(otherRoot).not.toBe(moved);
  });

  it('замок делит позицию с путём после среза лимита', () => {
    const tabs = Array.from({ length: WORKSPACE_TAB_LIMIT + 2 }, (_, index) => ({
      path: `/tab-${index}`,
      active: index === 0,
      lock: index === 1 ? ({ mode: 'keep' } as const) : index === WORKSPACE_TAB_LIMIT + 1
        ? ({ mode: 'revert', root: '/gone' } as const)
        : null,
    }));
    const next = updateWorkspacePanel(emptyWorkspace(), 'right', tabs);
    expect(next.right.locks).toHaveLength(WORKSPACE_TAB_LIMIT);
    expect(next.right.locks[1]).toEqual({ mode: 'keep' });
    // Вкладка за лимитом уходит вместе со своим замком: массив, построенный по
    // несрезанному списку, дал бы рассогласование позиций с путями.
    expect(next.right.locks.every((lock) => lock?.mode !== 'revert')).toBe(true);
  });

  it('журнал без смены вкладок всё равно уходит в хранилище', () => {
    const first = updateWorkspacePanel(emptyWorkspace(), 'left', [
      { path: '/a', active: true, visits: [{ path: '/a', visits: 1 }] },
    ]);
    // Список вкладок идентичен, вырос только счётчик: короткое замыкание по
    // путям съело бы рост журнала, и после перезапуска счётчики остались бы
    // прошлогодними.
    const second = updateWorkspacePanel(first, 'left', [
      { path: '/a', active: true, visits: [{ path: '/a', visits: 2 }, { path: '/b', visits: 1 }] },
    ]);
    expect(second).not.toBe(first);
    expect(second.left.visits).toEqual([[{ path: '/a', visits: 2 }, { path: '/b', visits: 1 }]]);
    // Тот же журнал второй раз — та же ссылка: письмо в `localStorage` лишнее.
    expect(updateWorkspacePanel(second, 'left', [
      { path: '/a', active: true, visits: [{ path: '/a', visits: 2 }, { path: '/b', visits: 1 }] },
    ])).toBe(second);
  });

  it('равный состав журнала при выросшем счётчике всё равно пишется', () => {
    const first = updateWorkspacePanel(emptyWorkspace(), 'left', [
      { path: '/a', active: true, visits: [{ path: '/a', visits: 1 }, { path: '/b', visits: 1 }] },
    ]);
    // Сравнение журналов по длине съело бы рост счётчика: список тот же, и
    // панель вернула бы прежнюю ссылку — хранилище осталось бы с единицами.
    const second = updateWorkspacePanel(first, 'left', [
      { path: '/a', active: true, visits: [{ path: '/a', visits: 2 }, { path: '/b', visits: 1 }] },
    ]);
    expect(second).not.toBe(first);
    expect(second.left.visits).toEqual([[{ path: '/a', visits: 2 }, { path: '/b', visits: 1 }]]);
  });

  it('смена одной запомненной строки доходит до хранилища', () => {
    const first = updateWorkspacePanel(emptyWorkspace(), 'left', [
      { path: '/a', active: true, visits: [{ path: '/a', visits: 2, cursor: 'a-1.log' }] },
    ]);
    // Уход из каталога меняет только строку под курсором: сверка по путям и
    // счётчикам вернула бы прежнюю ссылку, и имя не попало бы в хранилище.
    const second = updateWorkspacePanel(first, 'left', [
      { path: '/a', active: true, visits: [{ path: '/a', visits: 2, cursor: 'a-3.log' }] },
    ]);
    expect(second).not.toBe(first);
    expect(second.left.visits).toEqual([[{ path: '/a', visits: 2, cursor: 'a-3.log' }]]);
    expect(updateWorkspacePanel(second, 'left', [
      { path: '/a', active: true, visits: [{ path: '/a', visits: 2, cursor: 'a-3.log' }] },
    ])).toBe(second);
  });

  it('пустой журнал вкладки не пишется массивом', () => {
    const next = updateWorkspacePanel(emptyWorkspace(), 'right', [
      { path: '/a', active: true, visits: [] },
      { path: '/b', active: false },
    ]);
    expect(next.right.visits).toEqual([null, null]);
  });

  it('ограничивает число сохраняемых вкладок', () => {
    const tabs = Array.from({ length: WORKSPACE_TAB_LIMIT + 5 }, (_, index) => ({
      path: `/tab-${index}`,
      active: index === 0,
    }));
    const next = updateWorkspacePanel(emptyWorkspace(), 'right', tabs);
    expect(next.right.paths).toHaveLength(WORKSPACE_TAB_LIMIT);
    expect(next.right.paths.at(-1)).toBe(`/tab-${WORKSPACE_TAB_LIMIT - 1}`);
  });
});
