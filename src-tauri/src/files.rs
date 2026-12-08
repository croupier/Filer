use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use tauri::async_runtime::spawn_blocking;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: Option<u64>,
    pub modified: Option<u64>,
    pub read_only: bool,
    pub hidden: bool,
    pub extension: Option<String>,
    pub unavailable: bool,
}

#[tauri::command(async)]
pub fn home_directory() -> Result<String, String> {
    dirs::home_dir()
        .map(|path| path.to_string_lossy().into_owned())
        .ok_or_else(|| "Не удалось определить домашнюю папку".to_string())
}

#[tauri::command]
pub fn known_directory(kind: String) -> Result<Option<String>, String> {
    let path = match kind.as_str() {
        "home" => dirs::home_dir(),
        "downloads" => dirs::download_dir(),
        "documents" => dirs::document_dir(),
        "projects" => dirs::home_dir().and_then(|home| {
            [home.join("Projects"), home.join("Проекты")]
                .into_iter()
                .find(|path| path.is_dir())
        }),
        _ => return Err(format!("Неизвестная закладка: {kind}")),
    };
    Ok(path
        .filter(|path| path.is_dir())
        .map(|path| path.to_string_lossy().into_owned()))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub label: String,
    pub path: String,
}

#[tauri::command]
pub fn export_bookmarks(path: String, bookmarks: Vec<Bookmark>) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(&bookmarks).map_err(|error| error.to_string())?;
    write_file_atomically(&PathBuf::from(&path), &json)
}

/// Атомарная запись готового содержимого: временный файл рядом, резервная копия
/// заменяемого, откат при неудаче. Общая для закладок и списков файлов (TC 2.4):
/// опечатка в пути не должна съедать прежнее содержимое.
pub(crate) fn write_file_atomically(target: &PathBuf, payload: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    if !parent.is_dir() {
        return Err(format!(
            "{}: родитель не является каталогом",
            parent.display()
        ));
    }
    let target_exists = match fs::symlink_metadata(target) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.file_type().is_file() {
                return Err(format!(
                    "{}: назначение не является обычным файлом",
                    target.display()
                ));
            }
            true
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(format!("{}: {error}", target.display())),
    };
    let stem = target
        .file_name()
        .ok_or_else(|| "У записываемого файла должно быть имя".to_string())?
        .to_string_lossy()
        .into_owned();
    let nonce = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary = parent.join(format!(".filer-{stem}-{}-{nonce}.tmp", std::process::id()));
    let backup = parent.join(format!(".filer-{stem}-{}-{nonce}.bak", std::process::id()));
    fs::write(&temporary, payload).map_err(|error| format!("{}: {error}", temporary.display()))?;
    if target_exists {
        fs::rename(&target, &backup).map_err(|error| format!("{}: {error}", target.display()))?;
    }
    if let Err(error) = fs::rename(&temporary, &target) {
        let mut details = vec![format!("{}: {error}", target.display())];
        if target_exists {
            match fs::rename(&backup, &target) {
                Ok(()) => {}
                Err(restore) => details.push(format!(
                    "не удалось восстановить исходный файл из {}: {restore}",
                    backup.display()
                )),
            }
        }
        if let Err(cleanup) = fs::remove_file(&temporary) {
            details.push(format!(
                "не удалось убрать {}: {cleanup}",
                temporary.display()
            ));
        }
        return Err(details.join("; "));
    }
    if backup.exists() {
        fs::remove_file(&backup).map_err(|error| format!("{}: {error}", backup.display()))?;
    }
    Ok(())
}

#[tauri::command]
pub fn import_bookmarks(path: String) -> Result<Vec<Bookmark>, String> {
    let data = fs::read(&path).map_err(|error| format!("{path}: {error}"))?;
    serde_json::from_slice(&data).map_err(|error| format!("{path}: неверный JSON: {error}"))
}

/// TC 2.4 `SAVELIST`: список путей простым текстом, по одному на строку. Формат
/// сознательно без заголовка и экранирования — его читает любой редактор и
/// `Get-Content`. Пустой список не пишется: одно лишнее нажатие не должно
/// затирать ранее сохранённый список.
#[tauri::command]
pub fn export_file_list(path: String, paths: Vec<String>) -> Result<usize, String> {
    if paths.is_empty() {
        return Err("Список пуст: сохранять нечего".to_string());
    }
    let mut text = String::new();
    for line in &paths {
        if line.is_empty() || line.contains('\0') {
            return Err("В списке есть пустой путь или путь с нулевым символом".to_string());
        }
        text.push_str(line);
        text.push('\n');
    }
    write_file_atomically(&PathBuf::from(&path), text.as_bytes())?;
    Ok(paths.len())
}

/// TC 2.4 `LOADLIST`: строки файла как пути. Относительные считаются от каталога
/// самого файла, повторяющиеся строки складываются в одну, а исчезнувшие объекты
/// остаются в списке с флагом `unavailable`: «файл не найден» и «списка нет» —
/// разные ситуации, и первую должна видеть панель.
#[tauri::command]
pub async fn import_file_list(path: String) -> Result<Vec<LocalEntry>, String> {
    spawn_blocking(move || read_file_list(&path))
        .await
        .map_err(|error| format!("Загрузка списка прервана: {error}"))?
}

fn read_file_list(path: &str) -> Result<Vec<LocalEntry>, String> {
    let data = fs::read(path).map_err(|error| format!("{path}: {error}"))?;
    let mut text = std::str::from_utf8(&data)
        .map_err(|_| format!("{path}: список должен быть текстом в UTF-8"))?
        .to_string();
    // Notepad иногда ставит BOM: иначе первая строка читается как несуществующий путь.
    if text.starts_with('\u{feff}') {
        text.remove(0);
    }
    let base = PathBuf::from(path)
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let mut seen = std::collections::BTreeSet::new();
    let mut entries = Vec::new();
    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        if line.is_empty() || line.contains('\0') {
            continue;
        }
        let candidate = PathBuf::from(line);
        let resolved = if candidate.is_absolute() {
            candidate
        } else {
            base.join(candidate)
        };
        if !seen.insert(resolved.to_string_lossy().into_owned()) {
            continue;
        }
        entries.push(entry_from_path(&resolved));
    }
    ensure_selection_limit(entries.len())?;
    Ok(entries)
}

/// Потолок строк файла набора вкладок: в панель обычно ходят десятками, а сотни
/// строк означают, что вместо `tabs.txt` открыли дамп списка файлов.
pub(crate) const MAX_TAB_SET: usize = 200;

/// TC 2.7 «Load tabs from file»: строки файла как каталоги вкладок. В отличие от
/// `import_file_list` строки не достраиваются от каталога файла и не проверяются
/// `stat`-ом: набор обязан пережить перенос файла на другую машину, а удалённый
/// каталог (`хост:/tmp`) с локального диска не проверить. Что из строк становится
/// вкладкой, решает фронтенд (`src/lib/tabSet.ts`).
#[tauri::command]
pub async fn import_tab_set(path: String) -> Result<Vec<String>, String> {
    spawn_blocking(move || read_tab_set(&path))
        .await
        .map_err(|error| format!("Загрузка набора вкладок прервана: {error}"))?
}

fn read_tab_set(path: &str) -> Result<Vec<String>, String> {
    let data = fs::read(path).map_err(|error| format!("{path}: {error}"))?;
    let mut text = std::str::from_utf8(&data)
        .map_err(|_| format!("{path}: набор вкладок должен быть текстом в UTF-8"))?
        .to_string();
    // Notepad иногда ставит BOM: иначе первая строка читается как кривой путь.
    if text.starts_with('\u{feff}') {
        text.remove(0);
    }
    // `trim()` снимает и `\r`, и поля, которые человек оставил вокруг пути.
    let lines: Vec<String> = text
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    if lines.iter().any(|line| line.contains('\0')) {
        return Err(format!("{path}: в тексте есть нулевой символ"));
    }
    if lines.len() > MAX_TAB_SET {
        return Err(format!(
            "В файле {count} строк, а набор вкладок держит не больше {MAX_TAB_SET}: похоже, это список файлов, а не вкладки.",
            count = lines.len()
        ));
    }
    Ok(lines)
}

/// Размер и время объекта для панелей и диалога конфликта. Каталог остаётся без
/// размера, как в списке панели; время `None`, если ОС его не отдаёт.
pub(crate) fn size_and_time(metadata: &fs::Metadata) -> (Option<u64>, Option<u64>) {
    (
        (!metadata.is_dir()).then_some(metadata.len()),
        metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64),
    )
}

/// Запись для загруженного списка: путь уже известен целиком, поэтому имя и
/// расширение берутся из него, а тип и размер — из `stat`.
fn entry_from_path(path: &Path) -> LocalEntry {
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let mut item = LocalEntry {
        extension: path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_lowercase()),
        hidden: name.starts_with('.'),
        name,
        path: path.to_string_lossy().into_owned(),
        is_dir: false,
        size: None,
        modified: None,
        read_only: false,
        unavailable: false,
    };
    match fs::metadata(path) {
        Ok(metadata) => {
            item.is_dir = metadata.is_dir();
            let (size, modified) = size_and_time(&metadata);
            item.size = size;
            item.modified = modified;
            item.read_only = metadata.permissions().readonly();
            item.hidden = is_hidden(&item.name, &metadata);
        }
        Err(_) => item.unavailable = true,
    }
    item
}

/// Чтение каталога дорогое (на System32 это тысячи записей), поэтому команда
/// асинхронная и уходит в spawn_blocking: синхронные команды Tauri выполняются
/// на main thread и подмораживают окно.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPage {
    pub entries: Vec<LocalEntry>,
    pub total: usize,
    pub offset: usize,
    pub limit: usize,
}

pub(crate) const DEFAULT_DIRECTORY_LIMIT: usize = 200;
pub(crate) const MAX_DIRECTORY_LIMIT: usize = 1000;
pub(crate) const MAX_DIRECTORY_ENTRIES: usize = 100_000;
pub(crate) const MAX_SELECTION_ENTRIES: usize = 50_000;

#[tauri::command]
pub async fn list_directory(
    path: String,
    offset: usize,
    limit: usize,
    sort: String,
    direction: String,
    query: String,
    show_hidden: bool,
) -> Result<DirectoryPage, String> {
    spawn_blocking(move || {
        read_directory_page(&path, offset, limit, &sort, &direction, &query, show_hidden)
    })
    .await
    .map_err(|error| format!("Чтение каталога прервано: {error}"))?
}

#[tauri::command]
pub async fn resolve_local_selection(
    path: String,
    query: String,
    show_hidden: bool,
) -> Result<Vec<LocalEntry>, String> {
    spawn_blocking(move || resolve_selection(&path, &query, show_hidden))
        .await
        .map_err(|error| format!("Разворачивание выделения прервано: {error}"))?
}

/// Свежий снимок одного объекта: панель сверяет строку после возврата из
/// редактора, не перечитывая весь каталог (на System32 это тысячи записей).
/// Команда асинхронная, как `list_directory`: stat на сетевой шаре иначе держит
/// main thread окна.
///
/// Исчезнувший объект отвечает записью с `unavailable`, а не ошибкой: «файла
/// больше нет» — нормальный результат сверки, а не сбой. Удалённый путь
/// отвергается намеренно: локальный stat на нём всегда «не найден», и сверка
/// снимала бы живую строку удалённой панели.
#[tauri::command]
pub async fn refresh_object(path: String) -> Result<LocalEntry, String> {
    spawn_blocking(move || object_snapshot(&path))
        .await
        .map_err(|error| format!("Сверка объекта прервана: {error}"))?
}

/// Тело `refresh_object` без асинхронной обёртки: так проверки видят отказ и
/// снимок объекта тем же путём, что и фронтенд, но без Tauri-рантайма.
pub(crate) fn object_snapshot(path: &str) -> Result<LocalEntry, String> {
    if path.trim().is_empty() {
        return Err("Сверка: путь пуст".to_string());
    }
    if let crate::sync::Endpoint::Remote { host, .. } = crate::sync::Endpoint::parse(path) {
        return Err(format!(
            "Сверка: {host} — удалённый объект, локальный stat неприменим"
        ));
    }
    Ok(entry_from_path(Path::new(path)))
}

/// Префиксы временных объектов приложения: staging-копия перед атомарной
/// публикацией, tar-архив синхронизации и резервная копия слияния. Все они
/// создаются рядом с приёмником, а шаг очистки не выполняется, если процесс
/// убили между шагами.
pub const LEFTOVER_PREFIXES: [&str; 4] = [
    ".filer-stage-",
    ".filer-sync-",
    ".filer-merge-backup-",
    ".filer-merge-error-",
];

fn is_leftover_name(name: &str) -> bool {
    LEFTOVER_PREFIXES
        .iter()
        .any(|prefix| name.starts_with(prefix))
}

/// Что осталось от прежних запусков в открытых каталогах. Смотрим только верхний
/// уровень: содержимое временной папки — часть той же записи, второй обход
/// увеличил бы число обращений к диску и запутал бы счётчик в журнале.
fn find_leftovers(paths: &[String]) -> Vec<String> {
    let mut found = Vec::new();
    for directory in paths {
        let Ok(entries) = fs::read_dir(directory) else {
            // Непригодный каталог панель покажет своей ошибкой, не будем
            // добавлять в журнал вторую версию той же проблемы.
            continue;
        };
        for entry in entries.flatten() {
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if is_leftover_name(&name) {
                found.push(
                    PathBuf::from(directory)
                        .join(name)
                        .to_string_lossy()
                        .into_owned(),
                );
            }
        }
    }
    found.sort();
    found.dedup();
    found
}

/// Команда старта: найти осиротевшие временные файлы в восстановленных
/// каталогах панелей. Только чтение — удаление остаётся штатным диалогом
/// подтверждения, молча стирать чужие данные приложение не имеет права.
#[tauri::command]
pub async fn find_leftover_artifacts(paths: Vec<String>) -> Result<Vec<String>, String> {
    spawn_blocking(move || Ok(find_leftovers(&paths)))
        .await
        .map_err(|error| format!("Проверка прервана: {error}"))?
}

fn resolve_selection(
    path: &str,
    query: &str,
    show_hidden: bool,
) -> Result<Vec<LocalEntry>, String> {
    let mut entries = read_directory_filtered(path, query, show_hidden)?;
    ensure_selection_limit(entries.len())?;
    entries.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    Ok(entries)
}

pub(crate) fn ensure_selection_limit(count: usize) -> Result<(), String> {
    if count > MAX_SELECTION_ENTRIES {
        return Err(format!(
            "В выделении {count} объектов, безопасный лимит — {MAX_SELECTION_ENTRIES}. Сузьте поиск или выделите диапазон."
        ));
    }
    Ok(())
}

pub(crate) fn ensure_directory_limit(count: usize) -> Result<(), String> {
    if count > MAX_DIRECTORY_ENTRIES {
        return Err(format!(
            "В каталоге более {MAX_DIRECTORY_ENTRIES} подходящих объектов. Используйте поиск, чтобы ограничить список."
        ));
    }
    Ok(())
}

fn read_directory_filtered(
    path: &str,
    query: &str,
    show_hidden: bool,
) -> Result<Vec<LocalEntry>, String> {
    let patterns = crate::matcher::parse_query(query);
    let directory = PathBuf::from(path);
    let entries =
        fs::read_dir(&directory).map_err(|error| format!("{}: {error}", directory.display()))?;
    let mut result = Vec::new();

    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let entry_path = entry.path();
        let name = entry
            .file_name()
            .to_str()
            .ok_or_else(|| format!("{}: имя файла не является UTF-8", directory.display()))?
            .to_string();
        let path = entry_path
            .to_str()
            .ok_or_else(|| format!("{}: путь файла не является UTF-8", directory.display()))?
            .to_string();
        let hidden = name.starts_with('.');
        if !show_hidden && hidden {
            continue;
        }
        if !crate::matcher::matches_name(&name, &patterns) {
            continue;
        }
        let extension = entry_path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_lowercase());

        let mut item = LocalEntry {
            name: name.clone(),
            path,
            is_dir: false,
            size: None,
            modified: None,
            read_only: false,
            hidden,
            extension,
            unavailable: false,
        };

        // Битая символическая ссылка или отказ в доступе: metadata() падает, но
        // file_type() берётся из того же обхода каталога. Запись остаётся в
        // списке, иначе в файловом менеджере она выглядит как несуществующая.
        match entry.metadata() {
            Ok(metadata) => {
                item.is_dir = metadata.is_dir();
                item.size = (!item.is_dir).then_some(metadata.len());
                item.modified = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map(|duration| duration.as_millis() as u64);
                item.read_only = metadata.permissions().readonly();
                item.hidden = is_hidden(&name, &metadata);
            }
            Err(_) => {
                item.is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
                item.unavailable = true;
            }
        }

        if !show_hidden && item.hidden {
            continue;
        }
        ensure_directory_limit(result.len() + 1)?;
        result.push(item);
    }

    Ok(result)
}

/// Естественное сравнение имён: подряд идущие цифры читаются как число
/// («2» раньше «10»), остальные символы — без учёта регистра. Обычный
/// `to_lowercase().cmp()` ставит «img10» перед «img2», чего TC и WinSCP не
/// делают. Разряд не ограничиваем `u128`: числа сравниваем сначала по длине
/// значащих цифр, затем посимвольно, поэтому длинное имя не переполнит.
pub(crate) fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let left: Vec<char> = a.chars().collect();
    let right: Vec<char> = b.chars().collect();
    let (mut i, mut j) = (0usize, 0usize);
    while i < left.len() && j < right.len() {
        let (ca, cb) = (left[i], right[j]);
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let a_start = i;
            while i < left.len() && left[i].is_ascii_digit() {
                i += 1;
            }
            let b_start = j;
            while j < right.len() && right[j].is_ascii_digit() {
                j += 1;
            }
            let a_num = trim_leading_zeros(&left[a_start..i]);
            let b_num = trim_leading_zeros(&right[b_start..j]);
            match a_num.len().cmp(&b_num.len()).then_with(|| a_num.iter().cmp(b_num.iter())) {
                std::cmp::Ordering::Equal => continue,
                other => return other,
            }
        }
        let la = ca.to_lowercase().next().unwrap_or(ca);
        let lb = cb.to_lowercase().next().unwrap_or(cb);
        match la.cmp(&lb) {
            std::cmp::Ordering::Equal => {
                i += 1;
                j += 1;
            }
            other => return other,
        }
    }
    (left.len() - i).cmp(&(right.len() - j))
}

/// Отрезает ведущие нули числового-run: «007» и «7» равны по значению, а
/// «000» становится пустым срезом (ноль).
fn trim_leading_zeros(run: &[char]) -> &[char] {
    let first = run.iter().position(|c| *c != '0').unwrap_or(run.len());
    &run[first..]
}

fn read_directory_page(
    path: &str,
    offset: usize,
    limit: usize,
    sort: &str,
    direction: &str,
    query: &str,
    show_hidden: bool,
) -> Result<DirectoryPage, String> {
    let mut entries = read_directory_filtered(path, query, show_hidden)?;
    entries.sort_by(|a, b| {
        b.is_dir.cmp(&a.is_dir).then_with(|| {
            let comparison = match sort {
                "size" => a.size.unwrap_or(0).cmp(&b.size.unwrap_or(0)),
                "modified" => a.modified.unwrap_or(0).cmp(&b.modified.unwrap_or(0)),
                _ => natural_cmp(&a.name, &b.name),
            };
            let directed = if direction == "desc" {
                comparison.reverse()
            } else {
                comparison
            };
            // Связка — тот же компаратор, что и ключ по умолчанию: при равных
            // размерах или датах панель должна идти по именам «по-человечески»,
            // как это делает зеркало `naturalCompare` на фронтенде.
            directed.then_with(|| natural_cmp(&a.name, &b.name))
        })
    });
    let total = entries.len();
    let offset = offset.min(total);
    let limit = if limit == 0 {
        DEFAULT_DIRECTORY_LIMIT
    } else {
        limit.clamp(1, MAX_DIRECTORY_LIMIT)
    };
    let end = offset.saturating_add(limit).min(total);
    Ok(DirectoryPage {
        entries: entries.drain(offset..end).collect(),
        total,
        offset,
        limit,
    })
}

#[tauri::command(async)]
pub fn parent_directory(path: String) -> Result<Option<String>, String> {
    let path = PathBuf::from(path);
    Ok(path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(|parent| parent.to_string_lossy().into_owned()))
}

/// Имя уже занято в приёмнике. Проверяем до запуска внешней команды: robocopy
/// перезапишет отличающийся файл, а `cp -a` и `mv -f` — любой.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub name: String,
    pub source: String,
    pub target: String,
    pub source_is_dir: bool,
    pub target_is_dir: bool,
    /// Метаданные обеих сторон для диалога конфликта (TC 2.2): пользователь
    /// сравнивает объекты, а не угадывает по имени. Каталоги остаются без размера,
    /// как в списке панели; время — миллисекунды от эпохи, тот же формат, что у
    /// `LocalEntry`. Для удалённой стороны пред-проверка не снимает метаданные —
    /// там `None`, и диалог показывает прочерк вместо выдуманного значения.
    pub source_size: Option<u64>,
    pub source_modified: Option<u64>,
    pub target_size: Option<u64>,
    pub target_modified: Option<u64>,
}

/// Операция, которую нельзя выполнить безопасно даже с подтверждением.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferBlock {
    pub source: String,
    pub reason: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferPreflight {
    pub conflicts: Vec<Conflict>,
    pub blocked: Vec<TransferBlock>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamePreflight {
    pub exists: bool,
    pub same: bool,
    pub compatible: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePreflight {
    pub exists: bool,
    pub compatible: bool,
}

#[tauri::command]
pub async fn prepare_create(path: String, directory: bool) -> Result<CreatePreflight, String> {
    spawn_blocking(move || check_create(&path, directory))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

fn check_create(path: &str, directory: bool) -> Result<CreatePreflight, String> {
    let target = PathBuf::from(path);
    if target.file_name().is_none() {
        return Err("У назначения должно быть имя".into());
    }
    let parent = target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let parent_metadata =
        fs::metadata(&parent).map_err(|error| format!("{}: {error}", parent.display()))?;
    if !parent_metadata.is_dir() {
        return Err(format!(
            "{}: родитель не является каталогом",
            parent.display()
        ));
    }

    match fs::symlink_metadata(&target) {
        Ok(link_metadata) => {
            let metadata =
                fs::metadata(&target).map_err(|error| format!("{}: {error}", target.display()))?;
            let compatible = if directory {
                metadata.is_dir() && link_metadata.is_dir()
            } else {
                !metadata.is_dir()
            };
            Ok(CreatePreflight {
                exists: true,
                compatible,
            })
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(CreatePreflight {
            exists: false,
            compatible: true,
        }),
        Err(error) => Err(format!(
            "{}: не удалось проверить имя: {error}",
            target.display()
        )),
    }
}

#[tauri::command]
pub async fn prepare_rename(from: String, to: String) -> Result<RenamePreflight, String> {
    spawn_blocking(move || check_rename(&from, &to))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

fn check_rename(from: &str, to: &str) -> Result<RenamePreflight, String> {
    let source = PathBuf::from(from);
    let target = PathBuf::from(to);
    let source_metadata =
        fs::symlink_metadata(&source).map_err(|error| format!("{}: {error}", source.display()))?;
    let source_real =
        fs::canonicalize(&source).map_err(|error| format!("{}: {error}", source.display()))?;
    if source.file_name().is_none() || target.file_name().is_none() {
        return Err("У источника и назначения должно быть имя".into());
    }

    let parent_of = |path: &PathBuf| {
        path.parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."))
    };
    let source_parent = parent_of(&source);
    let target_parent = parent_of(&target);
    let source_parent_metadata = fs::metadata(&source_parent)
        .map_err(|error| format!("{}: {error}", source_parent.display()))?;
    let target_parent_metadata = fs::metadata(&target_parent)
        .map_err(|error| format!("{}: {error}", target_parent.display()))?;
    if !source_parent_metadata.is_dir() || !target_parent_metadata.is_dir() {
        return Err("Переименование возможно только внутри каталога".into());
    }
    let source_parent_real = fs::canonicalize(&source_parent)
        .map_err(|error| format!("{}: {error}", source_parent.display()))?;
    let target_parent_real = fs::canonicalize(&target_parent)
        .map_err(|error| format!("{}: {error}", target_parent.display()))?;
    if source_parent_real != target_parent_real {
        return Err("Переименование возможно только внутри одного каталога".into());
    }

    match fs::symlink_metadata(&target) {
        Ok(target_metadata) => {
            let target_real = fs::canonicalize(&target)
                .map_err(|error| format!("{}: {error}", target.display()))?;
            Ok(RenamePreflight {
                exists: true,
                same: target_real == source_real,
                compatible: source_metadata.is_dir() == target_metadata.is_dir(),
            })
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(RenamePreflight {
            exists: false,
            same: false,
            compatible: true,
        }),
        Err(error) => Err(format!(
            "{}: не удалось проверить имя: {error}",
            target.display()
        )),
    }
}

#[tauri::command]
pub async fn prepare_transfer(
    sources: Vec<String>,
    destination: String,
    move_files: bool,
    base: String,
) -> Result<TransferPreflight, String> {
    spawn_blocking(move || find_transfer(&sources, &destination, move_files, &base))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

fn find_transfer(
    sources: &[String],
    destination: &str,
    _move_files: bool,
    base: &str,
) -> Result<TransferPreflight, String> {
    let destination_path = PathBuf::from(destination);
    let destination_metadata = fs::metadata(&destination_path)
        .map_err(|error| format!("{}: {error}", destination_path.display()))?;
    if !destination_metadata.is_dir() {
        return Err(format!(
            "{}: приёмник не является каталогом",
            destination_path.display()
        ));
    }
    let destination_real = fs::canonicalize(&destination_path)
        .map_err(|error| format!("{}: {error}", destination_path.display()))?;

    let mut conflicts = Vec::new();
    let mut blocked = Vec::new();
    // Повтор имени в одном наборе источников означает столкновение уже после
    // копирования: второй объект придёт на путь первого. С сохранением
    // относительных путей (TC 2.3) сталкиваются только совпадающие пути
    // целиком: `a/x.txt` и `b/x.txt` попадают в разные подкаталоги.
    let collisions = crate::platform::duplicated_transfer_names(sources, base);
    for source in sources {
        let source_path = PathBuf::from(source);
        let source_metadata = fs::metadata(&source_path)
            .map_err(|error| format!("{}: {error}", source_path.display()))?;
        let source_real = fs::canonicalize(&source_path)
            .map_err(|error| format!("{}: {error}", source_path.display()))?;
        let components = crate::platform::transfer_components(source, base);
        let name = components.join("/");
        if name.is_empty() {
            return Err(format!("{}: у источника нет имени", source_path.display()));
        }

        if collisions.iter().any(|collision| *collision == name) {
            blocked.push(TransferBlock {
                source: source.clone(),
                reason: format!("в операции несколько источников с именем {name}"),
            });
            continue;
        }

        if source_metadata.is_dir() && destination_real.starts_with(&source_real) {
            blocked.push(TransferBlock {
                source: source.clone(),
                reason: "каталог нельзя обработать внутрь самого себя".into(),
            });
            continue;
        }

        let target = PathBuf::from(crate::platform::join_components(
            &destination_path.to_string_lossy(),
            &components,
        ));
        match fs::symlink_metadata(&target) {
            Ok(metadata) => {
                let target_real = fs::canonicalize(&target)
                    .map_err(|error| format!("{}: {error}", target.display()))?;
                if target_real == source_real {
                    blocked.push(TransferBlock {
                        source: source.clone(),
                        reason: "источник и приёмник — один и тот же объект".into(),
                    });
                    continue;
                }
                let source_is_dir = source_metadata.is_dir();
                let target_is_dir = metadata.is_dir();
                if source_is_dir != target_is_dir {
                    blocked.push(TransferBlock {
                        source: source.clone(),
                        reason: "в приёмнике объект с тем же именем, но другого типа".into(),
                    });
                } else {
                    let (source_size, source_modified) = size_and_time(&source_metadata);
                    let (target_size, target_modified) = size_and_time(&metadata);
                    conflicts.push(Conflict {
                        name,
                        source: source.clone(),
                        target: target.to_string_lossy().into_owned(),
                        source_is_dir,
                        target_is_dir,
                        source_size,
                        source_modified,
                        target_size,
                        target_modified,
                    });
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!(
                    "{}: не удалось проверить имя: {error}",
                    target.display()
                ));
            }
        }
    }

    Ok(TransferPreflight { conflicts, blocked })
}

/// Вердикт побайтового сравнения (TC 2.2 «Compare»). Содержимое через IPC не
/// едет: диалогу нужен факт совпадения и размеры, по которым факт объяснён.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareReport {
    pub equal: bool,
    pub left_size: u64,
    pub right_size: u64,
    /// Чем сравнивали. Вердикт даёт штатная утилита ОС, и пользователю важно
    /// видеть именно её, а не нашу интерпретацию.
    pub tool: String,
}

#[tauri::command]
pub async fn compare_contents(left: String, right: String) -> Result<CompareReport, String> {
    spawn_blocking(move || compare_two(&left, &right))
        .await
        .map_err(|error| format!("Сравнение прервано: {error}"))?
}

/// Читает два локальных файла и отвечает код возврата утилиты. Операция только
/// читает, поэтому не встаёт в очередь файловых задач: диалог конфликта ждёт
/// вердикт, пока слот очереди занят передачей.
fn compare_two(left: &str, right: &str) -> Result<CompareReport, String> {
    let mut sizes = Vec::with_capacity(2);
    for path in [left, right] {
        let metadata = fs::metadata(path).map_err(|error| format!("{path}: {error}"))?;
        if !metadata.is_file() {
            return Err(format!("{path}: сравнивать можно только файлы"));
        }
        sizes.push(metadata.len());
    }
    let command = crate::platform::compare_command(left, right);
    let status = crate::platform::quiet_command(&command.program)
        .args(&command.args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|error| format!("{}: {error}", command.program))?;
    let code = status.code();
    if !matches!(code, Some(0) | Some(1)) {
        return Err(format!(
            "{}: сравнение не выполнено (код возврата {code:?})",
            command.program
        ));
    }
    Ok(CompareReport {
        equal: code == Some(0),
        left_size: sizes[0],
        right_size: sizes[1],
        tool: command.program,
    })
}

pub(crate) fn is_hidden(name: &str, metadata: &fs::Metadata) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x2 != 0
    }
    #[cfg(not(windows))]
    {
        let _ = metadata;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::{
        check_create, check_rename, find_transfer as find_transfer_with_base, read_directory_filtered,
        TransferPreflight,
    };
    use std::fs;

    /// Пред-проверка плоского переноса (без сохранения структуры): прежняя форма
    /// вызова, чтобы тесты конфликтов имён не зависели от нового аргумента.
    fn find_transfer(
        sources: &[String],
        destination: &str,
        move_files: bool,
    ) -> Result<TransferPreflight, String> {
        find_transfer_with_base(sources, destination, move_files, "")
    }

    fn paths(root: &std::path::Path, names: &[&str]) -> Vec<String> {
        names
            .iter()
            .map(|name| root.join(name).to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn leftovers_are_reported_only_at_the_top_level() -> Result<(), Box<dyn std::error::Error>> {
        let root = crate::test_sandbox("leftovers");
        let _ = fs::remove_dir_all(&root);
        let docs = root.join("docs");
        fs::create_dir_all(&docs)?;
        for name in [
            ".filer-sync-4242-99-1.tar",
            ".filer-merge-backup-4242-a1b2",
            ".filer-merge-error-4242",
        ] {
            fs::write(docs.join(name), b"junk")?;
        }
        // Staging-копия каталога остаётся папкой с содержимым: считаем её одной
        // записью, вложенные пути в журнале означали бы удвоение счётчика.
        let staged = docs.join(".filer-stage-4242-a1b2-0");
        fs::create_dir(&staged)?;
        fs::write(staged.join("inner.tar"), b"junk")?;
        fs::write(docs.join("notes.txt"), b"keep")?;
        fs::write(docs.join(".gitignore"), b"keep")?;
        // Похожее имя чужой программы префиксом не считается.
        fs::write(docs.join(".filer-stages-backup"), b"keep")?;
        let docs_path = docs.to_string_lossy().into_owned();
        let missing = root.join("gone").to_string_lossy().into_owned();
        let found = super::find_leftovers(&[docs_path.clone(), missing, docs_path]);
        assert_eq!(found.len(), 4, "в списке лишнее: {found:?}");
        assert!(found.iter().all(|path| !path.contains("inner.tar")));
        assert!(found
            .iter()
            .all(|path| path.starts_with(&docs.to_string_lossy().into_owned())));
        for name in [
            ".filer-sync-4242-99-1.tar",
            ".filer-stage-4242-a1b2-0",
            ".filer-merge-backup-4242-a1b2",
            ".filer-merge-error-4242",
        ] {
            assert!(
                found.iter().any(|path| path.ends_with(name)),
                "не назван остаток {name}: {found:?}"
            );
        }
        assert!(
            found.windows(2).all(|pair| pair[0] <= pair[1]),
            "список не отсортирован"
        );
        fs::remove_dir_all(&root)?;
        Ok(())
    }

    #[test]
    fn bookmarks_round_trip_and_overwrite_atomically() -> Result<(), Box<dyn std::error::Error>> {
        let root = crate::test_sandbox("bookmarks-json");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root)?;
        let path = root.join("bookmarks.json");
        let bookmarks = vec![
            super::Bookmark {
                id: "1".into(),
                label: "Дом".into(),
                path: "C:\\Users\\a".into(),
            },
            super::Bookmark {
                id: "2".into(),
                label: "Mac".into(),
                path: "macmini:/tmp".into(),
            },
        ];
        super::export_bookmarks(path.to_string_lossy().into_owned(), bookmarks.clone())?;
        assert_eq!(
            super::import_bookmarks(path.to_string_lossy().into_owned())?,
            bookmarks
        );
        let replacement = vec![bookmarks[1].clone()];
        super::export_bookmarks(path.to_string_lossy().into_owned(), replacement.clone())?;
        assert_eq!(
            super::import_bookmarks(path.to_string_lossy().into_owned())?,
            replacement
        );
        fs::write(&path, b"not-json")?;
        assert!(super::import_bookmarks(path.to_string_lossy().into_owned()).is_err());
        let directory = root.join("folder");
        fs::create_dir(&directory)?;
        fs::write(directory.join("keep.txt"), b"keep")?;
        assert!(super::export_bookmarks(directory.to_string_lossy().into_owned(), vec![]).is_err());
        assert_eq!(fs::read(directory.join("keep.txt"))?, b"keep");
        fs::remove_dir_all(&root)?;
        Ok(())
    }

    #[test]
    fn tab_set_file_keeps_lines_without_stat_and_relative_paths() -> Result<(), Box<dyn std::error::Error>> {
        let root = crate::test_sandbox("tab-set");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root)?;
        let file = root.join("tabs.txt");
        fs::write(
            &file,
            "\u{feff}macmini:/tmp\r\n  /srv/logs  \n\r\nC:\\work\r\nmacmini:/tmp\r\n",
        )?;
        // BOM, CRLF, поля вокруг пути и пустая строка — файл остаётся набором строк,
        // а удалённая форма и Windows-путь не трогаются локальным `stat`.
        assert_eq!(
            super::read_tab_set(&file.to_string_lossy())?,
            vec!["macmini:/tmp", "/srv/logs", "C:\\work", "macmini:/tmp"]
        );

        // Бинарный текст и нулевой символ внутри пути — ошибка, а не молчаливый набор.
        let binary = root.join("binary.txt");
        fs::write(&binary, [0xff_u8, 0xfe, 0x41])?;
        assert!(super::read_tab_set(&binary.to_string_lossy()).is_err());
        let nul = root.join("nul.txt");
        fs::write(&nul, "/tmp/a\0b\n")?;
        assert!(super::read_tab_set(&nul.to_string_lossy()).is_err());

        // Каталог вместо файла и отсутствующий файл — тоже ошибка, а не пустой набор.
        assert!(super::read_tab_set(&root.to_string_lossy()).is_err());
        assert!(super::read_tab_set(&root.join("nope.txt").to_string_lossy()).is_err());

        // Потолок ловит дамп списка файлов, открытый как вкладки.
        let huge = root.join("huge.txt");
        fs::write(&huge, "/tmp/x\n".repeat(super::MAX_TAB_SET + 1))?;
        assert!(super::read_tab_set(&huge.to_string_lossy()).is_err());
        fs::remove_dir_all(&root)?;
        Ok(())
    }

    #[test]
    fn file_list_round_trip_keeps_order_and_marks_missing_entries() -> Result<(), Box<dyn std::error::Error>>
    {
        let root = crate::test_sandbox("file-list");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub"))?;
        fs::write(root.join("one.txt"), b"12345")?;
        fs::write(root.join("sub").join("two.txt"), b"")?;

        let list = root.join("find-list.txt");
        let paths = vec![
            root.join("one.txt").to_string_lossy().into_owned(),
            root.join("sub").to_string_lossy().into_owned(),
        ];
        assert_eq!(
            super::export_file_list(list.to_string_lossy().into_owned(), paths.clone())?,
            2
        );
        // Формат — обычный текст: по пути на строку, файл заканчивается переводом строки.
        assert_eq!(
            fs::read_to_string(&list)?,
            format!("{}\n{}\n", paths[0], paths[1])
        );

        // Загрузка: порядок сохранён, тип и размер взяты из `stat`, каталог помечен каталогом.
        let entries = super::read_file_list(&list.to_string_lossy())?;
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].path, paths[0]);
        assert_eq!(entries[0].size, Some(5));
        assert!(!entries[0].is_dir);
        assert!(entries[1].is_dir);
        assert!(!entries[1].unavailable);

        // CRLF, BOM, пустые строки, дубли и относительные пути от каталога файла.
        let mixed = root.join("mixed.txt");
        fs::write(
            &mixed,
            format!(
                "\u{feff}one.txt\r\n\r\n{}\r\nsub/two.txt\r\n{}\r\n",
                paths[0], paths[0]
            ),
        )?;
        let entries = super::read_file_list(&mixed.to_string_lossy())?;
        assert_eq!(
            entries
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            vec!["one.txt", "two.txt"]
        );

        // Исчезнувший объект остаётся в списке, но помечен недоступным: «списка нет»
        // и «файлы пропали» обязаны читаться по-разному.
        let stale = root.join("stale.txt");
        fs::write(
            &stale,
            format!("{}\n", root.join("gone.txt").to_string_lossy()),
        )?;
        let entries = super::read_file_list(&stale.to_string_lossy())?;
        assert_eq!(entries.len(), 1);
        assert!(entries[0].unavailable);
        assert_eq!(entries[0].name, "gone.txt");

        // Пустой список не затирает прежний файл, каталог вместо файла отклоняется.
        assert!(super::export_file_list(list.to_string_lossy().into_owned(), vec![]).is_err());
        assert_eq!(fs::read_to_string(&list)?, format!("{}\n{}\n", paths[0], paths[1]));
        assert!(super::export_file_list(root.to_string_lossy().into_owned(), paths).is_err());
        assert!(super::read_file_list(&root.join("nope.txt").to_string_lossy()).is_err());
        fs::remove_dir_all(&root)?;
        Ok(())
    }

    #[test]
    fn known_directory_returns_existing_home_and_rejects_unknown_kind() {
        let home = super::known_directory("home".into()).unwrap().unwrap();
        assert!(fs::metadata(home).unwrap().is_dir());
        assert!(super::known_directory("unknown".into()).is_err());
    }

    /// Сравнение содержимого отдаёт вердикт утилиты ОС: совпадение, различие и
    /// отказ на каталоге вместо файла. Различие при одинаковых размерах — тот
    /// случай, который по метаданным пред-проверки выглядит как совпадение.
    #[test]
    fn compare_reports_equal_files_different_files_and_directories() {
        let root = crate::test_sandbox("compare-contents");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("same-a.bin"), b"abcdef").unwrap();
        fs::write(root.join("same-b.bin"), b"abcdef").unwrap();
        fs::write(root.join("other.bin"), b"abcXYZ").unwrap();
        fs::write(root.join("short.bin"), b"abc").unwrap();
        fs::create_dir_all(root.join("folder")).unwrap();

        let left = root.join("same-a.bin").to_string_lossy().into_owned();
        let equal = super::compare_two(
            &left,
            &root.join("same-b.bin").to_string_lossy(),
        )
        .unwrap();
        assert!(equal.equal, "одинаковые файлы названы разными: {equal:?}");
        assert_eq!((equal.left_size, equal.right_size), (6, 6));

        let differ = super::compare_two(&left, &root.join("other.bin").to_string_lossy()).unwrap();
        assert!(
            !differ.equal,
            "разное содержимое при равных размерах названо совпадением"
        );

        let shorter = super::compare_two(&left, &root.join("short.bin").to_string_lossy()).unwrap();
        assert!(!shorter.equal, "разный размер прочитан как совпадение");
        assert_eq!((shorter.left_size, shorter.right_size), (6, 3));

        assert!(
            super::compare_two(&left, &root.join("folder").to_string_lossy()).is_err(),
            "каталог сравнивается как файл"
        );
        assert!(
            super::compare_two(&left, &root.join("absent.bin").to_string_lossy()).is_err(),
            "несуществующий путь не должен выглядеть вердиктом"
        );
    }

    #[test]
    fn dot_names_are_reported_as_hidden() {
        let root = crate::test_sandbox("dot-files");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("visible.txt"), b"x").unwrap();
        fs::write(root.join(".dotfile"), b"x").unwrap();

        let entries = read_directory_filtered(&root.to_string_lossy(), "", true).unwrap();
        let dot = entries
            .iter()
            .find(|entry| entry.name == ".dotfile")
            .unwrap();
        let visible = entries
            .iter()
            .find(|entry| entry.name == "visible.txt")
            .unwrap();
        assert!(dot.hidden);
        assert!(!visible.hidden);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn directory_pages_filter_sort_and_count_before_slicing() {
        let root = crate::test_sandbox("directory-pages");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("folder")).unwrap();
        fs::write(root.join("alpha.txt"), b"a").unwrap();
        fs::write(root.join("beta.txt"), b"bbb").unwrap();
        fs::write(root.join("gamma.txt"), b"gg").unwrap();
        fs::write(root.join(".hidden"), b"h").unwrap();

        let first =
            super::read_directory_page(&root.to_string_lossy(), 0, 2, "name", "asc", "", false)
                .unwrap();
        assert_eq!(first.total, 4);
        assert_eq!(first.offset, 0);
        assert_eq!(first.limit, 2);
        assert_eq!(
            first
                .entries
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            vec!["folder", "alpha.txt"]
        );

        let second =
            super::read_directory_page(&root.to_string_lossy(), 2, 2, "name", "asc", "", false)
                .unwrap();
        assert_eq!(second.total, 4);
        assert_eq!(
            second
                .entries
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            vec!["beta.txt", "gamma.txt"]
        );

        let filtered =
            super::read_directory_page(&root.to_string_lossy(), 0, 10, "size", "desc", "mm", true)
                .unwrap();
        assert_eq!(filtered.total, 1);
        assert_eq!(filtered.entries[0].name, "gamma.txt");

        let with_hidden =
            super::read_directory_page(&root.to_string_lossy(), 0, 10, "name", "asc", "", true)
                .unwrap();
        assert_eq!(with_hidden.total, 5);
        assert!(with_hidden
            .entries
            .iter()
            .any(|entry| entry.name == ".hidden"));

        let past_end =
            super::read_directory_page(&root.to_string_lossy(), 999, 2, "name", "asc", "", false)
                .unwrap();
        assert_eq!(past_end.offset, 4);
        assert!(past_end.entries.is_empty());
        fs::remove_dir_all(&root).unwrap();
    }

    /// Регрессия на «поиск не находит ничего по `*`»: до масок запрос
    /// сравнивался как подстрока, и звёздочка отсекала все имена.
    /// Естественный порядок: числовые группы сравниваются по разрядам, а не
    /// лексикографически, поэтому «2» идёт раньше «10», а ведущие нули не
    /// ломают сравнение значений.
    #[test]
    fn natural_cmp_orders_numeric_runs_by_value() {
        use std::cmp::Ordering;
        assert_eq!(super::natural_cmp("img2", "img10"), Ordering::Less);
        assert_eq!(super::natural_cmp("img10", "img2"), Ordering::Greater);
        assert_eq!(super::natural_cmp("a01", "a1"), Ordering::Equal);
        assert_eq!(super::natural_cmp("файл9.txt", "файл10.txt"), Ordering::Less);
        assert_eq!(super::natural_cmp("Chapter 2", "chapter 10"), Ordering::Less);
        // Без цифр — прежнее регистронезависимое сравнение.
        assert_eq!(super::natural_cmp("Beta", "alpha"), Ordering::Greater);
        // Более короткое имя-префикс идёт раньше.
        assert_eq!(super::natural_cmp("file", "file-2"), Ordering::Less);
    }

    /// Регрессия на «listing сортирует как ls, а не как человек»: панель по
    /// имени должна показывать 2 раньше 10 внутри группы файлов.
    #[test]
    fn directory_page_sorts_names_naturally() {
        let root = crate::test_sandbox("natural-sort");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for name in ["img10.png", "img2.png", "img1.png", "notes.txt"] {
            fs::write(root.join(name), b"x").unwrap();
        }
        let page =
            super::read_directory_page(&root.to_string_lossy(), 0, 10, "name", "asc", "", false)
                .unwrap();
        assert_eq!(
            page.entries
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            vec!["img1.png", "img2.png", "img10.png", "notes.txt"]
        );
        fs::remove_dir_all(&root).unwrap();
    }

    /// Тот же порядок должен оставаться связкой, когда выбран другой ключ: при
    /// равных размерах панель не имеет права возвращаться к лексикографическому
    /// `img10` раньше `img2` (зеркало `naturalCompare` делает именно так).
    #[test]
    fn directory_page_ties_equal_sizes_naturally() {
        let root = crate::test_sandbox("natural-sort-tie");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for name in ["img10.png", "img2.png", "img1.png"] {
            fs::write(root.join(name), b"x").unwrap();
        }
        let page =
            super::read_directory_page(&root.to_string_lossy(), 0, 10, "size", "asc", "", false)
                .unwrap();
        assert_eq!(
            page.entries
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            vec!["img1.png", "img2.png", "img10.png"]
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn directory_filter_accepts_masks_and_star() {
        let root = crate::test_sandbox("directory-mask");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("notes.txt")).unwrap();
        fs::write(root.join("alpha.txt"), b"a").unwrap();
        fs::write(root.join("beta.log"), b"b").unwrap();
        fs::write(root.join("archive.txt.bak"), b"c").unwrap();
        let path = root.to_string_lossy().into_owned();

        let names = |query: &str| {
            super::read_directory_page(&path, 0, 10, "name", "asc", query, false)
                .unwrap()
                .entries
                .iter()
                .map(|entry| entry.name.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(names("*").len(), 4);
        // Маска покрывает имя целиком, поэтому `.bak` в хвосте не проходит;
        // каталог с подходящим именем остаётся и стоит перед файлами — так же,
        // как в обычном списке панели.
        assert_eq!(names("*.txt"), vec!["notes.txt", "alpha.txt"]);
        assert_eq!(
            names("*.txt;*.log"),
            vec!["notes.txt", "alpha.txt", "beta.log"]
        );
        assert_eq!(names("beta?"), Vec::<String>::new());
        assert_eq!(names(" ALPHA "), vec!["alpha.txt"]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn selection_expands_beyond_page_limit_with_same_filter() {
        let root = crate::test_sandbox("selection-scope");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for index in 0..205 {
            fs::write(root.join(format!("file-{index:03}.txt")), b"x").unwrap();
        }
        fs::write(root.join(".hidden"), b"h").unwrap();

        let entries = super::resolve_selection(&root.to_string_lossy(), "", false).unwrap();
        assert_eq!(entries.len(), 205);
        assert!(entries.iter().all(|entry| !entry.hidden));
        let filtered =
            super::resolve_selection(&root.to_string_lossy(), "FILE-001", false).unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].name, "file-001.txt");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn directory_limit_fails_instead_of_exhausting_memory() {
        let error = super::ensure_directory_limit(super::MAX_DIRECTORY_ENTRIES + 1).unwrap_err();
        assert!(error.contains("Используйте поиск"));
    }

    #[test]
    fn selection_limit_fails_instead_of_returning_partial_paths() {
        let error = super::ensure_selection_limit(super::MAX_SELECTION_ENTRIES + 1).unwrap_err();
        assert!(error.contains("Сузьте поиск"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_hidden_attribute_is_reported() {
        use std::process::Command;

        let root = crate::test_sandbox("hidden-files");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("hidden.txt"), b"x").unwrap();
        let status = Command::new("attrib.exe")
            .arg("+h")
            .arg(root.join("hidden.txt"))
            .status()
            .unwrap();
        assert!(status.success());

        let entries = read_directory_filtered(&root.to_string_lossy(), "", true).unwrap();
        let hidden = entries
            .iter()
            .find(|entry| entry.name == "hidden.txt")
            .unwrap();
        assert!(hidden.hidden);
        fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_local_names_are_rejected_instead_of_rewritten() {
        use std::ffi::OsString;
        use std::os::unix::ffi::OsStringExt;

        let root = crate::test_sandbox("non-utf8-name");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let name = OsString::from_vec(b"bad-\xff".to_vec());
        let path = root.join(&name);
        // macOS/APFS может отказать в создании такого имени ещё до чтения каталога.
        if fs::write(&path, b"x").is_err() {
            assert!(!path.exists(), "ОС создала файл, но вернула ошибку");
            fs::remove_dir_all(&root).unwrap();
            return;
        }
        let error = super::read_directory_filtered(&root.to_string_lossy(), "", true).unwrap_err();
        assert!(error.contains("UTF-8"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn reports_only_compatible_occupied_names() {
        let root = crate::test_sandbox("conflict");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(source.join("c")).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("a.txt"), b"x").unwrap();
        fs::write(source.join("b.txt"), b"x").unwrap();
        fs::write(destination.join("a.txt"), b"yyyy").unwrap();
        fs::create_dir_all(destination.join("c")).unwrap();

        let sources = paths(&source, &["a.txt", "b.txt", "c"]);
        let preflight = find_transfer(&sources, &destination.to_string_lossy(), false).unwrap();

        let names: Vec<&str> = preflight
            .conflicts
            .iter()
            .map(|conflict| conflict.name.as_str())
            .collect();
        assert_eq!(names, vec!["a.txt", "c"]);
        assert!(!preflight.conflicts[0].source_is_dir);
        assert!(!preflight.conflicts[0].target_is_dir);
        assert!(preflight.conflicts[1].source_is_dir);
        assert!(preflight.conflicts[1].target_is_dir);
        // TC 2.2: диалог показывает обе стороны, поэтому пред-проверка различает
        // источник и приёмник по размеру, а каталог оставляет без размера.
        assert_eq!(preflight.conflicts[0].source_size, Some(1));
        assert_eq!(preflight.conflicts[0].target_size, Some(4));
        assert!(preflight.conflicts[0].source_modified.is_some());
        assert!(preflight.conflicts[0].target_modified.is_some());
        assert_eq!(preflight.conflicts[1].source_size, None);
        assert_eq!(preflight.conflicts[1].target_size, None);
        assert!(preflight.blocked.is_empty());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn destination_inside_source_is_blocked() {
        let root = crate::test_sandbox("inside-source");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = source.join("nested");
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("a.txt"), b"x").unwrap();

        let preflight = find_transfer(
            &[source.to_string_lossy().into_owned()],
            &destination.to_string_lossy(),
            false,
        )
        .unwrap();

        assert!(preflight.conflicts.is_empty());
        assert_eq!(preflight.blocked.len(), 1);
        assert!(preflight.blocked[0].reason.contains("внутрь самого себя"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn destination_must_be_an_existing_directory() {
        let root = crate::test_sandbox("bad-destination");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("a.txt"), b"x").unwrap();
        let destination = root.join("not-a-directory.txt");
        fs::write(&destination, b"x").unwrap();

        let error = find_transfer(
            &[source.join("a.txt").to_string_lossy().into_owned()],
            &destination.to_string_lossy(),
            false,
        )
        .unwrap_err();

        assert!(error.contains("приёмник не является каталогом"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn different_types_are_blocked_and_directory_moves_become_conflicts() {
        let root = crate::test_sandbox("blocked-conflicts");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(source.join("folder")).unwrap();
        fs::create_dir_all(source.join("tree")).unwrap();
        fs::create_dir_all(destination.join("folder")).unwrap();
        fs::create_dir_all(destination.join("tree")).unwrap();
        fs::write(source.join("file.txt"), b"x").unwrap();
        fs::create_dir_all(destination.join("file.txt")).unwrap();

        let preflight = find_transfer(
            &paths(&source, &["file.txt", "folder", "tree"]),
            &destination.to_string_lossy(),
            true,
        )
        .unwrap();

        assert_eq!(preflight.conflicts.len(), 2);
        assert_eq!(preflight.blocked.len(), 1);
        assert!(preflight.blocked[0].reason.contains("другого типа"));
        assert!(preflight
            .conflicts
            .iter()
            .all(|conflict| conflict.source_is_dir && conflict.target_is_dir));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn source_equal_to_target_is_blocked() {
        let root = crate::test_sandbox("same-target");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        fs::create_dir_all(&source).unwrap();
        let file = source.join("a.txt");
        fs::write(&file, b"x").unwrap();

        let preflight = find_transfer(
            &[file.to_string_lossy().into_owned()],
            &source.to_string_lossy(),
            true,
        )
        .unwrap();

        assert!(preflight.conflicts.is_empty());
        assert_eq!(preflight.blocked.len(), 1);
        assert!(preflight.blocked[0].reason.contains("один и тот же объект"));
        fs::remove_dir_all(&root).unwrap();
    }

    /// Два источника с одинаковым именем приходят в одну точку приёмника:
    /// второй перетирает первый, и задача всё равно сообщает об успехе.
    #[test]
    fn duplicate_source_names_are_blocked_before_transfer() {
        let root = crate::test_sandbox("duplicate-names");
        let _ = fs::remove_dir_all(&root);
        let left = root.join("left");
        let right = root.join("right");
        let destination = root.join("dst");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(left.join("notes.txt"), b"left").unwrap();
        fs::write(right.join("notes.txt"), b"right").unwrap();
        fs::write(right.join("unique.log"), b"only").unwrap();

        let preflight = find_transfer(
            &[
                left.join("notes.txt").to_string_lossy().into_owned(),
                right.join("notes.txt").to_string_lossy().into_owned(),
                right.join("unique.log").to_string_lossy().into_owned(),
            ],
            &destination.to_string_lossy(),
            false,
        )
        .unwrap();

        assert_eq!(preflight.blocked.len(), 2);
        assert!(preflight.blocked.iter().all(|entry| {
            entry
                .reason
                .contains("несколько источников с именем notes.txt")
        }));
        // Конфликт не рождается: объекты даже не доходят до публикации.
        assert!(preflight.conflicts.is_empty());
        fs::remove_dir_all(&root).unwrap();
    }

    /// TC 2.3: с сохранением относительных путей одно имя в двух подкаталогах — не
    /// столкновение, а два разных пути приёмника. Проверка обязана сравнивать пути
    /// целиком, иначе пред-проверка блокировала бы заведомо чистую операцию.
    #[test]
    fn relative_transfer_compares_whole_subpaths() {
        let root = crate::test_sandbox("relative-preflight");
        let _ = fs::remove_dir_all(&root);
        let left = root.join("a");
        let right = root.join("b");
        let destination = root.join("dst");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(left.join("x.txt"), b"left").unwrap();
        fs::write(right.join("x.txt"), b"right").unwrap();
        let sources = vec![
            left.join("x.txt").to_string_lossy().into_owned(),
            right.join("x.txt").to_string_lossy().into_owned(),
        ];
        let root_path = root.to_string_lossy().into_owned();
        let dst_path = destination.to_string_lossy().into_owned();

        // Плоский режим по-прежнему видит столкновение имён.
        let flat = find_transfer(&sources, &dst_path, false).unwrap();
        assert_eq!(flat.blocked.len(), 2, "плоский режим перестал ловить имена");

        let clean = find_transfer_with_base(&sources, &dst_path, false, &root_path).unwrap();
        assert!(
            clean.conflicts.is_empty() && clean.blocked.is_empty(),
            "относительные пути ложно столкнулись: {clean:?}"
        );

        // Совпадение уже с путём приёмника — конфликт, и назван он должен быть
        // относительным путём, а не именем файла: пользователь выбирает действие
        // для `b/x.txt`, а не для абстрактного `x.txt`.
        fs::create_dir_all(destination.join("b")).unwrap();
        fs::write(destination.join("b").join("x.txt"), b"old").unwrap();
        let nested = find_transfer_with_base(&sources, &dst_path, false, &root_path).unwrap();
        assert!(nested.blocked.is_empty(), "чистый путь заблокирован: {nested:?}");
        assert_eq!(nested.conflicts.len(), 1, "пропущен вложенный конфликт");
        assert_eq!(nested.conflicts[0].name, "b/x.txt");
        assert!(
            nested.conflicts[0].target.ends_with("x.txt")
                && nested.conflicts[0].target.contains('b'),
            "приёмник конфликта назван не по относительному пути: {}",
            nested.conflicts[0].target
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn missing_source_is_an_error_not_an_empty_conflict_list() {
        let root = crate::test_sandbox("missing-source");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();

        let error = find_transfer(
            &[source.join("missing.txt").to_string_lossy().into_owned()],
            &destination.to_string_lossy(),
            false,
        )
        .unwrap_err();

        assert!(error.contains("missing.txt"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn create_preflight_distinguishes_missing_existing_and_types(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let root = crate::test_sandbox("create-preflight");
        let _ = fs::remove_dir_all(&root);
        let parent = root.join("files");
        fs::create_dir_all(&parent)?;
        let directory = parent.join("folder");
        let file = parent.join("a.txt");

        let free = check_create(&directory.to_string_lossy(), true)?;
        assert_eq!(
            free,
            super::CreatePreflight {
                exists: false,
                compatible: true
            }
        );

        fs::create_dir(&directory)?;
        let existing_directory = check_create(&directory.to_string_lossy(), true)?;
        assert!(existing_directory.exists && existing_directory.compatible);
        let wrong_file_type = check_create(&directory.to_string_lossy(), false)?;
        assert!(wrong_file_type.exists && !wrong_file_type.compatible);

        fs::write(&file, b"keep")?;
        let existing_file = check_create(&file.to_string_lossy(), false)?;
        assert!(existing_file.exists && existing_file.compatible);
        let wrong_directory_type = check_create(&file.to_string_lossy(), true)?;
        assert!(wrong_directory_type.exists && !wrong_directory_type.compatible);
        fs::remove_dir_all(&root)?;
        Ok(())
    }

    #[test]
    fn rename_checks_free_name_conflict_same_path_and_type(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let root = crate::test_sandbox("rename-preflight");
        let _ = fs::remove_dir_all(&root);
        let directory = root.join("files");
        fs::create_dir_all(&directory)?;
        let source = directory.join("a.txt");
        let target = directory.join("b.txt");
        fs::write(&source, b"source")?;

        let free = check_rename(&source.to_string_lossy(), &target.to_string_lossy())?;
        assert_eq!(
            free,
            super::RenamePreflight {
                exists: false,
                same: false,
                compatible: true
            }
        );

        fs::write(&target, b"target")?;
        let conflict = check_rename(&source.to_string_lossy(), &target.to_string_lossy())?;
        assert_eq!(
            conflict,
            super::RenamePreflight {
                exists: true,
                same: false,
                compatible: true
            }
        );

        let same = check_rename(&source.to_string_lossy(), &source.to_string_lossy())?;
        assert!(same.exists && same.same && same.compatible);

        fs::remove_file(&target)?;
        fs::create_dir(&target)?;
        let mismatch = check_rename(&source.to_string_lossy(), &target.to_string_lossy())?;
        assert!(mismatch.exists && !mismatch.compatible);
        fs::remove_dir_all(&root)?;
        Ok(())
    }

    #[test]
    fn rename_must_stay_in_one_directory() {
        let root = crate::test_sandbox("rename-parent");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src/a.txt");
        let target = root.join("dst/b.txt");
        fs::create_dir_all(source.parent().unwrap()).unwrap();
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&source, b"x").unwrap();

        let error = check_rename(&source.to_string_lossy(), &target.to_string_lossy()).unwrap_err();

        assert!(error.contains("внутри одного каталога"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn clean_transfer_has_no_conflicts_or_blocks() -> Result<(), Box<dyn std::error::Error>> {
        let root = crate::test_sandbox("clean-transfer");
        let _ = fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("a.txt"), b"x").unwrap();

        let preflight = find_transfer(
            &paths(&source, &["a.txt"]),
            &destination.to_string_lossy(),
            false,
        )?;
        assert_eq!(
            preflight,
            TransferPreflight {
                conflicts: vec![],
                blocked: vec![]
            }
        );
        fs::remove_dir_all(&root)?;
        Ok(())
    }

    #[test]
    fn snapshot_returns_live_metadata_and_survives_a_directory() {
        let root = crate::test_sandbox("snapshot-object");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let file = root.join("заметка.txt");
        fs::write(&file, b"abcdef").unwrap();
        let before = super::object_snapshot(&file.to_string_lossy()).expect("файл должен сняться");
        assert_eq!(before.name, "заметка.txt");
        assert!(!before.is_dir, "файл попался каталогом: {before:?}");
        assert_eq!(before.size, Some(6), "размер не совпал с записью: {before:?}");
        assert!(before.modified.is_some(), "ОС не отдала время: {before:?}");
        assert!(!before.unavailable, "живой объект помечен недоступным");
        assert_eq!(before.extension.as_deref(), Some("txt"));
        // Каталог остаётся каталогом без размера — как в списке панели.
        let dir = super::object_snapshot(&root.to_string_lossy()).expect("каталог должен сняться");
        assert!(dir.is_dir, "каталог попался файлом: {dir:?}");
        assert_eq!(dir.size, None, "у каталога появился размер: {dir:?}");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn snapshot_of_a_vanished_object_is_a_result_not_an_error() {
        let root = crate::test_sandbox("snapshot-vanished");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let gone = root.join("был-и-пропал.txt");
        let entry = super::object_snapshot(&gone.to_string_lossy())
            .expect("исчезновение объекта — результат сверки, а не ошибка");
        assert!(entry.unavailable, "пропавший файл не помечен: {entry:?}");
        assert_eq!(entry.name, "был-и-пропал.txt", "имя потерялось: {entry:?}");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn snapshot_refuses_empty_and_remote_addresses() {
        let empty = super::object_snapshot("   ").expect_err("пустой путь принят");
        assert!(empty.contains("путь пуст"), "пустой путь: {empty}");
        // Удалённый адрес отвергается: локальный stat на нём всегда «не найден»,
        // и сверка сняла бы живую строку удалённой панели.
        let remote = super::object_snapshot("macmini:/tmp/файл.txt").expect_err("удалённый путь принят");
        assert!(remote.contains("macmini"), "хост не назван: {remote}");
        // Диск Windows — не хост: такой путь обязан дойти до stat.
        assert!(super::object_snapshot("C:\\Temp\\нет.txt").is_ok());
    }
}
