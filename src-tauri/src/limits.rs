//! Ограничение скорости и приоритет процесса (TC 2.8).
//!
//! Лимит — свойство запуска, а не задачи: программу выбирает планировщик, и у
//! части программ родного ограничителя нет вовсе. Поэтому слой правит уже
//! готовые аргументы шага и честно пишет в журнал, где ограничить нечем: молча
//! принятый лимит выглядел бы обещанием, которого передача не выполняет.
//!
//! Единицы взяты из man-страниц и живых прогонов установленных утилит (замер
//! 05.12.2026 на macOS-зеркале): `openrsync --bwlimit` — килобайт в секунду,
//! `scp -l` — килобиты в секунду, а `renice -n` на macOS читается как надбавка,
//! поэтому приоритет ставится абсолютной формой без флага.

use crate::platform::ExternalCommand;
use serde::{Deserialize, Serialize};
use std::process::{Command, Stdio};

/// Потолок лимита: 1 ГиБ/с. Выше него ограничитель бессмысленен, а опечатка в
/// настройке не должна уходить в наружу абсурдное значение.
pub const MAX_KIB_PER_SEC: u64 = 1_048_576;

/// Приоритет процесса шага. Понизить nice без прав суперпользователя нельзя,
/// поэтому вариантов «выше обычного» здесь нет — только два уровня вниз.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Priority {
    Low,
    Idle,
}

impl Priority {
    pub fn label(self) -> &'static str {
        match self {
            Priority::Low => "ниже обычного",
            Priority::Idle => "минимальный",
        }
    }
}

/// Настройки запуска передач: лимит в КиБ/с и приоритет процесса.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    /// Нуль означает «без ограничения», а не `--bwlimit=0`: последняя форма
    /// остановила бы передачу, чего ни один пункт меню не обещает.
    pub kib_per_sec: Option<u64>,
    pub priority: Option<Priority>,
}

impl Limits {
    fn rate(&self) -> Option<u64> {
        self.kib_per_sec.filter(|kib| *kib > 0)
    }

    /// Значение пришло из интерфейса и может быть любым: нулевой лимит
    /// превращается в «выключено», гигантский — упирается в потолок.
    pub fn sanitized(&self) -> Limits {
        Limits {
            kib_per_sec: self.rate().map(|kib| kib.min(MAX_KIB_PER_SEC)),
            priority: self.priority,
        }
    }
}

/// Куда поставить аргументы лимита: у утилит опции идут до операндов, у Robocopy
/// переключатели читаются после каталогов источника и приёмника.
#[derive(Debug, PartialEq, Eq)]
pub enum Throttle {
    Prepend(Vec<String>),
    Append(Vec<String>),
}

/// Что слой сообщил задаче: применённое читается как строка журнала, а не как
/// предупреждение — лимит действует. Неприменённое остаётся предупреждением.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct LimitNotes {
    pub info: Vec<String>,
    pub warnings: Vec<String>,
}

impl LimitNotes {
    fn is_empty(&self) -> bool {
        self.info.is_empty() && self.warnings.is_empty()
    }
}

/// Надбавка к nice: 10 — «ниже обычного», 19 — практически фон.
pub fn priority_nice(level: Priority) -> u32 {
    match level {
        Priority::Low => 10,
        Priority::Idle => 19,
    }
}

/// Имя класса приоритета Windows: `BelowNormal` и `Idle` — те же два шага вниз.
pub fn windows_priority_class(level: Priority) -> &'static str {
    match level {
        Priority::Low => "BelowNormal",
        Priority::Idle => "Idle",
    }
}

/// Аргументы `scp -l`: man scp (OpenSSH для macOS) измеряет лимит в Кбит/с,
/// поэтому КиБ/с пересчитываются в восемь раз с хвостом. Округляем вверх, чтобы
/// медленнее запрошенного точно не вышло.
pub fn scp_kbit(kib_per_sec: u64) -> u64 {
    ((kib_per_sec.saturating_mul(8192) + 999) / 1000).max(1)
}

/// Приближение для Robocopy: `/IPG::n` делает паузу между файлами, а не ограничивает
/// байт в секунду, поэтому формула исходит из среднего файла в 64 КиБ. Допущение не
/// снято живым прогоном и не работает на одном большом файле — #236.
pub fn robocopy_ipg_millis(kib_per_sec: u64) -> u64 {
    if kib_per_sec == 0 {
        return 0;
    }
    (64_000 / kib_per_sec).max(1)
}

pub fn throttle_args(program: &str, kib_per_sec: u64) -> Option<Throttle> {
    if kib_per_sec == 0 {
        return None;
    }
    let name = program.to_ascii_lowercase();
    if name == "rsync" {
        return Some(Throttle::Prepend(vec![format!("--bwlimit={kib_per_sec}")]));
    }
    if name == "scp" {
        return Some(Throttle::Prepend(vec![
            "-l".to_string(),
            scp_kbit(kib_per_sec).to_string(),
        ]));
    }
    if name == "robocopy" || name == "robocopy.exe" {
        return Some(Throttle::Append(vec![format!(
            "/IPG::{}",
            robocopy_ipg_millis(kib_per_sec)
        )]));
    }
    None
}

/// Подстановка лимита в план. Программы без родного ограничителя перечислены в
/// предупреждениях один раз, иначе десяток шагов `cp` заполонил бы журнал.
pub fn apply_speed_limit(commands: &mut [ExternalCommand], kib_per_sec: Option<u64>) -> LimitNotes {
    let mut notes = LimitNotes::default();
    let Some(kib) = kib_per_sec.filter(|value| *value > 0) else {
        return notes;
    };
    let mut limited: Vec<String> = Vec::new();
    let mut unsupported: Vec<String> = Vec::new();
    for command in commands.iter_mut() {
        let already = command
            .args
            .iter()
            .any(|arg| arg.starts_with("--bwlimit") || arg.starts_with("/IPG:"));
        if already {
            continue;
        }
        match throttle_args(&command.program, kib) {
            Some(throttle) => {
                if !limited.contains(&command.program) {
                    limited.push(command.program.clone());
                }
                match throttle {
                    Throttle::Prepend(extra) => {
                        command.args.splice(0..0, extra);
                    }
                    Throttle::Append(extra) => {
                        command.args.extend(extra);
                    }
                }
            }
            None => {
                if !unsupported.contains(&command.program) {
                    unsupported.push(command.program.clone());
                }
            }
        }
    }
    if !limited.is_empty() {
        notes.info.push(format!(
            "Ограничение скорости {}: {}",
            rate_label(kib),
            limited.join(", ")
        ));
    }
    notes.warnings.extend(unsupported.iter().map(|program| {
        format!(
            "Ограничение скорости {} не применено: у {} нет родного ограничителя",
            rate_label(kib),
            program
        )
    }));
    notes
}

/// Полный след лимитов в журнале задачи: строка про приоритет плюс всё, что
/// получилось с аргументами шагов.
pub fn apply_limits(commands: &mut [ExternalCommand], limits: &Limits) -> LimitNotes {
    let mut notes = LimitNotes::default();
    if let Some(level) = limits.priority {
        notes
            .info
            .push(format!("Приоритет процесса: {}", level.label()));
    }
    let speed = apply_speed_limit(commands, limits.rate());
    notes.info.extend(speed.info);
    notes.warnings.extend(speed.warnings);
    notes
}

/// Единицы в подписи: меню и журнал говорят мегабайтами, а внутрь уходит КиБ/с.
pub fn rate_label(kib_per_sec: u64) -> String {
    if kib_per_sec == 0 {
        return "без ограничения".to_string();
    }
    if kib_per_sec < 1024 {
        return format!("{kib_per_sec} КБ/с");
    }
    let tenths = ((kib_per_sec as f64 / 102.4) + 0.5).floor() / 10.0;
    if (tenths - tenths.trunc()).abs() < f64::EPSILON {
        return format!("{} МБ/с", tenths.trunc() as u64);
    }
    format!("{tenths:.1} МБ/с")
}

/// Команда понижения приоритета уже запущенного процесса. Оболочкой `nice`
/// программа не оборачивается: разборщик строк прогресса выбирается по имени
/// программы (`progress.rs::tracker_for`), а `nice rsync` был бы уже не `rsync`.
///
/// Значение абсолютное и без «-n»: на macOS «-n» читается как надбавка (замер
/// 05.12.2026: два вызова `renice -n 5` подряд дают nice 10), на Linux тот же
/// флаг — новое значение. Абсолютная форма одинакова на обеих системах и
/// повторяется без накопления.
///
/// Групповая форма `-g` сразу после запуска непригодна: `renice 10 -g <pid>` не
/// понизил ни одного процесса в шести прогонах из шести, а `renice -n 10 -g` —
/// в пяти из шести, при нулевом коде выхода и пустом stderr (замер 05.12.2026).
/// Понижается pid шага, дети наследуют его nice при fork (замер: ребёнок,
/// родившийся позже, = 10), а уже успевшие родиться накрываются проверкой ниже.
pub fn priority_command(os: &str, pid: u32, level: Priority) -> (String, Vec<String>) {
    if os == "windows" {
        return (
            "powershell.exe".to_string(),
            vec![
                "-NoProfile".to_string(),
                "-NonInteractive".to_string(),
                "-Command".to_string(),
                format!(
                    "(Get-Process -Id {pid} -ErrorAction Stop).PriorityClass = '{}'",
                    windows_priority_class(level)
                ),
            ],
        );
    }
    (
        "renice".to_string(),
        vec![priority_nice(level).to_string(), "-p".to_string(), pid.to_string()],
    )
}

/// Разбор вывода `ps -o pid=,nice= -g <pgid>`: пары «pid → nice». nice читается
/// знакомым числом: процесс мог быть поднят суперпользователем, и тогда его
/// всё равно понижать можно.
pub fn parse_group_rows(text: &str) -> Vec<(u32, i32)> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let pid = fields.next()?.parse().ok()?;
            let nice = fields.next()?.parse().ok()?;
            Some((pid, nice))
        })
        .collect()
}

/// Сколько проверок состава группы допускается после первого вызова. За три
/// прохода по 30 мс успевает накрыть детей, родившихся во время самого вызова
/// (замер 05.12.2026: восемь прогонов уложились в один-три вызова renice).
const PRIORITY_CHECK_ROUNDS: usize = 4;

/// Аргументы повторного вызова: та же форма, что у `priority_command`, только на
/// список процессов. Больше 64 идентификаторов не передаём: у шага их столько не
/// бывает, а огромный argv читался бы как зависание службы.
fn priority_args(target: u32, pids: &[u32]) -> Vec<String> {
    let mut args: Vec<String> = vec![target.to_string()];
    for pid in pids.iter().take(64) {
        args.push("-p".to_string());
        args.push(pid.to_string());
    }
    args
}

/// Служебный запуск со сбором stderr: отказ обязан быть читаем в журнале задачи,
/// а не сводиться к коду выхода.
fn run_priority_command(program: &str, args: &[String]) -> Result<(), String> {
    let mut builder = Command::new(program);
    builder
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    // Служебный вызов не должен показывать окно консоли поверх приложения.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        builder.creation_flags(0x0800_0000);
    }
    let out = builder
        .output()
        .map_err(|error| format!("не удалось запустить {program}: {error}"))?;
    if out.status.success() {
        return Ok(());
    }
    Err(format!(
        "{program} завершился с кодом {}: {}",
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stderr).trim()
    ))
}

/// Состав группы процессов шага; пустой список — группа уже завершилась.
#[cfg(unix)]
fn read_group(pid: u32) -> Result<Vec<(u32, i32)>, String> {
    let mut builder = Command::new("ps");
    builder
        .args(["-o", "pid=,nice=", "-g", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let out = builder
        .output()
        .map_err(|error| format!("не удалось прочитать состав группы процессов: {error}"))?;
    if !out.status.success() {
        return Err(format!(
            "ps завершился с кодом {}",
            out.status.code().unwrap_or(-1)
        ));
    }
    Ok(parse_group_rows(&String::from_utf8_lossy(&out.stdout)))
}

/// Понижает приоритет шага сразу после запуска: идентификатор занят нашим
/// процессом, а позже он мог бы достаться чужому.
///
/// На Unix результат проверяется по факту: `renice` возвращает ноль и тогда,
/// когда надбавка не легла ни на один процесс (замер 05.12.2026), поэтому молчать
/// об исполнении нельзя. На Windows проверка не делается намеренно: второй прогон
/// PowerShell стоит дороже самой установки класса, а живого прогона на Windows
/// этот слой ещё не имел.
pub fn apply_priority(pid: u32, level: Priority) -> Result<(), String> {
    let (program, args) = priority_command(std::env::consts::OS, pid, level);
    run_priority_command(&program, &args)?;
    #[cfg(unix)]
    {
        confirm_group_priority(&program, pid, priority_nice(level))
    }
    #[cfg(not(unix))]
    {
        Ok(())
    }
}

/// Сколько процессов группы ещё не понижено, и повтор только по ним. Пустая
/// группа означает, что шаг уже завершился, — понижать больше нечего.
#[cfg(unix)]
fn confirm_group_priority(program: &str, pid: u32, target: u32) -> Result<(), String> {
    let mut stragglers: Vec<u32> = Vec::new();
    for round in 0..PRIORITY_CHECK_ROUNDS {
        stragglers = read_group(pid)?
            .iter()
            .filter(|(_, nice)| *nice != target as i32)
            .map(|(pid, _)| *pid)
            .collect();
        if stragglers.is_empty() {
            return Ok(());
        }
        if round + 1 == PRIORITY_CHECK_ROUNDS {
            break;
        }
        run_priority_command(program, &priority_args(target, &stragglers))?;
        std::thread::sleep(std::time::Duration::from_millis(30));
    }
    Err(format!(
        "надбавка легла не на все процессы группы: {:?}",
        stragglers
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(program: &str, args: &[&str]) -> ExternalCommand {
        ExternalCommand::new("Шаг", program, args)
    }

    #[test]
    fn rsync_gets_bwlimit_before_its_operands() {
        let mut plan = vec![command("rsync", &["-a", "--stats", "src/", "dst/"])];
        let notes = apply_speed_limit(&mut plan, Some(2048));
        assert_eq!(plan[0].args[0], "--bwlimit=2048");
        assert_eq!(
            plan[0].args[1..],
            [
                "-a".to_string(),
                "--stats".to_string(),
                "src/".to_string(),
                "dst/".to_string()
            ],
            "лимит вставлен в опции, пути шага не уехали за операнды"
        );
        assert_eq!(notes.info, vec!["Ограничение скорости 2 МБ/с: rsync".to_string()]);
        assert!(notes.warnings.is_empty());
    }

    #[test]
    fn scp_limit_is_recounted_from_kibibytes_to_kilobits() {
        let mut plan = vec![command("scp", &["-s", "-r", "-p", "host:/a", "/b"])];
        let notes = apply_speed_limit(&mut plan, Some(1000));
        assert_eq!(plan[0].args, ["-l", "8192", "-s", "-r", "-p", "host:/a", "/b"]);
        assert_eq!(scp_kbit(1000), 8192);
        assert_eq!(scp_kbit(1), 9, "8.192 Кбит/с округлены вверх, а не в ноль");
        assert_eq!(scp_kbit(0), 1, "нулевой лимит не превращается в выключенный флаг");
        assert_eq!(notes.info, vec!["Ограничение скорости 1000 КБ/с: scp"]);
    }

    #[test]
    fn robocopy_switch_goes_after_the_directories() {
        let mut plan = vec![command(
            "Robocopy.exe",
            &["C:\\src", "C:\\dst", "/E", "/R:1", "/NFL", "/NP"],
        )];
        let notes = apply_speed_limit(&mut plan, Some(2048));
        assert_eq!(robocopy_ipg_millis(2048), 31);
        assert_eq!(plan[0].args.last().unwrap(), "/IPG::31");
        assert_eq!(plan[0].args[0], "C:\\src", "каталоги остались первыми");
        assert_eq!(notes.info, vec!["Ограничение скорости 2 МБ/с: Robocopy.exe"]);
    }

    #[test]
    fn robocopy_pause_never_becomes_zero() {
        assert_eq!(robocopy_ipg_millis(64_000), 1);
        assert_eq!(robocopy_ipg_millis(1_000_000), 1);
        assert_eq!(robocopy_ipg_millis(64), 1000);
        assert_eq!(throttle_args("cp", 0), None, "нулевой лимит — это выключено");
    }

    #[test]
    fn a_plan_without_a_throttle_capable_program_says_so() {
        let mut plan = vec![
            command("mkdir", &["--", "/tmp/stage"]),
            command("cp", &["-a", "--", "src", "/tmp/stage"]),
            command("cp", &["-a", "--", "other", "/tmp/stage"]),
        ];
        let notes = apply_speed_limit(&mut plan, Some(512));
        assert!(notes.info.is_empty(), "применять нечего — хвастаться нечем");
        assert_eq!(notes.warnings.len(), 2, "по строке на программу, а не на шаг");
        assert_eq!(
            notes.warnings[1],
            "Ограничение скорости 512 КБ/с не применено: у cp нет родного ограничителя"
        );
        assert!(notes.warnings[0].contains("у mkdir нет родного ограничителя"));
        assert_eq!(plan[1].args, ["-a", "--", "src", "/tmp/stage"]);
        assert_eq!(plan[0].args, ["--", "/tmp/stage"]);
    }

    #[test]
    fn mixed_plan_limits_what_it_can() {
        let mut plan = vec![
            command("cp", &["-a", "--", "src", "/tmp/stage"]),
            command("rsync", &["-a", "src/", "dst/"]),
        ];
        let notes = apply_speed_limit(&mut plan, Some(1024));
        assert_eq!(notes.info, vec!["Ограничение скорости 1 МБ/с: rsync"]);
        assert_eq!(notes.warnings.len(), 1);
        assert!(notes.warnings[0].starts_with("Ограничение скорости 1 МБ/с не применено: у cp"));
    }

    #[test]
    fn applying_a_limit_twice_does_not_stack_switches() {
        let mut plan = vec![command("rsync", &["-a", "src/", "dst/"])];
        apply_speed_limit(&mut plan, Some(2048));
        let notes = apply_speed_limit(&mut plan, Some(4096));
        assert_eq!(
            plan[0]
                .args
                .iter()
                .filter(|arg| arg.starts_with("--bwlimit"))
                .count(),
            1
        );
        assert!(notes.is_empty(), "второй лимит того же шага не объявляется");
    }

    #[test]
    fn empty_limits_leave_the_plan_and_journal_untouched() {
        let before = vec![command("rsync", &["-a", "src/", "dst/"])];
        let mut plan = before.clone();
        let notes = apply_limits(&mut plan, &Limits::default());
        assert!(notes.is_empty());
        assert_eq!(plan, before);
    }

    #[test]
    fn zero_rate_reads_as_no_limit() {
        let mut plan = vec![command("rsync", &["-a", "src/", "dst/"])];
        let notes = apply_limits(&mut plan, &Limits { kib_per_sec: Some(0), priority: None });
        assert!(notes.is_empty());
        assert!(!plan[0].args[0].starts_with("--bwlimit"));
    }

    /// `apply_speed_limit` публичная и принимает число напрямую, а не только через
    /// `Limits`: нулевой КиБ/с обязан остаться «выключено», потому что `rsync`
    /// читает `--bwlimit=0` как «без ограничения», а `scp -l 0` — как нулевую
    /// скорость, то есть как зависание.
    #[test]
    fn apply_speed_limit_ignores_a_zero_rate_of_its_own() {
        let mut plan = vec![command("scp", &["-r", "src", "dst"])];
        let notes = apply_speed_limit(&mut plan, Some(0));

        assert!(notes.is_empty(), "нулевой лимит — не обещание: {notes:?}");
        assert_eq!(plan[0].args, vec!["-r", "src", "dst"]);
        // Ноль отсекается и на уровне переключателя: `rsync --bwlimit=0` читается как
        // «без ограничения», а `scp -l 0` — как нулевая скорость, то есть зависание.
        assert_eq!(throttle_args("rsync", 0), None);
        assert_eq!(throttle_args("robocopy", 0), None);
    }

    #[test]
    fn absurd_rate_stops_at_the_ceiling() {
        let raw = Limits { kib_per_sec: Some(9_000_000_000), priority: Some(Priority::Low) };
        let clean = raw.sanitized();
        assert_eq!(clean.kib_per_sec, Some(MAX_KIB_PER_SEC));
        assert_eq!(clean.priority, raw.priority);
        assert_eq!(Limits { kib_per_sec: Some(0), priority: None }.sanitized().kib_per_sec, None);
        assert_eq!(Limits { kib_per_sec: Some(256), priority: None }.sanitized().kib_per_sec, Some(256));
    }

    #[test]
    fn priority_note_names_the_level_and_survives_without_a_rate() {
        let mut plan = vec![command("cp", &["-a", "--", "src", "dst"])];
        let notes = apply_limits(
            &mut plan,
            &Limits { kib_per_sec: None, priority: Some(Priority::Idle) },
        );
        assert_eq!(notes.info, vec!["Приоритет процесса: минимальный".to_string()]);
        assert!(notes.warnings.is_empty());
    }

    #[test]
    fn nice_delta_only_lowers_priority_on_both_platforms() {
        assert_eq!(priority_nice(Priority::Low), 10);
        assert_eq!(priority_nice(Priority::Idle), 19);
        assert_eq!(windows_priority_class(Priority::Low), "BelowNormal");
        assert_eq!(windows_priority_class(Priority::Idle), "Idle");
    }

    #[test]
    fn unix_priority_sets_the_absolute_value_for_the_step_pid() {
        let (program, args) = priority_command("macos", 4242, Priority::Low);
        assert_eq!(program, "renice");
        assert_eq!(args, ["10", "-p", "4242"]);
        let (_, idle) = priority_command("linux", 4242, Priority::Idle);
        assert_eq!(idle, ["19", "-p", "4242"]);
    }

    #[test]
    fn group_rows_keep_the_pids_and_the_sign_of_nice() {
        assert_eq!(
            parse_group_rows(" 111  10 /bin/sh\n 222   0\n"),
            vec![(111, 10), (222, 0)]
        );
        assert_eq!(parse_group_rows("333 -5"), vec![(333, -5)]);
        // Пустой вывод, заголовок и строка без числа не роняют разбор: группа могла
        // уже завершиться, и это не ошибка.
        assert!(parse_group_rows("").is_empty());
        assert!(parse_group_rows("  PID  NICE\n").is_empty());
        assert!(parse_group_rows("333\n").is_empty());
        assert!(parse_group_rows("не число тоже не pid").is_empty());
    }

    #[test]
    fn windows_priority_uses_the_class_of_the_running_pid() {
        let (program, args) = priority_command("windows", 4242, Priority::Idle);
        assert_eq!(program, "powershell.exe");
        assert_eq!(args[0], "-NoProfile");
        assert_eq!(args[1], "-NonInteractive");
        assert_eq!(args[2], "-Command");
        assert_eq!(
            args[3],
            "(Get-Process -Id 4242 -ErrorAction Stop).PriorityClass = 'Idle'"
        );
    }

    #[test]
    fn rate_label_keeps_the_unit_the_menu_promises() {
        assert_eq!(rate_label(0), "без ограничения");
        assert_eq!(rate_label(256), "256 КБ/с");
        assert_eq!(rate_label(1024), "1 МБ/с");
        assert_eq!(rate_label(1536), "1.5 МБ/с");
        assert_eq!(rate_label(10_240), "10 МБ/с");
        assert_eq!(rate_label(1086), "1.1 МБ/с", "10.6 десятидных МБ округляются вверх");
        assert_eq!(rate_label(10_752), "10.5 МБ/с");
    }

    #[cfg(unix)]
    #[test]
    fn a_throttled_rsync_step_really_runs_slower() {
        let dir = crate::test_sandbox("limits-bwlimit");
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("one-mib.bin");
        std::fs::write(
            &source,
            std::iter::repeat(0x5au8).take(1024 * 1024).collect::<Vec<u8>>(),
        )
        .unwrap();
        let started = std::time::Instant::now();
        let status = Command::new("rsync")
            .args(["--bwlimit=512", "-a", "--", "one-mib.bin", "copy.bin"])
            .current_dir(&dir)
            .status()
            .unwrap();
        let took = started.elapsed();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(status.success(), "openrsync отверг --bwlimit: {status:?}");
        // 1 МиБ при 512 КиБ/с — около двух секунд. Без ограничителя тот же шаг на
        // этом диске занимает десятки миллисекунд, поэтому проверка ловит и
        // случай, когда флаг уехал не туда и был тихо проигнорирован.
        assert!(
            took.as_millis() >= 1_500,
            "лимит не замедлил шаг: {took:?} вместо ожидания около 2 с"
        );
    }

    #[cfg(unix)]
    #[test]
    fn apply_priority_lowers_the_whole_process_group() {
        use std::os::unix::process::CommandExt;

        fn group_rows(pid: u32) -> Vec<(i32, String)> {
            let text = Command::new("ps")
                .args(["-o", "nice=,args=", "-g", &pid.to_string()])
                .output()
                .map(|output| String::from_utf8_lossy(&output.stdout).to_string())
                .unwrap_or_default();
            text.lines()
                .filter_map(|line| {
                    let line = line.trim();
                    let (nice, args) = line.split_once(char::is_whitespace)?;
                    Some((nice.parse().ok()?, args.trim().to_string()))
                })
                .collect()
        }

        fn group_nice(pid: u32) -> Vec<i32> {
            group_rows(pid).into_iter().map(|(nice, _)| nice).collect()
        }

        // Считаем именно фоновые `sleep 30`: foreground `sleep 1` тоже член
        // группы, и по одному числу процессов он засчитывался вместо ребёнка,
        // рождённого после понижения (замер 06.12.2026 — тест проходил за
        // 0.12 с, то есть третьего `sleep 30` в выборке не было).
        fn group_wakes(pid: u32) -> usize {
            group_rows(pid)
                .into_iter()
                .filter(|(_, args)| args == "sleep 30")
                .count()
        }

        // Ожидание по условию, а не по часам. Фиксированный сон не дожидался
        // третьего ребёнка под параллельными прогонами (рядом идут vitest и cargo),
        // и проверка падала на скорости планировщика, а не на надбавке (#243).
        // Бюджет заведомо короче времени жизни детей, поэтому недосбор группы
        // остаётся падением, а не зелёным пропуском.
        fn wait_group(pid: u32, want: usize, budget: usize) -> Vec<i32> {
            for _ in 0..budget {
                if group_wakes(pid) >= want {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            group_nice(pid)
        }

        // Надбавка сравнивается с текущим nice самого тестового бинарника, а не с
        // нулём: в фоновом прогоне (detached-драйвер по ssh) macOS даёт процессу
        // 5, и дети наследуют его — прежнее сравнение ловило окружение, а не
        // поведение (замер 06.12.2026: «до [5, 5, 5, 5]» при зелёном прогоне того
        // же дерева из интерактивной сессии).
        fn own_nice() -> i32 {
            Command::new("ps")
                .args(["-o", "nice=", "-p", &std::process::id().to_string()])
                .output()
                .ok()
                .and_then(|output| {
                    String::from_utf8_lossy(&output.stdout).trim().parse().ok()
                })
                .unwrap_or(0)
        }

        let parent = own_nice();
        let target = priority_nice(Priority::Low) as i32;
        // Понижение возможно только вниз по шкале: если окружение уже поставило
        // processes ниже цели, `renice` ответил бы «Operation not permitted», и
        // падение надо объяснять средой, а не формой группы.
        assert!(
            parent < target,
            "проверке нужен процесс с nice ниже {target}, в окружении — {parent}"
        );

        // Третий `sleep` рождается уже после понижения: он обязан унаследовать nice
        // оболочки, иначе «приоритет процесса шага» значил бы меньше обещанного.
        let mut child = Command::new("/bin/sh")
            .args(["-c", "sleep 30 & sleep 30 & sleep 1; sleep 30 & wait"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .unwrap();
        let pid = child.id();
        // Дети оболочки появляются не мгновенно: ждём группу целиком, иначе
        // проверка зависела бы от скорости планировщика, а не от надбавки.
        let before = wait_group(pid, 2, 100);
        let result = apply_priority(pid, Priority::Low);
        let after = wait_group(pid, 3, 200);
        // Сигнал уходит группе, а не только оболочке: `child.kill()` оставил бы
        // фоновые `sleep` досчитывать свои 30 с после конца проверки.
        let _ = Command::new("/bin/kill").args(["-TERM", &format!("-{pid}")]).status();
        let _ = child.wait();

        assert!(
            before.len() >= 3 && before.iter().all(|value| *value == parent),
            "группа не успела собраться до понижения: до {before:?}, у процесса {parent}"
        );
        assert!(result.is_ok(), "renice не прошёл: {result:?}");
        assert!(
            after.len() >= 4 && after.iter().all(|value| *value == target),
            "надбавка легла не на всех: до {before:?}, после {after:?}"
        );
    }

    /// Заметка о непониженном приоритете читается только вместе с причиной: без
    /// stderr службы в журнале осталось бы «не понижено» и ни одного объяснения.
    /// Формулировка у `renice` платформенная, поэтому проверяется непустая строка,
    /// а не её текст.
    #[test]
    #[cfg(unix)]
    fn a_refused_priority_change_carries_the_reason() {
        let error = apply_priority(u32::MAX, Priority::Low)
            .expect_err("несуществующему процессу приоритет не ставится");

        assert!(error.starts_with("renice"), "в отказе нет имени службы: {error}");
        let reason = error.split(": ").skip(1).last().unwrap_or_default().trim();
        assert!(!reason.is_empty(), "в отказе нет строки службы: {error}");
    }
}
