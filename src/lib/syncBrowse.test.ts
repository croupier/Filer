import { describe, expect, it } from 'vitest';
import {
  browseRefusal,
  browseStep,
  mirroredBrowsePath,
  parentBrowsePath,
  sameBrowsePath,
} from './syncBrowse';

describe('шаг навигации панели (WINSCP 1.9)', () => {
  it('считает один и тот же каталог равным независимо от хвостового разделителя', () => {
    expect(sameBrowsePath('/tmp/src', '/tmp/src/')).toBe(true);
    expect(sameBrowsePath('C:\\tmp\\', 'C:\\tmp')).toBe(true);
    expect(sameBrowsePath('macmini:/tmp', 'macmini:/tmp/')).toBe(true);
    expect(sameBrowsePath('/tmp/src', '/tmp/dst')).toBe(false);
    expect(sameBrowsePath('', '/')).toBe(false);
    // Потолок обязана оставаться каталогом: пустой путь — «каталога нет», а `/` и `хост:/`
    // открытые корни. Без этого отказ «во второй панели не открыт каталог» сливается с
    // отказом на потолке, а эхо корня заглушалось бы пустой стороной.
    expect(sameBrowsePath('', '   ')).toBe(true);
    expect(sameBrowsePath('/', '//')).toBe(true);
    expect(sameBrowsePath('C:\\', 'C:/')).toBe(true);
    expect(sameBrowsePath('macmini:/', 'macmini:')).toBe(false);
  });

  it('называет родителя для POSIX, диска Windows, удалённого пути и шары UNC', () => {
    expect(parentBrowsePath('/tmp/src/deep')).toBe('/tmp/src');
    expect(parentBrowsePath('/tmp')).toBe('/');
    expect(parentBrowsePath('C:\\Users\\Demo\\src')).toBe('C:\\Users\\Demo');
    expect(parentBrowsePath('C:\\Users')).toBe('C:\\');
    expect(parentBrowsePath('macmini:/tmp/src')).toBe('macmini:/tmp');
    expect(parentBrowsePath('macmini:/tmp')).toBe('macmini:/');
    expect(parentBrowsePath('\\\\server\\share\\src')).toBe('\\\\server\\share');
  });

  it('оставляет без родителя пустой путь и все четыре потолка', () => {
    expect(parentBrowsePath('')).toBeNull();
    expect(parentBrowsePath('   ')).toBeNull();
    expect(parentBrowsePath('/')).toBeNull();
    expect(parentBrowsePath('C:\\')).toBeNull();
    expect(parentBrowsePath('\\\\server\\share')).toBeNull();
    expect(parentBrowsePath('macmini:/')).toBeNull();
    // Голый вход `хост:` — домашний каталог, а не корень: его родитель знает только сервер.
    expect(parentBrowsePath('macmini:')).toBeNull();
  });

  it('различает вход и подъём, выбирая имя из целевого пути', () => {
    expect(browseStep('/tmp/src', '/tmp/src/deep')).toEqual({ kind: 'enter', name: 'deep' });
    expect(browseStep('C:\\Users\\Demo', 'C:\\Users\\Demo\\src')).toEqual({ kind: 'enter', name: 'src' });
    expect(browseStep('macmini:/tmp', 'macmini:/tmp/src')).toEqual({ kind: 'enter', name: 'src' });
    expect(browseStep('/tmp', '/tmp/src')).toEqual({ kind: 'enter', name: 'src' });
    expect(browseStep('/tmp/src', '/tmp/src/')).toEqual({ kind: 'stay' });
    expect(browseStep('/tmp/src', '/tmp')).toEqual({ kind: 'up' });
    expect(browseStep('C:\\a\\b', 'C:\\a')).toEqual({ kind: 'up' });
    expect(browseStep('macmini:/a/b', 'macmini:/a')).toEqual({ kind: 'up' });
  });

  it('не видит направления в прыжке, проходе двух уровней и первом листинге', () => {
    expect(browseStep('/tmp/src', '/tmp/dst')).toEqual({ kind: 'jump' });
    expect(browseStep('/tmp', '/tmp/a/b')).toEqual({ kind: 'jump' });
    expect(browseStep('/tmp/a/b', '/tmp')).toEqual({ kind: 'jump' });
    expect(browseStep('', '/tmp/src')).toEqual({ kind: 'jump' });
    expect(browseStep('/tmp/src', '')).toEqual({ kind: 'jump' });
    expect(browseStep('/', '/tmp')).toEqual({ kind: 'enter', name: 'tmp' });
    expect(browseStep('C:\\', 'C:\\Users')).toEqual({ kind: 'enter', name: 'Users' });
    // Корень → голый вход `хост:` и `C:\` → `C:` — это другой каталог, а не подъём: у
    // домашнего входа нет имени последней строки, и без этого перехода режим вошёл бы
    // в подкаталог с пустым именем.
    expect(browseStep('macmini:/', 'macmini:')).toEqual({ kind: 'jump' });
    expect(browseStep('C:\\', 'C:')).toEqual({ kind: 'jump' });
  });

  it('переносит имя входа и подъём в путь второй панели её же разделителем', () => {
    expect(mirroredBrowsePath('/tmp/dst', { kind: 'enter', name: 'deep' })).toBe('/tmp/dst/deep');
    expect(mirroredBrowsePath('/', { kind: 'enter', name: 'tmp' })).toBe('/tmp');
    expect(mirroredBrowsePath('C:\\Users\\Demo', { kind: 'enter', name: 'src' })).toBe('C:\\Users\\Demo\\src');
    expect(mirroredBrowsePath('C:\\', { kind: 'enter', name: 'Users' })).toBe('C:\\Users');
    expect(mirroredBrowsePath('macmini:/tmp', { kind: 'enter', name: 'src' })).toBe('macmini:/tmp/src');
    expect(mirroredBrowsePath('/tmp/dst/deep', { kind: 'up' })).toBe('/tmp/dst');
    expect(mirroredBrowsePath('macmini:/a/b', { kind: 'up' })).toBe('macmini:/a');
  });

  it('не обещает путь там, где следовать некуда', () => {
    expect(mirroredBrowsePath('', { kind: 'enter', name: 'deep' })).toBeNull();
    expect(mirroredBrowsePath('', { kind: 'up' })).toBeNull();
    expect(mirroredBrowsePath('/', { kind: 'up' })).toBeNull();
    expect(mirroredBrowsePath('C:\\', { kind: 'up' })).toBeNull();
    expect(mirroredBrowsePath('macmini:/', { kind: 'up' })).toBeNull();
    expect(mirroredBrowsePath('/tmp/dst', { kind: 'stay' })).toBeNull();
    expect(mirroredBrowsePath('/tmp/dst', { kind: 'jump' })).toBeNull();
  });

  it('называет каждую причину отказа своей фразой', () => {
    expect(browseRefusal({ kind: 'jump' }, '/tmp/dst')).toBe('переход не вход в подкаталог и не подъём');
    expect(browseRefusal({ kind: 'up' }, '')).toBe('во второй панели не открыт каталог');
    expect(browseRefusal({ kind: 'up' }, '/')).toBe('вторая панель уже в своём корневом каталоге');
  });
});
