import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from './SettingsDialog';
import type { SettingsPage } from './SettingsDialog';
import type { ColumnKey } from '../lib/columns';
import { DEFAULT_SETTINGS } from '../lib/settings';
import type { PanelColumns, PanelSide, PanelWidths } from '../lib/settings';

/// Оба набора пусты: стороны без своего набора остаются на пресете.
const NO_COLUMNS: PanelColumns = { left: null, right: null };

/// Ширины панелей по умолчанию пусты: состав и ширина живут в разных ключах,
/// поэтому проверки набора не должны зависеть от второго поля.
const NO_WIDTHS: PanelWidths = { left: {}, right: {} };

/// Проверки состава не про стороны панели — им нужен набор «везде».
const both = (keys: ColumnKey[]): PanelColumns => ({ left: keys, right: keys });

function renderPanel(editor = '', columns: PanelColumns = NO_COLUMNS, initialPage?: SettingsPage) {
  const onApplySettings = vi.fn();
  const onApplyLimits = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <SettingsPanel
      initialSettings={{ ...DEFAULT_SETTINGS, editor, columns }}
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

/// Доступное имя чекбокса держит панель: без него две группы дали бы по элементу
/// на каждую колонку, и проверка молча взяла бы первую попавшуюся.
const box = (label: string, side: PanelSide = 'left') =>
  screen.getByRole('checkbox', { name: `Колонка ${label} в ${side === 'left' ? 'левой панели' : 'правой панели'}` });

const page = () => document.querySelector('[data-settings-page]')?.getAttribute('data-settings-page');
const columnsState = (side: PanelSide = 'left') =>
  document.querySelector(`[data-columns-panel="${side}"]`)?.getAttribute('data-columns-state');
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

    expect(onApplySettings).toHaveBeenCalledWith({ editor: 'code', columns: NO_COLUMNS, columnWidths: NO_WIDTHS });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('Enter в поле применяет настройку тем же путем, что и кнопка', () => {
    const { onApplySettings, onClose } = renderPanel();

    fireEvent.change(field(), { target: { value: 'notepad2.exe' } });
    fireEvent.keyDown(field(), { key: 'Enter' });

    expect(onApplySettings).toHaveBeenCalledWith({
      editor: 'notepad2.exe',
      columns: NO_COLUMNS,
      columnWidths: NO_WIDTHS,
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('сброс возвращает штатную программу, но не применяет её', () => {
    const { onApplySettings } = renderPanel('notepad2.exe');

    expect(summary()).toBe('правка: notepad2.exe · колонки: левая — штатный набор, правая — штатный набор');
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));

    expect(field()).toHaveValue('');
    expect(summary()).toBe('правка: штатная программа ОС · колонки: левая — штатный набор, правая — штатный набор');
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
    // Обе группы названы: без заголовка пользователь не понимает, где правит.
    expect(screen.getByText('Левая панель')).toBeVisible();
    expect(screen.getByText('Правая панель')).toBeVisible();
    for (const side of ['left', 'right'] as PanelSide[]) {
      expect(columnsState(side)).toBe('preset');
      expect(box('Имя', side)).toBeChecked();
      expect(box('Размер', side)).toBeChecked();
      expect(box('Изменён', side)).toBeChecked();
      expect(box('Расширение', side)).not.toBeChecked();
    }
    expect(summary()).toBe('правка: штатная программа ОС · колонки: левая — штатный набор, правая — штатный набор');
  });

  it('со своим набором чекбоксы показывают его и состояние «свой»', () => {
    renderPanel('', both(['name', 'extension']));
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    expect(columnsState()).toBe('custom');
    expect(box('Расширение')).toBeChecked();
    expect(box('Размер')).not.toBeChecked();
    expect(summary()).toBe('правка: штатная программа ОС · колонки: левая — Имя · Расширение, правая — Имя · Расширение');
  });

  it('колонка имени не снимается ни на одной панели', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    for (const side of ['left', 'right'] as PanelSide[]) {
      expect(box('Имя', side)).toBeDisabled();
      expect(box('Имя', side)).toBeChecked();
    }
    expect(screen.getAllByText('обязательная')).toHaveLength(2);
  });

  it('добавление колонки включает свой набор и применяет его целиком', () => {
    const { onApplySettings, onClose } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(box('Расширение'));
    expect(columnsState('left')).toBe('custom');
    expect(columnsState('right')).toBe('preset');
    expect(summary()).toBe(
      'правка: штатная программа ОС · колонки: левая — Имя · Размер · Изменён · Расширение, правая — штатный набор',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith({
      editor: '',
      columns: { left: ['name', 'size', 'modified', 'extension'], right: null },
      columnWidths: NO_WIDTHS,
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('галочки правой панели считаются по правой, а не по левой', () => {
    renderPanel('', { left: ['name', 'size'], right: ['name', 'extension'] });
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    expect(box('Размер', 'left')).toBeChecked();
    expect(box('Размер', 'right')).not.toBeChecked();
    expect(box('Расширение', 'left')).not.toBeChecked();
    expect(box('Расширение', 'right')).toBeChecked();
  });

  it('правка набора одной панели не трогает набор другой', () => {
    const { onApplySettings } = renderPanel('', { left: ['name', 'size'], right: ['name', 'extension'] });
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(box('Изменён', 'left'));

    expect(columnsState('right')).toBe('custom');
    expect(box('Изменён', 'right')).not.toBeChecked();
    expect(box('Расширение', 'right')).toBeChecked();
    expect(onApplySettings).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith({
      editor: '',
      columns: { left: ['name', 'size', 'modified'], right: ['name', 'extension'] },
      columnWidths: NO_WIDTHS,
    });
  });

  it('снятие колонки не трогает имя и не отдаёт пустой набор', () => {
    const { onApplySettings } = renderPanel('', both(['name', 'size', 'extension']));
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(box('Размер'));
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    expect(onApplySettings).toHaveBeenCalledWith({
      editor: '',
      columns: { left: ['name', 'extension'], right: ['name', 'size', 'extension'] },
      columnWidths: NO_WIDTHS,
    });
  });

  it('сброс снимает свои наборы обеих панелей, но не применяет их', () => {
    const { onApplySettings } = renderPanel('', both(['name', 'extension']));
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));

    for (const side of ['left', 'right'] as PanelSide[]) {
      expect(columnsState(side)).toBe('preset');
      expect(box('Изменён', side)).toBeChecked();
      expect(box('Расширение', side)).not.toBeChecked();
    }
    expect(onApplySettings).not.toHaveBeenCalled();
  });

  it('порядок колонок не зависит от порядка переключений', () => {
    renderPanel('', both(['name', 'size', 'modified', 'extension']));
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(box('Размер'));
    fireEvent.click(box('Размер'));

    expect(summary()).toBe(
      'правка: штатная программа ОС · колонки: левая — Имя · Размер · Изменён · Расширение, правая — Имя · Размер · Изменён · Расширение',
    );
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
    renderPanel('', NO_COLUMNS, 'columns');

    expect(page()).toBe('columns');
    expect(screen.getByRole('button', { name: 'Колонки' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Правка' })).not.toHaveAttribute('aria-current');
    expect(screen.queryByRole('textbox', { name: 'Своя программа для правки' })).toBeNull();
  });

  it('со своим набором страница показывает его без перехода по вкладкам', () => {
    renderPanel('', both(['name', 'extension']), 'columns');

    expect(columnsState()).toBe('custom');
    expect(box('Расширение')).toBeChecked();
    expect(box('Изменён')).not.toBeChecked();
  });

  it('страница передачи открывается тем же параметром', () => {
    renderPanel('', NO_COLUMNS, 'transfer');

    expect(page()).toBe('transfer');
    expect(screen.getByRole('button', { name: '1 МБ/с' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('после открытия на колонках страницы переключаются обычно', () => {
    renderPanel('vi', NO_COLUMNS, 'columns');
    fireEvent.click(screen.getByRole('button', { name: 'Правка' }));

    expect(page()).toBe('editor');
    expect(field()).toHaveValue('vi');
  });
});
