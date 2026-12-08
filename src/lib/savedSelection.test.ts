import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SelectionScope, Task } from '../types';
import {
  captureSnapshot,
  isFileOperation,
  planRestore,
  restoreLog,
  saveSnapshotLog,
  type RestoreLive,
} from './savedSelection';

function scope(overrides: Partial<SelectionScope> = {}): SelectionScope {
  return { query: '', showHidden: false, total: 400, ...overrides };
}

function live(overrides: Partial<RestoreLive> = {}): RestoreLive {
  return {
    dir: '/tmp/pkg',
    query: '',
    showHidden: false,
    pagePaths: ['/tmp/pkg/a.txt', '/tmp/pkg/b.txt'],
    ...overrides,
  };
}

const A = '/tmp/pkg/a.txt';
const B = '/tmp/pkg/b.txt';
const C = '/tmp/pkg/sub/c.txt';

/// Исходник панели для статических сверок ниже: поля плана и подписи строк читаются
/// строками файла, потому что мутант «панель печатает свою формулировку» не меняет
/// ни одного ответа в тестах поведения этого модуля.
function readFilePanel(): string {
  return readFileSync(resolve(process.cwd(), 'src/components/FilePanel.tsx'), 'utf8');
}

/// Таблица клавиш цифровой группы (#350): код `Num /` назван в ней, а не в панели,
/// поэтому межслойная сверка обязана читать оба файла — иначе панель, потерявшая
/// вызов таблицы, осталась бы зелёной.
function readNumpadLayer(): string {
  return readFileSync(resolve(process.cwd(), 'src/lib/numpadSelection.ts'), 'utf8');
}

describe('isFileOperation', () => {
  it('донорские файловые операции требуют автоматического снимка', () => {
    const kinds: Task[] = [
      { kind: 'copy', sources: [A], destination: '/tmp/dst', overwrite: false, base: '', renamed: [] },
      { kind: 'move', sources: [A], destination: '/tmp/dst', overwrite: false, base: '', renamed: [] },
      { kind: 'rename', from: A, to: B, overwrite: false },
      { kind: 'rename_many', pairs: [{ from: A, to: B, caseOnly: false }] },
      { kind: 'mkdir', path: '/tmp/pkg/sub' },
      { kind: 'touch', path: A, updateExisting: true },
      { kind: 'delete', paths: [A], permanent: false },
      { kind: 'sync', source: '/tmp/pkg', destination: '/tmp/dst', delete: false, engine: 'rsync', checksum: false },
    ];
    expect(kinds.map(isFileOperation)).toEqual([true, true, true, true, true, true, true, true]);
  });

  it('подсчёт сумм, показ в проводнике и открытие файла снимка не требуют', () => {
    const kinds: Task[] = [
      { kind: 'hash', paths: [A], algorithm: 'md5' },
      { kind: 'reveal', path: A },
      { kind: 'open', path: A },
    ];
    expect(kinds.map(isFileOperation)).toEqual([false, false, false]);
  });

  it('движок синхронизации не меняет признака файловой операции', () => {
    expect(isFileOperation({
      kind: 'sync',
      source: '/tmp/pkg',
      destination: '/tmp/dst',
      delete: true,
      engine: 'tar_pipe',
      checksum: true,
    })).toBe(true);
  });
});

describe('captureSnapshot', () => {
  it('отметка собирается в снимок каталога, а пустая отметка — нет', () => {
    expect(captureSnapshot('/tmp/pkg', [A, B], null)).toEqual({ dir: '/tmp/pkg', paths: [A, B], scope: null });
    expect(captureSnapshot('/tmp/pkg', [], null)).toBeNull();
  });

  it('объявленная область без путей остаётся снимком', () => {
    const saved = scope({ total: 12 });
    expect(captureSnapshot('/tmp/pkg', [], saved)).toEqual({ dir: '/tmp/pkg', paths: [], scope: saved });
  });

  it('снимок держит копию списка, а не чужой массив', () => {
    const paths = [A, B];
    const saved = captureSnapshot('/tmp/pkg', paths, null);
    expect(saved?.paths).not.toBe(paths);
    paths.push(C);
    expect(saved?.paths).toEqual([A, B]);
  });

  it('пустой каталог снимком не становится: отметка без списка не восстановима', () => {
    expect(captureSnapshot('', [A], null)).toBeNull();
    expect(captureSnapshot('', [], scope())).toBeNull();
  });

  it('повтор пути в отметке складывается в один', () => {
    expect(captureSnapshot('/tmp/pkg', [A, A, B], null)?.paths).toEqual([A, B]);
  });

  it('множество входит в снимок в своём порядке', () => {
    expect(captureSnapshot('/tmp/pkg', new Set([B, A]), null)?.paths).toEqual([B, A]);
  });
});

describe('planRestore', () => {
  it('отсутствие снимка читается отказом none', () => {
    expect(planRestore(null, live())).toEqual({ ok: false, reason: 'none', liveDir: '/tmp/pkg' });
  });

  it('снимок из другого каталога отказывает, даже если пути совпадают', () => {
    expect(planRestore(captureSnapshot('/tmp/other', [A, B], null), live())).toEqual({
      ok: false,
      reason: 'other-dir',
      snapshotDir: '/tmp/other',
      liveDir: '/tmp/pkg',
      snapshotPaths: 2,
    });
  });

  it('ни одного пути снимка на странице — отказ off-page по размеру снимка', () => {
    expect(planRestore(captureSnapshot('/tmp/pkg', [C], null), live())).toEqual({
      ok: false,
      reason: 'off-page',
      snapshotDir: '/tmp/pkg',
      liveDir: '/tmp/pkg',
      snapshotPaths: 1,
    });
  });

  it('область без путей восстанавливается, и отказа по странице при этом нет', () => {
    const saved = captureSnapshot('/tmp/pkg', [], scope());
    expect(planRestore(saved, live())).toEqual({
      ok: true,
      paths: [],
      restored: 0,
      dropped: 0,
      scope: saved?.scope ?? null,
      scopeDropped: false,
      pageRows: 2,
    });
  });

  it('пересечение идёт в порядке снимка, а не страницы', () => {
    const plan = planRestore(captureSnapshot('/tmp/pkg', [B, A], null), live());
    expect(plan.ok && plan.paths).toEqual([B, A]);
  });

  it('пути вне страницы считаются отдельно от восстановленных', () => {
    expect(planRestore(captureSnapshot('/tmp/pkg', [A, C, B], null), live())).toMatchObject({
      ok: true,
      restored: 2,
      dropped: 1,
      pageRows: 2,
    });
  });

  it('изменённый фильтр не возвращает объявленную область, но пути остаются', () => {
    expect(planRestore(captureSnapshot('/tmp/pkg', [A], scope({ query: '.log' })), live())).toMatchObject({
      ok: true,
      paths: [A],
      scope: null,
      scopeDropped: true,
    });
  });

  it('смена признака скрытых файлов тоже снимает область', () => {
    expect(planRestore(captureSnapshot('/tmp/pkg', [A], scope({ showHidden: true })), live())).toMatchObject({
      ok: true,
      scope: null,
      scopeDropped: true,
    });
  });

  it('область возвращается вместе с путями при живых условиях', () => {
    const saved = captureSnapshot('/tmp/pkg', [A], scope({ query: '.txt' }));
    expect(planRestore(saved, live({ query: '.txt' }))).toMatchObject({
      ok: true,
      paths: [A],
      scope: saved?.scope ?? null,
      scopeDropped: false,
    });
  });

  it('пустая страница отказывает по снимку, даже когда область была', () => {
    expect(planRestore(captureSnapshot('/tmp/pkg', [A], scope()), live({ pagePaths: [] }))).toMatchObject({
      ok: false,
      reason: 'off-page',
      snapshotPaths: 1,
    });
  });

  it('чужой каталог отказывает раньше, чем кончается страница', () => {
    expect(planRestore(captureSnapshot('/tmp/other', [C], null), live({ pagePaths: [] }))).toMatchObject({
      ok: false,
      reason: 'other-dir',
    });
  });
});

describe('saveSnapshotLog', () => {
  it('автоматический снимок не просит строки журнала ни при каком входе', () => {
    expect(saveSnapshotLog(captureSnapshot('/tmp/pkg', [A], null), 'auto')).toBeNull();
    expect(saveSnapshotLog(null, 'auto')).toBeNull();
  });

  it('пустая явная команда называется отказом с уровнем warning', () => {
    expect(saveSnapshotLog(null, 'menu')).toEqual({
      text: 'Выделение: сохранять нечего — объекты не отмечены',
      level: 'warning',
    });
  });

  it('явное сохранение называет число объектов и область отдельной фразой', () => {
    expect(saveSnapshotLog(captureSnapshot('/tmp/pkg', [A, B], null), 'menu')).toEqual({
      text: 'Выделение: сохранено 2 объекта',
      level: 'info',
    });
    expect(saveSnapshotLog(captureSnapshot('/tmp/pkg', [A], scope()), 'menu')).toEqual({
      text: 'Выделение: сохранено 1 объект, включая объявленную область',
      level: 'info',
    });
  });
});

describe('restoreLog', () => {
  it('отказ без снимка читается текстом и уровнем', () => {
    expect(restoreLog(planRestore(null, live()))).toEqual({
      text: 'Выделение: восстанавливать нечего — снимка нет',
      level: 'warning',
    });
  });

  it('отказ по другому каталогу называет оба пути', () => {
    expect(restoreLog(planRestore(captureSnapshot('/tmp/other', [A], null), live()))).toEqual({
      text: 'Выделение: снимок из другого каталога (/tmp/other), в списке (/tmp/pkg) восстановление невозможно',
      level: 'warning',
    });
  });

  it('отказ по странице называет размер снимка', () => {
    expect(restoreLog(planRestore(captureSnapshot('/tmp/pkg', [C], null), live()))).toEqual({
      text: 'Выделение: ни одного объекта из снимка нет на загруженной странице (снимок: 1 объект)',
      level: 'warning',
    });
  });

  it('успех печатает восстановленные объекты и строки страницы', () => {
    expect(restoreLog(planRestore(captureSnapshot('/tmp/pkg', [A], null), live()))).toEqual({
      text: 'Выделение: восстановлено 1 объект из 2 строк',
      level: 'info',
    });
  });

  it('сброшенные пути добавляются к строке отдельным числом', () => {
    expect(restoreLog(planRestore(captureSnapshot('/tmp/pkg', [A, C], null), live()))).toEqual({
      text: 'Выделение: восстановлено 1 объект из 2 строк · вне страницы 1 объект',
      level: 'info',
    });
  });

  it('возврат и отказ объявленной области подписаны разными фразами', () => {
    const restored = planRestore(captureSnapshot('/tmp/pkg', [A], scope()), live());
    expect(restoreLog(restored)).toEqual({
      text: 'Выделение: восстановлено 1 объект из 2 строк · объявленная область возвращена',
      level: 'info',
    });
    const dropped = planRestore(captureSnapshot('/tmp/pkg', [A], scope({ query: '.log' })), live());
    expect(restoreLog(dropped)).toEqual({
      text: 'Выделение: восстановлено 1 объект из 2 строк · область не возвращена: условия фильтра изменились',
      level: 'info',
    });
  });

  it('пустой набор путей с живой областью печатает нуль восстановленных', () => {
    expect(restoreLog(planRestore(captureSnapshot('/tmp/pkg', [], scope()), live()))).toEqual({
      text: 'Выделение: восстановлено 0 объектов из 2 строк · объявленная область возвращена',
      level: 'info',
    });
  });
});

describe('подпись панели', () => {
  // Слоёв у строк журнала два: тексты собирает этот модуль, а панель обязана звать
  // его, а не печатать свою формулировку. Проверка читает исходник строками
  // (тот же приём, что `frontend_space_stream_matches_backend_event`), иначе мутант
  // «панель печатает «Выделение: …» сама» прошёл бы зелёным во всех тестах поведения.
  it('панель подписывает строки этим слоем и не печатает их сама', () => {
    const panel = readFilePanel();
    expect(panel).toContain("} from '../lib/savedSelection';");
    expect(panel).toContain('captureSnapshot(currentPathRef.current, selectedPaths, selectionScope)');
    expect(panel).toContain('saveSnapshotLog(snapshot, source)');
    expect(panel).toContain('restoreLog(plan)');
    expect(panel).not.toMatch(/['"`]Выделение: /);
  });

  it('обе команды и клавиша входят в один канал панели', () => {
    const panel = readFilePanel();
    expect(panel).toContain("command.kind === 'save-selection'");
    expect(panel).toContain("command.kind === 'auto-save-selection'");
    expect(panel).toContain("command.kind === 'restore-selection'");
    // #350: панель больше не называет код клавиши сама — таблица сочетаний живёт в
    // `numpadSelection.ts`, поэтому сверка идёт по обоим слоям.
    expect(panel).toContain('numpadSelectionAction(event)');
    expect(readNumpadLayer()).toContain("case 'NumpadDivide'");
    expect(panel).toContain("saveSelection('menu')");
    expect(panel).toContain("saveSelection('auto')");
  });

  // Поля входа `planRestore` читаются блоком колбэка, а не всем файлом:
  // `query: queryRef.current,` встречается и в загрузке страницы, поэтому проверка
  // по всему исходнику не увидела бы подмену в восстановлении (класс Этапа 201 —
  // ожидаемое значение читается из того же места, что и проверяемое).
  it('восстановление спрашивает каталог, условия фильтра и строки страницы', () => {
    const panel = readFilePanel();
    const from = panel.indexOf('const restoreSelection = useCallback');
    const to = panel.indexOf('const applyFilterPreset');
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const block = panel.slice(from, to);
    expect(block).toContain('dir: currentPathRef.current,');
    expect(block).toContain('query: queryRef.current,');
    expect(block).toContain('showHidden: showHiddenRef.current,');
    expect(block).toContain('pagePaths: entries.map((entry) => entry.path),');
  });
});
