//! Стандартное контекстное меню оболочки Windows и диалог «Открыть с помощью…».
//!
//! Состав меню и границы платформ — `docs/CONTEXT_MENU.md`, раздел 4.2. Здесь живут
//! две вещи: кроссплатформенная проверка цели (её тестирует зеркало на macOS) и
//! Windows-шлюз к `IContextMenu`. На macOS и Linux командные функции возвращают
//! читаемую границу: публичного способа показать контекстное меню Finder нет, а в
//! Linux такое меню принадлежит конкретному файловому менеджеру.

use std::path::PathBuf;

/// Для чего строится меню: оболочке нужен один родительский каталог и относительные
/// идентификаторы внутри него. Выделение из разных папок оболочка показывает через
/// рабочий стол — это отдельная работа, поэтому берётся группа первого пути, а
/// остальное уходит в `skipped` и попадет в журнал.
#[derive(Debug)]
pub(crate) struct MenuTarget {
    pub(crate) folder: PathBuf,
    /// Имена детей — `OsString`, а не `String`: имя обязано дойти до оболочки без
    /// потери байт, иначе `ParseDisplayName` ответит «элемент не найден».
    pub(crate) names: Vec<std::ffi::OsString>,
    pub(crate) skipped: Vec<PathBuf>,
}

/// Проверка путей до всякого обращения к COM: только локальные, абсолютные и
/// существующие объекты.
pub(crate) fn validate_paths(raw: &[String]) -> Result<Vec<PathBuf>, String> {
    if raw.is_empty() {
        return Err("Меню оболочки: не выбран ни один объект".to_string());
    }
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        if item.trim().is_empty() {
            return Err("Меню оболочки: пустой путь".to_string());
        }
        if crate::sync::Endpoint::parse(item).is_remote() {
            return Err(format!("Меню оболочки: путь должен быть локальным: {item}"));
        }
        let path = PathBuf::from(item);
        if !path.is_absolute() {
            return Err(format!("Меню оболочки: путь должен быть абсолютным: {item}"));
        }
        if !path.try_exists().unwrap_or(false) {
            return Err(format!(
                "Меню оболочки: объект не найден: {}",
                path.display()
            ));
        }
        out.push(path);
    }
    Ok(out)
}

/// Группировка целей вокруг каталога первого пути.
pub(crate) fn group_target(paths: &[PathBuf]) -> Result<MenuTarget, String> {
    let first = paths
        .first()
        .ok_or_else(|| "Меню оболочки: не выбран ни один объект".to_string())?;
    let folder = first.parent().ok_or_else(|| {
        format!(
            "Меню оболочки: нет родительского каталога: {}",
            first.display()
        )
    })?;
    let mut names = Vec::with_capacity(paths.len());
    let mut skipped = Vec::new();
    for path in paths {
        if path.parent() == Some(folder) {
            match path.file_name() {
                Some(name) => names.push(name.to_os_string()),
                None => skipped.push(path.clone()),
            }
        } else {
            skipped.push(path.clone());
        }
    }
    if names.is_empty() {
        return Err("Меню оболочки: не выбран ни один объект".to_string());
    }
    Ok(MenuTarget {
        folder: folder.to_path_buf(),
        names,
        skipped,
    })
}

/// Ответ хостов без меню оболочки: цель разобрана, но показать её нечем. Счётчики
/// в тексте держатся потому, что журнал должен отличать «пустое выделение» от
/// «выделение есть, платформы нет».
#[cfg(not(windows))]
pub(crate) fn menu_boundary(target: &MenuTarget) -> String {
    format!(
        "Стандартное меню ОС доступно только на Windows: объектов {}, вне каталога {}",
        target.names.len(),
        target.skipped.len()
    )
}

/// Ответ меню: метка выполненного глагола и сколько объектов осталось за кадром.
/// `skipped` нужен журналу: выделение из разных каталогов получает меню только
/// для группы первого пути, и молча терять остальное нельзя.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShellMenuOutcome {
    pub(crate) verb: String,
    pub(crate) skipped: usize,
}

/// Показать меню оболочки для выделения и выполнить выбранный пользователем глагол.
/// Возвращает метку глагола: действие исполняет ОС, у Filer нет ни очереди, ни отмены,
/// поэтому остаётся только записать в журнал, что именно пользователь выбрал.
#[tauri::command]
pub async fn shell_context_menu(
    window: tauri::Window,
    paths: Vec<String>,
) -> Result<Option<ShellMenuOutcome>, String> {
    let target = group_target(&validate_paths(&paths)?)?;
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        let skipped = target.skipped.len();
        // HWND — указатель: через границу потока он переезжает как число.
        let owner = window
            .hwnd()
            .map_err(|error| format!("Меню оболочки: окно недоступно: {error}"))?
            .0 as isize;
        let verb = tauri::async_runtime::spawn_blocking(move || {
            win::show(owner as *mut c_void, &target)
        })
        .await
        .map_err(|error| format!("Меню оболочки: рабочий поток завершился аварийно: {error}"))??;
        Ok(verb.map(|label| ShellMenuOutcome {
            verb: label,
            skipped,
        }))
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err(menu_boundary(&target))
    }
}

/// Системный диалог выбора программы: `rundll32 shell32.dll,OpenAs_RunDLL`.
#[tauri::command]
pub async fn shell_open_with(path: String) -> Result<(), String> {
    let paths = validate_paths(std::slice::from_ref(&path))?;
    #[cfg(windows)]
    {
        win::open_with(&paths[0])
    }
    #[cfg(not(windows))]
    {
        let _ = paths;
        Err("Диалог «Открыть с помощью…» доступен только на Windows".to_string())
    }
}

#[cfg(windows)]
mod win {
    use super::MenuTarget;
    use std::ffi::c_void;
    use std::path::Path;
    use std::process::Command;
    use std::ptr;
    use windows::core::{HSTRING, PCSTR};
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
        COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        CMF_EXPLORE, CMF_NORMAL, CMINVOKECOMMANDINFO, IContextMenu, IShellFolder, SHBindToParent,
        SHParseDisplayName,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreatePopupMenu, DestroyMenu, GetCursorPos, GetMenuStringW, MF_BYCOMMAND, SW_SHOWNORMAL,
        TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenu,
    };

    /// Диапазон идентификаторов глаголов: ответ вне его означает, что пользователь
    /// просто закрыл меню.
    const ID_FIRST: u32 = 1;
    const ID_LAST: u32 = 0x7fff;
    const MENU_LABEL_CAPACITY: usize = 256;

    pub(super) fn show(owner: *mut c_void, target: &MenuTarget) -> Result<Option<String>, String> {
        let owner = HWND(owner);
        // SAFETY: COM инициализируется и выгружается на одном рабочем потоке;
        // Show-mode apartment нужен оболочке, а OLE1DDE отключён, чтобы не тянуть
        // устаревший механизм обмена данными.
        unsafe {
            let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            if init.is_err() {
                return Err(format!("Меню оболочки: COM не инициализирован: {init:?}"));
            }
            let outcome = track(owner, target);
            CoUninitialize();
            outcome
        }
    }

    /// SAFETY: вызывается только внутри блока с инициализированным COM.
    unsafe fn track(owner: HWND, target: &MenuTarget) -> Result<Option<String>, String> {
        let first = target.folder.join(&target.names[0]);
        let display = HSTRING::from(first.as_os_str());

        let mut absolute = ptr::null_mut();
        SHParseDisplayName(&display, None, &mut absolute, 0, None)
            .map_err(|error| format!("Меню оболочки: путь не разобран: {error}"))?;

        // Родительский каталог первому объекту и относительный PIDL самого объекта.
        let mut child = ptr::null_mut();
        let folder: IShellFolder = SHBindToParent(absolute, Some(&mut child))
            .map_err(|error| format!("Меню оболочки: каталог не открыт: {error}"))?;
        CoTaskMemFree(Some(absolute as *const c_void));

        let mut pidls: Vec<*const ITEMIDLIST> = vec![child.cast_const()];
        for name in target.names.iter().skip(1) {
            let wide = HSTRING::from(name.as_os_str());
            let mut relative = ptr::null_mut();
            let mut attributes = 0u32;
            let outcome = folder.ParseDisplayName(
                owner,
                None,
                &wide,
                None,
                &mut relative,
                &mut attributes,
            );
            if outcome.is_err() {
                for pidl in &pidls {
                    CoTaskMemFree(Some(*pidl as *const c_void));
                }
                return Err(format!(
                    "Меню оболочки: элемент не найден в каталоге: {:?}",
                    name
                ));
            }
            pidls.push(relative.cast_const());
        }

        let outcome = build_and_invoke(owner, &folder, &pidls);

        for pidl in &pidls {
            CoTaskMemFree(Some(*pidl as *const c_void));
        }
        outcome
    }

    /// SAFETY: идентификаторы в `pidls` принадлежат `folder` и живы до конца функции;
    /// меню уничтожается на любом выходе.
    unsafe fn build_and_invoke(
        owner: HWND,
        folder: &IShellFolder,
        pidls: &[*const ITEMIDLIST],
    ) -> Result<Option<String>, String> {
        let menu = CreatePopupMenu().map_err(|error| format!("Меню оболочки: {error}"))?;
        let context: IContextMenu = match folder.GetUIObjectOf(owner, pidls, None) {
            Ok(value) => value,
            Err(error) => {
                let _ = DestroyMenu(menu);
                return Err(format!("Меню оболочки: контекст не получен: {error}"));
            }
        };
        // CMF_CAN_RENAME не ставим намеренно: переименование средствами оболочки
        // обошло бы подтверждение перезаписи, которое делает задача Filer.
        if context
            .QueryContextMenu(menu, 0, ID_FIRST, ID_LAST, CMF_NORMAL | CMF_EXPLORE)
            .is_err()
        {
            let _ = DestroyMenu(menu);
            return Err("Меню оболочки: расширения не добавили ни одного пункта".to_string());
        }

        let mut point = POINT::default();
        GetCursorPos(&mut point)
            .map_err(|error| format!("Меню оболочки: позиция курсора не читается: {error}"))?;
        let chosen = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            None,
            owner,
            None,
        );
        let picked = chosen.0 >= ID_FIRST as i32;

        let label = if picked {
            let mut buffer = [0u16; MENU_LABEL_CAPACITY];
            let copied = GetMenuStringW(menu, chosen.0 as u32, Some(&mut buffer), MF_BYCOMMAND);
            if copied > 0 {
                String::from_utf16_lossy(&buffer[..copied as usize])
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        let invoked = if picked {
            let info = CMINVOKECOMMANDINFO {
                cbSize: std::mem::size_of::<CMINVOKECOMMANDINFO>() as u32,
                hwnd: owner,
                lpVerb: PCSTR::from_raw((chosen.0 as u32 - ID_FIRST) as *const u8),
                lpParameters: PCSTR::from_raw(ptr::null()),
                lpDirectory: PCSTR::from_raw(ptr::null()),
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            context
                .InvokeCommand(&info)
                .map_err(|error| format!("Меню оболочки: глагол не выполнен: {error}"))
        } else {
            Ok(())
        };

        let _ = DestroyMenu(menu);
        invoked?;
        if label.is_empty() {
            // Вложенные пункты не имеют строки в этом меню: глагол выполнен, но
            // назвать его мы не можем, поэтому в журнале будет просто факт открытия.
            return Ok(None);
        }
        Ok(Some(label))
    }

    pub(super) fn open_with(path: &Path) -> Result<(), String> {
        Command::new("rundll32.exe")
            .arg("shell32.dll,OpenAs_RunDLL")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("«Открыть с помощью…»: диалог не запущен: {error}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tree(tag: &str, files: &[&str]) -> PathBuf {
        let root = crate::test_sandbox(tag);
        fs::create_dir_all(&root).unwrap();
        for name in files {
            fs::write(root.join(name), b"x").unwrap();
        }
        root
    }

    #[test]
    fn empty_selection_is_rejected_before_any_com_call() {
        let error = validate_paths(&[]).expect_err("пустое выделение — не цель");
        assert!(error.contains("ни один объект"), "{error}");
    }

    #[test]
    fn blank_path_is_rejected() {
        let error = validate_paths(&["   ".to_string()]).expect_err("пробелы — не путь");
        assert!(error.contains("пустой путь"), "{error}");
    }

    #[test]
    fn remote_endpoints_are_not_menu_material() {
        let error = validate_paths(&["macmini:/tmp/a.txt".to_string()])
            .expect_err("SSH-путь оболочка не понимает");
        assert!(error.contains("локальным"), "{error}");
    }

    #[test]
    fn relative_paths_are_rejected() {
        let error = validate_paths(&["docs/CONTEXT_MENU.md".to_string()])
            .expect_err("относительный путь неоднозначен");
        assert!(error.contains("абсолютным"), "{error}");
    }

    #[test]
    fn missing_object_names_the_path() {
        let root = tree("shell-missing", &[]);
        let ghost = root.join("нет-такого.txt");
        let error = validate_paths(&[ghost.to_string_lossy().into_owned()])
            .expect_err("несуществующий объект нельзя показать в меню");
        assert!(error.contains("не найден"), "{error}");
        assert!(error.contains("нет-такого.txt"), "{error}");
    }

    #[test]
    fn windows_drive_letter_stays_local() {
        // Буква диска с двоеточием не должна читаться как SSH-хост: иначе на Windows
        // меню не откроется ни для одного файла.
        let parsed = crate::sync::Endpoint::parse("C:\\Users\\a\\x.txt");
        assert!(!parsed.is_remote(), "{parsed:?}");
    }

    #[test]
    fn group_keeps_the_first_folder_and_lists_the_rest_as_skipped() {
        let root = tree("shell-group", &["a.txt", "b.txt"]);
        let sub = root.join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("c.txt"), b"x").unwrap();

        let paths = vec![root.join("a.txt"), root.join("b.txt"), sub.join("c.txt")];
        let target = group_target(&paths).expect("группа собирается");
        assert_eq!(target.folder, root);
        assert_eq!(target.names.len(), 2);
        assert_eq!(target.skipped, vec![sub.join("c.txt")]);
    }

    #[test]
    fn group_of_a_single_entry_has_no_skipped() {
        let root = tree("shell-single", &["only.txt"]);
        let target = group_target(&[root.join("only.txt")]).expect("один объект — цель");
        assert_eq!(target.names.len(), 1);
        assert!(target.skipped.is_empty());
    }

    #[test]
    fn menu_outcome_reaches_the_frontend_in_camel_case() {
        // Фронтенд читает `verb`/`skipped`: переименование поля в serde разорвало бы
        // журнал без единой ошибки в TypeScript.
        let value = serde_json::to_value(ShellMenuOutcome {
            verb: "Свойства".to_string(),
            skipped: 2,
        })
        .expect("результат меню сериализуется");
        assert_eq!(value["verb"], "Свойства");
        assert_eq!(value["skipped"], 2);
        assert!(value.get("skippedCount").is_none(), "{value}");
    }

    #[test]
    fn filesystem_root_has_no_parent_and_is_reported() {
        let error = group_target(&[PathBuf::from("/")]).expect_err("у корня нет родителя");
        assert!(error.contains("родительского каталога"), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn group_keeps_the_exact_bytes_of_an_os_name() {
        use std::os::unix::ffi::OsStringExt;
        // Задача не в том, чтобы записать имя с байтом вне UTF-8: сама ОС так
        // отказывает (EINVAL). Проверяется другое — группировка не теряет байты
        // уже существующего имени, пока `validate_paths` его пропускает.
        let root = tree("shell-osname", &[]);
        let plain = root.join("имя-файла.txt");
        fs::write(&plain, b"x").unwrap();
        let raw = plain.as_os_str().as_encoded_bytes().to_vec();
        let name: std::ffi::OsString = OsStringExt::from_vec(raw);
        let odd = PathBuf::from(&name);
        assert_eq!(odd, plain);
        let target = group_target(&[odd.clone()]).expect("имя, принятое ОС, — цель");
        assert_eq!(target.names, vec![plain.file_name().unwrap().to_os_string()]);
    }

    #[cfg(not(windows))]
    #[test]
    fn non_windows_answers_with_the_platform_boundary() {
        let root = tree("shell-boundary", &["a.txt", "b.txt"]);
        let other = root.join("sub");
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join("c.txt"), b"x").unwrap();
        let target = group_target(&[root.join("a.txt"), other.join("c.txt")]).unwrap();
        let message = menu_boundary(&target);
        assert!(message.contains("Windows"), "{message}");
        assert!(message.contains("объектов 1"), "{message}");
        assert!(message.contains("вне каталога 1"), "{message}");
    }

    #[cfg(not(windows))]
    #[test]
    fn open_with_command_reports_the_platform_boundary() {
        let root = tree("shell-openwith", &["a.txt"]);
        let path = root.join("a.txt").to_string_lossy().into_owned();
        let error = tauri::async_runtime::block_on(shell_open_with(path))
            .expect_err("на этом хосте диалога OpenAs нет");
        assert!(error.contains("Windows"), "{error}");
    }
}
