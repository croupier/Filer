//! Живой разбор переданных байт из вывода утилит переноса (TC 2.8).
//!
//! Итоговая сводка шага появляется только после выхода процесса, поэтому
//! многогигабайтная копия выглядела бы нулевым прогрессом вплоть до последней
//! секунды. Здесь разбираются промежуточные строки: rsync и Robocopy обновляют
//! счётчик через `\r`. У rsync строка даёт байты и процент текущего файла, у
//! Robocopy — процент и размер, поэтому байты считаются от размера.
//!
//! Значения показывают ход дела, а не бухгалтерию: итог задачи по-прежнему
//! считается по сводке шага (`jobs::parse_transfer_stats`). Поэтому счётчик
//! консервативен: файл закрывается ровно один раз, полным считается только файл
//! со стопроцентным токеном, а знаменателя шага нет вовсе — полоса неопределённой
//! честнее процента, нарисованного от выдуманной суммы.

/// Результат разбора одного токена вывода.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Feed {
    /// Токен относится к прогрессу: столько байт прошло в шаге на этот момент.
    /// Строка съедена и не попадает в журнал шага: она обновляется несколько раз
    /// в секунду и её поток вытеснил бы из ограниченного буфера ошибки и сводку.
    Progress(u64),
    /// Обычная строка вывода — имя файла, предупреждение, сводка.
    Other,
}

/// Разборщик прогресса одного шага.
#[derive(Default)]
pub enum LiveTracker {
    /// Утилита прогресса не даёт: `cp`, `mv`, `ssh`, а также `scp` без терминала.
    /// Для них вывод не перебираем вовсе.
    #[default]
    None,
    Rsync(PerFileLive),
    Robocopy(PerFileLive),
}

impl LiveTracker {
    /// Трекер по имени программы шага. Выбор по утилите, а не по флагу запуска:
    /// план мог собраться без флага прогресса, и тогда токенов просто не будет.
    pub fn for_program(program: &str) -> Self {
        let name = program
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or(program)
            .to_ascii_lowercase();
        let name = name.trim_end_matches(".exe");
        match name {
            "rsync" => LiveTracker::Rsync(PerFileLive::default()),
            "robocopy" => LiveTracker::Robocopy(PerFileLive::default()),
            _ => LiveTracker::None,
        }
    }

    /// Даёт ли утилита строки прогресса: для `cp`, `mv` и `ssh` планировщик не
    /// заводит разборчик и не перебирает их вывод попусту.
    pub fn is_progress_tool(&self) -> bool {
        !matches!(self, LiveTracker::None)
    }

    pub fn feed(&mut self, token: &str) -> Feed {
        match self {
            LiveTracker::None => Feed::Other,
            LiveTracker::Rsync(live) => live.feed(token, parse_rsync_token),
            LiveTracker::Robocopy(live) => live.feed(token, parse_robocopy_token),
        }
    }
}

/// Строка прогресса: процент, байты внутри файла и его размер, если он печатается.
type ParsedToken = (u64, Option<u64>, Option<u64>);

/// `        1081344   5%    1.02MB/s   00:00:18 (xfer#2, to-check=2/3)` — так
/// выглядит `--progress` и у GNU rsync 3.2.8, и у openrsync из macOS: байты
/// стоят перед процентом, а отдельного размера файла строка не печатает.
fn parse_rsync_token(line: &str) -> Option<ParsedToken> {
    let fields: Vec<&str> = line.split_whitespace().collect();
    let (index, percent) = fields
        .iter()
        .enumerate()
        .find_map(|(index, field)| parse_percent_field(field).map(|percent| (index, percent)))?;
    let bytes = fields
        .iter()
        .take(index)
        .rev()
        .find_map(|field| field.replace(',', "").parse::<u64>().ok())?;
    (percent <= 100).then_some((percent, Some(bytes), None))
}

/// `   50%   NewFile    12.3 m   D:\src\a.bin` — Robocopy ставит процент первым,
/// а размер даёт следующим числом, степень которого стоит в том же токене или в
/// соседнем. Форма описана в справке Robocopy (`/ETA`); живое подтверждение на
/// Windows не снималось — задача в BACKLOG.
fn parse_robocopy_token(line: &str) -> Option<ParsedToken> {
    let fields: Vec<&str> = line.split_whitespace().collect();
    let percent: u64 = parse_percent_field(fields.first()?)?;
    if percent > 100 {
        return None;
    }
    let mut size = None;
    let mut index = 1;
    while index < fields.len() {
        if let Some((value, attached)) = parse_size_field(fields[index]) {
            let factor = if attached {
                1.0
            } else {
                fields
                    .get(index + 1)
                    .and_then(|next| unit_factor(next))
                    .unwrap_or(1.0)
            };
            size = Some((value * factor) as u64);
            break;
        }
        index += 1;
    }
    Some((percent, None, size))
}

/// Число с опциональной степенью в том же токене: `1048576`, `12.3m`. Поле без
/// ведущей цифры (`NewFile`, `D:\src\a.bin`) размером не считается. Второй флаг —
/// степень приклеена к числу; `12.3 m` приходит соседним полем.
fn parse_size_field(field: &str) -> Option<(f64, bool)> {
    let letters = field.find(|ch: char| ch.is_ascii_alphabetic()).unwrap_or(field.len());
    let number = field[..letters].replace(',', "");
    let value: f64 = number.parse().ok()?;
    let unit = &field[letters..];
    if unit.is_empty() {
        return Some((value, false));
    }
    Some((value * unit_factor(unit)?, true))
}

fn unit_factor(unit: &str) -> Option<f64> {
    match unit.trim().to_ascii_lowercase().as_str() {
        "b" => Some(1.0),
        "k" | "kb" | "kib" => Some(1024.0),
        "m" | "mb" | "mib" => Some(1024.0 * 1024.0),
        "g" | "gb" | "gib" => Some(1024.0 * 1024.0 * 1024.0),
        "t" | "tb" | "tib" => Some(1024.0 * 1024.0 * 1024.0 * 1024.0),
        _ => None,
    }
}

/// Поле процента: `5%`, `100%`. Всё остальное — `0/100%`, `1.00MB/s`, пустое
/// перед знаком — числом процентов не является.
fn parse_percent_field(field: &str) -> Option<u64> {
    field.strip_suffix('%')?.parse().ok()
}

/// Счётчик шага, собранный из пофайловых строк прогресса.
#[derive(Default)]
struct PerFileLive {
    /// Байты файлов, которые уже дошли до конца.
    finished: u64,
    /// Байты и процент текущего файла, его полный размер, если он известен.
    cur_done: u64,
    cur_percent: u64,
    cur_total: Option<u64>,
    /// По файлу уже прошёл хоть один токен: до него закрывать нечего.
    cur_seen: bool,
    /// Файл учтён в `finished`: строку со 100 % утилита печатает повторно.
    cur_closed: bool,
}

impl PerFileLive {
    fn feed(&mut self, token: &str, parse: fn(&str) -> Option<ParsedToken>) -> Feed {
        let trimmed = token.trim();
        if trimmed.is_empty() {
            return Feed::Other;
        }
        match parse(trimmed) {
            Some((percent, bytes, size)) => Feed::Progress(self.observe(percent, bytes, size)),
            // Строка без процента — граница: прогресса прежнего файла больше не
            // будет, поэтому закрываем его по последним известным байтам.
            None => {
                self.close();
                Feed::Other
            }
        }
    }

    fn observe(&mut self, percent: u64, bytes: Option<u64>, size: Option<u64>) -> u64 {
        if self.cur_closed {
            if percent >= 100 {
                // Повторная строка 100 % того же файла: байты уже учтены.
                return self.finished;
            }
            self.reopen();
        } else if self.cur_seen && percent < self.cur_percent {
            self.close();
            self.reopen();
        } else if self.cur_seen && bytes.is_some_and(|value| value < self.cur_done) {
            self.close();
            self.reopen();
        }
        self.cur_seen = true;
        if let Some(value) = size {
            self.cur_total = Some(value);
        }
        let cur_done = match bytes {
            Some(value) => value,
            // Robocopy байт не печатает: сколько ушло, считаем от размера файла.
            None => self
                .cur_total
                .map(|total| total.saturating_mul(percent) / 100)
                .unwrap_or(0),
        };
        // Оба поля обновляются присваиванием: токен с меньшим процентом или
        // меньшим счётчиком байт закрыл бы файл выше, поэтому внутри файла
        // значения уже не уменьшаются.
        self.cur_percent = percent;
        self.cur_done = cur_done;
        if self.cur_percent >= 100 {
            self.close();
            return self.finished;
        }
        self.finished.saturating_add(self.cur_done)
    }

    /// Файл учтён один раз. В сумму шага ложатся только прошедшие байты: у
    /// прерванного до 100 % файла rsync не печатает ни размер, ни итог, и оценка
    /// полного размера через ранний процент завысила бы счётчик (замер 05.12.2026:
    /// файл в 12 МиБ на 15 % выглядел как 20 МиБ).
    fn close(&mut self) {
        if !self.cur_seen || self.cur_closed {
            return;
        }
        self.finished = self.finished.saturating_add(self.cur_done);
        self.cur_closed = true;
    }

    fn reopen(&mut self) {
        self.cur_done = 0;
        self.cur_percent = 0;
        self.cur_total = None;
        self.cur_seen = false;
        self.cur_closed = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn done(feed: Feed) -> u64 {
        match feed {
            Feed::Progress(bytes) => bytes,
            Feed::Other => panic!("токен не признан прогрессом"),
        }
    }

    /// Строки сняты живым прогоном 05.12.2026: GNU rsync 3.2.8 (гость
    /// filer-linux) и openrsync из macOS, оба с `--bwlimit` и выводами в файл,
    /// поэтому токены разделены `\r` и доходят до планировщика именно так.
    fn rsync() -> LiveTracker {
        LiveTracker::for_program("rsync")
    }

    #[test]
    fn rsync_counts_bytes_of_the_running_file() {
        let mut live = rsync();
        assert!(matches!(live.feed("big.bin"), Feed::Other));
        assert_eq!(
            done(live.feed("        1081344   5%    1.02MB/s   00:00:18")),
            1_081_344
        );
        assert_eq!(
            done(live.feed("        3112960  15%  990.05KB/s   00:00:17")),
            3_112_960
        );
        assert_eq!(
            done(live.feed("     12,582,912 100%  704.04MB/s    0:00:00 (xfr#1, to-chk=0/2)")),
            12_582_912
        );
    }

    #[test]
    fn rsync_counts_a_repeated_hundred_percent_line_once() {
        let mut live = rsync();
        let token = "     12,582,912 100%  704.04MB/s    0:00:00 (xfr#1, to-chk=0/2)";
        live.feed(token);
        assert_eq!(done(live.feed(token)), 12_582_912);
    }

    #[test]
    fn rsync_adds_finished_files_and_starts_the_next_counter() {
        let mut live = rsync();
        live.feed("       209715200 100%  435.13MB/s   00:00:00 (xfer#1, to-check=1/3)");
        assert!(matches!(live.feed("small.bin"), Feed::Other));
        assert_eq!(
            done(live.feed("        102400  10%   78.62MB/s   00:00:00 (xfer#2, to-check=2/3)")),
            209_715_200 + 102_400
        );
    }

    #[test]
    fn rsync_never_walks_the_counter_backwards() {
        let mut live = rsync();
        live.feed("     50000000  50%    1.00MB/s   00:00:10");
        // Разорванный токен не должен уронить показанное значение назад.
        let feed = live.feed("      1000000   1%    1.00MB/s   00:00:10");
        assert!(done(feed) >= 50_000_000, "прогресс уменьшился: {feed:?}");
    }

    #[test]
    fn rsync_counts_an_interrupted_file_by_bytes_that_passed() {
        let mut live = rsync();
        live.feed("        3112960  15%  990.05KB/s   00:00:17");
        // Имя следующего файла закрывает предыдущий до стопроцентного токена. В
        // сумму ложатся прошедшие байты: оценка полного размера по раннему
        // проценту добавила бы в счётчик байты, которых не было.
        assert!(matches!(live.feed("small.bin"), Feed::Other));
        assert_eq!(
            done(live.feed("        102400  10%   78.62MB/s   00:00:00")),
            3_112_960 + 102_400
        );
    }

    #[test]
    fn rsync_closes_a_file_when_a_plain_line_ends_the_progress() {
        let mut live = rsync();
        live.feed("      9000000  90%    1.00MB/s   00:00:01");
        assert!(matches!(live.feed("b.bin"), Feed::Other));
        // Следующий файл может начаться с большего процента и больших байт: без
        // границы по строке имени два файла слиплись бы в один.
        assert_eq!(
            done(live.feed("      9500000  95%    1.00MB/s   00:00:01")),
            18_500_000
        );
    }

    #[test]
    fn rsync_starts_a_new_counter_when_the_byte_counter_restarts() {
        let mut live = rsync();
        live.feed("     50000000  50%    1.00MB/s   00:00:10");
        // Процент следующего файла оказался выше прежнего: смена файла видна
        // только по тому, что счётчик байт откатился.
        assert_eq!(
            done(live.feed("      1000000  60%    1.00MB/s   00:00:05")),
            51_000_000
        );
    }

    #[test]
    fn rsync_keeps_total_unknown_while_only_file_sizes_are_known() {
        let Feed::Progress(bytes) = rsync().feed("        1081344   5%    1.02MB/s   00:00:18")
        else {
            panic!("строка прогресса не распознана");
        };
        // Пофайловый режим знает только сколько ушло, а не сколько всего в шаге:
        // знаменателя у живого счётчика нет (см. `jobs::SlotState::stats`).
        assert_eq!(bytes, 1_081_344);
    }

    #[test]
    fn summary_lines_stay_in_the_log() {
        let mut live = rsync();
        assert_eq!(
            live.feed("sent 20,976,756 bytes  received 35 bytes  975,664.70 bytes/sec"),
            Feed::Other
        );
        assert_eq!(live.feed("total size is 20,971,520  speedup is 1.00"), Feed::Other);
    }

    #[test]
    fn robocopy_derives_bytes_from_percent_and_size() {
        let mut live = LiveTracker::for_program("Robocopy.exe");
        assert_eq!(
            done(live.feed("   50%   NewFile    12.3 m   D:\\src\\a.bin")),
            (size_mib(12.3) / 2)
        );
        assert_eq!(
            done(live.feed("  100%   NewFile    12.3 m   D:\\src\\a.bin")),
            size_mib(12.3)
        );
        let mut plain = LiveTracker::for_program("robocopy");
        assert_eq!(
            done(plain.feed("   10%   NewFile     1048576   D:\\src\\b.bin")),
            104_857
        );
    }

    #[test]
    fn robocopy_reads_a_size_with_a_glued_unit() {
        let mut live = LiveTracker::for_program("robocopy");
        // В узкой колонке Robocopy печатает степень слитно с числом: `12.3m`.
        // Без множителя такой файл выглядел бы в миллион раз меньше.
        assert_eq!(
            done(live.feed("  100%   NewFile     12.3m   D:\\src\\a.bin")),
            size_mib(12.3)
        );
    }

    #[test]
    fn robocopy_percent_only_token_is_still_eaten() {
        let mut live = LiveTracker::for_program("robocopy");
        // Без размера байты не вычислить, но в журнал строка уйти не должна:
        // Robocopy печатает её десятки раз на файл.
        let feed = live.feed("   45%");
        assert!(matches!(feed, Feed::Progress(_)), "процент без размера: {feed:?}");
    }

    #[test]
    fn robocopy_accumulates_across_files() {
        let mut live = LiveTracker::for_program("robocopy");
        live.feed("  100%   NewFile      1024   D:\\src\\a.bin");
        assert_eq!(
            done(live.feed("    50%   NewFile      2048   D:\\src\\b.bin")),
            1024 + 1024
        );
    }

    #[test]
    fn robocopy_counts_a_new_file_when_the_percent_restarts() {
        let mut live = LiveTracker::for_program("robocopy");
        live.feed("   60%   NewFile      1000   D:\\src\\a.bin");
        // Robocopy байт не печатает: смена файла видна только по откату процента.
        // Файл без стопроцентного токена вносит прошедшие байты, а не размер.
        assert_eq!(done(live.feed("   50%   NewFile      2048   D:\\src\\b.bin")), 600 + 1024);
    }

    #[test]
    fn tools_without_progress_are_not_parsed() {
        let mut live = LiveTracker::for_program("cp");
        assert_eq!(
            live.feed("        1081344   5%    1.02MB/s   00:00:18"),
            Feed::Other
        );
        assert!(matches!(LiveTracker::for_program(""), LiveTracker::None));
        assert!(matches!(
            LiveTracker::for_program("/usr/bin/rsync"),
            LiveTracker::Rsync(_)
        ));
    }

    fn size_mib(value: f64) -> u64 {
        (value * 1024.0 * 1024.0) as u64
    }
}
