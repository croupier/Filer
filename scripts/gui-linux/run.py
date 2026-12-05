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
                results.append(("OK", name, detail or "", time.time() - started))
            except Exception as error:  # noqa: BLE001 - прогон обязан дойти до конца
                results.append(("FAIL", name, f"{type(error).__name__}: {error}", time.time() - started))

        runner.__name__ = func.__name__
        return runner

    return wrap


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


def launch_app():
    if not BIN.exists():
        raise AssertionError(f"нет бинарника {BIN}: сначала npx tauri build --no-bundle в госте")
    shell(["pkill", "-f", str(BIN)])
    time.sleep(1.5)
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
    want = ["Файл", "Команды", "Вид", "Закладки", "Справка"]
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


@check("скриншот сеанса")
def check_shot():
    path = SHOTS / "live.png"
    proc = shell(["scrot", str(path)])
    if proc.returncode != 0:
        raise AssertionError(f"scrot вернул {proc.returncode}: {proc.stderr.strip()[:120]}")
    size = path.stat().st_size
    if size < 20_000:
        raise AssertionError(f"кадр {size} Б - подозрительно пустой")
    return f"{path} {size} Б"


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    prepare_sandbox()
    launch_app()
    for step in [
        check_app,
        check_menu,
        check_buttons,
        check_dom,
        check_navigate,
        check_select,
        check_trash,
        check_cancel,
        check_shot,
    ]:
        step()
    passed = sum(1 for kind, *_ in results if kind == "OK")
    print(f"{'Проверка':<38} {'Итог':<6} Детали")
    for kind, name, detail, seconds in results:
        print(f"{name:<38} {kind:<6} {detail} ({seconds:.2f} с)")
    print(f"==> {passed}/{len(results)} проверок зелёные")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
