import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from './SettingsDialog';

function renderPanel(editor = '') {
  const onApplySettings = vi.fn();
  const onApplyLimits = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <SettingsPanel
      initialSettings={{ editor }}
      initialLimits={{ kibPerSec: 1024, priority: null }}
      onApplySettings={onApplySettings}
      onApplyLimits={onApplyLimits}
      onClose={onClose}
    />,
  );
  return { onApplySettings, onApplyLimits, onClose, ...view };
}

const field = () => screen.getByRole('textbox', { name: 'Своя программа для правки' });
const page = () => document.querySelector('[data-settings-page]')?.getAttribute('data-settings-page');

describe('SettingsPanel', () => {
  it('открывается на странице правки со значением из настройки', () => {
    renderPanel('notepad2.exe');

    expect(page()).toBe('editor');
    expect(field()).toHaveValue('notepad2.exe');
    expect(field()).toHaveAttribute('placeholder', 'штатная программа ОС');
    expect(screen.getByRole('button', { name: 'Правка' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Передача' })).not.toHaveAttribute('aria-current');
  });

  it('страницы переключаются, и черновик правки переживает переход', () => {
    const { onApplySettings } = renderPanel();

    fireEvent.change(field(), { target: { value: 'micro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Передача' }));
    expect(page()).toBe('transfer');
    expect(screen.queryByRole('textbox', { name: 'Своя программа для правки' })).toBeNull();
    expect(screen.getByRole('button', { name: '1 МБ/с' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Правка' }));
    expect(page()).toBe('editor');
    expect(field()).toHaveValue('micro');
    expect(onApplySettings).not.toHaveBeenCalled();
  });

  it('применение отдаёт вычищенное значение и закрывает окно', () => {
    const { onApplySettings, onClose } = renderPanel();

    fireEvent.change(field(), { target: { value: '  code  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    expect(onApplySettings).toHaveBeenCalledWith({ editor: 'code' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('Enter в поле применяет настройку тем же путем, что и кнопка', () => {
    const { onApplySettings, onClose } = renderPanel();

    fireEvent.change(field(), { target: { value: 'notepad2.exe' } });
    fireEvent.keyDown(field(), { key: 'Enter' });

    expect(onApplySettings).toHaveBeenCalledWith({ editor: 'notepad2.exe' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('сброс возвращает штатную программу, но не применяет её', () => {
    const { onApplySettings } = renderPanel('notepad2.exe');

    expect(screen.getByText('правка: notepad2.exe')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));

    expect(field()).toHaveValue('');
    expect(screen.getByText('правка: штатная программа ОС')).toBeVisible();
    expect(document.querySelector('[data-settings-summary]')?.getAttribute('data-settings-summary')).toBe(
      'правка: штатная программа ОС',
    );
    expect(onApplySettings).not.toHaveBeenCalled();
  });

  it('отмена закрывает окно, не трогая живую настройку', () => {
    const { onApplySettings, onClose } = renderPanel('micro');

    fireEvent.change(field(), { target: { value: 'vi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));

    expect(onApplySettings).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('страница передачи отдаёт лимиты своему обработчику и не трогает правку', () => {
    const { onApplySettings, onApplyLimits, onClose } = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Передача' }));
    fireEvent.click(screen.getByRole('button', { name: '10 МБ/с' }));
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    expect(onApplyLimits).toHaveBeenCalledWith({ kibPerSec: 10240, priority: null });
    expect(onApplySettings).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
