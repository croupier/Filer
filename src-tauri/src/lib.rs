mod capacity;
mod checksums;
mod cmdline;
mod compare;
mod content;
mod files;
mod jobs;
mod limits;
mod matcher;
mod platform;
mod preview;
mod progress;
mod publish;
mod remote;
mod search;
mod shell_menu;
mod sync;
mod tree;

#[cfg(test)]
mod ipc_contract;

/// Тесты пишут только в песочницу проекта, а не в системный временный каталог.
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

/// Точка входа внутреннего шага публикации: код задачи и текст предупреждений
/// уходят в stderr дочернего процесса, а код возврата остаётся нулевым, пока
/// цель заняла нужное состояние. Слово «ошибка» в таких строках не пишем:
/// разбор вывода задач считает его провалом, и успешная операция выглядела бы
/// незавершённой.
pub fn run_internal_publish() -> Option<Result<(), String>> {
    publish::parse_args().map(|request| {
        let request = request?;
        // Предупреждения идут в тот же поток, что и ошибки утилит ОС: их видно
        // в журнале задачи, но они не переводят успех в отказ.
        publish::run(&request).map(|warnings| {
            for warning in warnings {
                eprintln!("ПРЕДУПРЕЖДЕНИЕ: {warning}");
            }
        })
    })
}

pub fn run() {
    tauri::Builder::default()
        .manage(jobs::Jobs::default())
        .setup(|app| {
            let config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .ok_or("В конфигурации нет основного окна")?;
            #[cfg(windows)]
            let mut builder = tauri::WebviewWindowBuilder::from_config(app, &config)?;
            #[cfg(not(windows))]
            let builder = tauri::WebviewWindowBuilder::from_config(app, &config)?;
            #[cfg(windows)]
            {
                // Оба Windows drop-target перехватывают HTML5 DnD; отключаем их ради внутреннего переноса.
                builder = builder.drag_and_drop(false).disable_drag_drop_handler();
            }
            // Тёмный фон нативного окна и вебвью: без него Windows рисует белое
            // окно, пока не загружен CSS, и старт выглядит как вспышка.
            let builder = builder.background_color(tauri::window::Color(12, 15, 21, 255));
            builder.build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            files::home_directory,
            files::known_directory,
            files::export_bookmarks,
            files::import_bookmarks,
            files::export_file_list,
            files::import_file_list,
            files::import_tab_set,
            files::list_directory,
            files::refresh_object,
            files::find_leftover_artifacts,
            capacity::local_transfer_capacity,
            capacity::directory_footprint,
            capacity::cancel_directory_footprint,
            capacity::selection_footprint,
            capacity::cancel_selection_footprint,
            checksums::verify_checksums,
            checksums::cancel_verify_checksums,
            checksums::build_checksum_lists,
            checksums::cancel_build_checksum_lists,
            checksums::save_checksum_list,
            files::resolve_local_selection,
            files::parent_directory,
            files::prepare_transfer,
            files::compare_contents,
            compare::compare_directories,
            files::prepare_rename,
            files::prepare_create,
            remote::remote_home,
            remote::list_remote_directory,
            remote::cancel_remote_listing,
            remote::resolve_remote_selection,
            remote::remote_transfer_capacity,
            remote::remote_parent_directory,
            remote::prepare_remote_transfer,
            remote::prepare_remote_rename,
            remote::prepare_remote_create,
            sync::sync_plan,
            search::search_local_directory,
            search::cancel_local_search,
            content::search_in_content,
            content::cancel_content_search,
            tree::tree_children,
            preview::preview_object,
            cmdline::run_command_line,
            cmdline::cancel_command_line,
            shell_menu::shell_context_menu,
            shell_menu::shell_open_with,
            jobs::run_task,
            jobs::list_jobs,
            jobs::pause_job,
            jobs::resume_job,
            jobs::cancel_job,
            jobs::finish_current_file,
            jobs::set_transfer_limits,
            platform::open_system_terminal,
            platform::open_ssh_client,
            platform::open_editor,
            platform::open_link,
        ])
        .run(tauri::generate_context!())
        .expect("Не удалось запустить Filer");
}
