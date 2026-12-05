import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobEvent, JobIdleEvent } from './jobs';
import { useJobs } from './useJobs';

const mocks = vi.hoisted(() => ({
  cancelJob: vi.fn(),
  finishCurrentFile: vi.fn(),
  listJobs: vi.fn(),
  pauseJob: vi.fn(),
  resumeJob: vi.fn(),
  subscribeToJobs: vi.fn(),
}));

vi.mock('./jobs', () => mocks);

function job(id: string, revision: number, status: JobEvent['status'], createdAt: number): JobEvent {
  return {
    id,
    revision,
    status,
    label: `Шаг ${id}`,
    title: `Скопировать: a.txt · ${id}`,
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
    createdAt,
    startedAt: null,
    finishedAt: null,
    finishing: false,
  };
}

let progressHandler: ((event: JobEvent) => void) | null = null;
let idleHandler: ((event: JobIdleEvent) => void) | null = null;
let unsubscribe = vi.fn();

beforeEach(() => {
  progressHandler = null;
  idleHandler = null;
  unsubscribe = vi.fn();
  mocks.cancelJob.mockReset().mockResolvedValue(undefined);
  mocks.finishCurrentFile.mockReset().mockResolvedValue(undefined);
  mocks.listJobs.mockReset().mockResolvedValue([]);
  mocks.pauseJob.mockReset().mockResolvedValue(undefined);
  mocks.resumeJob.mockReset().mockResolvedValue(undefined);
  mocks.subscribeToJobs.mockReset().mockImplementation(async (
    onProgress: (event: JobEvent) => void,
    onIdle?: (event: JobIdleEvent) => void,
  ) => {
    progressHandler = onProgress;
    idleHandler = onIdle ?? null;
    return unsubscribe;
  });
});

describe('useJobs', () => {
  it('восстанавливает снимок и применяет только события с новой ревизией', async () => {
    const first = job('job-1', 1, 'running', 1);
    const second = job('job-2', 1, 'queued', 2);
    mocks.listJobs.mockResolvedValue([first, second]);
    const onEvent = vi.fn();
    const { result } = renderHook(() => useJobs(onEvent));

    await waitFor(() => expect(result.current.jobs).toHaveLength(2));
    expect(result.current.activeJob?.id).toBe('job-1');

    act(() => progressHandler?.(job('job-1', 2, 'done', 1)));
    act(() => progressHandler?.(job('job-1', 1, 'failed', 1)));

    expect(result.current.jobs[0]?.status).toBe('done');
    expect(result.current.activeJob?.id).toBe('job-2');
    expect(onEvent).toHaveBeenCalledTimes(2);
  });

  /// Перезапуск приложения восстанавливает список из снимка. Если снимок пройдёт
  /// через обработчик событий, журнал получит второе «готово» по уже завершённой
  /// задаче, поэтому событие — только живой подписки.
  it('не прогоняет завершённые задачи из снимка через обработчик событий', async () => {
    mocks.listJobs.mockResolvedValue([
      job('job-1', 4, 'done', 1),
      job('job-2', 2, 'failed', 2),
      job('job-3', 1, 'running', 3),
    ]);
    const onEvent = vi.fn();
    const { result } = renderHook(() => useJobs(onEvent));

    await waitFor(() => expect(result.current.jobs).toHaveLength(3));
    expect(onEvent).not.toHaveBeenCalled();
    expect(result.current.activeJob?.id).toBe('job-3');
  });

  /// Равная ревизия — повтор того же состояния, а не новое: он не должен
  /// перезаписывать запись и не должен менять порядок истории.
  it('отбрасывает повтор с той же ревизией и держит порядок истории', async () => {
    const older = job('job-1', 2, 'running', 10);
    const newer = job('job-2', 9, 'running', 20);
    mocks.listJobs.mockResolvedValue([older, newer]);
    const { result } = renderHook(() => useJobs());
    await waitFor(() => expect(result.current.jobs).toHaveLength(2));

    act(() => progressHandler?.({ ...older, step: 99 }));
    act(() => progressHandler?.(job('job-0', 1, 'queued', 5)));

    expect(result.current.jobs.map((item) => item.id)).toEqual(['job-0', 'job-1', 'job-2']);
    expect(result.current.jobs[1]?.step).toBe(0);
  });

  it('передаёт паузу, возобновление, отмену и завершение файла в backend', async () => {
    const { result } = renderHook(() => useJobs());
    await waitFor(() => expect(mocks.listJobs).toHaveBeenCalledOnce());

    await act(async () => {
      await result.current.pause('job-1');
      await result.current.resume('job-1');
      await result.current.finishFile('job-1');
      await result.current.cancel('job-1');
    });

    expect(mocks.pauseJob).toHaveBeenCalledWith('job-1');
    expect(mocks.resumeJob).toHaveBeenCalledWith('job-1');
    expect(mocks.finishCurrentFile).toHaveBeenCalledWith('job-1');
    expect(mocks.cancelJob).toHaveBeenCalledWith('job-1');
  });

  it('передаёт предупреждение о простое и ошибки управления в callbacks', async () => {
    const onIdle = vi.fn();
    const onError = vi.fn();
    mocks.pauseJob.mockRejectedValue(new Error('нет задачи'));
    const { result } = renderHook(() => useJobs(undefined, onIdle, onError));
    await waitFor(() => expect(mocks.listJobs).toHaveBeenCalledOnce());

    act(() => idleHandler?.({ id: 'job-1', label: 'Копирование', quietSeconds: 60 }));
    await act(async () => result.current.pause('job-1'));

    expect(onIdle).toHaveBeenCalledWith({ id: 'job-1', label: 'Копирование', quietSeconds: 60 });
    expect(onError).toHaveBeenCalledWith(new Error('нет задачи'));
  });

  it('отписывается от событий при размонтировании', async () => {
    const { unmount } = renderHook(() => useJobs());
    await waitFor(() => expect(mocks.subscribeToJobs).toHaveBeenCalledOnce());
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('не оставляет необработанную ошибку восстановления снимка', async () => {
    mocks.listJobs.mockRejectedValue(new Error('IPC недоступен'));
    const onError = vi.fn();
    renderHook(() => useJobs(undefined, undefined, onError));

    await waitFor(() => expect(onError).toHaveBeenCalledWith(new Error('IPC недоступен')));
  });
});
