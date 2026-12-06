import type { PreviewEncoding } from './preview';

/// Снятие HTML-разметки для внутреннего просмотрщика (TC 3.1, #253 (д) шаг 1).
///
/// Донорский режим называется «HTML-Text (strip tags)»: «Try to interpret the file as a HTML
/// file: remove all tags, and show links. Relative links will open lister with the linked
/// file, while absolute links (with http:// in the link) will open the link in the default
/// browser. … Also supports UTF-8- and UTF-16-encoded HTML, if the file contains the
/// appropriate META HTTP-EQUIV header» (`.sandbox/tc-help/lister_menuoptions.htm`). Режим
/// текстовый, и здесь он остаётся текстовым: тело режет этот слой, а не браузер. Показ через
/// `iframe` или `innerHTML` отдал бы страницу код приложения — у окна нет отдельного
/// песочного контекста, а у донора скрипты не исполняются вовсе.
///
/// Из донорского набора сделаны две части: относительные ссылки ведут себя как у донора
/// (открываются в том же окне), а сайт и почта уходят системе — `http`/`https` браузеру по
/// умолчанию, `mailto` почтовой программе. Прочие схемы (в том числе `ftp`) остаются
/// названным отказом: окно умеет передать адрес, назначенный двум разрешённым схемам, и не
/// угадывает программу для остальных. Мультимедиа — следующий шаг.

/// Куда ведёт ссылка: от неё зависит и действие, и подпись в подсказке.
export type HtmlLinkKind = 'file' | 'external' | 'anchor' | 'mail' | 'other';

export type HtmlLink = {
  /// Как записано в разметке, без изменений: пользователь обязан видеть именно адрес.
  href: string;
  kind: HtmlLinkKind;
  label: string;
  /// Видимый текст ссылки; пустая `<a href>` показывается адресом.
  text: string;
  /// Разрешённый путь для `kind === 'file'`, иначе `null`.
  path: string | null;
};

export type HtmlSegment = {
  value: string;
  link: HtmlLink | null;
};

export type HtmlPlan = {
  /// Есть ли в теле разметка: без неё режим показывает обычный текст и говорит об этом.
  markup: boolean;
  segments: HtmlSegment[];
  /// Тот же текст одной строкой — нужен для подсчёта и для отладочной печати.
  text: string;
  links: HtmlLink[];
  /// Кодировка из `<meta>`: `null`, если её не указано.
  charset: string | null;
  tags: number;
  /// Разметка обрывается на конце тела: показанное чтение не цело, и последний тег мог
  /// съесть текст. Плашка обязана это назвать, иначе пропажа выглядела бы дефектом слоя.
  cut: boolean;
};

/// Подписи kinds — в один голос с отказом `htmlLinkNotice`, чтобы плашка и подсказка
/// ссылки не описывали её по-разному.
export const HTML_LINK_LABEL: Record<HtmlLinkKind, string> = {
  file: 'файл',
  external: 'сайт',
  anchor: 'якорь',
  mail: 'почта',
  other: 'иное',
};

/// Теги, после которых донорский текстовый показ переходит на новую строку. `td` и `th`
/// в список не входят: таблица в текстовом режиме остаётся строкой, а не вертикальным
/// столбцом слов.
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'br', 'dd', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tbody',
  'tfoot', 'thead', 'tr', 'ul',
]);

/// Пустые теги: у них нет закрывающей пары, и ждать её — значит съесть весь текст дальше.
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param',
  'source', 'track', 'wbr',
]);

/// Содержимое этих тегов в текстовом показ не попадает: «remove all tags» у донора значит
/// снять и скрипт, и таблицу стилей, и `<title>`, который иначе повторился бы заголовком.
const SKIP_TAGS = new Set([
  'applet', 'head', 'iframe', 'noscript', 'object', 'script', 'style', 'svg', 'template',
  'textarea', 'title',
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', laquo: '«', raquo: '»',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', times: '×', divide: '÷',
  middot: '·', bull: '•', euro: '€', pound: '£', yen: '¥', curren: '¤', sect: '§',
  para: '¶', dagger: '†', larr: '←', rarr: '→', uarr: '↑', darr: '↓',
  ne: '≠', le: '≤', ge: '≥', infin: '∞', micro: 'µ', alpha: 'α', beta: 'β',
};

/// Ссылка → вид перехода. Схема читается до двоеточия: `javascript:` и `data:` попадают в
/// `other`, потому что окно не должно ни открывать их, ни показывать их текстом как файл.
/// `ftp:` и `ftps:` — там же: донор обещает браузер для ссылок с `http://`
/// (`.sandbox/tc-help/lister_menuoptions.htm`), а программу для `ftp:` окно не называет, и
/// просить у системы «что-нибудь назначенное» значило бы открыть объект, которого
/// пользователь не выбирал.
export function classifyHtmlHref(href: string): HtmlLinkKind {
  const value = href.trim();
  if (!value) return 'other';
  if (value.startsWith('#')) return 'anchor';
  // Диск Windows («C:\docs\a.html») читается как схема только потому, что в нём двоеточие:
  // проверка стоит до схемы, иначе локальный путь попал бы в некликабельные.
  if (/^[A-Za-z]:[\\/]/.test(value)) return 'file';
  const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:/.exec(value)?.[0].toLowerCase().slice(0, -1);
  if (scheme) {
    if (scheme === 'mailto') return 'mail';
    if (scheme === 'http' || scheme === 'https') return 'external';
    return 'other';
  }
  // «/docs/a.html» отсчитывается от корня сайта, а не от диска: у окна нет базы сайта,
  // и угадывать её значит открыть чужой файл.
  if (value.startsWith('/') || value.startsWith('\\')) return 'other';
  return 'file';
}

function parentOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut < 0 ? '' : path.slice(0, cut);
}

/// Сборка пути по разделителю файла-источника. `.` и `..` сворачиваются на месте: у окна
/// нет права ходить выше корня, поэтому лишнее `..` просто снимает сегмент. Разделитель
/// берётся из самого пути, если в нём есть диск: `C:\x` не должен превратиться в `C:/x`.
function normalizeLocal(path: string, sep: string): string {
  const own = /^[A-Za-z]:([\\/])/.exec(path)?.[1] ?? sep;
  const drive = /^([A-Za-z]:)/.exec(path)?.[1] ?? '';
  const rest = path.slice(drive.length);
  const slashes = /^[\\/]+/.exec(rest)?.[0] ?? '';
  const root = `${drive}${slashes ? (slashes.length > 1 && !drive ? own + own : own) : ''}`;
  const out: string[] = [];
  for (const part of rest.slice(slashes.length).split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return `${root}${out.join(own)}`;
}

/// Хост-префикс удалённого адреса (`macmini:/tmp`) — не диск и не локальный путь.
function looksRemote(path: string): boolean {
  const cut = path.search(/[\\/]/);
  const head = cut < 0 ? path : path.slice(0, cut);
  return head.includes(':') && !/^[A-Za-z]:$/.test(head);
}

/// Относительная ссылка против пути показанного файла. `null` — значит разрешить нечего:
/// пустой адрес, якорь, путь от корня сайта или удалённый объект, где база — на хосте.
export function resolveHtmlHref(href: string, fromPath: string): string | null {
  const value = href.trim();
  if (!value || classifyHtmlHref(value) !== 'file') return null;
  const clean = normalizeTarget(value);
  if (!clean) return null;
  // Удалённый показ (строка плана WINSCP) имел бы базу на хосте: локальный путь из
  // такой ссылки ведёт не туда, где лежит файл.
  if (looksRemote(fromPath)) return null;
  const sep = fromPath.includes('\\') ? '\\' : '/';
  if (/^[A-Za-z]:[\\/]/.test(clean)) return normalizeLocal(clean, sep);
  const dir = parentOf(fromPath);
  const joined = !dir ? clean : /[\\/]$/.test(dir) ? `${dir}${clean}` : `${dir}${sep}${clean}`;
  return normalizeLocal(joined, sep);
}

/// Из адреса сняты `#якорь` и `?запрос`: на диске их нет, а у донора ссылочный файл
/// открывается именно по имени.
function normalizeTarget(href: string): string {
  return href.split('#')[0].split('?')[0].trim();
}

/// Кодировка из разметки: донор проверяет её по `<meta http-equiv=…>` и поддерживает UTF-8
/// и UTF-16, когда заголовок есть. Здесь читается любое `charset` в `<meta>` — первый
/// непустой выигрывает, как у браузера.
export function htmlMetaCharset(text: string): string | null {
  for (const hit of text.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = hit[0];
    const charset = /\bcharset\s*=\s*["']?([^"'\s;>]+)/i.exec(tag)?.[1]?.trim().toLowerCase();
    if (charset) return charset;
  }
  return null;
}

/// Подсказка из разметки → страница, которая есть в списке окна. Названия кодовых страниц
/// в файлах пишутся разно (`cp1251`, `ansi1251`, `windows-1251`), поэтому сверяется форма
/// без пунктуации. `null` — страницы нет в списке, и окно обязано это сказать, а не молча
/// показать кракозябры.
export function htmlCharsetToPreview(charset: string): PreviewEncoding | null {
  const id = charset.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (id === 'utf8' || id === 'usascii' || id === 'ascii') return 'utf-8';
  if (id === 'utf16' || id === 'utf16le' || id === 'unicode') return 'utf-16le';
  if (id === 'utf16be') return 'utf-16be';
  if (id === 'koi8r' || id === 'cskoi8r') return 'koi8-r';
  if (id === 'windows1251' || id === 'cp1251' || id === 'ansi1251') return 'windows-1251';
  if (id === 'ibm866' || id === 'cp866') return 'ibm866';
  return null;
}

/// Плашка о подсказке кодировки. `used` — страница, которой тело декодировано сейчас:
/// совпадение значит «показ верный», расхождение — что текст может быть битым.
export function htmlCharsetNotice(charset: string | null, used: PreviewEncoding): string | null {
  if (!charset) return null;
  const target = htmlCharsetToPreview(charset);
  if (target === null) return `В разметке указана кодировка ${charset} — такой страницы в списке окна нет`;
  if (target === used) return `Кодировка из разметки: ${charset}`;
  return `В разметке указана кодировка ${charset}, тело декодировано иначе`;
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+[a-z0-9]*);/gi, (whole, raw: string) => {
    const token = String(raw);
    if (token.startsWith('#')) {
      const hex = /^#[xX][0-9a-fA-F]+$/.test(token);
      const point = Number.parseInt(hex ? token.slice(2) : token.slice(1), hex ? 16 : 10);
      // Вне плоскостей Unicode и в суррогатной зоне числа нет символа: окно показывает
      // знак замены, а не молча роняет строку.
      if (!Number.isFinite(point) || point <= 0 || point > 0x10fffd || (point >= 0xd800 && point <= 0xdfff)) {
        return REPLACEMENT;
      }
      return String.fromCodePoint(point);
    }
    return NAMED_ENTITIES[token.toLowerCase()] ?? whole;
  });
}

const REPLACEMENT = String.fromCodePoint(0xfffd);

function collapseWhitespace(text: string): string {
  return text
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

/// Атрибут тега без кавычек, с кавычками и в верхнем регистре: `HREF=x`, `href="a b.htm"`.
function readAttr(attrs: string, name: string): string | null {
  const hit = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  if (!hit) return null;
  return hit[1] ?? hit[2] ?? hit[3] ?? '';
}

type OpenTag = { name: string; closing: boolean; selfClosing: boolean; attrs: string; end: number };

/// Разбор одного тега с посимвольным поиском конца: `>` внутри кавычек атрибутом не
/// считается, иначе адрес вида `href="a>b.html"` разрезал бы тело.
function readTag(text: string, start: number): OpenTag | null {
  let i = start + 1;
  const closing = text[i] === '/';
  if (closing) i += 1;
  const nameStart = i;
  while (i < text.length && /[^\s/>]/.test(text[i])) i += 1;
  const name = text.slice(nameStart, i).toLowerCase();
  if (!name) return null;
  const attrsStart = i;
  let quote = '';
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '>') {
      return { name, closing, selfClosing: text[i - 1] === '/', attrs: text.slice(attrsStart, i), end: i + 1 };
    }
  }
  return null;
}

/// Главный вход слоя: текст файла → план показа. `fromPath` нужен только для разрешения
/// относительных ссылок.
export function planHtmlPreview(text: string, fromPath: string): HtmlPlan {
  const links: HtmlLink[] = [];
  const segments: HtmlSegment[] = [];
  let buffer = '';
  let current: HtmlLink | null = null;
  let skip: string | null = null;
  let tags = 0;
  let cut = false;

  const flush = () => {
    let value = collapseWhitespace(decodeEntities(buffer));
    buffer = '';
    // Перенос строки от `<p>` в самом начале документа — не абзац, а пустая строка на
    // экране: предыдущего текста нет, поэтому первый перевод снимается.
    if (!segments.length) value = value.replace(/^\n+/, '');
    if (!value.trim()) return;
    const last = segments[segments.length - 1];
    if (last && last.link === current) last.value += value;
    else segments.push({ value, link: current });
  };

  const write = (chunk: string) => {
    if (skip) return;
    buffer += chunk;
  };

  /// Блочный тег кончает текущий запуск текста и оставляет перевод строки: пробелы вокруг
  /// переноса снимает `collapseWhitespace`, иначе после каждого `</p>` была бы пустая строка.
  const blockBreak = () => {
    flush();
    buffer += '\n';
  };

  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) {
      write(text.slice(i));
      break;
    }
    write(text.slice(i, lt));
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end < 0) {
        cut = true;
        tags += 1;
        break;
      }
      tags += 1;
      i = end + 3;
      continue;
    }
    if (text.startsWith('<!', lt) || text.startsWith('<?', lt)) {
      const end = text.indexOf('>', lt);
      if (end < 0) {
        cut = true;
        tags += 1;
        break;
      }
      tags += 1;
      i = end + 1;
      continue;
    }
    const tag = readTag(text, lt);
    if (!tag) {
      // Одиночный «<» в тексте (`a < b`) — символ, а не тег.
      write('<');
      i = lt + 1;
      continue;
    }
    tags += 1;
    i = tag.end;
    if (skip) {
      if (tag.closing && tag.name === skip) skip = null;
      continue;
    }
    if (SKIP_TAGS.has(tag.name)) {
      if (!tag.closing && !tag.selfClosing && !VOID_TAGS.has(tag.name)) skip = tag.name;
      if (BLOCK_TAGS.has(tag.name)) blockBreak();
      continue;
    }
    if (tag.name === 'a') {
      if (tag.closing) {
        flush();
        current = null;
        continue;
      }
      const href = readAttr(tag.attrs, 'href');
      if (href === null || current) {
        // Вложенная ссылка и `<a>` без адреса остаётся текстом: две вложенные кликабельные
        // области окно показать не может.
        continue;
      }
      flush();
      const kind = classifyHtmlHref(href);
      current = { href, kind, label: HTML_LINK_LABEL[kind], text: '', path: resolveHtmlHref(href, fromPath) };
      links.push(current);
      continue;
    }
    if (tag.name === 'br') {
      write('\n');
      continue;
    }
    if (BLOCK_TAGS.has(tag.name)) blockBreak();
    if (tag.name === 'td' || tag.name === 'th') write(' ');
  }
  // Незакрытый `<script>` или `<style>` съедает остаток тела: показать его как целое
  // нельзя, и плашка обязана назвать это обрезком чтения, а не молчать.
  if (skip) cut = true;
  flush();

  const merged: HtmlSegment[] = [];
  for (const segment of segments) {
    const value = segment.link === null ? segment.value.replace(/^ +| +$/g, ' ') : segment.value.trim();
    if (!value.trim()) continue;
    if (segment.link) segment.link.text = value.trim();
    const last = merged[merged.length - 1];
    if (last && last.link === segment.link) last.value += value;
    else merged.push({ value, link: segment.link });
  }
  for (const link of links) {
    // Пустая `<a href="x">` показывает адрес: иначе в теле была бы невидимая ссылка.
    if (!link.text) {
      link.text = link.href;
      merged.push({ value: link.href, link });
    }
  }
  // Хвостовой пробел последнего текстового запуска (после `</td>`) не видит ни один
  // перенос: без снятия он превратился бы в лишнюю пустую строку под телом.
  const tail = merged[merged.length - 1];
  if (tail && tail.link === null) tail.value = tail.value.replace(/\s+$/, '');

  return {
    markup: tags > 0,
    segments: merged,
    text: merged.map((segment) => segment.value).join(''),
    links,
    charset: htmlMetaCharset(text),
    tags,
    cut,
  };
}

/// Что окно делает с кликом по ссылке. Одна таблица держит и решение, и его подпись:
/// разойдутся — кнопка обещала бы переход, а плашка молчала бы об отказе.
///
/// `file` — относительная ссылка, у донора «will open lister with the linked file»; `open`
/// — адрес наружу, который окно передаёт системе (сайт браузеру по умолчанию, почту —
/// почтовой программе); `refuse` — всё, что остаётся назвать словами.
export type HtmlLinkAction =
  | { kind: 'file'; path: string }
  | { kind: 'open'; request: string }
  | { kind: 'refuse'; notice: string };

/// Текст, который показывается, пока оболочка отвечает: без него клик по внешней ссылке
/// выглядел бы зависшим окном, а не запуском программы.
export function htmlLinkRequest(link: HtmlLink): string | null {
  if (link.kind === 'external') return `Открываю сайт: ${link.href}`;
  if (link.kind === 'mail') return `Открываю почту: ${link.href}`;
  return null;
}

/// Что окно говорит о клике, который открыть не может. Формулировка обязана назвать адрес и
/// причину: молчаливый клик — тот же дефект, что и битый текст.
export function htmlLinkNotice(link: HtmlLink): string {
  switch (link.kind) {
    case 'anchor':
      return `Якорь ${link.href} указывает на этот же файл: в текстовом показе переходить некуда.`;
    case 'file':
      return `Ссылка ${link.href} указывает на удалённый объект — локального пути нет.`;
    default: {
      const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:/.exec(link.href.trim())?.[0];
      return scheme
        ? `Схема ${scheme} в ${link.href} — не файл, окно её не открывает.`
        : `Ссылка ${link.href} отсчитывается от корня сайта — окна без базы сайта это не файл.`;
    }
  }
}

/// Разбор клика: файловая ссылка переходит в этом же окне, сайт и почта уходят системе,
/// остальное называется словами.
export function htmlLinkAction(link: HtmlLink): HtmlLinkAction {
  const request = htmlLinkRequest(link);
  if (request !== null) return { kind: 'open', request };
  if (link.kind === 'file' && link.path !== null) return { kind: 'file', path: link.path };
  return { kind: 'refuse', notice: htmlLinkNotice(link) };
}

/// Отказ запуска: адрес называется вместе с причиной, потому что клик без текста выглядит
/// молчанием. Пустая причина тоже случается — мост в демо-режиме и программы, молча
/// возвращающие код, — и она обязана назваться словами, а не пустотой после двоеточия.
export function htmlLinkFailure(link: HtmlLink, error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error ?? '')).trim();
  const reason = text === '' ? 'программа причину не назвала' : text;
  if (link.kind === 'external') return `Сайт ${link.href} не открыт: ${reason}`;
  if (link.kind === 'mail') return `Почтовый адрес ${link.href} не открыт: ${reason}`;
  return `Ссылка ${link.href} не открыта: ${reason}`;
}

/// Подпись кнопки и строка состояния режима.
export function htmlToggleLabel(html: boolean): string {
  return html ? 'Вернуть обычный показ' : 'Показать HTML без тегов';
}

export function htmlToggleHint(html: boolean): string {
  return html ? 'Обычный текстовый показ (Ctrl+M)' : 'HTML без тегов (Ctrl+M)';
}

/// Плашка режима: сколько снято и чего в теле не хватает. Отказ по пустой разметке
/// формулируется здесь же, чтобы окно не решало второй раз.
export function htmlPlanNotice(plan: HtmlPlan): string {
  if (!plan.markup) return 'HTML: разметки в показанном теле нет — текст как есть';
  const parts = [`снято ${plan.tags} ${plural(plan.tags, 'тег', 'тега', 'тегов')}`, `ссылок ${plan.links.length}`];
  if (plan.cut) parts.push('разметка обрывается на конце тела');
  return `HTML: ${parts.join(', ')}`;
}

function plural(value: number, one: string, few: string, many: string): string {
  const tail10 = value % 10;
  const tail100 = value % 100;
  if (tail10 === 1 && tail100 !== 11) return one;
  if (tail10 >= 2 && tail10 <= 4 && (tail100 < 10 || tail100 >= 20)) return few;
  return many;
}
