/// Настройки приложения (TC 3.5, шаг 1, и TC 3.6, шаг 1). Слой чистый, как
/// `jobLimits.ts` и `layout.ts`: значение живёт под одним ключом, а битое
/// хранилище и поле, отредактированное человеком, не роняют интерфейс — наружу
/// выходит только известная схема.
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
  const raw = value as { editor?: unknown; columns?: unknown; columnWidths?: unknown };
  return {
    editor: cleanProgram(raw.editor),
    columns: parsePanelColumns(raw.columns),
    columnWidths: parsePanelWidths(raw.columnWidths),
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

/// Подпись для журнала и подсказки: пользователь должен видеть, что именно
/// сохранено, а не что «настройка задана».
export function editorLabel(settings: AppSettings): string {
  return settings.editor === '' ? 'штатная программа ОС' : settings.editor;
}

export function settingsSummary(settings: AppSettings): string {
  const { left, right } = settings.columns;
  return `правка: ${editorLabel(settings)} · колонки: левая — ${columnsLabel(left)}, правая — ${columnsLabel(right)}${widthNotes(settings.columnWidths)}`;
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
