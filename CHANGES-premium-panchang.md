# Premium Panchang fix (premium-upgrade branch only)

Copy these files into your repo on branch `premium-upgrade` (same paths), commit, push. Do NOT touch `main`.

## New files
- `panchang/__init__.py`, `panchang/engine.py`   - Delhi, Lahiri, Purnimanta Panchang engine (pyswisseph if installed, built-in fallback)
- `panchang/display.py`                          - turns engine data into poster text, cross-checks the TathaAstu API
- `poster_panchang.py`                           - the new maroon / gold / parchment poster (1080x1920)
- `scripts/test_panchang_engine.py`              - offline tests (run: `python scripts/test_panchang_engine.py`)
- `scripts/preview_panchang.py`                  - local preview for any date, nothing is posted

## Changed files
- `publish.py`            - Panchang slot now uses the engine and the new poster; API key is optional (cross-check only); raw API response saved to `generated/raw/`; run stops if any required field is empty
- `generate_visual.py`    - Panchang and Mahadev slots now use `assets/1795955034249.jpg` (scaled to 1080x1920); refuses the creator portrait as artwork
- `.github/workflows/daily-post.yml`, `.github/workflows/staging-preflight.yml` - install `pyswisseph` (optional, falls back automatically)

## Not changed
- `main`, your original photo, make_reel.py, generate_audio.py, publishing logic, Facebook settings.

## Try it without any key
    python scripts/test_panchang_engine.py
    python scripts/preview_panchang.py 2026-11-29

## Notes
- Fonts: the runner already installs fonts-noto-core. You may also drop NotoSerifDevanagari-Bold.ttf and NotoSerif-Bold.ttf into `assets/fonts/` for a fixed look.
- Without pyswisseph the Moon values are accurate to a few minutes; with it they are exact. Compare 2-3 dates with Drik Panchang for Delhi before going live.
- `ABHIJIT_SKIP_WEDNESDAY` in `panchang/engine.py` controls the Wednesday Abhijit rule.
