import type { ContentHit, SearchHit } from './files';
import type { SearchPatch } from './searchPatch';

/// Строки поиска по содержимому (TC 2.6) — плоский список от обходчика: файл,
/// номер строки, текст. Панели нужен список файлов с совпадениями: строки живут
/// под своим файлом, иначе три находки в одном файле читаются как три файла.
export interface ContentLine {
  line: number;
  text: string;
}

export interface ContentRow {
  /// Точка обхода, из которой пришёл файл: при нескольких корнях одинаковый
  /// `parent` — разные папки.
  root: string;
  parent: string;
  name: string;
  path: string;
  /// Уровень вложенности от корня: 0 — файл лежит в самом корне.
  depth: number;
  /// Совпадения для показа — не больше `cap`.
  lines: ContentLine[];
  /// Сколько совпадений того же файла спрятано за капом.
  hidden: number;
}

/// Сколько строк показывается под файлом: список виртуализирован, и высота строки
/// считается из этого числа, поэтому кап — часть раскладки, а не украшение.
export const CONTENT_LINES_PER_ROW = 3;
export const CONTENT_LINE_HEIGHT = 17;

/// Родительский каталог по пути любого формата. Разделитель берётся из самого
/// пути: обходчик отдаёт путь своей ОС, и в Windows-выдаче бывают и `\`, и `/`
/// (UNC, сетевые шары). Корень диска остаётся корнем, а не пустой строкой.
function parentOf(path: string): string {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  if (index < 0) return '.';
  if (index === 0) return path.slice(0, 1);
  return path.slice(0, index);
}

function baseNameOf(path: string): string {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return index < 0 ? path : path.slice(index + 1);
}

/// Разделители нормализуются только для сравнения: регистр и вид пути, которые
/// отдал обходчик, сохраняются в строке как есть.
function unified(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/// Уровень вложенности файла от корня обхода. Путь вне корня (обходчик отдал
/// другое написание, корень сменил регистр) получает 0: соврать про глубину
/// хуже, чем показать её нулём.
export function contentDepth(root: string, path: string): number {
  const base = unified(root).replace(/\/+$/, '');
  const value = unified(path);
  if (!base || !value.startsWith(`${base}/`)) return 0;
  const rest = value.slice(base.length + 1);
  return rest.split('/').filter((part) => part.length > 0).length - 1;
}

/// группировка находок по файлу: порядок — по первой находке, как в выдаче
/// обходчика. Дубликаты той же строки (обходчик повторил запись, список дописали
/// дважды) схлопываются: две одинаковые строки в списке выглядели бы двумя
/// совпадениями.
export function contentRows(hits: ContentHit[], root: string, cap = CONTENT_LINES_PER_ROW): ContentRow[] {
  const rows: ContentRow[] = [];
  const byPath = new Map<string, ContentRow>();
  const seenLines = new Map<string, Set<number>>();
  for (const hit of hits) {
    if (!hit.path) continue;
    let row = byPath.get(hit.path);
    if (!row) {
      row = {
        root,
        parent: parentOf(hit.path),
        name: baseNameOf(hit.path),
        path: hit.path,
        depth: contentDepth(root, hit.path),
        lines: [],
        hidden: 0,
      };
      byPath.set(hit.path, row);
      seenLines.set(hit.path, new Set<number>());
      rows.push(row);
    }
    const known = seenLines.get(hit.path);
    if (known && known.has(hit.line)) continue;
    if (known) known.add(hit.line);
    if (row.lines.length < cap) row.lines.push({ line: hit.line, text: hit.text });
    else row.hidden += 1;
  }
  return rows;
}

/// Прибавка к высоте строки списка: число показанных совпадений на свою высоту.
/// Саму высоту файла знает только панель (`HIT_ROW_HEIGHT`), поэтому здесь только
/// надбавка: своя формула высоты в двух местах разошлась бы с виртуализацией.
export function contentLinesHeight(lines: ContentLine[] | undefined): number {
  return CONTENT_LINE_HEIGHT * (lines?.length ?? 0);
}

/// Сколько совпадений описывает список: показанные строки плюс спрятанные за
/// капом. Счётчик берётся именно отсюда, а не из числа пакетов обходчика:
/// повторная строка того же файла в выдаче схлопывается, и «найдено» стало бы
/// больше, чем файлов в списке могут показать.
export function contentHitCount(index: ContentIndex): number {
  const shown = Object.values(index.lines).reduce((sum, items) => sum + items.length, 0);
  const hidden = Object.values(index.hidden).reduce((sum, count) => sum + count, 0);
  return shown + hidden;
}

/// Совпадения одного файла, привязанные к его пути: список рисуется по `hits`, а
/// строки текста живут рядом. `Record`, а не `Map`, потому что состояние панели
/// попадает в снимки тестов и должна быть видна ровно та data, что рисуется.
export interface ContentIndex {
  root: string;
  lines: Record<string, ContentLine[]>;
  hidden: Record<string, number>;
}

export interface ContentListView {
  /// Строки того же вида, что отдаёт обход по именам: выделение, перетаскивание,
  /// `SAVELIST` и клавиши панели работают с ними без отдельной ветки.
  hits: SearchHit[];
  index: ContentIndex;
}

/// Находки обходчика → список панели. `size` и `modified` остаются пустыми:
/// обходчик по содержимому их не отдаёт, а выдуманная дата в колонке читалась бы
/// как факт о файле. `isDir` лож по определению — совпадение бывает только в файле.
export function contentListView(
  hits: ContentHit[],
  root: string,
  cap = CONTENT_LINES_PER_ROW,
): ContentListView {
  const rows = contentRows(hits, root, cap);
  const lines: Record<string, ContentLine[]> = {};
  const hidden: Record<string, number> = {};
  const list: SearchHit[] = [];
  for (const row of rows) {
    lines[row.path] = row.lines;
    if (row.hidden > 0) hidden[row.path] = row.hidden;
    list.push({
      name: row.name,
      path: row.path,
      root: row.root,
      isDir: false,
      size: null,
      modified: null,
      hidden: false,
      depth: row.depth,
      parent: row.parent,
    });
  }
  return { hits: list, index: { root, lines, hidden } };
}

/// Слияние списков по каждому корню обхода: панель идёт корнями последовательно,
/// а строка обязана нести свою точку обхода — иначе `parent` из разных корней
/// слипнется в одну группу. При пересекающихся корнях один и тот же файл приходит
/// дважды: строки объединяются по номеру, а не дублируются, иначе одна и та же
/// строка показалась бы двумя совпадениями. После слияние строка может оказаться
/// выше капа одного корня — высота считается по фактическому числу строк, поэтому
/// раскладка не врёт.
export function mergeContentViews(parts: ContentListView[]): ContentListView {
  const hits: SearchHit[] = [];
  const lines: Record<string, ContentLine[]> = {};
  const hidden: Record<string, number> = {};
  for (const part of parts) {
    for (const hit of part.hits) {
      const known = lines[hit.path];
      if (!known) {
        hits.push(hit);
        lines[hit.path] = [...(part.index.lines[hit.path] ?? [])];
        if (part.index.hidden[hit.path]) hidden[hit.path] = part.index.hidden[hit.path];
        continue;
      }
      const seen = new Set(known.map((line) => line.line));
      for (const line of part.index.lines[hit.path] ?? []) {
        if (seen.has(line.line)) continue;
        seen.add(line.line);
        known.push(line);
      }
      const extra = part.index.hidden[hit.path] ?? 0;
      if (extra) hidden[hit.path] = (hidden[hit.path] ?? 0) + extra;
    }
  }
  return { hits, index: { root: parts[0]?.index.root ?? '', lines, hidden } };
}

/// Карта совпавших строк после задачи (BACKLOG #223): строки списка правятся
/// `applyPatch`, и карта обязана идти в ногу — иначе переименованный файл остаётся
/// без показанных строк, а снятый висит в памяти мусором. Сверка по унифицированному
/// пути, как в самом правщике: обходчик отдаёт `\`, задача — `/`.
export function patchContentIndex(index: ContentIndex, patch: SearchPatch): ContentIndex {
  const gone = new Set(patch.removed.map(unified));
  const moved = new Map(patch.renamed.map((pair) => [unified(pair.from), pair.to]));
  const lines: Record<string, ContentLine[]> = {};
  const hidden: Record<string, number> = {};
  for (const [path, items] of Object.entries(index.lines)) {
    const key = unified(path);
    if (gone.has(key)) continue;
    const next = moved.get(key) ?? path;
    lines[next] = items;
    const count = index.hidden[path];
    if (count) hidden[next] = count;
  }
  return { ...index, lines, hidden };
}
