import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JobEvent } from '../lib/jobs';
import { TasksPanel } from './TasksPanel';

function job(id: string, status: JobEvent['status'], overrides: Partial<JobEvent> = {}): JobEvent {
  return {
    id,
    revision: 1,
    status,
    label: `Шаг ${id}`,
    title: `Скопировать: a.txt, b.txt (${id})`,
    step: 1,
    total: 2,
    errors: [],
    warnings: [],
    output: [],
    succeeded: 0,
    failed: 0,
    activeMs: 2_000,
    pausedMs: 0,
    bytesDone: null,
    bytesTotal: null,
    createdAt: 1,
    startedAt: 1,
    finishedAt: null,
    finishing: false,
    ...overrides,
  };
}

describe('TasksPanel', () => {
  it('показывает состояния и реальную скорость с оценкой остатка', () => {
    render(<TasksPanel
      jobs={[job('job-1', 'running', { bytesDone: 1_000, bytesTotal: 3_000 })]}
      onPause={vi.fn()}
      onResume={vi.fn()}
      onCancel={vi.fn()}
      onFinishFile={vi.fn()}
    />);

    expect(screen.getByText('Выполняется')).toBeInTheDocument();
    expect(screen.getByText(/2\.93 КиБ/)).toHaveTextContent('1 000 Б / 2.93 КиБ');
    expect(screen.getByText(/500 Б/)).toHaveTextContent('500 Б/с');
    expect(screen.getByText(/осталось ~/)).toHaveTextContent('осталось ~4 с');
  });

  it('вызывает нужные действия для running, paused и queued задач', () => {
    const onPause = vi.fn();
    const onResume = vi.fn();
    const onCancel = vi.fn();
    render(<TasksPanel
      jobs={[job('job-1', 'running'), job('job-2', 'paused'), job('job-3', 'queued')]}
      onPause={onPause}
      onResume={onResume}
      onCancel={onCancel}
      onFinishFile={vi.fn()}
    />);

    fireEvent.click(screen.getByRole('button', { name: 'Поставить задачу на паузу' }));
    fireEvent.click(screen.getByRole('button', { name: 'Возобновить задачу' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Отменить задачу' })[2]!);

    expect(onPause).toHaveBeenCalledWith('job-1');
    expect(onResume).toHaveBeenCalledWith('job-2');
    expect(onCancel).toHaveBeenCalledWith('job-3');
  });

  /// Этап 134 (TC 2.8): «завершить текущий файл» — намерение пользователя, а не
  /// состояние процесса. Кнопка живёт у активной задачи, после запроса исчезает,
  /// чтобы запрос нельзя было поставить дважды, и остаётся пояснение в статусе.
  it('просит завершить текущий файл один раз и поясняет запрос в статусе', () => {
    const onFinishFile = vi.fn();
    const props = { onPause: vi.fn(), onResume: vi.fn(), onCancel: vi.fn(), onFinishFile };
    const { rerender } = render(<TasksPanel {...props} jobs={[job('job-1', 'running')]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Завершить текущий файл' }));
    expect(onFinishFile).toHaveBeenCalledTimes(1);
    expect(onFinishFile).toHaveBeenCalledWith('job-1');

    rerender(<TasksPanel
      {...props}
      jobs={[job('job-1', 'running', { finishing: true }), job('job-2', 'done')]}
    />);
    expect(screen.queryAllByRole('button', { name: 'Завершить текущий файл' })).toHaveLength(0);
    expect(screen.getByText('остановка после текущего файла')).toBeInTheDocument();
    expect(onFinishFile).toHaveBeenCalledTimes(1);
  });

  /// Название передаваемого объекта не должно уезжать из вида при смене шага (#213):
  /// первой строкой — заголовок задачи, второй — метка текущего шага.
  it('первой строкой показывает заголовок задачи, метку шага — второй', () => {
    render(<TasksPanel
      jobs={[job('job-1', 'running', { label: 'Сверка', title: 'Скопировать: a.txt → /tmp/dst' })]}
      onPause={vi.fn()}
      onResume={vi.fn()}
      onCancel={vi.fn()}
      onFinishFile={vi.fn()}
    />);

    expect(screen.getByText('Скопировать: a.txt → /tmp/dst')).toBeInTheDocument();
    expect(screen.getByText(/^Сверка · job-1 · шагов/)).toBeInTheDocument();
  });

  it('не выдумывает байты и скорость для неизвестного объёма', () => {
    render(<TasksPanel
      jobs={[job('job-1', 'running')]}
      onPause={vi.fn()}
      onResume={vi.fn()}
      onCancel={vi.fn()}
      onFinishFile={vi.fn()}
    />);

    expect(screen.getByText('нет данных')).toBeInTheDocument();
    expect(screen.queryByText(/\/с/)).not.toBeInTheDocument();
  });

  /// Этап 134 (TC 2.8): скорость берётся из окна наблюдений — средняя за всю задачу
  /// не показывает, что канал разогнался или встал.
  it('показывает скорость по окну наблюдений, а не среднюю за время работы', () => {
    const props = { onPause: vi.fn(), onResume: vi.fn(), onCancel: vi.fn(), onFinishFile: vi.fn() };
    const { rerender } = render(<TasksPanel
      {...props}
      jobs={[job('job-1', 'running', { revision: 1, activeMs: 100_000, bytesDone: 10_000_000, bytesTotal: 20_000_000 })]}
    />);
    rerender(<TasksPanel
      {...props}
      jobs={[job('job-1', 'running', { revision: 2, activeMs: 105_000, bytesDone: 15_000_000, bytesTotal: 20_000_000 })]}
    />);

    // Пять мегабайт за пять секунд вместо средней сотни кибибайт в секунду.
    expect(screen.getByText(/977 КиБ/)).toHaveTextContent('977 КиБ/с');
    expect(screen.getByText(/осталось ~/)).toHaveTextContent('осталось ~5 с');
  });
});
