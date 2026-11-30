"""Premium Panchang poster renderer (1080x1920) - maroon / gold / parchment style.

* Pillow only (RAQM shaping for Devanagari). No network, no AI image model.
* The creator photo is opened read-only, resized once with LANCZOS and pasted last,
  with no filter, colour change or retouch. The photo file itself is never written.
* Missing required fields raise an error instead of printing placeholders.
"""
import glob
import math
import re
import os
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

W, H, S = 1080, 1920, 2                      # canvas and supersampling factor

GOLD = (255, 208, 110)
GOLD_LIGHT = (255, 233, 170)
GOLD_MID = (222, 160, 62)
GOLD_DARK = (140, 80, 22)
MAROON = (86, 8, 24)
MAROON_DARK = (44, 4, 14)
MAROON_LIGHT = (122, 20, 36)
CREAM = (255, 240, 208)
INK = (66, 28, 12)

# ----------------------------------------------------------------------------- fonts
_FONT_DIRS = ["assets/fonts", "/usr/share/fonts", "/usr/local/share/fonts", str(Path.home() / ".fonts")]


def _find(patterns):
    for d in _FONT_DIRS:
        for pat in patterns:
            hits = sorted(glob.glob(os.path.join(d, "**", pat), recursive=True))
            if hits:
                return hits[0]
    return None


def _font_paths():
    serif = _find(["NotoSerifDevanagari*.ttf", "NotoSerifDevanagari*.otf", "TiroDevanagariHindi*.ttf",
                   "FreeSerifBold.ttf", "FreeSerif.ttf"])
    sans = _find(["NotoSansDevanagari*.ttf", "NotoSansDevanagariUI*.ttf", "Poppins-SemiBold.ttf",
                  "FreeSansBold.ttf", "FreeSans.ttf"])
    latin_b = _find(["NotoSerif-Bold.ttf", "NotoSerif[[]*.ttf", "FreeSerifBold.ttf", "DejaVuSerif-Bold.ttf"])
    latin_r = _find(["NotoSerif-SemiBold.ttf", "NotoSerif-Regular.ttf", "FreeSerifBold.ttf", "FreeSerif.ttf", "DejaVuSerif.ttf"])
    return serif or sans, sans or serif, latin_b, latin_r


_SERIF, _SANS, _LATIN_B, _LATIN_R = _font_paths()
_FONT_CACHE = {}
_LATIN_RUN = re.compile(r"[0-9A-Za-z:./ \-]+|[^0-9A-Za-z:./ \-]+")


def _open(path, px, weight):
    try:
        f = ImageFont.truetype(path, px, layout_engine=ImageFont.Layout.RAQM)
    except Exception:
        f = ImageFont.truetype(path, px)
    try:                                      # variable fonts (Noto 2024+): pick weight
        vals = []
        for a in f.get_variation_axes():
            name = a["name"]
            name = name.decode() if isinstance(name, bytes) else str(name)
            vals.append(min(max(weight, a["minimum"]), a["maximum"]) if "eight" in name else a["default"])
        f.set_variation_by_axes(vals)
    except Exception:
        pass
    return f


class FontPair:
    """Devanagari font for Hindi text, Latin font for digits / clock times (always aligned on one baseline)."""

    def __init__(self, dev, lat):
        self.dev, self.lat = dev, lat

    def _runs(self, s):
        return [(r, self.lat if _LATIN_RUN.fullmatch(r) and re.search(r"[0-9A-Za-z]", r) else self.dev)
                for r in _LATIN_RUN.findall(s)]

    def length(self, s):
        return sum(f.getlength(r) for r, f in self._runs(s))

    def draw(self, d, xy, s, fill, anchor="mm", stroke_width=0, stroke_fill=None):
        x, y = xy
        w = self.length(s)
        asc, dsc = self.dev.getmetrics()
        base = y + (asc - dsc) / 2 if anchor[1] == "m" else y
        x0 = x - w / 2 if anchor[0] == "m" else (x - w if anchor[0] == "r" else x)
        for r, f in self._runs(s):
            d.text((x0, base), r, font=f, fill=fill, anchor="ls", stroke_width=stroke_width, stroke_fill=stroke_fill)
            x0 += f.getlength(r)


def font(size, kind="serif", weight=700):
    key = (round(size * S), kind, weight)
    if key in _FONT_CACHE:
        return _FONT_CACHE[key]
    path = _SERIF if kind == "serif" else _SANS
    if not path:
        raise FileNotFoundError("No Devanagari-capable font found. Install fonts-noto-core or add "
                                "NotoSerifDevanagari to assets/fonts/.")
    from PIL import features
    if not features.check("raqm"):
        raise RuntimeError("Pillow was built without RAQM: Hindi conjuncts (e.g. रात्रि) would break. "
                           "Install libraqm / use the Ubuntu runner's python3-pil build.")
    px = key[0]
    lat = _LATIN_B if weight >= 650 else (_LATIN_R or _LATIN_B)
    pair = FontPair(_open(path, px, weight), _open(lat or path, px, weight))
    _FONT_CACHE[key] = pair
    return pair
def P(v):
    return int(round(v * S))


def box_px(b):
    return tuple(P(v) for v in b)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def vgrad(w, h, stops):
    """vertical gradient image RGBA; stops=[(pos 0..1,(r,g,b[,a])),...]"""
    ys = np.linspace(0, 1, h)
    out = np.zeros((h, w, 4), np.float32)
    for c in range(4):
        vals = [(p, (col + (255,))[c]) for p, col in stops]
        out[:, :, c] = np.interp(ys, [v[0] for v in vals], [v[1] for v in vals])[:, None]
    return Image.fromarray(out.astype(np.uint8), "RGBA")


def rrmask(size, box, radius):
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).rounded_rectangle(box, radius=radius, fill=255)
    return m


def paste_grad(img, box, stops, radius):
    x1, y1, x2, y2 = box_px(box)
    g = vgrad(x2 - x1, y2 - y1, stops)
    mask = rrmask((x2 - x1, y2 - y1), (0, 0, x2 - x1 - 1, y2 - y1 - 1), P(radius))
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    layer.paste(g, (x1, y1), mask)
    img.alpha_composite(layer)


def ring(img, box, radius, width, stops=None):
    """metallic gold band along a rounded rectangle."""
    x1, y1, x2, y2 = box_px(box)
    w_, h_ = x2 - x1, y2 - y1
    outer = rrmask((w_, h_), (0, 0, w_ - 1, h_ - 1), P(radius))
    inner = rrmask((w_, h_), (P(width), P(width), w_ - 1 - P(width), h_ - 1 - P(width)),
                   max(2, P(radius - width)))
    band = ImageChops.subtract(outer, inner)
    g = vgrad(w_, h_, stops or [(0, GOLD_LIGHT), (.25, GOLD), (.5, GOLD_MID), (.75, GOLD), (1, GOLD_DARK)])
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    layer.paste(g, (x1, y1), band)
    img.alpha_composite(layer)


def glow(img, box, radius, color, blur, alpha=150, grow=6):
    x1, y1, x2, y2 = box
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).rounded_rectangle(box_px((x1 - grow, y1 - grow, x2 + grow, y2 + grow)),
                                            radius=P(radius + grow), fill=color + (alpha,))
    img.alpha_composite(layer.filter(ImageFilter.GaussianBlur(P(blur))))


def plaque(img, box, radius=26, fill=None, border=5, glow_alpha=110):
    glow(img, box, radius, GOLD_MID, 9, glow_alpha, 2)
    paste_grad(img, box, fill or [(0, MAROON_LIGHT), (.5, MAROON), (1, MAROON_DARK)], radius)
    ring(img, box, radius, border)
    x1, y1, x2, y2 = box
    ring(img, (x1 + border + 4, y1 + border + 4, x2 - border - 4, y2 - border - 4), max(4, radius - 8), 1.6,
         [(0, GOLD_DARK), (1, GOLD_DARK)])


def fit_font(draw, text, size, max_w, kind="serif", weight=700, min_size=14):
    for sz in range(int(size), int(min_size) - 1, -1):
        f = font(sz, kind, weight)
        if f.length(text) <= P(max_w):
            return f
    return font(min_size, kind, weight)


def text(img, xy, s, size, fill=CREAM, anchor="mm", max_w=None, kind="serif", weight=700,
         stroke=0, stroke_fill=MAROON_DARK, shadow=True):
    d = ImageDraw.Draw(img)
    f = fit_font(d, s, size, max_w, kind, weight) if max_w else font(size, kind, weight)
    x, y = P(xy[0]), P(xy[1])
    if shadow:
        f.draw(d, (x + P(1.5), y + P(2)), s, (0, 0, 0, 150), anchor)
    f.draw(d, (x, y), s, fill, anchor, P(stroke), stroke_fill)


def gold_text(img, xy, s, size, anchor="mm", max_w=None, kind="serif", weight=700, outline=2.5):
    d0 = ImageDraw.Draw(img)
    f = fit_font(d0, s, size, max_w, kind, weight) if max_w else font(size, kind, weight)
    x, y = P(xy[0]), P(xy[1])
    glow_l = Image.new("RGBA", img.size, (0, 0, 0, 0))
    f.draw(ImageDraw.Draw(glow_l), (x, y), s, GOLD_MID + (170,), anchor, P(outline + 4), GOLD_MID + (170,))
    img.alpha_composite(glow_l.filter(ImageFilter.GaussianBlur(P(7))))
    f.draw(d0, (x, y + P(3)), s, (0, 0, 0, 170), anchor, P(outline), (0, 0, 0, 170))
    f.draw(d0, (x, y), s, MAROON_DARK, anchor, P(outline), MAROON_DARK)
    mask = Image.new("L", img.size, 0)
    f.draw(ImageDraw.Draw(mask), (x, y), s, 255, anchor)
    bb = mask.getbbox()
    if bb:
        g = vgrad(bb[2] - bb[0], bb[3] - bb[1],
                  [(0, (255, 244, 196)), (.45, GOLD), (.6, (240, 180, 80)), (1, GOLD_MID)])
        layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
        layer.paste(g, (bb[0], bb[1]), mask.crop(bb))
        img.alpha_composite(layer)


def wrap(draw, s, f, max_w, max_lines):
    words, lines, cur = s.split(), [], ""
    for w_ in words:
        t = (cur + " " + w_).strip()
        if f.length(t) <= P(max_w):
            cur = t
        else:
            if cur:
                lines.append(cur)
            cur = w_
    if cur:
        lines.append(cur)
    return lines[:max_lines]


def diamond(d, cx, cy, r, fill):
    d.polygon([(P(cx), P(cy - r)), (P(cx + r), P(cy)), (P(cx), P(cy + r)), (P(cx - r), P(cy))], fill=fill)


def divider(img, y, x1, x2, color=GOLD):
    d = ImageDraw.Draw(img)
    mid = (x1 + x2) / 2
    d.line((P(x1), P(y), P(mid - 16), P(y)), fill=color + (230,), width=P(2))
    d.line((P(mid + 16), P(y), P(x2), P(y)), fill=color + (230,), width=P(2))
    diamond(d, mid, y, 7, color + (255,))
    diamond(d, mid - 22, y, 3.5, color + (255,))
    diamond(d, mid + 22, y, 3.5, color + (255,))


# ----------------------------------------------------------------------------- art
def graded_background(art_path):
    """Kedarnath / Mahadev artwork, re-framed so the deity sits left of the panels."""
    with Image.open(art_path) as src:
        art = src.convert("RGB")
    s = 1.25
    big = np.asarray(art.resize((int(W * s), int(H * s)), Image.Resampling.LANCZOS))
    x_off, y_off = 441, 520                      # crop origin inside the enlarged art (negative = extend)
    pad_r = max(0, x_off + W - big.shape[1])
    pad_b = max(0, y_off + H - big.shape[0])
    big = np.pad(big, ((0, pad_b), (0, pad_r), (0, 0)), mode="edge")
    if pad_r:                                    # soften the extended strip so it reads as shadow
        strip = Image.fromarray(big).filter(ImageFilter.GaussianBlur(14))
        big = np.concatenate([big[:, :big.shape[1] - pad_r - 40], np.asarray(strip)[:, big.shape[1] - pad_r - 40:]], 1)
    a = big[y_off:y_off + H, x_off:x_off + W].astype(np.float32) / 255.0
    a[..., 0] = np.clip(a[..., 0] * 1.16 + 0.03, 0, 1)     # warm cinematic grade, brighter
    a[..., 1] = np.clip(a[..., 1] * 1.06 + 0.01, 0, 1)
    a[..., 2] = np.clip(a[..., 2] * 0.92, 0, 1)
    lum = a.mean(-1, keepdims=True)
    a = a + (1 - lum) ** 2 * np.array([-0.035, -0.005, 0.085], np.float32)       # navy night shadows
    a = np.clip((a - 0.5) * 1.20 + 0.5 + 0.02, 0, 1)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    right = np.clip((xx - 380) / 700, 0, 1) ** 1.5 * 0.55
    bottom = np.clip((yy - 1100) / 820, 0, 1) ** 1.3 * 0.48
    top = np.clip((110 - yy) / 110, 0, 1) * 0.35
    edge = np.clip(np.abs(xx - W / 2) / (W / 2), 0, 1) ** 3.2 * 0.40
    a *= (1 - np.clip(right + bottom + top + edge, 0, 0.82))[..., None]
    img = Image.fromarray((a * 255).astype(np.uint8), "RGB").convert("RGBA")
    lay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ld = ImageDraw.Draw(lay)
    ld.ellipse((-60, 60, 460, 580), fill=(255, 190, 95, 95))        # warm halo behind the deity
    ld.ellipse((40, 140, 340, 440), fill=(255, 228, 165, 55))
    img.alpha_composite(lay.filter(ImageFilter.GaussianBlur(70)))
    rnd = random.Random(29)
    sp = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sp)
    for _ in range(170):
        x, y = rnd.randint(8, W - 8), rnd.randint(8, 1900)
        r = rnd.choice([1, 1, 1.5, 2, 3])
        sd.ellipse((x - r, y - r, x + r, y + r), fill=(255, 214, 140, rnd.randint(60, 190)))
    img.alpha_composite(sp.filter(ImageFilter.GaussianBlur(0.6)))
    return img


def bell(img, cx, top, size=1.0, chain=0):
    d = ImageDraw.Draw(img)
    if chain:
        for i in range(int(chain / 22)):
            y = top - chain + i * 22
            d.ellipse((P(cx - 6), P(y), P(cx + 6), P(y + 20)), outline=GOLD_MID + (255,), width=P(3))
    w_, h_ = 62 * size, 78 * size
    # dome
    body = Image.new("RGBA", img.size, (0, 0, 0, 0))
    bd = ImageDraw.Draw(body)
    bd.pieslice((P(cx - w_ / 2), P(top), P(cx + w_ / 2), P(top + h_ * 0.9)), 180, 360, fill=GOLD_MID + (255,))
    bd.polygon([(P(cx - w_ / 2), P(top + h_ * 0.45)), (P(cx + w_ / 2), P(top + h_ * 0.45)),
                (P(cx + w_ * 0.62), P(top + h_ * 0.95)), (P(cx - w_ * 0.62), P(top + h_ * 0.95))],
               fill=GOLD_MID + (255,))
    bd.rounded_rectangle((P(cx - w_ * 0.66), P(top + h_ * 0.9), P(cx + w_ * 0.66), P(top + h_ * 1.02)),
                         radius=P(4), fill=GOLD + (255,))
    # highlight
    bd.ellipse((P(cx - w_ * 0.32), P(top + h_ * 0.12), P(cx - w_ * 0.1), P(top + h_ * 0.5)), fill=GOLD_LIGHT + (190,))
    bd.ellipse((P(cx - 6 * size), P(top + h_ * 1.0), P(cx + 6 * size), P(top + h_ * 1.1 + 6)), fill=GOLD_DARK + (255,))
    bd.arc((P(cx - w_ * 0.5), P(top + h_ * 0.3), P(cx + w_ * 0.5), P(top + h_ * 0.8)), 20, 160, fill=GOLD_DARK + (255,), width=P(2))
    glow_l = body.filter(ImageFilter.GaussianBlur(P(8)))
    img.alpha_composite(glow_l)
    img.alpha_composite(body)


def leaf(d, x, y, length, angle, color):
    a = math.radians(angle)
    ux, uy = math.cos(a), math.sin(a)
    nx, ny = -uy, ux
    pts = []
    for t in np.linspace(0, 1, 14):
        w_ = math.sin(t * math.pi) * length * 0.22
        pts.append((x + ux * length * t + nx * w_, y + uy * length * t + ny * w_))
    for t in np.linspace(1, 0, 14):
        w_ = math.sin(t * math.pi) * length * 0.22
        pts.append((x + ux * length * t - nx * w_, y + uy * length * t - ny * w_))
    d.polygon([(P(px), P(py)) for px, py in pts], fill=color)


def foliage(img, corner):
    rnd = random.Random(7 if corner == "l" else 11)
    d = ImageDraw.Draw(img)
    for _ in range(14):
        x0 = rnd.randint(0, 150) if corner == "l" else W - rnd.randint(0, 150)
        y0 = rnd.randint(0, 120)
        ang = rnd.randint(40, 110) if corner == "l" else rnd.randint(70, 140)
        g = rnd.choice([(63, 110, 38, 235), (82, 134, 44, 235), (110, 160, 56, 235), (46, 88, 34, 235)])
        leaf(d, x0, y0, rnd.randint(55, 110), ang, g)
    for _ in range(10):                                           # warm fairy lights
        x = rnd.randint(10, 190) if corner == "l" else W - rnd.randint(10, 190)
        y = rnd.randint(8, 190)
        l = Image.new("RGBA", img.size, (0, 0, 0, 0))
        ImageDraw.Draw(l).ellipse((P(x - 4), P(y - 4), P(x + 4), P(y + 4)), fill=(255, 214, 130, 255))
        img.alpha_composite(l.filter(ImageFilter.GaussianBlur(P(4))))
        d.ellipse((P(x - 2), P(y - 2), P(x + 2), P(y + 2)), fill=(255, 244, 200, 255))


def trishul(img, cx, cy, h=70, color=GOLD):
    d = ImageDraw.Draw(img)
    d.line((P(cx), P(cy - h * .25), P(cx), P(cy + h * .5)), fill=color + (255,), width=P(5))
    for dx in (-h * .26, h * .26):
        d.arc((P(cx + dx - h * .26), P(cy - h * .1), P(cx + dx + h * .26), P(cy + h * .42)), 0 if dx < 0 else 180,
              180 if dx < 0 else 360, fill=color + (255,), width=P(4))
    for dx in (-h * .52, 0, h * .52):
        top = cy - h * (.52 if dx == 0 else .34)
        d.polygon([(P(cx + dx), P(top - 8)), (P(cx + dx - 6), P(top + 10)), (P(cx + dx + 6), P(top + 10))], fill=color + (255,))
        d.line((P(cx + dx), P(top + 8), P(cx + dx), P(cy - h * .1)), fill=color + (255,), width=P(4))
    d.line((P(cx - h * .52), P(cy - h * .1), P(cx + h * .52), P(cy - h * .1)), fill=color + (255,), width=P(4))
    d.ellipse((P(cx - 5), P(cy + h * .12), P(cx + 5), P(cy + h * .12 + 10)), fill=GOLD_DARK + (255,))


# --- row icons (gold on maroon disc)
def icon_disc(img, cx, cy, r=34):
    glow_l = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(glow_l).ellipse((P(cx - r - 4), P(cy - r - 4), P(cx + r + 4), P(cy + r + 4)), fill=GOLD_MID + (140,))
    img.alpha_composite(glow_l.filter(ImageFilter.GaussianBlur(P(6))))
    d = ImageDraw.Draw(img)
    d.ellipse((P(cx - r), P(cy - r), P(cx + r), P(cy + r)), fill=MAROON_DARK + (255,), outline=GOLD + (255,), width=P(3.5))
    d.ellipse((P(cx - r + 6), P(cy - r + 6), P(cx + r - 6), P(cy + r - 6)), outline=GOLD_DARK + (255,), width=P(1.5))


def icon_glyph(img, kind, cx, cy):
    d = ImageDraw.Draw(img)
    g = GOLD + (255,)
    if kind == "calendar":
        d.rounded_rectangle((P(cx - 15), P(cy - 13), P(cx + 15), P(cy + 15)), radius=P(3), outline=g, width=P(2.5))
        d.rectangle((P(cx - 15), P(cy - 13), P(cx + 15), P(cy - 6)), fill=g)
        for i in range(3):
            for j in range(3):
                d.rectangle((P(cx - 10 + i * 8), P(cy - 2 + j * 6), P(cx - 7 + i * 8), P(cy + 1 + j * 6)), fill=g)
    elif kind == "moon":
        d.ellipse((P(cx - 15), P(cy - 15), P(cx + 15), P(cy + 15)), fill=g)
        d.ellipse((P(cx - 6), P(cy - 19), P(cx + 21), P(cy + 10)), fill=MAROON_DARK + (255,))
        diamond(d, cx + 11, cy + 8, 3.5, g)
    elif kind == "lotus":
        for ang in (-60, -30, 0, 30, 60):
            a = math.radians(ang - 90)
            ex, ey = cx + math.cos(a) * 11, cy + 4 + math.sin(a) * 15
            d.ellipse((P(ex - 5), P(ey - 9), P(ex + 5), P(ey + 9)), fill=g, outline=MAROON_DARK + (255,), width=P(1))
        d.arc((P(cx - 18), P(cy + 4), P(cx + 18), P(cy + 20)), 0, 180, fill=g, width=P(2.5))
    elif kind == "star":
        pts = []
        for i in range(16):
            r = 18 if i % 2 == 0 else 8
            a = math.pi * i / 8 - math.pi / 2
            pts.append((P(cx + r * math.cos(a)), P(cy + r * math.sin(a))))
        d.polygon(pts, fill=g)
        d.ellipse((P(cx - 5), P(cy - 5), P(cx + 5), P(cy + 5)), fill=MAROON_DARK + (255,))
    elif kind == "sun":
        d.ellipse((P(cx - 8), P(cy - 8), P(cx + 8), P(cy + 8)), fill=g)
        for i in range(12):
            a = math.pi * i / 6
            d.line((P(cx + 12 * math.cos(a)), P(cy + 12 * math.sin(a)), P(cx + 19 * math.cos(a)), P(cy + 19 * math.sin(a))),
                   fill=g, width=P(2.5))
    elif kind == "gear":
        for i in range(8):
            a = math.pi * i / 4
            d.line((P(cx + 10 * math.cos(a)), P(cy + 10 * math.sin(a)), P(cx + 18 * math.cos(a)), P(cy + 18 * math.sin(a))),
                   fill=g, width=P(5))
        d.ellipse((P(cx - 12), P(cy - 12), P(cx + 12), P(cy + 12)), fill=g)
        d.ellipse((P(cx - 5), P(cy - 5), P(cx + 5), P(cy + 5)), fill=MAROON_DARK + (255,))


def sun_icon(img, cx, cy, size=1.0):
    l = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(l)
    r = 26 * size
    d.pieslice((P(cx - r), P(cy - r), P(cx + r), P(cy + r)), 180, 360, fill=(255, 176, 52, 255))
    d.pieslice((P(cx - r * .6), P(cy - r * .6), P(cx + r * .6), P(cy + r * .6)), 180, 360, fill=(255, 224, 120, 255))
    for i in range(1, 9):
        a = math.pi + math.pi * i / 9
        d.line((P(cx + (r + 5) * math.cos(a)), P(cy + (r + 5) * math.sin(a)), P(cx + (r + 22 * size) * math.cos(a)),
                P(cy + (r + 22 * size) * math.sin(a))), fill=(255, 190, 70, 255), width=P(3.5))
    for k in range(3):
        yy = cy + 6 + k * 8
        d.line((P(cx - r - 14 + k * 6), P(yy), P(cx + r + 14 - k * 6), P(yy)), fill=(255, 170, 60, 230 - k * 50), width=P(3))
    img.alpha_composite(l.filter(ImageFilter.GaussianBlur(P(5))))
    img.alpha_composite(l)


def moon_disc(img, cx, cy, r, illum, waxing):
    """procedural moon with a believable phase."""
    n = P(r) * 2
    rnd = np.random.default_rng(3)
    base = rnd.normal(0, 1, (n // 8 + 2, n // 8 + 2)).astype(np.float32)
    tex = np.asarray(Image.fromarray(((base - base.min()) / (np.ptp(base)) * 255).astype(np.uint8)).resize((n, n), Image.Resampling.BICUBIC)).astype(np.float32) / 255
    fine = rnd.normal(0, 1, (n, n)).astype(np.float32)
    fine = np.asarray(Image.fromarray(((fine - fine.min()) / np.ptp(fine) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))).astype(np.float32) / 255
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    nx, ny = (xx - n / 2) / (n / 2), (yy - n / 2) / (n / 2)
    rr2 = nx * nx + ny * ny
    disc = rr2 <= 1.0
    shade = np.clip(1.0 - 0.45 * rr2, 0, 1)
    lum = (165 + 70 * tex + 25 * fine) * shade
    # maria
    for mx, my, mr in [(-.25, -.2, .35), (.2, -.35, .25), (.1, .15, .3), (-.35, .25, .2)]:
        lum -= 34 * np.clip(1 - ((nx - mx) ** 2 + (ny - my) ** 2) / (mr * mr), 0, 1)
    rgb = np.stack([lum * 1.0, lum * .98, lum * .94], -1)
    # phase: lit fraction `illum`; waxing = lit on the right (northern hemisphere), waning = lit on the left
    k = 1 - 2 * illum
    chord = np.sqrt(np.clip(1 - ny * ny, 0, 1))
    lit = (nx > k * chord) if waxing else (nx < -k * chord)
    rgb = rgb * np.where(lit, 1.0, 0.20)[..., None] * 1.12
    alpha = np.where(disc, 255, 0).astype(np.uint8)
    tile = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
    tile.putalpha(Image.fromarray(alpha).filter(ImageFilter.GaussianBlur(0.8)))
    gl = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(gl).ellipse((P(cx - r - 5), P(cy - r - 5), P(cx + r + 5), P(cy + r + 5)), fill=(255, 235, 190, 120))
    img.alpha_composite(gl.filter(ImageFilter.GaussianBlur(P(9))))
    img.alpha_composite(tile, (P(cx) - n // 2, P(cy) - n // 2))
    ImageDraw.Draw(img).ellipse((P(cx - r), P(cy - r), P(cx + r), P(cy + r)), outline=GOLD + (255,), width=P(3))


def parchment(w, h, seed=5):
    rnd = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx, ny = (xx / w - .5) * 2, (yy / h - .5) * 2
    d = np.clip(np.sqrt(nx * nx * .9 + ny * ny), 0, 1.4)
    base = np.zeros((h, w, 3), np.float32)
    c1, c2 = np.array([246, 226, 176], np.float32), np.array([198, 156, 98], np.float32)
    base[:] = c1 + (c2 - c1) * np.clip(d ** 1.8, 0, 1)[..., None]
    low = rnd.normal(0, 1, (h // 40 + 2, w // 40 + 2)).astype(np.float32)
    low = np.asarray(Image.fromarray(((low - low.min()) / np.ptp(low) * 255).astype(np.uint8)).resize((w, h), Image.Resampling.BICUBIC)).astype(np.float32) / 255
    fine = rnd.normal(0, 1, (h, w)).astype(np.float32)
    fine = np.asarray(Image.fromarray(((fine - fine.min()) / np.ptp(fine) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.6))).astype(np.float32) / 255
    base += ((low - .5) * 34 + (fine - .5) * 22)[..., None] * np.array([1, 1, .85], np.float32)
    edge = np.clip(1 - np.minimum.reduce([xx, w - xx, yy, h - yy]) / (min(w, h) * .06), 0, 1)
    base *= (1 - edge * .22)[..., None]
    return Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), "RGB").convert("RGBA")


def parchment_panel(img, box, radius=34):
    x1, y1, x2, y2 = box_px(box)
    tex = parchment(x2 - x1, y2 - y1)
    m = rrmask((x2 - x1, y2 - y1), (0, 0, x2 - x1 - 1, y2 - y1 - 1), P(radius))
    glow(img, box, radius, GOLD_MID, 12, 120, 3)
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    layer.paste(tex, (x1, y1), m)
    img.alpha_composite(layer)
    ring(img, box, radius, 7)
    bx = (box[0] + 11, box[1] + 11, box[2] - 11, box[3] - 11)
    ring(img, bx, radius - 8, 1.6, [(0, GOLD_DARK), (1, GOLD_DARK)])
    d = ImageDraw.Draw(img)
    for cx, cy in ((box[0] + 20, box[1] + 20), (box[2] - 20, box[1] + 20), (box[0] + 20, box[3] - 20), (box[2] - 20, box[3] - 20)):
        diamond(d, cx, cy, 6, GOLD + (255,))
        diamond(d, cx, cy, 3, MAROON + (255,))


def ribbon_title(img, cx, cy, w_, h_, s, size=40):
    box = (cx - w_ / 2, cy - h_ / 2, cx + w_ / 2, cy + h_ / 2)
    plaque(img, box, radius=h_ / 2.2, border=4.5)
    d = ImageDraw.Draw(img)
    diamond(d, box[0] + 26, cy, 6, GOLD + (255,))
    diamond(d, box[2] - 26, cy, 6, GOLD + (255,))
    gold_text(img, (cx, cy - 2), s, size, max_w=w_ - 100, outline=1.5)


# ----------------------------------------------------------------------------- scene pieces
def shivling(img, cx, base_y):
    d = ImageDraw.Draw(img)
    # water glow
    wl = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(wl).ellipse((P(cx - 190), P(base_y - 40), P(cx + 190), P(base_y + 60)), fill=(180, 220, 255, 90))
    img.alpha_composite(wl.filter(ImageFilter.GaussianBlur(P(16))))
    # peeth (base)
    d.ellipse((P(cx - 150), P(base_y - 30), P(cx + 150), P(base_y + 50)), fill=(26, 16, 18, 255), outline=GOLD + (255,), width=P(3))
    d.rounded_rectangle((P(cx - 132), P(base_y - 62), P(cx + 132), P(base_y + 8)), radius=P(30), fill=(30, 20, 22, 255), outline=GOLD_MID + (255,), width=P(2.5))
    # lingam body
    body = Image.new("RGBA", img.size, (0, 0, 0, 0))
    bd = ImageDraw.Draw(body)
    bd.rounded_rectangle((P(cx - 70), P(base_y - 190), P(cx + 70), P(base_y - 52)), radius=P(66), fill=(14, 18, 24, 255))
    bd.ellipse((P(cx - 70), P(base_y - 215), P(cx + 70), P(base_y - 130)), fill=(18, 24, 32, 255))
    bd.ellipse((P(cx - 46), P(base_y - 206), P(cx - 18), P(base_y - 160)), fill=(110, 130, 150, 120))
    hl = Image.new("L", img.size, 0)
    ImageDraw.Draw(hl).rounded_rectangle((P(cx - 56), P(base_y - 196), P(cx - 30), P(base_y - 60)), radius=P(13), fill=120)
    hl = ImageChops.multiply(hl.filter(ImageFilter.GaussianBlur(P(7))), body.getchannel("A"))
    body.alpha_composite(Image.merge("RGBA", (Image.new("L", img.size, 150), Image.new("L", img.size, 170), Image.new("L", img.size, 200), hl)))
    img.alpha_composite(body)
    for k in range(3):                                            # tripundra
        y = base_y - 140 + k * 20
        d.rounded_rectangle((P(cx - 56), P(y), P(cx + 56), P(y + 8)), radius=P(4), fill=(250, 246, 236, 255))
    d.ellipse((P(cx - 12), P(base_y - 108), P(cx + 12), P(base_y - 84)), fill=(206, 32, 28, 255), outline=GOLD + (255,), width=P(2))
    # bilva leaves
    for ang, col in ((-35, (70, 126, 46, 255)), (30, (86, 148, 52, 255)), (-95, (60, 112, 40, 255))):
        leaf(d, cx, base_y - 205, 58, ang - 90, col)
    # flowers (hibiscus + white)
    rnd = random.Random(4)
    for fx, fy, col in ((-120, 12, (214, 28, 36)), (-72, 24, (240, 240, 236)), (118, 14, (214, 28, 36)), (80, 28, (236, 70, 60)),
                        (-150, 30, (230, 60, 54)), (150, 34, (240, 240, 236))):
        for k in range(5):
            a = math.radians(k * 72 + rnd.randint(0, 20))
            px_, py_ = cx + fx + 13 * math.cos(a), base_y + fy + 9 * math.sin(a)
            d.ellipse((P(px_ - 11), P(py_ - 11), P(px_ + 11), P(py_ + 11)), fill=col + (255,))
        d.ellipse((P(cx + fx - 5), P(base_y + fy - 4), P(cx + fx + 5), P(base_y + fy + 6)), fill=(255, 205, 80, 255))
    # trickling water
    for k in range(7):
        x = cx - 120 + k * 40 + rnd.randint(-8, 8)
        d.line((P(x), P(base_y + 38), P(x + rnd.randint(-5, 5)), P(base_y + 90)), fill=(210, 235, 255, 150), width=P(3))


def book_stack(img, cx, cy):
    d = ImageDraw.Draw(img)
    cols = [(166, 82, 26), (200, 120, 40), (140, 62, 24), (220, 150, 60)]
    for i, c in enumerate(cols):
        y = cy + 30 - i * 20
        d.rounded_rectangle((P(cx - 62 + i * 3), P(y - 8), P(cx + 62 - i * 2), P(y + 10)), radius=P(3), fill=c + (255,), outline=(60, 24, 8, 255), width=P(1.5))
        d.rectangle((P(cx - 56 + i * 3), P(y + 3), P(cx + 58 - i * 2), P(y + 7)), fill=(250, 232, 190, 255))


# ----------------------------------------------------------------------------- main render
def render_panchang_poster(day_iso, data, brand_photo, art_path, out_path):
    """data = panchang.display.build_display(...)[0].  Returns out_path."""
    required = ["samvat", "masa_paksha", "tithi", "nakshatra", "yoga", "karana",
                "sunrise", "sunset", "rahukaal", "yamaganda", "gulika", "abhijit", "moonrise", "moonset"]
    missing = [k for k in required if not data.get(k)]
    if missing:
        raise RuntimeError("Panchang poster blocked, missing fields: " + ", ".join(missing))
    if not Path(brand_photo).is_file() or Path(brand_photo).stat().st_size < 1000:
        raise FileNotFoundError("Original brand photo missing: " + str(brand_photo))

    base = graded_background(art_path)
    img = Image.new("RGBA", (W * S, H * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # ---- outer frame
    ring(img, (12, 12, W - 12, H - 12), 34, 6)
    ring(img, (28, 28, W - 28, H - 28), 26, 1.8, [(0, GOLD_DARK), (1, GOLD_DARK)])

    # ---- top: om line, bells, foliage
    foliage(img, "l")
    foliage(img, "r")
    bell(img, 112, 112, 1.3, chain=95)
    bell(img, 1000, 112, 1.3, chain=95)
    bell(img, 52, 340, 0.75, chain=170)
    bell(img, 1030, 340, 0.75, chain=170)
    gold_text(img, (640, 62), "ॐ  सनातन: सनातन का रहस्य", 42, max_w=600, outline=1.6)

    # ---- title plaque + date (shifted right so the deity's face stays visible)
    tb = (336, 112, 944, 282)
    plaque(img, tb, radius=48, border=7, glow_alpha=150)
    diamond(d, 640, 106, 13, GOLD + (255,))
    diamond(d, 640, 106, 6, MAROON + (255,))
    diamond(d, 640, 288, 13, GOLD + (255,))
    gold_text(img, (640, 198), "दैनिक पंचांग", 108, max_w=520, outline=3)
    text(img, (700, 346), data["date_line"], 50, fill=(255, 250, 238), max_w=520, stroke=1.2)
    divider(img, 388, 470, 940)

    # ---- parchment panel
    PX1, PY1, PX2, PY2 = 452, 420, 1052, 1172
    parchment_panel(img, (PX1, PY1, PX2, PY2))
    ribbon_title(img, (PX1 + PX2) / 2, PY1 + 2, 520, 78, "आज का शुभ वैदिक पंचांग", 38)
    rows = [("calendar", "विक्रम संवत", data["samvat"], ""),
            ("moon", "मास / पक्ष", data["masa_paksha"], ""),
            ("lotus", "तिथि", data["tithi"], data.get("tithi_sub", "")),
            ("star", "नक्षत्र", data["nakshatra"], data.get("nakshatra_sub", "")),
            ("sun", "योग", data["yoga"], data.get("yoga_sub", "")),
            ("gear", "करण", data["karana"], data.get("karana_sub", ""))]
    y0, rh = PY1 + 60, 111
    for i, (ic, lab, main, sub) in enumerate(rows):
        cy = y0 + i * rh + rh / 2
        if i:
            d.line((P(PX1 + 24), P(y0 + i * rh), P(PX2 - 24), P(y0 + i * rh)), fill=(120, 70, 30, 140), width=P(1.6))
        icon_disc(img, PX1 + 52, cy, 33)
        icon_glyph(img, ic, PX1 + 52, cy)
        lb = (PX1 + 94, cy - 26, PX1 + 270, cy + 26)
        paste_grad(img, lb, [(0, MAROON_LIGHT), (1, MAROON_DARK)], 22)
        ring(img, lb, 22, 2.2, [(0, GOLD), (1, GOLD_DARK)])
        text(img, ((lb[0] + lb[2]) / 2, cy + 1), lab, 27, fill=GOLD_LIGHT, max_w=150, shadow=False)
        vx = P(PX2 - 26)
        f_main = fit_font(d, main, 40, 262, "serif", 700, 22)
        if sub:
            lines = sub.split("\n")[:2]
            fs = [fit_font(d, ln, 25, 262, "serif", 600, 18) for ln in lines]
            total = 40 + 29 * len(lines)
            ty = cy - total / 2 + 22
            f_main.draw(d, (vx, P(ty)), main, INK + (255,), "rm")
            for li, (ln, ff) in enumerate(zip(lines, fs)):
                ff.draw(d, (vx, P(ty + 36 + li * 29)), ln, (96, 46, 20, 255), "rm")
        else:
            f_main.draw(d, (vx, P(cy)), main, INK + (255,), "rm")

    # ---- sunrise / sunset panel
    sb = (452, 1198, 1052, 1352)
    plaque(img, sb, radius=28, border=5)
    ribbon_title(img, 752, 1198, 420, 58, "सूर्योदय - सूर्यास्त", 34)
    d.line((P(752), P(1242), P(752), P(1336)), fill=GOLD_MID + (200,), width=P(2))
    for cx, lab, val in ((602, "सूर्योदय", data["sunrise"]), (904, "सूर्यास्त", data["sunset"])):
        sun_icon(img, cx - 84, 1316, 0.9)
        text(img, (cx + 40, 1284), lab, 30, fill=(255, 246, 224))
        text(img, (cx + 40, 1326), val, 36, fill=(255, 250, 238), max_w=165, weight=700)

    # ---- moon + auspicious times panel
    mb = (452, 1376, 1052, 1702)
    plaque(img, mb, radius=28, border=5)
    ribbon_title(img, 752, 1376, 260, 58, "चन्द्रमा", 34)
    moon_disc(img, 752, 1470, 50, data["moon_illumination"], data["waxing"])

    def rng(t):
        return f"{t[0]} से\n{t[1]} तक"
    ab = rng(data["abhijit"]) if not data.get("abhijit_note") else "बुधवार को\nमान्य नहीं"
    for cx, lab, val in ((566, "राहुकाल", rng(data["rahukaal"])), (940, "अभिजीत मुहूर्त", ab)):
        text(img, (cx, 1432), lab, 30, fill=GOLD_LIGHT, max_w=170)
        for li, ln in enumerate(val.split("\n")):
            text(img, (cx, 1472 + li * 34), ln, 27, fill=(255, 246, 224), max_w=170, weight=600, shadow=False)
    d.line((P(476), P(1534), P(1028), P(1534)), fill=GOLD_DARK + (200,), width=P(1.5))
    cells = [(1, 0, "यमगण्ड", f"{data['yamaganda'][0]} - {data['yamaganda'][1]}"),
             (1, 1, "गुलिक काल", f"{data['gulika'][0]} - {data['gulika'][1]}"),
             (2, 0, "चन्द्रोदय", data["moonrise"]),
             (2, 1, "चन्द्रास्त", data["moonset"])]
    for r_, c_, lab, val in cells:
        cx = 604 if c_ == 0 else 900
        y = 1562 + (r_ - 1) * 68
        text(img, (cx, y), lab, 25, fill=GOLD_LIGHT, max_w=240, shadow=False)
        text(img, (cx, y + 31), val, 27, fill=(255, 246, 224), max_w=270, weight=600, shadow=False)
    d.line((P(752), P(1548), P(752), P(1682)), fill=GOLD_DARK + (160,), width=P(1.5))

    # ---- special + footer
    sp = (392, 1722, 1052, 1826)
    plaque(img, sp, radius=30, border=5)
    ribbon_title(img, 700, 1722, 300, 54, "आज का विशेष", 32)
    f_sp = font(28, "serif", 600)
    lines = wrap(d, data["special"], f_sp, 500, 2)
    for li, ln in enumerate(lines):
        text(img, (655, 1768 + li * 34 + (14 if len(lines) == 1 else 0)), ln, 28, fill=(255, 244, 222), weight=600, shadow=False)
    book_stack(img, 986, 1782)

    fb = (404, 1842, 928, 1902)
    plaque(img, fb, radius=28, border=5)
    gold_text(img, (666, 1873), "हर हर महादेव", 46, max_w=360, outline=1.8)
    trishul(img, 446, 1876, 42)
    trishul(img, 886, 1876, 42)

    # ---- shivling, bottom left
    shivling(img, 182, 1796)

    # ---- photo (pixel-exact, pasted last) + frame + name ribbon
    PHX, PHW = 30, 392
    with Image.open(brand_photo) as src:
        ph = ImageOps.exif_transpose(src).convert("RGB")
        PHH = round(PHW * ph.height / ph.width)
        PHY = 888
        ph_small = ph.resize((PHW, PHH), Image.Resampling.LANCZOS)
    glow(img, (PHX - 8, PHY - 8, PHX + PHW + 8, PHY + PHH + 8), 18, GOLD_MID, 14, 160, 4)
    ring(img, (PHX - 12, PHY - 12, PHX + PHW + 12, PHY + PHH + 12), 20, 9)
    ring(img, (PHX - 3, PHY - 3, PHX + PHW + 3, PHY + PHH + 3), 8, 2.2, [(0, GOLD_DARK), (1, GOLD_DARK)])
    ny = PHY + PHH + 16
    nb = (10, ny, 442, ny + 124)
    glow(img, nb, 20, GOLD_MID, 10, 120, 3)
    paste_grad(img, nb, [(0, (236, 188, 98)), (.5, (205, 148, 62)), (1, (150, 96, 34))], 22)
    ring(img, nb, 22, 4, [(0, GOLD_LIGHT), (1, GOLD_DARK)])
    text(img, (226, ny + 40), "स्वामी सत्येन्द्र नाथ जी", 41, fill=(70, 22, 8), max_w=396, shadow=False)
    sb2 = (84, ny + 76, 368, ny + 112)
    paste_grad(img, sb2, [(0, MAROON), (1, MAROON_DARK)], 16)
    ring(img, sb2, 16, 2, [(0, GOLD), (1, GOLD_DARK)])
    for cx, word in ((130, "भक्ति"), (226, "ज्ञान"), (322, "साधना")):
        text(img, (cx, ny + 95), word, 25, fill=CREAM, shadow=False)
    diamond(d, 178, ny + 95, 4, GOLD + (255,))
    diamond(d, 274, ny + 95, 4, GOLD + (255,))

    # ---- composite: base art + overlay (downsampled) + photo
    over = img.resize((W, H), Image.Resampling.LANCZOS)
    out = Image.alpha_composite(base, over)
    out.paste(ph_small, (PHX, PHY))
    out = out.convert("RGB")
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    out.save(out_path, "JPEG", quality=96, subsampling=0, optimize=True)
    return out_path