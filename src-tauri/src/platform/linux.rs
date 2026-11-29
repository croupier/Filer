//! Площадка Linux: coreutils плюс `gio trash` для корзины.

use super::{ExternalCommand, Task};

pub fn plan(task: &Task) -> Vec<ExternalCommand> {
    match task {
        Task::Copy {
            sources,
            destination,
            overwrite,
        } => sources
            .iter()
            .map(|src| {
                let mut args = vec!["-a"];
                if !*overwrite {
                    args.push("-n");
                }
                args.extend(["--", src, destination]);
                ExternalCommand::new("Скопировать", "cp", &args)
            })
            .collect(),
        Task::Move {
            sources,
            destination,
            overwrite,
        } => sources
            .iter()
            .map(|src| {
                let policy = if *overwrite { "-f" } else { "-n" };
                ExternalCommand::new("Переместить", "mv", &[policy, "--", src, destination])
            })
            .collect(),
        Task::Rename {
            from,
            to,
            overwrite,
        } => vec![super::posix_rename(from, to, *overwrite)],
        Task::Mkdir { path } => {
            vec![ExternalCommand::new(
                "Создать каталог",
                "mkdir",
                &["--", path],
            )]
        }
        Task::Touch {
            path,
            update_existing,
        } => {
            vec![super::posix_touch(path, *update_existing)]
        }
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
        Task::Open { path } => vec![ExternalCommand::new(
            "Открыть",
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
            overwrite: false,
        });
        assert_eq!(
            commands[0].args,
            vec!["-a", "-n", "--", "/tmp/a", "/srv/b/"]
        );
        assert_eq!(commands[0].program, "cp");
        let overwrite = plan(&Task::Copy {
            sources: vec!["/tmp/a".into()],
            destination: "/srv/b/".into(),
            overwrite: true,
        });
        assert_eq!(overwrite[0].args, vec!["-a", "--", "/tmp/a", "/srv/b/"]);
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
    fn create_policies_do_not_hide_existing_objects() {
        let directory = plan(&Task::Mkdir {
            path: "/tmp/a".into(),
        });
        assert_eq!(directory[0].args, vec!["--", "/tmp/a"]);
        let safe = plan(&Task::Touch {
            path: "/tmp/a.txt".into(),
            update_existing: false,
        });
        assert_eq!(safe[0].program, "sh");
        assert!(safe[0].args[1].contains("target exists"));
        let update = plan(&Task::Touch {
            path: "/tmp/a.txt".into(),
            update_existing: true,
        });
        assert_eq!(update[0].program, "touch");
    }

    #[test]
    fn open_file_uses_xdg_open() {
        let commands = plan(&Task::Open {
            path: "/tmp/a b.txt".into(),
        });
        assert_eq!(commands[0].program, "xdg-open");
        assert_eq!(commands[0].args, vec!["/tmp/a b.txt"]);
    }

    #[test]
    fn move_respects_overwrite_policy() {
        let commands = plan(&Task::Move {
            sources: vec!["/tmp/a".into()],
            destination: "/srv/b/".into(),
            overwrite: false,
        });
        assert_eq!(commands[0].args, vec!["-n", "--", "/tmp/a", "/srv/b/"]);
        let overwrite = plan(&Task::Move {
            sources: vec!["/tmp/a".into()],
            destination: "/srv/b/".into(),
            overwrite: true,
        });
        assert_eq!(overwrite[0].args, vec!["-f", "--", "/tmp/a", "/srv/b/"]);
        let renamed = plan(&Task::Rename {
            from: "/tmp/a".into(),
            to: "/tmp/b".into(),
            overwrite: false,
        });
        assert_eq!(renamed[0].program, "sh");
        assert!(renamed[0].args[1].contains("mv -n"));
        assert_eq!(renamed[0].args[3], "/tmp/a");
        assert_eq!(renamed[0].args[4], "/tmp/b");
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
