import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './files';
import type { SyncPlan, Task } from '../types';

export type JobStatus = 'queued' | 'started' | 'running' | 'pausing' | 'paused' | 'done' | 'failed' | 'cancelled';

export interface JobEvent {
  id: string;
  revision: number;
  status: JobStatus;
  label: string;
  step: number;
  total: number;
  errors: string[];
  warnings: string[];
  output: string[];
  succeeded: number;
  failed: number;
  activeMs: number;
  pausedMs: number;
  bytesDone: number | null;
  bytesTotal: number | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface JobIdleEvent {
  id: string;
  label: string;
  quietSeconds: number;
}

export async function runTask(task: Task): Promise<string> {
  if (!isTauri()) throw new Error('В демо-режиме файловые операции отключены');
  return invoke<string>('run_task', { task });
}

export async function listJobs(): Promise<JobEvent[]> {
  if (!isTauri()) return [];
  return invoke<JobEvent[]>('list_jobs');
}

export async function pauseJob(id: string) {
  if (!isTauri()) return;
  await invoke('pause_job', { id });
}

export async function resumeJob(id: string) {
  if (!isTauri()) return;
  await invoke('resume_job', { id });
}

export async function cancelJob(id: string) {
  if (!isTauri()) return;
  await invoke('cancel_job', { id });
}

/// План синхронизации считается в Rust: dry-run rsync или обход двух деревьев,
/// во фронтенд приходит уже разобранный список.
export async function syncPlan(
  source: string,
  destination: string,
  deleteFiles: boolean,
  checksum: boolean,
): Promise<SyncPlan> {
  if (!isTauri()) throw new Error('В демо-режиме план синхронизации недоступен');
  return invoke<SyncPlan>('sync_plan', { source, destination, delete: deleteFiles, checksum });
}

/// Подписка на прогресс задач. Возвращает функцию отписки, как в useEffect.
export function subscribeToJobs(
  handler: (event: JobEvent) => void,
  idleHandler?: (event: JobIdleEvent) => void,
) {
  if (!isTauri()) return () => {};

  let disposed = false;
  const unlisteners: (() => void)[] = [];

  void listen<JobEvent>('job://progress', ({ payload }) => {
    if (!disposed) handler(payload);
  }).then((dispose) => {
    if (disposed) dispose();
    else unlisteners.push(dispose);
  });

  if (idleHandler) {
    void listen<JobIdleEvent>('job://idle', ({ payload }) => {
      if (!disposed) idleHandler(payload);
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisteners.push(dispose);
    });
  }

  return () => {
    disposed = true;
    unlisteners.forEach((dispose) => dispose());
  };
}
