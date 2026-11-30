"""Offline checks for the Panchang engine and poster. Run: python scripts/test_panchang_engine.py
No network and no API keys. Fails loudly if any required poster field is empty."""
import hashlib, os, sys, tempfile
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from panchang import engine
from panchang.display import build_display, REQUIRED

PHOTO = os.getenv("SANATAN_BRAND_PHOTO", "assets/file_000000007b188211aa5f9196c1a4b353.webp")
ART = "assets/1795955034249.jpg"


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)
    print("OK  ", msg)


def main():
    # 1. Known reference days (names confirmed against the API output stored in generated/2026-11-2x-panchang.json)
    r28, r29 = engine.compute_day(date(2026, 11, 28)), engine.compute_day(date(2026, 11, 29))
    check((r28["tithi"]["name"], r28["nakshatra"]["name"], r28["yoga"]["name"], r28["karana"]["name"]) ==
          ("पंचमी", "पुनर्वसु", "शुक्ल", "कौलव"), "28 Nov 2026 tithi/nakshatra/yoga/karana")
    check((r29["tithi"]["name"], r29["nakshatra"]["name"], r29["yoga"]["name"], r29["karana"]["name"]) ==
          ("षष्ठी", "पुष्य", "ब्रह्म", "गरज"), "29 Nov 2026 tithi/nakshatra/yoga/karana")
    check(r29["masa"] == "मार्गशीर्ष" and r29["paksha"] == "कृष्ण पक्ष" and r29["samvat"] == 2083,
          "29 Nov 2026 Purnimanta masa, paksha, Vikram Samvat")
    # 30 Nov 2026 independent Delhi reference: Drik Panchang and VedicDrishti.
    r30 = engine.compute_day(date(2026, 11, 30))
    check((r30["tithi"]["name"], r30["nakshatra"]["name"], r30["yoga"]["name"], r30["karana"]["name"]) ==
          ("सप्तमी", "आश्लेषा", "इन्द्र", "विष्टि (भद्रा)"), "30 Nov 2026 Delhi Panchang limbs")
    check(r30["masa"] == "मार्गशीर्ष" and r30["paksha"] == "कृष्ण पक्ष" and r30["samvat"] == 2083,
          "30 Nov 2026 Purnimanta masa, paksha, Vikram Samvat")
    for got, want in ((r30["sunrise"], (6, 55)), (r30["sunset"], (17, 24))):
        check(abs((got.hour * 60 + got.minute) - (want[0] * 60 + want[1])) <= 2,
              f"30 Nov Delhi solar time {want[0]:02d}:{want[1]:02d} within 2 min")
    for key, start, end in (("rahukaal",(8,13),(9,32)),("yamaganda",(10,51),(12,9)),
                            ("gulika",(13,28),(14,46)),("abhijit",(11,48),(12,30))):
        a,b=r30[key]
        got=((a.hour*60+a.minute),(b.hour*60+b.minute))
        exp=(start[0]*60+start[1],end[0]*60+end[1])
        check(max(abs(got[0]-exp[0]),abs(got[1]-exp[1])) <= 2, f"30 Nov Delhi {key} within 2 min")
    # 2. Delhi sunrise/sunset within 2 minutes of the published 28 Nov values (06:53 / 17:24)
    for got, want in ((r28["sunrise"], (6, 53)), (r28["sunset"], (17, 24))):
        check(abs((got.hour * 60 + got.minute) - (want[0] * 60 + want[1])) <= 2, f"Delhi {want[0]:02d}:{want[1]:02d} within 2 min")
    # 3. Structural rules for every day of a year
    d = date(2026, 1, 1)
    while d <= date(2026, 12, 31):
        r = engine.compute_day(d)
        sr, ss = r["sunrise"], r["sunset"]
        assert 9 < (ss - sr).total_seconds() / 3600 < 15, d
        for key in ("rahukaal", "yamaganda", "gulika", "abhijit"):
            a, b = r[key]
            assert sr <= a < b <= ss, (d, key)
        mins = (r["rahukaal"][1] - r["rahukaal"][0]).total_seconds() / 60
        assert abs(mins - (ss - sr).total_seconds() / 60 / 8) < 0.01, d
        assert 1 <= r["tithi"]["number"] <= 30 and r["tithi"]["end"] > sr, d
        d += timedelta(days=7)
    check(True, "52 weekly samples: rahukaal/yamaganda/gulika/abhijit inside daylight, tithi ends after sunrise")
    # 4. Sunday Rahukaal is the 8th daytime part (last eighth) - the value the old sample poster got wrong
    check(abs((r29["rahukaal"][1] - r29["sunset"]).total_seconds()) < 1, "Sunday Rahukaal ends at sunset")
    # 5. Display strings: nothing required may be empty
    D, warns, missing = build_display(date(2026, 11, 29))
    check(not missing, "all required poster fields present: " + ", ".join(REQUIRED[:4]) + " ...")
    # 6. Poster renders at 1080x1920 and does not touch the original photograph
    if Path(PHOTO).is_file() and Path(ART).is_file():
        from PIL import Image, ImageOps
        import poster_panchang as pp
        before = hashlib.sha256(Path(PHOTO).read_bytes()).hexdigest()
        with tempfile.TemporaryDirectory() as t:
            art = Path(t) / "art.png"
            ImageOps.fit(Image.open(ART).convert("RGB"), (1080, 1920)).save(art)
            out = pp.render_panchang_poster("2026-11-29", D, PHOTO, art, Path(t) / "p.jpg")
            check(Image.open(out).size == (1080, 1920), "poster is 1080x1920")
        check(hashlib.sha256(Path(PHOTO).read_bytes()).hexdigest() == before, "original photo SHA256 unchanged")
        bad = dict(D, sunrise="")
        try:
            pp.render_panchang_poster("x", bad, PHOTO, ART, "/tmp/never.jpg")
            raise AssertionError("poster should have been blocked")
        except RuntimeError:
            check(True, "poster blocked when a required field is empty")
    print("backend:", r29["backend"], "| moon-based end times approximate:", r29["approximate_moon"])
    print("ALL PANCHANG CHECKS PASSED")


if __name__ == "__main__":
    main()
