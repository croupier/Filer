//! Фоновые задачи: запуск запланированных команд, разбор вывода и отмена.
//!
//! Каждая задача — последовательность внешних процессов. Один процесс = один
//! шаг прогресса, поэтому отмена и статус получаются на уровне файла, а не
//! всего выделения.

use crate::platform::{is_error_line, plan, ExternalCommand, Task};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, Read};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager};

pub const JOB_EVENT: &str = "job://progress";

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
    pub output: Vec<String>,
}

#[derive(Default)]
struct Slot {
    cancelled: bool,
    pid: Option<u32>,
}

type SharedSlot = Arc<Mutex<Slot>>;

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
    let mut output: Vec<String> = Vec::new();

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
                output,
            );
            return;
        }
        match run_one(command, slot) {
            Ok(lines) => {
                errors.extend(
                    lines
                        .iter()
                        .filter(|line| is_error_line(line))
                        .map(|line| format!("{}: {line}", command.label)),
                );
                output.extend(lines);
            }
            Err(reason) => errors.push(format!("{}: {reason}", command.label)),
        }
        emit(
            app,
            id,
            JobStatus::Running,
            &command.label,
            index + 1,
            total,
            errors.clone(),
            output.clone(),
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
    emit(app, id, status, &label, total, total, errors, output);
}

fn run_one(command: &ExternalCommand, slot: &SharedSlot) -> Result<Vec<String>, String> {
    let mut child = Command::new(&command.program)
        .args(&command.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("не удалось запустить {}: {error}", command.program))?;

    {
        let mut slot = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if slot.cancelled {
            let _ = child.kill();
            return Err("задача отменена".to_string());
        }
        slot.pid = Some(child.id());
    }

    // stderr читается отдельным потоком: иначе процесс, заполнивший обе трубы,
    // дожидается читателя, а читатель — процесса.
    let stderr = child.stderr.take();
    let stderr_thread = std::thread::spawn(move || stderr.map(collect_lines).unwrap_or_default());
    let stdout = child.stdout.take().map(collect_lines).unwrap_or_default();

    let status = child.wait().map_err(|error| error.to_string())?;
    slot.lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .pid = None;

    let mut lines = stdout;
    lines.extend(stderr_thread.join().unwrap_or_default());

    if command.succeeded(status.code()) {
        Ok(lines)
    } else {
        let detail = lines
            .iter()
            .find(|line| is_error_line(line))
            .cloned()
            .unwrap_or_else(|| format!("код возврата {:?}", status.code()));
        Err(detail)
    }
}

fn collect_lines<R: Read>(pipe: R) -> Vec<String> {
    std::io::BufReader::new(pipe)
        .lines()
        .map_while(Result::ok)
        .filter(|line| !line.trim().is_empty())
        .collect()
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
    let _ = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
}

fn emit(
    app: &AppHandle,
    id: &str,
    status: JobStatus,
    label: &str,
    step: usize,
    total: usize,
    errors: Vec<String>,
    output: Vec<String>,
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
            output,
        },
    );
}
