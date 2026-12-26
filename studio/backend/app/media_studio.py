"""Resilient multi-provider image generation, prompt enhancement, upscaling, and async I2V animation helpers."""
from __future__ import annotations

import base64
import binascii
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from .songs_studio import (
    _close_client_safely,
    _extract_filepath_from_item,
    _find_ffmpeg_exe,
    _inspect_live_client_api_info,
    _is_quota_or_rate_limit_error,
    _ordered_indexed_tokens,
    _param_default_value,
    _record_token_event,
    create_gradio_client,
    fetch_gradio_api_info,
    hf_tokens_list,
)

logger = logging.getLogger(__name__)

DEFAULT_CLOUDFLARE_IMAGE_MODELS = (
    "@cf/black-forest-labs/flux-2-dev",
    "@cf/leonardo/lucid-origin",
    "@cf/stabilityai/stable-diffusion-xl-base-1.0",
    "@cf/black-forest-labs/flux-2-klein-9b",
)
DEFAULT_CLOUDFLARE_IMAGE_MODEL = DEFAULT_CLOUDFLARE_IMAGE_MODELS[0]
DEFAULT_GEMINI_IMAGE_MODELS = (
    "gemini-2.5-flash-image",
    "imagen-3.0-generate-002",
    "imagen-4.0-generate-001",
    "imagen-4.0-fast-generate-001",
    "gemini-2.0-flash-exp-image-generation",
)
DEFAULT_GEMINI_ENHANCE_MODELS = (
    "gemini-3.5-flash",
    "gemini-2.5-flash",
)
DEFAULT_POLLINATIONS_IMAGE_MODELS = (
    "gptimage",
    "flux",
)
DEFAULT_NVIDIA_IMAGE_MODELS = (
    "black-forest-labs/flux.1-dev",
    "black-forest-labs/flux.1-schnell",
)
DEFAULT_HF_HIGH_DETAIL_MODELS = (
    "black-forest-labs/FLUX.1-dev",
    "Qwen/Qwen-Image",
    "stabilityai/stable-diffusion-3.5-large",
)
DEFAULT_HF_IMAGE_MODELS = DEFAULT_HF_HIGH_DETAIL_MODELS
DEFAULT_HF_HIGH_DETAIL_SPACES = (
    "Qwen/Qwen-Image-2512",
    "Qwen/Qwen-Image",
    "black-forest-labs/FLUX.1-dev",
)
DEFAULT_HF_IMAGE_SPACES = DEFAULT_HF_HIGH_DETAIL_SPACES
IMAGE_MODEL_CHOICES: dict[str, str] = {
    "auto": "Auto Best (NVIDIA FLUX.1-dev -> Google Imagen 3 / Gemini Image -> Cloudflare -> Pollinations)",
    "gemini_imagen": "Google Imagen 3 / Gemini Image",
    "nvidia": "NVIDIA NIM • FLUX.1-dev -> FLUX.1-schnell",
    "cloudflare": "Cloudflare • FLUX.2-dev",
    "pollinations": "Pollinations AI • FLUX / GPTImage",
}
DEFAULT_HF_UPSCALE_SPACES = (
    "ai-forever/Real-ESRGAN",
    "doevent/Face-Real-ESRGAN",
)
LTX_VIDEO_SPACES = (
    "Lightricks/LTX-2",
    "Lightricks/ltx-video-distilled",
)
WAN_VIDEO_SPACES = (
    "zerogpu-aoti/wan2-2-fp8da-aoti-faster",
    "Wan-AI/Wan2.2-I2V-A14B",
    "multimodalart/Wan2-1-I2V-14B",
)
DEFAULT_HF_VIDEO_SPACES = (*LTX_VIDEO_SPACES, *WAN_VIDEO_SPACES)
VIDEO_ENGINE_CHOICES: dict[str, str] = {
    "auto_cinematic": "Auto Cinematic (LTX-2.5 -> Wan 2.2)",
    "ltx_2_5_motion": "LTX-2.5 / LTX-2 Motion",
    "wan_2_2_realism": "Wan 2.2 I2V 14B Realism",
}

ASPECT_RATIO_DIMENSIONS: dict[str, tuple[int, int]] = {
    "9:16": (768, 1365),
    "16:9": (1365, 768),
    "1:1": (1024, 1024),
    "4:5": (896, 1120),
}

IMAGE_STYLE_PRESETS: dict[str, dict[str, str]] = {
    "photorealistic_mythology": {
        "label": "Photorealistic Mythology",
        "suffix": (
            "photorealistic live-action Indian mythological feature-film still, real human performer, "
            "lifelike skin texture, natural eyes and hands, handcrafted textiles and antique aged metal ornaments, "
            "anamorphic cinema lens depth, dramatic motivated lighting, subtle film grain, restrained cinematic grade"
        ),
        "negative": "cartoon, anime, illustration, painting, plastic skin, CGI, collage, split panel, text, watermark, logo, extra limbs, deformed hands",
    },
    "devotional_oil_painting": {
        "label": "Devotional Oil Painting",
        "suffix": (
            "classical Indian devotional oil painting inspired by Raja Ravi Varma, rich luminous impasto brushwork, "
            "warm golden diya chiaroscuro, royal temple silk drapery, expressive serene eyes, museum canvas texture"
        ),
        "negative": "3D render, CGI, digital vector flat art, neon cyber aesthetic, blurry, collage, text, watermark, extra fingers",
    },
    "traditional_indian_miniature": {
        "label": "Traditional Indian Miniature",
        "suffix": (
            "authentic traditional Pahari, Kangra, and Rajasthani Indian miniature painting, delicate fine brush linework, "
            "natural mineral pigments, ornate gold-leaf border accents, classical sacred courtyard composition"
        ),
        "negative": "3D CGI, modern photography, bokeh blur, western comic style, neon, text, watermark, deformed anatomy",
    },
    "cinematic_documentary": {
        "label": "Cinematic Documentary",
        "suffix": (
            "high-end Indian spiritual documentary photograph, natural golden-hour temple courtyard daylight, "
            "authentic weathered stone and brass bell textures, candid reverent atmosphere, 35mm cinema optics"
        ),
        "negative": "cartoon, anime, heavy CGI gloss, plastic skin, neon fantasy armor, text, watermark, collage",
    },
    "spiritual_3d_unreal": {
        "label": "Spiritual 3D Unreal",
        "suffix": (
            "epic Unreal Engine 5 devotional cinema still, volumetric golden divine light shafts, "
            "intricate carved golden temple architecture, detailed fabric simulation, 8K octanerender clarity"
        ),
        "negative": "low-poly, flat 2D sketch, muddy textures, pixelated, text, watermark, collage, deformed face",
    },
    "divine_watercolor": {
        "label": "Divine Watercolor",
        "suffix": (
            "ethereal luminous Indian devotional watercolor and ink wash artwork, soft saffron and indigo pigment blooms, "
            "delicate expressive ink contours, textured handmade paper grain, tranquil sacred glow"
        ),
        "negative": "harsh photorealistic flash, 3D plastic CGI, heavy dark mud, text, watermark, collage, extra limbs",
    },
    "flat_2d_storybook": {
        "label": "Flat 2D Storybook / Comic",
        "suffix": (
            "clean flat 2D Indian devotional storybook illustration, expressive crisp dark ink outlines, "
            "warm cel-shaded flat color palette, charming hand-drawn comic storytelling aesthetic, "
            "consistent stylized character proportions, clear readable silhouettes, gentle layered illustrated background"
        ),
        "negative": "photorealistic, live-action photo, 3D render, CGI, plastic skin, blurry photography, text, watermark, logo, extra limbs, deformed hands",
    },
}


def is_photorealistic_style(style_preset: str) -> bool:
    return style_preset in ("photorealistic_mythology", "cinematic_documentary")

CAMERA_MOTION_PROMPTS: dict[str, str] = {
    "dolly_push_in": "smooth controlled cinematic dolly push-in towards the subject, rich foreground-to-background parallax",
    "pan_left_to_right": "steady graceful horizontal camera pan from left to right across the sacred scene",
    "orbit_around_deity": "slow reverent semicircular camera orbit around the central deity or character",
    "crane_tilt_up": "smooth uplifting crane tilt upward from sacred feet or altar towards radiant face and sky",
    "gentle_breathing_ambient": "steady locked camera, gentle natural breathing motion, flowing cloth, softly flickering diyas and rising incense",
}

_STUDIO_JOBS: dict[str, dict[str, Any]] = {}
_STUDIO_JOBS_LOCK = threading.Lock()
_MAX_STUDIO_JOBS = 12
_STUDIO_JOB_TTL_SECONDS = 1200
_STUDIO_JOBS_DIR = Path(tempfile.gettempdir()) / "sanatan_studio_video_jobs"


def resolve_cloudflare_image_models() -> list[str]:
    """Return ordered Cloudflare Workers AI image models, keeping flux-2-klein-9b last behind higher-detail models."""
    out: list[str] = []
    override = os.getenv("CLOUDFLARE_IMAGE_MODELS", "").strip()
    if override:
        for item in re.split(r"[,;\s]+", override):
            cleaned = item.strip()
            if cleaned and cleaned != "@cf/black-forest-labs/flux-1-schnell" and cleaned not in out:
                out.append(cleaned)
    configured = os.getenv("CLOUDFLARE_IMAGE_MODEL", "").strip()
    if (
        configured
        and configured not in ("@cf/black-forest-labs/flux-1-schnell", "@cf/black-forest-labs/flux-2-klein-9b")
        and configured not in out
    ):
        out.insert(0, configured)
    for model in DEFAULT_CLOUDFLARE_IMAGE_MODELS:
        if model not in out:
            out.append(model)
    if "@cf/black-forest-labs/flux-2-klein-9b" in out:
        out = [m for m in out if m != "@cf/black-forest-labs/flux-2-klein-9b"] + [
            "@cf/black-forest-labs/flux-2-klein-9b"
        ]
    return out


def resolve_cloudflare_image_model() -> str:
    return resolve_cloudflare_image_models()[0]


def _allow_flux_schnell(model_choice: str) -> bool:
    return model_choice == "flux_1_schnell" or os.getenv("ALLOW_FLUX_SCHNELL", "").strip().lower() in ("1", "true", "yes")


def hf_image_models(model_choice: str = "auto_best") -> list[str]:
    override = os.getenv("HF_IMAGE_MODELS", "").strip()
    base = [m.strip() for m in re.split(r"[,;\s]+", override) if m.strip()] if override else list(DEFAULT_HF_IMAGE_MODELS)
    if model_choice == "qwen_image_2512":
        # Qwen-Image-2512 is not currently served by HF's hf-inference provider.
        # Use its official ZeroGPU Space only; never send it to the generic Router.
        return []
    if model_choice == "flux_2_dev":
        preferred = ["black-forest-labs/FLUX.1-dev", "stabilityai/stable-diffusion-3.5-large"]
    elif model_choice == "flux_1_schnell":
        preferred = ["black-forest-labs/FLUX.1-schnell"]
    else:
        preferred = []
    out: list[str] = []
    for item in [*preferred, *base]:
        if item and item not in out:
            out.append(item)
    if not _allow_flux_schnell(model_choice):
        out = [m for m in out if m != "black-forest-labs/FLUX.1-schnell"]
    return out


def hf_image_spaces(model_choice: str = "auto_best") -> list[str]:
    override = os.getenv("HF_IMAGE_SPACES", "").strip()
    base = [s.strip() for s in re.split(r"[,;\s]+", override) if s.strip()] if override else list(DEFAULT_HF_IMAGE_SPACES)
    if model_choice == "qwen_image_2512":
        # Do not append any other Space or legacy model for an explicit Qwen request.
        return ["Qwen/Qwen-Image-2512"]
    elif model_choice == "flux_2_dev":
        preferred = ["black-forest-labs/FLUX.1-dev"]
    elif model_choice == "flux_1_schnell":
        preferred = ["black-forest-labs/FLUX.1-schnell"]
    else:
        preferred = ["Qwen/Qwen-Image-2512", "Qwen/Qwen-Image"]
    out: list[str] = []
    for sp in [*preferred, *base]:
        if sp and sp not in out:
            out.append(sp)
    if not _allow_flux_schnell(model_choice):
        out = [s for s in out if s != "black-forest-labs/FLUX.1-schnell"]
    return out


def hf_upscale_spaces() -> list[str]:
    override = os.getenv("HF_UPSCALE_SPACES", "").strip()
    if override:
        spaces = [s.strip() for s in override.split(",") if s.strip()]
        if spaces:
            return spaces
    return list(DEFAULT_HF_UPSCALE_SPACES)


def hf_video_spaces(video_engine: str = "auto_cinematic") -> list[str]:
    out: list[str] = []
    primary = os.getenv("HF_VIDEO_SPACE", "").strip()
    if primary:
        out.append(primary)
    override = os.getenv("HF_VIDEO_SPACES", "").strip()
    for part in override.split(","):
        cleaned = part.strip()
        if cleaned and cleaned not in out:
            out.append(cleaned)

    if video_engine == "wan_2_2_realism":
        engine_order = [*WAN_VIDEO_SPACES, *LTX_VIDEO_SPACES]
    else:
        engine_order = [*LTX_VIDEO_SPACES, *WAN_VIDEO_SPACES]

    for sp in engine_order:
        if sp not in out:
            out.append(sp)
    return out


def nvidia_api_keys_list() -> list[str]:
    """Return ordered, deduplicated NVIDIA NIM keys from NVIDIA_API_KEYS and NVIDIA_API_KEY."""
    out: list[str] = []
    for raw in (os.getenv("NVIDIA_API_KEYS", ""), os.getenv("NVIDIA_API_KEY", "")):
        for item in re.split(r"[,;\s]+", raw.strip()):
            cleaned = item.strip()
            if cleaned and cleaned not in out:
                out.append(cleaned)
    return out


def gemini_api_keys_list() -> list[str]:
    """Return ordered, deduplicated Gemini API keys from GEMINI_API_KEYS and GEMINI_API_KEY."""
    out: list[str] = []
    for raw in (os.getenv("GEMINI_API_KEYS", ""), os.getenv("GEMINI_API_KEY", "")):
        for item in re.split(r"[,;\s]+", raw.strip()):
            cleaned = item.strip()
            if cleaned and cleaned not in out:
                out.append(cleaned)
    return out


def get_studio_media_status() -> dict[str, Any]:
    """Return provider readiness, fallback models, presets, and active video/upscale options."""
    cf_configured = bool(os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip() and os.getenv("CLOUDFLARE_API_TOKEN", "").strip())
    nvidia_keys = nvidia_api_keys_list()
    nvidia_configured = bool(nvidia_keys)
    gemini_keys = gemini_api_keys_list()
    gemini_configured = bool(gemini_keys)
    tokens = hf_tokens_list()
    cf_model = resolve_cloudflare_image_model()
    video_spaces = hf_video_spaces()
    primary_provider = (
        "NVIDIA NIM"
        if nvidia_configured
        else (
            "Google Gemini / Imagen"
            if gemini_configured
            else ("Cloudflare Workers AI" if cf_configured else "Pollinations AI")
        )
    )
    primary_model = (
        DEFAULT_NVIDIA_IMAGE_MODELS[0]
        if nvidia_configured
        else (
            DEFAULT_GEMINI_IMAGE_MODELS[0]
            if gemini_configured
            else (cf_model if cf_configured else f"pollinations/{DEFAULT_POLLINATIONS_IMAGE_MODELS[0]}")
        )
    )
    return {
        "image_generation_configured": True,
        "nvidia_configured": nvidia_configured,
        "nvidia_keys_count": len(nvidia_keys),
        "nvidia_image_models": list(DEFAULT_NVIDIA_IMAGE_MODELS),
        "gemini_image_configured": gemini_configured,
        "gemini_keys_count": len(gemini_keys),
        "gemini_image_models": list(DEFAULT_GEMINI_IMAGE_MODELS),
        "gemini_enhance_models": list(DEFAULT_GEMINI_ENHANCE_MODELS),
        "pollinations_configured": True,
        "pollinations_api_key_configured": bool(os.getenv("POLLINATIONS_API_KEY", "").strip()),
        "pollinations_models": list(DEFAULT_POLLINATIONS_IMAGE_MODELS),
        "cloudflare_configured": cf_configured,
        "cloudflare_models": resolve_cloudflare_image_models(),
        "hf_tokens_configured": bool(tokens),
        "hf_fallback_configured": bool(tokens),
        "hf_tokens_count": len(tokens),
        "hf_image_models": hf_image_models(),
        "hf_image_spaces": hf_image_spaces(),
        "image_model_choices": [{"id": k, "label": v} for k, v in IMAGE_MODEL_CHOICES.items()],
        "reference_image_generation_configured": bool(cf_configured or gemini_configured),
        "reference_image_model": cf_model if cf_configured else "gemini-2.5-flash-image",
        "provider": primary_provider,
        "model": primary_model,
        "image_model_quality": "NVIDIA FLUX.1-dev (28 steps, 90s) -> Google Imagen 3 / Gemini Image -> Cloudflare FLUX.2-dev -> Pollinations",
        "image_model_billing_note": "High-precision devotional pipeline prioritizing NVIDIA FLUX.1-dev and Google Imagen 3 / Gemini Image.",
        "free_daily_neuron_allocation": 10000,
        "style_presets": [{"id": k, "label": v["label"]} for k, v in IMAGE_STYLE_PRESETS.items()],
        "aspect_ratios": list(ASPECT_RATIO_DIMENSIONS.keys()),
        "upscale_scales": [2, 4],
        "camera_motions": list(CAMERA_MOTION_PROMPTS.keys()),
        "video_engine_choices": [{"id": k, "label": v} for k, v in VIDEO_ENGINE_CHOICES.items()],
        "video_rendering": "browser_webm_draft",
        "ai_video_provider_integrated": True,
        "ai_video_async_jobs": True,
        "ai_video_queue_type": "async_multi_token_zerogpu",
        "ai_video_provider": "Hugging Face ZeroGPU",
        "ai_video_model": video_spaces[0],
        "ai_video_spaces": video_spaces,
        "ai_video_requires_user_token": bool(tokens),
        "voiceover_generation_configured": gemini_configured,
        "prompt_enhancer_configured": True,
        "voiceover_provider": "Gemini TTS",
    }


def _decode_base64_image_data_url(data_url: str, *, max_bytes: int = 12_000_000) -> tuple[bytes, str]:
    cleaned = (data_url or "").strip()
    if not cleaned.startswith("data:image/") or ";base64," not in cleaned:
        raise ValueError("Image data must be a valid base64 data:image/... URI.")
    header, encoded = cleaned.split(",", 1)
    mime_type = header[5:].split(";", 1)[0].strip().lower() or "image/jpeg"
    raw = base64.b64decode(encoded, validate=True)
    if not raw or len(raw) > max_bytes:
        raise ValueError(f"Image payload exceeds limit or is empty ({len(raw)} bytes).")
    return raw, mime_type


def _validate_generated_image_bytes(raw: bytes) -> tuple[bool, str]:
    """Reject corrupt or effectively all-black provider outputs before returning them."""
    if not raw or len(raw) <= 256:
        return False, "empty or undersized image payload"
    try:
        from PIL import Image, ImageStat  # type: ignore
    except ImportError:
        if raw.startswith(b"\x89PNG\r\n\x1a\n") or raw.startswith(b"\xff\xd8\xff") or (raw.startswith(b"RIFF") and raw[8:12] == b"WEBP"):
            return True, ""
        return False, "unrecognized image signature"
    try:
        with Image.open(BytesIO(raw)) as image:
            image.verify()
        with Image.open(BytesIO(raw)) as image:
            image = image.convert("RGB")
            image.thumbnail((96, 96))
            extrema = image.getextrema()
            # Only reject truly near-zero, near-uniform frames; legitimate dark
            # devotional/night scenes must remain valid.
            if all(high <= 2 for low, high in extrema):
                return False, "provider returned an all-black image"
            stats = ImageStat.Stat(image)
            if max(stats.mean) <= 1.0 and max(stats.stddev) <= 0.75:
                return False, "provider returned an almost-black uniform image"
    except Exception as exc:
        return False, f"invalid image bytes: {type(exc).__name__}: {str(exc)[:120]}"
    return True, ""


def _detect_image_mime(raw: bytes, fallback: str = "image/jpeg") -> str:
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
        return "image/webp"
    return fallback


_DEITY_ATTIRE_RE = re.compile(
    r"\b(?:shiva|mahadev|bholenath|ram|rama|krishna|hanuman|ganesha|ganesh|vishnu|narayan|"
    r"durga|kali|lakshmi|saraswati|parvati|sita|radha|surya|indra|deity|god|goddess)\b",
    re.IGNORECASE,
)
_ATTIRE_NEGATIVE_GUARD = (
    "nude, naked, bare anatomy, bare chest, shirtless, topless, nsfw, exposed skin, suggestive, partial nudity"
)


def _deity_art_direction(prompt: str) -> tuple[str, str]:
    """Add tradition-aware visual direction without replacing the creator's own prompt."""
    text = " ".join((prompt or "").strip().split())
    deity_rules = (
        (
            r"\b(?:shiva|mahadev|mahadeva|bholenath|neelkanth|nilkanth|pashupati|shankar)\b",
            "Depict Lord Shiva with unmistakable, reverent Shaiva iconography: a timeless divine presence, not a generic fashion-model or actor portrait; ash-blue or cool blue-grey skin with natural sacred-ash texture; clearly readable three horizontal Tripundra lines and a distinct third eye centered on the forehead; long matted jata gathered in a high jatamakuta with a luminous crescent moon and a delicate, visible stream of Ganga flowing naturally from the locks; calm compassionate face and meditative half-closed eyes; subtle Neelakantha blue throat; Vasuki naturally coiled around the neck; authentic layered rudraksha malas; tiger-skin vastra with modest saffron dhoti. SCENE COMPOSITION: create a complete sacred environment, not an isolated character portrait. Show Shiva seated in serene meditation on a natural stone tiger-skin asana at Mount Kailash; include Nandi the white bull clearly visible beside him in the foreground, a sacred black Shiva lingam with tripundra and Om marking adorned with fresh flowers, a small glowing brass diya and a traditional kalash nearby, and a tall trishul with damaru placed respectfully to one side. Surround them with majestic snow-covered Himalayan peaks, a subtle flowing stream, soft clouds and atmospheric depth. Keep Shiva as the dominant focal subject while Nandi and the worship elements remain clearly visible and correctly proportioned. Keep every sacred attribute anatomically coherent and readable. Integrate a subtle radiant aura into motivated cinematic lighting, not as a pasted graphic. Use a wide environmental composition with layered foreground, middle-ground and background, lifelike skin, fur, fabric, stone and brass textures, controlled highlights, rich but natural devotional color grading. Avoid tight headshots, waist-up crops, empty studio-like backgrounds, and fashion-poster posing."
        ),
        (
            r"\b(?:vishnu|narayan|narayana|krishna|rama|ram)\b",
            "Preserve unmistakable traditional Vaishnava iconography and sacred attributes accurately; serene compassionate divine expression, authentic Indian devotional costume and ornaments, coherent hands and attributes, refined luminous aura, majestic feature-film composition and realistic materials. Avoid generic fantasy styling or modern fashion-model appearance."
        ),
        (
            r"\b(?:durga|mahakali|kali|parvati|lakshmi|saraswati)\b",
            "Preserve unmistakable traditional Shakta iconography, accurate sacred attributes and hand positions, dignified powerful compassionate expression, authentic Indian textiles and ornaments, coherent anatomy, refined divine aura and majestic devotional feature-film composition. Avoid generic fantasy armor or distorted hands."
        ),
        (
            r"\b(?:ganesha|ganesh|ganapati)\b",
            "Depict Lord Ganesha with a naturally integrated elephant head, expressive gentle eyes, accurate trunk and tusks, traditional crown and ornaments, authentic Indian devotional attire, coherent sacred attributes and hands, warm divine aura, richly detailed devotional feature-film composition. Avoid mascot, toy, or cartoon styling."
        ),
        (
            r"\b(?:hanuman|maruti|anjaneya)\b",
            "Depict Lord Hanuman with dignified traditional vanara features, compassionate strength, authentic sacred ornaments and dhoti, accurate gada when requested, coherent anatomy and hands, reverent divine aura, and majestic devotional feature-film composition. Avoid cartoon, mascot, or generic human-superhero styling."
        ),
    )
    for pattern, direction in deity_rules:
        if re.search(pattern, text, re.IGNORECASE):
            return direction, (
                "generic fashion model, actor cosplay, modern fashion, western fantasy armor, "
                "generic superhero, inaccurate deity iconography, misplaced third eye, malformed sacred symbols, "
                "distorted hands, extra fingers, extra limbs, duplicated ornaments"
            )
    return "", ""


def _compose_styled_image_prompt(
    *,
    prompt: str,
    style_preset: str,
    aspect_ratio: str,
    negative_prompt: str,
    reference_images: list[str],
    reference_labels: list[str],
    reference_weight: float,
) -> tuple[str, str]:
    preset_cfg = IMAGE_STYLE_PRESETS.get(style_preset) or IMAGE_STYLE_PRESETS["photorealistic_mythology"]
    ratio_hint = {
        "9:16": (
            "Vertical 9:16 FULL ENVIRONMENTAL CINEMATIC FRAME, not a portrait crop: "
            "show the complete scene from foreground to distant background, full seated or standing body "
            "when relevant, visible surroundings and sacred story elements; keep the main subject moderately "
            "sized in the frame with generous environment around it."
        ),
        "16:9": (
            "Horizontal 16:9 widescreen cinematic establishing frame with layered foreground, midground "
            "and background; show the complete environment and all story-critical subjects."
        ),
        "1:1": (
            "Square 1:1 environmental devotional composition, subject and meaningful surroundings both "
            "clearly visible; avoid tight headshot framing."
        ),
        "4:5": (
            "Vertical 4:5 environmental devotional composition with full scene context and visible surroundings, "
            "not a headshot or cropped fashion portrait."
        ),
    }.get(aspect_ratio, "Environmental cinematic framing with visible surroundings.")

    ref_hint = ""
    if reference_images:
        labels = " ".join(
            f"Reference {idx + 1} defines canonical identity for {lbl}."
            for idx, lbl in enumerate(reference_labels[: len(reference_images)])
            if lbl
        )
        mode_phrase = (
            "Strictly preserve face, complexion, hair, crown, and sacred attributes"
            if reference_weight >= 0.7
            else "Gently align character identity and styling"
        )
        ref_hint = f" {mode_phrase} from reference images (reference weight {reference_weight:.2f}). {labels}".strip()

    user_clean = " ".join((prompt or "").strip().split())
    deity_direction, deity_negative = _deity_art_direction(user_clean)
    if _DEITY_ATTIRE_RE.search(user_clean) and not re.search(r"\b(?:dhoti|saree|robes|angavastram|attire)\b", user_clean, re.IGNORECASE):
        user_clean = (
            f"{user_clean}, modestly attired in traditional silk dhoti or sacred robes, angavastram drape, and rudraksha beads"
        )
    direction_suffix = f" Sacred visual direction: {deity_direction}." if deity_direction else ""
    is_photo = is_photorealistic_style(style_preset)
    composition_lock = (
        " COMPOSITION OVERRIDE (higher priority than style): depict a complete story scene, not a character "
        "portrait. Keep the camera far enough back to show the location and all named supporting elements. "
        "Use a wide/medium-wide establishing shot, layered foreground, midground and background, clear spatial "
        "relationships, and substantial visible environment. The main character must not fill the frame. "
        "No close-up, extreme close-up, headshot, bust shot, waist-up crop, studio portrait, centered passport "
        "pose, or empty blurred backdrop."
        if is_photo
        else (
            " COMPOSITION NOTE: show a clear readable full story scene with consistent character proportions, "
            "clean silhouettes, and visible surroundings matching the selected illustrated art style."
        )
    )
    style_suffix = (
        f" {ratio_hint} Style: {preset_cfg['suffix']}.{direction_suffix}"
        f"{composition_lock} No text, no watermark.{ref_hint}"
    )
    budget = max(200, 3200 - len(style_suffix))
    full_prompt = user_clean[:budget].rstrip() + style_suffix

    neg_parts = [
        p.strip()
        for p in (negative_prompt or "", deity_negative, _ATTIRE_NEGATIVE_GUARD, preset_cfg["negative"])
        if p and p.strip()
    ]
    neg_parts.extend([
        "close-up portrait, extreme close-up, headshot, bust portrait, waist-up crop, fashion portrait, "
        "passport photo composition, isolated subject, empty studio background, cropped environment, "
        "missing requested supporting subjects, missing requested sacred objects"
    ])
    merged_neg = ", ".join(dict.fromkeys(neg_parts))[:1400]
    return full_prompt, merged_neg


def _prepare_cf_reference_files(reference_images: list[str]) -> dict[str, tuple[str, bytes, str]]:
    if not reference_images:
        return {}
    from PIL import Image

    files: dict[str, tuple[str, bytes, str]] = {}
    for index, data_url in enumerate(reference_images[:4]):
        raw, _ = _decode_base64_image_data_url(data_url, max_bytes=4_000_000)
        with Image.open(BytesIO(raw)) as ref:
            ref_rgb = ref.convert("RGB")
            ref_rgb.thumbnail((512, 512), Image.Resampling.LANCZOS)
            buf = BytesIO()
            ref_rgb.save(buf, format="JPEG", quality=88, optimize=True)
            files[f"input_image_{index}"] = (f"character-reference-{index}.jpg", buf.getvalue(), "image/jpeg")
    return files


def _try_cloudflare_image(
    *,
    full_prompt: str,
    merged_negative: str,
    width: int,
    height: int,
    guidance: float,
    seed: int | None,
    reference_images: list[str],
) -> dict[str, Any] | None:
    account_id = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
    api_token = os.getenv("CLOUDFLARE_API_TOKEN", "").strip()
    if not account_id or not api_token:
        return None

    files = _prepare_cf_reference_files(reference_images)
    base_data = {
        "prompt": full_prompt,
        "width": str(width),
        "height": str(height),
        "guidance": str(round(float(guidance), 2)),
    }
    extended_data = {**base_data, "steps": "28"}
    if merged_negative:
        extended_data["negative_prompt"] = merged_negative
    if seed is not None:
        extended_data["seed"] = str(int(seed))

    form_attempts = [extended_data, base_data]
    json_payload: dict[str, Any] = {
        "prompt": full_prompt,
        "width": int(width),
        "height": int(height),
        "guidance": round(float(guidance), 2),
        "steps": 28,
    }
    if merged_negative:
        json_payload["negative_prompt"] = merged_negative
    if seed is not None:
        json_payload["seed"] = int(seed)

    errors: list[str] = []
    cf_models = resolve_cloudflare_image_models()
    idx_cursor = 0
    while idx_cursor < len(cf_models):
        model = cf_models[idx_cursor]
        idx_cursor += 1
        url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{model}"
        headers = {"Authorization": f"Bearer {api_token}"}
        if model == "@cf/black-forest-labs/flux-1-schnell":
            req_specs: list[dict[str, Any]] = [
                {"json": {"prompt": full_prompt, "num_steps": 8}},
                {"data": {"prompt": full_prompt, "num_steps": "8"}},
            ]
        else:
            req_specs = [
                {"data": form_data, "files": files if files else None} for form_data in form_attempts
            ]
            if not files and "flux-2" not in model:
                req_specs.append({"json": json_payload})

        resp = None
        for idx, spec in enumerate(req_specs):
            try:
                resp = httpx.post(url, headers=headers, timeout=20.0, **spec)
            except Exception as exc:
                errors.append(f"{model}: {type(exc).__name__}: {str(exc)[:140]}")
                resp = None
                break
            if resp.status_code in (400, 415, 422) and idx + 1 < len(req_specs):
                continue
            break

        if resp is None:
            continue
        if resp.status_code >= 400:
            err_msg = f"{model} HTTP {resp.status_code}: {' '.join((resp.text or '').split())[:160]}"
            errors.append(err_msg)
            if resp.status_code == 429 and model != "@cf/black-forest-labs/flux-1-schnell" and not files:
                # Daily heavy-model neurons exhausted: try lightweight flux-1-schnell (num_steps=8) once before Pollinations.
                cf_models = ["@cf/black-forest-labs/flux-1-schnell"]
                idx_cursor = 0
                continue
            if resp.status_code in (401, 403, 429):
                break
            continue

        ct = (resp.headers.get("content-type") or "image/jpeg").lower()
        if "application/json" in ct:
            payload = resp.json()
            encoded = (payload.get("result") or {}).get("image") or payload.get("image")
            if not encoded:
                errors.append(f"{model}: empty JSON image payload")
                continue
            raw = base64.b64decode(encoded)
            image_b64 = encoded
            mime_out = _detect_image_mime(raw, "image/jpeg")
        else:
            raw = resp.content
            if not raw:
                errors.append(f"{model}: empty binary image response")
                continue
            image_b64 = base64.b64encode(raw).decode("ascii")
            mime_out = _detect_image_mime(raw, ct.split(";")[0].strip() or "image/jpeg")

        return {
            "mime_type": mime_out,
            "image_data": image_b64,
            "provider": "Cloudflare Workers AI",
            "model": model,
            "fallback_used": False,
            "reference_images_used": bool(files),
            "image_size": f"{width}x{height}",
        }

    raise RuntimeError("; ".join(errors) or "Cloudflare Workers AI image generation failed.")


def _try_hf_inference_image(
    *,
    full_prompt: str,
    merged_negative: str,
    width: int,
    height: int,
    guidance: float,
    seed: int | None,
    model_choice: str = "auto_best",
    fallback_used: bool = True,
    models: list[str] | None = None,
) -> dict[str, Any]:
    tokens = hf_tokens_list()
    if not tokens:
        raise RuntimeError("No HF_TOKENS configured for Hugging Face image inference.")

    hf_w = max(512, (int(width) // 16) * 16)
    hf_h = max(512, (int(height) // 16) * 16)
    model_list = list(models) if models is not None else hf_image_models(model_choice)
    last_error = "Hugging Face serverless image inference failed across all tokens/models."

    for hf_model in model_list:
        endpoint = f"https://router.huggingface.co/hf-inference/models/{hf_model}"
        params: dict[str, Any] = {
            "width": hf_w,
            "height": hf_h,
            "num_inference_steps": 28,
            "guidance_scale": round(float(guidance), 2),
        }
        if merged_negative:
            params["negative_prompt"] = merged_negative
        if seed is not None:
            params["seed"] = int(seed)

        for _, tok in _ordered_indexed_tokens(tokens):
            headers = {
                "Authorization": f"Bearer {tok}",
                "Accept": "image/png",
                "x-use-cache": "false",
            }
            try:
                resp = httpx.post(
                    endpoint,
                    headers=headers,
                    json={"inputs": full_prompt, "parameters": params},
                    timeout=20.0,
                )
                if resp.status_code in (400, 422) and ("negative_prompt" in params or "seed" in params):
                    resp = httpx.post(
                        endpoint,
                        headers=headers,
                        json={"inputs": full_prompt, "parameters": {"width": hf_w, "height": hf_h}},
                        timeout=20.0,
                    )
                if resp.status_code in (400, 422):
                    resp = httpx.post(
                        endpoint,
                        headers=headers,
                        json={"inputs": full_prompt},
                        timeout=20.0,
                    )
                if resp.status_code in (429, 503) or _is_quota_or_rate_limit_error(resp.text):
                    last_error = f"{hf_model} quota/busy ({resp.status_code}): {resp.text[:220]}"
                    _record_token_event(tok, quota_error=last_error, space_id=hf_model)
                    continue
                if resp.status_code >= 400:
                    last_error = f"{hf_model} HTTP {resp.status_code}: {resp.text[:220]}"
                    if resp.status_code in (401, 402, 403):
                        _record_token_event(tok, quota_error=last_error, space_id=hf_model)
                        continue
                    break

                ct = (resp.headers.get("content-type") or "").lower()
                if "application/json" in ct:
                    data = resp.json()
                    if isinstance(data, dict) and data.get("error"):
                        last_error = f"{hf_model}: {data['error']}"
                        if _is_quota_or_rate_limit_error(last_error):
                            _record_token_event(tok, quota_error=last_error, space_id=hf_model)
                            continue
                        break
                    encoded = data.get("image") if isinstance(data, dict) else None
                    if not encoded:
                        continue
                    raw = base64.b64decode(encoded)
                    b64 = encoded
                else:
                    raw = resp.content
                    if not raw or len(raw) < 256:
                        continue
                    b64 = base64.b64encode(raw).decode("ascii")

                mime_out = _detect_image_mime(raw, "image/png")
                _record_token_event(tok, ok=True, space_id=hf_model)
                return {
                    "mime_type": mime_out,
                    "image_data": b64,
                    "provider": "Hugging Face Inference",
                    "model": hf_model,
                    "fallback_used": fallback_used,
                    "reference_images_used": False,
                    "image_size": f"{hf_w}x{hf_h}",
                }
            except Exception as exc:
                last_error = f"{hf_model}: {type(exc).__name__}: {str(exc)[:180]}"
                if _is_quota_or_rate_limit_error(last_error):
                    _record_token_event(tok, quota_error=last_error, space_id=hf_model)
                    continue
    raise RuntimeError(last_error)


def _build_hf_space_image_args(
    parameters: list[dict[str, Any]],
    *,
    full_prompt: str,
    merged_negative: str,
    width: int,
    height: int,
    aspect_ratio: str,
    guidance: float,
    seed: int | None,
) -> list[Any]:
    """Map Gradio /infer schema parameters safely, keeping boolean flags (e.g. prompt_enhance) typed."""
    args: list[Any] = []
    alias_map = {
        "4:5": ("4:5", "3:4", "2:3"),
        "9:16": ("9:16", "2:3", "3:4"),
        "16:9": ("16:9", "3:2", "4:3"),
        "1:1": ("1:1",),
    }
    for param in parameters:
        if not isinstance(param, dict):
            continue
        pname = (param.get("parameter_name") or "").strip().lower()
        label = (param.get("label") or "").strip().lower()
        component = (param.get("component") or "").strip().lower()
        py_type = ((param.get("python_type") or {}).get("type") or "").strip().lower()
        val = _param_default_value(param)

        if "negative" in pname or "negative" in label:
            val = merged_negative
        elif "enhance" in pname or "enhance" in label or (component == "checkbox" and "prompt" in pname):
            # Prompt is already styled locally; passing prompt text into Qwen's boolean prompt_enhance fails validation.
            val = False
        elif (
            component not in ("checkbox", "slider", "number")
            and py_type != "bool"
            and (pname in ("prompt", "positive_prompt", "text", "caption") or "prompt" in pname or "prompt" in label)
        ):
            val = full_prompt
        elif pname == "width" or label == "width":
            val = width
        elif pname == "height" or label == "height":
            val = height
        elif "aspect" in pname or "ratio" in label:
            choices = [str(c) for c in ((param.get("type") or {}).get("enum") or [])]
            match = next(
                (c for cand in alias_map.get(aspect_ratio, (aspect_ratio,)) for c in choices if cand in c),
                None,
            )
            if match:
                val = match
        elif "randomize" in pname:
            val = seed is None
        elif "seed" in pname and seed is not None:
            val = int(seed)
        elif "guidance" in pname or "cfg" in pname:
            val = round(float(guidance), 2)
        elif "inference_steps" in pname or pname in ("steps", "num_steps"):
            try:
                cur_steps = int(float(val)) if val is not None else 28
            except (TypeError, ValueError):
                cur_steps = 28
            val = max(20, min(cur_steps, 28))
        args.append(val)
    return args


def _try_hf_space_image(
    *,
    full_prompt: str,
    merged_negative: str,
    width: int,
    height: int,
    aspect_ratio: str,
    guidance: float,
    seed: int | None,
    model_choice: str = "auto_best",
    fallback_used: bool = True,
    spaces: list[str] | None = None,
) -> dict[str, Any]:
    """Run HF ZeroGPU Gradio Spaces (Qwen-Image-2512 / Qwen-Image / FLUX) across HF_TOKENS."""
    tokens = hf_tokens_list()
    ordered_toks = _ordered_indexed_tokens(tokens) if tokens else [(None, None)]
    hf_w = max(512, (int(width) // 16) * 16)
    hf_h = max(512, (int(height) // 16) * 16)
    space_list = list(spaces) if spaces is not None else hf_image_spaces(model_choice)
    # Give every configured account a fair chance. Image generation previously
    # used a fixed 75s total deadline, which could expire after only 1-2 accounts.
    # Each account gets up to 38s for the generation attempt plus connection/schema
    # overhead; preserve the old 75s minimum when there are no configured tokens.
    token_attempt_budget = max(1, len(ordered_toks)) * 48.0
    overall_deadline = time.monotonic() + max(75.0, token_attempt_budget + 12.0)
    last_error = "Hugging Face ZeroGPU image Spaces failed or timed out."

    for space_id in space_list:
        if time.monotonic() >= overall_deadline:
            break
        timeout_failures = 0
        other_failures = 0
        for _, tok in ordered_toks:
            if time.monotonic() >= overall_deadline:
                break
            client = None
            try:
                client = create_gradio_client(space_id=space_id, hf_token=tok)
                api_info = _inspect_live_client_api_info(client, None) or fetch_gradio_api_info(
                    space_id=space_id, hf_token=tok, timeout=8.0
                )
                named = (api_info or {}).get("named_endpoints") if isinstance(api_info, dict) else {}
                ep_name: str | None = None
                ep_details: dict[str, Any] | None = None
                if isinstance(named, dict):
                    for cand in ("/infer", "/generate", "/text_to_image", "/generate_image", "/predict"):
                        info = named.get(cand)
                        if isinstance(info, dict) and isinstance(info.get("parameters"), list):
                            ep_name = cand
                            ep_details = info
                            break
                if not ep_name or not ep_details:
                    last_error = f"{space_id}: no compatible image endpoint found in Gradio schema."
                    break

                args = _build_hf_space_image_args(
                    ep_details["parameters"],
                    full_prompt=full_prompt,
                    merged_negative=merged_negative,
                    width=hf_w,
                    height=hf_h,
                    aspect_ratio=aspect_ratio,
                    guidance=guidance,
                    seed=seed,
                )

                attempt_deadline = min(overall_deadline, time.monotonic() + 38.0)
                job = client.submit(*args, api_name=ep_name)
                while not job.done():
                    if time.monotonic() >= attempt_deadline:
                        try:
                            job.cancel()
                        except Exception:
                            pass
                        raise TimeoutError(f"{space_id} timed out after 38s.")
                    time.sleep(0.4)
                res = job.result(timeout=0)
                item = res[0] if isinstance(res, (list, tuple)) and res else res
                out_file = _extract_filepath_from_item(item)
                if out_file and Path(out_file).is_file() and Path(out_file).stat().st_size > 256:
                    raw = Path(out_file).read_bytes()
                    if tok:
                        _record_token_event(tok, ok=True, space_id=space_id)
                    return {
                        "mime_type": _detect_image_mime(raw, "image/png"),
                        "image_data": base64.b64encode(raw).decode("ascii"),
                        "provider": "Hugging Face ZeroGPU",
                        "model": space_id,
                        "fallback_used": fallback_used,
                        "reference_images_used": False,
                        "image_size": f"{hf_w}x{hf_h}",
                    }
                last_error = f"{space_id} returned empty image file."
                break
            except Exception as exc:
                last_error = f"{space_id}: {type(exc).__name__}: {str(exc)[:200]}"
                lower_err = last_error.lower()
                is_quota_or_auth = (
                    _is_quota_or_rate_limit_error(last_error)
                    or "401" in lower_err
                    or "403" in lower_err
                    or "no gpu" in lower_err
                    or "queue" in lower_err
                )
                if tok and is_quota_or_auth:
                    _record_token_event(tok, quota_error=last_error, space_id=space_id)
                    continue
                if isinstance(exc, TimeoutError) or "timed out" in lower_err:
                    timeout_failures += 1
                    if timeout_failures < 2:
                        continue
                    break
                other_failures += 1
                if tok and other_failures < 2:
                    continue
                break
            finally:
                _close_client_safely(client)
    raise RuntimeError(last_error)


def _gemini_image_models() -> list[str]:
    override = os.getenv("GEMINI_IMAGE_MODELS", "").strip()
    if override:
        items = [m.strip() for m in re.split(r"[,;\s]+", override) if m.strip()]
        if items:
            return items
    return list(DEFAULT_GEMINI_IMAGE_MODELS)


def _pollinations_image_models() -> list[str]:
    override = os.getenv("POLLINATIONS_IMAGE_MODELS", "").strip()
    if override:
        items = [m.strip() for m in re.split(r"[,;\s]+", override) if m.strip()]
        if items:
            return items
    return list(DEFAULT_POLLINATIONS_IMAGE_MODELS)


def _summarize_pollinations_prompt(text: str, max_chars: int = 275) -> str:
    """Keep Pollinations prompt concise and cleanly under 280 chars without mid-word truncation."""
    cleaned = " ".join((text or "").split())
    # Strip appended reference/watermark tail so URL carries the core visual scene cleanly.
    core = re.split(r"\s+Style:\s+", cleaned, maxsplit=1)[0].strip() or cleaned
    style_tail = ""
    if " Style: " in cleaned:
        after_style = cleaned.split(" Style: ", 1)[1].split(" No text,", 1)[0].strip()
        first_clause = after_style.split(",", 1)[0].strip()
        if first_clause and len(core) + len(first_clause) + 2 <= max_chars:
            style_tail = f", {first_clause}"
    candidate = f"{core}{style_tail}".strip()
    if len(candidate) <= max_chars:
        return candidate
    if len(core) <= max_chars:
        return core
    clipped = core[:max_chars].rsplit(" ", 1)[0].rstrip(",;:- ")
    return clipped or core[:max_chars]


def _try_gemini_image(
    *,
    full_prompt: str,
    merged_negative: str,
    width: int,
    height: int,
    aspect_ratio: str,
    reference_images: list[str] | None = None,
    fallback_used: bool = False,
) -> dict[str, Any]:
    """Generate image via Google Gemini / Imagen 4, rotating across GEMINI_API_KEYS and GEMINI_API_KEY on 429."""
    keys = gemini_api_keys_list()
    if not keys:
        raise RuntimeError("GEMINI_API_KEYS / GEMINI_API_KEY is not configured.")

    refs = reference_images or []
    imagen_ratio = {"9:16": "9:16", "16:9": "16:9", "1:1": "1:1", "4:5": "3:4"}.get(aspect_ratio, "9:16")
    prompt_with_neg = f"{full_prompt}\nAvoid: {merged_negative}." if merged_negative else full_prompt

    ref_parts: list[dict[str, Any]] = []
    for ref in refs[:4]:
        raw_ref, ref_mime = _decode_base64_image_data_url(ref)
        ref_parts.append(
            {
                "inlineData": {
                    "mimeType": ref_mime,
                    "data": base64.b64encode(raw_ref).decode("ascii"),
                }
            }
        )

    errors: list[str] = []
    rate_limited_keys: set[str] = set()
    for model_name in _gemini_image_models():
        is_imagen = model_name.startswith("imagen")
        if is_imagen and refs:
            continue
        ordered_keys = [k for k in keys if k not in rate_limited_keys] + [k for k in keys if k in rate_limited_keys]

        for api_key in ordered_keys:
            try:
                if is_imagen:
                    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:predict"
                    params: dict[str, Any] = {
                        "sampleCount": 1,
                        "aspectRatio": imagen_ratio,
                        "personGeneration": "allow_adult",
                    }
                    if merged_negative:
                        params["negativePrompt"] = merged_negative[:500]
                    resp = httpx.post(
                        url,
                        params={"key": api_key},
                        json={"instances": [{"prompt": full_prompt}], "parameters": params},
                        timeout=25.0,
                    )
                    if resp.status_code == 400 and ("negativePrompt" in params or "personGeneration" in params):
                        resp = httpx.post(
                            url,
                            params={"key": api_key},
                            json={
                                "instances": [{"prompt": full_prompt}],
                                "parameters": {"sampleCount": 1, "aspectRatio": imagen_ratio},
                            },
                            timeout=25.0,
                        )
                else:
                    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
                    resp = httpx.post(
                        url,
                        params={"key": api_key},
                        json={
                            "contents": [{"role": "user", "parts": [*ref_parts, {"text": prompt_with_neg}]}],
                            "generationConfig": {"responseModalities": ["IMAGE", "TEXT"]},
                        },
                        timeout=25.0,
                    )

                if resp.status_code == 429:
                    rate_limited_keys.add(api_key)
                    errors.append(f"{model_name} HTTP 429: {resp.text[:160]}")
                    continue
                if resp.status_code in (401, 403):
                    errors.append(f"{model_name} HTTP {resp.status_code}: {resp.text[:160]}")
                    continue
                if resp.status_code in (400, 404):
                    errors.append(f"{model_name} HTTP {resp.status_code}: {resp.text[:160]}")
                    break  # Model ID or modality unsupported; move directly to next model.
                if resp.status_code >= 400:
                    errors.append(f"{model_name} HTTP {resp.status_code}: {resp.text[:160]}")
                    continue

                data = resp.json()
                if is_imagen:
                    preds = data.get("predictions") if isinstance(data, dict) else None
                    first = preds[0] if isinstance(preds, list) and preds else None
                    b64 = first.get("bytesBase64Encoded") if isinstance(first, dict) else None
                    if b64:
                        raw = base64.b64decode(b64)
                        if len(raw) > 256:
                            mime_out = str(first.get("mimeType") or _detect_image_mime(raw, "image/png"))
                            return {
                                "mime_type": mime_out,
                                "image_data": b64,
                                "provider": "Google Gemini / Imagen",
                                "model": model_name,
                                "fallback_used": fallback_used,
                                "reference_images_used": False,
                                "image_size": f"{width}x{height}",
                            }
                    errors.append(f"{model_name}: empty Imagen prediction payload")
                    break

                candidates = data.get("candidates") if isinstance(data, dict) else None
                c_parts = (candidates[0].get("content") or {}).get("parts") if isinstance(candidates, list) and candidates else None
                for part in c_parts or []:
                    if not isinstance(part, dict):
                        continue
                    inline = part.get("inlineData") or part.get("inline_data")
                    if isinstance(inline, dict) and inline.get("data"):
                        b64 = str(inline["data"])
                        raw = base64.b64decode(b64)
                        if len(raw) > 256:
                            mime_out = str(inline.get("mimeType") or inline.get("mime_type") or _detect_image_mime(raw, "image/png"))
                            return {
                                "mime_type": mime_out,
                                "image_data": b64,
                                "provider": "Google Gemini / Imagen",
                                "model": model_name,
                                "fallback_used": fallback_used,
                                "reference_images_used": bool(refs),
                                "image_size": f"{width}x{height}",
                            }
                errors.append(f"{model_name}: no inline image returned")
                break
            except Exception as exc:
                errors.append(f"{model_name}: {type(exc).__name__}: {str(exc)[:160]}")
                continue

    raise RuntimeError("; ".join(errors) or "Google Gemini / Imagen generation failed.")


def _try_pollinations_image(
    *,
    full_prompt: str,
    width: int,
    height: int,
    seed: int | None,
    fallback_used: bool = True,
) -> dict[str, Any]:
    """Generate image via Pollinations AI (gptimage -> flux) with optional POLLINATIONS_API_KEY and detailed error reasons."""
    pol_w = max(512, (int(width) // 8) * 8)
    pol_h = max(512, (int(height) // 8) * 8)
    eff_seed = int(seed) if seed is not None else 108
    short_prompt = _summarize_pollinations_prompt(full_prompt, max_chars=275)
    encoded_prompt = quote(short_prompt, safe="")
    headers = {
        "Accept": "image/*",
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36"
        ),
    }
    pol_api_key = os.getenv("POLLINATIONS_API_KEY", "").strip()
    if pol_api_key:
        headers["Authorization"] = f"Bearer {pol_api_key}"

    models = _pollinations_image_models()
    targets: list[tuple[str, str, str]] = []
    if pol_api_key:
        targets.extend(
            (
                f"pollinations/{pol_model}",
                "gen.pollinations.ai",
                f"https://gen.pollinations.ai/image/{encoded_prompt}"
                f"?model={pol_model}&width={pol_w}&height={pol_h}&seed={eff_seed}&nologo=true",
            )
            for pol_model in models
        )
    # Without POLLINATIONS_API_KEY, gen.pollinations.ai returns 401; use keyless image.pollinations.ai/prompt/... with flux first.
    keyless_models = [m for m in models if m == "flux"] + [m for m in models if m != "flux"]
    targets.extend(
        (
            f"pollinations/{pol_model}",
            "image.pollinations.ai",
            f"https://image.pollinations.ai/prompt/{encoded_prompt}"
            f"?width={pol_w}&height={pol_h}&seed={eff_seed}&nologo=true&model={pol_model}",
        )
        for pol_model in (keyless_models if not pol_api_key else models)
    )

    errors: list[str] = []
    for model_label, host_label, url in targets:
        try:
            resp = httpx.get(url, headers=headers, timeout=12.0, follow_redirects=True)
            if resp.status_code >= 400:
                reason = " ".join((resp.text or "").split())[:180]
                errors.append(
                    f"{model_label}@{host_label} HTTP {resp.status_code}" + (f": {reason}" if reason else "")
                )
                continue
            ct = (resp.headers.get("content-type") or "").lower()
            raw = resp.content or b""
            if "text/html" in ct or "application/json" in ct or len(raw) < 1024:
                snippet = " ".join((resp.text or "").split())[:120] if "text" in ct or "json" in ct else ""
                errors.append(
                    f"{model_label}@{host_label}: invalid response ({len(raw)} bytes, ct={ct}"
                    + (f", body={snippet}" if snippet else "")
                    + ")"
                )
                continue
            mime_out = _detect_image_mime(raw, ct.split(";")[0].strip() or "image/jpeg")
            return {
                "mime_type": mime_out,
                "image_data": base64.b64encode(raw).decode("ascii"),
                "provider": "Pollinations AI",
                "model": model_label,
                "fallback_used": fallback_used,
                "reference_images_used": False,
                "image_size": f"{pol_w}x{pol_h}",
            }
        except Exception as exc:
            errors.append(f"{model_label}@{host_label}: {type(exc).__name__}: {str(exc)[:140]}")

    raise RuntimeError("; ".join(errors) or "Pollinations AI image generation failed.")


def _call_hf_image_model(
    *,
    full_prompt: str,
    merged_negative: str,
    width: int,
    height: int,
    aspect_ratio: str,
    guidance: float,
    seed: int | None,
    model_choice: str = "auto_best",
    fallback_used: bool = False,
) -> dict[str, Any]:
    """Route explicit Qwen/FLUX choices without silent downgrade; Schnell stays opt-in."""
    all_inf_models = hf_image_models(model_choice)
    high_detail_inf = [m for m in all_inf_models if m != "black-forest-labs/FLUX.1-schnell"]
    explicit_schnell_inf = [m for m in all_inf_models if m == "black-forest-labs/FLUX.1-schnell"]

    all_spaces = hf_image_spaces(model_choice)
    qwen_spaces = [s for s in all_spaces if "qwen" in s.lower()]
    other_hd_spaces = [s for s in all_spaces if s not in qwen_spaces and s != "black-forest-labs/FLUX.1-schnell"]
    explicit_schnell_spaces = [s for s in all_spaces if s == "black-forest-labs/FLUX.1-schnell"]

    common = {
        "full_prompt": full_prompt,
        "merged_negative": merged_negative,
        "width": width,
        "height": height,
        "guidance": guidance,
        "seed": seed,
        "model_choice": model_choice,
    }
    stages: list[tuple[str, Any, dict[str, Any]]] = []
    if model_choice == "flux_1_schnell":
        if explicit_schnell_inf:
            stages.append(("HF Schnell Inference", _try_hf_inference_image, {**common, "models": explicit_schnell_inf}))
        if explicit_schnell_spaces:
            stages.append(("HF Schnell ZeroGPU", _try_hf_space_image, {**common, "aspect_ratio": aspect_ratio, "spaces": explicit_schnell_spaces}))
    elif model_choice == "qwen_image_2512":
        # A user-selected Qwen model must never silently downgrade or call an
        # unsupported hf-inference provider. The official 2512 ZeroGPU Space is
        # the only configured hosted route for this model.
        if qwen_spaces:
            stages.append(("Qwen Image 2512 ZeroGPU", _try_hf_space_image, {**common, "aspect_ratio": aspect_ratio, "spaces": qwen_spaces}))
    elif model_choice == "flux_2_dev":
        # FLUX is used only when explicitly selected. Try the direct inference
        # endpoint first so a successful primary route is not mislabeled as fallback.
        flux_inf = [m for m in all_inf_models if "flux" in m.lower()]
        if flux_inf:
            stages.append(("HF FLUX Inference", _try_hf_inference_image, {**common, "models": flux_inf}))
        if other_hd_spaces:
            stages.append(("HF FLUX ZeroGPU", _try_hf_space_image, {**common, "aspect_ratio": aspect_ratio, "spaces": other_hd_spaces}))
    else:
        # Auto may try the official Qwen ZeroGPU Space first. Do not call
        # hf-inference for Qwen: the model has no supported provider there.
        if qwen_spaces:
            stages.append(("Qwen ZeroGPU (preferred)", _try_hf_space_image, {**common, "aspect_ratio": aspect_ratio, "spaces": qwen_spaces}))

    errors: list[str] = []
    for idx, (stage_label, fn, kwargs) in enumerate(stages):
        stage_fallback = bool(fallback_used or idx > 0)
        try:
            res = fn(**kwargs, fallback_used=stage_fallback)
            if errors and not res.get("primary_error"):
                res["primary_error"] = "; ".join(errors[:2])[:300]
            return res
        except Exception as exc:
            errors.append(f"{stage_label} ({type(exc).__name__}: {str(exc)[:160]})")

    raise RuntimeError("; ".join(errors) or "Hugging Face high-detail image generation failed across all models.")


def _nvidia_image_models() -> list[str]:
    override = os.getenv("NVIDIA_IMAGE_MODELS", "").strip()
    if override:
        items = [m.strip() for m in re.split(r"[,;\s]+", override) if m.strip()]
        if items:
            return items
    return list(DEFAULT_NVIDIA_IMAGE_MODELS)


def _try_nvidia_image(
    *,
    full_prompt: str,
    merged_negative: str,
    width: int,
    height: int,
    aspect_ratio: str,
    guidance: float,
    seed: int | None,
    fallback_used: bool = False,
    models: list[str] | tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """Generate image via NVIDIA NIM GenAI API (black-forest-labs/flux.1-dev 90s -> flux.1-schnell), rotating NVIDIA_API_KEYS."""
    keys = nvidia_api_keys_list()
    if not keys:
        raise RuntimeError("NVIDIA_API_KEYS / NVIDIA_API_KEY is not configured.")

    nim_dims = {
        "1:1": (1024, 1024),
        "9:16": (832, 1216),
        "4:5": (832, 1216),
        "16:9": (1216, 832),
    }
    nim_w, nim_h = nim_dims.get(aspect_ratio, (832, 1216))
    nim_ratio = {"9:16": "9:16", "16:9": "16:9", "1:1": "1:1", "4:5": "3:4"}.get(aspect_ratio, "9:16")

    errors: list[str] = []
    rate_limited_keys: set[str] = set()
    target_models = list(models) if models else _nvidia_image_models()
    for model_name in target_models:
        url = f"https://ai.api.nvidia.com/v1/genai/{model_name}"
        is_schnell = "schnell" in model_name.lower()
        is_flux = "flux" in model_name.lower()
        if is_schnell:
            full_payload: dict[str, Any] = {
                "prompt": full_prompt,
                "cfg_scale": 0,
                "width": nim_w,
                "height": nim_h,
                "steps": 4,
            }
            min_payload: dict[str, Any] = {
                "prompt": full_prompt,
                "width": nim_w,
                "height": nim_h,
                "steps": 4,
            }
            nv_timeout = httpx.Timeout(25.0, connect=10.0)
        elif is_flux:
            full_payload = {
                "prompt": full_prompt,
                "mode": "base",
                "cfg_scale": 3.5,
                "width": nim_w,
                "height": nim_h,
                "steps": 28,
            }
            min_payload = {
                "prompt": full_prompt,
                "width": nim_w,
                "height": nim_h,
                "steps": 28,
            }
            nv_timeout = httpx.Timeout(90.0, connect=10.0)
        else:
            full_payload = {
                "prompt": full_prompt,
                "cfg_scale": 3.5,
                "aspect_ratio": nim_ratio,
                "steps": 20,
            }
            if seed is not None:
                full_payload["seed"] = int(seed)
            if merged_negative:
                full_payload["negative_prompt"] = merged_negative[:500]
            min_payload = {"prompt": full_prompt, "aspect_ratio": nim_ratio, "steps": 20}
            nv_timeout = httpx.Timeout(30.0, connect=10.0)

        ordered_keys = [k for k in keys if k not in rate_limited_keys] + [k for k in keys if k in rate_limited_keys]
        for key_idx, api_key in enumerate(ordered_keys):
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Accept": "application/json",
                "Content-Type": "application/json",
            }
            try:
                resp = httpx.post(url, headers=headers, json=full_payload, timeout=nv_timeout)
                if resp.status_code == 400:
                    resp = httpx.post(url, headers=headers, json=min_payload, timeout=nv_timeout)
                if resp.status_code in (401, 402, 403, 429) or resp.status_code >= 500:
                    if resp.status_code in (402, 429):
                        rate_limited_keys.add(api_key)
                    err_msg = f"{model_name} HTTP {resp.status_code}: {' '.join((resp.text or '').split())[:180]}"
                    logger.warning("NVIDIA NIM %s key #%d retryable error: %s", model_name, key_idx + 1, err_msg)
                    errors.append(err_msg)
                    continue
                if resp.status_code in (404, 422):
                    err_msg = f"{model_name} HTTP {resp.status_code}: {' '.join((resp.text or '').split())[:180]}"
                    logger.warning("NVIDIA NIM %s unavailable (%s); trying next model.", model_name, err_msg)
                    errors.append(err_msg)
                    break
                if resp.status_code >= 400:
                    err_msg = f"{model_name} HTTP {resp.status_code}: {' '.join((resp.text or '').split())[:180]}"
                    logger.warning("NVIDIA NIM %s key #%d client error: %s", model_name, key_idx + 1, err_msg)
                    errors.append(err_msg)
                    break

                data = resp.json()
                encoded: str | None = None
                if isinstance(data, dict):
                    artifacts = data.get("artifacts")
                    if isinstance(artifacts, list) and artifacts and isinstance(artifacts[0], dict):
                        encoded = artifacts[0].get("base64")
                    if not encoded:
                        encoded = data.get("image")
                    if not encoded and isinstance(data.get("data"), list) and data["data"] and isinstance(data["data"][0], dict):
                        encoded = data["data"][0].get("b64_json")
                if encoded:
                    raw = base64.b64decode(encoded, validate=True)
                    image_ok, image_error = _validate_generated_image_bytes(raw)
                    if image_ok:
                        return {
                            "mime_type": _detect_image_mime(raw, "image/png"),
                            "image_data": str(encoded),
                            "provider": "NVIDIA NIM",
                            "model": model_name,
                            "fallback_used": fallback_used,
                            "reference_images_used": False,
                            "image_size": f"{nim_w}x{nim_h}",
                        }
                    errors.append(f"{model_name}: rejected output: {image_error}")
                    logger.warning("NVIDIA NIM %s returned unusable image: %s", model_name, image_error)
                    continue
                errors.append(f"{model_name}: empty image payload from NVIDIA NIM")
                continue
            except (httpx.TimeoutException, TimeoutError) as exc:
                # Do not retry remaining keys on ReadTimeout/connect timeout; fall through immediately.
                err_msg = f"{model_name}: {type(exc).__name__}: {str(exc)[:180]}"
                logger.warning("NVIDIA NIM %s key #%d timeout (stopping retries): %s", model_name, key_idx + 1, err_msg)
                errors.append(err_msg)
                break
            except Exception as exc:
                err_msg = f"{model_name}: {type(exc).__name__}: {str(exc)[:180]}"
                logger.warning("NVIDIA NIM %s key #%d exception: %s", model_name, key_idx + 1, err_msg)
                errors.append(err_msg)
                break

    raise RuntimeError("; ".join(errors) or "NVIDIA NIM image generation failed.")


def _cinematic_art_director_prompt(
    *,
    prompt: str,
    style_preset: str,
    aspect_ratio: str,
) -> str:
    """Automatic Cinematic Art Director pre-pass using gemini-3.5-flash / gemini-2.5-flash for concise prompts."""
    cleaned = " ".join((prompt or "").strip().split())
    if not cleaned or len(cleaned) > 220:
        return cleaned

    keys = gemini_api_keys_list()
    preset_cfg = IMAGE_STYLE_PRESETS.get(style_preset) or IMAGE_STYLE_PRESETS["photorealistic_mythology"]
    director_system = (
        "You are a Cinematic Art Director for authentic Indian devotional epic cinema.\n"
        f"Style: {preset_cfg['label']}. Aspect framing: {aspect_ratio}.\n"
        "Expand the user's concise prompt into a vivid single-paragraph English visual prompt while STRICTLY "
        "preserving every requested scene element, setting, supporting subject and object. Never replace a described "
        "environmental scene with a generic deity portrait. For vertical 9:16, use a full environmental establishing "
        "composition: camera pulled back, full scene context, visible foreground/midground/background, subject not "
        "filling the frame. Explicitly retain named elements such as Nandi, Shiva lingam, diya, kalash, trishul and "
        "Kailash whenever the user requests them. No close-up, headshot, bust shot or waist-up crop unless the user "
        "explicitly asks for one. Include authentic sacred attributes & traditional attire, motivated cinematic light, "
        "rich filmic contrast and detailed natural textures. Output only the expanded image prompt text (80-150 words, "
        "no quotes or markdown)."
    )

    if keys:
        rate_limited_keys: set[str] = set()
        for model in DEFAULT_GEMINI_ENHANCE_MODELS:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            ordered_keys = [k for k in keys if k not in rate_limited_keys] + [k for k in keys if k in rate_limited_keys]
            for api_key in ordered_keys:
                try:
                    resp = httpx.post(
                        url,
                        params={"key": api_key},
                        json={
                            "contents": [{"role": "user", "parts": [{"text": f"{director_system}\n\nPROMPT: {cleaned}"}]}],
                            "generationConfig": {"temperature": 0.55},
                        },
                        timeout=10.0,
                    )
                    if resp.status_code == 429:
                        rate_limited_keys.add(api_key)
                        continue
                    if resp.status_code in (400, 404):
                        break
                    if resp.status_code >= 400:
                        continue
                    data = resp.json()
                    parts = (data.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
                    expanded = " ".join("".join(p.get("text", "") for p in parts).split()).strip(" \"'`")
                    if expanded and len(expanded) > len(cleaned):
                        return expanded
                except Exception:
                    continue

    # Concise deterministic fallback when Gemini text keys are absent or unavailable
    if re.search(
        r"\b(?:shiva|mahadev|ram|rama|krishna|hanuman|ganesha|ganesh|vishnu|durga|kali|lakshmi|saraswati|surya|deity|god|goddess)\b",
        cleaned,
        re.IGNORECASE,
    ):
        return (
            f"{cleaned}, luminous golden Om mandala halo, authentic sacred details and traditional attire, "
            "dramatic volumetric god-rays, deep shadows, rich filmic contrast, ultra-sharp textures"
        )
    return cleaned


def generate_studio_image(
    *,
    prompt: str,
    aspect_ratio: str = "9:16",
    style_preset: str = "photorealistic_mythology",
    guidance: float = 4.5,
    negative_prompt: str = "",
    seed: int | None = None,
    reference_images: list[str] | None = None,
    reference_labels: list[str] | None = None,
    reference_weight: float = 0.75,
    model_choice: str = "auto",
) -> dict[str, Any]:
    """Generate high-detail images: NVIDIA NIM (FLUX.1-dev) -> Cloudflare (flux-2-dev) -> Pollinations (gptimage/flux)."""
    refs = reference_images or []
    labels = reference_labels or []
    raw_choice = (model_choice or "auto").strip()
    choice_aliases = {
        "auto_best": "auto",
        "best": "auto",
        "nvidia_nim": "nvidia",
        "cloudflare_flux": "cloudflare",
        "pollinations_flux": "pollinations",
    }
    choice = choice_aliases.get(raw_choice, raw_choice)
    valid_choices = set(IMAGE_MODEL_CHOICES) | {"qwen_image_2512", "flux_2_dev", "flux_1_schnell"}
    if choice not in valid_choices:
        choice = "auto"
    width, height = ASPECT_RATIO_DIMENSIONS.get(aspect_ratio, (768, 1365))
    directed_prompt = (
        _cinematic_art_director_prompt(prompt=prompt, style_preset=style_preset, aspect_ratio=aspect_ratio)
        if not refs
        else prompt
    )
    full_prompt, merged_neg = _compose_styled_image_prompt(
        prompt=directed_prompt,
        style_preset=style_preset,
        aspect_ratio=aspect_ratio,
        negative_prompt=negative_prompt,
        reference_images=refs,
        reference_labels=labels,
        reference_weight=reference_weight,
    )

    def _run_nvidia(is_fb: bool) -> dict[str, Any]:
        return _try_nvidia_image(
            full_prompt=full_prompt,
            merged_negative=merged_neg,
            width=width,
            height=height,
            aspect_ratio=aspect_ratio,
            guidance=guidance,
            seed=seed,
            fallback_used=is_fb,
        )

    def _run_nvidia_models(models_subset: list[str]):
        def _runner(is_fb: bool) -> dict[str, Any]:
            return _try_nvidia_image(
                full_prompt=full_prompt,
                merged_negative=merged_neg,
                width=width,
                height=height,
                aspect_ratio=aspect_ratio,
                guidance=guidance,
                seed=seed,
                fallback_used=is_fb,
                models=models_subset,
            )

        return _runner

    def _run_gemini(is_fb: bool) -> dict[str, Any]:
        return _try_gemini_image(
            full_prompt=full_prompt,
            merged_negative=merged_neg,
            width=width,
            height=height,
            aspect_ratio=aspect_ratio,
            reference_images=refs,
            fallback_used=is_fb,
        )

    def _run_pollinations(is_fb: bool) -> dict[str, Any]:
        return _try_pollinations_image(
            full_prompt=full_prompt,
            width=width,
            height=height,
            seed=seed,
            fallback_used=is_fb,
        )

    def _run_hf(is_fb: bool) -> dict[str, Any]:
        if not hf_tokens_list():
            raise RuntimeError("No HF_TOKENS configured.")
        return _call_hf_image_model(
            full_prompt=full_prompt,
            merged_negative=merged_neg,
            width=width,
            height=height,
            aspect_ratio=aspect_ratio,
            guidance=guidance,
            seed=seed,
            model_choice=raw_choice,
            fallback_used=is_fb,
        )

    def _run_cloudflare(is_fb: bool) -> dict[str, Any]:
        res = _try_cloudflare_image(
            full_prompt=full_prompt,
            merged_negative=merged_neg,
            width=width,
            height=height,
            guidance=guidance,
            seed=seed,
            reference_images=refs,
        )
        if res is None:
            raise RuntimeError("Cloudflare Workers AI credentials are not configured.")
        res["fallback_used"] = is_fb
        return res

    nvidia_ready = bool(nvidia_api_keys_list()) and not refs
    gemini_ready = bool(gemini_api_keys_list())
    hf_ready = bool(hf_tokens_list()) and not refs
    cf_ready = bool(os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip() and os.getenv("CLOUDFLARE_API_TOKEN", "").strip())

    if choice == "nvidia":
        pipeline: list[tuple[str, Any]] = [("NVIDIA NIM", _run_nvidia)]
        if cf_ready:
            pipeline.append(("Cloudflare Workers AI", _run_cloudflare))
        if gemini_ready:
            pipeline.append(("Google Gemini / Imagen", _run_gemini))
        pipeline.append(("Pollinations AI", _run_pollinations))
    elif choice == "gemini_imagen":
        pipeline = [("Google Gemini / Imagen", _run_gemini)]
        if nvidia_ready:
            pipeline.append(("NVIDIA NIM", _run_nvidia))
        if cf_ready:
            pipeline.append(("Cloudflare Workers AI", _run_cloudflare))
        pipeline.append(("Pollinations AI", _run_pollinations))
    elif choice == "pollinations":
        pipeline = [("Pollinations AI", _run_pollinations)]
        if nvidia_ready:
            pipeline.append(("NVIDIA NIM", _run_nvidia))
        if cf_ready:
            pipeline.append(("Cloudflare Workers AI", _run_cloudflare))
        if gemini_ready:
            pipeline.append(("Google Gemini / Imagen", _run_gemini))
    elif choice == "cloudflare" or (choice == "auto" and refs):
        pipeline = [("Cloudflare Workers AI", _run_cloudflare)]
        if nvidia_ready:
            pipeline.append(("NVIDIA NIM", _run_nvidia))
        if gemini_ready:
            pipeline.append(("Google Gemini / Imagen", _run_gemini))
        pipeline.append(("Pollinations AI", _run_pollinations))
    elif choice == "qwen_image_2512":
        # Try the selected Qwen model first, but never make its ZeroGPU quota a
        # single point of failure. If HF quota is exhausted, continue through
        # independent providers; NVIDIA output is validated and rejected if black.
        pipeline = [("Hugging Face Qwen Image 2512", _run_hf)]
        if nvidia_ready:
            pipeline.append(("NVIDIA NIM fallback (FLUX)", _run_nvidia))
        if cf_ready:
            pipeline.append(("Cloudflare Workers AI fallback", _run_cloudflare))
        if gemini_ready:
            pipeline.append(("Google Gemini / Imagen fallback", _run_gemini))
        pipeline.append(("Pollinations AI fallback", _run_pollinations))
    elif choice in ("flux_2_dev", "flux_1_schnell"):
        pipeline = [("Hugging Face", _run_hf)]
        if nvidia_ready:
            pipeline.append(("NVIDIA NIM", _run_nvidia))
        if cf_ready:
            pipeline.append(("Cloudflare Workers AI", _run_cloudflare))
        if gemini_ready:
            pipeline.append(("Google Gemini / Imagen", _run_gemini))
        pipeline.append(("Pollinations AI", _run_pollinations))
    else:
        # auto: prioritize high-precision NVIDIA FLUX.1-dev (steps=28, 90s) alongside Google Imagen 3 / Gemini Image
        # before fast FLUX.1-schnell, Cloudflare Workers AI, and Pollinations.
        nv_models = _nvidia_image_models()
        nv_hq_models = [m for m in nv_models if "schnell" not in m.lower()]
        nv_fast_models = [m for m in nv_models if "schnell" in m.lower()]
        pipeline = []
        if nvidia_ready and nv_hq_models:
            pipeline.append(("NVIDIA NIM", _run_nvidia_models(nv_hq_models)))
        if gemini_ready:
            pipeline.append(("Google Gemini / Imagen", _run_gemini))
        # Use the configured high-detail Hugging Face route before fast or lower-tier fallbacks.
        # This route was previously advertised as available but omitted from the automatic pipeline.
        if hf_ready:
            pipeline.append(("Hugging Face High Detail (Qwen / FLUX)", _run_hf))
        if nvidia_ready and nv_fast_models:
            pipeline.append(("NVIDIA NIM Fast", _run_nvidia_models(nv_fast_models)))
        if cf_ready:
            pipeline.append(("Cloudflare Workers AI", _run_cloudflare))
        pipeline.append(("Pollinations AI", _run_pollinations))

    errors: list[str] = []
    for idx, (label, runner) in enumerate(pipeline):
        try:
            result = runner(idx > 0)
            result["style_preset"] = style_preset
            result["seed"] = seed
            result["model_choice"] = choice
            if errors and not result.get("primary_error"):
                result["primary_error"] = " | ".join(errors)[:450]
            return result
        except Exception as exc:
            errors.append(f"{label} ({type(exc).__name__}: {str(exc)[:220]})")

    raise RuntimeError(f"All image providers failed: {'; '.join(errors)[:500]}")


def enhance_visual_prompt(
    *,
    prompt: str,
    style_preset: str = "photorealistic_mythology",
    aspect_ratio: str = "9:16",
    language: str = "Hindi",
) -> dict[str, Any]:
    """Expand short Hindi/English ideas using gemini-3.5-flash -> gemini-2.5-flash across GEMINI_API_KEYS."""
    cleaned = " ".join((prompt or "").strip().split())
    preset_cfg = IMAGE_STYLE_PRESETS.get(style_preset) or IMAGE_STYLE_PRESETS["photorealistic_mythology"]
    keys = gemini_api_keys_list()

    if keys:
        system_prompt = (
            "Expand the user's short sacred/cinematic scene idea (Hindi, Hinglish, or English) into a vivid, rich "
            "image generation prompt in clear English while strictly preserving the user's core subject, deity/character, "
            "setting, and mood without altering or replacing them.\n"
            f"Target visual style: {preset_cfg['label']} ({preset_cfg['suffix']}).\n"
            f"Aspect ratio framing: {aspect_ratio}. Source language nuance: {language}.\n"
            "Strictly enforce authentic Hindu deity iconography (e.g. trishula, damaru, crescent moon, jata, vibhuti, rudraksha, "
            "bansuri, peacock feather, bow, gada, lotus as appropriate), strict masculine/feminine physical and attire accuracy "
            "(traditional dhoti, tiger-skin wrap, angavastram, sacred thread, or traditional silk saree & temple jewelry without gender swaps), "
            "natural human proportions with five-fingered hands, and dramatic motivated cinematic lighting (flickering brass diyas, "
            "Himalayan or temple courtyard dawn, volumetric light shafts, 50mm/85mm cinema lens depth).\n"
            "Return strict JSON only with keys: enhanced_prompt (string, 65-160 words), negative_prompt (string), "
            "camera_hint (string), lighting_notes (string)."
        )
        rate_limited_keys: set[str] = set()
        for model in DEFAULT_GEMINI_ENHANCE_MODELS:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            ordered_keys = [k for k in keys if k not in rate_limited_keys] + [k for k in keys if k in rate_limited_keys]
            for api_key in ordered_keys:
                try:
                    resp = httpx.post(
                        url,
                        params={"key": api_key},
                        json={
                            "contents": [{"role": "user", "parts": [{"text": f"{system_prompt}\n\nUSER IDEA: {cleaned}"}]}],
                            "generationConfig": {"temperature": 0.65, "responseMimeType": "application/json"},
                        },
                        timeout=35.0,
                    )
                    if resp.status_code == 429:
                        rate_limited_keys.add(api_key)
                        continue
                    if resp.status_code in (400, 404):
                        break  # Try next Gemini model (e.g., gemini-2.5-flash).
                    if resp.status_code in (401, 403):
                        continue
                    resp.raise_for_status()
                    data = resp.json()
                    parts = (data.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
                    raw_text = "".join(p.get("text", "") for p in parts).strip()
                    parsed = json.loads(raw_text)
                    if isinstance(parsed, dict) and str(parsed.get("enhanced_prompt", "")).strip():
                        return {
                            "original_prompt": cleaned,
                            "enhanced_prompt": str(parsed["enhanced_prompt"]).strip(),
                            "negative_prompt": str(parsed.get("negative_prompt") or preset_cfg["negative"]).strip(),
                            "camera_hint": str(parsed.get("camera_hint") or f"{aspect_ratio} devotional cinema framing").strip(),
                            "lighting_notes": str(parsed.get("lighting_notes") or "Warm golden diya glow with subtle volumetric rim light").strip(),
                            "style_preset": style_preset,
                            "provider": "Gemini",
                            "model": model,
                        }
                except Exception:
                    continue

    # Deterministic structured enhancer fallback when Gemini key is absent or busy
    ratio_desc = "vertical 9:16 portrait framing" if aspect_ratio in ("9:16", "4:5") else "wide 16:9 cinema composition"
    expanded = (
        f"{cleaned}, captured in {ratio_desc} in {preset_cfg['label']} style: {preset_cfg['suffix']}, "
        "illuminated by warm flickering brass diya glow and soft golden-hour volumetric temple rays, "
        "intricate sacred iconography, drifting incense smoke, rich foreground-midground-background depth."
    )
    return {
        "original_prompt": cleaned,
        "enhanced_prompt": expanded,
        "negative_prompt": preset_cfg["negative"],
        "camera_hint": ratio_desc,
        "lighting_notes": "Warm golden brass diya key light with gentle atmospheric backlight",
        "style_preset": style_preset,
        "provider": "Builtin Prompt Enhancer",
        "model": "sanatan-template-enhancer",
    }


enhance_image_prompt = enhance_visual_prompt


def _try_hf_realesrgan_upscale(raw_bytes: bytes, mime_type: str, scale: int, tmp_dir: Path) -> tuple[bytes, str, str] | None:
    tokens = hf_tokens_list()
    suffix = ".png" if "png" in mime_type else ".jpg"
    src_path = tmp_dir / f"upscale-in-{uuid.uuid4().hex}{suffix}"
    src_path.write_bytes(raw_bytes)
    try:
        from gradio_client import handle_file  # type: ignore

        file_arg = handle_file(str(src_path))
    except Exception:
        file_arg = str(src_path)

    deadline = time.monotonic() + 26.0
    ordered_toks = _ordered_indexed_tokens(tokens) if tokens else [(None, None)]
    for space_id in hf_upscale_spaces():
        if time.monotonic() >= deadline:
            break
        for _, tok in ordered_toks:
            if time.monotonic() >= deadline:
                break
            client = None
            try:
                client = create_gradio_client(space_id=space_id, hf_token=tok)
                api_info = _inspect_live_client_api_info(client, None) or fetch_gradio_api_info(space_id=space_id, hf_token=tok, timeout=6.0)
                ep_name = "/predict"
                if isinstance(api_info, dict) and isinstance(api_info.get("named_endpoints"), dict):
                    named = api_info["named_endpoints"]
                    for cand in ("/predict", "/upscale", "/inference"):
                        if cand in named:
                            ep_name = cand
                            break
                job = client.submit(file_arg, f"x{scale}" if "Face" in space_id else scale, api_name=ep_name)
                while not job.done():
                    if time.monotonic() >= deadline:
                        try:
                            job.cancel()
                        except Exception:
                            pass
                        raise TimeoutError("Upscale Space timed out.")
                    time.sleep(0.4)
                res = job.result(timeout=0)
                item = res[0] if isinstance(res, (list, tuple)) and res else res
                out_file = _extract_filepath_from_item(item)
                if out_file and Path(out_file).is_file() and Path(out_file).stat().st_size > 256:
                    out_bytes = Path(out_file).read_bytes()
                    if tok:
                        _record_token_event(tok, ok=True, space_id=space_id)
                    return out_bytes, _detect_image_mime(out_bytes, "image/png"), space_id
                break
            except Exception as exc:
                err_str = str(exc)
                if tok and _is_quota_or_rate_limit_error(err_str):
                    _record_token_event(tok, quota_error=err_str, space_id=space_id)
                    continue
                break
            finally:
                _close_client_safely(client)
    return None


def _local_crisp_upscale_bytes(raw_bytes: bytes, scale: int, tmp_dir: Path) -> tuple[bytes, int, int, int, int, str]:
    """Crisp Lanczos + UnsharpMask + adaptive local contrast enhancement up to 4K max dimension."""
    try:
        from PIL import Image, ImageFilter, ImageOps  # type: ignore

        with Image.open(BytesIO(raw_bytes)) as img:
            orig_w, orig_h = img.size
            rgb = img.convert("RGB")
            target_w = orig_w * scale
            target_h = orig_h * scale
            # Cap longest edge at 3840 (4K UHD) to prevent OOM on worker containers
            max_dim = max(target_w, target_h)
            if max_dim > 3840:
                ratio = 3840.0 / float(max_dim)
                target_w = max(1, int(round(target_w * ratio)))
                target_h = max(1, int(round(target_h * ratio)))

            up = rgb.resize((target_w, target_h), Image.Resampling.LANCZOS)
            up = ImageOps.autocontrast(up, cutoff=0.35)
            up = up.filter(ImageFilter.UnsharpMask(radius=1.5, percent=130, threshold=2))
            buf = BytesIO()
            up.save(buf, format="PNG", optimize=True)
            return buf.getvalue(), orig_w, orig_h, target_w, target_h, "Lanczos + UnsharpMask + Autocontrast"
    except ImportError:
        pass

    ffmpeg_exe = _find_ffmpeg_exe()
    if ffmpeg_exe:
        in_p = tmp_dir / f"up-in-{uuid.uuid4().hex}.png"
        out_p = tmp_dir / f"up-out-{uuid.uuid4().hex}.png"
        in_p.write_bytes(raw_bytes)
        cmd = [
            ffmpeg_exe,
            "-y",
            "-i",
            str(in_p),
            "-vf",
            f"scale=min(3840\\,iw*{scale}):-2:flags=lanczos,unsharp=5:5:1.15:5:5:0.0",
            str(out_p),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if proc.returncode == 0 and out_p.is_file() and out_p.stat().st_size > 0:
            out_bytes = out_p.read_bytes()
            return out_bytes, 0, 0, 0, 0, "ffmpeg Lanczos + Unsharp"

    raise RuntimeError("No upscaler backend (HF Real-ESRGAN, Pillow, or ffmpeg) succeeded.")


def upscale_studio_image(*, image_data: str, scale: int = 2) -> dict[str, Any]:
    """Upscale an image 2x/4x via HF Real-ESRGAN Space with local Lanczos + unsharp fallback."""
    factor = 4 if int(scale) >= 4 else 2
    raw_bytes, mime_type = _decode_base64_image_data_url(image_data, max_bytes=16_000_000)

    with tempfile.TemporaryDirectory(prefix="sanatan-upscale-") as tmp:
        tmp_dir = Path(tmp)
        hf_res = _try_hf_realesrgan_upscale(raw_bytes, mime_type, factor, tmp_dir)
        if hf_res is not None:
            up_bytes, out_mime, used_space = hf_res
            orig_w = orig_h = out_w = out_h = 0
            try:
                from PIL import Image  # type: ignore

                with Image.open(BytesIO(raw_bytes)) as im0:
                    orig_w, orig_h = im0.size
                with Image.open(BytesIO(up_bytes)) as im1:
                    out_w, out_h = im1.size
            except Exception:
                pass
            return {
                "mime_type": out_mime,
                "image_data": base64.b64encode(up_bytes).decode("ascii"),
                "scale": factor,
                "original_width": orig_w,
                "original_height": orig_h,
                "width": out_w,
                "height": out_h,
                "provider": "Hugging Face Real-ESRGAN",
                "upscaler_mode": used_space,
            }

        up_bytes, orig_w, orig_h, out_w, out_h, mode_desc = _local_crisp_upscale_bytes(raw_bytes, factor, tmp_dir)
        return {
            "mime_type": _detect_image_mime(up_bytes, "image/png"),
            "image_data": base64.b64encode(up_bytes).decode("ascii"),
            "scale": factor,
            "original_width": orig_w,
            "original_height": orig_h,
            "width": out_w,
            "height": out_h,
            "provider": "Local Crisp Detail Upscaler",
            "upscaler_mode": mode_desc,
        }


def _find_gradio_file_value(value: Any) -> dict[str, Any] | None:
    if isinstance(value, dict):
        if value.get("url") or value.get("path"):
            return value
        for nested in value.values():
            found = _find_gradio_file_value(nested)
            if found:
                return found
    elif isinstance(value, list):
        for nested in value:
            found = _find_gradio_file_value(nested)
            if found:
                return found
    return None


def _smooth_video_to_24fps(raw_mp4: bytes, *, work_dir: Path) -> tuple[bytes, int, str]:
    """Interpolate 16 FPS video to smooth 24 FPS via ffmpeg minterpolate optical-flow smoothing."""
    ffmpeg_exe = _find_ffmpeg_exe()
    if not ffmpeg_exe or not raw_mp4:
        return raw_mp4, 16, "Original 16 FPS (ffmpeg unavailable for 24 FPS interpolation)."

    in_mp4 = work_dir / f"wan-raw-{uuid.uuid4().hex}.mp4"
    out_mp4 = work_dir / f"wan-24fps-{uuid.uuid4().hex}.mp4"
    in_mp4.write_bytes(raw_mp4)
    for vf in (
        "minterpolate=fps=24:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",
        "minterpolate=fps=24:mi_mode=blend",
        "fps=24",
    ):
        cmd = [
            ffmpeg_exe,
            "-y",
            "-i",
            str(in_mp4),
            "-vf",
            vf,
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "19",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(out_mp4),
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
            if proc.returncode == 0 and out_mp4.is_file() and out_mp4.stat().st_size > 1024:
                out_bytes = out_mp4.read_bytes()
                if out_bytes[4:8] == b"ftyp":
                    return out_bytes, 24, f"Optical-flow smoothed to 24 FPS via ffmpeg ({vf.split(':')[0]})."
        except Exception:
            pass
    return raw_mp4, 16, "Returned 16 FPS source (24 FPS smoothing fallback skipped)."


def _run_wan_space_once(
    *,
    space_id: str,
    hf_token: str | None,
    image_bytes: bytes,
    mime_type: str,
    full_motion_prompt: str,
    negative_prompt: str,
    duration_seconds: float,
    infer_steps: int,
    guidance_scale: float,
    seed: int,
) -> bytes:
    host = space_id.replace("/", "-").replace("_", "-").replace(".", "-").lower()
    base_url = f"https://{host}.hf.space"
    headers = {"Authorization": f"Bearer {hf_token}"} if hf_token else {}

    with httpx.Client(http2=True, timeout=httpx.Timeout(300.0, connect=35.0), follow_redirects=True) as client:
        config_resp = client.get(base_url + "/config", headers=headers)
        config_resp.raise_for_status()
        config = config_resp.json()
        api_prefix = config.get("api_prefix") or "/gradio_api"

        ext = "png" if "png" in mime_type else "jpg"
        upload_resp = client.post(
            base_url + api_prefix + "/upload",
            headers=headers,
            files={"files": (f"scene-input.{ext}", image_bytes, mime_type)},
        )
        upload_resp.raise_for_status()
        uploaded_paths = upload_resp.json()
        if not uploaded_paths:
            raise ValueError(f"{space_id} did not accept the uploaded image.")

        image_file = {"path": uploaded_paths[0], "meta": {"_type": "gradio.FileData"}}
        call_payload = {
            "data": [
                image_file,
                full_motion_prompt,
                infer_steps,
                negative_prompt,
                round(float(duration_seconds), 2),
                round(float(guidance_scale), 2),
                1,
                int(seed),
                False,
            ]
        }
        sub_resp = client.post(base_url + api_prefix + "/call/generate_video", headers=headers, json=call_payload)
        sub_resp.raise_for_status()
        event_id = sub_resp.json().get("event_id")
        if not event_id:
            raise ValueError(f"{space_id} did not return a Gradio event_id.")

        completed = None
        with client.stream("GET", base_url + api_prefix + "/call/generate_video/" + event_id, headers=headers) as stream:
            stream.raise_for_status()
            current_event = ""
            for line in stream.iter_lines():
                if line.startswith("event:"):
                    current_event = line[6:].strip()
                elif line.startswith("data:"):
                    raw = line[5:].strip()
                    if not raw:
                        continue
                    if current_event == "error":
                        raise RuntimeError(raw[:500])
                    if current_event == "complete":
                        completed = json.loads(raw)
                        break

        if not completed:
            raise TimeoutError(f"{space_id} queue ended without returning a video.")

        video_file = _find_gradio_file_value(completed)
        if not video_file:
            raise ValueError(f"{space_id} completed without an MP4 output.")

        video_url = str(video_file.get("url") or video_file.get("path") or "")
        if video_url.startswith("http"):
            pass
        elif video_url.startswith("/"):
            video_url = base_url + video_url
        else:
            video_url = base_url + api_prefix + "/file=" + video_url

        vid_resp = client.get(video_url, headers=headers)
        vid_resp.raise_for_status()
        video_bytes = vid_resp.content
        if not video_bytes or video_bytes[4:8] != b"ftyp":
            raise ValueError(f"{space_id} returned an invalid MP4 payload.")
        return video_bytes


def _video_model_display_name(space_id: str) -> str:
    low = (space_id or "").lower()
    if "ltx" in low:
        return "LTX-2.5 / LTX-2 I2V"
    return "Wan 2.2 I2V 14B"


def _run_ltx_or_dynamic_space_once(
    *,
    space_id: str,
    hf_token: str | None,
    image_bytes: bytes,
    mime_type: str,
    full_motion_prompt: str,
    negative_prompt: str,
    duration_seconds: float,
    infer_steps: int,
    guidance_scale: float,
    seed: int,
) -> bytes:
    """Invoke Lightricks LTX-2 / LTX-Video or dynamic I2V Space via view_api schema inspection."""
    with tempfile.TemporaryDirectory(prefix="sanatan-ltx-") as tmp:
        ext = "png" if "png" in mime_type else "jpg"
        img_path = Path(tmp) / f"i2v-input.{ext}"
        img_path.write_bytes(image_bytes)
        try:
            from gradio_client import handle_file  # type: ignore

            img_arg: Any = handle_file(str(img_path))
        except Exception:
            img_arg = str(img_path)

        client = create_gradio_client(space_id=space_id, hf_token=hf_token)
        try:
            api_info = _inspect_live_client_api_info(client, None) or fetch_gradio_api_info(
                space_id=space_id, hf_token=hf_token, timeout=10.0
            )
            named = (api_info or {}).get("named_endpoints") if isinstance(api_info, dict) else {}
            ep_name: str | None = None
            ep_details: dict[str, Any] | None = None
            if isinstance(named, dict):
                for cand in ("/image_to_video", "/generate_video", "/generate", "/ltx_video", "/predict"):
                    info = named.get(cand)
                    if isinstance(info, dict) and isinstance(info.get("parameters"), list):
                        ep_name = cand
                        ep_details = info
                        break
            if not ep_name or not ep_details:
                return _run_wan_space_once(
                    space_id=space_id,
                    hf_token=hf_token,
                    image_bytes=image_bytes,
                    mime_type=mime_type,
                    full_motion_prompt=full_motion_prompt,
                    negative_prompt=negative_prompt,
                    duration_seconds=duration_seconds,
                    infer_steps=infer_steps,
                    guidance_scale=guidance_scale,
                    seed=seed,
                )

            args: list[Any] = []
            for param in ep_details["parameters"]:
                if not isinstance(param, dict):
                    continue
                pname = (param.get("parameter_name") or "").strip().lower()
                label = (param.get("label") or "").strip().lower()
                comp = (param.get("component") or "").strip().lower()
                val = _param_default_value(param)
                if comp == "image" or "image" in pname or "first_frame" in pname or "image" in label:
                    val = img_arg
                elif "negative" in pname or "negative" in label:
                    val = negative_prompt
                elif "prompt" in pname or "prompt" in label or "caption" in pname:
                    val = full_motion_prompt
                elif "duration" in pname or "seconds" in pname or "duration" in label:
                    val = round(float(duration_seconds), 2)
                elif "num_frames" in pname or "frames" in pname:
                    val = max(25, min(161, int(round(float(duration_seconds) * 24))))
                elif "step" in pname:
                    val = max(infer_steps, 8)
                elif "guidance" in pname or "cfg" in pname:
                    val = round(float(guidance_scale), 2)
                elif "seed" in pname:
                    val = int(seed)
                elif pname in ("mode", "task") or "mode" in label:
                    choices = [str(c).lower() for c in ((param.get("type") or {}).get("enum") or [])]
                    match = next((c for c in choices if "image" in c or "i2v" in c), None)
                    if match:
                        val = match
                args.append(val)

            deadline = time.monotonic() + 300.0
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
            out_path = _extract_filepath_from_item(item)
            if not out_path or not Path(out_path).is_file():
                raise ValueError(f"{space_id} completed without returning a local MP4 file.")
            video_bytes = Path(out_path).read_bytes()
            if not video_bytes or video_bytes[4:8] != b"ftyp":
                raise ValueError(f"{space_id} returned a non-MP4 file.")
            return video_bytes
        finally:
            _close_client_safely(client)


def _run_video_space_once(
    *,
    space_id: str,
    hf_token: str | None,
    image_bytes: bytes,
    mime_type: str,
    full_motion_prompt: str,
    negative_prompt: str,
    duration_seconds: float,
    infer_steps: int,
    guidance_scale: float,
    seed: int,
) -> bytes:
    """Dispatch LTX-2 / LTX-2.5 via Gradio schema inspection or Wan 2.2 via fast REST SSE."""
    if "ltx" in (space_id or "").lower():
        return _run_ltx_or_dynamic_space_once(
            space_id=space_id,
            hf_token=hf_token,
            image_bytes=image_bytes,
            mime_type=mime_type,
            full_motion_prompt=full_motion_prompt,
            negative_prompt=negative_prompt,
            duration_seconds=duration_seconds,
            infer_steps=infer_steps,
            guidance_scale=guidance_scale,
            seed=seed,
        )
    return _run_wan_space_once(
        space_id=space_id,
        hf_token=hf_token,
        image_bytes=image_bytes,
        mime_type=mime_type,
        full_motion_prompt=full_motion_prompt,
        negative_prompt=negative_prompt,
        duration_seconds=duration_seconds,
        infer_steps=infer_steps,
        guidance_scale=guidance_scale,
        seed=seed,
    )


def _cleanup_studio_job_files(rec: dict[str, Any]) -> None:
    video_path_str = rec.get("video_path")
    if video_path_str:
        try:
            Path(str(video_path_str)).unlink(missing_ok=True)
        except OSError:
            pass


def _prune_studio_jobs_locked(now: float) -> None:
    expired = [
        k
        for k, rec in _STUDIO_JOBS.items()
        if (now - float(rec.get("updated_at", rec.get("created_at", now)))) > _STUDIO_JOB_TTL_SECONDS
    ]
    for k in expired:
        rec = _STUDIO_JOBS.pop(k, None)
        if rec:
            _cleanup_studio_job_files(rec)

    if len(_STUDIO_JOBS) >= _MAX_STUDIO_JOBS:
        oldest = sorted(_STUDIO_JOBS.items(), key=lambda kv: kv[1].get("updated_at", now))
        for k, _ in oldest[: len(_STUDIO_JOBS) - _MAX_STUDIO_JOBS + 1]:
            rec = _STUDIO_JOBS.pop(k, None)
            if rec:
                _cleanup_studio_job_files(rec)


def _update_studio_job(job_id: str, **fields: Any) -> None:
    with _STUDIO_JOBS_LOCK:
        rec = _STUDIO_JOBS.get(job_id)
        if rec is not None:
            rec.update(fields)
            rec["updated_at"] = time.time()


def _animation_job_worker(
    *,
    job_id: str,
    image_bytes: bytes,
    mime_type: str,
    motion_prompt: str,
    camera_motion: str,
    duration_seconds: float,
    fps: int,
    motion_strength: float,
    seed: int,
    video_engine: str = "auto_cinematic",
) -> None:
    cam_desc = CAMERA_MOTION_PROMPTS.get(camera_motion, CAMERA_MOTION_PROMPTS["dolly_push_in"])
    strength = max(0.1, min(1.0, float(motion_strength)))
    intensity_word = "dynamic vivid motion" if strength >= 0.75 else ("natural flowing motion" if strength >= 0.45 else "gentle delicate motion")
    full_motion_prompt = f"{motion_prompt.strip()}. Camera motion: {cam_desc}. Motion character: {intensity_word}, preserve exact face and costume."
    negative_prompt = (
        "static image, frozen subject, flicker, jitter, morphing face, changing identity, "
        "extra limbs, deformed hands, duplicated objects, text, subtitles, watermark, sudden scene cut"
    )
    infer_steps = max(4, min(8, int(round(4 + strength * 2))))
    guidance_scale = max(1.0, min(3.0, 1.0 + strength))

    spaces = hf_video_spaces(video_engine)
    tokens = hf_tokens_list()
    ordered_toks = _ordered_indexed_tokens(tokens) if tokens else [(None, None)]
    last_err = "All ZeroGPU video Spaces and HF_TOKENS failed or were busy."

    for space_id in spaces:
        model_label = _video_model_display_name(space_id)
        for tok_idx, tok in ordered_toks:
            _update_studio_job(
                job_id,
                status="running",
                space_id=space_id,
                model=model_label,
                progress_message=f"Submitting image-to-video to {space_id} ({model_label})...",
            )
            try:
                raw_mp4 = _run_video_space_once(
                    space_id=space_id,
                    hf_token=tok,
                    image_bytes=image_bytes,
                    mime_type=mime_type,
                    full_motion_prompt=full_motion_prompt,
                    negative_prompt=negative_prompt,
                    duration_seconds=duration_seconds,
                    infer_steps=infer_steps,
                    guidance_scale=guidance_scale,
                    seed=seed,
                )
                if tok:
                    _record_token_event(tok, ok=True, space_id=space_id)

                out_mp4 = raw_mp4
                actual_fps = 16
                res_note = f"{model_label} source at 16 FPS."
                if int(fps) >= 24:
                    _update_studio_job(job_id, progress_message="Smoothing clip to 24 FPS via ffmpeg optical flow...")
                    with tempfile.TemporaryDirectory(prefix="sanatan-fps-") as tmp:
                        out_mp4, actual_fps, res_note = _smooth_video_to_24fps(raw_mp4, work_dir=Path(tmp))

                _STUDIO_JOBS_DIR.mkdir(parents=True, exist_ok=True)
                out_file = _STUDIO_JOBS_DIR / f"{job_id}.mp4"
                out_file.write_bytes(out_mp4)

                _update_studio_job(
                    job_id,
                    status="succeeded",
                    progress_message="AI animation clip completed.",
                    error="",
                    provider="Hugging Face ZeroGPU",
                    model=model_label,
                    video_engine=video_engine,
                    space_id=space_id,
                    fps=actual_fps,
                    duration_seconds=duration_seconds,
                    resolution_note=res_note,
                    mime_type="video/mp4",
                    video_path=str(out_file),
                    video_url=f"/api/studio/jobs/{job_id}/video",
                    video_data=None,
                )
                return
            except httpx.HTTPStatusError as exc:
                st = exc.response.status_code
                last_err = f"{space_id} HTTP {st}: {exc.response.text[:220]}"
                if tok and (st in (401, 403, 429, 503) or _is_quota_or_rate_limit_error(last_err)):
                    _record_token_event(tok, quota_error=last_err, space_id=space_id)
                    continue
                if st in (429, 503):
                    continue
                break
            except Exception as exc:
                last_err = f"{space_id}: {type(exc).__name__}: {str(exc)[:240]}"
                if tok and _is_quota_or_rate_limit_error(last_err):
                    _record_token_event(tok, quota_error=last_err, space_id=space_id)
                    continue
                break

    _update_studio_job(
        job_id,
        status="failed",
        progress_message="AI animation failed across available ZeroGPU queues.",
        error=last_err[:500],
    )


def submit_video_animation_job(
    *,
    image_data: str,
    motion_prompt: str,
    camera_motion: str = "dolly_push_in",
    duration_seconds: float = 3.5,
    fps: int = 16,
    motion_strength: float = 0.65,
    seed: int = 42,
    video_engine: str = "auto_cinematic",
    project_id: str | None = None,
    scene_number: int | None = None,
) -> dict[str, Any]:
    """Queue an asynchronous I2V animation job across LTX-2 / Wan 2.2 Spaces and HF_TOKENS."""
    raw_bytes, mime_type = _decode_base64_image_data_url(image_data, max_bytes=8_000_000)
    engine = (video_engine or "auto_cinematic").strip()
    if engine not in VIDEO_ENGINE_CHOICES:
        engine = "auto_cinematic"
    job_id = f"anim-{uuid.uuid4().hex}"
    now = time.time()
    spaces = hf_video_spaces(engine)
    model_label = _video_model_display_name(spaces[0])
    with _STUDIO_JOBS_LOCK:
        _prune_studio_jobs_locked(now)
        _STUDIO_JOBS[job_id] = {
            "job_id": job_id,
            "kind": "animation",
            "project_id": project_id,
            "scene_number": scene_number,
            "status": "queued",
            "progress_message": "Queued for ZeroGPU image-to-video animation...",
            "error": "",
            "provider": "Hugging Face ZeroGPU",
            "model": model_label,
            "video_engine": engine,
            "space_id": spaces[0],
            "camera_motion": camera_motion,
            "duration_seconds": float(duration_seconds),
            "fps": int(fps),
            "motion_strength": float(motion_strength),
            "seed": int(seed),
            "created_at": now,
            "updated_at": now,
            "mime_type": None,
            "video_path": None,
            "video_url": None,
            "video_data": None,
            "resolution_note": "",
        }

    thread = threading.Thread(
        target=_animation_job_worker,
        kwargs={
            "job_id": job_id,
            "image_bytes": raw_bytes,
            "mime_type": mime_type,
            "motion_prompt": motion_prompt,
            "camera_motion": camera_motion,
            "duration_seconds": float(duration_seconds),
            "fps": int(fps),
            "motion_strength": float(motion_strength),
            "seed": int(seed),
            "video_engine": engine,
        },
        daemon=True,
    )
    thread.start()
    return {
        "job_id": job_id,
        "status": "queued",
        "poll_url": f"/api/studio/jobs/{job_id}",
        "provider": "Hugging Face ZeroGPU",
        "model": model_label,
        "video_engine": engine,
        "space_id": spaces[0],
        "camera_motion": camera_motion,
        "duration_seconds": float(duration_seconds),
        "fps": int(fps),
        "motion_strength": float(motion_strength),
        "seed": int(seed),
    }


def poll_studio_job(job_id: str) -> dict[str, Any] | None:
    """Return status and streaming video URL for a background Studio job."""
    now = time.time()
    with _STUDIO_JOBS_LOCK:
        _prune_studio_jobs_locked(now)
        rec = _STUDIO_JOBS.get(job_id)
        if rec is None:
            return None
        payload = dict(rec)
        payload.pop("video_path", None)
        payload["video_data"] = None
        return payload


def get_studio_job_video_file(job_id: str) -> tuple[Path, str] | None:
    """Return (Path, media_type) on disk for streaming a completed Studio video job."""
    now = time.time()
    with _STUDIO_JOBS_LOCK:
        _prune_studio_jobs_locked(now)
        rec = _STUDIO_JOBS.get(job_id)
        if rec is None:
            return None
        vpath = rec.get("video_path")
        mime = rec.get("mime_type") or "video/mp4"
    if not vpath:
        return None
    fp = Path(str(vpath))
    if not fp.is_file():
        return None
    return fp, str(mime)
