import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListingProgress } from '../lib/files';
import { formatNumber } from '../lib/format';
import type { DirectoryPage, FileEntry } from '../types';
import { FilePanel } from './FilePanel';

const mocks = vi.hoisted(() => ({
  homeDirectory: vi.fn(),
  listDirectory: vi.fn(),
  parentDirectory: vi.fn(),
  isTauri: vi.fn(),
  cancelRemoteListing: vi.fn(),
  remoteHomePath: vi.fn(),
  subscribeToListingProgress: vi.fn(),
}));

vi.mock('../lib/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/files')>();
  return {
    ...actual,
    homeDirectory: mocks.homeDirectory,
    listDirectory: mocks.listDirectory,
    parentDirectory: mocks.parentDirectory,
    isTauri: mocks.isTauri,
    cancelRemoteListing: mocks.cancelRemoteListing,
    remoteHomePath: mocks.remoteHomePath,
    subscribeToListingProgress: mocks.subscribeToListingProgress,
  };
});

function entry(name: string): FileEntry {
  return {
    name,
    path: `/tmp/home/${name}`,
    isDir: false,
    size: 1,
    modified: 1,
    readOnly: false,
    hidden: false,
    extension: null,
    unavailable: false,
  };
}

function page(offset = 0, total = 401): DirectoryPage {
  return {
    entries: [entry(`file-${offset}`)],
    total,
    offset,
    limit: 200,
  };
}

function renderPanel(options: {
  initialPaths?: string[];
  initialActiveIndex?: number;
  onTabsChange?: (side: 'left' | 'right', tabs: { path: string; active: boolean }[]) => void;
  onTransferEntries?: (entries: FileEntry[], destination: string, move: boolean) => void;
} = {}) {
  const props = {
    side: 'left' as const,
    active: true,
    showHidden: true,
    onActivate: vi.fn(),
    onLog: vi.fn(),
    onOpenEntry: vi.fn(),
    onSelectionChange: vi.fn(),
    ...options,
  };
  return { ...render(<FilePanel {...props} />), props };
}

beforeEach(() => {
  mocks.homeDirectory.mockReset().mockResolvedValue('/tmp/home');
  mocks.parentDirectory.mockReset().mockResolvedValue('/tmp');
  mocks.listDirectory.mockReset().mockImplementation(async (_path, query) => page(query.offset));
  // Демо-режим по умолчанию: иначе проверка «отмены нет у локального запроса»
  // зависела бы от порядка тестов.
  mocks.isTauri.mockReset().mockReturnValue(false);
  mocks.cancelRemoteListing.mockReset().mockResolvedValue(true);
  // Обычных вызовов быть не должно: адрес с каталогом не отправляется за home.
  mocks.remoteHomePath.mockReset().mockImplementation(async (host: string) => `${host}:/Users/a`);
  mocks.subscribeToListingProgress.mockReset().mockResolvedValue(() => {});
});

describe('FilePanel', () => {
  it('при повторном открытии сразу показывает кэш и откладывает IPC-сверку', async () => {
    renderPanel();
    await screen.findByText('file-0');
    expect(mocks.listDirectory).toHaveBeenCalledOnce();
    mocks.listDirectory.mockClear();

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Путь' }), { key: 'Enter' });

    expect(screen.getByText('file-0')).toBeVisible();
    expect(mocks.listDirectory).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledOnce());
  });

  it('кнопка Обновить принудительно обходит кэш', async () => {
    renderPanel();
    await screen.findByText('file-0');
    mocks.listDirectory.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));

    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledOnce());
    expect(mocks.listDirectory.mock.calls[0]?.[1]).toMatchObject({ offset: 0, limit: 200 });
  });

  it('показывает прогресс удалённого обхода и снимает его по кнопке отмены', async () => {
    mocks.isTauri.mockReturnValue(true);
    // Счётчик событий держим в объекте, а не в переменной: замыкание из
    // mockImplementation присваивает поле, и TypeScript не сужает его до null.
    const sink: { handler?: (progress: ListingProgress) => void } = {};
    mocks.subscribeToListingProgress.mockImplementation(async (handler: (progress: ListingProgress) => void) => {
      sink.handler = handler;
      return () => {};
    });
    let requestId = '';
    mocks.listDirectory.mockImplementation(async (_path, _query, id: string) => {
      requestId = id;
      return new Promise<DirectoryPage>(() => {});
    });

    renderPanel({ initialPaths: ['macmini:/tmp/filer-x-check'] });
    const cancel = await screen.findByRole('button', { name: 'Отмена' });
    const chipText = () => cancel.parentElement?.textContent ?? '';
    // Id выдаёт только отменяемый удалённый запрос: по нему панель сверяет
    // прогресс и его же передаёт в cancel_remote_listing.
    expect(requestId).toBeTruthy();
    expect(mocks.listDirectory).toHaveBeenCalledWith(
      'macmini:/tmp/filer-x-check',
      expect.objectContaining({ offset: 0 }),
      requestId,
    );

    // Разряды форматуем тем же formatNumber: тонкий пробел невидим в исходнике,
    // и ожидаемая строка, переписанная вручную, ломалась бы при смене формата.
    act(() => sink.handler?.({ requestId: 'другой-запрос', path: 'macmini:/tmp/other', stage: 'metadata', scanned: 9_999, total: 10_000 }));
    expect(chipText()).toBe('ЗагрузкаОтмена');

    act(() => sink.handler?.({ requestId, path: 'macmini:/tmp/filer-x-check', stage: 'connect', scanned: 0, total: null }));
    // До прохода имён числа нет, и ноль в чипе выглядел бы как пустой каталог.
    expect(chipText()).toBe('Загрузка: подключениеОтмена');

    act(() => sink.handler?.({ requestId, path: 'macmini:/tmp/filer-x-check', stage: 'names', scanned: 5_000, total: null }));
    expect(chipText()).toContain(`Загрузка: имена ${formatNumber(5_000)}`);

    act(() => sink.handler?.({ requestId, path: 'macmini:/tmp/filer-x-check', stage: 'metadata', scanned: 4_000, total: 5_000 }));
    expect(chipText()).toContain(`Загрузка: метаданные ${formatNumber(4_000)} / ${formatNumber(5_000)}`);

    fireEvent.click(cancel);
    expect(mocks.cancelRemoteListing).toHaveBeenCalledWith(requestId);
  });

  it('отменённый листинг уходит в журнал предупреждением и не красит панель', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.listDirectory.mockRejectedValue(new Error('Удалённый листинг отменён'));
    const { props } = renderPanel({ initialPaths: ['macmini:/tmp/filer-x-check'] });

    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('листинг отменён'),
      'warning',
    ));
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('отменён'), 'error');
    expect(screen.queryByText('Удалённый листинг отменён')).toBeNull();
  });

  // `macmini:` — вход по одному хосту. Панель обязана перейти на настоящий
  // домашний путь: с пустой частью пути «Наверх» отсутствует, а вкладка и
  // закладка описывают способ подключения вместо каталога.
  it('заход по одному хосту раскрывает домашний каталог в адресной строке', async () => {
    mocks.isTauri.mockReturnValue(true);
    const { props } = renderPanel();
    await screen.findByText('file-0');
    mocks.remoteHomePath.mockResolvedValue('macmini:/Users/a');
    mocks.parentDirectory.mockResolvedValue('macmini:/Users');

    const pathInput = screen.getByRole('textbox', { name: 'Путь' });
    fireEvent.change(pathInput, { target: { value: 'macmini:' } });
    fireEvent.keyDown(pathInput, { key: 'Enter' });

    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('macmini:/Users/a'));
    expect(mocks.remoteHomePath).toHaveBeenCalledWith('macmini');
    expect(mocks.listDirectory).toHaveBeenCalledWith('macmini:/Users/a', expect.anything(), expect.any(String));
    expect(props.onLog).not.toHaveBeenCalledWith(expect.stringContaining('не определён'), 'warning');
  });

  // Отказ `remote_home` — не причина терять вход: листинг `macmini:` верен и без
  // отдельного `pwd`, поэтому идём по набранному адресу и честно предупреждаем.
  it('без домашнего каталога входит в host: и пишет предупреждение вместо ошибки', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.remoteHomePath.mockRejectedValue(new Error('SSH macmini: соединение не установлено'));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    const pathInput = screen.getByRole('textbox', { name: 'Путь' });
    fireEvent.change(pathInput, { target: { value: 'macmini:' } });
    fireEvent.keyDown(pathInput, { key: 'Enter' });

    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledWith('macmini:', expect.anything(), expect.any(String)));
    expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('домашний каталог macmini не определён'),
      'warning',
    );
    expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('macmini:');
    expect(screen.queryByText('SSH macmini: соединение не установлено')).toBeNull();
  });

  it('локальный листинг не предлагает отмену и идёт без id', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.listDirectory.mockImplementation(() => new Promise<DirectoryPage>(() => {}));

    renderPanel();
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalled());

    expect(mocks.listDirectory.mock.calls[0]?.[2]).toBe('');
    expect(screen.queryByRole('button', { name: 'Отмена' })).toBeNull();
  });

  it('переходит на следующую страницу большим каталогом через backend offset', async () => {
    renderPanel();
    await screen.findByText('file-0');

    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));

    await screen.findByText('file-200');
    expect(mocks.listDirectory).toHaveBeenLastCalledWith('/tmp/home', expect.objectContaining({ offset: 200 }), '');
  });

  it('Ctrl+A создаёт backend-скоуп всего каталога, а не только страницы', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });

    expect(screen.getByRole('option')).toHaveAttribute('aria-selected', 'true');
    expect(props.onLog).toHaveBeenCalledWith(expect.stringContaining('весь каталог'), 'info');
    expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      scope: { query: '', showHidden: true, total: 401 },
    }));

    fireEvent.click(screen.getByRole('option'));
    expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      scope: undefined,
    }));
  });

  it('после перезагрузки страницы убирает исчезнувшие пути из выделения', async () => {
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      ...page(query.offset, 401),
      entries: [entry('file-0'), entry('gone.txt')],
    }));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.click(screen.getByRole('option', { name: /gone\.txt/ }));
    await waitFor(() => expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      entries: [expect.objectContaining({ name: 'gone.txt' })],
    })));

    // Объект удалили вне панели: после «Обновить» он обязан выйти и из
    // выделения, и из кэша выбранных записей, иначе попадёт в следующую задачу.
    mocks.listDirectory.mockImplementation(async (_path, query) => ({
      ...page(query.offset, 400),
      entries: [entry('file-0')],
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));

    await waitFor(() => expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      entries: [],
    })));
    expect(screen.queryByRole('option', { name: /gone\.txt/ })).toBeNull();
  });

  it('обновляет счётчик backend-скоупа при фоновой сверке', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      scope: { query: '', showHidden: true, total: 401 },
    })));

    mocks.listDirectory.mockImplementation(async (_path, query) => page(query.offset, 250));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));

    await waitFor(() => expect(props.onSelectionChange).toHaveBeenLastCalledWith('left', expect.objectContaining({
      scope: { query: '', showHidden: true, total: 250 },
    })));
  });

  it('переходит назад и вперёд по истории активной вкладки', async () => {
    mocks.listDirectory.mockImplementation(async (path) => ({ ...page(0, 1), entries: [entry(path.split('/').at(-1) || 'home')] }));
    renderPanel();
    const pathInput = screen.getByRole('textbox', { name: 'Путь' });
    await screen.findByText('home');
    expect(screen.getByRole('button', { name: 'Назад' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Вперёд' })).toBeDisabled();

    fireEvent.focus(pathInput);
    fireEvent.change(pathInput, { target: { value: '/tmp/a' } });
    await waitFor(() => expect(pathInput).toHaveValue('/tmp/a'));
    fireEvent.keyDown(pathInput, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('option')).toHaveTextContent('a'));
    const nextInput = screen.getByRole('textbox', { name: 'Путь' });
    fireEvent.change(nextInput, { target: { value: '/tmp/b' } });
    await waitFor(() => expect(nextInput).toHaveValue('/tmp/b'));
    fireEvent.keyDown(nextInput, { key: 'Enter' });
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenLastCalledWith('/tmp/b', expect.objectContaining({ offset: 0 }), ''));
    await waitFor(() => expect(screen.getByRole('option')).toHaveTextContent('b'));

    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    await waitFor(() => expect(screen.getByRole('option')).toHaveTextContent('a'));
    expect(nextInput).toHaveValue('/tmp/a');
    fireEvent.click(screen.getByRole('button', { name: 'Вперёд' }));
    await waitFor(() => expect(screen.getByRole('option')).toHaveTextContent('b'));
    expect(nextInput).toHaveValue('/tmp/b');
  });

  it('восстанавливает сохранённые вкладки и активную вкладку', async () => {
    const onTabsChange = vi.fn();
    renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 1, onTabsChange });

    await screen.findByRole('button', { name: 'b' });
    expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('/tmp/b');
    await waitFor(() => expect(onTabsChange).toHaveBeenCalledWith('left', [
      { path: '/tmp/a', active: false },
      { path: '/tmp/b', active: true },
    ]));
  });

  it('сообщает о недоступном родительском каталоге вместо молчаливого «Наверх»', async () => {
    mocks.parentDirectory.mockRejectedValue(new Error('ssh: connection closed'));
    const { props } = renderPanel();
    await screen.findByText('file-0');

    await waitFor(() => expect(props.onLog).toHaveBeenCalledWith(
      expect.stringContaining('родительский каталог недоступен'),
      'warning',
    ));
    expect(screen.queryByRole('button', { name: 'На уровень вверх' })).toBeNull();
  });

  it('передаёт внутренний drag в существующий сценарий переноса', async () => {
    const onTransferEntries = vi.fn();
    renderPanel({ onTransferEntries });
    await screen.findByText('file-0');
    const dragged = entry('file-0');
    const stored: Record<string, string> = {};
    const dataTransfer = {
      setData: vi.fn((type: string, value: string) => { stored[type] = value; }),
      getData: vi.fn((type: string) => stored[type] ?? ''),
      effectAllowed: 'copyMove',
      dropEffect: 'copy',
    };

    fireEvent.dragStart(screen.getByRole('option'), { dataTransfer });
    expect(stored['application/x-filer-paths']).toContain('"sourceSide":"left"');
    stored['application/x-filer-paths'] = JSON.stringify({ sourceSide: 'right', entries: [dragged] });
    const panel = screen.getByRole('region', { name: 'Левая панель' });
    const dropEvent = createEvent.drop(panel, { dataTransfer });
    Object.defineProperty(dropEvent, 'shiftKey', { value: true });
    fireEvent(panel, dropEvent);

    expect(onTransferEntries).toHaveBeenCalledWith([dragged], '/tmp/home', true);
  });

  it('не применяет ответ загрузки к закрытой вкладке', async () => {
    const pending: { finish?: (value: DirectoryPage) => void } = {};
    mocks.listDirectory.mockImplementation(async (path, query) => {
      if (path === '/tmp/b') {
        return new Promise((resolve) => {
          pending.finish = resolve;
        });
      }
      return { ...page(query.offset, 1), entries: [entry(`shown-${path.split('/').at(-1)}`)] };
    });
    const onTabsChange = vi.fn();
    renderPanel({ initialPaths: ['/tmp/a', '/tmp/b'], initialActiveIndex: 1, onTabsChange });

    // Активная вкладка «b» ещё не получила список: ответ висит. После её
    // закрытия панель переключается на «a», и поздний ответ не имеет права
    // перерисовать список закрытой вкладки — пользователь уже видит другой
    // каталог, а подстановка чужого содержимого выглядит как потеря файлов.
    await waitFor(() => expect(pending.finish).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть вкладку b' }));
    await screen.findByText('shown-a');

    act(() => {
      pending.finish?.({ ...page(0, 1), entries: [entry('ghost-b')] });
    });
    expect(screen.queryByText('ghost-b')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Путь' })).toHaveValue('/tmp/a');
    expect(onTabsChange).toHaveBeenLastCalledWith('left', [{ path: '/tmp/a', active: true }]);
  });

  it('гасит backend-скоуп при изменении строки поиска', async () => {
    const { props } = renderPanel();
    await screen.findByText('file-0');
    const lastScope = () => (props.onSelectionChange.mock.calls.at(-1)?.[1] as {
      scope?: { query: string; showHidden: boolean; total: number };
    }).scope;

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'a', ctrlKey: true });
    await waitFor(() => expect(lastScope()).toEqual({ query: '', showHidden: true, total: 401 }));

    // Скоуп описывает конкретный запрос: «весь каталог» считается с учётом
    // фильтра и скрытых. Как только фильтр меняется, старое число объектов
    // перестаёт относиться к выделению и обязано уйти, иначе в диалог
    // подтверждения уедет разорванное «выделено 401» при другом списке.
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск в панели' }), { target: { value: 'file-' } });
    await waitFor(() => expect(lastScope()).toBeUndefined());
  });
});
