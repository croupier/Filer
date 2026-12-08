"""Прогон живых интерфейсных проверок Filer на Windows (сценарии G.1–G.7).

Действия — только пользовательские: клик по координатам узла дерева доступности и
настоящие нажатия клавиш. Никаких вызовов внутренних функций приложения и никакой
подмены состояния: так проверка ловит регресс, которого нет в юнит-тестах.

Фикстуры синтетические и лежат в `.sandbox/filer-x-check/gui/`; для G.7 — ещё и
в `/tmp/filer-x-check/` на тестовом Mac. Результаты — `.sandbox/gui/report-*.md`
со скриншотами и снимками дерева.

Запуск (Windows, venv с pywinauto лежит в `.sandbox/gui-venv`):
`.sandbox/gui-venv/Scripts/python.exe scripts/gui/run_checks.py [--only G2,G4] [--keep] [--exe путь]`
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
import traceback
from pathlib import Path

import psutil

# Консоль Windows по умолчанию cp1251: при перенаправлении в файл лог падает на
# стрелке «→» в тексте журнала. Логи прогонов — это доказательства, поэтому
# вывод принудительно в UTF-8 независимо от кодовой страницы лога.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness import (  # noqa: E402
    DEFAULT_EXE,
    REPO,
    Report,
    Surface,
    alt_tab_titles,
    hover,
    input_probe,
    menu_handles,
    menu_items as os_menu_items,
    menu_windows,
)

FIX = REPO / ".sandbox" / "filer-x-check" / "gui"
SRC = FIX / "src"
DST = FIX / "dst"

BIG_BYTES = 32 * 1024 * 1024
RENAMED = "гусеница.txt"
# Активные состояния задачи в панели (`src/components/TasksPanel.tsx:14-23`).
ACTIVE_STATES = ("В очереди", "Запуск", "Выполняется", "Пауза после шага", "Пауза")

# G.7: тестовый Mac из `~/.ssh/config`, песочница сетевых сценариев по `AGENTS.md`.
REMOTE_HOST = "macmini-files"
REMOTE_ROOT = "/tmp/filer-x-check"
REMOTE_SRC = f"{REMOTE_HOST}:{REMOTE_ROOT}/gui-src"
REMOTE_DST = f"{REMOTE_HOST}:{REMOTE_ROOT}/gui-dst"
REMOTE_BIG = 192 * 1024 * 1024
REMOTE_UP = "g7-upload.txt"


def ssh_run(command: str, timeout: int = 90) -> str:
    """Одна команда на Mac: подготовка фикстур и сверка результата передачи.

    Проверяем приёмник вне приложения намеренно: список панели может показать
    успех по своему кэшу, а задача считается доехавшей только по факту на диске.
    Кодирование — UTF-8: без него Windows декодирует вывод как cp1251, и
    нераспознанными становятся не только метки, но и кириллические имена.
    """
    proc = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", REMOTE_HOST, command],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ssh {command!r} → {proc.returncode}: {proc.stderr.strip()[:200]}")
    return proc.stdout.strip()


def remote_ready() -> bool:
    """Есть ли чем гонять G.7: ssh на PATH и алиас до тестовой машины."""
    if shutil.which("ssh") is None or shutil.which("scp") is None:
        return False
    try:
        return "ok" in ssh_run("echo ok", timeout=30)
    except Exception:  # noqa: BLE001 - недоступность сети не должна ронять прогон
        return False


def wait_remote(command: str, expected: str, what: str, seconds: int) -> str:
    """Дождаться от Mac нужного ответа.

    Отделено от `Surface.wait`: тот опрашивает каждые 0.4 с, а это были бы
    десятки рукопожатий ssh ради одной проверки диска на другой стороне.
    """
    deadline = time.monotonic() + seconds
    last = ""
    while time.monotonic() < deadline:
        last = ssh_run(command)
        if last == expected:
            return last
        time.sleep(2.0)
    raise TimeoutError(f"ожидание не выполнено за {seconds} с: {what} · последний ответ: {last!r}")


def prepare_remote_fixtures() -> None:
    """Дерево на Mac пересоздаётся целиком: прогон обязан быть повторимым.

    Фикстуры грузим с диска, а не печатаем через `printf`: кириллица в аргументах
    ssh уходит через две оболочки, и кодирование зависит от кодовой страницы
    вызова. big-файл нужен для отмены — окно в 15 с на замеренном канале
    (12.9 МБ/с) позволяет успеть нажать «Отменить задачу».
    """
    local = FIX / "remote-src"
    shutil.rmtree(local, ignore_errors=True)
    (local / "sub-g7").mkdir(parents=True)

    def put(path: Path, text: str) -> None:
        path.write_text(text, encoding="utf-8", newline="\n")

    put(local / "g7-alpha.txt", "удалённая альфа\n")
    put(local / "g7-bravo.txt", "bravo-удалённая\n")
    put(local / "sub-g7" / "nested.txt", "вложенный\n")
    (local / "big-g7.bin").write_bytes(os.urandom(1024) * (REMOTE_BIG // 1024))
    ssh_run(f"rm -rf {REMOTE_ROOT}/gui-src {REMOTE_ROOT}/gui-dst && "
            f"mkdir -p {REMOTE_ROOT}/gui-src {REMOTE_ROOT}/gui-dst")
    proc = subprocess.run(
        ["scp", "-q", "-r", f"{local}/.", f"{REMOTE_HOST}:{REMOTE_ROOT}/gui-src/"],
        capture_output=True, text=True, timeout=600,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"scp фикстур → {proc.returncode}: {proc.stderr.strip()[:200]}")
    if int(ssh_run(f"wc -c < {REMOTE_ROOT}/gui-src/big-g7.bin")) != REMOTE_BIG:
        raise RuntimeError("крупная фикстура не долетела до Mac целиком")


def close_fixture_windows() -> list[str]:
    """Закрыть окна внешних редакторов, открытые предыдущими прогонами на этих же
    фикстурах.

    Notepad++ держит один процесс на все документы: если окно с `alpha.txt`
    осталось с прошлого прогона, второе открытие нового окна не создаёт, и
    сравнение списка окон в G6 темнеет. Закрываем только те окна, в заголовке
    которых путь нашей песочницы.
    """
    from pywinauto import Desktop

    closed: list[str] = []
    for win in Desktop(backend="uia").windows():
        try:
            title = (win.element_info.name or "").strip()
        except Exception:  # noqa: BLE001 - окно исчезло во время обхода
            continue
        if "filer-x-check" in title.lower():
            try:
                win.close()
                closed.append(title[:70])
            except Exception:  # noqa: BLE001 - приложение могло закрыться само
                pass
    if closed:
        time.sleep(1.2)
    return closed


def shown_windows(windows: dict) -> dict:
    """Окна внешних обработчиков, в заголовке которых путь песочницы.

    Единственный признак того, что файл реально отдан обработчику ОС: редактор с
    одним процессом на все документы не создаёт нового окна, он добавляет вкладку
    в уже открытое, и по числу хэндлов успех был бы неотличим от молчания.
    """
    return {handle: info for handle, info in windows.items()
            if "filer-x-check" in info[1].lower()}


def show_journal(s: Surface) -> None:
    """Возвращает доку на вкладку журнала.

    Живые проверки читают строки шагов через `log_lines`, а на вкладке «Задачи»
    док отдаёт таблицу `DataItem`: текстовых строк там нет вовсе, и ожидание
    записи в журнале закончилось бы таймаутом вместо результата.
    """
    tab = s.find(type="Button", contains="Журнал")
    if tab is not None:
        s.click(tab)
        time.sleep(0.5)


def prepare_fixtures() -> None:
    """Синтетическое дерево: порядок имён, конфликт в приёмнике, крупный файл."""
    assert FIX.parent.name == "filer-x-check", f"фикстуры не в песочнице: {FIX}"
    shutil.rmtree(FIX, ignore_errors=True)
    (SRC / "sub").mkdir(parents=True)
    DST.mkdir(parents=True)

    def put(path: Path, text: str) -> None:
        # newline="\n": иначе Windows переводит строку в CRLF, и сравнение
        # содержимого приёмника с источником теряет смысл.
        path.write_text(text, encoding="utf-8", newline="\n")

    put(SRC / "alpha.txt", "новое содержимое альфы\n")
    put(SRC / "bravo.txt", "bravo-2\n")
    put(SRC / "charlie.txt", "3\n")
    put(SRC / "img1.png", "1\n")
    put(SRC / "img2.png", "2\n")
    put(SRC / "img10.png", "10\n")
    put(SRC / "sub" / "one.txt", "один\n")
    put(DST / "alpha.txt", "СТАРЫЙ ФАЙЛ\n")
    (SRC / "big.bin").write_bytes(os.urandom(1024) * (BIG_BYTES // 1024))


def fmt_size(path: Path) -> str:
    """Размер файла так, как его печатает `formatBytes` для значений меньше КиБ:
    «43 Б». Годится только для мелких фикстур — для крупных нужен КиБ и тонкий
    пробел в разрядах, а диалог конфликта проверяется на байтовых файлах."""
    return f"{path.stat().st_size} Б"


def read(path: Path) -> str:
    """Содержимое для сравнения: перевод строки нормализован, чтобы CRLF/LF на
    стороне транспорта не маскировали настоящую разницу в байтах."""
    return path.read_bytes().decode("utf-8", "replace").replace("\r\n", "\n")


def scenario(s: Surface, r: Report, name: str, body) -> None:
    """Падение сценария не обрывает прогон: фиксируем деталь и идём дальше."""
    try:
        body(s, r)
    except Exception as error:  # noqa: BLE001
        # Без стека прогон терял место падения: `KeyError: None` nondeterministic
        # и по одной строке не опознаётся, а дерево к моменту разбора уже другое.
        trace = "".join(traceback.format_exception(error))
        trace_file = s.out / f"abort-{name.split()[0]}-{time.strftime('%H%M%S')}.txt"
        trace_file.write_text(trace, encoding="utf-8")
        r.add(name, "сценарий выполнен без исключений", False,
              f"{type(error).__name__}: {error} | стек: {trace_file}")
        try:
            s.evidence(f"{name.split()[0]}-abort")
        except Exception:  # noqa: BLE001 - снимок вторичен
            pass


# ------------------------------------------------------------------- G.1 отрисовка

def g1_surface(s: Surface, r: Report) -> None:
    rows = s.snapshot()
    names = {row["name"] for row in rows}
    r.check("G1 отрисовка", "заголовок окна — Filer", "Filer" in s.win.window_text(), s.win.window_text())
    for title in ("Левая панель", "Правая панель"):
        r.check("G1 отрисовка", f"панель «{title}» есть в дереве доступности", title in names)
    lists = [row for row in rows if row["type"] == "List" and "Содержимое каталога" in row["name"]]
    r.check("G1 отрисовка", "оба списка подписаны содержимым каталога", len(lists) == 2, f"найдено {len(lists)}")
    for column in ("Имя", "Размер", "Изменён"):
        r.check("G1 отрисовка", f"заголовок колонки «{column}» доступен как кнопка",
                any(row["type"] == "Button" and row["name"] == column for row in rows))
    r.check("G1 отрисовка", "хлебные крошки в обеих панелях",
            len([row for row in rows if row["type"] == "Group" and row["name"] == "Путь по сегментам"]) == 2)
    r.check("G1 отрисовка", "строки файлов видны", any(row["type"] == "ListItem" for row in rows))
    for label in ("Файл", "Перейти", "Команды", "Вид", "Закладки", "Справка"):
        r.check("G1 отрисовка", f"пункт меню «{label}»", label in names)
    r.check("G1 отрисовка", "поля пути и поиска в панелях",
            {"Путь", "Поиск в панели"} <= {row["name"] for row in rows if row["type"] == "Edit"})
    r.check("G1 отрисовка", "статус-строка показывает готовность", "Готово" in names)
    r.check("G1 отрисовка", "версия приложения показана",
            any(row["name"].startswith("0.2") for row in rows if row["type"] == "Text"))
    r.check("G1 отрисовка", "вкладка задач внизу окна", "Задачи" in names)
    s.evidence("g1")


# ---------------------------------------------------------------------- G.2 мышь

def g2_mouse(s: Surface, r: Report) -> None:
    src_count = len([p for p in SRC.iterdir()])
    s.set_path("Л", str(SRC))
    r.check("G2 мышь", "панель перешла по полю пути",
            s.path_of("Л").lower().endswith(r"\gui\src"), s.path_of("Л"))
    shown = s.list_names("Л")
    r.check("G2 мышь", "фикстуры видны в списке",
            {"alpha.txt", "bravo.txt", "charlie.txt", "sub"} <= set(shown), str(shown[:12]))
    r.check("G2 мышь", "счётчик объектов панели совпадает",
            f"{src_count} объект" in s.counter("Л"), f"{s.counter('Л')} против {src_count} на диске")

    s.click(s.row("Л", "sub"), double=True)
    s.wait(lambda: s.path_of("Л").lower().endswith(r"\src\sub"), "внутри sub", 15)
    r.check("G2 мышь", "двойной клик открыл каталог",
            s.path_of("Л").lower().endswith(r"\src\sub"), s.path_of("Л"))
    r.check("G2 мышь", "вложенный файл виден", "one.txt" in s.list_names("Л"), str(s.list_names("Л")))

    crumb = next((row for row in s.find_all(type="Button") if row["name"] == f"Перейти: {SRC}"), None)
    r.check("G2 мышь", "крошка источника есть в панели", crumb is not None)
    if crumb:
        s.click(crumb)
        s.wait(lambda: s.path_of("Л").lower().endswith(r"\gui\src"), "назад в src", 15)
        r.check("G2 мышь", "клик по хлебной крошке вернул в каталог",
                s.path_of("Л").lower().endswith(r"\gui\src"), s.path_of("Л"))

    # Кнопка «На уровень вверх» стоит в шапке панели, вне группы `Левая панель`,
    # поэтому панели различаем по половине окна.
    middle = s.win.rectangle().right // 2
    ups = [row for row in s.find_all(type="Button", name="На уровень вверх") if row["center"][0] < middle]
    r.check("G2 мышь", "у левой панели есть кнопка «На уровень вверх»", bool(ups),
            f"всего таких кнопок: {len(s.find_all(type='Button', name='На уровень вверх'))}")
    if ups:
        s.click(ups[0])
        s.wait(lambda: s.path_of("Л").lower().endswith(r"\gui"), "на уровень вверх", 15)
        r.check("G2 мышь", "клик по «На уровень вверх» поднимает на каталог выше",
                s.path_of("Л").lower().endswith(r"\gui"), s.path_of("Л"))
        s.set_path("Л", str(SRC))

    before = s.list_names("Л")
    header = s.find(type="Button", name="Размер", inside=s.panel_rect("Л"))
    s.click(header)
    s.wait(lambda: s.list_names("Л") != before, "порядок изменился", 10)
    r.check("G2 мышь", "клик по колонке «Размер» меняет порядок",
            s.list_names("Л") != before, f"было {before[:4]} / стало {s.list_names('Л')[:4]}")
    s.click(header)
    names = s.list_names("Л")
    r.check("G2 мышь", "обратная сортировка не теряет объекты",
            s.total_count("Л") == src_count,
            f"видимых строк {len(names)} из {src_count}, строка пагинации: {s.counter('Л')}")
    r.check("G2 мышь", "каталог остаётся отдельно от файлов", "sub" in names, str(names))
    s.evidence("g2")


# ------------------------------------------------------------------ G.3 клавиатура

def g3_keyboard(s: Surface, r: Report) -> None:
    s.set_path("Л", str(SRC))

    s.click(s.row("Л", "alpha.txt"))
    r.check("G3 клавиши", "клик по строке делает объект выделенным",
            s.selected_count("Л") == 1, s.status("Л"))
    s.click(s.row("Л", "bravo.txt"), shift=True)
    ranged = s.selected_count("Л")
    r.check("G3 клавиши", "Shift+клик выделяет диапазон строк", ranged >= 2, f"{ranged}: {s.status('Л')}")

    # Множественное выделение набираем клавишами: синтезированный Ctrl на этой
    # машине до WebView2 не доходит (проверено отдельно на Notepad), поэтому
    # Ctrl+клик слоем не воспроизводится.
    s.click(s.row("Л", "alpha.txt"))
    on_row = s.selected_count("Л")
    status_here = s.status("Л")
    # Стрелка ведёт курсор вместе с выделением (`FilePanel.tsx:1036`), поэтому
    # количество не меняется — меняется состав. Различаем строки по байтам в
    # статус-строке: имена в статус не попадают.
    s.keys("{DOWN}")
    s.wait(lambda: s.status("Л") != status_here, "выделение ушло на соседнюю строку", 10)
    r.check("G3 клавиши", "стрелка переводит выделение на соседнюю строку",
            s.selected_count("Л") == on_row and s.status("Л") != status_here,
            f"было {status_here!r}, стало {s.status('Л')!r}")
    # Space переключает отметку строки под курсором (`FilePanel.tsx:1285-1295`).
    s.keys("{SPACE}")
    unmarked = s.selected_count("Л")
    r.check("G3 клавиши", "Space снимает отметку с выделенной строки", unmarked == on_row - 1,
            f"до {on_row}, после {unmarked} ({s.status('Л')})")
    s.keys("{SPACE}")
    remarked = s.selected_count("Л")
    r.check("G3 клавиши", "Space возвращает отметку той же строки", remarked == on_row,
            f"после второго нажатия {remarked} ({s.status('Л')})")

    # TC-клавиша Insert: отметить и сойти на строку ниже (#209). Клик сам делает
    # строку выделенной, поэтому отметка видна по второму нажатию: первое только
    # переводит курсор, а не сбрасывает выделение.
    s.set_path("Л", str(SRC))
    s.click(s.reveal_row("Л", "charlie.txt"))
    before = s.selected_count("Л")
    s.keys("{INSERT}")
    after_first = s.selected_count("Л")
    r.check("G3 клавиши", "Insert после клика не сбрасывает выделение",
            after_first >= before,
            f"было {before}, после первого {after_first} ({s.status('Л')})")
    s.keys("{INSERT}")
    after_second = s.selected_count("Л")
    r.check("G3 клавиши", "Insert отмечает объект и переводит курсор вниз",
            after_second == after_first + 1,
            f"после второго {after_second} ({s.status('Л')})")

    # Backspace — переход на уровень вверх (TC), без модификаторов.
    s.keys("{BACKSPACE}")
    s.wait(lambda: s.path_of("Л").lower().endswith(r"\gui"), "Backspace поднял на уровень", 15)
    r.check("G3 клавиши", "Backspace поднимает на уровень вверх",
            s.path_of("Л").lower().endswith(r"\gui"), s.path_of("Л"))
    s.set_path("Л", str(SRC))

    # Маска в поле поиска панели: фильтр живой (onChange), Enter в этом поле
    # запускает рекурсивный поиск по всему каталогу, поэтому его не нажимаем.
    # Набранное печатаем клавишами: у поля поиска UIA не отдаёт обратно значение,
    # поэтому проверяем видимый эффект — состав списка.
    s.click(s.row("Л", "alpha.txt"))
    box = s.find(type="Edit", name="Поиск в панели", inside=s.panel_rect("Л"))
    s.click(box)
    s.keys("img*", pause=0.12)
    s.wait(lambda: set(s.list_names("Л")) == {"img1.png", "img2.png", "img10.png"}, "список сузился", 15)
    r.check("G3 клавиши", "маска `img*` сужает список панели без Enter",
            set(s.list_names("Л")) == {"img1.png", "img2.png", "img10.png"}, str(s.list_names("Л")))
    clear = s.find(type="Button", name="Очистить поиск", inside=s.panel_rect("Л"))
    r.check("G3 клавиши", "у непустого фильтра есть кнопка очистки", clear is not None,
            str([row["name"] for row in s.find_all(type="Button") if "чист" in row["name"].lower()][:3]))
    s.keys("{ESC}")
    s.wait(lambda: s.total_count("Л") >= 7, "фильтр снят по Escape", 15)
    r.check("G3 клавиши", "Escape в поле фильтра снимает фильтр",
            s.total_count("Л") >= 7, f"{s.counter('Л')} · видимые: {s.list_names('Л')}")

    # Быстрый поиск по буквам: курсор встаёт на совпадение, его видно по диалогу
    # F2. Enter здесь не нажимаем — он открыл бы файл обработчиком ОС и оставил
    # лишнее окно, которое позже исказит сравнение окон в G6.
    s.click(s.row("Л", "alpha.txt"))
    s.keys("char", pause=0.1)
    names = [row["name"] for row in s.find_all(type="Text")]
    # Набранное показывается отдельной строкой состояния панели (#212 закрыта):
    # узел либо с самим префиксом, либо со строкой «→ charlie.txt · совпадений N».
    shown = [name for name in names if name == "char" or ("совпадений" in name and "charlie" in name)]
    r.check("G3 клавиши", "быстрый поиск показывает набранное в панели", bool(shown),
            f"текстовых узлов с префиксом «char»: {shown[:2] or 'нет'}")
    s.keys("{F2}")
    s.wait(lambda: s.dialog_open(), "диалог переименования", 12)
    caption = [row["name"] for row in s.find_all(type="Text") if "Новое имя для" in row["name"]]
    r.check("G3 клавиши", "быстрый поиск переставил курсор на совпадение",
            bool(caption) and "charlie.txt" in caption[0], str(caption[:1]))

    s.fill("Переименовать", RENAMED)
    s.press_button("Переименовать", title="Переименовать")
    s.wait(lambda: s.dialog("Переименовать?") is not None or not s.dialog_open(), "второе подтверждение", 12)
    if s.dialog("Переименовать?"):
        s.press_button("Переименовать", title="Переименовать?")
    s.wait(lambda: (SRC / RENAMED).exists(), "переименованный файл на диске", 45)
    tail = [line for line in s.log_lines() if "Переимен" in line][-3:]
    r.check("G3 клавиши", "F2 переименовал файл с кириллическим именем",
            (SRC / RENAMED).exists(), str(tail))
    def go_end() -> None:
        """Фокус списку и прокрутка к последней строке.

        Клик по строке, ушедшей за вьюпорт `List`, мимо цели: дерево отдаёт такие
        строки координатами под панелью быстрых действий. Поэтому сначала клик
        по видимой строке, затем `{END}` — он ставит курсор в конец и прокручивает
        список (`src/components/FilePanel.tsx:1336-1345`).
        """
        rows = s.rows_of("Л")
        if rows:
            s.click(rows[0])
        s.keys("{END}")
        time.sleep(0.6)

    go_end()
    r.check("G3 клавиши", "новое имя появилось в списке панели",
            s.row("Л", RENAMED) is not None, str(s.list_names("Л")[:12]))

    s.keys("{F7}")
    s.wait(lambda: s.dialog("Новый каталог") is not None, "диалог каталога", 12)
    s.fill("Новый каталог", "gui-dir")
    s.press_button("Создать", title="Новый каталог")
    s.wait(lambda: s.dialog("Создать каталог?") is not None, "подтверждение создания", 12)
    s.press_button("Создать", title="Создать каталог?")
    s.wait(lambda: (SRC / "gui-dir").is_dir(), "каталог на диске", 20)
    # Курсор в начало: при сортировке по размеру каталоги уходят первой строкой,
    # а список остался прокрученным в конец после `{END}`.
    s.keys("{HOME}")
    r.check("G3 клавиши", "F7 создал каталог через два подтверждения",
            (SRC / "gui-dir").is_dir() and s.reveal_row("Л", "gui-dir") is not None,
            str(s.list_names("Л")[:12]))

    s.keys("{F4}")
    s.wait(lambda: s.dialog("Новый файл") is not None, "диалог файла", 12)
    s.fill("Новый файл", "gui-file.txt")
    s.press_button("Создать", title="Новый файл")
    s.wait(lambda: s.dialog("Создать файл?") is not None, "подтверждение файла", 12)
    s.press_button("Создать", title="Создать файл?")
    s.wait(lambda: (SRC / "gui-file.txt").exists(), "файл на диске", 20)
    r.check("G3 клавиши", "F4 создал файл", (SRC / "gui-file.txt").exists())

    # Пустой файл сортируется в середину списка и после F4 остаётся за нижней
    # границей вьюпорта — прокручиваем курсором и проверяем, что клик по видимой
    # строке действительно выделяет цель (иначе Del уйдёт в «сначала выделите»).
    go_end()
    s.wait(lambda: s.row("Л", "gui-file.txt") is not None, "созданный файл виден в списке", 20)
    s.click(s.reveal_row("Л", "gui-file.txt"))
    s.wait(lambda: "1 объект" in s.status("Л"), "клик по строке выделяет созданный файл", 10)
    s.keys("{DELETE}")
    s.wait(lambda: s.dialog("Переместить в корзину?") is not None, "подтверждение удаления", 12)
    note = [row["name"] for row in s.find_all(type="Text") if "корзины" in row["name"]]
    r.check("G3 клавиши", "Del спрашивает подтверждение и объясняет корзину", bool(note), str(note[:1]))

    # Esc снимает подтверждение без действия: раньше диалог оставался открытым,
    # потому что обработчик Escape был только у поля ввода (#210, закрыт `b0a87dc`).
    s.keys("{ESC}")
    time.sleep(0.6)
    closed = not s.dialog_open()
    r.check("G3 клавиши", "Esc закрывает диалог подтверждения, ничего не сделав",
            closed and (SRC / "gui-file.txt").exists(),
            "диалог закрыт" if closed else "диалог остался открыт")
    if not closed:
        s.press_button("Отмена", title="Переместить в корзину?")
        s.wait(lambda: not s.dialog_open(), "диалог снят через «Отмена»", 12)
    # И Escape, и «Отмена» удаления не делают, а дальше нужен открытый диалог:
    # подтверждение поднимается заново тем же Del.
    s.click(s.reveal_row("Л", "gui-file.txt"))
    s.keys("{DELETE}")
    s.wait(lambda: s.dialog("Переместить в корзину?") is not None, "повторное подтверждение", 12)

    s.press_button("В корзину", title="Переместить в корзину?")
    s.wait(lambda: not (SRC / "gui-file.txt").exists(), "файл исчез с диска", 30)
    r.check("G3 клавиши", "удаление по Del убрало файл с диска", not (SRC / "gui-file.txt").exists())
    r.check("G3 клавиши", "журнал заполнен после операций", len(s.log_lines()) >= 3, f"строк: {len(s.log_lines())}")
    s.evidence("g3")


# -------------------------------------------------------------------- G.4 передача

def g4_transfer(s: Surface, r: Report) -> None:
    s.set_path("Л", str(SRC))
    s.set_path("П", str(DST))
    r.check("G4 передача", "правая панель открыла приёмник",
            s.path_of("П").lower().endswith(r"\gui\dst"), s.path_of("П"))

    # Конфликт: alpha.txt уже есть в приёмнике. Диалог уровня Total Commander
    # (строка 2.2) показывает пару объектов и решает по каждому имени отдельно.
    CONFLICT = "Имена уже заняты"

    def conflict_body() -> str:
        node = s.dialog(CONFLICT, partial=True)
        return s.dialog_texts(node) if node else ""

    s.click(s.row("Л", "alpha.txt"))
    s.keys("{F5}")
    s.wait(lambda: s.dialog(CONFLICT, partial=True) is not None, "диалог конфликта", 25)
    body = conflict_body()
    r.check("G4 передача", "конфликт описан словами, а не молчанием",
            "Имена уже заняты в" in body, " / ".join(body.splitlines())[:160])
    r.check("G4 передача", "диалог показывает два объекта бок о бок",
            all(word in body for word in ("источник", "приёмник", fmt_size(SRC / "alpha.txt"), fmt_size(DST / "alpha.txt"))),
            " / ".join(body.splitlines())[:200])
    s.press_button("Сравнить", title=CONFLICT, partial=True)
    s.wait(lambda: "содержимое" in conflict_body(), "вердикт сравнения", 40)
    verdict = [line for line in conflict_body().splitlines() if "содержимое" in line]
    r.check("G4 передача", "сравнение по содержимому называет разницу",
            bool(verdict) and "различается" in verdict[0], str(verdict[:1]))

    # Решение по умолчанию — «пропустить»: диалог не имеет права молча трогать цель.
    r.check("G4 передача", "по умолчанию занятое имя предлагается пропустить",
            "пропустится: 1" in body and "заменится: 0" in body, " / ".join(body.splitlines())[-120:])
    s.press_button("Применить", title=CONFLICT, partial=True)
    time.sleep(1.5)
    r.check("G4 передача", "пропуск конфликта не перезаписал цель",
            read(DST / "alpha.txt") == "СТАРЫЙ ФАЙЛ\n", read(DST / "alpha.txt"))
    r.check("G4 передача", "пропуск попал в журнал",
            any("уже в приёмнике" in line for line in s.log_lines()), str(s.log_lines()[-3:]))

    # «Новое имя»: предложение `база (1).расш` уезжает в приёмник, занятое остаётся.
    s.click(s.row("Л", "alpha.txt"))
    s.keys("{F5}")
    s.wait(lambda: s.dialog(CONFLICT, partial=True) is not None, "диалог конфликта с полем имени", 25)
    s.press_button("Новое имя", title=CONFLICT, partial=True)
    s.wait(lambda: "получит новое имя: 1" in conflict_body(), "поле нового имени", 15)
    box = s.dialog_field(CONFLICT, partial=True)
    suggested = s.value(box)
    r.check("G4 передача", "диалог сам предлагает свободное имя",
            suggested == "alpha (1).txt", suggested)
    s.press_button("Применить", title=CONFLICT, partial=True)
    s.wait(lambda: s.dialog("Скопировать?") is not None, "подтверждение передачи с новым именем", 20)
    s.press_button("Скопировать", title="Скопировать?")
    s.wait(lambda: (DST / "alpha (1).txt").exists(), "новый объект в приёмнике", 45)
    r.check("G4 передача", "новое имя положило источник, занятое осталось целым",
            read(DST / "alpha (1).txt") == read(SRC / "alpha.txt") and read(DST / "alpha.txt") == "СТАРЫЙ ФАЙЛ\n",
            f"alpha (1).txt: {read(DST / 'alpha (1).txt')[:24]!r}, alpha.txt: {read(DST / 'alpha.txt')[:24]!r}")

    # Тот же конфликт, но «Перезаписать всё»: цель получает содержимое источника.
    s.click(s.row("Л", "alpha.txt"))
    s.keys("{F5}")
    s.wait(lambda: s.dialog(CONFLICT, partial=True) is not None, "повторный диалог конфликта", 25)
    s.press_button("Перезаписать всё", title=CONFLICT, partial=True)
    s.wait(lambda: s.dialog("Скопировать?") is not None, "подтверждение передачи", 20)
    note = [row["name"] for row in s.find_all(type="Text") if "будут заменены" in row["name"]]
    r.check("G4 передача", "подтверждение честно говорит о замене", bool(note), str(note[:1]))
    s.press_button("Скопировать", title="Скопировать?")
    s.wait(lambda: read(DST / "alpha.txt") == read(SRC / "alpha.txt"), "содержимое цели обновилось", 45)
    r.check("G4 передача", "перезапись донесла содержимое источника",
            read(DST / "alpha.txt") == read(SRC / "alpha.txt"), read(DST / "alpha.txt")[:40])
    s.wait(lambda: any("готово, шагов" in line for line in s.log_lines()), "итог задачи в журнале", 30)
    r.check("G4 передача", "задача завершилась строкой «готово, шагов»",
            any("готово, шагов" in line for line in s.log_lines()), str(s.log_lines()[-3:]))
    leftovers = [p.name for p in DST.iterdir() if p.name.startswith(".filer-stage-")]
    r.check("G4 передача", "временные каталоги не остались в приёмнике", not leftovers, str(leftovers))
    r.check("G4 передача", "источник при копировании цел", (SRC / "alpha.txt").exists())

    # Передача без конфликта: диалог обещает no-clobber.
    s.click(s.row("Л", "bravo.txt"))
    s.keys("{F5}")
    s.wait(lambda: s.dialog("Скопировать?") is not None, "подтверждение без конфликта", 25)
    plain = [row["name"] for row in s.find_all(type="Text") if "не будут перезаписаны" in row["name"]]
    r.check("G4 передача", "no-clobber обещан текстом диалога", bool(plain), str(plain[:1]))
    s.press_button("Скопировать", title="Скопировать?")
    s.wait(lambda: (DST / "bravo.txt").exists(), "bravo.txt в приёмнике", 45)
    r.check("G4 передача", "bravo.txt скопирован в приёмник", (DST / "bravo.txt").exists())

    # Крупный файл: задача попадает на вкладку «Задачи», размер на диске
    # совпадает. Вкладка подписана без счётчика, пока задач нет: значок числа
    # активных задач рендерится только при activeCount > 0
    # (`src/components/BottomDock.tsx:44-47`), а первой строкой таблицы идёт
    # заголовок задачи из фронтенда (`src-tauri/src/jobs.rs` `JobEvent.title`,
    # #213) — метка шага уехала во вторую строку.
    s.wait(lambda: s.reveal_row("Л", "big.bin") is not None, "big.bin в списке", 20)
    s.click(s.reveal_row("Л", "big.bin"))
    s.keys("{F5}")
    s.wait(lambda: s.dialog("Скопировать?") is not None, "подтверждение крупного файла", 25)
    s.press_button("Скопировать", title="Скопировать?")

    def visible_in_tasks() -> bool:
        # Либо счётчик на вкладке («Задачи 1» — BottomDock.tsx:44-47), либо
        # строка в активном состоянии (TasksPanel.tsx:14-23).
        tabs = [row["name"] for row in s.find_all(type="Button") if "адач" in row["name"]]
        if any(name.strip() != "Задачи" for name in tabs):
            return True
        return any(row["name"] in ACTIVE_STATES for row in s.find_all(type="Text"))

    try:
        s.wait(visible_in_tasks, "задача живёт во вкладке задач", 4)
        seen_live = True
    except TimeoutError:
        seen_live = False
    tab = s.find(type="Button", contains="Задачи")
    if tab is not None:
        s.click(tab)
        time.sleep(0.8)
    steps = [row["name"] for row in s.find_all(type="DataItem") if "шагов" in row["name"]]
    done = [row["name"] for row in s.find_all(type="DataItem") if row["name"] in ("Готово", "Ошибка")]
    r.check("G4 передача", "копирование видно во вкладке задач", seen_live,
            f"вкладки: {[row['name'] for row in s.find_all(type='Button') if 'адач' in row['name']][:2]}")
    r.check("G4 передача", "строка задачи несёт счётчик шагов и состояние",
            bool(steps) and bool(done), f"шаги: {steps[:2]} · состояния: {done[:3]}")
    # Строка DataItem объединяет обе строки первой колонки: заголовок задачи из
    # фронтенда (`JobEvent.title`, #213) и метку текущего шага. Имя объекта должно
    # быть видно именно в заголовке — метка шага его не содержит.
    named = [name for name in steps if "big.bin" in name]
    r.check("G4 передача", "строка задачи называет передаваемый объект", bool(named),
            f"строк с «big.bin»: {named[:1] or 'нет'} · первая строка: {steps[:1]}")
    s.evidence("g4-tasks")
    show_journal(s)
    s.wait(lambda: (DST / "big.bin").exists() and (DST / "big.bin").stat().st_size == BIG_BYTES,
           "крупный файл целиком в приёмнике", 180)
    size = (DST / "big.bin").stat().st_size if (DST / "big.bin").exists() else -1
    r.check("G4 передача", "размер скопированного файла совпадает",
            size == BIG_BYTES, f"{size} Б против {BIG_BYTES} Б")
    s.evidence("g4")

    # F6 — перемещение каталога: приёмник получает объект, источник его теряет.
    s.set_path("Л", str(SRC))
    s.wait(lambda: s.reveal_row("Л", "sub") is not None, "sub в списке источника", 20)
    s.click(s.reveal_row("Л", "sub"))
    s.keys("{F6}")
    s.wait(lambda: s.dialog("Переместить?") is not None, "подтверждение перемещения", 25)
    moved_text = [row["name"] for row in s.find_all(type="Text") if "Переместить" in row["name"]]
    r.check("G4 передача", "F6 спрашивает именно о перемещении", bool(moved_text), str(moved_text[:1]))
    s.press_button("Переместить", title="Переместить?")
    s.wait(lambda: (DST / "sub").is_dir() and not (SRC / "sub").exists(), "каталог перемещён", 45)
    r.check("G4 передача", "F6 переместил каталог, а не скопировал",
            (DST / "sub").is_dir() and not (SRC / "sub").exists(),
            f"источник: {sorted(p.name for p in SRC.iterdir())}")
    r.check("G4 передача", "вложенный файл доехал до приёмника",
            (DST / "sub" / "one.txt").exists(), str(sorted(p.name for p in (DST / "sub").iterdir())))
    r.check("G4 передача", "источники не пострадали после копирования",
            (SRC / "alpha.txt").exists() and (SRC / "bravo.txt").exists(),
            str(sorted(p.name for p in SRC.iterdir())))
    s.evidence("g4-move")


# --------------------------------------------------------- G.5 системное контекстное меню

def open_os_menu(s: Surface) -> tuple[bool, str]:
    """Правый клик по файлу → «Система» → «Стандартное меню ОС…» → окно `#32768`.

    Второй элемент — где путь оборвался: без раскрытия группы «Система» пункт
    «Стандартное меню ОС…» в дереве не виден (`src/lib/contextMenu.ts:176`), а без
    маршрутизации сообщений меню окно оболочки не появляется вовсе (#206).
    """
    s.click(s.row("Л", "alpha.txt"), right=True)
    time.sleep(1.0)
    group = [row for row in s.find_all(type="MenuItem", name="Система") if row["rect"][0] > 400]
    if not group:
        return False, "группа «Система» не найдена в дереве"
    hover(group[0]["rect"])
    time.sleep(1.2)
    item = s.find(type="MenuItem", name="Стандартное меню ОС…")
    if item is None:
        return False, "подменю «Система» не раскрылось"
    s.click(item)
    pid = s.proc.pid
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline and not menu_handles(pid):
        time.sleep(0.2)
    shown = bool(menu_handles(pid))
    return shown, "окно меню появилось" if shown else "команда отправлена, окно меню не появилось"


def g5_shell_menu(s: Surface, r: Report) -> None:
    """Правый клик: сначала собственное меню приложения, внутри него — меню ОС.

    Порядок 2026-12-04 сверен с кодом: контекстный рендерит `MenuSurface`
    (`src/components/MenuSurface.tsx:63`, `role="menu"`), а нативный
    `IContextMenu` вызывается пунктом «Стандартное меню ОС…»
    (`src/lib/contextMenu.ts:176`, `src/components/FilePanel.tsx:1567`).
    """
    from pywinauto import Desktop

    def menu_items() -> list[str]:
        return sorted({row["name"] for row in s.find_all(type="MenuItem") if row["name"]})

    # В покое дерево отдаёт 7 MenuItem: шесть групп строки меню («Файл», «Перейти»,
    # «Команды», «Вид», «Закладки», «Справка») плюс «Система» —
    # это системное меню самого окна (узел 33×33 в левом верхнем углу), оно
    # присутствует всегда и путается с группой контекстного меню. Снимок покоя
    # делаем до правого клика: иначе за базовую линию принимается уже раскрытое
    # меню, и сравнение «меню открылось» теряет смысл.
    s.set_path("Л", str(SRC))
    s.click(s.row("Л", "alpha.txt"))
    rest = menu_items()
    s.click(s.row("Л", "alpha.txt"), right=True)
    time.sleep(1.2)
    names = menu_items()
    r.check("G5 меню", "правый клик открывает меню приложения", len(names) > len(rest) + 10,
            f"пунктов: {len(names)}, в покое: {len(rest)}")
    # Имена пунктов несут подсказку клавиши: «Копировать F5», «Свойства Alt+Enter».
    wanted = ("Открыть Enter", "Открыть с помощью…", "Копировать F5", "Переместить F6")
    missing = [label for label in wanted if label not in names]
    r.check("G5 меню", "в меню есть передачные пункты и подменю системы", not missing,
            f"нет: {missing}")
    s.evidence("g5-app-menu")

    s.keys("{ESC}")
    time.sleep(0.6)
    r.check("G5 меню", "Esc закрывает меню приложения", menu_items() == rest,
            f"пунктов после Esc: {len(menu_items())}")

    s.click(s.row("Л", "alpha.txt"), right=True)
    time.sleep(1.0)
    group = [row for row in s.find_all(type="MenuItem", name="Система") if row["rect"][0] > 400]
    win_bottom = s.win.rectangle().bottom
    r.check("G5 меню", "последний пункт меню умещается в окне",
            bool(group) and group[0]["rect"][3] <= win_bottom,
            f"низ пункта {group[0]['rect'][3] if group else 'нет узла'} против низа окна {win_bottom}")

    # Проверка закрытой #211: раньше оболочка меню жалась в 70vh, а слушатель
    # `scroll` на document с capture реагировал и на собственную прокрутку.
    # End переводит фокус на последний пункт, браузер прокручивает контейнер — и
    # до этого меню схлопывалось. Теперь потолок — `100vh - 16px`, а прокрутка
    # внутри оболочки закрытия не вызывает.
    s.keys("{END}")
    time.sleep(0.8)
    after_end = menu_items()
    r.check("G5 меню", "End не закрывает меню, а доводит фокус до последнего пункта",
            len(after_end) > len(rest), f"пунктов: {len(names)} → {len(after_end)}")
    s.keys("{ESC}")
    time.sleep(0.4)

    # Пункт «Стандартное меню ОС…» живёт ниже передачных пунктов, то есть за
    # нижним краем окна: после #211 он достижим, и #206 получает живую проверку.
    # Пункт берём мышью, а не клавиатурой: навигация по меню идёт через `focus()`,
    # который у невидимого пункта прокручивает список панелей под курсором.
    closed_before = close_fixture_windows()
    handles = {win.handle for win in Desktop(backend="uia").windows()}
    s.click(s.row("Л", "alpha.txt"), right=True)
    time.sleep(1.0)
    item = s.find(type="MenuItem", name="Открыть с помощью…")
    if item is not None:
        s.click(item)
    opened = None
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline and opened is None:
        fresh = [win for win in Desktop(backend="uia").windows() if win.handle not in handles]
        opened = fresh[0] if fresh else None
        if opened is None:
            time.sleep(0.5)
    r.check("G5 меню", "«Открыть с помощью…» поднимает диалог ОС", opened is not None,
            f"{opened.element_info.class_name if opened else ''} | "
            f"{opened.element_info.name if opened else 'новое окно не появилось'}"
            + (f" | сняты окна прошлых прогонов: {closed_before}" if closed_before else ""))
    if opened is not None:
        try:
            opened.close()
        except Exception:  # noqa: BLE001 - диалог мог закрыться сам
            pass
    time.sleep(1.0)
    r.check("G5 меню", "после диалога «Открыть с помощью…» приложение живо",
            s.win.is_visible() and s.win.is_enabled(), s.status("Л"))
    # #206: нативное `IContextMenu` раскрывает вложенные глаголы, только если
    # `WM_INITMENUPOPUP`/`WM_MEASUREITEM`/`WM_DRAWITEM` доходят до
    # `IContextMenu2`/`IContextMenu3`, а `Esc` и клик мимо требуют окна-владельца в
    # переднем плане. Признак подменю из UIA не читается (замер 05.12.2026:
    # `get_expand_state()` отдаёт `None`/`False` у пунктов, которые раскрываются),
    # поэтому надёжный способ один: наведение и счёт окон `#32768`.
    os_shown, os_reason = open_os_menu(s)
    # Клавиши и клики шлём напрямую (`send_keys`/`mouse.click`), а не через
    # `Surface.keys`/`Surface.click`: они активируют окно Filer, а это само по себе
    # закрывает меню — проверка закрытия по `Esc` перестала бы что-либо проверять.
    from pywinauto import keyboard as kb
    from pywinauto import mouse as pointer

    pid = s.proc.pid
    r.check("G5 меню ОС", "путь «Система» → «Стандартное меню ОС…» открывает меню оболочки",
            os_shown and len(menu_handles(pid)) == 1,
            f"{os_reason}, окон меню: {len(menu_handles(pid))}")
    # Служебное окно-владелец нужно только для приёма сообщений меню. С заголовком и
    # без `WS_EX_TOOLWINDOW` оно попадало в Alt+Tab, а панель задач показывала
    # «запущенных окон: 2» на всё время открытого меню (#206, замер 05.12.2026).
    owner_rows = [row for row in alt_tab_titles() if "FilerShellMenuOwner" in row]
    r.check("G5 меню ОС", "окно-владельца меню не видно в Alt+Tab и на панели задач",
            not owner_rows, f"лишние записи: {owner_rows[:2]}")
    verbs = os_menu_items(menu_windows(pid)[0]) if menu_windows(pid) else []
    r.check("G5 меню ОС", "глаголы оболочки читаются из UIA", len(verbs) > 3,
            f"глаголов: {len(verbs)}")
    nested = 0
    for item in verbs[:12]:
        if not menu_handles(pid):
            break
        hover(item)
        time.sleep(0.6)
        if len(menu_handles(pid)) > 1:
            nested += 1
    r.check("G5 меню ОС", "наведение раскрывает вложенный глагол (#206)", nested > 0,
            f"наведено {min(len(verbs), 12)} пунктов, раскрыто подменю: {nested}")
    # Закрываем кликом вне меню: цель — координата строки списка, окно не
    # активируем, иначе закрытие припишем активации, а не клику.
    away = s.row("Л", "alpha.txt") or s.find(type="List", contains="Содержимое каталога")
    if menu_handles(pid) and away is not None:
        pointer.click(coords=tuple(away["center"]))
        time.sleep(0.8)
    r.check("G5 меню ОС", "клик вне меню его закрывает", not menu_handles(pid),
            f"окон после клика: {len(menu_handles(pid))}, цель клика: "
            f"{away['name'][:28] if away else 'не найдена'}")

    again, again_reason = open_os_menu(s)
    still_open = len(menu_handles(pid))
    kb.send_keys("{ESC}")
    time.sleep(0.8)
    r.check("G5 меню ОС", "Esc закрывает меню оболочки", still_open and not menu_handles(pid),
            f"окон до: {still_open}, после: {len(menu_handles(pid))}, повтор: {again_reason}")
    # Падение сборки после закрытия меню — отдельный дефект (0xC0000374): без этой
    # проверки оно выглядело бы как «панель не найдена в дереве» следующим шагом.
    alive = s.proc is not None and s.proc.poll() is None
    r.check("G5 меню ОС", "после меню оболочки приложение живо", alive,
            f"код выхода: {None if s.proc is None else s.proc.returncode}")
    s.evidence("g5")


def g6_shell_open(s: Surface, r: Report) -> None:
    """Enter у файла должен реально запустить обработчик ОС.

    Единственная проверка, где эффект уходит за пределы окна Filer: шаг строится
    как `Start-Process`, и в собранном билде падал на имени параметра.
    """
    from pywinauto import Desktop

    s.set_path("Л", str(SRC))
    s.click(s.row("Л", "alpha.txt"))
    close_fixture_windows()

    def app_windows() -> dict:
        """{хэндл: (pid, заголовок)} верхних окон без Filer и оболочки рабочего стола.

        Ключ — окно, а не процесс: редакторы вроде Notepad++ держат один процесс
        на все документы, и по pid новое окно было бы не видно.
        """
        own = {p.pid for p in psutil.process_iter(["name"])
               if (p.info["name"] or "").lower() in ("filer.exe", "explorer.exe")}
        found: dict = {}
        for win in Desktop(backend="uia").windows():
            try:
                if win.process_id() in own or not win.is_visible():
                    continue
                found[win.handle] = (win.process_id(), (win.element_info.name or "").strip())
            except Exception:  # noqa: BLE001 - окно закрылось во время обхода
                continue
        return found

    before = app_windows()
    s.keys("{ENTER}")
    try:
        s.wait(lambda: bool(shown_windows(app_windows())),
               "обработчик ОС показал файл фикстуры", 30)
    except TimeoutError:
        pass
    after = app_windows()
    named = shown_windows(after)
    r.check("G6 открытие", "Enter открыл файл оболочкой ОС", bool(named),
            f"окна с путём фикстуры: {list(named.items())[:2]} | "
            f"новых хэндлов: {len([h for h in after if h not in before])}")
    # Журнал читается только на своей вкладке: на «Задачах» док отдаёт
    # DataItem-таблицу, и текстовые строки шага там отсутствуют в принципе.
    show_journal(s)
    s.wait(lambda: any("Открыть" in line for line in s.log_lines()),
           "шаг открытия попал в журнал", 20)
    open_lines = [line for line in s.log_lines() if "Открыть" in line]
    r.check("G6 открытие", "журнал сообщает об успехе, а не о падении шага",
            not any("ошибк" in line.lower() or "не содержит" in line for line in open_lines),
            str(open_lines[-3:]))
    r.check("G6 открытие", "сбоившиеся шаги не оставляют диалога", not s.dialog_open(),
            s.status("Л"))
    s.evidence("g6-open")

    # Закрываем по заголовку, а не по списку новых хэндлов: окно переиспользованного
    # редактора не попало бы в новые, и вкладка с фикстурой осталась бы открытой.
    close_fixture_windows()
    time.sleep(1.5)
    r.check("G6 открытие", "закрытое окно приложения не мешает Filer",
            s.win.is_visible() and s.win.is_enabled(), s.win.window_text())

    # Повтор того же файла: второй Enter не должен ронять интерфейс Filer.
    s.click(s.row("Л", "alpha.txt"))
    s.keys("{ENTER}")
    time.sleep(4.0)
    again = [handle for handle in app_windows() if handle not in before]
    r.check("G6 открытие", "повторное открытие не ломает интерфейс",
            s.win.is_visible() and "alpha.txt" in s.list_names("Л"),
            f"окон приложения открыто: {len(again)}")
    s.evidence("g6")


# ------------------------------------------------------ G.7 удалённая панель по SSH

DIALOG_TITLES = ("Имена уже заняты", "Скопировать?", "Переместить?")


def dialog_title(s: Surface) -> str | None:
    """Заголовок открытого диалога подтверждения из известных.

    Нужно именно как разбор: если сетевая передача спрашивает по-другому,
    проверка обязана показать список кнопок, а не упасть на первом заголовке.
    Диалог конфликта называет счётчик в заголовке («· 3 объекта»), поэтому сверка
    по началу строки, иначе сетевой конфликт выглядел бы как отсутствие вопроса.
    """
    return next((title for title in DIALOG_TITLES if s.dialog(title, partial=True) is not None), None)


def cancel_button_for(s: Surface, needle: str) -> dict | None:
    """Кнопка отмены той строки задачи, где упомянут объект.

    Во вкладке уже лежат завершённые задачи G4, поэтому брать первую кнопку
    нельзя: она относится к другой строке.
    """
    rows = [row for row in s.find_all(type="DataItem") if needle in row["name"]]
    if not rows:
        return None
    band = rows[0]["rect"]
    middle = (band[1] + band[3]) // 2
    height = max(16, band[3] - band[1])
    return next((btn for btn in s.find_all(type="Button", contains="Отменить")
                 if abs((btn["rect"][1] + btn["rect"][3]) // 2 - middle) <= height), None)


def g7_remote(s: Surface, r: Report) -> None:
    if not remote_ready():
        r.check("G7 удалённая панель", "тестовый Mac доступен по ssh", False,
                f"алиас {REMOTE_HOST} не отвечает: сценарий не выполнен")
        return
    try:
        prepare_remote_fixtures()
    except Exception as error:  # noqa: BLE001 - отказ сети виден в отчёте строкой
        r.check("G7 удалённая панель", "фикстуры созданы на Mac", False,
                f"{type(error).__name__}: {error}")
        return
    r.check("G7 удалённая панель", "фикстуры созданы на Mac", True,
            f"{REMOTE_ROOT}/gui-src")

    # Вход и листинг. 90 с — запас на медленный канал: первый заход держит
    # рукопожатие ssh, дальше панель уже прогрета.
    s.set_path("П", REMOTE_SRC, timeout=90)
    r.check("G7 удалённая панель", "панель открыла удалённый каталог по SSH",
            "gui-src" in s.path_of("П"), s.path_of("П"))
    names = s.list_names("П")
    r.check("G7 удалённая панель", "удалённые объекты видны в списке",
            {"g7-alpha.txt", "g7-bravo.txt", "sub-g7", "big-g7.bin"} <= set(names), str(names))
    labels = {row["name"] for row in s.find_all(type="Text")}
    r.check("G7 удалённая панель", "панель называет соединение, а не притворяется локальной",
            any("SSH" in label and REMOTE_HOST in label for label in labels),
            str([label for label in labels if "SSH" in label][:2]))

    s.click(s.row("П", "g7-alpha.txt"))
    r.check("G7 удалённая панель", "выделение удалённого файла называет размер",
            "Выделено: 1 объект" in s.status("П"), s.status("П"))

    # Вложенный каталог: отдельный заход `ssh`, а не локальный кэш.
    s.click(s.row("П", "sub-g7"), double=True)
    s.wait(lambda: "nested.txt" in s.list_names("П"), "вложенный удалённый каталог открыт", 60)
    r.check("G7 удалённая панель", "двойной клик открывает вложенный удалённый каталог",
            "nested.txt" in s.list_names("П"), str(s.list_names("П")))
    s.keys("{BACKSPACE}")
    s.wait(lambda: s.path_of("П").rstrip("/").endswith("gui-src"), "подъём на уровень", 60)
    r.check("G7 удалённая панель", "Backspace поднимает из удалённого каталога",
            s.path_of("П").rstrip("/").endswith("gui-src"), s.path_of("П"))

    # Скачивание: приёмник локальный, проверка байтов — на диске Windows.
    s.set_path("Л", str(DST), timeout=40)
    s.click(s.row("П", "g7-alpha.txt"))
    s.keys("{F5}")
    s.wait(lambda: s.dialog_open(), "подтверждение сетевой передачи", 60)
    title = dialog_title(s)
    r.check("G7 удалённая панель", "сетевая передача спрашивает подтверждение",
            title is not None,
            f"заголовок: {title}; кнопки: {sorted({row['name'] for row in s.find_all(type='Button') if row['name']})[:8]}")
    if title is None:
        s.evidence("g7-no-dialog")
        return
    s.press_button("Скопировать", title=title, partial=True)
    s.wait(lambda: (DST / "g7-alpha.txt").exists(), "файл скачан в приёмник", 90)
    r.check("G7 удалённая панель", "скачанный файл совпадает по содержимому",
            read(DST / "g7-alpha.txt") == "удалённая альфа\n", read(DST / "g7-alpha.txt")[:40])
    leftovers = [p.name for p in DST.iterdir() if p.name.startswith(".filer-stage-")]
    r.check("G7 удалённая панель", "временный каталог не остался в приёмнике", not leftovers,
            str(leftovers))

    # Загрузка: проверяем байты на Mac, а не список панели — список может
    # показать объект из своего кэша.
    (DST / REMOTE_UP).write_text("загружено из Filer\n", encoding="utf-8", newline="\n")
    s.click(s.row("Л", REMOTE_UP))
    s.keys("{F5}")
    s.wait(lambda: s.dialog_open(), "подтверждение загрузки", 60)
    title = dialog_title(s)
    if title is not None:
        s.press_button("Скопировать", title=title, partial=True)
    try:
        wait_remote(f"test -f {REMOTE_ROOT}/gui-src/{REMOTE_UP} && echo yes || echo no", "yes",
                    "файл загружен на Mac", 90)
        landed = True
    except TimeoutError:
        landed = False
    r.check("G7 удалённая панель", "загрузка выложила файл на Mac", landed,
            f"ожидание {REMOTE_ROOT}/gui-src/{REMOTE_UP}")
    remote_bytes = ssh_run(f"cat {REMOTE_ROOT}/gui-src/{REMOTE_UP}") if landed else ""
    r.check("G7 удалённая панель", "загрузка донесла содержимое без изменений",
            remote_bytes == "загружено из Filer", repr(remote_bytes[:40]))
    # Метка staging кладётся рядом с каталогом приёмника (`platform::staging_parent`),
    # поэтому осадок ищем на уровень выше, а не внутри `gui-src`.
    stray = ssh_run(f"ls -a {REMOTE_ROOT} | grep '^\\.filer-stage-' || true")
    r.check("G7 удалённая панель", "после загрузки на Mac нет временных меток", not stray,
            f"{REMOTE_ROOT}: {stray!r}")
    journal = s.log_lines()
    r.check("G7 удалённая панель", "журнал называет удалённый адрес",
            any(REMOTE_HOST in line for line in journal), str(journal[-3:]))

    # Отмена длинной передачи: на замеренном канале 192 МБ идут ~15 с.
    s.click(s.row("П", "big-g7.bin"))
    s.keys("{F5}")
    s.wait(lambda: s.dialog_open(), "подтверждение крупного файла", 60)
    title = dialog_title(s)
    if title is None:
        r.check("G7 удалённая панель", "крупная сетевая передача подтверждается", False,
                "диалог не появился")
        return
    s.press_button("Скопировать", title=title, partial=True)
    tab = s.find(type="Button", contains="Задачи")
    if tab is not None:
        s.click(tab)
    s.wait(lambda: cancel_button_for(s, "big-g7.bin") is not None, "задача отменяема", 30)
    btn = cancel_button_for(s, "big-g7.bin")
    r.check("G7 удалённая панель", "сетевую задачу можно отменить из вкладки задач",
            btn is not None, f"кнопок отмены: {len(s.find_all(type='Button', contains='Отменить'))}")
    if btn is not None:
        s.click(btn)
        s.wait(lambda: any("Отменено" in row["name"] for row in s.find_all(type="DataItem")),
               "задача перешла в «Отменено»", 60)
    r.check("G7 удалённая панель", "отмена дошла до удалённой задачи",
            any("Отменено" in row["name"] for row in s.find_all(type="DataItem")),
            str([row["name"] for row in s.find_all(type="DataItem") if "big-g7" in row["name"]][:1]))
    partial = DST / "big-g7.bin"
    # -1 означает «файла нет вовсе»: обе ветки ниже честны только против полного
    # размера — доехавший целиком big-g7.bin значит, что отмена не сработала.
    size = partial.stat().st_size if partial.exists() else -1
    r.check("G7 удалённая панель", "отменённая передача не оставила итоговый файл целиком",
            size < REMOTE_BIG,
            f"{partial.name}: {size} Б против {REMOTE_BIG} Б")
    leftovers = [p.name for p in DST.iterdir() if p.name.startswith(".filer-stage-")]
    r.check("G7 удалённая панель", "после отмены в приёмнике нет временных каталогов",
            not leftovers, str(leftovers))

    s.evidence("g7")
    r.check("G7 удалённая панель", "после сетевых операций панель жива",
            s.win.is_visible() and "gui-src" in s.path_of("П"), s.path_of("П"))


SCENARIOS = {
    "G1": ("Отрисовка при запуске", g1_surface),
    "G2": ("Мышь: навигация", g2_mouse),
    "G3": ("Клавиатура панели", g3_keyboard),
    "G4": ("Передача с подтверждением", g4_transfer),
    "G5": ("Системное контекстное меню", g5_shell_menu),
    "G6": ("Открытие файла оболочкой ОС", g6_shell_open),
    "G7": ("Удалённая панель по SSH", g7_remote),
}


def main() -> int:
    parser = argparse.ArgumentParser(description="живые интерфейсные проверки Filer")
    parser.add_argument("--exe", default=str(DEFAULT_EXE))
    parser.add_argument("--only", default="", help="сценарии через запятую: G2,G4")
    parser.add_argument("--keep", action="store_true", help="не закрывать приложение после прогона")
    parser.add_argument("--no-fixtures", action="store_true", help="не пересоздавать фикстуры")
    args = parser.parse_args()

    if not args.no_fixtures:
        prepare_fixtures()

    selected = [key.strip().upper() for key in args.only.split(",") if key.strip()] or list(SCENARIOS)
    unknown = [key for key in selected if key not in SCENARIOS]
    if unknown:
        parser.error(f"неизвестные сценарии: {', '.join(unknown)}")

    report = Report(name="report")
    started = time.monotonic()
    moving, detail = input_probe()
    report.add("Среда", "синтетическая мышь двигается", moving, detail)
    if not moving:
        # Поднятое чужое окно foreground (UIPI) обесценивает все кликовые проверки:
        # запускать приложение и писать 90 падений вместо одной честной строки —
        # значит потом разбирать отчёт, где продукт ни при чём (замер 05:31).
        report.write()
        print(f"прогон невозможен: {detail}", file=sys.stderr)
        return 1
    with Surface(exe=Path(args.exe), keep=args.keep) as surface:
        for key in selected:
            title, body = SCENARIOS[key]
            scenario(surface, report, f"{key} {title}", body)
        if not args.keep:
            surface.evidence("final")
    report.add("Итог", "прогон завершён", True, f"{time.monotonic() - started:.1f} с")
    report.write()
    return 0 if all(row["ok"] for row in report.rows) else 1


if __name__ == "__main__":
    raise SystemExit(main())
