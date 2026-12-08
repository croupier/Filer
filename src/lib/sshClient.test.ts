import { describe, expect, it } from 'vitest';
import {
  SSH_CLIENT_ARG_CEILING,
  SSH_CLIENT_LENGTH_LIMIT,
  SSH_PATTERNS,
  SSH_UNSUPPORTED,
  cleanSshClient,
  sshClientNote,
  sshClientPlan,
  sshTarget,
} from './sshClient';

describe('адрес подключения читается из пути панели (WINSCP 1.7)', () => {
  it('разбирает хост, пользователя и каталог удалённого пути', () => {
    expect(sshTarget('macmini:/tmp')).toEqual({ address: 'macmini', host: 'macmini', user: null, dir: '/tmp' });
    expect(sshTarget('a@macmini:/tmp/src')).toEqual({ address: 'a@macmini', host: 'macmini', user: 'a', dir: '/tmp/src' });
    expect(sshTarget('  fedorovil@192.168.31.101:/mnt/media  '))
      .toEqual({ address: 'fedorovil@192.168.31.101', host: '192.168.31.101', user: 'fedorovil', dir: '/mnt/media' });
  });

  it('снимает хвостовой разделитель, но оставляет корень каталогом', () => {
    expect(sshTarget('macmini:/tmp/')?.dir).toBe('/tmp');
    expect(sshTarget('macmini:/tmp//')?.dir).toBe('/tmp');
    // Голый адрес `хост:` — домашняя папка сервера, которой фронтенд не знает; `хост:/` — корень.
    // Если оба читаются пустой строкой, подстановка `!/` на корне отказывает по чужой причине.
    expect(sshTarget('macmini:/')?.dir).toBe('/');
    expect(sshTarget('macmini:')?.dir).toBe('');
  });

  it('хостом становится последний отрезок адреса, а не середина', () => {
    // `ssh a@b@macmini` — адрес одной строкой, и подстановка `!@` обязана отдавать именно хост:
    // с первого `@` в `!@` уехал бы `b@macmini`, то есть другой пользователь того же подключения.
    expect(sshTarget('a@b@macmini:/tmp'))
      .toEqual({ address: 'a@b@macmini', host: 'macmini', user: 'a@b', dir: '/tmp' });
  });
  it('не ищет адрес в локальном пути, шаре UNC и пустой строке', () => {
    for (const path of ['/tmp/src', 'C:\\Users\\Demo', 'D:', '\\\\server\\share', 'macmini', ':/tmp', '@:/tmp', 'a@:/tmp', '', '   ']) {
      expect(sshTarget(path), path).toBeNull();
    }
  });
});

describe('план запуска строится по шаблону поля (WINSCP 1.7)', () => {
  it('пустая строка поля означает штатный клиент площадки без аргументов', () => {
    expect(sshClientPlan('', 'macmini:/tmp')).toEqual({ program: '', args: [], refusal: null });
    expect(sshClientPlan('   ', 'a@macmini:/tmp')).toEqual({ program: '', args: [], refusal: null });
  });

  it('локальная панель даёт отказ, называющий причину', () => {
    // Пункт меню на локальной стороне не обязан молчать: отказ тот же слой, что и у `rootDirectory`.
    expect(sshClientPlan('ssh !H', '/tmp/src'))
      .toEqual({ program: '', args: [], refusal: 'активная панель не показывает удалённый каталог' });
    expect(sshClientPlan('ssh !H', '').refusal).toBe('активная панель не показывает удалённый каталог');
    expect(sshClientPlan('', 'C:\\Users\\Demo').refusal).toBe('активная панель не показывает удалённый каталог');
  });

  it('раскрывает адрес, пользователя и каталог в аргументах', () => {
    expect(sshClientPlan('ssh !U@!@ !/', 'a@macmini:/tmp/src'))
      .toEqual({ program: 'ssh', args: ['a@macmini', '/tmp/src'], refusal: null });
    expect(sshClientPlan('putty.exe -load !H', 'macmini:/tmp'))
      .toEqual({ program: 'putty.exe', args: ['-load', 'macmini'], refusal: null });
    // Подстановка внутри слова: адрес становится частью значения, а не отдельным аргументом.
    expect(sshClientPlan('ssh -o ProxyJump=!H !@', 'a@macmini:/tmp'))
      .toEqual({ program: 'ssh', args: ['-o', 'ProxyJump=a@macmini', 'macmini'], refusal: null });
  });

  it('Кавычка держит группу целым аргументом, в том числе с подстановками внутри', () => {
    expect(sshClientPlan('"C:\\Program Files\\PuTTY\\putty.exe" -t !@', 'macmini:/tmp'))
      .toEqual({ program: 'C:\\Program Files\\PuTTY\\putty.exe', args: ['-t', 'macmini'], refusal: null });
    expect(sshClientPlan('bash -lc "ssh !H -t !/"', 'macmini:/tmp'))
      .toEqual({ program: 'bash', args: ['-lc', 'ssh macmini -t /tmp'], refusal: null });
  });

  it('незакрытая кавычка — отказ, а не усечённый запуск', () => {
    expect(sshClientPlan('"putty.exe !H', 'macmini:/tmp'))
      .toEqual({ program: '', args: [], refusal: 'шаблон не закрывает кавычку' });
  });

  it('двойной знак печатает букву, а не подстановку', () => {
    expect(sshClientPlan('echo !! !H', 'macmini:/tmp'))
      .toEqual({ program: 'echo', args: ['!', 'macmini'], refusal: null });
  });

  it('шаблон без адреса отклоняется вместо донорского -load', () => {
    // Донор дописывает `-load <site>` сам; сохранённого профиля PuTTY под именем сеанса у панели нет,
    // поэтому вместо тихого запуска не туда выходит отказ.
    expect(sshClientPlan('putty.exe -t', 'macmini:/tmp'))
      .toEqual({ program: '', args: [], refusal: 'в шаблоне нет адреса подключения' });
  });

  it('программой не становится подстановка адреса', () => {
    // `!H -t` иначе запускает исполняемый файл с именем хоста.
    expect(sshClientPlan('!H -t', 'macmini:/tmp').refusal)
      .toBe('шаблон начинает не с программы, а с подстановки');
    expect(sshClientPlan('!U@!@ !/', 'a@macmini:/tmp').refusal)
      .toBe('шаблон начинает не с программы, а с подстановки');
    // Буква `!` в пути программы — не подстановка: путь остаётся путём.
    expect(sshClientPlan('C:\\a!!b\\putty.exe !H', 'macmini:/tmp'))
      .toEqual({ program: 'C:\\a!b\\putty.exe', args: ['macmini'], refusal: null });
  });

  it('каждая нераскрытая подстановка называется знаком и причиной', () => {
    expect(SSH_UNSUPPORTED.map((item) => item.sign)).toEqual(['!P', '!#', '!K', '!N']);
    for (const item of SSH_UNSUPPORTED) {
      expect(sshClientPlan(`putty.exe ${item.sign} !H`, 'macmini:/tmp'))
        .toEqual({ program: '', args: [], refusal: `шаблон использует ${item.sign}: ${item.reason}` });
    }
  });

  it('неизвестный знак и знак в конце строки дают отказ, а не букву в аргументах', () => {
    expect(sshClientPlan('putty.exe !Z !H', 'macmini:/tmp').refusal).toBe('подстановки !Z окно не раскрывает');
    expect(sshClientPlan('putty.exe !H !', 'macmini:/tmp').refusal).toBe('шаблон обрывается на знаке !');
  });

  it('требует пользователя в адресе для !U и каталога для !/', () => {
    expect(sshClientPlan('ssh !U@!@', 'macmini:/tmp').refusal).toBe('в адресе нет пользователя');
    expect(sshClientPlan('ssh !/ !H', 'macmini:').refusal).toBe('панель стоит на голом адресе подключения');
    // Корень панели — каталог `/`, а не «голый адрес»: подстановка обязана его отдать.
    expect(sshClientPlan('ssh !/ !H', 'macmini:/'))
      .toEqual({ program: 'ssh', args: ['/', 'macmini'], refusal: null });
  });

  it('пустой токен программой не считается', () => {
    expect(sshClientPlan('""', 'macmini:/tmp'))
      .toEqual({ program: '', args: [], refusal: 'шаблон не назвал программу' });
  });

  it('шаблон длиннее потолка аргументов отклоняется весь, без половинного запуска', () => {
    expect(SSH_CLIENT_ARG_CEILING).toBe(32);
    const filler = (count: number) => Array.from({ length: count }, (_, index) => `-O${index}`).join(' ');
    const over = `ssh !H ${filler(SSH_CLIENT_ARG_CEILING - 1)}`;
    expect(sshClientPlan(over, 'macmini:/tmp')).toEqual({
      program: '',
      args: [],
      refusal: `шаблон длиннее ${SSH_CLIENT_ARG_CEILING} аргументов (в нём ${SSH_CLIENT_ARG_CEILING + 1})`,
    });
    // Ровно на потолке шаблон проходит: отказ называет число, а не «слишком длинно».
    expect(sshClientPlan(`ssh !H ${filler(SSH_CLIENT_ARG_CEILING - 2)}`, 'macmini:/tmp').refusal).toBeNull();
  });

  it('справка поля перечисляет только те знаки, которые план раскрывает', () => {
    expect(SSH_PATTERNS.map((item) => item.sign)).toEqual(['!!', '!H', '!@', '!U', '!/']);
    const path = 'a@macmini:/tmp/src';
    for (const item of SSH_PATTERNS) {
      const plan = sshClientPlan(`putty.exe ${item.sign} !H`, path);
      expect(plan.refusal, item.sign).toBeNull();
      expect(plan.args.join(' '), item.sign).not.toContain(item.sign);
      expect(SSH_UNSUPPORTED.some((bad) => bad.sign === item.sign), item.sign).toBe(false);
    }
  });
});

describe('значение поля внешнего клиента (WINSCP 1.7)', () => {
  it('из хранилища берётся только строка без управляющих знаков', () => {
    expect(cleanSshClient('  putty.exe -t !H  ')).toBe('putty.exe -t !H');
    for (const bad of [42, null, undefined, true, {}, ['putty.exe']]) {
      expect(cleanSshClient(bad)).toBe('');
    }
    // Перевод строки и знак табуляции разрезали бы запуск на два процесса.
    expect(cleanSshClient('putty.exe\n-x')).toBe('');
    expect(cleanSshClient('putty.exe\t-x')).toBe('');
    expect(cleanSshClient('putty.exe\u0000-x')).toBe('');
    expect(cleanSshClient('   ')).toBe('');
  });

  it('значение длиннее потолка снимается до штатного клиента площадки', () => {
    expect(SSH_CLIENT_LENGTH_LIMIT).toBe(512);
    expect(cleanSshClient('x'.repeat(SSH_CLIENT_LENGTH_LIMIT))).toBe('x'.repeat(SSH_CLIENT_LENGTH_LIMIT));
    expect(cleanSshClient('x'.repeat(SSH_CLIENT_LENGTH_LIMIT + 1))).toBe('');
  });

  it('сводка называет программу и молчит на пустом поле', () => {
    expect(sshClientNote('')).toBe('');
    expect(sshClientNote('   ')).toBe('');
    expect(sshClientNote('""')).toBe('');
    expect(sshClientNote('putty.exe -load !H')).toBe(' · внешний SSH-клиент: putty.exe');
    expect(sshClientNote('"C:\\Program Files\\PuTTY\\putty.exe" -t !@'))
      .toBe(' · внешний SSH-клиент: C:\\Program Files\\PuTTY\\putty.exe');
    // Адрес в сводку не попадает: он меняется вместе с панелью, а настройка — нет.
    expect(sshClientNote('ssh a@macmini:/tmp !H')).not.toContain('a@macmini');
  });
});
