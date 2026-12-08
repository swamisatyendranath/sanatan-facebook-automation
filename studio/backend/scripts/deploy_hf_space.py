#!/usr/bin/env python3
"""Deploy studio/backend to a Hugging Face Docker Space (16 GB RAM, port 7860) and sync Secrets."""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

import httpx
from huggingface_hub import HfApi

BACKEND_DIR = Path(__file__).resolve().parents[1]

SECRET_KEYS = [
    "STUDIO_ACCESS_TOKEN",
    "GEMINI_API_KEY",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_REDIRECT_URI",
    "GOOGLE_DRIVE_TOKEN_SECRET",
    "SONEX_API_KEY",
    "NVIDIA_API_KEY",
    "NVIDIA_API_KEYS",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "HF_TOKEN",
    "HF_TOKENS",
    "VOICE_CLONE_API_URL",
    "VOICE_CLONE_SPACE_ID",
    "DATABASE_URL",
    "STUDIO_CORS_ORIGINS",
    "POLLINATIONS_API_KEY",
]


def load_env_file(env_path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not env_path.is_file():
        return values
    for raw_line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and v:
            values[k] = v
    return values


def main() -> int:
    parser = argparse.ArgumentParser(description="Create/update HF Docker Space & sync secrets.")
    parser.add_argument("--space-name", default="sanatan-studio-backend", help="Hugging Face Space name")
    parser.add_argument("--env-file", default=str(BACKEND_DIR / ".env"), help="Path to .env file")
    parser.add_argument("--private", action="store_true", help="Create Space as private")
    parser.add_argument("--set-gh-var", action="store_true", help="Also set GitHub repo variable STUDIO_API_URL via gh CLI")
    args = parser.parse_args()

    file_env = load_env_file(Path(args.env_file))
    merged = {**file_env, **{k: v for k, v in os.environ.items() if v.strip()}}

    hf_token = merged.get("HF_TOKEN", "").strip()
    if not hf_token:
        print("ERROR: HF_TOKEN not found in .env or environment. Create a write token at https://huggingface.co/settings/tokens", file=sys.stderr)
        return 1

    api = HfApi(token=hf_token)
    user_info = api.whoami()
    username = str(user_info.get("name") or "").strip()
    if not username:
        print("ERROR: Could not resolve Hugging Face username from HF_TOKEN.", file=sys.stderr)
        return 1

    repo_id = f"{username}/{args.space_name}"
    space_host = f"{username.lower()}-{args.space_name.lower()}".replace("_", "-")
    space_url = f"https://{space_host}.hf.space"

    print(f"Creating/updating Docker Space: {repo_id} ({space_url})")
    api.create_repo(
        repo_id=repo_id,
        repo_type="space",
        space_sdk="docker",
        private=args.private,
        exist_ok=True,
    )

    if not merged.get("GOOGLE_REDIRECT_URI"):
        merged["GOOGLE_REDIRECT_URI"] = f"{space_url}/api/drive/auth/callback"

    synced = []
    missing = []
    for key in SECRET_KEYS:
        val = (merged.get(key) or "").strip()
        if val:
            api.add_space_secret(repo_id=repo_id, key=key, value=val)
            synced.append(key)
        else:
            missing.append(key)

    print(f"Synced {len(synced)} secrets: {', '.join(synced)}")
    if missing:
        print(f"Not present in .env/env (skipped): {', '.join(missing)}")

    print("Uploading studio/backend to Hugging Face Space...")
    api.upload_folder(
        folder_path=str(BACKEND_DIR),
        repo_id=repo_id,
        repo_type="space",
        ignore_patterns=[
            "__pycache__/*",
            "**/__pycache__/*",
            "*.pyc",
            ".env",
            ".env.*",
            ".venv/*",
            "venv/*",
            "tests/*",
            "scripts/*",
            "data/*",
            "studio.db",
            "temp/*",
            "tmp/*",
        ],
    )

    if args.set_gh_var:
        subprocess.run(["gh", "variable", "set", "STUDIO_API_URL", "--body", space_url], check=False)

    print(f"Waiting for Space /health at {space_url}/health ...")
    deadline = time.monotonic() + 300
    while time.monotonic() < deadline:
        try:
            resp = httpx.get(f"{space_url}/health", timeout=10.0)
            if resp.status_code == 200:
                print(f"LIVE: {space_url}/health -> {resp.json()}")
                return 0
        except Exception:
            pass
        time.sleep(8)

    print(f"Space uploaded cleanly to {space_url}; build may still be finishing on Hugging Face.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
