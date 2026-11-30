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
        return Some(Err("Использование: --internal-publish <источник> <цель> <overwrite>".into()));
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
            fs::hard_link(&request.from, &request.to)
                .map_err(|error| format!("{}: цель уже существует или недоступна: {error}", request.to.display()))?;
            fs::remove_file(&request.from)
                .map_err(|error| format!("{}: не удалось убрать временный файл: {error}", request.from.display()))?;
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
        fs::rename(&request.from, &request.to)
            .map_err(|error| format!("{}: не удалось атомарно заменить цель: {error}", request.to.display()))?;
    }
    Ok(())
}

fn publish_directory(request: &PublishRequest) -> Result<(), String> {
    if request.overwrite && fs::symlink_metadata(&request.to).is_ok() {
        return Err("Перезапись существующего каталога требует безопасного объединения; операция остановлена.".into());
    }
    if !request.overwrite {
        #[cfg(windows)]
        {
            move_file_ex(&request.from, &request.to, false)?;
            return Ok(());
        }
        #[cfg(unix)]
        {
            fs::create_dir(&request.to)
                .map_err(|error| format!("{}: цель уже существует или недоступна: {error}", request.to.display()))?;
            if let Err(error) = fs::rename(&request.from, &request.to) {
                let _ = fs::remove_dir(&request.to);
                return Err(format!("{}: не удалось опубликовать каталог: {error}", request.to.display()));
            }
            return Ok(());
        }
    }
    fs::rename(&request.from, &request.to)
        .map_err(|error| format!("{}: не удалось атомарно переместить каталог: {error}", request.to.display()))?;
    Ok(())
}

#[cfg(windows)]
fn move_file_ex(from: &std::path::Path, to: &std::path::Path, replace: bool) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH};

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

    #[test]
    fn publishes_file_without_replacing_existing_target() {
        let root = root("publish-file");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let from = root.join("stage.txt");
        let to = root.join("target.txt");
        fs::write(&from, b"new").unwrap();
        run(&PublishRequest { from: from.clone(), to: to.clone(), overwrite: false }).unwrap();
        assert!(!from.exists());
        assert_eq!(fs::read(&to).unwrap(), b"new");

        fs::write(&from, b"other").unwrap();
        fs::write(&to, b"keep").unwrap();
        assert!(run(&PublishRequest { from: from.clone(), to: to.clone(), overwrite: false }).is_err());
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
        run(&PublishRequest { from, to: to.clone(), overwrite: false }).unwrap();
        assert_eq!(fs::read(to.join("sub/a.txt")).unwrap(), b"a");

        let file_from = root.join("next.txt");
        let file_to = root.join("target.txt");
        fs::write(&file_from, b"new").unwrap();
        fs::write(&file_to, b"old").unwrap();
        run(&PublishRequest { from: file_from, to: file_to, overwrite: true }).unwrap();
        assert_eq!(fs::read(root.join("target.txt")).unwrap(), b"new");
        fs::remove_dir_all(root).unwrap();
    }
}
