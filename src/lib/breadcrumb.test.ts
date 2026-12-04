import { describe, expect, it } from 'vitest';
import { pathCrumbs } from './breadcrumb';

/// Контракт breadcrumb (TC 1.8): `path` каждого сегмента — готовый аргумент
/// перехода, поэтому проверка идёт по парам «подпись → путь», а не по DOM.

describe('pathCrumbs — локальные POSIX-пути', () => {
  it('корень и ветки', () => {
    expect(pathCrumbs('/tmp/home')).toEqual([
      { label: '/', path: '/' },
      { label: 'tmp', path: '/tmp' },
      { label: 'home', path: '/tmp/home' },
    ]);
  });

  it('сам корень даёт одну крошку', () => {
    expect(pathCrumbs('/')).toEqual([{ label: '/', path: '/' }]);
  });

  it('хвостовой слэш не рождает пустую крошку', () => {
    expect(pathCrumbs('/tmp/home/').map((crumb) => crumb.path)).toEqual(['/', '/tmp', '/tmp/home']);
  });
});

describe('pathCrumbs — Windows', () => {
  it('диск — отдельный корень с обратным слэшем', () => {
    expect(pathCrumbs('C:\\Users\\a')).toEqual([
      { label: 'C:', path: 'C:\\' },
      { label: 'Users', path: 'C:\\Users' },
      { label: 'a', path: 'C:\\Users\\a' },
    ]);
  });

  it('диск без слэша — одна крошка', () => {
    expect(pathCrumbs('C:')).toEqual([{ label: 'C:', path: 'C:\\' }]);
  });

  it('UNC-раздел сервера и расшаренной папки не рвётся', () => {
    expect(pathCrumbs('\\\\server\\share\\dir')).toEqual([
      { label: '\\\\server\\share', path: '\\\\server\\share' },
      { label: 'dir', path: '\\\\server\\share\\dir' },
    ]);
  });
});

describe('pathCrumbs — удалённые адреса', () => {
  it('хост — первая крошка (`host:` = home), дальше POSIX-ветки', () => {
    expect(pathCrumbs('macmini:/var/log')).toEqual([
      { label: 'macmini', path: 'macmini:' },
      { label: 'var', path: 'macmini:/var' },
      { label: 'log', path: 'macmini:/var/log' },
    ]);
  });

  it('вход только по хосту — одна крошка', () => {
    expect(pathCrumbs('user@host:')).toEqual([{ label: 'user@host', path: 'user@host:' }]);
  });

  it('локальный POSIX с двоеточием в имени каталога не считается удалённым', () => {
    expect(pathCrumbs('/tmp/backups:2026')).toEqual([
      { label: '/', path: '/' },
      { label: 'tmp', path: '/tmp' },
      { label: 'backups:2026', path: '/tmp/backups:2026' },
    ]);
  });
});

describe('pathCrumbs — вырожденные входы', () => {
  it('пустой путь (загрузка) — без крошек', () => {
    expect(pathCrumbs('')).toEqual([]);
  });
});
