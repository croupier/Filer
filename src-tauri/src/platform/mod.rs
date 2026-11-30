//! Ядро платформенного слоя.
//!
//! Filer сам ничего не копирует и не удаляет: он превращает задачу в цепочку
//! готовых к запуску консольных команд нативной ОС, а затем разбирает их вывод.
//! Поэтому здесь только описание задач, планировщик и разбор ответа площадок.

pub mod linux;
pub mod mac;
pub mod win;

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::{Command, Stdio};

/// Одна команда внешней программы вместе со способом понять её успех.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalCommand {
    pub label: String,
    pub program: String,
    pub args: Vec<String>,
    /// Robocopy, certutil и `explorer` сообщают об успехе ненулевым кодом.
    pub success: Vec<i32>,
    /// Для copy/move сводка Robocopy нужна, чтобы пропуск файла не выглядел
    /// успешной перезаписью. У остальных команд столько строк не требуется.
    pub report_skipped: bool,
    /// Шаг удаления источника после переноса: не запускать, если copy failed.
    pub requires_success: bool,
}

impl ExternalCommand {
    pub fn new(label: &str, program: &str, args: &[&str]) -> Self {
        Self {
            label: label.to_string(),
            program: program.to_string(),
            args: args.iter().map(|value| value.to_string()).collect(),
            success: vec![0],
            report_skipped: false,
            requires_success: false,
        }
    }

    #[must_use]
    pub fn with_success(mut self, codes: &[i32]) -> Self {
        self.success = codes.to_vec();
        self
    }

    #[must_use]
    pub fn report_skipped(mut self) -> Self {
        self.report_skipped = true;
        self
    }

    #[must_use]
    pub fn after_success(mut self) -> Self {
        self.requires_success = true;
        self
    }

    pub fn succeeded(&self, code: Option<i32>) -> bool {
        code.is_some_and(|code| self.success.contains(&code))
    }
}

/// Задача, которую умеют все площадки. Фронтенд присылает её тем же JSON.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum Task {
    Copy {
        sources: Vec<String>,
        destination: String,
        /// false — не перезаписывать объект, если он появился после пред-проверки.
        #[serde(default)]
        overwrite: bool,
    },
    Move {
        sources: Vec<String>,
        destination: String,
        #[serde(default)]
        overwrite: bool,
    },
    Rename {
        from: String,
        to: String,
        #[serde(default)]
        overwrite: bool,
    },
    Mkdir {
        path: String,
    },
    Touch {
        path: String,
        /// false — создать только новый файл; true — разрешено обновить время.
        #[serde(default)]
        update_existing: bool,
    },
    Delete {
        paths: Vec<String>,
        /// false — в корзину, true — сразу с диска.
        permanent: bool,
    },
    Hash {
        paths: Vec<String>,
        /// md5 | sha1 | sha256
        algorithm: String,
    },
    Reveal {
        path: String,
    },
    /// Открыть файл связанной программой ОС или каталог в файловом менеджере.
    Open {
        path: String,
    },
    /// Синхронизация каталога в каталог. Движок приходит из плана: пользователь
    /// подтверждает именно то, чем считались изменения.
    Sync {
        source: String,
        destination: String,
        /// true — приёмник становится точной копией источника, лишнее удаляется.
        delete: bool,
        engine: crate::sync::Engine,
        /// true — rsync сравнивает содержимое, а не только размер и mtime.
        #[serde(default)]
        checksum: bool,
    },
}

#[tauri::command]
pub async fn open_system_terminal(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_terminal(&path))
        .await
        .map_err(|error| format!("Запуск терминала прерван: {error}"))?
}

/// Открывает штатный терминал ОС и сразу возвращает управление: интерактивный
/// процесс не должен занимать единственный слот очереди файловых задач.
pub fn open_terminal(path: &str) -> Result<(), String> {
    let command = match std::env::consts::OS {
        "windows" => win::terminal_command(path),
        "macos" => mac::terminal_command(path),
        _ => linux::terminal_command(path),
    };
    let mut child = Command::new(command.program);
    child.args(command.args);
    child
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    child
        .spawn()
        .map_err(|error| format!("не удалось открыть терминал: {error}"))?;
    Ok(())
}

/// Разбирает SSH-путь для терминала. Хост уже прошёл валидацию Endpoint, а путь
/// возвращается отдельно, чтобы каждая площадка могла применить свои кавычки.
pub fn remote_terminal_parts(path: &str) -> Option<(String, String)> {
    let crate::sync::Endpoint::Remote { host, path } = crate::sync::Endpoint::parse(path) else {
        return None;
    };
    if !crate::sync::valid_ssh_host(&host) {
        return None;
    }
    let script = format!(
        "cd -- {} && exec \"${{SHELL:-/bin/sh}}\" -l",
        crate::sync::sh_quote(&path)
    );
    Some((host, script))
}

/// План задачи для текущей ОС. Команд всегда несколько: по одной на объект,
/// чтобы прогресс и отмена были на уровне файла, а не всего выделения.
pub fn plan(task: &Task) -> Vec<ExternalCommand> {
    if let Some(commands) = crate::remote::plan_task(task) {
        return commands;
    }
    if let Some(commands) = crate::sync::remote_move_commands(task) {
        return commands;
    }
    if let Some(commands) = crate::sync::remote_copy_commands(task) {
        return commands;
    }
    match std::env::consts::OS {
        "windows" => win::plan(task),
        "macos" => mac::plan(task),
        _ => linux::plan(task),
    }
}

/// Команды синхронизации: движок уже выбран планом, здесь только сборка запуска.
pub fn plan_sync(task: &Task) -> Option<Vec<ExternalCommand>> {
    match task {
        Task::Sync {
            source,
            destination,
            delete,
            engine,
            checksum,
        } => Some(crate::sync::apply_commands(
            source,
            destination,
            *delete,
            *engine,
            *checksum,
        )),
        _ => None,
    }
}

/// Принадлежит ли строка вывода ошибке, а не обычному прогрессу.
pub fn is_error_line(line: &str) -> bool {
    match std::env::consts::OS {
        "windows" => win::is_error_line(line),
        "macos" => mac::is_error_line(line),
        _ => linux::is_error_line(line),
    }
}

/// Разбор отпечатка из вывода хеш-утилиты. Форматы разные: POSIX-версии печатают
/// «отпечаток  путь», BSD — «SHA256 (файл) = отпечаток», certutil разбивает hex
/// пробелами. Берём токен длиной ровно в известный отпечаток: произвольная
/// hex-последовательность в имени файла не должна сойти за отпечаток.
pub fn parse_hash(output: &str) -> Option<String> {
    output
        .split_whitespace()
        .filter(|token| matches!(token.len(), 32 | 40 | 64 | 128))
        .filter(|token| token.chars().all(|ch| ch.is_ascii_hexdigit()))
        .max_by_key(|token| token.len())
        .map(str::to_ascii_lowercase)
}

/// Утилиты POSIX печатают ошибки префиксом «имя_программы: текст». Одного
/// префикса мало: rsync и сетевой стек дают строки без него («rsync error: …»,
/// «Permission denied», «command not found»), и при обрезке хвоста вывода такие
/// ошибки терялись бы молча — задача выглядела бы успешной.
const UNIX_ERROR_MARKERS: &[&str] = &[
    "error:",
    "permission denied",
    "connection refused",
    "connection reset",
    "connection closed",
    "connection timed out",
    "host key verification failed",
    "no route to host",
    "network is unreachable",
    "command not found",
    "no space left on device",
];

pub fn unix_error_line(tools: &[&str], line: &str) -> bool {
    let trimmed = line.trim_start();
    if tools
        .iter()
        .any(|tool| trimmed.starts_with(&format!("{tool}: ")))
    {
        return true;
    }
    let lower = trimmed.to_lowercase();
    UNIX_ERROR_MARKERS
        .iter()
        .any(|marker| lower.contains(marker))
}

pub fn parent(path: &str) -> String {
    Path::new(path)
        .parent()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| ".".to_string())
}

pub fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub fn is_directory(path: &str) -> bool {
    Path::new(path).is_dir()
}

/// Одинарные кавычки PowerShell удваиваются: путь не должен развернуться в код.
pub fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub const TRANSFER_BATCH_SIZE: usize = 64;

/// POSIX-утилиты принимают несколько источников за один запуск. Пакет снижает
/// стоимость старта процессов, а `-n` сохраняет безопасную политику конфликтов.
pub fn posix_transfer_commands(
    sources: &[String],
    destination: &str,
    move_files: bool,
    overwrite: bool,
) -> Vec<ExternalCommand> {
    let label = if move_files {
        "Переместить"
    } else {
        "Скопировать"
    };
    let program = if move_files { "mv" } else { "cp" };
    let mut commands = Vec::new();
    for batch in sources.chunks(TRANSFER_BATCH_SIZE) {
        if move_files && !overwrite {
            let quoted = batch
                .iter()
                .map(|source| ps_quote(source))
                .collect::<Vec<_>>()
                .join(" ");
            let script = format!(
                "mv -n -- {quoted} {} || exit $?; for source in {quoted}; do if [ -e \"$source\" ] || [ -L \"$source\" ]; then echo 'error: source remains' >&2; exit 1; fi; done",
                ps_quote(destination)
            );
            commands.push(ExternalCommand::new(
                label,
                "sh",
                &["-c", &script, "filer-move"],
            ));
            continue;
        }
        let mut args = Vec::new();
        if move_files {
            args.push("-f");
        } else {
            args.push("-a");
            if !overwrite {
                args.push("-n");
            }
        }
        args.push("--");
        args.extend(batch.iter().map(String::as_str));
        args.push(destination);
        commands.push(ExternalCommand::new(label, program, &args));
    }
    commands
}

/// После rsync --remove-source-files удаляются только пустые каталоги. Если
/// что-то пропущено, источник остаётся и команда сообщает ошибку.
pub fn cleanup_moved_source(path: &str) -> ExternalCommand {
    #[cfg(windows)]
    {
        let path = ps_quote(path);
        ExternalCommand::new(
            "Удалить источник после переноса",
            "powershell.exe",
            &[
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &format!(
                    "$ErrorActionPreference = 'Stop'; if (Test-Path -LiteralPath {path}) {{ Get-ChildItem -LiteralPath {path} -Recurse -Force -Directory | Sort-Object -Property FullName -Descending | ForEach-Object {{ if (-not (Get-ChildItem -LiteralPath $_.FullName -Force)) {{ Remove-Item -LiteralPath $_.FullName -Force }} }}; if (Test-Path -LiteralPath {path}) {{ throw 'source remains' }} }}"
                ),
            ],
        )
    }
    #[cfg(not(windows))]
    {
        let path = ps_quote(path);
        ExternalCommand::new(
            "Удалить источник после переноса",
            "sh",
            &[
                "-c",
                &format!(
                    "find {path} -depth -type d -empty -delete 2>/dev/null; if [ -e {path} ] || [ -L {path} ]; then echo 'error: source remains' >&2; exit 1; fi"
                ),
                "filer-move-cleanup",
            ],
        )
    }
}

/// POSIX `mv -n` при занятом имени возвращает успех, хотя источник остаётся на
/// месте. Обёртка проверяет исходник после mv и превращает пропуск в ошибку.
pub fn posix_rename(from: &str, to: &str, overwrite: bool) -> ExternalCommand {
    if overwrite {
        return ExternalCommand::new("Переименовать", "mv", &["-f", "--", from, to]);
    }
    ExternalCommand::new(
        "Переименовать",
        "sh",
        &[
            "-c",
            r#"mv -n -- "$1" "$2" || exit $?; if [ -e "$1" ] || [ -L "$1" ]; then echo 'error: target exists' >&2; exit 1; fi"#,
            "filer-rename",
            from,
            to,
        ],
    )
}

/// Создание файла без подтверждения не должно менять уже существующий файл.
pub fn posix_touch(path: &str, update_existing: bool) -> ExternalCommand {
    if update_existing {
        return ExternalCommand::new("Создать файл", "touch", &["--", path]);
    }
    ExternalCommand::new(
        "Создать файл",
        "sh",
        &[
            "-c",
            r#"if [ -e "$1" ] || [ -L "$1" ]; then echo 'error: target exists' >&2; exit 1; fi; touch -- "$1""#,
            "filer-touch",
            path,
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_ignores_surrounding_text() {
        let certutil = "Certutil Error: SHA256\r\n7b 22 a9 c1\r\ndone";
        assert_eq!(
            parse_hash("SHA256 (file)\n  0123456789abcdef0123456789abcdef\n"),
            Some("0123456789abcdef0123456789abcdef".into())
        );
        assert_eq!(parse_hash(certutil), None);
        // shasum/md5sum печатают отпечаток и путь через два пробела.
        assert_eq!(
            parse_hash("e3b0c44298fc1c149afbf4c8996fb924  /tmp/a\n"),
            Some("e3b0c44298fc1c149afbf4c8996fb924".into())
        );
    }

    #[test]
    fn powershell_quotes_embedded_apostrophes() {
        assert_eq!(ps_quote(r"C:\it's a file.txt"), r"'C:\it''s a file.txt'");
    }

    /// Ошибка POSIX не обязана начинаться с имени утилиты: rsync и сетевой стек
    /// пишут строки без префикса, и они обязаны доживать до журнала при обрезке.
    #[test]
    fn unix_errors_without_a_program_prefix_are_detected() {
        let tools = ["cp", "mv", "rsync", "tar"];
        assert!(unix_error_line(&tools, "cp: no such file or directory"));
        assert!(unix_error_line(
            &tools,
            "rsync error: some files/attrs were not transferred"
        ));
        assert!(unix_error_line(&tools, "Permission denied (publickey)."));
        assert!(unix_error_line(
            &tools,
            "bash: line 1: rsync: command not found"
        ));
        assert!(!unix_error_line(&tools, "<f+++++++++ notes.txt"));
    }

    #[test]
    fn relative_path_without_directory_has_current_as_parent() {
        assert_eq!(parent("notes.txt"), ".");
        assert_eq!(file_name("notes.txt"), "notes.txt");
    }

    /// Обратная косая черта разделитель только в Windows: в POSIX это легальный
    /// символ имени файла, поэтому разбор путей проверяется на своей площадке.
    #[cfg(windows)]
    #[test]
    fn splits_paths_for_robocopy_style_calls() {
        assert_eq!(parent(r"C:\Users\a\notes.txt"), r"C:\Users\a");
        assert_eq!(file_name(r"C:\Users\a\notes.txt"), "notes.txt");
    }

    #[test]
    fn posix_transfer_batches_sources_and_keeps_policy() {
        let sources = (0..70)
            .map(|index| format!("/tmp/f{index}.txt"))
            .collect::<Vec<_>>();
        let commands = posix_transfer_commands(&sources, "/tmp/out", false, false);
        assert_eq!(commands.len(), 2);
        assert_eq!(commands[0].program, "cp");
        assert_eq!(commands[0].args[0], "-a");
        assert_eq!(commands[0].args[1], "-n");
        assert_eq!(commands[0].args.len(), 4 + TRANSFER_BATCH_SIZE);
        let overwrite = posix_transfer_commands(&sources[..1], "/tmp/out", true, true);
        assert_eq!(
            overwrite[0].args,
            vec!["-f", "--", "/tmp/f0.txt", "/tmp/out"]
        );
        let safe_move = posix_transfer_commands(&sources[..1], "/tmp/out", true, false);
        assert_eq!(safe_move[0].program, "sh");
        assert!(safe_move[0].args[1].contains("source remains"));
    }

    #[test]
    fn task_json_matches_frontend_shape() {
        let task: Task =
            serde_json::from_str(r#"{"kind":"copy","sources":["a"],"destination":"b"}"#).unwrap();
        assert_eq!(
            task,
            Task::Copy {
                sources: vec!["a".into()],
                destination: "b".into(),
                overwrite: false,
            }
        );

        let overwrite: Task = serde_json::from_str(
            r#"{"kind":"copy","sources":["a"],"destination":"b","overwrite":true}"#,
        )
        .unwrap();
        assert_eq!(
            overwrite,
            Task::Copy {
                sources: vec!["a".into()],
                destination: "b".into(),
                overwrite: true,
            }
        );

        let rename: Task =
            serde_json::from_str(r#"{"kind":"rename","from":"a","to":"b"}"#).unwrap();
        assert_eq!(
            rename,
            Task::Rename {
                from: "a".into(),
                to: "b".into(),
                overwrite: false,
            }
        );

        let touch: Task = serde_json::from_str(r#"{"kind":"touch","path":"a"}"#).unwrap();
        assert_eq!(
            touch,
            Task::Touch {
                path: "a".into(),
                update_existing: false
            }
        );

        let open: Task = serde_json::from_str(r#"{"kind":"open","path":"a"}"#).unwrap();
        assert_eq!(open, Task::Open { path: "a".into() });

        let sync: Task = serde_json::from_str(
            r#"{"kind":"sync","source":"a","destination":"b","delete":true,"engine":"rsync"}"#,
        )
        .unwrap();
        let commands = plan(&sync);
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0].program, "rsync");
        assert!(commands[0].args.contains(&"--delete".to_string()));
        assert!(!commands[0].args.contains(&"-c".to_string()));

        let checksum: Task = serde_json::from_str(
            r#"{"kind":"sync","source":"a","destination":"b","delete":false,"engine":"rsync","checksum":true}"#,
        )
        .unwrap();
        let commands = plan(&checksum);
        assert!(commands[0].args.contains(&"-c".to_string()));
    }
}
