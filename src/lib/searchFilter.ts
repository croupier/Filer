import type { ContentQuery, SearchAttributes, SearchFilter, SearchKind, SearchRequest } from './files';
import { maskMatches, parseQuery, type QueryPattern } from './matcher';

/// Состояние проверки атрибута: «не проверять» — частый случай, поэтому оно и
/// значение по умолчанию. Зеркало `Option<bool>` из Rust.
export type TriState = 'any' | 'yes' | 'no';

/// Единицы размера в диалоге: двоичные, как и в остальных списках панели —
/// КиБ/МиБ/ГиБ, потому что десятичные «МБ» рядом с ними только путают.
export const SIZE_UNITS = [
  { id: 'b', label: 'Б', bytes: 1 },
  { id: 'kib', label: 'КиБ', bytes: 1024 },
  { id: 'mib', label: 'МиБ', bytes: 1024 * 1024 },
  { id: 'gib', label: 'ГиБ', bytes: 1024 * 1024 * 1024 },
] as const;

export type SizeUnitId = (typeof SIZE_UNITS)[number]['id'];

export function sizeUnitBytes(id: SizeUnitId): number {
  return SIZE_UNITS.find((unit) => unit.id === id)?.bytes ?? 1;
}

export function emptySearchFilter(): SearchFilter {
  return {
    minSize: null,
    maxSize: null,
    modifiedAfter: null,
    modifiedBefore: null,
    kind: 'any',
    emptyDirsOnly: false,
    excludeDirs: [],
    attributes: { hidden: null, system: null, readOnly: null },
  };
}

/// Состояние диалога — строки, а не числа: поле «размер» пустое, а потом
/// недописанное, и превращать это в `0` нельзя (означало бы «любой» или
/// «только пустые файлы» в зависимости от поля).
export interface SearchDraft {
  roots: string[];
  query: string;
  kind: SearchKind;
  minSize: string;
  maxSize: string;
  sizeUnit: SizeUnitId;
  modifiedAfter: string;
  modifiedBefore: string;
  emptyDirsOnly: boolean;
  excludeDirs: string;
  hidden: TriState;
  system: TriState;
  readOnly: TriState;
  showHidden: boolean;
  /// TC 2.6: содержимое файлов ищет обходчик ОС, поэтому его условия живут
  /// отдельно от фильтра имён — маска `query` остаётся маской имён.
  inContent: boolean;
  contentPattern: string;
  contentFixed: boolean;
  contentCase: boolean;
  contentWord: boolean;
}

export function emptyDraft(roots: string[], showHidden: boolean): SearchDraft {
  return {
    roots,
    query: '',
    kind: 'any',
    minSize: '',
    maxSize: '',
    sizeUnit: 'mib',
    modifiedAfter: '',
    modifiedBefore: '',
    emptyDirsOnly: false,
    excludeDirs: '',
    hidden: 'any',
    system: 'any',
    readOnly: 'any',
    showHidden,
    inContent: false,
    contentPattern: '',
    contentFixed: false,
    contentCase: false,
    contentWord: false,
  };
}

/// Число с пробелами и запятой вместо точки: пользователь набирает «1,5» в поле
/// размера. Отрицательное и нечислое — `null`, то есть «не ограничивать».
export function parseSize(text: string, unit: SizeUnitId): number | null {
  const normalized = text.replace(/\s/g, '').replace(',', '.');
  if (!normalized) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.floor(value * sizeUnitBytes(unit));
}

/// Дата из поля `type="date"` (`ГГГГ-ММ-ДД`). Границы считаем по местному часу:
/// «изменён после 1 января» должно включать весь этот день, а не начинаться с
/// полуночи по UTC, иначе восточнее Гринвича пользователь теряет сутки.
export function parseDate(text: string, endOfDay: boolean): number | null {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!matched) return null;
  const [, year, month, day] = matched;
  const date = new Date(Number(year), Number(month) - 1, Number(day),
    endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

function isoDate(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/// Обратный ход: байты → число и единица, которые удобно показать в поле.
/// Округляем до двух знаков и снимаем хвостовые нули, чтобы «1 ГиБ» не стал «1.00».
export function splitSize(bytes: number): { text: string; unit: SizeUnitId } {
  const unit = [...SIZE_UNITS].reverse().find((item) => item.bytes !== 1 && bytes >= item.bytes) ?? SIZE_UNITS[0];
  const value = bytes / unit.bytes;
  const text = String(Number(value.toFixed(2)));
  return { text, unit: unit.id };
}

function triToOption(value: TriState): boolean | null {
  return value === 'any' ? null : value === 'yes';
}

function optionToTri(value: boolean | null): TriState {
  return value === null ? 'any' : value ? 'yes' : 'no';
}

function splitMasks(text: string): string[] {
  return text.split(';').map((part) => part.trim()).filter((part) => part.length > 0);
}

export function draftToFilter(draft: SearchDraft): SearchFilter {
  const attributes: SearchAttributes = {
    hidden: triToOption(draft.hidden),
    system: triToOption(draft.system),
    readOnly: triToOption(draft.readOnly),
  };
  return {
    minSize: parseSize(draft.minSize, draft.sizeUnit),
    maxSize: parseSize(draft.maxSize, draft.sizeUnit),
    modifiedAfter: parseDate(draft.modifiedAfter, false),
    modifiedBefore: parseDate(draft.modifiedBefore, true),
    kind: draft.kind,
    emptyDirsOnly: draft.emptyDirsOnly,
    excludeDirs: splitMasks(draft.excludeDirs),
    attributes,
  };
}

/// Образец содержимого или `null`: пустое поле — не запрос, а невыключенный
/// режим. Обходчик с пустым `-e` выложил бы всё дерево.
export function draftToContent(draft: SearchDraft): Omit<ContentQuery, 'root'> | null {
  const pattern = draft.contentPattern.trim();
  if (!draft.inContent || !pattern) return null;
  const masks = contentFileMasks(draft.query);
  return {
    pattern,
    fixed: draft.contentFixed,
    caseSensitive: draft.contentCase,
    wholeWord: draft.contentWord,
    includeMasks: masks.include,
    excludeMasks: masks.exclude,
    // Поле «Исключить каталоги» работает и здесь: обходчик по содержимому сам
    // решает, в какие папки заходить, и фильтр обхода имён ему не передан.
    excludeDirs: splitMasks(draft.excludeDirs),
  };
}

/// Маска имени в режиме содержимого работает иначе, чем в обходе по именам:
/// обходчик сам решает, какие файлы читать. `!маска` становится исключением
/// файла, остальное — списком включений; без масок читаются все текстовые файлы.
export function contentFileMasks(query: string): { include: string[]; exclude: string[] } {
  const include: string[] = [];
  const exclude: string[] = [];
  for (const part of splitMasks(query)) {
    if (!part.startsWith('!')) {
      include.push(part);
      continue;
    }
    // Обходчик не умеет отрицание дважды: `!!` и `!` сами по себе маской не
    // являются, а строка из одних восклицательных знаков ушла бы в `--exclude`.
    const mask = part.replace(/^!+/, '').trim();
    if (mask) exclude.push(mask);
  }
  return { include, exclude };
}

/// Чем «включён режим содержимого»: кнопка запуска обязана отказать тихо
/// неотправленному образцу, а не запустить обход по именам.
export function contentIsUsable(draft: SearchDraft): boolean {
  return draftToContent(draft) !== null;
}

/// Строка статуса под полями. Здесь же честно сказано, что размер, дата, тип и
/// атрибуты в режиме содержимого не применяются: обходчик читает файлы и ничего
/// не знает про чипы фильтра, а молча проигнорированное условие пользователь
/// прочитал бы как «в дереве таких файлов нет».
export function contentSummary(draft: SearchDraft, filterSummary: string): string {
  const pattern = draft.contentPattern.trim();
  if (!draft.inContent) {
    return filterSummary
      ? `Условия: ${filterSummary}`
      : 'Ограничения кроме имени не заданы — обход найдёт все подходящие по маске.';
  }
  if (!pattern) return 'Режим содержимого включён, но образец пуст: обход не запустится.';
  const flags = [
    draft.contentFixed ? 'буквально' : 'регулярка',
    draft.contentCase ? 'регистр важен' : 'без регистра',
    draft.contentWord ? 'целые слова' : null,
  ]
    .filter((flag): flag is string => Boolean(flag))
    .join(', ');
  const ignored = filterSummary ? ` Размер, дата, тип и атрибуты (${filterSummary}) в этом режиме не проверяются.` : '';
  return `Читаем содержимое по образцу «${pattern}» (${flags}).${ignored}`;
}

export function draftToRequest(draft: SearchDraft): SearchRequest {
  const content = draftToContent(draft);
  return {
    roots: draft.roots.map((root) => root.trim()).filter((root) => root.length > 0),
    query: draft.query.trim(),
    showHidden: draft.showHidden,
    filter: draftToFilter(draft),
    ...(content ? { content } : {}),
  };
}

/// Диалог открывают повторно — по тем же условиям, что показаны в чипах
/// результата. Пустой список корней заменяется текущим каталогом панели.
export function requestToDraft(request: SearchRequest, fallbackRoots: string[]): SearchDraft {
  const draft = emptyDraft(request.roots.length > 0 ? request.roots : fallbackRoots, request.showHidden);
  const min = request.filter.minSize;
  const max = request.filter.maxSize;
  // Одна единица на оба поля: показываем ту, что крупнее, иначе «0.00» и «512»
  // в одном ряду читались бы как разные масштабы.
  const anchor = max ?? min;
  if (anchor !== null && anchor !== undefined) {
    const split = splitSize(anchor);
    draft.sizeUnit = split.unit;
    if (min !== null) draft.minSize = String(Math.round(min / sizeUnitBytes(split.unit)));
    if (max !== null) draft.maxSize = String(Math.round(max / sizeUnitBytes(split.unit)));
  }
  draft.query = request.query;
  draft.kind = request.filter.kind;
  draft.modifiedAfter = request.filter.modifiedAfter === null ? '' : isoDate(request.filter.modifiedAfter);
  draft.modifiedBefore = request.filter.modifiedBefore === null ? '' : isoDate(request.filter.modifiedBefore);
  draft.emptyDirsOnly = request.filter.emptyDirsOnly;
  draft.excludeDirs = request.filter.excludeDirs.join('; ');
  draft.hidden = optionToTri(request.filter.attributes.hidden);
  draft.system = optionToTri(request.filter.attributes.system);
  draft.readOnly = optionToTri(request.filter.attributes.readOnly);
  const content = request.content;
  draft.inContent = Boolean(content?.pattern);
  draft.contentPattern = content?.pattern ?? '';
  draft.contentFixed = content?.fixed ?? false;
  draft.contentCase = content?.caseSensitive ?? false;
  draft.contentWord = content?.wholeWord ?? false;
  return draft;
}

export function isFilterEmpty(filter: SearchFilter): boolean {
  return filter.minSize === null && filter.maxSize === null
    && filter.modifiedAfter === null && filter.modifiedBefore === null
    && filter.kind === 'any' && !filter.emptyDirsOnly
    && filter.excludeDirs.length === 0
    && filter.attributes.hidden === null && filter.attributes.system === null
    && filter.attributes.readOnly === null;
}

function sizeChip(value: number): string {
  const split = splitSize(value);
  return `${split.text} ${SIZE_UNITS.find((unit) => unit.id === split.unit)?.label ?? 'Б'}`;
}

/// Короткие подписи применённых условий — в заголовок результатов: пользователь
/// должен видеть, что список сужен, а не «поиск ничего не нашёл».
export function filterChips(filter: SearchFilter): string[] {
  const chips: string[] = [];
  if (filter.kind === 'files') chips.push('только файлы');
  else if (filter.kind === 'dirs') chips.push('только каталоги');
  if (filter.emptyDirsOnly) chips.push('пустые каталоги');
  if (filter.minSize !== null) chips.push(`размер ≥ ${sizeChip(filter.minSize)}`);
  if (filter.maxSize !== null) chips.push(`размер ≤ ${sizeChip(filter.maxSize)}`);
  if (filter.modifiedAfter !== null) chips.push(`изменён с ${isoDate(filter.modifiedAfter)}`);
  if (filter.modifiedBefore !== null) chips.push(`изменён до ${isoDate(filter.modifiedBefore)}`);
  const attributes: [keyof SearchAttributes, string][] = [
    ['hidden', 'скрытый'], ['system', 'системный'], ['readOnly', 'только для чтения'],
  ];
  for (const [key, label] of attributes) {
    const value = filter.attributes[key];
    if (value === true) chips.push(`${label}: да`);
    else if (value === false) chips.push(`${label}: нет`);
  }
  if (filter.excludeDirs.length > 0) chips.push(`кроме ${filter.excludeDirs.join('; ')}`);
  return chips;
}

export function describeFilter(filter: SearchFilter): string {
  return filterChips(filter).join(' · ');
}

/// Срез объекта для проверки ограничениями — зеркало аргументов
/// `search::passes_filter`. `null` означает «снять не удалось»: тогда условие
/// отбрасывает строку, а не пропускает её, иначе список под фильтром врал бы.
export interface FilterProbe {
  isDir: boolean;
  size: number | null;
  modified: number | null;
  hidden: boolean | null;
  /// Системного атрибута нет ни в macOS, ни в Linux: там «только системные»
  /// означает «ничего», как и в нативном обходе.
  system: boolean | null;
  readOnly: boolean | null;
  /// Пуст ли каталог: неизвестно, если содержимое не читали.
  empty: boolean | null;
}

function attributeAllows(wanted: boolean | null, actual: boolean | null): boolean {
  if (wanted === null) return true;
  return wanted === actual;
}

/// Зеркало `search::passes_filter` — тот же порядок условий: тип, пустые
/// каталоги (он коротко замыкает проверку), размер и дата только для файлов,
/// затем атрибуты. Демо-режим обязан отсеивать ровно как обход в Rust, иначе
/// одно и то же условие в собранном приложении и в превью даёт разные списки.
export function hitPassesFilter(probe: FilterProbe, filter: SearchFilter): boolean {
  if (filter.kind === 'files' && probe.isDir) return false;
  if (filter.kind === 'dirs' && !probe.isDir) return false;
  if (filter.emptyDirsOnly) return probe.isDir && probe.empty === true;
  if (!probe.isDir) {
    if (filter.minSize !== null && (probe.size === null || probe.size < filter.minSize)) return false;
    if (filter.maxSize !== null && (probe.size === null || probe.size > filter.maxSize)) return false;
    if (filter.modifiedAfter !== null || filter.modifiedBefore !== null) {
      if (probe.modified === null) return false;
      if (filter.modifiedAfter !== null && probe.modified < filter.modifiedAfter) return false;
      if (filter.modifiedBefore !== null && probe.modified > filter.modifiedBefore) return false;
    }
  }
  const attributes = filter.attributes;
  return attributeAllows(attributes.hidden, probe.hidden)
    && attributeAllows(attributes.system, probe.system)
    && attributeAllows(attributes.readOnly, probe.readOnly);
}

/// Каталог под исключающей маской — зеркало `search::dir_excluded`: маски уже
/// разобраны `parseQuery`, потому что исключение режет ветку, а не строку.
export function dirExcluded(name: string, masks: QueryPattern[][]): boolean {
  return masks.some((patterns) => maskMatches(name, patterns));
}

export function excludePatterns(excludeDirs: string[]): QueryPattern[][] {
  return excludeDirs.map((mask) => parseQuery(mask));
}
