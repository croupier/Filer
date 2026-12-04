/// Естественное сравнение имён — зеркало Rust `natural_cmp` (src-tauri/src/files.rs).
/// Подряд идущие цифры читаются как число («2» раньше «10»), остальные символы —
/// без учёта регистра. Порядок совпадает с бэкендом, поэтому демо-листинг в
/// браузере не расходится с приложением на Tauri.
const isDigit = (ch: string) => ch >= '0' && ch <= '9';

function trimLeadingZeros(run: string): string {
  return run.replace(/^0+/, '');
}

export function naturalCompare(a: string, b: string): number {
  // Массив кодовых точек, а не UTF-16-юнитов: так surrogate-пары ведут себя как
  // один символ, как `chars()` в Rust.
  const left = Array.from(a);
  const right = Array.from(b);
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const ca = left[i] as string;
    const cb = right[j] as string;
    if (isDigit(ca) && isDigit(cb)) {
      const aStart = i;
      while (i < left.length && isDigit(left[i] as string)) i += 1;
      const bStart = j;
      while (j < right.length && isDigit(right[j] as string)) j += 1;
      const aNum = trimLeadingZeros(left.slice(aStart, i).join(''));
      const bNum = trimLeadingZeros(right.slice(bStart, j).join(''));
      if (aNum.length !== bNum.length) return aNum.length - bNum.length;
      if (aNum !== bNum) return aNum < bNum ? -1 : 1;
      continue;
    }
    const la = ca.toLowerCase();
    const lb = cb.toLowerCase();
    if (la !== lb) return la < lb ? -1 : 1;
    i += 1;
    j += 1;
  }
  return left.length - i - (right.length - j);
}
