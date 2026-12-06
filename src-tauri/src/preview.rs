//! Этап 146 (TC 3.1, шаг 1): чтение объекта для внутреннего просмотрщика.
//!
//! Донор открывает просмотр по `F3` и «allows you to view files of almost any size
//! (up to 2^63 bytes = 8192 petabytes) in text, Unicode, HTML, binary or hex format»,
//! но при этом «keeps only a small part of the file in memory (except for bitmaps),
//! the rest is automatically loaded when scrolling through the text»
//! (`.sandbox/tc-help/listercontents.htm`). Здесь сделана ровно та половина, без
//! которой интерфейс не начинается: читается префикс файла, а не файл целиком.
//! Догрузка при прокрутке — отдельный шаг (#253), как и побайтовый вид.
//!
//! Почему ответ — сырые байты, а не JSON:
//! - `Vec<u8>` через serde разворачивается в JSON-массив чисел: на 2 МиБ файла это
//!   ~8 МБ текста и разбор в webview вместо готового `ArrayBuffer`;
//! - base64 потребовал бы новую зависимость (`src-tauri/Cargo.toml` её не имеет) и
//!   добавил +33 % к объёму ответа;
//! - `tauri::ipc::Response` отдаёт тело как есть, и фронтенд читает его через
//!   `Uint8Array` без прослойки.
//!
//! Кодировки здесь заведомо не разбираются: `TextDecoder` в движке webview умеет
//! windows-1251, ibm866 и koi8-r нативно (донорский список кодировок Lister — те же
//! кодовые страницы: «ANSI (local codepage) (0)», «ASCII/DOS (local codepage) (1)»,
//! «Cyrillic KOI8-R (20866)», `.sandbox/tc-help/lister__encoding_menu.htm`), тогда как
//! в Rust для того же понадобился бы `encoding_rs`. Разбор — слой `src/lib/preview.ts`.
//!
//! Молчаливые поведения, закрытые этим слоем:
//! - каталог отдаёт ошибку с путём, а не пустой массив: пустой файл и каталог
//!   выглядели бы в окне одинаково («нет данных» против «это папка»);
//! - удалённый путь отсекается до обращения к локальной файловой системе: иначе
//!   `macmini:/tmp/x` читался бы как локальный `macmini:/tmp/x` и отдавал «файл не
//!   найден» вместо честного «чтение по SSH не сделано»;
//! - усечение названо длиной ответа: она равна лимиту тогда и только тогда, когда
//!   файл не влез целиком, и фронтенд сверяет её с размером из списка панели;
//! - файл нулевого размера — не ошибка, а пустой ответ: иначе пустой лог выглядел бы
//!   сломанным просмотром;
//! - смещение на конце файла и за ним — пустой ответ, а не ошибка: запрос смещения
//!   больше `i64::MAX` оболочка чтения отдаёт EINVAL, и окно приняло бы конец файла за
//!   испорченный просмотр.

use std::cmp::min;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use tauri::async_runtime::spawn_blocking;

/// Сколько байт префикса отдаётся фронтенду. Потолок выбран по цене отрисовки, а не
/// чтения: 2 МиБ текста в `<pre>` — это десятки тысяч строк DOM, и их цена будет
/// измерена на шаге окна (#253). Само чтение под лимитом дешёво: `File::take` не
/// читает файл целиком.
pub const MAX_PREVIEW_BYTES: u64 = 2 * 1024 * 1024;

/// Первые байты объекта для просмотрщика. Тело ответа — сырые байты файла, поэтому
/// размер и усечённость приходят не в ответе, а из списка панели: там уже есть
/// `size`, а длина ответа говорит, сколько реально прочитано.
///
/// `offset` (TC 3.1, #253 (б)) читает окно `[offset, offset + потолок)`: догрузка при
/// прокрутке добавляет к уже показанному телу следующий кусок, а не перечитывает файл
/// заново. Смещение считается от начала файла в байтах, а не в символах: окно копит
/// байты и разбирает их целиком, поэтому шов догрузки может пришёлся на середину
/// многобайтного символа — это видит слой `src/lib/preview.ts`, а не команда.
#[tauri::command]
pub async fn preview_object(
    path: String,
    max_bytes: Option<u64>,
    offset: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    spawn_blocking(move || read_preview_window(&path, offset.unwrap_or(0), max_bytes))
        .await
        .map_err(|error| format!("Просмотр прерван: {error}"))?
        .map(tauri::ipc::Response::new)
}

pub(crate) fn read_preview(path: &str, max_bytes: Option<u64>) -> Result<Vec<u8>, String> {
    read_preview_window(path, 0, max_bytes)
}

/// Окно байт от `offset`. Нулевое смещение даёт ровно тот же ответ, что чтение без
/// смещения: догрузка обязана продолжаться по прежнему файлу без дырки и без повтора
/// уже показанных байт.
pub(crate) fn read_preview_window(
    path: &str,
    offset: u64,
    max_bytes: Option<u64>,
) -> Result<Vec<u8>, String> {
    read_window_with_limit(path, offset, preview_limit(max_bytes))
}

/// Потолок запрашивается, но не переторговывается: `None` — общий лимит, `Some(0)`
/// не означает «ничего не читать» (тогда окно показывало бы пустой файл вместо
/// настоящего), значения выше лимита снижаются до лимита.
fn preview_limit(max_bytes: Option<u64>) -> u64 {
    match max_bytes {
        None => MAX_PREVIEW_BYTES,
        Some(0) => 1,
        Some(requested) => min(requested, MAX_PREVIEW_BYTES),
    }
}

/// Раздельно из-за потолка: без шва проверка усечения требовала бы файла больше
/// общего лимита на каждый прогон.
pub(crate) fn read_preview_with_limit(path: &str, limit: u64) -> Result<Vec<u8>, String> {
    read_window_with_limit(path, 0, limit)
}

fn read_window_with_limit(path: &str, offset: u64, limit: u64) -> Result<Vec<u8>, String> {
    if path.trim().is_empty() {
        return Err("Просмотр: путь пустой".to_string());
    }
    if let crate::sync::Endpoint::Remote { host, .. } = crate::sync::Endpoint::parse(path) {
        return Err(format!(
            "Просмотр: {host} — удалённый объект, чтение по SSH не сделано"
        ));
    }

    let target = Path::new(path);
    let meta = fs::metadata(target)
        .map_err(|error| format!("Просмотр: {}: {error}", target.display()))?;
    if meta.is_dir() {
        return Err(format!(
            "Просмотр: {} — каталог, а не файл",
            target.display()
        ));
    }

    let mut file = fs::File::open(target)
        .map_err(|error| format!("Просмотр: {}: {error}", target.display()))?;
    // Смещение на конце файла или за ним — пустой ответ, и проверяется он до `seek`:
    // запрос смещения больше `i64::MAX` оболочка чтения отдаёт EINVAL («Invalid
    // argument»), а окно по нулевому ответу должна узнавать конец файла, а не ошибку.
    // Нулевое смещение читается всегда, даже когда `metadata` обещает ноль байт:
    // так было до появления смещения, и специально-файловые размеры этим не ломаются.
    if offset > 0 && offset >= meta.len() {
        return Ok(Vec::new());
    }
    if offset > 0 {
        file.seek(SeekFrom::Start(offset))
            .map_err(|error| format!("Просмотр: {}: {error}", target.display()))?;
    }

    // Резерв по лимиту, а не по размеру файла: файл в сотни мегабайт не должен
    // выделять память под весь себя ради запрошенного окна.
    let mut buffer = Vec::with_capacity(min(limit, 64 * 1024) as usize);
    // Читается ровно лимит, а не «остаток по metadata»: объекты со специально-файловым
    // нулевым размером (канал, файлы вида `/proc`) байты дают, и укороченный ответ для
    // них — признак конца окна, а не ошибка. Так же было до появления смещения.
    file
        .take(limit)
        .read_to_end(&mut buffer)
        .map_err(|error| format!("Просмотр: {}: {error}", target.display()))?;
    Ok(buffer)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(tag: &str) -> std::path::PathBuf {
        let dir = crate::test_sandbox(tag);
        fs::create_dir_all(&dir).expect("песочница просмотра не создана");
        dir
    }

    #[test]
    fn empty_path_is_refused_naming_the_action() {
        let error = read_preview("   ", None).expect_err("пустой путь — отказ, а не пустой файл");
        assert!(error.starts_with("Просмотр:"), "{error}");
        assert!(error.contains("пуст"), "{error}");
    }

    #[test]
    fn directory_is_refused_instead_of_answering_empty_bytes() {
        let root = sandbox("preview-dir");
        let error = read_preview(&root.to_string_lossy(), None)
            .expect_err("каталог — отказ, а не пустой просмотр");
        assert!(error.contains("каталог"), "{error}");
        assert!(
            error.contains(&root.file_name().unwrap().to_string_lossy().to_string()),
            "в отказе нет пути: {error}"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn remote_endpoint_is_refused_before_touching_the_local_filesystem() {
        // Локального файла с таким именем нет: если проверка удалённого формата
        // пропадёт, ответ станет «нет такого файла», а не «чтение по SSH не сделано».
        let error = read_preview("macmini:/tmp/нет-такого-файла.txt", None)
            .expect_err("удалённый путь недоступен локальному чтению");
        assert!(error.contains("macmini"), "{error}");
        assert!(error.contains("SSH"), "{error}");
    }

    #[test]
    fn small_file_comes_back_whole() {
        let root = sandbox("preview-small");
        let target = root.join("текст.txt");
        fs::write(&target, "закат\n").expect("файл просмотра не создан");

        let bytes = read_preview(&target.to_string_lossy(), None).expect("малый файл читается");
        assert_eq!(bytes, "закат\n".as_bytes().to_vec());
        assert!(
            (bytes.len() as u64) < preview_limit(None),
            "малый файл выглядит усечённым"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn zero_byte_file_is_not_an_error() {
        let root = sandbox("preview-zero");
        let target = root.join("пусто.log");
        fs::write(&target, b"").expect("нулевой файл не создан");

        let bytes = read_preview(&target.to_string_lossy(), None).expect("пустой файл — не ошибка");
        assert!(bytes.is_empty(), "пустой файл вернул байты: {bytes:?}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn read_stops_at_the_requested_prefix() {
        let root = sandbox("preview-cut");
        let target = root.join("данные.bin");
        let body: Vec<u8> = (0..4096u32).map(|i| (i % 251) as u8).collect();
        fs::write(&target, &body).expect("файл усечения не создан");

        let bytes = read_preview_with_limit(&target.to_string_lossy(), 1024).expect("префикс читается");
        assert_eq!(bytes.len(), 1024, "прочитано не ровно лимит байт");
        assert_eq!(bytes, body[..1024], "префикс не совпадает с началом файла");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn default_limit_caps_the_answer_on_a_larger_file() {
        let root = sandbox("preview-cap");
        let target = root.join("большой.bin");
        let size = MAX_PREVIEW_BYTES as usize + 1024;
        fs::write(&target, vec![0x5au8; size]).expect("файл за лимитом не создан");

        // Запрос «сколько можно» выше потолка обязан упереться в потолок: иначе
        // окно получило бы размер, который не собралось бы отрисовать.
        let bytes = read_preview(&target.to_string_lossy(), Some(MAX_PREVIEW_BYTES + 4096))
            .expect("большой файл читается до потолка");
        assert_eq!(bytes.len() as u64, MAX_PREVIEW_BYTES, "потолок не удержан");
        assert!(
            (bytes.len() as u64) < size as u64,
            "усечение не видно по длине ответа"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn requested_limit_is_clamped_into_the_readable_range() {
        // Литерал закреплён: потолок выбирается по цене отрисовки, и его перенос обязан
        // быть виден как решение, а не как совпадение с константой  в той же проверке.
        assert_eq!(MAX_PREVIEW_BYTES, 2 * 1024 * 1024, "потолок чтения съехал");
        assert_eq!(preview_limit(None), MAX_PREVIEW_BYTES);
        assert_eq!(preview_limit(Some(0)), 1, "нулевой запрос читает ноль байт");
        assert_eq!(preview_limit(Some(7)), 7);
        assert_eq!(preview_limit(Some(MAX_PREVIEW_BYTES * 3)), MAX_PREVIEW_BYTES);
    }

    #[test]
    fn missing_path_error_names_the_path() {
        let root = sandbox("preview-missing");
        let ghost = root.join("нет-файла.txt");
        let error = read_preview(&ghost.to_string_lossy(), None)
            .expect_err("несуществующий файл — отказ");
        assert!(error.contains("нет-файла.txt"), "в отказе нет пути: {error}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn non_utf8_bytes_survive_the_round_trip() {
        // Разбор кодировки — слой фронтенда; сюда байты обязаны доехать нетронутыми,
        // иначе windows-1251 и ibm866 станет нечем декодировать.
        let root = sandbox("preview-raw");
        let target = root.join("cp1251.txt");
        let body: Vec<u8> = vec![0xEF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2, 0x0A, 0xFF, 0xFE];
        fs::write(&target, &body).expect("файл с байтами вне UTF-8 не создан");

        let bytes = read_preview(&target.to_string_lossy(), None).expect("нечитаемые байты читаются");
        assert_eq!(bytes, body);
        let _ = fs::remove_dir_all(&root);
    }

    /// Догрузка при прокрутке (#253 (б)): окно начинается ровно там, где кончилось
    /// предыдущее. Перекрытие показало бы дубль строк в теле, дырка — пропущенные.
    #[test]
    fn window_starts_where_the_previous_window_stopped() {
        let root = sandbox("preview-window");
        let target = root.join("поток.log");
        let body: Vec<u8> = (0..8192u32).map(|i| (i % 251) as u8).collect();
        fs::write(&target, &body).expect("файл окна не создан");
        let path = target.to_string_lossy().to_string();

        let head = read_preview_with_limit(&path, 1024).expect("первое окно читается");
        let next = read_preview_window(&path, 1024, Some(1024)).expect("второе окно читается");
        assert_eq!(head.len(), 1024, "первое окно не целое");
        assert_eq!(next, body[1024..2048], "второе окно начинается не с того байта");
        let mut joined = head.clone();
        joined.extend_from_slice(&next);
        assert_eq!(joined, body[..2048], "склейка окон не равна префиксу того же размера");
        let _ = fs::remove_dir_all(&root);
    }

    /// Смещение, равное длине файла, — пустой ответ, а не ошибка: окно листает файл до
    /// конца и по нулевому ответу понимает, что дочитано.
    #[test]
    fn window_at_and_past_the_end_is_empty_rather_than_an_error() {
        let root = sandbox("preview-window-end");
        let target = root.join("хвост.txt");
        fs::write(&target, b"abcdef").expect("файл хвоста не создан");
        let path = target.to_string_lossy().to_string();

        let tail = read_preview_window(&path, 3, Some(1024)).expect("хвост читается");
        assert_eq!(tail, b"def".to_vec(), "окно у конца отдаёт не хвост");
        assert_eq!(
            read_preview_window(&path, 5, Some(1024)).expect("последний байт читается"),
            b"f".to_vec(),
            "смещение в шаге от конца не должно считаться концом файла"
        );
        assert_eq!(
            read_preview_window(&path, 6, Some(1024))
                .expect("смещение на конце — не ошибка")
                .len(),
            0,
            "окно ровно на конце файла вернуло байты"
        );
        assert_eq!(
            read_preview_window(&path, 900, Some(1024))
                .expect("смещение за концом — не ошибка")
                .len(),
            0,
            "окно за концом файла вернуло байты"
        );
        // Пустой файл: размер в metadata ноль, и вычитание из него дало бы ноль под
        // смещением любого размера — проверка держит этот путь без паники и без ошибки.
        let empty = root.join("пусто.txt");
        fs::write(&empty, b"").expect("пустой файл не создан");
        let empty_path = empty.to_string_lossy().to_string();
        assert_eq!(
            read_preview_window(&empty_path, 1, Some(1024))
                .expect("пустой файл на смещении — не ошибка")
                .len(),
            0,
            "пустой файл вернул байты"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// Крайние смещения обязаны остаться пустым ответом. Без проверки размера до `seek`
    /// `u64::MAX` даёт EINVAL от оболочки чтения (замер на macOS-зеркале, 06.12.2026), а
    /// для окна это выглядит как сломанный просмотр конца файла.
    #[test]
    fn absurd_offset_does_not_wrap_the_window() {
        let root = sandbox("preview-window-overflow");
        let target = root.join("край.bin");
        fs::write(&target, b"abcdef").expect("файл края не создан");
        let path = target.to_string_lossy().to_string();

        for offset in [u64::MAX, u64::MAX - 3, 1 << 62] {
            let bytes = read_preview_window(&path, offset, Some(1024))
                .expect("крайнее смещение не обязано быть ошибкой");
            assert!(bytes.is_empty(), "смещение {offset} вернуло {} байт", bytes.len());
        }
        let _ = fs::remove_dir_all(&root);
    }

    /// Нулевое смещение равно чтению без смещения: иначе первая страница окна и все
    /// последующие разошлись бы на один байт.
    #[test]
    fn zero_offset_reads_the_same_bytes_as_the_plain_prefix() {
        let root = sandbox("preview-window-zero");
        let target = root.join("начало.txt");
        fs::write(&target, "раз\nдва\nтри\n").expect("файл начала не создан");
        let path = target.to_string_lossy().to_string();

        assert_eq!(
            read_preview_window(&path, 0, None),
            read_preview(&path, None),
            "нулевой offset читает не то же, что чтение без смещения"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// Окно не читает больше запрошенного, даже когда файл больше: иначе накопленное
    /// тело выросло бы быстрее рассчитанного потолка отрисовки.
    #[test]
    fn window_never_exceeds_the_requested_limit() {
        let root = sandbox("preview-window-limit");
        let target = root.join("много.bin");
        fs::write(&target, vec![0x41u8; 64 * 1024]).expect("файл окна не создан");
        let path = target.to_string_lossy().to_string();

        let bytes = read_preview_window(&path, 4096, Some(1024)).expect("окно читается");
        assert_eq!(bytes.len(), 1024, "окно вернуло не потолок байт");
        assert!(bytes.iter().all(|byte| *byte == 0x41), "окно читает не те байты");
        let _ = fs::remove_dir_all(&root);
    }
}
