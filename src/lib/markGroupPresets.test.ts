import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyMarkGroupDraft, type MarkGroupDraft } from './markGroup';
import {
  addMarkPreset,
  loadMarkPresets,
  MARK_PRESET_KEY,
  markPresetDraft,
  newMarkPresetId,
  parseMarkDraft,
  parseMarkPresets,
  removeMarkPreset,
  saveMarkPresets,
  type MarkPreset,
} from './markGroupPresets';

/// Именованные наборы условий окна группы (строка 1.5 плана TC, #347 (в)). Как у
/// профилей поиска, важнее не круг «сохранил и прочитал», а отказ приводить мусор к
/// режимам и единицам, которых диалог не знает: молча принятый `kind: "fil"` дал бы
/// невыбранный переключатель и отметку с неизвестным фильтром.

/// Черновик, где каждое поле стоит своего значения: разбор сверяется этим литералом
/// целиком, поэтому снятие любого поля из `parseMarkDraft` красное, а не молча равное
/// дефолту.
const filled = () => ({
  kind: 'files' as const,
  minSize: '1,5',
  maxSize: '20',
  sizeUnit: 'kib' as const,
  modifiedAfter: '2026-01-02',
  modifiedBefore: '2026-03-04',
  hidden: 'yes' as const,
  readOnly: 'no' as const,
});

const draftOf = (over: Partial<MarkGroupDraft> = {}): MarkGroupDraft => ({ ...filled(), ...over });

const preset = (id: string, name: string, over: Partial<MarkGroupDraft> = {}): MarkPreset => ({
  id,
  name,
  draft: draftOf(over),
});

beforeEach(() => {
  localStorage.clear();
});

describe('разбор сохранённого черновика группы', () => {
  it('набор хранит каждое поле черновика, а не только собранный фильтр', () => {
    expect(parseMarkDraft(draftOf())).toEqual(filled());
    // Первое значение в списке допустимых обязано выжить: со срезом `indexOf(...) > 0`
    // вместо `includes` оно вернулось бы значением по умолчанию. Наблюдаемо это только там,
    // где дефолт с первым элементом не совпадает, — у единицы «b» против «mib». У `kind`,
    // «hidden» и «readOnly» первый элемент и есть дефолт, поэтому их форма держится здесь
    // как вход, а не как различение (кейс g16 согласован по той же причине).
    expect(
      parseMarkDraft(draftOf({ kind: 'any', sizeUnit: 'b', hidden: 'any', readOnly: 'any' })),
    ).toEqual({ ...filled(), kind: 'any', sizeUnit: 'b', hidden: 'any', readOnly: 'any' });
  });

  it('черновик набора вне объекта разбирается в пустую форму, а не в исключение', () => {
    const empty = emptyMarkGroupDraft();
    expect(parseMarkDraft(null)).toEqual(empty);
    expect(parseMarkDraft('текст')).toEqual(empty);
    expect(parseMarkDraft([])).toEqual(empty);
    expect(parseMarkDraft(undefined)).toEqual(empty);
    expect(parseMarkDraft(5)).toEqual(empty);
  });

  it('неизвестные режим, единица и атрибут набора возвращают значения по умолчанию', () => {
    const parsed = parseMarkDraft({ kind: 'fil', sizeUnit: 'kb', hidden: 'true', readOnly: 1 });
    expect(parsed.kind).toBe('any');
    expect(parsed.sizeUnit).toBe('mib');
    expect(parsed.hidden).toBe('any');
    expect(parsed.readOnly).toBe('any');
  });

  it('числа полей размера набора приходят строками, а нечислое снимается', () => {
    expect(parseMarkDraft({ minSize: 12 }).minSize).toBe('12');
    expect(parseMarkDraft({ maxSize: 2.5 }).maxSize).toBe('2.5');
    expect(parseMarkDraft({ minSize: Number.NaN }).minSize).toBe('');
    expect(parseMarkDraft({ maxSize: Number.POSITIVE_INFINITY }).maxSize).toBe('');
    expect(parseMarkDraft({ minSize: true }).minSize).toBe('');
  });

  it('дата набора вне формы поля становится пустой, а не невидимым условием', () => {
    expect(parseMarkDraft({ modifiedAfter: '2026-01-02' }).modifiedAfter).toBe('2026-01-02');
    // Пробелы снимаются до сверки: с незамещённой формой обратный ход не совпал бы,
    // и годная дата вылетела бы из набора.
    expect(parseMarkDraft({ modifiedAfter: ' 2026-01-02 ' }).modifiedAfter).toBe('2026-01-02');
    expect(parseMarkDraft({ modifiedAfter: '08.12.2026' }).modifiedAfter).toBe('');
    // Переполнение: `new Date` досчитает его в февраль 2027, поле `type="date"`
    // покажет пустоту, а отметка получит условие.
    expect(parseMarkDraft({ modifiedAfter: '2026-13-45' }).modifiedAfter).toBe('');
    expect(parseMarkDraft({ modifiedBefore: '2026-00-10' }).modifiedBefore).toBe('');
    // День вне месяца: переполнение суток всегда сдвигает месяц, поэтому сверки года
    // и месяца хватает — отдельное сравнение дня не меняло ни одного ответа (замер
    // перебора 1 300 000 дат в `.sandbox/probe-212-day.cjs`).
    expect(parseMarkDraft({ modifiedAfter: '2026-02-31' }).modifiedAfter).toBe('');
    expect(parseMarkDraft({ modifiedBefore: 20260102 }).modifiedBefore).toBe('');
    expect(parseMarkDraft({ modifiedAfter: '  ' }).modifiedAfter).toBe('');
  });

  it('лишние ключи в набор не попадают', () => {
    const keys: string[] = Object.keys(
      parseMarkDraft({ minSize: '3', roots: ['/tmp'], query: '*.md', emptyDirsOnly: true, сторона: 'left' }),
    );
    expect(keys).toContain('minSize');
    expect(keys.includes('roots')).toBe(false);
    expect(keys.includes('query')).toBe(false);
    expect(keys.includes('emptyDirsOnly')).toBe(false);
    expect(keys.includes('сторона')).toBe(false);
  });

  it('разбор черновика отдаёт новый объект, а не тот же буфер', () => {
    const source = draftOf();
    const parsed = parseMarkDraft(source);
    expect(parsed).toEqual(source);
    expect(parsed).not.toBe(source);
    parsed.minSize = 'дописано';
    expect(source.minSize).toBe('1,5');
  });
});

describe('разбор списка наборов группы', () => {
  it('каждая пригодная строка списка наборов читается набором', () => {
    const list = parseMarkPresets([preset('a', 'Первый'), preset('b', 'Второй', { minSize: '4' })]);
    expect(list.map((item) => item.id)).toEqual(['a', 'b']);
    expect(list[1].draft.minSize).toBe('4');
  });

  it('не-массив, мусор, пустое имя и пустой ключ набора снимаются поэлементно', () => {
    // Объект — тот вид, который остаётся в хранилище после сборки, писавшей сюда
    // словарь: цикл по нему бросает исключение, а строка перебирается по буквам,
    // поэтому страж наблюдается именно объектом (правило «у стража есть следствие»).
    expect(parseMarkPresets({ наборы: 3 })).toEqual([]);
    expect(parseMarkPresets('текст')).toEqual([]);
    const list = parseMarkPresets([
      null,
      'строка',
      { id: '', name: 'Без ключа' },
      { id: 'x', name: '   ' },
      { name: 'Набор без id' },
      { id: 'ok', name: '  Годный  ' },
    ]);
    expect(list.map((item) => item.id)).toEqual(['ok']);
    expect(list[0].name).toBe('Годный');
  });

  it('повтор ключа не даёт двух чипов наборов с одним идентификатором', () => {
    const list = parseMarkPresets([preset('dup', 'Логи'), preset('dup', 'Логи повторно')]);
    expect(list.map((item) => item.name)).toEqual(['Логи']);
  });

  it('потолок снимает хвост списка наборов, оставляя самые старые', () => {
    // Числа названы литералами, а не константами модуля: проверка, читающая ожидаемое
    // значение из того же места, что и код, зеленеет на снятой паре (правило Этапа 201).
    const list = parseMarkPresets(Array.from({ length: 27 }, (_, index) => preset(`p${index}`, `Набор ${index}`)));
    expect(list).toHaveLength(24);
    expect(list[0].id).toBe('p0');
    expect(list[23].id).toBe('p23');
  });

  it('длинное имя набора срезается по потолку, а не отбрасывает набор', () => {
    const list = parseMarkPresets([{ id: 'a', name: 'и'.repeat(58), draft: draftOf() }]);
    expect(list[0].name).toHaveLength(48);
  });

  it('набор с битым черновиком остаётся в списке пустой формой', () => {
    const list = parseMarkPresets([{ id: 'a', name: 'Первый', draft: 'текст' }]);
    expect(list).toHaveLength(1);
    expect(list[0].draft).toEqual(emptyMarkGroupDraft());
  });
});

describe('хранилище наборов группы', () => {
  it('запись наборов читается обратно набором за набором', () => {
    const list = [preset('a', 'Первый'), preset('b', 'Второй', { kind: 'dirs' })];
    saveMarkPresets(list);
    const loaded = loadMarkPresets();
    expect(loaded.map((item) => item.id)).toEqual(['a', 'b']);
    expect(loaded[0]).toEqual(list[0]);
    expect(loaded[1].draft.kind).toBe('dirs');
  });

  it('запись наборов уходит под литеральным ключом хранилища', () => {
    saveMarkPresets([preset('a', 'Первый')]);
    // Ключ назван строкой: иначе переименование ключа в модуле осталось бы
    // невидимым — запись и чтение разъехались бы, а круг «сохранил и прочитал»
    // остался бы зелёным.
    expect(localStorage.getItem('filer.markPresets.v1')).toContain('"Первый"');
    expect(loadMarkPresets()).toHaveLength(1);
  });

  it('битое тело и отсутствующая запись дают пустой список наборов', () => {
    localStorage.setItem(MARK_PRESET_KEY, '{');
    expect(loadMarkPresets()).toEqual([]);
    localStorage.removeItem(MARK_PRESET_KEY);
    expect(loadMarkPresets()).toEqual([]);
  });

  it('чужое содержимое ключа наборов не поднимает исключение', () => {
    localStorage.setItem(MARK_PRESET_KEY, JSON.stringify({ наборы: 3 }));
    expect(loadMarkPresets()).toEqual([]);
  });
});

describe('добавление и удаление набора группы', () => {
  it('пустое и пробельное имя набора отказывает', () => {
    const list = [preset('a', 'Первый')];
    expect(addMarkPreset(list, '', draftOf()).kind).toBe('empty');
    expect(addMarkPreset(list, '   ', draftOf()).kind).toBe('empty');
  });

  it('набор без единого условия отказывает раньше занятого имени', () => {
    // Порядок назван явно: кнопка сохранения глушится только пустым именем, поэтому
    // ветка «условий нет» достижима и с занятым, и со свободным именем.
    const list = [preset('a', 'Логи')];
    expect(addMarkPreset(list, 'Логи', emptyMarkGroupDraft()).kind).toBe('blank');
    expect(addMarkPreset([], 'Свободное', emptyMarkGroupDraft()).kind).toBe('blank');
    expect(addMarkPreset([], '', emptyMarkGroupDraft()).kind).toBe('empty');
  });

  it('занятое имя набора отказывает независимо от регистра', () => {
    const list = [preset('a', 'Логи')];
    expect(addMarkPreset(list, 'логи', draftOf()).kind).toBe('duplicate');
    expect(addMarkPreset(list, '  Логи  ', draftOf()).kind).toBe('duplicate');
    // Список из двух наборов, где занято имя только одного: с `every` вместо `some`
    // дубликат прошёл бы, а с одноэлементным списком мутант остался бы зелёным.
    const pair = [preset('a', 'Логи'), preset('b', 'Кэш')];
    expect(addMarkPreset(pair, 'логи', draftOf()).kind).toBe('duplicate');
  });

  it('набор принимается ровно до потолка и отказывает на переполнении', () => {
    const almost = Array.from({ length: 23 }, (_, index) => preset(`p${index}`, `Набор ${index}`));
    const atLimit = addMarkPreset(almost, 'Последний', draftOf());
    expect(atLimit.kind).toBe('ok');
    if (atLimit.kind !== 'ok') throw new Error('набор под потолком отклонён');
    expect(atLimit.list).toHaveLength(24);
    expect(addMarkPreset(atLimit.list, 'Сверх потолка', draftOf()).kind).toBe('full');
  });

  it('имя набора срезается по потолку при сохранении', () => {
    const outcome = addMarkPreset([], 'и'.repeat(58), draftOf());
    if (outcome.kind !== 'ok') throw new Error(`набор отклонён: ${outcome.kind}`);
    expect(outcome.preset.name).toHaveLength(48);
  });

  it('сохранённый черновик набора — копия: правка полей окна не трогает набор', () => {
    const source = draftOf();
    const outcome = addMarkPreset([], 'Первый', source);
    if (outcome.kind !== 'ok') throw new Error(`набор отклонён: ${outcome.kind}`);
    source.minSize = 'дописано';
    source.kind = 'dirs';
    expect(outcome.preset.draft.minSize).toBe('1,5');
    expect(outcome.preset.draft.kind).toBe('files');
  });

  it('список наборов не меняется на месте, и ключи разных наборов не совпадают', () => {
    const list = [preset('a', 'Первый')];
    const outcome = addMarkPreset(list, 'Второй', draftOf());
    if (outcome.kind !== 'ok') throw new Error(`набор отклонён: ${outcome.kind}`);
    expect(outcome.list).not.toBe(list);
    expect(list).toHaveLength(1);
    expect(outcome.list).toHaveLength(2);
    expect(outcome.preset.id).toBeTruthy();
    expect(outcome.preset.id).not.toBe('a');
    expect(newMarkPresetId()).not.toBe(newMarkPresetId());
  });

  it('загрузка набора отдаёт копию, и правка черновика не трогает набор', () => {
    const saved = preset('a', 'Первый');
    const loaded = markPresetDraft(saved);
    expect(loaded).toEqual(saved.draft);
    loaded.minSize = 'изменено';
    loaded.kind = 'dirs';
    expect(saved.draft.minSize).toBe('1,5');
    expect(saved.draft.kind).toBe('files');
    expect(markPresetDraft(saved).minSize).toBe('1,5');
  });

  it('два сохранения одного имени дают разные ключи наборов', () => {
    const first = addMarkPreset([], 'Первый', draftOf());
    const second = addMarkPreset([], 'Первый', draftOf());
    if (first.kind !== 'ok' || second.kind !== 'ok') throw new Error('набор отклонён');
    // Имя в ключ не уходит: разбор списка снимает повтор ключа, и два набора с одним
    // ключом дали бы один чип.
    expect(first.preset.id).not.toBe(second.preset.id);
    expect(first.preset.id).not.toBe('Первый');
  });

  it('без randomUUID ключ набора собирается из времени и случайности', () => {
    const own = globalThis.crypto;
    const now = Date.now;
    try {
      vi.stubGlobal('crypto', {} as Crypto);
      // Миллисекунда замораживается, иначе два вызова разошлись бы по времени и
      // снятая случайность осталась бы невидимой (гонка вместо признака).
      Date.now = () => 1700000000000;
      const id = newMarkPresetId();
      expect(id.startsWith('grp-')).toBe(true);
      expect(id.length).toBeGreaterThan('grp-1700000000000-'.length);
      expect(newMarkPresetId()).not.toBe(id);
    } finally {
      vi.unstubAllGlobals();
      Date.now = now;
      expect(globalThis.crypto).toBe(own);
    }
  });

  it('удаление снимает ровно один набор по ключу', () => {
    const list = [preset('a', 'Первый'), preset('b', 'Второй'), preset('c', 'Третий')];
    expect(removeMarkPreset(list, 'b').map((item) => item.id)).toEqual(['a', 'c']);
    expect(removeMarkPreset(list, 'нет-такого').map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(removeMarkPreset(list, 'a')).not.toBe(list);
  });
});
