"""Зонд дерева доступности собранного приложения (Windows, WebView2 + UIA).

Интерфейсные проверки имеют смысл только если элементы панели реально видны из
UI Automation: Chromium строит a11y-дерево лениво и не мгновенно, поэтому зонд
ждёт появления содержимого, а не снимает дерево один раз.

Запуск:  python scripts/gui/probe.py [--exe path] [--out dir] [--keep]
Результат: `.sandbox/gui/elements-<метка>.json` и `.txt` (вне git) + скриншот окна.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DEFAULT_EXE = REPO / "src-tauri" / "target" / "release" / "filer.exe"
# Контролы, по которым панель узнаётся: если их нет, кликать не по чему.
MARKERS = ("Копировать", "Синхронизировать", "Настройки", "Файлы", "Размер")


def launch(exe: Path, browser_args: str):
    from pywinauto import Application

    env = dict(os.environ)
    if browser_args:
        # Флаг движка доходит только до нового процесса браузера: передаём его
        # окружением стартера, а не через cmd_line, который Tauri не разбирает.
        env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = browser_args
    proc = subprocess.Popen([str(exe)], env=env, cwd=str(REPO))
    deadline = time.monotonic() + 90
    app = None
    last = None
    while time.monotonic() < deadline:
        try:
            app = Application(backend="uia").connect(process=proc.pid, timeout=10)
            break
        except Exception as error:  # noqa: BLE001 - окно ещё не создано
            last = error
            time.sleep(1.0)
    if app is None:
        proc.kill()
        raise RuntimeError(f"не удалось подключиться к pid {proc.pid}: {last}")
    return app, proc


def wait_window(app, seconds: int = 45):
    deadline = time.monotonic() + seconds
    last = None
    while time.monotonic() < deadline:
        try:
            win = app.top_window()
            win.wait("visible", 5)
            return win
        except Exception as error:  # noqa: BLE001 - окно ещё не созрело
            last = error
            time.sleep(1.0)
    raise RuntimeError(f"окно приложения не появилось за {seconds} с: {last}")


def elements(win):
    """Плоский снимок значимых узлов: имя, роль, авто-id, координаты."""
    rows = []
    for item in win.descendants():
        info = item.element_info
        rect = item.rectangle()
        name = (info.name or "").strip()
        kind = info.control_type
        if not name and kind not in {"Document", "Pane", "Group", "Custom", "List", "Table"}:
            continue
        rows.append(
            {
                "name": name,
                "type": kind,
                "auto_id": info.automation_id or "",
                "framework": info.framework_id or "",
                "visible": bool(info.visible),
                "enabled": bool(info.enabled),
                "class": info.class_name or "",
                "rect": [rect.left, rect.top, rect.right, rect.bottom],
            }
        )
    return rows


def wait_content(win, seconds: int, marker_hits: int = 2):
    """Ждём, пока a11y-дерево наполнится: иначе зонд фиксирует пустоту как факт."""
    deadline = time.monotonic() + seconds
    rows = []
    while time.monotonic() < deadline:
        rows = elements(win)
        hits = sum(1 for marker in MARKERS if any(marker in r["name"] for r in rows))
        if hits >= marker_hits:
            return rows, hits
        time.sleep(1.0)
    return rows, 0


def shoot(win, out: Path, stamp: str) -> Path:
    from PIL import ImageGrab

    shot = out / f"window-{stamp}.png"
    rect = win.rectangle()
    # pywinauto отдаёт RECT, а не кортеж: ImageGrab требует четыре числа.
    ImageGrab.grab(bbox=(rect.left, rect.top, rect.right, rect.bottom)).save(shot)
    return shot


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--exe", type=Path, default=DEFAULT_EXE)
    parser.add_argument("--out", type=Path, default=REPO / ".sandbox" / "gui")
    parser.add_argument(
        "--browser-args",
        default="--force-renderer-accessibility",
        help="аргументы WebView2; пусто — не вмешиваться",
    )
    parser.add_argument("--wait", type=int, default=40, help="сколько секунд ждать дерево")
    parser.add_argument("--keep", action="store_true", help="не закрывать приложение")
    args = parser.parse_args()

    if not args.exe.exists():
        print(f"бинарник не найден: {args.exe}", file=sys.stderr)
        return 2
    args.out.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")

    app, proc = launch(args.exe, args.browser_args)
    try:
        win = wait_window(app)
        rows, hits = wait_content(win, args.wait)
        (args.out / f"elements-{stamp}.json").write_text(
            json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8"
        )
        with (args.out / f"elements-{stamp}.txt").open("w", encoding="utf-8") as handle:
            handle.write(f"title={win.window_text()!r} rect={win.rectangle()}\n")
            handle.write(f"узлов: {len(rows)}, маркеров панели: {hits}/{len(MARKERS)}\n")
            for row in sorted(rows, key=lambda r: (r["rect"][1], r["rect"][0])):
                handle.write(
                    f"{row['type']:<10} {row['name'][:60]:<62} "
                    f"id={row['auto_id'][:24]:<24} {row['rect']}\n"
                )
        shot = shoot(win, args.out, stamp)
        print(f"окно: {win.window_text()!r} {win.rectangle()}")
        print(f"узлов: {len(rows)}, маркеров панели: {hits}/{len(MARKERS)}")
        print(f"снимки: {args.out / f'elements-{stamp}.json'}, {shot}")
        for row in rows[:40]:
            print(" ", row["type"], repr(row["name"][:60]), row["auto_id"], row["rect"])
        return 0 if hits else 1
    finally:
        if not args.keep:
            try:
                app.kill()
            except Exception:  # noqa: BLE001 - процесс мог выйти сам
                pass
            if proc.poll() is None:
                proc.kill()


if __name__ == "__main__":
    sys.exit(main())
