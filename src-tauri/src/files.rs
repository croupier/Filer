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
/// перезапишет отличающийся файл молча, а `cp -a` и `mv -f` — любой.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub name: String,
    pub source: String,
    pub target: String,
    pub target_is_dir: bool,
}

#[tauri::command]
pub async fn stat_conflicts(sources: Vec<String>, destination: String) -> Vec<Conflict> {
    spawn_blocking(move || find_conflicts(&sources, &destination))
        .await
        .unwrap_or_default()
}

fn find_conflicts(sources: &[String], destination: &str) -> Vec<Conflict> {
    sources
        .iter()
        .filter_map(|source| {
            let name = std::path::Path::new(source)
                .file_name()?
                .to_string_lossy()
                .into_owned();
            let target = PathBuf::from(destination).join(&name);
            // symlink_metadata: битая ссылка тоже занимает имя.
            let metadata = fs::symlink_metadata(&target).ok()?;
            Some(Conflict {
                name,
                source: source.clone(),
                target: target.to_string_lossy().into_owned(),
                target_is_dir: metadata.is_dir(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::find_conflicts;
    use std::fs;

    #[test]
    fn reports_only_occupied_names() {
        let root = std::env::temp_dir().join(format!("filer-conflict-{}", std::process::id()));
        let source = root.join("src");
        let destination = root.join("dst");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("a.txt"), b"x").unwrap();
        fs::write(source.join("b.txt"), b"x").unwrap();
        fs::write(destination.join("a.txt"), b"y").unwrap();
        fs::create_dir_all(destination.join("c")).unwrap();

        let sources = ["a.txt", "b.txt", "c"]
            .iter()
            .map(|name| source.join(name).to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        let conflicts = find_conflicts(&sources, &destination.to_string_lossy());

        let names: Vec<&str> = conflicts
            .iter()
            .map(|conflict| conflict.name.as_str())
            .collect();
        assert_eq!(names, vec!["a.txt", "c"]);
        assert!(!conflicts[0].target_is_dir);
        assert!(conflicts[1].target_is_dir);
        fs::remove_dir_all(&root).unwrap();
    }
}
