export function baseName(path: string) {
  const normalized = path.replace(/[\\/]+$/, '');
  if (!normalized) return 'Корень';
  if (/^[A-Za-z]:$/.test(normalized)) return normalized;
  const separator = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
  return separator >= 0 ? normalized.slice(separator + 1) || 'Корень' : normalized;
}

function groupThousands(value: string) {
  return value.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
}

/// Разряды через тонкий пробел, но без единицы измерения: нужно для счётчиков
/// прогресса, где «объектов» только мешает, а числа читаются как в остальном UI.
export function formatNumber(count: number) {
  return groupThousands(String(count));
}

export function formatBytes(bytes: number | null) {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${groupThousands(String(bytes))} Б`;
  const units = ['КиБ', 'МиБ', 'ГиБ', 'ТиБ'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const formatted = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
  const [integer, fraction] = formatted.split('.');
  return `${groupThousands(integer)}${fraction ? `.${fraction}` : ''} ${units[unitIndex]}`;
}

export function formatDuration(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  if (minutes > 0) return `${minutes}:${String(seconds).padStart(2, '0')}`;
  return `${seconds} с`;
}

export function formatDateTime(timestamp: number | null) {
  if (timestamp === null) return '—';
  const date = new Date(timestamp);
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${day}.${month}.${year} ${hours}:${minutes}`;
}

/// Русская форма существительного при числе: разряды через тонкий пробел, слово
/// по правилам согласования (1 — одна, 2–4 — несколько, 5+ — множественное).
export function pluralize(count: number, one: string, few: string, many: string) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  let word = many;
  if (mod10 === 1 && mod100 !== 11) word = one;
  else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) word = few;
  return `${groupThousands(String(count))} ${word}`;
}

export function formatCount(count: number) {
  return pluralize(count, 'объект', 'объекта', 'объектов');
}
