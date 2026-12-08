"""Songs Studio provider helpers for multi-engine Hugging Face Spaces, chunking, and crossfade stitching."""
from __future__ import annotations

from array import array
import asyncio
import base64
import concurrent.futures
import hashlib
import importlib.util
import inspect
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import wave
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

DEFAULT_HF_SONGS_SPACE = "Reubencf/Kiku-ACE-Step-15"
DEFAULT_HF_FALLBACK_SPACES = ("Sukhjitraja/ACE-Step", "Reubencf/Kiku-ACE-Step")
HF_PROVIDER_NAME = "Sanatan Multi-Engine Music Studio (Hugging Face Spaces)"

DEFAULT_CHUNK_TARGET_SECONDS = 240
MAX_SINGLE_CHUNK_SECONDS = 240
DIFFRHYTHM_MAX_SINGLE_CHUNK_SECONDS = 285
MAX_LINES_PER_CHUNK = 50
MAX_CHARS_PER_CHUNK = 2500
CROSSFADE_SECONDS = 3.0
INDIAN_ACOUSTIC_BHAJAN_TAGS = (
    "authentic North Indian classical bhajan gayaki, Ramcharitmanas chaupai kirtan, "
    "harmonium, dholak kaharwa taal, manjeera, tanpura, acoustic temple recording, "
    "non-filmy devotional"
)
NEGATIVE_BHAJAN_TAGS = (
    "western accent, Bollywood pop, breathy ballad, mumbling, long instrumental solo"
)
VOCAL_MODE_RULES: dict[str, dict[str, Any]] = {
    "male": {
        "positive": "strictly solo deep Indian male baritone/tenor bhajan singer only, masculine chest voice, NO female vocals, NO soprano, NO duet",
        "negative": "female vocals, woman singing, soprano, high-pitched female voice, duet, choir, western accent, Bollywood pop, breathy ballad, mumbling, long instrumental solo, auto-tune",
        "prompt_avoid": "no female vocals, no woman singing, no soprano, no duet, no choir",
    },
    "female": {
        "positive": "solo sweet classical Indian female devotional singer, feminine voice only, pure North Indian Hindi pronunciation",
        "negative": "male vocal, baritone, duet, choir, western accent, Bollywood pop, breathy ballad, mumbling, long instrumental solo, auto-tune",
        "prompt_avoid": "no male vocal, no baritone, no duet, no choir",
    },
    "duet": {
        "positive": "authentic Indian devotional duet, alternating solo male and solo female Hindustani classical singers, call-and-response bhajan jugalbandi, pure Hindi pronunciation",
        "negative": "western accent, Bollywood pop, breathy ballad, mumbling, long instrumental solo, choir, auto-tune",
        "prompt_avoid": "no western accent, no Bollywood pop, no auto-tune, no choir",
    },
}
EDGE_TTS_HINDI_MALE_VOICE = "hi-IN-MadhurNeural"
EDGE_TTS_HINDI_FEMALE_VOICE = "hi-IN-SwaraNeural"
EDGE_TTS_GUIDE_RATE = "-12%"
EDGE_TTS_GUIDE_PITCH = "-4Hz"
LOCAL_SYNTH_VOCAL_RATE = "-12%"
LOCAL_SYNTH_VOCAL_PITCH = "-2Hz"
NATIVE_LEAD_EDGE_TTS_RATE = "-18%"
NATIVE_LEAD_EDGE_TTS_PITCH = "-2Hz"
MIN_VALID_VOCAL_BYTES = 4096
MIN_VALID_VOCAL_MAX_DB = -45.0
LOCAL_BHAJAN_PROVIDER_NAME = "Unlimited Offline Bhajan Engine (No Quota)"
NATIVE_HINDI_OPENING_SILENCE_SEC = 6.0
INSTRUMENTAL_ACCOMPANIMENT_PROMPT = (
    "purely instrumental Indian temple bhajan accompaniment, NO vocals, NO singing, NO humming, "
    "harmonium melody, warm bansuri flute, dholak Kaharwa rhythm, bronze manjeera, tanpura drone"
)
INSTRUMENTAL_ACCOMPANIMENT_LYRICS = "[inst]\n[instrumental]"
VOWEL_HUMMING_GUIDE_LYRICS = "[intro]\n[verse]\nAa aa aa, la la la, aa aa aa\n[chorus]\nAa aa aa, ra ma na, aa aa aa"
SHORT_INTRO_PICKUP_DIRECTIVE = "6-8 seconds soft harmonium, tanpura drone, and gentle dholak pickup before vocals enter cleanly on beat 1"
HINDI_ARTICULATION_DIRECTIVE = "crisp, clear, unhurried Hindi syllable pronunciation, each word distinctly articulated"
VOICE_CONTINUATION_PREFIX = (
    "clone the exact Indian singer vocal timbre, Hindustani pronunciation, and gayaki "
    "from the reference vocal track while generating fresh accompaniment"
)
SEED_VC_SPACES = ("Plachta/Seed-VC", "mmwmm/Seed-VC")
INDIC_VOICE_SPACES = ("ai4bharat/IndicF5", "ai4bharat/indic-parler-tts")
INDIC_PARLER_MALE_DESCRIPTION = (
    "Rohit sings slowly with a single consistent, warm, resonant male North Indian devotional bhajan voice "
    "and clear Hindi pronunciation. Solo male speaker only with no background noise."
)
INDIC_PARLER_FEMALE_DESCRIPTION = (
    "Divya sings slowly with a single consistent, sweet, calm female North Indian devotional bhajan voice "
    "and clear Hindi pronunciation. Solo female speaker only with no background noise."
)
DEFAULT_INDICF5_REF_TEXT = "श्री गुरु चरन सरोज रज निज मनु मुकुरु सुधारि"
_MAX_SPACE_ATTEMPTS = 2
VOCAL_SEPARATION_SPACES = (
    "r3gm/Audio_separator",
    "hugging-apps/bs-roformer-leap-audio-separator",
    "TheStinger/UVR5_UI",
)
VOCAL_ISOLATION_FFMPEG_FILTER = "highpass=f=110,lowpass=f=7500,afftdn=nf=-22,dynaudnorm"
_FFMPEG_CENTER_VOCAL_FILTER = (
    "aformat=channel_layouts=stereo,"
    "pan=mono|c0=0.5*FL+0.5*FR,"
    "highpass=f=105,lowpass=f=7800,equalizer=f=3000:t=q:w=1.2:g=2.0,dynaudnorm"
)
_FFMPEG_SIDE_INSTRUMENTAL_FILTER = (
    "aformat=channel_layouts=stereo,"
    "pan=stereo|c0=0.8*FL-0.45*FR|c1=0.8*FR-0.45*FL,"
    "equalizer=f=2400:t=q:w=1.2:g=-5,dynaudnorm"
)
BUILTIN_VOICE_PRESETS: list[dict[str, Any]] = [
    {
        "id": "preset:male",
        "name": "Deep Hindustani Male Bhajan Singer",
        "category": "male",
        "builtin": True,
        "duration_sec": None,
        "created_at": None,
    },
    {
        "id": "preset:female",
        "name": "Classical Indian Female Devotional",
        "category": "female",
        "builtin": True,
        "duration_sec": None,
        "created_at": None,
    },
    {
        "id": "preset:duet",
        "name": "Kirtan Duet Pair",
        "category": "duet",
        "builtin": True,
        "duration_sec": None,
        "created_at": None,
    },
]
MAX_VOICE_PRESET_BYTES = 8 * 1024 * 1024
MAX_VOICE_PRESET_DURATION_SEC = 30.0
_VOICE_PRESETS_LOCK = threading.Lock()
_DEFAULT_GITHUB_REPO = "swamisatyendranath/sanatan-facebook-automation"
_DEFAULT_GITHUB_BRANCH = "premium-upgrade"
STUDIO_MASTER_FILTER = (
    "highpass=f=60,"
    "equalizer=f=250:t=q:w=1.2:g=2.5,"
    "equalizer=f=3200:t=q:w=1.5:g=-1.5,"
    "aecho=0.8:0.88:35:0.18,"
    "acompressor=threshold=-18dB:ratio=2.5:attack=20:release=150,"
    "loudnorm=I=-14:TP=-1.0:LRA=9"
)
_JOB_TTL_SECONDS = 1200
_MAX_TRACKED_JOBS = 12

ENGINE_DEFINITIONS: dict[str, dict[str, Any]] = {
    "acestep-v15": {
        "id": "acestep-v15",
        "label": "ACE-Step 1.5 Turbo (Hindi & Sanskrit Vocals)",
        "spaces": ("Reubencf/Kiku-ACE-Step-15", "Reubencf/Kiku-ACE-Step"),
        "default_model": "acestep-v15-turbo",
        "supports_vocals": True,
        "max_chunk_seconds": 240,
    },
    "acestep-v1": {
        "id": "acestep-v1",
        "label": "ACE-Step v1 (Fast MP3 Vocals & Arrangement)",
        "spaces": ("Sukhjitraja/ACE-Step", "Reubencf/Kiku-ACE-Step"),
        "default_model": "ace-step-v1",
        "supports_vocals": True,
        "max_chunk_seconds": 240,
    },
    "diffrhythm": {
        "id": "diffrhythm",
        "label": "DiffRhythm 2 (Full-Arrangement Vocals)",
        "spaces": ("ASLP-lab/DiffRhythm2", "Reubencf/Kiku-ACE-Step-15"),
        "default_model": "diffrhythm-2",
        "supports_vocals": True,
        "max_chunk_seconds": 285,
    },
    "musicgen-instrumental": {
        "id": "musicgen-instrumental",
        "label": "MusicGen / Instrumental (Bansuri, Tabla, Sitar)",
        "spaces": ("sanchit-gandhi/musicgen-streaming", "aach456/music-gen-ai", "Reubencf/Kiku-ACE-Step-15"),
        "default_model": "musicgen-instrumental",
        "supports_vocals": False,
        "max_chunk_seconds": 30,
    },
    "local-bhajan-synth": {
        "id": "local-bhajan-synth",
        "label": "Unlimited Offline Bhajan Engine (No Quota)",
        "spaces": (),
        "default_model": "local-bhajan-synth",
        "supports_vocals": True,
        "max_chunk_seconds": 600,
    },
    "native-hindi-ai": {
        "id": "native-hindi-ai",
        "label": "Native Hindi + AI Music (Hindi Vocal + AI Instrumental)",
        "spaces": ("Reubencf/Kiku-ACE-Step-15", "Reubencf/Kiku-ACE-Step"),
        "default_model": "acestep-v15-turbo",
        "supports_vocals": True,
        "max_chunk_seconds": 240,
    },
    "ai4bharat-indic": {
        "id": "ai4bharat-indic",
        "label": "Indian AI4Bharat (IndicF5 + Indic-Parler-TTS)",
        "spaces": ("ai4bharat/IndicF5", "ai4bharat/indic-parler-tts"),
        "default_model": "ai4bharat-indic",
        "supports_vocals": True,
        "max_chunk_seconds": 240,
    },
}

_ENGINE_ALIASES: dict[str, str] = {
    "acestep-v15": "acestep-v15",
    "acestep-v15-turbo": "acestep-v15",
    "acestep-v15-xl-turbo": "acestep-v15",
    "acestep-v15-xl-sft": "acestep-v15",
    "acestep-v15-xl-base": "acestep-v15",
    "acestep-v1": "acestep-v1",
    "ace-step-v1": "acestep-v1",
    "diffrhythm": "diffrhythm",
    "diffrhythm2": "diffrhythm",
    "diffrhythm-2": "diffrhythm",
    "yue": "diffrhythm",
    "musicgen-instrumental": "musicgen-instrumental",
    "musicgen": "musicgen-instrumental",
    "musicgen-large": "musicgen-instrumental",
    "musicgen-stereo-large": "musicgen-instrumental",
    "local-bhajan-synth": "local-bhajan-synth",
    "local-synth": "local-bhajan-synth",
    "unlimited-offline": "local-bhajan-synth",
    "offline": "local-bhajan-synth",
    "local": "local-bhajan-synth",
    "native-hindi-ai": "native-hindi-ai",
    "native-hindi": "native-hindi-ai",
    "hindi-first": "native-hindi-ai",
    "ai4bharat-indic": "ai4bharat-indic",
    "indicf5": "ai4bharat-indic",
    "indic-parler-tts": "ai4bharat-indic",
    "ai4bharat": "ai4bharat-indic",
}

_JOBS_LOCK = threading.Lock()
_SONGS_JOBS: dict[str, dict[str, Any]] = {}
_SONG_CACHE_LOCK = threading.Lock()
_SONG_CACHE: dict[str, dict[str, Any]] = {}
_MAX_SONG_CACHE_ENTRIES = 24
_INDICF5_CLONED_PATHS: set[str] = set()
_TOKEN_LOCK = threading.Lock()
_TOKEN_CURSOR = 0
_TOKEN_STATS_LOCK = threading.Lock()
_TOKEN_STATS: dict[str, dict[str, Any]] = {}
_TOKEN_COOLDOWN_SECONDS = 300


def _token_fingerprint(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()[:16]


def _mask_hf_token(token: str) -> str:
    cleaned = token.strip()
    if len(cleaned) <= 8:
        return "****"
    return f"{cleaned[:5]}...{cleaned[-4:]}"


def _token_label(token_index: int | None, token_count: int) -> str:
    if token_index is not None and token_count > 0:
        return f"[Token {token_index + 1}/{token_count}]"
    return "[Public ZeroGPU]"


def _record_token_event(
    token: str | None,
    *,
    ok: bool | None = None,
    quota_error: str = "",
    space_id: str = "",
) -> None:
    if not token:
        return
    now = time.time()
    fp = _token_fingerprint(token)
    with _TOKEN_STATS_LOCK:
        entry = _TOKEN_STATS.setdefault(fp, {
            "last_status": "ready",
            "last_error": "",
            "last_space": "",
            "quota_hits": 0,
            "cooldown_until": 0.0,
            "updated_at": now,
        })
        if space_id:
            entry["last_space"] = space_id
        entry["updated_at"] = now
        if quota_error:
            entry["last_status"] = "quota_limited"
            entry["last_error"] = quota_error[:240]
            entry["quota_hits"] = int(entry.get("quota_hits", 0)) + 1
            entry["cooldown_until"] = now + _TOKEN_COOLDOWN_SECONDS
        elif ok is True:
            entry["last_status"] = "active"
            entry["last_error"] = ""
            entry["cooldown_until"] = 0.0


def _is_token_in_cooldown(token: str | None) -> bool:
    if not token:
        return False
    now = time.time()
    fp = _token_fingerprint(token)
    with _TOKEN_STATS_LOCK:
        entry = _TOKEN_STATS.get(fp)
        return bool(entry and float(entry.get("cooldown_until") or 0.0) > now)


def get_hf_tokens_status(hf_token: str | None = None) -> dict[str, Any]:
    """Return non-secret rotation and ZeroGPU quota status for configured HF tokens."""
    tokens = hf_tokens_list(hf_token)
    now = time.time()
    entries: list[dict[str, Any]] = []
    with _TOKEN_STATS_LOCK:
        for idx, tok in enumerate(tokens):
            fp = _token_fingerprint(tok)
            stats = dict(_TOKEN_STATS.get(fp, {}))
            cooldown_until = float(stats.get("cooldown_until") or 0.0)
            in_cooldown = cooldown_until > now
            status = "cooldown" if in_cooldown else str(stats.get("last_status") or "ready")
            entries.append({
                "index": idx + 1,
                "label": f"Token {idx + 1}/{len(tokens)}",
                "masked": _mask_hf_token(tok),
                "status": status,
                "in_cooldown": in_cooldown,
                "cooldown_remaining_seconds": max(0, int(round(cooldown_until - now))) if in_cooldown else 0,
                "quota_hits": int(stats.get("quota_hits", 0)),
                "last_space": str(stats.get("last_space") or ""),
                "last_error": str(stats.get("last_error") or ""),
            })
    return {
        "configured": bool(tokens),
        "token_count": len(tokens),
        "active_tokens": sum(1 for item in entries if not item["in_cooldown"]),
        "tokens": entries,
        "mode": "token-rotation" if len(tokens) > 1 else ("single-token" if len(tokens) == 1 else "public-zerogpu"),
    }


def acestep_config() -> tuple[str, str]:
    """Return optional custom ACE-Step REST API (base_url, api_key)."""
    return (
        os.getenv("ACESTEP_API_BASE_URL", "").strip().rstrip("/"),
        os.getenv("ACESTEP_API_KEY", "").strip(),
    )


def resolve_engine_id(engine_or_model: str | None) -> str:
    """Resolve an engine or legacy model identifier to a supported engine key."""
    cleaned = (engine_or_model or "").strip().lower()
    return _ENGINE_ALIASES.get(cleaned, "acestep-v15")


def hf_tokens_list(hf_token: str | None = None) -> list[str]:
    """Return deduplicated list of configured Hugging Face tokens (HF_TOKENS or HF_TOKEN)."""
    if hf_token is not None:
        cleaned = hf_token.strip()
        return [cleaned] if cleaned else []

    raw_multi = os.getenv("HF_TOKENS", "")
    tokens = [part.strip() for part in re.split(r"[,;\s]+", raw_multi) if part.strip()]
    single = os.getenv("HF_TOKEN", "").strip()
    if single and single not in tokens:
        tokens.append(single)

    deduped: list[str] = []
    for tok in tokens:
        if tok not in deduped:
            deduped.append(tok)
    return deduped


def hf_token_value(hf_token: str | None = None) -> str:
    """Return explicit or primary configured Hugging Face token if set."""
    tokens = hf_tokens_list(hf_token)
    return tokens[0] if tokens else ""


def next_hf_token(offset: int = 0) -> str:
    """Return a rotating Hugging Face token from HF_TOKENS/HF_TOKEN when available."""
    global _TOKEN_CURSOR
    tokens = hf_tokens_list()
    if not tokens:
        return ""
    with _TOKEN_LOCK:
        idx = (_TOKEN_CURSOR + offset) % len(tokens)
        _TOKEN_CURSOR = (_TOKEN_CURSOR + 1) % len(tokens)
    return tokens[idx]


def songs_space_id() -> str:
    """Return the configured primary Hugging Face Space ID for Songs Studio."""
    return (
        os.getenv("ACESTEP_SPACE_ID", "").strip()
        or os.getenv("HF_SONGS_SPACE", "").strip()
        or DEFAULT_HF_SONGS_SPACE
    )


def _effective_space_attempt_limit(candidates: list[str]) -> int:
    """Allow routing through all custom ACESTEP_SPACES when configured; cap public fallbacks at 2."""
    custom_pool = os.getenv("ACESTEP_SPACES", "").strip()
    if custom_pool:
        return max(_MAX_SPACE_ATTEMPTS, len(candidates))
    return _MAX_SPACE_ATTEMPTS


def _indic_voice_spaces() -> list[str]:
    """Return ordered AI4Bharat / Indian Hindi TTS Spaces from INDIC_VOICE_SPACES env or defaults."""
    override = os.getenv("INDIC_VOICE_SPACES", "").strip()
    if override:
        custom = [s.strip() for s in override.split(",") if s.strip()]
        deduped: list[str] = []
        for item in [*custom, *INDIC_VOICE_SPACES]:
            if item and item not in deduped:
                deduped.append(item)
        return deduped
    return list(INDIC_VOICE_SPACES)


def songs_space_candidates(
    space_id: str | None = None,
    *,
    engine: str | None = None,
) -> list[str]:
    """Return ordered Hugging Face Space IDs for the chosen engine with custom ACESTEP_SPACES pool routing."""
    if space_id:
        return [space_id.strip()]

    resolved_engine = resolve_engine_id(engine)
    if resolved_engine == "local-bhajan-synth":
        return []
    if resolved_engine == "ai4bharat-indic":
        return _indic_voice_spaces()

    acestep_pool = os.getenv("ACESTEP_SPACES", "").strip()
    override = os.getenv("ACESTEP_SPACE_ID", "").strip() or os.getenv("HF_SONGS_SPACE", "").strip()
    fallback_env = os.getenv("ACESTEP_FALLBACK_SPACES", "").strip()
    pool_items = [s.strip() for s in acestep_pool.split(",") if s.strip()] if acestep_pool else []

    if override and resolved_engine not in ("diffrhythm", "musicgen-instrumental"):
        raw_list = [
            *pool_items,
            override,
            *([s.strip() for s in fallback_env.split(",") if s.strip()] if fallback_env else list(ENGINE_DEFINITIONS[resolved_engine]["spaces"])),
        ]
    elif override:
        raw_list = [override] + ([s.strip() for s in fallback_env.split(",") if s.strip()] if fallback_env else [])
    else:
        engine_spaces = list(ENGINE_DEFINITIONS[resolved_engine]["spaces"])
        extra_fallbacks = (
            [s.strip() for s in fallback_env.split(",") if s.strip()]
            if fallback_env
            else list(DEFAULT_HF_FALLBACK_SPACES)
        )
        # Never silently cross-fallback between distinct model families (e.g. acestep-v15 -> diffrhythm).
        if resolved_engine == "diffrhythm":
            raw_list = list(ENGINE_DEFINITIONS["diffrhythm"]["spaces"])[:1]
        elif resolved_engine == "musicgen-instrumental":
            raw_list = [*engine_spaces, *extra_fallbacks]
        else:
            raw_list = [
                s for s in [*pool_items, *engine_spaces, *extra_fallbacks]
                if "diffrhythm" not in s.lower()
            ]

    deduped: list[str] = []
    for item in raw_list:
        if item and item not in deduped:
            deduped.append(item)
    return deduped


def space_id_to_url(space_id: str) -> str:
    """Convert a Hugging Face Space ID like 'owner/space' to its .hf.space URL."""
    cleaned = space_id.strip()
    if cleaned.startswith(("http://", "https://")):
        return cleaned.rstrip("/")
    host = cleaned.replace("/", "-").replace("_", "-").replace(".", "-").lower()
    return f"https://{host}.hf.space"


def is_hf_song_job(job_id: str) -> bool:
    """Return True when job_id belongs to the in-process Hugging Face Gradio job store."""
    with _JOBS_LOCK:
        return job_id in _SONGS_JOBS or job_id.startswith("hf-")


def fetch_gradio_api_info(
    space_id: str | None = None,
    hf_token: str | None = None,
    timeout: float = 15.0,
) -> dict[str, Any]:
    """Fetch /gradio_api/info from a Hugging Face Space using urllib."""
    resolved_space = space_id or songs_space_id()
    base_url = space_id_to_url(resolved_space)
    token = hf_token_value(hf_token)
    headers = {
        "Accept": "application/json",
        "User-Agent": "Sanatan-Studio/1.0",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    request = urllib.request.Request(f"{base_url}/gradio_api/info", headers=headers, method="GET")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read().decode("utf-8")
    payload = json.loads(raw)
    if not isinstance(payload, dict):
        raise ValueError("Gradio /gradio_api/info returned an invalid JSON payload.")
    return payload


def _param_enum(param: dict[str, Any]) -> list[str]:
    schema_type = param.get("type")
    if isinstance(schema_type, dict) and isinstance(schema_type.get("enum"), list):
        return [str(item) for item in schema_type["enum"]]
    return []


def _param_default_value(param: dict[str, Any]) -> Any:
    if param.get("parameter_has_default") and param.get("parameter_default") is not None:
        return param["parameter_default"]
    component = (param.get("component") or "").lower()
    py_type = ((param.get("python_type") or {}).get("type") or "").lower()
    if component in ("audio", "file", "image", "video") or py_type == "filepath":
        return None
    if py_type == "bool" or component == "checkbox":
        return False
    if py_type.startswith("list"):
        return []
    if py_type in ("int", "float") or component in ("number", "slider"):
        default = param.get("parameter_default")
        return 0 if default is None else default
    if py_type == "str":
        return "" if param.get("parameter_default") is None else param["parameter_default"]
    return param.get("parameter_default")


def _is_instrumental_request(vocal_style: str | None, lyrics: str = "") -> bool:
    vocal = (vocal_style or "").strip().lower()
    cleaned_lyrics = (lyrics or "").strip().lower()
    return (
        "instrumental" in vocal
        or cleaned_lyrics in ("[instrumental]", "instrumental", "[inst]", "[inst]\n[instrumental]")
        or any(line.strip() == "[inst]" for line in cleaned_lyrics.splitlines())
    )


def parse_generation_schema(
    api_info: dict[str, Any],
    *,
    vocal_style: str | None = None,
    lyrics: str = "",
) -> dict[str, Any]:
    """Extract generation parameters, models, languages, and formats from /gradio_api/info."""
    named = api_info.get("named_endpoints")
    if not isinstance(named, dict):
        raise ValueError("Gradio /gradio_api/info is missing named_endpoints.")

    prefer_instrumental = _is_instrumental_request(vocal_style, lyrics)
    if prefer_instrumental and isinstance(named.get("/instrumental"), dict) and isinstance(named["/instrumental"].get("parameters"), list):
        api_name = "/instrumental"
        endpoint = named["/instrumental"]
    elif isinstance(named.get("/song"), dict) and isinstance(named["/song"].get("parameters"), list):
        api_name = "/song"
        endpoint = named["/song"]
    elif isinstance(named.get("/generation_wrapper"), dict) and isinstance(named["/generation_wrapper"].get("parameters"), list):
        api_name = "/generation_wrapper"
        endpoint = named["/generation_wrapper"]
    elif isinstance(named.get("/infer_music"), dict) and isinstance(named["/infer_music"].get("parameters"), list):
        api_name = "/infer_music"
        endpoint = named["/infer_music"]
    elif isinstance(named.get("/generate_audio"), dict) and isinstance(named["/generate_audio"].get("parameters"), list):
        api_name = "/generate_audio"
        endpoint = named["/generate_audio"]
    elif isinstance(named.get("/generate_music"), dict) and isinstance(named["/generate_music"].get("parameters"), list):
        api_name = "/generate_music"
        endpoint = named["/generate_music"]
    elif isinstance(named.get("/generate"), dict) and isinstance(named["/generate"].get("parameters"), list):
        api_name = "/generate"
        endpoint = named["/generate"]
    elif isinstance(named.get("/__call__"), dict) and isinstance(named["/__call__"].get("parameters"), list):
        api_name = "/__call__"
        endpoint = named["/__call__"]
    else:
        raise ValueError("Supported generation endpoint was not found in /gradio_api/info.")

    parameters: list[dict[str, Any]] = [p for p in endpoint["parameters"] if isinstance(p, dict)]
    models: list[str] = []
    default_model: str | None = None
    languages: list[str] = []
    audio_formats: list[str] = []

    for param in parameters:
        pname = (param.get("parameter_name") or "").strip()
        label = (param.get("label") or "").strip()
        enum_vals = _param_enum(param)
        if pname == "selected_model" or label == "models":
            models = enum_vals or ["acestep-v15-xl-turbo", "acestep-v15-turbo"]
            default = param.get("parameter_default")
            default_model = str(default) if default else (models[0] if models else None)
        elif (
            label in ("Vocal Language", "Language")
            or pname in ("vocal_language", "language", "lang")
        ) and enum_vals:
            languages = enum_vals
        elif (label in ("Audio Format", "Output Format") or pname == "file_type") and enum_vals:
            audio_formats = enum_vals

    if api_name in ("/song", "/instrumental") and not models:
        models = ["acestep-v15-turbo"]
        default_model = "acestep-v15-turbo"
        audio_formats = audio_formats or ["wav"]
    elif api_name == "/infer_music" and not models:
        models = ["diffrhythm-2"]
        default_model = "diffrhythm-2"
        audio_formats = audio_formats or ["mp3", "wav", "ogg"]
    elif api_name in ("/generate_audio", "/generate_music") and not models:
        models = ["musicgen-instrumental"]
        default_model = "musicgen-instrumental"
        audio_formats = audio_formats or ["wav"]
    elif api_name in ("/__call__", "/generate") and not models:
        models = ["ace-step-v1"]
        default_model = "ace-step-v1"
        audio_formats = audio_formats or (["wav"] if api_name == "/generate" else ["mp3"])

    return {
        "api_name": api_name,
        "parameters": parameters,
        "returns": endpoint.get("returns", []),
        "models": models or ["acestep-v15-xl-turbo", "acestep-v15-turbo"],
        "default_model": default_model or "acestep-v15-xl-turbo",
        "explicit_languages": list(languages),
        "languages": languages or ["hi", "sa", "en", "unknown"],
        "audio_formats": audio_formats or ["mp3", "flac"],
    }


def is_space_already_initialized(
    space_id: str | None = None,
    hf_token: str | None = None,
    timeout: float = 8.0,
) -> bool:
    """Return True if the Space's /config Status component reports successful CUDA initialization."""
    resolved_space = space_id or songs_space_id()
    base_url = space_id_to_url(resolved_space)
    token = hf_token_value(hf_token)
    headers = {
        "Accept": "application/json",
        "User-Agent": "Sanatan-Studio/1.0",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    try:
        request = urllib.request.Request(f"{base_url}/config", headers=headers, method="GET")
        with urllib.request.urlopen(request, timeout=timeout) as response:
            cfg = json.loads(response.read().decode("utf-8"))
        for comp in cfg.get("components", []):
            if not isinstance(comp, dict):
                continue
            props = comp.get("props")
            if not isinstance(props, dict):
                continue
            if (props.get("label") or "").strip() == "Status":
                val = str(props.get("value") or "")
                lower = val.lower()
                if "initialized successfully" in lower and "error" not in lower and "❌" not in val:
                    return True
    except Exception:
        return False
    return False


def parse_init_schema(api_info: dict[str, Any]) -> dict[str, Any] | None:
    """Discover the Space's model-initialization endpoint (e.g. /lambda_1) from /gradio_api/info."""
    named = api_info.get("named_endpoints")
    if not isinstance(named, dict):
        return None

    for endpoint_name, details in named.items():
        if not isinstance(details, dict):
            continue
        raw_params = details.get("parameters")
        if not isinstance(raw_params, list):
            continue
        parameters = [p for p in raw_params if isinstance(p, dict)]
        labels = {(p.get("label") or "").strip() for p in parameters}
        name_lower = str(endpoint_name).lower()
        is_init_by_labels = {"Checkpoint File", "Main Model Path"}.issubset(labels)
        is_init_by_name = (
            any(k in name_lower for k in ("init", "initialize", "load_service", "load_model"))
            and ("Main Model Path" in labels or "Checkpoint File" in labels)
        )
        if is_init_by_labels or is_init_by_name:
            return {
                "api_name": str(endpoint_name),
                "parameters": parameters,
                "returns": details.get("returns", []),
            }
    return None


def build_init_args(init_schema: dict[str, Any], *, model: str | None = None) -> list[Any]:
    """Build positional arguments for the Space's model-initialization endpoint."""
    parameters: list[dict[str, Any]] = init_schema.get("parameters", [])
    has_empty_lm_choices = any(
        (p.get("label") or "").strip() == "5Hz LM Model Path"
        and isinstance(p.get("type"), dict)
        and isinstance(p["type"].get("enum"), list)
        and len(p["type"]["enum"]) == 0
        for p in parameters
    )

    args: list[Any] = []
    for param in parameters:
        label = (param.get("label") or "").strip()
        schema_type = param.get("type") if isinstance(param.get("type"), dict) else {}
        has_enum_key = isinstance(schema_type.get("enum"), list)
        enum_vals = _param_enum(param)
        value = _param_default_value(param)

        if label == "Checkpoint File":
            value = enum_vals[0] if enum_vals else (param.get("example_input") or "/app/data/checkpoints")
        elif label == "Main Model Path":
            requested = (model or "").strip()
            if requested and (not has_enum_key or requested in enum_vals):
                value = requested
            elif value and (not has_enum_key or value in enum_vals):
                pass
            elif enum_vals:
                value = enum_vals[0]
            else:
                value = "acestep-v15-xl-turbo"
        elif label == "Device":
            value = "auto" if ("auto" in enum_vals or not has_enum_key) else (enum_vals[0] if enum_vals else "auto")
        elif label == "Initialize 5Hz LM":
            value = False if has_empty_lm_choices else bool(param.get("parameter_default", True))
        elif label == "5Hz LM Model Path":
            if has_enum_key and not enum_vals:
                value = None
            elif value and (not has_enum_key or value in enum_vals):
                pass
            elif enum_vals:
                value = enum_vals[0]
        elif label == "5Hz LM Backend":
            if value and (not has_enum_key or value in enum_vals):
                pass
            elif enum_vals:
                value = enum_vals[0]
        elif (param.get("component") or "").lower() == "dropdown" and has_enum_key:
            if not enum_vals:
                value = None
            elif value not in enum_vals:
                value = enum_vals[0]

        args.append(value)
    return args


def initialize_hf_space_service(
    client: Any,
    api_info: dict[str, Any],
    *,
    model: str | None = None,
) -> str | None:
    """Invoke the discovered Space initialization endpoint if present in /gradio_api/info."""
    init_schema = parse_init_schema(api_info)
    if init_schema is None:
        return None
    init_args = build_init_args(init_schema, model=model)
    result = client.predict(*init_args, api_name=init_schema["api_name"])
    if isinstance(result, (list, tuple)):
        return str(result[0]).strip() if result and result[0] is not None else ""
    return str(result).strip() if result is not None else ""


def is_uninitialized_model_error(message: str) -> bool:
    """Return True if an error/status message indicates ACE-Step model components are not loaded."""
    lower = (message or "").lower()
    return any(
        needle in lower
        for needle in (
            "not fully initialized",
            "missing components",
            "handler not initialized",
            "initialize service",
        )
    )


_QUOTA_ERROR_NEEDLES = (
    "runs limit",
    "exceeded your zerogpu",
    "zerogpu",
    "too many requests",
    "429",
    "quota",
    "rate limit",
    "exceeded",
)


def _is_quota_or_rate_limit_error(message: str) -> bool:
    """Return True if an error indicates ZeroGPU runs limit, quota exhaustion, or rate limiting."""
    lower = (message or "").lower()
    return any(needle in lower for needle in _QUOTA_ERROR_NEEDLES)


def is_quota_error_message(message: str) -> bool:
    """Return True if an error indicates ZeroGPU or Hugging Face rate/quota exhaustion."""
    return _is_quota_or_rate_limit_error(message)


_TIMEOUT_OR_UNAVAILABLE_NEEDLES = (
    "timed out",
    "timeout",
    "urlopen error",
    "connection refused",
    "connection reset",
    "temporary failure",
    "service unavailable",
    "http error 502",
    "http error 503",
    "http error 504",
    "out of limit",
    "no remaining hugging face spaces",
)


def _is_local_fallback_trigger_error(message: str) -> bool:
    """Return True when HF Space quota, timeout, or availability failure should trigger local-bhajan-synth."""
    lower = (message or "").lower()
    if "model not fully initialized" in lower:
        return False
    if _is_quota_or_rate_limit_error(lower):
        return True
    return any(needle in lower for needle in _TIMEOUT_OR_UNAVAILABLE_NEEDLES)


_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
_DEVANAGARI_INDEP_VOWELS: dict[str, str] = {
    "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo",
    "ऋ": "ri", "ॠ": "ree", "ऌ": "li", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au",
    "ऍ": "e", "ऑ": "o", "ऎ": "e", "ऒ": "o", "ॐ": "om",
}
_DEVANAGARI_MATRAS: dict[str, str] = {
    "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo",
    "ृ": "ri", "ॄ": "ree", "े": "e", "ै": "ai", "ो": "o", "ौ": "au",
    "ॅ": "e", "ॉ": "o",
}
_DEVANAGARI_CONSONANTS: dict[str, str] = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "ng",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "ny",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "व": "v",
    "श": "sh", "ष": "sh", "स": "s", "ह": "h",
    "ळ": "l", "ऩ": "n", "ऱ": "r", "ऴ": "zh",
}
_DEVANAGARI_NUKTA_CONSONANTS: dict[str, str] = {
    "क": "q", "ख": "kh", "ग": "gh", "ज": "z", "ड": "r", "ढ": "rh", "फ": "f", "य": "y",
}
_DEVANAGARI_LABIALS = {"प", "फ", "ब", "भ", "म"}
_DEVANAGARI_VELARS = {"क", "ख", "ग", "घ"}
_DEVANAGARI_PALATALS = {"च", "छ", "ज", "झ"}
_DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")
_DEVANAGARI_HALANT = "्"
_DEVANAGARI_NUKTA = "़"
_SANATAN_STYLE_KEYWORDS = (
    "bhajan", "chalisa", "tandav", "aarti", "bansuri", "mantra",
    "sanatan", "hanuman", "shiv", "krishna", "vedic", "hindustani", "temple",
)


def _transliterate_devanagari_word(word: str) -> str:
    out: list[str] = []
    i = 0
    n = len(word)
    prev_was_halant = False

    while i < n:
        ch = word[i]
        if ch in _DEVANAGARI_INDEP_VOWELS:
            out.append(_DEVANAGARI_INDEP_VOWELS[ch])
            prev_was_halant = False
            i += 1
            continue

        if ch in _DEVANAGARI_CONSONANTS:
            base: str | None = None
            if i + 2 < n and word[i + 1] == _DEVANAGARI_HALANT:
                pair = ch + word[i + 2]
                if pair == "कष":
                    base = "ksh"
                elif pair == "तर":
                    base = "tr"
                elif pair == "जञ":
                    base = "gy"
                elif pair == "शर":
                    base = "shr"

            if base is not None:
                i += 3
                prev_was_halant = True
            elif i + 1 < n and word[i + 1] == _DEVANAGARI_NUKTA:
                base = _DEVANAGARI_NUKTA_CONSONANTS.get(ch, _DEVANAGARI_CONSONANTS[ch])
                i += 2
            else:
                # Homorganic nasal halant clusters (e.g. ङ्ग -> ng, ञ्च -> nch) avoid doubled velar/palatal stops.
                if (
                    ch == "ङ"
                    and i + 2 < n
                    and word[i + 1] == _DEVANAGARI_HALANT
                    and word[i + 2] in _DEVANAGARI_VELARS
                ):
                    base = "n"
                elif (
                    ch == "ञ"
                    and i + 2 < n
                    and word[i + 1] == _DEVANAGARI_HALANT
                    and word[i + 2] in _DEVANAGARI_PALATALS
                ):
                    base = "n"
                elif ch == "व" and prev_was_halant:
                    base = "w"
                else:
                    base = _DEVANAGARI_CONSONANTS[ch]
                i += 1

            if i < n and word[i] == _DEVANAGARI_HALANT:
                out.append(base)
                prev_was_halant = True
                i += 1
            elif i < n and word[i] in _DEVANAGARI_MATRAS:
                out.append(base + _DEVANAGARI_MATRAS[word[i]])
                prev_was_halant = False
                i += 1
            else:
                # Retain inherent 'a' before medial chars, nasal/visarga marks, or conjuncts.
                has_more = any(
                    c in _DEVANAGARI_CONSONANTS
                    or c in _DEVANAGARI_INDEP_VOWELS
                    or c in _DEVANAGARI_MATRAS
                    or c in ("ं", "ँ", "ः")
                    for c in word[i:]
                )
                if has_more or prev_was_halant or not out:
                    out.append(base + "a")
                else:
                    out.append(base)
                prev_was_halant = False
            continue

        if ch == "ं":
            prev_ch = word[i - 1] if i > 0 else ""
            next_ch = word[i + 1] if i + 1 < n else ""
            at_word_end = not any(
                c in _DEVANAGARI_CONSONANTS or c in _DEVANAGARI_INDEP_VOWELS or c in _DEVANAGARI_MATRAS
                for c in word[i + 1 :]
            )
            if next_ch in _DEVANAGARI_LABIALS:
                out.append("m")
            elif at_word_end and (prev_ch in _DEVANAGARI_CONSONANTS or prev_ch in ("अ", "इ", "उ")):
                # Word-final Sanskrit/Awadhi anusvara after inherent 'a' (e.g. हृदयं -> hridayam, शिवं -> shivam)
                out.append("m")
            else:
                out.append("n")
        elif ch == "ँ":
            prev_ch = word[i - 1] if i > 0 else ""
            at_word_end = not any(
                c in _DEVANAGARI_CONSONANTS or c in _DEVANAGARI_INDEP_VOWELS or c in _DEVANAGARI_MATRAS
                for c in word[i + 1 :]
            )
            if not (at_word_end and prev_ch in ("उ", "ऊ", "ु", "ू")):
                out.append("n")
        elif ch == "ः":
            out.append("h")
        elif ch == "ऽ":
            out.append("'")
        elif ch in ("।", "॥"):
            out.append(". " if i + 1 < n and word[i + 1] not in ("।", "॥") else ".")
        else:
            out.append(ch.translate(_DEVANAGARI_DIGITS))
        prev_was_halant = False
        i += 1

    return "".join(out)


def devanagari_to_phonetic_hindi(text: str) -> str:
    """Convert Devanagari Hindi/Awadhi/Sanskrit text into crisp, syllable-accurate phonetic Roman Hindi."""
    if not text or not _DEVANAGARI_RE.search(text):
        return text
    return re.sub(r"[\u0900-\u097F]+", lambda m: _transliterate_devanagari_word(m.group(0)), text)


def devanagari_to_hinglish(text: str) -> str:
    """Backward-compatible alias for Devanagari-to-phonetic Roman Hindi transliteration."""
    return devanagari_to_phonetic_hindi(text)


def _is_hindi_or_sanatan_context(
    caption: str,
    lyrics: str = "",
    music_style: str | None = None,
    language: str | None = None,
) -> bool:
    lang = (language or "").strip().lower()
    if lang in ("hi", "sa", "hindi", "sanskrit"):
        return True
    if _DEVANAGARI_RE.search(caption or "") or _DEVANAGARI_RE.search(lyrics or ""):
        return True
    combined = f"{caption or ''} {music_style or ''}".lower()
    return any(keyword in combined for keyword in _SANATAN_STYLE_KEYWORDS)


def normalize_vocal_mode(
    vocal_direction: str | None = None,
    vocal_style: str | None = None,
    lyrics: str = "",
) -> str:
    """Resolve explicit or free-text vocal selection into 'male', 'female', 'duet', 'instrumental', or 'auto'."""
    if _is_instrumental_request(vocal_style or vocal_direction, lyrics):
        return "instrumental"
    raw = (vocal_direction or vocal_style or "").strip().lower()
    if not raw:
        return "auto"
    if (
        raw in ("duet", "jugalbandi")
        or "duet" in raw
        or "jugalbandi" in raw
        or (re.search(r"\bmale\b", raw) and re.search(r"\bfemale\b", raw))
    ):
        return "duet"
    if re.search(r"\bfemale\b", raw):
        return "female"
    if re.search(r"\bmale\b", raw):
        return "male"
    return "auto"


def build_vocal_negative_tags(vocal_mode: str) -> str:
    """Return strict negative/exclude tags tailored to solo male, solo female, or duet bhajan vocals."""
    if vocal_mode in VOCAL_MODE_RULES:
        return VOCAL_MODE_RULES[vocal_mode]["negative"]
    if vocal_mode == "instrumental":
        return "vocals, singing, speech, choir, western pop, auto-tune"
    return NEGATIVE_BHAJAN_TAGS


def materialize_data_uri_audio(
    data_uri: str,
    *,
    output_dir: Path | None = None,
) -> Path | None:
    """Decode a data:audio/*;base64,... URI to a temporary local audio file."""
    cleaned = (data_uri or "").strip()
    if not cleaned.startswith("data:audio/") or ";base64," not in cleaned:
        return None
    header, encoded = cleaned.split(",", 1)
    mime = header[5:].split(";", 1)[0].strip().lower()
    ext = {
        "audio/mpeg": "mp3",
        "audio/mp3": "mp3",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/ogg": "ogg",
        "audio/flac": "flac",
        "audio/x-flac": "flac",
        "audio/mp4": "m4a",
        "audio/aac": "aac",
        "audio/webm": "webm",
    }.get(mime, "mp3")
    raw_bytes = base64.b64decode(encoded, validate=True)
    if not raw_bytes or len(raw_bytes) > 10_000_000:
        raise ValueError("Uploaded reference audio must be between 1 byte and 10 MB.")
    dest_dir = output_dir or Path(tempfile.gettempdir())
    dest_dir.mkdir(parents=True, exist_ok=True)
    out_path = dest_dir / f"user-ref-{uuid4().hex}.{ext}"
    out_path.write_bytes(raw_bytes)
    return out_path


def voice_presets_dir() -> Path:
    """Return the persistent directory used to store saved singer reference presets."""
    override = os.getenv("SONGS_VOICE_PRESETS_DIR", "").strip()
    if override:
        return Path(override)
    return Path(__file__).resolve().parent.parent / "data" / "voice_presets"


def _voice_presets_manifest_path(base_dir: Path | None = None) -> Path:
    return (base_dir or voice_presets_dir()) / "presets.json"


def _read_voice_presets_manifest_locked(base_dir: Path) -> list[dict[str, Any]]:
    manifest = _voice_presets_manifest_path(base_dir)
    if not manifest.is_file():
        return []
    try:
        payload = json.loads(manifest.read_text(encoding="utf-8"))
        raw = payload.get("presets", []) if isinstance(payload, dict) else []
        return [dict(item) for item in raw if isinstance(item, dict) and item.get("id")]
    except Exception:
        return []


def _write_voice_presets_manifest_locked(base_dir: Path, saved: list[dict[str, Any]]) -> None:
    base_dir.mkdir(parents=True, exist_ok=True)
    manifest = _voice_presets_manifest_path(base_dir)
    manifest.write_text(json.dumps({"presets": saved}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def _slugify_voice_id(name: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")[:36] or "singer"
    return f"voice-{cleaned}-{uuid4().hex[:6]}"


def _has_supported_audio_signature(raw_bytes: bytes, ext: str = "") -> bool:
    if len(raw_bytes) < 4:
        return False
    head = raw_bytes[:16]
    if (
        head.startswith(b"ID3")
        or head[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2", b"\xff\xf1", b"\xff\xf9")
        or head.startswith(b"RIFF")
        or head.startswith(b"OggS")
        or head.startswith(b"fLaC")
        or b"ftyp" in head[4:12]
        or head.startswith(b"\x1aE\xdf\xa3")
    ):
        return True
    return ext in ("wav", "mp3", "ogg", "m4a", "aac", "flac", "webm") and len(raw_bytes) >= 16 and b"RIFF" in head


def _probe_audio_duration_sec(audio_path: Path, ffmpeg_exe: str | None = None) -> float:
    if audio_path.suffix.lower() == ".wav":
        try:
            with wave.open(str(audio_path), "rb") as wf:
                rate = wf.getframerate()
                frames = wf.getnframes()
                if rate > 0:
                    return round(min(MAX_VOICE_PRESET_DURATION_SEC, frames / float(rate)), 2)
        except Exception:
            pass
    exe = ffmpeg_exe or _find_ffmpeg_exe()
    if exe:
        try:
            proc = subprocess.run([exe, "-i", str(audio_path)], capture_output=True, text=True, timeout=20)
            m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
            if m:
                hours, mins, secs = int(m.group(1)), int(m.group(2)), float(m.group(3))
                total = hours * 3600 + mins * 60 + secs
                return round(min(MAX_VOICE_PRESET_DURATION_SEC, total), 2)
        except Exception:
            pass
    return 0.0


def _decode_voice_preset_input(
    *,
    audio_base64: str = "",
    raw_bytes: bytes | None = None,
    filename: str = "",
) -> tuple[bytes, str]:
    ext = Path(filename).suffix.lstrip(".").lower() if filename else ""
    if raw_bytes is not None:
        data = raw_bytes
    else:
        cleaned = (audio_base64 or "").strip()
        if not cleaned:
            raise ValueError("Upload an audio file or provide audio_base64.")
        if cleaned.startswith("data:") and ";base64," in cleaned:
            header, encoded = cleaned.split(",", 1)
            mime = header[5:].split(";", 1)[0].strip().lower()
            ext = {
                "audio/mpeg": "mp3",
                "audio/mp3": "mp3",
                "audio/wav": "wav",
                "audio/x-wav": "wav",
                "audio/ogg": "ogg",
                "audio/mp4": "m4a",
                "audio/x-m4a": "m4a",
                "audio/aac": "aac",
                "audio/flac": "flac",
                "audio/x-flac": "flac",
                "audio/webm": "webm",
            }.get(mime, ext or "mp3")
            try:
                data = base64.b64decode(encoded, validate=True)
            except Exception as exc:
                raise ValueError("Invalid base64 audio payload.") from exc
        else:
            try:
                data = base64.b64decode(cleaned, validate=True)
            except Exception as exc:
                raise ValueError("Invalid base64 audio payload.") from exc

    if not data or len(data) > MAX_VOICE_PRESET_BYTES:
        raise ValueError("Reference singer clip must be between 1 byte and 8 MB.")
    if ext and ext not in ("mp3", "wav", "ogg", "m4a", "aac", "flac", "webm"):
        raise ValueError("Supported voice preset formats: MP3, WAV, OGG, M4A, AAC, FLAC.")
    if not _has_supported_audio_signature(data, ext):
        raise ValueError("Uploaded file does not look like a valid MP3, WAV, OGG, or M4A audio clip.")
    return data, (ext or "mp3")


def _github_contents_request(
    repo: str,
    repo_path: str,
    *,
    token: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
) -> dict[str, Any]:
    url = f"https://api.github.com/repos/{repo}/contents/{repo_path.lstrip('/')}"
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "User-Agent": "Sanatan-Studio/1.0",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    raw_body = json.dumps(body).encode("utf-8") if body is not None else None
    if raw_body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=raw_body, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=15.0) as resp:
        text = resp.read().decode("utf-8")
        return json.loads(text) if text else {}


def _sync_voice_bank_to_github(
    *,
    audio_file: Path | None = None,
    delete_filename: str | None = None,
    manifest_path: Path,
    commit_message: str,
) -> bool:
    """Best-effort sync of voice preset clips + manifest to GitHub when GITHUB_TOKEN is configured."""
    token = os.getenv("GITHUB_TOKEN", "").strip()
    if not token:
        return False
    repo = os.getenv("GITHUB_REPO", "").strip() or _DEFAULT_GITHUB_REPO
    branch = os.getenv("GITHUB_BRANCH", "").strip() or _DEFAULT_GITHUB_BRANCH
    base_repo_dir = "studio/backend/data/voice_presets"

    def _get_sha(rpath: str) -> str | None:
        try:
            existing = _github_contents_request(repo, f"{rpath}?ref={branch}", token=token, method="GET")
            return existing.get("sha") if isinstance(existing, dict) else None
        except Exception:
            return None

    try:
        if audio_file and audio_file.is_file():
            rpath = f"{base_repo_dir}/{audio_file.name}"
            payload: dict[str, Any] = {
                "message": commit_message,
                "content": base64.b64encode(audio_file.read_bytes()).decode("ascii"),
                "branch": branch,
            }
            sha = _get_sha(rpath)
            if sha:
                payload["sha"] = sha
            _github_contents_request(repo, rpath, token=token, method="PUT", body=payload)
        elif delete_filename:
            rpath = f"{base_repo_dir}/{delete_filename}"
            sha = _get_sha(rpath)
            if sha:
                _github_contents_request(
                    repo,
                    rpath,
                    token=token,
                    method="DELETE",
                    body={"message": commit_message, "sha": sha, "branch": branch},
                )

        if manifest_path.is_file():
            mpath = f"{base_repo_dir}/presets.json"
            m_payload: dict[str, Any] = {
                "message": f"{commit_message} (manifest)",
                "content": base64.b64encode(manifest_path.read_bytes()).decode("ascii"),
                "branch": branch,
            }
            m_sha = _get_sha(mpath)
            if m_sha:
                m_payload["sha"] = m_sha
            _github_contents_request(repo, mpath, token=token, method="PUT", body=m_payload)
        return True
    except Exception:
        return False


def list_voice_presets() -> dict[str, Any]:
    """Return built-in singer presets plus user-saved persistent voice presets."""
    base_dir = voice_presets_dir()
    with _VOICE_PRESETS_LOCK:
        raw_saved = _read_voice_presets_manifest_locked(base_dir)
        saved: list[dict[str, Any]] = []
        for item in raw_saved:
            fname = str(item.get("filename") or "").strip()
            if fname and (base_dir / fname).is_file():
                saved.append({
                    "id": str(item["id"]),
                    "name": str(item.get("name") or "Saved Indian Voice"),
                    "category": str(item.get("category") or "male"),
                    "duration_sec": item.get("duration_sec"),
                    "vocal_isolated": bool(item.get("vocal_isolated", False)),
                    "created_at": item.get("created_at"),
                    "builtin": False,
                })
    builtin = [dict(item) for item in BUILTIN_VOICE_PRESETS]
    return {
        "builtin": builtin,
        "saved": saved,
        "presets": [*builtin, *saved],
    }


def get_voice_preset_audio_path(preset_id: str) -> Path | None:
    """Resolve a custom saved voice preset ID to its local normalized audio Path."""
    cleaned = (preset_id or "").strip()
    if cleaned.lower().startswith("saved:"):
        cleaned = cleaned[6:].strip()
    if not cleaned:
        return None
    base_dir = voice_presets_dir()
    with _VOICE_PRESETS_LOCK:
        for item in _read_voice_presets_manifest_locked(base_dir):
            if str(item.get("id") or "") == cleaned:
                fname = str(item.get("filename") or "").strip()
                candidate = base_dir / fname if fname else None
                if candidate and candidate.is_file() and candidate.stat().st_size > 0:
                    return candidate
    return None


def read_voice_preset_audio(preset_id: str) -> tuple[bytes, str] | None:
    """Return (bytes, media_type) for a custom saved voice preset."""
    audio_path = get_voice_preset_audio_path(preset_id)
    if audio_path is None:
        return None
    data = audio_path.read_bytes()
    if not data:
        return None
    return data, detect_audio_media_type(audio_path, fallback_format=audio_path.suffix.lstrip(".") or "mp3")


def _vocal_separation_spaces() -> list[str]:
    override = os.getenv("SONGS_VOCAL_SEPARATION_SPACES", "").strip()
    if override:
        return [s.strip() for s in override.split(",") if s.strip()]
    return list(VOCAL_SEPARATION_SPACES)


def _build_vocal_separation_call(api_info: dict[str, Any], src_path: Path) -> tuple[str, list[Any]] | None:
    named = api_info.get("named_endpoints")
    if not isinstance(named, dict):
        return None
    for ep_name in ("/sound_separate", "/separate", "/roformer_separator", "/mdxnet_separator", "/demucs_separator"):
        ep = named.get(ep_name)
        if not isinstance(ep, dict) or not isinstance(ep.get("parameters"), list):
            continue
        file_arg = _to_gradio_file_arg(str(src_path))
        args: list[Any] = []
        for param in ep["parameters"]:
            if not isinstance(param, dict):
                continue
            pname = (param.get("parameter_name") or "").strip().lower()
            label = (param.get("label") or "").strip().lower()
            comp = (param.get("component") or "").strip().lower()
            py_type = ((param.get("python_type") or {}).get("type") or "").lower()
            enum_vals = _param_enum(param)
            val = _param_default_value(param)

            if pname in ("media_file", "audio_file", "audio", "input_audio") or comp in ("audio", "file") or "filepath" in py_type:
                val = file_arg
            elif pname == "stem" or label == "stem":
                val = ["vocal"]
            elif pname == "variant" or "variant" in label:
                vocal_opts = [item for item in enum_vals if "vocal" in item.lower()]
                val = vocal_opts[0] if vocal_opts else (val or "Standard — Vocals")
            elif pname in ("model_key", "model") and enum_vals:
                vocal_opts = [item for item in enum_vals if "vocal" in item.lower() or "bs-roformer" in item.lower()]
                val = vocal_opts[0] if vocal_opts else enum_vals[0]
            elif pname == "single_stem":
                val = "Vocals"
            elif pname == "out_format":
                val = "wav" if (not enum_vals or "wav" in enum_vals) else enum_vals[0]
            args.append(val)
        return ep_name, args
    return None


def _extract_separated_stems(result: Any) -> tuple[Path | None, Path | None]:
    """Extract (vocal_path, instrumental_path) from multi-stem HF Demucs/UVR output."""
    if isinstance(result, (str, Path, dict)):
        p = _extract_filepath_from_item(result)
        valid = Path(p) if p and Path(p).is_file() and Path(p).stat().st_size > 0 else None
        return valid, None
    if isinstance(result, (list, tuple)):
        valid_paths: list[Path] = []
        for item in result:
            p = _extract_filepath_from_item(item)
            if p and Path(p).is_file() and Path(p).stat().st_size > 0:
                valid_paths.append(Path(p))
        vocal_path: Path | None = None
        inst_path: Path | None = None
        for p in valid_paths:
            low = p.name.lower()
            if any(tok in low for tok in ("no_vocal", "no vocal", "instrum", "accompaniment", "minus", "other", "kar", "music")):
                if inst_path is None:
                    inst_path = p
            elif "vocal" in low or "stem 1" in low:
                if vocal_path is None:
                    vocal_path = p
        if vocal_path is None and valid_paths:
            vocal_path = valid_paths[0]
        if inst_path is None and len(valid_paths) >= 2:
            for p in valid_paths:
                if p != vocal_path:
                    inst_path = p
                    break
        return vocal_path, inst_path
    return None, None


def _extract_separated_vocal_path(result: Any) -> Path | None:
    return _extract_separated_stems(result)[0]


def _separate_vocals_via_hf_spaces(
    src_path: Path,
    *,
    timeout_seconds: float = 25.0,
    include_instrumental: bool = False,
) -> tuple[Any, ...]:
    """Attempt vocal/instrumental stem separation on public HF Demucs/UVR Spaces across HF_TOKENS."""
    empty_res: tuple[Any, ...] = (None, None, False) if include_instrumental else (None, False)
    if importlib.util.find_spec("gradio_client") is None:
        return empty_res

    deadline = time.monotonic() + max(5.0, timeout_seconds)
    spaces = _vocal_separation_spaces()
    tokens = hf_tokens_list()
    ordered_tokens = _ordered_indexed_tokens(tokens)

    for space_id in spaces:
        if time.monotonic() >= deadline:
            break
        for _, tok in ordered_tokens:
            if time.monotonic() >= deadline:
                break
            client = None
            try:
                remaining = max(3.0, deadline - time.monotonic())
                api_info = fetch_gradio_api_info(space_id=space_id, hf_token=tok, timeout=min(8.0, remaining))
                built = _build_vocal_separation_call(api_info, src_path)
                if built is None:
                    break
                ep_name, args = built
                client = create_gradio_client(space_id=space_id, hf_token=tok)
                job = client.submit(*args, api_name=ep_name)
                while not job.done():
                    if time.monotonic() >= deadline:
                        try:
                            job.cancel()
                        except Exception:
                            pass
                        raise TimeoutError("Vocal separation Space timed out.")
                    time.sleep(0.5)
                result = job.result(timeout=0)
                vocal_path, inst_path = _extract_separated_stems(result)
                if vocal_path is not None:
                    _record_token_event(tok, ok=True, space_id=space_id)
                    if include_instrumental:
                        return vocal_path, inst_path, True
                    return vocal_path, True
                break
            except Exception as exc:
                err_str = str(exc)
                if _is_quota_or_rate_limit_error(err_str):
                    _record_token_event(tok, quota_error=err_str, space_id=space_id)
                    continue
                break
            finally:
                _close_client_safely(client)
    return empty_res


def _run_ffmpeg_audio_filter(
    ffmpeg_exe: str,
    src_path: Path,
    dest_path: Path,
    af_filter: str,
    *,
    sample_rate: int = 44100,
    channels: int | None = None,
    codec_args: list[str] | None = None,
) -> bool:
    cmd = [ffmpeg_exe, "-y", "-i", str(src_path), "-ar", str(sample_rate)]
    if channels is not None:
        cmd.extend(["-ac", str(channels)])
    cmd.extend(["-af", af_filter])
    if codec_args:
        cmd.extend(codec_args)
    cmd.append(str(dest_path))
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
        return proc.returncode == 0 and dest_path.is_file() and dest_path.stat().st_size > 0
    except Exception:
        return False


def separate_song_vocals_and_instrumental(
    input_path: Path,
    *,
    work_dir: Path,
    hf_timeout: float = 25.0,
) -> tuple[Path | None, Path | None, bool]:
    """Separate a song mix into (dry_vocal_stem, instrumental_stem, used_hf) via Demucs/UVR or ffmpeg."""
    work_dir.mkdir(parents=True, exist_ok=True)
    raw_hf = _separate_vocals_via_hf_spaces(input_path, timeout_seconds=hf_timeout, include_instrumental=True)
    if isinstance(raw_hf, tuple) and len(raw_hf) == 3:
        hf_vocal, hf_inst, hf_ok = raw_hf
    elif isinstance(raw_hf, tuple) and len(raw_hf) == 2:
        hf_vocal, hf_ok = raw_hf
        hf_inst = None
    else:
        hf_vocal, hf_inst, hf_ok = None, None, False

    ffmpeg_exe = _find_ffmpeg_exe()
    if hf_ok and hf_vocal is not None and Path(hf_vocal).is_file() and Path(hf_vocal).stat().st_size > 0:
        vocal_out = Path(hf_vocal)
        inst_out = Path(hf_inst) if (hf_inst is not None and Path(hf_inst).is_file() and Path(hf_inst).stat().st_size > 0) else None
        if inst_out is None and ffmpeg_exe:
            candidate_inst = work_dir / f"stem-inst-{uuid4().hex}.wav"
            if _run_ffmpeg_audio_filter(ffmpeg_exe, input_path, candidate_inst, _FFMPEG_SIDE_INSTRUMENTAL_FILTER, channels=2):
                inst_out = candidate_inst
        return vocal_out, inst_out, True

    if not ffmpeg_exe or not input_path.is_file() or input_path.stat().st_size == 0:
        return None, None, False

    center_vocal = work_dir / f"stem-vocal-{uuid4().hex}.wav"
    side_inst = work_dir / f"stem-inst-{uuid4().hex}.wav"
    vocal_ok = _run_ffmpeg_audio_filter(
        ffmpeg_exe,
        input_path,
        center_vocal,
        _FFMPEG_CENTER_VOCAL_FILTER,
        channels=1,
    )
    inst_ok = _run_ffmpeg_audio_filter(
        ffmpeg_exe,
        input_path,
        side_inst,
        _FFMPEG_SIDE_INSTRUMENTAL_FILTER,
        channels=2,
    )
    return (
        center_vocal if vocal_ok else None,
        side_inst if inst_ok else None,
        False,
    )


def _remix_converted_vocal_with_instrumental(
    vocal_path: Path,
    instrumental_path: Path,
    *,
    output_dir: Path,
    target_format: str = "wav",
) -> Path | None:
    """Remix Seed-VC converted dry vocals (+2dB + crisp 3kHz boost) with the instrumental stem."""
    ffmpeg_exe = _find_ffmpeg_exe()
    if not ffmpeg_exe or not vocal_path.is_file() or not instrumental_path.is_file():
        return None

    fmt = (target_format or "wav").strip().lower()
    if fmt not in ("mp3", "wav", "flac"):
        fmt = "wav"
    output_dir.mkdir(parents=True, exist_ok=True)
    out_path = output_dir / f"seedvc-remixed-{uuid4().hex}.{fmt}"
    codec_args = _ffmpeg_codec_args(fmt)

    for filter_complex in (
        "[0:a]highpass=f=85,equalizer=f=3000:t=q:w=1.2:g=3.0,volume=2dB,dynaudnorm=f=150:g=15[v];"
        "[1:a]volume=-2dB[m];"
        "[v][m]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,"
        "acompressor=threshold=-16dB:ratio=2.2:attack=15:release=140,alimiter=limit=0.95[out]",
        "[0:a]equalizer=f=3000:t=q:w=1.2:g=3.0,volume=2dB[v];"
        "[1:a]volume=-2dB[m];"
        "[v][m]amix=inputs=2:duration=first:normalize=0[out]",
    ):
        cmd = [
            ffmpeg_exe,
            "-y",
            "-i",
            str(vocal_path),
            "-i",
            str(instrumental_path),
            "-filter_complex",
            filter_complex,
            "-map",
            "[out]",
            *codec_args,
            str(out_path),
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=240)
            if proc.returncode == 0 and out_path.is_file() and out_path.stat().st_size > 0:
                return out_path
        except Exception:
            pass
    return None


def _seed_vc_spaces() -> list[str]:
    override = (
        os.getenv("SEEDVC_SPACES", "").strip()
        or os.getenv("SEED_VC_SPACES", "").strip()
        or os.getenv("SEED_VC_SPACE_ID", "").strip()
    )
    if override:
        custom = [s.strip() for s in override.split(",") if s.strip()]
        deduped: list[str] = []
        for item in [*custom, *SEED_VC_SPACES]:
            if item and item not in deduped:
                deduped.append(item)
        return deduped
    return list(SEED_VC_SPACES)[:_MAX_SPACE_ATTEMPTS]


def _extract_seed_vc_audio_path(result: Any) -> Path | None:
    """Prefer Full Output Audio (index 1) from Seed-VC, falling back to index 0 or single item."""
    if isinstance(result, (str, Path, dict)):
        raw = _extract_filepath_from_item(result)
        if raw and Path(raw).is_file() and Path(raw).stat().st_size > 0:
            return Path(raw)
        return None
    if isinstance(result, (list, tuple)):
        ordered: list[Any] = []
        if len(result) > 1:
            ordered.append(result[1])
        ordered.extend(item for idx, item in enumerate(result) if idx != 1)
        for item in ordered:
            raw = _extract_filepath_from_item(item)
            if raw and Path(raw).is_file() and Path(raw).stat().st_size > 0:
                return Path(raw)
    return None


def _build_seed_vc_call(
    api_info: dict[str, Any] | None,
    *,
    source_audio_path: Path,
    target_ref_audio: str,
    diffusion_steps: int = 25,
    f0_condition: bool = True,
    auto_f0_adjust: bool = True,
    pitch_shift: int = 0,
) -> tuple[str, list[Any]]:
    """Build endpoint name and ordered positional args for Plachta/Seed-VC or compatible forks."""
    src_arg = _to_gradio_file_arg(str(source_audio_path))
    tgt_arg = _to_gradio_file_arg(str(target_ref_audio))
    default_args = [src_arg, tgt_arg, int(diffusion_steps), 1.0, 0.7, bool(f0_condition), bool(auto_f0_adjust), int(pitch_shift)]
    if not isinstance(api_info, dict):
        return "/predict_1", default_args

    named = api_info.get("named_endpoints")
    if not isinstance(named, dict):
        return "/predict_1", default_args

    ep_name = "/predict_1"
    endpoint = named.get("/predict_1")
    if not isinstance(endpoint, dict):
        for candidate_ep, details in named.items():
            if isinstance(details, dict) and isinstance(details.get("parameters"), list):
                params = details["parameters"]
                names_joined = " ".join(str(p.get("parameter_name") or p.get("label") or "").lower() for p in params if isinstance(p, dict))
                if "source" in names_joined and ("target" in names_joined or "reference" in names_joined):
                    ep_name = str(candidate_ep)
                    endpoint = details
                    break
    if not isinstance(endpoint, dict) or not isinstance(endpoint.get("parameters"), list):
        return ep_name, default_args

    args: list[Any] = []
    for param in endpoint["parameters"]:
        if not isinstance(param, dict):
            continue
        pname = (param.get("parameter_name") or "").strip().lower()
        label = (param.get("label") or "").strip().lower()
        val = _param_default_value(param)
        if "source_audio" in pname or "source audio" in label or pname == "source":
            val = src_arg
        elif "target_audio" in pname or "reference audio" in label or pname in ("target", "reference", "ref_audio"):
            val = tgt_arg
        elif "diffusion_steps" in pname or "diffusion steps" in label:
            val = int(diffusion_steps)
        elif "length_adjust" in pname or "length adjust" in label:
            val = 1.0
        elif "cfg_rate" in pname or "cfg rate" in label:
            val = 0.7
        elif "auto_f0_adjust" in pname or "auto f0 adjust" in label:
            val = bool(auto_f0_adjust)
        elif "f0_condition" in pname or "f0" in label:
            val = bool(f0_condition)
        elif "pitch_shift" in pname or "pitch shift" in label:
            val = int(pitch_shift)
        args.append(val)

    return (ep_name, args or default_args)


def apply_seed_vc_voice_conversion(
    source_audio_path: Path,
    *,
    target_ref_audio: str,
    output_dir: Path | None = None,
    hf_token: str | None = None,
    diffusion_steps: int = 25,
    f0_condition: bool = True,
    auto_f0_adjust: bool = True,
    pitch_shift: int = 0,
    timeout_seconds: float = 180.0,
    isolate_stems: bool = True,
) -> Path | None:
    """Isolate dry vocal stem, convert via HF Seed-VC, and remix cleanly with instrumental stem."""
    if not isinstance(source_audio_path, Path):
        source_audio_path = Path(source_audio_path)
    if not source_audio_path.is_file() or source_audio_path.stat().st_size == 0:
        return None
    cleaned_ref = (target_ref_audio or "").strip()
    if not cleaned_ref:
        return None
    if not cleaned_ref.startswith(("http://", "https://", "data:audio/")):
        try:
            ref_path = Path(cleaned_ref)
            if not ref_path.is_file() or ref_path.stat().st_size == 0:
                return None
        except OSError:
            return None

    dest_dir = output_dir or source_audio_path.parent
    dest_dir.mkdir(parents=True, exist_ok=True)
    seed_vc_input = source_audio_path
    instrumental_stem: Path | None = None
    if isolate_stems:
        vocal_stem, instrumental_stem, _ = separate_song_vocals_and_instrumental(
            source_audio_path,
            work_dir=dest_dir,
            hf_timeout=min(25.0, max(8.0, float(timeout_seconds) / 4.0)),
        )
        if vocal_stem is not None and vocal_stem.is_file() and vocal_stem.stat().st_size > 0:
            seed_vc_input = vocal_stem

    deadline = time.monotonic() + max(10.0, float(timeout_seconds))
    spaces = _seed_vc_spaces()
    tokens = hf_tokens_list(hf_token)
    ordered_tokens = _ordered_indexed_tokens(tokens)

    for space_id in spaces:
        if time.monotonic() >= deadline:
            break
        for _, tok in ordered_tokens:
            if time.monotonic() >= deadline:
                break
            client = None
            try:
                client = create_gradio_client(space_id=space_id, hf_token=tok)
                api_info = _inspect_live_client_api_info(client, None)
                if not api_info:
                    try:
                        remaining = max(3.0, deadline - time.monotonic())
                        api_info = fetch_gradio_api_info(space_id=space_id, hf_token=tok, timeout=min(10.0, remaining))
                    except Exception:
                        api_info = None
                ep_name, args = _build_seed_vc_call(
                    api_info,
                    source_audio_path=seed_vc_input,
                    target_ref_audio=cleaned_ref,
                    diffusion_steps=diffusion_steps,
                    f0_condition=f0_condition,
                    auto_f0_adjust=auto_f0_adjust,
                    pitch_shift=pitch_shift,
                )
                job = client.submit(*args, api_name=ep_name)
                while not job.done():
                    if time.monotonic() >= deadline:
                        try:
                            job.cancel()
                        except Exception:
                            pass
                        raise TimeoutError("Seed-VC voice conversion timed out.")
                    time.sleep(1.0)
                result = job.result(timeout=0)
                converted_path = _extract_seed_vc_audio_path(result)
                if converted_path is not None:
                    _record_token_event(tok, ok=True, space_id=space_id)
                    dest_path = dest_dir / f"seedvc-{uuid4().hex}{converted_path.suffix or '.wav'}"
                    shutil.copy2(converted_path, dest_path)
                    vocal_out = dest_path if (dest_path.is_file() and dest_path.stat().st_size > 0) else converted_path
                    if instrumental_stem is not None and instrumental_stem.is_file() and instrumental_stem.stat().st_size > 0:
                        remixed = _remix_converted_vocal_with_instrumental(
                            vocal_out,
                            instrumental_stem,
                            output_dir=dest_dir,
                            target_format=source_audio_path.suffix.lstrip(".") or "wav",
                        )
                        if remixed is not None:
                            return remixed
                    return vocal_out
                break
            except Exception as exc:
                err_str = str(exc)
                if _is_quota_or_rate_limit_error(err_str):
                    _record_token_event(tok, quota_error=err_str, space_id=space_id)
                    continue
                break
            finally:
                _close_client_safely(client)
    return None


def songs_cache_dir() -> Path:
    """Return persistent directory used to cache completed songs across identical retries."""
    override = os.getenv("SONGS_CACHE_DIR", "").strip()
    if override:
        return Path(override)
    return Path(__file__).resolve().parent.parent / "data" / "songs_cache"


def build_song_cache_key(
    *,
    prompt: str,
    lyrics: str,
    voice_preset: str | None,
    vocal_mode: str,
    duration_seconds: float,
    engine: str,
    audio_format: str,
    language: str,
    seed: int,
) -> str:
    """Compute a deterministic cache key from prompt, lyrics, voice preset/file, and duration."""
    preset_sig = (voice_preset or "").strip()
    if preset_sig and not preset_sig.startswith(("http://", "https://", "data:audio/")):
        try:
            preset_path = Path(preset_sig)
            if preset_path.is_file():
                stat = preset_path.stat()
                preset_sig = f"file:{preset_path.name}:{stat.st_size}:{int(stat.st_mtime)}"
        except OSError:
            pass
    basis = json.dumps(
        {
            "prompt": (prompt or "").strip(),
            "lyrics": (lyrics or "").strip(),
            "voice_preset": preset_sig,
            "vocal_mode": (vocal_mode or "auto").strip().lower(),
            "duration": int(round(float(duration_seconds))),
            "engine": (engine or "").strip().lower(),
            "audio_format": (audio_format or "mp3").strip().lower(),
            "language": (language or "hi").strip().lower(),
            "seed": int(seed),
        },
        sort_keys=True,
        ensure_ascii=False,
    )
    return hashlib.sha256(basis.encode("utf-8")).hexdigest()[:32]


def _get_cached_song_entry(cache_key: str) -> dict[str, Any] | None:
    if not cache_key:
        return None
    with _SONG_CACHE_LOCK:
        mem_entry = _SONG_CACHE.get(cache_key)
        if mem_entry:
            audio_file = Path(str(mem_entry.get("audio_path") or ""))
            if audio_file.is_file() and audio_file.stat().st_size > 0:
                return dict(mem_entry)
            _SONG_CACHE.pop(cache_key, None)

    manifest_path = songs_cache_dir() / f"{cache_key}.json"
    if not manifest_path.is_file():
        return None
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
        if isinstance(payload, dict):
            audio_file = Path(str(payload.get("audio_path") or ""))
            if audio_file.is_file() and audio_file.stat().st_size > 0:
                with _SONG_CACHE_LOCK:
                    _SONG_CACHE[cache_key] = dict(payload)
                return dict(payload)
    except Exception:
        pass
    return None


def _store_cached_song_entry(
    cache_key: str,
    *,
    audio_path: Path,
    engine: str,
    space_id: str,
    model: str,
    audio_format: str,
    duration_seconds: float,
) -> Path:
    if not cache_key or not audio_path.is_file() or audio_path.stat().st_size == 0:
        return audio_path
    try:
        cache_dir = songs_cache_dir()
        cache_dir.mkdir(parents=True, exist_ok=True)
        ext = audio_path.suffix or f".{(audio_format or 'mp3').strip().lower()}"
        cached_audio = cache_dir / f"{cache_key}{ext}"
        if audio_path.resolve() != cached_audio.resolve():
            shutil.copy2(audio_path, cached_audio)
        entry = {
            "cache_key": cache_key,
            "audio_path": str(cached_audio),
            "engine": engine,
            "space_id": space_id,
            "model": model,
            "audio_format": audio_format,
            "duration_seconds": float(duration_seconds),
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        manifest_path = cache_dir / f"{cache_key}.json"
        manifest_path.write_text(json.dumps(entry, indent=2), encoding="utf-8")
        with _SONG_CACHE_LOCK:
            _SONG_CACHE[cache_key] = entry
            if len(_SONG_CACHE) > _MAX_SONG_CACHE_ENTRIES:
                oldest_key = next(iter(_SONG_CACHE))
                if oldest_key != cache_key:
                    _SONG_CACHE.pop(oldest_key, None)
        return cached_audio
    except Exception:
        return audio_path


def extract_clean_vocals_only(
    input_path: Path,
    *,
    dest_stem_path: Path,
    hf_timeout: float = 25.0,
) -> tuple[Path | None, bool]:
    """Isolate clean vocals via HF Demucs/UVR Space or local ffmpeg vocal filter and normalize mono 44.1kHz."""
    ffmpeg_exe = _find_ffmpeg_exe()
    trimmed_input = input_path
    temp_trimmed: Path | None = None

    try:
        # Pre-trim to <= 30s before sending to HF separation so uploads stay fast.
        if ffmpeg_exe and input_path.is_file():
            temp_trimmed = Path(tempfile.gettempdir()) / f"voice-trim-{uuid4().hex}.wav"
            trim_proc = subprocess.run(
                [ffmpeg_exe, "-y", "-i", str(input_path), "-t", str(int(MAX_VOICE_PRESET_DURATION_SEC)), "-ar", "44100", "-ac", "1", str(temp_trimmed)],
                capture_output=True,
                text=True,
                timeout=60,
            )
            if trim_proc.returncode == 0 and temp_trimmed.is_file() and temp_trimmed.stat().st_size > 0:
                trimmed_input = temp_trimmed

        hf_vocal_path, hf_ok = _separate_vocals_via_hf_spaces(trimmed_input, timeout_seconds=hf_timeout)
        vocal_source = hf_vocal_path if (hf_ok and hf_vocal_path is not None) else trimmed_input

        if ffmpeg_exe:
            normalized_mp3 = dest_stem_path.with_suffix(".mp3")
            af_filter = (
                "highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=7"
                if hf_ok
                else VOCAL_ISOLATION_FFMPEG_FILTER
            )
            cmd = [
                ffmpeg_exe,
                "-y",
                "-i",
                str(vocal_source),
                "-t",
                str(int(MAX_VOICE_PRESET_DURATION_SEC)),
                "-ar",
                "44100",
                "-ac",
                "1",
                "-af",
                af_filter,
                "-acodec",
                "libmp3lame",
                "-b:a",
                "192k",
                str(normalized_mp3),
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
            if proc.returncode == 0 and normalized_mp3.is_file() and normalized_mp3.stat().st_size > 0:
                return normalized_mp3, True
            if not hf_ok:
                # Fallback if afftdn filter is absent in minimal ffmpeg builds.
                basic_cmd = [
                    ffmpeg_exe,
                    "-y",
                    "-i",
                    str(vocal_source),
                    "-t",
                    str(int(MAX_VOICE_PRESET_DURATION_SEC)),
                    "-ar",
                    "44100",
                    "-ac",
                    "1",
                    "-af",
                    "highpass=f=110,lowpass=f=7500,dynaudnorm",
                    "-acodec",
                    "libmp3lame",
                    "-b:a",
                    "192k",
                    str(normalized_mp3),
                ]
                proc2 = subprocess.run(basic_cmd, capture_output=True, text=True, timeout=120)
                if proc2.returncode == 0 and normalized_mp3.is_file() and normalized_mp3.stat().st_size > 0:
                    return normalized_mp3, True

        if hf_ok and hf_vocal_path is not None and hf_vocal_path.is_file():
            ext = hf_vocal_path.suffix.lstrip(".") or "wav"
            out_path = dest_stem_path.with_suffix(f".{ext}")
            shutil.copy2(hf_vocal_path, out_path)
            return out_path, True

        return None, False
    finally:
        if temp_trimmed is not None:
            temp_trimmed.unlink(missing_ok=True)


def save_voice_preset(
    *,
    name: str,
    category: str = "male",
    audio_base64: str = "",
    raw_bytes: bytes | None = None,
    filename: str = "",
) -> dict[str, Any]:
    """Isolate clean vocals (HF Demucs/UVR or ffmpeg), normalize mono 44.1kHz <=30s, and persist preset."""
    clean_name = " ".join((name or "").split()).strip()[:80]
    if not clean_name:
        raise ValueError("Enter a preset name (e.g. Awadhi Kirtan Male 1).")
    clean_category = (category or "male").strip().lower()
    if clean_category not in ("male", "female", "duet"):
        raise ValueError("Voice preset category must be male, female, or duet.")

    raw_data, src_ext = _decode_voice_preset_input(
        audio_base64=audio_base64,
        raw_bytes=raw_bytes,
        filename=filename,
    )
    preset_id = _slugify_voice_id(clean_name)
    base_dir = voice_presets_dir()
    base_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg_exe = _find_ffmpeg_exe()

    src_tmp = Path(tempfile.gettempdir()) / f"voice-upload-{uuid4().hex}.{src_ext}"
    src_tmp.write_bytes(raw_data)
    final_path: Path | None = None
    vocal_isolated = False
    duration_sec = 0.0
    try:
        final_path, vocal_isolated = extract_clean_vocals_only(
            src_tmp,
            dest_stem_path=base_dir / preset_id,
        )
        if final_path is not None and final_path.is_file() and final_path.stat().st_size > 0:
            duration_sec = _probe_audio_duration_sec(final_path, ffmpeg_exe=ffmpeg_exe)
        else:
            fallback_path = base_dir / f"{preset_id}.{src_ext}"
            fallback_path.write_bytes(raw_data)
            final_path = fallback_path
            duration_sec = _probe_audio_duration_sec(fallback_path, ffmpeg_exe=ffmpeg_exe)
    finally:
        src_tmp.unlink(missing_ok=True)

    entry = {
        "id": preset_id,
        "name": clean_name,
        "category": clean_category,
        "filename": final_path.name,
        "duration_sec": duration_sec,
        "vocal_isolated": bool(vocal_isolated),
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "builtin": False,
    }
    with _VOICE_PRESETS_LOCK:
        saved = _read_voice_presets_manifest_locked(base_dir)
        saved.append(entry)
        _write_voice_presets_manifest_locked(base_dir, saved)
        manifest_path = _voice_presets_manifest_path(base_dir)

    github_synced = _sync_voice_bank_to_github(
        audio_file=final_path,
        manifest_path=manifest_path,
        commit_message=f"Add saved singer voice preset: {clean_name}",
    )

    listing = list_voice_presets()
    public_entry = {k: v for k, v in entry.items() if k != "filename"}
    return {"preset": public_entry, "github_synced": github_synced, **listing}


def delete_voice_preset(preset_id: str) -> dict[str, Any]:
    """Delete a custom saved singer voice preset by ID."""
    cleaned = (preset_id or "").strip()
    if cleaned.lower().startswith("saved:"):
        cleaned = cleaned[6:].strip()
    if cleaned.startswith("preset:") or cleaned in ("none", "custom", "upload", "auto", ""):
        raise ValueError("Built-in singer presets cannot be deleted.")

    base_dir = voice_presets_dir()
    removed_filename: str | None = None
    with _VOICE_PRESETS_LOCK:
        saved = _read_voice_presets_manifest_locked(base_dir)
        remaining: list[dict[str, Any]] = []
        for item in saved:
            if str(item.get("id") or "") == cleaned:
                removed_filename = str(item.get("filename") or "").strip() or None
            else:
                remaining.append(item)
        if removed_filename is None:
            raise KeyError(f"Saved voice preset '{cleaned}' was not found.")
        _write_voice_presets_manifest_locked(base_dir, remaining)
        manifest_path = _voice_presets_manifest_path(base_dir)

    if removed_filename:
        (base_dir / removed_filename).unlink(missing_ok=True)
    github_synced = _sync_voice_bank_to_github(
        delete_filename=removed_filename,
        manifest_path=manifest_path,
        commit_message=f"Remove saved singer voice preset: {cleaned}",
    )

    listing = list_voice_presets()
    return {"deleted_id": cleaned, "github_synced": github_synced, **listing}


def resolve_ref_audio_url(
    ref_audio: str | None = None,
    *,
    vocal_mode: str = "auto",
) -> str | None:
    """Resolve saved preset ID, preset key, HTTP(S) URL, data URI, local path, or env default."""
    male_default = os.getenv("DEFAULT_INDIAN_MALE_REF_AUDIO_URL", "").strip()
    female_default = os.getenv("DEFAULT_INDIAN_FEMALE_REF_AUDIO_URL", "").strip()
    cleaned = (ref_audio or "").strip()
    lower = cleaned.lower()

    if lower in ("none", "off", "disable", "disabled"):
        return None
    if lower in ("preset:male", "indian-male", "male"):
        return male_default or None
    if lower in ("preset:female", "indian-female", "female"):
        return female_default or None
    if lower in ("preset:duet", "kirtan-duet", "duet"):
        return male_default or female_default or None

    saved_path = get_voice_preset_audio_path(cleaned)
    if saved_path is not None:
        return str(saved_path)

    if cleaned.startswith("data:audio/") and ";base64," in cleaned:
        local_ref = materialize_data_uri_audio(cleaned)
        return str(local_ref) if local_ref else None
    if cleaned:
        parsed = urlsplit(cleaned)
        if parsed.scheme in ("http", "https") and parsed.netloc:
            return cleaned
        try:
            local_path = Path(cleaned)
            if local_path.is_file() and local_path.stat().st_size > 0:
                return str(local_path)
        except OSError:
            pass
        return None
    if vocal_mode == "male":
        return male_default or None
    if vocal_mode == "female":
        return female_default or None
    return None


def _to_gradio_file_arg(ref_url: str) -> Any:
    try:
        from gradio_client import handle_file
        return handle_file(ref_url)
    except Exception:
        return {"path": ref_url, "url": ref_url, "meta": {"_type": "gradio.FileData"}}


_STRUCTURAL_BRACKET_RE = re.compile(
    r"^(?:intro|start|inst|outro|bridge|pre-chorus|chorus|verse(?:\s*\d+)?|mukhda(?:\s*\d+)?|"
    r"antara(?:\s*\d+)?|stanza(?:\s*\d+)?|stotra(?:\s*\d+)?|mantra(?:\s*\d+)?|"
    r"doha(?:\s*\d+)?|chaupai(?:\s*\d+)?|male|female|duet|instrumental|"
    r"(?:verse|chorus|mukhda|antara|stanza)\s*-\s*(?:male|female|duet))$",
    flags=re.IGNORECASE,
)


def _normalize_archaic_hindi_clusters(text: str) -> str:
    """Normalize archaic Awadhi/Hindi clusters for clear neural vocal articulation."""
    if not text:
        return text
    return text.replace("उँ", "ऊँ").replace("हृदयं", "हृदयम")


def strip_descriptive_bracket_instructions(lyrics: str) -> str:
    """Remove descriptive bracket instructions like [instrumental: ...] so models never sing them."""
    cleaned = (lyrics or "").strip()
    if not cleaned:
        return cleaned
    if cleaned.lower() in ("[instrumental]", "instrumental"):
        return cleaned

    def _replace_bracket(match: re.Match[str]) -> str:
        inner = match.group(1).strip()
        if not inner:
            return ""
        if _STRUCTURAL_BRACKET_RE.fullmatch(inner):
            return match.group(0)
        words = inner.split()
        if ":" in inner or len(words) >= 4 or len(inner) > 25:
            return ""
        return match.group(0)

    stripped = re.sub(r"\[([^\]]+)\]", _replace_bracket, cleaned)
    stripped = re.sub(r"[ \t]+\n", "\n", stripped)
    stripped = re.sub(r"\n[ \t]+", "\n", stripped)
    stripped = re.sub(r"[ \t]{2,}", " ", stripped)
    stripped = re.sub(r"\n{3,}", "\n\n", stripped)
    return stripped.strip()


def estimate_lyrics_duration_seconds(lyrics: str) -> int:
    """Estimate exact bhajan duration (~6.5s/line + 22s intro padding, clamped to 45s-600s)."""
    cleaned = strip_descriptive_bracket_instructions(lyrics)
    if not cleaned:
        return 45
    sung_lines = [
        ln.strip()
        for ln in cleaned.splitlines()
        if ln.strip() and not re.fullmatch(r"\[[^\]]+\]", ln.strip())
    ]
    line_count = max(1, len(sung_lines))
    estimated = int(round(line_count * 6.5 + 22.0))
    return max(45, min(600, estimated))


def resolve_target_duration_seconds(
    duration_seconds: int | float | str | None,
    lyrics: str,
) -> int:
    """Resolve 'auto', None, <=0, or explicit seconds into a clamped 10s-600s integer duration."""
    if duration_seconds is None:
        return estimate_lyrics_duration_seconds(lyrics)
    if isinstance(duration_seconds, str):
        raw = duration_seconds.strip().lower()
        if raw in ("", "auto"):
            return estimate_lyrics_duration_seconds(lyrics)
        numeric = float(raw)
    else:
        numeric = float(duration_seconds)
    if numeric <= 0:
        return estimate_lyrics_duration_seconds(lyrics)
    return int(round(max(10.0, min(600.0, numeric))))


def _split_guide_segments(lyrics: str, *, vocal_mode: str = "male", max_chars: int = 750) -> list[tuple[str, str]]:
    """Build (voice, plain_spoken_hindi_text) segments for edge-tts vocal guide synthesis."""
    tagged_source = apply_duet_section_tags(lyrics) if vocal_mode == "duet" else strip_descriptive_bracket_instructions(lyrics)
    if not tagged_source:
        return []

    default_voice = EDGE_TTS_HINDI_FEMALE_VOICE if vocal_mode == "female" else EDGE_TTS_HINDI_MALE_VOICE
    segments: list[tuple[str, str]] = []
    current_voice = default_voice
    buffer: list[str] = []
    total_chars = 0

    for raw_line in tagged_source.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if re.fullmatch(r"\[[^\]]+\]", line):
            lower_tag = line.lower()
            if vocal_mode == "duet":
                if "female" in lower_tag:
                    next_voice = EDGE_TTS_HINDI_FEMALE_VOICE
                elif "male" in lower_tag:
                    next_voice = EDGE_TTS_HINDI_MALE_VOICE
                else:
                    continue
                if next_voice != current_voice and buffer:
                    segments.append((current_voice, "\n".join(buffer)))
                    buffer = []
                current_voice = next_voice
            continue
        spoken_line = strip_descriptive_bracket_instructions(line)
        if not spoken_line:
            continue
        if total_chars + len(spoken_line) > max_chars and (segments or buffer):
            break
        buffer.append(spoken_line)
        total_chars += len(spoken_line)

    if buffer:
        segments.append((current_voice, "\n".join(buffer)))
    return segments


async def _synthesize_edge_tts_segments_async(
    segments: list[tuple[str, str]],
    *,
    rate: str = EDGE_TTS_GUIDE_RATE,
    pitch: str = EDGE_TTS_GUIDE_PITCH,
) -> bytes:
    import edge_tts  # type: ignore

    audio_bytes = bytearray()
    for voice_name, text in segments:
        comm = edge_tts.Communicate(
            text=text,
            voice=voice_name,
            rate=rate,
            pitch=pitch,
        )
        async for chunk in comm.stream():
            if isinstance(chunk, dict) and chunk.get("type") == "audio" and chunk.get("data"):
                audio_bytes.extend(chunk["data"])
    return bytes(audio_bytes)


def _run_coro_sync(coro: Any, *, timeout: float = 15.0) -> Any:
    try:
        asyncio.get_running_loop()
        in_loop = True
    except RuntimeError:
        in_loop = False

    if not in_loop:
        return asyncio.run(asyncio.wait_for(coro, timeout=timeout))

    result_box: dict[str, Any] = {}

    def _runner() -> None:
        try:
            result_box["value"] = asyncio.run(asyncio.wait_for(coro, timeout=timeout))
        except Exception as exc:
            result_box["error"] = exc

    t = threading.Thread(target=_runner, daemon=True)
    t.start()
    t.join(timeout=timeout + 2.0)
    if "error" in result_box:
        raise result_box["error"]
    return result_box.get("value", b"")


def synthesize_hindi_vocal_guide(
    lyrics: str,
    *,
    vocal_mode: str = "male",
    output_dir: Path | None = None,
) -> Path | None:
    """Synthesize a North Indian Hindi reference vocal clip using edge-tts when ref_audio is absent."""
    if vocal_mode == "instrumental" or _is_instrumental_request(vocal_mode, lyrics):
        return None
    if importlib.util.find_spec("edge_tts") is None:
        return None

    segments = _split_guide_segments(lyrics, vocal_mode=vocal_mode)
    if not segments:
        return None

    try:
        mp3_bytes = _run_coro_sync(_synthesize_edge_tts_segments_async(segments), timeout=15.0)
        if not mp3_bytes:
            return None
        dest_dir = output_dir or Path(tempfile.gettempdir())
        dest_dir.mkdir(parents=True, exist_ok=True)
        guide_path = dest_dir / f"hindi-guide-{uuid4().hex}.mp3"
        guide_path.write_bytes(mp3_bytes)
        return guide_path
    except Exception:
        return None


def _measure_audio_duration_seconds(
    audio_path: Path,
    *,
    fallback_lyrics: str = "",
    opening_offset: float = 0.0,
) -> float:
    """Measure exact duration of a WAV/MP3 audio file without 30s clamping."""
    if audio_path.is_file() and audio_path.suffix.lower() == ".wav":
        try:
            with wave.open(str(audio_path), "rb") as wf:
                rate = wf.getframerate()
                frames = wf.getnframes()
                if rate > 0 and frames > 0:
                    return round(max(1.0, min(600.0, frames / float(rate))), 2)
        except Exception:
            pass
    ffmpeg_exe = _find_ffmpeg_exe()
    if ffmpeg_exe and audio_path.is_file():
        try:
            proc = subprocess.run([ffmpeg_exe, "-i", str(audio_path)], capture_output=True, text=True, timeout=20)
            m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
            if m:
                total = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
                if total > 0:
                    return round(max(1.0, min(600.0, total)), 2)
        except Exception:
            pass
    words = len(re.findall(r"\S+", strip_descriptive_bracket_instructions(fallback_lyrics)))
    est = max(12.0, words * 0.65 + float(opening_offset or 0.0))
    return round(min(600.0, est), 2)


def _verify_non_silent_vocal_file(
    audio_path: Path | None,
    *,
    min_bytes: int = MIN_VALID_VOCAL_BYTES,
    min_max_db: float = MIN_VALID_VOCAL_MAX_DB,
) -> bool:
    """Verify generated vocal file exists, exceeds 4KB, and has non-silent amplitude (max_volume > -45dB)."""
    if audio_path is None:
        return False
    try:
        if not audio_path.is_file() or audio_path.stat().st_size <= min_bytes:
            return False
    except OSError:
        return False

    ffmpeg_exe = _find_ffmpeg_exe()
    if ffmpeg_exe:
        try:
            proc = subprocess.run(
                [ffmpeg_exe, "-i", str(audio_path), "-af", "volumedetect", "-f", "null", os.devnull],
                capture_output=True,
                text=True,
                timeout=30,
            )
            combined = f"{proc.stderr or ''}\n{proc.stdout or ''}"
            m = re.search(r"max_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB", combined, flags=re.IGNORECASE)
            if m:
                raw_db = m.group(1).strip().lower()
                if raw_db == "-inf":
                    return False
                return float(raw_db) > min_max_db
        except Exception:
            pass

    if audio_path.suffix.lower() == ".wav":
        try:
            with wave.open(str(audio_path), "rb") as wf:
                width = wf.getsampwidth()
                raw = wf.readframes(min(wf.getnframes(), wf.getframerate() * 15))
            if width == 2 and len(raw) >= 2:
                samples = struct.unpack(f"<{len(raw) // 2}h", raw[: (len(raw) // 2) * 2])
                peak = max((abs(s) for s in samples), default=0)
                if peak <= 0:
                    return False
                peak_db = 20.0 * math.log10(peak / 32768.0)
                return peak_db > min_max_db
        except Exception:
            pass

    return True


def _parse_lead_vocal_sections(lyrics: str, *, vocal_mode: str = "male") -> list[tuple[str, str, float, bool]]:
    """Split Devanagari lyrics cleanly by newline / । / ॥ while locking solo vocalist across all sections."""
    tagged = apply_duet_section_tags(lyrics) if vocal_mode == "duet" else strip_descriptive_bracket_instructions(lyrics)
    if not tagged:
        return []
    tagged = _normalize_archaic_hindi_clusters(tagged)
    locked_voice = EDGE_TTS_HINDI_FEMALE_VOICE if vocal_mode == "female" else EDGE_TTS_HINDI_MALE_VOICE
    current_voice = locked_voice
    current_is_chorus = False
    parsed_lines: list[tuple[str, str, bool, bool]] = []
    pending_section_break = False

    for raw_line in tagged.splitlines():
        line = raw_line.strip()
        if not line:
            if parsed_lines:
                pending_section_break = True
            continue
        if re.fullmatch(r"\[[^\]]+\]", line):
            low = line.lower()
            if vocal_mode == "duet":
                if "female" in low:
                    current_voice = EDGE_TTS_HINDI_FEMALE_VOICE
                elif "male" in low:
                    current_voice = EDGE_TTS_HINDI_MALE_VOICE
            else:
                current_voice = locked_voice
            if any(tok in low for tok in ("chorus", "mukhda", "hook")):
                current_is_chorus = True
            elif any(tok in low for tok in ("verse", "bridge", "doha", "chaupai", "antara", "stanza", "outro", "pre-chorus", "stotra", "mantra")):
                current_is_chorus = False
            if parsed_lines and any(
                tok in low
                for tok in ("verse", "chorus", "bridge", "mukhda", "antara", "doha", "chaupai", "outro", "pre-chorus", "stotra", "mantra", "male", "female")
            ):
                pending_section_break = True
            continue
        spoken = strip_descriptive_bracket_instructions(line)
        if not spoken:
            continue
        clauses = [c.strip() for c in re.split(r"[।\u0964\u0965॥]+", spoken) if c.strip()]
        if not clauses:
            clauses = [spoken]
        line_voice = current_voice if vocal_mode == "duet" else locked_voice
        for clause_idx, clause in enumerate(clauses):
            if parsed_lines and pending_section_break and clause_idx == 0:
                prev_v, prev_t, _, prev_ch = parsed_lines[-1]
                parsed_lines[-1] = (prev_v, prev_t, True, prev_ch)
                pending_section_break = False
            parsed_lines.append((line_voice, clause, False, current_is_chorus))

    if not parsed_lines:
        return []
    out: list[tuple[str, str, float, bool]] = []
    for idx, (voice, text, is_sec_break, is_chorus) in enumerate(parsed_lines):
        if idx == len(parsed_lines) - 1:
            pause_sec = 0.0
        elif is_sec_break:
            pause_sec = 0.30
        else:
            pause_sec = 0.12
        out.append((voice, text, pause_sec, is_chorus))
    return out


# Expressive Hindustani Raag melodic intervals between phrases: +35c, +70c, +15c, -40c
_CHAUPAI_PHRASE_CENTS = (35.0, 70.0, 15.0, -40.0)
_CHAUPAI_PHRASE_PITCH_RATIOS = tuple(round(2.0 ** (c / 1200.0), 4) for c in _CHAUPAI_PHRASE_CENTS)
_SINGING_VIBRATO_FILTER = "vibrato=f=5.5:d=0.35"
_TEMPLE_HALL_REVERB_FILTER = "aecho=0.8:0.82:55|110:0.30|0.20"
_VOCAL_TAIL_ATEMPO = 0.84
_FFMPEG_RUBBERBAND_CACHE: dict[str, bool] = {}


def _has_ffmpeg_rubberband(ffmpeg_exe: str) -> bool:
    cached = _FFMPEG_RUBBERBAND_CACHE.get(ffmpeg_exe)
    if cached is not None:
        return cached
    try:
        proc = subprocess.run([ffmpeg_exe, "-hide_banner", "-filters"], capture_output=True, text=True, timeout=10)
        supported = "rubberband" in (proc.stdout or "").lower()
    except Exception:
        supported = False
    _FFMPEG_RUBBERBAND_CACHE[ffmpeg_exe] = supported
    return supported


def _pitch_filter_expr(ratio: float, use_rubberband: bool) -> str:
    clamped = max(0.84, min(1.24, float(ratio or 1.0)))
    return (
        f"rubberband=pitch={clamped:.4f}"
        if use_rubberband
        else f"asetrate=44100*{clamped:.4f},atempo={1.0 / clamped:.4f},aresample=44100"
    )


def _build_melodic_filter_nodes(
    *,
    input_pad: str,
    output_pad: str,
    tag_prefix: str,
    phrase_pitch_ratio: float = _CHAUPAI_PHRASE_PITCH_RATIOS[0],
    prev_pitch_ratio: float | None = None,
    segment_duration_sec: float | None = None,
    is_chorus: bool = False,
    use_rubberband: bool = False,
    opening_ms: int = 0,
    trailing_pause_sec: float = 0.0,
) -> list[str]:
    """Build expressive raag singing nodes (portamento glide, 0.84 tail stretch, 5.5Hz vibrato, temple hall reverb)."""
    ratio = max(0.84, min(1.24, float(phrase_pitch_ratio or 1.0)))
    nodes: list[str] = []

    pad_tail = ""
    if opening_ms > 0:
        pad_tail += f",adelay={opening_ms}|{opening_ms}"
    if trailing_pause_sec > 0.0:
        pad_tail += f",apad=pad_dur={trailing_pause_sec:.2f}"

    seg_dur = float(segment_duration_sec or 0.0)
    prepped_pad = input_pad
    if seg_dur >= 0.90:
        tail_dur = min(0.75, seg_dur * 0.34)
        tail_start = max(0.35, seg_dur - tail_dur)
        glide_end = min(tail_start - 0.12, 0.24) if (prev_pitch_ratio is not None and abs(prev_pitch_ratio - ratio) >= 0.008 and tail_start >= 0.50) else 0.0

        hd_in = f"{tag_prefix}_hin"
        tl_in = f"{tag_prefix}_tin"
        hd_out = f"{tag_prefix}_hout"
        tl_out = f"{tag_prefix}_tout"
        stitched = f"{tag_prefix}_st"

        if glide_end >= 0.08:
            mid_ratio = 0.5 * (float(prev_pitch_ratio) + ratio)
            gl_in = f"{tag_prefix}_gin"
            gl_out = f"{tag_prefix}_gout"
            nodes.extend([
                f"[{input_pad}]asplit=3[{gl_in}][{hd_in}][{tl_in}]",
                f"[{gl_in}]atrim=start=0.000:end={glide_end:.3f},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,{_pitch_filter_expr(mid_ratio, use_rubberband)}[{gl_out}]",
                f"[{hd_in}]atrim=start={glide_end:.3f}:end={tail_start:.3f},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,{_pitch_filter_expr(ratio, use_rubberband)}[{hd_out}]",
                f"[{tl_in}]atrim=start={tail_start:.3f},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,{_pitch_filter_expr(ratio, use_rubberband)},atempo={_VOCAL_TAIL_ATEMPO:.2f}[{tl_out}]",
                f"[{gl_out}][{hd_out}][{tl_out}]concat=n=3:v=0:a=1[{stitched}]",
            ])
        else:
            nodes.extend([
                f"[{input_pad}]asplit=2[{hd_in}][{tl_in}]",
                f"[{hd_in}]atrim=start=0.000:end={tail_start:.3f},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,{_pitch_filter_expr(ratio, use_rubberband)}[{hd_out}]",
                f"[{tl_in}]atrim=start={tail_start:.3f},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,{_pitch_filter_expr(ratio, use_rubberband)},atempo={_VOCAL_TAIL_ATEMPO:.2f}[{tl_out}]",
                f"[{hd_out}][{tl_out}]concat=n=2:v=0:a=1[{stitched}]",
            ])
        prepped_pad = stitched
        base_chain = (
            f"aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,"
            f"{_SINGING_VIBRATO_FILTER},"
            f"equalizer=f=220:t=q:w=1.2:g=2.5,"
            f"equalizer=f=3000:t=q:w=1.2:g=3.0,"
            f"{_TEMPLE_HALL_REVERB_FILTER}"
        )
    else:
        base_chain = (
            f"aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,"
            f"{_pitch_filter_expr(ratio, use_rubberband)},"
            f"{_SINGING_VIBRATO_FILTER},"
            f"equalizer=f=220:t=q:w=1.2:g=2.5,"
            f"equalizer=f=3000:t=q:w=1.2:g=3.0,"
            f"{_TEMPLE_HALL_REVERB_FILTER}"
        )

    if not is_chorus:
        nodes.append(f"[{prepped_pad}]{base_chain}{pad_tail}[{output_pad}]")
        return nodes

    # Subtle same-vocalist temple hall doubling on chorus/mukhda sections without changing speaker timbre
    base_label = f"{tag_prefix}_base"
    lead_in = f"{tag_prefix}_li"
    grp_in = f"{tag_prefix}_gi"
    lead_out = f"{tag_prefix}_lo"
    grp_out = f"{tag_prefix}_go"
    chorus_pitch = (
        "rubberband=pitch=0.9960"
        if use_rubberband
        else "asetrate=44100*0.9960,atempo=1.0040,aresample=44100"
    )
    nodes.extend([
        f"[{prepped_pad}]{base_chain}[{base_label}]",
        f"[{base_label}]asplit[{lead_in}][{grp_in}]",
        f"[{lead_in}]volume=0.90[{lead_out}]",
        f"[{grp_in}]{chorus_pitch},adelay=18|18,volume=0.42[{grp_out}]",
        f"[{lead_out}][{grp_out}]amix=inputs=2:duration=first:normalize=0{pad_tail}[{output_pad}]",
    ])
    return nodes


def _apply_devotional_singing_melody(
    audio_path: Path,
    *,
    output_dir: Path,
    is_chorus: bool = False,
    phrase_pitch_ratio: float = _CHAUPAI_PHRASE_PITCH_RATIOS[0],
    segment_duration_sec: float | None = None,
) -> Path:
    """Apply expressive raag singing pitch contour, vowel-tail stretch, 5.5Hz vibrato, EQ, and temple hall reverb."""
    ffmpeg_exe = _find_ffmpeg_exe()
    if not ffmpeg_exe or not audio_path.is_file():
        return audio_path
    output_dir.mkdir(parents=True, exist_ok=True)
    out_wav = output_dir / f"melody-vocal-{uuid4().hex}.wav"
    use_rb = _has_ffmpeg_rubberband(ffmpeg_exe)
    dur_val = segment_duration_sec if segment_duration_sec is not None else _measure_audio_duration_seconds(audio_path)
    nodes = _build_melodic_filter_nodes(
        input_pad="0:a",
        output_pad="out",
        tag_prefix="mel",
        phrase_pitch_ratio=phrase_pitch_ratio,
        segment_duration_sec=dur_val,
        is_chorus=is_chorus,
        use_rubberband=use_rb,
    )
    cmd = [
        ffmpeg_exe,
        "-y",
        "-i",
        str(audio_path),
        "-filter_complex",
        ";".join(nodes),
        "-map",
        "[out]",
        "-ar",
        "44100",
        "-ac",
        "2",
        str(out_wav),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if proc.returncode == 0 and _verify_non_silent_vocal_file(out_wav):
            return out_wav
    except Exception:
        pass
    return audio_path


async def _synthesize_edge_tts_lead_chunks_async(
    sections: list[tuple[str, str, float, bool]],
    *,
    rate: str = LOCAL_SYNTH_VOCAL_RATE,
    pitch: str = LOCAL_SYNTH_VOCAL_PITCH,
) -> list[tuple[bytes, float, bool]]:
    import edge_tts  # type: ignore

    clips: list[tuple[bytes, float, bool]] = []
    for voice_name, text, trailing_pause, is_chorus in sections:
        buf = bytearray()
        comm = edge_tts.Communicate(text=text, voice=voice_name, rate=rate, pitch=pitch)
        async for chunk in comm.stream():
            if isinstance(chunk, dict) and chunk.get("type") == "audio" and chunk.get("data"):
                buf.extend(chunk["data"])
        if buf:
            clips.append((bytes(buf), trailing_pause, is_chorus))
    return clips


def _pad_audio_with_intro_silence(
    audio_path: Path,
    *,
    output_dir: Path,
    opening_silence_sec: float = NATIVE_HINDI_OPENING_SILENCE_SEC,
) -> Path:
    """Prepend a crisp 6-second opening silence offset so the musical intro plays before vocals enter."""
    opening_ms = max(0, int(round(opening_silence_sec * 1000)))
    if opening_ms <= 0:
        return audio_path
    ffmpeg_exe = _find_ffmpeg_exe()
    if not ffmpeg_exe or not audio_path.is_file():
        return audio_path
    out_wav = output_dir / f"hindi-lead-vocal-{uuid4().hex}.wav"
    cmd = [
        ffmpeg_exe,
        "-y",
        "-i",
        str(audio_path),
        "-af",
        f"aformat=sample_rates=44100:channel_layouts=mono,adelay={opening_ms}|{opening_ms}",
        "-ar",
        "44100",
        "-ac",
        "1",
        str(out_wav),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if proc.returncode == 0 and out_wav.is_file() and out_wav.stat().st_size > 0:
            return out_wav
    except Exception:
        pass
    return audio_path


def _join_clean_hindi_tts_text(lyrics: str, *, vocal_mode: str = "male") -> str:
    sections = _parse_lead_vocal_sections(lyrics, vocal_mode=vocal_mode)
    return ", ".join(item[1] for item in sections if item[1]).strip()


def _build_indicf5_call(
    api_info: dict[str, Any] | None,
    *,
    synth_text: str,
    ref_audio: str,
    ref_text: str = "",
) -> tuple[str, list[Any]] | None:
    """Match ai4bharat/IndicF5 /synthesize_speech or compatible cloning Space schema dynamically."""
    if not ref_audio or not synth_text:
        return None
    if not isinstance(api_info, dict) or not isinstance(api_info.get("named_endpoints"), dict):
        return "/synthesize_speech", [synth_text, _to_gradio_file_arg(ref_audio), ref_text.strip() or DEFAULT_INDICF5_REF_TEXT]

    named = api_info["named_endpoints"]
    ep_name: str | None = None
    ep_details: dict[str, Any] | None = None
    for candidate_ep in ("/synthesize_speech", "/predict", "/generate"):
        cand = named.get(candidate_ep)
        if isinstance(cand, dict) and isinstance(cand.get("parameters"), list):
            pnames = " ".join(str(p.get("parameter_name") or p.get("label") or "").lower() for p in cand["parameters"] if isinstance(p, dict))
            if "ref_audio" in pnames or "reference" in pnames or candidate_ep == "/synthesize_speech":
                ep_name = candidate_ep
                ep_details = cand
                break
    if ep_name is None or ep_details is None:
        return None

    ref_arg = _to_gradio_file_arg(ref_audio)
    resolved_ref_text = ref_text.strip() or DEFAULT_INDICF5_REF_TEXT
    args: list[Any] = []
    for param in ep_details["parameters"]:
        if not isinstance(param, dict):
            continue
        pname = (param.get("parameter_name") or "").strip().lower()
        label = (param.get("label") or "").strip().lower()
        comp = (param.get("component") or "").strip().lower()
        val = _param_default_value(param)
        if pname == "ref_text" or "reference" in label and comp in ("textbox", "textarea", ""):
            val = resolved_ref_text
        elif pname in ("ref_audio", "reference_audio") or comp == "audio" or "reference" in label:
            val = ref_arg
        elif pname in ("text", "input_text") or "synthesize" in label or "text" in label:
            val = synth_text
        args.append(val)
    return ep_name, args


def _build_indic_parler_call(
    api_info: dict[str, Any] | None,
    *,
    synth_text: str,
    description: str,
) -> tuple[str, list[Any]] | None:
    """Match ai4bharat/indic-parler-tts /generate_finetuned or compatible endpoint dynamically."""
    if not synth_text:
        return None
    if not isinstance(api_info, dict) or not isinstance(api_info.get("named_endpoints"), dict):
        return "/generate_finetuned", [synth_text, description]

    named = api_info["named_endpoints"]
    ep_name: str | None = None
    ep_details: dict[str, Any] | None = None
    for candidate_ep in ("/generate_finetuned", "/generate_base", "/generate", "/predict", "/synthesize"):
        cand = named.get(candidate_ep)
        if isinstance(cand, dict) and isinstance(cand.get("parameters"), list):
            pnames = " ".join(str(p.get("parameter_name") or p.get("label") or "").lower() for p in cand["parameters"] if isinstance(p, dict))
            if "description" in pnames or "prompt" in pnames or candidate_ep.startswith("/generate_"):
                ep_name = candidate_ep
                ep_details = cand
                break
    if ep_name is None or ep_details is None:
        return None

    args: list[Any] = []
    for param in ep_details["parameters"]:
        if not isinstance(param, dict):
            continue
        pname = (param.get("parameter_name") or "").strip().lower()
        label = (param.get("label") or "").strip().lower()
        val = _param_default_value(param)
        if "description" in pname or "description" in label or "style" in pname:
            val = description
        elif "text" in pname or "text" in label or "input" in pname:
            val = synth_text
        args.append(val)
    return ep_name, args


def _call_indic_tts_space(
    space_ids: list[str],
    *,
    build_fn: Any,
    output_dir: Path,
    file_prefix: str,
    hf_token: str | None = None,
    timeout_seconds: float = 75.0,
) -> Path | None:
    """Call an AI4Bharat HF TTS Space with view_api schema inspection and HF_TOKENS rotation."""
    deadline = time.monotonic() + max(8.0, float(timeout_seconds))
    tokens = hf_tokens_list(hf_token)
    ordered_tokens = _ordered_indexed_tokens(tokens)

    for space_id in space_ids:
        if time.monotonic() >= deadline:
            break
        for _, tok in ordered_tokens:
            if time.monotonic() >= deadline:
                break
            client = None
            try:
                client = create_gradio_client(space_id=space_id, hf_token=tok)
                api_info = _inspect_live_client_api_info(client, None)
                if not api_info:
                    try:
                        remaining = max(3.0, deadline - time.monotonic())
                        api_info = fetch_gradio_api_info(space_id=space_id, hf_token=tok, timeout=min(8.0, remaining))
                    except Exception:
                        api_info = None
                built = build_fn(api_info)
                if built is None:
                    break
                ep_name, args = built
                job = client.submit(*args, api_name=ep_name)
                while not job.done():
                    if time.monotonic() >= deadline:
                        try:
                            job.cancel()
                        except Exception:
                            pass
                        raise TimeoutError(f"{space_id} timed out.")
                    time.sleep(0.5)
                result = job.result(timeout=0)
                item = result[0] if isinstance(result, (list, tuple)) and result else result
                raw_path = _extract_filepath_from_item(item)
                if raw_path and Path(raw_path).is_file() and Path(raw_path).stat().st_size > 0:
                    src = Path(raw_path)
                    _record_token_event(tok, ok=True, space_id=space_id)
                    output_dir.mkdir(parents=True, exist_ok=True)
                    dest = output_dir / f"{file_prefix}-{uuid4().hex}{src.suffix or '.wav'}"
                    shutil.copy2(src, dest)
                    if dest.is_file() and dest.stat().st_size > 0:
                        return dest
                break
            except Exception as exc:
                err_str = str(exc)
                if _is_quota_or_rate_limit_error(err_str):
                    _record_token_event(tok, quota_error=err_str, space_id=space_id)
                    continue
                break
            finally:
                _close_client_safely(client)
    return None


def synthesize_indicf5_vocal(
    lyrics: str,
    *,
    ref_audio: str,
    ref_text: str = "",
    vocal_mode: str = "male",
    output_dir: Path,
    hf_token: str | None = None,
    timeout_seconds: float = 75.0,
) -> Path | None:
    """Step A: Zero-shot Indian voice cloning via ai4bharat/IndicF5 with view_api inspection."""
    synth_text = _join_clean_hindi_tts_text(lyrics, vocal_mode=vocal_mode)
    if not synth_text or not (ref_audio or "").strip():
        return None
    spaces = [s for s in _indic_voice_spaces() if "parler" not in s.lower()]
    if not spaces:
        return None
    return _call_indic_tts_space(
        spaces,
        build_fn=lambda info: _build_indicf5_call(info, synth_text=synth_text, ref_audio=ref_audio, ref_text=ref_text),
        output_dir=output_dir,
        file_prefix="indicf5-vocal",
        hf_token=hf_token,
        timeout_seconds=timeout_seconds,
    )


def synthesize_indic_parler_vocal(
    lyrics: str,
    *,
    vocal_mode: str = "male",
    output_dir: Path,
    hf_token: str | None = None,
    timeout_seconds: float = 75.0,
) -> Path | None:
    """Primary Indian speaker synthesis via ai4bharat/indic-parler-tts (view_api + non-silent check)."""
    synth_text = _join_clean_hindi_tts_text(lyrics, vocal_mode=vocal_mode)
    if not synth_text:
        return None
    spaces = [s for s in _indic_voice_spaces() if "indicf5" not in s.lower()]
    if not spaces:
        return None
    description = (
        INDIC_PARLER_FEMALE_DESCRIPTION
        if vocal_mode == "female"
        else INDIC_PARLER_MALE_DESCRIPTION
    )
    out = _call_indic_tts_space(
        spaces,
        build_fn=lambda info: _build_indic_parler_call(info, synth_text=synth_text, description=description),
        output_dir=output_dir,
        file_prefix="indic-parler-vocal",
        hf_token=hf_token,
        timeout_seconds=timeout_seconds,
    )
    if out is not None and _verify_non_silent_vocal_file(out):
        return out
    return None


def synthesize_hindi_lead_vocal_track(
    lyrics: str,
    *,
    vocal_mode: str = "male",
    output_dir: Path | None = None,
    opening_silence_sec: float = NATIVE_HINDI_OPENING_SILENCE_SEC,
    ref_audio: str | None = None,
    ref_text: str = "",
    hf_token: str | None = None,
) -> tuple[Path, float] | None:
    """Synthesize non-silent Hindi lead vocals via Indic-Parler-TTS (view_api) with guaranteed edge-tts (-10%) fallback."""
    if vocal_mode == "instrumental" or _is_instrumental_request(vocal_mode, lyrics):
        return None

    dest_dir = output_dir or Path(tempfile.gettempdir())
    dest_dir.mkdir(parents=True, exist_ok=True)
    # Note: Skip IndicF5 (which repeats reference text tokens like 'सुधारी'); go directly to Indic-Parler-TTS.
    parler_path = synthesize_indic_parler_vocal(
        lyrics,
        vocal_mode=vocal_mode,
        output_dir=dest_dir,
        hf_token=hf_token,
    )
    if parler_path is not None and _verify_non_silent_vocal_file(parler_path):
        has_chorus = bool(re.search(r"\[(?:chorus|mukhda)[^\]]*\]", lyrics or "", flags=re.IGNORECASE))
        melodic = _apply_devotional_singing_melody(
            parler_path,
            output_dir=dest_dir,
            is_chorus=has_chorus,
            phrase_pitch_ratio=1.015,
        )
        padded = _pad_audio_with_intro_silence(
            melodic,
            output_dir=dest_dir,
            opening_silence_sec=opening_silence_sec,
        )
        if _verify_non_silent_vocal_file(padded):
            dur = _measure_audio_duration_seconds(padded, fallback_lyrics=lyrics, opening_offset=opening_silence_sec)
            return padded, dur

    # Guaranteed local fallback via edge-tts (hi-IN-MadhurNeural / hi-IN-SwaraNeural, -10% rate, 120ms/300ms pauses).
    if importlib.util.find_spec("edge_tts") is None:
        return None

    sections = _parse_lead_vocal_sections(lyrics, vocal_mode=vocal_mode)
    if not sections:
        return None

    try:
        clips = _run_coro_sync(
            _synthesize_edge_tts_lead_chunks_async(
                sections,
                rate=NATIVE_LEAD_EDGE_TTS_RATE,
                pitch=NATIVE_LEAD_EDGE_TTS_PITCH,
            ),
            timeout=45.0,
        )
    except Exception:
        return None

    if not clips:
        return None

    ffmpeg_exe = _find_ffmpeg_exe()
    opening_ms = max(0, int(round(opening_silence_sec * 1000)))

    if ffmpeg_exe:
        seg_files: list[Path] = []
        try:
            for idx, (clip_bytes, _, _) in enumerate(clips):
                seg = dest_dir / f"lead-seg-{uuid4().hex}-{idx}.mp3"
                seg.write_bytes(clip_bytes)
                seg_files.append(seg)

            out_wav = dest_dir / f"hindi-lead-vocal-{uuid4().hex}.wav"
            cmd = [ffmpeg_exe, "-y"]
            for seg in seg_files:
                cmd.extend(["-i", str(seg)])

            use_rb = _has_ffmpeg_rubberband(ffmpeg_exe)
            filters: list[str] = []
            concat_inputs: list[str] = []
            num_clips = len(clips)
            for idx, (_, pause_sec, is_chorus) in enumerate(clips):
                # Expressive Hindustani Raag phrase arc (+35c, +70c, +15c, -40c) with smooth portamento + 0.84 tail stretch
                if num_clips > 1 and idx == num_clips - 1:
                    pitch_ratio = _CHAUPAI_PHRASE_PITCH_RATIOS[-1]
                else:
                    pitch_ratio = _CHAUPAI_PHRASE_PITCH_RATIOS[idx % len(_CHAUPAI_PHRASE_PITCH_RATIOS)]
                prev_ratio = (
                    _CHAUPAI_PHRASE_PITCH_RATIOS[(idx - 1) % len(_CHAUPAI_PHRASE_PITCH_RATIOS)]
                    if idx > 0
                    else None
                )
                seg_dur = _measure_audio_duration_seconds(seg_files[idx])
                line_nodes = _build_melodic_filter_nodes(
                    input_pad=f"{idx}:a",
                    output_pad=f"s{idx}",
                    tag_prefix=f"ln{idx}",
                    phrase_pitch_ratio=pitch_ratio,
                    prev_pitch_ratio=prev_ratio,
                    segment_duration_sec=seg_dur,
                    is_chorus=is_chorus,
                    use_rubberband=use_rb,
                    opening_ms=opening_ms if idx == 0 else 0,
                    trailing_pause_sec=pause_sec,
                )
                filters.extend(line_nodes)
                concat_inputs.append(f"[s{idx}]")

            filters.append(f"{''.join(concat_inputs)}concat=n={len(clips)}:v=0:a=1[out]")
            proc = subprocess.run(
                cmd + ["-filter_complex", ";".join(filters), "-map", "[out]", "-ar", "44100", "-ac", "2", str(out_wav)],
                capture_output=True,
                text=True,
                timeout=120,
            )
            if proc.returncode == 0 and _verify_non_silent_vocal_file(out_wav):
                dur = _measure_audio_duration_seconds(
                    out_wav,
                    fallback_lyrics=lyrics,
                    opening_offset=opening_silence_sec,
                )
                return out_wav, dur
        except Exception:
            pass
        finally:
            for seg in seg_files:
                seg.unlink(missing_ok=True)

    # Pure-bytes MP3 fallback when ffmpeg is absent
    out_mp3 = dest_dir / f"hindi-lead-vocal-{uuid4().hex}.mp3"
    out_mp3.write_bytes(b"".join(chunk for chunk, _, _ in clips))
    if not _verify_non_silent_vocal_file(out_mp3):
        return None
    dur = _measure_audio_duration_seconds(out_mp3, fallback_lyrics=lyrics, opening_offset=opening_silence_sec)
    return out_mp3, dur


def compose_instrumental_accompaniment_prompt(
    caption: str = "",
    music_style: str | None = None,
) -> str:
    """Build strict instrumental accompaniment prompt with NO singing/vocals and temple instrumentation."""
    prompt = INSTRUMENTAL_ACCOMPANIMENT_PROMPT
    for extra in (music_style, caption):
        cleaned = devanagari_to_phonetic_hindi((extra or "").strip())
        if cleaned and cleaned.lower() not in prompt.lower():
            prompt = f"{prompt}. {cleaned}"
    return prompt[:512]


def _load_mono_wav_float64(
    audio_path: Path,
    *,
    target_fs: int = 44100,
    work_dir: Path | None = None,
) -> tuple[Any, int] | None:
    """Load an audio file as 1D contiguous float64 samples at target_fs for pitch-contour analysis."""
    if not audio_path.is_file() or audio_path.stat().st_size == 0:
        return None
    try:
        import numpy as np  # type: ignore
    except ImportError:
        return None

    wav_src = audio_path
    temp_wav: Path | None = None
    ffmpeg_exe = _find_ffmpeg_exe()
    if ffmpeg_exe and audio_path.suffix.lower() != ".wav":
        dest = (work_dir or audio_path.parent) / f"world-in-{uuid4().hex}.wav"
        try:
            proc = subprocess.run(
                [ffmpeg_exe, "-y", "-i", str(audio_path), "-ar", str(target_fs), "-ac", "1", str(dest)],
                capture_output=True,
                text=True,
                timeout=60,
            )
            if proc.returncode == 0 and dest.is_file() and dest.stat().st_size > 0:
                wav_src = dest
                temp_wav = dest
        except Exception:
            pass

    try:
        try:
            import soundfile as sf  # type: ignore

            data, fs = sf.read(str(wav_src), dtype="float64", always_2d=True)
            mono = np.ascontiguousarray(data.mean(axis=1), dtype=np.float64)
            return mono, int(fs)
        except Exception:
            if wav_src.suffix.lower() == ".wav":
                with wave.open(str(wav_src), "rb") as wf:
                    fs = wf.getframerate()
                    ch = wf.getnchannels()
                    width = wf.getsampwidth()
                    raw = wf.readframes(wf.getnframes())
                if width == 2 and raw:
                    arr = np.frombuffer(raw[: (len(raw) // 2) * 2], dtype="<i2").astype(np.float64) / 32768.0
                    if ch > 1:
                        arr = arr[: (len(arr) // ch) * ch].reshape(-1, ch).mean(axis=1)
                    return np.ascontiguousarray(arr, dtype=np.float64), int(fs)
        return None
    finally:
        if temp_wav is not None:
            temp_wav.unlink(missing_ok=True)


def build_hindustani_raag_f0_curve(
    num_frames: int,
    *,
    vocal_mode: str = "male",
    caption: str = "",
    frame_period_ms: float = 5.0,
) -> Any:
    """Generate a deterministic Raag Bhupali / Yaman devotional F0 contour with meend glides and 5.5Hz vibrato."""
    n = max(1, int(num_frames))
    low_cap = (caption or "").lower()
    use_yaman = any(tok in low_cap for tok in ("yaman", "kalyan", "evening", "aarti", "krishna", "radha"))
    swaras = (
        (0.9375, 1.0, 1.125, 1.25, 1.40625, 1.5, 1.25, 1.125, 1.0)
        if use_yaman
        else (1.0, 1.125, 1.25, 1.25, 1.5, 1.6667, 1.5, 1.25, 1.125, 1.0)
    )
    base_sa = 220.0 if vocal_mode == "female" else (164.81 if vocal_mode == "duet" else 130.81)
    note_count = len(swaras)
    frames_per_note = max(1.0, n / float(note_count))

    vals: list[float] = []
    for idx in range(n):
        t_sec = idx * (frame_period_ms / 1000.0)
        pos = idx / frames_per_note
        note_idx = min(note_count - 1, int(pos))
        frac = pos - note_idx
        next_idx = min(note_count - 1, note_idx + 1)
        cur_ratio = swaras[note_idx]
        nxt_ratio = swaras[next_idx]
        # Sustain first 60% of each swara; glide smoothly (portamento/meend) across final 40%
        if frac > 0.60 and note_idx < note_count - 1:
            u = (frac - 0.60) / 0.40
            smooth = u * u * (3.0 - 2.0 * u)
            ratio = cur_ratio + (nxt_ratio - cur_ratio) * smooth
            gamak = 1.0 + 0.011 * math.sin(2.0 * math.pi * 7.2 * t_sec)
        else:
            ratio = cur_ratio
            gamak = 1.0
        vibrato = 1.0 + 0.018 * math.sin(2.0 * math.pi * 5.5 * t_sec)
        vals.append(base_sa * ratio * gamak * vibrato)

    try:
        import numpy as np  # type: ignore

        return np.asarray(vals, dtype=np.float64)
    except ImportError:
        return vals


def _extract_f0_numpy_autocorr(
    x: Any,
    fs: int,
    *,
    f0_floor: float = 75.0,
    f0_ceil: float = 600.0,
    frame_period_ms: float = 5.0,
) -> Any | None:
    """Extract frame-by-frame F0 pitch contour (Hz, 0.0=unvoiced) using pure numpy autocorrelation."""
    try:
        import numpy as np  # type: ignore
    except ImportError:
        return None

    arr = np.asarray(x, dtype=np.float64)
    if len(arr) < max(64, int(fs * 0.25)):
        return None

    # Downsample to <= 16 kHz so autocorrelation runs in tens of milliseconds on CPU
    step_ds = max(1, int(fs // 16000))
    if step_ds > 1:
        arr = arr[::step_ds]
        fs_ds = float(fs) / float(step_ds)
    else:
        fs_ds = float(fs)

    hop = max(16, int(round(fs_ds * (frame_period_ms / 1000.0))))
    win_len = max(128, int(round(fs_ds * 0.032)))
    min_lag = max(2, int(fs_ds / max(f0_floor, f0_ceil)))
    max_lag = min(win_len // 2 - 1, int(fs_ds / max(40.0, f0_floor)))
    if len(arr) < win_len or max_lag <= min_lag + 2:
        return None

    global_rms = float(np.sqrt(np.mean(arr * arr)))
    if global_rms <= 1e-6:
        return None
    energy_floor = max(1e-5, global_rms * 0.08)
    window = np.hanning(win_len)

    f0_vals: list[float] = []
    for start in range(0, len(arr) - win_len + 1, hop):
        frame = arr[start : start + win_len]
        rms = float(np.sqrt(np.mean(frame * frame)))
        if rms < energy_floor:
            f0_vals.append(0.0)
            continue
        seg = (frame - float(np.mean(frame))) * window
        ac = np.correlate(seg, seg, mode="full")[win_len - 1 :]
        r0 = float(ac[0])
        if r0 <= 1e-9:
            f0_vals.append(0.0)
            continue
        sub = ac[min_lag : max_lag + 1]
        best_rel = int(np.argmax(sub))
        conf = float(sub[best_rel]) / r0
        if conf >= 0.42:
            f0_vals.append(fs_ds / float(min_lag + best_rel))
        else:
            f0_vals.append(0.0)

    if sum(1 for v in f0_vals if v > 0.0) < 10:
        return None
    return np.asarray(f0_vals, dtype=np.float64)


def _interpolate_and_fit_guide_f0(guide_f0: Any | None, target_frames: int, vocal_mode: str) -> Any | None:
    """Interpolate voiced guide F0 to target_frames and octave-shift to match the target vocal register."""
    if guide_f0 is None or target_frames < 1:
        return None
    try:
        import numpy as np  # type: ignore

        voiced_idx = np.flatnonzero(guide_f0 > 0.0)
        if len(voiced_idx) < 8:
            return None
        continuous = np.interp(
            np.linspace(0, len(guide_f0) - 1, target_frames),
            voiced_idx,
            guide_f0[voiced_idx],
        )
        med = float(np.median(continuous))
        low_hz, high_hz = (185.0, 360.0) if vocal_mode == "female" else (105.0, 210.0)
        while med > 0.0 and med < low_hz:
            continuous = continuous * 2.0
            med *= 2.0
        while med > high_hz:
            continuous = continuous * 0.5
            med *= 0.5
        return continuous
    except Exception:
        return None


def extract_singing_f0_contour(audio_path: Path) -> Any | None:
    """Extract singing F0 contour via optional pyworld or pure numpy autocorrelation fallback."""
    loaded = _load_mono_wav_float64(audio_path)
    if loaded is None:
        return None
    x, fs = loaded
    if len(x) < max(64, int(fs * 0.25)):
        return None

    try:
        import numpy as np  # type: ignore
        import pyworld as pw  # type: ignore

        _f0, t = pw.harvest(x, fs, f0_floor=75.0, f0_ceil=600.0, frame_period=5.0)
        f0 = pw.stonemask(x, _f0, t, fs)
        if int(np.sum(f0 > 0.0)) >= 10:
            return f0
    except Exception:
        pass

    return _extract_f0_numpy_autocorr(x, fs, f0_floor=75.0, f0_ceil=600.0, frame_period_ms=5.0)


def _melody_transfer_available() -> bool:
    """Return True when numpy+ffmpeg (or optional pyworld) is ready for singing F0 melody transfer."""
    try:
        import numpy  # type: ignore  # noqa: F401
        if _find_ffmpeg_exe():
            return True
    except Exception:
        pass
    try:
        import numpy  # type: ignore  # noqa: F401
        import pyworld  # type: ignore  # noqa: F401
        return True
    except Exception:
        return False


def _apply_ffmpeg_numpy_singing_melody_transfer(
    vocal_path: Path,
    *,
    guide_vocal_path: Path | None = None,
    output_dir: Path,
    vocal_mode: str = "male",
    caption: str = "",
) -> Path:
    """Transfer singing F0 contour onto Hindi vocals using pure numpy pitch analysis + ffmpeg filtergraph."""
    ffmpeg_exe = _find_ffmpeg_exe()
    if not ffmpeg_exe or not vocal_path.is_file():
        return vocal_path

    dur_sec = _measure_audio_duration_seconds(vocal_path)
    if dur_sec < 0.25:
        return vocal_path

    n_frames = max(16, int(round(dur_sec / 0.005)))
    base_sa = 220.0 if vocal_mode == "female" else (164.81 if vocal_mode == "duet" else 130.81)
    src_med_f0 = base_sa

    loaded = _load_mono_wav_float64(vocal_path, work_dir=output_dir)
    if loaded is not None:
        x, fs = loaded
        src_f0 = _extract_f0_numpy_autocorr(x, fs, f0_floor=75.0, f0_ceil=600.0, frame_period_ms=5.0)
        if src_f0 is not None:
            try:
                import numpy as np  # type: ignore

                voiced_vals = src_f0[src_f0 > 0.0]
                if len(voiced_vals) >= 4:
                    est = float(np.median(voiced_vals))
                    if 65.0 <= est <= 500.0:
                        src_med_f0 = est
            except Exception:
                pass

    guide_f0 = extract_singing_f0_contour(guide_vocal_path) if guide_vocal_path is not None else None
    melody_f0 = _interpolate_and_fit_guide_f0(guide_f0, n_frames, vocal_mode)
    if melody_f0 is None:
        melody_f0 = build_hindustani_raag_f0_curve(
            n_frames,
            vocal_mode=vocal_mode,
            caption=caption,
            frame_period_ms=5.0,
        )

    mel_vals = [float(v) for v in melody_f0] if melody_f0 is not None else [base_sa] * n_frames
    if not mel_vals:
        return vocal_path

    num_slices = max(4, min(14, int(round(dur_sec / 2.0))))
    slice_dur = dur_sec / float(num_slices)
    use_rb = _has_ffmpeg_rubberband(ffmpeg_exe)

    filter_parts: list[str] = []
    concat_labels: list[str] = []
    prev_ratio: float | None = None
    for k in range(num_slices):
        t0 = k * slice_dur
        t1 = dur_sec if k == num_slices - 1 else (k + 1) * slice_dur
        i0 = min(len(mel_vals) - 1, int((k / float(num_slices)) * len(mel_vals)))
        i1 = max(i0 + 1, min(len(mel_vals), int(((k + 1) / float(num_slices)) * len(mel_vals))))
        slice_hz = sum(mel_vals[i0:i1]) / float(i1 - i0)
        # Blend continuous contour with expressive +35c/+70c/+15c/-40c Hindustani phrase arc
        phrase_arc = _CHAUPAI_PHRASE_PITCH_RATIOS[k % len(_CHAUPAI_PHRASE_PITCH_RATIOS)]
        raw_ratio = (slice_hz / max(65.0, src_med_f0)) * phrase_arc
        # Smooth portamento glide between adjacent phrase ratios
        if prev_ratio is not None:
            raw_ratio = 0.72 * raw_ratio + 0.28 * prev_ratio
        ratio = max(0.84, min(1.24, raw_ratio))
        prev_ratio = ratio
        pitch_node = _pitch_filter_expr(ratio, use_rb)
        # Gently stretch phrase-ending syllables/vowels smoothly on cadence boundaries
        tail_stretch = f",atempo={_VOCAL_TAIL_ATEMPO:.2f}" if (k == num_slices - 1 and slice_dur >= 0.40) else ""
        lbl = f"sl{k}"
        filter_parts.append(
            f"[0:a]atrim=start={t0:.3f}:end={t1:.3f},asetpts=PTS-STARTPTS,"
            f"aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,{pitch_node}{tail_stretch}[{lbl}]"
        )
        concat_labels.append(f"[{lbl}]")

    filter_parts.append(f"{''.join(concat_labels)}concat=n={num_slices}:v=0:a=1[pitched]")
    filter_parts.append(
        f"[pitched]{_SINGING_VIBRATO_FILTER},equalizer=f=220:t=q:w=1.2:g=2.5,equalizer=f=3000:t=q:w=1.2:g=3.0,{_TEMPLE_HALL_REVERB_FILTER}[out]"
    )

    output_dir.mkdir(parents=True, exist_ok=True)
    out_wav = output_dir / f"numpy-melody-vocal-{uuid4().hex}.wav"
    cmd = [
        ffmpeg_exe,
        "-y",
        "-i",
        str(vocal_path),
        "-filter_complex",
        ";".join(filter_parts),
        "-map",
        "[out]",
        "-ar",
        "44100",
        "-ac",
        "2",
        str(out_wav),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if proc.returncode == 0 and _verify_non_silent_vocal_file(out_wav):
            return out_wav
    except Exception:
        pass
    return vocal_path


def apply_world_singing_pitch_transfer(
    vocal_path: Path,
    *,
    guide_vocal_path: Path | None = None,
    output_dir: Path,
    vocal_mode: str = "male",
    caption: str = "",
) -> Path:
    """Transfer singing F0 melody onto Hindi vocals via optional pyworld or pure numpy+ffmpeg fallback."""
    try:
        import numpy as np  # type: ignore
        import pyworld as pw  # type: ignore
    except ImportError:
        return _apply_ffmpeg_numpy_singing_melody_transfer(
            vocal_path,
            guide_vocal_path=guide_vocal_path,
            output_dir=output_dir,
            vocal_mode=vocal_mode,
            caption=caption,
        )

    loaded = _load_mono_wav_float64(vocal_path, work_dir=output_dir)
    if loaded is None:
        return _apply_ffmpeg_numpy_singing_melody_transfer(
            vocal_path,
            guide_vocal_path=guide_vocal_path,
            output_dir=output_dir,
            vocal_mode=vocal_mode,
            caption=caption,
        )
    x, fs = loaded

    try:
        _f0, t = pw.harvest(x, fs, f0_floor=75.0, f0_ceil=600.0, frame_period=5.0)
        f0_src = pw.stonemask(x, _f0, t, fs)
        sp = pw.cheaptrick(x, f0_src, t, fs)
        ap = pw.d4c(x, f0_src, t, fs)
    except Exception:
        return _apply_ffmpeg_numpy_singing_melody_transfer(
            vocal_path,
            guide_vocal_path=guide_vocal_path,
            output_dir=output_dir,
            vocal_mode=vocal_mode,
            caption=caption,
        )

    n_frames = len(f0_src)
    guide_f0 = extract_singing_f0_contour(guide_vocal_path) if guide_vocal_path is not None else None
    melody_f0 = _interpolate_and_fit_guide_f0(guide_f0, n_frames, vocal_mode)
    if melody_f0 is None:
        melody_f0 = build_hindustani_raag_f0_curve(
            n_frames,
            vocal_mode=vocal_mode,
            caption=caption,
            frame_period_ms=5.0,
        )

    target_f0 = np.where(f0_src > 0.0, melody_f0, 0.0).astype(np.float64)
    try:
        y_out = pw.synthesize(target_f0, sp, ap, fs, frame_period=5.0)
    except Exception:
        return vocal_path

    peak = float(np.max(np.abs(y_out))) if len(y_out) > 0 else 0.0
    if peak > 0.0:
        y_out = y_out * (0.90 / peak)

    output_dir.mkdir(parents=True, exist_ok=True)
    out_wav = output_dir / f"world-singing-vocal-{uuid4().hex}.wav"
    try:
        import soundfile as sf  # type: ignore

        sf.write(str(out_wav), y_out, fs, subtype="PCM_16")
    except Exception:
        try:
            pcm = np.clip(y_out * 32767.0, -32768.0, 32767.0).astype("<i2").tobytes()
            with wave.open(str(out_wav), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(fs)
                wf.writeframes(pcm)
        except Exception:
            return vocal_path

    if _verify_non_silent_vocal_file(out_wav):
        return out_wav
    return vocal_path


def generate_vowel_humming_guide_and_bed(
    *,
    candidates: list[str],
    caption: str,
    vocal_style: str | None,
    music_style: str | None,
    vocal_mode: str,
    model: str,
    duration_seconds: float,
    seed: int,
    hf_token: str | None,
    work_dir: Path,
) -> tuple[Path | None, Path | None]:
    """Generate ACE-Step vowel humming melody guide and separate into (guide_vocal_stem, instrumental_stem)."""
    if not candidates:
        return None, None
    req = {
        "caption": caption,
        "lyrics": VOWEL_HUMMING_GUIDE_LYRICS,
        "duration_seconds": min(float(MAX_SINGLE_CHUNK_SECONDS), max(15.0, float(duration_seconds))),
        "language": "en",
        "model": model,
        "vocal_style": vocal_style,
        "vocal_direction": vocal_mode,
        "music_style": music_style,
        "audio_format": "wav",
        "seed": seed,
        "ref_audio": None,
        "use_voice_continuation": False,
    }
    try:
        guide_mix, _, _ = _execute_single_chunk_with_failover(
            candidates=candidates,
            request_params=req,
            hf_token=hf_token,
            work_dir=work_dir,
        )
    except Exception:
        return None, None

    vocal_stem, inst_stem, used_hf = separate_song_vocals_and_instrumental(
        guide_mix,
        work_dir=work_dir,
        hf_timeout=25.0,
    )
    # Never mix raw "Aa aa aa" guide vocal into the background via leaky ffmpeg mid/side cancellation:
    # only keep inst_stem when neural Demucs/UVR separation cleanly removed vocals (used_hf is truthy).
    clean_inst = inst_stem if (used_hf and inst_stem is not None and inst_stem.is_file() and inst_stem.stat().st_size > 0) else None
    return vocal_stem, clean_inst


def mix_vocal_over_instrumental(
    vocal_path: Path,
    instrumental_path: Path,
    *,
    output_dir: Path,
    target_format: str = "mp3",
    vocal_duration_seconds: float | None = None,
) -> Path | None:
    """Mix Hindi vocal (+2.5dB, 3kHz boost) over instrumental (-3dB), trimmed to vocal+3.5s with 2.5s fade-out."""
    if not vocal_path.is_file() or not instrumental_path.is_file():
        return None
    ffmpeg_exe = _find_ffmpeg_exe()
    if not ffmpeg_exe:
        return None

    fmt = (target_format or "mp3").strip().lower()
    if fmt not in ("mp3", "wav", "flac"):
        fmt = "mp3"
    output_dir.mkdir(parents=True, exist_ok=True)
    out_path = output_dir / f"native-hindi-mixed-{uuid4().hex}.{fmt}"
    codec_args = _ffmpeg_codec_args(fmt)

    vocal_end = float(vocal_duration_seconds or 0.0)
    if vocal_end <= 0.0:
        vocal_end = _measure_audio_duration_seconds(vocal_path)
    target_end = round(max(4.0, vocal_end) + 3.5, 2)
    fade_dur = round(min(2.5, max(0.5, target_end * 0.25)), 2)
    fade_start = round(max(0.0, target_end - fade_dur), 2)
    outro_trim_chain = f"atrim=0:{target_end:.2f},afade=t=out:st={fade_start:.2f}:d={fade_dur:.2f}"

    for filter_complex in (
        "[0:a]highpass=f=85,equalizer=f=3000:t=q:w=1.2:g=3.0,volume=2.5dB[v];"
        "[1:a]volume=-3dB[m];"
        f"[v][m]amix=inputs=2:duration=longest:dropout_transition=2:normalize=0,{outro_trim_chain},"
        "acompressor=threshold=-16dB:ratio=2.2:attack=15:release=140,"
        "loudnorm=I=-14:TP=-1.0:LRA=9[out]",
        "[0:a]equalizer=f=3000:t=q:w=1.2:g=3.0,volume=2.5dB[v];"
        "[1:a]volume=-3dB[m];"
        f"[v][m]amix=inputs=2:duration=longest:normalize=0,{outro_trim_chain}[out]",
    ):
        cmd = [
            ffmpeg_exe,
            "-y",
            "-i",
            str(vocal_path),
            "-i",
            str(instrumental_path),
            "-filter_complex",
            filter_complex,
            "-map",
            "[out]",
            *codec_args,
            str(out_path),
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=240)
            if proc.returncode == 0 and out_path.is_file() and out_path.stat().st_size > 0:
                return out_path
        except Exception:
            pass
    return None


def _synthesize_local_tanpura_harmonium_kaharwa_wav(
    output_path: Path,
    *,
    duration_seconds: float,
    caption: str = "",
) -> Path:
    """Stream a warm C-major/Bhairavi Sa-Pa-Sa tanpura, harmonium pad, and Kaharwa rhythm bed WAV in low-RAM chunks."""
    sample_rate = 44100
    target_secs = max(8.0, min(600.0, float(duration_seconds or 45.0)))
    total_frames = int(round(target_secs * sample_rate))
    cycle_secs = 4.0  # Exact 8-beat Kaharwa bar at 120 BPM (0.5s/beat)
    cycle_frames = int(round(cycle_secs * sample_rate))
    lower_cap = (caption or "").lower()
    use_bhairavi = any(tok in lower_cap for tok in ("bhairavi", "shiv", "tandav", "kali", "stotra", "mantra"))

    chord_prog = (
        ((261.63, 277.18, 392.00), (277.18, 349.23, 415.30))  # Bhairavi: Sa-komal Re-Pa -> Re-Ma-Dha
        if use_bhairavi
        else ((261.63, 329.63, 392.00), (220.00, 261.63, 349.23))  # Bilawal/C-major: C-E-G -> F/A-C
    )
    fade_in = min(total_frames // 4, int(0.4 * sample_rate))
    fade_out = min(total_frames // 3, int(1.2 * sample_rate))

    output_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        import numpy as np  # type: ignore

        t = np.arange(cycle_frames, dtype=np.float32) / np.float32(sample_rate)
        pluck_env = np.float32(0.72) + np.float32(0.28) * np.sin(np.float32(2.0 * math.pi * 0.5) * t)
        sa_lo, pa_mid, sa_hi = np.float32(130.81), np.float32(196.00), np.float32(261.63)
        tanpura = pluck_env * (
            np.float32(0.34) * np.sin(np.float32(2.0 * math.pi) * sa_lo * t)
            + np.float32(0.10) * np.sin(np.float32(4.0 * math.pi) * sa_lo * t)
            + np.float32(0.24) * np.sin(np.float32(2.0 * math.pi) * pa_mid * t)
            + np.float32(0.20) * np.sin(np.float32(2.0 * math.pi) * sa_hi * t)
        )

        half = cycle_frames // 2
        harm = np.zeros(cycle_frames, dtype=np.float32)
        for seg_idx, (sl, chord) in enumerate(((slice(0, half), chord_prog[0]), (slice(half, cycle_frames), chord_prog[1]))):
            ts = t[sl] - np.float32(0.0 if seg_idx == 0 else 2.0)
            swell = np.sin(np.float32(math.pi) * np.clip(ts / np.float32(2.0), 0.0, 1.0)) ** np.float32(0.45)
            tone = sum(
                np.sin(np.float32(2.0 * math.pi * f) * ts) + np.float32(0.25) * np.sin(np.float32(4.0 * math.pi * f) * ts)
                for f in chord
            )
            harm[sl] = np.float32(0.09) * swell * tone

        beat_len = np.float32(0.5)
        beat_idx = np.floor(t / beat_len).astype(np.int32) % 8
        beat_rel = t - np.floor(t / beat_len) * beat_len
        bayaa_mask = np.isin(beat_idx, [0, 1, 6])
        chanti_mask = np.isin(beat_idx, [0, 2, 4, 6])
        bayaa = np.where(
            bayaa_mask,
            np.float32(0.30) * np.exp(-beat_rel * np.float32(16.0)) * np.sin(np.float32(2.0 * math.pi * 88.0) * beat_rel),
            np.float32(0.0),
        )
        manjeera = np.where(
            chanti_mask,
            np.float32(0.08) * np.exp(-beat_rel * np.float32(42.0)) * np.sin(np.float32(2.0 * math.pi * 920.0) * beat_rel),
            np.float32(0.0),
        )

        mono_cycle = np.clip(tanpura + harm + bayaa + manjeera, -0.92, 0.92).astype(np.float32)
        left_cycle = np.clip(np.float32(0.96) * mono_cycle + np.float32(0.04) * harm, -0.95, 0.95)
        right_cycle = np.clip(np.float32(0.96) * mono_cycle - np.float32(0.04) * harm, -0.95, 0.95)
        stereo_cycle = np.column_stack((left_cycle, right_cycle))  # Only ~1.4 MB (176400 x 2 x float32)

        with wave.open(str(output_path), "wb") as wf:
            wf.setnchannels(2)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            written = 0
            while written < total_frames:
                chunk_len = min(cycle_frames, total_frames - written)
                block = stereo_cycle[:chunk_len].copy()
                if fade_in > 0 and written < fade_in:
                    in_end = min(chunk_len, fade_in - written)
                    ramp = np.linspace(written / float(fade_in), (written + in_end) / float(fade_in), in_end, dtype=np.float32)[:, None]
                    block[:in_end] *= ramp
                fade_out_start = total_frames - fade_out
                if fade_out > 0 and (written + chunk_len) > fade_out_start:
                    out_local_start = max(0, fade_out_start - written)
                    rem_out_len = chunk_len - out_local_start
                    pos0 = written + out_local_start - fade_out_start
                    ramp_out = np.linspace(
                        max(0.0, 1.0 - pos0 / float(fade_out)),
                        max(0.0, 1.0 - (pos0 + rem_out_len) / float(fade_out)),
                        rem_out_len,
                        dtype=np.float32,
                    )[:, None]
                    block[out_local_start:] *= ramp_out
                wf.writeframes(np.clip(block * np.float32(22000.0), -32767.0, 32767.0).astype("<i2").tobytes())
                written += chunk_len
        return output_path
    except Exception:
        # Pure-Python low-RAM fallback writing directly cycle-by-cycle into wave.open.
        beat_frames = int(0.5 * sample_rate)
        cycle_pcm = bytearray()
        two_pi = 2.0 * math.pi
        half_cycle = cycle_frames // 2
        for i in range(cycle_frames):
            sec = i / sample_rate
            tanp = (
                0.34 * math.sin(two_pi * 130.81 * sec)
                + 0.24 * math.sin(two_pi * 196.00 * sec)
                + 0.20 * math.sin(two_pi * 261.63 * sec)
            ) * (0.75 + 0.25 * math.sin(two_pi * 0.5 * sec))
            chord = chord_prog[0] if i < half_cycle else chord_prog[1]
            harm_val = 0.08 * sum(math.sin(two_pi * f * sec) for f in chord)
            beat_num = (i // beat_frames) % 8
            b_rel = (i % beat_frames) / sample_rate
            perc = 0.0
            if beat_num in (0, 1, 6) and b_rel < 0.25:
                perc += 0.28 * math.exp(-b_rel * 16.0) * math.sin(two_pi * 88.0 * b_rel)
            if beat_num in (0, 2, 4, 6) and b_rel < 0.12:
                perc += 0.07 * math.exp(-b_rel * 40.0) * math.sin(two_pi * 920.0 * b_rel)
            val = max(-0.92, min(0.92, tanp + harm_val + perc))
            sample_i16 = int(val * 22000.0)
            cycle_pcm.extend(struct.pack("<hh", sample_i16, sample_i16))

        cycle_raw = bytes(cycle_pcm)
        with wave.open(str(output_path), "wb") as wf:
            wf.setnchannels(2)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            full_cycles, rem_frames = divmod(total_frames, cycle_frames)
            for _ in range(full_cycles):
                wf.writeframes(cycle_raw)
            if rem_frames:
                wf.writeframes(cycle_raw[: rem_frames * 4])
        return output_path


def generate_local_bhajan_track(
    *,
    lyrics: str,
    caption: str = "",
    vocal_mode: str = "male",
    duration_seconds: float = 60.0,
    target_format: str = "mp3",
    output_dir: Path | None = None,
) -> Path:
    """Zero-quota offline bhajan generator using edge-tts Hindi vocals + tanpura/harmonium/Kaharwa synth."""
    dest_dir = output_dir or Path(tempfile.mkdtemp(prefix="sanatan-local-bhajan-"))
    dest_dir.mkdir(parents=True, exist_ok=True)

    fmt = (target_format or "mp3").strip().lower()
    if fmt not in ("mp3", "wav", "flac"):
        fmt = "mp3"

    cleaned_lyrics = strip_descriptive_bracket_instructions(lyrics)
    cleaned_lyrics = _normalize_archaic_hindi_clusters(cleaned_lyrics)
    instrumental = (vocal_mode == "instrumental") or _is_instrumental_request(vocal_mode, cleaned_lyrics)
    word_count = len(re.findall(r"\S+", cleaned_lyrics))
    estimated_vocal_secs = max(18.0, min(600.0, word_count * 0.65 + 6.0)) if not instrumental else 0.0
    bed_seconds = max(float(duration_seconds or 45.0), estimated_vocal_secs)

    vocal_path: Path | None = None
    if not instrumental and importlib.util.find_spec("edge_tts") is not None:
        segments = _split_guide_segments(cleaned_lyrics, vocal_mode=vocal_mode, max_chars=8000)
        if segments:
            try:
                vocal_bytes = _run_coro_sync(
                    _synthesize_edge_tts_segments_async(
                        segments,
                        rate=LOCAL_SYNTH_VOCAL_RATE,
                        pitch=LOCAL_SYNTH_VOCAL_PITCH,
                    ),
                    timeout=35.0,
                )
                if vocal_bytes:
                    vocal_path = dest_dir / f"local-vocal-{uuid4().hex}.mp3"
                    vocal_path.write_bytes(vocal_bytes)
            except Exception:
                vocal_path = None

    bed_path = _synthesize_local_tanpura_harmonium_kaharwa_wav(
        dest_dir / f"local-bed-{uuid4().hex}.wav",
        duration_seconds=bed_seconds,
        caption=caption,
    )

    ffmpeg_exe = _find_ffmpeg_exe()
    if ffmpeg_exe:
        final_out = dest_dir / f"local-bhajan-{uuid4().hex}.{fmt}"
        codec_args = _ffmpeg_codec_args(fmt)
        if vocal_path is not None and vocal_path.is_file() and vocal_path.stat().st_size > 0:
            filter_complex = (
                "[0:a]adelay=1500|1500,highpass=f=85,aecho=0.8:0.88:40:0.18,volume=1.35[v];"
                "[1:a]volume=0.45[b];"
                f"[v][b]amix=inputs=2:duration=longest:dropout_transition=2:normalize=0,{STUDIO_MASTER_FILTER}[out]"
            )
            cmd = [
                ffmpeg_exe,
                "-y",
                "-i",
                str(vocal_path),
                "-i",
                str(bed_path),
                "-filter_complex",
                filter_complex,
                "-map",
                "[out]",
                *codec_args,
                str(final_out),
            ]
        else:
            cmd = [
                ffmpeg_exe,
                "-y",
                "-i",
                str(bed_path),
                "-af",
                STUDIO_MASTER_FILTER,
                *codec_args,
                str(final_out),
            ]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=240)
            if proc.returncode == 0 and final_out.is_file() and final_out.stat().st_size > 0:
                return final_out
        except Exception:
            pass

    return bed_path


def _add_hindi_breath_commas(text: str) -> str:
    if not text:
        return text
    out = re.sub(r"[ \t]*[।॥]+[ \t]*(?=\n|$)", ",", text)
    out = re.sub(r"[ \t]*[।॥]+[ \t]*", ", ", out)
    out = re.sub(r",\s*,+", ",", out)
    return out


def apply_duet_section_tags(lyrics: str) -> str:
    """Respect explicit [male]/[female] tags or assign alternating duet section tags across stanzas."""
    cleaned = strip_descriptive_bracket_instructions(lyrics)
    if not cleaned:
        return cleaned
    if re.search(r"\[[^\]]*\b(?:male|female)\b[^\]]*\]", cleaned, flags=re.IGNORECASE):
        return cleaned

    stanzas = [blk.strip() for blk in re.split(r"\n\s*\n+", cleaned) if blk.strip()]
    if len(stanzas) == 1:
        lines = [ln.strip() for ln in stanzas[0].splitlines() if ln.strip()]
        if len(lines) >= 2:
            # Separate leading [intro] tag if present, then group lines cleanly in pairs.
            if re.fullmatch(r"\[intro\]", lines[0], flags=re.IGNORECASE):
                rest = lines[1:]
                stanzas = ["[intro]"] + ["\n".join(rest[i : i + 2]) for i in range(0, len(rest), 2)]
            else:
                stanzas = ["\n".join(lines[i : i + 2]) for i in range(0, len(lines), 2)]

    tagged: list[str] = []
    voice_turn = 0
    for stanza in stanzas:
        if re.fullmatch(r"\[(?:intro|start)\]", stanza, flags=re.IGNORECASE):
            tagged.append(stanza)
            continue

        stanza_lines = stanza.splitlines()
        first_line = stanza_lines[0].strip()
        is_male = (voice_turn % 2 == 0)
        if is_male:
            tag = "[verse - male]"
        elif voice_turn == 1 or "chorus" in first_line.lower() or "mukhda" in first_line.lower():
            tag = "[chorus - female]"
        else:
            tag = "[verse - female]"

        if re.fullmatch(
            r"\[(?:verse|chorus|stanza|mukhda|antara|doha|chaupai|stotra|mantra|start)(?:\s*\d+)?\]",
            first_line,
            flags=re.IGNORECASE,
        ):
            body = "\n".join(stanza_lines[1:]).strip()
            tagged.append(f"{tag}\n{body}" if body else tag)
        else:
            tagged.append(f"{tag}\n{stanza}")
        voice_turn += 1

    return "\n\n".join(tagged)


_OPENING_SECTION_MARKER_RE = re.compile(
    r"^\[(?:intro|start|verse|chorus|mukhda|antara|stanza|stotra|mantra|doha|chaupai)(?:\s*\d+)?\]$",
    flags=re.IGNORECASE,
)


def prepare_bhajan_lyrics(
    lyrics: str,
    *,
    vocal_mode: str = "auto",
    use_native_hindi: bool = False,
) -> str:
    """Enforce crisp [intro] pickup, opening [verse - <vocal>], breath commas, and phonetic Roman Hindi."""
    cleaned = strip_descriptive_bracket_instructions(lyrics)
    if not cleaned or _is_instrumental_request(vocal_mode, cleaned):
        return cleaned

    prepared = _normalize_archaic_hindi_clusters(cleaned) if use_native_hindi else cleaned
    prepared = _add_hindi_breath_commas(prepared)
    prepared = re.sub(r"(?im)^\s*\[intro\]\s*\n*", "", prepared).strip()
    if not prepared:
        return "[intro]"

    stanzas = [blk.strip() for blk in re.split(r"\n\s*\n+", prepared) if blk.strip()]
    has_explicit_voice_tag = bool(
        re.search(r"\[[^\]]*\b(?:male|female|duet)\b[^\]]*\]", prepared, flags=re.IGNORECASE)
    )
    if vocal_mode == "duet" and not has_explicit_voice_tag and len(stanzas) >= 2:
        prepared = apply_duet_section_tags(prepared)
        prepared = re.sub(r"(?im)^\s*\[intro\]\s*\n*", "", prepared).strip()
    elif not (vocal_mode == "duet" and has_explicit_voice_tag):
        target_marker = (
            f"[verse - {vocal_mode}]"
            if vocal_mode in ("male", "female", "duet")
            else "[verse]"
        )
        lines = prepared.splitlines()
        first_line = lines[0].strip() if lines else ""
        if first_line and _OPENING_SECTION_MARKER_RE.fullmatch(first_line):
            rest = "\n".join(lines[1:]).lstrip("\n")
            prepared = f"{target_marker}\n{rest}" if rest else target_marker
        elif first_line and not re.fullmatch(
            r"\[[^\]]*\b(?:male|female|duet)\b[^\]]*\]", first_line, flags=re.IGNORECASE
        ):
            prepared = f"{target_marker}\n{prepared}"

    if not re.match(r"^\s*\[intro\]\b", prepared, flags=re.IGNORECASE):
        prepared = f"[intro]\n\n{prepared}"

    if not use_native_hindi:
        prepared = devanagari_to_phonetic_hindi(prepared)
    return prepared


def compose_song_prompt(
    caption: str,
    vocal_style: str | None = None,
    music_style: str | None = None,
    *,
    language: str | None = None,
    lyrics: str = "",
    vocal_direction: str | None = None,
    use_voice_continuation: bool = False,
) -> str:
    """Combine caption, strict vocal mode, short pickup/articulation directives, and classical bhajan tags."""
    prompt = devanagari_to_hinglish((caption or "").strip())
    vocal_mode = normalize_vocal_mode(vocal_direction=vocal_direction, vocal_style=vocal_style, lyrics=lyrics)
    vocal = (vocal_style or "").strip()
    if vocal_mode in ("male", "female", "duet"):
        # Avoid literal user dropdown codes like 'duet'/'male' if duplicated later; rely on rich directive.
        if vocal.lower() in ("male", "female", "duet"):
            vocal = ""
    style = (music_style or "").strip()
    instrumental = (vocal_mode == "instrumental") or _is_instrumental_request(vocal_style, lyrics)
    hindi_or_sanatan = _is_hindi_or_sanatan_context(caption, lyrics, music_style, language)

    if style and style.lower() in prompt.lower():
        style = ""

    if not instrumental and vocal_mode in VOCAL_MODE_RULES:
        rule = VOCAL_MODE_RULES[vocal_mode]
        if rule["positive"].lower() not in prompt.lower():
            if vocal_mode == "male":
                prompt = f"{rule['positive']}. {prompt}" if prompt else f"{rule['positive']}."
            else:
                prompt = f"{prompt.rstrip('.')}. {rule['positive']}." if prompt else f"{rule['positive']}."
        if SHORT_INTRO_PICKUP_DIRECTIVE.lower() not in prompt.lower():
            prompt = f"{prompt.rstrip('.')}. {SHORT_INTRO_PICKUP_DIRECTIVE}."
        if hindi_or_sanatan and HINDI_ARTICULATION_DIRECTIVE.lower() not in prompt.lower():
            prompt = f"{prompt.rstrip('.')}. {HINDI_ARTICULATION_DIRECTIVE}."
    elif not instrumental:
        if SHORT_INTRO_PICKUP_DIRECTIVE.lower() not in prompt.lower():
            prompt = (
                f"{prompt.rstrip('.')}. {SHORT_INTRO_PICKUP_DIRECTIVE}."
                if prompt
                else f"{SHORT_INTRO_PICKUP_DIRECTIVE}."
            )
        if hindi_or_sanatan and HINDI_ARTICULATION_DIRECTIVE.lower() not in prompt.lower():
            prompt = f"{prompt.rstrip('.')}. {HINDI_ARTICULATION_DIRECTIVE}."

    if vocal and vocal.lower() not in prompt.lower():
        prompt = f"{prompt.rstrip('.')}. Vocal direction: {vocal}." if prompt else f"Vocal direction: {vocal}."
    if instrumental and "no vocals" not in prompt.lower():
        prompt = f"{prompt.rstrip('.')}. Purely instrumental, no vocals."

    if style and style.lower() not in prompt.lower():
        prompt = f"{prompt.rstrip('.')}. Style: {style}." if prompt else f"Style: {style}."

    if not instrumental:
        if hindi_or_sanatan and "ramcharitmanas chaupai kirtan" not in prompt.lower():
            prompt = f"{prompt.rstrip('.')}. {INDIAN_ACOUSTIC_BHAJAN_TAGS}."
        if vocal_mode in VOCAL_MODE_RULES:
            avoid = VOCAL_MODE_RULES[vocal_mode]["prompt_avoid"]
            if avoid.lower() not in prompt.lower():
                prompt = f"{prompt.rstrip('.')}. {avoid}."

    if use_voice_continuation and not instrumental and VOICE_CONTINUATION_PREFIX.lower() not in prompt.lower():
        prompt = f"{VOICE_CONTINUATION_PREFIX}, {prompt}" if prompt else VOICE_CONTINUATION_PREFIX
    return prompt


def _format_diffrhythm_lyrics(lyrics: str) -> str:
    cleaned = (lyrics or "").strip()
    if not cleaned:
        return "[start]\n[verse]\n[outro]"
    if re.search(r"\[start\]", cleaned, flags=re.IGNORECASE):
        return cleaned
    if re.search(r"\[(intro|verse|chorus|outro)", cleaned, flags=re.IGNORECASE):
        return f"[start]\n{cleaned}\n[outro]"
    return f"[start]\n[verse]\n{cleaned}\n[outro]"


def _space_supports_native_hindi(schema: dict[str, Any], language: str) -> bool:
    """Convert Devanagari to phonetic Roman Hindi for ACE-Step/DiffRhythm unless SONGS_NATIVE_HINDI_LYRICS=1."""
    if os.getenv("SONGS_NATIVE_HINDI_LYRICS", "").strip() == "1":
        lang = (language or "hi").strip().lower()
        if lang in ("hi", "sa", "hindi", "sanskrit"):
            return True
    return False


def resolve_space_audio_format(
    requested_format: str,
    supported_formats: list[str] | None = None,
) -> str:
    """Map requested audio format ('mp3', 'wav', 'flac') to a Space-supported format."""
    fmt = (requested_format or "mp3").strip().lower()
    supported = [item.lower() for item in (supported_formats or ["mp3", "flac"]) if item]
    if fmt in supported:
        return fmt
    if fmt == "wav":
        if "flac" in supported:
            return "flac"
        if "mp3" in supported:
            return "mp3"
    return supported[0] if supported else "mp3"


def resolve_space_vocal_language(
    language: str,
    supported_languages: list[str] | None = None,
) -> str:
    """Validate vocal language ('hi', 'sa', 'en', etc.) against the Space schema."""
    lang = (language or "hi").strip().lower()
    raw_supported = [str(item).strip() for item in (supported_languages or []) if str(item).strip()]
    if not raw_supported:
        return lang

    lower_map = {item.lower(): item for item in raw_supported}
    if lang in lower_map:
        return lower_map[lang]
    if lang == "hi" and "hindi" in lower_map:
        return lower_map["hindi"]
    if lang == "sa" and "sanskrit" in lower_map:
        return lower_map["sanskrit"]
    if lang == "sa" and "hi" in lower_map:
        return lower_map["hi"]
    if lang == "sa" and "hindi" in lower_map:
        return lower_map["hindi"]
    if lang == "en" and "english" in lower_map:
        return lower_map["english"]
    if "unknown" in lower_map:
        return lower_map["unknown"]
    return raw_supported[0]


def _split_oversized_line(line: str, max_chars: int) -> list[str]:
    if len(line) <= max_chars:
        return [line]
    words = line.split()
    pieces: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip() if current else word
        if len(candidate) <= max_chars:
            current = candidate
        else:
            if current:
                pieces.append(current)
            current = word
    if current:
        pieces.append(current)
    return pieces or [line[:max_chars]]


def split_lyrics_into_chunks(
    lyrics: str,
    duration_seconds: int | float,
    *,
    max_chunk_seconds: int = MAX_SINGLE_CHUNK_SECONDS,
    target_chunk_seconds: int = DEFAULT_CHUNK_TARGET_SECONDS,
    crossfade_seconds: float = CROSSFADE_SECONDS,
    max_lines_per_chunk: int = MAX_LINES_PER_CHUNK,
    max_chars_per_chunk: int = MAX_CHARS_PER_CHUNK,
) -> list[dict[str, Any]]:
    """Split >4-minute song requests at stanza boundaries into large continuous macro-sections."""
    total_duration = max(10.0, float(duration_seconds))
    cleaned_lyrics = (lyrics or "").strip()
    if total_duration <= max_chunk_seconds:
        return [{"part": 1, "total_parts": 1, "lyrics": cleaned_lyrics, "duration_seconds": total_duration}]

    effective_target = min(max_chunk_seconds, max(20, target_chunk_seconds))
    raw_lines = [ln.strip() for ln in cleaned_lyrics.splitlines() if ln.strip()]
    units: list[str] = []
    for ln in raw_lines:
        units.extend(_split_oversized_line(ln, max_chars_per_chunk))

    if _is_instrumental_request(None, cleaned_lyrics):
        num_chunks = max(2, math.ceil(total_duration / effective_target))
        raw_per_chunk = (total_duration + (num_chunks - 1) * crossfade_seconds) / num_chunks
        per_chunk_duration = round(min(float(max_chunk_seconds), max(15.0, raw_per_chunk)), 1)
        return [
            {
                "part": idx + 1,
                "total_parts": num_chunks,
                "lyrics": cleaned_lyrics or "[Instrumental]",
                "duration_seconds": per_chunk_duration,
            }
            for idx in range(num_chunks)
        ]

    # Build stanza/line groups while strictly keeping each group <= max_lines and <= max_chars.
    blocks = [
        blk.strip()
        for blk in re.split(
            r"\n\s*\n+|(?=\[(?:verse|chorus|bridge|mukhda|antara|chaupai|doha|intro|outro|stanza)[^\]]*\])",
            cleaned_lyrics,
            flags=re.IGNORECASE,
        )
        if blk and blk.strip()
    ]
    num_by_duration = max(2, math.ceil(total_duration / effective_target))
    num_by_lines = max(1, math.ceil(len(units) / max(1, max_lines_per_chunk)))
    num_by_chars = max(1, math.ceil(len(cleaned_lyrics) / max(1, max_chars_per_chunk)))
    desired_chunks = max(num_by_duration, num_by_lines, num_by_chars)

    # Prefer stanza boundaries when blocks already fit line/char budgets; otherwise pack line units.
    stanza_fits = (
        len(blocks) >= desired_chunks
        and all(
            len([ln for ln in blk.splitlines() if ln.strip()]) <= max_lines_per_chunk
            and len(blk) <= max_chars_per_chunk
            for blk in blocks
        )
    )
    items_to_pack = blocks if stanza_fits else units

    if not items_to_pack:
        items_to_pack = [cleaned_lyrics]

    if len(items_to_pack) < desired_chunks:
        buckets = [[cleaned_lyrics[:max_chars_per_chunk]] for _ in range(desired_chunks)]
    else:
        buckets: list[list[str]] = []
        current_bucket: list[str] = []
        current_lines = 0
        current_chars = 0
        total_lines = sum(max(1, len([ln for ln in blk.splitlines() if ln.strip()])) for blk in items_to_pack)
        total_chars = sum(len(blk) for blk in items_to_pack)
        target_chars = max(1, min(max_chars_per_chunk, total_chars // desired_chunks))
        target_lines = max(1, min(max_lines_per_chunk, total_lines // desired_chunks))

        for idx, item in enumerate(items_to_pack):
            item_lines = max(1, len([ln for ln in item.splitlines() if ln.strip()]))
            item_chars = len(item)
            would_exceed_hard = (
                current_bucket
                and (
                    current_lines + item_lines > max_lines_per_chunk
                    or current_chars + 1 + item_chars > max_chars_per_chunk
                )
            )
            remaining_items = len(items_to_pack) - idx
            remaining_buckets_needed = max(0, desired_chunks - len(buckets) - 1)
            can_flush = remaining_items >= remaining_buckets_needed and len(buckets) + 1 < desired_chunks
            reached_soft_target = (
                current_bucket
                and can_flush
                and (current_chars >= target_chars or current_lines >= target_lines)
            )
            if would_exceed_hard or reached_soft_target:
                buckets.append(current_bucket)
                current_bucket = [item]
                current_lines = item_lines
                current_chars = item_chars
            else:
                had_items = bool(current_bucket)
                current_bucket.append(item)
                current_lines += item_lines
                current_chars += item_chars + (1 if had_items else 0)
        if current_bucket:
            buckets.append(current_bucket)

    num_chunks = len(buckets)
    raw_per_chunk = (total_duration + (num_chunks - 1) * crossfade_seconds) / num_chunks
    per_chunk_duration = round(min(float(max_chunk_seconds), max(20.0, raw_per_chunk)), 1)

    return [
        {
            "part": idx + 1,
            "total_parts": num_chunks,
            "lyrics": "\n".join(bucket).strip() or cleaned_lyrics[:max_chars_per_chunk],
            "duration_seconds": per_chunk_duration,
        }
        for idx, bucket in enumerate(buckets)
    ]


def build_generation_args(
    api_info: dict[str, Any],
    *,
    caption: str,
    lyrics: str,
    duration_seconds: int | float,
    language: str = "hi",
    model: str = "acestep-v15-turbo",
    vocal_style: str | None = None,
    music_style: str | None = None,
    audio_format: str = "mp3",
    seed: int | None = None,
    vocal_direction: str | None = None,
    ref_audio: str | None = None,
    use_voice_continuation: bool | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    """Build positional arguments for the target Space generation endpoint from /gradio_api/info."""
    schema = parse_generation_schema(api_info, vocal_style=vocal_direction or vocal_style, lyrics=lyrics)
    vocal_mode = normalize_vocal_mode(vocal_direction=vocal_direction, vocal_style=vocal_style, lyrics=lyrics)
    ref_audio_url = resolve_ref_audio_url(ref_audio, vocal_mode=vocal_mode)
    continuation_enabled = bool(ref_audio_url) if use_voice_continuation is None else bool(use_voice_continuation and ref_audio_url)
    full_prompt = compose_song_prompt(
        caption,
        vocal_style=vocal_style,
        music_style=music_style,
        language=language,
        lyrics=lyrics,
        vocal_direction=vocal_direction,
        use_voice_continuation=continuation_enabled,
    )
    native_hindi = _space_supports_native_hindi(schema, language or "hi")
    clean_lyrics = prepare_bhajan_lyrics(
        lyrics,
        vocal_mode=vocal_mode,
        use_native_hindi=native_hindi,
    )

    chosen_model = (model or "").strip()
    if chosen_model not in schema["models"]:
        chosen_model = schema["default_model"]

    explicit_langs = schema.get("explicit_languages") or []
    lang_norm = (language or "hi").strip().lower()
    schema_ep = str(schema.get("api_name") or "")
    if explicit_langs:
        chosen_language = resolve_space_vocal_language(language or "hi", explicit_langs)
    elif lang_norm in ("hi", "hindi") and (native_hindi or schema_ep in ("/song", "/generation_wrapper")):
        chosen_language = "Hindi"
    elif lang_norm in ("sa", "sanskrit") and (native_hindi or schema_ep in ("/song", "/generation_wrapper")):
        chosen_language = "Sanskrit"
    else:
        chosen_language = resolve_space_vocal_language(language or "hi", schema["languages"])

    chosen_format = resolve_space_audio_format(audio_format, schema["audio_formats"])
    duration_value = float(duration_seconds)
    resolved_seed = int(seed) if seed is not None and int(seed) >= 0 else -1
    use_bhajan_negative = (
        vocal_mode in VOCAL_MODE_RULES
        or (
            not _is_instrumental_request(vocal_direction or vocal_style, lyrics)
            and _is_hindi_or_sanatan_context(caption, lyrics, music_style, language)
        )
    )
    negative_prompt = build_vocal_negative_tags(vocal_mode) if use_bhajan_negative else ""
    ref_audio_arg = _to_gradio_file_arg(ref_audio_url) if ref_audio_url else None

    args: list[Any] = []
    api_name = schema["api_name"]
    for param in schema["parameters"]:
        pname = (param.get("parameter_name") or "").strip()
        label = (param.get("label") or "").strip()
        pname_lower = pname.lower()
        label_lower = label.lower()
        py_type = ((param.get("python_type") or {}).get("type") or "").lower()
        component_lower = (param.get("component") or "").lower()
        enum_vals = _param_enum(param)
        value = _param_default_value(param)
        is_text_field = py_type in ("", "str") or component_lower in ("textbox", "textarea", "")
        is_negative_field = is_text_field and any(
            tok in pname_lower or tok in label_lower
            for tok in ("negative", "neg_prompt", "avoid", "exclude_style", "exclude")
        )
        is_ref_audio_field = (
            pname_lower in (
                "ref_audio",
                "audio_prompt",
                "prompt_audio",
                "reference_audio",
                "vocal_ref_audio",
                "audio2audio",
                "melody_audio",
                "src_audio",
                "source_audio",
                "reference",
            )
            or (
                (component_lower == "audio" or "filepath" in py_type)
                and any(
                    tok in label_lower or tok in pname_lower
                    for tok in (
                        "reference",
                        "ref_audio",
                        "ref audio",
                        "audio prompt",
                        "prompt audio",
                        "vocal reference",
                        "audio2audio",
                        "melody",
                    )
                )
            )
        )

        if is_negative_field and negative_prompt:
            value = negative_prompt
        elif is_ref_audio_field:
            value = ref_audio_arg
        elif api_name in ("/song", "/instrumental"):
            if pname in ("style", "prompt") or label == "Style":
                value = full_prompt[:512]
            elif pname == "lyrics" or label == "Lyrics":
                value = clean_lyrics[:4096]
            elif pname == "duration" or label.startswith("Length"):
                value = duration_value
            elif pname == "seed" or label == "Seed":
                value = resolved_seed
            elif pname == "meta_json":
                value = ""
            elif pname == "steps":
                value = 8
            elif pname == "guidance":
                value = 7
        elif api_name == "/infer_music":
            if pname == "lrc" or label == "Lyrics":
                value = _format_diffrhythm_lyrics(clean_lyrics)
            elif pname == "text_prompt" or label == "Text Prompt":
                value = full_prompt
            elif pname == "seed" or label == "Seed":
                value = max(0, resolved_seed) if resolved_seed >= 0 else 0
            elif pname == "randomize_seed" or label == "Randomize seed":
                value = resolved_seed < 0
            elif pname == "file_type" or label == "Output Format":
                value = chosen_format
            elif pname == "Music_Duration" or "Duration" in label:
                value = min(float(DIFFRHYTHM_MAX_SINGLE_CHUNK_SECONDS), max(10.0, duration_value))
            elif pname_lower in ("vocal_language", "language", "lang") or label_lower in ("vocal language", "language"):
                value = chosen_language
            elif pname == "audio_prompt":
                value = ref_audio_arg
        elif api_name == "/generate_audio":
            if pname == "text_prompt" or label == "Prompt":
                value = full_prompt
            elif pname == "audio_length_in_s" or "Audio length" in label:
                value = min(30.0, max(5.0, duration_value))
            elif pname == "play_steps_in_s":
                value = 1.5
            elif pname == "seed":
                value = ((resolved_seed % 10) + 1) if resolved_seed >= 0 else 5
        elif api_name == "/generate_music":
            if pname == "prompt" or label == "Music Description":
                value = full_prompt
            elif pname == "duration_seconds" or "Duration" in label:
                value = min(30.0, max(5.0, duration_value))
            elif pname == "use_gpu":
                value = True
            elif pname == "unconditional":
                value = False
        elif api_name == "/generate":
            if pname == "prompt" or label == "Style":
                value = full_prompt
            elif pname == "lyrics" or label == "Lyrics":
                value = clean_lyrics
            elif pname == "duration" or label.startswith("Length"):
                value = duration_value
            elif pname == "seed" or label == "Seed":
                value = resolved_seed
            elif pname_lower in ("vocal_language", "language", "lang") or label_lower in ("vocal language", "language"):
                value = chosen_language
        elif api_name == "/__call__":
            if pname == "audio_duration" or label == "Audio Duration":
                value = duration_value
            elif pname == "prompt" or label == "Tags":
                value = full_prompt
            elif pname == "lyrics" or label == "Lyrics":
                value = clean_lyrics
            elif pname_lower in ("vocal_language", "language", "lang") or label_lower in ("vocal language", "language"):
                value = chosen_language
            elif pname == "manual_seeds" and resolved_seed >= 0:
                value = str(resolved_seed)
        else:
            if pname == "selected_model" or label == "models":
                value = chosen_model
            elif pname == "generation_mode":
                value = "custom" if "custom" in enum_vals or not enum_vals else enum_vals[0]
            elif pname == "simple_query_input" or label == "Song Description":
                value = ""
            elif pname == "simple_vocal_language" or label == "Vocal Language (optional)":
                value = chosen_language
            elif label == "Prompt":
                value = full_prompt
            elif label == "Lyrics":
                value = clean_lyrics
            elif label_lower in ("vocal language", "language") or pname_lower in ("vocal_language", "language", "lang"):
                value = chosen_language
            elif label == "Audio Duration (seconds)" or pname == "param_15":
                value = duration_value
            elif label == "batch size" or pname == "param_16":
                value = 1
            elif label == "Audio Format" or pname == "param_30":
                value = chosen_format
            elif label == "Thinking":
                value = True
            elif label == "Random Seed":
                value = resolved_seed < 0
            elif label == "Seed":
                value = str(resolved_seed) if resolved_seed >= 0 else "-1"
            elif enum_vals == ["text2music", "repaint", "cover"]:
                value = "text2music"

        args.append(value)

    metadata = {
        "api_name": api_name,
        "model": chosen_model,
        "language": chosen_language,
        "audio_format": chosen_format,
        "prompt": full_prompt,
        "negative_prompt": negative_prompt,
        "vocal_mode": vocal_mode,
        "ref_audio": ref_audio_url,
        "native_hindi": native_hindi,
        "duration_seconds": duration_value,
    }
    return args, metadata


def create_gradio_client(
    space_id: str | None = None,
    hf_token: str | None = None,
    *,
    download_files: bool | str | None = None,
):
    """Instantiate gradio_client.Client, passing hf_token when HF_TOKEN is set."""
    from gradio_client import Client

    resolved_space = space_id or songs_space_id()
    token = hf_token_value(hf_token)
    sig_params = inspect.signature(Client.__init__).parameters
    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig_params.values())

    kwargs: dict[str, Any] = {}
    if "verbose" in sig_params or has_var_kw:
        kwargs["verbose"] = False
    if "max_workers" in sig_params:
        kwargs["max_workers"] = 4
    if download_files is not None and ("download_files" in sig_params or has_var_kw):
        kwargs["download_files"] = download_files

    if token:
        # gradio_client 1.x uses hf_token; gradio_client 2.x renamed it to token.
        if "hf_token" in sig_params:
            kwargs["hf_token"] = token
        elif "token" in sig_params:
            kwargs["token"] = token
        else:
            kwargs["hf_token"] = token

    return Client(resolved_space, **kwargs)


def _inspect_live_client_api_info(
    client: Any,
    fallback_api_info: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """Inspect a connected Gradio Client via view_api(return_format='dict') for exact parameter names."""
    view_fn = getattr(client, "view_api", None)
    if not callable(view_fn):
        return fallback_api_info

    try:
        viewed = view_fn(return_format="dict")
    except TypeError:
        try:
            viewed = view_fn()
        except Exception:
            return fallback_api_info
    except Exception:
        return fallback_api_info

    if not isinstance(viewed, dict):
        return fallback_api_info
    viewed_named = viewed.get("named_endpoints")
    if not isinstance(viewed_named, dict) or not viewed_named:
        return fallback_api_info

    has_valid_endpoint = any(
        isinstance(details, dict)
        and isinstance(details.get("parameters"), list)
        and any(isinstance(p, dict) and (p.get("parameter_name") or p.get("label")) for p in details["parameters"])
        for details in viewed_named.values()
    )
    if not has_valid_endpoint:
        return fallback_api_info

    if isinstance(fallback_api_info, dict):
        merged = dict(fallback_api_info)
        base_named = merged.get("named_endpoints")
        merged_named = dict(base_named) if isinstance(base_named, dict) else {}
        merged_named.update(viewed_named)
        merged["named_endpoints"] = merged_named
        return merged
    return viewed


def inspect_hf_space_endpoints(space_id: str | None = None, hf_token: str | None = None) -> dict[str, Any]:
    """Return formatted endpoint metadata from the ACE-Step Hugging Face Space /gradio_api/info."""
    info = fetch_gradio_api_info(space_id=space_id, hf_token=hf_token)
    endpoints = []
    for group_name in ("named_endpoints", "unnamed_endpoints"):
        group = info.get(group_name, {})
        if not isinstance(group, dict):
            continue
        for endpoint_name, details in group.items():
            if not isinstance(details, dict):
                continue
            params = []
            for parameter in details.get("parameters", []):
                if isinstance(parameter, dict):
                    params.append({
                        "label": parameter.get("label"),
                        "parameter_name": parameter.get("parameter_name"),
                        "component": parameter.get("component"),
                        "type": parameter.get("python_type"),
                        "example": parameter.get("example_input"),
                    })
            endpoints.append({
                "name": str(endpoint_name),
                "parameters": params,
                "returns": details.get("returns", []),
            })
    return {
        "provider": "Sanatan Multi-Engine Hugging Face ZeroGPU",
        "reachable": True,
        "endpoints": endpoints,
    }


def _probe_single_space(space_id: str, hf_token: str | None = None) -> tuple[bool, dict[str, Any] | None, str]:
    try:
        api_info = fetch_gradio_api_info(space_id=space_id, hf_token=hf_token, timeout=10.0)
        named = api_info.get("named_endpoints") if isinstance(api_info, dict) else None
        if isinstance(named, dict) and any(
            ep in named for ep in ("/synthesize_speech", "/generate_finetuned", "/generate_base")
        ):
            return True, {"api_name": "/synthesize_speech", "models": ["ai4bharat-indic"], "default_model": "ai4bharat-indic"}, ""
        schema = parse_generation_schema(api_info)
        return True, schema, ""
    except urllib.error.HTTPError as exc:
        return False, None, f"HTTP {exc.code}"
    except (urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError) as exc:
        return False, None, type(exc).__name__


def get_hf_songs_status(space_id: str | None = None, hf_token: str | None = None) -> dict[str, Any]:
    """Check availability across all verified music engines, custom ACESTEP_SPACES, and local zero-quota synth."""
    if importlib.util.find_spec("gradio_client") is None:
        local_cfg = ENGINE_DEFINITIONS["local-bhajan-synth"]
        return {
            "configured": True,
            "reachable": True,
            "provider": LOCAL_BHAJAN_PROVIDER_NAME,
            "models": ["local-bhajan-synth"],
            "engines": [
                {
                    "id": local_cfg["id"],
                    "label": local_cfg["label"],
                    "reachable": True,
                    "supports_vocals": True,
                }
            ],
            "default_model": "local-bhajan-synth",
            "message": "gradio_client unavailable; Unlimited Offline Bhajan Engine ready.",
        }

    tokens = hf_tokens_list(hf_token)
    override = (
        os.getenv("ACESTEP_SPACES", "").strip()
        or os.getenv("ACESTEP_SPACE_ID", "").strip()
        or os.getenv("HF_SONGS_SPACE", "").strip()
    )

    if space_id or override:
        candidates = songs_space_candidates(space_id)
        for candidate in candidates:
            ok, schema, err = _probe_single_space(candidate, hf_token=tokens[0] if tokens else None)
            if ok and schema:
                return {
                    "configured": True,
                    "reachable": True,
                    "provider": HF_PROVIDER_NAME,
                    "space_id": candidate,
                    "models": schema["models"],
                    "engines": [
                        {
                            "id": "acestep-v15",
                            "label": f"Custom Space ({candidate})",
                            "reachable": True,
                            "supports_vocals": True,
                        },
                        {
                            "id": "local-bhajan-synth",
                            "label": ENGINE_DEFINITIONS["local-bhajan-synth"]["label"],
                            "reachable": True,
                            "supports_vocals": True,
                        },
                    ],
                    "default_model": schema["default_model"],
                    "ffmpeg_ready": bool(_find_ffmpeg_exe()),
                    "token_count": len(tokens),
                    "message": f"Configured Space {candidate} is reachable.",
                }
        return {
            "configured": True,
            "reachable": True,
            "provider": LOCAL_BHAJAN_PROVIDER_NAME,
            "models": ["local-bhajan-synth"],
            "engines": [
                {
                    "id": "local-bhajan-synth",
                    "label": ENGINE_DEFINITIONS["local-bhajan-synth"]["label"],
                    "reachable": True,
                    "supports_vocals": True,
                }
            ],
            "default_model": "local-bhajan-synth",
            "message": f"Configured Space {candidates[0] if candidates else 'HF'} unreachable; Unlimited Offline Bhajan Engine ready.",
        }

    # Probe primary space of each remote engine concurrently (local engine has no Space).
    remote_engines = {eid: cfg for eid, cfg in ENGINE_DEFINITIONS.items() if cfg.get("spaces")}
    engine_results: dict[str, tuple[bool, str]] = {}
    if remote_engines:
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(remote_engines)) as pool:
            futures = {
                pool.submit(_probe_single_space, cfg["spaces"][0], tokens[0] if tokens else None): engine_id
                for engine_id, cfg in remote_engines.items()
            }
            for future, engine_id in futures.items():
                try:
                    ok, _, err = future.result(timeout=12.0)
                    engine_results[engine_id] = (ok, err)
                except Exception as exc:
                    engine_results[engine_id] = (False, type(exc).__name__)

    engines_payload = []
    any_remote_reachable = False
    for engine_id, cfg in ENGINE_DEFINITIONS.items():
        if not cfg.get("spaces"):
            engines_payload.append({
                "id": engine_id,
                "label": cfg["label"],
                "reachable": True,
                "supports_vocals": cfg["supports_vocals"],
            })
            continue
        reachable, _ = engine_results.get(engine_id, (False, ""))
        if not reachable:
            # Check secondary Space for this engine if primary failed.
            for alt_space in cfg["spaces"][1:]:
                alt_ok, _, _ = _probe_single_space(alt_space, tokens[0] if tokens else None)
                if alt_ok:
                    reachable = True
                    break
        if reachable:
            any_remote_reachable = True
        engines_payload.append({
            "id": engine_id,
            "label": cfg["label"],
            "reachable": reachable,
            "supports_vocals": cfg["supports_vocals"],
        })

    auth_note = f" {len(tokens)} HF token(s) active." if tokens else " Public ZeroGPU queue."
    return {
        "configured": True,
        "reachable": True,
        "provider": HF_PROVIDER_NAME,
        "space_id": DEFAULT_HF_SONGS_SPACE,
        "models": list(ENGINE_DEFINITIONS.keys()),
        "engines": engines_payload,
        "default_model": "acestep-v15" if any_remote_reachable else "local-bhajan-synth",
        "ffmpeg_ready": bool(_find_ffmpeg_exe()),
        "token_count": len(tokens),
        "message": (
            f"Multi-engine Hugging Face Spaces ready with zero-quota offline fallback.{auth_note}"
            if any_remote_reachable
            else "Hugging Face Spaces temporarily unreachable; Unlimited Offline Bhajan Engine active."
        ),
    }


def _find_ffmpeg_exe() -> str | None:
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg  # type: ignore

        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        if bundled and Path(bundled).is_file():
            return bundled
    except Exception:
        pass
    return None


def _download_hls_playlist_audio(m3u8_url: str, output_dir: Path, hf_token: str | None = None) -> str:
    """Download an HLS .m3u8 stream's .aac segments into a local audio file."""
    headers = {"User-Agent": "Sanatan-Studio/1.0"}
    token = hf_token_value(hf_token)
    if token:
        headers["Authorization"] = f"Bearer {token}"

    req = urllib.request.Request(m3u8_url, headers=headers)
    with urllib.request.urlopen(req, timeout=30.0) as resp:
        playlist_text = resp.read().decode("utf-8", errors="replace")

    base_dir = m3u8_url.rsplit("/", 1)[0]
    segments = [line.strip() for line in playlist_text.splitlines() if line.strip() and not line.startswith("#")]
    if not segments:
        raise ValueError("HLS playlist contained no audio segments.")

    aac_path = output_dir / f"hls-{uuid4().hex}.aac"
    with aac_path.open("wb") as out_fp:
        for seg in segments:
            seg_url = seg if seg.startswith(("http://", "https://")) else f"{base_dir}/{seg}"
            seg_req = urllib.request.Request(seg_url, headers=headers)
            with urllib.request.urlopen(seg_req, timeout=30.0) as seg_resp:
                out_fp.write(seg_resp.read())

    if aac_path.stat().st_size == 0:
        raise ValueError("Downloaded HLS audio stream was empty.")

    ffmpeg_exe = _find_ffmpeg_exe()
    if ffmpeg_exe:
        wav_path = output_dir / f"hls-{uuid4().hex}.wav"
        proc = subprocess.run(
            [ffmpeg_exe, "-y", "-i", str(aac_path), "-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2", str(wav_path)],
            capture_output=True,
            text=True,
            timeout=120,
        )
        if proc.returncode == 0 and wav_path.is_file() and wav_path.stat().st_size > 0:
            return str(wav_path)
    return str(aac_path)


def _normalize_pcm_to_stereo_int16_array(
    frames: bytes,
    *,
    src_rate: int,
    src_channels: int,
    src_width: int,
    dst_rate: int,
) -> array:
    """Normalize raw WAV frames into compact little-endian int16 interleaved stereo array('h') (low RAM, Python 3.14 safe)."""
    if src_width not in (1, 2, 4):
        raise ValueError(f"Unsupported WAV sample width: {src_width}")
    frame_size = src_width * src_channels
    total_frames = len(frames) // frame_size
    if total_frames == 0:
        return array("h")

    stereo = array("h")
    if src_width == 2:
        raw_i16 = array("h")
        raw_i16.frombytes(frames[: total_frames * frame_size])
        if sys.byteorder != "little":
            raw_i16.byteswap()
        if src_channels == 2:
            stereo = raw_i16
        elif src_channels == 1:
            stereo = array("h", (0,)) * (total_frames * 2)
            stereo[0::2] = raw_i16
            stereo[1::2] = raw_i16
        else:
            stereo = array("h", (0,)) * (total_frames * 2)
            stereo[0::2] = raw_i16[0::src_channels]
            stereo[1::2] = raw_i16[1::src_channels]
    else:
        for idx in range(total_frames):
            offset = idx * frame_size
            if src_width == 1:
                left = (frames[offset] - 128) * 256
                right = (frames[offset + 1] - 128) * 256 if src_channels >= 2 else left
            else:
                left = struct.unpack_from("<i", frames, offset)[0] >> 16
                right = (struct.unpack_from("<i", frames, offset + 4)[0] >> 16) if src_channels >= 2 else left
            stereo.append(left)
            stereo.append(right)

    if src_rate == dst_rate or not stereo:
        return stereo

    in_frames = len(stereo) // 2
    out_frames = max(1, int(round(in_frames * dst_rate / src_rate)))
    resampled = array("h", (0,)) * (out_frames * 2)
    max_src = in_frames - 1
    for i in range(out_frames):
        src_pos = i * max_src / max(1, out_frames - 1) if out_frames > 1 else 0.0
        lo = int(src_pos)
        hi = min(max_src, lo + 1)
        frac = src_pos - lo
        l0, r0 = stereo[lo * 2], stereo[lo * 2 + 1]
        l1, r1 = stereo[hi * 2], stereo[hi * 2 + 1]
        resampled[i * 2] = int(l0 + (l1 - l0) * frac)
        resampled[i * 2 + 1] = int(r0 + (r1 - r0) * frac)
    return resampled


def _trim_silence_stereo_array(samples: array, threshold: int = 184) -> array:
    """Strip leading and trailing near-silent frames in-place over compact stereo int16 array('h')."""
    n_frames = len(samples) // 2
    if n_frames == 0:
        return samples
    start = 0
    end = n_frames - 1
    while start < n_frames and abs(samples[start * 2]) <= threshold and abs(samples[start * 2 + 1]) <= threshold:
        start += 1
    if start >= n_frames:
        return samples
    while end > start and abs(samples[end * 2]) <= threshold and abs(samples[end * 2 + 1]) <= threshold:
        end -= 1
    return samples[start * 2 : (end + 1) * 2]


def _write_stereo_array_le(out_wf: wave.Wave_write, samples: array) -> None:
    if not samples:
        return
    if sys.byteorder != "little":
        copy_arr = array("h", samples)
        copy_arr.byteswap()
        out_wf.writeframes(copy_arr.tobytes())
    else:
        out_wf.writeframes(samples.tobytes())


def _stitch_wav_chunks_pure_python(
    chunk_paths: list[Path],
    output_path: Path,
    crossfade_seconds: float = CROSSFADE_SECONDS,
) -> Path:
    """Trim silence and stream-stitch WAV chunks with linear crossfade using compact array('h') buffers."""
    if not chunk_paths:
        raise ValueError("No WAV chunks provided for stitching.")

    target_rate = 44100
    fade_frames = 0
    tail_buf = array("h")
    total_merged_frames = 0
    stream_block_samples = 32768  # 16384 stereo frames (~64 KB per write)

    with wave.open(str(output_path), "wb") as out_wf:
        for idx, path in enumerate(chunk_paths):
            with wave.open(str(path), "rb") as wf:
                rate = wf.getframerate()
                channels = wf.getnchannels()
                width = wf.getsampwidth()
                raw = wf.readframes(wf.getnframes())
            if idx == 0:
                if rate >= 8000:
                    target_rate = rate
                out_wf.setnchannels(2)
                out_wf.setsampwidth(2)
                out_wf.setframerate(target_rate)
                fade_frames = max(0, int(target_rate * crossfade_seconds))

            cur = _trim_silence_stereo_array(
                _normalize_pcm_to_stereo_int16_array(
                    raw,
                    src_rate=rate,
                    src_channels=channels,
                    src_width=width,
                    dst_rate=target_rate,
                )
            )
            del raw
            cur_frames = len(cur) // 2
            if cur_frames == 0:
                continue

            if total_merged_frames == 0:
                tail_buf = cur
                total_merged_frames = cur_frames
                if len(tail_buf) > fade_frames * 2 and fade_frames > 0:
                    flush_end = len(tail_buf) - fade_frames * 2
                    for off in range(0, flush_end, stream_block_samples):
                        _write_stereo_array_le(out_wf, tail_buf[off : min(flush_end, off + stream_block_samples)])
                    tail_buf = tail_buf[flush_end:]
                continue

            overlap = min(fade_frames, total_merged_frames // 3, cur_frames // 3, len(tail_buf) // 2)
            if overlap > 0:
                pre_end = len(tail_buf) - overlap * 2
                if pre_end > 0:
                    _write_stereo_array_le(out_wf, tail_buf[:pre_end])
                blended = array("h", (0,)) * (overlap * 2)
                for i in range(overlap):
                    w_next = (i + 1) / (overlap + 1)
                    w_prev = 1.0 - w_next
                    t_idx = pre_end + i * 2
                    c_idx = i * 2
                    blended[c_idx] = max(-32768, min(32767, int(tail_buf[t_idx] * w_prev + cur[c_idx] * w_next)))
                    blended[c_idx + 1] = max(-32768, min(32767, int(tail_buf[t_idx + 1] * w_prev + cur[c_idx + 1] * w_next)))
                tail_buf = blended + cur[overlap * 2 :]
                total_merged_frames += cur_frames - overlap
            else:
                _write_stereo_array_le(out_wf, tail_buf)
                tail_buf = cur
                total_merged_frames += cur_frames

            if fade_frames > 0 and len(tail_buf) > fade_frames * 2:
                flush_end = len(tail_buf) - fade_frames * 2
                for off in range(0, flush_end, stream_block_samples):
                    _write_stereo_array_le(out_wf, tail_buf[off : min(flush_end, off + stream_block_samples)])
                tail_buf = tail_buf[flush_end:]

        for off in range(0, len(tail_buf), stream_block_samples):
            _write_stereo_array_le(out_wf, tail_buf[off : off + stream_block_samples])

    return output_path


_SILENCE_REMOVE_FILTER = (
    "silenceremove=start_periods=1:start_duration=0.1:start_threshold=-45dB:"
    "stop_periods=1:stop_duration=0.2:stop_threshold=-45dB"
)


def _ffmpeg_codec_args(target_format: str) -> list[str]:
    fmt = (target_format or "mp3").strip().lower()
    if fmt == "mp3":
        return ["-acodec", "libmp3lame", "-q:a", "2"]
    if fmt == "flac":
        return ["-acodec", "flac"]
    return ["-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2"]


def _stitch_with_ffmpeg(
    ffmpeg_exe: str,
    chunk_paths: list[Path],
    output_path: Path,
    *,
    target_format: str,
    crossfade_seconds: float = CROSSFADE_SECONDS,
) -> bool:
    cmd = [ffmpeg_exe, "-y"]
    for p in chunk_paths:
        cmd.extend(["-i", str(p)])

    if len(chunk_paths) == 1:
        filter_args = ["-af", f"{_SILENCE_REMOVE_FILTER},{STUDIO_MASTER_FILTER}"]
    else:
        filters: list[str] = [f"[{idx}:a]{_SILENCE_REMOVE_FILTER}[s{idx}]" for idx in range(len(chunk_paths))]
        prev = "[s0]"
        for idx in range(1, len(chunk_paths)):
            out_label = f"[a{idx}]" if idx < len(chunk_paths) - 1 else "[stitched]"
            filters.append(f"{prev}[s{idx}]acrossfade=d={crossfade_seconds:.2f}:c1=tri:c2=tri{out_label}")
            prev = out_label
        filters.append(f"[stitched]{STUDIO_MASTER_FILTER}[aout]")
        filter_args = ["-filter_complex", ";".join(filters), "-map", "[aout]"]

    codec_args = _ffmpeg_codec_args(target_format)
    proc = subprocess.run(cmd + filter_args + codec_args + [str(output_path)], capture_output=True, text=True, timeout=240)
    return proc.returncode == 0 and output_path.is_file() and output_path.stat().st_size > 0


def apply_studio_mastering(
    input_path: Path,
    *,
    output_dir: Path | None = None,
    target_format: str | None = None,
) -> Path:
    """Apply the lightweight ffmpeg warm studio mastering chain, falling back safely if unavailable."""
    ffmpeg_exe = _find_ffmpeg_exe()
    if not ffmpeg_exe or not input_path.is_file() or input_path.stat().st_size == 0:
        return input_path

    raw_fmt = (target_format or input_path.suffix.lstrip(".") or "mp3").strip().lower()
    fmt = raw_fmt if raw_fmt in ("mp3", "wav", "flac") else "mp3"
    dest_dir = output_dir or input_path.parent
    out_path = dest_dir / f"mastered-{uuid4().hex}.{fmt}"
    cmd = [
        ffmpeg_exe,
        "-y",
        "-i",
        str(input_path),
        "-af",
        STUDIO_MASTER_FILTER,
        *_ffmpeg_codec_args(fmt),
        str(out_path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
        if proc.returncode == 0 and out_path.is_file() and out_path.stat().st_size > 0:
            return out_path
    except Exception:
        pass
    return input_path


def stitch_audio_chunks(
    chunk_paths: list[Path],
    *,
    output_dir: Path,
    target_format: str = "mp3",
    crossfade_seconds: float = CROSSFADE_SECONDS,
) -> Path:
    """Stitch one or more audio chunks with silence trimming, crossfade, and studio mastering."""
    if not chunk_paths:
        raise ValueError("No generated audio chunks to stitch.")

    fmt = (target_format or "mp3").strip().lower()
    if fmt not in ("mp3", "wav", "flac"):
        fmt = "wav"

    ffmpeg_exe = _find_ffmpeg_exe()
    if len(chunk_paths) == 1:
        single = chunk_paths[0]
        if not ffmpeg_exe:
            return single
        out_single = output_dir / f"stitched-{uuid4().hex}.{fmt}"
        if _stitch_with_ffmpeg(ffmpeg_exe, [single], out_single, target_format=fmt, crossfade_seconds=0.0):
            return out_single
        return single

    if ffmpeg_exe:
        out_ff = output_dir / f"stitched-{uuid4().hex}.{fmt}"
        if _stitch_with_ffmpeg(ffmpeg_exe, chunk_paths, out_ff, target_format=fmt, crossfade_seconds=crossfade_seconds):
            return out_ff

    # Pure-Python WAV crossfade fallback (requires WAV chunks; convert or validate).
    if all(detect_audio_media_type(p, fallback_format=p.suffix.lstrip(".")) == "audio/wav" for p in chunk_paths):
        out_wav = output_dir / f"stitched-{uuid4().hex}.wav"
        return _stitch_wav_chunks_pure_python(chunk_paths, out_wav, crossfade_seconds=crossfade_seconds)

    raise RuntimeError("Audio stitching requires ffmpeg to crossfade non-WAV audio formats.")


def _close_client_safely(client: Any) -> None:
    if client is None:
        return
    try:
        if hasattr(client, "close"):
            client.close()
    except Exception:
        pass
    try:
        executor = getattr(client, "executor", None)
        if executor is not None and hasattr(executor, "shutdown"):
            executor.shutdown(wait=False)
    except Exception:
        pass


def _cleanup_song_job_record(record: dict[str, Any]) -> None:
    _close_client_safely(record.get("client"))
    work_dir = record.get("work_dir")
    if work_dir:
        shutil.rmtree(str(work_dir), ignore_errors=True)
    # Clean temporary uncached output files that are not stored in persistent songs_cache/.
    audio_path = record.get("audio_path")
    if audio_path and not record.get("cached"):
        try:
            p = Path(str(audio_path))
            if songs_cache_dir() not in p.parents:
                p.unlink(missing_ok=True)
        except OSError:
            pass


def _prune_old_jobs_locked(now: float) -> None:
    expired = [
        jid for jid, record in _SONGS_JOBS.items()
        if (now - float(record.get("updated_at", record.get("created_at", now)))) > _JOB_TTL_SECONDS
    ]
    for jid in expired:
        record = _SONGS_JOBS.pop(jid, None)
        if record:
            _cleanup_song_job_record(record)

    if len(_SONGS_JOBS) > _MAX_TRACKED_JOBS:
        ordered = sorted(
            _SONGS_JOBS.items(),
            key=lambda item: float(item[1].get("created_at", 0.0)),
        )
        for jid, _ in ordered[: len(_SONGS_JOBS) - _MAX_TRACKED_JOBS]:
            record = _SONGS_JOBS.pop(jid, None)
            if record:
                _cleanup_song_job_record(record)


def _ordered_indexed_tokens(
    tokens: list[str],
    *,
    start_token_index: int = 0,
) -> list[tuple[int, str | None]]:
    if not tokens:
        return [(0, None)]
    pairs = list(enumerate(tokens))
    safe_start = max(0, min(start_token_index, len(pairs)))
    if safe_start > 0:
        rotated = pairs[safe_start:] + pairs[:safe_start]
    else:
        rotated = pairs
    fresh = [item for item in rotated if not _is_token_in_cooldown(item[1])]
    cooled = [item for item in rotated if _is_token_in_cooldown(item[1])]
    return fresh + cooled


def _submit_on_candidate_list(
    candidates: list[str],
    *,
    start_index: int = 0,
    start_token_index: int = 0,
    request_params: dict[str, Any],
    hf_token: str | None = None,
    exclude_pairs: set[tuple[int, int]] | None = None,
) -> dict[str, Any]:
    """Submit a generation job to the first working (Space, token) from candidate Spaces."""
    space_limit = _effective_space_attempt_limit(candidates)
    capped_candidates = list(candidates)[:space_limit]
    tokens = hf_tokens_list(hf_token)
    token_count = len(tokens)
    last_exc: Exception | None = None
    tried = exclude_pairs or set()

    for idx in range(start_index, len(capped_candidates)):
        candidate = capped_candidates[idx]
        tok_start = start_token_index if idx == start_index else 0
        ordered_tokens = _ordered_indexed_tokens(tokens, start_token_index=tok_start)
        for tok_idx, tok in ordered_tokens:
            if (idx, tok_idx) in tried:
                continue
            client = None
            try:
                raw_api_info = fetch_gradio_api_info(space_id=candidate, hf_token=tok, timeout=20.0)
                pre_schema = parse_generation_schema(
                    raw_api_info,
                    vocal_style=request_params.get("vocal_direction") or request_params.get("vocal_style"),
                    lyrics=request_params.get("lyrics", ""),
                )
                already_initialized = is_space_already_initialized(space_id=candidate, hf_token=tok)
                use_download = False if pre_schema["api_name"] == "/generate_audio" else None

                client = create_gradio_client(space_id=candidate, hf_token=tok, download_files=use_download)
                api_info = _inspect_live_client_api_info(client, raw_api_info) or raw_api_info
                args, metadata = build_generation_args(api_info, **request_params)
                api_name = metadata["api_name"]
                init_status = ""
                if not already_initialized:
                    try:
                        init_status = initialize_hf_space_service(client, api_info, model=metadata["model"]) or ""
                    except Exception as exc:
                        init_status = str(exc).strip()[:300]
                gradio_job = client.submit(*args, api_name=api_name)
                _record_token_event(tok, ok=True, space_id=candidate)

                queue_position = None
                try:
                    queue_position = getattr(gradio_job.status(), "rank", None)
                except Exception:
                    pass

                return {
                    "candidate_index": idx,
                    "token_index": tok_idx,
                    "token_count": token_count,
                    "token_label": _token_label(tok_idx if token_count else None, token_count),
                    "space_id": candidate,
                    "client": client,
                    "gradio_job": gradio_job,
                    "api_info": api_info,
                    "api_name": api_name,
                    "generation_args": args,
                    "metadata": metadata,
                    "init_status": init_status,
                    "queue_position": queue_position,
                    "hf_token_used": tok or "",
                }
            except Exception as exc:
                _close_client_safely(client)
                last_exc = exc
                err_str = str(exc)
                if _is_quota_or_rate_limit_error(err_str):
                    _record_token_event(tok, quota_error=err_str, space_id=candidate)
                    continue
                break

    if last_exc is not None:
        raise last_exc
    raise RuntimeError("No remaining Hugging Face Spaces or tokens available for failover.")


def _resolve_chunk_output_to_file(
    result: Any,
    *,
    api_name: str,
    hf_token: str | None,
    work_dir: Path,
) -> tuple[Path | None, str]:
    """Resolve a Gradio job result into a local audio Path (handling HLS .m3u8 streams)."""
    if api_name == "/generate_audio":
        first = result[0] if isinstance(result, (list, tuple)) and result else result
        if isinstance(first, dict) and isinstance(first.get("url"), str) and ".m3u8" in first["url"]:
            local_path = _download_hls_playlist_audio(first["url"], work_dir, hf_token=hf_token)
            return Path(local_path), ""

    audio_path, status_text = extract_generated_audio_path(result)
    if audio_path:
        return Path(audio_path), status_text
    return None, status_text


def _execute_single_chunk_with_failover(
    *,
    candidates: list[str],
    request_params: dict[str, Any],
    hf_token: str | None,
    work_dir: Path,
    on_progress: Any = None,
) -> tuple[Path, str, str]:
    """Generate one audio chunk sequentially, rotating tokens across candidate Spaces on error."""
    space_limit = _effective_space_attempt_limit(candidates)
    capped_candidates = list(candidates)[:space_limit]
    tokens = hf_tokens_list(hf_token)
    token_count = len(tokens)
    last_error = "No working music Space could complete this chunk."

    for candidate in capped_candidates:
        for tok_idx, tok in _ordered_indexed_tokens(tokens):
            token_label = _token_label(tok_idx if token_count else None, token_count)
            client = None
            try:
                if on_progress:
                    try:
                        on_progress(candidate, None, token_label, tok_idx, token_count)
                    except TypeError:
                        on_progress(candidate, None)

                raw_api_info = fetch_gradio_api_info(space_id=candidate, hf_token=tok, timeout=20.0)
                pre_schema = parse_generation_schema(
                    raw_api_info,
                    vocal_style=request_params.get("vocal_direction") or request_params.get("vocal_style"),
                    lyrics=request_params.get("lyrics", ""),
                )
                already_initialized = is_space_already_initialized(space_id=candidate, hf_token=tok)
                use_download = False if pre_schema["api_name"] == "/generate_audio" else None

                client = create_gradio_client(space_id=candidate, hf_token=tok, download_files=use_download)
                api_info = _inspect_live_client_api_info(client, raw_api_info) or raw_api_info
                args, metadata = build_generation_args(api_info, **request_params)
                api_name = metadata["api_name"]
                if not already_initialized:
                    try:
                        initialize_hf_space_service(client, api_info, model=metadata["model"])
                    except Exception:
                        pass

                retried_init = False
                while True:
                    gradio_job = client.submit(*args, api_name=api_name)
                    while not gradio_job.done():
                        if on_progress:
                            try:
                                qpos = getattr(gradio_job.status(), "rank", None)
                                try:
                                    on_progress(candidate, qpos, token_label, tok_idx, token_count)
                                except TypeError:
                                    on_progress(candidate, qpos)
                            except Exception:
                                pass
                        time.sleep(1.5)

                    result = gradio_job.result(timeout=0)
                    chunk_path, status_text = _resolve_chunk_output_to_file(
                        result, api_name=api_name, hf_token=tok, work_dir=work_dir
                    )
                    if chunk_path is not None:
                        _record_token_event(tok, ok=True, space_id=candidate)
                        return chunk_path, candidate, metadata["model"]

                    err_msg = status_text or f"{candidate} returned no audio output."
                    if not retried_init and is_uninitialized_model_error(err_msg) and parse_init_schema(api_info):
                        retried_init = True
                        initialize_hf_space_service(client, api_info, model=metadata["model"])
                        continue
                    raise RuntimeError(err_msg)
            except Exception as exc:
                last_error = format_hf_job_error(exc, has_token=bool(tok))
                if _is_quota_or_rate_limit_error(last_error):
                    _record_token_event(tok, quota_error=last_error, space_id=candidate)
                    continue
                break
            finally:
                _close_client_safely(client)

    raise RuntimeError(last_error)


def _should_apply_seed_vc(
    request_params: dict[str, Any] | None,
    *,
    engine: str | None = None,
    vocal_mode: str | None = None,
) -> bool:
    if not isinstance(request_params, dict):
        return False
    resolved_mode = (vocal_mode or request_params.get("vocal_direction") or "").strip().lower()
    if resolved_mode == "instrumental":
        return False
    if (engine or "").strip().lower() == "musicgen-instrumental":
        return False
    return bool(request_params.get("use_voice_continuation")) and bool(request_params.get("ref_audio"))


def _complete_job_with_local_bhajan_synth(
    *,
    job_id: str,
    caption: str,
    lyrics: str,
    vocal_mode: str,
    duration_seconds: float,
    audio_format: str,
    cache_key: str | None = None,
    fallback_used: bool = True,
    output_dir: Path | None = None,
) -> dict[str, Any]:
    """Synthesize a devotional bhajan track locally and mark the tracked job succeeded."""
    out_path = generate_local_bhajan_track(
        lyrics=lyrics,
        caption=caption,
        vocal_mode=vocal_mode,
        duration_seconds=duration_seconds,
        target_format=audio_format,
        output_dir=output_dir,
    )
    actual_fmt = out_path.suffix.lstrip(".").lower() or audio_format or "mp3"
    if cache_key:
        out_path = _store_cached_song_entry(
            cache_key,
            audio_path=out_path,
            engine="local-bhajan-synth",
            space_id="local-bhajan-synth",
            model="local-bhajan-synth",
            audio_format=actual_fmt,
            duration_seconds=duration_seconds,
        )

    audio_url = "/api/songs/audio?" + urlencode({"job_id": job_id})
    now = time.time()
    progress_msg = (
        "HF ZeroGPU limit/timeout reached; completed with Unlimited Offline Bhajan Engine."
        if fallback_used
        else "Completed with Unlimited Offline Bhajan Engine (No Quota)."
    )
    with _JOBS_LOCK:
        _prune_old_jobs_locked(now)
        existing = _SONGS_JOBS.get(job_id) or {}
        record = {
            **existing,
            "job_id": job_id,
            "multichunk": False,
            "gradio_job": None,
            "client": None,
            "engine": "local-bhajan-synth",
            "space_id": "local-bhajan-synth",
            "model": "local-bhajan-synth",
            "audio_format": actual_fmt,
            "duration_seconds": float(duration_seconds),
            "current_part": 1,
            "total_parts": existing.get("total_parts", 1),
            "token_index": None,
            "token_count": 0,
            "active_token": "[Local Zero-Quota Synth]",
            "queue_position": None,
            "created_at": existing.get("created_at", now),
            "updated_at": now,
            "status": "succeeded",
            "error": "",
            "audio_path": str(out_path),
            "audio_url": audio_url,
            "fallback_used": fallback_used,
            "cached": False,
            "progress_message": progress_msg,
        }
        _SONGS_JOBS[job_id] = record
        return _job_response_dict(record)


def _run_multichunk_job_worker(
    job_id: str,
    *,
    chunks: list[dict[str, Any]],
    base_request_params: dict[str, Any],
    candidates: list[str],
    seed: int,
    target_format: str,
    hf_token: str | None,
    vocal_mode: str = "male",
    auto_vocal_guide: bool = False,
    cache_key: str | None = None,
    engine: str = "acestep-v15",
    total_duration_seconds: float = 0.0,
) -> None:
    """Background worker that generates multi-part chunks sequentially and crossfade-stitches them."""
    work_dir = Path(tempfile.mkdtemp(prefix=f"sanatan-song-{job_id}-"))
    chunk_files: list[Path] = []
    total_parts = len(chunks)
    last_space = candidates[0] if candidates else DEFAULT_HF_SONGS_SPACE
    last_model = base_request_params.get("model", "acestep-v15-turbo")
    use_seed_vc = _should_apply_seed_vc(base_request_params, engine=engine, vocal_mode=vocal_mode)

    try:
        for chunk in chunks:
            part_num = int(chunk["part"])
            with _JOBS_LOCK:
                record = _SONGS_JOBS.get(job_id)
                if record is None:
                    return
                record["status"] = "running"
                record["current_part"] = part_num
                record["total_parts"] = total_parts
                record["progress_message"] = f"Generating part {part_num} of {total_parts}..."
                record["updated_at"] = time.time()

            chunk_ref = base_request_params.get("ref_audio")
            if auto_vocal_guide:
                chunk_guide = synthesize_hindi_vocal_guide(
                    chunk["lyrics"],
                    vocal_mode=vocal_mode,
                    output_dir=work_dir,
                )
                if chunk_guide is not None:
                    chunk_ref = str(chunk_guide)

            chunk_params = {
                **base_request_params,
                "lyrics": chunk["lyrics"],
                "duration_seconds": chunk["duration_seconds"],
                "seed": seed,
                "ref_audio": chunk_ref,
            }

            def _update_part_progress(
                active_space: str,
                queue_pos: int | None,
                token_label: str = "",
                tok_idx: int = 0,
                tok_count: int = 0,
            ) -> None:
                with _JOBS_LOCK:
                    rec = _SONGS_JOBS.get(job_id)
                    if rec is not None:
                        rec["space_id"] = active_space
                        rec["queue_position"] = queue_pos
                        if tok_count > 0:
                            rec["token_index"] = tok_idx + 1
                            rec["token_count"] = tok_count
                            rec["active_token"] = token_label
                        prefix = f"{token_label} " if token_label else ""
                        rec["progress_message"] = f"{prefix}Generating part {part_num} of {total_parts} ({active_space})..."
                        rec["updated_at"] = time.time()

            chunk_path, used_space, used_model = _execute_single_chunk_with_failover(
                candidates=candidates[: _effective_space_attempt_limit(candidates)],
                request_params=chunk_params,
                hf_token=hf_token,
                work_dir=work_dir,
                on_progress=_update_part_progress,
            )
            if use_seed_vc:
                with _JOBS_LOCK:
                    rec = _SONGS_JOBS.get(job_id)
                    if rec is not None:
                        rec["progress_message"] = f"Converting part {part_num} of {total_parts} singer voice with Seed-VC..."
                        rec["updated_at"] = time.time()
                converted_chunk = apply_seed_vc_voice_conversion(
                    chunk_path,
                    target_ref_audio=str(base_request_params["ref_audio"]),
                    output_dir=work_dir,
                    hf_token=hf_token,
                )
                if converted_chunk is not None:
                    chunk_path = converted_chunk
            chunk_files.append(chunk_path)
            last_space = used_space
            last_model = used_model

        with _JOBS_LOCK:
            record = _SONGS_JOBS.get(job_id)
            if record is not None:
                record["progress_message"] = f"Stitching {total_parts} parts with smooth crossfade..."
                record["queue_position"] = None
                record["updated_at"] = time.time()

        final_path = stitch_audio_chunks(
            chunk_files,
            output_dir=work_dir,
            target_format=target_format,
            crossfade_seconds=CROSSFADE_SECONDS,
        )
        if cache_key:
            final_path = _store_cached_song_entry(
                cache_key,
                audio_path=final_path,
                engine=engine,
                space_id=last_space,
                model=last_model,
                audio_format=target_format,
                duration_seconds=total_duration_seconds or sum(float(c["duration_seconds"]) for c in chunks),
            )
        audio_url = "/api/songs/audio?" + urlencode({"job_id": job_id})
        with _JOBS_LOCK:
            record = _SONGS_JOBS.get(job_id)
            if record is not None:
                record["status"] = "succeeded"
                record["audio_path"] = str(final_path)
                record["audio_url"] = audio_url
                record["space_id"] = last_space
                record["model"] = last_model
                record["progress_message"] = f"Completed all {total_parts} parts."
                record["error"] = ""
                record["updated_at"] = time.time()
    except Exception as exc:
        err_msg = format_hf_job_error(exc, has_token=bool(hf_tokens_list(hf_token)))
        if _is_local_fallback_trigger_error(err_msg):
            try:
                _complete_job_with_local_bhajan_synth(
                    job_id=job_id,
                    caption=str(base_request_params.get("caption") or ""),
                    lyrics=str(base_request_params.get("lyrics") or ""),
                    vocal_mode=vocal_mode,
                    duration_seconds=total_duration_seconds or sum(float(c["duration_seconds"]) for c in chunks),
                    audio_format=target_format,
                    cache_key=cache_key,
                    fallback_used=True,
                    output_dir=work_dir,
                )
                return
            except Exception:
                pass
        with _JOBS_LOCK:
            record = _SONGS_JOBS.get(job_id)
            if record is not None:
                record["status"] = "failed"
                record["error"] = err_msg[:500]
                record["progress_message"] = "Generation failed."
                record["updated_at"] = time.time()


def resolve_locked_seed(
    seed: int | None,
    *,
    caption: str = "",
    vocal_style: str | None = None,
    music_style: str | None = None,
    language: str = "hi",
) -> int:
    """Return an explicit non-negative seed or a deterministic locked seed for singer continuity."""
    if seed is not None and int(seed) >= 0:
        return int(seed)
    seed_basis = "|".join([
        (caption or "").strip().lower(),
        (vocal_style or "").strip().lower(),
        (music_style or "").strip().lower(),
        (language or "hi").strip().lower(),
    ])
    digest = hashlib.sha256(seed_basis.encode("utf-8")).digest()
    val = int.from_bytes(digest[:4], "big") & 0x7FFFFFFF
    return val or 108108


def _should_use_native_hindi_pipeline(
    *,
    engine: str,
    language: str,
    lyrics: str,
    vocal_mode: str,
    explicit_voice_clone_selected: bool,
    explicit_ref_disabled: bool,
) -> bool:
    """Use Native-Hindi-First Lead Vocal (IndicF5 -> Indic-Parler-TTS -> edge-tts) + Instrumental pipeline."""
    if vocal_mode == "instrumental" or _is_instrumental_request(vocal_mode, lyrics):
        return False
    if engine in ("musicgen-instrumental", "local-bhajan-synth"):
        return False
    if engine == "ai4bharat-indic":
        return True
    if explicit_ref_disabled and engine != "native-hindi-ai":
        return False
    lang_low = (language or "").strip().lower()
    is_hindi_or_deva = lang_low in ("hi", "hindi", "sa", "sanskrit") or bool(_DEVANAGARI_RE.search(lyrics or ""))
    if not is_hindi_or_deva:
        return False
    if engine == "native-hindi-ai":
        return True
    return bool(explicit_voice_clone_selected)


def _run_native_hindi_pipeline_worker(
    job_id: str,
    *,
    lead_vocal_path: Path,
    lead_vocal_duration: float,
    caption: str,
    lyrics: str,
    music_style: str | None,
    requested_duration: float,
    target_format: str,
    model: str,
    seed: int,
    ref_audio: str | None,
    hf_token: str | None,
    space_id: str | None,
    cache_key: str | None = None,
    engine: str = "acestep-v15",
    vocal_mode: str = "male",
    vocal_style: str | None = None,
) -> None:
    """Run ACE-Step Vowel Guide -> F0 Singing Melody Transfer -> Seed-VC -> Mix & Outro Trim."""
    work_dir = lead_vocal_path.parent
    work_dir.mkdir(parents=True, exist_ok=True)
    vocal_path = lead_vocal_path

    try:
        if not _verify_non_silent_vocal_file(vocal_path):
            raise RuntimeError("Generated Hindi vocal track was silent or empty; refusing to return instrumental-only audio.")

        exact_vocal_dur = _measure_audio_duration_seconds(
            vocal_path,
            fallback_lyrics=lyrics,
            opening_offset=NATIVE_HINDI_OPENING_SILENCE_SEC,
        )
        inst_duration = max(15.0, min(600.0, max(float(requested_duration or 0.0), float(lead_vocal_duration or 0.0), exact_vocal_dur + 2.0)))

        inst_candidates = songs_space_candidates(space_id, engine="acestep-v15")
        inst_candidates = inst_candidates[: _effective_space_attempt_limit(inst_candidates)]
        used_space = inst_candidates[0] if inst_candidates else "local-bhajan-synth"
        guide_vocal_stem: Path | None = None
        inst_path: Path | None = None

        # Step 1: When singing melody transfer is ready (numpy+ffmpeg or optional pyworld), generate ACE-Step vowel guide & bed
        melody_ready = _melody_transfer_available()
        if melody_ready and inst_candidates:
            with _JOBS_LOCK:
                rec = _SONGS_JOBS.get(job_id)
                if rec is not None:
                    rec["status"] = "running"
                    rec["progress_message"] = "Generating ACE-Step singing melody guide & temple accompaniment..."
                    rec["updated_at"] = time.time()
            guide_vocal_stem, inst_path = generate_vowel_humming_guide_and_bed(
                candidates=inst_candidates,
                caption=caption,
                vocal_style=vocal_style,
                music_style=music_style,
                vocal_mode=vocal_mode,
                model=model,
                duration_seconds=inst_duration,
                seed=seed,
                hf_token=hf_token,
                work_dir=work_dir,
            )

        # Step 2: Transfer continuous singing F0 melody (AI guide or Hindustani Raag Bhupali/Yaman) via numpy+ffmpeg (or optional pyworld)
        if melody_ready:
            with _JOBS_LOCK:
                rec = _SONGS_JOBS.get(job_id)
                if rec is not None:
                    rec["status"] = "running"
                    rec["progress_message"] = "Transferring continuous Hindustani raag F0 singing melody..."
                    rec["updated_at"] = time.time()
            vocal_path = apply_world_singing_pitch_transfer(
                vocal_path,
                guide_vocal_path=guide_vocal_stem,
                output_dir=work_dir,
                vocal_mode=vocal_mode,
                caption=caption,
            )

        # Step 3: Optional Seed-VC saved voice preset timbre transfer (isolate_stems=False)
        if ref_audio:
            with _JOBS_LOCK:
                rec = _SONGS_JOBS.get(job_id)
                if rec is None:
                    return
                rec["status"] = "running"
                rec["progress_message"] = "Converting Hindi vocal timbre with Seed-VC (preserving pronunciation)..."
                rec["updated_at"] = time.time()
            converted_vocal = apply_seed_vc_voice_conversion(
                vocal_path,
                target_ref_audio=str(ref_audio),
                output_dir=work_dir,
                hf_token=hf_token,
                diffusion_steps=25,
                f0_condition=True,
                auto_f0_adjust=True,
                pitch_shift=0,
                isolate_stems=False,
            )
            if _verify_non_silent_vocal_file(converted_vocal):
                vocal_path = converted_vocal  # Keep verified non-silent Seed-VC vocal; else fall back

        if not _verify_non_silent_vocal_file(vocal_path):
            raise RuntimeError("Generated Hindi vocal track was silent or empty; refusing to return instrumental-only audio.")

        exact_vocal_dur = _measure_audio_duration_seconds(
            vocal_path,
            fallback_lyrics=lyrics,
            opening_offset=NATIVE_HINDI_OPENING_SILENCE_SEC,
        )
        inst_duration = max(15.0, min(600.0, max(float(requested_duration or 0.0), float(lead_vocal_duration or 0.0), exact_vocal_dur + 2.0)))

        if (inst_path is None or not inst_path.is_file() or inst_path.stat().st_size == 0) and inst_candidates:
            with _JOBS_LOCK:
                rec = _SONGS_JOBS.get(job_id)
                if rec is None:
                    return
                rec["status"] = "running"
                rec["duration_seconds"] = inst_duration
                rec["progress_message"] = "Generating strictly instrumental Indian bhajan accompaniment..."
                rec["updated_at"] = time.time()

            inst_prompt = compose_instrumental_accompaniment_prompt(caption, music_style)
            inst_request = {
                "caption": inst_prompt,
                "lyrics": INSTRUMENTAL_ACCOMPANIMENT_LYRICS,
                "duration_seconds": min(float(MAX_SINGLE_CHUNK_SECONDS), inst_duration),
                "language": "en",
                "model": model,
                "vocal_style": "Instrumental only",
                "vocal_direction": "instrumental",
                "music_style": music_style,
                "audio_format": "wav",
                "seed": seed,
                "ref_audio": None,
                "use_voice_continuation": False,
            }
            try:
                inst_path, used_space, _ = _execute_single_chunk_with_failover(
                    candidates=inst_candidates,
                    request_params=inst_request,
                    hf_token=hf_token,
                    work_dir=work_dir,
                )
            except Exception:
                inst_path = None

        if inst_path is None or not inst_path.is_file() or inst_path.stat().st_size == 0:
            used_space = "local-bhajan-synth"
            inst_path = _synthesize_local_tanpura_harmonium_kaharwa_wav(
                work_dir / f"native-hindi-inst-{uuid4().hex}.wav",
                duration_seconds=inst_duration,
                caption=caption,
            )

        with _JOBS_LOCK:
            rec = _SONGS_JOBS.get(job_id)
            if rec is None:
                return
            rec["progress_message"] = "Mixing Seed-VC Hindi vocal (+2.5dB, 3kHz boost) over instrumental..."
            rec["updated_at"] = time.time()

        mixed_path = mix_vocal_over_instrumental(
            vocal_path,
            inst_path,
            output_dir=work_dir,
            target_format=target_format,
            vocal_duration_seconds=exact_vocal_dur,
        )
        final_path = mixed_path if (mixed_path is not None and mixed_path.is_file() and mixed_path.stat().st_size > 0) else vocal_path
        final_duration = round(exact_vocal_dur + 3.5, 2) if mixed_path is not None else exact_vocal_dur
        if cache_key:
            final_path = _store_cached_song_entry(
                cache_key,
                audio_path=final_path,
                engine=engine,
                space_id=used_space,
                model=model,
                audio_format=target_format,
                duration_seconds=final_duration,
            )

        audio_url = "/api/songs/audio?" + urlencode({"job_id": job_id})
        with _JOBS_LOCK:
            rec = _SONGS_JOBS.get(job_id)
            if rec is not None:
                rec["status"] = "succeeded"
                rec["audio_path"] = str(final_path)
                rec["audio_url"] = audio_url
                rec["space_id"] = used_space
                rec["duration_seconds"] = final_duration
                rec["progress_message"] = "Completed Native Hindi vocal + AI instrumental track."
                rec["error"] = ""
                rec["updated_at"] = time.time()
    except Exception as exc:
        err_msg = format_hf_job_error(exc, has_token=bool(hf_tokens_list(hf_token)))
        with _JOBS_LOCK:
            rec = _SONGS_JOBS.get(job_id)
            if rec is not None:
                rec["status"] = "failed"
                rec["error"] = err_msg[:500]
                rec["progress_message"] = "Native Hindi vocal pipeline failed."
                rec["updated_at"] = time.time()


def submit_hf_song_job(
    *,
    caption: str,
    lyrics: str,
    duration_seconds: int | float | str | None = "auto",
    language: str = "hi",
    model: str = "acestep-v15-turbo",
    engine: str | None = None,
    vocal_style: str | None = None,
    music_style: str | None = None,
    audio_format: str = "mp3",
    seed: int | None = None,
    space_id: str | None = None,
    hf_token: str | None = None,
    vocal_direction: str | None = None,
    ref_audio: str | None = None,
    async_submit: bool = False,
) -> dict[str, Any]:
    """Submit a song generation job (auto lyrics-fit duration, Hindi guide ref_audio, single-pass or macro-sections)."""
    resolved_engine = resolve_engine_id(engine or model)
    raw_candidates = songs_space_candidates(space_id, engine=resolved_engine)
    candidates = raw_candidates[: _effective_space_attempt_limit(raw_candidates)]
    enforced_language = (language or "hi").strip() or "hi"
    cleaned_input_lyrics = strip_descriptive_bracket_instructions(lyrics)
    vocal_mode = normalize_vocal_mode(vocal_direction=vocal_direction, vocal_style=vocal_style, lyrics=cleaned_input_lyrics)
    resolved_duration = resolve_target_duration_seconds(duration_seconds, cleaned_input_lyrics)
    fixed_seed = resolve_locked_seed(
        seed,
        caption=caption,
        vocal_style=vocal_direction or vocal_style,
        music_style=music_style,
        language=enforced_language,
    )
    engine_cfg = ENGINE_DEFINITIONS[resolved_engine]
    max_chunk_sec = int(engine_cfg.get("max_chunk_seconds", MAX_SINGLE_CHUNK_SECONDS))
    if not engine_cfg["supports_vocals"] and not _is_instrumental_request(vocal_direction or vocal_style, cleaned_input_lyrics):
        # Respect instrumental-only engines cleanly even if lyrics were left filled.
        vocal_style = vocal_style or "Instrumental only"

    source_lyrics = apply_duet_section_tags(cleaned_input_lyrics) if vocal_mode == "duet" else cleaned_input_lyrics
    chunks = split_lyrics_into_chunks(
        source_lyrics,
        resolved_duration,
        max_chunk_seconds=max_chunk_sec,
        target_chunk_seconds=min(DEFAULT_CHUNK_TARGET_SECONDS, max_chunk_sec),
    )

    explicit_ref_disabled = (ref_audio or "").strip().lower() in ("none", "off", "disable", "disabled")
    resolved_ref = resolve_ref_audio_url(ref_audio, vocal_mode=vocal_mode)
    explicit_voice_clone_selected = bool(resolved_ref)

    canonical_prompt = compose_song_prompt(
        caption,
        vocal_style=vocal_style,
        music_style=music_style,
        language=enforced_language,
        lyrics=source_lyrics,
        vocal_direction=vocal_direction,
        use_voice_continuation=explicit_voice_clone_selected,
    )
    cache_key = build_song_cache_key(
        prompt=canonical_prompt,
        lyrics=prepare_bhajan_lyrics(source_lyrics, vocal_mode=vocal_mode, use_native_hindi=False),
        voice_preset=(resolved_ref or ref_audio or vocal_mode),
        vocal_mode=vocal_mode,
        duration_seconds=resolved_duration,
        engine=resolved_engine,
        audio_format=audio_format,
        language=enforced_language,
        seed=fixed_seed,
    )
    cached_entry = _get_cached_song_entry(cache_key)
    if cached_entry is not None:
        job_id = f"hf-{uuid4().hex}"
        now = time.time()
        audio_url = "/api/songs/audio?" + urlencode({"job_id": job_id})
        with _JOBS_LOCK:
            _prune_old_jobs_locked(now)
            _SONGS_JOBS[job_id] = {
                "job_id": job_id,
                "multichunk": False,
                "gradio_job": None,
                "client": None,
                "engine": resolved_engine,
                "space_id": cached_entry.get("space_id") or (candidates[0] if candidates else DEFAULT_HF_SONGS_SPACE),
                "candidate_spaces": candidates,
                "candidate_index": 0,
                "token_index": None,
                "token_count": 0,
                "active_token": "[Local Cache]",
                "model": cached_entry.get("model") or engine_cfg["default_model"],
                "audio_format": cached_entry.get("audio_format") or audio_format,
                "duration_seconds": float(resolved_duration),
                "current_part": 1,
                "total_parts": len(chunks),
                "progress_message": "Loaded from local song cache (0 HF tokens used).",
                "queue_position": None,
                "created_at": now,
                "updated_at": now,
                "status": "succeeded",
                "error": "",
                "audio_path": cached_entry["audio_path"],
                "audio_url": audio_url,
                "cached": True,
            }
        return {
            "job_id": job_id,
            "status": "succeeded",
            "queue_position": None,
            "current_part": 1,
            "total_parts": len(chunks),
            "progress_message": "Loaded from local song cache (0 HF tokens used).",
            "active_token": "[Local Cache]",
            "token_index": None,
            "token_count": 0,
            "duration_seconds": float(resolved_duration),
            "vocal_guide_generated": False,
            "audio_url": audio_url,
            "cached": True,
            "engine": resolved_engine,
            "provider": HF_PROVIDER_NAME,
        }

    def _finish_song_submission(preset_job_id: str | None = None) -> dict[str, Any]:
        nonlocal resolved_ref, vocal_style
        if resolved_engine == "local-bhajan-synth" or not candidates:
            job_id_local = preset_job_id or f"hf-{uuid4().hex}"
            local_resp = _complete_job_with_local_bhajan_synth(
                job_id=job_id_local,
                caption=caption,
                lyrics=source_lyrics,
                vocal_mode=vocal_mode,
                duration_seconds=resolved_duration,
                audio_format=audio_format,
                cache_key=cache_key,
                fallback_used=(resolved_engine != "local-bhajan-synth"),
            )
            local_resp["vocal_guide_generated"] = False
            local_resp["provider"] = LOCAL_BHAJAN_PROVIDER_NAME
            return local_resp

        if _should_use_native_hindi_pipeline(
            engine=resolved_engine,
            language=enforced_language,
            lyrics=source_lyrics,
            vocal_mode=vocal_mode,
            explicit_voice_clone_selected=explicit_voice_clone_selected,
            explicit_ref_disabled=explicit_ref_disabled,
        ):
            pipeline_dir = Path(tempfile.mkdtemp(prefix="sanatan-native-hindi-"))
            lead_res = synthesize_hindi_lead_vocal_track(
                source_lyrics,
                vocal_mode=vocal_mode,
                output_dir=pipeline_dir,
                opening_silence_sec=NATIVE_HINDI_OPENING_SILENCE_SEC,
                ref_audio=resolved_ref if not explicit_ref_disabled else None,
                hf_token=hf_token,
            )
            if lead_res is not None:
                lead_vocal_path, vocal_dur = lead_res
                job_id_nat = preset_job_id or f"hf-{uuid4().hex}"
                now_nat = time.time()
                all_tokens = hf_tokens_list(hf_token)
                tok_label = _token_label(0 if all_tokens else None, len(all_tokens))
                with _JOBS_LOCK:
                    _prune_old_jobs_locked(now_nat)
                    _SONGS_JOBS[job_id_nat] = {
                        "job_id": job_id_nat,
                        "multichunk": False,
                        "native_hindi_pipeline": True,
                        "work_dir": str(pipeline_dir),
                        "gradio_job": None,
                        "client": None,
                        "engine": resolved_engine,
                        "space_id": candidates[0] if candidates else DEFAULT_HF_SONGS_SPACE,
                        "candidate_spaces": candidates,
                        "candidate_index": 0,
                        "token_index": 1 if all_tokens else None,
                        "token_count": len(all_tokens),
                        "active_token": tok_label,
                        "model": engine_cfg["default_model"],
                        "audio_format": audio_format,
                        "duration_seconds": float(max(resolved_duration, vocal_dur)),
                        "current_part": 1,
                        "total_parts": 1,
                        "progress_message": "Generated pure Hindi lead vocal; preparing Seed-VC & AI instrumental...",
                        "queue_position": None,
                        "created_at": now_nat,
                        "updated_at": now_nat,
                        "status": "queued",
                        "error": "",
                        "audio_path": None,
                        "audio_url": None,
                        "cache_key": cache_key,
                        "cached": False,
                    }
                worker = threading.Thread(
                    target=_run_native_hindi_pipeline_worker,
                    args=(job_id_nat,),
                    kwargs={
                        "lead_vocal_path": lead_vocal_path,
                        "lead_vocal_duration": vocal_dur,
                        "caption": caption,
                        "lyrics": source_lyrics,
                        "music_style": music_style,
                        "requested_duration": float(resolved_duration),
                        "target_format": audio_format,
                        "model": model,
                        "seed": fixed_seed,
                        "ref_audio": resolved_ref,
                        "hf_token": hf_token,
                        "space_id": space_id,
                        "cache_key": cache_key,
                        "engine": resolved_engine,
                        "vocal_mode": vocal_mode,
                        "vocal_style": vocal_style,
                    },
                    daemon=True,
                )
                worker.start()
                return {
                    "job_id": job_id_nat,
                    "status": "queued",
                    "queue_position": None,
                    "current_part": 1,
                    "total_parts": 1,
                    "progress_message": "Generated pure Hindi lead vocal; preparing Seed-VC & AI instrumental...",
                    "active_token": tok_label,
                    "token_index": 1 if all_tokens else None,
                    "token_count": len(all_tokens),
                    "duration_seconds": float(max(resolved_duration, vocal_dur)),
                    "vocal_guide_generated": True,
                    "native_hindi_pipeline": True,
                    "engine": resolved_engine,
                    "provider": HF_PROVIDER_NAME,
                }
            shutil.rmtree(pipeline_dir, ignore_errors=True)
            if resolved_engine in ("ai4bharat-indic", "native-hindi-ai") and strip_descriptive_bracket_instructions(source_lyrics):
                raise RuntimeError("Lead Hindi vocal generation returned empty or silent audio; refusing to render instrumental-only output.")

        should_synthesize_guide = (
            resolved_ref is None
            and not explicit_ref_disabled
            and engine_cfg["supports_vocals"]
            and vocal_mode != "instrumental"
            and _is_hindi_or_sanatan_context(caption, source_lyrics, music_style, enforced_language)
        )
        guide_used = False
        if should_synthesize_guide and len(chunks) == 1:
            guide_path = synthesize_hindi_vocal_guide(source_lyrics, vocal_mode=vocal_mode)
            if guide_path is not None:
                resolved_ref = str(guide_path)
                guide_used = True

        request_params = {
            "caption": caption,
            "lyrics": source_lyrics,
            "duration_seconds": resolved_duration,
            "language": enforced_language,
            "model": model,
            "vocal_style": vocal_style,
            "vocal_direction": vocal_direction,
            "music_style": music_style,
            "audio_format": audio_format,
            "seed": fixed_seed,
            "ref_audio": resolved_ref,
            "use_voice_continuation": explicit_voice_clone_selected,
        }

        if len(chunks) > 1:
            job_id_mc = preset_job_id or f"hf-{uuid4().hex}"
            now_mc = time.time()
            all_tokens = hf_tokens_list(hf_token)
            first_token_label = _token_label(0 if all_tokens else None, len(all_tokens))
            with _JOBS_LOCK:
                _prune_old_jobs_locked(now_mc)
                _SONGS_JOBS[job_id_mc] = {
                    "job_id": job_id_mc,
                    "multichunk": True,
                    "gradio_job": None,
                    "client": None,
                    "engine": resolved_engine,
                    "space_id": candidates[0],
                    "candidate_spaces": candidates,
                    "candidate_index": 0,
                    "request_params": request_params,
                    "explicit_hf_token": hf_token,
                    "hf_token": hf_token_value(hf_token),
                    "token_index": 1 if all_tokens else None,
                    "token_count": len(all_tokens),
                    "active_token": first_token_label,
                    "model": engine_cfg["default_model"],
                    "audio_format": audio_format,
                    "duration_seconds": float(resolved_duration),
                    "current_part": 1,
                    "total_parts": len(chunks),
                    "progress_message": f"{first_token_label} Starting part 1 of {len(chunks)}...",
                    "queue_position": None,
                    "created_at": now_mc,
                    "updated_at": now_mc,
                    "status": "queued",
                    "error": "",
                    "audio_path": None,
                    "audio_url": None,
                    "cache_key": cache_key,
                    "cached": False,
                }

            worker = threading.Thread(
                target=_run_multichunk_job_worker,
                args=(job_id_mc,),
                kwargs={
                    "chunks": chunks,
                    "base_request_params": request_params,
                    "candidates": candidates,
                    "seed": fixed_seed,
                    "target_format": audio_format,
                    "hf_token": hf_token,
                    "vocal_mode": vocal_mode,
                    "auto_vocal_guide": should_synthesize_guide,
                    "cache_key": cache_key,
                    "engine": resolved_engine,
                    "total_duration_seconds": float(resolved_duration),
                },
                daemon=True,
            )
            worker.start()
            return {
                "job_id": job_id_mc,
                "status": "queued",
                "queue_position": None,
                "current_part": 1,
                "total_parts": len(chunks),
                "progress_message": f"{first_token_label} Starting part 1 of {len(chunks)}...",
                "active_token": first_token_label,
                "token_index": 1 if all_tokens else None,
                "token_count": len(all_tokens),
                "duration_seconds": float(resolved_duration),
                "vocal_guide_generated": should_synthesize_guide,
                "engine": resolved_engine,
                "provider": HF_PROVIDER_NAME,
            }

        single_params = {
            **request_params,
            "lyrics": chunks[0]["lyrics"],
            "duration_seconds": chunks[0]["duration_seconds"],
        }
        try:
            submission = _submit_on_candidate_list(
                candidates,
                start_index=0,
                start_token_index=0,
                request_params=single_params,
                hf_token=hf_token,
            )
        except Exception as exc:
            err_msg = format_hf_job_error(exc, has_token=bool(hf_tokens_list(hf_token)))
            if _is_local_fallback_trigger_error(err_msg):
                job_id_fb = preset_job_id or f"hf-{uuid4().hex}"
                local_resp = _complete_job_with_local_bhajan_synth(
                    job_id=job_id_fb,
                    caption=caption,
                    lyrics=source_lyrics,
                    vocal_mode=vocal_mode,
                    duration_seconds=resolved_duration,
                    audio_format=audio_format,
                    cache_key=cache_key,
                    fallback_used=True,
                )
                local_resp["vocal_guide_generated"] = False
                local_resp["provider"] = LOCAL_BHAJAN_PROVIDER_NAME
                return local_resp
            raise
        metadata = submission["metadata"]
        token_label = submission["token_label"]
        token_count = int(submission.get("token_count") or 0)
        token_idx = int(submission.get("token_index") or 0)

        job_id_single = preset_job_id or f"hf-{uuid4().hex}"
        now_single = time.time()
        with _JOBS_LOCK:
            _prune_old_jobs_locked(now_single)
            _SONGS_JOBS[job_id_single] = {
                "job_id": job_id_single,
                "multichunk": False,
                "gradio_job": submission["gradio_job"],
                "client": submission["client"],
                "engine": resolved_engine,
                "space_id": submission["space_id"],
                "candidate_spaces": candidates,
                "candidate_index": submission["candidate_index"],
                "token_index": (token_idx + 1) if token_count else None,
                "token_zero_index": token_idx,
                "token_count": token_count,
                "active_token": token_label,
                "tried_pairs": {(int(submission["candidate_index"]), token_idx)},
                "request_params": single_params,
                "vocal_mode": vocal_mode,
                "explicit_hf_token": hf_token,
                "hf_token": submission.get("hf_token_used") or hf_token_value(hf_token),
                "api_info": submission["api_info"],
                "api_name": submission["api_name"],
                "generation_args": submission["generation_args"],
                "init_status": submission["init_status"],
                "retried_init": False,
                "model": metadata["model"],
                "audio_format": metadata["audio_format"],
                "duration_seconds": metadata["duration_seconds"],
                "current_part": 1,
                "total_parts": 1,
                "progress_message": f"{token_label} Generating on {submission['space_id']}...",
                "queue_position": submission["queue_position"],
                "created_at": now_single,
                "updated_at": now_single,
                "status": "queued",
                "error": "",
                "audio_path": None,
                "audio_url": None,
                "cache_key": cache_key,
                "cached": False,
            }

        return {
            "job_id": job_id_single,
            "status": "queued",
            "queue_position": submission["queue_position"],
            "current_part": 1,
            "total_parts": 1,
            "progress_message": f"{token_label} Generating on {submission['space_id']}...",
            "active_token": token_label,
            "token_index": (token_idx + 1) if token_count else None,
            "token_count": token_count,
            "duration_seconds": float(resolved_duration),
            "vocal_guide_generated": guide_used,
            "engine": resolved_engine,
            "provider": HF_PROVIDER_NAME,
        }

    if not async_submit:
        return _finish_song_submission()

    job_id = f"hf-{uuid4().hex}"
    now = time.time()
    all_tokens = hf_tokens_list(hf_token)
    tok_label = _token_label(0 if all_tokens else None, len(all_tokens))
    with _JOBS_LOCK:
        _prune_old_jobs_locked(now)
        _SONGS_JOBS[job_id] = {
            "job_id": job_id,
            "multichunk": False,
            "gradio_job": None,
            "client": None,
            "engine": resolved_engine,
            "space_id": candidates[0] if candidates else DEFAULT_HF_SONGS_SPACE,
            "candidate_spaces": candidates,
            "candidate_index": 0,
            "token_index": 1 if all_tokens else None,
            "token_count": len(all_tokens),
            "active_token": tok_label,
            "model": engine_cfg["default_model"],
            "audio_format": audio_format,
            "duration_seconds": float(resolved_duration),
            "current_part": 1,
            "total_parts": len(chunks),
            "progress_message": "Queued song generation in background worker...",
            "queue_position": None,
            "created_at": now,
            "updated_at": now,
            "status": "queued",
            "error": "",
            "audio_path": None,
            "audio_url": None,
            "cache_key": cache_key,
            "cached": False,
        }

    def _async_submit_worker() -> None:
        try:
            _finish_song_submission(preset_job_id=job_id)
        except Exception as exc:
            err_msg = format_hf_job_error(exc, has_token=bool(hf_tokens_list(hf_token)))
            with _JOBS_LOCK:
                rec = _SONGS_JOBS.get(job_id)
                if rec is not None:
                    rec["status"] = "failed"
                    rec["error"] = err_msg[:500]
                    rec["progress_message"] = "Song submission failed."
                    rec["updated_at"] = time.time()

    threading.Thread(target=_async_submit_worker, daemon=True).start()
    return {
        "job_id": job_id,
        "status": "queued",
        "queue_position": None,
        "current_part": 1,
        "total_parts": len(chunks),
        "progress_message": "Queued song generation in background worker...",
        "active_token": tok_label,
        "token_index": 1 if all_tokens else None,
        "token_count": len(all_tokens),
        "duration_seconds": float(resolved_duration),
        "vocal_guide_generated": False,
        "engine": resolved_engine,
        "provider": HF_PROVIDER_NAME,
    }


def _extract_filepath_from_item(item: Any) -> str | None:
    if isinstance(item, Path):
        return str(item)
    if isinstance(item, str) and item.strip():
        return item.strip()
    if isinstance(item, dict):
        for key in ("path", "name", "url"):
            val = item.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
    return None


def extract_generated_audio_path(result: Any) -> tuple[str | None, str]:
    """Extract the first generated audio filepath and any status text from Gradio output."""
    if isinstance(result, (str, Path, dict)):
        path = _extract_filepath_from_item(result)
        return (path if path and Path(path).is_file() and Path(path).stat().st_size > 0 else None), ""

    if not isinstance(result, (list, tuple)):
        return None, ""

    status_text = ""
    if len(result) > 10 and isinstance(result[10], str) and result[10].strip():
        status_text = result[10].strip()
    elif len(result) > 9 and isinstance(result[9], str) and result[9].strip():
        status_text = result[9].strip()

    candidates: list[Any] = []
    candidates.extend(result[:8])
    if len(result) > 8 and isinstance(result[8], (list, tuple)):
        candidates.extend(result[8])

    for candidate in candidates:
        path = _extract_filepath_from_item(candidate)
        if path and Path(path).is_file() and Path(path).stat().st_size > 0:
            return path, status_text

    if not status_text and len(result) >= 1 and isinstance(result[0], str) and result[0].strip():
        status_text = result[0].strip()

    return None, status_text


def format_hf_job_error(exc: Exception, has_token: bool) -> str:
    """Format an actionable, concise error message for Gradio / ZeroGPU failures."""
    raw = str(exc).strip() or type(exc).__name__
    lower = raw.lower()
    if ("zerogpu" in lower or "quota" in lower) and not has_token:
        return f"{raw[:380]} Configure HF_TOKEN or HF_TOKENS on the backend for higher ZeroGPU quota."
    return raw[:500]


def _job_response_dict(record: dict[str, Any], *, queue_position: int | None = None) -> dict[str, Any]:
    return {
        "job_id": record["job_id"],
        "status": record["status"],
        "queue_position": queue_position if queue_position is not None else record.get("queue_position"),
        "current_part": record.get("current_part", 1),
        "total_parts": record.get("total_parts", 1),
        "progress_message": record.get("progress_message", ""),
        "active_token": record.get("active_token"),
        "token_index": record.get("token_index"),
        "token_count": record.get("token_count", 0),
        "engine": record.get("engine"),
        "space_id": record.get("space_id"),
        "cached": bool(record.get("cached", False)),
        "fallback_used": bool(record.get("fallback_used", False)),
        "native_hindi_pipeline": bool(record.get("native_hindi_pipeline", False)),
        "error": record["error"],
        "audio_url": record["audio_url"],
        "duration_seconds": record["duration_seconds"],
        "model": record["model"],
    }


def poll_hf_song_job(job_id: str) -> dict[str, Any] | None:
    """Check the current state of a Hugging Face Space song generation job."""
    now = time.time()
    with _JOBS_LOCK:
        _prune_old_jobs_locked(now)
        record = _SONGS_JOBS.get(job_id)
        if record is None:
            return None
        if (
            record.get("multichunk")
            or record.get("native_hindi_pipeline")
            or record.get("gradio_job") is None
            or record["status"] in ("succeeded", "failed")
        ):
            return _job_response_dict(record)
        gradio_job = record["gradio_job"]
        client = record.get("client")
        retried_init = bool(record.get("retried_init"))
        api_info = record.get("api_info")
        api_name = record.get("api_name") or "/generation_wrapper"
        generation_args = record.get("generation_args")
        model = record.get("model")
        engine = record.get("engine")
        vocal_mode = record.get("vocal_mode")
        duration_seconds = float(record.get("duration_seconds") or 0.0)
        cache_key = record.get("cache_key")
        space_id = record.get("space_id")
        raw_candidate_spaces = list(record.get("candidate_spaces") or ([space_id] if space_id else []))
        candidate_spaces = raw_candidate_spaces[: _effective_space_attempt_limit(raw_candidate_spaces)]
        candidate_index = int(record.get("candidate_index", 0))
        token_zero_index = int(record.get("token_zero_index", 0))
        tried_pairs = set(record.get("tried_pairs") or {(candidate_index, token_zero_index)})
        request_params = record.get("request_params")
        audio_format = record.get("audio_format") or "mp3"
        explicit_hf_token = record.get("explicit_hf_token")
        hf_token = record.get("hf_token")
        init_status = record.get("init_status") or ""

    if gradio_job.done():
        error_msg = ""
        audio_path = None
        final_status = "failed"
        try:
            result = gradio_job.result(timeout=0)
            resolved_path, status_text = _resolve_chunk_output_to_file(
                result,
                api_name=api_name,
                hf_token=hf_token,
                work_dir=Path(tempfile.gettempdir()),
            )
            if resolved_path is not None:
                _record_token_event(hf_token, ok=True, space_id=str(space_id or ""))
                if _should_apply_seed_vc(request_params, engine=engine, vocal_mode=vocal_mode):
                    with _JOBS_LOCK:
                        rec = _SONGS_JOBS.get(job_id)
                        if rec is not None:
                            rec["progress_message"] = "Converting vocals to selected singer voice with Seed-VC..."
                            rec["updated_at"] = time.time()
                    converted_path = apply_seed_vc_voice_conversion(
                        resolved_path,
                        target_ref_audio=str(request_params["ref_audio"]),
                        output_dir=resolved_path.parent,
                        hf_token=explicit_hf_token or hf_token,
                    )
                    if converted_path is not None:
                        resolved_path = converted_path
                mastered_path = apply_studio_mastering(
                    resolved_path,
                    output_dir=resolved_path.parent,
                    target_format=audio_format,
                )
                if cache_key:
                    mastered_path = _store_cached_song_entry(
                        str(cache_key),
                        audio_path=mastered_path,
                        engine=str(engine or ""),
                        space_id=str(space_id or ""),
                        model=str(model or ""),
                        audio_format=audio_format,
                        duration_seconds=duration_seconds,
                    )
                audio_path = str(mastered_path)
                final_status = "succeeded"
            else:
                error_msg = status_text or "Music model completed without returning an audio file."
        except Exception as exc:
            error_msg = format_hf_job_error(exc, has_token=bool(hf_token_value(hf_token)))

        if (
            final_status == "failed"
            and not retried_init
            and is_uninitialized_model_error(error_msg)
            and api_info
            and generation_args
            and parse_init_schema(api_info) is not None
        ):
            retry_client = client or create_gradio_client(space_id=space_id, hf_token=hf_token)
            retry_init_status = init_status
            try:
                try:
                    retry_init_status = initialize_hf_space_service(retry_client, api_info, model=model) or retry_init_status
                except Exception as exc:
                    retry_init_status = str(exc).strip()[:300] or retry_init_status
                new_gradio_job = retry_client.submit(*generation_args, api_name=api_name)
                queue_position = None
                try:
                    queue_position = getattr(new_gradio_job.status(), "rank", None)
                except Exception:
                    pass
                with _JOBS_LOCK:
                    record = _SONGS_JOBS.get(job_id)
                    if record is not None:
                        record["gradio_job"] = new_gradio_job
                        record["client"] = retry_client
                        record["retried_init"] = True
                        record["init_status"] = retry_init_status
                        record["status"] = "queued"
                        record["error"] = ""
                        record["updated_at"] = time.time()
                        return _job_response_dict(record, queue_position=queue_position)
            except Exception as retry_exc:
                error_msg = f"{error_msg} (Retry after init failed: {format_hf_job_error(retry_exc, has_token=bool(hf_token_value(hf_token)))})"
                client = retry_client

        is_quota = final_status == "failed" and _is_quota_or_rate_limit_error(error_msg)
        if is_quota and hf_token:
            _record_token_event(hf_token, quota_error=error_msg, space_id=str(space_id or ""))

        available_tokens = hf_tokens_list(explicit_hf_token)
        token_slots = len(available_tokens) if available_tokens else 1
        has_remaining_tokens_here = is_quota and any(
            (candidate_index, t_idx) not in tried_pairs for t_idx in range(token_slots)
        )
        has_remaining_spaces = candidate_index + 1 < len(candidate_spaces)

        if (
            final_status == "failed"
            and request_params
            and (has_remaining_tokens_here or has_remaining_spaces)
        ):
            _close_client_safely(client)
            client = None
            next_start_candidate = candidate_index if has_remaining_tokens_here else candidate_index + 1
            next_start_token = (token_zero_index + 1) % token_slots if has_remaining_tokens_here else 0
            try:
                fallback = _submit_on_candidate_list(
                    candidate_spaces,
                    start_index=next_start_candidate,
                    start_token_index=next_start_token,
                    request_params=request_params,
                    hf_token=explicit_hf_token,
                    exclude_pairs=tried_pairs,
                )
                fb_meta = fallback["metadata"]
                fb_tok_count = int(fallback.get("token_count") or 0)
                fb_tok_idx = int(fallback.get("token_index") or 0)
                fb_tok_label = fallback["token_label"]
                tried_pairs.add((int(fallback["candidate_index"]), fb_tok_idx))
                switch_reason = "ZeroGPU quota failover" if is_quota else "Switched to fallback Space"
                with _JOBS_LOCK:
                    record = _SONGS_JOBS.get(job_id)
                    if record is not None:
                        record["gradio_job"] = fallback["gradio_job"]
                        record["client"] = fallback["client"]
                        record["space_id"] = fallback["space_id"]
                        record["candidate_index"] = fallback["candidate_index"]
                        record["token_index"] = (fb_tok_idx + 1) if fb_tok_count else None
                        record["token_zero_index"] = fb_tok_idx
                        record["token_count"] = fb_tok_count
                        record["active_token"] = fb_tok_label
                        record["tried_pairs"] = tried_pairs
                        record["hf_token"] = fallback.get("hf_token_used") or ""
                        record["api_info"] = fallback["api_info"]
                        record["api_name"] = fallback["api_name"]
                        record["generation_args"] = fallback["generation_args"]
                        record["init_status"] = fallback["init_status"]
                        record["retried_init"] = False
                        record["model"] = fb_meta["model"]
                        record["audio_format"] = fb_meta["audio_format"]
                        record["status"] = "queued"
                        record["progress_message"] = f"{fb_tok_label} {switch_reason} on {fallback['space_id']}..."
                        record["error"] = ""
                        record["updated_at"] = time.time()
                        return _job_response_dict(record, queue_position=fallback["queue_position"])
            except Exception as fallback_exc:
                error_msg = f"{error_msg} (Failover failed: {format_hf_job_error(fallback_exc, has_token=bool(available_tokens))})"

        if final_status == "failed" and is_uninitialized_model_error(error_msg) and init_status:
            if any(tok in init_status.lower() for tok in ("error", "not found", "expired", "❌")):
                error_msg = f"{error_msg} (Space init: {init_status})"

        if final_status == "failed" and _is_local_fallback_trigger_error(error_msg):
            _close_client_safely(client)
            try:
                req = request_params or {}
                return _complete_job_with_local_bhajan_synth(
                    job_id=job_id,
                    caption=str(req.get("caption") or ""),
                    lyrics=str(req.get("lyrics") or ""),
                    vocal_mode=str(vocal_mode or req.get("vocal_direction") or "male"),
                    duration_seconds=duration_seconds or float(req.get("duration_seconds") or 60.0),
                    audio_format=audio_format,
                    cache_key=str(cache_key) if cache_key else None,
                    fallback_used=True,
                )
            except Exception as local_exc:
                error_msg = f"{error_msg} (Local fallback failed: {local_exc})"

        _close_client_safely(client)
        audio_url = "/api/songs/audio?" + urlencode({"job_id": job_id}) if final_status == "succeeded" else None
        with _JOBS_LOCK:
            record = _SONGS_JOBS.get(job_id)
            if record is not None:
                record["status"] = final_status
                record["error"] = error_msg[:500]
                record["audio_path"] = audio_path
                record["audio_url"] = audio_url
                record["progress_message"] = "Song ready." if final_status == "succeeded" else "Generation failed."
                record["client"] = None
                record["updated_at"] = time.time()
                return _job_response_dict(record)
        return None

    queue_position = None
    mapped_status = "running"
    error_msg = ""
    try:
        status_update = gradio_job.status()
        code = getattr(status_update, "code", None)
        code_value = getattr(code, "value", str(code or "")).upper()
        if "QUEUE" in code_value:
            mapped_status = "queued"
            queue_position = getattr(status_update, "rank", None)
        elif "CANCEL" in code_value:
            mapped_status = "failed"
            error_msg = "Song generation was cancelled."
    except Exception:
        mapped_status = "running"

    with _JOBS_LOCK:
        record = _SONGS_JOBS.get(job_id)
        if record is None:
            return None
        record["status"] = mapped_status
        record["error"] = error_msg
        record["queue_position"] = queue_position
        record["updated_at"] = time.time()
        return _job_response_dict(record, queue_position=queue_position)


def detect_audio_media_type(file_path: Path, fallback_format: str = "mp3") -> str:
    """Detect MIME type from audio file header bytes and suffix without loading full file into RAM."""
    try:
        with file_path.open("rb") as fh:
            header = fh.read(16)
    except OSError:
        header = b""
    if header.startswith(b"fLaC"):
        return "audio/flac"
    if header.startswith(b"RIFF"):
        return "audio/wav"
    if header.startswith(b"OggS"):
        return "audio/ogg"
    if header.startswith(b"ID3") or header[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"):
        return "audio/mpeg"
    if header[:2] in (b"\xff\xf1", b"\xff\xf9"):
        return "audio/aac"

    suffix = file_path.suffix.lower()
    if suffix == ".flac":
        return "audio/flac"
    if suffix == ".wav":
        return "audio/wav"
    if suffix == ".ogg":
        return "audio/ogg"
    if suffix == ".aac":
        return "audio/aac"
    if suffix == ".mp3" or fallback_format.lower() == "mp3":
        return "audio/mpeg"
    return f"audio/{fallback_format.lower()}"


def get_hf_song_audio_file(job_id: str) -> tuple[Path, str] | None:
    """Return (Path, media_type) on disk for streaming a completed song job."""
    now = time.time()
    with _JOBS_LOCK:
        _prune_old_jobs_locked(now)
        record = _SONGS_JOBS.get(job_id)
        if record is None:
            return None
        audio_path_str = record.get("audio_path")
        fallback_fmt = record.get("audio_format") or "mp3"

    if not audio_path_str:
        return None
    audio_path = Path(audio_path_str)
    if not audio_path.is_file() or audio_path.stat().st_size == 0:
        return None
    return audio_path, detect_audio_media_type(audio_path, fallback_format=fallback_fmt)


def read_hf_song_audio(job_id: str) -> tuple[bytes, str] | None:
    """Return (bytes, media_type) for a completed Hugging Face Space song job."""
    resolved = get_hf_song_audio_file(job_id)
    if resolved is None:
        return None
    audio_path, media_type = resolved
    data = audio_path.read_bytes()
    if not data:
        return None
    return data, media_type
