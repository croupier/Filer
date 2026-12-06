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

/// Сообщения, которые оболочка отправляет окну-владельцу меню и которые обязан принять
/// `IContextMenu2`/`IContextMenu3` (#206). Без них многоуровневые глаголы не раскрываются,
/// а расширения с собственной отрисовкой пунктов получают дефолтные размеры.
///
/// Числа — константы Win32 ABI, а не имена из crate: проверку держим вне `cfg(windows)`,
/// чтобы её исполняло зеркало на macOS, а компиляция на Windows сверяет литералы с
/// `WM_*` (`const`-утверждение в модуле `win`).
const WM_DRAWITEM: u32 = 43;
const WM_MEASUREITEM: u32 = 44;
const WM_INITMENUPOPUP: u32 = 279;
const WM_MENUSELECT: u32 = 287;

fn routes_to_menu_handler(msg: u32) -> bool {
    matches!(msg, WM_DRAWITEM | WM_MEASUREITEM | WM_INITMENUPOPUP | WM_MENUSELECT)
}

/// Класс служебного окна-владельца меню зарегистрирован один на процесс; повторная
/// регистрация возвращает ошибку `ERROR_CLASS_ALREADY_EXISTS`, и она ожидаема.
#[cfg(windows)]
pub(crate) static OWNER_CLASS_REGISTERED: std::sync::OnceLock<()> = std::sync::OnceLock::new();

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
            // Каждое меню — на отдельном потоке. Трекинг `TrackPopupMenu` живёт в
            // состоянии потока, а пул `spawn_blocking` потоки переиспользует: сессия,
            // закрытая кликом мимо, оставляла поток, на котором следующее меню
            // закрывалось, не показавшись (замер 05.12.2026: четыре открытия подряд
            // дают ноль, а меню на новом потоке открывается сразу) (#206).
            let handle = std::thread::Builder::new()
                .name("filer-shell-menu".to_string())
                .spawn(move || win::show(owner as *mut c_void, &target))
                .map_err(|error| format!("Меню оболочки: поток меню не создан: {error}"))?;
            // Паника потока поймана здесь только в debug: релиз собран с
            // `panic = "abort"`, и процесс уходит целиком, а не с этой строкой.
            handle
                .join()
                .map_err(|_| "Меню оболочки: поток меню завершился паникой (debug-сборка)".to_string())?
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
    use super::{
        routes_to_menu_handler, MenuTarget, OWNER_CLASS_REGISTERED, WM_DRAWITEM, WM_INITMENUPOPUP,
        WM_MEASUREITEM, WM_MENUSELECT,
    };
    use crate::platform::quiet_command;
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::path::Path;
    use std::ptr;
    use windows::core::{HSTRING, Interface, PCSTR, PCWSTR};
    use windows::Win32::Foundation::{
        GetLastError, HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM, ERROR_CLASS_ALREADY_EXISTS,
    };
    use windows::Win32::System::Com::{
        CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
        COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        CMF_EXPLORE, CMF_NORMAL, CMINVOKECOMMANDINFO, IContextMenu, IContextMenu2, IContextMenu3,
        IShellFolder, SHBindToParent, SHParseDisplayName,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow, GetCursorPos,
        GetMenuStringW, MF_BYCOMMAND, RegisterClassW, SetForegroundWindow, SW_SHOWNORMAL,
        TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenu, WNDCLASSW, WNDCLASS_STYLES,
        WS_EX_TOOLWINDOW, WS_POPUP, WS_VISIBLE,
    };

    /// Сверка литералов из кроссплатформенной части модуля с константами ABI: если
    /// значение разойдётся, сборка Windows не пройдёт.
    const _: () = assert!(
        windows::Win32::UI::WindowsAndMessaging::WM_DRAWITEM == WM_DRAWITEM
            && windows::Win32::UI::WindowsAndMessaging::WM_MEASUREITEM == WM_MEASUREITEM
            && windows::Win32::UI::WindowsAndMessaging::WM_INITMENUPOPUP == WM_INITMENUPOPUP
            && windows::Win32::UI::WindowsAndMessaging::WM_MENUSELECT == WM_MENUSELECT
    );

    /// Класс служебного окна-владельца меню: регистрируется один на процесс.
    const OWNER_CLASS: &str = "FilerShellMenuOwner";

    /// Расширение, которому принадлежат сообщения меню. `IContextMenu3` — надстройка
    /// над `IContextMenu2` с собственным возвращаемым значением, поэтому держим оба:
    /// при отсутствии третьего работает второй.
    struct MenuRouter {
        second: IContextMenu2,
        third: Option<IContextMenu3>,
    }

    thread_local! {
        /// Слот живёт только на время трекания меню тем же потоком, который создал
        /// окно-владелец: обработчик окна не имеет другого способа добраться до COM.
        static MENU_ROUTER: RefCell<Option<MenuRouter>> = const { RefCell::new(None) };
    }

    unsafe extern "system" fn owner_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if routes_to_menu_handler(msg) {
            // Интерфейсы копируем из слота и вызываем уже без заимствования:
            // `HandleMenuMsg2` сам разносит сообщения, и повторный вход в
            // обработчик не должен зависеть от того, жив ли ещё `Ref` слота.
            let router = MENU_ROUTER.with(|slot| {
                slot.borrow()
                    .as_ref()
                    .map(|value| (value.second.clone(), value.third.clone()))
            });
            if let Some((second, third)) = router {
                // SAFETY: слот заполнен этим потоком, интерфейс жив до конца трекания.
                unsafe {
                    match third {
                        Some(third) => {
                            let mut result = LRESULT(0);
                            let _ = third.HandleMenuMsg2(msg, wparam, lparam, Some(&mut result));
                        }
                        None => {
                            let _ = second.HandleMenuMsg(msg, wparam, lparam);
                        }
                    }
                }
            }
        }
        // SAFETY: собственного поведения у окна нет, всё отдаём стандартной процедуре.
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    /// Скрытое окно на потоке трекания. `TrackPopupMenu` отправляет сообщения меню
    /// владельцу, и владелец обязан принадлежать тому же потоку: при окне приложения
    /// сообщения не доставались вовсе, поэтому меню не показывалось, а подменю не
    /// раскрывались (#206).
    struct MenuOwner(HWND);

    impl MenuOwner {
        fn new() -> Result<Self, String> {
            let name: Vec<u16> = OWNER_CLASS.encode_utf16().chain(std::iter::once(0)).collect();
            let class = PCWSTR(name.as_ptr());
            // SAFETY: строка имени жива до конца функции, класс регистрируется один раз
            // на процесс, окно создаётся на этом потоке и уничтожается в `Drop`.
            unsafe {
                let instance: HINSTANCE = GetModuleHandleW(None)
                    .map(Into::into)
                    .map_err(|error| format!("Меню оболочки: модуль не прочитан: {error}"))?;
                OWNER_CLASS_REGISTERED.get_or_init(|| {
                    let registered = RegisterClassW(&WNDCLASSW {
                        style: WNDCLASS_STYLES(0),
                        lpfnWndProc: Some(owner_proc),
                        cbClsExtra: 0,
                        cbWndExtra: 0,
                        hInstance: instance,
                        lpszClassName: class,
                        ..Default::default()
                    });
                    debug_assert!(
                        registered != 0 || GetLastError() == ERROR_CLASS_ALREADY_EXISTS,
                        "класс окна меню не зарегистрирован: {}",
                        GetLastError().0
                    );
                });
                let hwnd = CreateWindowExW(
                    // `WS_EX_TOOLWINDOW`: окно нужно только для приёма сообщений меню,
                    // а без этого стиля Windows считает его отдельным окном
                    // приложения — панель задач показывала «запущенных окон: 2», и в
                    // Alt+Tab появлялся «FilerShellMenuOwner» (замер 05.12.2026, #206).
                    WS_EX_TOOLWINDOW,
                    class,
                    class,
                    // `WS_VISIBLE` нужен именно для переднего плана: невидимое окно
                    // `SetForegroundWindow` не активирует, а без активации модальный
                    // цикл меню не получает ни `Esc`, ни клик вне меню (#206).
                    // Размер нулевой и позиция за экраном — окно не видно пользователю.
                    WS_POPUP | WS_VISIBLE,
                    -32_000,
                    -32_000,
                    0,
                    0,
                    None,
                    None,
                    Some(instance),
                    None,
                )
                .map_err(|error| format!("Меню оболочки: окно-владелец не создано: {error}"))?;
                Ok(Self(hwnd))
            }
        }
    }

    impl Drop for MenuOwner {
        fn drop(&mut self) {
            // SAFETY: хендл создан `MenuOwner::new` этого же потока.
            unsafe {
                let _ = DestroyWindow(self.0);
            }
        }
    }

    /// Диапазон идентификаторов глаголов: ответ вне его означает, что пользователь
    /// просто закрыл меню.
    const ID_FIRST: u32 = 1;
    const ID_LAST: u32 = 0x7fff;
    const MENU_LABEL_CAPACITY: usize = 256;

    /// Выкуп COM на время одного меню. Поток меню создаётся под каждое открытие и
    /// после него умирает, но `CoUninitialize` обязан найти себя и при панике
    /// внутри `track`, иначе поток остаётся с несбалансированным apartment.
    struct ComGuard;

    impl ComGuard {
        /// SAFETY: вызывается на потоке, который сам же и выгрузит COM в `Drop`.
        /// Show-mode apartment нужен оболочке, а OLE1DDE отключён, чтобы не тянуть
        /// устаревший механизм обмена данными.
        unsafe fn init() -> Result<Self, String> {
            let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            if init.is_err() {
                return Err(format!("Меню оболочки: COM не инициализирован: {init:?}"));
            }
            Ok(Self)
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            // SAFETY: конструктор вернул `Some` только после успешного `CoInitializeEx`.
            unsafe { CoUninitialize() };
        }
    }

    pub(super) fn show(owner: *mut c_void, target: &MenuTarget) -> Result<Option<String>, String> {
        let _com = unsafe { ComGuard::init() }?;
        unsafe { track(HWND(owner), target) }
    }

    /// Объект, привязанный к своему каталогу: полный PIDL, родительская папка и
    /// дочерний PIDL самого объекта.
    ///
    /// `SHBindToParent` не выделяет память под дочерний PIDL — это указатель внутрь
    /// полного. Освобождать можно только полный; отдельное освобождение дочернего
    /// давало `STATUS_HEAP_CORRUPTION` после закрытия меню (#206).
    struct Bound {
        folder: IShellFolder,
        full: *mut ITEMIDLIST,
        child: *const ITEMIDLIST,
    }

    impl Drop for Bound {
        fn drop(&mut self) {
            // SAFETY: `full` выделен `SHParseDisplayName` этого же блока и больше никем
            // не освобождается; `child` — часть того же блока и в `CoTaskMemFree` не попадает.
            unsafe { CoTaskMemFree(Some(self.full as *const c_void)) };
        }
    }

    /// Разбор пути в пару «каталог + дочерний PIDL объекта».
    ///
    /// SAFETY: вызывается только внутри блока с инициализированным COM.
    unsafe fn bind(path: &Path) -> Result<Bound, String> {
        let display = HSTRING::from(path.as_os_str());
        let mut full = ptr::null_mut();
        SHParseDisplayName(&display, None, &mut full, 0, None)
            .map_err(|error| format!("Меню оболочки: путь не разобран: {error}"))?;
        let mut child: *mut ITEMIDLIST = ptr::null_mut();
        let folder: IShellFolder = match SHBindToParent(full, Some(&mut child)) {
            Ok(folder) => folder,
            Err(error) => {
                // На отказе дочернего указателя нет, а полный PIDL уже выделен.
                CoTaskMemFree(Some(full as *const c_void));
                return Err(format!("Меню оболочки: каталог не открыт: {error}"));
            }
        };
        Ok(Bound { folder, full, child: child.cast_const() })
    }

    /// SAFETY: вызывается только внутри блока с инициализированным COM.
    unsafe fn track(owner: HWND, target: &MenuTarget) -> Result<Option<String>, String> {
        // Каталог берётся у первого объекта: `group_target` гарантирует, что у всей
        // группы он общий, иначе лишние имена ушли бы в `skipped`.
        let head = bind(&target.folder.join(&target.names[0]))?;
        let mut objects = vec![head];
        let mut skipped = 0usize;
        for name in target.names.iter().skip(1) {
            match bind(&target.folder.join(name)) {
                Ok(bound) => objects.push(bound),
                Err(error) => {
                    // Объект выпал из меню, но меню показываем для остальных. В
                    // журнале это пока только число `skipped` группы: отдельные
                    // причины разбора в stderr (#206).
                    eprintln!("Меню оболочки: объект {name:?} не разобран: {error}");
                    skipped += 1;
                }
            }
        }
        if objects.len() == 1 && skipped > 0 {
            return Err(format!(
                "Меню оболочки: из {} дополнительных объектов не разобран ни один",
                skipped
            ));
        }
        // Только дочерние PIDLы: `GetUIObjectOf` ждёт идентификаторы относительно
        // переданного каталога, а полные заставили бы оболочку читать память мимо.
        let pidls: Vec<*const ITEMIDLIST> = objects.iter().map(|object| object.child).collect();
        let outcome = build_and_invoke(owner, &objects[0].folder, &pidls);
        // `objects` живы до конца `build_and_invoke`: меню и `IContextMenu` держат
        // ссылки на дочерние части этих же блоков.
        drop(objects);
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
        // Ответ расширения — `MAKE_HRESULT(SUCCEEDED, 0, число пунктов)`, поэтому
        // `Ok` здесь означает и «меню наполнено», и «своих пунктов нет» без ошибки.
        let queried =
            context.QueryContextMenu(menu, 0, ID_FIRST, ID_LAST, CMF_NORMAL | CMF_EXPLORE);
        if queried.is_err() {
            let _ = DestroyMenu(menu);
            return Err("Меню оболочки: расширения не добавили ни одного пункта".to_string());
        }

        let mut point = POINT::default();
        GetCursorPos(&mut point)
            .map_err(|error| format!("Меню оболочки: позиция курсора не читается: {error}"))?;

        // Владелец сообщений меню — служебное окно этого потока: с окном приложения
        // `TrackPopupMenu` не получал `WM_INITMENUPOPUP`, меню не показывалось, а
        // вложенные глаголы не раскрывались (#206).
        let menu_owner = MenuOwner::new()?;
        let router = context.cast::<IContextMenu2>().ok().map(|second| MenuRouter {
            second,
            // Расширения, рисующие пункты собственными красками, отвечают через третий
            // интерфейс; его отсутствие — норма, тогда работает второй.
            third: context.cast::<IContextMenu3>().ok(),
        });
        MENU_ROUTER.with(|slot| *slot.borrow_mut() = router);
        // Меню модально для того окна, которое в переднем плане: без активации
        // владельца `Esc` и клик мимо меню не доходят до его цикла, и меню висит
        // открытым (#206).
        let _ = SetForegroundWindow(menu_owner.0);
        let chosen = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            None,
            menu_owner.0,
            None,
        );
        // Никаких «сбросов состояния трекера» (`PostMessage`/`SendMessage` с `WM_NULL`)
        // после `TrackPopupMenu`: с ними второе подряд меню не показывалось — трекер
        // выходил за 13 мс с нулевым кодом при `ERROR_SUCCESS` (замер 05.12.2026, #206).
        MENU_ROUTER.with(|slot| *slot.borrow_mut() = None);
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
        quiet_command("rundll32.exe")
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

    /// Проверка из кроссплатформенной части (#206): маршрутизатор обязан принимать
    /// ровно сообщения меню и ничего больше — `WM_COMMAND` приходит уже после
    /// закрытия трекера, и отправлять его расширению нельзя.
    #[test]
    fn only_menu_messages_reach_the_context_handler() {
        for msg in [WM_DRAWITEM, WM_MEASUREITEM, WM_INITMENUPOPUP, WM_MENUSELECT] {
            assert!(routes_to_menu_handler(msg), "сообщение {msg} потеряно");
        }
        for msg in [2u32, 16, 273, 278, 280, 0x0200] {
            assert!(!routes_to_menu_handler(msg), "чужое сообщение {msg} ушло в меню");
        }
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
