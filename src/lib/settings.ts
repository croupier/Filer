/// Настройки приложения (TC 3.5, шаг 1; TC 3.6, шаг 1; TC 3.7, шаг 3). Слой
/// чистый, как `jobLimits.ts` и `layout.ts`: значение живёт под одним ключом, а
/// битое хранилище и поле, отредактированное человеком, не роняют интерфейс —
/// наружу выходит только известная схема.
import {
  HEX_DEFAULT_WIDTH,
  hexWidthLabel,
  isHexWidth,
  type HexWidth,
} from './hexdump';
import { cleanStoredHistory } from './cmdHistory';
import { cleanSessionColors, sessionColorsNote } from './sessionColor';
import { cleanSshClient, sshClientNote } from './sshClient';
import { clampQuickViewPx } from './quickView';
import { parseWindowGeometries, type WindowGeometryMap } from './windowState';
import {
  clampColumnWidth,
  columnsLabel,
  normalizeColumns,
  parseColumnWidths,
  widthsLabel,
  type ColumnKey,
  type ColumnWidths,
} from './columns';

export const SETTINGS_KEY = 'filer.settings.v1';

export interface AppSettings {
  /// Своя программа для `F4` (строка 3.3, #247 (в)). Пусто — штатная программа
  /// площадки: Windows — Блокнот, macOS — `open -t`, Linux — `$VISUAL`,
  /// `$EDITOR`, иначе `xdg-open`.
  editor: string;
  /// Пользовательские наборы колонок по панелям (строка 3.6, шаги 3 и 5,
  /// #252 (а) и (в)).
  /// У донора составы независимы (`LeftDefColumns` и `RightDefColumns` в
  /// `wincmd.ini`), поэтому набор левой панели не меняет правую. `null` на
  /// стороне — своего набора нет, панель остаётся на пресете
  /// `Ctrl+F1`/`Ctrl+F2`. Массив упорядочен: порядок колонок — часть настройки
  /// (шаг 5), и панель рисует шапку по нему, а имя разбор держит первой ячейкой.
  columns: PanelColumns;
  /// Ширины колонок по панелям (строка 3.6, шаг 4, #252 (б)). У донора ширины
  /// живут отдельно от состава — `LeftColumnSizesV10` и `RightColumnSizesV10`
  /// рядом с `LeftDefColumns`, — поэтому переключение набора `Ctrl+F1`/`Ctrl+F2`
  /// ширину не трогает, а придвинутая колонка остаётся придвинутой в любом
  /// наборе, где она показана. Пустая карта на стороне — штатные ширины.
  columnWidths: PanelWidths;
  /// Байт в hex-строке окна `F3` (строка 3.1 плана TC, #253 (в) шаг 2). У донора набор
  /// ширин есть у сравнения по содержимому — «Bytes per line: 8, 16, 24, 32»
  /// (`.sandbox/tc-help/dlg_compare_contents.htm`), ключ `CompareBytesPerLine`, —
  /// а у самого Lister строка фиксирована. Живёт одной величиной на обе панели:
  /// просмотрщик показывает файл, а не сторону.
  hexBytesPerLine: HexWidth;
  /// Сохранять ли историю командной строки между запусками (строка 3.7 плана TC,
  /// #255 (а), шаг 3). По умолчанию выключено: в строку печатают пароли и токены
  /// аргументами, а настройки лежат в файле открытым текстом. Донор свою историю
  /// пишет всегда — отличие названо в `docs/PARITY.md`.
  saveCmdHistory: boolean;
  /// Сохранённая история, от старых к новым — тот же порядок, что у состояния
  /// сеанса. Живёт значение только пока включён флаг: при выключенном
  /// `parseSettings` отдаёт пустой список, поэтому снятие флага стирает строки из
  /// хранилища, а не прячет их до следующего включения.
  cmdHistory: string[];
  /// Показывать ли звёздочку перед заголовком закреплённой вкладки (строка 2.7
  /// плана TC, #332 (а)). Донорская опция «Show locked tabs with an asterisk *»
  /// со страницы Configuration → Folder tabs
  /// (`.sandbox/tc-help/dlg_configfoldertabs.htm`); штатно включена, и у нас
  /// включена, пока пользователь не снял. Знак — только оформление: замок и
  /// отказ закрывать вкладку от него не зависят.
  showTabLockMark: boolean;
  /// Возвращать ли мягко закреплённую вкладку на сохранённый каталог при смене
  /// вкладки (строка 2.7 плана TC, #332 (в) шаг 3). Донорская опция «Return to
  /// locked tab root directory on tab change» со страницы Configuration → Folder
  /// tabs (`.sandbox/tc-help/dlg_configfoldertabs.htm`): снятая оставляет возврат
  /// ручным — клик по активной вкладке, кнопка `\` и `Ctrl+\`. Штатно включена:
  /// это поведение Этапа 188, а донорский штатный флажок по странице помощи не
  /// замеряется, поэтому за основу взято то, что уже работает в панели.
  tabLockReturnOnSwitch: boolean;
  /// Сохранённая ширина дока быстрого просмотра в пикселях (строка 3.2 плана TC,
  /// #331 (г)). Донор: «If you make the Quick view panel larger and select the menu
  /// option Configuration/Save position, Total Commander will use this width for the
  /// Quick view panel independent from panel sizes» (`.sandbox/tc-help/quick_view.htm`),
  /// то есть значение появляется только по команде сохранения, а не само по себе после
  /// движения мыши. `null` — своей ширины нет, док делит дорожку противоположной панели.
  /// В стопке то же число держит высоту дока: дорожки в стопке идут по вертикали.
  quickViewWidth: number | null;
  /// Сохранённые положение и размер окна — по одной записи на разрешение экрана
  /// (строка 3.2 плана TC, #331 (г) шаг 2). Донор: «With this menu option the current
  /// position and size of Total Commander is saved... The position is saved separately
  /// for each screen resolution» (`.sandbox/tc-help/options_configsaveposition.htm`) и
  /// `monitor(x,y,dx,dy;dpi)=x,y,dx,dy` в инициализационном файле
  /// (`.sandbox/tc-help/inisettings3.htm`, строка 104). Ключ записи — та самая подпись
  /// монитора из `windowState.ts`, пустая карта значит «пользователь ещё не сохранял».
  windowGeometries: WindowGeometryMap;
  /// Зеркалирование навигации панелей (строка 1.9 плана WINSCP). Донор держит состояние
  /// на сайт: «State of the synchronized browsing is saved per-site»
  /// (https://winscp.net/eng/docs/task_navigate). Объекта «сайт» с профилем поведения у Filer
  /// ещё нет (волна 2 заблокирована транспортом), поэтому значение одно на обе панели и
  /// переживает запуск. Штатно выключено: слежение двигает панель без запроса пользователя,
  /// и включённым по умолчанию оно быть не должно.
  syncBrowse: boolean;
  /// Цвет вкладок на подключение (строка 1.6 плана WINSCP, «Session color»). Донор держит цвет
  /// на сеанс: «If you like, you can associate color with each session. The color will influence
  /// file panels, tab, site item in site list and well as initial color of associated internal
  /// editors» (https://winscp.net/eng/docs/task_connections#session_color). Объекта «сайт» с
  /// профилем поведения у Filer ещё нет, поэтому ключ записи — подпись подключения, которую
  /// панель выводит из пути сама (`хост:`, `C:\`, `/`, `\\сервер\шара`), а значение —
  /// идентификатор из палитры `sessionColor.ts`; пустая карта значит «пользователь не красил».
  sessionColors: Record<string, string>;
  /// Строка внешнего SSH-клиента (строка 1.7 плана WINSCP, «Open in PuTTY»). Донор даёт поле
  /// «PuTTY/Terminal client path», где кроме пути к программе живут подстановки сеанса: «Using
  /// _PuTTY/Terminal client path_ box you can specify local path to PuTTY or other terminal client
  /// application that is used with _Open in PuTTY_ function. You can also use Microsoft Store app
  /// aliases here, for example the `wt.exe` for Windows Terminal»
  /// (https://winscp.net/eng/docs/ui_pref_integration_app). Пусто — штатный клиент площадки, тот же
  /// запуск, что у панели «Открыть терминал» на удалённой панели; раскрытием строки занимается
  /// слой `sshClient.ts`.
  sshClient: string;
}

/// Стороны панелей: те же слова, что `side` у `FilePanel`, и те же ключи, что у
/// `PanelColumns`, поэтому выбор панели в интерфейсе и в хранилище не разъезжается.
export type PanelSide = 'left' | 'right';
export const PANEL_SIDES: PanelSide[] = ['left', 'right'];

/// Наборы колонок на обе панели. Ключи совпадают с `side` панелей, чтобы выбор
/// стороны в интерфейсе и в хранилище был одним и тем же словом.
export interface PanelColumns {
  left: ColumnKey[] | null;
  right: ColumnKey[] | null;
}

/// Сохранённые ширины на обе панели. Ключи те же, что у `PanelColumns` и у `side`
/// панелей: сторона в интерфейсе, в хранилище и в обработчике мыши — одно слово.
export interface PanelWidths {
  left: ColumnWidths;
  right: ColumnWidths;
}

export const DEFAULT_SETTINGS: AppSettings = {
  editor: '',
  columns: { left: null, right: null },
  columnWidths: { left: {}, right: {} },
  hexBytesPerLine: HEX_DEFAULT_WIDTH,
  saveCmdHistory: false,
  cmdHistory: [],
  showTabLockMark: true,
  tabLockReturnOnSwitch: true,
  quickViewWidth: null,
  windowGeometries: {},
  syncBrowse: false,
  sessionColors: {},
  sshClient: '',
};

/// Потолок значения: путь длиннее почти наверняка вставлен случайно, и показывать
/// его в поле смысла нет — он не помещается и не правится.
export const MAX_EDITOR_LENGTH = 512;

/// Управляет именем программы, а не командной строкой: перевод строки внутри
/// значения означал бы вставку, а не имя файла, и ушёл бы в запуск куском текста.
/// Пустое и пробельное значение — это «штатная программа», а не «команда из
/// пробела»: `trim` оставляет пустую строку, и она выходит тем же значением,
/// отдельной охраны пробельный ввод не требует (замер мутанта «охрана пустого
/// значения» — правка наблюдаемо не меняет ничего).
export function cleanProgram(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.length > MAX_EDITOR_LENGTH) return '';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return '';
  return trimmed;
}

/// Разбор наборов колонок. Принимаются две формы: объект `{left, right}` —
/// нынешняя, и массив — форма шага 1 (один набор на обе панели). Массив не
/// выбрасывается: сборки с ним уже выпущены, и после обновления пользователь
/// должен получить свой состав на обеих панелях, а не штатный набор.
export function parsePanelColumns(value: unknown): PanelColumns {
  if (Array.isArray(value)) {
    const shared = normalizeColumns(value);
    return { left: shared, right: shared };
  }
  if (typeof value === 'object' && value !== null) {
    const raw = value as { left?: unknown; right?: unknown };
    return { left: normalizeColumns(raw.left), right: normalizeColumns(raw.right) };
  }
  return { left: null, right: null };
}

/// Разбор сохранённых ширин по панелям. Только форма `{left, right}`: поле новое,
/// старой формы у него нет, а выдуманную (массив колонок вместо карты) лучше
/// вернуть пустой, чем угадывать сторону.
export function parsePanelWidths(value: unknown): PanelWidths {
  if (typeof value !== 'object' || value === null) return { left: {}, right: {} };
  const raw = value as { left?: unknown; right?: unknown };
  return { left: parseColumnWidths(raw.left), right: parseColumnWidths(raw.right) };
}

export function parseSettings(value: unknown): AppSettings {
  if (typeof value !== 'object' || value === null) return DEFAULT_SETTINGS;
  const raw = value as {
    editor?: unknown; columns?: unknown; columnWidths?: unknown; hexBytesPerLine?: unknown;
    saveCmdHistory?: unknown; cmdHistory?: unknown; showTabLockMark?: unknown;
    tabLockReturnOnSwitch?: unknown; quickViewWidth?: unknown; windowGeometries?: unknown;
    syncBrowse?: unknown;
    sessionColors?: unknown;
    sshClient?: unknown;
  };
  // Флаг читается строго как `true`: всё остальное — «не сохранять», иначе
  // «история: null» или «история: "включи"» в файле включила бы запись секретов
  // на диск без ведома пользователя.
  const saveCmdHistory = raw.saveCmdHistory === true;
  // Знак вкладки — наоборот: отсутствующее и испорченное значение даёт штатное
  // включённое. Строгое `=== false` спрятало бы звёздочку от «showTabLockMark:
  // "нет"», а это только оформление, и молча терять его нельзя.
  const showTabLockMark = typeof raw.showTabLockMark === 'boolean'
    ? raw.showTabLockMark
    : DEFAULT_SETTINGS.showTabLockMark;
  // Возврат при смене вкладки читается так же, как знак: испорченное значение
  // садится на штатное включённое, а не выключает автоматический возврат.
  // Выключение — намеренное действие пользователя через галку в окне настроек.
  const tabLockReturnOnSwitch = typeof raw.tabLockReturnOnSwitch === 'boolean'
    ? raw.tabLockReturnOnSwitch
    : DEFAULT_SETTINGS.tabLockReturnOnSwitch;
  // Строка вместо числа, `null` и не-конечное число — это «своей ширины нет», а не
  // ширина: `NaNpx` уехал бы в `grid-template-columns` и обнулил бы сетку дока.
  const quickViewWidth = typeof raw.quickViewWidth === 'number' && Number.isFinite(raw.quickViewWidth)
    ? clampQuickViewPx(raw.quickViewWidth)
    : null;
  // Карта положений окна разбирается целиком своим слоем: массив, строка и объект с
  // битыми записями дают пустую карту, а не половину схемы, потому что частичная
  // геометрия восстановила бы окно в координатах, которых пользователь не сохранял.
  const windowGeometries = parseWindowGeometries(raw.windowGeometries);
  // Слежение включается действием пользователя, а не содержимым файла: строка «включи» или
  // число в испорченном поле не должны двигать панель, которую никто не просил.
  const syncBrowse = typeof raw.syncBrowse === 'boolean'
    ? raw.syncBrowse
    : DEFAULT_SETTINGS.syncBrowse;
  // Карта цветов разбирается своим слоем: битое значение и лишние записи не должны дожить до
  // рендера, иначе неизвестный идентификатор уехал бы в `borderTopColor` как пустая строка.
  const sessionColors = cleanSessionColors(raw.sessionColors);
  // Строка клиента переживает только разбор слоя: значение с управляющим символом и слишком длинное
  // садятся на пустое, то есть на штатный клиент площадки, а не на половину команды.
  const sshClient = cleanSshClient(raw.sshClient);
  return {
    editor: cleanProgram(raw.editor),
    columns: parsePanelColumns(raw.columns),
    columnWidths: parsePanelWidths(raw.columnWidths),
    hexBytesPerLine: isHexWidth(raw.hexBytesPerLine) ? raw.hexBytesPerLine : HEX_DEFAULT_WIDTH,
    saveCmdHistory,
    cmdHistory: saveCmdHistory ? cleanStoredHistory(raw.cmdHistory) : [],
    showTabLockMark,
    tabLockReturnOnSwitch,
    quickViewWidth,
    windowGeometries,
    syncBrowse,
    sessionColors,
    sshClient,
  };
}

export function loadSettings(): AppSettings {
  try {
    return parseSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null'));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/// Сохранение идёт через `parseSettings`: поле правится человеком, и в
/// хранилище должно ложить то же значение, которое приложение готово прочитать,
/// а не сырой ввод.
export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(parseSettings(settings)));
}

/// Правка одной ширины: число пикселей или `null` — снять сохранённое значение и
/// вернуть колонку к справочнику. Возвращает настройки целиком, потому что
/// панель знает только свою сторону и свою колонку. Границы значения ставит
/// `clampColumnWidth` — состояние приложения и то, что уйдёт в хранилище через
/// `saveSettings`, обязаны сходиться, иначе после перезапуска колонка села бы на
/// другую ширину.
export function setColumnWidth(
  settings: AppSettings,
  side: PanelSide,
  key: ColumnKey,
  px: number | null,
): AppSettings {
  const widths: ColumnWidths = { ...settings.columnWidths[side] };
  if (px === null) delete widths[key];
  else widths[key] = clampColumnWidth(px);
  return { ...settings, columnWidths: { ...settings.columnWidths, [side]: widths } };
}

/// Ширина hex-строки: та же схема, что у `setColumnWidth` — значение проходит
/// через `parseSettings` вместе со всем остальным, поэтому состояние приложения и
/// хранилище не расходятся, а неизвестная ширина (поле правит человек) садится на
/// штатную, а не уезжает в раскладку строки.
export function setHexWidth(settings: AppSettings, width: HexWidth): AppSettings {
  return { ...settings, hexBytesPerLine: width };
}

/// Включает и выключает сохранение истории команд (TC 3.7, #255 (а), шаг 3).
/// Снятие флага чистит и список: «выключено» обязано означать «на диске ничего не
/// осталось», иначе пароли в аргументах пережили бы выключенную настройку.
/// Включение берёт живой список сеанса (`live`), а не то, что уже лежит на диске:
/// галочка в окне настроек обязана сохранить набранное в этом окне, а не прошлый
/// снимок. `App` дописывает список в хранилище и дальше, при каждой новой команде.
export function setCmdHistoryPersistence(
  settings: AppSettings,
  on: boolean,
  live: readonly string[] = settings.cmdHistory,
): AppSettings {
  return { ...settings, saveCmdHistory: on, cmdHistory: on ? [...live] : [] };
}

/// Показ знака закреплённой вкладки (TC 2.7, #332 (а)). Одна величина на обе
/// панели: у донора опция стоит в общем окне Configuration → Folder tabs, а не
/// в настройках левой или правой панели.
export function setTabLockMark(settings: AppSettings, on: boolean): AppSettings {
  return { ...settings, showTabLockMark: on };
}

/// Возврат мягко закреплённой вкладки при смене вкладки (TC 2.7, #332 (в) шаг 3).
/// Одна величина на обе панели — по той же причине, что и знак: у донора опция
/// лежит в общем окне настроек вкладок. Ручные векторы (клик по активной вкладке,
/// кнопка `\`, `Ctrl+\`) настройка не отключает: снятый флажок обязан оставлять
/// способ вернуться, иначе закреплённый путь становится недостижим.
export function setTabLockReturn(settings: AppSettings, on: boolean): AppSettings {
  return { ...settings, tabLockReturnOnSwitch: on };
}

/// Сохранённая ширина дока быстрого просмотра (TC 3.2, #331 (г)). Пишется только по
/// команде «Сохранить ширину дока» — донорская `Configuration/Save position`, — а не по
/// концу перетаскивания: движение мыши меняет сеанс, сохранение меняет хранилище.
/// `null` снимает значение, и док возвращается в дорожку противоположной панели. Границы
/// ставит `clampQuickViewPx` — состояние приложения и то, что уходит в хранилище, обязаны
/// сходиться, иначе после перезапуска док сел бы на другую ширину.
export function setQuickViewWidth(settings: AppSettings, px: number | null): AppSettings {
  return { ...settings, quickViewWidth: px === null ? null : clampQuickViewPx(px) };
}

/// Часть сводки про ширину дока. Снятая — штатное значение, и в журнале она ничего не
/// добавляет: строка «Настройки: …» на каждое движение мыши не должна утверждать, что
/// что-то легло на диск. Сохранённая названа числом — пользователь сверяет его с доком.
export function quickViewWidthNote(px: number | null): string {
  return px === null ? '' : ` · док: ${px} px`;
}

/// Сохранённые положения окон целиком приходят из слоя `windowState.ts`: этот
/// setter только кладёт готовую карту, чтобы вызывающий код не смешивал правку
/// карты с записью схемы.
export function setWindowGeometries(settings: AppSettings, map: WindowGeometryMap): AppSettings {
  return { ...settings, windowGeometries: map };
}

/// Зеркалирование навигации панелей (WINSCP 1.9). Одна величина на обе панели: режим описывает
/// связь между ними, а не свойство левой или правой стороны — у донора это один переключатель
/// в меню `Commands`, только запомненный на сайт.
export function setSyncBrowse(settings: AppSettings, on: boolean): AppSettings {
  return { ...settings, syncBrowse: on };
}

/// Карта цветов вкладок целиком приходит из слоя `sessionColor.ts`: этот setter только кладёт
/// готовую карту, чтобы вызывающий код не смешивал правку карты с записью схемы (тот же приём,
/// что у `setWindowGeometries`).
export function setSessionColors(
  settings: AppSettings,
  map: Record<string, string>,
): AppSettings {
  return { ...settings, sessionColors: map };
}

/// Часть сводки про слежение. Выключенное — штатное значение, и в журнале оно ничего не
/// добавляет. Включённое названо словами: пользователь смотрит на вторую панель и видит, что
/// она поехала сама, — сводка обязана сказать, почему.
export function syncBrowseNote(settings: AppSettings): string {
  return settings.syncBrowse ? ' · навигация: панели следят друг за другом' : '';
}

/// Часть сводки про положение окна. Пустая карта — штатное значение, и в журнале она
/// ничего не добавляет. Непустая называет число записей: их столько, сколько
/// разрешений экрана пользователь сохранил, и «Забыть» обязано снять именно их.
export function windowGeometryNote(map: WindowGeometryMap): string {
  const entries = Object.keys(map).length;
  return entries === 0 ? '' : ` · окна: сохранено ${entries}`;
}

/// Часть сводки про знак вкладки. Включённый — штатное значение, и в журнале он
/// ничего не добавляет: строка «Настройки: …» на каждое переключение не должна
/// утверждать, что изменилось то, что не менялось. Скрытый назван словами,
/// потому что пользователь смотрит на полосу вкладок и не находит знака.
export function tabLockMarkNote(settings: AppSettings): string {
  return settings.showTabLockMark ? '' : ' · вкладки: без звёздочки, замок действует';
}

/// Часть сводки про возврат при смене вкладки. Включённый — штатное значение, и
/// в журнале оно ничего не добавляет. Снятое называет ручные векторы словами:
/// пользователь выключил автоматический возврат и смотрит на «!» — сводка обязана
/// сказать, чем возвращаться.
export function tabLockReturnNote(settings: AppSettings): string {
  return settings.tabLockReturnOnSwitch ? '' : ' · вкладки: возврат при смене снят — кнопка \\ и Ctrl+\\';
}

/// Подпись для журнала и подсказки: пользователь должен видеть, что именно
/// сохранено, а не что «настройка задана».
export function editorLabel(settings: AppSettings): string {
  return settings.editor === '' ? 'штатная программа ОС' : settings.editor;
}

/// Часть сводки про историю команд. Выключенное сохранение ничего не добавляет —
/// это штатное значение, как штатные ширины колонок. Включённое называет число
/// строк: пользователь смотрит в журнал и видит, сколько аргументов легло на диск.
export function cmdHistoryNote(settings: AppSettings): string {
  if (!settings.saveCmdHistory) return '';
  return ` · история команд: сохраняется (${settings.cmdHistory.length})`;
}

export function settingsSummary(settings: AppSettings): string {
  const { left, right } = settings.columns;
  return `правка: ${editorLabel(settings)} · колонки: левая — ${columnsLabel(left)}, правая — ${columnsLabel(right)}${widthNotes(settings.columnWidths)}${hexWidthNote(settings.hexBytesPerLine)}${cmdHistoryNote(settings)}${tabLockMarkNote(settings)}${tabLockReturnNote(settings)}${quickViewWidthNote(settings.quickViewWidth)}${windowGeometryNote(settings.windowGeometries)}${syncBrowseNote(settings)}${sessionColorsNote(settings.sessionColors)}${sshClientNote(settings.sshClient)}`;
}

/// Часть сводки про ширину hex-строки. Штатное значение ничего не добавляет — по той
/// же причине, что и штатные ширины колонок: строка «Настройки: …» на каждое
/// переключение не должна утверждать, что изменилось то, что не менялось.
export function hexWidthNote(width: HexWidth): string {
  if (width === HEX_DEFAULT_WIDTH) return '';
  return ` · hex: ${hexWidthLabel(width)} в строке`;
}

/// Часть сводки про ширины. Пустая настройка ничего не добавляет: «ширины:
/// штатные» в журнале на каждое переключение набора читалось бы как изменение,
/// которого не было. Если сдвинута колонка одной панели, вторая называется
/// штатной прямо в сводке — иначе строка обещала бы одинаковые ширины.
function widthNotes(widths: PanelWidths): string {
  const left = widthsLabel(widths.left);
  const right = widthsLabel(widths.right);
  if (left === null && right === null) return '';
  return ` · ширины: левая — ${left ?? 'штатные'}, правая — ${right ?? 'штатные'}`;
}
