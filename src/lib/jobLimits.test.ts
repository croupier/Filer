import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LIMITS,
  LIMITS_KEY,
  MAX_KIB_PER_SEC,
  PRIORITY_STEPS,
  RATE_STEPS,
  limitsAreDefault,
  limitsSummary,
  loadLimits,
  parseLimits,
  priorityLabel,
  pushLimits,
  rateLabel,
  saveLimits,
} from './jobLimits';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('./files', () => ({ isTauri: mocks.isTauri }));

beforeEach(() => {
  localStorage.clear();
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.isTauri.mockReset().mockReturnValue(true);
});

describe('лимиты передачи (TC 2.8, чистый слой)', () => {
  it('в хранилище признаются только известные значения', () => {
    expect(parseLimits({ kibPerSec: 2048, priority: 'low' })).toEqual({ kibPerSec: 2048, priority: 'low' });
    expect(parseLimits({ kibPerSec: null, priority: null })).toEqual(DEFAULT_LIMITS);
  });

  it('мусор в хранилище не проходит дальше', () => {
    for (const value of [null, undefined, '2048', 7, [], { priority: 'high' }, { kibPerSec: -5 }, { kibPerSec: 'fast' }]) {
      expect(parseLimits(value)).toEqual(DEFAULT_LIMITS);
    }
  });

  it('нулевой и отрицательный лимит читаются как «выключено»', () => {
    expect(parseLimits({ kibPerSec: 0, priority: 'idle' })).toEqual({ kibPerSec: null, priority: 'idle' });
    expect(parseLimits({ kibPerSec: Number.NaN, priority: null })).toEqual(DEFAULT_LIMITS);
    expect(parseLimits({ kibPerSec: Number.POSITIVE_INFINITY, priority: null })).toEqual(DEFAULT_LIMITS);
  });

  it('гигантское значение упирается в потолок, дробное округляется', () => {
    expect(parseLimits({ kibPerSec: 9_000_000_000 }).kibPerSec).toBe(MAX_KIB_PER_SEC);
    expect(parseLimits({ kibPerSec: 1024.6 }).kibPerSec).toBe(1025);
  });

  it('шаги меню покрывают обещанные скорости и оба уровня приоритета', () => {
    expect(RATE_STEPS.map((step) => step.value)).toEqual([null, 256, 1024, 2048, 5120, 10240]);
    expect(PRIORITY_STEPS.map((step) => step.value)).toEqual([null, 'low', 'idle']);
    expect(RATE_STEPS.map((step) => step.label)).toEqual([
      'Без ограничения',
      '256 КБ/с',
      '1 МБ/с',
      '2 МБ/с',
      '5 МБ/с',
      '10 МБ/с',
    ]);
    expect(RATE_STEPS.filter((step) => step.value).every((step) => step.label === rateLabel(step.value))).toBe(true);
  });

  it('подпись держит единицы обещания', () => {
    expect(rateLabel(null)).toBe('без ограничения');
    expect(rateLabel(0)).toBe('без ограничения');
    expect(rateLabel(512)).toBe('512 КБ/с');
    expect(rateLabel(1024)).toBe('1 МБ/с');
    expect(rateLabel(1536)).toBe('1.5 МБ/с');
    expect(rateLabel(10_240)).toBe('10 МБ/с');
  });

  it('подпись приоритета называется по-русски на обоих уровнях', () => {
    expect(priorityLabel(null)).toBe('обычный');
    expect(priorityLabel('low')).toBe('ниже обычного');
    expect(priorityLabel('idle')).toBe('минимальный');
  });

  it('сводка называет только установленное', () => {
    expect(limitsSummary(DEFAULT_LIMITS)).toBe('передача без ограничений');
    expect(limitsSummary({ kibPerSec: 2048, priority: null })).toBe('лимит 2 МБ/с');
    expect(limitsSummary({ kibPerSec: null, priority: 'idle' })).toBe('приоритет минимальный');
    expect(limitsSummary({ kibPerSec: 256, priority: 'low' })).toBe('лимит 256 КБ/с · приоритет ниже обычного');
    expect(limitsAreDefault(DEFAULT_LIMITS)).toBe(true);
    expect(limitsAreDefault({ kibPerSec: 256, priority: null })).toBe(false);
  });

  it('сохранённое состояние перечитывается тем же', () => {
    saveLimits({ kibPerSec: 5120, priority: 'low' });
    expect(localStorage.getItem(LIMITS_KEY)).toBe(JSON.stringify({ kibPerSec: 5120, priority: 'low' }));
    expect(loadLimits()).toEqual({ kibPerSec: 5120, priority: 'low' });
  });

  it('битое и пустое хранилище читаются как отсутствие настройки', () => {
    expect(loadLimits()).toEqual(DEFAULT_LIMITS);
    localStorage.setItem(LIMITS_KEY, '{не json');
    expect(loadLimits()).toEqual(DEFAULT_LIMITS);
    localStorage.setItem(LIMITS_KEY, '{"kibPerSec":"быстро","priority":"max"}');
    expect(loadLimits()).toEqual(DEFAULT_LIMITS);
  });

  it('в демо-режиме настройка не уходит в backend', async () => {
    mocks.isTauri.mockReturnValue(false);
    await pushLimits({ kibPerSec: 2048, priority: 'idle' });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('в backend уходит схема с верблюжьими полями, а не сырое значение', async () => {
    await pushLimits({ kibPerSec: 2048, priority: 'idle' });
    expect(mocks.invoke).toHaveBeenCalledWith('set_transfer_limits', {
      limits: { kibPerSec: 2048, priority: 'idle' },
    });
  });

  it('pushLimits чистит значение перед отправкой', async () => {
    await pushLimits({ kibPerSec: -1, priority: 'normal' as never });
    expect(mocks.invoke).toHaveBeenCalledWith('set_transfer_limits', {
      limits: { kibPerSec: null, priority: null },
    });
  });
});
