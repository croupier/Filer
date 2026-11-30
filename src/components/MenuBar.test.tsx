import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MenuBar } from './MenuBar';

describe('MenuBar', () => {
  it('подключает «Показать в проводнике» к действию файла', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Файл' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Показать в проводнике/ }));

    expect(onAction).toHaveBeenCalledWith('file.reveal', ['Файл', 'Показать в проводнике']);
  });

  it('подключает SHA-256 к действию файла', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Файл' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Хеш SHA-256/ }));

    expect(onAction).toHaveBeenCalledWith('file.hash', ['Файл', 'Хеш SHA-256']);
  });

  it('подключает открытие стандартного терминала', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Открыть терминал/ }));

    expect(onAction).toHaveBeenCalledWith('panel.terminal', ['Команды', 'Открыть терминал']);
  });

  it('подключает внутренний буфер файлов', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Буфер обмена/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Вставить/ }));

    expect(onAction).toHaveBeenCalledWith('clipboard.paste', ['Команды', 'Буфер обмена', 'Вставить']);
  });
});
