import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelRemoteListing,
  expandSelection,
  findLeftoverArtifacts,
  hostOnlyEntry,
  leftoverSummary,
  listDirectory,
  remoteHomePath,
  subscribeToListingProgress,
} from './files';
import type { DirectoryQuery } from '../types';

const query: DirectoryQuery = {
  offset: 0,
  limit: 10,
  sort: 'name',
  direction: 'asc',
  query: '',
  showHidden: true,
};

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
