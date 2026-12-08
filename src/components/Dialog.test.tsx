import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SyncPlan } from '../types';
import { Dialog, type DialogRequest } from './Dialog';

const plan: SyncPlan = {
  engine: 'rsync',
  entries: [{ action: 'add', path: 'new.txt', isDir: false, size: 1 }],
  truncated: false,
  added: 1,
  updated: 0,
  deleted: 0,
  extra: 0,
  bytes: 1,
  warnings: [],
  canApply: true,
};

describe('Dialog', () => {
  it('запускает подтверждённую операцию и закрывает диалог', () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    const request: DialogRequest = {
      kind: 'confirm',
      title: 'Копировать?',
      message: 'Один файл',
      submitLabel: 'Копировать',
      onSubmit,
    };
    render(<Dialog request={request} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Копировать' }));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('Escape закрывает подтверждение и выбор, не выполнив действие', () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    const first = render(
      <Dialog
        request={{
          kind: 'confirm',
          title: 'Переместить в корзину?',
          message: 'Один файл',
          submitLabel: 'В корзину',
          danger: true,
          onSubmit,
        }}
        onClose={onClose}
      />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
    first.unmount();

    const action = vi.fn();
    const choiceClose = vi.fn();
    render(
      <Dialog
        request={{
          kind: 'choice',
          title: 'Имена уже заняты',
          message: 'Перезаписать цель?',
          actions: [{ label: 'Перезаписать', danger: true, onSubmit: action }],
        }}
        onClose={choiceClose}
      />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(choiceClose).toHaveBeenCalledOnce();
    expect(action).not.toHaveBeenCalled();
  });

  it('не закрывает choice-диалог, если действие открывает следующий confirm', () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    const request: DialogRequest = {
      kind: 'choice',
      title: 'Имя занято',
      message: 'Перезаписать?',
      actions: [{ label: 'Перезаписать', danger: true, closeOnAction: false, onSubmit }],
    };
    render(<Dialog request={request} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Перезаписать' }));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('оставляет все действия sync-плана видимыми', () => {
    const onClose = vi.fn();
    const request: DialogRequest = {
      kind: 'plan',
      title: 'Синхронизация',
      source: '/tmp/src',
      destination: '/tmp/dst',
      engine: 'rsync',
      plan,
      checksum: false,
      actions: [
        { label: 'Синхронизировать', onSubmit: vi.fn() },
        { label: 'Зеркалировать с удалением', danger: true, onSubmit: vi.fn() },
        { label: 'Сравнить содержимое', onSubmit: vi.fn() },
      ],
    };
    render(<Dialog request={request} onClose={onClose} />);

    expect(screen.getByRole('button', { name: 'Синхронизировать' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Зеркалировать с удалением' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Сравнить содержимое' })).toBeVisible();
  });

  it('не закрывает prompt после асинхронной проверки, если запрошен переход к confirm', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const request: DialogRequest = {
      kind: 'prompt',
      title: 'Переименовать',
      label: 'Новое имя',
      initial: 'old.txt',
      submitLabel: 'Переименовать',
      closeOnSubmit: false,
      onSubmit,
    };
    render(<Dialog request={request} onClose={onClose} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new.txt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Переименовать' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('new.txt'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('показывает блокировку неполного плана и не выдумывает кнопку применения', () => {
    const request: DialogRequest = {
      kind: 'plan',
      title: 'Синхронизация',
      source: '/tmp/src',
      destination: '/tmp/dst',
      engine: 'rsync',
      plan: { ...plan, canApply: false, warnings: ['Обрыв связи'] },
      checksum: false,
      actions: [],
    };
    render(<Dialog request={request} onClose={vi.fn()} />);

    expect(screen.getByText('План неполный: применение заблокировано.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Синхронизировать' })).not.toBeInTheDocument();
  });

  it('явно предупреждает о неполных счётчиках усечённого плана', () => {
    const request: DialogRequest = {
      kind: 'plan',
      title: 'Синхронизация',
      source: '/tmp/src',
      destination: '/tmp/dst',
      engine: 'rsync',
      plan: { ...plan, truncated: true, canApply: false },
      checksum: false,
      actions: [],
    };
    render(<Dialog request={request} onClose={vi.fn()} />);

    expect(screen.getByText('План усечён: счётчики неполные, применение заблокировано.')).toBeVisible();
  });
});

describe('Dialog settings', () => {
  it('рисует окно настроек с лимитами на странице «Передача» и не применяет их по Escape', () => {
    const onApplySettings = vi.fn();
    const onApplyLimits = vi.fn();
    const onClose = vi.fn();
    const request: DialogRequest = {
      kind: 'settings',
      title: 'Настройки',
      settings: { editor: 'notepad2.exe', columns: { left: null, right: null }, columnWidths: { left: {}, right: {} }, hexBytesPerLine: 16, saveCmdHistory: false, cmdHistory: [], showTabLockMark: true, tabLockReturnOnSwitch: true, quickViewWidth: null, windowGeometries: {}, syncBrowse: false, sessionColors: {}, sshClient: '' },
      limits: { kibPerSec: 1024, priority: null },
      cmdHistory: ['whoami'],
      onApplySettings,
      onApplyLimits,
    };
    render(<Dialog request={request} onClose={onClose} />);

    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    // Стартовая страница — «Правка»: сохранённое значение видно в поле, а лимиты
    // появляются только на своей странице.
    expect(
      within(dialog).getByRole('textbox', { name: 'Своя программа для правки' }),
    ).toHaveValue('notepad2.exe');
    // Кнопки принадлежат панели: диалог не добавляет к её «Отмена» второй набор.
    expect(within(dialog).getAllByRole('button', { name: 'Отмена' })).toHaveLength(1);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Передача' }));
    expect(within(dialog).getByRole('button', { name: '1 МБ/с' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(dialog).getByRole('button', { name: '2 МБ/с' }));
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onApplyLimits).not.toHaveBeenCalled();
    expect(onApplySettings).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
