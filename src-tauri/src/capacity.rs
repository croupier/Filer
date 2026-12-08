//! Оценка места и inodes до передачи: только нативные API ОС и потоковый обход.

use crate::platform::quiet_command;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tauri::async_runtime::spawn_blocking;
use tauri::{AppHandle, Emitter};

const MAX_ESTIMATE_ENTRIES: u64 = 100_000;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferCapacity {
    pub required_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
    pub free_inodes: Option<u64>,
    pub estimated_entries: Option<u64>,
    pub warnings: Vec<String>,
    pub blocked_reason: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct Capacity {
    pub available_bytes: u64,
    pub free_inodes: Option<u64>,
}

#[derive(Debug, Clone, Copy)]
pub struct SizeEstimate {
    pub bytes: u64,
    pub entries: u64,
}

#[tauri::command]
pub async fn local_transfer_capacity(
    sources: Vec<String>,
    destination: String,
    move_files: bool,
) -> Result<TransferCapacity, String> {
    spawn_blocking(move || local_capacity(&sources, &destination, move_files))
        .await
        .map_err(|error| format!("Проверка места прервана: {error}"))?
}

pub fn local_capacity(
    sources: &[String],
    destination: &str,
    move_files: bool,
) -> Result<TransferCapacity, String> {
    let destination_volume = filesystem_id(Path::new(destination));
    let mut required_bytes = Some(0u64);
    let mut estimated_entries = Some(0u64);
    // Перемещение публикуется через временную копию рядом с приёмником, а
    // источник освобождает место только после публикации. Если источник лежит
    // на том же разделе, пик занятости вдвое выше, чем у копирования.
    let mut staged_bytes = 0u64;
    let mut staged_entries = 0u64;
    for source in sources {
        let path = Path::new(source);
        match estimate_path(path)? {
            Some(estimate) => {
                if let Some(total) = required_bytes.as_mut() {
                    *total = total.saturating_add(estimate.bytes);
                }
                if let Some(total) = estimated_entries.as_mut() {
                    *total = total.saturating_add(estimate.entries);
                }
                if move_files && shares_volume(path, &destination_volume) {
                    staged_bytes = staged_bytes.saturating_add(estimate.bytes);
                    staged_entries = staged_entries.saturating_add(estimate.entries);
                }
            }
            None => {
                required_bytes = None;
                estimated_entries = None;
            }
        }
    }
    let staging_counted = move_files && (staged_bytes > 0 || staged_entries > 0);
    if staging_counted {
        if let Some(total) = required_bytes.as_mut() {
            *total = total.saturating_add(staged_bytes);
        }
        if let Some(total) = estimated_entries.as_mut() {
            *total = total.saturating_add(staged_entries);
        }
    }
    let capacity = capacity_for_path(destination);
    let mut result = evaluate_capacity(required_bytes, estimated_entries, capacity, !cfg!(windows));
    if staging_counted {
        result.warnings.push(
            "Учтена временная копия: перемещение внутри одного раздела занимает место до удаления источника."
                .into(),
        );
    }
    Ok(result)
}

/// Идентификатор хранилища пути в виде строки: `st_dev` на POSIX, начало
/// канонического пути на Windows. `None`, когда определить не удалось.
#[cfg(unix)]
fn filesystem_id(path: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path)
        .ok()
        .map(|metadata| metadata.dev().to_string())
}

#[cfg(windows)]
fn filesystem_id(path: &Path) -> Option<String> {
    // Разрешается только реально существующий путь. Для несуществующего
    // приёмника возвращается `None`, и `shares_volume` считает том общим:
    // прежний фолбэк на исходную строку давал `D:\…` против `\\?\D:\…` у
    // источника, проверка переставала быть консервативной и занижала нужное
    // место для перемещения с публикацией через staging.
    let canonical = fs::canonicalize(path).ok()?;
    let text = canonical.to_string_lossy().into_owned();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        // Общий ресурс: том = `\\сервер\шара`, а не `UNC`.
        let mut parts = rest.splitn(3, '\\');
        let server = parts.next()?;
        let share = parts.next()?;
        return Some(format!(r"\\{server}\{share}"));
    }
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    Some(
        text.chars()
            .take_while(|ch| *ch != '\\' && *ch != '/')
            .collect(),
    )
}

#[cfg(not(any(unix, windows)))]
fn filesystem_id(_path: &Path) -> Option<String> {
    None
}

/// Лежит ли источник на разделе приёмника. Неизвестный том считаем общим:
/// занижать требование к свободному месту опаснее, чем перестраховаться.
fn shares_volume(path: &Path, destination_volume: &Option<String>) -> bool {
    match (filesystem_id(path), destination_volume.as_ref()) {
        (Some(source), Some(destination)) => source == *destination,
        _ => true,
    }
}

pub fn evaluate_capacity(
    required_bytes: Option<u64>,
    estimated_entries: Option<u64>,
    capacity: Result<Capacity, String>,
    inodes_applicable: bool,
) -> TransferCapacity {
    let mut result = TransferCapacity {
        required_bytes,
        estimated_entries,
        ..TransferCapacity::default()
    };
    if required_bytes.is_none() {
        result
            .warnings
            .push("Не удалось оценить объём передачи; проверка свободного места пропущена.".into());
    }
    if inodes_applicable && estimated_entries.is_none() {
        result
            .warnings
            .push("Не удалось оценить число новых объектов; проверка inodes пропущена.".into());
    }
    match capacity {
        Ok(capacity) => {
            result.available_bytes = Some(capacity.available_bytes);
            result.free_inodes = capacity.free_inodes;
            if inodes_applicable && capacity.free_inodes.is_none() {
                result
                    .warnings
                    .push("Не удалось определить свободные inodes; проверка пропущена.".into());
            }
            let mut reasons = Vec::new();
            if let (Some(required), Some(available)) =
                (required_bytes, Some(capacity.available_bytes))
            {
                if required > available {
                    reasons.push(format!("нужно {required} байт, свободно {available}"));
                }
            }
            if let (Some(required), Some(free)) = (estimated_entries, capacity.free_inodes) {
                if required > free {
                    reasons.push(format!("нужно {required} inodes, свободно {free}"));
                }
            }
            if !reasons.is_empty() {
                result.blocked_reason =
                    Some(format!("Недостаточно ресурсов: {}", reasons.join("; ")));
            }
        }
        Err(error) => result.warnings.push(error),
    }
    result
}

pub fn estimate_path(path: &Path) -> Result<Option<SizeEstimate>, String> {
    let metadata =
        fs::symlink_metadata(path).map_err(|error| format!("{}: {error}", path.display()))?;
    if !metadata.is_dir() {
        return Ok(Some(SizeEstimate {
            bytes: metadata.len(),
            entries: 1,
        }));
    }

    let mut bytes = 0u64;
    let mut entries = 1u64;
    let mut pending = vec![PathBuf::from(path)];
    while let Some(directory) = pending.pop() {
        let read_dir = match fs::read_dir(&directory) {
            Ok(read_dir) => read_dir,
            Err(_) => return Ok(None),
        };
        for entry in read_dir {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => return Ok(None),
            };
            entries = entries.saturating_add(1);
            if entries > MAX_ESTIMATE_ENTRIES {
                return Ok(None);
            }
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(_) => return Ok(None),
            };
            if metadata.is_dir() {
                pending.push(entry.path());
            } else {
                bytes = bytes.saturating_add(metadata.len());
            }
        }
    }
    Ok(Some(SizeEstimate { bytes, entries }))
}

/// Занятость каталога под курсором дока быстрого просмотра (TC 3.2, #331 (а)).
///
/// Отличие от `estimate_path` намеренное: предпроверка передачи обязана назвать
/// точное требование к месту, поэтому она сдаётся на первом нечитаемом
/// подкаталоге и на потолке объектов. Доку нужны числа сейчас, а не отказ через
/// минуту, поэтому обход терпит ошибки чтения, упирается в бюджет времени и
/// ставит `incomplete`, когда обошёл не всё: показанное число становится
/// нижним, и фронт обязан назвать это словом.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Footprint {
    /// Запрошенный путь: ответ обязан называть его, иначе фронт не отличит
    /// замер, вернувшийся под уже другую строку дока.
    pub path: String,
    /// Сумма размеров файлов; сами каталоги в неё не входят.
    pub bytes: u64,
    pub files: u64,
    /// Подкаталоги, в которые зашли.
    pub dirs: u64,
    /// Записей каталога прочитано — без самой запрошенной директории.
    pub scanned: u64,
    /// Обход не дошёл до конца: отказ чтения, потолок объектов или бюджет.
    /// Число ниже истинного.
    pub incomplete: bool,
    /// Обход снят по `requestId`: часть чисел относится к оборванному дереву.
    pub cancelled: bool,
    /// Причина, по которой не читается сам запрошенный каталог. Ошибки
    /// вложенных каталогов сюда не попадают: они оставляют `incomplete`.
    pub error: Option<String>,
}

const MAX_FOOTPRINT_ENTRIES: u64 = 100_000;
const FOOTPRINT_BUDGET: Duration = Duration::from_millis(2_000);
/// Проверка флага и бюджета не должна стоить дороже самого обхода: атомарное
/// чтение на каждой записи каталога заметнее на медленных томах, чем раз
/// столько записей.
const FOOTPRINT_POLL_STEP: u64 = 512;

fn footprints() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    REGISTRY.get_or_init(Default::default)
}

fn footprints_lock() -> MutexGuard<'static, HashMap<String, Arc<AtomicBool>>> {
    footprints()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Запись реестра на время одного обхода — тот же контракт, что у поиска и
/// командной строки: регистрация появляется до ухода в фоновый поток, поэтому
/// снятие находит флаг, даже если диск ещё не начали читать. Повторный id
/// перезаписывает запись, а прежний поток при своём выходе не выписывает чужую
/// регистрацию — см. `Drop`.
pub(crate) struct FootprintGuard {
    key: String,
    pub(crate) cancelled: Arc<AtomicBool>,
}

impl FootprintGuard {
    pub(crate) fn start(key: &str) -> Self {
        let cancelled = Arc::new(AtomicBool::new(false));
        footprints_lock().insert(key.to_string(), Arc::clone(&cancelled));
        Self {
            key: key.to_string(),
            cancelled,
        }
    }
}

impl Drop for FootprintGuard {
    fn drop(&mut self) {
        let mut registry = footprints_lock();
        let ours = registry
            .get(&self.key)
            .is_some_and(|flag| Arc::ptr_eq(flag, &self.cancelled));
        if ours {
            registry.remove(&self.key);
        }
    }
}

/// Сумма размеров и числа объектов. Символическую ссылку считаем отдельным
/// объектом и не разворачиваем: дерево со ссылкой на предка иначе не сходится.
/// Отказа здесь нет как класса — вместо него числа и флаг `incomplete`, поэтому
/// вызывающая сторона не может показать пустой док, не назвав причину.
pub fn measure_footprint(
    path: &Path,
    cancel: Option<&AtomicBool>,
    max_entries: u64,
    budget: Duration,
) -> Footprint {
    let stopped = |flag: Option<&AtomicBool>| flag.is_some_and(|flag| flag.load(Ordering::SeqCst));
    let started = Instant::now();
    let mut result = Footprint {
        path: path.to_string_lossy().into_owned(),
        ..Default::default()
    };
    let root_metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) => {
            result.error = Some(format!("{}: {error}", path.display()));
            result.incomplete = true;
            return result;
        }
    };
    if !root_metadata.is_dir() {
        result.bytes = root_metadata.len();
        result.files = 1;
        result.scanned = 1;
        return result;
    }

    let mut pending = vec![PathBuf::from(path)];
    while let Some(directory) = pending.pop() {
        if stopped(cancel) || started.elapsed() >= budget {
            result.cancelled = stopped(cancel);
            result.incomplete = true;
            return result;
        }
        let read_dir = match fs::read_dir(&directory) {
            Ok(read_dir) => read_dir,
            Err(_) => {
                result.incomplete = true;
                continue;
            }
        };
        for entry in read_dir {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => {
                    result.incomplete = true;
                    continue;
                }
            };
            result.scanned += 1;
            if result.scanned > max_entries {
                result.incomplete = true;
                return result;
            }
            let polled = result.scanned % FOOTPRINT_POLL_STEP == 0;
            if polled && (stopped(cancel) || started.elapsed() >= budget) {
                result.cancelled = stopped(cancel);
                result.incomplete = true;
                return result;
            }
            let entry_path = entry.path();
            match entry_path.symlink_metadata() {
                Ok(metadata) if metadata.is_dir() => {
                    result.dirs += 1;
                    pending.push(entry_path);
                }
                Ok(metadata) => {
                    result.files += 1;
                    result.bytes = result.bytes.saturating_add(metadata.len());
                }
                Err(_) => result.incomplete = true,
            }
        }
    }
    result
}

/// Отмена обхода по id запроса. `true` — запись реестра найдена и флаг поднят.
/// Запись не выписывается отсюда: её снимает выход потока, иначе снятие
/// освободило бы id для нового обхода, а прежний поток затёр бы его флаг на
/// выходе.
pub(crate) fn cancel_footprint(key: &str) -> bool {
    let Some(flag) = footprints_lock().get(key).cloned() else {
        return false;
    };
    flag.store(true, Ordering::SeqCst);
    true
}

/// Занятость каталога для дока быстрого просмотра. `requestId` — ключ снятия,
/// пустой id означает обход без канала отмены (замер из теста или другой части
/// программы): поток обязан дождаться того же обхода, который сам запустил.
#[tauri::command]
pub async fn directory_footprint(path: String, request_id: String) -> Result<Footprint, String> {
    let guard = (!request_id.trim().is_empty()).then(|| FootprintGuard::start(&request_id));
    let cancel = guard.as_ref().map(|guard| Arc::clone(&guard.cancelled));
    spawn_blocking(move || {
        measure_footprint(
            Path::new(&path),
            cancel.as_deref(),
            MAX_FOOTPRINT_ENTRIES,
            FOOTPRINT_BUDGET,
        )
    })
    .await
    .map_err(|error| format!("Замер каталога прерван: {error}"))
}

/// Снятие обхода по id: док зовёт его при шаге курсора, иначе прошлый замер
/// большого дерева продолжает читать диск уже скрытого каталога. `false` —
/// обход с таким id уже завершился, и это не ошибка отмены.
#[tauri::command]
pub fn cancel_directory_footprint(request_id: String) -> bool {
    cancel_footprint(&request_id)
}

/// Живая строка запроса «Подсчитать занимаемое место» (TC 1.11).
///
/// Событие, а не один ответ: донор считает выделение целиком и показывает результат
/// в конце, но на дереве из сотен тысяч объектов молчание неотличимо от зависания,
/// поэтому путь отдаётся сразу, как только его обошли.
pub const SPACE_EVENT: &str = "space://progress";

/// Потолок объектов и бюджет явного запроса. Отличаются от доковых нарочно: док
/// обязан ответить, пока пользователь читает предыдущую строку, а здесь он ждёт
/// осознанно, и нижняя граница на большом дереве была бы обещанием, которое не
/// выполняется никогда.
const SPACE_MAX_ENTRIES: u64 = 2_000_000;
const SPACE_BUDGET: Duration = Duration::from_secs(600);

/// Одна строка живого ответа: завершившийся путь с его числами. Строка одна, а не
/// накопленный список: фронт склеивает строки по `path`, и повторная разсылка всего
/// уже посчитанного платила бы копированием на каждый путь.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceEvent {
    pub request_id: String,
    pub row: Footprint,
    /// Номер пути в списке запроса, начиная с нуля.
    pub index: usize,
    /// Сколько путей осталось после этого. Поле нужно снятию: фронт обязан назвать
    /// незамеренные объекты, а не показать молчаливый ноль.
    pub remaining: usize,
}

/// Итог запроса: строки по путям плюс сводка. Числа сводки — суммы строк, а не
/// пересчёт дерева: второй обход ради строки «итого» удвоил бы время запроса.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceOutcome {
    pub request_id: String,
    pub rows: Vec<Footprint>,
    pub bytes: u64,
    pub files: u64,
    pub dirs: u64,
    pub scanned: u64,
    /// Хоть одна строка обошла не всё: сводка — нижняя граница.
    pub incomplete: bool,
    /// Снятие найдено в реестре: часть путей не считалась.
    pub cancelled: bool,
    /// Путей, до которых не дошло. Без них снятие выглядело бы как «посчитали всё».
    pub skipped: usize,
}

/// Причина, по которой список путей нельзя считать, либо `None`. Отказ обязан быть
/// текстом, а не нулями: фронт показывает сводку, и «0 байт» без причины читался бы
/// как «выделение пустое», хотя курсор стоит на файле.
fn space_refusal(paths: &[String]) -> Option<String> {
    if paths.iter().all(|path| path.trim().is_empty()) {
        return Some("нечего считать: список путей пуст".to_string());
    }
    None
}

/// Ядро запроса: обход идёт по списку путей выделения, поэтому порядок строк равен
/// порядку путей, а повторный путь считается один раз. `publish` вызывается на каждую
/// завершившуюся строку — команда раздаёт события, тест собирает их в вектор.
fn measure_space(
    request_id: &str,
    paths: &[String],
    cancel: Option<&AtomicBool>,
    mut publish: impl FnMut(SpaceEvent),
) -> SpaceOutcome {
    let stopped = |flag: Option<&AtomicBool>| flag.is_some_and(|flag| flag.load(Ordering::SeqCst));
    let mut unique: Vec<String> = Vec::with_capacity(paths.len());
    let mut seen: HashSet<String> = HashSet::with_capacity(paths.len());
    for path in paths {
        let trimmed = path.trim();
        if trimmed.is_empty() || !seen.insert(trimmed.to_string()) {
            continue;
        }
        unique.push(trimmed.to_string());
    }

    let mut outcome = SpaceOutcome {
        request_id: request_id.to_string(),
        ..Default::default()
    };
    for (index, path) in unique.iter().enumerate() {
        if stopped(cancel) {
            outcome.skipped = unique.len() - index;
            break;
        }
        let row = measure_footprint(Path::new(path), cancel, SPACE_MAX_ENTRIES, SPACE_BUDGET);
        outcome.incomplete |= row.incomplete;
        outcome.bytes = outcome.bytes.saturating_add(row.bytes);
        outcome.files = outcome.files.saturating_add(row.files);
        outcome.dirs = outcome.dirs.saturating_add(row.dirs);
        outcome.scanned = outcome.scanned.saturating_add(row.scanned);
        outcome.rows.push(row.clone());
        publish(SpaceEvent {
            request_id: request_id.to_string(),
            row,
            index,
            remaining: unique.len() - index - 1,
        });
    }
    // Снятие могло прийти на середине последнего обхода: тогда ни одна следующая
    // итерация не началась, а строка уже помечена снятой. Без этого сводка
    // называла бы оборванный замер полным.
    outcome.cancelled = outcome.skipped > 0 || outcome.rows.iter().any(|row| row.cancelled);
    outcome.incomplete |= outcome.cancelled;
    outcome
}

/// «Подсчитать занимаемое место» (TC 1.11, `Ctrl+L`): занятость выделения или строки
/// под курсором. Тот же реестр снятия, что у дока, и тот же ключ `requestId`:
/// пустой id означает обход без канала отмены, и поток обязан дождаться своего.
///
/// Отличие от `directory_footprint` — бюджет и потолок: здесь пользователь ждёт
/// осознанно, поэтому обход не сдаётся через две секунды.
#[tauri::command]
pub async fn selection_footprint(
    app: AppHandle,
    paths: Vec<String>,
    request_id: String,
) -> Result<SpaceOutcome, String> {
    if let Some(reason) = space_refusal(&paths) {
        return Err(reason);
    }
    let guard = (!request_id.trim().is_empty()).then(|| FootprintGuard::start(&request_id));
    let cancel = guard.as_ref().map(|guard| Arc::clone(&guard.cancelled));
    let emitter = app.clone();
    let id = request_id.clone();
    let outcome = spawn_blocking(move || {
        measure_space(&id, &paths, cancel.as_deref(), |event| {
            let _ = emitter.emit(SPACE_EVENT, event);
        })
    })
    .await
    .map_err(|error| format!("Подсчёт занятого места прерван: {error}"))?;
    Ok(outcome)
}

/// Снятие подсчёта по id запроса. `false` — обход с таким id уже завершился, и это
/// не ошибка отмены: диск больше не читается.
#[tauri::command]
pub fn cancel_selection_footprint(request_id: String) -> bool {
    cancel_footprint(&request_id)
}

pub fn capacity_for_path(path: &str) -> Result<Capacity, String> {
    #[cfg(unix)]
    {
        unix_capacity(path)
    }
    #[cfg(windows)]
    {
        windows_capacity(path)
    }
}

#[cfg(unix)]
fn unix_capacity(path: &str) -> Result<Capacity, String> {
    let blocks = run_command("df", &["-Pk", path])?;
    let available_bytes = parse_df_blocks(&blocks)
        .ok_or_else(|| format!("{path}: не удалось разобрать свободное место из df"))?;
    let free_inodes = match run_command("df", &["-Pi", path]) {
        Ok(output) => parse_df_inodes(&output),
        Err(_) => None,
    };
    Ok(Capacity {
        available_bytes,
        free_inodes,
    })
}

#[cfg(windows)]
fn windows_capacity(path: &str) -> Result<Capacity, String> {
    let script = format!(
        "$ErrorActionPreference='Stop'; $item=Get-Item -LiteralPath {}; if (!$item.PSIsContainer) {{ $item=$item.Directory }}; [long]$item.PSDrive.Free",
        crate::platform::ps_quote(path)
    );
    let program = crate::platform::win::shell_program();
    let output = run_command(
        &program,
        &["-NoProfile", "-NonInteractive", "-Command", &script],
    )?;
    let available_bytes = output
        .trim()
        .parse::<u64>()
        .map_err(|_| format!("{path}: не удалось разобрать свободное место PowerShell"))?;
    Ok(Capacity {
        available_bytes,
        free_inodes: None,
    })
}

fn run_command(program: &str, args: &[&str]) -> Result<String, String> {
    let output = quiet_command(program)
        .args(args)
        .output()
        .map_err(|error| format!("{program}: не удалось запустить: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "{program}: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    String::from_utf8(output.stdout)
        .map_err(|_| format!("{program}: вывод содержит не-UTF8 данные"))
}

pub fn parse_df_blocks(output: &str) -> Option<u64> {
    output.lines().find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 4 {
            return None;
        }
        fields[1].parse::<u64>().ok()?;
        fields[2].parse::<u64>().ok()?;
        fields[3]
            .parse::<u64>()
            .ok()
            .and_then(|blocks| blocks.checked_mul(1024))
    })
}

pub fn parse_df_inodes(output: &str) -> Option<u64> {
    output.lines().find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() >= 8 {
            if let Some(free) = fields[6].parse::<u64>().ok() {
                if fields[5].parse::<u64>().is_ok() {
                    return Some(free);
                }
            }
        }
        if fields.len() >= 5 {
            return fields[3].parse::<u64>().ok();
        }
        None
    })
}

pub fn explain_os_error(message: &str) -> String {
    let lower = message.to_lowercase();
    if lower.contains("no space left on device")
        || lower.contains("enospc")
        || lower.contains("disk full")
        || lower.contains("error_disk_full")
        || lower.contains("not enough space")
        || lower.contains("insufficient disk space")
    {
        return "Закончилось свободное место или inodes; операция остановлена с частичным результатом.".into();
    }
    if lower.contains("too many open files") || lower.contains("emfile") {
        return "Исчерпан лимит открытых файловых дескрипторов; операция остановлена.".into();
    }
    message.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bsd_and_linux_df_output() {
        let bsd = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3 1000 100 900 10% /\n";
        assert_eq!(parse_df_blocks(bsd), Some(900 * 1024));
        let linux =
            "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/sda1 1000 100 900 10% /\n";
        assert_eq!(parse_df_blocks(linux), Some(900 * 1024));
        let bsd_inodes = "Filesystem 512-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3 1000 100 900 10% 5 95 5% /\n";
        assert_eq!(parse_df_inodes(bsd_inodes), Some(95));
        let linux_inodes =
            "Filesystem Inodes IUsed IFree IUse% Mounted on\n/dev/sda1 100 5 95 5% /\n";
        assert_eq!(parse_df_inodes(linux_inodes), Some(95));
    }

    #[test]
    fn blocks_known_deficit_but_not_unknown_size() {
        let blocked = evaluate_capacity(
            Some(2_000),
            Some(20),
            Ok(Capacity {
                available_bytes: 1_000,
                free_inodes: Some(10),
            }),
            true,
        );
        assert!(blocked
            .blocked_reason
            .as_deref()
            .unwrap_or("")
            .contains("Недостаточно"));
        let unknown = evaluate_capacity(
            None,
            None,
            Ok(Capacity {
                available_bytes: 1,
                free_inodes: None,
            }),
            true,
        );
        assert!(unknown.blocked_reason.is_none());
        assert_eq!(unknown.warnings.len(), 3);
    }

    #[test]
    fn estimates_files_and_directories_without_following_symlinks() {
        let root = crate::test_sandbox("capacity-estimate");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("a.bin"), vec![0u8; 123]).unwrap();
        fs::write(root.join("sub/b.bin"), vec![0u8; 45]).unwrap();
        let estimate = estimate_path(&root).unwrap().unwrap();
        assert_eq!(estimate.bytes, 168);
        assert_eq!(estimate.entries, 4);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn footprint_counts_files_dirs_and_survives_an_unreadable_directory() {
        let root = crate::test_sandbox("footprint-tree");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub/deep")).unwrap();
        fs::write(root.join("a.bin"), vec![0u8; 123]).unwrap();
        fs::write(root.join("sub/b.bin"), vec![0u8; 45]).unwrap();
        let plain = measure_footprint(&root, None, MAX_FOOTPRINT_ENTRIES, FOOTPRINT_BUDGET);
        assert_eq!(plain.bytes, 168);
        assert_eq!((plain.files, plain.dirs, plain.scanned), (2, 2, 4));
        assert!(!plain.incomplete && !plain.cancelled && plain.error.is_none());

        // Нечитаемый подкаталог не отменяет число: док показывает нижнюю границу
        // и обязан назвать её таковой, а не молча соврать полным деревом.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root.join("sub/deep"), fs::Permissions::from_mode(0o000)).unwrap();
            let blocked = measure_footprint(&root, None, MAX_FOOTPRINT_ENTRIES, FOOTPRINT_BUDGET);
            // Под «root» каталог читается и при 0o000, поэтому сверяем флаг с тем,
            // что ОС действительно отказала: правило «отказ ⇒ нижняя граница».
            assert_eq!(
                blocked.incomplete,
                fs::read_dir(root.join("sub/deep")).is_err()
            );
            assert_eq!(blocked.bytes, 168);
            assert!(!blocked.cancelled);
            fs::set_permissions(&root.join("sub/deep"), fs::Permissions::from_mode(0o755)).unwrap();
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn footprint_of_a_single_file_names_that_file_only() {
        let root = crate::test_sandbox("footprint-file");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let file = root.join("one.bin");
        fs::write(&file, vec![0u8; 7]).unwrap();
        let plain = measure_footprint(&file, None, MAX_FOOTPRINT_ENTRIES, FOOTPRINT_BUDGET);
        assert_eq!((plain.bytes, plain.files, plain.dirs, plain.scanned), (7, 1, 0, 1));
        assert!(!plain.incomplete);
        assert_eq!(plain.path, file.to_string_lossy());

        // Ссылка — отдельный объект: обход предка через симлинк не сходился бы.
        #[cfg(unix)]
        {
            let link = root.join("loop");
            std::os::unix::fs::symlink(&root, &link).unwrap();
            let linked = measure_footprint(&root, None, MAX_FOOTPRINT_ENTRIES, FOOTPRINT_BUDGET);
            // Ссылка на предка: разворот её содержимого дал бы бесконечный обход
            // и упор в потолок объектов. Здесь засчитана сама ссылка.
            assert_eq!((linked.files, linked.dirs, linked.scanned), (2, 0, 2));
            assert!(!linked.incomplete);
            assert_eq!(
                linked.bytes,
                7 + fs::symlink_metadata(&link).unwrap().len()
            );
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn footprint_stops_on_the_entry_cap_and_on_a_spent_budget() {
        let root = crate::test_sandbox("footprint-cap");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for index in 0..8 {
            fs::write(root.join(format!("f{index}.bin")), vec![0u8; 10]).unwrap();
        }

        let capped = measure_footprint(&root, None, 3, FOOTPRINT_BUDGET);
        assert_eq!(capped.scanned, 4);
        assert!(capped.incomplete && !capped.cancelled);

        // Нулевой бюджет читает только сам каталог: проверка обязана отличать
        // «не успели» от «там пусто», иначе док соврёт нулём.
        let rushed = measure_footprint(&root, None, MAX_FOOTPRINT_ENTRIES, Duration::ZERO);
        assert_eq!(rushed.scanned, 0);
        assert!(rushed.incomplete && !rushed.cancelled);

        let flag = AtomicBool::new(true);
        let stopped = measure_footprint(&root, Some(&flag), MAX_FOOTPRINT_ENTRIES, FOOTPRINT_BUDGET);
        assert!(stopped.cancelled && stopped.incomplete);
        assert_eq!(stopped.scanned, 0);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn footprint_notices_cancellation_while_it_walks_one_directory() {
        let root = crate::test_sandbox("footprint-poll");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        // Каталог обязан заведомо читаться дольше задержки снятия: проверка флага
        // только на выходе к следующему каталогу тут не сработала бы вовсе, и
        // снятый обход дочитал бы всё дерево уже скрытого дока.
        let entries = (FOOTPRINT_POLL_STEP * 24) as usize;
        for index in 0..entries {
            fs::write(root.join(format!("f{index}.bin")), b"x").unwrap();
        }
        let flag = Arc::new(AtomicBool::new(false));
        let watcher = Arc::clone(&flag);
        let signer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(1));
            watcher.store(true, Ordering::SeqCst);
        });
        let stopped = measure_footprint(
            &root,
            Some(&flag),
            MAX_FOOTPRINT_ENTRIES,
            Duration::from_secs(60),
        );
        signer.join().unwrap();
        assert!(stopped.cancelled, "обход не заметил снятие внутри каталога");
        assert!(stopped.incomplete);
        assert!(
            (stopped.scanned as usize) < entries,
            "дочитан весь каталог: {stopped:?}",
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn footprint_of_a_missing_path_names_the_path_instead_of_failing() {
        let root = crate::test_sandbox("footprint-missing");
        let absent = root.join("нет-такого-каталога-186");
        let plain = measure_footprint(&absent, None, MAX_FOOTPRINT_ENTRIES, FOOTPRINT_BUDGET);
        assert_eq!(plain.bytes, 0);
        assert!(plain.incomplete && !plain.cancelled);
        let message = plain.error.unwrap_or_default();
        assert!(message.contains("нет-такого-каталога-186"), "{message}");
    }

    #[test]
    fn footprint_cancellation_targets_the_newest_request_id() {
        let key = "footprint-186-collision";
        let first = FootprintGuard::start(key);
        let second = FootprintGuard::start(key);
        assert!(!first.cancelled.load(Ordering::SeqCst));
        assert!(cancel_footprint(key), "id не указывает на новый обход");
        assert!(
            !first.cancelled.load(Ordering::SeqCst),
            "снятие ушло прежнему обходу с тем же id"
        );
        assert!(second.cancelled.load(Ordering::SeqCst), "новый обход не снят");
        drop(first);
        assert!(
            cancel_footprint(key),
            "выход прежнего обхода снял чужую регистрацию"
        );
        assert!(
            !cancel_footprint("нет-такого-обхода-186"),
            "отменён несуществующий id"
        );
        drop(second);
        assert!(
            !cancel_footprint(key),
            "запись осталась в реестре после выхода обхода"
        );
    }

    #[test]
    fn space_rows_follow_the_request_order_and_publish_each_path_once() {
        let root = crate::test_sandbox("space-order");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join("media")).unwrap();
        fs::write(root.join("docs/a.bin"), vec![0u8; 7]).unwrap();
        fs::write(root.join("media/b.bin"), vec![0u8; 4]).unwrap();
        let docs = root.join("docs").to_string_lossy().into_owned();
        let media = root.join("media").to_string_lossy().into_owned();
        let stray = root.join("нет-такого-файла.bin").to_string_lossy().into_owned();
        // Повтор и пустая строка не дают отдельной строки ответа: фронт считает
        // выделение, а дубль той же директории удвоил бы итог.
        let paths = vec![
            docs.clone(),
            "   ".to_string(),
            media.clone(),
            docs.clone(),
            stray.clone(),
        ];
        let mut events: Vec<(usize, usize, String)> = Vec::new();
        let outcome = measure_space("space-order", &paths, None, |event| {
            events.push((event.index, event.remaining, event.row.path.clone()));
        });

        assert_eq!(
            events,
            vec![(0, 2, docs.clone()), (1, 1, media.clone()), (2, 0, stray.clone())],
            "строки ушли не в порядке запроса или с дублями"
        );
        assert_eq!(outcome.rows.len(), 3);
        assert_eq!(outcome.bytes, 11);
        assert_eq!(outcome.files, 2);
        assert_eq!(outcome.dirs, 0);
        assert_eq!(outcome.scanned, 2, "записи отказного пути попали в счётчик");
        assert_eq!(outcome.skipped, 0);
        assert!(!outcome.cancelled);
        assert_eq!(outcome.rows[0].error, None, "живой каталог назван отказом");
        assert!(outcome.rows[2].error.is_some(), "отказ пути не назван");
        assert!(
            outcome.incomplete,
            "итог с оборванным путём показан полным числом"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn space_row_of_a_complete_tree_is_not_marked_incomplete() {
        let root = crate::test_sandbox("space-whole");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("b.bin"), vec![0u8; 4]).unwrap();
        let paths = vec![root.to_string_lossy().into_owned()];
        let mut published = 0;
        let outcome = measure_space("space-whole", &paths, None, |_| published += 1);
        assert_eq!(published, 1);
        assert_eq!(outcome.bytes, 4);
        assert_eq!(outcome.files, 1);
        assert_eq!(outcome.skipped, 0);
        assert!(!outcome.cancelled);
        assert!(
            !outcome.incomplete,
            "полный обход помечен нижняя граница"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn space_sums_nothing_when_the_request_was_cancelled_before_it_started() {
        let root = crate::test_sandbox("space-cancelled");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.bin"), vec![0u8; 8]).unwrap();
        let flag = AtomicBool::new(true);
        let paths = vec![
            root.to_string_lossy().into_owned(),
            "   ".to_string(),
            root.join("a.bin").to_string_lossy().into_owned(),
        ];
        let mut published = 0;
        let outcome = measure_space("space-cancelled", &paths, Some(&flag), |_| published += 1);
        assert_eq!(published, 0, "снятый запрос опубликовал строку");
        assert!(outcome.rows.is_empty(), "снятый запрос дал строки");
        // Пустая строка не объект выделения, поэтому потолок — два пути, а не три.
        assert_eq!(outcome.skipped, 2);
        assert!(outcome.cancelled);
        assert!(outcome.incomplete);
        assert_eq!(outcome.bytes, 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn space_cancellation_between_rows_keeps_the_first_row_and_names_the_rest() {
        let root = crate::test_sandbox("space-mid-cancel");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join("media")).unwrap();
        fs::write(root.join("docs/a.bin"), vec![0u8; 7]).unwrap();
        fs::write(root.join("media/b.bin"), vec![0u8; 4]).unwrap();
        let flag = AtomicBool::new(false);
        let paths = vec![
            root.join("docs").to_string_lossy().into_owned(),
            root.join("media").to_string_lossy().into_owned(),
        ];
        let mut published = 0;
        let outcome = measure_space("space-mid-cancel", &paths, Some(&flag), |_| {
            published += 1;
            // Пользователь снял подсчёт, пока первая строка уже ушла на фронт.
            flag.store(true, Ordering::SeqCst);
        });
        assert_eq!(published, 1, "снятие не оборвало вторую строку");
        assert_eq!(outcome.rows.len(), 1);
        assert_eq!(outcome.bytes, 7);
        assert_eq!(outcome.skipped, 1);
        assert!(
            outcome.cancelled,
            "оборванный подсчёт показан как дошедший до конца"
        );
        assert!(outcome.incomplete);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn space_cancellation_inside_a_single_walk_names_the_outcome_cancelled() {
        let root = crate::test_sandbox("space-mid-walk");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        // Каталог обязан заведомо читаться дольше задержки снятия: иначе единственная
        // строка выходит целой, и снятие осталось бы заметно только по счётчику
        // пропущенных путей (тот же приём, что в доковой проверке флага на середине
        // каталога).
        let entries = (FOOTPRINT_POLL_STEP * 24) as usize;
        for index in 0..entries {
            fs::write(root.join(format!("f{index}.bin")), b"x").unwrap();
        }
        let flag = Arc::new(AtomicBool::new(false));
        let watcher = Arc::clone(&flag);
        let signer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(1));
            watcher.store(true, Ordering::SeqCst);
        });
        let paths = vec![root.to_string_lossy().into_owned()];
        let mut published = 0;
        let outcome = measure_space("space-mid-walk", &paths, Some(&flag), |_| published += 1);
        signer.join().unwrap();
        assert_eq!(published, 1, "строка снятого обхода не ушла на фронт");
        assert_eq!(
            outcome.skipped, 0,
            "снятие внутри обхода посчитано пропущенным путём"
        );
        assert!(outcome.rows[0].cancelled, "строка не заметила снятие");
        assert!(
            outcome.cancelled,
            "итог назван посчитанным, хотя единственный обход оборван"
        );
        assert!(outcome.incomplete, "оборванный итог показан точным числом");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn space_refusal_needs_a_path_to_count() {
        // Пустой список и список из пробелов отказывают, а смешанный — нет:
        // живой путь рядом с пустой строкой обязан считаться. Снятие `trim` или
        // замена `all` → `any` ломают именно смешанный случай, поэтому он здесь.
        assert!(space_refusal(&[]).is_some());
        let blanks: Vec<String> = vec!["".to_string(), "   ".to_string()];
        let refusal = space_refusal(&blanks).unwrap_or_default();
        assert!(refusal.contains("нечего считать"), "{refusal}");
        let mixed: Vec<String> = vec!["   ".to_string(), "/tmp".to_string()];
        assert!(space_refusal(&mixed).is_none(), "живой путь отвергнут");
    }

    #[test]
    fn space_answers_use_camel_case_keys() {
        let outcome = SpaceOutcome {
            request_id: "space-202".to_string(),
            rows: vec![Footprint {
                path: "/tmp/документы".to_string(),
                bytes: 7,
                files: 1,
                dirs: 0,
                scanned: 1,
                incomplete: false,
                cancelled: false,
                error: None,
            }],
            bytes: 7,
            files: 1,
            dirs: 0,
            scanned: 1,
            incomplete: false,
            cancelled: false,
            skipped: 0,
        };
        let value = serde_json::to_value(&outcome).unwrap();
        assert_eq!(value["requestId"], "space-202");
        assert_eq!(value["rows"][0]["path"], "/tmp/документы");
        assert_eq!(value["rows"][0]["scanned"], 1);
        assert_eq!(value["rows"][0]["error"], serde_json::Value::Null);
        assert_eq!(value["skipped"], 0);
        assert!(value.get("request_id").is_none(), "snake_case ушёл на провод");

        let event = SpaceEvent {
            request_id: "space-202".to_string(),
            row: outcome.rows[0].clone(),
            index: 0,
            remaining: 2,
        };
        let value = serde_json::to_value(&event).unwrap();
        assert_eq!(value["requestId"], "space-202");
        assert_eq!(value["index"], 0);
        assert_eq!(value["remaining"], 2);
        assert_eq!(value["row"]["files"], 1, "строка события не под `row`");
    }

    #[test]
    fn local_capacity_estimates_copy_and_staged_move() {
        let root = crate::test_sandbox("capacity-local");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let source = root.join("source.bin");
        fs::write(&source, vec![0u8; 100]).unwrap();
        let destination = root.to_string_lossy().into_owned();
        let copy = local_capacity(
            &[source.to_string_lossy().into_owned()],
            &destination,
            false,
        )
        .unwrap();
        assert_eq!(copy.required_bytes, Some(100));
        assert_eq!(copy.estimated_entries, Some(1));
        assert!(copy.available_bytes.is_some());
        assert!(copy.blocked_reason.is_none());
        assert!(copy
            .warnings
            .iter()
            .all(|warning| !warning.contains("временная копия")));

        // Тот же раздел: до удаления источника заняты и оригинал, и staging.
        let staged_move =
            local_capacity(&[source.to_string_lossy().into_owned()], &destination, true).unwrap();
        assert_eq!(staged_move.required_bytes, Some(200));
        assert_eq!(staged_move.estimated_entries, Some(2));
        assert!(staged_move
            .warnings
            .iter()
            .any(|warning| warning.contains("временная копия")));

        // Неизвестный том приёмника тоже считается общим: проверка не должна
        // занижать требование к месту из-за неудачного определения раздела.
        let unknown_destination = root.join("does-not-exist").to_string_lossy().into_owned();
        let conservative = local_capacity(
            &[source.to_string_lossy().into_owned()],
            &unknown_destination,
            true,
        )
        .unwrap();
        assert_eq!(conservative.required_bytes, Some(200));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn explains_disk_full_and_descriptor_exhaustion() {
        assert!(explain_os_error("cp: write: No space left on device").contains("частичным"));
        assert!(explain_os_error("too many open files").contains("дескрипторов"));
        assert_eq!(explain_os_error("other error"), "other error");
    }
}
