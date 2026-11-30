import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const mocks = vi.hoisted(() => ({
  expandSelection: vi.fn(),
  checkTransferCapacity: vi.fn(),
  prepareTransfer: vi.fn(),
  runTask: vi.fn(),
}));

vi.mock('./lib/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/files')>();
  return {
    ...actual,
    isTauri: () => false,
    expandSelection: mocks.expandSelection,
    checkTransferCapacity: mocks.checkTransferCapacity,
    prepareTransfer: mocks.prepareTransfer,
  };
});

vi.mock('./lib/jobs', () => ({
  runTask: mocks.runTask,
  syncPlan: vi.fn(),
}));

vi.mock('./lib/useJobs', () => ({
  useJobs: () => ({
    jobs: [],
    activeJob: null,
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
  }),
}));

vi.mock('./components/FilePanel', () => ({
  FilePanel: ({ side, onSelectionChange }: {
    side: 'left' | 'right';
    onSelectionChange: (side: 'left' | 'right', selection: unknown) => void;
  }) => (
    <div>
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? {
              path: '/tmp/src',
              entries: [{
                name: 'a.txt', path: '/tmp/src/a.txt', isDir: false, size: 1, modified: 1,
                readOnly: false, hidden: false, extension: 'txt', unavailable: false,
              }],
              scope: { query: '', showHidden: true, total: 2 },
            }
          : { path: '/tmp/dst', entries: [] })}
      >
        {side === 'left' ? 'Выделить всё слева' : 'Открыть правый приёмник'}
      </button>
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? {
              path: '/tmp/src',
              entries: [{
                name: 'tree', path: '/tmp/src/tree', isDir: true, size: null, modified: 1,
                readOnly: false, hidden: false, extension: null, unavailable: false,
              }],
              scope: { query: '', showHidden: true, total: 1 },
            }
          : { path: '/tmp/dst', entries: [] })}
      >
        {side === 'left' ? 'Выделить каталог слева' : 'Открыть правый приёмник для каталога'}
      </button>
    </div>
  ),
}));

vi.mock('./components/Toolbar', () => ({ Toolbar: () => null }));

vi.mock('./components/MenuBar', () => ({ MenuBar: () => null }));
vi.mock('./components/BottomDock', () => ({ BottomDock: () => null }));

beforeEach(() => {
  mocks.expandSelection.mockReset().mockResolvedValue([
    {
      name: 'a.txt', path: '/tmp/src/a.txt', isDir: false, size: 1, modified: 1,
      readOnly: false, hidden: false, extension: 'txt', unavailable: false,
    },
    {
      name: 'b.txt', path: '/tmp/src/b.txt', isDir: false, size: 2, modified: 1,
      readOnly: false, hidden: false, extension: 'txt', unavailable: false,
    },
  ]);
  mocks.prepareTransfer.mockReset().mockResolvedValue({ conflicts: [], blocked: [] });
  mocks.checkTransferCapacity.mockReset().mockResolvedValue({
    requiredBytes: 3,
    availableBytes: 1_000,
    freeInodes: 100,
    estimatedEntries: 2,
    warnings: [],
    blockedReason: null,
  });
  mocks.runTask.mockReset().mockResolvedValue(undefined);
});

function quickAction(name: string) {
  return screen.getByRole('button', { name: (title, element) =>
    element?.getAttribute('aria-label') === name && element?.closest('[role="dialog"]') === null });
}

describe('App selection scope', () => {
  it('разворачивает «Выделить всё» только при копировании и ждёт подтверждения', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    expect(mocks.expandSelection).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));

    await waitFor(() => expect(mocks.expandSelection).toHaveBeenCalledWith('/tmp/src', {
      query: '', showHidden: true, total: 2,
    }));
    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledWith(
      ['/tmp/src/a.txt', '/tmp/src/b.txt'],
      '/tmp/dst',
      false,
    ));
    expect(mocks.runTask).not.toHaveBeenCalled();

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('2 объекта');
    expect(dialog).toHaveTextContent('Оценка объёма');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Скопировать' }));

    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'copy',
      sources: ['/tmp/src/a.txt', '/tmp/src/b.txt'],
      destination: '/tmp/dst',
      overwrite: false,
    }));
  });

  it('не поднимает второй диалог, пока пред-проверка первой операции не готова', async () => {
    const deferred: { finish?: (value: unknown) => void } = {};
    mocks.prepareTransfer.mockImplementationOnce(
      () => new Promise((resolve) => {
        deferred.finish = resolve;
      }),
    );
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));
    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledTimes(1));

    // Диалога ещё нет, поэтому повторный запуск обязан игнорироваться: иначе
    // две параллельные проверки дали бы два подтверждения одной операции.
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));
    expect(mocks.prepareTransfer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();

    deferred.finish?.({ conflicts: [], blocked: [] });
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Скопировать' }));
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledTimes(1));
  });

  it('предлагает объединение каталогов при move и запускает его после подтверждения', async () => {
    mocks.expandSelection.mockResolvedValue([{
      name: 'tree', path: '/tmp/src/tree', isDir: true, size: null, modified: 1,
      readOnly: false, hidden: false, extension: null, unavailable: false,
    }]);
    mocks.prepareTransfer.mockResolvedValue({
      conflicts: [{
        name: 'tree', source: '/tmp/src/tree', target: '/tmp/dst/tree',
        sourceIsDir: true, targetIsDir: true,
      }],
      blocked: [],
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить каталог слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: /Переместить.*F6/ }));

    const choice = await screen.findByRole('dialog', { name: 'Имена уже заняты' });
    expect(choice).toHaveTextContent('Каталоги будут объединены');
    fireEvent.click(within(choice).getByRole('button', { name: 'Перезаписать' }));

    const confirmation = await screen.findByRole('dialog', { name: 'Переместить?' });
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Переместить' }));
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'move',
      sources: ['/tmp/src/tree'],
      destination: '/tmp/dst',
      overwrite: true,
    }));
  });

  it('гасит буфер только после запуска перемещения', async () => {
    const dialogs = () => screen.queryAllByRole('dialog');
    const cancel = async () => {
      await waitFor(() => expect(dialogs()).toHaveLength(1));
      fireEvent.click(within(dialogs()[0]).getByRole('button', { name: 'Отмена' }));
      await waitFor(() => expect(dialogs()).toHaveLength(0));
    };
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    fireEvent.keyDown(window, { key: 'c', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
    // Копирование из буфера оставляет его живым: исходные объекты на месте, и
    // повторную операцию пользователь запускает осознанно.
    await cancel();
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
    await cancel();

    fireEvent.keyDown(window, { key: 'x', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
    await cancel();
    // Перемещение забирает объекты источника, поэтому буфер гаснет вместе с
    // запуском операции и повторная вставка даёт предупреждение, а не второе
    // подтверждение.
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
    await waitFor(() => expect(dialogs()).toHaveLength(0));
  });
});
