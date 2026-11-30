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

pub fn run(request: &PublishRequest) -> Result<(), String> {
    let metadata = fs::symlink_metadata(&request.from)
        .map_err(|error| format!("{}: {error}", request.from.display()))?;
    if metadata.is_dir() {
        publish_directory(request)
    } else {
        publish_file(request)
    }
}

fn publish_file(request: &PublishRequest) -> Result<(), String> {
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
            return Ok(());
        }
        #[cfg(windows)]
        {
            move_file_ex(&request.from, &request.to, false)?;
            return Ok(());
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
    Ok(())
}

fn publish_directory(request: &PublishRequest) -> Result<(), String> {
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
            return Ok(());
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
            return Ok(());
        }
    }
    fs::rename(&request.from, &request.to).map_err(|error| {
        format!(
            "{}: не удалось атомарно переместить каталог: {error}",
            request.to.display()
        )
    })?;
    Ok(())
}

fn merge_directory(request: &PublishRequest) -> Result<(), String> {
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
        let _ = fs::rename(&backup, &request.to);
        return Err(format!(
            "{}: не удалось разместить новый каталог: {error}",
            request.to.display()
        ));
    }
    if let Err(error) = merge_without_overwrite(&backup, &request.to) {
        let _ = fs::rename(&request.to, &request.from);
        let _ = fs::rename(&backup, &request.to);
        return Err(format!(
            "{}: объединение отменено: {error}",
            request.to.display()
        ));
    }
    fs::remove_dir_all(&backup).map_err(|error| {
        format!(
            "{}: не удалось убрать резервную копию: {error}",
            backup.display()
        )
    })
}

fn merge_without_overwrite(
    backup: &std::path::Path,
    target: &std::path::Path,
) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::process::Command;
        let output = Command::new("cp")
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
        use std::process::Command;
        let status = Command::new("Robocopy.exe")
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
    let to = HSTRING::from(to.as_os_str());
    let flags = if replace {
        MOVEFILE_WRITE_THROUGH | MOVEFILE_REPLACE_EXISTING
    } else {
        MOVEFILE_WRITE_THROUGH
    };
    // SAFETY: оба пути остаются живыми до завершения вызова, флаги не выводят
    // строку за пределы файловой системы.
    unsafe { MoveFileExW(&from, &to, flags) }
        .map_err(|error| format!("{}: атомарный перенос не выполнен: {error}", to.display()))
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
}
