"""Generate the extension icons at their exact pixel sizes.

Run from the extension folder:  python tools/make-icons.py
Each size in manifest.json must be a real file at that size.
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
OUT.mkdir(parents=True, exist_ok=True)

TEAL = (15, 118, 110, 255)
CREAM = (247, 245, 240, 255)
AMBER = (251, 191, 36, 255)


def make_icon(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    radius = max(2, round(size * 0.22))
    draw.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=TEAL)

    margin = round(size * 0.22)
    draw.ellipse([margin, margin, size - 1 - margin, size - 1 - margin], fill=CREAM)

    inner = round(size * 0.16)
    center = size / 2
    draw.ellipse(
        [center - inner, center - inner, center + inner - 1, center + inner - 1],
        fill=AMBER,
    )
    return img


for px in (16, 48, 128):
    make_icon(px).save(OUT / f"icon-{px}.png")
    print(f"wrote icons/icon-{px}.png")
