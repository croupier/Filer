import { describe, expect, it } from 'vitest';
import {
  canGoBack,
  canGoForward,
  countVisit,
  createNavigationHistory,
  historyList,
  navigationTarget,
  pushNavigation,
  recordVisit,
  parseVisitLog,
  setVisitCursor,
  visitCursor,
} from './navigationHistory';

describe('navigationHistory', () => {
  it('не добавляет повторный путь при обновлении', () => {
    const history = createNavigationHistory('/a');
    expect(pushNavigation(history, '/a')).toBe(history);
  });

  it('отбрасывает forward-ветку при переходе из истории', () => {
    let history = createNavigationHistory('/a');
    history = pushNavigation(history, '/b');
    history = pushNavigation(history, '/c');
    history = { ...history, index: 1 };
    history = pushNavigation(history, '/d');
    expect(history).toEqual({ paths: ['/a', '/b', '/d'], index: 2, visits: [] });
  });

  it('запись входа обновляет журнал, не трогая стек', () => {
    let history = createNavigationHistory('/a');
    history = pushNavigation(history, '/b');
    history = recordVisit(history, '/b');
    history = recordVisit(history, '/b');
    expect(history.paths).toEqual(['/a', '/b']);
    expect(history.visits).toEqual([{ path: '/b', visits: 2 }]);
  });

  it('ограничивает историю 100 путями', () => {
    let history = createNavigationHistory('/0');
    for (let index = 1; index <= 120; index += 1) history = pushNavigation(history, `/${index}`);
    expect(history.paths).toHaveLength(100);
    expect(history.paths[0]).toBe('/21');
    expect(history.paths.at(-1)).toBe('/120');
  });

  it('определяет доступность и цель Back/Forward', () => {
    let history = createNavigationHistory('/a');
    history = pushNavigation(history, '/b');
    history = pushNavigation(history, '/c');
    expect(canGoBack(history)).toBe(true);
    expect(canGoForward(history)).toBe(false);
    expect(navigationTarget(history, 'back')).toBe('/b');
    expect(navigationTarget(history, 'forward')).toBeNull();

    history = { ...history, index: 1 };
    expect(navigationTarget(history, 'back')).toBe('/a');
    expect(navigationTarget(history, 'forward')).toBe('/c');
    history = { ...history, index: 0 };
    expect(canGoBack(history)).toBe(false);
    expect(navigationTarget(history, 'back')).toBeNull();
  });

  it('повторный вход поднимает счётчик и свежесть, не плодя запись', () => {
    let log = countVisit([], '/work/src');
    log = countVisit(log, '/work/docs');
    log = countVisit(log, '/work/src');
    expect(log).toEqual([
      { path: '/work/docs', visits: 1 },
      { path: '/work/src', visits: 2 },
    ]);
  });

  it('ограничивает журнал посещений 100 путями, сбрасывая древнейший', () => {
    let log = countVisit([], '/x/0');
    for (let index = 1; index <= 120; index += 1) log = countVisit(log, `/x/${index}`);
    expect(log).toHaveLength(100);
    expect(log[0].path).toBe('/x/21');
    expect(log.at(-1)?.path).toBe('/x/120');
  });

  it('список «недавние» идёт от свежего входа к старому', () => {
    let log = countVisit([], '/a');
    log = countVisit(log, '/b');
    log = countVisit(log, '/a');
    expect(historyList(log, 'recent', '').map((visit) => visit.path)).toEqual(['/a', '/b']);
  });

  it('список «часто используемые» ставит частоту выше свежести', () => {
    let log = countVisit([], '/a');
    log = countVisit(log, '/b');
    log = countVisit(log, '/b');
    log = countVisit(log, '/c');
    expect(historyList(log, 'frequent', '').map((visit) => visit.path)).toEqual(['/b', '/c', '/a']);
  });

  it('в равной частоте «часто используемые» решаются последним входом', () => {
    let log = countVisit([], '/a');
    log = countVisit(log, '/b');
    log = countVisit(log, '/c');
    log = countVisit(log, '/c');
    log = countVisit(log, '/a');
    log = countVisit(log, '/b');
    expect(historyList(log, 'frequent', '').map((visit) => visit.path)).toEqual(['/b', '/a', '/c']);
  });

  it('поиск нечувствителен к регистру, отрезает пробелы и не трогает порядок', () => {
    let log = countVisit([], '/Work/Src');
    log = countVisit(log, '/work/docs');
    log = countVisit(log, '/tmp');
    expect(historyList(log, 'recent', '  WORK/  ').map((visit) => visit.path)).toEqual([
      '/work/docs',
      '/Work/Src',
    ]);
    expect(historyList([], 'frequent', '')).toEqual([]);
  });

  it('запомненная строка читается только у своего каталога', () => {
    const log = setVisitCursor(countVisit([], '/a'), '/a', 'a-1.log');
    expect(visitCursor(log, '/a')).toBe('a-1.log');
    expect(visitCursor(log, '/b')).toBeNull();
  });

  it('запоминание строки обновляет запись на месте, не трогая порядок', () => {
    let log = countVisit([], '/a');
    log = countVisit(log, '/b');
    log = setVisitCursor(log, '/a', 'a-3.log');
    // Перенос в конец сделал бы каталог «свежим» для списка «последние», хотя в
    // него не входили.
    expect(log.map((visit) => visit.path)).toEqual(['/a', '/b']);
    expect(log).toEqual([
      { path: '/a', visits: 1, cursor: 'a-3.log' },
      { path: '/b', visits: 1 },
    ]);
  });

  it('запоминание строки не трогает журнал, когда менять нечего', () => {
    const log = setVisitCursor(countVisit([], '/a'), '/a', 'a-1.log');
    // Тот же объект — та же ссылка: лишняя копия подняла бы перезапись
    // хранилища на каждом входе.
    expect(setVisitCursor(log, '/a', 'a-1.log')).toBe(log);
    // Каталога в журнале нет — новой записи не появляется: счётчик входов
    // поднимает только вход.
    expect(setVisitCursor(log, '/c', 'c-1.log')).toBe(log);
    // Курсора не было — прежняя строка остаётся запомненной.
    expect(setVisitCursor(log, '/a', null)).toBe(log);
  });

  it('повторный вход сохраняет запомненную строку каталога', () => {
    let log = setVisitCursor(countVisit([], '/a'), '/a', 'a-2.txt');
    log = countVisit(log, '/b');
    log = countVisit(log, '/a');
    expect(log).toEqual([
      { path: '/b', visits: 1 },
      { path: '/a', visits: 2, cursor: 'a-2.txt' },
    ]);
  });

  it('разбор журнала принимает голое имя и отвергает путь с разделителем', () => {
    expect(parseVisitLog([
      { path: '/a', visits: 2, cursor: 'a-3.log' },
      { path: '/b', visits: 1, cursor: '../x/y.txt' },
      { path: '/c', visits: 1, cursor: 'C:\\windows\\x.txt' },
      { path: '/d', visits: 1, cursor: '' },
      { path: '/e', visits: 1, cursor: 7 },
      { path: '/f', visits: 1, cursor: 'x\0y' },
    ])).toEqual([
      { path: '/a', visits: 2, cursor: 'a-3.log' },
      { path: '/b', visits: 1 },
      { path: '/c', visits: 1 },
      { path: '/d', visits: 1 },
      { path: '/e', visits: 1 },
      { path: '/f', visits: 1 },
    ]);
  });

  it('разбор журнала оставляет только пути и считает битый счётчик одним входом', () => {
    expect(parseVisitLog([{ path: '/a', visits: 3 }, { path: '/b' }, { path: '', visits: 2 }, { path: '/c\0', visits: 1 }])).toEqual([
      { path: '/a', visits: 3 },
      { path: '/b', visits: 1 },
    ]);
    expect(parseVisitLog([{ path: '/a', visits: 0 }, { path: '/b', visits: 1.5 }, { path: '/c', visits: -4 }])).toEqual([
      { path: '/a', visits: 1 },
      { path: '/b', visits: 1 },
      { path: '/c', visits: 1 },
    ]);
  });

  it('разбор журнала отвергает мусор, не плодит повтор пути и режет древний конец', () => {
    expect(parseVisitLog(undefined)).toBeNull();
    expect(parseVisitLog('/a')).toBeNull();
    expect(parseVisitLog([])).toBeNull();
    expect(parseVisitLog([null, 2, 'x'])).toBeNull();
    expect(parseVisitLog([{ path: '/a', visits: 5 }, { path: '/b', visits: 1 }, { path: '/a', visits: 9 }])).toEqual([
      { path: '/a', visits: 5 },
      { path: '/b', visits: 1 },
    ]);
    const many = Array.from({ length: 150 }, (_, index) => ({ path: `/p${index}`, visits: 1 }));
    const restored = parseVisitLog(many);
    expect(restored).toHaveLength(100);
    expect(restored?.[0].path).toBe('/p50');
    expect(restored?.at(-1)?.path).toBe('/p149');
  });
});
