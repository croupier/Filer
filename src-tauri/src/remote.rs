//! Просмотр удалённых каталогов через нативный OpenSSH.

use crate::files::LocalEntry;
use crate::sync::Endpoint;
use std::path::Path;
use std::process::{Command, Stdio};
use tauri::async_runtime::spawn_blocking;

#[tauri::command]
pub async fn remote_home(host: String) -> Result<String, String> {
    spawn_blocking(move || home(&host))
        .await
        .map_err(|error| format!("SSH-запрос прерван: {error}"))?
}

#[tauri::command]
pub async fn list_remote_directory(path: String) -> Result<Vec<LocalEntry>, String> {
    spawn_blocking(move || list(&path))
        .await
        .map_err(|error| format!("SSH-запрос прерван: {error}"))?
}

#[tauri::command]
pub async fn remote_parent_directory(path: String) -> Result<Option<String>, String> {
    Ok(parent(&path))
}

fn home(host: &str) -> Result<String, String> {
    let output = ssh_output(host, "pwd")?;
    let path = output.trim().to_string();
    if path.is_empty() {
        return Err(format!("SSH {host}: удалённый home не вернул путь"));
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

fn list(path: &str) -> Result<Vec<LocalEntry>, String> {
    let Endpoint::Remote { host, path } = Endpoint::parse(path) else {
        return Err(format!("{path}: это не удалённый путь host:/path"));
    };
    if path.contains(['\n', '\r']) {
        return Err("Удалённый путь не должен содержать перевод строки".into());
    }
    let cd = if path.is_empty() {
        String::new()
    } else {
        format!("cd {} || exit 1;", crate::sync::sh_quote(&path))
    };
    let script = format!(
        r#"{cd}
pwd
find . -mindepth 1 -maxdepth 1 -print | while IFS= read -r item; do
  name=${{item#./}}
  if [ -d "$item" ] && [ ! -L "$item" ]; then
    kind=d
    size=0
  else
    kind=f
    size=$(wc -c < "$item" 2>/dev/null || printf '0')
  fi
  mtime=$(stat -c %Y "$item" 2>/dev/null || stat -f %m "$item" 2>/dev/null || printf '0')
  printf '%s\t%s\t%s\t%s\n' "$kind" "$size" "$mtime" "$name"
done"#
    );
    let output = ssh_output(&host, &script)?;
    parse_listing(&host, &output)
}

fn ssh_output(host: &str, script: &str) -> Result<String, String> {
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
            script,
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
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn parse_listing(host: &str, output: &str) -> Result<Vec<LocalEntry>, String> {
    let mut lines = output.lines();
    let resolved = lines
        .next()
        .ok_or_else(|| format!("SSH {host}: пустой ответ каталога"))?
        .trim_end_matches('\r');
    if resolved.is_empty() {
        return Err(format!("SSH {host}: не вернулся текущий каталог"));
    }

    let mut entries = Vec::new();
    for line in lines {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        let mut fields = line.splitn(4, '\t');
        let kind = fields.next().unwrap_or_default();
        let size = fields.next().unwrap_or_default();
        let modified = fields.next().unwrap_or_default();
        let name = fields.next().unwrap_or_default();
        if !matches!(kind, "d" | "f") || name.is_empty() {
            return Err(format!("SSH {host}: неразобрана строка списка: {line}"));
        }
        let is_dir = kind == "d";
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
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_remote_rows_and_preserves_spaces() {
        let output = "/home/alex\nf\t12\t1700000000\tread me.txt\nd\t0\t1700000001\tfolder\n";
        let entries = parse_listing("macmini", output).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "folder");
        assert_eq!(entries[0].path, "macmini:/home/alex/folder");
        assert_eq!(entries[1].name, "read me.txt");
        assert_eq!(entries[1].path, "macmini:/home/alex/read me.txt");
        assert_eq!(entries[1].size, Some(12));
        assert_eq!(entries[1].modified, Some(1_700_000_000_000));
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
        shell(&format!(
            "rm -rf {quoted} && mkdir -p {quoted}/sub && printf x > {file} && printf y > {deep}"
        ));

        let entries = list(&target).unwrap();
        assert!(entries.iter().any(|entry| entry.name == "read me.txt"));
        assert!(entries
            .iter()
            .any(|entry| entry.name == "sub" && entry.is_dir));
        assert!(home(&host).unwrap().starts_with('/'));
        let expected_parent = Path::new(&path)
            .parent()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(parent(&target), Some(format!("{host}:{expected_parent}")));
        shell(&format!("rm -rf {quoted}"));
    }
}
