//! Этап 136 (TC 2.9): ленивое чтение дерева каталогов.
//!
//! Донор не читает дерево целиком: «By default, Total Commander only reads the top
//! level directories of the tree», а отдельная панель дерева «can show only an
//! expandable (but not a fully expanded) directory tree» и изначально свёрнута
//! (`show_tree.htm`, `show_separatetree.htm` из `.sandbox/tc-help/`). Поэтому здесь
//! ровно один уровень за вызов: раскрытие узла — это новый вызов, а не спуск по
//! всему поддереву.
//!
//! Почему уровень читает `fs::read_dir`, а не внешняя команда — замер шага 0 на
//! macOS-песочнице (`.sandbox/tree-136-measure.sh`, 05.12.2026):
//! - 20 вызовов `find -maxdepth 1 -type d` по маленьким папкам — 0.030 с, то есть
//!   ~1.5 мс на вызов, и это почти целиком запуск процесса; в `read_dir` этих
//!   микросекунд нет, а панель уже читает так свои списки (`files.rs`);
//! - широкий узел (20 000 каталогов) одним процессом — 0.027 с, с сортировкой —
//!   0.036 с: сортировку дешевле делать в Rust, чем второй программой;
//! - `find` без `-L` симлинк-петлю не видит (0.175 с, те же 5 461 строк), а в
//!   ленивом режиме один вызов петли не опасен: спуск происходит только по клику,
//!   и один вызов никогда не обходит дерево. Ответственность за то, чтобы кликов
//!   в бесконечность не появилось, лежит на `canonical` ниже.
//!
//! Молчаливые поведения, закрытые этим слоем:
//! - скрытые каталоги зависят от галки панели (`show_hidden`), а не от обходчика:
//!   в отличие от поиска по содержимому (Этап 135, #240), где `grep` читает `.hidden`
//!   сам, здесь список узла полностью в нашей власти;
//! - потолок выдачи честно назван в ответе (`total`, `truncated`), иначе узел на
//!   20 000 каталогов выглядел бы «маленьким»;
//! - недоступный узел отдаёт ошибку с путём, а не пустой список: пустой список и
//!   «нет прав» для пользователя выглядят одинаково;
//! - цель симлинка отдаётся рядом с его путём (`canonical`): путь ссылки на предка
//!   никогда не совпадает со путём предка, и без цели фронтенд не видит петлю — в
//!   живом GUI узел получал треугольник и позволял спускаться в себя бесконечно
//!   (замер 06.12.2026, `scripts/gui-linux/run.py`);
//! - имя узла берётся lossy, как в списке панели. Проверить это на тестовой машине
//!   нельзя: 05.12.2026 `mkdir` с байтом вне UTF-8 на macOS отдал `EILSEQ` (код 92) —
//!   APFS не принимает такое имя, так что поведение различимо только на Linux и
//!   Windows и остаётся в #172.

use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use tauri::async_runtime::spawn_blocking;

/// Сколько каталогов одного уровня уходит фронтенду. Потолок не про скорость
/// обхода (20 000 каталогов читаются за 0.027 с), а про DOM: узел попадает в
/// обычный список, а не в виртуализированный, и 20 000 строк на раскрытие
/// подвешивают панель. `total` при этом считает всех, поэтому интерфейс может
/// сказать «показаны не все».
pub const MAX_TREE_CHILDREN: usize = 2_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeDir {
    pub name: String,
    /// Полный путь узла: `directory.join(name)`, поэтому следа за корнем не
    /// появляется и путь одинаков с путями списка панели.
    pub path: String,
    pub hidden: bool,
    /// Реальный путь цели для симлинка на каталог (`fs::canonicalize`), `None` для
    /// обычного каталога. Нужен фронтенду, чтобы отличить петлю: путь симлинка не
    /// совпадает с путём предка, и по строке пути цикла не увидеть (замер живого
    /// GUI на Linux 06.12.2026 — узел-петля получил треугольник). Вербатим-префикс
    /// Windows снят, см. `without_verbatim`.
    pub canonical: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeLevel {
    /// Путь узла, как его просили.
    pub path: String,
    /// Тот же узел, но раскрытый через симлинки: симлинк-петля на предка даёт
    /// путь, совпадающий с `canonical` предка, и дерево на этом останавливается.
    /// Если `canonicalize` отказал (нет прав), возвращается запросленный путь.
    pub canonical: String,
    pub dirs: Vec<TreeDir>,
    /// Сколько каталогов увидели всего — включая тех, кого не отправили.
    pub total: usize,
    pub truncated: bool,
    /// Сколько скрытых каталогов отрезала галка панели.
    pub hidden_skipped: usize,
}

#[tauri::command]
pub async fn tree_children(path: String, show_hidden: bool) -> Result<TreeLevel, String> {
    spawn_blocking(move || read_tree_level(&path, show_hidden))
        .await
        .map_err(|error| format!("Чтение дерева прервано: {error}"))?
}

pub(crate) fn read_tree_level(path: &str, show_hidden: bool) -> Result<TreeLevel, String> {
    read_tree_level_with_limit(path, show_hidden, MAX_TREE_CHILDREN)
}

/// Раздельно из-за потолка: без шва проверка «усечённого узла» требовала бы
/// двух тысяч `mkdir` на каждый прогон.
pub(crate) fn read_tree_level_with_limit(
    path: &str,
    show_hidden: bool,
    limit: usize,
) -> Result<TreeLevel, String> {
    if path.trim().is_empty() {
        return Err("Каталог дерева недоступен: путь пустой.".to_string());
    }
    let directory = PathBuf::from(path);
    let entries = fs::read_dir(&directory)
        .map_err(|error| format!("Каталог дерева недоступен: {}: {error}", directory.display()))?;

    let mut dirs: Vec<TreeDir> = Vec::new();
    let mut hidden_skipped = 0usize;

    for entry in entries {
        let Ok(entry) = entry else { continue };
        // Имя берём lossy, как в загруженном списке (`entry_from_path`): одно
        // не-UTF-8 имя не имеет права обнулять весь узел.
        let name = entry.file_name().to_string_lossy().into_owned();
        let child = directory.join(&name);

        // `DirEntry::metadata()` симлинк не раскрывает (на Unix это фактически
        // `lstat`), поэтому ссылка на каталог осталась бы некаталогом. Для дерева
        // это видно глазами: узел есть, а раскрыть нельзя. Поэтому для симлинка
        // читаются метаданные цели, а битая ссылка падает и в каталоги не попадает.
        let kind = entry.file_type().ok();
        let symlinked = kind.map(|k| k.is_symlink()).unwrap_or(false);
        let (is_dir, hidden) = if symlinked {
            match fs::metadata(&child) {
                Ok(target) => (target.is_dir(), crate::files::is_hidden(&name, &target)),
                Err(_) => (false, name.starts_with('.')),
            }
        } else {
            match entry.metadata() {
                Ok(metadata) => (metadata.is_dir(), crate::files::is_hidden(&name, &metadata)),
                // Битая ссылка или отказ в доступе: тип берём из обхода, запись
                // остаётся видимой — как в списке панели.
                Err(_) => (
                    kind.map(|k| k.is_dir()).unwrap_or(false),
                    name.starts_with('.'),
                ),
            }
        };
        if !is_dir {
            continue;
        }
        if hidden && !show_hidden {
            hidden_skipped += 1;
            continue;
        }
        // Цель раскрывается только у симлинка: обычный каталог уже назван своим
        // путём, а `canonicalize` на каждую из 20 000 записей удвоил бы стоимость
        // уровня ради поля, которое фронтенд всё равно сравнивает со своим путём.
        let canonical = symlinked.then(|| {
            fs::canonicalize(&child)
                .map(|target| without_verbatim(target.to_string_lossy().into_owned()))
                // Отказ `canonicalize` у уже прочитанной цели маловероятен, но путь
                // из него полезнее молчания: цель остаётся неизвестной, и узел
                // ведёт себя как обычный каталог.
                .unwrap_or_else(|_| child.to_string_lossy().into_owned())
        });
        dirs.push(TreeDir {
            name,
            path: child.to_string_lossy().into_owned(),
            hidden,
            canonical,
        });
    }

    // Сортируем до среза: «первые N» обязаны быть первыми по порядку имён, а не
    // первыми, которые попались обходу. Памятью платим осознанно — панель делает
    // так же со списком (`read_directory_filtered`).
    dirs.sort_by(|a, b| crate::files::natural_cmp(&a.name, &b.name));
    let total = dirs.len();
    let truncated = total > limit;
    dirs.truncate(limit);

    Ok(TreeLevel {
        path: path.to_string(),
        canonical: fs::canonicalize(&directory)
            .map(|target| without_verbatim(target.to_string_lossy().into_owned()))
            .unwrap_or_else(|_| path.to_string()),
        dirs,
        truncated,
        total,
        hidden_skipped,
    })
}

/// Снимает вербатим-префикс, который Windows добавляет к результату
/// `fs::canonicalize`: `\\?\C:\…` и `\\?\UNC\сервер\шара\…` (тот же приём в
/// `capacity::filesystem_id`). Без этого цель симлинка не совпадает с путём
/// панели (`C:\…` против `\\?\C:\…`), и петля через ссылку на предка остаётся
/// невидимой именно там, где она опаснее всего — на сетевых путях.
/// На Unix строка проходит без изменений.
fn without_verbatim(text: String) -> String {
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    text.strip_prefix(r"\\?\").map(str::to_owned).unwrap_or(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make(dir: &std::path::Path, names: &[&str]) {
        for name in names {
            fs::create_dir_all(dir.join(name)).unwrap();
        }
    }

    fn names(level: &TreeLevel) -> Vec<String> {
        level.dirs.iter().map(|dir| dir.name.clone()).collect()
    }

    /// Дерево показывает только каталоги и в том же порядке, что список панели:
    /// «2» раньше «10». Создаём в перепутанном порядке — иначе проверка не отличает
    /// сортировку от порядка, который выдал обход, и natural-сравнение от
    /// лексикографического.
    #[test]
    fn only_directories_come_back_in_panel_order() {
        let dir = crate::test_sandbox("tree-136-order");
        fs::create_dir_all(&dir).unwrap();
        make(&dir, &["10", "a", "2"]);
        fs::write(dir.join("z.txt"), "x").unwrap();
        fs::write(dir.join("без-расширения"), "x").unwrap();
        let level = read_tree_level(&dir.to_string_lossy(), false).unwrap();
        assert_eq!(names(&level), vec!["2", "10", "a"], "порядок не natural");
        assert_eq!(level.total, 3, "файлы посчитаны как каталоги");
        assert!(!level.truncated);
        assert_eq!(level.hidden_skipped, 0);
        assert_eq!(
            level.path,
            dir.to_string_lossy().into_owned(),
            "ответ не называет узел, который читали"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    /// Галка «показывать скрытые» относится и к дереву: без неё `.config` не
    /// появляется ни в списке, ни в дереве, и число отрезанных узлов видно. Скрытый
    /// файл в счётчик не попадает — считает только каталоги.
    #[test]
    fn hidden_dirs_follow_the_panel_switch() {
        let dir = crate::test_sandbox("tree-136-hidden");
        fs::create_dir_all(&dir).unwrap();
        make(&dir, &[".config", "видимый", ".cache"]);
        fs::write(dir.join(".тайный.txt"), "x").unwrap();
        let off = read_tree_level(&dir.to_string_lossy(), false).unwrap();
        assert_eq!(names(&off), vec!["видимый"], "скрытые прошли в дерево");
        assert_eq!(off.hidden_skipped, 2, "отрезанные каталоги не посчитаны");
        assert_eq!(off.total, 1, "total считает то, что показано, а не дерево");
        let on = read_tree_level(&dir.to_string_lossy(), true).unwrap();
        assert_eq!(names(&on), vec![".cache", ".config", "видимый"]);
        assert_eq!(on.total, 3);
        assert_eq!(on.hidden_skipped, 0, "счётчик считает скрытые узлы, а не отрезанные галкой");
        assert_eq!(on.dirs.iter().filter(|dir| dir.hidden).count(), 2);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Потолок обрезает выдачу, но не счётчик: иначе узел на двадцать тысяч
    /// каталогов выглядит как «три каталога», и плашка о неполноте невозможна.
    #[test]
    fn the_limit_stops_the_delivery_not_the_count() {
        let dir = crate::test_sandbox("tree-136-limit");
        fs::create_dir_all(&dir).unwrap();
        make(&dir, &["к1", "к2", "к3", "к4", "к5"]);
        let capped = read_tree_level_with_limit(&dir.to_string_lossy(), false, 3).unwrap();
        assert_eq!(names(&capped), vec!["к1", "к2", "к3"], "потолок не применён");
        assert_eq!(capped.total, 5, "потолок срезал счётчик");
        assert!(capped.truncated, "усечение не видно в ответе");
        let whole = read_tree_level_with_limit(&dir.to_string_lossy(), false, 5).unwrap();
        assert_eq!(whole.total, 5);
        assert!(!whole.truncated, "ровно потолок подан как усечение");
        let zero = read_tree_level_with_limit(&dir.to_string_lossy(), false, 0).unwrap();
        assert!(zero.dirs.is_empty() && zero.total == 5 && zero.truncated);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Потолок узла — договорённость с списком: слишком большой уходит в панель
    /// целиком и тормозит раскрытие, слишком маленький режет обычный узел.
    /// Публичная команда обязана резать именно им, а не своим числом.
    #[test]
    fn the_command_applies_the_documented_ceiling() {
        assert!(
            (100..=10_000).contains(&MAX_TREE_CHILDREN),
            "потолок узла вышел из договорного ряда: {MAX_TREE_CHILDREN}"
        );
        let dir = crate::test_sandbox("tree-136-ceiling");
        fs::create_dir_all(&dir).unwrap();
        make(&dir, &["а", "б"]);
        let public = read_tree_level(&dir.to_string_lossy(), false).unwrap();
        let explicit =
            read_tree_level_with_limit(&dir.to_string_lossy(), false, MAX_TREE_CHILDREN).unwrap();
        assert_eq!(public, explicit, "read_tree_level режет не потолком из константы");
        let _ = fs::remove_dir_all(&dir);
    }

    /// Слепая склейка строкой дала бы `корень//имя` (и `\` вместо `/` на
    /// Windows-ветке удалённого пути — так потерялся Этап 113). Проверяем и
    /// корень со следом, и путь ребёнка.
    #[test]
    fn child_paths_join_without_a_double_separator() {
        let dir = crate::test_sandbox("tree-136-join");
        fs::create_dir_all(dir.join("вложенный")).unwrap();
        let with_slash = format!("{}/", dir.to_string_lossy());
        let level = read_tree_level(&with_slash, false).unwrap();
        assert_eq!(level.dirs.len(), 1);
        let child = &level.dirs[0];
        assert_eq!(child.name, "вложенный");
        assert_eq!(
            child.path,
            dir.join("вложенный").to_string_lossy(),
            "путь ребёнка склеен неверно"
        );
        assert!(
            !child.path.contains("//") && !child.path.contains(r"\\") && !child.path.contains(r"\/"),
            "в пути узла два разделителя подряд: {}",
            child.path
        );
        let _ = fs::remove_dir_all(&dir);
    }

    /// Пробел в имени узла остаётся пробелом: экранирование здесь не нужно,
    /// потому что путь не уходит в shell.
    #[test]
    fn spaces_and_cyrillic_survive_the_join() {
        let dir = crate::test_sandbox("tree-136-space");
        fs::create_dir_all(dir.join("с пробелом и Юникодом")).unwrap();
        let level = read_tree_level(&dir.to_string_lossy(), false).unwrap();
        assert_eq!(level.dirs[0].name, "с пробелом и Юникодом");
        assert!(
            level.dirs[0].path.contains("с пробелом и Юникодом"),
            "имя изменено склейкой: {}",
            level.dirs[0].path
        );
        let _ = fs::remove_dir_all(&dir);
    }

    /// Каталог-файл и исчезнувший путь обязаны называть путь в отказе: пустой
    /// список без имени узла выглядит как «каталог пустой».
    #[test]
    fn an_unreadable_node_is_refused_with_its_path() {
        let dir = crate::test_sandbox("tree-136-missing");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("файл.txt");
        fs::write(&file, "x").unwrap();

        let missing = dir.join("такого-нет");
        let error = read_tree_level(&missing.to_string_lossy(), false).unwrap_err();
        assert!(error.contains("Каталог дерева недоступен"), "{error}");
        assert!(error.contains(&missing.to_string_lossy().into_owned()), "путь в отказе потерян: {error}");

        let not_a_dir = read_tree_level(&file.to_string_lossy(), false).unwrap_err();
        assert!(not_a_dir.contains("файл.txt"), "отказ молчит о файле: {not_a_dir}");

        let blank = read_tree_level("   ", false).unwrap_err();
        assert!(blank.contains("пустой"), "пустой путь объяснён не пустотой: {blank}");
        let _ = fs::remove_dir_all(&dir);
    }

    /// Симлинк на каталог остаётся раскрываемым узлом, а петля называется тем же
    /// реальным путём, что и её предок: фронтенд ловит цикл по `canonical`, потому
    /// что путь ссылки (`dir/петля`) с путём предка (`dir`) не совпадает никогда.
    /// Второй вызов по петле отдаёт тот же список, никуда не спускаясь.
    #[cfg(unix)]
    #[test]
    fn a_symlink_reports_the_canonical_path_of_its_target() {
        let dir = crate::test_sandbox("tree-136-loop");
        fs::create_dir_all(dir.join("ветка/лист")).unwrap();
        std::os::unix::fs::symlink(dir.join("ветка"), dir.join("двойник")).unwrap();
        std::os::unix::fs::symlink(&dir, dir.join("петля")).unwrap();
        std::os::unix::fs::symlink(dir.join("нет-такого"), dir.join("битая")).unwrap();
        fs::write(dir.join("файл-ссылка.txt"), "x").unwrap();
        std::os::unix::fs::symlink(dir.join("файл-ссылка.txt"), dir.join("ссылка-на-файл")).unwrap();

        let root = read_tree_level(&dir.to_string_lossy(), false).unwrap();
        assert_eq!(
            names(&root),
            vec!["ветка", "двойник", "петля"],
            "симлинки на каталог потерены или битая ссылка прошла каталогом"
        );
        let real = fs::canonicalize(&dir).unwrap().to_string_lossy().into_owned();
        assert_eq!(root.canonical, real, "узел не назван своим реальным путём");

        // Обычный каталог: цель равна пути, отдельного поля не нужно.
        assert_eq!(tree_dir(&root, "ветка").canonical, None, "обычный каталог получил цель");
        // Петля: путь — это `dir/петля`, цель — сам `dir`. Именно по цели строка
        // становится листом, иначе спуск повторяет узел до бесконечности.
        let loop_dir = tree_dir(&root, "петля");
        assert_eq!(loop_dir.path, dir.join("петля").to_string_lossy(), "путь симлинка переписан");
        assert_eq!(
            loop_dir.canonical.as_deref(),
            Some(real.as_str()),
            "петля не совпадает целью с предком: {:?}",
            loop_dir.canonical
        );
        // Ссылка на соседа ведёт в другой узел: петлёй быть не должна.
        assert_eq!(
            tree_dir(&root, "двойник").canonical.as_deref(),
            Some(fs::canonicalize(dir.join("ветка")).unwrap().to_string_lossy().as_ref()),
            "ссылка на соседа названа неверно"
        );
        assert_ne!(
            tree_dir(&root, "двойник").canonical.as_deref(),
            Some(real.as_str())
        );

        let again = read_tree_level(&dir.join("петля").to_string_lossy(), false).unwrap();
        assert_eq!(names(&again), names(&root), "один уровень читается иначе, чем тот же через петлю");
        assert_eq!(again.canonical, real, "чтение через петлю названо другим узлом");
        let _ = fs::remove_dir_all(&dir);
    }

    /// `canonicalize` отказывает там, где отказывает и `metadata`: узел обязан
    /// остаться в выдаче со своим путём, а не исчезнуть или утащить весь уровень.
    /// Проверка намеренно не эмулирует отказ — вместо этого фиксируется форма
    /// ответа: у нессылочного узла цели нет, и фронтенд сравнивает путь.
    #[test]
    fn plain_nodes_carry_no_target_and_the_level_always_has_one() {
        let dir = crate::test_sandbox("tree-136-canonical");
        make(&dir, &["обычный"]);
        let level = read_tree_level(&dir.to_string_lossy(), false).unwrap();
        assert!(!level.canonical.is_empty(), "узел без реального пути");
        assert_eq!(level.dirs[0].canonical, None, "нессылочный узел получил цель");
        let _ = fs::remove_dir_all(&dir);
    }

    /// Узел, отданный через симлинк, называется реальным путём: иначе ссылка на
    /// предка не совпадёт с предком, и петля останется невидимой. Здесь же
    /// проверяется, что `path` остаётся запросленным написанием — по нему панель
    /// кликает, и переписывать его нельзя.
    #[cfg(unix)]
    #[test]
    fn a_node_read_through_a_symlink_is_named_by_its_real_path() {
        let dir = crate::test_sandbox("tree-136-wrapper");
        fs::create_dir_all(dir.join("ветка")).unwrap();
        let wrapper = dir.parent().unwrap().join(format!("обёртка-{}", std::process::id()));
        let _ = fs::remove_dir_all(&wrapper);
        std::os::unix::fs::symlink(&dir, &wrapper).unwrap();

        let level = read_tree_level(&wrapper.to_string_lossy(), false).unwrap();
        let real = fs::canonicalize(&dir).unwrap().to_string_lossy().into_owned();
        assert_eq!(level.path, wrapper.to_string_lossy(), "запрошенный путь переписан");
        assert_eq!(level.canonical, real, "чтение через симлинк названо ссылкой, а не целью");
        assert_eq!(
            tree_dir(&level, "ветка").canonical,
            None,
            "нессылочный ребёнок получил цель"
        );

        let _ = fs::remove_file(&wrapper);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Форма цели на Windows: `fs::canonicalize` отдаёт вербатим-путь, и он не
    /// совпадёт с путём панели. Проверка чисто строковая — живого Windows-слоя у
    /// неё нет (#245), но именно она держит снятие префикса.
    #[test]
    fn a_windows_verbatim_target_is_named_like_a_panel_path() {
        assert_eq!(without_verbatim(r"\\?\C:\_Dev\ветка".to_string()), r"C:\_Dev\ветка");
        assert_eq!(
            without_verbatim(r"\\?\UNC\server\share\дир\x".to_string()),
            r"\\server\share\дир\x"
        );
        // Обычные написания не меняются: ни unix, ни буква тома без префикса.
        assert_eq!(without_verbatim("/tmp/дерево".to_string()), "/tmp/дерево");
        assert_eq!(without_verbatim(r"D:\дерево".to_string()), r"D:\дерево");
    }

    fn tree_dir<'a>(level: &'a TreeLevel, name: &str) -> &'a TreeDir {
        level
            .dirs
            .iter()
            .find(|item| item.name == name)
            .unwrap_or_else(|| panic!("нет узла {name}"))
    }
}
