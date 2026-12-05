"""Generate Jarvis app and tray icons into build/. Requires Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "build"
ASSETS = ROOT / "src" / "assets"
OUT.mkdir(exist_ok=True)
ASSETS.mkdir(exist_ok=True)
ACCENT = (255, 138, 61, 255)


def orb(size, bg=None, color=ACCENT, glow=True, ring_ratio=0.62, dot_ratio=0.24, stroke_ratio=0.055):
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if bg:
        r = int(s * 0.22)
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=bg)
    c = s / 2
    ring = s * ring_ratio / 2
    width = max(2, int(s * stroke_ratio))
    if glow:
        g = Image.new("RGBA", (s, s), (0, 0, 0, 0))
        gd = ImageDraw.Draw(g)
        dot = s * dot_ratio / 2
        gd.ellipse([c - dot * 1.6, c - dot * 1.6, c + dot * 1.6, c + dot * 1.6], fill=(255, 138, 61, 150))
        g = g.filter(ImageFilter.GaussianBlur(s * 0.05))
        img = Image.alpha_composite(img, g)
        d = ImageDraw.Draw(img)
    d.ellipse([c - ring, c - ring, c + ring, c + ring], outline=color, width=width)
    dot = s * dot_ratio / 2
    d.ellipse([c - dot, c - dot, c + dot, c + dot], fill=color)
    return img.resize((size, size), Image.LANCZOS)


big = orb(1024, bg=(11, 11, 12, 255))
big.save(OUT / "icon.png")
big.resize((256, 256), Image.LANCZOS).save(ASSETS / "icon.png")
orb(32, glow=False, ring_ratio=0.8, dot_ratio=0.34, stroke_ratio=0.1).save(ASSETS / "tray.png")
orb(64, glow=False, ring_ratio=0.8, dot_ratio=0.34, stroke_ratio=0.1).save(ASSETS / "tray@2x.png")
black = (0, 0, 0, 255)
orb(22, color=black, glow=False, ring_ratio=0.8, dot_ratio=0.34, stroke_ratio=0.1).save(ASSETS / "trayTemplate.png")
orb(44, color=black, glow=False, ring_ratio=0.8, dot_ratio=0.34, stroke_ratio=0.1).save(ASSETS / "trayTemplate@2x.png")
print("icons written to", OUT, "and", ASSETS)
