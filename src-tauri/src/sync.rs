//! Синхронизация каталогов: сначала план, потом применение.
//!
//! Молча синхронизировать нельзя: у робкопа и tar нет способа показать «что
//! изменится», не трогая диск, поэтому план считается здесь же, двумя способами —
//! dry-run'ом rsync либо обходом двух деревьев в Rust. Выбор движка определяется
//! по факту наличия инструментов, а не по настройке.

use crate::platform::{quiet_command, ExternalCommand, Task};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::UNIX_EPOCH;

/// Строк плана, уходящих во фронтенд: больше — только счётчики, иначе диалог
/// превращается в список на десятки тысяч позиций.
pub const MAX_PLAN_ENTRIES: usize = 2000;

/// Куда кладём файлы.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Endpoint {
    Local(PathBuf),
    Remote { host: String, path: String },
}

impl Endpoint {
    /// Разбор адреса панели. Удалённый путь — `host:/path` или `user@host:/path`;
    /// одиночная буква с двоеточием — это диск Windows, а не хост.
    pub fn parse(value: &str) -> Self {
        if let Some((head, tail)) = value.split_once(':') {
            let looks_like_drive = head.len() == 1 && head.as_bytes()[0].is_ascii_alphabetic();
            if !looks_like_drive && !head.is_empty() && !tail.contains(':') && valid_ssh_host(head)
            {
                return Self::Remote {
                    host: head.to_string(),
                    path: tail.trim_start().to_string(),
                };
            }
        }
        Self::Local(PathBuf::from(value))
    }

    /// Формат для `-i` выводов и для rsync: у локального каталога обязательна
    /// завершающая косая черта, иначе rsync копирует саму папку внутрь приёмника.
    pub fn trailing(&self) -> String {
        match self {
            Self::Local(path) => {
                let text = rsync_local(path);
                format!("{}{}", text.trim_end_matches('/'), "/")
            }
            Self::Remote { host, path } => format!("{host}:{}/", path.trim_end_matches('/')),
        }
    }

    pub fn is_remote(&self) -> bool {
        matches!(self, Self::Remote { .. })
    }

    /// Точный путь без завершающей косой черты: для копирования одного файла
    /// `trailing()` не подходит, иначе rsync будет искать каталог.
    pub fn raw(&self) -> String {
        match self {
            Self::Local(path) => path.to_string_lossy().into_owned(),
            Self::Remote { host, path } => format!("{host}:{path}"),
        }
    }
}

pub(crate) fn valid_ssh_host(host: &str) -> bool {
    if host.is_empty() || host.starts_with('-') || host.chars().any(char::is_whitespace) {
        return false;
    }
    let hostname = host.rsplit_once('@').map_or(host, |(_, host)| host);
    !hostname.is_empty()
        && !hostname.starts_with('-')
        && hostname
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
}

/// Cygwin-сборка rsync считает символом до двоеточия именем машины, поэтому
/// `D:\каталог` для неё «удалённый хост D», а не локальный путь. Форму диска
/// меняем на монтирование cygwin: `D:\a\b` → `/d/a/b`. UNC-пути уже выглядят
/// как `//server/share`, остальное достаточно перевести в косые черты.
fn rsync_local(path: &Path) -> String {
    // Обратная косая черта — легальный символ в имени файла POSIX, трогаем только Windows.
    let text = if cfg!(windows) {
        path.to_string_lossy().replace('\\', "/")
    } else {
        path.to_string_lossy().into_owned()
    };
    let bytes = text.as_bytes();
    if !cfg!(windows) || text.starts_with("//") {
        return text;
    }
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/' {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        return format!("/{drive}/{}", &text[3..]);
    }
    text
}

/// Чем именно синхронизируем. Фронтенд получает его в плане и возвращает при
/// применении, чтобы выбор движка не менялся между показом и запуском.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Engine {
    /// Оба конца локальные, Windows: Robocopy.
    Robocopy,
    /// Rsync доступен с обеих сторон передачи.
    Rsync,
    /// Только SSH: поток tar через трубу, rsync на одной из сторон отсутствует.
    TarPipe,
}

/// Что известно про окружение запуска. Собрано отдельно от выбора движка, чтобы
/// решение можно было проверить тестом без запуска процессов.
#[derive(Debug, Clone, Default)]
pub struct Capabilities {
    pub rsync_local: bool,
    pub rsync_remote: bool,
    pub ssh: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    /// Появится на приёмнике.
    Add,
    /// Уже есть, но отличается — будет перезаписан.
    Update,
    /// Будет удалён, потому что включён режим «точная копия».
    Delete,
    /// Есть на приёмнике и отсутствует в источнике; при delete = false не трогаем.
    Extra,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanEntry {
    pub action: Action,
    /// Путь относительно источника: во фронтенде он и так показывает дерево.
    pub path: String,
    pub is_dir: bool,
    pub size: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub engine: Engine,
    pub entries: Vec<PlanEntry>,
    pub truncated: bool,
    pub added: usize,
    pub updated: usize,
    pub deleted: usize,
    pub extra: usize,
    pub bytes: u64,
    /// Проблемные места: недоступные каталоги, обрыв чтения. Их нельзя молчать.
    pub warnings: Vec<String>,
    /// false — план неполный, применять его нельзя.
    pub can_apply: bool,
}

/// Решение «чем синхронизируем». Приоритет у rsync: он умеет и план, и удаление.
pub fn choose_engine(source: &Endpoint, destination: &Endpoint, caps: &Capabilities) -> Engine {
    let remote = source.is_remote() || destination.is_remote();
    if caps.rsync_local && (!remote || (caps.ssh && caps.rsync_remote)) {
        return Engine::Rsync;
    }
    if remote {
        return Engine::TarPipe;
    }
    if cfg!(windows) {
        return Engine::Robocopy;
    }
    Engine::TarPipe
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Detected {
    Program(String),
    Missing,
}

/// Есть ли утилита. Ориентируемся на сам запуск, а не на код возврата:
/// `ssh --version` у OpenSSH возвращает 255, хотя ssh установлен.
fn probe(program: &str) -> Detected {
    probe_with(program, if program == "ssh" { "-V" } else { "--version" })
}

fn probe_with(program: &str, flag: &str) -> Detected {
    let Ok(mut child) = quiet_command(program)
        .arg(flag)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return Detected::Missing;
    };
    let mut sink = Vec::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_end(&mut sink);
    }
    // Дожидаемся обязательно: иначе остаётся живой процесс с незакрытой трубой.
    let _ = child.wait();
    Detected::Program(String::from_utf8_lossy(&sink).to_string())
}

/// Проверка окружения: локальные утилиты и все удалённые концы передачи.
/// Для remote→local важно проверить источник, а не только назначение.
pub fn probe_capabilities(source: &Endpoint, destination: &Endpoint) -> Capabilities {
    let mut caps = Capabilities::default();
    caps.rsync_local = probe("rsync") != Detected::Missing;
    caps.ssh = probe("ssh") != Detected::Missing;
    if !caps.ssh {
        return caps;
    }

    let mut remote_cache = HashMap::new();
    let mut has_remote = false;
    for endpoint in [source, destination] {
        let Endpoint::Remote { host, .. } = endpoint else {
            continue;
        };
        has_remote = true;
        // Endpoint::parse уже валидирует host, но функция публичная: не запускаем
        // ssh даже для вручную сконструированного option-like значения.
        if !valid_ssh_host(host) || !remote_rsync_cached(host, &mut remote_cache) {
            caps.rsync_remote = false;
            return caps;
        }
    }
    caps.rsync_remote = has_remote;
    caps
}

/// Разбор построчного вывода `rsync -i --out-format='%i|%l|%n'`.
///
/// Коды itemize: `*deleting` — удаление, `+++++++++` — новый объект, любые другие
/// метки у файла — изменение. Каталоги, у которых поменялась только метка
/// времени, в план не идут: пользователь не должен листать их тысячи.
fn classify_itemize(itemize: &str, is_file: bool) -> Option<Action> {
    if itemize.starts_with("*deleting") {
        return Some(Action::Delete);
    }
    if itemize.contains('+') {
        return Some(Action::Add);
    }
    if is_file {
        return Some(Action::Update);
    }
    None
}

pub fn parse_rsync_plan(output: &str) -> (Vec<PlanEntry>, Vec<String>) {
    let mut entries = Vec::new();
    let mut warnings = Vec::new();

    for line in output.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() || line.starts_with("**") {
            // Строки вида `** WARNING: ...` — не план, а шум протокола.
            if !line.is_empty() {
                warnings.push(line.trim_start_matches('*').trim().to_string());
            }
            continue;
        }
        // openrsync (macOS) печатает удаления без нашего --out-format: одна строка
        // «*deleting путь». Для rsync это обычный itemize-код с теми же полями.
        if let Some(path) = line.strip_prefix("*deleting ") {
            let path = path.trim();
            entries.push(PlanEntry {
                action: Action::Delete,
                path: path.to_string(),
                is_dir: path.ends_with('/'),
                size: None,
            });
            continue;
        }
        let Some((itemize, rest)) = line.split_once('|') else {
            warnings.push(line.to_string());
            continue;
        };
        let (size, path) = match rest.split_once('|') {
            Some(pair) => pair,
            None => {
                warnings.push(line.to_string());
                continue;
            }
        };
        let is_file = itemize.get(1..2) == Some("f");
        let Some(action) = classify_itemize(itemize, is_file) else {
            continue;
        };
        let size = size.parse::<u64>().ok().filter(|value| *value > 0);
        entries.push(PlanEntry {
            action,
            path: path.to_string(),
            is_dir: !is_file,
            size: if is_file { size } else { None },
        });
    }

    (entries, warnings)
}

/// План без rsync: сравнение двух деревьев на своей стороне.
///
/// Robocopy печатает статусы на языке системы, поэтому его `/L` для плана не годится —
/// здесь мы сами читаем каталоги и сравниваем размер и время.
pub fn plan_by_walk(
    source: &Path,
    destination: &Path,
    delete: bool,
) -> (Vec<PlanEntry>, Vec<String>) {
    let mut warnings = Vec::new();
    let left = walk(source, &mut warnings);
    let right = walk(destination, &mut warnings);
    let mut entries = Vec::new();

    for (relative, item) in &left {
        match right.get(relative) {
            None => entries.push(PlanEntry {
                action: Action::Add,
                path: relative.clone(),
                is_dir: item.is_dir,
                size: item.size,
            }),
            Some(other) => {
                if item.is_dir != other.is_dir {
                    entries.push(PlanEntry {
                        action: Action::Update,
                        path: relative.clone(),
                        is_dir: item.is_dir,
                        size: item.size,
                    });
                } else if !item.is_dir
                    && (item.size != other.size || item.modified > other.modified)
                {
                    entries.push(PlanEntry {
                        action: Action::Update,
                        path: relative.clone(),
                        is_dir: false,
                        size: item.size,
                    });
                }
            }
        }
    }

    if delete {
        for (relative, item) in right.iter().filter(|(key, _)| !left.contains_key(*key)) {
            entries.push(PlanEntry {
                action: Action::Delete,
                path: relative.clone(),
                is_dir: item.is_dir,
                size: None,
            });
        }
    } else {
        for relative in right.keys().filter(|key| !left.contains_key(*key)) {
            entries.push(PlanEntry {
                action: Action::Extra,
                path: relative.clone(),
                is_dir: false,
                size: None,
            });
        }
    }

    entries.sort_by(|a, b| a.path.cmp(&b.path));
    (entries, warnings)
}

#[derive(Debug, Clone)]
struct Item {
    is_dir: bool,
    size: Option<u64>,
    modified: u64,
}

/// Обход дерева без симлинков и junction'ов: и robocopy (`/XJ`), и rsync (`-a`
/// без `-L`) их не переносят, поэтому и план обязан их пропускать.
fn walk(root: &Path, warnings: &mut Vec<String>) -> BTreeMap<String, Item> {
    let mut result = BTreeMap::new();
    let mut stack: Vec<PathBuf> = vec![root.to_path_buf()];

    while let Some(directory) = stack.pop() {
        let read = match fs::read_dir(&directory) {
            Ok(read) => read,
            Err(error) => {
                warnings.push(format!("{}: {error}", directory.display()));
                continue;
            }
        };
        for entry in read {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    warnings.push(format!("{}: {error}", directory.display()));
                    continue;
                }
            };
            let Ok(metadata) = entry.path().symlink_metadata() else {
                warnings.push(format!("{}: метаданные недоступны", entry.path().display()));
                continue;
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            let entry_path = entry.path();
            let relative_path = entry_path
                .strip_prefix(root)
                .unwrap_or(entry_path.as_path());
            let Some(relative) = relative_path.to_str() else {
                warnings.push(format!("{}: имя не является UTF-8", entry.path().display()));
                continue;
            };
            let relative = relative.replace('\\', "/");
            let is_dir = metadata.is_dir();
            let modified = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|since| since.as_secs())
                .unwrap_or(0);
            result.insert(
                relative,
                Item {
                    is_dir,
                    size: (!is_dir).then(|| metadata.len()),
                    modified,
                },
            );
            if is_dir {
                stack.push(entry.path());
            }
        }
    }

    result
}

/// Время изменения регулярного файла. Для каталога, симлинка и несуществующего
/// пути возвращаем None: движок их мог и не трогать, выдумывать конфликт нельзя.
fn file_mtime(path: &Path) -> Option<u64> {
    let metadata = path.symlink_metadata().ok()?;
    if !metadata.is_file() {
        return None;
    }
    Some(
        metadata
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_secs(),
    )
}

/// Позиции плана, где файл приёмника новее исходного. Все три движка (rsync без
/// `--update`, Robocopy без `/XN`, `tar -xf`) такую цель перезаписывают молча, и
/// подтверждение в диалоге должно называть потерянные файлы, а не только число
/// «обновляется». Считаем по плану, а не по всему дереву: усечения здесь нет,
/// список строится до `truncate`.
fn newer_on_receiver(from: &Path, to: &Path, entries: &[PlanEntry]) -> Vec<String> {
    entries
        .iter()
        .filter(|entry| entry.action == Action::Update && !entry.is_dir)
        .filter(|entry| {
            match (
                file_mtime(&from.join(&entry.path)),
                file_mtime(&to.join(&entry.path)),
            ) {
                (Some(source), Some(target)) => target > source,
                _ => false,
            }
        })
        .map(|entry| entry.path.clone())
        .collect()
}

/// Как показать конфликт в диалоге: первые имена видны сразу, остальные —
/// счётчиком. Пустой список не превращаем в предупреждение.
fn newer_files_warning(paths: &[String]) -> Option<String> {
    if paths.is_empty() {
        return None;
    }
    let shown = paths.iter().take(4).cloned().collect::<Vec<_>>().join(", ");
    let rest = paths.len().saturating_sub(4);
    let rest = if rest > 0 {
        format!(", и ещё {rest}")
    } else {
        String::new()
    };
    Some(format!(
        "приёмник новее источника: {shown}{rest} — синхронизация заменит их более старыми копиями"
    ))
}

fn summarize_with_apply(
    engine: Engine,
    entries: Vec<PlanEntry>,
    truncated: bool,
    warnings: Vec<String>,
    can_apply: bool,
) -> Plan {
    let mut plan = Plan {
        engine,
        entries,
        truncated,
        added: 0,
        updated: 0,
        deleted: 0,
        extra: 0,
        bytes: 0,
        warnings,
        can_apply,
    };
    for entry in &plan.entries {
        match entry.action {
            Action::Add => plan.added += 1,
            Action::Update => plan.updated += 1,
            Action::Delete => plan.deleted += 1,
            Action::Extra => plan.extra += 1,
        }
        if matches!(entry.action, Action::Add | Action::Update) {
            plan.bytes += entry.size.unwrap_or(0);
        }
    }
    plan
}

// Применять можно только полный план без warnings: иначе пользователь подтверждает
// не то, что реально выполнит rsync/Robocopy/tar.
fn can_apply_complete_plan(truncated: bool, warnings: &[String]) -> bool {
    !truncated && warnings.is_empty()
}

/// Зеркало не должно захватывать источник или его родителя: rsync --delete и
/// Robocopy /MIR тогда могут удалить сам источник.
pub(crate) fn sync_paths_overlap(source: &Endpoint, destination: &Endpoint) -> bool {
    match (source, destination) {
        (Endpoint::Local(from), Endpoint::Local(to)) => {
            let from_key = match fs::canonicalize(from) {
                Ok(path) => path_key(&path),
                Err(_) => lexical_path_key(from),
            };
            let to_key = match fs::canonicalize(to) {
                Ok(path) => path_key(&path),
                Err(_) => lexical_path_key(to),
            };
            keys_overlap(&from_key, &to_key)
        }
        (
            Endpoint::Remote {
                host: from_host,
                path: from,
            },
            Endpoint::Remote {
                host: to_host,
                path: to,
            },
        ) if from_host == to_host => {
            let (Some(from), Some(to)) = (
                normalized_remote_sync_path(from),
                normalized_remote_sync_path(to),
            ) else {
                return true;
            };
            remote_paths_overlap(&from, &to)
        }
        _ => false,
    }
}

/// Для плана дополнительно проверяем физические пути на сервере: два разных
/// lexical-пути могут оказаться одним каталогом через symlink.
pub(crate) fn sync_paths_overlap_for_plan(source: &Endpoint, destination: &Endpoint) -> bool {
    if sync_paths_overlap(source, destination) {
        return true;
    }
    let (
        Endpoint::Remote {
            host: from_host,
            path: from,
        },
        Endpoint::Remote {
            host: to_host,
            path: to,
        },
    ) = (source, destination)
    else {
        return false;
    };
    if from_host != to_host {
        return false;
    }
    let (Some(from), Some(to)) = (
        normalized_remote_sync_path(from),
        normalized_remote_sync_path(to),
    ) else {
        return true;
    };
    let (Some(from), Some(to)) = (
        remote_real_path(from_host, &from),
        remote_real_path(to_host, &to),
    ) else {
        return true;
    };
    let (Some(from), Some(to)) = (
        normalized_remote_sync_path(&from),
        normalized_remote_sync_path(&to),
    ) else {
        return true;
    };
    remote_paths_overlap(&from, &to)
}

fn remote_paths_overlap(from: &str, to: &str) -> bool {
    from == "/"
        || to == "/"
        || from == to
        || from.starts_with(&format!("{to}/"))
        || to.starts_with(&format!("{from}/"))
}

/// Физический путь каталога на SSH-сервере. Любая ошибка трактуется вызывающим
/// кодом как повод заблокировать потенциально вложенную синхронизацию.
fn remote_real_path(host: &str, path: &str) -> Option<String> {
    if !valid_ssh_host(host) || path.starts_with('-') || path.chars().any(char::is_control) {
        return None;
    }
    let script = format!("CDPATH= cd {} && pwd -P", sh_quote(path));
    let output = quiet_command("ssh")
        .args(crate::remote::SSH_OPTIONS)
        .arg(host)
        .arg(&script)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let resolved = String::from_utf8(output.stdout).ok()?;
    let resolved = resolved.trim_end_matches(['\r', '\n']);
    if resolved.is_empty() || resolved.chars().any(char::is_control) {
        return None;
    }
    Some(resolved.to_string())
}

fn keys_overlap(from: &[String], to: &[String]) -> bool {
    from == to
        || (from.len() < to.len() && to.starts_with(from))
        || (to.len() < from.len() && from.starts_with(to))
}

fn path_key(path: &Path) -> Vec<String> {
    path.components()
        .map(|component| component_key(component.as_os_str()))
        .collect()
}

fn component_key(component: &OsStr) -> String {
    let mut value = component.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        if let Some(stripped) = value.strip_prefix(r"\\?\UNC\") {
            value = format!(r"\\{stripped}");
        } else if let Some(stripped) = value.strip_prefix(r"\\?\") {
            value = stripped.to_string();
        }
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        value = value.to_lowercase();
    }
    value
}

fn lexical_path_key(path: &Path) -> Vec<String> {
    use std::path::Component;
    let mut result: Vec<String> = Vec::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if result.last().is_some_and(|value| {
                    value != ".." && value != "/" && value != "\\" && !value.ends_with(':')
                }) {
                    result.pop();
                } else {
                    result.push("..".into());
                }
            }
            other => result.push(component_key(other.as_os_str())),
        }
    }
    result
}

fn normalized_remote_sync_path(path: &str) -> Option<String> {
    if path.chars().any(char::is_control) || path.split('/').any(|part| part == "..") {
        return None;
    }
    let parts = path
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect::<Vec<_>>();
    Some(if parts.is_empty() {
        "/".into()
    } else {
        format!("/{}", parts.join("/"))
    })
}

/// Полный план: dry-run rsync либо обход деревьев.
pub fn build_plan(
    source: &str,
    destination: &str,
    delete: bool,
    checksum: bool,
) -> Result<Plan, String> {
    let from = Endpoint::parse(source);
    let to = Endpoint::parse(destination);
    if sync_paths_overlap_for_plan(&from, &to) {
        return Err(
            "источник и приёмник не должны совпадать или быть вложенными друг в друга".into(),
        );
    }
    let caps = probe_capabilities(&from, &to);
    let engine = choose_engine(&from, &to, &caps);
    if checksum && engine != Engine::Rsync {
        return Err("сравнение по содержимому доступно только для rsync".into());
    }

    match engine {
        Engine::Rsync => {
            let mut command = quiet_command("rsync");
            command.args(["-an", "-i", "--out-format=%i|%l|%n"]);
            if checksum {
                command.arg("-c");
            }
            if delete {
                command.arg("--delete");
            }
            if from.is_remote() || to.is_remote() {
                let transport = crate::remote::rsync_transport();
                command.args(["-e", transport.as_str()]);
            }
            let output = command
                .arg(from.trailing())
                .arg(to.trailing())
                .stdin(Stdio::null())
                .stderr(Stdio::piped())
                .output()
                .map_err(|error| format!("не удалось запустить rsync: {error}"))?;
            let text = String::from_utf8_lossy(&output.stdout).into_owned();
            if !output.status.success() {
                let reason = String::from_utf8_lossy(&output.stderr).trim().to_string();
                return Err(if reason.is_empty() {
                    format!("rsync вернул код {:?}", output.status.code())
                } else {
                    reason
                });
            }
            let (mut entries, mut warnings) = parse_rsync_plan(&text);
            // Время приёмника известно только когда оба конца локальные: rsync в
            // `--out-format` mtime цели не печатает, а спрашивать его у второго
            // сервера отдельным запросом — умножать и без того медленный план.
            let newer = match (&from, &to) {
                (Endpoint::Local(source), Endpoint::Local(target)) => {
                    newer_on_receiver(source, target, &entries)
                }
                _ => Vec::new(),
            };
            let truncated = entries.len() > MAX_PLAN_ENTRIES;
            entries.truncate(MAX_PLAN_ENTRIES);
            warnings.extend(check_stderr_rsync(&String::from_utf8_lossy(&output.stderr)));
            let can_apply = can_apply_complete_plan(truncated, &warnings);
            // Предупреждение идём уже после решения о применимости: направление
            // синхронизации выбирает пользователь, и без замен операция теряет
            // смысл. Блокировать применение может только неполный план.
            warnings.extend(newer_files_warning(&newer));
            Ok(summarize_with_apply(
                Engine::Rsync,
                entries,
                truncated,
                warnings,
                can_apply,
            ))
        }
        Engine::Robocopy | Engine::TarPipe => {
            let (Endpoint::Local(from), Endpoint::Local(to)) = (&from, &to) else {
                // Сетевой путь без rsync умеет только tar-поток, а он не даёт
                // надёжного плана. Лучше честно отказать, чем показывать неточное.
                return Err(
                    "для сетевого конца нужен rsync хотя бы на одной стороне: план через tar невозможен"
                        .to_string(),
                );
            };
            if engine == Engine::TarPipe && delete && !caps.rsync_local {
                return Err(
                    "режим «точное зеркало» требует rsync: tar перепишет файлы, но не удалит лишние"
                        .to_string(),
                );
            }
            if !from.is_dir() {
                return Err(format!("источник — не каталог: {}", from.display()));
            }
            if !to.is_dir() {
                return Err(format!(
                    "приёмник — не каталог: {}; создайте его заранее",
                    to.display()
                ));
            }
            let mut warnings = Vec::new();
            let (mut entries, walk_warnings) = plan_by_walk(from, to, delete);
            warnings.extend(walk_warnings);
            // Удаления в tar-плане не показываем: применить их этим движком нельзя.
            if engine == Engine::TarPipe {
                entries.retain(|entry| entry.action != Action::Delete);
            }
            let newer = newer_on_receiver(from, to, &entries);
            let truncated = entries.len() > MAX_PLAN_ENTRIES;
            entries.truncate(MAX_PLAN_ENTRIES);
            let can_apply = can_apply_complete_plan(truncated, &warnings);
            warnings.extend(newer_files_warning(&newer));
            if engine == Engine::TarPipe {
                warnings.push(
                    "tar: файлы перезаписываются целиком, дельты не будет; рядом с источником \
                     нужен свободный объём размером с передачу"
                        .to_string(),
                );
            }
            Ok(summarize_with_apply(
                engine, entries, truncated, warnings, can_apply,
            ))
        }
    }
}

/// Строки stderr rsync, которые надо показать даже при успешном коде.
fn check_stderr_rsync(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && (line.contains("warning") || line.contains("failed")))
        .map(|line| line.to_string())
        .collect()
}

/// Команда плана: вызывается из фронтенда перед показом диалога. Обход дерева и
/// dry-run могут занимать секунды на сетевом диске, поэтому уходим из main thread.
#[tauri::command]
pub async fn sync_plan(
    source: String,
    destination: String,
    delete: bool,
    checksum: bool,
) -> Result<Plan, String> {
    tauri::async_runtime::spawn_blocking(move || {
        build_plan(&source, &destination, delete, checksum)
    })
    .await
    .map_err(|error| format!("План прерван: {error}"))?
}

/// Перемещение с удалённым концом: сначала копирование, затем удаление
/// источника. Удаление помечено зависимым и не запускается после ошибки copy.
pub fn remote_move_commands(task: &Task) -> Option<Vec<ExternalCommand>> {
    let use_rsync = match task {
        Task::Move {
            sources,
            destination,
            ..
        } => {
            let to = Endpoint::parse(destination);
            let froms = sources
                .iter()
                .map(|source| Endpoint::parse(source))
                .collect::<Vec<_>>();
            rsync_available_any(&froms, &to)
        }
        _ => false,
    };
    remote_move_commands_with(task, use_rsync)
}

pub(crate) fn remote_move_commands_with(
    task: &Task,
    use_rsync: bool,
) -> Option<Vec<ExternalCommand>> {
    let Task::Move {
        sources,
        destination,
        overwrite,
        base,
        renamed,
    } = task
    else {
        return None;
    };
    let to = Endpoint::parse(destination);
    let froms = sources
        .iter()
        .map(|source| Endpoint::parse(source))
        .collect::<Vec<_>>();
    if !froms.iter().any(Endpoint::is_remote) && !to.is_remote() {
        return None;
    }
    Some(
        froms
            .iter()
            .flat_map(|from| {
                staged_remote_commands(from, &to, *overwrite, true, use_rsync, base, renamed)
            })
            .collect(),
    )
}

/// Команды копирования с хотя бы одним удалённым концом. Локальные copy/move
/// остаются у платформенного слоя; здесь только нативный OpenSSH scp.
pub fn remote_copy_commands(task: &Task) -> Option<Vec<ExternalCommand>> {
    let use_rsync = match task {
        Task::Copy {
            sources,
            destination,
            ..
        } => {
            let to = Endpoint::parse(destination);
            let froms = sources
                .iter()
                .map(|source| Endpoint::parse(source))
                .collect::<Vec<_>>();
            rsync_available_any(&froms, &to)
        }
        _ => false,
    };
    remote_copy_commands_with(task, use_rsync)
}

pub(crate) fn remote_copy_commands_with(
    task: &Task,
    use_rsync: bool,
) -> Option<Vec<ExternalCommand>> {
    let Task::Copy {
        sources,
        destination,
        overwrite,
        base,
        renamed,
    } = task
    else {
        return None;
    };
    let to = Endpoint::parse(destination);
    if !sources
        .iter()
        .any(|source| Endpoint::parse(source).is_remote())
        && !to.is_remote()
    {
        return None;
    }
    Some(
        sources
            .iter()
            .map(|source| Endpoint::parse(source))
            .flat_map(|from| {
                staged_remote_commands(&from, &to, *overwrite, false, use_rsync, base, renamed)
            })
            .collect(),
    )
}

fn staged_remote_commands(
    from: &Endpoint,
    to: &Endpoint,
    overwrite: bool,
    move_files: bool,
    use_rsync: bool,
    base: &str,
    renamed: &[crate::platform::TransferName],
) -> Vec<ExternalCommand> {
    let destination_path = match to {
        Endpoint::Local(path) => path.to_string_lossy().into_owned(),
        Endpoint::Remote { path, .. } => path.clone(),
    };
    let source_path = match from {
        Endpoint::Local(path) => path.to_string_lossy().into_owned(),
        Endpoint::Remote { path, .. } => path.clone(),
    };
    // Удалённую половину склеивает `join_remote`: `platform::join_path` на
    // Windows даёт `/staging\имя`, и шаг публикации ищет файл, которого средства
    // переноса не создавали (живой прогон G.7 05.12.2026: загрузка на Mac падала
    // со «код возврата 1»).
    let join_remote_path = |root: &str, components: &[String]| -> String {
        components.iter().fold(root.to_string(), |acc, component| {
            crate::remote::join_remote(&acc, component)
        })
    };
    let components = crate::platform::transfer_components(&source_path, base);
    let dirs = &components[..components.len().saturating_sub(1)];
    let staging = crate::platform::staging_path(&destination_path);
    let staged = match to {
        Endpoint::Local(_) => Endpoint::Local(PathBuf::from(&staging)),
        Endpoint::Remote { host, .. } => Endpoint::Remote {
            host: host.clone(),
            path: staging.clone(),
        },
    };
    let prepare = match to {
        // Метка staging уже собрана рядом с каталогом приёмника, поэтому её
        // нельзя ещё и присоединять к этому каталогу: для относительной цели
        // получалось `dst/dst/.filer-stage-*`, и шаг подготовки создавал не тот
        // каталог, в который идёт копирование. Создание остаётся эксклюзивным
        // (`mkdir` без `-p`): осадок прерванной прежней задачи не должен принять
        // чужие файлы как часть новой публикации.
        Endpoint::Local(_) => crate::platform::plan(&Task::Mkdir {
            path: staging.clone(),
        })
        .into_iter()
        .next()
        .expect("локальное создание каталога всегда даёт одну команду"),
        Endpoint::Remote { host, .. } => {
            // Родителя на той стороне может не быть (цель ещё не создана), поэтому
            // его заводим `-p`, а сам staging — обычным `mkdir`: `mkdir -p` при
            // уже существующей папке возвращает успех и молча принимает осадок.
            let parent = crate::platform::parent(&staging);
            crate::remote::ssh_command(
                "Подготовить временный каталог",
                host,
                &format!(
                    "mkdir -p -- {parent} && mkdir -- {staging}",
                    parent = sh_quote(&parent),
                    staging = sh_quote(&staging),
                ),
            )
        }
    };
    // TC 2.3: объект с относительным путём попадает в свою подпапку стэйджинга,
    // поэтому средств переноса касается уже этот каталог, а не корень. На той
    // стороне тот же приёмник — `staging`, а не каталог назначения: иначе копирование
    // обошло бы публикацию и пишет прямо в приёмник.
    let holder = match to {
        Endpoint::Local(_) => crate::platform::join_components(&staging, dirs),
        Endpoint::Remote { .. } => join_remote_path(&staging, dirs),
    };
    let prepare_dirs = if dirs.is_empty() {
        None
    } else {
        Some(match to {
            Endpoint::Local(_) => crate::platform::mkdir_parents("Создать подпапки временного каталога", &holder),
            Endpoint::Remote { host, .. } => crate::remote::ssh_command(
                "Создать подпапки временного каталога",
                host,
                &format!("mkdir -p -- {}", sh_quote(&holder)),
            ),
        })
    };
    let copy_target = match to {
        Endpoint::Local(_) => Endpoint::Local(PathBuf::from(&holder)),
        Endpoint::Remote { host, .. } => Endpoint::Remote {
            host: host.clone(),
            path: holder.clone(),
        },
    };
    let copy = if use_rsync {
        rsync_copy_command(from, &copy_target, true)
    } else {
        scp_copy(from, &copy_target)
    };
    let target_components = crate::platform::target_components(&source_path, base, renamed);
    let staged_path = match &staged {
        Endpoint::Local(path) => {
            crate::platform::join_components(&path.to_string_lossy(), &components)
        }
        Endpoint::Remote { path, .. } => join_remote_path(path, &components),
    };
    let target = match to {
        Endpoint::Local(path) => {
            crate::platform::join_components(&path.to_string_lossy(), &target_components)
        }
        Endpoint::Remote { path, .. } => join_remote_path(path, &target_components),
    };
    let prepare_target_dirs = if dirs.is_empty() {
        None
    } else {
        Some(match to {
            Endpoint::Local(_) => crate::platform::mkdir_parents(
                "Создать подпапки приёмника",
                &crate::platform::parent(&target),
            ),
            Endpoint::Remote { host, .. } => crate::remote::ssh_command(
                "Создать подпапки приёмника",
                host,
                &format!(
                    "mkdir -p -- {}",
                    sh_quote(&crate::platform::parent(&target))
                ),
            ),
        })
        .map(|command| command.after_success())
    };
    let publish = match to {
        Endpoint::Local(_) => crate::platform::internal_publish(&staged_path, &target, overwrite),
        Endpoint::Remote { host, .. } => remote_publish(
            host,
            &staged_path,
            &target,
            overwrite,
            PublishSource::Staging,
        ),
    };
    let mut commands = vec![prepare];
    commands.extend(prepare_dirs);
    commands.push(copy);
    commands.extend(prepare_target_dirs);
    commands.push(publish.after_success());
    if move_files {
        commands.push(
            delete_endpoint(from, "Удалить источник после переноса")
                .after_success()
                .removes_source(),
        );
    }
    commands.push(delete_endpoint(&staged, "Очистить временный путь").always());
    commands
}

/// Чей объект лежит в `$from` при удалённой публикации.
///
/// `trap cleanup EXIT` в скрипте публикации обязан знать, имеет ли он право
/// удалить источник. Для staging это временный путь той же задачи, а для
/// удалённого переименования — файл пользователя, который при любой ранней
/// ошибке (`mkdir`, `ln`, обрыв SSH) должен остаться на месте.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum PublishSource {
    /// Временный объект, созданный этой же задачей: удаление безопасно.
    Staging,
    /// Объект пользователя: ни при одном исходе скрипт не имеет права его стирать.
    User,
}

pub(crate) fn remote_publish(
    host: &str,
    from: &str,
    to: &str,
    overwrite: bool,
    source: PublishSource,
) -> ExternalCommand {
    // Резервную копию приёмника и файл ошибок раньше именовал `$$` — pid того
    // shell-процесса. Две одновременные публикации в один каталог получали бы
    // одинаковые имена: вторая наткнулась бы на чужую копию, а trap первой стёр
    // бы её файлы. Метка задачи уникальна внутри процесса и переживает повторный
    // вызов, но не зависит от состояния удалённой машины.
    let stamp = archive_stamp();
    let script = format!(
        r#"set -e
from={from}
to={to}
overwrite={overwrite}
keep_source={keep_source}
cleanup() {{ if [ "$keep_source" != "true" ]; then rm -rf -- "$from"; fi; if [ -n "${{error:-}}" ]; then rm -f -- "$error"; fi; }}
trap cleanup EXIT HUP INT TERM
if [ "$overwrite" = "false" ]; then
  if [ -d "$from" ] && [ ! -L "$from" ]; then
    mkdir -- "$to"
    if ! cp -a -- "$from"/. "$to"/; then rmdir -- "$to" 2>/dev/null || true; exit 1; fi
    rm -rf -- "$from"
  else
    ln -- "$from" "$to"
    rm -f -- "$from"
  fi
else
  if [ -d "$to" ] && [ ! -L "$to" ]; then
    backup={to}.filer-merge-backup-{stamp}
    error={to}.filer-merge-error-{stamp}
    mv -- "$to" "$backup"
    if ! mv -- "$from" "$to"; then mv -- "$backup" "$to"; exit 1; fi
    cp_status=0
    cp -a -n -- "$backup"/. "$to"/ 2>"$error" || cp_status=$?
    if [ "$cp_status" -gt 1 ] || [ -s "$error" ]; then
      rm -f -- "$error"
      rm -rf -- "$to"
      mv -- "$backup" "$to"
      exit 1
    fi
    rm -f -- "$error"
    rm -rf -- "$backup"
  else
    mv -f -- "$from" "$to"
  fi
fi"#,
        from = sh_quote(from),
        to = sh_quote(to),
        overwrite = if overwrite { "true" } else { "false" },
        stamp = stamp,
        keep_source = if matches!(source, PublishSource::User) {
            "true"
        } else {
            "false"
        },
    );
    crate::remote::ssh_command("Атомарно разместить", host, &script).writes_receiver()
}

fn delete_endpoint(endpoint: &Endpoint, label: &str) -> ExternalCommand {
    match endpoint {
        Endpoint::Local(path) => crate::platform::plan(&Task::Delete {
            paths: vec![path.to_string_lossy().into_owned()],
            permanent: true,
        })
        .into_iter()
        .next()
        .map(|mut command| {
            command.label = label.to_string();
            command
        })
        .expect("локальное удаление всегда даёт одну команду"),
        Endpoint::Remote { host, path } => {
            crate::remote::ssh_command(label, host, &format!("rm -rf -- {}", sh_quote(path)))
        }
    }
}

fn rsync_available_any(sources: &[Endpoint], to: &Endpoint) -> bool {
    if probe("rsync") == Detected::Missing || probe("ssh") == Detected::Missing {
        return false;
    }
    let mut remote = HashMap::new();
    sources
        .iter()
        .any(|from| rsync_available_cached(from, to, &mut remote))
}

fn rsync_available_cached(
    from: &Endpoint,
    to: &Endpoint,
    remote: &mut HashMap<String, bool>,
) -> bool {
    match (from, to) {
        (Endpoint::Remote { host, .. }, Endpoint::Remote { host: to_host, .. })
            if host != to_host =>
        {
            remote_rsync_cached(host, remote) && remote_rsync_cached(to_host, remote)
        }
        (Endpoint::Remote { host, .. }, _) | (_, Endpoint::Remote { host, .. }) => {
            remote_rsync_cached(host, remote)
        }
        _ => false,
    }
}

fn remote_rsync_cached(host: &str, cache: &mut HashMap<String, bool>) -> bool {
    if let Some(value) = cache.get(host) {
        return *value;
    }
    let available = quiet_command("ssh")
        .args(crate::remote::SSH_OPTIONS)
        .arg(host)
        .arg(rsync_probe_script().as_str())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .map(|output| String::from_utf8_lossy(&output.stdout).contains("yes"))
        .unwrap_or(false);
    cache.insert(host.to_string(), available);
    available
}

fn rsync_copy_command(from: &Endpoint, to: &Endpoint, overwrite: bool) -> ExternalCommand {
    let source = rsync_endpoint(from);
    let destination = rsync_endpoint(to);
    let remote_rsync = remote_rsync_path();
    // `--progress` понятен и GNU rsync, и openrsync из macOS (замер 05.12.2026:
    // `--info=progress2` openrsync отвергает с кодом 1). Строки прогресса идут в
    // stdout по `\r`, и планировщик считает по ним байты шага, не дожидаясь сводки.
    let transport = crate::remote::rsync_transport();
    let mut args: Vec<&str> = vec!["-a", "--stats", "--progress", "-e", transport.as_str()];
    if !overwrite {
        args.push("--ignore-existing");
    }
    // Флаг и значение держим рядом: между ними не должно попасть ни `--ignore-existing`,
    // ни адреса — оболочка на той стороне прочитает следующий аргумент как программу.
    args.extend([
        "--rsync-path",
        remote_rsync.as_str(),
        source.as_str(),
        destination.as_str(),
    ]);
    ExternalCommand::new("Скопировать", "rsync", &args)
}

/// Какую команду запускать на другой стороне для серверной половины rsync.
///
/// `rsync -e ssh` поднимает серверную половину через shell sshd, а не через наши
/// скрипты, поэтому без префикса `env PATH=…` та сторона видит только
/// `/usr/bin:/bin:/usr/sbin:/sbin`. На macOS этого хватает (замер: `rsync` →
/// `/usr/bin/rsync`), а вот на хостах, где rsync поставлен пакетом в
/// `/usr/local/bin` или `/opt/homebrew/bin`, серверная половина не нашлась бы.
/// Тот же префикс использует проверка наличия (`rsync_probe_script`), поэтому
/// выбор движка и сама передача видят одну и ту же программу.
fn remote_rsync_path() -> String {
    format!("{} rsync", crate::remote::remote_env_prefix())
}

/// Скрипт проверки «есть ли на хосте rsync» вынесен из запуска ssh: форма строки
/// закрепляется тестом, а не наблюдением за живой сетью.
fn rsync_probe_script() -> String {
    format!(
        "{} command -v rsync >/dev/null 2>&1 && echo yes",
        crate::remote::remote_env_prefix()
    )
}

fn rsync_endpoint(endpoint: &Endpoint) -> String {
    match endpoint {
        Endpoint::Local(path) => rsync_local(path),
        Endpoint::Remote { .. } => endpoint.raw(),
    }
}

fn scp_copy(from: &Endpoint, to: &Endpoint) -> ExternalCommand {
    let mut args = crate::remote::SSH_OPTIONS.to_vec();
    args.extend(["-s", "-r", "-p"]);
    let source = scp_endpoint(from);
    let destination = scp_endpoint(to);
    args.extend([source.as_str(), destination.as_str()]);
    ExternalCommand::new("Скопировать", "scp", &args)
}

fn scp_endpoint(endpoint: &Endpoint) -> String {
    match endpoint {
        Endpoint::Local(path) => path.to_string_lossy().into_owned(),
        Endpoint::Remote { host, path } => format!("{host}:{path}"),
    }
}

/// Команды применения. План уже показан пользователю, поэтому здесь только
/// нативные утилиты и никаких скрытых флагов.
pub fn apply_commands(
    source: &str,
    destination: &str,
    delete: bool,
    engine: Engine,
    checksum: bool,
) -> Vec<ExternalCommand> {
    let from = Endpoint::parse(source);
    let to = Endpoint::parse(destination);
    if sync_paths_overlap(&from, &to) {
        return Vec::new();
    }
    match engine {
        Engine::Rsync => {
            let mut args: Vec<String> =
                vec!["-a".to_string(), "--stats".to_string(), "--progress".to_string()];
            if checksum {
                args.push("-c".to_string());
            }
            if from.is_remote() || to.is_remote() {
                args.extend([
                    "-e".to_string(),
                    crate::remote::rsync_transport(),
                ]);
                // Тот же расширенный PATH, что у предпроверки: план уже выбрал
                // rsync, и серверная половина обязана найти ту же программу.
                args.extend(["--rsync-path".to_string(), remote_rsync_path()]);
            }
            if delete {
                args.push("--delete".to_string());
            }
            args.push(from.trailing());
            args.push(to.trailing());
            vec![ExternalCommand {
                label: "Синхронизировать (rsync)".to_string(),
                program: "rsync".to_string(),
                args,
                success: vec![0],
                report_skipped: false,
                requires_success: false,
                run_on_failure: false,
                // rsync пишет прямо в каталог приёмника: прерванный прогон
                // оставляет уже переданные объекты. Проверено 30.11.2026 на
                // openrsync: недописанных файлов нет — текущий объект живёт в
                // `.имя.XXXXXX` и удаляется вместе с оборванной передачей.
                writes_receiver: true,
                partial_write: true,
                torn_write: false,
                removes_source: false,
            }]
        }
        Engine::Robocopy => {
            let mut args = vec![
                source.to_string(),
                destination.to_string(),
                if delete {
                    "/MIR".to_string()
                } else {
                    "/E".to_string()
                },
                "/R:1".to_string(),
                "/W:1".to_string(),
                "/XJ".to_string(),
                "/COPY:DAT".to_string(),
                "/NP".to_string(),
                "/NDL".to_string(),
                "/NFL".to_string(),
                "/NJH".to_string(),
            ];
            // Имена файлов robocopy печатает только без /NFL, и нам они нужны для
            // журнала: при зеркалировании пользователь видит, что именно ушло.
            if delete {
                args.retain(|arg| arg != "/NFL" && arg != "/NDL");
            }
            vec![ExternalCommand {
                label: "Синхронизировать (Robocopy)".to_string(),
                program: "Robocopy.exe".to_string(),
                args,
                success: vec![0, 1, 2, 3],
                report_skipped: false,
                requires_success: false,
                run_on_failure: false,
                // Robocopy пишет в каталог приёмника по файлам: прерванный прогон
                // оставляет уже скопированные объекты, а текущий файл остаётся
                // недописанным, потому что Robocopy создаёт его по целевому имени
                // без временного файла и переименования. Журнал обязан сказать об
                // этом вместо «код возврата 23».
                writes_receiver: true,
                partial_write: true,
                torn_write: true,
                removes_source: false,
            }]
        }
        Engine::TarPipe => {
            let Endpoint::Local(from) = &from else {
                return Vec::new();
            };
            let tar = tar_program();
            let source = from.to_string_lossy().into_owned();
            // Пайп «tar | tar» через оболочку брать нельзя: cmd.exe съедает
            // кавычки в путях, Windows PowerShell 5.1 портит бинарный поток, а
            // код возврата у конвейера берётся от последней стадии — частичная
            // передача выглядела бы успехом. Поэтому шаги по отдельности.
            // Метка одна на обе половины пути: по отдельности имена локального
            // архива и его копии на приёмнике всё равно описывают одну задачу.
            let stamp = archive_stamp();
            let archive = Path::new(&crate::platform::parent(&source))
                .join(format!(".filer-sync-{stamp}.tar"))
                .to_string_lossy()
                .into_owned();
            let mut commands = vec![ExternalCommand::new(
                "Синхронизировать (tar: архив)",
                &tar,
                &["-cf", &archive, "-C", &source, "."],
            )];
            match &to {
                Endpoint::Local(to) => {
                    let destination = to.to_string_lossy().into_owned();
                    commands.push(
                        ExternalCommand::new(
                            "Синхронизировать (tar: распаковка)",
                            &tar,
                            &["-xf", &archive, "-C", &destination],
                        )
                        // Распаковка создаёт файлы по целевым именам: обрыв
                        // оставляет и уже распакованные объекты, и недописанный
                        // текущий — проверено 30.11.2026 на bsdtar.
                        .torn_write(),
                    );
                    commands.push(
                        delete_endpoint(
                            &Endpoint::Local(PathBuf::from(&archive)),
                            "Очистить временный архив",
                        )
                        .always(),
                    );
                }
                Endpoint::Remote { host, path } => {
                    let staged = remote_sibling(path, &format!(".filer-sync-{stamp}.tar"));
                    let target = format!("{host}:{staged}");
                    let mut args = crate::remote::SSH_OPTIONS.to_vec();
                    args.extend(["-q", archive.as_str(), target.as_str()]);
                    commands.push(ExternalCommand::new(
                        "Синхронизировать (tar: доставка)",
                        "scp",
                        &args,
                    ));
                    // Эти кавычки разбирает оболочка на той стороне ssh, поэтому
                    // они POSIX-одиночные.
                    // Распаковка не чистит архив сама: при ошибке `tar` или отмене
                    // задачи до `rm` временный файл оставался бы рядом с каталогом
                    // назначения, а следующий прогон синхронизации увидел бы его в
                    // списке. Очистка — отдельный шаг, который выполняется и после
                    // ошибки, и после отмены.
                    let script = format!("tar -xf {} -C {}", sh_quote(&staged), sh_quote(path));
                    commands.push(
                        // Тот же блок опций, что у остальных запусков: отдельный
                        // `ExternalCommand::new(…, "ssh", …)` здесь наследовал
                        // политику host-ключа из конфига площадки.
                        crate::remote::ssh_command(
                            "Синхронизировать (tar: распаковка)",
                            host,
                            &script,
                        )
                        // TAR распадается на приёмнике по целевым именам: обрыв
                        // оставляет частично обновлённый каталог и недописанный
                        // файл на середине.
                        .torn_write(),
                    );
                    commands.push(
                        delete_endpoint(
                            &Endpoint::Remote {
                                host: host.clone(),
                                path: staged.clone(),
                            },
                            "Очистить временный архив на приёмнике",
                        )
                        .always(),
                    );
                    commands.push(
                        delete_endpoint(
                            &Endpoint::Local(PathBuf::from(&archive)),
                            "Очистить временный архив",
                        )
                        .always(),
                    );
                }
            }
            for command in commands.iter_mut().skip(1) {
                command.requires_success = true;
            }
            commands
        }
    }
}

/// Куда кладём временный архив на приёмнике: рядом с каталогом назначения, чтобы
/// не зависеть от того, та же ли файловая система у /tmp.
fn remote_sibling(path: &str, name: &str) -> String {
    let directory = path.trim_end_matches('/');
    match directory.rsplit_once('/') {
        Some((_, "")) | None => format!("/{name}"),
        Some((head, _)) => format!("{head}/{name}"),
    }
}

/// Метка временного архива синхронизации. Одного pid мало: все задачи одного
/// процесса делят его, и вторая синхронизация перетирает архив первой до того,
/// как та успеет распаковать. Наносекунды теоретически совпадают на грубых
/// часах, поэтому добавлен счётчик.
fn archive_stamp() -> String {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let sequence = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{}-{nonce}-{sequence}", std::process::id())
}

/// Одиночные кавычки POSIX: их разбирает оболочка на той стороне ssh.
pub(crate) fn sh_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// Оборачивает готовую команду в `ssh host '…'` — для проверок на другой
/// площадке. Кавычки ставим здесь, потому что на той стороне строку разбирает
/// оболочка, а коды успеха остаются у исходной команды.
pub(crate) fn ssh_wrap(host: &str, command: &ExternalCommand) -> ExternalCommand {
    let script = std::iter::once(command.program.as_str())
        .chain(command.args.iter().map(String::as_str))
        .map(sh_quote)
        .collect::<Vec<_>>()
        .join(" ");
    // Та же дополненная PATH, что и в `ssh_command`: завернутая команда ищет
    // программу на другой стороне через shell sshd, а не через терминальный PATH.
    let script = format!("{}{}", crate::remote::remote_path_prelude(), script);
    // Транспортная политика та же, что у прямого запуска: без опций эта команда
    // наследовала бы `StrictHostKeyChecking` из конфига площадки.
    let mut args: Vec<String> = crate::remote::SSH_OPTIONS
        .iter()
        .map(|value| value.to_string())
        .collect();
    args.extend([host.to_string(), script]);
    ExternalCommand {
        label: command.label.clone(),
        program: "ssh".to_string(),
        args,
        success: command.success.clone(),
        report_skipped: command.report_skipped,
        requires_success: command.requires_success,
        run_on_failure: command.run_on_failure,
        writes_receiver: command.writes_receiver,
        partial_write: command.partial_write,
        torn_write: command.torn_write,
        removes_source: command.removes_source,
    }
}

/// Программы с именем `tar` в PATH на Windows — это cygwin-версия из Git, она
/// принимает `D:` за удалённый архив. Системный bsdtar вызывается по полному пути.
fn tar_program() -> String {
    if cfg!(windows) {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        return format!("{root}\\System32\\tar.exe");
    }
    "tar".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn caps(local: bool, remote: bool, ssh: bool) -> Capabilities {
        Capabilities {
            rsync_local: local,
            rsync_remote: remote,
            ssh,
        }
    }

    #[test]
    fn option_like_and_malformed_ssh_hosts_are_not_remote_endpoints() {
        assert!(matches!(
            Endpoint::parse("-oProxyCommand=whoami:/tmp"),
            Endpoint::Local(_)
        ));
        assert!(matches!(
            Endpoint::parse("bad host:/tmp"),
            Endpoint::Local(_)
        ));
        assert!(valid_ssh_host("macmini-files"));
        assert!(valid_ssh_host("alexey@192.168.31.253"));
        assert!(!valid_ssh_host("-host"));
        assert!(!valid_ssh_host("user@-host"));
    }

    #[test]
    fn drive_letter_is_not_a_host() {
        assert_eq!(
            Endpoint::parse("D:\\___Dev\\Filer"),
            Endpoint::Local(PathBuf::from("D:\\___Dev\\Filer"))
        );
        assert_eq!(
            Endpoint::parse("backup:/data/site"),
            Endpoint::Remote {
                host: "backup".to_string(),
                path: "/data/site".to_string()
            }
        );
        assert_eq!(
            Endpoint::parse("a@b.example:/srv/x"),
            Endpoint::Remote {
                host: "a@b.example".to_string(),
                path: "/srv/x".to_string()
            }
        );
    }

    #[test]
    fn rsync_wins_when_available() {
        let local = Endpoint::Local(PathBuf::from("/srv/a"));
        let other = Endpoint::Local(PathBuf::from("/srv/b"));
        assert_eq!(
            choose_engine(&local, &other, &caps(true, false, false)),
            Engine::Rsync
        );
        // Без rsync локальная синхронизация достаётся нативному инструменту
        // площадки: на Windows это Robocopy, на остальных — tar-поток.
        let without_rsync = if cfg!(windows) {
            Engine::Robocopy
        } else {
            Engine::TarPipe
        };
        assert_eq!(
            choose_engine(&local, &other, &caps(false, false, false)),
            without_rsync
        );
    }

    /// Имя архива не должно повторяться между задачами: все задачи живут в одном
    /// процессе, и без уникальной метки вторая синхронизация перетирает архив
    /// первой до её распаковки, а на приёмнике две задачи работают с одним
    /// временным путём.
    #[test]
    fn tar_pipe_archive_names_are_unique_per_task() {
        let first = apply_commands(
            "/tmp/from dir",
            "/tmp/to dir",
            false,
            Engine::TarPipe,
            false,
        );
        let second = apply_commands(
            "/tmp/from dir",
            "/tmp/to dir",
            false,
            Engine::TarPipe,
            false,
        );
        let archive = |commands: &[ExternalCommand]| commands[0].args[1].clone();
        assert_ne!(
            archive(&first),
            archive(&second),
            "две задачи tar-конвейера используют один архив"
        );
        let archive_path = archive(&first);
        assert!(
            first.iter().any(|command| {
                command.run_on_failure
                    && command.label == "Очистить временный архив"
                    // Оболочка площадки прячет путь внутрь аргумента: на Windows
                    // это `Remove-Item -LiteralPath '….tar' -Recurse -Force`,
                    // поэтому проверяем вхождение имени архива, а не конец строки.
                    && command
                        .args
                        .iter()
                        .any(|arg| arg.contains(archive_path.as_str()))
            }),
            "после неудачной распаковки локальный архив остаётся у источника: {first:?}"
        );

        let remote = apply_commands(
            "/tmp/from dir",
            "macmini:/tmp/out dir",
            false,
            Engine::TarPipe,
            false,
        );
        let staged = remote
            .iter()
            .find(|command| command.program == "scp")
            .and_then(|command| command.args.last())
            .unwrap_or_else(|| panic!("нет шага доставки: {remote:?}"))
            .clone();
        let staged = staged
            .split(':')
            .nth(1)
            .expect("scp-адрес приёмника")
            .to_string();
        assert!(
            staged.starts_with("/tmp/.filer-sync-") && staged.ends_with(".tar"),
            "временный архив на приёмнике назван непонятно: {staged}"
        );
        assert_eq!(
            staged.rsplit('/').next().unwrap(),
            archive(&remote).rsplit(['/', '\\']).next().unwrap(),
            "локальный архив и его копия на приёмнике должны называться одинаково"
        );
        let unpack = remote
            .iter()
            .find(|command| command.label.ends_with("распаковка)"))
            .and_then(|command| command.args.last())
            .expect("нет шага распаковки");
        assert!(
            unpack.contains(&sh_quote(&staged)) && !unpack.contains("rm -f"),
            "распаковка должна читать тот же путь, а чистить будет отдельный шаг: {unpack}"
        );
        let cleanups: Vec<&ExternalCommand> = remote
            .iter()
            .filter(|command| command.label.starts_with("Очистить временный архив"))
            .collect();
        assert_eq!(cleanups.len(), 2, "нужны две очистки: {remote:?}");
        for cleanup in cleanups {
            assert!(
                cleanup.run_on_failure,
                "{} должен выполняться и после ошибки, и после отмены",
                cleanup.label
            );
        }
        assert!(
            remote.iter().any(|command| command.program == "ssh"
                && command.run_on_failure
                && command.args.last().is_some_and(|arg| arg.contains(&staged))),
            "временный архив на приёмнике никто не убирает: {remote:?}"
        );
    }

    /// TC 2.3 с относительными путями через SSH: подпапки должны появиться и в
    /// стэйджинге (иначе средств переноса пишут не туда), и в приёмнике (иначе
    /// публикация не найдёт каталог), а имя приёмника строится через `join_remote`.
    #[test]
    fn remote_copy_with_base_stages_and_publishes_the_subpath() {
        let task = crate::platform::Task::Copy {
            sources: vec!["/tmp/a/x.txt".into()],
            destination: "macmini:/srv/out".into(),
            overwrite: false,
            base: "/tmp".into(),
            renamed: vec![],
        };
        let commands = remote_copy_commands_with(&task, false).unwrap();
        assert_eq!(commands.len(), 6, "план с базой: {commands:#?}");
        let labels: Vec<&str> = commands.iter().map(|c| c.label.as_str()).collect();
        assert_eq!(labels[0], "Подготовить временный каталог");
        assert_eq!(labels[1], "Создать подпапки временного каталога");
        assert_eq!(labels[2], "Скопировать");
        assert_eq!(labels[3], "Создать подпапки приёмника");
        assert!(
            labels[4].contains("размест"),
            "публикация ушла с четвёртого шага: {labels:?}"
        );
        assert_eq!(labels[5], "Очистить временный путь");
        assert!(commands[5].run_on_failure, "staging никто не уберёт при отмене");
        let staging = commands[0].args.last().unwrap();
        let holder = &commands[1].args.last().unwrap();
        assert!(
            holder.contains("mkdir -p --") && holder.contains(".filer-stage-") && holder.contains("/a"),
            "временная подпапка не собрана: {holder}"
        );
        let staging_dir = staging
            .split("&& ")
            .find(|part| part.starts_with("mkdir --"))
            .and_then(|part| part.split('\'').nth(1))
            .expect("нет создания временного каталога");
        assert!(
            holder.contains(&format!("{staging_dir}/a")),
            "подпапка стэйджинга вне временного каталога: {holder}"
        );
        assert_eq!(commands[2].program, "scp");
        assert!(
            commands[2].args.last().unwrap().ends_with("/a"),
            "scp должен класть файл в подпапку стэйджинга: {:?}",
            commands[2].args
        );
        assert!(
            commands[3].requires_success && commands[3].args.last().unwrap().contains("/srv/out/a"),
            "каталог приёмника не создан: {:?}",
            commands[3].args
        );
        let publish = commands[4].args.last().unwrap();
        assert!(
            publish.contains(&format!("{staging_dir}/a/x.txt"))
                && publish.contains("/srv/out/a/x.txt")
                && !publish.contains('\\'),
            "публикация идёт не по относительному пути: {publish}"
        );
    }

    /// «Новое имя» (TC 2.2) через SSH: временный путь остаётся с именем
    /// источника — его так кладёт `scp`, — а переименованной оказывается только
    /// цель публикации. Иначе публикация искала бы файл, которого нет.
    #[test]
    fn remote_copy_publishes_the_staged_object_under_a_new_name() {
        let task = crate::platform::Task::Copy {
            sources: vec!["/tmp/a/x.txt".into()],
            destination: "macmini:/srv/out".into(),
            overwrite: false,
            base: "/tmp".into(),
            renamed: vec![crate::platform::TransferName {
                source: "/tmp/a/x.txt".into(),
                name: "new.txt".into(),
            }],
        };
        let commands = remote_copy_commands_with(&task, false).unwrap();
        let staging_dir = commands[0]
            .args
            .last()
            .unwrap()
            .split("&& ")
            .find(|part| part.starts_with("mkdir --"))
            .and_then(|part| part.split('\'').nth(1))
            .expect("нет создания временного каталога");
        let publish = commands[4].args.last().unwrap();
        assert!(
            publish.contains(&format!("from='{staging_dir}/a/x.txt'")),
            "временный объект переименован до публикации: {publish}"
        );
        assert!(
            publish.contains("to='/srv/out/a/new.txt'"),
            "приёмник получает имя источника: {publish}"
        );
        // Подпапка приёмника заводится по каталогу цели, а не по имени файла.
        assert!(
            commands[3].args.last().unwrap().contains("/srv/out/a'"),
            "подпапка приёмника собрана из старого имени: {:?}",
            commands[3].args
        );
        assert!(
            !publish.contains("new.txt/") && !commands[2].args.last().unwrap().contains("new.txt"),
            "переименование ушло в средств переноса: {publish}"
        );
    }

    #[test]
    fn remote_copy_without_rsync_refuses_no_clobber_and_allows_explicit_overwrite() {
        let task = crate::platform::Task::Copy {
            sources: vec!["/tmp/a b.txt".into()],
            destination: "macmini:/tmp/out dir".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        let commands = remote_copy_commands_with(&task, false).unwrap();
        assert_eq!(commands.len(), 4);
        assert_eq!(commands[0].program, "ssh");
        assert_eq!(commands[1].program, "scp");
        assert!(commands[1].args.last().unwrap().contains(".filer-stage-"));
        assert_eq!(commands[2].program, "ssh");
        assert!(commands[2].args.last().unwrap().contains("ln --"));
        assert!(commands[3].run_on_failure);

        let overwrite = crate::platform::Task::Copy {
            sources: vec!["/tmp/a b.txt".into()],
            destination: "macmini:/tmp/out dir".into(),
            overwrite: true,
            base: String::new(),
            renamed: vec![],
        };
        let commands = remote_copy_commands_with(&overwrite, false).unwrap();
        assert_eq!(commands.len(), 4);
        assert_eq!(commands[1].program, "scp");
        assert!(commands[2].args.last().unwrap().contains("mv -f --"));

        let local = crate::platform::Task::Copy {
            sources: vec!["/tmp/a.txt".into()],
            destination: "/tmp/out".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        assert!(remote_copy_commands_with(&local, false).is_none());
    }

    /// Регрессия на живом прогоне G.7 (05.12.2026): загрузка файла на Mac с
    /// Windows обрывалась на шаге «Атомарно разместить» с кодом 1, и объект на
    /// другую сторону не попадал вовсе. Причина — `platform::join_path` на
    /// Windows вставляет `\`, поэтому скрипт публикации читал
    /// `/tmp/.filer-stage-X\a.txt` вместо `/tmp/.filer-stage-X/a.txt`: метка
    /// staging лежит рядом с каталогом приёмника, а не внутри него.
    /// На macOS этот же код ставит правильные разделители сам, так что проверка
    /// — договор, а ловит она только Windows-сборку (#214).
    #[test]
    fn remote_publish_paths_keep_posix_separator() {
        let task = crate::platform::Task::Copy {
            sources: vec!["/tmp/in/a.txt".into()],
            destination: "macmini:/tmp/out".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        let commands = remote_copy_commands_with(&task, false).unwrap();
        let script = commands[2].args.last().unwrap();
        assert!(
            !script.contains('\\'),
            "в удалённом скрипте появился Windows-разделитель: {script}"
        );
        assert!(
            script.contains("to='/tmp/out/a.txt'"),
            "целевое имя собрано неверно: {script}"
        );
        assert!(
            script.contains("from='/tmp/.filer-stage-") && script.contains("/a.txt'"),
            "staging и его содержимое склеены не через `/`: {script}"
        );
    }

    #[test]
    fn remote_copy_prefers_rsync_with_no_clobber_policy() {
        let task = crate::platform::Task::Copy {
            sources: vec!["/tmp/a b.txt".into()],
            destination: "macmini:/tmp/out dir".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        let commands = remote_copy_commands_with(&task, true).unwrap();
        assert_eq!(commands[1].program, "rsync");
        assert_eq!(commands[1].args[0], "-a");
        assert_eq!(commands[1].args[1], "--stats");
        // Живой прогресс шага (TC 2.8): флаг стоит до адресов, чтобы оболочка на
        // той стороне не прочитала его как программу.
        assert_eq!(commands[1].args[2], "--progress");
        assert_eq!(commands[1].args[3], "-e");
        // Транспорт rsync — тот же `ssh` с тем же блоком опций, иначе передача
        // проверяет host-ключ по конфигу площадки, а листинг — по нашему.
        assert_eq!(commands[1].args[4], crate::remote::rsync_transport());
        assert!(
            commands[1].args[4].starts_with("ssh -o BatchMode=yes"),
            "{}",
            commands[1].args[4]
        );
        assert!(
            commands[1].args[4].contains("StrictHostKeyChecking=yes"),
            "{}",
            commands[1].args[4]
        );
        assert!(!commands[1].args.contains(&"--ignore-existing".to_string()));
        assert!(commands[1].args.last().unwrap().contains(".filer-stage-"));
        assert_eq!(commands[2].program, "ssh");
        let overwrite = crate::platform::Task::Copy {
            sources: vec!["/tmp/a b.txt".into()],
            destination: "macmini:/tmp/out dir".into(),
            overwrite: true,
            base: String::new(),
            renamed: vec![],
        };
        let commands = remote_copy_commands_with(&overwrite, true).unwrap();
        assert!(!commands[0].args.contains(&"--ignore-existing".to_string()));
    }

    #[test]
    fn remote_move_deletes_source_only_after_successful_copy() {
        let upload = crate::platform::Task::Move {
            sources: vec!["/tmp/a.txt".into()],
            destination: "macmini:/tmp/out".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        let commands = remote_move_commands_with(&upload, true).unwrap();
        assert_eq!(commands.len(), 5);
        assert_eq!(commands[1].program, "rsync");
        assert!(!commands[1]
            .args
            .contains(&"--remove-source-files".to_string()));
        assert_eq!(commands[2].program, "ssh");
        assert_eq!(commands[3].label, "Удалить источник после переноса");
        assert!(commands[3].requires_success);
        assert!(commands[4].run_on_failure);

        let download = crate::platform::Task::Move {
            sources: vec!["macmini:/tmp/a.txt".into()],
            destination: "/tmp/out".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        let commands = remote_move_commands_with(&download, true).unwrap();
        assert_eq!(commands.len(), 5);
        assert_eq!(commands[2].args[0], crate::publish::PUBLISH_FLAG);
        assert_eq!(commands[3].program, "ssh");
        assert!(commands[3].args.last().unwrap().contains("rm -rf --"));
        assert!(commands[3].requires_success);
        assert!(commands[4].run_on_failure);

        let overwrite = crate::platform::Task::Move {
            sources: vec!["/tmp/a.txt".into()],
            destination: "macmini:/tmp/out".into(),
            overwrite: true,
            base: String::new(),
            renamed: vec![],
        };
        let commands = remote_move_commands_with(&overwrite, false).unwrap();
        assert_eq!(commands.len(), 5);
        assert_eq!(commands[1].program, "scp");
        assert_eq!(commands[3].label, "Удалить источник после переноса");
        assert!(commands[3].requires_success);
    }

    /// Регрессия на подготовку staging-каталога сетевой передачи.
    ///
    /// Раньше путь метки присоединялся к каталогу приёмника (`destination.join
    /// (staging)`). Для абсолютного пути это работало только потому, что `join`
    /// с абсолютным аргументом заменяет его целиком; для относительного
    /// приёмника готовился `dst/dst/.filer-stage-*`, тогда как копирование шло в
    /// `dst/.filer-stage-*`. Шаг подготовки молча создавал лишний каталог, а
    /// целевой оставался неподготовленным.
    #[test]
    fn staging_is_prepared_exactly_where_the_transfer_writes() {
        fn prepared(destination: &str) -> (String, String) {
            let commands = remote_copy_commands_with(
                &crate::platform::Task::Copy {
                    sources: vec!["macmini:/tmp/a.txt".into()],
                    destination: destination.into(),
                    overwrite: true,
                    base: String::new(),
                    renamed: vec![],
                },
                true,
            )
            .expect("источник удалённый — план строится");
            // Путь метки видно из команды копирования: это её последний аргумент.
            let copy = commands
                .iter()
                .find(|command| command.label == "Скопировать")
                .expect("в плане нет шага копирования");
            let staging = copy.args.last().unwrap().replace('\\', "/");
            let prepare = commands
                .iter()
                .find(|command| {
                    command.program == "mkdir"
                        || command.args.iter().any(|arg| arg.contains("New-Item"))
                })
                .expect("в плане нет шага подготовки staging");
            // Какой путь реально создаётся видно по токену с меткой: на POSIX это
            // отдельный аргумент, в PowerShell — строка в одинарных кавычках.
            let created = prepare
                .args
                .iter()
                .flat_map(|arg| arg.split(['\'', '"', ' ']))
                .map(|token| token.replace('\\', "/"))
                .find(|token| token.contains(".filer-stage-"))
                .expect("шаг подготовки не называет путь метки");
            (staging, created)
        }

        let (staging, created) = prepared("/tmp/out");
        assert!(
            staging.starts_with("/tmp/.filer-stage-"),
            "метка ушла из каталога приёмника: {staging}"
        );
        assert_eq!(created, staging, "подготовлен не тот путь");

        let (staging, created) = prepared("out");
        assert!(
            staging.starts_with("out/.filer-stage-"),
            "относительный приёмник потерял метку: {staging}"
        );
        // Удвоение префикса (`out/out/.filer-stage-*`) раньше проходило
        // незамеченным: подготовка создавала пустой каталог, копирование — свой.
        assert_eq!(created, staging, "путь подготовлен не там, куда идёт копия");
    }

    /// Удалённый staging создаётся эксклюзивно: `mkdir -p` на уже существующей
    /// папке возвращает успех, и передача попала бы в осадок прерванной прежней
    /// задачи, опубликовав его содержимое как своё.
    #[test]
    fn remote_staging_creation_refuses_an_occupied_path() {
        let commands = remote_copy_commands_with(
            &crate::platform::Task::Copy {
                sources: vec!["/tmp/a.txt".into()],
                destination: "macmini:/tmp/out dir".into(),
                overwrite: true,
                base: String::new(),
                renamed: vec![],
            },
            true,
        )
        .expect("приёмник удалённый — план строится");
        let prepare = &commands[0];
        assert_eq!(prepare.program, "ssh");
        let script = prepare.args.last().unwrap();
        assert!(
            script.contains(r#"mkdir -p -- '/tmp' && mkdir -- '/tmp/.filer-stage-"#),
            "родитель и метка создаются не раздельно: {script}"
        );
        assert!(
            !script.contains("mkdir -p -- '/tmp/.filer-stage-"),
            "сама метка создаётся неэксклюзивно: {script}"
        );
    }

    #[test]
    fn remote_rsync_probe_and_transfer_ask_for_the_same_program() {
        let probe = rsync_probe_script();
        assert!(
            probe.starts_with(&format!(
                "env PATH=\"${{PATH:-/usr/bin:/bin}}:{}\"",
                crate::remote::REMOTE_EXTRA_PATH
            )),
            "{probe}"
        );
        assert!(
            probe.ends_with(" command -v rsync >/dev/null 2>&1 && echo yes"),
            "{probe}"
        );

        let copy = rsync_copy_command(
            &Endpoint::Local(PathBuf::from("/tmp/a")),
            &Endpoint::Remote {
                host: "macmini".into(),
                path: "/tmp/out".into(),
            },
            true,
        );
        let at = copy
            .args
            .iter()
            .position(|arg| arg == "--rsync-path")
            .expect("план по ssh обязан назвать удалённую программу rsync");
        assert_eq!(copy.args[at + 1], remote_rsync_path());
        // Флаг и значение стоят рядом: иначе следующий аргумент оболочка той
        // стороны примет за программу, а адрес источника уедет в режимы rsync.
        assert!(
            copy.args[at - 1].starts_with("ssh -o "),
            "-e обязан нести наш транспорт: {:?}",
            copy.args[at - 1]
        );
        assert_eq!(copy.args[at + 2], "/tmp/a");
        assert_eq!(copy.args.last().unwrap(), "macmini:/tmp/out");

        let no_clobber = rsync_copy_command(
            &Endpoint::Local(PathBuf::from("/tmp/a")),
            &Endpoint::Remote {
                host: "macmini".into(),
                path: "/tmp/out".into(),
            },
            false,
        );
        let at = no_clobber
            .args
            .iter()
            .position(|arg| arg == "--rsync-path")
            .expect("--ignore-existing не сдвигает флаг пути");
        assert_eq!(no_clobber.args[at + 1], remote_rsync_path());
        assert!(no_clobber.args.contains(&"--ignore-existing".to_string()));

        let applied = apply_commands("host:/srv/src", "/srv/dst", true, Engine::Rsync, false);
        let at = applied[0]
            .args
            .iter()
            .position(|arg| arg == "--rsync-path")
            .expect("применение rsync по ssh тоже задаёт удалённую программу");
        assert_eq!(applied[0].args[at + 1], remote_rsync_path());
        // Пара на одном хосте идёт без флага: другой стороны у передачи нет.
        let local = apply_commands("/srv/src", "/srv/dst", true, Engine::Rsync, false);
        assert!(
            !local[0].args.contains(&"--rsync-path".to_string()),
            "{:?}",
            local[0].args
        );
    }

    /// Транспортная политика обязана дойти до каждой площадки: `scp` в отличие от
    /// `rsync` не получает `-e`, и снятие блока опций у него молча возвращает
    /// наследование `StrictHostKeyChecking` из конфига пользователя.
    #[test]
    fn scp_and_rsync_carry_the_same_transport_policy() {
        let options = crate::remote::SSH_OPTIONS;
        let copy = scp_copy(
            &Endpoint::Remote {
                host: "macmini".into(),
                path: "/tmp/in".into(),
            },
            &Endpoint::Local(PathBuf::from("/tmp/out")),
        );
        assert_eq!(&copy.args[..options.len()], options);
        assert_eq!(
            copy.args[options.len()..options.len() + 3].join(" "),
            "-s -r -p"
        );
        assert_eq!(copy.args.last().unwrap(), "/tmp/out");
        assert_eq!(&copy.args[copy.args.len() - 2], "macmini:/tmp/in");

        let rsync = rsync_copy_command(
            &Endpoint::Remote {
                host: "macmini".into(),
                path: "/tmp/in".into(),
            },
            &Endpoint::Local(PathBuf::from("/tmp/out")),
            true,
        );
        let transport = rsync
            .args
            .iter()
            .find(|arg| arg.starts_with("ssh -o "))
            .expect("rsync обязан ехать нашим транспортом");
        assert_eq!(transport, &crate::remote::rsync_transport());
        for pair in options.chunks(2) {
            assert!(transport.contains(&format!("{} {}", pair[0], pair[1])), "{transport}");
        }
        // Адрес источника — до приёмника: перестановка поменяла бы направление.
        assert_eq!(rsync.args.first().unwrap(), "-a");
        assert_eq!(&rsync.args[rsync.args.len() - 2], "macmini:/tmp/in");
        assert_eq!(rsync.args.last().unwrap(), "/tmp/out");

        // План целиком: у каждой площадки с удалённой стороной транспорт обязан
        // остаться нашим. `scp` и `ssh` несут блок опций первыми аргументами,
        // `rsync` — той же строкой внутри `-e`. Tar-пайп строится только с
        // локальным источником (#340), поэтому комбинации перечислены явно.
        let copy_task = |source: &str, destination: &str| crate::platform::Task::Copy {
            sources: vec![source.to_string()],
            destination: destination.to_string(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        let mut plans: Vec<(&str, Vec<ExternalCommand>)> = Vec::new();
        for (label, from, to, engine) in [
            ("rsync ↓", "macmini:/tmp/in", "/tmp/out", Engine::Rsync),
            ("rsync ↑", "/tmp/in", "macmini:/tmp/out", Engine::Rsync),
            ("tar ↑", "/tmp/in", "macmini:/tmp/out", Engine::TarPipe),
            ("robocopy", "/tmp/in", "macmini:/tmp/out", Engine::Robocopy),
        ] {
            plans.push((label, apply_commands(from, to, false, engine, false)));
        }
        for (label, use_rsync) in [("копия rsync", true), ("копия tar", false)] {
            let task = copy_task("macmini:/tmp/a.txt", "/tmp/out/a.txt");
            plans.push((
                label,
                remote_copy_commands_with(&task, use_rsync).expect("план копии собран"),
            ));
        }
        for (label, plan) in &plans {
            assert!(!plan.is_empty(), "{label}: шагов нет");
            for command in plan {
                let name = command
                    .program
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                match name.strip_suffix(".exe").unwrap_or(&name) {
                    "scp" | "ssh" => assert_eq!(
                        &command.args[..options.len()],
                        options,
                        "{} потерял блок опций: {:?}",
                        command.label,
                        command.args
                    ),
                    "rsync" => assert!(
                        command.args.iter().any(|arg| arg.starts_with("ssh -o ")),
                        "{} едет чужим транспортом: {:?}",
                        command.label,
                        command.args
                    ),
                    _ => {}
                }
            }
        }
    }

    #[test]
    fn ssh_wrap_carries_the_same_path_prelude_as_scripts() {
        let wrapped = ssh_wrap("host", &ExternalCommand::new("Проверить", "du", &["-h", "/srv"]));
        // Блок опций стоит до адреса: всё, что после хоста, та сторона читает
        // как команду.
        let options = crate::remote::SSH_OPTIONS.len();
        assert_eq!(wrapped.args.len(), options + 2);
        assert_eq!(&wrapped.args[..options], crate::remote::SSH_OPTIONS);
        assert_eq!(wrapped.args[options], "host");
        assert!(
            wrapped.args[options + 1].starts_with("PATH=\"${PATH:-/usr/bin:/bin}:"),
            "{}",
            wrapped.args[options + 1]
        );
        assert!(
            wrapped.args[options + 1].ends_with("'du' '-h' '/srv'"),
            "{}",
            wrapped.args[options + 1]
        );
    }

    #[test]
    fn remote_publish_treats_only_bsd_no_clobber_success_codes_without_stderr_as_success() {
        let script = remote_publish(
            "macmini",
            "/tmp/a b/from",
            "/tmp/out dir/to",
            true,
            PublishSource::Staging,
        )
        .args
        .last()
        .unwrap()
        .clone();
        assert!(script.contains("cp_status=0"));
        assert!(script.contains(r#"cp -a -n -- "$backup"/. "$to"/ 2>"$error" || cp_status=$?"#));
        assert!(script.contains(r#"if [ "$cp_status" -gt 1 ] || [ -s "$error" ]; then"#));
    }

    /// Регрессия на коллизию имён: `$$` — это pid shell-процесса на той стороне,
    /// и две одновременные публикации в один приёмник получали бы одинаковые
    /// резервную копию и файл ошибок. Чужой trap стёр бы их посреди операции.
    #[test]
    fn remote_publish_temp_names_are_unique_per_call() {
        fn names() -> (String, String) {
            let script = remote_publish(
                "macmini",
                "/tmp/stage/x.txt",
                "/tmp/to/x.txt",
                true,
                PublishSource::Staging,
            )
            .args
            .last()
            .unwrap()
            .clone();
            let line = |prefix: &str| {
                script
                    .lines()
                    .find(|entry| entry.trim_start().starts_with(prefix))
                    .unwrap_or_else(|| panic!("скрипт не объявляет {prefix}"))
                    .trim()
                    .to_owned()
            };
            assert!(
                !script.contains("$$"),
                "pid shell-процесса вернулся в имена"
            );
            (line("backup="), line("error="))
        }

        let (first_backup, first_error) = names();
        let (second_backup, second_error) = names();
        // Префиксы не меняем: по ним стартовый осмотр находит осадок после
        // жёсткого завершения задачи.
        assert!(first_backup.starts_with(r#"backup='/tmp/to/x.txt'.filer-merge-backup-"#));
        assert!(first_error.starts_with(r#"error='/tmp/to/x.txt'.filer-merge-error-"#));
        assert_ne!(first_backup, second_backup);
        assert_ne!(first_error, second_error);
    }

    #[test]
    fn remote_no_clobber_directory_does_not_delete_a_partially_filled_target() {
        let script = remote_publish(
            "macmini",
            "/tmp/from",
            "/tmp/to",
            false,
            PublishSource::Staging,
        )
        .args
        .last()
        .unwrap()
        .clone();
        assert!(script.contains(r#"mkdir -- "$to""#));
        assert!(script.contains(r#"rmdir -- "$to" 2>/dev/null || true"#));
        assert!(!script.contains(r#"rm -rf -- "$to"; exit 1"#));
    }

    /// Регрессия на trap: раньше скрипт публикации всегда стирал `$from`, и при
    /// удалённом переименовании это был файл пользователя — ошибка `mkdir` или
    /// `ln` из-за занятого имени уничтожала источник.
    #[test]
    fn remote_publish_never_deletes_a_user_source_on_failure() {
        let staging = remote_publish(
            "macmini",
            "/tmp/stage/x.txt",
            "/tmp/to/x.txt",
            false,
            PublishSource::Staging,
        )
        .args
        .last()
        .unwrap()
        .clone();
        let user = remote_publish(
            "macmini",
            "/tmp/to/x.txt",
            "/tmp/to/y.txt",
            false,
            PublishSource::User,
        )
        .args
        .last()
        .unwrap()
        .clone();
        assert!(staging.contains(r#"keep_source=false"#));
        assert!(user.contains(r#"keep_source=true"#));
        assert!(user.contains(r#"if [ "$keep_source" != "true" ]; then rm -rf -- "$from"; fi"#));
    }

    #[test]
    #[ignore = "нужен установленный rsync"]
    fn checksum_plan_detects_same_size_and_mtime_with_different_content() {
        use std::fs::{FileTimes, OpenOptions};
        use std::time::Duration;

        let root = crate::test_sandbox("sync-checksum");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("a.txt"), b"old").unwrap();
        fs::write(destination.join("a.txt"), b"new").unwrap();
        let modified = std::time::UNIX_EPOCH + Duration::from_secs(1_577_836_800);
        for path in [source.join("a.txt"), destination.join("a.txt")] {
            OpenOptions::new()
                .write(true)
                .open(path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(modified))
                .unwrap();
        }

        let quick = build_plan(
            &source.to_string_lossy(),
            &destination.to_string_lossy(),
            false,
            false,
        )
        .unwrap();
        assert_eq!(quick.updated, 0);
        let checksum = build_plan(
            &source.to_string_lossy(),
            &destination.to_string_lossy(),
            false,
            true,
        )
        .unwrap();
        assert_eq!(checksum.updated, 1);
        apply(&apply_commands(
            &source.to_string_lossy(),
            &destination.to_string_lossy(),
            false,
            checksum.engine,
            true,
        ));
        assert_eq!(fs::read(destination.join("a.txt")).unwrap(), b"old");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn remote_without_rsync_falls_back_to_tar() {
        let local = Endpoint::Local(PathBuf::from("/srv/a"));
        let remote = Endpoint::Remote {
            host: "h".to_string(),
            path: "/srv/b".to_string(),
        };
        assert_eq!(
            choose_engine(&local, &remote, &caps(true, true, true)),
            Engine::Rsync
        );
        assert_eq!(
            choose_engine(&local, &remote, &caps(true, false, true)),
            Engine::TarPipe
        );
        // Без ssh удалённый конец вообще недоступен — движок выбираем тот же,
        // но применение упрётся в ошибку ssh, а не в молчаливый пропуск.
        assert_eq!(
            choose_engine(&local, &remote, &caps(true, false, false)),
            Engine::TarPipe
        );
    }

    /// openrsync на macOS пишет удаления без `--out-format`: одна строка с
    /// префиксом. Молча относить её к предупреждениям нельзя — план выглядел бы
    /// пустым при трёх готовящихся удалениях.
    #[test]
    fn deleting_lines_without_the_format_still_count() {
        let (entries, warnings) =
            parse_rsync_plan("*deleting sub/c.txt\n*deleting sub/\n<f+++++++++ a.txt|4|a.txt\n");
        assert_eq!(
            entries.iter().map(|entry| entry.action).collect::<Vec<_>>(),
            vec![Action::Delete, Action::Delete, Action::Add]
        );
        assert_eq!(entries[0].path, "sub/c.txt");
        assert!(entries[1].is_dir);
        assert!(warnings.is_empty());
    }

    #[test]
    fn itemize_codes_split_into_actions() {
        let output = "*deleting only-on-server.txt|0|only-on-server.txt\n\
                       <f+++++++++ f00000.txt|1024|f00000.txt\n\
                       <f.st...... f00001.txt|2048|f00001.txt\n\
                       cd+++++++++ sub|0|sub/\n\
                       .d..t...... keep|0|keep/\n";
        let (entries, warnings) = parse_rsync_plan(output);
        let actions: Vec<Action> = entries.iter().map(|entry| entry.action).collect();
        assert_eq!(
            actions,
            vec![Action::Delete, Action::Add, Action::Update, Action::Add]
        );
        assert!(warnings.is_empty());
        assert_eq!(entries[1].size, Some(1024));
        assert!(entries[3].is_dir);
    }

    #[cfg(unix)]
    #[test]
    fn walk_reports_non_utf8_names_as_incomplete() {
        use std::ffi::OsString;
        use std::os::unix::ffi::OsStringExt;

        let root = crate::test_sandbox("sync-non-utf8");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let name = OsString::from_vec(b"bad-\xff".to_vec());
        let path = root.join(&name);
        // macOS/APFS может отказать в создании такого имени ещё до обхода дерева.
        if fs::write(&path, b"x").is_err() {
            assert!(!path.exists(), "ОС создала файл, но вернула ошибку");
            fs::remove_dir_all(&root).unwrap();
            return;
        }
        let mut warnings = Vec::new();
        let items = walk(&root, &mut warnings);
        assert!(items.is_empty());
        assert!(warnings.iter().any(|warning| warning.contains("UTF-8")));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn incomplete_walk_cannot_be_applied() {
        let missing = crate::test_sandbox("sync-missing-root").join("missing");
        let mut warnings = Vec::new();
        let _ = walk(&missing, &mut warnings);
        assert!(!warnings.is_empty());
        let plan = summarize_with_apply(Engine::Robocopy, Vec::new(), false, warnings, false);
        assert!(!plan.can_apply);
    }

    #[test]
    fn complete_plan_policy_blocks_warnings_and_truncation() {
        assert!(can_apply_complete_plan(false, &[]));
        assert!(!can_apply_complete_plan(true, &[]));
        assert!(!can_apply_complete_plan(false, &["vanished".to_string()]));
    }

    #[test]
    fn plan_walk_marks_new_and_changed_files() {
        let root = crate::test_sandbox("sync-plan");
        let from = root.join("src");
        let to = root.join("dst");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&from).unwrap();
        fs::create_dir_all(&to).unwrap();
        fs::write(from.join("new.txt"), b"123").unwrap();
        fs::write(from.join("same.txt"), b"same").unwrap();
        fs::write(to.join("same.txt"), b"same").unwrap();
        fs::write(to.join("only-dst.txt"), b"x").unwrap();

        let mut warnings = Vec::new();
        let entries = {
            let (mut entries, extra_warnings) = plan_by_walk(&from, &to, false);
            warnings.extend(extra_warnings);
            entries.sort_by(|a, b| a.path.cmp(&b.path));
            entries
        };
        let pairs: Vec<(String, Action)> = entries
            .iter()
            .map(|entry| (entry.path.clone(), entry.action))
            .collect();
        assert!(warnings.is_empty(), "предупреждения: {warnings:?}");
        assert_eq!(
            pairs,
            vec![
                ("new.txt".to_string(), Action::Add),
                ("only-dst.txt".to_string(), Action::Extra),
            ]
        );

        let (mirror, _) = plan_by_walk(&from, &to, true);
        assert!(mirror
            .iter()
            .any(|entry| entry.action == Action::Delete && entry.path == "only-dst.txt"));

        fs::write(from.join("same.txt"), b"different").unwrap();
        let (changed, _) = plan_by_walk(&from, &to, false);
        assert!(changed
            .iter()
            .any(|entry| entry.action == Action::Update && entry.path == "same.txt"));
        let _ = fs::remove_dir_all(&root);
    }

    /// Больше половины работы этого сценария — сами файлы, поэтому проверка
    /// пишется в песочнице проекта, а не на фикстурах.
    #[test]
    fn newer_receiver_files_are_named_before_overwrite() {
        use std::fs::{FileTimes, OpenOptions};
        use std::time::{Duration, SystemTime, UNIX_EPOCH as EPOCH};

        let root = crate::test_sandbox("sync-newer");
        let _ = fs::remove_dir_all(&root);
        let from = root.join("src");
        let to = root.join("dst");
        fs::create_dir_all(&from).unwrap();
        fs::create_dir_all(&to).unwrap();

        let older = EPOCH + Duration::from_secs(1_577_836_800);
        let newer = older + Duration::from_secs(86_400);
        let put = |dir: &Path, name: &str, len: usize, time: SystemTime| {
            let path = dir.join(name);
            fs::write(&path, vec![b'x'; len]).unwrap();
            OpenOptions::new()
                .write(true)
                .open(&path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(time))
                .unwrap();
        };
        // `lossy.txt` приёмник хранит новее — именно здесь синхронизация теряет
        // свежие данные. `source-wins.txt` новее с исходной стороны, а
        // `same-time.txt` различается только размером: ни там, ни там конфликта нет.
        for (name, source_len, target_len, source_time, target_time) in [
            ("lossy.txt", 3usize, 5usize, older, newer),
            ("source-wins.txt", 5, 3, newer, older),
            ("same-time.txt", 3, 9, older, older),
        ] {
            put(&from, name, source_len, source_time);
            put(&to, name, target_len, target_time);
        }

        let (entries, warnings) = plan_by_walk(&from, &to, false);
        assert!(warnings.is_empty(), "предупреждения: {warnings:?}");
        assert_eq!(
            entries
                .iter()
                .filter(|e| e.action == Action::Update)
                .count(),
            3,
            "план должен считать все три файла изменяемыми: {entries:?}"
        );
        assert_eq!(
            newer_on_receiver(&from, &to, &entries),
            vec!["lossy.txt".to_string()]
        );
        let text = newer_files_warning(&newer_on_receiver(&from, &to, &entries)).unwrap();
        assert!(
            text.contains("lossy.txt") && text.contains("более старыми копиями"),
            "{text}"
        );
        assert!(newer_files_warning(&[]).is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn newer_warning_hides_names_beyond_the_first_four() {
        let paths: Vec<String> = (1..=6).map(|index| format!("f{index}.txt")).collect();
        let text = newer_files_warning(&paths).unwrap();
        assert!(
            text.contains("f1.txt, f2.txt, f3.txt, f4.txt, и ещё 2"),
            "{text}"
        );
        assert!(!text.contains("f5.txt"), "{text}");
        let single = newer_files_warning(&["only.txt".to_string()]).unwrap();
        assert!(
            single.contains("only.txt") && !single.contains("и ещё"),
            "{single}"
        );
    }

    #[test]
    #[ignore = "нужен установленный rsync"]
    fn local_plan_surfaces_newer_receiver_files_through_the_engine() {
        use std::fs::{FileTimes, OpenOptions};
        use std::time::{Duration, UNIX_EPOCH};

        let root = crate::test_sandbox("sync-newer-plan");
        let _ = fs::remove_dir_all(&root);
        let from = root.join("src");
        let to = root.join("dst");
        fs::create_dir_all(&from).unwrap();
        fs::create_dir_all(&to).unwrap();
        let older = UNIX_EPOCH + Duration::from_secs(1_577_836_800);
        for (name, len, time) in [
            ("keep.txt", 5usize, older + Duration::from_secs(86_400)),
            ("plain.txt", 7, older),
        ] {
            let path = to.join(name);
            fs::write(&path, vec![b'd'; len]).unwrap();
            OpenOptions::new()
                .write(true)
                .open(&path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(time))
                .unwrap();
            let source = from.join(name);
            fs::write(&source, vec![b's'; len + 1]).unwrap();
            OpenOptions::new()
                .write(true)
                .open(&source)
                .unwrap()
                .set_times(FileTimes::new().set_modified(older))
                .unwrap();
        }

        let plan =
            build_plan(&from.to_string_lossy(), &to.to_string_lossy(), false, false).unwrap();
        let warning = plan
            .warnings
            .iter()
            .find(|warning| warning.contains("новее источника"))
            .expect("план обязан назвать перезаписанные свежие файлы");
        assert!(warning.contains("keep.txt"), "{warning}");
        assert!(plan.can_apply, "предупреждение не блокирует применение");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn drive_paths_are_not_hosts_for_rsync() {
        // Без этого rsync из Git для Windows отвечает «both remote» на локальную пару путей.
        let drive = Endpoint::parse("/mnt/d/a/b");
        assert_eq!(drive.trailing(), "/mnt/d/a/b/");
        if cfg!(windows) {
            assert_eq!(Endpoint::parse(r"D:\a\b").trailing(), "/d/a/b/");
            assert_eq!(
                Endpoint::parse(r"\\server\share\a").trailing(),
                "//server/share/a/"
            );
            assert_eq!(Endpoint::parse("D:\\").trailing(), "/d/");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_tar_pipe_uses_system_tar() {
        let local = Endpoint::parse("D:\\___Dev\\src");
        let remote = Endpoint::parse("host:/srv/dst");
        assert_eq!(local.trailing(), "/d/___Dev/src/");
        assert_eq!(remote.trailing(), "host:/srv/dst/");
        let commands = apply_commands(
            "host:/srv/src",
            "host:/srv/dst",
            false,
            Engine::TarPipe,
            false,
        );
        assert!(
            commands.is_empty(),
            "tar-пайп между двумя серверами не строится"
        );
        let local_pipe = apply_commands("D:\\a", "D:\\b", false, Engine::TarPipe, false);
        assert!(
            local_pipe
                .iter()
                .take(2)
                .all(|command| command.program.ends_with(r"\System32\tar.exe")),
            "обе половины передачи должны звать bsdtar по полному пути: {local_pipe:?}"
        );
        assert!(
            local_pipe
                .iter()
                .all(|command| !command.args.iter().any(|arg| arg.contains(" | "))),
            "конвейер через оболочку собирать нельзя: {local_pipe:?}"
        );
        assert!(!local_pipe[0].requires_success);
        assert!(local_pipe
            .iter()
            .skip(1)
            .all(|command| command.requires_success));
    }

    #[test]
    fn sync_rejects_equal_and_nested_paths() {
        let root = crate::test_sandbox("sync-overlap");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let nested = source.join("nested");
        fs::create_dir_all(&nested).unwrap();
        let error = build_plan(
            &source.to_string_lossy(),
            &nested.to_string_lossy(),
            true,
            false,
        )
        .unwrap_err();
        assert!(error.contains("вложенными"));
        assert!(apply_commands(
            &source.to_string_lossy(),
            &nested.to_string_lossy(),
            true,
            Engine::Rsync,
            false,
        )
        .is_empty());
        let missing_nested = source.join("absent/../nested");
        assert!(build_plan(
            &source.to_string_lossy(),
            &missing_nested.to_string_lossy(),
            true,
            false,
        )
        .is_err());
        assert!(sync_paths_overlap(
            &Endpoint::parse("host:/srv/src/../src/out"),
            &Endpoint::parse("host:/srv/src"),
        ));
        assert!(sync_paths_overlap(
            &Endpoint::parse("host:/srv//src/out"),
            &Endpoint::parse("host:/srv/src"),
        ));
        assert!(sync_paths_overlap(
            &Endpoint::parse("host:/srv/src"),
            &Endpoint::parse("host:/srv/src/out"),
        ));
        assert!(sync_paths_overlap(
            &Endpoint::parse("host:/srv/src/out"),
            &Endpoint::parse("host:/srv/src"),
        ));
        assert!(!sync_paths_overlap(
            &Endpoint::parse("host:/srv/src"),
            &Endpoint::parse("other:/srv/src/out"),
        ));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn rsync_checksum_mode_is_used_for_plan_and_apply() {
        let commands = apply_commands("host:/srv/src", "host:/srv/dst", false, Engine::Rsync, true);
        assert!(commands[0].args.contains(&"-c".to_string()));
        assert!(commands[0].args.contains(&"--stats".to_string()));
        assert!(commands[0].args.contains(&"--progress".to_string()));
        let quick = apply_commands(
            "host:/srv/src",
            "host:/srv/dst",
            false,
            Engine::Rsync,
            false,
        );
        assert!(!quick[0].args.contains(&"-c".to_string()));
    }

    #[test]
    fn robocopy_mirror_keeps_file_names_in_output() {
        let commands = apply_commands("D:\\a", "D:\\b", true, Engine::Robocopy, false);
        assert_eq!(commands.len(), 1);
        assert!(commands[0].args.contains(&"/MIR".to_string()));
        assert!(!commands[0].args.contains(&"/NFL".to_string()));
        assert!(!commands[0].args.contains(&"/NJS".to_string()));
        let plain = apply_commands("D:\\a", "D:\\b", false, Engine::Robocopy, false);
        assert!(plain[0].args.contains(&"/E".to_string()));
        assert!(plain[0].args.contains(&"/NFL".to_string()));
    }

    #[test]
    fn summary_counts_only_transferred_bytes() {
        let entries = vec![
            PlanEntry {
                action: Action::Add,
                path: "a".to_string(),
                is_dir: false,
                size: Some(10),
            },
            PlanEntry {
                action: Action::Update,
                path: "b".to_string(),
                is_dir: false,
                size: Some(5),
            },
            PlanEntry {
                action: Action::Delete,
                path: "c".to_string(),
                is_dir: false,
                size: Some(99),
            },
        ];
        let plan = summarize_with_apply(Engine::Rsync, entries, false, Vec::new(), true);
        assert_eq!((plan.added, plan.updated, plan.deleted), (1, 1, 1));
        assert_eq!(plan.bytes, 15);
    }

    #[test]
    fn plan_json_matches_frontend_shape() {
        let plan = summarize_with_apply(
            Engine::TarPipe,
            vec![PlanEntry {
                action: Action::Add,
                path: "sub/a.txt".to_string(),
                is_dir: false,
                size: Some(3),
            }],
            true,
            vec!["предупреждение".to_string()],
            true,
        );
        let value = serde_json::to_value(&plan).unwrap();
        assert_eq!(value["engine"], "tar_pipe");
        assert_eq!(value["truncated"], true);
        assert_eq!(value["entries"][0]["action"], "add");
        assert_eq!(value["entries"][0]["isDir"], false);
        assert_eq!(value["warnings"][0], "предупреждение");
        assert_eq!(value["canApply"], true);
    }

    /// Относительные пути файлов внутри каталога, через слэш.
    fn tree(dir: &Path) -> Vec<String> {
        let mut found = Vec::new();
        let mut stack = vec![dir.to_path_buf()];
        while let Some(current) = stack.pop() {
            for entry in fs::read_dir(&current).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                } else if let Ok(relative) = path.strip_prefix(dir) {
                    found.push(relative.to_string_lossy().replace('\\', "/"));
                }
            }
        }
        found.sort();
        found
    }

    fn apply(commands: &[ExternalCommand]) {
        for command in commands {
            let status = Command::new(&command.program)
                .args(&command.args)
                .stdin(Stdio::null())
                .status()
                .unwrap_or_else(|error| panic!("{}: {error}", command.program));
            assert!(
                command.succeeded(status.code()),
                "шаг {:?} завершился кодом {:?}",
                command.label,
                status.code()
            );
        }
    }

    fn capture(command: &ExternalCommand) -> String {
        let output = Command::new(&command.program)
            .args(&command.args)
            .stdin(Stdio::null())
            .output()
            .unwrap_or_else(|error| panic!("{}: {error}", command.program));
        assert!(
            command.succeeded(output.status.code()),
            "шаг {:?}: {}",
            command.label,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    /// Живая проверка на песочнице проекта: то, что показал план, и есть результат
    /// применения. Тест создаёт и удаляет файлы, поэтому запускается явно:
    /// `cargo test --lib plan_and_apply_agree_in_the_sandbox -- --ignored`.
    #[test]
    #[ignore = "реальные файловые операции в песочнице проекта"]
    fn plan_and_apply_agree_in_the_sandbox() {
        for engine in [Engine::Rsync, Engine::Robocopy, Engine::TarPipe] {
            if engine == Engine::Robocopy && !cfg!(windows) {
                continue;
            }
            let root = crate::test_sandbox(&format!(
                "sync-e2e-{}",
                format!("{engine:?}").to_lowercase()
            ));
            let from = root.join("src");
            let to = root.join("dst");
            fs::create_dir_all(from.join("sub")).unwrap();
            fs::create_dir_all(&to).unwrap();
            fs::write(from.join("new.txt"), b"new").unwrap();
            fs::write(from.join("sub/deep.txt"), b"deep").unwrap();
            fs::write(to.join("only-dst.txt"), b"gone").unwrap();
            let source = from.to_string_lossy().into_owned();
            let destination = to.to_string_lossy().into_owned();

            let plan = build_plan(&source, &destination, false, false).unwrap();
            let paths: Vec<String> = plan
                .entries
                .iter()
                .map(|entry| entry.path.clone())
                .collect();
            assert!(
                paths.contains(&"new.txt".to_string())
                    && paths.contains(&"sub/deep.txt".to_string()),
                "{engine:?}: план не увидел новые файлы: {paths:?}"
            );
            apply(&apply_commands(&source, &destination, false, engine, false));
            assert_eq!(
                tree(&to),
                vec![
                    "new.txt".to_string(),
                    "only-dst.txt".to_string(),
                    "sub/deep.txt".to_string()
                ],
                "{engine:?}: копирование без зеркала затронуло лишнее"
            );
            let after = build_plan(&source, &destination, false, false).unwrap();
            assert_eq!(
                (after.added, after.updated),
                (0, 0),
                "{engine:?}: повторный план должен быть пустым, а он {after:?}"
            );

            apply(&apply_commands(&source, &destination, true, engine, false));
            if engine == Engine::TarPipe {
                assert!(tree(&to).contains(&"only-dst.txt".to_string()));
            } else {
                assert_eq!(
                    tree(&to),
                    vec!["new.txt".to_string(), "sub/deep.txt".to_string()],
                    "{engine:?}: зеркало не удалило лишний файл"
                );
            }
            fs::remove_dir_all(&root).unwrap();
        }
    }

    /// Сетевая ветка того же сценария. Обычный прогон не должен зависеть от
    /// доступности тестовой машины, поэтому адрес задаётся явно:
    /// `FILER_SYNC_REMOTE='macmini:/tmp/filer-x-check/e2e' cargo test -- --ignored remote`.
    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине"]
    fn plan_and_apply_over_ssh_in_the_sandbox() {
        let Some(target) = std::env::var("FILER_SYNC_REMOTE")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_SYNC_REMOTE в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("в FILER_SYNC_REMOTE нужен адрес host:/path");
        };
        let ssh =
            |label: &str, script: String| ExternalCommand::new(label, "ssh", &[&host, &script]);
        // Песочница на той стороне пересоздаётся: leftovers от прошлого прогона
        // сделали бы план пустым, и проверка ничего не проверяла бы.
        apply(&[ssh(
            "Prepare",
            format!("rm -rf {dir} && mkdir -p {dir}", dir = sh_quote(&path)),
        )]);

        let root = crate::test_sandbox("sync-e2e-remote");
        let from = root.join("src");
        fs::create_dir_all(from.join("sub")).unwrap();
        fs::write(from.join("new.txt"), b"new").unwrap();
        fs::write(from.join("sub/deep.txt"), b"deep").unwrap();
        let source = from.to_string_lossy().into_owned();

        let plan = build_plan(&source, &target, false, false).unwrap();
        let paths: Vec<String> = plan
            .entries
            .iter()
            .map(|entry| entry.path.replace('\\', "/"))
            .collect();
        assert!(
            paths.contains(&"new.txt".to_string()) && paths.contains(&"sub/deep.txt".to_string()),
            "{:?}: план по сети не увидел файлы: {paths:?}",
            plan.engine
        );
        apply(&apply_commands(&source, &target, false, plan.engine, false));
        let listing = capture(&ssh(
            "Проверка",
            format!("find {} -type f | sort", sh_quote(&path)),
        ));
        for name in ["new.txt", "sub/deep.txt"] {
            assert!(listing.contains(name), "на сервере нет {name}: {listing}");
        }

        let after = build_plan(&source, &target, false, false).unwrap();
        assert_eq!(
            (after.added, after.updated),
            (0, 0),
            "повторный план по сети должен быть пустым: {after:?}"
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    #[ignore = "нужен ssh localhost и rsync на тестовой macOS"]
    fn remote_to_local_sync_plan_uses_rsync() {
        let root = crate::test_sandbox("sync-remote-to-local");
        let destination = root.join("dst");
        fs::create_dir_all(&destination).unwrap();
        let remote_dir = format!(
            "/tmp/filer-x-check/sync-remote-to-local-{}",
            std::process::id()
        );
        let ssh = |label: &str, script: String| {
            ExternalCommand::new(label, "ssh", &["localhost", &script])
        };
        apply(&[ssh(
            "Prepare",
            format!(
                "rm -rf {dir} && mkdir -p {dir} && printf new > {dir}/new.txt",
                dir = sh_quote(&remote_dir)
            ),
        )]);

        let source = format!("localhost:{remote_dir}");
        let plan = build_plan(&source, &destination.to_string_lossy(), false, false).unwrap();
        assert_eq!(plan.engine, Engine::Rsync, "{plan:?}");
        assert!(
            plan.entries.iter().any(|entry| entry.path == "new.txt"),
            "{plan:?}"
        );

        apply(&apply_commands(
            &source,
            &destination.to_string_lossy(),
            false,
            plan.engine,
            false,
        ));
        assert_eq!(fs::read(destination.join("new.txt")).unwrap(), b"new");

        apply(&[ssh("Cleanup", format!("rm -rf {}", sh_quote(&remote_dir)))]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    #[ignore = "нужен ssh localhost на тестовой macOS"]
    fn remote_symlink_alias_blocks_nested_sync() {
        let root = format!("/tmp/filer-x-check/sync-link-{}", std::process::id());
        let ssh = |label: &str, script: String| {
            ExternalCommand::new(label, "ssh", &["localhost", &script])
        };
        apply(&[ssh(
            "Prepare",
            format!(
                "rm -rf {root} && mkdir -p {root}/real/sub {root}/other && ln -s real {root}/alias",
                root = sh_quote(&root)
            ),
        )]);

        let endpoint = |path: &str| Endpoint::parse(&format!("localhost:{root}/{path}"));
        assert!(sync_paths_overlap_for_plan(
            &endpoint("real"),
            &endpoint("alias")
        ));
        assert!(sync_paths_overlap_for_plan(
            &endpoint("real"),
            &endpoint("alias/sub")
        ));
        assert!(!sync_paths_overlap_for_plan(
            &endpoint("real"),
            &endpoint("other")
        ));

        apply(&[ssh("Cleanup", format!("rm -rf {}", sh_quote(&root)))]);
    }
}
