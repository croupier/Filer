import type { FileEntry } from '../types';
import type { MarkGroupOutcome, MarkGroupMode } from './markGroup';
import { applyMarkGroup } from './markGroup';
import type { SearchFilter } from './files';
import { formatCount } from './format';

/// Строка 1.5 плана TC, #350: клавиши цифровой группы с модификаторами. Донор —
/// `.sandbox/tc-help/proc_select.htm`, разделы «Select / unselect files of
/// special types», «Select all / no files», «Invert selection», «Select all
/// with same extension».
///
/// Голые `Num +` и `Num -` — окно группы (Этап 205), `Num /` — возврат снимка
/// (Этап 206), `Num *` — инверсия. Модификаторы донор называет прямо: `Shift`
/// переключает состав отметки («files» или «files+folders»), `Ctrl` переводит ту
/// же клавишу от «по условиям» к «всё», `Alt` — к «по расширению под курсором».
///
/// Состав по умолчанию выбран «файлы и каталоги», а не «только файлы»: у нас
/// `Num -` уже снимает отметку и с каталогов, и донор требует этого отдельной
/// фразой («Num - ALWAYS unselects files and folders, for security reasons»),
/// поэтому противоположный вариант у `Shift` — именно «только файлы».

/// Состав отметки: вся загруженная страница или только её файлы.
export type MarkTarget = 'all' | 'files';

/// Разбирается по `event.code`, а не по `event.key`: без NumLock та же клавиша
/// отдаёт «Insert», «Delete», «/», а черта из основной строки — знак ввода.
export interface NumpadKeyEvent {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export type NumpadSelectionAction =
  /// Окно группы; `Shift` меняет только предзаполку поля «Тип объекта».
  | { kind: 'group'; mode: MarkGroupMode; target: MarkTarget }
  /// `Ctrl+Num +` — ровно та же команда, что `Ctrl+A` и пункт «Выделить всё»: донор
  /// берёт ею весь каталог, а не показанную страницу, поэтому область объявляется.
  | { kind: 'all' }
  /// `Ctrl+Shift+Num +`, `Ctrl+Num -`, `Ctrl+Shift+Num -` — отметка и снятие по
  /// загруженной странице. У объявленной области нет состава «только файлы», поэтому
  /// вторая половина донорской пары не может её объявить: строка журнала называет то,
  /// что не вошло в страницу, а молчание читалось бы как отметка всего каталога.
  | { kind: 'whole'; mode: 'add' | 'remove'; target: MarkTarget }
  /// `Num *` и `Shift+Num *`.
  | { kind: 'invert'; target: MarkTarget }
  /// `Alt+Num +` и `Alt+Num -` — расширение файла под курсором.
  | { kind: 'extension'; mode: 'add' | 'remove' }
  /// Голая `Num /`.
  | { kind: 'restore' };

/// `null` значит «клавишу не трогаем»: панель не гасит ни `preventDefault`, ни
/// всплытие для сочетаний, которых у донора нет. Иначе `Alt+Num *` молча отнял
/// бы клавишу у того, кто её позже назначит, а пользователь не увидел бы отказа.
export function numpadSelectionAction(event: NumpadKeyEvent): NumpadSelectionAction | null {
  const control = event.ctrlKey || event.metaKey;
  switch (event.code) {
    case 'NumpadAdd':
      if (control) {
        // `Ctrl+Alt+Num +` донор не называет: сочетание остаётся свободным, иначе
        // панель сняла бы клавишу у того, кто её позже назначит.
        if (event.altKey) return null;
        return event.shiftKey ? { kind: 'whole', mode: 'add', target: 'files' } : { kind: 'all' };
      }
      if (event.altKey) return event.shiftKey ? null : { kind: 'extension', mode: 'add' };
      return { kind: 'group', mode: 'add', target: event.shiftKey ? 'files' : 'all' };
    case 'NumpadSubtract':
      if (control) {
        if (event.altKey) return null;
        return { kind: 'whole', mode: 'remove', target: event.shiftKey ? 'files' : 'all' };
      }
      if (event.altKey) return event.shiftKey ? null : { kind: 'extension', mode: 'remove' };
      return { kind: 'group', mode: 'remove', target: event.shiftKey ? 'files' : 'all' };
    case 'NumpadMultiply':
      // Донор называет для инверсии голую клавишу и `Shift`; `Alt+Num *` и
      // `Ctrl+Num *` в помощь не входят.
      if (control || event.altKey) return null;
      return { kind: 'invert', target: event.shiftKey ? 'files' : 'all' };
    case 'NumpadDivide':
      if (control || event.altKey || event.shiftKey) return null;
      return { kind: 'restore' };
    default:
      return null;
  }
}

/// Условия отметки «всё»: только состав, без границ размера и даты. Тот же
/// `SearchFilter`, что у окна группы, поэтому и проверка строк идёт общим
/// `hitPassesFilter` — второго диалекта условий нет.
export function wholeMarkFilter(target: MarkTarget): SearchFilter {
  return {
    minSize: null,
    maxSize: null,
    modifiedAfter: null,
    modifiedBefore: null,
    kind: target === 'files' ? 'files' : 'any',
    emptyDirsOnly: false,
    excludeDirs: [],
    attributes: { hidden: null, system: null, readOnly: null },
  };
}

/// Отметка и снятие считаются по загруженной странице — то же решение, что у
/// окна группы и инверсии (#254 (б)).
export function wholeMarkOutcome(
  entries: FileEntry[],
  target: MarkTarget,
  mode: 'add' | 'remove',
  current: Set<string>,
): MarkGroupOutcome {
  return applyMarkGroup(entries, wholeMarkFilter(target), mode, current);
}

/// Строка журнала отметки «всё» по цифровой группе. `outside` — сколько строк
/// каталога не вошло в загруженную страницу: вне её отметка невозможна, и молчать
/// об этом нельзя, иначе «отмечено 50» читается как «отмечен весь каталог».
/// `scopeDropped` — панель снимала объявленную область «весь каталог»: объекты
/// остальных страниц были отмечены именно ею, и без этой фразы их исчезновение
/// выглядело бы отменой отметки только показанных строк.
export function wholeMarkLog(
  mode: 'add' | 'remove',
  target: MarkTarget,
  outcome: MarkGroupOutcome,
  total: number,
  outside: number,
  scopeDropped: boolean,
): { text: string; level: 'info' | 'warning' } {
  if (outcome.matched === 0) {
    return {
      text: `Отметка: подходящих строк нет (${target === 'files' ? 'только файлы' : 'файлы и каталоги'}) · строк ${total}`,
      level: 'warning',
    };
  }
  // Числа страницы называются так же, как в окне группы («2 из 3 строк»): счётчик
  // объектов здесь считает строки списка, а не цели операции.
  const verb = mode === 'add' ? 'отмечено' : 'снято';
  const parts = [
    `${verb} ${outcome.changed} из ${total} строк`,
    target === 'files' ? 'только файлы' : 'файлы и каталоги',
  ];
  if (outcome.changed === 0) parts.push(mode === 'add' ? 'отмечать нечего' : 'снимать нечего');
  // Фразы касаются одного и того же множества, поэтому выбирается одна: либо область
  // снята и объекты вне страницы перестали быть отмечены, либо страницы хватало и
  // недогруженные строки просто не участвовали.
  if (scopeDropped) parts.push('область «весь каталог» снята');
  else if (outside > 0) parts.push(`вне страницы ещё ${formatCount(outside)}`);
  return { text: `Отметка: ${parts.join(' · ')}`, level: 'info' };
}
