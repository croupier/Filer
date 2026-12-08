import { describe, expect, it } from 'vitest';
import {
  SESSION_COLOR_CEILING,
  SESSION_PALETTE,
  cleanSessionColors,
  findSessionColor,
  sessionColorOf,
  sessionColorsNote,
  sessionKey,
  sessionTint,
  withSessionColor,
} from './sessionColor';

describe('подпись подключения для цвета вкладки (WINSCP 1.6)', () => {
  it('выводит одну подпись для каталога и для его подкаталога', () => {
    // Донор красит сеанс, а не каталог: «The color will influence file panels, tab...», и переход
    // внутри подключения не должен сбрасывать цвет.
    expect(sessionKey('macmini:/tmp/src')).toBe('macmini:');
    expect(sessionKey('macmini:/tmp')).toBe('macmini:');
    expect(sessionKey('C:\\Users\\Demo\\src')).toBe('C:\\');
    expect(sessionKey('C:\\Users')).toBe('C:\\');
    expect(sessionKey('/tmp/src')).toBe('/');
  });

  it('сводит разные формы одного подключения к одной подписи', () => {
    expect(sessionKey('macmini:')).toBe('macmini:');
    expect(sessionKey('macmini:/')).toBe('macmini:');
    expect(sessionKey('user@macmini:/home/user')).toBe('user@macmini:');
    expect(sessionKey('C:\\')).toBe('C:\\');
    expect(sessionKey('C:/')).toBe('C:\\');
    expect(sessionKey('/')).toBe('/');
  });

  it('нормализует букву диска: строчная и прописная буквы — одно подключение', () => {
    // Windows не различает регистр, и без нормализации панель показала бы цвет, а вторая — нет.
    expect(sessionKey('c:\\tmp')).toBe('C:\\');
    expect(sessionKey('D:/')).toBe('D:\\');
  });

  it('берёт для UNC пару сервер-шара, а не сервер и не каталог', () => {
    expect(sessionKey('\\\\server\\share\\src\\deep')).toBe('\\\\server\\share');
    // Сама шара — тоже подключение: `rootDirectory` туда не ведёт (идти некуда), но панель в ней
    // стоит, и цвет обязана держать.
    expect(sessionKey('\\\\server\\share')).toBe('\\\\server\\share');
    // Голый сервер — пространство имён, а не подключение: панель его не перечисляет.
    expect(sessionKey('\\\\server')).toBeNull();
  });

  it('не выводит подпись из пустого пути, относительной записи и POSIX-имени с двоеточием', () => {
    expect(sessionKey('')).toBeNull();
    expect(sessionKey('   ')).toBeNull();
    expect(sessionKey('tmp/src')).toBeNull();
    expect(sessionKey('файл.txt')).toBeNull();
    // `/tmp/backups:2026` — локальный POSIX-путь с двоеточием в имени каталога: подпись обязана
    // выйти корневой, а не «backups», иначе локальная панель получила бы удалённый цвет.
    expect(sessionKey('/tmp/backups:2026')).toBe('/');
  });
});

describe('палитра и разбор хранилища', () => {
  it('держит палитру с уникальными именами и HEX-значениями', () => {
    // Имена печатаются в пункт меню, в сводку настроек и в доступное имя вкладки: цвет не может
    // быть единственным признаком (живой прогон меню на Windows недоступен, #247).
    expect(SESSION_PALETTE.length).toBeGreaterThanOrEqual(6);
    expect(new Set(SESSION_PALETTE.map((color) => color.id)).size).toBe(SESSION_PALETTE.length);
    expect(new Set(SESSION_PALETTE.map((color) => color.label)).size).toBe(SESSION_PALETTE.length);
    for (const color of SESSION_PALETTE) {
      expect(color.hex).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('находит цвет по идентификатору и отдаёт null для неизвестного', () => {
    expect(findSessionColor('red')?.hex).toBe('#ef4444');
    expect(findSessionColor(null)).toBeNull();
    expect(findSessionColor(undefined)).toBeNull();
    expect(findSessionColor('')).toBeNull();
    expect(findSessionColor('magenta')).toBeNull();
  });

  it('оставляет в хранилище только пары «подпись → цвет из палитры»', () => {
    expect(cleanSessionColors({ 'macmini:': 'red', '/': 'nope', 'C:\\': 'blue' })).toEqual({
      'macmini:': 'red',
      'C:\\': 'blue',
    });
    expect(cleanSessionColors(null)).toEqual({});
    expect(cleanSessionColors('red')).toEqual({});
    expect(cleanSessionColors(['red'])).toEqual({});
    expect(cleanSessionColors({ 'macmini:': 5, '  ': 'red' })).toEqual({});
  });

  it('обрезает хранилище потолком со старой стороны порядка', () => {
    const filled: Record<string, string> = {};
    for (let index = 0; index < SESSION_COLOR_CEILING + 3; index += 1) {
      filled[`host${index}:`] = SESSION_PALETTE[index % SESSION_PALETTE.length].id;
    }
    const clean = cleanSessionColors(filled);
    expect(Object.keys(clean).length).toBe(SESSION_COLOR_CEILING);
    // Снимаются первые записи: последние — те, что пользователь трогал свежее.
    expect(clean['host0:']).toBeUndefined();
    expect(clean[`host${SESSION_COLOR_CEILING + 2}:`]).toBeDefined();
  });
});

describe('смена цвета подключения', () => {
  it('красит подпись и не трогает остальные', () => {
    const first = withSessionColor({ '/': 'blue' }, 'macmini:/tmp', 'red');
    expect(first.refusal).toBeNull();
    expect(first.map).toEqual({ '/': 'blue', 'macmini:': 'red' });
  });

  it('перезапись одной подписи ставит её последней по порядку', () => {
    // Потолок снимает первые записи, поэтому свежая обязана уходить в конец, иначе цвет, который
    // пользователь только что выбрал, выпал бы первым же сбросом. Однобуквенный ключ в фикстуре
    // не годится: `a:/x` читается как диск `A:`, а не как хост (замер гейта 08.12.2026).
    const map = { 'macmini:': 'red', '/': 'blue' };
    const next = withSessionColor(map, 'macmini:/x', 'green');
    expect(Object.keys(next.map)).toEqual(['/', 'macmini:']);
    expect(next.map['macmini:']).toBe('green');
  });

  it('снятие цвета удаляет запись и оставляет остальные', () => {
    const next = withSessionColor({ 'macmini:': 'red', '/': 'blue' }, 'macmini:/tmp', null);
    expect(next.refusal).toBeNull();
    expect(next.map).toEqual({ '/': 'blue' });
  });

  it('перезапись карты выносит и битые записи соседних подписей', () => {
    // Карта могла прийти из хранилища прошлой версии: переносить значение вне палитры нельзя,
    // иначе неизвестный идентификатор доживёт до рендера и даст вкладку без имени цвета.
    const next = withSessionColor({ '/': 'cyan', 'broken:': 'magenta' }, '/tmp', 'red');
    expect(next.map).toEqual({ '/': 'red' });
  });

  it('не меняет карту при отказе и называет причину', () => {
    const map = { '/': 'blue' };
    expect(withSessionColor(map, 'tmp/src', 'red')).toEqual({ map, refusal: 'путь не относится к подключению' });
    expect(withSessionColor(map, '/tmp', 'magenta')).toEqual({ map, refusal: 'цвета нет в палитре' });
    expect(withSessionColor(map, '/tmp', 'blue')).toEqual({ map, refusal: 'цвет уже такой' });
    // Снятие там, где цвета не было, — тоже отказ, а не «молча сохранили пустоту».
    expect(withSessionColor(map, 'macmini:/tmp', null)).toEqual({ map, refusal: 'цвет уже такой' });
  });

  it('снимает самую старую запись на переполнении', () => {
    const full: Record<string, string> = {};
    for (let index = 0; index < SESSION_COLOR_CEILING; index += 1) {
      full[`host${index}:`] = SESSION_PALETTE[index % SESSION_PALETTE.length].id;
    }
    const next = withSessionColor(full, 'fresh:', 'red');
    expect(Object.keys(next.map).length).toBe(SESSION_COLOR_CEILING);
    expect(next.map['host0:']).toBeUndefined();
    expect(next.map['fresh:']).toBe('red');
  });

  it('не отдаёт цвет чужому подключению и молчит без подписи', () => {
    const map = { 'macmini:': 'red' };
    expect(sessionColorOf(map, 'macmini:/etc')?.label).toBe('Красный');
    expect(sessionColorOf(map, 'other:/etc')).toBeNull();
    expect(sessionColorOf(map, 'C:\\Users')).toBeNull();
    expect(sessionColorOf(map, 'tmp')).toBeNull();
  });

  it('путь без подписи не читает запись с ключом «null» из испорченного хранилища', () => {
    // Подпись отсутствует — и `map[null]` в объекте это не «ничего нет», а запись с именем
    // «null»: без стража битое хранилище покрасило бы любую панель без подключения.
    expect(sessionColorOf({ null: 'red' }, 'tmp/файл.txt')).toBeNull();
    expect(withSessionColor({ null: 'red' }, 'tmp/файл.txt', 'blue').refusal)
      .toBe('путь не относится к подключению');
  });
});

describe('сводка настроек про цвет вкладок', () => {
  it('молчит на пустой карте: штатное значение не должно выглядеть изменением', () => {
    expect(sessionColorsNote({})).toBe('');
  });

  it('называет число подписей и имена использованных цветов', () => {
    expect(sessionColorsNote({ 'macmini:': 'red', '/': 'red', 'C:\\': 'blue' }))
      .toBe(' · вкладки: окрашено 3 (цвета: Красный, Синий)');
  });
});

describe('подложка панели (TC «Background» режима просмотра)', () => {
  it('переводит HEX палитры в прозрачный цвет', () => {
    // Значение идёт в `style.backgroundColor`, поэтому форма одна и та же на любой платформе:
    // проверка читает объект `style`, а не атрибут (замер Этапа 192).
    expect(sessionTint(findSessionColor('red'))).toBe('rgba(239, 68, 68, 0.16)');
    expect(sessionTint(findSessionColor('gray'))).toBe('rgba(148, 163, 184, 0.16)');
    expect(sessionTint(findSessionColor('blue'), 0.4)).toBe('rgba(59, 130, 246, 0.4)');
  });

  it('без цвета отдаёт пустую строку, а не чёрный', () => {
    // Пустая строка — «своего цвета нет», и класс палитры интерфейса остаётся: `rgba(0, 0, 0, …)`
    // подмешал бы затемнение там, где пользователь ничего не сохранял.
    expect(sessionTint(null)).toBe('');
  });
});
