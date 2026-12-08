import { describe, expect, it } from 'vitest';
import {
  SELECTION_FILE_MAX_BYTES,
  SELECTION_FILE_MAX_LINES,
  parseSelectionBody,
  planSelectionLoad,
  planSelectionSave,
  selectionBinaryLog,
  selectionFileHeading,
  selectionFileSuggestion,
  selectionFileTarget,
  selectionFileTargetLog,
  selectionFailureLog,
  selectionLoadLog,
  selectionSaveLog,
  selectionToSave,
} from './selectionFile';

/// Тонкая пробельная черта в группировке разрядов: `formatNumber` печатает
/// `20 000` через U+202F, и перепечатанный обычный пробел якорь не находит.
const GROUPED_MAX = '20\u202f000';

const linesOf = (count: number, width = 4) =>
  Array.from({ length: count }, (_, index) => `/p${String(index).padStart(width, '0')}`);

describe('файл набора выделения: путь из поля (TC 1.5, #349)', () => {
  it('локальный путь берётся обрезанным по краям', () => {
    expect(selectionFileTarget('  /tmp/selection.txt  ')).toEqual({ ok: true, path: '/tmp/selection.txt' });
  });

  it('пустое поле и одна пробельная строка отказывают до обращения к диску', () => {
    expect(selectionFileTarget('')).toEqual({ ok: false, reason: 'no-file' });
    expect(selectionFileTarget('   ')).toEqual({ ok: false, reason: 'no-file' });
  });

  it('удалённая форма файла отказывает: чтение и запись идут по локальному диску', () => {
    expect(selectionFileTarget('macmini:/tmp/selection.txt')).toEqual({ ok: false, reason: 'remote-file' });
    expect(selectionFileTarget('macmini:')).toEqual({ ok: false, reason: 'remote-file' });
  });

  it('путь каталога панели получает имя набора тем же разделителем, что и каталог', () => {
    expect(selectionFileSuggestion('/tmp/pkg', false)).toBe('/tmp/pkg/selection.txt');
    expect(selectionFileSuggestion('/tmp/pkg///', false)).toBe('/tmp/pkg/selection.txt');
    expect(selectionFileSuggestion('C:\\tmp\\pkg', false)).toBe('C:\\tmp\\pkg\\selection.txt');
    expect(selectionFileSuggestion('D:/tmp/pkg/', false)).toBe('D:/tmp/pkg/selection.txt');
  });

  it('корень каталога не теряет разделитель', () => {
    expect(selectionFileSuggestion('/', false)).toBe('/selection.txt');
    expect(selectionFileSuggestion('C:/', false)).toBe('C:/selection.txt');
  });

  it('пустой каталог и удалённая панель оставляют поле пустым', () => {
    expect(selectionFileSuggestion('', false)).toBe('');
    expect(selectionFileSuggestion('/tmp/pkg', true)).toBe('');
  });

  it('отказ по пути называется тем же заголовком, что и команда', () => {
    expect(selectionFileTargetLog('save', 'no-file', '')).toEqual({
      text: 'Выделение в файл: путь файла не задан',
      level: 'warning',
    });
    expect(selectionFileTargetLog('load', 'remote-file', 'macmini:/tmp/s.txt').text).toBe(
      'Выделение из файла: набор лежит на локальном диске, а указано macmini:/tmp/s.txt',
    );
  });

  it('двоичное тело называется подменой файла, а не пустым списком', () => {
    expect(selectionBinaryLog('/tmp/selection.txt')).toEqual({
      text: 'Выделение из файла: /tmp/selection.txt не похож на текстовый набор путей',
      level: 'warning',
    });
  });
});

describe('файл набора выделения: строки для записи', () => {
  it('отмеченные строки идут в порядке списка, а не в порядке кликов', () => {
    expect(selectionToSave(['/tmp/a', '/tmp/b', '/tmp/c'], new Set(['/tmp/c', '/tmp/a']), null)).toEqual([
      '/tmp/a',
      '/tmp/c',
    ]);
  });

  it('отмеченный путь вне страницы дописывается после строки списка', () => {
    expect(selectionToSave(['/tmp/a'], new Set(['/tmp/z', '/tmp/a']), null)).toEqual(['/tmp/a', '/tmp/z']);
  });

  it('пустая отметка даёт пустой файл-кандидат', () => {
    expect(selectionToSave(['/tmp/a', '/tmp/b'], new Set<string>(), null)).toEqual([]);
  });

  it('развёртка области идёт первым блоком, поверх неё — отмеченные вне фильтра', () => {
    expect(selectionToSave(['/tmp/a'], new Set(['/tmp/x', '/tmp/a']), ['/tmp/b', '/tmp/a'])).toEqual([
      '/tmp/b',
      '/tmp/a',
      '/tmp/x',
    ]);
  });

  it('повтор пути в развёртке сворачивается в первое вхождение', () => {
    expect(selectionToSave([], new Set(['/tmp/a']), ['/tmp/a', '/tmp/a'])).toEqual(['/tmp/a']);
  });

  it('пустой набор отказывает, а не затирает ранее сохранённый файл', () => {
    expect(planSelectionSave('/tmp/s.txt', selectionToSave(['/tmp/a'], new Set<string>(), null), false)).toEqual({
      ok: false,
      reason: 'empty',
      count: 0,
    });
  });

  it('ровно потолок строк принимается, на строку больше — отказывает', () => {
    const cap = linesOf(SELECTION_FILE_MAX_LINES);
    expect(planSelectionSave('/tmp/s.txt', cap, false)).toMatchObject({ ok: true, paths: cap });
    const over = planSelectionSave('/tmp/s.txt', [...cap, '/tmp/extra'], false);
    expect(over).toMatchObject({ ok: false, reason: 'over-lines', count: SELECTION_FILE_MAX_LINES + 1 });
  });

  it('тело ровно в потолок байт принимается, байт сверху отказывается', () => {
    const fits = `/${'a'.repeat(SELECTION_FILE_MAX_BYTES - 2)}`;
    expect(planSelectionSave('/tmp/s.txt', [fits], false)).toMatchObject({ ok: true });
    const over = planSelectionSave('/tmp/s.txt', [`/${'a'.repeat(SELECTION_FILE_MAX_BYTES - 1)}`], false);
    expect(over).toMatchObject({ ok: false, reason: 'over-bytes', count: 1 });
  });

  it('строка записи называет файл, число путей и развёртку области', () => {
    const log = selectionSaveLog(planSelectionSave('/tmp/s.txt', ['/tmp/a', '/tmp/b'], true));
    expect(log).toEqual({
      text: 'Выделение в файл: сохранён /tmp/s.txt · записано 2 объекта · область „весь каталог“ развёрнута',
      level: 'success',
    });
  });

  it('без области фраза о развёртке не печатается', () => {
    expect(selectionSaveLog(planSelectionSave('/tmp/s.txt', ['/tmp/a'], false)).text).toBe(
      'Выделение в файл: сохранён /tmp/s.txt · записано 1 объект',
    );
  });

  it('отказ по пустому набору и по потолку строк уходят уровнем warning', () => {
    expect(selectionSaveLog({ ok: false, reason: 'empty', count: 0 })).toEqual({
      text: 'Выделение в файл: сохранять нечего — объекты не отмечены',
      level: 'warning',
    });
    const over = selectionSaveLog({ ok: false, reason: 'over-lines', count: SELECTION_FILE_MAX_LINES + 1 });
    expect(over.level).toBe('warning');
    expect(over.text).toContain(`объектов больше ${GROUPED_MAX}`);
    expect(over.text).toContain('набор не пишется');
  });

  it('отказ по потолку байт называет оба числа и причину', () => {
    const log = selectionSaveLog({
      ok: false,
      reason: 'over-bytes',
      count: 3,
      bytes: SELECTION_FILE_MAX_BYTES + 1,
    });
    expect(log.level).toBe('warning');
    expect(log.text).toContain(`тело вышло бы 4\u202f194\u202f305 байт при потолке 4\u202f194\u202f304`);
    expect(log.text).toContain(`(отмечено: 3)`);
    expect(log.text).toContain('не прочитала бы');
  });
});

describe('файл набора выделения: разбор тела', () => {
  it('строки обрезаются по краям, переводы любого вида разделяются', () => {
    // Пустая строка стоит внутри тела, переводы — трёх видов (`\r\n`, `\n`, `\r`):
    // перевод на конце оканчивает последнюю строку, а не добавляет пустую, поэтому
    // без отсечения здесь было бы «строк: 6», а без разделения одиночным `\r` — «4».
    const body = parseSelectionBody('  /tmp/a  \r\n/tmp/b\r/tmp/c\r\n\n/tmp/d\n');
    expect(body.paths).toEqual(['/tmp/a', '/tmp/b', '/tmp/c', '/tmp/d']);
    expect(body.lines).toBe(5);
    expect(body.blanks).toBe(1);
  });

  it('пустое тело не оставляет строки после отсечения конца', () => {
    const body = parseSelectionBody('');
    expect(body.lines).toBe(0);
    expect(body.blanks).toBe(0);
    expect(body.paths).toEqual([]);
    const emptyLive = { file: '/tmp/s.txt', pagePaths: [], selected: [], hadScope: false };
    expect(selectionLoadLog(planSelectionLoad(body, emptyLive))).toEqual({
      text: 'Выделение из файла: путей нет (строк: 0)',
      level: 'warning',
    });
  });

  it('пустая строка не отказ, а счётчик пустых', () => {
    const body = parseSelectionBody('/tmp/a\n\n\n/tmp/b\n');
    expect(body.blanks).toBe(2);
    expect(body.invalid).toBe(0);
    expect(body.paths).toEqual(['/tmp/a', '/tmp/b']);
  });

  it('относительная строка и текст без пути считаются строками без пути', () => {
    const body = parseSelectionBody('tmp/logs\n~/Downloads\nдокументы\n');
    expect(body.paths).toEqual([]);
    expect(body.invalid).toBe(3);
  });

  it('принимаются обе формы абсолютного пути и удалённая', () => {
    const body = parseSelectionBody('/tmp/a\nC:\\work\\logs\n\\\\server\\share\nmacmini:/tmp/b\n');
    expect(body.paths).toEqual(['/tmp/a', 'C:\\work\\logs', '\\\\server\\share', 'macmini:/tmp/b']);
    expect(body.invalid).toBe(0);
  });

  it('повтор строки сворачивается и называется числом', () => {
    const body = parseSelectionBody('/tmp/a\n/tmp/a\n/tmp/b\n');
    expect(body.paths).toEqual(['/tmp/a', '/tmp/b']);
    expect(body.duplicates).toBe(1);
  });

  it('признак обрезки тела приходит из чтения и не считается путём', () => {
    expect(parseSelectionBody('/tmp/a\n', { truncated: true }).truncated).toBe(true);
    expect(parseSelectionBody('/tmp/a\n').truncated).toBe(false);
  });

  it('ровно потолок путей не помечается превышением, на один больше — помечается', () => {
    const text = (paths: string[]) => `${paths.join('\n')}\n`;
    expect(parseSelectionBody(text(linesOf(SELECTION_FILE_MAX_LINES))).overLines).toBe(false);
    expect(parseSelectionBody(text([...linesOf(SELECTION_FILE_MAX_LINES), '/tmp/extra'])).overLines).toBe(true);
  });
});

describe('файл набора выделения: план загрузки', () => {
  const live = {
    file: '/tmp/s.txt',
    pagePaths: ['/tmp/a', '/tmp/b', '/tmp/c'],
    selected: [] as string[],
    hadScope: false,
  };

  it('обрезанное тело отказывает раньше, чем считается его содержимое', () => {
    const body = parseSelectionBody('/tmp/a\n', { truncated: true });
    expect(planSelectionLoad(body, live)).toEqual({
      ok: false,
      reason: 'truncated',
      file: '/tmp/s.txt',
      bytes: SELECTION_FILE_MAX_BYTES,
    });
  });

  it('превышение потолка путей отказывает до сверки со страницей', () => {
    const body = parseSelectionBody(`${[...linesOf(SELECTION_FILE_MAX_LINES), '/tmp/extra'].join('\n')}\n`);
    expect(planSelectionLoad(body, live)).toMatchObject({
      ok: false,
      reason: 'over-lines',
      count: SELECTION_FILE_MAX_LINES + 1,
    });
  });

  it('файл без путей отказывает с числом строк и их разбором', () => {
    const body = parseSelectionBody('\n   \nслучайный текст\n');
    expect(planSelectionLoad(body, live)).toEqual({
      ok: false,
      reason: 'no-paths',
      file: '/tmp/s.txt',
      lines: 3,
      blanks: 2,
      invalid: 1,
    });
  });

  it('пути чужого каталога отказывают, и называется их число со строками страницы', () => {
    const body = parseSelectionBody('/other/a\n/other/b\n');
    expect(planSelectionLoad(body, live)).toEqual({
      ok: false,
      reason: 'off-page',
      file: '/tmp/s.txt',
      count: 2,
      pageRows: 3,
    });
  });

  it('отмечаются только строки загруженной страницы, остальные называются числом', () => {
    const body = parseSelectionBody('/tmp/b\n/other/x\n/tmp/a\n');
    expect(planSelectionLoad(body, live)).toMatchObject({
      ok: true,
      paths: ['/tmp/b', '/tmp/a'],
      marked: 2,
      outside: 1,
      unmarked: 0,
      droppedScope: false,
    });
  });

  it('загрузка заменяет прежний набор, и снятые пути называются', () => {
    const body = parseSelectionBody('/tmp/a\n');
    const plan = planSelectionLoad(body, { ...live, selected: ['/tmp/a', '/tmp/b', '/tmp/gone'] });
    expect(plan).toMatchObject({ ok: true, marked: 1, unmarked: 2, outside: 0 });
  });

  it('объявленная область снимается и называется в плане', () => {
    const plan = planSelectionLoad(parseSelectionBody('/tmp/a\n'), { ...live, hadScope: true });
    expect(plan).toMatchObject({ ok: true, droppedScope: true });
  });

  it('повторы, пустые и безпутиые строки доходят до плана отдельными числами', () => {
    const plan = planSelectionLoad(parseSelectionBody('/tmp/a\n/tmp/a\n\nтекст\n'), live);
    expect(plan).toMatchObject({ ok: true, marked: 1, duplicates: 1, blanks: 1, invalid: 1 });
  });

  it('строка успеха называет отмеченное число и только живые счётчики', () => {
    const log = selectionLoadLog(planSelectionLoad(parseSelectionBody('/tmp/a\n/tmp/b\n'), live));
    expect(log).toEqual({ text: 'Выделение из файла: отмечено 2 объекта', level: 'success' });
  });

  it('строка успеха печатает вне страницы, снятое, повторы, строки без пути и пустые', () => {
    const plan = planSelectionLoad(parseSelectionBody('/tmp/a\n/tmp/a\n/tmp/z\n\nтекст\n'), {
      ...live,
      selected: ['/tmp/c'],
      hadScope: true,
    });
    const log = selectionLoadLog(plan);
    expect(log.level).toBe('success');
    expect(log.text).toBe(
      'Выделение из файла: отмечено 1 объект · вне страницы: 1 объект · снято: 1 объект · повторов: 1 · строк без пути: 1 · пустых строк: 1 · область „весь каталог“ снята',
    );
  });

  it('отказ по обрезанному телу и по потолку путей уходят уровнем warning с числами', () => {
    const truncated = selectionLoadLog({
      ok: false,
      reason: 'truncated',
      file: '/tmp/s.txt',
      bytes: SELECTION_FILE_MAX_BYTES,
    });
    expect(truncated.level).toBe('warning');
    expect(truncated.text).toContain('тело длиннее 4\u202f194\u202f304 байт (/tmp/s.txt)');
    const over = selectionLoadLog({ ok: false, reason: 'over-lines', file: '/tmp/s.txt', count: 1 });
    expect(over.level).toBe('warning');
    expect(over.text).toContain('путей больше');
  });

  it('отказ по пустому файлу и по чужому каталогу различаются текстом', () => {
    const empty = selectionLoadLog({
      ok: false,
      reason: 'no-paths',
      file: '/tmp/s.txt',
      lines: 3,
      blanks: 2,
      invalid: 0,
    });
    expect(empty.text).toBe('Выделение из файла: путей нет (строк: 3, пустых: 2)');
    const other = selectionLoadLog({
      ok: false,
      reason: 'off-page',
      file: '/tmp/s.txt',
      count: 4,
      pageRows: 0,
    });
    expect(other.text).toBe(
      'Выделение из файла: ни один путь не относится к списку каталога (путей: 4, строк страницы: 0)',
    );
  });
});

describe('файл набора выделения: заголовок окна и отказ команды', () => {
  it('заголовок записи подбирает форму слова по числу отметок', () => {
    expect(selectionFileHeading('save', 1)).toBe('Сохранить выделение в файл (1 объект)');
    expect(selectionFileHeading('save', 2)).toBe('Сохранить выделение в файл (2 объекта)');
    expect(selectionFileHeading('save', 5)).toBe('Сохранить выделение в файл (5 объектов)');
    expect(selectionFileHeading('save', 0)).toBe('Сохранить выделение в файл (0 объектов)');
    expect(selectionFileHeading('save', 11)).toBe('Сохранить выделение в файл (11 объектов)');
    expect(selectionFileHeading('save', 21)).toBe('Сохранить выделение в файл (21 объект)');
  });

  it('заголовок загрузки остаётся без числа при любой отметке: набор заменяется', () => {
    expect(selectionFileHeading('load', 7)).toBe('Загрузить выделение из файла');
    expect(selectionFileHeading('load', 0)).toBe('Загрузить выделение из файла');
  });

  it('заголовок печатает разряды тонкой чертой, а не обычным пробелом', () => {
    expect(selectionFileHeading('save', 12_345)).toBe(
      `Сохранить выделение в файл (12\u202f345 объектов)`,
    );
  });

  it('отказ команды идёт уровнем error и берёт текст сообщения', () => {
    expect(selectionFailureLog('save', new Error('файл занят другим процессом'))).toEqual({
      text: 'Выделение в файл: файл занят другим процессом',
      level: 'error',
    });
  });

  it('отказ загрузки называет свою сторону, а не сторону записи', () => {
    expect(selectionFailureLog('load', new Error('нет доступа')).text).toBe(
      'Выделение из файла: нет доступа',
    );
  });

  it('значение не-исключение печатается как есть, без служебной приставки', () => {
    expect(selectionFailureLog('save', 'сбой записи')).toEqual({
      text: 'Выделение в файл: сбой записи',
      level: 'error',
    });
    expect(selectionFailureLog('load', 42).text).toBe('Выделение из файла: 42');
  });
});
