mod files;
mod jobs;
mod platform;
mod remote;
mod sync;

/// Каталог для тестовых данных. Системный Temp лежит на C:, а тесты не должны
/// писать на системный диск: песочница проекта на D: и в git не попадает.
#[cfg(test)]
pub(crate) fn test_sandbox(tag: &str) -> std::path::PathBuf {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join(".sandbox")
        .join("filer-x-check")
        .join("tests");
    let dir = root.join(format!("{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

pub fn run() {
    tauri::Builder::default()
        .manage(jobs::Jobs::default())
        .invoke_handler(tauri::generate_handler![
            files::home_directory,
            files::known_directory,
            files::export_bookmarks,
            files::import_bookmarks,
            files::list_directory,
            files::parent_directory,
            files::prepare_transfer,
            files::prepare_rename,
            files::prepare_create,
            remote::remote_home,
            remote::list_remote_directory,
            remote::remote_parent_directory,
            remote::prepare_remote_transfer,
            remote::prepare_remote_rename,
            remote::prepare_remote_create,
            sync::sync_plan,
            jobs::run_task,
            jobs::cancel_job,
        ])
        .run(tauri::generate_context!())
        .expect("Не удалось запустить Filer");
}
