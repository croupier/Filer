mod files;

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            files::home_directory,
            files::list_directory,
            files::parent_directory,
        ])
        .run(tauri::generate_context!())
        .expect("Не удалось запустить Filer");
}
