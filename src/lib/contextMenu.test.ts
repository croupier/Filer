import { describe, expect, it } from 'vitest';
import {
  buildContextMenu,
  columnsToClipboard,
  menuEntries,
  menuPaths,
  namesToClipboard,
  pathsToClipboard,
  resolveContext,
  type ContextMenuInput,
} from './contextMenu';
import type { MenuNode } from '../components/MenuSurface';
import { SESSION_PALETTE } from './sessionColor';

/// Состав меню проверяется без браузера: `buildContextMenu` не читает navigator и
/// размеры окна, поэтому таблица пунктов из docs/CONTEXT_MENU.md закрепляется
/// здесь, а не в скриншотах.

const BASE: ContextMenuInput = {
  context: 'entry-local-one',
  entries: [{ path: 'C:\\tmp\\note.txt', isDir: false }],
  platform: 'windows',
  localPanel: true,
  clipboardFilled: false,
  activeTab: false,
};

const build = (over: Partial<ContextMenuInput> = {}) => buildContextMenu({ ...BASE, ...over });

/// В сравнении участвуют только листья с действием: разделители держат группы
/// readable, а родитель подменю «Система» сам ничего не вызывает.
const actions = (items: MenuNode[]) => items.filter((item) => !item.separator && item.action).map((item) => item.action as string);
const labels = (items: MenuNode[]) => items.filter((item) => !item.separator).map((item) => item.label ?? '');
const group = (items: MenuNode[], label: string) => items.find((item) => item.label === label)?.children ?? [];

describe('контекстное меню локального файла', () => {
  it('на Windows содержит все глаголы панели и подменю «Система»', () => {
    expect(actions(build())).toEqual([
      'file.open',
      'shell.open-with',
      'file.rename',
      'file.renameMany',
      'file.copy',
      'file.move',
      'file.delete',
      'clipboard.cut',
      'clipboard.copy',
      'entry.copy-path',
      'entry.copy-name',
      'entry.copy-columns',
      'selection.invert',
      'selection.by-ext',
      'selection.mark-group',
      'selection.unmark-group',
      // #348: снимок и возврат отметки — тот же блок, что и группы отметки.
      'selection.save',
      'selection.restore',
      // #349: донорская пара файлов набора идёт сразу за снимком того же выделения.
      'selection.save-file',
      'selection.load-file',
      'file.properties',
      'file.space',
      // TC 1.12: сверка сумм — последнее действие списка, перед группой «Система».
      'file.verifyChecksums',
    ]);
    // «Хеш» стал подменю: на верхнем уровне действия нет, алгоритмы — внутри.
    expect(group(build(), 'Хеш').map((item) => item.action)).toEqual([
      'file.hash:md5',
      'file.hash:sha1',
      'file.hash:sha256',
      'file.hash:sha512',
    ]);
    expect(group(build(), 'Система').map((item) => item.action)).toEqual([
      'shell.os-menu',
      'file.reveal',
      'panel.terminal',
    ]);
    // Пресеты фильтра (TC 1.4) — подменю: на верхнем уровне действия нет.
    expect(group(build(), 'Фильтр').map((item) => item.action)).toEqual([
      'filter.preset:all',
      'filter.preset:programs',
      'filter.preset:extended',
    ]);
  });

  it('пункты группы идут одним блоком после «по расширению» и называют клавиши (TC 1.5)', () => {
    const items = build();
    const at = items.findIndex((item) => item.action === 'selection.by-ext');
    expect(at).toBeGreaterThan(-1);
    // Соседство читается по самому списку, а не по действиям: вставленный между
    // пунктами разделитель разорвал бы группу, и `actions()` этого не увидел бы.
    expect(items.slice(at - 2, at + 7).map((item) => (item.separator ? 'разделитель' : item.action ?? ''))).toEqual([
      'разделитель',
      'selection.invert',
      'selection.by-ext',
      'selection.mark-group',
      'selection.unmark-group',
      'selection.save',
      'selection.restore',
      'selection.save-file',
      'selection.load-file',
    ]);
    expect(items[at + 7]?.label).toBe('Фильтр');
    expect(items[at + 1]?.shortcut).toBe('Num+');
    expect(items[at + 2]?.shortcut).toBe('Num-');
    // #350: обе клавиши семейства называются в пункте — у модификаторных сочетаний
    // цифровой группы другого входа в интерфейс нет.
    expect(items[at - 1]?.action).toBe('selection.invert');
    expect(items[at - 1]?.shortcut).toBe('Num*');
    expect(items[at]?.shortcut).toBe('Alt+Num+');
    expect(labels(items)).toContain('Отметить группу…');
    expect(labels(items)).toContain('Снять отметку с группы…');
    // #348: у возврата отметки клавиша названа в пункте — иначе второй вход
    // (`Num /`) выглядит недокументированным, а снятая метка ничего не ломает.
    expect(labels(items)).toContain('Сохранить выделение');
    expect(items[at + 3]?.label).toBe('Сохранить выделение');
    expect(items[at + 4]?.label).toBe('Восстановить выделение');
    expect(items[at + 4]?.shortcut).toBe('Num/');
    // #349: многоточие называет открытие окна пути — без него пункт читался бы как
    // снимок #348, и два входа одного семейства стали бы неразличимы.
    expect(items[at + 5]?.label).toBe('Сохранить выделение в файл…');
    expect(items[at + 6]?.label).toBe('Загрузить выделение из файла…');
    // Донорской горячей клавиши у пары нет, поэтому и метки нет: выдуманное
    // сочетание стало бы отличием, которое паритет не оправдывает.
    expect(items[at + 5]?.shortcut).toBeUndefined();
    expect(items[at + 6]?.shortcut).toBeUndefined();

    // Пустой список не получает пунктов группы: окно считает строки страницы, а
    // их нет — тот же список иначе принял бы правку не в своём меню.
    const idle = build({ context: 'list-empty', entries: [] });
    expect(actions(idle)).not.toContain('selection.mark-group');
    expect(actions(idle)).not.toContain('selection.unmark-group');
    // Файловый набор принадлежит меню строки: в меню пустой области отметки нет,
    // и пункт там писал бы файл, содержимое которого нечем проверить.
    expect(actions(idle)).not.toContain('selection.save-file');
    expect(actions(idle)).not.toContain('selection.load-file');
  });

  it('на macOS нет меню оболочки и диалога выбора программы', () => {
    const items = build({ platform: 'macos' });
    expect(actions(items)).not.toContain('shell.open-with');
    expect(group(items, 'Система').map((item) => item.action)).toEqual(['file.reveal', 'panel.terminal']);
  });

  it('метка «Показать в…» следует платформе', () => {
    expect(group(build({ platform: 'windows' }), 'Система')[1].label).toBe('Показать в проводнике');
    expect(group(build({ platform: 'macos' }), 'Система')[0].label).toBe('Показать в Finder');
    expect(group(build({ platform: 'linux' }), 'Система')[0].label).toBe('Открыть в файловом менеджере');
  });

  it('каталог предлагается «Войти», файл — «Открыть»', () => {
    expect(labels(build())[0]).toBe('Открыть');
    expect(labels(build({ entries: [{ path: 'C:\\tmp\\in', isDir: true }] }))[0]).toBe('Войти');
  });

  it('подсчёт занятого места идёт за свойствами и называет клавишу', () => {
    const items = build();
    const found = actions(items);
    // Соседство по списку действий: у донора пункт стоит сразу за «Properties»
    // (`.sandbox/tc-help/menu_files.htm`).
    expect(found.indexOf('file.space')).toBe(found.indexOf('file.properties') + 1);
    const item = items.find((node) => node.action === 'file.space');
    expect(item?.label).toBe('Подсчитать занимаемое место…');
    expect(item?.shortcut).toBe('Ctrl+L');
  });

  it('проверка сумм идёт после хеш-подменю и клавиши не печатает', () => {
    const items = build();
    const flat = items.filter((node) => !node.separator);
    const indexOfLabel = (label: string) => flat.findIndex((node) => node.label === label);
    // TC 1.12: донор держит блок сумм после хешей (`.sandbox/tc-help/menu_files.htm`),
    // а ускорителя команде не называет (`dlg_verifysfv.htm`).
    expect(indexOfLabel('Создать список сумм')).toBe(indexOfLabel('Хеш') + 1);
    expect(indexOfLabel('Проверить контрольные суммы…')).toBe(indexOfLabel('Создать список сумм') + 1);
    expect(flat.map((node) => node.label).slice(-2)).toEqual(['Проверить контрольные суммы…', 'Система']);
    const item = flat[flat.length - 2];
    expect(item?.action).toBe('file.verifyChecksums');
    expect(item?.shortcut).toBeUndefined();
  });

  it('подменю создания списка несёт метод в действии, а родитель остаётся пустым', () => {
    const items = build();
    expect(group(items, 'Создать список сумм').map((item) => item.action)).toEqual([
      'file.checksumList:crc32',
      'file.checksumList:md5',
      'file.checksumList:sha1',
      'file.checksumList:sha256',
      'file.checksumList:sha512',
    ]);
    // Подпись CRC32 называет формат: только он пишется в SFV, и расширение будущего
    // файла пользователь обязан видеть до выбора.
    expect(group(items, 'Создать список сумм').map((item) => item.label)).toEqual([
      'CRC32 (SFV)',
      'MD5',
      'SHA-1',
      'SHA-256',
      'SHA-512',
    ]);
    const parent = items.find((node) => node.label === 'Создать список сумм');
    expect(parent?.action).toBeUndefined();
    // Родитель не входит в список действий: с него расчёт не запускается, а голое
    // действие без метода ушло бы в расчёт с неизвестным алгоритмом.
    expect(actions(items)).not.toContain('file.checksumList');
  });
});

describe('контекстное меню нескольких объектов', () => {
  const multi = { entries: [{ path: 'C:\\a.txt', isDir: false }, { path: 'C:\\b.txt', isDir: true }] };

  it('без открытия, переименования и выбора программы', () => {
    const found = actions(build({ ...multi, context: 'entry-local-multi' }));
    expect(found).not.toContain('file.open');
    expect(found).not.toContain('file.rename');
    expect(found).not.toContain('shell.open-with');
    expect(found).toContain('file.copy');
    // Групповое переименование — как раз про набор: оно остаётся видимым.
    expect(found).toContain('file.renameMany');
  });

  it('пункт буфера во множественном числе', () => {
    expect(labels(build({ ...multi, context: 'entry-local-multi' }))).toContain('Скопировать пути');
  });
});

describe('контекстное меню SSH-панели', () => {
  const remote = { context: 'entry-remote' as const, localPanel: false };

  it('нет ни одного пункта локальной оболочки', () => {
    const items = build({ ...remote, entries: [{ path: 'deploy@artsmolensk.ru:/var/log/app.log', isDir: false }] });
    const found = actions(items).concat(group(items, 'Система').map((item) => item.action ?? ''));
    expect(found).not.toContain('shell.os-menu');
    expect(found).not.toContain('shell.open-with');
    expect(found).not.toContain('file.reveal');
    expect(found).not.toContain('file.hash');
    expect(found).not.toContain('panel.terminal');
    expect(items.some((item) => item.label === 'Система')).toBe(false);
    // Фильтр живёт в списке, а не в оболочке: на SSH маска работает так же.
    expect(group(items, 'Фильтр').map((item) => item.action)).toContain('filter.preset:programs');
  });

  it('отметка группы доступна и на удалённой панели', () => {
    // Условия считаются по строкам списка, а они приходят с SSH-листинга: ни
    // обхода, ни чтения площадки пункту не нужно — в отличие от подсчёта места.
    const items = build({
      ...remote,
      entries: [{ path: 'deploy@artsmolensk.ru:/var/log/app.txt', isDir: false }],
    });
    const at = items.findIndex((item) => item.action === 'selection.by-ext');
    expect(items.slice(at, at + 7).map((item) => item.action ?? '')).toEqual([
      'selection.by-ext',
      'selection.mark-group',
      'selection.unmark-group',
      'selection.save',
      'selection.restore',
      'selection.save-file',
      'selection.load-file',
    ]);
    expect(items[at + 1]?.shortcut).toBe('Num+');
    expect(items[at + 2]?.shortcut).toBe('Num-');
    // Соседство обязано быть живым и здесь: снятая вставка ушла бы в локальное меню,
    // где такой же блок из трёх строк (`Этап 203`, кейс c04).
    expect(items[at + 3]?.label).toBe('Сохранить выделение');
    expect(items[at + 4]?.label).toBe('Восстановить выделение');
    // Клавиша названа и здесь: иначе снятая метка удалённого пункта разошлась бы с
    // локальным, а два входа (`Num /` и пункт) остались бы с разными подписями.
    expect(items[at + 4]?.shortcut).toBe('Num/');
    // #349: файл набора лежит локально, а отметка ставится на строках SSH-листинга,
    // поэтому пара обязана быть и в этом меню — общий helper без этой строки молчал
    // бы об удалённой половине.
    expect(items[at + 5]?.label).toBe('Сохранить выделение в файл…');
    expect(items[at + 6]?.label).toBe('Загрузить выделение из файла…');
    expect(items[at + 7]?.label).toBe('Фильтр');
    // #350: та же пара меток и в удалённом меню — клавиши работают на обеих панелях.
    expect(items[at - 1]?.action).toBe('selection.invert');
    expect(items[at - 1]?.shortcut).toBe('Num*');
    expect(items[at]?.shortcut).toBe('Alt+Num+');
  });

  it('подсчёта занятого места в удалённом меню нет', () => {
    // Своего обхода по SSH у команды нет: пункт, который всегда отказывает, только
    // плодил бы ложный вход (#341). Локальное меню держит его своим соседством, и
    // именно там проверка доказывает, что список и метки читаются.
    const items = build({ ...remote, entries: [{ path: 'deploy@artsmolensk.ru:/var/log', isDir: true }] });
    expect(actions(items)).not.toContain('file.space');
    expect(labels(items)).not.toContain('Подсчитать занимаемое место…');
  });

  it('сверки контрольных сумм в удалённом меню нет', () => {
    // TC 1.12: тело списка читается локально, и пункт, который всегда отказывает,
    // плодил бы ложный вход. Отказ называется и без пункта — строкой журнала.
    const items = build({
      ...remote,
      entries: [{ path: 'deploy@artsmolensk.ru:/var/log/app.md5', isDir: false }],
    });
    expect(actions(items)).not.toContain('file.verifyChecksums');
    expect(labels(items)).not.toContain('Проверить контрольные суммы…');
  });

  it('создания списка сумм в удалённом меню нет', () => {
    // Отпечатки считаются площадкой, а файл списка пишется локально: пункт на SSH-
    // панели отказывал бы всегда и плодил ложный вход (тот же повод, что у сверки).
    const items = build({
      ...remote,
      entries: [{ path: 'deploy@artsmolensk.ru:/var/log/app.txt', isDir: false }],
    });
    expect(labels(items)).not.toContain('Создать список сумм');
    expect(group(items, 'Создать список сумм')).toEqual([]);
    expect(actions(items)).not.toContain('file.checksumList:md5');
  });

  it('переименование есть у одного объекта, вход — только у каталога', () => {
    expect(actions(build({ ...remote, entries: [{ path: 'host:/var/x', isDir: false }] }))).toContain('file.rename');
    expect(actions(build({ ...remote, entries: [{ path: 'host:/var/x', isDir: true }] }))).toContain('file.open');
    const many = actions(build({ ...remote, context: 'entry-remote', entries: [{ path: 'host:/a', isDir: true }, { path: 'host:/b', isDir: false }] }));
    expect(many).not.toContain('file.rename');
    expect(many).not.toContain('file.open');
    // План группового переименования строится локально, но приёмник — имя в том же
    // каталоге, поэтому на SSH каждая строка исполняется удалённым `mv` (TC 2.1).
    expect(actions(build({ ...remote, entries: [{ path: 'host:/var/x', isDir: false }] }))).toContain('file.renameMany');
    expect(many).toContain('file.renameMany');
  });

  it('удаление названо безвозвратным, вход есть только у каталога', () => {
    expect(labels(build({ ...remote, entries: [{ path: 'host:/var/x', isDir: true }] }))[0]).toBe('Войти');
    expect(labels(build({ ...remote })).some((label) => label.startsWith('Удалить'))).toBe(true);
    expect(labels(build({ ...remote })).find((label) => label.startsWith('Удалить'))).toBe('Удалить навсегда');
    expect(labels(build({ ...remote })).some((label) => label.startsWith('Удалить в корзину'))).toBe(false);
    expect(actions(build({ ...remote, platform: 'windows' }))).not.toContain('shell.open-with');
    expect(actions(build({ ...remote, entries: [{ path: 'host:/var/x', isDir: false }] }))).not.toContain('file.open');
  });
});

describe('контекстное меню пустого списка', () => {
  const empty = { context: 'list-empty' as const, entries: [] };

  it('вставка гасится при пустом буфере, а не скрывается', () => {
    const idle = build(empty).find((item) => item.action === 'clipboard.paste');
    const filled = build({ ...empty, clipboardFilled: true }).find((item) => item.action === 'clipboard.paste');
    expect(idle?.disabled).toBe(true);
    expect(filled?.disabled).toBe(false);
  });

  it('создание, выделение и обновление доступны всегда', () => {
    const found = actions(build(empty));
    expect(found).toEqual(expect.arrayContaining(['new.folder', 'new.file', 'selection.all', 'selection.none', 'selection.invert', 'panel.refresh', 'panel.search']));
  });

  it('три команды выделения называют свои клавиши (TC 1.5, #350)', () => {
    const of = (action: string) => build(empty).find((item) => item.action === action);
    expect(of('selection.all')?.shortcut).toBe('Ctrl+A');
    // У «снятия» донорской клавиши, кроме `Ctrl+Num -`, нет — пункт без метки был бы
    // вторым входом, который нигде не записан.
    expect(of('selection.none')?.shortcut).toBe('Ctrl+Num-');
    expect(of('selection.invert')?.shortcut).toBe('Num*');
    // Метки читаются и в меню файла: там те же команды, и снятая в одном списке
    // разница между `Ctrl+Num -` и `Num -` исчезла бы молча.
    expect(build().find((item) => item.action === 'selection.invert')?.shortcut).toBe('Num*');
    expect(build().find((item) => item.action === 'selection.by-ext')?.shortcut).toBe('Alt+Num+');
  });

  it('оба списка истории вызываются мышью с теми же клавишами, что и в App (TC 3.10, #246 (б))', () => {
    const items = build(empty);
    expect(actions(items)).toEqual(expect.arrayContaining(['panel.history-recent', 'panel.history-frequent']));
    const of = (action: string) => items.find((item) => item.action === action);
    expect(of('panel.history-recent')?.label).toBe('История каталогов');
    expect(of('panel.history-recent')?.shortcut).toBe('Alt+Shift+Down');
    expect(of('panel.history-frequent')?.label).toBe('Часто используемые каталоги');
    expect(of('panel.history-frequent')?.shortcut).toBe('Alt+Shift+Up');
    // Журнал принадлежит вкладке, а не строке: в меню файла этих пунктов нет.
    expect(actions(build())).not.toContain('panel.history-recent');
  });

  it('состав колонок вызывается мышью: переключение и вход в настройки (TC 3.6, шаг 2)', () => {
    const items = build(empty);
    expect(actions(items)).toEqual(expect.arrayContaining(['panel.columns-custom', 'settings.columns']));
    const of = (action: string) => items.find((item) => item.action === action);
    expect(of('panel.columns-custom')?.label).toBe('Свой набор колонок');
    expect(of('panel.columns-custom')?.shortcut).toBe('Shift+F1');
    expect(of('settings.columns')?.label).toBe('Настроить колонки…');
    // Пункты принадлежат панели: в меню файла их нет.
    expect(actions(build())).not.toContain('panel.columns-custom');
    expect(actions(build())).not.toContain('settings.columns');
  });

  it('на SSH-панели подменю «Система» отсутствует', () => {
    expect(build({ ...empty, localPanel: false }).some((item) => item.label === 'Система')).toBe(false);
    expect(build(empty).some((item) => item.label === 'Система')).toBe(true);
    // Маска могла скрыть весь список: «Все файлы» снимается и из пустой области.
    expect(group(build(empty), 'Фильтр').map((item) => item.action)).toContain('filter.preset:all');
  });
});

describe('контекстное меню результата поиска', () => {
  const hit = { context: 'search-hit' as const, entries: [{ path: 'C:\\tmp\\deep\\found.md', isDir: false }] };

  it('одной строке доступны переход, показ в оболочке и командный набор (TC 2.4)', () => {
    const found = actions(build(hit));
    expect(found).toEqual([
      'file.open',
      'file.reveal',
      'file.copy',
      'file.move',
      'file.renameMany',
      'file.delete',
      'clipboard.cut',
      'clipboard.copy',
      'entry.copy-path',
      'entry.copy-name',
      'file.properties',
    ]);
    expect(group(build(hit), 'Хеш').map((item) => item.action)).toEqual([
      'file.hash:md5',
      'file.hash:sha1',
      'file.hash:sha256',
      'file.hash:sha512',
    ]);
    // Переименование по F2 — одна строка: результат лежит вне страницы списка.
    expect(found).not.toContain('file.rename');
    // Колонок у находки нет: содержимое колонок берётся из загруженного списка.
    expect(found).not.toContain('entry.copy-columns');
    expect(found).not.toContain('panel.refresh');
    expect(found).not.toContain('shell.os-menu');
  });

  it('по выделению результатов переход скрыт, пакетные команды остаются', () => {
    const many = {
      ...hit,
      entries: [
        { path: 'C:\\tmp\\deep\\found.md', isDir: false },
        { path: 'C:\\tmp\\other\\found.txt', isDir: false },
      ],
    };
    const found = actions(build(many));
    expect(found).not.toContain('file.open');
    expect(found).not.toContain('file.reveal');
    expect(found.slice(0, 4)).toEqual(['file.copy', 'file.move', 'file.renameMany', 'file.delete']);
    expect(labels(build(many))).toContain('Скопировать пути');
    expect(labels(build(hit))).toContain('Скопировать путь');
  });

  it('показ в проводнике остаётся одиночным пунктом, а не подменю', () => {
    const items = build(hit);
    expect(labels(items)).toContain('Показать в проводнике');
    expect(items.some((item) => item.label === 'Система')).toBe(false);
    // У результатов поиска своя строка запроса: пресеты списка там не при чём.
    expect(group(items, 'Фильтр')).toEqual([]);
  });
});

describe('контекстное меню вкладки', () => {
  const tab = { context: 'tab' as const, entries: [{ path: 'C:\\tmp\\in', isDir: true }] };

  it('закрывающие команды не зависят от заполненности буфера', () => {
    expect(actions(build(tab))).toEqual([
      'tab.refresh',
      'tab.new-here',
      'tab.lock',
      'tab.lock-revert',
      'tab.rename',
      'tab.list',
      'tab.close',
      'tab.close-others',
      'tab.close-duplicates',
      'entry.copy-path',
    ]);
  });

  it('активную вкладку закрыть нельзя: пункт отключён', () => {
    expect(build({ ...tab, activeTab: true }).find((item) => item.action === 'tab.close')?.disabled).toBe(true);
    expect(build({ ...tab, activeTab: false }).find((item) => item.action === 'tab.close')?.disabled).toBe(false);
  });

  it('закреплённую вкладку закрыть нельзя даже когда она не активна', () => {
    // Донор определяет закреплённую вкладку как неудаляемую: «Locked tabs (these are
    // tabs which cannot be deleted)» (`.sandbox/tc-help/dlg_configfoldertabs.htm`).
    // Проверка на неактивной вкладке: иначе отключение списалось бы на активность.
    const close = build({ ...tab, activeTab: false, tabLocked: true }).find((item) => item.action === 'tab.close');
    expect(close?.disabled).toBe(true);
    // Закрепление снимается тем же пунктом, поэтому оно не гаснет и не исчезает.
    expect(build({ ...tab, activeTab: false, tabLocked: true }).find((node) => node.action === 'tab.lock')?.disabled).toBeFalsy();
  });

  it('«Закрыть дубликаты» гасится, когда повторов пути нет', () => {
    const item = (duplicates: number) => build({ ...tab, duplicateTabs: duplicates }).find((node) => node.action === 'tab.close-duplicates');
    expect(item(0)?.disabled).toBe(true);
    expect(item(2)?.disabled).toBe(false);
    // Пункт остаётся на месте и при SSH-вкладке: дубликаты считает панель.
    expect(item(1)?.label).toBe('Закрыть дубликаты');
  });

  it('«Список вкладок» не зависит ни от чего и всегда включён', () => {
    // В окне можно закрыть дубликат и переключиться: пункт живёт при любом
    // количестве вкладок, иначе горячая клавиша остаётся без мышиного аналога.
    const item = (duplicates?: number) => build({ ...tab, duplicateTabs: duplicates }).find((node) => node.action === 'tab.list');
    expect(item()?.label).toBe('Список вкладок');
    expect(item(0)?.disabled).toBeFalsy();
  });

  it('«Закрепить вкладку» меняет подпись по режиму замка', () => {
    // Действие одно, знак разный: пользователь должен видеть, куда его
    // вернёт нажатие, а не угадывать по галочке.
    const lock = (input: Partial<ContextMenuInput>) =>
      build({ ...tab, ...input }).find((node) => node.action === 'tab.lock');
    expect(lock({})?.label).toBe('Закрепить вкладку');
    expect(lock({ tabLocked: true, tabLockMode: 'keep' })?.label).toBe('Открепить вкладку');
    // Мягкий замок первой командой не снимается: он переводится в жёсткий, и
    // подпись обязана это называть.
    expect(lock({ tabLocked: true, tabLockMode: 'revert' })?.label).toBe('Закрепить без смены каталога');
    // Пункт не гаснет ни у активной вкладки, ни у SSH: закрепление держит
    // путь, а это работает на обеих панелях.
    expect(lock({ tabLocked: true, tabLockMode: 'keep' })?.disabled).toBeFalsy();
    // Оба режима меняют и знак: меню вкладок целиком иконное, а пункт со снятым
    // знаком читается как разделитель, не как команда.
    expect(lock({})?.icon).toBeTruthy();
    expect(lock({ tabLocked: true, tabLockMode: 'keep' })?.icon).not.toBe(lock({})?.icon);
  });

  it('второй донорский режим замка — отдельный пункт', () => {
    // «Lock this tab» и «Locked, but directory changes allowed» — две команды
    // донора (`.sandbox/tc-help/foldertabs.htm`), поэтому и пунктов два: одним
    // переключателем три состояния не выразить без потери подписи.
    const revert = (mode: 'keep' | 'revert' | null) =>
      build({ ...tab, tabLocked: mode !== null, tabLockMode: mode }).find((node) => node.action === 'tab.lock-revert');
    expect(revert(null)?.label).toBe('Закрепить с возвратом каталога');
    expect(revert('keep')?.label).toBe('Закрепить с возвратом каталога');
    expect(revert('revert')?.label).toBe('Открепить возврат каталога');
    // У режима нет донорской горячей клавиши, поэтому и `shortcut` нет: выдуманное
    // сочетание стало бы отличием, которое паритет не оправдывает.
    expect(revert(null)?.shortcut).toBeUndefined();
    expect(revert(null)?.icon).toBeTruthy();
    expect(revert('revert')?.icon).not.toBe(revert(null)?.icon);
    // Оба режима снимают вкладку с удаления: донор запрещает закрывать закреплённую,
    // а не только ту, что держит каталог.
    expect(
      build({ ...tab, activeTab: false, tabLocked: true, tabLockMode: 'revert' }).find((node) => node.action === 'tab.close')?.disabled,
    ).toBe(true);
  });

  it('для SSH-вкладки нет подменю «Система»', () => {
    expect(build({ ...tab, localPanel: false, entries: [{ path: 'host:/var/log', isDir: true }] }).some((item) => item.label === 'Система')).toBe(false);
  });
});

describe('выбор контекста', () => {
  const options = {
    onTab: false,
    onSearchHit: false,
    entries: [{ path: 'C:\\a.txt', isDir: false }],
    directory: 'C:\\tmp',
    remote: false,
  };

  it('вкладка важнее строки списка', () => {
    expect(resolveContext({ ...options, onTab: true })).toBe('tab');
  });

  it('результат поиска важнее строки списка', () => {
    expect(resolveContext({ ...options, onSearchHit: true })).toBe('search-hit');
  });

  it('пустой список целей означает пустой каталог', () => {
    expect(resolveContext({ ...options, entries: [] })).toBe('list-empty');
  });

  it('SSH-панель даёт удалённый контекст, локальная — один или несколько объектов', () => {
    expect(resolveContext({ ...options, remote: true })).toBe('entry-remote');
    expect(resolveContext(options)).toBe('entry-local-one');
    expect(resolveContext({ ...options, entries: [...options.entries, { path: 'C:\\b.txt', isDir: false }] })).toBe('entry-local-multi');
  });
});

describe('цели меню', () => {
  it('menuEntries берёт из записи только путь и признак каталога', () => {
    expect(
      menuEntries([
        { name: 'a', path: 'C:\\a', isDir: true, size: 0, modified: 1, readOnly: false, hidden: false, extension: null, unavailable: false },
      ]),
    ).toEqual([{ path: 'C:\\a', isDir: true }]);
  });

  it('порядок сохраняется, повторы убираются', () => {
    expect(menuPaths([{ path: 'C:\\b', isDir: false }, { path: 'C:\\a', isDir: false }, { path: 'C:\\b', isDir: false }])).toEqual(['C:\\b', 'C:\\a']);
  });

  it('в буфер пути уходят построчно', () => {
    expect(pathsToClipboard([{ path: 'C:\\b', isDir: false }, { path: 'C:\\a', isDir: true }])).toBe('C:\\b\nC:\\a');
  });

  it('в буфер имена — только последний сегмент, для `/` и `\\`', () => {
    expect(
      namesToClipboard([
        { path: 'C:\\tmp\\dir\\a.txt', isDir: false },
        { path: 'host:/var/log/app.log', isDir: false },
        { path: 'plain', isDir: true },
      ]),
    ).toBe('a.txt\napp.log\nplain');
  });

  it('в буфер содержимое колонок — TSV имя/размер/изменён (каталог без размера)', () => {
    // Даты `null` → «—»: не зависим от часовой зоны зеркала.
    expect(
      columnsToClipboard([
        { name: 'a.txt', isDir: false, size: 2048, modified: null },
        { name: 'docs', isDir: true, size: 4096, modified: null },
      ]),
    ).toBe('a.txt\t2.00 КиБ\t—\ndocs\t\t—');
    expect(columnsToClipboard([])).toBe('');
  });
});

describe('подменю цвета вкладки (WINSCP 1.6, «Session color»)', () => {
  const tab = { context: 'tab' as const, entries: [{ path: 'macmini:/var/log', isDir: true }] };
  const colors = (over: Partial<ContextMenuInput> = {}) => group(build({ ...tab, ...over }), 'Цвет вкладки');

  it('печатает палитру по именам и отдельное снятие цвета', () => {
    const items = colors();
    expect(items.filter((item) => !item.separator).map((item) => item.label)).toEqual([
      ...SESSION_PALETTE.map((color) => color.label),
      'Без цвета',
    ]);
    // Родитель подменю сам ничего не вызывает — действие у листьев.
    expect(items.some((item) => item.action === undefined && !item.separator)).toBe(false);
  });

  it('каждый пункт цвета назван действием tab.color с идентификатором', () => {
    expect(colors().filter((item) => item.action).map((item) => item.action)).toEqual([
      ...SESSION_PALETTE.map((color) => `tab.color.${color.id}`),
      'tab.color.none',
    ]);
  });

  it('галочка стоит ровно на текущем цвете', () => {
    const painted = colors({ tabColorId: 'green' });
    expect(painted.filter((item) => item.checked).map((item) => item.label)).toEqual(['Зелёный']);
    expect(colors({ tabColorId: null }).filter((item) => item.checked)).toEqual([]);
    // Испорченное значение карты не должно дать галочку «ни на чём» и не должно её рисовать.
    expect(colors({ tabColorId: 'magenta' }).filter((item) => item.checked)).toEqual([]);
  });

  it('палитра отделена от снятия разделителем', () => {
    // Восемь цветов и снятие одним списком читаются как девять равноправных пунктов: разделитель
    // говорит, что «Без цвета» — не ещё один цвет (тот же приём, что у разделителей в «Система»).
    const items = colors();
    expect(items[SESSION_PALETTE.length]?.separator).toBe(true);
    expect(items[SESSION_PALETTE.length + 1]?.action).toBe('tab.color.none');
  });

  it('снятие цвета гасится только когда цвета нет', () => {
    const none = (id: string | null) => colors({ tabColorId: id }).find((item) => item.action === 'tab.color.none');
    expect(none(null)?.disabled).toBe(true);
    expect(none('red')?.disabled).toBe(false);
    // Снятие — отдельный пункт, а не повтор выбора: донорский `-1=disabled`
    // (`.sandbox/tc-help/inisettings3.htm`).
    expect(none('red')?.label).toBe('Без цвета');
  });

  it('подменю живёт у SSH-вкладки, у активной вкладки и без локальной оболочки', () => {
    // Донор красит именно сеанс, и удалённое подключение — главный случай: «it's useful to define
    // a different background color for FTP connections» (`.sandbox/tc-help/dlg_configviewmode.htm`).
    for (const over of [
      { tabColorId: 'red' },
      { activeTab: true },
      { localPanel: false },
      { localPanel: true },
    ]) {
      // Разделитель внутри подменю не пункт: счёт идёт по строкам, которые что-то называют.
      expect(colors(over).filter((item) => !item.separator).length).toBe(SESSION_PALETTE.length + 1);
    }
  });

  it('у пунктов цвета нет горячей клавиши: донорской подсказки не существует', () => {
    // Выдуманное сочетание стало бы отличием, которое паритет не оправдывает — тот же приём, что
    // с пунктом мягкого замка.
    for (const item of colors()) expect(item.shortcut).toBeUndefined();
  });
});
