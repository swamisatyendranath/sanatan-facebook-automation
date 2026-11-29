#!/usr/bin/env python3
"""Read-only preflight for the Sanatan content pipeline.

This script never generates media, calls paid APIs, changes assets, or publishes.
It checks the staging checkout and writes a small JSON report to generated/.
"""
import hashlib
import importlib.util
import json
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REQUIRED_FILES = [
    "publish.py", "generate_visual.py", "make_reel.py", "generate_audio.py",
    "assets/file_000000007b188211aa5f9196c1a4b353.webp",
]
MODULES = ["PIL", "numpy", "requests", "google.genai"]
SCRIPTS = ["publish.py", "generate_visual.py", "make_reel.py", "generate_audio.py", "scripts/test_panchang_poster.py"]

def main():
    report = {"checked_at": datetime.now(timezone.utc).isoformat(), "checks": [], "ok": True}
    def record(name, ok, detail):
        report["checks"].append({"name": name, "ok": bool(ok), "detail": str(detail)})
        if not ok:
            report["ok"] = False

    for item in REQUIRED_FILES:
        path = ROOT / item
        record("file:" + item, path.is_file() and path.stat().st_size > 0,
               f"present={path.is_file()} size={path.stat().st_size if path.exists() else 0}")

    photo = ROOT / REQUIRED_FILES[-1]
    if photo.is_file():
        digest = hashlib.sha256(photo.read_bytes()).hexdigest()
        record("brand-photo-readable", True, f"sha256={digest}")
    else:
        record("brand-photo-readable", False, "Original brand photo is missing")

    for module in MODULES:
        available = importlib.util.find_spec(module) is not None
        record("python-module:" + module, available, "installed" if available else "not installed")

    for binary in ("ffmpeg", "ffprobe"):
        path = shutil.which(binary)
        record("binary:" + binary, bool(path), path or "not found")

    for filename in SCRIPTS:
        path = ROOT / filename
        if path.is_file():
            result = subprocess.run([sys.executable, "-m", "py_compile", str(path)],
                                    capture_output=True, text=True)
            record("syntax:" + filename, result.returncode == 0,
                   result.stderr.strip() or "Python syntax OK")

    output = ROOT / "generated"
    output.mkdir(exist_ok=True)
    report_path = output / "preflight-report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if not report["ok"]:
        raise SystemExit(1)

if __name__ == "__main__":
    main()
