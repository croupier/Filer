//! Площадка Windows: копирование robocopy, всё остальное — PowerShell и certutil.

use super::{file_name, parent, ps_quote, ExternalCommand, Task};

const ROBOCOPY_SUCCESS: &[i32] = &[0, 1, 2, 3];
const EXPLORER_SUCCESS: &[i32] = &[0, 1];

pub fn plan(task: &Task) -> Vec<ExternalCommand> {
    match task {
        Task::Copy {
            sources,
            destination,
        } => sources
            .iter()
            .map(|src| robocopy(src, destination, false))
            .collect(),
        Task::Move {
            sources,
            destination,
        } => sources
            .iter()
            .map(|src| robocopy(src, destination, true))
            .collect(),
        Task::Rename { from, to } => vec![powershell(
            "Переименовать",
            &format!(
                "Rename-Item -LiteralPath {} -NewName {}",
                ps_quote(from),
                ps_quote(&file_name(to))
            ),
        )],
        Task::Mkdir { path } => vec![powershell(
            "Создать каталог",
            &format!(
                "New-Item -ItemType Directory -Force -Path {} | Out-Null",
                ps_quote(path)
            ),
        )],
        Task::Touch { path } => vec![powershell("Создать файл", &touch_script(path))],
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
        Task::Sync { .. } => super::plan_sync(task).unwrap_or_default(),
    }
}

/// robocopy не умеет «copy в каталог» для одного файла: он работает парой
/// «исходный каталог → целевой каталог» и списком имён, поэтому файл
/// раскладывается на каталог и имя.
fn robocopy(source: &str, destination: &str, move_files: bool) -> ExternalCommand {
    let directory = super::is_directory(source);
    let mut args: Vec<&str> = Vec::new();
    let from = parent(source);
    let name = file_name(source);
    args.push(from.as_str());
    args.push(destination);
    if directory {
        args.push("/E");
    } else {
        args.push(name.as_str());
    }
    args.extend(["/R:1", "/W:1", "/XJ", "/NDL", "/NFL", "/NP", "/NJH", "/NJS"]);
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
    ExternalCommand::new(label, "Robocopy.exe", &args).with_success(ROBOCOPY_SUCCESS)
}

/// Touch: создать, только если файла нет; иначе обновить время. `New-Item
/// -Force` поверх существующего файла обрезает его до нуля байт.
fn touch_script(path: &str) -> String {
    let quoted = ps_quote(path);
    format!(
        "if (Test-Path -LiteralPath {quoted}) {{ (Get-Item -LiteralPath {quoted}).LastWriteTime = Get-Date }} else {{ New-Item -ItemType File -Path {quoted} | Out-Null }}"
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

pub fn powershell(label: &str, script: &str) -> ExternalCommand {
    ExternalCommand::new(
        label,
        "powershell.exe",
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
    match trimmed.split_once(" : ") {
        Some((head, tail)) => {
            !head.is_empty()
                && !tail.is_empty()
                && !head.contains(' ')
                && head.chars().all(valid_cmdlet_char)
        }
        None => trimmed.starts_with("Exception :") || trimmed.contains("Exception: "),
    }
}

fn valid_cmdlet_char(ch: char) -> bool {
    ch.is_alphanumeric() || matches!(ch, '-' | '.' | '_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_a_single_file_with_robocopy_flags() {
        let commands = plan(&Task::Copy {
            sources: vec!["C:\\a\\b.txt".into()],
            destination: "D:\\out".into(),
        });
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0].program, "Robocopy.exe");
        assert!(commands[0].args.contains(&"/COPY:DAT".to_string()));
        assert!(commands[0].succeeded(Some(1)));
        assert!(!commands[0].succeeded(Some(8)));
    }

    /// Источник делят на каталог и имя хелперы текущей площадки, поэтому позиции
    /// аргументов Robocopy осмысленны только в Windows.
    #[cfg(windows)]
    #[test]
    fn copy_splits_source_into_directory_and_file_name() {
        let commands = plan(&Task::Copy {
            sources: vec!["C:\\a\\b.txt".into()],
            destination: "D:\\out".into(),
        });
        assert_eq!(commands[0].args[0], "C:\\a");
        assert_eq!(commands[0].args[1], "D:\\out");
        assert_eq!(commands[0].args[2], "b.txt");
    }

    #[test]
    fn moves_a_directory_with_move_flag() {
        let dir = crate::test_sandbox("win-plan");
        std::fs::create_dir_all(&dir).unwrap();
        let command = robocopy(&dir.to_string_lossy(), "D:\\out", true);
        assert!(command.args.contains(&"/E".to_string()));
        assert!(command.args.contains(&"/MOVE".to_string()));
        std::fs::remove_dir(&dir).unwrap();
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
        });
        let script = commands[0].args.last().unwrap();
        assert!(script.contains("Test-Path"));
        assert!(script.contains("LastWriteTime"));
        assert!(!script.contains("-Force"), "New-Item -Force затирает файл");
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
}
