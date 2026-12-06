//! Оценка места и inodes до передачи: только нативные API ОС и потоковый обход.

use crate::platform::quiet_command;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::async_runtime::spawn_blocking;

const MAX_ESTIMATE_ENTRIES: u64 = 100_000;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferCapacity {
    pub required_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
    pub free_inodes: Option<u64>,
    pub estimated_entries: Option<u64>,
    pub warnings: Vec<String>,
    pub blocked_reason: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct Capacity {
    pub available_bytes: u64,
    pub free_inodes: Option<u64>,
}

#[derive(Debug, Clone, Copy)]
pub struct SizeEstimate {
    pub bytes: u64,
    pub entries: u64,
}

#[tauri::command]
pub async fn local_transfer_capacity(
    sources: Vec<String>,
    destination: String,
    move_files: bool,
) -> Result<TransferCapacity, String> {
    spawn_blocking(move || local_capacity(&sources, &destination, move_files))
        .await
        .map_err(|error| format!("Проверка места прервана: {error}"))?
}

pub fn local_capacity(
    sources: &[String],
    destination: &str,
    move_files: bool,
) -> Result<TransferCapacity, String> {
    let destination_volume = filesystem_id(Path::new(destination));
    let mut required_bytes = Some(0u64);
    let mut estimated_entries = Some(0u64);
    // Перемещение публикуется через временную копию рядом с приёмником, а
    // источник освобождает место только после публикации. Если источник лежит
    // на том же разделе, пик занятости вдвое выше, чем у копирования.
    let mut staged_bytes = 0u64;
    let mut staged_entries = 0u64;
    for source in sources {
        let path = Path::new(source);
        match estimate_path(path)? {
            Some(estimate) => {
                if let Some(total) = required_bytes.as_mut() {
                    *total = total.saturating_add(estimate.bytes);
                }
                if let Some(total) = estimated_entries.as_mut() {
                    *total = total.saturating_add(estimate.entries);
                }
                if move_files && shares_volume(path, &destination_volume) {
                    staged_bytes = staged_bytes.saturating_add(estimate.bytes);
                    staged_entries = staged_entries.saturating_add(estimate.entries);
                }
            }
            None => {
                required_bytes = None;
                estimated_entries = None;
            }
        }
    }
    let staging_counted = move_files && (staged_bytes > 0 || staged_entries > 0);
    if staging_counted {
        if let Some(total) = required_bytes.as_mut() {
            *total = total.saturating_add(staged_bytes);
        }
        if let Some(total) = estimated_entries.as_mut() {
            *total = total.saturating_add(staged_entries);
        }
    }
    let capacity = capacity_for_path(destination);
    let mut result = evaluate_capacity(required_bytes, estimated_entries, capacity, !cfg!(windows));
    if staging_counted {
        result.warnings.push(
            "Учтена временная копия: перемещение внутри одного раздела занимает место до удаления источника."
                .into(),
        );
    }
    Ok(result)
}

/// Идентификатор хранилища пути в виде строки: `st_dev` на POSIX, начало
/// канонического пути на Windows. `None`, когда определить не удалось.
#[cfg(unix)]
fn filesystem_id(path: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path)
        .ok()
        .map(|metadata| metadata.dev().to_string())
}

#[cfg(windows)]
fn filesystem_id(path: &Path) -> Option<String> {
    // Разрешается только реально существующий путь. Для несуществующего
    // приёмника возвращается `None`, и `shares_volume` считает том общим:
    // прежний фолбэк на исходную строку давал `D:\…` против `\\?\D:\…` у
    // источника, проверка переставала быть консервативной и занижала нужное
    // место для перемещения с публикацией через staging.
    let canonical = fs::canonicalize(path).ok()?;
    let text = canonical.to_string_lossy().into_owned();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        // Общий ресурс: том = `\\сервер\шара`, а не `UNC`.
        let mut parts = rest.splitn(3, '\\');
        let server = parts.next()?;
        let share = parts.next()?;
        return Some(format!(r"\\{server}\{share}"));
    }
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    Some(
        text.chars()
            .take_while(|ch| *ch != '\\' && *ch != '/')
            .collect(),
    )
}

#[cfg(not(any(unix, windows)))]
fn filesystem_id(_path: &Path) -> Option<String> {
    None
}

/// Лежит ли источник на разделе приёмника. Неизвестный том считаем общим:
/// занижать требование к свободному месту опаснее, чем перестраховаться.
fn shares_volume(path: &Path, destination_volume: &Option<String>) -> bool {
    match (filesystem_id(path), destination_volume.as_ref()) {
        (Some(source), Some(destination)) => source == *destination,
        _ => true,
    }
}

pub fn evaluate_capacity(
    required_bytes: Option<u64>,
    estimated_entries: Option<u64>,
    capacity: Result<Capacity, String>,
    inodes_applicable: bool,
) -> TransferCapacity {
    let mut result = TransferCapacity {
        required_bytes,
        estimated_entries,
        ..TransferCapacity::default()
    };
    if required_bytes.is_none() {
        result
            .warnings
            .push("Не удалось оценить объём передачи; проверка свободного места пропущена.".into());
    }
    if inodes_applicable && estimated_entries.is_none() {
        result
            .warnings
            .push("Не удалось оценить число новых объектов; проверка inodes пропущена.".into());
    }
    match capacity {
        Ok(capacity) => {
            result.available_bytes = Some(capacity.available_bytes);
            result.free_inodes = capacity.free_inodes;
            if inodes_applicable && capacity.free_inodes.is_none() {
                result
                    .warnings
                    .push("Не удалось определить свободные inodes; проверка пропущена.".into());
            }
            let mut reasons = Vec::new();
            if let (Some(required), Some(available)) =
                (required_bytes, Some(capacity.available_bytes))
            {
                if required > available {
                    reasons.push(format!("нужно {required} байт, свободно {available}"));
                }
            }
            if let (Some(required), Some(free)) = (estimated_entries, capacity.free_inodes) {
                if required > free {
                    reasons.push(format!("нужно {required} inodes, свободно {free}"));
                }
            }
            if !reasons.is_empty() {
                result.blocked_reason =
                    Some(format!("Недостаточно ресурсов: {}", reasons.join("; ")));
            }
        }
        Err(error) => result.warnings.push(error),
    }
    result
}

pub fn estimate_path(path: &Path) -> Result<Option<SizeEstimate>, String> {
    let metadata =
        fs::symlink_metadata(path).map_err(|error| format!("{}: {error}", path.display()))?;
    if !metadata.is_dir() {
        return Ok(Some(SizeEstimate {
            bytes: metadata.len(),
            entries: 1,
        }));
    }

    let mut bytes = 0u64;
    let mut entries = 1u64;
    let mut pending = vec![PathBuf::from(path)];
    while let Some(directory) = pending.pop() {
        let read_dir = match fs::read_dir(&directory) {
            Ok(read_dir) => read_dir,
            Err(_) => return Ok(None),
        };
        for entry in read_dir {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => return Ok(None),
            };
            entries = entries.saturating_add(1);
            if entries > MAX_ESTIMATE_ENTRIES {
                return Ok(None);
            }
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(_) => return Ok(None),
            };
            if metadata.is_dir() {
                pending.push(entry.path());
            } else {
                bytes = bytes.saturating_add(metadata.len());
            }
        }
    }
    Ok(Some(SizeEstimate { bytes, entries }))
}

pub fn capacity_for_path(path: &str) -> Result<Capacity, String> {
    #[cfg(unix)]
    {
        unix_capacity(path)
    }
    #[cfg(windows)]
    {
        windows_capacity(path)
    }
}

#[cfg(unix)]
fn unix_capacity(path: &str) -> Result<Capacity, String> {
    let blocks = run_command("df", &["-Pk", path])?;
    let available_bytes = parse_df_blocks(&blocks)
        .ok_or_else(|| format!("{path}: не удалось разобрать свободное место из df"))?;
    let free_inodes = match run_command("df", &["-Pi", path]) {
        Ok(output) => parse_df_inodes(&output),
        Err(_) => None,
    };
    Ok(Capacity {
        available_bytes,
        free_inodes,
    })
}

#[cfg(windows)]
fn windows_capacity(path: &str) -> Result<Capacity, String> {
    let script = format!(
        "$ErrorActionPreference='Stop'; $item=Get-Item -LiteralPath {}; if (!$item.PSIsContainer) {{ $item=$item.Directory }}; [long]$item.PSDrive.Free",
        crate::platform::ps_quote(path)
    );
    let program = crate::platform::win::shell_program();
    let output = run_command(
        &program,
        &["-NoProfile", "-NonInteractive", "-Command", &script],
    )?;
    let available_bytes = output
        .trim()
        .parse::<u64>()
        .map_err(|_| format!("{path}: не удалось разобрать свободное место PowerShell"))?;
    Ok(Capacity {
        available_bytes,
        free_inodes: None,
    })
}

fn run_command(program: &str, args: &[&str]) -> Result<String, String> {
    let output = quiet_command(program)
        .args(args)
        .output()
        .map_err(|error| format!("{program}: не удалось запустить: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "{program}: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    String::from_utf8(output.stdout)
        .map_err(|_| format!("{program}: вывод содержит не-UTF8 данные"))
}

pub fn parse_df_blocks(output: &str) -> Option<u64> {
    output.lines().find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 4 {
            return None;
        }
        fields[1].parse::<u64>().ok()?;
        fields[2].parse::<u64>().ok()?;
        fields[3]
            .parse::<u64>()
            .ok()
            .and_then(|blocks| blocks.checked_mul(1024))
    })
}

pub fn parse_df_inodes(output: &str) -> Option<u64> {
    output.lines().find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() >= 8 {
            if let Some(free) = fields[6].parse::<u64>().ok() {
                if fields[5].parse::<u64>().is_ok() {
                    return Some(free);
                }
            }
        }
        if fields.len() >= 5 {
            return fields[3].parse::<u64>().ok();
        }
        None
    })
}

pub fn explain_os_error(message: &str) -> String {
    let lower = message.to_lowercase();
    if lower.contains("no space left on device")
        || lower.contains("enospc")
        || lower.contains("disk full")
        || lower.contains("error_disk_full")
        || lower.contains("not enough space")
        || lower.contains("insufficient disk space")
    {
        return "Закончилось свободное место или inodes; операция остановлена с частичным результатом.".into();
    }
    if lower.contains("too many open files") || lower.contains("emfile") {
        return "Исчерпан лимит открытых файловых дескрипторов; операция остановлена.".into();
    }
    message.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bsd_and_linux_df_output() {
        let bsd = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3 1000 100 900 10% /\n";
        assert_eq!(parse_df_blocks(bsd), Some(900 * 1024));
        let linux =
            "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/sda1 1000 100 900 10% /\n";
        assert_eq!(parse_df_blocks(linux), Some(900 * 1024));
        let bsd_inodes = "Filesystem 512-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3 1000 100 900 10% 5 95 5% /\n";
        assert_eq!(parse_df_inodes(bsd_inodes), Some(95));
        let linux_inodes =
            "Filesystem Inodes IUsed IFree IUse% Mounted on\n/dev/sda1 100 5 95 5% /\n";
        assert_eq!(parse_df_inodes(linux_inodes), Some(95));
    }

    #[test]
    fn blocks_known_deficit_but_not_unknown_size() {
        let blocked = evaluate_capacity(
            Some(2_000),
            Some(20),
            Ok(Capacity {
                available_bytes: 1_000,
                free_inodes: Some(10),
            }),
            true,
        );
        assert!(blocked
            .blocked_reason
            .as_deref()
            .unwrap_or("")
            .contains("Недостаточно"));
        let unknown = evaluate_capacity(
            None,
            None,
            Ok(Capacity {
                available_bytes: 1,
                free_inodes: None,
            }),
            true,
        );
        assert!(unknown.blocked_reason.is_none());
        assert_eq!(unknown.warnings.len(), 3);
    }

    #[test]
    fn estimates_files_and_directories_without_following_symlinks() {
        let root = crate::test_sandbox("capacity-estimate");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("a.bin"), vec![0u8; 123]).unwrap();
        fs::write(root.join("sub/b.bin"), vec![0u8; 45]).unwrap();
        let estimate = estimate_path(&root).unwrap().unwrap();
        assert_eq!(estimate.bytes, 168);
        assert_eq!(estimate.entries, 4);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn local_capacity_estimates_copy_and_staged_move() {
        let root = crate::test_sandbox("capacity-local");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let source = root.join("source.bin");
        fs::write(&source, vec![0u8; 100]).unwrap();
        let destination = root.to_string_lossy().into_owned();
        let copy = local_capacity(
            &[source.to_string_lossy().into_owned()],
            &destination,
            false,
        )
        .unwrap();
        assert_eq!(copy.required_bytes, Some(100));
        assert_eq!(copy.estimated_entries, Some(1));
        assert!(copy.available_bytes.is_some());
        assert!(copy.blocked_reason.is_none());
        assert!(copy
            .warnings
            .iter()
            .all(|warning| !warning.contains("временная копия")));

        // Тот же раздел: до удаления источника заняты и оригинал, и staging.
        let staged_move =
            local_capacity(&[source.to_string_lossy().into_owned()], &destination, true).unwrap();
        assert_eq!(staged_move.required_bytes, Some(200));
        assert_eq!(staged_move.estimated_entries, Some(2));
        assert!(staged_move
            .warnings
            .iter()
            .any(|warning| warning.contains("временная копия")));

        // Неизвестный том приёмника тоже считается общим: проверка не должна
        // занижать требование к месту из-за неудачного определения раздела.
        let unknown_destination = root.join("does-not-exist").to_string_lossy().into_owned();
        let conservative = local_capacity(
            &[source.to_string_lossy().into_owned()],
            &unknown_destination,
            true,
        )
        .unwrap();
        assert_eq!(conservative.required_bytes, Some(200));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn explains_disk_full_and_descriptor_exhaustion() {
        assert!(explain_os_error("cp: write: No space left on device").contains("частичным"));
        assert!(explain_os_error("too many open files").contains("дескрипторов"));
        assert_eq!(explain_os_error("other error"), "other error");
    }
}
