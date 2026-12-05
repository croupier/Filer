import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelJob,
  finishCurrentFile,
  listJobs,
  pauseJob,
  resumeJob,
  subscribeToJobs,
  type JobEvent,
  type JobIdleEvent,
} from './jobs';

const terminalStatuses = new Set(['done', 'failed', 'cancelled']);

// Снимок и live-события могут прийти в разном порядке. Ревизия монотонна на стороне
// Rust, поэтому старое событие не должно откатить уже показанный статус задачи.
function mergeJobs(current: JobEvent[], incoming: JobEvent[]): JobEvent[] {
  const byId = new Map(current.map((job) => [job.id, job]));
  for (const job of incoming) {
    const previous = byId.get(job.id);
    if (!previous || job.revision > previous.revision) byId.set(job.id, job);
  }
  return [...byId.values()].sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id, undefined, { numeric: true }),
  );
}

export function useJobs(
  onEvent?: (event: JobEvent) => void,
  onIdle?: (event: JobIdleEvent) => void,
  onError?: (error: unknown) => void,
) {
  const [jobs, setJobs] = useState<JobEvent[]>([]);
  const eventRef = useRef(onEvent);
  const idleRef = useRef(onIdle);
  const errorRef = useRef(onError);
  eventRef.current = onEvent;
  idleRef.current = onIdle;
  errorRef.current = onError;

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    // Сначала подписка, затем снимок: событие, пришедшее между ними, не потеряется,
    // потому что mergeJobs оставит версию с большей ревизией.
    const merge = (job: JobEvent) => setJobs((current) => mergeJobs(current, [job]));

    void (async () => {
      try {
        unsubscribe = await subscribeToJobs(
          (event) => {
            merge(event);
            eventRef.current?.(event);
          },
          (event) => idleRef.current?.(event),
        );
        if (disposed) {
          unsubscribe();
          return;
        }
        const snapshot = await listJobs();
        if (!disposed) setJobs((current) => mergeJobs(current, snapshot));
      } catch (error) {
        if (!disposed) errorRef.current?.(error);
      }
    })();

    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  const control = useCallback(async (action: (id: string) => Promise<void>, id: string) => {
    try {
      await action(id);
    } catch (error) {
      errorRef.current?.(error);
    }
  }, []);

  const pause = useCallback((id: string) => control(pauseJob, id), [control]);
  const resume = useCallback((id: string) => control(resumeJob, id), [control]);
  const cancel = useCallback((id: string) => control(cancelJob, id), [control]);
  const finishFile = useCallback((id: string) => control(finishCurrentFile, id), [control]);
  // Footer и Esc управляют первой активной задачей, а не последним событием:
  // история может содержать много завершённых операций после текущей.
  const activeJob = jobs.find((job) => !terminalStatuses.has(job.status)) ?? null;

  return { jobs, activeJob, pause, resume, cancel, finishFile };
}
