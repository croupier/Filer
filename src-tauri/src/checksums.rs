//! Сверка контрольных сумм по списку (TC 1.12, «Проверить CRC-суммы»).
//!
//! Формы списка разбирает фронтенд (`src/lib/checksums.ts`): сюда приходят уже пути,
//! ожидания и методы, а отказ по побегу за каталог обязан появиться до обращения к
//! диску. Здесь — только чтение объектов и вердикты по ним.
//!
//! CRC32 считается этим кодом, а не внешней утилитой: у Windows штатного CRC32 нет
//! (`certutil` умеет MD5 и SHA, но не CRC), а зависеть от сторонней программы ради
//! одной строки — значит добавить установщик в число способов всё испортить. MD5 и
//! SHA идут через `platform::plan(Task::Hash)`, то есть через те же нативные утилиты
//! площадки, что и пункт меню «Хеш», поэтому разойтись с ним молча невозможно.

use crate::capacity::{cancel_footprint, FootprintGuard};
use crate::platform::{parse_hash, plan, quiet_command, Task};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use tauri::async_runtime::spawn_blocking;
use tauri::{AppHandle, Emitter};

/// Живая строка запроса сверки: вердикт по одному объекту. Поток, а не один ответ,
/// потому что список на тысячи объектов читается минуты, и молчание неотличимо от
/// зависания — тот же контур, что `space://progress`.
pub const VERIFY_EVENT: &str = "verify://progress";

/// Потолок объектов одной сверки — зеркало `CHECKSUM_MAX_ENTRIES` на фронте. Там он
/// снимает список целиком, здесь это страховка от вызова не из интерфейса: payload
/// такого размера уехал бы в фоновый поток до всякого снятия.
pub const VERIFY_MAX_ENTRIES: usize = 20_000;

/// Размер куска чтения CRC32. Цикл по кускам нужен, чтобы снятие нашло большой файл
/// на середине, а не после того, как весь он уже прочитан.
const CRC_CHUNK: usize = 256 * 1024;

/// Поддерживаемые методы и длина их отпечатка в шестнадцатеричных знаках. Тот же
/// набор, что `CHECKSUM_ALGORITHMS` на фронте; межслойная проверка читает фронт
/// строками, потому что расхождение не сломало бы сборку, а сверка молча отказывала
/// бы по каждой строке списка.
const SUPPORTED: [(&str, usize); 5] = [
    ("crc32", 8),
    ("md5", 32),
    ("sha1", 40),
    ("sha256", 64),
    ("sha512", 128),
];

fn digest_hex_len(algorithm: &str) -> Option<usize> {
    SUPPORTED
        .iter()
        .find(|(name, _)| *name == algorithm)
        .map(|(_, length)| *length)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyEntry {
    /// Имя так, как оно напечатано в списке, — для строки диалога.
    pub name: String,
    pub path: String,
    pub digest: String,
    pub algorithm: String,
}

/// Вердикт по объекту. `pending` здесь отсутствует нарочно: незакрытую строку
/// фронт держит сам, и событие о ней прилететь не может.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Ok,
    Fail,
    Missing,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyRow {
    pub path: String,
    pub name: String,
    pub algorithm: String,
    pub expected: String,
    /// Посчитанное значение при расхождении: без него «не совпало» нечем проверить.
    pub actual: Option<String>,
    pub state: Verdict,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyProgress {
    pub request_id: String,
    pub row: VerifyRow,
    /// Номер объекта в списке запроса, начиная с нуля.
    pub index: usize,
    /// Сколько объектов осталось после этого. Снятие обязано назвать несопоставленные
    /// строки, иначе «снято» выглядит как «сверили всё».
    pub remaining: usize,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyOutcome {
    pub request_id: String,
    pub rows: Vec<VerifyRow>,
    pub ok: usize,
    pub failed: usize,
    pub missing: usize,
    pub errored: usize,
    /// Снятие найдено в реестре: часть списка не сверялась.
    pub cancelled: bool,
}

/// Причина, по которой списку нельзя ничего сверять. Текст, а не пустой ответ: фронт
/// печатает сводку, и «0 совпало» без причины читалась бы как «список пустой».
fn verify_refusal(entries: &[VerifyEntry]) -> Option<String> {
    if entries.is_empty() {
        return Some("нечего сверять: список объектов пуст".to_string());
    }
    if entries.len() > VERIFY_MAX_ENTRIES {
        return Some(format!(
            "список длиннее {} объектов — сверка не запускается",
            VERIFY_MAX_ENTRIES
        ));
    }
    None
}

/// Почему у объекта нет отпечатка: его нет на диске, сверка снята на середине
/// чтения, либо вход отвергнут до обращения к диску.
#[derive(Debug)]
enum RowFailure {
    Missing,
    Cancelled,
    Refused(String),
}

impl RowFailure {
    fn verdict(&self) -> Verdict {
        match self {
            Self::Missing => Verdict::Missing,
            Self::Cancelled | Self::Refused(_) => Verdict::Error,
        }
    }

    fn text(&self) -> Option<String> {
        match self {
            Self::Missing => None,
            Self::Cancelled => Some("сверка снята на середине чтения".to_string()),
            Self::Refused(reason) => Some(reason.clone()),
        }
    }
}

/// Таблица отражённого CRC32 (полином IEEE 802.3 `0xEDB8_8320`). Строится один раз:
/// список на тысячи объектов иначе платил бы за пересчёт 256 значений на каждый файл.
fn crc_table() -> &'static [u32; 256] {
    static TABLE: OnceLock<[u32; 256]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut table = [0u32; 256];
        for (index, slot) in table.iter_mut().enumerate() {
            let mut value = index as u32;
            for _ in 0..8 {
                value = if value & 1 != 0 {
                    (value >> 1) ^ 0xEDB8_8320
                } else {
                    value >> 1
                };
            }
            *slot = value;
        }
        table
    })
}

/// Регистр хранится инвертированным, поэтому `crc32_finish` вызывается ровно один
/// раз на конец, а `crc32_feed` — по разу на кусок. Перенос инверсии внутрь `feed`
/// дал бы верный код на первом куске и неверный на втором.
fn crc32_feed(state: u32, bytes: &[u8]) -> u32 {
    let table = crc_table();
    let mut crc = state;
    for &byte in bytes {
        crc = (crc >> 8) ^ table[((crc ^ byte as u32) & 0xff) as usize];
    }
    crc
}

fn crc32_finish(state: u32) -> u32 {
    !state
}

/// Отпечаток CRC32: восемь знаков в нижнем регистре, с ведущими нулями — та же форма,
/// что в SFV-списках `md5summer`, и сравнение идёт по строкам, поэтому «0» из
/// пустого файла обязан печататься как `00000000`, а не как «0».
fn crc32_hex(value: u32) -> String {
    format!("{value:08x}")
}

/// Поточный CRC32 с каналом снятия: `is_stopped` опрашивается перед каждым куском,
/// поэтому закрытие диалога посреди гигабайтного файла останавливает чтение на нём.
fn crc32_reader(
    mut reader: impl Read,
    chunk: usize,
    is_stopped: &dyn Fn() -> bool,
) -> Result<u32, RowFailure> {
    let mut buffer = vec![0u8; chunk];
    let mut state = 0xFFFF_FFFF;
    loop {
        if is_stopped() {
            return Err(RowFailure::Cancelled);
        }
        let mut filled = 0usize;
        while filled < chunk {
            match reader.read(&mut buffer[filled..]) {
                Ok(0) => break,
                Ok(read) => filled += read,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(RowFailure::Refused(error.to_string())),
            }
        }
        if filled == 0 {
            return Ok(crc32_finish(state));
        }
        state = crc32_feed(state, &buffer[..filled]);
    }
}

fn crc32_file(path: &Path, is_stopped: &dyn Fn() -> bool) -> Result<u32, RowFailure> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(RowFailure::Missing)
        }
        Err(error) => return Err(RowFailure::Refused(error.to_string())),
    };
    crc32_reader(file, CRC_CHUNK, is_stopped)
}

/// Отпечаток внешней утилитой площадки: тот же план, что у пункта меню «Хеш».
/// Команда собирается на один объект, чтобы и вердикт, и снятие были на уровне файла.
fn tool_digest(path: &str, algorithm: &str) -> Result<String, RowFailure> {
    let commands = plan(&Task::Hash {
        paths: vec![path.to_string()],
        algorithm: algorithm.to_string(),
    });
    let Some(command) = commands.first() else {
        return Err(RowFailure::Refused(format!(
            "план хеширования для {algorithm} пуст"
        )));
    };
    let output = quiet_command(&command.program)
        .args(&command.args)
        .stdin(Stdio::null())
        .output();
    let Ok(output) = output else {
        return Err(RowFailure::Refused(format!(
            "{} не запустился: {error}",
            command.program,
            error = output.unwrap_err()
        )));
    };
    let code = output.status.code().unwrap_or(-1);
    if !command.success.contains(&code) {
        let tail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(RowFailure::Refused(if tail.is_empty() {
            format!("{} завершился с кодом {code}", command.program)
        } else {
            format!("{}: {tail}", command.program)
        }));
    }
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    match parse_hash(&stdout) {
        Some(digest) => Ok(digest),
        None => Err(RowFailure::Refused(format!(
            "{} не вернул отпечаток",
            command.program
        ))),
    }
}

/// Проверка входа до обращения к диску. Метод из списка обязательной не бывает: JSON
/// приходит из произвольного текста, а `platform::plan` незнакомое имя молча считает
/// как SHA-256 (см. комментарий к `Task::Hash`), поэтому без стража расхождение
/// выглядело бы как «не совпало» против заведомо другого метода.
fn entry_refusal(entry: &VerifyEntry) -> Option<String> {
    let Some(length) = digest_hex_len(&entry.algorithm) else {
        return Some(format!("метод {} площадка не считает", entry.algorithm));
    };
    if entry.digest.len() != length {
        return Some(format!(
            "длина отпечатка {} не соответствует методу {} (нужно {})",
            entry.digest.len(),
            entry.algorithm,
            length
        ));
    }
    if !entry.digest.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Some("в отпечатке есть не шестнадцатеричные знаки".to_string());
    }
    if entry.path.trim().is_empty() {
        return Some("у объекта пустой путь".to_string());
    }
    None
}

fn compute_digest(entry: &VerifyEntry, is_stopped: &dyn Fn() -> bool) -> Result<String, RowFailure> {
    if entry.algorithm == "crc32" {
        return crc32_file(Path::new(&entry.path), is_stopped).map(crc32_hex);
    }
    if let Err(error) = fs::symlink_metadata(Path::new(&entry.path)) {
        if error.kind() == std::io::ErrorKind::NotFound {
            return Err(RowFailure::Missing);
        }
    }
    tool_digest(&entry.path, &entry.algorithm)
}

/// Ядро сверки: порядок строк равен порядку списка, `publish` зовётся на каждый
/// завершившийся объект. Снятие до начала объекта оставляет его вне ответа — фронт
/// держит такую строку незакрытой и обязан назвать её «не сверено».
fn verify_entries(
    request_id: &str,
    entries: &[VerifyEntry],
    is_stopped: &dyn Fn() -> bool,
    mut publish: impl FnMut(VerifyProgress),
) -> VerifyOutcome {
    let mut outcome = VerifyOutcome {
        request_id: request_id.to_string(),
        ..Default::default()
    };
    for (index, entry) in entries.iter().enumerate() {
        if is_stopped() {
            outcome.cancelled = true;
            break;
        }
        let row = match entry_refusal(entry) {
            Some(reason) => VerifyRow {
                path: entry.path.clone(),
                name: entry.name.clone(),
                algorithm: entry.algorithm.clone(),
                expected: entry.digest.clone(),
                actual: None,
                state: Verdict::Error,
                error: Some(reason),
            },
            None => {
                let expected = entry.digest.to_ascii_lowercase();
                let (state, actual, error) = match compute_digest(entry, is_stopped) {
                    Ok(digest) => {
                        let digest = digest.to_ascii_lowercase();
                        if digest == expected {
                            (Verdict::Ok, None, None)
                        } else {
                            (Verdict::Fail, Some(digest), None)
                        }
                    }
                    Err(failure) => {
                        // Признак снятия приходит из самой строки: следующий объект
                        // мог и не начаться, а этот уже прочитан наполовину.
                        outcome.cancelled |= matches!(failure, RowFailure::Cancelled);
                        (failure.verdict(), None, failure.text())
                    }
                };
                VerifyRow {
                    path: entry.path.clone(),
                    name: entry.name.clone(),
                    algorithm: entry.algorithm.clone(),
                    expected,
                    actual,
                    state,
                    error,
                }
            }
        };
        match row.state {
            Verdict::Ok => outcome.ok += 1,
            Verdict::Fail => outcome.failed += 1,
            Verdict::Missing => outcome.missing += 1,
            Verdict::Error => outcome.errored += 1,
        }
        let remaining = entries.len() - index - 1;
        outcome.rows.push(row.clone());
        publish(VerifyProgress {
            request_id: request_id.to_string(),
            row,
            index,
            remaining,
        });
    }
    outcome
}

/// «Проверить суммы по списку» (TC 1.12): объект за объектом, вердикт строкой.
///
/// Реестр снятия общий с замером занятого места (`capacity::FootprintGuard`), ключ —
/// свой запрос. Пустой id означает сверку без канала отмены (замер напрямую), и поток
/// обязан дождаться её конца.
#[tauri::command]
pub async fn verify_checksums(
    app: AppHandle,
    entries: Vec<VerifyEntry>,
    request_id: String,
) -> Result<VerifyOutcome, String> {
    if let Some(reason) = verify_refusal(&entries) {
        return Err(reason);
    }
    let guard = (!request_id.trim().is_empty()).then(|| FootprintGuard::start(&request_id));
    let flag: Option<Arc<AtomicBool>> = guard.as_ref().map(|guard| Arc::clone(&guard.cancelled));
    let emitter = app.clone();
    let id = request_id.clone();
    let outcome = spawn_blocking(move || {
        let is_stopped = || flag.as_ref().is_some_and(|flag| flag.load(Ordering::SeqCst));
        verify_entries(&id, &entries, &is_stopped, |event| {
            let _ = emitter.emit(VERIFY_EVENT, event);
        })
    })
    .await
    .map_err(|error| format!("Сверка контрольных сумм прервана: {error}"))?;
    Ok(outcome)
}

/// Снятие сверки по id запроса. `false` — сверки с таким id в реестре нет: она либо
/// уже завершилась, либо никогда не начиналась, и это не ошибка отмены.
#[tauri::command]
pub fn cancel_verify_checksums(request_id: String) -> bool {
    cancel_footprint(&request_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::path::PathBuf;

    fn entry(path: &str, name: &str, digest: &str, algorithm: &str) -> VerifyEntry {
        VerifyEntry {
            name: name.to_string(),
            path: path.to_string(),
            digest: digest.to_string(),
            algorithm: algorithm.to_string(),
        }
    }

    fn sandbox(tag: &str) -> PathBuf {
        let root = crate::test_sandbox(tag);
        fs::create_dir_all(&root).expect("песочница проверки не создана");
        root
    }

    fn never() -> impl Fn() -> bool {
        || false
    }

    /// CRC32 буфера через боевой поточный путь: отдельная whole-buffer функция
    /// оставляла бы эталонные векторы вне того кода, который читает диск.
    fn crc32_all(bytes: &[u8]) -> u32 {
        crc32_reader(bytes, bytes.len().max(1), &never()).expect("эталонное чтение не снято")
    }

    #[test]
    fn crc32_matches_the_ieee_reference_vectors() {
        assert_eq!(crc32_all(b""), 0);
        assert_eq!(crc32_all(b"a"), 0xE8B7_BE43);
        assert_eq!(crc32_all(b"123456789"), 0xCBF4_3926);
        assert_eq!(
            crc32_all(b"The quick brown fox jumps over the lazy dog"),
            0x414F_A339
        );
    }

    #[test]
    fn crc32_hex_keeps_leading_zero_and_lower_case() {
        assert_eq!(crc32_hex(0), "00000000");
        assert_eq!(crc32_hex(0x0000_00AB), "000000ab");
        assert_eq!(crc32_hex(crc32_all(b"123456789")), "cbf43926");
    }

    #[test]
    fn crc32_of_a_chunked_reader_equals_the_whole_buffer() {
        // Инвариант поточности: разбиение на куски не меняет код. Мутант,
        // переставляющий инверсию внутрь цикла, проходит на одном куске и падает на
        // втором, поэтому сравниваются два разных размера куска на одних байтах.
        let data: Vec<u8> = (0..5_000u32).map(|value| (value % 251) as u8).collect();
        let whole = crc32_reader(data.as_slice(), data.len(), &never()).expect("чтение не снято");
        let streamed = crc32_reader(data.as_slice(), 64, &never()).expect("чтение не снято");
        assert_eq!(streamed, whole);
        assert_eq!(streamed, crc32_reader(data.as_slice(), 7, &never()).expect("чтение не снято"));
    }

    /// Читатель, отдающий не больше `cap` байт за вызов — короткое чтение, которого у
    /// `Cursor` нет: мутант «короткое чтение перезаписывает счётчик» на `Cursor`
    /// эквивалентен, и ветка накопления не наблюдалась (серия 203, кейс r16).
    struct ShortReader<'a> {
        data: &'a [u8],
        at: usize,
        cap: usize,
    }

    impl<'a> Read for ShortReader<'a> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let room = self.cap.min(self.data.len() - self.at).min(buf.len());
            let end = self.at + room;
            let taken = &self.data[self.at..end];
            buf[..taken.len()].copy_from_slice(taken);
            self.at = end;
            Ok(taken.len())
        }
    }

    #[test]
    fn crc32_of_a_short_reading_reader_equals_the_whole_buffer() {
        // Короткое чтение накапливается, а не заменяет счётчик: иначе в код уходит
        // только последние три байта куска, и вердикт считается по обрезанному буферу.
        let data: Vec<u8> = (0..60u32).map(|value| (value * 7 % 251) as u8).collect();
        let whole = crc32_reader(data.as_slice(), data.len(), &never()).expect("чтение не снято");
        let short = ShortReader { data: &data, at: 0, cap: 3 };
        assert_eq!(crc32_reader(short, 8, &never()).expect("короткое чтение не снято"), whole);
    }

    #[test]
    fn crc32_cancellation_inside_a_single_read_names_the_failure() {
        // Кусок в один байт и снятие на четвёртом опросе: обход обязан быть заведомо
        // длиннее задержки снятия, иначе проверка утверждает молчание целого файла.
        let calls = Cell::new(0usize);
        let stopped = || {
            calls.set(calls.get() + 1);
            calls.get() >= 4
        };
        let data = vec![7u8; 128];
        let failure = crc32_reader(data.as_slice(), 1, &stopped).expect_err("чтение не снялось");
        assert!(matches!(failure, RowFailure::Cancelled));
        assert!(calls.get() < 128, "снятие опоздало на весь файл");
    }

    #[test]
    fn crc32_of_a_missing_file_is_a_missing_verdict_not_an_error() {
        let root = sandbox("checksums-missing");
        let failure = crc32_file(&root.join("net-takogo.txt"), &never())
            .expect_err("отсутствующий файл не может дать отпечаток");
        assert!(matches!(failure, RowFailure::Missing));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn unsupported_algorithm_refuses_before_any_disk_read() {
        let problem = entry_refusal(&entry("/tmp/a.txt", "a.txt", "00000000", "blake3"))
            .expect("неизвестный метод обязан отказаться");
        assert!(problem.contains("blake3"), "{problem}");
    }

    #[test]
    fn digest_must_match_the_algorithm_in_length_and_alphabet() {
        assert!(entry_refusal(&entry("/tmp/a.txt", "a.txt", "00000000", "md5")).is_some());
        assert!(
            entry_refusal(&entry("/tmp/a.txt", "a.txt", &"z".repeat(32), "md5")).is_some(),
            "не шестнадцатеричные знаки обязаны отказывать"
        );
        assert!(entry_refusal(&entry("  ", "a.txt", "cbf43926", "crc32")).is_some());
        assert!(entry_refusal(&entry("/tmp/a.txt", "a.txt", "cbf43926", "crc32")).is_none());
        assert!(entry_refusal(&entry("/tmp/a.txt", "a.txt", &"0".repeat(128), "sha512")).is_none());
    }

    #[test]
    fn empty_and_oversized_lists_refuse_with_text() {
        assert!(verify_refusal(&[]).is_some());
        let big = vec![entry("/tmp/a.txt", "a.txt", "00000000", "crc32"); VERIFY_MAX_ENTRIES + 1];
        let refusal = verify_refusal(&big).expect("список сверх потолка обязан отказаться");
        assert!(refusal.contains("длиннее"), "{refusal}");
        let edge = vec![entry("/tmp/a.txt", "a.txt", "00000000", "crc32"); VERIFY_MAX_ENTRIES];
        assert!(verify_refusal(&edge).is_none(), "потолок включительно сверяется");
    }

    #[test]
    fn verify_keeps_list_order_and_publishes_one_event_per_entry() {
        let root = sandbox("checksums-order");
        let first = root.join("one.bin");
        let second = root.join("two.bin");
        fs::write(&first, b"123456789").expect("объект сверки не создан");
        fs::write(&second, b"abc").expect("объект сверки не создан");
        let entries = vec![
            entry(&first.to_string_lossy(), "one.bin", "cbf43926", "crc32"),
            entry(&second.to_string_lossy(), "two.bin", "352441c2", "crc32"),
        ];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &never(), |event| events.push(event));
        assert_eq!(outcome.rows.len(), 2);
        assert_eq!(events.len(), 2, "объект без события остался бы в диалоге незакрытым");
        assert_eq!(events[0].index, 0);
        assert_eq!(events[0].remaining, 1);
        assert_eq!(events[1].index, 1);
        assert_eq!(events[1].remaining, 0);
        assert_eq!(
            outcome
                .rows
                .iter()
                .map(|row| row.name.as_str())
                .collect::<Vec<_>>(),
            ["one.bin", "two.bin"]
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_matching_crc32_closes_the_row_as_ok() {
        let root = sandbox("checksums-ok");
        let file = root.join("a.bin");
        fs::write(&file, b"123456789").expect("объект сверки не создан");
        let entries = vec![entry(&file.to_string_lossy(), "a.bin", "CBF43926", "crc32")];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &never(), |event| events.push(event));
        assert_eq!(outcome.ok, 1, "регистр отпечатка из списка не ломает сверку");
        assert_eq!(outcome.rows[0].state, Verdict::Ok);
        assert_eq!(outcome.rows[0].expected, "cbf43926");
        assert_eq!(outcome.rows[0].actual, None);
        assert_eq!(outcome.rows[0].error, None);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_mismatch_keeps_the_computed_digest_in_the_row() {
        let root = sandbox("checksums-fail");
        let file = root.join("a.bin");
        fs::write(&file, b"123456789").expect("объект сверки не создан");
        let entries = vec![entry(&file.to_string_lossy(), "a.bin", "00000000", "crc32")];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &never(), |event| events.push(event));
        assert_eq!(outcome.failed, 1);
        assert_eq!(outcome.rows[0].state, Verdict::Fail);
        assert_eq!(outcome.rows[0].actual.as_deref(), Some("cbf43926"));
        assert_eq!(events[0].row.actual.as_deref(), Some("cbf43926"));
        assert_eq!(outcome.rows[0].error, None);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_absent_object_is_reported_missing_and_still_streams() {
        let root = sandbox("checksums-absent");
        let entries = vec![entry(
            &root.join("net.txt").to_string_lossy(),
            "net.txt",
            "00000000",
            "crc32",
        )];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &never(), |event| events.push(event));
        assert_eq!(outcome.missing, 1);
        assert_eq!(outcome.rows[0].state, Verdict::Missing);
        assert_eq!(outcome.rows[0].error, None, "отсутствие не ошибка чтения");
        assert_eq!(events.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_missing_object_with_an_external_tool_is_missing_not_refused() {
        // Метод внешней утилиты: отсутствующий объект обязан быть вердиктом «нет на
        // диске» до запуска утилиты. Без проверки метаданных пользователь читал бы
        // «не совпало» или отказ утилиты там, где файла никогда не было.
        let root = sandbox("checksums-absent-tool");
        let entries = vec![entry(
            &root.join("net.md5").to_string_lossy(),
            "net.md5",
            &"0".repeat(32),
            "md5",
        )];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &never(), |event| events.push(event));
        assert_eq!(outcome.missing, 1, "отсутствие названо отказом утилиты");
        assert_eq!(outcome.rows[0].state, Verdict::Missing);
        assert_eq!(outcome.rows[0].error, None, "у отсутствия нет текста отказа");
        assert_eq!(events.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_bad_method_and_short_digest_are_errors_not_mismatches() {
        let root = sandbox("checksums-refusal");
        let file = root.join("a.bin");
        fs::write(&file, b"123456789").expect("объект сверки не создан");
        let entries = vec![
            entry(&file.to_string_lossy(), "a.bin", "cbf43926", "blake3"),
            entry(&file.to_string_lossy(), "a.bin", "00", "md5"),
        ];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &never(), |event| events.push(event));
        assert_eq!(outcome.errored, 2);
        assert_eq!(outcome.failed, 0, "несчитаемый метод — не расхождение");
        assert!(outcome.rows[0]
            .error
            .as_deref()
            .is_some_and(|text| text.contains("blake3")));
        assert!(outcome.rows[1]
            .error
            .as_deref()
            .is_some_and(|text| text.contains("не соответствует методу")));
        assert_eq!(outcome.rows[1].actual, None, "пустой отпечаток не печатается");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_stopped_before_the_first_object_reports_nothing_but_cancellation() {
        let root = sandbox("checksums-cancel");
        let file = root.join("a.bin");
        fs::write(&file, b"123456789").expect("объект сверки не создан");
        let entries = vec![entry(&file.to_string_lossy(), "a.bin", "cbf43926", "crc32")];
        let flag = AtomicBool::new(true);
        let stopped = || flag.load(Ordering::SeqCst);
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &stopped, |event| events.push(event));
        assert!(outcome.cancelled);
        assert!(outcome.rows.is_empty(), "снятая сверка не выдаёт вердиктов");
        assert!(events.is_empty());
        assert_eq!(outcome.ok, 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_cancellation_mid_read_closes_that_row_and_skips_the_rest() {
        // Снятие поднимается во время чтения первого объекта: его строка уходит в
        // ответ с причиной, а второй объект не сверяется вовсе.
        let root = sandbox("checksums-mid");
        let file = root.join("big.bin");
        fs::write(&file, vec![9u8; 8 * CRC_CHUNK]).expect("объект сверки не создан");
        let later = root.join("after.bin");
        fs::write(&later, b"abc").expect("объект сверки не создан");
        let calls = Cell::new(0usize);
        let stopped = || {
            calls.set(calls.get() + 1);
            calls.get() >= 4
        };
        let entries = vec![
            entry(&file.to_string_lossy(), "big.bin", "00000000", "crc32"),
            entry(&later.to_string_lossy(), "after.bin", "352441c2", "crc32"),
        ];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &stopped, |event| events.push(event));
        assert!(outcome.cancelled);
        assert_eq!(outcome.rows.len(), 1, "второй объект сверялся после снятия");
        assert_eq!(outcome.errored, 1);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].remaining, 1, "снятая строка обязана назвать хвост списка");
        assert!(outcome.rows[0]
            .error
            .as_deref()
            .is_some_and(|text| text.contains("снята")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_cancellation_inside_the_last_object_still_names_cancellation() {
        // Снятие поднимается на последнем объекте: цикл не доходит до стража сверху, и
        // признак приходит только из строки. Без него журнал написал бы «сверено»
        // посреди отменённого чтения — единственный наблюдаемый след этой ветки.
        let root = sandbox("checksums-last");
        let file = root.join("big.bin");
        fs::write(&file, vec![9u8; 4 * CRC_CHUNK]).expect("объект сверки не создан");
        let calls = Cell::new(0usize);
        let stopped = || {
            calls.set(calls.get() + 1);
            calls.get() >= 3
        };
        let entries = vec![entry(&file.to_string_lossy(), "big.bin", "00000000", "crc32")];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &stopped, |event| events.push(event));
        assert!(outcome.cancelled, "снятие внутри последнего объекта не видно в итоге");
        assert_eq!(outcome.rows.len(), 1);
        assert_eq!(outcome.errored, 1, "снятая строка остаётся отказом с причиной");
        assert_eq!(events[0].remaining, 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_wire_names_are_camel_case() {
        let root = sandbox("checksums-wire");
        let file = root.join("a.bin");
        fs::write(&file, b"123456789").expect("объект сверки не создан");
        let entries = vec![entry(&file.to_string_lossy(), "a.bin", "cbf43926", "crc32")];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &never(), |event| events.push(event));
        let row = serde_json::to_value(&events[0].row).expect("строка сериализуется");
        for key in ["path", "name", "algorithm", "expected", "actual", "state", "error"] {
            assert!(row.get(key).is_some(), "в строке нет поля {key}: {row}");
        }
        assert_eq!(row["state"], serde_json::json!("ok"));
        let event = serde_json::to_value(&events[0]).expect("событие сериализуется");
        for key in ["requestId", "row", "index", "remaining"] {
            assert!(event.get(key).is_some(), "в событии нет поля {key}: {event}");
        }
        let closed = serde_json::to_value(&outcome).expect("итог сериализуется");
        for key in [
            "requestId",
            "rows",
            "ok",
            "failed",
            "missing",
            "errored",
            "cancelled",
        ] {
            assert!(closed.get(key).is_some(), "в итоге нет поля {key}: {closed}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn md5_of_a_real_file_comes_from_the_platform_tool() {
        // Значение известно заранее: сверка с утилитой площадки обязана совпасть с
        // эталоном, а не с тем, что вернула бы другая ветка `platform::plan`.
        let root = sandbox("checksums-md5");
        let file = root.join("empty.bin");
        fs::write(&file, b"").expect("объект сверки не создан");
        assert_eq!(
            crc32_file(&file, &never()).expect("пустой файл читается"),
            0,
            "CRC32 пустого объекта обязан быть нулём"
        );
        let digest = tool_digest(&file.to_string_lossy(), "md5").expect("утилита площадки ответила");
        assert_eq!(digest, "d41d8cd98f00b204e9800998ecf8427e");
        let entries = vec![entry(&file.to_string_lossy(), "empty.bin", &digest, "md5")];
        let mut events = Vec::new();
        let outcome = verify_entries("verify-1", &entries, &never(), |event| events.push(event));
        assert_eq!(outcome.ok, 1);
        let _ = fs::remove_dir_all(&root);
    }

    /// Таблица методов и потолок списка живут в двух слоях: здесь константа, в
    /// `src/lib/checksums.ts` литералы. Расхождение не замечает ни сборка, ни тесты
    /// фронта — сверка просто отказывает по каждой строке, и диалог показывает
    /// «0 совпало» вместо списка. Имя потока проверяется отдельно, в `ipc_contract`.
    #[test]
    fn frontend_verify_algorithm_table_and_ceiling_match_backend() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("src-tauri лежит в корне проекта")
            .to_path_buf();
        let bridge = fs::read_to_string(root.join("src/lib/checksums.ts"))
            .expect("слой сверки читается: src/lib/checksums.ts");
        for (algorithm, length) in SUPPORTED {
            assert!(
                bridge.contains(&format!("{algorithm}: {length},")),
                "длина отпечатка {algorithm} разошлась с фронтом: в `CHECKSUM_HEX_LENGTH` нет строки \
                 `{algorithm}: {length},`"
            );
        }
        let declared = bridge
            .split("CHECKSUM_MAX_ENTRIES = ")
            .nth(1)
            .and_then(|rest| {
                rest.chars()
                    .take_while(|c| c.is_ascii_digit() || *c == '_')
                    .filter(|c| *c != '_')
                    .collect::<String>()
                    .parse::<usize>()
                    .ok()
            })
            .expect("на фронте нет разобранного потолка списка");
        assert_eq!(
            declared, VERIFY_MAX_ENTRIES,
            "потолок списка на фронте не совпадает с потолком команды"
        );
    }
}
