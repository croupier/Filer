import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyWindowFrame,
  cancelCommandLine,
  cancelDirectoryFootprint,
  cancelRemoteListing,
  captureWindowFrame,
  closeAppWindow,
  destroyAppWindow,
  directoryFootprint,
  expandSelection,
  findLeftoverArtifacts,
  hostOnlyEntry,
  leftoverSummary,
  listDirectory,
  onAppCloseRequested,
  openInEditor,
  openLink,
  openSshClient,
  readPreviewBytes,
  remoteHostOf,
  rootDirectory,
  runCommandLine,
  remoteHomePath,
  refreshObject,
  searchDirectory,
  selectionFootprint,
  subscribeToSpaceProgress,
  subscribeToVerifyProgress,
  cancelSelectionFootprint,
  cancelVerifyChecksums,
  verifyChecksums,
  buildChecksumLists,
  cancelBuildChecksumLists,
  saveChecksumList,
  subscribeToBuildProgress,
  subscribeToListingProgress,
  treeChildren,
  type SearchFilter,
} from './files';
import { emptySearchFilter } from './searchFilter';
import type { DirectoryQuery } from '../types';

const query: DirectoryQuery = {
  offset: 0,
  limit: 10,
  sort: 'name',
  direction: 'asc',
  query: '',
  showHidden: true,
};

// Дерево читает Rust; демо-режим его не изображает, поэтому вызов перехватывается.
const invoked = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/api/core', () => ({ invoke: invoked }));

// Окно приложения тоже закрыто перехватом: у вызова нет ответа, по которому можно было бы
// свериться, — остаётся видеть сам факт обращения к оболочке. `onCloseRequested` ловим
// руками: он отдаёт обработчик, а не результат, и проверять надо именно его.
const windowClose = vi.hoisted(() => vi.fn());
const windowDestroy = vi.hoisted(() => vi.fn());
const onCloseRequested = vi.hoisted(() => vi.fn());
const windowUnlisten = vi.hoisted(() => vi.fn());

// Кадр окна (#331 (г) шаг 2) читается и ставится тем же перехватом. Порядок вызовов
// значим: размер обязан предшествовать позиции, иначе окно встанет в координаты, снятые
// для прежнего размера, а развёрнутость трогается только при расхождении записи с окном.
const frameState = vi.hoisted(() => ({
  position: { x: 120, y: 80 },
  size: { width: 1280, height: 800 },
  maximized: false,
  monitor: null as
    | { position: { x: number; y: number }; size: { width: number; height: number }; scaleFactor: number }
    | null,
}));
const frameCalls = vi.hoisted(() => [] as string[]);
const frameApplied = vi.hoisted(() => ({ size: null as unknown, position: null as unknown }));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    close: windowClose,
    destroy: windowDestroy,
    onCloseRequested: (handler: (event: { preventDefault: () => void }) => void) => {
      onCloseRequested(handler);
      return Promise.resolve(windowUnlisten);
    },
    outerPosition: () => {
      frameCalls.push('outerPosition');
      return Promise.resolve(frameState.position);
    },
    outerSize: () => {
      frameCalls.push('outerSize');
      return Promise.resolve(frameState.size);
    },
    isMaximized: () => {
      frameCalls.push('isMaximized');
      return Promise.resolve(frameState.maximized);
    },
    setSize: (size: unknown) => {
      frameCalls.push('setSize');
      frameApplied.size = size;
      return Promise.resolve();
    },
    setPosition: (position: unknown) => {
      frameCalls.push('setPosition');
      frameApplied.position = position;
      return Promise.resolve();
    },
    maximize: () => {
      frameCalls.push('maximize');
      frameState.maximized = true;
      return Promise.resolve();
    },
    unmaximize: () => {
      frameCalls.push('unmaximize');
      frameState.maximized = false;
      return Promise.resolve();
    },
  }),
  currentMonitor: () => {
    frameCalls.push('currentMonitor');
    return Promise.resolve(frameState.monitor);
  },
  PhysicalPosition: class {
    constructor(x: number, y: number) {
      Object.assign(this, { kind: 'position', x, y });
    }
  },
  PhysicalSize: class {
    constructor(width: number, height: number) {
      Object.assign(this, { kind: 'size', width, height });
    }
  },
}));

// Поток строк подсчёта приходит мостом `listen`, и имя события — контракт с
// `src-tauri/src/capacity.rs`: при расхождении обход работает, а диалог молчит, потому что
// слушатель не вызывается ни разу. Другого наблюдателя у этой строки нет, поэтому её
// читает перехват.
const listened = vi.hoisted(() => vi.fn());
const streamUnlisten = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/api/event', () => ({
  listen: (event: string, handler: (envelope: unknown) => void) => listened(event, handler),
}));

// Демо-режим намеренно имитирует задержку IPC, поэтому используем виртуальное время.
describe('демо-выборка каталога', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('сортирует каталоги первыми, считает total и применяет срез', async () => {
    const pending = listDirectory('/home/demo/Проекты', { ...query, limit: 2 });
    await vi.advanceTimersByTimeAsync(120);
    const result = await pending;

    expect(result.total).toBe(5);
    expect(result.entries.map((item) => item.name)).toEqual(['Filer', 'landing']);
    expect(result.offset).toBe(0);
    expect(result.limit).toBe(2);
  });

  it('исключает скрытые объекты до подсчёта и поиска', async () => {
    const pending = listDirectory('/home/demo/Проекты', { ...query, showHidden: false });
    await vi.advanceTimersByTimeAsync(120);
    const result = await pending;

    expect(result.total).toBe(4);
    expect(result.entries.some((item) => item.name === '.gitignore')).toBe(false);
  });

  it('ищет без учёта регистра и возвращает пустую страницу за концом', async () => {
    const found = listDirectory('/home/demo/Проекты', { ...query, query: 'READ' });
    const beyond = listDirectory('/home/demo/Проекты', { ...query, offset: 99 });
    await vi.advanceTimersByTimeAsync(120);
    const [foundPage, beyondPage] = await Promise.all([found, beyond]);

    expect(foundPage.total).toBe(1);
    expect(foundPage.entries[0]?.name).toBe('README.md');
    expect(beyondPage.entries).toEqual([]);
    expect(beyondPage.offset).toBe(5);
  });

  it('разворачивает scope без страничного лимита и с тем же фильтром', async () => {
    const pending = expandSelection('/home/demo/Проекты', {
      query: 'read',
      showHidden: false,
      total: 1,
    });
    await vi.advanceTimersByTimeAsync(40);
    const entries = await pending;

    expect(entries.map((item) => item.name)).toEqual(['README.md']);
  });

  it('сортирует файлы по размеру внутри группы каталогов', async () => {
    const pending = listDirectory('/home/demo/Проекты', { ...query, sort: 'size', direction: 'desc' });
    await vi.advanceTimersByTimeAsync(120);
    const result = await pending;

    expect(result.entries.slice(0, 3).every((item) => item.isDir)).toBe(true);
    expect(result.entries.slice(3).map((item) => item.name)).toEqual(['README.md', '.gitignore']);
  });
});

// Строка 2.5: демо-обход применяет те же ограничения, что и Rust-обход, иначе
// превь показывает файлы там, где собранное приложение их отсеивает. Отмену
// подаём счётчиком уровней — `isCancelled` спрашивается раз на уровень, и без
// неё синтетическое дерево разрасталось бы до предела в 6 уровней.
describe('демо-обход с ограничениями', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const run = async (root: string, over: Partial<SearchFilter>, levels = 1) => {
    let calls = 0;
    const pending = searchDirectory(
      [root],
      '*',
      true,
      'req-2-5',
      () => {},
      () => (calls += 1) > levels,
      { ...emptySearchFilter(), ...over },
    );
    await vi.advanceTimersByTimeAsync(120);
    return pending;
  };

  it('тип и размер оставляют только файлы', async () => {
    const result = await run('/home/demo/Загрузки', { kind: 'files', minSize: 10 * 1024 * 1024 });

    expect(result.hits.map((hit) => hit.name)).toEqual(['filer-prototype.zip', 'Образ.dmg']);
    expect(result.hits.every((hit) => !hit.isDir)).toBe(true);
  });

  it('каталог вне окна размера, а спуск от типа не зависит', async () => {
    const result = await run('/home/demo/Проекты/Filer', { kind: 'files' }, 2);

    expect(result.hits.every((hit) => !hit.isDir)).toBe(true);
    // Ветки `src` и `src-tauri` не попали в список, но в них спустились:
    // фильтр строк и фильтр веток — разные вещи.
    expect(result.hits.some((hit) => hit.depth === 1 && hit.parent === 'src')).toBe(true);
  });

  it('исключающая маска режет ветку, а не только строку', async () => {
    const result = await run('/home/demo/Проекты/Filer', { excludeDirs: ['node_modules', 'landing'] }, 2);

    expect([...result.hits.filter((hit) => hit.depth === 0).map((hit) => hit.name)].sort()).toEqual([
      'README.md',
      'package.json',
      'src',
      'src-tauri',
      'vite.config.ts',
    ]);
    const parents = [...new Set(result.hits.filter((hit) => hit.depth === 1).map((hit) => hit.parent))];
    expect(parents.sort()).toEqual(['src', 'src-tauri']);
  });

  it('граница «изменён до» сравнивается с меткой правки', async () => {
    const result = await run('/home/demo/Загрузки', {
      kind: 'files',
      modifiedBefore: Date.now() - 10_000_000,
    });

    expect(result.hits.map((hit) => hit.name)).toEqual(['Образ.dmg']);
  });

  it('пустые каталоги: синтетическое дерево не пустует', async () => {
    const result = await run('/home/demo/Проекты/Filer', { emptyDirsOnly: true });

    expect(result.hits).toEqual([]);
    expect(result.scanned).toBe(6);
  });
});

describe('стартовый осмотр остатков прерванных задач', () => {
  it('молчит, если временных файлов нет', () => {
    expect(leftoverSummary([])).toBe('');
  });

  it('называет первые три пути и сворачивает остальные в счётчик', () => {
    const found = [
      'D:/a/.filer-stage-1-aa-0',
      'D:/a/.filer-stage-1-aa-1',
      'D:/a/.filer-sync-1-2-3.tar',
      'D:/a/.filer-merge-backup-1-bb',
      'D:/a/.filer-merge-error-1',
    ];
    const summary = leftoverSummary(found);
    expect(summary).toContain('найдено 5');
    expect(summary).toContain(found[2] ?? '');
    expect(summary).not.toContain(found[3] ?? '');
    expect(summary).toContain('и ещё 2');
  });

  it('без файлового бэкенда не обращается к IPC', async () => {
    await expect(findLeftoverArtifacts(['D:/a'])).resolves.toEqual([]);
  });

  // Панель подписывается на прогресс и зовёт отмену до проверки окружения: если
  // в демо-режиме эти вызовы бросят исключение, превью приложения упадёт вместо
  // спокойной работы без Rust.
  it('в демо-режиме отмена ничего не находит, а подписка сразу отдаёт отписку', async () => {
    await expect(cancelRemoteListing('Левая панель-1')).resolves.toBe(false);
    await expect(cancelRemoteListing('')).resolves.toBe(false);
    const unsubscribe = await subscribeToListingProgress(() => {
      throw new Error('в демо-режиме событий прогресса не бывает');
    });
    expect(unsubscribe()).toBeUndefined();
  });
});

// Адрес `macmini:` — не путь, а вход по одному хосту: бэкенд листинга отвечает
// корректно, но панель без настоящего домашнего пути теряет «Наверх», метку
// вкладки и содержательную закладку. Разбор проверяется здесь, сборка пути из
// ответа — тоже; живой `pwd` покрывает удалённый тест `remote_home`.
describe('вход по одному хосту', () => {
  it('узнаёт адрес без каталога и не трогает путь с каталогом', () => {
    expect(hostOnlyEntry('macmini:')).toBe('macmini');
    expect(hostOnlyEntry('user@macmini:')).toBe('user@macmini');
    expect(hostOnlyEntry('macmini:/tmp')).toBeNull();
    expect(hostOnlyEntry('macmini:/')).toBeNull();
    expect(hostOnlyEntry('macmini')).toBeNull();
    expect(hostOnlyEntry('C:')).toBeNull();
    expect(hostOnlyEntry('C:\\Users')).toBeNull();
    expect(hostOnlyEntry('/tmp/backups:2026')).toBeNull();
  });

  it('в демо-режиме собирает адрес с домашним каталогом', async () => {
    vi.useFakeTimers();
    const pending = remoteHomePath('macmini');
    await vi.advanceTimersByTimeAsync(60);
    const resolved = await pending;
    vi.useRealTimers();
    expect(resolved).toBe('macmini:/home/demo');
    expect(hostOnlyEntry(resolved)).toBeNull();
  });
});

describe('дерево каталогов через IPC (TC 2.9)', () => {
  // Форма ответа `tree.rs`: узел назван и своим путём, и реальным — по нему
  // дерево опознаёт симлинк-петлю.
  const level = { path: '/tmp/дерево', canonical: '/tmp/дерево', dirs: [], total: 0, truncated: false, hiddenSkipped: 0 };

  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset().mockResolvedValue(level);
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('уровень читается командой с путём и галкой скрытых', async () => {
    await expect(treeChildren('C:\\Temp\\дерево', true)).resolves.toEqual(level);
    expect(invoked).toHaveBeenCalledWith('tree_children', { path: 'C:\\Temp\\дерево', showHidden: true });
  });

  it('без Tauri дерево отказывает, а не возвращает пустой список', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(treeChildren('/tmp/дерево', false)).rejects.toThrow('дерево каталогов недоступно');
    expect(invoked).not.toHaveBeenCalled();
  });
});

describe('запуск редактора с своей программой, TC 3.5 шаг 1', () => {
  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('своя программа уходит командой вместе с путём', async () => {
    await openInEditor('/tmp/home/а.txt', 'notepad2.exe');
    expect(invoked).toHaveBeenCalledWith('open_editor', {
      path: '/tmp/home/а.txt',
      program: 'notepad2.exe',
    });
  });

  it('пустое и пробельное значение оставляют выбор редакции самой ОС', async () => {
    await openInEditor('/tmp/home/а.txt');
    await openInEditor('/tmp/home/б.txt', '   ');
    expect(invoked.mock.calls.map((call) => call[1])).toEqual([
      { path: '/tmp/home/а.txt', program: null },
      { path: '/tmp/home/б.txt', program: null },
    ]);
  });

  it('обёртка чистит значение, а не отправляет его как есть', async () => {
    await openInEditor('/tmp/home/в.txt', '  micro  ');
    expect(invoked).toHaveBeenCalledWith('open_editor', {
      path: '/tmp/home/в.txt',
      program: 'micro',
    });
  });

  it('без Tauri правка отказывает, не дёргая IPC', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(openInEditor('/tmp/home/а.txt', 'micro')).rejects.toThrow(
      'В демо-режиме редактор недоступен',
    );
    expect(invoked).not.toHaveBeenCalled();
  });
});

// WINSCP 1.7: обёртка внешнего клиента — только вызов, но именно здесь имя команды и ключи
// аргументов сходятся со стороной площадки. Разошедшись, они дали бы отказ разбора вместо
// доменной ошибки, и увидел бы это только живой GUI.
describe('запуск внешнего SSH-клиента по плану настройки', () => {
  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('путь, программа и аргументы уходят одним вызовом', async () => {
    await openSshClient('macmini:/tmp/x', 'putty.exe', ['-load', 'macmini']);
    expect(invoked).toHaveBeenCalledWith('open_ssh_client', {
      path: 'macmini:/tmp/x',
      program: 'putty.exe',
      args: ['-load', 'macmini'],
    });
  });

  it('пустая программа передаётся как есть — её читает сторона площадки', async () => {
    await openSshClient('macmini:', '', []);
    expect(invoked).toHaveBeenCalledWith('open_ssh_client', {
      path: 'macmini:',
      program: '',
      args: [],
    });
  });

  it('без Tauri внешний клиент отказывает, не дёргая IPC', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(openSshClient('macmini:/tmp/x', 'putty.exe', ['-load', 'macmini'])).rejects.toThrow(
      'В демо-режиме внешний клиент недоступен',
    );
    expect(invoked).not.toHaveBeenCalled();
  });
});

/// Открытие ссылки командой ОС (#253 (д), шаг 2). Ответ системы возвращается строкой:
/// окно показывает именно её, и обёртка не имеет права её выбросить.
describe('передача ссылки системе', () => {
  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset().mockResolvedValue('Адрес передан браузеру по умолчанию: https://e.ru/x');
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('адрес уходит командой под своим именем', async () => {
    await expect(openLink('https://e.ru/x?a=1&b=2')).resolves.toBe(
      'Адрес передан браузеру по умолчанию: https://e.ru/x',
    );
    expect(invoked).toHaveBeenCalledWith('open_link', { url: 'https://e.ru/x?a=1&b=2' });
  });

  it('почтовый адрес уходит той же командой', async () => {
    invoked.mockResolvedValueOnce('Адрес передан почтовой программе: mailto:a@b.c');
    await expect(openLink('mailto:a@b.c')).resolves.toBe('Адрес передан почтовой программе: mailto:a@b.c');
    expect(invoked).toHaveBeenCalledWith('open_link', { url: 'mailto:a@b.c' });
  });

  it('отказ команды поднимается вверх, а не гаснет', async () => {
    invoked.mockRejectedValueOnce('Схема ftp: окном не запускается — разрешены сайт и почта');
    await expect(openLink('ftp://e.ru/x')).rejects.toBe(
      'Схема ftp: окном не запускается — разрешены сайт и почта',
    );
  });

  it('без Tauri ссылка отказывает, не дёргая IPC', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(openLink('https://e.ru/x')).rejects.toThrow('В демо-режиме адрес системе не передаётся');
    expect(invoked).not.toHaveBeenCalled();
  });
});

describe('сверка объекта после правки (TC 3.3, шаг 2)', () => {
  // Форма ответа `refresh_object`: тот же `FileEntry`, что и в списке, иначе
  // панель сравнит поле с `undefined` и обновит строку без изменения данных.
  const stamp = {
    name: 'а.txt',
    path: '/tmp/home/а.txt',
    isDir: false,
    size: 42,
    modified: 7,
    readOnly: false,
    hidden: false,
    extension: 'txt',
    unavailable: false,
  };

  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset().mockResolvedValue(stamp);
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('снимок читается командой с путём объекта', async () => {
    await expect(refreshObject('/tmp/home/а.txt')).resolves.toEqual(stamp);
    expect(invoked).toHaveBeenCalledWith('refresh_object', { path: '/tmp/home/а.txt' });
  });

  it('в демо-режиме сверка отвечает null и не трогает IPC', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    // Отказ вместо `null` выглядел бы в журнале как несостоявшаяся правка, а
    // вызов IPC в превью повис бы надолго.
    await expect(refreshObject('/tmp/home/а.txt')).resolves.toBeNull();
    expect(invoked).not.toHaveBeenCalled();
  });
});

describe('байты объекта для просмотрщика (TC 3.1, шаг 1)', () => {
  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('сырое тело становится байтами, а не списком чисел', async () => {
    invoked.mockResolvedValue(new Uint8Array([0xef, 0xf0, 0xe8]).buffer);
    await expect(readPreviewBytes('/tmp/home/а.txt')).resolves.toEqual(new Uint8Array([0xef, 0xf0, 0xe8]));
    expect(invoked).toHaveBeenCalledWith('preview_object', { path: '/tmp/home/а.txt', maxBytes: undefined });
  });

  // snake_case в теле доехал бы как `undefined`, лимит схлопнулся бы в общий потолок,
  // и окно молча читало бы две МиБ вместо запрошенного префикса.
  it('префикс запрашивается именем maxBytes', async () => {
    invoked.mockResolvedValue(new Uint8Array([1, 2]).buffer);
    await readPreviewBytes('/tmp/home/б.bin', 2);
    expect(invoked).toHaveBeenCalledWith('preview_object', { path: '/tmp/home/б.bin', maxBytes: 2 });
  });

  it('в демо-режиме просмотр отказывает, а не показывает пустой файл', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(readPreviewBytes('/tmp/home/а.txt')).rejects.toThrow('В демо-режиме просмотр объекта недоступен');
    expect(invoked).not.toHaveBeenCalled();
  });
});

describe('окно байт для догрузки (TC 3.1, #253 (б), шаг 1)', () => {
  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('смещение и потолок уходят в тело своими именами', async () => {
    invoked.mockResolvedValue(new Uint8Array([3, 4]).buffer);
    await expect(readPreviewBytes('/tmp/home/в.log', 1024, 2048)).resolves.toEqual(new Uint8Array([3, 4]));
    expect(JSON.stringify(invoked.mock.calls[0][1]))
      .toBe('{"path":"/tmp/home/в.log","maxBytes":1024,"offset":2048}');
  });

  it('чтение без смещения просит префикс, а не нулевое окно', async () => {
    invoked.mockResolvedValue(new Uint8Array([1, 2]).buffer);
    await readPreviewBytes('/tmp/home/г.txt', 4096);
    expect(invoked).toHaveBeenCalledWith('preview_object', {
      path: '/tmp/home/г.txt', maxBytes: 4096, offset: undefined,
    });
    expect(JSON.stringify(invoked.mock.calls[0][1]))
      .toBe('{"path":"/tmp/home/г.txt","maxBytes":4096}');
  });

  it('нулевое смещение неотличимо от чтения без смещения', async () => {
    invoked.mockResolvedValue(new Uint8Array([1, 2]).buffer);
    await readPreviewBytes('/tmp/home/д.txt', 4096, 0);
    expect(invoked).toHaveBeenCalledWith('preview_object', {
      path: '/tmp/home/д.txt', maxBytes: 4096, offset: 0,
    });
  });

  it('в демо-режиме догрузка отказывает тем же текстом, что и первое чтение', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(readPreviewBytes('/tmp/home/а.txt', 1024, 1024))
      .rejects.toThrow('В демо-режиме просмотр объекта недоступен');
    expect(invoked).not.toHaveBeenCalled();
  });
});

describe('строка панели: запуск и снятие (TC 3.7, #255 (в))', () => {
  const outcome = {
    exit: 0,
    output: '',
    truncated: false,
    timedOut: false,
    cancelled: false,
    lossy: false,
    durationMs: 4,
    directory: null,
  };

  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset().mockResolvedValue(outcome);
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('запуск передаёт каталог, строку и ключ снятия', async () => {
    await expect(runCommandLine('/tmp/home', 'dir', 'cmd-157-а')).resolves.toEqual(outcome);
    expect(invoked).toHaveBeenCalledWith('run_command_line', {
      dir: '/tmp/home', line: 'dir', requestId: 'cmd-157-а',
    });
  });

  it('запуск без ключа остаётся без канала отмены', async () => {
    await runCommandLine('/tmp/home', 'dir');
    expect(invoked).toHaveBeenCalledWith('run_command_line', {
      dir: '/tmp/home', line: 'dir', requestId: '',
    });
  });

  it('в демо-режиме запуск отказывает, а не изображает вывод', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(runCommandLine('/tmp/home', 'dir', 'cmd-157-б')).rejects.toThrow('В демо-режиме командная строка отключена');
    expect(invoked).not.toHaveBeenCalled();
  });

  it('снятие идёт своей командой с тем же id', async () => {
    invoked.mockResolvedValue(true);
    await expect(cancelCommandLine('cmd-157-в')).resolves.toBe(true);
    expect(invoked).toHaveBeenCalledWith('cancel_command_line', { requestId: 'cmd-157-в' });
  });

  it('пустой ключ не отправляется в оболочку', async () => {
    await expect(cancelCommandLine('')).resolves.toBe(false);
    expect(invoked).not.toHaveBeenCalled();
  });

  it('в демо-режиме снятие отвечает ложью, а не броском', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(cancelCommandLine('cmd-157-г')).resolves.toBe(false);
    expect(invoked).not.toHaveBeenCalled();
  });
});

// Строка 3.7 (заказ 07.12): «Закрыть» с напечатанной `Alt+F4`. В демо-режиме вызов обязан
// отказать названной причиной, иначе пункт меню молчал бы, а пользователь ждал закрытия.
describe('закрытие окна приложения (строка 3.7)', () => {
  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    windowClose.mockReset();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('собранное приложение просит оболочку закрыть окно', async () => {
    await closeAppWindow();
    expect(windowClose).toHaveBeenCalledTimes(1);
  });

  it('отказ оболочки доходит вызывающему, а не гаснет', async () => {
    windowClose.mockRejectedValue(new Error('окно занято'));
    await expect(closeAppWindow()).rejects.toThrow('окно занято');
  });

  it('в демо-режиме вызов отказывает названной причиной', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(closeAppWindow()).rejects.toThrow('окно приложения недоступно');
    expect(windowClose).not.toHaveBeenCalled();
  });
});

// TC 3.12, #333 (а): подтверждение выхода. У убитого процесса окна нет ответа, по которому
// сверились бы числа, поэтому проверка видит обращение к оболочке и решение слушателя.
describe('уничтожение окна и слушатель закрытия (TC 3.12, #333 (а))', () => {
  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    windowClose.mockReset();
    windowDestroy.mockReset();
    onCloseRequested.mockReset().mockResolvedValue(windowUnlisten);
    windowUnlisten.mockReset();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('уничтожение просит оболочку закрыть окно без запроса на закрытие', async () => {
    await destroyAppWindow();
    expect(windowDestroy).toHaveBeenCalledTimes(1);
    expect(windowClose).not.toHaveBeenCalled();
  });

  it('отказ в уничтожении окна в демо-режиме назван причиной', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(destroyAppWindow()).rejects.toThrow('окно приложения недоступно');
    expect(windowDestroy).not.toHaveBeenCalled();
  });

  it('слушатель снимает закрытие, когда страж отвечает „да“', async () => {
    await onAppCloseRequested(() => true);
    expect(onCloseRequested).toHaveBeenCalledTimes(1);
    const handler = onCloseRequested.mock.calls[0][0] as (event: { preventDefault: () => void }) => void;
    const preventDefault = vi.fn();
    handler({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it('слушатель оставляет закрытие, когда страж отвечает „нет“', async () => {
    await onAppCloseRequested(() => false);
    const handler = onCloseRequested.mock.calls[0][0] as (event: { preventDefault: () => void }) => void;
    const preventDefault = vi.fn();
    handler({ preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('отписка возвращается оболочке как есть', async () => {
    const unsubscribe = await onAppCloseRequested(() => false);
    unsubscribe();
    expect(windowUnlisten).toHaveBeenCalledTimes(1);
  });

  it('в демо-режиме слушатель пустой и оболочку не трогает', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    const unsubscribe = await onAppCloseRequested(() => true);
    expect(onCloseRequested).not.toHaveBeenCalled();
    expect(() => unsubscribe()).not.toThrow();
  });
});

/// Шаг #331 (а) (Этап 186): занятость каталога под курсором дока. Имена аргументов —
/// контракт с `src-tauri/src/capacity.rs`: `request_id` в теле доехал бы как `undefined`,
/// обход не зарегистрировался бы, и снятие на шаге курсора молча вернуло бы `false`.
describe('занятость каталога (TC 3.2, #331 (а))', () => {
  const answer = {
    path: '/tmp/src', bytes: 40, files: 2, dirs: 1, scanned: 3,
    incomplete: false, cancelled: false, error: null,
  };

  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('обход идёт своей командой и своими именами аргументов', async () => {
    invoked.mockResolvedValue(answer);
    await expect(directoryFootprint('/tmp/src', 'qv-fp-1')).resolves.toEqual(answer);
    expect(JSON.stringify(invoked.mock.calls[0])).toBe(
      '["directory_footprint",{"path":"/tmp/src","requestId":"qv-fp-1"}]',
    );
  });

  it('снятие передаёт id своей формой', async () => {
    invoked.mockResolvedValue(true);
    await expect(cancelDirectoryFootprint('qv-fp-1')).resolves.toBe(true);
    expect(invoked).toHaveBeenCalledWith('cancel_directory_footprint', { requestId: 'qv-fp-1' });
  });

  it('пустой id не улетает в бэкенд: под ним обход не регистрируется', async () => {
    await expect(cancelDirectoryFootprint('')).resolves.toBe(false);
    expect(invoked).not.toHaveBeenCalled();
  });

  it('в демо-режиме обход отказывает, а не показывает нули', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(directoryFootprint('/tmp/src', 'qv-fp-1'))
      .rejects.toThrow('В демо-режиме занятое место каталога не измеряется');
    await expect(cancelDirectoryFootprint('qv-fp-1')).resolves.toBe(false);
    expect(invoked).not.toHaveBeenCalled();
  });
});

/// TC 1.11 (`Ctrl+L`): обход выделения — отдельная команда со своим потоком строк.
/// Имена аргументов читаются литералами целиком: контракт с `src-tauri/src/capacity.rs`
/// нельзя сверить с тем же слоем, который он описывает.
describe('подсчёт занятого места выделения через IPC (TC 1.11)', () => {
  const answer = {
    requestId: 'space-1', rows: [], bytes: 0, files: 0, dirs: 0,
    scanned: 0, incomplete: false, cancelled: false, skipped: 0,
  };

  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset();
    listened.mockReset().mockResolvedValue(streamUnlisten);
    streamUnlisten.mockReset();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('выделение считается своей командой и своими именами аргументов', async () => {
    invoked.mockResolvedValue(answer);
    await expect(selectionFootprint(['/tmp/src/docs', '/tmp/src/media'], 'space-1')).resolves.toEqual(answer);
    expect(JSON.stringify(invoked.mock.calls[0])).toBe(
      '["selection_footprint",{"paths":["/tmp/src/docs","/tmp/src/media"],"requestId":"space-1"}]',
    );
  });

  it('снятие выделения передаёт id своей формой', async () => {
    invoked.mockResolvedValue(true);
    await expect(cancelSelectionFootprint('space-1')).resolves.toBe(true);
    expect(invoked).toHaveBeenCalledWith('cancel_selection_footprint', { requestId: 'space-1' });
  });

  it('пустой id снятия не уходит в бэкенд: обход выделения под ним не регистрировался', async () => {
    await expect(cancelSelectionFootprint('')).resolves.toBe(false);
    expect(invoked).not.toHaveBeenCalled();
  });

  it('подписка берёт имя потока целиком и отдаёт отписку слушателя', async () => {
    const seen: unknown[] = [];
    const unsubscribe = await subscribeToSpaceProgress((event) => { seen.push(event); });
    expect(listened).toHaveBeenCalledTimes(1);
    expect(listened.mock.calls[0][0]).toBe('space://progress');
    // Обработчик моста получает конверт события, а слой читает тело: без распаковки
    // `payload` в список лег бы `{ event, payload }` вместо строки обхода.
    (listened.mock.calls[0][1] as (envelope: unknown) => void)({
      payload: { requestId: 'space-1', row: { path: '/tmp/src/docs' }, index: 0, remaining: 1 },
    });
    expect(seen).toEqual([{ requestId: 'space-1', row: { path: '/tmp/src/docs' }, index: 0, remaining: 1 }]);
    expect(streamUnlisten).not.toHaveBeenCalled();
    unsubscribe();
    expect(streamUnlisten).toHaveBeenCalledTimes(1);
  });

  it('в демо-режиме обход отказывает, а подписка ничего не слушает', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(selectionFootprint(['/tmp/src/docs'], 'space-1'))
      .rejects.toThrow('В демо-режиме занятое место выделения не измеряется');
    await expect(cancelSelectionFootprint('space-1')).resolves.toBe(false);
    const unsubscribe = await subscribeToSpaceProgress(() => {
      throw new Error('в демо-режиме событий подсчёта не бывает');
    });
    expect(unsubscribe()).toBeUndefined();
    expect(listened).not.toHaveBeenCalled();
    expect(invoked).not.toHaveBeenCalled();
  });
});

/// TC 1.12 («Проверить контрольные суммы…»): сверка списка — своя команда, своё снятие и
/// свой поток строк. Имена аргументов приписаны литералами целиком: контракт с
/// `src-tauri/src/checksums.rs` нельзя сверять со слоем, который его же и описывает
/// (класс Этапа 201, мутанты r14–r19).
describe('сверка контрольных сумм через IPC (TC 1.12)', () => {
  const entries = [
    { name: 'a.txt', path: '/tmp/pkg/a.txt', digest: '4a3f1b2c', algorithm: 'crc32' },
  ];
  const answer = {
    requestId: 'verify-1',
    rows: [{ name: 'a.txt', path: '/tmp/pkg/a.txt', digest: '4a3f1b2c', algorithm: 'crc32',
      state: 'ok', actual: null, message: null }],
    ok: 1, failed: 0, missing: 0, errored: 0, cancelled: false,
  };

  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset();
    listened.mockReset().mockResolvedValue(streamUnlisten);
    streamUnlisten.mockReset();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('список сумм сверяется своей командой и своими именами аргументов', async () => {
    invoked.mockResolvedValue(answer);
    await expect(verifyChecksums(entries, 'verify-1')).resolves.toEqual(answer);
    expect(JSON.stringify(invoked.mock.calls[0])).toBe(
      '["verify_checksums",{"entries":[{"name":"a.txt","path":"/tmp/pkg/a.txt",' +
      '"digest":"4a3f1b2c","algorithm":"crc32"}],"requestId":"verify-1"}]',
    );
  });

  it('снятие сверки передаёт id своей формой', async () => {
    invoked.mockResolvedValue(true);
    await expect(cancelVerifyChecksums('verify-1')).resolves.toBe(true);
    expect(invoked).toHaveBeenCalledWith('cancel_verify_checksums', { requestId: 'verify-1' });
  });

  it('пустой id снятия не уходит в бэкенд: сверка под ним не регистрировалась', async () => {
    await expect(cancelVerifyChecksums('')).resolves.toBe(false);
    expect(invoked).not.toHaveBeenCalled();
  });

  it('подписка сверки берёт имя потока целиком и отдаёт отписку слушателя', async () => {
    const seen: unknown[] = [];
    const unsubscribe = await subscribeToVerifyProgress((event) => { seen.push(event); });
    expect(listened).toHaveBeenCalledTimes(1);
    expect(listened.mock.calls[0][0]).toBe('verify://progress');
    // Мост получает конверт события, а панель читает тело: без распаковки `payload` в список
    // лёг бы `{ event, payload }` вместо строки сверки, и строка не закрылась бы никогда.
    (listened.mock.calls[0][1] as (envelope: unknown) => void)({
      payload: { requestId: 'verify-1', row: entries[0], index: 0, remaining: 0 },
    });
    expect(seen).toEqual([{ requestId: 'verify-1', row: entries[0], index: 0, remaining: 0 }]);
    expect(streamUnlisten).not.toHaveBeenCalled();
    unsubscribe();
    expect(streamUnlisten).toHaveBeenCalledTimes(1);
  });

  it('в демо-режиме сверка отказывает, а подписка ничего не слушает', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(verifyChecksums(entries, 'verify-1'))
      .rejects.toThrow('В демо-режиме сверка контрольных сумм недоступна');
    await expect(cancelVerifyChecksums('verify-1')).resolves.toBe(false);
    const unsubscribe = await subscribeToVerifyProgress(() => {
      throw new Error('в демо-режиме событий сверки не бывает');
    });
    expect(unsubscribe()).toBeUndefined();
    expect(listened).not.toHaveBeenCalled();
    expect(invoked).not.toHaveBeenCalled();
  });
});

/// TC 1.12 («Создать списки сумм…»): расчёт, его снятие, поток строк и запись файла —
/// четыре отдельных вызова моста. Имена приписаны литералами целиком: сверка с тем же
/// слоем, который их задаёт, мутант не ловит (класс Этапа 201, мутанты r14–r19).
describe('расчёт и запись списка сумм через IPC (TC 1.12, #343)', () => {
  const entries = [
    { name: 'a.txt', path: '/tmp/pkg/a.txt', algorithm: 'md5' },
  ];
  const answer = {
    requestId: 'build-1',
    rows: [{ path: '/tmp/pkg/a.txt', name: 'a.txt', digest: 'd41d8cd98f00b204e9800998ecf8427e', error: null }],
    counted: 1,
    errored: 0,
    cancelled: false,
  };

  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoked.mockReset();
    listened.mockReset().mockResolvedValue(streamUnlisten);
    streamUnlisten.mockReset();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('расчёт идёт своей командой и своими именами аргументов', async () => {
    invoked.mockResolvedValue(answer);
    await expect(buildChecksumLists(entries, 'build-1')).resolves.toEqual(answer);
    expect(JSON.stringify(invoked.mock.calls[0])).toBe(
      '["build_checksum_lists",{"entries":[{"name":"a.txt","path":"/tmp/pkg/a.txt",' +
      '"algorithm":"md5"}],"requestId":"build-1"}]',
    );
  });

  it('снятие расчёта передаёт id своей формой', async () => {
    invoked.mockResolvedValue(true);
    await expect(cancelBuildChecksumLists('build-1')).resolves.toBe(true);
    expect(invoked).toHaveBeenCalledWith('cancel_build_checksum_lists', { requestId: 'build-1' });
  });

  it('пустой id снятия расчёта не уходит в бэкенд', async () => {
    await expect(cancelBuildChecksumLists('')).resolves.toBe(false);
    expect(invoked).not.toHaveBeenCalled();
  });

  it('подписка расчёта берёт имя потока целиком и отдаёт отписку слушателя', async () => {
    const seen: unknown[] = [];
    const unsubscribe = await subscribeToBuildProgress((event) => { seen.push(event); });
    expect(listened).toHaveBeenCalledTimes(1);
    expect(listened.mock.calls[0][0]).toBe('build://progress');
    // Мост даёт конверт события: без распаковки `payload` строка расчёта не закрылась бы.
    (listened.mock.calls[0][1] as (envelope: unknown) => void)({
      payload: { requestId: 'build-1', row: answer.rows[0], index: 0, remaining: 2 },
    });
    expect(seen).toEqual([{ requestId: 'build-1', row: answer.rows[0], index: 0, remaining: 2 }]);
    expect(streamUnlisten).not.toHaveBeenCalled();
    unsubscribe();
    expect(streamUnlisten).toHaveBeenCalledTimes(1);
  });

  it('запись списка передаёт путь, текст и согласие целиком', async () => {
    invoked.mockResolvedValue(48);
    await expect(saveChecksumList('/tmp/pkg.md5', 'a\nb\n', true)).resolves.toBe(48);
    expect(JSON.stringify(invoked.mock.calls[0])).toBe(
      '["save_checksum_list",{"path":"/tmp/pkg.md5","text":"a\\nb\\n","overwrite":true}]',
    );
  });

  it('в демо-режиме расчёт и запись списка отказывают, а подписка ничего не слушает', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(buildChecksumLists(entries, 'build-1'))
      .rejects.toThrow('В демо-режиме расчёт контрольных сумм недоступен');
    await expect(saveChecksumList('/tmp/pkg.md5', 'a\n', false))
      .rejects.toThrow('В демо-режиме запись списка недоступна');
    await expect(cancelBuildChecksumLists('build-1')).resolves.toBe(false);
    const unsubscribe = await subscribeToBuildProgress(() => {
      throw new Error('в демо-режиме событий расчёта не бывает');
    });
    expect(unsubscribe()).toBeUndefined();
    expect(listened).not.toHaveBeenCalled();
    expect(invoked).not.toHaveBeenCalled();
  });
});

// Строка 3.2, шаг #331 (г) (Этап 193): снятие и установка кадра окна. Мост обязан отдавать
// физические пиксели (логические поплыли бы вместе с `scaleFactor` между запусками) и
// называть отказ, а не молчать: пользователь нажал «Сохранить положение окна» и ждёт числа.
describe('кадр окна приложения (строка 3.2, шаг #331 (г))', () => {
  const monitor = { position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 }, scaleFactor: 1.5 };

  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    frameState.position = { x: 120, y: 80 };
    frameState.size = { width: 1280, height: 800 };
    frameState.maximized = false;
    frameState.monitor = monitor;
    frameCalls.length = 0;
    frameApplied.size = null;
    frameApplied.position = null;
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('снятие отдаёт геометрию и экран физическими пикселями', async () => {
    const frame = await captureWindowFrame();
    expect(frame).toEqual({
      geometry: { x: 120, y: 80, width: 1280, height: 800, maximized: false },
      monitor: { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1.5 },
    });
  });

  it('снятие несёт и развёрнутое состояние окна', async () => {
    frameState.maximized = true;
    const frame = await captureWindowFrame();
    expect(frame?.geometry.maximized).toBe(true);
  });

  it('снятие без монитора отвечает пустотой, а не нулями', async () => {
    frameState.monitor = null;
    expect(await captureWindowFrame()).toBeNull();
    expect(frameCalls).toContain('currentMonitor');
  });

  it('в демо-режиме снятие не трогает оболочку', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    expect(await captureWindowFrame()).toBeNull();
    expect(frameCalls).toEqual([]);
  });

  it('установка ставит размер раньше позиции', async () => {
    await applyWindowFrame({ x: 300, y: 200, width: 1024, height: 768, maximized: false });
    expect(frameCalls.indexOf('setSize')).toBeLessThan(frameCalls.indexOf('setPosition'));
    expect(frameApplied.size).toEqual({ kind: 'size', width: 1024, height: 768 });
    expect(frameApplied.position).toEqual({ kind: 'position', x: 300, y: 200 });
  });

  it('установка не трогает развёрнутость, когда она совпадает', async () => {
    await applyWindowFrame({ x: 300, y: 200, width: 1024, height: 768, maximized: false });
    expect(frameCalls).not.toContain('maximize');
    expect(frameCalls).not.toContain('unmaximize');
  });

  it('установка разворачивает окно по развёрнутой записи', async () => {
    await applyWindowFrame({ x: 300, y: 200, width: 1024, height: 768, maximized: true });
    expect(frameCalls).toContain('maximize');
    expect(frameCalls).not.toContain('unmaximize');
  });

  it('установка сворачивает развёрнутое окно по записи о нормальном размере', async () => {
    frameState.maximized = true;
    await applyWindowFrame({ x: 300, y: 200, width: 1024, height: 768, maximized: false });
    expect(frameCalls).toContain('unmaximize');
    expect(frameCalls).not.toContain('maximize');
  });

  it('в демо-режиме установка отказывает названной причиной', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(applyWindowFrame({ x: 1, y: 2, width: 1024, height: 768, maximized: false }))
      .rejects.toThrow('окно приложения недоступно');
    expect(frameCalls).toEqual([]);
  });
});

// WINSCP 1.5 (донорское «Go To» → Root Directory): корень считается по форме пути, а не по
// разделителю — иначе на Windows пункт вёл бы на диск `C:`, а на SSH — в каталог пользователя.
describe('корень пути и хост удалённого пути (WINSCP 1.5)', () => {
  it('отдаёт корень для каждой формы пути', () => {
    expect(rootDirectory('/tmp/src/tree')).toBe('/');
    expect(rootDirectory('C:\\Users\\a\\Docs')).toBe('C:\\');
    expect(rootDirectory('D:\\архив')).toBe('D:\\');
    expect(rootDirectory('\\\\file\\share\\2026\\dek')).toBe('\\\\file\\share');
    expect(rootDirectory('macmini:/tmp/filer-x-check')).toBe('macmini:/');
    expect(rootDirectory('user@macmini:/tmp')).toBe('user@macmini:/');
  });

  it('отказывается там, где идти некуда', () => {
    expect(rootDirectory('')).toBeNull();
    expect(rootDirectory('   ')).toBeNull();
    expect(rootDirectory('/')).toBeNull();
    expect(rootDirectory('C:')).toBeNull();
    expect(rootDirectory('\\\\file\\share')).toBeNull();
    expect(rootDirectory('\\\\file')).toBeNull();
    expect(rootDirectory('macmini:/')).toBeNull();
    expect(rootDirectory('macmini://')).toBeNull();
  });

  it('голый вход в сервер считает домашним, а не корневым каталогом', () => {
    // `macmini:` — форма адреса, которой панель отвечает домашним каталогом сервера; её корень
    // существует отдельно, и отказ «уже корень» на ней был бы неправдой.
    expect(rootDirectory('macmini:')).toBe('macmini:/');
  });

  it('локальная строка с двоеточием в имени не уезжает в SSH', () => {
    expect(rootDirectory('/tmp/backups:2026/x')).toBe('/');
    expect(remoteHostOf('/tmp/backups:2026')).toBeNull();
    expect(remoteHostOf('C:\\Users')).toBeNull();
    expect(remoteHostOf('macmini:/tmp')).toBe('macmini');
    expect(remoteHostOf('user@macmini:/tmp')).toBe('user@macmini');
    expect(remoteHostOf('')).toBeNull();
  });
});
