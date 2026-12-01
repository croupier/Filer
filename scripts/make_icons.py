#!/usr/bin/env python3
"""Генератор иконок Filer/BMF.

Векторная отрисовка вместо растрового оригинала: один мастер-арта 1024 px,
два вида — с аббревиатурой BMF и без неё. Кадры 16/24/32/48 берут версию без
букв: на 48 px плашка высотой ~8 px читается как мазок, поэтому буквы остаются
только для 64 px и крупнее.

Отступ глифа от края фона одинаков сверху, слева и справа и равен меньшему из
исторических отступов (прежняя иконка: 102 px по горизонтали, ~180 px по
вертикали). В версии с буквами нижняя грань панелей поднимается на верхний край
плашки: аббревиатура висит на этой грани и уходит в нижнее поле.

Запуск с Windows:
    python scripts/make_icons.py            # пишет src-tauri/icons/{icon.png,icon.ico}
    python scripts/make_icons.py --iconset  # дополнительно готовит .iconset для iconutil

.icns собирается на macOS: iconutil -c icns src-tauri/icons/icon.iconset
"""

from __future__ import annotations

import argparse
import os

from PIL import Image, ImageDraw, ImageFont

S = 1024
SS = 4  # суперсэмплинг: скругления и штрихи остаются чистыми на 16 px

# фон
MARGIN = 12  # 1.2 % канвы: почти full-bleed, как у соседних иконок Windows
RADIUS = 154  # 15 %: радиус Windows, а не macOS-squircle 20 %
BG = (27, 36, 54, 255)
RIM = (61, 79, 107, 255)
RIM_WIDTH = 6

# глиф: квадратное поле, отступ от края фона одинаковый со всех сторон
GLYPH_INSET = 60
PANEL_GAP = 48
PANEL_RADIUS = 64
LEFT_PANEL = (37, 99, 235, 255)
RIGHT_PANEL = (34, 48, 70, 255)
LEFT_ROW = (191, 219, 254, 255)
RIGHT_ROW = (148, 163, 184, 255)
ROW_PAD = 64
ROW_HEIGHT = 46
ROW_COUNT = 6
SHORT_ROW = 0.72

# плашка BMF (только крупные кадры): висит на нижней грани панелей и уходит в
# нижнее поле, поэтому панели заканчиваются там, где начинается плашка
PLATE_TEXT = (147, 197, 253, 255)
PLATE_BG = (9, 13, 21, 235)
PLATE_FONT_SIZE = 132
PLATE_PAD_X = 55
PLATE_PAD_Y = 16
PLATE_RADIUS = 46
PLATE_BOTTOM_INSET = 22

FONT_PATHS = (
    r"C:\Windows\Fonts\arialbd.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/Library/Fonts/Arial Bold.ttf",
)

SMALL_SIZES = (16, 24, 32, 48)
LARGE_SIZES = (64, 128, 256)
ICO_SIZES = SMALL_SIZES + LARGE_SIZES
ICONSET = [
    ("icon_16x16.png", 16, False),
    ("icon_16x16@2x.png", 32, False),
    ("icon_32x32.png", 32, False),
    ("icon_32x32@2x.png", 64, True),
    ("icon_128x128.png", 128, True),
    ("icon_128x128@2x.png", 256, True),
    ("icon_256x256.png", 256, True),
    ("icon_256x256@2x.png", 512, True),
    ("icon_512x512.png", 512, True),
    ("icon_512x512@2x.png", 1024, True),
]


def font_path() -> str:
    for path in FONT_PATHS:
        if os.path.exists(path):
            return path
    raise SystemExit("не найден Arial Bold: нужен C:\\Windows\\Fonts\\arialbd.ttf")


def plate_geometry():
    """Коробка плашки в канвас-единицах: (низ, высота, ширина, метрики текста)."""
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    fnt = ImageFont.truetype(font_path(), PLATE_FONT_SIZE)
    tb = probe.textbbox((0, 0), "BMF", font=fnt)
    bottom = S - MARGIN - PLATE_BOTTOM_INSET
    height = tb[3] - tb[1] + 2 * PLATE_PAD_Y
    width = tb[2] - tb[0] + 2 * PLATE_PAD_X
    return bottom, height, width, tb


def master(letters: bool) -> Image.Image:
    im = Image.new("RGBA", (S * SS, S * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)

    def rr(box, radius, fill=None, outline=None, width=0):
        scaled = [int(v * SS) for v in box]
        d.rounded_rectangle(
            scaled,
            radius=radius * SS,
            fill=fill,
            outline=outline,
            width=width * SS,
        )

    rr([MARGIN, MARGIN, S - MARGIN, S - MARGIN], RADIUS, fill=BG)
    rr([MARGIN + 3, MARGIN + 3, S - MARGIN - 3, S - MARGIN - 3],
       RADIUS - 3, outline=RIM, width=RIM_WIDTH)

    inset = MARGIN + GLYPH_INSET
    left, top, right, bottom = inset, inset, S - inset, S - inset

    plate = None
    if letters:
        plate_bottom, plate_height, plate_width, tb = plate_geometry()
        plate_top = plate_bottom - plate_height
        bottom = plate_top
        plate = (plate_top, plate_bottom, plate_width, tb)

    panel_w = (right - left - PANEL_GAP) // 2
    step = (bottom - top - 2 * ROW_PAD - ROW_HEIGHT) / (ROW_COUNT - 1)

    for index in range(2):
        x0 = left + index * (panel_w + PANEL_GAP)
        x1 = x0 + panel_w
        panel = [x0, top, x1, bottom]
        rr(panel, PANEL_RADIUS, fill=LEFT_PANEL if index == 0 else RIGHT_PANEL)
        if index == 1:
            rr(panel, PANEL_RADIUS, outline=RIM, width=3)
        row_color = LEFT_ROW if index == 0 else RIGHT_ROW
        inner_left, inner_right = x0 + ROW_PAD, x1 - ROW_PAD
        for row in range(ROW_COUNT):
            y0 = top + ROW_PAD + row * step
            frac = SHORT_ROW if row in (0, ROW_COUNT - 1) else 1.0
            x_right = inner_left + (inner_right - inner_left) * frac
            rr([inner_left, y0, x_right, y0 + ROW_HEIGHT], ROW_HEIGHT / 2, fill=row_color)

    if plate:
        plate_top, plate_bottom, plate_width, tb = plate
        fnt = ImageFont.truetype(font_path(), PLATE_FONT_SIZE * SS)
        cx = S * SS // 2
        half = plate_width // 2
        rr([cx // SS - half, plate_top, cx // SS + half, plate_bottom],
           PLATE_RADIUS, fill=PLATE_BG, outline=RIM, width=RIM_WIDTH)
        # textbbox сдвинут на левый/верхний side-bearing глифов, текст ставим по
        # внутренней рамке коробки, а не по её геометрическому центру
        text_w = tb[2] - tb[0]
        text_h = tb[3] - tb[1]
        d.text(
            (cx - text_w * SS // 2 - tb[0] * SS,
             (plate_top + plate_bottom) * SS // 2 - text_h * SS // 2 - tb[1] * SS),
            "BMF",
            font=fnt,
            fill=PLATE_TEXT,
        )

    return im.resize((S, S), Image.LANCZOS)


def frame(im: Image.Image, size: int) -> Image.Image:
    return im.resize((size, size), Image.LANCZOS)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=os.path.join("src-tauri", "icons"))
    parser.add_argument("--iconset", action="store_true")
    args = parser.parse_args()

    os.makedirs(args.out, exist_ok=True)
    large = master(True)
    small = master(False)

    large.save(os.path.join(args.out, "icon.png"))

    frames = {s: frame(large if s not in SMALL_SIZES else small, s) for s in ICO_SIZES}
    largest = frames[max(ICO_SIZES)]
    # Pillow берёт базовый кадр как потолок: меньше него размеры он отбрасывает,
    # поэтому базой идём самый большой, остальные — append_images.
    largest.save(
        os.path.join(args.out, "icon.ico"),
        format="ICO",
        sizes=[(s, s) for s in ICO_SIZES],
        append_images=[frames[s] for s in ICO_SIZES if s != max(ICO_SIZES)],
    )

    print(f"{args.out}/icon.png 1024 (BMF), {args.out}/icon.ico {ICO_SIZES}")

    if args.iconset:
        set_dir = os.path.join(args.out, "icon.iconset")
        os.makedirs(set_dir, exist_ok=True)
        for name, size, letters in ICONSET:
            frame(large if letters else small, size).save(os.path.join(set_dir, name))
        print(f"{set_dir} готов: iconutil -c icns {set_dir} -o {args.out}/icon.icns")


if __name__ == "__main__":
    main()
