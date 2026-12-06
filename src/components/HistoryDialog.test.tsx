import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { HistoryDialog } from './HistoryDialog';
import type { Visit } from '../lib/navigationHistory';

// Порядок массива = порядок последних входов (сверху древнейший), поэтому
// «недавние» — это список наоборот, а «часто используемые» — по счётчику.
const visits: Visit[] = [
  { path: '/tmp/alpha', visits: 2 },
  { path: '/tmp/beta', visits: 3 },
  { path: '/work/src', visits: 1 },
];

function renderDialog(over: Partial<ComponentProps<typeof HistoryDialog>> = {}) {
  const handlers = {
    onPick: vi.fn(),
    onSwitch: vi.fn(),
    onClose: vi.fn(),
  };
  const result = render(
    <HistoryDialog kind="recent" visits={visits} currentPath="/tmp/beta" {...handlers} {...over} />,
  );
  return { ...result, ...handlers };
}

const shell = (name = 'История каталогов') => screen.getByRole('dialog', { name });
const cursorPath = (name = 'История каталогов') => shell(name).getAttribute('data-cursor-path');
const field = () => screen.getByRole('textbox', { name: 'Поиск по истории каталогов' }) as HTMLInputElement;
const rowPaths = () => Array.from(document.querySelectorAll('[data-history-row]')).map((node) => node.getAttribute('data-history-row'));
const visitsOf = (path: string) => document.querySelector(`[data-history-row="${path}"]`)?.querySelector('[data-history-visits]')?.textContent;
const counter = () => document.querySelector('[data-history-count]')?.textContent;

describe('окно «История каталогов» (TC 3.10)', () => {
  it('перечисляет недавние от свежего входа, берёт фокус и помечает текущий каталог', () => {
    renderDialog();
    expect(rowPaths()).toEqual(['/work/src', '/tmp/beta', '/tmp/alpha']);
    expect(visitsOf('/tmp/beta')).toBe('3');
    expect(document.activeElement).toBe(shell());
    expect(cursorPath()).toBe('/work/src');
    expect(screen.getByRole('button', { name: 'Перейти в /tmp/beta' }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: 'Перейти в /work/src' }).getAttribute('aria-current')).toBeNull();
  });

  it('режим «часто используемые» ставит частоту выше свежести', () => {
    renderDialog({ kind: 'frequent' });
    expect(shell('Часто используемые каталоги')).toBeTruthy();
    expect(rowPaths()).toEqual(['/tmp/beta', '/tmp/alpha', '/work/src']);
  });

  it('поиск фильтрует по подстроке без учёта регистра и считает выдачу', () => {
    renderDialog();
    fireEvent.change(field(), { target: { value: 'TMP/' } });
    expect(rowPaths()).toEqual(['/tmp/beta', '/tmp/alpha']);
    expect(counter()).toBe('2');
    fireEvent.change(field(), { target: { value: 'zzz' } });
    expect(rowPaths()).toEqual([]);
    expect(counter()).toBe('0');
    expect(screen.getByText('Ничего не найдено по запросу.')).toBeTruthy();
  });

  it('стрелки двигают курсор по кругу, Enter и клик ведут в каталог', () => {
    const { onPick } = renderDialog();
    fireEvent.keyDown(shell(), { key: 'ArrowUp' });
    expect(cursorPath()).toBe('/tmp/alpha');
    fireEvent.keyDown(shell(), { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith('/tmp/alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Перейти в /work/src' }));
    expect(onPick).toHaveBeenCalledWith('/work/src');
  });

  it('стрелки из поля поиска двигают тот же курсор', () => {
    renderDialog();
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(cursorPath()).toBe('/tmp/beta');
  });

  it('Enter из поля поиска ведёт в каталог под курсором', () => {
    const { onPick } = renderDialog();
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith('/tmp/beta');
  });

  it('новый запрос ставит курсор на первую строку отфильтрованного списка', () => {
    renderDialog();
    fireEvent.keyDown(shell(), { key: 'ArrowUp' });
    expect(cursorPath()).toBe('/tmp/alpha');
    fireEvent.change(field(), { target: { value: 'work' } });
    expect(rowPaths()).toEqual(['/work/src']);
    expect(cursorPath()).toBe('/work/src');
  });

  it('клавиши окна не уходят обработчику выше', () => {
    let leaked = 0;
    render(
      <div onKeyDown={() => { leaked += 1; }}>
        <HistoryDialog kind="recent" visits={visits} currentPath="/tmp/beta" onPick={vi.fn()} onSwitch={vi.fn()} onClose={vi.fn()} />
      </div>,
    );
    fireEvent.keyDown(shell(), { key: 'Escape' });
    fireEvent.keyDown(shell(), { key: 'ArrowDown' });
    fireEvent.keyDown(shell(), { key: 'Enter' });
    expect(leaked).toBe(0);
  });

  it('Tab и переключатель в шапке меняют список', () => {
    const { onSwitch } = renderDialog();
    fireEvent.keyDown(shell(), { key: 'Tab' });
    expect(onSwitch).toHaveBeenCalledWith('frequent');
    fireEvent.click(screen.getByRole('button', { name: 'Часто используемые' }));
    expect(onSwitch).toHaveBeenCalledWith('frequent');
  });

  it('первая Escape чистит запрос, вторая закрывает окно', () => {
    const { onClose } = renderDialog();
    fireEvent.change(field(), { target: { value: 'tmp' } });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field().value).toBe('');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(shell(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('пустой журнал говорит, что каталогов нет, и Enter ничего не выбирает', () => {
    const { onPick } = renderDialog({ visits: [] });
    expect(screen.getByText('Каталогов в истории нет.')).toBeTruthy();
    expect(cursorPath()).toBe('');
    fireEvent.keyDown(shell(), { key: 'Enter' });
    expect(onPick).not.toHaveBeenCalled();
  });

  it('клик по подложке закрывает окно, клик внутри — нет', () => {
    const { onClose } = renderDialog();
    fireEvent.pointerDown(shell());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.querySelector('.fixed.inset-0') as Element);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
