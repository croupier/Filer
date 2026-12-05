import { baseName } from './format';
import { matchesName, parseQuery, type QueryPattern } from './matcher';
import type { SearchHit } from './files';
import type { Task } from '../types';

/// Следствие завершённой задачи для списка находок (BACKLOG #223). Строки
/// сверяются по полному пути: одноимённые находки из разных подкаталогов —
/// разные строки, и правка по имени удалила бы чужую.
export interface SearchPatch {
  /// Этих путей на диске больше нет: объект удалён или ушёл при перемещении.
  removed: string[];
  /// Путь сменился, объект тот же — строка остаётся на месте и получает новое имя.
  renamed: { from: string; to: string }[];
  /// Каталоги, содержимое которых изменилось: по ним видно, касается ли задача
  /// этого списка.
  touched: string[];
  /// Список мог стать неполным: под корнями появились объекты, которых в нём нет,
  /// либо изменились метаданные под фильтр по размеру или дате.
  incomplete: boolean;
}

export function emptyPatch(): SearchPatch {
  return { removed: [], renamed: [], touched: [], incomplete: false };
}

function parentOf(path: string): string {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  if (index < 0) return '.';
  if (index === 0) return path.slice(0, 1);
  return path.slice(0, index);
}

/// Нормализация только разделитель: регистр на случай-нечувствительных ФС
/// сохраняется в путях как есть, и «`A.txt` ≠ `a.txt`» здесь — не наша выдумка, а
/// то, что показал обход.
function unified(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/// `child` лежит внутри `parent` или является им. Разделитель сводится к `/`:
/// путь из обхода приходит на Windows с `\`, тот же путь из задачи — с `/`, и на
/// строгом сравнении правка молча не применялась бы.
export function underPath(child: string, parent: string): boolean {
  if (!parent) return false;
  const base = unified(parent).replace(/\/+$/, '');
  const value = unified(child).replace(/\/+$/, '');
  if (!base || !value) return false;
  return value === base || value.startsWith(`${base}/`);
}

/// Правила односторонние и это сознательно: снимаем только то, чего гарантированно
/// нет на старом пути, и только после успешно завершённой задачи. Новый объект в
/// список не добавляем — вместо этого `incomplete` и предложение перезапустить
/// обход. Придумать строку хуже, чем попросить пользователя уточнить список:
/// обход занимает секунды, а доверие к списку — нет.
export function patchFromTask(task: Task): SearchPatch {
  switch (task.kind) {
    case 'delete':
      return { ...emptyPatch(), removed: [...task.paths], touched: task.paths.map(parentOf) };
    case 'move':
      // Источник исчезает, а находка оказывается в другом месте тех же корней:
      // строку убираем и помечаем список неполным — на новом месте её нет.
      return { ...emptyPatch(), removed: [...task.sources], touched: [task.destination], incomplete: true };
    case 'copy':
      return { ...emptyPatch(), touched: [task.destination], incomplete: true };
    case 'rename':
      return { ...emptyPatch(), renamed: [{ from: task.from, to: task.to }], touched: [parentOf(task.from)] };
    case 'rename_many':
      return {
        ...emptyPatch(),
        renamed: task.pairs.map((pair) => ({ from: pair.from, to: pair.to })),
        touched: [...new Set(task.pairs.map((pair) => parentOf(pair.from)))],
      };
    case 'mkdir':
      return { ...emptyPatch(), touched: [parentOf(task.path)], incomplete: true };
    case 'touch':
      // Правка mtime под диапазон дат меняет состав найденного, а переснимать
      // метаданные каждой строки на каждое событие мы не будем.
      return { ...emptyPatch(), touched: [parentOf(task.path)], incomplete: true };
    case 'sync':
      // Зеркало удаляет и создаёт неизвестное нам множество объектов внутри
      // приёмника, поэтому здесь только «перезапусти обход».
      return { ...emptyPatch(), touched: [task.destination], incomplete: true };
    case 'hash':
    case 'reveal':
    case 'open':
      return emptyPatch();
  }
}

export function patchIsNoop(patch: SearchPatch): boolean {
  return patch.removed.length === 0 && patch.renamed.length === 0 && !patch.incomplete;
}

/// Касается ли задача этого списка: либо одна из строк попала под снятие или
/// переименование, либо изменённый каталог лежит с корнями обхода в одном
/// поддереве (в том числе выше них — синхронизация приёмника-предка меняет всё
/// найденное внутри).
export function patchAffectsList(patch: SearchPatch, hits: SearchHit[], roots: string[]): boolean {
  const paths = new Set(hits.map((hit) => unified(hit.path)));
  if (patch.removed.some((path) => paths.has(unified(path)))) return true;
  if (patch.renamed.some((pair) => paths.has(unified(pair.from)))) return true;
  return (
    patch.incomplete &&
    patch.touched.some((dir) => roots.some((root) => underPath(dir, root) || underPath(root, dir)))
  );
}

/// Правка строк: снятые уходят, переименованные получают новый путь и имя — и
/// повторно проверяются маской имени, потому что `a.log` → `a.txt` под запросом
/// `*.log` в списке оставаться не должен. Остальные условия (тип, размер, дата,
/// атрибуты, пустота) переименование не меняют, поэтому строка под ними
/// перепроверке не подлежит: `size` и `modified` у объекта те же.
export function applyPatch(
  hits: SearchHit[],
  patch: SearchPatch,
  patterns: QueryPattern[] = parseQuery(''),
): { hits: SearchHit[]; dropped: number; renamed: number } {
  const gone = new Set(patch.removed.map(unified));
  const moved = new Map(patch.renamed.map((pair) => [unified(pair.from), pair.to]));
  let dropped = 0;
  let renamed = 0;
  const next: SearchHit[] = [];
  for (const hit of hits) {
    const key = unified(hit.path);
    if (gone.has(key)) {
      dropped += 1;
      continue;
    }
    const to = moved.get(key);
    if (to === undefined) {
      next.push(hit);
      continue;
    }
    const name = baseName(to);
    renamed += 1;
    if (!matchesName(name, patterns)) {
      dropped += 1;
      continue;
    }
    next.push({ ...hit, path: to, name });
  }
  return { hits: next, dropped, renamed };
}
