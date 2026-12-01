import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hideBootSplash } from './boot-splash';

function mountSplash() {
  document.body.innerHTML =
    '<div id="root"></div><div id="boot-splash"><div class="boot-bar"><span></span></div></div>';
}

describe('boot-splash', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mountSplash();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('сначала скрывает экран затуханием, потом снимает узел', () => {
    hideBootSplash(document);
    expect(document.getElementById('boot-splash')?.classList.contains('is-hidden')).toBe(true);
    vi.advanceTimersByTime(240);
    expect(document.getElementById('boot-splash')).not.toBeNull();
    vi.advanceTimersByTime(40);
    expect(document.getElementById('boot-splash')).toBeNull();
  });

  it('не трогает интерфейс приложения', () => {
    hideBootSplash(document);
    vi.advanceTimersByTime(300);
    expect(document.getElementById('root')).not.toBeNull();
  });

  it('молчит, если закрывающего экрана нет', () => {
    document.body.innerHTML = '<div id="root"></div>';
    expect(() => hideBootSplash(document)).not.toThrow();
  });
});
