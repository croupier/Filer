import { decodePreview, PREVIEW_ENCODING_CHOICES, previewTruncationNotice, type PreviewView } from './preview';
import { planImagePreview, rasterLabel } from './imagePreview';
import { planMediaPreview, type MediaElement } from './mediaPreview';
import { formatBytes } from './format';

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
/// Имя трека и исполнитель требуют тегов — это #330. Сведения о занятом месте для
/// каталога требуют отдельной команды измерения — шаг той же строки плана.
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

/// Что док показывает вместо содержимого и почему. `null` — читать можно.
export function quickViewRefusal(entry: QuickViewEntry | null): string | null {
  if (!entry) return 'под курсором нет строки — док показывает файл из списка панели';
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

/// Подпись страницы разбора без клавиши-номера окна `F3`: док не переключает кодировку,
/// ему важно назвать то, чем тело показано.
function encodingLabel(id: string): string {
  return PREVIEW_ENCODING_CHOICES.find((choice) => choice.id === id)?.label ?? id;
}

/// Решение о показе. Порядок повторяет окно `F3`: сначала магические байты растра и медиа
/// (они читаются по началу тела), затем текстовый разбор, а двоичное тело — последний
/// признак, иначе нули в теле уехали бы побайтовым мусором вместо названия.
///
/// Догрузки по прокрутке у дока нет: он показывает префикс одного чтения и обязан назвать
/// усечение тем же текстом, что и окно.
export function planQuickView(entry: QuickViewEntry, view: PreviewView): QuickViewSurface {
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

  const decoded = decodePreview(bytes, 'auto');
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

/// Строка журнала на переключение режима. Результат действия, а не имя команды: журнал
/// читается как «что произошло».
export function quickViewLog(on: boolean, entry: QuickViewEntry | null): string {
  if (!on) return 'быстрый просмотр выключен';
  const refusal = quickViewRefusal(entry);
  return refusal === null
    ? `быстрый просмотр включён: ${entry?.name ?? ''}`.trimEnd()
    : `быстрый просмотр включён: ${refusal}`;
}

/// Подсказка в подвале дока: чем выключить и почему список продолжает слушаться.
export const QUICK_VIEW_HINT = 'Ctrl+Q — выключить; стрелки панели листают список, док следует за курсором';
