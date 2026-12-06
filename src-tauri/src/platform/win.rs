//! Площадка Windows: копирование robocopy, всё остальное — PowerShell и certutil.

use super::{file_name, parent, ps_quote, ExternalCommand, Task};
use std::path::Path;

const ROBOCOPY_SUCCESS: &[i32] = &[0, 1, 2, 3];
const EXPLORER_SUCCESS: &[i32] = &[0, 1];

pub fn plan(task: &Task) -> Vec<ExternalCommand> {
    match task {
        Task::Copy {
            sources,
            destination,
            overwrite,
            base,
            renamed,
        } => transfer_commands(sources, destination, false, *overwrite, base, renamed),
        Task::Move {
            sources,
            destination,
            overwrite,
            base,
            renamed,
        } => transfer_commands(sources, destination, true, *overwrite, base, renamed),
        Task::Rename {
            from,
            to,
            overwrite,
        } => vec![rename(from, to, *overwrite)],
        // NTFS различает регистр в имени, но не в поиске, поэтому регистровую
        // строку нельзя публиковать напрямую: приёмник «уже существует» (mod.rs).
        Task::RenameMany { pairs } => super::rename_many_steps(pairs, true)
            .iter()
            .map(|(from, to, overwrite)| rename(from, to, *overwrite))
            .collect(),
        Task::Mkdir { path } => vec![powershell(
            "Создать каталог",
            &format!(
                "$ErrorActionPreference = 'Stop'; New-Item -ItemType Directory -Path {} | Out-Null",
                ps_quote(path)
            ),
        )],
        Task::Touch {
            path,
            update_existing,
        } => {
            vec![powershell(
                "Создать файл",
                &touch_script(path, *update_existing),
            )]
        }
        Task::Delete { paths, permanent } => paths
            .iter()
            .map(|path| powershell("Удалить", &delete_script(path, *permanent)))
            .collect(),
        Task::Hash { paths, algorithm } => paths
            .iter()
            .map(|path| {
                ExternalCommand::new(
                    "Хеш",
                    "certutil.exe",
                    &["-hashfile", path, &algorithm.to_uppercase()],
                )
            })
            .collect(),
        Task::Reveal { path } => {
            vec![
                ExternalCommand::new("Показать", "explorer.exe", &["/select,", path])
                    .with_success(EXPLORER_SUCCESS),
            ]
        }
        Task::Open { path } => vec![powershell(
            "Открыть",
            &format!(
                "$ErrorActionPreference = 'Stop'; Start-Process -FilePath {}",
                ps_quote(path)
            ),
        )],
        Task::Sync { .. } => super::plan_sync(task).unwrap_or_default(),
    }
}

pub fn terminal_command(path: &str) -> ExternalCommand {
    match super::remote_terminal_parts(path) {
        Some((host, remote_script)) => {
            ExternalCommand::new("Терминал", "wt.exe", &["ssh", "-t", &host, &remote_script])
        }
        None => ExternalCommand::new("Терминал", "wt.exe", &["-d", path]),
    }
}

/// Штатный текстовый редактор Windows — Блокнот: он есть в каждой установке, и
/// именно в нём TC правит файл, когда `Editor=` в `wincmd.ini` не задан. Своя
/// программа из настроек (TC 3.5, шаг 1) идёт тоже без оболочки: argv, поэтому
/// путь с пробелами и кавычками не разбирается второй раз.
pub fn editor_command(path: &str, program: Option<&str>) -> ExternalCommand {
    match program {
        Some(value) => ExternalCommand::new("Правка", value, &[path]),
        None => ExternalCommand::new("Правка", "notepad.exe", &[path]),
    }
}

/// Адрес отдаётся оболочке: `Start-Process` просит Windows запустить программу, назначенную
/// схеме, и завершается сам, не дожидаясь браузера. Кавычка `ps_quote` обязательна — адрес
/// из чужого файла приходит с символами, которые PowerShell иначе прочитает как код.
pub fn link_command(url: &str) -> ExternalCommand {
    powershell(
        "Открыть ссылку",
        &format!(
            "$ErrorActionPreference = 'Stop'; Start-Process -FilePath {}",
            super::ps_quote(url)
        ),
    )
}

/// `fc /b` сравнивает файлы попобаточно и сообщает о различии кодом 1 (2 — файл
/// не открыт, 3 — прочая ошибка утилиты). `/b` обязателен: без него `fc`
/// сравнивает текст и не замечает разницы в кодировке и переводах строк.
pub fn compare_command(left: &str, right: &str) -> ExternalCommand {
    ExternalCommand::new("Сравнить", "fc.exe", &["/b", left, right])
}

/// robocopy не умеет «copy в каталог» для одного файла: он работает парой
/// «исходный каталог → целевой каталог» и списком имён, поэтому файл
/// раскладывается на каталог и имя.
///
/// Для каталога таким источником обязана быть сама папка: позиционный список
/// имён фильтрует файлы, а не поддеревья, и вызов «родитель → staging» с `/E`
/// перенёс бы в приёмник всех незаявленных соседей.
fn robocopy(source: &str, destination: &str, move_files: bool, overwrite: bool) -> ExternalCommand {
    if super::is_directory(source) {
        return robocopy_command(source, destination, &[], true, move_files, overwrite);
    }
    let name = file_name(source);
    robocopy_command(
        &parent(source),
        destination,
        std::slice::from_ref(&name),
        false,
        move_files,
        overwrite,
    )
}

fn transfer_commands(
    sources: &[String],
    destination: &str,
    move_files: bool,
    overwrite: bool,
    base: &str,
    renamed: &[super::TransferName],
) -> Vec<ExternalCommand> {
    if sources.is_empty() {
        return Vec::new();
    }
    let staging = super::staging_path(destination);
    let mut commands = vec![powershell(
        "Подготовить временный каталог",
        &format!(
            "$ErrorActionPreference = 'Stop'; New-Item -ItemType Directory -Path {} | Out-Null",
            ps_quote(&staging)
        ),
    )];
    let mut index = 0;
    while index < sources.len() {
        let source = &sources[index];
        if !base.is_empty() {
            // TC 2.3: объект обязан попасть в свою подпапку стэйджинга, поэтому
            // пакет «один robocopy на несколько файлов из одного каталога»
            // раскладывается на пофайловые вызовы.
            let components = super::transfer_components(source, base);
            let staged = super::join_components(&staging, &components);
            if super::is_directory(source) {
                commands.push(robocopy(source, &staged, false, true));
            } else {
                let last = components.last().cloned().unwrap_or_default();
                commands.push(robocopy_command(
                    &parent(source),
                    &parent(&staged),
                    std::slice::from_ref(&last),
                    false,
                    false,
                    true,
                ));
            }
            index += 1;
            continue;
        }
        if super::is_directory(source) {
            let staged = super::join_path(&staging, &super::file_name(source));
            commands.push(robocopy(source, &staged, false, true));
            index += 1;
            continue;
        }
        let from = parent(source);
        let mut names = vec![file_name(source)];
        index += 1;
        while index < sources.len()
            && names.len() < super::TRANSFER_BATCH_SIZE
            && !super::is_directory(&sources[index])
            && parent(&sources[index]) == from
        {
            names.push(file_name(&sources[index]));
            index += 1;
        }
        commands.push(robocopy_command(
            &from, &staging, &names, false, false, true,
        ));
    }
    for source in sources {
        let components = super::transfer_components(source, base);
        let staged = super::join_components(&staging, &components);
        let target_components = super::target_components(source, base, renamed);
        let target = super::join_components(destination, &target_components);
        if target_components.len() > 1 {
            commands.push(
                super::mkdir_parents("Создать подпапки приёмника", &parent(&target))
                    .after_success(),
            );
        }
        commands.push(super::internal_publish(&staged, &target, overwrite).after_success());
        if move_files {
            commands.push(
                powershell(
                    "Удалить источник после переноса",
                    &format!(
                        "$ErrorActionPreference = 'Stop'; Remove-Item -LiteralPath {} -Recurse -Force",
                        ps_quote(source)
                    ),
                )
                .after_success()
                .removes_source(),
            );
        }
    }
    commands.push(
        powershell(
            "Очистить временный каталог",
            &format!(
                "$ErrorActionPreference = 'SilentlyContinue'; Remove-Item -LiteralPath {} -Recurse -Force",
                ps_quote(&staging)
            ),
        )
        .always(),
    );
    commands
}

fn robocopy_command(
    from: &str,
    destination: &str,
    names: &[String],
    directory: bool,
    move_files: bool,
    overwrite: bool,
) -> ExternalCommand {
    let mut args: Vec<&str> = Vec::new();
    args.push(from);
    args.push(destination);
    if directory {
        args.push("/E");
    } else {
        args.extend(names.iter().map(String::as_str));
    }
    args.extend(["/R:1", "/W:1", "/XJ", "/NDL", "/NFL", "/NP", "/NJH"]);
    if directory || names.len() > 1 {
        args.push("/MT:8");
    }
    if !overwrite {
        // Защита от гонки: файл мог появиться в приёмнике после пред-проверки.
        // /XX нужен для одинаковых файлов, остальные флаги покрывают все
        // различия времени и размера. /MOV не удаляет пропущенный источник.
        args.extend(["/XC", "/XN", "/XO", "/XX"]);
    }
    args.push(if directory && move_files {
        "/MOVE"
    } else if move_files {
        "/MOV"
    } else {
        "/COPY:DAT"
    });
    let label = if move_files {
        "Переместить"
    } else {
        "Скопировать"
    };
    ExternalCommand::new(label, "Robocopy.exe", &args)
        .with_success(ROBOCOPY_SUCCESS)
        .report_skipped()
}

fn rename(from: &str, to: &str, overwrite: bool) -> ExternalCommand {
    if !overwrite {
        return super::internal_publish(from, to, false);
    }
    let script = format!(
        "$ErrorActionPreference = 'Stop'; Move-Item -LiteralPath {} -Destination {} -Force",
        ps_quote(from),
        ps_quote(to)
    );
    // В пределах тома это атомарная переименовка, но через том или сетевой путь
    // Move-Item копирует в целевой файл и только потом удаляет источник,
    // поэтому при обрыве по видимому пути лежит недописанный объект.
    powershell("Переименовать", &script).torn_write()
}

/// Touch: создать, только если файла нет; иначе обновить время. `New-Item
/// -Force` поверх существующего файла обрезает его до нуля байт.
fn touch_script(path: &str, update_existing: bool) -> String {
    let quoted = ps_quote(path);
    if update_existing {
        return format!(
            "if (Test-Path -LiteralPath {quoted}) {{ (Get-Item -LiteralPath {quoted}).LastWriteTime = Get-Date }} else {{ New-Item -ItemType File -Path {quoted} | Out-Null }}"
        );
    }
    format!(
        "$ErrorActionPreference = 'Stop'; if (Test-Path -LiteralPath {quoted}) {{ throw 'target exists' }} else {{ New-Item -ItemType File -Path {quoted} | Out-Null }}"
    )
}

fn delete_script(path: &str, permanent: bool) -> String {
    let quoted = ps_quote(path);
    if permanent {
        return format!("Remove-Item -LiteralPath {quoted} -Recurse -Force");
    }
    // Корзина: только VisualBasic, у PowerShell собственного вызова нет.
    let verb = if super::is_directory(path) {
        "DeleteDirectory"
    } else {
        "DeleteFile"
    };
    format!(
        "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::{verb}({quoted}, 'OnlyErrorDialogs', 'SendToRecycleBin')"
    )
}

/// Магазинные алиасы (`%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe`, иногда и
/// `powershell.exe`) — нулевые заглушки-перенаправления, которые поднимаются не
/// в каждом контексте запуска: задача в Планировщике с таким алиасом отдала
/// `LastTaskResult 0`, процесс не создался, и шаг выглядел выполненным, ничего
/// не сделав. Оболочку берём по абсолютному пути системного PowerShell, имя из
/// PATH остаётся явным запасным вариантом.
const SYSTEM_POWERSHELL: &str = r"System32\WindowsPowerShell\v1.0\powershell.exe";

fn powershell_program(system_root: Option<&str>, exists: impl Fn(&Path) -> bool) -> String {
    let root = system_root.unwrap_or_default().trim();
    if !root.is_empty() {
        let absolute = format!(
            r"{}\{}",
            root.trim_end_matches(['\\', '/']),
            SYSTEM_POWERSHELL
        );
        if exists(Path::new(&absolute)) {
            return absolute;
        }
    }
    "powershell.exe".to_string()
}

/// Программа для шагов-оболочек на Windows: абсолютный путь, если файл есть,
/// иначе имя из PATH.
pub fn shell_program() -> String {
    powershell_program(std::env::var("SystemRoot").ok().as_deref(), |path| {
        path.is_file()
    })
}

pub fn powershell(label: &str, script: &str) -> ExternalCommand {
    let program = shell_program();
    ExternalCommand::new(
        label,
        &program,
        &[
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ],
    )
}

/// Строки ошибок robocopy, PowerShell и certutil устроены по-разному, поэтому
/// правило одно: «что-то: текст ошибки» или служебный префикс ERROR.
pub fn is_error_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.contains(" ERROR ")
        || trimmed.starts_with("ERROR:")
        || trimmed.starts_with("Certutil Error")
    {
        return true;
    }
    // Утилиты, приехавшие в Windows вместе с OpenSSH, bsdtar и Git, пишут по
    // своей схеме: `rsync: error: read failure`, `tar: Cannot open`. Без этой
    // ветки сбой передачи на scp/tar-фолбэке выглядел бы как успешный шаг.
    if super::unix_error_line(&["rsync", "scp", "ssh", "tar", "git", "openssl"], trimmed) {
        return true;
    }
    match trimmed.split_once(" : ") {
        Some((head, tail)) => {
            // `Verb-Noun : сообщение` — так PowerShell печатает ошибку командлета.
            // Требование латиницы и дефиса отсекает сводные строки Robocopy на
            // русской локали («Файлы : 1 0 1 0 0 0»), которые иначе разбирались
            // как ошибка скопировавшего всё шага.
            !tail.is_empty()
                && !head.contains(' ')
                && head.contains('-')
                && head.chars().all(valid_cmdlet_char)
        }
        None => trimmed.starts_with("Exception :") || trimmed.contains("Exception: "),
    }
}

/// Robocopy кодирует результат побитово, и код выше трёх — не одна ошибка, а
/// набор состояний. Без расшифровки шаге остаётся сообщить «код возврата 8»,
/// а пользователю — гадать, скопировалась ли часть файлов и что проверять.
/// Возвращает пустоту для 0–3: они уже считаются успехом или понятным пропуском.
pub fn robocopy_exit_hint(code: i32) -> Option<String> {
    // 0 — нечего копировать, 1 — файлы скопированы, 2 — лишние объекты в
    // приёмнике, 3 — сумма 1 и 2. Всё это штатные исходы.
    if code <= 3 {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    if code & 8 != 0 {
        parts.push("часть файлов не скопирована (ошибки доступа, блокировки или диска)");
    }
    if code & 16 != 0 {
        parts.push("фатальная ошибка: неверный путь, имя или нехватка ресурсов");
    }
    if code & 4 != 0 {
        parts.push("источник и приёмник рассогласованы — объекты есть не с обеих сторон");
    }
    if code & 2 != 0 {
        parts.push("в приёмнике остались лишние объекты");
    }
    if code & 1 != 0 {
        parts.push("часть файлов скопирована до ошибки");
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("; "))
}

fn valid_cmdlet_char(ch: char) -> bool {
    // Только латиница: у PowerShell имя командлета — `Verb-Noun` из ASCII, а
    // кириллическое «слово» перед « : » — это сводка Robocopy, не ошибка.
    ch.is_ascii_alphanumeric() || matches!(ch, '-' | '.' | '_')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// TC 2.3 с базой: robocopy получает пару «каталог источника → своя подпапка
    /// стэйджинга» на файл, а подкаталоги приёмника создаёт отдельный шаг —
    /// внутренняя публикация каталог сама не заводит. Как и разбор источника в
    /// плоском плане, позиции аргументов зависят от хелперов текущей площадки,
    /// поэтому проверка имеет смысл только в Windows.
    #[cfg(windows)]
    #[test]
    fn relative_transfer_splits_robocopy_per_subpath() {
        let commands = plan(&Task::Copy {
            sources: vec!["C:\\base\\a\\x.txt".into(), "C:\\base\\b\\y.txt".into()],
            destination: "C:\\dst".into(),
            overwrite: false,
            base: "C:\\base".into(),
            renamed: vec![],
        });
        let copies: Vec<&ExternalCommand> = commands
            .iter()
            .filter(|c| c.program.to_lowercase().contains("robocopy"))
            .collect();
        assert_eq!(copies.len(), 2, "по одному вызову на файл");
        assert!(copies[0].args[0].ends_with("a"));
        assert!(copies[0].args[1].ends_with("a"));
        assert_eq!(copies[0].args[2], "x.txt");
        assert!(copies[1].args[1].ends_with("b"));
        assert_eq!(copies[1].args[2], "y.txt");
        let published: Vec<&ExternalCommand> = commands
            .iter()
            .filter(|c| c.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG))
            .collect();
        assert_eq!(published.len(), 2);
        assert!(published[0].args[2].ends_with("dst\\a\\x.txt"), "{}", published[0].args[2]);
        assert!(published[1].args[2].ends_with("dst\\b\\y.txt"), "{}", published[1].args[2]);
        let dirs = commands
            .iter()
            .filter(|c| c.label == "Создать подпапки приёмника")
            .count();
        assert_eq!(dirs, 2);
    }

    #[test]
    fn robocopy_codes_above_three_explain_what_survived() {
        for code in 0..=3 {
            assert!(robocopy_exit_hint(code).is_none(), "код {code} штатный");
        }
        let mismatch = robocopy_exit_hint(4).unwrap_or_default();
        assert!(mismatch.contains("рассогласованы"), "{mismatch}");
        let partial = robocopy_exit_hint(5).unwrap_or_default();
        assert!(
            partial.contains("рассогласованы") && partial.contains("часть файлов скопирована"),
            "{partial}"
        );
        let fatal = robocopy_exit_hint(16).unwrap_or_default();
        assert!(fatal.contains("неверный путь"), "{fatal}");
        let access = robocopy_exit_hint(8).unwrap_or_default();
        assert!(access.contains("ошибки доступа"), "{access}");
        // 9 = 8|1: часть файлов всё-таки легла в приёмник.
        let mixed = robocopy_exit_hint(9).unwrap_or_default();
        assert!(
            mixed.contains("ошибки доступа") && mixed.contains("часть файлов скопирована"),
            "{mixed}"
        );
    }

    #[test]
    fn copies_a_single_file_with_robocopy_flags() {
        let commands = plan(&Task::Copy {
            sources: vec!["C:\\a\\b.txt".into()],
            destination: "D:\\out".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        });
        assert_eq!(commands.len(), 4);
        assert_eq!(commands[1].program, "Robocopy.exe");
        assert!(commands[1].args.contains(&"/COPY:DAT".to_string()));
        assert!(!commands[1].args.contains(&"/XC".to_string()));
        assert!(!commands[1].args.contains(&"/NJS".to_string()));
        assert!(commands[1].report_skipped);
        assert!(commands[1].succeeded(Some(1)));
        assert!(!commands[1].succeeded(Some(8)));
        assert_eq!(commands[2].args[0], crate::publish::PUBLISH_FLAG);
        assert!(commands[3].run_on_failure);
    }

    /// Источник делят на каталог и имя хелперы текущей площадки, поэтому позиции
    /// аргументов Robocopy осмысленны только в Windows.
    #[cfg(windows)]
    #[test]
    fn copy_splits_source_into_directory_and_file_name() {
        let commands = plan(&Task::Copy {
            sources: vec!["C:\\a\\b.txt".into()],
            destination: "D:\\out".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        });
        assert_eq!(commands[1].args[0], "C:\\a");
        assert!(commands[1].args[1].contains(".filer-stage-"));
        assert_eq!(commands[1].args[2], "b.txt");
    }

    #[test]
    fn moves_a_directory_with_move_flag() {
        let dir = crate::test_sandbox("win-plan");
        std::fs::create_dir_all(&dir).unwrap();
        let command = robocopy(&dir.to_string_lossy(), "D:\\out", true, false);
        assert!(command.args.contains(&"/E".to_string()));
        assert!(command.args.contains(&"/MOVE".to_string()));
        assert!(command.args.contains(&"/MT:8".to_string()));
        std::fs::remove_dir(&dir).unwrap();
    }

    /// Каталог в staged-конвейере обязан попадать в Robocopy самим собой.
    ///
    /// Публикация ждёт содержимое выбранного каталога в `staging/<имя>`, а
    /// «родитель + /E» без позиционного фильтра складывал туда и незаявленных
    /// соседей, которые потом уходили в приёмник.
    #[test]
    fn staged_directory_copies_only_the_selected_folder() {
        let root = crate::test_sandbox("win-stage-dir");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("folder/inner")).unwrap();
        std::fs::write(root.join("folder/a.txt"), b"a").unwrap();
        std::fs::write(root.join("sibling.txt"), b"s").unwrap();
        let out = root.join("out");
        std::fs::create_dir_all(&out).unwrap();

        let commands = plan(&Task::Copy {
            sources: vec![root.join("folder").to_string_lossy().into_owned()],
            destination: out.to_string_lossy().into_owned(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        });
        let copy = commands
            .iter()
            .find(|command| command.program == "Robocopy.exe")
            .expect("для каталога планируется Robocopy");
        assert_eq!(
            copy.args.first().map(String::as_str),
            Some(root.join("folder").to_string_lossy().as_ref())
        );
        assert!(copy.args[1].contains(".filer-stage-"));
        assert!(copy.args[1].ends_with("folder"));
        assert_eq!(copy.args[2], "/E");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn batches_small_files_instead_of_starting_one_process_each() {
        let root = crate::test_sandbox("win-batch");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let sources = (0..70)
            .map(|index| {
                root.join(format!("f{index}.txt"))
                    .to_string_lossy()
                    .into_owned()
            })
            .collect::<Vec<_>>();
        for source in &sources {
            std::fs::write(source, b"x").unwrap();
        }

        let commands = plan(&Task::Copy {
            sources,
            destination: root.join("out").to_string_lossy().into_owned(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        });

        assert_eq!(commands.len(), 1 + 2 + 70 + 1);
        assert_eq!(
            commands[1]
                .args
                .iter()
                .filter(|value| value.ends_with(".txt"))
                .count(),
            64
        );
        assert_eq!(
            commands[2]
                .args
                .iter()
                .filter(|value| value.ends_with(".txt"))
                .count(),
            6
        );
        assert!(commands[1].args.contains(&"/MT:8".to_string()));
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// «Новое имя» (TC 2.2) на Windows касается только шага публикации: Robocopy
    /// кладёт файл во временный каталог под именем источника, а `internal_publish`
    /// переносит его в приёмник уже под новым. Разделитель цели — `\`, поэтому
    /// проверка живёт здесь, а не в общем `platform`-тесте.
    ///
    /// ИСПОЛНЯЕТСЯ ТОЛЬКО на Windows (зеркало macOS её не видит): проверено
    /// сборкой, прогон — в составе разрешённой Windows-сессии тестов, см. #214.
    #[cfg(windows)]
    #[test]
    fn renamed_target_applies_only_to_the_publish_step() {
        let task = Task::Copy {
            sources: vec!["D:\\base\\a\\x.txt".into(), "D:\\base\\b\\z.txt".into()],
            destination: "D:\\dst".into(),
            overwrite: true,
            base: "D:\\base".into(),
            renamed: vec![crate::platform::TransferName {
                source: "D:\\base\\a\\x.txt".into(),
                name: "new.txt".into(),
            }],
        };
        let commands = plan(&task);
        let publish: Vec<&ExternalCommand> = commands
            .iter()
            .filter(|command| {
                command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG)
            })
            .collect();
        assert_eq!(publish.len(), 2, "по одной публикации на источник: {commands:#?}");
        assert!(
            publish[0].args[1].ends_with("\\a\\x.txt"),
            "временный файл переименован до публикации: {:?}",
            publish[0].args
        );
        assert!(
            publish[0].args[2].ends_with("\\a\\new.txt"),
            "приёмник получил имя источника: {:?}",
            publish[0].args
        );
        assert!(
            publish[1].args[2].ends_with("\\b\\z.txt"),
            "переименование задело соседний объект: {:?}",
            publish[1].args
        );
        let robocopy: Vec<&ExternalCommand> = commands
            .iter()
            .filter(|command| command.program.to_lowercase().contains("robocopy"))
            .collect();
        assert!(
            robocopy.iter().all(|command| !command
                .args
                .iter()
                .any(|arg| arg.contains("new.txt"))),
            "новое имя ушло в Robocopy: {robocopy:#?}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn copy_move_policies_run_against_real_robocopy() {
        use std::fs::{File, FileTimes, OpenOptions};
        use std::process::Command;
        use std::time::{Duration, UNIX_EPOCH};

        let root = crate::test_sandbox("win-transfer-policy");
        let _ = std::fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir_all(&destination).unwrap();

        // Возвращает «был ли провал в плане»: решение о статусе задачи принимает
        // цикл `jobs::execute`, здесь та же маршрутизация шагов.
        let run = |kind: &str, name: &str, overwrite: bool| -> bool {
            let task = if kind == "copy" {
                Task::Copy {
                    sources: vec![source.join(name).to_string_lossy().into_owned()],
                    destination: destination.to_string_lossy().into_owned(),
                    overwrite,
                    renamed: vec![],
                    base: String::new(),
                }
            } else {
                Task::Move {
                    sources: vec![source.join(name).to_string_lossy().into_owned()],
                    destination: destination.to_string_lossy().into_owned(),
                    overwrite,
                    renamed: vec![],
                    base: String::new(),
                }
            };
            let mut failed = false;
            for command in plan(&task) {
                if failed && command.requires_success && !command.run_on_failure {
                    continue;
                }
                let ok = if command.args.first().map(String::as_str)
                    == Some(crate::publish::PUBLISH_FLAG)
                {
                    let request = crate::publish::PublishRequest {
                        from: command.args[1].clone().into(),
                        to: command.args[2].clone().into(),
                        overwrite: command.args[3] == "true",
                    };
                    match crate::publish::run(&request) {
                        Ok(_) => true,
                        Err(error) => {
                            eprintln!("{kind} {name}: публикация не прошла: {error}");
                            false
                        }
                    }
                } else {
                    let output = Command::new(&command.program)
                        .args(&command.args)
                        .output()
                        .unwrap();
                    let ok = command.succeeded(output.status.code());
                    if !ok {
                        eprintln!(
                            "{}: {}\n{}",
                            command.program,
                            output.status,
                            String::from_utf8_lossy(&output.stdout)
                        );
                    }
                    ok
                };
                failed |= !ok;
            }
            failed
        };

        std::fs::write(source.join("copy-skip.txt"), b"source").unwrap();
        std::fs::write(destination.join("copy-skip.txt"), b"target").unwrap();
        // No-clobber без подтверждения перезаписи — провал шага на всех платформах
        // (на macOS то же ожидание в `local_policies_run_against_real_macos_tools`):
        // молчаливый успех показал бы панель, где «скопировано», а файл старый.
        assert!(
            run("copy", "copy-skip.txt", false),
            "копирование на занятую цель не стало провалом шага"
        );
        assert_eq!(
            std::fs::read(destination.join("copy-skip.txt")).unwrap(),
            b"target"
        );
        assert_eq!(
            std::fs::read(source.join("copy-skip.txt")).unwrap(),
            b"source"
        );
        // Провал не оставляет мусора: очистка временного каталога помечена
        // `.always()` и выполняется после неудачного шага.
        assert!(
            std::fs::read_dir(&destination)
                .unwrap()
                .filter_map(|entry| entry.ok())
                .all(|entry| !entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".filer-stage-")),
            "временный каталог остался в приёмнике"
        );

        std::fs::write(source.join("copy-overwrite.txt"), b"source-long").unwrap();
        std::fs::write(destination.join("copy-overwrite.txt"), b"old").unwrap();
        assert!(
            !run("copy", "copy-overwrite.txt", true),
            "копирование с перезаписью провалилось"
        );
        assert_eq!(
            std::fs::read(destination.join("copy-overwrite.txt")).unwrap(),
            b"source-long"
        );

        std::fs::write(source.join("move-skip.txt"), b"source").unwrap();
        std::fs::write(destination.join("move-skip.txt"), b"target").unwrap();
        assert!(
            run("move", "move-skip.txt", false),
            "перенос на занятую цель не стал провалом шага"
        );
        assert!(
            source.join("move-skip.txt").exists(),
            "источник удалён после конфликта переноса"
        );
        assert_eq!(
            std::fs::read(destination.join("move-skip.txt")).unwrap(),
            b"target"
        );

        std::fs::write(source.join("move-overwrite.txt"), b"source-long").unwrap();
        std::fs::write(destination.join("move-overwrite.txt"), b"old").unwrap();
        assert!(
            !run("move", "move-overwrite.txt", true),
            "перенос с перезаписью провалился"
        );
        assert!(!source.join("move-overwrite.txt").exists());
        assert_eq!(
            std::fs::read(destination.join("move-overwrite.txt")).unwrap(),
            b"source-long"
        );

        std::fs::write(source.join("same-metadata.txt"), b"old").unwrap();
        std::fs::write(destination.join("same-metadata.txt"), b"new").unwrap();
        let modified = UNIX_EPOCH + Duration::from_secs(1_577_836_800);
        for path in [
            source.join("same-metadata.txt"),
            destination.join("same-metadata.txt"),
        ] {
            OpenOptions::new()
                .write(true)
                .open(path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(modified))
                .unwrap();
        }
        assert!(
            !run("copy", "same-metadata.txt", true),
            "копирование пары с одинаковой датой провалилось"
        );
        assert_eq!(
            std::fs::read(destination.join("same-metadata.txt")).unwrap(),
            b"old"
        );
        assert!(File::open(source.join("same-metadata.txt")).is_ok());

        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn editor_uses_notepad_with_the_literal_path() {
        let command = editor_command("D:\\a b.txt", None);
        assert_eq!(command.label, "Правка");
        assert_eq!(command.program, "notepad.exe");
        assert_eq!(command.args, vec!["D:\\a b.txt"]);
    }

    /// Своя программа из настроек (TC 3.5, шаг 1): имя идёт вместо Блокнота, путь
    /// остаётся единственным аргументом и остаётся литеральным.
    #[test]
    fn editor_prefers_the_user_program() {
        let command = editor_command("D:\\a b.txt", Some("notepad2.exe"));
        assert_eq!(command.label, "Правка");
        assert_eq!(command.program, "notepad2.exe");
        assert_eq!(command.args, vec!["D:\\a b.txt"]);
    }

    #[test]
    fn terminal_uses_windows_terminal_and_literal_paths() {
        let local = terminal_command("D:\\a b");
        assert_eq!(local.program, "wt.exe");
        assert_eq!(local.args, vec!["-d", "D:\\a b"]);

        let remote = terminal_command("user@host:/tmp/a b");
        assert_eq!(remote.program, "wt.exe");
        assert_eq!(remote.args[0], "ssh");
        assert_eq!(remote.args[1], "-t");
        assert_eq!(remote.args[2], "user@host");
        assert!(remote.args[3].contains("cd -- '/tmp/a b'"));
        assert!(remote.args[3].contains("${SHELL:-/bin/sh}"));
    }

    #[test]
    fn open_uses_powershell_start_process() {
        let commands = plan(&Task::Open {
            path: r"C:\a\b.txt".into(),
        });
        assert!(
            commands[0].program.ends_with("powershell.exe"),
            "{}",
            commands[0].program
        );
        assert!(commands[0]
            .args
            .last()
            .unwrap()
            .contains("Start-Process -FilePath 'C:\\a\\b.txt'"));
    }

    /// Ссылка идёт той же оболочке, что и открытие файла, но адрес обязан быть экранирован
    /// одинарной кавычкой: кавычка внутри адреса не имеет права стать концом строки. Флаги
    /// тоже проверяются — без `-NonInteractive` отказ схемы показал бы окно оболочки.
    #[test]
    fn link_command_quotes_the_url_for_the_shell() {
        let command = link_command("https://e.ru/it's?x=1&y=2");
        assert_eq!(command.label, "Открыть ссылку");
        assert!(
            command.program.ends_with("powershell.exe"),
            "{}",
            command.program
        );
        for flag in ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"] {
            assert!(
                command.args.iter().any(|value| value == flag),
                "оболочка вызвана без флага {flag}: {:?}",
                command.args
            );
        }
        let script = command.args.last().unwrap();
        assert!(script.contains("$ErrorActionPreference = 'Stop'"), "{script}");
        assert!(
            script.contains("Start-Process -FilePath 'https://e.ru/it''s?x=1&y=2'"),
            "кавычка обязана удвоиться: {script}"
        );
    }

    /// Проверка живучести плана `Open`: `-LiteralPath` у `Start-Process` нет, и
    /// шаг падал только в живом интерфейсе — строка плана выглядела корректно.
    #[cfg(windows)]
    #[test]
    fn open_plan_uses_a_parameter_the_shell_recognises() {
        let script = "(Get-Command Start-Process).Parameters.Keys -contains 'FilePath'";
        let command = powershell("Проверить оболочку", script);
        let output = std::process::Command::new(&command.program)
            .args(&command.args)
            .output()
            .expect("PowerShell недоступен");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            "True",
            "у Start-Process нет параметра FilePath — план Open надо менять"
        );
    }

    /// Алиас из `WindowsApps` не должен попадать в план даже когда `SystemRoot`
    /// пустой или указывает в несуществующий каталог.
    #[test]
    fn shell_program_prefers_the_absolute_powershell() {
        let hit = |path: &Path| {
            path.to_string_lossy()
                .ends_with(r"System32\WindowsPowerShell\v1.0\powershell.exe")
        };
        assert_eq!(
            powershell_program(Some(r"C:\WINDOWS"), hit),
            r"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe"
        );
        assert_eq!(
            powershell_program(Some(r"C:\WINDOWS\"), hit),
            r"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe"
        );
        assert_eq!(powershell_program(Some(r"   "), hit), "powershell.exe");
        assert_eq!(powershell_program(None, hit), "powershell.exe");
        assert_eq!(powershell_program(Some(r"C:\WINDOWS"), |_| false), "powershell.exe");
    }

    #[cfg(windows)]
    #[test]
    fn rename_policy_uses_no_clobber_or_forced_move() {
        let safe = rename(r"C:\a\b.txt", r"C:\a\c.txt", false);
        assert_eq!(safe.args[0], crate::publish::PUBLISH_FLAG);
        assert_eq!(safe.args.last().map(String::as_str), Some("false"));

        let overwrite = rename(r"C:\a\b.txt", r"C:\a\c.txt", true);
        let script = overwrite.args.last().unwrap();
        assert!(script.contains("Move-Item"));
        assert!(script.contains("-Destination 'C:\\a\\c.txt'"));
        assert!(script.contains("-Force"));
    }

    #[cfg(windows)]
    #[test]
    fn rename_policy_runs_against_real_powershell() {
        use std::process::Command;

        let root = crate::test_sandbox("win-rename-policy");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let source = root.join("a.txt");
        let target = root.join("b.txt");
        std::fs::write(&source, b"source").unwrap();
        std::fs::write(&target, b"target").unwrap();

        let run = |overwrite: bool| {
            let commands = plan(&Task::Rename {
                from: source.to_string_lossy().into_owned(),
                to: target.to_string_lossy().into_owned(),
                overwrite,
            });
            let command = &commands[0];
            if command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG) {
                crate::publish::run(&crate::publish::PublishRequest {
                    from: command.args[1].clone().into(),
                    to: command.args[2].clone().into(),
                    overwrite: command.args[3] == "true",
                })
                .is_ok()
            } else {
                Command::new(&command.program)
                    .args(&command.args)
                    .status()
                    .map(|status| status.success())
                    .unwrap_or(false)
            }
        };

        let refused = run(false);
        assert!(!refused);
        assert!(source.exists());
        assert_eq!(std::fs::read(&target).unwrap(), b"target");

        let replaced = run(true);
        assert!(replaced);
        assert!(!source.exists());
        assert_eq!(std::fs::read(&target).unwrap(), b"source");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn create_policies_run_against_real_powershell() {
        use std::fs::{FileTimes, OpenOptions};
        use std::process::Command;
        use std::time::{Duration, UNIX_EPOCH};

        let root = crate::test_sandbox("win-create-policy");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let directory = root.join("folder");
        let file = root.join("a.txt");

        let run = |task: Task| {
            let commands = plan(&task);
            assert_eq!(commands.len(), 1);
            Command::new(&commands[0].program)
                .args(&commands[0].args)
                .output()
                .unwrap()
        };

        assert!(run(Task::Mkdir {
            path: directory.to_string_lossy().into_owned()
        })
        .status
        .success());
        assert!(directory.is_dir());
        assert!(!run(Task::Mkdir {
            path: directory.to_string_lossy().into_owned()
        })
        .status
        .success());

        assert!(run(Task::Touch {
            path: file.to_string_lossy().into_owned(),
            update_existing: false,
        })
        .status
        .success());
        std::fs::write(&file, b"keep").unwrap();
        let old = UNIX_EPOCH + Duration::from_secs(1_577_836_800);
        OpenOptions::new()
            .write(true)
            .open(&file)
            .unwrap()
            .set_times(FileTimes::new().set_modified(old))
            .unwrap();
        let before = std::fs::metadata(&file).unwrap().modified().unwrap();

        assert!(!run(Task::Touch {
            path: file.to_string_lossy().into_owned(),
            update_existing: false,
        })
        .status
        .success());
        assert_eq!(std::fs::read(&file).unwrap(), b"keep");
        assert_eq!(
            std::fs::metadata(&file).unwrap().modified().unwrap(),
            before
        );

        assert!(run(Task::Touch {
            path: file.to_string_lossy().into_owned(),
            update_existing: true,
        })
        .status
        .success());
        assert_eq!(std::fs::read(&file).unwrap(), b"keep");
        assert!(std::fs::metadata(&file).unwrap().modified().unwrap() > before);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn batched_copy_runs_against_real_robocopy() {
        use std::process::Command;

        let root = crate::test_sandbox("win-batch-live");
        let _ = std::fs::remove_dir_all(&root);
        let source = root.join("src");
        let destination = root.join("dst");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir_all(&destination).unwrap();
        let sources = (0..70)
            .map(|index| {
                source
                    .join(format!("f{index}.txt"))
                    .to_string_lossy()
                    .into_owned()
            })
            .collect::<Vec<_>>();
        for (index, path) in sources.iter().enumerate() {
            std::fs::write(path, format!("{index}")).unwrap();
        }
        let commands = plan(&Task::Copy {
            sources,
            destination: destination.to_string_lossy().into_owned(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        });
        // План виндовского копирования — не «одна команда на всё»: 1 подготовка
        // временного каталога + 2 пакета Robocopy (`TRANSFER_BATCH_SIZE` = 64) +
        // по публикации на объект (атомарный no-clobber) + уборка = 74. Ожидание
        // `2` пришло из POSIX-теста, где пакет действительно один и публикация
        // каталога тоже одна.
        assert_eq!(commands.len(), 74);
        assert_eq!(
            commands
                .iter()
                .filter(|command| command.program == "Robocopy.exe")
                .count(),
            2
        );
        for command in &commands {
            // Публикация планируется как шаг внутреннего CLI этого же бинарника,
            // а тестовый harness флаг не разбирает — вызываем тот же код напрямую.
            let ok =
                if command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG) {
                    crate::publish::run(&crate::publish::PublishRequest {
                        from: command.args[1].clone().into(),
                        to: command.args[2].clone().into(),
                        overwrite: command.args[3] == "true",
                    })
                    .is_ok()
                } else {
                    let output = Command::new(&command.program)
                        .args(&command.args)
                        .output()
                        .unwrap();
                    command.succeeded(output.status.code())
                };
            assert!(ok, "{}: шаг не завершился успехом", command.label);
        }
        for index in 0..70 {
            assert_eq!(
                std::fs::read(destination.join(format!("f{index}.txt"))).unwrap(),
                format!("{index}").as_bytes()
            );
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn recycles_files_per_item() {
        let commands = plan(&Task::Delete {
            paths: vec!["C:\\a.txt".into(), "C:\\b".into()],
            permanent: false,
        });
        assert_eq!(commands.len(), 2);
        assert!(commands[0].args.last().unwrap().contains("DeleteFile"));
        assert!(commands[0]
            .args
            .last()
            .unwrap()
            .contains("Microsoft.VisualBasic"));
        assert!(commands[1].args.last().unwrap().contains("DeleteFile"));
        let wiped = plan(&Task::Delete {
            paths: vec!["C:\\a.txt".into()],
            permanent: true,
        });
        assert!(wiped[0].args.last().unwrap().contains("Remove-Item"));
    }

    #[test]
    fn touch_never_truncates_an_existing_file() {
        let commands = plan(&Task::Touch {
            path: r"C:\a\b.txt".into(),
            update_existing: false,
        });
        let script = commands[0].args.last().unwrap();
        assert!(script.contains("Test-Path"));
        assert!(script.contains("throw 'target exists'"));
        assert!(!script.contains("LastWriteTime"));
        assert!(!script.contains("-Force"), "New-Item -Force затирает файл");
        let update = plan(&Task::Touch {
            path: r"C:\a\b.txt".into(),
            update_existing: true,
        });
        assert!(update[0].args.last().unwrap().contains("LastWriteTime"));
        assert!(!update[0].args.last().unwrap().contains("throw"));
    }

    #[test]
    fn quotes_apostrophes_in_powershell_paths() {
        let commands = plan(&Task::Mkdir {
            path: r"C:\it's here".into(),
        });
        assert!(commands[0]
            .args
            .last()
            .unwrap()
            .contains(r"'C:\it''s here'"));
    }

    #[test]
    fn classifies_error_lines() {
        assert!(is_error_line(
            "2026-11-29 17:00:00 ERROR 2 (0x00000002) Не найден путь."
        ));
        assert!(is_error_line("Rename-Item : Cannot find path 'x'."));
        assert!(is_error_line("ERROR: file not found"));
        assert!(!is_error_line("New File        1234 notes.txt"));
        assert!(!is_error_line("Всего: 1"));
    }

    /// Русская сводка Robocopy — не ошибка: `Файлы : 1 0 1 0 0 0` совпадала с
    /// формой командлета PowerShell, и успешно скопировавший шаг получал
    /// сообщение об ошибке в журнале.
    #[test]
    fn robocopy_summary_lines_are_not_errors() {
        for line in [
            "Каталоги : 1 1 0 0 0 0",
            "Файлы : 1 0 1 0 0 0",
            "Байты : 1536 1024 512 0 0 0",
            "Скорость : 1 234 567 Байт/сек.",
            "Ошибки : 0",
        ] {
            assert!(!is_error_line(line), "сводка не должна быть ошибкой: {line}");
        }
    }

    /// OpenSSH, bsdtar и Git для Windows пишут по-английски и без «ERROR»:
    /// без этой ветки сбой фолбэчного транспорта оставался невидимым.
    #[test]
    fn console_tool_error_lines_are_errors() {
        assert!(is_error_line("rsync: error: read failure"));
        assert!(is_error_line("scp: Connection closed"));
        assert!(is_error_line("tar: cannot open archive: No such file or directory"));
        assert!(is_error_line("ssh: connect to host 10.0.0.1 port 22: Connection refused"));
        assert!(is_error_line("Permission denied"));
    }
}
