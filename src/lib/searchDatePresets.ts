/// Быстрые границы «изменён за…» поверх полей даты в диалоге поиска
/// (остаток (а) строки 2.5 плана TC, задача #225).
///
/// Донор этих кнопок не предлагает: в окне «Search» Total Commander задаются два
/// поля даты, поэтому слой назван удобством, а не паритетом, и его смысл надо
/// держать в одном месте — иначе кнопки и поля разъезжаются при первой правке.
///
/// Ширина окна считается по календарю панели и включает сегодня целиком:
/// «7 дней» — это шесть суток назад по сегодня, а не 168 часов назад. Часовой
/// пояс тут не участвует: `parseDate` строит полночь и конец суток по местному
/// времени (`searchFilter.ts:100`), поэтому окно, посчитанное в часах, теряло бы
/// или добавляло сутки на переходе лета, а границы полей при этом оставались бы
/// теми же самыми датами.

export type DatePresetId = 'today' | 'last7' | 'last30' | 'thisYear';

/// Пара строк ровно в том виде, в каком их держат поля `type="date"`.
export interface DateWindow {
  from: string;
  to: string;
}

export interface DatePreset {
  id: DatePresetId;
  label: string;
  hint: string;
  range: (now: Date) => DateWindow;
}

/// Локальная дата в форме поля: `ГГГГ-ММ-ДД` с ведущими нулями. Поле с двузначным
/// годом или без нуля в месяце рисуется пустым, и кнопка выглядела бы нажатой
/// впустую.
function isoDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/// Сдвиг на целое число суток назад. Конструктор `Date` берёт календарные поля,
/// а не миллисекунды: у перехода в летнее время сутки короче или длиннее
/// 86 400 000 мс, и арифметика по timestamp переносила бы границу на день.
function shiftDay(date: Date, back: number): string {
  return isoDay(new Date(date.getFullYear(), date.getMonth(), date.getDate() - back));
}

/// Порядок здесь же, порядок и в полосе кнопок: проверка списка подписей читает
/// его литералом, а не выводит из таблицы.
export const DATE_PRESETS: DatePreset[] = [
  {
    id: 'today',
    label: 'сегодня',
    hint: 'Одни сутки: левая граница равна правой, вечер сегодняшнего дня входит.',
    range: (now) => ({ from: isoDay(now), to: isoDay(now) }),
  },
  {
    id: 'last7',
    label: '7 дней',
    hint: 'Шесть суток назад по сегодня включительно, сегодня — целиком.',
    range: (now) => ({ from: shiftDay(now, 6), to: isoDay(now) }),
  },
  {
    id: 'last30',
    label: '30 дней',
    hint: 'Двадцать девять суток назад по сегодня включительно.',
    range: (now) => ({ from: shiftDay(now, 29), to: isoDay(now) }),
  },
  {
    id: 'thisYear',
    label: 'этот год',
    hint: 'От 1 января текущего года по сегодня: 31 декабря окно равно одним суткам.',
    range: (now) => ({ from: `${now.getFullYear()}-01-01`, to: isoDay(now) }),
  },
];

/// Какой пресет сейчас описывает поля, и его окно — полосе нужны обе величины,
/// и разметка не должна пересчитывать диапазон второй раз.
///
/// Совпадение построчное: поле держит ровно ту форму, которую сюда приносит
/// `range`, а разбор в даты сделал бы активным любой ввод, который `new Date`
/// досчитал в те же сутки («2026-11-9» вместо «2026-11-09»).
///
/// На следующий день вчерашний «7 дней» перестаёт быть активным, хотя поля не
/// менялись: окно привязано к суткам, а не к нажатию кнопки.
export function matchDatePreset(
  fields: { modifiedAfter: string; modifiedBefore: string },
  now: Date,
): { preset: DatePreset; window: DateWindow } | null {
  for (const preset of DATE_PRESETS) {
    const picked = preset.range(now);
    if (picked.from === fields.modifiedAfter && picked.to === fields.modifiedBefore) {
      return { preset, window: picked };
    }
  }
  return null;
}

/// Подпись под полосой: ширина окна в сутках и то, что делает правая граница.
/// Значение считается по календарным дням включительно, поэтому «этот год» на
/// входе 31 декабря даёт 365 или 366, а «сегодня» — один день.
export function dateWindowNote(window: DateWindow): string {
  const span = daySpan(window);
  return `окно ${span} ${pluralDays(span)}, вечер правой границы входит`;
}

/// Разница в сутках плюс сами сутки: окно из одного дня — это один день, а ноль.
function daySpan(window: DateWindow): number {
  const from = Date.parse(`${window.from}T00:00:00Z`);
  const to = Date.parse(`${window.to}T00:00:00Z`);
  return Math.round((to - from) / 86_400_000) + 1;
}

/// Согласование с числительным: 1 день, 2–4 дня, 5+ дней, из-за чего 11–14 и
/// 21–24 считаются по последнему знаку с поправкой на «одиннадцать».
function pluralDays(span: number): string {
  if (span % 100 >= 11 && span % 100 <= 14) return 'дней';
  if (span % 10 === 1) return 'день';
  if (span % 10 >= 2 && span % 10 <= 4) return 'дня';
  return 'дней';
}
