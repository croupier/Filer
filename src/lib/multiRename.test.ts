import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULE,
  applySets,
  maskToRegExp,
  planRenames,
  renderTemplate,
  splitName,
  type RenameInput,
  type RenameRule,
} from './multiRename';

const at = (name: string, modified: number | null = null): RenameInput => ({
  path: `/tmp/${name}`,
  name,
  modified,
});

const rule = (patch: Partial<RenameRule>): RenameRule => ({ ...DEFAULT_RULE, ...patch });

/// Дата в фикстуре вместо Date.now(): проверка `[date]` перестала бы быть
/// проверкой в ровно тот момент, когда тесты прогонят завтра (замер 05.12.2026).
const STAMP = new Date(2026, 11, 5, 13, 7).getTime();

describe('разбор имени и маска', () => {
  it('точка в начале — часть имени, а не расширение', () => {
    expect(splitName('.gitignore')).toEqual({ base: '.gitignore', ext: '' });
    expect(splitName('archive.tar.gz')).toEqual({ base: 'archive.tar', ext: 'gz' });
    expect(splitName('README')).toEqual({ base: 'README', ext: '' });
  });

  it('маска становится выражением на всю строку с группами', () => {
    const expression = maskToRegExp('IMG_*.jpg');
    expect(expression.test('IMG_9021.jpg')).toBe(true);
    expect(expression.test('IMG_9021.png')).toBe(false);
    expect('IMG_9021.jpg'.match(expression)?.slice(1)).toEqual(['9021']);
    expect(maskToRegExp('file?').exec('filex')?.[1]).toBe('x');
  });

  it('класс символов поддерживает отрицание и остаётся классом букв', () => {
    // Экран каждого символа превращал `bc` в управляющие `\b` и `\c`, имя не
    // совпадало ни с чем и план молча пустел (замер 05.12.2026).
    expect(maskToRegExp('a[bc]d').exec('abd')?.[1]).toBe('b');
    expect(maskToRegExp('a[!bc]d').test('acd')).toBe(false);
    expect(maskToRegExp('a[!bc]d').exec('add')?.[1]).toBe('d');
  });
});

describe('шаблон полями', () => {
  const ctx = {
    name: 'Отчёт.TXT',
    base: 'Отчёт',
    ext: 'TXT',
    counter: '007',
    counterNumber: 7,
    date: '2026-12-05',
    time: '13-07',
    groups: ['one', 'two'],
  };

  it('поля берутся по имени колонки, n — короткий вариант счётчика', () => {
    expect(renderTemplate('[base].[ext]', ctx).text).toBe('Отчёт.TXT');
    expect(renderTemplate('[name] [n] [date] [time]', ctx).text).toBe('Отчёт.TXT 007 2026-12-05 13-07');
    expect(renderTemplate('[counter] $base %2', ctx).text).toBe('007 Отчёт two');
  });

  it('пустое поле не оставляет висячий разделитель', () => {
    const bare = { ...ctx, base: 'README', ext: '' };
    expect(renderTemplate('[base].[ext]', bare).text).toBe('README');
    expect(renderTemplate('[base][.][ext]', bare).text).toBe('README');
    expect(renderTemplate('[base]-[date?]', { ...ctx, date: '' }).text).toBe('Отчёт');
    expect(renderTemplate('[base]-[date]', { ...ctx, date: '' }).text).toBe('Отчёт-');
  });

  it('двойные скобки — литеральные, одиночные вокруг поля остаются текстом', () => {
    expect(renderTemplate('[[[base]]]', ctx).text).toBe('[Отчёт]');
    expect(renderTemplate('копия [base] (2)', ctx).text).toBe('копия Отчёт (2)');
  });

  it('%n печатает счётчик плана, цифры задают ширину', () => {
    expect(renderTemplate('файл%n', ctx).text).toBe('файл007');
    expect(renderTemplate('файл%3n', ctx).text).toBe('файл007');
    expect(renderTemplate('файл%5n', ctx).text).toBe('файл00007');
  });

  it('неизвестное поле — проблема, а не текст имени', () => {
    expect(renderTemplate('[countr].txt', ctx).unknown).toEqual(['[countr]']);
    expect(renderTemplate('[base', ctx).unknown).toEqual(['[base']);
  });
});

describe('набор операций над именем', () => {
  it('пустое поле — имя как в панели', () => {
    expect(applySets('', 'Отчёт.TXT').text).toBe('Отчёт.TXT');
    expect(applySets(null, 'Отчёт.TXT').text).toBe('Отчёт.TXT');
    expect(applySets('', 'Отчёт.TXT').error).toBeNull();
  });

  it('N задаёт расширение, пустой N — без расширения', () => {
    expect(applySets('Nmd', 'Отчёт.TXT').text).toBe('Отчёт.md');
    expect(applySets('N', 'Отчёт.TXT').text).toBe('Отчёт');
    expect(applySets('Nmd', 'README').text).toBe('README.md');
  });

  it('C снимает хвостовые цифры, R добавляет текст или номер', () => {
    expect(applySets('C', 'файл 12').text).toBe('файл ');
    expect(applySets('CR3', 'файл 12').text).toBe('файл 3');
    expect(applySets('CRn', 'файл 12', 3).text).toBe('файл 3');
    expect(applySets('CR', 'файл', 2).text).toBe('файл2');
    expect(applySets('CRaRb', 'файл 12').text).toBe('файл ab');
  });

  it('* возвращает исходное имя, ** — имя до операции C', () => {
    expect(applySets('CNmd*', 'a.b').text).toBe('a.b');
    expect(applySets('C**', 'файл 12').text).toBe('файл 12');
  });

  it('неизвестная операция возвращается ошибкой, а не тишиной', () => {
    expect(applySets('Z', 'a.txt').error).toBe('Z');
    expect(applySets('CX', 'a.txt').error).toBe('X');
  });
});

describe('правило переименования (TC 2.1)', () => {
  it('операций нет и поле равно имени — менять нечего', () => {
    const whole = planRenames([at('a.txt')], rule({ search: '', template: '[name]' }), 'linux');
    expect(whole.rows).toEqual([]);
    expect(whole.untouched).toBe(1);
  });

  it('маска с $1 перестраивает имя целиком', () => {
    const plan = planRenames(
      [at('IMG_1.jpg'), at('IMG_2.jpg')],
      rule({ mode: 'glob', search: 'IMG_*.jpg', template: 'отпуск-$1.jpg' }),
      'linux',
    );
    expect(plan.rows.map((row) => row.to)).toEqual(['отпуск-1.jpg', 'отпуск-2.jpg']);
    expect(plan.blocked).toBe(0);
  });

  it('без поиска поле задаёт имя, операции меняют имя панели', () => {
    const plan = planRenames(
      [at('a.txt'), at('b.txt'), at('c.txt')],
      rule({ search: '', template: 'фото-[n].[ext]', start: 10, step: 5, digits: 3 }),
      'linux',
    );
    expect(plan.rows.map((row) => row.to)).toEqual(['фото-010.txt', 'фото-015.txt', 'фото-020.txt']);
    const opsOnly = planRenames(
      [at('Отчёт.TXT')],
      rule({ search: '', template: '', ops: 'Nmd' }),
      'linux',
    );
    expect(opsOnly.rows[0].to).toBe('Отчёт.md');
  });

  it('поле [base] берётся из имени после операций', () => {
    const plan = planRenames(
      [at('фото 12')],
      rule({ search: '', template: '[base]%n', ops: 'C' }),
      'linux',
    );
    expect(plan.rows[0].to).toBe('фото 1');
    expect(plan.rows[0].issues).toEqual([]);
  });

  it('%n без ширины печатается по длине наибольшего номера', () => {
    const plan = planRenames(
      [at('a.txt'), at('b.txt'), at('c.txt')],
      rule({ search: '', template: 'x%n.txt', start: 8, step: 1 }),
      'linux',
    );
    expect(plan.rows.map((row) => row.to)).toEqual(['x08.txt', 'x09.txt', 'x10.txt']);
  });

  it('несовпавшая маска не тратит номер счётчика', () => {
    const plan = planRenames(
      [at('readme.md'), at('a.txt'), at('b.txt')],
      rule({ mode: 'glob', search: '*.txt', template: 'фото-%n.txt' }),
      'linux',
    );
    expect(plan.rows.map((row) => row.to)).toEqual(['фото-1.txt', 'фото-2.txt']);
    expect(plan.untouched).toBe(1);
  });

  it('дата и время берутся из времени изменения локально', () => {
    const plan = planRenames(
      [at('отчёт.txt', STAMP)],
      rule({ search: '', template: '[base]-[date]_[time].[ext]' }),
      'linux',
    );
    expect(plan.rows[0].to).toBe('отчёт-2026-12-05_13-07.txt');
  });

  it('поиск по подстроке меняет только найденные куски', () => {
    const plan = planRenames(
      [at('отчёт-2024-1.pdf'), at('смета-2024.pdf')],
      rule({ mode: 'contains', search: '2024', template: '2025' }),
      'linux',
    );
    expect(plan.rows.map((row) => row.to)).toEqual(['отчёт-2025-1.pdf', 'смета-2025.pdf']);
  });

  it('пустой шаблон при поиске удаляет найденное', () => {
    const plan = planRenames(
      [at('a-1.txt'), at('a-2.txt')],
      rule({ mode: 'regex', search: '-\\d+', template: '' }),
      'linux',
    );
    expect(plan.rows.map((row) => row.to)).toEqual(['a.txt', 'a.txt']);
    expect(plan.rows.map((row) => row.issues)).toEqual([[], ['collision']]);
  });

  it('regex оставляет в имени захваченные группы', () => {
    const plan = planRenames(
      [at('2024-01-31 отчёт.docx')],
      rule({ mode: 'regex', search: '(\\d{4})-(\\d{2})-(\\d{2})', template: '$3.$2.$1' }),
      'linux',
    );
    expect(plan.rows[0].to).toBe('31.01.2024 отчёт.docx');
  });

  it('регистр меняется после подстановки полей', () => {
    const plan = planRenames(
      [at('Отчет.TXT')],
      rule({ search: '', template: '[base].[ext]', caseMode: 'lower' }),
      'linux',
    );
    expect(plan.rows[0].to).toBe('отчет.txt');
  });

  it('несовпавшая маска оставляет файл в покое', () => {
    const plan = planRenames(
      [at('readme.md'), at('IMG_1.jpg')],
      rule({ mode: 'glob', search: '*.jpg', template: 'фото-%n.jpg' }),
      'linux',
    );
    expect(plan.rows.map((row) => row.from)).toEqual(['IMG_1.jpg']);
    expect(plan.untouched).toBe(1);
  });

  it('неизвестное поле и неизвестная операция блокируют строку', () => {
    const plan = planRenames([at('a.txt')], rule({ search: '', template: '[countr].txt' }), 'linux');
    expect(plan.rows[0].issues).toContain('unknown');
    expect(plan.blocked).toBe(1);
    const badOps = planRenames([at('a.txt')], rule({ search: '', template: '[name]', ops: 'Z' }), 'linux');
    expect(badOps.rows[0].issues).toContain('unknown');
  });

  it('поле, которому нечего подставить, даёт пустое имя', () => {
    const plan = planRenames([at('README')], rule({ search: '', template: '[ext]' }), 'linux');
    expect(plan.rows[0].to).toBe('');
    expect(plan.rows[0].issues).toContain('empty');
  });

  it('некорректный regex отдаётся одной строкой ошибки без строк плана', () => {
    const plan = planRenames(
      [at('a.txt'), at('b.txt')],
      rule({ mode: 'regex', search: '(', template: 'x' }),
      'linux',
    );
    expect(plan.patternError).toBeTruthy();
    expect(plan.rows).toEqual([]);
  });
});

describe('конфликты и порядок шагов', () => {
  it('цепочка сдвигов исполняется снизу вверх', () => {
    const plan = planRenames(
      [at('1.txt'), at('2.txt'), at('3.txt')],
      rule({ mode: 'glob', search: '*.txt', template: '[n].txt', start: 2 }),
      'linux',
    );
    // 1→2, 2→3, 3→4: шаг «1.txt → 2.txt» законен только после «2.txt → 3.txt».
    expect(plan.rows.map((row) => `${row.from}→${row.to}`)).toEqual([
      '3.txt→4.txt',
      '2.txt→3.txt',
      '1.txt→2.txt',
    ]);
    expect(plan.blocked).toBe(0);
  });

  it('обмен именами помечается циклом', () => {
    const plan = planRenames(
      [at('1.txt'), at('2.txt')],
      rule({ mode: 'glob', search: '*.txt', template: '[n].txt', start: 2, step: -1 }),
      'linux',
    );
    expect(plan.rows.map((row) => `${row.from}→${row.to}`)).toEqual(['1.txt→2.txt', '2.txt→1.txt']);
    expect(plan.rows.every((row) => row.issues.includes('cycle'))).toBe(true);
    expect(plan.blocked).toBe(2);
  });

  it('занятое имя вне набора — коллизия', () => {
    const plan = planRenames(
      [at('a.txt'), at('b.txt')],
      rule({ mode: 'contains', search: 'a', template: 'b' }),
      'linux',
    );
    expect(plan.rows.map((row) => `${row.from}→${row.to}`)).toEqual(['a.txt→b.txt']);
    expect(plan.rows[0].issues).toContain('collision');
  });

  it('смена регистра не считается коллизией и помечается caseOnly', () => {
    const plan = planRenames(
      [at('README.txt')],
      rule({ search: '', template: '', caseMode: 'lower' }),
      'macos',
    );
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0].to).toBe('readme.txt');
    expect(plan.rows[0].caseOnly).toBe(true);
    expect(plan.rows[0].issues).toEqual([]);
  });

  it('на Linux тот же шаг не caseOnly: там регистр — разные имена', () => {
    const plan = planRenames(
      [at('README.txt')],
      rule({ search: '', template: '', caseMode: 'lower' }),
      'linux',
    );
    expect(plan.rows[0].caseOnly).toBe(false);
  });

  it('Windows-запреты ловятся в плане, Linux остаётся терпим', () => {
    const forbidden = planRenames(
      [at('a.txt')],
      rule({ search: '', template: 'отчёт/:?*.txt' }),
      'windows',
    );
    expect(forbidden.rows[0].issues).toEqual(expect.arrayContaining(['separator', 'forbidden']));
    const reserved = planRenames([at('a.txt')], rule({ search: '', template: 'con.txt' }), 'windows');
    expect(reserved.rows[0].issues).toContain('forbidden');
    // Точка на конце имена в Windows невозможны, на Linux — обычное имя.
    const trailing = planRenames([at('a.txt')], rule({ search: '', template: '[base].' }), 'windows');
    expect(trailing.rows[0].issues).toContain('forbidden');
    const unix = planRenames([at('a.txt')], rule({ search: '', template: '[base].' }), 'linux');
    expect(unix.rows[0].issues).toEqual([]);
    // Обратный слэш — разделитель только в Windows: на Linux это символ имени.
    const backslash = planRenames([at('a.txt')], rule({ search: '', template: 'имя\\.txt' }), 'linux');
    expect(backslash.rows[0].issues).toEqual([]);
    const winBackslash = planRenames([at('a.txt')], rule({ search: '', template: 'имя\\.txt' }), 'windows');
    expect(winBackslash.rows[0].issues).toContain('separator');
  });
});
