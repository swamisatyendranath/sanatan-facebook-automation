from __future__ import annotations

import base64
import io
import json
import logging
import os
import re
import tempfile
import unicodedata
import wave
from functools import lru_cache
from pathlib import Path
from typing import Any

import httpx

logger = logging.getLogger(__name__)

APP_DIR = Path(__file__).resolve().parent
VOICES_DIR = APP_DIR.parent / "voices"
DEFAULT_MANIFEST_PATH = VOICES_DIR / "manifest.json"

# Strict whole-word Devanagari token boundaries so partial stems inside sacred words stay untouched.
_COMMON_TODDLER_WORDS: tuple[tuple[str, str], ...] = (
    ("अरे", "अले"),
    ("घर", "घल"),
    ("मेरा", "मेला"),
    ("मेरी", "मेली"),
    ("मेरे", "मेले"),
    ("तेरा", "तेला"),
    ("तेरी", "तेली"),
    ("हमारा", "हमाला"),
    ("तुम्हारा", "तुम्हाला"),
    ("प्यारा", "प्याला"),
    ("प्यारी", "प्याली"),
    ("बन्दर", "बंदल"),
    ("बंदर", "बंदल"),
    ("सुन्दर", "सुंदल"),
    ("सुंदर", "सुंदल"),
    ("अंदर", "अंदल"),
    ("बाहर", "बाहल"),
)

_AGE_2_EXTRA_TODDLER_WORDS: tuple[tuple[str, str], ...] = (
    ("राजा", "लाजा"),
    ("रोटी", "लोटी"),
    ("रात", "लात"),
    ("खरगोश", "खलगोश"),
)


def _replace_devanagari_word(text: str, src: str, dst: str) -> str:
    pattern = re.compile(rf"(?<![\u0900-\u097fA-Za-z0-9_]){re.escape(src)}(?![\u0900-\u097fA-Za-z0-9_])")
    return pattern.sub(dst, text)


def format_toddler_hindi(
    text: str,
    *,
    preset_id: str = "hindi_toddler_boy_3_4",
    articulation_enabled: bool = True,
) -> str:
    """Format Hindi script for natural toddler delivery with breath pauses and optional soft consonants.

    Preserves vocal naturalness purely via text phrasing and pauses without any PCM pitch shifting.
    """
    cleaned = unicodedata.normalize("NFC", text or "")
    cleaned = re.sub(r"[\u200b-\u200f\u202a-\u202e\u2060\ufeff]", "", cleaned)
    cleaned = cleaned.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return ""

    if articulation_enabled:
        pairs = list(_COMMON_TODDLER_WORDS)
        if "girl_2" in (preset_id or "").lower() or "2yr" in (preset_id or "").lower():
            pairs.extend(_AGE_2_EXTRA_TODDLER_WORDS)
        for src, dst in pairs:
            cleaned = _replace_devanagari_word(cleaned, src, dst)

    # Insert gentle natural breath pauses ("...") at phrase boundaries without breaking sentences.
    cleaned = re.sub(r",\s*(?!\.\.\.)", "... ", cleaned)
    cleaned = re.sub(r"(?<!\.\.\.)\s+(और|फिर|लेकिन|तो|क्योंकि)\s+", r"... \1 ", cleaned)

    # Add one soft mid-sentence breath cue for long Hindi sentences lacking pause cues.
    sentences = re.split(r"(?<=[।!?\.])\s+", cleaned)
    shaped_sentences: list[str] = []
    for sent in sentences:
        words = sent.split()
        if len(words) >= 9 and "..." not in sent:
            mid = len(words) // 2
            words[mid - 1] = words[mid - 1].rstrip(",") + "..."
            shaped_sentences.append(" ".join(words))
        else:
            shaped_sentences.append(sent)

    result = " ".join(part for part in shaped_sentences if part)
    result = re.sub(r"\.{4,}", "...", result)
    result = re.sub(r"\s+\.\.\.", "...", result)
    result = re.sub(r"\s+", " ", result).strip()
    return result


@lru_cache(maxsize=1)
def _load_manifest_data() -> dict[str, Any]:
    if not DEFAULT_MANIFEST_PATH.is_file():
        return {"presets": []}
    try:
        return json.loads(DEFAULT_MANIFEST_PATH.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("Could not load voices manifest: %s", exc)
        return {"presets": []}


def list_curated_voice_presets() -> list[dict[str, Any]]:
    """Return curated Hindi toddler/character voice presets backed by studio/backend/voices/."""
    manifest = _load_manifest_data()
    items = manifest.get("presets") if isinstance(manifest, dict) else None
    if not isinstance(items, list):
        return []
    presets: list[dict[str, Any]] = []
    for entry in items:
        if not isinstance(entry, dict) or not entry.get("id"):
            continue
        preset_id = str(entry["id"])
        profile_path = VOICES_DIR / preset_id / "profile.json"
        profile_data: dict[str, Any] = {}
        if profile_path.is_file():
            try:
                profile_data = json.loads(profile_path.read_text(encoding="utf-8"))
            except Exception:
                profile_data = {}
        ref_rel = str(entry.get("reference_audio") or profile_data.get("reference_audio_file") or f"{preset_id}/reference.wav")
        ref_local = VOICES_DIR / ref_rel if "/" in ref_rel else (VOICES_DIR / preset_id / ref_rel)
        env_url_var = str(entry.get("env_audio_url_var") or "")
        env_url = os.getenv(env_url_var, "").strip() if env_url_var else ""
        sonex_env_var = str(entry.get("sonex_env_voice_id_var") or "")
        sonex_voice_id = os.getenv(sonex_env_var, "").strip() if sonex_env_var else ""
        presets.append(
            {
                "id": preset_id,
                "name": str(entry.get("name") or profile_data.get("name") or preset_id),
                "short_name": str(entry.get("short_name") or entry.get("name") or preset_id),
                "age_category": str(entry.get("age_category") or profile_data.get("age_category") or "custom"),
                "age_label": str(entry.get("age_label") or profile_data.get("age_label") or "Custom"),
                "gender": str(entry.get("gender") or profile_data.get("gender") or "Female"),
                "language": str(entry.get("language") or "Hindi"),
                "default_speed": float(entry.get("default_speed", 1.0)),
                "default_expressiveness": float(entry.get("default_expressiveness", 0.8)),
                "articulation_mode_default": bool(entry.get("articulation_mode_default", True)),
                "reference_text": str(profile_data.get("reference_text") or entry.get("reference_text") or ""),
                "reference_audio_path": str(ref_local) if ref_local.is_file() else "",
                "reference_audio_url": env_url,
                "sonex_voice_id": sonex_voice_id,
                "reference_ready": bool(ref_local.is_file() or env_url or sonex_voice_id),
                "gemini_persona_prompt": str(
                    ((profile_data.get("vocal_characteristics") or {}).get("gemini_persona_prompt")) or ""
                ),
            }
        )
    return presets


def get_curated_voice_preset(preset_id: str) -> dict[str, Any] | None:
    cleaned = (preset_id or "").strip()
    if not cleaned:
        return None
    return next((p for p in list_curated_voice_presets() if p["id"] == cleaned), None)


def _download_or_resolve_ref_audio(preset: dict[str, Any], tmp_dir: Path) -> Path | None:
    local_str = preset.get("reference_audio_path") or ""
    if local_str and Path(local_str).is_file():
        return Path(local_str)
    remote_url = (preset.get("reference_audio_url") or "").strip()
    if remote_url.startswith(("http://", "https://")):
        with httpx.Client(timeout=30.0, follow_redirects=True) as client:
            resp = client.get(remote_url)
            resp.raise_for_status()
            if resp.content:
                suffix = ".wav" if ".wav" in remote_url.lower() else ".mp3"
                target = tmp_dir / f"preset_{preset['id']}{suffix}"
                target.write_bytes(resp.content)
                return target
    return None


def _read_wav_duration_seconds(wav_bytes: bytes) -> float:
    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
            if frames > 0 and rate > 0:
                return round(frames / float(rate), 2)
    except Exception:
        pass
    return 0.0


def synthesize_via_voice_clone_api_url(
    *,
    api_url: str,
    text: str,
    ref_audio_path: Path | None,
    ref_text: str,
    speed: float,
    expressiveness: float,
    preset_id: str,
    toddler_articulation: bool,
) -> tuple[bytes, str, str]:
    base = api_url.rstrip("/")
    endpoint = base if base.endswith(("/api/clone", "/generate", "/synthesize")) else f"{base}/api/clone"
    form_data = {
        "text": text,
        "reference_text": ref_text or "नमस्ते",
        "speed": str(speed),
        "expressiveness": str(expressiveness),
        "preset_id": preset_id,
        "toddler_articulation": "true" if toddler_articulation else "false",
    }
    files: dict[str, Any] = {}
    if ref_audio_path is not None and ref_audio_path.is_file():
        files["reference_audio"] = (ref_audio_path.name, ref_audio_path.read_bytes(), "audio/wav")

    with httpx.Client(timeout=180.0) as client:
        resp = client.post(endpoint, data=form_data, files=files or None)
        resp.raise_for_status()
    content_type = (resp.headers.get("content-type") or "audio/wav").split(";")[0].strip().lower()
    if "application/json" in content_type:
        payload = resp.json()
        b64 = payload.get("audio_data") or ""
        if not b64:
            raise RuntimeError("Voice clone API JSON response contained no audio_data.")
        return base64.b64decode(b64), str(payload.get("mime_type") or "audio/wav"), str(payload.get("provider") or "Zero-Shot Voice Clone API")
    if not resp.content:
        raise RuntimeError("Voice clone API returned empty audio.")
    return resp.content, (content_type if content_type.startswith("audio/") else "audio/wav"), "Zero-Shot Voice Clone API"


def synthesize_via_voice_clone_space(
    *,
    space_id: str,
    text: str,
    ref_audio_path: Path | None,
    ref_text: str,
    speed: float,
    expressiveness: float,
    preset_id: str,
    toddler_articulation: bool,
) -> tuple[bytes, str, str]:
    from gradio_client import Client, handle_file  # type: ignore
    from . import songs_studio

    tokens = songs_studio.hf_tokens_list()
    ordered = tokens if tokens else [""]
    last_exc: Exception | None = None

    for tok in ordered:
        client = None
        try:
            kwargs: dict[str, Any] = {"verbose": False}
            if tok:
                kwargs["hf_token"] = tok
            client = Client(space_id, **kwargs)
            ref_handle = handle_file(str(ref_audio_path)) if ref_audio_path is not None else None
            try:
                result = client.predict(
                    text,
                    ref_handle,
                    ref_text or "",
                    float(speed),
                    float(expressiveness),
                    preset_id or "",
                    bool(toddler_articulation),
                    api_name="/generate",
                )
            except Exception:
                # Backward-compatible signature with legacy 3-arg Space (/generate).
                if ref_handle is None:
                    raise
                result = client.predict(
                    text,
                    ref_handle,
                    ref_text or "",
                    api_name="/generate",
                )
            audio_item = result[0] if isinstance(result, (list, tuple)) and result else result
            local_path = audio_item.get("path") if isinstance(audio_item, dict) else str(audio_item or "")
            if local_path and Path(local_path).is_file():
                out_bytes = Path(local_path).read_bytes()
                if out_bytes:
                    return out_bytes, "audio/wav", f"HF Zero-Shot Voice Clone ({space_id})"
            raise RuntimeError(f"Space {space_id} returned empty audio output.")
        except Exception as exc:
            last_exc = exc
        finally:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass

    raise RuntimeError(f"HF Voice Clone Space failed: {last_exc}")


def synthesize_toddler_gemini_fallback(
    *,
    text: str,
    preset: dict[str, Any],
    speed: float,
    expressiveness: float,
) -> tuple[bytes, str, str]:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not configured for fallback toddler synthesis.")

    model = os.getenv("GEMINI_TTS_MODEL", "gemini-3.8-flash-lite-tts").strip()
    voice_name = "Puck" if preset.get("age_category") == "toddler_boy" else "Leda"
    pace_note = (
        "slightly slow and playful" if speed < 0.9 else ("lively and bouncy" if speed > 1.05 else "natural unhurried toddler pacing")
    )
    expr_note = "highly expressive, tender, and emotional" if expressiveness >= 0.7 else "warm and gentle"
    base_persona = preset.get("gemini_persona_prompt") or (
        "Speak in natural Indian Hindi child voice with innocent warmth and natural pauses."
    )
    style = f"{base_persona} Use {pace_note}, {expr_note} delivery. Pause naturally wherever '...' appears. Do not sing."

    request_body = {
        "model": model,
        "input": [
            {
                "type": "user_input",
                "content": [
                    {
                        "type": "text",
                        "text": text,
                        "annotations": [{"type": "speech_metadata", "style": style}],
                    }
                ],
            }
        ],
        "response_format": {"type": "audio"},
        "generation_config": {"speech_config": [{"voice": voice_name}]},
    }
    with httpx.Client(timeout=180.0) as client:
        resp = client.post(
            "https://generativelanguage.googleapis.com/v1beta/interactions",
            headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
            json=request_body,
        )
        resp.raise_for_status()
    data = resp.json()
    audio_b64 = None
    for step in data.get("steps", []):
        if step.get("type") == "model_output":
            for item in step.get("content", []):
                if item.get("type") == "audio" and item.get("data"):
                    audio_b64 = item["data"]
    if not audio_b64 and isinstance(data.get("output_audio"), dict):
        audio_b64 = data["output_audio"].get("data")
    if not audio_b64:
        raise RuntimeError("Gemini TTS toddler fallback returned no audio.")
    return base64.b64decode(audio_b64), "audio/wav", f"Gemini Expressive Toddler ({voice_name})"
