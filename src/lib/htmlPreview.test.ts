import { describe, expect, it } from 'vitest';
import {
  classifyHtmlHref,
  htmlCharsetNotice,
  htmlCharsetToPreview,
  htmlLinkAction,
  htmlLinkFailure,
  htmlLinkRequest,
  htmlMetaCharset,
  htmlPlanNotice,
  htmlToggleHint,
  htmlToggleLabel,
  planHtmlPreview,
  resolveHtmlHref,
  type HtmlLink,
} from './htmlPreview';

describe('классификация адреса ссылки', () => {
  it('относительный адрес и путь с диском — файл', () => {
    expect(classifyHtmlHref('docs/a.html')).toBe('file');
    expect(classifyHtmlHref('./a.html')).toBe('file');
    expect(classifyHtmlHref('../up/a.html')).toBe('file');
    expect(classifyHtmlHref('C:\\dir\\a.html')).toBe('file');
    expect(classifyHtmlHref('c:/dir/a.html')).toBe('file');
  });

  it('якорь, почта и сайты различаются', () => {
    expect(classifyHtmlHref('#section')).toBe('anchor');
    expect(classifyHtmlHref('mailto:a@b.c')).toBe('mail');
    expect(classifyHtmlHref('http://e.ru/x')).toBe('external');
    expect(classifyHtmlHref('https://e.ru/x')).toBe('external');
    // `ftp:` назван отказом, а не сайтом: донор обещает браузер для ссылок с `http://`, а
    // программу для `ftp:` окно не называет — та же граница, что у охраны схем в Rust.
    expect(classifyHtmlHref('ftp://e.ru/x')).toBe('other');
    expect(classifyHtmlHref('ftps://e.ru/x')).toBe('other');
  });

  it('исполняемые и служебные схемы не становятся файлом', () => {
    expect(classifyHtmlHref('javascript:alert(1)')).toBe('other');
    expect(classifyHtmlHref('data:text/html,<script>')).toBe('other');
    expect(classifyHtmlHref('file:///C:/x')).toBe('other');
    expect(classifyHtmlHref('tel:+70000000')).toBe('other');
  });

  it('пустой адрес и путь от корня сайта — иное', () => {
    expect(classifyHtmlHref('')).toBe('other');
    expect(classifyHtmlHref('   ')).toBe('other');
    expect(classifyHtmlHref('/abs/a.html')).toBe('other');
    expect(classifyHtmlHref('\\abs\\a.html')).toBe('other');
  });
});

describe('разрешение относительного адреса', () => {
  it('ссылка собирается каталогом показанного файла', () => {
    expect(resolveHtmlHref('b.html', 'C:\\site\\a.html')).toBe('C:\\site\\b.html');
    expect(resolveHtmlHref('docs/b.html', 'C:\\site\\a.html')).toBe('C:\\site\\docs\\b.html');
    expect(resolveHtmlHref('index.html', '/tmp/a.html')).toBe('/tmp/index.html');
    expect(resolveHtmlHref('././c.html', '/tmp/x/a.html')).toBe('/tmp/x/c.html');
    // Путь без диска (относительный корень панели) не имеет собственной буквы: здесь
    // разделитель приходит из файла-источника, и терять его некому.
    expect(resolveHtmlHref('b.html', 'sub\\a.html')).toBe('sub\\b.html');
  });

  it('восходящий шаг сворачивается, а выше корня не уходит', () => {
    expect(resolveHtmlHref('../up.html', 'C:\\site\\sub\\a.html')).toBe('C:\\site\\up.html');
    expect(resolveHtmlHref('../../x.html', '/tmp/a.html')).toBe('/x.html');
  });

  it('из адреса сняты запрос и якорь, каталог теряет косую черту', () => {
    expect(resolveHtmlHref('a.html?v=2#frag', '/tmp/x/a.html')).toBe('/tmp/x/a.html');
    expect(resolveHtmlHref('sub/', '/tmp/a.html')).toBe('/tmp/sub');
  });

  it('не-файловые адреса не разрешаются', () => {
    expect(resolveHtmlHref('/abs/a.html', '/tmp/a.html')).toBeNull();
    expect(resolveHtmlHref('#x', '/tmp/a.html')).toBeNull();
    expect(resolveHtmlHref('?q=1', '/tmp/a.html')).toBeNull();
    expect(resolveHtmlHref('http://e.ru/a.html', '/tmp/a.html')).toBeNull();
  });

  it('локальный абсолютный путь с диском остаётся собой', () => {
    expect(resolveHtmlHref('C:\\Windows\\a.html', '/tmp/a.html')).toBe('C:\\Windows\\a.html');
  });

  it('у удалённого объекта локальной базы нет', () => {
    expect(resolveHtmlHref('b.html', 'macmini:/tmp/a.html')).toBeNull();
  });
});

describe('кодировка из разметки', () => {
  it('charset читается из обеих форм тега meta', () => {
    expect(htmlMetaCharset('<meta charset="utf-8">')).toBe('utf-8');
    expect(htmlMetaCharset('<meta http-equiv="Content-Type" content="text/html; charset=Windows-1251">'))
      .toBe('windows-1251');
    expect(htmlMetaCharset("<META CHARSET='KOI8-R'>")).toBe('koi8-r');
  });

  it('пустой и чужой атрибут пропускаются, обычный текст не читается', () => {
    expect(htmlMetaCharset('<meta name="viewport" content="width=5">')).toBeNull();
    expect(htmlMetaCharset('<p>charset=utf-8</p>')).toBeNull();
    expect(htmlMetaCharset('<meta charset=""><meta charset="utf-8">')).toBe('utf-8');
  });

  it('разные названия одной страницы сводятся к списку окна', () => {
    expect(htmlCharsetToPreview('cp1251')).toBe('windows-1251');
    expect(htmlCharsetToPreview('ansi1251')).toBe('windows-1251');
    expect(htmlCharsetToPreview('Windows-1251')).toBe('windows-1251');
    expect(htmlCharsetToPreview('UTF-8')).toBe('utf-8');
    expect(htmlCharsetToPreview('us-ascii')).toBe('utf-8');
    expect(htmlCharsetToPreview('utf-16')).toBe('utf-16le');
    expect(htmlCharsetToPreview('utf-16be')).toBe('utf-16be');
    expect(htmlCharsetToPreview('koi8-r')).toBe('koi8-r');
    expect(htmlCharsetToPreview('ibm866')).toBe('ibm866');
    expect(htmlCharsetToPreview('iso-8859-1')).toBeNull();
  });

  it('плашка называет и совпадение, и расхождение, и чужую страницу', () => {
    expect(htmlCharsetNotice(null, 'utf-8')).toBeNull();
    expect(htmlCharsetNotice('utf-8', 'utf-8')).toContain('Кодировка из разметки: utf-8');
    expect(htmlCharsetNotice('cp1251', 'utf-8')).toContain('декодировано иначе');
    expect(htmlCharsetNotice('iso-8859-1', 'utf-8')).toContain('такой страницы в списке окна нет');
  });
});

describe('снятие разметки', () => {
  it('блочные теги дают перевод строки, счётчик считает теги', () => {
    const plan = planHtmlPreview('<p>Раз</p><p>Два</p>', 'C:\\s\\a.html');
    expect(plan.markup).toBe(true);
    expect(plan.text).toBe('Раз\nДва');
    expect(plan.tags).toBe(4);
    expect(plan.cut).toBe(false);
    expect(plan.links).toEqual([]);
  });

  it('скрипт, стиль и заголовок в head в показ не попадают', () => {
    const plan = planHtmlPreview(
      '<!DOCTYPE html><html><head><title>За</title><style>b{}</style></head>'
        + '<body><h1>Привет</h1><p>Мир</p></body></html>',
      'C:\\s\\a.html',
    );
    expect(plan.text).toBe('Привет\nМир');
    expect(plan.text).not.toContain('За');
    expect(plan.text).not.toContain('b{}');
  });

  it('комментарий снимается вместе с тегами внутри', () => {
    const plan = planHtmlPreview('<p>до</p><!-- <b>скрыто</b> -->после', 'C:\\s\\a.html');
    expect(plan.text).toBe('до\nпосле');
    expect(plan.text).not.toContain('скрыто');
  });

  it('одиночный знак «<» остаётся символом и не объявляет разметку', () => {
    const plan = planHtmlPreview('a < b и c > d', 'C:\\s\\a.txt');
    expect(plan.markup).toBe(false);
    expect(plan.text).toBe('a < b и c > d');
    expect(plan.tags).toBe(0);
    expect(plan.cut).toBe(false);
  });

  it('сущности декодируются, неизвестная остаётся как написана', () => {
    const plan = planHtmlPreview('<p>1 &amp; 2 &lt; 3 &gt; 4 &#233; &#xE9; &nbsp; &nosuch;</p>', 'C:\\s\\a.html');
    expect(plan.text).toBe('1 & 2 < 3 > 4 \u00e9 \u00e9 \u00a0 &nosuch;');
  });

  it('число вне Unicode заменяется знаком замены, а не роняет строку', () => {
    expect(planHtmlPreview('<p>&#xD800;</p>', 'C:\\s\\a.html').text).toBe('\ufffd');
    expect(planHtmlPreview('<p>&#0;</p>', 'C:\\s\\a.html').text).toBe('\ufffd');
  });

  it('таблица остаётся строкой, а не столбцом слов', () => {
    expect(planHtmlPreview('<table><tr><td>Раз</td><td>Два</td></tr></table>', 'C:\\s\\a.html').text)
      .toBe('Раз Два');
  });

  it('перенос br рвёт строку', () => {
    expect(planHtmlPreview('Пер<br>Втор', 'C:\\s\\a.html').text).toBe('Пер\nВтор');
  });

  it('обрыв комментария и незакрытый скрипт названы обрезком', () => {
    const comment = planHtmlPreview('<p>А</p><!-- хвост', 'C:\\s\\a.html');
    expect(comment.cut).toBe(true);
    expect(comment.text).toBe('А');
    const script = planHtmlPreview('<p>А</p><script>var x = 1', 'C:\\s\\a.html');
    expect(script.cut).toBe(true);
    expect(script.text).toBe('А');
  });

  it('обычный текст без тегов остаётся собой', () => {
    const plan = planHtmlPreview('обычный\nтекст  строками', 'C:\\s\\a.txt');
    expect(plan.markup).toBe(false);
    expect(plan.text).toBe('обычный\nтекст строками');
  });
});

describe('ссылки в снятом тексте', () => {
  const page = 'Смотри <a href="docs/b.html">сюда</a> и <a href="https://example.com">сайт</a>.';

  it('текст остаётся связным, а ссылки считаются по порядку', () => {
    const plan = planHtmlPreview(page, 'C:\\s\\a.html');
    expect(plan.text).toBe('Смотри сюда и сайт.');
    expect(plan.links.map((link) => link.kind)).toEqual(['file', 'external']);
    expect(plan.links.map((link) => link.label)).toEqual(['файл', 'сайт']);
    expect(plan.links.map((segment) => segment.text)).toEqual(['сюда', 'сайт']);
    expect(plan.segments.filter((segment) => segment.link).map((segment) => segment.value))
      .toEqual(['сюда', 'сайт']);
    expect(plan.text).toBe(plan.segments.map((segment) => segment.value).join(''));
  });

  it('файловая ссылка получает путь, внешняя — нет', () => {
    const plan = planHtmlPreview(page, 'C:\\s\\a.html');
    expect(plan.links[0].path).toBe('C:\\s\\docs\\b.html');
    expect(plan.links[1].path).toBeNull();
  });

  it('разметка внутри ссылки снимается, текст ссылки остаётся целым', () => {
    const plan = planHtmlPreview('<a href="x.html"><b>жир</b>ное</a>', 'C:\\s\\a.html');
    expect(plan.text).toBe('жирное');
    expect(plan.links[0].text).toBe('жирное');
  });

  it('пустая ссылка показывается адресом, чтобы не быть невидимой', () => {
    const plan = planHtmlPreview('<p><a href="x.html"></a></p>', 'C:\\s\\a.html');
    expect(plan.text).toBe('x.html');
    expect(plan.links[0].text).toBe('x.html');
    expect(plan.segments[0].link).not.toBeNull();
  });

  it('вложенная ссылка не плодит вторую кликабельную область', () => {
    const plan = planHtmlPreview('<a href="1.html">один <a href="2.html">два</a> три</a>', 'C:\\s\\a.html');
    expect(plan.links).toHaveLength(1);
    expect(plan.links[0].href).toBe('1.html');
    expect(plan.text).toBe('один два три');
  });

  it('кавычка в адресе не режет тело: знак «>» внутри атрибута', () => {
    const plan = planHtmlPreview('<a href="a>b.html">стрелка</a>', 'C:\\s\\a.html');
    expect(plan.links[0].href).toBe('a>b.html');
    expect(plan.links[0].kind).toBe('file');
    expect(plan.text).toBe('стрелка');
  });

  it('кодировка читается из тела, даже когда head снят', () => {
    expect(planHtmlPreview('<html><head><meta charset="cp1251"></head><body><p>Т</p></body></html>', 'C:\\s\\a.html').charset)
      .toBe('cp1251');
  });
});

describe('текст режима и отказа', () => {
  it('каждая не-файловая ссылка названа адресом и причиной', () => {
    const plan = planHtmlPreview(
      '<a href="https://e.ru/x">в</a><a href="mailto:a@b.c">п</a><a href="#y">я</a><a href="javascript:x">с</a><a href="/z">к</a>',
      'C:\\s\\a.html',
    );
    const notices = plan.links.map((link) => htmlLinkAction(link));
    expect(notices[0]).toEqual({ kind: 'open', request: 'Открываю сайт: https://e.ru/x' });
    expect(notices[1]).toEqual({ kind: 'open', request: 'Открываю почту: mailto:a@b.c' });
    expect(notices[2]).toEqual({ kind: 'refuse', notice: expect.stringContaining('Якорь') });
    expect(notices[3]).toEqual({ kind: 'refuse', notice: expect.stringContaining('Схема javascript:') });
    expect(notices[4]).toEqual({ kind: 'refuse', notice: expect.stringContaining('от корня сайта') });
    for (const action of notices) {
      const text = action.kind === 'file' ? action.path : action.kind === 'open' ? action.request : action.notice;
      expect(text.length).toBeGreaterThan(20);
    }
  });

  it('файловая ссылка с путём уходит окну, без пути называется отказом', () => {
    expect(htmlLinkAction({ href: 'b.html', kind: 'file', label: 'файл', text: 'б', path: 'C:\\s\\b.html' }))
      .toEqual({ kind: 'file', path: 'C:\\s\\b.html' });
    expect(htmlLinkAction({ href: 'b.html', kind: 'file', label: 'файл', text: 'б', path: null }))
      .toEqual({ kind: 'refuse', notice: expect.stringContaining('удалённый') });
  });

  it('запрос строкой звучит только для сайта и почты', () => {
    expect(htmlLinkRequest({ href: 'https://e.ru/x', kind: 'external', label: 'сайт', text: 'в', path: null }))
      .toBe('Открываю сайт: https://e.ru/x');
    expect(htmlLinkRequest({ href: 'mailto:a@b.c', kind: 'mail', label: 'почта', text: 'п', path: null }))
      .toBe('Открываю почту: mailto:a@b.c');
    for (const kind of ['file', 'anchor', 'other'] as const) {
      expect(htmlLinkRequest({ href: 'x', kind, label: kind, text: 'т', path: null })).toBeNull();
    }
  });

  it('отказ системы назван адресом и причиной', () => {
    const link: HtmlLink = { href: 'https://e.ru/x', kind: 'external', label: 'сайт', text: 'в', path: null };
    expect(htmlLinkFailure(link, new Error('Нет программы для схемы')))
      .toBe('Сайт https://e.ru/x не открыт: Нет программы для схемы');
    // Почтовый отказ обязан называться почтовым адресом: общий текст про сайт описал бы не то,
    // что пользователь просил.
    expect(htmlLinkFailure({ ...link, kind: 'mail', href: 'mailto:a@b.c' }, 'пусто'))
      .toBe('Почтовый адрес mailto:a@b.c не открыт: пусто');
    expect(htmlLinkFailure(link, '   ')).toContain('программа причину не назвала');
    expect(htmlLinkFailure({ href: '#y', kind: 'anchor', label: 'якорь', text: 'я', path: null }, null))
      .toBe('Ссылка #y не открыта: программа причину не назвала');
  });

  it('плашка режима считает теги по русскому склонению и ссылки', () => {
    expect(htmlPlanNotice(planHtmlPreview('<p>Раз</p>', 'C:\\s\\a.html'))).toContain('снято 2 тега');
    expect(htmlPlanNotice(planHtmlPreview('<p>Раз<br>Два</p>', 'C:\\s\\a.html'))).toContain('снято 3 тега');
    expect(htmlPlanNotice(planHtmlPreview('<p>1</p><p>2</p><p>3</p><p>4</p><p>5</p>', 'C:\\s\\a.html')))
      .toContain('снято 10 тегов');
    expect(htmlPlanNotice(planHtmlPreview('<p><a href="x.html">т</a></p>', 'C:\\s\\a.html'))).toContain('ссылок 1');
    expect(htmlPlanNotice(planHtmlPreview('<p>А</p><!-- хвост', 'C:\\s\\a.html'))).toContain('обрывается');
    expect(htmlPlanNotice(planHtmlPreview('текст', 'C:\\s\\a.txt'))).toContain('разметки в показанном теле нет');
  });

  it('кнопка и подсказка различают включённый и выключенный режим', () => {
    expect(htmlToggleLabel(false)).toBe('Показать HTML без тегов');
    expect(htmlToggleLabel(true)).toBe('Вернуть обычный показ');
    expect(htmlToggleHint(false)).toContain('HTML без тегов (Ctrl+M)');
    expect(htmlToggleHint(true)).toContain('Обычный текстовый показ (Ctrl+M)');
    expect(htmlToggleHint(false)).not.toBe(htmlToggleHint(true));
  });
});
