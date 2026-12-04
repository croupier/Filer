import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ContextMenu } from './ContextMenu';
import type { MenuNode } from './MenuSurface';

const items: MenuNode[] = [
  { label: 'Открыть', action: 'entry.open' },
  { label: 'Копировать', action: 'entry.copy-path' },
  { label: 'Свойства', action: 'entry.properties' },
];

describe('ContextMenu', () => {
  it('собственная прокрутка меню не закрывает его (#211)', () => {
    const onClose = vi.fn();
    render(<ContextMenu items={items} x={40} y={60} onAction={vi.fn()} onClose={onClose} />);

    const shell = screen.getByRole('menu');
    // Клавиатура доводит фокус до невидимого пункта, браузер прокручивает
    // оболочку: меню от этого схлопывалось, и нижние пункты были недостижимы.
    fireEvent.scroll(shell);
    expect(onClose).not.toHaveBeenCalled();

    // Прокрутка вне оболочки уносит якорь — закрытие остаётся.
    fireEvent.scroll(document.body);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('End переводит фокус на последний пункт, не закрывая меню', () => {
    const onClose = vi.fn();
    render(<ContextMenu items={items} x={40} y={60} onAction={vi.fn()} onClose={onClose} />);

    const buttons = screen.getAllByRole('menuitem');
    buttons[0]?.focus();
    fireEvent.keyDown(buttons[0]!, { key: 'End' });

    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    expect(onClose).not.toHaveBeenCalled();
  });
});
