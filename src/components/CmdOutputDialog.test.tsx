import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { CmdOutputDialog } from './CmdOutputDialog';
import type { CommandOutcome } from '../lib/files';

function outcome(patch: Partial<CommandOutcome> = {}): CommandOutcome {
  return {
    exit: 0,
    output: '',
    truncated: false,
    timedOut: false,
    cancelled: false,
    lossy: false,
    durationMs: 12,
    directory: null,
    ...patch,
  };
}

const many = Array.from({ length: 25 }, (_, index) => `строка ${index + 1}`).join('\n');

function renderDialog(over: Partial<ComponentProps<typeof CmdOutputDialog>> = {}) {
  const handlers = { onCopy: vi.fn(), onClose: vi.fn() };
  const props: ComponentProps<typeof CmdOutputDialog> = {
    line: 'dir /s',
    dir: '/tmp/home',
    outcome: outcome({ output: many }),
    ...handlers,
    ...over,
  };
  const result = render(<CmdOutputDialog {...props} />);
  return { ...result, ...handlers, props };
}

const shell = () => screen.getByRole('dialog', { name: 'Вывод команды' });
const body = () => document.querySelector('[data-cmdout-body]') as HTMLElement;
const text = () => document.querySelector('[data-cmdout-text]')?.textContent ?? null;
const attr = (name: string) => shell().getAttribute(name);
const key = (keyName: string, init: Record<string, unknown> = {}) =>
  fireEvent.keyDown(shell(), { key: keyName, ...init });

/// jsdom не моделирует размеры, а прокрут окна считается именно по ним: тест сам
/// задаёт видимую высоту и полную высоту тела.
function setScrollSize(clientHeight: number, scrollHeight: number) {
  const node = body();
  Object.defineProperty(node, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(node, 'scrollHeight', { value: scrollHeight, configurable: true });
}

describe('окно полного вывода команды (TC 3.7, #255 (б), шаг 1)', () => {
  it('показывает команду целиком, каталог запуска и берёт фокус', () => {
    const line = `ping ${'10.0.0.'.padEnd(1, '')}${'1'.repeat(80)} -n 5`;
    renderDialog({ line });
    expect(screen.getByText(line)).toBeTruthy();
    expect(document.querySelector('[data-cmdout-dir]')?.textContent).toBe('/tmp/home');
    expect(document.activeElement).toBe(shell());
  });

  it('тело показывается строками журнала — всеми, а не первыми двадцатью', () => {
    renderDialog();
    expect(text()).toBe(many);
    expect(attr('data-cmdout-rows')).toBe('25');
    expect(attr('data-cmdout-hidden')).toBe('5');
  });

  it('тело не переносит строки и остаётся с горизонтальным прокрутом', () => {
    // Команды печатают таблицы пробелами: перенос по ширине окна смешал бы
    // колонки, а `overflow-hidden` отнял бы доступ к длинным строкам.
    renderDialog();
    const classes = (document.querySelector('[data-cmdout-text]')?.getAttribute('class') ?? '').split(' ');
    expect(classes).toContain('whitespace-pre');
    expect(classes).not.toContain('whitespace-pre-wrap');
    expect((body().getAttribute('class') ?? '').split(' ')).toContain('overflow-auto');
  });

  it('итог в шапке называет код, длительность и число строк вывода', () => {
    renderDialog({ outcome: outcome({ output: 'раз\nдва', exit: 3, durationMs: 250 }) });
    const summary = document.querySelector('[data-cmdout-summary]')?.textContent ?? '';
    expect(summary).toContain('код 3');
    expect(summary).toContain('250 мс');
    expect(summary).toContain('строк вывода 2');
  });

  it('плашка журнала называет предел и размер тела', () => {
    renderDialog();
    const journal = document.querySelector('[data-cmdout-journal]')?.textContent ?? '';
    expect(journal).toContain('20');
    expect(journal).toContain('25');
  });

  it('вывод, целиком влезший в журнал, плашки не получает', () => {
    renderDialog({ outcome: outcome({ output: 'раз\nдва' }) });
    expect(document.querySelector('[data-cmdout-journal]')).toBeNull();
  });

  it('пустой вывод назван пустым, и копировать его не предлагается', () => {
    renderDialog({ outcome: outcome({ output: '' }) });
    expect(screen.getByText('Команда ничего не вывела.')).toBeTruthy();
    expect(text()).toBeNull();
    expect(attr('data-cmdout-rows')).toBe('0');
    expect(screen.getByRole('button', { name: 'Скопировать вывод' })).toHaveAttribute('disabled');
  });

  it('усечение названо потолком оболочки', () => {
    renderDialog({ outcome: outcome({ output: 'a', truncated: true }) });
    expect(document.querySelector('[data-cmdout-notice]')?.textContent).toContain('64.0 КиБ');
  });

  it('снятие по времени названо числом секунд', () => {
    renderDialog({ outcome: outcome({ output: 'a', timedOut: true }) });
    expect(document.querySelector('[data-cmdout-notice]')?.textContent).toContain('60 с');
  });

  it('нечитаемые байты названы заменителем', () => {
    renderDialog({ outcome: outcome({ output: 'a', lossy: true }) });
    expect(document.querySelector('[data-cmdout-notice]')?.textContent).toContain('заменителем');
  });

  it('целое тело никакой плашки неполноты не получает', () => {
    renderDialog({ outcome: outcome({ output: 'a' }) });
    expect(document.querySelector('[data-cmdout-notice]')).toBeNull();
  });

  it('стрелки прокручивают тело окна, а не список под ним', () => {
    renderDialog();
    expect(key('ArrowDown')).toBe(false);
    expect(body().scrollTop).toBe(20);
    key('ArrowDown');
    expect(body().scrollTop).toBe(40);
    key('ArrowUp');
    expect(body().scrollTop).toBe(20);
  });

  it('PgUp/PgDn идут на видимую высоту, Home и End — к краям тела', () => {
    renderDialog();
    setScrollSize(300, 5000);
    key('PageDown');
    expect(body().scrollTop).toBe(300);
    key('PageUp');
    expect(body().scrollTop).toBe(0);
    key('PageUp');
    expect(body().scrollTop).toBe(-300);
    key('End');
    expect(body().scrollTop).toBe(5000);
    key('Home');
    expect(body().scrollTop).toBe(0);
  });

  it('связка с Ctrl прокрутку не перехватывает: нативное копирование и вставка остаются', () => {
    renderDialog();
    expect(key('ArrowDown', { ctrlKey: true })).toBe(true);
    expect(body().scrollTop).toBe(0);
    expect(key('PageDown', { ctrlKey: true })).toBe(true);
    expect(body().scrollTop).toBe(0);
  });

  it('буква c копирует весь вывод, с Ctrl она остаётся нативной', () => {
    const { onCopy } = renderDialog();
    expect(key('c')).toBe(false);
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(key('C', { shiftKey: true })).toBe(false);
    expect(onCopy).toHaveBeenCalledTimes(2);
    expect(key('c', { ctrlKey: true })).toBe(true);
    expect(onCopy).toHaveBeenCalledTimes(2);
  });

  it('c на пустом выводе копирование не вызывает', () => {
    const { onCopy } = renderDialog({ outcome: outcome({ output: '' }) });
    key('c');
    expect(onCopy).not.toHaveBeenCalled();
  });

  it('кнопка копирования ведёт в тот же обработчик, что и буква', () => {
    const { onCopy } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать вывод' }));
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it('Esc, крестик и клик по подложке закрывают окно, клик внутри — нет', () => {
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть вывод команды' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Гашение обязательно: без него Escape дошёл бы и до панели под окном.
    expect(fireEvent.keyDown(shell(), { key: 'Escape' })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(2);

    const overlay = shell().parentElement as HTMLElement;
    fireEvent.pointerDown(shell(), { target: shell() });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.pointerDown(overlay, { target: overlay });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('клавиши окна не уходят документу', () => {
    const spy = vi.fn();
    document.addEventListener('keydown', spy);
    renderDialog();
    key('ArrowDown');
    key('Enter');
    key('Delete');
    key('Escape');
    document.removeEventListener('keydown', spy);
    expect(spy).not.toHaveBeenCalled();
  });

  it('подсказка называет прокрутку, копирование и предел журнала', () => {
    renderDialog();
    const hint = Array.from(document.querySelectorAll('p')).map((node) => node.textContent).join(' ');
    expect(hint).toContain('PgUp/PgDn');
    expect(hint).toContain('Home/End');
    expect(hint).toContain('Esc');
    expect(hint).toContain('держит 20 строк(и)');
  });
});
