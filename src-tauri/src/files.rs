use serde::Serialize;
use std::{fs, path::PathBuf, time::UNIX_EPOCH};
use tauri::async_runtime::spawn_blocking;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: Option<u64>,
    pub modified: Option<u64>,
    pub read_only: bool,
    pub extension: Option<String>,
    pub unavailable: bool,
}

#[tauri::command(async)]
pub fn home_directory() -> Result<String, String> {
    dirs::home_dir()
        .map(|path| path.to_string_lossy().into_owned())
        .ok_or_else(|| "Не удалось определить домашнюю папку".to_string())
}

/// Чтение каталога дорогое (на System32 это тысячи записей), поэтому команда
/// асинхронная и уходит в spawn_blocking: синхронные команды Tauri выполняются
/// на main thread и подмораживают окно.
#[tauri::command]
pub async fn list_directory(path: String) -> Result<Vec<LocalEntry>, String> {
    spawn_blocking(move || read_directory(&path))
        .await
        .map_err(|error| format!("Чтение каталога прервано: {error}"))?
}

fn read_directory(path: &str) -> Result<Vec<LocalEntry>, String> {
    let directory = PathBuf::from(path);
    let entries =
        fs::read_dir(&directory).map_err(|error| format!("{}: {error}", directory.display()))?;
    let mut result = Vec::new();

    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let entry_path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let extension = entry_path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_lowercase());

        let mut item = LocalEntry {
            name,
            path: entry_path.to_string_lossy().into_owned(),
            is_dir: false,
            size: None,
            modified: None,
            read_only: false,
            extension,
            unavailable: false,
        };

        // Битая символическая ссылка или отказ в доступе: metadata() падает, но
        // file_type() берётся из того же обхода каталога. Запись остаётся в
        // списке, иначе в файловом менеджере она выглядит как несуществующая.
        match entry.metadata() {
            Ok(metadata) => {
                item.is_dir = metadata.is_dir();
                item.size = (!item.is_dir).then_some(metadata.len());
                item.modified = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map(|duration| duration.as_millis() as u64);
                item.read_only = metadata.permissions().readonly();
            }
            Err(_) => {
                item.is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
                item.unavailable = true;
            }
        }

        result.push(item);
    }

    result.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(result)
}

#[tauri::command(async)]
pub fn parent_directory(path: String) -> Result<Option<String>, String> {
    let path = PathBuf::from(path);
    Ok(path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(|parent| parent.to_string_lossy().into_owned()))
}

/// Имя уже занято в приёмнике. Проверяем до запуска внешней команды: robocopy
/// перезапишет отличающийся файл, а `cp -a` и `mv -f` — любой.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub name: String,
    pub source: String,
    pub target: String,
    pub source_is_dir: bool,
    pub target_is_dir: bool,
}

/// Операция, которую нельзя выполнить безопасно даже с подтверждением.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferBlock {
    pub source: String,
    pub reason: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferPreflight {
    pub conflicts: Vec<Conflict>,
    pub blocked: Vec<TransferBlock>,
}

#[tauri::command]
pub async fn prepare_transfer(
    sources: Vec<String>,
    destination: String,
    move_files: bool,
) -> Result<TransferPreflight, String> {
    spawn_blocking(move || find_transfer(&sources, &destination, move_files))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

fn find_transfer(
    sources: &[String],
    destination: &str,
    move_files: bool,
) -> Result<TransferPreflight, String> {
    let destination_path = PathBuf::from(destination);
    let destination_metadata = fs::metadata(&destination_path)
        .map_err(|error| format!("{}: {error}", destination_path.display()))?;
    if !destination_metadata.is_dir() {
        return Err(format!(
            "{}: приёмник не является каталогом",
            destination_path.display()
        ));
    }
    let destination_real = fs::canonicalize(&destination_path)
        .map_err(|error| format!("{}: {error}", destination_path.display()))?;

    let mut conflicts = Vec::new();
    let mut blocked = Vec::new();
    for source in sources {
        let source_path = PathBuf::from(source);
        let source_metadata = fs::metadata(&source_path)
            .map_err(|error| format!("{}: {error}", source_path.display()))?;
        let source_real = fs::canonicalize(&source_path)
            .map_err(|error| format!("{}: {error}", source_path.display()))?;
        let name = source_path
            .file_name()
            .ok_or_else(|| format!("{}: у источника нет имени", source_path.display()))?
            .to_string_lossy()
            .into_owned();

        if source_metadata.is_dir() && destination_real.starts_with(&source_real) {
            blocked.push(TransferBlock {
                source: source.clone(),
                reason: "каталог нельзя обработать внутрь самого себя".into(),
            });
            continue;
        }

        let target = destination_path.join(&name);
        match fs::symlink_metadata(&target) {
            Ok(metadata) => {
                let target_real = fs::canonicalize(&target)
                    .map_err(|error| format!("{}: {error}", target.display()))?;
                if target_real == source_real {
                    blocked.push(TransferBlock {
                        source: source.clone(),
                        reason: "источник и приёмник — один и тот же объект".into(),
                    });
                    continue;
                }
                let source_is_dir = source_metadata.is_dir();
                let target_is_dir = metadata.is_dir();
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
                        target: target.to_string_lossy().into_owned(),
                        source_is_dir,
                        target_is_dir,
                    });
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!(
                    "{}: не удалось проверить имя: {error}",
                    target.display()
                ));
            }
        }
    }

    Ok(TransferPreflight { conflicts, blocked })
}

#[cfg(test)]
mod tests {
    use super::{find_transfer, TransferPreflight};
    use std::fs;

    fn paths(root: &std::path::Path, names: &[&str]) -> Vec<String> {
        names
            .iter()
            .map(|name| root.join(name).to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn reports_only_compatible_occupied_names() {
        let root = crate::test_sandbox("conflict");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(source.join("c")).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("a.txt"), b"x").unwrap();
        fs::write(source.join("b.txt"), b"x").unwrap();
        fs::write(destination.join("a.txt"), b"y").unwrap();
        fs::create_dir_all(destination.join("c")).unwrap();

        let sources = paths(&source, &["a.txt", "b.txt", "c"]);
        let preflight = find_transfer(&sources, &destination.to_string_lossy(), false).unwrap();

        let names: Vec<&str> = preflight
            .conflicts
            .iter()
            .map(|conflict| conflict.name.as_str())
            .collect();
        assert_eq!(names, vec!["a.txt", "c"]);
        assert!(!preflight.conflicts[0].source_is_dir);
        assert!(!preflight.conflicts[0].target_is_dir);
        assert!(preflight.conflicts[1].source_is_dir);
        assert!(preflight.conflicts[1].target_is_dir);
        assert!(preflight.blocked.is_empty());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn destination_inside_source_is_blocked() {
        let root = crate::test_sandbox("inside-source");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = source.join("nested");
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("a.txt"), b"x").unwrap();

        let preflight = find_transfer(
            &[source.to_string_lossy().into_owned()],
            &destination.to_string_lossy(),
            false,
        )
        .unwrap();

        assert!(preflight.conflicts.is_empty());
        assert_eq!(preflight.blocked.len(), 1);
        assert!(preflight.blocked[0].reason.contains("внутрь самого себя"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn destination_must_be_an_existing_directory() {
        let root = crate::test_sandbox("bad-destination");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("a.txt"), b"x").unwrap();
        let destination = root.join("not-a-directory.txt");
        fs::write(&destination, b"x").unwrap();

        let error = find_transfer(
            &[source.join("a.txt").to_string_lossy().into_owned()],
            &destination.to_string_lossy(),
            false,
        )
        .unwrap_err();

        assert!(error.contains("приёмник не является каталогом"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn different_types_and_move_directory_merges_are_blocked() {
        let root = crate::test_sandbox("blocked-conflicts");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(source.join("folder")).unwrap();
        fs::create_dir_all(source.join("tree")).unwrap();
        fs::create_dir_all(destination.join("folder")).unwrap();
        fs::create_dir_all(destination.join("tree")).unwrap();
        fs::write(source.join("file.txt"), b"x").unwrap();
        fs::create_dir_all(destination.join("file.txt")).unwrap();

        let preflight = find_transfer(
            &paths(&source, &["file.txt", "folder", "tree"]),
            &destination.to_string_lossy(),
            true,
        )
        .unwrap();

        assert!(preflight.conflicts.is_empty());
        assert_eq!(preflight.blocked.len(), 3);
        assert!(preflight.blocked[0].reason.contains("другого типа"));
        assert!(preflight.blocked[2].reason.contains("объединение"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn source_equal_to_target_is_blocked() {
        let root = crate::test_sandbox("same-target");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        fs::create_dir_all(&source).unwrap();
        let file = source.join("a.txt");
        fs::write(&file, b"x").unwrap();

        let preflight = find_transfer(
            &[file.to_string_lossy().into_owned()],
            &source.to_string_lossy(),
            true,
        )
        .unwrap();

        assert!(preflight.conflicts.is_empty());
        assert_eq!(preflight.blocked.len(), 1);
        assert!(preflight.blocked[0].reason.contains("один и тот же объект"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn missing_source_is_an_error_not_an_empty_conflict_list() {
        let root = crate::test_sandbox("missing-source");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();

        let error = find_transfer(
            &[source.join("missing.txt").to_string_lossy().into_owned()],
            &destination.to_string_lossy(),
            false,
        )
        .unwrap_err();

        assert!(error.contains("missing.txt"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn clean_transfer_has_no_conflicts_or_blocks() -> Result<(), Box<dyn std::error::Error>> {
        let root = crate::test_sandbox("clean-transfer");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("a.txt"), b"x").unwrap();

        let preflight = find_transfer(
            &paths(&source, &["a.txt"]),
            &destination.to_string_lossy(),
            false,
        )?;
        assert_eq!(
            preflight,
            TransferPreflight {
                conflicts: vec![],
                blocked: vec![]
            }
        );
        fs::remove_dir_all(&root)?;
        Ok(())
    }
}
