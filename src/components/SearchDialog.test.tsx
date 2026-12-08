import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchRequest } from '../lib/files';
import { emptyDraft, type SearchDraft } from '../lib/searchFilter';
import { SearchPanel } from './SearchDialog';

/// Диалог «Расширенный поиск» в режиме содержимого (TC 2.6): здесь проверяется
/// только то, что живёт в компоненте — доступность полей, блокировка запуска без
/// образца и подпись условий. Само разбиение маски и поля запроса покрыты
/// юнитами в `searchFilter.test.ts`.

function dialog(over = {}) {
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  render(
    <SearchPanel
      draft={emptyDraft(['/tmp/дерево'], false)}
      candidates={[{ label: 'Home', path: '/tmp/home' }]}
      onSubmit={onSubmit}
      onClose={onClose}
      {...over}
    />,
  );
  return { onSubmit, onClose };
}

const runButton = () => document.querySelector('[data-search-run]') as HTMLButtonElement;
const summary = () => document.querySelector('[data-search-summary]')?.textContent ?? '';
const contentToggle = () => screen.getByRole('checkbox', { name: 'Искать в содержимом' });
const patternField = () => screen.getByRole('textbox', { name: 'Образец содержимого' });

describe('диалог поиска по содержимому (TC 2.6)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('галка режима открывает поля образца и закрывает обратно', () => {
    dialog();
    expect(screen.queryByRole('textbox', { name: 'Образец содержимого' })).toBeNull();
    fireEvent.click(contentToggle());
    expect(patternField()).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'как текст' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'целое слово' })).toBeTruthy();
    fireEvent.click(contentToggle());
    expect(screen.queryByRole('textbox', { name: 'Образец содержимого' })).toBeNull();
  });

  it('пустой образец в включённом режиме не запускается', () => {
    const { onSubmit } = dialog();
    fireEvent.click(contentToggle());
    expect(runButton().disabled, 'образец пуст — кнопка не всемогущая').toBe(true);
    expect(summary()).toContain('образец пуст');
    fireEvent.click(runButton());
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(patternField(), { target: { value: '  ' } });
    expect(runButton().disabled, 'пробелы — не образец').toBe(true);

    fireEvent.change(patternField(), { target: { value: 'закат' } });
    expect(runButton().disabled).toBe(false);
    fireEvent.click(runButton());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toEqual(expect.objectContaining({
      content: {
        pattern: 'закат',
        fixed: false,
        caseSensitive: false,
        wholeWord: false,
        includeMasks: [],
        excludeMasks: [],
        excludeDirs: [],
      },
    }));
  });

  it('Enter в поле маски не отправляет заблокированный запрос', () => {
    const { onSubmit } = dialog();
    fireEvent.click(contentToggle());
    const mask = screen.getByRole('textbox', { name: 'Маски имени' });
    fireEvent.keyDown(mask, { key: 'Enter' });
    expect(onSubmit, 'режим включён, образец пуст — уходить в обход нельзя').not.toHaveBeenCalled();
    fireEvent.change(patternField(), { target: { value: 'закат' } });
    fireEvent.keyDown(mask, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect((onSubmit.mock.calls[0][0] as SearchRequest).content?.pattern).toBe('закат');
  });

  it('флаги режима уходят в запрос и отражаются в подписи', () => {
    const { onSubmit } = dialog();
    fireEvent.click(contentToggle());
    fireEvent.change(patternField(), { target: { value: 'a.b+c' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'как текст' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'учитывать регистр' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'целое слово' }));
    expect(summary()).toContain('буквально, регистр важен, целые слова');
    // Ограничение выдачи и чтение скрытых файлов сказаны до запуска: иначе
    // «ничего не найдено» читалось бы как факт о дереве.
    expect(screen.getByText(/не больше трёх совпадений/).textContent).toContain('пятью тысячами строк');
    expect(screen.getByText(/Скрытые файлы и папки обходчик читает/)).toBeTruthy();
    fireEvent.click(runButton());
    const request = onSubmit.mock.calls[0][0] as SearchRequest;
    expect(request.content).toEqual(expect.objectContaining({
      pattern: 'a.b+c', fixed: true, caseSensitive: true, wholeWord: true,
    }));
  });

  it('маска имени в режиме содержимого расходится на включения и исключения', () => {
    const { onSubmit } = dialog();
    fireEvent.click(contentToggle());
    fireEvent.change(patternField(), { target: { value: 'закат' } });
    fireEvent.change(screen.getByPlaceholderText('*.rs; !target'), { target: { value: '*.log; !vendor' } });
    fireEvent.change(screen.getByPlaceholderText('node_modules; .git; target'), { target: { value: 'node_modules' } });
    fireEvent.click(runButton());
    const request = onSubmit.mock.calls[0][0] as SearchRequest;
    expect(request.query, 'поле маски остаётся маской').toBe('*.log; !vendor');
    expect(request.content).toEqual(expect.objectContaining({
      includeMasks: ['*.log'],
      excludeMasks: ['vendor'],
      excludeDirs: ['node_modules'],
    }));
  });

  it('подпись называет условия, которые содержимое не проверяет', () => {
    dialog();
    expect(summary()).toBe('Ограничения кроме имени не заданы — обход найдёт все подходящие по маске.');
    fireEvent.click(screen.getByRole('button', { name: 'файлы' }));
    expect(summary()).toBe('Условия: только файлы');

    fireEvent.click(contentToggle());
    fireEvent.change(patternField(), { target: { value: 'закат' } });
    const note = summary();
    expect(note.startsWith('Читаем содержимое по образцу «закат»')).toBe(true);
    expect(note).toContain('Размер, дата, тип и атрибуты (только файлы) в этом режиме не проверяются.');
  });

  it('обычный режим остаётся обходом имён без поля содержимого', () => {
    const { onSubmit } = dialog();
    expect(runButton().disabled).toBe(false);
    fireEvent.click(runButton());
    const request = onSubmit.mock.calls[0][0] as SearchRequest;
    expect(request.content).toBeUndefined();
  });
});

describe('сохранённые профили запроса (TC 2.5, Load/Save)', () => {
  const nameField = () => document.querySelector('[data-search-preset-name]') as HTMLInputElement;
  const saveButton = () => document.querySelector('[data-search-preset-save]') as HTMLButtonElement;
  const chip = (id: string) => document.querySelector(`[data-search-preset="${id}"]`) as HTMLButtonElement;
  const removeButton = (id: string) =>
    document.querySelector(`[data-search-preset-remove="${id}"]`) as HTMLButtonElement;
  const maskField = () => screen.getByRole('textbox', { name: 'Маски имени' }) as HTMLInputElement;

  /// Черновик профиля намеренно отличается от стартового: поля диалога обязаны
  /// показать именно сохранённые условия, а не то, с чем диалог открыли.
  const profile = (id: string, name: string, over: Record<string, unknown> = {}) => ({
    id,
    name,
    draft: {
      roots: ['/tmp/профиль'],
      query: '*.log',
      kind: 'dirs',
      minSize: '3',
      maxSize: '',
      sizeUnit: 'kib',
      modifiedAfter: '2026-01-02',
      modifiedBefore: '',
      emptyDirsOnly: false,
      excludeDirs: 'cache',
      hidden: 'yes',
      system: 'any',
      readOnly: 'any',
      showHidden: true,
      inContent: true,
      contentPattern: 'закат',
      contentFixed: true,
      contentCase: false,
      contentWord: false,
      ...over,
    },
  });

  it('пустой список профилей подписан, чипов при этом нет', () => {
    dialog();
    expect(document.querySelector('[data-search-preset-empty]')).toBeTruthy();
    expect(document.querySelectorAll('[data-search-preset]')).toHaveLength(0);
  });

  it('чип загружает условия профиля в поля и в запрос', () => {
    const { onSubmit } = dialog({ presets: [profile('p1', 'Логи')] });
    expect(document.querySelector('[data-search-preset-empty]')).toBeNull();
    fireEvent.click(chip('p1'));
    expect(maskField().value).toBe('*.log');
    expect((screen.getByRole('textbox', { name: 'Каталог поиска 1' }) as HTMLInputElement).value).toBe('/tmp/профиль');
    expect(screen.getByRole('button', { name: 'каталоги' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(runButton());
    const request = onSubmit.mock.calls[0][0] as SearchRequest;
    expect(request.roots).toEqual(['/tmp/профиль']);
    expect(request.query).toBe('*.log');
    expect(request.filter.kind).toBe('dirs');
    expect(request.filter.minSize).toBe(3 * 1024);
    expect(request.showHidden).toBe(true);
    expect(request.content).toEqual({
      pattern: 'закат',
      fixed: true,
      caseSensitive: false,
      wholeWord: false,
      includeMasks: ['*.log'],
      excludeMasks: [],
      excludeDirs: ['cache'],
    });
  });

  it('загрузка второго профиля заменяет черновик целиком', () => {
    const { onSubmit } = dialog({
      presets: [profile('p1', 'Логи'), profile('p2', 'Исходники', { roots: ['/tmp/src'], query: '*.ts', kind: 'files', minSize: '', inContent: false })],
    });
    fireEvent.click(chip('p1'));
    fireEvent.click(chip('p2'));
    expect(maskField().value).toBe('*.ts');
    expect((screen.getByRole('textbox', { name: 'Каталог поиска 1' }) as HTMLInputElement).value).toBe('/tmp/src');
    expect(screen.getByRole('button', { name: 'каталоги' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('textbox', { name: 'Образец содержимого' })).toBeNull();
    fireEvent.click(runButton());
    const request = onSubmit.mock.calls[0][0] as SearchRequest;
    expect(request.filter.minSize).toBeNull();
    expect(request.content).toBeUndefined();
  });

  it('повторная загрузка возвращает сохранённые поля после правки', () => {
    dialog({ presets: [profile('p1', 'Логи')] });
    fireEvent.click(chip('p1'));
    fireEvent.change(maskField(), { target: { value: '*.tmp' } });
    expect(maskField().value).toBe('*.tmp');
    fireEvent.click(chip('p1'));
    expect(maskField().value).toBe('*.log');
  });

  it('кнопка чипа удаляет профиль своим ключом и своим именем', () => {
    const onDeletePreset = vi.fn();
    dialog({ presets: [profile('p1', 'Логи'), profile('p2', 'Исходники')], onDeletePreset });
    fireEvent.click(removeButton('p2'));
    expect(onDeletePreset).toHaveBeenCalledTimes(1);
    // Имя уходит вместе с ключом: приложение называет удалённый профиль журналом,
    // а поиск по списку дал бы ветку «не найдено», которой интерфейс не производит.
    expect(onDeletePreset).toHaveBeenCalledWith('p2', 'Исходники');
    expect(screen.getByRole('button', { name: 'Удалить профиль Логи' })).toBeTruthy();
  });

  it('сохранение без имени невозможно, с именем уходит черновик целиком', () => {
    const onSavePreset = vi.fn();
    dialog({ onSavePreset });
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(saveButton());
    expect(onSavePreset).not.toHaveBeenCalled();
    fireEvent.change(nameField(), { target: { value: '  Логи  ' } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    expect(onSavePreset).toHaveBeenCalledTimes(1);
    const [name, draft] = onSavePreset.mock.calls[0] as [string, SearchDraft];
    expect(name).toBe('Логи');
    expect(draft.roots).toEqual(['/tmp/дерево']);
    expect(nameField().value).toBe('');
  });

  it('занятое имя подсказано, но кнопка остаётся нажимаемой — отказ называет журнал', () => {
    const onSavePreset = vi.fn();
    dialog({ presets: [profile('p1', 'Логи')], onSavePreset });
    fireEvent.change(nameField(), { target: { value: 'логи' } });
    expect(document.querySelector('[data-search-preset-taken]')).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    expect(onSavePreset).toHaveBeenCalledWith('логи', expect.anything());
  });

  it('поле имени профиля не отправляет поиск по Enter', () => {
    const { onSubmit } = dialog({ presets: [profile('p1', 'Логи')], onSavePreset: vi.fn() });
    fireEvent.change(nameField(), { target: { value: 'Новый' } });
    fireEvent.keyDown(nameField(), { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
