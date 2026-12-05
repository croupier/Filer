import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORIENTATION,
  LAYOUT_KEY,
  layoutClasses,
  loadOrientation,
  nextOrientation,
  orientationLabel,
  orientationMenuItem,
  parseOrientation,
  saveOrientation,
} from './layout';

describe('ориентация панелей (TC 2.10, чистый слой)', () => {
  it('в хранилище признаётся только стопка', () => {
    expect(parseOrientation('stacked')).toBe('stacked');
    expect(parseOrientation('side-by-side')).toBe('side-by-side');
  });

  it('неизвестное значение не проходит дальше', () => {
    for (const value of [null, undefined, 'vertical', '', 'Stacked', 7, { orientation: 'stacked' }, ['stacked']]) {
      expect(parseOrientation(value)).toBe(DEFAULT_ORIENTATION);
    }
  });

  it('переключение ходит по кругу из двух состояний', () => {
    expect(nextOrientation('side-by-side')).toBe('stacked');
    expect(nextOrientation('stacked')).toBe(DEFAULT_ORIENTATION);
  });

  it('подпись в журнале описывает результат', () => {
    expect(orientationLabel('side-by-side')).toBe('панели рядом');
    expect(orientationLabel('stacked')).toBe('панели одна над другой');
  });

  it('пункт меню предлагает другое состояние, а не текущее', () => {
    expect(orientationMenuItem('side-by-side')).toEqual({ label: 'Панели одна над другой', action: 'view.stacked' });
    expect(orientationMenuItem('stacked')).toEqual({ label: 'Панели рядом', action: 'view.sideBySide' });
  });

  it('рядом панель делят ширину, рельс — колонка', () => {
    const { main, rail, railHint } = layoutClasses('side-by-side', false);
    expect(main).toContain('grid-cols-[minmax(0,1fr)_46px_minmax(0,1fr)]');
    expect(main).toContain('grid-rows-[minmax(0,1fr)]');
    expect(main).not.toContain('grid-rows-[minmax(0,1fr)_34px');
    expect(rail).toContain('flex-col');
    expect(railHint).toContain('mt-auto');
  });

  it('в стопке панель делят высоту, рельс — строка фиксированной высоты', () => {
    const { main, rail, railHint } = layoutClasses('stacked', false);
    expect(main).toContain('grid-rows-[minmax(0,1fr)_34px_minmax(0,1fr)]');
    expect(main).toContain('grid-cols-[minmax(0,1fr)]');
    expect(main).not.toContain('46px');
    expect(rail).toContain('flex-row');
    expect(rail).not.toContain('flex-col');
    expect(railHint).not.toContain('mt-auto');
  });

  it('одна панель оставляет одну дорожку в обеих ориентациях', () => {
    for (const orientation of ['side-by-side', 'stacked'] as const) {
      const { main, rail, railHint } = layoutClasses(orientation, true);
      expect(main).toContain('grid-cols-[minmax(0,1fr)]');
      expect(main).toContain('grid-rows-[minmax(0,1fr)]');
      expect(main).not.toMatch(/\d+px/);
      expect(rail).toBe('hidden');
      expect(railHint).toBe('hidden');
    }
  });

  it('оба набора классов содержат сетку и растягивание по высоте', () => {
    for (const orientation of ['side-by-side', 'stacked'] as const) {
      for (const singlePanel of [false, true]) {
        const { main } = layoutClasses(orientation, singlePanel);
        expect(main.startsWith('grid min-h-0 flex-1 gap-2 p-2 ')).toBe(true);
      }
    }
  });

  it('круг «сохранить → прочитать» держит обе ориентации', () => {
    localStorage.clear();
    for (const orientation of ['side-by-side', 'stacked'] as const) {
      saveOrientation(orientation);
      expect(localStorage.getItem(LAYOUT_KEY)).toBe(JSON.stringify(orientation));
      expect(loadOrientation()).toBe(orientation);
    }
  });

  it('пустое и испорченное хранилище дают дефолт вместо падения', () => {
    localStorage.clear();
    expect(loadOrientation()).toBe(DEFAULT_ORIENTATION);
    localStorage.setItem(LAYOUT_KEY, '{не json');
    expect(loadOrientation()).toBe(DEFAULT_ORIENTATION);
    localStorage.setItem(LAYOUT_KEY, '"stacked-extra"');
    expect(loadOrientation()).toBe(DEFAULT_ORIENTATION);
  });
});
