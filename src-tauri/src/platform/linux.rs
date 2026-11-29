//! Площадка Linux: coreutils плюс `gio trash` для корзины.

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
                    ExternalCommand::new("В корзину", "gio", &["trash", "--", path])
                }
            })
            .collect(),
        Task::Hash { paths, algorithm } => paths
            .iter()
            .map(|path| {
                ExternalCommand::new(
                    "Хеш",
                    &format!("{algorithm}sum"),
                    [path.as_str()].as_slice(),
                )
            })
            .collect(),
        Task::Reveal { path } => vec![ExternalCommand::new(
            "Показать",
            "xdg-open",
            [path.as_str()].as_slice(),
        )],
        Task::Sync { .. } => super::plan_sync(task).unwrap_or_default(),
    }
}

pub fn is_error_line(line: &str) -> bool {
    super::unix_error_line(
        &[
            "cp",
            "mv",
            "mkdir",
            "touch",
            "rm",
            "gio",
            "xdg-open",
            "sha256sum",
            "md5sum",
            "sha1sum",
            "rsync",
            "ssh",
            "scp",
            "tar",
        ],
        line,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copy_preserves_attributes() {
        let commands = plan(&Task::Copy {
            sources: vec!["/tmp/a".into()],
            destination: "/srv/b/".into(),
        });
        assert_eq!(commands[0].args, vec!["-a", "--", "/tmp/a", "/srv/b/"]);
        assert_eq!(commands[0].program, "cp");
    }

    #[test]
    fn trash_and_wipe_use_different_tools() {
        let bin = plan(&Task::Delete {
            paths: vec!["/tmp/a".into()],
            permanent: false,
        });
        assert_eq!(bin[0].program, "gio");
        let gone = plan(&Task::Delete {
            paths: vec!["/tmp/a".into()],
            permanent: true,
        });
        assert_eq!(gone[0].program, "rm");
    }

    #[test]
    fn hash_uses_algorithm_named_tool() {
        let commands = plan(&Task::Hash {
            paths: vec!["/tmp/a".into()],
            algorithm: "sha256".into(),
        });
        assert_eq!(commands[0].program, "sha256sum");
    }

    #[test]
    fn coreutils_errors_are_detected() {
        assert!(is_error_line(
            "cp: cannot stat '/tmp/a': No such file or directory"
        ));
        assert!(is_error_line("rm: cannot remove '/x': Permission denied"));
        assert!(!is_error_line("progress: 12 files"));
    }
}
