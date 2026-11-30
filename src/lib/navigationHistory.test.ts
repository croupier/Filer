import { describe, expect, it } from 'vitest';
import {
  canGoBack,
  canGoForward,
  createNavigationHistory,
  navigationTarget,
  pushNavigation,
} from './navigationHistory';

describe('navigationHistory', () => {
  it('не добавляет повторный путь при обновлении', () => {
    const history = createNavigationHistory('/a');
    expect(pushNavigation(history, '/a')).toBe(history);
  });

  it('отбрасывает forward-ветку при переходе из истории', () => {
    let history = createNavigationHistory('/a');
    history = pushNavigation(history, '/b');
    history = pushNavigation(history, '/c');
    history = { ...history, index: 1 };
    history = pushNavigation(history, '/d');
    expect(history).toEqual({ paths: ['/a', '/b', '/d'], index: 2 });
  });

  it('ограничивает историю 100 путями', () => {
    let history = createNavigationHistory('/0');
    for (let index = 1; index <= 120; index += 1) history = pushNavigation(history, `/${index}`);
    expect(history.paths).toHaveLength(100);
    expect(history.paths[0]).toBe('/21');
    expect(history.paths.at(-1)).toBe('/120');
  });

  it('определяет доступность и цель Back/Forward', () => {
    let history = createNavigationHistory('/a');
    history = pushNavigation(history, '/b');
    history = pushNavigation(history, '/c');
    expect(canGoBack(history)).toBe(true);
    expect(canGoForward(history)).toBe(false);
    expect(navigationTarget(history, 'back')).toBe('/b');
    expect(navigationTarget(history, 'forward')).toBeNull();

    history = { ...history, index: 1 };
    expect(navigationTarget(history, 'back')).toBe('/a');
    expect(navigationTarget(history, 'forward')).toBe('/c');
    history = { ...history, index: 0 };
    expect(canGoBack(history)).toBe(false);
    expect(navigationTarget(history, 'back')).toBeNull();
  });
});
