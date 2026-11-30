"""Turn engine output (and optional API data) into the exact strings printed on the poster."""
import re
import unicodedata
from datetime import datetime

from . import engine

WEEKDAY_HI = ["सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार", "रविवार"]
MONTH_SHORT = ["जन.", "फर.", "मार्च", "अप्रै.", "मई", "जून", "जुल.", "अग.", "सित.", "अक्टू.", "नव.", "दिस."]
MONTH_HI = ["जनवरी", "फरवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त",
            "सितम्बर", "अक्टूबर", "नवम्बर", "दिसम्बर"]

TITHI_DEVTA = {
    1: "अग्नि देव", 2: "ब्रह्मा जी", 3: "माता गौरी", 4: "श्री गणेश जी", 5: "श्री नाग देवता",
    6: "श्री कार्तिकेय स्वामी", 7: "श्री सूर्य देव", 8: "भगवान शिव और माँ दुर्गा", 9: "माँ दुर्गा",
    10: "धर्मराज", 11: "श्री विष्णु भगवान", 12: "श्री विष्णु भगवान", 13: "भगवान शिव (प्रदोष)",
    14: "भगवान शिव", 15: "चन्द्र देव और श्री सत्यनारायण",
}

REQUIRED = ["samvat", "masa_paksha", "tithi", "nakshatra", "yoga", "karana", "sunrise", "sunset",
            "rahukaal", "yamaganda", "gulika", "abhijit", "moonrise", "moonset"]


def clock(dt):
    return dt.strftime("%I:%M %p") if dt else ""


def _period(dt):
    h = dt.hour
    if 4 <= h < 12:
        return "प्रातः"
    if 12 <= h < 16:
        return "दोपहर"
    if 16 <= h < 20:
        return "सायं"
    return "रात्रि"


def until(end, day):
    """e.g. 'सायं 07:42 तक' ; adds 'अगले दिन' when the end falls after midnight."""
    if not end:
        return ""
    t = f"{_period(end)} {end.strftime('%I:%M')} तक"
    if end.date() > day:
        t += f" ({end.day} {MONTH_SHORT[end.month - 1]})"
    return t


def _norm(s):
    s = unicodedata.normalize("NFC", str(s))
    s = re.sub(r"\(.*?\)", "", s)
    return re.sub(r"[\s\u093c\-]", "", s)


def _api_name(v):
    if isinstance(v, dict):
        for k in ("name_local", "full_name_local", "name"):
            if v.get(k):
                return str(v[k])
        return ""
    return str(v) if v else ""


def _api_get(api, key):
    if not isinstance(api, dict):
        return ""
    for scope in (api, api.get("data") if isinstance(api.get("data"), dict) else {}):
        if scope.get(key):
            return _api_name(scope.get(key))
    return ""


def _limb(item, day, show_ends=True):
    """main text + 'तत्पश्चात ...' sub text for an element that changes during the day."""
    main = item["name"]
    if not (show_ends and item.get("end")):
        return main, ""
    sub = until(item["end"], day) + f"\nतत्पश्चात {item['next']}"
    return main, sub


def build_display(day, computed=None, api=None):
    """Return (display dict, warnings list). ``day`` is a datetime.date (IST calendar day)."""
    c = computed or engine.compute_day(day)
    warnings = []
    # Do not publish approximate lunar calculations as precise Panchang timings.
    # The workflow installs pyswisseph; if it is unavailable, fail closed.
    if c.get("approximate_moon") or c.get("backend") != "swisseph":
        warnings.append("Swiss Ephemeris unavailable: lunar positions and limb end-times are approximate")
    # cross-check the API (if given). Computed values stay on the poster, so names and
    # end-times always belong together; any disagreement is reported, never hidden.
    for key, label in (("tithi", "tithi"), ("nakshatra", "nakshatra"), ("yoga", "yoga"), ("karana", "karana")):
        got = _api_get(api, key)
        if got and _norm(got) != _norm(c[key]["name"]):
            warnings.append(f"{label}: API='{got}' engine='{c[key]['name']}'")

    d = {
        "date_line": f"{WEEKDAY_HI[day.weekday()]}, {day.day} {MONTH_HI[day.month - 1]} {day.year}",
        "samvat": f"{c['samvat']}",
        "masa_paksha": f"{c['masa']} {c['paksha']}",
    }
    for key in ("tithi", "nakshatra", "yoga", "karana"):
        d[key], d[key + "_sub"] = _limb(c[key], day)
    d["moon_rashi"] = c["moon_rashi"]
    d["sunrise"], d["sunset"] = clock(c["sunrise"]), clock(c["sunset"])
    d["moonrise"] = clock(c["moonrise"]) if c["moonrise"] else "आज नहीं"
    d["moonset"] = clock(c["moonset"]) if c["moonset"] else "आज नहीं"
    for key in ("rahukaal", "yamaganda", "gulika", "abhijit"):
        a, b = c[key]
        d[key] = (clock(a), clock(b))
    d["abhijit_note"] = c["abhijit_note"]
    n = c["tithi"]["number"]
    devta = TITHI_DEVTA.get(n if n <= 15 else n - 15)
    if n == 30:
        d["special"] = "अमावस्या तिथि पितृ-स्मरण, तर्पण और दान के लिए शुभ मानी जाती है।"
    elif devta:
        d["special"] = f"{c['tithi']['name']} तिथि {devta} की उपासना और साधना के लिए शुभ मानी जाती है।"
    else:
        d["special"] = "आज के दिन ईश्वर-स्मरण, सद्कर्म और सेवा का संकल्प लें।"
    d["moon_illumination"] = c["moon_illumination"]
    d["waxing"] = c["waxing"]
    d["_backend"] = c["backend"]
    missing = [k for k in REQUIRED if not d.get(k)]
    for key in ("tithi", "nakshatra", "yoga", "karana"):
        if not c.get(key) or not c[key].get("name") or not c[key].get("end") or not c[key].get("next"):
            missing.append(key + " calculation/name/end-time")
    for key in ("sunrise", "sunset", "rahukaal", "yamaganda", "gulika", "abhijit"):
        value = c.get(key)
        if not value or (isinstance(value, tuple) and (len(value) != 2 or not all(value))):
            missing.append(key + " timing")
    if c.get("approximate_moon") or c.get("backend") != "swisseph":
        missing.append("Swiss Ephemeris precision backend")
    return d, warnings, sorted(set(missing))
