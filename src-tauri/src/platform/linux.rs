//! Площадка Linux: coreutils плюс `gio trash` для корзины.

use super::{ExternalCommand, Task};

pub fn plan(task: &Task) -> Vec<ExternalCommand> {
    match task {
        Task::Copy {
            sources,
            destination,
            overwrite,
            base,
            renamed,
        } => super::posix_transfer_commands(sources, destination, false, *overwrite, base, renamed),
        Task::Move {
            sources,
            destination,
            overwrite,
            base,
            renamed,
        } => super::posix_transfer_commands(sources, destination, true, *overwrite, base, renamed),
        Task::Rename {
            from,
            to,
            overwrite,
        } => vec![super::posix_rename(from, to, *overwrite)],
        // Типичная ext4 различает регистр, поэтому промежуточное имя не нужно:
        // `README → readme` — обычный шаг.
        Task::RenameMany { pairs } => super::rename_many_steps(pairs, false)
            .iter()
            .map(|(from, to, overwrite)| super::posix_rename(from, to, *overwrite))
            .collect(),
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

pub fn terminal_command(path: &str) -> ExternalCommand {
    let shell = match super::remote_terminal_parts(path) {
        Some((host, remote_script)) => format!(
            "ssh -t {} {}",
            crate::sync::sh_quote(&host),
            crate::sync::sh_quote(&remote_script)
        ),
        None => format!(
            "cd -- {} && exec \"${{SHELL:-/bin/sh}}\" -l",
            crate::sync::sh_quote(path)
        ),
    };
    ExternalCommand::new(
        "Терминал",
        "x-terminal-emulator",
        &["-e", "sh", "-c", &shell],
    )
}

/// Штатный текстовый редактор Linux: `$VISUAL`, затем `$EDITOR`, и только без них
/// программа, назначенная для типа (`xdg-open`). Переменные читает `sh`, а не мы:
/// пользователь задал их в профиле, который видит только его оболочка. Имя
/// раскрывается без кавычек намеренно — `EDITOR="code -w"` тоже план.
///
/// Своя программа из настроек (TC 3.5, шаг 1) идёт мимо оболочки и без аргументов:
/// путь — единственный параметр. Значение с пробелом внутри стало бы именем
/// файла, а не командой, и это честный отказ запуска, а не разбор команды.
pub fn editor_command(path: &str, program: Option<&str>) -> ExternalCommand {
    if let Some(editor) = program {
        return ExternalCommand::new("Правка", editor, &[path]);
    }
    let quoted = crate::sync::sh_quote(path);
    let script = format!(
        "editor=\"${{VISUAL:-${{EDITOR:-}}}}\"; if [ -n \"$editor\" ]; then \
         exec $editor {file}; else exec xdg-open {file}; fi",
        file = quoted
    );
    ExternalCommand::new("Правка", "sh", &["-c", &script])
}

/// Адрес идёт `xdg-open` параметром, а не через оболочку: argv не разбирается второй раз,
/// поэтому `&`, `?` и пробел внутри адреса не могут стать командой.
pub fn link_command(url: &str) -> ExternalCommand {
    ExternalCommand::new("Открыть ссылку", "xdg-open", &[url])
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
            "sha512sum",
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
    fn editor_prefers_visual_then_editor_then_xdg_open() {
        let command = editor_command("/tmp/a b", None);
        assert_eq!(command.program, "sh");
        assert_eq!(command.args[0], "-c");
        let script = &command.args[1];
        assert!(script.contains("${VISUAL:-${EDITOR:-}}"), "{script}");
        assert!(script.contains("exec $editor '/tmp/a b'"), "{script}");
        assert!(script.contains("else exec xdg-open '/tmp/a b'"), "{script}");
    }

    /// Своя программа (TC 3.5, шаг 1) обходит и оболочку, и `$EDITOR`: запускается
    /// названная программа, путь — единственный аргумент.
    #[test]
    fn editor_uses_the_user_program_without_a_shell() {
        let command = editor_command("/tmp/a b", Some("/usr/bin/micro"));
        assert_eq!(command.program, "/usr/bin/micro");
        assert_eq!(command.args, vec!["/tmp/a b"]);
    }

    #[test]
    fn terminal_uses_system_terminal_and_quoted_shell() {
        let local = terminal_command("/tmp/a b");
        assert_eq!(local.program, "x-terminal-emulator");
        assert_eq!(local.args[0], "-e");
        assert!(local.args[3].contains("cd -- '/tmp/a b'"));

        let remote = terminal_command("user@host:/tmp/a b");
        assert!(remote.args[3].contains("ssh -t 'user@host'"));
        assert!(remote.args[3].contains("/tmp/a b"));
        assert!(remote.args[3].contains("SHELL"));
    }

    #[test]
    fn copy_preserves_attributes() {
        let commands = plan(&Task::Copy {
            sources: vec!["/tmp/a".into()],
            destination: "/srv/b/".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        });
        assert_eq!(commands[0].program, "mkdir");
        assert_eq!(commands[1].program, "cp");
        assert_eq!(commands[1].args[0], "-a");
        assert_eq!(commands[1].args[2], "/tmp/a");
        assert_eq!(commands[2].args[0], crate::publish::PUBLISH_FLAG);
        assert!(commands[3].run_on_failure);
        let overwrite = plan(&Task::Copy {
            sources: vec!["/tmp/a".into()],
            destination: "/srv/b/".into(),
            overwrite: true,
            base: String::new(),
            renamed: vec![],
        });
        assert_eq!(overwrite[2].args.last().map(String::as_str), Some("true"));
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

    /// Адрес идёт параметром, а не строкой оболочки: `&` и пробел внутри ссылки не могут
    /// стать синтаксисом команды, и проверка обязана это фиксировать.
    #[test]
    fn link_command_hands_the_url_to_xdg_open() {
        let command = link_command("https://e.ru/a b?c=1&d=2");
        assert_eq!(command.label, "Открыть ссылку");
        assert_eq!(command.program, "xdg-open");
        assert_eq!(command.args, vec!["https://e.ru/a b?c=1&d=2"]);
    }

    #[test]
    fn move_respects_overwrite_policy() {
        let commands = plan(&Task::Move {
            sources: vec!["/tmp/a".into()],
            destination: "/srv/b/".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        });
        assert_eq!(commands[0].program, "mkdir");
        assert_eq!(commands[2].args[0], crate::publish::PUBLISH_FLAG);
        assert_eq!(commands[2].args.last().map(String::as_str), Some("false"));
        assert!(commands[3].requires_success);
        assert!(commands[4].run_on_failure);
        let overwrite = plan(&Task::Move {
            sources: vec!["/tmp/a".into()],
            destination: "/srv/b/".into(),
            overwrite: true,
            base: String::new(),
            renamed: vec![],
        });
        assert_eq!(overwrite[2].args.last().map(String::as_str), Some("true"));
        let renamed = plan(&Task::Rename {
            from: "/tmp/a".into(),
            to: "/tmp/b".into(),
            overwrite: false,
        });
        assert_eq!(renamed[0].args[0], crate::publish::PUBLISH_FLAG);
        assert_eq!(renamed[0].args[1], "/tmp/a");
        assert_eq!(renamed[0].args[2], "/tmp/b");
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
