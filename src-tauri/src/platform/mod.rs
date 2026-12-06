//! Ядро платформенного слоя.
//!
//! Filer сам ничего не копирует и не удаляет: он превращает задачу в цепочку
//! готовых к запуску консольных команд нативной ОС, а затем разбирает их вывод.
//! Поэтому здесь только описание задач, планировщик и разбор ответа площадок.

pub mod linux;
pub mod mac;
pub mod win;

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::{Command, Stdio};

/// Одна команда внешней программы вместе со способом понять её успех.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalCommand {
    pub label: String,
    pub program: String,
    pub args: Vec<String>,
    /// Robocopy, certutil и `explorer` сообщают об успехе ненулевым кодом.
    pub success: Vec<i32>,
    /// Для copy/move сводка Robocopy нужна, чтобы пропуск файла не выглядел
    /// успешной перезаписью. У остальных команд столько строк не требуется.
    pub report_skipped: bool,
    /// Шаг удаления источника после переноса: не запускать, если copy failed.
    pub requires_success: bool,
    /// Удаление временного пути: шаг выполняется и после ошибки предыдущего
    /// шага, и после отмены задачи, иначе в приёмнике остаётся `.filer-stage-*`.
    pub run_on_failure: bool,
    /// Шаг пишет в путь, который пользователь видит в панели: публикация из
    /// staging, rsync-синхронизация или распаковка архива. Нужен только чтобы
    /// после сбоя сказать, изменён ли приёмник, а не оставить «код возврата N».
    pub writes_receiver: bool,
    /// Пишет в видимый путь приёмника не атомарно по набору: rsync, Robocopy,
    /// tar-распаковка и `mv` между разделами. Обрыв такого шага оставляет часть
    /// объектов обновлённой, в отличие от атомарной публикации, где неудачный шаг
    /// значит «объект не размещён, приёмник цел».
    pub partial_write: bool,
    /// Внутри одного объекта шаг пишет прямо по видимому пути, поэтому обрыв
    /// оставляет недописанный файл: Robocopy, tar-распаковка, `mv` между
    /// разделами. rsync так не делает — проверено 30.11.2026 на openrsync: он
    /// пишет в `.имя.XXXXXX` и переименовывает, а обрезанная передача оставляет
    /// только полностью перенесённые файлы.
    pub torn_write: bool,
    /// Шаг удаляет исходный объект пользователя. После его успеха откат уже
    /// невозможен, и часть перенесённого набора лежит в двух местах.
    pub removes_source: bool,
}

impl ExternalCommand {
    pub fn new(label: &str, program: &str, args: &[&str]) -> Self {
        Self {
            label: label.to_string(),
            program: program.to_string(),
            args: args.iter().map(|value| value.to_string()).collect(),
            success: vec![0],
            report_skipped: false,
            requires_success: false,
            run_on_failure: false,
            writes_receiver: false,
            partial_write: false,
            torn_write: false,
            removes_source: false,
        }
    }

    #[must_use]
    pub fn with_success(mut self, codes: &[i32]) -> Self {
        self.success = codes.to_vec();
        self
    }

    #[must_use]
    pub fn report_skipped(mut self) -> Self {
        self.report_skipped = true;
        self
    }

    #[must_use]
    pub fn after_success(mut self) -> Self {
        self.requires_success = true;
        self
    }

    #[must_use]
    pub fn always(mut self) -> Self {
        self.run_on_failure = true;
        self
    }

    /// Шаг меняет объект по видимому пути приёмника, но атомарно: неудача
    /// значит «не размещено», а не «размещено наполовину».
    #[must_use]
    pub fn writes_receiver(mut self) -> Self {
        self.writes_receiver = true;
        self
    }

    /// Шаг пишет в видимый путь приёмника наборами: после обрыва часть объектов
    /// уже обновлена, и журнал обязан сказать об этом прямо.
    #[must_use]
    pub fn partial_write(mut self) -> Self {
        self.writes_receiver = true;
        self.partial_write = true;
        self
    }

    /// Шаг может оставить недописанный файл по видимому пути: подразумевает
    /// частичность набора из `partial_write`.
    #[must_use]
    pub fn torn_write(mut self) -> Self {
        self.writes_receiver = true;
        self.partial_write = true;
        self.torn_write = true;
        self
    }

    /// Шаг удаляет исходный объект пользователя.
    #[must_use]
    pub fn removes_source(mut self) -> Self {
        self.removes_source = true;
        self
    }

    pub fn succeeded(&self, code: Option<i32>) -> bool {
        code.is_some_and(|code| self.success.contains(&code))
    }
}

/// Одна строка группового переименования. Пути полные, как их видит панель: для
/// локальной площадки — обычный путь ОС. Имя поля `caseOnly` фиксируется
/// вариантом ниже: план строится во фронтенде и приходит тем же JSON, а
/// несовпадение имён serde проглотил бы как `false` (см. тест
/// `rename_many_json_matches_frontend_payload`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamePair {
    pub from: String,
    pub to: String,
    /// Имя отличается от исходного только регистром.
    #[serde(default)]
    pub case_only: bool,
}

/// Имя приёмника для одного источника: «Новое имя» в диалоге конфликта (TC 2.2).
/// От `RenamePair` отличается тем, что объект создаётся, а не переименовывается:
/// источник остаётся на месте, и менять нужно только цель.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferName {
    pub source: String,
    pub name: String,
}

/// Задача, которую умеют все площадки. Фронтенд присылает её тем же JSON, поэтому
/// имена вариантов остаются змеиными (`kind: "rename_many"`), а имена полей —
/// верблюжими, как у всех структур на проводе (`RenamePair`, `LocalEntry`).
/// `rename_all_fields` здесь обязателен: аргументы команды Tauri конвертит сам, а
/// содержимое `Task` разбирает serde, и без атрибута фронтендский `updateExisting`
/// молча читался бы как `#[serde(default)]` (#219).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", rename_all_fields = "camelCase", tag = "kind")]
pub enum Task {
    Copy {
        sources: Vec<String>,
        destination: String,
        /// false — не перезаписывать объект, если он появился после пред-проверки.
        #[serde(default)]
        overwrite: bool,
        /// Каталог, относительно которого сохраняются подпапки (TC 2.3,
        /// «Keep relative paths»). Пусто — каждый объект приходит под своим
        /// именем, как до этой функции.
        #[serde(default)]
        base: String,
        /// Имена приёмника для отдельных источников (TC 2.2, «Новое имя» в
        /// диалоге конфликта). Меняется только последнее имя цели: подпапки
        /// остаются относительным путём источника, а стэйджинг — под именем
        /// источника, потому что средств переноса кладёт объект туда сам.
        #[serde(default)]
        renamed: Vec<TransferName>,
    },
    Move {
        sources: Vec<String>,
        destination: String,
        #[serde(default)]
        overwrite: bool,
        /// См. `Copy::base`: перенос тоже умеет сохранять структуру.
        #[serde(default)]
        base: String,
        /// См. `Copy::renamed`.
        #[serde(default)]
        renamed: Vec<TransferName>,
    },
    Rename {
        from: String,
        to: String,
        #[serde(default)]
        overwrite: bool,
    },
    /// Групповое переименование (TC 2.1): строки приходят уже упорядоченными —
    /// план зависимостей «моё имя освободит чужой приёмник» строит фронтенд.
    RenameMany {
        pairs: Vec<RenamePair>,
    },
    Mkdir {
        path: String,
    },
    Touch {
        path: String,
        /// false — создать только новый файл; true — разрешено обновить время.
        #[serde(default)]
        update_existing: bool,
    },
    Delete {
        paths: Vec<String>,
        /// false — в корзину, true — сразу с диска.
        permanent: bool,
    },
    Hash {
        paths: Vec<String>,
        /// md5 | sha1 | sha256 | sha512; всё, что не перечислено, платформы
        /// считают как sha256
        algorithm: String,
    },
    Reveal {
        path: String,
    },
    /// Открыть файл связанной программой ОС или каталог в файловом менеджере.
    Open {
        path: String,
    },
    /// Синхронизация каталога в каталог. Движок приходит из плана: пользователь
    /// подтверждает именно то, чем считались изменения.
    Sync {
        source: String,
        destination: String,
        /// true — приёмник становится точной копией источника, лишнее удаляется.
        delete: bool,
        engine: crate::sync::Engine,
        /// true — rsync сравнивает содержимое, а не только размер и mtime.
        #[serde(default)]
        checksum: bool,
    },
}

/// Флаг `CreateProcess`, которым Windows не создаёт окно консоли для дочернего
/// консольного процесса; равен `CREATE_NO_WINDOW` из WinAPI.
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Собирает запуск внешней утилиты без всплывающего окна консоли.
///
/// Filer — GUI-процесс без собственной консоли, и Windows выделяет новое чёрное
/// окно каждому запуску консольной утилиты: Robocopy, PowerShell, `fc`, `ssh`,
/// `taskkill`. Наблюдение пользователя 06.12.2026 — на `F5` и подобных операциях
/// окна мелькают поверх панелей (issue #328). `CREATE_NO_WINDOW` убирает окно и
/// оставляет трубы `stdout`/`stderr` рабочими, поэтому разбор вывода, прогресс и
/// отмена не меняются.
///
/// На площадках кроме Windows это обычный `Command::new`: флаг существует только
/// в `CreateProcess`.
pub fn quiet_command(program: &str) -> Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut builder = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        builder.creation_flags(CREATE_NO_WINDOW);
    }
    builder
}

/// Собирает запуск, который обязан остаться видимым: интерактивный терминал и
/// текстовый редактор. Консольному редактору окно нужно как интерфейс — иначе
/// процесс стал бы невидимым, недоступным ни для чтения, ни для остановки.
pub fn visible_command(program: &str) -> Command {
    Command::new(program)
}

#[tauri::command]
pub async fn open_system_terminal(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_terminal(&path))
        .await
        .map_err(|error| format!("Запуск терминала прерван: {error}"))?
}

/// Открывает штатный терминал ОС и сразу возвращает управление: интерактивный
/// процесс не должен занимать единственный слот очереди файловых задач.
pub fn open_terminal(path: &str) -> Result<(), String> {
    let command = match std::env::consts::OS {
        "windows" => win::terminal_command(path),
        "macos" => mac::terminal_command(path),
        _ => linux::terminal_command(path),
    };
    let mut child = visible_command(&command.program);
    child.args(command.args);
    child
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    child
        .spawn()
        .map_err(|error| format!("не удалось открыть терминал: {error}"))?;
    Ok(())
}

#[tauri::command]
pub async fn open_editor(path: String, program: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || edit_file(&path, program.as_deref()))
        .await
        .map_err(|error| format!("Запуск редактора прерван: {error}"))?
}

/// Значение поля «своя программа» (TC 3.5, шаг 1). Пустое и пробельное означают
/// «штатная программа площадки»: фронтенд обязан прислать им `null`, но поле
/// правится человеком, поэтому пробелы срезаются и здесь.
pub(crate) fn editor_program(program: Option<&str>) -> Option<&str> {
    let value = program?.trim();
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

/// Отдаёт файл штатному текстовому редактору ОС и сразу возвращает управление:
/// редактор живёт дольше запроса, а его ожидание заняло бы единственный слот
/// очереди файловых задач (так же устроен запуск терминала).
pub fn edit_file(path: &str, program: Option<&str>) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("Правка: путь пуст".to_string());
    }
    if let crate::sync::Endpoint::Remote { host, path: _ } = crate::sync::Endpoint::parse(path) {
        return Err(format!(
            "Правка: {host} — удалённый файл, редактор умеет только локальные"
        ));
    }
    let editor = editor_program(program);
    let command = match std::env::consts::OS {
        "windows" => win::editor_command(path, editor),
        "macos" => mac::editor_command(path, editor),
        _ => linux::editor_command(path, editor),
    };
    let mut child = visible_command(&command.program);
    child.args(&command.args);
    child
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    child
        .spawn()
        .map_err(|error| format!("не удалось открыть редактор: {error}"))?;
    Ok(())
}

/// Разбирает SSH-путь для терминала. Хост уже прошёл валидацию Endpoint, а путь
/// возвращается отдельно, чтобы каждая площадка могла применить свои кавычки.
pub fn remote_terminal_parts(path: &str) -> Option<(String, String)> {
    let crate::sync::Endpoint::Remote { host, path } = crate::sync::Endpoint::parse(path) else {
        return None;
    };
    if !crate::sync::valid_ssh_host(&host) {
        return None;
    }
    let script = format!(
        "cd -- {} && exec \"${{SHELL:-/bin/sh}}\" -l",
        crate::sync::sh_quote(&path)
    );
    Some((host, script))
}

/// План задачи для текущей ОС. Команд всегда несколько: по одной на объект,
/// чтобы прогресс и отмена были на уровне файла, а не всего выделения.
pub fn plan(task: &Task) -> Vec<ExternalCommand> {
    if let Some(commands) = crate::remote::plan_task(task) {
        return commands;
    }
    if let Some(commands) = crate::sync::remote_move_commands(task) {
        return commands;
    }
    if let Some(commands) = crate::sync::remote_copy_commands(task) {
        return commands;
    }
    match std::env::consts::OS {
        "windows" => win::plan(task),
        "macos" => mac::plan(task),
        _ => linux::plan(task),
    }
}

/// Команды синхронизации: движок уже выбран планом, здесь только сборка запуска.
pub fn plan_sync(task: &Task) -> Option<Vec<ExternalCommand>> {
    match task {
        Task::Sync {
            source,
            destination,
            delete,
            engine,
            checksum,
        } => Some(crate::sync::apply_commands(
            source,
            destination,
            *delete,
            *engine,
            *checksum,
        )),
        _ => None,
    }
}

/// Побайтовое сравнение двух локальных файлов штатной утилитой ОС — для
/// диалога конфликта (TC 2.2). Вывод утилиты не разбирается: вердикт целиком
/// описывает код возврата (0 — совпадают, 1 — различаются).
pub fn compare_command(left: &str, right: &str) -> ExternalCommand {
    match std::env::consts::OS {
        "windows" => win::compare_command(left, right),
        _ => posix_compare_command(left, right),
    }
}

/// `cmp -s` ничего не печатает и отвечает кодом; `--` нужен, чтобы имя файла,
/// начинающееся с `-`, не читалось как опция.
pub fn posix_compare_command(left: &str, right: &str) -> ExternalCommand {
    ExternalCommand::new("Сравнить", "cmp", &["-s", "--", left, right])
}

/// Принадлежит ли строка вывода ошибке, а не обычному прогрессу.
pub fn is_error_line(line: &str) -> bool {
    match std::env::consts::OS {
        "windows" => win::is_error_line(line),
        "macos" => mac::is_error_line(line),
        _ => linux::is_error_line(line),
    }
}

/// Что означает ненулевой код возврата конкретной утилиты ОС. `None` — код без
/// дополнительного смысла, обычная ошибка. Разбор привязан к имени программы, а
/// не к текущей ОС: спланированный на Windows шаг разбирается так же в тестах.
pub fn explain_exit_code(program: &str, code: Option<i32>) -> Option<String> {
    let code = code?;
    // План может сослаться и на полное имя (`/usr/bin/ssh`,
    // `C:\Windows\System32\tar.exe`), поэтому сравниваем базовое имя без `.exe`.
    let name = program
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(program)
        .to_ascii_lowercase();
    let name: &str = name.strip_suffix(".exe").unwrap_or(&name);
    if name.starts_with("robocopy") {
        return win::robocopy_exit_hint(code);
    }
    if matches!(name, "ssh" | "scp" | "sftp") {
        return ssh_family_hint(name, code);
    }
    if name == "rsync" {
        return rsync_hint(code);
    }
    if name == "tar" || name == "bsdtar" || name == "gtar" {
        return tar_hint(code);
    }
    None
}

/// SSH-обёртка и её переносчики: у них один и тот же смысл у 255, и он не
/// похож на ошибку файла.
fn ssh_family_hint(name: &str, code: i32) -> Option<String> {
    match code {
        255 => Some(
            "сессия SSH оборвалась или не установилась: передача не дошла до конца, целевой объект не опубликован, источник не удалён"
                .to_string(),
        ),
        1 if name == "scp" => Some(
            "scp сообщил об ошибке протокола: файл в приёмнике не дописан, публикация не выполнена"
                .to_string(),
        ),
        1 if name == "sftp" => Some("sftp: ошибка протокола передачи".to_string()),
        _ => None,
    }
}

/// Коды возврата rsync по man-страницам GNU rsync 3.4.1 (WSL) и openrsync из
/// macOS — сверены 30.11.2026. Семейства расходятся в кодах 1 и 2: `/usr/bin/
/// rsync` в macOS это openrsync, у которого 1 — любая ошибка, а 2 — удалённая
/// версия старше локальной; остальные коды openrsync не выдаёт, и они читаются
/// как GNU. Таблица нужна не как справочник, а ради следствия для приёмника:
/// коды 23, 24, 25, 30 означают «данные ушли не все», и после них старый список
/// показывать нельзя.
fn rsync_hint(code: i32) -> Option<String> {
    let hint = match code {
        1 => "rsync: ошибка передачи (openrsync на macOS так сообщает о любом сбое, GNU rsync — о синтаксической ошибке или неверных опциях); причину читай из stderr",
        2 => "rsync: несовместимость протокола — openrsync означает, что удалённая версия старше локальной, GNU rsync — что опции несовместимы; обновление не выполнено",
        3 => "rsync: не удалось выбрать входные или выходные файлы и каталоги — источник или приёмник недоступен",
        4 => "rsync: действие не поддерживается (например, опция есть у клиента, но нет у сервера)",
        5 => "rsync: не удалось запустить клиент-серверный протокол",
        6 => "rsync: удалённый демон не может дописать свой лог-файл",
        10 => "rsync: ошибка сокета — сеть оборвалась во время передачи",
        11 => "rsync: ошибка ввода-вывода — источник или приёмник не читается/не пишется",
        12 => {
            "rsync: поток данных усечён или испорчен (обрыв трубы на одной из половин)"
        }
        13 => "rsync: ошибка при выводе собственных сообщений — причину смотреть в stderr",
        14 => "rsync: ошибка межпроцессного взаимодействия",
        20 => "rsync: процесс прерван сигналом (SIGUSR1 или SIGINT) — так выглядит отмена",
        21 => "rsync: ошибка waitpid — дочерний процесс не завершился корректно",
        22 => "rsync: не хватило памяти на буферы обмена",
        23 => "rsync: передача частичная — часть объектов не скопирована",
        24 => "rsync: источник изменился во время чтения (объекты исчезли), приёмник обновлён не по всем",
        25 => "rsync: лимит --max-delete остановил удаления — приёмник синхронизирован не полностью",
        30 => "rsync: таймаут обмена данными — часть объектов не передана",
        35 => "rsync: таймаут при подготовке соединения с демоном",
        _ => return None,
    };
    Some(hint.to_string())
}

/// GNU tar и bsdtar коды трактуют по-разному (у GNU 1 — предупреждение, у bsdtar
/// 1 — основной код ошибки), поэтому формулировка описывает следствие для
/// набора, а не конкретную причину: живой прогон 30.11.2026 на bsdtar 3.5.3 дал
/// код 1 именно на усечённом потоке при распаковке.
fn tar_hint(code: i32) -> Option<String> {
    let hint = match code {
        1 => "tar: у GNU это предупреждение (файлы отличаются или изменились при чтении), у bsdtar — основной код ошибки: архив собран или распакован не целиком",
        2 => "tar: фатальная ошибка, архив усечён или повреждён и распаковывается не целиком",
        _ => return None,
    };
    Some(hint.to_string())
}

/// Разбор отпечатка из вывода хеш-утилиты. Форматы разные: POSIX-версии печатают
/// «отпечаток  путь», BSD — «SHA256 (файл) = отпечаток», certutil разбивает hex
/// пробелами. Берём токен длиной ровно в известный отпечаток: произвольная
/// hex-последовательность в имени файла не должна сойти за отпечаток.
pub fn parse_hash(output: &str) -> Option<String> {
    output
        .split_whitespace()
        .filter(|token| matches!(token.len(), 32 | 40 | 64 | 128))
        .filter(|token| token.chars().all(|ch| ch.is_ascii_hexdigit()))
        .max_by_key(|token| token.len())
        .map(str::to_ascii_lowercase)
}

/// Утилиты POSIX печатают ошибки префиксом «имя_программы: текст». Одного
/// префикса мало: rsync и сетевой стек дают строки без него («rsync error: …»,
/// «Permission denied», «command not found»), и при обрезке хвоста вывода такие
/// ошибки терялись бы молча — задача выглядела бы успешной.
const UNIX_ERROR_MARKERS: &[&str] = &[
    "error:",
    "permission denied",
    "connection refused",
    "connection reset",
    "connection closed",
    "connection timed out",
    "connection abort",
    "host key verification failed",
    "no route to host",
    "network is unreachable",
    "command not found",
    "no space left on device",
    // Обрыв трубы и усечённый поток: без этих строк задача, у которой ребёнок
    // умер по SIGPIPE или сервер закрыл соединение посреди передачи, выглядела бы
    // как обычный вывод без ошибок.
    "broken pipe",
    "unexpected end of file",
    "unexpected eof",
    "error in rsync protocol data stream",
    "client_loop: send disconnect",
    "received disconnect",
    "operation timed out",
];

pub fn unix_error_line(tools: &[&str], line: &str) -> bool {
    let trimmed = line.trim_start();
    if tools
        .iter()
        .any(|tool| trimmed.starts_with(&format!("{tool}: ")))
    {
        return true;
    }
    let lower = trimmed.to_lowercase();
    UNIX_ERROR_MARKERS
        .iter()
        .any(|marker| lower.contains(marker))
}

pub fn parent(path: &str) -> String {
    Path::new(path)
        .parent()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| ".".to_string())
}

pub fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub fn join_path(base: &str, name: &str) -> String {
    Path::new(base).join(name).to_string_lossy().into_owned()
}

/// Проверка тела задачи на границе IPC: имена приёмника из диалога конфликта
/// (TC 2.2) обязаны быть проверены до планирования. Иначе «Новое имя» с
/// разделителем записало бы объект вне приёмника, а задача вернула бы код успеха.
pub fn validate_transfer(task: &Task) -> Result<(), String> {
    match task {
        Task::Copy {
            sources,
            base,
            renamed,
            ..
        }
        | Task::Move {
            sources,
            base,
            renamed,
            ..
        } => {
            if renamed.is_empty() {
                return Ok(());
            }
            validate_transfer_names(sources, base, renamed)
        }
        _ => Ok(()),
    }
}

/// См. `duplicated_target_names`: пред-проверка вызывается до диалога конфликта,
/// поэтому переименованных имён там ещё нет.
pub fn duplicated_transfer_names(sources: &[String], base: &str) -> Vec<String> {
    duplicated_target_names(sources, base, &[])
}

/// Путь объекта без хоста: `host:/var/log/app.log` → `/var/log/app.log`.
fn endpoint_path(value: &str) -> String {
    match crate::sync::Endpoint::parse(value) {
        crate::sync::Endpoint::Local(path) => path.to_string_lossy().into_owned(),
        crate::sync::Endpoint::Remote { path, .. } => path,
    }
}

/// Сегменты пути: `\` и `/` равноправны, пустые сегменты убираются, корневые
/// отметки (`/`, `C:`, `//server/share`) остаются первими сегментами.
fn path_segments(value: &str) -> Vec<String> {
    value
        .split(['/', '\\'])
        .filter(|segment| !segment.is_empty() && *segment != ".")
        .map(|segment| segment.to_string())
        .collect()
}

/// Ключ сегмента для сравнения: на Windows путь совпадает без учёта регистра,
/// поэтому база и источники из одной панели сшиваются и при `C:` против `c:`.
fn segment_key(segment: &str) -> String {
    if cfg!(windows) {
        segment.to_lowercase()
    } else {
        segment.to_string()
    }
}

/// Компоненты имени приёмника для переноса с сохранением структуры (TC 2.3).
///
/// Внутри базы — путь источника относительно неё; вне базы только имя файла:
/// подстановка всего пути до корня тома превратила бы приёмник в копию дерева
/// источника вплоть до диска, а плоский вариант хотя бы предсказуем.
///
/// Возвращаются компоненты, а не склеенная строка: `join_path` на Windows даёт
/// `\`, а `remote::join_remote` — `/`. Живой прогон `G7` показал, что склейка
/// удалённого пути через `join_path` создаёт `/staging\имя`, которого средства
/// переноса не оставляли, и шаг публикации падает.
pub fn transfer_components(source: &str, base: &str) -> Vec<String> {
    if base.is_empty() {
        return vec![file_name(source)];
    }
    let src = path_segments(&endpoint_path(source));
    let root = path_segments(&endpoint_path(base));
    if src.len() <= root.len() {
        return vec![file_name(source)];
    }
    if !src
        .iter()
        .zip(root.iter())
        .all(|(segment, prefix)| segment_key(segment) == segment_key(prefix))
    {
        return vec![file_name(source)];
    }
    src[root.len()..].to_vec()
}

/// Цель для источника с учётом «Новое имя» из диалога конфликта (TC 2.2):
/// подменяется только последнее имя, подпапки остаются относительным путём
/// источника. Пустой список `renamed` — обычный перенос.
///
/// Стэйджинг намеренно считается по `transfer_components`: средства переноса
/// (`cp`, Robocopy, scp) кладут объект во временный каталог под именем
/// источника, а новое имя применяется шагом публикации.
pub fn target_components(source: &str, base: &str, renamed: &[TransferName]) -> Vec<String> {
    let mut components = transfer_components(source, base);
    // Удалённый источник в плане живёт путём без хоста, а фронтенд присылает
    // полный адрес (`macmini:/tmp/a`), поэтому сравниваются пути, а не строки.
    let key = endpoint_path(source);
    let Some(entry) = renamed
        .iter()
        .find(|entry| endpoint_path(&entry.source) == key)
    else {
        return components;
    };
    if let Some(last) = components.last_mut() {
        *last = entry.name.clone();
    }
    components
}

/// Имя приёмника обязано быть именем объекта: разделитель пути или `..` в
/// «Новом имени» записали бы файл вне приёмника. Повтор имени для двух
/// источников — тоже ошибка: часть набора столкнулась бы в одной цели, и задача
/// завершилась бы успехом поверх потерянных данных. Строка про источник, которого
/// в операции нет, означала бы, что объект пойдёт под своим именем молча.
pub fn validate_transfer_names(
    sources: &[String],
    base: &str,
    renamed: &[TransferName],
) -> Result<(), String> {
    let mut assigned = std::collections::HashSet::new();
    let mut names = std::collections::HashSet::new();
    for entry in renamed {
        let key = endpoint_path(&entry.source);
        if !sources.iter().any(|source| endpoint_path(source) == key) {
            return Err(format!(
                "{}: источник не участвует в операции",
                entry.source
            ));
        }
        if !assigned.insert(key) {
            return Err(format!("{}: имя приёмника назначено дважды", entry.source));
        }
        let name = entry.name.trim();
        if name.is_empty() {
            return Err(format!("{}: пустое имя приёмника", entry.source));
        }
        if name.contains(['/', '\\', '\0']) || name == "." || name == ".." {
            return Err(format!("{}: «{name}» — не имя объекта", entry.source));
        }
        if !names.insert(name) {
            return Err(format!("«{name}»: имя назначено нескольким источникам"));
        }
    }
    let collisions = duplicated_target_names(sources, base, renamed);
    if collisions.is_empty() {
        return Ok(());
    }
    Err(format!(
        "в приёмнике несколько объектов с именем {}",
        collisions.join(", ")
    ))
}

/// Пути цели, которые встречаются в наборе источников чаще одного раза.
///
/// Приёмник получает каждый объект под своим именем (с относительными путями —
/// под своим путём), поэтому два источника с одинаковым именем сталкиваются в
/// одной точке: файл перетирается, а каталог ещё и прячется внутрь уже
/// размещённого. Конфликт виден только по факту — задача возвращает код успеха,
/// часть данных потеряна, поэтому набор с повтором блокируется на пред-проверке.
///
/// `base` пустой — сравниваются имена; с базой — пути относительно неё, потому
/// что `a/x.txt` и `b/x.txt` при сохранении структуры попадают в разные места.
/// `renamed` участвует: «Новое имя» может столкнуть объект с соседом, которого
/// пред-проверка ещё не видела.
pub fn duplicated_target_names(
    sources: &[String],
    base: &str,
    renamed: &[TransferName],
) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut duplicated = Vec::new();
    for source in sources {
        let name = target_components(source, base, renamed).join("/");
        if name.is_empty() {
            continue;
        }
        if !seen.insert(name.clone()) && !duplicated.contains(&name) {
            duplicated.push(name);
        }
    }
    duplicated
}

/// Каталог, в котором безопасно создать staging для объектов приёмника.
///
/// Корневые пути Unix, Windows и UNC не имеют родителя. Если вернуть для них
/// `.`, временный объект окажется в CWD процесса и на другой файловой системе,
/// поэтому остаётся использовать саму цель как контейнер для соседнего пути.
fn staging_parent(destination: &str) -> String {
    if let Some(parent) = Path::new(destination).parent() {
        let candidate = parent.to_string_lossy().into_owned();
        // У UNC-адреса родитель `\\server` существует в дереве, но записи в него
        // нет: граница доступа — это каталог шары. Стэйдж остаётся внутри шары.
        if !candidate.is_empty() && !unc_above_share(destination) {
            return candidate;
        }
    }
    let trimmed = destination.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return "/".to_string();
    }
    // Голый диск `C:` — не корень тома, а «текущий каталог на C:»: без слэша
    // временный объект уехал бы в CWD процесса, то есть на другой том.
    if cfg!(windows) && is_drive_letter(trimmed) {
        return format!("{trimmed}\\");
    }
    trimmed.to_string()
}

/// Корень шары (`\\server\share`) и всё, что выше него: у таких путей нет
/// родителя-контейнера, в который можно писать, — граница доступа и есть шара.
fn unc_above_share(destination: &str) -> bool {
    if !cfg!(windows) || !destination.starts_with("\\\\") {
        return false;
    }
    destination
        .trim_end_matches(['/', '\\'])
        .get(2..)
        .is_some_and(|tail| tail.matches('\\').count() <= 1)
}

fn is_drive_letter(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

pub fn staging_path(destination: &str) -> String {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let parent = staging_parent(destination);
    let separator = if parent.ends_with('/') || parent.ends_with('\\') {
        ""
    } else if parent.contains('\\') {
        "\\"
    } else {
        "/"
    };
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let sequence = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!(
        "{parent}{separator}.filer-stage-{}-{nonce}-{sequence}",
        std::process::id()
    )
}

pub fn internal_publish(from: &str, to: &str, overwrite: bool) -> ExternalCommand {
    let executable = std::env::current_exe().unwrap_or_else(|_| std::path::PathBuf::from("filer"));
    ExternalCommand::new(
        "Атомарно разместить",
        executable.to_string_lossy().as_ref(),
        &[
            crate::publish::PUBLISH_FLAG,
            from,
            to,
            if overwrite { "true" } else { "false" },
        ],
    )
    .writes_receiver()
}

pub fn is_directory(path: &str) -> bool {
    Path::new(path).is_dir()
}

/// Одинарные кавычки PowerShell удваиваются: путь не должен развернуться в код.
pub fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub const TRANSFER_BATCH_SIZE: usize = 64;

/// POSIX-утилиты принимают несколько источников за один запуск. Пакет снижает
/// стоимость старта процессов, а `-n` сохраняет безопасную политику конфликтов.
///
/// С `base` (TC 2.3) пакет раскладывается на объект: каждый источник обязан
/// попасть в свою подпапку стэйджинга, а шаг-отмена и прогресс остаются
/// пофайловыми.
pub fn posix_transfer_commands(
    sources: &[String],
    destination: &str,
    move_files: bool,
    overwrite: bool,
    base: &str,
    renamed: &[TransferName],
) -> Vec<ExternalCommand> {
    if sources.is_empty() {
        return Vec::new();
    }
    let label = if move_files {
        "Переместить"
    } else {
        "Скопировать"
    };
    let staging = staging_path(destination);
    let mut commands = vec![ExternalCommand::new(
        "Подготовить временный каталог",
        "mkdir",
        &["--", &staging],
    )];
    if base.is_empty() {
        for batch in sources.chunks(TRANSFER_BATCH_SIZE) {
            let mut args = vec!["-a", "--"];
            args.extend(batch.iter().map(String::as_str));
            args.push(&staging);
            commands.push(ExternalCommand::new(label, "cp", &args));
        }
    } else {
        for source in sources {
            let staged = join_components(&staging, &transfer_components(source, base));
            let holder = parent(&staged);
            if holder != staging {
                commands.push(ExternalCommand::new(
                    "Создать подпапки временного каталога",
                    "mkdir",
                    &["-p", "--", &holder],
                ));
            }
            commands.push(ExternalCommand::new(
                label,
                "cp",
                &["-a", "--", source, &staged],
            ));
        }
    }
    for source in sources {
        let components = transfer_components(source, base);
        let staged = join_components(&staging, &components);
        let target_components = target_components(source, base, renamed);
        let target = join_components(destination, &target_components);
        if target_components.len() > 1 {
            commands.push(
                ExternalCommand::new(
                    "Создать подпапки приёмника",
                    "mkdir",
                    &["-p", "--", &parent(&target)],
                )
                .after_success(),
            );
        }
        commands.push(internal_publish(&staged, &target, overwrite).after_success());
        if move_files {
            commands.push(
                ExternalCommand::new(
                    "Удалить источник после переноса",
                    "rm",
                    &["-rf", "--", source],
                )
                .after_success()
                .removes_source(),
            );
        }
    }
    commands.push(
        ExternalCommand::new("Очистить временный каталог", "rm", &["-rf", "--", &staging]).always(),
    );
    commands
}

/// Склеивает компоненты относительного пути с базой площадкой-специфичным
/// способом: на Windows получается `\`, в POSIX — `/`.
pub fn join_components(base: &str, components: &[String]) -> String {
    components
        .iter()
        .fold(base.to_string(), |acc, component| join_path(&acc, component))
}

/// Рекурсивное создание каталога средствами площадки. Нужно подпапкам
/// стэйджинга и приёмника в TC 2.3: `Task::Mkdir` остаётся эксклюзивным
/// (`mkdir` без `-p`), потому что осадок прерванной прежней задачи не должен
/// молча принять чужие файлы как часть новой публикации.
pub fn mkdir_parents(label: &str, path: &str) -> ExternalCommand {
    match std::env::consts::OS {
        "windows" => win::powershell(
            label,
            &format!(
                "$ErrorActionPreference = 'Stop'; New-Item -ItemType Directory -Force -Path {} | Out-Null",
                ps_quote(path)
            ),
        ),
        _ => ExternalCommand::new(label, "mkdir", &["-p", "--", path]),
    }
}

/// Без перезаписи публикация выполняет атомарный no-replace через внутренний CLI.
pub fn posix_rename(from: &str, to: &str, overwrite: bool) -> ExternalCommand {
    if overwrite {
        // `mv` между разделами копирует в целевой путь и только потом удаляет
        // источник, поэтому оборванная перезапись оставляет недописанный объект.
        return ExternalCommand::new("Переименовать", "mv", &["-f", "--", from, to]).torn_write();
    }
    internal_publish(from, to, false)
}

/// Шаги группового переименования: `(from, to, overwrite)` на каждую строку плана
/// в присланном порядке. Переименование только по регистру на файловой системе,
/// которая регистр не различает, — это запись поверх себя: no-clobber публикация
/// считает приёмник занятым (он же источник в другом регистре) и падает, поэтому
/// такой шаг разводится через промежуточное имя. Промежуточное имя производно от
/// источника, а источники в каталоге уникальны, поэтому строки не затирают друг
/// друга; файл с готовым именем `Имя.filer-case` встречается редко, и шаг честно
/// упадёт на занятом имени.
pub fn rename_many_steps(pairs: &[RenamePair], case_insensitive: bool) -> Vec<(String, String, bool)> {
    pairs
        .iter()
        .flat_map(|pair| {
            if pair.case_only && case_insensitive {
                let staging = format!("{}.filer-case", pair.from);
                return vec![
                    (pair.from.clone(), staging.clone(), true),
                    (staging, pair.to.clone(), true),
                ];
            }
            vec![(pair.from.clone(), pair.to.clone(), false)]
        })
        .collect()
}

/// Создание файла без подтверждения не должно менять уже существующий файл.
pub fn posix_touch(path: &str, update_existing: bool) -> ExternalCommand {
    if update_existing {
        return ExternalCommand::new("Создать файл", "touch", &["--", path]);
    }
    ExternalCommand::new(
        "Создать файл",
        "sh",
        &[
            "-c",
            r#"if [ -e "$1" ] || [ -L "$1" ]; then echo 'error: target exists' >&2; exit 1; fi; touch -- "$1""#,
            "filer-touch",
            path,
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `CREATE_NO_WINDOW` из WinAPI — `0x0800_0000`. Ошибка в цифре превращает
    /// «тихий» запуск обратно в мелькающее окно (или в `DETACHED_PROCESS` без
    /// труб), и проверка обязана ловить это на любой площадке: сам флаг Windows
    /// ставится под `cfg`, а значение живёт вне его.
    #[test]
    fn create_no_window_matches_the_winapi_value() {
        assert_eq!(CREATE_NO_WINDOW, 0x0800_0000);
    }

    /// Тихий запуск обязан остаться запуском той же программы с теми же
    /// аргументами: оболочка внутрь `quiet_command` не переезжает.
    #[test]
    fn quiet_command_keeps_the_program_and_arguments() {
        let mut builder = quiet_command("Robocopy.exe");
        builder.arg("/?");
        let shown = format!("{builder:?}");
        assert!(shown.contains("Robocopy.exe"), "{shown}");
        assert!(shown.contains("/?"), "{shown}");
    }

    /// Флаг ставится в одной точке, поэтому и проверка одна: рабочий код не
    /// собирает запуск напрямую, иначе `CREATE_NO_WINDOW` теряется с новым
    /// вызовом и окно возвращается (issue #328). Тестовые модули не считаются:
    /// их запуска пользователь не видит.
    #[test]
    fn production_code_launches_only_through_the_helpers() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        collect_rs(&root, &mut files);
        let mut offenders = Vec::new();
        let mut visible_calls = Vec::new();
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            // `trim_end` убирает и `\r`: на Windows-выкатке файлы с CRLF, и
            // сравнение с `"}"` иначе перестало бы видеть границы блоков.
            let lines: Vec<&str> = text.lines().map(|value| value.trim_end()).collect();
            let mut index = 0;
            let mut function = String::new();
            while index < lines.len() {
                let line = lines[index];
                if line == "#[cfg(test)]" {
                    index = skip_test_item(&lines, index + 1);
                    continue;
                }
                if line == "}" {
                    function.clear();
                }
                if let Some(name) = function_name(line) {
                    function = name.to_string();
                }
                if line.contains("visible_command(")
                    && function != "visible_command"
                    && !line.trim_start().starts_with("//")
                {
                    visible_calls.push(function.clone());
                }
                if line.contains("Command::new(")
                    && !line.trim_start().starts_with("//")
                    && !line.contains("ExternalCommand::new(")
                    && !matches!(function.as_str(), "quiet_command" | "visible_command")
                {
                    offenders.push(format!(
                        "{}:{} в fn {function}",
                        file.file_name().unwrap().to_string_lossy(),
                        index + 1
                    ));
                }
                index += 1;
            }
        }
        assert!(
            offenders.is_empty(),
            "запуск вне quiet_command/visible_command даёт окну консоли шанс \
             появиться: {}\n{}",
            offenders.len(),
            offenders.join("\n")
        );
        visible_calls.sort();
        assert_eq!(
            visible_calls,
            vec!["edit_file".to_string(), "open_terminal".to_string()],
            "окно консоли разрешено ровно двум запускам — терминалу и редактору: \
             {visible_calls:?}"
        );
    }

    /// Имя функции, к которой относится строка: префиксы видимости и `async`
    /// отделяются, потому что объявления в коде стоят по-разному.
    fn function_name(line: &str) -> Option<&str> {
        let mut head = line.trim_start();
        for prefix in ["pub(crate) ", "pub(super) ", "pub ", "async "] {
            if let Some(rest) = head.strip_prefix(prefix) {
                head = rest.trim_start();
                break;
            }
        }
        head.strip_prefix("fn ")
            .or_else(|| head.strip_prefix("unsafe fn "))
            .map(|name| name.split('(').next().unwrap_or_default())
    }

    /// Пропускает объявление после `#[cfg(test)]`: строку с `;` (импорт, `mod`)
    /// или блок до `}` в первой колонке — иначе рабочий код между тестовыми
    /// функциями попал бы в «тестовую» область.
    fn skip_test_item(lines: &[&str], mut index: usize) -> usize {
        while index < lines.len() && lines[index].trim().is_empty() {
            index += 1;
        }
        let head = lines.get(index).copied().unwrap_or("");
        if head.ends_with(';') {
            return index + 1;
        }
        while index < lines.len() && lines[index] != "}" {
            index += 1;
        }
        index + 1
    }

    fn collect_rs(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                collect_rs(&path, out);
            } else if path.extension().and_then(|value| value.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }

    #[test]
    fn editor_refuses_remote_and_empty_paths_before_spawning() {
        let remote = edit_file("user@host:/tmp/a.txt", None)
            .expect_err("редактор умеет только локальные файлы");
        assert!(remote.contains("user@host"), "{remote}");

        let empty = edit_file("  ", Some("code")).expect_err("пустое значение — не путь");
        assert!(empty.contains("пуст"), "{empty}");
    }

    /// Поле «своя программа» (TC 3.5, шаг 1) правится человеком: пробелы и пустая
    /// строка означают штатную программу площадки, а не команду из пробела.
    #[test]
    fn editor_program_treats_blank_value_as_default() {
        assert_eq!(editor_program(None), None);
        assert_eq!(editor_program(Some("")), None);
        assert_eq!(editor_program(Some("   ")), None);
        assert_eq!(editor_program(Some(" notepad2.exe ")), Some("notepad2.exe"));
    }

    fn pair(from: &str, to: &str, case_only: bool) -> RenamePair {
        RenamePair {
            from: from.into(),
            to: to.into(),
            case_only,
        }
    }

    /// Фронтенд присылает план как есть, без трансформации ключей, поэтому имена
    /// полей проверяются на настоящем JSON. `#[serde(default)]` превращает
    /// опечатку в `false` молча: регистровая строка исполняется одним шагом и
    /// падает на занятом имени вместо честного отказа.
    #[test]
    fn rename_many_json_matches_frontend_payload() {
        let task: Task = serde_json::from_value(serde_json::json!({
            "kind": "rename_many",
            "pairs": [
                { "from": "/tmp/1.txt", "to": "/tmp/2.txt" },
                { "from": "/tmp/README.txt", "to": "/tmp/readme.txt", "caseOnly": true },
            ],
        }))
        .expect("план фронтенда должен разбираться");
        let Task::RenameMany { pairs } = task else {
            panic!("разобралась другая задача: {task:?}");
        };
        assert_eq!(pairs[1].case_only, true);
        assert_eq!(pairs[0].case_only, false);
    }

    /// Формы обеих площадок проверяются всегда: тесты считаются на macOS, а
    /// план Windows должен оставаться тем же вызовом утилиты.
    #[test]
    fn compare_commands_call_the_os_utility_without_shell() {
        let posix = posix_compare_command("/tmp/a", "-n");
        assert_eq!(posix.program, "cmp");
        assert_eq!(posix.args, ["-s", "--", "/tmp/a", "-n"]);

        let windows = win::compare_command("C:\\a.txt", "C:\\b.txt");
        assert_eq!(windows.program, "fc.exe");
        assert_eq!(windows.args, ["/b", "C:\\a.txt", "C:\\b.txt"]);
    }

    /// Регистровая строка на случай-нечувствительной ФС идёт через промежуточное
    /// имя: прямой no-replace шаг считает приёмник занятым самим источником.
    #[test]
    fn case_only_rename_expands_through_staging_name() {
        let steps = rename_many_steps(&[pair("/tmp/README.txt", "/tmp/readme.txt", true)], true);
        assert_eq!(
            steps,
            vec![
                ("/tmp/README.txt".into(), "/tmp/README.txt.filer-case".into(), true),
                ("/tmp/README.txt.filer-case".into(), "/tmp/readme.txt".into(), true),
            ]
        );
        // На различающей регистр ФС тот же шаг — одна обычная переименовка.
        assert_eq!(
            rename_many_steps(&[pair("/tmp/README.txt", "/tmp/readme.txt", true)], false),
            vec![("/tmp/README.txt".into(), "/tmp/readme.txt".into(), false)]
        );
    }

    /// Порядок строк плана — порядок исполнения: план зависимостей строит
    /// фронтенд, планировщик права переставлять шаги не имеет.
    #[test]
    fn rename_many_keeps_row_order_and_one_step_per_row() {
        let steps = rename_many_steps(
            &[
                pair("/tmp/3.txt", "/tmp/4.txt", false),
                pair("/tmp/2.txt", "/tmp/3.txt", false),
                pair("/tmp/1.txt", "/tmp/2.txt", false),
            ],
            true,
        );
        let froms: Vec<&str> = steps.iter().map(|(from, _, _)| from.as_str()).collect();
        assert_eq!(froms, vec!["/tmp/3.txt", "/tmp/2.txt", "/tmp/1.txt"]);
        assert!(steps.iter().all(|(_, _, overwrite)| !*overwrite));
    }

    #[test]
    fn local_rename_reaches_the_platform_planner() {
        // Регресс из живого прогона на Windows (04.12.2026): удалённый
        // планировщик возвращал пустой план для локальной пары, и переименование
        // до платформы не доходило — задача падала с «ни одной команды».
        let commands = plan(&Task::Rename {
            from: "/tmp/источник.txt".into(),
            to: "/tmp/новое-имя.txt".into(),
            overwrite: false,
        });
        assert!(!commands.is_empty(), "локальное переименование без команд");
    }

    /// Тот же класс ошибок, что выше, но для всех веток `remote::plan_task`:
    /// любая локальная задача обязана доходить до планировщика платформы. Тест
    /// идёт через `plan`, а не через `win::plan`/`mac::plan` — иначе короткое
    /// замыкание в диспетчере остаётся невидимым, как это случилось с F2.
    #[test]
    fn local_tasks_always_reach_a_platform_plan() {
        let cases: Vec<(&str, Task)> = vec![
            (
                "Переименование",
                Task::Rename {
                    from: "/tmp/источник.txt".into(),
                    to: "/tmp/новое-имя.txt".into(),
                    overwrite: true,
                },
            ),
            ("Каталог", Task::Mkdir {
                path: "/tmp/новый-каталог".into(),
            }),
            (
                "Групповое переименование",
                Task::RenameMany {
                    pairs: vec![pair("/tmp/1.txt", "/tmp/2.txt", false)],
                },
            ),
            ("Файл", Task::Touch {
                path: "/tmp/новый-файл.txt".into(),
                update_existing: false,
            }),
            ("Удаление в корзину", Task::Delete {
                paths: vec!["/tmp/новый-файл.txt".into()],
                permanent: false,
            }),
            ("Перенос в корзину", Task::Delete {
                paths: vec!["/tmp/новый-файл.txt".into()],
                permanent: true,
            }),
        ];
        for (name, task) in cases {
            let commands = plan(&task);
            assert!(!commands.is_empty(), "{name}: локальная задача без команд");
            assert!(
                commands.iter().all(|command| command.program != "ssh"),
                "{name}: локальная задача ушла в ssh"
            );
        }
    }

    #[test]
    fn robocopy_codes_explain_but_other_programs_stay_silent() {
        let hint = explain_exit_code("Robocopy.exe", Some(8)).unwrap_or_default();
        assert!(hint.contains("часть файлов не скопирована"), "{hint}");
        assert!(explain_exit_code("Robocopy.exe", Some(1)).is_none());
        assert!(explain_exit_code("powershell.exe", Some(8)).is_none());
        assert!(explain_exit_code("Robocopy.exe", None).is_none());
    }

    /// Обрыв SSH — самый частый сетевой сбой, и «код возврата 255» без объяснения
    /// читается как потеря данных. Программа могла быть указана полным путём.
    #[test]
    fn ssh_family_codes_explain_a_dropped_session() {
        for program in [
            "ssh",
            "/usr/bin/ssh",
            "scp",
            "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
        ] {
            let hint = explain_exit_code(program, Some(255)).unwrap_or_default();
            assert!(hint.contains("сессия SSH"), "{program}: {hint}");
            assert!(hint.contains("не опубликован"), "{program}: {hint}");
        }
        let scp = explain_exit_code("scp", Some(1)).unwrap_or_default();
        assert!(scp.contains("не дописан"), "{scp}");
        assert!(explain_exit_code("ssh", Some(1)).is_none());
        assert!(explain_exit_code("sftp", Some(2)).is_none());
    }

    /// Частичная передача и усечённый поток должны называться своими словами:
    /// от них зависит, считается ли приёмник изменённым.
    #[test]
    fn rsync_and_tar_codes_name_partial_transfers() {
        assert!(explain_exit_code("rsync", Some(23))
            .unwrap_or_default()
            .contains("передача частичная"));
        assert!(explain_exit_code("rsync", Some(12))
            .unwrap_or_default()
            .contains("усечён"));
        assert!(explain_exit_code("rsync", Some(10))
            .unwrap_or_default()
            .contains("сеть оборвалась"));
        assert!(explain_exit_code("rsync", Some(24))
            .unwrap_or_default()
            .contains("обновлён не по всем"));
        // 1 и 2 расходятся между openrsync и GNU rsync, поэтому формулировка
        // перечисляет оба смысла, а не выбирает один.
        assert!(explain_exit_code("rsync", Some(1))
            .unwrap_or_default()
            .contains("openrsync"));
        assert!(explain_exit_code("rsync", Some(2))
            .unwrap_or_default()
            .contains("старше локальной"));
        // Отмена по сигналу отличается от сетевого сбоя: приёмник целенаправленно
        // не дописан, и журнал не должен намекать на потерю данных сервером.
        assert!(explain_exit_code("rsync", Some(20))
            .unwrap_or_default()
            .contains("отмена"));
        assert!(explain_exit_code("rsync", Some(0)).is_none());
        assert!(explain_exit_code("rsync", Some(7)).is_none());
        assert!(explain_exit_code("rsync", Some(99)).is_none());
        assert!(explain_exit_code("/usr/bin/tar", Some(2))
            .unwrap_or_default()
            .contains("усечён"));
        assert!(explain_exit_code("bsdtar", Some(1))
            .unwrap_or_default()
            .contains("не целиком"));
    }

    /// Обрыв трубы приходит не только кодом: `client_loop: send disconnect:
    /// Broken pipe` и `unexpected end of file` печатаются в stderr как обычный
    /// текст и обязаны попадать в журнал как ошибка.
    #[test]
    fn broken_pipes_and_truncated_streams_are_error_lines() {
        let tools = ["ssh", "rsync", "tar", "scp"];
        assert!(unix_error_line(
            &tools,
            "client_loop: send disconnect: Broken pipe"
        ));
        assert!(unix_error_line(
            &tools,
            "rsync: connection unexpectedly closed (0 bytes received so far) [sender]"
        ));
        assert!(unix_error_line(
            &tools,
            "rsync error: error in rsync protocol data stream (code 12) at io.c(232)"
        ));
        assert!(unix_error_line(&tools, "tar: Unexpected EOF in archive"));
        // Без префикса утилиты это спасает только маркер: так пишет gzip в середине
        // конвейера, когда приёмник оборвался на усечённом архиве.
        assert!(unix_error_line(
            &tools,
            "gzip: stdin: unexpected end of file"
        ));
        assert!(unix_error_line(
            &tools,
            "Read from remote host 10.0.0.5: Operation timed out"
        ));
        assert!(!unix_error_line(&tools, "sending incremental file list"));
    }

    #[test]
    fn hash_ignores_surrounding_text() {
        let certutil = "Certutil Error: SHA256\r\n7b 22 a9 c1\r\ndone";
        assert_eq!(
            parse_hash("SHA256 (file)\n  0123456789abcdef0123456789abcdef\n"),
            Some("0123456789abcdef0123456789abcdef".into())
        );
        assert_eq!(parse_hash(certutil), None);
        // shasum/md5sum печатают отпечаток и путь через два пробела.
        assert_eq!(
            parse_hash("e3b0c44298fc1c149afbf4c8996fb924  /tmp/a\n"),
            Some("e3b0c44298fc1c149afbf4c8996fb924".into())
        );
    }

    #[test]
    fn powershell_quotes_embedded_apostrophes() {
        assert_eq!(ps_quote(r"C:\it's a file.txt"), r"'C:\it''s a file.txt'");
    }

    #[test]
    fn repeated_source_names_are_reported_once() {
        let sources = [
            "/tmp/a/notes.txt".to_string(),
            "/tmp/b/archive.zip".to_string(),
            "/tmp/c/notes.txt".to_string(),
            "/tmp/d/other.log".to_string(),
            "/tmp/e/notes.txt".to_string(),
        ];
        assert_eq!(
            duplicated_transfer_names(&sources, ""),
            vec!["notes.txt".to_string()]
        );
        assert!(duplicated_transfer_names(&sources[..2], "").is_empty());
        // Корень и путь без имени не должны рождать пустое «повторяющееся имя».
        assert!(duplicated_transfer_names(&["/".to_string(), "/".to_string()], "").is_empty());
    }

    /// TC 2.3: с базой сталкиваются только совпадающие относительные пути, а
    /// одинаковые имена из разных подпапок остаются законными соседями.
    #[test]
    fn relative_paths_move_duplicates_to_full_subpaths() {
        let sources = [
            "/tmp/a/notes.txt".to_string(),
            "/tmp/b/notes.txt".to_string(),
            "/tmp/a/deep/notes.txt".to_string(),
        ];
        assert!(duplicated_transfer_names(&sources, "/tmp").is_empty());
        let repeated = [
            "/tmp/a/notes.txt".to_string(),
            "/tmp/b/notes.txt".to_string(),
            "/tmp/a/notes.txt".to_string(),
        ];
        assert_eq!(
            duplicated_transfer_names(&repeated, "/tmp"),
            vec!["a/notes.txt".to_string()]
        );
        // Без базы те же источники дают обычный конфликт имён.
        assert_eq!(
            duplicated_transfer_names(&repeated, ""),
            vec!["notes.txt".to_string()]
        );
    }

    #[test]
    fn relative_components_follow_the_source_tree() {
        let rel = |source: &str, base: &str| transfer_components(source, base);
        assert_eq!(rel("/tmp/a/deep/x.txt", "/tmp"), ["a", "deep", "x.txt"]);
        assert_eq!(rel(r"C:\tmp\a\x.txt", r"C:\tmp"), ["a", "x.txt"]);
        // Вне базы остаётся имя: приёмник не должен превращаться в копию дерева
        // источника вплоть до корня тома.
        assert_eq!(rel("/var/log/app.log", "/tmp"), ["app.log"]);
        assert_eq!(rel("/tmp/a/x.txt", "/tmp/a/x.txt"), ["x.txt"]);
        assert_eq!(rel("/tmp/a/x.txt", ""), ["x.txt"]);
        // SSH-адрес панели: хост обязан отделиться до разбора, иначе он уехал бы
        // в компоненты как первый сегмент.
        assert_eq!(
            rel("macmini:/srv/Отпуск/2024/IMG.jpg", "macmini:/srv/Отпуск"),
            ["2024", "IMG.jpg"]
        );
        assert_eq!(rel("macmini:/srv/Отпуск/2024/IMG.jpg", ""), ["IMG.jpg"]);
        assert_eq!(rel(r"\\server\share\a\x.txt", r"\\server\share"), ["a", "x.txt"]);
    }

    /// Ошибка POSIX не обязана начинаться с имени утилиты: rsync и сетевой стек
    /// пишут строки без префикса, и они обязаны доживать до журнала при обрезке.
    #[test]
    fn unix_errors_without_a_program_prefix_are_detected() {
        let tools = ["cp", "mv", "rsync", "tar"];
        assert!(unix_error_line(&tools, "cp: no such file or directory"));
        assert!(unix_error_line(
            &tools,
            "rsync error: some files/attrs were not transferred"
        ));
        assert!(unix_error_line(&tools, "Permission denied (publickey)."));
        assert!(unix_error_line(
            &tools,
            "bash: line 1: rsync: command not found"
        ));
        assert!(!unix_error_line(&tools, "<f+++++++++ notes.txt"));
    }

    #[test]
    fn relative_path_without_directory_has_current_as_parent() {
        assert_eq!(parent("notes.txt"), ".");
        assert_eq!(file_name("notes.txt"), "notes.txt");
    }

    #[test]
    #[cfg(unix)]
    fn unix_root_keeps_staging_on_the_target_filesystem() {
        assert!(staging_path("/").starts_with("/.filer-stage-"));
        assert!(staging_path("/var/tmp/").starts_with("/var/.filer-stage-"));
    }

    #[test]
    #[cfg(windows)]
    fn windows_roots_keep_staging_on_the_target_volume() {
        assert!(staging_path(r"C:\").starts_with(r"C:\.filer-stage-"));
        assert!(staging_path(r"\\server\share").starts_with(r"\\server\share\.filer-stage-"));
        // Обычный вложенный путь стейджится рядом с целью, а не в корне тома.
        assert!(staging_path(r"C:\Users\a\notes.txt").starts_with(r"C:\Users\a\.filer-stage-"));
        assert!(staging_path(r"\\server\share\dir\x.txt")
            .starts_with(r"\\server\share\dir\.filer-stage-"));
    }

    #[test]
    fn relative_destination_keeps_staging_beside_its_target() {
        assert!(staging_path("dst").starts_with("dst"));
    }

    /// Обратная косая черта разделитель только в Windows: в POSIX это легальный
    /// символ имени файла, поэтому разбор путей проверяется на своей площадке.
    #[cfg(windows)]
    #[test]
    fn splits_paths_for_robocopy_style_calls() {
        assert_eq!(parent(r"C:\Users\a\notes.txt"), r"C:\Users\a");
        assert_eq!(file_name(r"C:\Users\a\notes.txt"), "notes.txt");
    }

    /// «Новое имя» (TC 2.2) меняет только цель публикации: во временный каталог
    /// объект попадает под именем источника, потому что так его кладёт средство
    /// переноса, и шаг публикации обязан искать его именно там.
    #[test]
    fn renamed_target_changes_only_the_published_name() {
        let sources = vec!["/base/a/x.txt".to_string(), "/base/b/z.txt".to_string()];
        let renamed = vec![TransferName {
            source: "/base/a/x.txt".into(),
            name: "new.txt".into(),
        }];
        let with_base = posix_transfer_commands(&sources, "/dst", false, true, "/base", &renamed);
        let published: Vec<&ExternalCommand> = with_base
            .iter()
            .filter(|command| {
                command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG)
            })
            .collect();
        assert_eq!(published.len(), 2, "по одной публикации на источник");
        assert!(
            published[0].args[1].ends_with("/a/x.txt"),
            "временный каталог получил новое имя источника: {:?}",
            published[0].args
        );
        assert!(
            published[0].args[2].ends_with("/a/new.txt"),
            "цель публикации не переименована: {:?}",
            published[0].args
        );
        assert!(
            published[1].args[2].ends_with("/b/z.txt"),
            "переименование задело соседний объект: {:?}",
            published[1].args
        );

        // Плоский перенос: подпапок нет, меняется только последнее имя цели.
        let without_base =
            posix_transfer_commands(&["/base/a/x.txt".to_string()], "/dst", false, true, "", &renamed);
        let flat: Vec<&ExternalCommand> = without_base
            .iter()
            .filter(|command| {
                command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG)
            })
            .collect();
        assert!(
            flat[0].args[2].ends_with("/dst/new.txt"),
            "плоская цель не переименована: {:?}",
            flat[0].args
        );
    }

    /// Граница IPC: «Новое имя» обязано быть именем объекта. Разделитель или `..`
    /// записали бы файл вне приёмника, а источник не из набора означал бы, что
    /// объект ушёл под своим именем молча.
    #[test]
    fn transfer_names_are_validated_before_planning() {
        let sources = vec!["/base/a.txt".to_string(), "/base/b.txt".to_string()];
        let good = vec![TransferName {
            source: "/base/a.txt".into(),
            name: "c.txt".into(),
        }];
        assert_eq!(validate_transfer_names(&sources, "", &good), Ok(()));

        for name in [
            "../escape.txt",
            "sub/c.txt",
            "sub\\c.txt",
            ".",
            "..",
            "",
            "   ",
        ] {
            let bad = vec![TransferName {
                source: "/base/a.txt".into(),
                name: name.into(),
            }];
            assert!(
                validate_transfer_names(&sources, "", &bad).is_err(),
                "имя «{name}» прошло проверку"
            );
        }

        let unknown = vec![TransferName {
            source: "/elsewhere/a.txt".into(),
            name: "c.txt".into(),
        }];
        assert!(
            validate_transfer_names(&sources, "", &unknown).is_err(),
            "источник вне операции принят"
        );

        let twice = vec![
            TransferName {
                source: "/base/a.txt".into(),
                name: "c.txt".into(),
            },
            TransferName {
                source: "/base/b.txt".into(),
                name: "c.txt".into(),
            },
        ];
        assert!(
            validate_transfer_names(&sources, "", &twice).is_err(),
            "два источника назначены на одно имя"
        );

        // Удалённый источник приходит полным адресом, а цель строится путём без
        // хоста — сравнение обязано учитывать обе формы.
        let remote_sources = vec!["macmini:/base/a.txt".to_string()];
        let remote_named = vec![TransferName {
            source: "/base/a.txt".into(),
            name: "c.txt".into(),
        }];
        assert_eq!(
            validate_transfer_names(&remote_sources, "", &remote_named),
            Ok(())
        );

        let task = Task::Copy {
            sources: vec!["/base/a.txt".to_string()],
            destination: "/dst".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![TransferName {
                source: "/base/a.txt".into(),
                name: "../out.txt".into(),
            }],
        };
        assert!(
            validate_transfer(&task).is_err(),
            "задача с побегом из приёмника прошла"
        );
        let plain = Task::Copy {
            sources,
            destination: "/dst".into(),
            overwrite: false,
            base: String::new(),
            renamed: vec![],
        };
        assert_eq!(validate_transfer(&plain), Ok(()), "обычный набор отклонён");
    }

    #[test]
    fn posix_transfer_batches_sources_and_publishes_atomically() {
        let sources = (0..70)
            .map(|index| format!("/tmp/f{index}.txt"))
            .collect::<Vec<_>>();
        let commands = posix_transfer_commands(&sources, "/tmp/out", false, false, "", &[]);
        assert_eq!(commands.len(), 1 + 2 + sources.len() + 1);
        assert_eq!(commands[0].program, "mkdir");
        assert_eq!(commands[1].program, "cp");
        assert_eq!(commands[1].args[0], "-a");
        assert_eq!(commands[1].args[1], "--");
        assert_eq!(commands[3].args[0], crate::publish::PUBLISH_FLAG);
        assert!(commands[3].requires_success);
        assert!(commands.last().unwrap().run_on_failure);

        let overwrite = posix_transfer_commands(&sources[..1], "/tmp/out", true, true, "", &[]);
        assert_eq!(overwrite[2].args[0], crate::publish::PUBLISH_FLAG);
        assert_eq!(overwrite[2].args.last().map(String::as_str), Some("true"));
        let safe_move = posix_transfer_commands(&sources[..1], "/tmp/out", true, false, "", &[]);
        assert_eq!(safe_move[2].args.last().map(String::as_str), Some("false"));
        assert!(safe_move[3].requires_success);
    }

    #[test]
    fn task_json_matches_frontend_shape() {
        let task: Task =
            serde_json::from_str(r#"{"kind":"copy","sources":["a"],"destination":"b"}"#).unwrap();
        assert_eq!(
            task,
            Task::Copy {
                sources: vec!["a".into()],
                destination: "b".into(),
                overwrite: false,
                base: String::new(),
                renamed: vec![],
            }
        );

        let overwrite: Task = serde_json::from_str(
            r#"{"kind":"copy","sources":["a"],"destination":"b","overwrite":true}"#,
        )
        .unwrap();
        assert_eq!(
            overwrite,
            Task::Copy {
                sources: vec!["a".into()],
                destination: "b".into(),
                overwrite: true,
                base: String::new(),
                renamed: vec![],
            }
        );

        let base: Task =
            serde_json::from_str(r#"{"kind":"move","sources":["a"],"destination":"b","base":"c"}"#)
                .unwrap();
        assert_eq!(
            base,
            Task::Move {
                sources: vec!["a".into()],
                destination: "b".into(),
                overwrite: false,
                base: "c".into(),
                renamed: vec![],
            },
            "`base` должна читаться из плоского snake_case, как и остальные поля Task"
        );

        let rename: Task =
            serde_json::from_str(r#"{"kind":"rename","from":"a","to":"b"}"#).unwrap();
        assert_eq!(
            rename,
            Task::Rename {
                from: "a".into(),
                to: "b".into(),
                overwrite: false,
            }
        );

        let touch: Task = serde_json::from_str(r#"{"kind":"touch","path":"a"}"#).unwrap();
        assert_eq!(
            touch,
            Task::Touch {
                path: "a".into(),
                update_existing: false
            }
        );

        let open: Task = serde_json::from_str(r#"{"kind":"open","path":"a"}"#).unwrap();
        assert_eq!(open, Task::Open { path: "a".into() });

        let sync: Task = serde_json::from_str(
            r#"{"kind":"sync","source":"a","destination":"b","delete":true,"engine":"rsync"}"#,
        )
        .unwrap();
        let commands = plan(&sync);
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0].program, "rsync");
        assert!(commands[0].args.contains(&"--delete".to_string()));
        assert!(!commands[0].args.contains(&"-c".to_string()));

        let checksum: Task = serde_json::from_str(
            r#"{"kind":"sync","source":"a","destination":"b","delete":false,"engine":"rsync","checksum":true}"#,
        )
        .unwrap();
        let commands = plan(&checksum);
        assert!(commands[0].args.contains(&"-c".to_string()));
    }

    /// #219: подтверждение «Обновить время» уходит как `updateExisting`. До
    /// `rename_all_fields` serde ждал `update_existing`, молча брал `#[serde(default)]`
    /// и задача превращалась в no-clobber-касание: POSIX — `error: target exists`,
    /// Windows — `throw 'target exists'`. Проверка держит обе стороны контракта:
    /// верблюжье имя читается, змеиное — больше нет, иначе два соглашения жили бы
    /// в коде одновременно и тест не ловил бы дрейф.
    #[test]
    fn task_touch_reads_camel_case_update_existing() {
        let allowed: Task =
            serde_json::from_str(r#"{"kind":"touch","path":"/tmp/a","updateExisting":true}"#)
                .unwrap();
        assert_eq!(
            allowed,
            Task::Touch {
                path: "/tmp/a".into(),
                update_existing: true,
            }
        );
        let commands = plan(&allowed);
        let joined = commands
            .iter()
            .flat_map(|command| command.args.iter().map(String::as_str))
            .collect::<Vec<_>>()
            .join(" ");
        assert!(
            !joined.contains("target exists"),
            "разрешённое касание ушло в отказ перезаписи: {joined}"
        );

        let denied: Task =
            serde_json::from_str(r#"{"kind":"touch","path":"/tmp/a","update_existing":true}"#)
                .unwrap();
        assert_eq!(
            denied,
            Task::Touch {
                path: "/tmp/a".into(),
                update_existing: false,
            }
        );
        let joined = plan(&denied)
            .iter()
            .flat_map(|command| command.args.iter().map(String::as_str))
            .collect::<Vec<_>>()
            .join(" ");
        assert!(
            joined.contains("target exists"),
            "запрещённое касание обязано отказывать на существующем файле: {joined}"
        );
    }
}
