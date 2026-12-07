import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './files';
import { formatNumber, pluralize } from './format';
import type { SyncPlan, Task } from '../types';

export type JobStatus = 'queued' | 'started' | 'running' | 'pausing' | 'paused' | 'done' | 'failed' | 'cancelled';

export interface JobEvent {
  id: string;
  revision: number;
  status: JobStatus;
  /// Метка текущего шага («Скопировать», «Сверка»): меняется на каждом шаге.
  label: string;
  /// Заголовок задачи из фронтенда («Скопировать: a.txt → /tmp/dst»): постоянен и
  /// называет передаваемый объект, поэтому панель показывает его первым (#213).
  title: string;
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
  /// Запрос «завершить текущий файл» (TC 2.8): шаг доделывается, следующие не
  /// запускаются. Флаг намеренно не статус — задача всё это время выполняется.
  finishing: boolean;
}

export interface JobIdleEvent {
  id: string;
  label: string;
  quietSeconds: number;
}

/// Статусы, при которых задача ещё может трогать диск (TC 3.12, #333 (а)). Терминальные
/// статусы — `done`, `failed`, `cancelled` — процесса ОС не оставляют, поэтому спрашивать
/// при выходе не о чем.
export const LIVE_JOB_STATUSES: readonly JobStatus[] = ['queued', 'started', 'running', 'pausing', 'paused'];

export function isLiveJob(job: JobEvent): boolean {
  return LIVE_JOB_STATUSES.includes(job.status);
}

export function liveJobs(jobs: readonly JobEvent[]): JobEvent[] {
  return jobs.filter(isLiveJob);
}

export interface QuitGuard {
  /// Спрашивать ли перед закрытием окна.
  ask: boolean;
  /// Живые задачи: их останавливаем, если пользователь подтвердил выход.
  ids: string[];
  /// Текст подтверждения. Пустой, когда спрашивать не о чём: `ask === false` — это
  /// штатный путь пункта меню при пустой очереди.
  message: string;
}

/// Чем занят шаг — для строки подтверждения. Очередь и пауза названы отдельно: у них
/// нет номера шага, и «шаг 0 из 0» выглядел бы как оборванная передача.
function jobStateText(job: JobEvent): string {
  if (job.status === 'queued') return 'в очереди';
  if (job.status === 'paused' || job.status === 'pausing') return 'на паузе';
  if (job.total > 0) return `шаг ${formatNumber(job.step)} из ${formatNumber(job.total)}`;
  return 'начата';
}

/// Выход при активной задаче (TC 3.12, #333 (а)). Подтверждение, а не отказ и не тихое
/// закрытие: донор описывает диалоги только для файловых действий
/// (`.sandbox/tc-help/dlg_configconfirmation.htm`), а тихий выход бросает передачу на
/// середине без единой строки в журнале. Числа в тексте — про уже сделанное, потому что
/// «остановлены будут» обещало бы откат, которого остановки не дают.
export function quitGuard(jobs: readonly JobEvent[]): QuitGuard {
  const live = liveJobs(jobs);
  if (live.length === 0) return { ask: false, ids: [], message: '' };
  const shown = live.slice(0, 3).map((job) => `«${job.title.trim() || job.label}» — ${jobStateText(job)}`);
  const rest = live.length - shown.length;
  const list = shown.join('; ') + (rest > 0 ? `; и ещё ${pluralize(rest, 'задача', 'задачи', 'задач')}` : '');
  return {
    ask: true,
    ids: live.map((job) => job.id),
    message:
      `Выход остановит ${pluralize(live.length, 'задачу', 'задачи', 'задач')}: ${list}. `
      + 'Объекты дописанных шагов останутся на диске, начатый шаг может остаться частичным.',
  };
}

export async function runTask(task: Task, title: string): Promise<string> {
  if (!isTauri()) throw new Error('В демо-режиме файловые операции отключены');
  return invoke<string>('run_task', { task, title });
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

/// «Завершить текущий файл» (TC 2.8): процесс начатого шага не прерывается,
/// план останавливается на следующей границе.
export async function finishCurrentFile(id: string) {
  if (!isTauri()) return;
  await invoke('finish_current_file', { id });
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

/// Подписка готова только после регистрации обоих listener'ов.
/// Promise нужен для безопасного cleanup в React StrictMode: размонтирование может
/// произойти раньше, чем Tauri завершит регистрацию listener'а.
export async function subscribeToJobs(
  handler: (event: JobEvent) => void,
  idleHandler?: (event: JobIdleEvent) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};

  let disposed = false;
  const unlistenProgress = await listen<JobEvent>('job://progress', ({ payload }) => {
    if (!disposed) handler(payload);
  });
  if (disposed) {
    unlistenProgress();
    return () => {};
  }
  const unlistenIdle = idleHandler
    ? await listen<JobIdleEvent>('job://idle', ({ payload }) => {
        if (!disposed) idleHandler(payload);
      })
    : null;

  return () => {
    disposed = true;
    unlistenProgress();
    unlistenIdle?.();
  };
}
