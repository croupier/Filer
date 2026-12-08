import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conflict } from '../types';
import { Dialog } from './Dialog';
import { ConflictPanel } from './ConflictDialog';

/// Диалог конфликта уровня Total Commander (TC 2.2): панель обязана показать оба
/// объекта до записи, по умолчанию оставить занятое имя в покое, объяснить плохое
/// «новое имя» и отдать вызывающей стороне решение по каждой строке.

const mocks = vi.hoisted(() => ({ compareContents: vi.fn() }));

vi.mock('../lib/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/files')>();
  return { ...actual, compareContents: mocks.compareContents };
});

const conflict = (over: Partial<Conflict> = {}): Conflict => ({
  name: 'a.txt',
  source: '/tmp/src/a.txt',
  target: '/tmp/dst/a.txt',
  sourceIsDir: false,
  targetIsDir: false,
  sourceSize: 1024,
  sourceModified: 1_700_000_000_000,
  targetSize: 2_500_000,
  targetModified: 1_600_000_000_000,
  ...over,
});

const renderPanel = (conflicts: Conflict[] = [conflict()], extra: Record<string, unknown> = {}) => {
  const onApply = vi.fn();
  render(
    <ConflictPanel
      conflicts={conflicts}
      destination="/tmp/dst"
      onApply={onApply}
      onClose={vi.fn()}
      {...extra}
    />,
  );
  return onApply;
};

const row = (source: string) => document.querySelector(`[data-conflict-row="${source}"]`) as HTMLElement;
const modeButton = (source: string, mode: string) =>
  document.querySelector(`[data-conflict-row="${source}"] [data-conflict-mode="${mode}"]`) as HTMLButtonElement;
const nameField = (source: string) =>
  document.querySelector(`[data-conflict-name="${source}"]`) as HTMLInputElement;
const applyButton = () => document.querySelector('[data-conflict-apply]') as HTMLButtonElement;
const ruleButton = (rule: string) => document.querySelector(`[data-conflict-rule="${rule}"]`) as HTMLButtonElement;
const bulkLine = () => document.querySelector('[data-conflict-bulk-note]') as HTMLElement | null;
const allButton = (mode: string) => document.querySelector(`[data-conflict-all="${mode}"]`) as HTMLButtonElement;
const type = (source: string, value: string) =>
  fireEvent.change(nameField(source), { target: { value } });

/// Каталог без размеров: правила по размеру решают мимо него, и панель обязана
/// показать, что строка осталась с прежним выбором.
const dirRow = (name = 'sub'): Conflict => ({
  name,
  source: `/tmp/src/${name}`,
  target: `/tmp/dst/${name}`,
  sourceIsDir: true,
  targetIsDir: true,
  sourceSize: null,
  sourceModified: 2_000,
  targetSize: null,
  targetModified: 1_000,
});

beforeEach(() => {
  mocks.compareContents.mockReset();
});

describe('панель конфликта (TC 2.2)', () => {
  it('показывает размеры и время обеих сторон и не трогает занятое имя по умолчанию', () => {
    renderPanel();
    const line = row('/tmp/src/a.txt').textContent ?? '';
    expect(line).toContain('a.txt');
    expect(line).toContain('1.00 КиБ');
    expect(line).toContain('2.38 МиБ');
    expect(screen.getByText('пропустится: 1')).toBeInTheDocument();
    expect(screen.getByText('ни одно занятое имя не изменится')).toBeInTheDocument();
    // Шапка: приёмник назван, а счётчик стоит после двоеточия — иначе «1 имён
    // заняты» ломается на согласовании.
    expect(document.querySelector('p')?.textContent).toContain('Имена уже заняты в /tmp/dst: 1');
    expect(document.querySelector('[data-conflict-name="/tmp/src/a.txt"]')).toBeNull();
  });

  it('объединяет каталоги и не обещает побайтового сравнения там, где его нет', () => {
    renderPanel([conflict({ sourceIsDir: true, targetIsDir: true, sourceSize: null, targetSize: null })]);
    expect(modeButton('/tmp/src/a.txt', 'overwrite').textContent).toBe('Объединить');
    expect(screen.getByText('означает объединение', { exact: false })).toBeInTheDocument();
    expect(document.querySelector('[data-conflict-compare]')).toBeNull();
    expect(row('/tmp/src/a.txt').textContent).toContain('—');
  });

  it('не даёт сравнивать удалённую пару: у неё нет локального содержимого', () => {
    renderPanel([conflict({ source: 'mac:/tmp/a.txt', target: '/tmp/dst/a.txt' })]);
    expect(document.querySelector('[data-conflict-compare]')).toBeNull();
  });

  it('кнопка сравнения выносит вердикт утилиты ОС, не пересказывая вывод', async () => {
    mocks.compareContents.mockResolvedValue({ equal: true, leftSize: 1024, rightSize: 1024, tool: 'cmp' });
    renderPanel();
    fireEvent.click(document.querySelector('[data-conflict-compare="/tmp/src/a.txt"]') as HTMLElement);
    await waitFor(() => expect(mocks.compareContents).toHaveBeenCalledWith('/tmp/src/a.txt', '/tmp/dst/a.txt'));
    await waitFor(() =>
      expect(row('/tmp/src/a.txt').textContent).toContain('содержимое совпадает (cmp)'),
    );
  });

  it('сообщает о различии и о недоступности сравнения, а не молчит', async () => {
    mocks.compareContents.mockResolvedValueOnce({
      equal: false,
      leftSize: 1024,
      rightSize: 4096,
      tool: 'fc.exe',
    });
    renderPanel([conflict(), conflict({ name: 'b.txt', source: '/tmp/src/b.txt', target: '/tmp/dst/b.txt' })]);
    mocks.compareContents.mockRejectedValueOnce(new Error('В демо-режиме сравнение содержимого недоступно'));

    fireEvent.click(document.querySelector('[data-conflict-compare="/tmp/src/a.txt"]') as HTMLElement);
    await waitFor(() =>
      expect(row('/tmp/src/a.txt').textContent).toContain('различается: 1.00 КиБ против 4.00 КиБ (fc.exe)'),
    );

    fireEvent.click(document.querySelector('[data-conflict-compare="/tmp/src/b.txt"]') as HTMLElement);
    await waitFor(() =>
      expect(row('/tmp/src/b.txt').textContent).toContain('сравнение содержимого недоступно'),
    );
  });

  it('«заменить более старые» решает по времени правки и оставляет строки без дат', () => {
    renderPanel([
      conflict(),
      conflict({
        name: 'newer.txt',
        source: '/tmp/src/newer.txt',
        target: '/tmp/dst/newer.txt',
        sourceModified: 1_000,
        targetModified: 9_000,
      }),
      conflict({
        name: 'blind.txt',
        source: '/tmp/src/blind.txt',
        target: '/tmp/dst/blind.txt',
        sourceModified: null,
        targetModified: null,
      }),
    ]);
    // Строка без обоих времён остаётся как была: у диалога нет права
    // догадываться, какой объект новее.
    fireEvent.click(modeButton('/tmp/src/blind.txt', 'overwrite'));
    fireEvent.click(ruleButton('older'));
    expect(modeButton('/tmp/src/a.txt', 'overwrite').className).toContain('border-red-400');
    expect(modeButton('/tmp/src/newer.txt', 'skip').className).toContain('border-blue-400');
    expect(modeButton('/tmp/src/blind.txt', 'overwrite').className).toContain('border-red-400');
    expect(screen.getByText('заменится: 2')).toBeInTheDocument();
  });

  it('блокирует применение при плохом имени и объясняет причину', () => {
    renderPanel([conflict(), conflict({ name: 'b.txt', source: '/tmp/src/b.txt', target: '/tmp/dst/b.txt' })]);
    fireEvent.click(modeButton('/tmp/src/a.txt', 'rename'));
    fireEvent.click(modeButton('/tmp/src/b.txt', 'rename'));

    type('/tmp/src/a.txt', 'sub/out.txt');
    expect(document.querySelector('[data-conflict-error="/tmp/src/a.txt"]')?.textContent).toContain(
      'имя не должно содержать путь',
    );
    type('/tmp/src/a.txt', '   ');
    expect(document.querySelector('[data-conflict-error="/tmp/src/a.txt"]')?.textContent).toContain('имя пустое');
    type('/tmp/src/a.txt', '..');
    expect(document.querySelector('[data-conflict-error="/tmp/src/a.txt"]')?.textContent).toContain(
      'нельзя ссылаться на каталог',
    );

    // Две строки не могут получить одно имя: второй объект затёр бы первый.
    type('/tmp/src/a.txt', 'отчёт.txt');
    type('/tmp/src/b.txt', 'Отчёт.TXT');
    expect(document.querySelector('[data-conflict-error="/tmp/src/b.txt"]')?.textContent).toContain(
      'имя уже отдано объекту «a.txt»',
    );
    expect(screen.getByText('ошибок в именах: 1')).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();
  });

  it('не отдаёт новому имени занятое в приёмнике имя', () => {
    renderPanel([
      conflict(),
      conflict({ name: 'b.txt', source: '/tmp/src/b.txt', target: '/tmp/dst/b.txt' }),
    ]);
    fireEvent.click(modeButton('/tmp/src/a.txt', 'rename'));
    // Своё прежнее имя = та же занятая строка: публикация с no-clobber молча
    // пропустила бы объект, и пользователь увидел бы «не скопировано» без причины.
    type('/tmp/src/a.txt', 'a.txt');
    expect(document.querySelector('[data-conflict-error="/tmp/src/a.txt"]')?.textContent).toContain(
      'имя «a.txt» уже занято в приёмнике',
    );
    type('/tmp/src/a.txt', 'b.txt');
    expect(document.querySelector('[data-conflict-error="/tmp/src/a.txt"]')?.textContent).toContain(
      'имя «b.txt» уже занято в приёмнике',
    );
    expect(applyButton()).toBeDisabled();
  });

  it('отдаёт вызывающей стороне решение по каждой строке, имя — обрезанным', () => {
    const onApply = renderPanel([
      conflict(),
      conflict({ name: 'b.txt', source: '/tmp/src/b.txt', target: '/tmp/dst/b.txt' }),
      conflict({ name: 'c.txt', source: '/tmp/src/c.txt', target: '/tmp/dst/c.txt' }),
    ]);
    fireEvent.click(modeButton('/tmp/src/a.txt', 'overwrite'));
    fireEvent.click(modeButton('/tmp/src/b.txt', 'rename'));
    type('/tmp/src/b.txt', '  второй.txt  ');
    fireEvent.click(applyButton());
    expect(onApply).toHaveBeenCalledWith([
      { source: '/tmp/src/a.txt', action: 'overwrite' },
      { source: '/tmp/src/b.txt', action: 'rename', name: 'второй.txt' },
      { source: '/tmp/src/c.txt', action: 'skip' },
    ]);
  });

  it('предлагает имя по образцу TC и поднимает счётчик, если оно занято другой строкой', () => {
    renderPanel([
      conflict(),
      conflict({ name: 'a (1).txt', source: '/tmp/src/a-1.txt', target: '/tmp/dst/a (1).txt' }),
    ]);
    fireEvent.click(modeButton('/tmp/src/a.txt', 'rename'));
    expect(nameField('/tmp/src/a.txt').value).toBe('a (2).txt');
  });

  it('живёт в диалоге без общего подвала: кнопки принадлежат панели', () => {
    const onApply = vi.fn();
    render(
      <Dialog
        request={{ kind: 'conflict', title: 'Имена уже заняты · 1', destination: '/tmp/dst', conflicts: [conflict()], onApply }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('button', { name: 'Отмена' })).toHaveLength(1);
    expect(document.querySelector('[data-conflict-apply]')).not.toBeNull();
  });
});

describe('массовые правила в панели конфликта', () => {
  it('строка правила появляется под кнопками только после применения правила', () => {
    renderPanel();
    expect(bulkLine()).toBeNull();
    fireEvent.click(ruleButton('older'));
    expect(bulkLine()?.textContent).toContain('правило «Заменить более старые»');
    expect(bulkLine()?.textContent).toContain('строк с решением: 1 из 1');
  });

  it('правило с равными заменяет пару с одинаковым временем, обычное пропускает', () => {
    renderPanel([conflict({ sourceModified: 1_500, targetModified: 1_500 })]);
    fireEvent.click(ruleButton('older'));
    expect(modeButton('/tmp/src/a.txt', 'skip').className).toContain('border-blue-400');
    expect(bulkLine()?.textContent).toContain('равных по времени: 1, они пропустятся');
    fireEvent.click(ruleButton('olderSame'));
    expect(modeButton('/tmp/src/a.txt', 'overwrite').className).toContain('border-red-400');
    expect(bulkLine()?.textContent).toContain('равных по времени: 1, они заменятся');
  });

  it('правило по размеру игнорирует время правки той же пары', () => {
    renderPanel([
      conflict({ sourceSize: 512, sourceModified: 2_000, targetSize: 4_096, targetModified: 1_000 }),
    ]);
    fireEvent.click(ruleButton('larger'));
    expect(modeButton('/tmp/src/a.txt', 'skip').className).toContain('border-blue-400');
    expect(screen.getByText('пропустится: 1')).toBeInTheDocument();
    expect(bulkLine()?.textContent).toContain('правило «Заменить, если источник больше»');
  });

  it('строка без размера остаётся с прежним выбором и называется в итоге правила', () => {
    renderPanel([conflict(), dirRow()]);
    // Источник тоньше приёмника: правило по размеру решает файл и проходит мимо
    // каталога без размеров, поэтому каталог остаётся с решением по умолчанию.
    fireEvent.click(ruleButton('smaller'));
    expect(modeButton('/tmp/src/sub', 'skip').className).toContain('border-blue-400');
    expect(bulkLine()?.textContent).toContain('без решения: 1 — нет размера хотя бы у одной стороны');
    expect(screen.getByText('заменится: 1')).toBeInTheDocument();
    expect(screen.getByText('пропустится: 1')).toBeInTheDocument();
    // Та же клавиша после «перезаписать всё» оставляет каталог заменённым: слепая
    // строка наследует прежний выбор, а не получает решение правила.
    fireEvent.click(allButton('overwrite'));
    fireEvent.click(ruleButton('smaller'));
    expect(modeButton('/tmp/src/sub', 'overwrite').className).toContain('border-red-400');
    expect(screen.getByText('заменится: 2')).toBeInTheDocument();
    expect(bulkLine()?.textContent).toContain('без решения: 1 — нет размера хотя бы у одной стороны');
  });

  it('ручной выбор строки и кнопка пропустить всё снимают строку правила', () => {
    renderPanel();
    fireEvent.click(ruleButton('older'));
    expect(bulkLine()).not.toBeNull();
    fireEvent.click(modeButton('/tmp/src/a.txt', 'rename'));
    expect(bulkLine()).toBeNull();
    fireEvent.click(ruleButton('older'));
    expect(bulkLine()).not.toBeNull();
    fireEvent.click(allButton('skip'));
    expect(bulkLine()).toBeNull();
  });

  it('правило по размеру глухо, когда ни у одной пары нет размера', () => {
    renderPanel([dirRow()]);
    expect(ruleButton('older').textContent).toBe('Заменить более старые');
    expect(ruleButton('olderSame').textContent).toBe('Заменить более старые и равные');
    expect(ruleButton('larger').textContent).toBe('Заменить, если источник больше');
    expect(ruleButton('smaller').textContent).toBe('Заменить, если источник меньше');
    expect(ruleButton('larger')).toBeDisabled();
    expect(ruleButton('smaller')).toBeDisabled();
    expect(ruleButton('larger').title).toBe('Нечем решать: нет размера хотя бы у одной стороны');
    expect(ruleButton('older')).not.toBeDisabled();
    expect(ruleButton('older').title).toBe('Сравнит время правки: строк с решением 1 из 1');
    fireEvent.click(ruleButton('larger'));
    expect(bulkLine()).toBeNull();
  });

  it('применить после правила отдаёт решения и по строкам без данных', () => {
    const onApply = renderPanel([conflict(), dirRow()]);
    fireEvent.click(ruleButton('smaller'));
    fireEvent.click(applyButton());
    expect(onApply).toHaveBeenCalledWith([
      { source: '/tmp/src/a.txt', action: 'overwrite' },
      { source: '/tmp/src/sub', action: 'skip' },
    ]);
  });
});
