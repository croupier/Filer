//! Атомарная публикация временного объекта без скрытой перезаписи.

use std::fs;
use std::path::PathBuf;

pub const PUBLISH_FLAG: &str = "--internal-publish";

#[derive(Debug, Clone)]
pub struct PublishRequest {
    pub from: PathBuf,
    pub to: PathBuf,
    pub overwrite: bool,
}

pub fn parse_args() -> Option<Result<PublishRequest, String>> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new(PUBLISH_FLAG)) {
        return None;
    }
    let (Some(from), Some(to), Some(overwrite)) = (args.next(), args.next(), args.next()) else {
        return Some(Err(
            "Использование: --internal-publish <источник> <цель> <overwrite>".into(),
        ));
    };
    if args.next().is_some() {
        return Some(Err("Лишние аргументы --internal-publish".into()));
    }
    let Some(overwrite) = overwrite.to_str() else {
        return Some(Err("Флаг перезаписи должен быть true или false".into()));
    };
    let overwrite = match overwrite {
        "true" => true,
        "false" => false,
        _ => return Some(Err("Флаг перезаписи должен быть true или false".into())),
    };
    Some(Ok(PublishRequest {
        from: PathBuf::from(from),
        to: PathBuf::from(to),
        overwrite,
    }))
}

/// Публикует временный объект. `Ok` означает, что цель заняла нужное состояние;
/// список в `Ok` — предупреждения об оставшихся временных объектах. Их видно в
/// журнале задачи, но операцию они не переводят в ошибку.
pub fn run(request: &PublishRequest) -> Result<Vec<String>, String> {
    let metadata = fs::symlink_metadata(&request.from)
        .map_err(|error| format!("{}: {error}", request.from.display()))?;
    if metadata.is_dir() {
        publish_directory(request)
    } else {
        publish_file(request)
    }
}

fn publish_file(request: &PublishRequest) -> Result<Vec<String>, String> {
    if !request.overwrite {
        #[cfg(unix)]
        {
            fs::hard_link(&request.from, &request.to).map_err(|error| {
                format!(
                    "{}: цель уже существует или недоступна: {error}",
                    request.to.display()
                )
            })?;
            fs::remove_file(&request.from).map_err(|error| {
                format!(
                    "{}: не удалось убрать временный файл: {error}",
                    request.from.display()
                )
            })?;
            return Ok(Vec::new());
        }
        #[cfg(windows)]
        {
            move_file_ex(&request.from, &request.to, false)?;
            return Ok(Vec::new());
        }
    }
    #[cfg(windows)]
    {
        move_file_ex(&request.from, &request.to, true)?;
    }
    #[cfg(not(windows))]
    {
        fs::rename(&request.from, &request.to).map_err(|error| {
            format!(
                "{}: не удалось атомарно заменить цель: {error}",
                request.to.display()
            )
        })?;
    }
    Ok(Vec::new())
}

fn publish_directory(request: &PublishRequest) -> Result<Vec<String>, String> {
    if request.overwrite {
        match fs::symlink_metadata(&request.to) {
            Ok(metadata) if metadata.is_dir() => return merge_directory(request),
            Ok(_) => {
                return Err("Цель существует и не является каталогом; операция остановлена.".into())
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("{}: {error}", request.to.display())),
        }
    } else {
        #[cfg(windows)]
        {
            move_file_ex(&request.from, &request.to, false)?;
            return Ok(Vec::new());
        }
        #[cfg(unix)]
        {
            fs::create_dir(&request.to).map_err(|error| {
                format!(
                    "{}: цель уже существует или недоступна: {error}",
                    request.to.display()
                )
            })?;
            if let Err(error) = fs::rename(&request.from, &request.to) {
                let _ = fs::remove_dir(&request.to);
                return Err(format!(
                    "{}: не удалось опубликовать каталог: {error}",
                    request.to.display()
                ));
            }
            return Ok(Vec::new());
        }
    }
    fs::rename(&request.from, &request.to).map_err(|error| {
        format!(
            "{}: не удалось атомарно переместить каталог: {error}",
            request.to.display()
        )
    })?;
    Ok(Vec::new())
}

fn merge_directory(request: &PublishRequest) -> Result<Vec<String>, String> {
    let parent = request
        .to
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."));
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let backup = parent.join(format!(
        ".filer-merge-backup-{}-{nonce}",
        std::process::id()
    ));
    fs::rename(&request.to, &backup).map_err(|error| {
        format!(
            "{}: не удалось сохранить резервную копию: {error}",
            request.to.display()
        )
    })?;
    if let Err(error) = fs::rename(&request.from, &request.to) {
        // Откат обязан сообщить, где осталась исходная цель: без этого
        // пользователь видит пустой путь и теряет данные молча.
        return Err(match fs::rename(&backup, &request.to) {
            Ok(()) => format!(
                "{}: не удалось разместить новый каталог: {error}",
                request.to.display()
            ),
            Err(restore) => format!(
                "{}: не удалось разместить новый каталог: {error}; откат тоже неудачен ({restore}), исходная цель сохранена в {}",
                request.to.display(),
                backup.display()
            ),
        });
    }
    if let Err(error) = merge_without_overwrite(&backup, &request.to) {
        // Новый каталог уже на месте, поэтому откат двухстадийный: сначала
        // увести публикацию, затем вернуть цель из резервной копии.
        let moved_back = fs::rename(&request.to, &request.from);
        return Err(match fs::rename(&backup, &request.to) {
            Ok(()) => format!(
                "{}: объединение отменено: {error}",
                request.to.display()
            ),
            Err(restore) => format!(
                "{}: объединение отменено: {error}; возврат цели неудачен ({restore}), исходное содержимое лежит в {}",
                request.to.display(),
                backup.display()
            ),
        })
        .or_else(|message| match moved_back {
            Ok(()) => Err(message),
            Err(rollback) => Err(format!(
                "{message}; новый каталог не возвращён во временный путь ({rollback}) и остался в {}",
                request.to.display()
            )),
        });
    }
    // Публикация уже успешна: неубранная резервная копия — мусор, а не потеря
    // данных, поэтому возвращаем предупреждение вместо ошибки.
    match fs::remove_dir_all(&backup) {
        Ok(()) => Ok(Vec::new()),
        Err(error) => Ok(vec![format!(
            "Публикация выполнена, но резервная копия осталась: {} ({error}) — удалите её вручную",
            backup.display()
        )]),
    }
}

fn merge_without_overwrite(
    backup: &std::path::Path,
    target: &std::path::Path,
) -> Result<(), String> {
    #[cfg(unix)]
    {
        use crate::platform::quiet_command;
        let output = quiet_command("cp")
            .args(["-a", "-n", "--"])
            .arg(backup.join("."))
            .arg(target)
            .output()
            .map_err(|error| format!("cp: {error}"))?;
        let stderr = String::from_utf8_lossy(&output.stderr);
        if output.status.success() || (output.status.code() == Some(1) && stderr.trim().is_empty())
        {
            return Ok(());
        }
        return Err(format!(
            "cp завершился с кодом {}: {}",
            output.status.code().unwrap_or(-1),
            stderr.trim()
        ));
    }
    #[cfg(windows)]
    {
        use crate::platform::quiet_command;
        let status = quiet_command("Robocopy.exe")
            .args([
                backup.to_string_lossy().as_ref(),
                target.to_string_lossy().as_ref(),
                // /XC нужен для файлов с одинаковой датой и разным размером:
                // без него резервная копия цели могла бы вернуть старое содержимое
                // поверх уже опубликованного файла источника.
                "/E",
                "/XC",
                "/XX",
                "/XO",
                "/XN",
                "/R:1",
                "/W:1",
                "/NFL",
                "/NDL",
                "/NP",
                "/NJH",
            ])
            .status()
            .map_err(|error| format!("Robocopy: {error}"))?;
        if matches!(status.code(), Some(0..=3)) {
            return Ok(());
        }
        return Err(format!(
            "Robocopy завершился с кодом {}",
            status.code().unwrap_or(-1)
        ));
    }
}

#[cfg(windows)]
fn move_file_ex(from: &std::path::Path, to: &std::path::Path, replace: bool) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let from = HSTRING::from(from.as_os_str());
    // Исходный путь нужен и в тексте ошибки: у HSTRING нет display().
    let target = to.to_path_buf();
    let to = HSTRING::from(to.as_os_str());
    let flags = if replace {
        MOVEFILE_WRITE_THROUGH | MOVEFILE_REPLACE_EXISTING
    } else {
        MOVEFILE_WRITE_THROUGH
    };
    // SAFETY: оба пути остаются живыми до завершения вызова, флаги не выводят
    // строку за пределы файловой системы.
    unsafe { MoveFileExW(&from, &to, flags) }
        .map_err(|error| {
            format!(
                "{}: атомарный перенос не выполнен: {error}",
                target.display()
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root(tag: &str) -> PathBuf {
        crate::test_sandbox(tag)
    }

    /// Выставляет обоим файлам одну и ту же мету времени.
    ///
    /// Нужен, чтобы проверить «изменённый» файл: у Robocopy такие пары имеют
    /// одинаковую дату и разный размер, и без /XC резервная копия цели
    /// перетёрла бы только что опубликованное содержимое источника.
    fn set_mtime(path: &std::path::Path, when: std::time::SystemTime) {
        let file = fs::OpenOptions::new().write(true).open(path).unwrap();
        file.set_modified(when).unwrap();
    }

    #[test]
    fn publishes_file_without_replacing_existing_target() {
        let root = root("publish-file");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let from = root.join("stage.txt");
        let to = root.join("target.txt");
        fs::write(&from, b"new").unwrap();
        run(&PublishRequest {
            from: from.clone(),
            to: to.clone(),
            overwrite: false,
        })
        .unwrap();
        assert!(!from.exists());
        assert_eq!(fs::read(&to).unwrap(), b"new");

        fs::write(&from, b"other").unwrap();
        fs::write(&to, b"keep").unwrap();
        assert!(run(&PublishRequest {
            from: from.clone(),
            to: to.clone(),
            overwrite: false
        })
        .is_err());
        assert!(from.exists());
        assert_eq!(fs::read(to).unwrap(), b"keep");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn publishes_directory_and_replaces_only_files() {
        let root = root("publish-dir");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("stage/sub")).unwrap();
        fs::write(root.join("stage/sub/a.txt"), b"a").unwrap();
        let from = root.join("stage");
        let to = root.join("target");
        run(&PublishRequest {
            from,
            to: to.clone(),
            overwrite: false,
        })
        .unwrap();
        assert_eq!(fs::read(to.join("sub/a.txt")).unwrap(), b"a");

        let file_from = root.join("next.txt");
        let file_to = root.join("target.txt");
        fs::write(&file_from, b"new").unwrap();
        fs::write(&file_to, b"old").unwrap();
        run(&PublishRequest {
            from: file_from,
            to: file_to,
            overwrite: true,
        })
        .unwrap();
        assert_eq!(fs::read(root.join("target.txt")).unwrap(), b"new");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn merges_directory_with_source_winning_and_keeps_existing_files() {
        let root = root("publish-merge");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("stage/sub")).unwrap();
        fs::create_dir_all(root.join("target/sub")).unwrap();
        fs::write(root.join("stage/sub/shared.txt"), b"new").unwrap();
        fs::write(root.join("stage/new.txt"), b"new-only").unwrap();
        fs::write(root.join("target/sub/shared.txt"), b"old").unwrap();
        fs::write(root.join("target/existing.txt"), b"existing").unwrap();
        run(&PublishRequest {
            from: root.join("stage"),
            to: root.join("target"),
            overwrite: true,
        })
        .unwrap();
        assert_eq!(
            fs::read(root.join("target/sub/shared.txt")).unwrap(),
            b"new"
        );
        assert_eq!(
            fs::read(root.join("target/existing.txt")).unwrap(),
            b"existing"
        );
        assert_eq!(fs::read(root.join("target/new.txt")).unwrap(), b"new-only");
        assert!(!root.join("stage").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn merge_keeps_source_content_when_only_size_changed_under_same_time() {
        let root = root("publish-merge-changed");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("stage")).unwrap();
        fs::create_dir_all(root.join("target")).unwrap();
        let source = root.join("stage/shared.txt");
        let existing = root.join("target/shared.txt");
        fs::write(&source, b"new-content").unwrap();
        fs::write(&existing, b"old").unwrap();
        let same_time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        set_mtime(&source, same_time);
        set_mtime(&existing, same_time);
        run(&PublishRequest {
            from: root.join("stage"),
            to: root.join("target"),
            overwrite: true,
        })
        .unwrap();
        assert_eq!(
            fs::read(root.join("target/shared.txt")).unwrap(),
            b"new-content"
        );
        fs::remove_dir_all(root).unwrap();
    }

    /// Пути всех резервных копий, оставшихся рядом с целью объединения.
    #[cfg(unix)]
    fn merge_backups(root: &std::path::Path) -> Vec<PathBuf> {
        let mut leftovers = Vec::new();
        for entry in fs::read_dir(root).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            if name.starts_with(".filer-merge-backup-") {
                leftovers.push(path);
            }
        }
        leftovers
    }

    #[cfg(unix)]
    #[test]
    fn merge_reports_leftover_backup_instead_of_cancelling_publication() {
        use std::os::unix::fs::PermissionsExt;

        let root = root("publish-merge-backup");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("stage")).unwrap();
        fs::create_dir_all(root.join("target")).unwrap();
        fs::write(root.join("stage/shared.txt"), b"new").unwrap();
        fs::write(root.join("target/extra.txt"), b"extra").unwrap();
        let published = run(&PublishRequest {
            from: root.join("stage"),
            to: root.join("target"),
            overwrite: true,
        })
        .unwrap();
        // В нормальном режиме резервная копия не должна оставаться вообще.
        assert!(published.is_empty());
        assert!(merge_backups(&root).is_empty());

        // Второй прогон: целевой каталог сделаем недоступным для удаления после
        // того как публикация уже состоялась. Раньше это выглядело как отмена
        // операции, хотя данные были на месте.
        let backup_holder = root.join("target");
        fs::set_permissions(&backup_holder, fs::Permissions::from_mode(0o500)).unwrap();
        fs::create_dir_all(root.join("stage")).unwrap();
        fs::write(root.join("stage/next.txt"), b"next").unwrap();
        let result = run(&PublishRequest {
            from: root.join("stage"),
            to: backup_holder.clone(),
            overwrite: true,
        });
        // Снимаем ограничение до проверок: иначе снятие песочницы упало бы на
        // самой очистке, а не на проверяемом поведении.
        fs::set_permissions(&backup_holder, fs::Permissions::from_mode(0o700)).unwrap();
        let warnings = result.unwrap();
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("Публикация выполнена"));
        assert_eq!(fs::read(backup_holder.join("shared.txt")).unwrap(), b"new");
        assert_eq!(fs::read(backup_holder.join("next.txt")).unwrap(), b"next");
        assert_eq!(merge_backups(&root).len(), 1);
        // Снятая песочница не должна падать на оставленной копии: возвращаем
        // ей права и только потом удаляем.
        for leftover in merge_backups(&root) {
            fs::set_permissions(&leftover, fs::Permissions::from_mode(0o700)).unwrap();
        }
        fs::remove_dir_all(root).unwrap();
    }
}
