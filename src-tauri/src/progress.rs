//! Живой разбор переданных байт из вывода утилит переноса (TC 2.8).
//!
//! Итоговая сводка шага появляется только после выхода процесса, поэтому
//! многогигабайтная копия выглядела бы нулевым прогрессом вплоть до последней
//! секунды. Разбираются промежуточные строки rsync: строка обновляется через `\r`,
//! и счётчик байт стоит в ней перед процентом.
//!
//! Robocopy сюда не входит: в его строке прогресса печатается только процент
//! текущего файла, а размер лежит в строке самого файла — той самой, которую план
//! гасит `/NFL`. Колонки из описания флага практические разборы не подтверждают,
//! `/MT` добавляет лишние `100%`, а слова строк меняются локалью (замер на Windows
//! не снят — задача #234 в BACKLOG). Оставлять разборщик по описанному формату
//! означало бы проверять на тесте выдуманную колонку.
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

/// Разборщик прогресса шага, запущенного `rsync`. Возвращается `None` для утилит,
/// которые строк прогресса не печатают: `cp`, `mv`, `ssh`, а также `scp` без
/// терминала. Выбор по имени программы, а не по флагу запуска: план мог
/// собраться без флага прогресса, и тогда токенов просто не будет.
pub fn tracker_for(program: &str) -> Option<RsyncProgress> {
    let name = program
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(program)
        .to_ascii_lowercase();
    (name.trim_end_matches(".exe") == "rsync").then(RsyncProgress::default)
}

/// `        1081344   5%    1.02MB/s   00:00:18 (xfer#2, to-check=2/3)` — так
/// выглядит `--progress` и у GNU rsync 3.2.8, и у openrsync из macOS: байты
/// стоят перед процентом, а отдельного размера файла строка не печатает.
/// Процент выше сотни или отсутствующее число байт строкой прогресса не считаются.
fn parse_rsync_token(line: &str) -> Option<(u64, u64)> {
    let fields: Vec<&str> = line.split_whitespace().collect();
    let (index, percent) = fields
        .iter()
        .enumerate()
        .find_map(|(index, field)| {
            parse_percent_field(field).map(|percent| (index, percent))
        })?;
    let bytes = fields
        .iter()
        .take(index)
        .rev()
        .find_map(|field| field.replace(',', "").parse::<u64>().ok())?;
    (percent <= 100).then_some((percent, bytes))
}

/// Поле процента: `5%`, `100%`. Всё остальное — `0/100%`, `1.00MB/s`, пустое
/// перед знаком — числом процентов не является.
fn parse_percent_field(field: &str) -> Option<u64> {
    field.strip_suffix('%')?.parse().ok()
}

/// Счётчик шага, собранный из пофайловых строк прогресса rsync.
#[derive(Default)]
pub struct RsyncProgress {
    /// Байты файлов, которые уже дошли до конца.
    finished: u64,
    /// Байты и процент текущего файла.
    cur_done: u64,
    cur_percent: u64,
    /// По файлу уже прошёл хоть один токен: до него закрывать нечего.
    cur_seen: bool,
    /// Файл учтён в `finished`: строку со 100 % утилита печатает повторно.
    cur_closed: bool,
}

impl RsyncProgress {
    pub fn feed(&mut self, token: &str) -> Feed {
        let trimmed = token.trim();
        if trimmed.is_empty() {
            return Feed::Other;
        }
        match parse_rsync_token(trimmed) {
            Some((percent, bytes)) => Feed::Progress(self.observe(percent, bytes)),
            // Строка без процента — граница: прогресса прежнего файла больше не
            // будет, поэтому закрываем его по последним известным байтам.
            None => {
                self.close();
                Feed::Other
            }
        }
    }

    fn observe(&mut self, percent: u64, bytes: u64) -> u64 {
        if self.cur_closed {
            if percent >= 100 {
                // Повторная строка 100 % того же файла: байты уже учтены.
                return self.finished;
            }
            self.reopen();
        } else if self.cur_seen && (percent < self.cur_percent || bytes < self.cur_done) {
            // Процент следующего файла может оказаться выше прежнего: смена файла
            // видна по откату одного из счётчиков.
            self.close();
            self.reopen();
        }
        self.cur_seen = true;
        self.cur_percent = percent;
        self.cur_done = bytes;
        if percent >= 100 {
            self.close();
            return self.finished;
        }
        self.finished.saturating_add(bytes)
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

    /// Строки сняты живыми прогонами 05.12.2026: GNU rsync 3.2.8 (гость
    /// filer-linux) и openrsync 29 из macOS с `--bwlimit` и выводом в файл,
    /// поэтому токены разделены `\r` и доходят до планировщика именно так.
    fn rsync() -> RsyncProgress {
        tracker_for("rsync").expect("rsync печатает прогресс")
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
    fn rsync_counts_two_files_that_both_reach_hundred_percent() {
        let mut live = rsync();
        live.feed("       209715200 100%  435.13MB/s   00:00:00 (xfer#1, to-check=1/3)");
        assert!(matches!(live.feed("small.bin"), Feed::Other));
        live.feed("        102400  10%   78.62MB/s   00:00:00 (xfer#2, to-check=2/3)");
        // Второй файл тоже доходит до 100 %: останься он «закрытым» после границы,
        // его байты в сумму шага не попали бы вовсе.
        assert_eq!(
            done(live.feed("       1024000 100%   78.62MB/s   00:00:01 (xfer#2, to-check=2/3)")),
            209_715_200 + 1_024_000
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
    fn rsync_sees_a_new_file_by_a_lower_percent_even_with_more_bytes() {
        let mut live = rsync();
        live.feed("      9000000  90%    1.00MB/s   00:00:01");
        // Строка имени могла потеряться в обрезанном буфере: следующий файл
        // начинается с меньшего процента, хотя байт в нём уже больше прежнего.
        assert_eq!(
            done(live.feed("     15000000  15%    1.00MB/s   00:00:12")),
            9_000_000 + 15_000_000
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
    fn openrsync_final_line_carries_the_transfer_counters() {
        let mut live = rsync();
        live.feed("      2097152   3%    1.98MB/s   00:00:29");
        // У openrsync итоговая строка дополнена счётчиками передачи — процент
        // всё равно читается из первого поля, а хвост не мешает.
        assert_eq!(
            done(live.feed("        4194304 100%  324.12MB/s   00:00:00 (xfer#1, to-check=1/2)")),
            4_194_304
        );
    }

    #[test]
    fn progress_above_hundred_percent_is_not_a_progress_line() {
        let mut live = rsync();
        live.feed("      9000000  90%    1.00MB/s   00:00:01");
        // Строка с невозможным процентом не должна ни закрывать файл наново, ни
        // попадать в счётчик: она остаётся в журнале как обычный вывод.
        assert_eq!(live.feed("      9500000 105%    1.00MB/s   00:00:01"), Feed::Other);
        assert_eq!(done(live.feed("      9500000  95%    1.00MB/s   00:00:01")), 18_500_000);
    }

    #[test]
    fn blank_token_does_not_close_the_running_file() {
        let mut live = rsync();
        live.feed("      5000000  50%    1.00MB/s   00:00:05");
        // Пустой кусок вывода — не граница файла: тот же файл продолжится после него,
        // иначе байт одной строки попали бы в сумму дважды.
        assert!(matches!(live.feed("   "), Feed::Other));
        assert_eq!(
            done(live.feed("      9000000  90%    1.00MB/s   00:00:01")),
            9_000_000
        );
    }

    #[test]
    fn several_plain_lines_between_files_count_the_file_once() {
        let mut live = rsync();
        live.feed("      9000000  90%    1.00MB/s   00:00:01");
        // Между файлами rsync печатает не одну строку: имя, пропуск, предупреждение.
        // Закрытие по границе обязано быть однократным.
        assert!(matches!(live.feed("a.bin"), Feed::Other));
        assert!(matches!(live.feed("skipped: permission denied"), Feed::Other));
        assert_eq!(
            done(live.feed("      1000000  10%    1.00MB/s   00:00:01")),
            10_000_000
        );
    }

    #[test]
    fn tools_without_progress_get_no_tracker() {
        for program in ["cp", "mv", "ssh", "scp", "Robocopy.exe", "", "powershell.exe"] {
            assert!(tracker_for(program).is_none(), "{program} не печатает прогресс");
        }
        assert!(tracker_for("/usr/bin/rsync").is_some());
        assert!(tracker_for("C:\\tools\\rsync.exe").is_some());
    }
}
