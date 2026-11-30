"""Offline visual QA for the Panchang poster. No APIs and no Facebook calls."""
import hashlib, os, subprocess, sys
from pathlib import Path
from PIL import Image
from datetime import datetime
from panchang.engine import IST
from panchang.display import build_display
from poster_panchang import font
os.chdir(Path(__file__).resolve().parents[1])
os.environ["PUBLISH_SLOT"]="panchang"
today=datetime.now(IST).date()
today_iso=today.isoformat()
display_date=today.strftime("%d-%m-%Y")
os.environ["PUBLISH_DATE"]=today_iso
photo=Path(os.getenv("SANATAN_BRAND_PHOTO","assets/file_000000007b188211aa5f9196c1a4b353.webp"))
clock_font=font(20)
assert all(run_font is clock_font.lat for _, run_font in clock_font._runs("07:13 AM")), "AM/PM clock text must use the Latin font"
if not photo.is_file() or photo.stat().st_size<1000: raise SystemExit(f"Original photo missing or invalid: {photo}")
before=hashlib.sha256(photo.read_bytes()).hexdigest()
subprocess.run([sys.executable,"generate_visual.py"],check=True,env=os.environ.copy())
from publish import create_poster
sample={"vikram_samvat":"2083","masa":"मार्गशीर्ष","paksha":"शुक्ल पक्ष",
"tithi":{"name_local":"एकादशी"},"nakshatra":{"name_local":"रोहिणी"},
"yoga":{"name_local":"शुभ"},"karana":{"name_local":"बव"},
"timings":{"sunrise":"06:55","sunset":"17:24","moonrise":"22:37","moonset":"11:21",
"rahukaal":"16:05 - 17:24","yamaganda":"12:09 - 13:28","gulika":"14:47 - 16:05",
"abhijit_muhurta":"11:48 - 12:30"}}
computed, warnings, missing = build_display(today)
if missing: raise SystemExit("Computed Panchang fields missing: " + ", ".join(missing))
poster=create_poster(today_iso,display_date,"panchang",
{"title":"दैनिक पंचांग","text":"नमस्कार","special":"ईश्वर-स्मरण और सेवा का संकल्प लें।"},sample,"offline QA sample",panchang_display=computed)
with Image.open(poster) as image:
 image.verify()
with Image.open(poster) as image:
 assert image.size==(1080,1920),image.size
after=hashlib.sha256(photo.read_bytes()).hexdigest()
assert before==after,"Original portrait file was modified"
print("PASS: {} date={} backend={} 1080x1920; original portrait SHA-256 unchanged".format(poster, today_iso, computed.get("_backend")) )
