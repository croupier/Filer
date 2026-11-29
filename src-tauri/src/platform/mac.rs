//! Площадка macOS: POSIX-утилиты, а корзина и показ — через Finder.

use super::{ExternalCommand, Task};

pub fn plan(task: &Task) -> Vec<ExternalCommand> {
    match task {
        Task::Copy {
            sources,
            destination,
        } => sources
            .iter()
            .map(|src| ExternalCommand::new("Скопировать", "cp", &["-a", "--", src, destination]))
            .collect(),
        Task::Move {
            sources,
            destination,
        } => sources
            .iter()
            .map(|src| ExternalCommand::new("Переместить", "mv", &["-f", "--", src, destination]))
            .collect(),
        Task::Rename { from, to } => {
            vec![ExternalCommand::new(
                "Переименовать",
                "mv",
                &["-f", "--", from, to],
            )]
        }
        Task::Mkdir { path } => vec![ExternalCommand::new(
            "Создать каталог",
            "mkdir",
            &["-p", "--", path],
        )],
        Task::Touch { path } => vec![ExternalCommand::new("Создать файл", "touch", &["--", path])],
        Task::Delete { paths, permanent } => paths
            .iter()
            .map(|path| {
                if *permanent {
                    ExternalCommand::new("Удалить", "rm", &["-rf", "--", path])
                } else {
                    ExternalCommand::new(
                        "В корзину",
                        "osascript",
                        &[
                            "-e",
                            &format!(
                                "tell application \"Finder\" to delete POSIX file {}",
                                applescript_quote(path)
                            ),
                        ],
                    )
                }
            })
            .collect(),
        Task::Hash { paths, algorithm } => paths
            .iter()
            .map(|path| match algorithm.as_str() {
                "md5" => ExternalCommand::new("Хеш", "md5", [path.as_str()].as_slice()),
                "sha1" => ExternalCommand::new("Хеш", "shasum", &["-a", "1", path]),
                _ => ExternalCommand::new("Хеш", "shasum", &["-a", "256", path]),
            })
            .collect(),
        Task::Reveal { path } => vec![ExternalCommand::new("Показать", "open", &["-R", path])],
        Task::Sync { .. } => super::plan_sync(task).unwrap_or_default(),
    }
}

pub fn is_error_line(line: &str) -> bool {
    super::unix_error_line(
        &["cp", "mv", "mkdir", "touch", "rm", "shasum", "md5", "open"],
        line,
    )
}

/// AppleScript не знает экранирования оболочки: кавычки удваиваются только
/// внутренним для строки способом.
fn applescript_quote(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recycle_goes_through_finder() {
        let commands = plan(&Task::Delete {
            paths: vec!["/tmp/a b".into()],
            permanent: false,
        });
        assert_eq!(commands[0].program, "osascript");
        assert!(commands[0].args[1].contains("POSIX file \"/tmp/a b\""));
    }

    #[test]
    fn escapes_quotes_for_applescript() {
        assert_eq!(
            applescript_quote("/tmp/\"weird\""),
            "\"/tmp/\\\"weird\\\"\""
        );
    }

    #[test]
    fn sha256_uses_shasum() {
        let commands = plan(&Task::Hash {
            paths: vec!["/tmp/a".into()],
            algorithm: "sha256".into(),
        });
        assert_eq!(commands[0].program, "shasum");
        assert_eq!(commands[0].args, vec!["-a", "256", "/tmp/a"]);
    }
}
