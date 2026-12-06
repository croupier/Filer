import { useEffect, useMemo, useRef, type KeyboardEvent, type UIEvent } from 'react';
import { ChevronLeft, ChevronRight, FileText, RefreshCw, X } from 'lucide-react';
import {
  decodePreview,
  PREVIEW_ENCODING_CHOICES,
  previewLoadLimitNotice,
  previewNearBodyEnd,
  previewTruncationNotice,
  type PreviewDecoded,
  type PreviewEncoding,
  type PreviewView,
} from '../lib/preview';
import { formatBytes } from '../lib/format';

/// Режим разбора: `auto` — признаки из слоя, остальное — страница, выбранная пользователем.
export type PreviewMode = PreviewEncoding | 'auto';

/// Цифра клавиатуры → режим: позиция страницы в списке `PREVIEW_ENCODING_CHOICES`. Числом
/// подписан каждый пункт и у донора (`.sandbox/tc-help/lister__encoding_menu.htm`), но там в
/// скобках номер кодовой страницы — «ANSI (local codepage) (0)», «Cyrillic KOI8-R (20866)»,
/// а не порядок в меню, поэтому нумерация окна своя и с донорскими числами не совпадает.
/// Нуль — возврат к автоопределению: своего пункта у донора нет, но без выхода из ручного
/// режима цифра 0 была бы ловушкой.
export function previewModeOfDigit(digit: string): PreviewMode | null {
  if (digit === '0') return 'auto';
  const index = Number(digit) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= PREVIEW_ENCODING_CHOICES.length) return null;
  return PREVIEW_ENCODING_CHOICES[index].id;
}

/// Подпись пункта: имя страницы и её клавиша — позиция в списке окна, а не код-пейдж.
export function previewEncodingLabel(id: PreviewEncoding): string {
  const index = PREVIEW_ENCODING_CHOICES.findIndex((item) => item.id === id);
  const choice = PREVIEW_ENCODING_CHOICES[index];
  return `${choice?.label ?? id} (${index + 1})`;
}

export interface PreviewDialogProps {
  /// Объект, ради которого открыто окно: имя, путь и размер из строки панели. Размер
  /// нужен именно показанный в списке, потому что команда отдаёт только байты, а
  /// «показаны первые … из …» сравнивает прочитанное с полным размером файла.
  entry: { name: string; path: string; size: number | null };
  /// Местоположение в списке файлов панели: донор листает именно его (`n`, `p`,
  /// `Alt+←`/`Alt+→`), и пользователь обязан видеть, сколько шагов ему осталось.
  index: number;
  total: number;
  /// Догрузка (TC 3.1, #253 (б) шаг 2): окно ничего не читает само и ничего не решает —
  /// состояние тела (`endReached`, `loadingMore`, `loadError`) приходит вместе с байтами,
  /// а окно только просит следующее окно и называет то, что тело не цело.
  view: PreviewView;
  /// Выбранный режим разбора. Окно держит его само: байты уже прочитаны, и смена
  /// кодировки обязана быть перерисовкой, а не новым обращением к диску.
  mode: PreviewMode;
  onNext: () => void;
  onPrev: () => void;
  onReload: () => void;
  onMode: (mode: PreviewMode) => void;
  /// Зовётся, когда нижняя кромка видимой части тела дошла до запаса прокрутки.
  onLoadMore: () => void;
  onClose: () => void;
}

/// Знак, которым `TextDecoder` заменяет байт вне страницы: окно обязано сказать об этом
/// словами, иначе пользователь видит «мусор» и не понимает, что кодировка выбрана чужая.
const REPLACEMENT_CHAR = String.fromCodePoint(0xfffd);

function encodingLabel(decoded: PreviewDecoded) {
  const choice = PREVIEW_ENCODING_CHOICES.find((item) => item.id === decoded.encoding);
  return `${choice?.label ?? decoded.encoding}${decoded.auto ? ' · авто' : ''}`;
}

/// Окно внутреннего просмотрщика (TC 3.1, шаги 2–4). Шаг 2 дал контур «файл под
/// курсором → его текст», шаг 3 — перебор файлов списка (`n`, `p`, `Alt+←`/`Alt+→`)
/// и перечитку (`F2`), шаг 4 — выбор кодировки. У донора «you can switch from one
/// file to the next/previous
/// using the keys n (next) and p (previous file). Alternatively you can use
/// Alt+Arrow Left and Alt+Arrow Right» и «Press F2 to refresh the content of a file»
/// (`.sandbox/tc-help/listercontents.htm`).
///
/// Список файлов даёт панель — окно знает только свою позицию в нём. Каталог и
/// удалённые пути из перебора исключены на стороне панели: чтение у них отказывает,
/// и листатель не должен наступать на отказ.
///
/// Пункты меню Encoding у донора пронумерованы («ANSI (local codepage) (0)», «ASCII/DOS
/// (local codepage) (1)», «Cyrillic KOI8-R (20866)»), поэтому цифра в окне выбирает
/// страницу, а `0` возвращает автоопределение. Ручной режим окно держит и при шаге
/// по списку: каталог в чужой странице читают подряд. Выбор живёт, пока открыто окно.
///
/// Догрузка при прокрутке закрыта шагом 2 (#253 (б)): тело копится в панели, окно только
/// просит следующее окно байт и называет то, что тело не цело. hex и картинки остаются за
/// этой границей, поэтому подсказка внизу обещает перебор, перечитку, кодировку, догрузку
/// и закрытие.
///
/// Байты в окно приходят целиком: разделение «слой чтения / окно» осталось с Этапа
/// 146, и здесь оно нужно — декодирование обязано быть перерисовкой, а не новым
/// обращением к диску.
///
/// `Alt+F4` из донорского списка закрытий («Keys: ESC or q or ALT+F4»,
/// `.sandbox/tc-help/lister_menufile.htm`) не перехватываем: на Windows это клавиша
/// самой оболочки окна, и в её перехвате нужды нет — `Esc` и `q` закрывают просмотр.
export function PreviewDialog({
  entry,
  index,
  total,
  view,
  mode,
  onNext,
  onPrev,
  onReload,
  onMode,
  onLoadMore,
  onClose,
}: PreviewDialogProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const decoded = useMemo(
    () => (view.status === 'ready' ? decodePreview(view.bytes, mode) : null),
    [view, mode],
  );

  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Клавиши принадлежат окну: панель под ним иначе ответила бы на Escape и на
    // буквы быстрого поиска так, будто список в фокусе.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
    if (plain && event.key.toLowerCase() === 'q') {
      event.preventDefault();
      onClose();
      return;
    }
    // `F2` внутри окна — перечитка, а не переименование панели: у донора клавиша
    // значит разное в разных окнах, и окно обязано забрать свою.
    if (plain && event.key === 'F2') {
      event.preventDefault();
      onReload();
      return;
    }
    // `Alt+←`/`Alt+→` у панелей — история каталогов, у Lister — соседние файлы.
    if (event.altKey && !event.ctrlKey && !event.metaKey
      && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      if (event.key === 'ArrowRight') onNext();
      else onPrev();
      return;
    }
    if (!plain) return;
    const letter = event.key.toLowerCase();
    // Цифры — кодировка по номеру пункта; `0` возвращает автоопределение.
    const picked = previewModeOfDigit(event.key);
    if (picked !== null) {
      event.preventDefault();
      onMode(picked);
      return;
    }
    // Буквы `n`/`p` панель под окном использует как быстрый поиск; здесь это
    // перебор файлов, и молчание было бы хуже подсказки.
    if (letter === 'n') {
      event.preventDefault();
      onNext();
    } else if (letter === 'p') {
      event.preventDefault();
      onPrev();
    }
  };

  const truncation =
    decoded && view.status === 'ready' ? previewTruncationNotice(view.bytes.length, entry.size ?? view.bytes.length) : null;
  const loadLimit = view.status === 'ready' ? previewLoadLimitNotice(view.bytes.length, entry.size) : null;
  // Флаги догрузки — часть состояния тела, а не отдельные аргументы: второе решение о том,
  // что читается и чем оборвалось, разошлось бы с первым при любой перечитке.
  const endReached = view.status === 'ready' && view.endReached === true;
  const loadingMore = view.status === 'ready' && view.loadingMore === true;
  const loadError = view.status === 'ready' ? view.loadError ?? null : null;
  // Плашка обрыва обязана назвать показанное: тело у готового состояния, а `loadError`
  // само по себе typescript не сужает — отсюда отдельная величина, а не второй `status` в JSX.
  const shownBytes = view.status === 'ready' ? view.bytes.length : 0;

  const onScrollBody = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (!previewNearBodyEnd(el.scrollTop, el.clientHeight, el.scrollHeight)) return;
    onLoadMore();
  };

  return (
    <div
      className="fixed inset-0 z-30 flex items-start justify-center bg-black/45 pt-12"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={shellRef}
        role="dialog"
        aria-label={`Просмотр ${entry.name}`}
        aria-modal="true"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-preview-status={view.status}
        className="flex w-[min(860px,94%)] max-h-[80vh] flex-col overflow-hidden rounded-lg border border-white/12 bg-[#121720] text-[12px] text-slate-200 shadow-2xl outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-white/8 px-3 py-2">
          <FileText size={14} className="text-slate-500" />
          <span className="truncate font-medium text-slate-100">{entry.name}</span>
          <span className="shrink-0 text-[11px] text-slate-500" data-preview-size>
            {entry.size === null ? '' : formatBytes(entry.size)}
          </span>
          <button
            type="button"
            aria-label="Прежний файл"
            title="Прежний файл списка (p, Alt+←)"
            onClick={onPrev}
            disabled={total < 2}
            className="ml-auto shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200 disabled:opacity-35"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            aria-label="Следующий файл"
            title="Следующий файл списка (n, Alt+→)"
            onClick={onNext}
            disabled={total < 2}
            className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200 disabled:opacity-35"
          >
            <ChevronRight size={14} />
          </button>
          <button
            type="button"
            aria-label="Перечитать файл"
            title="Перечитать файл (F2)"
            onClick={onReload}
            className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            aria-label="Закрыть просмотр"
            onClick={onClose}
            className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/8 px-3 py-1.5 text-[11px] text-slate-400">
          <span className="min-w-0 break-all" data-preview-path>
            {entry.path}
          </span>
          {total > 1 && (
            <span className="shrink-0" data-preview-position>{`файл ${index + 1} из ${total}`}</span>
          )}
          {decoded && (
            <span data-preview-encoding>{`кодировка: ${encodingLabel(decoded)}`}</span>
          )}
          <label className="flex shrink-0 items-center gap-1">
            показать как
            <select
              data-preview-encoding-select
              aria-label="Кодировка текста"
              value={mode}
              onChange={(event) => onMode(event.target.value as PreviewMode)}
              className="rounded-md border border-white/12 bg-[#0e1219] px-1 py-0.5 text-[11px] text-slate-200 outline-none hover:bg-white/6"
            >
              <option value="auto">авто (0)</option>
              {PREVIEW_ENCODING_CHOICES.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {previewEncodingLabel(choice.id)}
                </option>
              ))}
            </select>
          </label>
          {decoded && decoded.text.includes(REPLACEMENT_CHAR) && (
            <span data-preview-replacement>
              байты вне выбранной страницы показаны заменителем — попробуйте другую кодировку
            </span>
          )}
          {truncation && <span data-preview-truncated>{truncation}</span>}
          {decoded?.tailCut && <span data-preview-tailcut>обрезок символа в конце снят</span>}
        </div>

        <div
          onScroll={onScrollBody}
          data-preview-body
          className="min-h-0 flex-1 overflow-auto bg-[#0e1219] p-3"
        >
          {view.status === 'loading' && (
            <p className="text-slate-400" data-preview-loading>
              Читаю файл…
            </p>
          )}
          {view.status === 'error' && (
            <p className="text-amber-300" data-preview-error>
              {view.message}
            </p>
          )}
          {view.status === 'ready' && decoded?.binary && (
            <p className="text-amber-300" data-preview-binary>
              Двоичный файл: текст не показываем, {formatBytes(view.bytes.length)} прочитано.
            </p>
          )}
          {view.status === 'ready' && decoded && !decoded.binary && view.bytes.length === 0 && (
            <p className="text-slate-500" data-preview-empty>
              Файл пуст.
            </p>
          )}
          {view.status === 'ready' && decoded && !decoded.binary && view.bytes.length > 0 && (
            <pre
              data-preview-text
              className="whitespace-pre font-mono text-[11px] leading-4 text-slate-200"
            >
              {decoded.text}
            </pre>
          )}
          {loadingMore && (
            <p className="mt-2 text-slate-400" data-preview-loading-more>
              Догружаю…
            </p>
          )}
          {loadError && (
            <p className="mt-2 text-amber-300" data-preview-load-error>
              {`Догрузка оборвалась: ${loadError}. Показано ${formatBytes(shownBytes)}.`}
            </p>
          )}
          {loadLimit && (
            <p className="mt-2 text-slate-400" data-preview-load-limit>
              {loadLimit}
            </p>
          )}
        </div>

        <p className="shrink-0 border-t border-white/8 px-3 py-1.5 text-[11px] text-slate-500">
          Esc или q — закрыть окно · n и p или Alt+←/→ — соседние файлы списка · F2 — перечитать ·
          0 и цифры — кодировка · прокрутка вниз — догрузить. {endReached && !loadError ? 'Файл прочитан до конца.' : 'hex и картинки — следующие шаги просмотрщика (#253).'}
        </p>
      </div>
    </div>
  );
}
