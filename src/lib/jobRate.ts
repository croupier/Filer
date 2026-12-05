/// Этап 134 (TC 2.8): скорость и остаток по живым байтам задачи.
///
/// Средняя за всю задачу скрывает и разгон, и просадку: копирование на сетевой
/// шаре первую секунду идёт в пике буфера, потом упирается в канал, и по средней
/// пользователь не отличит «медленно» от «встало». Total Commander показывает
/// текущую скорость, поэтому считается окно последних образцов, а средняя за время
/// работы остаётся запасным вариантом до второго события.

import type { JobEvent } from './jobs';

/// Образец счётчика: сколько байт прошло через `ms` миллисекунд работы задачи.
/// Время берётся из `activeMs`, а не из часов: пауза не должна входить в скорость.
export interface JobSample {
  ms: number;
  bytes: number;
}

/// Скорость в байтах в секунду и остаток в миллисекундах; `null` — когда данных
/// для оценки нет, а не когда они нулевые.
export interface JobRate {
  speedPerSec: number | null;
  etaMs: number | null;
}

/// Сколько миллисекунд истории держим для текущей скорости. Меньше секунды — цифра
/// прыгает на каждом событии, больше десяти — снова превращается в среднюю.
export const RATE_WINDOW_MS = 5_000;

/// Минимальный интервал между крайними образцами окна: на меньшем времени одна
/// потерянная строка прогресса перевешивает весь расчёт.
export const RATE_MIN_INTERVAL_MS = 500;

/// Добавляет образец в окно задачи. Откат счётчика байт или времени назад — новый
/// замер под тем же id (живой счёт заменила сводка шага) — сбрасывает окно: из
/// отрицательной разницы скорость не считается.
export function pushSample(samples: JobSample[], sample: JobSample): JobSample[] {
  const last = samples[samples.length - 1];
  if (last && (sample.bytes < last.bytes || sample.ms < last.ms)) return [sample];
  return [...samples, sample].filter((item) => sample.ms - item.ms <= RATE_WINDOW_MS);
}

/// Байты в секунду по краю окна: прирост байт делится на время между крайними
/// образцами. `null` — пока в окне меньше двух образцов или они слишком близкие.
export function instantSpeed(samples: JobSample[]): number | null {
  if (samples.length < 2) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const span = last.ms - first.ms;
  if (span < RATE_MIN_INTERVAL_MS) return null;
  const bytes = last.bytes - first.bytes;
  if (bytes < 0) return null;
  return (bytes * 1000) / span;
}

/// Остаток в миллисекундах. Нулевая скорость числа не даёт: «осталось
/// бесконечно» пользователь прочитает как испорченную задачу, а пауза и так видна
/// по состоянию строки.
export function remainingMs(speed: number | null, remaining: number | null): number | null {
  if (speed === null || remaining === null || speed <= 0 || remaining <= 0) return null;
  return (remaining / speed) * 1000;
}

interface JobWindow {
  /// Ревизия последнего принятого события: снимок очереди и живое событие
  /// приходят независимо, и одно состояние не должно попасть в окно дважды —
  /// иначе окно наполняется нулевыми приростами и скорость падает до нуля.
  revision: number;
  samples: JobSample[];
}

/// Окна образцов по id задачи. Счётчик живёт вне React-состояния: события прогресса
/// не должны пересобирать список задач, а снятие и возврат панели не обязан терять
/// историю скорости.
export class JobRates {
  private windows = new Map<string, JobWindow>();

  rateFor(job: JobEvent): JobRate {
    if (job.bytesDone === null) return { speedPerSec: null, etaMs: null };
    const window = this.windows.get(job.id);
    if (window && window.revision === job.revision) return this.rate(job, window.samples);
    const samples = pushSample(window?.samples ?? [], { ms: job.activeMs, bytes: job.bytesDone });
    this.windows.set(job.id, { revision: job.revision, samples });
    return this.rate(job, samples);
  }

  private rate(job: JobEvent, samples: JobSample[]): JobRate {
    const done = job.bytesDone;
    const speed =
      instantSpeed(samples) ??
      (done !== null && done !== 0 && job.activeMs >= RATE_MIN_INTERVAL_MS
        ? (done * 1000) / job.activeMs
        : null);
    const remaining =
      done !== null && job.bytesTotal !== null ? job.bytesTotal - done : null;
    return { speedPerSec: speed, etaMs: remainingMs(speed, remaining) };
  }
}
