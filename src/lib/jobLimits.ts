/// Этап 134 (TC 2.8): лимит скорости и приоритет процессов передачи.
///
/// Слой чистый и живёт рядом с `jobRate.ts`: подписи считает он, а не разметка
/// диалога, потому что единицы здесь расходятся с теми, что уходят наружу. Меню
/// обещает килобайты и мегабайты, `rsync --bwlimit` принимает кибибайты в секунду,
/// `scp -l` — килобиты (man scp на macOS), `robocopy /IPG:` — миллисекунды паузы
/// между файлами, а `renice` на macOS читает `-n` как надбавку к уже стоящему nice.
/// Пересчёт делает Rust-слой `limits.rs`, а фронтенд передаёт только КиБ/с и уровень
/// приоритета.
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './files';

export const LIMITS_KEY = 'filer.limits.v1';
export const MAX_KIB_PER_SEC = 1_048_576;
export const DEFAULT_LIMITS: TransferLimits = { kibPerSec: null, priority: null };

export type Priority = 'low' | 'idle';

export interface TransferLimits {
  /// КиБ/с; `null` — без ограничения. Нуль в хранилище означает то же самое.
  kibPerSec: number | null;
  /// `null` — обычный приоритет: понижать его без запроса пользователя нельзя.
  priority: Priority | null;
}

/// Шаги меню: ровно те значения, для которых у утилит есть родной ограничитель.
/// Промежуточный ввод числа просил бы угадать единицы, а он-то и расходятся.
export const RATE_STEPS: { value: number | null; label: string }[] = [
  { value: null, label: 'Без ограничения' },
  { value: 256, label: '256 КБ/с' },
  { value: 1024, label: '1 МБ/с' },
  { value: 2048, label: '2 МБ/с' },
  { value: 5120, label: '5 МБ/с' },
  { value: 10240, label: '10 МБ/с' },
];

export const PRIORITY_STEPS: { value: Priority | null; label: string }[] = [
  { value: null, label: 'Обычный' },
  { value: 'low', label: 'Ниже обычного' },
  { value: 'idle', label: 'Минимальный' },
];

function isPriority(value: unknown): value is Priority {
  return value === 'low' || value === 'idle';
}

/// Битое хранилище, чужая сборка и будущее третье значение не роняют приложение:
/// наружу выходит только известная схема.
export function parseLimits(value: unknown): TransferLimits {
  if (typeof value !== 'object' || value === null) return DEFAULT_LIMITS;
  const raw = value as { kibPerSec?: unknown; priority?: unknown };
  const kib =
    typeof raw.kibPerSec === 'number' && Number.isFinite(raw.kibPerSec) && raw.kibPerSec > 0
      ? Math.min(Math.round(raw.kibPerSec), MAX_KIB_PER_SEC)
      : null;
  return { kibPerSec: kib, priority: isPriority(raw.priority) ? raw.priority : null };
}

export function loadLimits(): TransferLimits {
  try {
    return parseLimits(JSON.parse(localStorage.getItem(LIMITS_KEY) ?? 'null'));
  } catch {
    return DEFAULT_LIMITS;
  }
}

export function saveLimits(limits: TransferLimits): void {
  localStorage.setItem(LIMITS_KEY, JSON.stringify(parseLimits(limits)));
}

/// Подпись в единицах обещания: до мегабайта — килобайты, дальше — мегабайты с
/// одним знаком после точки. Совпадает с `limits.rs::rate_label`.
export function rateLabel(kibPerSec: number | null): string {
  if (!kibPerSec || kibPerSec <= 0) return 'без ограничения';
  if (kibPerSec < 1024) return `${kibPerSec} КБ/с`;
  const tenths = Math.floor(kibPerSec / 102.4 + 0.5) / 10;
  return Number.isInteger(tenths) ? `${tenths} МБ/с` : `${tenths.toFixed(1)} МБ/с`;
}

export function priorityLabel(priority: Priority | null): string {
  if (priority === 'low') return 'ниже обычного';
  if (priority === 'idle') return 'минимальный';
  return 'обычный';
}

/// Короткая строка для футера и журнала: называет только то, что действительно
/// установлено, иначе «обычный приоритет» выглядел бы как отдельное решение.
export function limitsSummary(limits: TransferLimits): string {
  const parts: string[] = [];
  if (limits.kibPerSec) parts.push(`лимит ${rateLabel(limits.kibPerSec)}`);
  if (limits.priority) parts.push(`приоритет ${priorityLabel(limits.priority)}`);
  return parts.length ? parts.join(' · ') : 'передача без ограничений';
}

export function limitsAreDefault(limits: TransferLimits): boolean {
  return limits.kibPerSec === null && limits.priority === null;
}

/// Настройка действует на новые задачи: шаги уже стоящей в очереди передачи
/// держат то, что им обещано при постановке, — лимит не меняется на лету.
export async function pushLimits(limits: TransferLimits): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_transfer_limits', { limits: parseLimits(limits) });
}
