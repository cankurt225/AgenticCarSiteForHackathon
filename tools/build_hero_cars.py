"""Build the hero podium car images from the renders in CarModels/.

Each render is cropped tight to the car (alpha above a small threshold, so stray
near-invisible pixels do not count), scaled to 1400 px wide and saved as WebP with
transparency. A tight crop puts the lowest tyre pixel on the image's bottom edge, which
is how the podium (hero.css / hero.js) seats every car on the same ground line.

Usage: python tools/build_hero_cars.py   (needs Pillow and NumPy)
"""

from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCES = {
    "kompakt": "1 (4).png",
    "suv": "2.png",
    "sedan": "3.png",
    "spor": "4.png",
}
WIDTH = 1400
ALPHA_THRESHOLD = 32


def build(name: str, source: str) -> None:
    image = Image.open(ROOT / "CarModels" / source).convert("RGBA")
    alpha = np.array(image.getchannel("A"))
    ys, xs = np.where(alpha > ALPHA_THRESHOLD)
    car = image.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    height = round(car.height * WIDTH / car.width)
    car = car.resize((WIDTH, height), Image.LANCZOS)
    out = ROOT / "site-concierge" / "assets" / f"{name}.webp"
    car.save(out, "WEBP", quality=86, method=6)
    print(f"{out.relative_to(ROOT)}: {WIDTH}x{height}, {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    for name, source in SOURCES.items():
        build(name, source)
