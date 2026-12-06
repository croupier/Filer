import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from './SettingsDialog';
import type { SettingsPage } from './SettingsDialog';
import type { ColumnKey } from '../lib/columns';

function renderPanel(editor = '', columns: ColumnKey[] | null = null, initialPage?: SettingsPage) {
  const onApplySettings = vi.fn();
  const onApplyLimits = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <SettingsPanel
      initialSettings={{ editor, columns }}
      initialLimits={{ kibPerSec: 1024, priority: null }}
      initialPage={initialPage}
      onApplySettings={onApplySettings}
      onApplyLimits={onApplyLimits}
      onClose={onClose}
    />,
  );
  return { onApplySettings, onApplyLimits, onClose, ...view };
}

const field = () => screen.getByRole('textbox', { name: 'Своя программа для правки' });
const box = (label: string) => screen.getByRole('checkbox', { name: `Колонка ${label}` });
const page = () => document.querySelector('[data-settings-page]')?.getAttribute('data-settings-page');
const columnsState = () => document.querySelector('[data-columns-state]')?.getAttribute('data-columns-state');
const summary = () => document.querySelector('[data-settings-summary]')?.getAttribute('data-settings-summary');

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

    expect(onApplySettings).toHaveBeenCalledWith({ editor: 'code', columns: null });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('Enter в поле применяет настройку тем же путем, что и кнопка', () => {
    const { onApplySettings, onClose } = renderPanel();

    fireEvent.change(field(), { target: { value: 'notepad2.exe' } });
    fireEvent.keyDown(field(), { key: 'Enter' });

    expect(onApplySettings).toHaveBeenCalledWith({ editor: 'notepad2.exe', columns: null });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('сброс возвращает штатную программу, но не применяет её', () => {
    const { onApplySettings } = renderPanel('notepad2.exe');

    expect(summary()).toBe('правка: notepad2.exe · колонки: штатный набор');
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));

    expect(field()).toHaveValue('');
    expect(summary()).toBe('правка: штатная программа ОС · колонки: штатный набор');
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

describe('SettingsPanel: состав колонок (TC 3.6 шаг 1)', () => {
  it('без своего набора чекбоксы показывают подробный набор и состояние «штатный»', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    expect(page()).toBe('columns');
    expect(columnsState()).toBe('preset');
    expect(box('Имя')).toBeChecked();
    expect(box('Размер')).toBeChecked();
    expect(box('Изменён')).toBeChecked();
    expect(box('Расширение')).not.toBeChecked();
    expect(summary()).toBe('правка: штатная программа ОС · колонки: штатный набор');
  });

  it('со своим набором чекбоксы показывают его и состояние «свой»', () => {
    renderPanel('', ['name', 'extension']);
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    expect(columnsState()).toBe('custom');
    expect(box('Расширение')).toBeChecked();
    expect(box('Размер')).not.toBeChecked();
    expect(summary()).toBe('правка: штатная программа ОС · колонки: Имя · Расширение');
  });

  it('колонка имени не снимается', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    expect(box('Имя')).toBeDisabled();
    expect(box('Имя')).toBeChecked();
    expect(screen.getByText('обязательная')).toBeVisible();
  });

  it('добавление колонки включает свой набор и применяет его целиком', () => {
    const { onApplySettings, onClose } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(box('Расширение'));
    expect(columnsState()).toBe('custom');
    expect(summary()).toBe('правка: штатная программа ОС · колонки: Имя · Размер · Изменён · Расширение');

    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith({
      editor: '',
      columns: ['name', 'size', 'modified', 'extension'],
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('снятие колонки не трогает имя и не отдаёт пустой набор', () => {
    const { onApplySettings } = renderPanel('', ['name', 'size', 'extension']);
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(box('Размер'));
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    expect(onApplySettings).toHaveBeenCalledWith({ editor: '', columns: ['name', 'extension'] });
  });

  it('сброс снимает свой набор, но не применяет его', () => {
    const { onApplySettings } = renderPanel('', ['name', 'extension']);
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));

    expect(columnsState()).toBe('preset');
    expect(box('Изменён')).toBeChecked();
    expect(box('Расширение')).not.toBeChecked();
    expect(onApplySettings).not.toHaveBeenCalled();
  });

  it('порядок колонок не зависит от порядка переключений', () => {
    renderPanel('', ['name', 'size', 'modified', 'extension']);
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(box('Размер'));
    fireEvent.click(box('Размер'));

    expect(summary()).toBe('правка: штатная программа ОС · колонки: Имя · Размер · Изменён · Расширение');
  });

  it('черновик набора переживает переход между страницами', () => {
    const { onApplySettings } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));
    fireEvent.click(box('Изменён'));

    fireEvent.click(screen.getByRole('button', { name: 'Правка' }));
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    expect(box('Изменён')).not.toBeChecked();
    expect(onApplySettings).not.toHaveBeenCalled();
  });
});

describe('SettingsPanel: страница при открытии (TC 3.6 шаг 2)', () => {
  it('вход из пункта меню открывается на странице «Колонки»', () => {
    renderPanel('', null, 'columns');

    expect(page()).toBe('columns');
    expect(screen.getByRole('button', { name: 'Колонки' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Правка' })).not.toHaveAttribute('aria-current');
    expect(screen.queryByRole('textbox', { name: 'Своя программа для правки' })).toBeNull();
  });

  it('со своим набором страница показывает его без перехода по вкладкам', () => {
    renderPanel('', ['name', 'extension'], 'columns');

    expect(columnsState()).toBe('custom');
    expect(box('Расширение')).toBeChecked();
    expect(box('Изменён')).not.toBeChecked();
  });

  it('страница передачи открывается тем же параметром', () => {
    renderPanel('', null, 'transfer');

    expect(page()).toBe('transfer');
    expect(screen.getByRole('button', { name: '1 МБ/с' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('после открытия на колонках страницы переключаются обычно', () => {
    renderPanel('vi', null, 'columns');
    fireEvent.click(screen.getByRole('button', { name: 'Правка' }));

    expect(page()).toBe('editor');
    expect(field()).toHaveValue('vi');
  });
});
