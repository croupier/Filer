import { describe, expect, it } from 'vitest';
import {
  SIZE_UNITS,
  dirExcluded,
  draftToFilter,
  draftToRequest,
  emptyDraft,
  emptySearchFilter,
  excludePatterns,
  filterChips,
  type FilterProbe,
  hitPassesFilter,
  isFilterEmpty,
  parseDate,
  parseSize,
  requestToDraft,
  sizeUnitBytes,
  splitSize,
} from './searchFilter';

describe('parseSize', () => {
  it('считает запятую дробным разделителем и множит на единицу', () => {
    expect(parseSize('1,5', 'gib')).toBe(1610612736);
    expect(parseSize(' 10 ', 'kib')).toBe(10240);
    expect(parseSize('7', 'b')).toBe(7);
  });

  it('пустое, отрицательное и нечислое значение означает «не ограничивать»', () => {
    expect(parseSize('', 'mib')).toBeNull();
    expect(parseSize('-1', 'mib')).toBeNull();
    expect(parseSize('пара', 'mib')).toBeNull();
  });
});

describe('parseDate', () => {
  it('нижняя граница — полночь, верхняя включает сутки целиком', () => {
    const from = parseDate('2020-01-01', false);
    const to = parseDate('2020-01-01', true);
    expect(from).not.toBeNull();
    expect(to).not.toBeNull();
    expect((to as number) - (from as number)).toBe(24 * 60 * 60 * 1000 - 1);
    expect(new Date(to as number).getHours()).toBe(23);
  });

  it('строка не в формате даты не превращается в границу', () => {
    expect(parseDate('', true)).toBeNull();
    expect(parseDate('01.01.2020', true)).toBeNull();
    expect(parseDate('2020-1-1', true)).toBeNull();
  });
});

describe('splitSize', () => {
  it('выбирает единицу по величине и убирает хвостовые нули', () => {
    expect(splitSize(2 * 1024 * 1024 * 1024)).toEqual({ text: '2', unit: 'gib' });
    expect(splitSize(1536 * 1024 * 1024)).toEqual({ text: '1.5', unit: 'gib' });
    expect(splitSize(512 * 1024)).toEqual({ text: '512', unit: 'kib' });
    expect(splitSize(900)).toEqual({ text: '900', unit: 'b' });
  });

  it('единицы покрывают заявленные множители', () => {
    expect(SIZE_UNITS.map((unit) => sizeUnitBytes(unit.id))).toEqual([1, 1024, 1024 ** 2, 1024 ** 3]);
  });
});

describe('draftToFilter', () => {
  it('три состояния атрибута становятся null/true/false', () => {
    const draft = { ...emptyDraft(['/tmp'], true), hidden: 'yes', system: 'no', readOnly: 'any' } as const;
    const filter = draftToFilter(draft);
    expect(filter.attributes).toEqual({ hidden: true, system: false, readOnly: null });
  });

  it('список исключений режется по точкам с запятой и теряет пустые части', () => {
    const draft = { ...emptyDraft(['/tmp'], true), excludeDirs: ' node_modules ;; .git; ' } as const;
    expect(draftToFilter(draft).excludeDirs).toEqual(['node_modules', '.git']);
  });

  it('пустой черновик не задаёт ни одного ограничения', () => {
    expect(isFilterEmpty(draftToFilter(emptyDraft(['/tmp'], true)))).toBe(true);
    expect(isFilterEmpty(emptySearchFilter())).toBe(true);
  });
});

describe('draftToRequest', () => {
  it('убирает незаполненные строки каталогов и обрезает пробелы в маске', () => {
    const draft = { ...emptyDraft(['/tmp/left', '  ', ' /tmp/right '], true), query: '  *.log ;  ' } as const;
    expect(draftToRequest(draft).roots).toEqual(['/tmp/left', '/tmp/right']);
    expect(draftToRequest(draft).query).toBe('*.log ;');
  });
});

describe('filterChips', () => {
  it('описывает каждое ограничение отдельной подписью', () => {
    const chips = filterChips({
      ...emptySearchFilter(),
      kind: 'dirs',
      emptyDirsOnly: true,
      minSize: 1024,
      maxSize: 3 * 1024 * 1024,
      modifiedAfter: parseDate('2020-01-01', false) as number,
      modifiedBefore: parseDate('2024-12-31', true) as number,
      excludeDirs: ['target'],
      attributes: { hidden: false, system: null, readOnly: true },
    });
    expect(chips).toEqual([
      'только каталоги',
      'пустые каталоги',
      'размер ≥ 1 КиБ',
      'размер ≤ 3 МиБ',
      'изменён с 2020-01-01',
      'изменён до 2024-12-31',
      'скрытый: нет',
      'только для чтения: да',
      'кроме target',
    ]);
  });

  it('без ограничений не оставляет подписей', () => {
    expect(filterChips(emptySearchFilter())).toEqual([]);
  });
});

describe('requestToDraft', () => {
  it('круг через запрос и обратно даёт те же ограничения', () => {
    const draft = {
      ...emptyDraft(['/tmp/left', '/tmp/right'], false),
      query: '*.rs',
      kind: 'files' as const,
      minSize: '2',
      maxSize: '512',
      sizeUnit: 'gib' as const,
      modifiedAfter: '2020-01-01',
      modifiedBefore: '2024-12-31',
      emptyDirsOnly: false,
      excludeDirs: 'target; .git',
      hidden: 'no' as const,
      system: 'any' as const,
      readOnly: 'yes' as const,
      showHidden: false,
    };
    const request = draftToRequest(draft);
    const restored = requestToDraft(request, []);
    expect(restored.roots).toEqual(['/tmp/left', '/tmp/right']);
    expect(restored.query).toBe('*.rs');
    expect(restored.excludeDirs).toBe('target; .git');
    expect(restored.hidden).toBe('no');
    expect(restored.readOnly).toBe('yes');
    expect(restored.modifiedAfter).toBe('2020-01-01');
    expect(restored.modifiedBefore).toBe('2024-12-31');
    expect(draftToFilter(restored)).toEqual(request.filter);
  });

  it('пустые каталоги в запросе заменяются текущим каталогом панели', () => {
    const request = { ...draftToRequest({ ...emptyDraft(['  '], true) }), roots: [] };
    expect(requestToDraft(request, ['/tmp/home']).roots).toEqual(['/tmp/home']);
  });
});

// Зеркало `search::passes_filter`: порядок условий и смысл «нет метаданных»
// проверяются здесь так же, как в Rust-тестах, иначе превью и собранное
// приложение расходятся именно там, где пользователь сравнивает списки.
const BOUNDARY = 1_700_000_000_000;

const probe = (over: Partial<FilterProbe> = {}): FilterProbe => ({
  isDir: false,
  size: 1024 * 1024,
  modified: BOUNDARY + 1,
  hidden: false,
  system: false,
  readOnly: false,
  empty: null,
  ...over,
});

const dirProbe = (over: Partial<FilterProbe> = {}): FilterProbe =>
  probe({ isDir: true, size: null, ...over });

describe('hitPassesFilter', () => {
  it('без ограничений проходит любой объект', () => {
    expect(hitPassesFilter(probe(), emptySearchFilter())).toBe(true);
    expect(hitPassesFilter(dirProbe(), emptySearchFilter())).toBe(true);
  });

  it('тип отделяет файлы от каталогов', () => {
    expect(hitPassesFilter(dirProbe(), { ...emptySearchFilter(), kind: 'files' })).toBe(false);
    expect(hitPassesFilter(probe(), { ...emptySearchFilter(), kind: 'files' })).toBe(true);
    expect(hitPassesFilter(probe(), { ...emptySearchFilter(), kind: 'dirs' })).toBe(false);
    expect(hitPassesFilter(dirProbe(), { ...emptySearchFilter(), kind: 'dirs' })).toBe(true);
  });

  it('размер касается файлов, каталог остаётся вне окна', () => {
    expect(hitPassesFilter(probe({ size: 1024 }), { ...emptySearchFilter(), minSize: 1024 ** 2 })).toBe(false);
    expect(hitPassesFilter(probe({ size: 1024 ** 3 }), { ...emptySearchFilter(), minSize: 1024 ** 2 })).toBe(true);
    expect(hitPassesFilter(probe({ size: 1024 ** 3 }), { ...emptySearchFilter(), maxSize: 1024 ** 2 })).toBe(false);
    expect(hitPassesFilter(dirProbe(), { ...emptySearchFilter(), minSize: 1024 ** 3 })).toBe(true);
    expect(hitPassesFilter(dirProbe(), { ...emptySearchFilter(), maxSize: 0 })).toBe(true);
  });

  it('дата сравнивается с меткой правки, границы включительны', () => {
    expect(hitPassesFilter(probe({ modified: BOUNDARY }), { ...emptySearchFilter(), modifiedAfter: BOUNDARY })).toBe(true);
    expect(hitPassesFilter(probe({ modified: BOUNDARY - 1 }), { ...emptySearchFilter(), modifiedAfter: BOUNDARY })).toBe(false);
    expect(hitPassesFilter(probe({ modified: BOUNDARY }), { ...emptySearchFilter(), modifiedBefore: BOUNDARY })).toBe(true);
    expect(hitPassesFilter(probe({ modified: BOUNDARY + 1 }), { ...emptySearchFilter(), modifiedBefore: BOUNDARY })).toBe(false);
    // Каталог вне действия поля даты: `len()` и `modified()` каталога — не сумма
    // содержимого, поэтому «с 2020 года» не должен вычищать ветки.
    expect(hitPassesFilter(dirProbe({ modified: BOUNDARY - 1 }), { ...emptySearchFilter(), modifiedAfter: BOUNDARY })).toBe(true);
  });

  it('пустые каталоги: только ветки с прочитанным пустым содержимым', () => {
    const filter = { ...emptySearchFilter(), emptyDirsOnly: true };
    expect(hitPassesFilter(dirProbe({ empty: true }), filter)).toBe(true);
    expect(hitPassesFilter(dirProbe({ empty: false }), filter)).toBe(false);
    expect(hitPassesFilter(dirProbe({ empty: null }), filter)).toBe(false);
    expect(hitPassesFilter(probe({ empty: true }), filter)).toBe(false);
  });

  it('атрибуты — три состояния, «не проверять» пропускает всё', () => {
    expect(hitPassesFilter(probe({ readOnly: true }), {
      ...emptySearchFilter(),
      attributes: { hidden: null, system: null, readOnly: true },
    })).toBe(true);
    expect(hitPassesFilter(probe({ readOnly: false }), {
      ...emptySearchFilter(),
      attributes: { hidden: null, system: null, readOnly: true },
    })).toBe(false);
    expect(hitPassesFilter(probe({ hidden: true }), {
      ...emptySearchFilter(),
      attributes: { hidden: false, system: null, readOnly: null },
    })).toBe(false);
    // «Системные: да» вне Windows не находит ничего — как `is_system` в Rust.
    expect(hitPassesFilter(probe({ system: false }), {
      ...emptySearchFilter(),
      attributes: { hidden: null, system: true, readOnly: null },
    })).toBe(false);
  });

  it('отсутствующие метаданные отбрасывают строку, а не пропускают её', () => {
    expect(hitPassesFilter(probe({ size: null }), { ...emptySearchFilter(), minSize: 1 })).toBe(false);
    expect(hitPassesFilter(probe({ size: null }), { ...emptySearchFilter(), maxSize: 10 })).toBe(false);
    expect(hitPassesFilter(probe({ modified: null }), { ...emptySearchFilter(), modifiedAfter: BOUNDARY })).toBe(false);
    expect(hitPassesFilter(probe({ hidden: null }), {
      ...emptySearchFilter(),
      attributes: { hidden: true, system: null, readOnly: null },
    })).toBe(false);
    // Без запроса к атрибутам неизвестность не мешает: имена и тип известны.
    expect(hitPassesFilter(probe({ hidden: null }), { ...emptySearchFilter(), kind: 'files' })).toBe(true);
  });
});

describe('исключающие маски каталогов', () => {
  it('одна маска режет ветку по имени на любой глубине без учёта регистра', () => {
    const masks = excludePatterns(['node_modules', 'VEN*']);
    expect(dirExcluded('node_modules', masks)).toBe(true);
    expect(dirExcluded('Vendor', masks)).toBe(true);
    expect(dirExcluded('src', masks)).toBe(false);
    // Маска сравнивается с именем листка, а не с путём: `vendor/pkg` не отрежет
    // вложенный `pkg` — ровно как в нативном обходе.
    expect(dirExcluded('pkg', excludePatterns(['vendor/pkg']))).toBe(false);
  });

  it('без масок не отсекается ничего, а отрицание внутри исключения молчит', () => {
    expect(dirExcluded('src', excludePatterns([]))).toBe(false);
    expect(dirExcluded('src', excludePatterns(['  ']))).toBe(false);
    expect(dirExcluded('src', excludePatterns(['!src']))).toBe(false);
  });
});
