import { describe, expect, it } from 'vitest';
import {
  algorithmFromListName,
  algorithmOfDigest,
  checksumLabel,
  checksumListsRequest,
  checksumListDirectory,
  checksumPlan,
  checksumTargetPath,
  mergeChecksumPlans,
  parseChecksumList,
  verifyCancelRequested,
  verifyFailed,
  verifyLogLine,
  verifyProgressLabel,
  verifyRowLabel,
  verifyStart,
  verifySummaryLabel,
  verifyTotals,
  verifyVisibleRows,
  verifyWithEvent,
  verifyWithOutcome,
  CHECKSUM_MAX_ENTRIES,
  type ChecksumAlgorithmId,
  type ChecksumPlan,
  type ChecksumTarget,
  type VerifyState,
} from './checksums';
import type { ChecksumRow, VerifyOutcome, VerifyProgress } from './files';

/// Ожидаемые тексты и длины задаются литералами проверки: если брать их из того же
/// слоя, который утверждается, мутант в таблице длин или в подписи метода прошёл бы
/// зелёным.
const MD5 = 'd41d8cd98f00b204e9800998ecf8427e';
const SHA1 = 'da39a3ee5e6b4b0d3255bfef95601890afd80709';
const SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SHA512 = 'cf'.repeat(64);
const CRC = '1a2b3c4d';

function row(path: string, over: Partial<ChecksumRow> = {}): ChecksumRow {
  return {
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    algorithm: 'md5',
    expected: MD5,
    actual: null,
    state: 'pending',
    error: null,
    ...over,
  };
}

function event(requestId: string, checked: ChecksumRow, index: number, remaining: number): VerifyProgress {
  return { requestId, row: checked, index, remaining };
}

function outcome(requestId: string, over: Partial<VerifyOutcome> = {}): VerifyOutcome {
  return { requestId, rows: [], ok: 0, failed: 0, missing: 0, errored: 0, cancelled: false, ...over };
}

function planned(text: string, base = '/tmp/pkg', options: { fileName?: string; truncated?: boolean } = {}): ChecksumPlan {
  return checksumPlan(base, parseChecksumList(text, options));
}

function target(name: string, digest = CRC, algorithm: ChecksumAlgorithmId = 'crc32'): ChecksumTarget {
  return { name, digest, algorithm, line: 1, path: `/tmp/pkg/${name}` };
}

function started(rows: ChecksumRow[], over: Partial<VerifyState> = {}): VerifyState {
  return {
    requestId: 'verify-1',
    rows,
    finished: false,
    cancelled: false,
    error: null,
    seen: 0,
    queue: rows.length,
    incomplete: false,
    parseRefused: [],
    duplicates: [],
    ...over,
  };
}

describe('узнавание метода по отпечатку и имени списка', () => {
  it('длина отпечатка называет метод, остальное отказывает', () => {
    expect(algorithmOfDigest('00000000')).toBe('crc32');
    expect(algorithmOfDigest(MD5)).toBe('md5');
    expect(algorithmOfDigest(SHA1)).toBe('sha1');
    expect(algorithmOfDigest(SHA256)).toBe('sha256');
    expect(algorithmOfDigest(SHA512)).toBe('sha512');
    expect(algorithmOfDigest('abcdef123456')).toBeNull();
    expect(algorithmOfDigest('')).toBeNull();
  });

  it('расширение списка называет метод только для известных', () => {
    expect(algorithmFromListName('files.sfv')).toBe('crc32');
    expect(algorithmFromListName('FILES.MD5')).toBe('md5');
    expect(algorithmFromListName('sums.sha1')).toBe('sha1');
    expect(algorithmFromListName('sums.sha256')).toBe('sha256');
    expect(algorithmFromListName('sums.sha512')).toBe('sha512');
    expect(algorithmFromListName('sums.txt')).toBeNull();
    expect(algorithmFromListName('README')).toBeNull();
  });

  it('подпись метода читается в верхнем и нижнем регистре', () => {
    expect(checksumLabel('crc32')).toBe('CRC32');
    expect(checksumLabel('sha1')).toBe('SHA-1');
    expect(checksumLabel('sha256')).toBe('SHA-256');
    expect(checksumLabel('blake3')).toBe('blake3');
  });
});

describe('разбор строк списка сумм', () => {
  it('GNU-форма ставит отпечаток перед именем', () => {
    const parse = parseChecksumList(`${MD5}  empty.txt\n`);
    expect(parse.entries).toEqual([{ name: 'empty.txt', digest: MD5, algorithm: 'md5', line: 1 }]);
    expect(parse.refused).toEqual([]);
    expect(parse.algorithm).toBe('md5');
  });

  it('двоичный маркер GNU не входит в имя', () => {
    const parse = parseChecksumList(`${MD5} *a.bin`);
    expect(parse.entries[0].name).toBe('a.bin');
    expect(parse.entries[0].algorithm).toBe('md5');
  });

  it('SFV-форма ставит имя перед отпечатком и теряет регистр', () => {
    const parse = parseChecksumList('Photo.JPG  1A2B3C4D');
    expect(parse.entries).toEqual([{ name: 'Photo.JPG', digest: CRC, algorithm: 'crc32', line: 1 }]);
    expect(parse.algorithm).toBe('crc32');
  });

  it('имя с пробелом и скобкой читается целиком', () => {
    const parse = parseChecksumList(`photo (1)  ${CRC}`);
    expect(parse.entries[0].name).toBe('photo (1)');
  });

  it('BSD-форма с равенством берёт имя из скобок', () => {
    const parse = parseChecksumList(`SHA256 (a.txt) = ${SHA256}`);
    expect(parse.entries).toEqual([{ name: 'a.txt', digest: SHA256, algorithm: 'sha256', line: 1 }]);
  });

  it('BSD-форма с двоеточием и методом в нижнем регистре читается', () => {
    const parse = parseChecksumList(`crc32 (b.bin): ${CRC.toUpperCase()}`);
    expect(parse.entries[0]).toEqual({ name: 'b.bin', digest: CRC, algorithm: 'crc32', line: 1 });
  });

  it('BSD-форма с неизвестным методом отказывает, а не трактуется позиционно', () => {
    const parse = parseChecksumList(`BLAKE3 (a.txt) = ${SHA256}`);
    expect(parse.entries).toEqual([]);
    expect(parse.refused[0].reason).toContain('BLAKE3');
  });

  it('BSD-форма с методом вопреки длине отпечатка отказывает', () => {
    const parse = parseChecksumList(`MD5 (a.txt) = ${CRC}`);
    expect(parse.entries).toEqual([]);
    expect(parse.refused[0].reason).toContain('не соответствует длине');
  });

  it('комментарии и пустые строки не записи и не отказы', () => {
    const parse = parseChecksumList(`; Generated by Total Commander\n\n${'a.txt  ' + CRC}\n# хеш-лист\n`);
    expect(parse.entries.map((entry) => entry.name)).toEqual(['a.txt']);
    expect(parse.refused).toEqual([]);
    expect(parse.lines).toBe(5);
  });

  it('строка без колонки отпечатка отказывает по номеру строки', () => {
    const parse = parseChecksumList(`${CRC}\nreadme.txt\n`);
    expect(parse.entries).toEqual([]);
    expect(parse.refused.map((refusal) => refusal.line)).toEqual([1, 2]);
    // Причина называется у обеих строк: одиночный отпечаток без стража доходит до
    // GNU-ветки и отказал бы «имя объекта пустое» — не та причина.
    expect(parse.refused[0].reason).toBe('в строке нет колонки с отпечатком');
    expect(parse.refused[1].reason).toContain('нет колонки с отпечатком');
  });

  it('отпечаток вне таблицы длин отказывает, а не читается именем', () => {
    const parse = parseChecksumList(`abcdef123456  a.txt`);
    expect(parse.entries).toEqual([]);
    expect(parse.refused[0].reason).toContain('длина отпечатка 12');
  });

  it('две колонки известной длины читаются как отпечаток и имя', () => {
    const parse = parseChecksumList(`${CRC}  aabbccdd`);
    expect(parse.entries[0]).toEqual({ name: 'aabbccdd', digest: CRC, algorithm: 'crc32', line: 1 });
  });

  it('смешанные длины остаются без общего метода', () => {
    const parse = parseChecksumList(`${MD5}  a.txt\n${SHA256}  b.txt`);
    expect(parse.entries.map((entry) => entry.algorithm)).toEqual(['md5', 'sha256']);
    expect(parse.algorithm).toBeNull();
  });

  it('метод из расширения обязан совпасть с длиной строки', () => {
    const wrong = parseChecksumList(`${MD5}  a.txt`, { fileName: 'files.sfv' });
    expect(wrong.entries).toEqual([]);
    expect(wrong.refused[0].reason).toContain('CRC32');
    const right = parseChecksumList(`a.txt  ${CRC}`, { fileName: 'files.sfv' });
    expect(right.entries[0].algorithm).toBe('crc32');
  });

  it('обрамление строки снимается пробельными знаками, а не одними пробелами', () => {
    // BOM и таб на границе имени не попадают в путь потому, что строка обрезается
    // `trim()`: отдельное отсечение первого символа ничего не наблюдало и снято
    // как мёртвый код (мутконтроль серии 203, кейс x01).
    const head = parseChecksumList(`\uFEFFa.txt  ${CRC}`);
    const tabbed = parseChecksumList(`\tb.txt  ${CRC}\n`);
    expect(head.entries.map((entry) => entry.name)).toEqual(['a.txt']);
    expect(tabbed.entries.map((entry) => entry.name)).toEqual(['b.txt']);
    expect(head.refused).toEqual([]);
    expect(tabbed.refused).toEqual([]);
  });

  it('разные переводы строк дают один и тот же список', () => {
    const crlf = parseChecksumList(`a.txt  ${CRC}\r\nb.txt  ${CRC}`);
    const cr = parseChecksumList(`a.txt  ${CRC}\rb.txt  ${CRC}`);
    expect(crlf.entries.map((entry) => entry.name)).toEqual(['a.txt', 'b.txt']);
    expect(cr.entries.map((entry) => entry.name)).toEqual(['a.txt', 'b.txt']);
    expect(crlf.lines).toBe(2);
  });

  it('обрезанное тело списка помечается признаком, а не молчанием', () => {
    expect(parseChecksumList(`a.txt  ${CRC}`, { truncated: true }).truncated).toBe(true);
    expect(parseChecksumList(`a.txt  ${CRC}`).truncated).toBe(false);
  });
});

describe('разрешение имён списка в пути', () => {
  it('имена разрешаются относительно каталога списка', () => {
    const plan = planned(`sub/a.txt  ${CRC}`);
    expect(plan.targets).toHaveLength(1);
    expect(plan.targets[0].path).toBe('/tmp/pkg/sub/a.txt');
  });

  it('обратные косые черты собираются по разделителю каталога', () => {
    expect(checksumTargetPath('C:\\pkg', 'sub\\a.txt')).toBe('C:\\pkg\\sub\\a.txt');
    expect(checksumTargetPath('/tmp/pkg', 'sub\\a.txt')).toBe('/tmp/pkg/sub/a.txt');
  });

  it('точка в пути не удваивает разделитель', () => {
    expect(checksumTargetPath('/tmp/pkg', './a.txt')).toBe('/tmp/pkg/a.txt');
    expect(checksumTargetPath('/tmp/pkg/', 'a.txt')).toBe('/tmp/pkg/a.txt');
    expect(checksumTargetPath('/', 'a.txt')).toBe('/a.txt');
  });

  it('абсолютный путь из списка отклоняется', () => {
    for (const name of ['/etc/passwd', 'C:\\Windows\\system.ini', '\\\\server\\share\\a.txt']) {
      const plan = planned(`${name}  ${CRC}`);
      expect(plan.targets).toEqual([]);
      expect(plan.refused[0].reason).toContain('абсолютный путь');
    }
  });

  it('выход за каталог списка через двойную точку отклоняется', () => {
    const plan = planned('../secret.bin  ' + CRC);
    expect(plan.targets).toEqual([]);
    expect(plan.refused[0].reason).toContain('выход за каталог');
  });

  it('удалённый адрес и домашняя ссылка из списка отклоняются', () => {
    expect(planned('macmini:/tmp/a.txt  ' + CRC).refused[0].reason).toContain('удалённый объект');
    expect(planned('~/a.txt  ' + CRC).refused[0].reason).toContain('домашний каталог');
  });

  it('без каталога списка путь не строится', () => {
    const plan = checksumPlan('', parseChecksumList(`a.txt  ${CRC}`));
    expect(plan.targets).toEqual([]);
    expect(plan.refused[0].reason).toContain('каталог списка неизвестен');
  });

  it('повтор того же объекта с тем же отпечатком снимается', () => {
    const plan = planned(`a.txt  ${CRC}\na.txt  ${CRC.toUpperCase()}`);
    expect(plan.targets).toHaveLength(1);
    expect(plan.duplicates).toHaveLength(1);
    expect(plan.duplicates[0].line).toBe(2);
    expect(plan.refused).toEqual([]);
  });

  it('тот же объект с другим отпечатком отказывает', () => {
    const plan = planned(`a.txt  ${CRC}\na.txt  00000000`);
    expect(plan.targets).toHaveLength(1);
    expect(plan.duplicates).toEqual([]);
    expect(plan.refused[0].reason).toContain('другим отпечатком');
  });

  it('список длиннее потолка не проверяется целиком', () => {
    const text = Array.from({ length: CHECKSUM_MAX_ENTRIES + 1 }, (_, i) => `f${i}  ${CRC}`).join('\n');
    const plan = planned(text);
    expect(plan.targets).toEqual([]);
    expect(plan.incomplete).toBe(true);
    expect(plan.refused[0].reason).toContain('строк больше');
  });

  // Граница потолка: без второй ветки мутант `>` → `>=` молча отказывал бы списку
  // ровно в потолок, и ни одна проверка не отличила бы «длиннее» от «не короче».
  it('список ровно по потолку сверяется целиком, длиннее — нет', () => {
    const atLimit = Array.from({ length: CHECKSUM_MAX_ENTRIES }, (_, i) => `f${i}  ${CRC}`).join('\n');
    const whole = planned(atLimit);
    expect(whole.targets).toHaveLength(CHECKSUM_MAX_ENTRIES);
    expect(whole.incomplete).toBe(false);
    expect(whole.refused).toEqual([]);
    expect(planned(`${atLimit}\nextra  ${CRC}`).targets).toEqual([]);
  });

  it('неполный список из-за обрезки помечен в плане', () => {
    const plan = planned(`a.txt  ${CRC}`, '/tmp/pkg', { truncated: true });
    expect(plan.targets).toHaveLength(1);
    expect(plan.incomplete).toBe(true);
  });

  it('каталог списка берётся из пути самого списка', () => {
    expect(checksumListDirectory('/tmp/pkg/files.sfv')).toBe('/tmp/pkg');
    expect(checksumListDirectory('C:\\pkg\\files.sfv')).toBe('C:\\pkg');
    expect(checksumListDirectory('C:\\files.sfv')).toBe('C:\\');
    expect(checksumListDirectory('/files.sfv')).toBe('/');
    expect(checksumListDirectory('files.sfv')).toBe('');
  });
});

describe('слияние планов нескольких списков', () => {
  it('планы идут в порядке списков и не теряют целей', () => {
    const merged = mergeChecksumPlans([
      { list: 'a.sfv', plan: planned(`one.txt  ${CRC}`, '/tmp/pkg') },
      { list: 'b.md5', plan: planned('two.txt  ' + MD5, '/tmp/other') },
    ]);
    expect(merged.targets.map((target) => target.path))
      .toEqual(['/tmp/pkg/one.txt', '/tmp/other/two.txt']);
    expect(merged.refused).toEqual([]);
    expect(merged.duplicates).toEqual([]);
  });

  it('объект второго списка с тем же отпечатком снимается как повтор', () => {
    const merged = mergeChecksumPlans([
      { list: 'a.sfv', plan: planned(`one.txt  ${CRC}`) },
      { list: 'b.sfv', plan: planned('one.txt  ' + CRC.toUpperCase()) },
    ]);
    expect(merged.targets).toHaveLength(1);
    expect(merged.duplicates).toEqual([
      { line: 1, text: 'b.sfv: one.txt', reason: 'такой объект уже сверяется из другого списка' },
    ]);

    // Повторы внутри одного списка приходят уже готовыми и тоже обязаны получить
    // имя источника: без префикса «one.txt» из `b.sfv` неотличим от `a.sfv`.
    const inner = mergeChecksumPlans([
      { list: 'a.sfv', plan: planned(`one.txt  ${CRC}`) },
      { list: 'b.sfv', plan: planned(`one.txt  ${CRC}\none.txt  ${CRC}`) },
    ]);
    expect(inner.duplicates.map((duplication) => duplication.text))
      .toEqual(['b.sfv: one.txt', 'b.sfv: one.txt']);
    expect(inner.duplicates.map((duplication) => duplication.line)).toEqual([2, 1]);
  });

  it('объект второго списка с другим отпечатком отказывает', () => {
    const merged = mergeChecksumPlans([
      { list: 'a.sfv', plan: planned(`one.txt  ${CRC}`) },
      { list: 'b.sfv', plan: planned('one.txt  00000000') },
    ]);
    expect(merged.duplicates).toEqual([]);
    expect(merged.refused[0].text).toBe('b.sfv: one.txt');
    expect(merged.refused[0].reason).toContain('другим отпечатком');
  });

  it('отказ строки сохраняет имя файла списка', () => {
    const merged = mergeChecksumPlans([{ list: 'битый.sfv', plan: planned('readme.txt') }]);
    expect(merged.refused[0].text).toBe('битый.sfv: readme.txt');
  });

  it('неполный хотя бы один план делает очередь неполной', () => {
    const merged = mergeChecksumPlans([
      { list: 'a.sfv', plan: planned(`one.txt  ${CRC}`, '/tmp/pkg', { truncated: true }) },
      { list: 'b.sfv', plan: planned('two.txt  ' + MD5, '/tmp/pkg') },
    ]);
    expect(merged.incomplete).toBe(true);
    expect(mergeChecksumPlans([{ list: 'b.sfv', plan: planned('two.txt  ' + MD5, '/tmp/pkg') }]).incomplete)
      .toBe(false);
  });
});

describe('состояние диалога сверки сумм', () => {
  it('строки диалога строятся по плану и начинаются незакрытыми', () => {
    const targets = [target('a.txt'), target('b.bin')];
    const state = verifyStart('verify-1', targets, { targets, refused: [], duplicates: [], incomplete: false });
    expect(state.rows.map((r) => r.state)).toEqual(['pending', 'pending']);
    expect(state.rows[0].expected).toBe(CRC);
    expect(state.queue).toBe(2);
  });

  it('событие чужого запроса не трогает состояние', () => {
    const targets = [target('a.txt')];
    const state = verifyStart('verify-1', targets, { targets, refused: [], duplicates: [], incomplete: false });
    const foreign = event('verify-2', row('/tmp/pkg/a.txt', { state: 'ok' }), 0, 0);
    expect(verifyWithEvent(state, foreign)).toBe(state);
  });

  it('событие потока заполняет строку по пути и двигает счётчики', () => {
    const targets = [target('a.txt'), target('b.bin')];
    const state = verifyStart('verify-1', targets, { targets, refused: [], duplicates: [], incomplete: false });
    const next = verifyWithEvent(state, event('verify-1', row('/tmp/pkg/b.bin', { state: 'fail', actual: '00000000' }), 1, 0));
    expect(next.rows.map((r) => r.state)).toEqual(['pending', 'fail']);
    expect(next.seen).toBe(2);
    expect(next.queue).toBe(0);
  });

  it('ответ команды не перезаписывает вердикт из потока', () => {
    const targets = [target('a.txt')];
    const plan: ChecksumPlan = { targets, refused: [], duplicates: [], incomplete: false };
    const state = verifyStart('verify-1', targets, plan);
    const streamed = verifyWithEvent(state, event('verify-1', row('/tmp/pkg/a.txt', { state: 'ok' }), 0, 0));
    const closed = verifyWithOutcome(streamed, outcome('verify-1', {
      rows: [row('/tmp/pkg/a.txt', { state: 'fail', actual: '00000000' })],
      failed: 1,
    }));
    expect(closed.rows[0].state).toBe('ok');
    expect(closed.finished).toBe(true);
    expect(closed.queue).toBe(0);
  });

  it('ответ команды дописывает строки, которых поток не коснулся', () => {
    const targets = [target('a.txt'), target('b.bin')];
    const plan: ChecksumPlan = { targets, refused: [], duplicates: [], incomplete: false };
    const closed = verifyWithOutcome(verifyStart('verify-1', targets, plan), outcome('verify-1', {
      rows: [row('/tmp/pkg/a.txt', { state: 'ok' }), row('/tmp/pkg/b.bin', { state: 'missing' })],
      ok: 1,
      missing: 1,
    }));
    expect(closed.rows.map((r) => r.state)).toEqual(['ok', 'missing']);
    expect(closed.seen).toBe(2);
  });

  it('снятие сохраняет строки и ждёт ответа команды', () => {
    const targets = [target('a.txt'), target('b.bin')];
    const plan: ChecksumPlan = { targets, refused: [], duplicates: [], incomplete: false };
    const asked = verifyCancelRequested(verifyStart('verify-1', targets, plan));
    expect(asked.cancelled).toBe(true);
    expect(asked.finished).toBe(false);
    const closed = verifyWithOutcome(asked, outcome('verify-1', { rows: [row('/tmp/pkg/a.txt', { state: 'ok' })], ok: 1 }));
    expect(closed.finished).toBe(true);
    expect(closed.cancelled).toBe(true);
    expect(closed.rows[1].state).toBe('pending');
    // Счётчик закрытия считается по вердиктам, а не по длине списка: иначе строка
    // прогресса сообщила бы «снята на 2 из 2» там, где второй объект не закрыт.
    expect(closed.seen).toBe(1);
    expect(verifyProgressLabel(closed)).toBe('сверка сумм: снята на 1 из 2');
  });

  it('отказ команды показывает текст вместо чисел', () => {
    const targets = [target('a.txt')];
    const plan: ChecksumPlan = { targets, refused: [], duplicates: [], incomplete: false };
    const failed = verifyFailed(verifyStart('verify-1', targets, plan), 'диск отключён');
    expect(failed.finished).toBe(true);
    expect(verifySummaryLabel(failed)).toBe('итог неизвестен: диск отключён');
    expect(verifyLogLine(failed)).toBe('сверка сумм: диск отключён');
  });

  it('итоги считают каждый вердикт отдельно', () => {
    const totals = verifyTotals([
      row('/a', { state: 'ok' }),
      row('/b', { state: 'fail' }),
      row('/c', { state: 'missing' }),
      row('/d', { state: 'error' }),
      row('/e'),
    ]);
    expect(totals).toEqual({ ok: 1, failed: 1, missing: 1, errored: 1, pending: 1 });
  });
});

describe('тексты диалога сверки сумм', () => {
  it('незакрытая строка во время сверки называется действием', () => {
    const pending = row('/tmp/pkg/a.txt');
    expect(verifyRowLabel(pending, started([pending]))).toBe('сверяю…');
    expect(verifyRowLabel(pending, started([pending], { finished: true, cancelled: true })))
      .toBe('не сверено: сверка снята');
    expect(verifyRowLabel(pending, started([pending], { finished: true }))).toBe('не сверено');
  });

  it('вердикт строки подписывается методом', () => {
    const state = started([]);
    expect(verifyRowLabel(row('/a', { algorithm: 'md5', state: 'ok' }), state)).toBe('MD5: совпало');
    expect(verifyRowLabel(row('/a', { algorithm: 'sha1', state: 'missing' }), state))
      .toBe('SHA-1: объекта нет на диске');
    expect(verifyRowLabel(row('/a', { algorithm: 'crc32', state: 'error', error: 'нет доступа' }), state))
      .toBe('CRC32: нет доступа');
  });

  it('расхождение называет посчитанный отпечаток', () => {
    expect(verifyRowLabel(row('/a', { algorithm: 'sha256', state: 'fail', actual: '00'.repeat(32) }), started([])))
      .toBe('SHA-256: не совпало, посчитано ' + '00'.repeat(32));
  });

  it('сводка называет отклонённые строки и повторы', () => {
    const state = started([row('/a', { state: 'ok' }), row('/b', { state: 'fail' })], {
      finished: true,
      parseRefused: [{ line: 3, text: 'мусор', reason: 'нет колонки' }],
      duplicates: [{ line: 4, text: 'a.txt', reason: 'уже есть' }],
      incomplete: true,
    });
    const label = verifySummaryLabel(state);
    expect(label).toContain('итог: совпало 1 объект, не совпало 1 объект');
    expect(label).toContain('отклонено 1 строка списка');
    expect(label).toContain('снято 1 повтор');
    expect(label).toContain('список проверен не целиком');
  });

  it('строка прогресса до закрытия считает позицию бэкенда', () => {
    expect(verifyProgressLabel(started([row('/a'), row('/b')], { seen: 1, queue: 4 })))
      .toBe('сверка сумм: проверяю 1 из 5');
  });

  it('строка прогресса после закрытия считает вердикты строк', () => {
    const closed = started([row('/a', { state: 'ok' }), row('/b')], { finished: true });
    expect(verifyProgressLabel(closed)).toBe('сверка сумм: сверено 1 из 2');
    expect(verifyProgressLabel({ ...closed, cancelled: true })).toBe('сверка сумм: снята на 1 из 2');
  });

  it('всё сошлось требует полного списка без отказов', () => {
    const good = started([row('/a', { state: 'ok' }), row('/b', { state: 'ok' })], { finished: true });
    expect(verifyLogLine(good)).toBe('сверка сумм: всё сошлось — 2 объекта');
    expect(verifyLogLine({ ...good, incomplete: true })).toContain('расхождение у 0 из 2');
    expect(verifyLogLine({ ...good, parseRefused: [{ line: 1, text: 'x', reason: 'нет' }] }))
      .toContain('расхождение у 0 из 2');
    // Объект без доступа — тоже расхождение в строке журнала: без него «совпало 1»
    // читалось бы как успешная сверка второго объекта.
    const errored = started([row('/a', { state: 'ok' }), row('/b', { state: 'error', error: 'нет доступа' })],
      { finished: true });
    expect(verifyLogLine(errored)).toBe('сверка сумм: совпало 1, расхождение у 1 из 2');
  });

  it('снятая сверка отличается от расхождения', () => {
    const cancelled = started([row('/a', { state: 'ok' }), row('/b')], { finished: true, cancelled: true });
    expect(verifyLogLine(cancelled)).toBe('сверка сумм: совпало 1, расхождение у 0 из 2 (снято)');
  });

  it('фильтр только ошибок прячет совпадения и незакрытые строки после закрытия', () => {
    const rows = [row('/a', { state: 'ok' }), row('/b', { state: 'fail' }), row('/c')];
    expect(verifyVisibleRows(rows, true, false).map((r) => r.path)).toEqual(['/b']);
    expect(verifyVisibleRows(rows, false, false).map((r) => r.path)).toEqual(['/a', '/b', '/c']);
  });

  it('фильтр только ошибок оставляет незакрытые строки во время сверки', () => {
    const rows = [row('/a', { state: 'ok' }), row('/c')];
    expect(verifyVisibleRows(rows, true, true).map((r) => r.path)).toEqual(['/c']);
  });
});

describe('отбор списков из выделения', () => {
  it('без пометки и курсора список не выбирается', () => {
    const request = checksumListsRequest([], null);
    expect('refusal' in request ? request.refusal : '').toContain('ни один список не помечен');
  });

  it('без пометки берётся файл под курсором', () => {
    const cursor = { path: '/tmp/pkg/files.sfv', name: 'files.sfv', isDir: false };
    expect(checksumListsRequest([], cursor)).toEqual({
      lists: [{ path: '/tmp/pkg/files.sfv', name: 'files.sfv' }],
    });
  });

  it('помеченные списки идут все', () => {
    const a = { path: '/tmp/pkg/a.sfv', name: 'a.sfv', isDir: false };
    const b = { path: '/tmp/pkg/b.md5', name: 'b.md5', isDir: false };
    // Строка панели без имени (свойство `name` пустое) обязана назваться путём:
    // отказ «список … не читается» без имени ведёт пользователя не туда.
    const c = { path: '/tmp/pkg/c.txt', name: '', isDir: false };
    expect(checksumListsRequest([a, b, c], null)).toEqual({
      lists: [
        { path: '/tmp/pkg/a.sfv', name: 'a.sfv' },
        { path: '/tmp/pkg/b.md5', name: 'b.md5' },
        { path: '/tmp/pkg/c.txt', name: '/tmp/pkg/c.txt' },
      ],
    });
  });

  it('каталог под курсором отказывает', () => {
    const dir = { path: '/tmp/pkg', name: 'pkg', isDir: true };
    const request = checksumListsRequest([], dir);
    expect('refusal' in request ? request.refusal : '').toContain('не каталогом');
  });

  it('удалённый список отказывает по имени', () => {
    const remote = { path: 'macmini:/tmp/pkg/files.sfv', name: 'files.sfv', isDir: false };
    const request = checksumListsRequest([remote], null);
    expect('refusal' in request ? request.refusal : '').toContain('files.sfv');
    expect('refusal' in request ? request.refusal : '').toContain('удалённом');
  });

  it('пустые пути списков не превращаются в пустой запрос', () => {
    const request = checksumListsRequest([{ path: '  ', name: '', isDir: false }], null);
    expect('refusal' in request ? request.refusal : '').toContain('пути списков пусты');
  });
});
