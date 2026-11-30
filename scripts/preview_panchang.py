"""Render the Panchang poster for any date locally. No API keys, no Gemini, no Facebook, nothing is posted.
Usage: python scripts/preview_panchang.py [YYYY-MM-DD]   -> generated/preview-YYYY-MM-DD-panchang.jpg"""
import os, sys
from datetime import date, datetime
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PIL import Image, ImageOps
from panchang.display import build_display
import poster_panchang as pp

day = datetime.strptime(sys.argv[1], "%Y-%m-%d").date() if len(sys.argv) > 1 else date.today()
photo = os.getenv("SANATAN_BRAND_PHOTO", "assets/file_000000007b188211aa5f9196c1a4b353.webp")
art_src = Path("assets/1795955034249.jpg")
Path("generated").mkdir(exist_ok=True)
art = Path(f"generated/preview-{day}-art.png")
ImageOps.fit(Image.open(art_src).convert("RGB"), (1080, 1920), Image.Resampling.LANCZOS).save(art)
data, warns, missing = build_display(day)
if missing:
    raise SystemExit("Missing fields: " + ", ".join(missing))
out = pp.render_panchang_poster(str(day), data, photo, art, f"generated/preview-{day}-panchang.jpg")
print("Preview written:", out, "| engine:", data["_backend"])
