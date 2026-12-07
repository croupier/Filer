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

/// Ячейка дока быстрого просмотра (TC 3.2, #331 шаг 1). Третий аргумент — сторона
/// панели-источника, а не дока: док занимает противоположную ячейку, как это делает донор
/// («the contents of the file under the cursor are shown in the other panel»).
describe('ячейка дока быстрого просмотра (TC 3.2, чистый слой)', () => {
  it('без дока ячейка скрыта в любой ориентации и при одной панели', () => {
    for (const orientation of ['side-by-side', 'stacked'] as const) {
      for (const singlePanel of [false, true]) {
        expect(layoutClasses(orientation, singlePanel).pane).toBe('hidden');
        expect(layoutClasses(orientation, singlePanel, null).pane).toBe('hidden');
      }
    }
  });

  it('рядом док встаёт в ячейку панели напротив источника', () => {
    expect(layoutClasses('side-by-side', false, 'left').pane).toBe('row-start-1 col-start-3');
    expect(layoutClasses('side-by-side', false, 'right').pane).toBe('row-start-1 col-start-1');
  });

  it('в стопке док встаёт в нижнюю ячейку, когда источник — верхняя панель', () => {
    expect(layoutClasses('stacked', false, 'left').pane).toBe('row-start-3 col-start-1');
    expect(layoutClasses('stacked', false, 'right').pane).toBe('row-start-1 col-start-1');
  });

  it('ячейка дока не совпадает с рельсом: третья колонка только у дока рядом', () => {
    const { rail, pane } = layoutClasses('side-by-side', false, 'left');
    expect(pane).toContain('col-start-3');
    // Рельс стоит на второй колонке явно, третья принадлежит доку: клетки не пересекаются.
    expect(rail).toContain('col-start-2');
    expect(rail).not.toContain('col-start-3');
    expect(layoutClasses('side-by-side', false, 'left').main).toContain('grid-cols-[minmax(0,1fr)_46px_minmax(0,1fr)]');
  });

  it('при активном доке одна панель не сводит сетку: дорожки нужны обеим ячейкам', () => {
    for (const orientation of ['side-by-side', 'stacked'] as const) {
      const withPane = layoutClasses(orientation, true, 'left');
      const withoutPane = layoutClasses(orientation, true, null);
      expect(withoutPane.main).not.toMatch(/\d+px/);
      expect(withPane.main).toMatch(/\d+px/);
      expect(withPane.rail).not.toBe('hidden');
      expect(withPane.pane).toBe(layoutClasses(orientation, false, 'left').pane);
    }
  });

  it('сторона источника меняет ячейку, но не трогает сетку и рельс', () => {
    for (const orientation of ['side-by-side', 'stacked'] as const) {
      const left = layoutClasses(orientation, false, 'left');
      const right = layoutClasses(orientation, false, 'right');
      expect(left.main).toBe(right.main);
      expect(left.rail).toBe(right.rail);
      expect(left.railHint).toBe(right.railHint);
      expect(left.pane).not.toBe(right.pane);
    }
  });

  it('рельс стоит на своей дорожке явно и при доке, и без него', () => {
    expect(layoutClasses('side-by-side', false, null).rail).toContain('row-start-1 col-start-2');
    expect(layoutClasses('side-by-side', false, 'left').rail).toContain('row-start-1 col-start-2');
    expect(layoutClasses('stacked', false, null).rail).toContain('row-start-2 col-start-1');
    expect(layoutClasses('stacked', false, 'right').rail).toContain('row-start-2 col-start-1');
  });

  it('ни одна ячейка дока не совпадает с ячейкой рельса', () => {
    for (const orientation of ['side-by-side', 'stacked'] as const) {
      const rail = layoutClasses(orientation, false, 'left').rail;
      const cell = rail.match(/row-start-\d col-start-\d/)?.[0];
      // Если у рельса нет явной дорожки, сравнение ниже стало бы пустым, поэтому тут падение.
      if (cell === undefined) throw new Error(`у рельса нет ячейки: ${rail}`);
      for (const source of ['left', 'right'] as const) {
        expect(layoutClasses(orientation, false, source).pane).not.toBe(cell);
      }
    }
  });
});
