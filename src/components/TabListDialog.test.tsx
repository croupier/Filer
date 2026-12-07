import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { TabListDialog, type TabListRow } from './TabListDialog';

const rows: TabListRow[] = [
  { id: 't1', label: 'a', path: '/tmp/a', active: true },
  { id: 't2', label: 'b', path: '/tmp/b', active: false },
  { id: 't3', label: 'c', path: '/tmp/c', active: false },
];

function renderDialog(over: Partial<ComponentProps<typeof TabListDialog>> = {}) {
  const handlers = {
    onActivate: vi.fn(),
    onCloseTab: vi.fn(),
    onRename: vi.fn(),
    onTogglePaths: vi.fn(),
    onSaveSet: vi.fn(),
    onLoadSet: vi.fn(),
    onClose: vi.fn(),
  };
  const result = render(<TabListDialog rows={rows} showPaths={false} suggestedSetFile="" {...handlers} {...over} />);
  return { ...result, ...handlers };
}

const shell = () => screen.getByRole('dialog', { name: 'Вкладки панели' });
const cursorTab = () => shell().getAttribute('data-cursor-tab');
const setField = () => screen.getByRole('textbox', { name: /Файл набора вкладок/ });
const saveBtn = () => screen.getByRole('button', { name: /Сохранить набор/ });
const loadBtn = () => screen.getByRole('button', { name: /Загрузить набор/ });
const rowIds = () => Array.from(document.querySelectorAll('[data-tab-row]')).map((node) => node.getAttribute('data-tab-row'));

describe('окно «Вкладки панели»', () => {
  it('показывает вкладки, помечает активную и получает фокус', () => {
    renderDialog();
    expect(rowIds()).toEqual(['t1', 't2', 't3']);
    expect(screen.getByRole('button', { name: 'Перейти на вкладку a' }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: 'Перейти на вкладку b' }).getAttribute('aria-current')).toBeNull();
    expect(document.activeElement).toBe(shell());
    // Курсор стартует на активной вкладке: первая стрелка идёт к соседней, а не
    // «в никуда» от начала списка.
    expect(cursorTab()).toBe('t1');
  });

  it('рядом с именем показывается путь, пока они различаются', () => {
    const { unmount } = renderDialog();
    expect(screen.getByRole('button', { name: 'Перейти на вкладку a' }).textContent).toContain('/tmp/a');
    unmount();
    renderDialog({ rows: [{ id: 't1', label: '/tmp/a', path: '/tmp/a', active: true }], showPaths: true });
    expect(screen.getByRole('button', { name: 'Перейти на вкладку /tmp/a' }).textContent).toBe('/tmp/a');
  });

  it('закреплённая вкладка помечена знаком, остальные — нет', () => {
    renderDialog({
      rows: [
        { id: 't1', label: 'a', path: '/tmp/a', active: true, locked: true },
        { id: 't2', label: 'b', path: '/tmp/b', active: false },
      ],
    });
    expect(document.querySelector('[data-tab-row="t1"]')?.getAttribute('data-tab-locked')).toBe('true');
    expect(document.querySelector('[data-tab-row="t2"]')?.getAttribute('data-tab-locked')).toBeNull();
    // Знак рисуется только на закреплённой: `Folder` есть в обоих рядах, поэтому
    // ищем именно отметку замка.
    expect(document.querySelectorAll('[data-tab-lock-mark]')).toHaveLength(1);
    // Донорский знак — звёздочка перед заголовком: «Locked tabs … are shown with a *
    // in front of them» (`.sandbox/tc-help/dlg_configfoldertabs.htm`).
    expect(document.querySelector('[data-tab-row="t1"] [data-tab-lock-mark]')?.textContent?.trim()).toBe('*');
    expect(document.querySelector('[data-tab-row="t1"]')?.textContent).toContain('*a');
    expect(document.querySelector('[data-tab-row="t2"]')?.textContent).not.toContain('*');
    // Знак не съедает имя: переход по-прежнему читается из подписи кнопки.
    expect(screen.getByRole('button', { name: 'Перейти на вкладку a' })).toBeTruthy();
    // Ряд закреплённой вкладки не даёт кнопку убирать: окно показывает тот же
    // запрет, что и полоска вкладок.
    expect(screen.getByRole('button', { name: 'Убрать вкладку a' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Убрать вкладку b' })).toBeEnabled();
  });

  it('Delete на закреплённом ряде всё равно зовёт панель: решение принимает она', () => {
    const { onCloseTab } = renderDialog({
      rows: [
        { id: 't1', label: 'a', path: '/tmp/a', active: false, locked: true },
        { id: 't2', label: 'b', path: '/tmp/b', active: true },
      ],
    });
    // Активна «b», поэтому стрелка вниз ведёт курсор на закреплённый ряд.
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorTab()).toBe('t1');
    // Окно не дублирует запрет: у него отключена мышиная кнопка, а клавиша уходит
    // наверх, где панель откажет и назовёт отказ в журнале.
    fireEvent.keyDown(shell(), { key: 'Delete' });
    expect(onCloseTab).toHaveBeenCalledWith('t1');
  });

  it('курсор стартует на активной вкладке, какой бы она ни была', () => {
    renderDialog({ rows: rows.map((row) => ({ ...row, active: row.id === 't3' })) });
    expect(cursorTab()).toBe('t3');
    // Активная не первая: с нулевым курсором первая стрелка вернула бы выбор
    // к началу списка вместо соседней вкладки.
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorTab()).toBe('t1');
  });

  it('стрелки ходят по кругу', () => {
    renderDialog();
    fireEvent.keyDown(shell(), { key: 'ArrowUp' });
    expect(cursorTab()).toBe('t3');
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorTab()).toBe('t1');
  });

  it('Enter вызывает переход по выбранной строке', () => {
    const { onActivate } = renderDialog();
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'Enter' });
    expect(onActivate).toHaveBeenCalledWith('t2');
    fireEvent.click(screen.getByRole('button', { name: 'Перейти на вкладку c' }));
    expect(onActivate).toHaveBeenLastCalledWith('t3');
  });

  it('Delete закрывает выбранную вкладку, а последняя остаётся', () => {
    const { onCloseTab, unmount } = renderDialog();
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'Delete' });
    expect(onCloseTab).toHaveBeenCalledWith('t2');
    unmount();
    const once = renderDialog({ rows: [{ id: 't1', label: 'a', path: '/tmp/a', active: true }] });
    fireEvent.keyDown(shell(), { key: 'Backspace' });
    expect(once.onCloseTab).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Убрать вкладку/ })).toBeNull();
  });

  it('F2 просит переименование, Esc и крестик — закрыть окно', () => {
    const { onRename, onClose } = renderDialog();
    fireEvent.keyDown(shell(), { key: 'F2' });
    expect(onRename).toHaveBeenCalledWith('t1');
    fireEvent.keyDown(shell(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть список вкладок' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('клик по затемнению закрывает окно, клик по shell — нет', () => {
    const { onClose } = renderDialog();
    fireEvent.pointerDown(shell());
    expect(onClose).not.toHaveBeenCalled();
    const overlay = shell().parentElement;
    if (!overlay) throw new Error('затемнение окна не найдено');
    fireEvent.pointerDown(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('переключатель путей сообщает панели новое значение', () => {
    const { onTogglePaths } = renderDialog();
    const toggle = screen.getByRole('button', { name: 'Показывать полные пути' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(onTogglePaths).toHaveBeenCalledWith(true);
  });

  it('после закрытия вкладки курсор не остаётся за последней строкой', () => {
    const { rerender } = renderDialog();
    // Курсор на последней строке: от активной первой две стрелки вниз дают t3.
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorTab()).toBe('t3');
    rerender(
      <TabListDialog
        rows={rows.slice(0, 2)}
        showPaths={false}
        onActivate={vi.fn()}
        onCloseTab={vi.fn()}
        onRename={vi.fn()}
        onTogglePaths={vi.fn()}
        onSaveSet={vi.fn()}
        onLoadSet={vi.fn()}
        suggestedSetFile=""
        onClose={vi.fn()}
      />,
    );
    expect(cursorTab()).toBe('t2');
    // Подсветка обязана сидеть на той же живой строке, иначе видно курсор на
    // удалённой вкладке.
    expect(shell().querySelector('[data-cursor]')?.getAttribute('data-tab-row')).toBe('t2');
    // Шаг вниз продолжается от живой строки, а не от индекса за её концом.
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    expect(cursorTab()).toBe('t1');
  });

  it('клавиши окна не доходят до обработчика приложения', () => {
    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(event.key);
    document.addEventListener('keydown', listener);
    try {
      renderDialog();
      // `F2` без остановки всплытия открыл бы диалог переименования файла:
      // приложение слушает клавиатуру на `window`, а не под панелью.
      fireEvent.keyDown(shell(), { key: 'F2' });
      fireEvent.keyDown(shell(), { key: 'Enter' });
    } finally {
      document.removeEventListener('keydown', listener);
    }
    expect(seen).toEqual([]);
  });

  it('поле получает предложение панели, а пустое значение гасит обе кнопки', () => {
    renderDialog({ suggestedSetFile: '/tmp/a/tabs.txt' });
    expect(setField()).toHaveValue('/tmp/a/tabs.txt');
    expect(saveBtn()).toBeEnabled();
    expect(loadBtn()).toBeEnabled();
    // Пробел вместо пути — не путь: кнопки молчат, а не пишут файл вслепую.
    fireEvent.change(setField(), { target: { value: '   ' } });
    expect(saveBtn()).toBeDisabled();
    expect(loadBtn()).toBeDisabled();
  });

  it('кнопки отдают панели путь без полей вокруг', () => {
    const { onSaveSet, onLoadSet } = renderDialog();
    fireEvent.change(setField(), { target: { value: '  macmini:/tmp/tabs.txt ' } });
    fireEvent.click(saveBtn());
    expect(onSaveSet).toHaveBeenCalledWith('macmini:/tmp/tabs.txt');
    fireEvent.click(loadBtn());
    expect(onLoadSet).toHaveBeenLastCalledWith('macmini:/tmp/tabs.txt');
  });

  it('Enter в поле не переходит на вкладку и не трогает набор', () => {
    const { onActivate, onRename, onSaveSet, onLoadSet, onClose } = renderDialog({ suggestedSetFile: '/tmp/a/tabs.txt' });
    fireEvent.keyDown(setField(), { key: 'Enter' });
    fireEvent.keyDown(setField(), { key: 'F2' });
    expect(onActivate).not.toHaveBeenCalled();
    expect(onRename).not.toHaveBeenCalled();
    expect(onSaveSet).not.toHaveBeenCalled();
    expect(onLoadSet).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('знак закреплённой вкладки как настройка (TC 2.7, #332 (а))', () => {
  const lockedRows: TabListRow[] = [
    { id: 't1', label: 'a', path: '/tmp/a', active: true, locked: true },
    { id: 't2', label: 'b', path: '/tmp/b', active: false },
  ];

  it('по умолчанию показан перед заголовком закреплённой вкладки', () => {
    renderDialog({ rows: lockedRows });
    expect(document.querySelector('[data-tab-row="t1"] [data-tab-lock-mark]')?.textContent?.trim()).toBe('*');
    expect(document.querySelector('[data-tab-row="t2"] [data-tab-lock-mark]')).toBeNull();
  });

  it('выключенная настройка снимает знак и оставляет замок', () => {
    renderDialog({ rows: lockedRows, showLockMark: false });
    expect(document.querySelectorAll('[data-tab-lock-mark]')).toHaveLength(0);
    // Оформление уходит, защита остаётся: ряд помечен, кнопка ряда отключена и
    // объясняет причину, а имя кнопки не зависело от знака.
    expect(document.querySelector('[data-tab-row="t1"]')?.getAttribute('data-tab-locked')).toBe('true');
    expect((screen.getByRole('button', { name: 'Убрать вкладку a' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Перейти на вкладку a' }).textContent).toContain('a');
  });
});

describe('знак «!» вкладки не на сохранённом каталоге (TC 2.7, #332 (б))', () => {
  const rows: TabListRow[] = [
    { id: 't1', label: 'elsewhere', path: '/tmp/elsewhere', active: true, locked: true, diverges: true },
    { id: 't2', label: 'b', path: '/tmp/b', active: false, locked: true },
    { id: 't3', label: 'c', path: '/tmp/c', active: false },
  ];

  it('расхождение помечено знаком перед именем, совпадение — нет', () => {
    renderDialog({ rows });
    expect(document.querySelector('[data-tab-row="t1"] [data-tab-diverge-mark]')?.textContent?.trim()).toBe('!');
    // Мягкий замок на своём пути и свободная вкладка знака не получают: «!» описывает
    // расхождение, а не замок.
    expect(document.querySelector('[data-tab-row="t2"] [data-tab-diverge-mark]')).toBeNull();
    expect(document.querySelector('[data-tab-row="t3"] [data-tab-diverge-mark]')).toBeNull();
    expect(document.querySelector('[data-tab-row="t1"]')?.textContent).toBe('*!elsewhere/tmp/elsewhere');
  });

  it('настройка звёздочки не убирает знак расхождения и имя кнопки не меняется', () => {
    renderDialog({ rows, showLockMark: false });
    // Звёздочка — про замок, «!» — про другой путь: донор держит их в разных опциях,
    // поэтому одна настройка не может спрятать другой признак.
    expect(document.querySelectorAll('[data-tab-lock-mark]')).toHaveLength(0);
    expect(document.querySelector('[data-tab-row="t1"] [data-tab-diverge-mark]')?.textContent?.trim()).toBe('!');
    expect(document.querySelector('[data-tab-row="t1"] [data-tab-diverge-mark]')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('button', { name: 'Перейти на вкладку elsewhere' })).toBeTruthy();
  });
});
