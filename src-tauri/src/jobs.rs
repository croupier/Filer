//! Фоновые задачи: запуск запланированных команд, разбор вывода и отмена.
//!
//! Каждая задача — последовательность внешних процессов. Один процесс = один
//! шаг прогресса, поэтому отмена и статус получаются на уровне файла, а не
//! всего выделения.

use crate::capacity::explain_os_error;
use crate::limits::{apply_limits, apply_priority, Limits, Priority};
use crate::platform::{
    explain_exit_code, is_error_line, plan, quiet_command, ssh_failure_reason, ExternalCommand,
    Task,
};
use crate::progress::{tracker_for, Feed, RsyncProgress};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, Read};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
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

/// Сколько даём группе процессов доработать шаг после SIGTERM, прежде чем
/// добивать её SIGKILL: rsync по TERM убирает неполный файл в приёмнике.
const CANCEL_KILL_GRACE: Duration = Duration::from_millis(1500);

/// Интервал опроса watchdog'а: с такой задержкой замечаются и выход процесса, и
/// отмена задачи.
const WATCHDOG_TICK: Duration = Duration::from_millis(250);

/// Как часто живой счётчик переданных байт доходит до панели. Утилиты обновляют
/// строку прогресса десятки раз в секунду, и каждое обновление в отдельном
/// событии превратило бы панель задач в мигающий счётчик (TC 2.8).
const PROGRESS_EMIT: Duration = Duration::from_millis(500);

/// Живой процесс не убиваем: большая копия может честно молчать дольше.
/// Через минуту тишины предупреждаем пользователя и повторяем раз в 5 минут.
const IDLE_WARNING: Duration = Duration::from_secs(60);
const IDLE_REPEAT: Duration = Duration::from_secs(300);
const MAX_JOB_HISTORY: usize = 100;

/// Строка журнала для запроса «завершить текущий файл»: без неё остановка
/// выглядела бы обычной отменой, хотя начатый файл дописан.
const FINISH_NOTE: &str = "Завершение по запросу: текущий файл дописан, следующие шаги не выполнялись";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Queued,
    Started,
    Running,
    Pausing,
    Paused,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobEvent {
    pub id: String,
    pub revision: u64,
    pub status: JobStatus,
    pub label: String,
    /// Человеческий заголовок задачи из фронтенда («Скопировать: alpha.txt → …»).
    /// `label` — метка текущего шага, она меняется на каждом шаге, и без отдельного
    /// заголовка панель задач не показывает, какой объект передаётся (#213).
    pub title: String,
    pub step: usize,
    pub total: usize,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    pub output: Vec<String>,
    pub succeeded: usize,
    pub failed: usize,
    pub active_ms: u64,
    pub paused_ms: u64,
    pub bytes_done: Option<u64>,
    pub bytes_total: Option<u64>,
    pub created_at: u64,
    pub started_at: Option<u64>,
    pub finished_at: Option<u64>,
    /// Запрос «завершить текущий файл» (TC 2.8): шаг доделывается до конца,
    /// следующие шаги не запускаются. Поле, а не статус: задача всё это время
    /// честно выполняется, и остановка на границе — намерение пользователя, а не
    /// состояние процесса.
    pub finishing: bool,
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

#[derive(Debug, Clone, Copy)]
struct TransferStats {
    done: u64,
    total: Option<u64>,
}

#[derive(Default)]
struct Slot {
    cancelled: bool,
    pause_requested: bool,
    /// «Завершить текущий файл»: остановка на следующей границе шага.
    finish_requested: bool,
    paused: bool,
    pause_started: Option<Instant>,
    paused_ms: u64,
    bytes_done: u64,
    bytes_total: u64,
    has_stats: bool,
    /// Байты текущего шага из строк прогресса. Сводка шага появляется только
    /// после выхода процесса, поэтому большое копирование без неё выглядело бы
    /// нулевым прогрессом до последней секунды (TC 2.8).
    live: Option<u64>,
    pid: Option<u32>,
    /// Лимиты этой задачи, снятые при постановке в очередь (TC 2.8).
    limits: Limits,
    /// Строки, узнаваемые уже после запуска шага: отказ `renice`. Иначе
    /// неисполненное обещание осталось бы тихим.
    notes: Vec<String>,
}

#[derive(Default)]
struct SlotState {
    value: Mutex<Slot>,
    changed: Condvar,
}

impl SlotState {
    fn lock(&self) -> MutexGuard<'_, Slot> {
        self.value
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn request_pause(&self) {
        let mut slot = self.lock();
        if !slot.cancelled {
            slot.pause_requested = true;
        }
    }

    fn begin_pause(&self) {
        let mut slot = self.lock();
        if !slot.cancelled {
            slot.paused = true;
            slot.pause_requested = false;
            slot.pause_started.get_or_insert_with(Instant::now);
        }
        self.changed.notify_all();
    }

    fn resume(&self) {
        let mut slot = self.lock();
        Self::finish_pause(&mut slot);
        slot.paused = false;
        slot.pause_requested = false;
        self.changed.notify_all();
    }

    fn cancel(&self) -> Option<u32> {
        let mut slot = self.lock();
        Self::finish_pause(&mut slot);
        slot.cancelled = true;
        slot.pause_requested = false;
        // Отмена сильнее запроса «завершить текущий файл»: файл уже не дописывается.
        slot.finish_requested = false;
        self.changed.notify_all();
        slot.pid
    }

    /// Запрос «завершить текущий файл» (TC 2.8). Живёт до границы шага, где его
    /// снимает `apply_finish_boundary`; у уже отменённой задачи не появляется.
    fn request_finish(&self) {
        let mut slot = self.lock();
        if !slot.cancelled {
            slot.finish_requested = true;
        }
    }

    fn finishing(&self) -> bool {
        self.lock().finish_requested
    }

    fn finish_pause(slot: &mut Slot) {
        if let Some(started) = slot.pause_started.take() {
            slot.paused_ms = slot
                .paused_ms
                .saturating_add(started.elapsed().as_millis() as u64);
        }
    }

    fn paused_millis(&self) -> u64 {
        let slot = self.lock();
        slot.paused_ms.saturating_add(
            slot.pause_started
                .map(|started| started.elapsed().as_millis() as u64)
                .unwrap_or(0),
        )
    }

    fn add_stats(&self, stats: TransferStats) {
        let mut slot = self.lock();
        slot.has_stats = true;
        slot.bytes_done = slot.bytes_done.saturating_add(stats.done);
        if let Some(total) = stats.total {
            slot.bytes_total = slot.bytes_total.saturating_add(total);
        }
        // Сводка шага точнее процентов из строк прогресса, и живой счёт снимается
        // ровно тогда же, когда сводка попадает в сумму: иначе те же байты
        // посчитались бы дважды.
        slot.live = None;
    }

    /// Начало шага: живой счёт относится к нему, а не к задаче целиком.
    fn begin_step(&self) {
        let mut slot = self.lock();
        slot.live = None;
        slot.notes.clear();
    }

    fn push_note(&self, line: String) {
        let mut slot = self.lock();
        slot.notes.push(line);
        cap_lines(&mut slot.notes);
    }

    fn take_notes(&self) -> Vec<String> {
        std::mem::take(&mut self.lock().notes)
    }

    fn set_live(&self, done: u64) {
        self.lock().live = Some(done);
    }

    fn stats(&self) -> (Option<u64>, Option<u64>) {
        let slot = self.lock();
        let Some(live) = slot.live else {
            return (
                slot.has_stats.then_some(slot.bytes_done),
                (slot.has_stats && slot.bytes_total > 0).then_some(slot.bytes_total),
            );
        };
        // Пофайловый прогресс знает размер только текущего файла, а всего в шаге
        // их может быть тысяча: знаменателя нет, поэтому полоса остаётся
        // неопределённой, а счётчик байт — живым.
        (
            Some(slot.bytes_done.saturating_add(live)),
            None,
        )
    }

    fn wait_while_paused(&self) -> bool {
        let mut slot = self.lock();
        while slot.paused && !slot.cancelled {
            slot = self
                .changed
                .wait(slot)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        !slot.cancelled
    }
}

type SharedSlot = Arc<SlotState>;
type IdleCallback = Arc<dyn Fn(u64) + Send + Sync + 'static>;
/// Рассылка живого прогресса: счётчик байт уже лежит в слоте, поэтому колбэку
/// нужно только разослать снимок очереди.
type ProgressCallback = Arc<dyn Fn() + Send + Sync + 'static>;

#[derive(Default)]
struct QueueState {
    counter: u64,
    revision: u64,
    queue: VecDeque<(String, Task)>,
    active: Option<String>,
    worker_active: bool,
    slots: HashMap<String, SharedSlot>,
    records: VecDeque<JobEvent>,
    /// Лимит скорости и приоритет для новых задач (TC 2.8).
    limits: Limits,
}

/// Единый реестр очереди, активного исполнителя и истории задач.
#[derive(Default)]
pub struct Jobs {
    state: Mutex<QueueState>,
}

impl Jobs {
    fn lock<'a, T>(&'a self, field: &'a Mutex<T>) -> MutexGuard<'a, T> {
        field
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Настройки для всех новых задач (TC 2.8). Уже стоящие в очереди держат
    /// свои: обещание, данное шагу при запуске, на лету не меняется.
    fn set_limits(&self, limits: Limits) {
        self.lock(&self.state).limits = limits.sanitized();
    }

    fn enqueue(&self, task: Task, title: String) -> (String, bool) {
        let mut state = self.lock(&self.state);
        state.counter += 1;
        state.revision += 1;
        let id = format!("job-{}", state.counter);
        let label = task_label(&task).to_string();
        // Пустой заголовок недопустим: панель обязана показывать осмысленную строку
        // даже у вызова, который заголовок не передаёт.
        let title = if title.trim().is_empty() {
            label.clone()
        } else {
            title
        };
        let slot = Arc::new(SlotState::default());
        // Лимит снимается здесь же: смена настройки посреди передачи не должна
        // менять поведение шагов, которые уже обещаны (TC 2.8).
        slot.lock().limits = state.limits;
        state.slots.insert(id.clone(), slot);
        let revision = state.revision;
        state.records.push_back(JobEvent {
            id: id.clone(),
            revision,
            status: JobStatus::Queued,
            label,
            title,
            step: 0,
            total: 0,
            errors: Vec::new(),
            warnings: Vec::new(),
            output: Vec::new(),
            succeeded: 0,
            failed: 0,
            active_ms: 0,
            paused_ms: 0,
            bytes_done: None,
            bytes_total: None,
            created_at: now_millis(),
            started_at: None,
            finished_at: None,
            finishing: false,
        });
        trim_history(&mut state.records);
        state.queue.push_back((id.clone(), task));
        let start_worker = !state.worker_active;
        if start_worker {
            state.worker_active = true;
        }
        (id, start_worker)
    }

    fn snapshots(&self) -> Vec<JobEvent> {
        self.lock(&self.state).records.iter().cloned().collect()
    }

    fn slot(&self, id: &str) -> Option<SharedSlot> {
        self.lock(&self.state).slots.get(id).cloned()
    }

    fn status(&self, id: &str) -> Option<JobStatus> {
        self.lock(&self.state)
            .records
            .iter()
            .find(|event| event.id == id)
            .map(|event| event.status)
    }

    /// Изменить запись очереди и вернуть событие для рассылки. AppHandle здесь не
    /// нужен специально: состояние очереди проверяют тесты без живого приложения,
    /// а отправку берут на себя команда и воркер.
    fn apply<F>(&self, id: &str, update: F) -> Option<JobEvent>
    where
        F: FnOnce(&mut JobEvent),
    {
        let mut state = self.lock(&self.state);
        state.revision += 1;
        let revision = state.revision;
        let (paused_ms, bytes_done, bytes_total, finishing) = state
            .slots
            .get(id)
            .map(|slot| {
                let (bytes_done, bytes_total) = slot.stats();
                (
                    slot.paused_millis(),
                    bytes_done,
                    bytes_total,
                    slot.finishing(),
                )
            })
            .unwrap_or((0, None, None, false));
        let Some(event) = state.records.iter_mut().find(|event| event.id == id) else {
            return None;
        };
        update(event);
        let now = now_millis();
        if event.status == JobStatus::Started && event.started_at.is_none() {
            event.started_at = Some(now);
        }
        event.paused_ms = paused_ms;
        event.bytes_done = bytes_done;
        event.bytes_total = bytes_total;
        event.finishing = finishing;
        if let Some(started_at) = event.started_at {
            event.active_ms = now.saturating_sub(started_at).saturating_sub(paused_ms);
        }
        if is_terminal(event.status) {
            event.finished_at = Some(now);
        }
        event.revision = revision;
        Some(event.clone())
    }

    fn publish<F>(&self, app: &AppHandle, id: &str, update: F)
    where
        F: FnOnce(&mut JobEvent),
    {
        if let Some(event) = self.apply(id, update) {
            emit_event(app, &event);
        }
    }

    /// Пауза без AppHandle: запрещённые переходы молча игнорируются, разрешённый
    /// возвращает событие для рассылки. Доводку Pausing → Paused делает воркер.
    fn request_pause(&self, id: &str) -> Option<JobEvent> {
        let status = self.status(id)?;
        if is_terminal(status) || status == JobStatus::Queued || status == JobStatus::Paused {
            return None;
        }
        let slot = self.slot(id)?;
        slot.request_pause();
        self.apply(id, |event| event.status = JobStatus::Pausing)
    }

    /// Возобновление без AppHandle: до первого шага задача снова «Started», после —
    /// «Running», иначе статус в панели не соответствовал бы реальному шагу.
    fn request_resume(&self, id: &str) -> Option<JobEvent> {
        let status = self.status(id)?;
        if is_terminal(status) || status == JobStatus::Queued {
            return None;
        }
        let slot = self.slot(id)?;
        slot.resume();
        self.apply(id, |event| {
            event.status = if event.step == 0 {
                JobStatus::Started
            } else {
                JobStatus::Running
            };
        })
    }

    /// Отмена без AppHandle. Pid возвращается наружу, потому что `terminate` поднимает
    /// процесс ОС и в тесты не входит. Снятая из очереди задача получает событие сразу,
    /// исполняемая — только когда воркер увидит флаг отмены.
    fn request_cancel(&self, id: &str) -> Result<(Option<JobEvent>, Option<u32>), String> {
        let Some(status) = self.status(id) else {
            return Ok((None, None));
        };
        if is_terminal(status) {
            return Ok((None, None));
        }
        let (pid, queued) = {
            let mut state = self.lock(&self.state);
            let queued = state.queue.iter().any(|(queued_id, _)| queued_id == id);
            if queued {
                state.queue.retain(|(queued_id, _)| queued_id != id);
            }
            let slot = state
                .slots
                .get(id)
                .cloned()
                .ok_or("Задача не зарегистрирована")?;
            let pid = slot.cancel();
            if queued {
                state.slots.remove(id);
            }
            (pid, queued)
        };
        let event = queued
            .then(|| self.apply(id, |event| event.status = JobStatus::Cancelled))
            .flatten();
        Ok((event, pid))
    }

    /// «Завершить текущий файл» без AppHandle. У задачи в очереди и у завершённой
    /// текущего файла нет, поэтому им отказ. Паузу запрос снимает: пользователь
    /// просит доделать начатый файл, а значит передача должна продолжиться.
    fn request_finish(&self, id: &str) -> Option<JobEvent> {
        let status = self.status(id)?;
        if is_terminal(status) || status == JobStatus::Queued {
            return None;
        }
        let slot = self.slot(id)?;
        slot.request_finish();
        let resumed = matches!(status, JobStatus::Pausing | JobStatus::Paused);
        if resumed {
            slot.resume();
        }
        self.apply(id, |event| {
            if resumed {
                event.status = if event.step == 0 {
                    JobStatus::Started
                } else {
                    JobStatus::Running
                };
            }
        })
    }

    /// Следующая задача без AppHandle: воркер берёт голову очереди, помечает её
    /// активной и снимает флаг исполнителя, когда очередь опустела.
    fn take_next(&self) -> Option<(String, Task)> {
        let mut state = self.lock(&self.state);
        let Some(next) = state.queue.pop_front() else {
            state.worker_active = false;
            return None;
        };
        state.active = Some(next.0.clone());
        Some(next)
    }

    fn finish_active(&self, id: &str) {
        let mut state = self.lock(&self.state);
        if state.active.as_deref() == Some(id) {
            state.active = None;
        }
        state.slots.remove(id);
    }
}

#[tauri::command]
pub async fn run_task(app: AppHandle, task: Task, title: String) -> Result<String, String> {
    crate::platform::validate_transfer(&task)?;
    let (id, start_worker, event) = {
        let jobs = app.state::<Jobs>();
        let (id, start_worker) = jobs.enqueue(task, title);
        let event = jobs
            .snapshots()
            .into_iter()
            .find(|event| event.id == id)
            .ok_or_else(|| "Задача не зарегистрирована".to_string())?;
        (id, start_worker, event)
    };
    emit_event(&app, &event);
    if start_worker {
        let runner = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || worker_loop(runner));
    }
    Ok(id)
}

#[tauri::command]
pub fn list_jobs(app: AppHandle) -> Vec<JobEvent> {
    app.state::<Jobs>().snapshots()
}

#[tauri::command]
pub fn pause_job(app: AppHandle, id: String) -> Result<(), String> {
    if let Some(event) = app.state::<Jobs>().request_pause(&id) {
        emit_event(&app, &event);
    }
    Ok(())
}

#[tauri::command]
pub fn resume_job(app: AppHandle, id: String) -> Result<(), String> {
    if let Some(event) = app.state::<Jobs>().request_resume(&id) {
        emit_event(&app, &event);
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_job(app: AppHandle, id: String) -> Result<(), String> {
    let (event, pid) = app.state::<Jobs>().request_cancel(&id)?;
    if let Some(pid) = pid {
        terminate(pid);
    }
    if let Some(event) = event {
        emit_event(&app, &event);
    }
    Ok(())
}

/// Ограничение скорости и приоритет процессов для новых задач (TC 2.8).
#[tauri::command]
pub fn set_transfer_limits(app: AppHandle, limits: Limits) -> Result<(), String> {
    app.state::<Jobs>().set_limits(limits);
    Ok(())
}

/// Запрос «завершить текущий файл»: процесс шага не прерывается, план
/// останавливается на следующей границе (TC 2.8).
#[tauri::command]
pub fn finish_current_file(app: AppHandle, id: String) -> Result<(), String> {
    if let Some(event) = app.state::<Jobs>().request_finish(&id) {
        emit_event(&app, &event);
    }
    Ok(())
}

fn worker_loop(app: AppHandle) {
    loop {
        let jobs = app.state::<Jobs>();
        let Some((id, task)) = jobs.take_next() else {
            return;
        };
        let Some(slot) = jobs.slot(&id) else {
            jobs.finish_active(&id);
            continue;
        };
        if is_cancelled(&slot) {
            jobs.publish(&app, &id, |event| event.status = JobStatus::Cancelled);
            jobs.finish_active(&id);
            continue;
        }
        let commands = plan(&task);
        if commands.is_empty() {
            let reason = "Задача не содержит ни одной команды".to_string();
            jobs.publish(&app, &id, |event| {
                event.status = JobStatus::Failed;
                event.errors.push(reason);
            });
            jobs.finish_active(&id);
            continue;
        }
        jobs.publish(&app, &id, |event| {
            event.status = JobStatus::Started;
            event.label = commands[0].label.clone();
            event.total = commands.len();
        });
        execute(&app, &id, commands, &slot);
        jobs.finish_active(&id);
    }
}

fn task_label(task: &Task) -> &'static str {
    match task {
        Task::Copy { .. } => "Копирование",
        Task::Move { .. } => "Перемещение",
        Task::Rename { .. } => "Переименование",
        Task::RenameMany { .. } => "Групповое переименование",
        Task::Mkdir { .. } => "Создание каталога",
        Task::Touch { .. } => "Создание файла",
        Task::Delete { .. } => "Удаление",
        Task::Hash { .. } => "Хеширование",
        Task::Reveal { .. } => "Показ",
        Task::Open { .. } => "Открытие",
        Task::Sync { .. } => "Синхронизация",
    }
}

fn is_terminal(status: JobStatus) -> bool {
    matches!(
        status,
        JobStatus::Done | JobStatus::Failed | JobStatus::Cancelled
    )
}

fn trim_history(records: &mut VecDeque<JobEvent>) {
    while records.len() > MAX_JOB_HISTORY {
        let Some(index) = records.iter().position(|event| is_terminal(event.status)) else {
            break;
        };
        records.remove(index);
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Выполняет оставшиеся шаги очистки после отмены задачи.
///
/// Временный каталог создаётся ещё до публикации, поэтому досрочный выход из
/// цикла оставляет `.filer-stage-*` внутри приёмника. Очисткой помечены только
/// удаления временных путей, так что отменённая задача не получает доступа ни к
/// данным пользователя, ни к публикации результата.
fn drain_cleanup(
    commands: &[ExternalCommand],
    from: usize,
    slot: &SharedSlot,
    warnings: &mut Vec<String>,
) {
    for command in commands.iter().skip(from) {
        if !command.run_on_failure {
            continue;
        }
        if let Err(reason) = run_cleanup(command, slot) {
            warnings.push(format!(
                "{}: очистка после отмены не выполнена: {reason}",
                command.label
            ));
        }
    }
    cap_lines(warnings);
}

/// Сколько шагов затронуло видимые данные к моменту досрочного выхода.
///
/// Счётчики ведёт цикл `execute`, а формулирует вывод `state_note`. Функция
/// намеренно без `AppHandle` и процессов: её можно проверить без реальных
/// файловых операций, а `execute` остаётся только накопителем состояний.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct VisibleChanges {
    /// Успешные шаги, записавшие объект по пути приёмника.
    published: usize,
    /// Оборвавшиеся шаги передачи: приёмник обновлён не целиком, часть объектов
    /// уже легла по видимому пути.
    partial_breaks: usize,
    /// Из них шаги, пишущие по целевому имени без временного файла: там мог
    /// остаться недописанный объект.
    torn_breaks: usize,
    /// Успешно удалённые источники — их уже не откатить.
    sources_removed: usize,
}

/// Сколько шагов плана пишет в приёмник и сколько удаляет источник.
fn planned_changes(commands: &[ExternalCommand]) -> (usize, usize) {
    (
        commands
            .iter()
            .filter(|command| command.writes_receiver)
            .count(),
        commands
            .iter()
            .filter(|command| command.removes_source)
            .count(),
    )
}

/// Заносит исход шага в счётчик видимых изменений.
///
/// Отдельная функция нужна живым fault-injection-тестам: они прогоняют настоящие
/// команды и обязаны считать состояние данных точно так же, как это делает цикл
/// `execute`, иначе тест проверяет не рабочий код.
fn record_change(changes: &mut VisibleChanges, command: &ExternalCommand, step_ok: bool) {
    if command.writes_receiver {
        if step_ok {
            changes.published += 1;
        } else if command.partial_write {
            changes.partial_breaks += 1;
            if command.torn_write {
                changes.torn_breaks += 1;
            }
        }
    }
    if command.removes_source && step_ok {
        changes.sources_removed += 1;
    }
}

/// Что осталось на диске, если задача не дошла до `Done`.
///
/// Код возврата не отвечает на вопрос «можно ли верить приёмнику»: у
/// staged-переноса целая публикация либо нет её вовсе, rsync и tar-распаковка
/// пишут по видимому пути неатомарно, а при move часть источников уже удалена,
/// и повтор не откатит предыдущее.
fn state_note(commands: &[ExternalCommand], changes: VisibleChanges) -> Option<String> {
    let (planned_publish, planned_removal) = planned_changes(commands);
    // План без шагов записи (mkdir, удаление, хеш) не может «остаться
    // недописанным» в приёмнике, и фраза была бы только шумом.
    if planned_publish == 0 {
        return None;
    }
    let mut parts: Vec<String> = Vec::new();
    if changes.published == 0 && changes.partial_breaks == 0 {
        // Атомарная публикация не сделала ничего: временные данные не видны
        // там, где пользователь ждёт результат.
        parts.push(
            "приёмник не изменён: ни один объект не опубликован по видимому пути".to_string(),
        );
    } else if changes.published == 0 {
        parts.push(
            "приёмник обновлён не целиком: передача оборвалась на середине, перечитайте список перед повтором"
                .to_string(),
        );
    } else if changes.published >= planned_publish {
        parts.push(
            "все объекты уже опубликованы в приёмнике, ошибка касается шагов после публикации"
                .to_string(),
        );
    } else if changes.partial_breaks > 0 {
        parts.push(format!(
            "приёмник обновлён частично: опубликовано {} из {} объектов, передача оборвалась на середине, перечитайте список перед повтором",
            changes.published, planned_publish
        ));
    } else {
        parts.push(format!(
            "приёмник обновлён частично: опубликовано {} из {} объектов",
            changes.published, planned_publish
        ));
    }
    // Отдельная оговорка для движков, пишущих по целевому имени: там обрыв
    // означает файл нулевой или половинной длины, а не просто отсутствие объекта.
    if changes.torn_breaks > 0 {
        parts.push("по целевым путям возможны недописанные файлы".to_string());
    }
    if planned_removal > 0 && changes.published == 0 && changes.partial_breaks == 0 {
        parts.push("источник на месте: данные не дублируются".to_string());
    }
    if changes.published > 0 && planned_removal > 0 && changes.sources_removed == 0 {
        parts.push("источник не удалён: данные лежат в двух местах".to_string());
    }
    if changes.sources_removed > 0 && changes.sources_removed < planned_removal {
        parts.push(format!(
            "источник удалён для {} из {} объектов — перенос уже нельзя отменить целиком",
            changes.sources_removed, planned_removal
        ));
    }
    Some(parts.join("; "))
}

fn push_state_note(
    commands: &[ExternalCommand],
    changes: VisibleChanges,
    warnings: &mut Vec<String>,
) {
    if let Some(note) = state_note(commands, changes) {
        warnings.push(format!("Состояние данных: {note}"));
        cap_lines(warnings);
    }
}

/// Журнал одного прогона: ошибки, предупреждения, вывод и счётчики шагов живут
/// здесь, а `execute` превращает снимок журнала в событие очереди.
///
/// Разделение нужно тестам: содержимое и порядок событий проверяются без
/// `AppHandle` и без живого процесса, а `AppHandle` остаётся только рассылкой.
#[derive(Default)]
struct RunJournal {
    errors: Vec<String>,
    warnings: Vec<String>,
    output: Vec<String>,
    succeeded: usize,
    failed: usize,
    /// Шаг последнего разосланного события: пропущенные после ошибки команды
    /// ничего не публикуют, поэтому терминальное событие обязано остаться на
    /// последнем выполненном шаге, иначе полоса дорисовалась бы до ста процентов.
    reported_step: usize,
}

impl RunJournal {
    fn push_error(&mut self, line: String) {
        self.errors.push(line);
        cap_lines(&mut self.errors);
    }

    fn push_warning(&mut self, line: String) {
        self.warnings.push(line);
        cap_lines(&mut self.warnings);
    }

    fn extend_errors(&mut self, lines: Vec<String>) {
        self.errors.extend(lines);
        cap_lines(&mut self.errors);
    }

    fn extend_warnings(&mut self, lines: Vec<String>) {
        self.warnings.extend(lines);
        cap_lines(&mut self.warnings);
    }

    fn extend_output(&mut self, lines: Vec<String>) {
        self.output.extend(lines);
        cap_lines(&mut self.output);
    }

    fn record_step(&mut self, ok: bool) {
        if ok {
            self.succeeded += 1;
        } else {
            self.failed += 1;
        }
    }

    /// Отмена важнее ошибок: при отмене приёмник мог остаться целым, и «упало»
    /// было бы неправдой; успех без ошибок не может стать «отменено».
    fn terminal_status(&self, cancelled: bool) -> JobStatus {
        if cancelled {
            JobStatus::Cancelled
        } else if self.errors.is_empty() {
            JobStatus::Done
        } else {
            JobStatus::Failed
        }
    }

    /// Снимок журнала в запись очереди. Накаплированное копируется нарочно: один
    /// и тот же снимок публикуется и после паузы, и после отмены, и перенос
    /// оставил бы в журнале пустую строку там, где шаг уже описан.
    fn write_into(&mut self, status: JobStatus, label: &str, step: usize, event: &mut JobEvent) {
        self.reported_step = self.reported_step.max(step);
        event.status = status;
        event.label = label.to_string();
        event.step = self.reported_step;
        event.errors = self.errors.clone();
        event.warnings = self.warnings.clone();
        event.output = self.output.clone();
        event.succeeded = self.succeeded;
        event.failed = self.failed;
    }
}

/// Приёмник строк маршрутизации шага: журнал очереди и тестовый снимок складывают
/// записи по-своему, но решение о том, какой из них куда уходит, принимается одно.
trait StepSink {
    fn warn(&mut self, line: String);
    fn fail_all(&mut self, lines: Vec<String>);
}

impl StepSink for RunJournal {
    fn warn(&mut self, line: String) {
        self.push_warning(line);
    }

    fn fail_all(&mut self, lines: Vec<String>) {
        self.extend_errors(lines);
    }
}

fn execute(app: &AppHandle, id: &str, mut commands: Vec<ExternalCommand>, slot: &SharedSlot) {
    let mut journal = RunJournal::default();
    apply_slot_limits(slot, &mut commands, &mut journal);
    let mut previous_failed = false;
    let mut changes = VisibleChanges::default();
    let jobs = app.state::<Jobs>();

    for (index, command) in commands.iter().enumerate() {
        // Граница «завершить текущий файл» (TC 2.8): дописанный шаг остаётся
        // выполненным, а дальше задача идёт путём обычной отмены.
        stop_after_step(slot, index, &mut journal.warnings);
        if is_cancelled(slot) {
            drain_cleanup(&commands, index, slot, &mut journal.warnings);
            push_state_note(&commands, changes, &mut journal.warnings);
            jobs.publish(app, id, |event| {
                journal.write_into(JobStatus::Cancelled, &command.label, index, event)
            });
            return;
        }
        let pause_requested = slot.lock().pause_requested;
        if pause_requested {
            slot.begin_pause();
            jobs.publish(app, id, |event| {
                journal.write_into(JobStatus::Paused, &command.label, index, event)
            });
            if !slot.wait_while_paused() {
                drain_cleanup(&commands, index, slot, &mut journal.warnings);
                push_state_note(&commands, changes, &mut journal.warnings);
                jobs.publish(app, id, |event| {
                    journal.write_into(JobStatus::Cancelled, &command.label, index, event)
                });
                return;
            }
        }
        if !command_allowed(command, previous_failed) {
            journal.push_warning(skipped_step_note(command));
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
        // Живые байты шага: читатель труб кладёт их в слот, а этот колбэк только
        // рассылает снимок очереди. Статус, журнал и счётчики шагов не меняются —
        // событие несёт исключительно обновлённый счётчик.
        let progress_app = app.clone();
        let progress_id = id.to_string();
        let on_progress: ProgressCallback = Arc::new(move || {
            progress_app
                .state::<Jobs>()
                .publish(&progress_app, &progress_id, |_event| {});
        });
        match run_one_inner(command, slot, Some(on_idle), Some(on_progress), true) {
            Ok(result) => {
                let command_errors = step_error_lines(command, &result.lines);
                let step_ok = command_errors.is_empty();
                journal.record_step(step_ok);
                previous_failed = route_step_errors(
                    command,
                    step_ok,
                    command_errors,
                    previous_failed,
                    &mut journal,
                );
                record_change(&mut changes, command, step_ok);
                journal.extend_warnings(result.warnings);
                journal.extend_output(result.lines);
            }
            Err(reason) => {
                // Отмена тоже обрывает неатомарную запись: недописанный объект
                // остаётся в приёмнике, даже если сама ошибка не идёт в журнал.
                record_change(&mut changes, command, false);
                if !is_cancelled(slot) {
                    journal.record_step(false);
                    let reason = labelled_error(command, &reason);
                    previous_failed = route_step_errors(
                        command,
                        false,
                        vec![reason],
                        previous_failed,
                        &mut journal,
                    );
                }
            }
        }
        // Заметка шага (отказ понизить приоритет) попадает в журнал этого же шага,
        // до проверки отмены: у длинной задачи предупреждение в самом конце
        // читалось бы как «всё прошло», пока пользователь не доскроллит.
        journal.extend_warnings(slot.take_notes());
        if is_cancelled(slot) {
            drain_cleanup(&commands, index + 1, slot, &mut journal.warnings);
            push_state_note(&commands, changes, &mut journal.warnings);
            jobs.publish(app, id, |event| {
                journal.write_into(JobStatus::Cancelled, &command.label, index + 1, event)
            });
            return;
        }
        let pause_requested = index + 1 < commands.len() && slot.lock().pause_requested;
        if pause_requested {
            slot.begin_pause();
            jobs.publish(app, id, |event| {
                journal.write_into(JobStatus::Paused, &command.label, index + 1, event)
            });
            if !slot.wait_while_paused() {
                drain_cleanup(&commands, index + 1, slot, &mut journal.warnings);
                push_state_note(&commands, changes, &mut journal.warnings);
                jobs.publish(app, id, |event| {
                    journal.write_into(JobStatus::Cancelled, &command.label, index + 1, event)
                });
                return;
            }
        }
        jobs.publish(app, id, |event| {
            journal.write_into(JobStatus::Running, &command.label, index + 1, event)
        });
    }

    let status = journal.terminal_status(is_cancelled(slot));
    let label = commands
        .last()
        .map(|command| command.label.clone())
        .unwrap_or_default();
    // Успех ничего не должен объяснять: фразы ниже описывают только незавершённую
    // задачу, иначе в журнале появлялось бы «изменён частично» там, где всё дошло.
    if !matches!(status, JobStatus::Done) {
        push_state_note(&commands, changes, &mut journal.warnings);
    }
    jobs.publish(app, id, |event| {
        let step = journal.reported_step;
        journal.write_into(status, &label, step, event)
    });
}

/// Приоритет понижается сразу после запуска процесса шага: позже этот
/// идентификатор мог достаться чужому процессу, а ждать план не должен (TC 2.8).
/// Отказ не срывает передачу, но остаётся в заметках слота — иначе неисполненное
/// обещание было бы тихим.
fn apply_slot_priority(slot: &SharedSlot, pid: u32) {
    let Some(level) = slot.lock().limits.priority else {
        return;
    };
    if let Err(error) = apply_priority(pid, level) {
        slot.push_note(format!("Приоритет процесса не понижен: {error}"));
    }
}

/// Лимиты задачи (TC 2.8): аргументы ограничителя уходят в план шагов, а строки
/// о том, где ограничитель есть и где его нет, — в журнал. Вынесено из
/// `execute`, чтобы вызов проверялся не только чтением кода.
fn apply_slot_limits(slot: &SharedSlot, commands: &mut [ExternalCommand], journal: &mut RunJournal) {
    let notes = apply_limits(commands, &slot.lock().limits);
    journal.extend_output(notes.info);
    journal.extend_warnings(notes.warnings);
}

/// Запуск одного шага без журнала прогресса — им пользуются только тесты:
/// прод-очередь идёт через `run_one_inner` с колбэком и учётом отмены.
#[cfg(test)]
fn run_one(command: &ExternalCommand, slot: &SharedSlot) -> Result<CommandOutput, String> {
    run_one_inner(command, slot, None, None, true)
}

/// Запускает шаг очистки после отмены: отменённая передача всё равно обязана
/// убрать временный каталог, иначе он останется в приёмнике мусором.
fn run_cleanup(command: &ExternalCommand, slot: &SharedSlot) -> Result<CommandOutput, String> {
    run_one_inner(command, slot, None, None, false)
}

fn run_one_inner(
    command: &ExternalCommand,
    slot: &SharedSlot,
    on_idle: Option<IdleCallback>,
    on_progress: Option<ProgressCallback>,
    respect_cancel: bool,
) -> Result<CommandOutput, String> {
    // Живой счёт относится к шагу: остаток прежнего не должен переезжать в
    // следующий, а разбор включается только у утилит, которые прогресс печатают.
    slot.begin_step();
    let mut live = match (&on_progress, tracker_for(&command.program)) {
        (Some(callback), Some(tracker)) => Some(LiveFeed::new(
            tracker,
            Arc::clone(slot),
            Arc::clone(callback),
        )),
        _ => None,
    };

    let mut builder = quiet_command(&command.program);
    builder
        .args(&command.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Отдельная группа процессов — единственный способ на Unix остановить не
    // только оболочку, но и её детей: `sh -c` с rsync/tar переживает сигнал,
    // продолжает писать в приёмник и держит открытыми трубы после «отмены».
    #[cfg(unix)]
    builder.process_group(0);
    let mut child = builder
        .spawn()
        .map_err(|error| format!("не удалось запустить {}: {error}", command.program))?;

    let pid = child.id();
    {
        let mut slot = slot.lock();
        if respect_cancel && slot.cancelled {
            // Прямое гарантированное завершение плюс сигнал группе: если бы
            // `taskkill` или `/bin/kill` оказались недоступны, шаг завис бы здесь
            // вместо того чтобы оставить живой процесс, пишущий в приёмник.
            let _ = child.kill();
            terminate(pid);
            let _ = child.wait();
            return Err("задача отменена".to_string());
        }
        slot.pid = Some(pid);
    }

    apply_slot_priority(slot, pid);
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
    // дожидается читателя, а читатель — процесса. Живой счёт подключён только к
    // stdout: у rsync и Robocopy строки прогресса идут в него (замер 05.12.2026
    // на GNU rsync 3.2.8 и openrsync из macOS), а два независимых счётчика
    // считает бы один и тот же файл дважды.
    let stderr_activity = Arc::clone(&activity);
    let stderr_thread = std::thread::spawn(move || {
        stderr
            .map(|pipe| collect_lines(pipe, stderr_activity, started, None))
            .unwrap_or_default()
    });
    let mut lines = stdout
        .map(|pipe| collect_lines(pipe, Arc::clone(&activity), started, live.as_mut()))
        .unwrap_or_default();

    let status = waiter
        .join()
        .map_err(|_| format!("ожидание {} паниковало", command.program))?;
    lines.extend(stderr_thread.join().unwrap_or_default());
    readers_done.store(true, Ordering::Release);
    watchdog.thread().unpark();
    let _ = watchdog.join();
    slot.lock().pid = None;

    if orphaned.load(Ordering::Relaxed) {
        return Err(format!(
            "процесс завершился, но трубы держали потомки — дерево прервано через {} с",
            EXIT_PIPE_GRACE.as_secs()
        ));
    }

    let summary = summarize_step(&command.label, command.report_skipped, &lines);
    if let Some(stats) = summary.stats {
        slot.add_stats(stats);
    }

    let status = status.map_err(|error| error.to_string())?;
    if command.succeeded(status.code()) {
        Ok(CommandOutput {
            lines,
            warnings: summary.warnings,
        })
    } else {
        Err(failure_detail(
            &command.program,
            status.code(),
            summary.error.as_deref(),
            &lines,
        ))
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
    command.run_on_failure || !previous_failed || !command.requires_success
}

/// Вспомогательный шаг: убирает временный путь или пишет журнал, но не трогает
/// видимый путь приёмника и не удаляет источник. Его неудача оставляет задачу
/// выполненной — объекты пользователя уже на своих местах, а «упало» было бы
/// неправдой и остановило бы оставшиеся шаги.
fn is_auxiliary(command: &ExternalCommand) -> bool {
    command.run_on_failure && !command.writes_receiver && !command.removes_source
}

/// К неудаче служебного шага обязательно приписывается причина в ту же строку:
/// без пояснения в журнале осталась бы строчка вида «rm: Directory not empty»,
/// и пользователь стал бы искать потерянные файлы там, где их нет.
fn auxiliary_note(reason: &str) -> String {
    format!("{reason} — шаг служебный, на результат задачи не влияет")
}

/// Единственное место, где решается судьба ошибок шага. Прод-цикл `execute` и
/// тестовый `run_fault_plan` зовут одну функцию: иначе маршрутизация проверялась
/// бы harness'ом по своей копии, а приложением — по своей, и расходимость не
/// увидел бы ни один тест. Строки уходят в `StepSink`, потому что журнал очереди
/// обрезает вывод, а тестовый снимок — нет. Возвращает новое `previous_failed`.
fn route_step_errors(
    command: &ExternalCommand,
    step_ok: bool,
    mut errors: Vec<String>,
    previous_failed: bool,
    sink: &mut dyn StepSink,
) -> bool {
    if !step_ok && is_auxiliary(command) {
        for error in errors.drain(..) {
            sink.warn(auxiliary_note(&error));
        }
        previous_failed
    } else {
        sink.fail_all(errors);
        !step_ok
    }
}

/// Строка ошибки шага: метка команды и объяснение ОС вместо голой строки вывода.
/// Текст формируется здесь, а не на месте вызова, потому что и цикл приложения, и
/// harness обязаны показывать панели ровно одну и ту же формулировку.
fn labelled_error(command: &ExternalCommand, raw: &str) -> String {
    format!("{}: {}", command.label, explain_os_error(raw))
}

/// Проекция вывода шага в ошибки: только те строки, которые `is_error_line`
/// считает значимыми, и уже подписанными меткой команды.
fn step_error_lines(command: &ExternalCommand, lines: &[String]) -> Vec<String> {
    lines
        .iter()
        .filter(|line| is_error_line(line))
        .map(|line| labelled_error(command, line))
        .collect()
}

/// Шаг, пропущенный после ошибки предыдущего, виден в журнале предупреждением:
/// без него «4 шага из 5» выглядит как полностью зелёная задача с одним молча
/// невыполненным шагом.
fn skipped_step_note(command: &ExternalCommand) -> String {
    format!("{}: пропущено после ошибки предыдущего шага", command.label)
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

/// Построчный разбор вывода без приложения: кодировка, пустые строки, хвост
/// объёма и первая ошибка. Тайминг активности остаётся у вызывающего кода —
/// watchdog'у нужны `Instant` и атомарный счётчик, логике разбора только байты.
#[derive(Default)]
struct OutputAccumulator {
    kept: VecDeque<String>,
    first_error: Option<String>,
    dropped: usize,
}

impl OutputAccumulator {
    /// Сырой фрагмент строки из трубы. Консольные утилиты Windows пишут в
    /// OEM-кодировке, поэтому биты декодируем с потерями: иначе кириллица в пути
    /// оборвала бы разбор всего остального лога вместе с его ошибками.
    fn absorb_bytes(&mut self, raw: &[u8]) {
        self.absorb_line(&String::from_utf8_lossy(raw));
    }

    fn absorb_line(&mut self, line: &str) {
        let line = line.trim();
        if line.is_empty() {
            return;
        }
        if self.first_error.is_none() && is_error_line(line) {
            self.first_error = Some(line.to_string());
        }
        if self.kept.len() == MAX_OUTPUT_LINES {
            self.kept.pop_front();
            self.dropped += 1;
        }
        self.kept.push_back(line.to_string());
    }

    /// Хвост не длиннее `MAX_OUTPUT_LINES`. Из отброшенного начала возвращаем
    /// первую ошибку, иначе обрезанный лог превратился бы в молчаливый успех.
    fn into_lines(self) -> Vec<String> {
        let mut lines: Vec<String> = Vec::with_capacity(self.kept.len() + 2);
        if self.dropped > 0 {
            lines.push(format!("пропущено строк вывода: {}", self.dropped));
            if !self.kept.iter().any(|line| is_error_line(line)) {
                lines.extend(self.first_error.clone());
            }
        }
        lines.extend(self.kept);
        lines
    }
}

/// Читает трубу и режет вывод по `\n` и по `\r`: второе — разделитель строк
/// прогресса у rsync и Robocopy. Без него счётчик дожил бы до конца шага,
/// потому что промежуточное обновление строку не заканчивает.
fn collect_lines<R: Read>(
    pipe: R,
    activity: Arc<AtomicU64>,
    started: Instant,
    mut live: Option<&mut LiveFeed>,
) -> Vec<String> {
    let mut reader = std::io::BufReader::new(pipe);
    let mut buffer: Vec<u8> = Vec::new();
    let mut accumulator = OutputAccumulator::default();

    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                activity.store(started.elapsed().as_millis() as u64, Ordering::Relaxed);
                for token in split_tokens(&buffer) {
                    if let Some(feed) = live.as_deref_mut() {
                        if feed.consume(token) {
                            continue;
                        }
                    }
                    accumulator.absorb_bytes(token);
                }
            }
        }
    }

    accumulator.into_lines()
}

/// Куски между `\r` и `\n`. Пустые отбрасываем: `\r\n` оставлял бы между
/// разделителями ноль байт, и он считался бы отдельной строкой вывода.
fn split_tokens(buffer: &[u8]) -> Vec<&[u8]> {
    buffer
        .split(|byte| *byte == b'\r' || *byte == b'\n')
        .filter(|token| !token.is_empty())
        .collect()
}

/// Живой счётчик переданных байт одного шага: состояние разбора, слот задачи,
/// способ достучаться до панели и ограничение частоты рассылок.
struct LiveFeed {
    tracker: RsyncProgress,
    slot: SharedSlot,
    on_progress: ProgressCallback,
    last_emit: Instant,
    last_done: u64,
}

impl LiveFeed {
    fn new(tracker: RsyncProgress, slot: SharedSlot, on_progress: ProgressCallback) -> Self {
        Self {
            tracker,
            slot,
            on_progress,
            // Первый отчёт уходит сразу: с момента запуска шага панель видела
            // только нули, и ждать полсекунды ради «симметрии» незачем.
            last_emit: Instant::now() - PROGRESS_EMIT,
            last_done: 0,
        }
    }

    /// `true` — токен относится к прогрессу и в журнал не идёт: строка
    /// обновляется десятки раз в секунду и вытеснила бы из буфера ошибки.
    fn consume(&mut self, token: &[u8]) -> bool {
        let Feed::Progress(done) = self.tracker.feed(&String::from_utf8_lossy(token)) else {
            return false;
        };
        self.slot.set_live(done);
        if done == self.last_done || self.last_emit.elapsed() < PROGRESS_EMIT {
            return true;
        }
        self.last_emit = Instant::now();
        self.last_done = done;
        (self.on_progress)();
        true
    }
}

fn is_cancelled(slot: &SharedSlot) -> bool {
    slot.lock().cancelled
}

/// Исполняет запрос «завершить текущий файл» на границе шага. Посреди процесса
/// файл не дописать, поэтому остановка возможна только здесь, а до первого шага
/// останавливать нечего: запрос, пришедший до старта процесса, исполнится на
/// первой же границе. Возвращает `true`, когда запрос исполнен, — вызывающий цикл
/// уходит по обычной ветке отмены: очистка временных путей, состояние данных и
/// терминальное событие.
fn apply_finish_boundary(slot: &SharedSlot, index: usize) -> bool {
    if index == 0 || !slot.finishing() {
        return false;
    }
    slot.cancel();
    true
}

/// Голова цикла шага для запроса «завершить текущий файл» (TC 2.8): граница
/// превращает запрос в отмену, а журнал получает пояснение — без него остановка
/// неотличима от нажатия «Отмена». Циклы `execute` и тестового прогона зовут эту
/// функцию, иначе порядок останавливающих проверок проверялся бы по двум копиям.
fn stop_after_step(slot: &SharedSlot, index: usize, warnings: &mut Vec<String>) {
    if !apply_finish_boundary(slot, index) {
        return;
    }
    warnings.push(FINISH_NOTE.to_string());
    cap_lines(warnings);
}

/// Убиваем всё дерево процессов: `cmd` и PowerShell оставляют живых детей, а
/// оболочка шага на Unix продолжает работу, если сигнал послан только ей.
/// Та же функция нужна строке панели (TC 3.7): у неё свой потолок ожидания, но
/// порядок останавливающих проверок не должен жить в двух копиях.
pub(crate) fn terminate(pid: u32) {
    // pid 0 и 1 — это наша собственная группа и init: сигнал им уничтожил бы
    // приложение или систему, поэтому такие значения не трогаем вовсе.
    if pid <= 1 {
        return;
    }
    let text = pid.to_string();
    if std::env::consts::OS == "windows" {
        let _ = run_killer("taskkill.exe", &["/PID", &text, "/T", "/F"]);
        return;
    }
    // На Unix процесс запускается в собственной группе, поэтому её идентификатор
    // равен pid, а отрицательное значение адресует всех членов группы.
    // Разделитель `--` обязателен: procps-ng разбирает «-TERM -123» как две записи
    // сигнала без операнда, выходит с кодом 0 и не убивает никого (замеры 05.12.2026
    // на Ubuntu 24.04 / procps 4.0.4 наследник переживал и TERM, и эскалацию).
    // BSD-kill из macOS принимает обе формы, так что разделитель безопасен везде.
    let group = format!("-{pid}");
    if !run_killer("kill", &["-0", "--", &group]) {
        return;
    }
    run_killer("kill", &["-TERM", "--", &group]);
    // Эскалация в отдельном потоке: отмена не должна ждать, пока упрямый
    // наследник освободит трубы. Группа проверяется снова — за время паузы она
    // могла уйти сама, и тогда освободившийся идентификтор занят чужим процессом.
    std::thread::spawn(move || {
        std::thread::sleep(CANCEL_KILL_GRACE);
        if run_killer("kill", &["-0", "--", &group]) {
            run_killer("kill", &["-KILL", "--", &group]);
        }
    });
}

/// Запускает утилиту сигнала и ждёт её завершения: иначе на POSIX каждая отмена
/// оставляла бы зомби-процесс killer. Результат — действительно ли доставлен
/// сигнал, а не только запущен `kill`.
fn run_killer(program: &str, args: &[&str]) -> bool {
    quiet_command(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

/// Сводка Robocopy состоит из трёх строк по шесть чисел: каталоги, файлы,
/// байты. Названия строк локализованы, поэтому разбираем только структуру.
fn numeric_summary_rows(lines: &[String]) -> Vec<Vec<u64>> {
    lines
        .iter()
        .rev()
        .filter_map(|line| {
            let (_, values) = line.split_once(':')?;
            let numbers: Vec<u64> = values
                .split_whitespace()
                .filter_map(|value| value.parse().ok())
                .collect();
            (numbers.len() == 6).then_some(numbers)
        })
        .take(3)
        .collect()
}

fn skipped_transfer_warning(label: &str, lines: &[String]) -> Vec<String> {
    let rows = numeric_summary_rows(lines);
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

fn parse_transfer_stats(lines: &[String]) -> Option<TransferStats> {
    if let Some(bytes) = numeric_summary_rows(lines).first() {
        return Some(TransferStats {
            done: bytes.get(1).copied().unwrap_or(0),
            total: bytes.first().copied(),
        });
    }
    let total = rsync_stat(lines, "Total file size:");
    let done = rsync_stat(lines, "Total transferred file size:")?;
    Some(TransferStats { done, total })
}

fn rsync_stat(lines: &[String], prefix: &str) -> Option<u64> {
    lines
        .iter()
        .find_map(|line| parse_byte_count(line.trim().strip_prefix(prefix)?.trim()))
}

fn parse_byte_count(value: &str) -> Option<u64> {
    let mut parts = value.split_whitespace();
    let token = parts.next()?.replace(',', "");
    let split = token
        .find(|ch: char| ch.is_ascii_alphabetic())
        .unwrap_or(token.len());
    let (number, attached_unit) = token.split_at(split);
    let value: f64 = number.parse().ok()?;
    let unit = if attached_unit.is_empty() {
        parts.next().unwrap_or("bytes")
    } else {
        attached_unit
    };
    let multiplier = match unit.to_ascii_lowercase().as_str() {
        "b" | "byte" | "bytes" => 1.0,
        "k" | "kb" | "kib" => 1024.0,
        "m" | "mb" | "mib" => 1024.0 * 1024.0,
        "g" | "gb" | "gib" => 1024.0 * 1024.0 * 1024.0,
        "t" | "tb" | "tib" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    Some((value * multiplier).round() as u64)
}

/// Что даёт разбор вывода одного шага: байты для прогресса, предупреждения и
/// первая ошибка. Собирается за один проход и без обращения к приложению, чтобы
/// каждый побег разбора (robocopy, rsync, tar) проверялся на фейковом выводе.
#[derive(Debug)]
struct StepSummary {
    stats: Option<TransferStats>,
    warnings: Vec<String>,
    error: Option<String>,
}

fn summarize_step(label: &str, report_skipped: bool, lines: &[String]) -> StepSummary {
    StepSummary {
        stats: parse_transfer_stats(lines),
        warnings: if report_skipped {
            skipped_transfer_warning(label, lines)
        } else {
            Vec::new()
        },
        error: lines.iter().find(|line| is_error_line(line)).cloned(),
    }
}

/// Причина падения шага: строка ошибки из вывода, код возврата и подсказка
/// утилиты. Ошибки в хвосте может не оказаться (ее срезало ограничением), тогда
/// пользователь видит хотя бы код и то, что он значит для приёмника.
fn failure_detail(program: &str, code: Option<i32>, error: Option<&str>, lines: &[String]) -> String {
    let code_text = match code {
        Some(code) => format!("код возврата {code}"),
        None => "процесс завершён сигналом".to_string(),
    };
    // Для транспорта SSH вывод даёт причину: код 255 у всех отказов общий, а
    // «Host key verification failed.» и «Permission denied (publickey)» требуют
    // разных действий. Локальные команды (`rm`, `grep`) под тот же разбор
    // не попадают — у них «Permission denied» значит отсутствие прав.
    let hint = if is_ssh_transport(program) {
        ssh_failure_reason(lines).or_else(|| explain_exit_code(program, code))
    } else {
        explain_exit_code(program, code)
    };
    match (error, hint) {
        (Some(line), Some(hint)) => format!("{line} ({code_text}: {hint})"),
        (Some(line), None) => line.to_string(),
        (None, Some(hint)) => format!("{code_text}: {hint}"),
        (None, None) => code_text,
    }
}

/// Программа, чей вывод читается как отказ SSH-транспорта. `rsync` входит: его
/// `-e ssh` печатает строки вложенного ssh в общий вывод (замер openrsync,
/// 08.12.2026).
fn is_ssh_transport(program: &str) -> bool {
    let name = program
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(program)
        .to_ascii_lowercase();
    matches!(
        name.strip_suffix(".exe").unwrap_or(&name),
        "ssh" | "scp" | "sftp" | "rsync"
    )
}

fn emit_event(app: &AppHandle, event: &JobEvent) {
    let _ = app.emit(JOB_EVENT, event.clone());
}

#[cfg(test)]
mod tests {
    use super::*;
    // Убивающие утилиты тестов — POSIX-ветка отмены: на Windows импорт не нужен.
    #[cfg(unix)]
    use std::process::Command;

    fn collect_bytes(bytes: &[u8]) -> Vec<String> {
        collect_lines(bytes, Arc::new(AtomicU64::new(0)), Instant::now(), None)
    }

    fn collect(text: &str) -> Vec<String> {
        collect_bytes(text.as_bytes())
    }

    /// Кроссплатформенное удаление одного файла: используется, чтобы проверить,
    /// какие шаги живой очереди выполняются после отмены.
    fn remove_command(path: &std::path::Path) -> ExternalCommand {
        let text = path.to_string_lossy().into_owned();
        #[cfg(windows)]
        {
            ExternalCommand::new("удалить", "cmd.exe", &["/c", "del", "/Q", &text])
        }
        #[cfg(not(windows))]
        {
            ExternalCommand::new("удалить", "rm", &["-f", "--", &text])
        }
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
    fn queue_keeps_order_and_snapshot_revisions() {
        let jobs = Jobs::default();
        let (first, start_worker) = jobs.enqueue(
            Task::Touch {
                path: "/tmp/first.txt".into(),
                update_existing: false,
            },
            "Создать first.txt".into(),
        );
        let (second, start_second) = jobs.enqueue(
            Task::Touch {
                path: "/tmp/second.txt".into(),
                update_existing: false,
            },
            "Создать second.txt".into(),
        );

        assert!(start_worker);
        assert!(!start_second);
        let snapshots = jobs.snapshots();
        assert_eq!(snapshots.len(), 2);
        assert_eq!(snapshots[0].id, first);
        assert_eq!(snapshots[1].id, second);
        assert_eq!(snapshots[0].status, JobStatus::Queued);
        assert_eq!(snapshots[1].status, JobStatus::Queued);
        assert!(snapshots[1].revision > snapshots[0].revision);
        assert_eq!(snapshots[0].label, "Создание файла");
    }

    /// Панель задач показывает заголовок первой строкой, а метку шага — второй.
    /// Значит заголовок обязан пережить смену метки на каждом шаге, иначе задача
    /// потеряет имя передаваемого объекта ещё до завершения (#213).
    #[test]
    fn title_survives_every_step_label_change() {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/first.txt");
        for label in ["Скопировать", "Сверка", "Очистить временный архив"] {
            let mut journal = RunJournal::default();
            journal.record_step(true);
            jobs.apply(&id, |event| journal.write_into(JobStatus::Running, label, 1, event))
                .expect("задача в очереди есть");
        }

        let record = &jobs.snapshots()[0];
        assert_eq!(record.label, "Очистить временный архив");
        assert_eq!(record.title, "Создать /tmp/first.txt");
    }

    /// Фронтенд передаёт заголовок не во всех вызовах: пустая строка не должна
    /// оставлять панель первой колонки без текста.
    #[test]
    fn empty_title_falls_back_to_the_task_label() {
        let jobs = Jobs::default();
        let (id, _) = jobs.enqueue(
            Task::Touch {
                path: "/tmp/first.txt".into(),
                update_existing: false,
            },
            "   ".into(),
        );

        let record = &jobs.snapshots()[0];
        assert_eq!(record.id, id);
        assert_eq!(record.title, record.label);
    }

    /// Снимок `list_jobs` — это то, чем фронтенд восстанавливает панель после
    /// перезагрузки, поэтому в нём обязана быть одна запись на задачу, в финальном
    /// состоянии и с проставленными временами.
    #[test]
    fn snapshot_keeps_one_final_record_per_job() {
        let jobs = Jobs::default();
        let (id, _) = jobs.enqueue(
            Task::Touch {
                path: "/tmp/first.txt".into(),
                update_existing: false,
            },
            "Создать first.txt".into(),
        );
        jobs.apply(&id, |event| event.status = JobStatus::Started);
        jobs.apply(&id, |event| event.step = 3);
        jobs.apply(&id, |event| event.total = 4);
        jobs.apply(&id, |event| event.status = JobStatus::Done);

        let snapshot = jobs.snapshots();
        assert_eq!(snapshot.len(), 1, "одна задача дублируется в снимке");
        assert_eq!(snapshot[0].status, JobStatus::Done);
        assert_eq!(snapshot[0].step, 3);
        assert_eq!(snapshot[0].total, 4);
        assert!(snapshot[0].started_at.is_some(), "время старта потеряно");
        assert!(
            snapshot[0].finished_at.is_some(),
            "терминальное состояние без времени завершения"
        );
    }

    #[test]
    fn every_update_emits_a_strictly_higher_revision() {
        let jobs = Jobs::default();
        let (id, _) = jobs.enqueue(
            Task::Touch {
                path: "/tmp/first.txt".into(),
                update_existing: false,
            },
            "Создать first.txt".into(),
        );

        let mut emitted = Vec::new();
        for step in 1..=5 {
            let event = jobs
                .apply(&id, |event| event.step = step)
                .expect("задача должна остаться в очереди");
            emitted.push(event.revision);
        }

        // Фронтенд отбрасывает событие с ревизией не новой: повторный номер
        // означал бы молча потерянный прогресс, а не дубль в журнале.
        for pair in emitted.windows(2) {
            assert!(pair[1] > pair[0], "ревизии не растут: {emitted:?}");
        }
        assert_eq!(jobs.snapshots()[0].revision, *emitted.last().unwrap());
    }

    #[test]
    fn updates_for_an_unknown_job_emit_nothing() {
        let jobs = Jobs::default();
        let _ = jobs.enqueue(
            Task::Touch {
                path: "/tmp/first.txt".into(),
                update_existing: false,
            },
            "Создать first.txt".into(),
        );
        assert!(jobs.apply("job-404", |event| event.step = 9).is_none());
        assert_eq!(jobs.snapshots().len(), 1);
        assert_eq!(jobs.snapshots()[0].step, 0);
    }

    /// Ошибки разных файлов различаются только текстом, поэтому бэкенд не схлопывает
    /// повторы: иначе две одинаковые проблемы выглядели бы одной.
    #[test]
    fn errors_keep_arrival_order_and_are_not_merged() {
        let jobs = Jobs::default();
        let (id, _) = jobs.enqueue(
            Task::Touch {
                path: "/tmp/first.txt".into(),
                update_existing: false,
            },
            "Создать first.txt".into(),
        );
        jobs.apply(&id, |event| {
            event.status = JobStatus::Started;
            event.errors.push("нет места на диске".into());
        });
        jobs.apply(&id, |event| {
            event.errors.push("обрыв SSH".into());
            event.failed = 2;
        });
        jobs.apply(&id, |event| {
            event.errors.push("нет места на диске".into());
            event.status = JobStatus::Failed;
        });

        let record = &jobs.snapshots()[0];
        assert_eq!(
            record.errors,
            vec!["нет места на диске", "обрыв SSH", "нет места на диске"]
        );
        assert_eq!(record.failed, 2);
        assert_eq!(record.status, JobStatus::Failed);
    }

    /// Задача в очереди без живого процесса: переходы состояния проверяются по
    /// состоянию реестра, а не по выполнению внешних команд.
    fn touch_job(jobs: &Jobs, path: &str) -> String {
        jobs.enqueue(
            Task::Touch {
                path: path.into(),
                update_existing: false,
            },
            format!("Создать {path}"),
        )
        .0
    }

    /// Снимок журнала в событие без `AppHandle`: ровно то, что делает воркер на
    /// каждом шаге.
    fn journal_event(
        journal: &mut RunJournal,
        status: JobStatus,
        label: &str,
        step: usize,
    ) -> JobEvent {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/journal.txt");
        jobs.apply(&id, |event| journal.write_into(status, label, step, event))
            .expect("задача в очереди есть")
    }

    /// Обрезка живёт в журнале, а не в `execute`: без неё лог нативной утилиты
    /// уехал бы в панель целиком.
    #[test]
    fn journal_keeps_the_tail_of_every_stream() {
        let mut journal = RunJournal::default();
        for index in 0..(MAX_OUTPUT_LINES + 5) {
            journal.push_error(format!("ошибка {index}"));
            journal.push_warning(format!("предупреждение {index}"));
            journal.extend_output(vec![format!("шаг {index}")]);
        }
        let event = journal_event(&mut journal, JobStatus::Failed, "Копирование", 3);
        assert_eq!(event.errors.len(), MAX_OUTPUT_LINES);
        assert_eq!(
            event.errors.last().map(String::as_str),
            Some(format!("ошибка {}", MAX_OUTPUT_LINES + 4).as_str())
        );
        assert_eq!(event.warnings.len(), MAX_OUTPUT_LINES);
        assert_eq!(event.output.len(), MAX_OUTPUT_LINES);
    }

    #[test]
    fn terminal_status_prefers_cancellation_and_needs_errors_to_fail() {
        let mut journal = RunJournal::default();
        assert_eq!(journal.terminal_status(false), JobStatus::Done);
        assert_eq!(journal.terminal_status(true), JobStatus::Cancelled);
        journal.push_error("шаг: диск переполнен".into());
        assert_eq!(journal.terminal_status(false), JobStatus::Failed);
        assert_eq!(journal.terminal_status(true), JobStatus::Cancelled);
    }

    /// Пропущенные после ошибки команды событий не публикуют, поэтому терминальный
    /// шаг обязан остаться на последнем разосланном: иначе полоса на упавшей задаче
    /// выглядела бы доведённой до конца.
    #[test]
    fn reported_step_never_moves_backwards() {
        let mut journal = RunJournal::default();
        journal.record_step(true);
        let running = journal_event(&mut journal, JobStatus::Running, "Копирование", 2);
        assert_eq!(running.step, 2);
        journal.extend_errors(vec!["шаг 2: диск переполнен".into()]);
        journal.record_step(false);
        let stalled = journal_event(&mut journal, JobStatus::Running, "Копирование", 1);
        assert_eq!(
            stalled.step, 2,
            "обратный шаг не должен вернуть прогресс назад"
        );
        let failed = journal_event(&mut journal, JobStatus::Failed, "Копирование", 2);
        assert_eq!(failed.step, 2, "пропущенные шаги не двигают прогресс");
        assert_eq!(failed.status, JobStatus::Failed);
    }

    #[test]
    fn journal_snapshot_fills_the_record_and_closes_a_terminal_one() {
        let mut journal = RunJournal::default();
        journal.record_step(true);
        journal.record_step(false);
        journal.push_error("шаг 2: обрыв".into());
        let event = journal_event(&mut journal, JobStatus::Failed, "Перенос", 2);
        assert_eq!((event.succeeded, event.failed), (1, 1));
        assert_eq!(event.label, "Перенос");
        assert_eq!(event.step, 2);
        assert_eq!(event.errors, vec!["шаг 2: обрыв".to_string()]);
        assert!(
            event.finished_at.is_some(),
            "терминальный статус обязан закрыть задачу"
        );
    }

    /// Один и тот же журнал публикуется дважды (пауза, потом отмена): второй снимок
    /// не имеет права прийти пустым там, где шаги уже описаны.
    #[test]
    fn repeated_snapshots_keep_the_journal_between_steps() {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/journal.txt");
        let mut journal = RunJournal::default();
        journal.extend_warnings(vec!["пропущено после ошибки предыдущего шага".into()]);
        journal.extend_errors(vec!["шаг: не удалось запустить robocopy".into()]);
        journal.extend_output(vec!["Скопировано 0 байт".into()]);
        let paused = jobs
            .apply(&id, |event| {
                journal.write_into(JobStatus::Paused, "Копирование", 1, event)
            })
            .expect("задача в очереди есть");
        let cancelled = jobs
            .apply(&id, |event| {
                journal.write_into(JobStatus::Cancelled, "Копирование", 1, event)
            })
            .expect("задача в очереди есть");
        assert_eq!(
            cancelled.warnings, paused.warnings,
            "снимок после паузы не должен пустеть"
        );
        assert_eq!(cancelled.errors, paused.errors);
        assert_eq!(cancelled.output, paused.output);
        assert_eq!(cancelled.revision, paused.revision + 1);
    }

    /// Игнор должен быть именно молчаливым: если бы запрещённый переход поднимал
    /// ревизию, фронтенд получил бы событие-призрак в истории.
    #[test]
    fn forbidden_transitions_emit_nothing_and_keep_revision() {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/first.txt");
        let before = jobs.snapshots()[0].revision;

        assert!(
            jobs.request_pause(&id).is_none(),
            "задачу из очереди нельзя ставить на паузу"
        );
        assert!(
            jobs.request_resume(&id).is_none(),
            "задачу из очереди нельзя возобновлять"
        );

        jobs.apply(&id, |event| event.status = JobStatus::Paused);
        assert!(
            jobs.request_pause(&id).is_none(),
            "пауза уже поставленной задачи не даёт нового события"
        );

        jobs.apply(&id, |event| event.status = JobStatus::Done);
        assert!(jobs.request_pause(&id).is_none());
        assert!(jobs.request_resume(&id).is_none());
        let (event, pid) = jobs
            .request_cancel(&id)
            .expect("терминальная отмена не ошибается");
        assert!(event.is_none() && pid.is_none());

        assert_eq!(
            jobs.snapshots()[0].revision,
            before + 2,
            "игнорируемые управления подняли ревизию"
        );
        assert_eq!(jobs.snapshots()[0].status, JobStatus::Done);
    }

    #[test]
    fn pause_marks_the_slot_and_emits_pausing() {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/first.txt");
        jobs.apply(&id, |event| {
            event.status = JobStatus::Running;
            event.step = 2;
        });

        let event = jobs
            .request_pause(&id)
            .expect("running-задача уходит на паузу");
        assert_eq!(event.status, JobStatus::Pausing);
        assert_eq!(event.step, 2, "пауза не должна сбрасывать прогресс шага");
        assert!(
            jobs.slot(&id).unwrap().lock().pause_requested,
            "слот не получил флаг паузы: воркер её не заметит"
        );
    }

    /// До первого шага задача ещё не выполняла команд, поэтому возобновление
    /// возвращает её в «Started»: иначе панель покажет «выполняется» у старта.
    #[test]
    fn resume_reports_started_before_the_first_step_and_running_after() {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/first.txt");
        jobs.apply(&id, |event| event.status = JobStatus::Pausing);
        assert_eq!(
            jobs.request_resume(&id).expect("паузу снимают").status,
            JobStatus::Started
        );

        jobs.apply(&id, |event| {
            event.status = JobStatus::Pausing;
            event.step = 3;
        });
        let event = jobs.request_resume(&id).expect("паузу снимают повторно");
        assert_eq!(event.status, JobStatus::Running);
        assert_eq!(event.step, 3);

        let slot = jobs.slot(&id).unwrap();
        assert!(
            !slot.lock().paused && !slot.lock().pause_requested,
            "после возобновления слот остался ждать"
        );
        assert!(
            slot.wait_while_paused(),
            "воркер заблокирован на снятой паузе"
        );
    }

    /// «Завершить текущий файл» (TC 2.8) — намерение пользователя, а не состояние
    /// процесса: запись остаётся выполняющейся, флаг живёт в слоте и уходит в событие
    /// отдельным полем.
    #[test]
    fn finish_keeps_the_status_and_marks_the_slot() {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/first.txt");
        jobs.apply(&id, |event| {
            event.status = JobStatus::Running;
            event.step = 1;
        });

        let event = jobs
            .request_finish(&id)
            .expect("у выполняющейся задачи есть текущий файл");
        assert_eq!(event.status, JobStatus::Running, "запрос не меняет статус");
        assert!(event.finishing, "событие не сообщило о запросе");
        assert!(jobs.slot(&id).unwrap().finishing());
    }

    /// Задача, стоящая на паузе, до границы не дойдёт, а пользователь просил доделать
    /// начатый файл. Значит запрос снимает паузу, а не отказывает.
    #[test]
    fn finish_resumes_a_paused_job_to_finish_the_current_step() {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/first.txt");
        jobs.apply(&id, |event| {
            event.status = JobStatus::Paused;
            event.step = 2;
        });
        let slot = jobs.slot(&id).unwrap();
        slot.begin_pause();

        let event = jobs.request_finish(&id).expect("пауза не отказ");
        assert_eq!(event.status, JobStatus::Running);
        assert!(event.finishing);
        let flags = {
            let guard = slot.lock();
            (guard.paused, guard.pause_requested, guard.finish_requested)
        };
        assert!(
            !flags.0 && !flags.1 && flags.2,
            "пауза осталась: пауза={}, запрос паузы={}, запрос завершения={}",
            flags.0,
            flags.1,
            flags.2
        );
        assert!(
            slot.wait_while_paused(),
            "воркер так и ждёт возобновления"
        );
    }

    #[test]
    fn finish_refuses_a_job_without_a_current_file() {
        let jobs = Jobs::default();
        let queued = touch_job(&jobs, "/tmp/first.txt");
        assert!(
            jobs.request_finish(&queued).is_none(),
            "в очереди текущего файла нет"
        );
        assert!(
            jobs.request_finish("job-missing").is_none(),
            "нет записи — нет запроса"
        );

        let id = touch_job(&jobs, "/tmp/second.txt");
        jobs.apply(&id, |event| {
            event.status = JobStatus::Running;
            event.step = 1;
        });
        jobs.apply(&id, |event| event.status = JobStatus::Done);
        assert!(
            jobs.request_finish(&id).is_none(),
            "завершённой задаче нечего дописывать"
        );
        assert!(
            !jobs.slot(&id).unwrap().finishing(),
            "отказ всё равно пометил слот"
        );

        let lost = touch_job(&jobs, "/tmp/third.txt");
        jobs.apply(&lost, |event| {
            event.status = JobStatus::Running;
            event.step = 1;
        });
        jobs.lock(&jobs.state).slots.remove(&lost);
        assert!(
            jobs.request_finish(&lost).is_none(),
            "слот потерян — запрос исполнять некому"
        );
        // Снимок без слота не имеет права выдумывать ни прогресс, ни запрос.
        let snapshot = jobs
            .apply(&lost, |event| event.step = 7)
            .expect("запись очереди жива");
        assert!(!snapshot.finishing, "событие без слота выдумало запрос");
    }

    /// Отмена сильнее запроса: после неё задача не должна выглядеть дописывающей
    /// файл — ни в слоте, ни в событии, ни в панели.
    #[test]
    fn cancel_clears_the_finish_request() {
        let slot = Arc::new(SlotState::default());
        slot.request_finish();
        assert!(slot.finishing());
        assert!(slot.cancel().is_none());
        assert!(!slot.finishing(), "отменённая задача всё ещё «завершает» файл");
        slot.request_finish();
        assert!(
            !slot.finishing(),
            "запрос после отмены возродил остановку"
        );
    }

    /// Граница живёт между шагами: до первого дописывать нечего, запрос обязан
    /// дожить до первой границы и исполниться ровно один раз.
    #[test]
    fn finish_boundary_fires_only_on_a_step_boundary() {
        let slot = Arc::new(SlotState::default());
        assert!(!apply_finish_boundary(&slot, 1), "без запроса граница молчит");

        slot.request_finish();
        assert!(
            !apply_finish_boundary(&slot, 0),
            "до первого шага останавливать нечего"
        );
        assert!(slot.finishing(), "граница до первого шага съела запрос");

        assert!(apply_finish_boundary(&slot, 1));
        assert!(slot.lock().cancelled, "остановка не ушла в путь отмены");
        assert!(
            !slot.finishing(),
            "исполненный запрос повторился бы на каждом шаге"
        );
        assert!(!apply_finish_boundary(&slot, 2), "повторный вызов не останавливает");
    }

    #[test]
    fn limits_reach_the_plan_and_the_journal_of_a_job() {
        let slot = Arc::new(SlotState::default());
        slot.lock().limits = Limits {
            kib_per_sec: Some(2048),
            priority: Some(Priority::Low),
        };
        let mut commands = vec![
            ExternalCommand::new("Синхронизировать", "rsync", &["-a", "src/", "dst/"]),
            ExternalCommand::new("Скопировать", "cp", &["-a", "--", "src", "dst"]),
        ];
        let mut journal = RunJournal::default();

        apply_slot_limits(&slot, &mut commands, &mut journal);

        assert_eq!(commands[0].args[0], "--bwlimit=2048");
        assert_eq!(
            commands[1].args,
            ["-a", "--", "src", "dst"],
            "у cp родного ограничителя нет, и шаг остаётся как был"
        );
        assert_eq!(
            journal.output,
            [
                "Приоритет процесса: ниже обычного".to_string(),
                "Ограничение скорости 2 МБ/с: rsync".to_string(),
            ]
        );
        assert_eq!(journal.warnings.len(), 1, "про cp журнал предупреждает");
        assert!(journal.warnings[0].contains("у cp нет родного ограничителя"));
    }

    #[test]
    fn limits_are_captured_when_a_job_is_queued() {
        let jobs = Jobs::default();
        jobs.set_limits(Limits {
            kib_per_sec: Some(9_000_000_000),
            priority: Some(Priority::Idle),
        });
        let (id, _) = jobs.enqueue(Task::Mkdir { path: "a".into() }, "Создать каталог".into());
        let slot = jobs.slot(&id).expect("задача в реестре");

        // Потолок применяется к настройке, а не к каждому шагу.
        assert_eq!(slot.lock().limits.kib_per_sec, Some(crate::limits::MAX_KIB_PER_SEC));
        assert_eq!(slot.lock().limits.priority, Some(Priority::Idle));

        // Смена настройки позже не переписывает то, что задаче уже обещано.
        jobs.set_limits(Limits::default());
        assert_eq!(slot.lock().limits.priority, Some(Priority::Idle));
        let (fresh, _) = jobs.enqueue(Task::Mkdir { path: "b".into() }, "Создать".into());
        assert_eq!(jobs.slot(&fresh).unwrap().lock().limits, Limits::default());
    }

    /// Понижение приоритета — отдельное решение пользователя: при пустых лимитах
    /// шаг не должен ни трогать процесс, ни жаловаться. Мёртвый идентификатор
    /// выбран намеренно: полез бы код понижать без запроса — отказ службы дал бы
    /// заметку.
    #[test]
    fn priority_without_a_request_touches_nothing() {
        let slot = Arc::new(SlotState::default());

        apply_slot_priority(&slot, u32::MAX);

        assert!(
            slot.take_notes().is_empty(),
            "приоритет не просили — жалобы в журнале быть не должно"
        );
    }

    #[test]
    fn a_failed_priority_change_leaves_a_warning() {
        let slot = Arc::new(SlotState::default());
        slot.lock().limits = Limits {
            kib_per_sec: None,
            priority: Some(Priority::Low),
        };

        apply_slot_priority(&slot, u32::MAX);
        let notes = slot.take_notes();

        assert_eq!(notes.len(), 1, "отказ понизить приоритет обязан быть виден");
        assert!(notes[0].starts_with("Приоритет процесса не понижен"), "{notes:?}");
        slot.push_note("ещё одна".to_string());
        slot.begin_step();
        assert!(slot.take_notes().is_empty(), "заметки шага не переезжают в следующий");
    }

    #[cfg(unix)]
    #[test]
    fn a_step_runs_the_utility_with_the_lowered_priority() {
        let dir = crate::test_sandbox("limits-priority-step");
        std::fs::create_dir_all(&dir).unwrap();
        let report = dir.join("nice.txt");
        let slot = Arc::new(SlotState::default());
        slot.lock().limits = Limits {
            kib_per_sec: None,
            priority: Some(Priority::Low),
        };
        let command = ExternalCommand::new(
            "Шаг",
            "/bin/sh",
            &[
                "-c",
                &format!(
                    "sleep 1; ps -o nice= -g $$ > '{}'",
                    report.display()
                ),
            ],
        );

        let result = run_one(&command, &slot);
        let text = std::fs::read_to_string(&report).unwrap_or_default();
        let notes = slot.take_notes();
        let _ = std::fs::remove_dir_all(&dir);

        assert!(result.is_ok(), "шаг упал: {result:?} заметки: {notes:?}");
        let values: Vec<&str> = text.split_whitespace().collect();
        assert!(!values.is_empty(), "шаг не оставил отчёт: {text:?} заметки: {notes:?}");
        assert!(
            values.iter().all(|value| *value == "10"),
            "надбавка легла не на все процессы шага: {text:?} заметки: {notes:?}"
        );
        assert!(notes.is_empty(), "renice не должен жаловаться, когда он прошёл: {notes:?}");
    }

    #[test]
    fn cancel_of_a_queued_job_drops_it_from_the_queue_and_keeps_history() {
        let jobs = Jobs::default();
        let first = touch_job(&jobs, "/tmp/first.txt");
        let second = touch_job(&jobs, "/tmp/second.txt");

        let (event, pid) = jobs.request_cancel(&first).expect("отмена очереди прошла");
        assert!(pid.is_none(), "у задачи из очереди нет процесса");
        assert_eq!(
            event.expect("снятая задача получает событие").status,
            JobStatus::Cancelled
        );

        let state = jobs.lock(&jobs.state);
        let queued: Vec<&String> = state.queue.iter().map(|(id, _)| id).collect();
        assert_eq!(
            queued,
            vec![&second],
            "отменённая задача осталась в очереди"
        );
        assert!(
            !state.slots.contains_key(&first),
            "слот снятой задачи остался в реестре"
        );
        drop(state);
        assert_eq!(jobs.snapshots()[0].status, JobStatus::Cancelled);
        assert_eq!(jobs.snapshots()[1].status, JobStatus::Queued);
    }

    /// Исполняемую задачу останавливает воркер: команда лишь возвращает pid и ставит
    /// флаг, иначе в журнале появились бы две записи об одной отмене.
    #[test]
    fn cancel_of_a_running_job_returns_a_pid_without_an_event() {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/first.txt");
        // Воркер забирает задачу из очереди до запуска команд, поэтому у исполняемой
        // задачи в очереди уже нет: иначе отмена считалась бы снятием с очереди.
        jobs.lock(&jobs.state)
            .queue
            .retain(|(queued_id, _)| queued_id != &id);
        jobs.apply(&id, |event| {
            event.status = JobStatus::Running;
            event.step = 1;
        });
        jobs.slot(&id).unwrap().lock().pid = Some(4242);

        let (event, pid) = jobs.request_cancel(&id).expect("отмена запущенной задачи");
        assert_eq!(pid, Some(4242));
        assert!(event.is_none(), "команда не должна сама завершать запись");

        let binding = jobs.slot(&id).unwrap();
        let slot = binding.lock();
        assert!(slot.cancelled && !slot.pause_requested);
        drop(slot);
        assert_eq!(jobs.snapshots()[0].status, JobStatus::Running);
    }

    #[test]
    fn controls_on_a_lost_slot_silently_ignore_or_report() {
        let jobs = Jobs::default();
        let id = touch_job(&jobs, "/tmp/first.txt");
        jobs.apply(&id, |event| {
            event.status = JobStatus::Running;
            event.step = 1;
        });
        jobs.lock(&jobs.state).slots.remove(&id);

        assert!(jobs.request_pause(&id).is_none());
        assert!(jobs.request_resume(&id).is_none());
        assert_eq!(
            jobs.request_cancel(&id).err().as_deref(),
            Some("Задача не зарегистрирована"),
            "отмена без слота не должна проходить молча"
        );
    }

    /// Порядок выдачи задач определяет, какая операция дойдёт до диска первой, поэтому
    /// он проверяется без потока и без AppHandle.
    #[test]
    fn take_next_follows_queue_order_and_marks_the_job_active() {
        let jobs = Jobs::default();
        let first = touch_job(&jobs, "/tmp/first.txt");
        let second = touch_job(&jobs, "/tmp/second.txt");

        assert_eq!(jobs.take_next().map(|(id, _)| id), Some(first.clone()));
        {
            let state = jobs.lock(&jobs.state);
            assert_eq!(state.active.as_deref(), Some(first.as_str()));
            assert_eq!(state.queue.len(), 1);
            assert!(
                state.worker_active,
                "в очереди ещё есть задачи, исполнитель занят"
            );
        }
        assert_eq!(jobs.take_next().map(|(id, _)| id), Some(second.clone()));
        assert_eq!(
            jobs.take_next(),
            None,
            "пустая очередь должна остановить воркер"
        );
        let state = jobs.lock(&jobs.state);
        assert!(
            !state.worker_active,
            "флаг исполнителя не снят после опустошения очереди"
        );
        assert_eq!(state.active.as_deref(), Some(second.as_str()));
    }

    #[test]
    fn cancelled_queued_job_is_never_taken_by_the_worker() {
        let jobs = Jobs::default();
        let first = touch_job(&jobs, "/tmp/first.txt");
        let second = touch_job(&jobs, "/tmp/second.txt");
        jobs.request_cancel(&first).expect("снятие с очереди");

        assert_eq!(jobs.take_next().map(|(id, _)| id), Some(second));
        assert_eq!(jobs.take_next(), None);
        assert_eq!(jobs.snapshots()[0].status, JobStatus::Cancelled);
    }

    /// Завершение чужой задачи не должно снимать отметку активности: иначе вторая
    /// параллельная отмена оставит исполняемую задачу без слота, но активной.
    #[test]
    fn finish_active_clears_only_the_matching_job() {
        let jobs = Jobs::default();
        let first = touch_job(&jobs, "/tmp/first.txt");
        let second = touch_job(&jobs, "/tmp/second.txt");
        jobs.take_next();

        jobs.finish_active(&second);
        assert_eq!(
            jobs.lock(&jobs.state).active.as_deref(),
            Some(first.as_str())
        );

        jobs.finish_active(&first);
        let state = jobs.lock(&jobs.state);
        assert_eq!(state.active, None);
        assert!(
            !state.slots.contains_key(&first),
            "слот завершённой задачи остался"
        );
    }

    #[test]
    fn history_is_bounded_without_dropping_active_jobs() {
        let record = |index: usize, status: JobStatus| JobEvent {
            id: format!("job-{index}"),
            revision: index as u64,
            status,
            label: "test".into(),
            title: "Тестовая задача".into(),
            step: 0,
            total: 0,
            errors: Vec::new(),
            warnings: Vec::new(),
            output: Vec::new(),
            succeeded: 0,
            failed: 0,
            active_ms: 0,
            paused_ms: 0,
            bytes_done: None,
            bytes_total: None,
            created_at: 0,
            started_at: None,
            finished_at: None,
            finishing: false,
        };
        let mut records = VecDeque::from([record(0, JobStatus::Queued)]);
        records.extend((1..=MAX_JOB_HISTORY + 5).map(|index| record(index, JobStatus::Done)));
        trim_history(&mut records);

        assert_eq!(records.len(), MAX_JOB_HISTORY);
        assert_eq!(
            records.front().map(|event| event.id.as_str()),
            Some("job-0")
        );
        assert!(records
            .iter()
            .all(|event| event.status != JobStatus::Queued || event.id == "job-0"));
    }

    #[test]
    fn paused_worker_wakes_on_resume_or_cancel() {
        use std::sync::mpsc;

        let slot = Arc::new(SlotState::default());
        slot.request_pause();
        assert!(slot.lock().pause_requested);
        slot.begin_pause();
        assert!(slot.lock().paused);

        let (sender, receiver) = mpsc::channel();
        let waiter = slot.clone();
        let thread = std::thread::spawn(move || {
            let _ = sender.send(waiter.wait_while_paused());
        });
        assert!(receiver.recv_timeout(Duration::from_millis(50)).is_err());
        slot.resume();
        assert_eq!(receiver.recv_timeout(Duration::from_secs(1)), Ok(true));
        thread.join().unwrap();

        slot.request_pause();
        slot.begin_pause();
        let (sender, receiver) = mpsc::channel();
        let waiter = slot.clone();
        let thread = std::thread::spawn(move || {
            let _ = sender.send(waiter.wait_while_paused());
        });
        assert!(receiver.recv_timeout(Duration::from_millis(50)).is_err());
        assert!(slot.cancel().is_none());
        assert_eq!(receiver.recv_timeout(Duration::from_secs(1)), Ok(false));
        thread.join().unwrap();
    }

    /// Отмена обязана останавливать не только оболочку шага, но и её детей:
    /// живой `sh -c` переживает сигнал, а rsync или tar продолжает писать в
    /// приёмник и держит трубы после «отменённой» задачи.
    #[test]
    #[cfg(unix)]
    fn cancel_stops_the_whole_process_group() {
        let pidfile = std::env::temp_dir().join(format!(
            "filer-tree-{}-{}.pid",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|value| value.subsec_nanos())
                .unwrap_or(0)
        ));
        let pid_text = pidfile.to_string_lossy().into_owned();
        let command = ExternalCommand::new(
            "дерево",
            "sh",
            &[
                "-c",
                "sleep 30 & echo $! > \"$1\"; wait",
                "filer-tree",
                &pid_text,
            ],
        );
        let slot = Arc::new(SlotState::default());
        let worker = slot.clone();
        let handle = std::thread::spawn(move || run_one_inner(&command, &worker, None, None, true));

        let grandchild = wait_for_recorded_pid(&pidfile);
        let pid = slot.cancel().expect("процесс задачи зарегистрировал pid");
        terminate(pid);

        for _ in 0..60 {
            if !posix_process_alive(grandchild) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = std::fs::remove_file(&pidfile);
        assert!(
            !posix_process_alive(grandchild),
            "наследник {grandchild} выжил после отмены группы {pid}"
        );
        let _ = handle.join();
    }

    #[cfg(unix)]
    fn wait_for_recorded_pid(path: &std::path::Path) -> u32 {
        for _ in 0..100 {
            if let Ok(text) = std::fs::read_to_string(path) {
                if let Ok(pid) = text.trim().parse::<u32>() {
                    return pid;
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("оболочка не записала pid наследника в {path:?}");
    }

    #[cfg(unix)]
    fn posix_process_alive(pid: u32) -> bool {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    #[test]
    fn dependent_cleanup_is_skipped_after_failed_copy() {
        let cleanup = ExternalCommand::new("Удалить источник", "rm", &["-rf", "a"]).after_success();
        let independent = ExternalCommand::new("Скопировать", "scp", &["a", "b"]);
        assert!(!command_allowed(&cleanup, true));
        assert!(command_allowed(&cleanup, false));
        assert!(command_allowed(&independent, true));
        let always = ExternalCommand::new("Очистка", "rm", &["-rf", "tmp"]).always();
        assert!(command_allowed(&always, true));
    }

    /// Fault-injection требует честного ответа о состоянии данных. Разница между
    /// staged-переносом и прямой передачей видна только в этой фразе: в первом
    /// случае приёмник цел, во втором — изменён, и повтор действует по-разному.
    #[test]
    fn state_note_separates_staged_and_direct_failures() {
        let staged = crate::platform::posix_transfer_commands(
            &["/tmp/src/a.txt".to_string()],
            "/tmp/dst",
            true,
            false,
            "",
            &[],
        );
        let note = state_note(&staged, VisibleChanges::default()).unwrap_or_default();
        assert!(note.contains("приёмник не изменён"), "{note}");
        assert!(note.contains("не опубликован"), "{note}");
        // Перенос ещё не тронул источник, и данные не продублировались.
        assert!(note.contains("источник на месте"), "{note}");

        // Атомарная публикация, оборвавшаяся на середине, приёмник не меняет:
        // виден либо старый объект, либо ничего.
        let atomic = vec![ExternalCommand::new(
            "Атомарно разместить",
            "filer",
            &["--publish", "1", "a", "true"],
        )
        .writes_receiver()];
        let note = state_note(&atomic, VisibleChanges::default()).unwrap_or_default();
        assert!(note.contains("приёмник не изменён"), "{note}");
        assert!(!note.contains("передача оборвалась"), "{note}");

        // Движок синхронизации пишет прямо в каталог приёмника по файлам:
        // оборванный шаг означает частично перезаписанные данные.
        let direct = vec![
            ExternalCommand::new("Синхронизировать (rsync)", "rsync", &["-a", "src/", "dst/"])
                .partial_write(),
            ExternalCommand::new(
                "Удалить источник после переноса",
                "rm",
                &["-rf", "--", "src"],
            )
            .removes_source(),
        ];
        let broken = VisibleChanges {
            partial_breaks: 1,
            ..VisibleChanges::default()
        };
        let note = state_note(&direct, broken).unwrap_or_default();
        assert!(note.contains("приёмник обновлён не целиком"), "{note}");
        assert!(note.contains("перечитайте список"), "{note}");
        // rsync пишет объект через временный файл, поэтому обрыв передачи не
        // означает недописанный файл по целевому имени — оговорка не нужна.
        assert!(!note.contains("недописанные файлы"), "{note}");
        // Неатомарный сбой не даёт обещать, что источник цел: `mv` между
        // разделами удаляет исходник только после полной копии, а rsync его
        // не трогает, но журнал не должен это подразумевать молча.
        assert!(!note.contains("источник на месте"), "{note}");

        // План без шага публикации (mkdir, удаление, хеш) не может быть
        // «недописан», и объяснять там нечего.
        let plain = vec![ExternalCommand::new(
            "Удалить",
            "rm",
            &["-rf", "--", "/tmp/src"],
        )];
        assert!(state_note(&plain, VisibleChanges::default()).is_none());
    }

    /// Перенос с несколькими источниками публикует и удаляет по объекту за шаг,
    /// поэтому числа в фразе должны совпадать с фактическим осадком.
    #[test]
    fn state_note_counts_published_objects_and_removed_sources() {
        let commands = vec![
            ExternalCommand::new(
                "Атомарно разместить",
                "filer",
                &["--publish", "1", "a", "true"],
            )
            .writes_receiver(),
            ExternalCommand::new(
                "Атомарно разместить",
                "filer",
                &["--publish", "2", "b", "true"],
            )
            .writes_receiver(),
            ExternalCommand::new("Удалить источник после переноса", "rm", &["-rf", "--", "a"])
                .removes_source(),
            ExternalCommand::new("Удалить источник после переноса", "rm", &["-rf", "--", "b"])
                .removes_source(),
        ];
        // Первая публикация прошла, вторая оборвалась: объект в приёмнике один,
        // источник не удалён — данные лежат в двух местах. Атомарный шаг сам по
        // себе не оставляет половиц, поэтому «неатомарной записи» в фразе нет.
        let note = state_note(
            &commands,
            VisibleChanges {
                published: 1,
                partial_breaks: 0,
                torn_breaks: 0,
                sources_removed: 0,
            },
        )
        .unwrap_or_default();
        assert!(note.contains("опубликовано 1 из 2 объектов"), "{note}");
        assert!(
            !note.contains("недописанные файлы"),
            "атомарный сбой не выглядит как недописанный файл: {note}"
        );
        assert!(note.contains("данные лежат в двух местах"), "{note}");

        // Оба объекта опубликованы, но удаление первого источника упало: повтор
        // переноса уже не откатит удалённое, и это отдельная фраза.
        let note = state_note(
            &commands,
            VisibleChanges {
                published: 2,
                partial_breaks: 0,
                torn_breaks: 0,
                sources_removed: 1,
            },
        )
        .unwrap_or_default();
        assert!(note.contains("все объекты уже опубликованы"), "{note}");
        assert!(
            note.contains("источник удалён для 1 из 2 объектов"),
            "{note}"
        );
        assert!(
            !note.contains("данные лежат в двух местах"),
            "частичное удаление не должно выглядеть полным простоем: {note}"
        );

        // Тот же счётчик опубликованных, но второй шаг пишет по целевому имени
        // без временного файла: к «опубликовано 1 из 2» добавляется оговорка про
        // недописанный объект.
        let mixed = vec![
            ExternalCommand::new(
                "Атомарно разместить",
                "filer",
                &["--publish", "1", "a", "true"],
            )
            .writes_receiver(),
            ExternalCommand::new(
                "Синхронизировать (tar: распаковка)",
                "tar",
                &["-xf", "t.tar"],
            )
            .torn_write(),
        ];
        let note = state_note(
            &mixed,
            VisibleChanges {
                published: 1,
                partial_breaks: 1,
                torn_breaks: 1,
                sources_removed: 0,
            },
        )
        .unwrap_or_default();
        assert!(note.contains("опубликовано 1 из 2 объектов"), "{note}");
        assert!(note.contains("передача оборвалась на середине"), "{note}");
        assert!(
            note.contains("по целевым путям возможны недописанные файлы"),
            "{note}"
        );
    }

    // ────────────────────────── живая fault-injection ──────────────────────────
    //
    // Флаги движков и формулировка `state_note` стоят ровно столько, сколько
    // проверено на настоящих процессах: ниже планы прогоняются тем же порядком,
    // что и рабочая задача, а состояние приёмника читается с диска, а не из
    // представлений о поведении tar, rsync и `cp`.

    /// Корень песочницы: `/tmp/filer-x-check/fault`, `FILER_FAULT_DIR` переносит
    /// её на другой раздел, когда нужно проверить поведение вне рабочего тома.
    #[cfg(unix)]
    fn fault_dir() -> std::path::PathBuf {
        std::env::var("FILER_FAULT_DIR")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| std::path::PathBuf::from("/tmp/filer-x-check/fault"))
    }

    /// Песочница одной проверки, удаляемая вместе со всем содержимым, в том
    /// числе когда утверждение упало на середине.
    #[cfg(unix)]
    struct FaultSandbox(std::path::PathBuf);

    #[cfg(unix)]
    impl FaultSandbox {
        fn new(label: &str) -> Self {
            static NONCE: AtomicU64 = AtomicU64::new(0);
            let dir = fault_dir().join(format!(
                "{label}-{}-{}",
                std::process::id(),
                NONCE.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&dir)
                .unwrap_or_else(|error| panic!("не удалось создать песочницу {dir:?}: {error}"));
            FaultSandbox(dir)
        }

        fn join(&self, name: &str) -> std::path::PathBuf {
            self.0.join(name)
        }

        fn text(&self, name: &str) -> String {
            self.join(name).to_string_lossy().into_owned()
        }
    }

    #[cfg(unix)]
    impl Drop for FaultSandbox {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    fn write_blob(path: &std::path::Path, bytes: usize) {
        use std::io::Write;
        let mut file = std::fs::File::create(path)
            .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        let chunk = vec![0xA5u8; 64 * 1024];
        let mut left = bytes;
        while left > 0 {
            let take = left.min(chunk.len());
            file.write_all(&chunk[..take])
                .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
            left -= take;
        }
    }

    /// Что легло в приёмник: относительные имена и размеры, отсортированные.
    /// Каталоги помечены `u64::MAX`, чтобы тест различал объект и папку.
    #[cfg(unix)]
    fn tree(root: &std::path::Path) -> Vec<(String, u64)> {
        let mut found = Vec::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(current) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&current) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                let name = path
                    .strip_prefix(root)
                    .unwrap_or(path.as_path())
                    .display()
                    .to_string();
                if path.is_dir() {
                    found.push((name, u64::MAX));
                    stack.push(path);
                } else if let Ok(metadata) = std::fs::symlink_metadata(&path) {
                    found.push((name, metadata.len()));
                }
            }
        }
        found.sort();
        found
    }

    #[cfg(unix)]
    struct FaultRun {
        errors: Vec<String>,
        warnings: Vec<String>,
        changes: VisibleChanges,
        cancelled: bool,
    }

    #[cfg(unix)]
    impl StepSink for FaultRun {
        fn warn(&mut self, line: String) {
            self.warnings.push(line);
        }

        fn fail_all(&mut self, lines: Vec<String>) {
            self.errors.extend(lines);
        }
    }

    #[cfg(unix)]
    impl FaultRun {
        /// Та самая строка журнала, которую видит пользователь после обрыва.
        fn note(&self) -> String {
            self.warnings
                .iter()
                .find(|line| line.starts_with("Состояние данных: "))
                .cloned()
                .unwrap_or_default()
        }

        fn text(&self) -> String {
            self.errors.join("\n")
        }
    }

    /// Прогон плана тем же порядком, что и цикл `execute`: зависимости шагов,
    /// отмена, очистка и бухгалтерия видимых изменений. Свой порядок подсчёта
    /// тест проверял бы не тот код, который исполняется в приложении.
    #[cfg(unix)]
    fn run_fault_plan(commands: &[ExternalCommand], slot: &SharedSlot) -> FaultRun {
        let mut run = FaultRun {
            errors: Vec::new(),
            warnings: Vec::new(),
            changes: VisibleChanges::default(),
            cancelled: false,
        };
        let mut previous_failed = false;
        for (index, command) in commands.iter().enumerate() {
            stop_after_step(slot, index, &mut run.warnings);
            if is_cancelled(slot) {
                run.cancelled = true;
                drain_cleanup(commands, index, slot, &mut run.warnings);
                break;
            }
            if !command_allowed(command, previous_failed) {
                run.warnings.push(skipped_step_note(command));
                continue;
            }
            match run_fault_step(command, slot) {
                Ok(lines) => {
                    let command_errors = step_error_lines(command, &lines);
                    let step_ok = command_errors.is_empty();
                    previous_failed = route_step_errors(
                        command,
                        step_ok,
                        command_errors,
                        previous_failed,
                        &mut run,
                    );
                    record_change(&mut run.changes, command, step_ok);
                }
                Err(reason) => {
                    record_change(&mut run.changes, command, false);
                    if !is_cancelled(slot) {
                        let reason = labelled_error(command, &reason);
                        previous_failed = route_step_errors(
                            command,
                            false,
                            vec![reason],
                            previous_failed,
                            &mut run,
                        );
                    }
                }
            }
            run.warnings.extend(slot.take_notes());
            if is_cancelled(slot) {
                run.cancelled = true;
                drain_cleanup(commands, index + 1, slot, &mut run.warnings);
                break;
            }
        }
        if run.cancelled || !run.errors.is_empty() {
            push_state_note(commands, run.changes, &mut run.warnings);
        }
        run
    }

    /// Один шаг плана. Внутренний CLI публикации живёт в бинарнике приложения,
    /// тестовый harness флага не знает, поэтому тот же код вызывается напрямую.
    #[cfg(unix)]
    fn run_fault_step(command: &ExternalCommand, slot: &SharedSlot) -> Result<Vec<String>, String> {
        if command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG) {
            let request = crate::publish::PublishRequest {
                from: command.args[1].clone().into(),
                to: command.args[2].clone().into(),
                overwrite: command.args[3] == "true",
            };
            return crate::publish::run(&request).map(|leftovers| {
                leftovers
                    .into_iter()
                    .map(|line| format!("{}: {line}", command.label))
                    .collect()
            });
        }
        run_one(command, slot).map(|result| result.lines)
    }

    /// Усечённый архив — «разрыв трубы» в чистом виде: шаг завершается ненулевым
    /// кодом, часть объектов уже легла в приёмник, и журнал обязан сказать и то,
    /// и другое. Проверено 30.11.2026 на bsdtar 3.5.3: обрезанный поток даёт код
    /// 1, строку про усечение и останавливается на середине набора.
    #[test]
    #[cfg(unix)]
    fn truncated_tar_reports_a_partial_receiver() {
        let sandbox = FaultSandbox::new("tar");
        let src = sandbox.join("src");
        let dst = sandbox.join("dst");
        std::fs::create_dir_all(&src).expect("создан источник");
        std::fs::create_dir_all(&dst).expect("создан приёмник");
        for index in 1..=6usize {
            write_blob(&src.join(format!("f{index}.bin")), 20 * 1024);
        }

        let slot = Arc::new(SlotState::default());
        let whole = sandbox.text("whole.tar");
        let packed = ExternalCommand::new(
            "Собрать архив",
            "tar",
            &["-cf", &whole, "-C", &sandbox.text("src"), "."],
        );
        run_one(&packed, &slot).expect("tar собрал архив");
        let bytes = std::fs::read(&whole).expect("архив на диске");
        assert!(
            bytes.len() > 60 * 1024,
            "архив подозрительно мал: {}",
            bytes.len()
        );
        let cut = sandbox.text("cut.tar");
        std::fs::write(&cut, &bytes[..bytes.len() / 2]).expect("усечённый архив записан");

        let unpack = ExternalCommand::new(
            "Синхронизировать (tar: распаковка)",
            "tar",
            &["-xf", &cut, "-C", &sandbox.text("dst")],
        )
        .torn_write();
        let run = run_fault_plan(&[unpack], &slot);
        let note = run.note();
        assert!(!run.errors.is_empty(), "усечённый tar обязан дать ошибку");
        assert!(
            run.text().contains("код возврата"),
            "код возврата tar должен попасть в журнал: {:?}",
            run.errors
        );
        let landed = tree(&dst);
        assert!(
            !landed.is_empty() && landed.len() < 6,
            "распаковка не остановилась на середине: {landed:?}"
        );
        assert_eq!(run.changes.partial_breaks, 1);
        assert_eq!(run.changes.torn_breaks, 1);
        assert!(note.contains("передача оборвалась на середине"), "{note}");
        assert!(
            note.contains("по целевым путям возможны недописанные файлы"),
            "tar пишет прямо по целевому имени: {note}"
        );
    }

    /// Живой обрыв передачи: приёмник обновлён не целиком, перечитывать список
    /// обязательно. Открытый вопрос, который закрывает тест, — оставляют ли
    /// движки недописанные файлы по видимому пути. Проверено 30.11.2026 на
    /// openrsync: текущий объект живёт в `.имя.XXXXXX`, после SIGTERM там не
    /// остаётся ничего, а переданные файлы имеют ровно исходный размер.
    #[test]
    #[cfg(unix)]
    #[ignore = "нужен rsync с --bwlimit: обрыв ставится на живую передачу"]
    fn killed_rsync_leaves_only_whole_files() {
        let sandbox = FaultSandbox::new("rsync");
        let src = sandbox.join("src");
        std::fs::create_dir_all(&src).expect("создан источник");
        let file_size = 64 * 1024;
        for index in 0..20usize {
            write_blob(&src.join(format!("f{index:02}.bin")), file_size);
        }

        let mut plan = crate::sync::apply_commands(
            &sandbox.text("src"),
            &sandbox.text("dst"),
            false,
            crate::sync::Engine::Rsync,
            false,
        );
        assert_eq!(plan.len(), 1, "rsync-движок должен давать один шаг");
        // Без ограничения потока 1.28 МБ уходят быстрее, чем тест успевает
        // дотянуться до отмены, и проверка превратилась бы в прогон до конца.
        plan[0].args.splice(1..1, ["--bwlimit=64".to_string()]);

        let slot = Arc::new(SlotState::default());
        let worker = slot.clone();
        let handle = std::thread::spawn(move || run_fault_plan(&plan, &worker));
        std::thread::sleep(Duration::from_secs(6));
        let pid = slot
            .cancel()
            .expect("передача уже завершилась: увеличьте объём или --bwlimit");
        terminate(pid);
        let run = handle.join().expect("поток задачи не паниковал");

        assert!(run.cancelled, "отмена не увидена циклом: {:?}", run.errors);
        assert!(
            run.errors.is_empty(),
            "отменённый шаг не должен писать ошибку: {:?}",
            run.errors
        );
        assert_eq!(run.changes.published, 0);
        assert_eq!(run.changes.partial_breaks, 1);
        assert_eq!(run.changes.torn_breaks, 0);
        let note = run.note();
        assert!(note.contains("приёмник обновлён не целиком"), "{note}");
        assert!(note.contains("перечитайте список"), "{note}");
        assert!(
            !note.contains("недописанные файлы"),
            "rsync публикует объект через временный путь: {note}"
        );

        let landed = tree(&sandbox.join("dst"));
        let temp: Vec<String> = landed
            .iter()
            .map(|(name, _)| name.clone())
            .filter(|name| name.starts_with('.'))
            .collect();
        assert!(
            temp.is_empty(),
            "после обрыва в приёмнике остались временные половицы: {temp:?}"
        );
        assert!(
            landed.len() < 20,
            "передача дошла до конца, обрыва не было: {}",
            landed.len()
        );
        assert!(
            !landed.is_empty(),
            "за 6 секунд не легло ни одного файла — контур проверки сломан"
        );
        for (name, size) in &landed {
            assert_eq!(
                *size, file_size as u64,
                "по видимому пути лежит недописанный файл {name}"
            );
        }
    }

    /// Живая отмена сетевой копии — содержательная часть группы отмены `G7`,
    /// которую на Windows кликами собрать не удалось (#216).
    ///
    /// 6 МиБ через `rsync --bwlimit=256` идут ~24 с, отмена приходит на восьмой
    /// секунде. Проверяется контракт: после SIGTERM шага «Скопировать» на другой
    /// стороне нет ни итогового объекта, ни метки `.filer-stage-*` рядом с
    /// приёмником, а источник цел. Состояние читаем ssh-запросом, а не списком
    /// панели: убитый локальный `ssh` не гарантирует мёртвого удалённого `rsync`,
    /// и осадок от живущего наследника виден только на диске той стороны.
    #[test]
    #[cfg(unix)]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn cancelled_remote_copy_leaves_no_remote_staging() {
        let Some(target) = std::env::var("FILER_SYNC_REMOTE")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_SYNC_REMOTE в виде host:/path");
        };
        let crate::sync::Endpoint::Remote { host, path } = crate::sync::Endpoint::parse(&target)
        else {
            panic!("в FILER_SYNC_REMOTE нужен адрес вида host:/path");
        };
        let probe = Arc::new(SlotState::default());
        let remote = |script: &str| -> Vec<String> {
            let command = crate::remote::ssh_command("Проверка", &host, script);
            run_one(&command, &probe).map(|out| out.lines).unwrap_or_default()
        };
        assert_eq!(
            remote("echo ok"),
            vec!["ok".to_string()],
            "ssh к {host} не проходит"
        );

        let sandbox = FaultSandbox::new("remote-cancel");
        let name = "six-mib.bin";
        let source = sandbox.join(name);
        write_blob(&source, 6 * 1024 * 1024);
        // Приёмник пересоздаётся: осадок прежнего прогона сделал бы проверку
        // «меток staging нет» верной без всякого участия кода.
        let quoted_path = crate::sync::sh_quote(&path);
        remote(&format!("rm -rf {quoted_path} && mkdir -p {quoted_path}"));
        let parent = crate::platform::parent(&path);

        let task = crate::platform::Task::Copy {
            sources: vec![source.to_string_lossy().into_owned()],
            destination: target,
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        let mut commands = crate::sync::remote_copy_commands_with(&task, true)
            .expect("локальный источник и удалённый приёмник дают сетевой план");
        assert_eq!(commands.len(), 4, "сетевой план не из четырёх шагов");
        let throttled = commands
            .iter_mut()
            .find(|command| command.program == "rsync")
            .expect("в сетевом плане нет rsync-шага");
        throttled
            .args
            .splice(1..1, ["--bwlimit=256".to_string()]);

        let slot = Arc::new(SlotState::default());
        let worker = slot.clone();
        let plan = commands.clone();
        let handle = std::thread::spawn(move || run_fault_plan(&plan, &worker));
        std::thread::sleep(Duration::from_secs(8));
        let pid = slot.cancel().expect("передача завершилась раньше отмены");
        terminate(pid);
        let run = handle.join().expect("поток задачи не паниковал");
        assert!(run.cancelled, "отмена не увидена циклом: {:?}", run.errors);

        // Пауза перед сверкой: сколько нужно осиротевшему удалённому rsync, чтобы
        // дописать объект или оставить метку после нашего TERM.
        std::thread::sleep(Duration::from_secs(5));
        let final_path = crate::remote::join_remote(&path, name);
        let landed = remote(&format!(
            "test -e {} && echo есть || echo нет",
            crate::sync::sh_quote(&final_path)
        ));
        assert_eq!(
            landed.first().map(String::as_str),
            Some("нет"),
            "отменённая копия опубликовала итоговый объект: {landed:?}"
        );
        let stray = remote(&format!(
            "ls -a {} | grep '^\\.filer-stage-' || true",
            crate::sync::sh_quote(&parent)
        ));
        assert!(
            stray.is_empty(),
            "после отмены рядом с приёмником остались метки staging: {stray:?}"
        );
        let source_size = std::fs::metadata(&source)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        assert_eq!(source_size, 6 * 1024 * 1024, "копия изменила источник");
        remote(&format!("rm -rf {quoted_path}"));
    }

    /// 8-мегабайтный том и 20-мегабайтный источник: копия упирается в ENOSPC.
    /// Проверено 30.11.2026 на hdiutil 8 и macOS 27: `cp` падает с «No space
    /// left on device», а staged-перенос не оставляет в приёмнике ни записи, ни
    /// временного каталога — недописанный файл живёт внутри `.filer-stage-*`,
    /// который шаг очистки убирает даже после ошибки.
    #[test]
    #[cfg(target_os = "macos")]
    #[ignore = "нужен hdiutil: образ монтируется в песочницу /tmp/filer-x-check"]
    fn enospc_on_staged_copy_leaves_receiver_untouched() {
        let sandbox = FaultSandbox::new("enospc");
        let mountpoint = sandbox.join("mnt");
        std::fs::create_dir_all(&mountpoint).expect("точка монтирования создана");
        let image = sandbox.text("disk.dmg");
        let created = hdiutil(&[
            "create",
            "-size",
            "8m",
            "-fs",
            "HFS+",
            "-volname",
            "FILERFAULT",
            &image,
        ]);
        assert_eq!(created.0, 0, "hdiutil create: {}", created.1);
        let attached = hdiutil(&[
            "attach",
            "-nobrowse",
            "-mountpoint",
            &mountpoint.to_string_lossy(),
            &image,
        ]);
        assert_eq!(attached.0, 0, "hdiutil attach: {}", attached.1);
        let mounted = MountedDisk {
            mountpoint: mountpoint.clone(),
        };

        let src_dir = sandbox.join("src");
        std::fs::create_dir_all(&src_dir).expect("источник создан");
        let source = sandbox.text("src/big.bin");
        write_blob(&src_dir.join("big.bin"), 20 * 1024 * 1024);
        let before = tree(&mountpoint);

        let plan = crate::platform::posix_transfer_commands(
            &[source.clone()],
            &mountpoint.to_string_lossy(),
            false,
            true,
            "",
            &[],
        );
        let slot = Arc::new(SlotState::default());
        let run = run_fault_plan(&plan, &slot);

        assert!(
            !run.errors.is_empty(),
            "копия 20 МБ на 8-мегабайтный том обязана упасть"
        );
        assert!(
            run.text().contains("Закончилось свободное место"),
            "ENOSPC должен быть объяснён по-человечески: {:?}",
            run.errors
        );
        let note = run.note();
        assert!(
            note.contains("приёмник не изменён"),
            "staged-перенос не публикует половину: {note}"
        );
        assert_eq!(
            tree(&mountpoint),
            before,
            "после ENOSPC в приёмнике остался осадок"
        );
        assert!(
            std::path::Path::new(&source).exists(),
            "неудачная копия не трогает источник"
        );
        drop(mounted);
    }

    #[cfg(target_os = "macos")]
    struct MountedDisk {
        mountpoint: std::path::PathBuf,
    }

    /// Том размонтируется и при упавшей проверке: иначе следующий прогон находит
    /// занятую точку монтирования, а в системе остаётся висеть образ. Утверждений
    /// здесь нет намеренно — паника внутри Drop при уже идущем unwrap убила бы
    /// процесс вместо отчёта о тесте.
    #[cfg(target_os = "macos")]
    impl Drop for MountedDisk {
        fn drop(&mut self) {
            let _ = hdiutil(&["detach", "-force", &self.mountpoint.to_string_lossy()]);
        }
    }

    #[cfg(target_os = "macos")]
    fn hdiutil(args: &[&str]) -> (i32, String) {
        let output = std::process::Command::new("hdiutil")
            .args(args)
            .stdin(Stdio::null())
            .output()
            .expect("hdiutil не запускается");
        (
            output.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&output.stdout).into_owned()
                + &String::from_utf8_lossy(&output.stderr),
        )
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
        let slot = Arc::new(SlotState::default());
        let command = echo_command("FILER-ECHO");
        let start = Instant::now();
        let result = run_one(&command, &slot).expect("процесс должен завершиться успешно");
        assert!(result.lines.iter().any(|line| line.contains("FILER-ECHO")));
        assert!(start.elapsed() < EXIT_PIPE_GRACE);
        assert!(slot.lock().pid.is_none());
    }

    /// Отменённая передача уже создала временный каталог, и его удаление обязано
    /// дожить до конца очереди. Обычные шаги при этом запускаться не должны:
    /// иначе отмена превратилась бы в публикацию или удаление данных.
    #[test]
    fn cancelled_job_still_runs_cleanup_steps() {
        let root = crate::test_sandbox("jobs-cancel-cleanup");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let staged = root.join("filer-stage-leftover");
        let published = root.join("result.txt");
        std::fs::write(&staged, b"temp").unwrap();
        std::fs::write(&published, b"keep").unwrap();

        let slot = Arc::new(SlotState::default());
        let _ = slot.cancel();
        let commands = vec![remove_command(&published), remove_command(&staged).always()];
        let mut warnings = Vec::new();
        drain_cleanup(&commands, 0, &slot, &mut warnings);

        assert!(
            !staged.exists(),
            "временный путь обязан исчезнуть после отмены"
        );
        assert!(
            published.exists(),
            "обычный шаг нельзя запускать после отмены"
        );
        assert!(warnings.is_empty(), "{warnings:?}");

        // Шаг, помеченный очисткой, выполняется и из середины очереди.
        std::fs::write(&staged, b"temp").unwrap();
        std::fs::write(&published, b"keep").unwrap();
        drain_cleanup(&commands, 1, &slot, &mut warnings);
        assert!(!staged.exists());
        assert!(published.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Запрос «завершить текущий файл» (TC 2.8) на живом плане: начатый шаг
    /// доделывается, следующий не начинается, а очистка временного пути проходит —
    /// иначе остановка оставляла бы мусор в приёмнике.
    #[test]
    #[cfg(unix)]
    fn finish_request_stops_the_plan_after_the_first_step() {
        let root = crate::test_sandbox("jobs-finish-boundary");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let first = root.join("first.txt");
        let second = root.join("second.txt");
        let staged = root.join("filer-stage-leftover");
        std::fs::write(&staged, b"temp").unwrap();
        let first_text = first.to_string_lossy().into_owned();
        let second_text = second.to_string_lossy().into_owned();

        let slot = Arc::new(SlotState::default());
        slot.request_finish();
        let commands = vec![
            ExternalCommand::new("Первый файл", "sh", &["-c", "echo a > \"$1\"", "sh", &first_text]),
            ExternalCommand::new("Второй файл", "sh", &["-c", "echo b > \"$1\"", "sh", &second_text]),
            remove_command(&staged).always(),
        ];
        let run = run_fault_plan(&commands, &slot);

        assert!(run.cancelled, "остановка по запросу закрывает задачу");
        assert!(first.exists(), "текущий файл обязан быть дописан");
        assert!(!second.exists(), "следующий шаг начинаться не должен");
        assert!(
            !staged.exists(),
            "очистка временного пути проходит и при остановке"
        );
        assert!(
            run.warnings
                .iter()
                .any(|line| line.starts_with("Завершение по запросу")),
            "журнал не объясняет причину остановки: {:?}",
            run.warnings
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Разбор flags-правила: служебный шаг обязан быть именно тем, который не
    /// трогает видимый путь приёмника и не удаляет источник. Один лишний флаг —
    /// и настоящая потеря данных притворится уборкой и исчезнет из журнала.
    #[test]
    fn auxiliary_steps_are_the_ones_that_touch_no_visible_path() {
        let cleanup = ExternalCommand::new("Очистить временный каталог", "rm", &["-rf", "--", "s"])
            .always();
        assert!(is_auxiliary(&cleanup), "очистка staging — служебный шаг");

        let plain = ExternalCommand::new("Скопировать", "cp", &["a", "b"]);
        assert!(!is_auxiliary(&plain), "обычный шаг остаётся значимым");

        let publish = ExternalCommand::new("Атомарно разместить", "filer", &[]).writes_receiver();
        assert!(
            !is_auxiliary(&publish.always()),
            "шаг, пишущий приёмник, не бывает служебным"
        );

        let source_removal = ExternalCommand::new("Удалить источник", "rm", &["-rf", "--", "a"])
            .always()
            .removes_source();
        assert!(
            !is_auxiliary(&source_removal),
            "удаление источника не прячем в предупреждения"
        );
    }

    /// Маршрутизация ошибок шага — одна функция на прод и harness, и она же
    /// решает, портится ли очередь. Проверка идёт по всем трём исходам: отказ
    /// служебного шага, отказ значимого шага и успех после неудачи предыдущего.
    #[test]
    fn route_step_errors_decides_where_the_lines_and_the_queue_state_go() {
        let cleanup = ExternalCommand::new("Очистить временный каталог", "rm", &["-rf", "--", "s"])
            .always();
        let plain = ExternalCommand::new("Скопировать", "cp", &["a", "b"]);
        let mut journal = RunJournal::default();

        let next = route_step_errors(
            &cleanup,
            false,
            vec!["Directory not empty".to_string()],
            true,
            &mut journal,
        );
        assert!(next, "служебный шаг не снимает отметку об ошибке предыдущего");
        assert!(
            journal.errors.is_empty(),
            "служебный отказ не делает задачу упавшей"
        );
        assert_eq!(journal.warnings.len(), 1);
        assert!(
            journal.warnings[0].contains("шаг служебный"),
            "к предупреждению приписана причина: {:?}",
            journal.warnings[0]
        );

        let next = route_step_errors(
            &cleanup,
            false,
            vec!["Directory not empty".to_string()],
            false,
            &mut journal,
        );
        assert!(
            !next,
            "служебный отказ не помечает очередь испорченной: gated-шаги после него идут"
        );

        let next = route_step_errors(
            &plain,
            false,
            vec!["cp: No space left".to_string()],
            false,
            &mut journal,
        );
        assert!(next, "значимый отказ останавливает gated-шаги");
        assert_eq!(journal.errors, vec!["cp: No space left".to_string()]);

        let next = route_step_errors(&plain, true, Vec::new(), true, &mut journal);
        assert!(!next, "успешный шаг снимает отметку, и очередь едет дальше");
        assert_eq!(journal.errors.len(), 1, "успех не стирает прежний отказ");
    }

    /// Строки, которые видит панель в журнале задачи, формируются в одном месте для
    /// прода и harness'а, поэтому закреплены точным совпадением: `contains` пропускал
    /// бы и потерю метки команды, и потерю объяснения ОС, и пропуск ошибки в выводе.
    #[test]
    #[cfg(unix)]
    fn step_lines_carry_the_label_and_the_os_explanation() {
        let copy = ExternalCommand::new("Скопировать", "rsync", &["-a", "a", "b"]);
        let lines = vec![
            "Transfer starting: 4 files".to_string(),
            "rsync: mkstemp \"/tmp/нет-такого\" failed: Permission denied".to_string(),
            "rsync: write failed: No space left on device".to_string(),
        ];
        assert_eq!(
            step_error_lines(&copy, &lines),
            vec![
                "Скопировать: rsync: mkstemp \"/tmp/нет-такого\" failed: Permission denied"
                    .to_string(),
                "Скопировать: Закончилось свободное место или inodes; операция остановлена с частичным результатом.".to_string(),
            ],
            "в журнал уходят только значимые строки, подписанные меткой и объяснением ОС"
        );
        assert_eq!(
            labelled_error(&copy, "No such file or directory (os error 2)"),
            "Скопировать: No such file or directory (os error 2)",
            "отказ на старте процесса получает ту же форму, что и строка из вывода"
        );
        assert_eq!(
            skipped_step_note(&copy),
            "Скопировать: пропущено после ошибки предыдущего шага",
            "пропущенный шаг назван по метке команды, а не безымянной строкой"
        );
    }

    /// Неудача очистки временного пути — это залоченный или непустой каталог, а
    /// не потеря файлов пользователя. Такой шаг остаётся предупреждением с
    /// причиной, а терминальный статус задачи не меняется на «ошибка».
    #[test]
    #[cfg(unix)]
    fn failed_cleanup_stays_a_warning_and_keeps_the_job_done() {
        let sandbox = FaultSandbox::new("aux");
        let stage = sandbox.join("stage");
        std::fs::create_dir_all(&stage).expect("создан временный каталог");
        std::fs::write(stage.join("left.bin"), b"temp").expect("файл во временном каталоге");

        let slot = Arc::new(SlotState::default());
        let stage_path = sandbox.text("stage");
        let cleanup =
            ExternalCommand::new("Очистить временный путь", "rmdir", &["--", &stage_path]).always();
        let run = run_fault_plan(&[cleanup], &slot);

        assert!(
            run.errors.is_empty(),
            "служебный шаг не имеет права давать ошибки: {:?}",
            run.errors
        );
        let explains = run.warnings.iter().any(|line| {
            line.contains("шаг служебный") && line.contains("Очистить временный путь")
        });
        assert!(explains, "предупреждение с причиной обязательно: {:?}", run.warnings);
        assert!(stage.exists(), "невывернувшийся временный путь остаётся на диске");

        let mut journal = RunJournal::default();
        journal.extend_warnings(run.warnings);
        assert_eq!(
            journal.terminal_status(false),
            JobStatus::Done,
            "предупреждения не переводят задачу в отказ"
        );
    }

    /// Служебный шаг, который вышел нулём, но напечатал ошибку в вывод: так
    /// делают rsync и rclone, когда пропускают файл, не считая это отказом.
    /// Ветка «процесс завершился» в `execute` отдельная от «процесс не стартовал»,
    /// поэтому маршрут такой строки закрепляю отдельно — иначе ошибка уборки
    /// молча переводит задачу в отказ ровно в одном из двух случаев.
    #[test]
    #[cfg(unix)]
    fn auxiliary_error_line_from_a_clean_exit_stays_a_warning() {
        let slot = Arc::new(SlotState::default());
        let cleanup = ExternalCommand::new(
            "Служебная уборка",
            "sh",
            &[
                "-c",
                "printf '%s\\n' \"$1\"",
                "filer-aux",
                "rsync: change_dir \"/tmp/нет-такого\" failed: No such file or directory",
            ],
        )
        .always();
        let run = run_fault_plan(&[cleanup], &slot);

        assert!(
            run.errors.is_empty(),
            "нулевой код служебного шага не имеет права давать ошибки: {:?}",
            run.errors
        );
        let explains = run.warnings.iter().any(|line| {
            line.contains("шаг служебный")
                && line.contains("Служебная уборка")
                && line.contains("rsync: change_dir")
        });
        assert!(
            explains,
            "ошибка из вывода служебного шага обязана остаться предупреждением с причиной: {:?}",
            run.warnings
        );

        let mut journal = RunJournal::default();
        journal.record_step(true);
        journal.extend_warnings(run.warnings);
        assert_eq!(
            journal.terminal_status(false),
            JobStatus::Done,
            "строка ошибки в выводе уборки не переводит задачу в отказ"
        );
    }

    /// Зеркало предыдущего теста: та же строка ошибки в выводе при нулевом коде,
    /// но шаг обычный, а не служебный. Без него мутация `if !step_ok` (служебный
    /// флаг перестает участвовать) зелёна, и настоящая потеря файлов на ровном
    /// месте превращается в предупреждение, а очередь продолжает работу.
    #[test]
    #[cfg(unix)]
    fn meaningful_error_line_from_a_clean_exit_fails_the_step_and_stops_the_queue() {
        let slot = Arc::new(SlotState::default());
        let copy = ExternalCommand::new(
            "Скопировать",
            "sh",
            &[
                "-c",
                "printf '%s\\n' \"$1\"",
                "filer-copy",
                "rsync: mkstemp \"/tmp/нет-такого\" failed: Permission denied",
            ],
        );
        // Без `after_success` шаг выполнился бы и после ошибки — правило
        // `command_allowed`, поэтому пропуск проверяется именно на таком шаге.
        let after = echo_command("ПОСЛЕ-ОШИБКИ-НЕ-ДОЛЖНО-ЗАПУСТИТЬСЯ").after_success();
        let run = run_fault_plan(&[copy, after], &slot);

        assert_eq!(
            run.errors.len(),
            1,
            "строка ошибки значимого шага обязана остаться ошибкой: {:?}",
            run.errors
        );
        assert!(run.errors[0].contains("rsync: mkstemp"), "{:?}", run.errors);
        assert!(
            run.warnings
                .iter()
                .any(|line| line.contains("пропущено после ошибки")),
            "ошибка из вывода взводит previous_failed: {:?}",
            run.warnings
        );

        let mut journal = RunJournal::default();
        journal.record_step(false);
        journal.extend_errors(run.errors);
        assert_eq!(
            journal.terminal_status(false),
            JobStatus::Failed,
            "пропущенный объект не делает задачу выполненной"
        );
    }

    /// Отказ на старте процесса (бинарника нет) — вторая ветка `execute`, отдельная
    /// от «шаг вышел, но в выводе ошибка». Мутация `previous_failed = true` ->
    /// `false` в этой ветке проходила зелёной: следующий за отказом gated-шаг
    /// начинался поверх сломанной передачи и трогал приёмник, который уже считается
    /// неполным.
    #[test]
    #[cfg(unix)]
    fn unstartable_step_skips_the_next_step_of_the_plan() {
        let slot = Arc::new(SlotState::default());
        let missing =
            ExternalCommand::new("Отсутствующая утилита", "filer-нет-такого-бинарника", &[]);
        let after = echo_command("ПОСЛЕ-ОТСУТСТВУЮЩЕЙ-УТИЛИТЫ-НЕ-ДОЛЖНО-ЗАПУСТИТЬСЯ")
            .after_success();
        let run = run_fault_plan(&[missing, after], &slot);

        assert_eq!(
            run.errors.len(),
            1,
            "шаг, который не стартовал, обязан дать ровно одну ошибку: {:?}",
            run.errors
        );
        assert!(
            run.errors[0].contains("не удалось запустить"),
            "в журнале обязана быть причина отказа старта: {:?}",
            run.errors
        );
        assert!(
            run.warnings.iter().any(|line| {
                line.contains("эхо") && line.contains("пропущено после ошибки")
            }),
            "отказ на старте взводит previous_failed: {:?}",
            run.warnings
        );

        let mut journal = RunJournal::default();
        journal.record_step(false);
        journal.extend_errors(run.errors);
        assert_eq!(
            journal.terminal_status(false),
            JobStatus::Failed,
            "незапущенный шаг не делает задачу выполненной"
        );
    }

    #[test]
    fn cancelled_task_does_not_start_another_command() {
        let slot = Arc::new(SlotState::default());
        slot.lock().cancelled = true;
        let command = echo_command("MUST-NOT-RUN");

        let error = run_one(&command, &slot).expect_err("отменённая задача не должна запускаться");

        assert!(error.contains("отменена"));
        assert!(slot.lock().pid.is_none());
    }

    #[test]
    fn transfer_stats_come_from_native_summaries() {
        let robocopy = [
            "Dirs : 1 1 0 0 0 0",
            "Files : 1 1 0 0 0 0",
            "Bytes : 0 0 0 0 0 0",
        ]
        .map(str::to_string);
        let stats = parse_transfer_stats(&robocopy).unwrap();
        assert_eq!(stats.done, 0);
        assert_eq!(stats.total, Some(0));

        let robocopy = [
            "Dirs : 1 1 0 0 0 0",
            "Files : 1 1 0 0 0 0",
            "Bytes : 1536 1024 512 0 0 0",
        ]
        .map(str::to_string);
        let stats = parse_transfer_stats(&robocopy).unwrap();
        assert_eq!(stats.done, 1024);
        assert_eq!(stats.total, Some(1536));

        let rsync = [
            "Total file size: 1.50K bytes",
            "Total transferred file size: 1.00K bytes",
        ]
        .map(str::to_string);
        let stats = parse_transfer_stats(&rsync).unwrap();
        assert_eq!(stats.done, 1024);
        assert_eq!(stats.total, Some(1536));
        assert!(parse_transfer_stats(&["progress".to_string()]).is_none());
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

    #[test]
    fn accumulator_keeps_later_lines_after_undecodable_bytes() {
        let mut accumulator = OutputAccumulator::default();
        accumulator.absorb_bytes(b"ERROR: \xff \xd0\xbf\xd1\x83\xd1\x82\xd1\x8c\r\n");
        accumulator.absorb_bytes("обычная строка\n".as_bytes());
        let lines = accumulator.into_lines();

        assert_eq!(lines.len(), 2);
        assert!(lines[0].starts_with("ERROR: "));
        assert_eq!(lines[1], "обычная строка");
        assert!(!lines.iter().any(|line| line.contains('\r')));
    }

    #[test]
    fn accumulator_returns_the_first_error_from_the_dropped_head() {
        let mut accumulator = OutputAccumulator::default();
        accumulator.absorb_line("ERROR: диск недоступен");
        for index in 0..(MAX_OUTPUT_LINES + 3) {
            accumulator.absorb_line(&format!("строка {index}"));
        }
        let lines = accumulator.into_lines();

        assert_eq!(lines.len(), MAX_OUTPUT_LINES + 2);
        assert_eq!(lines[0], "пропущено строк вывода: 4");
        assert_eq!(lines[1], "ERROR: диск недоступен");
        assert_eq!(
            lines.last().unwrap(),
            &format!("строка {}", MAX_OUTPUT_LINES + 2)
        );
    }

    /// Из отброшенного начала возвращается ПЕРВАЯ ошибка: она объясняет, почему
    /// лог оборвался, а последняя описывает уже следствие. Предыдущий тест подавал
    /// ровно одну ошибку, поэтому побег «последняя побеждает» в `absorb_line`
    /// (сброс `first_error` на каждой новой) проходил зелёным.
    #[test]
    fn accumulator_returns_the_first_error_of_several_dropped() {
        let mut accumulator = OutputAccumulator::default();
        accumulator.absorb_line("ERROR: диск недоступен");
        accumulator.absorb_line("ERROR: передача прервана позже");
        for index in 0..(MAX_OUTPUT_LINES + 3) {
            accumulator.absorb_line(&format!("строка {index}"));
        }
        let lines = accumulator.into_lines();

        assert!(lines
            .iter()
            .any(|line| line.starts_with("пропущено строк вывода:")));
        assert!(
            lines.iter().any(|line| line == "ERROR: диск недоступен"),
            "из отброшенного начала обязана вернуться первая ошибка: {:?}",
            &lines[..3]
        );
        assert!(
            !lines
                .iter()
                .any(|line| line == "ERROR: передача прервана позже"),
            "вторая ошибка того же начала не имеет права вытеснить первую: {:?}",
            &lines[..3]
        );
    }

    #[test]
    fn accumulator_skips_blanks_and_keeps_an_unterminated_tail() {
        let mut accumulator = OutputAccumulator::default();
        accumulator.absorb_bytes("готово\n\n\r\n".as_bytes());
        accumulator.absorb_bytes("хвост без перевода строки".as_bytes());

        assert_eq!(
            accumulator.into_lines(),
            vec!["готово".to_string(), "хвост без перевода строки".to_string()]
        );
    }

    /// Строки сняты живым прогоном 05.12.2026 (GNU rsync 3.2.8 и openrsync из
    /// macOS, выводы в файл): промежуточные обновления идут по `\r` в stdout, и
    /// именно их должен съесть живой счётчик, не выбросив из журнала остальное.
    #[test]
    fn live_progress_reaches_the_slot_and_stays_out_of_the_log() {
        let slot = Arc::new(SlotState::default());
        let emits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = Arc::clone(&emits);
        let mut feed = LiveFeed::new(
            tracker_for("rsync").expect("rsync печатает прогресс"),
            Arc::clone(&slot),
            Arc::new(move || {
                counter.fetch_add(1, Ordering::Relaxed);
            }),
        );
        let stream = "big.bin\r        1081344   5%    1.02MB/s   00:00:18\r        3112960  15%  990.05KB/s   00:00:17\nsent 3,112,960 bytes  received 20 bytes  1.00MB/s\n";

        let lines = collect_lines(
            stream.as_bytes(),
            Arc::new(AtomicU64::new(0)),
            Instant::now(),
            Some(&mut feed),
        );

        assert_eq!(
            emits.load(Ordering::Relaxed),
            1,
            "чаще `PROGRESS_EMIT` рассылка не повторяется"
        );
        assert_eq!(slot.stats(), (Some(3_112_960), None));
        assert_eq!(
            lines,
            vec![
                "big.bin".to_string(),
                "sent 3,112,960 bytes  received 20 bytes  1.00MB/s".to_string()
            ]
        );
    }

    #[test]
    fn step_summary_replaces_live_bytes_without_double_counting() {
        let slot = Arc::new(SlotState::default());
        slot.set_live(900);
        assert_eq!(slot.stats(), (Some(900), None));

        slot.add_stats(TransferStats {
            done: 1000,
            total: Some(1000),
        });
        assert_eq!(slot.stats(), (Some(1000), Some(1000)));
    }

    #[test]
    fn begin_step_clears_live_bytes_of_the_previous_step() {
        let slot = Arc::new(SlotState::default());
        slot.add_stats(TransferStats {
            done: 400,
            total: Some(400),
        });
        slot.set_live(100);
        assert_eq!(
            slot.stats(),
            (Some(500), None),
            "без знаменателя текущего шага полоса остаётся неопределённой"
        );

        slot.begin_step();
        assert_eq!(slot.stats(), (Some(400), Some(400)));
    }

    #[test]
    fn split_tokens_separates_carriage_returns_and_drops_empty_pieces() {
        let bytes = b"\r  45%  NewFile\r\n100%";
        assert_eq!(
            split_tokens(bytes),
            vec![b"  45%  NewFile".as_slice(), b"100%".as_slice()]
        );
    }

    /// Байты живого счёта относятся к шагу: на его границе планировщик обнуляет
    /// счётчик, иначе остаток большой копии переехал бы в следующий шаг и удвоил
    /// прогресс задачи. Скрипт называется `rsync`, потому что разборщик выбирается
    /// по имени программы шага, а не по флагу запуска.
    #[test]
    #[cfg(unix)]
    fn live_bytes_stop_at_the_step_boundary() {
        let dir = crate::test_sandbox("live-step");
        std::fs::create_dir_all(&dir).expect("песочница шага прогресса");
        let script = dir.join("rsync");
        std::fs::write(
            &script,
            "#!/bin/sh\nprintf '     1000000  50%%   1.00MB/s   00:00:01\\n'\n",
        )
        .expect("скрипт печатает строку прогресса");
        std::fs::set_permissions(&script, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .expect("скрипт исполняемый");

        let slot = Arc::new(SlotState::default());
        let progress_step = ExternalCommand::new("прогресс", &script.to_string_lossy(), &[]);
        let noop: ProgressCallback = Arc::new(|| {});
        run_one_inner(&progress_step, &slot, None, Some(noop), true)
            .expect("шаг с прогрессом завершился");
        assert_eq!(slot.stats(), (Some(1_000_000), None));

        let quiet_step = ExternalCommand::new("тишина", "true", &[]);
        run_one_inner(&quiet_step, &slot, None, None, true)
            .expect("шаг без прогресса завершился");
        assert_eq!(
            slot.stats(),
            (None, None),
            "байты прежнего шага не перешли в новый"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failure_detail_prefers_a_line_from_output_over_the_exit_hint() {
        let empty: [String; 0] = [];
        let detail = failure_detail("rsync", Some(23), Some("rsync: error: read failure"), &empty);
        assert!(detail.starts_with("rsync: error: read failure (код возврата 23: "));
        assert_eq!(
            failure_detail("sh", Some(2), Some("rm: permission denied"), &empty),
            "rm: permission denied"
        );
        assert_eq!(failure_detail("sh", Some(2), None, &empty), "код возврата 2");
        assert!(
            failure_detail("rsync", Some(23), None, &empty).starts_with("код возврата 23: rsync:")
        );
        assert_eq!(failure_detail("sh", None, None, &empty), "процесс завершён сигналом");
    }

    /// Транспорт SSH: названная причина из вывода важнее общего текста про код 255,
    /// а локальной команде разбор не навязывается.
    #[test]
    fn failure_detail_names_the_ssh_refusal_from_the_output() {
        let refusal = vec![
            "debug1: Compatibility string received from remote".to_string(),
            "No ED25519 host key is known for macmini and you have requested strict checking."
                .to_string(),
            "Host key verification failed.".to_string(),
        ];
        let detail = failure_detail("ssh", Some(255), Some("Host key verification failed."), &refusal);
        assert!(
            detail.contains("ключа хоста нет в списке доверенных"),
            "{detail}"
        );
        assert!(detail.contains("код возврата 255"), "{detail}");
        assert!(
            !detail.contains("сессия SSH оборвалась"),
            "общий текст про 255 закрыл названную причину: {detail}"
        );

        // Та же строка вывода у `rm` — это права на файл, а не отказ входа.
        let file = vec!["rm: /tmp/a: Permission denied".to_string()];
        let detail = failure_detail("rm", Some(1), Some("rm: /tmp/a: Permission denied"), &file);
        assert_eq!(detail, "rm: /tmp/a: Permission denied");

        // `rsync` входит в транспорт: его `-e ssh` печатает строки вложенного ssh
        // в общий вывод (замер openrsync, 08.12.2026), и отказ по ключу виден там.
        let through_rsync = vec![
            "ssh: connect to host 127.0.0.1 port 2222: Connection refused".to_string(),
            "rsync(45299): error: unexpected end of file".to_string(),
        ];
        let detail = failure_detail(
            "rsync",
            Some(255),
            Some("rsync(45299): error: unexpected end of file"),
            &through_rsync,
        );
        assert!(detail.contains("порт закрыт"), "{detail}");

        // Права на файл у rsync — не отказ входа: скобка в правиле обязательна,
        // иначе сообщение про ключи подставляется на пустом месте.
        let mkstemp = vec!["rsync: mkstemp \"/tmp/x\" failed: Permission denied".to_string()];
        let detail = failure_detail("rsync", Some(23), Some("rsync: mkstemp \"/tmp/x\" failed: Permission denied"), &mkstemp);
        assert!(!detail.contains("не принял ключи"), "придумана отказная причина: {detail}");
        assert!(detail.contains("код возврата 23"), "{detail}");

        // Список транспорта читается по имени программы, а не по пути: на
        // Windows это `C:\\Windows\\System32\\OpenSSH\\ssh.exe`.
        assert!(is_ssh_transport("C:\\Windows\\System32\\OpenSSH\\ssh.exe"));
        assert!(is_ssh_transport("/usr/bin/scp"));
        // `sftp` приложение не запускает само, но список обязан совпадать с
        // разбором кодов в `explain_exit_code`: пользовательская команда из
        // настроек может быть и пакетным `sftp -b`.
        assert!(is_ssh_transport("sftp"));
        assert!(!is_ssh_transport("tar"));
        assert!(!is_ssh_transport("robocopy"));
        assert!(!is_ssh_transport("rm"));
        assert!(!is_ssh_transport("sh"));
    }

    #[test]
    fn step_summary_pairs_robocopy_bytes_with_a_skipped_warning() {
        let lines = [
            "Каталоги : 1 1 0 0 0 0",
            "Файлы : 1 0 1 0 0 0",
            "Байты : 1536 1024 512 0 0 0",
        ]
        .map(str::to_string);

        let summary = summarize_step("Скопировать", true, &lines);
        assert_eq!(
            summary.stats.map(|stats| (stats.done, stats.total)),
            Some((1024, Some(1536)))
        );
        assert_eq!(summary.warnings.len(), 1);
        assert!(summary.warnings[0].contains("Скопировать: Robocopy пропустил файлов: 1"));
        assert!(summary.error.is_none());
    }

    #[test]
    fn step_summary_leaves_progress_unknown_and_keeps_the_error_line() {
        let lines = vec![
            "rsync: error: read failure".to_string(),
            "unstructured progress".to_string(),
        ];

        let summary = summarize_step("Синхронизировать", true, &lines);
        assert!(summary.stats.is_none());
        assert!(summary.warnings.is_empty());
        assert_eq!(summary.error.as_deref(), Some("rsync: error: read failure"));
    }

    /// Два правила `summarize_step`, которые существующие тесты не трогали:
    /// пропуск считается пропуском только для команд с `report_skipped` (для
    /// остальных это штатное поведение, и предупреждение было бы шумом) и ошибка
    /// берётся первая из вывода, а не последняя. Без этого шагов с двумя ошибками
    /// в коде никто не проверял, и побеги `if report_skipped` -> `if true` и
    /// `find` -> `rev().find` проходили зелёными.
    #[test]
    fn step_summary_honours_the_skip_flag_and_keeps_the_first_error() {
        let lines = vec![
            "ERROR: первая ошибка передачи".to_string(),
            "Каталоги : 1 1 0 0 0 0".to_string(),
            "Файлы : 1 0 1 0 0 0".to_string(),
            "Байты : 1536 1024 512 0 0 0".to_string(),
            "ERROR: вторая ошибка в хвосте".to_string(),
        ];

        let quiet = summarize_step("Скопировать", false, &lines);
        assert!(
            quiet.warnings.is_empty(),
            "без report_skipped пропуск не превращается в предупреждение: {:?}",
            quiet.warnings
        );
        assert_eq!(
            quiet.error.as_deref(),
            Some("ERROR: первая ошибка передачи"),
            "в сводке остаётся первая ошибка вывода: {:?}",
            quiet.error
        );

        let loud = summarize_step("Скопировать", true, &lines);
        assert!(
            loud.warnings
                .iter()
                .any(|line| line.contains("Robocopy пропустил файлов: 1")),
            "с report_skipped пропуск обязан появиться: {:?}",
            loud.warnings
        );
        assert_eq!(
            loud.error.as_deref(),
            Some("ERROR: первая ошибка передачи"),
            "флаг пропуска не меняет выбор ошибки: {:?}",
            loud.error
        );
    }
}
