import { describe, expect, it } from 'vitest';
import {
  HEX_REFUSAL_EMPTY,
  HEX_REFUSAL_OUTSIDE,
  hexHasSelection,
  hexMenuItems,
  hexMenuRefusal,
  type HexMenuState,
} from './hexMenu';

/// Слой меню правого клика: решение «есть что копировать или нет» и его формулировка.
/// Позиции и координаты здесь не считаются — меню измеряет себя само (`ContextMenu`),
/// а перевод выделения в байты делает `hexdump.ts`.
const state = (over: Partial<HexMenuState> = {}): HexMenuState => ({
  step: null,
  native: { text: '', row: null },
  ...over,
});

describe('меню правого клика в hex-теле (TC 3.1, #253 (в))', () => {
  it('без всякого выделения копировать нечего', () => {
    expect(hexHasSelection(state())).toBe(false);
    expect(hexMenuRefusal(state())).toBe(HEX_REFUSAL_EMPTY);
  });

  it('мышиное выделение внутри строки тела считается выделением', () => {
    expect(hexHasSelection(state({ native: { text: 'AB', row: 0 } }))).toBe(true);
  });

  it('пустое по длине выделение не выделение, даже с началом в строке тела', () => {
    expect(hexHasSelection(state({ native: { text: '', row: 3 } }))).toBe(false);
  });

  it('клавиатурное выделение главнее: точка без ширины всё равно выделение', () => {
    expect(hexHasSelection(state({ step: { anchor: 5, head: 5 } }))).toBe(true);
  });

  it('выделение вне hex-тела называется отдельно от пустого', () => {
    const taken = state({ native: { text: 'Просмотр notes.txt', row: null } });
    expect(hexHasSelection(taken)).toBe(false);
    expect(hexMenuRefusal(taken)).toBe(HEX_REFUSAL_OUTSIDE);
    expect(hexMenuRefusal(taken)).not.toBe(HEX_REFUSAL_EMPTY);
  });

  it('выделение вне тела не прячется за клавиатурным: отказ считает мышиное', () => {
    // Начало нативного выделения в шапке, а клавиатурного нет — пользователь выделил
    // заголовок окна мышью, и «ничего не выделено» был бы неправдой.
    const taken = state({ native: { text: 'notes.txt', row: null } });
    expect(hexMenuRefusal(taken)).toContain('не из hex-тела');
  });

  it('при активном выделении пункты несут донорские клавиши, а снятие — без подсказки', () => {
    const items = hexMenuItems(state({ step: { anchor: 0, head: 4 } }));
    expect(items.map((item) => item.verb)).toEqual(['copy-text', 'copy-hex', 'clear']);
    expect(items.map((item) => item.enabled)).toEqual([true, true, true]);
    expect(items.map((item) => item.hint)).toEqual(['Ctrl+C', 'Ctrl+Shift+C', '']);
  });

  it('без выделения все три пункта неактивны и держат причину отказа', () => {
    const items = hexMenuItems(state({ native: { text: 'шапка окна', row: null } }));
    expect(items.map((item) => item.enabled)).toEqual([false, false, false]);
    expect(items.map((item) => item.hint)).toEqual([
      HEX_REFUSAL_OUTSIDE,
      HEX_REFUSAL_OUTSIDE,
      HEX_REFUSAL_OUTSIDE,
    ]);
  });

  it('метки пунктов называют форму выдачи, а не режим окна', () => {
    const items = hexMenuItems(state({ step: { anchor: 0, head: 2 } }));
    expect(items.map((item) => item.label)).toEqual([
      'Копировать выделение как текст',
      'Копировать выделение шестнадцатеричными символами',
      'Снять выделение',
    ]);
  });

  it('причина отказа меню дословно та, что окно отвечает на Ctrl+C', () => {
    expect(HEX_REFUSAL_EMPTY).toBe('Ничего не выделено: в буфер обмена ничего не пошло');
    expect(HEX_REFUSAL_OUTSIDE)
      .toBe('Выделение взято не из hex-тела (смещение или текст за пределами строк): копировать нечего');
  });
});
