import { describe, expect, it } from 'vitest';
import {
  algorithmFromListName,
  algorithmFromListAction,
  algorithmOfDigest,
  buildCancelRequested,
  buildCounts,
  buildFailed,
  buildLogLine,
  buildNotWritten,
  buildProgressLabel,
  buildRowLabel,
  buildStart,
  buildSummaryLabel,
  buildWithEvent,
  buildWithOutcome,
  buildWritten,
  checksumBuildRequest,
  checksumLabel,
  checksumListAction,
  checksumListDirectory,
  checksumListExtension,
  checksumListFilePath,
  checksumListFormat,
  checksumListSubmenu,
  checksumListText,
  checksumListsRequest,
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
  type BuildState,
  type ChecksumAlgorithmId,
  type ChecksumBuildRow,
  type ChecksumPlan,
  type ChecksumTarget,
  type VerifyState,
} from './checksums';
import type { BuildOutcome, BuildProgress, BuildRow, ChecksumRow, VerifyOutcome, VerifyProgress } from './files';

/// Ожидаемые тексты и длины задаются литералами проверки: если брать их из того же
/// слоя, который утверждается, мутант в таблице длин или в подписи метода прошёл бы
/// зелёным.
const MD5 = 'd41d8cd98f00b204e9800998ecf8427e';
const MD5B = '098f6bcd4621d373cade4e832627b4f6';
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

/// Генератор списка (TC 1.12, «Create Checksum File(s)»). Ожидаемые тексты задаются
/// литералами, а не берутся из таблиц слоя: мутант в форме строки или в подписи метода
/// обязан уронить проверку, а не согласоваться с собой.
describe('форма и текст списка сумм', () => {
  const sfvEntries = [
    { name: 'a.txt', digest: '4a3f1b2c', error: null },
    { name: 'b.bin', digest: 'deadbeef', error: null },
  ];

  it('метод выбирает форму списка: CRC32 пишет SFV, остальные — GNU', () => {
    expect(checksumListFormat('crc32')).toBe('sfv');
    expect(checksumListFormat('md5')).toBe('gnu');
    expect(checksumListFormat('sha1')).toBe('gnu');
    expect(checksumListFormat('sha256')).toBe('gnu');
    expect(checksumListFormat('sha512')).toBe('gnu');
  });

  it('расширение списка отдаёт тот же метод, что читается по имени файла', () => {
    expect(checksumListExtension('crc32')).toBe('sfv');
    expect(checksumListExtension('md5')).toBe('md5');
    expect(checksumListExtension('sha1')).toBe('sha1');
    expect(checksumListExtension('sha256')).toBe('sha256');
    expect(checksumListExtension('sha512')).toBe('sha512');
    const algorithms: ChecksumAlgorithmId[] = ['crc32', 'md5', 'sha1', 'sha256', 'sha512'];
    for (const algorithm of algorithms) {
      expect(algorithmFromListName(`pkg.${checksumListExtension(algorithm)}`)).toBe(algorithm);
    }
  });

  it('путь списка ложится рядом с каталогом источников', () => {
    expect(checksumListFilePath('/tmp/pkg', 'md5')).toBe('/tmp/pkg.md5');
    expect(checksumListFilePath('/tmp/pkg/', 'crc32')).toBe('/tmp/pkg.sfv');
    expect(checksumListFilePath('/tmp/deep/pkg///', 'sha256')).toBe('/tmp/deep/pkg.sha256');
    expect(checksumListFilePath('pkg', 'sha1')).toBe('pkg.sha1');
  });

  it('у корня и у диска без имени список называется CHECKSUMS', () => {
    expect(checksumListFilePath('/', 'md5')).toBe('/CHECKSUMS.md5');
    expect(checksumListFilePath('///', 'crc32')).toBe('/CHECKSUMS.sfv');
    expect(checksumListFilePath('C:/', 'sha256')).toBe('C:/CHECKSUMS.sha256');
    expect(checksumListFilePath('D:\\', 'sha512')).toBe('D:\\CHECKSUMS.sha512');
  });

  it('разделитель списка берётся из пути каталога, а не из имени объекта', () => {
    expect(checksumListFilePath('C:\\tmp\\pkg', 'crc32')).toBe('C:\\tmp\\pkg.sfv');
    // Обратная косая черта внутри POSIX-имени остаётся знаком в имени: путь к списку
    // идёт по прямым слешам, иначе список лёг бы в несуществующий каталог.
    expect(checksumListFilePath('/tmp/a\\b', 'md5')).toBe('/tmp/a\\b.md5');
  });

  it('SFV пишет имена с заглавными отпечатками и CRLF, список читается обратно', () => {
    const write = checksumListText('crc32', sfvEntries);
    expect(write.text).toBe('a.txt  4A3F1B2C\r\nb.bin  DEADBEEF\r\n');
    expect(write.written).toBe(2);
    expect(write.refused).toEqual([]);
    const parse = parseChecksumList(write.text, { fileName: 'pkg.sfv' });
    expect(parse.refused).toEqual([]);
    expect(parse.algorithm).toBe('crc32');
    expect(parse.entries.map((entry) => [entry.name, entry.digest, entry.algorithm])).toEqual([
      ['a.txt', '4a3f1b2c', 'crc32'],
      ['b.bin', 'deadbeef', 'crc32'],
    ]);
  });

  it('GNU пишет строчные отпечатки с LF и отпечатком в первой колонке', () => {
    const write = checksumListText('md5', [
      { name: 'a.txt', digest: MD5.toUpperCase(), error: null },
      { name: 'b.bin', digest: MD5B.toUpperCase(), error: null },
    ]);
    expect(write.text).toBe(`${MD5}  a.txt\n${MD5B}  b.bin\n`);
    expect(write.written).toBe(2);
    expect(write.refused).toEqual([]);
    const parse = parseChecksumList(`${MD5}  a.txt\n`, { fileName: 'pkg.md5' });
    expect(parse.refused).toEqual([]);
    expect(parse.algorithm).toBe('md5');
    expect(parse.entries.map((entry) => [entry.name, entry.digest])).toEqual([['a.txt', MD5]]);
  });

  it('пустой ввод даёт пустой текст, а не список из одной пустой строки', () => {
    expect(checksumListText('md5', [])).toEqual({ text: '', written: 0, refused: [] });
  });

  it('имя, ломающее форму строки, отказывает по каждой строке своей причиной', () => {
    const cases = [
      { name: '', reason: 'имя объекта пустое' },
      { name: ' spaced.txt ', reason: 'имя объекта обрамлено пробельными знаками' },
      { name: 'a\nb.txt', reason: 'в имени объекта есть перевод строки' },
      { name: 'sub/a.txt', reason: 'объект из подкаталога в список не входит' },
      { name: 'sub\\a.txt', reason: 'объект из подкаталога в список не входит' },
      { name: ';шапка', reason: 'имя объекта похоже на комментарий списка' },
      { name: '#шапка', reason: 'имя объекта похоже на комментарий списка' },
    ];
    const write = checksumListText(
      'sha256',
      cases.map((entry) => ({ name: entry.name, digest: SHA256, error: null })),
    );
    expect(write.written).toBe(0);
    expect(write.text).toBe('');
    expect(write.refused).toEqual(cases.map((entry) => ({ name: entry.name, reason: entry.reason })));
  });

  it('маркер режима GNU и шестнадцатеричное имя ломают каждая свою форму', () => {
    // В GNU первая колонка — отпечаток, поэтому имя со `*` неразличимо с маркером
    // двоичного режима. В SFV оно стоит на месте имени и пишется как есть.
    expect(checksumListText('md5', [{ name: '*binary', digest: MD5, error: null }]).refused).toEqual([
      { name: '*binary', reason: 'имя объекта похоже на маркер режима GNU' },
    ]);
    expect(checksumListText('crc32', [{ name: '*binary', digest: CRC, error: null }]).text).toBe(
      '*binary  1A2B3C4D\r\n',
    );
    // В SFV имя стоит там, где разборщик ищет отпечаток, поэтому имя-по-хожее-на-CRC32
    // поменяло бы колонки местами. В GNU оно безопасно: там оно во второй колонке.
    expect(checksumListText('crc32', [{ name: 'deadbeef', digest: CRC, error: null }]).refused).toEqual([
      { name: 'deadbeef', reason: 'имя объекта похоже на отпечаток: колонки списка поменяются местами' },
    ]);
    expect(checksumListText('md5', [{ name: 'deadbeef', digest: MD5, error: null }]).text).toBe(
      `${MD5}  deadbeef\n`,
    );
  });

  it('объект без отпечатка отказывает, и причина площадки называется', () => {
    const write = checksumListText('md5', [
      { name: 'gone.txt', digest: null, error: 'объекта нет на диске' },
      { name: 'quiet.txt', digest: null, error: null },
    ]);
    expect(write.text).toBe('');
    expect(write.refused).toEqual([
      { name: 'gone.txt', reason: 'объект прочитан без отпечатка: объекта нет на диске' },
      { name: 'quiet.txt', reason: 'объект прочитан без отпечатка' },
    ]);
  });

  it('отпечаток не той длины и не из шестнадцатеричных знаков отказывают отдельно', () => {
    const write = checksumListText('md5', [
      { name: 'short.txt', digest: CRC, error: null },
      { name: 'odd.txt', digest: `${MD5.slice(0, 31)}z`, error: null },
    ]);
    expect(write.text).toBe('');
    expect(write.refused).toEqual([
      { name: 'short.txt', reason: 'длина отпечатка 8 не соответствует методу MD5' },
      { name: 'odd.txt', reason: 'в отпечатке метода MD5 есть не шестнадцатеричный знак' },
    ]);
    expect(checksumListText('crc32', [{ name: 'long.txt', digest: MD5, error: null }]).refused).toEqual([
      { name: 'long.txt', reason: 'длина отпечатка 32 не соответствует методу CRC32' },
    ]);
  });
});

describe('отбор объектов для списка сумм', () => {
  const a = { path: '/tmp/pkg/a.txt', name: 'a.txt', isDir: false };
  const b = { path: '/tmp/pkg/b.txt', name: 'b.txt', isDir: false };
  const dir = { path: '/tmp/pkg/sub', name: 'sub', isDir: true };
  const remote = { path: 'macmini:/tmp/pkg/a.txt', name: 'a.txt', isDir: false };

  it('помеченные объекты важнее строки под курсором', () => {
    const request = checksumBuildRequest([a, b], dir, '/tmp/pkg', 'md5');
    expect(request).toEqual({
      files: [
        { path: '/tmp/pkg/a.txt', name: 'a.txt' },
        { path: '/tmp/pkg/b.txt', name: 'b.txt' },
      ],
      listPath: '/tmp/pkg.md5',
    });
  });

  it('без пометки список пишется по строке под курсором', () => {
    expect(checksumBuildRequest([], a, '/tmp/pkg', 'crc32')).toEqual({
      files: [{ path: '/tmp/pkg/a.txt', name: 'a.txt' }],
      listPath: '/tmp/pkg.sfv',
    });
  });

  it('ни пометки, ни курсора — отказ, а не пустой список', () => {
    const request = checksumBuildRequest([], null, '/tmp/pkg', 'md5');
    expect(request).toEqual({
      refusal: 'нечего записывать: ни один объект не помечен и курсор не стоит на строке',
    });
  });

  it('удалённый объект отказывает, и без имени называется путём', () => {
    expect(checksumBuildRequest([remote], null, '/tmp/pkg', 'md5')).toEqual({
      refusal: 'список сумм на удалённом объекте не пишется: a.txt',
    });
    const nameless = { path: 'macmini:/tmp/pkg/z.txt', name: '', isDir: false };
    expect(checksumBuildRequest([nameless], null, '/tmp/pkg', 'md5')).toEqual({
      refusal: 'список сумм на удалённом объекте не пишется: macmini:/tmp/pkg/z.txt',
    });
  });

  it('каталог в выборке отказывает, а не выпадает молча', () => {
    expect(checksumBuildRequest([a, dir], null, '/tmp/pkg', 'md5')).toEqual({
      refusal: 'объект должен быть файлом, а не каталогом: sub',
    });
  });

  it('объект без пути отказывает по имени, а не исчезает из списка', () => {
    expect(checksumBuildRequest([a, { path: '', name: 'nope.txt', isDir: false }], null, '/tmp/pkg', 'md5')).toEqual({
      refusal: 'у объекта «nope.txt» нет пути — список не пишется',
    });
  });

  it('пустой каталог панели отказывает, а не даёт список без пути', () => {
    expect(checksumBuildRequest([a], null, '', 'md5')).toEqual({
      refusal: 'каталог для списка неизвестен',
    });
  });

  it('выборка больше потолка объектов отказывает целиком', () => {
    const many = Array.from({ length: CHECKSUM_MAX_ENTRIES + 1 }, (_unused, index) => ({
      path: `/tmp/pkg/f${index}.txt`,
      name: `f${index}.txt`,
      isDir: false,
    }));
    const request = checksumBuildRequest(many, null, '/tmp/pkg', 'md5');
    expect(request).toEqual({
      refusal: 'объектов больше 20 000 — список не пишется целиком',
    });

    // Граница: выборка ровно в потолок обязана проходить — перевёрнутый знак (`>=`)
    // отверг бы законный список, а проверка видела бы только отказ.
    const accepted = checksumBuildRequest(many.slice(0, CHECKSUM_MAX_ENTRIES), null, '/tmp/pkg', 'md5');
    if ('refusal' in accepted) throw new Error('выборка ровно в потолок отвергнута');
    expect(accepted.files.length).toBe(CHECKSUM_MAX_ENTRIES);
    expect(accepted.listPath).toBe('/tmp/pkg.md5');
  });

  it('имя объекта печатается как есть, пустое имя берётся из пути', () => {
    const request = checksumBuildRequest(
      [{ path: '/tmp/pkg/ spaced.txt ', name: ' spaced.txt ', isDir: false }, { path: '/tmp/pkg/z.bin', name: '', isDir: false }],
      null,
      '/tmp/pkg',
      'md5',
    );
    expect(request).toEqual({
      files: [
        { path: '/tmp/pkg/ spaced.txt ', name: ' spaced.txt ' },
        { path: '/tmp/pkg/z.bin', name: '/tmp/pkg/z.bin' },
      ],
      listPath: '/tmp/pkg.md5',
    });
    // Имя с обрамлением дойдёт до генератора и будет отклонено там, а не подменено.
    const write = checksumListText(
      'md5',
      (request as { files: { path: string; name: string }[] }).files.map((file) => ({
        name: file.name,
        digest: MD5,
        error: null,
      })),
    );
    expect(write.written).toBe(0);
    expect(write.refused.map((refusal) => refusal.reason)).toEqual([
      'имя объекта обрамлено пробельными знаками',
      'объект из подкаталога в список не входит',
    ]);
  });
});

describe('состояние расчёта списка сумм', () => {
  const files = [
    { path: '/tmp/pkg/a.txt', name: 'a.txt' },
    { path: '/tmp/pkg/b.txt', name: 'b.txt' },
  ];
  const start = () => buildStart('req-1', files, { listPath: '/tmp/pkg.md5', algorithm: 'md5' });
  const bRow = (path: string, over: Partial<BuildRow> = {}): BuildRow => ({
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    digest: MD5,
    error: null,
    ...over,
  });
  const bEvent = (requestId: string, row: BuildRow, index: number, remaining: number): BuildProgress => ({
    requestId,
    row,
    index,
    remaining,
  });
  const bOutcome = (
    requestId: string,
    rows: BuildRow[] = [],
    over: Partial<BuildOutcome> = {},
  ): BuildOutcome => ({ requestId, rows, counted: rows.length, errored: 0, cancelled: false, ...over });
  const stateRows = (state: BuildState) => state.rows.map((row) => [row.name, row.state]);

  it('старт держит строки без ответа и очередь по числу объектов', () => {
    const state = start();
    expect(state.requestId).toBe('req-1');
    expect(state.listPath).toBe('/tmp/pkg.md5');
    expect(state.algorithm).toBe('md5');
    expect(stateRows(state)).toEqual([
      ['a.txt', 'pending'],
      ['b.txt', 'pending'],
    ]);
    expect(state).toMatchObject({ finished: false, cancelled: false, error: null, seen: 0, queue: 2, saved: null, writeRefused: [] });
  });

  it('кнопка снятия помечает запрос один раз и не закрывает его', () => {
    const once = buildCancelRequested(start());
    expect(once.cancelled).toBe(true);
    expect(once.finished).toBe(false);
    expect(buildCancelRequested(once)).toBe(once);
  });

  it('строка потока закрывает свою строку и берёт позицию с площадки', () => {
    const state = buildWithEvent(start(), bEvent('req-1', bRow('/tmp/pkg/a.txt'), 0, 1));
    expect(stateRows(state)).toEqual([
      ['a.txt', 'ok'],
      ['b.txt', 'pending'],
    ]);
    expect(state.rows[0]?.digest).toBe(MD5);
    expect(state.seen).toBe(1);
    expect(state.queue).toBe(1);
    expect(state.finished).toBe(false);
  });

  it('чужий запрос потока не трогает строки и позицию', () => {
    const state = start();
    expect(buildWithEvent(state, bEvent('другой', bRow('/tmp/pkg/a.txt'), 0, 0))).toBe(state);
  });

  it('поток не добавляет строк, которых нет в запросе', () => {
    const state = buildWithEvent(start(), bEvent('req-1', bRow('/tmp/pkg/extra.txt'), 4, 0));
    expect(stateRows(state)).toEqual([
      ['a.txt', 'pending'],
      ['b.txt', 'pending'],
    ]);
    // Позиция всё равно снимается с чисел бэкенда: строка была, просто не в этом списке.
    expect(state.seen).toBe(5);
    expect(state.queue).toBe(0);
  });

  it('отказ строки потока помечает её ошибкой, а не посчитанной', () => {
    const state = buildWithEvent(
      start(),
      bEvent('req-1', bRow('/tmp/pkg/a.txt', { digest: null, error: 'объекта нет на диске' }), 0, 1),
    );
    expect(stateRows(state)).toEqual([
      ['a.txt', 'error'],
      ['b.txt', 'pending'],
    ]);
    expect(state.rows[0]?.error).toBe('объекта нет на диске');
  });

  it('повторная строка потока не перекрывает закрытую', () => {
    const closed = buildWithEvent(start(), bEvent('req-1', bRow('/tmp/pkg/a.txt'), 0, 1));
    const again = buildWithEvent(
      closed,
      bEvent('req-1', bRow('/tmp/pkg/a.txt', { digest: null, error: 'второй ответ' }), 1, 0),
    );
    expect(again.rows[0]?.digest).toBe(MD5);
    expect(again.rows[0]?.state).toBe('ok');
    expect(again.seen).toBe(2);
  });

  it('итог команды дописывает незакрытые строки и снимает очередь', () => {
    const partial = buildWithEvent(start(), bEvent('req-1', bRow('/tmp/pkg/a.txt'), 0, 1));
    const state = buildWithOutcome(partial, bOutcome('req-1', [
      bRow('/tmp/pkg/a.txt', { digest: SHA1 }),
      bRow('/tmp/pkg/b.txt', { digest: null, error: 'объекта нет на диске' }),
    ]));
    expect(stateRows(state)).toEqual([
      ['a.txt', 'ok'],
      ['b.txt', 'error'],
    ]);
    // Строка потока старше итога: подставлять под неё другой ответ нельзя.
    expect(state.rows[0]?.digest).toBe(MD5);
    expect(state).toMatchObject({ finished: true, queue: 0, seen: 2, cancelled: false });
  });

  it('чужой итог оставляет запрос незакрытым', () => {
    const state = start();
    expect(buildWithOutcome(state, bOutcome('другой', [bRow('/tmp/pkg/a.txt')]))).toBe(state);
  });

  it('снятие в ответе команды переходит в состояние расчёта', () => {
    const state = buildWithOutcome(start(), bOutcome('req-1', [bRow('/tmp/pkg/a.txt')], { cancelled: true }));
    expect(state.cancelled).toBe(true);
    expect(state.finished).toBe(true);
    // Строка, до которой снятие не дошло, остаётся без ответа: снятие — не отказ
    // объекта. Различаются они только подписью строки, её и сверяем.
    expect(stateRows(state)).toEqual([
      ['a.txt', 'ok'],
      ['b.txt', 'pending'],
    ]);
    expect(buildRowLabel(state.rows[1] as ChecksumBuildRow, state)).toBe('не посчитано: расчёт снят');
  });

  it('отказ команды закрывает запрос и называет причину', () => {
    const state = buildFailed(start(), 'transport unavailable');
    expect(state.finished).toBe(true);
    expect(state.error).toBe('transport unavailable');
    expect(state.saved).toBeNull();
  });

  it('записанный файл отличается от посчитанного списка', () => {
    const counted = buildWithOutcome(start(), bOutcome('req-1', [bRow('/tmp/pkg/a.txt'), bRow('/tmp/pkg/b.txt')]));
    const write = checksumListText('md5', [
      { name: 'a.txt', digest: MD5, error: null },
      { name: 'b.txt', digest: MD5, error: null },
    ]);
    const saved = buildWritten(counted, write, 97);
    expect(saved).toMatchObject({ finished: true, saved: { path: '/tmp/pkg.md5', bytes: 97 }, writeRefused: [] });
    const refused = checksumListText('md5', [
      { name: 'a.txt', digest: MD5, error: null },
      { name: 'sub/b.txt', digest: MD5, error: null },
    ]);
    const partial = buildWritten(counted, refused, 33);
    expect(partial.writeRefused).toEqual([
      { name: 'sub/b.txt', reason: 'объект из подкаталога в список не входит' },
    ]);
    const stopped = buildNotWritten(counted, refused);
    expect(stopped).toMatchObject({ finished: true, saved: null });
    expect(stopped.writeRefused).toEqual(partial.writeRefused);
  });
});

describe('строки диалога списка сумм', () => {
  const files = [
    { path: '/tmp/pkg/a.txt', name: 'a.txt' },
    { path: '/tmp/pkg/b.txt', name: 'b.txt' },
  ];
  const start = () => buildStart('req-1', files, { listPath: '/tmp/pkg.md5', algorithm: 'md5' });
  const bRow = (path: string, over: Partial<BuildRow> = {}): BuildRow => ({
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    digest: MD5,
    error: null,
    ...over,
  });
  const bOutcome = (rows: BuildRow[], over: Partial<BuildOutcome> = {}): BuildOutcome => ({
    requestId: 'req-1',
    rows,
    counted: rows.length,
    errored: 0,
    cancelled: false,
    ...over,
  });
  const write = (entries: { name: string; digest: string | null; error: string | null }[]) =>
    checksumListText('md5', entries);

  it('строка объекта называет отпечаток, причину отказа или снятие', () => {
    const running = start();
    expect(buildRowLabel(running.rows[0] as ChecksumBuildRow, running)).toBe('считаю…');
    const done = buildWithOutcome(running, bOutcome([
      bRow('/tmp/pkg/a.txt'),
      bRow('/tmp/pkg/b.txt', { digest: null, error: 'объекта нет на диске' }),
    ]));
    expect(buildRowLabel(done.rows[0] as ChecksumBuildRow, done)).toBe(`посчитано ${MD5}`);
    expect(buildRowLabel(done.rows[1] as ChecksumBuildRow, done)).toBe('отказ: объекта нет на диске');
    const quiet = buildWithOutcome(running, bOutcome([bRow('/tmp/pkg/a.txt')]));
    expect(quiet.rows[1]).toBeDefined();
    expect(buildRowLabel(
      { path: '/tmp/pkg/c.txt', name: 'c.txt', digest: null, error: null, state: 'error' },
      quiet,
    )).toBe('отказ: объект прочитан без отпечатка');
    // Незакрытая строка после закрытого запроса обязана называть снятие, а не «считаю».
    const cancelled = buildWithOutcome(buildCancelRequested(running), bOutcome([bRow('/tmp/pkg/a.txt')], { cancelled: true }));
    expect(buildRowLabel(cancelled.rows[1] as ChecksumBuildRow, cancelled)).toBe('не посчитано: расчёт снят');
    expect(buildRowLabel(cancelled.rows[1] as ChecksumBuildRow, done)).toBe('не посчитано');
  });

  it('счётчик строк разделяет посчитанные, отказавшие и без ответа', () => {
    expect(buildCounts(start().rows)).toEqual({ ok: 0, errored: 0, pending: 2 });
    const state = buildWithOutcome(start(), bOutcome([
      bRow('/tmp/pkg/a.txt'),
      bRow('/tmp/pkg/b.txt', { digest: null, error: 'объекта нет на диске' }),
    ]));
    expect(buildCounts(state.rows)).toEqual({ ok: 1, errored: 1, pending: 0 });
    expect(buildCounts([])).toEqual({ ok: 0, errored: 0, pending: 0 });
  });

  it('строка прогресса считает по числам площадки, а итог по строкам', () => {
    expect(buildProgressLabel(start())).toBe('список сумм: считаю 0 из 2');
    const half = buildWithEvent(start(), {
      requestId: 'req-1',
      row: bRow('/tmp/pkg/a.txt'),
      index: 0,
      remaining: 7,
    });
    // `seen + queue`, а не длина списка: бэкенд снял пустые имена до чтения, и очередь
    // может быть больше списка строк.
    expect(buildProgressLabel(half)).toBe('список сумм: считаю 1 из 8');
    const done = buildWithOutcome(half, bOutcome([bRow('/tmp/pkg/a.txt')]));
    expect(buildProgressLabel(done)).toBe('список сумм: посчитано 1 из 2');
    // Отказавшая строка тоже закрыта: позиция считается по посчитанным И по отказавшим,
    // иначе «посчитано 1 из 2» на двух закрытых строках читалось бы как незакрытый расчёт.
    const mixed = buildWithOutcome(start(), bOutcome([
      bRow('/tmp/pkg/a.txt'),
      bRow('/tmp/pkg/b.txt', { digest: null, error: 'объекта нет на диске' }),
    ]));
    expect(buildCounts(mixed.rows)).toEqual({ ok: 1, errored: 1, pending: 0 });
    expect(buildProgressLabel(mixed)).toBe('список сумм: посчитано 2 из 2');
    const cancelled = buildWithOutcome(
      buildCancelRequested(start()),
      bOutcome([bRow('/tmp/pkg/a.txt')], { cancelled: true }),
    );
    expect(buildProgressLabel(cancelled)).toBe('список сумм: расчёт снят на 1 из 2');
  });

  it('сводка различает расчёт в пути, снятие и записанный файл', () => {
    expect(buildSummaryLabel(start())).toBe('расчёт идёт: список ещё не записан');
    expect(buildSummaryLabel(buildCancelRequested(start()))).toBe(
      'снятие запрошено: список ещё не записан',
    );
    expect(buildSummaryLabel(buildFailed(start(), 'диск недоступен'))).toBe(
      'итог неизвестен: диск недоступен',
    );
    const counted = buildWithOutcome(start(), bOutcome([bRow('/tmp/pkg/a.txt'), bRow('/tmp/pkg/b.txt')]));
    expect(buildSummaryLabel(buildWritten(counted, write([{ name: 'a.txt', digest: MD5, error: null }, { name: 'b.txt', digest: MD5, error: null }]), 97))).toBe(
      'MD5-список записан в /tmp/pkg.md5 (2 объекта, 97 байт)',
    );
    expect(buildSummaryLabel(buildWritten(counted, write([
      { name: 'a.txt', digest: MD5, error: null },
      { name: 'sub/b.txt', digest: MD5, error: null },
    ]), 48))).toBe(
      'MD5-список записан в /tmp/pkg.md5 (2 объекта, 48 байт), не вошло 1 объект',
    );
    expect(buildSummaryLabel(buildNotWritten(counted, write([])))).toBe(
      'список не записан: без отпечатка 2 объекта',
    );
    const stopped = buildNotWritten(
      buildWithOutcome(buildCancelRequested(start()), bOutcome([bRow('/tmp/pkg/a.txt')], { cancelled: true })),
      write([]),
    );
    expect(buildSummaryLabel(stopped)).toBe('список не записан: расчёт снят');
    expect(buildSummaryLabel(buildNotWritten(counted, write([{ name: 'sub/b.txt', digest: MD5, error: null }])))).toBe(
      'список не записан: 1 строка отклонено',
    );
  });

  it('строка журнала называет файл списка, а не имя команды', () => {
    const counted = buildWithOutcome(start(), bOutcome([bRow('/tmp/pkg/a.txt'), bRow('/tmp/pkg/b.txt')]));
    const full = write([{ name: 'a.txt', digest: MD5, error: null }, { name: 'b.txt', digest: MD5, error: null }]);
    expect(buildLogLine(buildWritten(counted, full, 97))).toBe(
      'список сумм: MD5 записан в /tmp/pkg.md5 — 2 объекта',
    );
    const partial = write([{ name: 'a.txt', digest: MD5, error: null }, { name: 'sub/b.txt', digest: MD5, error: null }]);
    expect(buildLogLine(buildWritten(counted, partial, 48))).toBe(
      'список сумм: MD5 записан в /tmp/pkg.md5 — 1 объект, 1 строка отклонено',
    );
    const cancelled = buildNotWritten(
      buildWithOutcome(buildCancelRequested(start()), bOutcome([bRow('/tmp/pkg/a.txt')], { cancelled: true })),
      write([]),
    );
    expect(buildLogLine(cancelled)).toBe('список сумм: /tmp/pkg.md5 не записан (расчёт снят)');
    expect(buildLogLine(buildNotWritten(counted, partial))).toBe(
      'список сумм: /tmp/pkg.md5 не записан — 1 строка отклонено',
    );
    expect(buildLogLine(buildFailed(start(), 'диск недоступен'))).toBe('список сумм: диск недоступен');
  });

  it('список SHA-512 подписывается в сводке своим именем', () => {
    const state = buildStart('req-9', [{ path: '/tmp/pkg/a.txt', name: 'a.txt' }], {
      listPath: '/tmp/pkg.sha512',
      algorithm: 'sha512',
    });
    const closed = buildWithOutcome(state, {
      requestId: 'req-9',
      rows: [{ path: '/tmp/pkg/a.txt', name: 'a.txt', digest: SHA512, error: null }],
      counted: 1,
      errored: 0,
      cancelled: false,
    });
    const saved = buildWritten(
      closed,
      checksumListText('sha512', [{ name: 'a.txt', digest: SHA512, error: null }]),
      160,
    );
    expect(buildSummaryLabel(saved)).toBe('SHA-512-список записан в /tmp/pkg.sha512 (1 объект, 160 байт)');
    expect(buildLogLine(saved)).toBe('список сумм: SHA-512 записан в /tmp/pkg.sha512 — 1 объект');
  });
});

describe('подменю создания списка сумм', () => {
  it('действие подменю несёт метод и читается обратно', () => {
    expect(checksumListAction('md5')).toBe('file.checksumList:md5');
    expect(checksumListAction('crc32')).toBe('file.checksumList:crc32');
    expect(algorithmFromListAction('file.checksumList:sha1')).toBe('sha1');
    expect(algorithmFromListAction('file.checksumList:sha256')).toBe('sha256');
    expect(algorithmFromListAction('file.checksumList:sha512')).toBe('sha512');
    expect(algorithmFromListAction('file.checksumList:crc32')).toBe('crc32');
  });

  it('разбор действия отклоняет чужую приставку и неизвестный метод', () => {
    expect(algorithmFromListAction('file.hash:md5')).toBeNull();
    expect(algorithmFromListAction('file.checksumList')).toBeNull();
    expect(algorithmFromListAction('file.checksumList:blake3')).toBeNull();
    expect(algorithmFromListAction('file.checksumList:')).toBeNull();
    // Страж читает префикс вместе с двоеточием: без него чужое действие вида
    // `file.checksumListZmd5` отдало бы метод после отсечки по длине.
    expect(algorithmFromListAction('file.checksumListZmd5')).toBeNull();
  });

  it('подменю перечисляет методы в порядке таблицы с подписью SFV у CRC32', () => {
    expect(checksumListSubmenu()).toEqual({
      label: 'Создать список сумм',
      children: [
        { label: 'CRC32 (SFV)', action: 'file.checksumList:crc32' },
        { label: 'MD5', action: 'file.checksumList:md5' },
        { label: 'SHA-1', action: 'file.checksumList:sha1' },
        { label: 'SHA-256', action: 'file.checksumList:sha256' },
        { label: 'SHA-512', action: 'file.checksumList:sha512' },
      ],
    });
  });
});
