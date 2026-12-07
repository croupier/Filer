import { describe, expect, it } from 'vitest';
import {
  commandBodyRows,
  commandHiddenLines,
  commandLabel,
  commandLineEditAction,
  commandLineEditMode,
  commandLineInsertMode,
  commandLineWithEntry,
  commandOutputNotice,
  commandLineCount,
  commandOutputLines,
  commandSummary,
  COMMAND_CEILING_SECONDS,
  COMMAND_LOG_LINES,
  COMMAND_OUTPUT_BYTE_LIMIT,
} from './cmdline';
import type { CommandOutcome } from './files';

/// Ответ бэкенда с необязательными полями: тестам нужен полный объект, а не
/// приведение типов на каждой правке.
function outcome(patch: Partial<CommandOutcome> = {}): CommandOutcome {
  return {
    exit: 0,
    output: '',
    truncated: false,
    timedOut: false,
    cancelled: false,
    lossy: false,
    durationMs: 12,
    directory: null,
    ...patch,
  };
}

describe('текст строки панели (TC 3.7)', () => {
  it('потолки названы числами, а не сравнением с константами', () => {
    // Литералы обязательны: перенос значения в другую константу или файл не должен
    // оставаться незамеченным (урок Этапа 146).
    expect(COMMAND_CEILING_SECONDS).toBe(60);
    expect(COMMAND_LOG_LINES).toBe(20);
  });

  it('длинная команда обрезается в подписи', () => {
    const line = `echo ${'x'.repeat(200)}`;
    expect(commandLabel(line, 20)).toHaveLength(21);
    expect(commandLabel(line, 20).endsWith('…')).toBe(true);
    expect(commandLabel('dir')).toBe('dir');
    expect(commandLabel('  dir  ')).toBe('dir');
  });

  it('обычная команда остаётся короче лимита по умолчанию', () => {
    expect(commandLabel('robocopy C:\\src D:\\dst /MIR').length).toBeLessThanOrEqual(60);
  });

  it('пустой вывод — это ноль строк, а не одна пустая', () => {
    expect(commandLineCount(outcome({ output: '' }))).toBe(0);
    expect(commandLineCount(outcome({ output: 'раз\nдва' }))).toBe(2);
    expect(commandLineCount(outcome({ output: 'раз\r\nдва\r\nтри' }))).toBe(3);
  });

  it('итог называет код, длительность и число строк', () => {
    const summary = commandSummary(outcome({ output: 'раз\nдва', durationMs: 340 }), 'dir');
    expect(summary).toContain('«dir»');
    expect(summary).toContain('код 0');
    expect(summary).toContain('340 мс');
    expect(summary).toContain('строк вывода 2');
  });

  it('ненулевой код виден в итоге тем же числом', () => {
    expect(commandSummary(outcome({ exit: 2 }), 'xcopy')).toContain('код 2');
  });

  it('команда без кода возврата не притворяется успешной', () => {
    // Стена снимает процесс, и `exit` приходит пустым: «код 0» соврал бы о результате.
    const summary = commandSummary(outcome({ exit: null, timedOut: true }), 'net share');
    expect(summary).toContain('не уложилась в 60 с и снята');
    expect(summary).not.toContain('код 0');
  });

  it('внутренний cd называется переходом, а не процессом', () => {
    const summary = commandSummary(
      outcome({ exit: null, output: '/tmp/home/src', directory: '/tmp/home/src' }),
      'cd src',
    );
    expect(summary).toContain('выполнена внутри');
    expect(summary).toContain('переход: /tmp/home/src');
    expect(summary).not.toContain('без кода возврата');
  });

  it('усечение и нечитаемые байты названы отдельно', () => {
    const cut = commandSummary(outcome({ output: 'a'.repeat(70), truncated: true }), 'dir /s');
    expect(cut).toContain('байт больше потолка — вывод обрезан');
    const lossy = commandSummary(outcome({ output: 'a', lossy: true }), 'type файл.txt');
    expect(lossy).toContain('часть байт не читается как текст');
    expect(commandSummary(outcome({ output: 'a' }), 'dir')).not.toContain('обрезан');
  });

  it('вывод целиком уходит строками, пока не упёрся в предел', () => {
    expect(commandOutputLines(outcome({ output: '' }))).toEqual([]);
    expect(commandOutputLines(outcome({ output: 'раз\nдва' }))).toEqual(['раз', 'два']);
    expect(commandOutputLines(outcome({ output: 'раз\r\nдва' }))).toEqual(['раз', 'два']);

    // Ровно предел — это ещё не остаток: иначе к последней выведенной строке
    // приклеилась бы пометка «и ещё 0 строк(и)».
    const twenty = Array.from({ length: 20 }, (_, index) => `строка ${index + 1}`).join('\n');
    expect(commandOutputLines(outcome({ output: twenty }))).toHaveLength(20);
  });

  it('остаток за пределом назван числом строк', () => {
    const many = Array.from({ length: 25 }, (_, index) => `строка ${index + 1}`).join('\n');
    const rows = commandOutputLines(outcome({ output: many }));
    // 20 строк + пометка: лимит журнала держится литералом, иначе перенос
    // константы прошёл бы незамеченным.
    expect(rows).toHaveLength(21);
    expect(rows[19]).toBe('строка 20');
    expect(rows[20]).toContain('и ещё 5');
  });

  it('предел принимается параметром для малых списков', () => {
    const rows = commandOutputLines(outcome({ output: 'a\nb\nc\nd' }), 2);
    expect(rows).toEqual(['a', 'b', '… и ещё 2 строк(и) вывода']);
  });
});

describe('окно полного вывода команды (TC 3.7, #255 (б), шаг 1)', () => {
  it('потолок байт назван литералом и совпадает с Rust', () => {
    // `MAX_COMMAND_OUTPUT_BYTES` в `src-tauri/src/cmdline.rs` — то же число.
    expect(COMMAND_OUTPUT_BYTE_LIMIT).toBe(65_536);
  });

  it('тело режется по тем же границам, что журнал', () => {
    expect(commandBodyRows(outcome())).toEqual([]);
    expect(commandBodyRows(outcome({ output: 'раз\nдва' }))).toEqual(['раз', 'два']);
    expect(commandBodyRows(outcome({ output: 'раз\r\nдва' }))).toEqual(['раз', 'два']);
    // Финальный перевод не рождает пустую строку списка: Rust снимает его сам.
    expect(commandBodyRows(outcome({ output: 'раз\n' }))).toEqual(['раз', '']);
  });

  it('скрытые журнал-строки считаются от одного предела с пометкой', () => {
    const many = Array.from({ length: 25 }, (_, index) => `строка ${index + 1}`).join('\n');
    expect(commandHiddenLines(outcome({ output: many }))).toBe(5);
    expect(commandHiddenLines(outcome({ output: 'раз\nдва' }))).toBe(0);
    expect(commandHiddenLines(outcome())).toBe(0);
    // Та же арифметика, что в пометке журнала: две реализации разошлись бы при
    // переносе лимита.
    expect(commandHiddenLines(outcome({ output: many }), 20)).toBe(
      Number(/\d+/.exec(commandOutputLines(outcome({ output: many }))[20] ?? '')?.[0]),
    );
  });

  it('предел скрытых строк принимается параметром', () => {
    expect(commandHiddenLines(outcome({ output: 'a\nb\nc\nd' }), 2)).toBe(2);
  });

  it('усечение названо потолком оболочки, а не числом прочитанных байт', () => {
    const cut = commandOutputNotice(outcome({ output: 'a'.repeat(10), truncated: true }));
    expect(cut).toContain('64.0 КиБ');
    expect(cut).toContain('не попала в ответ');
    // 10 байт прочитанного — не «показаны первые 10 Б»: потолок считает поток.
    expect(cut).not.toContain('10 Б');
  });

  it('снятие по времени названо числом секунд, нечитаемые байты — заменителем', () => {
    expect(commandOutputNotice(outcome({ timedOut: true }))).toContain('60 с');
    expect(commandOutputNotice(outcome({ lossy: true }))).toContain('заменителем');
  });

  it('снять по времени важнее флага усечения: оборван не поток, а ожидание', () => {
    const both = commandOutputNotice(outcome({ timedOut: true, truncated: true }));
    expect(both).toContain('снята по потолку');
    expect(both).not.toContain('64 КиБ');
  });

  it('целый вывод никакой плашки не получает', () => {
    expect(commandOutputNotice(outcome({ output: 'раз\nдва' }))).toBeNull();
  });
});

describe('снятие команды по запросу (TC 3.7, #255 (в), шаг 1)', () => {
  it('остановка названа действием пользователя, а не отсутствием кода', () => {
    // У снятого процесса кода нет; «без кода возврата» не объясняло бы, почему
    // команда кончилась на полуслове.
    const summary = commandSummary(outcome({ exit: null, cancelled: true, output: 'раз' }), 'ping host');
    expect(summary).toContain('остановлена пользователем');
    expect(summary).toContain('снята по запросу пользователя раньше потолка 60 с');
    expect(summary).not.toContain('без кода возврата');
    expect(summary).not.toContain('код 0');
  });

  it('снятие важнее потолка: оба флага значат «остановили раньше»', () => {
    const summary = commandSummary(outcome({ exit: null, cancelled: true, timedOut: true }), 'net share');
    expect(summary).toContain('снята по запросу пользователя');
    expect(summary).not.toContain('не уложилась');
  });

  it('обычная команда не называется остановленной', () => {
    // Флаг `cancelled: false` обязан вести себя как раньше: иначе «остановлено»
    // появилось бы в каждой строке журнала.
    expect(commandSummary(outcome({ exit: null, timedOut: true }), 'net share')).not.toContain('остановлена');
    expect(commandSummary(outcome({ output: 'раз' }), 'dir')).not.toContain('остановлена');
  });

  it('внутренний cd остаётся переходом, даже если снятие поднято', () => {
    // Порядок веток в `finish`: «выполнена внутри» относится к `cd`, а не к процессу.
    const summary = commandSummary(
      outcome({ exit: null, cancelled: true, output: '/tmp/home/src', directory: '/tmp/home/src' }),
      'cd src',
    );
    expect(summary).toContain('выполнена внутри');
    expect(summary).toContain('переход: /tmp/home/src');
    expect(summary).not.toContain('остановлена');
  });

  it('плашка окна вывода называет остановку, а не потолок', () => {
    const stop = commandOutputNotice(outcome({ cancelled: true }));
    expect(stop).toContain('остановлена по запросу пользователя');
    expect(stop).toContain('вывод оборван');
    const both = commandOutputNotice(outcome({ cancelled: true, timedOut: true }));
    expect(both).toContain('по запросу пользователя');
    expect(both).not.toContain('по потолку');
  });
});

describe('подстановка объекта под курсором в строку панели (#255 (г))', () => {
  const key = (patch: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
    key: 'Enter',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...patch,
  });
  const file = { name: 'file-0.txt', path: '/tmp/home/file-0.txt' };

  it('клавиша: только ENTER с Ctrl или Cmd, сдвиг даёт путь, Alt отсекается', () => {
    expect(commandLineInsertMode(key())).toBeNull();
    expect(commandLineInsertMode(key({ ctrlKey: true }))).toBe('name');
    expect(commandLineInsertMode(key({ metaKey: true }))).toBe('name');
    expect(commandLineInsertMode(key({ ctrlKey: true, shiftKey: true }))).toBe('path');
    expect(commandLineInsertMode(key({ metaKey: true, shiftKey: true }))).toBe('path');
    expect(commandLineInsertMode(key({ ctrlKey: true, altKey: true }))).toBeNull();
    expect(commandLineInsertMode(key({ ctrlKey: true, shiftKey: true, altKey: true }))).toBeNull();
    expect(commandLineInsertMode(key({ key: 'a', ctrlKey: true }))).toBeNull();
  });

  it('имя встаёт в конец строки, путь — вместо имени', () => {
    expect(commandLineWithEntry('git add ', file, 'name')).toBe('git add file-0.txt');
    expect(commandLineWithEntry('git add', file, 'name')).toBe('git add file-0.txt');
    expect(commandLineWithEntry('', file, 'name')).toBe('file-0.txt');
    expect(commandLineWithEntry('scp', file, 'path')).toBe('scp /tmp/home/file-0.txt');
  });

  it('разделитель не удваивается: поле с конца пробелом уже разделено', () => {
    expect(commandLineWithEntry('git add  ', file, 'name')).toBe('git add  file-0.txt');
    expect(commandLineWithEntry('tail -n 1\n', file, 'name')).toBe('tail -n 1\nfile-0.txt');
  });

  it('имя и путь с пробелом отдаются одним аргументом в двойных кавычках', () => {
    const spaced = { name: 'отчёт за год.txt', path: '/tmp/home/отчёт за год.txt' };
    expect(commandLineWithEntry('code', spaced, 'name')).toBe('code "отчёт за год.txt"');
    expect(commandLineWithEntry('code', spaced, 'path')).toBe('code "/tmp/home/отчёт за год.txt"');
  });

  it('кавычка внутри имени экранируется, иначе аргумент разваливается', () => {
    const odd = { name: 'a"b.txt', path: '/tmp/home/a"b.txt' };
    expect(commandLineWithEntry('cat', odd, 'name')).toBe('cat "a\\"b.txt"');
  });

  it('повторная клавиша добавляет объект снова: донор не заменяет, а дописывает', () => {
    const once = commandLineWithEntry('git add', file, 'name');
    expect(once).not.toBeNull();
    expect(commandLineWithEntry(once!, file, 'name')).toBe('git add file-0.txt file-0.txt');
  });

  it('нечего подставлять — поле не трогать', () => {
    // Курсор сходил на нет (пустая панель, загрузка), и подставленный `undefined`
    // остался бы в строке словами.
    expect(commandLineWithEntry('git add ', undefined, 'name')).toBeNull();
    expect(commandLineWithEntry('git add ', { name: '', path: '' }, 'name')).toBeNull();
    expect(commandLineWithEntry('git add ', { name: 'x', path: '' }, 'path')).toBeNull();
  });
});

describe('режимы донорской правки строки (TC 3.7, #255 (д))', () => {
  const ev = (
    key: string,
    over: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {},
  ) => ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over });

  it('пять донорских сочетаний дают пять режимов', () => {
    expect(commandLineEditMode(ev('a', { ctrlKey: true }))).toBe('select');
    expect(commandLineEditMode(ev('y', { ctrlKey: true }))).toBe('clear');
    expect(commandLineEditMode(ev('k', { ctrlKey: true }))).toBe('killEnd');
    expect(commandLineEditMode(ev('w', { ctrlKey: true }))).toBe('killWordLeft');
    expect(commandLineEditMode(ev('t', { ctrlKey: true }))).toBe('killWordRight');
  });

  it('Cmd на macOS равен Ctrl', () => {
    expect(commandLineEditMode(ev('k', { metaKey: true }))).toBe('killEnd');
  });

  it('регистр клавиши не меняет режим', () => {
    // Caps Lock и русская раскладка отдают тот же `event.key` в другом регистре.
    expect(commandLineEditMode(ev('K', { ctrlKey: true }))).toBe('killEnd');
  });

  it('без модификатора клавиша остаётся набором текста', () => {
    expect(commandLineEditMode(ev('k'))).toBeNull();
    expect(commandLineEditMode(ev('a', { altKey: true }))).toBeNull();
  });

  it('сдвиг и Alt оставляют клавишу окну', () => {
    // `Ctrl+Shift+A` открывает окно закрепления вкладок, а связка с Alt занята другими окнами.
    expect(commandLineEditMode(ev('a', { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(commandLineEditMode(ev('k', { ctrlKey: true, altKey: true }))).toBeNull();
  });

  it('чужие буквы не режим', () => {
    // `Ctrl+E` подставляет последнюю команду, и режим правки его не перехватывает.
    expect(commandLineEditMode(ev('e', { ctrlKey: true }))).toBeNull();
    expect(commandLineEditMode(ev('q', { ctrlKey: true }))).toBeNull();
  });
});

describe('правки поля по донорским режимам (TC 3.7, #255 (д))', () => {
  it('выделение накрывает строку целиком', () => {
    expect(commandLineEditAction('select', 'dir /s', 2, 4)).toEqual({ value: 'dir /s', from: 0, to: 6 });
  });

  it('очистка оставляет каретку в начале и игнорирует выделение', () => {
    expect(commandLineEditAction('clear', 'dir /s', 2, 4)).toEqual({ value: '', from: 0, to: 0 });
  });

  it('стереть до конца берёт левый край выделения', () => {
    expect(commandLineEditAction('killEnd', 'cd /d D:\tmp', 6, 9)).toEqual({ value: 'cd /d ', from: 6, to: 6 });
  });

  it('стереть до конца с кареткой в конце не меняет строку', () => {
    expect(commandLineEditAction('killEnd', 'git status', 10, 10)).toEqual({ value: 'git status', from: 10, to: 10 });
  });

  it('слово слева уходит вместе с пробелом у каретки', () => {
    expect(commandLineEditAction('killWordLeft', 'git commit ', 11, 11)).toEqual({ value: 'git ', from: 4, to: 4 });
  });

  it('слово слева внутри слова оставляет хвост', () => {
    expect(commandLineEditAction('killWordLeft', 'git commit', 6, 6)).toEqual({ value: 'git mmit', from: 4, to: 4 });
  });

  it('слово справа уходит вместе с пробелом у каретки', () => {
    expect(commandLineEditAction('killWordRight', 'git commit -m', 3, 3)).toEqual({ value: 'git -m', from: 3, to: 3 });
  });

  it('слово справа перед словом убирает только слово', () => {
    // Пробел со стороны каретки входит в правку, пробел за словом — уже хвост следующего.
    expect(commandLineEditAction('killWordRight', 'git commit -m', 4, 4)).toEqual({ value: 'git  -m', from: 4, to: 4 });
  });

  it('слово справа при выделении берёт правый край', () => {
    // Каретка для удаления вправо — конец выделения, иначе вырезанный кусок вернулся бы в строку.
    expect(commandLineEditAction('killWordRight', 'git commit -m', 4, 10)).toEqual({ value: 'git commit', from: 10, to: 10 });
  });

  it('перевёрнутое выделение и индексы за границами схлопываются', () => {
    expect(commandLineEditAction('killEnd', 'abc', 9, 1)).toEqual({ value: 'a', from: 1, to: 1 });
    expect(commandLineEditAction('select', '', 0, 0)).toEqual({ value: '', from: 0, to: 0 });
  });

  it('пустая строка и одни пробелы не ломают правку', () => {
    expect(commandLineEditAction('killWordLeft', '', 0, 0)).toEqual({ value: '', from: 0, to: 0 });
    expect(commandLineEditAction('killWordLeft', '   ', 3, 3)).toEqual({ value: '', from: 0, to: 0 });
    expect(commandLineEditAction('killWordRight', '   ', 0, 0)).toEqual({ value: '', from: 0, to: 0 });
  });
});
