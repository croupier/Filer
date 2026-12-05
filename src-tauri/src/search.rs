//! Рекурсивный поиск по дереву: обход живёт здесь, IPC-обёртка отдаёт пакеты
//! результатов и принимает отмену.
//!
//! Порядок — по уровням вложенности: сначала вся текущая папка, затем её
//! подпапки, затем подпапки подпапок. Так результат читаем: ближе к точке
//! поиска находятся те объекты, которые пользователь ищет чаще всего, а
//! случайный порядок глубины показал бы первым самую дальнюю ветку.

use serde::Serialize;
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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub name: String,
    pub path: String,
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
}

/// Обход по уровням. `on_batch` получает свежие совпадения и текущие счётчики:
/// команда превращает их в события, тест — проверяет по возврату.
pub(crate) fn walk(
    root: &Path,
    query: &str,
    show_hidden: bool,
    is_cancelled: &dyn Fn() -> bool,
    on_batch: &mut dyn FnMut(&[SearchHit], &SearchOutcome),
) -> Result<SearchOutcome, String> {
    if !root.is_dir() {
        return Err(format!(
            "{}: каталог недоступен для поиска",
            root.display()
        ));
    }
    let patterns = crate::matcher::parse_query(query);
    let mut outcome = SearchOutcome::default();
    let mut fresh: Vec<SearchHit> = Vec::new();
    let mut since_batch = 0usize;
    let mut queue: VecDeque<Pending> = VecDeque::from([Pending {
        directory: root.to_path_buf(),
        components: Vec::new(),
        depth: 0,
    }]);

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
            if crate::matcher::matches_name(&name, &patterns) {
                if let Some(hit) = build_hit(&name, &entry_path, metadata.as_ref(), is_dir, pending.depth, &parent) {
                    outcome.hits.push(hit.clone());
                    fresh.push(hit);
                }
            }
            if is_dir && pending.depth < MAX_SEARCH_DEPTH {
                let mut components = pending.components.clone();
                components.push(name);
                queue.push_back(Pending {
                    directory: entry_path,
                    components,
                    depth: pending.depth + 1,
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
) -> Option<SearchHit> {
    let path = path.to_str()?.to_string();
    let mut hit = SearchHit {
        name: name.to_string(),
        path,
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
/// значением команды.
#[tauri::command]
pub async fn search_local_directory(
    app: AppHandle,
    path: String,
    query: String,
    show_hidden: bool,
    request_id: String,
) -> Result<SearchOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(guard) = SearchGuard::start(&request_id) else {
            return Err(format!(
                "Поиск {path} уже выполняется: запрос {request_id} повторяется"
            ));
        };
        let mut outcome = walk(
            Path::new(&path),
            &query,
            show_hidden,
            &|| guard.is_cancelled(),
            &mut |hits, progress| {
                let _ = app.emit(
                    SEARCH_EVENT,
                    SearchBatch {
                        request_id: guard.key.clone(),
                        root: path.clone(),
                        hits: hits.to_vec(),
                        scanned: progress.scanned,
                        found: progress.hits.len(),
                        done: false,
                    },
                );
            },
        )
        .unwrap_or_default();
        // Отменённый обход возвращает то, что успел найти: панель показывает
        // частичный список и говорит об остановке, а не теряет находки.
        outcome.hits.truncate(MAX_SEARCH_HITS);
        let _ = app.emit(
            SEARCH_EVENT,
            SearchBatch {
                request_id: guard.key.clone(),
                root: path.clone(),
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
        let outcome = walk(
            root,
            query,
            show_hidden,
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
            &root,
            "matcher.rs",
            false,
            &|| false,
            &mut |_hits, _progress| {},
        )
        .unwrap();
        let hit = &outcome.hits[0];
        assert_eq!(hit.parent, rel(&["src", "lib"]));
        assert_eq!(hit.depth, 2);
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

    #[test]
    fn batches_reach_the_caller_before_the_walk_finishes() {
        let files: Vec<String> = (0..250)
            .map(|index| rel(&["many", format!("f{index}.log").as_str()]))
            .collect();
        let root = tree("search-batch", &files);
        let mut batches = Vec::new();
        walk(
            &root,
            "*.log",
            false,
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
            &root,
            "*.log",
            false,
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
            &root,
            "*.log",
            false,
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
        let error = walk(&missing, "*", false, &|| false, &mut |_, _| {})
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
