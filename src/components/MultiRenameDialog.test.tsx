import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { FileEntry } from '../types';
import { Dialog } from './Dialog';
import { MultiRenamePanel } from './MultiRenameDialog';

/// Планировщик проверен в `lib/multiRename.test.ts`; здесь — что панель показывает
/// план до применения, блокирует спорные строки и отдаёт вызывающей стороне
/// именно порядок исполнения.

const entry = (name: string): FileEntry => ({
  name,
  path: `/tmp/${name}`,
  isDir: false,
  size: 1,
  modified: null,
  readOnly: false,
  hidden: false,
  extension: 'txt',
  unavailable: false,
});

const FILES = [entry('a.txt'), entry('b.txt'), entry('c.txt')];

const renderPanel = (entries: FileEntry[] = FILES, platform: 'linux' | 'windows' = 'linux') => {
  const onApply = vi.fn();
  render(<MultiRenamePanel entries={entries} platform={platform} onApply={onApply} onClose={vi.fn()} />);
  return onApply;
};

const type = (selector: string, value: string) =>
  fireEvent.change(document.querySelector(selector) as HTMLInputElement, { target: { value } });
const applyButton = () => document.querySelector('[data-rename-apply]') as HTMLButtonElement;
const preview = () => document.querySelector('[data-rename-preview]')?.textContent ?? '';

describe('панель группового переименования', () => {
  it('пустое правило не обещает изменений и не даёт применить', () => {
    renderPanel();
    expect(screen.getByText('меняется: 0')).toBeInTheDocument();
    expect(screen.getByText('Правило не меняет ни одного имени.')).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();
  });

  it('шаблон со счётчиком пересчитывается на каждое изменение поля', () => {
    renderPanel();
    type('[data-rename-template]', 'фото-[n].[ext]');
    expect(screen.getByText('меняется: 3')).toBeInTheDocument();
    expect(preview()).toContain('фото-1.txt');
    expect(preview()).toContain('фото-3.txt');
  });

  it('маска трогает только совпавшие имена', () => {
    renderPanel([...FILES, entry('readme.md')]);
    type('[data-rename-search]', '*.txt');
    type('[data-rename-template]', 'отпуск-[n].txt');
    expect(screen.getByText('меняется: 3')).toBeInTheDocument();
    expect(screen.getByText('без изменений: 1')).toBeInTheDocument();
  });

  it('одинаковое имя у двух файлов блокирует применение', () => {
    renderPanel();
    type('[data-rename-template]', 'одно.txt');
    expect(screen.getByText('заблокировано: 2')).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();
  });

  it('некорректное выражение отдаётся строкой ошибки, а не пустым планом', () => {
    renderPanel();
    fireEvent.click(document.querySelector('[data-rename-mode="regex"]') as HTMLButtonElement);
    type('[data-rename-search]', '(');
    expect(document.querySelector('[data-rename-error]')?.textContent).toContain('Поиск не разобран');
    expect(applyButton()).toBeDisabled();
  });

  it('кнопка передаёт строки в порядке исполнения', () => {
    const onApply = renderPanel([entry('1.txt'), entry('2.txt'), entry('3.txt')]);
    type('[data-rename-template]', '[n].txt');
    type('[data-rename-field="start"]', '2');
    expect(preview()).toContain('3.txt');
    fireEvent.click(applyButton());
    const rows = onApply.mock.calls[0]?.[0] as { from: string; to: string }[];
    // Цепочка 1→2, 2→3, 3→4: шаг «1.txt → 2.txt» законен только после «2.txt → 3.txt».
    expect(rows.map((row) => `${row.from}→${row.to}`)).toEqual(['3.txt→4.txt', '2.txt→3.txt', '1.txt→2.txt']);
  });

  it('регистровая строка помечается: на случай-нечувствительной ФС шаг идёт через промежуточное имя', () => {
    renderPanel([entry('README.txt')], 'windows');
    type('[data-rename-template]', 'readme.txt');
    expect(preview()).toContain('только регистр');
    expect(applyButton()).toBeEnabled();
  });

  it('пустой набор просит выделить файлы', () => {
    renderPanel([]);
    expect(screen.getByText('Выделите файлы в панели.')).toBeInTheDocument();
  });

  it('Dialog не дублирует кнопки: кнопки держит панель', () => {
    render(
      <Dialog
        request={
          {
            kind: 'rename_many',
            title: 'Групповое переименование',
            entries: FILES,
            platform: 'linux',
            onApply: vi.fn(),
          } satisfies ComponentProps<typeof Dialog>['request']
        }
        onClose={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('button', { name: /^Отмена$/ })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^Переименовать/ })).toHaveLength(1);
  });
});
