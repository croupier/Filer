"""Прозон: доводит ли `{END}`/`{DOWN}` курсор до строки, которой нет во вьюпорте.

Снимает прямоугольник `List` (реальная область прокрутки) и координаты строк после
клавиши. Нужен, чтобы отделить дефект прокрутки от ошибки в ожиданиях прогона.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness import DEFAULT_EXE, REPO, Surface, row_name  # noqa: E402

FIX = REPO / ".sandbox" / "filer-x-check" / "gui"


def viewport(s: Surface) -> list[int]:
    return s.find(type="List", contains="Содержимое каталога")["rect"]


def dump(s: Surface, tag: str) -> None:
    view = viewport(s)
    print(f"{tag}: viewport {view}")
    for row in s.rows_of("Л"):
        inside = "видна" if row["rect"][3] <= view[3] + 2 else "ЗА ПРЕДЕЛАМИ"
        print(f"   {row['name'][:34]:36} {row['rect']} {inside}")
    print(f"   статус: {s.status('Л')}")


def main() -> int:
    with Surface(exe=DEFAULT_EXE) as s:
        s.set_path("Л", str(FIX / "src"))
        s.wait(lambda: len(s.rows_of("Л")) >= 3, "список заполнен", 20)
        dump(s, "после открытия каталога")
        hidden = [r for r in s.snapshot() if r["type"] == "ListItem"]
        view = viewport(s)
        outside = [r for r in hidden if not (r["rect"][1] >= view[1] and r["rect"][3] <= view[3])]
        print("строк в дереве:", len(hidden), "из них вне вьюпорта:", len(outside),
              [row_name(r["name"]) for r in outside])
        if outside:
            target = row_name(outside[-1]["name"])
            found = s.reveal_row("Л", target)
            print("reveal_row(%r):" % target, found["rect"] if found else None)
        s.click(s.rows_of("Л")[0])
        s.keys("{END}")
        time.sleep(1.2)
        dump(s, "после {END}")
        for _ in range(3):
            s.keys("{DOWN}")
            time.sleep(0.5)
        dump(s, "после трёх {DOWN}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
