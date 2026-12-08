import { beforeEach, describe, expect, it } from 'vitest';
import { emptyDraft, type SearchDraft } from './searchFilter';
import {
  PRESET_KEY,
  addPreset,
  loadSearchPresets,
  parseDraft,
  parsePresets,
  presetDraft,
  removePreset,
  saveSearchPresets,
  type SearchPreset,
} from './searchPresets';

/// Профили запроса (TC 2.5, страница «Search: Load/Save»). Как и у шаблонов
/// переименования, важнее не круг «сохранил и прочитал», а отказ приводить мусор к
/// режимам и единицам, которых диалог не знает: молча принятый `kind: "fil"` дал бы
/// невыбранный переключатель и обход с неизвестным фильтром.

/// Черновик, где каждое поле стоит своего значения: разбор сверяется этим
/// литералом целиком, поэтому снятие любого поля из `parseDraft` красное, а не
/// молча равное дефолту.
const filled = (): SearchDraft => ({
  roots: ['/tmp/дерево', '/tmp/второй'],
  query: '*.rs; !target',
  kind: 'files',
  minSize: '1,5',
  maxSize: '20',
  sizeUnit: 'kib',
  modifiedAfter: '2026-01-02',
  modifiedBefore: '2026-03-04',
  emptyDirsOnly: true,
  excludeDirs: 'node_modules; .git',
  hidden: 'yes',
  system: 'no',
  readOnly: 'any',
  showHidden: true,
  inContent: true,
  contentPattern: 'порт',
  contentFixed: true,
  contentCase: false,
  contentWord: true,
});

const draftOf = (over: Partial<SearchDraft> = {}): SearchDraft => ({ ...filled(), ...over });

const preset = (id: string, name: string, over: Partial<SearchDraft> = {}): SearchPreset => ({
  id,
  name,
  draft: draftOf(over),
});

beforeEach(() => {
  localStorage.clear();
});

describe('разбор сохранённого черновика запроса', () => {
  it('профиль хранит каждое поле черновика, а не только собранный запрос', () => {
    expect(parseDraft(draftOf())).toEqual(filled());
  });

  it('черновик вне объекта разбирается в пустую форму, а не в исключение', () => {
    const empty = emptyDraft([], false);
    expect(parseDraft(null)).toEqual(empty);
    expect(parseDraft('текст')).toEqual(empty);
    expect(parseDraft([])).toEqual(empty);
    expect(parseDraft(undefined)).toEqual(empty);
  });

  it('неизвестные режим, единица и атрибут возвращают значения по умолчанию', () => {
    const parsed = parseDraft({ kind: 'fil', sizeUnit: 'kb', hidden: 'true', system: 'да', readOnly: 1 });
    expect(parsed.kind).toBe('any');
    expect(parsed.sizeUnit).toBe('mib');
    expect(parsed.hidden).toBe('any');
    expect(parsed.system).toBe('any');
    expect(parsed.readOnly).toBe('any');
  });

  it('каталоги: не-массив даёт пусто, мусор и пустые строки отбрасываются, пробелы снимаются', () => {
    expect(parseDraft({ roots: 'текст' }).roots).toEqual([]);
    expect(parseDraft({ roots: ['/а', '  ', 5, ' /б ', null, {}, '', '/в'] }).roots).toEqual(['/а', '/б', '/в']);
  });

  it('дата вне формы поля становится пустой, а не невидимым условием', () => {
    expect(parseDraft({ modifiedAfter: '2026-01-02' }).modifiedAfter).toBe('2026-01-02');
    // Пробелы снимаются до сверки: с незамещённой формой обратный ход не совпал бы,
    // и годная дата вылетела бы из профиля.
    expect(parseDraft({ modifiedAfter: ' 2026-01-02 ' }).modifiedAfter).toBe('2026-01-02');
    expect(parseDraft({ modifiedAfter: '08.12.2026' }).modifiedAfter).toBe('');
    // Переполнение: `new Date` досчитает его в февраль 2027, поле `type="date"`
    // покажет пустоту, а обход получит условие.
    expect(parseDraft({ modifiedAfter: '2026-13-45' }).modifiedAfter).toBe('');
    expect(parseDraft({ modifiedAfter: '2026-00-10' }).modifiedAfter).toBe('');
    expect(parseDraft({ modifiedBefore: 20260102 }).modifiedBefore).toBe('');
    expect(parseDraft({ modifiedBefore: '  ' }).modifiedBefore).toBe('');
  });

  it('числа полей размера приходят строками, а нечислое снимается', () => {
    expect(parseDraft({ minSize: 12 }).minSize).toBe('12');
    expect(parseDraft({ maxSize: 2.5 }).maxSize).toBe('2.5');
    expect(parseDraft({ minSize: Number.NaN }).minSize).toBe('');
    expect(parseDraft({ maxSize: Number.POSITIVE_INFINITY }).maxSize).toBe('');
    expect(parseDraft({ minSize: true }).minSize).toBe('');
  });

  it('текстовые поля держат набранное, а флаги читаются только как true', () => {
    expect(parseDraft({ query: '*.md' }).query).toBe('*.md');
    expect(parseDraft({ query: 5 }).query).toBe('');
    expect(parseDraft({ contentPattern: {} }).contentPattern).toBe('');
    expect(parseDraft({ emptyDirsOnly: 'yes' }).emptyDirsOnly).toBe(false);
    expect(parseDraft({ showHidden: 1 }).showHidden).toBe(false);
    expect(parseDraft({ inContent: true }).inContent).toBe(true);
    expect(parseDraft({ contentFixed: 'true' }).contentFixed).toBe(false);
  });

  it('лишние ключи в профиль не попадают', () => {
    const keys: string[] = Object.keys(parseDraft({ query: '*.md', сторона: 'left', панель: { id: 3 } }));
    expect(keys).toContain('query');
    expect(keys.includes('сторона')).toBe(false);
    expect(keys.includes('панель')).toBe(false);
  });

  it('разбор отдаёт новый массив каталогов, а не тот же буфер', () => {
    const source = draftOf();
    const parsed = parseDraft(source);
    expect(parsed.roots).toEqual(source.roots);
    expect(parsed.roots).not.toBe(source.roots);
    parsed.roots.push('/added');
    expect(source.roots).toEqual(['/tmp/дерево', '/tmp/второй']);
  });
});

describe('разбор списка профилей', () => {
  it('каждая пригодная строка списка читается профилем', () => {
    const list = parsePresets([preset('a', 'Первый'), preset('b', 'Второй', { query: '*.md' })]);
    expect(list.map((item) => item.id)).toEqual(['a', 'b']);
    expect(list[1].draft.query).toBe('*.md');
  });

  it('не-массив, мусор, пустое имя и пустой ключ снимаются поэлементно', () => {
    // Объект — тот вид, который остаётся в хранилище после сборки, писавшей сюда
    // словарь: цикл по нему бросает исключение, а строка перебирается по буквам,
    // поэтому страж наблюдается именно объектом (правило «у стража есть следствие»).
    expect(parsePresets({ профиля: 3 })).toEqual([]);
    expect(parsePresets('текст')).toEqual([]);
    const list = parsePresets([
      null,
      'строка',
      { id: '', name: 'Без ключа' },
      { id: 'x', name: '   ' },
      { name: 'Профиль без id' },
      { id: 'ok', name: '  Годный  ' },
    ]);
    expect(list.map((item) => item.id)).toEqual(['ok']);
    expect(list[0].name).toBe('Годный');
  });

  it('повтор ключа не даёт двух чипов с одним идентификатором', () => {
    const list = parsePresets([preset('dup', 'Первый'), preset('dup', 'Второй')]);
    expect(list.map((item) => item.name)).toEqual(['Первый']);
  });

  it('потолок снимает хвост списка, оставляя самые старые профили', () => {
    // Числа названы литералами, а не константами модуля: проверка, читающая ожидаемое
    // значение из того же места, что и код, зеленеет на снятой паре (правило Этапа 201).
    const list = parsePresets(Array.from({ length: 27 }, (_, index) => preset(`p${index}`, `Профиль ${index}`)));
    expect(list).toHaveLength(24);
    expect(list[0].id).toBe('p0');
    expect(list[23].id).toBe('p23');
  });

  it('длинное имя срежется по потолку, а не отбрасывает профиль', () => {
    const list = parsePresets([{ id: 'a', name: 'и'.repeat(58), draft: draftOf() }]);
    expect(list[0].name).toHaveLength(48);
  });
});

describe('хранилище профилей запроса', () => {
  it('запись читается обратно профилем за профилем', () => {
    const list = [preset('a', 'Первый'), preset('b', 'Второй', { kind: 'dirs' })];
    saveSearchPresets(list);
    const loaded = loadSearchPresets();
    expect(loaded.map((item) => item.id)).toEqual(['a', 'b']);
    expect(loaded[0]).toEqual(list[0]);
    expect(loaded[1].draft.kind).toBe('dirs');
  });

  it('запись уходит под литеральным ключом хранилища', () => {
    saveSearchPresets([preset('a', 'Первый')]);
    // Ключ назван строкой: иначе переименование ключа в модуле осталось бы
    // невидимым — запись и чтение разъехались бы, а круг «сохранил и прочитал»
    // остался бы зелёным.
    expect(localStorage.getItem('filer.searchPresets.v1')).toContain('"Первый"');
    expect(loadSearchPresets()).toHaveLength(1);
  });

  it('битое тело и отсутствующая запись дают пустой список', () => {
    localStorage.setItem(PRESET_KEY, '{');
    expect(loadSearchPresets()).toEqual([]);
    localStorage.removeItem(PRESET_KEY);
    expect(loadSearchPresets()).toEqual([]);
  });

  it('чужое содержимое ключа не поднимает исключение', () => {
    localStorage.setItem(PRESET_KEY, JSON.stringify({ профиля: 3 }));
    expect(loadSearchPresets()).toEqual([]);
  });
});

describe('добавление и удаление профиля', () => {
  it('пустое и пробельное имя отказывает, список остаётся прежним', () => {
    const list = [preset('a', 'Первый')];
    expect(addPreset(list, '', draftOf()).kind).toBe('empty');
    expect(addPreset(list, '   ', draftOf()).kind).toBe('empty');
  });

  it('занятое имя отказывает независимо от регистра', () => {
    const list = [preset('a', 'Логи')];
    expect(addPreset(list, 'логи', draftOf()).kind).toBe('duplicate');
    expect(addPreset(list, '  Логи  ', draftOf()).kind).toBe('duplicate');
  });

  it('профиль принимается ровно до потолка и отказывает на переполнении', () => {
    const almost = Array.from({ length: 23 }, (_, index) => preset(`p${index}`, `Профиль ${index}`));
    const atLimit = addPreset(almost, 'Последний', draftOf());
    expect(atLimit.kind).toBe('ok');
    if (atLimit.kind !== 'ok') throw new Error('профиль под потолком отклонён');
    expect(atLimit.list).toHaveLength(24);
    expect(addPreset(atLimit.list, 'Сверх потолка', draftOf()).kind).toBe('full');
  });

  it('имя срежется по потолку при сохранении', () => {
    const outcome = addPreset([], 'и'.repeat(58), draftOf());
    if (outcome.kind !== 'ok') throw new Error(`профиль отклонён: ${outcome.kind}`);
    expect(outcome.preset.name).toHaveLength(48);
  });

  it('сохранённый черновик — копия: правка полей диалога не трогает профиль', () => {
    const source = draftOf();
    const outcome = addPreset([], 'Первый', source);
    if (outcome.kind !== 'ok') throw new Error(`профиль отклонён: ${outcome.kind}`);
    source.roots.push('/дописано');
    source.query = '*.md';
    expect(outcome.preset.draft.roots).toEqual(['/tmp/дерево', '/tmp/второй']);
    expect(outcome.preset.draft.query).toBe('*.rs; !target');
  });

  it('список не меняется на месте: отказ вернул бы тот же массив', () => {
    const list = [preset('a', 'Первый')];
    const outcome = addPreset(list, 'Второй', draftOf());
    if (outcome.kind !== 'ok') throw new Error(`профиль отклонён: ${outcome.kind}`);
    expect(outcome.list).not.toBe(list);
    expect(list).toHaveLength(1);
    expect(outcome.list).toHaveLength(2);
  });

  it('загрузка профиля отдаёт копию, и правка черновика не трогает список', () => {
    const saved = preset('a', 'Первый');
    const loaded = presetDraft(saved);
    expect(loaded).toEqual(saved.draft);
    expect(loaded.roots).not.toBe(saved.draft.roots);
    loaded.roots.length = 0;
    loaded.contentPattern = 'изменено';
    expect(saved.draft.roots).toEqual(['/tmp/дерево', '/tmp/второй']);
    expect(saved.draft.contentPattern).toBe('порт');
    expect(presetDraft(saved).contentPattern).toBe('порт');
  });

  it('удаление снимает ровно один профиль по ключу', () => {
    const list = [preset('a', 'Первый'), preset('b', 'Второй'), preset('c', 'Третий')];
    expect(removePreset(list, 'b').map((item) => item.id)).toEqual(['a', 'c']);
    expect(removePreset(list, 'нет-такого').map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(removePreset(list, 'a')).not.toBe(list);
  });
});
