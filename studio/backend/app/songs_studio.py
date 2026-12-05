"""Songs Studio provider helpers for ACE-Step 1.5 (Hugging Face Space + optional REST override)."""
from __future__ import annotations

import importlib.util
import inspect
import json
import os
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlencode
from uuid import uuid4

DEFAULT_HF_SONGS_SPACE = "ACE-Music/Ace-Step-v1.5"
HF_PROVIDER_NAME = "ACE-Step 1.5 (Hugging Face Space)"
_JOB_TTL_SECONDS = 7200
_MAX_TRACKED_JOBS = 50

_JOBS_LOCK = threading.Lock()
_SONGS_JOBS: dict[str, dict[str, Any]] = {}


def acestep_config() -> tuple[str, str]:
    """Return optional custom ACE-Step REST API (base_url, api_key)."""
    return (
        os.getenv("ACESTEP_API_BASE_URL", "").strip().rstrip("/"),
        os.getenv("ACESTEP_API_KEY", "").strip(),
    )


def songs_space_id() -> str:
    """Return the configured Hugging Face Space ID for Songs Studio."""
    return os.getenv("HF_SONGS_SPACE", DEFAULT_HF_SONGS_SPACE).strip() or DEFAULT_HF_SONGS_SPACE


def hf_token_value(hf_token: str | None = None) -> str:
    """Return explicit or environment Hugging Face token if set."""
    raw = os.getenv("HF_TOKEN", "") if hf_token is None else hf_token
    return raw.strip()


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
    """Fetch /gradio_api/info from the ACE-Step Hugging Face Space using urllib."""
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
    if py_type in ("int", "float"):
        return param.get("parameter_default")
    if py_type == "str":
        return "" if param.get("parameter_default") is None else param["parameter_default"]
    return param.get("parameter_default")


def parse_generation_schema(api_info: dict[str, Any]) -> dict[str, Any]:
    """Extract /generation_wrapper parameters, models, languages, and formats from /gradio_api/info."""
    named = api_info.get("named_endpoints")
    if not isinstance(named, dict):
        raise ValueError("Gradio /gradio_api/info is missing named_endpoints.")
    endpoint = named.get("/generation_wrapper")
    if not isinstance(endpoint, dict) or not isinstance(endpoint.get("parameters"), list):
        raise ValueError("ACE-Step Space /generation_wrapper endpoint was not found in /gradio_api/info.")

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
        elif label == "Vocal Language" and enum_vals:
            languages = enum_vals
        elif label == "Audio Format" and enum_vals:
            audio_formats = enum_vals

    return {
        "parameters": parameters,
        "returns": endpoint.get("returns", []),
        "models": models or ["acestep-v15-xl-turbo", "acestep-v15-turbo"],
        "default_model": default_model or "acestep-v15-xl-turbo",
        "languages": languages or ["hi", "sa", "en", "unknown"],
        "audio_formats": audio_formats or ["mp3", "flac"],
    }


def compose_song_prompt(
    caption: str,
    vocal_style: str | None = None,
    music_style: str | None = None,
) -> str:
    """Combine music caption with vocal direction and style without duplicating existing clauses."""
    prompt = (caption or "").strip()
    vocal = (vocal_style or "").strip()
    style = (music_style or "").strip()

    if vocal:
        if vocal.lower() not in prompt.lower():
            prompt = f"{prompt.rstrip('.')}. Vocal direction: {vocal}." if prompt else f"Vocal direction: {vocal}."
        if "instrumental" in vocal.lower() and "no vocals" not in prompt.lower():
            prompt = f"{prompt.rstrip('.')}. Purely instrumental, no vocals."

    if style and style.lower() not in prompt.lower():
        prompt = f"{prompt.rstrip('.')}. Style: {style}." if prompt else f"Style: {style}."

    return prompt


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
    supported = [item.lower() for item in (supported_languages or []) if item]
    if not supported or lang in supported:
        return lang
    if "unknown" in supported:
        return "unknown"
    return supported[0]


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
) -> tuple[list[Any], dict[str, Any]]:
    """Build positional arguments for /generation_wrapper from /gradio_api/info."""
    schema = parse_generation_schema(api_info)
    full_prompt = compose_song_prompt(caption, vocal_style=vocal_style, music_style=music_style)
    clean_lyrics = (lyrics or "").strip()

    chosen_model = (model or "").strip()
    if chosen_model not in schema["models"]:
        chosen_model = schema["default_model"]

    chosen_language = resolve_space_vocal_language(language, schema["languages"])
    chosen_format = resolve_space_audio_format(audio_format, schema["audio_formats"])
    duration_value = float(duration_seconds)

    args: list[Any] = []
    for param in schema["parameters"]:
        pname = (param.get("parameter_name") or "").strip()
        label = (param.get("label") or "").strip()
        enum_vals = _param_enum(param)
        value = _param_default_value(param)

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
        elif label == "Vocal Language":
            value = chosen_language
        elif label == "Audio Duration (seconds)":
            value = duration_value
        elif label == "batch size":
            value = 1
        elif label == "Audio Format":
            value = chosen_format
        elif label == "Thinking":
            value = True
        elif label == "Random Seed":
            value = True
        elif label == "Seed":
            value = "-1"
        elif enum_vals == ["text2music", "repaint", "cover"]:
            value = "text2music"

        args.append(value)

    metadata = {
        "model": chosen_model,
        "language": chosen_language,
        "audio_format": chosen_format,
        "prompt": full_prompt,
        "duration_seconds": duration_value,
    }
    return args, metadata


def create_gradio_client(space_id: str | None = None, hf_token: str | None = None):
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

    if token:
        # gradio_client 1.x uses hf_token; gradio_client 2.x renamed it to token.
        if "hf_token" in sig_params:
            kwargs["hf_token"] = token
        elif "token" in sig_params:
            kwargs["token"] = token
        else:
            kwargs["hf_token"] = token

    return Client(resolved_space, **kwargs)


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
        "provider": "ACE-Step v1.5 Hugging Face ZeroGPU",
        "reachable": True,
        "endpoints": endpoints,
    }


def get_hf_songs_status(space_id: str | None = None, hf_token: str | None = None) -> dict[str, Any]:
    """Check public ACE-Step Space availability and available models via /gradio_api/info."""
    resolved_space = space_id or songs_space_id()
    if importlib.util.find_spec("gradio_client") is None:
        return {
            "configured": False,
            "reachable": False,
            "provider": HF_PROVIDER_NAME,
            "models": [],
            "default_model": None,
            "message": "gradio_client dependency is not installed on the backend.",
        }
    try:
        api_info = fetch_gradio_api_info(space_id=resolved_space, hf_token=hf_token, timeout=15.0)
        schema = parse_generation_schema(api_info)
        token_active = bool(hf_token_value(hf_token))
        auth_note = " Authenticated with HF_TOKEN." if token_active else " Public ZeroGPU queue."
        return {
            "configured": True,
            "reachable": True,
            "provider": HF_PROVIDER_NAME,
            "space_id": resolved_space,
            "models": schema["models"],
            "default_model": schema["default_model"],
            "message": f"Hugging Face Space {resolved_space} is reachable.{auth_note}",
        }
    except urllib.error.HTTPError as exc:
        return {
            "configured": True,
            "reachable": False,
            "provider": HF_PROVIDER_NAME,
            "models": [],
            "default_model": None,
            "message": f"Hugging Face Space {resolved_space} returned HTTP {exc.code}.",
        }
    except (urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError) as exc:
        return {
            "configured": True,
            "reachable": False,
            "provider": HF_PROVIDER_NAME,
            "models": [],
            "default_model": None,
            "message": f"Hugging Face Space {resolved_space} is temporarily unreachable ({type(exc).__name__}).",
        }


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


def _prune_old_jobs_locked(now: float) -> None:
    expired = [
        jid for jid, record in _SONGS_JOBS.items()
        if (now - float(record.get("updated_at", record.get("created_at", now)))) > _JOB_TTL_SECONDS
    ]
    for jid in expired:
        record = _SONGS_JOBS.pop(jid, None)
        if record:
            _close_client_safely(record.get("client"))

    if len(_SONGS_JOBS) > _MAX_TRACKED_JOBS:
        ordered = sorted(
            _SONGS_JOBS.items(),
            key=lambda item: float(item[1].get("created_at", 0.0)),
        )
        for jid, _ in ordered[: len(_SONGS_JOBS) - _MAX_TRACKED_JOBS]:
            record = _SONGS_JOBS.pop(jid, None)
            if record:
                _close_client_safely(record.get("client"))


def submit_hf_song_job(
    *,
    caption: str,
    lyrics: str,
    duration_seconds: int | float,
    language: str = "hi",
    model: str = "acestep-v15-turbo",
    vocal_style: str | None = None,
    music_style: str | None = None,
    audio_format: str = "mp3",
    space_id: str | None = None,
    hf_token: str | None = None,
) -> dict[str, Any]:
    """Submit a non-blocking song generation job to ACE-Music/Ace-Step-v1.5 via gradio_client."""
    resolved_space = space_id or songs_space_id()
    api_info = fetch_gradio_api_info(space_id=resolved_space, hf_token=hf_token, timeout=20.0)
    args, metadata = build_generation_args(
        api_info,
        caption=caption,
        lyrics=lyrics,
        duration_seconds=duration_seconds,
        language=language,
        model=model,
        vocal_style=vocal_style,
        music_style=music_style,
        audio_format=audio_format,
    )

    client = create_gradio_client(space_id=resolved_space, hf_token=hf_token)
    try:
        gradio_job = client.submit(*args, api_name="/generation_wrapper")
    except Exception:
        _close_client_safely(client)
        raise

    queue_position = None
    try:
        status_update = gradio_job.status()
        queue_position = getattr(status_update, "rank", None)
    except Exception:
        pass

    job_id = f"hf-{uuid4().hex}"
    now = time.time()
    with _JOBS_LOCK:
        _prune_old_jobs_locked(now)
        _SONGS_JOBS[job_id] = {
            "job_id": job_id,
            "gradio_job": gradio_job,
            "client": client,
            "model": metadata["model"],
            "audio_format": metadata["audio_format"],
            "duration_seconds": metadata["duration_seconds"],
            "created_at": now,
            "updated_at": now,
            "status": "queued",
            "error": "",
            "audio_path": None,
            "audio_url": None,
        }

    return {
        "job_id": job_id,
        "status": "queued",
        "queue_position": queue_position,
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
    """Extract the first generated audio filepath and any status text from /generation_wrapper output."""
    if isinstance(result, (str, Path, dict)):
        path = _extract_filepath_from_item(result)
        return (path if path and Path(path).is_file() and Path(path).stat().st_size > 0 else None), ""

    if not isinstance(result, (list, tuple)):
        return None, ""

    status_text = ""
    if len(result) > 10 and isinstance(result[10], str):
        status_text = result[10].strip()

    candidates: list[Any] = []
    # Outputs 0..7 are Sample 1..8 Audio components; output 8 is All Generated Files list.
    candidates.extend(result[:8])
    if len(result) > 8 and isinstance(result[8], (list, tuple)):
        candidates.extend(result[8])

    for candidate in candidates:
        path = _extract_filepath_from_item(candidate)
        if path and Path(path).is_file() and Path(path).stat().st_size > 0:
            return path, status_text

    return None, status_text


def format_hf_job_error(exc: Exception, has_token: bool) -> str:
    """Format an actionable, concise error message for Gradio / ZeroGPU failures."""
    raw = str(exc).strip() or type(exc).__name__
    lower = raw.lower()
    if ("zerogpu" in lower or "quota" in lower) and not has_token:
        return f"{raw[:380]} Configure HF_TOKEN on the backend to use your Hugging Face ZeroGPU quota."
    return raw[:500]


def poll_hf_song_job(job_id: str) -> dict[str, Any] | None:
    """Check the current state of a Hugging Face Space song generation job."""
    with _JOBS_LOCK:
        record = _SONGS_JOBS.get(job_id)
        if record is None:
            return None
        if record["status"] in ("succeeded", "failed"):
            return {
                "job_id": job_id,
                "status": record["status"],
                "queue_position": None,
                "error": record["error"],
                "audio_url": record["audio_url"],
                "duration_seconds": record["duration_seconds"],
                "model": record["model"],
            }
        gradio_job = record["gradio_job"]
        client = record.get("client")

    if gradio_job.done():
        error_msg = ""
        audio_path = None
        final_status = "failed"
        try:
            result = gradio_job.result(timeout=0)
            audio_path, status_text = extract_generated_audio_path(result)
            if audio_path:
                final_status = "succeeded"
            else:
                error_msg = status_text or "ACE-Step completed without returning an audio file."
        except Exception as exc:
            error_msg = format_hf_job_error(exc, has_token=bool(hf_token_value()))

        _close_client_safely(client)
        audio_url = "/api/songs/audio?" + urlencode({"job_id": job_id}) if final_status == "succeeded" else None
        with _JOBS_LOCK:
            record = _SONGS_JOBS.get(job_id)
            if record is not None:
                record["status"] = final_status
                record["error"] = error_msg[:500]
                record["audio_path"] = audio_path
                record["audio_url"] = audio_url
                record["client"] = None
                record["updated_at"] = time.time()
                return {
                    "job_id": job_id,
                    "status": final_status,
                    "queue_position": None,
                    "error": record["error"],
                    "audio_url": audio_url,
                    "duration_seconds": record["duration_seconds"],
                    "model": record["model"],
                }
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
        record["updated_at"] = time.time()
        return {
            "job_id": job_id,
            "status": mapped_status,
            "queue_position": queue_position,
            "error": error_msg,
            "audio_url": None,
            "duration_seconds": record["duration_seconds"],
            "model": record["model"],
        }


def detect_audio_media_type(file_path: Path, fallback_format: str = "mp3") -> str:
    """Detect MIME type from audio file header bytes and suffix."""
    try:
        header = file_path.read_bytes()[:16]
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

    suffix = file_path.suffix.lower()
    if suffix == ".flac":
        return "audio/flac"
    if suffix == ".wav":
        return "audio/wav"
    if suffix == ".ogg":
        return "audio/ogg"
    if suffix == ".mp3" or fallback_format.lower() == "mp3":
        return "audio/mpeg"
    return f"audio/{fallback_format.lower()}"


def read_hf_song_audio(job_id: str) -> tuple[bytes, str] | None:
    """Return (bytes, media_type) for a completed Hugging Face Space song job."""
    with _JOBS_LOCK:
        record = _SONGS_JOBS.get(job_id)
        if record is None:
            return None
        audio_path_str = record.get("audio_path")
        fallback_fmt = record.get("audio_format") or "mp3"

    if not audio_path_str:
        return None
    audio_path = Path(audio_path_str)
    if not audio_path.is_file():
        return None
    data = audio_path.read_bytes()
    if not data:
        return None
    return data, detect_audio_media_type(audio_path, fallback_format=fallback_fmt)
