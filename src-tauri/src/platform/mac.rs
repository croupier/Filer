//! Площадка macOS: POSIX-утилиты, а корзина и показ — через Finder.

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
        Task::Open { path } => vec![ExternalCommand::new(
            "Открыть",
            "open",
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
            "shasum",
            "md5",
            "open",
            "osascript",
            "rsync",
            "ssh",
            "scp",
            "tar",
        ],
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
    fn open_uses_native_open() {
        let commands = plan(&Task::Open {
            path: "/tmp/a b.txt".into(),
        });
        assert_eq!(commands[0].program, "open");
        assert_eq!(commands[0].args, vec!["/tmp/a b.txt"]);
    }

    #[test]
    fn transfer_policy_maps_to_posix_no_clobber_flags() {
        let copy = plan(&Task::Copy {
            sources: vec!["/tmp/a".into()],
            destination: "/tmp/b".into(),
            overwrite: false,
        });
        assert_eq!(copy[0].args, vec!["-a", "-n", "--", "/tmp/a", "/tmp/b"]);
        let moved = plan(&Task::Move {
            sources: vec!["/tmp/a".into()],
            destination: "/tmp/b".into(),
            overwrite: false,
        });
        assert_eq!(moved[0].args, vec!["-n", "--", "/tmp/a", "/tmp/b"]);
        let renamed = plan(&Task::Rename {
            from: "/tmp/a".into(),
            to: "/tmp/b".into(),
            overwrite: false,
        });
        assert_eq!(renamed[0].program, "sh");
        assert_eq!(renamed[0].args[0], "-c");
        assert!(renamed[0].args[1].contains("mv -n"));
        assert_eq!(renamed[0].args[3], "/tmp/a");
        assert_eq!(renamed[0].args[4], "/tmp/b");
    }

    /// Живая проверка на тестовой машине macOS: команды, которые собирает этот
    /// планировщик, действительно исполняются на Darwin. Обычный прогон не должен
    /// зависеть от сети, поэтому адрес задаётся явно:
    /// `FILER_MAC_SSH='macmini-files:/tmp/filer-x-check/mac' cargo test -- --ignored macos_plan`
    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn macos_plan_runs_on_the_test_machine() {
        use crate::sync::Endpoint;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("в FILER_MAC_SSH нужен адрес host:/path");
        };
        // Отдельная подпапка на pid: прошлый прогон не должен влиять на этот.
        let root = format!("{}-{}", path.trim_end_matches('/'), std::process::id());
        // Путь подставляется в remote-скрипты как есть: пробелы здесь означали бы
        // распад команды, а не ошибку в планировщике.
        assert!(
            !root.contains(char::is_whitespace),
            "песочница на macOS не должна содержать пробелов: {root}"
        );
        let inside = |name: &str| format!("{root}/{name}");

        let shell = |script: &str| {
            let output = std::process::Command::new("ssh")
                .arg(&host)
                .arg(script)
                .stdin(std::process::Stdio::null())
                .output()
                .expect("ssh не запускается");
            (
                output.status.code().unwrap_or(-1),
                String::from_utf8_lossy(&output.stdout).into_owned()
                    + &String::from_utf8_lossy(&output.stderr),
            )
        };
        let step = |task: Task| {
            for command in plan(&task) {
                let wrapped = crate::sync::ssh_wrap(&host, &command);
                let output = std::process::Command::new(&wrapped.program)
                    .args(&wrapped.args)
                    .stdin(std::process::Stdio::null())
                    .output()
                    .unwrap_or_else(|error| panic!("{}: {error}", wrapped.program));
                assert!(
                    wrapped.succeeded(output.status.code()),
                    "шаг {:?}: код {:?}, вывод {}",
                    command.label,
                    output.status.code(),
                    String::from_utf8_lossy(&output.stderr).trim()
                );
            }
        };
        let exists = |what: &str| {
            shell(&format!("test -e {what} && echo yes"))
                .1
                .contains("yes")
        };

        let (_, _) = shell(&format!("rm -rf {root} && mkdir -p {root}"));
        step(Task::Mkdir { path: inside("in") });
        assert!(exists(&inside("in")), "mkdir не создал каталог");
        step(Task::Touch {
            path: inside("in/a.txt"),
            update_existing: false,
        });
        assert!(exists(&inside("in/a.txt")), "touch не создал файл");
        step(Task::Mkdir {
            path: inside("out"),
        });
        step(Task::Copy {
            sources: vec![inside("in/a.txt")],
            destination: inside("out").into(),
            overwrite: false,
        });
        assert!(exists(&inside("out/a.txt")), "cp -a не скопировал");
        step(Task::Touch {
            path: inside("in/b.txt"),
            update_existing: false,
        });
        step(Task::Move {
            sources: vec![inside("in/b.txt")],
            destination: inside("out").into(),
            overwrite: false,
        });
        assert!(
            exists(&inside("out/b.txt")) && !exists(&inside("in/b.txt")),
            "mv -f не переместил файл"
        );
        step(Task::Rename {
            from: inside("in/a.txt"),
            to: inside("in/c.txt"),
            overwrite: false,
        });
        assert!(exists(&inside("in/c.txt")), "переименование не сработало");
        let hashed = plan(&Task::Hash {
            paths: vec![inside("in/c.txt")],
            algorithm: "sha256".into(),
        });
        let wrapped = crate::sync::ssh_wrap(&host, &hashed[0]);
        let output = std::process::Command::new(&wrapped.program)
            .args(&wrapped.args)
            .stdin(std::process::Stdio::null())
            .output()
            .expect("shasum не запустился");
        let digest = super::super::parse_hash(&String::from_utf8_lossy(&output.stdout));
        assert!(
            digest.is_some_and(|value| value.len() == 64),
            "shasum -a 256 не дал отпечаток: {}",
            String::from_utf8_lossy(&output.stdout)
        );
        step(Task::Delete {
            paths: vec![inside("out/b.txt")],
            permanent: true,
        });
        assert!(
            !exists(&inside("out/b.txt")),
            "rm -rf не удалил файл с диска"
        );
        // Корзина на macOS идёт через Finder: если Apple Events из-под ssh не
        // проходят, это увидим здесь как падение шага, а не как молчание.
        step(Task::Delete {
            paths: vec![inside("in/c.txt")],
            permanent: false,
        });
        assert!(
            !exists(&inside("in/c.txt")),
            "osascript не убрал файл из каталога"
        );
        shell(&format!("rm -rf {root}"));
    }
}
