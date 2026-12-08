import { hostOnlyEntry, joinPath, rootDirectory } from './files';

/// Шаг навигации панели (WINSCP 1.9, «Synchronize Browsing»). Донор переносит не цель, а
/// изменение: «if you change the directory in remote panel from `/home/mprikryl/public_html`
/// to `/home/mprikryl/public_html/wiki` and the directory `D:\\documents\\www` is opened in
/// the local panel, WinSCP will automatically open the local directory
/// `D:\\documents\\www\\wiki` for you» (https://winscp.net/eng/docs/task_navigate).
/// Известны два направления — вход в подкаталог и подъём на уровень; всё остальное
/// (закладка, вкладка, история, «Путь из другой панели») второй панели ничего не обещает,
/// потому что у перехода нет направления, есть только цель.
export type BrowseStep =
  | { kind: 'enter'; name: string }
  | { kind: 'up' }
  | { kind: 'stay' }
  | { kind: 'jump' };

/// Путь без хвостовых разделителей: панель отдаёт `/tmp/src` и `/tmp/src/` как один
/// каталог, а сравнение по сырым строкам различило бы их и сожгла бы защиту от второго
/// зеркалирования того же шага. Срез возвращает форму корня (`/`, `хост:/`, `C:/`), а не
/// пустую строку: пустой путь означает «каталога нет», и он не имеет права сравняться
/// с открытым корнем — иначе отказ «во второй панели не открыт каталог» теряется.
function browseKey(path: string): string {
  const trimmed = path.trim();
  if (!/[\\/]$/.test(trimmed)) return trimmed;
  const cut = trimmed.replace(/[\\/]+$/, '');
  if (!cut) return '/';
  if (cut.endsWith(':')) return `${cut}/`;
  return cut;
}

/// Тот же каталог или нет. Нужна именно эта функция, а не `===`: защищённый командой путь
/// и путь, который вернула панель, отличаются хвостовым разделителем, и без сравнения по
/// форме одна и та же навигация зеркаляась бы дважды.
export function sameBrowsePath(a: string, b: string): boolean {
  return browseKey(a) === browseKey(b);
}

/// Родитель каталога чистой строкой — без обращения к площадке. Панель считает свой подъём
/// нативным `parent_directory`/`remote_parent_directory`, потому что ей нужен ответ файловой
/// системы; зеркалу обязан тот же жест над своим путём, и лишний вызов на каждое нажатие
/// стрелки сделал бы следящую панель медленнее ведущей.
/// `null` — подъёма нет: пути нет, это вход в хост без каталога (`хост:` — домашний путь,
/// его родитель знает только сервер) либо путь уже в своём потолке (`/`, `C:\`,
/// `\\\\сервер\\шара`, `хост:/`) — тот же потолок, что считает `rootDirectory`.
export function parentBrowsePath(path: string): string | null {
  const trimmed = path.trim();
  if (!trimmed || hostOnlyEntry(trimmed) !== null) return null;
  if (rootDirectory(trimmed) === null) return null;
  const cut = browseKey(trimmed).replace(/[\\/][^\\/]*$/, '');
  if (/^[A-Za-z]:$/.test(cut)) return `${cut}\\`;
  // `хост:/каталог` после среза остаётся голым `хост:`, а это запись домашнего входа, а не
  // корня: без слэша панель прочитала бы её как другой каталог и поехала бы не туда.
  if (cut.endsWith(':')) return `${cut}/`;
  return cut || '/';
}

/// Имя последней строки пути — тот компонент, который донор переносит во вторую панель.
function browseTail(path: string): string {
  const body = browseKey(path);
  const separator = Math.max(body.lastIndexOf('/'), body.lastIndexOf('\\'));
  return separator < 0 ? '' : body.slice(separator + 1);
}

/// Что сделала панель: вошла в подкаталог, поднялась на уровень, осталась на месте или
/// прыгнула. Первый листинг (прежний путь пуст) — прыжок: зеркалить нечего, панель ещё
/// ничего не открывала, и подъём или вход из пустоты придумала бы сама программа.
export function browseStep(from: string, to: string): BrowseStep {
  const a = from.trim();
  const b = to.trim();
  if (!a || !b) return { kind: 'jump' };
  if (sameBrowsePath(a, b)) return { kind: 'stay' };
  const parentOfTarget = parentBrowsePath(b);
  if (parentOfTarget !== null && sameBrowsePath(parentOfTarget, a)) {
    return { kind: 'enter', name: browseTail(b) };
  }
  const parentOfSource = parentBrowsePath(a);
  if (parentOfSource !== null && sameBrowsePath(parentOfSource, b)) return { kind: 'up' };
  return { kind: 'jump' };
}

/// Куда обязана идти вторая панель вслед за первой. `null` — следовать некуда: у второй
/// панели нет открытого каталога либо подъём из её потолка. Удалённая сторона не
/// исключение: `joinPath` держит форму `хост:/каталог` и выбирает разделитель по базовому
/// пути, поэтому локальная панель входит в то же имя, что SSH-панель, и наоборот.
export function mirroredBrowsePath(target: string, step: BrowseStep): string | null {
  const trimmed = target.trim();
  if (!trimmed) return null;
  if (step.kind === 'enter') return joinPath(trimmed, step.name);
  if (step.kind === 'up') return parentBrowsePath(trimmed);
  return null;
}

/// Причина отказа — фрагмент строки журнала. Отказ обязан быть назван: выключенное
/// слежение без объяснения выглядит как неработающий пункт меню, а «вторая панель осталась
/// на месте» неотличимо от потерянного перехода.
export function browseRefusal(step: BrowseStep, target: string): string {
  if (step.kind === 'jump') return 'переход не вход в подкаталог и не подъём';
  if (!target.trim()) return 'во второй панели не открыт каталог';
  return 'вторая панель уже в своём корневом каталоге';
}
