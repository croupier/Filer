import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobEvent, JobIdleEvent } from './jobs';
import { useJobs } from './useJobs';

const mocks = vi.hoisted(() => ({
  cancelJob: vi.fn(),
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
    label: `Задача ${id}`,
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

  it('передаёт паузу, возобновление и отмену в backend', async () => {
    const { result } = renderHook(() => useJobs());
    await waitFor(() => expect(mocks.listJobs).toHaveBeenCalledOnce());

    await act(async () => {
      await result.current.pause('job-1');
      await result.current.resume('job-1');
      await result.current.cancel('job-1');
    });

    expect(mocks.pauseJob).toHaveBeenCalledWith('job-1');
    expect(mocks.resumeJob).toHaveBeenCalledWith('job-1');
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
