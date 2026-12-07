import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYOUT,
  DEFAULT_ORIENTATION,
  LAYOUT_KEY,
  layoutClasses,
  loadLayout,
  nextOrientation,
  orientationLabel,
  orientationMenuItem,
  parseLayout,
  quickViewDragEdge,
  quickViewGridStyle,
  saveLayout,
} from './layout';

describe('ориентация панелей (TC 2.10, чистый слой)', () => {
  it('неизвестная ориентация не проходит дальше', () => {
    for (const value of [null, undefined, 'vertical', '', 'Stacked', 7]) {
      expect(parseLayout({ orientation: value }).orientation).toBe(DEFAULT_ORIENTATION);
    }
    expect(parseLayout({ orientation: 'stacked' }).orientation).toBe('stacked');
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

  it('круг «сохранить → прочитать» держит все три значения', () => {
    localStorage.clear();
    for (const state of [
      DEFAULT_LAYOUT,
      { orientation: 'stacked', mode: 'two', active: 'left' },
      { orientation: 'side-by-side', mode: 'single', active: 'right' },
      { orientation: 'stacked', mode: 'single', active: 'left' },
    ] as const) {
      saveLayout(state);
      expect(JSON.parse(String(localStorage.getItem(LAYOUT_KEY)))).toEqual(state);
      expect(loadLayout()).toEqual(state);
    }
  });
});

/// TC 3.12, #333 (б): состояние панелей между запусками.
describe('состояние панелей между запусками (TC 3.12, чистый слой)', () => {
  it('штатное состояние — две панели рядом с курсором на левой', () => {
    expect(DEFAULT_LAYOUT).toEqual({ orientation: 'side-by-side', mode: 'two', active: 'left' });
  });

  it('каждое поле читается независимо: испорченное поле даёт штатное, а не всё сразу', () => {
    expect(parseLayout({ orientation: 'stacked', mode: 'bogus', active: 'left' }))
      .toEqual({ orientation: 'stacked', mode: 'two', active: 'left' });
    expect(parseLayout({ orientation: 'side-by-side', mode: 'single', active: 'middle' }))
      .toEqual({ orientation: 'side-by-side', mode: 'single', active: 'left' });
    expect(parseLayout({ mode: 'single' })).toEqual({ orientation: 'side-by-side', mode: 'single', active: 'left' });
  });

  it('не объект — штатное состояние', () => {
    for (const value of [null, undefined, '"stacked"', '["stacked"]', 7, 'single']) {
      expect(parseLayout(value)).toEqual(DEFAULT_LAYOUT);
    }
  });

  it('пустое и испорченное хранилище дают дефолт вместо падения', () => {
    localStorage.clear();
    expect(loadLayout()).toEqual(DEFAULT_LAYOUT);
    localStorage.setItem(LAYOUT_KEY, '{не json');
    expect(loadLayout()).toEqual(DEFAULT_LAYOUT);
    localStorage.setItem(LAYOUT_KEY, 'null');
    expect(loadLayout()).toEqual(DEFAULT_LAYOUT);
  });

  it('запись одной командой не теряет соседние поля', () => {
    localStorage.clear();
    saveLayout({ orientation: 'stacked', mode: 'two', active: 'left' });
    saveLayout({ orientation: 'stacked', mode: 'single', active: 'right' });
    expect(loadLayout()).toEqual({ orientation: 'stacked', mode: 'single', active: 'right' });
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

describe('собственная ширина дока (TC 3.2, #331 (г), чистый слой)', () => {
  it('грань дока смотрит на список: четыре комбинации ориентации и источника', () => {
    expect(quickViewDragEdge('side-by-side', 'left')).toBe('left');
    expect(quickViewDragEdge('side-by-side', 'right')).toBe('right');
    expect(quickViewDragEdge('stacked', 'left')).toBe('top');
    expect(quickViewDragEdge('stacked', 'right')).toBe('bottom');
  });

  it('без сохранённой ширины сетки нет: док остаётся в дорожке панели', () => {
    expect(quickViewGridStyle('side-by-side', 'left', null)).toBeNull();
    expect(quickViewGridStyle('stacked', 'left', null)).toBeNull();
  });

  it('рядом ширина уходит в колонки, рельс остаётся между панелями', () => {
    expect(quickViewGridStyle('side-by-side', 'left', 437)).toEqual({
      gridTemplateColumns: 'minmax(0px, 1fr) 46px 437px',
    });
    expect(quickViewGridStyle('side-by-side', 'right', 437)).toEqual({
      gridTemplateColumns: '437px 46px minmax(0px, 1fr)',
    });
  });

  it('в стопке то же число держит строки, а не колонки', () => {
    expect(quickViewGridStyle('stacked', 'left', 300)).toEqual({
      gridTemplateRows: 'minmax(0px, 1fr) 34px 300px',
    });
    expect(quickViewGridStyle('stacked', 'right', 300)).toEqual({
      gridTemplateRows: '300px 34px minmax(0px, 1fr)',
    });
  });

  it('сетка дока не трогает ось, которой она не управляет', () => {
    const side = quickViewGridStyle('side-by-side', 'left', 437);
    const stacked = quickViewGridStyle('stacked', 'left', 437);
    // Рядом высоты дорожек остаются классовыми: иначе док задал бы и высоту окна.
    expect(side?.gridTemplateRows).toBeUndefined();
    expect(stacked?.gridTemplateColumns).toBeUndefined();
  });

  it('число за границами садится на границу, а не уезжает в стиль', () => {
    expect(quickViewGridStyle('side-by-side', 'left', 20)?.gridTemplateColumns)
      .toBe('minmax(0px, 1fr) 46px 160px');
    expect(quickViewGridStyle('side-by-side', 'left', 9000)?.gridTemplateColumns)
      .toBe('minmax(0px, 1fr) 46px 1200px');
  });

  it('классовая сетка дока остаётся упругой: инлайн стиль её заменяет, а не дополняет', () => {
    // Проверка держит упругие дорожки в `layoutClasses`: если там появится фиксированная
    // ширина, стиль ниже перестанет быть единственным источником числа.
    expect(layoutClasses('side-by-side', false, 'left').main)
      .toContain('grid-cols-[minmax(0,1fr)_46px_minmax(0,1fr)]');
    expect(quickViewGridStyle('side-by-side', 'left', 437)).not.toBeNull();
  });
});
