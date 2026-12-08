import {
  decodePreview,
  PREVIEW_ENCODING_CHOICES,
  previewModeOfDigit,
  previewTruncationNotice,
  type PreviewMode,
  type PreviewView,
} from './preview';
import {
  planImagePreview,
  rasterLabel,
  ZOOM_DEFAULT,
  zoomByStep,
  zoomByWheel,
  zoomStepOfKey,
} from './imagePreview';
import { planMediaPreview, type MediaElement } from './mediaPreview';
import { formatBytes, pluralize } from './format';
import type { DirectoryFootprint } from './files';

/// Этап 174 (TC 3.2, #331 шаг 1): быстрый просмотр — содержимое строки под курсором
/// в панели напротив.
///
/// Донор (`.sandbox/tc-help/quick_view.htm`): «This command enables Quick view mode where
/// the contents of the file under the cursor are shown in the other panel. The bar above
/// the file contents shows the name of the file followed by the name of the Lister plugin
/// used, or in the case of music tracks, the name of the track and the artist. When the
/// cursor is on a folder, information about the occupied space is displayed.»
///
/// Плагинов Lister мы не делаем по правилу проекта (AGENTS.md: плагины доноров не
/// рассматриваем), поэтому в строке над содержимым показывается то, что распознал наш
/// собственный слой: страница разбора, формат растра, формат медиа или «двоичное тело».
/// Имя трека и исполнитель требуют тегов — это #330. Занятое место каталога считает
/// отдельная команда измерения — `footprintLabel` ниже (Этап 186, #331 (а)).
///
/// Курсор, а не отметка: и `F3`, и быстрый просмотр у донора берут строку под курсором,
/// отметки списка при этом сохраняются. Отсюда же решение не показывать выделенное —
/// док описывает один объект, а не набор.

export interface QuickViewEntry {
  name: string;
  path: string;
  size: number | null;
  isDir: boolean;
  /// Удалённый путь (`host:/path`) определяется вызывающей стороной: классификатор живёт
  /// в `files.ts`, а этот слой обязан оставаться чистым и читаться без моков Tauri.
  remote: boolean;
}

/// Строка под курсором для дока. Индекс зажимается в границы списка, как это делает
/// панель для `F3`: курсор остаётся числом, а список за время загрузки мог укоротиться.
/// Пустой список даёт индекс `-1` — одна стража ниже называет отсутствие строки, и док
/// обязан назвать его, а не молчать.
export function quickViewEntryOf(
  entries: { name: string; path: string; size: number | null; isDir: boolean }[],
  cursor: number,
  isRemote: (path: string) => boolean,
): QuickViewEntry | null {
  const entry = entries[Math.min(Math.max(cursor, 0), entries.length - 1)];
  if (!entry) return null;
  return { name: entry.name, path: entry.path, size: entry.size, isDir: entry.isDir, remote: isRemote(entry.path) };
}

/// Кому принадлежит показ: доку в ячейке панели или отдельному окну (TC 3.2, #331 (в)).
/// Имя намеренно не `surface`: `QuickViewSurface` выше — это форма показа тела.
export type QuickViewOwner = 'dock' | 'window';

/// Что док или отдельное окно показывают вместо содержимого и почему. `null` — читать
/// можно. Слово о поверхности попадает в первую строку: «нет строки под курсором» значит
/// для дока и окна одно и то же, но называть отказ обязан тот, кто его показывает
/// (TC 3.2, #331 (в)).
export function quickViewRefusal(
  entry: QuickViewEntry | null,
  owner: QuickViewOwner = 'dock',
): string | null {
  const word = owner === 'dock' ? 'док' : 'окно';
  if (!entry) return `под курсором нет строки — ${word} показывает файл из списка панели`;
  if (entry.isDir) return `${entry.name} — каталог: быстрый просмотр показывает файлы`;
  if (entry.remote) return `${entry.name} — удалённый файл: быстрый просмотр не реализован`;
  return null;
}

/// Показ дока: названное состояние либо тело файла. `bar` — короткое имя того, что
/// показано, оно уходит в строку над содержимым вслед за именем файла.
export type QuickViewSurface =
  | { kind: 'notice'; bar: string; text: string }
  | { kind: 'empty'; bar: string; text: string }
  | { kind: 'text'; bar: string; text: string; notice: string | null }
  | { kind: 'image'; bar: string; mime: string; label: string; bytes: Uint8Array; notice: string | null }
  | {
    kind: 'media';
    bar: string;
    mime: string;
    element: MediaElement;
    label: string;
    bytes: Uint8Array;
    notice: string | null;
  };

/// Подпись страницы разбора в плашке имени: док называет то, чем тело показано, и держит
/// короткий формат — плашка дока уже содержит имя файла, а док умеет сузиться до 160 px.
function encodingLabel(id: string): string {
  return PREVIEW_ENCODING_CHOICES.find((choice) => choice.id === id)?.label ?? id;
}

/// Решение о показе. Порядок повторяет окно `F3`: сначала магические байты растра и медиа
/// (они читаются по началу тела), затем текстовый разбор, а двоичное тело — последний
/// признак, иначе нули в теле уехали бы побайтовым мусором вместо названия.
///
/// Догрузки по прокрутке у дока нет: он показывает префикс одного чтения и обязан назвать
/// усечение тем же текстом, что и окно.
///
/// `mode` — страница, выбранная пользователем цифрой в поверхности (TC 3.2, #331 (б)):
/// у донора быстрый просмотр и есть окно Lister, а у Lister кодировка меняется с клавиатуры.
/// Явный выбор показывается как есть, даже если тело похоже на двоичное, — та же пара
/// правил, что у окна `F3` («окно не имеет права „исправлять“ его своим решением»).
export function planQuickView(
  entry: QuickViewEntry,
  view: PreviewView,
  mode: PreviewMode = 'auto',
): QuickViewSurface {
  if (view.status === 'loading') return { kind: 'notice', bar: 'читаю файл', text: 'читаю файл…' };
  if (view.status === 'error') {
    return { kind: 'notice', bar: 'ошибка чтения', text: `не прочитать: ${view.message}` };
  }

  const bytes = view.bytes;
  const endReached = view.endReached === true;
  const image = planImagePreview(bytes, entry.size, endReached);
  if (image !== null) {
    const label = rasterLabel(image.kind);
    if (!image.show) {
      return { kind: 'notice', bar: `картинка ${label}`, text: image.notice ?? `${label}: показ невозможен` };
    }
    return {
      kind: 'image',
      bar: `картинка ${label}`,
      mime: image.mime,
      label,
      bytes,
      notice: previewTruncationNotice(bytes.length, entry.size ?? bytes.length),
    };
  }

  const media = planMediaPreview(bytes, entry.size, endReached);
  if (media !== null) {
    const bar = `${media.element === 'audio' ? 'аудио' : 'видео'} ${media.label}`;
    if (!media.show) {
      return { kind: 'notice', bar, text: media.notice ?? `${media.label}: показ невозможен` };
    }
    return {
      kind: 'media',
      bar,
      mime: media.mime,
      element: media.element,
      label: media.label,
      bytes,
      notice: null,
    };
  }

  if (bytes.length === 0) {
    return { kind: 'empty', bar: 'пустой файл', text: 'файл пуст' };
  }

  const decoded = decodePreview(bytes, mode);
  const notice = previewTruncationNotice(bytes.length, entry.size ?? bytes.length);
  if (decoded.binary) {
    return {
      kind: 'notice',
      bar: 'двоичное тело',
      text: `двоичное тело (${formatBytes(bytes.length)} байт): побайтовый показ — окно F3, Ctrl+H`,
    };
  }
  return {
    kind: 'text',
    bar: `текст ${encodingLabel(decoded.encoding)}`,
    text: decoded.text,
    notice: decoded.tailCut ? `${notice ?? 'показаны не все байты'} — символ на границе усечён` : notice,
  };
}

/// Строка над содержимым по донору: имя файла, затем чем показано. Для отказа — только
/// имя объекта, потому что содержимого нет и называть нечего.
export function quickViewBar(entry: QuickViewEntry, surface: QuickViewSurface): string {
  return `${entry.name} — ${surface.bar}`;
}

/// Плашка размера рядом с именем: размер берётся из строки панели, потому что команда
/// отдаёт только байты, а «показаны первые … из …» сравнивает прочитанное с полным размером.
export function quickViewSizeLabel(size: number | null): string {
  return size === null ? 'размер неизвестен' : formatBytes(size);
}

/// Состояние замера занятого места (TC 3.2, #331 (а)).
///
/// `idle` — замер не запрашивался: док выключен, под курсором файл, удалённый путь
/// или пустой список. Удалённый каталог остаётся `idle` намеренно: обход чужого
/// диска через SSH — отдельная команда, её в плане нет. `failed` — команда
/// отказала (демо-режим без файлового бэкенда, снятый поток), и строка обязана
/// назвать причину, а не схлопнуться в пустоту.
export type FootprintState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; footprint: DirectoryFootprint }
  | { status: 'failed'; message: string };

/// Строка о занятом месте каталога: донор показывает сведения о занятом месте, когда
/// курсор стоит на папке («When the cursor is on a folder, information about the
/// occupied space is displayed», `.sandbox/tc-help/quick_view.htm`).
///
/// Числа точны только если обход дошёл до конца: при `incomplete` показана нижняя
/// граница, и «не менее» — единственное, что отличает её от точного значения. Ответ
/// снятого обхода сюда не приходит: вызывающая сторона выбрасывает его вместе со
/// старым токеном, и `cancelled` в тексте не участвует.
export function footprintLabel(entry: QuickViewEntry | null, state: FootprintState): string | null {
  if (entry === null || !entry.isDir || state.status === 'idle') return null;
  if (state.status === 'loading') return 'занятое место: считаю…';
  if (state.status === 'failed') return `занятое место неизвестно: ${state.message}`;
  const footprint = state.footprint;
  if (footprint.error !== null) return `занятое место неизвестно: ${footprint.error}`;
  const bound = footprint.incomplete ? 'не менее ' : '';
  return `занятое место: ${bound}${formatBytes(footprint.bytes)}, ${
    pluralize(footprint.files, 'файл', 'файла', 'файлов')}, ${
    pluralize(footprint.dirs, 'каталог', 'каталога', 'каталогов')}`;
}

/// Строка журнала на переключение режима. Результат действия, а не имя команды: журнал
/// читается как «что произошло».
export function quickViewLog(on: boolean, entry: QuickViewEntry | null): string {
  if (!on) return 'быстрый просмотр выключен';
  const refusal = quickViewRefusal(entry);
  return refusal === null
    ? `быстрый просмотр включён: ${entry?.name ?? ''}`.trimEnd()
    : `быстрый просмотр включён: ${refusal}`;
}

/// Заголовок отдельного окна быстрого просмотра (TC 3.2, #331 (в)). Донор: «In the title
/// bar of a Separate Quick view window, an asterisk (*) is displayed after the text
/// "Lister" to differentiate it from normal Lister windows»
/// (`.sandbox/tc-help/quick_view.htm`). У нас нет окна Lister — есть окно `F3`, и знак
/// отличает именно его соседа: звёздочка стоит после названия режима.
export const QUICK_WINDOW_MARK = '*';

export function quickWindowTitle(): string {
  return `Быстрый просмотр ${QUICK_WINDOW_MARK}`;
}

/// Строка журнала на открытие и закрытие отдельного окна: действие называет поверхность,
/// иначе запись неотличима от включения дока по `Ctrl+Q`.
export function quickWindowLog(on: boolean, entry: QuickViewEntry | null): string {
  if (!on) return 'отдельное окно быстрого просмотра закрыто';
  const refusal = quickViewRefusal(entry, 'window');
  return refusal === null
    ? `отдельное окно быстрого просмотра открыто: ${entry?.name ?? ''}`.trimEnd()
    : `отдельное окно быстрого просмотра открыто: ${refusal}`;
}

/// Плашка имени, когда в списке нечего показывать: имени файла нет, и строка обязана
/// остаться понятной, а не схлопнуться в пустой заголовок. Общая у дока и окна: обе
/// поверхности берут строку из списка панели.
export const QUICK_VIEW_EMPTY_BAR = 'быстрый просмотр — список пуст';

/// Подсказка в подвале дока: чем выключить и почему список продолжает слушаться.
/// Строка называет и активацию (TC 3.2, #331 (б)): док принимает фокус по `Tab`,
/// а его клавиши действуют только пока фокус в доке. Поиск назван со своими клавишами
/// (шаг 7, Этап 195), потому что `Esc` внутри строки снимает строку, а вне её — выход.
export const QUICK_VIEW_HINT = 'Ctrl+Q — выключить; стрелки панели листают список, док следует за курсором; Tab — войти в док, в доке: стрелки и PgUp/PgDn листают тело, +/- и Ctrl+0 — масштаб, цифры — кодировка, Ctrl+F и F7 — поиск по тексту (Enter — следующее совпадение, Shift+Enter — предыдущее, Esc — снять строку), n и p — соседние файлы, F2 — перечитать, Esc и Tab — выход';

/// Подсказка в подвале отдельного окна (TC 3.2, #331 (в)). Окно не мешает панели: у донора
/// это окно Lister, открытое поверх, а список продолжает вести показ, поэтому строка
/// называет и клавишу закрытия, и независимость от дока.
export const QUICK_WINDOW_HINT = 'Ctrl+Shift+Q — закрыть окно; стрелки панели листают список, окно следует за курсором; в окне: стрелки и PgUp/PgDn листают тело, +/- и Ctrl+0 — масштаб, цифры — кодировка, Ctrl+F и F7 — поиск по тексту (Enter — следующее совпадение, Shift+Enter — предыдущее, Esc — снять строку), n и p — соседние файлы, F2 — перечитать, Esc — закрытие, Tab — фокус панели';

/// Подпись размера дока для подсказки и журнала: `null` — «по панели», потому что
/// собственная ширина ещё не сохранена и док делит дорожку противоположной панели.
export function quickViewPxLabel(px: number | null): string {
  return px === null ? 'по панели' : `${px} px`;
}

/// Границы собственной ширины дока. Уже 160 px в строке имени не остаётся ни имени,
/// ни подписи формата, а шире 1200 px док вытесняет панель-источник из окна разумной
/// ширины. Число из битого хранилища обязано вернуться в эти границы, а не тянуть сетку.
export const MIN_QUICK_VIEW_PX = 160;
export const MAX_QUICK_VIEW_PX = 1200;

/// База первого перетаскивания, когда измерить нечего: в jsdom у элемента нулевая
/// ширина, и отсчитывать дельту было бы не от чего — док схлопнулся бы до минимума
/// при первом же движении. В живом браузере берётся фактическая ширина элемента.
export const QUICK_VIEW_FIRST_DRAG_PX = 360;

export function clampQuickViewPx(px: number): number {
  return Math.min(Math.max(Math.round(px), MIN_QUICK_VIEW_PX), MAX_QUICK_VIEW_PX);
}

/// Грань дока, за которую тянут: сторона зависит от ориентации панелей и от того, в
/// чьей ячейке стоит док (см. `quickViewDragEdge` в `layout.ts`).
export type QuickViewEdge = 'left' | 'right' | 'top' | 'bottom';

/// Ширина дока, с которой начинается перетаскивание: сохранённая, иначе измеренная,
/// иначе константа первого движения. `NaN` и нуль — это «не измерено», а не «нулевая
/// ширина»: иначе случайный клик по границе схлопнул бы док до минимума.
export function quickViewBasePx(saved: number | null, measured: number): number {
  if (saved !== null) return clampQuickViewPx(saved);
  return Number.isFinite(measured) && measured > 0 ? clampQuickViewPx(measured) : QUICK_VIEW_FIRST_DRAG_PX;
}

/// Координата мыши по оси грани: верхняя и нижняя границы считают `clientY`, левая и
/// правая — `clientX`. Отдельная функция, потому что грань выбирается по ориентации
/// панелей, а проверка обязана сверять ось, а не угадывать её по имени грани.
export function quickViewCoord(
  edge: QuickViewEdge,
  event: { clientX: number; clientY: number },
): number {
  return edge === 'top' || edge === 'bottom' ? event.clientY : event.clientX;
}

/// Классы ручки на каждой грани: литералы, а не собранная строка — Tailwind берёт
/// классы из исходника, и склейка `w-` + числа в stylesheet не появилась бы. Ручка
/// широкая (10 px) и прозрачная: у дока тонкая рамка, и попадание по ней мышью было бы
/// лотереей, а видимая линия меняла бы разметку дока при каждом включении режима.
export const HANDLE_CLASS: Record<QuickViewEdge, string> = {
  left: 'inset-y-0 left-0 w-2.5 cursor-col-resize',
  right: 'inset-y-0 right-0 w-2.5 cursor-col-resize',
  top: 'inset-x-0 top-0 h-2.5 cursor-row-resize',
  bottom: 'inset-x-0 bottom-0 h-2.5 cursor-row-resize',
};

/// Новый размер по движению мыши. Знак дельты ставит грань: левая и верхняя границы
/// растут, когда курсор уходит назад (док стоит справа или снизу), правая и нижняя —
/// когда уходит вперёд. Живёт отдельной функцией, потому что в jsdom нет раскладки и
/// проверка сверяет число, а не поведение сетки.
export function quickViewResizePx(
  edge: QuickViewEdge,
  startPx: number,
  startCoord: number,
  coord: number,
): number {
  const delta = edge === 'left' || edge === 'top' ? startCoord - coord : coord - startCoord;
  return clampQuickViewPx(startPx + delta);
}

/// Строка журнала на сохранение и снятие собственной ширины: результат действия.
/// Снятие называет целевое состояние словами, потому что после него дока на экране
/// может и не быть (режим выключен), и сверить «по панели» числом нечем.
export function quickViewSizeLog(px: number | null): string {
  return px === null
    ? 'быстрый просмотр: ширина дока снята — док снова по панели'
    : `быстрый просмотр: ширина дока сохранена — ${px} px`;
}

/// Шаг прокрутки тела дока, когда фокус в нём (TC 3.2, #331 (б)). Пиксели, а не
/// строки: у дока нет модели строк для картинки и медиа, а прокрутка одна для всех
/// форм показа. `clientHeight` в теле отсутствует, поэтому страница — тоже константа.
export const QUICK_VIEW_SCROLL_STEP = 24;
export const QUICK_VIEW_PAGE_STEP = 400;

/// Клавиши поверхности быстрого просмотра (TC 3.2, #331 (б)). Донор: «The Quick view pane is
/// actually a Lister window, so when the Quick view panel is active, you can use the same
/// keyboard shortcuts as in Lister. For example CTRL+F (or F7) to search»
/// (`.sandbox/tc-help/quick_view.htm`). Здесь то, что поверхность исполняет сама или просит
/// у владельца: выключение (`Esc`, `q`, `Ctrl+Q`), возврат фокуса к списку (`Tab`), прокрутка
/// тела, шаг по списку источника (`n`/`p` — «switch from one file to the next/previous using
/// the keys n (next) and p (previous file)», `.sandbox/tc-help/listercontents.htm`), перечитка
/// (`F2`), зум (`+`/`-`, `Ctrl+0` — «The font size can be increased or decreased using the
/// +/- keys on the numeric keypad … Ctrl+0 resets» там же) и выбор страницы цифрой
/// (`.sandbox/tc-help/lister__encoding_menu.htm`). Поиск — `quickViewFieldKey` ниже: у донора
/// он начинается с той же клавиши, что и здесь (`CTRL+F (or F7) to search`), но требует своего
/// поля ввода, а не новой ветки в этом разборе.
export type QuickViewDockKey =
  | 'deactivate'
  | 'return'
  | 'scroll'
  | 'next'
  | 'prev'
  | 'reload'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'encoding'
  | 'search'
  | 'none';

export interface QuickViewKeySignal {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export function quickViewDockKey(signal: QuickViewKeySignal): QuickViewDockKey {
  // `Alt` у донора держат акселераторы меню, а в браузере — системные переходы, поэтому
  // поверхность не отвечает ни на одну комбинацию с ним.
  if (signal.altKey) return 'none';
  const cmd = signal.ctrlKey || signal.metaKey;
  // Регистр важен только у буквенных клавиш: `Escape` и `F2` — имена, их `toLowerCase()`
  // превратил бы в ветку, которая никогда не срабатывает.
  const letter = signal.key.length === 1 ? signal.key.toLowerCase() : signal.key;
  if (!cmd && signal.key === 'Escape') return 'deactivate';
  // Голый `Ctrl+Q` выключает поверхность, но не со сдвигом: `Ctrl+Shift+Q` — отдельное окно
  // (TC 3.2, #331 (в)), и перехват клавиши сдвигом доком лишил бы её настоящего владельца.
  if (cmd && !signal.shiftKey && letter === 'q') return 'deactivate';
  // Голая `q` — донорская клавиша закрытия Lister («Close: Closes lister. Keys: ESC or q or
  // ALT+F4», `.sandbox/lister-donor-text.txt:45`); `F2` — перечитка того же файла («Reload
  // file … Hotkey: F2», там же, строка 44). Со сдвигом `F2` поверхности чужой: в списке это
  // сравнение каталогов, и перехват доком менял бы команду окна.
  if (!cmd && letter === 'q') return 'deactivate';
  if (!cmd && !signal.shiftKey && signal.key === 'F2') return 'reload';
  // `Ctrl+Tab` остаётся системным переходом по контролам: поверхность отвечает на голый `Tab`
  // и на `Shift+Tab`, которые в списке ничем другим не заняты.
  if (!cmd && signal.key === 'Tab') return 'return';
  // Поиск (TC 3.2, #331 (б), шаг 7): `Ctrl+F` и `F7` — донорские клавиши Lister («CTRL+F (or
  // F7) to search», `.sandbox/lister-donor-text.txt:52`, и там же про док: «you can use the
  // same keyboard shortcuts as in Lister. For example CTRL+F (or F7) to search»). Голая `F7`
  // вне поверхности остаётся приложением «Новый каталог», а `Shift+F7` — своим (каталог в
  // приёмнике): поверхность берёт только голые клавиши, и то лишь пока тело показано текстом
  // (`quickViewCaps.search`). `Alt` здесь не проверяется: `Alt+F7` (расширенный поиск) отсекается
  // стражем в начале функции, и второе условие на том же входе было бы мёртвым кодом.
  if (!cmd && !signal.shiftKey && signal.key === 'F7') return 'search';
  // `Ctrl+0` — донорский сброс масштаба. `Ctrl+F` — донорский поиск. Остальные клавиши с
  // `Ctrl`/`Meta` поверхности чужие: `Ctrl+A` у own-слоёв, `Ctrl+стрелка` у панели.
  if (cmd) {
    if (signal.shiftKey) return 'none';
    if (signal.key === '0') return 'zoom-reset';
    if (letter === 'f') return 'search';
    return 'none';
  }
  // `Shift` здесь нужен самой клавише: на основной строке `+` — это `Shift+=`, и отказ по
  // сдвигу отрезал бы донорское приближение. Остальные клавиши с `Shift` остаются владельцам:
  // `Shift+стрелка` расширяет выделение, `Shift+Tab` отдаёт фокус назад — её обрабатывает
  // ветка выше.
  const zoom = zoomStepOfKey(signal.key);
  if (zoom !== null) return zoom > 0 ? 'zoom-in' : 'zoom-out';
  if (signal.shiftKey) return 'none';
  // Цифра — страница разбора: `0` возвращает автоопределение, `1`…`6` берут пункт из списка.
  if (letter >= '1' && letter <= '9') return previewModeOfDigit(letter) === null ? 'none' : 'encoding';
  if (letter === '0') return 'encoding';
  if (letter === 'n') return 'next';
  if (letter === 'p') return 'prev';
  if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(signal.key)) {
    return 'scroll';
  }
  return 'none';
}

/// Новый `scrollTop` тела дока по клавише прокрутки. Считает чистая функция, потому что
/// в jsdom нет настоящей раскладки: проверка задаёт высоту содержимого и окна и сверяет
/// число, а не полагается на поведение браузера. Страница берётся из видимой высоты, а
/// при нулевой — из константы: у дока без макета высота равна нулю.
export function quickViewScrollTop(
  key: string,
  current: number,
  content: number,
  viewport: number,
): number {
  const bottom = Math.max(0, content - viewport);
  const page = viewport > 0 ? viewport : QUICK_VIEW_PAGE_STEP;
  const clamp = (value: number) => Math.max(0, Math.min(bottom, value));
  switch (key) {
    case 'ArrowUp':
      return clamp(current - QUICK_VIEW_SCROLL_STEP);
    case 'ArrowDown':
      return clamp(current + QUICK_VIEW_SCROLL_STEP);
    case 'PageUp':
      return clamp(current - page);
    case 'PageDown':
    case ' ':
      return clamp(current + page);
    case 'Home':
      return 0;
    case 'End':
      return bottom;
    default:
      return current;
  }
}

/// Базовый кегль тела дока: те же 11 px, что классом `text-[11px]` до Этапа 194, и межстрочный
/// интервал 16 px (`leading-4`). Зум множит оба числа, иначе строки склеились бы при 200 %.
export const QUICK_VIEW_FONT_PX = 11;
export const QUICK_VIEW_LINE_PX = 16;
/// Границы кегля: ниже 9 px русская текстовка нечитаема, выше 44 px в док шириной 160 px не
/// помещается и одно слово, а прокрутка по горизонтали у тела выключена переносом.
export const QUICK_VIEW_FONT_MIN_PX = 9;
export const QUICK_VIEW_FONT_MAX_PX = 44;

/// Кегль и межстрочный по проценту зума. Округление до целого: дробный `font-size` движок
/// рисует размытием по границе пикселя, а проверка сверяет число, а не строку стиля.
export function quickViewFontPx(zoom: number): { fontPx: number; linePx: number } {
  const factor = zoom / 100;
  const fontPx = Math.min(
    QUICK_VIEW_FONT_MAX_PX,
    Math.max(QUICK_VIEW_FONT_MIN_PX, Math.round(QUICK_VIEW_FONT_PX * factor)),
  );
  return { fontPx, linePx: Math.round(fontPx * (QUICK_VIEW_LINE_PX / QUICK_VIEW_FONT_PX)) };
}

/// Процент зума по колесу с `Ctrl` — второй донорский вход («… or Ctrl+mouse wheel»,
/// `.sandbox/tc-help/listercontents.htm`). `Alt` и `Meta` исключены: у браузера это системные
/// жесты, а поверхность отвечает только за голый `Ctrl`. `Shift+колесо` у донора — горизонталь
/// («scroll … horizontally using Shift+mouse wheel»), поэтому и оно остаётся прокруткой.
export function quickViewWheelZoom(signal: {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  deltaY: number;
}): 1 | -1 | null {
  if (!signal.ctrlKey || signal.metaKey || signal.altKey || signal.shiftKey) return null;
  return zoomByWheel(signal.deltaY);
}

/// Форма принимает зум: текст множит кегль, растр — размер в пикселях. У отказа, пустого
/// файла и плеера масштаба нет, и клавиша обязана остаться владельцу, а не менять невидимое
/// состояние (тот же приём, что у окна `F3`: «клавиши берутся только на показанном растре»).
/// плеер не масштабируется: у дока нет своего окна видео, а `transform` по плееру менял бы
/// только картинку, оставляя элементы управления на месте.
export function quickViewZoomable(surface: QuickViewSurface): boolean {
  return surface.kind === 'text' || surface.kind === 'image';
}

/// Что поверхность принимает от клавиатуры на текущем показе. `mode` живёт отдельно от `zoom`:
/// страница меняет разбор байт, поэтому она доступна на любом готовом теле, кроме растра и
/// медиа — их форма определяется магическими байтами до разбора, и цифра не изменила бы ни
/// картинки, ни плеера. До готовности тела цифра тоже молчит: «читаю файл…» не имеет байт.
/// `search` — текст: у отказа, пустого файла, растра и плеера нет байт, в которых есть что
/// подбирать, и поле над ними обещало бы поиск, который ничего не найдёт никогда.
export function quickViewCaps(view: PreviewView, surface: QuickViewSurface): {
  zoom: boolean;
  mode: boolean;
  search: boolean;
} {
  const raster = surface.kind === 'image' || surface.kind === 'media';
  return {
    zoom: quickViewZoomable(surface),
    mode: view.status === 'ready' && !raster && surface.kind !== 'empty',
    search: surface.kind === 'text',
  };
}

/// Подпись выбранной страницы в плашке: `null` — автоопределение, и плашка не нужна, потому
/// что её уже называет строка над содержимым («текст KOI8-R»). Ручной выбор показывается
/// всегда: после цифры `1` строка дока сказала бы «ANSI (1251)», и без плашки нечем было бы
/// отличить её от такого же автоопределения.
export function quickViewModeLabel(mode: PreviewMode): string | null {
  if (mode === 'auto') return null;
  return PREVIEW_ENCODING_CHOICES.find((choice) => choice.id === mode)?.label ?? mode;
}

/// Масштаб по строке разбора: новый процент либо `null`, если клавиша не про зум. Шаг берётся
/// из донорской лестницы растра, потому что у Lister текст и картинка двигаются одними и теми
/// же клавишами, и две шкалы в одном окне были бы хуже одной общей. За краем лестницы
/// возвращается `null`, а не тот же процент: состояние не должно обновляться впустую, иначе
/// плашка масштаба появилась бы при нажатии `+` на 800 %.
export function quickViewZoomOfKey(
  zoom: number,
  action: QuickViewDockKey,
): number | null {
  if (action === 'zoom-reset') return ZOOM_DEFAULT;
  const delta = action === 'zoom-in' ? 1 : action === 'zoom-out' ? -1 : null;
  if (delta === null) return null;
  const next = zoomByStep(zoom, delta);
  return next === zoom ? null : next;
}

/// Поиск по тексту поверхности (TC 3.2, #331 (б), шаг 7). Донор: «Find: Allows you to search
/// for a string from the current position forward … If a string is found, lister scrolls to
/// the line where it is found and shows the string inverted», «Find next: Continues a search.
/// The current search string is stored both in Total Commander and in Lister for future
/// searches» (`.sandbox/lister-donor-text.txt:52-58`).
///
/// Регистронезависимая подстрока — то, что Lister делает по умолчанию. Пункты «whole words
/// only», «Case sensitive» и «Search hex string» у донора относятся к диалогу поиска, а не к
/// строке результата, поэтому в выпуск не входят: поле живёт в поверхности, и три переключателя
/// в его строке съели бы место, которого и так нет при ширине дока 160 px.

export interface QuickViewHit {
  start: number;
  end: number;
}

/// Потолок совпадений: односимвольный запрос по всему префиксу тела дал бы сотни тысяч
/// объектов, а счётчик «N из M» всё равно нечитаем. За потолком число называется нижней
/// границей — тот же приём, что у занятого места каталога (#331 (а)).
export const QUICK_VIEW_SEARCH_MAX_HITS = 2000;

/// Спецсимволы регулярки снимаются: у донора поиск поддерживает регулярные выражения, а здесь
/// запрос — литерал, иначе `(` в имени файла уронил бы поверхность исключением. Донорские
/// `\t`, `\n` и `\\` в этот слой не переезжают — они часть его синтаксиса поиска.
function escapeSearchLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/// Все вхождения запроса. Пустой запрос не даёт ни одного: поле открыто, а подбирать нечего,
/// и счётчик не обязан показывать «1 из 0» на нулевом смещении. Совпадения не
/// перекрываются — продолжение идёт от конца найденного, иначе запрос «aa» в «aaa» листался
/// бы по одному и тому же месту.
export function quickViewHits(text: string, query: string): QuickViewHit[] {
  if (query === '') return [];
  const pattern = new RegExp(escapeSearchLiteral(query), 'gi');
  const hits: QuickViewHit[] = [];
  let found = pattern.exec(text);
  while (found !== null && hits.length < QUICK_VIEW_SEARCH_MAX_HITS) {
    hits.push({ start: found.index, end: found.index + found[0].length });
    found = pattern.exec(text);
  }
  return hits;
}

/// Следующее или предыдущее совпадение. `current` = `-1` — показ ещё не выбран, и первый шаг
/// берёт первое (или последнее) совпадение. Переход через край замкнут: донор описывает поиск
/// «from the current position forward» и молчит про конец файла, поэтому край называется
/// словами в статусе («с начала»/«с конца»), а не оставлен молчанием.
export function quickViewHitStep(total: number, current: number, delta: 1 | -1): number | null {
  if (total === 0) return null;
  if (current < 0) return delta > 0 ? 0 : total - 1;
  if (delta > 0) return current + 1 >= total ? 0 : current + 1;
  return current - 1 < 0 ? total - 1 : current - 1;
}

/// Тот ли шаг замкнулся через край — признак отдельной строки, потому что «2 из 2», а затем
/// «1 из 2» без слова о переходе неотличимы от того, что пользователь листал назад.
export function quickViewHitWraps(total: number, current: number, delta: 1 | -1): boolean {
  if (total === 0 || current < 0) return false;
  return delta > 0 ? current + 1 >= total : current - 1 < 0;
}

/// Строка статуса поиска в строке поля: `null` — строка не нужна (поле закрыто). Пустой
/// запрос называет ожидание, иначе поле выглядело бы сломанным, а ноль совпадений обязан быть
/// назван, а не показать пустое тело. Переход через край называется направлением: «2 из 2»,
/// а следом «1 из 2» без слова о переходе неотличимы от того, что пользователь листал назад.
export function quickViewSearchLabel(state: {
  open: boolean;
  query: string;
  total: number;
  at: number;
  capped: boolean;
  wrapped: boolean;
  direction: 1 | -1;
}): string | null {
  if (!state.open) return null;
  if (state.query === '') return 'введите текст поиска';
  if (state.total === 0) return 'совпадений нет';
  const count = `${state.at + 1} из ${state.capped ? 'не менее ' : ''}${state.total}`;
  return state.wrapped ? `${count} · ${state.direction > 0 ? 'с начала' : 'с конца'}` : count;
}

/// Ключ поля ввода: поле принимает только свои клавиши. `Enter` — дальше, `Shift+Enter` — назад,
/// `Esc` закрывает поле, но не поверхность: у дока `Esc` уже значит «выключить», и потеря
/// набранного запроса вместо закрытия поля была бы хуже второго нажатия. `Ctrl+F` и голая `F7`
/// внутри поля — «again»: строка уже открыта, и повтор клавиши обязан перебрать совпадения
/// заново, а не увести фокус в поле поиска панели.
export type QuickViewFieldKey = 'next' | 'prev' | 'close' | 'again' | 'none';

export function quickViewFieldKey(signal: QuickViewKeySignal): QuickViewFieldKey {
  if (signal.altKey || signal.metaKey) return 'none';
  const letter = signal.key.length === 1 ? signal.key.toLowerCase() : signal.key;
  if (signal.ctrlKey) return !signal.shiftKey && letter === 'f' ? 'again' : 'none';
  if (signal.key === 'Escape') return 'close';
  if (signal.key === 'F7') return signal.shiftKey ? 'none' : 'again';
  if (signal.key !== 'Enter') return 'none';
  return signal.shiftKey ? 'prev' : 'next';
}

/// Принадлежит ли клавиша полю ввода, а не поверхности: `data-qv-field` стоит на `<input>` обеих
/// поверхностей, и проверка идёт по цели события, а не по `querySelector` — две открытые
/// поверхности нашли бы чужое поле (класс замера Этапа 191).
export function quickViewFieldOwns(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.hasAttribute('data-qv-field');
}
