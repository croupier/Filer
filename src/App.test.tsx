import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { WORKSPACE_KEY, type TabLock } from './lib/workspace';
import { DEFAULT_LAYOUT, loadLayout, saveLayout } from './lib/layout';
import { monitorKey, type MonitorRect, type WindowGeometry } from './lib/windowState';
import { LIMITS_KEY } from './lib/jobLimits';
import { DEFAULT_SETTINGS, SETTINGS_KEY } from './lib/settings';
import type { ColumnKey, ColumnWidths } from './lib/columns';
import type { HexWidth } from './lib/hexdump';
import { PRESET_KEY } from './lib/searchPresets';
import { MARK_PRESET_KEY, type MarkPreset } from './lib/markGroupPresets';
import type { MarkGroupDraft } from './lib/markGroup';

const mocks = vi.hoisted(() => ({
  expandSelection: vi.fn(),
  findLeftoverArtifacts: vi.fn(),
  checkTransferCapacity: vi.fn(),
  compareDirectories: vi.fn(),
  // WINSCP 1.5: домашняя папка площадки — системный вызов; подстановка нужна, чтобы
  // отказ и успех различались без демо-таймеров.
  knownDirectory: vi.fn(),
  // WINSCP 1.7: запуск внешнего клиента — системный вызов. Без подстановки проверка видела бы
  // только демо-отказ слоя `files.ts`, а не аргументы, которые приложение собрало из настройки.
  openSshClient: vi.fn(),
  prepareTransfer: vi.fn(),
  prepareRename: vi.fn(),
  prepareCreate: vi.fn(),
  runTask: vi.fn(),
  syncPlan: vi.fn(),
  readPreviewBytes: vi.fn(),
  // Строка 3.2 (шаг #331 (а)): занятость каталога — отдельный обход со снятием,
  // и оба входа нужно видеть: запрос с id и снятие этого id на шаге курсора.
  directoryFootprint: vi.fn(),
  cancelDirectoryFootprint: vi.fn(),
  // TC 1.11: подсчёт занятого места — запрос со снятием плюс поток строк. Проверке
  // видны все три входа: какие пути ушли, что закрытие диалога сняло обход, и как
  // строки потока легли в список.
  selectionFootprint: vi.fn(),
  cancelSelectionFootprint: vi.fn(),
  subscribeToSpaceProgress: vi.fn(),
  // TC 1.12: сверка сумм — те же три входа, что у подсчёта места: какие строки ушли
  // на площадку, сняло ли закрытие окна чтение, и как строки потока легли в список.
  verifyChecksums: vi.fn(),
  cancelVerifyChecksums: vi.fn(),
  subscribeToVerifyProgress: vi.fn(),
  // TC 1.12 («Создать список сумм»): те же три входа, что у сверки, плюс запись готового
  // текста. Проверке видно, что ушло на площадку, сняло ли закрытие окна чтение, каким
  // текстом записался список и спросило ли приложение согласие поверх занятого имени.
  buildChecksumLists: vi.fn(),
  cancelBuildChecksumLists: vi.fn(),
  subscribeToBuildProgress: vi.fn(),
  saveChecksumList: vi.fn(),
  // Занятость имени списка спрашивается до чтения дисков: подстановка нужна, чтобы
  // «файла нет» и «файл есть» различались без живой площадки.
  refreshObject: vi.fn(),
  // Строка 3.7 (заказ 07.12): закрытие окна — системный вызов, и оба его входа нужно
  // видеть: отказ в демо-режиме и принятое командой оболочкой окно.
  isTauri: vi.fn(),
  closeAppWindow: vi.fn(),
  destroyAppWindow: vi.fn(),
  onAppCloseRequested: vi.fn(),
  // Строка 3.2 (шаг #331 (г) шаг 2): кадр окна — системный вызов в обе стороны, и порядок
  // «снял → подогнал → поставил» проверка видит по отдельному списку.
  captureWindowFrame: vi.fn(),
  applyWindowFrame: vi.fn(),
  jobs: vi.fn(),
  cancel: vi.fn(),
  // Порядок системных вызовов значим: отмена обязана уйти до уничтожения окна.
  seq: [] as string[],
}));

vi.mock('./lib/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/files')>();
  return {
    ...actual,
    isTauri: () => mocks.isTauri(),
    closeAppWindow: mocks.closeAppWindow,
    destroyAppWindow: mocks.destroyAppWindow,
    onAppCloseRequested: mocks.onAppCloseRequested,
    captureWindowFrame: mocks.captureWindowFrame,
    applyWindowFrame: mocks.applyWindowFrame,
    expandSelection: mocks.expandSelection,
    findLeftoverArtifacts: mocks.findLeftoverArtifacts,
    checkTransferCapacity: mocks.checkTransferCapacity,
    compareDirectories: mocks.compareDirectories,
    knownDirectory: mocks.knownDirectory,
    openSshClient: mocks.openSshClient,
    prepareTransfer: mocks.prepareTransfer,
    prepareRename: mocks.prepareRename,
    prepareCreate: mocks.prepareCreate,
    readPreviewBytes: mocks.readPreviewBytes,
    directoryFootprint: mocks.directoryFootprint,
    cancelDirectoryFootprint: mocks.cancelDirectoryFootprint,
    selectionFootprint: mocks.selectionFootprint,
    cancelSelectionFootprint: mocks.cancelSelectionFootprint,
    subscribeToSpaceProgress: mocks.subscribeToSpaceProgress,
    verifyChecksums: mocks.verifyChecksums,
    cancelVerifyChecksums: mocks.cancelVerifyChecksums,
    subscribeToVerifyProgress: mocks.subscribeToVerifyProgress,
    // TC 1.12: расчёт списка и его запись — системные вызовы. Без подмены приложение
    // ушло бы в демо-отказ, и проверки видели бы его, а не поток и запись.
    buildChecksumLists: mocks.buildChecksumLists,
    cancelBuildChecksumLists: mocks.cancelBuildChecksumLists,
    subscribeToBuildProgress: mocks.subscribeToBuildProgress,
    saveChecksumList: mocks.saveChecksumList,
    refreshObject: mocks.refreshObject,
  };
});

vi.mock('./lib/jobs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/jobs')>();
  return { ...actual, runTask: mocks.runTask, syncPlan: mocks.syncPlan };
});

vi.mock('./lib/useJobs', () => ({
  // Список задач подаётся проверке: страж выхода читает его, а не выводит сам.
  useJobs: () => ({
    jobs: mocks.jobs(),
    activeJob: null,
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: mocks.cancel,
    finishFile: vi.fn(),
  }),
}));

vi.mock('./components/FilePanel', () => ({
  FilePanel: ({ side, active, hidden, onSelectionChange, compare, panelCommand, initialVisits, initialLocks, editorProgram, columnKeys, onTabsChange, selectedOnly, onSelectedOnlyChange, cmdHistory, onCommandHistory, onCommandHistoryDrop, columnWidths, onColumnWidth, hexWidth, onHexWidth, onCursorChange, onTransferEntries, showTabLockMark, tabLockReturnOnSwitch, sessionColors, onSessionColor, markPresets, onSaveMarkPreset, onDeleteMarkPreset }: {
    side: 'left' | 'right';
    active: boolean;
    hidden: boolean;
    onSelectionChange: (side: 'left' | 'right', selection: unknown) => void;
    compare?: { data: { root: string }; token: number; deep: boolean; hideSame: boolean };
    panelCommand?: { side: 'left' | 'right'; kind: string; token: number; path?: string };
    initialVisits?: ({ path: string; visits: number }[] | null)[];
    /// TC 2.7, #232: замок вкладки переживает перезапуск тем же слоем хранилища,
    /// что и журналы, поэтому он читается позицией рядом с путём.
    initialLocks?: (TabLock | null)[];
    editorProgram?: string;
    columnKeys?: ColumnKey[] | null;
    onTabsChange?: (
      side: 'left' | 'right',
      tabs: {
        path: string;
        active: boolean;
        visits?: { path: string; visits: number }[];
        lock?: TabLock | null;
      }[],
    ) => void;
    selectedOnly?: boolean;
    onSelectedOnlyChange?: (next: boolean) => void;
    cmdHistory?: string[];
    onCommandHistory?: (line: string) => void;
    onCommandHistoryDrop?: (at: number) => void;
    columnWidths?: ColumnWidths | null;
    onColumnWidth?: (side: 'left' | 'right', key: ColumnKey, px: number | null) => void;
    hexWidth?: HexWidth;
    onHexWidth?: (width: HexWidth) => void;
    /// TC 2.7, #332 (а): панель рисует знак по настройке, приложение обязано
    /// передать её обеим сторонам — значение видно атрибутом ряда.
    showTabLockMark?: boolean;
    tabLockReturnOnSwitch?: boolean;
    /// WINSCP 1.6, «Session color»: приложение держит карту цветов, а панель решает,
    /// красить ли её — сюда приходит вся карта, и вызов возврата относится к этой панели.
    sessionColors?: Record<string, string>;
    onSessionColor?: (path: string, id: string | null) => void;
    /// TC 3.2, #331 шаг 1: курсор живёт в списке панели, а док — в сетке приложения,
    /// поэтому проверка ставит курсор вызовом того же обработчика.
    onCursorChange?: (
      side: 'left' | 'right',
      entry: { name: string; path: string; size: number | null; isDir: boolean; remote: boolean } | null,
    ) => void;
    /// TC 1.6, #254 (г): внутренний drop отдаёт приложению строки вместе со скоупом
    /// «выделен весь каталог» — здесь панель замокана, поэтому вызов ставится кнопкой.
    onTransferEntries?: (
      entries: unknown[], destination: string, move: boolean, scope?: unknown,
    ) => void;
    /// TC 1.5, #347 (в): наборы условий держит приложение — панель получает список и
    /// отдаёт сохранение со снятием.
    markPresets?: MarkPreset[];
    onSaveMarkPreset?: (name: string, draft: MarkGroupDraft) => void;
    onDeleteMarkPreset?: (id: string, name: string) => void;
  }) => (
    <div
      data-panel={side}
      data-file-panel={side}
      data-active={String(active)}
      data-hidden={String(Boolean(hidden))}
      data-editor-program={editorProgram ?? null}
      data-column-keys={columnKeys ? JSON.stringify(columnKeys) : ''}
      data-initial-visits={initialVisits ? JSON.stringify(initialVisits) : undefined}
      data-initial-locks={initialLocks ? JSON.stringify(initialLocks) : undefined}
      data-command={panelCommand ? `${panelCommand.side}:${panelCommand.kind}:${panelCommand.token}` : undefined}
      // WINSCP 1.5: переходам «Перейти» важен целевой путь, а не только сторона и род команды.
      data-command-path={panelCommand?.path ?? ''}
      data-compare={compare ? `${compare.token}:${compare.data.root}` : undefined}
      data-compare-mode={compare ? `${compare.deep ? 'deep' : 'flat'}:${compare.hideSame ? 'hidden' : 'shown'}` : undefined}
      data-selected-only={selectedOnly ? 'on' : 'off'}
      data-cmd-history={JSON.stringify(cmdHistory ?? [])}
      data-column-widths={JSON.stringify(columnWidths ?? null)}
      data-hex-width={String(hexWidth ?? null)}
      data-show-tab-lock-mark={showTabLockMark === false ? 'off' : 'on'}
      data-tab-lock-return={tabLockReturnOnSwitch === false ? 'manual' : 'auto'}
      data-session-colors={JSON.stringify(sessionColors ?? null)}
      // TC 1.5, #347 (в): список наборов держит приложение, панель только рисует полосу.
      data-mark-presets={JSON.stringify(markPresets ?? null)}
    >
      {/* TC 3.2, #331 (б): приложение переносит фокус по селектору списка панели, поэтому
          мок обязан отдавать тот же якорь — без него перенос фокуса не проверяем. Поле
          нужно той же проверке: `Tab` в поле остаётся переходом по контролам. */}
      <div data-panel-focus tabIndex={0} />
      <input data-panel-field readOnly aria-label={`Поле панели ${side}`} />
      {/* Кнопка отдаёт строку в общий список: проверка видит, что правая панель
          получает тот же список, а не свой собственный. */}
      <button type="button" onClick={() => onCommandHistory?.('net use')}>
        Записать команду {side}
      </button>
      <button type="button" onClick={() => onCommandHistoryDrop?.(0)}>
        Убрать команду {side}
      </button>
      {/* TC 1.5, #347 (в): окно группы живёт в панели, а хранилище наборов — за
          приложением, поэтому сохранение и снятие ставятся кнопками мока. */}
      <button
        type="button"
        onClick={() => onSaveMarkPreset?.('Логи', {
          kind: 'files', minSize: '2', maxSize: '', sizeUnit: 'mib',
          modifiedAfter: '', modifiedBefore: '', hidden: 'any', readOnly: 'any',
        })}
      >
        Сохранить набор {side}
      </button>
      <button
        type="button"
        onClick={() => onSaveMarkPreset?.('Логи второй', {
          kind: 'any', minSize: '5', maxSize: '', sizeUnit: 'mib',
          modifiedAfter: '', modifiedBefore: '', hidden: 'any', readOnly: 'any',
        })}
      >
        Сохранить набор с другим именем {side}
      </button>
      <button
        type="button"
        onClick={() => onSaveMarkPreset?.('Логи без условий', {
          kind: 'any', minSize: '', maxSize: '', sizeUnit: 'mib',
          modifiedAfter: '', modifiedBefore: '', hidden: 'any', readOnly: 'any',
        })}
      >
        Сохранить набор без условий {side}
      </button>
      <button
        type="button"
        onClick={() => onSaveMarkPreset?.('   ', {
          kind: 'any', minSize: '7', maxSize: '', sizeUnit: 'mib',
          modifiedAfter: '', modifiedBefore: '', hidden: 'any', readOnly: 'any',
        })}
      >
        Сохранить набор без имени {side}
      </button>
      <button
        type="button"
        onClick={() => onDeleteMarkPreset?.(markPresets?.[0]?.id ?? 'p-нет', markPresets?.[0]?.name ?? 'чужой')}
      >
        Удалить первый набор {side}
      </button>
      {/* TC 3.6, #252 (б): жест мыши живёт в панели, здесь панель замокана,
          поэтому ширина приходит вызовом обработчика с той же стороной. */}
      <button type="button" onClick={() => onColumnWidth?.(side, 'size', 150)}>
        Придвинуть колонку {side}
      </button>
      <button type="button" onClick={() => onColumnWidth?.(side, 'size', null)}>
        Вернуть ширину {side}
      </button>
      {/* TC 3.1, #253 (в) шаг 2: кнопки ширины живут в окне, а решение о
          хранении — за приложением, поэтому здесь панель замокана и ширина
          приходит вызовом того же обработчика. */}
      <button type="button" onClick={() => onHexWidth?.(side === 'left' ? 24 : 32)}>
        Сузить hex-строку {side}
      </button>
      <button
        type="button"
        onClick={() => onTabsChange?.(side, [
          { path: '/tmp/src', active: true, visits: [{ path: '/tmp/src', visits: 7 }] },
        ])}
      >
        Отдать журнал
      </button>
      {/* TC 2.7, #232: закрепление не меняет ни путей, ни журналов — проверка
          роста хранилища строится тем же вызовом, но с полем замка. */}
      <button
        type="button"
        onClick={() => onTabsChange?.(side, [
          { path: '/tmp/src', active: true, lock: { mode: 'keep' } },
        ])}
      >
        Отдать замок
      </button>
      <button
        type="button"
        onClick={() => onTabsChange?.(side, [
          { path: '/tmp/src', active: true, lock: { mode: 'revert', root: '/tmp/2026' } },
        ])}
      >
        Отдать мягкий замок
      </button>
      <button
        type="button"
        onClick={() => onTabsChange?.(side, [
          // Форма совпадает с отдачей панели: снятый замок — отсутствие поля, а не
          // `null` (тот же приём, что у пустого журнала).
          { path: '/tmp/src', active: true },
        ])}
      >
        Снять замок
      </button>
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? {
              path: '/tmp/src',
              entries: [{
                name: 'a.txt', path: '/tmp/src/a.txt', isDir: false, size: 1, modified: 1,
                readOnly: false, hidden: false, extension: 'txt', unavailable: false,
              }],
              scope: { query: '', showHidden: true, total: 2 },
            }
          : { path: '/tmp/dst', entries: [] })}
      >
        {side === 'left' ? 'Выделить всё слева' : 'Открыть правый приёмник'}
      </button>
      {/* WINSCP 1.5: «Перейти» считает доступность и цель по живому пути панели, поэтому
          проверке нужны сторона в SSH и сторона в корне — здесь панель замокана. */}
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? { path: 'macmini:/tmp/x', entries: [] }
          : { path: '/tmp/dst', entries: [] })}
      >
        Открыть удалённый каталог {side}
      </button>
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? { path: '/', entries: [] }
          : { path: '/tmp/dst', entries: [] })}
      >
        Открыть корень {side}
      </button>
      {/* WINSCP 1.6: карта приходит панели целиком, а решение о записи и отказ — за приложением,
          поэтому цвет отдаётся вызовом того же обработчика, что и пункт подменю в живой панели. */}
      <button
        type="button"
        onClick={() => onSessionColor?.(side === 'left' ? '/tmp/src' : 'macmini:/var/log', 'red')}
      >
        Покрасить {side}
      </button>
      <button
        type="button"
        onClick={() => onSessionColor?.(side === 'left' ? '/tmp/src' : 'macmini:/var/log', null)}
      >
        Снять цвет {side}
      </button>
      <button
        type="button"
        onClick={() => onSessionColor?.('tmp/относительный', 'red')}
      >
        Покрасить без подписи {side}
      </button>
      {/* WINSCP 1.9: зеркалирование считает шаг по паре «прежний путь → новый», а живой список
          замоканной панели его не даёт, поэтому спуск и прыжок приходят кнопками. */}
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? { path: '/tmp/src/deep', entries: [] }
          : { path: '/tmp/dst/deep', entries: [] })}
      >
        Войти в подкаталог {side}
      </button>
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? { path: '/var/log', entries: [] }
          : { path: '/tmp/other', entries: [] })}
      >
        Прыгнуть в другой раздел {side}
      </button>
      {/* WINSCP 1.9: пара «ведущая в спуске · приёмник в своём корне» нужна отказу на потолке —
          подъёма из корня панель не знает, и режим обязан назвать это, а не послать пустую команду. */}
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? { path: '/tmp/src/deep', entries: [] }
          : { path: '/', entries: [] })}
      >
        Вести спуском, приёмник в корень {side}
      </button>
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? {
              path: '/tmp/src',
              entries: [{
                name: 'tree', path: '/tmp/src/tree', isDir: true, size: null, modified: 1,
                readOnly: false, hidden: false, extension: null, unavailable: false,
              }],
              scope: { query: '', showHidden: true, total: 1 },
            }
          : { path: '/tmp/dst', entries: [] })}
      >
        {side === 'left' ? 'Выделить каталог слева' : 'Открыть правый приёмник для каталога'}
      </button>
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? {
              path: '/tmp/src',
              entries: [{
                name: 'a.txt', path: '/tmp/src/a.txt', isDir: false, size: 1, modified: 1,
                readOnly: false, hidden: false, extension: 'txt', unavailable: false,
              }],
            }
          : { path: '/tmp/dst', entries: [] })}
      >
        {side === 'left' ? 'Выделить один файл слева' : 'Открыть правый приёмник для файла'}
      </button>
      <button
        type="button"
        onClick={() => onSelectionChange(side, side === 'left'
          ? {
              path: '/tmp/src',
              entries: [{
                name: 'x.txt', path: '/tmp/src/one/x.txt', isDir: false, size: 1, modified: 1,
                readOnly: false, hidden: false, extension: 'txt', unavailable: false,
              }, {
                name: 'y.txt', path: '/tmp/src/two/y.txt', isDir: false, size: 2, modified: 1,
                readOnly: false, hidden: false, extension: 'txt', unavailable: false,
              }],
            }
          : {
              path: '/tmp/dst',
              entries: [{
                name: 'one', path: '/tmp/dst/one', isDir: true, size: null, modified: 1,
                readOnly: false, hidden: false, extension: null, unavailable: false,
              }, {
                name: 'two', path: '/tmp/dst/two', isDir: true, size: null, modified: 1,
                readOnly: false, hidden: false, extension: null, unavailable: false,
              }],
            })}
      >
        {side === 'left' ? 'Выделить объекты из подкаталогов слева' : 'Выделить две папки справа'}
      </button>
      {/* TC 1.6: кнопка плашки обязана выйти из режима своей панели, даже когда
          активной стала другая, — проверка берёт ровно этот вызов. */}
      <button type="button" onClick={() => onSelectedOnlyChange?.(false)}>
        {side === 'left' ? 'Выйти из режима слева' : 'Выйти из режима справа'}
      </button>
      {/* TC 3.2, #331 шаг 1: панель отдаёт наверх строку под курсором. Здесь её состояния:
          читаемый файл, другой файл для шага, каталог и удалённый путь. Плюс снятие —
          список мог опустеть. */}
      <button
        type="button"
        onClick={() => onCursorChange?.(side, {
          name: 'a.txt', path: `/tmp/${side}/a.txt`, size: 12, isDir: false, remote: false,
        })}
      >
        Курсор на файл {side}
      </button>
      <button
        type="button"
        onClick={() => onCursorChange?.(side, {
          name: 'b.txt', path: `/tmp/${side}/b.txt`, size: 7, isDir: false, remote: false,
        })}
      >
        Курсор на другой файл {side}
      </button>
      <button
        type="button"
        onClick={() => onCursorChange?.(side, {
          name: 'docs', path: `/tmp/${side}/docs`, size: null, isDir: true, remote: false,
        })}
      >
        Курсор на каталог {side}
      </button>
      {/* Шаг #331 (а): второй локальный каталог нужен ради позднего ответа прежнего
          обхода — под файлом его показывать негде, и проверка его не поймала бы. */}
      <button
        type="button"
        onClick={() => onCursorChange?.(side, {
          name: 'videos', path: `/tmp/${side}/videos`, size: null, isDir: true, remote: false,
        })}
      >
        Курсор на другой каталог {side}
      </button>
      <button
        type="button"
        onClick={() => onCursorChange?.(side, {
          name: 'onhost.txt', path: 'mac:/tmp/onhost.txt', size: 5, isDir: false, remote: true,
        })}
      >
        Курсор на удалённый {side}
      </button>
      {/* Шаг #331 (а): удалённый каталог — отдельный случай, локальный обход к нему
          неприменим, и проверка обязана отличить его от локальной папки. */}
      <button
        type="button"
        onClick={() => onCursorChange?.(side, {
          name: 'share', path: 'mac:/tmp/share', size: null, isDir: true, remote: true,
        })}
      >
        Курсор на удалённый каталог {side}
      </button>
      <button type="button" onClick={() => onCursorChange?.(side, null)}>
        Снять курсор {side}
      </button>
      {/* TC 1.6, #254 (г): та же сигнатура, что у обработчика drop панели. */}
      <button
        type="button"
        onClick={() => onTransferEntries?.(
          [{
            name: 'a.txt', path: '/tmp/src/a.txt', isDir: false, size: 1, modified: 1,
            readOnly: false, hidden: false, extension: 'txt', unavailable: false,
          }],
          '/tmp/dst',
          false,
          { path: '/tmp/src', query: '', showHidden: true, total: 2 },
        )}
      >
        Перетащить весь каталог {side}
      </button>
      <button
        type="button"
        onClick={() => onTransferEntries?.(
          [{
            name: 'a.txt', path: '/tmp/src/a.txt', isDir: false, size: 1, modified: 1,
            readOnly: false, hidden: false, extension: 'txt', unavailable: false,
          }],
          '/tmp/dst',
          false,
        )}
      >
        Перетащить страницу {side}
      </button>
      {/* Порог развёртки: отмеченное влезает в отданные строки — backend не нужен. */}
      <button
        type="button"
        onClick={() => onTransferEntries?.(
          [{
            name: 'a.txt', path: '/tmp/src/a.txt', isDir: false, size: 1, modified: 1,
            readOnly: false, hidden: false, extension: 'txt', unavailable: false,
          }],
          '/tmp/dst',
          false,
          { path: '/tmp/src', query: '', showHidden: true, total: 1 },
        )}
      >
        Перетащить отметку страницы {side}
      </button>
    </div>
  ),
}));

vi.mock('./components/Toolbar', () => ({ Toolbar: () => null }));

// Меню замокано «в пустоту» было до этой строки: ветки `handleMenuAction` оставались
// недостижимыми для проверок. Кнопки ниже зовут тот же `onAction`, что и настоящий
// `MenuSurface`, и показывают состояние, которое App передаёт в меню.
vi.mock('./components/MenuBar', () => ({
  MenuBar: ({
    onAction,
    compareActive,
    compareHideSame,
    orientation,
    selectedOnly,
    quickView,
    quickWindow,
    quickViewWidth,
    quickViewWidthSaved,
    windowGeometryCount,
    syncBrowse,
  }: {
    onAction: (action: string, path: string[]) => void;
    compareActive?: boolean;
    compareHideSame?: boolean;
    orientation?: string;
    selectedOnly?: boolean;
    quickView?: boolean;
    quickWindow?: boolean;
    quickViewWidth?: number | null;
    quickViewWidthSaved?: number | null;
    windowGeometryCount?: number;
    // WINSCP 1.9: флажок пункта — единственное наблюдаемое состояние режима, и проверка обязана
    // видеть, что приложение передаёт ему именно настройку, а не локальный флаг мока.
    syncBrowse?: boolean;
  }) => (
    <div
      data-menu={compareActive ? 'active' : 'idle'}
      data-menu-hide={compareHideSame ? 'hidden' : 'shown'}
      data-menu-orientation={orientation ?? 'none'}
      data-menu-selected-only={selectedOnly ? 'on' : 'off'}
      data-menu-quick-view={quickView ? 'on' : 'off'}
      data-menu-quick-window={quickWindow ? 'on' : 'off'}
      // TC 3.2, #331 (г): живая и сохранённая ширина дока — две величины, и проверка
      // обязана отличить «перетащили» от «сохранено», иначе команда меню могла бы писать
      // в хранилище то, чего пользователь не закреплял.
      data-menu-quick-view-width={quickViewWidth ?? 'panel'}
      data-menu-quick-view-saved={quickViewWidthSaved ?? 'none'}
      // TC 3.2, #331 (г) шаг 2: число сохранённых положений — оно же решает, активен ли
      // пункт «Забыть», поэтому проверка видит его из приложения, а не из мока.
      data-menu-window-geometries={windowGeometryCount ?? 0}
      data-menu-sync-browse={syncBrowse ? 'on' : 'off'}
    >
      {[
        'panel.compare',
        'panel.compareDeep',
        'panel.compareHideSame',
        'panel.compareClear',
        'view.single',
        // Строка 3.7 (заказ 07.12): закрытие активной панели и выход — тоже только
        // меню-входы, ни клавиши, ни плашки у них нет.
        'view.closeActivePanel',
        'file.quit',
        // Возврат к двум панелям нужен той же проверке: закрытие обратимо именно им.
        'view.equal',
        'view.stacked',
        'view.sideBySide',
        // TC 1.6: единственный вход в режим «только выделенные» — меню, клавиши у
        // донора нет, поэтому состояние наблюдаемо только через этот список.
        'view.selectedOnly',
        // TC 3.2, #331 шаг 1: у быстрого просмотра есть и клавиша, и пункт меню;
        // состояние галочки наблюдаемо через `data-menu-quick-view`.
        'view.quickView',
        // TC 3.2, #331 (в): отдельное окно — соседний пункт со своей галочкой.
        'view.quickWindow',
        // TC 3.2, #331 (г): сохранение и снятие ширины дока — у команд нет клавиши, меню
        // единственный вход, поэтому и состояние ширины наблюдаемо только через моки выше.
        'view.saveQuickViewWidth',
        'view.resetQuickViewWidth',
        // TC 3.2, #331 (г) шаг 2: положение и размер окна — тоже только меню-входы.
        'view.saveWindowGeometry',
        'view.forgetWindowGeometries',
        // Справка вызывается только пунктом меню: клавиатурного входа у неё нет,
        // поэтому строки «Горячих клавиш» наблюдаемы через этот же список.
        'help.keys.files',
        'help.keys.navigation',
        // WINSCP 1.5: четыре перехода донорского «Go To» и домашняя папка из «Закладок».
        // Последний нужен отдельной строкой: у двух меню обязан быть один владелец перехода,
        // иначе «Закладки» остались бы с прежним локальным поведением на SSH-панели.
        'goto.parent',
        'goto.root',
        'goto.home',
        'goto.other',
        // WINSCP 1.9: у режима два входа — пункт меню и клавиша Ctrl+Alt+B; флажок наблюдаем
        // через data-menu-sync-browse выше.
        'panel.syncBrowse',
        // WINSCP 1.7: у внешнего клиента тоже два входа, и запуск проверяется обоими.
        'panel.sshClient',
        // TC 1.11: у подсчёта занятого места два входа — клавиша и пункт меню «Файлы»,
        // и оба обязаны привести к одному запросу, поэтому меню проверяется здесь же.
        'file.space',
        // TC 1.12: у сверки сумм два входа — меню «Файлы» и контекстное меню панели,
        // и оба обязаны привести к одному запросу; клавиши у донора нет.
        'file.verifyChecksums',
        // TC 1.12 «Создать список сумм»: метод приходит из действия подменю, и моку
        // нужны ровно те же строки, что печатает `checksumListSubmenu`, — иначе
        // проверка перехода идёт через другой слой (замер 08.12, Этап 197).
        'file.checksumList:md5',
        'file.checksumList:crc32',
        // TC 1.5: четыре команды выделения считаются по загруженной странице, а её
        // знает панель — моку нужны оба входа пункта, чтобы проверка перехода не пошла
        // через другой слой. `all`/`none` стоят рядом как отрицание: они обязаны
        // остаться на собственном канале, а не уехать в команду панели.
        'selection.all',
        'selection.none',
        'selection.invert',
        'selection.by-ext',
        'selection.mark-group',
        'selection.unmark-group',
        // #348: снимок и возврат отметки тоже считаются по странице каталога, и у
        // команды два входа — пункт меню и `Num /`.
        'selection.save',
        'selection.restore',
        // #349: файловая пара ведёт себя как команда с окном — у мока обязаны быть оба
        // id, иначе проверка перехода идёт через другой слой (замер 08.12, Этап 197).
        'selection.save-file',
        'selection.load-file',
        // #348: нужен и не-файловый вход, чтобы отрицание читалось на том же канале:
        // подсчёт суммы диска не меняет, и снимка после него быть не должно.
        'file.hash',
        'bookmark.home',
        // TC 3.6, шаг 2: оба входа в свой набор живут в меню «Вид».
        'panel.columns-custom',
        'settings.columns',
      ].map(
        (action) => (
          <button key={action} type="button" onClick={() => onAction(action, ['Меню', action])}>
            {action}
          </button>
        ),
      )}
    </div>
  ),
}));
// Журнал наблюдаем через строки дока: названный отказ и принятое действие ничем, кроме
// сообщения, не отличаются, а «молчаливое поведение» как раз и ловится этой строкой.
// Уровень входит в `data-log`, чтобы проверка различала `warning` и `error`, а не искала
// подстроку в тексте.
vi.mock('./components/BottomDock', () => ({
  BottomDock: ({ logs }: { logs: { id: number; level: string; message: string }[] }) => (
    <div data-logs>
      {logs.map((entry) => (
        <p key={entry.id} data-log={entry.level}>{entry.message}</p>
      ))}
    </div>
  ),
}));

beforeEach(() => {
  localStorage.clear();
  // Демо-режим по умолчанию: собранное приложение подставляется только проверкам закрытия окна.
  mocks.isTauri.mockReset().mockReturnValue(false);
  mocks.closeAppWindow.mockReset().mockResolvedValue(undefined);
  mocks.seq.length = 0;
  mocks.destroyAppWindow.mockReset().mockImplementation(() => {
    mocks.seq.push('destroy');
    return Promise.resolve();
  });
  mocks.onAppCloseRequested.mockReset().mockResolvedValue(() => {});
  // Кадр окна по умолчанию не снимается: подставленный ответ нужен только прогонарам,
  // которые изображают собранное приложение (`isTauri` тогда тоже поднят).
  mocks.captureWindowFrame.mockReset().mockResolvedValue(null);
  mocks.applyWindowFrame.mockReset().mockResolvedValue(undefined);
  mocks.jobs.mockReset().mockReturnValue([]);
  mocks.cancel.mockReset().mockImplementation((id: string) => {
    mocks.seq.push(`cancel:${id}`);
    return Promise.resolve();
  });
  mocks.findLeftoverArtifacts.mockReset().mockResolvedValue([]);
  // Домашняя папка по умолчанию не найдена: подставить каталог обязана сама проверка,
  // иначе она утверждала бы отказ там, где ожидает переход (замер 08.12, Этап 195).
  mocks.knownDirectory.mockReset().mockResolvedValue(null);
  // WINSCP 1.7: запуск внешнего клиента штатно удачный — отказ подставляет сама проверка,
  // иначе она утверждала бы ошибку там, где ожидает журнал успеха (замер 08.12, Этап 195).
  mocks.openSshClient.mockReset().mockResolvedValue(undefined);
  mocks.expandSelection.mockReset().mockResolvedValue([
    {
      name: 'a.txt', path: '/tmp/src/a.txt', isDir: false, size: 1, modified: 1,
      readOnly: false, hidden: false, extension: 'txt', unavailable: false,
    },
    {
      name: 'b.txt', path: '/tmp/src/b.txt', isDir: false, size: 2, modified: 1,
      readOnly: false, hidden: false, extension: 'txt', unavailable: false,
    },
  ]);
  mocks.prepareTransfer.mockReset().mockResolvedValue({ conflicts: [], blocked: [] });
  mocks.checkTransferCapacity.mockReset().mockResolvedValue({
    requiredBytes: 3,
    availableBytes: 1_000,
    freeInodes: 100,
    estimatedEntries: 2,
    warnings: [],
    blockedReason: null,
  });
  mocks.runTask.mockReset().mockResolvedValue(undefined);
  mocks.prepareRename.mockReset().mockResolvedValue({ exists: false, same: false, compatible: true });
  mocks.prepareCreate.mockReset().mockResolvedValue({ exists: false, compatible: true });
  // Док быстрого просмотра читает тело той же командой, что окно `F3`: вне Tauri она
  // отказывается, и тесты дока обязаны видеть именно этот отказ, пока не подставят байты.
  mocks.readPreviewBytes.mockReset().mockRejectedValue(new Error('В демо-режиме просмотр объекта недоступен'));
  // Занятость каталога док спрашивает отдельной командой: вне Tauri она отказывается
  // тем же текстом, и тесты обязаны видеть отказ, пока не подставят свой ответ.
  mocks.directoryFootprint.mockReset().mockRejectedValue(new Error('В демо-режиме занятое место каталога не измеряется'));
  mocks.cancelDirectoryFootprint.mockReset().mockResolvedValue(false);
  // TC 1.11: подсчёт занятого места выделения — те же три входа и тот же отказ по
  // умолчанию. Поток строк закрыт пустым слушателем, иначе приложение подписано на
  // `undefined` и проверка видит падение подписки вместо поведения диалога.
  mocks.selectionFootprint.mockReset().mockRejectedValue(new Error('В демо-режиме занятое место выделения не измеряется'));
  mocks.cancelSelectionFootprint.mockReset().mockResolvedValue(false);
  mocks.subscribeToSpaceProgress.mockReset().mockResolvedValue(() => {});
  // TC 1.12: тот же отказ по умолчанию — проверка обязана видеть, что приложение
  // зовёт площадку, а не молча показывает пустой список.
  mocks.verifyChecksums.mockReset().mockRejectedValue(new Error('В демо-режиме сверка контрольных сумм недоступна'));
  mocks.cancelVerifyChecksums.mockReset().mockResolvedValue(false);
  mocks.subscribeToVerifyProgress.mockReset().mockResolvedValue(() => {});
  // TC 1.12 («Создать список сумм»): тот же набор отказов по умолчанию — проверка обязана
  // видеть вызов площадки, а не молчаливый пустой диалог. `refreshObject` по умолчанию
  // отвечает «имени нет», иначе каждый прогон начинался бы с вопроса о перезаписи.
  mocks.buildChecksumLists.mockReset().mockRejectedValue(new Error('В демо-режиме расчёт контрольных сумм недоступен'));
  mocks.cancelBuildChecksumLists.mockReset().mockResolvedValue(false);
  mocks.subscribeToBuildProgress.mockReset().mockResolvedValue(() => {});
  mocks.saveChecksumList.mockReset().mockRejectedValue(new Error('В демо-режиме запись списка недоступна'));
  mocks.refreshObject.mockReset().mockResolvedValue(null);
  mocks.syncPlan.mockReset().mockResolvedValue({
    engine: 'rsync',
    entries: [],
    truncated: false,
    added: 1,
    updated: 0,
    deleted: 0,
    extra: 0,
    bytes: 3,
    warnings: [],
    canApply: true,
  });
  mocks.compareDirectories.mockReset().mockResolvedValue({
    left: {
      root: '/tmp/src', rows: [], missing: [], truncated: false,
      counts: { same: 1, onlyHere: 1, newer: 1, older: 0, sizeOnly: 0, conflict: 0, missingThere: 1 },
    },
    right: {
      root: '/tmp/dst', rows: [], missing: [], truncated: false,
      counts: { same: 1, onlyHere: 0, newer: 0, older: 1, sizeOnly: 0, conflict: 0, missingThere: 1 },
    },
    deep: false,
    warnings: ['/tmp/src/locked: отказано в доступе'],
  });
});

/// Кнопка быстрого действия вне диалога: то же имя есть у действия внутри
/// подтверждения, и искать его по всему документу нельзя.
function toolbarAction(name: string) {
  return screen.getByRole('button', { name: (label, element) =>
    element?.getAttribute('aria-label') === name && element?.closest('[role="dialog"]') === null });
}

function submitPrompt(dialogName: string, value?: string) {
  const dialog = screen.getByRole('dialog', { name: dialogName });
  const input = within(dialog).getByRole('textbox');
  if (value !== undefined) fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

function quickAction(name: string) {
  return screen.getByRole('button', { name: (title, element) =>
    element?.getAttribute('aria-label') === name && element?.closest('[role="dialog"]') === null });
}

describe('App selection scope', () => {
  it('разворачивает «Выделить всё» только при копировании и ждёт подтверждения', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    expect(mocks.expandSelection).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));

    await waitFor(() => expect(mocks.expandSelection).toHaveBeenCalledWith('/tmp/src', {
      query: '', showHidden: true, total: 2,
    }));
    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledWith(
      ['/tmp/src/a.txt', '/tmp/src/b.txt'],
      '/tmp/dst',
      false,
      '',
    ));
    expect(mocks.runTask).not.toHaveBeenCalled();

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('2 объекта');
    expect(dialog).toHaveTextContent('Оценка объёма');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Скопировать' }));

    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'copy',
      sources: ['/tmp/src/a.txt', '/tmp/src/b.txt'],
      destination: '/tmp/dst',
      overwrite: false,
      base: '',
      renamed: [],
    }, 'Скопировать: a.txt, b.txt → /tmp/dst'));
  });

  it('спрашивает про структуру каталогов и передаёт базу в пред-проверку и задачу', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));

    // TC 2.3: объекты из разных подкаталогов — вопрос задаётся до пред-проверки,
    // потому что база меняет сами пути приёмника.
    const question = await screen.findByRole('dialog', { name: 'Сохранить структуру каталогов?' });
    expect(mocks.prepareTransfer).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole('button', { name: 'Сохранять подпапки' }));

    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledWith(
      ['/tmp/src/one/x.txt', '/tmp/src/two/y.txt'],
      '/tmp/dst',
      false,
      '/tmp/src',
    ));
    const confirmation = await screen.findByRole('dialog', { name: 'Скопировать?' });
    expect(confirmation).toHaveTextContent('Подпапки источника будут сохранены');
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Скопировать' }));
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'copy',
      sources: ['/tmp/src/one/x.txt', '/tmp/src/two/y.txt'],
      destination: '/tmp/dst',
      overwrite: false,
      base: '/tmp/src',
      renamed: [],
    }, 'Скопировать: x.txt, y.txt → /tmp/dst'));
  });

  it('не спрашивает про структуру, когда объекты лежат в одном каталоге', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить каталог слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));

    expect(await screen.findByRole('dialog', { name: 'Скопировать?' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Сохранить структуру каталогов?' })).toBeNull();
  });

  it('выкладывает копирование во все выделенные папки приёмника', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Выделить две папки справа' }));
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));
    const question = await screen.findByRole('dialog', { name: 'Скопировать во все папки?' });
    expect(question).toHaveTextContent('one, two');
    fireEvent.click(within(question).getByRole('button', { name: 'Во все 2 папки' }));

    // TC 2.3 Multicopy: одна пред-проверка и одна задача на каждый приёмник.
    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledWith(
      ['/tmp/src/a.txt', '/tmp/src/b.txt'],
      '/tmp/dst/two',
      false,
      '',
    ));
    expect(mocks.prepareTransfer).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledTimes(2));
    const tasks = mocks.runTask.mock.calls.map((call) => call[0]);
    expect(tasks.map((task) => task.destination)).toEqual(['/tmp/dst/one', '/tmp/dst/two']);
    expect(tasks.every((task) => task.kind === 'copy' && task.base === '')).toBe(true);
  });

  it('не поднимает второй диалог, пока пред-проверка первой операции не готова', async () => {
    const deferred: { finish?: (value: unknown) => void } = {};
    mocks.prepareTransfer.mockImplementationOnce(
      () => new Promise((resolve) => {
        deferred.finish = resolve;
      }),
    );
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));
    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledTimes(1));

    // Диалога ещё нет, поэтому повторный запуск обязан игнорироваться: иначе
    // две параллельные проверки дали бы два подтверждения одной операции.
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));
    expect(mocks.prepareTransfer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();

    deferred.finish?.({ conflicts: [], blocked: [] });
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Скопировать' }));
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledTimes(1));
  });

  it('предлагает объединение каталогов при move и запускает его после подтверждения', async () => {
    mocks.expandSelection.mockResolvedValue([{
      name: 'tree', path: '/tmp/src/tree', isDir: true, size: null, modified: 1,
      readOnly: false, hidden: false, extension: null, unavailable: false,
    }]);
    mocks.prepareTransfer.mockResolvedValue({
      conflicts: [{
        name: 'tree', source: '/tmp/src/tree', target: '/tmp/dst/tree',
        sourceIsDir: true, targetIsDir: true,
        sourceSize: null, targetSize: null,
        sourceModified: 2_000, targetModified: 1_000,
      }],
      blocked: [],
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить каталог слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: /Переместить.*F6/ }));

    const panel = await screen.findByRole('dialog', { name: /Имена уже заняты/ });
    expect(panel).toHaveTextContent('означает объединение');
    fireEvent.click(within(panel).getByRole('button', { name: 'Объединить' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Применить' }));

    const confirmation = await screen.findByRole('dialog', { name: 'Переместить?' });
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Переместить' }));
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'move',
      sources: ['/tmp/src/tree'],
      destination: '/tmp/dst',
      overwrite: true,
      base: '',
      renamed: [],
    }, 'Переместить: tree → /tmp/dst'));
  });

  it('гасит буфер только после запуска перемещения', async () => {
    const dialogs = () => screen.queryAllByRole('dialog');
    const cancel = async () => {
      await waitFor(() => expect(dialogs()).toHaveLength(1));
      fireEvent.click(within(dialogs()[0]).getByRole('button', { name: 'Отмена' }));
      await waitFor(() => expect(dialogs()).toHaveLength(0));
    };
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    fireEvent.keyDown(window, { key: 'c', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
    // Копирование из буфера оставляет его живым: исходные объекты на месте, и
    // повторную операцию пользователь запускает осознанно.
    await cancel();
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
    await cancel();

    fireEvent.keyDown(window, { key: 'x', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
    await cancel();
    // Перемещение забирает объекты источника, поэтому буфер гаснет вместе с
    // запуском операции и повторная вставка даёт предупреждение, а не второе
    // подтверждение.
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
    await waitFor(() => expect(dialogs()).toHaveLength(0));
  });

  it('не показывает подтверждение, если пред-проверка места заблокирована', async () => {
    mocks.checkTransferCapacity.mockResolvedValue({
      requiredBytes: 500_000,
      availableBytes: 100_000,
      freeInodes: 100,
      estimatedEntries: 2,
      warnings: ['на приёмнике меньше 1 МБ'],
      blockedReason: 'Передача заблокирована: на приёмнике не хватает места',
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    // Диалог «Скопировать?» — последнее, что видит пользователь перед записью.
    // Если места заведомо не хватит, подтверждение показывать нельзя: оно
    // означало бы «можно», а задача упала бы на середине, оставив частичный
    // результат в приёмнике.
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));

    await waitFor(() => expect(mocks.checkTransferCapacity).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.runTask).not.toHaveBeenCalled();
  });

  it('пропускает занятые имена и продолжает с остальными объектами', async () => {
    mocks.prepareTransfer.mockResolvedValue({
      conflicts: [{
        name: 'a.txt', source: '/tmp/src/a.txt', target: '/tmp/dst/a.txt',
        sourceIsDir: false, targetIsDir: false,
        sourceSize: 1, targetSize: 1, sourceModified: 1, targetModified: 1,
      }],
      blocked: [],
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));

    const panel = await screen.findByRole('dialog', { name: /Имена уже заняты/ });
    fireEvent.click(within(panel).getByRole('button', { name: 'Пропустить' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Применить' }));

    const confirmation = await screen.findByRole('dialog', { name: 'Скопировать?' });
    expect(confirmation).toHaveTextContent('Существующие объекты не будут перезаписаны');
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Скопировать' }));

    // «Пропустить» относится только к конфликтам: остальные объекты обязаны
    // уйти в операцию без перезаписи, иначе половина выделения молча
    // исчезнет из задачи.
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'copy',
      sources: ['/tmp/src/b.txt'],
      destination: '/tmp/dst',
      overwrite: false,
      base: '',
      renamed: [],
    }, 'Скопировать: b.txt → /tmp/dst'));
  });

  it('кладёт объект с занятым именем под новым именем из диалога конфликта', async () => {
    mocks.prepareTransfer.mockResolvedValue({
      conflicts: [{
        name: 'a.txt', source: '/tmp/src/a.txt', target: '/tmp/dst/a.txt',
        sourceIsDir: false, targetIsDir: false,
        sourceSize: 1, targetSize: 1_000, sourceModified: 2_000, targetModified: 1_000,
      }],
      blocked: [],
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));

    const panel = await screen.findByRole('dialog', { name: /Имена уже заняты/ });
    fireEvent.click(within(panel).getByRole('button', { name: 'Новое имя' }));
    const nameField = within(panel).getByDisplayValue('a (1).txt');
    // Плохое имя блокирует применение: бэкенд подменяет им последнее имя цели,
    // поэтому разделитель означал бы запись вне приёмника.
    fireEvent.change(nameField, { target: { value: 'sub/out.txt' } });
    expect(panel).toHaveTextContent('имя не должно содержать путь');
    expect(within(panel).getByRole('button', { name: 'Применить' })).toBeDisabled();

    fireEvent.change(nameField, { target: { value: 'первый.txt' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Применить' }));

    const confirmation = await screen.findByRole('dialog', { name: 'Скопировать?' });
    expect(confirmation).toHaveTextContent('Часть объектов получит новое имя');
    expect(confirmation).toHaveTextContent('Существующие объекты не будут перезаписаны');
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Скопировать' }));

    // Свободное имя (b.txt) идёт в задачу как есть: решение касалось только
    // занятого имени, иначе пользователь потерял бы половину выделения.
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'copy',
      sources: ['/tmp/src/a.txt', '/tmp/src/b.txt'],
      destination: '/tmp/dst',
      overwrite: false,
      base: '',
      renamed: [{ source: '/tmp/src/a.txt', name: 'первый.txt' }],
    }, 'Скопировать: a.txt, b.txt → /tmp/dst'));
  });

  it('завершает операцию без подтверждения, если пропущены все объекты', async () => {
    mocks.prepareTransfer.mockResolvedValue({
      conflicts: ['a.txt', 'b.txt'].map((name) => ({
        name, source: `/tmp/src/${name}`, target: `/tmp/dst/${name}`,
        sourceIsDir: false, targetIsDir: false,
        sourceSize: 1, targetSize: 1, sourceModified: 1, targetModified: 1,
      })),
      blocked: [],
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));

    const panel = await screen.findByRole('dialog', { name: /Имена уже заняты/ });
    fireEvent.click(within(panel).getByRole('button', { name: 'Пропустить всё' }));
    expect(within(panel).getByRole('button', { name: 'Применить' })).toBeEnabled();
    expect(panel).toHaveTextContent('ни одно занятое имя не изменится');
    fireEvent.click(within(panel).getByRole('button', { name: 'Применить' }));

    // Пустая операция не должна превращаться во второе подтверждение с
    // нулём объектов: пользователю нужен отказ, а не диалог «в никуда».
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.runTask).not.toHaveBeenCalled();
  });

  it('проводит переименование через занятое имя и отдельное подтверждение', async () => {
    mocks.prepareRename.mockResolvedValue({ exists: true, same: false, compatible: true });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    fireEvent.keyDown(window, { key: 'F2' });

    await screen.findByRole('dialog', { name: 'Переименовать' });
    submitPrompt('Переименовать', 'renamed.txt');

    await waitFor(() => expect(mocks.prepareRename).toHaveBeenCalledWith('/tmp/src/a.txt', '/tmp/src/renamed.txt'));
    const choice = await screen.findByRole('dialog', { name: 'Имя уже занято' });
    fireEvent.click(within(choice).getByRole('button', { name: 'Перезаписать' }));

    const confirmation = await screen.findByRole('dialog', { name: 'Переименовать?' });
    expect(confirmation).toHaveTextContent('Существующий объект будет заменён');
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Переименовать' }));

    // Цепочка «имя → проверка → выбор → подтверждение»: задача обязана
    // дождаться последнего шага, иначе перезапись случилась бы без ведома.
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'rename',
      from: '/tmp/src/a.txt',
      to: '/tmp/src/renamed.txt',
      overwrite: true,
    }, 'Переименовать a.txt → renamed.txt'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('не запускает переименование, если имя не изменилось', async () => {
    mocks.prepareRename.mockResolvedValue({ exists: true, same: true, compatible: true });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    fireEvent.keyDown(window, { key: 'F2' });
    await screen.findByRole('dialog', { name: 'Переименовать' });

    submitPrompt('Переименовать');
    await waitFor(() => expect(mocks.prepareRename).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.runTask).not.toHaveBeenCalled();
  });

  it('блокирует создание каталога на занятом пути до подтверждения', async () => {
    mocks.prepareCreate.mockResolvedValue({ exists: true, compatible: true });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    fireEvent.keyDown(window, { key: 'F7' });
    await screen.findByRole('dialog', { name: 'Новый каталог' });

    submitPrompt('Новый каталог', 'a.txt');
    await waitFor(() => expect(mocks.prepareCreate).toHaveBeenCalledWith('/tmp/src/a.txt', true));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Каталог поверх существующего объекта — отдельный случай: здесь нет
    // безопасного объединения, поэтому задача не запускается ни в каком
    // варианте, пока пользователь не освободит имя.
    expect(mocks.runTask).not.toHaveBeenCalled();
  });

  it('спрашивает разрешение перед обновлением времени существующего файла', async () => {
    mocks.prepareCreate.mockResolvedValue({ exists: true, compatible: true });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    // `F4` теперь правка, окно создания — на `Shift+F4` (TC 3.3, шаг 1).
    fireEvent.keyDown(window, { key: 'F4', shiftKey: true });
    await screen.findByRole('dialog', { name: 'Новый файл' });

    submitPrompt('Новый файл', 'a.txt');
    const confirmation = await screen.findByRole('dialog', { name: 'Файл уже существует' });
    expect(confirmation).toHaveTextContent('Содержимое файла не изменится');
    expect(mocks.runTask).not.toHaveBeenCalled();

    fireEvent.click(within(confirmation).getByRole('button', { name: 'Обновить время' }));
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'touch',
      path: '/tmp/src/a.txt',
      updateExisting: true,
    }, 'Файл a.txt: обновлено время изменения'));
  });

  it('Shift+F7 создаёт каталог в панели-приёмнике, а не в активной', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    // Пока правая панель не сообщила свой каталог, создавать негде: приёмник
    // появляется только после её выбора.
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.keyDown(window, { key: 'F7', shiftKey: true });
    await screen.findByRole('dialog', { name: 'Новый каталог в приёмнике' });

    submitPrompt('Новый каталог в приёмнике', 'in');
    // Основа пути — каталог второй панели (`/tmp/dst`), а не активной (`/tmp/src`).
    await waitFor(() => expect(mocks.prepareCreate).toHaveBeenCalledWith('/tmp/dst/in', true));
    const confirmation = await screen.findByRole('dialog', { name: 'Создать каталог?' });
    expect(confirmation).toHaveTextContent('в панели-приёмнике');

    fireEvent.click(within(confirmation).getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith(
      { kind: 'mkdir', path: '/tmp/dst/in' },
      'Каталог in',
    ));
  });

  it('Ctrl+F8 отдаёт панели команду дерева, сдвиг — нет', async () => {
    render(<App />);
    const left = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
    fireEvent.keyDown(window, { key: 'f8', ctrlKey: true });
    await waitFor(() => expect(left()).toContain('left:tree:'));
    const token = Number(left()!.split(':')[2]);
    // `Ctrl+Shift+F8` у донора — «дерево в отдельной панели» (шаг 4). Пока строка
    // не сделана, клавиша не имеет права отдавать тот же глагол: дерево внутри
    // панели и дерево колонкой — разные команды. Токен сверяется до и после:
    // подстрока «left:tree:» скрыла бы лишнюю команду сдвига, и мутант без
    // `!event.shiftKey` проходил тест (замер 06.12.2026).
    fireEvent.keyDown(window, { key: 'f8', ctrlKey: true, shiftKey: true });
    expect(left(), 'сдвиг открыл то же дерево').toBe(`left:tree:${token}`);
    // Регистр клавиши не важен: `F8` и `f8` — один и тот же глагол донора.
    fireEvent.keyDown(window, { key: 'F8', ctrlKey: true });
    await waitFor(() => expect(left()).toBe(`left:tree:${token + 1}`));
    // Клавиша гасится: без `preventDefault` браузер отдаёт F8 своей оболочке, и
    // команда панели прошла бы вместе с системным действием.
    const event = new KeyboardEvent('keydown', { key: 'f8', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented, 'Ctrl+F8 не гасит стандартное действие клавиши').toBe(true);
  });
  it('F4 отдаёт панели команду правки, Shift+F4 открывает окно нового файла', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    const left = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
    fireEvent.keyDown(window, { key: 'F4' });
    await waitFor(() => expect(left()).toContain('left:edit:'));
    const token = Number(left()!.split(':')[2]);

    // Окно создания остаётся за `App`: цель правки знает только панель, а имя
    // файла донор спрашивает, поэтому предзаполнение — обычный `новый.txt`.
    fireEvent.keyDown(window, { key: 'F4', shiftKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'Новый файл' });
    expect(within(dialog).getByRole('textbox')).toHaveValue('новый.txt');
    expect(left(), 'Shift+F4 не должен отдавать панели команду правки').toBe(`left:edit:${token}`);
  });

  it('пересчитывает план зеркала и запускает удаление только после подтверждения', async () => {
    mocks.syncPlan.mockResolvedValue({
      engine: 'rsync',
      entries: [{ action: 'delete', path: 'old.txt', isDir: false, size: 4 }],
      truncated: false,
      added: 1,
      updated: 0,
      deleted: 2,
      extra: 0,
      bytes: 7,
      warnings: [],
      canApply: true,
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник для файла' }));
    fireEvent.click(toolbarAction('Синхронизировать'));

    const plan = await screen.findByRole('dialog', { name: 'Синхронизация каталогов' });
    expect(mocks.syncPlan).toHaveBeenCalledWith('/tmp/src', '/tmp/dst', false, false);
    expect(plan).toHaveTextContent('удалится: 2');
    fireEvent.click(within(plan).getByRole('button', { name: 'Зеркалировать с удалением' }));

    const mirror = await screen.findByRole('dialog', { name: 'Зеркальная синхронизация' });
    await waitFor(() => expect(mocks.syncPlan).toHaveBeenLastCalledWith('/tmp/src', '/tmp/dst', true, false));
    fireEvent.click(within(mirror).getByRole('button', { name: 'Применить зеркало' }));

    // Разрушающий режим попадает в задачу ровно один раз и только вместе с
    // явным «Применить зеркало»: dry-run ничего не меняет, а движок и
    // флаг удаления должны дойти до задачи как есть.
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'sync',
      source: '/tmp/src',
      destination: '/tmp/dst',
      delete: true,
      engine: 'rsync',
      checksum: false,
    }, 'Синхронизация (зеркало): /tmp/src → /tmp/dst'));
  });

  it('пересчитывает план по содержимому и передаёт checksum в задачу', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник для файла' }));
    fireEvent.click(toolbarAction('Синхронизировать'));

    const plan = await screen.findByRole('dialog', { name: 'Синхронизация каталогов' });
    fireEvent.click(within(plan).getByRole('button', { name: 'Сравнить содержимое' }));

    await waitFor(() => expect(mocks.syncPlan).toHaveBeenLastCalledWith('/tmp/src', '/tmp/dst', false, true));
    const byContent = await screen.findByRole('dialog', { name: 'Синхронизация каталогов' });
    expect(byContent).toHaveTextContent('по содержимому');
    fireEvent.click(within(byContent).getByRole('button', { name: 'Синхронизировать' }));

    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith({
      kind: 'sync',
      source: '/tmp/src',
      destination: '/tmp/dst',
      delete: false,
      engine: 'rsync',
      checksum: true,
    }, 'Синхронизация (по содержимому): /tmp/src → /tmp/dst'));
  });

  it('снимает кнопки применения с неполного плана синхронизации', async () => {
    mocks.syncPlan.mockResolvedValue({
      engine: 'rsync',
      entries: [],
      truncated: true,
      added: 0,
      updated: 0,
      deleted: 0,
      extra: 0,
      bytes: 0,
      warnings: ['лимит записей плана'],
      canApply: false,
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник для файла' }));
    fireEvent.click(toolbarAction('Синхронизировать'));

    const plan = await screen.findByRole('dialog', { name: 'Синхронизация каталогов' });
    expect(plan).toHaveTextContent('План неполный: применение заблокировано');
    expect(within(plan).queryByRole('button', { name: 'Синхронизировать' })).toBeNull();
    expect(within(plan).queryByRole('button', { name: 'Зеркалировать с удалением' })).toBeNull();
    expect(mocks.runTask).not.toHaveBeenCalled();
  });
});

describe('стартовый осмотр остатков прерванных задач', () => {
  it('читает восстановленные локальные вкладки и пропускает удалённые', async () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      left: { paths: ['/tmp/src', 'macmini:/tmp/filer-x-check'], active: 0 },
      right: { paths: ['/tmp/dst', '/tmp/src'], active: 0 },
    }));
    render(<App />);

    // Удалённый конец требует ssh-раундтрипа на старте, поэтому в скан он не
    // попадает; повторяющийся локальный путь дублировал бы обход каталога.
    await waitFor(() => expect(mocks.findLeftoverArtifacts).toHaveBeenCalledWith(['/tmp/src', '/tmp/dst']));
  });

  it('не зовет проверку без восстановленных вкладок', async () => {
    render(<App />);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(mocks.findLeftoverArtifacts).not.toHaveBeenCalled();
  });
});

// TC 1.6, #254 (г): строки загруженной страницы — не вся отметка. Развёртка
// скоупа живёт в приложении, потому что именно там начинаются перенос и F5/F6.
describe('перетаскивание под «выделен весь каталог» (TC 1.6, #254 (г))', () => {
  const panelEl = (side: 'left' | 'right') =>
    document.querySelector<HTMLElement>(`[data-panel="${side}"]`)!;
  const drop = (name: string) =>
    fireEvent.click(within(panelEl('left')).getByRole('button', { name }));
  const logLines = () =>
    Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
      level: node.getAttribute('data-log'),
      text: node.textContent,
    }));
  const lastLog = () => logLines()[logLines().length - 1];

  it('разворачивает отметку и переносит весь каталог, а не страницу', async () => {
    render(<App />);
    drop('Перетащить весь каталог left');

    // Развёртка вызывается со всем скоупом перетаскивания: `path` — каталог
    // источника, а не приёмника, и он обязан уйти вместе с границами отметки.
    await waitFor(() => expect(mocks.expandSelection).toHaveBeenCalledWith('/tmp/src', {
      path: '/tmp/src', query: '', showHidden: true, total: 2,
    }));
    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledWith(
      ['/tmp/src/a.txt', '/tmp/src/b.txt'],
      '/tmp/dst',
      false,
      '',
    ));
    expect(logLines()).toEqual(expect.arrayContaining([
      { level: 'info', text: 'Скопировать: перетаскивание берёт весь каталог — 2 объекта' },
    ]));
  });

  // Коммутация отдельная на каждую панель: проверка справа ловит возврат к
  // старому обработчику только на правой стороне.
  it('правая панель разворачивает отметку тем же обработчиком', async () => {
    render(<App />);
    fireEvent.click(within(panelEl('right')).getByRole('button', { name: 'Перетащить весь каталог right' }));

    await waitFor(() => expect(mocks.expandSelection).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledWith(
      ['/tmp/src/a.txt', '/tmp/src/b.txt'], '/tmp/dst', false, '',
    ));
  });

  it('без скоупа переносит отданные строки и не ходит за развёрткой', async () => {
    render(<App />);
    drop('Перетащить страницу left');

    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledWith(
      ['/tmp/src/a.txt'], '/tmp/dst', false, '',
    ));
    expect(mocks.expandSelection).not.toHaveBeenCalled();
  });

  // Порог отдельный от «скоупа нет»: при `total` не больше отданных строк
  // развёртка вернула бы тот же набор и добавила гонку между страницей и
  // ответом backend.
  it('скоуп в пределах отданных строк переносится без развёртки', async () => {
    render(<App />);
    drop('Перетащить отметку страницы left');

    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledWith(
      ['/tmp/src/a.txt'], '/tmp/dst', false, '',
    ));
    expect(mocks.expandSelection).not.toHaveBeenCalled();
    expect(logLines().some((line) => line.text?.includes('берёт весь каталог'))).toBe(false);
  });

  it('отказ развёртки снимает перенос и называется ошибкой', async () => {
    mocks.expandSelection.mockRejectedValue(new Error('каталог недоступен'));
    render(<App />);
    drop('Перетащить весь каталог left');

    await waitFor(() => expect(mocks.expandSelection).toHaveBeenCalledTimes(1));
    expect(mocks.prepareTransfer).not.toHaveBeenCalled();
    expect(lastLog()).toEqual({ level: 'error', text: 'Скопировать: каталог недоступен' });
  });

  // Пустая развёртка — не «перенести ноль объектов»: панель показала бы успех без
  // единого перемещённого файла, поэтому отказ назван отдельно.
  it('пустая развёртка снимает перенос', async () => {
    mocks.expandSelection.mockResolvedValue([]);
    render(<App />);
    drop('Перетащить весь каталог left');

    await waitFor(() => expect(mocks.expandSelection).toHaveBeenCalledTimes(1));
    expect(mocks.prepareTransfer).not.toHaveBeenCalled();
    expect(lastLog()).toEqual({
      level: 'warning',
      text: 'Скопировать: выделенный каталог стал пуст — перетаскивание снято',
    });
  });
});

// TC 3.10, #246 (а): журнал входов живёт в панели, но носителем его между
// перезапусками остаётся запись workspace — App обязан отнести счётчики вниз при
// старте и принять их обратно при росте.
describe('журналы вкладок через хранилище (TC 3.10, #246 (а))', () => {
  const panelEl = (side: 'left' | 'right') =>
    document.querySelector<HTMLElement>(`[data-panel="${side}"]`)!;
  const savedVisits = (side: 'left' | 'right') =>
    JSON.parse(panelEl(side).getAttribute('data-initial-visits') ?? 'null');

  it('отдаёт панели сохранённые журналы по позициям вкладок', async () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      left: { paths: ['/tmp/src', '/tmp/dst'], active: 1, visits: [[{ path: '/tmp/src', visits: 4 }], []] },
      right: { paths: ['/tmp'], active: 0 },
    }));

    render(<App />);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // Пустой список в сохранённой записи равен его отсутствию: панель должна
    // получить `null`, иначе она восстановит пустой цикл и спрячет подсказку.
    expect(savedVisits('left')).toEqual([[{ path: '/tmp/src', visits: 4 }], null]);
    expect(savedVisits('right')).toEqual([null]);
  });

  it('отданный панелью журнал уходит в хранилище той же стороны', async () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      left: { paths: ['/tmp/src'], active: 0 },
      right: { paths: ['/tmp'], active: 0 },
    }));

    render(<App />);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    fireEvent.click(within(panelEl('left')).getByRole('button', { name: 'Отдать журнал' }));

    const saved = JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? '{}') as {
      left?: { paths?: string[]; visits?: unknown };
      right?: { visits?: unknown };
    };
    expect(saved.left?.paths).toEqual(['/tmp/src']);
    expect(saved.left?.visits).toEqual([[{ path: '/tmp/src', visits: 7 }]]);
    expect(saved.right?.visits).toEqual([null]);
  });
});

// TC 2.7, #232: замок живёт в панели, но носителем его между перезапусками остаётся
// запись workspace — App обязан отнести закреплённые позиции вниз при старте и принять
// их обратно при смене замка, когда список вкладок не менялся ни на такт.
describe('замки вкладок через хранилище (TC 2.7, #232)', () => {
  const panelEl = (side: 'left' | 'right') =>
    document.querySelector<HTMLElement>(`[data-panel="${side}"]`)!;
  const savedLocks = (side: 'left' | 'right') =>
    JSON.parse(panelEl(side).getAttribute('data-initial-locks') ?? 'null');
  const stored = () => JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? '{}') as {
    left?: { paths?: string[]; locks?: unknown };
    right?: { locks?: unknown };
  };

  it('отдаёт панели сохранённые замки по позициям вкладок', async () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      left: {
        paths: ['/tmp/src', '/tmp/dst', '/tmp/x', '/tmp/y'],
        active: 0,
        locks: [{ mode: 'keep' }, { mode: 'revert', root: '/tmp/2025' }, { mode: 'unknown' }, 'не объект'],
      },
      right: { paths: ['/tmp'], active: 0 },
    }));

    render(<App />);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // Неизвестный режим и мусор читаются как «вкладка не закреплена», а не отказом
    // всей сессии; записи старше шага замков дают `null` у всех вкладок.
    expect(savedLocks('left')).toEqual([
      { mode: 'keep' }, { mode: 'revert', root: '/tmp/2025' }, null, null,
    ]);
    expect(savedLocks('right')).toEqual([null]);
  });

  it('отданный панелью замок уходит в хранилище той же стороны', async () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      left: { paths: ['/tmp/src'], active: 0 },
      right: { paths: ['/tmp'], active: 0 },
    }));

    render(<App />);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    fireEvent.click(within(panelEl('left')).getByRole('button', { name: 'Отдать замок' }));

    expect(stored().left?.paths).toEqual(['/tmp/src']);
    expect(stored().left?.locks).toEqual([{ mode: 'keep' }]);
    expect(stored().right?.locks).toEqual([null]);
  });

  it('мягкий замок с другим сохранённым путём уходит в хранилище', async () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      left: { paths: ['/tmp/src'], active: 0, locks: [{ mode: 'revert', root: '/tmp/2025' }] },
      right: { paths: ['/tmp'], active: 0 },
    }));

    render(<App />);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(savedLocks('left')).toEqual([{ mode: 'revert', root: '/tmp/2025' }]);

    // Тот же режим, другой путь: сверка только по режиму оставила бы в хранилище
    // старый корень, и вкладка вернулась бы не туда, где её закрепили.
    fireEvent.click(within(panelEl('left')).getByRole('button', { name: 'Отдать мягкий замок' }));

    expect(stored().left?.locks).toEqual([{ mode: 'revert', root: '/tmp/2026' }]);
  });

  it('снятие замка доходит до хранилища', async () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      left: { paths: ['/tmp/src'], active: 0, locks: [{ mode: 'keep' }] },
      right: { paths: ['/tmp'], active: 0 },
    }));

    render(<App />);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(savedLocks('left')).toEqual([{ mode: 'keep' }]);

    // Список вкладок тот же, без замка: короткое замыкание по путям оставило бы
    // закрепление в хранилище, и отказ от него не пережил бы перезапуск.
    fireEvent.click(within(panelEl('left')).getByRole('button', { name: 'Снять замок' }));

    expect(stored().left?.paths).toEqual(['/tmp/src']);
    expect(stored().left?.locks).toEqual([null]);
  });
});

describe('сравнение каталогов панелей (TC 2.11)', () => {
  it('Shift+F2 сравнивает каталоги обеих панелей и отдаёт ответ им обеим', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    fireEvent.keyDown(window, { key: 'F2', shiftKey: true });

    await waitFor(() => expect(mocks.compareDirectories).toHaveBeenCalledWith('/tmp/src', '/tmp/dst', false, true));
    // Левая сторона ответа — левой панели: вердикты `newer`/`older` читаются каждой
    // стороной про себя, поэтому перепутать срезы нельзя.
    await waitFor(() =>
      expect(document.querySelector('[data-panel="left"]')?.getAttribute('data-compare')).toBe('1:/tmp/src'));
    expect(document.querySelector('[data-panel="right"]')?.getAttribute('data-compare')).toBe('1:/tmp/dst');
    // Переименование при этом не открывается: донор разводит `F2` и `Shift+F2`.
    expect(screen.queryByRole('dialog', { name: 'Переименовать' })).toBeNull();
  });

  it('повторный запуск получает новый токен', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    fireEvent.keyDown(window, { key: 'F2', shiftKey: true });
    await waitFor(() => expect(mocks.compareDirectories).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(window, { key: 'F2', shiftKey: true });

    await waitFor(() => expect(mocks.compareDirectories).toHaveBeenCalledTimes(2));
    // Тот же каталог и тот же токен панель применила бы один раз: после задачи
    // различия изменились, и второй запуск обязан переставить отметку.
    await waitFor(() =>
      expect(document.querySelector('[data-panel="left"]')?.getAttribute('data-compare')).toBe('2:/tmp/src'));
  });

  it('F2 без Shift остаётся переименованием', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));

    fireEvent.keyDown(window, { key: 'F2' });

    await screen.findByRole('dialog', { name: 'Переименовать' });
    expect(mocks.compareDirectories).not.toHaveBeenCalled();
  });

  it('пункт меню считает то же, что горячая клавиша, и включает активный режим', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    fireEvent.click(screen.getByRole('button', { name: 'panel.compare' }));
    await waitFor(() => expect(mocks.compareDirectories).toHaveBeenCalledWith('/tmp/src', '/tmp/dst', false, true));
    // Пункты активного сравнения загораются только со сравнением: иначе меню
    // предлагало бы «Снять сравнение», когда снимать нечего.
    await waitFor(() => expect(document.querySelector('[data-menu]')?.getAttribute('data-menu')).toBe('active'));
    expect(document.querySelector('[data-menu]')?.getAttribute('data-menu-hide')).toBe('shown');

    fireEvent.click(screen.getByRole('button', { name: 'panel.compareDeep' }));
    await waitFor(() =>
      expect(mocks.compareDirectories).toHaveBeenLastCalledWith('/tmp/src', '/tmp/dst', true, true),
    );

    fireEvent.click(screen.getByRole('button', { name: 'panel.compareHideSame' }));
    await waitFor(() =>
      expect(document.querySelector('[data-panel="left"]')?.getAttribute('data-compare-mode')).toBe('flat:hidden'),
    );

    fireEvent.click(screen.getByRole('button', { name: 'panel.compareClear' }));
    await waitFor(() => expect(document.querySelector('[data-panel="left"]')?.getAttribute('data-compare')).toBeNull());
    expect(document.querySelector('[data-menu]')?.getAttribute('data-menu')).toBe('idle');
  });

  it('в режиме одной панели сравнение отказывает и не зовёт IPC', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(screen.getByRole('button', { name: 'view.single' }));

    fireEvent.click(screen.getByRole('button', { name: 'panel.compare' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Каталоги обеих панелей живут и в режиме одной панели, поэтому проверка идёт
    // по факту команды: без отказа сравнение молча посчитало бы невидимый второй.
    expect(mocks.compareDirectories).not.toHaveBeenCalled();
    expect(document.querySelector('[data-menu]')?.getAttribute('data-menu')).toBe('idle');
  });

  it('без открытого каталога во второй панели сравнение не начинается', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));

    fireEvent.click(screen.getByRole('button', { name: 'panel.compare' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.compareDirectories).not.toHaveBeenCalled();
    expect(document.querySelector('[data-panel="left"]')?.getAttribute('data-compare')).toBeNull();
  });
});

describe('окно списка вкладок (TC 2.7)', () => {
  it('Ctrl+Shift+A уходит активной панели и получает новый токен', async () => {
    render(<App />);
    const left = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
    const right = () => document.querySelector('[data-panel="right"]')?.getAttribute('data-command');
    expect(left()).toBe('left:refresh:0');

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(left()).toBe('left:tabs:1'));

    // `Tab` меняет активную панель, и окно обязано открыться там, где сейчас
    // работает пользователь, а не там, где оно открывалось впервые.
    fireEvent.keyDown(document.querySelector('[data-panel="left"]')!, { key: 'Tab' });
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(right()).toBe('right:tabs:2'));
  });

  it('Ctrl+Shift+L уходит активной панели, без Shift — нет', async () => {
    render(<App />);
    const command = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
    expect(command()).toBe('left:refresh:0');

    fireEvent.keyDown(window, { key: 'l', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(command()).toBe('left:lock-tab:1'));

    // Закрепление вкладки не должно заодно открывать подсчёт: флеш микрозадач здесь
    // обязателен, иначе отсутствие диалога значило бы лишь «ещё не доехало».
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('dialog', { name: 'Занятое место' })).toBeNull();

    // `Ctrl+L` без Shift свобода от команды панели: новый токен здесь означал бы второй
    // вызов команды панели, а заодно и снятие замка при наборе пути. Свою ветку клавиша
    // находит в блоке «подсчёт занятого места в приложении (TC 1.11)».
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true, code: 'KeyL' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(command()).toBe('left:lock-tab:1');
  });

  it('Ctrl+\\ уходит активной панели как команда возврата вкладки', async () => {
    render(<App />);
    const command = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
    expect(command()).toBe('left:refresh:0');

    fireEvent.keyDown(window, { key: '\\', ctrlKey: true });
    await waitFor(() => expect(command()).toBe('left:tab-revert:1'));

    // Shift поверх `\` — это `|` на штатной раскладке: команда не уходит на клавишу,
    // которую пользователь не просил.
    fireEvent.keyDown(window, { key: '|', ctrlKey: true, shiftKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(command()).toBe('left:tab-revert:1');
  });

  it('Ctrl+A без Shift остаётся выделением каталога', async () => {
    render(<App />);

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.querySelector('[data-panel="left"]')?.getAttribute('data-command')).toBe('left:refresh:0');
  });

  it('Ctrl+Shift+O переключает ориентацию в обе стороны', async () => {
    render(<App />);

    fireEvent.keyDown(window, { key: 'o', ctrlKey: true, shiftKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('stacked');

    fireEvent.keyDown(window, { key: 'o', ctrlKey: true, shiftKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('side-by-side');
  });

  it('Ctrl+O без Shift ориентацию не меняет', async () => {
    render(<App />);

    fireEvent.keyDown(window, { key: 'o', ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('side-by-side');
    expect(loadLayout().orientation).toBe('side-by-side');
  });

  it('пункт меню ставит панели одна над другой, рельс становится строкой', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'view.stacked' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('stacked');
    expect(loadLayout()).toEqual({ ...DEFAULT_LAYOUT, orientation: 'stacked' });
    expect(document.querySelector('[data-rail]')?.className).toContain('flex-row');
    expect(document.querySelector('[data-rail-hint]')?.textContent).toContain('L ↓ R');
    expect(document.querySelector('[data-layout-summary]')?.textContent).toContain('панели одна над другой');
  });

  it('обратный пункт возвращает панели рядом', async () => {
    saveLayout({ ...DEFAULT_LAYOUT, orientation: 'stacked' });
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'view.sideBySide' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('side-by-side');
    expect(loadLayout()).toEqual(DEFAULT_LAYOUT);
    expect(document.querySelector('[data-rail]')?.className).toContain('flex-col');
  });

  it('сохранённая ориентация читается при монтировании', async () => {
    saveLayout({ ...DEFAULT_LAYOUT, orientation: 'stacked' });

    render(<App />);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('stacked');
    expect(document.querySelector('[data-menu-orientation]')?.getAttribute('data-menu-orientation')).toBe('stacked');
  });

  it('в стопке одна панель оставляет одну дорожку', async () => {
    saveLayout({ ...DEFAULT_LAYOUT, orientation: 'stacked' });

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'view.single' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const main = document.querySelector('main');
    expect(main?.className).toContain('grid-cols-[minmax(0,1fr)]');
    expect(main?.className).not.toContain('34px');
    expect(main?.className).not.toContain('46px');
    expect(document.querySelector('[data-rail]')?.className).toBe('hidden');
    expect(document.querySelector('[data-layout-summary]')?.textContent).toContain('1 панель');
  });
});

describe('справка про дерево каталогов (TC 2.9)', () => {
  // Пункт меню — единственный вход в «Горячие клавиши»: у строки нет собственной
  // кнопки, а вложенный список ОС-меню из jsdom недоступен. Раздел указан явно,
  // поэтому перенос строки в «Файлы» или «Быстрый старт» эту проверку ломает.
  it('раздел навигации перечисляет Ctrl+F8 вместе с описанием', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.navigation' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    const row = within(dialog).getByText('Ctrl+F8').parentElement;
    expect(row?.textContent).toContain('Дерево каталогов вместо списка активной панели');
  });
});

describe('правка файла во внешнем редакторе в справке (TC 3.3, шаг 1)', () => {
  // Раздел «Файлы» — единственный способ узнать о клавише из приложения, поэтому
  // перенос строки в другой раздел или возврат `F4` к созданию файла эту проверку
  // ломает намеренно.
  it('раздел файлов перечисляет правку и создание нового файла', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.files' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    expect(within(dialog).getByText('F4').parentElement?.textContent).toContain('под курсором');
    expect(within(dialog).getByText('Shift+F4').parentElement?.textContent).toContain('Новый файл');
  });

  // Шаг 2 той же строки: правка не оставляет устаревшую строку. Обещание видно
  // только в справке, поэтому потеря обновления ломает именно эту проверку.
  it('справка обещает обновить строку после возврата из редактора', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.files' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    expect(within(dialog).getByText('F4').parentElement?.textContent).toContain('по возврату');
  });

  // Шаг 1 настроек (TC 3.5): о своей программе для правки пользователь иначе узнаёт
  // только из самого окна, а справка обязана называть источник значения.
  it('справка указывает свою программу правки в настройках', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.files' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    expect(within(dialog).getByText('F4').parentElement?.textContent).toContain('своя программа из настроек');
  });
});

describe('строка панели в справке (TC 3.7, шаг 1)', () => {
  // У поля нет собственной клавиши: про него пользователь узнаёт из справки, и
  // перенос строки в другой раздел ломает проверку намеренно.
  it('раздел навигации перечисляет строку панели и её клавиши', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.navigation' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    const row = within(dialog).getByText('Строка панели').parentElement;
    expect(row?.textContent).toContain('команда в каталоге панели');
    expect(row?.textContent).toContain('объект под курсором');
    expect(row?.textContent).toContain('принимает ~ и переменные окружения');
    expect(row?.textContent).toContain('после Enter фокус остаётся в строке');
    expect(row?.textContent).toContain('возвращают в список Esc и Tab');
    // История называется отдельной строкой: без неё клавиши стрелок остались бы
    // только в подсказке поля, а справку читают раньше, чем наводят курсор.
    const arrows = within(dialog).getByText('Стрелки в строке панели').parentElement;
    expect(arrows?.textContent).toContain('вверх — старее');
    expect(arrows?.textContent).toContain('остаётся кареткой');
    // Клавиши окна перечислены в справке: без строки `Alt+F8` пользователь
    // о списке не узнает, а `Shift+Del` в подсказке окна ищут редко.
    const list = within(dialog).getByText('Alt+F8').parentElement;
    expect(list?.textContent).toContain('подставляет в поле');
    expect(list?.textContent).toContain('Shift+Del убирает строку');
    expect(within(dialog).getByText('Ctrl+Down в строке панели').parentElement?.textContent).toContain('окно истории команд');
    expect(within(dialog).getByText('Ctrl+E в строке панели').parentElement?.textContent).toContain('последнюю выполненную команду');
  });

  it('раздел навигации перечисляет клавишу окна полного вывода', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.navigation' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    // Окно вывода своё, не донорское: без строки в справке пользователь решит,
    // что обрезок в журнале и есть весь вывод команды.
    const row = within(dialog).getByText('Ctrl+Up в строке панели').parentElement;
    expect(row?.textContent).toContain('весь вывод последней команды');
    expect(row?.textContent).toContain('прокруткой');
  });

  it('раздел навигации перечисляет обе клавиши подстановки объекта', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.navigation' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    // Подстановка — клавиша поля, и без строк в справке о ней не догадаться: в
    // подсказке поля её тоже бы не было, если бы правило жило только там.
    const name = within(dialog).getByText('Ctrl+Enter в строке панели').parentElement;
    expect(name?.textContent).toContain('имя объекта под курсором');
    expect(name?.textContent).toContain('в двойных кавычках');
    const path = within(dialog).getByText('Ctrl+Shift+Enter в строке панели').parentElement;
    expect(path?.textContent).toContain('имя объекта под курсором вместе с путём');
  });

  it('раздел навигации перечисляет донорскую правку строки', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.navigation' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    // Клавиши живут только в поле: без строк в справке о них не узнать, а `Ctrl+Y`
    // в нативном редактировании значит повтор отменённого, а не очистку строки.
    const edit = within(dialog).getByText('Правка строки панели').parentElement;
    expect(edit?.textContent).toContain('Ctrl+A — выделить всю строку');
    expect(edit?.textContent).toContain('Ctrl+Y — очистить, оставаясь в поле');
    expect(edit?.textContent).toContain('Ctrl+K — стереть до конца строки');
    expect(edit?.textContent).toContain('Ctrl+W — слово слева от каретки');
    expect(edit?.textContent).toContain('Ctrl+T — слово справа');
    // У `Ctrl+A` два владельца по фокусу, и справка обязана называть оба.
    const all = within(dialog).getByText('Ctrl+A').parentElement;
    expect(all?.textContent).toContain('Выделить все объекты каталога');
    expect(all?.textContent).toContain('та же клавиша выделяет саму строку');
  });
});

describe('окно просмотра файла под курсором (TC 3.1, шаг 2)', () => {
  const left = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
  const right = () => document.querySelector('[data-panel="right"]')?.getAttribute('data-command');

  it('F3 отдаёт активной панели команду просмотра и гасит клавишу', async () => {
    render(<App />);
    expect(left()).toBe('left:refresh:0');

    fireEvent.keyDown(window, { key: 'F3' });
    await waitFor(() => expect(left()).toBe('left:preview:1'));

    // Каждое нажатие — новый токен: окно рисует панель, `App` передаёт только
    // глагол, потому что цель чтения — строка под её курсором.
    fireEvent.keyDown(window, { key: 'F3' });
    await waitFor(() => expect(left()).toBe('left:preview:2'));

    // Клавиша гасится: без `preventDefault` браузер отдаёт F3 своей оболочке.
    const event = new KeyboardEvent('keydown', { key: 'F3', bubbles: true, cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented, 'F3 не гасит стандартное действие клавиши').toBe(true);
  });

  it('F3 с Ctrl, Alt и со сдвигом панель не трогает', async () => {
    render(<App />);
    // `Ctrl+…` и `Alt+…` у файловых клавиш запрещены явно (`isUnmodifiedFileHotkey`):
    // это связки меню и оконного менеджера, а не просмотр. Сдвиг оставлен пустым —
    // донор не даёт `Shift+F3` глагола, и команда не имеет права на неё откликнуться.
    fireEvent.keyDown(window, { key: 'F3', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'F3', altKey: true });
    fireEvent.keyDown(window, { key: 'F3', shiftKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(left()).toBe('left:refresh:0');
    expect(right() ?? '').not.toContain('preview');
  });

  it('после `Tab` команда относится к новой активной панели', async () => {
    render(<App />);
    fireEvent.keyDown(document.querySelector('[data-panel="left"]')!, { key: 'Tab' });
    await waitFor(() => expect(document.querySelector('[data-panel="right"]')?.getAttribute('data-active')).toBe('true'));

    fireEvent.keyDown(window, { key: 'F3' });
    await waitFor(() => expect(right()).toContain('right:preview:'));
    // Команда одна на обе панели, различает её только поле `side`, поэтому оно и
    // читается у второй панели: проверка ловит связку клавиши с правой стороной
    // там же, где группа TC 3.10 ловит её у списка истории.
    expect(left()).toBe('right:preview:1');
  });

  it('раздел файлов перечисляет просмотр, его закрытие и перебор', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.files' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    expect(within(dialog).getByText('F3').parentElement?.textContent).toContain('Просмотр файла под курсором');
    // Шаг 3 добавил перебор: список клавиш обязан называть `n`/`p`, иначе пользователь
    // узнает о них только из подсказки внутри окна.
    expect(within(dialog).getByText('F3').parentElement?.textContent).toContain('соседние файлы — n и p');
    expect(within(dialog).getByText('F3').parentElement?.textContent).toContain('кодировка — цифры');
    expect(within(dialog).getByText('F3').parentElement?.textContent).toContain('Esc или q');
  });
});

describe('история каталогов (TC 3.10)', () => {
  const command = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');

  it('Alt+Shift+↓ и Alt+Shift+↑ отдают активной панели два разных списка', async () => {
    render(<App />);
    expect(command()).toBe('left:refresh:0');

    fireEvent.keyDown(window, { key: 'ArrowDown', altKey: true, shiftKey: true });
    await waitFor(() => expect(command()).toBe('left:history-recent:1'));

    fireEvent.keyDown(window, { key: 'ArrowUp', altKey: true, shiftKey: true });
    await waitFor(() => expect(command()).toBe('left:history-frequent:2'));
  });

  it('Alt+↓ и Alt+↑ без сдвига остаются назад и вперёд по истории', async () => {
    render(<App />);

    fireEvent.keyDown(window, { key: 'ArrowDown', altKey: true });
    await waitFor(() => expect(command()).toBe('left:back:1'));

    fireEvent.keyDown(window, { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(command()).toBe('left:forward:2'));
  });

  it('стрелки с Ctrl историю не открывают', async () => {
    render(<App />);

    // `Ctrl+Alt+↓` — связка оконного менеджера; приложение не имеет права
    // превращать её в команду панели.
    fireEvent.keyDown(window, { key: 'ArrowDown', ctrlKey: true, altKey: true, shiftKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(command()).toBe('left:refresh:0');
  });

  it('раздел навигации перечисляет оба списка истории', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.navigation' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    expect(within(dialog).getByText('Alt+Shift+Down').parentElement?.textContent).toContain('История каталогов с поиском');
    expect(within(dialog).getByText('Alt+Shift+Up').parentElement?.textContent).toContain('Часто используемые каталоги');
    expect(within(dialog).getByText('Alt+Left').parentElement?.textContent).toContain('или Alt+Down');
  });
});

// Строка 3.12 (#333 (г)): донорская `Alt+F4` — сочетание Windows, поэтому справка обязана
// называть выход пунктом меню на других платформах. `currentPlatform()` читает
// `navigator.userAgent`, а jsdom отдаёт строку без имён платформ, так что обе ветки
// ставит сама проверка — иначе она утверждает ветку `unknown`.
describe('клавиша выхода в справке по платформе (TC 3.12)', () => {
  const openKeys = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'help.keys.navigation' }));
    return waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));
  };
  const useUserAgent = (ua: string) => {
    Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
  };

  it('на Windows справка печатает Alt+F4 и границу перехвата', async () => {
    useUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
    try {
      render(<App />);
      const dialog = await openKeys();
      const row = within(dialog).getByText('Alt+F4').parentElement;
      expect(row?.textContent).toContain('не перехватывает');
      expect(row?.textContent).toContain('один страж');
    } finally {
      Reflect.deleteProperty(navigator, 'userAgent');
    }
  });

  it('на macOS выход ведётся пунктом меню без донорской клавиши', async () => {
    useUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15');
    try {
      render(<App />);
      const dialog = await openKeys();
      const row = within(dialog).getByText('Файл → «Закрыть»').parentElement;
      expect(row?.textContent).toContain('оболочка macOS');
      expect(row?.textContent).toContain('не обещается');
      expect(within(dialog).queryByText('Alt+F4')).toBeNull();
    } finally {
      Reflect.deleteProperty(navigator, 'userAgent');
    }
  });
});

describe('ориентация не меняет маршрутизацию (TC 2.10)', () => {
  const left = () => document.querySelector('[data-panel="left"]');
  const right = () => document.querySelector('[data-panel="right"]');

  it('в стопке активная панель остаётся активной, а Tab переводит на другую', async () => {
    render(<App />);
    expect(left()?.getAttribute('data-active')).toBe('true');
    expect(right()?.getAttribute('data-active')).toBe('false');

    fireEvent.keyDown(window, { key: 'o', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('stacked'));

    // Складка панелей — только сетка: перенос активности на другую панель или её
    // сброс здесь означали бы, что пользователь потерял панель, с которой работал.
    expect(left()?.getAttribute('data-active')).toBe('true');
    expect(right()?.getAttribute('data-active')).toBe('false');

    // Переключение панели живёт на клавиатуре, а не на координатах: в стопке тот же
    // `Tab` обязан уводить команды в верхнюю или нижнюю панель.
    fireEvent.keyDown(left()!, { key: 'Tab' });
    // Прежняя активная панель теряет отметку: иначе «активная» подссветка осталась
    // бы на обеих панелях, и пользователь не видел бы, куда уйдёт команда.
    expect(left()?.getAttribute('data-active')).toBe('false');
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(right()?.getAttribute('data-command')).toBe('right:tabs:1'));
    expect(right()?.getAttribute('data-active')).toBe('true');
    // Команда панели — один объект на обе панели, цель в его поле `side`: маршрутизация
    // видна по префиксу, а не по тому, у какой панели атрибут изменился.
    expect(left()?.getAttribute('data-command')).toBe('right:tabs:1');
    expect(right()?.getAttribute('data-command')).toBe('right:tabs:1');
  });

  it('в стопке быстрая кнопка ведёт в другую панель, а не в свою', async () => {
    render(<App />);
    fireEvent.keyDown(window, { key: 'o', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('stacked'));

    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));
    fireEvent.click(quickAction('Копировать'));

    // Приёмник считается по стороне панели, а не по её положению в окне: иначе в
    // стопке кнопка копировала бы каталог в себя же.
    await waitFor(() => expect(mocks.prepareTransfer).toHaveBeenCalledWith(
      ['/tmp/src/a.txt', '/tmp/src/b.txt'],
      '/tmp/dst',
      false,
      '',
    ));
  });

  it('в стопке одна панель прячет неактивную, а не верхнюю', async () => {
    render(<App />);
    fireEvent.keyDown(window, { key: 'o', ctrlKey: true, shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'view.single' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(left()?.getAttribute('data-hidden')).toBe('false');
    expect(right()?.getAttribute('data-hidden')).toBe('true');

    // В стопке «скрытая» панель — нижняя. Если бы режим одной панели прятал её по
    // геометрическому признаку, пользователь видел бы пустую строку вместо своей работы.
    fireEvent.keyDown(left()!, { key: 'Tab' });
    await waitFor(() => expect(right()?.getAttribute('data-hidden')).toBe('false'));
    expect(left()?.getAttribute('data-hidden')).toBe('true');
  });

  it('складка панелей не перезагружает каталоги и не сбрасывает набор вкладок', async () => {
    render(<App />);
    const before = left()?.getAttribute('data-command');
    const tabsBefore = left()?.getAttribute('data-file-panel');

    fireEvent.keyDown(window, { key: 'o', ctrlKey: true, shiftKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(screen.getByRole('button', { name: 'view.stacked' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Новый токен команды означал бы перечитку: в стопке она сбрасывает выделение и
    // позицию курсора, хотя пользователь менял только расположение панелей.
    expect(left()?.getAttribute('data-command')).toBe(before);
    expect(left()?.getAttribute('data-file-panel')).toBe(tabsBefore);
    expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('stacked');
  });
});

describe('App transfer limits', () => {
  it('отдаёт выбранный лимит в шапку и в хранилище', () => {
    render(<App />);
    expect(localStorage.getItem(LIMITS_KEY)).toBe('{"kibPerSec":null,"priority":null}');

    fireEvent.click(screen.getByRole('button', { name: 'Настройки' }));
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Передача' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '10 МБ/с' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));

    const badge = screen.getByText('лимит 10 МБ/с');
    expect(badge.getAttribute('data-transfer-limits')).toBe('лимит 10 МБ/с');
    expect(JSON.parse(localStorage.getItem(LIMITS_KEY) ?? '{}')).toEqual({ kibPerSec: 10240, priority: null });
  });

  it('восстанавливает лимит из хранилища при запуске', () => {
    localStorage.setItem(LIMITS_KEY, JSON.stringify({ kibPerSec: 5120, priority: 'idle' }));
    render(<App />);

    expect(screen.getByText('лимит 5 МБ/с · приоритет минимальный')).toBeTruthy();
  });

  it('не показывает значок, пока настройка по умолчанию', () => {
    render(<App />);

    expect(document.querySelector('[data-transfer-limits]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Настройки' }));
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    // Стартовая страница — «Правка»: chips лимитов появляются только после перехода.
    expect(within(dialog).queryByRole('button', { name: 'Без ограничения' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Передача' }));
    expect(within(dialog).getByRole('button', { name: 'Без ограничения' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('App editor settings', () => {
  const programInPanels = () =>
    ['left', 'right'].map((side) =>
      document.querySelector(`[data-panel="${side}"]`)?.getAttribute('data-editor-program'),
    );
  const gear = () => screen.getByRole('button', { name: 'Настройки' });

  it('отдаёт пустую программу панелям, пока настройка не задана', () => {
    render(<App />);

    // Пустая строка, а не отсутствующий атрибут: панели всегда получают значение,
    // и штатная программа ОС остаётся видима как явный выбор по умолчанию.
    expect(programInPanels()).toEqual(['', '']);
    expect(gear().getAttribute('title')).toBe('Настройки');
  });

  it('применяет программу правки в панели и в хранилище', () => {
    render(<App />);

    fireEvent.click(gear());
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Своя программа для правки' }), {
      target: { value: '  notepad2.exe  ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));

    expect(programInPanels()).toEqual(['notepad2.exe', 'notepad2.exe']);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}')).toEqual({
      editor: 'notepad2.exe',
      columns: { left: null, right: null },
      columnWidths: { left: {}, right: {} },
      hexBytesPerLine: 16,
      saveCmdHistory: false,
      cmdHistory: [],
      showTabLockMark: true,
      tabLockReturnOnSwitch: true,
      quickViewWidth: null,
      windowGeometries: {},
      syncBrowse: false,
      sessionColors: {},
      sshClient: '',
    });
    expect(gear().getAttribute('title')).toBe('Настройки — правка: notepad2.exe');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('восстанавливает программу правки из хранилища при запуске', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ editor: 'micro' }));
    render(<App />);

    expect(programInPanels()).toEqual(['micro', 'micro']);
    expect(gear().getAttribute('title')).toBe('Настройки — правка: micro');
  });

  it('штатной программой отвечает на испорченное хранилище настроек', () => {
    localStorage.setItem(SETTINGS_KEY, '{"editor": {"вложено": 1}}');
    render(<App />);

    expect(programInPanels()).toEqual(['', '']);
    fireEvent.click(gear());
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    expect(
      within(dialog).getByRole('textbox', { name: 'Своя программа для правки' }),
    ).toHaveValue('');
  });
});

describe('App column set (TC 3.6 шаг 1)', () => {
  const gear = () => screen.getByRole('button', { name: 'Настройки' });
  const keysInPanels = () =>
    ['left', 'right'].map((side) =>
      document.querySelector(`[data-panel="${side}"]`)?.getAttribute('data-column-keys'),
    );
  const columnsPage = () => {
    fireEvent.click(gear());
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Колонки' }));
    return dialog;
  };
  const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');

  it('панели ждут штатный набор, пока своего нет', () => {
    render(<App />);

    expect(keysInPanels()).toEqual(['', '']);
    expect(stored()).toEqual({});
  });

  it('применение состава из окна уходит своей панели и в хранилище', () => {
    render(<App />);
    const dialog = columnsPage();

    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Колонка Расширение в левой панели' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));

    // Правая панель остаётся на штатном наборе: у донора составы независимы
    // (`LeftDefColumns`, `RightDefColumns`), поэтому левая галочка не имеет права
    // переставлять правую колонку.
    expect(keysInPanels()).toEqual([JSON.stringify(['name', 'size', 'modified', 'extension']), '']);
    expect(stored().columns).toEqual({ left: ['name', 'size', 'modified', 'extension'], right: null });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('галочки правой панели уходят правой, а не левой', () => {
    render(<App />);
    const dialog = columnsPage();

    // «Изменён» входит в штатный подробный набор, поэтому клик по нему снимает
    // колонку — и снимает только на правой панели: левая остаётся на штатном.
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Колонка Изменён в правой панели' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));

    expect(keysInPanels()).toEqual(['', JSON.stringify(['name', 'size'])]);
    expect(stored().columns).toEqual({ left: null, right: ['name', 'size'] });
  });

  it('свои наборы панелей восстанавливаются из хранилища при запуске', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ editor: 'micro', columns: { left: ['name', 'extension'], right: ['name', 'size'] } }),
    );
    render(<App />);

    expect(keysInPanels()).toEqual([JSON.stringify(['name', 'extension']), JSON.stringify(['name', 'size'])]);
  });

  it('старый общий набор в хранилище переходит на обе панели', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ editor: 'micro', columns: ['name', 'extension'] }));
    render(<App />);

    expect(keysInPanels()).toEqual([
      JSON.stringify(['name', 'extension']),
      JSON.stringify(['name', 'extension']),
    ]);
  });

  it('испорченный набор в хранилище оставляет панели на штатном', () => {
    localStorage.setItem(SETTINGS_KEY, '{"columns": "size"}');
    render(<App />);

    expect(keysInPanels()).toEqual(['', '']);
    const dialog = columnsPage();
    expect(
      within(dialog).getByRole('checkbox', { name: 'Колонка Изменён в левой панели' }),
    ).toBeChecked();
  });

  it('сброс в окне снимает наборы и у панелей, и в хранилище', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ editor: '', columns: { left: ['name', 'extension'], right: ['name', 'extension'] } }),
    );
    render(<App />);
    const dialog = columnsPage();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Сбросить' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));

    expect(keysInPanels()).toEqual(['', '']);
    expect(stored().columns).toEqual({ left: null, right: null });
  });
});

describe('вход в свой набор колонок (TC 3.6 шаг 2)', () => {
  const command = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
  const gear = () => screen.getByRole('button', { name: 'Настройки' });
  const page = () => document.querySelector('[data-settings-page]')?.getAttribute('data-settings-page');
  const keysInPanels = () =>
    ['left', 'right'].map((side) =>
      document.querySelector('[data-panel="' + side + '"]')?.getAttribute('data-column-keys'),
    );

  it('пункт меню отдаёт активной панели команду своего набора', async () => {
    render(<App />);
    expect(command()).toBe('left:refresh:0');

    fireEvent.click(screen.getByRole('button', { name: 'panel.columns-custom' }));
    await waitFor(() => expect(command()).toBe('left:columns-custom:1'));
  });

  it('пункт «Настроить колонки…» открывает окно сразу на странице колонок', () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'settings.columns' }));
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });

    expect(page()).toBe('columns');
    expect(within(dialog).getByRole('button', { name: 'Колонки' })).toHaveAttribute('aria-current', 'page');
    expect(within(dialog).queryByRole('textbox', { name: 'Своя программа для правки' })).toBeNull();
  });

  it('кнопка в шапке остаётся на странице правки', () => {
    render(<App />);

    fireEvent.click(gear());

    expect(page()).toBe('editor');
    expect(screen.getByRole('textbox', { name: 'Своя программа для правки' })).toHaveValue('');
  });

  it('состав из окна, открытого меню, уходит панели и в хранилище', () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'settings.columns' }));
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Колонка Расширение в левой панели' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));

    expect(keysInPanels()).toEqual([JSON.stringify(['name', 'size', 'modified', 'extension']), '']);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}').columns).toEqual({
      left: ['name', 'size', 'modified', 'extension'],
      right: null,
    });
  });

  it('раздел файлов справки перечисляет Shift+F1', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'help.keys.files' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    expect(within(dialog).getByText('Shift+F1').parentElement?.textContent).toContain('Свой набор колонок');
  });
});

// TC 1.6: у донора у опции «Only selected files» нет сочетания клавиш, и относится
// она к панели, а не к списку (.sandbox/tc-help/only_selected.htm). Здесь поэтому
// проверяются только вход из меню «Вид» и независимость сторон; слой сокрытия
// строк закрывает FilePanel.test.tsx.
describe('режим «только выделенные» по панелям (TC 1.6)', () => {
  const left = () => document.querySelector('[data-panel="left"]');
  const right = () => document.querySelector('[data-panel="right"]');
  const mode = (node: Element | null) => node?.getAttribute('data-selected-only');
  const menuFlag = () => document.querySelector('[data-menu-selected-only]')?.getAttribute('data-menu-selected-only');

  it('пункт меню включает режим на активной панели и показывает флажок', async () => {
    render(<App />);
    expect(mode(left())).toBe('off');
    expect(mode(right())).toBe('off');

    fireEvent.click(screen.getByRole('button', { name: 'view.selectedOnly' }));

    expect(mode(left())).toBe('on');
    expect(mode(right())).toBe('off');
    expect(menuFlag()).toBe('on');
  });

  it('после `Tab` пункт относится к новой активной панели', async () => {
    render(<App />);
    fireEvent.keyDown(left()!, { key: 'Tab' });
    await waitFor(() => expect(right()?.getAttribute('data-active')).toBe('true'));

    fireEvent.click(screen.getByRole('button', { name: 'view.selectedOnly' }));

    expect(mode(right())).toBe('on');
    expect(mode(left())).toBe('off');
    expect(menuFlag()).toBe('on');
  });

  it('кнопка плашки гасит режим своей панели, а не активной', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'view.selectedOnly' }));
    fireEvent.keyDown(left()!, { key: 'Tab' });
    await waitFor(() => expect(right()?.getAttribute('data-active')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'view.selectedOnly' }));
    expect(mode(left())).toBe('on');
    expect(mode(right())).toBe('on');

    fireEvent.click(screen.getByRole('button', { name: 'Выйти из режима слева' }));

    expect(mode(left())).toBe('off');
    // Правая осталась активной, и её режим чужая кнопка снимать не имеет права:
    // флажок меню обязан остаться у активной стороны.
    expect(mode(right())).toBe('on');
    expect(menuFlag()).toBe('on');
  });

  it('кнопка правой панели гасит режим справа и снимает флажок меню', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'view.selectedOnly' }));
    fireEvent.keyDown(left()!, { key: 'Tab' });
    await waitFor(() => expect(right()?.getAttribute('data-active')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'view.selectedOnly' }));
    expect(mode(left())).toBe('on');
    expect(mode(right())).toBe('on');

    fireEvent.click(screen.getByRole('button', { name: 'Выйти из режима справа' }));

    expect(mode(right())).toBe('off');
    // Левая — не активная: её режим чужая кнопка не трогает. Флажок меню
    // смотрит на активную сторону, поэтому гаснет вместе с ней.
    expect(mode(left())).toBe('on');
    expect(menuFlag()).toBe('off');
  });
});

describe('история командной строки живёт в приложении (TC 3.7, #255 (а))', () => {
  const rows = (side: 'left' | 'right') =>
    JSON.parse(document.querySelector('[data-panel="' + side + '"]')?.getAttribute('data-cmd-history') ?? '[]') as string[];

  it('список один на обе панели', async () => {
    render(<App />);
    expect(rows('left')).toEqual([]);
    expect(rows('right')).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Записать команду left' }));
    await waitFor(() => expect(rows('right')).toEqual(['net use']));

    // Правая панель видит ту же строку: разделённые списки заставили бы искать
    // нужную команду дважды.
    expect(rows('left')).toEqual(['net use']);
  });

  it('повтор подряд не удваивает запись', async () => {
    render(<App />);
    const button = screen.getByRole('button', { name: 'Записать команду left' });

    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(rows('left')).toEqual(['net use']));

    // Схлопывает слой, а не панель: без него два ENTER подряд вытеснили бы из
    // списка предыдущую команду.
    expect(rows('right')).toEqual(['net use']);
  });
});

describe('сохранение истории команд между запусками (TC 3.7, #255 (а), шаг 3)', () => {
  const historyOf = (side: 'left' | 'right') =>
    JSON.parse(document.querySelector(`[data-panel="${side}"]`)?.getAttribute('data-cmd-history') ?? '[]') as string[];
  const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
  const gear = () => screen.getByRole('button', { name: 'Настройки' });
  const box = () =>
    screen.getByRole('checkbox', { name: 'Сохранять историю команд между запусками' });

  it('штатно новая команда не уходит в хранилище', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Записать команду left' }));
    await waitFor(() => expect(historyOf('left')).toEqual(['net use']));

    // Запись на диск — пассивный эффект, а отрицательное ожидание читается в первом
    // такте: без сброса очереди проверка прошла бы и при работающей записи.
    await act(async () => {});

    // Флаг выключен — список живёт сеансом: пароли в аргументах не должны
    // переживать закрытие окна сами по себе. Записи нет вовсе, а не пустой список.
    expect(localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it('строки из хранилища читаются при запуске и видны обеим панелям', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, saveCmdHistory: true, cmdHistory: ['whoami', 'net use'] }),
    );
    render(<App />);

    expect(historyOf('left')).toEqual(['whoami', 'net use']);
    expect(historyOf('right')).toEqual(['whoami', 'net use']);
  });

  it('битый список в хранилище не роняет запуск и не попадает в панель', () => {
    localStorage.setItem(SETTINGS_KEY, '{"saveCmdHistory": true, "cmdHistory": "whoami"}');
    render(<App />);

    // Разбор держит слой: не-массив даёт пустой список, а не символы строки и не
    // падение на первом же рендере.
    expect(historyOf('left')).toEqual([]);
  });

  it('включённое сохранение дописывает новую команду в хранилище', async () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, saveCmdHistory: true }));
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Записать команду left' }));
    await waitFor(() => expect(stored().cmdHistory).toEqual(['net use']));

    // Запись идёт через слой настроек: вторая копия настроек, записанная мимо него,
    // потеряла бы остальные поля.
    expect(stored().saveCmdHistory).toBe(true);
    expect(stored().editor).toBe('');
  });

  it('снятие строки из окна истории снимает её и с диска', async () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, saveCmdHistory: true, cmdHistory: ['whoami'] }),
    );
    render(<App />);
    await waitFor(() => expect(historyOf('left')).toEqual(['whoami']));

    fireEvent.click(screen.getByRole('button', { name: 'Убрать команду left' }));
    await waitFor(() => expect(stored().cmdHistory).toEqual([]));
  });

  it('галочка в окне настроек сохраняет уже набранное в сеансе', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Записать команду left' }));
    await waitFor(() => expect(historyOf('left')).toEqual(['net use']));

    fireEvent.click(gear());
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Команды' }));
    expect(within(dialog).getByText('Строк в этом сеансе: 1. Пока галочка снята, на диск не уходит ничего.')).toBeVisible();
    fireEvent.click(box());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));

    await waitFor(() => expect(stored().cmdHistory).toEqual(['net use']));
    expect(stored().saveCmdHistory).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('снятая галочка стирает список из хранилища', async () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, saveCmdHistory: true, cmdHistory: ['whoami', 'net use'] }),
    );
    render(<App />);
    await waitFor(() => expect(historyOf('left')).toEqual(['whoami', 'net use']));

    fireEvent.click(gear());
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Команды' }));
    expect(within(dialog).getByRole('checkbox', { name: 'Сохранять историю команд между запусками' })).toBeChecked();
    fireEvent.click(box());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));

    await waitFor(() => expect(stored().cmdHistory).toEqual([]));
    expect(stored().saveCmdHistory).toBe(false);
    // Сеанс не сбрасывается: снятие флага относится к диску, а не к тому, что
    // пользователь уже набрал.
    expect(historyOf('left')).toEqual(['whoami', 'net use']);
  });
});


describe('окно истории команд строки панели (TC 3.7, #255 (а), шаг 2)', () => {
  const left = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
  const right = () => document.querySelector('[data-panel="right"]')?.getAttribute('data-command');
  const historyOf = (side: 'left' | 'right') =>
    JSON.parse(document.querySelector(`[data-panel="${side}"]`)?.getAttribute('data-cmd-history') ?? '[]') as string[];

  it('Alt+F8 отдаёт активной панели команду окна истории', async () => {
    render(<App />);

    fireEvent.keyDown(window, { key: 'F8', altKey: true });
    await waitFor(() => expect(left()).toBe('left:cmd-history:1'));
    expect(right()).not.toBe('right:cmd-history:1');
  });

  it('Alt+Shift+F8 окно не открывает', async () => {
    // Сдвиг у `F8` занят другими клавишами плана, и общая ветка обязана его
    // отсекать: иначе первый счётчик достался бы не той клавише.
    render(<App />);

    fireEvent.keyDown(window, { key: 'F8', altKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'F8', altKey: true });
    await waitFor(() => expect(left()).toBe('left:cmd-history:1'));
  });

  it('снятая правой панелью запись исчезает из списка обеих', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Записать команду left' }));
    await waitFor(() => expect(historyOf('left')).toEqual(['net use']));
    fireEvent.click(screen.getByRole('button', { name: 'Убрать команду right' }));

    await waitFor(() => expect(historyOf('right')).toEqual([]));
    expect(historyOf('left')).toEqual([]);
  });

  it('команда окна доходит до правой панели, когда активна она', async () => {
    render(<App />);

    // `Tab` в панели меняет активную: окно обязано открыться там, где сейчас
    // работает пользователь.
    fireEvent.keyDown(document.querySelector('[data-panel="left"]')!, { key: 'Tab' });
    fireEvent.keyDown(window, { key: 'F8', altKey: true });
    await waitFor(() => expect(right()).toBe('right:cmd-history:1'));
  });
});

/// #329: `formatCount` сам добавляет склоняемое слово, поэтому там, где метка уже
/// называет счётчик, получается повтор («Объектов: 2 объекта»). Проверки читают текст
/// строк — логика счётчиков при этом не меняется.
describe('счётчики в диалогах без повтора слова', () => {
  /// В info-диалоге метка и значение лежат в двух колонках сетки, поэтому значение —
  /// сосед метки, а не часть общего текста.
  const rowValue = (label: string) => {
    const cell = within(screen.getByRole('dialog', { name: 'Свойства выделения' })).getByText(label);
    return cell.nextElementSibling?.textContent ?? null;
  };

  it('Alt+Enter выводит окно свойств выделения', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));

    fireEvent.keyDown(window, { key: 'Enter', altKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Свойства' });
    expect(within(dialog).getByText('a.txt')).toBeInTheDocument();
  });

  it('обычный Enter окно свойств не открывает', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));

    fireEvent.keyDown(window, { key: 'Enter' });
    // Свойства собираются асинхронно: без флеша микрозадач отсутствие диалога значит
    // лишь «ещё не успело доехать», и мутант с пропущенным Alt выживает.
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('строка объектов при выделенном всём каталоге держит голое число', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));

    fireEvent.keyDown(window, { key: 'Enter', altKey: true });

    await screen.findByRole('dialog', { name: 'Свойства выделения' });
    expect(rowValue('Объектов')).toBe('2');
  });

  it('строка объектов для двух отмеченных строк держит голое число', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));

    fireEvent.keyDown(window, { key: 'Enter', altKey: true });

    await screen.findByRole('dialog', { name: 'Свойства выделения' });
    expect(rowValue('Объектов')).toBe('2');
    expect(rowValue('Размер файлов')).toBe('3 Б');
  });

  it('сводка ёмкости называет объекты один раз', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Скопировать?' });
    expect(dialog).toHaveTextContent('Оценка объёма');

    // Разделитель разрядов — тонкий пробел, поэтому проверка берёт хвост строки,
    // где чисел с разрядами нет.
    expect(dialog.textContent).toContain('; 2 объекта, свободных inodes 100.');
    expect(dialog.textContent).not.toMatch(/объект[а-я]*\s*\d/u);
    expect(dialog.textContent).not.toMatch(/inodes\s*\d+\s*объект/u);
  });

  it('сводка ёмкости не обещает иноды, когда файловая система их не отдаёт', async () => {
    // FS без инод (SMB, ExFAT): условие строки обязано быть на `&&` — иначе вместо
    // молчания появляется «свободных inodes null».
    mocks.checkTransferCapacity.mockResolvedValueOnce({
      requiredBytes: 3,
      availableBytes: null,
      freeInodes: null,
      estimatedEntries: 2,
      warnings: [],
      blockedReason: null,
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Скопировать?' });

    expect(dialog.textContent).toContain('Оценка объёма: 3 Б; 2 объекта.');
    expect(dialog.textContent).not.toContain('inodes');
  });

  it('сводка ёмкости без счётчиков остаётся одной фразой', async () => {
    // Ни объёма объектов, ни инод: строка не должна заканчиваться пустым перечислением.
    mocks.checkTransferCapacity.mockResolvedValueOnce({
      requiredBytes: 3,
      availableBytes: 1_000,
      freeInodes: null,
      estimatedEntries: null,
      warnings: [],
      blockedReason: null,
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить всё слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть правый приёмник' }));

    fireEvent.click(screen.getByRole('button', { name: /Копировать.*F5/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Скопировать?' });

    // Разделитель разрядов — тонкий пробел, поэтому `\s` вместо литерального пробела.
    expect(dialog.textContent).toMatch(/свободно 1\s000 Б\./);
    expect(dialog.textContent).not.toMatch(/Б;\s*\./);
  });
});

/// TC 1.11 (`Ctrl+L`, «Подсчитать занимаемое место»). Панель в этом файле замокана,
/// поэтому здесь проверяется ровно то, за что отвечает приложение: какие пути ушли на
/// обход, как строки потока легли в список, и что закрытие окна сняло запрос тем же
/// id. Тексты строк и слияние потока живут в `occupiedSpace.test.ts`.
describe('подсчёт занятого места в приложении (TC 1.11)', () => {
  /// Строка обхода: поля заполняются литералами, а не берутся из слоя, иначе проверка
  /// сверяла бы код сам с собой (правило о само согласованных утверждениях).
  const footRow = (path: string, over: Record<string, unknown> = {}) => ({
    path,
    bytes: 0,
    files: 0,
    dirs: 0,
    scanned: 0,
    incomplete: false,
    cancelled: false,
    error: null,
    ...over,
  });
  const spaceAnswer = (
    requestId: string,
    rows: Array<Record<string, unknown>>,
    over: Record<string, unknown> = {},
  ) => ({
    requestId,
    rows: rows.map((row) => footRow(String(row.path ?? ''), row)),
    bytes: 0,
    files: 0,
    dirs: 0,
    scanned: 0,
    incomplete: false,
    cancelled: false,
    skipped: 0,
    ...over,
  });
  const spaceEvent = (requestId: string, row: Record<string, unknown>, index: number, remaining: number) => ({
    requestId,
    row: footRow(String(row.path ?? ''), row),
    index,
    remaining,
  });
  const panel = () => screen.queryByRole('dialog', { name: 'Занятое место' });
  const rowsOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-space-row]')).map((node) => node.getAttribute('data-space-row'));
  const valuesOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-space-value]')).map((node) => node.textContent ?? '');
  const namesOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-space-name]')).map((node) => node.textContent ?? '');
  const progressOf = (root: HTMLElement) =>
    root.querySelector('[data-space-progress]')?.textContent ?? '';
  const summaryOf = (root: HTMLElement) => root.querySelector('[data-space-summary]')?.textContent ?? '';
  const logLines = () =>
    Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
      level: node.getAttribute('data-log'),
      text: node.textContent ?? '',
    }));
  const told = (text: string, level: string) =>
    logLines().some((line) => line.level === level && line.text === text);
  const flash = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('Ctrl+L ведёт обход по путям пометки и держит строки открытыми до ответа', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.selectionFootprint.mockImplementation(
      () => new Promise((resolve) => { held.finish = resolve; }),
    );
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));

    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(mocks.selectionFootprint).toHaveBeenCalledTimes(1));
    const [paths, requestId] = mocks.selectionFootprint.mock.calls[0];
    expect(paths).toEqual(['/tmp/src/one/x.txt', '/tmp/src/two/y.txt']);
    expect(typeof requestId).toBe('string');

    // До ответа ни одна строка не закрыта: список показан целиком, и «считаю…» отличает
    // незакрытую строку от «не посчитано», которое появляется после отказа или снятия.
    expect(rowsOf(dialog)).toEqual(['pending', 'pending']);
    expect(namesOf(dialog)).toEqual(['x.txt', 'y.txt']);
    expect(valuesOf(dialog)).toEqual(['считаю…', 'считаю…']);
    expect(progressOf(dialog)).toBe('занятое место: считаю 0 из 2');
    expect(summaryOf(dialog)).toBe('итог: 0 Б, 0 файлов, 0 каталогов, 2 объекта не посчитано');
    expect(dialog.querySelector('[data-space-state]')?.getAttribute('data-space-state')).toBe('running');
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toBeEnabled();

    held.finish?.(spaceAnswer(String(requestId), [
      footRow('/tmp/src/one/x.txt', { bytes: 1, files: 1, dirs: 0, scanned: 1 }),
      footRow('/tmp/src/two/y.txt', { bytes: 2, files: 2, dirs: 0, scanned: 1 }),
    ], { bytes: 3, files: 3, scanned: 2 }));
    await waitFor(() => expect(progressOf(dialog)).toBe('занятое место: посчитано 2 из 2'));
    expect(rowsOf(dialog)).toEqual(['ready', 'ready']);
    expect(dialog.querySelector('[data-space-state]')?.getAttribute('data-space-state')).toBe('done');
    expect(valuesOf(dialog)).toEqual(['1 Б, 1 файл, 0 каталогов', '2 Б, 2 файла, 0 каталогов']);
    expect(summaryOf(dialog)).toBe('итог: 3 Б, 3 файла, 0 каталогов');
    expect(told('подсчёт занятого места: 3 Б, 3 файла на 2 объекта', 'info')).toBe(true);
    // Обход закрыт — кнопка снятия больше не нужна: повторный вызов только стёр бы слово
    // «снято», если пользователь успел нажать её до ответа.
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toBeDisabled();
  });

  it('пункт меню ведёт тот же запрос, что клавиша', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));

    fireEvent.click(screen.getByRole('button', { name: 'file.space' }));

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(mocks.selectionFootprint).toHaveBeenCalledTimes(1));
    expect(mocks.selectionFootprint.mock.calls[0][0]).toEqual(['/tmp/src/one/x.txt', '/tmp/src/two/y.txt']);
    held.finish?.(spaceAnswer(String(mocks.selectionFootprint.mock.calls[0][1]), []));
    await waitFor(() => expect(progressOf(dialog)).toBe('занятое место: посчитано 0 из 2'));
  });

  it('строка потока заполняет свою строку до ответа команды', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    const stream: { emit?: (event: unknown) => void; closed?: boolean } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    mocks.subscribeToSpaceProgress.mockImplementation(async (handler: (event: unknown) => void) => {
      stream.emit = handler;
      return () => { stream.closed = true; };
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(stream.emit).toBeDefined());

    // Первая строка потока: позиция берётся из чисел бэкенда, а не из длины списка, —
    // снятие видно по строке раньше, чем разрешится промис команды.
    act(() => {
      stream.emit?.(spaceEvent(String(mocks.selectionFootprint.mock.calls[0][1]), {
        path: '/tmp/src/one/x.txt', bytes: 4096, files: 7, dirs: 1, scanned: 9, incomplete: true,
      }, 0, 1));
    });
    await flash();
    expect(rowsOf(dialog)).toEqual(['ready', 'pending']);
    expect(valuesOf(dialog)).toEqual(['не менее 4.00 КиБ, 7 файлов, 1 каталог', 'считаю…']);
    expect(progressOf(dialog)).toBe('занятое место: считаю 1 из 2');
    expect(summaryOf(dialog)).toBe('итог: не менее 4.00 КиБ, 7 файлов, 1 каталог, 1 объект не посчитано');

    // Чужой `requestId` список портить не обязан: подсчёт можно перезапустить, не
    // закрывая диалог, и старый поток не имеет права писать в новые строки.
    act(() => {
      stream.emit?.(spaceEvent('чужой-запрос', { path: '/tmp/src/two/y.txt', bytes: 9, files: 9, dirs: 9 }, 1, 0));
    });
    await flash();
    expect(rowsOf(dialog)).toEqual(['ready', 'pending']);
    expect(progressOf(dialog)).toBe('занятое место: считаю 1 из 2');

    held.finish?.(spaceAnswer(String(mocks.selectionFootprint.mock.calls[0][1]), [
      footRow('/tmp/src/one/x.txt', { bytes: 4096, files: 7, dirs: 1, scanned: 9, incomplete: true }),
      footRow('/tmp/src/two/y.txt', { bytes: 2, files: 2, dirs: 0, scanned: 1 }),
    ], { bytes: 4098, files: 9, dirs: 1, scanned: 10, incomplete: true }));
    await waitFor(() => expect(rowsOf(dialog)).toEqual(['ready', 'ready']));
    // Первая строка остаётся собой из потока, вторая дописана ответом: порядок списка —
    // по запросу пользователя, а не по порядку прихода строк.
    expect(valuesOf(dialog)).toEqual(['не менее 4.00 КиБ, 7 файлов, 1 каталог', '2 Б, 2 файла, 0 каталогов']);
    expect(told('подсчёт занятого места: не менее 4.00 КиБ, 9 файлов на 2 объекта', 'info')).toBe(true);
    // Подписка снимается на закрытии запроса: иначе второй подсчёт читал бы строки
    // первого, и список пополнялся бы после ответа команды.
    expect(stream.closed).toBe(true);
  });

  it('«Отмена» снимает обход по id запроса и оставляет незакрытые строки названными', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(mocks.selectionFootprint).toHaveBeenCalledTimes(1));
    const requestId = String(mocks.selectionFootprint.mock.calls[0][1]);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    await waitFor(() => expect(mocks.cancelSelectionFootprint).toHaveBeenCalledWith(requestId));
    // Гасится сразу, без ответа команды: повторный вызов обхода уже снят, и вторая
    // попытка только перезаписала бы состояние, которое пользователь остановил.
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toBeDisabled();

    // Бэкенд отвечает снятием и только первой строкой: снятый обход не доходит до хвоста
    // списка, и вторая строка обязана называть причину, а не молчать как строка после
    // отказа команды.
    held.finish?.(spaceAnswer(requestId, [
      footRow('/tmp/src/one/x.txt', { bytes: 1, files: 1, dirs: 0, scanned: 1 }),
    ], { bytes: 1, files: 1, scanned: 1, cancelled: true, skipped: 1 }));
    await waitFor(() => expect(progressOf(dialog)).toBe('занятое место: подсчёт снят на 1 из 2'));
    expect(rowsOf(dialog)).toEqual(['ready', 'pending']);
    expect(valuesOf(dialog)).toEqual(['1 Б, 1 файл, 0 каталогов', 'не посчитано: подсчёт снят']);
    expect(told('подсчёт занятого места: 1 Б, 1 файл на 2 объекта (снято)', 'warning')).toBe(true);
  });

  it('закрытие окна во время обхода снимает тот же запрос', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(mocks.selectionFootprint).toHaveBeenCalledTimes(1));
    const requestId = String(mocks.selectionFootprint.mock.calls[0][1]);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Закрыть' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.cancelSelectionFootprint).toHaveBeenCalledWith(requestId);
    // Ответ приходит в уже закрытое окно, и журнал обязан назвать его всё равно:
    // результат обхода пользователь читает по списку действий, а не по диалогу.
    held.finish?.(spaceAnswer(requestId, [], { cancelled: true, skipped: 2 }));
    await waitFor(() =>
      expect(told('подсчёт занятого места: 0 Б, 0 файлов на 2 объекта (снято)', 'warning')).toBe(true),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('отказ обхода остаётся в окне и в журнале уровнем ошибки', async () => {
    // Без подстановки работает отказ слоя `files.ts` вне Tauri — тот, что пользователь
    // увидит в демо-режиме. Молчание здесь означало бы «чисел нет, и причины нет».
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));

    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(summaryOf(dialog)).toBe('итог неизвестен: В демо-режиме занятое место выделения не измеряется'));
    expect(progressOf(dialog)).toBe('занятое место: посчитано 0 из 2');
    expect(rowsOf(dialog)).toEqual(['pending', 'pending']);
    expect(valuesOf(dialog)).toEqual(['не посчитано', 'не посчитано']);
    expect(told('Подсчёт занятого места: В демо-режиме занятое место выделения не измеряется', 'error')).toBe(true);
  });

  it('без пометки и курсора подсчёт отказывает и не зовёт обход', async () => {
    render(<App />);

    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });
    await flash();

    expect(panel()).toBeNull();
    expect(mocks.selectionFootprint).not.toHaveBeenCalled();
    expect(told('Подсчёт занятого места: нечего считать: ни один объект не помечен и курсор не стоит на строке', 'warning')).toBe(true);
  });

  it('пустая пометка берёт строку под курсором, а удалённая строка отказывает по имени', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Курсор на каталог left' }));

    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(mocks.selectionFootprint).toHaveBeenCalledTimes(1));
    expect(mocks.selectionFootprint.mock.calls[0][0]).toEqual(['/tmp/left/docs']);
    expect(within(dialog).getAllByText('docs')).toHaveLength(1);
    const requestId = String(mocks.selectionFootprint.mock.calls[0][1]);
    held.finish?.(spaceAnswer(requestId, [footRow('/tmp/left/docs', { bytes: 3072, files: 4, dirs: 2, scanned: 7 })], {
      bytes: 3072, files: 4, dirs: 2, scanned: 7,
    }));
    await waitFor(() => expect(summaryOf(dialog)).toBe('итог: 3.00 КиБ, 4 файла, 2 каталога'));

    // Удалённый курсор: своего обхода по SSH у команды нет, и вместо нуля по чужому
    // диску называется объект (#341). Снятие диалога — тот же путь, что кнопка.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Курсор на удалённый left' }));

    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });
    await flash();

    expect(panel()).toBeNull();
    expect(mocks.selectionFootprint).toHaveBeenCalledTimes(1);
    expect(told('Подсчёт занятого места: занятое место удалённого объекта не считается: onhost.txt', 'warning')).toBe(true);
  });

  it('Shift поверх Ctrl+L на русской раскладке остаётся вне подсчёта', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));

    // `Ctrl+Shift+Л` на русской раскладке: ветка закрепления вкладки выше сравнивает
    // `key` и своего символа не находит, а подсчёт обязан отказаться — он без Shift.
    fireEvent.keyDown(window, { key: 'Л', code: 'KeyL', ctrlKey: true, shiftKey: true });
    await flash();
    expect(panel()).toBeNull();
    expect(mocks.selectionFootprint).not.toHaveBeenCalled();

    // Та же клавиша без сдвига на той же раскладке — свой вход: сверка идёт по `code`.
    const held: { finish?: (value: unknown) => void } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    fireEvent.keyDown(window, { key: 'л', code: 'KeyL', ctrlKey: true });
    await screen.findByRole('dialog', { name: 'Занятое место' });
    held.finish?.(spaceAnswer(String(mocks.selectionFootprint.mock.calls[0][1]), []));
  });

  it('строка потока после снятия не возвращает кнопку в работу', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    const stream: { emit?: (event: unknown) => void; closed?: boolean } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    mocks.subscribeToSpaceProgress.mockImplementation(async (handler: (event: unknown) => void) => {
      stream.emit = handler;
      return () => { stream.closed = true; };
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(stream.emit).toBeDefined());
    const requestId = String(mocks.selectionFootprint.mock.calls[0][1]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    await waitFor(() => expect(mocks.cancelSelectionFootprint).toHaveBeenCalledWith(requestId));

    // Снятие однократное: строка потока после нажатия не имеет права вернуть кнопку в
    // работу, иначе пользователь видел бы «считаю» там, где обход уже остановлен.
    act(() => {
      stream.emit?.(spaceEvent(requestId, { path: '/tmp/src/one/x.txt', bytes: 5, files: 1, dirs: 0 }, 0, 1));
    });
    await flash();
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toBeDisabled();
    // Ответ бэкенда держит ту же строку, что уже отдана потоком: журнал и диалог
    // обязаны назвать одно число, иначе пользователь сверял бы итог по другому списку.
    held.finish?.(spaceAnswer(requestId, [
      footRow('/tmp/src/one/x.txt', { bytes: 5, files: 1, dirs: 0, scanned: 1 }),
    ], { bytes: 5, files: 1, scanned: 1, cancelled: true, skipped: 1 }));
    await waitFor(() => expect(progressOf(dialog)).toBe('занятое место: подсчёт снят на 1 из 2'));
    // Первая строка остаётся числами из потока, вторая называется снятой: ответ команды
    // не имеет права ни стереть пришедшее, ни выставить его посчитанным.
    expect(valuesOf(dialog)).toEqual(['5 Б, 1 файл, 0 каталогов', 'не посчитано: подсчёт снят']);
    expect(told('подсчёт занятого места: 5 Б, 1 файл на 2 объекта (снято)', 'warning')).toBe(true);
  });

  it('перезапуск подсчёта не принимает строки старого потока', async () => {
    const held: Array<{ finish?: (value: unknown) => void }> = [];
    const streams: Array<(event: unknown) => void> = [];
    mocks.selectionFootprint.mockImplementation(
      () => new Promise((resolve) => { held.push({ finish: resolve }); }),
    );
    mocks.subscribeToSpaceProgress.mockImplementation(async (handler: (event: unknown) => void) => {
      streams.push(handler);
      return () => {};
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });
    await waitFor(() => expect(mocks.selectionFootprint).toHaveBeenCalledTimes(1));
    const first = String(mocks.selectionFootprint.mock.calls[0][1]);

    // Закрытие снимает обход, но поток прежнего запроса ещё жив: промис команды не
    // разрешён, и строка могла уйти до того, как бэкенд заметит снятие.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(mocks.cancelSelectionFootprint).toHaveBeenCalledWith(first));
    expect(mocks.subscribeToSpaceProgress).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });
    await waitFor(() => expect(mocks.selectionFootprint).toHaveBeenCalledTimes(2));
    const dialog = screen.getByRole('dialog', { name: 'Занятое место' });
    const second = String(mocks.selectionFootprint.mock.calls[1][1]);
    expect(second).not.toBe(first);
    expect(mocks.subscribeToSpaceProgress).toHaveBeenCalledTimes(2);

    // Строка прежнего запроса идёт по пути, который есть и в новом списке: иначе окно
    // отреагировало бы на любой id, а не на чужой.
    act(() => {
      streams[0](spaceEvent(first, { path: '/tmp/src/one/x.txt', bytes: 4096, files: 7, dirs: 1, scanned: 9 }, 0, 1));
    });
    await flash();
    expect(progressOf(dialog)).toBe('занятое место: считаю 0 из 2');
    expect(valuesOf(dialog)).toEqual(['считаю…', 'считаю…']);

    // Тот же жест под своим id двигает строки: сверка обязана глушить чужой поток, а не
    // весь подсчёт.
    act(() => {
      streams[1](spaceEvent(second, { path: '/tmp/src/one/x.txt', bytes: 5, files: 1, dirs: 0, scanned: 1 }, 0, 1));
    });
    await flash();
    expect(progressOf(dialog)).toBe('занятое место: считаю 1 из 2');
    expect(valuesOf(dialog)).toEqual(['5 Б, 1 файл, 0 каталогов', 'считаю…']);

    held[0].finish?.(spaceAnswer(first, [], { cancelled: true, skipped: 2 }));
    held[1].finish?.(spaceAnswer(second, [], { cancelled: true, skipped: 2 }));
    await flash();
  });

  it('окно после ответа обхода не шлёт снятие завершённого запроса', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(mocks.selectionFootprint).toHaveBeenCalledTimes(1));
    const requestId = String(mocks.selectionFootprint.mock.calls[0][1]);
    held.finish?.(spaceAnswer(requestId, [
      footRow('/tmp/src/one/x.txt', { bytes: 1, files: 1, dirs: 0, scanned: 1 }),
      footRow('/tmp/src/two/y.txt', { bytes: 2, files: 2, dirs: 0, scanned: 1 }),
    ], { bytes: 3, files: 3, scanned: 2 }));
    await waitFor(() => expect(progressOf(dialog)).toBe('занятое место: посчитано 2 из 2'));

    // Обход уже закрыт ответом: снятие по тому же id ушло бы в реестр, где его нет, и
    // журнал написал бы «снято» там, где числа посчитаны.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Закрыть' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.cancelSelectionFootprint).not.toHaveBeenCalled();
  });

  it('в окне подсчёта остаётся кнопка панели, а не пара «Отмена»', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    // Снятие обхода живёт в самой панели: окно подсчёта относится к поверхностям, у которых
    // свои действия, иначе под списком появились бы две одинаковые кнопки разного смысла.
    // Широкая сетка — то же решение: у панели со своим списком есть что показывать.
    expect(within(dialog).getAllByRole('button', { name: 'Отмена' })).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toHaveAttribute('data-space-cancel');
    expect(dialog.className).toContain('w-[620px]');

    held.finish?.(spaceAnswer(String(mocks.selectionFootprint.mock.calls[0][1]), []));
    await flash();
  });

  it('справка называет Ctrl+L и отказ для удалённого пути', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'help.keys.files' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));
    // Клавиша без строки справки остаётся находкой из журнала: пользователь обязан прочесть
    // и правило донора (помеченные, иначе курсор), и отказ для чужого диска.
    const row = within(dialog).getByText('Ctrl+L').parentElement;
    expect(row?.textContent).toContain('Подсчитать занимаемое место');
    expect(row?.textContent).toContain('без пометки — строка под курсором');
    expect(row?.textContent).toContain('обхода по SSH у команды нет');
  });

  it('строка отказа пути помечается отказом, а не нулями', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.selectionFootprint.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true });

    const dialog = await screen.findByRole('dialog', { name: 'Занятое место' });
    await waitFor(() => expect(mocks.selectionFootprint).toHaveBeenCalledTimes(1));
    const requestId = String(mocks.selectionFootprint.mock.calls[0][1]);
    // Отказ чтения самого объекта приходит строкой ответа, а не отказом команды: второй
    // путь посчитан, и итог обязан назвать оба числа отдельно.
    held.finish?.(spaceAnswer(requestId, [
      footRow('/tmp/src/one/x.txt', { bytes: 0, files: 0, dirs: 0, scanned: 0, error: 'Отказано в доступе' }),
      footRow('/tmp/src/two/y.txt', { bytes: 2, files: 2, dirs: 0, scanned: 1 }),
    ], { bytes: 2, files: 2, scanned: 3 }));
    await waitFor(() => expect(rowsOf(dialog)).toEqual(['error', 'ready']));
    // «0 Б» без причины читалось бы как пустой файл, поэтому строка называет отказ,
    // а итог ведёт такие объекты отдельной цифрой.
    expect(valuesOf(dialog)).toEqual(['нет доступа: Отказано в доступе', '2 Б, 2 файла, 0 каталогов']);
    expect(summaryOf(dialog)).toBe('итог: 2 Б, 2 файла, 0 каталогов, 1 объект без доступа');
    expect(progressOf(dialog)).toBe('занятое место: посчитано 2 из 2');
  });
});

/// TC 1.12 («Проверить контрольные суммы…»). Панель и журнал в этом файле замоканы,
/// поэтому здесь проверяется обвязка: какие строки ушли на площадку, чем отказывает
/// каждый вход и как вердикты легли в окно. Разбор списка и сверка — в
/// `src/lib/checksums.test.ts` и `src-tauri/src/checksums.rs`.
describe('сверка контрольных сумм в приложении (TC 1.12)', () => {
  const utf8 = new TextEncoder();
  /// Строка ответа площадки заполняется литералами, а не берётся из слоя: иначе
  /// проверка сверяла бы код сам с собой.
  const vRow = (path: string, over: Record<string, unknown> = {}) => ({
    path,
    name: path.split('/').pop() ?? path,
    algorithm: 'crc32',
    expected: '4a3f1b2c',
    actual: null,
    state: 'ok',
    error: null,
    ...over,
  });
  const verifyAnswer = (
    requestId: string,
    rows: Array<Record<string, unknown>>,
    over: Record<string, unknown> = {},
  ) => ({
    requestId,
    rows: rows.map((row) => vRow(String(row.path ?? ''), row)),
    ok: 0,
    failed: 0,
    missing: 0,
    errored: 0,
    cancelled: false,
    ...over,
  });
  const stateOf = (root: HTMLElement) =>
    root.querySelector('[data-verify-state]')?.getAttribute('data-verify-state') ?? '';
  const rowsOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-verify-row]')).map((node) => node.getAttribute('data-verify-row'));
  const namesOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-verify-name]')).map((node) => node.textContent ?? '');
  const valuesOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-verify-value]')).map((node) => node.textContent ?? '');
  const progressOf = (root: HTMLElement) => root.querySelector('[data-verify-progress]')?.textContent ?? '';
  const summaryOf = (root: HTMLElement) => root.querySelector('[data-verify-summary]')?.textContent ?? '';
  const refusedOf = (root: HTMLElement) => root.querySelector('[data-verify-refused]')?.textContent ?? '';
  const logLines = () =>
    Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
      level: node.getAttribute('data-log'),
      text: node.textContent ?? '',
    }));
  const told = (text: string, level: string) =>
    logLines().some((line) => line.level === level && line.text === text);
  const flash = () => new Promise((resolve) => setTimeout(resolve, 0));
  /// Один список с двумя объектами: второй файл пометки отдаёт пустое тело, чтобы
  /// смешение строк двух списков не осталось незамеченным.
  const twoObjects = (path: string) =>
    utf8.encode(path.endsWith('x.txt') ? 'a.txt 4A3F1B2C\nb.txt deadbeef\n' : '');
  const start = async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));
    const panel = await screen.findByRole('dialog', { name: 'Контрольные суммы' });
    await waitFor(() => expect(mocks.verifyChecksums).toHaveBeenCalledTimes(1));
    return panel;
  };

  it('пункт меню читает списки пометки и держит строки открытыми до ответа', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) => twoObjects(path));
    const held: { finish?: (value: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();

    const [entries, requestId] = mocks.verifyChecksums.mock.calls[0];
    // Имена разрешаются относительно каталога самого списка (`/tmp/src/one/x.txt` →
    // `/tmp/src/one`), а не каталога панели: иначе сверка сравнила бы другие файлы.
    // Регистр отпечатка SFV заглавный — в плане он обязан стать строчным.
    expect(entries).toEqual([
      { name: 'a.txt', path: '/tmp/src/one/a.txt', digest: '4a3f1b2c', algorithm: 'crc32' },
      { name: 'b.txt', path: '/tmp/src/one/b.txt', digest: 'deadbeef', algorithm: 'crc32' },
    ]);
    expect(typeof requestId).toBe('string');
    expect(stateOf(panel)).toBe('running');
    expect(namesOf(panel)).toEqual(['a.txt', 'b.txt']);
    expect(rowsOf(panel)).toEqual(['pending', 'pending']);
    expect(valuesOf(panel)).toEqual(['сверяю…', 'сверяю…']);
    expect(progressOf(panel)).toBe('сверка сумм: проверяю 0 из 2');
    expect(refusedOf(panel)).toBe('');
    expect(within(panel).getByRole('button', { name: 'Отмена' })).toBeEnabled();

    held.finish?.(verifyAnswer(String(requestId), [
      vRow('/tmp/src/one/a.txt'),
      vRow('/tmp/src/one/b.txt', { expected: 'deadbeef' }),
    ], { ok: 2 }));
    await waitFor(() => expect(progressOf(panel)).toBe('сверка сумм: сверено 2 из 2'));
    expect(stateOf(panel)).toBe('done');
    expect(rowsOf(panel)).toEqual(['ok', 'ok']);
    expect(valuesOf(panel)).toEqual(['CRC32: совпало', 'CRC32: совпало']);
    expect(summaryOf(panel)).toBe('итог: совпало 2 объекта, не совпало 0 объектов');
    expect(told('сверка сумм: всё сошлось — 2 объекта', 'info')).toBe(true);
    // Обход закрыт: повторное снятие только стёрло бы слово «снята» из строки прогресса.
    expect(within(panel).getByRole('button', { name: 'Отмена' })).toBeDisabled();
  });

  it('строка потока закрывает свою строку, чужой запрос список не трогает', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) => twoObjects(path));
    const held: { finish?: (value: unknown) => void } = {};
    const stream: { emit?: (event: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    mocks.subscribeToVerifyProgress.mockImplementation(async (handler: (event: unknown) => void) => {
      stream.emit = handler;
      return () => {};
    });
    const panel = await start();
    const requestId = String(mocks.verifyChecksums.mock.calls[0][1]);
    await waitFor(() => expect(stream.emit).toBeDefined());

    act(() => {
      stream.emit?.({
        requestId,
        row: vRow('/tmp/src/one/a.txt', { state: 'fail', actual: 'ffffffff' }),
        index: 0,
        remaining: 1,
      });
    });
    await flash();
    // Позиция берётся из чисел бэкенда, а не из длины списка: снятие видно по строке
    // раньше, чем разрешится промис команды.
    expect(rowsOf(panel)).toEqual(['fail', 'pending']);
    expect(valuesOf(panel)).toEqual(['CRC32: не совпало, посчитано ffffffff', 'сверяю…']);
    expect(progressOf(panel)).toBe('сверка сумм: проверяю 1 из 2');
    expect(summaryOf(panel)).toBe('итог: совпало 0 объектов, не совпало 1 объект, не сверено 1 объект');

    // Чужой `requestId`: сверку можно перезапустить, не закрывая окно, и старый поток
    // не имеет права писать в новые строки.
    act(() => {
      stream.emit?.({
        requestId: 'другой-запрос',
        row: vRow('/tmp/src/one/b.txt', { state: 'fail', actual: '11111111' }),
        index: 1,
        remaining: 0,
      });
    });
    await flash();
    expect(rowsOf(panel)).toEqual(['fail', 'pending']);
    expect(progressOf(panel)).toBe('сверка сумм: проверяю 1 из 2');

    held.finish?.(verifyAnswer(requestId, [vRow('/tmp/src/one/a.txt', { state: 'fail', actual: 'ffffffff' })]));
    await waitFor(() => expect(summaryOf(panel)).toContain('не сверено 1 объект'));
    expect(told('сверка сумм: совпало 0, расхождение у 1 из 2', 'warning')).toBe(true);
  });

  it('галка «Только ошибки» прячет совпавшие строки и держит незакрытые', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) => twoObjects(path));
    const held: { finish?: (value: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();
    const requestId = String(mocks.verifyChecksums.mock.calls[0][1]);
    const filter = panel.querySelector('[data-verify-filter]') as HTMLInputElement;

    fireEvent.click(filter);
    await flash();
    // Посреди сверки незакрытая строка обязана остаться: со снятой галкой окно
    // выглядело бы пустым, а с фильтра без незакрытых — нечем, кроме расхождения.
    expect(filter.checked).toBe(true);
    expect(namesOf(panel)).toEqual(['a.txt', 'b.txt']);

    held.finish?.(verifyAnswer(String(requestId), [
      vRow('/tmp/src/one/a.txt'),
      vRow('/tmp/src/one/b.txt', { expected: 'deadbeef', state: 'fail', actual: 'ffffffff' }),
    ]));
    // Галка включена до ответа: совпавшая строка обязана исчезнуть вместе с вердиктом,
    // иначе фильтр показывал бы только незакрытые строки.
    await waitFor(() => expect(rowsOf(panel)).toEqual(['fail']));
    expect(namesOf(panel)).toEqual(['b.txt']);
    expect(valuesOf(panel)).toEqual(['CRC32: не совпало, посчитано ffffffff']);

    fireEvent.click(filter);
    await flash();
    expect(namesOf(panel)).toEqual(['a.txt', 'b.txt']);
  });

  it('без пометки и без курсора отказ назван журналом, окно не открыто', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));

    await waitFor(() =>
      expect(
        told(
          'сверка сумм: нечего сверять: ни один список не помечен и курсор не стоит на строке',
          'warning',
        ),
      ).toBe(true),
    );
    expect(screen.queryByRole('dialog', { name: 'Контрольные суммы' })).toBeNull();
    expect(mocks.readPreviewBytes).not.toHaveBeenCalled();
    expect(mocks.verifyChecksums).not.toHaveBeenCalled();
  });

  it('курсор берёт список под строкой, каталог отказывает без чтения', async () => {
    mocks.readPreviewBytes.mockResolvedValue(utf8.encode('a.txt 4a3f1b2c\n'));
    const held: { finish?: (value: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Курсор на файл left' }));

    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));

    const panel = await screen.findByRole('dialog', { name: 'Контрольные суммы' });
    await waitFor(() => expect(mocks.verifyChecksums).toHaveBeenCalledTimes(1));
    expect(mocks.readPreviewBytes).toHaveBeenCalledWith('/tmp/left/a.txt', 4 * 1024 * 1024);
    expect(mocks.verifyChecksums.mock.calls[0][0]).toEqual([
      { name: 'a.txt', path: '/tmp/left/a.txt', digest: '4a3f1b2c', algorithm: 'crc32' },
    ]);
    held.finish?.(verifyAnswer(String(mocks.verifyChecksums.mock.calls[0][1]), []));
    await waitFor(() => expect(stateOf(panel)).toBe('done'));

    // Тот же вход на каталоге: список — файл, и читать каталог нельзя даже «на всякий
    // случай»: отказ обязан называть строку, а не оставить окно пустым.
    fireEvent.click(screen.getByRole('button', { name: 'Курсор на каталог left' }));
    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));
    await waitFor(() =>
      expect(told('сверка сумм: список должен быть файлом, а не каталогом: docs', 'warning')).toBe(true),
    );
    expect(mocks.readPreviewBytes).toHaveBeenCalledTimes(1);
  });

  it('двоичное тело отказывает без окна и без запроса', async () => {
    mocks.readPreviewBytes.mockResolvedValue(new Uint8Array([0x61, 0x20, 0x00, 0x62]));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));

    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));

    await waitFor(() =>
      expect(told('сверка сумм: a.txt не похож на текстовый список', 'warning')).toBe(true),
    );
    expect(screen.queryByRole('dialog', { name: 'Контрольные суммы' })).toBeNull();
    expect(mocks.verifyChecksums).not.toHaveBeenCalled();
  });

  it('удалённый список отказывает по имени, локальное чтение не начинается', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Курсор на удалённый left' }));

    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));

    await waitFor(() =>
      expect(
        told('сверка сумм: сверка по списку на удалённом объекте не делается: onhost.txt', 'warning'),
      ).toBe(true),
    );
    expect(mocks.readPreviewBytes).not.toHaveBeenCalled();
    expect(mocks.verifyChecksums).not.toHaveBeenCalled();
  });

  it('список, который не читается, назван ошибкой со своим именем', async () => {
    mocks.readPreviewBytes.mockImplementation((path: string) =>
      path.endsWith('x.txt')
        ? Promise.reject(new Error('Отказано в доступе'))
        : Promise.resolve(utf8.encode('b.txt deadbeef\n')));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));

    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));

    await waitFor(() =>
      expect(told('сверка сумм: список x.txt не читается — Отказано в доступе', 'error')).toBe(true),
    );
    expect(screen.queryByRole('dialog', { name: 'Контрольные суммы' })).toBeNull();
    expect(mocks.verifyChecksums).not.toHaveBeenCalled();
  });

  it('строки, которые не сверялись, показаны под списком и в итогах', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      utf8.encode(path.endsWith('x.txt') ? 'a.txt 4a3f1b2c\na.txt 4A3F1B2C\nbroken\n' : ''));
    const held: { finish?: (value: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();
    const requestId = String(mocks.verifyChecksums.mock.calls[0][1]);

    // Строка без отпечатка и строка с лишним полем — отказ по форме, а не молчание:
    // «всё сошлось» при непроитогом остатке врёт пользователю.
    expect(mocks.verifyChecksums.mock.calls[0][0]).toEqual([
      { name: 'a.txt', path: '/tmp/src/one/a.txt', digest: '4a3f1b2c', algorithm: 'crc32' },
    ]);
    expect(refusedOf(panel)).toContain('Строки списка, которые не сверялись: 1');
    expect(refusedOf(panel)).toContain('broken — в строке нет колонки с отпечатком');
    // Повтор той же строки снят, а не сверяется дважды: без счётчика повторов пользователь
    // иска бы вторую строку списка в списке сверки.
    expect(panel.querySelector('[data-verify-duplicates]')?.textContent).toBe('Повторов снято: 1');
    expect(summaryOf(panel)).toContain('отклонено 1 строка списка');

    held.finish?.(verifyAnswer(requestId, [vRow('/tmp/src/one/a.txt')]));
    await waitFor(() => expect(stateOf(panel)).toBe('done'));
    // Полный список сошёл, но отклонённая строка не даёт сказать «всё сошлось».
    expect(told('сверка сумм: совпало 1, расхождение у 0 из 1', 'info')).toBe(true);
    expect(summaryOf(panel)).toBe(
      'итог: совпало 1 объект, не совпало 0 объектов, отклонено 1 строка списка, снято 1 повтор',
    );
  });

  it('снятие по кнопке помечает незакрытые строки и зовёт снятие площадки', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) => twoObjects(path));
    const held: { finish?: (value: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();
    const requestId = String(mocks.verifyChecksums.mock.calls[0][1]);

    fireEvent.click(within(panel).getByRole('button', { name: 'Отмена' }));
    await flash();
    await waitFor(() => expect(mocks.cancelVerifyChecksums).toHaveBeenCalledWith(requestId));
    expect(rowsOf(panel)).toEqual(['pending', 'pending']);
    // Снятие уже подано: вторая кнопка отправила бы второй вызов на тот же id и стёрла бы
    // слово «снята» из строки прогресса до ответа команды.
    expect(within(panel).getByRole('button', { name: 'Отмена' })).toBeDisabled();
    // Пока команда не ответила, «снято» обязано читаться по строке, а не по verdict'у:
    // до ответа сверка всё ещё идёт.
    expect(progressOf(panel)).toBe('сверка сумм: проверяю 0 из 2');

    held.finish?.(verifyAnswer(requestId, [], { cancelled: true }));
    await waitFor(() => expect(progressOf(panel)).toBe('сверка сумм: снята на 0 из 2'));
    expect(valuesOf(panel)).toEqual(['не сверено: сверка снята', 'не сверено: сверка снята']);
    expect(summaryOf(panel)).toBe('итог: совпало 0 объектов, не совпало 0 объектов, не сверено 2 объекта');
    expect(told('сверка сумм: совпало 0, расхождение у 0 из 2 (снято)', 'warning')).toBe(true);
    expect(within(panel).getByRole('button', { name: 'Отмена' })).toBeDisabled();
  });

  it('закрытие окна во время сверки снимает чтение', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) => twoObjects(path));
    const held: { finish?: (value: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();
    const requestId = String(mocks.verifyChecksums.mock.calls[0][1]);

    fireEvent.click(within(panel).getByRole('button', { name: 'Закрыть' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Контрольные суммы' })).toBeNull());
    // Сверка читает диск в фоновом потоке: без снятия она дочитала бы список, который
    // пользователь уже закрыл, и журнал пишет бы результат невидимого действия.
    expect(mocks.cancelVerifyChecksums).toHaveBeenCalledWith(requestId);
    held.finish?.(verifyAnswer(requestId, []));
  });

  it('закрытие после ответа снятие не зовёт', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) => twoObjects(path));
    const held: { finish?: (value: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();
    const requestId = String(mocks.verifyChecksums.mock.calls[0][1]);
    held.finish?.(verifyAnswer(requestId, [
      vRow('/tmp/src/one/a.txt'),
      vRow('/tmp/src/one/b.txt', { expected: 'deadbeef' }),
    ]));
    await waitFor(() => expect(stateOf(panel)).toBe('done'));
    mocks.cancelVerifyChecksums.mockClear();

    fireEvent.click(within(panel).getByRole('button', { name: 'Закрыть' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Контрольные суммы' })).toBeNull());
    // Чтения уже нет: снятие чужого id вернуло бы `false`, но по смыслу означало бы, что
    // приложение отличает закрытие отмены от закрытия результата только по окну.
    expect(mocks.cancelVerifyChecksums).not.toHaveBeenCalled();
  });

  it('отказ площадки закрывает окно словом об отказе, а не пустым итогом', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) => twoObjects(path));
    mocks.verifyChecksums.mockRejectedValue(new Error('Сверка прервана'));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));

    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));

    const panel = await screen.findByRole('dialog', { name: 'Контрольные суммы' });
    await waitFor(() => expect(stateOf(panel)).toBe('done'));
    expect(summaryOf(panel)).toBe('итог неизвестен: Сверка прервана');
    expect(progressOf(panel)).toBe('сверка сумм: сверено 0 из 2');
    expect(told('сверка сумм: Сверка прервана', 'error')).toBe(true);
    // Подписка обязана сняться: иначе следующий диалог принял бы строки прежнего потока.
    expect(mocks.verifyChecksums).toHaveBeenCalledTimes(1);
  });

  it('фильтр без расхождений остаётся понятным, а не пустым списком', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) => twoObjects(path));
    const held: { finish?: (value: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();
    const requestId = String(mocks.verifyChecksums.mock.calls[0][1]);
    held.finish?.(verifyAnswer(requestId, [
      vRow('/tmp/src/one/a.txt'),
      vRow('/tmp/src/one/b.txt', { expected: 'deadbeef' }),
    ]));
    await waitFor(() => expect(stateOf(panel)).toBe('done'));

    fireEvent.click(panel.querySelector('[data-verify-filter]') as HTMLInputElement);
    await flash();
    // Пустой список без слова читается как «данные пропали», а не как «всё совпало».
    expect(rowsOf(panel)).toEqual([]);
    expect(panel.querySelector('[data-verify-empty]')?.textContent).toBe(
      'расхождений нет — снимите галку, чтобы увидеть весь список',
    );
  });

  it('справка называет вход меню и разрешение имён от каталога списка', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'help.keys.files' }));
    const panel = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));
    // У донора клавиши нет, поэтому строка подписана путём меню — иначе пользователь
    // искал бы сочетание, которого команда не имеет.
    const row = within(panel).getByText('Файлы → Проверить контрольные суммы…').parentElement;
    expect(row?.textContent).toContain('относительно каталога самого списка');
    expect(row?.textContent).toContain('удалённый список и каталог отказывают');
    expect(row?.textContent).toContain('вход — только меню');
  });

  it('смешанный список подписывает метод в каждой строке', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      utf8.encode(path.endsWith('x.txt') ? 'a.txt 4a3f1b2c\nbig.bin 0123456789abcdef0123456789abcdef\n' : ''));
    const held: { finish?: (value: unknown) => void } = {};
    mocks.verifyChecksums.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();
    const requestId = String(mocks.verifyChecksums.mock.calls[0][1]);

    expect(mocks.verifyChecksums.mock.calls[0][0]).toEqual([
      { name: 'a.txt', path: '/tmp/src/one/a.txt', digest: '4a3f1b2c', algorithm: 'crc32' },
      { name: 'big.bin', path: '/tmp/src/one/big.bin', digest: '0123456789abcdef0123456789abcdef', algorithm: 'md5' },
    ]);
    expect(namesOf(panel)).toEqual(['a.txt', 'big.bin']);

    held.finish?.(verifyAnswer(requestId, [
      vRow('/tmp/src/one/a.txt'),
      vRow('/tmp/src/one/big.bin', { algorithm: 'md5', expected: '0123456789abcdef0123456789abcdef' }),
    ]));
    await waitFor(() => expect(rowsOf(panel)).toEqual(['ok', 'ok']));
    // Подпись метода обязана браться из строки: общий метод списка у смешанного
    // списка равен `null`, и одна подпись на все строки была бы неправдой.
    expect(valuesOf(panel)).toEqual(['CRC32: совпало', 'MD5: совпало']);
  });

  it('ни одна строка не сверяется — окно не открыто, названа первая строка отказа', async () => {
    mocks.readPreviewBytes.mockResolvedValue(utf8.encode('это не список\n'));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Курсор на файл left' }));

    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));

    // Пустое окно сверки показывать нечем: отказ обязан назвать список, строку и причину,
    // иначе «0 совпало» читалось бы как результат сверки.
    await waitFor(() =>
      expect(
        told(
          'сверка сумм: сверять нечего — a.txt: это не список — в строке нет колонки с отпечатком',
          'warning',
        ),
      ).toBe(true),
    );
    expect(screen.queryByRole('dialog', { name: 'Контрольные суммы' })).toBeNull();
    expect(mocks.verifyChecksums).not.toHaveBeenCalled();
  });

  it('пустой список без отказов назван отсутствием объектов', async () => {
    mocks.readPreviewBytes.mockResolvedValue(utf8.encode('; только шапка списка\n\n'));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));

    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));

    // Отказанных строк нет, целей тоже: список состоял из комментариев. Эта ветка
    // отличается от прошлой и не имеет права называть чужую причину.
    await waitFor(() =>
      expect(told('сверка сумм: сверять нечего — в списках нет объектов', 'warning')).toBe(true),
    );
    expect(screen.queryByRole('dialog', { name: 'Контрольные суммы' })).toBeNull();
    expect(mocks.verifyChecksums).not.toHaveBeenCalled();
  });

  it('окно сверки держит ширину и кнопки своей панели', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) => twoObjects(path));
    mocks.verifyChecksums.mockImplementation(() => new Promise(() => {}));
    const panel = await start();
    // Общий ряд кнопок и узкий корпус достаются только тем диалогам, у которых нет своих
    // действий: «Проверить» рядом с «Закрыть» значило бы вторую команду на то же окно,
    // а узкий корпус резал бы список путей.
    expect(panel.className).toContain('w-[620px]');
    expect(
      within(panel)
        .getAllByRole('button')
        .map((node) => node.getAttribute('aria-label') ?? node.textContent),
    ).toEqual(['Закрыть диалог', 'Отмена', 'Закрыть']);
    // Подпись галки — доступное имя: без неё пользователь иска бы фильтр по случайному месту.
    expect(within(panel).getByRole('checkbox', { name: 'Только ошибки' })).toBeInTheDocument();
  });
});

// TC 1.12, #343 (остаток по чтению): тело списка бывает в UTF-16 без знака кодировки, и
// приложение обязано открыть такой файл, назвать догадку журналом и не открывать спорное
// тело. Разбор байт — в `src/lib/checksumEncoding.ts`, здесь проверяется обвязка: уровень и
// текст строки журнала, какие цели ушли на площадку и чего не произошло при отказе.
describe('кодировка тела списка сумм в приложении (TC 1.12, #343)', () => {
  /// Тела строятся побайтно: `TextEncoder` умеет только UTF-8, а признак порядка живёт в
  /// чётности нулей, то есть в байтах, а не в строке.
  const le = (text: string) => {
    const bytes: number[] = [];
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      bytes.push(code & 0xff, code >> 8);
    }
    return new Uint8Array(bytes);
  };
  const be = (text: string) => {
    const bytes: number[] = [];
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      bytes.push(code >> 8, code & 0xff);
    }
    return new Uint8Array(bytes);
  };
  const logLines = () =>
    Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
      level: node.getAttribute('data-log'),
      text: node.textContent ?? '',
    }));
  const told = (text: string, level: string) =>
    logLines().some((line) => line.level === level && line.text === text);
  const flash = () => new Promise((resolve) => setTimeout(resolve, 0));
  const startWith = async (bytes: Uint8Array) => {
    mocks.readPreviewBytes.mockResolvedValue(bytes);
    mocks.verifyChecksums.mockImplementation(() => new Promise(() => {}));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить один файл слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'file.verifyChecksums' }));
    await flash();
  };

  it('список UTF-16 без знака открывается сверкой', async () => {
    await startWith(le('a.txt 4a3f1b2c\nb.txt deadbeef\n'));

    const panel = await screen.findByRole('dialog', { name: 'Контрольные суммы' });
    expect(panel.querySelector('[data-verify-state]')?.getAttribute('data-verify-state')).toBe(
      'running',
    );
    await waitFor(() => expect(mocks.verifyChecksums).toHaveBeenCalledTimes(1));
    expect(mocks.verifyChecksums.mock.calls[0][0]).toEqual([
      { name: 'a.txt', path: '/tmp/src/a.txt', digest: '4a3f1b2c', algorithm: 'crc32' },
      { name: 'b.txt', path: '/tmp/src/b.txt', digest: 'deadbeef', algorithm: 'crc32' },
    ]);
  });

  it('распознанный порядок байтов назван журналом на уровне info', async () => {
    await startWith(le('a.txt 4a3f1b2c\n'));

    await waitFor(() =>
      expect(
        told(
          'сверка сумм: a.txt прочитан как UTF-16 с прямым порядком байтов без знака кодировки',
          'info',
        ),
      ).toBe(true),
    );
    // Тот же текст на другом уровне был бы другой строкой: уровень стоит в атрибуте, и
    // поиск подстроки по содержимому не отличил бы «info» от «warning».
    expect(
      told(
        'сверка сумм: a.txt прочитан как UTF-16 с прямым порядком байтов без знака кодировки',
        'warning',
      ),
    ).toBe(false);
  });

  it('список UTF-16 с обратным порядком читается тем же разбором', async () => {
    await startWith(be('a.txt 4a3f1b2c\n'));

    await waitFor(() => expect(mocks.verifyChecksums).toHaveBeenCalledTimes(1));
    expect(mocks.verifyChecksums.mock.calls[0][0]).toEqual([
      { name: 'a.txt', path: '/tmp/src/a.txt', digest: '4a3f1b2c', algorithm: 'crc32' },
    ]);
    await waitFor(() =>
      expect(
        told(
          'сверка сумм: a.txt прочитан как UTF-16 с обратным порядком байтов без знака кодировки',
          'info',
        ),
      ).toBe(true),
    );
  });

  it('порядок узнаётся и при кириллических именах без знака кодировки', async () => {
    await startWith(le('файл-отчёт.tar 9c3e2a17\n'));

    await waitFor(() => expect(mocks.verifyChecksums).toHaveBeenCalledTimes(1));
    expect(mocks.verifyChecksums.mock.calls[0][0]).toEqual([
      {
        name: 'файл-отчёт.tar',
        path: '/tmp/src/файл-отчёт.tar',
        digest: '9c3e2a17',
        algorithm: 'crc32',
      },
    ]);
  });

  it('непечатное тело под признаком UTF-16 не открывает окно', async () => {
    await startWith(le('a.txt 4a3f\n\u0007b\n\u0007c\n\u0007d\n'));

    await waitFor(() =>
      expect(
        told(
          'сверка сумм: a.txt похож на UTF-16 без знака кодировки, но тело после разбора непечатное',
          'warning',
        ),
      ).toBe(true),
    );
    expect(screen.queryByRole('dialog', { name: 'Контрольные суммы' })).toBeNull();
    expect(mocks.verifyChecksums).not.toHaveBeenCalled();
  });

  it('смешанная чётность нулей остаётся отказом двоичного тела', async () => {
    // Ноль на чужой стороне — тот же вход, что у двоичного файла: догадки слой не строит.
    await startWith(new Uint8Array([...le('a.txt 4a3f1b2c\nb.txt deadbeef\n'), 0x00]));

    await waitFor(() =>
      expect(told('сверка сумм: a.txt не похож на текстовый список', 'warning')).toBe(true),
    );
    expect(screen.queryByRole('dialog', { name: 'Контрольные суммы' })).toBeNull();
    expect(mocks.verifyChecksums).not.toHaveBeenCalled();
  });

  it('ansi-список читается без строки о догадке', async () => {
    // Байты cp1251: знак кодировки у однобайтовой страницы неточен, и слой называет её
    // молча. Строка о догадке появилась бы только там, где порядок действительно угадан.
    const cp1251 = new Uint8Array([
      0xf4, 0xe0, 0xe9, 0xeb, 0x2e, 0x74, 0x78, 0x74, 0x20, 0x34, 0x61, 0x33, 0x66, 0x31, 0x62,
      0x32, 0x63, 0x0a,
    ]);
    await startWith(cp1251);

    await waitFor(() => expect(mocks.verifyChecksums).toHaveBeenCalledTimes(1));
    expect(mocks.verifyChecksums.mock.calls[0][0]).toEqual([
      { name: 'файл.txt', path: '/tmp/src/файл.txt', digest: '4a3f1b2c', algorithm: 'crc32' },
    ]);
    expect(logLines().some((line) => line.text.includes('без знака кодировки'))).toBe(false);
  });

  /// Тело списка размером в потолок чтения (4 МиБ) и то же тело с лишним байтом — серединой
  /// кодового блока. Строится побайтно: `le()` на двух миллионах знаков собирает массив
  /// чисел, и каждая проверка платила бы за это секунду.
  const ceilingBody = (oddTail: boolean) => {
    const CEILING = 4 * 1024 * 1024;
    const line = 'a.txt 4a3f1b2c\n';
    const units = CEILING / 2 - line.length;
    const bytes = new Uint8Array(CEILING + (oddTail ? 1 : 0));
    for (let i = 0; i < line.length; i += 1) {
      bytes[i * 2] = line.charCodeAt(i);
      bytes[i * 2 + 1] = 0;
    }
    for (let i = 0; i < units; i += 1) {
      // Хвост — комментарий разбора строк: он доводит размер до потолка, не добавляя целей.
      bytes[line.length * 2 + i * 2] = 0x3b;
      bytes[line.length * 2 + i * 2 + 1] = 0;
    }
    if (oddTail) bytes[CEILING] = 0x61;
    return bytes;
  };
  const summaryOf = (root: HTMLElement) =>
    root.querySelector('[data-verify-summary]')?.textContent ?? '';

  it('тело ровно в потолке чтения названо проверенным не целиком', async () => {
    const bytes = ceilingBody(false);
    expect(bytes.length).toBe(4 * 1024 * 1024);
    await startWith(bytes);

    await waitFor(() => expect(mocks.verifyChecksums).toHaveBeenCalledTimes(1));
    const panel = await screen.findByRole('dialog', { name: 'Контрольные суммы' });
    expect(summaryOf(panel)).toContain('список проверен не целиком');
  });

  it('список на потолке чтения остаётся усечённым, а не порченным', async () => {
    // Лишний байт за потолком — середина кодового блока: без названной обрезки тот же вход
    // дал бы непечатное тело и отказ, а без признака усечения короткий ответ выглядел бы
    // полным сравнением.
    const bytes = ceilingBody(true);
    expect(bytes.length % 2).toBe(1);

    await startWith(bytes);

    await waitFor(() => expect(mocks.verifyChecksums).toHaveBeenCalledTimes(1));
    expect(mocks.verifyChecksums.mock.calls[0][0]).toEqual([
      { name: 'a.txt', path: '/tmp/src/a.txt', digest: '4a3f1b2c', algorithm: 'crc32' },
    ]);
    await waitFor(() =>
      expect(
        told(
          'сверка сумм: a.txt прочитан как UTF-16 с прямым порядком байтов без знака кодировки',
          'info',
        ),
      ).toBe(true),
    );
    const panel = await screen.findByRole('dialog', { name: 'Контрольные суммы' });
    expect(summaryOf(panel)).toContain('список проверен не целиком');
  });
});

// TC 1.12, #343 первая половина: «Создать список сумм» считает отпечатки помеченных
// объектов и пишет файл рядом с каталогом панели. Форма списка следует за методом,
// поэтому проверки читают и текст записи, а не только факт вызова команды.
describe('создание списка сумм в приложении (TC 1.12, #343)', () => {
  const MD5_A = 'd41d8cd98f00b204e9800998ecf8427e';
  const MD5_B = '098f6bcd4621d373cade4e832627b4f6';
  const rowOf = (path: string, name: string, over: Record<string, unknown> = {}) => ({
    path,
    name,
    digest: MD5_A,
    error: null,
    ...over,
  });
  const answer = (requestId: string, rows: unknown[] = [], over: Record<string, unknown> = {}) => ({
    requestId,
    rows,
    counted: rows.length,
    errored: 0,
    cancelled: false,
    ...over,
  });
  /// Ответ площадки обязан нести id этого же запроса: слияние итога отбрасывает чужой,
  /// и подставный id превратил бы проверку в молчаливый отказ без отпечатков.
  const settled = (rows: unknown[], over: Record<string, unknown> = {}) =>
    mocks.buildChecksumLists.mockImplementation((_entries: unknown, requestId: string) =>
      Promise.resolve(answer(requestId, rows, over)),
    );
  const attrOf = (root: HTMLElement, name: string) =>
    root.querySelector(`[data-build-${name}]`)?.getAttribute(`data-build-${name}`) ?? '';
  const textOf = (root: HTMLElement, name: string) =>
    root.querySelector(`[data-build-${name}]`)?.textContent ?? '';
  const namesOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-build-name]')).map((node) => node.textContent ?? '');
  const valuesOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-build-value]')).map((node) => node.textContent ?? '');
  const statesOf = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-build-row]')).map((node) => node.getAttribute('data-build-row'));
  const logLines = () =>
    Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
      level: node.getAttribute('data-log'),
      text: node.textContent ?? '',
    }));
  const told = (text: string, level: string) =>
    logLines().some((line) => line.level === level && line.text === text);
  const flash = () => new Promise((resolve) => setTimeout(resolve, 0));
  /// Помеченные объекты мока лежат в подкаталогах панели `/tmp/src` — имена в список
  /// идут короткие, а путь списка строится по каталогу панели.
  const start = async (action = 'file.checksumList:md5', calls = 1) => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.click(screen.getByRole('button', { name: action }));
    const panel = await screen.findByRole('dialog', { name: 'Список контрольных сумм' });
    await waitFor(() => expect(mocks.buildChecksumLists).toHaveBeenCalledTimes(calls));
    return panel;
  };

  it('пункт подменю считает отпечатки и записывает GNU-список рядом с каталогом', async () => {
    mocks.saveChecksumList.mockReset().mockResolvedValue(97);
    const held: { finish?: (value: unknown) => void } = {};
    mocks.buildChecksumLists.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();

    const [entries, requestId] = mocks.buildChecksumLists.mock.calls[0];
    expect(entries).toEqual([
      { name: 'x.txt', path: '/tmp/src/one/x.txt', algorithm: 'md5' },
      { name: 'y.txt', path: '/tmp/src/two/y.txt', algorithm: 'md5' },
    ]);
    expect(typeof requestId).toBe('string');
    expect(attrOf(panel, 'state')).toBe('running');
    expect(namesOf(panel)).toEqual(['x.txt', 'y.txt']);
    expect(statesOf(panel)).toEqual(['pending', 'pending']);
    expect(valuesOf(panel)).toEqual(['считаю…', 'считаю…']);
    expect(textOf(panel, 'progress')).toBe('список сумм: считаю 0 из 2');
    expect(textOf(panel, 'method')).toBe('Метод: MD5 · список: /tmp/src.md5');
    expect(textOf(panel, 'summary')).toBe('расчёт идёт: список ещё не записан');
    // Строка журнала появляется вместе с итогом: до ответа команды «не записан» врал бы.
    expect(panel.querySelector('[data-build-log]')).toBeNull();
    // Пустая выборка — отдельная плашка: при живых строках её быть не должно, иначе
    // перевёрнутый страж списка рисует «объектов не осталось» поверх строк расчёта.
    expect(panel.querySelector('[data-build-empty]')).toBeNull();
    expect(within(panel).getByRole('button', { name: 'Отмена' })).toBeEnabled();

    held.finish?.(answer(String(requestId), [
      rowOf('/tmp/src/one/x.txt', 'x.txt', { digest: MD5_A }),
      rowOf('/tmp/src/two/y.txt', 'y.txt', { digest: MD5_B }),
    ]));
    await waitFor(() => expect(mocks.saveChecksumList).toHaveBeenCalledTimes(1));
    expect(mocks.saveChecksumList).toHaveBeenCalledWith(
      '/tmp/src.md5',
      `${MD5_A}  x.txt\n${MD5_B}  y.txt\n`,
      false,
    );
    await waitFor(() => expect(attrOf(panel, 'state')).toBe('done'));
    expect(statesOf(panel)).toEqual(['ok', 'ok']);
    expect(valuesOf(panel)).toEqual([`посчитано ${MD5_A}`, `посчитано ${MD5_B}`]);
    expect(textOf(panel, 'progress')).toBe('список сумм: посчитано 2 из 2');
    expect(textOf(panel, 'summary')).toBe('MD5-список записан в /tmp/src.md5 (2 объекта, 97 байт)');
    expect(textOf(panel, 'log')).toBe('список сумм: MD5 записан в /tmp/src.md5 — 2 объекта');
    expect(textOf(panel, 'counts')).toBe('посчитано 2, отказов 0, без ответа 0');
    expect(told('список сумм: MD5 записан в /tmp/src.md5 — 2 объекта', 'info')).toBe(true);
    expect(within(panel).getByRole('button', { name: 'Отмена' })).toBeDisabled();
    // Готовое окно закрывается без снятия: расчёт уже ответил, и его id больше не
    // принадлежит живой работе, поэтому закрытие не имеет права звать площадку.
    fireEvent.click(within(panel).getByRole('button', { name: 'Закрыть диалог' }));
    expect(mocks.cancelBuildChecksumLists).not.toHaveBeenCalled();
  });

  it('CRC32 пишет SFV: заглавные отпечатки, CRLF и своё расширение', async () => {
    mocks.saveChecksumList.mockReset().mockResolvedValue(34);
    // Отпечатки CRC32 приходят со строчными буквами: SFV донора печатает заглавные.
    settled([
      rowOf('/tmp/src/one/x.txt', 'x.txt', { digest: '4a3f1b2c' }),
      rowOf('/tmp/src/two/y.txt', 'y.txt', { digest: 'deadbeef' }),
    ]);
    const panel = await start('file.checksumList:crc32');
    // Метод из действия подменю доходит до площадки и до имени списка.
    expect(mocks.buildChecksumLists.mock.calls[0][0]).toEqual([
      { name: 'x.txt', path: '/tmp/src/one/x.txt', algorithm: 'crc32' },
      { name: 'y.txt', path: '/tmp/src/two/y.txt', algorithm: 'crc32' },
    ]);
    expect(textOf(panel, 'method')).toBe('Метод: CRC32 · список: /tmp/src.sfv');
    await waitFor(() => expect(mocks.saveChecksumList).toHaveBeenCalledTimes(1));
    expect(mocks.saveChecksumList).toHaveBeenCalledWith(
      '/tmp/src.sfv',
      'x.txt  4A3F1B2C\r\ny.txt  DEADBEEF\r\n',
      false,
    );
    await waitFor(() => expect(textOf(panel, 'log')).toBe('список сумм: CRC32 записан в /tmp/src.sfv — 2 объекта'));
  });

  it('строка потока списка сумм закрывает свою строку, чужой запрос её не трогает', async () => {
    mocks.saveChecksumList.mockReset().mockResolvedValue(48);
    const held: { finish?: (value: unknown) => void } = {};
    const stream: { emit?: (event: unknown) => void } = {};
    mocks.buildChecksumLists.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    mocks.subscribeToBuildProgress.mockImplementation(async (handler: (event: unknown) => void) => {
      stream.emit = handler;
      return () => {};
    });
    const panel = await start();
    const requestId = String(mocks.buildChecksumLists.mock.calls[0][1]);
    await waitFor(() => expect(stream.emit).toBeDefined());

    act(() => {
      stream.emit?.({
        requestId,
        row: rowOf('/tmp/src/one/x.txt', 'x.txt', { digest: MD5_B }),
        index: 0,
        remaining: 1,
      });
    });
    await flash();
    expect(statesOf(panel)).toEqual(['ok', 'pending']);
    expect(valuesOf(panel)).toEqual([`посчитано ${MD5_B}`, 'считаю…']);
    expect(textOf(panel, 'progress')).toBe('список сумм: считаю 1 из 2');

    // Чужой `requestId`: расчёт можно перезапустить, не закрывая окно, и старый поток
    // не имеет права писать в новые строки.
    act(() => {
      stream.emit?.({
        requestId: 'другой-запрос',
        row: rowOf('/tmp/src/two/y.txt', 'y.txt', { digest: null, error: 'объекта нет на диске' }),
        index: 1,
        remaining: 0,
      });
    });
    await flash();
    expect(statesOf(panel)).toEqual(['ok', 'pending']);
    expect(textOf(panel, 'progress')).toBe('список сумм: считаю 1 из 2');

    held.finish?.(answer(requestId, [
      rowOf('/tmp/src/one/x.txt', 'x.txt', { digest: MD5_A }),
      rowOf('/tmp/src/two/y.txt', 'y.txt', { digest: MD5_B }),
    ]));
    await waitFor(() => expect(mocks.saveChecksumList).toHaveBeenCalledTimes(1));
    // Строка потока старше итога: подставлять под неё другой отпечаток нельзя.
    expect(mocks.saveChecksumList.mock.calls[0][1]).toBe(`${MD5_B}  x.txt\n${MD5_B}  y.txt\n`);
  });

  it('объект без отпечатка остаётся отказом, а список называется частичным', async () => {
    mocks.saveChecksumList.mockReset().mockResolvedValue(48);
    settled([
      rowOf('/tmp/src/one/x.txt', 'x.txt', { digest: MD5_A }),
      rowOf('/tmp/src/two/y.txt', 'y.txt', { digest: null, error: 'объекта нет на диске' }),
    ]);
    const panel = await start();

    await waitFor(() => expect(mocks.saveChecksumList).toHaveBeenCalledTimes(1));
    expect(mocks.saveChecksumList.mock.calls[0][1]).toBe(`${MD5_A}  x.txt\n`);
    expect(statesOf(panel)).toEqual(['ok', 'error']);
    expect(valuesOf(panel)).toEqual([`посчитано ${MD5_A}`, 'отказ: объекта нет на диске']);
    expect(textOf(panel, 'refused')).toContain('y.txt — объект прочитан без отпечатка: объекта нет на диске');
    // Число пропусков считается по отказам, а не по числу объектов: иначе на годных
    // строках показывало бы «не вошло 2».
    expect(textOf(panel, 'refused')).toContain('Объектов не вошло в список: 1');
    expect(textOf(panel, 'summary')).toBe(
      'MD5-список записан в /tmp/src.md5 (2 объекта, 48 байт), не вошло 1 объект',
    );
    expect(textOf(panel, 'counts')).toBe('посчитано 1, отказов 1, без ответа 0');
    // Уровень строки журнала значим: частичный список обязан читаться предупреждением.
    expect(told('список сумм: MD5 записан в /tmp/src.md5 — 1 объект, 1 строка отклонено', 'warning')).toBe(true);
  });

  it('ни один объект не дал отпечатка: пустой список не уходит на запись', async () => {
    mocks.saveChecksumList.mockReset().mockResolvedValue(0);
    settled(
      [
        rowOf('/tmp/src/one/x.txt', 'x.txt', { digest: null, error: 'объекта нет на диске' }),
        rowOf('/tmp/src/two/y.txt', 'y.txt', { digest: null, error: 'нет доступа' }),
      ],
      { counted: 0, errored: 2 },
    );
    const panel = await start();

    // Пустое тело команда отвергает другой причиной, поэтому отказ обязан случиться до
    // вызова записи: иначе проверка видела бы отказ площадки, а не страж фронта.
    await waitFor(() => expect(attrOf(panel, 'state')).toBe('done'));
    expect(mocks.saveChecksumList).not.toHaveBeenCalled();
    expect(statesOf(panel)).toEqual(['error', 'error']);
    expect(valuesOf(panel)).toEqual(['отказ: объекта нет на диске', 'отказ: нет доступа']);
    expect(textOf(panel, 'progress')).toBe('список сумм: посчитано 2 из 2');
    expect(textOf(panel, 'summary')).toBe('список не записан: 2 строки отклонено');
    expect(textOf(panel, 'refused')).toContain('Объектов не вошло в список: 2');
    expect(textOf(panel, 'counts')).toBe('посчитано 0, отказов 2, без ответа 0');
    expect(told('список сумм: /tmp/src.md5 не записан — 2 строки отклонено', 'warning')).toBe(true);
  });

  it('кнопка снятия снимает чтение и не пишет файл', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.buildChecksumLists.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();
    const requestId = String(mocks.buildChecksumLists.mock.calls[0][1]);

    fireEvent.click(within(panel).getByRole('button', { name: 'Отмена' }));
    await waitFor(() => expect(mocks.cancelBuildChecksumLists).toHaveBeenCalledWith(requestId));
    expect(textOf(panel, 'summary')).toBe('снятие запрошено: список ещё не записан');
    // Повторное нажатие стёрло бы признак снятия: кнопка гаснет сразу после первого.
    expect(within(panel).getByRole('button', { name: 'Отмена' })).toBeDisabled();

    held.finish?.(answer(requestId, [rowOf('/tmp/src/one/x.txt', 'x.txt')], {
      counted: 1,
      cancelled: true,
    }));
    await waitFor(() => expect(attrOf(panel, 'state')).toBe('done'));
    expect(mocks.saveChecksumList).not.toHaveBeenCalled();
    expect(textOf(panel, 'progress')).toBe('список сумм: расчёт снят на 1 из 2');
    expect(textOf(panel, 'summary')).toBe('список не записан: расчёт снят');
    expect(textOf(panel, 'log')).toBe('список сумм: /tmp/src.md5 не записан (расчёт снят) — 1 строка отклонено');
    expect(textOf(panel, 'counts')).toBe('посчитано 1, отказов 0, без ответа 1');
    expect(valuesOf(panel)[1]).toBe('не посчитано: расчёт снят');
    expect(told('список сумм: /tmp/src.md5 не записан (расчёт снят) — 1 строка отклонено', 'warning')).toBe(true);
  });

  it('закрытие окна снимает расчёт, который ещё не ответил', async () => {
    mocks.buildChecksumLists.mockImplementation(() => new Promise(() => {}));
    const panel = await start();
    const requestId = String(mocks.buildChecksumLists.mock.calls[0][1]);

    fireEvent.click(within(panel).getByRole('button', { name: 'Закрыть диалог' }));
    await waitFor(() => expect(mocks.cancelBuildChecksumLists).toHaveBeenCalledWith(requestId));
    expect(screen.queryByRole('dialog', { name: 'Список контрольных сумм' })).toBeNull();
  });

  it('кнопка снятия держит отказ, когда бэкенд ответил без признака снятия', async () => {
    const held: { finish?: (value: unknown) => void } = {};
    mocks.buildChecksumLists.mockImplementation(() => new Promise((resolve) => { held.finish = resolve; }));
    const panel = await start();
    const requestId = String(mocks.buildChecksumLists.mock.calls[0][1]);

    fireEvent.click(within(panel).getByRole('button', { name: 'Отмена' }));
    await waitFor(() => expect(mocks.cancelBuildChecksumLists).toHaveBeenCalledWith(requestId));
    // Снятие могло не дойти до площадки: она уже дочитала объекты и отвечает целым
    // списком. Отказ пользователя обязана держать сторона фронта, а не только ответ Rust.
    held.finish?.(answer(requestId, [
      rowOf('/tmp/src/one/x.txt', 'x.txt'),
      rowOf('/tmp/src/two/y.txt', 'y.txt'),
    ], { cancelled: false }));
    await waitFor(() => expect(attrOf(panel, 'state')).toBe('done'));
    expect(mocks.saveChecksumList).not.toHaveBeenCalled();
    expect(textOf(panel, 'summary')).toBe('список не записан: расчёт снят');
    expect(told('список сумм: /tmp/src.md5 не записан (расчёт снят)', 'warning')).toBe(true);
  });

  it('итог снятого окна не попадает в список, открытый после него', async () => {
    const first: { finish?: (value: unknown) => void } = {};
    const second: { finish?: (value: unknown) => void } = {};
    let phase = 0;
    mocks.saveChecksumList.mockReset().mockResolvedValue(97);
    mocks.buildChecksumLists.mockImplementation(() => {
      phase += 1;
      const box = phase === 1 ? first : second;
      return new Promise((resolve) => { box.finish = resolve; });
    });
    const panel = await start();
    const firstId = String(mocks.buildChecksumLists.mock.calls[0][1]);
    fireEvent.click(within(panel).getByRole('button', { name: 'Закрыть диалог' }));
    // Тот же корень: второй вход открывается в этом же дереве, иначе проверка видела бы
    // два независимых приложения, а не гонку двух расчётов.
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'file.checksumList:md5' }));
    const fresh = await screen.findByRole('dialog', { name: 'Список контрольных сумм' });
    await waitFor(() => expect(mocks.buildChecksumLists).toHaveBeenCalledTimes(2));

    // Ответ первого расчёта приходит, когда на экране уже другой запрос: чужой список
    // обязан остаться «в пути», а не показать записанный файл.
    first.finish?.(answer(firstId, [
      rowOf('/tmp/src/one/x.txt', 'x.txt'),
      rowOf('/tmp/src/two/y.txt', 'y.txt'),
    ]));
    await flash();
    expect(mocks.saveChecksumList).not.toHaveBeenCalled();
    expect(textOf(fresh, 'progress')).toBe('список сумм: считаю 0 из 2');
    expect(fresh.querySelector('[data-build-log]')).toBeNull();
    expect(attrOf(fresh, 'state')).toBe('running');

    second.finish?.(answer(String(mocks.buildChecksumLists.mock.calls[1][1]), [
      rowOf('/tmp/src/one/x.txt', 'x.txt'),
      rowOf('/tmp/src/two/y.txt', 'y.txt'),
    ]));
    await waitFor(() => expect(mocks.saveChecksumList).toHaveBeenCalledTimes(1));
    expect(textOf(fresh, 'progress')).toBe('список сумм: посчитано 2 из 2');
  });

  it('занятое имя списка спрашивает согласие до чтения дисков', async () => {
    mocks.saveChecksumList.mockReset().mockResolvedValue(97);
    mocks.refreshObject.mockResolvedValue({
      name: 'src.md5', path: '/tmp/src.md5', isDir: false, size: 10, modified: 1,
      readOnly: false, hidden: false, extension: 'md5', unavailable: false,
    });
    settled([
      rowOf('/tmp/src/one/x.txt', 'x.txt', { digest: MD5_A }),
      rowOf('/tmp/src/two/y.txt', 'y.txt', { digest: MD5_B }),
    ]);
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'file.checksumList:md5' }));

    const ask = await screen.findByRole('dialog', { name: 'Список уже существует' });
    // Отпечатки ещё не считаны: вопрос обязан предшествовать команде, иначе согласие
    // пришло бы после минут работы.
    expect(mocks.refreshObject).toHaveBeenCalledWith('/tmp/src.md5');
    expect(mocks.buildChecksumLists).not.toHaveBeenCalled();
    expect(ask.textContent).toContain('/tmp/src.md5 уже есть');

    fireEvent.click(within(ask).getByRole('button', { name: 'Перезаписать' }));
    const panel = await screen.findByRole('dialog', { name: 'Список контрольных сумм' });
    await waitFor(() => expect(mocks.saveChecksumList).toHaveBeenCalledTimes(1));
    expect(mocks.saveChecksumList).toHaveBeenCalledWith(
      '/tmp/src.md5',
      `${MD5_A}  x.txt\n${MD5_B}  y.txt\n`,
      true,
    );
    expect(told('список сумм: MD5 записан в /tmp/src.md5 — 2 объекта', 'info')).toBe(true);
  });

  it('отказ от перезаписи не начинает расчёт', async () => {
    mocks.refreshObject.mockResolvedValue({
      name: 'src.md5', path: '/tmp/src.md5', isDir: false, size: 10, modified: 1,
      readOnly: false, hidden: false, extension: 'md5', unavailable: false,
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Выделить объекты из подкаталогов слева' }));
    fireEvent.click(screen.getByRole('button', { name: 'file.checksumList:md5' }));

    const ask = await screen.findByRole('dialog', { name: 'Список уже существует' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Отмена' }));
    await flash();
    expect(screen.queryByRole('dialog', { name: 'Список уже существует' })).toBeNull();
    expect(mocks.buildChecksumLists).not.toHaveBeenCalled();
    expect(mocks.saveChecksumList).not.toHaveBeenCalled();
  });

  it('отказ записи называется в диалоге и в журнале', async () => {
    mocks.saveChecksumList.mockReset().mockRejectedValue(new Error('такой список уже существует'));
    settled([
      rowOf('/tmp/src/one/x.txt', 'x.txt', { digest: MD5_A }),
      rowOf('/tmp/src/two/y.txt', 'y.txt', { digest: MD5_B }),
    ]);
    const panel = await start();

    await waitFor(() => expect(attrOf(panel, 'state')).toBe('done'));
    expect(textOf(panel, 'summary')).toBe('итог неизвестен: такой список уже существует');
    expect(textOf(panel, 'log')).toBe('список сумм: такой список уже существует');
    expect(told('список сумм: такой список уже существует', 'error')).toBe(true);
    expect(panel.querySelector('[data-build-refused]')).toBeNull();
  });

  it('курсор без пометки даёт список из одной строки', async () => {
    mocks.saveChecksumList.mockReset().mockResolvedValue(41);
    settled([
      rowOf('/tmp/left/a.txt', 'a.txt', { digest: MD5_A }),
    ]);
    render(<App />);
    // Каталог панели нужен пути списка: без пометки список строится по курсору.
    fireEvent.click(screen.getByRole('button', { name: 'Войти в подкаталог left' }));
    fireEvent.click(screen.getByRole('button', { name: 'Курсор на файл left' }));
    fireEvent.click(screen.getByRole('button', { name: 'file.checksumList:md5' }));

    const panel = await screen.findByRole('dialog', { name: 'Список контрольных сумм' });
    await waitFor(() => expect(mocks.buildChecksumLists).toHaveBeenCalledTimes(1));
    expect(mocks.buildChecksumLists.mock.calls[0][0]).toEqual([
      { name: 'a.txt', path: '/tmp/left/a.txt', algorithm: 'md5' },
    ]);
    expect(textOf(panel, 'method')).toBe('Метод: MD5 · список: /tmp/src/deep.md5');
    await waitFor(() => expect(mocks.saveChecksumList).toHaveBeenCalledWith('/tmp/src/deep.md5', `${MD5_A}  a.txt\n`, false));
  });

  it('курсор на каталоге отказывает, не начав чтение', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Войти в подкаталог left' }));
    fireEvent.click(screen.getByRole('button', { name: 'Курсор на каталог left' }));
    fireEvent.click(screen.getByRole('button', { name: 'file.checksumList:md5' }));

    await waitFor(() => expect(told('список сумм: объект должен быть файлом, а не каталогом: docs', 'warning')).toBe(true));
    expect(screen.queryByRole('dialog', { name: 'Список контрольных сумм' })).toBeNull();
    expect(mocks.buildChecksumLists).not.toHaveBeenCalled();
  });

  it('курсор на удалённом объекте отказывает по имени', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Войти в подкаталог left' }));
    fireEvent.click(screen.getByRole('button', { name: 'Курсор на удалённый left' }));
    fireEvent.click(screen.getByRole('button', { name: 'file.checksumList:md5' }));

    await waitFor(() =>
      expect(told('список сумм: список сумм на удалённом объекте не пишется: onhost.txt', 'warning')).toBe(true),
    );
    expect(mocks.buildChecksumLists).not.toHaveBeenCalled();
  });

  it('ни пометки, ни курсора — отказ журнала без окна расчёта', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'file.checksumList:md5' }));

    await waitFor(() =>
      expect(told('список сумм: нечего записывать: ни один объект не помечен и курсор не стоит на строке', 'warning')).toBe(true),
    );
    expect(screen.queryByRole('dialog', { name: 'Список контрольных сумм' })).toBeNull();
    expect(mocks.buildChecksumLists).not.toHaveBeenCalled();
  });
});

// TC 3.6, #252 (б): ширины колонок проходят через настройки приложения. Сама
// панель в этом файле замокана, поэтому здесь проверяется только то, за что
// отвечает `App`: значение доезжает до своей панели, возвращается в настройку и
// в хранилище, не задевая состав колонок и соседнюю панель.
describe('ширина колонки через настройки приложения (TC 3.6 шаг 4, #252 (б))', () => {
  const panel = (side: string) =>
    document.querySelector(`[data-file-panel="${side}"]`) as HTMLElement;
  const widthsOf = (side: string) => JSON.parse(panel(side).getAttribute('data-column-widths') ?? 'null');
  const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');

  it('записанная ширина приходит каждой панели своей', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        editor: '',
        columns: { left: null, right: null },
        columnWidths: { left: { size: 150 }, right: { modified: 170 } },
      }),
    );
    render(<App />);

    expect(widthsOf('left')).toEqual({ size: 150 });
    expect(widthsOf('right')).toEqual({ modified: 170 });
  });

  it('панель без своей ширины получает пустой набор, а не чужой', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ columnWidths: { left: {}, right: { size: 150 } } }),
    );
    render(<App />);

    expect(widthsOf('left')).toEqual({});
    expect(widthsOf('right')).toEqual({ size: 150 });
  });

  it('вызов панели пишет ширину своей стороны в настройку и в хранилище', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Придвинуть колонку left' }));

    expect(stored().columnWidths).toEqual({ left: { size: 150 }, right: {} });
    expect(widthsOf('left')).toEqual({ size: 150 });
    // У донора ширины лежат по сторонам отдельно: жест в левой не двигает правую.
    expect(widthsOf('right')).toEqual({});
    // Состав колонок от правки ширины не меняется.
    expect(stored().columns).toEqual({ left: null, right: null });
    expect(panel('left').getAttribute('data-column-keys')).toBe('');
  });

  it('правая панель отдаёт ширину своей стороне', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Придвинуть колонку right' }));

    expect(widthsOf('right')).toEqual({ size: 150 });
    expect(widthsOf('left')).toEqual({});
    expect(stored().columnWidths).toEqual({ left: {}, right: { size: 150 } });
  });

  it('сброс ширины убирает значение и из настройки, и из хранилища', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ columnWidths: { left: { size: 200 }, right: {} } }),
    );
    render(<App />);
    expect(widthsOf('left')).toEqual({ size: 200 });

    fireEvent.click(screen.getByRole('button', { name: 'Вернуть ширину left' }));

    expect(widthsOf('left')).toEqual({});
    expect(stored().columnWidths).toEqual({ left: {}, right: {} });
  });
});

describe('порядок колонок доходит до панели (TC 3.6 шаг 5, #252 (в))', () => {
  const keysOf = (side: string) =>
    document.querySelector(`[data-panel="${side}"]`)?.getAttribute('data-column-keys');
  const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');

  it('сохранённый порядок возвращается панелями без пересборки', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ editor: '', columns: { left: ['name', 'extension', 'size'], right: ['name', 'size', 'extension'] } }),
    );
    render(<App />);

    expect(keysOf('left')).toBe(JSON.stringify(['name', 'extension', 'size']));
    expect(keysOf('right')).toBe(JSON.stringify(['name', 'size', 'extension']));
  });

  it('стрелки в окне пишут порядок и в состояние, и в хранилище', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ editor: '', columns: { left: ['name', 'size', 'modified'], right: null } }),
    );
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Настройки' }));
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Колонки' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ниже: колонка Размер в левой панели' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));

    expect(keysOf('left')).toBe(JSON.stringify(['name', 'modified', 'size']));
    expect(stored().columns).toEqual({
      left: ['name', 'modified', 'size'],
      right: null,
    });
  });
});

/// Ширина hex-строки через приложение (TC 3.1, #253 (в), шаг 2). Величина одна на обе
/// панели: просмотрщик показывает файл, а не сторону, поэтому выбор из окна левой панели
/// обязан дойти и до правой.
describe('ширина hex-строки через настройки приложения (TC 3.1, #253 (в), шаг 2)', () => {
  const panel = (side: string) => document.querySelector(`[data-file-panel="${side}"]`) as HTMLElement;
  const widthOf = (side: string) => panel(side).getAttribute('data-hex-width');
  const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');

  it('записанная ширина приходит обеим панелям', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ hexBytesPerLine: 32 }));
    render(<App />);

    expect(widthOf('left')).toBe('32');
    expect(widthOf('right')).toBe('32');
  });

  it('хранилище без поля даёт штатную ширину', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ editor: 'micro' }));
    render(<App />);

    expect(widthOf('left')).toBe('16');
    expect(widthOf('right')).toBe('16');
  });

  it('неизвестная ширина в хранилище садится на штатную', () => {
    // Поле правит человек, и значение могло остаться от сборки с другим набором ширин.
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ hexBytesPerLine: 12 }));
    render(<App />);

    expect(widthOf('left')).toBe('16');
  });

  it('окно отдаёт ширину в настройку, в хранилище и обеим панелям', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Сузить hex-строку left' }));

    expect(stored().hexBytesPerLine).toBe(24);
    expect(widthOf('left')).toBe('24');
    expect(widthOf('right')).toBe('24');
    // Правка ширины не имеет права сбросить соседние настройки: программа правки и
    // состав колонок остаются штатными.
    expect(stored().editor).toBe('');
    expect(stored().columns).toEqual({ left: null, right: null });
  });

  it('выбор правой панели пишет ту же величину: ширина одна на обе панели', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Сузить hex-строку right' }));

    expect(stored().hexBytesPerLine).toBe(32);
    expect(widthOf('left')).toBe('32');
    expect(widthOf('right')).toBe('32');
  });
});

/// Быстрый просмотр (TC 3.2, #331 шаг 1). Что показать и почему отказать — слой и док
/// (`quickView.test.ts`, `QuickViewPane.test.tsx`); здесь проверяется то, что принадлежит
/// приложению: режим живёт поверх обеих панелей, док занимает ячейку панели напротив
/// источника, читает строку под курсором, следует за её шагом, выключается повтором и не
/// даёт `Tab` увести фокус на скрытую панель и сама возвращает фокус списку, когда док
/// выключается (этап 187, #331 (б)).
describe('быстрый просмотр по Ctrl+Q (TC 3.2, #331 шаг 1)', () => {
  const utf8 = new TextEncoder();
  const panel = (side: 'left' | 'right') => document.querySelector(`[data-file-panel="${side}"]`) as HTMLElement;
  /// Сам док и его список-источник: перенос фокуса проверяется по активному элементу,
  /// поэтому обе точки нужны именованными (TC 3.2, #331 (б)).
  const dock = () => document.querySelector('[data-quick-view-dock]');
  const listFocus = (side: 'left' | 'right') =>
    document.querySelector(`[data-file-panel="${side}"] [data-panel-focus]`);
  const mode = () => document.querySelector('main')?.getAttribute('data-quick-view');
  const bar = () => document.querySelector('[data-qv-bar]')?.textContent;
  const notice = () => document.querySelector('[data-qv-notice]')?.textContent;
  const bodyText = () => document.querySelector('[data-qv-text]')?.textContent;
  const footprint = () => document.querySelector('[data-qv-footprint]')?.textContent;
  const menuState = () => document.querySelector('[data-menu-quick-view]')?.getAttribute('data-menu-quick-view');
  const enable = () => fireEvent.keyDown(window, { key: 'q', ctrlKey: true });
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  it('док занимает панель напротив и называет строку под курсором', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();

    expect(mode()).toBe('left');
    expect(panel('right').getAttribute('data-hidden')).toBe('true');
    expect(panel('left').getAttribute('data-hidden')).toBe('false');
    expect(screen.getByRole('region', { name: 'Быстрый просмотр, панель правая' })).toBeInTheDocument();
    expect(bar()).toBe('a.txt — читаю файл');
    // Чтение отказывает вне Tauri, и док обязан назвать причину, а не остаться на «читаю».
    await waitFor(() => expect(notice()).toContain('не прочитать'));
  });

  it('док стоит в сетке на ячейке скрытой панели, а не в потоке', () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    const dock = screen.getByRole('region', { name: 'Быстрый просмотр, панель правая' });
    // Рядом правая панель — третья колонка; без явной ячейки док встал бы на рельс,
    // потому что скрытая панель выпадает из автоматической раскладки сетки.
    expect(dock.className).toContain('row-start-1 col-start-3');
    expect(document.querySelector('main')?.className).toContain('grid-cols-[minmax(0,1fr)_46px_minmax(0,1fr)]');

    click('view.stacked');
    // В стопке правая панель — третья строка, а рельс остаётся на второй: скрытая панель
    // не должна сдвигать ни док, ни рельс.
    expect(screen.getByRole('region', { name: 'Быстрый просмотр, панель правая' }).className)
      .toContain('row-start-3 col-start-1');
  });

  it('док source справа встаёт на ячейку левой панели, а не на свою', async () => {
    render(<App />);
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await waitFor(() => expect(panel('right').getAttribute('data-active')).toBe('true'));
    click('Курсор на файл right');
    enable();
    expect(screen.getByRole('region', { name: 'Быстрый просмотр, панель левая' }).className)
      .toContain('row-start-1 col-start-1');
  });

  it('повтор выключает режим и возвращает обе панели', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    await flush();
    enable();

    expect(mode()).toBe('off');
    expect(document.querySelector('[data-qv-bar]')).toBeNull();
    expect(panel('left').getAttribute('data-hidden')).toBe('false');
    expect(panel('right').getAttribute('data-hidden')).toBe('false');
  });

  it('док берёт строку под курсором, а не отмеченные объекты', async () => {
    render(<App />);
    click('Выделить всё слева');
    click('Курсор на другой файл left');
    enable();

    expect(bar()).toBe('b.txt — читаю файл');
    expect(bar()).not.toContain('a.txt');
  });

  it('док следует за шагом курсора и читает новый файл', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      utf8.encode(path.endsWith('b.txt') ? 'тело B' : 'тело A'));
    render(<App />);
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodyText()).toBe('тело A'));

    click('Курсор на другой файл left');
    await waitFor(() => expect(bodyText()).toBe('тело B'));
    expect(mocks.readPreviewBytes).toHaveBeenNthCalledWith(1, '/tmp/left/a.txt');
    expect(mocks.readPreviewBytes).toHaveBeenNthCalledWith(2, '/tmp/left/b.txt');
    expect(bar()).toBe('b.txt — текст UTF-8');
  });

  it('шаг курсора показывает ожидание, а не прежнее тело', async () => {
    // Ответ для `b.txt` намеренно задержан: без сброса тела эффектом док остался бы на
    // показанных байтах `a.txt` и назвал бы чужое содержимое.
    let releaseB: (bytes: Uint8Array) => void = () => {};
    mocks.readPreviewBytes.mockImplementation((path: string) => (path.endsWith('b.txt')
      ? new Promise<Uint8Array>((resolve) => {
        releaseB = resolve;
      })
      : Promise.resolve(utf8.encode('тело A'))));
    render(<App />);
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodyText()).toBe('тело A'));

    click('Курсор на другой файл left');
    expect(bar()).toBe('b.txt — читаю файл');
    expect(bodyText()).toBeUndefined();

    releaseB(utf8.encode('тело B'));
    await flush();
    expect(bodyText()).toBe('тело B');
  });

  it('идущее чтение прежнего файла не попадает в док после шага курсора', async () => {
    // Ответ на `a.txt` намеренно задержан: без токена он доехал бы позже и затёр бы
    // показанное тело `b.txt`, а пользователь прочитал бы не тот файл.
    let releaseA: (bytes: Uint8Array) => void = () => {};
    mocks.readPreviewBytes.mockImplementation((path: string) => (path.endsWith('a.txt')
      ? new Promise<Uint8Array>((resolve) => {
        releaseA = resolve;
      })
      : Promise.resolve(utf8.encode('тело B'))));
    render(<App />);
    click('Курсор на файл left');
    enable();
    click('Курсор на другой файл left');
    await waitFor(() => expect(bodyText()).toBe('тело B'));

    releaseA(utf8.encode('тело A'));
    await flush();
    expect(bodyText()).toBe('тело B');
    expect(bar()).toBe('b.txt — текст UTF-8');
  });

  it('каталог под курсором назван отказом и не читается', async () => {
    render(<App />);
    click('Курсор на каталог left');
    enable();

    expect(mode()).toBe('left');
    expect(notice()).toContain('каталог');
    expect(mocks.readPreviewBytes).not.toHaveBeenCalled();
  });

  it('удалённый файл назван нереализованным и не читается', async () => {
    render(<App />);
    click('Курсор на удалённый left');
    enable();

    expect(notice()).toContain('удалённый файл');
    expect(mocks.readPreviewBytes).not.toHaveBeenCalled();
  });

  it('пустой список под курсором назван, а не оставлен пустым', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    click('Снять курсор left');

    expect(bar()).toBe('быстрый просмотр — список пуст');
    expect(notice()).toContain('под курсором нет строки');
  });

  it('источником становится активная панель, а док встаёт напротив', async () => {
    render(<App />);
    click('Курсор на файл right');
    click('Курсор на файл left');
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await waitFor(() => expect(panel('right').getAttribute('data-active')).toBe('true'));
    enable();

    expect(mode()).toBe('right');
    expect(panel('left').getAttribute('data-hidden')).toBe('true');
    expect(screen.getByRole('region', { name: 'Быстрый просмотр, панель левая' })).toBeInTheDocument();
    expect(bar()).toBe('a.txt — читаю файл');
  });

  it('Tab уходит на соседнюю панель без дока и в док с доком', async () => {
    render(<App />);
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await waitFor(() => expect(panel('right').getAttribute('data-active')).toBe('true'));
    fireEvent.keyDown(panel('right'), { key: 'Tab' });
    await waitFor(() => expect(panel('left').getAttribute('data-active')).toBe('true'));

    click('Курсор на файл left');
    enable();
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await flush();
    // Док занимает ячейку скрытой панели: `Tab` уходит в него, а активной остаётся
    // панель-источник — иначе F5/F6 относились бы к панели без курсора.
    expect(document.activeElement).toBe(dock());
    expect(panel('left').getAttribute('data-active')).toBe('true');
    expect(panel('right').getAttribute('data-active')).toBe('false');
    expect(mode()).toBe('left');
  });

  it('Tab из дока возвращает фокус списку источника, режим остаётся включённым', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await flush();
    expect(document.activeElement).toBe(dock());

    fireEvent.keyDown(dock()!, { key: 'Tab' });
    await flush();
    expect(mode()).toBe('left');
    expect(document.activeElement).toBe(listFocus('left'));
    expect(panel('left').getAttribute('data-active')).toBe('true');
  });

  it('Esc в доке выключает режим и возвращает фокус списку', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await flush();
    expect(document.activeElement).toBe(dock());

    // Глобального слушателя `Esc` для режима нет: выключение обязано прийти из дока.
    fireEvent.keyDown(dock()!, { key: 'Escape' });
    await flush();
    expect(mode()).toBe('off');
    expect(document.activeElement).toBe(listFocus('left'));
  });

  it('Ctrl+Q в доке выключает режим и не оставляет фокус на скрытой панели', async () => {
    render(<App />);
    click('Курсор на файл right');
    click('Курсор на файл left');
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await waitFor(() => expect(panel('right').getAttribute('data-active')).toBe('true'));
    enable();
    fireEvent.keyDown(panel('right'), { key: 'Tab' });
    await flush();
    expect(document.activeElement).toBe(dock());
    expect(panel('left').getAttribute('data-hidden')).toBe('true');

    fireEvent.keyDown(dock()!, { key: 'q', ctrlKey: true });
    await flush();
    expect(mode()).toBe('off');
    expect(document.activeElement).toBe(listFocus('right'));
    expect(panel('right').getAttribute('data-active')).toBe('true');
  });

  it('Tab в модифицированном виде не трогает ни панель, ни док', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    fireEvent.keyDown(panel('left'), { key: 'Tab', ctrlKey: true });
    await flush();
    expect(document.activeElement).not.toBe(dock());
    expect(panel('right').getAttribute('data-active')).toBe('false');
    expect(mode()).toBe('left');
  });

  it('Tab в поле панели остаётся переходом по контролам', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    const field = screen.getByRole('textbox', { name: 'Поле панели left' });
    field.focus();

    // Фокус в поле пути или поиска значит, что пользователь печатает: переключение
    // панелей и вход в док по `Tab` там запрещены.
    fireEvent.keyDown(field, { key: 'Tab' });
    await flush();
    expect(document.activeElement).toBe(field);
    expect(panel('right').getAttribute('data-active')).toBe('false');
    expect(mode()).toBe('left');
  });

  it('пункт меню включает и выключает тот же режим, что и клавиша', async () => {
    render(<App />);
    click('Курсор на файл left');
    expect(menuState()).toBe('off');

    click('view.quickView');
    expect(mode()).toBe('left');
    expect(menuState()).toBe('on');

    click('view.quickView');
    expect(mode()).toBe('off');
    expect(menuState()).toBe('off');
  });

  it('одна панель при активном доке не схлопывается: вторая дорожка нужна доку', async () => {
    render(<App />);
    click('view.single');
    await waitFor(() => expect(document.querySelector('main')?.className).toContain('grid-cols-[minmax(0,1fr)]'));

    click('Курсор на файл left');
    enable();
    await flush();
    expect(document.querySelector('main')?.className).toContain('46px');
    expect(screen.getByRole('region', { name: 'Быстрый просмотр, панель правая' })).toBeInTheDocument();
  });

  it('строка справки называет клавишу и где показывается тело', async () => {
    render(<App />);
    click('help.keys.files');

    const dialog = await screen.findByRole('dialog', { name: 'Горячие клавиши' });
    expect(dialog.textContent).toContain('Быстрый просмотр: содержимое строки под курсором в панели напротив');
    // Шаг #331 (б): справка обязана называть и клавиши самого дока — пользователь читает
    // список, а не подвал, и иначе про `Tab` и `Esc` он не узнает.
    expect(dialog.textContent).toContain('Tab — фокус в док и обратно, Esc в доке выключает');
    // Просмотр по `F3` остаётся: док его не заменяет, а побайтовый показ — там же.
    expect(dialog.textContent).toContain('F3');
    // Шаг #331 (в): отдельное окно — соседняя клавиша, и справка обязана её называть.
    expect(dialog.textContent).toContain('Ctrl+Shift+Q');
    expect(dialog.textContent).toContain('Отдельное окно быстрого просмотра поверх панелей');
  });

  it('сдвиг у клавиши открывает отдельное окно, а не док', async () => {
    render(<App />);
    click('Курсор на файл left');
    fireEvent.keyDown(window, { key: 'q', ctrlKey: true, shiftKey: true });
    await flush();

    // `Ctrl+Shift+Q` у донора — отдельное окно Quick view, соседняя клавиша рядом с `Ctrl+Q`.
    // Док от неё не включается: иначе одно нажатие показало бы две поверхности.
    expect(mode()).toBe('off');
    expect(document.querySelector('[data-quick-view-dock]')).toBeNull();
    expect(document.querySelector('[data-quick-view-window]')).toBeTruthy();
    expect(bar()).toContain('a.txt');
  });

  it('тот же курсор второй раз не перечитывает файл', async () => {
    mocks.readPreviewBytes.mockResolvedValue(utf8.encode('тело A'));
    render(<App />);
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodyText()).toBe('тело A'));

    click('Курсор на файл left');
    await flush();
    expect(mocks.readPreviewBytes).toHaveBeenCalledTimes(1);
    expect(bodyText()).toBe('тело A');
  });

  /// Шаг #331 (а) (Этап 186): занятость каталога. Донор показывает сведения о занятом
  /// месте, когда курсор стоит на папке, а строка панели несёт размер только файла —
  /// значит приложению нужна отдельная команда обхода, её снятие на шаге курсора и
  /// отказ звать её для файла, удалённого пути и выключенного дока.
  it('занятость каталога считается отдельной командой и показывается в доке', async () => {
    mocks.directoryFootprint.mockResolvedValue({
      path: '/tmp/left/docs', bytes: 4096, files: 12, dirs: 3, scanned: 15,
      incomplete: false, cancelled: false, error: null,
    });
    render(<App />);
    click('Курсор на каталог left');
    enable();
    await waitFor(() => expect(footprint()).toContain('4.00 КиБ'));

    expect(footprint()).toBe('занятое место: 4.00 КиБ, 12 файлов, 3 каталога');
    expect(mocks.directoryFootprint).toHaveBeenCalledTimes(1);
    expect(mocks.directoryFootprint.mock.calls[0]?.[0]).toBe('/tmp/left/docs');
    // Обход идёт под своим id: без него снятие на шаге курсора не нашло бы живой поток.
    expect(typeof mocks.directoryFootprint.mock.calls[0]?.[1]).toBe('string');
    expect(mocks.directoryFootprint.mock.calls[0]?.[1]).not.toBe('');
    // Каталога как тела нет: байты у дока спрашивает файл, а не папка.
    expect(mocks.readPreviewBytes).not.toHaveBeenCalled();
  });

  it('файл под курсором не просит обхода и строки о занятом месте не показывает', async () => {
    mocks.readPreviewBytes.mockResolvedValue(utf8.encode('тело A'));
    render(<App />);
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodyText()).toBe('тело A'));

    expect(mocks.directoryFootprint).not.toHaveBeenCalled();
    expect(footprint()).toBeUndefined();
  });

  it('удалённый каталог не обходится локальной командой', async () => {
    mocks.directoryFootprint.mockResolvedValue({
      path: '/tmp/left/docs', bytes: 4096, files: 12, dirs: 3, scanned: 15,
      incomplete: false, cancelled: false, error: null,
    });
    render(<App />);
    click('Курсор на удалённый каталог left');
    enable();
    await flush();

    // Обход читает локальную файловую систему: под remote-путём он дал бы числа
    // чужого каталога либо отказ, и то и другое док показал бы как своё.
    expect(mocks.directoryFootprint).not.toHaveBeenCalled();
    expect(footprint()).toBeUndefined();
    // Отказ дока называет каталог раньше, чем удалённый путь: класс объекта важнее
    // транспорта, и под доком всё равно нет ни тела, ни чисел.
    expect(notice()).toContain('каталог');
  });

  it('прежний отказ не показывается под новой строкой', async () => {
    // Отказ намеренно задержан: без токена в catch док назвал бы отсутствующим
    // каталог, под курсором которого сейчас всё читается.
    let rejectDocs: (error: Error) => void = () => {};
    mocks.directoryFootprint.mockImplementation(() => new Promise((_resolve, reject) => {
      rejectDocs = reject;
    }));
    render(<App />);
    click('Курсор на каталог left');
    enable();
    await flush();

    click('Курсор на другой файл left');
    await flush();
    expect(footprint()).toBeUndefined();

    rejectDocs(new Error('обход прерван'));
    await flush();
    expect(footprint()).toBeUndefined();
  });

  it('шаг курсора с каталога снимает обход, и прежний ответ в док не попадает', async () => {
    // Ответ намеренно задержан: без снятия и токена большой каталог дочитывал бы
    // диск уже скрытого дока, а его числа показались бы под следующей строкой.
    let releaseDocs: (value: {
      path: string; bytes: number; files: number; dirs: number; scanned: number;
      incomplete: boolean; cancelled: boolean; error: string | null;
    }) => void = () => {};
    let docsRequestId = '';
    mocks.directoryFootprint.mockImplementation((_path: string, requestId: string) => {
      docsRequestId = requestId;
      return new Promise((resolve) => {
        releaseDocs = resolve;
      });
    });
    render(<App />);
    click('Курсор на каталог left');
    enable();
    await flush();
    expect(footprint()).toBe('занятое место: считаю…');

    click('Курсор на другой файл left');
    await flush();
    expect(mocks.cancelDirectoryFootprint).toHaveBeenCalledWith(docsRequestId);
    expect(docsRequestId).not.toBe('');
    expect(mocks.directoryFootprint).toHaveBeenCalledTimes(1);
    expect(footprint()).toBeUndefined();

    releaseDocs({
      path: '/tmp/left/docs', bytes: 4096, files: 12, dirs: 3, scanned: 15,
      incomplete: false, cancelled: false, error: null,
    });
    await flush();
    expect(footprint()).toBeUndefined();
  });

  it('поздний ответ прежнего каталога не подменяет числа нового', async () => {
    // Шаг каталог → каталог: под файлом прежний ответ всё равно не показался бы,
    // поэтому токен в `then` проверяется именно здесь.
    let releaseFirst: (value: {
      path: string; bytes: number; files: number; dirs: number; scanned: number;
      incomplete: boolean; cancelled: boolean; error: string | null;
    }) => void = () => {};
    let firstId = '';
    let secondId = '';
    let calls = 0;
    mocks.directoryFootprint.mockImplementation((_path: string, requestId: string) => {
      calls += 1;
      if (calls === 1) {
        firstId = requestId;
        return new Promise((resolve) => {
          releaseFirst = resolve;
        });
      }
      // Новый обход идёт и не отвечает: док обязан показать ожидание, а не прошлое число.
      secondId = requestId;
      return new Promise(() => {});
    });
    render(<App />);
    click('Курсор на каталог left');
    enable();
    await flush();
    expect(footprint()).toBe('занятое место: считаю…');

    click('Курсор на другой каталог left');
    await flush();
    expect(firstId).not.toBe('');
    // Id обхода отличим между запросами: снятие идёт по id, и одинаковый id на два запроса
    // снял бы новый обход вместо прежнего.
    expect(secondId).not.toBe(firstId);
    expect(mocks.directoryFootprint).toHaveBeenCalledTimes(2);
    expect(footprint()).toBe('занятое место: считаю…');

    releaseFirst({
      path: '/tmp/left/docs', bytes: 4096, files: 12, dirs: 3, scanned: 15,
      incomplete: false, cancelled: false, error: null,
    });
    await flush();
    expect(footprint()).toBe('занятое место: считаю…');
  });

  it('поздний отказ прежнего каталога не подменяет ожидание нового', async () => {
    // Без токена в `catch` док назвал бы недоступным каталог, обход которого ещё идёт.
    let rejectFirst: (error: Error) => void = () => {};
    let calls = 0;
    mocks.directoryFootprint.mockImplementation(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise((_resolve, reject) => {
          rejectFirst = reject;
        });
      }
      return new Promise(() => {});
    });
    render(<App />);
    click('Курсор на каталог left');
    enable();
    await flush();
    expect(footprint()).toBe('занятое место: считаю…');

    click('Курсор на другой каталог left');
    await flush();
    expect(footprint()).toBe('занятое место: считаю…');

    rejectFirst(new Error('обход прерван'));
    await flush();
    expect(footprint()).toBe('занятое место: считаю…');
  });

  it('выключение дока снимает обход с тем же id, под которым он запрошен', async () => {
    mocks.directoryFootprint.mockResolvedValue({
      path: '/tmp/left/docs', bytes: 4096, files: 12, dirs: 3, scanned: 15,
      incomplete: false, cancelled: false, error: null,
    });
    render(<App />);
    click('Курсор на каталог left');
    enable();
    await waitFor(() => expect(footprint()).toContain('4.00 КиБ'));
    const requestId = mocks.directoryFootprint.mock.calls[0]?.[1];

    enable();
    await flush();
    expect(mode()).toBe('off');
    expect(mocks.cancelDirectoryFootprint).toHaveBeenCalledWith(requestId);
  });

  it('обход без ответа показан названной причиной, а не пустой строкой', async () => {
    mocks.directoryFootprint.mockRejectedValue(new Error('нет доступа к каталогу'));
    render(<App />);
    click('Курсор на каталог left');
    enable();
    await waitFor(() => expect(footprint()).toContain('нет доступа'));

    expect(footprint()).toBe('занятое место неизвестно: нет доступа к каталогу');
  });
});

/// Этап 191 (TC 3.2, #331 (в)): отдельное окно быстрого просмотра по `Ctrl+Shift+Q`.
/// Форма показа общая с доком и проверяется в `QuickViewWindow.test.tsx`; здесь проверяется
/// то, что видно только из приложения: независимость двух поверхностей, фиксация
/// источника-панели, возврат фокуса списку и журнал, называющий окно, а не режим дока.
describe('отдельное окно быстрого просмотра по Ctrl+Shift+Q (TC 3.2, #331 (в))', () => {
  const utf8 = new TextEncoder();
  const win = () => document.querySelector('[data-quick-view-window]');
  const dock = () => document.querySelector('[data-quick-view-dock]');
  const panel = (side: 'left' | 'right') => document.querySelector(`[data-file-panel="${side}"]`) as HTMLElement;
  const listFocus = (side: 'left' | 'right') =>
    document.querySelector(`[data-file-panel="${side}"] [data-panel-focus]`);
  const mode = () => document.querySelector('main')?.getAttribute('data-quick-view');
  /// Плашки имени обеих поверхностей: когда открыты док и окно, их две, и порядок в DOM
  /// фиксирует, какая из них что показывает — док рисуется раньше окна.
  const bars = () => [...document.querySelectorAll('[data-qv-bar]')].map((node) => node.textContent);
  const bar = () => document.querySelector('[data-qv-bar]')?.textContent;
  const notice = () => document.querySelector('[data-qv-notice]')?.textContent;
  const bodyText = () => document.querySelector('[data-qv-text]')?.textContent;
  const menuWindow = () => document.querySelector('[data-menu-quick-window]')?.getAttribute('data-menu-quick-window');
  const openWin = () => fireEvent.keyDown(window, { key: 'q', ctrlKey: true, shiftKey: true });
  const enable = () => fireEvent.keyDown(window, { key: 'q', ctrlKey: true });
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  it('окно открывается поверх панелей и не меняет их видимость и сетку', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await flush();

    expect(win()?.getAttribute('data-quick-view-window')).toBe('left');
    // В отличие от дока, окно стоит `fixed` поверх сетки: прятать вторую панель и добавлять
    // дорожку нечего, иначе показ съел бы место у списка, который его ведёт.
    expect(panel('right').getAttribute('data-hidden')).toBe('false');
    expect(document.querySelector('main')?.className).toContain('minmax(0,1fr)_46px_minmax(0,1fr)');
    expect(mode()).toBe('off');
    expect(dock()).toBeNull();
  });

  it('повтор закрывает окно и возвращает фокус списку источника', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await flush();
    (win() as HTMLElement).focus();
    expect(document.activeElement).toBe(win());

    openWin();
    await flush();
    expect(win()).toBeNull();
    // После снятия окна фокус остался бы на `<body>`, и следующие стрелки не двигали бы
    // курсор — тот же класс, что снят у дока на шаге #331 (б).
    expect(document.activeElement).toBe(listFocus('left'));

    // Возврат обязан смотреть на сторону источника: окно правой панели возвращает фокус
    // списку правой панели, иначе возврат был бы зашит в «левую».
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await waitFor(() => expect(panel('right').getAttribute('data-active')).toBe('true'));
    openWin();
    await flush();
    expect(win()?.getAttribute('data-quick-view-window')).toBe('right');
    (win() as HTMLElement).focus();
    openWin();
    await flush();
    expect(win()).toBeNull();
    expect(document.activeElement).toBe(listFocus('right'));
  });

  it('окно и док независимы: каждая клавиша трогает только свою поверхность', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await flush();

    enable();
    await flush();
    expect(dock()).toBeTruthy();
    expect(win()).toBeTruthy();
    expect(mode()).toBe('left');

    enable();
    await flush();
    // Выключение дока окно не снимает: у донора это два отдельных режима.
    expect(dock()).toBeNull();
    expect(win()).toBeTruthy();

    openWin();
    await flush();
    expect(win()).toBeNull();
    expect(mode()).toBe('off');
  });

  it('док и окно показывают разные строки одновременно', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      utf8.encode(path.endsWith('b.txt') ? 'тело B' : 'тело A'));
    render(<App />);
    click('Курсор на файл left');
    click('Курсор на другой файл right');
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await waitFor(() => expect(panel('right').getAttribute('data-active')).toBe('true'));
    openWin();
    await flush();
    // Окно взяло правую панель; возвращаем активную, чтобы док включился с другой стороной.
    fireEvent.keyDown(panel('right'), { key: 'Tab' });
    await waitFor(() => expect(panel('left').getAttribute('data-active')).toBe('true'));
    enable();
    await flush();

    expect(dock()?.getAttribute('data-quick-view-dock')).toBe('right');
    expect(win()?.getAttribute('data-quick-view-window')).toBe('right');
    expect(bars()).toEqual(['a.txt — текст UTF-8', 'b.txt — текст UTF-8']);
    expect(document.querySelectorAll('[data-qv-text]')).toHaveLength(2);
    // Одно и то же окно источника читается дважды: поверхности держат свои токены, и ответ
    // одной не глушит показ другой.
    expect(mocks.readPreviewBytes).toHaveBeenCalledTimes(2);
  });

  it('окно следует за шагом курсора своей панели', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      utf8.encode(path.endsWith('b.txt') ? 'тело B' : 'тело A'));
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await waitFor(() => expect(bodyText()).toBe('тело A'));

    click('Курсор на другой файл left');
    await waitFor(() => expect(bodyText()).toBe('тело B'));
    expect(bar()).toBe('b.txt — текст UTF-8');
    expect(mocks.readPreviewBytes).toHaveBeenNthCalledWith(2, '/tmp/left/b.txt');
  });

  it('источник окна фиксируется при открытии: курсор другой панели его не переключает', async () => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      utf8.encode(path.endsWith('b.txt') ? 'тело B' : 'тело A'));
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await waitFor(() => expect(bodyText()).toBe('тело A'));

    // Курсор правой панели двигается, но окно смотрит на левую: показ обязан остаться на её
    // строке, иначе окно погналось бы за активной панелью и потеряло собственный источник.
    click('Курсор на другой файл right');
    await flush();
    expect(win()?.getAttribute('data-quick-view-window')).toBe('left');
    expect(bar()).toBe('a.txt — текст UTF-8');
    expect(bodyText()).toBe('тело A');
    expect(mocks.readPreviewBytes).toHaveBeenCalledTimes(1);

    // Активная панель уходит вправо, окно остаётся: показ привязан к источнику, а не к
    // тому, какая панель сейчас ведёт клавиатуру.
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await waitFor(() => expect(panel('right').getAttribute('data-active')).toBe('true'));
    expect(win()).toBeTruthy();
    expect(bar()).toBe('a.txt — текст UTF-8');
  });

  it('пустой список назван отказом самого окна', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await flush();
    click('Снять курсор left');
    await flush();

    expect(notice()).toContain('под курсором нет строки — окно показывает файл из списка панели');
    expect(notice()).not.toContain('док');
  });

  it('удалённый файл не читается и назван нереализованным', async () => {
    render(<App />);
    click('Курсор на удалённый left');
    openWin();
    await flush();

    expect(mocks.readPreviewBytes).not.toHaveBeenCalled();
    expect(notice()).toContain('удалённый файл');
    expect(notice()).toContain('не реализован');
  });

  it('каталог показан занятым местом, а не пустотой', async () => {
    mocks.directoryFootprint.mockResolvedValue({
      path: '/tmp/left/docs', bytes: 4096, files: 12, dirs: 3, scanned: 15,
      incomplete: false, cancelled: false, error: null,
    });
    render(<App />);
    click('Курсор на каталог left');
    openWin();
    await waitFor(() => expect(
      document.querySelector('[data-qv-footprint]')?.textContent,
    ).toContain('занятое место'));
    expect(notice()).toContain('каталог');
    // Обход каталога — отдельная команда: байты под директорию хук чтения не просит,
    // иначе окно звало бы `read_preview` на то, что не является файлом.
    expect(mocks.readPreviewBytes).not.toHaveBeenCalled();
    expect(mocks.directoryFootprint).toHaveBeenCalledTimes(1);
  });

  it('кнопка окна закрывает окно и оставляет док включённым', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await flush();
    enable();
    await flush();
    expect(dock()).toBeTruthy();
    expect(win()).toBeTruthy();

    click('Закрыть отдельное окно быстрого просмотра');
    await flush();
    // Кнопка относится к окну: выключение дока вместо закрытия сняло бы вторую поверхность
    // и оставило окно висеть над панелями.
    expect(win()).toBeNull();
    expect(dock()).toBeTruthy();
    expect(mode()).toBe('left');
  });

  it('прежнее тело не показывается под новой строкой окна', async () => {
    // Ответ на первый файл намеренно задержан за ответом на второй: без токена в хуке
    // позднее «тело A» затёрло бы показанное «тело B», и окно показало бы чужую строку.
    let releaseA: (value: Uint8Array) => void = () => {};
    mocks.readPreviewBytes.mockImplementation((path: string) =>
      (path.endsWith('b.txt')
        ? Promise.resolve(utf8.encode('тело B'))
        : new Promise<Uint8Array>((resolve) => {
          releaseA = resolve;
        })));
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await flush();

    click('Курсор на другой файл left');
    await waitFor(() => expect(bodyText()).toBe('тело B'));

    releaseA(utf8.encode('тело A'));
    await flush();
    expect(bodyText()).toBe('тело B');
    expect(bar()).toBe('b.txt — текст UTF-8');
  });

  it('меню открывает и закрывает окно, галочка отражает состояние', async () => {
    render(<App />);
    click('Курсор на файл left');
    expect(menuWindow()).toBe('off');

    click('view.quickWindow');
    await flush();
    expect(win()).toBeTruthy();
    expect(menuWindow()).toBe('on');

    click('view.quickWindow');
    await flush();
    expect(win()).toBeNull();
    expect(menuWindow()).toBe('off');
  });

  it('журнал называет отдельное окно, а не включение дока', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await flush();

    const rows = [...document.querySelectorAll('[data-log]')].map((node) => node.textContent);
    expect(rows.some((row) => row?.includes('отдельное окно быстрого просмотра открыто: a.txt'))).toBe(true);
    expect(rows.some((row) => row?.includes('быстрый просмотр включён'))).toBe(false);

    openWin();
    await flush();
    const closed = [...document.querySelectorAll('[data-log]')].map((node) => node.textContent);
    expect(closed.some((row) => row === 'отдельное окно быстрого просмотра закрыто')).toBe(true);
  });

  it('Esc в окне закрывает окно, Tab только возвращает фокус панели', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await flush();
    const shell = win() as HTMLElement;
    shell.focus();

    fireEvent.keyDown(shell, { key: 'Tab' });
    expect(win()).toBeTruthy();
    expect(document.activeElement).toBe(listFocus('left'));

    (win() as HTMLElement).focus();
    fireEvent.keyDown(win() as HTMLElement, { key: 'Escape' });
    await flush();
    expect(win()).toBeNull();
    expect(document.activeElement).toBe(listFocus('left'));
  });

});

// Строка 3.7 (заказ 07.12): «Закрыть активную панель» и «Закрыть» с напечатанной
// `Alt+F4`. У обеих команд нет клавиатурного входа, поэтому observed — те же вызовы
// `onAction`, что рисует настоящий `MenuSurface`, а состояние видно по панелям и журналу.
describe('закрытие активной панели и окна (строка 3.7)', () => {
  const panelState = (side: 'left' | 'right') => {
    const node = document.querySelector(`[data-panel="${side}"]`);
    return { active: node?.getAttribute('data-active'), hidden: node?.getAttribute('data-hidden') };
  };
  const logLines = () =>
    Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
      level: node.getAttribute('data-log'),
      text: node.textContent,
    }));
  const lastLog = () => logLines()[logLines().length - 1];
  const menu = (action: string) => fireEvent.click(screen.getByRole('button', { name: action }));
  const leftPanel = () => document.querySelector('[data-panel="left"]')!;

  it('команда закрывает панель под курсором и передаёт активность живой', () => {
    render(<App />);
    expect(panelState('left')).toEqual({ active: 'true', hidden: 'false' });
    expect(panelState('right')).toEqual({ active: 'false', hidden: 'false' });

    menu('view.closeActivePanel');

    expect(panelState('left')).toEqual({ active: 'false', hidden: 'true' });
    expect(panelState('right')).toEqual({ active: 'true', hidden: 'false' });
    expect(lastLog()).toEqual({ level: 'info', text: 'Левая панель закрыта — видна правая' });
  });

  it('после `Tab` закрывается правая панель, а не левая', async () => {
    render(<App />);
    fireEvent.keyDown(leftPanel(), { key: 'Tab' });
    await waitFor(() => expect(panelState('right').active).toBe('true'));

    menu('view.closeActivePanel');

    expect(panelState('right')).toEqual({ active: 'false', hidden: 'true' });
    expect(panelState('left')).toEqual({ active: 'true', hidden: 'false' });
    expect(lastLog()).toEqual({ level: 'info', text: 'Правая панель закрыта — видна левая' });
  });

  // Разница двух команд на один и тот же однопанельный вид: «Одна панель» скрывает
  // соседнюю, «Закрыть активную панель» — ту, где курсор.
  it('«Одна панель» скрывает соседнюю, а закрытие — свою', () => {
    render(<App />);
    menu('view.single');
    expect(panelState('left')).toEqual({ active: 'true', hidden: 'false' });
    expect(panelState('right')).toEqual({ active: 'false', hidden: 'true' });
  });

  it('вторая команда единственную панель не закрывает и называет причину', () => {
    render(<App />);
    menu('view.closeActivePanel');
    menu('view.closeActivePanel');

    expect(panelState('right')).toEqual({ active: 'true', hidden: 'false' });
    expect(lastLog()).toEqual({
      level: 'warning',
      text: 'Активная панель единственная — закрытие снято, включите «Две панели»',
    });
  });

  it('«Две панели» возвращают закрытую, и команда снова закрывает панель под курсором', () => {
    render(<App />);
    menu('view.closeActivePanel');
    menu('view.equal');
    expect(panelState('left')).toEqual({ active: 'false', hidden: 'false' });
    expect(panelState('right')).toEqual({ active: 'true', hidden: 'false' });

    menu('view.closeActivePanel');
    expect(panelState('right')).toEqual({ active: 'false', hidden: 'true' });
    expect(panelState('left')).toEqual({ active: 'true', hidden: 'false' });
  });

  // TC 3.12, #333 (б): ориентация (этап 133) хранилась, а число панелей и
  // сторона под курсором нет. Запись одна на три значения, поэтому закрытие
  // активной панели обязано принести в следующий запуск и вид, и курсор.
  it('закрытая панель и сторона под курсором переживают перезапуск', () => {
    saveLayout({ orientation: 'side-by-side', mode: 'single', active: 'right' });
    render(<App />);

    expect(panelState('left')).toEqual({ active: 'false', hidden: 'true' });
    expect(panelState('right')).toEqual({ active: 'true', hidden: 'false' });
    expect(document.querySelector('[data-layout-summary]')?.textContent).toContain('1 панель');
  });

  it('сторона под курсором в стопке тоже переживает перезапуск', () => {
    saveLayout({ orientation: 'stacked', mode: 'two', active: 'right' });
    render(<App />);

    expect(document.querySelector('main')?.getAttribute('data-orientation')).toBe('stacked');
    expect(panelState('right').active).toBe('true');
    expect(panelState('left').active).toBe('false');
  });

  it('команда пишет и число панелей, и сторону одной записью', () => {
    render(<App />);
    menu('view.closeActivePanel');

    expect(loadLayout()).toEqual({ orientation: 'side-by-side', mode: 'single', active: 'right' });
  });

  it('штатный запуск не находит записи и берёт две панели рядом с курсором на левой', () => {
    render(<App />);

    expect(loadLayout()).toEqual(DEFAULT_LAYOUT);
    expect(panelState('left')).toEqual({ active: 'true', hidden: 'false' });
    expect(panelState('right')).toEqual({ active: 'false', hidden: 'false' });
  });

  it('в демо-режиме выход назван отказом и окно не закрывается', () => {
    render(<App />);
    menu('file.quit');
    expect(mocks.closeAppWindow).not.toHaveBeenCalled();
    expect(lastLog()).toEqual({
      level: 'warning',
      text: 'Закрытие окна доступно только в собранном приложении: в демо-режиме вкладку закрывает браузер',
    });
  });

  // Поднятый `isTauri` включает и эффект внешних перетаскиваний: его строка журнала
  // появляется асинхронно, поэтому выход ищется по содержимому, а не по позиции.
  it('в собранном приложении команда уходит оболочке окна', async () => {
    mocks.isTauri.mockReturnValue(true);
    render(<App />);
    menu('file.quit');

    await waitFor(() => expect(mocks.closeAppWindow).toHaveBeenCalledTimes(1));
    expect(logLines()).toEqual(
      expect.arrayContaining([{ level: 'success', text: 'Выход: каталоги и вкладки панелей сохранены' }]),
    );
  });

  it('отказ оболочки попадает в журнал ошибкой, а не молчит', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.closeAppWindow.mockRejectedValue(new Error('оболочка не приняла команду'));
    render(<App />);
    menu('file.quit');

    await waitFor(() =>
      expect(logLines()).toEqual(
        expect.arrayContaining([{ level: 'error', text: 'Выход: оболочка не приняла команду' }]),
      ),
    );
  });

  // TC 3.12, #333 (а): выход при активной задаче. Диалог — настоящий, потому что
  // проверять пришлось бы текст мока, а не то, что видит пользователь.
  const liveJob = (over: Record<string, unknown> = {}) => ({
    id: 'job-2', revision: 1, status: 'queued', label: 'Скопировать',
    title: 'Скопировать: a.txt → /tmp/dst', step: 0, total: 0, errors: [], warnings: [],
    output: [], succeeded: 0, failed: 0, activeMs: 0, pausedMs: 0, bytesDone: null,
    bytesTotal: null, createdAt: 1, startedAt: null, finishedAt: null, finishing: false, ...over,
  });
  const quitDialog = async () =>
    waitFor(() => screen.getByRole('dialog', { name: 'Выход при активных задачах' }));

  it('живая задача превращает выход в подтверждение с числами', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.jobs.mockReturnValue([liveJob(), liveJob({ id: 'job-3', status: 'running', step: 2, total: 5 })]);
    render(<App />);
    menu('file.quit');

    const dialog = await quitDialog();
    expect(dialog.textContent).toContain('Выход остановит 2 задачи');
    expect(dialog.textContent).toContain('«Скопировать: a.txt → /tmp/dst» — в очереди');
    expect(dialog.textContent).toContain('шаг 2 из 5');
    expect(mocks.closeAppWindow).not.toHaveBeenCalled();
    expect(mocks.destroyAppWindow).not.toHaveBeenCalled();
  });

  it('подтверждение останавливает задачи и уничтожает окно', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.jobs.mockReturnValue([liveJob({ id: 'job-2' }), liveJob({ id: 'job-3', status: 'paused' })]);
    render(<App />);
    menu('file.quit');
    await quitDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть и остановить' }));

    await waitFor(() => expect(mocks.destroyAppWindow).toHaveBeenCalledTimes(1));
    expect(mocks.cancel).toHaveBeenCalledWith('job-2');
    expect(mocks.cancel).toHaveBeenCalledWith('job-3');
    // После `destroy()` JS-контекст умирает, поэтому команда отмены, ушедшая следом,
    // до Rust уже не дошла бы: порядок вызовов проверяется прямо.
    expect(mocks.seq).toEqual(['cancel:job-2', 'cancel:job-3', 'destroy']);
    expect(mocks.closeAppWindow).not.toHaveBeenCalled();
    expect(logLines()).toEqual(
      expect.arrayContaining([{ level: 'success', text: 'Выход: задачи остановлены, окно закрыто' }]),
    );
    expect(screen.queryByRole('dialog', { name: 'Выход при активных задачах' })).toBeNull();
  });

  it('отказ в подтверждении оставляет окно и задачи в покое', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.jobs.mockReturnValue([liveJob()]);
    render(<App />);
    menu('file.quit');
    await quitDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Выход при активных задачах' })).toBeNull());
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.destroyAppWindow).not.toHaveBeenCalled();
    expect(mocks.closeAppWindow).not.toHaveBeenCalled();
  });

  it('завершённые задачи не запрашивают подтверждения', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.jobs.mockReturnValue([
      liveJob({ status: 'done' }), liveJob({ id: 'job-3', status: 'failed' }),
      liveJob({ id: 'job-4', status: 'cancelled' }),
    ]);
    render(<App />);
    menu('file.quit');

    await waitFor(() => expect(mocks.closeAppWindow).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'Выход при активных задачах' })).toBeNull();
  });

  it('крестик окна проходит через тот же страж, что и пункт меню', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.jobs.mockReturnValue([liveJob()]);
    render(<App />);

    await waitFor(() => expect(mocks.onAppCloseRequested).toHaveBeenCalledTimes(1));
    const intercept = mocks.onAppCloseRequested.mock.calls[0][0] as () => boolean;
    expect(intercept()).toBe(true);
    expect((await quitDialog()).textContent).toContain('Выход остановит 1 задачу');
    expect(mocks.destroyAppWindow).not.toHaveBeenCalled();
  });

  it('без живой задачи слушатель не снимает закрытие', async () => {
    mocks.isTauri.mockReturnValue(true);
    render(<App />);

    await waitFor(() => expect(mocks.onAppCloseRequested).toHaveBeenCalledTimes(1));
    const intercept = mocks.onAppCloseRequested.mock.calls[0][0] as () => boolean;
    expect(intercept()).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'Выход при активных задачах' })).toBeNull();
  });

  // Слушатель регистрируется один раз при монтаже, поэтому страж обязан читать свежее
  // состояние через ref: иначе задача, начатая после открытия окна, вышла бы без вопроса.
  it('задача, появившаяся после монтирования, тоже спрашивает подтверждение', async () => {
    mocks.isTauri.mockReturnValue(true);
    const { rerender } = render(<App />);

    await waitFor(() => expect(mocks.onAppCloseRequested).toHaveBeenCalledTimes(1));
    const intercept = mocks.onAppCloseRequested.mock.calls[0][0] as () => boolean;
    expect(intercept()).toBe(false);

    mocks.jobs.mockReturnValue([liveJob()]);
    rerender(<App />);

    expect(intercept()).toBe(true);
    expect((await quitDialog()).textContent).toContain('Выход остановит 1 задачу');
    expect(mocks.destroyAppWindow).not.toHaveBeenCalled();
  });

  it('в демо-режиме слушатель не регистрируется', async () => {
    render(<App />);

    expect(mocks.onAppCloseRequested).not.toHaveBeenCalled();
    menu('file.quit');
    expect(mocks.closeAppWindow).not.toHaveBeenCalled();
  });

  it('отказ слушателя назван в журнале: закрытие идёт мимо стража', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.onAppCloseRequested.mockRejectedValue(new Error('оболочка не даёт слушателя'));
    render(<App />);

    await waitFor(() =>
      expect(logLines()).toEqual(
        expect.arrayContaining([{
          level: 'warning',
          text: 'Выход: закрытие окна не перехвачено — оболочка не даёт слушателя',
        }]),
      ),
    );
  });
});

describe('настройка знака закреплённой вкладки доходит до панелей (TC 2.7, #332 (а))', () => {
  const markInPanels = () =>
    ['left', 'right'].map((side) =>
      document.querySelector(`[data-panel="${side}"]`)?.getAttribute('data-show-tab-lock-mark'),
    );

  it('штатно включена: обе панели получают знак', () => {
    render(<App />);
    expect(markInPanels()).toEqual(['on', 'on']);
  });

  it('снятая в хранилище уходит обеим панелям при запуске', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ showTabLockMark: false }));
    render(<App />);
    expect(markInPanels()).toEqual(['off', 'off']);
  });
});

describe('настройка возврата вкладки при смене доходит до панелей (TC 2.7, #332 (в) шаг 3)', () => {
  const returnInPanels = () =>
    ['left', 'right'].map((side) =>
      document.querySelector(`[data-panel="${side}"]`)?.getAttribute('data-tab-lock-return'),
    );

  it('штатно включена: обе панели получают автоматический возврат', () => {
    render(<App />);
    expect(returnInPanels()).toEqual(['auto', 'auto']);
  });

  it('справка называет Ctrl+\\ для ручного возврата вкладки', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'help.keys.navigation' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));
    // Рядом с закреплением: пользователь ищет способ вернуться именно там, где уже
    // читает про мягкий замок, а без строки справки клавиша остаётся находкой из
    // журнала или подсказки кнопки.
    expect(within(dialog).getByText('Ctrl+\\').parentElement?.textContent)
      .toContain('Вернуть активную вкладку на закреплённый каталог');
    expect(within(dialog).getByText('Ctrl+Shift+L').parentElement?.textContent)
      .toContain('Закрепить вкладку');
  });

  it('снятая в хранилище уходит обеим панелям как ручной возврат', () => {
    // Одна величина на обе панели: у донора опция стоит в общем окне настроек
    // вкладок, а не в настройках левой или правой стороны.
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ tabLockReturnOnSwitch: false }));
    render(<App />);
    expect(returnInPanels()).toEqual(['manual', 'manual']);
  });
});

/// Собственная ширина дока быстрого просмотра (TC 3.2, #331 (г)). Геометрию считает
/// чистый слой (`quickView.test.ts`, `layout.test.ts`), ручку — док
/// (`QuickViewPane.test.tsx`); здесь проверяется то, что принадлежит приложению: перетаскивание
/// меняет сетку окна, но не хранилище, а число в хранилище появляется только по команде
/// «Сохранить ширину дока» (донорская `Configuration/Save position`) и читается на старте.
describe('собственная ширина дока (TC 3.2, #331 (г), приложение)', () => {
  const main = () => document.querySelector('main') as HTMLElement;
  const dock = () => document.querySelector('[data-quick-view-dock]') as HTMLElement;
  const panel = (side: 'left' | 'right') =>
    document.querySelector(`[data-file-panel="${side}"]`) as HTMLElement;
  const handle = () => document.querySelector('[data-qv-resize]') as HTMLElement;
  const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
  const menu = (anchor: string) => document.querySelector(`[${anchor}]`)?.getAttribute(anchor);
  // Инлайн-стиль, а не класс: Tailwind собирает дорожки из литералов исходника, поэтому
  // число из настроек уходит в `style` — и проверка обязана читать его оттуда же.
  const cols = () => (main().style.gridTemplateColumns ?? '').replace(/\s+/g, ' ');
  const rows = () => (main().style.gridTemplateRows ?? '').replace(/\s+/g, ' ');
  const logs = () => Array.from(document.querySelectorAll('[data-log]')).map((n) => n.textContent ?? '');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const enable = () => fireEvent.keyDown(window, { key: 'q', ctrlKey: true });
  const seed = (px: number) =>
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, quickViewWidth: px }));
  const drag = (from: number, to: number, axis: 'x' | 'y' = 'x') => {
    const at = (v: number) => ({
      clientX: axis === 'x' ? v : 300,
      clientY: axis === 'y' ? v : 240,
    });
    fireEvent.mouseDown(handle(), at(from));
    fireEvent.mouseMove(window, at(to));
    fireEvent.mouseUp(window);
  };

  it('док без сохранённой ширины не получает своей сетки', () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    expect(dock().getAttribute('data-qv-width')).toBe('panel');
    expect(cols()).toBe('');
    expect(menu('data-menu-quick-view-width')).toBe('panel');
    expect(menu('data-menu-quick-view-saved')).toBe('none');
  });

  it('перетаскивание меняет сетку дока, но не закрепляет её', () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    // Растр дока в jsdom нулевой, поэтому базой первого движения становится
    // `QUICK_VIEW_FIRST_DRAG_PX` (360), а курсор сместил левую грань на 80 px.
    drag(500, 420);
    expect(dock().getAttribute('data-qv-width')).toBe('440');
    expect(cols()).toBe('minmax(0px, 1fr) 46px 440px');
    expect(menu('data-menu-quick-view-width')).toBe('440');
    expect(menu('data-menu-quick-view-saved')).toBe('none');
    expect(stored().quickViewWidth ?? null).toBeNull();
    expect(logs().some((line) => line.includes('ширина дока'))).toBe(false);
  });

  it('команда сохранения кладёт число в хранилище и в журнал', () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    drag(500, 420);
    click('view.saveQuickViewWidth');
    expect(stored().quickViewWidth).toBe(440);
    expect(menu('data-menu-quick-view-saved')).toBe('440');
    expect(logs().some((line) => line.includes('ширина дока сохранена — 440 px'))).toBe(true);
  });

  it('сохранённая ширина читается на старте, без перетаскивания', () => {
    seed(437);
    render(<App />);
    click('Курсор на файл left');
    enable();
    expect(dock().getAttribute('data-qv-width')).toBe('437');
    expect(cols()).toBe('minmax(0px, 1fr) 46px 437px');
    expect(menu('data-menu-quick-view-width')).toBe('437');
    expect(menu('data-menu-quick-view-saved')).toBe('437');
  });

  it('старт с сохранённой шириной не переписывает хранилище', () => {
    seed(437);
    render(<App />);
    expect(localStorage.getItem(SETTINGS_KEY)).toContain('"quickViewWidth":437');
  });

  it('сброс снимает и стиль, и запись', () => {
    seed(437);
    render(<App />);
    click('Курсор на файл left');
    enable();
    click('view.resetQuickViewWidth');
    expect(dock().getAttribute('data-qv-width')).toBe('panel');
    expect(cols()).toBe('');
    expect(stored().quickViewWidth).toBeNull();
    expect(menu('data-menu-quick-view-saved')).toBe('none');
    expect(logs().some((line) => line.includes('ширина дока снята'))).toBe(true);
  });

  it('в стопке то же число держит высоту дока', () => {
    seed(437);
    render(<App />);
    click('Курсор на файл left');
    enable();
    click('view.stacked');
    expect(rows()).toBe('minmax(0px, 1fr) 34px 437px');
    expect(cols()).toBe('');
    // Грань в стопке горизонтальная: иначе ручка тянула бы не по той оси.
    expect(handle().getAttribute('data-qv-resize')).toBe('top');
  });

  it('источник справа: док прижат к левому краю, число — первой дорожкой', async () => {
    render(<App />);
    // Активная панель — левая по штатному состоянию, а источник дока берётся из неё,
    // поэтому «курсор на правой» без перехода фокуса дал бы левую сторону.
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await waitFor(() => expect(panel('right').getAttribute('data-active')).toBe('true'));
    click('Курсор на файл right');
    enable();
    expect(handle().getAttribute('data-qv-resize')).toBe('right');
    drag(300, 380);
    expect(cols()).toBe('440px 46px minmax(0px, 1fr)');
  });

  it('одно-панельная раскладка сохраняет ширину дока', () => {
    seed(437);
    render(<App />);
    click('Курсор на файл left');
    enable();
    click('view.single');
    // Донор держит ширину дока независимой от размеров панелей, поэтому свод панелей не
    // снимает и не переопределяет сохранённое число.
    expect(cols()).toBe('minmax(0px, 1fr) 46px 437px');
    expect(dock().getAttribute('data-qv-width')).toBe('437');
  });

  it('выход из режима оставляет сохранённое число', () => {
    seed(437);
    render(<App />);
    click('Курсор на файл left');
    enable();
    click('view.quickView');
    expect(document.querySelector('[data-quick-view-dock]')).toBeNull();
    expect(stored().quickViewWidth).toBe(437);
  });

  it('дальнее движение упирается в границу слоя, а не в курсор', () => {
    seed(500);
    render(<App />);
    click('Курсор на файл left');
    enable();
    drag(1000, 0);
    expect(dock().getAttribute('data-qv-width')).toBe('1200');
    expect(cols()).toBe('minmax(0px, 1fr) 46px 1200px');
  });
});

/// Положение и размер окна (TC 3.2, #331 (г) шаг 2). Подпись монитора, годность прямоугольника
/// и разбор карты считает чистый слой (`windowState.test.ts`), порядок системных вызовов —
/// мост (`files.test.ts`); здесь проверяется то, что принадлежит приложению: команда пишет
/// запись под живую подпись, старт восстанавливает окно ровно один раз и только по своей
/// записи, а отказ оболочки назван в журнале, а не проглочен.
describe('положение и размер окна (TC 3.2, #331 (г) шаг 2, приложение)', () => {
  const main: MonitorRect = { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 };
  const second: MonitorRect = { x: 1920, y: 0, width: 2560, height: 1440, scaleFactor: 1 };
  const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
  const logs = () => Array.from(document.querySelectorAll('[data-log]')).map((n) => n.textContent ?? '');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const menu = () =>
    document.querySelector('[data-menu-window-geometries]')?.getAttribute('data-menu-window-geometries');
  const frame = (geometry: Partial<WindowGeometry>, monitor: MonitorRect = main) => ({
    geometry: { x: 120, y: 80, width: 1280, height: 800, maximized: false, ...geometry },
    monitor,
  });
  const seed = (map: Record<string, WindowGeometry>) =>
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, windowGeometries: map }));
  const live = (monitor: MonitorRect = main, geometry: Partial<WindowGeometry> = {}) => {
    mocks.isTauri.mockReturnValue(true);
    mocks.captureWindowFrame.mockResolvedValue(frame(geometry, monitor));
  };

  it('команда пишет запись под подпись живого монитора', async () => {
    live();
    render(<App />);
    click('view.saveWindowGeometry');
    await waitFor(() =>
      expect(stored().windowGeometries[monitorKey(main)]).toEqual({ x: 120, y: 80, width: 1280, height: 800, maximized: false }),
    );
    expect(logs().some((line) => line.includes('положение окна сохранено — 1280×800 в 120,80'))).toBe(true);
    expect(menu()).toBe('1');
  });

  it('без живого окна команда отказывает и не трогает хранилище', async () => {
    render(<App />);
    click('view.saveWindowGeometry');
    await waitFor(() => expect(logs().some((line) => line.includes('положение окна не сохранено'))).toBe(true));
    expect(stored().windowGeometries ?? {}).toEqual({});
    expect(mocks.applyWindowFrame).not.toHaveBeenCalled();
  });

  it('живой прямоугольник сохраняется подогнанным под экран', async () => {
    live(main, { x: 1880, y: 40, width: 4000, height: 3000, maximized: true });
    render(<App />);
    click('view.saveWindowGeometry');
    await waitFor(() =>
      expect(stored().windowGeometries[monitorKey(main)]).toEqual({ x: 1840, y: 40, width: 1920, height: 1080, maximized: true }),
    );
    expect(logs().some((line) => line.includes('(развёрнуто)'))).toBe(true);
  });

  it('экран меньше минимального окна даёт отказ без записи', async () => {
    live({ x: 0, y: 0, width: 800, height: 600, scaleFactor: 1 });
    render(<App />);
    click('view.saveWindowGeometry');
    await waitFor(() => expect(logs().some((line) => line.includes('экран меньше минимального размера окна'))).toBe(true));
    expect(stored().windowGeometries ?? {}).toEqual({});
  });

  it('старт с записью этого экрана восстанавливает кадр', async () => {
    live();
    seed({ [monitorKey(main)]: { x: 300, y: 200, width: 1024, height: 768, maximized: false } });
    render(<App />);
    await waitFor(() =>
      expect(mocks.applyWindowFrame).toHaveBeenCalledWith({ x: 300, y: 200, width: 1024, height: 768, maximized: false }),
    );
    expect(logs().some((line) => line.includes('положение окна восстановлено — 1024×768 в 300,200'))).toBe(true);
  });

  it('старт без записей окно не трогает и молчит', () => {
    live();
    render(<App />);
    expect(mocks.captureWindowFrame).not.toHaveBeenCalled();
    expect(mocks.applyWindowFrame).not.toHaveBeenCalled();
    expect(logs().some((line) => line.includes('положение окна'))).toBe(false);
    expect(menu()).toBe('0');
  });

  it('запись другого монитора окно не перетягивает', async () => {
    live();
    seed({ [monitorKey(second)]: { x: 2100, y: 100, width: 1280, height: 800, maximized: false } });
    render(<App />);
    await waitFor(() => expect(logs().some((line) => line.includes('нет записи для этого монитора'))).toBe(true));
    expect(mocks.applyWindowFrame).not.toHaveBeenCalled();
  });

  it('запись вне живого экрана остаётся на положении оболочки', async () => {
    live();
    seed({ [monitorKey(main)]: { x: 0, y: 5000, width: 1280, height: 800, maximized: false } });
    render(<App />);
    await waitFor(() => expect(logs().some((line) => line.includes('не помещается на экран'))).toBe(true));
    expect(mocks.applyWindowFrame).not.toHaveBeenCalled();
  });

  it('отказ оболочки при восстановлении назван причиной', async () => {
    live();
    seed({ [monitorKey(main)]: { x: 300, y: 200, width: 1024, height: 768, maximized: false } });
    mocks.applyWindowFrame.mockRejectedValue(new Error('нет разрешения'));
    render(<App />);
    await waitFor(() =>
      expect(logs().some((line) => line.includes('положение окна не восстановлено: нет разрешения'))).toBe(true),
    );
  });

  it('сохранение после старта не восстанавливает окно второй раз', async () => {
    live();
    seed({ [monitorKey(main)]: { x: 300, y: 200, width: 1024, height: 768, maximized: false } });
    render(<App />);
    await waitFor(() => expect(mocks.applyWindowFrame).toHaveBeenCalledTimes(1));
    click('view.saveWindowGeometry');
    await waitFor(() =>
      expect(stored().windowGeometries[monitorKey(main)]).toEqual({ x: 120, y: 80, width: 1280, height: 800, maximized: false }),
    );
    expect(mocks.applyWindowFrame).toHaveBeenCalledTimes(1);
  });

  it('сохранение под живой подписью не стирает запись другого экрана', async () => {
    seed({ [monitorKey(second)]: { x: 2100, y: 100, width: 1280, height: 800, maximized: false } });
    live();
    render(<App />);
    click('view.saveWindowGeometry');
    await waitFor(() => expect(Object.keys(stored().windowGeometries).length).toBe(2));
    expect(stored().windowGeometries[monitorKey(second)]).toEqual({ x: 2100, y: 100, width: 1280, height: 800, maximized: false });
    expect(menu()).toBe('2');
  });

  it('первое сохранение на пустом профиле не восстанавливает окно', async () => {
    live();
    render(<App />);
    expect(mocks.captureWindowFrame).not.toHaveBeenCalled();
    click('view.saveWindowGeometry');
    await waitFor(() => expect(Object.keys(stored().windowGeometries).length).toBe(1));
    expect(mocks.applyWindowFrame).not.toHaveBeenCalled();
    const lines = logs().filter((line) => line.includes('положение окна'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('сохранено — 1280×800 в 120,80');
  });

  it('«Забыть» снимает все записи и называет их число', async () => {
    live();
    seed({
      [monitorKey(main)]: { x: 300, y: 200, width: 1024, height: 768, maximized: false },
      [monitorKey(second)]: { x: 2100, y: 100, width: 1280, height: 800, maximized: false },
    });
    render(<App />);
    expect(menu()).toBe('2');
    click('view.forgetWindowGeometries');
    await waitFor(() => expect(stored().windowGeometries).toEqual({}));
    expect(logs().some((line) => line.includes('положения окон забыты — снято записей: 2'))).toBe(true);
    expect(menu()).toBe('0');
  });
});
/// Клавиши Lister в поверхностях приложения (TC 3.2, #331 (б), Этап 194). Зум и страницу
/// док и окно держат при себе, шаг курсора и перечитку исполняют панель и собственное
/// чтение тела, — здесь проверяются переход клавиши в команду панели и независимость двух
/// поверхностей: команда обязана идти панели-источнику, а не той, что стала активной.
describe('клавиши Lister в доке и окне (TC 3.2, #331 (б), приложение)', () => {
  const utf8 = new TextEncoder();
  const dock = () => document.querySelector('[data-quick-view-dock]') as HTMLElement;
  const win = () => document.querySelector('[data-quick-view-window]') as HTMLElement;
  const panel = (side: 'left' | 'right') => document.querySelector(`[data-file-panel="${side}"]`) as HTMLElement;
  const listFocus = (side: 'left' | 'right') =>
    document.querySelector(`[data-file-panel="${side}"] [data-panel-focus]`);
  const mode = () => document.querySelector('main')?.getAttribute('data-quick-view');
  /// Команда одна на обе панели: мок пишет атрибут из общего объекта `panelCommand`, поэтому
  /// сторона читается из значения, а не сравнением двух узлов (замер 08.12, Этап 191).
  const command = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
  /// Тела обеих поверхностей: док рисуется раньше окна, поэтому порядок в DOM фиксирован.
  const bodies = () => [...document.querySelectorAll('[data-qv-text]')].map((node) => node.textContent);
  const reads = () => mocks.readPreviewBytes.mock.calls.length;
  const enable = () => fireEvent.keyDown(window, { key: 'q', ctrlKey: true });
  const openWin = () => fireEvent.keyDown(window, { key: 'q', ctrlKey: true, shiftKey: true });
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      utf8.encode(path.endsWith('b.txt') ? 'тело B' : 'тело A'));
  });

  it('n и p из дока шагают курсором панели-источника', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodies()).toEqual(['тело A']));
    expect(command()).toBe('left:refresh:0');

    fireEvent.keyDown(dock(), { key: 'n' });
    await waitFor(() => expect(command()).toBe('left:file-next:1'));
    fireEvent.keyDown(dock(), { key: 'p' });
    await waitFor(() => expect(command()).toBe('left:file-prev:2'));
    // Шаг — команда списку, а не новое чтение: тело остаётся на показанном объекте, пока
    // панель не отдаст другой курсор.
    expect(reads()).toBe(1);
  });

  it('F2 в доке перечитывает тот же файл и не двигает курсор', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodies()).toEqual(['тело A']));
    expect(reads()).toBe(1);

    fireEvent.keyDown(dock(), { key: 'F2' });
    await waitFor(() => expect(reads()).toBe(2));
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/left/a.txt');
    expect(bodies()).toEqual(['тело A']);
    // Перечитка — не шаг по списку и не переименование: команда панели не уходила, и
    // глобальная `F2` списка не должна была открыть диалог.
    expect(command()).toBe('left:refresh:0');
    expect(screen.queryByRole('dialog')).toBeNull();
    // Фокус остаётся у дока: перечитка не имеет права выбрасывать его в список — после
    // `F2` пользователь продолжает листать тело, а не панель.
    expect(document.activeElement).not.toBe(listFocus('left'));
  });

  it('зум и кодировка остаются внутри дока: панель не получает команд', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodies()).toEqual(['тело A']));
    const before = command();

    fireEvent.keyDown(dock(), { key: '+' });
    fireEvent.keyDown(dock(), { key: '3' });
    await flush();
    expect(document.querySelector('[data-qv-zoom]')?.textContent).toBe('масштаб 150 %');
    expect(document.querySelector('[data-qv-mode]')?.textContent).toBe('кодировка KOI8-R');
    expect(command()).toBe(before);
  });

  it('окно шагает своей панелью, а перечитывается независимо от дока', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await waitFor(() => expect(bodies()).toEqual(['тело A']));

    // Активная панель уходит вправо: окно обязано остаться на левой, чью строку показывает.
    fireEvent.keyDown(panel('left'), { key: 'Tab' });
    await waitFor(() => expect(panel('right').getAttribute('data-active')).toBe('true'));
    fireEvent.keyDown(win(), { key: 'n' });
    // Без явной стороны команда ушла бы активной правой панели — тот же токен, другой префикс.
    await waitFor(() => expect(command()).toBe('left:file-next:1'));

    // Док включается уже за правой панелью: поверхности читают разные строки одновременно.
    click('Курсор на другой файл right');
    enable();
    await waitFor(() => expect(bodies()).toEqual(['тело B', 'тело A']));
    expect(win()?.getAttribute('data-quick-view-window')).toBe('left');

    fireEvent.keyDown(win(), { key: 'F2' });
    await waitFor(() => expect(reads()).toBe(3));
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/left/a.txt');
    expect(bodies()).toEqual(['тело B', 'тело A']);
    // Перечитка окна не тронула его шаг и не двигала курсор: счётчик команд тот же.
    expect(command()).toBe('left:file-next:1');
    // `F2` только перечитывает: возврат фокуса панели-источнику относится к деактивации, а не
    // к перечитке, иначе окно выбрасывало бы пользователя в список (замер серии 194, a17).
    expect(document.activeElement).not.toBe(listFocus('left'));
    // Перечитка дока относится к его собственному файлу: обработчики поверхностей не
    // взаимозаменяемы — иначе `F2` одной поверхности перечитывала бы тело другой.
    fireEvent.keyDown(dock(), { key: 'F2' });
    await waitFor(() => expect(reads()).toBe(4));
    expect(mocks.readPreviewBytes).toHaveBeenLastCalledWith('/tmp/right/b.txt');
    // Обратный шаг окна идёт той же левой панели, что и прямой: без явной стороны он ушёл бы
    // активной правой (замер серии 194, a03).
    fireEvent.keyDown(win(), { key: 'p' });
    await waitFor(() => expect(command()).toBe('left:file-prev:2'));
  });

  it('Esc в окне закрывает окно и оставляет док', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await waitFor(() => expect(bodies()).toEqual(['тело A']));
    enable();
    await waitFor(() => expect(bodies()).toEqual(['тело A', 'тело A']));

    fireEvent.keyDown(win(), { key: 'Escape' });
    await flush();
    expect(document.querySelector('[data-quick-view-window]')).toBeNull();
    // У донора окно Lister закрывается своим Esc, а соседний режим дока при этом живёт
    // отдельно: выключение окна не имело права снять док.
    expect(dock()).toBeTruthy();
    expect(mode()).toBe('left');
    expect(document.activeElement).toBe(listFocus('left'));
  });
});

/// Поиск в поверхностях приложения (TC 3.2, #331 (б), Этап 195). Компонент доказывает свою
/// строку и подсветку; здесь проверяется только владение клавишей: на тексте её берёт
/// поверхность, а на отказе она обязана дойти до прежнего владельца — поиска панели (`Ctrl+F`)
/// и создания каталога (`F7`).
describe('поиск в доке и окне (TC 3.2, #331 (б), приложение)', () => {
  const utf8 = new TextEncoder();
  const BINARY = new Uint8Array([0, 1, 0, 2, 0, 3, 0, 4]);
  const dock = () => document.querySelector('[data-quick-view-dock]') as HTMLElement;
  const win = () => document.querySelector('[data-quick-view-window]') as HTMLElement;
  const mode = () => document.querySelector('main')?.getAttribute('data-quick-view');
  const bodies = () => [...document.querySelectorAll('[data-qv-text]')].map((node) => node.textContent);
  const bar = () => document.querySelector('[data-qv-search-bar]');
  const winBar = () => document.querySelector('[data-qw-search-bar]');
  const field = () => document.querySelector('[data-qv-field]');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const enable = () => fireEvent.keyDown(window, { key: 'q', ctrlKey: true });
  const openWin = () => fireEvent.keyDown(window, { key: 'q', ctrlKey: true, shiftKey: true });
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  // Глобальный мок отдаёт отказ просмотра (строка 506), поэтому тело обязано быть задано
  // здесь же: без него док показывает «не прочитать», и поиск на нём недоступен по замыслу.
  beforeEach(() => {
    mocks.readPreviewBytes.mockImplementation(async (path: string) =>
      utf8.encode(path.endsWith('b.txt') ? 'тело B' : 'тело A'));
  });

  it('Ctrl+F в доке на тексте открывает строку дока', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodies()).toEqual(['тело A']));

    expect(fireEvent.keyDown(dock(), { key: 'f', ctrlKey: true })).toBe(false);
    expect(bar()).toBeTruthy();
    expect(document.activeElement).toBe(field());
    // Панель-источник скрыта доком (`hidden={quickViewPaneSide === side}`), поэтому её поля
    // поиска в DOM нет: клавиша не могла бы уйти и туда, и спор о владельце решается здесь
    // только самим фактом открытой строки дока.
    expect(document.querySelector('[data-search-input="left"]')).toBeNull();
  });

  it('F7 в доке на тексте ищет, а не заводит диалог нового каталога', async () => {
    render(<App />);
    // Выделение обязательно: иначе «диалога нет» верно и при снятой защите поверхности —
    // приложение само отказалось бы создавать каталог без открытого пути.
    click('Выделить один файл слева');
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodies()).toEqual(['тело A']));

    fireEvent.keyDown(dock(), { key: 'F7' });
    expect(bar()).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Новый каталог' })).toBeNull();
  });

  it('шаг и подсветка работают на живом теле: совпадений столько, сколько в файле', async () => {
    render(<App />);
    click('Курсор на файл left');
    mocks.readPreviewBytes.mockImplementation(async () => utf8.encode('аа аа'));
    enable();
    await waitFor(() => expect(bodies()).toEqual(['аа аа']));

    fireEvent.keyDown(dock(), { key: 'f', ctrlKey: true });
    fireEvent.change(field()!, { target: { value: 'а' } });
    expect(document.querySelector('[data-qv-search-status]')?.textContent).toBe('1 из 4');
    fireEvent.keyDown(field()!, { key: 'Enter' });
    expect(document.querySelector('[data-qv-search-status]')?.textContent).toBe('2 из 4');
    expect(document.querySelector('[data-qv-hit]')?.textContent).toBe('а');
    // Поиск относится к показу, а не к панели: ни шаг курсора, ни перечитка не звались.
    expect(document.querySelector('[data-panel="left"]')?.getAttribute('data-command')).toBe('left:refresh:0');
  });

  it('на отказе клавиши остаются приложению: поиска дока нет, F7 создаёт каталог', async () => {
    render(<App />);
    // Окно создания берёт каталог из выделения активной панели, поэтому курсора мало:
    // без выделения `askCreate` отвечает «в активной панели не открыт каталог», и проверка
    // ловит собственную дыру в данных, а не отказ поверхности.
    click('Выделить один файл слева');
    click('Курсор на файл left');
    mocks.readPreviewBytes.mockImplementation(async () => BINARY);
    enable();
    await waitFor(() => expect(document.querySelector('[data-qv-notice]')?.textContent).toContain('двоичное'));

    // Возврат события ничего не доказывает: `preventDefault` ставит и приложение на своей
    // ветке `Ctrl+F`. Признак владения — слышит ли окно: панель-источник скрыта доком,
    // поэтому её поля поиска в DOM нет, и остаётся только дожившая до `window` клавиша.
    const seen: string[] = [];
    const spy = (event: KeyboardEvent) => {
      seen.push(event.ctrlKey ? `${event.key}+ctrl` : event.key);
    };
    window.addEventListener('keydown', spy);
    try {
      fireEvent.keyDown(dock(), { key: 'f', ctrlKey: true });
      fireEvent.keyDown(dock(), { key: 'F7' });
    } finally {
      window.removeEventListener('keydown', spy);
    }
    expect(seen).toEqual(['f+ctrl', 'F7']);
    expect(bar()).toBeNull();
    await screen.findByRole('dialog', { name: 'Новый каталог' });
    expect(winBar()).toBeNull();
  });

  it('окно берёт поиск себе, а док оставляет закрытым', async () => {
    render(<App />);
    click('Курсор на файл left');
    openWin();
    await waitFor(() => expect(bodies()).toEqual(['тело A']));

    fireEvent.keyDown(win(), { key: 'f', ctrlKey: true });
    expect(winBar()).toBeTruthy();
    expect(bar()).toBeNull();
    expect(document.querySelectorAll('[data-qv-field]')).toHaveLength(1);
    expect(document.activeElement).toBe(document.querySelector('[data-qw-search]'));
    // Строка дока при этом не открыта: поверхности не делят ни поле, ни подсветку.
    fireEvent.change(document.querySelector('[data-qw-search]')!, { target: { value: 'о' } });
    expect(document.querySelector('[data-qw-hit]')?.textContent).toBe('о');
    expect(document.querySelectorAll('[data-qv-hit]')).toHaveLength(0);
  });

  it('набор в поле не исполняет оконные клавиши: Ctrl+Q не выключает док', async () => {
    render(<App />);
    click('Курсор на файл left');
    enable();
    await waitFor(() => expect(bodies()).toEqual(['тело A']));
    fireEvent.keyDown(dock(), { key: 'f', ctrlKey: true });
    fireEvent.change(field()!, { target: { value: 'q' } });

    fireEvent.keyDown(field()!, { key: 'q', ctrlKey: true });
    await flush();
    expect(mode(), 'поле не выключает режим: `Ctrl+Q` внутри набора — символ, а не команда').toBe('left');
    expect(bar()).toBeTruthy();
    expect((field() as HTMLInputElement).value).toBe('q');
  });
});

// WINSCP 1.5 (донорское «Go To» → Parent/Root/Home и «Path from Other Panel»). У переходов
// два входа — пункт меню и донорская клавиша, и проверка обязана убедиться, что владелец один:
// иначе меню и клавиша разъехались бы по состоянию, как это случалось с `F4`. Отказ тоже
// наблюдаем — молчаливый возврат на том же каталоге неотличим от неработающего пункта.
describe('переходы меню «Перейти» (WINSCP 1.5)', () => {
  const command = () => document.querySelector('[data-panel="left"]')?.getAttribute('data-command');
  const commandPath = () =>
    document.querySelector('[data-panel="left"]')?.getAttribute('data-command-path');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  // Уровень входит в признак: отказ обязан быть `warning`, а не `info`, иначе журнал пишет
  // «не удалось» тем же тоном, что справочную строку (правило проекта о наблюдаемом следствии).
  const told = (fragment: string, level = 'warning') =>
    Array.from(document.querySelectorAll(`[data-log="${level}"]`)).some((line) => (line.textContent ?? '').includes(fragment));

  it('«На уровень вверх» идёт командой панели, а не отдельным входом в историю', () => {
    render(<App />);
    click('Выделить всё слева');
    click('goto.parent');
    expect(command()).toMatch(/^left:up:/);
  });

  it('«В корень» открывает корень пути активной панели', () => {
    render(<App />);
    click('Выделить всё слева');
    click('goto.root');
    expect(command()).toMatch(/^left:open:/);
    expect(commandPath()).toBe('/');
  });

  it('отказ на корне назван журналом и не тратит команду', () => {
    render(<App />);
    click('Открыть корень left');
    const before = command();
    click('goto.root');
    expect(command(), 'отказ не имеет права слать новую команду').toBe(before);
    expect(told('уже корневой каталог')).toBe(true);
  });

  it('отказ без открытого каталога назван журналом', () => {
    render(<App />);
    click('goto.root');
    expect(told('Перейти: в активной панели не открыт каталог')).toBe(true);
  });

  it('«Путь из другой панели» ставит активную панель на каталог соседа', () => {
    render(<App />);
    click('Выделить всё слева');
    click('Открыть правый приёмник');
    click('goto.other');
    expect(command()).toMatch(/^left:open:/);
    expect(commandPath()).toBe('/tmp/dst');
  });

  it('донорская Ctrl+. ведёт тот же переход, что пункт меню', () => {
    render(<App />);
    click('Выделить всё слева');
    click('Открыть правый приёмник');
    fireEvent.keyDown(window, { key: '.', code: 'Period', ctrlKey: true });
    expect(command()).toMatch(/^left:open:/);
    expect(commandPath()).toBe('/tmp/dst');
  });

  it('Ctrl+. на закрытой соседней панели называет отказ, а не пустой вход', () => {
    render(<App />);
    const before = command();
    fireEvent.keyDown(window, { key: '.', code: 'Period', ctrlKey: true });
    expect(command(), 'отказ не имеет права слать новую команду').toBe(before);
    expect(told('Перейти: в другой панели не открыт каталог')).toBe(true);
  });

  it('домашняя папка SSH-панели — вход по одному хосту', () => {
    render(<App />);
    click('Открыть удалённый каталог left');
    click('goto.home');
    expect(command()).toMatch(/^left:open:/);
    expect(commandPath()).toBe('macmini:');
  });

  it('домашняя папка локальной панели берётся у площадки', async () => {
    mocks.knownDirectory.mockResolvedValue('/home/demo');
    render(<App />);
    click('Выделить всё слева');
    click('goto.home');
    await waitFor(() => expect(command()).toMatch(/^left:open:/));
    expect(commandPath()).toBe('/home/demo');
    expect(mocks.knownDirectory).toHaveBeenCalledWith('home');
  });

  it('отказ домашней папки назван журналом', async () => {
    render(<App />);
    click('goto.home');
    await waitFor(() => expect(told('Домашняя папка: каталог не найден')).toBe(true));
    expect(commandPath(), 'отказ не обязан открывать каталог').toBe('');
  });

  it('«Закладки → Домашняя папка» ведёт тот же переход, что «Перейти»', () => {
    render(<App />);
    click('Открыть удалённый каталог left');
    click('bookmark.home');
    expect(command()).toMatch(/^left:open:/);
    expect(commandPath()).toBe('macmini:');
  });

  it('справка называет переходы и то, чем заняты донорские клавиши', async () => {
    render(<App />);
    click('help.keys.navigation');
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));

    const other = within(dialog).getByText('Ctrl+.').parentElement;
    expect(other?.textContent).toContain('Путь из другой панели');
    expect(other?.textContent).toContain('соседней');
    const root = within(dialog).getByText('Перейти → В корень').parentElement;
    expect(root?.textContent).toContain('возврат закреплённой вкладки');
    const home = within(dialog).getByText('Перейти → Домашняя папка').parentElement;
    expect(home?.textContent).toContain('занята скрытыми файлами');
  });
});

// WINSCP 1.9 («Synchronize Browsing»): режим переносит изменение пути, а не цель, поэтому
// проверке нужна пара «прежний каталог → новый» на живой стороне. Отдельно держатся три
// границы: эхо собственной команды не должно двигать ведущую панель, переход без направления
// не имеет права уводить приёмник, и отказ обязан быть назван уровнем журнала.
describe('зеркалирование навигации панелей (WINSCP 1.9)', () => {
  const panel = (side: 'left' | 'right') => document.querySelector(`[data-panel="${side}"]`) as HTMLElement;
  const command = (side: 'left' | 'right') => panel(side)?.getAttribute('data-command');
  const commandPath = (side: 'left' | 'right') => panel(side)?.getAttribute('data-command-path');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const told = (fragment: string, level = 'warning') =>
    Array.from(document.querySelectorAll(`[data-log="${level}"]`)).some((line) => (line.textContent ?? '').includes(fragment));
  /// Любой уровень журнала: «первый листинг не зеркалится» утверждается отсутствием строки
  /// режима вообще, потому что согласие и отказ различаются только уровнем.
  const said = (fragment: string) =>
    Array.from(document.querySelectorAll('[data-log]')).some((line) => (line.textContent ?? '').includes(fragment));
  const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
  const flag = () => document.querySelector('[data-menu-sync-browse]')?.getAttribute('data-menu-sync-browse');
  const on = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, syncBrowse: true }));
  /// Базовая пара: обе стороны получили путь впервые, а первый листинг зеркалированию
  /// не подлежит — направление из пустоты придумала бы сама программа.
  const base = () => {
    click('Выделить всё слева');
    click('Открыть правый приёмник');
  };

  it('выключенный режим не двигает вторую панель и молчит', () => {
    render(<App />);
    base();
    const before = command('right');
    click('Войти в подкаталог left');
    expect(command('right'), 'пока настройка снята, команда приёмнику недопустима').toBe(before);
    expect(told('следует за', 'info')).toBe(false);
  });

  it('вход в подкаталог открывает то же имя во второй панели', () => {
    on();
    render(<App />);
    base();
    click('Войти в подкаталог left');
    expect(command('right')).toMatch(/^right:open:/);
    expect(commandPath('right')).toBe('/tmp/dst/deep');
    expect(told('правая панель следует за левой', 'info')).toBe(true);
  });

  it('подъём на уровень поднимает и вторую панель', () => {
    on();
    render(<App />);
    base();
    click('Войти в подкаталог left');
    click('Войти в подкаталог right');
    click('Выделить всё слева');
    expect(command('right')).toMatch(/^right:open:/);
    expect(commandPath('right')).toBe('/tmp/dst');
  });

  it('эхо собственной команды не возвращает панель-источник', () => {
    on();
    render(<App />);
    base();
    click('Войти в подкаталог left');
    const source = command('left');
    click('Войти в подкаталог right');
    expect(command('left'), 'приёмник отдал ровно приказанный путь — это эхо, а не навигация').toBe(source);
    expect(told('левая панель следует за правой', 'info')).toBe(false);
  });

  it('прыжок без направления оставляет приёмник на месте и назван отказом', () => {
    on();
    render(<App />);
    base();
    const before = command('right');
    click('Прыгнуть в другой раздел left');
    expect(command('right'), 'у перехода нет направления — приёмник не едет').toBe(before);
    expect(told('переход не вход в подкаталог и не подъём')).toBe(true);
  });

  it('подъём из потолка приёмника назван отказом, а не пустой командой', () => {
    on();
    render(<App />);
    click('Вести спуском, приёмник в корень right');
    click('Вести спуском, приёмник в корень left');
    const before = command('right');
    click('Выделить всё слева');
    expect(command('right'), 'из корня подъёма нет — команда ушла бы в тот же каталог').toBe(before);
    expect(told('вторая панель уже в своём корневом каталоге')).toBe(true);
  });

  it('пустая приёмная сторона названа отказом, а не входом в пустоту', () => {
    on();
    render(<App />);
    click('Выделить всё слева');
    const before = command('right');
    click('Войти в подкаталог left');
    expect(command('right')).toBe(before);
    expect(told('во второй панели не открыт каталог')).toBe(true);
  });

  it('пункт меню переключает режим, флажок и хранилище', () => {
    render(<App />);
    expect(flag()).toBe('off');
    click('panel.syncBrowse');
    expect(flag()).toBe('on');
    expect(stored().syncBrowse).toBe(true);
    expect(told('Синхронизация навигации: включена', 'info')).toBe(true);
    click('panel.syncBrowse');
    expect(flag()).toBe('off');
    expect(stored().syncBrowse).toBe(false);
    expect(told('Синхронизация навигации: выключена', 'info')).toBe(true);
  });

  it('донорская Ctrl+Alt+B ведёт тот же переключатель, что пункт меню', () => {
    render(<App />);
    // Событие с русской клавишей: сверка идёт по `code`, а не по символу, иначе сочетание
    // работало бы только для половины раскладок.
    fireEvent.keyDown(window, { key: 'б', code: 'KeyB', ctrlKey: true, altKey: true });
    expect(flag()).toBe('on');
    expect(stored().syncBrowse).toBe(true);
    fireEvent.keyDown(window, { key: 'б', code: 'KeyB', ctrlKey: true, altKey: true });
    expect(flag()).toBe('off');
  });

  it('в одной панели режим отказывает и не пишется в хранилище', () => {
    render(<App />);
    click('view.single');
    click('panel.syncBrowse');
    expect(told('Синхронизация навигации: включите две панели')).toBe(true);
    expect(stored().syncBrowse ?? false).toBe(false);
    expect(flag()).toBe('off');
  });

  it('строка справки называет клавишу и границу перехода без направления', async () => {
    render(<App />);
    click('help.keys.navigation');
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));
    const row = within(dialog).getByText('Ctrl+Alt+B').parentElement;
    expect(row?.textContent).toContain('вторая панель повторяет вход в подкаталог');
    expect(row?.textContent).toContain('Путь из другой панели');
  });

  it('первое открытие каталога ни одной из сторон не двигает соседа и не пишет отказа', () => {
    on();
    render(<App />);
    click('Выделить всё слева');
    click('Открыть правый приёмник');
    // Направление из пустого пути придумал бы сам режим: здесь обе стороны только что
    // получили первый листинг, и строки журнала о слежении не должно быть ни на уровне
    // согласия, ни на уровне отказа.
    expect(said('Синхронизация навигации:')).toBe(false);
  });

  it('в одной панели включённый в хранилище режим не зеркалит молча', () => {
    on();
    render(<App />);
    click('view.single');
    base();
    click('Войти в подкаталог left');
    expect(said('следует за')).toBe(false);
    expect(commandPath('right')).not.toBe('/tmp/dst/deep');
  });

  it('Ctrl+B без Alt остаётся свободной клавишей', () => {
    render(<App />);
    fireEvent.keyDown(window, { key: 'b', code: 'KeyB', ctrlKey: true });
    expect(flag()).toBe('off');
    expect(said('Синхронизация навигации:')).toBe(false);
  });
});

describe('цвет вкладки на подключение в приложении (WINSCP 1.6, «Session color»)', () => {
  const panelEl = (side: 'left' | 'right') =>
    document.querySelector(`[data-file-panel="${side}"]`) as HTMLElement;
  const mapOf = (side: 'left' | 'right') =>
    JSON.parse(panelEl(side).getAttribute('data-session-colors') ?? 'null');
  const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
  const logLines = () =>
    Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
      level: node.getAttribute('data-log'),
      text: node.textContent ?? '',
    }));
  const applied = () => logLines().filter((line) => line.text.startsWith('Настройки:')).length;
  const press = (side: 'left' | 'right', label: string) =>
    fireEvent.click(within(panelEl(side)).getByRole('button', { name: label }));

  it('карта цветов приходит каждой панели целиком, а не по стороне', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, sessionColors: { 'macmini:': 'red' } }),
    );
    render(<App />);
    // Решение «красить ли эту панель» принимает сама панель по подписи своего пути
    // (разделение проверяется в `FilePanel.test.tsx`), поэтому приложение обязано отдать
    // обеим сторонам одну и ту же карту, а не выдать каждой «свою» по индексу.
    expect(mapOf('left')).toEqual({ 'macmini:': 'red' });
    expect(mapOf('right')).toEqual({ 'macmini:': 'red' });
  });

  it('вызов цвета пишет карту в хранилище и называет подключение в журнале', async () => {
    render(<App />);
    press('left', 'Покрасить left');

    await waitFor(() => expect(stored().sessionColors).toEqual({ '/': 'red' }));
    // Журнал называет подпись подключения и имя цвета словом: пользователь сверяет строку с
    // вкладкой, а не угадывает тон (живого прогона меню на Windows нет, #247).
    expect(logLines().some((line) =>
      line.level === 'info' && line.text.includes('Цвет вкладки: / — Красный'))).toBe(true);
    expect(logLines().some((line) => line.text.includes('вкладки: окрашено 1'))).toBe(true);
  });

  it('цвет пишется по подписи пути, который назвала панель, а не по стороне', async () => {
    render(<App />);
    press('right', 'Покрасить right');

    // Кнопка правой панели отдаёт `macmini:/var/log`: запись обязана выйти `macmini:`, иначе
    // окраска означала бы «эта сторона активна», а не «это тот же сеанс».
    await waitFor(() => expect(stored().sessionColors).toEqual({ 'macmini:': 'red' }));
    expect(logLines().some((line) =>
      line.level === 'info' && line.text.includes('Цвет вкладки: macmini: — Красный'))).toBe(true);
  });

  it('повтор того же цвета не трогает хранилище и отказывает уровнем warning', async () => {
    render(<App />);
    press('left', 'Покрасить left');
    await waitFor(() => expect(stored().sessionColors).toEqual({ '/': 'red' }));

    press('left', 'Покрасить left');
    await waitFor(() => expect(logLines().some((line) =>
      line.level === 'warning' && line.text.includes('Цвет вкладки: цвет уже такой — /'))).toBe(true));
    // Отказ не обязан писать хранилище: строка «Настройки:» появилась бы дважды, и журнал
    // выглядел бы как применённое изменение (замер 08.12.2026 — страж без следствия).
    expect(applied()).toBe(1);
    expect(stored().sessionColors).toEqual({ '/': 'red' });
  });

  it('снятие цвета пишет пустую карту и называет снятый цвет', async () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, sessionColors: { '/': 'violet' } }),
    );
    render(<App />);
    expect(mapOf('left')).toEqual({ '/': 'violet' });

    press('left', 'Снять цвет left');
    await waitFor(() => expect(stored().sessionColors).toEqual({}));
    expect(logLines().some((line) =>
      line.level === 'info' && line.text.includes('Цвет вкладки: / — без цвета'))).toBe(true);
  });

  it('путь без подписи подключения отказывает уровнем warning и оставляет карту', async () => {
    render(<App />);
    press('left', 'Покрасить left');
    await waitFor(() => expect(stored().sessionColors).toEqual({ '/': 'red' }));

    press('left', 'Покрасить без подписи left');
    await waitFor(() => expect(logLines().some((line) => line.level === 'warning'
      && line.text.includes('Цвет вкладки: путь не относится к подключению — tmp/относительный'))).toBe(true));
    expect(applied()).toBe(1);
    expect(stored().sessionColors).toEqual({ '/': 'red' });
  });

  it('строка справки называет мышиный вход и отличие от донорского диалога', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'help.keys.navigation' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));
    const row = within(dialog).getByText('Правый клик по вкладке → Цвет вкладки').parentElement?.textContent ?? '';
    // У команды нет донорской горячей клавиши, поэтому в справке — путь через меню, и там же
    // сказано про палитру: пользователь ищет диалог цвета и обязан найти причину, почему его нет.
    expect(row).toContain('Цвет вкладки');
    expect(row).toContain('восьми имён');
    expect(row).toContain('WebView2');
  });
});

// WINSCP 1.7: у внешнего SSH-клиента два входа — пункт меню и донорская `Ctrl+P`. Запуск строится
// слоем `sshClient.ts` из настройки, поэтому проверка видит и аргументы вызова, и названный отказ:
// молчаливый пункт неотличим от неработающего (правило наблюдаемого следствия, Этап 195).
describe('внешний SSH-клиент активной панели (WINSCP 1.7)', () => {
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const call = () => mocks.openSshClient.mock.calls[0] ?? null;
  const logLines = () => Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
    level: node.getAttribute('data-log'),
    text: node.textContent ?? '',
  }));
  const told = (fragment: string, level: string) =>
    logLines().some((line) => line.level === level && line.text.includes(fragment));

  function withSettings(settings: Record<string, unknown>) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, ...settings }));
  }

  it('пункт меню ведёт адрес активной панели и аргументы из строки настройки', async () => {
    withSettings({ sshClient: ' putty.exe -load !H ' });
    render(<App />);
    click('Открыть удалённый каталог left');
    click('panel.sshClient');

    await waitFor(() => expect(call()).not.toBeNull());
    expect(call()).toEqual(['macmini:/tmp/x', 'putty.exe', ['-load', 'macmini']]);
    expect(told('SSH-клиент открыт: putty.exe (macmini:/tmp/x)', 'success')).toBe(true);
  });

  it('донорская Ctrl+P ведёт тот же запуск, что пункт меню', async () => {
    withSettings({ sshClient: 'wt.exe ssh -w new-tab !H' });
    render(<App />);
    click('Открыть удалённый каталог left');
    fireEvent.keyDown(window, { key: 'p', code: 'KeyP', ctrlKey: true });

    // Сверка по `code`: на русской раскладке на этой клавише другой символ, и проверка по `key`
    // оставила бы сочетание работающим только для половины раскладок.
    await waitFor(() => expect(call()).not.toBeNull());
    expect(call()).toEqual(['macmini:/tmp/x', 'wt.exe', ['ssh', '-w', 'new-tab', 'macmini']]);
  });

  it('пустая строка настройки оставляет штатный клиент площадки', async () => {
    render(<App />);
    click('Открыть удалённый каталог left');
    click('panel.sshClient');

    await waitFor(() => expect(call()).not.toBeNull());
    expect(call()).toEqual(['macmini:/tmp/x', '', []]);
    expect(told('SSH-клиент открыт: штатный клиент площадки (macmini:/tmp/x)', 'success')).toBe(true);
  });

  it('строка из диалога настроек действует без перезапуска', async () => {
    render(<App />);
    click('Открыть удалённый каталог left');
    click('Настройки');
    const dialog = screen.getByRole('dialog', { name: 'Настройки' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Команды' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Внешний SSH-клиент для удалённой панели' }), {
      target: { value: 'kitty.exe !H' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));
    click('panel.sshClient');

    // Зависимость обработчика обязана включать настройку: без неё замыкание держит значение на
    // момент последнего пересоздания, и назначенный клиент работал бы только после перехода.
    // Поэтому панель двигается до применения: иначе шаг сам обновил бы обработчик.
    await waitFor(() => expect(call()).not.toBeNull());
    expect(call()).toEqual(['macmini:/tmp/x', 'kitty.exe', ['macmini']]);
  });
  it('локальная панель отказывает уровнем warning и не зовёт клиент', () => {
    withSettings({ sshClient: 'putty.exe !H' });
    render(<App />);
    click('Выделить всё слева');
    click('panel.sshClient');

    expect(told('SSH-клиент: активная панель не показывает удалённый каталог', 'warning')).toBe(true);
    expect(call()).toBeNull();
  });

  it('шаблон без адреса подключения отклоняется, и клиент не запускается', () => {
    // Донор дописывает `-load <site>` сам; профиля клиента под именем сеанса у приложения нет.
    withSettings({ sshClient: 'putty.exe -t' });
    render(<App />);
    click('Открыть удалённый каталог left');
    click('panel.sshClient');

    expect(told('SSH-клиент: в шаблоне нет адреса подключения', 'warning')).toBe(true);
    expect(call()).toBeNull();
  });

  it('отказ площадки назван журналом уровня error', async () => {
    withSettings({ sshClient: 'putty.exe !H' });
    mocks.openSshClient.mockRejectedValueOnce(new Error('putty.exe не найден'));
    render(<App />);
    click('Открыть удалённый каталог left');
    click('panel.sshClient');

    await waitFor(() => expect(told('SSH-клиент: putty.exe не найден', 'error')).toBe(true));
    expect(told('SSH-клиент открыт', 'success')).toBe(false);
  });

  it('строка справки называет клавишу и смысл пустого поля', async () => {
    render(<App />);
    click('help.keys.navigation');
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Горячие клавиши' }));
    const row = within(dialog).getByText(/Внешний SSH-клиент на адрес активной панели/).parentElement?.textContent ?? '';
    expect(row).toContain('Ctrl+P');
    expect(row).toContain('локальная панель — отказ');
    expect(row).toContain('штатный клиент площадки');
  });
});

describe('команды группы из меню «Команды» (TC 1.5)', () => {
  const command = (side: 'left' | 'right' = 'left') =>
    document.querySelector(`[data-panel="${side}"]`)?.getAttribute('data-command');
  const press = (action: string) => fireEvent.click(screen.getByRole('button', { name: action }));

  it('оба пункта уходят активной панели и каждый раз новым токеном', async () => {
    render(<App />);
    expect(command()).toBe('left:refresh:0');

    press('selection.mark-group');
    await waitFor(() => expect(command()).toBe('left:mark-group:1'));

    press('selection.unmark-group');
    await waitFor(() => expect(command()).toBe('left:unmark-group:2'));

    // Повтор того же пункта обязан поднять токен: с прежним значением панель не
    // открыла бы окно второй раз, и второй вход выглядел бы сломанным.
    press('selection.mark-group');
    await waitFor(() => expect(command()).toBe('left:mark-group:3'));
  });

  it('группа идёт активной панели, а не левой', async () => {
    render(<App />);
    fireEvent.keyDown(document.querySelector('[data-panel="left"]')!, { key: 'Tab' });
    await waitFor(() =>
      expect(document.querySelector('[data-panel="right"]')?.getAttribute('data-active')).toBe('true'),
    );

    press('selection.mark-group');
    await waitFor(() => expect(command('right')).toBe('right:mark-group:1'));

    // Команда одна и видна обоим мокам: сторону выбирает панель, а приложение
    // обязано поставить в неё именно активную сторону, а не `left`.
    expect(command('left')).toBe('right:mark-group:1');
  });

  it('обращение выделения и группа по расширению идут тем же каналом', async () => {
    render(<App />);

    press('selection.invert');
    await waitFor(() => expect(command()).toBe('left:invert-selection:1'));

    press('selection.by-ext');
    await waitFor(() => expect(command()).toBe('left:mark-by-extension:2'));
  });

  it('файловая пара отметки уходит панели двумя разными командами (TC 1.5, #349)', async () => {
    render(<App />);

    press('selection.save-file');
    await waitFor(() => expect(command()).toBe('left:save-selection-file:1'));

    // Отдельный id у каждого входа обязателен: с общим значением панель открыла бы
    // окно записи и для чтения, а второй токен ловит поднятие счётчика повтором.
    press('selection.load-file');
    await waitFor(() => expect(command()).toBe('left:load-selection-file:2'));
  });

  it('«Выделить всё» и «Снять» остаются на своём канале', async () => {
    render(<App />);

    press('selection.all');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(command()).toBe('left:refresh:0');

    // Перевод этих двух пунктов на канал панели снял бы отдельную ветку для
    // открытого списка находок, где выделение считается по результатам.
    press('selection.none');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(command()).toBe('left:refresh:0');
  });
});

describe('снимок отметки перед файловой операцией (TC 1.5, #348)', () => {
  const command = (side: 'left' | 'right' = 'left') =>
    document.querySelector(`[data-panel="${side}"]`)?.getAttribute('data-command');
  const press = (action: string) => fireEvent.click(screen.getByRole('button', { name: action }));
  const copyButton = () => screen.getByRole('button', { name: /Копировать.*F5/ });

  it('копирование поднимает снимок на запуске, а не на открытии подтверждения', async () => {
    render(<App />);
    press('Выделить всё слева');
    press('Открыть правый приёмник');
    fireEvent.click(copyButton());
    const dialog = await screen.findByRole('dialog');

    // До подтверждения диск не менялся, и снимка быть не должно: иначе автомат
    // привязался бы к открытию диалога, а не к операции.
    expect(command()).toBe('left:refresh:0');
    expect(mocks.runTask).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Скопировать' }));

    await waitFor(() => expect(command()).toBe('left:auto-save-selection:1'));
    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'copy' }),
      expect.any(String),
    ));
  });

  it('перетаскивание снимает панель-источник, а не левую', async () => {
    render(<App />);
    fireEvent.keyDown(document.querySelector('[data-panel="left"]')!, { key: 'Tab' });
    await waitFor(() =>
      expect(document.querySelector('[data-panel="right"]')?.getAttribute('data-active')).toBe('true'),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Перетащить страницу right' }));
    const dialog = await screen.findByRole('dialog', { name: 'Скопировать?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Скопировать' }));

    // Сторона стоит в самой команде: оба мока читают один объект, поэтому левая
    // панель увидит ту же строку, и проверка читает поле, а не «кто её нарисовал».
    await waitFor(() => expect(command('right')).toBe('right:auto-save-selection:1'));
  });

  it('подсчёт суммы снимка не поднимает: диск не менялся', async () => {
    render(<App />);
    press('Выделить один файл слева');

    press('file.hash');

    await waitFor(() => expect(mocks.runTask).toHaveBeenCalledWith(
      { kind: 'hash', paths: ['/tmp/src/a.txt'], algorithm: 'sha256' },
      'SHA-256: a.txt',
    ));
    expect(command()).toBe('left:refresh:0');
  });

  it('снимок и возврат отметки уходят активной панели каждым пунктом новым токеном', async () => {
    render(<App />);

    press('selection.save');
    await waitFor(() => expect(command()).toBe('left:save-selection:1'));

    press('selection.restore');
    await waitFor(() => expect(command()).toBe('left:restore-selection:2'));

    // Повтор того же пункта обязан поднять токен: с прежним значением панель
    // проигнорировала бы вторую команду как уже исполненную.
    press('selection.save');
    await waitFor(() => expect(command()).toBe('left:save-selection:3'));
  });

  it('снимок и возврат идут активной панели, а не левой', async () => {
    render(<App />);
    fireEvent.keyDown(document.querySelector('[data-panel="left"]')!, { key: 'Tab' });
    await waitFor(() =>
      expect(document.querySelector('[data-panel="right"]')?.getAttribute('data-active')).toBe('true'),
    );

    press('selection.restore');
    await waitFor(() => expect(command('right')).toBe('right:restore-selection:1'));
  });
});

// TC 2.5, страница «Search: Load/Save»: профили запроса живут в том же хранилище, что
// закладки и вкладки, поэтому проверка идёт через приложение: список обязан прийти из
// `localStorage` до открытия диалога, названный отказ — попасть в журнал уровнем, а не
// только текстом, и сохранение внутри уже открытого диалога — увидеть предыдущий профиль.
// Без последнего пункта состояние, снятое на момент открытия окна, осталось бы
// невидимым: диалог не пересоздаётся, и второй профиль перезаписал бы первый.
describe('профили запроса через приложение (TC 2.5, Load/Save)', () => {
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const logLines = () => Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
    level: node.getAttribute('data-log'),
    text: node.textContent ?? '',
  }));
  const told = (fragment: string, level: string) =>
    logLines().some((line) => line.level === level && line.text.includes(fragment));
  const stored = () => JSON.parse(localStorage.getItem(PRESET_KEY) ?? '[]') as {
    id: string;
    name: string;
    draft: { roots: string[]; query: string };
  }[];
  /// Чип ищется по якорю и тексту имени: доступное имя кнопки загрузки — само имя
  /// профиля (`title` в расчёт не идёт), поэтому по роли нашёлся бы любой другой
  /// «Логи» в DOM, а по `data-search-preset` — ровно чип этого профиля.
  const chip = (name: string) =>
    Array.from(document.querySelectorAll('[data-search-preset]')).find((node) => (node.textContent ?? '') === name) ?? null;
  const maskField = () => screen.getByRole('textbox', { name: 'Маски имени' }) as HTMLInputElement;
  const nameField = () => document.querySelector('[data-search-preset-name]') as HTMLInputElement;
  const saveButton = () => document.querySelector('[data-search-preset-save]') as HTMLButtonElement;

  function seedPresets(list: { id: string; name: string; query?: string }[]) {
    localStorage.setItem(
      PRESET_KEY,
      JSON.stringify(list.map((preset) => ({
        id: preset.id,
        name: preset.name,
        draft: { roots: ['/tmp/src'], query: preset.query ?? '*.log' },
      }))),
    );
  }

  async function openSearch() {
    click('Выделить всё слева');
    fireEvent.keyDown(window, { key: 'F7', altKey: true });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Расширенный поиск' })).not.toBeNull());
  }

  it('профили из хранилища открываются чипами до первого сохранения', async () => {
    seedPresets([{ id: 'p1', name: 'Логи' }, { id: 'p2', name: 'Исходники', query: '*.ts' }]);
    render(<App />);
    await openSearch();
    expect(chip('Логи')).toBeTruthy();
    expect(chip('Исходники')).toBeTruthy();
    expect(document.querySelector('[data-search-preset-empty]')).toBeNull();
  });

  it('чип профиля загружает сохранённые условия в поля диалога', async () => {
    seedPresets([{ id: 'p1', name: 'Логи', query: '*.log.gz' }]);
    render(<App />);
    await openSearch();
    fireEvent.click(chip('Логи')!);
    expect(maskField().value).toBe('*.log.gz');
  });

  it('сохранение профиля из диалога пишет хранилище и строку журнала', async () => {
    render(<App />);
    await openSearch();
    fireEvent.change(nameField(), { target: { value: ' Логи ' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(stored()[0].name).toBe('Логи');
    expect(stored()[0].draft.roots).toEqual(['/tmp/src']);
    expect(told('Поиск: профиль «Логи» сохранён', 'success')).toBe(true);
  });

  it('повторное сохранение в открытом диалоге добавляет второй профиль, а не первый', async () => {
    render(<App />);
    await openSearch();
    fireEvent.change(nameField(), { target: { value: 'Логи' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(chip('Логи')).toBeTruthy());
    fireEvent.change(nameField(), { target: { value: 'Исходники' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(stored()).toHaveLength(2));
    expect(chip('Исходники')).toBeTruthy();
    expect(stored().map((preset) => preset.name)).toEqual(['Логи', 'Исходники']);
    // Ключи обязаны различаться: постоянный идентификатор дал бы в хранилище две
    // строки, которые разбор списка схлопнул бы в один чип — проверка выше этого не
    // видит, она читает сырое содержимое.
    expect(new Set(stored().map((preset) => preset.id)).size).toBe(2);
  });

  it('занятое имя профиля отвергнуто журналом, прежнее начертание сохранено', async () => {
    seedPresets([{ id: 'p1', name: 'Логи' }]);
    render(<App />);
    await openSearch();
    fireEvent.change(nameField(), { target: { value: 'логи' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(told('такое имя уже занято', 'warning')).toBe(true));
    expect(stored()).toHaveLength(1);
    expect(stored()[0].name).toBe('Логи');
  });

  it('профиль ровно под потолком принимается, переполнение отказывает', async () => {
    // Обе границы на месте: без приёма 24-го профиля перевёрнутый знак сравнения
    // (`>` вместо `>=`) прошёл бы зелёным — отказ при переполнении уже проверен.
    seedPresets(Array.from({ length: 23 }, (_, index) => ({ id: `p${index}`, name: `профиль-${index}` })));
    render(<App />);
    await openSearch();
    fireEvent.change(nameField(), { target: { value: 'двадцать четвёртый' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(stored()).toHaveLength(24));
    fireEvent.change(nameField(), { target: { value: 'сверх потолка' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(told('список профилей заполнен (24)', 'warning')).toBe(true));
    expect(stored()).toHaveLength(24);
    expect(stored()[0].name).toBe('профиль-0');
  });

  it('удаление чипа убирает профиль из диалога и из хранилища', async () => {
    seedPresets([{ id: 'p1', name: 'Логи' }, { id: 'p2', name: 'Исходники' }]);
    render(<App />);
    await openSearch();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить профиль Исходники' }));
    await waitFor(() => expect(chip('Исходники')).toBeNull());
    expect(chip('Логи')).toBeTruthy();
    expect(stored().map((preset) => preset.id)).toEqual(['p1']);
    expect(told('Поиск: профиль «Исходники» удалён', 'info')).toBe(true);
  });

  it('профиль запоминает отредактированные условия, а не открытые', async () => {
    render(<App />);
    await openSearch();
    fireEvent.change(maskField(), { target: { value: '*.tmp' } });
    fireEvent.change(nameField(), { target: { value: 'Временные' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(stored()[0].draft.query).toBe('*.tmp');
  });
});

describe('наборы условий окна группы через приложение (TC 1.5, #347 (в))', () => {
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const logLines = () => Array.from(document.querySelectorAll('[data-log]')).map((node) => ({
    level: node.getAttribute('data-log'),
    text: node.textContent ?? '',
  }));
  const told = (fragment: string, level: string) =>
    logLines().some((line) => line.level === level && line.text.includes(fragment));
  const stored = () => JSON.parse(localStorage.getItem(MARK_PRESET_KEY) ?? '[]') as {
    id: string;
    name: string;
    draft: Record<string, unknown>;
  }[];
  const panelEl = (side: 'left' | 'right') =>
    document.querySelector(`[data-file-panel="${side}"]`) as HTMLElement;
  /// Список читается атрибутом мока: панель в этом файле заменена им, поэтому
  /// чипов окна группы в DOM нет, и поиск по `[data-mark-preset]` нашёл бы
  /// отсутствие признака вместо передачи пропа (правило Этапа 199).
  const namesOf = (side: 'left' | 'right') => (
    JSON.parse(panelEl(side).getAttribute('data-mark-presets') ?? 'null') as { name: string }[] | null
  )?.map((preset) => preset.name) ?? null;

  function seedMarkPresets(list: { id: string; name: string; minSize?: string }[]) {
    localStorage.setItem(
      MARK_PRESET_KEY,
      JSON.stringify(list.map((preset) => ({
        id: preset.id,
        name: preset.name,
        draft: {
          kind: 'files',
          minSize: preset.minSize ?? '2',
          maxSize: '',
          sizeUnit: 'mib',
          modifiedAfter: '',
          modifiedBefore: '',
          hidden: 'any',
          readOnly: 'any',
        },
      }))),
    );
  }

  it('наборы из хранилища доходят до обеих панелей одним списком', () => {
    seedMarkPresets([{ id: 'p1', name: 'Логи' }, { id: 'p2', name: 'Исходники', minSize: '9' }]);
    render(<App />);
    expect(namesOf('left')).toEqual(['Логи', 'Исходники']);
    expect(namesOf('right')).toEqual(['Логи', 'Исходники']);
    expect(namesOf('left')?.length).toBe(namesOf('right')?.length);
    expect(panelEl('left').getAttribute('data-mark-presets')).toBe(panelEl('right').getAttribute('data-mark-presets'));
  });

  it('набор, сохранённый правой панелью, виден левой', async () => {
    render(<App />);
    click('Сохранить набор right');
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(namesOf('left')).toEqual(['Логи']);
    expect(told('Группа: набор «Логи» сохранён', 'success')).toBe(true);
  });

  it('битое содержимое ключа даёт пустой список наборов', () => {
    localStorage.setItem(MARK_PRESET_KEY, '{');
    render(<App />);
    expect(namesOf('left')).toEqual([]);
    expect(told('набор', 'error')).toBe(false);
  });

  it('сохранение набора пишет хранилище и строку журнала', async () => {
    render(<App />);
    click('Сохранить набор left');
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(stored()[0].name).toBe('Логи');
    expect(stored()[0].draft.minSize).toBe('2');
    expect(told('Группа: набор «Логи» сохранён', 'success')).toBe(true);
    // Список общий: правая панель обязана увидеть набор, сохранённый левой.
    expect(namesOf('right')).toEqual(['Логи']);
  });

  it('два сохранения в открытом приложении дают два набора с разными ключами', async () => {
    render(<App />);
    click('Сохранить набор left');
    await waitFor(() => expect(stored()).toHaveLength(1));
    click('Сохранить набор с другим именем left');
    await waitFor(() => expect(stored()).toHaveLength(2));
    expect(stored().map((preset) => preset.name)).toEqual(['Логи', 'Логи второй']);
    // Обработчик обязан перечитывать список: замыкание от первого сохранения записало
    // бы вторую строку поверх первой, и журнал назвал бы успех при одном наборе.
    expect(new Set(stored().map((preset) => preset.id)).size).toBe(2);
    expect(namesOf('left')).toEqual(['Логи', 'Логи второй']);
  });

  it('набор переживает перезапуск приложения', async () => {
    const { unmount } = render(<App />);
    click('Сохранить набор left');
    await waitFor(() => expect(stored()).toHaveLength(1));
    unmount();

    render(<App />);
    expect(namesOf('left')).toEqual(['Логи']);
  });

  it('пустое имя набора отвергнуто журналом', async () => {
    render(<App />);
    click('Сохранить набор без имени left');
    await waitFor(() => expect(told('Группа: набор не сохранён — нужно имя набора', 'warning')).toBe(true));
    expect(stored()).toHaveLength(0);
  });

  it('набор без единого условия отвергнут до записи', async () => {
    render(<App />);
    click('Сохранить набор без условий left');
    await waitFor(() => expect(told('условия не заданы — набор не отметил бы ничего', 'warning')).toBe(true));
    expect(stored()).toHaveLength(0);
    // Тот же вход с условием принимается: иначе отказ был бы молчанием поверхности,
    // а не веткой разбора.
    click('Сохранить набор left');
    await waitFor(() => expect(stored()).toHaveLength(1));
  });

  it('занятое имя набора отвергнуто, прежнее начертание сохранено', async () => {
    seedMarkPresets([{ id: 'p1', name: 'Логи', minSize: '9' }]);
    render(<App />);
    click('Сохранить набор left');
    await waitFor(() => expect(told('такое имя уже занято', 'warning')).toBe(true));
    expect(stored()).toHaveLength(1);
    expect(stored()[0].name).toBe('Логи');
    expect(stored()[0].draft.minSize).toBe('9');
  });

  it('набор ровно под потолком принимается, переполнение отказывает', async () => {
    // Обе границы на месте: без приёма 24-го набора перевёрнутый знак сравнения
    // (`>` вместо `>=`) прошёл бы зелёным — отказ при переполнении уже проверен.
    seedMarkPresets(Array.from({ length: 23 }, (_, index) => ({ id: `p${index}`, name: `набор-${index}` })));
    render(<App />);
    click('Сохранить набор left');
    await waitFor(() => expect(stored()).toHaveLength(24));
    click('Сохранить набор с другим именем left');
    await waitFor(() => expect(told('список наборов заполнен (24)', 'warning')).toBe(true));
    expect(stored()).toHaveLength(24);
    expect(stored()[0].name).toBe('набор-0');
    expect(stored()[23].name).toBe('Логи');
  });

  it('снятие набора убирает его из хранилища и из панелей', async () => {
    seedMarkPresets([{ id: 'p1', name: 'Логи' }, { id: 'p2', name: 'Исходники' }]);
    render(<App />);
    click('Удалить первый набор left');
    await waitFor(() => expect(stored().map((preset) => preset.id)).toEqual(['p2']));
    expect(namesOf('left')).toEqual(['Исходники']);
    expect(namesOf('right')).toEqual(['Исходники']);
    expect(told('Группа: набор «Логи» удалён', 'info')).toBe(true);
  });

  it('снятие набора правой панелью видно левой', async () => {
    // Второй вход в ту же команду (правило двух входов серии 197): пропа удаления
    // висит на обеих панелях, и без этой проверки снятие обработчика у правой стороны
    // прошло бы зелёным — левая жива, и именно она наблюдала удаление.
    seedMarkPresets([{ id: 'p1', name: 'Логи' }, { id: 'p2', name: 'Исходники' }]);
    render(<App />);
    click('Удалить первый набор right');
    await waitFor(() => expect(stored().map((preset) => preset.id)).toEqual(['p2']));
    expect(namesOf('right')).toEqual(['Исходники']);
    expect(namesOf('left')).toEqual(['Исходники']);
    expect(told('Группа: набор «Логи» удалён', 'info')).toBe(true);
  });
});
