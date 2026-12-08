//! Сверка и создание списков контрольных сумм (TC 1.12, «Проверить CRC-суммы» и
//! «Create Checksum File(s)»).
//!
//! Слой чистый: разбор текста списка, сборка текста списка, разрешение имён в пути,
//! состояние диалога и тексты. Сами суммы считает Rust (`verify_checksums`,
//! `build_checksum_lists`), потому что чтение объекта и запуск хеш-утилиты — площадка,
//! а здесь то, что проверяется без приложения.
//!
//! Донор умеет три входа сверки (`.sandbox/tc-help/dlg_verifysfv.htm`): список в файле,
//! отпечаток из буфера обмена и отпечаток в квадратных скобках в имени файла. Этот
//! слой держит разбор списка — первый вход; остальные не входят в оценку строки
//! плана и остаются в бэклоге.
//!
//! Создание списка читается из донорского диалога (`.sandbox/tc-help/dlg_createsfv.htm`)
//! в усечённом виде: один файл рядом с каталогом источника, имена объектов — только
//! строкой списка. Рекурсия, отдельный список на файл и на подкаталог, поле целевого
//! пути и галка Unix-формата — остаток #343.

import { isRemotePath, joinPath } from './files';
import { formatNumber, pluralize } from './format';
import type { MenuNode } from '../components/MenuSurface';
import type { BuildOutcome, BuildProgress, BuildRow, ChecksumRow, VerifyOutcome, VerifyProgress } from './files';

export type ChecksumAlgorithmId = 'crc32' | 'md5' | 'sha1' | 'sha256' | 'sha512';

/// Длина отпечатка в шестнадцатеричных знаках — единственный признак алгоритма в
/// строке списка: ни `md5sum`, ни SFV метод в строке не называют.
export const CHECKSUM_HEX_LENGTH: Record<ChecksumAlgorithmId, number> = {
  crc32: 8,
  md5: 32,
  sha1: 40,
  sha256: 64,
  sha512: 128,
};

export const CHECKSUM_ALGORITHMS: { id: ChecksumAlgorithmId; label: string }[] = [
  { id: 'crc32', label: 'CRC32' },
  { id: 'md5', label: 'MD5' },
  { id: 'sha1', label: 'SHA-1' },
  { id: 'sha256', label: 'SHA-256' },
  { id: 'sha512', label: 'SHA-512' },
];

export function checksumLabel(algorithm: string): string {
  return CHECKSUM_ALGORITHMS.find((entry) => entry.id === algorithm)?.label ?? algorithm;
}

const BY_LENGTH = new Map<number, ChecksumAlgorithmId>(
  Object.entries(CHECKSUM_HEX_LENGTH).map(([id, length]) => [length, id as ChecksumAlgorithmId]),
);

/// Алгоритм по длине отпечатка. У донора есть совпадающие по длине методы (`BLAKE3`
/// и SHA2-256 в справке), различить которые в списке нечем, но BLAKE3 в списке
/// алгоритмов площадки нет, поэтому длина здесь — признак достаточный.
export function algorithmOfDigest(digest: string): ChecksumAlgorithmId | null {
  return BY_LENGTH.get(digest.length) ?? null;
}

/// Алгоритм по имени файла списка. `.txt` и прочие возвращают `null`: форма строки
/// сама называет длину, и выдумывать метод по расширению нельзя.
export function algorithmFromListName(name: string): ChecksumAlgorithmId | null {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return null;
  switch (lower.slice(dot + 1)) {
    case 'sfv':
      return 'crc32';
    case 'md5':
      return 'md5';
    case 'sha1':
      return 'sha1';
    case 'sha256':
      return 'sha256';
    case 'sha512':
      return 'sha512';
    default:
      return null;
  }
}

/// Потолок строк одного списка. Ограничение нужно не памяти, а payload'у команды:
/// список на миллион строк уехал бы в Rust одним JSON, и снятие нашло бы запрос
/// только после сериализации, а список такого размера — почти всегда не список, а
/// дамп дерева.
export const CHECKSUM_MAX_ENTRIES = 20_000;

/// Потолок чтения списка (байты). Берётся из слоя просмотра: `preview_object` отдаёт
/// окно, а не файл, поэтому «список прочитан не целиком» — отдельный признак, а не
/// молчаливый короткий ответ.
export const CHECKSUM_LIST_MAX_BYTES = 4 * 1024 * 1024;

export interface ChecksumEntry {
  /// Имя объекта так, как напечатано в списке (разделители не тронуты).
  name: string;
  /// Отпечаток в нижнем регистре: SFV пишут заглавными, `md5sum` — строчными, а
  /// сверка обязана быть независимой от регистра.
  digest: string;
  algorithm: ChecksumAlgorithmId;
  /// Номер строки в файле списка, начиная с единицы: отказ называется по строке.
  line: number;
}

export interface ChecksumRefusal {
  line: number;
  text: string;
  reason: string;
}

export interface ChecksumParse {
  entries: ChecksumEntry[];
  refused: ChecksumRefusal[];
  /// Общий метод списка, если все строки одной длины; иначе `null`.
  algorithm: ChecksumAlgorithmId | null;
  /// Тело списка обрезано потолком чтения: сводка не имеет права выглядеть полной.
  truncated: boolean;
  /// Строк в файле, включая комментарии и пустые: по ней видно, сколько съели
  /// комментарии и потолок.
  lines: number;
}

const HEX_ONLY = /^[0-9a-fA-F]+$/;
/// BSD-форма: `SHA256 (файл) = отпечаток`, у части утилит — с двоеточием и методом
/// без регистра (`CRC32 (файл) = …`). Строка с такой формой читается по скобке и
/// знаку, поэтому неизвестный метод в ней отказывает, а не уходит в позиционный
/// разбор: `photo (1) = …` дало бы объект с именем `photo (1) =`.
const BSD_LINE = /^([A-Za-z0-9._-]+)\s*\((.*)\)\s*[:=]\s*([0-9a-fA-F]+)$/;
/// Отделитель имени после отпечатка в GNU-форме: пробелы и необязательный маркер
/// режима `*` (двоичный) или `?` (текстовый). Имя, начинающееся с этих знаков, в
/// списке неразличимо — генераторы так не пишут.
const DIGEST_TAIL = /^\s+[*?]?\s*/;

/// Разбор текста списка. Формы различаются по позиции отпечатка, а метод — по его
/// длине. Подсказка по имени файла обязана совпасть с длиной, иначе строка
/// отказывает, а не считается другим методом: молчаливая подмена метода в сверке
/// сумм опаснее отказа.
export function parseChecksumList(
  text: string,
  options: { fileName?: string; truncated?: boolean } = {},
): ChecksumParse {
  const hint = options.fileName ? algorithmFromListName(options.fileName) : null;
  // Отдельно отсекать BOM нечем: U+FEFF входит в пробельные знаки, и строка
  // обрамляется `trim()` ниже (мутконтроль серии 203 снял ветку как мёртвый код).
  const rows = text.split(/\r\n|\n|\r/);
  const entries: ChecksumEntry[] = [];
  const refused: ChecksumRefusal[] = [];
  let shared: ChecksumAlgorithmId | null = null;
  let mixed = false;

  rows.forEach((rawLine, position) => {
    const line = position + 1;
    const trimmed = rawLine.trim();
    // Пустые строки и комментарии (`;` у SFV, `#` у части генераторов) — не отказ:
    // без этой уступки список с шапкой не читался бы вообще.
    if (trimmed === '' || trimmed.startsWith(';') || trimmed.startsWith('#')) return;
    const parsed = readChecksumLine(trimmed);
    if ('refusal' in parsed) {
      refused.push({ line, text: trimmed, reason: parsed.refusal });
      return;
    }
    const { name, digest } = parsed;
    const detected = algorithmOfDigest(digest);
    if (detected === null) {
      refused.push({
        line,
        text: trimmed,
        reason: `длина отпечатка ${digest.length} ни одному методу не соответствует`,
      });
      return;
    }
    if (hint !== null && detected !== hint) {
      refused.push({
        line,
        text: trimmed,
        reason: `длина отпечатка не совпадает с методом списка (${checksumLabel(hint)})`,
      });
      return;
    }
    if (shared === null) shared = detected;
    else if (shared !== detected) mixed = true;
    entries.push({ name, digest: digest.toLowerCase(), algorithm: detected, line });
  });

  return {
    entries,
    refused,
    algorithm: mixed ? null : shared,
    truncated: options.truncated === true,
    lines: rows.length,
  };
}

/// Одна строка без обрамления: форма определяется позицией отпечатка. Когда
/// шестнадцатеричных колонок две и обе известной длины (`aabbccdd  deadbeef`),
/// выигрывает первая — генераторы списков ставят отпечаток в начало, и это видно по
/// сырой строке в диалоге.
function readChecksumLine(
  line: string,
): { name: string; digest: string } | { refusal: string } {
  const bsd = BSD_LINE.exec(line);
  if (bsd) {
    const [, method, rawName, digest] = bsd;
    // Форма `МЕТОД (имя) = отпечаток` узнаётся по скобке со знаком, поэтому
    // неизвестный метод отказывает, а не трактуется позиционно: имя `photo (1) = …`
    // дало бы путь `photo (1) =` и честный отказ «объекта нет на диске» вместо
    // названной причины.
    const byMethod = algorithmOfLabel(method);
    if (byMethod === null) return { refusal: `метод ${method} в списке алгоритмов не значится` };
    const name = rawName.trim();
    if (!name) return { refusal: 'имя объекта пустое' };
    const byLength = algorithmOfDigest(digest);
    if (byLength === null) return { refusal: `длина отпечатка ${digest.length} неизвестна` };
    if (byMethod !== byLength) {
      return { refusal: `метод ${method} не соответствует длине отпечатка` };
    }
    return { name, digest };
  }
  const tokens = line.split(/\s+/);
  if (tokens.length < 2) return { refusal: 'в строке нет колонки с отпечатком' };
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  if (HEX_ONLY.test(first) && algorithmOfDigest(first) !== null) {
    const name = line.slice(first.length).replace(DIGEST_TAIL, '').trim();
    if (!name) return { refusal: 'имя объекта пустое' };
    return { name, digest: first };
  }
  if (HEX_ONLY.test(last) && algorithmOfDigest(last) !== null) {
    const name = line.slice(0, line.length - last.length).trim();
    if (!name) return { refusal: 'имя объекта пустое' };
    return { name, digest: last };
  }
  if (HEX_ONLY.test(first) || HEX_ONLY.test(last)) {
    const hex = HEX_ONLY.test(first) ? first : last;
    return { refusal: `длина отпечатка ${hex.length} ни одному методу не соответствует` };
  }
  return { refusal: 'в строке нет колонки с отпечатком' };
}

/// Метод по подписи BSD-формы: `MD5`, `SHA1`, `SHA-256`, `CRC32`. Подпись читается
/// без регистра и без разделителей, потому что утилиты пишут `SHA512`, `sha-512` и
/// `crc32` на одном и том же месте строки.
function algorithmOfLabel(method: string): ChecksumAlgorithmId | null {
  const key = method.toLowerCase().replace(/[-_ .]/g, '');
  return CHECKSUM_ALGORITHMS.find((entry) => entry.id === key)?.id ?? null;
}

export interface ChecksumTarget extends ChecksumEntry {
  path: string;
}

export interface ChecksumPlan {
  targets: ChecksumTarget[];
  /// Строки, из которых не получается путь: отказ по форме или по побегу за каталог.
  refused: ChecksumRefusal[];
  /// Повторы пути: сверять объект дважды смысла нет, и строка обязана назвать
  /// причину, по которой второй записи в списке нет.
  duplicates: ChecksumRefusal[];
  /// Список не проверяется целиком (потолок строк или обрезанное тело).
  incomplete: boolean;
}

/// Имена из списка разрешаются относительно каталога самого списка — так делает
/// донор. Абсолютный путь и выход за каталог через `..` отказывают: список — чужой
/// файл, и без отказа он заставил бы читать диск там, где курсор не стоял.
export function checksumPlan(base: string, parse: ChecksumParse): ChecksumPlan {
  const refused: ChecksumRefusal[] = [...parse.refused];
  const duplicates: ChecksumRefusal[] = [];
  const targets: ChecksumTarget[] = [];
  const capped = parse.entries.length > CHECKSUM_MAX_ENTRIES;
  if (capped) {
    refused.push({
      line: parse.entries[CHECKSUM_MAX_ENTRIES]?.line ?? 0,
      text: '',
      reason: `строк больше ${formatNumber(CHECKSUM_MAX_ENTRIES)} — список не проверяется целиком`,
    });
    return { targets, refused, duplicates, incomplete: true };
  }
  const seen = new Map<string, string>();
  for (const entry of parse.entries) {
    const problem = targetProblem(base, entry.name);
    if (problem !== null) {
      refused.push({ line: entry.line, text: entry.name, reason: problem });
      continue;
    }
    const path = checksumTargetPath(base, entry.name);
    const previous = seen.get(path);
    if (previous !== undefined) {
      // Повтор с тем же отпечатком — просто лишняя строка. Повтор с другим
      // отпечатком выбирает за пользователя, какой файл «правильный», поэтому
      // отказывает: сверка не имеет права решать это молча.
      if (previous === entry.digest) {
        duplicates.push({ line: entry.line, text: entry.name, reason: 'такой объект уже есть в списке' });
      } else {
        refused.push({ line: entry.line, text: entry.name, reason: 'тот же объект с другим отпечатком' });
      }
      continue;
    }
    seen.set(path, entry.digest);
    targets.push({ ...entry, path });
  }
  return { targets, refused, duplicates, incomplete: parse.truncated };
}

const WINDOWS_ABSOLUTE = /^[a-zA-Z]:[\\/]/;

function targetProblem(base: string, name: string): string | null {
  if (!name) return 'имя объекта пустое';
  if (isRemotePath(name)) return 'удалённый объект в списке не проверяется';
  if (WINDOWS_ABSOLUTE.test(name) || name.startsWith('\\\\') || name.startsWith('/')) {
    return 'абсолютный путь в списке не используется';
  }
  if (name.startsWith('~')) return 'домашний каталог из списка не разворачивается';
  if (name.split(/[\\/]/).some((segment) => segment === '..')) {
    return 'выход за каталог списка запрещён';
  }
  if (!base) return 'каталог списка неизвестен';
  return null;
}

/// Разделители списка не сохраняются: сборка пути идёт по сепаратору каталога,
/// поэтому список с `dir\file`, открытый на POSIX, читается как относительный путь,
/// а не как одно имя с обратными косыми чертами.
export function checksumTargetPath(base: string, name: string): string {
  const parts = name
    .replace(/[\\/]+/g, '/')
    .split('/')
    .filter((part) => part !== '' && part !== '.');
  return parts.reduce<string>((acc, part) => joinPath(acc, part), base);
}

/// План по одному файлу списка. Имя нужно для строк отказа: при помеченных `a.sfv`
/// и `b.md5` номер строки без имени списка указал бы не туда.
export interface ChecksumListPlan {
  list: string;
  plan: ChecksumPlan;
}

/// Слияние планов нескольких списков в одну очередь сверки. Объект, который уже
/// сверяется из другого списка, снимается как повтор, а с другим отпечатком —
/// отказывает: две разные ожидания на один путь — это вопрос к пользователю, а не к
/// диску. Порядок целей — порядок списков, затем порядок строк внутри списка.
export function mergeChecksumPlans(plans: ChecksumListPlan[]): ChecksumPlan {
  const targets: ChecksumTarget[] = [];
  const refused: ChecksumRefusal[] = [];
  const duplicates: ChecksumRefusal[] = [];
  const seen = new Map<string, string>();
  for (const { list, plan } of plans) {
    for (const refusal of plan.refused) {
      refused.push({ ...refusal, text: `${list}: ${refusal.text}` });
    }
    for (const duplicate of plan.duplicates) {
      duplicates.push({ ...duplicate, text: `${list}: ${duplicate.text}` });
    }
    for (const target of plan.targets) {
      const previous = seen.get(target.path);
      if (previous !== undefined) {
        if (previous === target.digest) {
          duplicates.push({
            line: target.line,
            text: `${list}: ${target.name}`,
            reason: 'такой объект уже сверяется из другого списка',
          });
        } else {
          refused.push({
            line: target.line,
            text: `${list}: ${target.name}`,
            reason: 'тот же объект с другим отпечатком',
          });
        }
        continue;
      }
      seen.set(target.path, target.digest);
      targets.push(target);
    }
  }
  return {
    targets,
    refused,
    duplicates,
    incomplete: plans.some(({ plan }) => plan.incomplete),
  };
}

/// Строки диалога строятся по плану и начинаются незакрытыми. `pending` у результата
/// значит «ответа ещё нет», и диалог обязан показать ожидание, а не «не совпало».
export function verifyInitialRows(targets: ChecksumTarget[]): ChecksumRow[] {
  return targets.map((target) => ({
    path: target.path,
    name: target.name,
    algorithm: target.algorithm,
    expected: target.digest,
    actual: null,
    state: 'pending',
    error: null,
  }));
}

export interface VerifyState {
  requestId: string;
  rows: ChecksumRow[];
  finished: boolean;
  cancelled: boolean;
  error: string | null;
  /// Позиция сверки с бэкенда: сколько объектов проверено и сколько осталось.
  seen: number;
  queue: number;
  /// Список читался с потолком либо был длиннее потолка: «всё сошлось» при таком
  /// теле врёт, поэтому признак несёт состояние, а не пересчитывается из строк.
  incomplete: boolean;
  /// Отказанные строки списка (форма, путь) — показываются отдельным списком.
  parseRefused: ChecksumRefusal[];
  duplicates: ChecksumRefusal[];
}

export function verifyStart(
  requestId: string,
  targets: ChecksumTarget[],
  plan: ChecksumPlan,
): VerifyState {
  return {
    requestId,
    rows: verifyInitialRows(targets),
    finished: false,
    cancelled: false,
    error: null,
    seen: 0,
    queue: targets.length,
    incomplete: plan.incomplete,
    parseRefused: plan.refused,
    duplicates: plan.duplicates,
  };
}

/// Снято по запросу пользователя: до ответа команды строка обязана называть
/// действие, иначе «снято» неотличимо от «сверяю».
export function verifyCancelRequested(state: VerifyState): VerifyState {
  return state.cancelled ? state : { ...state, cancelled: true };
}

/// Слияние события потока по пути, а не по индексу: бэкенд снимает дубликаты и
/// `trim`-ит имена, поэтому порядки могут разойтись. Чужой `requestId` отбрасывается
/// целиком — сверку можно перезапустить, не закрывая диалог.
export function verifyWithEvent(state: VerifyState, event: VerifyProgress): VerifyState {
  if (event.requestId !== state.requestId) return state;
  const rows = state.rows.map((row) =>
    row.path === event.row.path && row.state === 'pending' ? event.row : row,
  );
  return { ...state, rows, seen: event.index + 1, queue: event.remaining };
}

/// Итоговый ответ команды: дописывает строки, которых поток не коснулся, и закрывает
/// запрос. Порядок строк не меняется — список построен по запросу пользователя.
export function verifyWithOutcome(state: VerifyState, outcome: VerifyOutcome): VerifyState {
  if (outcome.requestId !== state.requestId) return state;
  const byPath = new Map(outcome.rows.map((row) => [row.path, row]));
  const rows = state.rows.map((row) =>
    row.state === 'pending' ? byPath.get(row.path) ?? row : row,
  );
  return {
    ...state,
    rows,
    finished: true,
    queue: 0,
    seen: rows.reduce((count, row) => count + (row.state === 'pending' ? 0 : 1), 0),
    cancelled: state.cancelled || outcome.cancelled,
  };
}

export function verifyFailed(state: VerifyState, message: string): VerifyState {
  return { ...state, finished: true, error: message };
}

export interface VerifyTotals {
  ok: number;
  failed: number;
  missing: number;
  errored: number;
  pending: number;
}

export function verifyTotals(rows: ChecksumRow[]): VerifyTotals {
  const totals: VerifyTotals = { ok: 0, failed: 0, missing: 0, errored: 0, pending: 0 };
  for (const row of rows) {
    if (row.state === 'ok') totals.ok += 1;
    else if (row.state === 'fail') totals.failed += 1;
    else if (row.state === 'missing') totals.missing += 1;
    else if (row.state === 'error') totals.errored += 1;
    else totals.pending += 1;
  }
  return totals;
}

/// Строка объекта: вердикт и, при расхождении, посчитанный отпечаток. Метод
/// подписывается в каждой строке, потому что смешанный список — не выдумка: `.txt`
/// кладут рядом MD5 и SHA-256, а `algorithm` у строк тогда разный.
export function verifyRowLabel(row: ChecksumRow, state: VerifyState): string {
  if (row.state === 'pending') {
    if (!state.finished) return 'сверяю…';
    return state.cancelled ? 'не сверено: сверка снята' : 'не сверено';
  }
  const method = checksumLabel(row.algorithm);
  if (row.state === 'ok') return `${method}: совпало`;
  if (row.state === 'missing') return `${method}: объекта нет на диске`;
  if (row.state === 'error') return `${method}: ${row.error ?? 'нет доступа'}`;
  return `${method}: не совпало, посчитано ${row.actual ?? '—'}`;
}

/// Сводка под списком: числа согласованы с существительным, потому что counts
/// разные («1 объект» и «5 объектов»), а машинный `formatCount` называет объект и в
/// строке про строки списка.
export function verifySummaryLabel(state: VerifyState): string {
  if (state.error !== null) return `итог неизвестен: ${state.error}`;
  const totals = verifyTotals(state.rows);
  const objects = (count: number) => pluralize(count, 'объект', 'объекта', 'объектов');
  const parts = [
    `итог: совпало ${objects(totals.ok)}`,
    `не совпало ${objects(totals.failed)}`,
  ];
  if (totals.missing > 0) parts.push(`нет на диске ${objects(totals.missing)}`);
  if (totals.errored > 0) parts.push(`без доступа ${objects(totals.errored)}`);
  if (totals.pending > 0) parts.push(`не сверено ${objects(totals.pending)}`);
  if (state.parseRefused.length > 0) {
    parts.push(`отклонено ${pluralize(state.parseRefused.length, 'строка', 'строки', 'строк')} списка`);
  }
  if (state.duplicates.length > 0) {
    parts.push(`снято ${pluralize(state.duplicates.length, 'повтор', 'повтора', 'повторов')}`);
  }
  if (state.incomplete) parts.push('список проверен не целиком');
  return parts.join(', ');
}

/// Строка над списком: позиция сверки по числам бэкенда. Пока запрос в пути, это
/// строки потока; после ответа — сколько строк реально получили вердикт.
export function verifyProgressLabel(state: VerifyState): string {
  if (!state.finished) {
    return `сверка сумм: проверяю ${formatNumber(state.seen)} из ${formatNumber(state.seen + state.queue)}`;
  }
  const measured = state.rows.reduce((count, row) => count + (row.state === 'pending' ? 0 : 1), 0);
  const tail = ` ${formatNumber(measured)} из ${formatNumber(state.rows.length)}`;
  if (state.cancelled) return `сверка сумм: снята на${tail}`;
  return `сверка сумм: сверено${tail}`;
}

/// Строка журнала: действие называет результат, а не имя команды. Расхождение и
/// снятие обязаны читаться разными словами — «не совпало» и «снято» значат разное.
/// «Всё сошлось» печатается только по полному списку: отклонённые строки и обрезанное
/// тело значат, что часть объектов не сверялась вообще.
export function verifyLogLine(state: VerifyState): string {
  const totals = verifyTotals(state.rows);
  if (state.error !== null) return `сверка сумм: ${state.error}`;
  const tail = state.cancelled ? ' (снято)' : '';
  const bad = totals.failed + totals.missing + totals.errored;
  const complete = bad === 0 && totals.pending === 0 && !state.incomplete && state.parseRefused.length === 0;
  if (complete) {
    return `сверка сумм: всё сошлось — ${pluralize(state.rows.length, 'объект', 'объекта', 'объектов')}${tail}`;
  }
  return `сверка сумм: совпало ${formatNumber(totals.ok)}, расхождение у ${formatNumber(bad)} из ${formatNumber(state.rows.length)}${tail}`;
}

/// Фильтр «Только ошибки» (донорская галка «Only Errors»). Незакрытая строка во
/// время сверки остаётся видимой: иначе окно выглядело бы пустым посреди работы, а
/// после закрытия — нечем, кроме как расхождением.
export function verifyVisibleRows(rows: ChecksumRow[], onlyErrors: boolean, running: boolean): ChecksumRow[] {
  if (!onlyErrors) return rows;
  return rows.filter((row) => row.state !== 'ok' && (running || row.state !== 'pending'));
}

/// Отбор списков от выделения пользователя: это файлы списков, а не объекты сверки.
/// Причина — текст, а не исключение: отказ показывается в том же диалоге.
export function checksumListsRequest(
  marked: { path: string; name: string; isDir: boolean }[],
  cursor: { path: string; name: string; isDir: boolean } | null,
): { lists: { path: string; name: string }[] } | { refusal: string } {
  const picked = marked.length > 0 ? marked : cursor === null ? [] : [cursor];
  if (picked.length === 0) {
    return { refusal: 'нечего сверять: ни один список не помечен и курсор не стоит на строке' };
  }
  const remote = picked.find((entry) => isRemotePath(entry.path));
  if (remote !== undefined) {
    return { refusal: `сверка по списку на удалённом объекте не делается: ${remote.name}` };
  }
  const dir = picked.find((entry) => entry.isDir);
  if (dir !== undefined) {
    return { refusal: `список должен быть файлом, а не каталогом: ${dir.name}` };
  }
  const lists = picked
    .filter((entry) => entry.path.trim() !== '')
    .map((entry) => ({ path: entry.path.trim(), name: entry.name || entry.path }));
  if (lists.length === 0) return { refusal: 'нечего сверять: пути списков пусты' };
  return { lists };
}

/// Каталог, относительно которого список разрешает имена: каталог самого списка, а
/// не каталог панели — иначе сверка сравнила бы другие файлы. Пустой ответ значит
/// «имя без разделителя»: список лежит не в каталоге, и план на этом отказывает.
export function checksumListDirectory(listPath: string): string {
  const index = Math.max(listPath.lastIndexOf('/'), listPath.lastIndexOf('\\'));
  if (index < 0) return '';
  const head = listPath.slice(0, index);
  // `/a.sfv` — корень POSIX, `C:\a.sfv` — корень диска: срез без разделителя дал бы
  // каталог `C:`, относительно которого имя читается в текущем каталоге диска.
  if (head === '') return '/';
  if (/^[a-zA-Z]:$/.test(head)) return `${head}${listPath[index]}`;
  return head;
}

/// Форма записи списка. Она выбирается методом, а не пользователем: CRC32 донор
/// пишет в SFV (`имя  ОТПЕЧАТОК`), а MD5 и SHA — в GNU-форму (`отпечаток  имя`),
/// которую понимают `md5sum` и `sha256sum` на площадке. BSD-форма остаётся только
/// читаемой: генератор с скобками донор не предлагает (#343).
export type ChecksumListFormat = 'sfv' | 'gnu';

export function checksumListFormat(algorithm: ChecksumAlgorithmId): ChecksumListFormat {
  return algorithm === 'crc32' ? 'sfv' : 'gnu';
}

/// Расширение файла списка. `.sfv` только у CRC32: подсказка методу по имени списка
/// (`algorithmFromListName`) обязана совпасть с длиной отпечатков внутри файла, иначе
/// собственный список читался бы с отказом по каждой строке.
export function checksumListExtension(algorithm: ChecksumAlgorithmId): string {
  return algorithm === 'crc32' ? 'sfv' : algorithm;
}

/// Путь списка рядом с каталогом источников: `<имя каталога>.<метод>`. У корневого
/// каталога имени нет, поэтому там файл называется `CHECKSUMS.<метод>` — пустая база
/// дала бы скрытый `.md5` без названия либо `C:.md5` в корне диска.
export function checksumListFilePath(dir: string, algorithm: ChecksumAlgorithmId): string {
  const head = dir.replace(/[\\/]+$/, '');
  const driveRoot = /^[a-zA-Z]:$/.test(head);
  const rootLike = head === '' || driveRoot;
  // Разделитель берётся из пути каталога, а не из обрезанной головы: список ложится
  // рядом с ним, и `C:\` обязан дать `C:\CHECKSUMS.md5`, а не смешанный путь.
  // POSIX-путь с обратной косой чертой внутри имени остаётся именем, а не путём.
  const separator = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  const name = rootLike ? 'CHECKSUMS' : head;
  const prefix = head === '' ? '/' : rootLike ? `${head}${separator}` : '';
  return `${prefix}${name}.${checksumListExtension(algorithm)}`;
}

/// Объект, для которого есть (или нет) посчитанный отпечаток. `digest === null` —
/// объект прочитан без результата: его сняли с диска, отменили чтение, либо утилита
/// площадки отказала. Такая строка не имеет права молча исчезнуть из списка.
export interface ChecksumDigestEntry {
  name: string;
  digest: string | null;
  error: string | null;
}

export interface ChecksumListWrite {
  /// Готовый текст файла; пустой — писать нечего.
  text: string;
  written: number;
  refused: { name: string; reason: string }[];
}

/// Чем имя объекта ломает строку списка. Разборщик обрамляет строку и различает
/// колонки по позиции отпечатка, поэтому каждый случай вернул бы из записанного файла
/// другое имя или другой отпечаток, чем лежал на диске.
function listNameProblem(name: string, format: ChecksumListFormat): string | null {
  if (name === '') return 'имя объекта пустое';
  if (name !== name.trim()) return 'имя объекта обрамлено пробельными знаками';
  if (/[\r\n]/.test(name)) return 'в имени объекта есть перевод строки';
  if (/[\\/]/.test(name)) return 'объект из подкаталога в список не входит';
  if (name.startsWith(';') || name.startsWith('#')) {
    return 'имя объекта похоже на комментарий списка';
  }
  if (format === 'gnu' && /^[*?]/.test(name)) {
    return 'имя объекта похоже на маркер режима GNU';
  }
  // В SFV имя стоит на месте отпечатка, поэтому шестнадцатеричное имя читалось бы
  // первой колонкой: разборщик берёт отпечаток оттуда, где он известен по длине.
  if (format === 'sfv' && HEX_ONLY.test(name) && algorithmOfDigest(name) !== null) {
    return 'имя объекта похоже на отпечаток: колонки списка поменяются местами';
  }
  return null;
}

/// Текст списка по посчитанным отпечаткам. Переводы строк — как у донора по
/// умолчанию (CRLF) для SFV, а GNU пишется с LF, потому что список читают утилиты
/// площадки, для которых `\r` внутри имени — часть имени. Строки без отпечатка и
/// имена, ломающие формат, уходят в отказы, а не в файл: молча усечённый список
/// выглядит как полный.
export function checksumListText(
  algorithm: ChecksumAlgorithmId,
  entries: ChecksumDigestEntry[],
): ChecksumListWrite {
  const format = checksumListFormat(algorithm);
  const eol = format === 'sfv' ? '\r\n' : '\n';
  const length = CHECKSUM_HEX_LENGTH[algorithm];
  const lines: string[] = [];
  const refused: { name: string; reason: string }[] = [];
  for (const entry of entries) {
    const problem = listNameProblem(entry.name, format);
    if (problem !== null) {
      refused.push({ name: entry.name, reason: problem });
      continue;
    }
    if (entry.digest === null) {
      refused.push({
        name: entry.name,
        reason: entry.error ? `объект прочитан без отпечатка: ${entry.error}` : 'объект прочитан без отпечатка',
      });
      continue;
    }
    if (entry.digest.length !== length) {
      refused.push({
        name: entry.name,
        reason: `длина отпечатка ${entry.digest.length} не соответствует методу ${checksumLabel(algorithm)}`,
      });
      continue;
    }
    // Длина подходит, а алфавит нет: печатать такое в список нельзя, разборщик
    // отклонит строку, и пользователь увидит отказ только при сверке.
    if (!HEX_ONLY.test(entry.digest)) {
      refused.push({
        name: entry.name,
        reason: `в отпечатке метода ${checksumLabel(algorithm)} есть не шестнадцатеричный знак`,
      });
      continue;
    }
    // SFV печатает CRC32 заглавными (так пишет донор), GNU — строчными (так пишут
    // `md5sum` и `sha256sum`). Разборщик регистр снимает, поэтому круг замыкается.
    const digest = format === 'sfv' ? entry.digest.toUpperCase() : entry.digest.toLowerCase();
    lines.push(format === 'sfv' ? `${entry.name}  ${digest}` : `${digest}  ${entry.name}`);
  }
  return { text: lines.length === 0 ? '' : lines.join(eol) + eol, written: lines.length, refused };
}

/// Отбор объектов для записи списка: помеченные, а без пометки — строка под курсором.
/// Каталог в список не входит: обход подкаталогов донора — остаток #343, и молча
/// пропустить каталог значит выдать частичный список за полный.
export function checksumBuildRequest(
  marked: { path: string; name: string; isDir: boolean }[],
  cursor: { path: string; name: string; isDir: boolean } | null,
  dirPath: string,
  algorithm: ChecksumAlgorithmId,
): { files: { path: string; name: string }[]; listPath: string } | { refusal: string } {
  const picked = marked.length > 0 ? marked : cursor === null ? [] : [cursor];
  if (picked.length === 0) {
    return { refusal: 'нечего записывать: ни один объект не помечен и курсор не стоит на строке' };
  }
  // Имя печатается как есть: срез пробелов превратил бы объект « spaced.txt » в
  // «spaced.txt», и список сверялся бы с другим файлом. Такое имя отклоняется
  // генератором, а не подменяется, поэтому здесь имена не обрамляются.
  const named = (entry: { path: string; name: string }) =>
    entry.name === '' ? entry.path : entry.name;
  const remote = picked.find((entry) => isRemotePath(entry.path));
  if (remote !== undefined) {
    return { refusal: `список сумм на удалённом объекте не пишется: ${named(remote)}` };
  }
  const dir = picked.find((entry) => entry.isDir);
  if (dir !== undefined) {
    return { refusal: `объект должен быть файлом, а не каталогом: ${named(dir)}` };
  }
  const blank = picked.find((entry) => entry.path === '');
  if (blank !== undefined) {
    // Молча выбросить объект из запроса — значит выдать частичный список за полный.
    return { refusal: `у объекта «${blank.name}» нет пути — список не пишется` };
  }
  if (picked.length > CHECKSUM_MAX_ENTRIES) {
    return {
      refusal: `объектов больше ${formatNumber(CHECKSUM_MAX_ENTRIES)} — список не пишется целиком`,
    };
  }
  if (dirPath === '') return { refusal: 'каталог для списка неизвестен' };
  return {
    files: picked.map((entry) => ({ path: entry.path, name: named(entry) })),
    listPath: checksumListFilePath(dirPath, algorithm),
  };
}

/// Строка диалога создания списка: объект, его отпечаток и отказ. Состояние
/// выводится на фронте, а не приходит с площадки: незакрытую строку диалог держит
/// сам, пока поток до неё не дошёл.
export interface ChecksumBuildRow {
  path: string;
  name: string;
  digest: string | null;
  error: string | null;
  state: 'pending' | 'ok' | 'error';
}

export interface BuildState {
  requestId: string;
  listPath: string;
  algorithm: ChecksumAlgorithmId;
  rows: ChecksumBuildRow[];
  finished: boolean;
  cancelled: boolean;
  error: string | null;
  /// Позиция расчёта с бэкенда: сколько объектов посчитано и сколько осталось.
  seen: number;
  queue: number;
  /// Записанный файл: путь и размер ответила площадка. «Посчитано» и «записано» —
  /// разные итоги: без признака диалог показал бы список отпечатков как готовый файл.
  /// Размера как отдельного поля нет: он существует только у записанного файла, а
  /// «не записан, но 0 байт» читалось бы как пустой файл, которого запись не делает.
  saved: { path: string; bytes: number } | null;
  /// Строки, не попавшие в файл (нет отпечатка, имя ломает форму). Они обязаны
  /// читаться под списком, иначе частичный список выглядит полным.
  writeRefused: { name: string; reason: string }[];
}

function buildRow(row: BuildRow): ChecksumBuildRow {
  return { ...row, state: row.digest === null ? 'error' : 'ok' };
}

export function buildStart(
  requestId: string,
  files: { path: string; name: string }[],
  options: { listPath: string; algorithm: ChecksumAlgorithmId },
): BuildState {
  return {
    requestId,
    listPath: options.listPath,
    algorithm: options.algorithm,
    rows: files.map((file) => ({
      path: file.path,
      name: file.name,
      digest: null,
      error: null,
      state: 'pending',
    })),
    finished: false,
    cancelled: false,
    error: null,
    seen: 0,
    queue: files.length,
    saved: null,
    writeRefused: [],
  };
}

/// Снятие по кнопке: до ответа команды строки обязаны называть действие, иначе
/// «снято» неотличимо от «считаю».
export function buildCancelRequested(state: BuildState): BuildState {
  return state.cancelled ? state : { ...state, cancelled: true };
}

/// Слияние события потока по пути, а не по индексу: бэкенд снимает пустые имена до
/// обращения к диску, поэтому порядки могут разойтись. Чужой `requestId` отбрасывается
/// целиком — расчёт можно перезапустить, не закрывая диалог.
export function buildWithEvent(state: BuildState, event: BuildProgress): BuildState {
  if (event.requestId !== state.requestId) return state;
  const rows = state.rows.map((row) =>
    row.path === event.row.path && row.state === 'pending' ? buildRow(event.row) : row,
  );
  return { ...state, rows, seen: event.index + 1, queue: event.remaining };
}

/// Итоговый ответ команды: дописывает строки, которых поток не коснулся, и закрывает
/// запрос. Порядок строк не меняется — он задан выделением пользователя.
export function buildWithOutcome(state: BuildState, outcome: BuildOutcome): BuildState {
  if (outcome.requestId !== state.requestId) return state;
  const byPath = new Map(outcome.rows.map((row) => [row.path, row]));
  const rows = state.rows.map((row) =>
    row.state === 'pending' ? (byPath.get(row.path) ? buildRow(byPath.get(row.path)!) : row) : row,
  );
  return {
    ...state,
    rows,
    finished: true,
    queue: 0,
    seen: rows.reduce((count, row) => count + (row.state === 'pending' ? 0 : 1), 0),
    cancelled: state.cancelled || outcome.cancelled,
  };
}

export function buildFailed(state: BuildState, message: string): BuildState {
  return { ...state, finished: true, error: message };
}

/// Файл записан: `bytes` — ответ площадки, а не длина строки: список читается как
/// есть, и расхождение длины означает, что писался другой текст.
export function buildWritten(state: BuildState, write: ChecksumListWrite, bytes: number): BuildState {
  return {
    ...state,
    finished: true,
    saved: { path: state.listPath, bytes },
    writeRefused: write.refused,
  };
}

/// Файл не записан: причин у этого две — все строки отклонены формой либо расчёт снят,
/// и обе обязаны называться в диалоге, а не молчать пустым списком.
export function buildNotWritten(state: BuildState, write: ChecksumListWrite): BuildState {
  return { ...state, finished: true, saved: null, writeRefused: write.refused };
}

/// Строка объекта: отпечаток или причина, по которой его нет.
export function buildRowLabel(row: ChecksumBuildRow, state: BuildState): string {
  if (row.state === 'pending') {
    if (!state.finished) return 'считаю…';
    return state.cancelled ? 'не посчитано: расчёт снят' : 'не посчитано';
  }
  if (row.digest !== null) return `посчитано ${row.digest}`;
  return row.error ? `отказ: ${row.error}` : 'отказ: объект прочитан без отпечатка';
}

export function buildCounts(rows: ChecksumBuildRow[]): { ok: number; errored: number; pending: number } {
  let ok = 0;
  let errored = 0;
  let pending = 0;
  for (const row of rows) {
    if (row.state === 'ok') ok += 1;
    else if (row.state === 'error') errored += 1;
    else pending += 1;
  }
  return { ok, errored, pending };
}

/// Строка над списком: позиция расчёта по числам бэкенда. Пока запрос в пути, это
/// строки потока; после ответа — сколько строк реально получили отпечаток.
export function buildProgressLabel(state: BuildState): string {
  if (!state.finished) {
    return `список сумм: считаю ${formatNumber(state.seen)} из ${formatNumber(state.seen + state.queue)}`;
  }
  const measured = buildCounts(state.rows).ok + buildCounts(state.rows).errored;
  const tail = ` ${formatNumber(measured)} из ${formatNumber(state.rows.length)}`;
  if (state.cancelled) return `список сумм: расчёт снят на${tail}`;
  return `список сумм: посчитано${tail}`;
}

/// Сводка под списком: записанный файл называется путём и размером, неотписанные
/// строки — числом с причиной, снятие — отдельной строкой. «Готово» без пути списка
/// нечем проверить.
export function buildSummaryLabel(state: BuildState): string {
  if (state.error !== null) return `итог неизвестен: ${state.error}`;
  // Пока запрос в пути, слова «не записан» не про результат: иначе нажатие «Отмена»
  // выглядело бы готовым итогом, а строки без отпечатка — отказом метода.
  if (!state.finished) {
    return state.cancelled
      ? 'снятие запрошено: список ещё не записан'
      : 'расчёт идёт: список ещё не записан';
  }
  const objects = pluralize(state.rows.length, 'объект', 'объекта', 'объектов');
  if (state.saved !== null) {
    const parts = [
      `${checksumLabel(state.algorithm)}-список записан в ${state.saved.path} (${objects}, ${formatNumber(state.saved.bytes)} байт)`,
    ];
    if (state.writeRefused.length > 0) {
      parts.push(
        `не вошло ${pluralize(state.writeRefused.length, 'объект', 'объекта', 'объектов')}`,
      );
    }
    return parts.join(', ');
  }
  if (state.cancelled) return 'список не записан: расчёт снят';
  if (state.writeRefused.length > 0) {
    return `список не записан: ${pluralize(state.writeRefused.length, 'строка', 'строки', 'строк')} отклонено`;
  }
  return `список не записан: без отпечатка ${objects}`;
}

/// Строка журнала: результат называет файл, а не имя команды. Частичный список обязан
/// читаться частичным — «записан N объектов» без отказов врал бы.
export function buildLogLine(state: BuildState): string {
  if (state.error !== null) return `список сумм: ${state.error}`;
  if (state.saved === null) {
    const refused = state.writeRefused.length;
    const tail = refused > 0 ? ` — ${pluralize(refused, 'строка', 'строки', 'строк')} отклонено` : '';
    return `список сумм: ${state.listPath} не записан${state.cancelled ? ' (расчёт снят)' : ''}${tail}`;
  }
  const refused = state.writeRefused.length;
  const tail = refused > 0 ? `, ${pluralize(refused, 'строка', 'строки', 'строк')} отклонено` : '';
  // Признака снятия здесь нет сознательно: приложение не пишет файл, когда расчёт снят,
  // поэтому «записан и снят» — несуществующее состояние (замер мутконтроля 08.12, серия 204).
  const written = pluralize(state.rows.length - refused, 'объект', 'объекта', 'объектов');
  return `список сумм: ${checksumLabel(state.algorithm)} записан в ${state.saved.path} — ${written}${tail}`;
}

/// Действие листа подменю «Создать список сумм»: `file.checksumList:md5` — та же
/// схема с двоеточием, что у подменю «Хеш», поэтому разбор в обработчике меню один.
export function checksumListAction(algorithm: ChecksumAlgorithmId): string {
  return `file.checksumList:${algorithm}`;
}

/// Обратный разбор действия: `null` значит, что это не пункт создания списка. Метод
/// обязан быть в таблице, иначе действие уехало бы в расчёт с неизвестным методом.
export function algorithmFromListAction(action: string): ChecksumAlgorithmId | null {
  if (!action.startsWith('file.checksumList:')) return null;
  const id = action.slice('file.checksumList:'.length);
  return id in CHECKSUM_HEX_LENGTH ? (id as ChecksumAlgorithmId) : null;
}

/// Подменю создания списка. CRC32 подписывается форматом: только он пишется в SFV,
/// и пользователю важно видеть расширение будущего файла.
export function checksumListSubmenu(): MenuNode {
  return {
    label: 'Создать список сумм',
    children: CHECKSUM_ALGORITHMS.map((entry) => ({
      label: entry.id === 'crc32' ? 'CRC32 (SFV)' : entry.label,
      action: checksumListAction(entry.id),
    })),
  };
}
