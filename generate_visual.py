"""Zero-cost devotional artwork generator.

Panchang and deity artwork are kept strictly separate. The creator portrait is
never accepted as a background asset; it is handled only by the Panchang
poster renderer as a distinct foreground photo.
"""
import os, math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageOps

DATE = os.getenv("PUBLISH_DATE", "")
SLOT = os.getenv("PUBLISH_SLOT", "panchang")
W, H = 1080, 1920
ASSET_DIR = Path("assets/devotional-backgrounds")

SLOT_FILES = {
    "panchang": ["panchang.png", "panchang.jpg", "panchang.webp"],
    "mahadev": ["mahadev.png", "mahadev.jpg", "mahadev.webp"],
    "hanuman": ["hanuman.png", "hanuman.jpg", "hanuman.webp"],
    "durga": ["durga.png", "durga.jpg", "durga.webp"],
    "sanatan": ["sanatan.png", "sanatan.jpg", "sanatan.webp"],
}

# Shared devotional artwork (Shiva / Kedarnath). Used only for the Panchang and Mahadev slots.
DEFAULT_ART = {"panchang": "1795955034249.jpg", "mahadev": "1795955034249.jpg"}
BRAND_PHOTO = os.getenv("SANATAN_BRAND_PHOTO", "assets/file_000000007b188211aa5f9196c1a4b353.webp")


def local_background():
    """Build a neutral dark-maroon/gold fallback without using personal photos."""
    im = Image.new("RGB", (W, H))
    px = im.load()
    for y in range(H):
        for x in range(W):
            nx = (x-W*.42)/(W*.78)
            ny = (y-H*.35)/(H*.78)
            glow = max(0, 1-math.sqrt(nx*nx+ny*ny))
            vign = max(0, 1-((x-W/2)**2/(W*.78)**2+(y-H/2)**2/(H*.8)**2))
            px[x, y] = (int(5+22*glow+5*vign), int(3+5*glow), int(14+18*glow))
    light = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(light).ellipse((90, 170, 930, 1050), fill=(255, 165, 45, 65))
    im = Image.alpha_composite(im.convert("RGBA"), light.filter(ImageFilter.GaussianBlur(150)))
    d = ImageDraw.Draw(im)
    cx, cy = 520, 560
    for i in range(36):
        a = 2*math.pi*i/36
        d.line((cx, cy, cx+int(670*math.cos(a)), cy+int(670*math.sin(a))),
               fill=(238, 174, 75, 18), width=3)
    base = 1500
    d.polygon([(0,base+70),(160,base-40),(250,base+20),(360,base-120),
               (460,base-30),(560,base-180),(650,base-40),(780,base-130),
               (900,base-15),(1080,base-75),(1080,H),(0,H)], fill=(13,5,18,235))
    d.polygon([(410,base-70),(560,base-360),(710,base-70)], fill=(18,7,20,245))
    d.rectangle((470,base-70,650,base+100), fill=(18,7,20,245))
    for x, y in [(145,1450),(360,1390),(745,1420),(925,1470),(555,1240)]:
        d.ellipse((x-5,y-5,x+5,y+5), fill=(255,192,90,190))
    d.rounded_rectangle((24,24,W-24,H-24), radius=34, outline=(210,158,76,180), width=3)
    d.rounded_rectangle((38,38,W-38,H-38), radius=30, outline=(255,219,145,70), width=1)
    return im.convert("RGB")

def main():
    if SLOT not in SLOT_FILES:
        raise RuntimeError("Unknown visual slot: " + SLOT)
    out = Path("generated")
    out.mkdir(exist_ok=True)
    target = out / f"{DATE}-{SLOT}-art.png"
    chosen = next((candidate for name in SLOT_FILES[SLOT]
                   for candidate in (ASSET_DIR/name, Path("assets")/name)
                   if candidate.is_file()), None)
    if not chosen and SLOT in DEFAULT_ART and (Path("assets")/DEFAULT_ART[SLOT]).is_file():
        chosen = Path("assets")/DEFAULT_ART[SLOT]
    if chosen and Path(chosen).resolve() == Path(BRAND_PHOTO).resolve():
        raise RuntimeError("The creator portrait must never be used as artwork")
    if chosen:
        with Image.open(chosen) as src:
            ImageOps.fit(src.convert("RGB"), (W, H), Image.Resampling.LANCZOS).save(target, "PNG", optimize=True)
        print("USING SLOT-SPECIFIC DEVOTIONAL ART:", chosen)
    else:
        local_background().save(target, "PNG", optimize=True)
        print("USING ZERO-COST FALLBACK; no personal photo or external image API used.")
    with Image.open(target) as check:
        check.verify()
        if check.size != (W, H):
            raise RuntimeError(f"Artwork must be 1080x1920, got {check.size}")
    print("ARTWORK READY:", target, target.stat().st_size, "bytes")

if __name__ == "__main__":
    main()
