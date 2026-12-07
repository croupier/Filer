//! Этап 151 (TC 3.7, шаг 1): запуск команды из строки внизу панели.
//!
//! Донор: «If Total Commander is active, nearly all keyboard input is directed to
//! the command line… ENTER The command line is executed, if it contains at least
//! one character… If the command is `cd`, `md` or `rd`, it is executed internally»
//! (`.sandbox/tc-help/cmdline.htm`). Здесь сделаны два первых донорских факта:
//! команда выполняется в каталоге панели и её вывод возвращается целиком, а `cd`
//! разбирается внутри — без дочернего процесса.
//!
//! Почему через оболочку, а не прямым запуском программы: донор различает `ENTER`
//! (прямой запуск) и `SHIFT+ENTER` (через оболочку Windows), но прямой запуск не
//! даёт нам ни вывода, ни внутренних команд — GUI-программа вернула бы управление
//! сразу, а `dir` и `copy` вообще не существуют как исполняемые файлы. Оболочка
//! соответствует донорскому `SHIFT+ENTER`, и это отличие названо в `docs/PARITY.md`.
//!
//! Молчаливые поведения, закрытые этим слоем:
//! - `cd` в дочерней оболочке сменил бы каталог в её процессе и умер бы, оставив
//!   панель на месте; поэтому `cd` выполняется внутри и возвращает каталог, а не
//!   вывод (`directory`), и панель уходит туда же, куда уходит донорская;
//! - stdin закрыт (`Stdio::null()`): иначе `more`, `pause` или программа с вопросом
//!   ждали бы ввода, которого из GUI нет никогда, и команда висела бы до стены;
//! - вывод читается во время работы процесса: труба держит ~64 КиБ, и команда с
//!   большим выводом заблокировалась бы на записи, а мы — на ожидании её конца;
//! - после потолка байты продолжают вычитываться и выбрасываться, иначе «обрезанный»
//!   процесс так и остался бы висеть на полной трубе;
//! - стена по времени гасит процессную группу (Windows — всё дерево через
//!   `taskkill /T`), иначе `cmd` унёс бы за собой `ping` и оставил живого ребёнка,
//!   пишущего в журнал уже после «завершения»;
//! - команду можно снять досрочно: строка панели имеет кнопку остановки, а ответ
//!   отличает снятие по запросу от потолка отдельным флагом (`cancelled`) — иначе
//!   «остановил я» и «не уложилась» были бы для журнала одним и тем же;
//! - пустая строка не запускает оболочку: `cmd /C ""` — это приглашение без команды,
//!   а не ошибка, и панель получила бы пустой успех вместо отказа;
//! - несуществующий каталог панели называется путём: команда «не найдена» и «нет
//!   каталога» — разные отказы, и второй пользователь читает как опечатку в команде.

use crate::platform::quiet_command;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use serde::Serialize;
use tauri::async_runtime::spawn_blocking;

/// Сколько байт каждой текстовой панели возвращается. Считан по цене журнала:
/// запись — одна строка, и 64 КиБ — это тысячи строк, которые никто не прочтёт.
/// Полный вывод длинной команды — задача оболочки, а не окна (`.sandbox/status-151.md`).
pub const MAX_COMMAND_OUTPUT_BYTES: usize = 64 * 1024;

/// Потолок ожидания. Донор waits сколько угодно, но у него есть окно консоли и
/// Ctrl+C; у запуска из GUI нет ни того, ни другого, поэтому висящая команда
/// гасится стеной, а не остаётся навечно «выполняется».
pub const COMMAND_CEILING_MS: u64 = 60_000;

/// Процесс мёртв, а трубы держат живые наследники: сколько ждать их закрытия,
/// прежде чем признать вывод недоступным. Без этого шага `join` мог бы висеть
/// дольше самой стены — процесс уже убит, а поток не закрыт.
const STREAM_DRAIN_GRACE_MS: u64 = 5_000;

/// Живые запуски строки панели: id запроса → флаг отмены.
fn runs() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn runs_lock() -> MutexGuard<'static, HashMap<String, Arc<AtomicBool>>> {
    // Паника потока команды не должна запирать реестр: после этого кнопка снятия
    // перестала бы работать до перезапуска.
    runs()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Запись реестра на время одного запуска; снимается сама при выходе потока.
///
/// Pid здесь не хранится: процесс обязан дождаться тот же поток, который его
/// запустил. Убивать pid из чужого потока — значит рисковать попасть в процесс,
/// который успел получить этот номер заново, а цикл ожидания опрашивает флаг
/// каждые 20 мс, и задержка снятия меньше одного тика.
struct RunGuard {
    key: String,
    cancelled: Arc<AtomicBool>,
}

impl RunGuard {
    fn start(key: &str) -> Self {
        let cancelled = Arc::new(AtomicBool::new(false));
        // Повторный id перезаписывает запись: панель одновременно держит один
        // запуск, а коллизия оставила бы прежний поток без снятия. Прежний
        // поток при этом не выписывает чужую запись — см. `Drop`.
        runs_lock().insert(key.to_string(), Arc::clone(&cancelled));
        Self {
            key: key.to_string(),
            cancelled,
        }
    }
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        let mut registry = runs_lock();
        if registry
            .get(&self.key)
            .is_some_and(|entry| Arc::ptr_eq(entry, &self.cancelled))
        {
            registry.remove(&self.key);
        }
    }
}

/// Отмена запуска по id запроса. `true` — запуск найден и флаг поднят; мёртв ли
/// уже процесс, отвечает тело команды, а не этот возврат.
fn cancel_run(key: &str) -> bool {
    let Some(flag) = runs_lock().get(key).cloned() else {
        return false;
    };
    flag.store(true, Ordering::SeqCst);
    true
}

/// Ответ строки панели: что напечатано, с каким кодом завершилось и куда уйти.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandOutcome {
    /// `None` — код не получен: стену выполнил наш сигнал, либо команда отработала
    /// внутри (для `cd` кода возврата у донора нет).
    pub exit: Option<i32>,
    pub output: String,
    /// Вывод хотя бы одной из панелей упёрся в потолок байт.
    pub truncated: bool,
    /// Команда не уложилась в стену и была снята.
    pub timed_out: bool,
    /// Команда снята по запросу пользователя раньше стены: процесса, его кода и,
    /// возможно, части вывода больше нет.
    pub cancelled: bool,
    /// Часть байт не читается как текст: они заменены на `` — вывод деградировал.
    pub lossy: bool,
    pub duration_ms: u64,
    /// Каталог для панели после внутреннего `cd`; для запущенной команды — `None`.
    pub directory: Option<String>,
}

/// Запуск команды из строки панели. Выполняется вне потока интерфейса: вывод может
/// занимать секунды, а отрисовка панели — продолжаться.
///
/// `request_id` — ключ снятия: панель регистрирует запуск до ухода в фоновый
/// поток, поэтому запрос, пришедший в окно между вызовом команды и стартом
/// потока, тоже находится. Пустой id означает запуск без канала отмены — таким
/// остаётся вызов из теста или из другой части программы.
#[tauri::command]
pub async fn run_command_line(
    dir: String,
    line: String,
    request_id: String,
) -> Result<CommandOutcome, String> {
    let guard = (!request_id.trim().is_empty()).then(|| RunGuard::start(&request_id));
    let cancel = guard.as_ref().map(|guard| Arc::clone(&guard.cancelled));
    spawn_blocking(move || {
        run_command_with(
            &dir,
            &line,
            COMMAND_CEILING_MS,
            MAX_COMMAND_OUTPUT_BYTES,
            guard,
            cancel,
        )
    })
    .await
    .map_err(|error| format!("Команда прервана: {error}"))?
}

/// Досрочное снятие команды строки панели (TC 3.7, #255 (в)). `true` — живой
/// запуск с таким id найден; сам процесс останавливает ожидающий его поток.
#[tauri::command]
pub async fn cancel_command_line(request_id: String) -> Result<bool, String> {
    spawn_blocking(move || cancel_run(&request_id))
        .await
        .map_err(|error| format!("отмена команды прервана: {error}"))
}

/// (программа, аргументы) оболочки для текущей ОС. Строка команды — последний
/// аргумент целиком: разбирать её на слова здесь не нужно, и нечем — кавычки,
/// перенаправления и маски принадлежат оболочке.
pub(crate) fn shell_command(line: &str) -> (String, Vec<String>) {
    if cfg!(windows) {
        // `/D` — без AutoRun из реестра: чужой скрипт не подмешался бы в вывод и не
        // поменял бы каталог до нас. `/U` — внутренние команды и ошибки `cmd`
        // пишутся в UTF-16LE, иначе кириллица приходит в OEM-странице.
        (
            "cmd.exe".to_string(),
            vec!["/D".to_string(), "/U".to_string(), "/C".to_string(), line.to_string()],
        )
    } else if cfg!(target_os = "macos") {
        // `/bin/zsh` — оболочка macOS по умолчанию (`/bin/bash` там застрял на 3.2).
        ("/bin/zsh".to_string(), vec!["-c".to_string(), line.to_string()])
    } else {
        ("/bin/sh".to_string(), vec!["-c".to_string(), line.to_string()])
    }
}

/// Тело команды с потолками. Стена и потолок байт принимаются параметрами, а не
/// читаются из констант: иначе каждая проверка усечения требовала бы вывода на
/// десятки килобайт и минуты реального ожидания.
pub(crate) fn run_command(dir: &str, line: &str) -> Result<CommandOutcome, String> {
    run_command_with(dir, line, COMMAND_CEILING_MS, MAX_COMMAND_OUTPUT_BYTES, None, None)
}

/// `cancel` поднимает флаг отмены и держит регистрацию живой, пока поток не
/// вышел (`guard` снимает её в `Drop`); `None` — канал отмены не запрошен.
#[allow(clippy::too_many_arguments)]
pub(crate) fn run_command_with(
    dir: &str,
    line: &str,
    ceiling_ms: u64,
    cap: usize,
    guard: Option<RunGuard>,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<CommandOutcome, String> {
    let _guard = guard;
    let started = Instant::now();
    let command = line.trim();
    if command.is_empty() {
        return Err("команда пуста — в строке должен быть хотя бы один символ".to_string());
    }
    let base = Path::new(dir);
    let meta = fs_error(dir, || std::fs::metadata(base))?;
    if !meta.is_dir() {
        return Err(format!("{dir} — не каталог: команда запускается из каталога панели"));
    }

    // Внутренний `cd`: у донора он не запускает ничего, и мы тоже.
    if let Some(target) = parse_cd(command) {
        let resolved = resolve_cd(base, &target)?;
        let shown = resolved.to_string_lossy().into_owned();
        return Ok(CommandOutcome {
            exit: None,
            // Донор при `cd` печатает каталог, куда перешёл, — строка состояния и у
            // нас показывает тот же путь, а не пустой ответ.
            output: shown.clone(),
            truncated: false,
            timed_out: false,
            cancelled: false,
            lossy: false,
            duration_ms: elapsed_ms(started),
            directory: Some(shown),
        });
    }

    let (program, args) = shell_command(command);
    let mut builder = quiet_command(&program);
    builder
        .args(&args)
        // Каталог панели: именно поэтому `dir` и `ls` показывают то, что видно в списке.
        .current_dir(base)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Своя группа процессов — иначе на Unix сигнал дойдёт только до оболочки, а её
    // дети продолжат работать после «завершения» (тот же порядок, что у задач).
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        builder.process_group(0);
    }
    if cancel.as_ref().is_some_and(|flag| flag.load(Ordering::SeqCst)) {
        // Снятие пришло в окно между регистрацией и запуском: оболочки не было,
        // поэтому выводить нечего и придумывать код возврата нельзя.
        return Ok(CommandOutcome {
            exit: None,
            output: String::new(),
            truncated: false,
            timed_out: false,
            cancelled: true,
            lossy: false,
            duration_ms: elapsed_ms(started),
            directory: None,
        });
    }
    let mut child = fs_error(&program, || builder.spawn())?;

    // Читатели стартуют до ожидания процесса: труба короткая, и процесс с выводом
    // длиннее буфера встал бы на записи, пока мы ждём его окончания.
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (out_tx, out_rx) = channel();
    let (err_tx, err_rx) = channel();
    std::thread::spawn(move || out_tx.send(read_capped(stdout, cap)));
    std::thread::spawn(move || err_tx.send(read_capped(stderr, cap)));

    let deadline = Duration::from_millis(ceiling_ms);
    let mut timed_out = false;
    let mut cancelled = false;
    let mut exit = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                exit = status.code();
                break;
            }
            Ok(None) => {
                if cancel.as_ref().is_some_and(|flag| flag.load(Ordering::SeqCst)) {
                    // Пользователь снял команду раньше стены: тот же останов
                    // группы процессов, но ответ называется иначе.
                    cancelled = true;
                    crate::jobs::terminate(child.id());
                    let _ = child.wait();
                    break;
                }
                if Instant::now() - started >= deadline {
                    timed_out = true;
                    // Сигнал группе, а не только оболочке: `taskkill /T` на Windows
                    // и `kill -TERM -- -pgid` на Unix снимают всё дерево.
                    crate::jobs::terminate(child.id());
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                crate::jobs::terminate(child.id());
                let _ = child.wait();
                return Err(format!("не удалось дождаться {program}: {error}"));
            }
        }
    }

    // Процесс мёртв — теперь можно забрать вывод. Ожидание ограничено: наследник,
    // унаследовавший конец трубы, не должен удерживать ответ навсегда.
    let grace = Duration::from_millis(STREAM_DRAIN_GRACE_MS);
    let (out_bytes, out_cut) = out_rx.recv_timeout(grace).unwrap_or((Vec::new(), true));
    let (err_bytes, err_cut) = err_rx.recv_timeout(grace).unwrap_or((Vec::new(), true));
    let (out_text, out_lossy) = decode_bytes(&out_bytes);
    let (err_text, err_lossy) = decode_bytes(&err_bytes);

    let mut output = out_text.trim_end_matches(['\r', '\n']).to_string();
    let errors = err_text.trim_end_matches(['\r', '\n']);
    if !errors.is_empty() {
        // stderr не сливается молча: без подписи «не найдена» выглядела бы как
        // напечатанный программой текст с кодом возврата ноль.
        if !output.is_empty() {
            output.push('\n');
        }
        output.push_str("поток ошибок:\n");
        output.push_str(errors);
    }

    Ok(CommandOutcome {
        exit,
        output,
        truncated: out_cut || err_cut,
        timed_out,
        cancelled,
        lossy: out_lossy || err_lossy,
        duration_ms: elapsed_ms(started),
        directory: None,
    })
}

/// Сколько байт прочитано и потеряно ли что-то за потолком. Вычитывание продолжается
/// и после потолка: иначе процесс остался бы заблокированным на полной трубе.
fn read_capped<R: Read>(pipe: Option<R>, cap: usize) -> (Vec<u8>, bool) {
    let Some(mut pipe) = pipe else {
        return (Vec::new(), false);
    };
    let mut buffer = Vec::new();
    let mut chunk = [0_u8; 8 * 1024];
    let mut truncated = false;
    loop {
        match pipe.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                let room = cap.saturating_sub(buffer.len());
                let take = count.min(room);
                buffer.extend_from_slice(&chunk[..take]);
                if take < count {
                    truncated = true;
                }
            }
            // Обрыв чтения — тоже часть ответа: пустой вывод с пометкой честнее,
            // чем ожидание закрытой трубы до стены.
            Err(_) => {
                truncated = true;
                break;
            }
        }
    }
    (buffer, truncated)
}

/// Байты панели вывода → текст. `cmd /U` даёт UTF-16LE с BOM; всё прочее считается
/// UTF-8, а что не читается — помечается, а не подменяется молча.
pub(crate) fn decode_bytes(bytes: &[u8]) -> (String, bool) {
    if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        return decode_utf16(bytes);
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => (text.to_string(), false),
        Err(_) => (String::from_utf8_lossy(bytes).into_owned(), true),
    }
}

/// UTF-16 с порядком байт из BOM. Непарный суррогат, осколок байта и обрыв на
/// суррогатной паре превращаются в символ замены и помечают деградацию: иначе кириллица
/// усечённого вывода выглядела бы прочитанной полностью.
fn decode_utf16(bytes: &[u8]) -> (String, bool) {
    let little_endian = bytes.starts_with(&[0xFF, 0xFE]);
    let body = &bytes[2..];
    // Нечётный байт в конце — потерян символ: дописать его нечем.
    let mut lossy = body.len() % 2 != 0;
    let mut units = Vec::with_capacity(body.len() / 2 + 1);
    for pair in body.chunks_exact(2) {
        units.push(if little_endian {
            u16::from_le_bytes([pair[0], pair[1]])
        } else {
            u16::from_be_bytes([pair[0], pair[1]])
        });
    }
    let mut text = String::new();
    for decoded in char::decode_utf16(units) {
        match decoded {
            Ok(symbol) => text.push(symbol),
            // Одинокий суррогат и пара без второй половины — это обрыв вывода:
            // символ потерян, и ответ не может притворяться целым.
            Err(_) => {
                text.push(char::REPLACEMENT_CHARACTER);
                lossy = true;
            }
        }
    }
    (text, lossy)
}

/// Внутренний `cd` (TC: «If the command is cd, md or rd, it is executed
/// internally»). Возвращает аргумент перехода: пустая строка — «показать текущий
/// каталог». `md` и `rd` здесь не разбираются: оболочка создаёт и удаляет каталоги
/// и сама, а состояние меняет только `cd`.
fn parse_cd(command: &str) -> Option<String> {
    let (head, rest) = match command.split_once(char::is_whitespace) {
        Some(split) => split,
        None => (command, ""),
    };
    if !head.eq_ignore_ascii_case("cd") && !head.eq_ignore_ascii_case("chdir") {
        return None;
    }
    let mut argument = rest.trim();
    // `cd /d d:\tmp` — смена диска вместе с каталогом; путь абсолютный, так что
    // флаг нам не на что влиять, но снимать его надо до разбора кавычек.
    if argument.len() > 1 && argument.starts_with('/') {
        let (flag, tail) = argument.split_at(2);
        if flag.eq_ignore_ascii_case("/d") && tail.starts_with(char::is_whitespace) {
            argument = tail.trim();
        }
    }
    Some(expand_cd_argument(
        &strip_quotes(argument),
        dirs::home_dir().as_deref(),
        &|name| std::env::var(name).ok(),
    ))
}

/// Раскрытие аргумента внутреннего `cd`: волнистой черты и переменных окружения.
///
/// Донор разрешает переменные «in most places where directories are used, for
/// example in the button bar, start menu, or command line» и перечисляет семь их
/// видов (`.sandbox/tc-help/env_vars.htm`); из них здесь — обычные переменные
/// окружения. `~` донором не назван (это не его площадка), но он есть у обеих
/// оболочек наших Unix-площадок, поэтому поддержка названа нашим отличием в
/// `docs/PARITY.md`, а не паритетом.
///
/// Синтаксис принимаем оба площадочных сразу: `%ИМЯ%` — как `cmd.exe`, `$ИМЯ` и
/// `${ИМЯ}` — как `zsh`/`sh`. Это осознанно: `cd` выполняется внутри, без дочерней
/// оболочки, и иначе одна и та же строка вела бы себя по-разному в `cd` и вокруг неё.
/// Снятие кавычек происходит до раскрытия, поэтому `cd "%TEMP%\logs"` — тоже путь.
///
/// Неснятое по неясному имени остаётся как написано: `cmd.exe` так же оставляет
/// `%НЕТ_ТАКОЙ%`, а `zsh` молча подставляет пусто, и тихая пустая подмена унесла бы
/// панель в корень.
fn expand_cd_argument(
    value: &str,
    home: Option<&std::path::Path>,
    lookup: &dyn Fn(&str) -> Option<String>,
) -> String {
    let marks: Vec<char> = value.chars().collect();
    let mut out = String::with_capacity(value.len());
    let mut index = 0;
    while index < marks.len() {
        let head = marks[index];
        // Волнистая черта — только отдельным элементом пути: `~`, `~/x`, `~\x`.
        // `~user` и `a~b` остаются текстом: раскрытие по имени пользователя требует
        // читать базу passwd, а донор про такую форму молчит.
        if head == '~'
            && index == 0
            && matches!(marks.get(index + 1), None | Some('/') | Some('\\'))
        {
            if let Some(home) = home {
                out.push_str(&home.to_string_lossy());
                index += 1;
                continue;
            }
        }
        if head == '%' {
            let tail = &marks[index + 1..];
            let stop = tail.iter().position(|symbol| *symbol == '%');
            let name: String = match stop {
                Some(stop) => tail[..stop].iter().collect(),
                None => String::new(),
            };
            if !name.is_empty() {
                if let Some(text) = lookup(&name) {
                    out.push_str(&text);
                    // Плюс два: открывающая и закрывающая черта.
                    index += name.chars().count() + 2;
                    continue;
                }
            }
            out.push('%');
            index += 1;
            continue;
        }
        if head == '$' {
            let braced = marks.get(index + 1) == Some(&'{');
            let start = index + if braced { 2 } else { 1 };
            let mut cursor = start;
            while cursor < marks.len()
                && (marks[cursor] == '_' || marks[cursor].is_alphanumeric())
            {
                cursor += 1;
            }
            let name: String = marks[start..cursor].iter().collect();
            let closed = !braced || marks.get(cursor) == Some(&'}');
            let raw_end = if braced { cursor + 1 } else { cursor };
            if !name.is_empty() && closed {
                if let Some(text) = lookup(&name) {
                    out.push_str(&text);
                    index = raw_end;
                    continue;
                }
            }
            // Имя не найдено или форма битая — отдаём исходный кусок как есть.
            out.extend(&marks[index..raw_end.max(index + 1)]);
            index = raw_end.max(index + 1);
            continue;
        }
        out.push(head);
        index += 1;
    }
    out
}

/// Кавычки аргумента: `cd "Мои документы"/вложения` — это один путь с пробелом,
/// а не три слова. Снимаются парные кавычки, пробел внутри них остаётся:
/// кавычки могут стоять и в середине аргумента, и снятие только крайних
/// символов оставило бы в пути кавычки — переход в каталог с именем
/// `"Мои документы"` вместо настоящего.
fn strip_quotes(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut quote: Option<char> = None;
    for symbol in value.chars() {
        if symbol == '"' || symbol == '\'' {
            // Кавычка того же вида закрывает открытую; чужая остаётся текстом,
            // как её трактует оболочка.
            quote = match quote {
                Some(open) if open == symbol => None,
                None => Some(symbol),
                Some(other) => Some(other),
            };
            continue;
        }
        out.push(symbol);
    }
    out
}

/// Каталог, куда уходит панель: абсолютный аргумент берётся как есть, относительный
/// считается от каталога панели, `.` и `..` сворачиваются лексически — так же, как их
/// сворачивает оболочка до обращения к каталогу.
fn resolve_cd(base: &Path, argument: &str) -> Result<PathBuf, String> {
    let start = if argument.is_empty() || argument == "." {
        base.to_path_buf()
    } else if Path::new(argument).has_root() {
        PathBuf::from(argument)
    } else {
        base.join(argument)
    };
    let mut root = PathBuf::new();
    let mut parts: Vec<std::ffi::OsString> = Vec::new();
    for component in start.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => {
                root.push(component.as_os_str());
                parts.clear();
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if parts.pop().is_none() && root.as_os_str().is_empty() {
                    // Подъём выше относительной точки остаётся видимым: `../..` не
                    // должен превращаться в текущий каталог.
                    parts.push(std::ffi::OsString::from(".."));
                }
            }
            Component::Normal(name) => parts.push(name.to_os_string()),
        }
    }
    for part in parts {
        root.push(part);
    }
    if root.as_os_str().is_empty() {
        root.push(".");
    }
    let resolved = root;
    let meta = fs_error(&resolved.to_string_lossy(), || std::fs::metadata(&resolved))?;
    if !meta.is_dir() {
        return Err(format!(
            "{} — не каталог: переход требует каталога",
            resolved.display()
        ));
    }
    Ok(resolved)
}

/// Ошибка файловой системы с именем того, чего касались: путь или программа.
fn fs_error<T>(subject: &str, action: impl FnOnce() -> std::io::Result<T>) -> Result<T, String> {
    action().map_err(|error| format!("{subject}: {error}"))
}

fn elapsed_ms(started: Instant) -> u64 {
    started.elapsed().as_millis() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(tag: &str) -> PathBuf {
        let dir = crate::test_sandbox(tag);
        std::fs::create_dir_all(&dir).expect("песочница команды не создана");
        dir
    }

    /// Команда, печатающая больше потолка: усечение проверяется на выводе, который
    /// гарантированно его превышает.
    fn noisy_command(count: usize) -> String {
        if cfg!(windows) {
            format!("echo {}", "a".repeat(count))
        } else {
            format!("printf 'a%.0s' $(seq 1 {count})")
        }
    }

    /// Команда, которая висит дольше любой стены в тесте.
    fn stalling_command() -> String {
        if cfg!(windows) {
            "ping -n 30 127.0.0.1 >nul".to_string()
        } else {
            "sleep 30".to_string()
        }
    }

    /// Путь текущего каталога глазами оболочки.
    fn where_am_i() -> String {
        if cfg!(windows) {
            "echo %CD%".to_string()
        } else {
            "pwd".to_string()
        }
    }

    #[test]
    fn empty_line_is_refused_without_starting_a_shell() {
        // `cmd /C ""` — это приглашение без команды: без проверки пустая строка
        // вернула бы «успех» и пустой вывод вместо отказа.
        let dir = sandbox("cmdline-empty");
        let error = run_command(&dir.to_string_lossy(), "   ").expect_err("пустая строка — отказ");
        assert!(error.contains("пуста"), "{error}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_directory_is_named_in_the_error() {
        let error = run_command("/нет-такого-каталога-151", "echo x").expect_err("каталога нет");
        assert!(
            error.contains("нет-такого-каталога-151"),
            "в отказе нет пути: {error}"
        );
    }

    #[test]
    fn file_is_refused_as_run_directory() {
        let dir = sandbox("cmdline-file");
        let file = dir.join("объект.txt");
        std::fs::write(&file, "текст").expect("файл не создан");
        let error = run_command(&file.to_string_lossy(), "echo x").expect_err("файл — не каталог");
        assert!(error.contains("не каталог"), "{error}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn command_runs_in_the_panel_directory() {
        // Без `current_dir` команда увидела бы каталог самого приложения и выдала
        // список не тех файлов, которые показаны в панели.
        let dir = sandbox("cmdline-cwd");
        let outcome = run_command(&dir.to_string_lossy(), &where_am_i()).expect("команда не запустилась");
        let name = dir.file_name().unwrap().to_string_lossy().into_owned();
        assert!(outcome.output.contains(&name), "{}", outcome.output);
        assert_eq!(outcome.exit, Some(0), "{:?}", outcome.exit);
        assert!(!outcome.timed_out && !outcome.truncated);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn silent_success_is_not_an_error() {
        let dir = sandbox("cmdline-quiet");
        let outcome = run_command(&dir.to_string_lossy(), "exit 0").expect("команда не запустилась");
        assert_eq!(outcome.output, "", "пустой вывод — пустая строка: {}", outcome.output);
        assert_eq!(outcome.exit, Some(0));
        assert!(!outcome.lossy && !outcome.truncated && !outcome.timed_out);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn non_zero_code_is_returned_as_code() {
        let dir = sandbox("cmdline-code");
        let outcome = run_command(&dir.to_string_lossy(), "exit 7").expect("команда не запустилась");
        assert_eq!(outcome.exit, Some(7), "код возврата потерялся: {:?}", outcome.exit);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn error_stream_is_labeled() {
        // Без подписи «поток ошибок» сообщение об отказе программы выглядело бы
        // напечатанным самой командой при коде возврата ноль.
        let dir = sandbox("cmdline-stderr");
        let outcome = run_command(&dir.to_string_lossy(), "echo нет-такой-программы 1>&2")
            .expect("команда не запустилась");
        assert!(outcome.output.contains("поток ошибок"), "{}", outcome.output);
        assert!(outcome.output.contains("нет-такой-программы"), "{}", outcome.output);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn long_output_is_capped_and_says_so() {
        let dir = sandbox("cmdline-cap");
        let outcome = run_command_with(
            &dir.to_string_lossy(),
            &noisy_command(4000),
            5000,
            64,
            None,
            None,
        )
            .expect("команда не запустилась");
        assert!(outcome.truncated, "усечение не помечено: {} байт", outcome.output.len());
        assert!(
            outcome.output.chars().count() <= 64,
            "вывода больше потолка: {}",
            outcome.output.chars().count()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stalling_command_hits_the_ceiling_and_comes_back() {
        // Стена — единственный выход из интерактивной команды: у запуска из GUI нет
        // ни консоли, ни Ctrl+C, а stdin закрыт.
        let dir = sandbox("cmdline-stall");
        let outcome = run_command_with(
            &dir.to_string_lossy(),
            &stalling_command(),
            200,
            4096,
            None,
            None,
        )
            .expect("команда не запустилась");
        assert!(outcome.timed_out, "зависшая команда вернулась как завершённая");
        assert_eq!(outcome.exit, None, "код убитой команды ничего не значит: {:?}", outcome.exit);
        // Длительность считается по-настоящему: нулевой отсчёт спрятал бы и стену,
        // и скорость команды.
        assert!(outcome.duration_ms >= 200, "стена засчитана раньше срока: {} мс", outcome.duration_ms);
        assert!(
            outcome.duration_ms < 5000,
            "ожидание дольше стены: {} мс",
            outcome.duration_ms
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ceilings_are_pinned_by_literals() {
        // Значения проверяются литералами, а не сравнением с константами: перенос
        // лимита в другое место не должен остаться незамеченным (урок Этапа 146).
        assert!(COMMAND_CEILING_MS >= 30_000, "{COMMAND_CEILING_MS} мс — слишком мало");
        assert_eq!(MAX_COMMAND_OUTPUT_BYTES, 65_536);
    }

    #[test]
    fn internal_cd_returns_a_directory_not_a_process() {
        // `cd` в дочерней оболочке сменил бы каталог в её процессе и умер бы: панель
        // осталась бы на месте, а вывод был бы пустым успехом.
        let dir = sandbox("cmdline-cd");
        let child = dir.join("вложенный");
        std::fs::create_dir_all(&child).expect("вложенный каталог не создан");
        let outcome = run_command(&dir.to_string_lossy(), "cd вложенный").expect("cd не выполнен");
        assert_eq!(outcome.exit, None, "у внутреннего cd нет кода возврата");
        assert_eq!(outcome.directory.as_deref(), Some(child.to_string_lossy().as_ref()));
        assert_eq!(outcome.output, child.to_string_lossy());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn quotes_inside_the_argument_are_removed() {
        // Кавычки стоят вокруг части пути, а не вокруг всего аргумента: снятие
        // крайних символов оставило бы в имени кавычки.
        assert_eq!(strip_quotes("\"Мои документы\"/вложения"), "Мои документы/вложения");
        assert_eq!(strip_quotes("\"один аргумент\""), "один аргумент");
        assert_eq!(strip_quotes("'один аргумент'"), "один аргумент");
        // Незакрытая кавычка просто убирается: безкавычечный путь — то, что
        // пользователь имел в виду, а не отказ с непонятным цитированием.
        assert_eq!(strip_quotes("a\"b"), "ab");
        assert_eq!(strip_quotes("без кавычек"), "без кавычек");
    }

    #[test]
    fn bare_cd_reports_the_directory_itself() {
        let dir = sandbox("cmdline-cd-bare");
        for line in ["cd", "cd .", "chdir"] {
            let outcome = run_command(&dir.to_string_lossy(), line).expect("cd не выполнен");
            assert_eq!(
                outcome.directory.as_deref(),
                Some(dir.to_string_lossy().as_ref()),
                "{line}"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn quoted_and_relative_cd_land_in_the_same_place() {
        let dir = sandbox("cmdline-cd-quote");
        let target = dir.join("Мои документы").join("вложения");
        std::fs::create_dir_all(&target).expect("вложенный каталог не создан");
        let direct = run_command(&dir.to_string_lossy(), "cd \"Мои документы\"/вложения")
            .expect("cd с кавычками не выполнен");
        let stepping = run_command(&dir.to_string_lossy(), "cd \"Мои документы\"/вложения/../вложения")
            .expect("cd с подъёмом не выполнен");
        assert_eq!(direct.directory, stepping.directory);
        assert_eq!(direct.directory.as_deref(), Some(target.to_string_lossy().as_ref()));
        let up = run_command(&target.to_string_lossy(), "cd ..").expect("cd .. не выполнен");
        assert_eq!(
            up.directory.as_deref(),
            Some(dir.join("Мои документы").to_string_lossy().as_ref())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Помощник раскрытия: домашний каталог и таблица переменных вместо живого
    /// окружения, чтобы проверка не зависела от того, что задано на машине.
    fn expand(value: &str, names: &[(&str, &str)]) -> String {
        let home = PathBuf::from("/home/панель");
        let table: std::collections::HashMap<String, String> = names
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        expand_cd_argument(value, Some(home.as_path()), &|name| table.get(name).cloned())
    }

    #[test]
    fn tilde_expands_only_as_a_whole_first_element() {
        assert_eq!(expand("~", &[]), "/home/панель");
        assert_eq!(expand("~/Документы", &[]), "/home/панель/Документы");
        assert_eq!(expand("~\\Документы", &[]), "/home/панель\\Документы");
        // `~user` читал бы базу пользователей, а `a~b` и `./~` — просто имена.
        assert_eq!(expand("~root", &[]), "~root");
        assert_eq!(expand("a~b", &[]), "a~b");
        assert_eq!(expand("./~", &[]), "./~");
    }

    #[test]
    fn tilde_without_a_home_stays_as_written() {
        let table = std::collections::HashMap::<String, String>::new();
        assert_eq!(
            expand_cd_argument("~/x", None, &|name| table.get(name).cloned()),
            "~/x"
        );
    }

    #[test]
    fn both_environment_syntaxes_are_read() {
        let names = [("FILER_TMP", "/tmp/файлы"), ("FILER_HOME", "/home/панель")];
        assert_eq!(expand("%FILER_TMP%/logs", &names), "/tmp/файлы/logs");
        assert_eq!(expand("$FILER_TMP/logs", &names), "/tmp/файлы/logs");
        assert_eq!(expand("${FILER_TMP}-logs", &names), "/tmp/файлы-logs");
        assert_eq!(expand("start-%FILER_HOME%", &names), "start-/home/панель");
    }

    #[test]
    fn unknown_or_broken_names_stay_as_written() {
        let names = [("FILER_TMP", "/tmp/файлы")];
        assert_eq!(expand("%FILER_NOPE%/x", &names), "%FILER_NOPE%/x");
        assert_eq!(expand("$FILER_NOPE/x", &names), "$FILER_NOPE/x");
        assert_eq!(expand("${FILER_NOPE}/x", &names), "${FILER_NOPE}/x");
        // Пустое имя, не закрытая скобка и одиночные знаки — текст, а не попытка.
        assert_eq!(expand("%%/x", &names), "%%/x");
        assert_eq!(expand("${FILER_TMP/x", &names), "${FILER_TMP/x");
        assert_eq!(expand("%FILER_TMP", &names), "%FILER_TMP");
        assert_eq!(expand("$/x", &names), "$/x");
        assert_eq!(expand("$", &names), "$");
        // Имя останавливается на первой закрывающей черте: `%A%B%` — это `A`.
        assert_eq!(expand("%FILER_TMP%B%", &names), "/tmp/файлыB%");
    }

    #[test]
    fn quotes_and_backticks_leave_the_name_readable() {
        let names = [("FILER_TMP", "/tmp/файлы")];
        assert_eq!(
            expand(&strip_quotes("\"%FILER_TMP%/logs\""), &names),
            "/tmp/файлы/logs"
        );
        // Обратные кавычки — не кавычки: их оболочка съест сама, а мы оставляем как есть.
        assert_eq!(
            expand(&strip_quotes("`%FILER_TMP%/logs`"), &names),
            "`/tmp/файлы/logs`"
        );
    }

    #[test]
    fn internal_cd_expands_the_live_home() {
        let dir = sandbox("cmdline-cd-home");
        let home = dirs::home_dir().expect("домашний каталог не читается");
        let outcome = run_command(&dir.to_string_lossy(), "cd ~").expect("cd ~ не выполнен");
        assert_eq!(
            outcome.directory.as_deref(),
            Some(home.to_string_lossy().as_ref()),
            "`cd ~` ушёл не в домашний каталог"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn internal_cd_expands_a_live_environment_variable() {
        let dir = sandbox("cmdline-cd-env");
        let child = dir.join("вложенный");
        std::fs::create_dir_all(&child).expect("вложенный каталог не создан");
        std::env::set_var("FILER_CD_ENV_DIR", &child);
        let percent = run_command(&dir.to_string_lossy(), "cd %FILER_CD_ENV_DIR%")
            .expect("cd с процентами не выполнен");
        let dollar = run_command(&dir.to_string_lossy(), "cd $FILER_CD_ENV_DIR")
            .expect("cd со знаком доллара не выполнен");
        let braced = run_command(&dir.to_string_lossy(), "cd ${FILER_CD_ENV_DIR}")
            .expect("cd с фигурной скобкой не выполнен");
        std::env::remove_var("FILER_CD_ENV_DIR");
        assert_eq!(
            percent.directory.as_deref(),
            Some(child.to_string_lossy().as_ref())
        );
        assert_eq!(dollar.directory, percent.directory);
        assert_eq!(braced.directory, percent.directory);
        // Неизвестное имя не съедается в пустоту: иначе отказ показал бы путь без
        // переменной, и пользователь не понял бы, что имя просто не задано.
        let missing = run_command(&dir.to_string_lossy(), "cd %FILER_CD_NO_SUCH%/x")
            .expect_err("переход по неизвестной переменной не должен удаваться");
        assert!(
            missing.contains("%FILER_CD_NO_SUCH%"),
            "отказ не называет неизвестную переменную: {missing}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `cd /d d:\tmp` — донорская форма смены диска вместе с каталогом. Флаг
    /// снимается до разбора пути: иначе аргументом остаётся «/d <путь>», которого
    /// на диске нет, и переход отказывает вместо работы.
    #[test]
    fn cd_with_the_slash_d_flag_lands_in_the_same_place() {
        let dir = sandbox("cmdline-cd-flag");
        let target = dir.join("вложения");
        std::fs::create_dir_all(&target).expect("вложенный каталог не создан");
        let with_flag = run_command(
            &dir.to_string_lossy(),
            &format!("cd /d {}", target.to_string_lossy()),
        )
        .expect("cd /d не выполнен");
        assert_eq!(
            with_flag.directory.as_deref(),
            Some(target.to_string_lossy().as_ref())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cd_to_a_missing_directory_names_the_target() {
        let dir = sandbox("cmdline-cd-miss");
        let error = run_command(&dir.to_string_lossy(), "cd нет-такого-пути")
            .expect_err("переход в несуществующий каталог");
        assert!(error.contains("нет-такого-пути"), "в отказе нет цели: {error}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cd_to_a_file_is_refused() {
        let dir = sandbox("cmdline-cd-file");
        let file = dir.join("объект.txt");
        std::fs::write(&file, "текст").expect("файл не создан");
        let error = run_command(&dir.to_string_lossy(), &format!("cd {}", file.to_string_lossy()))
            .expect_err("файл не каталог");
        assert!(error.contains("не каталог"), "{error}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shell_receives_the_whole_line_as_one_argument() {
        // Разбиение строки на слова здесь сломало бы кавычки, перенаправления и
        // маски: их трактует оболочка.
        let line = "echo \"два слова\" > out.txt";
        let (program, args) = shell_command(line);
        assert_eq!(args.last().map(String::as_str), Some(line), "{args:?}");
        assert!(!program.is_empty());
        if !cfg!(windows) {
            assert_eq!(args.first().map(String::as_str), Some("-c"), "{args:?}");
        }
    }

    #[test]
    fn shell_switches_come_before_the_line() {
        let (program, args) = shell_command("dir");
        if cfg!(windows) {
            assert_eq!(program, "cmd.exe");
            // /D — без AutoRun, /U — внутренние команды в UTF-16, /C — одна строка.
            assert_eq!(
                &args[..3],
                &["/D".to_string(), "/U".to_string(), "/C".to_string()]
            );
        } else {
            assert!(program.starts_with("/bin/"), "{program}");
        }
    }

    #[test]
    fn utf16le_output_with_bom_is_decoded() {
        // `cmd /U` печатает именно так: распознавания BOM эти байты стали бы «не UTF-8».
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "Привет, мир".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let (text, lossy) = decode_bytes(&bytes);
        assert_eq!(text, "Привет, мир");
        assert!(!lossy, "корректный UTF-16 помечен деградацией");
    }

    #[test]
    fn utf16be_output_with_bom_is_decoded() {
        let mut bytes = vec![0xFE, 0xFF];
        for unit in "каталог".encode_utf16() {
            bytes.extend_from_slice(&unit.to_be_bytes());
        }
        let (text, lossy) = decode_bytes(&bytes);
        assert_eq!(text, "каталог");
        assert!(!lossy);
    }

    #[test]
    fn broken_utf16_and_odd_tail_are_marked_as_lossy() {
        // Одинокий суррогат и осколок байта: текст остаётся читаемым, но ответ
        // не притворяется полным.
        let lone = vec![0xFF, 0xFE, 0x10, 0x04, 0x00, 0xD8];
        let (text, lossy) = decode_bytes(&lone);
        assert!(lossy, "непарный суррогат не помечен");
        // 0x0410 — это «А»; следующим идёт одинокий старший суррогат 0xD800.
        assert!(text.chars().next().is_some_and(|symbol| symbol == 'А'), "{text}");
        let tail = vec![0xFF, 0xFE, 0x10, 0x04, 0x41];
        let (_, lossy_tail) = decode_bytes(&tail);
        assert!(lossy_tail, "нечётный байт в конце не помечен");
    }

    #[test]
    fn non_utf8_bytes_become_replacements_and_a_flag() {
        // OEM-страница Windows и произвольные байты: молча подменять их нельзя,
        // иначе «вывод» читается как настоящий текст.
        let (text, lossy) = decode_bytes(&[0x41, 0xFF, 0x42]);
        assert!(lossy, "байт вне UTF-8 не помечен");
        assert!(text.contains(char::REPLACEMENT_CHARACTER), "{text}");
        assert!(text.contains('A') && text.contains('B'), "читаемые байты потеряны: {text}");
    }

    /// Команда, которая печатает и потом висит: снятие обязано вернуть напечатанное.
    fn chatty_stalling_command() -> String {
        if cfg!(windows) {
            "echo раз & ping -n 30 127.0.0.1 >nul".to_string()
        } else {
            "echo раз; sleep 30".to_string()
        }
    }

    #[test]
    fn live_command_is_canceled_well_before_its_ceiling() {
        // Отмена, которая ждёт стены, — не отмена: пользователь нажимает кнопку,
        // чтобы не ждать 60 секунд.
        let dir = sandbox("cmdline-cancel-live");
        let key = "run-157-live";
        let guard = RunGuard::start(key);
        let flag = Arc::clone(&guard.cancelled);
        let dir_path = dir.to_string_lossy().to_string();
        let thread = std::thread::spawn(move || {
            run_command_with(
                &dir_path,
                &stalling_command(),
                30_000,
                4096,
                Some(guard),
                Some(flag),
            )
            .expect("команда не запустилась")
        });
        std::thread::sleep(Duration::from_millis(200));
        assert!(cancel_run(key), "живой запуск не найден по своему id");
        let outcome = thread.join().expect("поток команды упал");
        assert!(outcome.cancelled, "снятие не помечено в ответе");
        assert!(!outcome.timed_out, "снятие по запросу названо потолком");
        assert_eq!(outcome.exit, None, "убитому процессу код не принадлежит");
        assert!(
            outcome.duration_ms < 5_000,
            "ожидание снятия дольше тика опроса: {} мс",
            outcome.duration_ms
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancellation_before_the_spawn_leaves_no_process_output() {
        // Запрос в окне между регистрацией и `spawn` не должен поднимать оболочку:
        // иначе «снятая» команда успевает создать файл, которого в журнале нет.
        let dir = sandbox("cmdline-cancel-early");
        let key = "run-157-early";
        let guard = RunGuard::start(key);
        assert!(cancel_run(key), "запрос до запуска не найден");
        let flag = Arc::clone(&guard.cancelled);
        let marker = dir.join("метка-157.txt");
        let line = if cfg!(windows) {
            format!("echo x > {}", marker.to_string_lossy())
        } else {
            format!("echo x > '{}'", marker.to_string_lossy())
        };
        let outcome = run_command_with(
            &dir.to_string_lossy(),
            &line,
            5_000,
            4096,
            Some(guard),
            Some(flag),
        )
        .expect("команда не ответила");
        assert!(outcome.cancelled, "отмена до запуска потеряна: {outcome:?}");
        assert!(!outcome.timed_out && outcome.exit.is_none(), "{outcome:?}");
        assert!(outcome.output.is_empty(), "пустой запуск дал вывод: {outcome:?}");
        assert!(!marker.exists(), "оболочка всё равно выполнилась: {outcome:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn canceled_run_keeps_the_output_printed_before_the_stop() {
        // Вывод, который shell уже напечатал, полезнее «пустого отказа»: `robocopy`
        // до снятия успевает сообщить статус скопированных файлов.
        let dir = sandbox("cmdline-cancel-partial");
        let key = "run-157-partial";
        let guard = RunGuard::start(key);
        let flag = Arc::clone(&guard.cancelled);
        let dir_path = dir.to_string_lossy().to_string();
        let thread = std::thread::spawn(move || {
            run_command_with(
                &dir_path,
                &chatty_stalling_command(),
                30_000,
                4096,
                Some(guard),
                Some(flag),
            )
            .expect("команда не запустилась")
        });
        std::thread::sleep(Duration::from_millis(400));
        assert!(cancel_run(key), "запуск с выводом не найден");
        let outcome = thread.join().expect("поток команды упал");
        assert!(outcome.cancelled, "{outcome:?}");
        assert!(
            outcome.output.contains('р'),
            "напечатанное до снятия потеряно: {:?}",
            outcome.output
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn finished_run_leaves_the_cancellation_registry() {
        // Снятая строка в реестре означала бы, что следующий запрос с тем же id
        // останавливает уже завершившуюся команду.
        let key = "run-157-finish";
        assert!(!cancel_run("нет-такого-запроса-157"), "чужой id найден");
        let guard = RunGuard::start(key);
        assert!(cancel_run(key), "живой запуск не найден");
        assert!(cancel_run(key), "повторное снятие названо новым запуском");
        drop(guard);
        assert!(!cancel_run(key), "запись осталась после выхода потока");
    }

    #[test]
    fn repeated_request_id_belongs_to_the_newest_run() {
        // Коллизия id: снимать обязан новый запуск, а старый — не выписать чужую
        // запись при своём выходе.
        let key = "run-157-collision";
        let first = RunGuard::start(key);
        let second = RunGuard::start(key);
        assert!(!first.cancelled.load(Ordering::SeqCst));
        assert!(cancel_run(key), "id не указывает на новый запуск");
        assert!(
            !first.cancelled.load(Ordering::SeqCst),
            "отмена ушла прежнему запуску с тем же id"
        );
        assert!(second.cancelled.load(Ordering::SeqCst), "новый запуск не снят");
        drop(first);
        assert!(cancel_run(key), "выход прежнего потока снял чужую регистрацию");
    }
}
