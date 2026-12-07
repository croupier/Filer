import { describe, expect, it } from 'vitest';
import { isLiveJob, liveJobs, quitGuard, type JobEvent, type JobStatus } from './jobs';

/// Живая задача собирается из минимального снимка: поля прогресса для стража выхода
/// не значимы, поэтому перечислены один раз и переписываются только нужное проверке.
function job(over: Partial<JobEvent> = {}): JobEvent {
  return {
    id: 'job-1',
    revision: 1,
    status: 'running',
    label: 'Скопировать',
    title: 'Скопировать: a.txt → /tmp/dst',
    step: 0,
    total: 0,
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
    ...over,
  };
}

describe('живые задачи и подтверждение выхода (TC 3.12, #333 (а), чистый слой)', () => {
  it('терминальные статусы не живые, остальные живые', () => {
    const live: JobStatus[] = ['queued', 'started', 'running', 'pausing', 'paused'];
    const dead: JobStatus[] = ['done', 'failed', 'cancelled'];
    for (const status of live) {
      expect(isLiveJob(job({ status }))).toBe(true);
    }
    for (const status of dead) {
      expect(isLiveJob(job({ status }))).toBe(false);
    }
    expect(liveJobs(live.concat(dead).map((status) => job({ status })))).toHaveLength(live.length);
  });

  it('неизвестный статус не считается живым', () => {
    // Сборка из другой ветки обязана закрыть окно, а не задержать его вопросом.
    expect(isLiveJob(job({ status: 'archived' as JobStatus }))).toBe(false);
    expect(quitGuard([job({ status: 'archived' as JobStatus })]).ask).toBe(false);
  });

  it('пустая очередь не просит подтверждения', () => {
    for (const jobs of [[], [job({ status: 'done' })], [job({ status: 'cancelled' })]] as JobEvent[][]) {
      expect(quitGuard(jobs)).toEqual({ ask: false, ids: [], message: '' });
    }
  });

  it('подтверждение называет только живые задачи и их id', () => {
    const guard = quitGuard([
      job({ id: 'job-1', status: 'done' }),
      job({ id: 'job-2', status: 'queued', title: 'Удалить: b.txt' }),
      job({ id: 'job-3', status: 'running', title: 'Синхронизировать: c → d' }),
    ]);
    expect(guard.ask).toBe(true);
    expect(guard.ids).toEqual(['job-2', 'job-3']);
    expect(guard.message).toContain('остановит 2 задачи');
    expect(guard.message).toContain('«Удалить: b.txt» — в очереди');
    expect(guard.message).toContain('«Синхронизировать: c → d» — начата');
    expect(guard.message).not.toContain('job-1');
    expect(guard.message).not.toContain('и ещё');
  });

  it('число шагов названо только у начатой задачи с планом', () => {
    expect(quitGuard([job({ status: 'running', step: 2, total: 5 })]).message).toContain('шаг 2 из 5');
    expect(quitGuard([job({ status: 'paused', step: 2, total: 5 })]).message).toContain('на паузе');
    expect(quitGuard([job({ status: 'pausing', step: 2, total: 5 })]).message).toContain('на паузе');
    expect(quitGuard([job({ status: 'started', step: 0, total: 0 })]).message).toContain('начата');
  });

  it('форма слова согласована с числом задач', () => {
    const many = Array.from({ length: 21 }, (_, i) => job({ id: `job-${i + 1}` }));
    expect(quitGuard(many.slice(0, 1)).message).toContain('остановит 1 задачу');
    expect(quitGuard(many.slice(0, 2)).message).toContain('остановит 2 задачи');
    expect(quitGuard(many.slice(0, 5)).message).toContain('остановит 5 задач');
    expect(quitGuard(many.slice(0, 11)).message).toContain('остановит 11 задач');
  });

  it('список обрезан до трёх, остаток назван числом', () => {
    const guard = quitGuard([
      job({ id: 'job-1', title: 'Первая' }),
      job({ id: 'job-2', title: 'Вторая' }),
      job({ id: 'job-3', title: 'Третья' }),
      job({ id: 'job-4', title: 'Четвёртая' }),
      job({ id: 'job-5', title: 'Пятая' }),
    ]);
    expect(guard.ids).toHaveLength(5);
    expect(guard.message).toContain('«Первая»');
    expect(guard.message).toContain('«Третья»');
    expect(guard.message).not.toContain('«Четвёртая»');
    expect(guard.message).toContain('и ещё 2 задачи');
  });

  it('пустой заголовок не даёт пустую кавычку: взята метка шага', () => {
    expect(quitGuard([job({ title: '   ', label: 'Хеш' })]).message).toContain('«Хеш»');
  });

  it('подтверждение обещает частичный объект, а не откат', () => {
    const message = quitGuard([job({})]).message;
    expect(message).toContain('останутся на диске');
    expect(message).toContain('может остаться частичным');
    expect(message).not.toMatch('откатим');
  });
});
