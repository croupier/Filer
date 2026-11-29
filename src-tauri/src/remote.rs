//! Просмотр удалённых каталогов через нативный OpenSSH.

use crate::files::{
    Conflict, CreatePreflight, LocalEntry, RenamePreflight, TransferBlock, TransferPreflight,
};
use crate::platform::{ExternalCommand, Task};
use crate::sync::Endpoint;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::async_runtime::spawn_blocking;

/// Команды создания/переименования/удаления на удалённой стороне. Copy/move
/// планируются в sync.rs, локальные задачи возвращают None.
pub fn plan_task(task: &Task) -> Option<Vec<ExternalCommand>> {
    match task {
        Task::Rename {
            from,
            to,
            overwrite,
        } => {
            let (
                Endpoint::Remote {
                    host,
                    path: from_path,
                },
                Endpoint::Remote {
                    host: to_host,
                    path: to_path,
                },
            ) = (Endpoint::parse(from), Endpoint::parse(to))
            else {
                return Some(Vec::new());
            };
            if host != to_host {
                return Some(Vec::new());
            }
            let source = crate::sync::sh_quote(&from_path);
            let target = crate::sync::sh_quote(&to_path);
            let script = if *overwrite {
                format!("mv -f -- {source} {target}")
            } else {
                format!(
                    "if [ -e {target} ] || [ -L {target} ]; then echo 'error: target exists' >&2; exit 1; fi; mv -- {source} {target}"
                )
            };
            Some(vec![ssh_command("Переименовать", &host, &script)])
        }
        Task::Mkdir { path } => {
            let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
                return None;
            };
            Some(vec![ssh_command(
                "Создать каталог",
                &host,
                &format!("mkdir -- {}", crate::sync::sh_quote(&path)),
            )])
        }
        Task::Touch {
            path,
            update_existing,
        } => {
            let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
                return None;
            };
            let quoted = crate::sync::sh_quote(&path);
            let script = if *update_existing {
                format!("touch -- {quoted}")
            } else {
                format!(
                    "if [ -e {quoted} ] || [ -L {quoted} ]; then echo 'error: target exists' >&2; exit 1; fi; touch -- {quoted}"
                )
            };
            Some(vec![ssh_command("Создать файл", &host, &script)])
        }
        Task::Delete { paths, permanent } => {
            if !paths.iter().all(|path| Endpoint::parse(path).is_remote()) {
                return None;
            }
            if !permanent {
                return Some(Vec::new());
            }
            Some(
                paths
                    .iter()
                    .map(|path| {
                        let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
                            unreachable!();
                        };
                        ssh_command(
                            "Удалить",
                            &host,
                            &format!("rm -rf -- {}", crate::sync::sh_quote(&path)),
                        )
                    })
                    .collect(),
            )
        }
        _ => None,
    }
}

pub(crate) fn ssh_command(label: &str, host: &str, script: &str) -> ExternalCommand {
    ExternalCommand::new(
        label,
        "ssh",
        &[
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "ServerAliveInterval=10",
            "-o",
            "ServerAliveCountMax=3",
            host,
            script,
        ],
    )
}

#[tauri::command]
pub async fn remote_home(host: String) -> Result<String, String> {
    spawn_blocking(move || home(&host))
        .await
        .map_err(|error| format!("SSH-запрос прерван: {error}"))?
}

#[tauri::command]
pub async fn list_remote_directory(path: String) -> Result<Vec<LocalEntry>, String> {
    spawn_blocking(move || list(&path))
        .await
        .map_err(|error| format!("SSH-запрос прерван: {error}"))?
}

#[tauri::command]
pub async fn remote_parent_directory(path: String) -> Result<Option<String>, String> {
    Ok(parent(&path))
}

#[tauri::command]
pub async fn prepare_remote_transfer(
    sources: Vec<String>,
    destination: String,
    move_files: bool,
) -> Result<TransferPreflight, String> {
    spawn_blocking(move || find_remote_transfer(&sources, &destination, move_files))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

#[tauri::command]
pub async fn prepare_remote_rename(from: String, to: String) -> Result<RenamePreflight, String> {
    spawn_blocking(move || find_remote_rename(&from, &to))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

#[tauri::command]
pub async fn prepare_remote_create(
    path: String,
    directory: bool,
) -> Result<CreatePreflight, String> {
    spawn_blocking(move || find_remote_create(&path, directory))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

fn find_remote_rename(from: &str, to: &str) -> Result<RenamePreflight, String> {
    let (
        Endpoint::Remote { host, path: source },
        Endpoint::Remote {
            host: target_host,
            path: target,
        },
    ) = (Endpoint::parse(from), Endpoint::parse(to))
    else {
        return Err("Переименование пока поддерживается только внутри SSH-сервера".into());
    };
    if host != target_host {
        return Err("Переименование между разными SSH-серверами пока не поддерживается".into());
    }
    let source_parent = Path::new(&source)
        .parent()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/".into());
    let target_parent = Path::new(&target)
        .parent()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/".into());
    if normalized_remote(&source_parent) != normalized_remote(&target_parent) {
        return Err("Переименование возможно только внутри одного каталога".into());
    }
    let source_is_dir =
        remote_kind(&host, &source, false)?.ok_or_else(|| format!("{from}: источник не найден"))?;
    let target_kind = remote_kind(&host, &target, true)?;
    let same = target_kind.is_some() && normalized_remote(&source) == normalized_remote(&target);
    let compatible = target_kind.is_none_or(|kind| kind == source_is_dir);
    Ok(RenamePreflight {
        exists: target_kind.is_some(),
        same,
        compatible,
    })
}

fn find_remote_create(path: &str, directory: bool) -> Result<CreatePreflight, String> {
    let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
        return Err(format!("{path}: это не удалённый путь"));
    };
    let parent = Path::new(&path)
        .parent()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/".into());
    if remote_kind(&host, &parent, false)? != Some(true) {
        return Err(format!("{host}:{parent}: родитель не является каталогом"));
    }
    let target = remote_kind(&host, &path, true)?;
    let compatible = target.is_none_or(|is_dir| is_dir == directory);
    Ok(CreatePreflight {
        exists: target.is_some(),
        compatible,
    })
}

fn find_remote_transfer(
    sources: &[String],
    destination: &str,
    move_files: bool,
) -> Result<TransferPreflight, String> {
    let to = Endpoint::parse(destination);
    let mut conflicts = Vec::new();
    let mut blocked = Vec::new();
    for source in sources {
        let from = Endpoint::parse(source);
        let source_path = match &from {
            Endpoint::Local(path) => path.clone(),
            Endpoint::Remote { path, .. } => PathBuf::from(path),
        };
        let name = source_path
            .file_name()
            .ok_or_else(|| format!("{source}: у источника нет имени"))?
            .to_string_lossy()
            .into_owned();
        let source_is_dir = match &from {
            Endpoint::Local(path) => fs::metadata(path)
                .map_err(|error| format!("{}: {error}", path.display()))?
                .is_dir(),
            Endpoint::Remote { host, path } => remote_kind(host, path, false)?
                .ok_or_else(|| format!("{source}: источник не найден"))?,
        };

        if let (
            Endpoint::Remote {
                host: from_host,
                path: from_path,
            },
            Endpoint::Remote {
                host: to_host,
                path: to_path,
            },
        ) = (&from, &to)
        {
            if from_host == to_host && source_is_dir && remote_inside(from_path, to_path) {
                blocked.push(TransferBlock {
                    source: source.clone(),
                    reason: "каталог нельзя обработать внутрь самого себя".into(),
                });
                continue;
            }
            if from_host == to_host && normalized_remote(from_path) == normalized_remote(to_path) {
                blocked.push(TransferBlock {
                    source: source.clone(),
                    reason: "источник и приёмник — один и тот же объект".into(),
                });
                continue;
            }
        }

        let (target, target_is_dir) = match &to {
            Endpoint::Local(path) => {
                let target = path.join(&name);
                let is_dir = match fs::symlink_metadata(&target) {
                    Ok(metadata) => Some(metadata.is_dir()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                    Err(error) => return Err(format!("{}: {error}", target.display())),
                };
                (target.to_string_lossy().into_owned(), is_dir)
            }
            Endpoint::Remote { host, path } => {
                let remote_target = join_remote(path, &name);
                (
                    format!("{host}:{remote_target}"),
                    remote_kind(host, &remote_target, true)?,
                )
            }
        };

        if let Some(target_is_dir) = target_is_dir {
            if source_is_dir != target_is_dir {
                blocked.push(TransferBlock {
                    source: source.clone(),
                    reason: "в приёмнике объект с тем же именем, но другого типа".into(),
                });
            } else if move_files && source_is_dir {
                blocked.push(TransferBlock {
                    source: source.clone(),
                    reason: "каталог с таким именем уже есть; объединение при перемещении пока не выполняется".into(),
                });
            } else {
                conflicts.push(Conflict {
                    name,
                    source: source.clone(),
                    target,
                    source_is_dir,
                    target_is_dir,
                });
            }
        }
    }
    Ok(TransferPreflight { conflicts, blocked })
}

fn remote_kind(host: &str, path: &str, require_parent: bool) -> Result<Option<bool>, String> {
    let quoted = crate::sync::sh_quote(path);
    let parent_check = if require_parent {
        let parent = Path::new(path)
            .parent()
            .map(|value| value.to_string_lossy().into_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "/".into());
        format!("[ -d {} ] || exit 1;", crate::sync::sh_quote(&parent))
    } else {
        String::new()
    };
    let script = format!(
        "{parent_check} if [ -L {quoted} ]; then printf f; elif [ -d {quoted} ]; then printf d; elif [ -e {quoted} ]; then printf f; else printf missing; fi"
    );
    match ssh_output(host, &script)?.trim() {
        "d" => Ok(Some(true)),
        "f" => Ok(Some(false)),
        "missing" => Ok(None),
        other => Err(format!("SSH {host}: неизвестный тип объекта: {other}")),
    }
}

fn normalized_remote(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        "/"
    } else {
        trimmed
    }
}

fn remote_inside(source: &str, destination: &str) -> bool {
    let source = normalized_remote(source);
    let destination = normalized_remote(destination);
    source == "/" || destination == source || destination.starts_with(&format!("{source}/"))
}

fn join_remote(base: &str, name: &str) -> String {
    if base == "/" {
        format!("/{name}")
    } else {
        format!("{}/{name}", base.trim_end_matches('/'))
    }
}

fn home(host: &str) -> Result<String, String> {
    let output = ssh_output(host, "pwd")?;
    let path = output.trim().to_string();
    if path.is_empty() || path.chars().any(char::is_control) {
        return Err(format!(
            "SSH {host}: удалённый home не вернул безопасный путь"
        ));
    }
    Ok(path)
}

fn parent(path: &str) -> Option<String> {
    let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
        return None;
    };
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let parent = Path::new(trimmed).parent()?.to_string_lossy().into_owned();
    let parent = if parent.is_empty() { "/" } else { &parent };
    Some(format!("{host}:{parent}"))
}

fn list(path: &str) -> Result<Vec<LocalEntry>, String> {
    let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
        return Err(format!("{path}: это не удалённый путь host:/path"));
    };
    if path.contains(['\n', '\r']) {
        return Err("Удалённый путь не должен содержать перевод строки".into());
    }
    let cd = if path.is_empty() {
        String::new()
    } else {
        format!("cd {} || exit 1;", crate::sync::sh_quote(&path))
    };
    let script = format!(
        r#"{cd}
pwd
find . -mindepth 1 -maxdepth 1 -print | while IFS= read -r item; do
  name=${{item#./}}
  if [ -d "$item" ] && [ ! -L "$item" ]; then
    kind=d
    size=0
  else
    kind=f
    size=$(wc -c < "$item" 2>/dev/null || printf '0')
  fi
  mtime=$(stat -c %Y "$item" 2>/dev/null || stat -f %m "$item" 2>/dev/null || printf '0')
  printf '%s\t%s\t%s\t%s\n' "$kind" "$size" "$mtime" "$name"
done"#
    );
    let output = ssh_output(&host, &script)?;
    parse_listing(&host, &output)
}

fn ssh_output(host: &str, script: &str) -> Result<String, String> {
    if !crate::sync::valid_ssh_host(host) {
        return Err(format!("Недопустимый SSH-хост: {host}"));
    }
    let output = Command::new("ssh")
        .args([
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "ServerAliveInterval=10",
            "-o",
            "ServerAliveCountMax=3",
            host,
            script,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|error| format!("не удалось запустить ssh: {error}"))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(format!("SSH {host}: {}", detail.trim()));
    }
    let stdout = String::from_utf8(output.stdout)
        .map_err(|_| format!("SSH {host}: вывод содержит не-UTF8 данные; операция остановлена"))?;
    Ok(stdout)
}

fn parse_listing(host: &str, output: &str) -> Result<Vec<LocalEntry>, String> {
    let mut lines = output.lines();
    let resolved = lines
        .next()
        .ok_or_else(|| format!("SSH {host}: пустой ответ каталога"))?
        .trim_end_matches('\r');
    if resolved.is_empty() {
        return Err(format!("SSH {host}: не вернулся текущий каталог"));
    }

    let mut entries = Vec::new();
    for line in lines {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        let mut fields = line.splitn(4, '\t');
        let kind = fields.next().unwrap_or_default();
        let size = fields.next().unwrap_or_default();
        let modified = fields.next().unwrap_or_default();
        let name = fields.next().unwrap_or_default();
        if !matches!(kind, "d" | "f") || name.is_empty() {
            return Err(format!("SSH {host}: неразобрана строка списка: {line}"));
        }
        let is_dir = kind == "d";
        let base = format!("{host}:{}", resolved.trim_end_matches('/'));
        let full = if resolved == "/" {
            format!("{host}:/{name}")
        } else {
            format!("{base}/{name}")
        };
        entries.push(LocalEntry {
            name: name.to_string(),
            path: full,
            is_dir,
            size: (!is_dir).then(|| size.trim().parse::<u64>().unwrap_or(0)),
            modified: modified
                .trim()
                .parse::<u64>()
                .ok()
                .map(|value| value * 1000),
            read_only: false,
            hidden: name.starts_with('.'),
            extension: Path::new(name)
                .extension()
                .and_then(|value| value.to_str())
                .map(str::to_lowercase),
            unavailable: false,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_home_rejects_option_like_host_before_spawning_ssh() {
        assert!(home("-oProxyCommand=whoami").is_err());
    }

    #[test]
    fn remote_task_planner_uses_literal_ssh_paths() {
        let mkdir = plan_task(&Task::Mkdir {
            path: "macmini:/tmp/a b".into(),
        })
        .unwrap();
        assert_eq!(mkdir[0].program, "ssh");
        assert!(mkdir[0]
            .args
            .last()
            .unwrap()
            .contains("mkdir -- '/tmp/a b'"));

        let touch = plan_task(&Task::Touch {
            path: "macmini:/tmp/a b.txt".into(),
            update_existing: false,
        })
        .unwrap();
        assert!(touch[0].args.last().unwrap().contains("target exists"));
        let rename = plan_task(&Task::Rename {
            from: "macmini:/tmp/a.txt".into(),
            to: "macmini:/tmp/b.txt".into(),
            overwrite: true,
        })
        .unwrap();
        assert!(rename[0]
            .args
            .last()
            .unwrap()
            .contains("mv -f -- '/tmp/a.txt' '/tmp/b.txt'"));
        let recycle = plan_task(&Task::Delete {
            paths: vec!["macmini:/tmp/a.txt".into()],
            permanent: false,
        })
        .unwrap();
        assert!(recycle.is_empty());
    }

    #[test]
    fn parses_remote_rows_and_preserves_spaces() {
        let output = "/home/alex\nf\t12\t1700000000\tread me.txt\nd\t0\t1700000001\tfolder\n";
        let entries = parse_listing("macmini", output).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "folder");
        assert_eq!(entries[0].path, "macmini:/home/alex/folder");
        assert_eq!(entries[1].name, "read me.txt");
        assert_eq!(entries[1].path, "macmini:/home/alex/read me.txt");
        assert_eq!(entries[1].size, Some(12));
        assert_eq!(entries[1].modified, Some(1_700_000_000_000));
    }

    #[test]
    fn ambiguous_remote_listing_is_rejected() {
        let output = "/home/alex\nf\t1\t1700000000\tgood.txt\nf\t1\t1700000000\n";
        assert!(parse_listing("macmini", output).is_err());
    }

    #[test]
    fn remote_parent_stops_at_root() {
        assert_eq!(parent("macmini:/home/alex"), Some("macmini:/home".into()));
        assert_eq!(parent("macmini:/home"), Some("macmini:/".into()));
        assert_eq!(parent("macmini:/"), None);
        assert_eq!(parent("macmini:"), None);
        assert_eq!(parent(r"C:\Users\a"), None);
    }

    #[test]
    fn remote_path_helpers_cover_root_and_nested_paths() {
        assert_eq!(join_remote("/", "a.txt"), "/a.txt");
        assert_eq!(join_remote("/tmp/out/", "a.txt"), "/tmp/out/a.txt");
        assert!(remote_inside("/tmp/src", "/tmp/src/out"));
        assert!(remote_inside("/", "/tmp/out"));
        assert!(!remote_inside("/tmp/src", "/tmp/other"));
    }

    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_listing_runs_on_the_test_machine() {
        use std::process::Command;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let quoted = crate::sync::sh_quote(&path);
        let file = crate::sync::sh_quote(&format!("{path}/read me.txt"));
        let deep = crate::sync::sh_quote(&format!("{path}/sub/deep.txt"));
        shell(&format!(
            "rm -rf {quoted} && mkdir -p {quoted}/sub && printf x > {file} && printf y > {deep}"
        ));

        let entries = list(&target).unwrap();
        assert!(entries.iter().any(|entry| entry.name == "read me.txt"));
        assert!(entries
            .iter()
            .any(|entry| entry.name == "sub" && entry.is_dir));
        assert!(home(&host).unwrap().starts_with('/'));
        let expected_parent = Path::new(&path)
            .parent()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(parent(&target), Some(format!("{host}:{expected_parent}")));
        shell(&format!("rm -rf {quoted}"));
    }

    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_copy_runs_between_local_sandbox_and_mac() {
        use std::process::Command;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let run_copy = |use_rsync: bool, task: crate::platform::Task| {
            let commands = if use_rsync {
                crate::sync::remote_copy_commands(&task).unwrap()
            } else {
                crate::sync::remote_copy_commands_with(&task, false).unwrap()
            };
            for command in commands {
                let output = Command::new(command.program)
                    .args(command.args)
                    .output()
                    .unwrap();
                assert!(
                    output.status.success(),
                    "{}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
        };

        let root = crate::test_sandbox("remote-copy-local");
        let _ = fs::remove_dir_all(&root);
        let upload = root.join("upload.txt");
        let download_dir = root.join("download");
        fs::create_dir_all(&download_dir).unwrap();
        fs::write(&upload, b"local-data").unwrap();
        let quoted = crate::sync::sh_quote(&path);
        shell(&format!("rm -rf {quoted} && mkdir -p {quoted}"));

        let upload_task = crate::platform::Task::Copy {
            sources: vec![upload.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: false,
        };
        let preflight =
            find_remote_transfer(&[upload.to_string_lossy().into_owned()], &target, false).unwrap();
        assert!(preflight.conflicts.is_empty());
        run_copy(false, upload_task);
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/upload.txt"))
                )
            )
            .unwrap()
            .trim(),
            "local-data"
        );
        let conflict =
            find_remote_transfer(&[upload.to_string_lossy().into_owned()], &target, false).unwrap();
        assert_eq!(conflict.conflicts.len(), 1);
        fs::write(&upload, b"changed").unwrap();
        run_copy(
            true,
            crate::platform::Task::Copy {
                sources: vec![upload.to_string_lossy().into_owned()],
                destination: target.clone(),
                overwrite: false,
            },
        );
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/upload.txt"))
                ),
            )
            .unwrap()
            .trim(),
            "local-data"
        );
        let fallback_conflict = crate::platform::Task::Copy {
            sources: vec![upload.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: false,
        };
        let mut previous_ok = true;
        let mut install_failed = false;
        for command in crate::sync::remote_copy_commands_with(&fallback_conflict, false).unwrap() {
            if !previous_ok && command.requires_success {
                continue;
            }
            let output = Command::new(command.program)
                .args(command.args)
                .output()
                .unwrap();
            previous_ok = output.status.success();
            if command.label == "Завершить копирование" {
                install_failed = !previous_ok;
            }
        }
        assert!(
            install_failed,
            "fallback не должен перезаписать занятую цель"
        );
        assert!(upload.exists());
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/upload.txt"))
                ),
            )
            .unwrap()
            .trim(),
            "local-data"
        );

        let remote_file = format!("{path}/remote.txt");
        shell(&format!(
            "printf remote-data > {}",
            crate::sync::sh_quote(&remote_file)
        ));
        let download_task = crate::platform::Task::Copy {
            sources: vec![format!("{host}:{remote_file}")],
            destination: download_dir.to_string_lossy().into_owned(),
            overwrite: false,
        };
        run_copy(false, download_task);
        assert_eq!(
            fs::read(download_dir.join("remote.txt")).unwrap(),
            b"remote-data"
        );

        let tree = root.join("tree");
        fs::create_dir_all(tree.join("nested")).unwrap();
        fs::write(tree.join("nested/local.txt"), b"tree-local").unwrap();
        run_copy(
            false,
            crate::platform::Task::Copy {
                sources: vec![tree.to_string_lossy().into_owned()],
                destination: target.clone(),
                overwrite: false,
            },
        );
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/tree/nested/local.txt"))
                ),
            )
            .unwrap()
            .trim(),
            "tree-local"
        );
        let remote_tree = format!("{path}/remote-tree");
        let remote_tree_quoted = crate::sync::sh_quote(&remote_tree);
        shell(&format!(
            "mkdir -p {remote_tree_quoted} && printf tree-remote > {remote_tree_quoted}/deep.txt"
        ));
        run_copy(
            false,
            crate::platform::Task::Copy {
                sources: vec![format!("{host}:{remote_tree}")],
                destination: download_dir.to_string_lossy().into_owned(),
                overwrite: false,
            },
        );
        assert_eq!(
            fs::read(download_dir.join("remote-tree/deep.txt")).unwrap(),
            b"tree-remote"
        );

        shell(&format!("rm -rf {quoted}"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_move_runs_between_local_sandbox_and_mac() {
        use std::process::Command;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let run_task = |task: crate::platform::Task| {
            let mut previous_ok = true;
            for command in crate::platform::plan(&task) {
                if !previous_ok && command.requires_success {
                    continue;
                }
                let output = Command::new(command.program)
                    .args(command.args)
                    .output()
                    .unwrap();
                previous_ok = output.status.success();
                assert!(previous_ok, "{}", String::from_utf8_lossy(&output.stderr));
            }
        };

        let root = crate::test_sandbox("remote-move-local");
        let _ = fs::remove_dir_all(&root);
        let upload = root.join("upload.txt");
        let download_dir = root.join("download");
        fs::create_dir_all(&download_dir).unwrap();
        fs::write(&upload, b"move-local").unwrap();
        let quoted = crate::sync::sh_quote(&path);
        shell(&format!("rm -rf {quoted} && mkdir -p {quoted}"));

        run_task(crate::platform::Task::Move {
            sources: vec![upload.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: false,
        });
        assert!(!upload.exists());
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/upload.txt"))
                ),
            )
            .unwrap()
            .trim(),
            "move-local"
        );

        let remote_file = format!("{path}/remote.txt");
        shell(&format!(
            "printf move-remote > {}",
            crate::sync::sh_quote(&remote_file)
        ));
        run_task(crate::platform::Task::Move {
            sources: vec![format!("{host}:{remote_file}")],
            destination: download_dir.to_string_lossy().into_owned(),
            overwrite: false,
        });
        assert_eq!(
            fs::read(download_dir.join("remote.txt")).unwrap(),
            b"move-remote"
        );
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "if [ -e {} ]; then echo yes; fi",
                    crate::sync::sh_quote(&remote_file)
                ),
            )
            .unwrap()
            .trim(),
            ""
        );

        shell(&format!("rm -rf {quoted}"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_file_commands_run_on_the_test_machine() {
        use std::process::Command;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let run = |task: Task| {
            for command in plan_task(&task).unwrap() {
                let output = Command::new(command.program)
                    .args(command.args)
                    .output()
                    .unwrap();
                if !output.status.success() {
                    return false;
                }
            }
            true
        };
        let quoted = crate::sync::sh_quote(&path);
        shell(&format!("rm -rf {quoted} && mkdir -p {quoted}"));

        let directory = format!("{host}:{path}/folder");
        assert!(!find_remote_create(&directory, true).unwrap().exists);
        assert!(run(Task::Mkdir {
            path: directory.clone()
        }));
        assert!(!run(Task::Mkdir {
            path: directory.clone()
        }));

        let file = format!("{host}:{path}/a.txt");
        assert!(run(Task::Touch {
            path: file.clone(),
            update_existing: false,
        }));
        shell(&format!(
            "printf keep > {}",
            crate::sync::sh_quote(&format!("{path}/a.txt"))
        ));
        assert!(!run(Task::Touch {
            path: file.clone(),
            update_existing: false,
        }));
        assert_eq!(
            ssh_output(
                &host,
                &format!("cat {}", crate::sync::sh_quote(&format!("{path}/a.txt")))
            )
            .unwrap()
            .trim(),
            "keep"
        );
        assert!(run(Task::Touch {
            path: file.clone(),
            update_existing: true,
        }));

        let renamed = format!("{host}:{path}/b.txt");
        assert!(run(Task::Rename {
            from: file.clone(),
            to: renamed.clone(),
            overwrite: false,
        }));
        shell(&format!(
            "printf target > {}",
            crate::sync::sh_quote(&format!("{path}/c.txt"))
        ));
        assert!(!run(Task::Rename {
            from: renamed.clone(),
            to: format!("{host}:{path}/c.txt"),
            overwrite: false,
        }));
        assert!(run(Task::Rename {
            from: renamed.clone(),
            to: format!("{host}:{path}/c.txt"),
            overwrite: true,
        }));
        assert_eq!(
            ssh_output(
                &host,
                &format!("cat {}", crate::sync::sh_quote(&format!("{path}/c.txt")))
            )
            .unwrap()
            .trim(),
            "keep"
        );
        assert!(run(Task::Delete {
            paths: vec![format!("{host}:{path}/c.txt")],
            permanent: true,
        }));
        assert!(ssh_output(
            &host,
            &format!(
                "if [ -e {} ]; then echo yes; fi",
                crate::sync::sh_quote(&format!("{path}/c.txt"))
            ),
        )
        .unwrap()
        .trim()
        .is_empty());

        shell(&format!("rm -rf {quoted}"));
    }
}
