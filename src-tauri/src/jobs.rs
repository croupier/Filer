//! Фоновые задачи: запуск запланированных команд, разбор вывода и отмена.
//!
//! Каждая задача — последовательность внешних процессов. Один процесс = один
//! шаг прогресса, поэтому отмена и статус получаются на уровне файла, а не
//! всего выделения.

use crate::platform::{is_error_line, plan, ExternalCommand, Task};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, Read};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const JOB_EVENT: &str = "job://progress";
pub const JOB_IDLE_EVENT: &str = "job://idle";

/// Строк вывода на одну команду: лог robocopy на дереве из тысяч файлов съедает
/// память, а полезны ошибки и последние строки.
const MAX_OUTPUT_LINES: usize = 2000;

/// Сколько процесс молчит после своего выхода, прежде чем считаем, что трубы
/// держит наследник. Самого копирования это не касается: ждём закрытия вывода уже
/// завершившегося процесса, поэтому живой долгий файл не пострадает.
const EXIT_PIPE_GRACE: Duration = Duration::from_secs(10);

/// Интервал опроса watchdog'а: с такой задержкой замечаются и выход процесса, и
/// отмена задачи.
const WATCHDOG_TICK: Duration = Duration::from_millis(250);

/// Живой процесс не убиваем: большая копия может честно молчать дольше.
/// Через минуту тишины предупреждаем пользователя и повторяем раз в 5 минут.
const IDLE_WARNING: Duration = Duration::from_secs(60);
const IDLE_REPEAT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Started,
    Running,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobEvent {
    pub id: String,
    pub status: JobStatus,
    pub label: String,
    pub step: usize,
    pub total: usize,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    pub output: Vec<String>,
    pub succeeded: usize,
    pub failed: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobIdleEvent {
    pub id: String,
    pub label: String,
    pub quiet_seconds: u64,
}

#[derive(Debug)]
struct CommandOutput {
    lines: Vec<String>,
    warnings: Vec<String>,
}

#[derive(Default)]
struct Slot {
    cancelled: bool,
    pid: Option<u32>,
}

type SharedSlot = Arc<Mutex<Slot>>;
type IdleCallback = Arc<dyn Fn(u64) + Send + Sync + 'static>;

/// Реестр живых задач. Ключ — идентификатор, выданный фронтенду.
#[derive(Default)]
pub struct Jobs {
    slots: Mutex<HashMap<String, SharedSlot>>,
    counter: Mutex<u64>,
}

impl Jobs {
    fn lock<'a, T>(&'a self, field: &'a Mutex<T>) -> MutexGuard<'a, T> {
        field
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn next_id(&self) -> String {
        let mut counter = self.lock(&self.counter);
        *counter += 1;
        format!("job-{counter}")
    }

    fn insert(&self, id: &str, slot: SharedSlot) {
        self.lock(&self.slots).insert(id.to_string(), slot);
    }

    fn remove(&self, id: &str) {
        self.lock(&self.slots).remove(id);
    }

    fn get(&self, id: &str) -> Option<SharedSlot> {
        self.lock(&self.slots).get(id).cloned()
    }
}

#[tauri::command]
pub async fn run_task(app: AppHandle, task: Task) -> Result<String, String> {
    let commands = plan(&task);
    if commands.is_empty() {
        if let Some(reason) = crate::sync::remote_transfer_error(&task) {
            return Err(reason);
        }
        return Err("Задача не содержит ни одной команды".to_string());
    }

    let id = {
        let jobs = app.state::<Jobs>();
        let id = jobs.next_id();
        jobs.insert(&id, Arc::new(Mutex::new(Slot::default())));
        id
    };
    let slot = app
        .state::<Jobs>()
        .get(&id)
        .ok_or_else(|| "Задача не зарегистрирована".to_string())?;

    emit(
        &app,
        &id,
        JobStatus::Started,
        &commands[0].label,
        0,
        commands.len(),
        Vec::new(),
        Vec::new(),
        Vec::new(),
        0,
        0,
    );

    let runner = app.clone();
    let finished_id = id.clone();
    tauri::async_runtime::spawn(async move {
        let blocking_app = runner.clone();
        let blocking_id = finished_id.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            execute(&blocking_app, &blocking_id, &commands, &slot);
        })
        .await;
        runner.state::<Jobs>().remove(&finished_id);
    });

    Ok(id)
}

#[tauri::command]
pub fn cancel_job(app: AppHandle, id: String) -> Result<(), String> {
    let Some(slot) = app.state::<Jobs>().get(&id) else {
        return Ok(());
    };
    let pid = {
        let mut slot = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        slot.cancelled = true;
        slot.pid
    };
    if let Some(pid) = pid {
        terminate(pid);
    }
    Ok(())
}

fn execute(app: &AppHandle, id: &str, commands: &[ExternalCommand], slot: &SharedSlot) {
    let total = commands.len();
    let mut errors: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut output: Vec<String> = Vec::new();
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let mut previous_failed = false;

    for (index, command) in commands.iter().enumerate() {
        if is_cancelled(slot) {
            emit(
                app,
                id,
                JobStatus::Cancelled,
                &command.label,
                index,
                total,
                errors,
                warnings,
                output,
                succeeded,
                failed,
            );
            return;
        }
        if !command_allowed(command, previous_failed) {
            warnings.push(format!(
                "{}: пропущено после ошибки предыдущего шага",
                command.label
            ));
            cap_lines(&mut warnings);
            continue;
        }
        let idle_app = app.clone();
        let idle_id = id.to_string();
        let idle_label = command.label.clone();
        let on_idle: IdleCallback = Arc::new(move |quiet_seconds| {
            let _ = idle_app.emit(
                JOB_IDLE_EVENT,
                JobIdleEvent {
                    id: idle_id.clone(),
                    label: idle_label.clone(),
                    quiet_seconds,
                },
            );
        });
        match run_one_inner(command, slot, Some(on_idle)) {
            Ok(result) => {
                let command_errors: Vec<String> = result
                    .lines
                    .iter()
                    .filter(|line| is_error_line(line))
                    .map(|line| format!("{}: {line}", command.label))
                    .collect();
                if command_errors.is_empty() {
                    succeeded += 1;
                    previous_failed = false;
                } else {
                    failed += 1;
                    previous_failed = true;
                }
                warnings.extend(result.warnings);
                errors.extend(command_errors);
                output.extend(result.lines);
            }
            Err(reason) => {
                if !is_cancelled(slot) {
                    failed += 1;
                    previous_failed = true;
                    errors.push(format!("{}: {reason}", command.label));
                }
            }
        }
        cap_lines(&mut errors);
        cap_lines(&mut warnings);
        cap_lines(&mut output);
        emit(
            app,
            id,
            JobStatus::Running,
            &command.label,
            index + 1,
            total,
            errors.clone(),
            warnings.clone(),
            output.clone(),
            succeeded,
            failed,
        );
    }

    let status = if is_cancelled(slot) {
        JobStatus::Cancelled
    } else if errors.is_empty() {
        JobStatus::Done
    } else {
        JobStatus::Failed
    };
    let label = commands
        .last()
        .map(|command| command.label.clone())
        .unwrap_or_default();
    emit(
        app, id, status, &label, total, total, errors, warnings, output, succeeded, failed,
    );
}

fn run_one(command: &ExternalCommand, slot: &SharedSlot) -> Result<CommandOutput, String> {
    run_one_inner(command, slot, None)
}

fn run_one_inner(
    command: &ExternalCommand,
    slot: &SharedSlot,
    on_idle: Option<IdleCallback>,
) -> Result<CommandOutput, String> {
    let mut child = Command::new(&command.program)
        .args(&command.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("не удалось запустить {}: {error}", command.program))?;

    let pid = child.id();
    {
        let mut slot = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if slot.cancelled {
            let _ = child.kill();
            let _ = child.wait();
            return Err("задача отменена".to_string());
        }
        slot.pid = Some(pid);
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let started = Instant::now();
    let activity = Arc::new(AtomicU64::new(0));
    let exited = Arc::new(AtomicBool::new(false));
    let readers_done = Arc::new(AtomicBool::new(false));
    let orphaned = Arc::new(AtomicBool::new(false));

    // Ожидание вынесено из потока чтения: `wait()` не зависит от труб, поэтому
    // выход процесса виден, даже когда читатель всё ещё блокирован выводом.
    let waiter_exit = Arc::clone(&exited);
    let waiter = std::thread::spawn(move || {
        let status = child.wait();
        waiter_exit.store(true, Ordering::Release);
        status
    });
    let watchdog = watch_pipes(
        pid,
        started,
        &activity,
        &exited,
        &readers_done,
        &orphaned,
        on_idle,
    );

    // stderr читается отдельным потоком: иначе процесс, заполнивший обе трубы,
    // дожидается читателя, а читатель — процесса.
    let stderr_activity = Arc::clone(&activity);
    let stderr_thread = std::thread::spawn(move || {
        stderr
            .map(|pipe| collect_lines(pipe, stderr_activity, started))
            .unwrap_or_default()
    });
    let mut lines = stdout
        .map(|pipe| collect_lines(pipe, Arc::clone(&activity), started))
        .unwrap_or_default();

    let status = waiter
        .join()
        .map_err(|_| format!("ожидание {} паниковало", command.program))?;
    lines.extend(stderr_thread.join().unwrap_or_default());
    readers_done.store(true, Ordering::Release);
    watchdog.thread().unpark();
    let _ = watchdog.join();
    slot.lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .pid = None;

    if orphaned.load(Ordering::Relaxed) {
        return Err(format!(
            "процесс завершился, но трубы держали потомки — дерево прервано через {} с",
            EXIT_PIPE_GRACE.as_secs()
        ));
    }

    let status = status.map_err(|error| error.to_string())?;
    if command.succeeded(status.code()) {
        let warnings = if command.report_skipped {
            skipped_transfer_warning(&command.label, &lines)
        } else {
            Vec::new()
        };
        Ok(CommandOutput { lines, warnings })
    } else {
        let detail = lines
            .iter()
            .find(|line| is_error_line(line))
            .cloned()
            .unwrap_or_else(|| format!("код возврата {:?}", status.code()));
        Err(detail)
    }
}

/// Обрывает вечное чтение чужих труб: как только процесс вышел и с этого момента
/// в выводе тишина дольше `EXIT_PIPE_GRACE`, убиваем дерево процессов.
fn watch_pipes(
    pid: u32,
    started: Instant,
    activity: &Arc<AtomicU64>,
    exited: &Arc<AtomicBool>,
    readers_done: &Arc<AtomicBool>,
    orphaned: &Arc<AtomicBool>,
    on_idle: Option<IdleCallback>,
) -> std::thread::JoinHandle<()> {
    let (activity, exited, readers_done, orphaned) = (
        Arc::clone(activity),
        Arc::clone(exited),
        Arc::clone(readers_done),
        Arc::clone(orphaned),
    );
    let mut last_idle_report = None;
    std::thread::spawn(move || loop {
        if readers_done.load(Ordering::Acquire) {
            return;
        }
        let quiet = started
            .elapsed()
            .saturating_sub(Duration::from_millis(activity.load(Ordering::Relaxed)));
        if exited.load(Ordering::Acquire) && quiet >= EXIT_PIPE_GRACE {
            orphaned.store(true, Ordering::Relaxed);
            terminate(pid);
            return;
        }
        if !exited.load(Ordering::Acquire)
            && idle_report_due(quiet, last_idle_report, IDLE_WARNING, IDLE_REPEAT)
        {
            last_idle_report = Some(quiet);
            if let Some(callback) = &on_idle {
                callback(quiet.as_secs());
            }
        }
        std::thread::park_timeout(WATCHDOG_TICK);
    })
}

fn command_allowed(command: &ExternalCommand, previous_failed: bool) -> bool {
    !previous_failed || !command.requires_success
}

fn idle_report_due(
    quiet: Duration,
    last_report: Option<Duration>,
    warning: Duration,
    repeat: Duration,
) -> bool {
    quiet >= warning
        && match last_report {
            Some(last) => quiet.saturating_sub(last) >= repeat,
            None => true,
        }
}

/// Суммарный вывод задачи тоже ограничен: тысяча файлов — это тысяча отдельных
/// команд, и без среза список разрастался бы на каждом шаге прогресса. Полезнее
/// последние строки, поэтому срезаем начало.
fn cap_lines(lines: &mut Vec<String>) {
    if lines.len() > MAX_OUTPUT_LINES {
        lines.drain(..lines.len() - MAX_OUTPUT_LINES);
    }
}

/// Построчный разбор трубы: отмечаем время последней строки для watchdog'а и
/// держим хвост объёма. Из отброшенного сохраняем первую ошибку, иначе обрезанный
/// лог превратился бы в молчаливый успех.
fn collect_lines<R: Read>(pipe: R, activity: Arc<AtomicU64>, started: Instant) -> Vec<String> {
    let mut reader = std::io::BufReader::new(pipe);
    let mut buffer: Vec<u8> = Vec::new();
    let mut kept: VecDeque<String> = VecDeque::with_capacity(MAX_OUTPUT_LINES);
    let mut first_error: Option<String> = None;
    let mut dropped = 0usize;

    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                activity.store(started.elapsed().as_millis() as u64, Ordering::Relaxed);
                // Консольные утилиты Windows пишут в OEM-кодировке, поэтому биты
                // декодируем с потерями: иначе кириллица в пути оборвала бы разбор
                // всего остального лога вместе с его ошибками.
                let decoded = String::from_utf8_lossy(&buffer);
                let line = decoded.trim();
                if line.is_empty() {
                    continue;
                }
                if first_error.is_none() && is_error_line(line) {
                    first_error = Some(line.to_string());
                }
                if kept.len() == MAX_OUTPUT_LINES {
                    kept.pop_front();
                    dropped += 1;
                }
                kept.push_back(line.to_string());
            }
        }
    }

    let mut lines: Vec<String> = Vec::with_capacity(kept.len() + 2);
    if dropped > 0 {
        lines.push(format!("пропущено строк вывода: {dropped}"));
        if !kept.iter().any(|line| is_error_line(line)) {
            lines.extend(first_error);
        }
    }
    lines.extend(kept);
    lines
}

fn is_cancelled(slot: &SharedSlot) -> bool {
    slot.lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .cancelled
}

/// Убиваем всё дерево процессов: cmd и PowerShell оставляют живых детей.
fn terminate(pid: u32) {
    let text = pid.to_string();
    let on_windows = std::env::consts::OS == "windows";
    let program = if on_windows { "taskkill.exe" } else { "kill" };
    let args: Vec<&str> = if on_windows {
        vec!["/PID", &text, "/T", "/F"]
    } else {
        vec!["-TERM", &text]
    };
    let Ok(mut killer) = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return;
    };
    // Ждём саму утилиту: иначе на POSIX каждая отмена оставляла бы зомби.
    let _ = killer.wait();
}

/// Сводка Robocopy состоит из трёх строк по шесть чисел: каталоги, файлы,
/// байты. Названия строк локализованы, поэтому разбираем только структуру.
fn skipped_transfer_warning(label: &str, lines: &[String]) -> Vec<String> {
    let rows: Vec<Vec<usize>> = lines
        .iter()
        .rev()
        .filter_map(|line| {
            let (_, values) = line.split_once(':')?;
            let numbers: Vec<usize> = values
                .split_whitespace()
                .filter_map(|value| value.parse().ok())
                .collect();
            (numbers.len() == 6).then_some(numbers)
        })
        .take(3)
        .collect();
    if rows.len() < 3 {
        return Vec::new();
    }
    let directories = &rows[2];
    let files = &rows[1];
    let skipped = if files.first().is_some_and(|total| *total > 0) {
        files.get(2).copied().unwrap_or(0)
    } else {
        directories.get(2).copied().unwrap_or(0)
    };
    if skipped == 0 {
        return Vec::new();
    }
    let kind = if files.first().is_some_and(|total| *total > 0) {
        "файлов"
    } else {
        "каталогов"
    };
    vec![format!(
        "{label}: Robocopy пропустил {kind}: {skipped}; они не были изменены"
    )]
}

fn emit(
    app: &AppHandle,
    id: &str,
    status: JobStatus,
    label: &str,
    step: usize,
    total: usize,
    errors: Vec<String>,
    warnings: Vec<String>,
    output: Vec<String>,
    succeeded: usize,
    failed: usize,
) {
    let _ = app.emit(
        JOB_EVENT,
        JobEvent {
            id: id.to_string(),
            status,
            label: label.to_string(),
            step,
            total,
            errors,
            warnings,
            output,
            succeeded,
            failed,
        },
    );
}
#[cfg(test)]
mod tests {
    use super::*;

    fn collect_bytes(bytes: &[u8]) -> Vec<String> {
        collect_lines(bytes, Arc::new(AtomicU64::new(0)), Instant::now())
    }

    fn collect(text: &str) -> Vec<String> {
        collect_bytes(text.as_bytes())
    }

    fn echo_command(text: &str) -> ExternalCommand {
        #[cfg(windows)]
        {
            ExternalCommand::new("эхо", "cmd.exe", &["/c", "echo", text])
        }
        #[cfg(not(windows))]
        {
            ExternalCommand::new(
                "эхо",
                "sh",
                &["-c", "printf '%s\\n' \"$1\"", "filer-echo", text],
            )
        }
    }

    #[test]
    fn dependent_cleanup_is_skipped_after_failed_copy() {
        let cleanup = ExternalCommand::new("Удалить источник", "rm", &["-rf", "a"]).after_success();
        let independent = ExternalCommand::new("Скопировать", "scp", &["a", "b"]);
        assert!(!command_allowed(&cleanup, true));
        assert!(command_allowed(&cleanup, false));
        assert!(command_allowed(&independent, true));
    }

    #[test]
    fn idle_warning_waits_for_threshold_and_repeats_after_interval() {
        let warning = Duration::from_secs(60);
        let repeat = Duration::from_secs(300);
        assert!(!idle_report_due(
            Duration::from_secs(59),
            None,
            warning,
            repeat
        ));
        assert!(idle_report_due(
            Duration::from_secs(60),
            None,
            warning,
            repeat
        ));
        assert!(!idle_report_due(
            Duration::from_secs(200),
            Some(Duration::from_secs(60)),
            warning,
            repeat
        ));
        assert!(idle_report_due(
            Duration::from_secs(360),
            Some(Duration::from_secs(60)),
            warning,
            repeat
        ));
    }

    #[test]
    fn short_output_is_kept_as_is() {
        assert_eq!(collect("готово\n\n"), vec!["готово".to_string()]);
    }

    #[test]
    fn long_output_keeps_tail_and_first_error() {
        let total = MAX_OUTPUT_LINES + 500;
        let mut text = String::from("ERROR: диск недоступен\n");
        for index in 0..total {
            text.push_str(&format!("строка {index}\n"));
        }
        let lines = collect(&text);
        assert!(lines.len() <= MAX_OUTPUT_LINES + 2);
        assert_eq!(lines.last().unwrap(), &format!("строка {}", total - 1));
        assert!(lines.iter().any(|line| line.starts_with("ERROR:")));
        assert!(lines
            .iter()
            .any(|line| line.starts_with("пропущено строк вывода:")));
    }

    #[test]
    fn aggregate_is_capped_to_tail() {
        let mut lines: Vec<String> = (0..MAX_OUTPUT_LINES + 10)
            .map(|index| index.to_string())
            .collect();
        cap_lines(&mut lines);
        assert_eq!(lines.len(), MAX_OUTPUT_LINES);
        assert_eq!(lines.first().unwrap(), "10");
    }

    /// Консоль Windows пишет в OEM-кодировке: байты вне UTF-8 не должны обрывать
    /// разбор, иначе хвост лога и его ошибки пропали бы молча.
    #[test]
    fn undecodable_bytes_do_not_stop_the_reader() {
        let bytes = [
            b"ok\n".as_slice(),
            &[0xE3, 0xE0, 0x0A],
            b"ERROR: fatal\n".as_slice(),
        ]
        .concat();
        let lines = collect_bytes(&bytes);
        assert!(lines.iter().any(|line| line == "ok"));
        assert!(lines.iter().any(|line| line.starts_with("ERROR:")));
    }

    /// Живой процесс проверяет порядок потоков: `wait()` в отдельном потоке не
    /// должен удерживать читателей, иначе задача висела бы после каждой команды.
    #[test]
    fn finished_process_returns_without_waiting_for_a_hang() {
        let slot = Arc::new(Mutex::new(Slot::default()));
        let command = echo_command("FILER-ECHO");
        let start = Instant::now();
        let result = run_one(&command, &slot).expect("процесс должен завершиться успешно");
        assert!(result.lines.iter().any(|line| line.contains("FILER-ECHO")));
        assert!(start.elapsed() < EXIT_PIPE_GRACE);
        assert!(slot.lock().unwrap().pid.is_none());
    }

    #[test]
    fn cancelled_task_does_not_start_another_command() {
        let slot = Arc::new(Mutex::new(Slot {
            cancelled: true,
            pid: None,
        }));
        let command = echo_command("MUST-NOT-RUN");

        let error = run_one(&command, &slot).expect_err("отменённая задача не должна запускаться");

        assert!(error.contains("отменена"));
        assert!(slot.lock().unwrap().pid.is_none());
    }

    #[test]
    fn robocopy_summary_reports_skipped_files_without_language_dependency() {
        let lines = [
            "Каталоги : 1 1 0 0 0 0",
            "Файлы : 1 0 1 0 0 0",
            "Байты : 3 0 3 0 0 0",
        ]
        .map(str::to_string);

        let warnings = skipped_transfer_warning("Скопировать", &lines);
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("пропустил файлов: 1"));
    }

    #[test]
    fn robocopy_summary_reports_skipped_directories_when_no_files_were_listed() {
        let lines = [
            "Каталоги : 2 0 2 0 0 0",
            "Файлы : 0 0 0 0 0 0",
            "Байты : 0 0 0 0 0 0",
        ]
        .map(str::to_string);

        let warnings = skipped_transfer_warning("Переместить", &lines);
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("пропустил каталогов: 2"));
    }

    #[test]
    fn robocopy_summary_without_skips_has_no_warning() {
        let lines = [
            "Dirs : 1 1 0 0 0 0",
            "Files : 1 1 0 0 0 0",
            "Bytes : 3 3 0 0 0 0",
        ]
        .map(str::to_string);

        assert!(skipped_transfer_warning("Скопировать", &lines).is_empty());
    }
}
