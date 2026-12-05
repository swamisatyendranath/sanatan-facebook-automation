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

DEFAULT_HF_SONGS_SPACE = "Reubencf/Kiku-ACE-Step-15"
DEFAULT_HF_FALLBACK_SPACES = ("Sukhjitraja/ACE-Step", "Reubencf/Kiku-ACE-Step")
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
    """Return the configured primary Hugging Face Space ID for Songs Studio."""
    return (
        os.getenv("ACESTEP_SPACE_ID", "").strip()
        or os.getenv("HF_SONGS_SPACE", "").strip()
        or DEFAULT_HF_SONGS_SPACE
    )


def songs_space_candidates(space_id: str | None = None) -> list[str]:
    """Return ordered Hugging Face Space IDs (primary followed by verified fallbacks)."""
    if space_id:
        return [space_id.strip()]
    override = os.getenv("ACESTEP_SPACE_ID", "").strip() or os.getenv("HF_SONGS_SPACE", "").strip()
    fallback_env = os.getenv("ACESTEP_FALLBACK_SPACES", "").strip()
    if override:
        raw_list = [override] + ([s.strip() for s in fallback_env.split(",") if s.strip()] if fallback_env else [])
    else:
        fallbacks = (
            [s.strip() for s in fallback_env.split(",") if s.strip()]
            if fallback_env
            else list(DEFAULT_HF_FALLBACK_SPACES)
        )
        raw_list = [DEFAULT_HF_SONGS_SPACE, *fallbacks]

    deduped: list[str] = []
    for item in raw_list:
        if item and item not in deduped:
            deduped.append(item)
    return deduped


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
    if py_type in ("int", "float") or component in ("number", "slider"):
        default = param.get("parameter_default")
        return 0 if default is None else default
    if py_type == "str":
        return "" if param.get("parameter_default") is None else param["parameter_default"]
    return param.get("parameter_default")


def _is_instrumental_request(vocal_style: str | None, lyrics: str = "") -> bool:
    vocal = (vocal_style or "").strip().lower()
    cleaned_lyrics = (lyrics or "").strip().lower()
    return "instrumental" in vocal or cleaned_lyrics in ("[instrumental]", "instrumental")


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
    elif isinstance(named.get("/generate"), dict) and isinstance(named["/generate"].get("parameters"), list):
        api_name = "/generate"
        endpoint = named["/generate"]
    elif isinstance(named.get("/__call__"), dict) and isinstance(named["/__call__"].get("parameters"), list):
        api_name = "/__call__"
        endpoint = named["/__call__"]
    else:
        raise ValueError("ACE-Step Space generation endpoint was not found in /gradio_api/info.")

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

    if api_name in ("/song", "/instrumental") and not models:
        models = ["acestep-v15-turbo"]
        default_model = "acestep-v15-turbo"
        if not audio_formats:
            audio_formats = ["wav"]
    elif api_name in ("/__call__", "/generate") and not models:
        models = ["ace-step-v1"]
        default_model = "ace-step-v1"
        if not audio_formats:
            audio_formats = ["wav"] if api_name == "/generate" else ["mp3"]

    return {
        "api_name": api_name,
        "parameters": parameters,
        "returns": endpoint.get("returns", []),
        "models": models or ["acestep-v15-xl-turbo", "acestep-v15-turbo"],
        "default_model": default_model or "acestep-v15-xl-turbo",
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
    """Build positional arguments for the target Space generation endpoint from /gradio_api/info."""
    schema = parse_generation_schema(api_info, vocal_style=vocal_style, lyrics=lyrics)
    full_prompt = compose_song_prompt(caption, vocal_style=vocal_style, music_style=music_style)
    clean_lyrics = (lyrics or "").strip()

    chosen_model = (model or "").strip()
    if chosen_model not in schema["models"]:
        chosen_model = schema["default_model"]

    chosen_language = resolve_space_vocal_language(language, schema["languages"])
    chosen_format = resolve_space_audio_format(audio_format, schema["audio_formats"])
    duration_value = float(duration_seconds)

    args: list[Any] = []
    api_name = schema["api_name"]
    for param in schema["parameters"]:
        pname = (param.get("parameter_name") or "").strip()
        label = (param.get("label") or "").strip()
        enum_vals = _param_enum(param)
        value = _param_default_value(param)

        if api_name in ("/song", "/instrumental"):
            if pname in ("style", "prompt") or label == "Style":
                value = full_prompt[:512]
            elif pname == "lyrics" or label == "Lyrics":
                value = clean_lyrics[:4096]
            elif pname == "duration" or label.startswith("Length"):
                value = duration_value
            elif pname == "seed" or label == "Seed":
                value = -1
            elif pname == "meta_json":
                value = ""
            elif pname == "steps":
                value = 8
            elif pname == "guidance":
                value = 7
        elif api_name == "/generate":
            if pname == "prompt" or label == "Style":
                value = full_prompt
            elif pname == "lyrics" or label == "Lyrics":
                value = clean_lyrics
            elif pname == "duration" or label.startswith("Length"):
                value = duration_value
            elif pname == "seed" or label == "Seed":
                value = -1
        elif api_name == "/__call__":
            if pname == "audio_duration" or label == "Audio Duration":
                value = duration_value
            elif pname == "prompt" or label == "Tags":
                value = full_prompt
            elif pname == "lyrics" or label == "Lyrics":
                value = clean_lyrics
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
            elif label == "Vocal Language":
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
                value = True
            elif label == "Seed":
                value = "-1"
            elif enum_vals == ["text2music", "repaint", "cover"]:
                value = "text2music"

        args.append(value)

    metadata = {
        "api_name": api_name,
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
    candidates = songs_space_candidates(space_id)
    if importlib.util.find_spec("gradio_client") is None:
        return {
            "configured": False,
            "reachable": False,
            "provider": HF_PROVIDER_NAME,
            "models": [],
            "default_model": None,
            "message": "gradio_client dependency is not installed on the backend.",
        }

    token_active = bool(hf_token_value(hf_token))
    auth_note = " Authenticated with HF_TOKEN." if token_active else " Public ZeroGPU queue."
    last_message = f"Hugging Face Space {candidates[0]} is temporarily unreachable."

    for candidate in candidates:
        try:
            api_info = fetch_gradio_api_info(space_id=candidate, hf_token=hf_token, timeout=15.0)
            schema = parse_generation_schema(api_info)
            fallback_note = f" ({len(candidates) - 1} fallback Space(s) configured.)" if len(candidates) > 1 else ""
            return {
                "configured": True,
                "reachable": True,
                "provider": HF_PROVIDER_NAME,
                "space_id": candidate,
                "models": schema["models"],
                "default_model": schema["default_model"],
                "message": f"Hugging Face Space {candidate} is reachable.{auth_note}{fallback_note}",
            }
        except urllib.error.HTTPError as exc:
            last_message = f"Hugging Face Space {candidate} returned HTTP {exc.code}."
        except (urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError) as exc:
            last_message = f"Hugging Face Space {candidate} is temporarily unreachable ({type(exc).__name__})."

    return {
        "configured": True,
        "reachable": False,
        "provider": HF_PROVIDER_NAME,
        "models": [],
        "default_model": None,
        "message": last_message,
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


def _submit_on_candidate_list(
    candidates: list[str],
    *,
    start_index: int,
    request_params: dict[str, Any],
    hf_token: str | None = None,
) -> dict[str, Any]:
    """Submit a generation job to the first working Space from candidates[start_index:]."""
    last_exc: Exception | None = None
    for idx in range(start_index, len(candidates)):
        candidate = candidates[idx]
        client = None
        try:
            api_info = fetch_gradio_api_info(space_id=candidate, hf_token=hf_token, timeout=20.0)
            args, metadata = build_generation_args(api_info, **request_params)
            api_name = metadata["api_name"]
            already_initialized = is_space_already_initialized(space_id=candidate, hf_token=hf_token)

            client = create_gradio_client(space_id=candidate, hf_token=hf_token)
            init_status = ""
            if not already_initialized:
                try:
                    init_status = initialize_hf_space_service(client, api_info, model=metadata["model"]) or ""
                except Exception as exc:
                    init_status = str(exc).strip()[:300]
            gradio_job = client.submit(*args, api_name=api_name)

            queue_position = None
            try:
                queue_position = getattr(gradio_job.status(), "rank", None)
            except Exception:
                pass

            return {
                "candidate_index": idx,
                "space_id": candidate,
                "client": client,
                "gradio_job": gradio_job,
                "api_info": api_info,
                "api_name": api_name,
                "generation_args": args,
                "metadata": metadata,
                "init_status": init_status,
                "queue_position": queue_position,
            }
        except Exception as exc:
            _close_client_safely(client)
            last_exc = exc

    assert last_exc is not None
    raise last_exc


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
    """Submit a non-blocking song generation job to the primary ACE-Step Space with fallback."""
    candidates = songs_space_candidates(space_id)
    request_params = {
        "caption": caption,
        "lyrics": lyrics,
        "duration_seconds": duration_seconds,
        "language": language,
        "model": model,
        "vocal_style": vocal_style,
        "music_style": music_style,
        "audio_format": audio_format,
    }
    submission = _submit_on_candidate_list(
        candidates,
        start_index=0,
        request_params=request_params,
        hf_token=hf_token,
    )
    metadata = submission["metadata"]

    job_id = f"hf-{uuid4().hex}"
    now = time.time()
    with _JOBS_LOCK:
        _prune_old_jobs_locked(now)
        _SONGS_JOBS[job_id] = {
            "job_id": job_id,
            "gradio_job": submission["gradio_job"],
            "client": submission["client"],
            "space_id": submission["space_id"],
            "candidate_spaces": candidates,
            "candidate_index": submission["candidate_index"],
            "request_params": request_params,
            "hf_token": hf_token_value(hf_token),
            "api_info": submission["api_info"],
            "api_name": submission["api_name"],
            "generation_args": submission["generation_args"],
            "init_status": submission["init_status"],
            "retried_init": False,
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
        "queue_position": submission["queue_position"],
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
    if len(result) > 10 and isinstance(result[10], str) and result[10].strip():
        status_text = result[10].strip()
    elif len(result) > 9 and isinstance(result[9], str) and result[9].strip():
        status_text = result[9].strip()

    candidates: list[Any] = []
    # Outputs 0..7 are Sample 1..8 Audio components; output 8 is All Generated Files list.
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
        retried_init = bool(record.get("retried_init"))
        api_info = record.get("api_info")
        api_name = record.get("api_name") or "/generation_wrapper"
        generation_args = record.get("generation_args")
        model = record.get("model")
        space_id = record.get("space_id")
        candidate_spaces = record.get("candidate_spaces") or ([space_id] if space_id else [])
        candidate_index = int(record.get("candidate_index", 0))
        request_params = record.get("request_params")
        hf_token = record.get("hf_token")
        init_status = record.get("init_status") or ""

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
                        return {
                            "job_id": job_id,
                            "status": "queued",
                            "queue_position": queue_position,
                            "error": "",
                            "audio_url": None,
                            "duration_seconds": record["duration_seconds"],
                            "model": record["model"],
                        }
            except Exception as retry_exc:
                error_msg = f"{error_msg} (Retry after init failed: {format_hf_job_error(retry_exc, has_token=bool(hf_token_value(hf_token)))})"
                client = retry_client

        if (
            final_status == "failed"
            and request_params
            and candidate_index + 1 < len(candidate_spaces)
        ):
            _close_client_safely(client)
            client = None
            try:
                fallback = _submit_on_candidate_list(
                    candidate_spaces,
                    start_index=candidate_index + 1,
                    request_params=request_params,
                    hf_token=hf_token,
                )
                fb_meta = fallback["metadata"]
                with _JOBS_LOCK:
                    record = _SONGS_JOBS.get(job_id)
                    if record is not None:
                        record["gradio_job"] = fallback["gradio_job"]
                        record["client"] = fallback["client"]
                        record["space_id"] = fallback["space_id"]
                        record["candidate_index"] = fallback["candidate_index"]
                        record["api_info"] = fallback["api_info"]
                        record["api_name"] = fallback["api_name"]
                        record["generation_args"] = fallback["generation_args"]
                        record["init_status"] = fallback["init_status"]
                        record["retried_init"] = False
                        record["model"] = fb_meta["model"]
                        record["audio_format"] = fb_meta["audio_format"]
                        record["status"] = "queued"
                        record["error"] = ""
                        record["updated_at"] = time.time()
                        return {
                            "job_id": job_id,
                            "status": "queued",
                            "queue_position": fallback["queue_position"],
                            "error": "",
                            "audio_url": None,
                            "duration_seconds": record["duration_seconds"],
                            "model": record["model"],
                        }
            except Exception as fallback_exc:
                error_msg = f"{error_msg} (Fallback Space failed: {format_hf_job_error(fallback_exc, has_token=bool(hf_token_value(hf_token)))})"

        if final_status == "failed" and is_uninitialized_model_error(error_msg) and init_status:
            if any(tok in init_status.lower() for tok in ("error", "not found", "expired", "❌")):
                error_msg = f"{error_msg} (Space init: {init_status})"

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
