"""Optional manifest audio preprocessing for the GitHub Actions story stitcher.

Auto-Editor removes dead-air from each voiceover. Faster-Whisper then emits
word-level timestamps against the trimmed audio. Original audio is retained
if Auto-Editor is unavailable or fails, so the existing stitch workflow stays
usable even when optional preprocessing cannot run.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import httpx

from app.story_stitch import _is_public_http_url


def _audio_bytes(clip: dict[str, Any]) -> bytes | None:
    raw = str(clip.get("audio_data") or "").strip()
    if raw:
        if ";base64," in raw:
            raw = raw.split(";base64,", 1)[1]
        return base64.b64decode(raw)
    url = str(clip.get("audio_url") or "").strip()
    if url.startswith(("https://", "http://")):
        if not _is_public_http_url(url):
            raise ValueError("Refusing non-public voiceover URL.")
        response = httpx.get(url, timeout=60.0, follow_redirects=True)
        response.raise_for_status()
        return response.content
    return None


def _trim_with_auto_editor(source: Path, target: Path) -> bool:
    executable = shutil.which("auto-editor")
    if not executable:
        return False
    try:
        subprocess.run(
            [executable, str(source), "-o", str(target)],
            check=True,
            timeout=300,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        return target.is_file() and target.stat().st_size > 256
    except (subprocess.SubprocessError, OSError):
        return False


def _transcribe_words(model: Any, audio_path: Path, language: str | None) -> list[dict[str, Any]]:
    kwargs: dict[str, Any] = {
        "word_timestamps": True,
        "vad_filter": True,
        "vad_parameters": {"min_silence_duration_ms": 500},
        "condition_on_previous_text": False,
    }
    if language:
        kwargs["language"] = language
    segments, _info = model.transcribe(str(audio_path), **kwargs)
    words: list[dict[str, Any]] = []
    for segment in segments:
        for word in segment.words or []:
            if word.start is None or word.end is None:
                continue
            words.append({
                "start": round(float(word.start), 3),
                "end": round(float(word.end), 3),
                "text": str(word.word or "").strip(),
            })
    return words


def process_manifest(manifest_path: Path, timestamps_path: Path) -> dict[str, Any]:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    clips = manifest.get("clips") or []
    if not isinstance(clips, list):
        raise ValueError("Manifest 'clips' must be an array.")

    all_words: list[dict[str, Any]] = []
    model_name = os.environ.get("FASTER_WHISPER_MODEL", "base")
    whisper_model: Any | None = None
    with tempfile.TemporaryDirectory(prefix="sanatan-audio-") as tmp:
        work = Path(tmp)
        for index, clip in enumerate(clips):
            if not isinstance(clip, dict):
                continue
            original = _audio_bytes(clip)
            if not original:
                continue
            source = work / f"voice_{index:04d}.wav"
            trimmed = work / f"voice_{index:04d}_trimmed.wav"
            source.write_bytes(original)
            trim_ok = _trim_with_auto_editor(source, trimmed)
            selected = trimmed if trim_ok else source

            language = str(clip.get("language") or manifest.get("language") or "").strip().lower()
            language = {"hindi": "hi", "english": "en", "hinglish": "hi"}.get(language, language or None)
            try:
                if whisper_model is None:
                    from faster_whisper import WhisperModel
                    whisper_model = WhisperModel(model_name, device="cpu", compute_type="int8")
                words = _transcribe_words(whisper_model, selected, language)
            except Exception as exc:
                # Transcription is optional; preserve audio and allow FFmpeg stitching.
                clip["transcription_error"] = str(exc)[:240]
                words = []

            clip["audio_data"] = "data:audio/wav;base64," + base64.b64encode(selected.read_bytes()).decode("ascii")
            clip.pop("audio_url", None)
            clip["audio_preprocessed"] = bool(trim_ok)
            clip["word_timestamps"] = words
            part = str(clip.get("part_label") or "").strip().upper()
            clip["scene_cut_sync"] = {
                "scene_number": clip.get("scene_number"),
                "part_label": part if part in {"1A", "1B"} else None,
                "first_word_start": words[0]["start"] if words else None,
                "last_word_end": words[-1]["end"] if words else None,
            }
            for word in words:
                all_words.append({
                    "clip_index": index,
                    "scene_number": clip.get("scene_number"),
                    "sub_clip_index": clip.get("sub_clip_index"),
                    "part_label": part or None,
                    **word,
                })

    # Preserve explicit manifest width/height or aspect_ratio; default to vertical 9:16 only when unset.
    explicit_w = int(manifest.get("width") or 0)
    explicit_h = int(manifest.get("height") or 0)
    aspect_ratio = str(manifest.get("aspect_ratio") or "").strip()
    if explicit_w > 0 and explicit_h > 0:
        manifest["width"] = explicit_w
        manifest["height"] = explicit_h
        if not aspect_ratio:
            manifest["aspect_ratio"] = "16:9" if explicit_w > explicit_h else "9:16"
    elif aspect_ratio == "16:9":
        manifest["width"] = 1920
        manifest["height"] = 1080
    else:
        manifest["width"] = 1080
        manifest["height"] = 1920
        if not aspect_ratio:
            manifest["aspect_ratio"] = "9:16"
    tracked_ids: list[str] = []
    seen_ids: set[str] = set()
    scenes_without_chars: list[Any] = []
    for index, clip in enumerate(clips):
        if not isinstance(clip, dict):
            continue
        raw_cids = clip.get("character_ids")
        if isinstance(raw_cids, list):
            clean_cids = [str(c).strip() for c in raw_cids if str(c).strip()]
            for cid in clean_cids:
                if cid not in seen_ids:
                    seen_ids.add(cid)
                    tracked_ids.append(cid)
            if not clean_cids:
                scenes_without_chars.append(clip.get("part_label") or clip.get("scene_number") or index + 1)

    continuity_summary: dict[str, Any] = {
        "scene_count": len(clips),
        "tracked_character_ids": tracked_ids,
        "scenes_without_characters": scenes_without_chars,
    }
    if isinstance(manifest.get("continuity_report"), dict):
        continuity_summary["continuity_report"] = manifest["continuity_report"]
    manifest["continuity_summary"] = continuity_summary

    manifest["audio_preprocessing"] = {
        "auto_editor": "enabled",
        "faster_whisper_model": model_name,
        "word_timestamps_file": str(timestamps_path.name),
        "word_count": len(all_words),
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    timestamps_path.write_text(json.dumps({"words": all_words}, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "clips": len(clips),
        "words": len(all_words),
        "timestamps_file": str(timestamps_path),
        "continuity_summary": continuity_summary,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--timestamps", required=True, type=Path)
    args = parser.parse_args()
    result = process_manifest(args.manifest, args.timestamps)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
