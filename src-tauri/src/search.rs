//! Рекурсивный поиск по дереву: обход живёт здесь, IPC-обёртка отдаёт пакеты
//! результатов и принимает отмену.
//!
//! Порядок — по уровням вложенности: сначала вся текущая папка, затем её
//! подпапки, затем подпапки подпапок. Так результат читаем: ближе к точке
//! поиска находятся те объекты, которые пользователь ищет чаще всего, а
//! случайный порядок глубины показал бы первым самую дальнюю ветку.

use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard, OnceLock,
    },
    time::UNIX_EPOCH,
};
use tauri::{AppHandle, Emitter};

/// Событие пакета найденного: панель дописывает его в список результатов.
pub const SEARCH_EVENT: &str = "search://results";

/// Совпадений, после которых обход останавливается: без потолка большое дерево
/// выгрузило бы в панель сотни тысяч строк.
pub const MAX_SEARCH_HITS: usize = 5_000;

/// Объектов, просмотренных до остановки: защищает от веток, где совпадений нет
/// вовсе (например, системный каталог с одним совпадением на дне).
pub const MAX_SEARCH_VISITED: usize = 200_000;

/// Дальше этого уровня вложенности не идём: ограничивает и повреждённые дерева,
/// и ссылки, ведущие вверх по иерархии.
pub const MAX_SEARCH_DEPTH: usize = 48;

/// Сколько совпадений собираем в один пакет: одно событие на находку означало
/// бы тысячи IPC-вызовов на результат, а слишком крупный пакет задерживал бы
/// первую строку на медленном диске.
pub const SEARCH_BATCH_HITS: usize = 100;

/// Интервал просмотренных объектов, по которому уходит пустой пакет только ради
/// счётчика: без него поиск по большому дереву выглядит зависшим, пока
/// совпадений нет.
pub const SEARCH_BATCH_SCANNED: usize = 2_000;

/// Что искать: файлы, каталоги или всё подряд (как до правки).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchKind {
    #[default]
    Any,
    Files,
    Dirs,
}

/// Проверка атрибута: `None` — не проверять, `Some(true)` — требуется,
/// `Some(false)` — запрещён. Три состояния, а не два списка, потому что «скрытые
/// не показывать» и «показывать только скрытые» — разные решения пользователя.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchAttributes {
    pub hidden: Option<bool>,
    /// Системный атрибут существует только в Windows. На POSIX таких объектов
    /// нет, поэтому `Some(true)` там не пропускает ни одну строку, а
    /// `Some(false)` — любую: честнее молча проигнорировать условие.
    pub system: Option<bool>,
    pub read_only: Option<bool>,
}

/// Ограничения поиска кроме имени — строка 2.5 плана TC. Пустой фильтр обязан
/// давать ровно тот же обход, что и до правки: `#[serde(default)]` позволяет
/// фронтенду прислать только то, что пользователь действительно задал.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchFilter {
    /// Границы размера — в байтах, и относятся они к файлам: у каталога нет
    /// размера-суммы, поэтому поле не отсеивает ветки.
    pub min_size: Option<u64>,
    pub max_size: Option<u64>,
    /// Границы времени правки в миллисекундах от эпохи — та же единица, что в
    /// `SearchHit::modified`, поэтому конвертировать на границе IPC не нужно.
    /// Как и размер, проверяются только у файлов.
    pub modified_after: Option<i64>,
    pub modified_before: Option<i64>,
    pub kind: SearchKind,
    /// Только пустые каталоги. Размер, дата и атрибуты при этом не проверяются:
    /// «пустой и от 1 МиБ» — недостижимое условие, а не тонкий фильтр.
    pub empty_dirs_only: bool,
    /// Маски имён каталогов, в которые не спускаемся. Проверяются по имени
    /// каталога, а не по полному пути: `node_modules` исключает ветку на любой
    /// глубине, как в Total Commander.
    pub exclude_dirs: Vec<String>,
    pub attributes: SearchAttributes,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub name: String,
    pub path: String,
    /// Каталог, с которого началась ветка: у запроса может быть несколько корней
    /// (TC 2.5), и `parent` относительно каждого свой.
    pub root: String,
    pub is_dir: bool,
    pub size: Option<u64>,
    pub modified: Option<u64>,
    pub hidden: bool,
    /// Уровень вложенности: 0 — объекты самой точки поиска.
    pub depth: usize,
    /// Каталог относительно точки поиска, разделитель — системный. Пустая
    /// строка означает саму точку поиска: по нему панель группирует строки.
    pub parent: String,
}

/// Пакет результатов одного обхода. `done` приходит последним событием, чтобы
/// панель сняла индикатор даже тогда, когда значение команды не дошло.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchBatch {
    pub request_id: String,
    /// Первый корень запроса — только для заголовка: строки несут собственный
    /// `root`, потому что корней может быть несколько.
    pub root: String,
    pub hits: Vec<SearchHit>,
    pub scanned: usize,
    pub found: usize,
    pub done: bool,
}

/// Итог обхода, который возвращает команда.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOutcome {
    pub hits: Vec<SearchHit>,
    pub scanned: usize,
    /// Остановились из-за потолка совпадений, просмотренных объектов или
    /// глубины: список неполный, и панель обязана это сказать.
    pub truncated: bool,
    pub cancelled: bool,
    /// Пропущено имён вне UTF-8. Локальный listing на таком имени роняет всю
    /// страницу, но в дереве одна запись не должна обнулять весь результат.
    pub skipped: usize,
    /// Корни, которые оказались недоступны как каталоги (смонтированный диск
    /// отвалился, путь устарел). Молча обойти их — значит показать «ничего не
    /// найдено» там, где поиск вообще не начинался.
    pub unreachable: Vec<String>,
}

/// Ключ реестра — id запроса, поэтому отдельной копии ключа в записи нет: она
/// никогда не читалась.
struct ActiveSearch {
    cancelled: Arc<AtomicBool>,
}

fn searches() -> &'static Mutex<HashMap<String, ActiveSearch>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, ActiveSearch>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn searches_lock() -> MutexGuard<'static, HashMap<String, ActiveSearch>> {
    searches()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Запись реестра на время одного обхода. Тот же контракт, что у листинга:
/// повторный запрос с тем же id не запускает второй обход, а отмена обязана
/// найти флаг, даже если диск ещё не начали читать.
struct SearchGuard {
    key: String,
    cancelled: Arc<AtomicBool>,
}

impl SearchGuard {
    fn start(key: &str) -> Option<Self> {
        let mut registry = searches_lock();
        if registry.contains_key(key) {
            return None;
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        registry.insert(
            key.to_string(),
            ActiveSearch {
                cancelled: Arc::clone(&cancelled),
            },
        );
        Some(Self {
            key: key.to_string(),
            cancelled,
        })
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

impl Drop for SearchGuard {
    fn drop(&mut self) {
        let mut registry = searches_lock();
        let ours = registry
            .get(&self.key)
            .is_some_and(|entry| Arc::ptr_eq(&entry.cancelled, &self.cancelled));
        if ours {
            registry.remove(&self.key);
        }
    }
}

/// Останавливает обход по id запроса. `true` — запись найдена и флаг поднят,
/// `false` — такого запроса в реестре уже нет.
pub fn cancel_search(key: &str) -> bool {
    let mut registry = searches_lock();
    let Some(entry) = registry.remove(key) else {
        return false;
    };
    entry.cancelled.store(true, Ordering::SeqCst);
    true
}

struct Pending {
    directory: PathBuf,
    /// Компоненты пути относительно точки поиска: по ним строится префикс
    /// строки результата, чтобы `main.rs` в `src` отличался от `main.rs` в
    /// `src-tauri/src`.
    components: Vec<String>,
    depth: usize,
    /// Корень запроса, из которого выросла ветка: у поиска их может быть
    /// несколько (TC 2.5), и `parent` относительно каждого свой.
    root: String,
}

/// Системный атрибут: в Windows — бит `0x4` (`FILE_ATTRIBUTE_SYSTEM`), на POSIX
/// такого понятия нет.
fn is_system(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x4 != 0
    }
    #[cfg(not(windows))]
    {
        let _ = metadata;
        false
    }
}

fn attribute_allows(wanted: Option<bool>, actual: bool) -> bool {
    match wanted {
        None => true,
        Some(required) => required == actual,
    }
}

/// Каталог отсекается как исключённый: маски проверяются по имени, поэтому одна
/// запись `node_modules` вырезает ветку на любой глубине.
fn dir_excluded(name: &str, excludes: &[Vec<crate::matcher::Pattern>]) -> bool {
    excludes
        .iter()
        .any(|patterns| crate::matcher::mask_matches(name, patterns))
}

/// Проходит ли объект ограничениям 2.5 кроме исключения ветки: оно проверяется
/// один раз в обходе и влияет ещё и на спуск, а не только на строку результата.
///
/// Порядок проверок — от «что это» к «какое у него содержимое»: тип, пустота
/// каталога, размер и время (только файлы), атрибуты.
fn passes_filter(
    filter: &SearchFilter,
    name: &str,
    path: &Path,
    is_dir: bool,
    metadata: Option<&fs::Metadata>,
) -> bool {
    match filter.kind {
        SearchKind::Any => {}
        // Отдельные ветки, а не guard'ы: `Files if is_dir` оставляет
        // `Files if !is_dir` необработанным.
        SearchKind::Files => {
            if is_dir {
                return false;
            }
        }
        SearchKind::Dirs => {
            if !is_dir {
                return false;
            }
        }
    }
    if filter.empty_dirs_only {
        if !is_dir {
            return false;
        }
        // Непригодный для чтения каталог — не «пустой», а «неизвестный»:
        // показывать его в списке пустых нельзя.
        return match fs::read_dir(path) {
            Ok(mut entries) => entries.next().is_none(),
            Err(_) => false,
        };
    }
    // Размер и время правки относятся к файлам: у каталога `len()` — не сумма
    // содержимого (пакетный `du` ещё не сделан), поэтому «от 1 МиБ» оставляет
    // ветки как в Total Commander, где галка «Каталоги» не зависит от поля
    // размера, а не отсеивает их как заведомо мелкие.
    if !is_dir {
        if let Some(min) = filter.min_size {
            if metadata.map_or(true, |data| data.len() < min) {
                return false;
            }
        }
        if let Some(max) = filter.max_size {
            if metadata.map_or(true, |data| data.len() > max) {
                return false;
            }
        }
        if filter.modified_after.is_some() || filter.modified_before.is_some() {
            // Без метаданных условие проверить нечем, а молча показывать строку
            // под фильтром — врать пользователю.
            let Some(millis) = metadata
                .and_then(|data| data.modified().ok())
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as i64)
            else {
                return false;
            };
            if let Some(after) = filter.modified_after {
                if millis < after {
                    return false;
                }
            }
            if let Some(before) = filter.modified_before {
                if millis > before {
                    return false;
                }
            }
        }
    }
    let attributes = &filter.attributes;
    if attributes == &SearchAttributes::default() {
        return true;
    }
    let Some(metadata) = metadata else {
        return false;
    };
    attribute_allows(attributes.hidden, crate::files::is_hidden(name, metadata))
        && attribute_allows(attributes.system, is_system(metadata))
        && attribute_allows(attributes.read_only, metadata.permissions().readonly())
}

/// Обход по уровням сразу от нескольких корней. `on_batch` получает свежие
/// совпадения и текущие счётчики: команда превращает их в события, тест —
/// проверяет по возврату. Очередь стартует всеми корнями, поэтому уровень 0 —
/// это содержимое каждого из них, а не только первого.
pub(crate) fn walk(
    roots: &[PathBuf],
    query: &str,
    show_hidden: bool,
    filter: &SearchFilter,
    is_cancelled: &dyn Fn() -> bool,
    on_batch: &mut dyn FnMut(&[SearchHit], &SearchOutcome),
) -> Result<SearchOutcome, String> {
    if roots.is_empty() {
        return Err("каталог не выбран: искать негде".to_string());
    }
    let mut outcome = SearchOutcome::default();
    let mut queue: VecDeque<Pending> = VecDeque::new();
    for root in roots {
        if root.is_dir() {
            queue.push_back(Pending {
                directory: root.to_path_buf(),
                components: Vec::new(),
                depth: 0,
                root: root.display().to_string(),
            });
        } else {
            outcome.unreachable.push(root.display().to_string());
        }
    }
    if queue.is_empty() {
        // Один недоступный корень — та же ошибка, что и раньше: панель обязана
        // услышать «каталог недоступен», а не показывать пустой список.
        return Err(format!(
            "{}: каталог недоступен для поиска",
            roots[0].display()
        ));
    }
    let patterns = crate::matcher::parse_query(query);
    let excludes: Vec<Vec<crate::matcher::Pattern>> = filter
        .exclude_dirs
        .iter()
        .map(|mask| crate::matcher::parse_query(mask))
        .collect();
    let mut fresh: Vec<SearchHit> = Vec::new();
    let mut since_batch = 0usize;

    while let Some(pending) = queue.pop_front() {
        if is_cancelled() {
            outcome.cancelled = true;
            break;
        }
        let entries = match fs::read_dir(&pending.directory) {
            Ok(entries) => entries,
            Err(_) => {
                // Каталог недоступен или исчез во время обхода. Молча пропускаем
                // ветку: уже найденное ценнее, чем ошибка на одну гонку, а
                // недоступность корня проверена выше.
                continue;
            }
        };
        let parent = pending.components.join(std::path::MAIN_SEPARATOR_STR);
        for entry in entries.flatten() {
            if is_cancelled() {
                outcome.cancelled = true;
                break;
            }
            outcome.scanned += 1;
            since_batch += 1;
            if outcome.scanned > MAX_SEARCH_VISITED {
                outcome.truncated = true;
                break;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                outcome.skipped += 1;
                continue;
            };
            let entry_path = entry.path();
            // `file_type` не идёт следом по ссылке, в отличие от `metadata`:
            // именно она решает, спускаться ли в каталог.
            let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
            let metadata = entry.metadata().ok();
            // Без метаданных остаётся только имя: точка в начале — тот же
            // признак скрытости, что и в listing'е, а Windows-атрибут проверить
            // нечем.
            let hidden = metadata
                .as_ref()
                .map_or_else(|| name.starts_with('.'), |data| crate::files::is_hidden(&name, data));
            if !show_hidden && hidden {
                continue;
            }
            // Исключение ветки работает до отбора строки: каталог из маски не
            // попадает в результат и не порождает потомков, иначе «кроме vendor»
            // нашёл бы содержимое vendor на глубине 2.
            let excluded = is_dir && dir_excluded(&name, &excludes);
            if !excluded
                && crate::matcher::matches_name(&name, &patterns)
                && passes_filter(filter, &name, &entry_path, is_dir, metadata.as_ref())
            {
                if let Some(hit) = build_hit(
                    &name,
                    &entry_path,
                    metadata.as_ref(),
                    is_dir,
                    pending.depth,
                    &parent,
                    &pending.root,
                ) {
                    outcome.hits.push(hit.clone());
                    fresh.push(hit);
                }
            }
            if is_dir && !excluded && pending.depth < MAX_SEARCH_DEPTH {
                let mut components = pending.components.clone();
                components.push(name);
                queue.push_back(Pending {
                    directory: entry_path,
                    components,
                    depth: pending.depth + 1,
                    root: pending.root.clone(),
                });
            }
            if fresh.len() >= SEARCH_BATCH_HITS || since_batch >= SEARCH_BATCH_SCANNED {
                on_batch(&fresh, &outcome);
                fresh.clear();
                since_batch = 0;
            }
            if outcome.hits.len() >= MAX_SEARCH_HITS {
                outcome.truncated = true;
                break;
            }
            if outcome.truncated {
                break;
            }
        }
        if outcome.cancelled || outcome.truncated {
            break;
        }
    }

    if !fresh.is_empty() {
        on_batch(&fresh, &outcome);
        fresh.clear();
    }
    Ok(outcome)
}

/// Одна строка результата. Метаданные могут отсутствовать (битая ссылка, гонка
/// с удалением): находка остаётся без размера и даты, иначе объект исчезал бы
/// из результатов из-за одной недоступной статистики.
fn build_hit(
    name: &str,
    path: &Path,
    metadata: Option<&fs::Metadata>,
    is_dir: bool,
    depth: usize,
    parent: &str,
    root: &str,
) -> Option<SearchHit> {
    let path = path.to_str()?.to_string();
    let mut hit = SearchHit {
        name: name.to_string(),
        path,
        root: root.to_string(),
        is_dir,
        size: None,
        modified: None,
        hidden: name.starts_with('.'),
        depth,
        parent: parent.to_string(),
    };
    if let Some(metadata) = metadata {
        hit.is_dir = metadata.is_dir();
        hit.size = (!hit.is_dir).then_some(metadata.len());
        hit.modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64);
        hit.hidden = crate::files::is_hidden(name, metadata);
    }
    Some(hit)
}

/// Точка входа команды: обход в отдельном потоке, пакеты — событием, итог —
/// значением команды. `roots` — список каталогов (TC 2.5 позволяет несколько);
/// `filter` необязателен, пустой значения достаточно для прежнего поведения.
#[tauri::command]
pub async fn search_local_directory(
    app: AppHandle,
    roots: Vec<String>,
    query: String,
    show_hidden: bool,
    request_id: String,
    filter: Option<SearchFilter>,
) -> Result<SearchOutcome, String> {
    let filter = filter.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let primary = roots.first().cloned().unwrap_or_default();
        let paths: Vec<PathBuf> = roots.iter().map(PathBuf::from).collect();
        let Some(guard) = SearchGuard::start(&request_id) else {
            return Err(format!(
                "Поиск {primary} уже выполняется: запрос {request_id} повторяется"
            ));
        };
        let mut outcome = match walk(
            &paths,
            &query,
            show_hidden,
            &filter,
            &|| guard.is_cancelled(),
            &mut |hits, progress| {
                let _ = app.emit(
                    SEARCH_EVENT,
                    SearchBatch {
                        request_id: guard.key.clone(),
                        root: primary.clone(),
                        hits: hits.to_vec(),
                        scanned: progress.scanned,
                        found: progress.hits.len(),
                        done: false,
                    },
                );
            },
        ) {
            Ok(outcome) => outcome,
            Err(error) => {
                // Индикатор снимается и при отказе: панель ждёт `done` в любом
                // случае, иначе вид списка остаётся «ищем…» навсегда.
                let _ = app.emit(
                    SEARCH_EVENT,
                    SearchBatch {
                        request_id: guard.key.clone(),
                        root: primary.clone(),
                        hits: Vec::new(),
                        scanned: 0,
                        found: 0,
                        done: true,
                    },
                );
                return Err(error);
            }
        };
        // Отменённый обход возвращает то, что успел найти: панель показывает
        // частичный список и говорит об остановке, а не теряет находки.
        outcome.hits.truncate(MAX_SEARCH_HITS);
        let _ = app.emit(
            SEARCH_EVENT,
            SearchBatch {
                request_id: guard.key.clone(),
                root: primary.clone(),
                hits: Vec::new(),
                scanned: outcome.scanned,
                found: outcome.hits.len(),
                done: true,
            },
        );
        Ok(outcome)
    })
    .await
    .map_err(|error| format!("Поиск прерван: {error}"))?
}

/// Отмена обхода по id: панель жмёт её при выходе из режима результатов.
#[tauri::command]
pub fn cancel_local_search(request_id: String) -> bool {
    cancel_search(&request_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rel(parts: &[&str]) -> String {
        parts.join(std::path::MAIN_SEPARATOR_STR)
    }

    /// Строит дерево и возвращает его корень: песочница проекта, ничего за
    /// её пределами обход не трогает. Родительские каталоги создаются по префиксу
    /// пути, поэтому порядок аргументов не важен.
    fn tree<S: AsRef<std::path::Path>>(tag: &str, files: &[S]) -> PathBuf {
        let root = crate::test_sandbox(tag);
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for file in files {
            let path = root.join(file.as_ref());
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"x").unwrap();
        }
        root
    }

    fn names(root: &Path, query: &str, show_hidden: bool) -> Vec<(usize, String)> {
        names_with(root, query, show_hidden, &SearchFilter::default())
    }

    /// Тот же сбор имён, но с ограничениями 2.5: отдельная обёртка держит
    /// старые проверки без лишних аргументов.
    fn names_with(root: &Path, query: &str, show_hidden: bool, filter: &SearchFilter) -> Vec<(usize, String)> {
        names_all(&[root.to_path_buf()], query, show_hidden, filter)
    }

    /// Имена по нескольким корням — как их видит панель: только состав, потому
    /// что порядок записей внутри уровня системный.
    fn names_all(roots: &[PathBuf], query: &str, show_hidden: bool, filter: &SearchFilter) -> Vec<(usize, String)> {
        let outcome = walk(
            roots,
            query,
            show_hidden,
            filter,
            &|| false,
            &mut |_hits, _progress| {},
        )
        .unwrap();
        outcome
            .hits
            .iter()
            .map(|hit| (hit.depth, hit.name.clone()))
            .collect()
    }

    #[test]
    fn nested_hits_come_after_the_current_directory() {
        let root = tree(
            "search-order",
            &[
                "notes.txt",
                rel(&["src", "main.rs"]).as_str(),
                rel(&["src", "lib", "deep.txt"]).as_str(),
                rel(&["docs", "readme.txt"]).as_str(),
            ],
        );
        // Звёздочка должна найти всё дерево, а не только верхний уровень.
        let found = names(&root, "*.txt", false);
        assert_eq!(
            found,
            vec![
                (0, "notes.txt".to_string()),
                (1, "readme.txt".to_string()),
                (2, "deep.txt".to_string()),
            ]
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn hit_carries_relative_parent_and_absolute_path() {
        let root = tree("search-prefix", &[rel(&["src", "lib", "matcher.rs"]).as_str()]);
        let outcome = walk(
            std::slice::from_ref(&root),
            "matcher.rs",
            false,
            &SearchFilter::default(),
            &|| false,
            &mut |_hits, _progress| {},
        )
        .unwrap();
        let hit = &outcome.hits[0];
        assert_eq!(hit.parent, rel(&["src", "lib"]));
        assert_eq!(hit.depth, 2);
        // Корень строки — тот же текст, что передал фронтенд: по нему панель
        // различает одноимённые `parent` из разных точек поиска.
        assert_eq!(hit.root, root.display().to_string());
        assert!(Path::new(&hit.path).is_file(), "{}", hit.path);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn hidden_branches_are_not_walked_when_hidden_is_off() {
        let root = tree(
            "search-hidden",
            &[
                "a.txt",
                rel(&[".cache", "a.txt"]).as_str(),
                rel(&["sub", "a.txt"]).as_str(),
            ],
        );
        assert_eq!(names(&root, "a.txt", false).len(), 2);
        assert_eq!(names(&root, "a.txt", true).len(), 3);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn masks_work_the_same_way_as_in_the_directory_filter() {
        let root = tree(
            "search-mask",
            &[
                "main.rs",
                "main.rs.bak",
                rel(&["src", "lib.rs"]).as_str(),
            ],
        );
        // Подстрока находит и `.bak`, маска — только целые имена: те же правила,
        // что у фильтра текущей папки. Порядок — по уровням, поэтому `lib.rs` из
        // вложенного `src` идёт после находок самого корня.
        assert_eq!(names(&root, "main.rs", false).len(), 2);
        assert_eq!(
            names(&root, "*.rs", false),
            vec![(0, "main.rs".to_string()), (1, "lib.rs".to_string())]
        );
        assert_eq!(names(&root, "*.rs;*.bak", false).len(), 3);
        fs::remove_dir_all(&root).unwrap();
    }

    /// Отсортированные имена: на одном уровне обход идёт в порядке каталога, а он
    /// системный, поэтому порядок записей assert'ить нельзя — только состав.
    fn sorted_names_with(root: &Path, query: &str, show_hidden: bool, filter: &SearchFilter) -> Vec<String> {
        let mut found: Vec<String> = names_with(root, query, show_hidden, filter)
            .into_iter()
            .map(|(_, name)| name)
            .collect();
        found.sort();
        found
    }

    fn set_modified(path: &Path, seconds: u64) {
        use std::{fs::FileTimes, fs::OpenOptions, time::Duration};
        let file = OpenOptions::new().write(true).open(path).unwrap();
        file.set_times(
            FileTimes::new().set_modified(std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(seconds)),
        )
        .unwrap();
    }

    fn set_read_only(path: &Path, on: bool) {
        let mut perms = fs::metadata(path).unwrap().permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            perms.set_mode(if on { 0o444 } else { 0o644 });
        }
        #[cfg(not(unix))]
        perms.set_readonly(on);
        fs::set_permissions(path, perms).unwrap();
    }

    #[test]
    fn size_bounds_apply_to_files_and_leave_directories() {
        let root = tree("search-size", &[rel(&["sub", "big.txt"]).as_str(), "tiny.txt"]);
        fs::write(root.join("tiny.txt"), b"x").unwrap();
        fs::write(root.join("sub").join("big.txt"), vec![b'x'; 4096]).unwrap();
        let mut filter = SearchFilter::default();
        filter.min_size = Some(1024);
        assert_eq!(
            names_with(&root, "*.txt", false, &filter),
            vec![(1, "big.txt".to_string())]
        );
        filter.min_size = None;
        filter.max_size = Some(1024);
        assert_eq!(
            names_with(&root, "*.txt", false, &filter),
            vec![(0, "tiny.txt".to_string())]
        );
        // Каталог не «проходит» окно и не отсеивается им: он вне действия поля
        // размера, поэтому `sub` остаётся в списке, а спуск в него не зависит от
        // границ — иначе `big.txt` на глубине 2 не нашёлся бы.
        assert_eq!(
            sorted_names_with(&root, "*", false, &filter),
            vec!["sub".to_string(), "tiny.txt".to_string()]
        );
        filter.kind = SearchKind::Dirs;
        assert_eq!(
            names_with(&root, "*", false, &filter),
            vec![(0, "sub".to_string())]
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn date_bounds_use_the_modification_time() {
        let root = tree("search-date", &["old.txt", "fresh.txt"]);
        // Границы задаём явными метками, а не «сейчас минус сутки»: тест не должен
        // зависеть от часового пояса и от того, когда его прогнали.
        set_modified(&root.join("old.txt"), 946_684_800); // 2000-01-01
        set_modified(&root.join("fresh.txt"), 1_893_456_000); // 2030-01-01
        let boundary = 1_700_000_000_000i64; // 2023-11-14 в миллисекундах
        let mut filter = SearchFilter::default();
        filter.modified_after = Some(boundary);
        assert_eq!(
            names_with(&root, "*.txt", false, &filter),
            vec![(0, "fresh.txt".to_string())]
        );
        filter.modified_after = None;
        filter.modified_before = Some(boundary);
        assert_eq!(
            names_with(&root, "*.txt", false, &filter),
            vec![(0, "old.txt".to_string())]
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn kind_separates_files_from_directories_without_stopping_the_descent() {
        let root = tree(
            "search-kind",
            &["a.txt", rel(&["sub", "b.txt"]).as_str()],
        );
        let mut filter = SearchFilter::default();
        filter.kind = SearchKind::Files;
        // Запрос `*`, а не `*.txt`: иначе проверка не отличала бы тип от строки
        // поиска — каталог `sub` под `*.txt` не попадает и без фильтра. `b.txt`
        // на глубине 2 доказывает, что в ветку мы всё равно спустились: фильтр
        // строк и фильтр веток здесь разные вещи.
        assert_eq!(
            sorted_names_with(&root, "*", false, &filter),
            vec!["a.txt".to_string(), "b.txt".to_string()]
        );
        filter.kind = SearchKind::Dirs;
        assert_eq!(
            names_with(&root, "*", false, &filter),
            vec![(0, "sub".to_string())]
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn empty_dirs_only_lists_directories_without_entries() {
        let root = tree("search-empty", &[rel(&["full", "inside.txt"]).as_str()]);
        fs::create_dir_all(root.join("vacant")).unwrap();
        fs::create_dir_all(root.join("nested").join("also-vacant")).unwrap();
        let mut filter = SearchFilter::default();
        filter.empty_dirs_only = true;
        // Пустые каталоги находятся и на глубине: иначе «очистить project/tmp»
        // показывало бы только верхний уровень.
        assert_eq!(
            sorted_names_with(&root, "*", false, &filter),
            vec!["also-vacant".to_string(), "vacant".to_string()]
        );
        // Ограничение по имени работает поверх: `full` под фильтр пустоты не
        // попадает, и строка запроса обязана это учесть.
        // Ветка из маски исключений не участвует даже пустой: `also-vacant`
        // остаётся только `vacant`.
        filter.exclude_dirs = vec!["nested".to_string()];
        assert_eq!(
            sorted_names_with(&root, "*", false, &filter),
            vec!["vacant".to_string()]
        );
        // Строка запроса работает поверх: пустой каталог с другим именем в
        // узкий поиск не попадает.
        filter.exclude_dirs = Vec::new();
        assert_eq!(
            sorted_names_with(&root, "also*", false, &filter),
            vec!["also-vacant".to_string()]
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn excluded_dir_masks_cut_the_branch_not_only_the_row() {
        let root = tree(
            "search-exclude",
            &[
                rel(&["vendor", "pkg", "deep.txt"]).as_str(),
                rel(&["src", "main.txt"]).as_str(),
            ],
        );
        let mut filter = SearchFilter::default();
        filter.exclude_dirs = vec!["vendor".to_string()];
        assert_eq!(
            names_with(&root, "*.txt", false, &filter),
            vec![(1, "main.txt".to_string())]
        );
        // Маска проверяется по имени каталога, а не по пути: `pkg` режет ветку на
        // любой глубине, а `vendor` как строка результата остаётся.
        filter.exclude_dirs = vec!["pkg".to_string()];
        assert_eq!(
            sorted_names_with(&root, "*", false, &filter),
            vec!["main.txt".to_string(), "src".to_string(), "vendor".to_string()]
        );
        // Glob и регистронезависимость — те же, что у строки поиска.
        filter.exclude_dirs = vec!["VEN*".to_string()];
        assert_eq!(
            sorted_names_with(&root, "*.txt", false, &filter),
            vec!["main.txt".to_string()]
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn attribute_filters_use_the_same_flags_as_the_panel() {
        let root = tree("search-attrs", &["plain.txt", "locked.txt", ".secret.txt"]);
        set_read_only(&root.join("locked.txt"), true);
        let mut filter = SearchFilter::default();
        filter.attributes.read_only = Some(true);
        assert_eq!(
            names_with(&root, "*.txt", true, &filter),
            vec![(0, "locked.txt".to_string())]
        );
        filter.attributes.read_only = None;
        // Скрытые объекты: `showHidden = true` их пропускает в обход, а атрибутный
        // фильтр решает, показывать ли их в списке.
        filter.attributes.hidden = Some(true);
        assert_eq!(
            names_with(&root, "*.txt", true, &filter),
            vec![(0, ".secret.txt".to_string())]
        );
        filter.attributes.hidden = Some(false);
        assert_eq!(
            sorted_names_with(&root, "*.txt", true, &filter),
            vec!["locked.txt".to_string(), "plain.txt".to_string()]
        );
        // Только что выставленный флаг надо снять: на Windows read-only файл
        // `remove_dir_all` уже не удалит, и следующий прогон упал бы на мусоре.
        set_read_only(&root.join("locked.txt"), false);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn several_roots_are_walked_as_one_request() {
        let left = tree("search-roots-left", &["a.txt", rel(&["inner", "b.txt"]).as_str()]);
        let right = tree("search-roots-right", &[rel(&["inner", "c.txt"]).as_str()]);
        let outcome = walk(
            &[left.clone(), right.clone()],
            "*.txt",
            false,
            &SearchFilter::default(),
            &|| false,
            &mut |_hits, _progress| {},
        )
        .unwrap();
        let mut found: Vec<String> = outcome.hits.iter().map(|hit| hit.name.clone()).collect();
        found.sort();
        assert_eq!(found, vec!["a.txt".to_string(), "b.txt".to_string(), "c.txt".to_string()]);
        // Уровень 0 есть у каждого корня, поэтому обход даёт сначала все
        // верхние находки, а уже потом вложенные: порядок «по расстоянию от
        // точки поиска» сохраняется и для списка точек.
        let depths: Vec<usize> = outcome.hits.iter().map(|hit| hit.depth).collect();
        assert_eq!(depths.first(), Some(&0));
        assert_eq!(depths.last(), Some(&1));
        // `parent` считается от своего корня: два одинаковых `inner` обязаны
        // остаться двумя группами, иначе панель показала бы файл из одной папки
        // под заголовком другой.
        let groups: Vec<String> = outcome
            .hits
            .iter()
            .map(|hit| format!("{}|{}", hit.root, hit.parent))
            .collect();
        assert_eq!(groups.iter().filter(|key| key.ends_with("|inner")).count(), 2, "{groups:?}");
        assert_eq!(groups.iter().filter(|key| key.ends_with('|')).count(), 1);
        fs::remove_dir_all(&left).unwrap();
        fs::remove_dir_all(&right).unwrap();
    }

    #[test]
    fn unreachable_roots_are_reported_instead_of_skipped() {
        let live = tree("search-roots-partial", &["a.txt"]);
        let gone = crate::test_sandbox("search-roots-missing");
        let outcome = walk(
            &[live.clone(), gone.clone()],
            "*",
            false,
            &SearchFilter::default(),
            &|| false,
            &mut |_hits, _progress| {},
        )
        .unwrap();
        assert_eq!(outcome.hits.len(), 1);
        // Второй корень не читался вовсе: без этого поля «0 находок» в ветке
        // `gone` выглядело бы честным ответом.
        assert_eq!(outcome.unreachable.len(), 1, "{:?}", outcome.unreachable);
        assert!(
            outcome.unreachable[0].contains("search-roots-missing"),
            "{:?}",
            outcome.unreachable
        );
        fs::remove_dir_all(&live).unwrap();
    }

    #[test]
    fn empty_root_list_is_an_error() {
        let error = walk(&[], "*", false, &SearchFilter::default(), &|| false, &mut |_, _| {})
            .err()
            .unwrap();
        assert!(error.contains("не выбран"), "{error}");
    }

    #[test]
    fn default_filter_changes_nothing_in_the_walk() {
        let root = tree(
            "search-default",
            &[
                "notes.txt",
                rel(&[".cache", "notes.txt"]).as_str(),
                rel(&["src", "notes.txt"]).as_str(),
            ],
        );
        assert_eq!(
            names_with(&root, "notes.txt", true, &SearchFilter::default()),
            names(&root, "notes.txt", true)
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn batches_reach_the_caller_before_the_walk_finishes() {
        let files: Vec<String> = (0..250)
            .map(|index| rel(&["many", format!("f{index}.log").as_str()]))
            .collect();
        let root = tree("search-batch", &files);
        let mut batches = Vec::new();
        walk(
            std::slice::from_ref(&root),
            "*.log",
            false,
            &SearchFilter::default(),
            &|| false,
            &mut |hits, progress| batches.push((hits.len(), progress.hits.len())),
        )
        .unwrap();
        // Верхний уровень пуст, все 250 находок — второго, и они приходят
        // пакетами по `SEARCH_BATCH_HITS`, а не одним списком в конце.
        assert_eq!(batches.len(), 3);
        assert_eq!(batches[0].0, SEARCH_BATCH_HITS);
        assert_eq!(batches[2].0, 50);
        assert_eq!(batches[2].1, 250);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn cancel_stops_the_walk_and_keeps_found_hits() {
        let files: Vec<String> = (0..40)
            .map(|index| format!("f{index}.log"))
            .collect();
        let root = tree("search-cancel", &files);
        // Счётчик живёт в одном замыкании-предикате: опрос идёт на каждом
        // каталоге и каждой записи, поэтому «отмена» здесь — это десять
        // проверок, а не гонка с колбэком пакетов.
        let polls = std::cell::Cell::new(0usize);
        let outcome = walk(
            std::slice::from_ref(&root),
            "*.log",
            false,
            &SearchFilter::default(),
            &|| {
                polls.set(polls.get() + 1);
                polls.get() > 10
            },
            &mut |_hits, _progress| {},
        )
        .unwrap();
        assert!(outcome.cancelled);
        // Отмена не означает «ничего не найдено»: показанное остаётся.
        assert!(outcome.scanned > 0, "обход не успел ничего просмотреть");
        assert!(
            !outcome.hits.is_empty() && outcome.hits.len() < files.len(),
            "отмена вернула либо пустой, либо полный список: {}",
            outcome.hits.len()
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn hit_cap_marks_the_result_truncated() {
        let files: Vec<String> = (0..(MAX_SEARCH_HITS + 20))
            .map(|index| format!("f{index}.log"))
            .collect();
        let root = tree("search-cap", &files);
        let outcome = walk(
            std::slice::from_ref(&root),
            "*.log",
            false,
            &SearchFilter::default(),
            &|| false,
            &mut |_hits, _progress| {},
        )
        .unwrap();
        assert_eq!(outcome.hits.len(), MAX_SEARCH_HITS);
        assert!(outcome.truncated);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn unreadable_root_is_an_error_not_an_empty_result() {
        let missing = crate::test_sandbox("search-missing");
        let error = walk(
            std::slice::from_ref(&missing),
            "*",
            false,
            &SearchFilter::default(),
            &|| false,
            &mut |_, _| {},
        )
        .err()
        .unwrap();
        assert!(error.contains("недоступен для поиска"), "{error}");
    }

    #[test]
    fn registry_holds_one_search_per_request_id() {
        // Один и тот же id не может значиться дважды: иначе отмена останавливает
        // не тот обход.
        let first = SearchGuard::start("search-registry").expect("первый страж");
        assert!(SearchGuard::start("search-registry").is_none());
        assert!(cancel_search("search-registry"));
        assert!(first.is_cancelled());
        assert!(!cancel_search("search-registry"));
        assert!(SearchGuard::start("search-registry").is_some());
    }
}
