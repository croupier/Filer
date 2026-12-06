import { describe, expect, it } from 'vitest';
import { COMMAND_HISTORY_LIMIT, dropHistory, historyRows, pushHistory, stepHistory } from './cmdHistory';

describe('история строки панели: список и окно (TC 3.7, #255 (а))', () => {
  it('потолок назван литералом, а не сравнением с константой', () => {
    // Литерал обязателен: перенос значения в другую константу или файл не должен
    // оставаться незамеченным (урок Этапа 146).
    expect(COMMAND_HISTORY_LIMIT).toBe(50);
  });

  it('пустая строка в историю не попадает', () => {
    // Пустой ENTER запускает объект под курсором, и как recalled-команда он
    // бесполезен, а место в списке занимает.
    expect(pushHistory([], '')).toEqual([]);
    expect(pushHistory(['dir'], '   ')).toEqual(['dir']);
  });

  it('запись нормализуется и становится в конец', () => {
    expect(pushHistory(['dir'], '  cd ..  ')).toEqual(['dir', 'cd ..']);
  });

  it('исходный список не меняется на месте', () => {
    // React сравнивает ссылки: правка исходного массива не перерисовала бы панель,
    // и вторая команда того же тика увидела бы уже испорченный список.
    const base = ['dir'];
    const next = pushHistory(base, 'echo');
    expect(base).toEqual(['dir']);
    expect(next).not.toBe(base);
  });

  it('повтор подряд схлопнут, повтор не подряд сохранён', () => {
    // `cd ..` дважды — одно действие; `git status` до и после правки — два разных.
    expect(pushHistory(['dir', 'echo a'], 'echo a')).toEqual(['dir', 'echo a']);
    expect(pushHistory(['echo a', 'dir'], 'echo a')).toEqual(['echo a', 'dir', 'echo a']);
  });

  it('за потолка вытесняется самая старая запись', () => {
    const base = Array.from({ length: COMMAND_HISTORY_LIMIT }, (_, i) => `cmd ${i}`);
    const next = pushHistory(base, 'cmd fresh');
    expect(next).toHaveLength(50);
    expect(next[0]).toBe('cmd 1');
    expect(next[49]).toBe('cmd fresh');
  });

  it('пустая история оставляет стрелке нативное поведение', () => {
    expect(stepHistory([], null, -1)).toBeNull();
    expect(stepHistory([], 0, 1)).toBeNull();
  });

  it('стрелка вверх начинается с самой свежей записи', () => {
    const history = ['первая', 'вторая', 'третья'];
    expect(stepHistory(history, null, -1)).toEqual({ at: 2, value: 'третья' });
    expect(stepHistory(history, 2, -1)).toEqual({ at: 1, value: 'вторая' });
    expect(stepHistory(history, 1, -1)).toEqual({ at: 0, value: 'первая' });
  });

  it('стрелка вверх упорается в самую старую запись', () => {
    // Иначе навигация «проваливается» за начало, и пользователь видит пустое поле
    // там, где история ещё есть.
    expect(stepHistory(['a', 'b'], 0, -1)).toEqual({ at: 0, value: 'a' });
  });

  it('стрелка вниз идёт к более свежим и выходит из навигации', () => {
    const history = ['a', 'b', 'c'];
    expect(stepHistory(history, 0, 1)).toEqual({ at: 1, value: 'b' });
    expect(stepHistory(history, 1, 1)).toEqual({ at: 2, value: 'c' });
    expect(stepHistory(history, 2, 1)).toEqual({ at: null, value: '' });
  });

  it('стрелка вниз без навигации остаётся нативной', () => {
    // Иначе она стирала бы набранное, когда пользователь просто двигает каретку.
    expect(stepHistory(['a', 'b'], null, 1)).toBeNull();
  });

  it('индекс за пределами списка не вычитывается из истории', () => {
    // История укоротилась (шаг 2 убирает строки), а навигация помит старый индекс:
    // обращение дало бы undefined и поле показало бы «undefined» как команду.
    expect(stepHistory(['a'], 5, -1)).toEqual({ at: 0, value: 'a' });
    expect(stepHistory(['a'], 5, 1)).toEqual({ at: null, value: '' });
  });

  it('окно перечисляет строки от свежих к старым с хронологическим индексом', () => {
    // Индексы остаются от исходного списка: `Shift+Del` снимает запись по нему, а
    // не по позиции в перевёрнутом окне.
    expect(historyRows(['a', 'b', 'c'])).toEqual([
      { line: 'c', at: 2 },
      { line: 'b', at: 1 },
      { line: 'a', at: 0 },
    ]);
  });

  it('пустая история даёт окну пустой список', () => {
    expect(historyRows([])).toEqual([]);
  });

  it('окно отдаёт копии повторов раздельно', () => {
    // Дубликаты не подряд — разные строки списка, и ключи React обязаны
    // различаться: одинаковый ключ на двух строках роняет список в предупреждение
    // и делает курсор неуверенным.
    const rows = historyRows(['git status', 'dir', 'git status']);
    expect(rows.map((row) => row.at)).toEqual([2, 1, 0]);
    expect(new Set(rows.map((row) => row.at)).size).toBe(3);
  });

  it('Shift+Del снимает ровно строку под индексом', () => {
    expect(dropHistory(['a', 'b', 'c'], 1)).toEqual(['a', 'c']);
  });

  it('Shift+Del на повторе снимает одну копию', () => {
    // У донора список показывает историю вызовов, а не множество: убрать одну
    // строку — значит оставить вторую на её месте.
    expect(dropHistory(['git status', 'dir', 'git status'], 2)).toEqual(['git status', 'dir']);
  });

  it('индекс вне списка ничего не убирает', () => {
    // Курсор окна мог устареть: потолок истории снял запись, пока окно открыто.
    expect(dropHistory(['a', 'b'], 5)).toEqual(['a', 'b']);
    expect(dropHistory(['a', 'b'], -1)).toEqual(['a', 'b']);
    expect(dropHistory([], 0)).toEqual([]);
  });

  it('список после Shift+Del — новая версия, а не правка на месте', () => {
    // React сверяет ссылки: правка исходного массива оставила бы панель со
    // старым числом записей.
    const source = ['a', 'b', 'c'];
    const next = dropHistory(source, 0);
    expect(source).toEqual(['a', 'b', 'c']);
    expect(next).not.toBe(source);
  });
});
