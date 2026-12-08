import { describe, expect, it } from 'vitest';
import {
  spaceCancelRequested,
  spaceFailed,
  spaceInitialRows,
  spaceLogLine,
  spaceProgressLabel,
  spaceRequest,
  spaceRowLabel,
  spaceStart,
  spaceSummaryLabel,
  spaceTotals,
  spaceWithEvent,
  spaceWithOutcome,
  type SpaceObject,
  type SpaceState,
} from './occupiedSpace';
import type { DirectoryFootprint, SpaceOutcome, SpaceProgress } from './files';

/// Буквальные строки намеренно: ожидаемые числа читаются из входа проверки, а не из
/// того же слоя, который она утверждает.
function foot(path: string, over: Partial<DirectoryFootprint> = {}): DirectoryFootprint {
  return {
    path,
    bytes: 0,
    files: 0,
    dirs: 0,
    scanned: 0,
    incomplete: false,
    cancelled: false,
    error: null,
    ...over,
  };
}

function event(requestId: string, row: DirectoryFootprint, index: number, remaining: number): SpaceProgress {
  return { requestId, row, index, remaining };
}

function outcome(requestId: string, over: Partial<SpaceOutcome> = {}): SpaceOutcome {
  return {
    requestId,
    rows: [],
    bytes: 0,
    files: 0,
    dirs: 0,
    scanned: 0,
    incomplete: false,
    cancelled: false,
    skipped: 0,
    ...over,
  };
}

const docs: SpaceObject = { path: '/tmp/src/docs', name: 'docs' };
const media: SpaceObject = { path: '/tmp/src/media', name: 'media' };
const readme: SpaceObject = { path: '/tmp/src/README.md', name: 'README.md' };

function started(objects: SpaceObject[], requestId = 'space-1'): SpaceState {
  return spaceStart(requestId, objects);
}

describe('отбор объектов для подсчёта (TC 1.11)', () => {
  it('считает помеченные объекты, а не строку под курсором', () => {
    const request = spaceRequest([docs, readme], media);
    expect(request).toEqual({ objects: [docs, readme] });
  });

  it('берёт строку под курсором, когда ничего не помечено', () => {
    expect(spaceRequest([], media)).toEqual({ objects: [media] });
  });

  it('отказывается на пустом выделении без курсора', () => {
    const request = spaceRequest([], null);
    expect('refusal' in request ? request.refusal : '').toContain('ни один объект не помечен');
  });

  it('отказывается на удалённом пути и называет объект', () => {
    const remote: SpaceObject = { path: 'macmini:/tmp/docs', name: 'docs' };
    const request = spaceRequest([remote], null);
    expect('refusal' in request ? request.refusal : '').toContain('удалённого объекта');
    expect('refusal' in request ? request.refusal : '').toContain('docs');
  });

  it('отказывается, когда помечен и удалённый объект тоже', () => {
    const remote: SpaceObject = { path: 'macmini:/tmp', name: 'macmini' };
    const request = spaceRequest([docs, remote], null);
    expect('refusal' in request).toBe(true);
  });

  it('снимает повторы и обрамляющие пробелы, не меняя порядок', () => {
    const request = spaceRequest(
      [{ path: '  /tmp/src/docs  ', name: 'docs' }, media, { path: '/tmp/src/docs', name: 'docs' }],
      null,
    );
    expect(request).toEqual({ objects: [{ path: '/tmp/src/docs', name: 'docs' }, media] });
  });

  it('отказывается на списке из пустых путей', () => {
    const request = spaceRequest([{ path: '   ', name: 'пусто' }], null);
    expect('refusal' in request ? request.refusal : '').toContain('пути выделения пусты');
  });

  it('ставит именем путь, когда имя не пришло', () => {
    const request = spaceRequest([{ path: '/tmp/src/docs', name: '' }], null);
    expect(request).toEqual({ objects: [{ path: '/tmp/src/docs', name: '/tmp/src/docs' }] });
  });
});

describe('слияние потока подсчёта', () => {
  it('строки начинаются без чисел и в порядке запроса', () => {
    expect(spaceInitialRows([docs, media])).toEqual([
      { path: docs.path, name: 'docs', footprint: null },
      { path: media.path, name: 'media', footprint: null },
    ]);
    const state = started([docs, media]);
    expect(state.finished).toBe(false);
    expect(state.seen).toBe(0);
    expect(state.queue).toBe(2);
  });

  it('кладёт строку потока по пути и двигает счётчики', () => {
    const state = started([docs, media]);
    const next = spaceWithEvent(state, event('space-1', foot(media.path, { bytes: 4 }), 0, 1));
    expect(next.rows.map((row) => row.footprint?.bytes ?? null)).toEqual([null, 4]);
    expect(next.seen).toBe(1);
    expect(next.queue).toBe(1);
  });

  it('бросает событие чужого запроса целиком', () => {
    const state = started([docs, media]);
    const next = spaceWithEvent(state, event('space-старый', foot(docs.path, { bytes: 9 }), 0, 0));
    expect(next).toBe(state);
  });

  it('не перетирает готовую строку поздним повтором', () => {
    const state = started([docs]);
    const first = spaceWithEvent(state, event('space-1', foot(docs.path, { bytes: 7 }), 0, 0));
    const twice = spaceWithEvent(first, event('space-1', foot(docs.path, { bytes: 99 }), 0, 0));
    expect(twice.rows[0].footprint?.bytes).toBe(7);
    // Счётчики следуют за потоком даже на повторе: позиция бэкенда важнее дубля.
    expect(twice.seen).toBe(1);
  });

  it('оставляет без изменений список ответа, если строк нет', () => {
    const state = started([docs, media]);
    const next = spaceWithOutcome(state, outcome('space-1'));
    expect(next.finished).toBe(true);
    expect(next.rows.map((row) => row.footprint)).toEqual([null, null]);
    expect(next.seen).toBe(0);
  });

  it('дописывает строки ответа, которых поток не коснулся', () => {
    const state = spaceWithEvent(started([docs, media]), event('space-1', foot(docs.path, { bytes: 7, files: 1 }), 0, 1));
    const next = spaceWithOutcome(state, outcome('space-1', {
      rows: [foot(media.path, { bytes: 4, files: 1 }), foot(docs.path, { bytes: 7, files: 1 })],
      cancelled: false,
    }));
    expect(next.rows.map((row) => row.footprint?.bytes ?? null)).toEqual([7, 4]);
    expect(next.seen).toBe(2);
    expect(next.queue).toBe(0);
  });

  it('держит снятие пользователя, когда ответ бэкенда его не подтвердил', () => {
    const state = spaceCancelRequested(started([docs]));
    const next = spaceWithOutcome(state, outcome('space-1', { cancelled: false }));
    expect(next.cancelled).toBe(true);
  });

  it('принимает снятие бэкенда, когда пользователь его не запрашивал', () => {
    const next = spaceWithOutcome(started([docs]), outcome('space-1', { cancelled: true }));
    expect(next.cancelled).toBe(true);
  });

  it('бросает ответ чужого запроса', () => {
    const state = started([docs]);
    expect(spaceWithOutcome(state, outcome('space-старый', { cancelled: true }))).toBe(state);
  });

  it('запрашивает снятие один раз', () => {
    const state = started([docs]);
    expect(spaceCancelRequested(spaceCancelRequested(state))).toEqual({ ...state, cancelled: true });
  });

  it('называет отказ команды и закрывает запрос', () => {
    const state = spaceFailed(started([docs, media]), 'В демо-режиме занятое место выделения не измеряется');
    expect(state.finished).toBe(true);
    expect(state.error).toContain('демо-режим');
    expect(spaceRowLabel(state.rows[0], state)).toBe('не посчитано');
  });
});

describe('числа и тексты диалога подсчёта', () => {
  const mixed = spaceWithEvent(
    spaceWithEvent(started([docs, media, readme]), event('space-1', foot(docs.path, { bytes: 7, files: 2, dirs: 1 }), 0, 2)),
    event('space-1', foot(media.path, { bytes: 4096, files: 4, dirs: 0, incomplete: true }), 1, 1),
  );

  it('суммирует посчитанные строки и считает не дошедшие', () => {
    expect(spaceTotals(mixed.rows)).toEqual({
      bytes: 4103,
      files: 6,
      dirs: 1,
      pending: 1,
      failed: 0,
      floored: true,
    });
  });

  it('строка ждёт числа, пока обход идёт', () => {
    expect(spaceRowLabel(mixed.rows[2], mixed)).toBe('считаю…');
  });

  it('строка называет снятие, когда ответа не будет', () => {
    const cancelled = spaceWithOutcome(spaceCancelRequested(mixed), outcome('space-1', { cancelled: true }));
    expect(spaceRowLabel(cancelled.rows[2], cancelled)).toBe('не посчитано: подсчёт снят');
  });

  it('строка отказа пути называет причину вместо чисел', () => {
    const state = spaceWithEvent(
      started([readme]),
      event('space-1', foot(readme.path, { error: 'Отказано в доступе' }), 0, 0),
    );
    expect(spaceRowLabel(state.rows[0], state)).toBe('нет доступа: Отказано в доступе');
    expect(spaceTotals(state.rows).failed).toBe(1);
  });

  it('строка каталога даёт нижнюю границу без «не менее» только при неполном обходе', () => {
    const exact = spaceWithEvent(started([docs]), event('space-1', foot(docs.path, { bytes: 7, files: 2, dirs: 1 }), 0, 0));
    expect(spaceRowLabel(exact.rows[0], exact)).toBe('7 Б, 2 файла, 1 каталог');
    expect(spaceRowLabel(mixed.rows[1], mixed)).toBe('не менее 4.00 КиБ, 4 файла, 0 каталогов');
  });

  it('итог называет нижнюю границу и не посчитанные объекты', () => {
    expect(spaceSummaryLabel(mixed)).toBe(
      'итог: не менее 4.01 КиБ, 6 файлов, 1 каталог, 1 объект не посчитано',
    );
  });

  it('итог называет отказ команды', () => {
    const failed = spaceFailed(started([docs]), 'обход прерван');
    expect(spaceSummaryLabel(failed)).toBe('итог неизвестен: обход прерван');
  });

  it('итог считает объекты без доступа отдельной строкой', () => {
    const state = spaceWithEvent(started([readme]), event('space-1', foot(readme.path, { error: 'нет' }), 0, 0));
    expect(spaceSummaryLabel(state)).toBe('итог: 0 Б, 0 файлов, 0 каталогов, 1 объект без доступа');
  });

  it('строка прогресса читает позицию бэкенда, пока запрос в пути', () => {
    expect(spaceProgressLabel(mixed)).toBe('занятое место: считаю 2 из 3');
    expect(spaceProgressLabel(started([docs, media]))).toBe('занятое место: считаю 0 из 2');
  });

  it('строка прогресса после ответа считает строки со числами', () => {
    const done = spaceWithOutcome(mixed, outcome('space-1', { rows: [foot(readme.path, { bytes: 1, files: 1 })] }));
    expect(spaceProgressLabel(done)).toBe('занятое место: посчитано 3 из 3');
    const cancelled = spaceWithOutcome(spaceCancelRequested(mixed), outcome('space-1', { cancelled: true }));
    expect(spaceProgressLabel(cancelled)).toBe('занятое место: подсчёт снят на 2 из 3');
  });

  it('журнал называет результат, а не имя команды', () => {
    expect(spaceLogLine(mixed)).toBe(
      'подсчёт занятого места: не менее 4.01 КиБ, 6 файлов на 3 объекта',
    );
    const done = spaceWithOutcome(mixed, outcome('space-1', { rows: [foot(readme.path, { bytes: 1, files: 1 })] }));
    expect(spaceLogLine(done)).toBe(
      'подсчёт занятого места: не менее 4.01 КиБ, 7 файлов на 3 объекта',
    );
    const cancelled = spaceWithOutcome(spaceCancelRequested(mixed), outcome('space-1', { cancelled: true }));
    expect(spaceLogLine(cancelled)).toBe(
      'подсчёт занятого места: не менее 4.01 КиБ, 6 файлов на 3 объекта (снято)',
    );
  });

  it('журнал называет отказ команды', () => {
    expect(spaceLogLine(spaceFailed(started([docs]), 'нет доступа'))).toBe(
      'подсчёт занятого места: нет доступа',
    );
  });
});
