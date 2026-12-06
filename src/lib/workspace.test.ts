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
      left: { paths: ['/a', '/b'], active: 1, visits: [null, null] },
      right: { paths: ['/c'], active: 0, visits: [null] },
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
    expect(next.left).toEqual({ paths: ['/a', '/b'], active: 1, visits: [null, null] });
    expect(next.right).toBe(initial.right);
    expect(updateWorkspacePanel(next, 'left', [
      { path: '/a', active: false },
      { path: '/b', active: true },
    ])).toBe(next);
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
