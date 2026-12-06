/// Настройки приложения (TC 3.5, шаг 1, и TC 3.6, шаг 1). Слой чистый, как
/// `jobLimits.ts` и `layout.ts`: значение живёт под одним ключом, а битое
/// хранилище и поле, отредактированное человеком, не роняют интерфейс — наружу
/// выходит только известная схема.
import { columnsLabel, normalizeColumns, type ColumnKey } from './columns';

export const SETTINGS_KEY = 'filer.settings.v1';

export interface AppSettings {
  /// Своя программа для `F4` (строка 3.3, #247 (в)). Пусто — штатная программа
  /// площадки: Windows — Блокнот, macOS — `open -t`, Linux — `$VISUAL`,
  /// `$EDITOR`, иначе `xdg-open`.
  editor: string;
  /// Пользовательские наборы колонок по панелям (строка 3.6, шаг 3, #252 (а)).
  /// У донора составы независимы (`LeftDefColumns` и `RightDefColumns` в
  /// `wincmd.ini`), поэтому набор левой панели не меняет правую. `null` на
  /// стороне — своего набора нет, панель остаётся на пресете
  /// `Ctrl+F1`/`Ctrl+F2`.
  columns: PanelColumns;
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

export const DEFAULT_SETTINGS: AppSettings = {
  editor: '',
  columns: { left: null, right: null },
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

export function parseSettings(value: unknown): AppSettings {
  if (typeof value !== 'object' || value === null) return DEFAULT_SETTINGS;
  const raw = value as { editor?: unknown; columns?: unknown };
  return { editor: cleanProgram(raw.editor), columns: parsePanelColumns(raw.columns) };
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

/// Подпись для журнала и подсказки: пользователь должен видеть, что именно
/// сохранено, а не что «настройка задана».
export function editorLabel(settings: AppSettings): string {
  return settings.editor === '' ? 'штатная программа ОС' : settings.editor;
}

export function settingsSummary(settings: AppSettings): string {
  const { left, right } = settings.columns;
  return `правка: ${editorLabel(settings)} · колонки: левая — ${columnsLabel(left)}, правая — ${columnsLabel(right)}`;
}
