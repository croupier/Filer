import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { CmdHistoryDialog } from './CmdHistoryDialog';

// Порядок пропса — хронологический (старые в начале), как в `App`: окно само
// переворачивает список слоем `historyRows`.
const commands = ['dir /s', 'git status', 'cd ..'];

function renderDialog(over: Partial<ComponentProps<typeof CmdHistoryDialog>> = {}) {
  const handlers = {
    onPick: vi.fn(),
    onDrop: vi.fn(),
    onClose: vi.fn(),
  };
  const result = render(<CmdHistoryDialog commands={commands} {...handlers} {...over} />);
  return { ...result, ...handlers };
}

const shell = () => screen.getByRole('dialog', { name: 'История команд' });
const rowIds = () => Array.from(document.querySelectorAll('[data-cmd-row]')).map((node) => node.getAttribute('data-cmd-row'));
const cursorRow = () => document.querySelector('[data-cmd-cursor="true"]')?.getAttribute('data-cmd-row') ?? null;
const count = () => shell().getAttribute('data-cmd-count');
const key = (keyName: string, init: Record<string, unknown> = {}) =>
  fireEvent.keyDown(shell(), { key: keyName, ...init });

describe('окно истории команд (TC 3.7, #255 (а), шаг 2)', () => {
  it('перечисляет команды от свежей, ставит курсор на неё и забирает фокус', () => {
    renderDialog();
    // Индексы в признаках — хронологические: по ним окно снимает строку.
    expect(rowIds()).toEqual(['2', '1', '0']);
    expect(count()).toBe('3');
    expect(cursorRow()).toBe('2');
    expect(document.activeElement).toBe(shell());
  });

  it('Enter подставляет строку курсора в поле, а не запускает её', () => {
    const { onPick, onClose } = renderDialog();
    key('ArrowDown');
    expect(cursorRow()).toBe('1');
    expect(key('Enter'), 'Enter не гасит стандартное действие клавиши').toBe(false);
    expect(onPick).toHaveBeenCalledWith('git status', 1);
    // Закрытие окна — дело панели: подставка и возврат фокуса в строку идут вместе.
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Enter на первой строке отдаёт её хронологический индекс, а не позицию', () => {
    // Индекс нужен панели для навигации стрелок: позиция в перевёрнутом списке
    // поставила бы стрелки на другую команду.
    const { onPick } = renderDialog();
    key('Enter');
    expect(onPick).toHaveBeenCalledWith('cd ..', 2);
  });

  it('стрелки ходят по списку по кругу', () => {
    // Курсор на нулевом индексе — это самая свежая строка. Вверх — перелист в
    // конец списка, вниз — обратно, и дальше по одной строке за нажатие.
    renderDialog();
    expect(cursorRow()).toBe('2');
    key('ArrowUp');
    expect(cursorRow()).toBe('0');
    key('ArrowDown');
    expect(cursorRow()).toBe('2');
    key('ArrowDown');
    expect(cursorRow()).toBe('1');
    key('ArrowDown');
    expect(cursorRow()).toBe('0');
  });

  it('пустому окну нечего выбирать', () => {
    const { onPick } = renderDialog({ commands: [] });
    expect(count()).toBe('0');
    expect(cursorRow()).toBeNull();
    key('ArrowDown');
    key('Enter');
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.getByText('Команд в истории нет.')).toBeTruthy();
  });

  it('стрелки на пустом списке не портят курсор будущим строкам', () => {
    // Без проверки на пустом списке шаг дал бы `0 % 0` = NaN, и окно с первой же
    // командой осталось бы без выбранной строки: Enter не нашёл бы её.
    const onPick = vi.fn();
    const { rerender } = renderDialog({ commands: [], onPick });
    key('ArrowDown');
    rerender(<CmdHistoryDialog commands={['dir']} onPick={onPick} onDrop={vi.fn()} onClose={vi.fn()} />);
    expect(cursorRow()).toBe('0');
    key('Enter');
    expect(onPick).toHaveBeenCalledWith('dir', 0);
  });

  it('Shift+Del убирает строку под курсором по её индексу', () => {
    const { onDrop } = renderDialog();
    key('Delete', { shiftKey: true });
    expect(onDrop).toHaveBeenCalledWith(2);
    expect(onDrop.mock.calls.length).toBe(1);
  });

  it('Del без Shift ничего не убирает и не уходит в удаление файлов', () => {
    const { onDrop } = renderDialog();
    expect(key('Delete'), 'одиночный Del гасится в окне').toBe(false);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('курсор приводится к списку, когда строк стало меньше', () => {
    // Курсор ушёл на последнюю строку окна, а сверху сняли команду: без
    // приведения курсор остался бы за концом списка, и Enter не нашёл бы строку.
    const onPick = vi.fn();
    const { rerender } = renderDialog();
    key('ArrowUp');
    expect(cursorRow()).toBe('0');
    rerender(<CmdHistoryDialog commands={['dir /s', 'git status']} onPick={onPick} onDrop={vi.fn()} onClose={vi.fn()} />);
    expect(cursorRow()).toBe('0');
    key('Enter');
    expect(onPick).toHaveBeenCalledWith('dir /s', 0);
  });

  it('клик по строке подставляет, клик по корзине убирает', () => {
    const { onPick, onDrop } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Подставить команду cd ..' }));
    expect(onPick).toHaveBeenCalledWith('cd ..', 2);
    fireEvent.click(screen.getByRole('button', { name: 'Убрать из истории git status' }));
    expect(onDrop).toHaveBeenCalledWith(1);

    // Курсор стоит на первой строке окна, а это последняя команда списка: снимать
    // надо по хронологическому индексу, а не по позиции в перевёрнутом списке.
    fireEvent.click(screen.getByRole('button', { name: 'Убрать из истории cd ..' }));
    expect(onDrop).toHaveBeenLastCalledWith(2);
  });

  it('Escape и клик мимо закрывают окно', () => {
    const { onClose } = renderDialog();
    key('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    const backdrop = shell().parentElement as HTMLElement;
    fireEvent.pointerDown(backdrop, { target: backdrop });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('окно не оставляет спорящих ключей на повторах не подряд', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderDialog({ commands: ['git status', 'dir /s', 'git status'] });
      expect(rowIds()).toEqual(['2', '1', '0']);
      expect(spy.mock.calls.map((call) => String(call[0])).filter((text) => /key/i.test(text))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('подсказка окна называет Enter подстановкой, а не запуском', () => {
    renderDialog();
    expect(shell().textContent).toContain('не запустить');
    expect(shell().textContent).toContain('Shift+Del');
  });

  it('клавиши окна не уходят наружу', () => {
    // Приложение слушает клавиатуру на `window`: без изоляции Escape и Enter
    // окна попали бы ещё и в обработчик `App`, а `Delete` — в удаление файлов.
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    try {
      renderDialog();
      key('Escape');
      key('Enter');
      key('Delete', { shiftKey: true });
    } finally {
      document.removeEventListener('keydown', seen);
    }
    expect(seen).not.toHaveBeenCalled();
  });
});
