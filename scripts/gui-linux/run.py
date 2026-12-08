#!/usr/bin/env python3
"""Живой GUI-контур Filer на Linux: AT-SPI наблюдает, xdotool водит, scrot снимает.

Проверяет собранный бинарник (`src-tauri/target/release/filer`) в настоящем
сеансе Xfce, а не юнит-тесты: на Linux WebKitGTK отдаёт DOM WebView в дерево
доступности, поэтому ассерты идут по ролям и подписям интерфейса, а не по
пикселям. Уникальная для Linux часть — корзина `gio trash`: на Windows и macOS
её не снять.
"""

import os
import subprocess
import sys
import time
from pathlib import Path

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

HOME = Path.home()
SRC = Path(os.environ.get("FILER_LINUX_REMOTE", ".filer-src")).expanduser()
BIN = SRC / "src-tauri/target/release/filer"
SANDBOX = SRC / ".sandbox/filer-x-check/gui-linux"
SHOTS = Path("/tmp/filer-linux-gui")
APP_NAME = "filer"
WINDOW_NAME = "Filer"

# Сеанс берём у lightdm: tart exec приходит с голым окружением, и без этих
# переменных приложение стартует без D-Bus и не регистрируется в AT-SPI.
SESSION_ENV = {
    "DISPLAY": ":0",
    "XAUTHORITY": str(HOME / ".Xauthority"),
    "DBUS_SESSION_BUS_ADDRESS": f"unix:path=/run/user/{os.getuid()}/bus",
    "GTK_MODULES": "gail:atk-bridge",
    "NO_AT_BRIDGE": "0",
    "ACCESSIBILITY_ENABLED": "1",
}
for key, value in SESSION_ENV.items():
    os.environ.setdefault(key, value)

results = []


def check(name):
    def wrap(func):
        def runner():
            started = time.time()
            try:
                detail = func()
                row = ("OK", name, detail or "", time.time() - started)
            except Exception as error:  # noqa: BLE001 - прогон обязан дойти до конца
                row = ("FAIL", name, f"{type(error).__name__}: {error}", time.time() - started)
            results.append(row)
            # Строка печатается сразу: отчёт копится до конца прогона, и у
            # оборванного соединения не видно ни одной проверки (замер 06.12.2026 —
            # лог из трёх служебных строк при зелёном прогоне).
            print_row(row)

        runner.__name__ = func.__name__
        return runner

    return wrap


def print_row(row):
    kind, name, detail, seconds = row
    print(f"{name:<38} {kind:<6} {detail} ({seconds:.2f} с)", flush=True)


def shell(args):
    return subprocess.run(args, capture_output=True, text=True, timeout=60)


def desktop():
    return Atspi.get_desktop(0)


def app_root():
    for index in range(desktop().get_child_count()):
        app = desktop().get_child_at_index(index)
        if app is not None and (app.get_name() or "") == APP_NAME:
            return app
    return None


def walk(node, depth=0, limit=16):
    if node is None or depth > limit:
        return
    try:
        yield node
        count = node.get_child_count()
    except Exception:  # noqa: BLE001 - узел мог исчезнуть между запросами
        return
    for child in range(count):
        try:
            yield from walk(node.get_child_at_index(child), depth + 1, limit)
        except Exception:  # noqa: BLE001
            continue


def find(role, name=None, root=None, contains=False):
    for node in walk(root if root is not None else app_root()):
        try:
            if node.get_role_name() != role:
                continue
            text = node.get_name() or ""
        except Exception:  # noqa: BLE001
            continue
        if name is None or (contains and name in text) or (not contains and text == name):
            return node
    return None


def find_all(role, name_contains=""):
    found = []
    for node in walk(app_root()):
        try:
            if node.get_role_name() == role and name_contains in (node.get_name() or ""):
                found.append(node)
        except Exception:  # noqa: BLE001
            continue
    return found


def wait_for(predicate, timeout=8.0, step=0.25):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(step)
    return None


def extents(node):
    box = node.get_extents(Atspi.CoordType.SCREEN)
    return box.x, box.y, box.width, box.height


def click_at(node):
    x, y, width, height = extents(node)
    if width <= 0 or height <= 0:
        raise AssertionError("у узла нулевые координаты, кликнуть некуда")
    shell(["xdotool", "mousemove", str(x + width // 2), str(y + height // 2), "click", "1"])
    return "click"


def activate(node):
    """Действие узла, а если действий нет - настоящий клик по центру."""
    try:
        count = node.get_n_actions()
    except Exception:  # noqa: BLE001
        count = 0
    if count:
        node.do_action(0)
        return "do_action"
    return click_at(node)


def window_id():
    out = shell(["wmctrl", "-lp"]).stdout
    for line in out.splitlines():
        parts = line.split(None, 4)
        if len(parts) == 5 and parts[4] == WINDOW_NAME:
            return parts[0]
    return None


def focus_window():
    win = wait_for(window_id, timeout=10.0)
    if win is None:
        raise AssertionError(f"окно {WINDOW_NAME} не появилось в wmctrl")
    shell(["wmctrl", "-a", WINDOW_NAME])
    shell(["xdotool", "windowactivate", "--sync", win])
    return win


def type_text(text, delay=45):
    shell(["xdotool", "type", "--delay", str(delay), text])


def press_key(key):
    shell(["xdotool", "key", key])


HOTKEY_CHANNEL = "xfce4-keyboard-shortcuts"
WM_F8_PATHS = ["/xfwm4/custom/<Primary>F8", "/xfwm4/default/<Primary>F8"]
wm_saved = []


def console_tty():
    """Номер VT, на котором живёт X-сервер (`tty7` → `7`)."""
    out = shell(["bash", "-lc", "ps -o tty= -p $(pgrep -x Xorg | head -1)"]).stdout
    digits = "".join(char for char in out if char.isdigit())
    return digits or "7"


def wake_console():
    """Возвращает консоль на VT с X и выключает гашение экрана.

    Замер 06.12.2026: когда активную сессию перехватывает greeter lightdm, X
    остаётся на неактивном VT. Кадр тогда однородный (2 382 Б вместо 103 КБ), а
    проверки, которым нужен ввод, падают одна за другой; после `chvt` те же
    проверки зелёные. Без этой будки прогон даёт семь красных строк вместо
    одной причины.
    """
    shell(["sudo", "chvt", console_tty()])
    for args in (["xset", "s", "off"], ["xset", "-dpms"], ["xset", "s", "reset"]):
        shell(args)
    time.sleep(0.6)


def wm_hotkey_owner():
    owners = []
    for path in WM_F8_PATHS:
        proc = shell(["xfconf-query", "-c", HOTKEY_CHANNEL, "-p", path])
        if proc.returncode == 0 and proc.stdout.strip():
            owners.append((path, proc.stdout.strip()))
    return owners


def free_wm_hotkey():
    """Снимает Ctrl+F8 с оконного менеджера на время прогона.

    xfwm4 вешает `<Primary>F8` на `workspace_8_key`, и клавиша до приложения не
    доходит: все остальные сочетания работают, дерево не открывается (замер
    06.12.2026). Связка лежит в канале как настоящее значение
    `/xfwm4/default/<Primary>F8` (`xfconf-query -l` её перечисляет, а
    `/xfwm4/custom/<Primary>F8` нет), поэтому `-r` по этому пути её убирает, а
    `-s` на возврате восстанавливает; в `/xfwm4/custom/…` править нечего.
    """
    global wm_saved
    wm_saved = wm_hotkey_owner()
    for path, _ in wm_saved:
        shell(["xfconf-query", "-c", HOTKEY_CHANNEL, "-p", path, "-r"])
    time.sleep(0.8)
    return [path for path, _ in wm_saved]


def restore_wm_hotkey():
    for path, value in wm_saved:
        shell(["xfconf-query", "-c", HOTKEY_CHANNEL, "-p", path, "-t", "string", "-s", value, "-n"])


def focused_entries():
    hits = []
    for node in walk(app_root()):
        try:
            if node.get_role_name() == "entry" and node.get_state_set().contains(Atspi.StateType.FOCUSED):
                hits.append(node.get_name() or "")
        except Exception:  # noqa: BLE001 - узел мог исчезнуть между запросами
            continue
    return hits


def launch_app():
    if not BIN.exists():
        raise AssertionError(f"нет бинарника {BIN}: сначала npx tauri build --no-bundle в госте")
    shell(["pkill", "-f", str(BIN)])
    # Ждём фактического ухода старого процесса, а не 1.5 с вслепую: `pkill`
    # возвращается до снятия pid, и за это окно второй инстанс успевает
    # зарегистрироваться в AT-SPI первым. Замер 06.12.2026: прогон поверх
    # leftover-инстанса (pid 27182) дал FAIL «приложение видно в AT-SPI» и
    # оборвался, хотя сам код продукта не менялся.
    for _ in range(40):
        if not shell(["pgrep", "-f", str(BIN)]).stdout.strip():
            break
        time.sleep(0.25)
    log = open("/tmp/filer-linux-gui/app.log", "w", encoding="utf-8")
    subprocess.Popen([str(BIN)], stdout=log, stderr=log, env=os.environ, start_new_session=True)
    if wait_for(app_root, timeout=25.0) is None:
        raise AssertionError("приложение не зарегистрировалось в AT-SPI за 25 с")
    focus_window()


def prepare_sandbox():
    if SANDBOX.exists():
        subprocess.run(["rm", "-rf", "--", str(SANDBOX)], capture_output=True)
    SANDBOX.mkdir(parents=True)
    (SANDBOX / "alpha.txt").write_text("AAA\n", encoding="utf-8")
    (SANDBOX / "beta.txt").write_text("BBB\n", encoding="utf-8")
    (SANDBOX / "gamma.txt").write_text("CCC\n", encoding="utf-8")
    # Фикстура строки 2.9: вложенные каталоги, скрытый узел (для плашки «сокрыто»)
    # и симлинк на сам корень — та петля, на которой обход обязан остановиться.
    branch = SANDBOX / "ветка"
    (branch / "вложенный").mkdir(parents=True)
    (branch / "one.txt").write_text("ONE\n", encoding="utf-8")
    (branch / "вложенный" / "two.txt").write_text("TWO\n", encoding="utf-8")
    hidden = SANDBOX / ".скрытая"
    hidden.mkdir()
    (hidden / "three.txt").write_text("THREE\n", encoding="utf-8")
    link = SANDBOX / "цикл"
    if link.is_symlink() or link.exists():
        link.unlink()
    # Цель абсолютная: `SANDBOX` здесь относительный путь («.filer-src/.sandbox/…»),
    # и симлинк на него из самой песочницы никуда не ведёт. Висячий узел Rust
    # обходит как не-каталог, и дерево показывало две ветки вместо трёх
    # (замер 06.12.2026).
    link.symlink_to(SANDBOX.resolve())


def navigate(path, entry=None):
    entry = entry if entry is not None else find("entry", "Путь")
    if entry is None:
        raise AssertionError("поле пути «Путь» не найдено в дереве")
    # Клик, а не grab_focus: ATK-запрос фокуса не переносит фокус X на второй
    # WebView-input, и текст уходил в левое поле (замер 05.12.2026 - правая
    # панель оставалась на прежнем пути).
    click_at(entry)
    time.sleep(0.5)
    press_key("ctrl+a")
    press_key("Delete")
    type_text(str(path))
    press_key("Return")
    time.sleep(1.2)


def row_of(name):
    return wait_for(lambda: find("list item", name, contains=True), timeout=6.0)


@check("приложение видно в AT-SPI")
def check_app():
    app = app_root()
    frame = find("frame", WINDOW_NAME, root=app)
    if frame is None:
        raise AssertionError("окно-фрейм «Filer» отсутствует")
    return f"приложение '{APP_NAME}', окно '{frame.get_name()}'"


@check("меню верхнего уровня")
def check_menu():
    want = ["Файл", "Перейти", "Команды", "Вид", "Закладки", "Справка"]
    got = {node.get_name() for node in find_all("menu item")}
    missing = [item for item in want if item not in got]
    if missing:
        raise AssertionError(f"нет пунктов: {', '.join(missing)}")
    return f"{len(want)} из {len(want)}"


@check("кнопки панелей")
def check_buttons():
    want = ["Наверх", "Обновить", "Новый каталог", "Поиск", "Фильтр", "Сортировка"]
    got = {node.get_name() for node in find_all("push button")}
    missing = [item for item in want if item not in got]
    if missing:
        raise AssertionError(f"нет кнопок: {', '.join(missing)}")
    return f"{len(want)} кнопок, всего в дереве {len(got)}"


@check("DOM WebView раскрыт")
def check_dom():
    doc = find("document web")
    if doc is None:
        raise AssertionError("document web отсутствует - WebView не отдаёт дерево")
    rows = len(find_all("list item"))
    if rows == 0:
        raise AssertionError("в DOM нет ни одной строки списка файлов")
    return f"document web '{doc.get_name()}', строк списка: {rows}"


@check("клавиши доходят до DOM")
def check_hotkeys():
    """Ранний гейт: погасшая консоль без него выглядит как семь красных строк."""
    focus_window()
    press_key("ctrl+F")
    if wait_for(lambda: any("Поиск" in name for name in focused_entries()), timeout=4.0) is None:
        raise AssertionError("Ctrl+F не фокусирует поле «Поиск в панели» — клавиши не доходят до WebView")
    press_key("Escape")
    focus_window()
    return "Ctrl+F перевёл фокус в поле поиска"


@check("Ctrl+F8 не занята оконным менеджером")
def check_wm_hotkey():
    free_wm_hotkey()
    if not wm_saved:
        return "связок <Primary>F8 у оконного менеджера нет"
    return f"снята на время прогона: {', '.join(f'{path} → {value}' for path, value in wm_saved)}"


@check("навигация по пути через поле «Путь»")
def check_navigate():
    navigate(SANDBOX)
    row = row_of("alpha.txt")
    if row is None:
        raise AssertionError("alpha.txt не появился после перехода в песочницу")
    return f"{SANDBOX} -> {row.get_name()}"


def is_selected(node):
    try:
        return node.get_state_set().contains(Atspi.StateType.SELECTED)
    except Exception:  # noqa: BLE001 - состояние читают не все виджеты
        return False


@check("клик по строке выделяет объект")
def check_select():
    row = row_of("alpha.txt")
    if row is None:
        raise AssertionError("строка alpha.txt пропала из дерева")
    how = activate(row)
    got = wait_for(lambda: is_selected(row_of("alpha.txt")), timeout=5.0)
    if not got:
        raise AssertionError("у строки alpha.txt не появился флаг SELECTED в дереве доступности")
    return f"{how}, SELECTED выставлен"


@check("Del -> диалог -> корзина gio")
def check_trash():
    row = row_of("beta.txt")
    if row is None:
        raise AssertionError("beta.txt не найден")
    activate(row)
    time.sleep(0.6)
    press_key("Delete")
    button = wait_for(lambda: find("push button", "В корзину"), timeout=6.0)
    if button is None:
        raise AssertionError("диалог «Переместить в корзину?» с кнопкой «В корзину» не появился")
    activate(button)
    moved = wait_for(lambda: (SANDBOX / "beta.txt").exists() is False, timeout=15.0)
    if not moved:
        raise AssertionError("файл не исчез из каталога за 15 с")
    trash = HOME / ".local/share/Trash/files/beta.txt"
    if wait_for(lambda: trash.exists(), timeout=10.0) is None:
        listing = [p.name for p in (HOME / ".local/share/Trash/files").iterdir()] if (HOME / ".local/share/Trash/files").exists() else []
        raise AssertionError(f"beta.txt не в корзине ОС: {listing[:8]}")
    return f"{SANDBOX.name}/beta.txt -> {trash}"


def app_pid():
    # Колонки `wmctrl -lp`: id, рабочий стол, pid, хост, заголовок.
    out = shell(["wmctrl", "-lp"]).stdout
    for line in out.splitlines():
        parts = line.split(None, 4)
        if len(parts) == 5 and parts[4] == WINDOW_NAME:
            return parts[2]
    return None


@check("Esc обрывает группу процессов копирования")
def check_cancel():
    """Самая дешёвая живая проверка правки 72f0f2a.

    Копирование идёт внешним процессом в собственной группе, а отмена бьёт по
    группе отрицательным pid. Без `--` перед ним procps-ng разбирает аргументы
    как две записи сигнала, выходит с кодом 0 и не убивает никого: наследник
    переживал и TERM, и эскалацию. На Windows этот же слой непроверяем, пока в
    foreground чужое возвышенное окно (#216).
    """
    big = SANDBOX / "big.bin"
    dest_dir = SRC / ".sandbox/filer-x-check/gui-linux-dst"
    # Приёмник очищается до прогона: leftover big.bin из прошлого прогона
    # поднимал диалог коллизии имён раньше «Скопировать?», и проверка
    # падала на мусоре самого прогона.
    shell(["rm", "-rf", "--", str(dest_dir)])
    dest_dir.mkdir(parents=True)
    if not big.exists():
        shell(["dd", "if=/dev/zero", "of=" + str(big), "bs=1M", "count=2048", "status=none"])
    try:
        # Приёмник задаём явно правым панелем: иначе копирование уйдёт туда, где
        # правая панель была до прогона, и частичный файл искать негде.
        entries = [node for node in find_all("entry", "Путь")]
        if len(entries) < 2:
            raise AssertionError(f"полей «Путь» найдено {len(entries)}, правая панель не видна")
        navigate(dest_dir, entries[1])
        navigate(SANDBOX, entries[0])
        row = row_of("big.bin")
        if row is None:
            raise AssertionError("big.bin не появился в списке после создания")
        activate(row)
        time.sleep(0.8)
        # Быстрое действие подписан «Копировать», кнопка диалога - «Скопировать»,
        # так что регистр первой буквы различает их без счёта узлов.
        launcher = wait_for(lambda: find("push button", "Копировать", contains=True), timeout=6.0)
        if launcher is None:
            raise AssertionError("быстрое действие «Копировать» не найдено в дереве")
        activate(launcher)
        submit = wait_for(
            lambda: find("push button", "Скопировать", contains=True) or find("push button", "Перезаписать всё"),
            timeout=25.0,
        )
        if submit is None:
            raise AssertionError("нет ни диалога «Скопировать?», ни диалога коллизии имён")
        if (submit.get_name() or "") != "Скопировать":
            # Диалог коллизии уровня TC (строка 2.2) ничего не применяет сам:
            # «Перезаписать всё» только выставляет решения, передача стартует
            # после «Применить» и подтверждения — иначе поиск потомка упал бы на
            # мусоре прошлого прогона, а не на отмене.
            activate(submit)
            apply_button = wait_for(lambda: find("push button", "Применить"), timeout=10.0)
            if apply_button is None:
                raise AssertionError("диалог коллизии открыт, но кнопки «Применить» в нём нет")
            activate(apply_button)
            submit = wait_for(lambda: find("push button", "Скопировать", contains=True), timeout=25.0)
            if submit is None:
                raise AssertionError("подтверждение «Скопировать?» не пришло после разрешения коллизии")
        activate(submit)

        pid = app_pid()
        child = None
        pgid = None
        # Ищем не прямого потомка, а любую строку `ps` с путём песочницы:
        # планировщик может обернуть команду, и тогда у приложения внук, а не сын.
        for _ in range(60):
            listing = shell(["ps", "-eo", "pid=,pgid=,ppid=,args="]).stdout
            for line in listing.splitlines():
                fields = line.split(None, 3)
                if len(fields) != 4 or "python3" in fields[3] or "run.py" in fields[3]:
                    continue
                if str(SANDBOX) in fields[3] or str(dest_dir) in fields[3]:
                    child, pgid = fields[0], fields[1]
                    break
            if pgid:
                break
            time.sleep(0.1)
        if not pgid:
            raise AssertionError(f"за 6.0 с не найден процесс копирования (приложение pid {pid})")

        press_key("Escape")
        survivors = []
        deadline = time.time() + 10.0
        killed = False
        while time.time() < deadline:
            survivors = shell(["pgrep", "-g", pgid]).stdout.split()
            if not survivors:
                killed = True
                break
            time.sleep(0.2)
        if not killed:
            raise AssertionError(f"в группе {pgid} после Esc остались: {survivors[:6]}")
        if app_pid() is None:
            raise AssertionError("приложение погибло вместе с задачей")
        partial = sorted(p.name for p in dest_dir.iterdir())
        return f"копирование {child} группы {pgid} мёртво, приложение живо, в приёмнике: {partial[:3]}"
    finally:
        shell(["rm", "-rf", "--", str(dest_dir)])
        shell(["rm", "-f", "--", str(big)])


def tree_root():
    return wait_for(lambda: find("tree"), timeout=10.0)


def tree_items():
    tree = tree_root()
    if tree is None:
        return []
    return [node for node in walk(tree) if safe_role(node) == "tree item"]


def safe_role(node):
    try:
        return node.get_role_name()
    except Exception:  # noqa: BLE001 - узел снимается с дерева на глазах
        return ""


def tree_item(name):
    tree = tree_root()
    if tree is None:
        return None
    return wait_for(lambda: find("tree item", name, root=tree, contains=True), timeout=10.0)


def row_button(item, fragment):
    """Треугольник строки: только прямой потомок, иначе у раскрытой строки
    попадётся кнопка первого ребёнка."""
    try:
        count = item.get_child_count()
    except Exception:  # noqa: BLE001
        return None
    for index in range(count):
        try:
            child = item.get_child_at_index(index)
        except Exception:  # noqa: BLE001
            continue
        if child is None or safe_role(child) != "push button":
            continue
        if fragment in (child.get_name() or ""):
            return child
    return None


def has_state(node, state):
    try:
        return node.get_state_set().contains(state)
    except Exception:  # noqa: BLE001
        return False


def open_tree():
    """Ctrl+F8 с мышей в списке: обработчик App игнорирует клавиши, пришедшие
    из поля ввода (`App.tsx:1365`), поэтому фокус уводим на строку."""
    navigate(SANDBOX)
    row = row_of("alpha.txt")
    if row is None:
        raise AssertionError("alpha.txt не появился в песочнице")
    click_at(row)
    time.sleep(0.4)
    press_key("ctrl+F8")
    if tree_root() is None:
        raise AssertionError("после Ctrl+F8 узел role=tree не появился")


@check("Ctrl+F8 заменяет список деревом каталогов")
def check_tree_open():
    open_tree()
    tree = tree_root()
    if "Дерево каталогов" not in (tree.get_name() or ""):
        raise AssertionError(f"у дерева имя '{tree.get_name()}' вместо подписи с путём")
    if row_of("alpha.txt") is not None:
        raise AssertionError("список файлов под деревом остался: режим не переключился")
    got = " | ".join((node.get_name() or "") for node in tree_items())
    # Замер 06.12.2026: галка «Скрытые» включена по умолчанию (`App.tsx:183`),
    # поэтому скрытый узел стоит в дереве, а плашки «сокрыто» нет. Строки: корень,
    # `.скрытая`, `ветка`, `цикл`.
    want = [SANDBOX.name, ".скрытая", "ветка", "цикл"]
    missing = [name for name in want if name not in got]
    if missing:
        raise AssertionError(f"нет строк {missing}: {got[:150]}")
    rows = len(got.split(" | "))
    if rows != len(want):
        raise AssertionError(f"строк дерева {rows} вместо {len(want)}: {got[:150]}")
    return f"{rows} строк: {', '.join(want)}"


@check("галка «Скрытые» перечитывает дерево")
def check_tree_hidden():
    """`Ctrl+H` при фокусе на дереве: скрытый узел уходит, и дерево перечитывается.

    Заодно это живое доказательство гейта `DirTree.onKeyDown`: оконные
    Ctrl-комбинации обязаны проходить наружу (замер 06.12.2026 - без гейта дерево
    не закрывалось повторным `Ctrl+F8`). Плашка «сокрыто N» видна в AT-SPI как
    текст строки, поэтому её отсутствие - падение, а не наблюдение.
    """
    got = " | ".join((node.get_name() or "") for node in tree_items())
    if ".скрытая" not in got:
        raise AssertionError(f"скрытый узел не виден до переключения галки: {got[:150]}")
    press_key("ctrl+h")
    if wait_for(lambda: ".скрытая" not in " | ".join((n.get_name() or "") for n in tree_items()), timeout=8.0) is None:
        raise AssertionError("после Ctrl+H узел «.скрытая» остался в дереве")
    shown = " | ".join((node.get_name() or "") for node in tree_items())
    rows = len(shown.split(" | "))
    if "сокрыто 1" not in shown:
        raise AssertionError(f"плашка о сокрытом узле не появилась: {shown[:150]}")
    press_key("ctrl+h")
    if wait_for(lambda: ".скрытая" in " | ".join((n.get_name() or "") for n in tree_items()), timeout=8.0) is None:
        raise AssertionError("обратный Ctrl+H не вернул скрытый узел - дерево не следует за галкой")
    return f"строк стало {rows} вместо 4, плашка «сокрыто 1» видна"


@check("треугольник раскрывает узел дерева")
def check_tree_toggle():
    item = tree_item("ветка")
    if item is None:
        raise AssertionError("строка «ветка» не найдена - дерево закрылось?")
    toggle = row_button(item, "развернуть")
    if toggle is None:
        raise AssertionError("у строки «ветка» нет кнопки «развернуть узел»")
    if tree_item("вложенный") is not None:
        raise AssertionError("«вложенный» виден до раскрытия")
    click_at(toggle)
    child = tree_item("вложенный")
    if child is None:
        raise AssertionError("после клика по треугольнику «вложенный» не появился")
    if not has_state(tree_item("ветка"), Atspi.StateType.EXPANDED):
        raise AssertionError("у раскрытой строки «ветка» нет флага EXPANDED")
    collapse = row_button(tree_item("ветка"), "свернуть")
    if collapse is None:
        raise AssertionError("треугольник не подписался «свернуть узел» после раскрытия")
    return f"детей: {len(tree_items())} строк, флаг EXPANDED и подпись «свернуть» на месте"


@check("симлинк на предка не раскрывается")
def check_tree_loop():
    """Петля обязана быть листом.

    Живая форма ответа: у симлинка свой путь (`.../цикл`), цель лежит в
    `canonical`, и совпадения строк путей не бывает. До правки 06.12.2026 строка
    петли получала `aria-expanded` и треугольник, а спуск повторял корень
    уровнем за уровнем.
    """
    item = tree_item("цикл")
    if item is None:
        raise AssertionError("строка «цикл» (симлинк на корень) отсутствует в дереве")
    if has_state(item, Atspi.StateType.EXPANDED):
        raise AssertionError("строка-петля числится раскрытой")
    if has_state(item, Atspi.StateType.EXPANDABLE):
        raise AssertionError("у строки-петли появился EXPANDABLE - дерево пустит спуск в цикл")
    toggle = row_button(item, "развернуть")
    if toggle is not None and has_state(toggle, Atspi.StateType.SENSITIVE):
        raise AssertionError("треугольник строки-петли доступен для клика")
    before = len(tree_items())
    click_at(item)
    time.sleep(0.4)
    for key in ("plus", "equal", "Right"):
        press_key(key)
        time.sleep(0.6)
        if len(tree_items()) != before:
            got = [(node.get_name() or "") for node in tree_items()]
            raise AssertionError(f"клавиша {key} раскрыла петлю: строк было {before}, стало {got}")
    if app_pid() is None:
        raise AssertionError("приложение погибло на попытке раскрыть петлю")
    return f"клавиши +/-/-> не добавили ни строки (строк: {before})"


@check("клавиши дерева: курсор, Enter ведёт в каталог")
def check_tree_keys():
    item = tree_item("ветка")
    if item is None:
        raise AssertionError("строка «ветка» не найдена")
    click_at(item)
    if wait_for(lambda: has_state(tree_item("ветка"), Atspi.StateType.SELECTED), timeout=5.0) is None:
        raise AssertionError("после клика у строки «ветка» нет флага SELECTED")
    press_key("Down")
    if wait_for(lambda: not has_state(tree_item("ветка"), Atspi.StateType.SELECTED), timeout=5.0) is None:
        raise AssertionError("ArrowDown не снял курсор со строки «ветка»")
    press_key("Up")
    if wait_for(lambda: has_state(tree_item("ветка"), Atspi.StateType.SELECTED), timeout=5.0) is None:
        raise AssertionError("ArrowUp не вернул курсор на «ветка»")
    press_key("Return")
    gone = wait_for(lambda: tree_root() is None, timeout=10.0)
    if not gone:
        raise AssertionError("Enter не вернул панель в режим списка")
    if row_of("one.txt") is None:
        got = [node.get_name() for node in find_all("list item")][:6]
        raise AssertionError(f"Enter не перевёл панель в «ветка»: {got}")
    navigate(SANDBOX)
    return "курсор ходит стрелками, Enter открыл ветка/one.txt и снял дерево"


@check("скриншот сеанса")
def check_shot():
    path = SHOTS / "live.png"
    # `scrot` не перезаписывает существующий файл, а пишет рядом `live_000.png`.
    # Без очистки проверка меряла кадр прошлого прогона (замер 06.12.2026: 2 382 Б
    # из 23:04 вместо свежего кадра в 100 КБ).
    for stale in [path, *SHOTS.glob("live_*.png")]:
        if stale.exists():
            stale.unlink()
    proc = shell(["scrot", str(path)])
    if proc.returncode != 0:
        raise AssertionError(f"scrot вернул {proc.returncode}: {proc.stderr.strip()[:120]}")
    if not path.exists():
        got = sorted(p.name for p in SHOTS.glob("live*.png"))
        raise AssertionError(f"scrot создал не тот файл: {got}")
    size = path.stat().st_size
    if size < 20_000:
        raise AssertionError(f"кадр {size} Б - подозрительно пустой (консоль спит?)")
    return f"{path} {size} Б"


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    wake_console()
    prepare_sandbox()
    launch_app()
    print(f"{'Проверка':<38} {'Итог':<6} Детали", flush=True)
    try:
        for step in [
            check_app,
            check_menu,
            check_buttons,
            check_dom,
            check_hotkeys,
            check_navigate,
            check_select,
            check_trash,
            check_cancel,
            check_wm_hotkey,
            check_tree_open,
            check_tree_hidden,
            check_tree_toggle,
            check_tree_loop,
            check_tree_keys,
            check_shot,
        ]:
            step()
    finally:
        # Вне цикла, иначе прерванный прогон оставляет гость без связки
        # переключения рабочего стола 8: каждую проверку обёртка `@check` ловит
        # сама, а Ctrl+C и падение обёртки проходят насквозь.
        restore_wm_hotkey()
    passed = sum(1 for kind, *_ in results if kind == "OK")
    print(f"==> {passed}/{len(results)} проверок зелёные")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
