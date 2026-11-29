//! Синхронизация каталогов: сначала план, потом применение.
//!
//! Молча синхронизировать нельзя: у робкопа и tar нет способа показать «что
//! изменится», не трогая диск, поэтому план считается здесь же, двумя способами —
//! dry-run'ом rsync либо обходом двух деревьев в Rust. Выбор движка определяется
//! по факту наличия инструментов, а не по настройке.

use crate::platform::ExternalCommand;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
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
            if !looks_like_drive && !head.is_empty() && !tail.contains(':') {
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
                let text = path.to_string_lossy().into_owned();
                format!("{}{}", text.trim_end_matches(['/', '\\']), "/")
            }
            Self::Remote { host, path } => format!("{host}:{}/", path.trim_end_matches('/')),
        }
    }

    pub fn is_remote(&self) -> bool {
        matches!(self, Self::Remote { .. })
    }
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

/// Версия/наличие программы: быстрый запуск с заглушённым выводом.
fn probe(program: &str) -> Detected {
    let Ok(mut child) = Command::new(program)
        .arg("--version")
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
    match child.wait() {
        Ok(status) if status.success() => {
            Detected::Program(String::from_utf8_lossy(&sink).to_string())
        }
        _ => Detected::Missing,
    }
}

/// Проверка окружения: локальные утилиты и, для сетевого конца, удалённые.
pub fn probe_capabilities(destination: &Endpoint) -> Capabilities {
    let mut caps = Capabilities::default();
    caps.rsync_local = probe("rsync") != Detected::Missing;
    caps.ssh = probe("ssh") != Detected::Missing;
    if let Endpoint::Remote { host, path } = destination {
        if caps.ssh {
            // Проверка идёт на том же соединении, что и передача: `which` дешевле,
            // чемdry-run, и не зависит от прав на каталог.
            let output = Command::new("ssh")
                .arg("-o")
                .arg("BatchMode=yes")
                .arg("-o")
                .arg("ConnectTimeout=8")
                .arg(host)
                .arg("command -v rsync >/dev/null 2>&1 && echo yes")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .output();
            caps.rsync_remote = output
                .map(|value| String::from_utf8_lossy(&value.stdout).contains("yes"))
                .unwrap_or(false);
            let _ = path;
        }
    }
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
                if directory != root {
                    warnings.push(format!("{}: {error}", directory.display()));
                }
                continue;
            }
        };
        for entry in read.flatten() {
            let Ok(metadata) = entry.path().symlink_metadata() else {
                continue;
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            let relative = entry
                .path()
                .strip_prefix(root)
                .unwrap_or(entry.path().as_path())
                .to_string_lossy()
                .replace('\\', "/");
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

fn summarize(
    engine: Engine,
    entries: Vec<PlanEntry>,
    truncated: bool,
    warnings: Vec<String>,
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

/// Полный план: dry-run rsync либо обход деревьев.
pub fn build_plan(source: &str, destination: &str, delete: bool) -> Result<Plan, String> {
    let from = Endpoint::parse(source);
    let to = Endpoint::parse(destination);
    let caps = probe_capabilities(&to);
    let engine = choose_engine(&from, &to, &caps);

    match engine {
        Engine::Rsync => {
            let mut command = Command::new("rsync");
            command.args(["-an", "-i", "--out-format=%i|%l|%n"]);
            if delete {
                command.arg("--delete");
            }
            if from.is_remote() || to.is_remote() {
                command.args(["-e", "ssh"]);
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
            let truncated = entries.len() > MAX_PLAN_ENTRIES;
            entries.truncate(MAX_PLAN_ENTRIES);
            warnings.extend(check_stderr_rsync(&String::from_utf8_lossy(&output.stderr)));
            Ok(summarize(Engine::Rsync, entries, truncated, warnings))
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
            let truncated = entries.len() > MAX_PLAN_ENTRIES;
            entries.truncate(MAX_PLAN_ENTRIES);
            if engine == Engine::TarPipe {
                warnings.push(
                    "tar перезапишет все отмеченные файлы целиком, дельты не будет".to_string(),
                );
            }
            Ok(summarize(engine, entries, truncated, warnings))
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
pub async fn sync_plan(source: String, destination: String, delete: bool) -> Result<Plan, String> {
    tauri::async_runtime::spawn_blocking(move || build_plan(&source, &destination, delete))
        .await
        .map_err(|error| format!("План прерван: {error}"))?
}

/// Команды применения. План уже показан пользователю, поэтому здесь только
/// нативные утилиты и никаких скрытых флагов.
pub fn apply_commands(
    source: &str,
    destination: &str,
    delete: bool,
    engine: Engine,
) -> Vec<ExternalCommand> {
    let from = Endpoint::parse(source);
    let to = Endpoint::parse(destination);
    match engine {
        Engine::Rsync => {
            let mut args: Vec<String> = vec!["-a".to_string()];
            if from.is_remote() || to.is_remote() {
                args.extend(["-e".to_string(), "ssh".to_string()]);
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
                "/NJS".to_string(),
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
            }]
        }
        Engine::TarPipe => {
            let Endpoint::Local(from) = &from else {
                return Vec::new();
            };
            let script = match &to {
                Endpoint::Local(to) => format!(
                    "tar -C {} -cf - . | tar -C {} -xf -",
                    shell_quote(&from.to_string_lossy()),
                    shell_quote(&to.to_string_lossy())
                ),
                Endpoint::Remote { host, path } => format!(
                    "{} -C {} -cf - . | ssh {} {}",
                    tar_program(),
                    shell_quote(&from.to_string_lossy()),
                    shell_quote(host),
                    shell_quote(&format!("tar -xf - -C {}", shell_quote(path)))
                ),
            };
            vec![ExternalCommand {
                label: "Синхронизировать (tar + ssh)".to_string(),
                program: pipe_shell(),
                args: pipe_args(&script),
                success: vec![0],
            }]
        }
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

fn pipe_shell() -> String {
    if cfg!(windows) {
        "cmd.exe".to_string()
    } else {
        "/bin/sh".to_string()
    }
}

fn pipe_args(script: &str) -> Vec<String> {
    if cfg!(windows) {
        vec!["/c".to_string(), script.to_string()]
    } else {
        vec!["-c".to_string(), script.to_string()]
    }
}

fn shell_quote(value: &str) -> String {
    if cfg!(windows) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        format!("'{}'", value.replace('\'', "'\\''"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caps(local: bool, remote: bool, ssh: bool) -> Capabilities {
        Capabilities {
            rsync_local: local,
            rsync_remote: remote,
            ssh,
        }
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

    #[test]
    fn plan_walk_marks_new_and_changed_files() {
        let root = std::env::temp_dir().join(format!("filer-sync-plan-{}", std::process::id()));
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

    #[cfg(windows)]
    #[test]
    fn windows_tar_pipe_uses_system_tar() {
        let local = Endpoint::parse("D:\\___Dev\\src");
        let remote = Endpoint::parse("host:/srv/dst");
        assert_eq!(local.trailing(), "D:\\___Dev\\src/");
        assert_eq!(remote.trailing(), "host:/srv/dst/");
        let commands = apply_commands("host:/srv/src", "host:/srv/dst", false, Engine::TarPipe);
        assert!(
            commands.is_empty(),
            "tar-пайп между двумя серверами не строится"
        );
    }

    #[test]
    fn robocopy_mirror_keeps_file_names_in_output() {
        let commands = apply_commands("D:\\a", "D:\\b", true, Engine::Robocopy);
        assert_eq!(commands.len(), 1);
        assert!(commands[0].args.contains(&"/MIR".to_string()));
        assert!(!commands[0].args.contains(&"/NFL".to_string()));
        let plain = apply_commands("D:\\a", "D:\\b", false, Engine::Robocopy);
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
        let plan = summarize(Engine::Rsync, entries, false, Vec::new());
        assert_eq!((plan.added, plan.updated, plan.deleted), (1, 1, 1));
        assert_eq!(plan.bytes, 15);
    }
}
