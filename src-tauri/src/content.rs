//! Поиск по содержимому (TC 2.6): план строится вокруг нативного обходчика ОС,
//! а не своего сканера — правило проекта требует средств ОС для файловых работ,
//! и по скорости он выигрывает: замер 05.12.2026 дал 20 000 файлов и 78 МБ за
//! 0.49 с при пике 2.1 МБ резидентной памяти.
//!
//! Форма аргументов взята из замеров на macOS (BSD grep 2.6.0-FreeBSD), и четыре
//! находки определяют дизайн:
//!
//! - регистр по-кириллически складывается только в UTF-8-локали: в `LC_ALL=C` из
//!   трёх строк (`ЗАКАТ`, `закат`, `Закат`) нашлась одна, поэтому процессу локаль
//!   задаётся явно. Там же `-w` теряет смысл: байты кириллицы не считаются
//!   «словом», и `закат` находится внутри `заката` — ложная находка вместо
//!   пропавшей;
//! - без `-I` бинарник печатает служебную строку `Binary file … matches` и
//!   возвращает код 0: разбор принимает только записи с NUL-разделителем, поэтому
//!   такая строка в находки не превращается, а `-I` убирает её из выдачи совсем;
//! - нечитаемый файл даёт код 2 при валидных находках: это частичный прогон, а не
//!   упавший поиск;
//! - маски списком через запятую читаются как одно имя файла: `--include='*.txt,
//!   *.log'` вернул код 1 и пустую выдачу, а `--exclude-dir='.git,node_modules'` —
//!   код 0 при полном обходе обеих папок. То есть молча «ничего не найдено» и молча
//!   «ничего не исключено», поэтому каждая маска уходит своим переключателем.
//!
//! Корень поиска обязан быть каноническим путём: и `-r`, и `-R` не спускаются в
//! каталог-симлинк, отданный как корень (замер 05.12.2026). Снимает это `prepare`
//! — канонизация происходит до запуска процесса, а не в панели.
//!
//! Windows-ветка (`Select-String`) собрана по описанию флагов и живого прогона не
//! видела: формат выдачи, UTF-16 и цена запуска PowerShell — #238.

use crate::platform::quiet_command;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read},
    process::{Child, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard, OnceLock,
    },
};
use tauri::{AppHandle, Emitter};

/// Событие пакета находок по содержимому: панель дописывает строки в список.
pub const CONTENT_EVENT: &str = "search://content";

/// Совпадений, после которых прогон останавливается: grep печатает строку на
/// каждое совпадение, и дерево с сорока одинаковыми строками в файле выдало бы
/// 448 919 строк выдачи (#240).
pub const MAX_CONTENT_HITS: usize = 5_000;

/// Совпадений на один файл: «первые строки» — то, что человек реально прочитает,
/// а файл с тысячами попаданий не должен вытеснить остальные находки.
pub const MAX_HITS_PER_FILE: usize = 20;

/// Находок в одном событии: столько же, сколько у поиска по именам, чтобы панель
/// получала пачку, а не по строке на каждое совпадение.
pub const CONTENT_BATCH_HITS: usize = 100;

/// Локаль запуска обходчика: `C.UTF-8` принят и BSD grep, и GNU grep, и в ней
/// `-i` честно складывает кириллицу (замер 05.12.2026).
pub const CONTENT_LOCALE: &str = "C.UTF-8";

/// Что пользователь спросил у содержимого файлов.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentQuery {
    /// Каталог поиска — сюда попадает уже канонический путь.
    pub root: String,
    /// Образец: буквальный текст при `fixed` и расширенная регулярка иначе.
    pub pattern: String,
    /// Искать буквальный текст, а не регулярку.
    #[serde(default)]
    pub fixed: bool,
    /// Учитывать регистр; по умолчанию — нет, как у донора.
    #[serde(default)]
    pub case_sensitive: bool,
    /// Только целые слова.
    #[serde(default)]
    pub whole_word: bool,
    /// Маски файлов — по одной на переключатель, список через запятую молча
    /// не находит ничего (см. находки в шапке модуля).
    #[serde(default)]
    pub include_masks: Vec<String>,
    /// Маски, которые не читаются вовсе. Отдельное поле, а не часть `include_masks`:
    /// `!` в начале glob grep считает литеральным символом имени, а не отрицанием.
    #[serde(default)]
    pub exclude_masks: Vec<String>,
    /// Каталоги-исключения, тоже по одному на переключатель.
    #[serde(default)]
    pub exclude_dirs: Vec<String>,
}

/// Находка: файл, номер строки и её текст.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentHit {
    pub path: String,
    pub line: u64,
    pub text: String,
}

/// Чем ищем на этой ОС. Выбор — по имени платформы, которое отдаёт
/// `currentPlatform()` вызывающей стороны, чтобы на ветку оставался один
/// разборщик выдачи.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContentTool {
    Grep,
    SelectString,
}

pub fn tool_for(os: &str) -> ContentTool {
    if os.eq_ignore_ascii_case("windows") {
        ContentTool::SelectString
    } else {
        ContentTool::Grep
    }
}

/// Пустой образец — не запрос: `grep -e ''` совпадает с каждой строкой и
/// выложил бы дерево целиком.
pub fn query_is_usable(query: &ContentQuery) -> bool {
    !query.pattern.is_empty() && !query.root.is_empty()
}

/// План запуска: программа и аргументы.
pub fn content_command(os: &str, query: &ContentQuery) -> (String, Vec<String>) {
    match tool_for(os) {
        ContentTool::Grep => grep_command(query),
        ContentTool::SelectString => select_string_command(query),
    }
}

fn grep_command(query: &ContentQuery) -> (String, Vec<String>) {
    let mut args = vec![
        "-r".to_string(),
        "-n".to_string(),
        "-I".to_string(),
        "--null".to_string(),
        "--line-buffered".to_string(),
        format!("--max-count={MAX_HITS_PER_FILE}"),
    ];

    if !query.case_sensitive {
        args.push("-i".to_string());
    }
    if query.whole_word {
        args.push("-w".to_string());
    }
    // Донор обещает regex, поэтому по умолчанию — расширенный синтаксис: без `-E`
    // «a|b» значил бы литеру.
    args.push(if query.fixed { "-F".to_string() } else { "-E".to_string() });

    for mask in &query.include_masks {
        args.push(format!("--include={mask}"));
    }
    for mask in &query.exclude_masks {
        args.push(format!("--exclude={mask}"));
    }
    for dir in &query.exclude_dirs {
        args.push(format!("--exclude-dir={dir}"));
    }

    // Образец после `-e`: иначе паттерн вида `--version` прочитался бы как флаг.
    args.push("-e".to_string());
    args.push(query.pattern.clone());
    args.push(query.root.clone());

    ("grep".to_string(), args)
}

/// Windows-план собран по описанию `Select-String` и не проверялся живым прогоном
/// (#238): цена запуска PowerShell, поведение с UTF-16 и то, доживёт ли NUL до
/// трубы в текстовом режиме, — открытые вопросы. Форму выдачи задаём свою:
/// `[char]0` между именем и записью, поэтому разборщик на обеих ветках один.
/// `-First` ограничивает общее число совпадений, пофайлового лимита у
/// `Select-String` нет (#240).
fn select_string_command(query: &ContentQuery) -> (String, Vec<String>) {
    let root = query.root.trim_end_matches(['\\', '/']);
    let (pattern, simple) = windows_pattern(query);
    let mut script = String::from(
        "$OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); \
         Select-String -Path ",
    );
    script.push_str(&quote(&format!(r"{root}\*")));
    script.push_str(" -Recurse");
    if query.case_sensitive {
        script.push_str(" -CaseSensitive");
    }
    if simple {
        script.push_str(" -SimpleMatch");
    }
    if !query.include_masks.is_empty() {
        let masks: Vec<String> = query.include_masks.iter().map(|m| quote(m)).collect();
        script.push_str(&format!(" -Include {}", masks.join(", ")));
    }
    if !query.exclude_masks.is_empty() {
        let masks: Vec<String> = query.exclude_masks.iter().map(|m| quote(m)).collect();
        script.push_str(&format!(" -Exclude {}", masks.join(", ")));
    }
    script.push_str(&format!(" -Pattern {} -First {}", quote(&pattern), MAX_CONTENT_HITS));
    if !query.exclude_dirs.is_empty() {
        // У Select-String нет исключения каталогов — его делает фильтр по пути.
        let tests: Vec<String> = query
            .exclude_dirs
            .iter()
            .map(|d| format!("$_.Path -like {}", quote(&format!(r"{root}\{d}\*"))))
            .collect();
        script.push_str(&format!(" | Where-Object {{ -not ({}) }}", tests.join(" -or ")));
    }
    // Форма записи как у `grep --null`: имя, NUL, `номер:текст`, перевод строки.
    script.push_str(
        " | ForEach-Object { $_.Path + [char]0 + $_.LineNumber.ToString() + ':' + $_.Line }",
    );
    script.push(';');

    (
        "powershell.exe".to_string(),
        vec![
            "-NoProfile".to_string(),
            "-NonInteractive".to_string(),
            "-Command".to_string(),
            script,
        ],
    )
}

/// Образец для `Select-String` и признак буквального режима. У обходчика нет
/// переключателя «целое слово», а `-SimpleMatch` выключает regex целиком, поэтому
/// граница вшивается в сам образец: буквальный текст экранируется по правилам .NET,
/// регулярка оборачивается в группу — без неё «a|b» означало бы «`(?<!\w)a` или
/// `b(?!\w)`». `\w` в .NET — любой символ письма и цифры любого алфавита, то есть
/// и кириллица; живая проверка флага — #238.
fn windows_pattern(query: &ContentQuery) -> (String, bool) {
    if !query.whole_word {
        return (query.pattern.clone(), query.fixed);
    }
    let core = if query.fixed {
        escape_dot_regex(&query.pattern)
    } else {
        format!("(?:{})", query.pattern)
    };
    (format!(r"(?<!\w){core}(?!\w)"), false)
}

/// То же множество символов, что у `[regex]::Escape`: они значимы в образце .NET.
/// Пробел включён, потому что экранированный пробел читается так же, а голый —
/// только в режиме игнорирования пробелов, который мы не включаем.
fn escape_dot_regex(value: &str) -> String {
    const META: &[char] = &[
        '\\', '*', '+', '?', '|', '{', '[', '(', ')', '^', '$', '.', '#', ' ',
    ];
    let mut out = String::with_capacity(value.len() + 8);
    for ch in value.chars() {
        if META.contains(&ch) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// Одинарные кавычки PowerShell не интерполируются, внутренняя кавычка
/// удваивается — единственный способ передать путь или образец с `'`.
fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// Переменные среды запуска. На Unix без явной локали `-i` теряет кириллицу; на
/// Windows локаль не нужна — там регистр складывает .NET.
pub fn content_env(os: &str) -> Vec<(String, String)> {
    match tool_for(os) {
        ContentTool::Grep => vec![("LC_ALL".to_string(), CONTENT_LOCALE.to_string())],
        ContentTool::SelectString => Vec::new(),
    }
}

/// Как читать код возврата обходчика.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContentExit {
    /// Совпадения есть.
    Matched,
    /// Прошёл всё и не нашёл — это ответ, а не ошибка.
    Empty,
    /// Часть файлов не читалась, но находки валидны.
    Partial,
    /// Инструмент не запускался или убит не нами.
    Failed,
}

pub fn classify_exit(code: Option<i32>) -> ContentExit {
    match code {
        Some(0) => ContentExit::Matched,
        Some(1) => ContentExit::Empty,
        Some(2) => ContentExit::Partial,
        _ => ContentExit::Failed,
    }
}

/// Разбор выдачи `grep -rInE --null`: после имени файла идёт NUL, затем
/// `номер:текст` и перевод строки, затем снова имя файла.
///
/// Нуль-разделитель выбран из-за имён: в пути могут быть и пробел, и `:`, и
/// перевод строки — разбор по первому двоеточию или по строке потерял бы часть
/// пути. Перевод строки заканчивает только запись, поэтому имя с переводом
/// строки переживает разбор целиком.
pub fn parse_records(raw: &[u8]) -> Vec<ContentHit> {
    let mut hits = Vec::new();
    let mut segments = raw.split(|byte| *byte == 0);
    let mut path = segments.next().unwrap_or_default();
    for segment in segments {
        let (record, rest) = match segment.iter().position(|byte| *byte == b'\n') {
            Some(index) => (&segment[..index], &segment[index + 1..]),
            None => (segment, &[][..]),
        };
        if let Some(hit) = decode_hit(path, record) {
            hits.push(hit);
        }
        path = rest;
    }
    hits
}

fn decode_hit(path: &[u8], record: &[u8]) -> Option<ContentHit> {
    let path = String::from_utf8_lossy(path).into_owned();
    if path.is_empty() {
        return None;
    }
    let record = String::from_utf8_lossy(record);
    let (line, text) = record.split_once(':')?;
    if line.is_empty() || !line.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(ContentHit {
        path,
        line: line.parse().ok()?,
        text: text.strip_suffix('\r').unwrap_or(text).to_string(),
    })
}

/// Потолок выдачи применяется здесь, а не в вызывающей стороне: иначе каждая
/// ветка (обычный поиск, поиск в уже найденном) вспоминала бы про обрезку.
pub fn cap_hits(mut hits: Vec<ContentHit>) -> (Vec<ContentHit>, bool) {
    let truncated = hits.len() > MAX_CONTENT_HITS;
    hits.truncate(MAX_CONTENT_HITS);
    (hits, truncated)
}

/// Пакеты для события: панель принимает пачку находок, а не по строке.
pub fn batch_into(records: Vec<ContentHit>) -> Vec<Vec<ContentHit>> {
    records
        .chunks(CONTENT_BATCH_HITS.max(1))
        .map(|chunk| chunk.to_vec())
        .collect()
}

/// Сколько строк stderr доживает до журнала задачи: на замусоренном дереве grep
/// пишет «Permission denied» на каждый недоступный файл, и тысяча таких строк
/// полезнее не делает. Остальное считается числом.
pub const MAX_CONTENT_NOTES: usize = 20;

/// Потолок прочитанного stderr: дальше только считаем, чтобы буфер не переполнился
/// в памяти, но обходчик не завис на записи в трубу.
pub const MAX_CONTENT_STDERR: usize = 65_536;

/// Проверка запроса до запуска процесса. Пустой образец выложил бы дерево целиком,
/// а неканонический корень обходчик прошёл бы молча: `-r` и `-R` не спускаются в
/// каталог-симлинк (замер 05.12.2026), поэтому `canonicalize` обязателен здесь, а
/// не в вызывающей стороне.
pub fn prepare(query: &ContentQuery) -> Result<ContentQuery, String> {
    if !query_is_usable(query) {
        return Err("Поиск по содержимому просит образец и каталог".to_string());
    }
    let path = fs::canonicalize(&query.root)
        .map_err(|error| format!("Каталог поиска недоступен: {}: {error}", query.root))?;
    Ok(ContentQuery {
        root: path.to_string_lossy().into_owned(),
        ..query.clone()
    })
}

/// Разбор выдачи по кускам трубы. Граница куска не совпадает с границей записи,
/// поэтому состояние живёт между вызовами: недочитанное имя или недочитанная
/// строка добираются следующим куском.
#[derive(Clone, Debug, Default)]
pub struct ContentStream {
    pending: Vec<u8>,
    path: Vec<u8>,
    have_path: bool,
}

impl ContentStream {
    pub fn new() -> Self {
        Self::default()
    }

    /// Добавляет кусок и отдаёт находки, которые в нём закрылись.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<ContentHit> {
        let mut hits = Vec::new();
        self.pending.extend_from_slice(chunk);
        loop {
            if !self.have_path {
                let Some(at) = self.pending.iter().position(|byte| *byte == 0) else {
                    break;
                };
                // Всё до первого NUL — имя файла; сам NUL в имя не входит.
                self.path = self.pending.drain(..=at).collect();
                self.path.pop();
                self.have_path = true;
                continue;
            }
            let Some(at) = self.pending.iter().position(|byte| *byte == b'\n') else {
                break;
            };
            let mut record = self.pending.drain(..=at).collect::<Vec<u8>>();
            record.pop();
            if let Some(hit) = decode_hit(&self.path, &record) {
                hits.push(hit);
            }
            self.have_path = false;
        }
        hits
    }

    /// Конец трубы: последняя запись могла прийти без перевода строки. Недочитанное
    /// имя — обрывок, а не находка: номера строки у него нет.
    pub fn finish(&mut self) -> Vec<ContentHit> {
        let mut hits = Vec::new();
        if self.have_path && !self.pending.is_empty() {
            if let Some(hit) = decode_hit(&self.path, &self.pending) {
                hits.push(hit);
            }
        }
        self.pending.clear();
        hits
    }
}

/// Что далось чтение трубы и почему оно кончилось.
#[derive(Clone, Debug, Default)]
pub struct ContentRun {
    /// Все разобранные находки: команда отдаёт список целиком, как и поиск по
    /// именам, чтобы финальное значение не зависело от того, долетели ли пакеты.
    pub hits: Vec<ContentHit>,
    /// Сколько уже ушло событиями: остаток несёт финальный пакет.
    pub sent: usize,
    pub truncated: bool,
    pub cancelled: bool,
    pub io_error: Option<String>,
}

/// Читает выдачу до конца, потолка или отмены, пачками отдавая находки в `on_batch`.
pub fn read_hits<R: BufRead>(
    reader: &mut R,
    is_cancelled: &dyn Fn() -> bool,
    on_batch: &mut dyn FnMut(Vec<ContentHit>, usize),
) -> ContentRun {
    let mut stream = ContentStream::new();
    let mut run = ContentRun::default();
    loop {
        if is_cancelled() {
            run.cancelled = true;
            break;
        }
        let (found, taken) = match reader.fill_buf() {
            Ok(chunk) if chunk.is_empty() => break,
            Ok(chunk) => (stream.push(chunk), chunk.len()),
            Err(error) => {
                run.io_error = Some(error.to_string());
                break;
            }
        };
        reader.consume(taken);
        run.hits.extend(found);
        while run.hits.len() - run.sent >= CONTENT_BATCH_HITS {
            let batch = run.hits[run.sent..run.sent + CONTENT_BATCH_HITS].to_vec();
            run.sent += CONTENT_BATCH_HITS;
            on_batch(batch, run.hits.len());
        }
        // Потолок здесь режет только работу: посчитанный список подрезает
        // единственная проверка после цикла, иначе «не больше потолка» пришлось бы
        // держать в двух местах.
        if run.hits.len() > MAX_CONTENT_HITS {
            break;
        }
    }
    run.hits.extend(stream.finish());
    if run.hits.len() > MAX_CONTENT_HITS {
        run.hits.truncate(MAX_CONTENT_HITS);
        run.truncated = true;
    }
    run
}

/// Строки stderr уходят в журнал задачи: `limit` штук, остальное — числом.
pub fn note_lines(text: &str, limit: usize) -> (Vec<String>, usize) {
    let mut notes = Vec::new();
    let mut dropped = 0;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if notes.len() < limit {
            notes.push(line.to_string());
        } else {
            dropped += 1;
        }
    }
    (notes, dropped)
}

/// Пакет находок: панель дописывает строки, не пересобирая список целиком.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentBatch {
    pub request_id: String,
    pub root: String,
    pub hits: Vec<ContentHit>,
    /// Разобрано на момент пакета: счётчик в заголовке растёт вместе с выдачей.
    pub found: usize,
    pub done: bool,
}

/// Итог прогона, который возвращает команда.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentOutcome {
    pub hits: Vec<ContentHit>,
    /// Уперлись в потолок: список неполный, и панель обязана это сказать.
    pub truncated: bool,
    /// Остановлен пользователем: находки при этом остаются показаны.
    pub cancelled: bool,
    /// Обходчик вернулся кодом 2 — часть файлов не читалась, показанное валидно,
    /// но «не найдено» на этот случай сказать нельзя.
    pub partial: bool,
    pub notes: Vec<String>,
    pub notes_dropped: usize,
}

/// Запись реестра: процесс публикуется сразу после запуска, чтобы отмена нашла его
/// до первой прочитанной строки. `Option` нужен потому, что `claim` происходит до
/// `spawn` — иначе второй такой же запрос успел бы встать рядом.
struct ActiveContent {
    child: Arc<Mutex<Option<Child>>>,
    cancelled: Arc<AtomicBool>,
}

fn running() -> &'static Mutex<HashMap<String, ActiveContent>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, ActiveContent>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn running_lock() -> MutexGuard<'static, HashMap<String, ActiveContent>> {
    running()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct ContentGuard {
    key: String,
    child: Arc<Mutex<Option<Child>>>,
    cancelled: Arc<AtomicBool>,
}

impl ContentGuard {
    fn start(key: &str) -> Option<Self> {
        let mut registry = running_lock();
        if registry.contains_key(key) {
            return None;
        }
        let entry = ActiveContent {
            child: Arc::new(Mutex::new(None)),
            cancelled: Arc::new(AtomicBool::new(false)),
        };
        registry.insert(key.to_string(), ActiveContent {
            child: Arc::clone(&entry.child),
            cancelled: Arc::clone(&entry.cancelled),
        });
        Some(Self {
            key: key.to_string(),
            child: entry.child,
            cancelled: entry.cancelled,
        })
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn child_lock(&self) -> MutexGuard<'_, Option<Child>> {
        self.child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn attach(&self, child: Child) {
        *self.child_lock() = Some(child);
    }

    fn detach(&self) -> Option<Child> {
        self.child_lock().take()
    }
}

impl Drop for ContentGuard {
    fn drop(&mut self) {
        let mut registry = running_lock();
        let ours = registry
            .get(&self.key)
            .is_some_and(|entry| Arc::ptr_eq(&entry.cancelled, &self.cancelled));
        if ours {
            registry.remove(&self.key);
        }
    }
}

/// Останавливает прогон по id: флаг поднят, процесс убит, запись из реестра снята.
pub fn cancel_content(key: &str) -> bool {
    let mut registry = running_lock();
    let Some(entry) = registry.remove(key) else {
        return false;
    };
    entry.cancelled.store(true, Ordering::SeqCst);
    if let Some(mut child) = entry
        .child
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take()
    {
        let _ = child.kill();
        // И собираем: без `wait` процесс остался бы зомби до конца работы
        // приложения, а отменённых прогонов за сеанс бывает несколько.
        let _ = child.wait();
    }
    true
}

/// Вычитывает stderr в общий буфер и не отпускает трубу: если перестать читать
/// после лимита, обходчик встанет на записи и не дождётся нас. Сохранённый текст
/// ровно по потолку: запас считается до каждого добавления, а не отсекается после.
fn drain_stderr(mut stderr: std::process::ChildStderr, sink: Arc<Mutex<String>>) {
    let mut raw = Vec::new();
    let mut buffer = [0u8; 8 * 1024];
    loop {
        match stderr.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(taken) => {
                let room = MAX_CONTENT_STDERR.saturating_sub(raw.len());
                raw.extend_from_slice(&buffer[..taken.min(room)]);
            }
        }
    }
    let mut guard = sink
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard = String::from_utf8_lossy(&raw).into_owned();
}

/// Прогон: обходчик в этом потоке, пакеты — событием, итог — значением команды.
/// Форма та же, что у поиска по именам: индикатор снимается `done` в любом случае,
/// иначе панель осталась бы в состоянии «ищем…» после отказа запуска.
fn run_content(app: &AppHandle, query: ContentQuery, request_id: String) -> Result<ContentOutcome, String> {
    let query = prepare(&query)?;
    let root = query.root.clone();
    let Some(guard) = ContentGuard::start(&request_id) else {
        return Err(format!(
            "Поиск в {root} уже выполняется: запрос {request_id} повторяется"
        ));
    };
    let emit = |hits: Vec<ContentHit>, found: usize, done: bool| {
        let _ = app.emit(
            CONTENT_EVENT,
            ContentBatch {
                request_id: request_id.clone(),
                root: root.clone(),
                hits,
                found,
                done,
            },
        );
    };
    let finish = |error: String| {
        emit(Vec::new(), 0, true);
        Err(error)
    };

    if guard.is_cancelled() {
        emit(Vec::new(), 0, true);
        return Ok(ContentOutcome {
            cancelled: true,
            ..Default::default()
        });
    }

    let os = std::env::consts::OS;
    let (program, args) = content_command(os, &query);
    let mut command = quiet_command(&program);
    command
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, value) in content_env(os) {
        command.env(key, value);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return finish(format!("Не удалось запустить {program}: {error}")),
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let notes = Arc::new(Mutex::new(String::new()));
    let stderr_thread = stderr.map(|stderr| {
        let sink = Arc::clone(&notes);
        std::thread::spawn(move || drain_stderr(stderr, sink))
    });
    let Some(stdout) = stdout else {
        let _ = child.kill();
        return finish("Обходчик не вернул выдачу".to_string());
    };
    // Публикуем процесс до чтения: отмена должна найти его раньше первой строки.
    guard.attach(child);
    let cancelled = Arc::clone(&guard.cancelled);
    let mut run = {
        let mut reader = BufReader::new(stdout);
        read_hits(
            &mut reader,
            &|| cancelled.load(Ordering::SeqCst),
            &mut |hits, found| emit(hits, found, false),
        )
    };
    let status = match guard.detach() {
        Some(mut child) => match child.wait() {
            Ok(status) => Some(status),
            Err(error) => {
                run.io_error = Some(format!("Не удалось дождаться обходчика: {error}"));
                None
            }
        },
        None => None,
    };
    // Труба закрывается вместе с процессом: join здесь не ждёт ничего нового.
    if let Some(thread) = stderr_thread {
        let _ = thread.join();
    }
    let found = run.hits.len();
    let rest = run.hits.split_off(run.sent);
    let mut hits = std::mem::take(&mut run.hits);
    hits.extend(rest.iter().cloned());
    let stderr_text = std::mem::take(
        &mut *notes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
    );
    let (notes, notes_dropped) = note_lines(&stderr_text, MAX_CONTENT_NOTES);
    let outcome = ContentOutcome {
        hits,
        truncated: run.truncated,
        cancelled: run.cancelled,
        partial: classify_exit(status.and_then(|status| status.code())) == ContentExit::Partial,
        notes,
        notes_dropped,
    };
    // Финальный пакет идёт и при ошибке чтения: панель ждёт `done` в любом случае.
    emit(rest, found, true);
    if let Some(error) = run.io_error {
        return Err(format!("Поиск прерван: {error}"));
    }
    Ok(outcome)
}

/// Поиск по содержимому дерева: нативным обходчиком ОС, с отменой по id запроса.
#[tauri::command]
pub async fn search_in_content(
    app: AppHandle,
    query: ContentQuery,
    request_id: String,
) -> Result<ContentOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || run_content(&app, query, request_id))
        .await
        .map_err(|error| format!("Поиск прерван: {error}"))?
}

/// Отмена прогона по id: `false` — такого запроса в реестре уже нет, и это не
/// ошибка отмены.
#[tauri::command]
pub fn cancel_content_search(request_id: String) -> bool {
    cancel_content(&request_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn query(pattern: &str) -> ContentQuery {
        ContentQuery {
            root: "/tmp/дерево".to_string(),
            pattern: pattern.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn the_plan_always_skips_binaries_and_keeps_line_numbers() {
        let (_, args) = content_command("macos", &query("закат"));
        assert!(args.iter().any(|a| a == "-I"), "бинарники не отключены: {args:?}");
        assert!(args.iter().any(|a| a == "-n"), "нет номеров строк: {args:?}");
        assert!(args.iter().any(|a| a == "-r"), "нет рекурсии: {args:?}");
        assert!(args.iter().any(|a| a == "--null"), "нет нуль-разделителя: {args:?}");
        assert!(
            args.iter().any(|a| a == "--line-buffered"),
            "выдача пришла бы одним блоком: {args:?}"
        );
        assert!(
            args.iter().any(|a| a == "--max-count=20"),
            "файл не ограничен по совпадениям: {args:?}"
        );
    }

    #[test]
    fn cyrillic_case_folding_needs_a_utf8_locale() {
        // Значение важнее самого факта: в `C` из `ЗАКАТ`/`закат`/`Закат`
        // находилась одна строка из трёх, поэтому потолок — именно UTF-8-локаль.
        assert_eq!(CONTENT_LOCALE, "C.UTF-8");
        assert_eq!(content_env("linux"), vec![("LC_ALL".to_string(), CONTENT_LOCALE.to_string())]);
        assert_eq!(content_env("macos"), content_env("linux"));
        assert!(content_env("windows").is_empty(), "Windows-локаль не нужна");
    }

    #[test]
    fn each_mask_becomes_its_own_include_switch() {
        let mut q = query("закат");
        q.include_masks = vec!["*.txt".to_string(), "*.log".to_string()];
        let (_, args) = content_command("macos", &q);
        let includes: Vec<&str> =
            args.iter().map(String::as_str).filter(|a| a.starts_with("--include=")).collect();
        assert_eq!(includes, vec!["--include=*.txt", "--include=*.log"]);
    }

    #[test]
    fn excluded_dirs_get_their_own_switch() {
        let mut q = query("закат");
        q.exclude_dirs = vec![".git".to_string(), "node_modules".to_string()];
        let (_, args) = content_command("macos", &q);
        assert!(args.iter().any(|a| a == "--exclude-dir=.git"), "{args:?}");
        assert!(args.iter().any(|a| a == "--exclude-dir=node_modules"), "{args:?}");
    }

    #[test]
    fn excluded_masks_get_their_own_switch_and_stay_out_of_include() {
        let mut q = query("закат");
        q.include_masks = vec!["*.log".to_string()];
        q.exclude_masks = vec!["*.tmp".to_string(), "minified.js".to_string()];
        let (_, args) = content_command("macos", &q);
        assert!(args.iter().any(|a| a == "--exclude=*.tmp"), "{args:?}");
        assert!(args.iter().any(|a| a == "--exclude=minified.js"), "{args:?}");
        // `!` — не часть маски: grep прочитал бы её как литеру имени файла.
        assert!(!args.iter().any(|a| a.contains('!')), "{args:?}");
        assert_eq!(args.iter().filter(|a| a.starts_with("--include=")).count(), 1);
    }

    #[test]
    fn windows_excludes_masks_by_the_same_list() {
        let mut q = query("закат");
        q.exclude_masks = vec!["*.tmp".to_string(), "*.min.js".to_string()];
        let (_, args) = content_command("windows", &q);
        let script = args.last().unwrap();
        assert!(
            script.contains("-Exclude '*.tmp', '*.min.js'"),
            "список исключений потерян: {script}"
        );
    }

    #[test]
    fn whole_word_on_windows_is_built_into_the_pattern() {
        let mut q = query("закат");
        q.fixed = true;
        q.whole_word = true;
        let (_, args) = content_command("windows", &q);
        let script = args.last().unwrap();
        assert!(
            script.contains(r"-Pattern '(?<!\w)закат(?!\w)'"),
            "граница слова потеряна: {script}"
        );
        // `-SimpleMatch` запретил бы regex, и граница стала бы буквальным текстом.
        assert!(!script.contains("-SimpleMatch"), "буквальный режим ломает границу: {script}");
    }

    #[test]
    fn a_literal_with_metacharacters_is_escaped_for_the_boundary() {
        let mut q = query("a.b+c");
        q.fixed = true;
        q.whole_word = true;
        let (pattern, simple) = windows_pattern(&q);
        assert_eq!(pattern, r"(?<!\w)a\.b\+c(?!\w)");
        assert!(!simple);

        // Обратная косая черта обязана удваиваться: без этого `C:\tmp` дал бы
        // `\t` — табуляцию вместо пути. Двоеточие при этом остаётся как есть:
        // значимым оно бывает только в начале конструкции, а не в тексте.
        let mut q = query(r"C:\tmp");
        q.fixed = true;
        q.whole_word = true;
        assert_eq!(windows_pattern(&q).0, r"(?<!\w)C:\\tmp(?!\w)");
    }

    #[test]
    fn a_regex_alternation_keeps_the_boundary_over_the_whole_choice() {
        let mut q = query("a|b");
        q.whole_word = true;
        let (pattern, _) = windows_pattern(&q);
        assert_eq!(pattern, r"(?<!\w)(?:a|b)(?!\w)");
    }

    #[test]
    fn without_the_word_flag_the_pattern_and_literal_mode_survive() {
        let mut q = query("a|b");
        q.fixed = true;
        let (pattern, simple) = windows_pattern(&q);
        assert_eq!(pattern, "a|b", "без флага образец трогать нельзя");
        assert!(simple);

        let (pattern, simple) = windows_pattern(&query("a|b"));
        assert_eq!(pattern, "a|b");
        assert!(!simple, "регулярка ушла в буквальный режим");
    }

    #[test]
    fn regex_is_the_default_and_fixed_strings_ask_for_F() {
        let (_, args) = content_command("macos", &query("a|b"));
        assert!(args.iter().any(|a| a == "-E"), "regex не включена: {args:?}");
        assert!(!args.iter().any(|a| a == "-F"));

        let mut q = query("a|b");
        q.fixed = true;
        let (_, args) = content_command("macos", &q);
        assert!(args.iter().any(|a| a == "-F"), "буквальный режим не включён: {args:?}");
        assert!(!args.iter().any(|a| a == "-E"));
    }

    #[test]
    fn case_and_word_switches_follow_the_query() {
        let (_, args) = content_command("macos", &query("закат"));
        assert!(args.iter().any(|a| a == "-i"), "регистр не игнорируется: {args:?}");
        assert!(!args.iter().any(|a| a == "-w"));

        let mut q = query("закат");
        q.case_sensitive = true;
        q.whole_word = true;
        let (_, args) = content_command("macos", &q);
        assert!(!args.iter().any(|a| a == "-i"), "регистр всё ещё игнорируется: {args:?}");
        assert!(args.iter().any(|a| a == "-w"), "целые слова не включены: {args:?}");
    }

    #[test]
    fn a_pattern_starting_with_a_dash_cannot_become_a_switch() {
        let (_, args) = content_command("macos", &query("--version"));
        let e = args.iter().position(|a| a == "-e").expect("образец без -e");
        assert_eq!(args[e + 1], "--version", "образец уехал не туда: {args:?}");
        assert_eq!(args.last().map(String::as_str), Some("/tmp/дерево"), "корень не в конце");
    }

    #[test]
    fn records_split_on_the_null_after_the_path() {
        let raw = "/tmp/a.txt\012:закат\n/tmp/b c.txt\03:рассвет\n".as_bytes();
        let hits = parse_records(raw);
        assert_eq!(
            hits,
            vec![
                ContentHit {
                    path: "/tmp/a.txt".to_string(),
                    line: 12,
                    text: "закат".to_string()
                },
                ContentHit {
                    path: "/tmp/b c.txt".to_string(),
                    line: 3,
                    text: "рассвет".to_string()
                },
            ]
        );
    }

    #[test]
    fn a_path_with_a_colon_stays_one_path() {
        let hits = parse_records("/tmp/д:ат/ф.txt\07:текст\n".as_bytes());
        assert_eq!(hits.len(), 1, "путь развалился: {hits:?}");
        assert_eq!(hits[0].path, "/tmp/д:ат/ф.txt");
        assert_eq!(hits[0].line, 7);
        assert_eq!(hits[0].text, "текст");
    }

    #[test]
    fn a_name_with_a_newline_survives_and_an_empty_path_does_not() {
        // NUL заканчивает имя, перевод строки — только запись: путь с переводом
        // строки не рассыпается на два файла.
        let hits = parse_records("/tmp/две\nстроки.txt\04:закат\n".as_bytes());
        assert_eq!(hits.len(), 1, "имя с переводом строки потеряно: {hits:?}");
        assert_eq!(hits[0].path, "/tmp/две\nстроки.txt");
        assert_eq!(hits[0].line, 4);

        // Обрывок без имени — не находка: в потоке такое бывает на границе пакета.
        assert!(parse_records("\04:закат\n".as_bytes()).is_empty(), "пустой путь стал находкой");
    }

    #[test]
    fn a_record_without_its_final_newline_is_still_read() {
        let hits = parse_records("/tmp/a.txt\04:закат".as_bytes());
        assert_eq!(hits.len(), 1, "последняя запись без перевода потеряна: {hits:?}");
        assert_eq!(hits[0].text, "закат");
    }

    #[test]
    fn a_segment_with_two_records_yields_the_first_one_only() {
        // Обрезанный поток: чтение идёт сверху вниз, запись заканчивается ПЕРВЫМ
        // переводом строки. Если брать последний, две находки склеятся в одну с
        // текстом «x\n2:y».
        let hits = parse_records("/tmp/a.txt\01:x\n2:y\n".as_bytes());
        assert_eq!(
            hits.iter().map(|h| (h.line, h.text.as_str())).collect::<Vec<_>>(),
            vec![(1, "x")],
            "записи склеились: {hits:?}"
        );
    }

    #[test]
    fn a_record_without_a_line_number_is_dropped_not_guessed() {
        let hits = parse_records("/tmp/a.txt\0строка:закат\n/tmp/b.txt\04:ok\n".as_bytes());
        assert_eq!(hits.len(), 1, "мусорный номер строки стал находкой: {hits:?}");
        assert_eq!(hits[0].path, "/tmp/b.txt");
    }

    #[test]
    fn a_hit_line_keeps_everything_after_the_first_colon() {
        let hits = parse_records("/tmp/a.txt\04:время: 12:30 закат\r\n".as_bytes());
        assert_eq!(hits[0].text, "время: 12:30 закат", "{hits:?}");
    }

    #[test]
    fn non_utf8_bytes_survive_as_lossy_instead_of_dropping_the_hit() {
        let raw = [b"/tmp/".to_vec(), vec![0xFFu8, 0xFE], b".txt\01:x\n".to_vec()].concat();
        let hits = parse_records(&raw);
        assert_eq!(hits.len(), 1, "не-UTF-8 имя потеряло находку: {hits:?}");

        // Строка в чужой кодировке (CP1251 в дереве UTF-8) — тоже находка:
        // человек увидит номер строки и путь, а не пустой список.
        let mut raw = b"/tmp/a.txt\04:".to_vec();
        raw.extend_from_slice(&[0xFEu8, 0xFF, b'\n']);
        let hits = parse_records(&raw);
        assert_eq!(hits.len(), 1, "не-UTF-8 строка потеряла находку: {hits:?}");
        assert_eq!(hits[0].line, 4);
    }

    #[test]
    fn exit_two_reads_as_a_partial_run_and_one_as_an_answer() {
        assert_eq!(classify_exit(Some(0)), ContentExit::Matched);
        assert_eq!(classify_exit(Some(1)), ContentExit::Empty);
        assert_eq!(classify_exit(Some(2)), ContentExit::Partial);
        assert_eq!(classify_exit(None), ContentExit::Failed);
        assert_eq!(classify_exit(Some(-1)), ContentExit::Failed);
    }

    #[test]
    fn the_hit_cap_says_that_it_cut() {
        let hits: Vec<ContentHit> = (0..=MAX_CONTENT_HITS)
            .map(|i| ContentHit { path: "a".to_string(), line: i as u64, text: String::new() })
            .collect();
        let (kept, truncated) = cap_hits(hits);
        assert_eq!(kept.len(), MAX_CONTENT_HITS);
        assert!(truncated, "подрезка не помечена");

        // Ровно потолок — не подрезка: флаг врёт, и панель покажет лишнее.
        let at_limit: Vec<ContentHit> = (0..MAX_CONTENT_HITS)
            .map(|i| ContentHit { path: "a".to_string(), line: i as u64, text: String::new() })
            .collect();
        let (kept, truncated) = cap_hits(at_limit);
        assert_eq!(kept.len(), MAX_CONTENT_HITS);
        assert!(!truncated, "потолок без превышения помечен как подрезка");

        let (kept, truncated) = cap_hits(Vec::new());
        assert!(kept.is_empty() && !truncated);
    }

    #[test]
    fn batches_keep_the_panel_payload_small() {
        let hits: Vec<ContentHit> = (0..250)
            .map(|i| ContentHit { path: "a".to_string(), line: i, text: String::new() })
            .collect();
        let batches = batch_into(hits);
        assert_eq!(batches.len(), 3);
        assert_eq!(batches[0].len(), CONTENT_BATCH_HITS);
        assert_eq!(batches[2].len(), 50);
        assert!(batch_into(Vec::new()).is_empty());
    }

    #[test]
    fn an_empty_pattern_is_not_a_request() {
        assert!(!query_is_usable(&query("")));
        let empty_root =
            ContentQuery { root: String::new(), pattern: "закат".to_string(), ..Default::default() };
        assert!(!query_is_usable(&empty_root));
        assert!(query_is_usable(&query("закат")));
    }

    #[test]
    fn windows_plan_names_the_native_tool_and_escapes_the_pattern() {
        let mut q = ContentQuery {
            pattern: "a'b".to_string(),
            root: "D:\\документы".to_string(),
            case_sensitive: true,
            include_masks: vec!["*.txt".to_string(), "*.log".to_string()],
            exclude_dirs: vec![".git".to_string()],
            ..Default::default()
        };
        let (program, args) = content_command("windows", &q);
        assert_eq!(program, "powershell.exe");
        assert!(args.iter().any(|a| a == "-NoProfile"), "PowerShell грузит профиль: {args:?}");
        let script = args.last().expect("скрипт PowerShell").clone();
        assert!(script.contains("-Recurse"), "обход дерева потерян: {script}");
        // Одна форма выдачи на обеих ветках: имя, NUL, «номер:текст».
        assert!(script.contains("[char]0"), "форма записи не общая: {script}");
        assert!(
            script.contains("$_.LineNumber.ToString() + ':' + $_.Line"),
            "номер строки не выводится: {script}"
        );
        assert!(script.contains("-CaseSensitive"), "{script}");
        assert!(script.contains("-Include '*.txt', '*.log'"), "массив масок склеен: {script}");
        assert!(script.contains("-not"), "исключение каталога потеряно: {script}");
        assert!(script.contains(r#"-Pattern 'a''b'"#), "кавычка образца не удвоена: {script}");
        assert!(script.contains(r"'D:\документы\*'"), "корень без маски: {script}");

        // Слэш на конце корня дал бы `\\*` — маска перестала бы что-либо значит.
        q.root = "D:\\документы\\".to_string();
        let (_, args) = content_command("windows", &q);
        assert!(
            args.last().unwrap().contains(r"'D:\документы\*'"),
            "хвостовой слэш не снят: {}",
            args.last().unwrap()
        );

        q.fixed = true;
        let (_, args) = content_command("windows", &q);
        assert!(args.last().unwrap().contains("-SimpleMatch"), "буквальный режим потерян");
    }

    fn records(count: usize) -> Vec<u8> {
        let mut raw = Vec::new();
        for index in 0..count {
            raw.extend_from_slice(format!("/tmp/файл{index:05}.txt\0{}:закат\n", index + 1).as_bytes());
        }
        raw
    }

    #[test]
    fn the_stream_rebuilds_records_at_any_chunk_size() {
        let raw = records(40);
        let whole = parse_records(&raw);
        assert_eq!(whole.len(), 40);
        // Тот же поток по байту и по семь байт: граница куска не имеет права
        // менять выдачу.
        for size in [1usize, 7, 4096] {
            let mut stream = ContentStream::new();
            let mut hits = Vec::new();
            for chunk in raw.chunks(size) {
                hits.extend(stream.push(chunk));
            }
            hits.extend(stream.finish());
            assert_eq!(hits, whole, "разбор по кускам по {size} байт разошёлся");
        }
    }

    #[test]
    fn the_stream_drops_an_unfinished_name_at_end_of_pipe() {
        // Обрывок имени без NUL — не находка: номера строки у него нет.
        let mut stream = ContentStream::new();
        assert!(stream.push("/tmp/неполное_имя".as_bytes()).is_empty());
        assert!(stream.finish().is_empty(), "обрывок имени стал находкой");

        // А вот последняя запись без перевода строки — находка: труба закрылась.
        let mut stream = ContentStream::new();
        assert!(stream.push("/tmp/a.txt\04:закат".as_bytes()).is_empty());
        let tail = stream.finish();
        assert_eq!(tail.len(), 1, "последняя запись потеряна: {tail:?}");
        assert_eq!(tail[0].line, 4);
    }

    #[test]
    fn the_reader_batches_and_leaves_the_tail_for_the_done_packet() {
        let mut cursor = std::io::Cursor::new(records(250));
        let mut seen = Vec::new();
        let run = read_hits(&mut cursor, &|| false, &mut |hits, found| {
            seen.push((hits.len(), found));
        });
        // `found` — сколько разобрано на момент пакета, а не сколько уже ушло:
        // одна порция читателя закрывает несколько пакетов сразу, и счётчик в
        // заголовке панели обязан опережать строки, а не отставать от них.
        assert_eq!(seen, vec![(100, 250), (100, 250)], "пакеты разбились неверно");
        assert_eq!(run.hits.len(), 250);
        assert_eq!(run.sent, 200);
        assert_eq!(run.hits[run.sent..].len(), 50, "хвост ушёл раньше финального пакета");
        assert!(!run.truncated && !run.cancelled && run.io_error.is_none());
    }

    #[test]
    fn the_reader_stops_at_the_ceiling_and_says_so() {
        let mut cursor = std::io::Cursor::new(records(MAX_CONTENT_HITS + 40));
        let mut seen = Vec::new();
        let run = read_hits(&mut cursor, &|| false, &mut |hits, _found| {
            seen.push(hits.len());
        });
        assert_eq!(run.hits.len(), MAX_CONTENT_HITS, "потолок не применён");
        assert!(run.truncated, "подрезка не помечена");
        assert!(seen.iter().all(|size| *size == CONTENT_BATCH_HITS));
    }

    #[test]
    fn a_cancelled_run_keeps_what_was_already_read() {
        // Больше буфера читателя, чтобы проверка отмены случилась не однажды.
        let mut cursor = std::io::Cursor::new(records(600));
        let checks = std::sync::atomic::AtomicUsize::new(0);
        let run = read_hits(
            &mut cursor,
            // Флаг поднят после первой же порции: читатель обязан остановиться,
            // сохранив прочитанное.
            &|| checks.fetch_add(1, Ordering::SeqCst) > 0,
            &mut |_hits, _found| {},
        );
        assert!(run.cancelled, "флаг отмены проигнорирован");
        assert!(run.hits.len() >= 100, "отмена выбросила прочитанное: {}", run.hits.len());
        assert!(!run.truncated, "отмена записана как подрезка");
    }

    #[test]
    fn note_lines_caps_the_journal_and_counts_the_rest() {
        // Пробелы и `\r` в журнале задачи не нужны: строки идут в ленту шага.
        let text = "  grep: нет доступа: Permission denied  \n\ngrep: ещё: Input/output error\r\n\tgrep: ещё раз: denied\n";
        let (notes, dropped) = note_lines(text, MAX_CONTENT_NOTES);
        assert_eq!(
            notes,
            vec![
                "grep: нет доступа: Permission denied".to_string(),
                "grep: ещё: Input/output error".to_string(),
                "grep: ещё раз: denied".to_string(),
            ],
            "пустая строка или пробелы попали в журнал: {notes:?}"
        );
        assert_eq!(dropped, 0);

        let many: String = (0..(MAX_CONTENT_NOTES + 5))
            .map(|i| format!("grep: файл{i}: Permission denied\n"))
            .collect();
        let (notes, dropped) = note_lines(&many, MAX_CONTENT_NOTES);
        assert_eq!(notes.len(), MAX_CONTENT_NOTES, "лимит заметок не соблюдён");
        assert_eq!(dropped, 5, "сброшенные строки не посчитаны");
    }

    #[test]
    fn prepare_refuses_an_empty_query_and_an_unreachable_directory() {
        assert!(prepare(&query("")).is_err(), "пустой образец прошёл проверку");
        let missing = ContentQuery {
            root: "/tmp/такого-каталога-нет-у-filer".to_string(),
            pattern: "закат".to_string(),
            ..Default::default()
        };
        let error = prepare(&missing).expect_err("несуществующий каталог принят");
        assert!(error.contains("Каталог поиска недоступен"), "{error}");
        assert!(error.contains(missing.root.as_str()), "ошибка молчит о пути: {error}");
    }

    /// Пустой образец на живом каталоге — тоже отказ: без проверки `prepare`
    /// ушёл бы канонизировать путь и выложил бы всё дерево.
    #[test]
    fn an_empty_pattern_is_refused_before_the_directory_is_touched() {
        let dir = crate::test_sandbox("content-26-pattern");
        std::fs::create_dir_all(&dir).unwrap();
        let empty = ContentQuery {
            root: dir.to_string_lossy().into_owned(),
            pattern: String::new(),
            ..Default::default()
        };
        let error = prepare(&empty).expect_err("пустой образец принят");
        assert!(error.contains("образец"), "отказ объяснён не образцом: {error}");
        let no_root = ContentQuery {
            root: String::new(),
            pattern: "закат".to_string(),
            ..Default::default()
        };
        assert!(prepare(&no_root).is_err(), "пустой каталог принят");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Корень-симлинк обходчик не проходит (`-r` и `-R`), поэтому `prepare`
    /// обязан вернуть настоящий каталог. Unix-проверка: симлинки на Windows
    /// требуют прав, а ветка `Select-String` не проверялась (#238).
    #[cfg(unix)]
    #[test]
    fn prepare_replaces_a_symlinked_root_with_the_directory_itself() {
        let dir = crate::test_sandbox("content-26-root");
        std::fs::create_dir_all(&dir).unwrap();
        let link = dir.join("ссылка");
        std::os::unix::fs::symlink(&dir, &link).unwrap();

        let prepared = prepare(&ContentQuery {
            root: link.to_string_lossy().into_owned(),
            pattern: "закат".to_string(),
            ..Default::default()
        })
        .expect("симлинк-корень не принят");
        assert_eq!(
            prepared.root,
            std::fs::canonicalize(&dir).unwrap().to_string_lossy(),
            "корень поиска остался symlink'ом"
        );
        assert!(
            !prepared.root.ends_with("ссылка"),
            "в запрос ушёл путь ссылки: {}",
            prepared.root
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancel_reports_unknown_requests_without_touching_the_registry() {
        // До запуска процесса реестра нет — отмена чужого id не должна паниковать.
        assert!(!cancel_content("request-that-was-never-started"));
    }

    #[test]
    fn the_registry_holds_one_run_per_request_id() {
        let key = format!("content-guard-{}", std::process::id());
        let guard = ContentGuard::start(&key).expect("первый запрос не принят");
        assert!(ContentGuard::start(&key).is_none(), "повтор запустил второй обход");
        assert!(cancel_content(&key), "отмена не нашла запись");
        assert!(guard.is_cancelled(), "отмена не подняла флаг прогона");
        assert!(ContentGuard::start(&key).is_some(), "запись не освободилась после отмены");
        drop(guard);
        // Guard снял бы запись по key, даже если её занял другой прогон с тем же id.
        let second = ContentGuard::start(&key).expect("третий запрос не принят");
        drop(second);
        assert!(ContentGuard::start(&key).is_some(), "реестр остался занят");
    }

    #[test]
    fn a_stale_guard_leaves_the_new_run_in_the_registry() {
        let key = format!("content-guard-stale-{}", std::process::id());
        let first = ContentGuard::start(&key).expect("первый запрос не принят");
        assert!(cancel_content(&key), "отмена не нашла запись");
        let second = ContentGuard::start(&key).expect("второй запрос не принят");
        // Снятие старого guard не имеет права освобождать id, который уже занят
        // новым прогоном: иначе повторный запуск прошёл бы рядом с живым.
        drop(first);
        assert!(
            ContentGuard::start(&key).is_none(),
            "старый guard снял чужую запись реестра"
        );
        drop(second);
        let _ = cancel_content(&key);
    }

    #[test]
    fn the_ceiling_only_bites_past_itself() {
        // Ровно потолок — это полный ответ, а не подрезка: иначе панель
        // соврёт о неполноте списка.
        let mut cursor = std::io::Cursor::new(records(MAX_CONTENT_HITS));
        let run = read_hits(&mut cursor, &|| false, &mut |_hits, _found| {});
        assert_eq!(run.hits.len(), MAX_CONTENT_HITS);
        assert!(!run.truncated, "потолок помечен как подрезка");
        assert_eq!(run.sent, MAX_CONTENT_HITS, "весь список не ушёл пакетами");
    }

    /// Потолок — это ещё и остановка чтения: обходчик способен отдать сотни тысяч
    /// строк, и дочитывать их после потолка незачем (замер 05.12.2026: 448 919
    /// строк на дереве с сорока совпадениями в файле).
    #[test]
    fn the_ceiling_stops_reading_instead_of_finishing_the_pipe() {
        struct Chunked {
            data: Vec<u8>,
            pos: usize,
        }
        impl std::io::Read for Chunked {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                let take = (self.data.len() - self.pos).min(buf.len());
                buf[..take].copy_from_slice(&self.data[self.pos..self.pos + take]);
                self.pos += take;
                Ok(take)
            }
        }
        impl BufRead for Chunked {
            fn fill_buf(&mut self) -> std::io::Result<&[u8]> {
                Ok(&self.data[self.pos..(self.pos + 4096).min(self.data.len())])
            }
            fn consume(&mut self, amount: usize) {
                self.pos += amount;
            }
        }
        let mut reader = Chunked {
            data: records(MAX_CONTENT_HITS + 1200),
            pos: 0,
        };
        let run = read_hits(&mut reader, &|| false, &mut |_hits, _found| {});
        assert_eq!(run.hits.len(), MAX_CONTENT_HITS, "потолок не применён");
        assert!(run.truncated, "подрезка не помечена");
        assert!(
            reader.pos < reader.data.len(),
            "трубу дочитали до конца вместо остановки на потолке: {} из {}",
            reader.pos,
            reader.data.len()
        );
    }

    #[test]
    fn a_tail_record_past_the_ceiling_is_cut_and_counted() {
        // Последняя запись без перевода строки приходит уже после потолка: она
        // обязана быть отрезана, а прогон — помечен подрезанным.
        let mut raw = records(MAX_CONTENT_HITS);
        raw.extend_from_slice("/tmp/хвост.txt\09:закат".as_bytes());
        let mut cursor = std::io::Cursor::new(raw);
        let run = read_hits(&mut cursor, &|| false, &mut |_hits, _found| {});
        assert_eq!(run.hits.len(), MAX_CONTENT_HITS, "хвост прошёл потолок");
        assert!(run.truncated, "подрезка хвоста не помечена");
        assert!(
            run.hits.iter().all(|hit| !hit.path.ends_with("хвост.txt")),
            "хвостовая запись осталась в списке"
        );
    }

    #[test]
    fn a_broken_pipe_is_reported_and_keeps_the_rest() {
        struct OnceThenBroken {
            data: Vec<u8>,
            served: bool,
        }
        impl std::io::Read for OnceThenBroken {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                let taken = self.fill_buf()?.len().min(buf.len());
                buf[..taken].copy_from_slice(&self.data[..taken]);
                self.consume(taken);
                Ok(taken)
            }
        }
        impl BufRead for OnceThenBroken {
            fn fill_buf(&mut self) -> std::io::Result<&[u8]> {
                if self.served {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::BrokenPipe,
                        "труба порвалась",
                    ));
                }
                self.served = true;
                Ok(&self.data)
            }
            fn consume(&mut self, _amount: usize) {}
        }
        let mut reader = OnceThenBroken {
            data: records(40),
            served: false,
        };
        let run = read_hits(&mut reader, &|| false, &mut |_hits, _found| {});
        let error = run
            .io_error
            .as_deref()
            .expect("обрыв трубы не записан");
        assert!(error.contains("труба порвалась"), "{error}");
        assert_eq!(run.hits.len(), 40, "прочитанное до обрыва потеряно");
        assert!(!run.cancelled && !run.truncated, "обрыв записан иным итогом: {run:?}");
    }

    #[test]
    fn the_reader_picks_up_a_record_that_misses_its_final_newline() {
        // Труба закрывается на тексте: последней записи может не хватать перевода.
        let mut raw = records(3);
        raw.pop();
        let mut cursor = std::io::Cursor::new(raw);
        let run = read_hits(&mut cursor, &|| false, &mut |_hits, _found| {});
        assert_eq!(run.hits.len(), 3, "последняя запись потеряна: {run:?}");
        assert_eq!(run.hits[2].line, 3, "хвост разобран неверно: {:?}", run.hits[2]);
        assert_eq!(run.sent, 0, "три строки не должны уходить пакетами");
    }

    /// Отмена не только поднимает флаг: процесс убит и собран. Иначе `sleep`
    /// висел бы до конца приложения, а зомби от каждого отменённого прогона
    /// оставались бы в таблице процессов.
    #[cfg(unix)]
    #[test]
    fn a_cancelled_run_kills_and_reaps_the_child() {
        let key = format!("content-guard-kill-{}", std::process::id());
        let guard = ContentGuard::start(&key).expect("запрос не принят");
        let child = std::process::Command::new("/bin/sleep")
            .arg("30")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("sleep не запустился");
        let pid = child.id();
        guard.attach(child);
        let started = std::time::Instant::now();
        assert!(cancel_content(&key), "отмена не нашла запись");
        // Отмена убивает процесс, а не ждёт его: `sleep 30` без `kill` оставил бы
        // команду висящей на `wait`, и шаг задачи не завершился бы.
        assert!(
            started.elapsed() < std::time::Duration::from_secs(5),
            "отмена ждала окончания обходчика: {:?}",
            started.elapsed()
        );
        assert!(guard.detach().is_none(), "процесс остался после отмены");
        let probe = std::process::Command::new("ps")
            .args(["-p", &pid.to_string()])
            .output()
            .expect("ps недоступен");
        // `ps` печатает заголовок всегда: строка с pid означает живой процесс.
        let probe_text = String::from_utf8_lossy(&probe.stdout).into_owned();
        assert!(
            probe_text.lines().count() <= 1,
            "обходчик пережил отмену: {probe_text}"
        );
        drop(guard);
    }

    /// Потолок stderr ровно такой, как обещано, и труба при этом вычитана до
    /// конца: если бросить чтение на лимите, обходчик встанет на записи.
    #[cfg(unix)]
    #[test]
    fn a_long_stderr_is_capped_without_blocking_the_writer() {
        let mut child = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg("yes x | head -n 40000 >&2")
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("sh не запустился");
        let stderr = child.stderr.take().expect("нет stderr");
        let sink = Arc::new(Mutex::new(String::new()));
        let reader = {
            let sink = Arc::clone(&sink);
            std::thread::spawn(move || drain_stderr(stderr, sink))
        };
        // Без вычитывания трубы здесь был бы тупик: wait не вернулся бы.
        let status = child.wait().expect("sh не дождался");
        reader.join().expect("читатель stderr упал");
        let text = std::mem::take(
            &mut *sink
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
        );
        assert!(status.success(), "обходчик завершился ошибкой: {status:?}");
        assert_eq!(text.len(), MAX_CONTENT_STDERR, "stderr не по потолку: {}", text.len());
        assert!(
            text.starts_with("x\nx\n"),
            "сохранён не начало потока, а что-то другое: {text}"
        );
    }

    /// Живая проверка: тот же план, что строит `content_command`, реально находит
    /// кириллицу с номером строки, не теряет путь с пробелом и пропускает
    /// бинарник.
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn the_grep_plan_finds_a_real_hit_with_its_line() {
        // Песочница проекта, а не системный temp: правило тестов.
        let dir = crate::test_sandbox("content-26");
        std::fs::create_dir_all(dir.join("под папка")).unwrap();
        std::fs::write(dir.join("под папка/записки.txt"), "раз\nзакат на горе\nтри\n").unwrap();
        std::fs::write(dir.join("под папка/чужое.bin"), "\x00закат\x00".as_bytes()).unwrap();

        let root = std::fs::canonicalize(&dir).unwrap();
        let q = ContentQuery {
            root: root.to_string_lossy().into_owned(),
            pattern: "закат".to_string(),
            ..Default::default()
        };
        let (program, args) = content_command("macos", &q);
        let mut cmd = std::process::Command::new(&program);
        cmd.args(&args);
        for (key, value) in content_env("macos") {
            cmd.env(key, value);
        }
        let out = cmd.output().expect("grep не запустился");
        let hits = parse_records(&out.stdout);

        assert_eq!(
            hits.iter().map(|h| (h.line, h.text.as_str())).collect::<Vec<_>>(),
            vec![(2, "закат на горе")],
            "находка разобрана неверно: {hits:?}, stderr={}",
            String::from_utf8_lossy(&out.stderr)
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Живой прогон по маскам и целому слову: исключения имён и каталогов работают,
    /// `заката` не считается совпадением, а верхний регистр находится только потому,
    /// что локаль задана. Замер 05.12.2026 уточняет вторую половину: с `LC_ALL=C`
    /// команда не «теряет находку», а выдаёт неверную — байтовые границы слова для
    /// кириллицы исчезают, и `закат` находится внутри `заката`.
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn masks_and_the_word_flag_apply_to_a_real_run() {
        let dir = crate::test_sandbox("content-26-masks");
        std::fs::create_dir_all(dir.join("skip")).unwrap();
        std::fs::write(dir.join("а.txt"), "ЗАКАТ\nзаката нет\n").unwrap();
        std::fs::write(dir.join("б.log"), "закат\n").unwrap();
        std::fs::write(dir.join("в.tmp"), "закат\n").unwrap();
        std::fs::write(dir.join("skip/г.txt"), "закат\n").unwrap();

        let q = ContentQuery {
            root: std::fs::canonicalize(&dir).unwrap().to_string_lossy().into_owned(),
            pattern: "закат".to_string(),
            whole_word: true,
            include_masks: vec!["*.txt".to_string(), "*.log".to_string()],
            exclude_masks: vec!["*.tmp".to_string()],
            exclude_dirs: vec!["skip".to_string()],
            ..Default::default()
        };
        let (program, args) = content_command(std::env::consts::OS, &q);
        let run = |locale: &str| {
            let mut cmd = std::process::Command::new(&program);
            cmd.args(&args).stdin(std::process::Stdio::null());
            cmd.env("LC_ALL", locale);
            let out = cmd.output().expect("grep не запустился");
            let mut hits: Vec<String> = parse_records(&out.stdout)
                .into_iter()
                .map(|hit| {
                    // grep печатает путь как корень + имя: сравниваем по имени,
                    // иначе проверка зависит от того, где лежит песочница. Номер
                    // строки нужен, потому что в C-локали находится ДРУГАЯ строка.
                    let name = hit.path.rsplit(['/', '\\']).next().unwrap_or("");
                    format!("{name}:{}", hit.line)
                })
                .collect();
            hits.sort();
            hits
        };

        let with_locale = run(CONTENT_LOCALE);
        assert_eq!(
            with_locale,
            vec!["а.txt:1".to_string(), "б.log:1".to_string()],
            "маски или целое слово применены неверно"
        );
        assert_eq!(
            run("C"),
            vec!["а.txt:2".to_string(), "б.log:1".to_string()],
            "в C-локали регистр не складывается, а `-w` теряет границы: найдена строка внутри слова"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Живая труба: находки приходят кусками, закрытый на чтение файл даёт код 2 и
    /// заметку в журнал, а не пустой список. Только Unix: на Windows нет `grep`,
    /// её ветка не проверялась (#238).
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn a_real_pipe_streams_hits_and_keeps_the_denied_note() {
        use std::os::unix::fs::PermissionsExt;

        let dir = crate::test_sandbox("content-26-pipe");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("записки.txt"), "раз\nзакат на горе\n").unwrap();
        let locked = dir.join("закрыто.txt");
        std::fs::write(&locked, "закат внутри\n").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();

        let root = std::fs::canonicalize(&dir).unwrap();
        let prepared = prepare(&ContentQuery {
            root: root.to_string_lossy().into_owned(),
            pattern: "закат".to_string(),
            ..Default::default()
        })
        .unwrap();
        let (program, args) = content_command(std::env::consts::OS, &prepared);
        let mut command = std::process::Command::new(&program);
        command
            .args(&args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        for (key, value) in content_env(std::env::consts::OS) {
            command.env(key, value);
        }
        let mut child = command.spawn().expect("grep не запустился");
        let stdout = child.stdout.take().expect("нет stdout");
        let stderr = child.stderr.take().expect("нет stderr");
        let sink = Arc::new(Mutex::new(String::new()));
        let reader = {
            let sink = Arc::clone(&sink);
            std::thread::spawn(move || drain_stderr(stderr, sink))
        };
        let mut pipe = BufReader::new(stdout);
        let run = read_hits(&mut pipe, &|| false, &mut |_hits, _found| {});
        let status = child.wait().unwrap();
        reader.join().unwrap();

        let paths: Vec<&str> = run.hits.iter().map(|hit| hit.path.as_str()).collect();
        assert!(
            paths.iter().any(|path| path.ends_with("записки.txt")),
            "находка не дошла через трубу: {paths:?}"
        );
        assert_eq!(run.hits[0].line, 2, "номер строки потерялся в трубе");
        assert_eq!(run.hits[0].text, "закат на горе");
        assert!(
            !run.cancelled && !run.truncated && run.io_error.is_none(),
            "чистый прогон помечен иначе: {run:?}"
        );
        assert_eq!(
            classify_exit(status.code()),
            ContentExit::Partial,
            "код возврата читается иначе: {:?}",
            status.code()
        );
        let (notes, _dropped) = note_lines(
            &*sink
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
            MAX_CONTENT_NOTES,
        );
        assert!(
            notes.iter().any(|note| note.contains("закрыто.txt")),
            "заметка об отказе доступа потеряна: {notes:?}"
        );

        let _ = std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o600));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
