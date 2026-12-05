import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LimitsPanel } from './LimitsDialog';

describe('LimitsPanel', () => {
  it('помечает уже сохранённые значения, а не первый шаг списка', () => {
    render(
      <LimitsPanel
        initial={{ kibPerSec: 2048, priority: 'low' }}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: '2 МБ/с' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Ниже обычного' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Без ограничения' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Обычный' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('отдаёт выбранные шаги целиком и закрывает диалог', () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    render(<LimitsPanel initial={{ kibPerSec: null, priority: null }} onApply={onApply} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: '5 МБ/с' }));
    fireEvent.click(screen.getByRole('button', { name: 'Минимальный' }));
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    expect(onApply).toHaveBeenCalledOnce();
    expect(onApply).toHaveBeenCalledWith({ kibPerSec: 5120, priority: 'idle' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('пересчитывает итоговую строку на каждый клик', () => {
    render(<LimitsPanel initial={{ kibPerSec: null, priority: null }} onApply={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByText('передача без ограничений')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '256 КБ/с' }));
    expect(screen.getByText('лимит 256 КБ/с')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Обычный' }));
    expect(screen.getByText('лимит 256 КБ/с')).toBeTruthy();
  });

  it('сброс оставляет диалог открытым и ничего не применяет', () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    render(
      <LimitsPanel
        initial={{ kibPerSec: 10240, priority: 'idle' }}
        onApply={onApply}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));

    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('передача без ограничений')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Без ограничения' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('отмена не меняет настройку', () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    render(<LimitsPanel initial={{ kibPerSec: null, priority: null }} onApply={onApply} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: '1 МБ/с' }));
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));

    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
