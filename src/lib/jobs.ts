import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './files';
import type { Task } from '../types';

export type JobStatus = 'started' | 'running' | 'done' | 'failed' | 'cancelled';

export interface JobEvent {
  id: string;
  status: JobStatus;
  label: string;
  step: number;
  total: number;
  errors: string[];
  output: string[];
}

export async function runTask(task: Task): Promise<string> {
  if (!isTauri()) throw new Error('В демо-режиме файловые операции отключены');
  return invoke<string>('run_task', { task });
}

export async function cancelJob(id: string) {
  if (!isTauri()) return;
  await invoke('cancel_job', { id });
}

/// Подписка на прогресс задач. Возвращает функцию отписки, как в useEffect.
export function subscribeToJobs(handler: (event: JobEvent) => void) {
  if (!isTauri()) return () => {};

  let disposed = false;
  let unlisten: (() => void) | null = null;

  void listen<JobEvent>('job://progress', ({ payload }) => {
    if (!disposed) handler(payload);
  }).then((dispose) => {
    if (disposed) dispose();
    else unlisten = dispose;
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
}
