import type { MenuNode } from '../components/MenuSurface';

/// Каталог алгоритмов хеширования для шага TC 1.12. Бэкенд (`Task::Hash`) уже
/// умеет любой из них: Windows — `certutil -hashfile … <ALG>`, macOS — `md5`/
/// `shasum -a N`, Linux — `<alg>sum`. Здесь только описание для интерфейса и
/// разбор действия меню, поэтому модуль проверяется без браузера и ОС.

export type HashAlgorithmId = 'md5' | 'sha1' | 'sha256' | 'sha512';

export interface HashAlgorithm {
  id: HashAlgorithmId;
  /// Метка для меню и строк журнала: «SHA-256», а не «sha256».
  label: string;
  /// Длина отпечатка в битах — сверка с выводом утилиты.
  bits: number;
}

export const HASH_ALGORITHMS: HashAlgorithm[] = [
  { id: 'md5', label: 'MD5', bits: 128 },
  { id: 'sha1', label: 'SHA-1', bits: 160 },
  { id: 'sha256', label: 'SHA-256', bits: 256 },
  { id: 'sha512', label: 'SHA-512', bits: 512 },
];

/// Значение по умолчанию: совпадает с прежним одиночным пунктом «Хеш SHA-256» и
/// с командой строки меню, чтобы поведение не менялось без явного выбора.
export const DEFAULT_HASH_ALGORITHM: HashAlgorithmId = 'sha256';

const BY_ID = new Map<string, HashAlgorithm>(HASH_ALGORITHMS.map((algorithm) => [algorithm.id, algorithm]));

export function isHashAlgorithm(value: string): value is HashAlgorithmId {
  return BY_ID.has(value);
}

/// Человекочитаемая метка алгоритма; неизвестное значение возвращается как есть
/// в верхнем регистре, чтобы журнал не терял ввод.
export function hashLabel(algorithm: string): string {
  return BY_ID.get(algorithm)?.label ?? algorithm.toUpperCase();
}

/// Действие листа подменю: `file.hash:sha256` — та же схема с двоеточием, что у
/// закладок (`bookmark.open:<id>`), поэтому разбор в `handleMenuAction` один.
export function hashAction(algorithm: HashAlgorithmId): string {
  return `file.hash:${algorithm}`;
}

/// Обратный разбор: из действия меню — идентификатор алгоритма или `null`, если
/// это не пункт хеширования (например, одиночное `file.hash` из строки меню).
export function algorithmFromAction(action: string): HashAlgorithmId | null {
  if (!action.startsWith('file.hash:')) return null;
  const id = action.slice('file.hash:'.length);
  return isHashAlgorithm(id) ? id : null;
}

/// Подменю «Хеш»: один лист на каждый алгоритм. Родитель действия не вызывает,
/// поэтому в состав верхнего уровня не попадает — как подменю «Система».
export function hashSubmenu(): MenuNode {
  return {
    label: 'Хеш',
    children: HASH_ALGORITHMS.map((algorithm) => ({
      label: algorithm.label,
      action: hashAction(algorithm.id),
    })),
  };
}
