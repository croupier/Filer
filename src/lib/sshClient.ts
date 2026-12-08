import { remoteHostOf } from './files';

/// Внешний SSH-клиент одной кнопкой (WINSCP 1.7, «Open in PuTTY»). Донор заводит не вызов
/// `putty.exe`, а поле командной строки с подстановками: «Using _PuTTY/Terminal client path_ box
/// you can specify local path to PuTTY or other terminal client application that is used with
/// _Open in PuTTY_ function. You can also use Microsoft Store app aliases here, for example the
/// `wt.exe` for Windows Terminal»
/// (https://winscp.net/eng/docs/ui_pref_integration_app, правка 2024-02-15), и перечисляет
/// подстановки `!!`, `!/`, `!@`, `!U`, `!P`, `!#`, `!K`, `!N`
/// («Current remote path», «Current session hostname», «Current session username», «Current
/// session password», «Current session port number», «Current session private key», «Current
/// session name»). Пункт донор держит в меню `Commands` рядом со встроенной консолью: «Open
/// Terminal» (`Shift+Ctrl+T`) и «Open in PuTTY» (`Ctrl+P`)
/// (https://winscp.net/eng/docs/ui_commander_menu, правка 2026-02-03).
///
/// Панель «Открыть терминал» (TC 3.13, Этап 163) уже умеет заходить по `ssh` на адрес удалённой
/// панели штатным способом площадки. Дельта этого слоя — ровно донорская: пользователь назначает
/// свой клиент (PuTTY, KiTTY, `wt.exe ssh`, bash из WSL — все четыре примера со страницы донора)
/// и получает отдельный пункт с отдельной клавишей, поэтому штатный терминал остаётся терминалом.

/// Подключение, из которого строится запуск. `address` — как адрес записан в панели (`macmini`,
/// `a@macmini`); `host` — без пользователя; `user` — явный пользователь адреса, `null`, если его
/// нет; `dir` — каталог панели без хоста, пустая строка, если панель стоит на голом адресе
/// (`macmini:`), где за каталогом стоит домашняя папка сервера и фронтенд её не знает.
export interface SshTarget {
  address: string;
  host: string;
  user: string | null;
  dir: string;
}

/// Разбор пути панели. Локальный путь, UNC и пустая строка дают `null`: внешний SSH-клиент
/// подключается к адресу, а панели с диском такой адрес не имеет.
export function sshTarget(path: string): SshTarget | null {
  const trimmed = path.trim();
  // Отбор делает `remoteHostOf`: он сам спрашивает `isRemotePath`, и пустое значение у него
  // означает ровно «пути-подключения нет» — локальный диск, UNC, голое двоеточие, пустая строка.
  const address = remoteHostOf(trimmed);
  if (!address) return null;
  const at = address.lastIndexOf('@');
  const user = at > 0 ? address.slice(0, at) : null;
  const host = at >= 0 ? address.slice(at + 1) : address;
  if (!host) return null;
  const cut = trimmed.slice(trimmed.indexOf(':') + 1);
  const raw = cut.replace(/\/+$/, '');
  // Относительная запись после двоеточия — не удалённый каталог: панель такие не открывает, а
  // `cd relative` в чужом каталоге привёл бы клиента не туда.
  // Корень `хост:/` остаётся каталогом `/`: без этого он сливался бы с голым адресом `хост:`,
  // где за каталогом стоит домашняя папка сервера, и отказ для `!/` называл бы не ту причину.
  const dir = cut.startsWith('/') ? raw || '/' : '';
  return { address, host, user, dir };
}

/// Подстановки, которые слой умеет раскрывать. `!H` — целая запись адреса вместе с пользователем:
/// у донора её заменяет пара `!U@!@`, и без отдельного знака шаблон на `!U` без пользователя давал
/// бы `@хост` — адрес, который `ssh` не понимает.
export const SSH_PATTERNS: { sign: string; meaning: string }[] = [
  { sign: '!!', meaning: 'восклицательный знак' },
  { sign: '!H', meaning: 'адрес подключения целиком' },
  { sign: '!@', meaning: 'хост без пользователя' },
  { sign: '!U', meaning: 'пользователь адреса' },
  { sign: '!/', meaning: 'текущий удалённый каталог' },
];

/// Донорские подстановки, которые слой сознательно не раскрывает: отказ обязан называть знак,
/// иначе пользователь решит, что поле игнорируется. Пароль не уходит в аргументы процесса, порт и
/// ключ панель не хранит (адрес — то, что понимает `ssh`), имени сеанса нет до объекта «сайт».
export const SSH_UNSUPPORTED: { sign: string; reason: string }[] = [
  { sign: '!P', reason: 'пароль в аргументы процесса не попадает' },
  { sign: '!#', reason: 'порт подключения панель не хранит' },
  { sign: '!K', reason: 'ключ подключения панель не хранит' },
  { sign: '!N', reason: 'имени сеанса у панели нет' },
];

/// Потолок числа аргументов. Строка поля правится человеком, и случайно вставленный файл целиком
/// не должен уходить в запуск сотней аргументов.
export const SSH_CLIENT_ARG_CEILING = 32;

/// Знаки, которые подставляют данные адреса. Программа не обязана получаться из такого знака:
/// шаблон `!H -t` дал бы запуск исполняемого файла с именем хоста, а не клиента. `!!` в список
/// не входит — он печатает букву, и путь с двумя восклицательными знаками остаётся путём.
const SSH_DATA_SIGNS = ['!H', '!@', '!U', '!/'];

export interface SshClientPlan {
  /// Программа запуска. Пустая — «штатный клиент площадки»: запуск собирает площадка, как это уже
  /// делает панель «Открыть терминал».
  program: string;
  args: string[];
  /// Причина отказа или `null`. Отказ называется словами, а не молчанием: пункт меню иначе выглядит
  /// неработающим (то же требование, что у отказа `rootDirectory` на Этапе 197).
  refusal: string | null;
}

/// Разбор строки поля на аргументы: пробелы разделяют, двойная кавычка держит фрагмент целым
/// (донорские примеры — `"%ProgramFiles%\PuTTY\putty.exe" -t -m "%TEMP%\putty.txt"`). Открытая
/// кавычка — отказ, а не усечённый запуск: не закрытая кавычка означала бы, что пользователь
/// половину команды не видел.
function tokenize(value: string): { words: string[]; refusal: string | null } {
  const words: string[] = [];
  let current = '';
  let inside = false;
  let touched = false;
  for (const ch of value) {
    if (ch === '"') {
      inside = !inside;
      touched = true;
      continue;
    }
    if (!inside && /\s/.test(ch)) {
      if (touched) words.push(current);
      current = '';
      touched = false;
      continue;
    }
    current += ch;
    touched = true;
  }
  if (inside) return { words: [], refusal: 'шаблон не закрывает кавычку' };
  if (touched) words.push(current);
  return { words, refusal: null };
}

/// Раскрытие одной подстановки. Возвращает `null`, если знак неизвестен или данных для него нет:
/// пустая строка вместо адреса дала бы запуск `ssh ''`, а тихий пропуск знака — клиента без цели.
function expand(word: string, target: SshTarget): { value: string; refusal: string | null } {
  let out = '';
  for (let index = 0; index < word.length; index += 1) {
    const ch = word[index];
    if (ch !== '!') {
      out += ch;
      continue;
    }
    const sign = word.slice(index, index + 2);
    const unsupported = SSH_UNSUPPORTED.find((item) => sign === item.sign);
    if (unsupported) {
      return { value: '', refusal: `шаблон использует ${unsupported.sign}: ${unsupported.reason}` };
    }
    if (sign === '!!') {
      out += '!';
      index += 1;
      continue;
    }
    if (sign === '!H') {
      out += target.address;
      index += 1;
      continue;
    }
    if (sign === '!@') {
      out += target.host;
      index += 1;
      continue;
    }
    if (sign === '!U') {
      if (target.user === null) return { value: '', refusal: 'в адресе нет пользователя' };
      out += target.user;
      index += 1;
      continue;
    }
    if (sign === '!/') {
      if (!target.dir) return { value: '', refusal: 'панель стоит на голом адресе подключения' };
      out += target.dir;
      index += 1;
      continue;
    }
    // Одиночный `!` перед концом строки и перед любым другим знаком — опечатка в поле, а не текст:
    // `putty.exe -t !` уехал бы в запуск с хвостовым `!`.
    if (sign.length < 2) return { value: '', refusal: 'шаблон обрывается на знаке !' };
    return { value: '', refusal: `подстановки ${sign} окно не раскрывает` };
  }
  return { value: out, refusal: null };
}

/// План запуска внешнего клиента по строке настройки и пути активной панели.
///
/// Пустая строка поля — штатный клиент площадки (`program` пустой, аргументов нет): запуск
/// собирается на стороне площадки и совпадает с тем, что делает «Открыть терминал» на удалённой
/// панели. Непустая строка обязана называть адрес — донор в этом месте добавляет `-load <site>`
/// («If pattern `!@` is not used, parameter `-load <site>` is automatically added to the
/// command»), но сохранённого профиля PuTTY под именем сеанса у Filer нет, поэтому вместо тихого
/// `-load` выходит отказ.
export function sshClientPlan(template: string, path: string): SshClientPlan {
  const target = sshTarget(path);
  if (target === null) {
    return { program: '', args: [], refusal: 'активная панель не показывает удалённый каталог' };
  }
  const trimmed = template.trim();
  if (!trimmed) return { program: '', args: [], refusal: null };
  const { words, refusal } = tokenize(trimmed);
  if (refusal) return { program: '', args: [], refusal };
  const argv: string[] = [];
  let sawHost = false;
  let programFromPattern = false;
  for (const word of words) {
    const expanded = expand(word, target);
    if (expanded.refusal) return { program: '', args: [], refusal: expanded.refusal };
    if (word.includes('!@') || word.includes('!H')) sawHost = true;
    if (!expanded.value) continue;
    if (argv.length === 0 && SSH_DATA_SIGNS.some((sign) => word.includes(sign))) programFromPattern = true;
    argv.push(expanded.value);
  }
  if (!argv.length) return { program: '', args: [], refusal: 'шаблон не назвал программу' };
  if (argv.length > SSH_CLIENT_ARG_CEILING) {
    return {
      program: '',
      args: [],
      refusal: `шаблон длиннее ${SSH_CLIENT_ARG_CEILING} аргументов (в нём ${argv.length})`,
    };
  }
  if (programFromPattern) {
    return { program: '', args: [], refusal: 'шаблон начинает не с программы, а с подстановки' };
  }
  if (!sawHost) {
    return { program: '', args: [], refusal: 'в шаблоне нет адреса подключения' };
  }
  return { program: argv[0], args: argv.slice(1), refusal: null };
}

/// Потолок длины строки настройки. Командная строка правится человеком: значение длиннее почти
/// наверняка вставлено случайно, а управляющий символ внутри разрезал бы запуск на два.
export const SSH_CLIENT_LENGTH_LIMIT = 512;

/// Разбор поля хранилища: не-строка, пустое и пробельное значение, слишком длинное и значение с
/// управляющим символом дают пустую строку — то есть «штатный клиент площадки», а не половину
/// команды.
export function cleanSshClient(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.length > SSH_CLIENT_LENGTH_LIMIT) return '';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return '';
  return trimmed;
}

/// Часть сводки настроек: поле пустое — ничего не печатается, заполненное — называет программу,
/// которую пользователь увидит в журнале запуска. Адрес в сводку не попадает: он меняется вместе с
/// панелью, а настройка — нет.
export function sshClientNote(template: string): string {
  const trimmed = template.trim();
  if (!trimmed) return '';
  const program = tokenize(trimmed).words[0];
  if (!program) return '';
  return ` · внешний SSH-клиент: ${program}`;
}
