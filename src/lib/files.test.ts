import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expandSelection, listDirectory } from './files';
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
