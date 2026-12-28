from __future__ import annotations

from array import array
import asyncio
import base64
import binascii
import json
import uuid
import os
import shutil
import sys
import re
import unicodedata
import io
import wave
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from uuid import uuid4

import httpx
from fastapi import FastAPI, HTTPException, Request, UploadFile, File, Form, Header, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine

APP_DIR = Path(__file__).resolve().parent
DATABASE_URL = os.getenv("DATABASE_URL", "").strip()

if DATABASE_URL:
    if DATABASE_URL.startswith("postgres://"):
        DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql+psycopg://", 1)
    elif DATABASE_URL.startswith("postgresql://"):
        DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+psycopg://", 1)
    engine: Engine = create_engine(
        DATABASE_URL,
        pool_pre_ping=True,
        pool_recycle=300,
        connect_args={"sslmode": "require"},
    )
else:
    sqlite_path = Path(os.getenv("SANATAN_STUDIO_DB", str(APP_DIR.parent / "studio.db")))
    sqlite_path.parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(
        f"sqlite:///{sqlite_path}",
        connect_args={"check_same_thread": False},
    )

app = FastAPI(title="Sanatan AI Video Studio API", version="0.3.0")


@app.get("/", response_class=HTMLResponse, include_in_schema=False)
def homepage() -> HTMLResponse:
    """Minimal public landing page and Search Console ownership verification."""
    return HTMLResponse("""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="google-site-verification" content="gK8uQldVKOsSGJsqjCBCq78vlNg0C23FnbY5pLshBVM">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sanatan AI Video Studio</title>
</head>
<body><main><h1>Sanatan AI Video Studio</h1><p>Studio service is running.</p></main></body>
</html>""")


@app.middleware("http")
async def studio_api_access_guard(request, call_next):
    # CORS preflight, health checks, and Google OAuth redirect callbacks must remain reachable;
    # all other API routes require the owner-managed token before any database/provider work can run.
    if (
        request.url.path.startswith("/api/")
        and not (request.url.path.startswith("/api/media/download-temp") and request.method == "GET")
        and request.url.path not in (
            "/api/health",
            "/api/drive/auth/callback",
            "/api/google-drive/status",
            "/api/google-drive/connect",
            "/api/google-drive/oauth/callback",
        )
        and request.method != "OPTIONS"
    ):
        expected = os.getenv("STUDIO_ACCESS_TOKEN", "").strip()
        supplied = request.headers.get("X-Studio-Access-Token", "").strip()
        if not supplied and request.url.path == "/api/songs/audio":
            supplied = (
                request.query_params.get("key")
                or request.query_params.get("access_key")
                or ""
            ).strip()
        if len(expected) < 32:
            from starlette.responses import JSONResponse
            return JSONResponse(
                status_code=503,
                content={"detail": "Studio access is not securely configured. Set STUDIO_ACCESS_TOKEN to a random value of at least 32 characters in Render."},
            )
        import hmac
        if not supplied or not hmac.compare_digest(supplied, expected):
            from starlette.responses import JSONResponse
            return JSONResponse(
                status_code=401,
                content={"detail": "Enter your Sanatan Studio access key to continue."},
            )
    return await call_next(request)

configured_origins = os.getenv("STUDIO_CORS_ORIGINS", "")
allowed_origins = [
    origin.strip().rstrip("/")
    for origin in (
        configured_origins.split(",")
        + [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:7860",
            "http://127.0.0.1:7860",
            "https://swamisatyendranath.in",
            "https://www.swamisatyendranath.in",
            "https://swamisatyendranath.github.io",
            "https://localhost",
            "http://localhost",
            "capacitor://localhost",
            "ionic://localhost",
        ]
    )
    if origin.strip()
]


app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip().rstrip("/") for origin in allowed_origins if origin.strip()],
    allow_origin_regex=r"^https?://([a-z0-9-]+\.github\.io|[a-z0-9-]+\.hf\.space|swamisatyendranath\.in|www\.swamisatyendranath\.in|localhost(:\d+)?|127\.0\.0\.1(:\d+)?)$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Studio-Access-Token"],
)


class ProjectCreate(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    topic: str = Field(min_length=1, max_length=2000)
    format: Literal["reel", "youtube"] = "reel"
    language: Literal["Hindi", "English", "Hinglish"] = "Hindi"
    style: str = Field(default="Cinematic devotional documentary", max_length=120)
    duration_seconds: int = Field(default=60, ge=15, le=300)


def init_db() -> None:
    with engine.begin() as connection:
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS projects (
                id VARCHAR(36) PRIMARY KEY,
                title VARCHAR(160) NOT NULL,
                topic TEXT NOT NULL,
                format VARCHAR(20) NOT NULL,
                language VARCHAR(20) NOT NULL,
                style VARCHAR(120) NOT NULL,
                duration_seconds INTEGER NOT NULL,
                status VARCHAR(40) NOT NULL,
                created_at VARCHAR(40) NOT NULL
            )
        """))
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS project_plans (
                project_id VARCHAR(36) PRIMARY KEY,
                plan_json TEXT NOT NULL,
                created_at VARCHAR(40) NOT NULL
            )
        """))
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS voice_profiles (
                profile_key VARCHAR(40) PRIMARY KEY,
                voice_id VARCHAR(120) NOT NULL,
                voice_name VARCHAR(80) NOT NULL,
                created_at VARCHAR(40) NOT NULL
            )
        """))
    init_drive_tables(engine)


@app.on_event("startup")
def startup() -> None:
    init_db()


@app.get("/health")
@app.get("/api/health")
def health() -> dict:
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return {
            "status": "ok",
            "database": "connected",
            "app": "Sanatan AI Video Studio",
            "version": "0.3.0",
            "script_generation_configured": bool(os.getenv("GEMINI_API_KEY")),
            "ffmpeg_available": bool(shutil.which("ffmpeg")),
            "ffprobe_available": bool(shutil.which("ffprobe")),
        }
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Database unavailable") from exc


@app.get("/api/projects")
def list_projects() -> dict:
    with engine.connect() as connection:
        rows = connection.execute(
            text("SELECT * FROM projects ORDER BY created_at DESC LIMIT 100")
        ).mappings().all()
    return {"projects": [dict(row) for row in rows]}


@app.delete("/api/projects")
def delete_all_projects() -> dict:
    """Permanently remove every saved Studio project and its script plan."""
    with engine.begin() as connection:
        project_count = connection.execute(text("SELECT COUNT(*) FROM projects")).scalar_one()
        connection.execute(text("DELETE FROM project_plans"))
        connection.execute(text("DELETE FROM projects"))
    return {"deleted": int(project_count), "message": "All Studio projects and plans were deleted."}


@app.post("/api/projects", status_code=201)
def create_project(payload: ProjectCreate) -> dict:
    project = {
        "id": str(uuid4()),
        **payload.model_dump(),
        "status": "brief_saved",
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    with engine.begin() as connection:
        connection.execute(
            text("""INSERT INTO projects
            (id, title, topic, format, language, style, duration_seconds, status, created_at)
            VALUES (:id, :title, :topic, :format, :language, :style, :duration_seconds, :status, :created_at)"""),
            project,
        )
    return {"project": project}


@app.get("/api/projects/{project_id}/plan")
def get_project_plan(project_id: str) -> dict:
    with engine.connect() as connection:
        row = connection.execute(
            text("SELECT plan_json, created_at FROM project_plans WHERE project_id = :project_id"),
            {"project_id": project_id},
        ).mappings().first()
    if not row:
        return {"plan": None}
    return {"plan": json.loads(row["plan_json"]), "created_at": row["created_at"]}


class PlanPatchRequest(BaseModel):
    plan: dict


@app.patch("/api/projects/{project_id}/plan")
def patch_project_plan(project_id: str, payload: PlanPatchRequest) -> dict:
    """Persist inline scene/narration/hook edits made in the Project Workspace storyboard."""
    with engine.connect() as connection:
        project_row = connection.execute(
            text("SELECT id FROM projects WHERE id = :project_id"),
            {"project_id": project_id},
        ).mappings().first()
        existing_row = connection.execute(
            text("SELECT plan_json, created_at FROM project_plans WHERE project_id = :project_id"),
            {"project_id": project_id},
        ).mappings().first()
    if not project_row:
        raise HTTPException(status_code=404, detail="Project not found")

    merged_plan = json.loads(existing_row["plan_json"]) if existing_row else {}
    incoming = payload.plan or {}
    for top_key in ("title", "hook", "intro", "full_narration", "thumbnail_prompt", "description", "hashtags", "youtube_tags", "editing_notes", "watermark_text", "show_watermark", "voice_id", "character_voices", "image_model_choice", "video_engine"):
        if top_key in incoming:
            merged_plan[top_key] = incoming[top_key]
    if isinstance(incoming.get("scenes"), list):
        merged_plan["scenes"] = incoming["scenes"]

    now_iso = datetime.now(timezone.utc).isoformat()
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM project_plans WHERE project_id = :project_id"), {"project_id": project_id})
        connection.execute(
            text("INSERT INTO project_plans (project_id, plan_json, created_at) VALUES (:project_id, :plan_json, :created_at)"),
            {"project_id": project_id, "plan_json": json.dumps(merged_plan), "created_at": now_iso},
        )
    return {"plan": merged_plan, "saved": True, "updated_at": now_iso}


def _is_photorealistic_project_style(style: str) -> bool:
    s = (style or "").strip().lower()
    return s in ("photorealistic_mythology", "cinematic_documentary") or "photorealistic" in s or "documentary" in s


def build_gemini_prompt(project: dict) -> str:
    language = project["language"]
    duration = max(20, min(300, int(project["duration_seconds"])))
    scene_count = max(4, min(20, round(duration / 12)))
    aspect = "9:16 vertical" if project["format"] == "reel" else "16:9 horizontal"
    topic_lower = f"{project.get('title', '')} {project.get('topic', '')}".lower()
    style_val = str(project.get("style") or "")
    style_requirement_block = (
        "VISUAL REALISM REQUIREMENT (HIGHEST PRIORITY): Create a single photorealistic live-action film frame, as if photographed on location for a premium Indian mythological feature film. Show believable human performers with natural anatomy, real skin texture, individual hair, physically crafted textiles and metal ornaments, practical sets/locations, motivated natural or practical lighting, real lens depth and restrained film color. Specify one clear subject, one action, one location, foreground/midground/background, camera distance, lens and light source. Avoid poster layouts and concept-art presentation. No cartoon, anime, illustration, painting, game art, plastic CGI, toy-like skin, exaggerated anatomy, collage, split panels, lettering or watermark."
        if _is_photorealistic_project_style(style_val)
        else f'VISUAL STYLE REQUIREMENT (HIGHEST PRIORITY): Strictly follow the selected style "{style_val}". Keep consistent linework, medium, color palette, and character proportions across every scene (strictly two arms and five fingers per hand unless specified, no text/watermark). Do NOT force live-action photorealism when a 2D storybook, comic, miniature, watercolor, or painted style is selected.'
    )
    iconography_guidance = ""
    if any(term in topic_lower for term in ("shiva", "mahadev", "shiv", "शिव", "महादेव", "शंकर", "नीलकंठ")):
        iconography_guidance = """
SHAIVA ICONOGRAPHY LOCK FOR THIS PROJECT:
Depict one consistent, reverent traditional form of Lord Shiva: calm ascetic face; matted jatā hair with a clearly visible crescent moon; a subtle Ganga stream emerging from the jatā only when the scene calls for it; tripundra horizontal sacred ash marks and a clearly placed third eye; rudraksha beads; blue-throat Neelkanth detail only if visually appropriate; tiger-skin or simple traditional ascetic cloth; serpent respectfully coiled around the neck; trishula and damaru as distinct recognizable attributes. Do not replace these with a generic fantasy king's crown, random armor, extra weapons or arbitrary jewelry. Keep the same face, hair arrangement, marks, serpent, costume and attribute placement in every scene. Do not show every attribute in every close-up if the framing cannot contain it; never distort or duplicate them.
"""
    return f"""
You are the senior scriptwriter and documentary storyboard director for Sanatan AI Video Studio.
Create a premium, emotionally engaging devotional/mythological video production plan.
PROJECT TITLE: {project['title']}
TOPIC: {project['topic']}
LANGUAGE: {language}
TARGET DURATION: {duration} seconds (max 300s / 5 min)
FORMAT: {aspect}
VISUAL STYLE: {project['style']}
{style_requirement_block}
ICONOGRAPHY ACCURACY IS ESSENTIAL: Follow established Hindu scriptural and widely recognized traditional iconography for the named deity. Do not invent, omit, swap or duplicate sacred attributes. Describe the deity's canonical attributes explicitly in each relevant scene; if a detail varies by tradition, choose a widely recognized form and keep it consistent throughout. Keep the depiction reverent and culturally respectful. Do not add random extra arms, weapons, crowns, jewelry or symbols. Never put title text inside the generated image.
{iconography_guidance}
Create approximately {scene_count} scenes whose durations add up to about {duration} seconds.
Write all spoken narration and on-screen text in {language}. Keep narration natural, pronounceable,
and suitable for a warm, dignified Indian male narrator. Begin with a strong hook in the first
few seconds. Give every scene a distinct visual composition and clear cinematic camera movement.
Visual prompts must specify subject, setting, lighting, composition, camera/lens feel, aspect ratio,
and continuity. Animation prompts must describe visible subject motion and camera motion, not just
"make it cinematic". Do not claim miracles, medical cures, or unsupported historical facts.
For scriptural or traditional claims, phrase them as "परंपरा/मान्यता के अनुसार" where appropriate.
Before writing scenes, identify every recurring principal character and create a detailed reusable
character bible. Each bible must include character_id, display_name, tradition_note, visual_identity
(object of concise visual traits: face, complexion, hair, crown/headwear, costume, jewellery, body
proportions, attributes/weapons, aura), fixed_attributes (list), continuity_rules (list),
negative_constraints (list). Do not invent contradictory designs between scenes.
Every scene must include character_ids (array; empty if no recurring character) and its visual_prompt
must repeat the relevant character's fixed visual traits. Keep the same face, costume, crown,
jewellery, complexion, body proportions and attribute placement across all scenes.
Return ONLY valid JSON with exactly these keys:
{{
 "title": "string",
 "hook": "string",
 "intro": "string",
 "full_narration": "complete narration string",
 "character_bibles": [
  {{
   "character_id": "stable-kebab-case-id",
   "display_name": "character name",
   "tradition_note": "iconography caveat or tradition context",
   "visual_identity": {{"face":"...", "complexion":"...", "hair":"...", "crown":"...", "costume":"...", "jewellery":"...", "body":"...", "attributes":"...", "aura":"..."}},
   "fixed_attributes": ["..."],
   "continuity_rules": ["..."],
   "negative_constraints": ["..."]
  }}
 ],
 "scenes": [
  {{
   "scene_number": 1,
   "duration_seconds": 8,
   "narration": "spoken line",
   "character_ids": ["stable-kebab-case-id"],
   "visual_prompt": "detailed still-image prompt repeating character identity traits",
   "animation_prompt": "detailed image-to-video motion prompt",
   "on_screen_text": "short overlay text",
   "sound_design": "music and sound effects direction"
  }}
 ],
 "thumbnail_prompt": "premium thumbnail image prompt with composition and readable title placement",
 "description": "social video description",
 "hashtags": ["#tag1", "#tag2"],
 "youtube_tags": ["tag1", "tag2"],
 "editing_notes": ["practical edit note 1", "practical edit note 2"]
}}
Do not use markdown fences. Keep scene count and narration proportionate to the target duration.
""".strip()


@app.post("/api/projects/{project_id}/plan")
async def generate_project_plan(project_id: str) -> dict:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="Gemini is not connected yet. Add GEMINI_API_KEY in Render Environment Variables to enable script generation.",
        )

    with engine.connect() as connection:
        project_row = connection.execute(
            text("SELECT * FROM projects WHERE id = :project_id"),
            {"project_id": project_id},
        ).mappings().first()
    if not project_row:
        raise HTTPException(status_code=404, detail="Project not found")

    project = dict(project_row)
    model = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip()
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "contents": [{"role": "user", "parts": [{"text": build_gemini_prompt(project)}]}],
        "generationConfig": {"temperature": 0.7, "responseMimeType": "application/json"},
    }
    try:
        async with httpx.AsyncClient(timeout=90) as client:
            response = await client.post(url, params={"key": api_key}, json=payload)
            response.raise_for_status()
        data = response.json()
        text_parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
        generated_text = "".join(part.get("text", "") for part in text_parts).strip()
        plan = json.loads(generated_text)
        if not isinstance(plan, dict) or not isinstance(plan.get("scenes"), list) or not plan["scenes"]:
            raise ValueError("The generated plan is missing its scene list.")
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        try:
            error_payload = exc.response.json()
            google_message = error_payload.get("error", {}).get("message", "")
            google_status = error_payload.get("error", {}).get("status", "")
        except (ValueError, json.JSONDecodeError):
            google_message = ""
            google_status = ""

        if status == 429:
            detail = "Gemini quota/rate limit reached. Check the free-tier quota in Google AI Studio and try again later."
        elif status in (401, 403):
            detail = f"Gemini authentication/permission error ({status}). Check that this API key is active and allowed to use the Gemini API. {google_message}".strip()
        elif status == 404:
            detail = f"Gemini model not found (404). Check GEMINI_MODEL in Render. {google_message}".strip()
        else:
            detail = f"Gemini API returned HTTP {status}"
            if google_status:
                detail += f" ({google_status})"
            if google_message:
                detail += f": {google_message}"
        raise HTTPException(status_code=502, detail=detail[:700]) from exc
    except (httpx.HTTPError, ValueError, KeyError, IndexError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=502, detail=f"Gemini response could not be processed: {type(exc).__name__}. Please try again.") from exc

    created_at = datetime.now(timezone.utc).isoformat()
    serialized = json.dumps(plan, ensure_ascii=False)
    with engine.begin() as connection:
        connection.execute(
            text("""INSERT INTO project_plans (project_id, plan_json, created_at)
                    VALUES (:project_id, :plan_json, :created_at)
                    ON CONFLICT (project_id) DO UPDATE SET
                    plan_json = excluded.plan_json, created_at = excluded.created_at"""),
            {"project_id": project_id, "plan_json": serialized, "created_at": created_at},
        )
        connection.execute(
            text("UPDATE projects SET status = 'script_ready' WHERE id = :project_id"),
            {"project_id": project_id},
        )
    return {"plan": plan, "created_at": created_at}


from .media_studio import (
    enhance_image_prompt,
    generate_studio_image,
    get_studio_job_video_file,
    get_studio_media_status,
    poll_studio_job,
    submit_video_animation_job,
    upscale_studio_image,
)
from .drive_sync import (
    build_google_auth_url,
    create_oauth_state,
    disconnect_google_drive,
    exchange_code_and_store_integration,
    get_drive_status,
    get_media_asset_by_id,
    get_valid_access_token,
    init_drive_tables,
    is_drive_connected,
    list_media_assets,
    resolve_google_redirect_uri,
    schedule_drive_base64_upload,
    schedule_drive_file_upload,
    upload_file_to_drive_resumable,
    verify_oauth_state,
    GOOGLE_DRIVE_FILES_URL,
)
from .voice_cloning import (
    VIDEO_MEDIA_EXTENSIONS,
    _download_or_resolve_ref_audio,
    _read_wav_duration_seconds,
    apply_child_vocal_tract_tuning,
    cache_curated_reference_sample,
    extract_audio_from_media_file,
    format_toddler_hindi,
    get_curated_voice_preset,
    list_curated_voice_presets,
    maybe_extract_wav_from_upload,
    synthesize_toddler_gemini_fallback,
    synthesize_with_piper_offline,
    synthesize_via_voice_clone_api_url,
    synthesize_via_voice_clone_space,
)
from .songs_studio import get_hf_tokens_status as _get_shared_hf_tokens_status


class SceneImageRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=3500)
    aspect_ratio: Literal["9:16", "16:9", "1:1", "4:5"] = "9:16"
    style_preset: Literal[
        "photorealistic_mythology",
        "devotional_oil_painting",
        "traditional_indian_miniature",
        "cinematic_documentary",
        "spiritual_3d_unreal",
        "divine_watercolor",
        "flat_2d_storybook",
    ] = "photorealistic_mythology"
    model_choice: Literal[
        "auto",
        "nvidia",
        "cloudflare",
        "pollinations",
        "gemini_imagen",
        "auto_best",
        "nvidia_nim",
        "cloudflare_flux",
        "pollinations_flux",
        "qwen_image_2512",
        "flux_2_dev",
    ] = "auto"
    guidance: float = Field(default=4.5, ge=1.0, le=20.0)
    negative_prompt: str = Field(default="", max_length=1500)
    seed: int | None = Field(default=None, ge=0, le=2147483647)
    reference_images: list[str] = Field(default_factory=list, max_length=4)
    reference_labels: list[str] = Field(default_factory=list, max_length=4)
    reference_weight: float = Field(default=0.75, ge=0.0, le=1.0)

    @field_validator("model_choice", mode="before")
    @classmethod
    def normalize_model_choice(cls, value: object) -> str:
        cleaned = str(value or "auto").strip()
        if cleaned in ("", "best", "flux_1_dev", "flux_1_schnell"):
            return "auto"
        allowed = {
            "auto",
            "nvidia",
            "cloudflare",
            "pollinations",
            "gemini_imagen",
            "auto_best",
            "nvidia_nim",
            "cloudflare_flux",
            "pollinations_flux",
            "qwen_image_2512",
            "flux_2_dev",
        }
        return cleaned if cleaned in allowed else "auto"

    @field_validator("reference_images")
    @classmethod
    def validate_reference_images(cls, images: list[str]) -> list[str]:
        for image in images:
            if not image.startswith("data:image/") or ";base64," not in image:
                raise ValueError("Reference images must be base64 image data URLs.")
            if len(image) > 2_000_000:
                raise ValueError("Each reference image must be under 1.5 MB.")
        return images


class PromptEnhanceRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=2000)
    style_preset: Literal[
        "photorealistic_mythology",
        "devotional_oil_painting",
        "traditional_indian_miniature",
        "cinematic_documentary",
        "spiritual_3d_unreal",
        "divine_watercolor",
        "flat_2d_storybook",
    ] = "photorealistic_mythology"
    aspect_ratio: Literal["9:16", "16:9", "1:1", "4:5"] = "9:16"
    language: str = Field(default="Hindi", max_length=40)
    mode: Literal["image", "narration", "animation"] = "image"


class ImageUpscaleRequest(BaseModel):
    image_data: str = Field(min_length=1, max_length=16_000_000)
    scale: Literal[2, 4] = 2


@app.get("/api/media/status")
def media_status() -> dict:
    return get_studio_media_status()

@app.get("/api/media/tokens-status")
async def media_tokens_status() -> dict:
    """Expose the same non-secret HF account rotation status used by Songs Studio."""
    return await asyncio.to_thread(_get_shared_hf_tokens_status)


def _scene_image_kwargs(payload: SceneImageRequest) -> dict:
    return {
        "prompt": payload.prompt,
        "aspect_ratio": payload.aspect_ratio,
        "style_preset": payload.style_preset,
        "guidance": payload.guidance,
        "negative_prompt": payload.negative_prompt,
        "seed": payload.seed,
        "reference_images": payload.reference_images,
        "reference_labels": payload.reference_labels,
        "reference_weight": payload.reference_weight,
        "model_choice": payload.model_choice,
    }


_DRIVE_AUTO_UPLOADED_LOCK = __import__("threading").Lock()
_DRIVE_AUTO_UPLOADED_IDS: set[str] = set()


def _safe_media_slug(value: str | None, fallback: str = "media") -> str:
    raw = unicodedata.normalize("NFC", str(value or ""))
    raw = re.sub(r"[\u0300-\u036f]", "", raw)
    slug = re.sub(r"[^\w]+", "-", raw, flags=re.UNICODE).strip("-_")
    return (slug[:44] or fallback)


def _timestamped_media_filename(prefix: str, slug_source: str | None, ext: str, *, fallback: str = "media") -> str:
    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    clean_prefix = re.sub(r"[^\w-]+", "", prefix or "Sanatan")[:32] or "Sanatan"
    clean_ext = re.sub(r"[^A-Za-z0-9]", "", (ext or "bin").lstrip(".")) or "bin"
    if slug_source and str(slug_source).strip():
        slug = _safe_media_slug(slug_source, fallback)
        return f"{clean_prefix}_{slug}_{stamp}.{clean_ext}"
    return f"{clean_prefix}_{stamp}.{clean_ext}"


def _content_disposition_header(filename: str, *, inline: bool = True) -> str:
    from urllib.parse import quote

    mode = "inline" if inline else "attachment"
    ascii_name = re.sub(r"[^A-Za-z0-9._-]+", "_", filename or "sanatan-media.bin").strip("_") or "sanatan-media.bin"
    utf8_quoted = quote(filename or ascii_name)
    return f'{mode}; filename="{ascii_name}"; filename*=UTF-8\'\'{utf8_quoted}'


def _voice_drive_filename(voice_id: str, prefix: str = "Voiceover") -> str:
    lower = (voice_id or "").lower()
    if "toddler_boy" in lower or "baby_boy" in lower:
        return _timestamped_media_filename("Aarav_ToddlerBoy", "", "wav")
    if "toddler_girl" in lower or "baby_girl" in lower:
        return _timestamped_media_filename("Ananya_ToddlerGirl", "", "wav")
    return _timestamped_media_filename(prefix, voice_id, "wav", fallback="voice")


def _mark_job_drive_autosave_once(key: str) -> bool:
    with _DRIVE_AUTO_UPLOADED_LOCK:
        if key in _DRIVE_AUTO_UPLOADED_IDS:
            return False
        if len(_DRIVE_AUTO_UPLOADED_IDS) > 500:
            _DRIVE_AUTO_UPLOADED_IDS.clear()
        _DRIVE_AUTO_UPLOADED_IDS.add(key)
        return True


def _lookup_project_title(project_id: str | None) -> str | None:
    if not project_id:
        return None
    try:
        with engine.connect() as connection:
            row = connection.execute(
                text("SELECT title FROM projects WHERE id = :project_id"),
                {"project_id": project_id},
            ).mappings().first()
        return str(row["title"]) if row and row.get("title") else None
    except Exception:
        return None


@app.post("/api/projects/{project_id}/scenes/{scene_number}/image")
async def generate_scene_image(project_id: str, scene_number: int, payload: SceneImageRequest) -> dict:
    with engine.connect() as connection:
        project_row = connection.execute(
            text("SELECT id, title, format FROM projects WHERE id = :project_id"),
            {"project_id": project_id},
        ).mappings().first()
    if not project_row:
        raise HTTPException(status_code=404, detail="Project not found")

    try:
        result = await asyncio.to_thread(generate_studio_image, **_scene_image_kwargs(payload))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)[:800]) from exc

    if result.get("image_data"):
        mime = result.get("mime_type") or "image/png"
        ext = "jpg" if "jpeg" in mime else "png"
        schedule_drive_base64_upload(
            engine,
            b64_data=result["image_data"],
            file_name=_timestamped_media_filename("Project", f"{project_row.get('title') or 'Scene'}_Scene{scene_number:02d}", ext, fallback=f"Scene{scene_number:02d}"),
            mime_type=mime,
            source_studio="projects",
            asset_type="image",
            project_id=project_id,
            project_title=project_row.get("title"),
            scene_number=scene_number,
            metadata={"provider": result.get("provider"), "model": result.get("model"), "style": payload.style_preset},
        )

    return {
        "project_id": project_id,
        "scene_number": scene_number,
        **result,
    }


@app.post("/api/studio/images/generate")
async def generate_standalone_image(payload: SceneImageRequest) -> dict:
    try:
        result = await asyncio.to_thread(generate_studio_image, **_scene_image_kwargs(payload))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)[:800]) from exc

    if result.get("image_data"):
        mime = result.get("mime_type") or "image/png"
        ext = "jpg" if "jpeg" in mime else "png"
        schedule_drive_base64_upload(
            engine,
            b64_data=result["image_data"],
            file_name=_timestamped_media_filename("SanatanArt", payload.prompt[:48], ext, fallback="artwork"),
            mime_type=mime,
            source_studio="visuals",
            asset_type="image",
            metadata={"provider": result.get("provider"), "model": result.get("model"), "style": payload.style_preset},
        )
    return result


@app.post("/api/studio/animation/batch-enhance")
async def batch_enhance_animation_endpoint(request: Request) -> dict:
    body = await request.json()
    raw_scenes = body.get("scenes") if isinstance(body, dict) else None
    if not isinstance(raw_scenes, list) or not raw_scenes:
        raise HTTPException(status_code=422, detail="scenes array is required for batch animation enhancement.")
    aspect_ratio = str(body.get("aspect_ratio") or "9:16")
    default_angle = f"full-body {aspect_ratio} eye-level wide"
    neg_default = (
        "extra limbs, extra arms, extra fingers, fused fingers, duplicate characters, "
        "double characters, split screen, split panel, collage, cropped head, cropped feet, "
        "morphing faces, distorted face, watermark, text overlay"
    )
    items = []
    for sc in raw_scenes[:48]:
        base = str(sc.get("animation_prompt") or "subtle devotional camera push-in").strip()
        items.append({
            "scene_number": int(sc.get("scene_number") or 0),
            "part_label": str(sc.get("part_label") or sc.get("scene_number") or ""),
            "motion_prompt": (
                f"{base}. Gentle natural breathing, serene gaze, flowing garments, ambient aura particles, "
                "smooth parallax, strictly two arms and five fingers per hand."
            ),
            "camera_angle": default_angle,
            "subject_count": max(1, min(8, int(sc.get("subject_count") or 1))),
            "negative_prompt": neg_default,
        })
    return {"items": items, "provider": "Builtin Batch Enhancer", "model": "sanatan-template-batch", "count": len(items)}


@app.post("/api/studio/images/enhance-prompt")
async def enhance_studio_prompt(payload: PromptEnhanceRequest) -> dict:
    if payload.mode == "animation":
        cleaned = payload.prompt.strip()
        motion_out = (
            f"{cleaned}. Gentle natural breathing, subtle expressive gaze, softly swaying garments "
            "and drifting ambient particles with smooth forward camera parallax."
        )
        return {
            "original_prompt": cleaned,
            "enhanced_prompt": motion_out,
            "motion_prompt": motion_out,
            "camera_angle": f"full-body {payload.aspect_ratio} eye-level wide",
            "subject_count": 1,
            "negative_prompt": (
                "extra limbs, extra arms, extra fingers, fused fingers, duplicate characters, "
                "double characters, split screen, split panel, collage, cropped head, cropped feet, "
                "morphing faces, distorted face, watermark, text overlay"
            ),
            "mode": "animation",
            "provider": "Builtin Prompt Enhancer",
            "model": "sanatan-template-enhancer",
        }
    if payload.mode == "narration":
        cleaned = payload.prompt.strip()
        return {
            "original_prompt": cleaned,
            "enhanced_prompt": cleaned,
            "mode": "narration",
            "provider": "Builtin Prompt Enhancer",
            "model": "sanatan-template-enhancer",
        }
    return await asyncio.to_thread(
        enhance_image_prompt,
        prompt=payload.prompt,
        style_preset=payload.style_preset,
        aspect_ratio=payload.aspect_ratio,
        language=payload.language,
    )


@app.post("/api/studio/images/upscale")
async def upscale_image_endpoint(payload: ImageUpscaleRequest) -> dict:
    try:
        return await asyncio.to_thread(upscale_studio_image, image_data=payload.image_data, scale=payload.scale)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Image upscale failed: {str(exc)[:400]}") from exc


class SceneAnimationRequest(BaseModel):
    image_data: str = Field(min_length=1, max_length=12_000_000)
    motion_prompt: str = Field(default="gentle devotional temple lighting motion", min_length=3, max_length=3000)
    camera_motion: Literal[
        "dolly_push_in",
        "pan_left_to_right",
        "orbit_around_deity",
        "crane_tilt_up",
        "gentle_breathing_ambient",
    ] = "dolly_push_in"
    video_engine: Literal["auto_cinematic", "ltx_2_5_motion", "wan_2_2_realism"] = "auto_cinematic"
    duration_seconds: float = Field(default=3.5, ge=2.0, le=6.0)
    camera_angle: str = Field(default="", max_length=160)
    subject_count: int = Field(default=1, ge=1, le=8)
    negative_prompt: str = Field(default="", max_length=1200)
    fps: Literal[16, 24] = 16
    motion_strength: float = Field(default=0.65, ge=0.1, le=1.0)
    seed: int = Field(default=42, ge=0, le=2147483647)


@app.post("/api/projects/{project_id}/scenes/{scene_number}/animate", status_code=202)
async def animate_scene(project_id: str, scene_number: int, payload: SceneAnimationRequest) -> dict:
    """Queue an async I2V job across LTX-2 / Wan 2.2 Spaces and the HF_TOKENS pool."""
    with engine.connect() as connection:
        project_row = connection.execute(
            text("SELECT id FROM projects WHERE id = :project_id"),
            {"project_id": project_id},
        ).mappings().first()
    if not project_row:
        raise HTTPException(status_code=404, detail="Project not found")
    if not payload.image_data.startswith("data:image/") or ";base64," not in payload.image_data:
        raise HTTPException(status_code=422, detail="Upload a valid scene image before animation.")
    try:
        job_info = await asyncio.to_thread(
            submit_video_animation_job,
            image_data=payload.image_data,
            motion_prompt=payload.motion_prompt,
            camera_motion=payload.camera_motion,
            duration_seconds=payload.duration_seconds,
            fps=payload.fps,
            motion_strength=payload.motion_strength,
            seed=payload.seed,
            video_engine=payload.video_engine,
            project_id=project_id,
            scene_number=scene_number,
        )
    except ValueError as exc:
        msg = str(exc)
        status = 413 if "exceeds" in msg.lower() else 422
        raise HTTPException(status_code=status, detail=msg) from exc
    return {"project_id": project_id, "scene_number": scene_number, **job_info}


@app.post("/api/studio/animate", status_code=202)
async def animate_standalone_studio(payload: SceneAnimationRequest) -> dict:
    if not payload.image_data.startswith("data:image/") or ";base64," not in payload.image_data:
        raise HTTPException(status_code=422, detail="Upload a valid image before animation.")
    try:
        return await asyncio.to_thread(
            submit_video_animation_job,
            image_data=payload.image_data,
            motion_prompt=payload.motion_prompt,
            camera_motion=payload.camera_motion,
            duration_seconds=payload.duration_seconds,
            fps=payload.fps,
            motion_strength=payload.motion_strength,
            seed=payload.seed,
            video_engine=payload.video_engine,
        )
    except ValueError as exc:
        msg = str(exc)
        status = 413 if "exceeds" in msg.lower() else 422
        raise HTTPException(status_code=status, detail=msg) from exc


@app.get("/api/studio/jobs/{job_id}")
def studio_job_status(job_id: str) -> dict:
    job = poll_studio_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Animation job not found or expired.")
    if job.get("status") == "succeeded" and _mark_job_drive_autosave_once(f"video:{job_id}"):
        video_file = get_studio_job_video_file(job_id)
        if video_file is not None:
            vpath, vmime = video_file
            proj_id = job.get("project_id")
            sc_num = job.get("scene_number")
            schedule_drive_file_upload(
                engine,
                file_path=vpath,
                file_name=_timestamped_media_filename(
                    "Project" if proj_id else "SanatanMotion",
                    f"{_lookup_project_title(proj_id) or ''}_Scene{sc_num:02d}" if proj_id and sc_num else job.get("model") or job_id[:12],
                    "mp4",
                    fallback="motion",
                ),
                mime_type=vmime,
                source_studio="projects" if proj_id else "visuals",
                asset_type="video",
                project_id=proj_id,
                project_title=_lookup_project_title(proj_id),
                scene_number=sc_num,
                metadata={"provider": job.get("provider"), "model": job.get("model"), "fps": job.get("fps")},
                cleanup_after=False,
            )
    return job


@app.get("/api/studio/jobs/{job_id}/video")
def stream_studio_job_video(job_id: str) -> Response:
    resolved = get_studio_job_video_file(job_id)
    if resolved is None:
        raise HTTPException(status_code=404, detail="Animated video clip was not found or expired.")
    video_path, media_type = resolved
    return FileResponse(
        str(video_path),
        media_type=media_type,
        headers={
            "Content-Disposition": _content_disposition_header(
                _timestamped_media_filename("SanatanMotion", job_id[:16], Path(video_path).suffix or "mp4", fallback="animation"),
                inline=True,
            ),
            "Cache-Control": "no-store",
        },
    )


_TEMP_DOWNLOAD_LOCK = __import__("threading").Lock()
_TEMP_DOWNLOAD_FILES: dict[str, tuple[Path, str, str, float]] = {}
_TEMP_DOWNLOAD_TTL_SECONDS = 120.0
_TEMP_DOWNLOAD_MAX_FILES = 12


def _cleanup_temp_downloads_locked(now: float) -> None:
    expired = [k for k, (_, _, _, created) in _TEMP_DOWNLOAD_FILES.items() if (now - created) > _TEMP_DOWNLOAD_TTL_SECONDS]
    for k in expired:
        old_path, _, _, _ = _TEMP_DOWNLOAD_FILES.pop(k, (None, "", "", 0.0))
        if old_path is not None:
            try:
                old_path.unlink(missing_ok=True)
            except OSError:
                pass
    while len(_TEMP_DOWNLOAD_FILES) >= _TEMP_DOWNLOAD_MAX_FILES:
        oldest_key = min(_TEMP_DOWNLOAD_FILES.items(), key=lambda kv: kv[1][3])[0]
        old_path, _, _, _ = _TEMP_DOWNLOAD_FILES.pop(oldest_key)
        try:
            old_path.unlink(missing_ok=True)
        except OSError:
            pass


def _unlink_file_quietly(path_obj: Path) -> None:
    try:
        path_obj.unlink(missing_ok=True)
    except OSError:
        pass


def _unlink_paths_quietly(paths: list[Path]) -> None:
    for path_obj in paths:
        _unlink_file_quietly(path_obj)


async def _stream_upload_to_disk(
    upload: UploadFile,
    target_path: Path,
    *,
    max_bytes: int,
) -> int:
    """Stream UploadFile in 1 MB chunks straight to disk to stay safely within 512 MB Render RAM."""
    total = 0
    with target_path.open("wb") as fh:
        while True:
            chunk = await upload.read(1_048_576)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise HTTPException(
                    status_code=413,
                    detail=f"Uploaded file exceeds {max_bytes // (1024 * 1024)} MB limit.",
                )
            fh.write(chunk)
    return total


@app.post("/api/media/extract-audio")
async def extract_audio_from_video_endpoint(
    file: UploadFile = File(...),
    format: Literal["wav", "mp3"] = Form("wav"),
) -> Response:
    """Stream-extract WAV (24kHz mono) or MP3 (192k) audio from an uploaded video file safely within 512 MB RAM."""
    import shutil
    from starlette.background import BackgroundTask

    orig_name = file.filename or "video.mp4"
    suffix = Path(orig_name).suffix.lower() or ".mp4"
    content_type = (file.content_type or "").lower()
    if suffix not in VIDEO_MEDIA_EXTENSIONS and not content_type.startswith("video/"):
        raise HTTPException(
            status_code=400,
            detail="Unsupported file type. Upload an MP4, WebM, MOV, MKV, or AVI video.",
        )

    out_fmt = (format or "wav").strip().lower()
    if out_fmt not in ("wav", "mp3"):
        raise HTTPException(status_code=400, detail="Unsupported output format. Choose 'wav' or 'mp3'.")

    work_dir = Path(tempfile.gettempdir()) / "sanatan_extract_audio"
    work_dir.mkdir(parents=True, exist_ok=True)
    in_tmp = tempfile.NamedTemporaryFile(prefix="in_", suffix=suffix, dir=str(work_dir), delete=False)
    in_path = Path(in_tmp.name)
    in_tmp.close()
    out_tmp = tempfile.NamedTemporaryFile(prefix="out_", suffix=f".{out_fmt}", dir=str(work_dir), delete=False)
    out_path = Path(out_tmp.name)
    out_tmp.close()

    try:
        written = await _stream_upload_to_disk(file, in_path, max_bytes=150 * 1024 * 1024)
        if written <= 0:
            raise HTTPException(status_code=400, detail="Uploaded video file is empty.")
        await asyncio.to_thread(extract_audio_from_media_file, in_path, out_path, audio_format=out_fmt)
    except HTTPException:
        _unlink_paths_quietly([in_path, out_path])
        raise
    except Exception as exc:
        _unlink_paths_quietly([in_path, out_path])
        raise HTTPException(status_code=422, detail=str(exc)[:300]) from exc

    # Unlink video input immediately after extraction so disk usage stays minimal.
    _unlink_file_quietly(in_path)

    out_filename = _timestamped_media_filename(
        "ExtractedAudio",
        Path(orig_name).stem,
        out_fmt,
        fallback="VideoAudio",
    )
    out_mime = "audio/wav" if out_fmt == "wav" else "audio/mpeg"

    if is_drive_connected(engine):
        try:
            drv_tmp = tempfile.NamedTemporaryFile(prefix="sanatan_drv_ext_", suffix=f".{out_fmt}", dir=str(work_dir), delete=False)
            drv_path = Path(drv_tmp.name)
            drv_tmp.close()
            shutil.copyfile(out_path, drv_path)
            schedule_drive_file_upload(
                engine,
                file_path=drv_path,
                file_name=out_filename,
                mime_type=out_mime,
                source_studio="voiceover",
                asset_type="audio",
                metadata={"source_video": Path(orig_name).name[:120], "format": out_fmt},
                cleanup_after=True,
            )
        except Exception as exc:
            logger.warning("Drive auto-save scheduling skipped for extracted audio: %s", exc)

    return FileResponse(
        str(out_path),
        media_type=out_mime,
        headers={
            "Content-Disposition": _content_disposition_header(out_filename, inline=False),
            "X-Extracted-Filename": out_filename,
            "Access-Control-Expose-Headers": "Content-Disposition, X-Extracted-Filename",
            "Cache-Control": "no-store",
        },
        background=BackgroundTask(_unlink_file_quietly, out_path),
    )


@app.post("/api/media/download-temp")
async def create_temp_download_url(
    request: Request,
    file: UploadFile = File(...),
    filename: str = Form("sanatan-media.bin"),
) -> dict:
    """Store a temporary disk-backed download handle so Android/PWA Chrome honors exact Content-Disposition filenames."""
    import secrets
    import time as _time
    from urllib.parse import quote

    clean_name = Path(filename or file.filename or "sanatan-media.bin").name[:180] or "sanatan-media.bin"
    clean_name = re.sub(r'[\\/:*?"<>|]+', "_", clean_name)
    suffix = Path(clean_name).suffix[:12] or ".bin"
    dl_dir = Path(tempfile.gettempdir()) / "sanatan_dl_temp"
    dl_dir.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile(prefix="dl_", suffix=suffix, dir=str(dl_dir), delete=False)
    tmp_path = Path(tmp.name)
    total = 0
    max_bytes = 45 * 1024 * 1024
    try:
        while True:
            chunk = await file.read(1_048_576)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise HTTPException(status_code=413, detail="Export file exceeds temporary download limit.")
            tmp.write(chunk)
        tmp.close()
    except Exception:
        try:
            tmp.close()
        except Exception:
            pass
        tmp_path.unlink(missing_ok=True)
        raise

    token = secrets.token_urlsafe(24)
    mime = file.content_type or "application/octet-stream"
    now = _time.time()
    with _TEMP_DOWNLOAD_LOCK:
        _cleanup_temp_downloads_locked(now)
        _TEMP_DOWNLOAD_FILES[token] = (tmp_path, clean_name, mime, now)

    rel_path = f"/api/media/download-temp/{quote(token)}/{quote(clean_name)}"
    return {"download_path": rel_path, "filename": clean_name}


@app.get("/api/media/download-temp/{token}/{filename}")
@app.get("/api/media/download-temp")
def serve_temp_download_attachment(token: str = "", filename: str = "") -> Response:
    import time as _time
    from starlette.background import BackgroundTask

    clean_tok = (token or "").strip()
    if not clean_tok:
        raise HTTPException(status_code=400, detail="Missing download token.")

    now = _time.time()
    with _TEMP_DOWNLOAD_LOCK:
        _cleanup_temp_downloads_locked(now)
        entry = _TEMP_DOWNLOAD_FILES.pop(clean_tok, None)

    if not entry:
        raise HTTPException(status_code=404, detail="Temporary download link expired. Tap Download again.")

    file_path, stored_name, mime, _ = entry
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="Temporary export file unavailable.")

    target_name = Path(filename).name[:180] if filename else stored_name
    return FileResponse(
        str(file_path),
        media_type=mime,
        headers={
            "Content-Disposition": _content_disposition_header(target_name or stored_name, inline=False),
            "Cache-Control": "no-store",
        },
        background=BackgroundTask(_unlink_file_quietly, file_path),
    )


NVIDIA_MAGPIE_ZEROSHOT_URL = os.getenv("NVIDIA_MAGPIE_ZEROSHOT_URL", "").strip().rstrip("/")


@app.get("/api/voiceover/nvidia/zeroshot/status")
def nvidia_zeroshot_status() -> dict:
    """Report configuration only; never spend inference quota during a status check."""
    return {
        "provider": "NVIDIA Magpie ZeroShot",
        "configured": bool(NVIDIA_MAGPIE_ZEROSHOT_URL and _nvidia_nim_api_keys()),
        "endpoint_configured": bool(NVIDIA_MAGPIE_ZEROSHOT_URL),
        "keys_configured": bool(_nvidia_nim_api_keys()),
        "note": "Requires NVIDIA Magpie TTS Zeroshot access approval and NVIDIA_MAGPIE_ZEROSHOT_URL.",
    }


@app.post("/api/voiceover/nvidia/zeroshot")
async def generate_nvidia_zeroshot_voiceover(
    text: str = Form(..., min_length=1, max_length=5000),
    language: Literal["Hindi", "English", "Hinglish"] = Form("Hindi"),
    profile_name: Literal["Baby Girl", "Baby Boy", "Custom reference", "Toddler Boy", "Toddler Girl"] = Form("Custom reference"),
    profile_id: str = Form(""),
    audio_prompt: UploadFile | None = File(None),
) -> dict:
    """Generate speech conditioned on a user-provided reference sample using NVIDIA Magpie ZeroShot."""
    keys = _nvidia_nim_api_keys()
    if not NVIDIA_MAGPIE_ZEROSHOT_URL:
        raise HTTPException(status_code=503, detail="NVIDIA ZeroShot is not configured yet. NVIDIA must approve Magpie TTS Zeroshot access, then set NVIDIA_MAGPIE_ZEROSHOT_URL in Render.")
    if not keys:
        raise HTTPException(status_code=503, detail="No NVIDIA NIM API key is configured.")
    source = b""
    if profile_id:
        _init_drive_tables()
        with engine.connect() as connection:
            saved_profile = connection.execute(text("SELECT drive_file_id FROM nvidia_voice_reference_profiles WHERE profile_name=:name"),
                                                {"name": profile_id}).first()
        if not saved_profile:
            raise HTTPException(status_code=404, detail="Saved Toddler voice profile was not found. Save its WAV reference first.")
        source = await _drive_download_voice_reference(saved_profile[0])
    elif audio_prompt is not None:
        filename = (audio_prompt.filename or "reference.wav").lower()
        if not filename.endswith(".wav"):
            raise HTTPException(status_code=400, detail="NVIDIA ZeroShot reference must be a WAV file.")
        source = await audio_prompt.read()
    else:
        raise HTTPException(status_code=400, detail="Select a saved voice profile or upload a reference WAV.")
    if not source or len(source) > 12 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Reference WAV must be between 1 byte and 12 MB.")
    try:
        with wave.open(io.BytesIO(source), "rb") as reader:
            channels = reader.getnchannels()
            width = reader.getsampwidth()
            rate = reader.getframerate()
            frames = reader.getnframes()
            if reader.getcomptype() != "NONE" or width != 2 or channels not in (1, 2) or rate < 16000:
                raise ValueError("Use uncompressed 16-bit mono/stereo WAV at 16 kHz or higher.")
            raw = reader.readframes(min(frames, int(rate * 5)))
        if channels == 2:
            raw = audioop.tomono(raw, 2, 0.5, 0.5)
        if rate != 22050:
            raw, _ = audioop.ratecv(raw, 2, 1, rate, 22050, None)
        normalized = io.BytesIO()
        with wave.open(normalized, "wb") as writer:
            writer.setnchannels(1)
            writer.setsampwidth(2)
            writer.setframerate(22050)
            writer.writeframes(raw)
        prompt_bytes = normalized.getvalue()
        with wave.open(io.BytesIO(prompt_bytes), "rb") as check:
            prompt_duration = check.getnframes() / check.getframerate()
            if prompt_duration < 3.0:
                raise ValueError("Reference audio must contain at least 3 seconds of clear speech.")
    except (wave.Error, EOFError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid reference WAV: {str(exc)[:220]}") from exc

    text_value = prepare_voiceclone_text(text)
    if not text_value:
        raise HTTPException(status_code=400, detail="Narration text is empty.")
    language_code = {"Hindi": "hi-IN", "English": "en-US", "Hinglish": "hi-IN"}[language]
    failures = []
    async with httpx.AsyncClient(timeout=180.0) as client:
        for index, key in enumerate(keys, start=1):
            try:
                response = await client.post(
                    f"{NVIDIA_MAGPIE_ZEROSHOT_URL}/v1/audio/synthesize",
                    headers={"Authorization": f"Bearer {key}"},
                    data={
                        "text": text_value,
                        "language": language_code,
                        "voice": "Magpie-ZeroShot-Multilingual",
                        "encoding": "LINEAR_PCM",
                        "sample_rate_hz": "22050",
                        "prompt_quality": "20",
                    },
                    files={"audio_prompt": ("reference.wav", prompt_bytes, "audio/wav")},
                )
                if response.status_code in (401, 403, 429):
                    failures.append(f"key slot {index}: HTTP {response.status_code}")
                    continue
                if response.status_code >= 400:
                    try:
                        detail = response.json().get("detail") or response.json().get("error", {}).get("message") or "NVIDIA ZeroShot synthesis failed."
                    except Exception:
                        detail = "NVIDIA ZeroShot synthesis failed."
                    raise HTTPException(status_code=502, detail=f"NVIDIA ZeroShot returned HTTP {response.status_code}: {str(detail)[:240]}")
                audio_bytes = response.content
                try:
                    with wave.open(io.BytesIO(audio_bytes), "rb") as generated:
                        if generated.getcomptype() != "NONE" or generated.getnframes() == 0:
                            raise ValueError("empty or compressed WAV")
                        duration = generated.getnframes() / generated.getframerate()
                except (wave.Error, EOFError, ValueError) as exc:
                    raise HTTPException(status_code=502, detail="NVIDIA ZeroShot returned an invalid WAV file.") from exc
                return {
                    "audio_data": base64.b64encode(audio_bytes).decode("ascii"),
                    "mime_type": "audio/wav",
                    "provider": "NVIDIA Magpie ZeroShot",
                    "profile_name": profile_name,
                    "reference_duration_seconds": round(prompt_duration, 2),
                    "duration_seconds": round(duration, 2),
                    "working_key_slot": index,
                    "note": "Reference-conditioned synthesis; NVIDIA does not issue a permanent speaker ID for this zero-shot profile.",
                }
            except HTTPException:
                raise
            except httpx.HTTPError as exc:
                failures.append(f"key slot {index}: {type(exc).__name__}")
    raise HTTPException(
        status_code=502,
        detail="NVIDIA ZeroShot request failed (" + "; ".join(failures) + "). Confirm model access approval, endpoint URL, and key permissions.",
    )


class VoiceCloneRequestError(Exception):
    pass


def require_voiceclone_access(x_studio_access_token: str | None = Header(default=None)) -> None:
    """Protect billable voice-clone endpoints with an owner-managed Render secret."""
    expected = os.getenv("STUDIO_ACCESS_TOKEN", "").strip()
    if len(expected) < 32:
        raise HTTPException(
            status_code=503,
            detail="Voice Studio access is not securely configured. Set STUDIO_ACCESS_TOKEN to a random value of at least 32 characters in Render.",
        )
    import hmac
    supplied = (x_studio_access_token or "").strip()
    if not supplied or not hmac.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail="Enter the Voice Studio access key to continue.")


def require_persistent_voice_storage() -> None:
    """A Render instance's local filesystem may be ephemeral; require PostgreSQL for clone IDs."""
    if not DATABASE_URL:
        raise HTTPException(
            status_code=503,
            detail="Persistent voice storage is not configured. Connect a Render PostgreSQL database using DATABASE_URL before creating a voice clone.",
        )


@app.get("/api/voiceclone/status")
def voiceclone_status(_: None = Depends(require_voiceclone_access)) -> dict:
    sonex_configured = bool(os.getenv("SONEX_API_KEY", "").strip())
    space_configured = bool(os.getenv("VOICE_CLONE_SPACE_ID", "").strip())
    api_configured = bool(os.getenv("VOICE_CLONE_API_URL", "").strip())
    gemini_configured = bool(os.getenv("GEMINI_API_KEY", "").strip())
    curated_presets = list_curated_voice_presets()
    return {
        "configured": bool(sonex_configured or space_configured or api_configured or gemini_configured),
        "sonex_configured": sonex_configured,
        "zero_shot_space_configured": space_configured,
        "zero_shot_space_id": os.getenv("VOICE_CLONE_SPACE_ID", "").strip() or None,
        "zero_shot_api_configured": api_configured,
        "persistent_storage_ready": bool(DATABASE_URL),
        "access_protection": bool(os.getenv("STUDIO_ACCESS_TOKEN", "").strip()),
        "curated_presets": curated_presets,
        "provider": (
            "Sonex Labs Pāṇini + HF Zero-Shot Hindi Clone"
            if (sonex_configured and (space_configured or api_configured))
            else ("HF Zero-Shot Hindi Clone (IndicF5 / Qwen3-TTS / Chatterbox)" if (space_configured or api_configured) else ("Sonex Labs Pāṇini" if sonex_configured else "Gemini Expressive Hindi + Curated Presets"))
        ),
        "language_support": ["Hindi", "English", "Hinglish"],
        "privacy": "Voice samples are processed in temporary memory or private Space requests and removed after synthesis.",
    }


def _sonex_headers() -> dict:
    api_key = os.getenv("SONEX_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Sonex API key is not configured in the backend environment.")
    return {"Authorization": f"Bearer {api_key}"}


@app.get("/api/voiceclone/profiles")
def get_saved_voice_profiles(_: None = Depends(require_voiceclone_access)) -> dict:
    curated_presets = list_curated_voice_presets()
    if not DATABASE_URL:
        return {"voices": [], "presets": curated_presets, "storage_ready": False}
    with engine.connect() as connection:
        rows = connection.execute(
            text("SELECT voice_id, voice_name, created_at FROM voice_profiles ORDER BY created_at ASC")
        ).mappings().all()
    return {
        "voices": [{"id": row["voice_id"], "name": row["voice_name"], "created_at": row["created_at"], "age_category": "custom"} for row in rows],
        "presets": curated_presets,
        "storage_ready": True,
    }


@app.delete("/api/voiceclone/profiles/{voice_id}")
async def delete_saved_voice_profile(voice_id: str, _: None = Depends(require_voiceclone_access)) -> dict:
    """Permanently delete an owned Sonex custom voice, then remove its Studio profile."""
    require_persistent_voice_storage()
    with engine.connect() as connection:
        saved = connection.execute(
            text("SELECT voice_id FROM voice_profiles WHERE voice_id = :voice_id LIMIT 1"),
            {"voice_id": voice_id},
        ).first()
    if not saved:
        raise HTTPException(status_code=404, detail="Saved voice profile was not found.")

    # Verify ownership/type with Sonex before issuing the irreversible provider deletion.
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            listing = await client.get("https://api.sonexlabs.com/v1/voices", headers=_sonex_headers())
            if listing.status_code >= 400:
                raise HTTPException(status_code=502, detail=f"Could not verify Sonex voice ownership ({listing.status_code}); nothing was deleted.")
            voices = listing.json()
            if not isinstance(voices, list):
                raise HTTPException(status_code=502, detail="Sonex returned an unexpected voice list; nothing was deleted.")
            provider_voice = next((item for item in voices if str(item.get("id", "")) == voice_id), None)
            if provider_voice and provider_voice.get("type") != "custom":
                raise HTTPException(status_code=403, detail="This is a built-in Sonex voice and cannot be deleted.")
            provider_deleted = False
            if provider_voice:
                deleted = await client.delete(
                    f"https://api.sonexlabs.com/v1/voices/{voice_id}",
                    headers=_sonex_headers(),
                )
                if deleted.status_code not in (200, 204, 404):
                    detail = "Sonex could not permanently delete this voice."
                    try:
                        detail = deleted.json().get("detail") or deleted.json().get("message") or detail
                    except Exception:
                        pass
                    raise HTTPException(status_code=502, detail=f"Sonex deletion failed ({deleted.status_code}): {str(detail)[:220]}. Studio record was kept.")
                provider_deleted = deleted.status_code in (200, 204)
            # If Sonex no longer lists this saved ID, its provider copy is already absent.
    except HTTPException:
        raise
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail="Sonex is temporarily unavailable; the saved voice was not removed from Studio.") from exc

    with engine.begin() as connection:
        connection.execute(
            text("DELETE FROM voice_profiles WHERE voice_id = :voice_id"),
            {"voice_id": voice_id},
        )
    return {
        "deleted": True,
        "provider_deleted": provider_deleted,
        "voice_id": voice_id,
        "message": "Voice permanently deleted from Sonex and removed from the Studio saved list."
        if provider_deleted else "Voice was already absent from Sonex and has been removed from the Studio saved list.",
    }


@app.get("/api/voiceclone/profile")
def get_saved_voice_profile(_: None = Depends(require_voiceclone_access)) -> dict:
    """Backward-compatible single-profile response for older Studio clients."""
    data = get_saved_voice_profiles()
    voice = data["voices"][0] if data["voices"] else None
    return {"available": bool(voice), "storage_ready": data["storage_ready"],
            "voice": ({"id": voice["id"], "name": voice["name"]} if voice else None)}


@app.get("/api/voiceclone/voices")
async def sonex_list_voices(_: None = Depends(require_voiceclone_access)) -> dict:
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get("https://api.sonexlabs.com/v1/voices", headers=_sonex_headers())
        if response.status_code >= 400:
            raise HTTPException(status_code=502, detail=f"Sonex voice list failed ({response.status_code}).")
        return {"voices": response.json(), "provider": "Sonex Labs"}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Sonex is temporarily unavailable: {type(exc).__name__}.") from exc


@app.post("/api/voiceclone/clone")
async def sonex_clone_voice(
    reference_audio: UploadFile = File(...),
    name: str = Form("My Sanatan Voice", min_length=1, max_length=80),
    consent: str = Form(...),
    _: None = Depends(require_voiceclone_access),
) -> dict:
    require_persistent_voice_storage()
    if consent.lower() != "true":
        raise HTTPException(status_code=400, detail="Confirm that this is your own voice or that you have explicit permission.")
    filename = (reference_audio.filename or "voice-sample.wav").lower()
    allowed_exts = (".wav", ".mp3", ".m4a", ".ogg", ".mpeg", *VIDEO_MEDIA_EXTENSIONS)
    if not filename.endswith(allowed_exts):
        raise HTTPException(status_code=400, detail="Upload a WAV, MP3, M4A, OGG audio or MP4/WebM video sample.")
    with tempfile.TemporaryDirectory(prefix="sanatan_sonex_clone_") as tmp_dir:
        tmp_path = Path(tmp_dir)
        raw_path = tmp_path / f"upload{Path(filename).suffix or '.wav'}"
        written = await _stream_upload_to_disk(reference_audio, raw_path, max_bytes=60 * 1024 * 1024)
        if written <= 0:
            raise HTTPException(status_code=400, detail="Voice sample file is empty.")
        try:
            clean_ref_path = await asyncio.to_thread(maybe_extract_wav_from_upload, raw_path, tmp_path)
        except Exception as exc:
            raise HTTPException(status_code=422, detail=f"Could not extract voice audio from uploaded video: {str(exc)[:220]}") from exc
        if clean_ref_path.stat().st_size > 20 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Extracted voice sample must be 20 MB or smaller.")
        audio_bytes = clean_ref_path.read_bytes()
        upload_mime = "audio/wav" if clean_ref_path != raw_path else (reference_audio.content_type or "application/octet-stream")
        upload_name = clean_ref_path.name
    try:
        files = {"file": (upload_name, audio_bytes, upload_mime)}
        data = {"name": name.strip()}
        async with httpx.AsyncClient(timeout=180.0) as client:
            response = await client.post("https://api.sonexlabs.com/v1/voices/clone", headers=_sonex_headers(), data=data, files=files)
        if response.status_code >= 400:
            detail = "Sonex could not create the voice clone."
            try:
                detail = response.json().get("detail") or response.json().get("message") or detail
            except Exception:
                pass
            raise HTTPException(status_code=502, detail=f"Sonex clone failed ({response.status_code}): {str(detail)[:240]}")
        voice = response.json()
        voice_id = str(voice.get("id", "")).strip()
        if not voice_id:
            raise HTTPException(status_code=502, detail="Sonex returned a clone response without a voice ID.")
        created_at = datetime.now(timezone.utc).isoformat()
        with engine.begin() as connection:
            connection.execute(
                text("""INSERT INTO voice_profiles (profile_key, voice_id, voice_name, created_at)
                        VALUES (:profile_key, :voice_id, :voice_name, :created_at)
                        ON CONFLICT (profile_key) DO NOTHING"""),
                {"profile_key": str(uuid4()), "voice_id": voice_id, "voice_name": name.strip(), "created_at": created_at},
            )
        return {"voice": voice, "provider": "Sonex Labs Pāṇini", "saved": True}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Sonex cloning service is unavailable: {type(exc).__name__}.") from exc


def prepare_voiceclone_text(source_text: str) -> str:
    """Normalize pasted Hindi/Sanskrit text before TTS without rewriting its words."""
    normalized = unicodedata.normalize("NFC", source_text or "")
    # Remove invisible formatting characters that can split Devanagari graphemes
    # or be interpreted as unexpected token boundaries by speech providers.
    normalized = re.sub("[\\u200b-\\u200f\\u202a-\\u202e\\u2060\\ufeff]", "", normalized)
    normalized = normalized.replace("\r\n", "\n").replace("\r", "\n")
    # Newlines are layout, not spoken content. Keep punctuation as the pause cue
    # and send a single clean text stream to the clone provider.
    normalized = re.sub(r"\s+", " ", normalized)
    normalized = re.sub(r"\s+([,;:!?।॥.!?])", r"\1", normalized)
    return normalized.strip()


def apply_pronunciation_rules(source_text: str, rules_text: str) -> tuple[str, int]:
    """Apply optional, user-approved spoken-form substitutions without changing the saved script."""
    spoken_text = source_text
    rules = []
    for raw_line in (rules_text or "").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=>" not in line:
            continue
        written, spoken = (part.strip() for part in line.split("=>", 1))
        if written and spoken and len(written) <= 100 and len(spoken) <= 160:
            rules.append((written, spoken))
    rules.sort(key=lambda item: len(item[0]), reverse=True)
    applied = 0
    for written, spoken in rules:
        if written in spoken_text:
            spoken_text = spoken_text.replace(written, spoken)
            applied += 1
    return spoken_text, applied


def split_speech_for_language_detection(source_text: str) -> list[str]:
    """Isolate written lines/verses so Pāṇini can detect Sanskrit independently of surrounding Hindi."""
    parts = re.split(r"\n+|(?<=[।॥!?])\s+|(?<=[.!?])\s+", source_text.strip())
    return [part.strip() for part in parts if part.strip()]



class PronunciationPreviewRequest(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    pronunciation_rules: str = Field(default="", max_length=4000)
    preset_id: str = Field(default="", max_length=80)
    toddler_articulation: bool = Field(default=False)


@app.post("/api/voiceclone/pronunciation-preview")
def preview_voice_pronunciation(
    payload: PronunciationPreviewRequest,
    _: None = Depends(require_voiceclone_access),
) -> dict:
    """Preview written-to-spoken substitutions & optional toddler Hindi articulation without billing a TTS provider."""
    source_text = prepare_voiceclone_text(payload.text)
    if not source_text:
        raise HTTPException(status_code=400, detail="Narration text is empty.")

    accepted_rules = []
    ignored_lines = []
    seen_written = set()
    for line_number, raw_line in enumerate(payload.pronunciation_rules.splitlines(), start=1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if "=>" not in line:
            ignored_lines.append({"line": line_number, "reason": "Use written form => spoken form."})
            continue
        written, spoken = (part.strip() for part in line.split("=>", 1))
        if not written or not spoken:
            ignored_lines.append({"line": line_number, "reason": "Both written and spoken forms are required."})
            continue
        if len(written) > 100 or len(spoken) > 160:
            ignored_lines.append({"line": line_number, "reason": "Written form limit is 100 characters; spoken form limit is 160."})
            continue
        if written in seen_written:
            ignored_lines.append({"line": line_number, "reason": "Duplicate written form; the first rule is kept."})
            continue
        seen_written.add(written)
        accepted_rules.append({"written": written, "spoken": spoken, "matched": written in source_text})

    normalized_rules = "\n".join(f"{item['written']} => {item['spoken']}" for item in accepted_rules)
    preview_text, applied_count = apply_pronunciation_rules(source_text, normalized_rules)
    if payload.toddler_articulation or "toddler" in (payload.preset_id or "").lower():
        preview_text = format_toddler_hindi(
            preview_text,
            preset_id=payload.preset_id or "hindi_toddler_boy_3_4",
            articulation_enabled=bool(payload.toddler_articulation),
        )
    return {
        "preview_text": preview_text,
        "rules_applied": applied_count,
        "toddler_articulation_applied": bool(payload.toddler_articulation),
        "rules_accepted": len(accepted_rules),
        "accepted_rules": accepted_rules,
        "ignored_lines": ignored_lines,
        "provider_called": False,
        "billing_incurred": False,
        "note": "This is a text-only pronunciation preview. Listen to a short generated sample before using rules in a full narration.",
    }


def repair_repeating_digital_artifacts(frames: bytes, sample_width: int, channels: int) -> bytes:
    """Remove long, exactly repeating two-sample digital bursts sometimes returned by TTS."""
    if sample_width != 2:
        return frames
    import array
    samples = array.array("h")
    samples.frombytes(frames)
    if sys.byteorder != "little":
        samples.byteswap()
    if channels == 2:
        mono = [int((samples[i] + samples[i + 1]) / 2) for i in range(0, len(samples), 2)]
    else:
        mono = samples

    # Flag only pathological runs: the same two PCM values repeating exactly,
    # with a near-full-scale jump, for at least 32 consecutive cycles.
    spans = []
    i = 0
    while i + 65 < len(mono):
        a, b = mono[i], mono[i + 1]
        if abs(a - b) < 12000:
            i += 1
            continue
        j = i + 2
        while j + 1 < len(mono) and mono[j] == a and mono[j + 1] == b:
            j += 2
        if j - i >= 64:
            spans.append((i, min(j, len(mono))))
            i = j
        else:
            i += 1

    if not spans:
        return frames

    for start, end in spans:
        # Interpolate over the corrupted interval using the intact samples on
        # either side; a short interval is preferable to preserving a loud beep.
        left = mono[start - 1] if start > 0 else 0
        right = mono[end] if end < len(mono) else 0
        count = end - start
        for k in range(count):
            mono[start + k] = int(left + (right - left) * ((k + 1) / (count + 1)))

    if channels == 2:
        for i, value in enumerate(mono):
            samples[2 * i] = value
            samples[2 * i + 1] = value
        result = samples
    else:
        result = mono
    if sys.byteorder != "little":
        result.byteswap()
    return result.tobytes()


def _pcm_to_mono_int16_array(frames: bytes, channels: int, width: int, src_rate: int, dst_rate: int) -> array:
    if width not in (1, 2, 3, 4):
        raise ValueError("Unsupported sample width.")
    frame_bytes = channels * width
    n_frames = len(frames) // frame_bytes
    mono = array("h", (0,)) * n_frames
    for i in range(n_frames):
        off = i * frame_bytes
        if width == 1:
            s = (frames[off] - 128) * 256
            if channels >= 2:
                s = (s + (frames[off + 1] - 128) * 256) // 2
        elif width == 2:
            s = int.from_bytes(frames[off : off + 2], "little", signed=True)
            if channels >= 2:
                s2 = int.from_bytes(frames[off + 2 : off + 4], "little", signed=True)
                s = (s + s2) // 2
        else:
            s = int.from_bytes(frames[off + width - 2 : off + width], "little", signed=True)
            if channels >= 2:
                s2 = int.from_bytes(frames[off + 2 * width - 2 : off + 2 * width], "little", signed=True)
                s = (s + s2) // 2
        mono[i] = max(-32768, min(32767, s))

    if src_rate == dst_rate or not mono:
        return mono
    out_frames = max(1, int(round(n_frames * dst_rate / src_rate)))
    out = array("h", (0,)) * out_frames
    max_src = n_frames - 1
    for i in range(out_frames):
        pos = i * max_src / max(1, out_frames - 1) if out_frames > 1 else 0.0
        lo = int(pos)
        hi = min(max_src, lo + 1)
        frac = pos - lo
        out[i] = int(mono[lo] + (mono[hi] - mono[lo]) * frac)
    return out


def join_wav_segments(audio_segments: list[bytes]) -> bytes:
    """Normalize WAV chunks to 24kHz mono PCM without audioop (Python 3.13+ safe)."""
    if not audio_segments:
        raise ValueError("No audio segments were returned.")

    target_rate = 24000
    target_width = 2
    target_channels = 1
    normalized_frames: list[bytes] = []

    for audio in audio_segments:
        try:
            with wave.open(io.BytesIO(audio), "rb") as wav:
                if wav.getcomptype() != "NONE":
                    raise ValueError("Returned compressed WAV audio; uncompressed PCM is required.")
                channels = wav.getnchannels()
                width = wav.getsampwidth()
                rate = wav.getframerate()
                frames = wav.readframes(wav.getnframes())
        except (wave.Error, EOFError) as exc:
            raise ValueError("Returned audio is not a valid WAV file.") from exc

        if channels not in (1, 2) or width not in (1, 2, 3, 4) or rate <= 0:
            raise ValueError("Unsupported WAV channel, sample-width, or rate format.")

        mono_arr = _pcm_to_mono_int16_array(frames, channels, width, rate, target_rate)
        if sys.byteorder != "little":
            mono_arr.byteswap()
        norm_bytes = repair_repeating_digital_artifacts(mono_arr.tobytes(), target_width, target_channels)
        normalized_frames.append(norm_bytes)

    silence = b"\x00" * int(target_rate * 0.18) * target_width * target_channels
    output = io.BytesIO()
    with wave.open(output, "wb") as joined:
        joined.setnchannels(target_channels)
        joined.setsampwidth(target_width)
        joined.setframerate(target_rate)
        for index, frames in enumerate(normalized_frames):
            if index:
                joined.writeframesraw(silence)
            joined.writeframesraw(frames)
    return output.getvalue()


@app.post("/api/voiceclone/speech")
async def sonex_clone_speech(
    text: str = Form(..., min_length=1, max_length=5000),
    voice_id: str = Form(..., min_length=1, max_length=120),
    speed: float = Form(1.0, ge=0.5, le=2.0),
    expressiveness: float = Form(0.78, ge=0.0, le=1.0),
    pronunciation_rules: str = Form("", max_length=4000),
    toddler_articulation: str = Form("false"),
    engine: str = Form("auto"),
    reference_text: str = Form("", max_length=3000),
    reference_audio: UploadFile | None = File(None),
    _: None = Depends(require_voiceclone_access),
) -> dict:
    chosen_id = voice_id.strip()
    curated = get_curated_voice_preset(chosen_id)
    articulation_on = toddler_articulation.strip().lower() == "true"
    eff_speed = max(0.5, min(2.0, float(speed)))
    eff_expr = max(0.0, min(1.0, float(expressiveness)))

    spoken_text, pronunciation_rules_applied = apply_pronunciation_rules(text.strip(), pronunciation_rules)
    spoken_text = prepare_voiceclone_text(spoken_text)
    if articulation_on or (curated and "toddler" in (curated.get("age_category") or "")):
        spoken_text = format_toddler_hindi(
            spoken_text,
            preset_id=chosen_id,
            articulation_enabled=articulation_on,
        )
    if not spoken_text:
        raise HTTPException(status_code=400, detail="Narration text is empty after pronunciation processing.")

    voice_clone_api_url = os.getenv("VOICE_CLONE_API_URL", "").strip()
    voice_clone_space_id = os.getenv("VOICE_CLONE_SPACE_ID", "").strip()
    sonex_key = os.getenv("SONEX_API_KEY", "").strip()
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    req_engine = (engine or "auto").strip().lower()

    has_uploaded_ref = bool(reference_audio is not None and (reference_audio.filename or reference_audio.size or reference_audio.content_type))

    errors: list[str] = []
    # 1. Try zero-shot GPU HTTP API or Hugging Face Space (IndicF5 / Qwen3-TTS / Chatterbox) when configured
    if req_engine in ("auto", "api_url", "hf_space") and (voice_clone_api_url or voice_clone_space_id):
        if curated is not None or has_uploaded_ref:
            with tempfile.TemporaryDirectory(prefix="sanatan_vc_req_") as tmp_dir:
                tmp_path = Path(tmp_dir)
                ref_path: Path | None = None
                eff_ref_text = reference_text.strip()
                if has_uploaded_ref and reference_audio is not None:
                    suffix = Path((reference_audio.filename if reference_audio else "") or "ref.wav").suffix.lower() or ".wav"
                    raw_path = tmp_path / f"upload{suffix}"
                    written = await _stream_upload_to_disk(reference_audio, raw_path, max_bytes=60 * 1024 * 1024)
                    if written > 0:
                        try:
                            ref_path = await asyncio.to_thread(maybe_extract_wav_from_upload, raw_path, tmp_path)
                        except Exception as exc:
                            raise HTTPException(status_code=422, detail=f"Could not extract voice audio from video: {str(exc)[:220]}") from exc
                elif curated is not None:
                    ref_path = await asyncio.to_thread(_download_or_resolve_ref_audio, curated, tmp_path)
                    if not eff_ref_text:
                        eff_ref_text = curated.get("reference_text") or ""

                if ref_path is not None and req_engine in ("auto", "api_url") and voice_clone_api_url:
                    try:
                        audio_bytes, mime_type, provider_name = await asyncio.to_thread(
                            synthesize_via_voice_clone_api_url,
                            api_url=voice_clone_api_url,
                            text=spoken_text,
                            ref_audio_path=ref_path,
                            ref_text=eff_ref_text,
                            speed=eff_speed,
                            expressiveness=eff_expr,
                            preset_id=chosen_id if curated else "",
                            toddler_articulation=articulation_on,
                        )
                        b64_out = base64.b64encode(audio_bytes).decode("ascii")
                        schedule_drive_base64_upload(
                            engine,
                            b64_data=b64_out,
                            file_name=_voice_drive_filename(chosen_id, prefix="VoiceClone"),
                            mime_type=mime_type,
                            source_studio="voiceclone",
                            asset_type="audio",
                            metadata={"provider": provider_name, "voice_id": chosen_id},
                        )
                        return {
                            "audio_data": b64_out,
                            "mime_type": mime_type,
                            "provider": provider_name,
                            "voice_id": chosen_id,
                            "formatted_text": spoken_text,
                            "voice_fallback": False,
                            "pronunciation_rules_applied": pronunciation_rules_applied,
                            "toddler_articulation": articulation_on,
                            "audio_duration_seconds": _read_wav_duration_seconds(audio_bytes),
                            "pronunciation_rules_note": "Generated with zero-shot Hindi cloning (formant-preserving, zero robotic pitch shift).",
                        }
                    except Exception as exc:
                        errors.append(f"VOICE_CLONE_API_URL: {exc}")

                if req_engine in ("auto", "hf_space") and voice_clone_space_id and (ref_path is not None or curated is not None):
                    try:
                        audio_bytes, mime_type, provider_name = await asyncio.to_thread(
                            synthesize_via_voice_clone_space,
                            space_id=voice_clone_space_id,
                            text=spoken_text,
                            ref_audio_path=ref_path,
                            ref_text=eff_ref_text,
                            speed=eff_speed,
                            expressiveness=eff_expr,
                            preset_id=chosen_id if curated else "",
                            toddler_articulation=articulation_on,
                        )
                        b64_out = base64.b64encode(audio_bytes).decode("ascii")
                        schedule_drive_base64_upload(
                            engine,
                            b64_data=b64_out,
                            file_name=_voice_drive_filename(chosen_id, prefix="VoiceClone"),
                            mime_type=mime_type,
                            source_studio="voiceclone",
                            asset_type="audio",
                            metadata={"provider": provider_name, "voice_id": chosen_id},
                        )
                        return {
                            "audio_data": b64_out,
                            "mime_type": mime_type,
                            "provider": provider_name,
                            "voice_id": chosen_id,
                            "formatted_text": spoken_text,
                            "voice_fallback": False,
                            "pronunciation_rules_applied": pronunciation_rules_applied,
                            "toddler_articulation": articulation_on,
                            "audio_duration_seconds": _read_wav_duration_seconds(audio_bytes),
                            "pronunciation_rules_note": "Generated via Hugging Face ZeroGPU Hindi Voice Cloning (zero pitch-shift distortion).",
                        }
                    except Exception as exc:
                        errors.append(f"VOICE_CLONE_SPACE_ID: {exc}")

    # 2. Sonex Labs Pāṇini (custom saved clone ID OR mapped curated Sonex voice ID)
    sonex_voice_id = (curated.get("sonex_voice_id") if curated else chosen_id) or ""
    if req_engine in ("auto", "sonex") and sonex_key and sonex_voice_id and sonex_voice_id != "custom_upload":
        if not curated:
            require_persistent_voice_storage()
        payload = {
            "text": spoken_text,
            "voice_id": sonex_voice_id.strip(),
            "speed": eff_speed,
            "output_format": "wav",
            "sample_rate": 24000,
        }
        try:
            async with httpx.AsyncClient(timeout=180.0) as client:
                response = await client.post(
                    "https://api.sonexlabs.com/v1/speech",
                    headers=_sonex_headers(),
                    json=payload,
                )
            if response.status_code >= 400:
                detail = "Sonex speech generation failed."
                try:
                    detail = response.json().get("detail") or response.json().get("message") or detail
                except Exception:
                    pass
                raise HTTPException(status_code=502, detail=f"Sonex speech failed ({response.status_code}): {str(detail)[:240]}")
            if response.headers.get("X-Voice-Fallback", "").lower() == "true":
                raise HTTPException(status_code=502, detail="Sonex did not recognize the saved voice ID and used its default voice. Your clone was not used; please check the saved voice profile.")

            audio_bytes = response.content
            try:
                with wave.open(io.BytesIO(audio_bytes), "rb") as generated:
                    if generated.getcomptype() != "NONE" or generated.getnframes() == 0:
                        raise ValueError("Sonex returned an empty or compressed WAV response.")
                    audio_duration = generated.getnframes() / generated.getframerate()
            except (wave.Error, EOFError) as exc:
                raise HTTPException(status_code=502, detail="Sonex did not return a valid WAV audio file. No altered audio was returned.") from exc

            b64_out = base64.b64encode(audio_bytes).decode("ascii")
            schedule_drive_base64_upload(
                engine,
                b64_data=b64_out,
                file_name=_voice_drive_filename(chosen_id, prefix="VoiceClone"),
                mime_type="audio/wav",
                source_studio="voiceclone",
                asset_type="audio",
                metadata={"provider": "Sonex Labs Pāṇini", "voice_id": sonex_voice_id.strip()},
            )
            return {
                "audio_data": b64_out,
                "mime_type": "audio/wav",
                "provider": "Sonex Labs Pāṇini",
                "voice_id": sonex_voice_id.strip(),
                "formatted_text": spoken_text,
                "characters_billed": response.headers.get("X-Chars-Billed"),
                "voice_fallback": False,
                "pronunciation_rules_applied": pronunciation_rules_applied,
                "toddler_articulation": articulation_on,
                "segments_processed": 1,
                "audio_duration_seconds": round(audio_duration, 2),
                "pronunciation_rules_note": "The complete narration was generated in one Sonex request using your selected cloned voice. No separate audio segments were stitched or converted.",
            }
        except HTTPException:
            if not curated:
                raise
            errors.append("Sonex fallback unavailable")
        except httpx.HTTPError as exc:
            if not curated:
                raise HTTPException(status_code=503, detail="Sonex speech service is unavailable. Please try again later.") from exc
            errors.append(f"Sonex HTTP error: {type(exc).__name__}")

    # 3. Expressive Gemini Toddler Persona fallback for curated toddler presets (no pitch shift!)
    if curated is not None and gemini_key:
        try:
            audio_bytes, mime_type, provider_name = await asyncio.to_thread(
                synthesize_toddler_gemini_fallback,
                text=spoken_text,
                preset=curated,
                speed=eff_speed,
                expressiveness=eff_expr,
            )
            b64_out = base64.b64encode(audio_bytes).decode("ascii")
            schedule_drive_base64_upload(
                engine,
                b64_data=b64_out,
                file_name=_voice_drive_filename(chosen_id, prefix="ToddlerVoice"),
                mime_type=mime_type,
                source_studio="voiceclone",
                asset_type="audio",
                metadata={"provider": provider_name, "voice_id": chosen_id},
            )
            return {
                "audio_data": b64_out,
                "mime_type": mime_type,
                "provider": provider_name,
                "voice_id": chosen_id,
                "formatted_text": spoken_text,
                "voice_fallback": bool(voice_clone_space_id or voice_clone_api_url or sonex_key),
                "pronunciation_rules_applied": pronunciation_rules_applied,
                "toddler_articulation": articulation_on,
                "audio_duration_seconds": _read_wav_duration_seconds(audio_bytes),
                "pronunciation_rules_note": "Synthesized via age-matched Gemini expressive toddler delivery with breath pauses (zero pitch-shift artifacts). Add reference.wav or VOICE_CLONE_SPACE_ID for true zero-shot cloning.",
            }
        except Exception as exc:
            errors.append(f"Gemini fallback: {exc}")

    # 4. Optional offline Piper fallback, strictly after the configured cloud/clone providers.
    if os.getenv("PIPER_MODEL_PATH", "").strip():
        try:
            audio_bytes, mime_type, provider_name = await asyncio.to_thread(
                synthesize_with_piper_offline,
                spoken_text,
            )
            b64_out = base64.b64encode(audio_bytes).decode("ascii")
            schedule_drive_base64_upload(
                engine,
                b64_data=b64_out,
                file_name=_voice_drive_filename(chosen_id or "offline", prefix="PiperVoice"),
                mime_type=mime_type,
                source_studio="voiceclone",
                asset_type="audio",
                metadata={"provider": provider_name, "voice_id": chosen_id or "piper-offline"},
            )
            return {
                "audio_data": b64_out,
                "mime_type": mime_type,
                "provider": provider_name,
                "voice_id": chosen_id or "piper-offline",
                "formatted_text": spoken_text,
                "voice_fallback": True,
                "pronunciation_rules_applied": pronunciation_rules_applied,
                "toddler_articulation": articulation_on,
                "audio_duration_seconds": _read_wav_duration_seconds(audio_bytes),
            }
        except Exception as exc:
            errors.append(f"Piper offline fallback: {type(exc).__name__}: {str(exc)[:180]}")

    if not curated:
        require_persistent_voice_storage()
        _sonex_headers()
    raise HTTPException(
        status_code=503,
        detail="; ".join(errors)[:500] or "No voice cloning provider (VOICE_CLONE_SPACE_ID, VOICE_CLONE_API_URL, SONEX_API_KEY, or GEMINI_API_KEY) succeeded.",
    )


class VoiceoverRequest(BaseModel):
    text: str = Field(min_length=1, max_length=24000)
    language: Literal["Hindi", "English", "Hinglish"] = "Hindi"
    voice: str = Field(default="Gacrux", max_length=40)
    voice_persona: Literal["natural", "baby_boy", "baby_girl", "child", "whisper", "rishi", "elder", "rakshas", "friendly_adult"] = "natural"
    delivery_style: Literal["normal", "calm", "energetic", "documentary", "devotional", "storytelling", "cinematic", "conversational", "news", "explainer", "suspense", "soothing", "children", "trailer"] = "documentary"
    pace: Literal["slow", "measured", "conversational", "brisk"] = "measured"
    emotion: Literal["warm", "devotional", "serious", "joyful", "dramatic", "gentle", "neutral"] = "warm"
    accent: Literal["Indian Hindi", "Neutral Hindi"] = "Indian Hindi"
    preset_id: str = Field(default="", max_length=80)
    speed: float = Field(default=1.0, ge=0.80, le=1.20)
    expressiveness: float = Field(default=0.78, ge=0.0, le=1.0)
    toddler_articulation: bool = Field(default=False)


def _nvidia_nim_api_keys() -> list[str]:
    """Read configured NVIDIA NIM keys without ever exposing their values."""
    keys: list[str] = []
    for raw in (os.getenv("NVIDIA_API_KEYS", ""), os.getenv("NVIDIA_API_KEY", "")):
        for item in re.split(r"[,;\\s]+", raw.strip()):
            key = item.strip()
            if key and key not in keys:
                keys.append(key)
    return keys


NVIDIA_MAGPIE_TTS_URL = "https://877104f7-e885-42b9-8de8-f6e4c6303969.invocation.api.nvcf.nvidia.com"


@app.get("/api/voiceover/nvidia/voices")
async def list_nvidia_magpie_voices() -> dict:
    """Verify configured NVIDIA NIM credentials and return Magpie's real voice catalog."""
    keys = _nvidia_nim_api_keys()
    if not keys:
        raise HTTPException(status_code=503, detail="No NVIDIA NIM key is configured. Add NVIDIA_API_KEYS in Render.")
    failures = []
    async with httpx.AsyncClient(timeout=35.0) as client:
        for index, key in enumerate(keys, start=1):
            try:
                response = await client.get(
                    f"{NVIDIA_MAGPIE_TTS_URL}/v1/audio/list_voices",
                    headers={"Authorization": f"Bearer {key}"},
                )
                if response.status_code == 200:
                    catalog = response.json()
                    return {
                        "provider": "NVIDIA Magpie TTS",
                        "authenticated": True,
                        "configured_key_count": len(keys),
                        "working_key_slot": index,
                        "catalog": catalog,
                    }
                failures.append(f"key slot {index}: HTTP {response.status_code}")
                if response.status_code not in (401, 403, 429):
                    break
            except httpx.HTTPError as exc:
                failures.append(f"key slot {index}: {type(exc).__name__}")
    raise HTTPException(
        status_code=502,
        detail="NVIDIA Magpie voice catalog could not be loaded (" + "; ".join(failures) + "). Check key access to this NIM model.",
    )


class NvidiaVoiceoverRequest(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    language: Literal["Hindi", "English", "Hinglish"] = "Hindi"
    voice: str = Field(min_length=1, max_length=160)


@app.post("/api/voiceover/nvidia")
async def generate_nvidia_magpie_voiceover(payload: NvidiaVoiceoverRequest) -> dict:
    """Generate speech with NVIDIA Magpie using a real catalog voice ID, not pitch/effect simulation."""
    keys = _nvidia_nim_api_keys()
    if not keys:
        raise HTTPException(status_code=503, detail="No NVIDIA NIM key is configured in Render.")
    language_code = {"Hindi": "hi-IN", "English": "en-US", "Hinglish": "hi-IN"}[payload.language]
    text_value = prepare_voiceclone_text(payload.text)
    if not text_value:
        raise HTTPException(status_code=400, detail="Narration text is empty.")
    failures = []
    async with httpx.AsyncClient(timeout=180.0) as client:
        for index, key in enumerate(keys, start=1):
            try:
                catalog_response = await client.get(
                    f"{NVIDIA_MAGPIE_TTS_URL}/v1/audio/list_voices",
                    headers={"Authorization": f"Bearer {key}"},
                )
                if catalog_response.status_code != 200:
                    failures.append(f"key slot {index}: catalog HTTP {catalog_response.status_code}")
                    if catalog_response.status_code in (401, 403, 429):
                        continue
                    break
                catalog = catalog_response.json()
                available = {
                    voice_name
                    for locale_data in catalog.values()
                    if isinstance(locale_data, dict)
                    for voice_name in locale_data.get("voices", [])
                }
                if payload.voice not in available:
                    raise HTTPException(status_code=400, detail="Selected NVIDIA voice is not present in the live Magpie voice catalog. Refresh the voice list and select an available voice.")
                response = await client.post(
                    f"{NVIDIA_MAGPIE_TTS_URL}/v1/audio/synthesize",
                    headers={"Authorization": f"Bearer {key}"},
                    data={
                        "text": text_value,
                        "language": language_code,
                        "voice": payload.voice,
                        "encoding": "LINEAR_PCM",
                        "sample_rate_hz": "44100",
                    },
                )
                if response.status_code >= 400:
                    detail = "NVIDIA Magpie speech synthesis failed."
                    try:
                        detail = response.json().get("detail") or response.json().get("error", {}).get("message") or detail
                    except Exception:
                        pass
                    if response.status_code in (401, 403, 429):
                        failures.append(f"key slot {index}: synthesis HTTP {response.status_code}")
                        continue
                    raise HTTPException(status_code=502, detail=f"NVIDIA Magpie returned HTTP {response.status_code}: {str(detail)[:240]}")
                audio_bytes = response.content
                try:
                    with wave.open(io.BytesIO(audio_bytes), "rb") as generated:
                        if generated.getcomptype() != "NONE" or generated.getnframes() == 0:
                            raise ValueError("empty or compressed WAV")
                        duration = generated.getnframes() / generated.getframerate()
                except (wave.Error, EOFError, ValueError) as exc:
                    raise HTTPException(status_code=502, detail="NVIDIA Magpie returned an invalid WAV file.") from exc
                return {
                    "audio_data": base64.b64encode(audio_bytes).decode("ascii"),
                    "mime_type": "audio/wav",
                    "provider": "NVIDIA Magpie TTS",
                    "voice": payload.voice,
                    "language_code": language_code,
                    "audio_duration_seconds": round(duration, 2),
                    "fallback_used": False,
                }
            except HTTPException:
                raise
            except httpx.HTTPError as exc:
                failures.append(f"key slot {index}: {type(exc).__name__}")
    raise HTTPException(status_code=502, detail="NVIDIA Magpie TTS is unavailable for the configured keys (" + "; ".join(failures) + ").")


@app.post("/api/voiceover/gemini")
async def generate_standalone_gemini_voiceover(payload: VoiceoverRequest) -> dict:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Gemini API key is not configured on the Studio backend.")
    curated = get_curated_voice_preset(payload.preset_id) if payload.preset_id else None
    raw_text = payload.text.strip()
    if payload.toddler_articulation or (curated and "toddler" in (curated.get("age_category") or "")):
        raw_text = format_toddler_hindi(
            raw_text,
            preset_id=payload.preset_id or "hindi_toddler_boy_3_4",
            articulation_enabled=bool(payload.toddler_articulation),
        )
    if curated is not None:
        audio_bytes, mime_type, provider_name = await asyncio.to_thread(
            synthesize_toddler_gemini_fallback,
            text=raw_text,
            preset=curated,
            speed=payload.speed,
            expressiveness=payload.expressiveness,
        )
        b64_out = base64.b64encode(audio_bytes).decode("ascii")
        schedule_drive_base64_upload(
            engine,
            b64_data=b64_out,
            file_name=_voice_drive_filename(curated["id"], prefix="Voiceover"),
            mime_type=mime_type,
            source_studio="voiceover",
            asset_type="audio",
            metadata={"provider": provider_name, "voice": curated["name"], "language": payload.language},
        )
        return {
            "mime_type": mime_type,
            "audio_data": b64_out,
            "provider": provider_name,
            "model": os.getenv("GEMINI_TTS_MODEL", "gemini-3.8-flash-tts").strip(),
            "voice": curated["name"],
            "formatted_text": raw_text,
        }
    model = os.getenv("GEMINI_TTS_MODEL", "gemini-3.8-flash-tts").strip()
    voice = payload.voice.strip()
    # Prefer a dedicated designed voice when configured. Otherwise use the
    # selected Gemini speaker with an explicitly identified prompt-directed
    # character performance; never claim this is a separate stored voice.
    designed_voice_env = {
        "baby_girl": "GEMINI_VOICE_BABY_GIRL_ID",
        "baby_boy": "GEMINI_VOICE_BABY_BOY_ID",
        "elder": "GEMINI_VOICE_ELDER_MAN_ID",
        "rakshas": "GEMINI_VOICE_RAKSHAS_ID",
    }
    required_voice_env = designed_voice_env.get(payload.voice_persona)
    character_mode = "natural"
    if required_voice_env:
        designed_voice_id = os.getenv(required_voice_env, "").strip()
        if designed_voice_id:
            voice = designed_voice_id
            character_mode = "dedicated_designed_voice"
        else:
            character_mode = "prompt_directed_experimental"
            if payload.voice_persona == "baby_boy":
                voice = "Aoede"
            elif payload.voice_persona in ("baby_girl", "child"):
                voice = "Leda"
    personas = {
        "natural": "Use the selected voice's natural identity and timbre. Do not imitate another age or alter pitch.",
        "baby_boy": "Perform as a believable 3–4-year-old toddler boy speaking directly to his mother in natural Indian Hindi. The voice should have the spontaneous, small, light, youthful vocal quality and expressive pitch movement of a preschool child, with innocent curiosity, tiny hesitations, soft playful emphasis and age-appropriate articulation. It must sound like a young child voice, not an adult narrator acting cute and not a cartoon/chipmunk. Keep the words intelligible and the delivery conversational. Do not force falsetto, mechanically pitch-shift, sing, exaggerate baby-talk, squeak, or add echo/reverb.",
        "baby_girl": "Perform as a believable 3–4-year-old toddler girl speaking directly to her mother in natural Indian Hindi. The voice should have the spontaneous, small, light, youthful vocal quality and expressive pitch movement of a preschool child, with innocent sweetness, tiny hesitations, soft playful emphasis and age-appropriate articulation. It must sound like a young child voice, not an adult narrator acting cute and not a cartoon/chipmunk. Keep the words intelligible and the delivery conversational. Do not force falsetto, mechanically pitch-shift, sing, exaggerate baby-talk, squeak, or add echo/reverb.",
        "child": "A natural young child narrator speaking Hindi conversationally, curious and expressive with youthful lightness, natural pauses, lively intonation and crisp age-appropriate articulation. Sound like a real child speaking, not an adult imitating a cartoon. Keep the performance believable and intelligible; no singing, baby-talk, forced falsetto, mechanical pitch shifting, echo or reverb.",
        "whisper": "A real intimate whisper, very soft and close, gently articulated, still intelligible. No echo, reverb or artificial breath fragments.",
        "rishi": "A naturally mature Indian sage-like male narrator, calm, grounded, resonant and wise, with gentle gravitas. Keep the original vocal timbre; do not lower pitch mechanically. No echo or reverb.",
        "elder": "A naturally aged storyteller, warm and measured, with subtle age and calm phrasing. Do not simulate age by pitch shifting or adding echo.",
        "rakshas": "A fictional mythological rakshasa character with a very deep, rough, powerful and ominous voice; every Hindi word must remain clearly articulated and intelligible. No unintelligible growling, distortion or excessive effects.",
        "friendly_adult": "A warm, friendly, natural adult conversational voice, relaxed and expressive."
    }
    styles = {
        "normal": "natural and balanced narration", "calm": "calm, gentle narration",
        "energetic": "energetic and expressive narration", "documentary": "polished premium documentary narration with measured authority",
        "devotional": "reverent devotional narration, humble and spiritually warm", "storytelling": "emotionally engaging human storytelling with expressive phrasing",
        "cinematic": "deep cinematic narration with restrained gravitas", "conversational": "relaxed natural conversation, as if speaking to one person",
        "news": "clear authoritative news presenter delivery", "explainer": "lively accessible explainer delivery",
        "suspense": "controlled suspenseful mystery narration, building tension gradually", "soothing": "soft reassuring soothing narration",
        "children": "friendly playful storytelling suitable for children", "trailer": "powerful dramatic trailer-style delivery"
    }
    paces = {"slow": "slow pace, crisp articulation", "measured": "measured pace with varied natural pauses",
             "conversational": "natural conversational rhythm", "brisk": "brisk lively pace without rushing words"}
    emotions = {"warm": "warm and approachable", "devotional": "reverent and heartfelt", "serious": "serious and authoritative",
                "joyful": "joyful and uplifting", "dramatic": "dramatic and intense", "gentle": "gentle and soothing",
                "neutral": "neutral and balanced"}
    language_direction = (
        f"Speak fluent {payload.accent} in a connected, natural Indian Hindi flow. "
        "Pronounce every Devanagari word clearly and completely, with accurate matras, "
        "anusvara, visarga, and conjunct consonants. Keep words joined into natural phrases; "
        "do not insert pauses between ordinary words or break a word into syllables. "
        "For Sanskrit mantras, use a reverent, careful, traditional pronunciation."
        if payload.language in ("Hindi", "Hinglish")
        else "Speak in clear natural English with authentic pronunciation and connected phrasing."
    )
    speed_note = (
        " slightly relaxed unhurried pace," if payload.speed <= 0.9
        else (" slightly brisk energetic pace," if payload.speed >= 1.1 else "")
    )
    style = (
        f"{language_direction} Voice character: {personas[payload.voice_persona]} "
        f"Use a human-sounding voice performance: {styles[payload.delivery_style]}, "
        f"{paces[payload.pace]},{speed_note} {emotions[payload.emotion]}. Keep the narration smooth and continuous, "
        "with brief pauses only at commas and clear sentence endings; avoid repeated stop-start delivery, "
        "unnatural gaps, clipped word endings, breathy fragments, flat monotone, robotic cadence, "
        "exaggerated theatricality, and rushed syllables. Maintain consistent volume and speaking distance. "
        "Do not sing. Read only the supplied script; do not add, omit, or repeat words."
    )
    request_body = {
        "model": model,
        "input": [{"type": "user_input", "content": [{
            "type": "text", "text": raw_text,
            "annotations": [{"type": "speech_metadata", "style": style}]
        }]}],
        "response_format": {"type": "audio"},
        "generation_config": {"speech_config": [{"voice": voice}]}
    }
    try:
        async with httpx.AsyncClient(timeout=240) as client:
            response = await client.post(
                "https://generativelanguage.googleapis.com/v1beta/interactions",
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=request_body
            )
            response.raise_for_status()
        data = response.json()
        audio_b64 = None
        for step in data.get("steps", []):
            if step.get("type") == "model_output":
                for item in step.get("content", []):
                    if item.get("type") == "audio" and item.get("data"):
                        audio_b64 = item["data"]
        if not audio_b64 and isinstance(data.get("output_audio"), dict):
            audio_b64 = data["output_audio"].get("data")
        if not audio_b64:
            raise ValueError("Gemini returned no audio data.")
        provider_label = "Gemini TTS"
        if character_mode != "dedicated_designed_voice" and payload.voice_persona in ("baby_boy", "baby_girl", "child"):
            persona_preset_id = "hindi_toddler_boy_3_4" if payload.voice_persona == "baby_boy" else "hindi_toddler_girl_2"
            tuned_wav, tune_mode = await asyncio.to_thread(
                apply_child_vocal_tract_tuning,
                base64.b64decode(audio_b64),
                preset_id=persona_preset_id,
                age_category=payload.voice_persona,
            )
            audio_b64 = base64.b64encode(tuned_wav).decode("ascii")
            provider_label = f"Gemini TTS ({voice}, {tune_mode})"
            if payload.voice_persona in ("baby_boy", "baby_girl"):
                await asyncio.to_thread(cache_curated_reference_sample, persona_preset_id, tuned_wav)
        schedule_drive_base64_upload(
            engine,
            b64_data=audio_b64,
            file_name=_voice_drive_filename(
                payload.voice_persona if payload.voice_persona in ("baby_boy", "baby_girl") else voice,
                prefix="Voiceover",
            ),
            mime_type="audio/wav",
            source_studio="voiceover",
            asset_type="audio",
            metadata={"provider": provider_label, "voice": voice, "language": payload.language},
        )
        return {"mime_type": "audio/wav", "audio_data": audio_b64,
                "provider": provider_label, "model": model, "voice": voice,
                "character_mode": character_mode,
                "character_note": ("Dedicated designed voice" if character_mode == "dedicated_designed_voice"
                                   else "Prompt-directed experimental performance; not a separate stored voice"
                                   if character_mode == "prompt_directed_experimental"
                                   else "Natural selected voice")}
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        detail_text = exc.response.text[:500]
        if status == 429:
            detail_text = "Gemini free-tier quota or rate limit reached. Try after quota reset. " + detail_text
        elif status in (401, 403):
            detail_text = "Gemini API permission error. Check the configured API key and model access. " + detail_text
        raise HTTPException(status_code=502, detail=f"Gemini TTS returned HTTP {status}: {detail_text}") from exc
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(status_code=502, detail=f"Gemini TTS response could not be processed: {type(exc).__name__}.") from exc


@app.post("/api/projects/{project_id}/voiceover")
async def generate_project_voiceover(project_id: str, payload: VoiceoverRequest) -> dict:
    # Keep project narration on the exact same Gemini path as standalone narration.
    # This guarantees persona IDs, pronunciation direction, delivery, pace, emotion,
    # quota errors and audio parsing behave identically in both Studio workflows.
    with engine.connect() as connection:
        project_row = connection.execute(
            text("SELECT id, title FROM projects WHERE id = :project_id"),
            {"project_id": project_id},
        ).mappings().first()
    if not project_row:
        raise HTTPException(status_code=404, detail="Project not found")

    result = await generate_standalone_gemini_voiceover(payload)
    if result.get("audio_data"):
        schedule_drive_base64_upload(
            engine,
            b64_data=result["audio_data"],
            file_name=_timestamped_media_filename(
                "Project",
                f"{project_row.get('title') or 'Narration'}_{result.get('voice', payload.voice)}",
                "wav",
                fallback="narration",
            ),
            mime_type=result.get("mime_type") or "audio/wav",
            source_studio="projects",
            asset_type="audio",
            project_id=project_id,
            project_title=project_row.get("title"),
            metadata={"provider": result.get("provider"), "voice": result.get("voice")},
        )
    return {"project_id": project_id, **result}


# ------------------------------ Songs Studio ------------------------------
# Calls the public Reubencf/Kiku-ACE-Step-15 Space (with automatic verified fallbacks) via gradio_client.
# ACESTEP_SPACE_ID and ACESTEP_API_BASE_URL remain optional explicit overrides; no paid fallback is used.
import urllib.error
from urllib.parse import urlsplit, urlencode, parse_qsl
from fastapi.responses import FileResponse, Response
from .songs_studio import (
    acestep_config as _acestep_config,
    compose_song_prompt,
    delete_voice_preset,
    detect_audio_media_type,
    get_hf_song_audio_file,
    get_hf_songs_status,
    get_hf_tokens_status,
    get_voice_preset_audio_path,
    inspect_hf_space_endpoints,
    is_hf_song_job,
    list_voice_presets,
    poll_hf_song_job,
    read_hf_song_audio,
    read_voice_preset_audio,
    resolve_target_duration_seconds,
    save_voice_preset,
    submit_hf_song_job,
)


class VoicePresetCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    category: Literal["male", "female", "duet"] = "male"
    audio_base64: str = Field(min_length=1, max_length=12_000_000)
    filename: str | None = Field(default=None, max_length=120)


class SongGenerationRequest(BaseModel):
    title: str | None = Field(default=None, max_length=160)
    caption: str = Field(min_length=8, max_length=2000)
    lyrics: str = Field(min_length=1, max_length=12000)
    duration_seconds: int | float | str | None = Field(default="auto")
    language: Literal["hi", "sa", "en"] = "hi"
    model: str = Field(default="acestep-v15", max_length=80)
    engine: str | None = Field(default=None, max_length=80)
    vocal_direction: str | None = Field(default=None, max_length=120)
    vocal_style: str | None = Field(default=None, max_length=200)
    music_style: str | None = Field(default=None, max_length=200)
    ref_audio: str | None = Field(default=None, max_length=15_000_000)
    audio_format: Literal["mp3", "wav", "flac"] = "mp3"
    seed: int | None = Field(default=None, ge=-1, le=2147483647)


def _acestep_headers(key: str) -> dict:
    return {"Authorization": f"Bearer {key}"} if key else {}


def _acestep_data(payload: dict) -> dict | list:
    if not isinstance(payload, dict):
        raise HTTPException(status_code=502, detail="ACE-Step returned an invalid response.")
    if payload.get("error"):
        raise HTTPException(status_code=502, detail=str(payload["error"])[:400])
    if payload.get("code", 200) != 200:
        raise HTTPException(status_code=502, detail=f"ACE-Step returned code {payload.get('code')}.")
    return payload.get("data", payload)


@app.get("/api/songs/provider-info")
async def songs_provider_info() -> dict:
    """Inspect the public ACE-Step Gradio API without starting a paid service."""
    try:
        return await asyncio.to_thread(inspect_hf_space_endpoints)
    except Exception as exc:
        return {
            "provider": "ACE-Step v1.5 Hugging Face ZeroGPU",
            "reachable": False,
            "message": f"Could not inspect public Gradio API ({type(exc).__name__}).",
        }


@app.get("/api/songs/tokens-status")
async def songs_tokens_status() -> dict:
    """Return non-secret quota and rotation status across configured HF_TOKENS."""
    return await asyncio.to_thread(get_hf_tokens_status)


@app.get("/api/songs/voice-presets")
async def get_song_voice_presets() -> dict:
    """Return built-in and persistent custom saved singer reference presets."""
    return await asyncio.to_thread(list_voice_presets)


@app.post("/api/songs/voice-presets", status_code=201)
async def create_song_voice_preset(request: Request) -> dict:
    """Normalize (<=30s, 44.1kHz) and persist a custom Indian singer reference audio clip."""
    content_type = (request.headers.get("content-type") or "").lower()
    name = ""
    category = "male"
    audio_base64 = ""
    raw_bytes: bytes | None = None
    filename = ""

    if "multipart/form-data" in content_type:
        form_data = await request.form()
        name = str(form_data.get("name") or "").strip()
        category = str(form_data.get("category") or "male").strip().lower()
        upload = form_data.get("file")
        if upload is not None and hasattr(upload, "read"):
            raw_bytes = await upload.read()
            filename = str(getattr(upload, "filename", "") or "")
        else:
            audio_base64 = str(form_data.get("audio_base64") or "").strip()
            filename = str(form_data.get("filename") or "").strip()
    else:
        try:
            body_json = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Invalid voice preset request body.") from exc
        if not isinstance(body_json, dict):
            raise HTTPException(status_code=400, detail="Voice preset payload must be a JSON object.")
        parsed = VoicePresetCreateRequest(**body_json)
        name = parsed.name
        category = parsed.category
        audio_base64 = parsed.audio_base64
        filename = parsed.filename or ""

    try:
        return await asyncio.to_thread(
            save_voice_preset,
            name=name,
            category=category,
            audio_base64=audio_base64,
            raw_bytes=raw_bytes,
            filename=filename,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get("/api/songs/voice-presets/{preset_id}/audio")
async def get_song_voice_preset_audio(preset_id: str) -> Response:
    """Stream saved custom singer reference audio via FileResponse."""
    if not re.fullmatch(r"[A-Za-z0-9._:-]{1,120}", preset_id):
        raise HTTPException(status_code=400, detail="Invalid voice preset ID.")
    audio_path = await asyncio.to_thread(get_voice_preset_audio_path, preset_id)
    if audio_path is None or not audio_path.is_file():
        raise HTTPException(status_code=404, detail="Saved singer voice preset was not found.")
    media_type = detect_audio_media_type(audio_path, fallback_format=audio_path.suffix.lstrip(".") or "mp3")
    return FileResponse(
        str(audio_path),
        media_type=media_type,
        headers={"Content-Disposition": "inline", "Cache-Control": "no-store"},
    )


@app.delete("/api/songs/voice-presets/{preset_id}")
async def remove_song_voice_preset(preset_id: str) -> dict:
    """Delete a custom saved singer reference preset."""
    if not re.fullmatch(r"[A-Za-z0-9._:-]{1,120}", preset_id):
        raise HTTPException(status_code=400, detail="Invalid voice preset ID.")
    try:
        return await asyncio.to_thread(delete_voice_preset, preset_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/songs/status")
async def songs_provider_status() -> dict:
    base, key = _acestep_config()
    if not base:
        return await asyncio.to_thread(get_hf_songs_status)
    try:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as client:
            health = await client.get(base + "/health", headers=_acestep_headers(key))
            health.raise_for_status()
            health_data = _acestep_data(health.json())
            if not isinstance(health_data, dict) or health_data.get("status") != "ok":
                return {"configured": True, "reachable": False, "provider": "ACE-Step 1.5",
                        "message": "ACE-Step health response did not confirm a ready service."}
            models_response = await client.get(base + "/v1/models", headers=_acestep_headers(key))
            models_response.raise_for_status()
            model_data = _acestep_data(models_response.json())
            models = model_data.get("models", []) if isinstance(model_data, dict) else []
            return {"configured": True, "reachable": True, "provider": "ACE-Step 1.5",
                    "models": models,
                    "default_model": model_data.get("default_model") if isinstance(model_data, dict) else None,
                    "message": "Custom ACE-Step API override is healthy. GPU service is reachable."}
    except HTTPException as exc:
        return {"configured": True, "reachable": False, "provider": "ACE-Step 1.5", "message": str(exc.detail)}
    except httpx.HTTPStatusError as exc:
        return {"configured": True, "reachable": False, "provider": "ACE-Step 1.5",
                "message": f"ACE-Step endpoint returned HTTP {exc.response.status_code}."}
    except httpx.HTTPError as exc:
        return {"configured": True, "reachable": False, "provider": "ACE-Step 1.5",
                "message": f"ACE-Step endpoint is temporarily unreachable ({type(exc).__name__})."}
    except (ValueError, TypeError):
        return {"configured": True, "reachable": False, "provider": "ACE-Step 1.5",
                "message": "ACE-Step returned an unreadable health response."}


@app.post("/api/songs/generate", status_code=202)
async def create_song_generation(payload: SongGenerationRequest) -> dict:
    raw_ref = (payload.ref_audio or "").strip()
    if raw_ref and raw_ref.lower() not in (
        "none", "off", "disable", "disabled",
        "preset:male", "indian-male", "male",
        "preset:female", "indian-female", "female",
        "preset:duet", "kirtan-duet", "duet",
    ):
        if raw_ref.startswith("data:audio/") and ";base64," in raw_ref:
            try:
                decoded = base64.b64decode(raw_ref.split(",", 1)[1], validate=True)
            except (ValueError, binascii.Error) as exc:
                raise HTTPException(status_code=422, detail="Uploaded reference audio file data is invalid.") from exc
            if not decoded or len(decoded) > 10_000_000:
                raise HTTPException(status_code=413, detail="Reference singer audio must be smaller than 10 MB.")
        elif get_voice_preset_audio_path(raw_ref) is not None:
            pass
        else:
            parsed_ref = urlsplit(raw_ref)
            if parsed_ref.scheme not in ("http", "https") or not parsed_ref.netloc:
                raise HTTPException(
                    status_code=422,
                    detail="Reference singer audio must be a saved preset, http(s) URL, or uploaded audio file.",
                )

    raw_duration = payload.duration_seconds
    if raw_duration is not None and not (isinstance(raw_duration, str) and raw_duration.strip().lower() in ("", "auto")):
        try:
            numeric_duration = float(raw_duration)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=422, detail="Duration must be 'auto' or between 10 and 600 seconds.") from exc
        if numeric_duration != 0 and (numeric_duration < 10 or numeric_duration > 600):
            raise HTTPException(status_code=422, detail="Duration must be 'auto', 0, or between 10 and 600 seconds.")

    resolved_duration = resolve_target_duration_seconds(payload.duration_seconds, payload.lyrics)

    base, key = _acestep_config()
    prompt = compose_song_prompt(
        payload.caption,
        vocal_style=payload.vocal_style,
        music_style=payload.music_style,
        language=payload.language,
        lyrics=payload.lyrics,
        vocal_direction=payload.vocal_direction,
    )
    if not base:
        try:
            return await asyncio.to_thread(
                submit_hf_song_job,
                caption=payload.caption,
                lyrics=payload.lyrics,
                duration_seconds=resolved_duration,
                language=payload.language,
                model=payload.model,
                engine=payload.engine,
                vocal_style=payload.vocal_style,
                vocal_direction=payload.vocal_direction,
                music_style=payload.music_style,
                ref_audio=payload.ref_audio,
                audio_format=payload.audio_format,
                seed=payload.seed,
                async_submit=True,
            )
        except urllib.error.HTTPError as exc:
            detail = "ACE-Step Space queue is full. Please try again later." if exc.code == 429 else (
                f"ACE-Step Space rejected the schema check (HTTP {exc.code})."
            )
            raise HTTPException(status_code=502, detail=detail) from exc
        except (urllib.error.URLError, TimeoutError) as exc:
            raise HTTPException(
                status_code=503,
                detail=f"ACE-Step Hugging Face Space is temporarily unreachable ({type(exc).__name__}).",
            ) from exc
        except ValueError as exc:
            raise HTTPException(status_code=502, detail=str(exc)[:400]) from exc
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail=f"ACE-Step Space job submission failed: {str(exc)[:300] or type(exc).__name__}",
            ) from exc

    body = {"prompt": prompt, "lyrics": payload.lyrics.strip(), "thinking": True,
            "vocal_language": payload.language, "audio_format": payload.audio_format,
            "audio_duration": resolved_duration, "batch_size": 1, "model": payload.model}
    try:
        async with httpx.AsyncClient(timeout=60.0, follow_redirects=False) as client:
            response = await client.post(base + "/release_task", json=body, headers=_acestep_headers(key))
            response.raise_for_status()
        data = _acestep_data(response.json())
        task_id = data.get("task_id") if isinstance(data, dict) else None
        if not task_id:
            raise HTTPException(status_code=502, detail="ACE-Step returned no task ID.")
        return {"job_id": str(task_id), "status": "queued", "queue_position": data.get("queue_position"),
                "provider": "ACE-Step 1.5"}
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        detail = "ACE-Step rejected the song request."
        if exc.response.status_code == 429:
            detail = "ACE-Step queue is full. Please try again later."
        raise HTTPException(status_code=502, detail=f"{detail} (HTTP {exc.response.status_code})") from exc
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=503, detail=f"ACE-Step request failed: {type(exc).__name__}.") from exc


@app.get("/api/songs/jobs/{job_id}")
async def get_song_generation(job_id: str) -> dict:
    if not re.fullmatch(r"[A-Za-z0-9._:-]{1,120}", job_id):
        raise HTTPException(status_code=400, detail="Invalid song job ID.")
    base, key = _acestep_config()
    if is_hf_song_job(job_id) or not base:
        job_state = await asyncio.to_thread(poll_hf_song_job, job_id)
        if job_state is None:
            raise HTTPException(status_code=404, detail="Song job not found. Please submit the song again.")
        if job_state.get("status") == "succeeded" and _mark_job_drive_autosave_once(f"song:{job_id}"):
            audio_file = await asyncio.to_thread(get_hf_song_audio_file, job_id)
            if audio_file is not None:
                spath, smime = audio_file
                schedule_drive_file_upload(
                    engine,
                    file_path=spath,
                    file_name=_timestamped_media_filename("SanatanSong", job_id[:16], spath.suffix or "mp3", fallback="bhajan"),
                    mime_type=smime,
                    source_studio="songs",
                    asset_type="audio",
                    metadata={"engine": job_state.get("engine"), "model": job_state.get("model"), "duration_seconds": job_state.get("duration_seconds")},
                    cleanup_after=False,
                )
        return job_state

    try:
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=False) as client:
            response = await client.post(base + "/query_result", json={"task_id_list": [job_id]},
                                         headers=_acestep_headers(key))
            response.raise_for_status()
        data = _acestep_data(response.json())
        task = data[0] if isinstance(data, list) and data and isinstance(data[0], dict) else {}
        raw_status = task.get("status", 0)
        try:
            numeric_status = int(raw_status)
        except (TypeError, ValueError):
            numeric_status = 0
        items = task.get("result") or []
        if isinstance(items, str):
            try:
                items = json.loads(items)
            except ValueError:
                items = []
        if isinstance(items, dict):
            items = [items]
        result = items[0] if isinstance(items, list) and items and isinstance(items[0], dict) else {}
        if numeric_status == 0 and result.get("status") is not None:
            try:
                numeric_status = int(result.get("status"))
            except (TypeError, ValueError):
                numeric_status = 0
        audio_path = result.get("file") or result.get("first_audio_path") or (result.get("audio_paths") or [None])[0]
        audio_url = None
        if numeric_status == 1 and audio_path:
            parsed = urlsplit(str(audio_path))
            if parsed.scheme or parsed.netloc or parsed.path != "/v1/audio":
                raise HTTPException(status_code=502, detail="Provider returned an unsupported audio URL.")
            audio_url = "/api/songs/audio?" + urlencode({"path": str(audio_path)})
        status = "succeeded" if numeric_status == 1 else "failed" if numeric_status == 2 else "running"
        error = (task.get("error") or result.get("error") or result.get("generation_info") or "") if numeric_status == 2 else ""
        metas = result.get("metas") if isinstance(result.get("metas"), dict) else {}
        return {"job_id": job_id, "status": status, "queue_position": task.get("queue_position"),
                "error": str(error)[:500], "audio_url": audio_url, "duration_seconds": metas.get("duration"),
                "model": result.get("dit_model")}
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        raise HTTPException(status_code=502, detail=f"ACE-Step status check failed (HTTP {exc.response.status_code}).") from exc
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=503, detail=f"Could not check song job: {type(exc).__name__}.") from exc


@app.get("/api/songs/audio")
async def download_song_audio(job_id: str | None = None, path: str | None = None) -> Response:
    if job_id is not None:
        if not re.fullmatch(r"[A-Za-z0-9._:-]{1,120}", job_id):
            raise HTTPException(status_code=400, detail="Invalid song job ID.")
        audio_file = await asyncio.to_thread(get_hf_song_audio_file, job_id)
        if audio_file is None:
            raise HTTPException(status_code=404, detail="Generated song audio was not found.")
        audio_path, media_type = audio_file
        ext = Path(audio_path).suffix.lstrip(".") or ("wav" if "wav" in media_type else "flac" if "flac" in media_type else "mp3")
        return FileResponse(
            str(audio_path),
            media_type=media_type,
            headers={
                "Content-Disposition": _content_disposition_header(
                    _timestamped_media_filename("SanatanSong", job_id[:16], ext, fallback="bhajan"),
                    inline=True,
                ),
                "Cache-Control": "no-store",
            },
        )

    if not path:
        raise HTTPException(status_code=400, detail="Provide either a song job_id or provider audio path.")
    base, key = _acestep_config()
    if not base:
        raise HTTPException(status_code=503, detail="ACE-Step override endpoint is not configured.")
    parsed = urlsplit(path)
    if parsed.scheme or parsed.netloc or parsed.path != "/v1/audio":
        raise HTTPException(status_code=400, detail="Invalid provider audio path.")
    try:
        async with httpx.AsyncClient(timeout=120.0, follow_redirects=False) as client:
            response = await client.get(base + parsed.path, params=parse_qsl(parsed.query),
                                        headers=_acestep_headers(key))
            response.raise_for_status()
        media_type = response.headers.get("content-type", "audio/mpeg").split(";")[0]
        if not media_type.startswith("audio/") and media_type != "application/octet-stream":
            raise HTTPException(status_code=502, detail="Provider did not return an audio file.")
        ext = "wav" if "wav" in media_type else ("flac" if "flac" in media_type else "mp3")
        return Response(
            content=response.content,
            media_type=media_type,
            headers={
                "Content-Disposition": _content_disposition_header(
                    _timestamped_media_filename("SanatanSong", "track", ext, fallback="bhajan"),
                    inline=True,
                ),
                "Cache-Control": "no-store",
            },
        )
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        raise HTTPException(status_code=502, detail=f"Audio download failed (HTTP {exc.response.status_code}).") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail="Audio download service is unavailable.") from exc


# ---------------------- Google Drive 5 TB Auto-Save & Sync ----------------------
from fastapi.responses import HTMLResponse, StreamingResponse


@app.get("/api/drive/status")
def drive_status(request: Request) -> dict:
    return get_drive_status(engine, request)


@app.get("/api/drive/auth/start")
def drive_auth_start(request: Request, origin: str = "") -> dict:
    redirect_uri = resolve_google_redirect_uri(request)
    state = create_oauth_state(frontend_origin=origin)
    try:
        auth_url = build_google_auth_url(redirect_uri=redirect_uri, state=state)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"auth_url": auth_url, "redirect_uri": redirect_uri}


@app.get("/api/drive/auth/callback")
def google_drive_oauth_callback(request: Request, code: str = "", state: str = "", error: str = "") -> HTMLResponse:
    if error:
        return HTMLResponse(
            f"<html><body style='font-family:sans-serif;background:#0b0b0d;color:#f5ebd6;padding:32px'>"
            f"<h2>Google Drive connection cancelled</h2><p>{error}</p></body></html>",
            status_code=400,
        )
    try:
        state_data = verify_oauth_state(state)
        redirect_uri = resolve_google_redirect_uri(request)
        info = exchange_code_and_store_integration(engine, code=code, redirect_uri=redirect_uri)
    except Exception as exc:
        return HTMLResponse(
            f"<html><body style='font-family:sans-serif;background:#0b0b0d;color:#f87171;padding:32px'>"
            f"<h2>Google Drive connection failed</h2><p>{str(exc)[:300]}</p></body></html>",
            status_code=400,
        )
    email = info.get("account_email") or "Google Account"
    origin = state_data.get("origin") or "*"
    safe_payload = json.dumps({"type": "sanatan-drive-connected", "connected": True, "account_email": email})
    return HTMLResponse(
        f"""<!DOCTYPE html>
<html><body style="font-family:sans-serif;background:#0b0b0d;color:#f5ebd6;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;">
<div style="max-width:440px;padding:28px;border:1px solid #d4af37;border-radius:14px;background:#16151a;">
<h2 style="color:#f0c75e;margin-top:0;">Google Drive Connected</h2>
<p>5 TB Auto-Save is now <strong>ON</strong> for <strong>{email}</strong>.</p>
<p style="font-size:13px;color:#b8b2a6;">Folders created under <code>Sanatan AI Studio/</code>. You can close this tab and return to Studio.</p>
</div>
<script>
try {{ if (window.opener) {{ window.opener.postMessage({safe_payload}, {json.dumps(origin)}); }} }} catch (e) {{}}
setTimeout(function() {{ try {{ window.close(); }} catch (e) {{}} }}, 1400);
</script>
</body></html>"""
    )


@app.post("/api/drive/disconnect")
def drive_disconnect() -> dict:
    return disconnect_google_drive(engine)


@app.get("/api/drive/assets")
def drive_list_assets(source_studio: str | None = None, project_id: str | None = None, limit: int = 100) -> dict:
    return {"assets": list_media_assets(engine, source_studio=source_studio, project_id=project_id, limit=limit)}


@app.get("/api/drive/assets/{asset_id}/stream")
async def drive_stream_asset(asset_id: str):
    asset = get_media_asset_by_id(engine, asset_id)
    if not asset or not asset.get("drive_file_id"):
        raise HTTPException(status_code=404, detail="Synced Google Drive asset not found.")
    try:
        access_token = await asyncio.to_thread(get_valid_access_token, engine)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    drive_url = f"{GOOGLE_DRIVE_FILES_URL}/{asset['drive_file_id']}?alt=media"
    client = httpx.AsyncClient(timeout=120.0)
    req = client.build_request("GET", drive_url, headers={"Authorization": f"Bearer {access_token}"})
    resp = await client.send(req, stream=True)
    if resp.status_code >= 400:
        await resp.aclose()
        await client.aclose()
        raise HTTPException(status_code=502, detail=f"Google Drive download failed (HTTP {resp.status_code}).")

    async def _iter_stream():
        try:
            async for chunk in resp.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await resp.aclose()
            await client.aclose()

    return StreamingResponse(
        _iter_stream(),
        media_type=asset.get("mime_type") or "application/octet-stream",
        headers={
            "Content-Disposition": _content_disposition_header(
                asset.get("file_name") or _timestamped_media_filename("SanatanAsset", asset_id, "bin"),
                inline=True,
            ),
            "Cache-Control": "no-store",
        },
    )


@app.post("/api/drive/upload")
async def drive_upload_multipart(
    file: UploadFile = File(...),
    source_studio: str = Form("projects"),
    asset_type: str = Form("video"),
    project_id: str = Form(""),
    file_name: str = Form(""),
) -> dict:
    if not is_drive_connected(engine):
        raise HTTPException(status_code=400, detail="Google Drive is not connected yet.")
    suffix = Path(file.filename or "export.mp4").suffix or ".bin"
    tmp = tempfile.NamedTemporaryFile(prefix="sanatan_drv_up_", suffix=suffix, delete=False)
    tmp_path = Path(tmp.name)
    try:
        while True:
            chunk = await file.read(1_048_576)
            if not chunk:
                break
            tmp.write(chunk)
        tmp.close()
        record = await asyncio.to_thread(
            upload_file_to_drive_resumable,
            engine,
            file_path=tmp_path,
            file_name=file_name.strip() or file.filename or f"export{suffix}",
            mime_type=file.content_type or "application/octet-stream",
            source_studio=source_studio,
            asset_type=asset_type,
            project_id=project_id.strip() or None,
            project_title=_lookup_project_title(project_id.strip() or None),
            cleanup_after=True,
        )
        return {"asset": record, "saved": True}
    except Exception as exc:
        try:
            tmp.close()
        except Exception:
            pass
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=502, detail=f"Google Drive upload failed: {str(exc)[:300]}") from exc


# Legacy Google Drive backup & NVIDIA ZeroShot voice reference endpoints (preserved from origin/premium-upgrade)
GOOGLE_DRIVE_CALLBACK = "https://sanatan-studio-backend.swamisatyendranath.workers.dev/api/google-drive/oauth/callback"
GOOGLE_DRIVE_SCOPES = "https://www.googleapis.com/auth/drive.file"

def _init_drive_tables() -> None:
    with engine.begin() as connection:
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS google_drive_oauth (
                id INTEGER PRIMARY KEY,
                access_token TEXT,
                refresh_token TEXT,
                token_expiry VARCHAR(40),
                created_at VARCHAR(40) NOT NULL
            )
        """))
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS nvidia_voice_reference_profiles (
                profile_name VARCHAR(40) PRIMARY KEY,
                drive_file_id VARCHAR(160) NOT NULL,
                mime_type VARCHAR(80) NOT NULL,
                created_at VARCHAR(40) NOT NULL,
                updated_at VARCHAR(40) NOT NULL
            )
        """))
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS google_drive_oauth_states (
                state VARCHAR(128) PRIMARY KEY,
                created_at VARCHAR(40) NOT NULL
            )
        """))

@app.get("/api/google-drive/status")
def google_drive_status() -> dict:
    configured = bool(os.getenv("GOOGLE_CLIENT_ID") and os.getenv("GOOGLE_CLIENT_SECRET"))
    try:
        _init_drive_tables()
        with engine.connect() as connection:
            row = connection.execute(text("SELECT refresh_token FROM google_drive_oauth WHERE id = 1")).first()
        connected = bool(row and row[0])
    except Exception:
        connected = False
    return {"configured": configured, "connected": connected, "provider": "Google Drive",
            "backup_scope": "Studio-created Drive files", "callback_url": GOOGLE_DRIVE_CALLBACK}

@app.get("/api/google-drive/connect")
def google_drive_oauth_start():
    client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        raise HTTPException(status_code=503, detail="Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Render first.")
    import secrets
    from urllib.parse import urlencode
    _init_drive_tables()
    state = secrets.token_urlsafe(32)
    created_at = datetime.now(timezone.utc)
    # Keep independent OAuth attempts valid; do not invalidate another browser tab's state.
    # Remove only expired attempts (10-minute lifetime).
    cutoff = (created_at - __import__("datetime").timedelta(minutes=10)).isoformat()
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM google_drive_oauth_states WHERE created_at < :cutoff"),
                           {"cutoff": cutoff})
        connection.execute(text("INSERT INTO google_drive_oauth_states (state, created_at) VALUES (:state, :created_at)"),
                           {"state": state, "created_at": created_at.isoformat()})
    params = {"client_id": client_id, "redirect_uri": GOOGLE_DRIVE_CALLBACK, "response_type": "code",
              "scope": GOOGLE_DRIVE_SCOPES, "access_type": "offline", "prompt": "consent",
              "include_granted_scopes": "true", "state": state}
    from fastapi.responses import RedirectResponse
    return RedirectResponse("https://accounts.google.com/o/oauth2/v2/auth?" + urlencode(params), status_code=302)

@app.get("/api/google-drive/oauth/callback")
async def legacy_google_drive_oauth_callback(code: str = "", state: str = "", error: str = ""):
    from fastapi.responses import HTMLResponse
    if error:
        return HTMLResponse("<h2>Google Drive connection was cancelled.</h2>")
    if not code or not state:
        raise HTTPException(status_code=400, detail="Google OAuth callback is missing code or state.")
    _init_drive_tables()
    with engine.begin() as connection:
        saved = connection.execute(text("SELECT state FROM google_drive_oauth_states WHERE state = :state"),
                                   {"state": state}).first()
        connection.execute(text("DELETE FROM google_drive_oauth_states WHERE state = :state"), {"state": state})
    if not saved:
        raise HTTPException(status_code=400, detail="OAuth state is invalid or already used. Start the connection again.")
    client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        raise HTTPException(status_code=503, detail="Google Drive OAuth credentials are not configured.")
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.post("https://oauth2.googleapis.com/token", data={
                "code": code, "client_id": client_id, "client_secret": client_secret,
                "redirect_uri": GOOGLE_DRIVE_CALLBACK, "grant_type": "authorization_code"})
            if response.is_error:
                # Surface Google's non-secret OAuth error code so configuration issues
                # can be diagnosed without exposing client secrets or authorization codes.
                try:
                    google_error = response.json()
                    error_code = str(google_error.get("error", "unknown"))[:80]
                    error_description = str(google_error.get("error_description", ""))[:240]
                except Exception:
                    error_code, error_description = "unknown", ""
                raise HTTPException(
                    status_code=502,
                    detail=f"Google rejected the OAuth token exchange ({error_code}). {error_description}".strip()
                )
        token = response.json()
        if not token.get("refresh_token"):
            raise ValueError("Google did not return a refresh token. Revoke app access and reconnect with consent.")
        expiry = datetime.now(timezone.utc).timestamp() + int(token.get("expires_in", 3600))
        with engine.begin() as connection:
            connection.execute(text("""
                INSERT INTO google_drive_oauth (id, access_token, refresh_token, token_expiry, created_at)
                VALUES (1, :access_token, :refresh_token, :token_expiry, :created_at)
                ON CONFLICT (id) DO UPDATE SET access_token=excluded.access_token,
                refresh_token=excluded.refresh_token, token_expiry=excluded.token_expiry
            """), {"access_token": token.get("access_token", ""), "refresh_token": token["refresh_token"],
                    "token_expiry": str(expiry), "created_at": datetime.now(timezone.utc).isoformat()})
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        raise HTTPException(status_code=502, detail=f"Google OAuth token exchange failed: {type(exc).__name__}.") from exc
    return HTMLResponse("<h2>Google Drive connected to Sanatan Studio.</h2><p>You may return to the Studio.</p>")

async def _google_drive_access_token() -> str:
    _init_drive_tables()
    with engine.connect() as connection:
        row = connection.execute(text("SELECT access_token, refresh_token, token_expiry FROM google_drive_oauth WHERE id = 1")).first()
    if not row or not row[1]:
        raise HTTPException(status_code=409, detail="Google Drive is not connected yet.")
    if row[2] and float(row[2]) > datetime.now(timezone.utc).timestamp() + 120:
        return row[0]
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.post("https://oauth2.googleapis.com/token", data={
                "client_id": os.getenv("GOOGLE_CLIENT_ID", "").strip(),
                "client_secret": os.getenv("GOOGLE_CLIENT_SECRET", "").strip(),
                "refresh_token": row[1], "grant_type": "refresh_token"})
            response.raise_for_status()
        token = response.json()
        expiry = datetime.now(timezone.utc).timestamp() + int(token.get("expires_in", 3600))
        with engine.begin() as connection:
            connection.execute(text("UPDATE google_drive_oauth SET access_token=:access_token, token_expiry=:expiry WHERE id=1"),
                               {"access_token": token["access_token"], "expiry": str(expiry)})
        return token["access_token"]
    except (httpx.HTTPError, KeyError) as exc:
        raise HTTPException(status_code=502, detail="Google Drive token refresh failed.") from exc

async def _drive_upload_voice_reference(profile_name: str, audio_bytes: bytes) -> dict:
    access_token = await _google_drive_access_token()
    filename = "sanatan-studio-" + profile_name.lower().replace(" ", "-") + "-reference.wav"
    metadata = {"name": filename, "mimeType": "audio/wav", "description": "Sanatan Studio saved NVIDIA ZeroShot voice reference"}
    boundary = "sanatan_voice_reference_boundary"
    body = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
            json.dumps(metadata) + f"\r\n--{boundary}\r\nContent-Type: audio/wav\r\n\r\n").encode("utf-8") + audio_bytes + f"\r\n--{boundary}--".encode("utf-8")
    async with httpx.AsyncClient(timeout=90) as client:
        response = await client.post("https://www.googleapis.com/upload/drive/v3/files",
            params={"uploadType": "multipart", "fields": "id,name,mimeType"},
            headers={"Authorization": f"Bearer {access_token}", "Content-Type": f"multipart/related; boundary={boundary}"},
            content=body)
        if response.is_error:
            raise HTTPException(status_code=502, detail=f"Google Drive voice-reference upload failed (HTTP {response.status_code}).")
        return response.json()


async def _drive_download_voice_reference(file_id: str) -> bytes:
    access_token = await _google_drive_access_token()
    async with httpx.AsyncClient(timeout=60) as client:
        response = await client.get(f"https://www.googleapis.com/drive/v3/files/{file_id}",
            params={"alt": "media"}, headers={"Authorization": f"Bearer {access_token}"})
        if response.is_error:
            raise HTTPException(status_code=502, detail=f"Could not retrieve saved voice reference from Google Drive (HTTP {response.status_code}).")
        return response.content


@app.get("/api/voiceover/nvidia/profiles")
async def list_nvidia_voice_reference_profiles() -> dict:
    _init_drive_tables()
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT profile_name, created_at, updated_at FROM nvidia_voice_reference_profiles ORDER BY profile_name")).mappings().all()
    return {"profiles": [dict(row) for row in rows], "storage": "Google Drive"}


@app.post("/api/voiceover/nvidia/profiles")
async def save_nvidia_voice_reference_profile(
    profile_name: Literal["Toddler Boy", "Toddler Girl"] = Form(...),
    audio_prompt: UploadFile = File(...),
) -> dict:
    _init_drive_tables()
    filename = (audio_prompt.filename or "").lower()
    if not filename.endswith(".wav"):
        raise HTTPException(status_code=400, detail="Please upload a WAV reference recording.")
    audio_bytes = await audio_prompt.read()
    if not audio_bytes or len(audio_bytes) > 12 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Reference WAV must be smaller than 12 MB.")
    try:
        with wave.open(io.BytesIO(audio_bytes), "rb") as wav:
            if wav.getcomptype() != "NONE" or wav.getsampwidth() != 2 or wav.getnchannels() not in (1, 2) or wav.getframerate() < 16000:
                raise ValueError("Use uncompressed 16-bit mono/stereo WAV at 16 kHz or higher.")
            duration = wav.getnframes() / wav.getframerate()
            if duration < 3:
                raise ValueError("Recording must contain at least 3 seconds of clear speech.")
    except (wave.Error, EOFError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid reference WAV: {str(exc)[:200]}") from exc
    drive_file = await _drive_upload_voice_reference(profile_name, audio_bytes)
    now = datetime.now(timezone.utc).isoformat()
    with engine.begin() as connection:
        connection.execute(text("""
            INSERT INTO nvidia_voice_reference_profiles (profile_name, drive_file_id, mime_type, created_at, updated_at)
            VALUES (:name, :file_id, 'audio/wav', :now, :now)
            ON CONFLICT (profile_name) DO UPDATE SET drive_file_id=:file_id, mime_type='audio/wav', updated_at=:now
        """), {"name": profile_name, "file_id": drive_file["id"], "now": now})
    return {"success": True, "profile_name": profile_name, "storage": "Google Drive", "duration_seconds": round(duration, 2)}


@app.post("/api/google-drive/backup")
async def google_drive_backup() -> dict:
    """Export Studio project metadata and plans to a timestamped JSON file in Drive."""
    access_token = await _google_drive_access_token()
    with engine.connect() as connection:
        projects = [dict(row) for row in connection.execute(text("SELECT * FROM projects ORDER BY created_at")).mappings().all()]
        plans = [dict(row) for row in connection.execute(text("SELECT * FROM project_plans ORDER BY created_at")).mappings().all()]
        voices = [dict(row) for row in connection.execute(text("SELECT * FROM voice_profiles ORDER BY created_at")).mappings().all()]
    payload = {"backup_type": "sanatan-studio-metadata", "created_at": datetime.now(timezone.utc).isoformat(),
               "projects": projects, "project_plans": plans, "voice_profiles": voices}
    filename = "sanatan-studio-backup-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S") + ".json"
    metadata = {"name": filename, "mimeType": "application/json"}
    boundary = "sanatanstudio_drive_backup_boundary"
    body = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
            json.dumps(metadata) + f"\r\n--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
            json.dumps(payload, ensure_ascii=False) + f"\r\n--{boundary}--").encode("utf-8")
    try:
        async with httpx.AsyncClient(timeout=90) as client:
            response = await client.post("https://www.googleapis.com/upload/drive/v3/files",
                params={"uploadType": "multipart", "fields": "id,name,mimeType,webViewLink"},
                headers={"Authorization": f"Bearer {access_token}", "Content-Type": f"multipart/related; boundary={boundary}"},
                content=body)
            response.raise_for_status()
        return {"success": True, "backup": response.json(), "included": {
            "projects": len(projects), "project_plans": len(plans), "voice_profiles": len(voices)},
            "note": "This first backup includes Studio database metadata and plans, not generated media binaries."}
    except httpx.HTTPStatusError as exc:
        raise HTTPException(status_code=502, detail=f"Google Drive upload failed (HTTP {exc.response.status_code}).") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail="Google Drive upload service is unavailable.") from exc


@app.post("/api/studio/export/stitch-manifest")
async def export_stitch_manifest(request: Request) -> FileResponse:
    """Consolidate ordered sub-clips + VO tracks + transitions + outro CTA sticker into one MP4 via FFmpeg."""
    import tempfile as _tempfile
    from pathlib import Path as _Path
    from starlette.background import BackgroundTask
    from .story_stitch import stitch_story_manifest

    manifest = await request.json()
    if not isinstance(manifest, dict) or not manifest.get("clips"):
        raise HTTPException(status_code=422, detail="Manifest JSON must include a non-empty 'clips' list.")

    tmp_dir = _tempfile.mkdtemp(prefix="sanatan_export_")
    out_name = str(manifest.get("output_filename") or "sanatan-full-story.mp4").replace("/", "_").replace("\\", "_")
    if not out_name.lower().endswith(".mp4"):
        out_name = f"{out_name}.mp4"
    out_path = _Path(tmp_dir) / out_name

    def _cleanup() -> None:
        import shutil as _shutil
        _shutil.rmtree(tmp_dir, ignore_errors=True)

    try:
        await asyncio.to_thread(stitch_story_manifest, manifest, out_path, allow_local_files=False)
    except ValueError as exc:
        _cleanup()
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        _cleanup()
        raise HTTPException(status_code=502, detail=f"FFmpeg stitch failed: {str(exc)[:300]}") from exc

    return FileResponse(
        path=str(out_path),
        media_type="video/mp4",
        filename=out_name,
        background=BackgroundTask(_cleanup),
    )
