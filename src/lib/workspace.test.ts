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
      left: { paths: ['/a', '/b'], active: 1 },
      right: { paths: ['/c'], active: 0 },
    });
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
    expect(next.left).toEqual({ paths: ['/a', '/b'], active: 1 });
    expect(next.right).toBe(initial.right);
    expect(updateWorkspacePanel(next, 'left', [
      { path: '/a', active: false },
      { path: '/b', active: true },
    ])).toBe(next);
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
