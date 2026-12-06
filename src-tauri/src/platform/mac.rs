//! Площадка macOS: POSIX-утилиты, корзина — через NSFileManager, показ — через Finder.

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
        // APFS на этом Mac по умолчанию не различает регистр, поэтому регистровые
        // строки идут через промежуточное имя (`mod.rs::rename_many_steps`).
        Task::RenameMany { pairs } => super::rename_many_steps(pairs, true)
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
                    trash_command(path)
                }
            })
            .collect(),
        Task::Hash { paths, algorithm } => paths
            .iter()
            .map(|path| match algorithm.as_str() {
                "md5" => ExternalCommand::new("Хеш", "md5", [path.as_str()].as_slice()),
                "sha1" => ExternalCommand::new("Хеш", "shasum", &["-a", "1", path]),
                "sha512" => ExternalCommand::new("Хеш", "shasum", &["-a", "512", path]),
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
        "osascript",
        &[
            "-e",
            &format!(
                "tell application \"Terminal\" to do script {}",
                applescript_quote(&shell)
            ),
        ],
    )
}

/// Штатный текстовый редактор macOS: `open -t` отдаёт файл программе,
/// назначенной системой для его типа, — тот же смысл, что у донорской «правка не
/// своей программой». Проверка «не каталог» остаётся за панелью. Своя программа
/// (TC 3.5, шаг 1) запускается напрямую: так доезжает и `code` из PATH, и
/// абсолютный путь к исполняемому файлу. Бандл `.app` напрямую не запускается
/// вовсе, поэтому он уходит в `open -a`.
pub fn editor_command(path: &str, program: Option<&str>) -> ExternalCommand {
    match program {
        Some(value) if value.to_lowercase().ends_with(".app") => {
            ExternalCommand::new("Правка", "open", &["-a", value, path])
        }
        Some(value) => ExternalCommand::new("Правка", value, &[path]),
        None => ExternalCommand::new("Правка", "open", &["-t", path]),
    }
}

/// `open` передаёт адрес обработчику схемы — браузеру для `http(s)` и почтовой программе
/// для `mailto`. Отдельного флага «по умолчанию» у площадки нет: именно так macOS и
/// выбирает программу для схемы.
pub fn link_command(url: &str) -> ExternalCommand {
    ExternalCommand::new("Открыть ссылку", "open", &[url])
}

fn applescript_quote(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\r', "\\r")
        .replace('\n', "\\n")
        .replace('\t', "\\t");
    format!("\"{escaped}\"")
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

fn trash_command(path: &str) -> ExternalCommand {
    let path_literal = serde_json::to_string(path).expect("путь всегда сериализуется в JSON");
    let script = format!(
        r#"ObjC.import("Foundation");
const source = {path_literal};
const url = $.NSURL.fileURLWithPath(source);
const ok = $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(url, null, null);
if (!ok) {{
    console.log("error: не удалось переместить в корзину: " + source);
    throw new Error("trash failed");
}}
"#
    );
    ExternalCommand::new(
        "В корзину",
        "osascript",
        &["-l", "JavaScript", "-e", &script],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recycle_uses_native_file_manager() {
        let commands = plan(&Task::Delete {
            paths: vec!["/tmp/a b".into()],
            permanent: false,
        });
        assert_eq!(commands[0].program, "osascript");
        assert_eq!(commands[0].args[0], "-l");
        assert_eq!(commands[0].args[1], "JavaScript");
        assert!(commands[0].args[3].contains("NSFileManager"));
        assert!(commands[0].args[3].contains("trashItemAtURLResultingItemURLError"));
        assert!(!commands[0].args[3].contains("tell application"));
    }

    #[test]
    fn trash_script_escapes_path_as_json() {
        let commands = plan(&Task::Delete {
            paths: vec!["/tmp/\"weird\"\\name\nfile".into()],
            permanent: false,
        });
        assert!(
            commands[0].args[3].contains("const source = \"/tmp/\\\"weird\\\"\\\\name\\nfile\";")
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
    fn sha512_uses_shasum_with_matching_digest() {
        // Без отдельной ветки `sha512` попадал в ветку 256 бит: журнал показывал
        // «SHA-512», а утилита считала SHA-256.
        let commands = plan(&Task::Hash {
            paths: vec!["/tmp/a".into()],
            algorithm: "sha512".into(),
        });
        assert_eq!(commands[0].program, "shasum");
        assert_eq!(commands[0].args, vec!["-a", "512", "/tmp/a"]);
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

    /// Адрес площадки уходит тому же `open`: программа схемы выбирается системой, своего
    /// «браузера по умолчанию» в плане нет и быть не должно.
    #[test]
    fn link_command_hands_the_url_to_open() {
        let command = link_command("mailto:a@b.c?subject=Тест");
        assert_eq!(command.label, "Открыть ссылку");
        assert_eq!(command.program, "open");
        assert_eq!(command.args, vec!["mailto:a@b.c?subject=Тест"]);
    }

    #[test]
    fn editor_asks_the_default_text_app_for_the_type() {
        let command = editor_command("/tmp/a b.txt", None);
        assert_eq!(command.program, "open");
        assert_eq!(command.args, vec!["-t", "/tmp/a b.txt"]);
    }

    /// Своя программа (TC 3.5, шаг 1): исполняемый файл из PATH или абсолютный
    /// путь запускается напрямую, бандл `.app` — только через `open -a`.
    #[test]
    fn editor_runs_custom_program_and_bundle_differently() {
        let direct = editor_command("/tmp/a b.txt", Some("code"));
        assert_eq!(direct.program, "code");
        assert_eq!(direct.args, vec!["/tmp/a b.txt"]);

        let bundle = editor_command("/tmp/a b.txt", Some("/Applications/TextEdit.app"));
        assert_eq!(bundle.program, "open");
        assert_eq!(
            bundle.args,
            vec!["-a", "/Applications/TextEdit.app", "/tmp/a b.txt"]
        );

        // Регистр расширения человек не контролирует: `.APP` — тот же бандл, и
        // прямое имя приложения ответило бы отказом запуска.
        let upper = editor_command("/tmp/a b.txt", Some("/Applications/TextEdit.APP"));
        assert_eq!(upper.program, "open");
        assert_eq!(
            upper.args,
            vec!["-a", "/Applications/TextEdit.APP", "/tmp/a b.txt"]
        );
    }

    #[test]
    fn terminal_uses_native_terminal_app_and_quoted_shell() {
        let local = terminal_command("/tmp/a b");
        assert_eq!(local.program, "osascript");
        assert!(local.args[1].contains("tell application \"Terminal\" to do script"));
        assert!(local.args[1].contains("cd -- '/tmp/a b'"));

        let remote = terminal_command("user@host:/tmp/a b");
        assert!(remote.args[1].contains("ssh -t 'user@host'"));
        assert!(remote.args[1].contains("/tmp/a b"));
        assert!(remote.args[1].contains("SHELL"));
    }

    #[test]
    fn transfer_policy_maps_to_posix_no_clobber_flags() {
        let copy = plan(&Task::Copy {
            sources: vec!["/tmp/a".into()],
            destination: "/tmp/b".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        });
        assert_eq!(copy[0].program, "mkdir");
        assert_eq!(copy[1].program, "cp");
        assert_eq!(copy[1].args[0], "-a");
        assert_eq!(copy[2].args[0], crate::publish::PUBLISH_FLAG);
        assert_eq!(copy[2].args.last().map(String::as_str), Some("false"));
        assert!(copy[3].run_on_failure);
        let moved = plan(&Task::Move {
            sources: vec!["/tmp/a".into()],
            destination: "/tmp/b".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        });
        assert_eq!(moved[2].args[0], crate::publish::PUBLISH_FLAG);
        assert!(moved[3].requires_success);
        assert!(moved[4].run_on_failure);
        let renamed = plan(&Task::Rename {
            from: "/tmp/a".into(),
            to: "/tmp/b".into(),
            overwrite: false,
        });
        assert_eq!(renamed[0].args[0], crate::publish::PUBLISH_FLAG);
        assert_eq!(renamed[0].args[1], "/tmp/a");
        assert_eq!(renamed[0].args[2], "/tmp/b");
    }

    /// TC 2.3 с базой: пакет «один cp на несколько файлов» рассыпается на
    /// пофайловые шаги, потому что каждому нужна своя подпапка и в стэйджинге, и
    /// в приёмнике.
    #[test]
    fn relative_transfer_keeps_the_source_subpaths() {
        let commands = plan(&Task::Copy {
            sources: vec!["/base/a/x.txt".into(), "/base/b/y.txt".into()],
            destination: "/dst".into(),
            overwrite: false,
            base: "/base".into(),
            renamed: vec![],
        });
        let copies: Vec<&ExternalCommand> = commands.iter().filter(|c| c.program == "cp").collect();
        assert_eq!(copies.len(), 2, "копирование должно идти по файлу");
        assert!(copies[0].args.last().unwrap().ends_with("/a/x.txt"));
        assert!(copies[1].args.last().unwrap().ends_with("/b/y.txt"));
        let holders: Vec<&ExternalCommand> = commands
            .iter()
            .filter(|c| c.label == "Создать подпапки временного каталога")
            .collect();
        assert_eq!(holders.len(), 2);
        assert_eq!(holders[0].args[0], "-p");
        assert!(holders[0].args.last().unwrap().ends_with("/a"));
        let published: Vec<&ExternalCommand> = commands
            .iter()
            .filter(|c| c.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG))
            .collect();
        assert_eq!(published.len(), 2);
        assert!(published[0].args[2].ends_with("/dst/a/x.txt"));
        assert!(published[1].args[2].ends_with("/dst/b/y.txt"));
        let dirs: Vec<&ExternalCommand> = commands
            .iter()
            .filter(|c| c.label == "Создать подпапки приёмника")
            .collect();
        assert_eq!(dirs.len(), 2, "подпапки приёмника создаёт отдельный шаг");
        assert_eq!(dirs[0].args[0], "-p");
        assert!(dirs[0].args.last().unwrap().ends_with("/dst/a"));
        // Первый шаг «создать подпапки приёмника» обязан стоять до первой
        // публикации: иначе `internal_publish` упадёт на отсутствующем каталоге.
        let first_dir = commands
            .iter()
            .position(|c| c.label == "Создать подпапки приёмника")
            .unwrap();
        let first_publish = commands
            .iter()
            .position(|c| c.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG))
            .unwrap();
        assert!(first_dir < first_publish);
    }

    /// Группа из обычной и регистровой строк: обычная остаётся одной публикацией,
    /// регистровая разводится через промежуточное имя (APFS регистра не различает).
    #[test]
    fn rename_many_plan_expands_case_only_rows() {
        let commands = plan(&Task::RenameMany {
            pairs: vec![
                crate::platform::RenamePair {
                    from: "/tmp/1.txt".into(),
                    to: "/tmp/2.txt".into(),
                    case_only: false,
                },
                crate::platform::RenamePair {
                    from: "/tmp/README.txt".into(),
                    to: "/tmp/readme.txt".into(),
                    case_only: true,
                },
            ],
        });
        assert_eq!(commands.len(), 3);
        assert_eq!(commands[0].args[0], crate::publish::PUBLISH_FLAG);
        assert_eq!(commands[0].args[2], "/tmp/2.txt");
        assert_eq!(commands[1].program, "mv");
        assert_eq!(commands[1].args.last().map(String::as_str), Some("/tmp/README.txt.filer-case"));
        assert_eq!(commands[2].program, "mv");
        assert_eq!(commands[2].args.last().map(String::as_str), Some("/tmp/readme.txt"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn local_policies_run_against_real_macos_tools() {
        use std::fs::{self, FileTimes, OpenOptions};
        use std::process::{Command, Output};
        use std::time::{Duration, UNIX_EPOCH};

        let root = crate::test_sandbox("mac-local-policy");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();

        let run = |task: Task| {
            let commands = plan(&task);
            let mut failed = false;
            for command in commands {
                if failed && command.requires_success && !command.run_on_failure {
                    continue;
                }
                if command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG) {
                    let request = crate::publish::PublishRequest {
                        from: command.args[1].clone().into(),
                        to: command.args[2].clone().into(),
                        overwrite: command.args[3] == "true",
                    };
                    let result = crate::publish::run(&request);
                    failed |= result.is_err();
                    if let Err(error) = result {
                        eprintln!("{error}");
                    }
                } else {
                    let output = Command::new(&command.program)
                        .args(&command.args)
                        .output()
                        .unwrap_or_else(|error| panic!("{}: {error}", command.program));
                    failed |= !output.status.success();
                }
            }
            Command::new("sh")
                .args(["-c", if failed { "exit 1" } else { "exit 0" }])
                .output()
                .unwrap()
        };
        let succeeded = |output: &Output| {
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let failed = |output: &Output| assert!(!output.status.success());

        let directory = root.join("new folder");
        succeeded(&run(Task::Mkdir {
            path: directory.to_string_lossy().into_owned(),
        }));
        assert!(directory.is_dir());
        failed(&run(Task::Mkdir {
            path: directory.to_string_lossy().into_owned(),
        }));

        let touched = source.join("touch me.txt");
        succeeded(&run(Task::Touch {
            path: touched.to_string_lossy().into_owned(),
            update_existing: false,
        }));
        fs::write(&touched, b"keep").unwrap();
        let old = UNIX_EPOCH + Duration::from_secs(1_577_836_800);
        OpenOptions::new()
            .write(true)
            .open(&touched)
            .unwrap()
            .set_times(FileTimes::new().set_modified(old))
            .unwrap();
        let before = fs::metadata(&touched).unwrap().modified().unwrap();
        failed(&run(Task::Touch {
            path: touched.to_string_lossy().into_owned(),
            update_existing: false,
        }));
        assert_eq!(fs::read(&touched).unwrap(), b"keep");
        assert_eq!(fs::metadata(&touched).unwrap().modified().unwrap(), before);
        succeeded(&run(Task::Touch {
            path: touched.to_string_lossy().into_owned(),
            update_existing: true,
        }));
        assert_eq!(fs::read(&touched).unwrap(), b"keep");
        assert!(fs::metadata(&touched).unwrap().modified().unwrap() > before);

        fs::write(source.join("copy skip.txt"), b"source").unwrap();
        fs::write(destination.join("copy skip.txt"), b"target").unwrap();
        // BSD cp возвращает 1 при пропуске существующей цели, но не меняет файлы.
        failed(&run(Task::Copy {
            sources: vec![source.join("copy skip.txt").to_string_lossy().into_owned()],
            destination: destination.to_string_lossy().into_owned(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        }));
        assert_eq!(
            fs::read(destination.join("copy skip.txt")).unwrap(),
            b"target"
        );
        assert_eq!(fs::read(source.join("copy skip.txt")).unwrap(), b"source");

        fs::write(source.join("same metadata.txt"), b"old").unwrap();
        fs::write(destination.join("same metadata.txt"), b"new").unwrap();
        for path in [
            source.join("same metadata.txt"),
            destination.join("same metadata.txt"),
        ] {
            OpenOptions::new()
                .write(true)
                .open(path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(old))
                .unwrap();
        }
        succeeded(&run(Task::Copy {
            sources: vec![source
                .join("same metadata.txt")
                .to_string_lossy()
                .into_owned()],
            destination: destination.to_string_lossy().into_owned(),
            overwrite: true,
            base: String::new(),
            renamed: vec![],
        }));
        assert_eq!(
            fs::read(destination.join("same metadata.txt")).unwrap(),
            b"old"
        );

        fs::write(source.join("move skip.txt"), b"source").unwrap();
        fs::write(destination.join("move skip.txt"), b"target").unwrap();
        failed(&run(Task::Move {
            sources: vec![source.join("move skip.txt").to_string_lossy().into_owned()],
            destination: destination.to_string_lossy().into_owned(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        }));
        assert!(source.join("move skip.txt").exists());
        assert_eq!(
            fs::read(destination.join("move skip.txt")).unwrap(),
            b"target"
        );

        fs::write(source.join("move overwrite.txt"), b"source-long").unwrap();
        fs::write(destination.join("move overwrite.txt"), b"old").unwrap();
        succeeded(&run(Task::Move {
            sources: vec![source
                .join("move overwrite.txt")
                .to_string_lossy()
                .into_owned()],
            destination: destination.to_string_lossy().into_owned(),
            overwrite: true,
            base: String::new(),
            renamed: vec![],
        }));
        assert!(!source.join("move overwrite.txt").exists());
        assert_eq!(
            fs::read(destination.join("move overwrite.txt")).unwrap(),
            b"source-long"
        );

        let merge_source = root.join("merge-src");
        let merge_parent = root.join("merge-parent");
        let merge_target = merge_parent.join("merge-src");
        fs::create_dir_all(merge_source.join("sub")).unwrap();
        fs::create_dir_all(merge_target.join("sub")).unwrap();
        fs::write(merge_source.join("sub/shared.txt"), b"source").unwrap();
        fs::write(merge_source.join("new.txt"), b"new").unwrap();
        fs::write(merge_target.join("sub/shared.txt"), b"target").unwrap();
        fs::write(merge_target.join("existing.txt"), b"existing").unwrap();
        succeeded(&run(Task::Move {
            sources: vec![merge_source.to_string_lossy().into_owned()],
            destination: merge_parent.to_string_lossy().into_owned(),
            overwrite: true,
            base: String::new(),
            renamed: vec![],
        }));
        assert!(!merge_source.exists());
        assert_eq!(
            fs::read(merge_target.join("sub/shared.txt")).unwrap(),
            b"source"
        );
        assert_eq!(
            fs::read(merge_target.join("existing.txt")).unwrap(),
            b"existing"
        );
        assert_eq!(fs::read(merge_target.join("new.txt")).unwrap(), b"new");

        let rename_source = source.join("rename me.txt");
        let rename_target = source.join("renamed.txt");
        fs::write(&rename_source, b"source").unwrap();
        fs::write(&rename_target, b"target").unwrap();
        failed(&run(Task::Rename {
            from: rename_source.to_string_lossy().into_owned(),
            to: rename_target.to_string_lossy().into_owned(),
            overwrite: false,
        }));
        assert!(rename_source.exists());
        assert_eq!(fs::read(&rename_target).unwrap(), b"target");
        succeeded(&run(Task::Rename {
            from: rename_source.to_string_lossy().into_owned(),
            to: rename_target.to_string_lossy().into_owned(),
            overwrite: true,
        }));
        assert!(!rename_source.exists());
        assert_eq!(fs::read(&rename_target).unwrap(), b"source");

        let batch_source = root.join("batch");
        let batch_destination = root.join("batch-out");
        fs::create_dir_all(&batch_source).unwrap();
        fs::create_dir_all(&batch_destination).unwrap();
        let sources = (0..70)
            .map(|index| {
                batch_source
                    .join(format!("f{index}.txt"))
                    .to_string_lossy()
                    .into_owned()
            })
            .collect::<Vec<_>>();
        for (index, path) in sources.iter().enumerate() {
            fs::write(path, format!("{index}")).unwrap();
        }
        let task = Task::Copy {
            sources,
            destination: batch_destination.to_string_lossy().into_owned(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        assert_eq!(plan(&task).len(), 1 + 2 + 70 + 1);
        succeeded(&run(task));
        for index in 0..70 {
            assert_eq!(
                fs::read(batch_destination.join(format!("f{index}.txt"))).unwrap(),
                format!("{index}").as_bytes()
            );
        }

        succeeded(&run(Task::Delete {
            paths: vec![batch_source.join("f0.txt").to_string_lossy().into_owned()],
            permanent: true,
        }));
        assert!(!batch_source.join("f0.txt").exists());
        fs::remove_dir_all(&root).unwrap();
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
                // Внутренний CLI публикации живёт в бинарнике приложения:
                // тестовый harness этого флага не знает и отвечает кодом 101.
                // Прогон идёт на той же машине, где лежит песочница, поэтому
                // вызываем тот же код напрямую в процессе.
                if command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG) {
                    let request = crate::publish::PublishRequest {
                        from: command.args[1].clone().into(),
                        to: command.args[2].clone().into(),
                        overwrite: command.args[3] == "true",
                    };
                    if let Err(error) = crate::publish::run(&request) {
                        panic!("шаг {:?}: {error}", command.label);
                    }
                    continue;
                }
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
            base: String::new(),
            renamed: vec![],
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
            base: String::new(),
            renamed: vec![],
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
        // Корзина на macOS идёт через NSFileManager: если системный API не
        // сработает, это увидим здесь как падение шага, а не как молчание.
        step(Task::Delete {
            paths: vec![inside("in/c.txt")],
            permanent: false,
        });
        assert!(
            !exists(&inside("in/c.txt")),
            "NSFileManager не убрал файл из каталога"
        );
        shell(&format!("rm -rf {root}"));
    }
}
