import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JobEvent } from '../lib/jobs';
import type { LogEntry } from '../types';
import { BottomDock } from './BottomDock';

const logs: LogEntry[] = [
  { id: 1, time: '12:00:00', level: 'info', message: 'Журнал работает' },
];

const jobs: JobEvent[] = [{
  id: 'job-1',
  revision: 1,
  status: 'queued',
  label: 'Копирование',
  title: 'Скопировать: a.txt → /tmp/dst',
  step: 0,
  total: 1,
  errors: [],
  warnings: [],
  output: [],
  succeeded: 0,
  failed: 0,
  activeMs: 0,
  pausedMs: 0,
  bytesDone: null,
  bytesTotal: null,
  createdAt: 1,
  startedAt: null,
  finishedAt: null,
  finishing: false,
}];

function jobWith(status: JobEvent['status'], id: string): JobEvent {
  return { ...jobs[0], id, status };
}

describe('BottomDock', () => {
  it('переключается между журналом и задачами', () => {
    render(<BottomDock
      logs={logs}
      jobs={jobs}
      onClearLogs={vi.fn()}
      onPause={vi.fn()}
      onResume={vi.fn()}
      onCancel={vi.fn()}
      onFinishFile={vi.fn()}
    />);

    expect(screen.getByText('Журнал работает')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Задачи/ }));
    // Вкладка задач обязана называть передаваемый объект, а не только текущий шаг (#213).
    expect(screen.getByText('Скопировать: a.txt → /tmp/dst')).toBeInTheDocument();
    expect(screen.getByText(/^Копирование · job-1 · шагов 0\/1$/)).toBeInTheDocument();
    expect(screen.getByText('В очереди')).toBeInTheDocument();
  });

  it('очищает журнал только по явному действию', () => {
    const onClearLogs = vi.fn();
    render(<BottomDock
      logs={logs}
      jobs={[]}
      onClearLogs={onClearLogs}
      onPause={vi.fn()}
      onResume={vi.fn()}
      onCancel={vi.fn()}
      onFinishFile={vi.fn()}
    />);

    fireEvent.click(screen.getByRole('button', { name: 'Очистить' }));
    expect(onClearLogs).toHaveBeenCalledOnce();
  });

  // Счётчик живых задач на вкладке обязан совпадать с признаком подтверждения выхода
  // (#333 (а)): одна копия списка статусов на диалог и док.
  it('считает только живые задачи и прячет счётчик без них', () => {
    const { rerender } = render(<BottomDock
      logs={logs}
      jobs={[jobWith('running', 'job-live'), jobWith('done', 'job-done'), jobWith('cancelled', 'job-cancel')]}
      onClearLogs={vi.fn()}
      onPause={vi.fn()}
      onResume={vi.fn()}
      onCancel={vi.fn()}
      onFinishFile={vi.fn()}
    />);

    expect(screen.getByRole('button', { name: /Задачи/ }).textContent).toBe('Задачи1');

    rerender(<BottomDock
      logs={logs}
      jobs={[jobWith('done', 'job-done'), jobWith('failed', 'job-fail')]}
      onClearLogs={vi.fn()}
      onPause={vi.fn()}
      onResume={vi.fn()}
      onCancel={vi.fn()}
      onFinishFile={vi.fn()}
    />);
    expect(screen.getByRole('button', { name: /^Задачи$/ }).textContent).toBe('Задачи');
  });
});
