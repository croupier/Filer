//! Просмотр удалённых каталогов через нативный OpenSSH.

use crate::capacity::{
    capacity_for_path, estimate_path, evaluate_capacity, parse_df_blocks, parse_df_inodes,
    Capacity, TransferCapacity,
};
use crate::files::{
    ensure_selection_limit, Conflict, CreatePreflight, DirectoryPage, LocalEntry, RenamePreflight,
    TransferBlock, TransferPreflight, DEFAULT_DIRECTORY_LIMIT, MAX_DIRECTORY_LIMIT,
    MAX_SELECTION_ENTRIES,
};
use crate::platform::{quiet_command, ExternalCommand, Task};
use crate::sync::Endpoint;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, TryRecvError};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;
// `Instant` нужен только тестам ожидания: бездействие внешних команд считает
// сам внешний слой, поэтому в непроверяемом сборке импорт не используется.
#[cfg(test)]
use std::time::Instant;
use tauri::async_runtime::spawn_blocking;
use tauri::{AppHandle, Emitter};

/// Команды создания/переименования/удаления на удалённой стороне. Copy/move
/// планируются в sync.rs, локальные задачи возвращают None.
pub fn plan_task(task: &Task) -> Option<Vec<ExternalCommand>> {
    match task {
        Task::Rename {
            from,
            to,
            overwrite,
        } => {
            let (from_ep, to_ep) = (Endpoint::parse(from), Endpoint::parse(to));
            let (
                Endpoint::Remote {
                    host,
                    path: from_path,
                },
                Endpoint::Remote {
                    host: to_host,
                    path: to_path,
                },
            ) = (&from_ep, &to_ep)
            else {
                // Локальная пара — план у платформы (win/mac/linux). Возврат
                // Some(пусто) здесь превращал обычное переименование в задачу
                // «не содержит ни одной команды».
                return if from_ep.is_remote() || to_ep.is_remote() {
                    Some(Vec::new())
                } else {
                    None
                };
            };
            if host != to_host {
                return Some(Vec::new());
            }
            // mv каталога на существующий каталог не заменяет его, а кладёт
            // источник внутрь как to/from, и задача завершается кодом 0.
            // remote_publish делает то же, что локальная публикация: атомарную
            // установку с merge приоритетом источника и откатом цели.
            Some(vec![crate::sync::remote_publish(
                host,
                from_path,
                to_path,
                *overwrite,
                crate::sync::PublishSource::User,
            )])
        }
        Task::RenameMany { pairs } => {
            // Полностью локальная группа обязана уйти платформе: возврат Some(пусто)
            // превратил бы обычный Ctrl+M в «задачу без ни одной команды».
            let remote = pairs.iter().any(|pair| {
                matches!(Endpoint::parse(&pair.from), Endpoint::Remote { .. })
                    || matches!(Endpoint::parse(&pair.to), Endpoint::Remote { .. })
            });
            if !remote {
                return None;
            }
            // Регистровые строки разводим через промежуточное имя безусловно:
            // различает ли та файловая система регистр, локальная панель не знает,
            // а прямой `mv` на случай-нечувствительной системе — запись сама в себя.
            let mut host: Option<String> = None;
            let mut commands = Vec::new();
            for (from, to, _) in crate::platform::rename_many_steps(pairs, true) {
                let (from_ep, to_ep) = (Endpoint::parse(&from), Endpoint::parse(&to));
                let (
                    Endpoint::Remote {
                        host: from_host,
                        path: from_path,
                    },
                    Endpoint::Remote {
                        host: to_host,
                        path: to_path,
                    },
                ) = (&from_ep, &to_ep)
                else {
                    return Some(Vec::new());
                };
                if from_host != to_host || host.as_deref().is_some_and(|known| known != from_host) {
                    // Другая машина или смена машины внутри набора — это перенос по
                    // сети, а не переименование. Исполнять его `mv` нельзя.
                    return Some(Vec::new());
                }
                host = Some(from_host.clone());
                commands.push(remote_rename(from_host, from_path, to_path));
            }
            Some(commands)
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

/// Один шаг группового переименования на той стороне. Проверка занятости входит в
/// скрипт, а не отдана `mv`: на POSIX `mv a b` при каталоге `b` кладёт `a` внутрь
/// и выходит с кодом 0 — имя «пропало» без ошибки. `ln`-публикация, как в
/// `Task::Rename`, здесь не нужна: строка плана всегда остаётся в одном каталоге
/// (приёмник — имя, а не путь), поэтому `mv` = `rename(2)` = атомарно, а `ln` для
/// каталогов недоступен вовсе и на SMB-монтированиях той же машины падает.
fn remote_rename(host: &str, from: &str, to: &str) -> ExternalCommand {
    let script = format!(
        r#"set -e
from={from}
to={to}
if [ ! -e "$from" ] && [ ! -L "$from" ]; then echo "error: нет источника: $from" >&2; exit 1; fi
if [ -e "$to" ] || [ -L "$to" ]; then echo "error: приёмник занят: $to" >&2; exit 1; fi
mv -- "$from" "$to""#,
        from = crate::sync::sh_quote(from),
        to = crate::sync::sh_quote(to),
    );
    ssh_command("Переименовать", host, &script).writes_receiver()
}

/// Локальные каталоги, которых нет в PATH неинтерактивного shell, поднимаемого
/// sshd. Терминальная сессия получает их через `~/.bashrc`, `/etc/paths.d` или
/// профиль пользователя, а `ssh host 'команда'` — нет. Замер на тестовой macOS:
/// `ssh … 'echo $PATH'` даёт `/usr/bin:/bin:/usr/sbin:/sbin`, `command -v rclone`
/// в нём пуст, хотя `zsh -lc` того же пользователя отвечает
/// `/opt/homebrew/bin/rclone`. На FreeBSD пакетные `rsync` и `tar` живут в
/// `/usr/local/bin` и вне префикса недоступны вовсе — шаг задачи упал бы с
/// `command not found` на программе, которая в терминале работает.
pub(crate) const REMOTE_EXTRA_PATH: &str = "/usr/local/bin:/usr/local/sbin:/opt/homebrew/bin";

/// Строки shell, дополняющие PATH до `REMOTE_EXTRA_PATH` и оставляющие его
/// действие для всех команд скрипта. Порядок намеренный: сначала PATH сервера,
/// наши каталоги — в конце. Так предпроверка и передача выбирают один и тот же
/// бинарник, и при этом системные `tar` и `rsync` не затемняются пакетными: на
/// тестовой macOS с префиксом `rsync` и `tar` остаются `/usr/bin`, а видимой
/// добавкой становится только то, чего в PATH sshd не было (`rclone`).
///
/// Пустой PATH сервера разворачивается в системный набор, а не в ведущее
/// двоеточие: пустой элемент пути означает поиск в текущем каталоге, куда
/// передавец мог положить программу с известным именем.
pub(crate) fn remote_path_prelude() -> String {
    format!("PATH=\"${{PATH:-/usr/bin:/bin}}:{REMOTE_EXTRA_PATH}\"\nexport PATH\n")
}

/// Тот же путь в форме однократной команды: `env PATH=… <программа>`. Нужна для
/// `--rsync-path`, где оболочка на той стороне получает одну строку без `export`,
/// и для проверки наличия `rsync`. Обе точки вывода обязаны совпадать с
/// `remote_path_prelude`, иначе план выберет движок, который передача не найдет.
pub(crate) fn remote_env_prefix() -> String {
    format!("env PATH=\"${{PATH:-/usr/bin:/bin}}:{REMOTE_EXTRA_PATH}\"")
}

/// Транспортная политика OpenSSH: одна таблица для `ssh` напрямую, для `scp` и для
/// `rsync -e`. До этой правки те же четыре `-o` повторялись в четырёх местах, а
/// `ssh_wrap` и `rsync` не получали ни одной опции — то есть политика зависела от
/// `~/.ssh/config` площадки, где может стоять `StrictHostKeyChecking accept-new`
/// или `no`.
///
/// `StrictHostKeyChecking=yes` стоит явно по замеру OpenSSH 10.5p1 (macOS,
/// 08.12.2026): при неизвестном ключе соединение отклоняется строками «No ED25519
/// host key is known for …» и «Host key verification failed.» с кодом 255, при
/// изменившемся — блоком «WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!» с
/// отпечатком сервера и адресом прежнего ключа. Молчаливого принятия нового ключа
/// нет ни в одном из этих случаев.
pub(crate) const SSH_OPTIONS: &[&str] = &[
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=8",
    "-o",
    "ServerAliveInterval=10",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "StrictHostKeyChecking=yes",
];

/// Тот же блок одной строкой: `rsync` разбирает значение `-e` как командную
/// строку. Замер openrsync (протокол 29, macOS): stderr вложенного ssh попадает в
/// вывод rsync, поэтому причина отказа остаётся читаемой и после обёртки.
pub(crate) fn rsync_transport() -> String {
    let options = SSH_OPTIONS
        .chunks(2)
        .map(|pair| format!("{} {}", pair[0], pair[1]))
        .collect::<Vec<_>>()
        .join(" ");
    format!("ssh {options}")
}

pub(crate) fn ssh_command(label: &str, host: &str, script: &str) -> ExternalCommand {
    // Префикс идёт до текста скрипта: `set -e`, trap и маркер ответа остаются в
    // своей последовательности, а назначения PATH на stdout не печатают.
    let script = format!("{}{}", remote_path_prelude(), script);
    // Опции обязаны стоять до адреса: всё, что идёт после хоста, ssh отдаёт
    // оболочке той стороны как команду.
    let mut args = SSH_OPTIONS.to_vec();
    args.extend([host, script.as_str()]);
    ExternalCommand::new(label, "ssh", &args)
}

#[tauri::command]
pub async fn remote_home(host: String) -> Result<String, String> {
    spawn_blocking(move || home(&host))
        .await
        .map_err(|error| format!("SSH-запрос прерван: {error}"))?
}

#[tauri::command]
pub async fn list_remote_directory(
    app: AppHandle,
    request_id: String,
    path: String,
    offset: usize,
    limit: usize,
    sort: String,
    direction: String,
    query: String,
    show_hidden: bool,
) -> Result<DirectoryPage, String> {
    spawn_blocking(move || {
        list_impl(
            &path,
            offset,
            Some(paged_limit(limit)),
            &sort,
            &direction,
            &query,
            show_hidden,
            Some(&request_id),
            &mut |progress| {
                let _ = app.emit(LISTING_PROGRESS_EVENT, progress);
            },
        )
    })
    .await
    .map_err(|error| format!("SSH-запрос прерван: {error}"))?
}

/// Отмена запущенного удалённого листинга. Возвращает `false`, если запрос уже
/// завершился: панель обязана отличать «остановили процесс» от «опоздали»,
/// иначе кнопка молча ничего не делает на быстрых каталогах.
#[tauri::command]
pub async fn cancel_remote_listing(request_id: String) -> Result<bool, String> {
    spawn_blocking(move || cancel_listing(&request_id))
        .await
        .map_err(|error| format!("отмена листинга прервана: {error}"))
}

#[tauri::command]
pub async fn resolve_remote_selection(
    path: String,
    query: String,
    show_hidden: bool,
) -> Result<Vec<LocalEntry>, String> {
    spawn_blocking(move || list_all(&path, &query, show_hidden))
        .await
        .map_err(|error| format!("SSH-разворачивание выделения прервано: {error}"))?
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
    base: String,
) -> Result<TransferPreflight, String> {
    spawn_blocking(move || find_remote_transfer(&sources, &destination, move_files, &base))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

#[tauri::command]
pub async fn remote_transfer_capacity(
    sources: Vec<String>,
    destination: String,
    move_files: bool,
) -> Result<TransferCapacity, String> {
    spawn_blocking(move || find_remote_capacity(&sources, &destination, move_files))
        .await
        .map_err(|error| format!("SSH-проверка места прервана: {error}"))?
}

fn find_remote_capacity(
    sources: &[String],
    destination: &str,
    _move_files: bool,
) -> Result<TransferCapacity, String> {
    let mut required_bytes = Some(0u64);
    let mut estimated_entries = Some(0u64);
    for source in sources {
        let estimate = match Endpoint::parse(source) {
            Endpoint::Local(path) => estimate_path(Path::new(&path))?,
            Endpoint::Remote { host, path } => {
                estimated_entries = None;
                remote_size(&host, &path)?
                    .map(|bytes| crate::capacity::SizeEstimate { bytes, entries: 0 })
            }
        };
        match estimate {
            Some(estimate) => {
                if let Some(total) = required_bytes.as_mut() {
                    *total = total.saturating_add(estimate.bytes);
                }
                if let Some(total) = estimated_entries.as_mut() {
                    *total = total.saturating_add(estimate.entries);
                }
            }
            None => {
                required_bytes = None;
                estimated_entries = None;
            }
        }
    }
    let capacity = match Endpoint::parse(destination) {
        Endpoint::Local(path) => capacity_for_path(&path.to_string_lossy()),
        Endpoint::Remote { host, path } => remote_capacity(&host, &path),
    };
    let inodes_applicable =
        !matches!(Endpoint::parse(destination), Endpoint::Local(_)) || !cfg!(windows);
    Ok(evaluate_capacity(
        required_bytes,
        estimated_entries,
        capacity,
        inodes_applicable,
    ))
}

fn remote_size(host: &str, path: &str) -> Result<Option<u64>, String> {
    let script = format!("du -sk -- {}", crate::sync::sh_quote(path));
    let output = ssh_output(host, &script)?;
    let blocks = output
        .split_whitespace()
        .next()
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or_else(|| format!("SSH {host}: не удалось разобрать объём источника"))?;
    Ok(blocks.checked_mul(1024))
}

fn remote_capacity(host: &str, path: &str) -> Result<Capacity, String> {
    let quoted = crate::sync::sh_quote(path);
    let blocks = ssh_output(host, &format!("df -Pk -- {quoted}"))?;
    let available_bytes = parse_df_blocks(&blocks)
        .ok_or_else(|| format!("SSH {host}: не удалось разобрать свободное место"))?;
    let free_inodes = ssh_output(host, &format!("df -Pi -- {quoted}"))
        .ok()
        .and_then(|output| parse_df_inodes(&output));
    Ok(Capacity {
        available_bytes,
        free_inodes,
    })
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
    _move_files: bool,
    base: &str,
) -> Result<TransferPreflight, String> {
    let to = Endpoint::parse(destination);
    let mut conflicts = Vec::new();
    let mut blocked = Vec::new();
    // Дубликаты имён ловим до сетевых запросов: два источника попали бы в один
    // путь приёмника, и второй молча стёр бы результат первого. С базой TC 2.3
    // сравниваются относительные пути целиком.
    let collisions = crate::platform::duplicated_transfer_names(sources, base);
    for source in sources {
        let from = Endpoint::parse(source);
        let source_path = match &from {
            Endpoint::Local(path) => path.to_string_lossy().into_owned(),
            Endpoint::Remote { path, .. } => path.clone(),
        };
        let components = crate::platform::transfer_components(&source_path, base);
        let name = components.join("/");
        if name.is_empty() {
            return Err(format!("{source}: у источника нет имени"));
        }
        if collisions.iter().any(|collision| *collision == name) {
            blocked.push(TransferBlock {
                source: source.clone(),
                reason: format!("в операции несколько источников с именем {name}"),
            });
            continue;
        }
        let (source_is_dir, source_size, source_modified) = match &from {
            Endpoint::Local(path) => {
                let metadata = fs::metadata(path)
                    .map_err(|error| format!("{}: {error}", path.display()))?;
                let (size, modified) = crate::files::size_and_time(&metadata);
                (metadata.is_dir(), size, modified)
            }
            // Пред-проверка знает об удалённом объекте только тип: снимать по
            // ssh размер и время для каждого конфликта смысла нет — диалог
            // показывает прочерк, а не выдуманное значение.
            Endpoint::Remote { host, path } => (
                remote_kind(host, path, false)?
                    .ok_or_else(|| format!("{source}: источник не найден"))?,
                None,
                None,
            ),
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

        let (target, target_is_dir, target_size, target_modified) = match &to {
            Endpoint::Local(path) => {
                let target =
                    PathBuf::from(crate::platform::join_components(&path.to_string_lossy(), &components));
                let (is_dir, size, modified) = match fs::symlink_metadata(&target) {
                    Ok(metadata) => {
                        let (size, modified) = crate::files::size_and_time(&metadata);
                        (Some(metadata.is_dir()), size, modified)
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => (None, None, None),
                    Err(error) => return Err(format!("{}: {error}", target.display())),
                };
                (target.to_string_lossy().into_owned(), is_dir, size, modified)
            }
            Endpoint::Remote { host, path } => {
                let remote_target = components
                    .iter()
                    .fold(path.clone(), |acc, component| join_remote(&acc, component));
                (
                    format!("{host}:{remote_target}"),
                    remote_kind(host, &remote_target, true)?,
                    None,
                    None,
                )
            }
        };

        if let Some(target_is_dir) = target_is_dir {
            if source_is_dir != target_is_dir {
                blocked.push(TransferBlock {
                    source: source.clone(),
                    reason: "в приёмнике объект с тем же именем, но другого типа".into(),
                });
            } else {
                conflicts.push(Conflict {
                    name,
                    source: source.clone(),
                    target,
                    source_is_dir,
                    target_is_dir,
                    source_size,
                    source_modified,
                    target_size,
                    target_modified,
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

/// Склейка удалённого пути: разделитель всегда `/`, независимо от того, с какой
/// машины запущен Filer. `platform::join_path` на Windows вставляет `\`, и
/// собранный им путь другая сторона читает как одно имя с обратным слэшем.
pub(crate) fn join_remote(base: &str, name: &str) -> String {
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

/// Событие прогресса удалённого листинга: панель показывает счётчики и кнопку
/// отмены, пока обход ещё идёт.
pub const LISTING_PROGRESS_EVENT: &str = "remote://listing-progress";

/// Префикс строк прогресса в stderr удалённого скрипта.
const PROGRESS_PREFIX: &str = "FILER-PROGRESS";

/// Текст отмены: по нему фронтенд отличает остановку пользователем от сбоя сети
/// и не пишет в журнал «SSH-ошибку» на штатное действие.
const LISTING_CANCELLED: &str = "Удалённый листинг отменён";

/// Периодичность счётчиков метаданных в строках прогресса (объектов).
const PROGRESS_STEP: usize = 2_000;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListingProgress {
    /// Id запроса панели. События уже отменённого запроса обязаны игнорироваться,
    /// иначе счётчик новой загрузки откатывает старая.
    pub request_id: String,
    pub path: String,
    /// `connect` → `names` → `filter` → `metadata`: этапы идут в этом порядке, и
    /// каждый следующий перезаписывает предыдущий счётчик.
    pub stage: &'static str,
    /// Сколько объектов обработано на текущем этапе.
    pub scanned: usize,
    /// Знаменатель этапа — число видимых имён каталога. Он пуст до прохода имён
    /// (`connect`, `names`): до него панель знает только, что обход идёт.
    pub total: Option<usize>,
}

struct ActiveListing {
    pid: Option<u32>,
    cancelled: Arc<AtomicBool>,
}

fn listings() -> &'static Mutex<HashMap<String, ActiveListing>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, ActiveListing>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn listings_lock() -> MutexGuard<'static, HashMap<String, ActiveListing>> {
    // Паника в потоке разбора не должна оставлять реестр заблокированным:
    // после этого отмена листинга перестала бы работать до перезапуска.
    listings()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Запись реестра на время одного ssh-обхода.
struct ListingGuard {
    key: String,
    cancelled: Arc<AtomicBool>,
}

impl ListingGuard {
    /// `None` — запрос с таким id уже выполняется. Два обхода под одним ключом
    /// означали бы потерянный процесс: отменить и дождаться его было бы нечем.
    fn start(key: &str) -> Option<Self> {
        let mut registry = listings_lock();
        if registry.contains_key(key) {
            return None;
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        registry.insert(
            key.to_string(),
            ActiveListing {
                pid: None,
                cancelled: Arc::clone(&cancelled),
            },
        );
        Some(Self {
            key: key.to_string(),
            cancelled,
        })
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Записывает pid запущенного ssh. `false` — запрос отменили в окно между
    /// `spawn` и записью: процесса реестр ещё не видит, и останавливать его
    /// обязан вызывающий поток.
    fn attached(&self, pid: u32) -> bool {
        if self.is_cancelled() {
            return false;
        }
        if let Some(entry) = listings_lock().get_mut(&self.key) {
            entry.pid = Some(pid);
        }
        // Отмена могла прийти между проверкой флага и записью pid.
        !self.is_cancelled()
    }
}

impl Drop for ListingGuard {
    fn drop(&mut self) {
        let mut registry = listings_lock();
        let ours = registry
            .get(&self.key)
            .is_some_and(|entry| Arc::ptr_eq(&entry.cancelled, &self.cancelled));
        if ours {
            registry.remove(&self.key);
        }
    }
}

/// Останавливает обход по id запроса. `true` — запись найдена и остановлена
/// (или процесс ещё не успел начаться), `false` — такого запроса уже нет.
fn cancel_listing(key: &str) -> bool {
    let Some(entry) = listings_lock().remove(key) else {
        return false;
    };
    entry.cancelled.store(true, Ordering::SeqCst);
    entry.pid.map(terminate_process_group).unwrap_or(true)
}

/// Останавливает ssh вместе с группой процессов.
#[cfg(unix)]
fn terminate_process_group(pid: u32) -> bool {
    let group = format!("-{pid}");
    // Сначала TERM: ssh закрывает канал, сервер даёт оболочке SIGHUP, и та успевает
    // убрать временные файлы листинга через `trap`. KILL — только для упрямых.
    let term = send_signal("TERM", &group);
    std::thread::sleep(Duration::from_millis(150));
    let kill = send_signal("KILL", &group);
    term || kill
}

#[cfg(unix)]
fn send_signal(signal: &str, target: &str) -> bool {
    // `--` перед отрицательным pid: без него procps-ng считает оба аргумента
    // записями сигнала, выходит с кодом 0 и не трогает группу — тот же замер,
    // что застал `terminate` в jobs.rs.
    ["/bin/kill", "kill"].iter().any(|program| {
        quiet_command(program)
            .args([format!("-{signal}"), "--".to_string(), target.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    })
}

#[cfg(not(unix))]
fn terminate_process_group(pid: u32) -> bool {
    quiet_command("taskkill.exe")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

/// Разбирает строку прогресса `FILER-PROGRESS\t<этап>\t<число>`.
///
/// В stderr сервера бывают и обычные сообщения утилит: для них возврат `None`,
/// чтобы строка попала в текст ошибки, а не в счётчик.
fn parse_progress(line: &str) -> Option<(&'static str, usize)> {
    let mut fields = line.split('\t');
    if fields.next() != Some(PROGRESS_PREFIX) {
        return None;
    }
    let stage = match fields.next()? {
        "names" => "names",
        "total" => "total",
        "meta" => "meta",
        _ => return None,
    };
    let value = fields.next()?.trim().parse::<usize>().ok()?;
    Some((stage, value))
}

/// Причина отказа над сырыми строками.
///
/// Порядок значим: в журнале первой читается строка заголовка, а «Host key
/// verification failed.» само по себе не говорит пользователю, что делать.
/// Если причина не распознана, остаётся сырой вывод: текст площадки не
/// подменяется догадкой. Пустой хвост не оставляет висящего пробела в журнале.
fn ssh_error_text(host: &str, lines: &[String], detail: &str) -> String {
    let detail = detail.trim();
    let text = match crate::platform::ssh_failure_reason(lines) {
        Some(reason) => format!("SSH {host}: {reason}\n{detail}"),
        None => format!("SSH {host}: {detail}"),
    };
    text.trim_end().to_string()
}

/// Текст ошибки по собранному stderr.
///
/// Строки прогресса печатает наш скрипт, и в сообщении они только мешают.
/// Остаются последние строки: причину отказа shell пишет в конце, а сотни строк
/// шума профиля её закрыли бы.
fn error_detail(lines: &[String]) -> String {
    const MAX_ERROR_LINES: usize = 8;
    let meaningful: Vec<&str> = lines
        .iter()
        .map(String::as_str)
        .filter(|line| !line.starts_with(PROGRESS_PREFIX))
        .collect();
    let shown = meaningful.len().saturating_sub(MAX_ERROR_LINES);
    let mut text = meaningful[shown..].join("\n");
    if shown > 0 {
        text = format!("…пропущено строк: {shown}\n{text}");
    }
    text.trim().to_string()
}

fn paged_limit(limit: usize) -> usize {
    if limit == 0 {
        DEFAULT_DIRECTORY_LIMIT
    } else {
        limit.clamp(1, MAX_DIRECTORY_LIMIT)
    }
}

fn list(
    path: &str,
    offset: usize,
    limit: usize,
    sort: &str,
    direction: &str,
    query: &str,
    show_hidden: bool,
) -> Result<DirectoryPage, String> {
    list_impl(
        path,
        offset,
        Some(paged_limit(limit)),
        sort,
        direction,
        query,
        show_hidden,
        None,
        &mut |_| {},
    )
}

fn list_all(path: &str, query: &str, show_hidden: bool) -> Result<Vec<LocalEntry>, String> {
    let page = list_impl(
        path,
        0,
        None,
        "name",
        "asc",
        query,
        show_hidden,
        None,
        &mut |_| {},
    )?;
    ensure_selection_limit(page.entries.len())?;
    Ok(page.entries)
}

fn list_impl(
    path: &str,
    offset: usize,
    limit: Option<usize>,
    sort: &str,
    direction: &str,
    query: &str,
    show_hidden: bool,
    request_id: Option<&str>,
    on_progress: &mut dyn FnMut(ListingProgress),
) -> Result<DirectoryPage, String> {
    let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
        return Err(format!("{path}: это не удалённый путь host:/path"));
    };
    if path.contains(['\n', '\r']) {
        return Err("Удалённый путь не должен содержать перевод строки".into());
    }
    if query.contains('\0') {
        return Err("Поисковый запрос не должен содержать NUL".into());
    }
    // Без id обход выполняется, но остаётся неотменяемым: разворачивание
    // выделения идёт именно так, пока у диалога нет своей кнопки отмены.
    // Пустую строку присылает фронтенд для запросов без отмены — фоновая сверка
    // кэша и демо-режим, — и в реестре её держать нельзя: все такие вызовы
    // имели бы один и тот же ключ и блокировали друг друга.
    let request_id = request_id.filter(|id| !id.is_empty());
    let guard = match request_id {
        Some(id) => match ListingGuard::start(id) {
            Some(guard) => Some(guard),
            None => {
                return Err(format!(
                    "Листинг {path} уже выполняется: запрос {id} повторяется"
                ))
            }
        },
        None => None,
    };
    let script = listing_script(&path, offset, limit, sort, direction, query, show_hidden);
    let mut names = 0usize;
    let mut progress = |stage: &'static str, scanned: usize, total: Option<usize>| {
        on_progress(ListingProgress {
            request_id: request_id.unwrap_or_default().to_string(),
            path: format!("{host}:{path}"),
            stage,
            scanned,
            total,
        })
    };
    // Единственный момент, когда у панели ещё нет счётчика: ssh может строить
    // соединение секунду, и без этого события чип остаётся голым «Загрузка».
    progress("connect", 0, None);
    let bytes = ssh_bytes_tracked(&host, &script, guard.as_ref(), &mut |stage, value| {
        // Знаменатель — число видимых имён: именно по нему идёт и фильтр, и
        // проходы метаданных. Число совпадений (`total` скрипта) знаменателем
        // быть не может: при поиске оно меньше объёма работы.
        match stage {
            "names" => {
                names = value;
                progress("names", value, None);
            }
            "total" => {
                progress("filter", value, Some(names));
            }
            "meta" => progress("metadata", value, Some(names)),
            _ => {}
        }
    })?;
    // Отметка и шум профиля отсекаются в байтах, до строгого декодинга: имя вне
    // UTF-8 должно быть названо своей записью, а не превращено в ошибку на весь
    // ответ (#172).
    let payload =
        cut_output_marker(&bytes).ok_or_else(|| ListingParseError::MissingMarker.message(&host))?;
    parse_listing_page(&host, payload, offset, limit.unwrap_or(usize::MAX))
        .map_err(|error| error.message(&host))
}

/// Ключ натуральной сортировки для серверного `awk`.
///
/// Каждый числовой прогон имени заменяется на «длина + цифра» без ведущих нулей,
/// поэтому `sort` видит 2 раньше 10, а «007» и «7» дают одинаковый ключ — ровно
/// как локальный `natural_cmp` (`files.rs:343`). Порядок букв не трогается:
/// регистр по-прежнему складывает `sort -f`, и кириллица на серверах без
/// мультибайтового `mawk` не портится посимвольным понижением регистра.
///
/// Программа вставляется в shell одинарными кавычками, поэтому внутри неё нет
/// апострофов; `$2` — имя в табычной строке листинга.
const NATURAL_KEY_AWK: &str = r#"function natkey(s,   out, i, n, c, run) {
  out = ""; n = length(s); i = 1
  while (i <= n) {
    c = substr(s, i, 1)
    if (c >= "0" && c <= "9") {
      run = ""
      while (i <= n) {
        c = substr(s, i, 1)
        if (c < "0" || c > "9") break
        run = run c
        i++
      }
      sub(/^0+/, "", run)
      if (run == "") run = "0"
      out = out sprintf("%03d", length(run)) run
    } else {
      out = out c
      i++
    }
  }
  return out
}
{ printf "%s\t%s\n", natkey($2), $0 }"#;

/// Скрипт удалённого листинга собирается отдельно от запуска ssh: порядок
/// строк, фильтр и лимиты должны проверяться тестом, а не наблюдением за живой
/// сетью. Отдельная функция держит и нормализацию `sort`/`direction`, которые
/// попадают в shell как литералы.
fn listing_script(
    path: &str,
    offset: usize,
    limit: Option<usize>,
    sort: &str,
    direction: &str,
    query: &str,
    show_hidden: bool,
) -> String {
    let query = query.trim();
    // Сервер не знает наших правил маски: запрос переводится в POSIX ERE здесь,
    // а awk получает уже готовое выражение. Иначе локальная и SSH-панель
    // понимали бы одну строку поиска по-разному. Исключающие маски (`!*.tmp`)
    // переводятся отдельно: ERE не умеет отрицание, его применяет сам awk.
    let masks = crate::matcher::parse_query(query);
    let filter_ere = crate::matcher::to_ere(&masks);
    let filter_not = crate::matcher::to_ere_excluded(&masks);
    let sort = match sort {
        "size" => "size",
        "modified" => "modified",
        _ => "name",
    };
    let direction = if direction == "desc" { "desc" } else { "asc" };
    let cd = if path.is_empty() {
        String::new()
    } else {
        format!("cd {} || exit 1;", crate::sync::sh_quote(&path))
    };
    let selection_guard = if limit.is_none() {
        format!(
            r#"if [ "$total" -gt {MAX_SELECTION_ENTRIES} ]; then
  printf '%s\n' 'Выделение превышает безопасный лимит {MAX_SELECTION_ENTRIES} объектов' >&2
  exit 1
fi"#
        )
    } else {
        String::new()
    };
    let page_filter = limit.map_or_else(
        || "1".to_string(),
        |limit| format!("NR > {offset} && NR <= {}", offset.saturating_add(limit)),
    );
    // Порядок строк задаёт shell-`sort`, а он зависит от локали: без явного
    // выбора одна и та же папка на разных серверах сортируется по-разному, и
    // страницы листинга расходятся с локальной панелью. Приоритет у читаемой
    // кириллицы, иначе — жёсткий C, но не произвольный дефолт сервера.
    format!(
        r#"set -e
if LC_ALL=ru_RU.UTF-8 locale charmap >/dev/null 2>&1; then
  LC_ALL=ru_RU.UTF-8
else
  LC_ALL=C
fi
export LC_ALL
# Прогресс идёт в stderr: stdout остаётся полезным ответом листинга, и счётчик
# не смешивается с данными. Проверка нужна: у редкого сервера нет /dev/stderr, и
# тогда awk упал бы на записи в него. Выключаем именно счётчик, а не листинг.
if printf '' >/dev/stderr 2>/dev/null; then progress_step={step}; else progress_step=0; fi
{cd}
rows=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
names=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
matches=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
sorted=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
grouped=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
meta=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
trap 'rm -f "$rows" "$names" "$matches" "$sorted" "$grouped" "$meta"' 0 HUP INT TERM
tab=$(printf '\t')
# Имена идут через `xargs -0`, а не пакетной формой find: она на macOS обрывает
# обход на десятках тысяч файлов и оставляет часть имён теряемой навсегда —
# каталог выглядел неполным либо листинг падал с пустым выводом.
find . -mindepth 1 -maxdepth 1 -print0 | xargs -0 sh -c '
for item do
  name=${{item#./}}
  case "$name" in
    *[[:cntrl:]]*) printf "%s\n" "unsafe control character in file name" >&2; exit 1 ;;
  esac
  if [ {show_hidden} -eq 0 ]; then
    case "$name" in .*) continue ;; esac
  fi
  printf "%s\n" "$name"
done
' _ > "$names"
printf 'FILER-PROGRESS\tnames\t%s\n' "$(awk 'END {{ print NR }}' "$names")" >&2
FILER_ERE={ere} FILER_NOT={not} awk 'BEGIN {{ e=ENVIRON["FILER_ERE"]; n=ENVIRON["FILER_NOT"] }} (e == "" || tolower($0) ~ e) && (n == "" || tolower($0) !~ n)' "$names" > "$matches"
total=$(awk 'END {{ print NR }}' "$matches")
printf 'FILER-PROGRESS\ttotal\t%s\n' "$total" >&2
{selection_guard}
# Метаданные берутся двумя пакетными проходами, а не `stat` на каждый объект:
# на каталоге из 1000 файлов прежний цикл тратил 2.82 с против 0.04 с здесь, и
# длинный листинг начинал выглядеть как зависшая задача.
if stat -c '%s|%Y|%n' . >/dev/null 2>&1; then
{gnu_metadata}
else
{bsd_metadata}
fi
# Строка без метаданных — объект исчез между проходами: он остаётся в списке с
# нулями, как и раньше, а не молча пропадает из фактического содержимого.
# Файл метаданных бывает пустым, поэтому ветки различаются по имени файла: условие
# по номеру записи приняло бы второй файл за первый и выдало пустой список.
awk -F'\t' -v metafile="$meta" 'FILENAME==metafile {{ meta[$2]=$0; next }} {{ if ($0 in meta) print meta[$0]; else printf "1\t%s\t0\t0\tf\n", $0 }}' "$meta" "$matches" > "$rows"
case "{sort}:{direction}" in
  name:asc) awk -F'\t' '{nat}' "$rows" | sort -f -t "$tab" -k1,1 | cut -f2- ;;
  name:desc) awk -F'\t' '{nat}' "$rows" | sort -f -r -t "$tab" -k1,1 | cut -f2- ;;
  size:asc) sort -n -t "$tab" -k3,3 "$rows" ;;
  size:desc) sort -n -r -t "$tab" -k3,3 "$rows" ;;
  modified:asc) sort -n -t "$tab" -k4,4 "$rows" ;;
  modified:desc) sort -n -r -t "$tab" -k4,4 "$rows" ;;
esac > "$sorted"
sort -s -t "$tab" -k1,1n "$sorted" > "$grouped"
printf "%s\0%s\0" "$(pwd)" "$total"
awk -v offset={offset} '{page_filter}' "$grouped"
"#,
        cd = cd,
        step = PROGRESS_STEP,
        show_hidden = if show_hidden { 1 } else { 0 },
        ere = crate::sync::sh_quote(&filter_ere),
        not = crate::sync::sh_quote(&filter_not),
        sort = sort,
        direction = direction,
        nat = NATURAL_KEY_AWK,
        offset = offset,
        selection_guard = selection_guard,
        page_filter = page_filter,
        gnu_metadata = metadata_passes("-c", "%s|%Y|%n", show_hidden),
        bsd_metadata = metadata_passes("-f", "%z|%m|%N", show_hidden),
    )
}

/// Два пакетных прохода `stat`: сначала каталоги, потом всё остальное.
///
/// Разделение делает предикатом сам `find`, поэтому символическая ссылка на
/// каталог остаётся файлом — ровно как в проверке `[ -d ] && [ ! -L ]`. Имя
/// печатается последним полем: оно может содержать разделитель `|`, а размер и
/// время — всегда числа, поэтому первые два поля разбираются однозначно.
///
/// Пакет собирает `xargs -0`, а не `find -exec … {} +`: на macOS второй вариант
/// обрывает обход на больших каталогах (замер 30.11.2026 — 1 113 строк из
/// 60 000 и 41 109 из 100 000), а `2>/dev/null` превращает «Argument list too
/// long» в тихую недостачу: имена остаются, метаданных нет, и awk выдает такую
/// строку по запасному варианту как файл нулевого размера. `xargs -0` режет
/// пакет по тому же ARG_MAX, но продолжает до конца списка.
///
/// Команда разворачивается дважды (GNU и BSD диалект), а не собирается в
/// переменную: ssh исполняет скрипт логином пользователя, и zsh не разбивает
/// нецитированное раскрытие переменной на слова — `xargs` получил бы программу с
/// именем `stat -f %z|%m|%N` и молча вернул пустой список.
///
/// Счётчик прогресса печатает сам `awk`: конвейер `xargs` запускает `stat`
/// пачками, и счётчик внутри такой пачки обнулился бы на каждой границе `ARG_MAX`.
/// Второй проход продолжает счёт от числа строк первого (`base`), поэтому значение
/// в строках прогресса монотонно и означает метаданные всего каталога, а не одной
/// ветки. При `progress_step=0` (`/dev/stderr` нет) счётчик молчит.
///
/// Скрытые имена считаются только когда их действительно показывают: `find` их не
/// фильтрует, но в `$meta` они не нужны — связание идёт по видимым именам из
/// `$matches`, а счётчик сверяется с числом имён, и «60 000 из 100» выглядело бы
/// как выполняющийся на 600 % обход. Отказ от строк скрытых файлов заодно
/// уменьшает файл метаданных, который awk держит в памяти сервера.
fn metadata_passes(stat_flag: &str, stat_fmt: &str, show_hidden: bool) -> String {
    format!(
        r#"find . -mindepth 1 -maxdepth 1 -type d ! -type l -print0 2>/dev/null | xargs -0 stat {flag} '{fmt}' 2>/dev/null \
  | awk -F'|' -v step="$progress_step" -v hidden={hidden} '{{ name=$3; for(i=4;i<=NF;i++) name=name "|"$i; sub(/^\.\//,"",name); if (hidden == 0 && index(name, ".") == 1) next; seen++; if (step > 0 && seen % step == 0) {{ printf "{prefix}\tmeta\t%d\n", seen > "/dev/stderr"; fflush("/dev/stderr") }}; printf "0\t%s\t0\t%s\td\n", name, $2 }}' > "$meta"
dir_rows=$(awk 'END {{ print NR }}' "$meta")
find . -mindepth 1 -maxdepth 1 ! \( -type d ! -type l \) -print0 2>/dev/null | xargs -0 stat {flag} '{fmt}' 2>/dev/null \
  | awk -F'|' -v step="$progress_step" -v base="$dir_rows" -v hidden={hidden} '{{ name=$3; for(i=4;i<=NF;i++) name=name "|"$i; sub(/^\.\//,"",name); if (hidden == 0 && index(name, ".") == 1) next; seen++; n=base+seen; if (step > 0 && n % step == 0) {{ printf "{prefix}\tmeta\t%d\n", n > "/dev/stderr"; fflush("/dev/stderr") }}; printf "1\t%s\t%s\t%s\tf\n", name, $1, $2 }}' >> "$meta""#,
        flag = stat_flag,
        fmt = stat_fmt,
        hidden = if show_hidden { 1 } else { 0 },
        prefix = PROGRESS_PREFIX,
    )
}

/// Отметка начала полезного ответа удалённой команды.
///
/// Профиль сервера (`.zshenv`, `.bashrc`, MOTD-обёртки у некоторых shell) вправе
/// напечатать в stdout что угодно до нашей команды: приветствие, предупреждение
/// о локали, баннер про обновления. Разбор ответов позиционный: первое NUL-поле
/// листинга, первое число `du`, вся строка `pwd`, — поэтому чужая строка сдвигает
/// данные: листинг падает как «не вернулся безопасный текущий каталог», а
/// пред-проверка места отвечает «не удалось разобрать объём». Отметка печатается
/// первой строкой, и всё, что было до неё, считается шумом профиля.
const OUTPUT_MARKER: &str = "FILER-OUTPUT-1";

/// Скрипт с явной границей вывода: `printf` встраивается в начало, а не лепится
/// к первой строке пользовательского скрипта — та может быть комментарием.
fn marked_script(script: &str) -> String {
    format!("printf '%s\\n' {OUTPUT_MARKER}\n{script}")
}

/// Граница полезного ответа в байтах: всё до первого вхождения отметки и её
/// перевод строки отбрасываются, наружу возвращается начало данных.
///
/// Правило живёт в байтовой области, а не в строке: листинг режет ответ до
/// декодинга, иначе имя файла вне UTF-8 (#172) помешало бы отсечь даже шум
/// профиля. Отметка — ASCII, поэтому найденное вхождение не попадает внутрь
/// многобайтовой последовательности и индекс остаётся границей символа.
///
/// Ищется первое вхождение: данные листинга тоже могут содержать строку отметки
/// (файл с таким именем), и второе вхождение приняло бы данные за границу.
fn cut_output_marker(bytes: &[u8]) -> Option<&[u8]> {
    let marker = OUTPUT_MARKER.as_bytes();
    let start = bytes
        .windows(marker.len())
        .position(|window| window == marker)?
        + marker.len();
    let mut payload = &bytes[start..];
    while payload
        .first()
        .is_some_and(|byte| matches!(byte, b'\r' | b'\n'))
    {
        payload = &payload[1..];
    }
    Some(payload)
}

/// Всё, что сервер напечатал до отметки, отбрасывается.
fn strip_shell_prelude(host: &str, stdout: &str) -> Result<String, String> {
    let missing =
        format!("SSH {host}: ответ пришёл без отметки вывода — команда не выполнилась на сервере");
    let payload = cut_output_marker(stdout.as_bytes()).ok_or(missing)?;
    // Отметка — ASCII, и вход уже проходил строгой декодинг, поэтому срез
    // заведомо валидный UTF-8. Отдельная ошибка здесь честнее тихой подмены.
    String::from_utf8(payload.to_vec())
        .map_err(|_| format!("SSH {host}: отметка вывода разрезала байт данных"))
}

/// Ответ сервера байты → текст: сначала строгий UTF-8, потом отсечение шума
/// профиля. Команды, которым нужен весь вывод одним куском (`pwd`, `df`), идут
/// через этот шов; листинг разбирает байты сам, чтобы имя вне UTF-8 было видно
/// по конкретной записи, а не по всему ответу.
fn decode_remote_stdout(host: &str, bytes: Vec<u8>) -> Result<String, String> {
    let stdout = String::from_utf8(bytes)
        .map_err(|_| format!("SSH {host}: вывод содержит не-UTF8 данные; операция остановлена"))?;
    strip_shell_prelude(host, &stdout)
}

fn ssh_output(host: &str, script: &str) -> Result<String, String> {
    ssh_output_tracked(host, script, None, &mut |_, _| {})
}

/// Запускает ssh и разбирает stderr построчно, пока процесс жив.
///
/// `Command::output()` возвращает вывод только после завершения, поэтому строки
/// прогресса дошли бы до панели тогда, когда листинг уже не нужен. Здесь stdout
/// читается в отдельном потоке, а основной поток раздаёт прогресс и ждёт конца.
///
/// Отменяемым делает обход только `guard`: pid процесса записывается в реестр
/// сразу после запуска, и `cancel_listing` останавливает группу процессов.
///
/// Наружу уходят сырые байты stdout: у листинга своя политика не-UTF8 имён
/// (#172), и она не должна навязываться на уровне запуска процесса.
fn ssh_bytes_tracked(
    host: &str,
    script: &str,
    guard: Option<&ListingGuard>,
    on_progress: &mut dyn FnMut(&str, usize),
) -> Result<Vec<u8>, String> {
    if !crate::sync::valid_ssh_host(host) {
        return Err(format!("Недопустимый SSH-хост: {host}"));
    }
    let mut builder = quiet_command("ssh");
    builder
        .args(SSH_OPTIONS)
        .arg(host)
        .arg(marked_script(script))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    builder.process_group(0);
    let mut child = builder
        .spawn()
        .map_err(|error| format!("не удалось запустить ssh: {error}"))?;
    let pid = child.id();
    if let Some(guard) = guard {
        if !guard.attached(pid) {
            // Отмена пришла в окно между запуском и записью pid: процесса в
            // реестре нет, и останавливает его этот поток.
            let _ = child.kill();
            let _ = child.wait();
            return Err(LISTING_CANCELLED.to_string());
        }
    }
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    // По потоку на трубу: процесс, заполнивший stderr, дождался бы читателя
    // stdout, а тот — закрытия обеих труб.
    let (progress_tx, progress_rx) = mpsc::channel::<String>();
    let stderr_thread = std::thread::spawn(move || {
        let mut lines = Vec::new();
        let Some(pipe) = stderr_pipe else {
            return lines;
        };
        let mut reader = BufReader::new(pipe);
        let mut line = String::new();
        loop {
            line.clear();
            if !matches!(reader.read_line(&mut line), Ok(length) if length > 0) {
                break;
            }
            let text = line.trim_end_matches(['\r', '\n']).to_string();
            lines.push(text.clone());
            let _ = progress_tx.send(text);
        }
        lines
    });
    let (done_tx, done_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let outcome = || -> Result<(std::process::ExitStatus, Vec<u8>), String> {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = stdout_pipe {
                pipe.read_to_end(&mut bytes)
                    .map_err(|error| format!("не удалось прочитать вывод ssh: {error}"))?;
            }
            child
                .wait()
                .map(|status| (status, bytes))
                .map_err(|error| format!("не удалось дождаться ssh: {error}"))
        };
        let _ = done_tx.send(outcome());
    });
    let mut finished = None;
    let mut progress_open = true;
    while finished.is_none() {
        if progress_open {
            match progress_rx.recv_timeout(Duration::from_millis(50)) {
                Ok(line) => {
                    if let Some((stage, value)) = parse_progress(&line) {
                        on_progress(stage, value);
                    }
                }
                Err(RecvTimeoutError::Disconnected) => progress_open = false,
                Err(RecvTimeoutError::Timeout) => {}
            }
        } else {
            // stderr закрыт, процесс ещё жив: ждать нужно, но не опросом труб.
            std::thread::sleep(Duration::from_millis(20));
        }
        match done_rx.try_recv() {
            Ok(done) => finished = Some(done),
            Err(TryRecvError::Disconnected) => {
                finished = Some(Err(
                    "поток чтения ssh завершился раньше процесса".to_string()
                ));
            }
            Err(TryRecvError::Empty) => {}
        }
    }
    // Хвост прогресса приходит вместе с закрытием процесса: без добора счётчик
    // на экране отстал бы от фактического результата.
    while let Ok(line) = progress_rx.try_recv() {
        if let Some((stage, value)) = parse_progress(&line) {
            on_progress(stage, value);
        }
    }
    let (status, bytes) = finished.expect("цикл выходит только с результатом")?;
    let stderr_lines = stderr_thread.join().unwrap_or_default();
    if guard.is_some_and(|guard| guard.is_cancelled()) {
        return Err(LISTING_CANCELLED.to_string());
    }
    if !status.success() {
        return Err(ssh_error_text(host, &stderr_lines, &error_detail(&stderr_lines)));
    }
    Ok(bytes)
}

fn ssh_output_tracked(
    host: &str,
    script: &str,
    guard: Option<&ListingGuard>,
    on_progress: &mut dyn FnMut(&str, usize),
) -> Result<String, String> {
    let bytes = ssh_bytes_tracked(host, script, guard, on_progress)?;
    decode_remote_stdout(host, bytes)
}

/// Срез байтов не умеет `trim_end_matches` (методы `trim_*` для `[T]` ещё
/// нестабильны), а хвостовые `\r` и `\n` у полей ответа есть всегда.
fn trim_trailing<'a>(line: &'a [u8], endings: &[u8]) -> &'a [u8] {
    let mut end = line.len();
    while end > 0 && endings.contains(&line[end - 1]) {
        end -= 1;
    }
    &line[..end]
}

/// Чем именно испорчена страница листинга.
///
/// Причины разнесены, потому что решение «заблокировать страницу или экранировать
/// имя» принимает вызывающий, а не парсер: управляющий символ в имени опасен
/// всегда, а не-UTF8 — только пока панель не умеет показывать такие имена (#172).
#[derive(Debug)]
enum ListingParseError {
    MissingMarker,
    CurrentDirNotUnicode,
    UnsafeCurrentDir(String),
    MissingTotal,
    BadTotal,
    ExtraFields,
    BadFieldCount { row: usize, got: usize },
    NonUtf8Name { row: usize },
    BadRank { row: usize },
    BadShape { row: usize, name: String },
    ControlInPath { row: usize, name: String },
    PageTooLong { count: usize },
}

impl ListingParseError {
    /// Номер записи в сообщении — не украшение: без него пользователь видит
    /// «что-то не так со списком» и не может сказать, какой файл зацикливает
    /// листинг каталога.
    fn message(&self, host: &str) -> String {
        match self {
            // Тот же текст, что и у строкового шва: причина для пользователя не
            // зависит от того, на каком слое потерялась отметка.
            Self::MissingMarker => format!(
                "SSH {host}: ответ пришёл без отметки вывода — команда не выполнилась на сервере"
            ),
            Self::CurrentDirNotUnicode => {
                format!("SSH {host}: имя текущего каталога не декодируется как UTF-8")
            }
            Self::UnsafeCurrentDir(raw) => {
                format!("SSH {host}: не вернулся безопасный текущий каталог: {raw:?}")
            }
            Self::MissingTotal => format!("SSH {host}: нет общего числа объектов"),
            Self::BadTotal => format!("SSH {host}: некорректное общее число объектов"),
            Self::ExtraFields => format!("SSH {host}: лишние NUL-поля в ответе каталога"),
            Self::BadFieldCount { row, got } => {
                format!("SSH {host}: запись №{row} содержит {got} таб-полей вместо пяти")
            }
            Self::NonUtf8Name { row } => format!(
                "SSH {host}: имя в записи №{row} не декодируется как UTF-8; операция остановлена"
            ),
            Self::BadRank { row } => {
                format!("SSH {host}: некорректный тип объекта в записи №{row}")
            }
            Self::BadShape { row, name } => {
                format!("SSH {host}: неразобрана или небезопасна запись списка №{row}: {name:?}")
            }
            Self::ControlInPath { row, name } => {
                format!("SSH {host}: имя в записи №{row} содержит управляющий символ: {name:?}")
            }
            Self::PageTooLong { count } => {
                format!("SSH {host}: страница каталога превышает лимит ({count})")
            }
        }
    }
}

/// Страница листинга разбирается из байтов, а не из готовой строки: строгий
/// `String::from_utf8` на всём ответе отверг бы каталог из-за одного имени и не
/// сказал бы, из-за какого именно.
fn parse_listing_page(
    host: &str,
    output: &[u8],
    offset: usize,
    limit: usize,
) -> Result<DirectoryPage, ListingParseError> {
    let mut fields = output.split(|byte| *byte == b'\0');
    let resolved_raw = fields
        .next()
        .ok_or_else(|| ListingParseError::UnsafeCurrentDir(String::new()))?;
    let resolved_raw = trim_trailing(resolved_raw, b"\r\n");
    let resolved =
        std::str::from_utf8(resolved_raw).map_err(|_| ListingParseError::CurrentDirNotUnicode)?;
    if resolved.is_empty() || resolved.chars().any(char::is_control) {
        return Err(ListingParseError::UnsafeCurrentDir(resolved.to_string()));
    }
    let total = std::str::from_utf8(
        fields
            .next()
            .ok_or(ListingParseError::MissingTotal)?
            .trim_ascii(),
    )
    .ok()
    .and_then(|value| value.parse::<usize>().ok())
    .ok_or(ListingParseError::BadTotal)?;
    let rows = fields.next().unwrap_or_default();
    if fields.next().is_some() {
        return Err(ListingParseError::ExtraFields);
    }

    let mut entries = Vec::new();
    let mut row_number = 0usize;
    for row in rows.split(|byte| *byte == b'\n') {
        let row = trim_trailing(row, b"\r");
        if row.is_empty() {
            continue;
        }
        row_number += 1;
        let parts: Vec<&[u8]> = row.split(|byte| *byte == b'\t').collect();
        if parts.len() != 5 {
            return Err(ListingParseError::BadFieldCount {
                row: row_number,
                got: parts.len(),
            });
        }
        // Имя — единственное поле, куда байты пользователя приходят напрямую,
        // поэтому оно проверяется раньше остальных и с указанием записи.
        let name = std::str::from_utf8(parts[1])
            .map_err(|_| ListingParseError::NonUtf8Name { row: row_number })?;
        // Служебные поля печатает скрипт: мусор в них означает сломанный скрипт,
        // а не особое имя, и разбирается как пустое значение.
        let rank = std::str::from_utf8(parts[0]).unwrap_or_default();
        let size = std::str::from_utf8(parts[2]).unwrap_or("0");
        let modified = std::str::from_utf8(parts[3]).unwrap_or_default();
        let kind = std::str::from_utf8(parts[4]).unwrap_or_default();
        let rank = rank
            .parse::<u8>()
            .map_err(|_| ListingParseError::BadRank { row: row_number })?;
        let is_dir = kind == "d";
        if !matches!(kind, "d" | "f")
            || rank != if is_dir { 0 } else { 1 }
            || name.is_empty()
            || name == "."
            || name == ".."
        {
            return Err(ListingParseError::BadShape {
                row: row_number,
                name: name.to_string(),
            });
        }
        if name.chars().any(char::is_control) {
            return Err(ListingParseError::ControlInPath {
                row: row_number,
                name: name.to_string(),
            });
        }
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
    if entries.len() > limit {
        return Err(ListingParseError::PageTooLong {
            count: entries.len(),
        });
    }
    Ok(DirectoryPage {
        entries,
        total,
        offset,
        limit,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Пред-проверка удалённого переноса без сохранения структуры: прежняя форма
    /// вызова, чтобы тесты конфликтов имён не зависели от аргумента `base`.
    fn find_remote_transfer(
        sources: &[String],
        destination: &str,
        move_files: bool,
    ) -> Result<TransferPreflight, String> {
        super::find_remote_transfer(sources, destination, move_files, "")
    }

    /// Строка плана группового переименования: пути приходят с площадки, поэтому
    /// хост входит в `from` и `to`, а не в отдельное поле.
    fn pair(from: &str, to: &str, case_only: bool) -> crate::platform::RenamePair {
        crate::platform::RenamePair {
            from: from.into(),
            to: to.into(),
            case_only,
        }
    }

    fn run_commands(commands: Vec<crate::platform::ExternalCommand>) -> bool {
        let mut previous_ok = true;
        let mut all_ok = true;
        for command in commands {
            if !previous_ok && command.requires_success && !command.run_on_failure {
                continue;
            }
            let ok =
                if command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG) {
                    let request = crate::publish::PublishRequest {
                        from: command.args[1].clone().into(),
                        to: command.args[2].clone().into(),
                        overwrite: command.args[3] == "true",
                    };
                    crate::publish::run(&request).is_ok()
                } else {
                    let output = std::process::Command::new(command.program)
                        .args(command.args)
                        .output()
                        .unwrap_or_else(|error| panic!("{}: {error}", "command"));
                    if !output.status.success() {
                        eprintln!("{}", String::from_utf8_lossy(&output.stderr));
                    }
                    output.status.success()
                };
            previous_ok = ok;
            all_ok &= ok;
        }
        all_ok
    }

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
        let script = rename[0].args.last().unwrap();
        // Перезапись цели идёт через атомарный скрипт публикации: голый
        // `mv -f` для каталога на каталог создал бы вложенность b.txt/a.txt
        // и вернул код 0. Источник при этом обязан выжить при любой ошибке.
        assert!(script.contains("keep_source=true"));
        assert!(script.contains(r#"mv -- "$to" "$backup""#));
        assert!(script.contains(r#"cp -a -n -- "$backup"/. "$to"/"#));
        assert!(script.contains(r#"mv -f -- "$from" "$to""#));
        assert!(!script.contains("mv -f -- '/tmp/a.txt'"));
        let recycle = plan_task(&Task::Delete {
            paths: vec!["macmini:/tmp/a.txt".into()],
            permanent: false,
        })
        .unwrap();
        assert!(recycle.is_empty());

        // Два источника с одинаковым именем пришли бы в один путь приёмника.
        // Блокировка считается до обращений к файловой системе и к ssh.
        let collision = find_remote_transfer(
            &[
                "macmini:/tmp/left/notes.txt".into(),
                "macmini:/tmp/right/notes.txt".into(),
            ],
            "macmini:/tmp/dst",
            false,
        )
        .unwrap();
        assert_eq!(collision.blocked.len(), 2);
        assert!(collision.conflicts.is_empty());
        assert!(collision.blocked.iter().all(|entry| {
            entry
                .reason
                .contains("несколько источников с именем notes.txt")
        }));
    }

    /// TC 2.3 на SSH-панели: с базой сталкиваются совпадающие относительные пути,
    /// поэтому в объяснении пользователь видит `left/notes.txt`, а не только имя
    /// файла. Разные подкаталоги (`left/` и `right/`) таким вызовом не блокируются
    /// — это проверяет `duplicated_transfer_names`, а здесь важен порядок: счёт
    /// идёт до обращений к ssh и к файловой системе.
    #[test]
    fn remote_transfer_with_base_names_the_whole_subpath() {
        let same_subpath = super::find_remote_transfer(
            &[
                "macmini:/tmp/left/notes.txt".into(),
                "macmini:/tmp/left/notes.txt/".into(),
            ],
            "macmini:/tmp/dst",
            false,
            "/tmp",
        )
        .unwrap();
        assert_eq!(
            same_subpath.blocked.len(),
            2,
            "совпадение относительных путей пропущено: {same_subpath:?}"
        );
        assert!(same_subpath.blocked.iter().all(|entry| {
            entry
                .reason
                .contains("несколько источников с именем left/notes.txt")
        }));
        assert!(same_subpath.conflicts.is_empty());
    }

    #[test]
    fn local_rename_is_left_to_the_platform_planner() {
        // Живой прогон интерфейса на Windows (04.12.2026): F2 в собранном билде
        // давал «Задача не содержит ни одной команды» и «Переименование:
        // ошибки — 1». Причина — локальная пара попадала в ветку «не удалённая»
        // здесь же, до win::plan, и возвращала пустой план вместо None.
        assert!(
            plan_task(&Task::Rename {
                from: r"C:\tmp\а.txt".into(),
                to: r"C:\tmp\б.txt".into(),
                overwrite: false,
            })
            .is_none(),
            "локальное переименование на Windows должно планироваться ОС"
        );
        assert!(
            plan_task(&Task::Rename {
                from: "/tmp/а.txt".into(),
                to: "/tmp/б.txt".into(),
                overwrite: true,
            })
            .is_none(),
            "локальное переименование на unix должно планироваться ОС"
        );

        // Пересечение границы остаётся пустым планом: кросс-рендему нет смысла
        // уезжать в локальный планировщик, он молча переименовал бы не то.
        let mixed = plan_task(&Task::Rename {
            from: "macmini:/tmp/a.txt".into(),
            to: r"C:\tmp\b.txt".into(),
            overwrite: false,
        })
        .expect("смешанная пара обязана остаться запланированной как неподдерживаемая");
        assert!(mixed.is_empty());
    }

    /// Группа строк: локальная обязана дойти до планировщика платформы
    /// (`plan_task` отвечает `None`), удалённая — запланироваться `ssh`-шагами.
    #[test]
    fn rename_many_local_group_still_reaches_the_platform_planner() {
        let local = plan_task(&Task::RenameMany {
            pairs: vec![crate::platform::RenamePair {
                from: "/tmp/1.txt".into(),
                to: "/tmp/2.txt".into(),
                case_only: false,
            }],
        });
        assert!(local.is_none(), "локальная группа ушла в удалённый планировщик");
    }

    #[test]
    fn remote_rename_many_uses_one_ssh_step_per_row() {
        let commands = plan_task(&Task::RenameMany {
            pairs: vec![
                pair("macmini:/tmp/3.txt", "macmini:/tmp/4.txt", false),
                pair("macmini:/tmp/2.txt", "macmini:/tmp/3.txt", false),
            ],
        })
        .expect("удалённая группа обязана запланироваться");
        // Порядок строк = порядок исполнения: план зависимостей построил фронтенд.
        assert_eq!(commands.len(), 2);
        assert!(commands.iter().all(|c| c.program == "ssh" && c.label == "Переименовать"));
        let script = commands[0].args.last().unwrap();
        assert!(script.contains("from='/tmp/3.txt'"), "{script}");
        assert!(script.contains("to='/tmp/4.txt'"), "{script}");
        // Молчаливая ловушка POSIX: `mv a b` при каталоге `b` прячет источник
        // внутрь и выходит с кодом 0.
        assert!(script.contains(r#"if [ -e "$to" ] || [ -L "$to" ]; then"#), "{script}");
        assert!(script.contains("echo \"error: приёмник занят: $to\" >&2"), "{script}");
        assert!(script.contains("mv -- \"$from\" \"$to\""), "{script}");
        // Удалённый скрипт не должен содержать разделитель Windows.
        assert!(!script.contains('\\'), "{script}");
    }

    /// Регистровая строка на SSH-панели разводится через промежуточное имя
    /// безусловно: различает ли та ФС регистр — неизвестно, а прямой `mv` на
    /// случай-нечувствительной системе означает запись файла самому себе.
    #[test]
    fn remote_rename_many_expands_case_row_through_staging_name() {
        let commands = plan_task(&Task::RenameMany {
            pairs: vec![pair(
                "macmini:/tmp/Отчёт README.txt",
                "macmini:/tmp/отчёт readme.txt",
                true,
            )],
        })
        .expect("регистровая строка обязана исполниться");
        assert_eq!(commands.len(), 2);
        let first = commands[0].args.last().unwrap();
        let second = commands[1].args.last().unwrap();
        assert!(first.contains(".filer-case'"), "{first}");
        // Оба шага остаются в кавычках: пробел в имени — частый случай, а
        // неэкранированный путь распался бы на несколько аргументов `mv`.
        assert!(first.contains("from='/tmp/Отчёт README.txt'"), "{first}");
        assert!(second.contains("from='/tmp/Отчёт README.txt.filer-case'"), "{second}");
        assert!(second.contains("to='/tmp/отчёт readme.txt'"), "{second}");
    }

    /// Границы группы: между двумя машинами и через локальный путь
    /// переименование не исполняется — пустой план вместо тихой порчи данных.
    #[test]
    fn remote_rename_many_refuses_cross_host_and_mixed_rows() {
        let cross = plan_task(&Task::RenameMany {
            pairs: vec![pair("macmini:/tmp/a.txt", "other:/tmp/b.txt", false)],
        })
        .expect("межхостовая строка обязана остаться запланированной");
        assert!(cross.is_empty());
        let mixed = plan_task(&Task::RenameMany {
            pairs: vec![
                pair("macmini:/tmp/a.txt", "macmini:/tmp/b.txt", false),
                pair("/tmp/c.txt", "/tmp/d.txt", false),
            ],
        })
        .expect("смешанная группа обязана остаться запланированной");
        assert!(mixed.is_empty());
        let same_host_other_dir = plan_task(&Task::RenameMany {
            pairs: vec![pair("macmini:/tmp/a.txt", "macmini:/srv/b.txt", false)],
        })
        .expect("переход между каталогами одной машины — обычный mv");
        assert_eq!(same_host_other_dir.len(), 1);
    }

    #[test]
    fn listing_script_pins_environment_and_page_bounds() {
        let script = listing_script("/srv/a b", 20, Some(10), "size", "desc", "  Отчёт  ", true);
        assert!(script.contains("cd '/srv/a b' || exit 1;"), "{script}");
        assert!(script.contains("NR > 20 && NR <= 30"), "{script}");
        assert!(script.contains("sort -n -r -t \"$tab\" -k3,3"), "{script}");
        // Подстрока уезжает на сервер как ERE с обрамляющими `.*`: маска и
        // обычный запрос должны сходиться с локальным фильтром.
        assert!(script.contains("FILER_ERE='.*отчёт.*'"), "{script}");
        assert!(
            script.contains("e == \"\" || tolower($0) ~ e"),
            "пустой запрос обязан пропускать все имена: {script}"
        );
        // Локаль обязана быть выбранной явно и с обеих веток: дефолт сервера
        // даёт плавающий порядок, поэтому в скрипте живут и UTF-8 вариант, и
        // запасной C.
        assert!(script.contains("LC_ALL=ru_RU.UTF-8"), "{script}");
        assert!(script.contains("LC_ALL=C"), "{script}");
        assert!(script.contains("export LC_ALL"), "{script}");
        // Скрытые файлы показываются условием на числе, а не подстановкой кода.
        assert!(script.contains("if [ 1 -eq 0 ]; then"), "{script}");
        assert!(
            !script.contains("Выделение превышает безопасный лимит"),
            "страничный режим не обязан лимитировать выделение: {script}"
        );
    }

    /// Порядок по имени обязан строиться на сервере по тому же правилу, что и в
    /// локальной панели: `sort -f -k2,2` ставит `file-10` сразу после `file-1`, и
    /// удалённая панель расходится с локальной на тех же файлах (1.2b).
    #[test]
    fn listing_script_sorts_names_by_natural_key() {
        let asc = listing_script("/srv", 0, Some(10), "name", "asc", "", false);
        assert!(asc.contains("function natkey(s,"), "ключа нет в скрипте: {asc}");
        assert!(
            asc.contains("sort -f -t \"$tab\" -k1,1 | cut -f2-"),
            "сортировка по имени не идёт через натуральный ключ: {asc}"
        );
        let desc = listing_script("/srv", 0, Some(10), "name", "desc", "", false);
        assert!(
            desc.contains("sort -f -r -t \"$tab\" -k1,1 | cut -f2-"),
            "обратный порядок по имени потерял ключ: {desc}"
        );
        // Программа awk вставляется одинарными кавычками: апостроф внутри разрезал
        // бы аргумент, и листинг упал бы на синтаксисе awk.
        assert!(
            !NATURAL_KEY_AWK.contains('\''),
            "в awk-программе нельзя использовать одинарные кавычки"
        );
        assert!(
            !asc.contains("-k2,2"),
            "лексикографическая ветка по имени осталась живой: {asc}"
        );
    }

    /// Тот же порядок, что даёт `natural_cmp`, но собранный ключом: проверка
    /// разложения чисел в строке, ведущих нулей и равных по значению прогонов.
    /// Прогоняется только там, где есть `awk` и `sort` с `TAB`-разделителем.
    #[test]
    #[cfg(unix)]
    fn natural_key_matches_the_rust_comparator() {
        use std::process::Command;

        let names = [
            "file-1.txt",
            "file-2.txt",
            "file-10.txt",
            "file-007.txt",
            "file-7.txt",
            "Chapter 2",
            "chapter 10",
            "img100",
            "img99",
            "x000",
            "x1",
            "z9zz",
            "z10zz",
            "файл9.txt",
            "файл10.txt",
            "alpha",
            "Beta",
            "file",
        ];
        let rows: String = names
            .iter()
            .map(|name| format!("1\t{name}\t0\t0\tf\n"))
            .collect();
        let script = format!(
            "tab=$(printf '\\t'); cat | awk -F'\\t' '{NAT}' | sort -f -t \"$tab\" -k1,1 | cut -f2-",
            NAT = NATURAL_KEY_AWK
        );
        let output = Command::new("sh")
            .arg("-c")
            .arg(&script)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                child.stdin.take().expect("канал stdin открыт").write_all(rows.as_bytes())?;
                child.wait_with_output()
            })
            .expect("`sh` с awk и sort доступен");
        assert!(
            output.status.success(),
            "скрипт ключа упал: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let got: Vec<String> = String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| line.split('\t').nth(1).map(str::to_string))
            .collect();
        let mut expected: Vec<String> = names.iter().map(|name| name.to_string()).collect();
        expected.sort_by(|a, b| crate::files::natural_cmp(a, b).then_with(|| a.cmp(b)));
        assert_eq!(got, expected, "ключ расходится с natural_cmp");
    }

    #[test]
    fn listing_script_sends_masks_as_anchored_expressions() {
        let script = listing_script("/srv", 0, Some(10), "name", "asc", "*.log;part[0-9]*", true);
        // Маска обязана совпадать со всем именем, а не с его частью: без якорей
        // `*.log` нашёл бы и `archive.log.bak`, и локальный фильтр так же не
        // пускает — скрипт обязан нести ту же семантику.
        assert!(
            script.contains("FILER_ERE='^.*\\.log$|^part[0-9].*$'"),
            "{script}"
        );
        // Без исключающих масок вторая переменная пустая, и условие `n == ""`
        // пропускает все имена: прежнее поведение скрипта не меняется.
        assert!(script.contains("FILER_NOT=''"), "{script}");
    }

    #[test]
    fn listing_script_sends_excluded_masks_separately() {
        let script = listing_script("/srv", 0, Some(10), "name", "asc", "*.log; !access.log", true);
        // ERE не умеет отрицания, поэтому исключения уезжают отдельным
        // выражением, а awk применяет их как `!~`.
        assert!(script.contains("FILER_ERE='^.*\\.log$'"), "{script}");
        // `access.log` без мета-символов — подстрока, как и во включении: иначе
        // локальный и удалённый списки расходились бы по одному и тому же полю.
        assert!(script.contains("FILER_NOT='.*access\\.log.*'"), "{script}");
        assert!(
            script.contains("(n == \"\" || tolower($0) !~ n)"),
            "исключения не применяются без отрицания в awk: {script}"
        );
    }

    #[test]
    fn ssh_scripts_run_with_the_server_path_then_our_directories() {
        let command = ssh_command("Создать каталог", "host", "mkdir -- '/tmp/a b'");
        let script = command.args.last().map(String::as_str).expect("скрипт в последнем аргументе");
        // Префикс обязателен любой удалённой команде, а не только листингу: sshd
        // поднимает неинтерактивный shell с узким PATH, и в нём пакетный rsync или
        // tar из /usr/local/bin не существуют вовсе.
        assert!(
            script.starts_with(&format!(
                "PATH=\"${{PATH:-/usr/bin:/bin}}:{REMOTE_EXTRA_PATH}\"\nexport PATH\n"
            )),
            "{script}"
        );
        assert!(script.ends_with("mkdir -- '/tmp/a b'"), "{script}");
        // PATH сервера идёт первым: если наши каталоги поставить в начало,
        // предпроверка найдёт одну программу, а передача по умолчанию вызовет
        // другую, и замеренное поведение разойдётся с реальным.
        assert!(script.contains("${PATH:-/usr/bin:/bin}:/usr/local/bin"), "{script}");
        // Пустой элемент в PATH означал бы поиск в текущем каталоге приёмника.
        assert!(!script.contains("PATH=\":\""), "{script}");
        // Назначения молчат: полезный ответ листинга и маркер границы не сдвигаются.
        assert!(!script.contains("echo"), "{script}");
    }

    /// Транспортная политика читается из одного места: `ssh` получает блок до
    /// адреса, а `rsync -e` — ту же таблицу одной строкой. Мутант, убравший
    /// опцию из константы, краснит обе проверки.
    #[test]
    fn ssh_options_precede_the_host_and_match_the_rsync_transport() {
        // Таблица приписана целиком: снимется одна опция — проверка краснеет.
        // Самостоятельные проверки на каждую строку были бы само согласованы с
        // константой и не заметили бы пропажи мёртвого датчика (`ConnectTimeout`).
        assert_eq!(
            SSH_OPTIONS,
            [
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=8",
                "-o",
                "ServerAliveInterval=10",
                "-o",
                "ServerAliveCountMax=3",
                "-o",
                "StrictHostKeyChecking=yes",
            ]
        );
        let command = ssh_command("Проверить", "macmini", "pwd");
        let options = SSH_OPTIONS.len();
        assert_eq!(command.args.len(), options + 2);
        assert_eq!(&command.args[..options], SSH_OPTIONS);
        assert_eq!(command.args[options], "macmini");
        assert!(
            SSH_OPTIONS.windows(2).any(|pair| pair[1] == "BatchMode=yes"),
            "неинтерактивность снята: {SSH_OPTIONS:?}"
        );
        assert!(
            SSH_OPTIONS.windows(2).any(|pair| pair[1] == "StrictHostKeyChecking=yes"),
            "политика host-ключа унаследована от конфига площадки: {SSH_OPTIONS:?}"
        );

        let transport = rsync_transport();
        // Строка `-e` разбирается оболочкой на той стороне, поэтому она
        // приписана целиком: склейка через другой разделитель или потеря пары
        // опций меняют именно эту строку.
        assert_eq!(
            transport,
            "ssh -o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=10 \
             -o ServerAliveCountMax=3 -o StrictHostKeyChecking=yes"
        );
    }

    #[test]
    fn remote_env_prefix_matches_the_script_prelude() {
        // Одна и та же цепочка каталогов в обеих формах: предпроверка `rsync`
        // отвечает через `env PATH=…`, передача получает тот же префикс в
        // `--rsync-path`, а скрипты — через export.
        let prefix = remote_env_prefix();
        assert_eq!(
            prefix,
            format!("env PATH=\"${{PATH:-/usr/bin:/bin}}:{REMOTE_EXTRA_PATH}\"")
        );
        assert!(remote_path_prelude().contains(REMOTE_EXTRA_PATH));
    }

    #[test]
    fn listing_script_refuses_unnormalised_sort_and_direction() {
        // sort и direction попадают в shell как литералы, поэтому неизвестное
        // значение должно превратиться в известный ключ, а не в команду.
        let script = listing_script("/srv", 0, None, "name; rm -rf /", "desc; reboot", "", false);
        assert!(!script.contains("rm -rf"), "{script}");
        assert!(!script.contains("reboot"), "{script}");
        assert!(script.contains("case \"name:asc\" in"), "{script}");
        assert!(
            script.contains("Выделение превышает безопасный лимит"),
            "{script}"
        );
        assert!(script.contains("if [ 0 -eq 0 ]; then"), "{script}");
    }

    /// Метаданные листинга собираются пакетами: `stat` на каждый файл превращает
    /// большую удалённую папку в минуты ожидания и в ложное подозрение, что
    /// задача зависла. Пакет режет `xargs -0`, потому что `find -exec … {} +` на
    /// macOS обрывает обход на десятках тысяч имён.
    #[test]
    fn listing_script_collects_metadata_in_batches() {
        let script = listing_script("/srv", 0, Some(10), "name", "asc", "", true);
        // Один вызов stat на пакет файлов вместо цикла построчного запуска; каждая
        // ветка диалекта даёт по два прохода — каталоги и остальные объекты.
        assert_eq!(
            script
                .matches(r#"-print0 2>/dev/null | xargs -0 stat -c '%s|%Y|%n' 2>/dev/null"#)
                .count(),
            2,
            "GNU-ветка должна содержать два пакетных прохода: {script}"
        );
        assert_eq!(
            script
                .matches(r#"-print0 2>/dev/null | xargs -0 stat -f '%z|%m|%N' 2>/dev/null"#)
                .count(),
            2,
            "BSD-ветка должна содержать два пакетных прохода: {script}"
        );
        // Ни одного `-exec`: именно эта форма find теряла имена на больших
        // каталогах, причём guard-проход молча возвращал неполный список.
        assert!(!script.contains("-exec "), "{script}");
        assert!(
            script.contains("-print0 | xargs -0 sh -c"),
            "имена файлов тоже обязаны собираться пакетом через xargs: {script}"
        );
        assert!(!script.contains(r#"while IFS= read -r name"#), "{script}");
        assert!(!script.contains(r#"done < "$matches""#), "{script}");
        // Команды развёрнуты текстом, а не собраны в переменную: zsh не разбивает
        // нецитированное раскрытие переменной, и xargs получил бы программу с
        // именем «stat -f %z|%m|%N».
        assert!(!script.contains("stat_cmd="), "{script}");
        // Разделение на каталоги и остальное делает find, а не shell-тест: иначе
        // символическая ссылка на каталог поехала бы в папки.
        assert!(script.contains(r#"-type d ! -type l -print0"#), "{script}");
        assert!(
            script.contains(r#"! \( -type d ! -type l \) -print0"#),
            "{script}"
        );
        // Связывание имён с метаданными и запасная строка для исчезнувшего объекта.
        assert!(
            script.contains(r#"if ($0 in meta) print meta[$0]"#),
            "{script}"
        );
        assert!(
            script.contains(r#"printf "1\t%s\t0\t0\tf\n", $0"#),
            "исчезнувший объект обязан остаться в листинге: {script}"
        );
        assert!(
            script.contains(r#""$meta" "$matches" > "$rows""#),
            "{script}"
        );
        // Пустой meta-файл не должен превратить разбор во второй проход: ветка
        // различается именем файла, а не NR==FNR.
        assert!(script.contains("FILENAME==metafile"), "{script}");
        assert!(!script.contains("NR==FNR"), "{script}");
        // Временный файл метаданных участвует в очистке, иначе на сервере
        // оставался бы мусор после каждой папки.
        assert!(
            script.contains(r#"rm -f "$rows" "$names" "$matches" "$sorted" "$grouped" "$meta""#),
            "{script}"
        );
    }

    /// Граница полезного вывода: профиль сервера печатает в stdout до нашей
    /// команды, и без отметки этот шум сдвигает позиционный разбор.
    /// Прогресс листинга: без него долгий SSH-обход неотличим от зависшей
    /// вкладки, а отмена не имеет точки опоры. Строки идут в stderr, потому что
    /// stdout остаётся полезным ответом с NUL-разметкой.
    #[test]
    fn listing_script_reports_progress_to_stderr() {
        let script = listing_script("/srv", 0, Some(10), "name", "asc", "", true);
        // Шаг счётчика проверяется один раз: запись в отсутствующий /dev/stderr
        // уронила бы awk посреди пакета и оставила бы неполный список.
        assert!(
            script.contains("if printf '' >/dev/stderr 2>/dev/null; then progress_step=2000; else progress_step=0; fi"),
            "{script}"
        );
        assert!(
            script.contains(
                r#"printf 'FILER-PROGRESS\tnames\t%s\n' "$(awk 'END { print NR }' "$names")" >&2"#
            ),
            "число имён должно приходить до метаданных: {script}"
        );
        assert!(
            script.contains(r#"printf 'FILER-PROGRESS\ttotal\t%s\n' "$total" >&2"#),
            "итог фильтра нужен, чтобы прогресс метаданных показывать дробью: {script}"
        );
        // Пакет режет xargs, и счётчик внутри его оболочки обнулился бы на каждой
        // границе ARG_MAX — поэтому печатает awk, один процесс на весь проход.
        assert_eq!(
            script.matches(r#""FILER-PROGRESS\tmeta\t%d\n", "#).count(),
            4,
            "по одной строке прогресса в каждом awk-проходе обеих веток диалекта: {script}"
        );
        assert_eq!(
            script.matches(r#"if (step > 0 && "#).count(),
            4,
            "счётчик выключается вместе с progress_step: {script}"
        );
        assert_eq!(
            script.matches(r#"-v step="$progress_step""#).count(),
            4,
            "{script}"
        );
        assert_eq!(
            script.matches(r#"fflush("/dev/stderr")"#).count(),
            4,
            "буферизованный stderr показал бы счётчик пакетом в самом конце: {script}"
        );
        // Второй проход продолжает счёт первого, иначе число прыгнуло бы назад.
        assert!(
            script.contains(r#"dir_rows=$(awk 'END { print NR }' "$meta")"#),
            "{script}"
        );
        assert!(script.contains(r#"-v base="$dir_rows""#), "{script}");
        // Счётчик идёт по своему счётчику `seen`, а не по NR: строки скрытых
        // файлов из прохода выбрасываются, и NR показывал бы больше, чем панель
        // когда-нибудь откроет (замер — «метаданные 6 000 / 3 000»).
        assert!(
            script.contains("if (step > 0 && seen % step == 0)"),
            "{script}"
        );
        assert!(script.contains("n=base+seen"), "{script}");
        assert_eq!(
            script.matches(r#"-v hidden=1"#).count(),
            4,
            "при показанных скрытых строки метаданных не выбрасываются: {script}"
        );
        let hidden_off = listing_script("/srv", 0, Some(10), "name", "asc", "", false);
        assert_eq!(
            hidden_off.matches(r#"-v hidden=0"#).count(),
            4,
            "скрытые имена выключены в обеих ветках диалекта: {hidden_off}"
        );
        assert_eq!(
            hidden_off
                .matches(r#"if (hidden == 0 && index(name, ".") == 1) next"#)
                .count(),
            4,
            "{hidden_off}"
        );
    }

    #[test]
    fn parse_progress_reads_only_counters() {
        assert_eq!(
            parse_progress("FILER-PROGRESS\tnames\t41127"),
            Some(("names", 41127))
        );
        assert_eq!(
            parse_progress("FILER-PROGRESS\ttotal\t7"),
            Some(("total", 7))
        );
        assert_eq!(parse_progress("FILER-PROGRESS\tmeta\t12 000"), None);
        assert_eq!(
            parse_progress("FILER-PROGRESS\tmeta\t12000"),
            Some(("meta", 12000))
        );
        assert_eq!(
            parse_progress("FILER-PROGRESS\tmeta\t 12000 "),
            Some(("meta", 12000))
        );
        // Неизвестный этап — не счётчик: профиль сервера вправе напечатать что
        // угодно, и такая строка должна остаться в тексте ошибки.
        assert_eq!(parse_progress("FILER-PROGRESS\tbogus\t1"), None);
        assert_eq!(parse_progress("zsh: command not found: stat"), None);
        assert_eq!(parse_progress("FILER-PROGRESS"), None);
        assert_eq!(parse_progress(""), None);
    }

    #[test]
    fn error_detail_keeps_the_tail_and_drops_counters() {
        let lines: Vec<String> = (0..12)
            .map(|index| format!("FILER-PROGRESS\tmeta\t{}", index * 2000))
            .chain([
                "первая строка шума".to_string(),
                "find: Argument list too long".to_string(),
            ])
            .collect();
        let detail = error_detail(&lines);
        assert_eq!(detail, "первая строка шума\nfind: Argument list too long");
        // Длинный вывод сервера не должен тонуть в журнале: оставляем хвост.
        let many: Vec<String> = (0..20)
            .map(|index| format!("строка {index}"))
            .chain(std::iter::once("финальная причина".to_string()))
            .collect();
        let detail = error_detail(&many);
        assert!(detail.starts_with("…пропущено строк: 13"), "{detail}");
        assert!(detail.ends_with("финальная причина"), "{detail}");
    }

    /// Разница между «ключ не доверен» и «сетью не пахнет» видна пользователю,
    /// а не только в сырых строках площадки: причина становится заголовком, а
    /// вывод остаётся под ней. Непохожий вывод трогать нельзя.
    #[test]
    fn ssh_error_text_leads_with_the_reason_and_keeps_the_raw_tail() {
        let lines = vec![
            "ssh: connect to host 127.0.0.1 port 22: Connection refused".to_string(),
        ];
        let text = ssh_error_text("macmini", &lines, "ssh: connect to host 127.0.0.1 port 22: Connection refused");
        let mut shown = text.lines();
        assert_eq!(
            shown.next().unwrap(),
            "SSH macmini: ssh-сервер отказал в соединении: порт закрыт или служба не запущена"
        );
        assert_eq!(
            shown.next().unwrap(),
            "ssh: connect to host 127.0.0.1 port 22: Connection refused"
        );
        assert!(shown.next().is_none(), "к сообщению добавилась отсебятина: {text}");
        // Причина не угадывается: чужой вывод отдаётся как есть, без дописок.
        let noise = vec!["zsh:1: command not found: du".to_string()];
        assert_eq!(ssh_error_text("macmini", &noise, "zsh:1: command not found: du"), "SSH macmini: zsh:1: command not found: du");
        // Пустой хвост не оставляет висячего перевода строки.
        assert_eq!(ssh_error_text("macmini", &noise, ""), "SSH macmini:");
    }

    /// Реестр листингов — единственная точка, по которой отмена находит процесс.
    /// Повторный id и уже завершившийся запрос должны различаться молча.
    #[test]
    fn listing_registry_tracks_requests_by_id() {
        let key = "unit-registry-probe";
        assert!(!cancel_listing(key), "отмена несуществующего запроса");
        let first = ListingGuard::start(key).expect("первый запрос с id");
        assert!(
            ListingGuard::start(key).is_none(),
            "два обхода под одним id потеряли бы первый процесс"
        );
        assert!(!first.is_cancelled());
        drop(first);
        // Запись освобождается вместе с guard-ом: иначе второй листинг той же
        // папки получал бы отказ «уже выполняется» навсегда.
        let second = ListingGuard::start(key).expect("id освободился после завершения");
        assert!(cancel_listing(key), "отмена находит активный запрос");
        assert!(second.is_cancelled(), "флаг отмены видит поток запуска");
        assert!(!cancel_listing(key), "повторная отмена уже снятого запроса");
    }

    /// Отмена до записи pid: процесса ещё нет в реестре, и останавливать его
    /// обязан поток запуска, а не сигнал группе.
    #[test]
    fn listing_cancelled_before_pid_is_visible_to_the_launcher() {
        let key = "unit-registry-race";
        let guard = ListingGuard::start(key).expect("свободный id");
        assert!(guard.attached(0xFFFF_FFFE), "pid записывается без отмены");
        drop(guard);

        let guard = ListingGuard::start(key).expect("id снова свободен");
        assert!(cancel_listing(key));
        assert!(
            !guard.attached(0xFFFF_FFFD),
            "attached обязан заметить отмену в окне до записи pid"
        );
        assert!(guard.is_cancelled());
    }

    #[test]
    fn paged_limit_respects_the_default_and_the_ceiling() {
        assert_eq!(paged_limit(0), DEFAULT_DIRECTORY_LIMIT);
        assert_eq!(paged_limit(25), 25);
        assert_eq!(paged_limit(usize::MAX), MAX_DIRECTORY_LIMIT);
    }

    #[test]
    fn remote_output_boundary_drops_the_shell_prelude() {
        let script = marked_script("pwd");
        assert!(
            script.starts_with("printf '%s\\n' FILER-OUTPUT-1\n"),
            "отметка не первой строкой: {script}"
        );
        assert!(
            script.ends_with("\npwd"),
            "скрипт испорчен обёрткой: {script}"
        );

        assert_eq!(
            strip_shell_prelude("macmini", "Welcome to Ubuntu\r\nFILER-OUTPUT-1\n/srv/a\n")
                .unwrap(),
            "/srv/a\n"
        );
        // Профиль без перевода строки на конце склеился бы с отметкой — граница
        // ищется по содержимому, а не по началу строки.
        assert_eq!(
            strip_shell_prelude("macmini", " MOTD FILER-OUTPUT-1\x00/srv/a\x00").unwrap(),
            "\x00/srv/a\x00"
        );
        // Первая отметка — граница, вторая уже стала данными: файл вправе
        // называться так же, и принятие её за границу съело бы половину ответа.
        assert_eq!(
            strip_shell_prelude("macmini", "FILER-OUTPUT-1\nFILER-OUTPUT-1\n").unwrap(),
            "FILER-OUTPUT-1\n"
        );
        // Пустой полезный вывод остаётся пустым: так отвечает `ls -A` на пустой
        // папке, и это отсутствие объектов, а не ошибка.
        assert_eq!(
            strip_shell_prelude("macmini", "FILER-OUTPUT-1\n").unwrap(),
            ""
        );
        // Отметки нет значит команда не выполнилась: молчаливая пустая строка
        // здесь означала бы «объектов нет».
        assert!(strip_shell_prelude("macmini", "Connection closed by remote host").is_err());
    }

    #[test]
    fn parses_remote_rows_and_preserves_spaces() {
        let output = "/home/alex\n\x002\x00\n0\tfolder\t0\t1700000001\td\n1\tread me.txt\t12\t1700000000\tf\n";
        let page = parse_listing_page("macmini", output.as_bytes(), 0, 2).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.entries.len(), 2);
        assert_eq!(page.entries[0].name, "folder");
        assert_eq!(page.entries[0].path, "macmini:/home/alex/folder");
        assert_eq!(page.entries[1].name, "read me.txt");
        assert_eq!(page.entries[1].path, "macmini:/home/alex/read me.txt");
        assert_eq!(page.entries[1].size, Some(12));
        assert_eq!(page.entries[1].modified, Some(1_700_000_000_000));
    }

    #[test]
    fn ambiguous_remote_listing_is_rejected() {
        let newline_name = "/home/alex\n\x001\x00\n1\tx\n..\t1\t1700000000\tf\n";
        assert!(parse_listing_page("macmini", newline_name.as_bytes(), 0, 10).is_err());
        let parent_name = "/home/alex\n\x001\x00\n1\t..\t1\t1700000000\tf\n";
        assert!(parse_listing_page("macmini", parent_name.as_bytes(), 0, 10).is_err());
    }

    /// Строгий декодинг остаётся доступным отдельно от запуска ssh: байты с
    /// невалидной последовательностью проверяются без живого соединения.
    #[test]
    fn strict_stdout_decode_keeps_the_payload_and_names_the_failure() {
        // Хвостовый перевод строки остаётся: граница ответа — отметка, а не
        // форматирование, и каждое поле обрезает свой хвост само.
        assert_eq!(
            decode_remote_stdout("macmini", b"FILER-OUTPUT-1\n/srv/a\n".to_vec()).unwrap(),
            "/srv/a\n"
        );
        let broken =
            decode_remote_stdout("macmini", b"FILER-OUTPUT-1\n\xff\xfe".to_vec()).unwrap_err();
        assert!(broken.contains("не-UTF8"), "{broken}");
        let unmarked =
            decode_remote_stdout("macmini", b"Connection closed by remote host".to_vec())
                .unwrap_err();
        assert!(unmarked.contains("без отметки"), "{unmarked}");
    }

    /// Имя вне UTF-8 не должно выглядеть как «неразобрана запись списка»: у
    /// вызывающего должен быть номер записи и причина, чтобы решать, блокировать
    /// страницу или экранировать имя.
    #[test]
    fn broken_listing_rows_are_attributed_to_a_row_and_a_cause() {
        let four_columns = b"/home/alex\n\02\0\n1\tshort.txt\t12\t1700000000\n";
        let error = parse_listing_page("macmini", four_columns, 0, 10).unwrap_err();
        assert!(matches!(
            error,
            ListingParseError::BadFieldCount { row: 1, got: 4 }
        ));

        let late_bytes =
            b"/home/alex\n\02\0\n1\tok.txt\t12\t1700000000\tf\n1\t\xff\xfe\t12\t1700000000\tf\n";
        let error = parse_listing_page("macmini", late_bytes, 0, 10).unwrap_err();
        assert!(matches!(error, ListingParseError::NonUtf8Name { row: 2 }));
        let message = error.message("macmini");
        assert!(message.contains("№2"), "{message}");

        let bell = b"/home/alex\n\01\0\n1\tbe\x07l.txt\t12\t1700000000\tf\n";
        let error = parse_listing_page("macmini", bell, 0, 10).unwrap_err();
        assert!(matches!(
            error,
            ListingParseError::ControlInPath { row: 1, .. }
        ));
        assert!(
            error.message("macmini").contains("управляющий символ"),
            "{}",
            error.message("macmini")
        );

        let bad_rank = b"/home/alex\n\01\0\nx\tfile.txt\t12\t1700000000\tf\n";
        assert!(matches!(
            parse_listing_page("macmini", bad_rank, 0, 10).unwrap_err(),
            ListingParseError::BadRank { row: 1 }
        ));

        let broken_dir = b"\xff\xfe\n\01\0\n";
        assert!(matches!(
            parse_listing_page("macmini", broken_dir, 0, 10).unwrap_err(),
            ListingParseError::CurrentDirNotUnicode
        ));
    }

    /// Парсер получает нарезанные байты, а не весь ответ ssh: шум профиля и
    /// отметка обязаны сниматься до разбора. Если это потеряется, листинг падёт
    /// на первом же каталоге, и заметен такой регресс будет только на живой сети,
    /// поэтому граница проверяется здесь, на готовых байтах.
    #[test]
    fn listing_payload_is_cut_from_the_marker_before_parsing() {
        let noisy =
            b"Welcome to Ubuntu\r\nFILER-OUTPUT-1\n/home/alex\n\01\0\n1\tok.txt\t12\t1700000000\tf\n";
        let page = parse_listing_page("macmini", cut_output_marker(noisy).unwrap(), 0, 10).unwrap();
        assert_eq!(page.entries[0].name, "ok.txt");

        // Имя вне UTF-8 остаётся названным по записи: граница ищется в байтах,
        // а не после строгого декодинга всего ответа.
        let broken = b"MOTD FILER-OUTPUT-1\n/home/alex\n\01\0\n1\t\xff\xfe\t12\t1700000000\tf\n";
        let error =
            parse_listing_page("macmini", cut_output_marker(broken).unwrap(), 0, 10).unwrap_err();
        assert!(
            matches!(error, ListingParseError::NonUtf8Name { row: 1 }),
            "{error:?}"
        );

        // Файл с именем равным отметке: граница — первое вхождение, второе
        // остаётся данными каталога.
        let doubled = b"FILER-OUTPUT-1\nFILER-OUTPUT-1\n\01\0\n";
        assert_eq!(
            cut_output_marker(doubled),
            Some(&b"FILER-OUTPUT-1\n\01\0\n"[..])
        );
        assert_eq!(cut_output_marker(b"Connection closed by remote host"), None);
        assert!(ListingParseError::MissingMarker
            .message("macmini")
            .contains("без отметки"));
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
        let hidden = crate::sync::sh_quote(&format!("{path}/.hidden"));
        let cyrillic = crate::sync::sh_quote(&format!("{path}/Привет.txt"));
        // Файл с именем равным отметке вывода: граница полезного ответа ищется по
        // первому вхождению, поэтому данные не должны быть приняты за шум профиля.
        let marker_file = crate::sync::sh_quote(&format!("{path}/{OUTPUT_MARKER}"));
        shell(&format!(
            "rm -rf {quoted} && mkdir -p {quoted}/sub && printf x > {file} && printf y > {deep} && i=1; while [ \"$i\" -le 25 ]; do printf x > {quoted}/file-$i.txt; i=$((i+1)); done && printf h > {hidden} && printf x > {cyrillic} && printf m > {marker_file}"
        ));

        let first = list(&target, 0, 10, "name", "asc", "", false).unwrap();
        assert_eq!(first.total, 29);
        assert_eq!(first.entries.len(), 10);
        assert_eq!(first.entries[0].name, "sub");
        let second = list(&target, 10, 10, "name", "asc", "", false).unwrap();
        assert_eq!(second.total, 29);
        assert_eq!(second.entries.len(), 10);
        assert!(first
            .entries
            .iter()
            .all(|entry| !second.entries.iter().any(|other| other.path == entry.path)));
        let filtered = list(&target, 0, 10, "name", "asc", "file-2", false).unwrap();
        assert_eq!(filtered.total, 7);
        assert!(filtered
            .entries
            .iter()
            .all(|entry| entry.name.contains("file-2")));
        let cyrillic_match = list(&target, 0, 10, "name", "asc", "привет", false).unwrap();
        assert_eq!(cyrillic_match.total, 1);
        assert_eq!(cyrillic_match.entries[0].name, "Привет.txt");
        let with_hidden = list(&target, 0, 50, "name", "asc", "", true).unwrap();
        assert_eq!(with_hidden.total, 30);
        assert!(with_hidden
            .entries
            .iter()
            .any(|entry| entry.name == ".hidden"));
        assert!(with_hidden
            .entries
            .iter()
            .any(|entry| entry.name == "read me.txt"));
        // Отметка в теле ответа не съедает данные: файл с таким именем остаётся
        // видимым ровно один раз, а разбор не обрезает листинг по его строке.
        assert_eq!(
            with_hidden
                .entries
                .iter()
                .filter(|entry| entry.name == OUTPUT_MARKER)
                .count(),
            1
        );
        let all = list_all(&target, "", true).unwrap();
        assert_eq!(all.len(), 30);
        assert!(all.iter().any(|entry| entry.name == OUTPUT_MARKER));
        // 1.2b на живом сервере: имена `file-1…file-25` обязаны идти по числу,
        // а не по байту. Лексикографический порядок ставит `file-10` вторым, и
        // только фактический прогон через `sort` это ловит — на зеркале скрипт
        // не исполняется.
        let numbered: Vec<String> = all
            .iter()
            .filter(|entry| entry.name.starts_with("file-"))
            .map(|entry| entry.name.clone())
            .collect();
        let expected: Vec<String> = (1..=25).map(|i| format!("file-{i}.txt")).collect();
        assert_eq!(numbered, expected, "серверная сортировка имён не натуральная");
        let capacity = find_remote_capacity(&[target.clone()], &target, false).unwrap();
        assert!(capacity.required_bytes.unwrap() > 0);
        assert!(capacity.available_bytes.is_some());
        shell(&format!(
            "bad=$(printf 'bad\\nname'); printf x > {quoted}/$bad"
        ));
        assert!(list(&target, 0, 10, "name", "asc", "", false).is_err());
        let home_path = home(&host).unwrap();
        assert!(home_path.starts_with('/'));
        // Вход по одному хосту раскрывается адресной строкой в `host:<home>`,
        // поэтому список `host:` и список домашнего каталога обязаны совпадать:
        // иначе панель показала бы по одному входу два разных содержимого.
        let by_host = list(&format!("{host}:"), 0, 10, "name", "asc", "", true).unwrap();
        let by_home = list(
            &format!("{host}:{home_path}"),
            0,
            10,
            "name",
            "asc",
            "",
            true,
        )
        .unwrap();
        let names = |page: &DirectoryPage| -> Vec<String> {
            page.entries
                .iter()
                .map(|entry| entry.name.clone())
                .collect()
        };
        assert_eq!(by_host.total, by_home.total);
        assert_eq!(names(&by_host), names(&by_home));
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
    fn remote_large_page_is_bounded() {
        use std::process::Command;
        use std::time::Instant;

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
        // Кроме 1000 файлов в песочнице есть каталог, символическая ссылка на файл
        // и скрытый объект: пакетный сбор метаданных обязан сохранять прежнее
        // разделение «каталог / всё остальное», включая ссылку на каталог.
        shell(&format!(
            "rm -rf {quoted} && mkdir -p {quoted}/sub && i=1; while [ \"$i\" -le 1000 ]; do name=$(printf '%04d' \"$i\"); printf x > {quoted}/file-$name.txt; i=$((i+1)); done && ln -s file-0001.txt {quoted}/link-to-file && ln -s sub {quoted}/link-to-sub && printf h > {quoted}/.hidden"
        ));

        let started = Instant::now();
        let page = list(&target, 0, 25, "name", "asc", "", false).unwrap();
        let elapsed = started.elapsed();
        assert_eq!(page.total, 1003);
        assert_eq!(page.entries.len(), 25);
        assert_eq!(page.entries[0].name, "sub");
        assert!(page.entries[0].is_dir);
        assert_eq!(page.entries[1].name, "file-0001.txt");
        assert_eq!(page.entries[24].name, "file-0024.txt");
        // Порог по замерам: пакетный stat на этой же машине даёт сотые доли
        // секунды, запуск stat на каждый файл — около 2.9 с. 1.5 с оставляют запас
        // на живой sshd, но не пропускают возврат к циклу.
        assert!(
            elapsed.as_millis() < 1500,
            "страница из 1000+ объектов собралась за {elapsed:?}"
        );
        eprintln!("remote page: 1003 objects, 25 rows, {elapsed:?}");
        let search_started = Instant::now();
        let filtered = list(&target, 0, 25, "name", "asc", "file-0999", false).unwrap();
        let search_elapsed = search_started.elapsed();
        assert_eq!(filtered.total, 1);
        assert_eq!(filtered.entries[0].name, "file-0999.txt");
        assert!(
            search_elapsed.as_millis() < 1500,
            "фильтр по 1000+ объектам занял {search_elapsed:?}"
        );
        eprintln!("remote filtered page: 1003 objects, 1 match, {search_elapsed:?}");
        // Ссылки не становятся каталогами, даже когда указывают на каталог.
        let links = list(&target, 0, 25, "name", "asc", "link-to", false).unwrap();
        assert_eq!(links.total, 2);
        assert!(
            links
                .entries
                .iter()
                .all(|entry| !entry.is_dir && entry.name.starts_with("link-to")),
            "{:?}",
            links.entries.iter().map(|e| &e.name).collect::<Vec<_>>()
        );
        shell(&format!("rm -rf {quoted}"));
    }

    /// Живой прогресс листинга: счётчики должны приходить во время обхода, а не
    /// одним пакетом после ответа, иначе панель не отличает долгую папку от сбоя.
    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_listing_streams_progress() {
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
            let output = Command::new("ssh")
                .arg(&host)
                .arg(script)
                .output()
                .expect("ssh должен запускаться");
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let fixture = format!("{path}-progress");
        let quoted = crate::sync::sh_quote(&fixture);
        // 3 000 видимых и 3 000 скрытых объектов: скрытые не показываются, но
        // `find` в проходах метаданных их всё равно находит, и счётчик, считающий
        // все строки, обогнал бы знаменатель («метаданные 6 000 / 3 000»).
        // Генерация одним `xargs touch`, а не циклом, иначе фикстура создаётся
        // дольше, чем проверяется.
        shell(&format!(
            "rm -rf {quoted} && mkdir -p {quoted} && cd {quoted} && seq 1 3000 | awk '{{print \"f-\" $1; print \".h-\" $1 }}' | xargs touch"
        ));

        let mut events: Vec<ListingProgress> = Vec::new();
        let page = list_impl(
            &format!("{host}:{fixture}"),
            0,
            Some(50),
            "name",
            "asc",
            "",
            false,
            Some("live-progress"),
            &mut |progress| events.push(progress),
        )
        .expect("листинг фикстуры должен завершиться");
        shell(&format!("rm -rf {quoted}"));

        assert_eq!(page.total, 3000);
        assert_eq!(page.entries.len(), 50);
        assert!(
            !events.is_empty(),
            "за весь обход не пришло ни одного события прогресса"
        );
        assert!(
            events
                .iter()
                .all(|event| event.request_id == "live-progress"
                    && event.path == format!("{host}:{fixture}")),
            "события должны относиться к этому запросу: {events:?}"
        );
        assert!(
            events
                .iter()
                .all(|event| event.scanned <= event.total.unwrap_or(event.scanned)),
            "счётчик не может превышать знаменатель: {events:?}"
        );
        let names = events
            .iter()
            .filter(|event| event.stage == "names")
            .collect::<Vec<_>>();
        assert_eq!(names.len(), 1, "число имён приходит один раз: {events:?}");
        assert_eq!(names[0].scanned, 3000);
        assert_eq!(
            names[0].total, None,
            "до фильтра знаменателя нет: {names:?}"
        );
        let filter = events
            .iter()
            .filter(|event| event.stage == "filter")
            .collect::<Vec<_>>();
        assert_eq!(filter.len(), 1, "{events:?}");
        assert_eq!(filter[0].scanned, 3000);
        assert_eq!(filter[0].total, Some(3000));
        let meta = events
            .iter()
            .filter(|event| event.stage == "metadata")
            .collect::<Vec<_>>();
        // Шаг 2000 на 3 000 видимых объектов даёт одно событие; скрытые в счётчик
        // не входят, иначе их было бы три (2 000, 4 000 и 6 000 строк `stat`).
        assert_eq!(
            meta.iter().map(|event| event.scanned).collect::<Vec<_>>(),
            vec![2000],
            "счётчик метаданных обязан считать только показываемые объекты: {events:?}"
        );
        assert!(meta.iter().all(|event| event.total == Some(3000)));
        let stages = events
            .iter()
            .map(|event| event.stage)
            .collect::<Vec<_>>()
            .join(",");
        assert_eq!(stages, "connect,names,filter,metadata", "{events:?}");
    }

    /// Отмена живого ssh-обхода: запрос возвращается сразу, а не по истечении
    /// всей команды. Иначе «Отмена» была бы косметикой.
    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn cancel_remote_listing_stops_a_live_run() {
        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, .. } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let key = "live-cancel";
        let guard = ListingGuard::start(key).expect("свободный id");
        let canceller = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            cancel_listing(key)
        });
        let started = Instant::now();
        let outcome = ssh_output_tracked(&host, "sleep 30", Some(&guard), &mut |_, _| {});
        let stopped = canceller.join().expect("поток отмены не завершился");
        let elapsed = started.elapsed();
        assert!(stopped, "отмена не нашла активный запрос");
        let error = outcome.expect_err("спящая команда должна вернуться ошибкой отмены");
        assert_eq!(error, LISTING_CANCELLED, "{error}");
        assert!(
            elapsed < Duration::from_secs(10),
            "обход дождался конца ssh-команды: {elapsed:?}"
        );
        // Реестр очищен: повторный листинг той же папки не блокируется.
        assert!(
            ListingGuard::start(key).is_some(),
            "запись реестра осталась после отмены"
        );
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
            assert!(run_commands(commands), "{task:?}");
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
            base: String::new(),
            renamed: vec![],
        };
        let preflight =
            find_remote_transfer(&[upload.to_string_lossy().into_owned()], &target, false).unwrap();
        assert!(preflight.conflicts.is_empty());
        run_copy(true, upload_task);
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
        let conflict_commands = crate::sync::remote_copy_commands(&crate::platform::Task::Copy {
            sources: vec![upload.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        })
        .unwrap();
        assert!(!run_commands(conflict_commands));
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
            base: String::new(),
            renamed: vec![],
        };
        let fallback_commands =
            crate::sync::remote_copy_commands_with(&fallback_conflict, false).unwrap();
        assert!(!run_commands(fallback_commands));
        assert!(upload.exists());

        let remote_file = format!("{path}/remote.txt");
        shell(&format!(
            "printf remote-data > {}",
            crate::sync::sh_quote(&remote_file)
        ));
        let download_task = crate::platform::Task::Copy {
            sources: vec![format!("{host}:{remote_file}")],
            destination: download_dir.to_string_lossy().into_owned(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        run_copy(true, download_task);
        assert_eq!(
            fs::read(download_dir.join("remote.txt")).unwrap(),
            b"remote-data"
        );

        let tree = root.join("tree");
        fs::create_dir_all(tree.join("nested")).unwrap();
        fs::write(tree.join("nested/local.txt"), b"tree-local").unwrap();
        run_copy(
            true,
            crate::platform::Task::Copy {
                sources: vec![tree.to_string_lossy().into_owned()],
                destination: target.clone(),
                overwrite: false,
                base: String::new(),
                renamed: vec![],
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
            true,
            crate::platform::Task::Copy {
                sources: vec![format!("{host}:{remote_tree}")],
                destination: download_dir.to_string_lossy().into_owned(),
                overwrite: false,
                base: String::new(),
                renamed: vec![],
            },
        );
        assert_eq!(
            fs::read(download_dir.join("remote-tree/deep.txt")).unwrap(),
            b"tree-remote"
        );

        shell(&format!("rm -rf {quoted}"));
        fs::remove_dir_all(&root).unwrap();
    }

    /// Копирование между двумя SSH-панелями: локальный scp пропускает данные
    /// через себя, и ни один из серверов чужого пути не видит. Оба адреса — один и
    /// хост: известного ключа второго сервера в тестовом контуре нет, а поведение
    /// от разных имён машин не зависит.
    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_to_remote_copy_lands_on_the_second_panel() {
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
        shell(&format!(
            "rm -rf {quoted} && mkdir -p {quoted}/from {quoted}/to && printf relay > {quoted}/from/a.txt"
        ));

        let task = crate::platform::Task::Copy {
            sources: vec![format!("{host}:{path}/from/a.txt")],
            destination: format!("{host}:{path}/to"),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        let commands = crate::sync::remote_copy_commands_with(&task, false).unwrap();
        assert!(
            commands.iter().any(|command| {
                let options = crate::remote::SSH_OPTIONS.len();
                command.program == "scp"
                    && command.args.len() == options + 5
                    && &command.args[..options] == crate::remote::SSH_OPTIONS
                    && command.args[options..options + 3] == ["-s", "-r", "-p"][..]
            }),
            "scp должен получать блок опций и два удалённых адреса: {commands:?}"
        );
        assert!(run_commands(commands), "{task:?}");
        let read = |relative: &str| {
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/{relative}"))
                ),
            )
            .unwrap()
        };
        assert_eq!(read("to/a.txt").trim(), "relay");
        assert_eq!(
            read("from/a.txt").trim(),
            "relay",
            "копирование не должно трогать источник"
        );
        let leftovers =
            ssh_output(&host, &format!("find {quoted} -name '.filer-*' -print")).unwrap();
        assert!(
            leftovers.trim().is_empty(),
            "межсерверная передача оставила временные файлы: {leftovers}"
        );

        shell(&format!("rm -rf {quoted}"));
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
            assert!(run_commands(crate::platform::plan(&task)), "{task:?}");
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
            base: String::new(),
            renamed: vec![],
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

        let merge_source = root.join("merge-src");
        fs::create_dir_all(merge_source.join("sub")).unwrap();
        fs::write(merge_source.join("sub/shared.txt"), b"source").unwrap();
        fs::write(merge_source.join("new.txt"), b"new").unwrap();
        let merge_target = format!("{path}/merge-src");
        let merge_quoted = crate::sync::sh_quote(&merge_target);
        shell(&format!(
            "mkdir -p {merge_quoted}/sub && printf target > {merge_quoted}/sub/shared.txt && printf existing > {merge_quoted}/existing.txt"
        ));
        run_task(crate::platform::Task::Move {
            sources: vec![merge_source.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: true,
            base: String::new(),
            renamed: vec![],
        });
        assert!(!merge_source.exists());
        assert_eq!(
            ssh_output(&host, &format!("cat {merge_quoted}/sub/shared.txt"))
                .unwrap()
                .trim(),
            "source"
        );
        assert_eq!(
            ssh_output(&host, &format!("cat {merge_quoted}/existing.txt"))
                .unwrap()
                .trim(),
            "existing"
        );
        assert_eq!(
            ssh_output(&host, &format!("cat {merge_quoted}/new.txt"))
                .unwrap()
                .trim(),
            "new"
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
            base: String::new(),
            renamed: vec![],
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
        // Неудачная публикация не имеет права трогать источник: trap в скрипте
        // удалённой публикации когда-то делал rm -rf "$from" без различения
        // staging и пользовательского файла.
        assert_eq!(
            ssh_output(
                &host,
                &format!("cat {}", crate::sync::sh_quote(&format!("{path}/b.txt")))
            )
            .unwrap()
            .trim(),
            "keep"
        );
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

        // Переименование каталога поверх существующего каталога обязано
        // объединить содержимое с приоритетом источника. Прежний `mv -f`
        // положил бы источник внутрь как dst_dir/src_dir и вернул код 0.
        let remote = |rel: &str| crate::sync::sh_quote(&format!("{path}/{rel}"));
        shell(&format!(
            "mkdir -p {src} {dst} && printf from-src > {src}/shared && printf from-src > {src}/new \
             && printf from-dst > {dst}/shared && printf from-dst > {dst}/old",
            src = remote("src_dir"),
            dst = remote("dst_dir"),
        ));
        assert!(run(Task::Rename {
            from: format!("{host}:{path}/src_dir"),
            to: format!("{host}:{path}/dst_dir"),
            overwrite: true,
        }));
        assert_eq!(
            ssh_output(&host, &format!("cat {}", remote("dst_dir/shared")))
                .unwrap()
                .trim(),
            "from-src"
        );
        assert_eq!(
            ssh_output(&host, &format!("cat {}", remote("dst_dir/old")))
                .unwrap()
                .trim(),
            "from-dst"
        );
        assert_eq!(
            ssh_output(&host, &format!("cat {}", remote("dst_dir/new")))
                .unwrap()
                .trim(),
            "from-src"
        );
        // Источник поглощён целью: ни самого каталога, ни вложенности остаться не должно.
        assert!(ssh_output(
            &host,
            &format!(
                "if [ -e {} ] || [ -e {} ]; then echo yes; fi",
                remote("src_dir"),
                remote("dst_dir/src_dir")
            ),
        )
        .unwrap()
        .trim()
        .is_empty());

        // Групповое переименование (TC 2.1): порядок шагов пришёл из фронтенда, на
        // той стороне каждый шаг — отдельный `mv` с проверкой занятого приёмника.
        let group = |rel: &str| crate::sync::sh_quote(&format!("{path}/grp/{rel}"));
        shell(&format!(
            "rm -rf {grp} && mkdir -p {grp} && for n in 1 2 3; do printf \"$n\" > {grp}/$n.txt; done \
             && printf readme > {grp}/README.txt && printf md > {grp}/keep.md",
            grp = group(""),
        ));
        let row = |from: &str, to: &str, case_only: bool| crate::platform::RenamePair {
            from: format!("{host}:{path}/grp/{from}"),
            to: format!("{host}:{path}/grp/{to}"),
            case_only,
        };
        assert!(run(Task::RenameMany {
            pairs: vec![
                row("3.txt", "4.txt", false),
                row("2.txt", "3.txt", false),
                row("1.txt", "2.txt", false),
                // Регистровая строка: на случай-нечувствительной FS прямой `mv` —
                // запись файла самому себе, планировщик разводит её через
                // промежуточное имя и здесь.
                row("README.txt", "readme.txt", true),
            ],
        }));
        for (name, content) in [("2.txt", "1"), ("3.txt", "2"), ("4.txt", "3")] {
            assert_eq!(
                ssh_output(&host, &format!("cat {}", group(name))).unwrap().trim(),
                content,
                "цепочка шагов перепутала содержимое: {name}"
            );
        }
        assert_eq!(
            ssh_output(&host, &format!("cat {}", group("readme.txt")))
                .unwrap()
                .trim(),
            "readme"
        );
        assert!(ssh_output(
            &host,
            &format!("if [ -e {} ]; then echo yes; fi", group("README.txt.filer-case")),
        )
        .unwrap()
        .trim()
        .is_empty());

        // Спорная строка не исполняется и не трогает ни источник, ни приёмник;
        // следующий за ней шаг до неё не доходит.
        shell(&format!("printf taken > {}", group("taken.txt")));
        assert!(!run(Task::RenameMany {
            pairs: vec![row("keep.md", "taken.txt", false), row("missing.txt", "x.txt", false)],
        }));
        assert_eq!(
            ssh_output(&host, &format!("cat {}", group("taken.txt")))
                .unwrap()
                .trim(),
            "taken"
        );
        assert_eq!(
            ssh_output(&host, &format!("cat {}", group("keep.md")))
                .unwrap()
                .trim(),
            "md"
        );
        assert!(ssh_output(
            &host,
            &format!("if [ -e {} ]; then echo yes; fi", group("x.txt")),
        )
        .unwrap()
        .trim()
        .is_empty());
        shell(&format!("rm -rf {}", group("")));

        shell(&format!("rm -rf {quoted}"));
    }
}
