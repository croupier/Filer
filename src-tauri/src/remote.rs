//! Просмотр удалённых каталогов через нативный OpenSSH.

use crate::capacity::{
    capacity_for_path, estimate_path, evaluate_capacity, parse_df_blocks, parse_df_inodes,
    Capacity, TransferCapacity,
};
use crate::files::{
    ensure_selection_limit, Conflict, CreatePreflight, DirectoryPage, LocalEntry, RenamePreflight,
    TransferBlock, TransferPreflight, DEFAULT_DIRECTORY_LIMIT, MAX_DIRECTORY_LIMIT,
    MAX_SELECTION_ENTRIES,
};
use crate::platform::{ExternalCommand, Task};
use crate::sync::Endpoint;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::async_runtime::spawn_blocking;

/// Команды создания/переименования/удаления на удалённой стороне. Copy/move
/// планируются в sync.rs, локальные задачи возвращают None.
pub fn plan_task(task: &Task) -> Option<Vec<ExternalCommand>> {
    match task {
        Task::Rename {
            from,
            to,
            overwrite,
        } => {
            let (
                Endpoint::Remote {
                    host,
                    path: from_path,
                },
                Endpoint::Remote {
                    host: to_host,
                    path: to_path,
                },
            ) = (Endpoint::parse(from), Endpoint::parse(to))
            else {
                return Some(Vec::new());
            };
            if host != to_host {
                return Some(Vec::new());
            }
            // mv каталога на существующий каталог не заменяет его, а кладёт
            // источник внутрь как to/from, и задача завершается кодом 0.
            // remote_publish делает то же, что локальная публикация: атомарную
            // установку с merge приоритетом источника и откатом цели.
            Some(vec![crate::sync::remote_publish(
                &host,
                &from_path,
                &to_path,
                *overwrite,
                crate::sync::PublishSource::User,
            )])
        }
        Task::Mkdir { path } => {
            let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
                return None;
            };
            Some(vec![ssh_command(
                "Создать каталог",
                &host,
                &format!("mkdir -- {}", crate::sync::sh_quote(&path)),
            )])
        }
        Task::Touch {
            path,
            update_existing,
        } => {
            let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
                return None;
            };
            let quoted = crate::sync::sh_quote(&path);
            let script = if *update_existing {
                format!("touch -- {quoted}")
            } else {
                format!(
                    "if [ -e {quoted} ] || [ -L {quoted} ]; then echo 'error: target exists' >&2; exit 1; fi; touch -- {quoted}"
                )
            };
            Some(vec![ssh_command("Создать файл", &host, &script)])
        }
        Task::Delete { paths, permanent } => {
            if !paths.iter().all(|path| Endpoint::parse(path).is_remote()) {
                return None;
            }
            if !permanent {
                return Some(Vec::new());
            }
            Some(
                paths
                    .iter()
                    .map(|path| {
                        let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
                            unreachable!();
                        };
                        ssh_command(
                            "Удалить",
                            &host,
                            &format!("rm -rf -- {}", crate::sync::sh_quote(&path)),
                        )
                    })
                    .collect(),
            )
        }
        _ => None,
    }
}

pub(crate) fn ssh_command(label: &str, host: &str, script: &str) -> ExternalCommand {
    ExternalCommand::new(
        label,
        "ssh",
        &[
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "ServerAliveInterval=10",
            "-o",
            "ServerAliveCountMax=3",
            host,
            script,
        ],
    )
}

#[tauri::command]
pub async fn remote_home(host: String) -> Result<String, String> {
    spawn_blocking(move || home(&host))
        .await
        .map_err(|error| format!("SSH-запрос прерван: {error}"))?
}

#[tauri::command]
pub async fn list_remote_directory(
    path: String,
    offset: usize,
    limit: usize,
    sort: String,
    direction: String,
    query: String,
    show_hidden: bool,
) -> Result<DirectoryPage, String> {
    spawn_blocking(move || list(&path, offset, limit, &sort, &direction, &query, show_hidden))
        .await
        .map_err(|error| format!("SSH-запрос прерван: {error}"))?
}

#[tauri::command]
pub async fn resolve_remote_selection(
    path: String,
    query: String,
    show_hidden: bool,
) -> Result<Vec<LocalEntry>, String> {
    spawn_blocking(move || list_all(&path, &query, show_hidden))
        .await
        .map_err(|error| format!("SSH-разворачивание выделения прервано: {error}"))?
}

#[tauri::command]
pub async fn remote_parent_directory(path: String) -> Result<Option<String>, String> {
    Ok(parent(&path))
}

#[tauri::command]
pub async fn prepare_remote_transfer(
    sources: Vec<String>,
    destination: String,
    move_files: bool,
) -> Result<TransferPreflight, String> {
    spawn_blocking(move || find_remote_transfer(&sources, &destination, move_files))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

#[tauri::command]
pub async fn remote_transfer_capacity(
    sources: Vec<String>,
    destination: String,
    move_files: bool,
) -> Result<TransferCapacity, String> {
    spawn_blocking(move || find_remote_capacity(&sources, &destination, move_files))
        .await
        .map_err(|error| format!("SSH-проверка места прервана: {error}"))?
}

fn find_remote_capacity(
    sources: &[String],
    destination: &str,
    _move_files: bool,
) -> Result<TransferCapacity, String> {
    let mut required_bytes = Some(0u64);
    let mut estimated_entries = Some(0u64);
    for source in sources {
        let estimate = match Endpoint::parse(source) {
            Endpoint::Local(path) => estimate_path(Path::new(&path))?,
            Endpoint::Remote { host, path } => {
                estimated_entries = None;
                remote_size(&host, &path)?
                    .map(|bytes| crate::capacity::SizeEstimate { bytes, entries: 0 })
            }
        };
        match estimate {
            Some(estimate) => {
                if let Some(total) = required_bytes.as_mut() {
                    *total = total.saturating_add(estimate.bytes);
                }
                if let Some(total) = estimated_entries.as_mut() {
                    *total = total.saturating_add(estimate.entries);
                }
            }
            None => {
                required_bytes = None;
                estimated_entries = None;
            }
        }
    }
    let capacity = match Endpoint::parse(destination) {
        Endpoint::Local(path) => capacity_for_path(&path.to_string_lossy()),
        Endpoint::Remote { host, path } => remote_capacity(&host, &path),
    };
    let inodes_applicable =
        !matches!(Endpoint::parse(destination), Endpoint::Local(_)) || !cfg!(windows);
    Ok(evaluate_capacity(
        required_bytes,
        estimated_entries,
        capacity,
        inodes_applicable,
    ))
}

fn remote_size(host: &str, path: &str) -> Result<Option<u64>, String> {
    let script = format!("du -sk -- {}", crate::sync::sh_quote(path));
    let output = ssh_output(host, &script)?;
    let blocks = output
        .split_whitespace()
        .next()
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or_else(|| format!("SSH {host}: не удалось разобрать объём источника"))?;
    Ok(blocks.checked_mul(1024))
}

fn remote_capacity(host: &str, path: &str) -> Result<Capacity, String> {
    let quoted = crate::sync::sh_quote(path);
    let blocks = ssh_output(host, &format!("df -Pk -- {quoted}"))?;
    let available_bytes = parse_df_blocks(&blocks)
        .ok_or_else(|| format!("SSH {host}: не удалось разобрать свободное место"))?;
    let free_inodes = ssh_output(host, &format!("df -Pi -- {quoted}"))
        .ok()
        .and_then(|output| parse_df_inodes(&output));
    Ok(Capacity {
        available_bytes,
        free_inodes,
    })
}

#[tauri::command]
pub async fn prepare_remote_rename(from: String, to: String) -> Result<RenamePreflight, String> {
    spawn_blocking(move || find_remote_rename(&from, &to))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

#[tauri::command]
pub async fn prepare_remote_create(
    path: String,
    directory: bool,
) -> Result<CreatePreflight, String> {
    spawn_blocking(move || find_remote_create(&path, directory))
        .await
        .map_err(|error| format!("Пред-проверка прервана: {error}"))?
}

fn find_remote_rename(from: &str, to: &str) -> Result<RenamePreflight, String> {
    let (
        Endpoint::Remote { host, path: source },
        Endpoint::Remote {
            host: target_host,
            path: target,
        },
    ) = (Endpoint::parse(from), Endpoint::parse(to))
    else {
        return Err("Переименование пока поддерживается только внутри SSH-сервера".into());
    };
    if host != target_host {
        return Err("Переименование между разными SSH-серверами пока не поддерживается".into());
    }
    let source_parent = Path::new(&source)
        .parent()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/".into());
    let target_parent = Path::new(&target)
        .parent()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/".into());
    if normalized_remote(&source_parent) != normalized_remote(&target_parent) {
        return Err("Переименование возможно только внутри одного каталога".into());
    }
    let source_is_dir =
        remote_kind(&host, &source, false)?.ok_or_else(|| format!("{from}: источник не найден"))?;
    let target_kind = remote_kind(&host, &target, true)?;
    let same = target_kind.is_some() && normalized_remote(&source) == normalized_remote(&target);
    let compatible = target_kind.is_none_or(|kind| kind == source_is_dir);
    Ok(RenamePreflight {
        exists: target_kind.is_some(),
        same,
        compatible,
    })
}

fn find_remote_create(path: &str, directory: bool) -> Result<CreatePreflight, String> {
    let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
        return Err(format!("{path}: это не удалённый путь"));
    };
    let parent = Path::new(&path)
        .parent()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/".into());
    if remote_kind(&host, &parent, false)? != Some(true) {
        return Err(format!("{host}:{parent}: родитель не является каталогом"));
    }
    let target = remote_kind(&host, &path, true)?;
    let compatible = target.is_none_or(|is_dir| is_dir == directory);
    Ok(CreatePreflight {
        exists: target.is_some(),
        compatible,
    })
}

fn find_remote_transfer(
    sources: &[String],
    destination: &str,
    _move_files: bool,
) -> Result<TransferPreflight, String> {
    let to = Endpoint::parse(destination);
    let mut conflicts = Vec::new();
    let mut blocked = Vec::new();
    // Дубликаты имён ловим до сетевых запросов: два источника попали бы в один
    // путь приёмника, и второй молча стёр бы результат первого.
    let collisions = crate::platform::duplicated_basenames(sources);
    for source in sources {
        let from = Endpoint::parse(source);
        let source_path = match &from {
            Endpoint::Local(path) => path.clone(),
            Endpoint::Remote { path, .. } => PathBuf::from(path),
        };
        let name = source_path
            .file_name()
            .ok_or_else(|| format!("{source}: у источника нет имени"))?
            .to_string_lossy()
            .into_owned();
        if collisions.iter().any(|collision| *collision == name) {
            blocked.push(TransferBlock {
                source: source.clone(),
                reason: format!("в операции несколько источников с именем {name}"),
            });
            continue;
        }
        let source_is_dir = match &from {
            Endpoint::Local(path) => fs::metadata(path)
                .map_err(|error| format!("{}: {error}", path.display()))?
                .is_dir(),
            Endpoint::Remote { host, path } => remote_kind(host, path, false)?
                .ok_or_else(|| format!("{source}: источник не найден"))?,
        };

        if let (
            Endpoint::Remote {
                host: from_host,
                path: from_path,
            },
            Endpoint::Remote {
                host: to_host,
                path: to_path,
            },
        ) = (&from, &to)
        {
            if from_host == to_host && source_is_dir && remote_inside(from_path, to_path) {
                blocked.push(TransferBlock {
                    source: source.clone(),
                    reason: "каталог нельзя обработать внутрь самого себя".into(),
                });
                continue;
            }
            if from_host == to_host && normalized_remote(from_path) == normalized_remote(to_path) {
                blocked.push(TransferBlock {
                    source: source.clone(),
                    reason: "источник и приёмник — один и тот же объект".into(),
                });
                continue;
            }
        }

        let (target, target_is_dir) = match &to {
            Endpoint::Local(path) => {
                let target = path.join(&name);
                let is_dir = match fs::symlink_metadata(&target) {
                    Ok(metadata) => Some(metadata.is_dir()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                    Err(error) => return Err(format!("{}: {error}", target.display())),
                };
                (target.to_string_lossy().into_owned(), is_dir)
            }
            Endpoint::Remote { host, path } => {
                let remote_target = join_remote(path, &name);
                (
                    format!("{host}:{remote_target}"),
                    remote_kind(host, &remote_target, true)?,
                )
            }
        };

        if let Some(target_is_dir) = target_is_dir {
            if source_is_dir != target_is_dir {
                blocked.push(TransferBlock {
                    source: source.clone(),
                    reason: "в приёмнике объект с тем же именем, но другого типа".into(),
                });
            } else {
                conflicts.push(Conflict {
                    name,
                    source: source.clone(),
                    target,
                    source_is_dir,
                    target_is_dir,
                });
            }
        }
    }
    Ok(TransferPreflight { conflicts, blocked })
}

fn remote_kind(host: &str, path: &str, require_parent: bool) -> Result<Option<bool>, String> {
    let quoted = crate::sync::sh_quote(path);
    let parent_check = if require_parent {
        let parent = Path::new(path)
            .parent()
            .map(|value| value.to_string_lossy().into_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "/".into());
        format!("[ -d {} ] || exit 1;", crate::sync::sh_quote(&parent))
    } else {
        String::new()
    };
    let script = format!(
        "{parent_check} if [ -L {quoted} ]; then printf f; elif [ -d {quoted} ]; then printf d; elif [ -e {quoted} ]; then printf f; else printf missing; fi"
    );
    match ssh_output(host, &script)?.trim() {
        "d" => Ok(Some(true)),
        "f" => Ok(Some(false)),
        "missing" => Ok(None),
        other => Err(format!("SSH {host}: неизвестный тип объекта: {other}")),
    }
}

fn normalized_remote(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        "/"
    } else {
        trimmed
    }
}

fn remote_inside(source: &str, destination: &str) -> bool {
    let source = normalized_remote(source);
    let destination = normalized_remote(destination);
    source == "/" || destination == source || destination.starts_with(&format!("{source}/"))
}

fn join_remote(base: &str, name: &str) -> String {
    if base == "/" {
        format!("/{name}")
    } else {
        format!("{}/{name}", base.trim_end_matches('/'))
    }
}

fn home(host: &str) -> Result<String, String> {
    let output = ssh_output(host, "pwd")?;
    let path = output.trim().to_string();
    if path.is_empty() || path.chars().any(char::is_control) {
        return Err(format!(
            "SSH {host}: удалённый home не вернул безопасный путь"
        ));
    }
    Ok(path)
}

fn parent(path: &str) -> Option<String> {
    let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
        return None;
    };
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let parent = Path::new(trimmed).parent()?.to_string_lossy().into_owned();
    let parent = if parent.is_empty() { "/" } else { &parent };
    Some(format!("{host}:{parent}"))
}

fn list(
    path: &str,
    offset: usize,
    limit: usize,
    sort: &str,
    direction: &str,
    query: &str,
    show_hidden: bool,
) -> Result<DirectoryPage, String> {
    let limit = if limit == 0 {
        DEFAULT_DIRECTORY_LIMIT
    } else {
        limit.clamp(1, MAX_DIRECTORY_LIMIT)
    };
    list_impl(
        path,
        offset,
        Some(limit),
        sort,
        direction,
        query,
        show_hidden,
    )
}

fn list_all(path: &str, query: &str, show_hidden: bool) -> Result<Vec<LocalEntry>, String> {
    let page = list_impl(path, 0, None, "name", "asc", query, show_hidden)?;
    ensure_selection_limit(page.entries.len())?;
    Ok(page.entries)
}

fn list_impl(
    path: &str,
    offset: usize,
    limit: Option<usize>,
    sort: &str,
    direction: &str,
    query: &str,
    show_hidden: bool,
) -> Result<DirectoryPage, String> {
    let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
        return Err(format!("{path}: это не удалённый путь host:/path"));
    };
    if path.contains(['\n', '\r']) {
        return Err("Удалённый путь не должен содержать перевод строки".into());
    }
    if query.contains('\0') {
        return Err("Поисковый запрос не должен содержать NUL".into());
    }
    let script = listing_script(&path, offset, limit, sort, direction, query, show_hidden);
    let output = ssh_output(&host, &script)?;
    parse_listing_page(&host, &output, offset, limit.unwrap_or(usize::MAX))
}

/// Скрипт удалённого листинга собирается отдельно от запуска ssh: порядок
/// строк, фильтр и лимиты должны проверяться тестом, а не наблюдением за живой
/// сетью. Отдельная функция держит и нормализацию `sort`/`direction`, которые
/// попадают в shell как литералы.
fn listing_script(
    path: &str,
    offset: usize,
    limit: Option<usize>,
    sort: &str,
    direction: &str,
    query: &str,
    show_hidden: bool,
) -> String {
    let query = query.trim();
    let sort = match sort {
        "size" => "size",
        "modified" => "modified",
        _ => "name",
    };
    let direction = if direction == "desc" { "desc" } else { "asc" };
    let cd = if path.is_empty() {
        String::new()
    } else {
        format!("cd {} || exit 1;", crate::sync::sh_quote(&path))
    };
    let selection_guard = if limit.is_none() {
        format!(
            r#"if [ "$total" -gt {MAX_SELECTION_ENTRIES} ]; then
  printf '%s\n' 'Выделение превышает безопасный лимит {MAX_SELECTION_ENTRIES} объектов' >&2
  exit 1
fi"#
        )
    } else {
        String::new()
    };
    let page_filter = limit.map_or_else(
        || "1".to_string(),
        |limit| format!("NR > {offset} && NR <= {}", offset.saturating_add(limit)),
    );
    // Порядок строк задаёт shell-`sort`, а он зависит от локали: без явного
    // выбора одна и та же папка на разных серверах сортируется по-разному, и
    // страницы листинга расходятся с локальной панелью. Приоритет у читаемой
    // кириллицы, иначе — жёсткий C, но не произвольный дефолт сервера.
    format!(
        r#"set -e
if LC_ALL=ru_RU.UTF-8 locale charmap >/dev/null 2>&1; then
  LC_ALL=ru_RU.UTF-8
else
  LC_ALL=C
fi
export LC_ALL
{cd}
rows=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
names=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
matches=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
sorted=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
grouped=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
meta=$(mktemp "${{TMPDIR:-/tmp}}/filer-list.XXXXXX")
trap 'rm -f "$rows" "$names" "$matches" "$sorted" "$grouped" "$meta"' 0 HUP INT TERM
tab=$(printf '\t')
# Имена идут через `xargs -0`, а не пакетной формой find: она на macOS обрывает
# обход на десятках тысяч файлов и оставляет часть имён теряемой навсегда —
# каталог выглядел неполным либо листинг падал с пустым выводом.
find . -mindepth 1 -maxdepth 1 -print0 | xargs -0 sh -c '
for item do
  name=${{item#./}}
  case "$name" in
    *[[:cntrl:]]*) printf "%s\n" "unsafe control character in file name" >&2; exit 1 ;;
  esac
  if [ {show_hidden} -eq 0 ]; then
    case "$name" in .*) continue ;; esac
  fi
  printf "%s\n" "$name"
done
' _ > "$names"
FILER_QUERY={query} awk 'BEGIN {{ q=tolower(ENVIRON["FILER_QUERY"]) }} q == "" || index(tolower($0), q) > 0' "$names" > "$matches"
total=$(awk 'END {{ print NR }}' "$matches")
{selection_guard}
# Метаданные берутся двумя пакетными проходами, а не `stat` на каждый объект:
# на каталоге из 1000 файлов прежний цикл тратил 2.82 с против 0.04 с здесь, и
# длинный листинг начинал выглядеть как зависшая задача.
if stat -c '%s|%Y|%n' . >/dev/null 2>&1; then
{gnu_metadata}
else
{bsd_metadata}
fi
# Строка без метаданных — объект исчез между проходами: он остаётся в списке с
# нулями, как и раньше, а не молча пропадает из фактического содержимого.
# Файл метаданных бывает пустым, поэтому ветки различаются по имени файла: условие
# по номеру записи приняло бы второй файл за первый и выдало пустой список.
awk -F'\t' -v metafile="$meta" 'FILENAME==metafile {{ meta[$2]=$0; next }} {{ if ($0 in meta) print meta[$0]; else printf "1\t%s\t0\t0\tf\n", $0 }}' "$meta" "$matches" > "$rows"
case "{sort}:{direction}" in
  name:asc) sort -f -t "$tab" -k2,2 "$rows" ;;
  name:desc) sort -f -r -t "$tab" -k2,2 "$rows" ;;
  size:asc) sort -n -t "$tab" -k3,3 "$rows" ;;
  size:desc) sort -n -r -t "$tab" -k3,3 "$rows" ;;
  modified:asc) sort -n -t "$tab" -k4,4 "$rows" ;;
  modified:desc) sort -n -r -t "$tab" -k4,4 "$rows" ;;
esac > "$sorted"
sort -s -t "$tab" -k1,1n "$sorted" > "$grouped"
printf "%s\0%s\0" "$(pwd)" "$total"
awk -v offset={offset} '{page_filter}' "$grouped"
"#,
        cd = cd,
        show_hidden = if show_hidden { 1 } else { 0 },
        query = crate::sync::sh_quote(query),
        sort = sort,
        direction = direction,
        offset = offset,
        selection_guard = selection_guard,
        page_filter = page_filter,
        gnu_metadata = metadata_passes("-c", "%s|%Y|%n"),
        bsd_metadata = metadata_passes("-f", "%z|%m|%N"),
    )
}

/// Два пакетных прохода `stat`: сначала каталоги, потом всё остальное.
///
/// Разделение делает предикатом сам `find`, поэтому символическая ссылка на
/// каталог остаётся файлом — ровно как в проверке `[ -d ] && [ ! -L ]`. Имя
/// печатается последним полем: оно может содержать разделитель `|`, а размер и
/// время — всегда числа, поэтому первые два поля разбираются однозначно.
///
/// Пакет собирает `xargs -0`, а не `find -exec … {} +`: на macOS второй вариант
/// обрывает обход на больших каталогах (замер 30.11.2026 — 1 113 строк из
/// 60 000 и 41 109 из 100 000), а `2>/dev/null` превращает «Argument list too
/// long» в тихую недостачу: имена остаются, метаданных нет, и awk выдает такую
/// строку по запасному варианту как файл нулевого размера. `xargs -0` режет
/// пакет по тому же ARG_MAX, но продолжает до конца списка.
///
/// Команда разворачивается дважды (GNU и BSD диалект), а не собирается в
/// переменную: ssh исполняет скрипт логином пользователя, и zsh не разбивает
/// нецитированное раскрытие переменной на слова — `xargs` получил бы программу с
/// именем `stat -f %z|%m|%N` и молча вернул пустой список.
fn metadata_passes(stat_flag: &str, stat_fmt: &str) -> String {
    format!(
        r#"find . -mindepth 1 -maxdepth 1 -type d ! -type l -print0 2>/dev/null | xargs -0 stat {flag} '{fmt}' 2>/dev/null \
  | awk -F'|' '{{name=$3; for(i=4;i<=NF;i++) name=name "|"$i; sub(/^\.\//,"",name); printf "0\t%s\t0\t%s\td\n", name, $2}}' > "$meta"
find . -mindepth 1 -maxdepth 1 ! \( -type d ! -type l \) -print0 2>/dev/null | xargs -0 stat {flag} '{fmt}' 2>/dev/null \
  | awk -F'|' '{{name=$3; for(i=4;i<=NF;i++) name=name "|"$i; sub(/^\.\//,"",name); printf "1\t%s\t%s\t%s\tf\n", name, $1, $2}}' >> "$meta""#,
        flag = stat_flag,
        fmt = stat_fmt,
    )
}

/// Отметка начала полезного ответа удалённой команды.
///
/// Профиль сервера (`.zshenv`, `.bashrc`, MOTD-обёртки у некоторых shell) вправе
/// напечатать в stdout что угодно до нашей команды: приветствие, предупреждение
/// о локали, баннер про обновления. Разбор ответов позиционный: первое NUL-поле
/// листинга, первое число `du`, вся строка `pwd`, — поэтому чужая строка сдвигает
/// данные: листинг падает как «не вернулся безопасный текущий каталог», а
/// пред-проверка места отвечает «не удалось разобрать объём». Отметка печатается
/// первой строкой, и всё, что было до неё, считается шумом профиля.
const OUTPUT_MARKER: &str = "FILER-OUTPUT-1";

/// Скрипт с явной границей вывода: `printf` встраивается в начало, а не лепится
/// к первой строке пользовательского скрипта — та может быть комментарием.
fn marked_script(script: &str) -> String {
    format!("printf '%s\\n' {OUTPUT_MARKER}\n{script}")
}

/// Всё, что сервер напечатал до отметки, отбрасывается.
///
/// Ищется первое вхождение: данные листинга тоже могут содержать строку отметки
/// (файл с таким именем), и второе вхождение приняло бы данные за границу.
fn strip_shell_prelude(host: &str, stdout: &str) -> Result<String, String> {
    match stdout.split_once(OUTPUT_MARKER) {
        Some((_, payload)) => Ok(payload.trim_start_matches(['\r', '\n']).to_string()),
        None => Err(format!(
            "SSH {host}: ответ пришёл без отметки вывода — команда не выполнилась на сервере"
        )),
    }
}

fn ssh_output(host: &str, script: &str) -> Result<String, String> {
    if !crate::sync::valid_ssh_host(host) {
        return Err(format!("Недопустимый SSH-хост: {host}"));
    }
    let output = Command::new("ssh")
        .args([
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "ServerAliveInterval=10",
            "-o",
            "ServerAliveCountMax=3",
            host,
            &marked_script(script),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|error| format!("не удалось запустить ssh: {error}"))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(format!("SSH {host}: {}", detail.trim()));
    }
    let stdout = String::from_utf8(output.stdout)
        .map_err(|_| format!("SSH {host}: вывод содержит не-UTF8 данные; операция остановлена"))?;
    strip_shell_prelude(host, &stdout)
}

fn parse_listing_page(
    host: &str,
    output: &str,
    offset: usize,
    limit: usize,
) -> Result<DirectoryPage, String> {
    let mut fields = output.split('\0');
    let resolved = fields
        .next()
        .ok_or_else(|| format!("SSH {host}: пустой ответ каталога"))?
        .trim_end_matches(['\r', '\n']);
    if resolved.is_empty() || resolved.chars().any(char::is_control) {
        return Err(format!(
            "SSH {host}: не вернулся безопасный текущий каталог: {resolved:?}"
        ));
    }
    let total = fields
        .next()
        .ok_or_else(|| format!("SSH {host}: нет общего числа объектов"))?
        .trim()
        .parse::<usize>()
        .map_err(|_| format!("SSH {host}: некорректное общее число объектов"))?;
    let rows = fields.next().unwrap_or_default();
    if fields.next().is_some() {
        return Err(format!("SSH {host}: лишние NUL-поля в ответе каталога"));
    }

    let mut entries = Vec::new();
    for row in rows.lines().filter(|row| !row.is_empty()) {
        let parts: Vec<&str> = row.split('\t').collect();
        if parts.len() != 5 {
            return Err(format!("SSH {host}: неразобрана запись списка"));
        }
        let rank = parts[0]
            .parse::<u8>()
            .map_err(|_| format!("SSH {host}: некорректный тип объекта"))?;
        let name = parts[1];
        let size = parts[2];
        let modified = parts[3];
        let kind = parts[4];
        let is_dir = kind == "d";
        if !matches!(kind, "d" | "f")
            || rank != if is_dir { 0 } else { 1 }
            || name.is_empty()
            || name == "."
            || name == ".."
            || name.chars().any(char::is_control)
        {
            return Err(format!(
                "SSH {host}: неразобрана или небезопасна запись списка"
            ));
        }
        let base = format!("{host}:{}", resolved.trim_end_matches('/'));
        let full = if resolved == "/" {
            format!("{host}:/{name}")
        } else {
            format!("{base}/{name}")
        };
        entries.push(LocalEntry {
            name: name.to_string(),
            path: full,
            is_dir,
            size: (!is_dir).then(|| size.trim().parse::<u64>().unwrap_or(0)),
            modified: modified
                .trim()
                .parse::<u64>()
                .ok()
                .map(|value| value * 1000),
            read_only: false,
            hidden: name.starts_with('.'),
            extension: Path::new(name)
                .extension()
                .and_then(|value| value.to_str())
                .map(str::to_lowercase),
            unavailable: false,
        });
    }
    if entries.len() > limit {
        return Err(format!("SSH {host}: страница каталога превышает лимит"));
    }
    Ok(DirectoryPage {
        entries,
        total,
        offset,
        limit,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_commands(commands: Vec<crate::platform::ExternalCommand>) -> bool {
        let mut previous_ok = true;
        let mut all_ok = true;
        for command in commands {
            if !previous_ok && command.requires_success && !command.run_on_failure {
                continue;
            }
            let ok =
                if command.args.first().map(String::as_str) == Some(crate::publish::PUBLISH_FLAG) {
                    let request = crate::publish::PublishRequest {
                        from: command.args[1].clone().into(),
                        to: command.args[2].clone().into(),
                        overwrite: command.args[3] == "true",
                    };
                    crate::publish::run(&request).is_ok()
                } else {
                    let output = std::process::Command::new(command.program)
                        .args(command.args)
                        .output()
                        .unwrap_or_else(|error| panic!("{}: {error}", "command"));
                    if !output.status.success() {
                        eprintln!("{}", String::from_utf8_lossy(&output.stderr));
                    }
                    output.status.success()
                };
            previous_ok = ok;
            all_ok &= ok;
        }
        all_ok
    }

    #[test]
    fn remote_home_rejects_option_like_host_before_spawning_ssh() {
        assert!(home("-oProxyCommand=whoami").is_err());
    }

    #[test]
    fn remote_task_planner_uses_literal_ssh_paths() {
        let mkdir = plan_task(&Task::Mkdir {
            path: "macmini:/tmp/a b".into(),
        })
        .unwrap();
        assert_eq!(mkdir[0].program, "ssh");
        assert!(mkdir[0]
            .args
            .last()
            .unwrap()
            .contains("mkdir -- '/tmp/a b'"));

        let touch = plan_task(&Task::Touch {
            path: "macmini:/tmp/a b.txt".into(),
            update_existing: false,
        })
        .unwrap();
        assert!(touch[0].args.last().unwrap().contains("target exists"));
        let rename = plan_task(&Task::Rename {
            from: "macmini:/tmp/a.txt".into(),
            to: "macmini:/tmp/b.txt".into(),
            overwrite: true,
        })
        .unwrap();
        let script = rename[0].args.last().unwrap();
        // Перезапись цели идёт через атомарный скрипт публикации: голый
        // `mv -f` для каталога на каталог создал бы вложенность b.txt/a.txt
        // и вернул код 0. Источник при этом обязан выжить при любой ошибке.
        assert!(script.contains("keep_source=true"));
        assert!(script.contains(r#"mv -- "$to" "$backup""#));
        assert!(script.contains(r#"cp -a -n -- "$backup"/. "$to"/"#));
        assert!(script.contains(r#"mv -f -- "$from" "$to""#));
        assert!(!script.contains("mv -f -- '/tmp/a.txt'"));
        let recycle = plan_task(&Task::Delete {
            paths: vec!["macmini:/tmp/a.txt".into()],
            permanent: false,
        })
        .unwrap();
        assert!(recycle.is_empty());

        // Два источника с одинаковым именем пришли бы в один путь приёмника.
        // Блокировка считается до обращений к файловой системе и к ssh.
        let collision = find_remote_transfer(
            &[
                "macmini:/tmp/left/notes.txt".into(),
                "macmini:/tmp/right/notes.txt".into(),
            ],
            "macmini:/tmp/dst",
            false,
        )
        .unwrap();
        assert_eq!(collision.blocked.len(), 2);
        assert!(collision.conflicts.is_empty());
        assert!(collision.blocked.iter().all(|entry| {
            entry
                .reason
                .contains("несколько источников с именем notes.txt")
        }));
    }

    #[test]
    fn listing_script_pins_environment_and_page_bounds() {
        let script = listing_script("/srv/a b", 20, Some(10), "size", "desc", "  Отчёт  ", true);
        assert!(script.contains("cd '/srv/a b' || exit 1;"), "{script}");
        assert!(script.contains("NR > 20 && NR <= 30"), "{script}");
        assert!(script.contains("sort -n -r -t \"$tab\" -k3,3"), "{script}");
        assert!(script.contains("FILER_QUERY='Отчёт'"), "{script}");
        // Локаль обязана быть выбранной явно и с обеих веток: дефолт сервера
        // даёт плавающий порядок, поэтому в скрипте живут и UTF-8 вариант, и
        // запасной C.
        assert!(script.contains("LC_ALL=ru_RU.UTF-8"), "{script}");
        assert!(script.contains("LC_ALL=C"), "{script}");
        assert!(script.contains("export LC_ALL"), "{script}");
        // Скрытые файлы показываются условием на числе, а не подстановкой кода.
        assert!(script.contains("if [ 1 -eq 0 ]; then"), "{script}");
        assert!(
            !script.contains("Выделение превышает безопасный лимит"),
            "страничный режим не обязан лимитировать выделение: {script}"
        );
    }

    #[test]
    fn listing_script_refuses_unnormalised_sort_and_direction() {
        // sort и direction попадают в shell как литералы, поэтому неизвестное
        // значение должно превратиться в известный ключ, а не в команду.
        let script = listing_script("/srv", 0, None, "name; rm -rf /", "desc; reboot", "", false);
        assert!(!script.contains("rm -rf"), "{script}");
        assert!(!script.contains("reboot"), "{script}");
        assert!(script.contains("case \"name:asc\" in"), "{script}");
        assert!(
            script.contains("Выделение превышает безопасный лимит"),
            "{script}"
        );
        assert!(script.contains("if [ 0 -eq 0 ]; then"), "{script}");
    }

    /// Метаданные листинга собираются пакетами: `stat` на каждый файл превращает
    /// большую удалённую папку в минуты ожидания и в ложное подозрение, что
    /// задача зависла. Пакет режет `xargs -0`, потому что `find -exec … {} +` на
    /// macOS обрывает обход на десятках тысяч имён.
    #[test]
    fn listing_script_collects_metadata_in_batches() {
        let script = listing_script("/srv", 0, Some(10), "name", "asc", "", true);
        // Один вызов stat на пакет файлов вместо цикла построчного запуска; каждая
        // ветка диалекта даёт по два прохода — каталоги и остальные объекты.
        assert_eq!(
            script
                .matches(r#"-print0 2>/dev/null | xargs -0 stat -c '%s|%Y|%n' 2>/dev/null"#)
                .count(),
            2,
            "GNU-ветка должна содержать два пакетных прохода: {script}"
        );
        assert_eq!(
            script
                .matches(r#"-print0 2>/dev/null | xargs -0 stat -f '%z|%m|%N' 2>/dev/null"#)
                .count(),
            2,
            "BSD-ветка должна содержать два пакетных прохода: {script}"
        );
        // Ни одного `-exec`: именно эта форма find теряла имена на больших
        // каталогах, причём guard-проход молча возвращал неполный список.
        assert!(!script.contains("-exec "), "{script}");
        assert!(
            script.contains("-print0 | xargs -0 sh -c"),
            "имена файлов тоже обязаны собираться пакетом через xargs: {script}"
        );
        assert!(!script.contains(r#"while IFS= read -r name"#), "{script}");
        assert!(!script.contains(r#"done < "$matches""#), "{script}");
        // Команды развёрнуты текстом, а не собраны в переменную: zsh не разбивает
        // нецитированное раскрытие переменной, и xargs получил бы программу с
        // именем «stat -f %z|%m|%N».
        assert!(!script.contains("stat_cmd="), "{script}");
        // Разделение на каталоги и остальное делает find, а не shell-тест: иначе
        // символическая ссылка на каталог поехала бы в папки.
        assert!(script.contains(r#"-type d ! -type l -print0"#), "{script}");
        assert!(
            script.contains(r#"! \( -type d ! -type l \) -print0"#),
            "{script}"
        );
        // Связывание имён с метаданными и запасная строка для исчезнувшего объекта.
        assert!(
            script.contains(r#"if ($0 in meta) print meta[$0]"#),
            "{script}"
        );
        assert!(
            script.contains(r#"printf "1\t%s\t0\t0\tf\n", $0"#),
            "исчезнувший объект обязан остаться в листинге: {script}"
        );
        assert!(
            script.contains(r#""$meta" "$matches" > "$rows""#),
            "{script}"
        );
        // Пустой meta-файл не должен превратить разбор во второй проход: ветка
        // различается именем файла, а не NR==FNR.
        assert!(script.contains("FILENAME==metafile"), "{script}");
        assert!(!script.contains("NR==FNR"), "{script}");
        // Временный файл метаданных участвует в очистке, иначе на сервере
        // оставался бы мусор после каждой папки.
        assert!(
            script.contains(r#"rm -f "$rows" "$names" "$matches" "$sorted" "$grouped" "$meta""#),
            "{script}"
        );
    }

    /// Граница полезного вывода: профиль сервера печатает в stdout до нашей
    /// команды, и без отметки этот шум сдвигает позиционный разбор.
    #[test]
    fn remote_output_boundary_drops_the_shell_prelude() {
        let script = marked_script("pwd");
        assert!(
            script.starts_with("printf '%s\\n' FILER-OUTPUT-1\n"),
            "отметка не первой строкой: {script}"
        );
        assert!(
            script.ends_with("\npwd"),
            "скрипт испорчен обёрткой: {script}"
        );

        assert_eq!(
            strip_shell_prelude("macmini", "Welcome to Ubuntu\r\nFILER-OUTPUT-1\n/srv/a\n")
                .unwrap(),
            "/srv/a\n"
        );
        // Профиль без перевода строки на конце склеился бы с отметкой — граница
        // ищется по содержимому, а не по началу строки.
        assert_eq!(
            strip_shell_prelude("macmini", " MOTD FILER-OUTPUT-1\x00/srv/a\x00").unwrap(),
            "\x00/srv/a\x00"
        );
        // Первая отметка — граница, вторая уже стала данными: файл вправе
        // называться так же, и принятие её за границу съело бы половину ответа.
        assert_eq!(
            strip_shell_prelude("macmini", "FILER-OUTPUT-1\nFILER-OUTPUT-1\n").unwrap(),
            "FILER-OUTPUT-1\n"
        );
        // Пустой полезный вывод остаётся пустым: так отвечает `ls -A` на пустой
        // папке, и это отсутствие объектов, а не ошибка.
        assert_eq!(
            strip_shell_prelude("macmini", "FILER-OUTPUT-1\n").unwrap(),
            ""
        );
        // Отметки нет значит команда не выполнилась: молчаливая пустая строка
        // здесь означала бы «объектов нет».
        assert!(strip_shell_prelude("macmini", "Connection closed by remote host").is_err());
    }

    #[test]
    fn parses_remote_rows_and_preserves_spaces() {
        let output = "/home/alex\n\x002\x00\n0\tfolder\t0\t1700000001\td\n1\tread me.txt\t12\t1700000000\tf\n";
        let page = parse_listing_page("macmini", output, 0, 2).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.entries.len(), 2);
        assert_eq!(page.entries[0].name, "folder");
        assert_eq!(page.entries[0].path, "macmini:/home/alex/folder");
        assert_eq!(page.entries[1].name, "read me.txt");
        assert_eq!(page.entries[1].path, "macmini:/home/alex/read me.txt");
        assert_eq!(page.entries[1].size, Some(12));
        assert_eq!(page.entries[1].modified, Some(1_700_000_000_000));
    }

    #[test]
    fn ambiguous_remote_listing_is_rejected() {
        let newline_name = "/home/alex\n\x001\x00\n1\tx\n..\t1\t1700000000\tf\n";
        assert!(parse_listing_page("macmini", newline_name, 0, 10).is_err());
        let parent_name = "/home/alex\n\x001\x00\n1\t..\t1\t1700000000\tf\n";
        assert!(parse_listing_page("macmini", parent_name, 0, 10).is_err());
    }

    #[test]
    fn remote_parent_stops_at_root() {
        assert_eq!(parent("macmini:/home/alex"), Some("macmini:/home".into()));
        assert_eq!(parent("macmini:/home"), Some("macmini:/".into()));
        assert_eq!(parent("macmini:/"), None);
        assert_eq!(parent("macmini:"), None);
        assert_eq!(parent(r"C:\Users\a"), None);
    }

    #[test]
    fn remote_path_helpers_cover_root_and_nested_paths() {
        assert_eq!(join_remote("/", "a.txt"), "/a.txt");
        assert_eq!(join_remote("/tmp/out/", "a.txt"), "/tmp/out/a.txt");
        assert!(remote_inside("/tmp/src", "/tmp/src/out"));
        assert!(remote_inside("/", "/tmp/out"));
        assert!(!remote_inside("/tmp/src", "/tmp/other"));
    }

    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_listing_runs_on_the_test_machine() {
        use std::process::Command;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let quoted = crate::sync::sh_quote(&path);
        let file = crate::sync::sh_quote(&format!("{path}/read me.txt"));
        let deep = crate::sync::sh_quote(&format!("{path}/sub/deep.txt"));
        let hidden = crate::sync::sh_quote(&format!("{path}/.hidden"));
        let cyrillic = crate::sync::sh_quote(&format!("{path}/Привет.txt"));
        // Файл с именем равным отметке вывода: граница полезного ответа ищется по
        // первому вхождению, поэтому данные не должны быть приняты за шум профиля.
        let marker_file = crate::sync::sh_quote(&format!("{path}/{OUTPUT_MARKER}"));
        shell(&format!(
            "rm -rf {quoted} && mkdir -p {quoted}/sub && printf x > {file} && printf y > {deep} && i=1; while [ \"$i\" -le 25 ]; do printf x > {quoted}/file-$i.txt; i=$((i+1)); done && printf h > {hidden} && printf x > {cyrillic} && printf m > {marker_file}"
        ));

        let first = list(&target, 0, 10, "name", "asc", "", false).unwrap();
        assert_eq!(first.total, 29);
        assert_eq!(first.entries.len(), 10);
        assert_eq!(first.entries[0].name, "sub");
        let second = list(&target, 10, 10, "name", "asc", "", false).unwrap();
        assert_eq!(second.total, 29);
        assert_eq!(second.entries.len(), 10);
        assert!(first
            .entries
            .iter()
            .all(|entry| !second.entries.iter().any(|other| other.path == entry.path)));
        let filtered = list(&target, 0, 10, "name", "asc", "file-2", false).unwrap();
        assert_eq!(filtered.total, 7);
        assert!(filtered
            .entries
            .iter()
            .all(|entry| entry.name.contains("file-2")));
        let cyrillic_match = list(&target, 0, 10, "name", "asc", "привет", false).unwrap();
        assert_eq!(cyrillic_match.total, 1);
        assert_eq!(cyrillic_match.entries[0].name, "Привет.txt");
        let with_hidden = list(&target, 0, 50, "name", "asc", "", true).unwrap();
        assert_eq!(with_hidden.total, 30);
        assert!(with_hidden
            .entries
            .iter()
            .any(|entry| entry.name == ".hidden"));
        assert!(with_hidden
            .entries
            .iter()
            .any(|entry| entry.name == "read me.txt"));
        // Отметка в теле ответа не съедает данные: файл с таким именем остаётся
        // видимым ровно один раз, а разбор не обрезает листинг по его строке.
        assert_eq!(
            with_hidden
                .entries
                .iter()
                .filter(|entry| entry.name == OUTPUT_MARKER)
                .count(),
            1
        );
        let all = list_all(&target, "", true).unwrap();
        assert_eq!(all.len(), 30);
        assert!(all.iter().any(|entry| entry.name == OUTPUT_MARKER));
        let capacity = find_remote_capacity(&[target.clone()], &target, false).unwrap();
        assert!(capacity.required_bytes.unwrap() > 0);
        assert!(capacity.available_bytes.is_some());
        shell(&format!(
            "bad=$(printf 'bad\\nname'); printf x > {quoted}/$bad"
        ));
        assert!(list(&target, 0, 10, "name", "asc", "", false).is_err());
        assert!(home(&host).unwrap().starts_with('/'));
        let expected_parent = Path::new(&path)
            .parent()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(parent(&target), Some(format!("{host}:{expected_parent}")));
        shell(&format!("rm -rf {quoted}"));
    }

    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_large_page_is_bounded() {
        use std::process::Command;
        use std::time::Instant;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let quoted = crate::sync::sh_quote(&path);
        // Кроме 1000 файлов в песочнице есть каталог, символическая ссылка на файл
        // и скрытый объект: пакетный сбор метаданных обязан сохранять прежнее
        // разделение «каталог / всё остальное», включая ссылку на каталог.
        shell(&format!(
            "rm -rf {quoted} && mkdir -p {quoted}/sub && i=1; while [ \"$i\" -le 1000 ]; do name=$(printf '%04d' \"$i\"); printf x > {quoted}/file-$name.txt; i=$((i+1)); done && ln -s file-0001.txt {quoted}/link-to-file && ln -s sub {quoted}/link-to-sub && printf h > {quoted}/.hidden"
        ));

        let started = Instant::now();
        let page = list(&target, 0, 25, "name", "asc", "", false).unwrap();
        let elapsed = started.elapsed();
        assert_eq!(page.total, 1003);
        assert_eq!(page.entries.len(), 25);
        assert_eq!(page.entries[0].name, "sub");
        assert!(page.entries[0].is_dir);
        assert_eq!(page.entries[1].name, "file-0001.txt");
        assert_eq!(page.entries[24].name, "file-0024.txt");
        // Порог по замерам: пакетный stat на этой же машине даёт сотые доли
        // секунды, запуск stat на каждый файл — около 2.9 с. 1.5 с оставляют запас
        // на живой sshd, но не пропускают возврат к циклу.
        assert!(
            elapsed.as_millis() < 1500,
            "страница из 1000+ объектов собралась за {elapsed:?}"
        );
        eprintln!("remote page: 1003 objects, 25 rows, {elapsed:?}");
        let search_started = Instant::now();
        let filtered = list(&target, 0, 25, "name", "asc", "file-0999", false).unwrap();
        let search_elapsed = search_started.elapsed();
        assert_eq!(filtered.total, 1);
        assert_eq!(filtered.entries[0].name, "file-0999.txt");
        assert!(
            search_elapsed.as_millis() < 1500,
            "фильтр по 1000+ объектам занял {search_elapsed:?}"
        );
        eprintln!("remote filtered page: 1003 objects, 1 match, {search_elapsed:?}");
        // Ссылки не становятся каталогами, даже когда указывают на каталог.
        let links = list(&target, 0, 25, "name", "asc", "link-to", false).unwrap();
        assert_eq!(links.total, 2);
        assert!(
            links
                .entries
                .iter()
                .all(|entry| !entry.is_dir && entry.name.starts_with("link-to")),
            "{:?}",
            links.entries.iter().map(|e| &e.name).collect::<Vec<_>>()
        );
        shell(&format!("rm -rf {quoted}"));
    }

    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_copy_runs_between_local_sandbox_and_mac() {
        use std::process::Command;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let run_copy = |use_rsync: bool, task: crate::platform::Task| {
            let commands = if use_rsync {
                crate::sync::remote_copy_commands(&task).unwrap()
            } else {
                crate::sync::remote_copy_commands_with(&task, false).unwrap()
            };
            assert!(run_commands(commands), "{task:?}");
        };

        let root = crate::test_sandbox("remote-copy-local");
        let _ = fs::remove_dir_all(&root);
        let upload = root.join("upload.txt");
        let download_dir = root.join("download");
        fs::create_dir_all(&download_dir).unwrap();
        fs::write(&upload, b"local-data").unwrap();
        let quoted = crate::sync::sh_quote(&path);
        shell(&format!("rm -rf {quoted} && mkdir -p {quoted}"));

        let upload_task = crate::platform::Task::Copy {
            sources: vec![upload.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: false,
        };
        let preflight =
            find_remote_transfer(&[upload.to_string_lossy().into_owned()], &target, false).unwrap();
        assert!(preflight.conflicts.is_empty());
        run_copy(true, upload_task);
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/upload.txt"))
                )
            )
            .unwrap()
            .trim(),
            "local-data"
        );
        let conflict =
            find_remote_transfer(&[upload.to_string_lossy().into_owned()], &target, false).unwrap();
        assert_eq!(conflict.conflicts.len(), 1);
        fs::write(&upload, b"changed").unwrap();
        let conflict_commands = crate::sync::remote_copy_commands(&crate::platform::Task::Copy {
            sources: vec![upload.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: false,
        })
        .unwrap();
        assert!(!run_commands(conflict_commands));
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/upload.txt"))
                ),
            )
            .unwrap()
            .trim(),
            "local-data"
        );
        let fallback_conflict = crate::platform::Task::Copy {
            sources: vec![upload.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: false,
        };
        let fallback_commands =
            crate::sync::remote_copy_commands_with(&fallback_conflict, false).unwrap();
        assert!(!run_commands(fallback_commands));
        assert!(upload.exists());

        let remote_file = format!("{path}/remote.txt");
        shell(&format!(
            "printf remote-data > {}",
            crate::sync::sh_quote(&remote_file)
        ));
        let download_task = crate::platform::Task::Copy {
            sources: vec![format!("{host}:{remote_file}")],
            destination: download_dir.to_string_lossy().into_owned(),
            overwrite: false,
        };
        run_copy(true, download_task);
        assert_eq!(
            fs::read(download_dir.join("remote.txt")).unwrap(),
            b"remote-data"
        );

        let tree = root.join("tree");
        fs::create_dir_all(tree.join("nested")).unwrap();
        fs::write(tree.join("nested/local.txt"), b"tree-local").unwrap();
        run_copy(
            true,
            crate::platform::Task::Copy {
                sources: vec![tree.to_string_lossy().into_owned()],
                destination: target.clone(),
                overwrite: false,
            },
        );
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/tree/nested/local.txt"))
                ),
            )
            .unwrap()
            .trim(),
            "tree-local"
        );
        let remote_tree = format!("{path}/remote-tree");
        let remote_tree_quoted = crate::sync::sh_quote(&remote_tree);
        shell(&format!(
            "mkdir -p {remote_tree_quoted} && printf tree-remote > {remote_tree_quoted}/deep.txt"
        ));
        run_copy(
            true,
            crate::platform::Task::Copy {
                sources: vec![format!("{host}:{remote_tree}")],
                destination: download_dir.to_string_lossy().into_owned(),
                overwrite: false,
            },
        );
        assert_eq!(
            fs::read(download_dir.join("remote-tree/deep.txt")).unwrap(),
            b"tree-remote"
        );

        shell(&format!("rm -rf {quoted}"));
        fs::remove_dir_all(&root).unwrap();
    }

    /// Копирование между двумя SSH-панелями: локальный scp пропускает данные
    /// через себя, и ни один из серверов чужого пути не видит. Оба адреса — один и
    /// хост: известного ключа второго сервера в тестовом контуре нет, а поведение
    /// от разных имён машин не зависит.
    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_to_remote_copy_lands_on_the_second_panel() {
        use std::process::Command;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let quoted = crate::sync::sh_quote(&path);
        shell(&format!(
            "rm -rf {quoted} && mkdir -p {quoted}/from {quoted}/to && printf relay > {quoted}/from/a.txt"
        ));

        let task = crate::platform::Task::Copy {
            sources: vec![format!("{host}:{path}/from/a.txt")],
            destination: format!("{host}:{path}/to"),
            overwrite: false,
        };
        let commands = crate::sync::remote_copy_commands_with(&task, false).unwrap();
        assert!(
            commands
                .iter()
                .any(|command| command.program == "scp" && command.args.len() == 5),
            "scp должен получать два удалённых адреса: {commands:?}"
        );
        assert!(run_commands(commands), "{task:?}");
        let read = |relative: &str| {
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/{relative}"))
                ),
            )
            .unwrap()
        };
        assert_eq!(read("to/a.txt").trim(), "relay");
        assert_eq!(
            read("from/a.txt").trim(),
            "relay",
            "копирование не должно трогать источник"
        );
        let leftovers =
            ssh_output(&host, &format!("find {quoted} -name '.filer-*' -print")).unwrap();
        assert!(
            leftovers.trim().is_empty(),
            "межсерверная передача оставила временные файлы: {leftovers}"
        );

        shell(&format!("rm -rf {quoted}"));
    }

    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_move_runs_between_local_sandbox_and_mac() {
        use std::process::Command;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let run_task = |task: crate::platform::Task| {
            assert!(run_commands(crate::platform::plan(&task)), "{task:?}");
        };

        let root = crate::test_sandbox("remote-move-local");
        let _ = fs::remove_dir_all(&root);
        let upload = root.join("upload.txt");
        let download_dir = root.join("download");
        fs::create_dir_all(&download_dir).unwrap();
        fs::write(&upload, b"move-local").unwrap();
        let quoted = crate::sync::sh_quote(&path);
        shell(&format!("rm -rf {quoted} && mkdir -p {quoted}"));

        run_task(crate::platform::Task::Move {
            sources: vec![upload.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: false,
        });
        assert!(!upload.exists());
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "cat {}",
                    crate::sync::sh_quote(&format!("{path}/upload.txt"))
                ),
            )
            .unwrap()
            .trim(),
            "move-local"
        );

        let merge_source = root.join("merge-src");
        fs::create_dir_all(merge_source.join("sub")).unwrap();
        fs::write(merge_source.join("sub/shared.txt"), b"source").unwrap();
        fs::write(merge_source.join("new.txt"), b"new").unwrap();
        let merge_target = format!("{path}/merge-src");
        let merge_quoted = crate::sync::sh_quote(&merge_target);
        shell(&format!(
            "mkdir -p {merge_quoted}/sub && printf target > {merge_quoted}/sub/shared.txt && printf existing > {merge_quoted}/existing.txt"
        ));
        run_task(crate::platform::Task::Move {
            sources: vec![merge_source.to_string_lossy().into_owned()],
            destination: target.clone(),
            overwrite: true,
        });
        assert!(!merge_source.exists());
        assert_eq!(
            ssh_output(&host, &format!("cat {merge_quoted}/sub/shared.txt"))
                .unwrap()
                .trim(),
            "source"
        );
        assert_eq!(
            ssh_output(&host, &format!("cat {merge_quoted}/existing.txt"))
                .unwrap()
                .trim(),
            "existing"
        );
        assert_eq!(
            ssh_output(&host, &format!("cat {merge_quoted}/new.txt"))
                .unwrap()
                .trim(),
            "new"
        );

        let remote_file = format!("{path}/remote.txt");
        shell(&format!(
            "printf move-remote > {}",
            crate::sync::sh_quote(&remote_file)
        ));
        run_task(crate::platform::Task::Move {
            sources: vec![format!("{host}:{remote_file}")],
            destination: download_dir.to_string_lossy().into_owned(),
            overwrite: false,
        });
        assert_eq!(
            fs::read(download_dir.join("remote.txt")).unwrap(),
            b"move-remote"
        );
        assert_eq!(
            ssh_output(
                &host,
                &format!(
                    "if [ -e {} ]; then echo yes; fi",
                    crate::sync::sh_quote(&remote_file)
                ),
            )
            .unwrap()
            .trim(),
            ""
        );

        shell(&format!("rm -rf {quoted}"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    #[ignore = "нужен ssh-доступ к тестовой машине macOS"]
    fn remote_file_commands_run_on_the_test_machine() {
        use std::process::Command;

        let Some(target) = std::env::var("FILER_MAC_SSH")
            .ok()
            .filter(|value| value.contains(':'))
        else {
            panic!("не задан FILER_MAC_SSH в виде host:/path");
        };
        let Endpoint::Remote { host, path } = Endpoint::parse(&target) else {
            panic!("FILER_MAC_SSH должен быть host:/path");
        };
        let shell = |script: &str| {
            let output = Command::new("ssh").arg(&host).arg(script).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let run = |task: Task| {
            for command in plan_task(&task).unwrap() {
                let output = Command::new(command.program)
                    .args(command.args)
                    .output()
                    .unwrap();
                if !output.status.success() {
                    return false;
                }
            }
            true
        };
        let quoted = crate::sync::sh_quote(&path);
        shell(&format!("rm -rf {quoted} && mkdir -p {quoted}"));

        let directory = format!("{host}:{path}/folder");
        assert!(!find_remote_create(&directory, true).unwrap().exists);
        assert!(run(Task::Mkdir {
            path: directory.clone()
        }));
        assert!(!run(Task::Mkdir {
            path: directory.clone()
        }));

        let file = format!("{host}:{path}/a.txt");
        assert!(run(Task::Touch {
            path: file.clone(),
            update_existing: false,
        }));
        shell(&format!(
            "printf keep > {}",
            crate::sync::sh_quote(&format!("{path}/a.txt"))
        ));
        assert!(!run(Task::Touch {
            path: file.clone(),
            update_existing: false,
        }));
        assert_eq!(
            ssh_output(
                &host,
                &format!("cat {}", crate::sync::sh_quote(&format!("{path}/a.txt")))
            )
            .unwrap()
            .trim(),
            "keep"
        );
        assert!(run(Task::Touch {
            path: file.clone(),
            update_existing: true,
        }));

        let renamed = format!("{host}:{path}/b.txt");
        assert!(run(Task::Rename {
            from: file.clone(),
            to: renamed.clone(),
            overwrite: false,
        }));
        shell(&format!(
            "printf target > {}",
            crate::sync::sh_quote(&format!("{path}/c.txt"))
        ));
        assert!(!run(Task::Rename {
            from: renamed.clone(),
            to: format!("{host}:{path}/c.txt"),
            overwrite: false,
        }));
        // Неудачная публикация не имеет права трогать источник: trap в скрипте
        // удалённой публикации когда-то делал rm -rf "$from" без различения
        // staging и пользовательского файла.
        assert_eq!(
            ssh_output(
                &host,
                &format!("cat {}", crate::sync::sh_quote(&format!("{path}/b.txt")))
            )
            .unwrap()
            .trim(),
            "keep"
        );
        assert!(run(Task::Rename {
            from: renamed.clone(),
            to: format!("{host}:{path}/c.txt"),
            overwrite: true,
        }));
        assert_eq!(
            ssh_output(
                &host,
                &format!("cat {}", crate::sync::sh_quote(&format!("{path}/c.txt")))
            )
            .unwrap()
            .trim(),
            "keep"
        );
        assert!(run(Task::Delete {
            paths: vec![format!("{host}:{path}/c.txt")],
            permanent: true,
        }));
        assert!(ssh_output(
            &host,
            &format!(
                "if [ -e {} ]; then echo yes; fi",
                crate::sync::sh_quote(&format!("{path}/c.txt"))
            ),
        )
        .unwrap()
        .trim()
        .is_empty());

        // Переименование каталога поверх существующего каталога обязано
        // объединить содержимое с приоритетом источника. Прежний `mv -f`
        // положил бы источник внутрь как dst_dir/src_dir и вернул код 0.
        let remote = |rel: &str| crate::sync::sh_quote(&format!("{path}/{rel}"));
        shell(&format!(
            "mkdir -p {src} {dst} && printf from-src > {src}/shared && printf from-src > {src}/new \
             && printf from-dst > {dst}/shared && printf from-dst > {dst}/old",
            src = remote("src_dir"),
            dst = remote("dst_dir"),
        ));
        assert!(run(Task::Rename {
            from: format!("{host}:{path}/src_dir"),
            to: format!("{host}:{path}/dst_dir"),
            overwrite: true,
        }));
        assert_eq!(
            ssh_output(&host, &format!("cat {}", remote("dst_dir/shared")))
                .unwrap()
                .trim(),
            "from-src"
        );
        assert_eq!(
            ssh_output(&host, &format!("cat {}", remote("dst_dir/old")))
                .unwrap()
                .trim(),
            "from-dst"
        );
        assert_eq!(
            ssh_output(&host, &format!("cat {}", remote("dst_dir/new")))
                .unwrap()
                .trim(),
            "from-src"
        );
        // Источник поглощён целью: ни самого каталога, ни вложенности остаться не должно.
        assert!(ssh_output(
            &host,
            &format!(
                "if [ -e {} ] || [ -e {} ]; then echo yes; fi",
                remote("src_dir"),
                remote("dst_dir/src_dir")
            ),
        )
        .unwrap()
        .trim()
        .is_empty());

        shell(&format!("rm -rf {quoted}"));
    }
}
