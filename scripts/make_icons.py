#!/usr/bin/env python3
"""Генератор иконок Filer/BMF: SVG-мастер + растровые кадры из него.

Версия с буквами повторяет присланный референс (кадр 384×393 px) один-в-один:
композиция «сквайр + висящая снизу плашка» занимает в нём 331×335 px, отсюда
единый масштаб 2.985 в канву 1024 px и поля 18 px слева/справа, 12 px сверху.
Плашка перекрывает нижние углы панелей и выступает за нижний край фона на
58 px — как в референсе. Из-за этого фон не квадратный, а 988×949 px: это
свойство самого референса (331×318 px), а не округление замеров.

Версия без букв (кадры 16/24/32/48) — прежний квадратный глиф 72…952 px: на 48
px плашка высотой ~8 px читается как мазок, поэтому буквы там не появляются.

Координаты версии с буквами заданы списком, а не формулой: в референсе строки
расставлены неравномерно, и «практически точная копия» требует именно их.

Запуск с Windows:
    python scripts/make_icons.py            # icon.svg + icon.png + icon.ico
    python scripts/make_icons.py --iconset  # дополнительно .iconset для iconutil

.icns собирается на macOS: iconutil -c icns src-tauri/icons/icon.iconset
"""

from __future__ import annotations

import argparse
import os

from PIL import Image, ImageDraw, ImageFont

S = 1024
SS = 4  # суперсэмплинг: скругления и штрихи остаются чистыми на 16 px
# 4096→1024 — ровно area-усреднение; LANCZOS даёт кольцевые выбросы, из-за них
# силуэт расползается на 2–3 px за границы и не совпадает с экспортом редактора
MASTER_FILTER = Image.BOX

BG = (27, 36, 54, 255)
RIM = (61, 79, 107, 255)
# Светлая обводка передних граней: на тёмных обоях тёмная линия (#3d4f6b) сливается
# с фоном рабочего стола, и от иконки остаётся пятно. Панель 16 px различима только
# по краям, поэтому грань обязана быть светлой и тонкой.
LIGHT_RIM = (147, 178, 222, 255)
LIGHT_RIM_WIDTH = 3
LEFT_PANEL = (37, 99, 235, 255)
RIGHT_PANEL = (34, 48, 70, 255)
LEFT_ROW = (191, 219, 254, 255)
RIGHT_ROW = (148, 163, 184, 255)
PLATE_BG = (6, 10, 16, 255)
PLATE_TEXT = (150, 202, 254, 255)

# --- мастер с буквами: геометрия с референса, канвас-единицы ---------------
FRAME = (18, 12, 1006, 961)      # фон: 988×949 px, плоский, как в референсе
FRAME_RADIUS = 136                 # радиус фона: подобран по расхождению с экспортом пользователя
RIM_INSET = 9                    # светлая линия внутри фона
RIM_WIDTH = 9
PANELS = [(81, 72, 487, 908), (544, 72, 946, 908)]
PANEL_RADIUS = 48
ROWS_TOP = [137, 278, 415, 514, 654, 765]  # верхние грани строк, обе панели
ROW_HEIGHT = 45
ROW_X = {0: (144, 423, 343), 1: (612, 896, 815)}  # x0, x1 полной, x1 первой
PLATE = (305.5, 852, 725.5, 1019)  # коробка BMF: центр 515.5 — середина щели между
                                   # передними гранями панелей (487 и 544), то есть от
                                   # каждой грани до края плашки по 182.5 px
PLATE_RADIUS = 36
PLATE_RIM_WIDTH = LIGHT_RIM_WIDTH
PLATE_FONT_SIZE = 142

# --- мастер без букв: прежний квадратный глиф -------------------------------
SMALL_MARGIN = 12
SMALL_RADIUS = 154
SMALL_INSET = 72
SMALL_PANEL_GAP = 50
SMALL_PANEL_RADIUS = 64
SMALL_ROW_PAD = 64
SMALL_ROW_HEIGHT = 46
SMALL_ROW_COUNT = 6
SMALL_SHORT_ROW = 0.72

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


def text_metrics():
    """Ширина/высота «BMF» и сдвиг базовой линии в канвас-единицах."""
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    fnt = ImageFont.truetype(font_path(), PLATE_FONT_SIZE)
    tb = probe.textbbox((0, 0), "BMF", font=fnt)
    return tb[2] - tb[0], tb[3] - tb[1], tb[0], tb[1]


# ----------------------------------------------------------------------------- растр
def master_letters() -> Image.Image:
    im = Image.new("RGBA", (S * SS, S * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)

    def rr(box, radius, fill=None, outline=None, width=0):
        # Pillow рисует outline внутрь бокса, а векторные редакторы — по центру
        # пути; раздуваем бокс на половину штриха, чтобы растр совпадал с SVG.
        b = [v * SS for v in box]
        if fill is not None:
            d.rounded_rectangle(b, radius=radius * SS, fill=fill)
        if outline is not None and width:
            h = width / 2
            d.rounded_rectangle([b[0] - h * SS, b[1] - h * SS,
                                 b[2] + h * SS, b[3] + h * SS],
                                radius=(radius + h) * SS, outline=outline,
                                width=width * SS)

    rr(FRAME, FRAME_RADIUS, fill=BG)
    inset = [FRAME[0] + RIM_INSET, FRAME[1] + RIM_INSET,
             FRAME[2] - RIM_INSET, FRAME[3] - RIM_INSET]
    rr(inset, FRAME_RADIUS - RIM_INSET, outline=RIM, width=RIM_WIDTH)

    for index, panel in enumerate(PANELS):
        rr(panel, PANEL_RADIUS, fill=LEFT_PANEL if index == 0 else RIGHT_PANEL)
        # Обводка по передней грани каждой панели — светлая и тонкая: тёмная линия
        # на тёмных обоях не оставляла от панелей ничего, кроме цвета.
        rr(panel, PANEL_RADIUS, outline=LIGHT_RIM, width=LIGHT_RIM_WIDTH)
        x0, x1, x_first = ROW_X[index]
        color = LEFT_ROW if index == 0 else RIGHT_ROW
        for row, top in enumerate(ROWS_TOP):
            right = x_first if row == 0 else x1
            rr([x0, top, right, top + ROW_HEIGHT], ROW_HEIGHT / 2, fill=color)

    p0, p1, p2, p3 = PLATE
    rr(PLATE, PLATE_RADIUS, fill=PLATE_BG, outline=LIGHT_RIM, width=PLATE_RIM_WIDTH)
    fnt = ImageFont.truetype(font_path(), PLATE_FONT_SIZE * SS)
    cx = (p0 + p2) / 2
    cy = (p1 + p3) / 2
    # текст центрируем по чернильному боксу, а не по textbbox: у Pillow
    # side-bearing асимметричен, из-за чего буквы уезжали на 1.5 px вправо
    txt = Image.new("RGBA", (S * SS, S * SS), (0, 0, 0, 0))
    ImageDraw.Draw(txt).text((0, 0), "BMF", font=fnt, fill=PLATE_TEXT)
    bb = txt.getchannel("A").getbbox()
    im.alpha_composite(txt, (int(cx * SS - (bb[0] + bb[2]) / 2),
                             int(cy * SS - (bb[1] + bb[3]) / 2)))

    return im.resize((S, S), MASTER_FILTER)


def master_plain() -> Image.Image:
    im = Image.new("RGBA", (S * SS, S * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)

    def rr(box, radius, fill=None, outline=None, width=0):
        b = [v * SS for v in box]
        if fill is not None:
            d.rounded_rectangle(b, radius=radius * SS, fill=fill)
        if outline is not None and width:
            h = width / 2
            d.rounded_rectangle([b[0] - h * SS, b[1] - h * SS,
                                 b[2] + h * SS, b[3] + h * SS],
                                radius=(radius + h) * SS, outline=outline,
                                width=width * SS)

    rr([SMALL_MARGIN, SMALL_MARGIN, S - SMALL_MARGIN, S - SMALL_MARGIN],
       SMALL_RADIUS, fill=BG)
    # штрих теперь по центру пути: бокс поднимаем на половину ширины, чтобы
    # светлая линия не легла вплотную к краю фона, как рисовалось раньше
    rr([SMALL_MARGIN + 6, SMALL_MARGIN + 6,
        S - SMALL_MARGIN - 6, S - SMALL_MARGIN - 6],
       SMALL_RADIUS - 6, outline=RIM, width=6)

    left, top, right, bottom = ([SMALL_MARGIN + SMALL_INSET] * 2 +
                                [S - SMALL_MARGIN - SMALL_INSET] * 2)
    panel_w = (right - left - SMALL_PANEL_GAP) // 2
    step = (bottom - top - 2 * SMALL_ROW_PAD - SMALL_ROW_HEIGHT) / (SMALL_ROW_COUNT - 1)
    for index in range(2):
        x0 = left + index * (panel_w + SMALL_PANEL_GAP)
        x1 = x0 + panel_w
        panel = [x0, top, x1, bottom]
        rr(panel, SMALL_PANEL_RADIUS, fill=LEFT_PANEL if index == 0 else RIGHT_PANEL)
        rr(panel, SMALL_PANEL_RADIUS, outline=LIGHT_RIM, width=LIGHT_RIM_WIDTH)
        color = LEFT_ROW if index == 0 else RIGHT_ROW
        inner_left, inner_right = x0 + SMALL_ROW_PAD, x1 - SMALL_ROW_PAD
        for row in range(SMALL_ROW_COUNT):
            y0 = top + SMALL_ROW_PAD + row * step
            frac = SMALL_SHORT_ROW if row in (0, SMALL_ROW_COUNT - 1) else 1.0
            rr([inner_left, y0, inner_left + (inner_right - inner_left) * frac,
                y0 + SMALL_ROW_HEIGHT], SMALL_ROW_HEIGHT / 2, fill=color)

    return im.resize((S, S), MASTER_FILTER)


# ----------------------------------------------------------------------------- svg
def rect(x0, y0, x1, y1, rx, ry=None, fill=None, stroke=None, sw=None, extra=""):
    ry = rx if ry is None else ry
    parts = [f'<rect x="{x0:g}" y="{y0:g}" width="{x1 - x0:g}" height="{y1 - y0:g}"',
             f'rx="{rx:g}"' if rx == ry else f'rx="{rx:g}" ry="{ry:g}"']
    if fill:
        parts.append(f'fill="{fill}"')
    if stroke:
        parts.append(f'stroke="{stroke}" stroke-width="{sw:g}"')
    if extra:
        parts.append(extra)
    return "  " + " ".join(parts) + " />"


def svg_master() -> str:
    tw, th, tx0, ty0 = text_metrics()
    p0, p1, p2, p3 = PLATE
    cx = (p0 + p2) / 2
    cy = (p1 + p3) / 2
    # baseline = центр коробки минус половина высоты капители минус верхний
    # side-bearing, иначе Arial прижимает текст на пару пикселей вниз
    baseline = cy + th / 2 - ty0
    colors = dict(bg="#1b2436", rim="#3d4f6b", light="#93b2de", left="#2563eb",
                  right="#223046", lrow="#bfdbfe", rrow="#94a3b8", plate="#060a10",
                  text="#96c8fe")
    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {S} {S}" width="{S}" height="{S}">',
        "<!-- Мастер иконки BMF. Координаты сняты с референса пользователя;",
        "     правится вручную: фон, панели, строки, плашка, текст. -->",
        f"  <g id=\"background\">",
        rect(*FRAME, FRAME_RADIUS, fill=colors["bg"]),
        rect(FRAME[0] + RIM_INSET, FRAME[1] + RIM_INSET,
             FRAME[2] - RIM_INSET, FRAME[3] - RIM_INSET,
             FRAME_RADIUS - RIM_INSET,
             stroke=colors["rim"], sw=RIM_WIDTH, extra='fill="none"'),
        "  </g>",
        "  <g id=\"panels\">",
    ]
    for index, panel in enumerate(PANELS):
        color = colors["left"] if index == 0 else colors["right"]
        extra = f'stroke="{colors["light"]}" stroke-width="{LIGHT_RIM_WIDTH}"'
        lines.append(rect(*panel, PANEL_RADIUS, fill=color, extra=extra))
    lines.append("  </g>")
    for index, (x0, x1, x_first) in ROW_X.items():
        color = colors["lrow"] if index == 0 else colors["rrow"]
        lines.append(f'  <g id="rows-{"left" if index == 0 else "right"}" fill="{color}">')
        for row, top in enumerate(ROWS_TOP):
            right = x_first if row == 0 else x1
            lines.append(rect(x0, top, right, top + ROW_HEIGHT, ROW_HEIGHT / 2))
        lines.append("  </g>")
    lines += [
        "  <g id=\"plate\">",
        rect(*PLATE, PLATE_RADIUS, fill=colors["plate"],
             stroke=colors["light"], sw=PLATE_RIM_WIDTH),
        f'  <text x="{cx:g}" y="{baseline:g}" text-anchor="middle"'
        f' font-family="Arial, Helvetica, sans-serif" font-weight="bold"'
        f' font-size="{PLATE_FONT_SIZE}" fill="{colors["text"]}">BMF</text>',
        "  </g>",
        "</svg>",
    ]
    return "\n".join(lines) + "\n"


# ----------------------------------------------------------------------------- main
def frame(im: Image.Image, size: int) -> Image.Image:
    return im.resize((size, size), Image.LANCZOS)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=os.path.join("src-tauri", "icons"))
    parser.add_argument("--iconset", action="store_true")
    args = parser.parse_args()

    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "icon.svg"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(svg_master())

    large = master_letters()
    small = master_plain()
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

    print(f"{args.out}/icon.svg, icon.png 1024 (BMF), icon.ico {ICO_SIZES}")

    if args.iconset:
        set_dir = os.path.join(args.out, "icon.iconset")
        os.makedirs(set_dir, exist_ok=True)
        for name, size, letters in ICONSET:
            frame(large if letters else small, size).save(os.path.join(set_dir, name))
        print(f"{set_dir} готов: iconutil -c icns {set_dir} -o {args.out}/icon.icns")


if __name__ == "__main__":
    main()
