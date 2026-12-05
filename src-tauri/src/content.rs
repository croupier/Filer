//! Поиск по содержимому (TC 2.6): план строится вокруг нативного обходчика ОС,
//! а не своего сканера — правило проекта требует средств ОС для файловых работ,
//! и по скорости он выигрывает: замер 05.12.2026 дал 20 000 файлов и 78 МБ за
//! 0.49 с при пике 2.1 МБ резидентной памяти.
//!
//! Форма аргументов взята из замеров на macOS (BSD grep 2.6.0-FreeBSD), и три
//! находки определяют дизайн:
//!
//! - регистр по-кириллически складывается только в UTF-8-локали: в `LC_ALL=C` из
//!   трёх строк (`ЗАКАТ`, `закат`, `Закат`) нашлась одна, поэтому процессу локаль
//!   задаётся явно;
//! - без `-I` бинарник печатает служебную строку `Binary file … matches` и
//!   возвращает код 0: разбор принимает только записи с NUL-разделителем, поэтому
//!   такая строка в находки не превращается, а `-I` убирает её из выдачи совсем;
//! - нечитаемый файл даёт код 2 при валидных находках: это частичный прогон, а не
//!   упавший поиск.
//!
//! Корень поиска обязан быть каноническим путём: и `-r`, и `-R` не спускаются в
//! каталог-симлинк, отданный как корень (замер 05.12.2026). Снимает это
//! вызывающая сторона через `canonicalize` до запуска процесса.
//!
//! Windows-ветка (`Select-String`) собрана по описанию флагов и живого прогона не
//! видела: формат выдачи, UTF-16 и цена запуска PowerShell — #238.

use serde::{Deserialize, Serialize};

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
    /// Маски файлов — по одной на переключатель: список через запятую grep не
    /// понимает (замер 05.12.2026 дал код 1 на `--include='*.txt,*.log'`).
    #[serde(default)]
    pub include_masks: Vec<String>,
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
/// (#238): формат выдачи, поведение с UTF-16 и цена запуска PowerShell — открытые
/// вопросы. Разбор выдачи здесь не общий: у PowerShell он будет свой.
fn select_string_command(query: &ContentQuery) -> (String, Vec<String>) {
    let root = query.root.trim_end_matches(['\\', '/']);
    let mut script = String::from(
        "$OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); \
         Select-String -Path ",
    );
    script.push_str(&quote(&format!(r"{root}\*")));
    script.push_str(" -Recurse");
    if query.case_sensitive {
        script.push_str(" -CaseSensitive");
    }
    if query.fixed {
        script.push_str(" -SimpleMatch");
    }
    if !query.include_masks.is_empty() {
        let masks: Vec<String> = query.include_masks.iter().map(|m| quote(m)).collect();
        script.push_str(&format!(" -Include {}", masks.join(", ")));
    }
    script.push_str(&format!(
        " -Pattern {} -First {}",
        quote(&query.pattern),
        MAX_CONTENT_HITS
    ));
    if !query.exclude_dirs.is_empty() {
        // У Select-String нет исключения каталогов — его делает фильтр по пути.
        let tests: Vec<String> = query
            .exclude_dirs
            .iter()
            .map(|d| format!("$_.Path -like {}", quote(&format!(r"{root}\{d}\*"))))
            .collect();
        script.push_str(&format!(" | Where-Object {{ -not ({}) }}", tests.join(" -or ")));
    }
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

    /// Живая проверка: тот же план, что строит `content_command`, реально находит
    /// кириллицу с номером строки, не теряет путь с пробелом и пропускает
    /// бинарник.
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
}
