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

function renderPanel(
  editor = '',
  columns: PanelColumns = NO_COLUMNS,
  initialPage?: SettingsPage,
  extra: { cmdHistory?: readonly string[]; settings?: Partial<typeof DEFAULT_SETTINGS> } = {},
) {
  const onApplySettings = vi.fn();
  const onApplyLimits = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <SettingsPanel
      initialSettings={{ ...DEFAULT_SETTINGS, editor, columns, ...extra.settings }}
      initialLimits={{ kibPerSec: 1024, priority: null }}
      cmdHistory={extra.cmdHistory ?? []}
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

    expect(onApplySettings).toHaveBeenCalledWith({ editor: 'code', columns: NO_COLUMNS, columnWidths: NO_WIDTHS, hexBytesPerLine: 16, saveCmdHistory: false, cmdHistory: [], showTabLockMark: true, tabLockReturnOnSwitch: true, quickViewWidth: null, windowGeometries: {}, syncBrowse: false, sessionColors: {}, sshClient: '' });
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
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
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
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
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
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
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
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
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

  it('снятая и возвращённая колонка встаёт в конец набора, остальные не сдвигаются', () => {
    renderPanel('', both(['name', 'size', 'modified', 'extension']));
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(box('Размер'));
    fireEvent.click(box('Размер'));

    // Клик по галочке касается одной стороны: правая остаётся на сохранённом
    // порядке, каким он пришёл из настройки.
    expect(summary()).toBe(
      'правка: штатная программа ОС · колонки: левая — Имя · Изменён · Расширение · Размер, правая — Имя · Размер · Изменён · Расширение',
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

describe('порядок колонок в окне настроек (TC 3.6 шаг 5, #252 (в))', () => {
  const dative = (side: PanelSide) => (side === 'left' ? 'левой панели' : 'правой панели');
  const orderOf = (side: PanelSide = 'left') =>
    document.querySelector(`[data-columns-panel="${side}"]`)?.getAttribute('data-columns-order');
  const rowsOf = (side: PanelSide = 'left') =>
    Array.from(document.querySelectorAll(`[data-columns-panel="${side}"] [data-column-row]`)).map((node) =>
      node.getAttribute('data-column-row'),
    );
  const up = (label: string, side: PanelSide = 'left') =>
    screen.getByRole('button', { name: `Выше: колонка ${label} в ${dative(side)}` });
  const down = (label: string, side: PanelSide = 'left') =>
    screen.getByRole('button', { name: `Ниже: колонка ${label} в ${dative(side)}` });

  it('строки идут в сохранённом порядке, снятые колонки — после набора', () => {
    renderPanel('', { left: ['name', 'extension', 'size'], right: null });
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    expect(orderOf('left')).toBe('name extension size');
    expect(rowsOf('left')).toEqual(['name', 'extension', 'size', 'modified']);
  });

  it('стрелка двигает колонку только в своей панели', () => {
    renderPanel('', { left: ['name', 'extension', 'size'], right: ['name', 'size', 'modified'] });
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(down('Расширение', 'left'));

    expect(orderOf('left')).toBe('name size extension');
    expect(orderOf('right')).toBe('name size modified');

    fireEvent.click(down('Размер', 'right'));

    expect(orderOf('right')).toBe('name modified size');
    expect(orderOf('left')).toBe('name size extension');
  });

  it('стрелки двигают колонку в обе стороны', () => {
    renderPanel('', { left: ['name', 'extension', 'size'], right: null });
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(down('Расширение'));
    expect(orderOf('left')).toBe('name size extension');

    fireEvent.click(up('Расширение'));
    expect(orderOf('left')).toBe('name extension size');
  });

  it('у имени стрелок нет, и первая колонка не поднимается выше него', () => {
    renderPanel('', both(['name', 'size', 'modified']));
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    expect(rowsOf('left')[0]).toBe('name');
    expect(screen.queryByRole('button', { name: 'Выше: колонка Имя в левой панели' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ниже: колонка Имя в левой панели' })).toBeNull();
    expect(up('Размер')).toBeDisabled();
    fireEvent.click(up('Размер'));
    expect(orderOf()).toBe('name size modified');
  });

  it('за конец списка колонка не уходит', () => {
    renderPanel('', both(['name', 'size', 'modified']));
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    expect(down('Изменён')).toBeDisabled();
    fireEvent.click(down('Изменён'));
    expect(orderOf()).toBe('name size modified');
  });

  it('применение отдаёт порядок как часть настройки', () => {
    const { onApplySettings } = renderPanel('', { left: ['name', 'size', 'modified'], right: null });
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(down('Размер'));

    expect(summary()).toBe('правка: штатная программа ОС · колонки: левая — Имя · Изменён · Размер, правая — штатный набор');
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    expect(onApplySettings).toHaveBeenCalledWith({
      editor: '',
      columns: { left: ['name', 'modified', 'size'], right: null },
      columnWidths: NO_WIDTHS,
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
    });
  });

  it('сброс снимает порядок вместе со своим набором', () => {
    renderPanel('', { left: ['name', 'extension', 'size'], right: null });
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));

    fireEvent.click(down('Расширение'));
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));

    expect(orderOf()).toBe('name size modified');
    expect(columnsState()).toBe('preset');
  });
});

describe('SettingsPanel: сохранение истории команд (TC 3.7, #255 (а), шаг 3)', () => {
  const historyBox = () =>
    screen.getByRole('checkbox', { name: 'Сохранять историю команд между запусками' });
  const count = () => document.querySelector('[data-cmd-history-count]')?.getAttribute('data-cmd-history-count');

  it('страница открывается с выключенным сохранением и числом строк сеанса', () => {
    renderPanel('', NO_COLUMNS, 'commands', { cmdHistory: ['git status', 'dir'] });

    expect(page()).toBe('commands');
    expect(historyBox()).not.toBeChecked();
    expect(count()).toBe('2');
    expect(
      screen.getByText('Строк в этом сеансе: 2. Пока галочка снята, на диск не уходит ничего.'),
    ).toBeVisible();
    // Сводка не обещает сохранение, которого нет: по штатному значению строки нет.
    expect(summary()).not.toContain('история команд');
  });

  it('галочка отдаёт применение живым списком сеанса', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'commands', {
      cmdHistory: ['git status', 'dir'],
    });

    fireEvent.click(historyBox());
    expect(historyBox()).toBeChecked();
    expect(count()).toBe('2');
    // Включённое состояние обязано назвать именно сохранённые строки, иначе число с
    // диска и число набранного в сеансе неразличимы для пользователя.
    expect(screen.getByText('Сохранённых строк: 2.')).toBeVisible();
    expect(summary()).toContain('история команд: сохраняется (2)');

    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith(
      expect.objectContaining({ saveCmdHistory: true, cmdHistory: ['git status', 'dir'] }),
    );
  });

  it('снятая галочка стирает сохранённые строки, а не прячет их', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'commands', {
      cmdHistory: ['whoami'],
      settings: { saveCmdHistory: true, cmdHistory: ['whoami', 'net user'] },
    });

    expect(historyBox()).toBeChecked();
    // Пока сохранение включено, число показывает диск, а не сеанс: пользователь
    // снимает галочку и обязан видеть, сколько строк уйдёт вместе с ней.
    expect(count()).toBe('2');

    fireEvent.click(historyBox());
    expect(count()).toBe('1');
    expect(summary()).not.toContain('история команд');

    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith(
      expect.objectContaining({ saveCmdHistory: false, cmdHistory: [] }),
    );
  });

  it('пустой сеанс включается без строк на диске', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'commands', { cmdHistory: [] });

    fireEvent.click(historyBox());
    expect(count()).toBe('0');

    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith(
      expect.objectContaining({ saveCmdHistory: true, cmdHistory: [] }),
    );
  });
});

describe('страница «Вкладки»: знак закреплённой вкладки (TC 2.7, #332 (а))', () => {
  const markBox = () => screen.getByRole('checkbox', { name: /Показывать звёздочку/ });
  const summary = () => document.querySelector('[data-settings-summary]')?.getAttribute('data-settings-summary') ?? '';

  it('галка штатно включена, применение без правки ничего не меняет', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'tabs');
    expect(markBox()).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith(expect.objectContaining({ showTabLockMark: true, tabLockReturnOnSwitch: true }));
  });

  it('снятая галка уходит в настройки и названа в сводке', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'tabs');
    expect(summary()).not.toContain('звёздочк');
    fireEvent.click(markBox());
    // Галка обязана отразить снятие: проверка с фиксированным `checked`
    // выглядела бы зелёной, даже если чекбокс не слушает состояние.
    expect(markBox()).not.toBeChecked();
    expect(summary()).toContain('вкладки: без звёздочки, замок действует');
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith(expect.objectContaining({ showTabLockMark: false }));
  });

  it('отмена не пишет снятый знак в приложение', () => {
    const { onApplySettings, onClose } = renderPanel('', NO_COLUMNS, 'tabs');
    fireEvent.click(markBox());
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onApplySettings).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('страница открывается по вкладке из общего списка страниц', () => {
    renderPanel();
    // Стартовая страница — «Правка»: пока своя вкладка не открыта, галки нет.
    expect(screen.queryByRole('checkbox', { name: /Показывать звёздочку/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Вкладки' }));
    expect(markBox()).toBeChecked();
  });
});

describe('страница «Вкладки»: возврат при смене вкладки (TC 2.7, #332 (в) шаг 3)', () => {
  const returnBox = () => screen.getByRole('checkbox', { name: /Возвращать закреплённую вкладку/ });
  const markBox = () => screen.getByRole('checkbox', { name: /Показывать звёздочку/ });
  const state = () => document.querySelector('[data-tab-lock-return-state]')?.getAttribute('data-tab-lock-return-state') ?? '';
  const summary = () => document.querySelector('[data-settings-summary]')?.getAttribute('data-settings-summary') ?? '';

  it('галка штатно включена, состояние названо автоматическим', () => {
    renderPanel('', NO_COLUMNS, 'tabs');
    expect(returnBox()).toBeChecked();
    expect(state()).toBe('auto');
    expect(summary()).not.toContain('возврат при смене');
  });

  it('снятая галка уходит в настройки, названа в сводке и переворачивает состояние', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'tabs');
    fireEvent.click(returnBox());
    // Чекбокс обязан читать состояние черновика: фиксированный `checked` дал бы
    // зелёную проверку там, где переключатель не слушает пользователя.
    expect(returnBox()).not.toBeChecked();
    expect(state()).toBe('manual');
    expect(screen.getByText(/Возврат только по клику на активной вкладке/)).toBeTruthy();
    expect(summary()).toContain('вкладки: возврат при смене снят — кнопка \\ и Ctrl+\\');
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith(expect.objectContaining({ tabLockReturnOnSwitch: false }));
  });

  it('снятие возврата не трогает знак вкладки', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'tabs');
    fireEvent.click(returnBox());
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith(expect.objectContaining({ tabLockReturnOnSwitch: false, showTabLockMark: true }));
  });

  it('снятие знака не трогает возврат', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'tabs');
    fireEvent.click(markBox());
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApplySettings).toHaveBeenCalledWith(expect.objectContaining({ showTabLockMark: false, tabLockReturnOnSwitch: true }));
    expect(state()).toBe('auto');
  });

  it('отмена не пишет снятый возврат в приложение', () => {
    const { onApplySettings, onClose } = renderPanel('', NO_COLUMNS, 'tabs');
    fireEvent.click(returnBox());
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onApplySettings).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

// WINSCP 1.7: донор держит строку запуска внешнего клиента полем на странице Integration, а не
// кнопкой, поэтому справка подстановок печатается рядом — знак нельзя угадать по названию поля.
describe('поле внешнего SSH-клиента на странице команд (WINSCP 1.7)', () => {
  const sshField = () => screen.getByRole('textbox', { name: 'Внешний SSH-клиент для удалённой панели' });
  const patternNote = () => document.querySelector('[data-ssh-client-patterns]');

  it('открывается со значением настройки и справкой подстановок', () => {
    renderPanel('', NO_COLUMNS, 'commands', { settings: { sshClient: 'putty.exe -load !H' } });

    expect(page()).toBe('commands');
    expect(sshField()).toHaveValue('putty.exe -load !H');
    expect(sshField()).toHaveAttribute('placeholder', 'штатный клиент площадки');
    expect(patternNote()?.getAttribute('data-ssh-client-patterns')).toBe('!! !H !@ !U !/');
    expect(patternNote()?.textContent).toContain('!U — пользователь адреса');
    // Секрет в аргументы процесса не уходит: страница обязана это писать, а не молчать.
    expect(screen.getByText(/Пароль, порт, ключ и имя сеанса строка не получает/)).toBeTruthy();
  });

  it('поле клиента не подменяет программу правки на соседней странице', () => {
    renderPanel('micro', NO_COLUMNS, 'commands', { settings: { sshClient: 'putty.exe -load !H' } });

    // Поля страниц читают один черновик, и перепутать их можно одной строкой `value=`:
    // страница правки обязана показывать свою настройку, а не строку запуска клиента.
    fireEvent.click(screen.getByRole('button', { name: 'Правка' }));
    expect(page()).toBe('editor');
    expect(field()).toHaveValue('micro');
  });

  it('пустое поле остаётся штатным клиентом площадки', () => {
    renderPanel('', NO_COLUMNS, 'commands');

    expect(sshField()).toHaveValue('');
    expect(summary()).not.toContain('внешний SSH-клиент');
  });

  it('введённая строка применяется целиком по Enter в поле', () => {
    const { onApplySettings, onClose } = renderPanel('', NO_COLUMNS, 'commands');

    fireEvent.change(sshField(), { target: { value: '  wt.exe ssh !H  ' } });
    expect(summary()).toContain('внешний SSH-клиент: wt.exe');
    fireEvent.keyDown(sshField(), { key: 'Enter' });

    expect(onApplySettings).toHaveBeenCalledWith(expect.objectContaining({ sshClient: 'wt.exe ssh !H' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('строка с управляющим знаком применяется штатным клиентом, а не половиной команды', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'commands');

    // До слоя доходит только табуляция: перевод строки текстовое поле срезает само. Без чистки
    // строка ушла бы в запуск двумя аргументами вместо отказного пустого значения.
    fireEvent.change(sshField(), { target: { value: 'putty.exe\t-t !H' } });
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    expect(onApplySettings).toHaveBeenCalledWith(expect.objectContaining({ sshClient: '' }));
  });

  it('введённый клиент не трогает соседние поля страницы', () => {
    const { onApplySettings } = renderPanel('', NO_COLUMNS, 'commands', { cmdHistory: ['git status'] });

    fireEvent.change(sshField(), { target: { value: ' Kitty.exe !H ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    expect(onApplySettings).toHaveBeenCalledWith(
      expect.objectContaining({ sshClient: 'Kitty.exe !H', saveCmdHistory: false, cmdHistory: [] }),
    );
  });
});
