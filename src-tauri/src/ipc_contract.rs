//! Реальные IPC-контракты команд. Запрос уходит через макет вебвью тем же путём,
//! что и вызов из фронтенда, поэтому имена аргументов и форма ответа проверяются
//! без GUI и без моков на стороне TypeScript.

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};
    use std::fs;
    use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
    use tauri::webview::InvokeRequest;
    use tauri::{App, WebviewWindowBuilder};

    fn ipc_app() -> App<tauri::test::MockRuntime> {
        mock_builder()
            .manage(crate::jobs::Jobs::default())
            .invoke_handler(tauri::generate_handler![
                crate::files::home_directory,
                crate::files::known_directory,
                crate::files::parent_directory,
                crate::files::list_directory,
                crate::files::refresh_object,
                crate::files::prepare_transfer,
                crate::files::compare_contents,
                crate::compare::compare_directories,
                crate::files::prepare_rename,
                crate::files::prepare_create,
                crate::files::find_leftover_artifacts,
                crate::capacity::local_transfer_capacity,
                crate::capacity::directory_footprint,
                crate::capacity::cancel_directory_footprint,
                crate::capacity::cancel_selection_footprint,
                crate::checksums::cancel_verify_checksums,
                crate::checksums::cancel_build_checksum_lists,
                crate::checksums::save_checksum_list,
                crate::remote::remote_parent_directory,
                crate::sync::sync_plan,
                crate::tree::tree_children,
                crate::platform::open_editor,
                crate::platform::open_ssh_client,
                crate::platform::open_link,
                crate::preview::preview_object,
                crate::cmdline::run_command_line,
                crate::cmdline::cancel_command_line,
            ])
            .build(mock_context(noop_assets()))
            .expect("мок-приложение не собралось")
    }

    fn invoke(command: &str, args: Value) -> Result<Value, Value> {
        let app = ipc_app();
        let window = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("мок-окно не создано");
        let request = InvokeRequest {
            cmd: command.to_owned(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: if cfg!(windows) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .expect("некорректный URL мока"),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_owned(),
        };
        get_ipc_response(&window, request)
            .map(|body| body.deserialize::<Value>().expect("ответ не JSON"))
    }

    /// Просмотр отвечает сырым телом, а не JSON: `get_ipc_response` отдаёт
    /// `InvokeResponseBody::Raw`, и разбор в `Value` здесь был бы подделкой контракта.
    fn invoke_raw_body(command: &str, args: Value) -> InvokeResponseBody {
        let app = ipc_app();
        let window = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("мок-окно не создано");
        let request = InvokeRequest {
            cmd: command.to_owned(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: if cfg!(windows) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .expect("некорректный URL мока"),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_owned(),
        };
        get_ipc_response(&window, request)
            .expect("команда должна ответить")
    }

    #[test]
    fn home_directory_answers_with_a_non_empty_path() {
        let value = invoke("home_directory", json!({})).expect("home_directory должен ответить");
        assert!(
            value.is_string(),
            "домашний каталог должен быть строкой: {value}"
        );
        assert!(
            !value.as_str().unwrap().is_empty(),
            "домашний каталог пустой"
        );
    }

    #[test]
    fn list_directory_answers_with_the_frontend_page_shape() {
        let root = crate::test_sandbox("ipc-list");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.txt"), b"x").unwrap();
        fs::create_dir(root.join("sub")).unwrap();

        let page = invoke(
            "list_directory",
            json!({
                "path": root.to_string_lossy(),
                "offset": 0,
                "limit": 10,
                "sort": "name",
                "direction": "asc",
                "query": "",
                "showHidden": true,
            }),
        )
        .expect("list_directory должен ответить");

        assert_eq!(page["total"], 2);
        assert_eq!(page["offset"], 0);
        assert_eq!(page["limit"], 10);
        let first = &page["entries"][0];
        for key in [
            "name",
            "path",
            "isDir",
            "size",
            "modified",
            "readOnly",
            "hidden",
            "extension",
            "unavailable",
        ] {
            assert!(
                first.get(key).is_some(),
                "в FileEntry нет поля {key}: {first}"
            );
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn list_directory_reports_an_error_instead_of_an_empty_page() {
        let missing = crate::test_sandbox("ipc-missing").join("nope");
        let error = invoke(
            "list_directory",
            json!({
                "path": missing.to_string_lossy(),
                "offset": 0,
                "limit": 10,
                "sort": "name",
                "direction": "asc",
                "query": "",
                "showHidden": true,
            }),
        )
        .expect_err("несуществующий каталог не должен выглядеть пустым");
        let text = error
            .as_str()
            .unwrap_or_else(|| panic!("ошибка не строкой: {error}"));
        assert!(!text.trim().is_empty(), "пустое сообщение ошибки листинга");
    }

    /// Сверка строки после правки получает тот же `FileEntry`, что и список:
    /// панель сравнивает показанные размер и время с этим ответем, и регистр
    /// поля решает, увидит ли она изменение или `undefined`.
    #[test]
    fn refresh_object_answers_with_the_frontend_entry_shape() {
        let root = crate::test_sandbox("ipc-refresh-object");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("заметка.txt"), b"abcd").unwrap();

        let file = invoke(
            "refresh_object",
            json!({ "path": root.join("заметка.txt").to_string_lossy() }),
        )
        .expect("refresh_object должен ответить");
        assert_eq!(file["name"], json!("заметка.txt"));
        assert_eq!(file["isDir"], json!(false));
        assert_eq!(file["size"], json!(4), "размер не дошёл: {file}");
        assert!(file["modified"].is_number(), "время не дошло: {file}");
        assert_eq!(file["unavailable"], json!(false));
        for key in ["path", "readOnly", "hidden", "extension"] {
            assert!(file.get(key).is_some(), "в FileEntry нет поля {key}: {file}");
        }

        // Исчезновение объекта — результат сверки, а не ошибка: панель обязана
        // снять строку, а не показать отказ.
        let gone = invoke(
            "refresh_object",
            json!({ "path": root.join("пропало.txt").to_string_lossy() }),
        )
        .expect("исчезнувший объект должен ответить снимком");
        assert_eq!(gone["unavailable"], json!(true), "пропавший файл: {gone}");

        let remote = invoke("refresh_object", json!({ "path": "macmini:/tmp/файл.txt" }));
        assert!(remote.is_err(), "удалённый путь принят: {remote:?}");
        let empty = invoke("refresh_object", json!({ "path": "  " }));
        assert!(empty.is_err(), "пустой путь принят: {empty:?}");
        fs::remove_dir_all(&root).unwrap();
    }

    /// Своя программа правки (TC 3.5, шаг 1) приходит плоским ключом `program`.
    /// Имя аргумента проверяется настоящим IPC: разошедшись, оно дало бы отказ
    /// разбора аргументов вместо доменной ошибки команды, и увидел бы это только
    /// живой GUI. Оба ответа — отказы охраны путей, редактор не запускается.
    #[test]
    fn open_editor_reads_the_program_argument_by_name() {
        let blank = invoke("open_editor", json!({ "path": "  ", "program": "micro" }))
            .expect_err("пустой путь — отказ, а не запуск редактора");
        let text = blank
            .as_str()
            .unwrap_or_else(|| panic!("ошибка не строкой: {blank}"));
        assert!(text.contains("пуст"), "{text}");

        let remote = invoke(
            "open_editor",
            json!({ "path": "macmini:/tmp/файл.txt", "program": null }),
        )
        .expect_err("удалённый путь редактору недоступен");
        let text = remote
            .as_str()
            .unwrap_or_else(|| panic!("ошибка не строкой: {remote}"));
        assert!(text.contains("macmini"), "{text}");
    }

    /// Внешний SSH-клиент (WINSCP 1.7): имена аргументов проверяются настоящим IPC — `arg` вместо
    /// `args` или `target` вместо `path` фронтенд получил бы как отсутствующее поле, то есть отказ
    /// разбора вместо доменной ошибки. Оба ответа — отказы охраны: клиент не запускается, и тест не
    /// поднимает окно на машине сборки.
    #[test]
    fn open_ssh_client_reads_its_arguments_by_name() {
        let local = invoke(
            "open_ssh_client",
            json!({ "path": "/tmp/x", "program": "putty.exe", "args": [] }),
        )
        .expect_err("локальный путь принят клиентом");
        let text = local
            .as_str()
            .unwrap_or_else(|| panic!("ошибка не строкой: {local}"));
        assert!(text.contains("не читается как удалённый"), "{text}");

        let orphan = invoke(
            "open_ssh_client",
            json!({ "path": "macmini:/tmp", "program": " ", "args": ["-load"] }),
        )
        .expect_err("аргументы без программы приняты");
        let text = orphan
            .as_str()
            .unwrap_or_else(|| panic!("ошибка не строкой: {orphan}"));
        assert!(text.contains("без программы"), "{text}");
    }

    /// Внешняя ссылка (#253 (д) шаг 2): имя аргумента проверяется настоящим IPC, потому что
    /// `uri` вместо `url` фронтенд получил бы как отсутствующее поле — разбором, а не доменной
    /// ошибкой, и увидел бы это только живым GUI. Оба ответа — отказ охраны схем: программа не
    /// запускается, и тест не открывает браузер на машине сборки.
    #[test]
    fn open_link_reads_the_url_argument_by_name() {
        let refused = invoke("open_link", json!({ "url": "ftp://e.ru/x" }))
            .expect_err("чужая схема — отказ, а не запуск");
        let text = refused
            .as_str()
            .unwrap_or_else(|| panic!("ошибка не строкой: {refused}"));
        assert!(text.contains("окном не запускается"), "{text}");

        let named = invoke("open_link", json!({ "uri": "ftp://e.ru/x" }))
            .expect_err("аргумент с чужим именем не принят");
        let text = named
            .as_str()
            .unwrap_or_else(|| panic!("ошибка не строкой: {named}"));
        assert!(
            !text.contains("окном не запускается"),
            "разбор аргументов не отличился от доменного отказа: {text}"
        );
    }

    /// Байты для просмотрщика приходят настоящим сырым ответом: через JSON-контракт
    /// `Vec<u8>` стал бы массивом чисел, и фронтенд получил бы другой тип тела.
    #[test]
    fn preview_object_answers_with_raw_bytes() {
        let root = crate::test_sandbox("ipc-preview");
        fs::create_dir_all(&root).expect("песочница просмотра не создана");
        let target = root.join("кодировка.txt");
        fs::write(&target, [0xEF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2]).expect("файл просмотра не создан");

        let body = invoke_raw_body(
            "preview_object",
            json!({ "path": target.to_string_lossy(), "maxBytes": null }),
        );
        match body {
            InvokeResponseBody::Raw(bytes) => {
                assert_eq!(bytes, vec![0xEF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2]);
            }
            _ => panic!("просмотр ответил не сырыми байтами"),
        };
        let _ = fs::remove_dir_all(&root);
    }

    /// Имя аргумента проверяется ответом, а не разбором: `max_bytes` в теле доехал бы
    /// как `None`, лимит схлопнулся бы в общий потолок, и окно молча читало бы две МиБ
    /// вместо запрошенного префикса.
    #[test]
    fn preview_object_takes_the_prefix_limit_by_camel_case_name() {
        let root = crate::test_sandbox("ipc-preview-limit");
        fs::create_dir_all(&root).expect("песочница лимита не создана");
        let target = root.join("четыре.bin");
        fs::write(&target, [1, 2, 3, 4]).expect("файл лимита не создан");
        let path = target.to_string_lossy().to_string();

        let limited = invoke_raw_body("preview_object", json!({ "path": path, "maxBytes": 2 }));
        let ignored = invoke_raw_body("preview_object", json!({ "path": path, "max_bytes": 2 }));
        match (limited, ignored) {
            (InvokeResponseBody::Raw(short), InvokeResponseBody::Raw(long)) => {
                assert_eq!(short, vec![1, 2], "camelCase-лимит не дошёл до команды");
                assert_eq!(long, vec![1, 2, 3, 4], "snake_case сработал — имя аргумента разошлось");
            }
            _ => panic!("просмотр ответил не сырыми байтами"),
        };
        let _ = fs::remove_dir_all(&root);
    }

    /// Смещение догрузки проверяется ответом, а не разбором: если имя аргумента в команде
    /// разойдётся с именем в теле запроса, `offset` доедет как `None`, окно молча
    /// перечитает начало файла, и в накопленном теле начнётся повтор.
    #[test]
    fn preview_object_reads_the_window_from_the_requested_offset() {
        let root = crate::test_sandbox("ipc-preview-offset");
        fs::create_dir_all(&root).expect("песочница смещения не создана");
        let target = root.join("четыре.bin");
        fs::write(&target, [1, 2, 3, 4]).expect("файл смещения не создан");
        let path = target.to_string_lossy().to_string();

        let moved = invoke_raw_body("preview_object", json!({ "path": path, "maxBytes": 2, "offset": 2 }));
        let plain = invoke_raw_body("preview_object", json!({ "path": path, "maxBytes": 2 }));
        match (moved, plain) {
            (InvokeResponseBody::Raw(window), InvokeResponseBody::Raw(prefix)) => {
                assert_eq!(window, vec![3, 4], "смещение не дошло до команды");
                assert_eq!(prefix, vec![1, 2], "чтение без смещения сдвинулось");
            }
            _ => panic!("просмотр ответил не сырыми байтами"),
        };

        let beyond = invoke_raw_body("preview_object", json!({ "path": path, "offset": 4096 }));
        match beyond {
            InvokeResponseBody::Raw(empty) => {
                assert!(empty.is_empty(), "смещение за концом вернуло байты: {empty:?}");
            }
            _ => panic!("просмотр ответил не сырыми байтами"),
        };
        let _ = fs::remove_dir_all(&root);
    }

    /// Связка имён «`program` во фронтенде → параметр команды» проверяется
    /// запуском: своей программе даётся файл без бита исполнения, поэтому базовая
    /// ветка обязана отказаться. Если имя параметра в команде разойдётся с именем
    /// в теле запроса, `program` доедет как `None`, файл уйдёт штатной программе
    /// площадки и вызов вернётся успешно — отказа проверка не увидит.
    /// Имена аргументов команды проверяются её собственными отказами:
    /// расхождение имён дало бы системный «missing required key» вместо нашего
    /// текста, и проверка отличила бы один отказ от другого.
    #[test]
    fn run_command_line_reads_the_dir_and_line_arguments_by_name() {
        let root = crate::test_sandbox("ipc-cmdline");
        fs::create_dir_all(&root).expect("песочница команды не создана");
        let path = root.to_string_lossy().to_string();

        let blank = invoke(
            "run_command_line",
            json!({ "dir": path, "line": "   ", "requestId": "ipc-157-blank" }),
        )
            .expect_err("пустая строка — отказ");
        let blank = blank.as_str().unwrap_or_else(|| panic!("ошибка не строкой: {blank}"));
        assert!(blank.contains("пуста"), "{blank}");

        let missing = invoke(
            "run_command_line",
            json!({
                "dir": "/нет-такого-каталога-151-ipc",
                "line": "echo x",
                "requestId": "ipc-157-missing",
            }),
        )
        .expect_err("каталога нет — отказ");
        let missing = missing.as_str().unwrap_or_else(|| panic!("ошибка не строкой: {missing}"));
        assert!(missing.contains("нет-такого-каталога-151-ipc"), "{missing}");
        let _ = fs::remove_dir_all(&root);
    }

    /// Форма ответа — та, что читает фронтенд (`src/lib/files.ts`): camelCase для
    /// `durationMs` и `timedOut`, отсутствие кода как `null`, а не как пропуск поля.
    #[test]
    fn run_command_line_answers_with_the_outcome_shape() {
        let root = crate::test_sandbox("ipc-cmdline-shape");
        fs::create_dir_all(&root).expect("песочница формы не создана");
        let value = invoke(
            "run_command_line",
            json!({
                "dir": root.to_string_lossy(),
                "line": "exit 3",
                "requestId": "ipc-157-shape",
            }),
        )
        .expect("run_command_line должен ответить");
        for key in [
            "exit",
            "output",
            "truncated",
            "timedOut",
            "cancelled",
            "lossy",
            "durationMs",
            "directory",
        ] {
            assert!(value.get(key).is_some(), "в CommandOutcome нет поля {key}: {value}");
        }
        assert_eq!(value["exit"], 3, "код возврата потерялся: {value}");
        assert_eq!(value["truncated"], false);
        assert_eq!(value["timedOut"], false);
        assert_eq!(value["cancelled"], false, "обычный ответ помечен снятием");
        assert_eq!(value["lossy"], false);
        assert!(value["directory"].is_null(), "у процесса нет каталога перехода: {value}");

        // Пустой ключ — запуск без канала отмены: команда обязана выполниться и
        // не оставить в реестре запись, которую снял бы следующий такой же id.
        let anonymous = invoke(
            "run_command_line",
            json!({ "dir": root.to_string_lossy(), "line": "echo x", "requestId": "" }),
        )
        .expect("запуск без ключа должен ответить");
        assert_eq!(anonymous["exit"], 0, "анонимный запуск не отработал: {anonymous}");
        assert_eq!(anonymous["cancelled"], false, "анонимный запуск помечен снятием");
        let orphan = invoke("cancel_command_line", json!({ "requestId": "" }))
            .expect("снятие без ключа должно ответить");
        assert_eq!(orphan, false, "анонимный запуск оставил запись в реестре: {orphan}");
        let _ = fs::remove_dir_all(&root);
    }

    /// Отмена команды проверяется именем аргумента: расхождение дало бы системный
    /// «missing required key» вместо ответа `false`, и проверка отличила бы одно
    /// от другого только если держится за наш текст или за `false`.
    #[test]
    fn cancel_command_line_reads_the_request_id_and_answers_false_for_unknown_run() {
        let answer = invoke("cancel_command_line", json!({ "requestId": "нет-такого-запуска-157" }))
            .expect("cancel_command_line должен ответить");
        assert_eq!(answer, false, "несуществующий запуск отменён: {answer}");
    }

    /// Замер каталога для дока (TC 3.2): имена аргументов и поля ответа
    /// проверяются здесь, потому что расхождение дало бы системный «missing
    /// required key» вместо чисел, а пустой `requestId` обязан оставить обход
    /// без регистрации — иначе снятие отменило бы чужой id.
    #[test]
    fn directory_footprint_answers_with_the_dock_shape() {
        let root = crate::test_sandbox("ipc-footprint");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub")).expect("песочница проверки не создана");
        fs::write(root.join("a.bin"), vec![0u8; 12]).expect("файл замера не создан");
        fs::write(root.join("sub/b.bin"), vec![0u8; 5]).expect("вложенный файл не создан");

        let answer = invoke(
            "directory_footprint",
            json!({ "path": root.to_string_lossy(), "requestId": "ipc-186-tree" }),
        )
        .expect("directory_footprint должен ответить");
        assert_eq!(answer["path"], json!(root.to_string_lossy()));
        assert_eq!(answer["bytes"], json!(17));
        assert_eq!(answer["files"], json!(2));
        assert_eq!(answer["dirs"], json!(1));
        assert_eq!(answer["scanned"], json!(3));
        assert_eq!(answer["incomplete"], json!(false));
        assert_eq!(answer["cancelled"], json!(false));
        assert_eq!(answer["error"], json!(null));

        let anonymous = invoke(
            "directory_footprint",
            json!({ "path": root.to_string_lossy(), "requestId": "   " }),
        )
        .expect("анонимный замер не ответил");
        assert_eq!(anonymous["bytes"], json!(17));
        let orphan = invoke("cancel_directory_footprint", json!({ "requestId": "   " }))
            .expect("снятие без ключа должно ответить");
        assert_eq!(orphan, false, "анонимный обход оставил запись в реестре: {orphan}");
        assert_eq!(
            invoke(
                "cancel_directory_footprint",
                json!({ "requestId": "нет-такого-обхода-186" })
            )
            .expect("снятие должно ответить"),
            false,
            "несуществующий обход отменён"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// Команда отмены подсчёта идёт через моку, потому что у неё нет ручки приложения.
    /// Сама подсчёт-команда (`selection_footprint`) в этом списке отсутствовать не
    /// может: `AppHandle` привязан к реальному рантайму, а мока — к `MockRuntime`,
    /// и `generate_handler!` для мока не компилируется (тот же класс, что `run_task`
    /// и `search_start`). Порядок строк, снятие дубликатов и отказ пустого списка
    /// проверяются в `capacity.rs` прямо на `measure_space`, а имена ключей провода —
    /// там же через `serde_json::to_value`.
    #[test]
    fn cancel_selection_footprint_answers_false_for_an_unknown_request() {
        assert_eq!(
            invoke(
                "cancel_selection_footprint",
                json!({ "requestId": "нет-такого-запроса-202" })
            )
            .expect("снятие должно ответить"),
            false,
            "несуществующий запрос снят"
        );
    }

    /// Команда снятия расчёта идёт через моку, потому что у неё нет ручки приложения:
    /// сам расчёт (`build_checksum_lists`) держит `AppHandle` и в этом списке быть не
    /// может. Порядок строк, отказы по объекту и снятие проверяются прямо на
    /// `build_entries` в `checksums.rs`.
    #[test]
    fn cancel_build_checksum_lists_answers_false_for_an_unknown_request() {
        assert_eq!(
            invoke(
                "cancel_build_checksum_lists",
                json!({ "requestId": "нет-такого-запроса-204" })
            )
            .expect("снятие должно ответить"),
            false,
            "несуществующий расчёт отменён"
        );
    }

    /// Запись списка — обычная команда без `AppHandle`, поэтому она обязана быть
    /// вызываемой и через моку: фронт зовёт её именно по этому имени, а не напрямую.
    #[test]
    fn save_checksum_list_writes_and_refuses_a_busy_target() {
        let root = crate::test_sandbox("ipc-checksum-list");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("песочница проверки не создана");
        let list = root.join("photos.md5");
        let text = "d41d8cd98f00b204e9800998ecf8427e  a.txt\n";

        let written = invoke(
            "save_checksum_list",
            json!({ "path": list.to_string_lossy(), "text": text, "overwrite": false }),
        )
        .expect("запись списка не ответила");
        // 40 байт названы литералом: сверка с `text.len()` из этого же теста не ловила
        // бы ни лишнего `CR`, ни ответа «0 записано».
        assert_eq!(written, json!(40), "размер ответа не равен длине текста");
        assert_eq!(fs::read_to_string(&list).expect("список читается"), text);

        // Занятое имя без согласия: молчаливая перезапись чужого списка — потеря данных.
        let busy = invoke(
            "save_checksum_list",
            json!({ "path": list.to_string_lossy(), "text": "other\n", "overwrite": false }),
        );
        assert!(busy.is_err(), "существующий список перезаписан без согласия");
        assert_eq!(fs::read_to_string(&list).expect("список читается"), text);

        let again = invoke(
            "save_checksum_list",
            json!({ "path": list.to_string_lossy(), "text": "other\n", "overwrite": true }),
        )
        .expect("согласованная перезапись не ответила");
        // Размер отвечает площадка: `other\n` — это 6 байт, и ответ фронту обязан быть
        // именно им, иначе диалог напечатал бы чужую длину.
        assert_eq!(again, json!(6), "согласованная перезапись не ответила размером");
        assert_eq!(fs::read_to_string(&list).expect("список читается"), "other\n");

        // Пустое тело и каталог вместо файла.
        assert!(invoke(
            "save_checksum_list",
            json!({ "path": root.join("empty.md5").to_string_lossy(), "text": "", "overwrite": false })
        )
        .is_err());
        assert!(invoke(
            "save_checksum_list",
            json!({ "path": root.to_string_lossy(), "text": text, "overwrite": true })
        )
        .is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cancel_verify_checksums_answers_false_for_an_unknown_request() {
        // Та же причина, что у `cancel_selection_footprint`: сама сверка (`verify_checksums`)
        // в этом списке быть не может — `AppHandle` привязан к реальному рантайму. Её
        // порядок строк, вердикты и снятие проверяются прямо на `verify_entries` в
        // `checksums.rs`, а имена ключей провода — там же через `serde_json::to_value`.
        assert_eq!(
            invoke(
                "cancel_verify_checksums",
                json!({ "requestId": "нет-такого-запроса-203" })
            )
            .expect("снятие должно ответить"),
            false,
            "несуществующая сверка отменена"
        );
    }

    #[test]
    fn open_editor_launches_the_program_it_received() {
        let root = crate::test_sandbox("ipc-editor");
        fs::create_dir_all(&root).expect("песочница проверки не создана");
        let target = root.join("объект.txt");
        fs::write(&target, "текст").expect("объект правки не создан");
        let not_a_program = root.join("не-программа.txt");
        fs::write(&not_a_program, "данные").expect("файл без бита исполнения не создан");

        let error = invoke(
            "open_editor",
            json!({
                "path": target.to_string_lossy(),
                "program": not_a_program.to_string_lossy(),
            }),
        )
        .expect_err("файл без бита исполнения не может запуститься редактором");
        let text = error
            .as_str()
            .unwrap_or_else(|| panic!("ошибка не строкой: {error}"));
        assert!(text.contains("редактор"), "{text}");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prepare_transfer_reads_the_camel_case_argument_name() {
        let root = crate::test_sandbox("ipc-transfer");
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let file = source.join("a.txt");
        fs::write(&file, b"x").unwrap();

        let preflight = invoke(
            "prepare_transfer",
            json!({
                "sources": [file.to_string_lossy()],
                "destination": destination.to_string_lossy(),
                "moveFiles": true,
                "base": "",
            }),
        )
        .expect("prepare_transfer должен принять moveFiles");
        assert_eq!(preflight["conflicts"], json!([]));
        assert_eq!(preflight["blocked"], json!([]));

        // TC 2.3: `base` — плоский ключ того же вызова. Без него фронтенд получил
        // бы ошибку отсутствующего аргумента, а не плоский перенос.
        let relative = invoke(
            "prepare_transfer",
            json!({
                "sources": [file.to_string_lossy()],
                "destination": destination.to_string_lossy(),
                "moveFiles": false,
                "base": source.to_string_lossy(),
            }),
        )
        .expect("prepare_transfer должен принять base");
        assert_eq!(relative["conflicts"], json!([]));
        assert_eq!(relative["blocked"], json!([]));

        let snake_case = invoke(
            "prepare_transfer",
            json!({
                "sources": [file.to_string_lossy()],
                "destination": destination.to_string_lossy(),
                "move_files": true,
                "base": "",
            }),
        );
        fs::remove_dir_all(&root).unwrap();
        assert!(
            snake_case.is_err(),
            "snake_case-имя аргумента принято молча: {snake_case:?}"
        );
    }

    /// Имена вызовов фронтенда обязаны существовать в реестре Tauri: при расхождении
    /// панель падает только в живом GUI. Обратное направление — команды без вызова —
    /// держит список, чтобы мёртвый код не накапливался молча.
    /// Диалог конфликта (TC 2.2) читает метаданные обеих сторон из ответа
    /// пред-проверки, поэтому форма ключов проверяется на настоящем JSON: поле,
    /// названное на стороне Rust `source_size`, фронтенд увидит как `sourceSize`.
    #[test]
    fn conflicts_carry_the_metadata_of_both_sides() {
        let root = crate::test_sandbox("ipc-conflict-metadata");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("a.txt"), b"abcdef").unwrap();
        fs::write(destination.join("a.txt"), b"abc").unwrap();
        fs::create_dir_all(source.join("folder")).unwrap();
        fs::create_dir_all(destination.join("folder")).unwrap();

        let preflight = invoke(
            "prepare_transfer",
            json!({
                "sources": [
                    source.join("a.txt").to_string_lossy(),
                    source.join("folder").to_string_lossy(),
                ],
                "destination": destination.to_string_lossy(),
                "moveFiles": false,
                "base": "",
            }),
        )
        .expect("prepare_transfer должен ответить");

        let file = preflight["conflicts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|conflict| conflict["name"] == "a.txt")
            .expect("конфликт файла не пришёл");
        assert_eq!(file["sourceSize"], json!(6));
        assert_eq!(file["targetSize"], json!(3));
        assert!(file["sourceModified"].is_number(), "время источника не пришло");
        assert!(file["targetModified"].is_number(), "время приёмника не пришло");
        assert_eq!(file["sourceIsDir"], json!(false));
        assert_eq!(file["targetIsDir"], json!(false));

        // Каталог остаётся без размера — то же правило, что у списка панели.
        let folder = preflight["conflicts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|conflict| conflict["name"] == "folder")
            .expect("конфликт каталога не пришёл");
        assert_eq!(folder["sourceSize"], Value::Null);
        assert_eq!(folder["targetSize"], Value::Null);
        assert_eq!(folder["sourceIsDir"], json!(true));
        fs::remove_dir_all(&root).unwrap();
    }

    /// Вердикт сравнения доходит до фронтенда в форме `CompareReport`: без
    /// `leftSize`/`rightSize` диалог не смог бы объяснить, почему файлы разные.
    #[test]
    fn compare_contents_answers_with_the_verdict_shape() {
        let root = crate::test_sandbox("ipc-compare");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.bin"), b"abcdef").unwrap();
        fs::write(root.join("b.bin"), b"abcXYZ").unwrap();
        fs::write(root.join("c.bin"), b"abc").unwrap();

        let equal = invoke(
            "compare_contents",
            json!({
                "left": root.join("a.bin").to_string_lossy(),
                "right": root.join("b.bin").to_string_lossy(),
            }),
        )
        .expect("compare_contents должен ответить на равных по размеру файлах");
        assert_eq!(equal["equal"], json!(false), "содержимое разное: {equal}");
        assert_eq!(equal["leftSize"], json!(6));
        assert_eq!(equal["rightSize"], json!(6));
        assert!(equal["tool"].is_string(), "чем сравнивали — не названо");

        let same = invoke(
            "compare_contents",
            json!({
                "left": root.join("a.bin").to_string_lossy(),
                "right": root.join("a.bin").to_string_lossy(),
            }),
        )
        .expect("compare_contents должен ответить на одном файле");
        assert_eq!(same["equal"], json!(true), "файл сравнился сам с собой: {same}");

        let shorter = invoke(
            "compare_contents",
            json!({
                "left": root.join("a.bin").to_string_lossy(),
                "right": root.join("c.bin").to_string_lossy(),
            }),
        )
        .expect("compare_contents должен ответить на файлах разного размера");
        assert_eq!(shorter["equal"], json!(false));

        let directory = invoke(
            "compare_contents",
            json!({
                "left": root.join("a.bin").to_string_lossy(),
                "right": root.to_string_lossy(),
            }),
        );
        fs::remove_dir_all(&root).unwrap();
        assert!(
            directory.is_err(),
            "каталог принят за файл: {directory:?}"
        );
    }

    /// Сравнение каталогов доходит до панелей в форме `CompareOutcome`: вердикты
    /// каждой стороны, пропуски и счётчики в camelCase. Без `missingThere` панель
    /// не показала бы, что на той стороне объектов больше.
    #[test]
    fn compare_directories_answers_with_both_sides() {
        let root = crate::test_sandbox("ipc-compare-dirs");
        let left = root.join("left");
        let right = root.join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        fs::write(left.join("fresh.txt"), b"abc").unwrap();
        fs::write(right.join("fresh.txt"), b"abc").unwrap();
        fs::write(left.join("only.txt"), b"z").unwrap();
        let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
        let now = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_900_000_000);
        std::fs::OpenOptions::new()
            .write(true)
            .open(right.join("fresh.txt"))
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(old))
            .unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(left.join("fresh.txt"))
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(now))
            .unwrap();

        let outcome = invoke(
            "compare_directories",
            json!({
                "left": left.to_string_lossy(),
                "right": right.to_string_lossy(),
                "deep": false,
                "showHidden": true,
            }),
        )
        .expect("compare_directories должен ответить на двух каталогах");

        let verdicts = |side: &str| -> Vec<String> {
            outcome[side]["rows"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| format!("{}={}", row["name"].as_str().unwrap(), row["verdict"].as_str().unwrap()))
                .collect()
        };
        assert!(
            verdicts("left").contains(&"fresh.txt=newer".to_string()),
            "левая сторона: {:?}",
            verdicts("left")
        );
        assert!(
            verdicts("right").contains(&"fresh.txt=older".to_string()),
            "правая сторона: {:?}",
            verdicts("right")
        );
        assert!(
            verdicts("left").contains(&"only.txt=only_here".to_string()),
            "левая сторона: {:?}",
            verdicts("left")
        );
        assert_eq!(outcome["left"]["counts"]["missingThere"], json!(0));
        assert_eq!(outcome["right"]["counts"]["missingThere"], json!(1));
        assert_eq!(outcome["right"]["missing"][0]["name"], json!("only.txt"));
        assert_eq!(outcome["deep"], json!(false));
        assert!(outcome["warnings"].is_array(), "предупреждения не списком");
        assert!(
            outcome["left"]["rows"][0]["path"]
                .as_str()
                .unwrap()
                .starts_with(&left.to_string_lossy().to_string()),
            "строки обязаны быть путями своей стороны"
        );
        // Размер и время на проводе: панель отмечает различия всего каталога, а
        // на экране одна страница списка — вне страницы `FileEntry` собирается
        // именно из строки сравнения.
        let fresh = outcome["left"]["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["name"].as_str() == Some("fresh.txt"))
            .expect("нет строки свежего файла на проводе");
        assert_eq!(fresh["size"], json!(3));
        assert_eq!(fresh["modified"], json!(1_900_000_000_000u64));
        // Ключ именно `readOnly`: без camelCase панель читала бы `undefined` и
        // собирала внестраничный объект без атрибута, молча теряя защиту записи.
        assert_eq!(fresh["readOnly"], json!(false));

        let remote = invoke(
            "compare_directories",
            json!({
                "left": "macmini:/tmp",
                "right": right.to_string_lossy(),
                "deep": false,
                "showHidden": true,
            }),
        );
        assert!(remote.is_err(), "удалённый каталог принят за локальный: {remote:?}");
        fs::remove_dir_all(&root).unwrap();
    }

    /// Дерево уходит панели как `TreeLevel`: узел, дети и счётчики в
    /// camelCase. Без `hiddenSkipped` плашка «+ N скрытых» молча исчезает, а без
    /// имени аргумента `showHidden` галка панели не долетает до чтения.
    #[test]
    fn tree_children_answers_with_the_panel_shape() {
        let root = crate::test_sandbox("ipc-tree");
        fs::create_dir_all(root.join("видимый")).unwrap();
        fs::create_dir_all(root.join(".скрытый")).unwrap();
        fs::write(root.join("файл.txt"), b"x").unwrap();

        let level = invoke(
            "tree_children",
            json!({ "path": root.to_string_lossy(), "showHidden": false }),
        )
        .expect("tree_children должен ответить по локальному каталогу");
        assert_eq!(level["path"], json!(root.to_string_lossy()));
        assert_eq!(level["dirs"].as_array().unwrap().len(), 1, "файл прошёл в дерево");
        assert_eq!(level["dirs"][0]["name"], json!("видимый"));
        assert_eq!(level["dirs"][0]["hidden"], json!(false));
        assert!(
            level["dirs"][0]["path"]
                .as_str()
                .unwrap_or_default()
                .ends_with("видимый"),
            "путь узла не на месте: {level}"
        );
        assert_eq!(level["total"], json!(1));
        assert_eq!(level["truncated"], json!(false));
        assert_eq!(level["hiddenSkipped"], json!(1), "ключ счётчика не в camelCase: {level}");
        assert!(level.get("hidden_skipped").is_none(), "snake_case ушёл на провод");
        // Реальный путь узла — часть контракта: по нему дерево опознаёт симлинк на
        // предка. У нессылочного ребёнка ключ обязан приходить как `null`, иначе
        // фронтенд не отличает «цели нет» от поля, которое забыли отдать.
        assert!(
            level["canonical"]
                .as_str()
                .unwrap_or_default()
                .contains("ipc-tree"),
            "узел не назван реальным путём: {level}"
        );
        assert!(
            level["dirs"][0].get("canonical").is_some(),
            "у ребёнка потерян ключ цели: {level}"
        );
        assert_eq!(level["dirs"][0]["canonical"], json!(null), "нессылочный узел получил цель");

        let with_hidden = invoke(
            "tree_children",
            json!({ "path": root.to_string_lossy(), "showHidden": true }),
        )
        .expect("tree_children со скрытыми должен ответить");
        assert_eq!(with_hidden["total"], json!(2), "галка не долетела до чтения");
        assert_eq!(with_hidden["hiddenSkipped"], json!(0));

        // Имя аргумента — часть контракта: snake_case должен отвергаться, а не
        // читаться как «галка выключена».
        let snake_case = invoke(
            "tree_children",
            json!({ "path": root.to_string_lossy(), "show_hidden": true }),
        );
        assert!(
            snake_case.is_err(),
            "snake_case-имя аргумента принято молча: {snake_case:?}"
        );

        let file = invoke(
            "tree_children",
            json!({ "path": root.join("файл.txt").to_string_lossy(), "showHidden": false }),
        );
        assert!(file.is_err(), "файл принят за узел дерева: {file:?}");
        let message = file
            .err()
            .unwrap_or_else(|| json!(null))
            .as_str()
            .unwrap_or_default()
            .to_string();
        assert!(
            message.contains("файл.txt"),
            "отказ дерева не называет узел: {message}"
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn frontend_only_calls_registered_commands() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("src-tauri лежит в корне проекта")
            .to_path_buf();
        let lib = fs::read_to_string(root.join("src-tauri/src/lib.rs")).unwrap();
        let registered = parse_handlers(&lib);

        let mut called = std::collections::BTreeSet::new();
        let mut stack = vec![root.join("src")];
        while let Some(directory) = stack.pop() {
            for entry in fs::read_dir(&directory).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                let name = path.file_name().unwrap().to_string_lossy().to_string();
                if !name.ends_with(".ts") && !name.ends_with(".tsx") {
                    continue;
                }
                if name.contains(".test.") {
                    continue;
                }
                for invoke in parse_invokes(&fs::read_to_string(&path).unwrap()) {
                    called.insert(invoke);
                }
            }
        }

        // Порог по количеству команд путал бы законное удаление со сломанным
        // разбором, поэтому проверяем якоря: их отсутствие и означает сбой парсера.
        for anchor in ["list_directory", "run_task", "sync_plan"] {
            assert!(
                registered.contains(anchor),
                "реестр не разобрался: {registered:?}"
            );
            assert!(called.contains(anchor), "вызовы не разобрались: {called:?}");
        }

        let unregistered: Vec<&String> = called.difference(&registered).collect();
        assert!(
            unregistered.is_empty(),
            "фронтенд зовёт незарегистрированные команды: {unregistered:?}"
        );

        // Обратное направление теперь пустое: `remote_home` зовётся при входе по
        // одному хосту (`macmini:` без каталога), поэтому мёртвых команд в
        // реестре оставаться не должно.
        let unused: Vec<&String> = registered.difference(&called).collect();
        assert!(
            unused.is_empty(),
            "в реестре появились мёртвые команды: {unused:?}"
        );
    }

    /// TC 1.11 (`Ctrl+L`): имя потока подсчёта живёт в двух слоях — константа здесь и
    /// литерал подписки в `src/lib/files.ts`. Расхождение не замечает ни сборка, ни
    /// тесты фронта: обход читает диск и отвечает итогом, а строки в окно не приходят
    /// ни разу, и список висит на «считаю…». Проверка читает фронт так же, как
    /// `frontend_only_calls_registered_commands` читает реестр команд.
    #[test]
    fn frontend_space_stream_matches_backend_event() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("src-tauri лежит в корне проекта")
            .to_path_buf();
        let files = fs::read_to_string(root.join("src/lib/files.ts"))
            .expect("мост фронта читается: src/lib/files.ts");

        let mut streams: Vec<String> = Vec::new();
        for line in files.lines() {
            if let Some((_head, rest)) = line.split_once("await listen<") {
                if let Some(name) = rest.split('\'').nth(1) {
                    streams.push(name.to_owned());
                }
            }
        }

        // Порог по количеству подписок путал бы законное удаление со сбоем разбора,
        // поэтому проверяются якоря: их отсутствие и означает, что парсер не нашёл строки.
        for anchor in ["remote://listing-progress", "search://results"] {
            assert!(
                streams.iter().any(|stream| stream == anchor),
                "подписки фронта не разобрались: {streams:?}"
            );
        }

        assert!(
            streams.iter().any(|stream| stream == crate::capacity::SPACE_EVENT),
            "имя потока подсчёта не совпадает с константой бэкенда {}: {streams:?}",
            crate::capacity::SPACE_EVENT
        );
    }

    /// TC 1.12: имя потока сверки сумм живёт в двух слоях — константа в `checksums.rs`
    /// и литерал подписки в `src/lib/files.ts`. Расхождение не замечает ни сборка, ни
    /// тесты фронта: список читается с диска и отвечает итогом, а строки в диалоге
    /// остаются на «считается…» до самого конца. Разбор тот же, что у `space://progress`.
    #[test]
    fn frontend_verify_stream_matches_backend_event() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("src-tauri лежит в корне проекта")
            .to_path_buf();
        let files = fs::read_to_string(root.join("src/lib/files.ts"))
            .expect("мост фронта читается: src/lib/files.ts");

        let mut streams: Vec<String> = Vec::new();
        for line in files.lines() {
            if let Some((_head, rest)) = line.split_once("await listen<") {
                if let Some(name) = rest.split('\'').nth(1) {
                    streams.push(name.to_owned());
                }
            }
        }

        for anchor in ["remote://listing-progress", "search://results"] {
            assert!(
                streams.iter().any(|stream| stream == anchor),
                "подписки фронта не разобрались: {streams:?}"
            );
        }

        assert!(
            streams.iter().any(|stream| stream == crate::checksums::VERIFY_EVENT),
            "имя потока сверки не совпадает с константой бэкенда {}: {streams:?}",
            crate::checksums::VERIFY_EVENT
        );
    }

    /// Расчёт отпечатков для списка стримится по своему каналу. Имя держится в
    /// константе бэкенда, а фронт пишет его литералом, поэтому расхождение слоёв не
    /// сломало бы сборку — диалог просто молчал бы до самого ответа команды.
    #[test]
    fn frontend_build_stream_matches_backend_event() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("src-tauri лежит в корне проекта")
            .to_path_buf();
        let files = fs::read_to_string(root.join("src/lib/files.ts"))
            .expect("мост фронта читается: src/lib/files.ts");
        let mut streams: Vec<String> = Vec::new();
        for line in files.lines() {
            if let Some((_head, rest)) = line.split_once("await listen<") {
                if let Some(name) = rest.split('\'').nth(1) {
                    streams.push(name.to_owned());
                }
            }
        }
        assert!(
            streams
                .iter()
                .any(|stream| stream == crate::checksums::BUILD_EVENT),
            "имя потока расчёта не совпадает с константой бэкенда {}: {streams:?}",
            crate::checksums::BUILD_EVENT
        );
    }

    fn parse_handlers(lib: &str) -> std::collections::BTreeSet<String> {
        let marker = "generate_handler![";
        let start = lib.find(marker).expect("в lib.rs нет generate_handler");
        let rest = &lib[start + marker.len()..];
        let end = rest.find("])").expect("блок generate_handler не закрыт");
        rest[..end]
            .split(',')
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
            .map(|entry| entry.rsplit("::").next().unwrap().to_owned())
            .collect()
    }

    /// Имена из `invoke('name', …)` и `invoke<T>('name', …)`.
    fn parse_invokes(source: &str) -> Vec<String> {
        let mut names = Vec::new();
        let mut at = 0usize;
        while let Some(found) = source[at..].find("invoke") {
            let mut cursor = at + found + "invoke".len();
            at = cursor;
            if source[cursor..].starts_with('<') {
                let Some(close) = source[cursor..].find('>') else {
                    continue;
                };
                cursor += close + 1;
            }
            let Some(after_paren) = source[cursor..].trim_start().strip_prefix('(') else {
                continue;
            };
            let Some(quoted) = after_paren.trim_start().strip_prefix('\'') else {
                continue;
            };
            let Some(end) = quoted.find('\'') else {
                continue;
            };
            names.push(quoted[..end].to_owned());
        }
        names
    }

    /// `src/types.ts` — источник истины для тела задачи. Имя аргумента команды Tauri
    /// конвертит сам, но содержимое `Task` разбирает serde, и опечатка в имени поля
    /// пропадает молча: `#[serde(default)]` даёт ложное значение (#219 — `updateExisting`
    /// читался как `update_existing`, и «Обновить время» становилось отказом).
    #[test]
    fn every_frontend_task_field_reaches_the_rust_union() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("src-tauri лежит в корне проекта")
            .to_path_buf();
        let types = fs::read_to_string(root.join("src/types.ts")).unwrap();
        let variants = parse_task_union(&types);

        // Якоря парсера: без них тихо сломанный разбор выглядел бы как зелёный тест.
        assert!(variants.len() >= 11, "вариантов разобрано мало: {variants:?}");
        assert!(
            variants.iter().any(|variant| {
                variant.kind == "touch"
                    && variant.fields.iter().any(|field| field.name == "updateExisting")
            }),
            "`touch.updateExisting` не нашёлся в союзе: {variants:?}"
        );

        for variant in &variants {
            let mut payload = serde_json::Map::new();
            payload.insert(
                "kind".into(),
                serde_json::Value::String(variant.kind.clone()),
            );
            let mut expectations = Vec::new();
            for field in &variant.fields {
                let (value, rendered) = match field.ty.as_str() {
                    "boolean" => (json!(true), "true".to_owned()),
                    "string" => (json!("SENTINEL"), "\"SENTINEL\"".to_owned()),
                    "string[]" => (json!(["SENTINEL"]), "[\"SENTINEL\"]".to_owned()),
                    "RenamePair[]" => (
                        json!([{ "from": "SENTINEL", "to": "SENTINEL", "caseOnly": true }]),
                        "[RenamePair { from: \"SENTINEL\"".to_owned(),
                    ),
                    "TransferName[]" => (
                        json!([{ "source": "SENTINEL", "name": "SENTINEL" }]),
                        "[TransferName { source: \"SENTINEL\"".to_owned(),
                    ),
                    "SyncEngine" => (json!("rsync"), "Rsync".to_owned()),
                    other => panic!(
                        "поле `{}::{}` с неизвестным типом `{other}` — добавь ветку в тест",
                        variant.kind, field.name
                    ),
                };
                payload.insert(field.name.clone(), value);
                expectations.push(format!("{}: {}", to_snake_case(&field.name), rendered));
            }
            let task: crate::platform::Task =
                serde_json::from_value(serde_json::Value::Object(payload))
                    .unwrap_or_else(|error| {
                        panic!("вариант `{}` не разобрался: {error}", variant.kind)
                    });
            let rendered = format!("{task:?}");
            for expectation in &expectations {
                assert!(
                    rendered.contains(expectation),
                    "поле не дошло до Rust: `{expectation}` нет в `{rendered}` — serde ждёт другое имя"
                );
            }
        }
    }

    #[derive(Debug)]
    struct TaskField {
        name: String,
        ty: String,
    }

    #[derive(Debug)]
    struct TaskVariant {
        kind: String,
        fields: Vec<TaskField>,
    }

    /// Разбирает `export type Task = | { kind: 'copy'; sources: string[]; … }` в
    /// список вариантов с полями и их типами.
    fn parse_task_union(source: &str) -> Vec<TaskVariant> {
        let mut variants = Vec::new();
        let mut inside = false;
        for line in source.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("export type Task =") {
                inside = true;
                continue;
            }
            if !inside {
                continue;
            }
            if trimmed.is_empty() || !trimmed.starts_with('|') {
                break;
            }
            let body = trimmed
                .trim_start_matches('|')
                .trim()
                .trim_start_matches('{')
                .trim_end_matches(|c| c == '}' || c == ';' || c == ' ')
                .trim();
            let mut parts = body.split(';').map(|part| part.trim()).filter(|part| !part.is_empty());
            let Some(head) = parts.next() else {
                continue;
            };
            let kind = head
                .split(':')
                .nth(1)
                .unwrap_or_default()
                .trim()
                .trim_matches('\'')
                .to_owned();
            let mut fields = Vec::new();
            for part in parts {
                let Some((name, ty)) = part.split_once(':') else {
                    continue;
                };
                fields.push(TaskField {
                    name: name.trim().to_owned(),
                    ty: ty.trim().to_owned(),
                });
            }
            variants.push(TaskVariant { kind, fields });
        }
        variants
    }

    fn to_snake_case(name: &str) -> String {
        let mut out = String::with_capacity(name.len() + 2);
        for ch in name.chars() {
            if ch.is_ascii_uppercase() {
                if !out.is_empty() {
                    out.push('_');
                }
                out.push(ch.to_ascii_lowercase());
            } else {
                out.push(ch);
            }
        }
        out
    }
}
