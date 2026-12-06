import { describe, expect, it } from 'vitest';
import {
  commandLabel,
  commandLineCount,
  commandOutputLines,
  commandSummary,
  COMMAND_CEILING_SECONDS,
  COMMAND_LOG_LINES,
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
