import { describe, expect, it } from 'vitest';
import type { JobEvent } from './jobs';
import {
  JobRates,
  instantSpeed,
  pushSample,
  remainingMs,
  RATE_MIN_INTERVAL_MS,
  RATE_WINDOW_MS,
  type JobSample,
} from './jobRate';

function sample(ms: number, bytes: number): JobSample {
  return { ms, bytes };
}

function job(overrides: Partial<JobEvent> = {}): JobEvent {
  return {
    id: 'job-1',
    revision: 1,
    status: 'running',
    label: 'Скопировать',
    title: 'Скопировать: big.bin',
    step: 1,
    total: 2,
    errors: [],
    warnings: [],
    output: [],
    succeeded: 0,
    failed: 0,
    activeMs: 1_000,
    pausedMs: 0,
    bytesDone: 0,
    bytesTotal: null,
    createdAt: 1,
    startedAt: 1,
    finishedAt: null,
    finishing: false,
    ...overrides,
  };
}

describe('pushSample', () => {
  it('держит окно и отрезает образцы старше него', () => {
    const window = pushSample([sample(0, 0), sample(2_000, 1_000)], sample(RATE_WINDOW_MS + 5_000, 9_000));
    expect(window.map((item) => item.ms)).toEqual([RATE_WINDOW_MS + 5_000]);
  });

  it('сбрасывает окно, если счётчик байт откатился', () => {
    const window = pushSample([sample(1_000, 5_000)], sample(2_000, 1_000));
    expect(window).toEqual([sample(2_000, 1_000)]);
  });

  it('сбрасывает окно при регрессе времени задачи', () => {
    // `activeMs` монотонен внутри задачи: откат означает новый замер под тем же id.
    const window = pushSample([sample(5_000, 5_000)], sample(1_000, 6_000));
    expect(window).toEqual([sample(1_000, 6_000)]);
  });
});

describe('instantSpeed', () => {
  it('не считает скорость по одному образцу', () => {
    expect(instantSpeed([sample(1_000, 1_000)])).toBeNull();
    expect(instantSpeed([])).toBeNull();
  });

  it('не считает скорость на слишком коротком интервале', () => {
    expect(instantSpeed([sample(0, 0), sample(RATE_MIN_INTERVAL_MS - 1, 10_000)])).toBeNull();
  });

  it('делит прирост байт на время между краями окна', () => {
    expect(instantSpeed([sample(10_000, 1_000), sample(12_000, 5_000)])).toBeCloseTo(2_000, 6);
  });

  it('нулевой прирост даёт нулевую скорость, а не отсутствующую', () => {
    expect(instantSpeed([sample(10_000, 1_000), sample(12_000, 1_000)])).toBe(0);
  });
});

describe('remainingMs', () => {
  it('не обещает остаток без скорости или без знаменателя', () => {
    expect(remainingMs(null, 1_000)).toBeNull();
    expect(remainingMs(0, 1_000)).toBeNull();
    expect(remainingMs(500, null)).toBeNull();
    expect(remainingMs(500, 0)).toBeNull();
  });

  it('переводит остаток байт в миллисекунды', () => {
    expect(remainingMs(500, 2_000)).toBe(4_000);
  });
});

describe('JobRates', () => {
  it('не показывает скорость там, где планировщик не даёт байт', () => {
    const rates = new JobRates();
    expect(rates.rateFor(job({ bytesDone: null }))).toEqual({ speedPerSec: null, etaMs: null });
  });

  it('событие без байт не оставляет в окне нулевой образец', () => {
    const rates = new JobRates();
    // Ни живых байт, ни сводки шага: строка показывает «нет данных» и не должна
    // попасть в окно как точка отсчёта.
    expect(rates.rateFor(job({ revision: 1, activeMs: 1_000, bytesDone: null }))).toEqual({
      speedPerSec: null,
      etaMs: null,
    });
    const next = rates.rateFor(job({ revision: 2, activeMs: 2_000, bytesDone: 5_000 }));
    // Если первый образец всё же попал в окно, пара даёт 5000 Б/с против средней
    // за время работы 2500 Б/с — цифра выглядит правдоподобно и ошибки не видно.
    expect(next.speedPerSec).toBe(2_500);
    expect(next.etaMs).toBeNull();
  });

  it('не рисует нулевую скорость для задачи, которая ещё не двинулась', () => {
    const rates = new JobRates();
    expect(rates.rateFor(job({ activeMs: 5_000, bytesDone: 0 }))).toEqual({
      speedPerSec: null,
      etaMs: null,
    });
  });

  it('повтор той же ревизии не наполняет окно нулевыми приростами', () => {
    const rates = new JobRates();
    const first = rates.rateFor(job({ revision: 3, activeMs: 6_000, bytesDone: 3_000 }));
    expect(first.speedPerSec).toBe(500);
    // Строгое состояние перерисовывается несколько раз: окно не должно вырасти от
    // этого, иначе скорость упадёт до нуля на ровном месте.
    rates.rateFor(job({ revision: 3, activeMs: 6_000, bytesDone: 3_000 }));
    const second = rates.rateFor(job({ revision: 4, activeMs: 7_000, bytesDone: 4_000 }));
    expect(second.speedPerSec).toBeCloseTo(1_000, 6);
  });

  it('до широкого окна использует среднюю за время работы', () => {
    const rates = new JobRates();
    rates.rateFor(job({ revision: 1, activeMs: 1_000, bytesDone: 1_000 }));
    const early = rates.rateFor(job({ revision: 2, activeMs: 1_200, bytesDone: 1_200 }));
    expect(early.speedPerSec).toBe(1_000);
  });

  it('показывает текущую скорость, а не среднюю за задачу', () => {
    const rates = new JobRates();
    // Сто мегабайт за сто секунд, последние пять секунд — пять мегабайт.
    rates.rateFor(job({ revision: 1, activeMs: 100_000, bytesDone: 100_000_000 }));
    const fast = rates.rateFor(job({ revision: 2, activeMs: 105_000, bytesDone: 105_000_000 }));
    expect(fast.speedPerSec).toBeCloseTo(1_000_000, 3);
  });

  it('даёт остаток только когда известен знаменатель', () => {
    const rates = new JobRates();
    const noTotal = rates.rateFor(job({ revision: 1, activeMs: 6_000, bytesDone: 3_000 }));
    expect(noTotal.etaMs).toBeNull();
    const withTotal = rates.rateFor(
      job({ revision: 2, activeMs: 7_000, bytesDone: 4_000, bytesTotal: 8_000 }),
    );
    expect(withTotal.etaMs).toBeCloseTo(4_000, 6);
  });
});
