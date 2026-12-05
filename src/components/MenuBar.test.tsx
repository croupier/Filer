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

  it('подключает сравнение каталогов и обещает его горячую клавишу', () => {
    const onAction = vi.fn();
    const first = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    // `Shift+F2` напечатан в меню: у донора это сочетание относится к сравнению,
    // и пользователь сверяет привычку по подсказке, а не по исходнику. Проверка до
    // клика — сам выбор пункта закрывает всплывающее меню, и подсказки уже нет в DOM.
    expect(screen.getByText('Shift+F2')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Сравнить каталоги/ }));
    expect(onAction).toHaveBeenCalledWith('panel.compare', ['Команды', 'Сравнить каталоги']);
    first.unmount();

    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Сравнить с подкаталогами/ }));
    expect(onAction).toHaveBeenCalledWith('panel.compareDeep', ['Команды', 'Сравнить с подкаталогами']);
  });

  it('пункты активного сравнения недоступны без сравнения', () => {
    const onAction = vi.fn();
    const inactive = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    expect(screen.getByRole('menuitem', { name: /Скрыть одинаковые/ })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /Снять сравнение/ })).toBeDisabled();
    inactive.unmount();

    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} compareActive />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Скрыть одинаковые/ }));
    expect(onAction).toHaveBeenCalledWith('panel.compareHideSame', ['Команды', 'Скрыть одинаковые']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Снять сравнение/ }));
    expect(onAction).toHaveBeenCalledWith('panel.compareClear', ['Команды', 'Снять сравнение']);
  });
});
