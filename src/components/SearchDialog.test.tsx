import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchRequest } from '../lib/files';
import { emptyDraft } from '../lib/searchFilter';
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
