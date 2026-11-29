mod files;
mod jobs;
mod platform;
mod sync;

pub fn run() {
    tauri::Builder::default()
        .manage(jobs::Jobs::default())
        .invoke_handler(tauri::generate_handler![
            files::home_directory,
            files::list_directory,
            files::parent_directory,
            files::stat_conflicts,
            sync::sync_plan,
            jobs::run_task,
            jobs::cancel_job,
        ])
        .run(tauri::generate_context!())
        .expect("Не удалось запустить Filer");
}
