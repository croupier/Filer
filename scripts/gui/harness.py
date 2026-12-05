"""Контур живых интерфейсных проверок Filer на Windows.

Принцип: пользовательские действия идут через те же каналы, что и мышью с
клавиатуры (`SendInput`), а не через вызовы функций приложения: клик — по
координатам элемента UI Automation, клавиши — в фокус окна. Наблюдение — то же
дерево доступности плюс файлы на диске, поэтому проверка не зависит от внутренней
реализации панели.

WebView2 строит a11y-дерево лениво, и по умолчанию его нет вовсе: без
`--force-renderer-accessibility` в дереве видны только кнопки рамки окна.

Текст в поля ввода кладётся через UIA ValuePattern: панель перехватывает Ctrl+A и
Ctrl+V на своих обработчиках (дефект зафиксирован в BACKLOG), а `type_keys`
кириллицу не передаёт.
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes
import datetime as dt
import json
import os
import re
import subprocess
import time
from pathlib import Path
from typing import Callable, Iterable

REPO = Path(__file__).resolve().parents[2]
DEFAULT_EXE = REPO / "src-tauri" / "target" / "release" / "filer.exe"
OUT = REPO / ".sandbox" / "gui"

# Панели различаются именами групп из ARIA, координаты никогда не хардкодятся.
PANELS = {"Л": "Левая панель", "П": "Правая панель"}

# Строка списка читается как «имя [размер] дата время»: у каталогов размер
# пропущен, поэтому имя снимается сначала хвостом с датой, затем — размером.
ROW_TAIL = re.compile(r"\s\d{2}\.\d{2}\.\d{4}[ ,]\d{2}:\d{2}.*$")
SIZE_TAIL = re.compile(r"\s\d[\d\s.,]*\s?(?:Б|КиБ|МиБ|ГиБ|ТиБ|байт)\s*$")


def _now() -> str:
    return dt.datetime.now().strftime("%H:%M:%S")


def row_name(text: str) -> str:
    head = ROW_TAIL.sub("", text).strip()
    head = SIZE_TAIL.sub("", head)
    return head.rstrip(" —-").strip()


def menu_handles(pid: int | None = None) -> list[int]:
    """Хендлы окон нативного меню (`#32768`) без обхода дерева UIA.

    `Desktop(backend="win32").windows()` перебирает ~450 окон и стоит сотни
    миллисекунд; перебор двенадцати пунктов наведением требует счётчика на каждый
    шаг, поэтому окно ищется прямым `EnumWindows` (замер 05.12.2026: ~5 мс).
    `pid` ограничивает счёт окнами проверяемого приложения: чужое всплывающее меню
    (облако, трей) иначе исказило бы результат.
    """
    user32 = ctypes.windll.user32
    buffer = ctypes.create_unicode_buffer(64)
    owner = ctypes.c_ulong()
    found: list[int] = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_ssize_t)
    def _callback(hwnd, _lparam):
        if not (user32.GetClassNameW(hwnd, buffer, len(buffer)) and buffer.value == "#32768"):
            return True
        if pid is not None:
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
            if owner.value != pid:
                return True
        found.append(int(hwnd))
        return True

    user32.EnumWindows(_callback, 0)
    return found


def alt_tab_titles() -> list[str]:
    """Верхние окна, которые Windows показывает в Alt+Tab и на панели задач.

    Отбор такой же, как у оболочки: окно видимое, с непустым заголовком, без
    владельца и без `WS_EX_TOOLWINDOW` (если только он не перебит
    `WS_EX_APPWINDOW`). Нужен, чтобы поймать служебное окно меню-владельца: без
    стиля инструмента панель задач показывала «запущенных окон: 2» (#206).
    """
    user32 = ctypes.windll.user32
    user32.GetWindowLongW.restype = ctypes.c_long
    user32.GetWindow.restype = ctypes.c_void_p
    found: list[str] = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_ssize_t)
    def _callback(hwnd, _lparam):
        if not (hwnd and user32.IsWindowVisible(hwnd)):
            return True
        style = user32.GetWindowLongW(hwnd, -20)  # GWL_EXSTYLE
        tool = bool(style & 0x00000080)  # WS_EX_TOOLWINDOW
        app = bool(style & 0x00040000)  # WS_EX_APPWINDOW
        if tool and not app:
            return True
        if user32.GetWindow(hwnd, 4):  # GW_OWNER
            return True
        title = ctypes.create_unicode_buffer(256)
        user32.GetWindowTextW(hwnd, title, 256)
        if title.value:
            found.append(title.value)
        return True

    user32.EnumWindows(_callback, 0)
    return found


def input_probe() -> tuple[bool, str]:
    """Двигается ли синтетическая мышь, и если нет — кто foreground-окно держит.

    `SetCursorPos` отказывает возвратом 0 при нулевом коде ошибки, когда активное
    окно поднято выше по целостности: из процесса среднего уровня курсор в окно
    администратора не переместить (UIPI). Замер 05.12.2026 05:31 — foreground
    держал установщик Veeam, и G7 оборвалась на первом клике с
    `(2, 'SetCursorPos', ...)`. Проверка до прогона отличает такую среду от
    продуктового падения: без неё одно чужое окно обесценивает весь отчёт.
    """
    user32 = ctypes.windll.user32
    point = ctypes.wintypes.POINT()
    user32.GetCursorPos(ctypes.byref(point))
    if user32.SetCursorPos(point.x, point.y):
        return True, ""
    handle = user32.GetForegroundWindow()
    title = ctypes.create_unicode_buffer(256)
    user32.GetWindowTextW(handle, title, 256)
    owner = ctypes.c_ulong()
    user32.GetWindowThreadProcessId(handle, ctypes.byref(owner))
    return False, f"курсор не двигается · foreground hwnd {handle} «{title.value}» · pid {owner.value}"


def menu_windows(pid: int | None = None) -> list:
    """Окна нативного меню оболочки (`#32768`) как UIA-обёртки.

    Само окно перебираем win32-перечислением: у всплывающего меню нет заголовка, и
    UIA-верхний уровень его пропускает. Тексты и координаты пунктов читаем из UIA
    по найденному хендлу (#206).
    """
    from pywinauto import Desktop

    handles = menu_handles(pid)
    uia = Desktop(backend="uia")
    found = []
    for handle in handles:
        try:
            # `wrapper_object()` обязателен: ленивая обёртка падает уже у вызывающего
            # кода, а `ElementFromHandle` здесь — и окно молча пропускается.
            found.append(uia.window(handle=handle).wrapper_object())
        except Exception:  # noqa: BLE001 - окно могло закрыться между снимками
            continue
    return found


def menu_items(win) -> list:
    """Пункты окна меню с непустым текстом: пустые узлы — разделители."""
    try:
        return [
            item
            for item in win.descendants(control_type="MenuItem")
            if (item.window_text() or "").strip()
        ]
    except Exception:  # noqa: BLE001 - дерево меню нестабильно при закрытии
        return []


def expandable(item) -> bool | None:
    """Есть ли у пункта подменю по состоянию раскрытия UIA.

    `None` — состояние не читается (паттерн `ExpandCollapse` не поддержан), тогда
    признак подменю определяют только наведением.
    """
    try:
        return item.get_expand_state() in ("collapsed", "partiallyexpanded")
    except Exception:  # noqa: BLE001 - паттерн есть не у всех расширений меню
        return None


def hover(target) -> None:
    """Навести курсор на узел или на прямоугольник `[левый, верхний, правый, нижний]`.

    Раскрытие подменю в нативном меню зависит от позиции мыши, а фокус-переход
    (`Tab`, `{END}`) к нему не приводит.
    """
    from pywinauto import mouse

    if isinstance(target, (list, tuple)):
        left, top, right, bottom = target[:4]
    else:
        box = target.rectangle()
        left, top, right, bottom = box.left, box.top, box.right, box.bottom
    mouse.move(coords=((left + right) // 2, (top + bottom) // 2))


class Surface:
    def __init__(self, exe: Path = DEFAULT_EXE, out: Path = OUT, keep: bool = False):
        self.exe = Path(exe)
        self.out = Path(out)
        self.keep = keep
        self.stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
        self.out.mkdir(parents=True, exist_ok=True)
        self.proc: subprocess.Popen | None = None
        self.app = None
        self.win = None
        self.app_log: Path | None = None
        self._app_log_handle = None

    # ---------------------------------------------------------------- запуск

    def __enter__(self) -> "Surface":
        try:
            self.start()
        except Exception:
            # Без этого висящий процесс переживает прогон и перехватывает окно в следующий раз.
            self.close()
            raise
        return self

    def __exit__(self, *_exc) -> None:
        self.close()

    def start(self, timeout: int = 90) -> "Surface":
        import psutil
        from pywinauto import Application

        if not self.exe.exists():
            raise FileNotFoundError(f"бинарник не найден: {self.exe}")
        # Старый экземпляр той же сборки перехватывает окно и портит снимки.
        for pid in (p.info["pid"] for p in psutil.process_iter(["pid", "name"])
                    if (p.info["name"] or "").lower() == self.exe.name.lower()):
            try:
                psutil.Process(pid).terminate()
            except psutil.Error:
                pass

        env = dict(os.environ)
        env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = "--force-renderer-accessibility"
        # Выпуск сборки идёт с `panic = "abort"`: приложение уходит с кодом
        # 0xC0000409, и без stderr остаётся только догадываться, где именно.
        # Лог потока ошибок — на каждый прогон, в `.sandbox/gui/`.
        self.app_log = self.out / f"app-{self.stamp}.log"
        self._app_log_handle = open(self.app_log, "wb")
        self.proc = subprocess.Popen(
            [str(self.exe)],
            env=env,
            cwd=str(REPO),
            stdout=self._app_log_handle,
            stderr=self._app_log_handle,
        )
        deadline = time.monotonic() + timeout
        last: Exception | None = None
        while time.monotonic() < deadline:
            try:
                self.app = Application(backend="uia").connect(process=self.proc.pid, timeout=5)
                self.win = self.app.top_window()
                self.win.wait("visible", 10)
                break
            except Exception as error:  # noqa: BLE001 - окно ещё не создано
                last = error
                time.sleep(1.0)
        else:
            raise RuntimeError(f"окно не появилось за {timeout} с: {last}")
        self.wait_ready(timeout)
        return self

    def wait_ready(self, seconds: int = 60) -> None:
        """Ждёт панелей в дереве доступности: сразу после появления окна там только рамка."""
        wanted = set(PANELS.values())
        self.wait(
            lambda: wanted <= {row["name"] for row in self.snapshot() if row["type"] == "Group"},
            "обе панели в дереве доступности",
            seconds,
        )

    def close(self) -> None:
        died = self.proc is not None and self.proc.poll() is not None
        if not self.keep:
            if self.app is not None:
                try:
                    self.app.kill()
                except Exception:  # noqa: BLE001
                    pass
            if self.proc is not None and self.proc.poll() is None:
                self.proc.kill()
        if self._app_log_handle is not None:
            self._app_log_handle.close()
            self._app_log_handle = None
        # Молчаливое исчезновение процесса — дефект сборки, а не проверки: без этой
        # строки падение выглядит как «узел не найден в дереве» в следующем шаге.
        if died and self.proc.returncode:
            tail = ""
            if self.app_log is not None:
                lines = self.app_log.read_bytes().decode("utf-8", "replace").splitlines()
                tail = " | ".join(lines[-3:])
            print(f"приложение завершилось само: код {self.proc.returncode:#x} {tail[:400]}")

    # ------------------------------------------------------------- наблюдение

    # Узлы без имени обычно не значимы, кроме групп-контейнеров и полей ввода:
    # `Edit` отдаёт подпись, а не содержимое, поэтому его читают через `w`.
    KEEP_TYPES = {"Group", "Pane", "Document", "Edit"}

    def _visible(self, item) -> bool:
        return bool((item.element_info.name or "").strip()) or item.element_info.control_type in self.KEEP_TYPES

    def _as_row(self, item) -> dict:
        """Узел дерева как плоская строка: имя, тип, геометрия и живой wrapper."""
        info = item.element_info
        rect = item.rectangle()
        return {
            "name": (info.name or "").strip(),
            "type": info.control_type,
            "auto_id": info.automation_id or "",
            "rect": [rect.left, rect.top, rect.right, rect.bottom],
            "center": [(rect.left + rect.right) // 2, (rect.top + rect.bottom) // 2],
            "w": item,
        }

    def inside(self, root: dict, *, type: str | None = None, name: str | None = None) -> list[dict]:
        """Значимые узлы поддерева: диалог перекрывает панели, геометрия не спасает."""
        return [
            self._as_row(item)
            for item in root["w"].iter_descendants()
            if (type is None or item.element_info.control_type == type)
            and (name is None or (item.element_info.name or "").strip() == name)
            and self._visible(item)
        ]

    def snapshot(self) -> list[dict]:
        """Плоский снимок значимых узлов дерева в момент вызова."""
        return [self._as_row(item) for item in self.win.descendants() if self._visible(item)]

    @staticmethod
    def _match(row: dict, **kw) -> bool:
        if kw.get("type") and row["type"] != kw["type"]:
            return False
        if kw.get("types") and row["type"] not in set(kw["types"]):
            return False
        if kw.get("name") and row["name"] != kw["name"]:
            return False
        if kw.get("contains") and kw["contains"] not in row["name"]:
            return False
        if kw.get("inside") and not Surface._within(row["rect"], kw["inside"]):
            return False
        return True

    def find(
        self,
        rows: Iterable[dict] | None = None,
        **kw,
    ) -> dict | None:
        for row in rows if rows is not None else self.snapshot():
            if self._match(row, **kw):
                return row
        return None

    def find_all(self, **kw) -> list[dict]:
        return [row for row in self.snapshot() if self._match(row, **kw)]

    def value(self, row: dict) -> str:
        """Содержимое поля ввода (не его подпись)."""
        try:
            return (row["w"].window_text() or "").strip()
        except Exception:  # noqa: BLE001 - узел мог перерисоваться
            return row["name"]

    def panel_rect(self, side: str) -> list[int]:
        row = self.find(type="Group", name=PANELS[side])
        if row is None:
            raise LookupError(f"панель {side!r} не найдена в дереве")
        return row["rect"]

    def rows_of(self, side: str) -> list[dict]:
        """Строки fileList панели: имя, размер, дата — как их видит пользователь.

        Область прокрутки — прямоугольник узла `List`, а не группы панели: у
        группы нижняя граница короче списка, а строки, ушедшие за вьюпорт,
        остаются в дереве с координатами под панелью быстрых действий. Клик по
        такой строке не попадает в цель, поэтому наружу отдаём только видимые.
        """
        rect = self.list_rect(side)
        listed = [
            row
            for row in self.snapshot()
            if row["type"] == "ListItem" and self._within(row["rect"], rect)
        ]
        listed.sort(key=lambda row: row["rect"][1])
        return listed

    def list_rect(self, side: str) -> list[int]:
        """Прямоугольник прокручиваемого списка выбранной панели."""
        rect = self.panel_rect(side)
        node = self.find(type="List", contains="Содержимое каталога", inside=rect)
        return node["rect"] if node else rect

    def list_names(self, side: str) -> list[str]:
        return [row_name(row["name"]) for row in self.rows_of(side)]

    def row(self, side: str, name: str) -> dict | None:
        """Строка списка по имени, с точным совпадением после разбора хвоста."""
        return next((r for r in self.rows_of(side) if row_name(r["name"]) == name), None)

    def scroll_list(self, side: str, steps: int, pause: float = 0.3) -> None:
        """Колесо мыши над серединой списка: `steps` щелчков, отрицательные — вниз."""
        from pywinauto.mouse import scroll

        rect = self.list_rect(side)
        coords = ((rect[0] + rect[2]) // 2, (rect[1] + rect[3]) // 2)
        self.raise_if_covered()
        for _ in range(abs(steps)):
            scroll(coords=coords, wheel_dist=1 if steps > 0 else -1)
            time.sleep(pause)

    def reveal_row(self, side: str, name: str, attempts: int = 12) -> dict | None:
        """Строка, доведённая прокруткой до видимой области.

        Пользователь ищет длинный список колесом; так же поступает и прогон.
        Без этого клик по шестой строке семисрочного вьюпорта попадал не в цель,
        и клавиша действовала уже на пустое выделение.
        """
        view = self.list_rect(side)
        # После смены каталога дерево ещё не перерисовано: отсутствие узла — не
        # признак того, что строки нет, поэтому крутим колесо только по найденной.
        deadline = time.monotonic() + 15
        for _ in range(attempts):
            found = self.row(side, name)
            if found is not None:
                return found
            hidden = next((r for r in self.snapshot()
                           if r["type"] == "ListItem" and row_name(r["name"]) == name), None)
            if hidden is None:
                if time.monotonic() > deadline:
                    return None
                time.sleep(0.5)
                continue
            # Направление смотрим по краю, а не по началу строки: у строки,
            # выступающей за низ вьюпорта, верх ещё внутри — по нему казалось,
            # что прокрутка не нужна, и колесо уводило список в обратную сторону.
            below = hidden["rect"][3] > view[3] + 2
            self.scroll_list(side, -1 if below else 1)
        return self.row(side, name)

    def total_count(self, side: str) -> int:
        """Сколько объектов в каталоге по строке пагинации, а не по видимым строкам."""
        found = re.search(r"(\d+)\s+объекто", self.counter(side))
        return int(found.group(1)) if found else -1

    def path_of(self, side: str) -> str:
        rect = self.panel_rect(side)
        listed = self.find(type="List", contains="Содержимое каталога", inside=rect)
        if listed:
            return listed["name"].replace("Содержимое каталога", "").strip()
        box = self.find(type="Edit", name="Путь", inside=rect)
        return self.value(box) if box else ""

    def status(self, side: str) -> str:
        rect = self.panel_rect(side)
        row = self.find(type="Text", contains="Выделено:", inside=rect)
        return row["name"] if row else ""

    def selected_count(self, side: str) -> int:
        """Сколько объектов считает панель: «Выделено: 3 объекта · 128 Б»."""
        found = re.search(r"Выделено:\s*(\d+)", self.status(side))
        return int(found.group(1)) if found else 0

    def counter(self, side: str) -> str:
        """Строка пагинации: «Страница 1 из 1 · 40 объектов» (в дереве — по фрагменту)."""
        rect = self.panel_rect(side)
        rows = [row for row in self.snapshot() if row["type"] == "Text" and self._within(row["rect"], rect)]
        anchor = next((row for row in rows if row["name"] == "Страница"), None)
        if anchor is None:
            return ""
        middle = (anchor["rect"][1] + anchor["rect"][3]) // 2
        band = [row for row in rows if abs((row["rect"][1] + row["rect"][3]) // 2 - middle) <= 6]
        band.sort(key=lambda row: row["rect"][0])
        return " ".join(row["name"] for row in band if row["name"])

    def log_lines(self) -> list[str]:
        """Строки нижнего журнала: время и текст записи раздельны в дереве."""
        rows = self.snapshot()
        dock = self.find(type="Group", name="Журнал и задачи")
        if dock:
            return [
                row["name"]
                for row in rows
                if row["type"] == "Text" and row["name"] and self._within(row["rect"], dock["rect"])
            ]
        return [row["name"] for row in rows if row["type"] == "Text" and row["rect"][1] > 900]

    def dialog_open(self) -> bool:
        """Модальное окно открыто: крестик `aria-label="Закрыть диалог"` есть только в нём."""
        return self.find(type="Button", name="Закрыть диалог") is not None

    def dialog(self, title: str, *, partial: bool = False) -> dict | None:
        """Открытый диалог с таким заголовком; без модального окна узел не считается."""
        return self.dialog_root(title, partial=partial) if self.dialog_open() else None

    def dialog_root(self, title: str, *, partial: bool = False) -> dict | None:
        """Узел `role="dialog"`: родитель заголовка, имя которого равно заголовку.

        `partial` — для заголовков со счётчиком («Имена уже заняты · 3 объекта»):
        имя узла известно только с числом, поэтому сверка по началу строки.
        """
        anchor = self.find(type="Text", contains=title) if partial else self.find(type="Text", name=title)
        if anchor is None:
            return None
        node = anchor["w"].parent()

        def matches(node) -> bool:
            name = (node.element_info.name or "").strip()
            return name.startswith(title) if partial else name == title

        for _ in range(6):
            if node is None:
                return None
            if matches(node):
                return self._as_row(node)
            node = node.parent()
        return None

    def dialog_texts(self, root: dict) -> str:
        """Текст диалога одной строкой.

        Узлы WebView2 отдают фрагменты раздельно и вразнобой по порядку, а тонкий
        пробел в разрядах (`formatBytes`) дерево передаёт как есть — нормализуем
        его, чтобы сверка не зависела от того, слиплись узлы или нет.
        """
        return "\n".join(row["name"] for row in self.inside(root, type="Text") if row["name"]).replace("\u202f", " ")

    def dialog_field(self, title: str, *, partial: bool = False) -> dict:
        root = self.dialog_root(title, partial=partial)
        if root is None:
            raise LookupError(f"диалог {title!r} не найден")
        boxes = self.inside(root, type="Edit")
        if not boxes:
            raise LookupError(f"в диалоге {title!r} нет поля ввода")
        return boxes[0]

    def press_button(self, label: str, *, title: str | None = None, partial: bool = False) -> dict:
        if title:
            root = self.dialog_root(title, partial=partial)
            if root is None:
                raise LookupError(f"диалог {title!r} не найден")
            matches = self.inside(root, type="Button", name=label)
        else:
            matches = self.find_all(type="Button", name=label)
        if not matches:
            labels = sorted({r["name"] for r in self.find_all(type="Button") if r["name"]})
            raise LookupError(f"кнопка {label!r} не найдена; есть: {labels[:24]}")
        self.click(matches[0])
        return matches[0]

    # --------------------------------------------------------------- действия

    def raise_if_covered(self) -> None:
        """Поднимает окно Filer, если поверх него оказалось чужое окно.

        Мышиное событие идёт не фокусному окну, а тому, что под координатами: за
        прогоном в 23:07 колесо и клики съедало окно PowerShell, и `big.bin`
        «не появлялся в списке» 20 с. Активация только когда окно не на
        переднем плане — повторная сбрасывает внутренний фокус страницы.
        """
        if ctypes.windll.user32.GetForegroundWindow() != self.win.handle:
            self.win.set_focus()

    def click(self, row: dict | None, *, double: bool = False, right: bool = False,
              shift: bool = False, ctrl: bool = False) -> None:
        """Клик мышью по центру узла. Модификаторы — флаги мыши, они доходят
        до WebView2, в отличие от синтезированных клавиатурных сочетаний."""
        if row is None:
            # Узел не найден в дереве: без этой строки прогон падал «NoneType is
            # not subscriptable» и терял, какая именно цель не дошла до клика.
            raise LookupError("клик по узлу, которого нет в дереве доступности")
        self.raise_if_covered()
        x, y = row["center"]
        # Модификаторы держим физически: у click_input этого версии нет
        # аргументов shift/ctrl, а двойной и правый клик их не принимают вовсе.
        from pywinauto import keyboard

        held = [name for name, on in (("VK_SHIFT", shift), ("VK_CONTROL", ctrl)) if on]
        for name in held:
            keyboard.send_keys("{%s down}" % name)
        try:
            if double:
                self.win.double_click_input(coords=(x, y))
            elif right:
                self.win.right_click_input(coords=(x, y))
            else:
                self.win.click_input(coords=(x, y))
        finally:
            for name in reversed(held):
                keyboard.send_keys("{%s up}" % name)
        time.sleep(0.25)

    def keys(self, spec: str, pause: float = 0.06) -> None:
        """Клавиши в текущий фокус окна: {F5}, {ENTER}, {INS} — синтаксис pywinauto.

        Окно активируем только если оно не на переднем плане: повторная активация
        сбрасывает фокус внутри страницы, и буфер быстрого поиска панели
        обнуляется раньше, чем мы успеем его прочитать.
        """
        self.raise_if_covered()
        self.win.type_keys(spec, pause=pause, with_spaces=True)
        time.sleep(0.2)

    def set_text(self, row: dict, text: str, *, timeout: int = 6) -> None:
        """Замена текста поля через UIA ValuePattern.

        `SendInput` для этого не годится: Ctrl+A и Ctrl+V панель перехватывает на
        своих обработчиках (зафиксировано в BACKLOG), поэтому выделение текста и
        вставка из буфера ОС в поле пути не работают, а кириллица в `type_keys`
        не передаётся вовсе. Значение уходит в тот же DOM-ввод, который видит
        React, и проверяется чтением обратно.
        """
        rect = row["rect"]
        row["w"].set_edit_text(text)

        def current() -> str:
            fresh = next((r for r in self.find_all(type="Edit") if r["rect"] == rect), None)
            return self.value(fresh) if fresh else ""

        self.wait(lambda: current() == text, f"поле содержит {text!r}", timeout)

    def set_path(self, side: str, path: str, *, timeout: int = 25) -> None:
        rect = self.panel_rect(side)
        box = self.find(type="Edit", name="Путь", inside=rect)
        if box is None:
            raise LookupError(f"поле пути панели {side!r} не найдено")
        self.click(box)
        self.set_text(box, path)
        self.keys("{ENTER}")
        try:
            self.wait(lambda: path.lower() in self.path_of(side).lower(), f"панель {side} = {path}", timeout)
        except TimeoutError as error:
            # Без этих строк таймаут неотличим от трёх разных причин: Enter не
            # дошёл до поля, значение поля не попало в состояние React, или
            # панель ушла не туда. Замер 05.12.2026 05:07: G3 оборвался здесь,
            # изолированно тот же сценарий прошёл 22/22.
            field = self.find(type="Edit", name="Путь", inside=self.panel_rect(side))
            raise TimeoutError(
                f"{error} · поле: {self.value(field)!r} · панель: {self.path_of(side)!r} "
                f"· {self.counter(side)}"
            ) from error

    def fill(self, title: str, text: str) -> None:
        """Заполнить поле открытого диалога (строка может быть кириллицей)."""
        box = self.dialog_field(title)
        self.click(box)
        self.set_text(box, text)

    # ------------------------------------------------------------- ожидания

    def wait(self, predicate: Callable[[], bool], what: str, seconds: int = 15) -> None:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                if predicate():
                    return
            except Exception:  # noqa: BLE001 - дерево меняется прямо сейчас
                pass
            time.sleep(0.4)
        raise TimeoutError(f"ожидание не выполнено за {seconds} с: {what}")

    # -------------------------------------------------------------- доказательства

    def evidence(self, tag: str) -> dict:
        from PIL import ImageGrab

        stamp = f"{self.stamp}-{tag}".replace(" ", "_")
        rect = self.win.rectangle()
        shot = self.out / f"shot-{stamp}.png"
        ImageGrab.grab(bbox=(rect.left, rect.top, rect.right, rect.bottom)).save(shot)
        rows = self.snapshot()
        tree = self.out / f"tree-{stamp}.json"
        plain = [{key: value for key, value in row.items() if key != "w"} for row in rows]
        tree.write_text(json.dumps(plain, ensure_ascii=False, indent=1), encoding="utf-8")
        return {"shot": str(shot), "tree": str(tree), "nodes": len(rows)}

    @staticmethod
    def _within(inner: list[int], outer: list[int]) -> bool:
        return (
            inner[0] >= outer[0] - 2
            and inner[1] >= outer[1] - 2
            and inner[2] <= outer[2] + 2
            and inner[3] <= outer[3] + 2
        )


class Report:
    """Журнал проверок: строка на каждую проверку, файл-сводка и код возврата."""

    def __init__(self, out: Path = OUT, name: str = "report"):
        self.out = Path(out)
        self.name = name
        self.rows: list[dict] = []
        self.started = dt.datetime.now()

    def add(self, scenario: str, check: str, ok: bool, detail: str = "") -> None:
        self.rows.append(
            {
                "time": _now(),
                "scenario": scenario,
                "check": check,
                "ok": bool(ok),
                "detail": detail,
            }
        )
        print(f"{'ok  ' if ok else 'FAIL'} [{scenario}] {check}"
              + (f" — {detail}" if detail else ""))

    def check(self, scenario: str, what: str, condition, detail: str = "") -> bool:
        try:
            ok = bool(condition() if callable(condition) else condition)
            self.add(scenario, what, ok, detail)
            return ok
        except Exception as error:  # noqa: BLE001 - падение проверки не роняет прогон
            self.add(scenario, what, False, f"{type(error).__name__}: {error}")
            return False

    def write(self) -> Path:
        passed = sum(1 for row in self.rows if row["ok"])
        seconds = (dt.datetime.now() - self.started).total_seconds()
        path = self.out / f"{self.name}-{self.started:%Y%m%d-%H%M%S}.md"
        lines = [
            f"# Живые интерфейсные проверки Filer ({self.started:%d.%m.%Y %H:%M})",
            "",
            f"Проверок: {len(self.rows)}, пройдено: {passed}, провалено: {len(self.rows) - passed}, "
            f"время: {seconds:.1f} с.",
            "",
            "| Время | Сценарий | Проверка | Результат | Детали |",
            "|---|---|---|---|---|",
        ]
        for row in self.rows:
            detail = row["detail"].replace("|", "\\|").replace("\n", " ")
            lines.append(
                f"| {row['time']} | {row['scenario']} | {row['check']} | "
                f"{'ok' if row['ok'] else 'FAIL'} | {detail} |"
            )
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        (self.out / f"{self.name}-{self.started:%Y%m%d-%H%M%S}.json").write_text(
            json.dumps(self.rows, ensure_ascii=False, indent=1), encoding="utf-8"
        )
        print(f"\nпроверок: {len(self.rows)}, пройдено: {passed}, "
              f"провалено: {len(self.rows) - passed}, отчёт: {path}")
        return path
