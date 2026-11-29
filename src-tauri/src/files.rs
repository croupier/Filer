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
