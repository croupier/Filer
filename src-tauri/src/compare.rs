//! Сравнение каталогов двух панелей — строка 2.11 плана переноса Total Commander.
//!
//! Поведение взято из декомпилированной справки донора (`TOTALCMD.CHM`):
//! * `options_compare.htm`: «Compares the contents of the source and destination
//!   directory. Newer files are selected. Files missing in one directory are also
//!   selected in the other. **Only newer files are marked, not all differing
//!   files.**» — то есть объект с тем же временем правки и другими байтами донор
//!   не отмечает, и мы его не отмечаем: отдельная корзина `sizeOnly` в сводке.
//! * `whats_new.htm`: `cm_CompareDirs` и `cm_CompareDirsWithSubdirs` — плоское
//!   сравнение и сравнение с подкаталогами, значит `deep` входит в контракт.
//!
//! Код только читает диск: ни планирования, ни удаления. Панели применяют вердикты
//! сами — здесь нет знания о том, какая панель активна и что в ней открыто.

use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Записей на одну сторону: больше — диалог сводки невозможно прочитать, а IPC
/// пакет станет сопоставимым по размеру с самим списком.
pub const MAX_COMPARE_ENTRIES: usize = 50_000;

/// Дальше этого уровня вложенности не идём — тот же потолок, что и у обхода
/// поиска (`search::MAX_SEARCH_DEPTH`), чтобы поведение дерева не расходилось
/// между двумя местами, где мы его читаем.
pub const MAX_COMPARE_DEPTH: usize = 48;

/// Чем отличается пара объектов. Вердикт относительный: он описывает строку
/// конкретной стороны, поэтому `Newer` в левой панели и `Older` в правой — это
/// одно и то же различие, увидленное с каждой стороны.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// Пара совпала по времени, а для каталога — просто факт присутствия с обеих сторон.
    Same,
    /// Здесь есть, на той стороне нет. Донор отмечает такой объект.
    OnlyHere,
    /// Этот объект новее своей пары. Донор отмечает.
    Newer,
    /// Этот объект старше своей пары: донор его не отмечает, иначе выделение
    /// превратилось бы в «всё разное».
    Older,
    /// Время совпадает (или неизвестно с одной из сторон), а размер разный.
    /// Единственная корзина, которая попадает в сводку, но не в выделение.
    SizeOnly,
    /// По этому пути с одной стороны каталог, с другой — файл. Отмечается на обеих
    /// сторонах: перенос здесь означает удаление объекта другого типа, и молчать об
    /// этом нельзя, а назвать его «новее» было бы неверно.
    Conflict,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRow {
    /// Абсолютный путь на своей стороне: панель работает абсолютными путями,
    /// относительные ей пришлось бы склеивать с корнем и разделителем.
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    /// Размер и `modified` в миллисекундах — те же единицы, что отдаёт
    /// `files::LocalEntry`. Нужны затем, что панель отмечает различия всего
    /// каталога, а на экране лежит одна страница списка: без этих полей вне
    /// страницы нечем было бы наполнить выделение, и `F5` молча перенёс бы
    /// только видимую часть.
    pub size: Option<u64>,
    pub modified: Option<u64>,
    /// Флаг «только чтение» той же стороны, что и список панели: по выделенному
    /// вне страницы объекту будет диалог конфликта, и он не имеет права узнать там
    /// защиту, которой нет в листинге, или потерять существующую.
    pub read_only: bool,
    pub verdict: Verdict,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffCounts {
    pub same: usize,
    pub only_here: usize,
    pub newer: usize,
    pub older: usize,
    pub size_only: usize,
    /// Каталог против файла по одному относительному пути.
    pub conflict: usize,
    /// Объекты той стороны, которых нет здесь: их нельзя ни выделить, ни
    /// скопировать, поэтому они отдельно от строк списка.
    pub missing_there: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSide {
    pub root: String,
    pub rows: Vec<DiffRow>,
    pub missing: Vec<MissingRow>,
    pub counts: DiffCounts,
    /// Достигнут потолок записей или глубины — выделение неполное.
    pub truncated: bool,
}

/// Строка-пропуск: объект есть на той стороне, здесь его нет. `path` — путь на
/// той стороне, чтобы по нему можно было открыть объект, а не только назвать его.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingRow {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareOutcome {
    pub left: DiffSide,
    pub right: DiffSide,
    pub deep: bool,
    pub warnings: Vec<String>,
}

/// Что лежит в паре для сравнения. Время — `None`, если ОС его не отдала:
/// выдумывать «новее» по нулям нельзя, такая пара уходит в `size_only`.
/// Единица — миллисекунды от эпохи, как в `files::LocalEntry`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Item {
    is_dir: bool,
    size: Option<u64>,
    modified: Option<u64>,
    read_only: bool,
}

/// Чтение стороны. Ключ — путь относительно корня с прямыми слэшами: он нужен
/// только для сопряжения двух деревьев, наружу идут абсолютные пути.
///
/// Симлинки и junction'ы пропускаем по той же причине, по которой их пропускает
/// план переноса (`sync::walk`): и Robocopy с `/XJ`, и rsync без `-L` их не
/// переносят, иначе сравнение обещало бы различие, которое переносить нечем.
fn list_side(
    root: &Path,
    deep: bool,
    show_hidden: bool,
    warnings: &mut Vec<String>,
) -> (BTreeMap<String, Item>, bool) {
    let mut items: BTreeMap<String, Item> = BTreeMap::new();
    let mut truncated = false;
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];

    while let Some((directory, depth)) = stack.pop() {
        let read = match fs::read_dir(&directory) {
            Ok(read) => read,
            Err(error) => {
                warnings.push(format!("{}: {error}", directory.display()));
                continue;
            }
        };
        for entry in read {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    warnings.push(format!("{}: {error}", directory.display()));
                    continue;
                }
            };
            if items.len() >= MAX_COMPARE_ENTRIES {
                truncated = true;
                break;
            }
            let path = entry.path();
            let Ok(metadata) = path.symlink_metadata() else {
                warnings.push(format!("{}: метаданные недоступны", path.display()));
                continue;
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !show_hidden && crate::files::is_hidden(&name, &metadata) {
                continue;
            }
            let is_dir = metadata.is_dir();
            // `size_and_time` — та же функция, что наполняет список панели: размер
            // каталога остаётся `None`, а время отсутствует, когда ОС его не
            // отдаёт. Своя арифметика времени здесь означала бы, что «новее»
            // считается в одних единицах, а показывается в других.
            let (size, modified) = crate::files::size_and_time(&metadata);
            let relative = path
                .strip_prefix(root)
                .unwrap_or(path.as_path())
                .to_string_lossy()
                .replace('\\', "/");
            items.insert(
                relative,
                Item {
                    is_dir,
                    size,
                    modified,
                    read_only: metadata.permissions().readonly(),
                },
            );
            if deep && is_dir {
                if depth + 1 >= MAX_COMPARE_DEPTH {
                    truncated = true;
                } else {
                    stack.push((path, depth + 1));
                }
            }
        }
    }

    (items, truncated)
}

/// Вердикты пары. Каталоги не сравниваются по времени: их `modified` меняется от
/// любой записи внутри, и «новее» у каталога не значит, что он интересен
/// пользователю как объект переноса.
fn verdicts_of(left: &Item, right: &Item) -> (Verdict, Verdict) {
    if left.is_dir != right.is_dir {
        return (Verdict::Conflict, Verdict::Conflict);
    }
    if left.is_dir {
        return (Verdict::Same, Verdict::Same);
    }
    match (left.modified, right.modified) {
        (Some(left_time), Some(right_time)) if left_time != right_time => {
            if left_time > right_time {
                (Verdict::Newer, Verdict::Older)
            } else {
                (Verdict::Older, Verdict::Newer)
            }
        }
        _ => {
            if left.size != right.size {
                (Verdict::SizeOnly, Verdict::SizeOnly)
            } else {
                (Verdict::Same, Verdict::Same)
            }
        }
    }
}

fn join_path(root: &Path, relative: &str) -> String {
    let mut path = root.to_path_buf();
    for part in relative.split('/') {
        if !part.is_empty() {
            path.push(part);
        }
    }
    path.to_string_lossy().into_owned()
}

fn file_name_of(relative: &str) -> String {
    relative
        .rsplit('/')
        .next()
        .filter(|value| !value.is_empty())
        .unwrap_or(relative)
        .to_string()
}

fn row_of(root: &Path, relative: &str, item: &Item, verdict: Verdict) -> DiffRow {
    DiffRow {
        path: join_path(root, relative),
        name: file_name_of(relative),
        is_dir: item.is_dir,
        size: item.size,
        modified: item.modified,
        read_only: item.read_only,
        verdict,
    }
}

fn missing_of(root: &Path, relative: &str, item: &Item) -> MissingRow {
    MissingRow {
        path: join_path(root, relative),
        name: file_name_of(relative),
        is_dir: item.is_dir,
    }
}

/// Сопряжение двух деревьев. Порядок строк — по относительному пути, чтобы
/// одинаковый состав давал одинаковый ответ независимо от порядка чтения каталога.
pub fn diff_trees(
    left_root: &Path,
    left: &BTreeMap<String, Item>,
    right_root: &Path,
    right: &BTreeMap<String, Item>,
) -> (Vec<DiffRow>, Vec<DiffRow>, Vec<MissingRow>, Vec<MissingRow>) {
    let mut left_rows = Vec::new();
    let mut right_rows = Vec::new();
    let mut left_missing = Vec::new();
    let mut right_missing = Vec::new();

    for (relative, item) in left {
        match right.get(relative) {
            None => {
                left_rows.push(row_of(left_root, relative, item, Verdict::OnlyHere));
                right_missing.push(missing_of(left_root, relative, item));
            }
            Some(other) => {
                let (left_verdict, right_verdict) = verdicts_of(item, other);
                left_rows.push(row_of(left_root, relative, item, left_verdict));
                right_rows.push(row_of(right_root, relative, other, right_verdict));
            }
        }
    }

    for (relative, item) in right {
        if left.contains_key(relative) {
            continue;
        }
        right_rows.push(row_of(right_root, relative, item, Verdict::OnlyHere));
        left_missing.push(missing_of(right_root, relative, item));
    }

    (left_rows, right_rows, left_missing, right_missing)
}

fn refuse_side(label: &str, value: &str) -> Option<String> {
    if crate::sync::Endpoint::parse(value).is_remote() {
        return Some(format!(
            "Сравнение: {label} каталог «{value}» на удалённой машине — слой удалённого \
             сравнения не сделан (BACKLOG #227)"
        ));
    }
    let path = Path::new(value);
    match path.symlink_metadata() {
        Ok(metadata) if metadata.is_dir() => None,
        Ok(_) => Some(format!("Сравнение: {label} каталог «{value}» — это не каталог")),
        Err(_) => Some(format!("Сравнение: {label} каталог «{value}» недоступен")),
    }
}

/// Сборка ответа: чтение обеих сторон и сопряжение. Отдельная функция, чтобы
/// тесты проверяли правило без Tauri-обёртки.
pub fn compare_dirs(left: &str, right: &str, deep: bool, show_hidden: bool) -> Result<CompareOutcome, String> {
    if let Some(error) = refuse_side("левый", left).or_else(|| refuse_side("правый", right)) {
        return Err(error);
    }
    if left == right {
        return Err("Сравнение: обе панели открыты в одном каталоге".to_string());
    }

    let mut warnings = Vec::new();
    let left_path = PathBuf::from(left);
    let right_path = PathBuf::from(right);
    let (left_items, left_truncated) = list_side(&left_path, deep, show_hidden, &mut warnings);
    let (right_items, right_truncated) = list_side(&right_path, deep, show_hidden, &mut warnings);
    let (left_rows, right_rows, left_missing, right_missing) =
        diff_trees(&left_path, &left_items, &right_path, &right_items);

    let left_counts = counts_of(&left_rows, left_missing.len());
    let right_counts = counts_of(&right_rows, right_missing.len());

    Ok(CompareOutcome {
        left: DiffSide {
            root: left.to_string(),
            rows: left_rows,
            missing: left_missing,
            counts: left_counts,
            truncated: left_truncated,
        },
        right: DiffSide {
            root: right.to_string(),
            rows: right_rows,
            missing: right_missing,
            counts: right_counts,
            truncated: right_truncated,
        },
        deep,
        warnings,
    })
}

fn counts_of(rows: &[DiffRow], missing_there: usize) -> DiffCounts {
    let mut counts = DiffCounts {
        missing_there,
        ..Default::default()
    };
    for row in rows {
        match row.verdict {
            Verdict::Same => counts.same += 1,
            Verdict::OnlyHere => counts.only_here += 1,
            Verdict::Newer => counts.newer += 1,
            Verdict::Older => counts.older += 1,
            Verdict::SizeOnly => counts.size_only += 1,
            Verdict::Conflict => counts.conflict += 1,
        }
    }
    counts
}

/// Сравнение каталогов панелей. Чтение дорогое (System32 — тысячи записей),
/// поэтому команда уходит в `spawn_blocking`, как листинг и план.
#[tauri::command]
pub async fn compare_directories(
    left: String,
    right: String,
    deep: bool,
    show_hidden: bool,
) -> Result<CompareOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || compare_dirs(&left, &right, deep, show_hidden))
        .await
        .map_err(|error| format!("Сравнение прервано: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{FileTimes, OpenOptions};
    use std::time::{Duration, UNIX_EPOCH};

    fn touch(root: &Path, relative: &str, bytes: usize, modified: u64) {
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&path, vec![b'x'; bytes]).unwrap();
        let file = OpenOptions::new().write(true).open(&path).unwrap();
        file.set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(modified)))
            .unwrap();
    }

    fn compare(left: &Path, right: &Path, deep: bool) -> CompareOutcome {
        compare_dirs(&left.to_string_lossy(), &right.to_string_lossy(), deep, true)
            .expect("сравнение не выполнилось")
    }

    fn verdict(rows: &[DiffRow], name: &str) -> Verdict {
        rows.iter()
            .find(|row| row.name == name)
            .unwrap_or_else(|| panic!("нет строки {name}"))
            .verdict
    }

    fn names(rows: &[DiffRow]) -> Vec<String> {
        rows.iter().map(|row| row.name.clone()).collect()
    }

    fn missing_names(rows: &[MissingRow]) -> Vec<String> {
        rows.iter().map(|row| row.name.clone()).collect()
    }

    fn pair(tag: &str) -> (PathBuf, PathBuf) {
        let root = crate::test_sandbox(tag);
        let left = root.join("left");
        let right = root.join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        (left, right)
    }

    #[test]
    fn newer_older_and_missing_split_the_two_sides() {
        let (left, right) = pair("compare-basic");
        touch(&left, "fresh.txt", 4, 1_800_000_000);
        touch(&right, "fresh.txt", 4, 1_700_000_000);
        touch(&left, "only_left.txt", 2, 1_700_000_000);
        touch(&left, "same.txt", 3, 1_600_000_000);
        touch(&right, "same.txt", 3, 1_600_000_000);

        let outcome = compare(&left, &right, false);
        assert_eq!(verdict(&outcome.left.rows, "fresh.txt"), Verdict::Newer);
        assert_eq!(verdict(&outcome.right.rows, "fresh.txt"), Verdict::Older);
        assert_eq!(verdict(&outcome.left.rows, "only_left.txt"), Verdict::OnlyHere);
        assert_eq!(verdict(&outcome.left.rows, "same.txt"), Verdict::Same);
        assert_eq!(missing_names(&outcome.right.missing), vec!["only_left.txt".to_string()]);
        assert!(outcome.left.missing.is_empty());
        assert_eq!(outcome.left.counts.only_here, 1);
        assert_eq!(outcome.left.counts.newer, 1);
        assert_eq!(outcome.left.counts.older, 0);
        assert_eq!(outcome.right.counts.older, 1);
        // Пропуск считается у стороны, которой не хватает: в левой панели объект есть.
        assert_eq!(outcome.left.counts.missing_there, 0);
        assert_eq!(outcome.right.counts.missing_there, 1);
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }

    #[test]
    fn rows_carry_the_metadata_a_panel_needs_for_off_page_marks() {
        let (left, right) = pair("compare-metadata");
        touch(&left, "fresh.txt", 7, 1_800_000_000);
        touch(&right, "fresh.txt", 4, 1_700_000_000);
        // Флаг «только чтение» — такие же метаданные строки, как размер и время:
        // вне загруженной страницы панель больше негде его возьмёт.
        let fresh = left.join("fresh.txt");
        let mut readonly = fs::metadata(&fresh).unwrap().permissions();
        readonly.set_readonly(true);
        fs::set_permissions(&fresh, readonly).unwrap();
        fs::create_dir_all(left.join("sub")).unwrap();
        fs::create_dir_all(right.join("sub")).unwrap();

        let outcome = compare(&left, &right, false);
        let file = outcome
            .left
            .rows
            .iter()
            .find(|row| row.name == "fresh.txt")
            .expect("нет строки свежего файла");
        // Миллисекунды от эпохи, как у `files::LocalEntry`: панель собирает из
        // строки обычный `FileEntry`, и расхождение единиц спрятало бы «новее»
        // в диалоге конфликта, где время показывается в человеческом виде.
        assert_eq!(file.modified, Some(1_800_000_000_000));
        assert_eq!(file.size, Some(7));
        assert!(file.read_only);
        // Другая сторона того же имени читается на запись: флаг приходит из её
        // метаданных, а не переезжает по относительному пути.
        let other = outcome
            .right
            .rows
            .iter()
            .find(|row| row.name == "fresh.txt")
            .expect("нет строки свежего файла справа");
        assert!(!other.read_only);
        // Каталог остаётся без размера — иначе выделенный вне страницы каталог
        // попал бы в операцию с нулём вместо прочерка.
        let dir = outcome
            .left
            .rows
            .iter()
            .find(|row| row.name == "sub")
            .expect("нет строки каталога");
        assert_eq!(dir.size, None);
        // Атрибут снимаем: `remove_dir_all` на Windows отказывается трогать
        // файл только для чтения, а прогон на этом дереве ещё пригодится.
        let mut writable = fs::metadata(&fresh).unwrap().permissions();
        writable.set_readonly(false);
        fs::set_permissions(&fresh, writable).unwrap();
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }

    #[test]
    fn equal_time_different_size_is_not_a_marked_difference() {
        let (left, right) = pair("compare-size");
        touch(&left, "pair.txt", 10, 1_700_000_000);
        touch(&right, "pair.txt", 20, 1_700_000_000);

        let outcome = compare(&left, &right, false);
        assert_eq!(outcome.left.rows[0].verdict, Verdict::SizeOnly);
        assert_eq!(outcome.right.rows[0].verdict, Verdict::SizeOnly);
        assert_eq!(outcome.left.counts.size_only, 1);
        assert_eq!(outcome.left.counts.newer, 0);
        assert_eq!(outcome.left.counts.only_here, 0);
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }

    #[test]
    fn directories_are_same_by_presence_not_by_time() {
        // Время каталога намеренно разное: оно меняется от любой записи внутри,
        // поэтому «новее» для каталога ничего не значит. Ставим пару через чистую
        // функцию: системный вызов не даёт задать mtime каталога переносимо.
        let newer_dir = Item {
            is_dir: true,
            size: None,
            modified: Some(1_900_000_000_000),
            read_only: false,
        };
        let older_dir = Item {
            is_dir: true,
            size: None,
            modified: Some(1_500_000_000_000),
            read_only: false,
        };
        assert_eq!(verdicts_of(&newer_dir, &older_dir), (Verdict::Same, Verdict::Same));

        let newer_file = Item {
            is_dir: false,
            size: Some(4),
            modified: Some(1_900_000_000_000),
            read_only: false,
        };
        let older_file = Item {
            is_dir: false,
            size: Some(4),
            modified: Some(1_500_000_000_000),
            read_only: false,
        };
        assert_eq!(
            verdicts_of(&newer_file, &older_file),
            (Verdict::Newer, Verdict::Older)
        );

        let (left, right) = pair("compare-dirs");
        fs::create_dir_all(left.join("sub")).unwrap();
        fs::create_dir_all(right.join("sub")).unwrap();
        fs::create_dir_all(left.join("only_dir")).unwrap();
        touch(&left, "sub/inner.txt", 1, 1_900_000_000);

        let outcome = compare(&left, &right, false);
        assert_eq!(verdict(&outcome.left.rows, "sub"), Verdict::Same);
        assert_eq!(verdict(&outcome.left.rows, "only_dir"), Verdict::OnlyHere);
        assert!(outcome.left.rows.iter().find(|row| row.name == "sub").unwrap().is_dir);
        // Вглубь плоское сравнение не идёт: вложенный объект не породил строку.
        assert!(!names(&outcome.left.rows).contains(&"inner.txt".to_string()));
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }

    #[test]
    fn type_conflict_marks_both_sides() {
        let (left, right) = pair("compare-conflict");
        fs::create_dir_all(left.join("thing")).unwrap();
        touch(&right, "thing", 5, 1_700_000_000);

        let outcome = compare(&left, &right, false);
        assert_eq!(outcome.left.rows[0].verdict, Verdict::Conflict);
        assert_eq!(outcome.right.rows[0].verdict, Verdict::Conflict);
        assert!(outcome.left.rows[0].is_dir);
        assert!(!outcome.right.rows[0].is_dir);
        assert_eq!(outcome.left.counts.conflict, 1);
        assert_eq!(outcome.right.counts.conflict, 1);
        assert_eq!(outcome.left.counts.only_here, 0);
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }

    #[test]
    fn deep_compare_pairs_nested_paths_and_flat_compare_stops_at_the_level() {
        let (left, right) = pair("compare-deep");
        touch(&left, "sub/nested.txt", 1, 1_700_000_000);
        touch(&right, "sub/nested.txt", 1, 1_600_000_000);
        touch(&right, "sub/extra.txt", 1, 1_600_000_000);

        let flat = compare(&left, &right, false);
        assert_eq!(names(&flat.left.rows), vec!["sub".to_string()]);
        assert_eq!(flat.left.counts.same, 1);
        assert_eq!(flat.left.counts.missing_there, 0);

        let deep = compare(&left, &right, true);
        let nested = deep
            .left
            .rows
            .iter()
            .find(|row| row.name == "nested.txt")
            .expect("вложенный объект не сопоставлен");
        assert_eq!(nested.verdict, Verdict::Newer);
        assert!(Path::new(&nested.path).ends_with(Path::new("sub").join("nested.txt")));
        assert_eq!(verdict(&deep.right.rows, "extra.txt"), Verdict::OnlyHere);
        assert_eq!(deep.left.counts.missing_there, 1);
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }

    #[test]
    fn hidden_entries_follow_the_panel_setting() {
        let (left, right) = pair("compare-hidden");
        touch(&left, ".dotfile", 1, 1_700_000_000);

        let shown = compare(&left, &right, false);
        assert_eq!(names(&shown.left.rows), vec![".dotfile".to_string()]);
        assert_eq!(shown.right.counts.missing_there, 1);

        let hidden = compare_dirs(&left.to_string_lossy(), &right.to_string_lossy(), false, false).unwrap();
        assert!(hidden.left.rows.is_empty());
        assert!(hidden.right.missing.is_empty());
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_skipped_because_no_transfer_engine_carries_them() {
        let root = crate::test_sandbox("compare-symlink");
        let left = root.join("left");
        let right = root.join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        touch(&left, "real.txt", 2, 1_700_000_000);
        std::os::unix::fs::symlink(root.join("lorem.txt"), left.join("link.txt")).unwrap();

        let outcome = compare(&left, &right, false);
        assert!(names(&outcome.left.rows).contains(&"real.txt".to_string()));
        assert!(!names(&outcome.left.rows).contains(&"link.txt".to_string()));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn entry_cap_reports_a_partial_result() {
        let (left, right) = pair("compare-cap");
        for index in 0..(MAX_COMPARE_ENTRIES + 3) {
            touch(&left, &format!("f{index}.txt"), 1, 1_700_000_000);
        }

        let outcome = compare(&left, &right, false);
        assert!(outcome.left.truncated);
        assert_eq!(outcome.left.rows.len(), MAX_COMPARE_ENTRIES);
        assert!(!outcome.right.truncated);
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }

    #[test]
    fn file_instead_of_directory_is_refused_in_words() {
        let root = crate::test_sandbox("compare-warning");
        let left = root.join("left");
        fs::create_dir_all(&left).unwrap();
        touch(&left, "one.txt", 1, 1_700_000_000);
        let broken = root.join("broken");
        fs::write(&broken, b"not a directory").unwrap();

        let error = compare_dirs(&left.to_string_lossy(), &broken.to_string_lossy(), false, true).unwrap_err();
        assert!(error.contains("не каталог"), "текст: {error}");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn remote_equal_and_absent_roots_are_refused_by_name() {
        let (left, right) = pair("compare-refuse");

        assert!(compare_dirs("macmini:/tmp", &right.to_string_lossy(), false, true)
            .unwrap_err()
            .contains("удалённой машине"));
        assert!(compare_dirs(&left.to_string_lossy(), "macmini:/tmp", false, true)
            .unwrap_err()
            .contains("удалённой машине"));
        assert!(compare_dirs(&left.to_string_lossy(), &left.to_string_lossy(), false, true)
            .unwrap_err()
            .contains("одном каталоге"));
        assert!(compare_dirs(&left.join("nope").to_string_lossy(), &right.to_string_lossy(), false, true)
            .unwrap_err()
            .contains("недоступен"));
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }

    #[test]
    fn rows_use_absolute_paths_of_their_own_side() {
        let (left, right) = pair("compare-paths");
        touch(&left, "pair.txt", 1, 1_700_000_000);
        touch(&right, "pair.txt", 1, 1_700_000_000);

        let outcome = compare(&left, &right, false);
        assert_eq!(outcome.left.rows[0].path, left.join("pair.txt").to_string_lossy());
        assert_eq!(outcome.right.rows[0].path, right.join("pair.txt").to_string_lossy());
        assert_eq!(outcome.left.root, left.to_string_lossy());
        assert_eq!(outcome.right.root, right.to_string_lossy());
        fs::remove_dir_all(left.parent().unwrap()).unwrap();
    }
}
