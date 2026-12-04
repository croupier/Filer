import { describe, expect, it } from 'vitest';
import { matchesName, parseQuery } from './matcher';

const hits = (names: string[], query: string) =>
  names.filter((name) => matchesName(name, parseQuery(query)));

const NAMES = [
  'README.md',
  'main.rs',
  'main.rs.bak',
  'img1.png',
  'img12.png',
  'part2.log',
  'partA.log',
  'годовой отчёт 2026.DOCX',
  'a[b',
];

/// Тот же набор ожиданий, что в `src-tauri/src/matcher.rs`: демо-режим обязан
/// находить ровно то же, что бэкенд, иначе проверка интерфейса расходится с приложением.
describe('маска в строке поиска', () => {
  it('оставляет пустой запрос без фильтра', () => {
    expect(parseQuery('')).toEqual([]);
    expect(parseQuery('   ')).toEqual([]);
    expect(parseQuery(' ;; ')).toEqual([]);
    expect(hits(NAMES, '')).toHaveLength(NAMES.length);
  });

  it('звёздочка находит всё', () => {
    expect(hits(NAMES, '*')).toEqual(NAMES);
  });

  it('обычный запрос остаётся подстрокой без учёта регистра', () => {
    expect(hits(NAMES, 'READ')).toEqual(['README.md']);
    expect(hits(NAMES, ' ОТЧЁТ ')).toEqual(['годовой отчёт 2026.DOCX']);
  });

  it('маска покрывает имя целиком', () => {
    expect(hits(NAMES, '*.rs')).toEqual(['main.rs']);
    expect(hits(NAMES, 'main.rs*')).toEqual(['main.rs', 'main.rs.bak']);
  });

  it('регистр снимается и в кириллице, но маска привязана к началу имени', () => {
    expect(hits(NAMES, 'ГОДОВОЙ*.DOCX')).toEqual(['годовой отчёт 2026.DOCX']);
    expect(hits(NAMES, 'ОТЧЁТ*.DOCX')).toEqual([]);
  });

  it('вопрос и классы ведут себя как fnmatch', () => {
    expect(hits(NAMES, 'img?.png')).toEqual(['img1.png']);
    expect(hits(NAMES, 'part[0-9].log')).toEqual(['part2.log']);
    expect(hits(NAMES, 'part[!0-9].log')).toEqual(['partA.log']);
  });

  it('точка в запросе без маски не становится любым символом', () => {
    expect(hits(NAMES, 'n.rs.b')).toEqual(['main.rs.bak']);
    expect(hits(NAMES, 'a[b')).toEqual(['a[b']);
    expect(hits(NAMES, 'a?b')).toEqual(['a[b']);
  });

  it('точка с запятой перечисляет маски', () => {
    expect(hits(NAMES, '*.png;*.docx')).toEqual(['img1.png', 'img12.png', 'годовой отчёт 2026.DOCX']);
  });

  it('маска с ! исключает имена, как в бэкенде', () => {
    // Только исключение: остаётся всё остальное.
    expect(hits(NAMES, '!*.md')).toEqual(NAMES.filter((name) => name !== 'README.md'));
    // Исключение сильнее включения: `*.rs; !main.rs.bak` оставляет main.rs.
    expect(hits(NAMES, 'main.rs*; !main.rs.bak')).toEqual(['main.rs']);
    expect(hits(NAMES, '*.log; !partA.log')).toEqual(['part2.log']);
  });

  it('одиночная ! без маски не становится фильтром', () => {
    expect(parseQuery('!')).toEqual([]);
    expect(parseQuery(' ! ; ; ')).toEqual([]);
    expect(hits(NAMES, '!')).toHaveLength(NAMES.length);
  });
});
