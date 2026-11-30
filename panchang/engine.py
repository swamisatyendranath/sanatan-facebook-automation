"""Panchang engine: Delhi, Lahiri ayanamsa, Purnimanta months, udaya tithi.

Backends
--------
* pyswisseph (Moshier mode, no data files needed) when installed. Exact enough for
  published Panchang use (sub-minute). Installed by the workflow.
* Built-in Meeus-series fallback when pyswisseph is missing. Sun based values
  (sunrise, sunset, Rahukaal, Yamaganda, Gulika, Abhijit) are accurate to about a
  minute. Moon based end-times and moonrise/moonset are approximate, so
  ``result["approximate_moon"]`` is True and callers should not print end-times
  that are not confirmed by another source.

No network, no API key. Everything is derived from astronomy plus fixed
traditional rules.
"""
import math
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
DELHI = (28.6139, 77.2090)          # lat, lon

try:                                  # optional, preferred
    import swisseph as _swe
except Exception:                     # pragma: no cover
    _swe = None

TITHI = ["प्रतिपदा", "द्वितीया", "तृतीया", "चतुर्थी", "पंचमी", "षष्ठी", "सप्तमी",
         "अष्टमी", "नवमी", "दशमी", "एकादशी", "द्वादशी", "त्रयोदशी", "चतुर्दशी"]
NAKSHATRA = ["अश्विनी", "भरणी", "कृत्तिका", "रोहिणी", "मृगशिरा", "आर्द्रा", "पुनर्वसु", "पुष्य",
             "आश्लेषा", "मघा", "पूर्वाफाल्गुनी", "उत्तराफाल्गुनी", "हस्त", "चित्रा", "स्वाति",
             "विशाखा", "अनुराधा", "ज्येष्ठा", "मूल", "पूर्वाषाढ़ा", "उत्तराषाढ़ा", "श्रवण",
             "धनिष्ठा", "शतभिषा", "पूर्वाभाद्रपद", "उत्तराभाद्रपद", "रेवती"]
YOGA = ["विष्कम्भ", "प्रीति", "आयुष्मान", "सौभाग्य", "शोभन", "अतिगण्ड", "सुकर्मा", "धृति", "शूल",
        "गण्ड", "वृद्धि", "ध्रुव", "व्याघात", "हर्षण", "वज्र", "सिद्धि", "व्यतीपात", "वरीयान",
        "परिघ", "शिव", "सिद्ध", "साध्य", "शुभ", "शुक्ल", "ब्रह्म", "इन्द्र", "वैधृति"]
KARANA_MOVABLE = ["बव", "बालव", "कौलव", "तैतिल", "गरज", "वणिज", "विष्टि (भद्रा)"]
RASHI = ["मेष", "वृषभ", "मिथुन", "कर्क", "सिंह", "कन्या", "तुला", "वृश्चिक", "धनु", "मकर", "कुम्भ", "मीन"]
MASA = ["चैत्र", "वैशाख", "ज्येष्ठ", "आषाढ़", "श्रावण", "भाद्रपद", "आश्विन", "कार्तिक",
        "मार्गशीर्ष", "पौष", "माघ", "फाल्गुन"]
VARA = ["सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार", "रविवार"]  # Mon=0

# Many North-Indian almanacs print no Abhijit Muhurat on Wednesday. Set to False to always print it.
ABHIJIT_SKIP_WEDNESDAY = True

# Part (1..8) of the daytime that is inauspicious, keyed by Python weekday (Mon=0).
RAHU = {6: 8, 0: 2, 1: 7, 2: 5, 3: 6, 4: 4, 5: 3}
YAMA = {6: 5, 0: 4, 1: 3, 2: 2, 3: 1, 4: 7, 5: 6}
GULIKA = {6: 7, 0: 6, 1: 5, 2: 4, 3: 3, 4: 2, 5: 1}


def tithi_name(n):
    """n = 1..30"""
    if n == 15:
        return "पूर्णिमा"
    if n == 30:
        return "अमावस्या"
    return TITHI[(n - 1) % 15]


def karana_name(k):
    """k = 0..59 half-tithi index"""
    if k == 0:
        return "किंस्तुघ्न"
    if k >= 57:
        return ["शकुनि", "चतुष्पद", "नाग"][k - 57]
    return KARANA_MOVABLE[(k - 1) % 7]


# --------------------------------------------------------------------------- astronomy
def _jd(dt):
    dt = dt.astimezone(timezone.utc)
    y, m = dt.year, dt.month
    d = dt.day + (dt.hour + (dt.minute + dt.second / 60.0) / 60.0) / 24.0
    if m <= 2:
        y -= 1
        m += 12
    a = y // 100
    b = 2 - a + a // 4
    return int(365.25 * (y + 4716)) + int(30.6001 * (m + 1)) + d + b - 1524.5


def _from_jd(jd):
    return datetime(2000, 1, 1, 12, tzinfo=timezone.utc) + timedelta(days=jd - 2451545.0)


def _sun_lon(T):
    L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T
    M = math.radians(357.52911 + 35999.05029 * T - 0.0001537 * T * T)
    C = ((1.914602 - 0.004817 * T - 0.000014 * T * T) * math.sin(M)
         + (0.019993 - 0.000101 * T) * math.sin(2 * M) + 0.000289 * math.sin(3 * M))
    om = math.radians(125.04 - 1934.136 * T)
    return (L0 + C - 0.00569 - 0.00478 * math.sin(om)) % 360


_MOON_LON = [  # D, M, Mp, F, coeff (1e-6 deg)
    (0, 0, 1, 0, 6288774), (2, 0, -1, 0, 1274027), (2, 0, 0, 0, 658314), (0, 0, 2, 0, 213618),
    (0, 1, 0, 0, -185116), (0, 0, 0, 2, -114332), (2, 0, -2, 0, 58793), (2, -1, -1, 0, 57066),
    (2, 0, 1, 0, 53322), (2, -1, 0, 0, 45758), (0, 1, -1, 0, -40923), (1, 0, 0, 0, -34720),
    (0, 1, 1, 0, -30383), (2, 0, 0, -2, 15327), (0, 0, 1, 2, -12528), (0, 0, 1, -2, 10980),
    (4, 0, -1, 0, 10675), (0, 0, 3, 0, 10034), (4, 0, -2, 0, 8548), (2, 1, -1, 0, -7888),
    (2, 1, 0, 0, -6766), (1, 0, -1, 0, -5163), (1, 1, 0, 0, 4987), (2, -1, 1, 0, 4036),
    (2, 0, 2, 0, 3994), (4, 0, 0, 0, 3861), (2, 0, -3, 0, 3665), (0, 1, -2, 0, -2689),
    (2, 0, -1, 2, -2602), (2, -1, -2, 0, 2390), (1, 0, 1, 0, -2348), (2, -2, 0, 0, 2236),
    (0, 1, 2, 0, -2120), (0, 2, 0, 0, -2069), (2, -2, -1, 0, 2048), (2, 0, 1, -2, -1773),
    (2, 0, 0, 2, -1595), (4, -1, -1, 0, 1215), (0, 0, 2, 2, -1110), (3, 0, -1, 0, -892),
    (2, 1, 1, 0, -810), (4, -1, -2, 0, 759), (0, 2, -1, 0, -713), (2, 2, -1, 0, -700),
    (2, 1, -2, 0, 691), (2, -1, 0, -2, 596), (4, 0, 1, 0, 549), (0, 0, 4, 0, 537),
    (4, -1, 0, 0, 520), (1, 0, -2, 0, -487), (2, 1, 0, -2, -399), (0, 0, 2, -2, -381),
    (1, 1, 1, 0, 351), (3, 0, -2, 0, -340), (4, 0, -3, 0, 330), (2, -1, 2, 0, 327),
    (0, 2, 1, 0, -323), (1, 1, -1, 0, 299), (2, 0, 3, 0, 294)]
_MOON_LAT = [
    (0, 0, 0, 1, 5128122), (0, 0, 1, 1, 280602), (0, 0, 1, -1, 277693), (2, 0, 0, -1, 173237),
    (2, 0, -1, 1, 55413), (2, 0, -1, -1, 46271), (2, 0, 0, 1, 32573), (0, 0, 2, 1, 17198),
    (2, 0, 1, -1, 9266), (0, 0, 2, -1, 8822), (2, -1, 0, -1, 8216), (2, 0, -2, -1, 4324),
    (2, 0, 1, 1, 4200), (2, 1, 0, -1, -3359)]


def _moon_args(T):
    Lp = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T
    D = math.radians(297.8501921 + 445267.1114034 * T - 0.0018819 * T * T)
    M = math.radians(357.5291092 + 35999.0502909 * T - 0.0001536 * T * T)
    Mp = math.radians(134.9633964 + 477198.8675055 * T + 0.0087414 * T * T)
    F = math.radians(93.2720950 + 483202.0175233 * T - 0.0036539 * T * T)
    E = 1 - 0.002516 * T - 0.0000074 * T * T
    return Lp, D, M, Mp, F, E


def _moon_ecl(T):
    """(lon deg tropical, lat deg, distance km) low-order Meeus ch.47."""
    Lp, D, M, Mp, F, E = _moon_args(T)
    sl = 0.0
    for d, m, mp, f, c in _MOON_LON:
        sl += c * (E ** abs(m)) * math.sin(d * D + m * M + mp * Mp + f * F)
    A1 = math.radians(119.75 + 131.849 * T)
    A2 = math.radians(53.09 + 479264.290 * T)
    sl += 3958 * math.sin(A1) + 1962 * math.sin(math.radians(Lp) - F) + 318 * math.sin(A2)
    sb = 0.0
    for d, m, mp, f, c in _MOON_LAT:
        sb += c * (E ** abs(m)) * math.sin(d * D + m * M + mp * Mp + f * F)
    A3 = math.radians(313.45 + 481266.484 * T)
    sb += -2235 * math.sin(math.radians(Lp)) + 382 * math.sin(A3) + 175 * math.sin(A1 - F) \
        + 175 * math.sin(A1 + F) + 127 * math.sin(math.radians(Lp) - Mp) - 115 * math.sin(math.radians(Lp) + Mp)
    dist = 385000.56 - 20905.355 * math.cos(Mp) - 3699.111 * math.cos(2 * D - Mp) \
        - 2955.968 * math.cos(2 * D) - 569.925 * math.cos(2 * Mp)
    return (Lp + sl / 1e6) % 360, sb / 1e6, dist


def _lahiri(T):
    return 23.85306 + 1.39688 * T


def _nutation_obliq(T):
    return 23.439291 - 0.0130042 * T


def _fallback_positions(jd):
    """sidereal (sun, moon) longitudes, degrees."""
    T = (jd - 2451545.0) / 36525.0
    ay = _lahiri(T)
    return (_sun_lon(T) - ay) % 360, (_moon_ecl(T)[0] - ay) % 360


def _swe_positions(jd):
    _swe.set_sid_mode(_swe.SIDM_LAHIRI)
    fl = _swe.FLG_MOSEPH | _swe.FLG_SIDEREAL
    return _swe.calc_ut(jd, _swe.SUN, fl)[0][0] % 360, _swe.calc_ut(jd, _swe.MOON, fl)[0][0] % 360


def _positions(jd):
    if _swe is not None:
        try:
            return _swe_positions(jd)
        except Exception:
            pass
    return _fallback_positions(jd)


def using_swisseph():
    if _swe is None:
        return False
    try:
        _swe_positions(2461000.5)
        return True
    except Exception:
        return False


# --------------------------------------------------------------------------- rise / set
def _gmst(jd):
    T = (jd - 2451545.0) / 36525.0
    return (280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T) % 360


def _sun_alt(jd, lat, lon):
    T = (jd - 2451545.0) / 36525.0
    L = math.radians(_sun_lon(T))
    eps = math.radians(_nutation_obliq(T))
    dec = math.asin(math.sin(eps) * math.sin(L))
    ra = math.atan2(math.cos(eps) * math.sin(L), math.cos(L))
    H = math.radians(_gmst(jd) + lon) - ra
    la = math.radians(lat)
    return math.degrees(math.asin(math.sin(la) * math.sin(dec) + math.cos(la) * math.cos(dec) * math.cos(H)))


def _moon_alt(jd, lat, lon):
    T = (jd - 2451545.0) / 36525.0
    lam, beta, dist = _moon_ecl(T)
    lam, beta = math.radians(lam), math.radians(beta)
    eps = math.radians(_nutation_obliq(T))
    ra = math.atan2(math.sin(lam) * math.cos(eps) - math.tan(beta) * math.sin(eps), math.cos(lam))
    dec = math.asin(math.sin(beta) * math.cos(eps) + math.cos(beta) * math.sin(eps) * math.sin(lam))
    H = math.radians(_gmst(jd) + lon) - ra
    la = math.radians(lat)
    alt = math.degrees(math.asin(math.sin(la) * math.sin(dec) + math.cos(la) * math.cos(dec) * math.cos(H)))
    par = math.degrees(math.asin(6378.14 / dist))
    return alt - par * math.cos(math.radians(alt))        # topocentric altitude of centre


def _find_crossing(fn, t0, t1, rising, step_min=10):
    """first time in [t0,t1] where fn crosses -0.833 deg in the wanted direction (UTC datetimes)."""
    thr = -0.833
    t = t0
    prev = fn(_jd(t)) - thr
    while t < t1:
        n = t + timedelta(minutes=step_min)
        cur = fn(_jd(n)) - thr
        if (rising and prev < 0 <= cur) or (not rising and prev > 0 >= cur):
            a, b = t, n
            for _ in range(24):
                mid = a + (b - a) / 2
                v = fn(_jd(mid)) - thr
                if (v < 0) == rising:
                    a = mid
                else:
                    b = mid
            return b
        t, prev = n, cur
    return None


def _rise_set(body, day, lat, lon):
    """Return (rise, set) as aware IST datetimes for the IST calendar day, or None."""
    start = datetime(day.year, day.month, day.day, tzinfo=IST)
    end = start + timedelta(days=1)
    if _swe is not None:
        try:
            geo = (lon, lat, 0.0)
            b = _swe.SUN if body == "sun" else _swe.MOON
            out = []
            for flag in (_swe.CALC_RISE, _swe.CALC_SET):
                res = _swe.rise_trans(_jd(start), b, flag, geo, 0.0, 0.0, _swe.FLG_MOSEPH)
                t = _from_jd(res[1][0]).astimezone(IST) if res[0] >= 0 else None
                if t is not None and not (start <= t < end):
                    t = None                      # event belongs to another calendar day
                out.append(t)
            return out[0], out[1]
        except Exception:
            pass
    fn = (lambda jd: _sun_alt(jd, lat, lon)) if body == "sun" else (lambda jd: _moon_alt(jd, lat, lon))
    step = 5 if body == "sun" else 10
    r = _find_crossing(fn, start.astimezone(timezone.utc), end.astimezone(timezone.utc), True, step)
    s = _find_crossing(fn, start.astimezone(timezone.utc), end.astimezone(timezone.utc), False, step)
    return (r.astimezone(IST) if r else None), (s.astimezone(IST) if s else None)


# --------------------------------------------------------------------------- panchang helpers
def _elong(jd):
    s, m = _positions(jd)
    return (m - s) % 360


def _next_change(jd0, fn, limit_days=2.0):
    """first jd after jd0 where int(fn) changes (fn is monotonic increasing mod wrap handled by caller)."""
    v0 = fn(jd0)
    step = 1.0 / 144.0                         # 10 minutes
    a = jd0
    while a - jd0 < limit_days:
        b = a + step
        if fn(b) != v0:
            lo, hi = a, b
            for _ in range(30):
                mid = (lo + hi) / 2
                if fn(mid) == v0:
                    lo = mid
                else:
                    hi = mid
            return hi
        a = b
    return None


def _tithi_idx(jd):
    return int(_elong(jd) // 12) + 1


def _karana_idx(jd):
    return int(_elong(jd) // 6)


def _nak_idx(jd):
    return int(_positions(jd)[1] // (360 / 27))


def _yoga_idx(jd):
    s, m = _positions(jd)
    return int(((s + m) % 360) // (360 / 27))


def _last_new_moon(jd):
    """jd of the most recent new moon (elongation 0) before jd."""
    a = jd - 31.0
    # walk forward in 6 hour steps to find wrap from ~360 to ~0
    prev = _elong(a)
    t = a
    found = None
    while t < jd:
        n = t + 0.25
        cur = _elong(n)
        if prev > 300 and cur < 60:
            lo, hi = t, n
            for _ in range(40):
                mid = (lo + hi) / 2
                if _elong(mid) > 180:
                    lo = mid
                else:
                    hi = mid
            found = hi
        t, prev = n, cur
    return found


def _fmt_dt(dt):
    return dt.astimezone(IST)


def _segment(sr, ss, part):
    p = (ss - sr) / 8
    return sr + p * (part - 1), sr + p * part


def compute_day(day, lat=DELHI[0], lon=DELHI[1]):
    """Return a dict with everything the poster needs for the IST calendar date ``day``."""
    start = datetime(day.year, day.month, day.day, tzinfo=IST)
    sr, ss = _rise_set("sun", day, lat, lon)
    if sr is None or ss is None:
        raise RuntimeError("sunrise/sunset could not be computed")
    mr, ms = _rise_set("moon", day, lat, lon)
    wd = day.weekday()
    rahu = _segment(sr, ss, RAHU[wd])
    yama = _segment(sr, ss, YAMA[wd])
    gul = _segment(sr, ss, GULIKA[wd])
    mid = sr + (ss - sr) / 2
    ab = (ss - sr) / 30
    abhijit = (mid - ab, mid + ab)
    if wd == 2 and ABHIJIT_SKIP_WEDNESDAY:       # Wednesday: many North-Indian almanacs omit Abhijit
        abhijit_note = "wednesday"
    else:
        abhijit_note = ""

    jd_sr = _jd(sr)
    t_idx = _tithi_idx(jd_sr)
    t_end = _next_change(jd_sr, _tithi_idx)
    n_idx = _nak_idx(jd_sr)
    n_end = _next_change(jd_sr, _nak_idx)
    y_idx = _yoga_idx(jd_sr)
    y_end = _next_change(jd_sr, _yoga_idx)
    k_idx = _karana_idx(jd_sr)
    k_end = _next_change(jd_sr, _karana_idx)

    s_sid, m_sid = _positions(jd_sr)
    paksha = "शुक्ल पक्ष" if t_idx <= 15 else "कृष्ण पक्ष"
    nm = _last_new_moon(jd_sr)
    sun_at_nm = _positions(nm)[0]
    amanta = (int(sun_at_nm // 30) + 1) % 12
    purnimanta = amanta if t_idx <= 15 else (amanta + 1) % 12
    month_g = day.month
    vs = day.year + 56 if (amanta >= 9 and month_g <= 4) else day.year + 57

    elong = _elong(jd_sr)
    ill = (1 - math.cos(math.radians(elong))) / 2

    def ends(v):
        return _from_jd(v).astimezone(IST) if v else None

    t_next = tithi_name(t_idx % 30 + 1)
    n_next = NAKSHATRA[(n_idx + 1) % 27]
    y_next = YOGA[(y_idx + 1) % 27]
    k_next = karana_name((k_idx + 1) % 60)

    return {
        "date": day.isoformat(),
        "weekday": wd,
        "vara": VARA[wd],
        "backend": "swisseph" if using_swisseph() else "builtin",
        "approximate_moon": not using_swisseph(),
        "samvat": vs,
        "masa": MASA[purnimanta],
        "masa_amanta": MASA[amanta],
        "paksha": paksha,
        "tithi": {"name": tithi_name(t_idx), "number": t_idx, "end": ends(t_end), "next": t_next},
        "nakshatra": {"name": NAKSHATRA[n_idx], "end": ends(n_end), "next": n_next},
        "yoga": {"name": YOGA[y_idx], "end": ends(y_end), "next": y_next},
        "karana": {"name": karana_name(k_idx), "end": ends(k_end), "next": k_next},
        "moon_rashi": RASHI[int(m_sid // 30)],
        "sun_rashi": RASHI[int(s_sid // 30)],
        "sunrise": sr, "sunset": ss, "moonrise": mr, "moonset": ms,
        "rahukaal": rahu, "yamaganda": yama, "gulika": gul, "abhijit": abhijit,
        "abhijit_note": abhijit_note,
        "moon_illumination": ill,
        "waxing": t_idx <= 15,
    }
