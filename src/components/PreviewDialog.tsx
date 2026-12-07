import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type UIEvent } from 'react';
import { ChevronLeft, ChevronRight, FileText, RefreshCw, X } from 'lucide-react';
import { ContextMenu } from './ContextMenu';
import type { MenuNode } from './MenuSurface';
import {
  buildHexDump,
  hexChunksAsHex,
  hexChunksAsText,
  hexChunksSize,
  hexDumpNotice,
  hexOffsetLabel,
  hexRangeChunks,
  hexRowParts,
  hexSelectAll,
  hexSelectionChunks,
  hexStepSel,
  HEX_STEP_KEYS,
  HEX_WIDTHS,
  hexWidthLabel,
  type HexChunk,
  type HexSel,
  type HexWidth,
} from '../lib/hexdump';
import {
  HEX_REFUSAL_EMPTY,
  HEX_REFUSAL_OUTSIDE,
  hexHasSelection,
  hexMenuItems,
  hexMenuRefusal,
  type HexMenuState,
  type HexMenuVerb,
} from '../lib/hexMenu';
import {
  htmlCharsetNotice,
  htmlCharsetToPreview,
  htmlLinkAction,
  htmlLinkFailure,
  htmlPlanNotice,
  htmlToggleHint,
  htmlToggleLabel,
  type HtmlLink,
  planHtmlPreview,
} from '../lib/htmlPreview';
import {
  formatZoomLabel,
  planImagePreview,
  rasterLabel,
  ZOOM_DEFAULT,
  zoomByStep,
  zoomByWheel,
  zoomedSize,
  zoomStepOfKey,
  type RasterKind,
} from '../lib/imagePreview';
import {
  formatVolumeLabel,
  mediaLabel,
  sniffMediaKind,
  planMediaPreview,
  volumeByStep,
  volumeRatio,
  volumeStepOfKey,
  VOLUME_DEFAULT_PERCENT,
  type MediaKind,
} from '../lib/mediaPreview';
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
  /// Hex-форма тела (TC 3.1, #253 (в) шаг 1). Живёт в панели, как и кодировка: шаг по
  /// списку обязан оставить тот же показ, а закрытие окна — снять его.
  hex: boolean;
  /// Байт в hex-строке (TC 3.1, #253 (в) шаг 2). Живёт в настройке, а не в окне: шаг по
  /// списку и новое окно обязаны показать ту же разбивку, что пользователь выбрал.
  hexWidth: HexWidth;
  /// Показ HTML без тегов (TC 3.1, #253 (д) шаг 1). Тоже живёт в панели: «текст», «hex» и
  /// «HTML» — три вида одного тела, включённых по одному за раз.
  html: boolean;
  onNext: () => void;
  onPrev: () => void;
  onReload: () => void;
  onMode: (mode: PreviewMode) => void;
  /// Переключение hex-формы: окно знает показ, а решение о том, жить ли ему при шаге по
  /// списку и при закрытии, принимает панель — там же, где и кодировка.
  onHex: () => void;
  /// Ширина строки: окно знает набор и текущее значение, а решает `App` — там живут
  /// хранилище и журнал настроек (тот же путь, что у `onColumnWidth`).
  onHexWidth: (width: HexWidth) => void;
  /// Переключение HTML-показа — зеркало `onHex`: совместность форм решает панель.
  onHtml: () => void;
  /// Переход по относительной ссылке: у донора она «will open lister with the linked file»
  /// (`.sandbox/tc-help/lister_menuoptions.htm`), поэтому окно отдаёт разрешённый путь, а
  /// читает его панель — там же живут токен идущих ответов и список перебора.
  onOpenLink: (path: string) => void;
  /// Внешняя ссылка: окно отдаёт адрес панели, а та зовёт систему и возвращает её ответ —
  /// текстом, который показывается плашкой. Отказ оболочки иначе остался бы молчанием, а
  /// журнал ведёт панель, потому что там же пишется «Правка:» и запуск команд.
  onOpenUrl: (url: string) => Promise<string>;
  /// Копирование выделения из hex-тела. Буфер обмена ОС — сторона панели: окно отдаёт
  /// готовый текст и получает ответ удалось ли, чтобы не сообщать об успехе наугад.
  onCopyHex: (text: string) => Promise<boolean>;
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

/// Окно внутреннего просмотрщика (TC 3.1, шаги 2–4 и hex-форма #253 (в)). Шаг 2 дал контур
/// «файл под курсором → его текст», шаг 3 — перебор файлов списка (`n`, `p`,
/// `Alt+←`/`Alt+→`) и перечитку (`F2`), шаг 4 — выбор кодировки. У донора «you can switch from one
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
/// просит следующее окно байт и называет то, что тело не цело. Шаг 3 (#253 (в)) добавил
/// hex-форму: `Ctrl+H` переключает показ, тело остаётся тем же, и догрузка в hex не идёт,
/// потому что окно рисует только первые `HEX_MAX_BYTES` и обязана назвать срез. Шаг (г) дал
/// растровые картинки с зумом, шаг (д) — показ HTML без тегов (`Ctrl+M`) и мультимедиа:
/// формы живут над тем же телом, а не вместо него, поэтому подсказка внизу перечисляет
/// перебор, перечитку, кодировку, hex, HTML, копирование и закрытие, а на показанном
/// медиа — ещё и громкость с переходом по списку в конце файла.
///
/// Мультимедиа (TC 3.1, #253 (д) шаг 3) играет тем же телом, что и картинка: решение
/// «показывать или назвать причину» снимает слой `planMediaPreview`, а окно держит
/// объект-URL, шкалу громкости и признак выключенного звука. Играть префиксом нельзя, поэтому
/// отказ по потолку чтения называется теми же словами, что у растра.
///
/// Копирование выделения у донора живёт в меню правой кнопки («the right-click context
/// menu can be used to copy the selection as text or hexadecimal characters»,
/// `.sandbox/tc-help/listercontents.htm`), а не на клавишах. Своего меню у окна нет —
/// тот же приём, что с меню Encoding: выбор сделан кнопками и клавишами `Ctrl+C` /
/// `Ctrl+Shift+C`, а буфер обмена ОС отдаёт панель, потому что отказ нужно называть в журнале.
///
/// Выделение клавишами (#253 (в), шаг 5) — вторая половина донорского текста: «Select all …
/// Shortcut: CTRL+A» и «With the text cursor you can select text with Shift+Arrow keys,
/// and copy with Ctrl+C» (`.sandbox/tc-help/lister_menuedit.htm`, `listercontents.htm`).
/// Окно держит позиции в самом теле, а не в DOM, и подсвечивает их той же выборкой, которой
/// копирует, — иначе клавиатура давала бы невидимое выделение. Отличия от донора сознательные
/// и ждут своих шагов: у донора курсор включается `F6`, а без него стрелки прокручивают тело
/// sideways; у нас курсор живёт, пока есть выделение, а до него стрелки остаются нативной
/// прокруткой. Курсор по клику (позиция под мышью) и переход словами по `Ctrl+стрелка` —
/// следующие шаги, поэтому клик снимает клавиатурное выделение, а не ставит курсор.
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
  hex,
  hexWidth,
  html,
  onNext,
  onPrev,
  onReload,
  onMode,
  onHex,
  onHexWidth,
  onHtml,
  onOpenLink,
  onOpenUrl,
  onCopyHex,
  onLoadMore,
  onClose,
}: PreviewDialogProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const decoded = useMemo(
    () => (view.status === 'ready' ? decodePreview(view.bytes, mode) : null),
    [view, mode],
  );
  // Hex-тело считается из накопленных байт, а не из `decoded.text`: донорская форма
  // показывает байты, и текстовая колонка в ней — те же байты, а не расшифровка страницы.
  const hexDump = useMemo(
    () => (hex && view.status === 'ready' ? buildHexDump(view.bytes, hexWidth) : null),
    [hex, view, hexWidth],
  );
  const [hexCopy, setHexCopy] = useState<{ kind: 'ok' | 'fail'; text: string } | null>(null);
  // Клавиатурное выделение hex-тела: `null` — выделения нет, и копирование берёт то, что
  // вытянуто мышью. Позиции — числа в показанных строках, а не `Range`: см. `hexdump.ts`.
  const [hexSel, setHexSel] = useState<HexSel | null>(null);
  // Правый клик в hex-теле (TC 3.1, #253 (в)): меню раскрывается по координатам курсора и
  // держит снимок выделения на момент клика. Снимок нужен, потому что `focus()` первого
  // пункта меню снимает нативное выделение вебвью, а отказ меню обязан совпасть с отказом
  // `Ctrl+C` на том же выделении.
  const [hexMenu, setHexMenu] = useState<{ x: number; y: number; state: HexMenuState } | null>(null);

  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  // Плашка копирования живёт до следующего копирования, смены файла, перечитки или возврата
  // в текст: иначе «Скопировано 4 байта» висело бы на пустом выделении следующего файла.
  // Выделение снимается вместе с ней — позиции считаются по показанным строкам, и на новом
  // теле те же числа означали бы другие байты.
  useEffect(() => {
    setHexCopy(null);
    setHexSel(null);
    // Меню держит снимок старого тела: на новом теле его пункты скопировали бы байты
    // прошлой перечитки, поэтому смена файла, формы и тела закрывает меню.
    setHexMenu(null);
  }, [entry.path, hex, hexDump]);

  // Растровый показ (TC 3.1, #253 (г)): решение «показывать или назвать причину» живёт в
  // слое `planImagePreview`, здесь только объект-URL для `<img>`. План считается из байт,
  // формы и размера объекта, поэтому он меняется и на шаге по списку, и на перечитке.
  const imagePlan = useMemo(
    () => (view.status === 'ready' && !hex
      ? planImagePreview(view.bytes, entry.size, view.endReached === true)
      : null),
    [view, hex, entry.size],
  );
  // Показанная картинка: `url` живёт ровно столько, сколько показано это тело, иначе
  // следующий файл открылся бы картинкой предыдущего.
  const [image, setImage] = useState<{ url: string; kind: RasterKind } | null>(null);
  const [imageNatural, setImageNatural] = useState<{ width: number; height: number } | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(ZOOM_DEFAULT);
  const imageShown = imagePlan !== null && imagePlan.show && image !== null && imageError === null;
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (imagePlan === null || !imagePlan.show || view.status !== 'ready') {
      setImage(null);
      setImageNatural(null);
      setImageError(null);
      setZoom(ZOOM_DEFAULT);
      return;
    }
    // `slice()` не косметика: `Uint8Array<ArrayBufferLike>` в `BlobPart` не помещается, а
    // копия тела картинки стоит дешевле, чем обещание про тип буфера в приведении типа.
    const url = URL.createObjectURL(new Blob([view.bytes.slice()], { type: imagePlan.mime }));
    setImage({ url, kind: imagePlan.kind });
    setImageNatural(null);
    setImageError(null);
    setZoom(ZOOM_DEFAULT);
    return () => URL.revokeObjectURL(url);
  }, [imagePlan, view]);

  // Мультимедиа (TC 3.1, #253 (д) шаг 3): план считает слой, окно держит объект-URL, шкалу
  // громкости и выключенный звук. Формы взаимоисключающие: растр и медиа понюхом не
  // пересекаются, но оба обязаны уступить hex и HTML-показу, где тело показывают иначе.
  // Шкала при этом переживает шаг по списку: плеер у окна один, как у донора.
  const mediaPlan = useMemo(
    () => (view.status === 'ready' && !hex && !html
      ? planMediaPreview(view.bytes, entry.size, view.endReached === true)
      : null),
    [view, hex, html, entry.size],
  );
  // Форма показа (hex, HTML) и пауза между файлами не меняют того, чем являются байты:
  // шкала сбрасывается только на готовом теле, которое медиа не является.
  const mediaKind = useMemo(
    () => (view.status === 'ready' ? sniffMediaKind(view.bytes) : null),
    [view],
  );
  const [media, setMedia] = useState<{ url: string; kind: MediaKind; element: 'audio' | 'video' } | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [volume, setVolume] = useState(VOLUME_DEFAULT_PERCENT);
  const [muted, setMuted] = useState(false);
  const mediaShown = mediaPlan !== null && mediaPlan.show && media !== null && mediaError === null;
  // Два ref-а, а не один общий: `useRef<HTMLMediaElement>` не подходит ни `<audio>`,
  // ни `<video>` — движок типизирует каждый тег его же элементом.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (mediaPlan === null || !mediaPlan.show || view.status !== 'ready') {
      setMedia(null);
      setMediaError(null);
      // Громкость и выключенный звук принадлежат окну, а не файлу: донорская «playlist
      // function» ведёт тот же плеер, и сброс на паузе между файлами вернул бы звук,
      // который пользователь убрал. Чужое тело шкалу всё-таки сбрасывает — иначе она
      // перешла бы следующему плееру тихой.
      if (view.status === 'ready' && mediaKind === null) {
        setVolume(VOLUME_DEFAULT_PERCENT);
        setMuted(false);
      }
      return;
    }
    const url = URL.createObjectURL(new Blob([view.bytes.slice()], { type: mediaPlan.mime }));
    setMedia({ url, kind: mediaPlan.kind, element: mediaPlan.element });
    setMediaError(null);
    return () => URL.revokeObjectURL(url);
  }, [mediaPlan, mediaKind, view]);

  // Шкала применяется к элементу, а не остаётся числом в состоянии: подпись обязана
  // совпадать с тем, что пользователь слышит. `muted` React ставит свойством, и эффект
  // повторяет его здесь намеренно: шаг громкости при выключенном звуке не должен его
  // случайно вернуть.
  useEffect(() => {
    const node = audioRef.current ?? videoRef.current;
    if (node === null) return;
    node.volume = volumeRatio(volume);
    node.muted = muted;
  }, [volume, muted, media]);

  // Донорская «playlist function»: «Lister will switch at the end of a file automatically
  // to the next file» (.sandbox/tc-help/listercontents.htm). Один файл в списке — переходить
  // некуда, и конец трека обязан остаться концом, а не шагом по чужому каталогу.
  const onMediaEnded = () => {
    if (total > 1) onNext();
  };

  // `Ctrl`+колесо масштабирует картинку, а не страницу. React навешивает `onWheel`
  // пассивным слушателем, и движок отклоняет `preventDefault` в нём, поэтому слушатель
  // ставится сам — с явным `passive: false`.
  useEffect(() => {
    const node = bodyRef.current;
    if (node === null || !imageShown) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      const delta = zoomByWheel(event.deltaY);
      if (delta === null) return;
      event.preventDefault();
      setZoom((prev) => zoomByStep(prev, delta));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [imageShown]);

  // Показ HTML без тегов (TC 3.1, #253 (д) шаг 1): план снимает слой, окно решает только
  // «показывать ли его». На двоичном теле и в hex-форме плана нет: там показанные байты
  // важнее разметки, и плашка другой формы уже названа.
  const htmlPlan = useMemo(
    () => (html && !hex && decoded && !decoded.binary ? planHtmlPreview(decoded.text, entry.path) : null),
    [html, hex, decoded, entry.path],
  );
  const htmlShown = htmlPlan !== null && htmlPlan.markup;
  // Страница из `<meta>`, которую окно умеет показать и которая отличается от выбранной:
  // только для неё кнопка переключения имеет смысл.
  const htmlCharsetTarget = htmlPlan?.charset ? htmlCharsetToPreview(htmlPlan.charset) : null;
  const htmlCharsetSwitch = htmlCharsetTarget !== null && decoded !== null && htmlCharsetTarget !== decoded.encoding;
  const [htmlNotice, setHtmlNotice] = useState<string | null>(null);
  // Номер клика по внешней ссылке: ответ оболочки приходит позже, чем окно могло сменить
  // файл, форму или другую ссылку, и запоздалый ответ обязан быть сброшен, а не показан.
  const linkSeq = useRef(0);
  // Ответ ссылки живёт до следующего клика, смены файла и выхода из режима: висящее
  // «открываю…» над другим файлом было бы вторым показом про прежнюю ссылку. Тот же сброс
  // поднимает номер — иначе идущий запрос вернул бы плашку уже над другим телом.
  useEffect(() => {
    linkSeq.current += 1;
    setHtmlNotice(null);
  }, [entry.path, html, hex]);

  /// Клик по ссылке: файловая уходит панели, сайт и почта уходят системе, остальные
  /// называются словами — молчаливая ссылка выглядела бы сломанной, а не ограниченная
  /// версиями окна.
  const openHtmlLink = (link: HtmlLink) => {
    const action = htmlLinkAction(link);
    if (action.kind === 'file') {
      linkSeq.current += 1;
      setHtmlNotice(null);
      onOpenLink(action.path);
      return;
    }
    if (action.kind === 'refuse') {
      linkSeq.current += 1;
      setHtmlNotice(action.notice);
      return;
    }
    const seq = linkSeq.current + 1;
    linkSeq.current = seq;
    setHtmlNotice(action.request);
    onOpenUrl(link.href).then(
      (answer) => {
        if (linkSeq.current === seq) setHtmlNotice(answer);
      },
      (error: unknown) => {
        if (linkSeq.current === seq) setHtmlNotice(htmlLinkFailure(link, error));
      },
    );
  };

  /// Общая часть обеих форм: буфер обмена ОС даёт панель, и ответ «удалось» нужен именно
  /// оттуда, чтобы не сообщать об успехе наугад.
  const sendHexChunks = async (chunks: HexChunk[], form: 'text' | 'hex') => {
    const text = form === 'hex' ? hexChunksAsHex(chunks) : hexChunksAsText(chunks);
    const size = hexChunksSize(chunks);
    const ok = await onCopyHex(text);
    // Число в байтах, а не словом «байт/байта/байтов»: склонение слоя не проверяет,
    // а `formatBytes` уже даёт тот же формат, что и размер в шапке окна.
    setHexCopy({
      kind: ok ? 'ok' : 'fail',
      text: ok
        ? `в буфер обмена ОС скопировано ${formatBytes(size)} со смещения ${hexOffsetLabel(chunks[0].offset)} — ${form === 'hex' ? 'шестнадцатеричными символами' : 'текстом'}`
        : 'Буфер обмена ОС недоступен: копирование не удалось',
    });
  };

  /// Мышиное выделение вебвью: его текст и номер строки hex-тела под началом. `row: null` —
  /// начало вне тела (шапка окна, плашка, подсказка), и копирование обязано назвать это
  /// отдельно от пустого выделения.
  const readNativeSelection = (): { text: string; row: number | null } => {
    const sel = window.getSelection?.() ?? null;
    const host = sel?.anchorNode?.parentElement ?? null;
    const marked = sel === null ? null : host?.closest('[data-hex-row]')?.getAttribute('data-hex-row');
    return { text: sel?.toString() ?? '', row: marked === null || marked === undefined ? null : Number(marked) };
  };

  /// Копирование выделения из hex-тела в одной из двух донорских форм.
  ///
  /// Выделение берётся как текст (`getSelection().toString()`), а слой находит его в
  /// показанном теле и переводит в байты: колонки раскладки постоянны, поэтому проверка
  /// остаётся строковой и проверяемой — `Range` в jsdom для привязки к колонкам нет.
  /// Строка-подсказка (`data-hex-row` под началом выделения) нужна, чтобы одинаковые
  /// строки из нулей не скопировались с начала файла.
  ///
  /// Клавиатурное выделение главнее мышиного: пока пользователь тянул его стрелками,
  /// случайный клик и нативный select-all окна не должны подменять то, что уйдёт в буфер.
  ///
  /// `taken` — снимок мышиного выделения, который передаёт меню: клик по пункту сбрасывает
  /// выделение вебвью до того, как до него дойдёт `onClick`, и без снимка пункт отвечал бы
  /// «ничего не выделено» на выделение, показанное в самих своих пунктах.
  const copyHexSelection = async (
    form: 'text' | 'hex',
    taken?: { text: string; row: number | null },
  ) => {
    if (!hexDump) return;
    if (hexSel !== null) {
      const chunks = hexRangeChunks(hexDump, hexSel);
      if (chunks.length === 0) {
        setHexCopy({
          kind: 'fail',
          text: hexSel.anchor === hexSel.head
            ? HEX_REFUSAL_EMPTY
            : 'В выделении нет байтов (колонка смещения или пустой хвост строки): копировать нечего',
        });
        return;
      }
      await sendHexChunks(chunks, form);
      return;
    }
    const native = taken ?? readNativeSelection();
    const chunks = hexSelectionChunks(hexDump, native.text, native.row);
    if (chunks === null) {
      setHexCopy({
        kind: 'fail',
        text: native.text.length === 0 ? HEX_REFUSAL_EMPTY : HEX_REFUSAL_OUTSIDE,
      });
      return;
    }
    await sendHexChunks(chunks, form);
  };

  /// Правый клик по hex-телу: меню раскрывается по координатам курсора и показывает три
  /// донорских глагола. Неактивные пункты кликабельны быть не могут, поэтому причину
  /// отказа берёт на себя плашка копирования — те же слова, что ответили бы на `Ctrl+C`.
  const openHexMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const state: HexMenuState = { step: hexSel, native: readNativeSelection() };
    setHexMenu({ x: event.clientX, y: event.clientY, state });
    if (!hexHasSelection(state)) setHexCopy({ kind: 'fail', text: hexMenuRefusal(state) });
  };

  const runHexMenu = (verb: HexMenuVerb) => {
    const snapshot = hexMenu?.state ?? null;
    setHexMenu(null);
    if (verb === 'clear') {
      setHexSel(null);
      window.getSelection?.()?.removeAllRanges();
      return;
    }
    void copyHexSelection(verb === 'copy-hex' ? 'hex' : 'text', snapshot?.native);
  };

  const hexMenuNodes = (state: HexMenuState): MenuNode[] =>
    hexMenuItems(state).map((item) => ({
      label: item.label,
      action: item.verb,
      disabled: !item.enabled,
      // Клавиша-дубликат показывается только у кликабельного пункта: у неактивного в
      // `hint` лежит текст отказа, и в правой колонке меню он превратился бы в кашу.
      shortcut: item.enabled ? item.hint : undefined,
    }));

  /// Клавиша донорского текстового курсора в hex-форме. Возвращает `false`, когда окно
  /// клавишу не забрало: без активного выделения стрелки и `Home`/`End` обязаны остаться
  /// нативной прокруткой тела — у донора они значат ровно это, пока курсор выключен
  /// (`F6`), а курсор по клику — следующий шаг просмотрщика.
  const stepHexSelection = (event: KeyboardEvent<HTMLDivElement>): boolean => {
    if (!hex) return false;
    const step = HEX_STEP_KEYS.find((key) => key === event.key) ?? null;
    if (step === null || event.ctrlKey || event.altKey || event.metaKey) return false;
    if (hexDump === null || (!event.shiftKey && hexSel === null)) return false;
    event.preventDefault();
    setHexSel((prev) => hexStepSel(hexDump, prev, step, event.shiftKey));
    return true;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Клавиши принадлежат окну: панель под ним иначе ответила бы на Escape и на
    // буквы быстрого поиска так, будто список в фокусе.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      // Открытое меню забирает `Esc` первым: у донора клавиша снимает всплывающее меню,
      // а окно остаётся на месте. Иначе первый `Esc` закрывал бы просмотрщик.
      if (hexMenu !== null) {
        setHexMenu(null);
        return;
      }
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
    // `Ctrl+H` — переключатель hex-формы. У донора клавиши у режима нет (Lister переключают
    // кнопкой своей панели инструментов и настройкой «Display at startup»), поэтому клавиша
    // наша и выбрана по мнемонике hex-редакторов.
    if (event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'h') {
      event.preventDefault();
      onHex();
      return;
    }
    // `Ctrl+M` — переключатель HTML-показа. У донора режим «HTML-Text (strip tags)» сидит в
    // меню View as и на кнопке панели, клавиши у него нет (`.sandbox/tc-help/lister_menuoptions.htm`),
    // поэтому клавиша наша: `M` от markup, рядом с `H` от hex.
    if (event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'm') {
      event.preventDefault();
      onHtml();
      return;
    }
    // `Ctrl+A` — донорский «Select all: Selects the whole file for copying to the clipboard.
    // Shortcut: CTRL+A» (`.sandbox/tc-help/lister_menuedit.htm`). В hex-форме клавиша
    // перехвачена: нативный select-all выделяет всё окно вместе с шапкой и плашками, и
    // копирование отвечало бы «выделение взято не из hex-тела».
    if (hex && hexDump && event.ctrlKey && !event.altKey && !event.metaKey
      && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      setHexSel(hexSelectAll(hexDump));
      return;
    }
    // Стрелки и `Home`/`End` — донорский текстовый курсор («With the text cursor you can
    // select text with Shift+Arrow keys, and copy with Ctrl+C»,
    // `.sandbox/tc-help/listercontents.htm`).
    if (stepHexSelection(event)) return;
    // В hex-показе `Ctrl+C` означает донорскую форму «как текст», а `Ctrl+Shift+C` —
    // «как шестнадцатеричные символы»: обе вместо нативного копирования, потому что
    // нативное унесло бы в буфер колонку смещения и разделители колонок.
    if (hex && event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      void copyHexSelection(event.shiftKey ? 'hex' : 'text');
      return;
    }
    // Зум картинки: «Images can be zoomed in or out using the +/- keys on the numeric
    // keypad or Ctrl+mouse wheel. … Ctrl+0 resets the zoom factor to 100%»
    // (`.sandbox/tc-help/listercontents.htm`). Клавиши берутся только на показанном растре:
    // в тексте и в hex `+`/`-` остаются нативными, а цифры — выбором кодировки.
    if (imageShown && event.ctrlKey && !event.altKey && !event.metaKey && event.key === '0') {
      event.preventDefault();
      setZoom(ZOOM_DEFAULT);
      return;
    }
    if (imageShown && plain) {
      const delta = zoomStepOfKey(event.key);
      if (delta !== null) {
        event.preventDefault();
        setZoom((prev) => zoomByStep(prev, delta));
        return;
      }
    }
    // Громкость мультимедиа: «Arrow up/down =change volume in 1% steps. Ctrl/Shift+up/down
    // =change volume in 10% steps» и «M =Mute» (.sandbox/tc-help/listercontents.htm).
    // Стрелки берутся только на показанном плеере: без него они остаются прокруткой тела,
    // а в hex-форме главнее курсор выделения. `Alt` и `Meta` исключены: `Alt+стрелка` листает
    // список файлов и обрабатывается выше.
    const volStep = mediaShown ? volumeStepOfKey(event.key) : null;
    if (volStep !== null && !event.altKey && !event.metaKey) {
      event.preventDefault();
      setVolume((prev) => volumeByStep(prev, volStep, event.ctrlKey || event.shiftKey));
      return;
    }
    if (mediaShown && plain && event.key.toLowerCase() === 'm') {
      event.preventDefault();
      setMuted((prev) => !prev);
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
    // Догрузка — свойство текстового показа: hex-окно ограничено первыми
    // `HEX_MAX_BYTES`, и просить следующие байты, не показывая их, значило бы обещать
    // прокрутку, которой нет. Плашка среза называет это прямо. Растр — тот же случай:
    // картинка собирается из целого тела, а новое окно только сбросило бы зум.
    if (hex || imagePlan !== null || mediaPlan !== null) return;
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
            data-preview-hex-toggle
            aria-label={hex ? 'Вернуть текстовый показ' : 'Показать шестнадцатеричные байты'}
            aria-pressed={hex}
            title={hex ? 'Вернуть текстовый показ (Ctrl+H)' : 'Hex-форма тела (Ctrl+H)'}
            onClick={onHex}
            className="ml-auto shrink-0 rounded-md border border-white/12 px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-white/6 hover:text-slate-200"
          >
            {hex ? 'Текст' : 'HEX'}
          </button>
          <button
            type="button"
            data-preview-html-toggle
            aria-label={htmlToggleLabel(html)}
            aria-pressed={html}
            title={htmlToggleHint(html)}
            onClick={onHtml}
            className="shrink-0 rounded-md border border-white/12 px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-white/6 hover:text-slate-200"
          >
            {html ? 'Текст' : 'HTML'}
          </button>
          <button
            type="button"
            aria-label="Прежний файл"
            title="Прежний файл списка (p, Alt+←)"
            onClick={onPrev}
            disabled={total < 2}
            className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200 disabled:opacity-35"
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
          {decoded && !hex && (
            <span data-preview-encoding>{`кодировка: ${encodingLabel(decoded)}`}</span>
          )}
          {/* Плашки HTML-режима: что снято и что разметка сказала о кодировке. Вторая может
              предлагать переключение — страница из `<meta>` есть в списке окна, но тело
              декодировано иначе. */}
          {htmlPlan !== null && (
            <span data-preview-html>{htmlPlanNotice(htmlPlan)}</span>
          )}
          {htmlPlan !== null && decoded && htmlCharsetNotice(htmlPlan.charset, decoded.encoding) && (
            <span data-preview-html-charset>
              {htmlCharsetNotice(htmlPlan.charset, decoded.encoding)}
              {htmlCharsetSwitch && htmlCharsetTarget !== null && (
                <button
                  type="button"
                  data-preview-html-charset-apply
                  aria-label={`Показать тело в кодировке из разметки: ${htmlCharsetTarget}`}
                  title="Пересчитать текст в кодировке из meta"
                  onClick={() => onMode(htmlCharsetTarget)}
                  className="ml-1 rounded-md border border-white/12 px-1 py-0.5 text-[11px] text-slate-300 hover:bg-white/6"
                >
                  показать в ней
                </button>
              )}
            </span>
          )}
          {decoded && hex && (
            <span data-preview-format>
              формат: hex — смещение и пары байт, текстовая колонка показана знаками ASCII
            </span>
          )}
          {/* Донор держит коэффициент зума в правой части строки меню; заодно плашка
              называет формат и размер картинки, потому что «это PNG 1024×768» иначе
              пользователь узнаёт только на глаз. */}
          {imageShown && image !== null && (
            <span data-preview-zoom>
              {`${rasterLabel(image.kind)} · `
                + `${imageNatural ? `${imageNatural.width}×${imageNatural.height}` : 'размер неизвестен'}`
                + ` · ${formatZoomLabel(zoom)}`}
            </span>
          )}
          {/* Донор держит в шапке имя исполнителя и обложку — это разбор тегов, свой шаг.
              Здесь шкала: формат, громкость и выключенный звук, потому что иначе
              «тишина» неотличима от «не играет». */}
          {mediaShown && media !== null && (
            <span data-preview-media>
              {`${mediaLabel(media.kind)} · ${formatVolumeLabel(volume, muted)}`}
            </span>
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
          {hex && (
            <>
              <span data-preview-hex-width className="flex shrink-0 items-center gap-1">
                <span>байт в строке</span>
                {HEX_WIDTHS.map((width) => (
                  <button
                    key={width}
                    type="button"
                    data-hex-width={width}
                    aria-label={`Ширина hex-строки: ${hexWidthLabel(width)}`}
                    aria-pressed={width === hexWidth}
                    title={`Строка из ${hexWidthLabel(width)}`}
                    onClick={() => onHexWidth(width)}
                    className={width === hexWidth
                      ? 'shrink-0 rounded-md border border-sky-400/60 px-1.5 py-0.5 text-[11px] text-slate-100'
                      : 'shrink-0 rounded-md border border-white/12 px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-white/6'}
                  >
                    {width}
                  </button>
                ))}
              </span>
              <button
                type="button"
                data-preview-copy-text
                aria-label="Скопировать выделение как текст"
                title="Скопировать выделение как текст (Ctrl+C)"
                onClick={() => void copyHexSelection('text')}
                className="shrink-0 rounded-md border border-white/12 px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-white/6"
              >
                как текст
              </button>
              <button
                type="button"
                data-preview-copy-hex
                aria-label="Скопировать выделение как шестнадцатеричные символы"
                title="Скопировать выделение как hex (Ctrl+Shift+C)"
                onClick={() => void copyHexSelection('hex')}
                className="shrink-0 rounded-md border border-white/12 px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-white/6"
              >
                как hex
              </button>
              {hexCopy && (
                <span
                  data-preview-hex-copy={hexCopy.kind}
                  className={hexCopy.kind === 'ok' ? 'shrink-0 text-emerald-300' : 'shrink-0 text-amber-300'}
                >
                  {hexCopy.text}
                </span>
              )}
            </>
          )}
          {decoded && !hex && decoded.text.includes(REPLACEMENT_CHAR) && (
            <span data-preview-replacement>
              байты вне выбранной страницы показаны заменителем — попробуйте другую кодировку
            </span>
          )}
          {truncation && <span data-preview-truncated>{truncation}</span>}
          {decoded?.tailCut && !hex && <span data-preview-tailcut>обрезок символа в конце снят</span>}
        </div>

        <div
          ref={bodyRef}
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
          {/* Растр: картинка, отказ по потолку чтения или сорванный декод. Плашки
              взаимоисключающие — показываем ровно одну, иначе «картинка + объяснение,
              почему её нет» запутывает. */}
          {view.status === 'ready' && imageShown && image !== null && (
            <div data-preview-image className="flex justify-center">
              <img
                src={image.url}
                alt={`Изображение ${entry.name}`}
                style={imageNatural ? zoomedSize(imageNatural, zoom) : { maxWidth: '100%' }}
                className="select-none rounded-md bg-white/5"
                onLoad={(event) => {
                  const node = event.currentTarget;
                  setImageNatural({ width: node.naturalWidth, height: node.naturalHeight });
                }}
                onError={() => setImageError('Декодер браузера не смог разобрать эти байты.')}
              />
            </div>
          )}
          {view.status === 'ready' && image !== null && imageError !== null && (
            <p className="text-amber-300" data-preview-image-error>
              {`${imageError} Подпись ${rasterLabel(image.kind)}, прочитано ${formatBytes(view.bytes.length)}.`}
            </p>
          )}
          {view.status === 'ready' && imagePlan !== null && !imagePlan.show && (
            <p className="text-amber-300" data-preview-image-refusal>
              {imagePlan.notice}
            </p>
          )}
          {/* Мультимедиа: тот же приём, что с картинкой — тело уходит движку объектом,
              а отказ называется числами. Элемент берётся из подписи тела, а не из расширения:
              файл `song.mp3` с видео-контейнером внутри получит видеоплеер. */}
          {view.status === 'ready' && mediaShown && media !== null && (
            <div data-preview-media-player>
              {media.element === 'audio' ? (
                <audio
                  ref={audioRef}
                  src={media.url}
                  controls
                  muted={muted}
                  data-preview-media-audio
                  aria-label={`Проигрыватель ${entry.name}`}
                  onEnded={onMediaEnded}
                  onError={() => setMediaError('Кодек движка не смог разобрать эти байты.')}
                  className="w-full max-w-[420px]"
                />
              ) : (
                <video
                  ref={videoRef}
                  src={media.url}
                  controls
                  muted={muted}
                  data-preview-media-video
                  aria-label={`Проигрыватель ${entry.name}`}
                  onEnded={onMediaEnded}
                  onError={() => setMediaError('Кодек движка не смог разобрать эти байты.')}
                  className="max-h-[52vh] w-full rounded-md bg-black/40"
                />
              )}
            </div>
          )}
          {view.status === 'ready' && media !== null && mediaError !== null && (
            <p className="text-amber-300" data-preview-media-error>
              {`${mediaError} Подпись ${mediaLabel(media.kind)}, прочитано ${formatBytes(view.bytes.length)}.`}
            </p>
          )}
          {view.status === 'ready' && mediaPlan !== null && !mediaPlan.show && (
            <p className="text-amber-300" data-preview-media-refusal>
              {mediaPlan.notice}
            </p>
          )}
          {/* Показ HTML без тегов (#253 (д) шаг 1): тело — снятый текст слоя, ссылки
              остаются кликабельными и подписаны адресом, а не только словом пользователя. */}
          {view.status === 'ready' && htmlShown && htmlPlan !== null && (
            <>
              <pre
                data-preview-html-body
                className="whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-slate-200"
              >
                {htmlPlan.segments.map((segment, position) => {
                  const link = segment.link;
                  if (link === null) return <span key={position}>{segment.value}</span>;
                  return (
                    <button
                      key={position}
                      type="button"
                      data-preview-html-link
                      data-href={link.href}
                      onClick={() => openHtmlLink(link)}
                      aria-label={`Ссылка (${link.label}): ${link.href}`}
                      title={`${link.label}: ${link.href}`}
                      className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200"
                    >
                      {segment.value}
                    </button>
                  );
                })}
              </pre>
              {htmlNotice !== null && (
                <p className="mt-2 text-amber-300" data-preview-html-notice>
                  {htmlNotice}
                </p>
              )}
            </>
          )}
          {view.status === 'ready' && !hex && decoded?.binary && imagePlan === null && mediaPlan === null && (
            <p className="text-amber-300" data-preview-binary>
              Двоичный файл: текст не показываем, {formatBytes(view.bytes.length)} прочитано.
            </p>
          )}
          {view.status === 'ready' && hex && view.bytes.length > 0 && hexDump && (
            <div
              data-preview-hex
              className="font-mono text-[11px] leading-4 text-slate-200"
              onPointerDown={(event) => {
                // Мышь забирает тело себе: клавиатурное выделение снимается, иначе под
                // новым мышиным осталась бы подсветка старой выборки, и копирование
                // держало бы её главнее.
                // Правая кнопка — исключение: она раскрывает меню, и выделение обязано
                // дожить до его пунктов, иначе меню открылось бы уже без выборки.
                if (event.button !== 0) return;
                setHexSel(null);
              }}
              onContextMenu={openHexMenu}
            >
              {hexDump.capped && (
                <p className="mb-2 text-amber-300" data-preview-hex-notice>
                  {hexDumpNotice(hexDump, view.bytes.length)}
                </p>
              )}
              {hexDump.lines.map((line, row) => {
                const parts = hexRowParts(hexDump, row, hexSel);
                return (
                  <div key={row} data-hex-row={row} className="whitespace-pre">
                    {parts.picked === ''
                      ? line
                      : (
                        <>
                          {parts.before}
                          <span data-hex-sel className="bg-sky-400/30 text-slate-50">{parts.picked}</span>
                          {parts.after}
                        </>
                      )}
                  </div>
                );
              })}
            </div>
          )}
          {view.status === 'ready' && decoded && !decoded.binary && view.bytes.length === 0 && (
            <p className="text-slate-500" data-preview-empty>
              Файл пуст.
            </p>
          )}
          {view.status === 'ready' && !hex && decoded && !decoded.binary && view.bytes.length > 0
            && imagePlan === null && mediaPlan === null && !htmlShown && (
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
          {hex
            ? 'Esc или q — закрыть окно · n и p или Alt+←/→ — соседние файлы списка · F2 — перечитать · Ctrl+H — обратно в текст · '
              + 'кнопки 8/16/24/32 — байт в строке, ширина сохраняется · '
              + 'Ctrl+A — выделить всё тело, Shift+стрелки и Home/End — тянуть выделение · '
              + 'Ctrl+C — копировать выделение текстом, Ctrl+Shift+C — шестнадцатеричными символами · '
              + 'правый клик по телу — меню тех же глаголов. '
            : html
              ? 'Esc или q — закрыть окно · n и p или Alt+←/→ — соседние файлы списка · F2 — перечитать · '
                + '0 и цифры — кодировка · Ctrl+M — вернуть теги · клик по подчёркнутому — открыть связанный файл · '
                + 'прокрутка вниз — догрузить. '
              : 'Esc или q — закрыть окно · n и p или Alt+←/→ — соседние файлы списка · F2 — перечитать · '
                + '0 и цифры — кодировка · Ctrl+H — hex-форма · Ctrl+M — HTML без тегов · прокрутка вниз — догрузить. '}
          {imageShown
            ? '+ и − — зум по донорской лестнице · Ctrl+колесо — тот же зум · Ctrl+0 — вернуть 100 %. '
            : ''}
          {mediaShown
            ? '↑ и ↓ — громкость на 1 %, Ctrl или Shift со стрелкой — на 10 % · M — выключить звук · '
              + 'в конце файла окно переходит к следующему. '
            : ''}
          {endReached && !loadError ? 'Файл прочитан до конца.' : 'Показаны не все байты.'}
        </p>

        {hexMenu !== null && (
          <ContextMenu
            items={hexMenuNodes(hexMenu.state)}
            x={hexMenu.x}
            y={hexMenu.y}
            onAction={(action) => runHexMenu(action as HexMenuVerb)}
            onClose={() => setHexMenu(null)}
          />
        )}
      </div>
    </div>
  );
}
