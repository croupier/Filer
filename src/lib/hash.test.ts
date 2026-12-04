import { describe, expect, it } from 'vitest';
import {
  algorithmFromAction,
  DEFAULT_HASH_ALGORITHM,
  HASH_ALGORITHMS,
  hashAction,
  hashLabel,
  hashSubmenu,
  isHashAlgorithm,
} from './hash';

describe('каталог алгоритмов хеша (TC 1.12)', () => {
  it('покрывает md5/sha1/sha256/sha512 с известными длинами отпечатка', () => {
    expect(HASH_ALGORITHMS.map((algorithm) => algorithm.id)).toEqual(['md5', 'sha1', 'sha256', 'sha512']);
    expect(HASH_ALGORITHMS.map((algorithm) => algorithm.bits)).toEqual([128, 160, 256, 512]);
  });

  it('значение по умолчанию — SHA-256', () => {
    expect(DEFAULT_HASH_ALGORITHM).toBe('sha256');
  });

  it('действие и обратный разбор симметричны', () => {
    expect(hashAction('sha512')).toBe('file.hash:sha512');
    expect(algorithmFromAction('file.hash:sha512')).toBe('sha512');
  });

  it('одиночное file.hash и неизвестный алгоритм не разбираются', () => {
    expect(algorithmFromAction('file.hash')).toBeNull();
    expect(algorithmFromAction('file.hash:crc32')).toBeNull();
    expect(algorithmFromAction('clipboard.copy')).toBeNull();
  });

  it('метка известна, неизвестный идентификатор возвращается в верхнем регистре', () => {
    expect(hashLabel('sha1')).toBe('SHA-1');
    expect(hashLabel('sm3')).toBe('SM3');
    expect(isHashAlgorithm('md5')).toBe(true);
    expect(isHashAlgorithm('sm3')).toBe(false);
  });

  it('подменю даёт лист на каждый алгоритм, родитель действия не вызывает', () => {
    const submenu = hashSubmenu();
    expect(submenu.label).toBe('Хеш');
    expect(submenu.action).toBeUndefined();
    expect(submenu.children?.map((child) => child.action)).toEqual([
      'file.hash:md5',
      'file.hash:sha1',
      'file.hash:sha256',
      'file.hash:sha512',
    ]);
  });
});
