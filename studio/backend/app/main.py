from __future__ import annotations

import asyncio
import base64
import audioop
import binascii
import json
import uuid
import os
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


@app.middleware("http")
async def studio_api_access_guard(request, call_next):
    # CORS preflight and health checks must remain reachable; all other API routes
    # require the owner-managed token before any database/provider work can run.
    if request.url.path.startswith("/api/") and request.url.path != "/api/health" and request.method != "OPTIONS":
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
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Studio-Access-Token"],
)


class ProjectCreate(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    topic: str = Field(min_length=1, max_length=2000)
    format: Literal["reel", "youtube"] = "reel"
    language: Literal["Hindi", "English", "Hinglish"] = "Hindi"
    style: str = Field(default="Cinematic devotional documentary", max_length=120)
    duration_seconds: int = Field(default=60, ge=15, le=3600)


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


@app.on_event("startup")
def startup() -> None:
    init_db()


@app.get("/api/health")
def health() -> dict:
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return {"status": "ok", "database": "connected", "app": "Sanatan AI Video Studio", "version": "0.3.0",
                "script_generation_configured": bool(os.getenv("GEMINI_API_KEY"))}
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


def build_gemini_prompt(project: dict) -> str:
    language = project["language"]
    duration = int(project["duration_seconds"])
    scene_count = max(4, min(14, round(duration / 12)))
    aspect = "9:16 vertical" if project["format"] == "reel" else "16:9 horizontal"
    topic_lower = f"{project.get('title', '')} {project.get('topic', '')}".lower()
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
TARGET DURATION: {duration} seconds
FORMAT: {aspect}
VISUAL STYLE: {project['style']}
VISUAL REALISM REQUIREMENT (HIGHEST PRIORITY): Create a single photorealistic live-action film frame, as if photographed on location for a premium Indian mythological feature film. Show believable human performers with natural anatomy, real skin texture, individual hair, physically crafted textiles and metal ornaments, practical sets/locations, motivated natural or practical lighting, real lens depth and restrained film color. Specify one clear subject, one action, one location, foreground/midground/background, camera distance, lens and light source. Avoid poster layouts and concept-art presentation. No cartoon, anime, illustration, painting, game art, plastic CGI, toy-like skin, exaggerated anatomy, collage, split panels, lettering or watermark.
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


class SceneImageRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=2048)
    aspect_ratio: Literal["9:16", "16:9"] = "9:16"
    reference_images: list[str] = Field(default_factory=list, max_length=4)
    reference_labels: list[str] = Field(default_factory=list, max_length=4)

    @field_validator("reference_images")
    @classmethod
    def validate_reference_images(cls, images: list[str]) -> list[str]:
        for image in images:
            if not image.startswith("data:image/") or ";base64," not in image:
                raise ValueError("Reference images must be base64 image data URLs.")
            if len(image) > 2_000_000:
                raise ValueError("Each reference image must be under 1.5 MB.")
        return images


@app.get("/api/media/status")
def media_status() -> dict:
    configured_model = os.getenv("CLOUDFLARE_IMAGE_MODEL", "").strip()
    image_model = (
        configured_model
        if configured_model and configured_model != "@cf/black-forest-labs/flux-1-schnell"
        else "@cf/black-forest-labs/flux-2-klein-9b"
    )
    return {
        "image_generation_configured": bool(
            os.getenv("CLOUDFLARE_ACCOUNT_ID") and os.getenv("CLOUDFLARE_API_TOKEN")
        ),
        "reference_image_generation_configured": bool(
            os.getenv("CLOUDFLARE_ACCOUNT_ID") and os.getenv("CLOUDFLARE_API_TOKEN")
        ),
        "reference_image_model": image_model,
        "provider": "Cloudflare Workers AI",
        "model": image_model,
        "image_model_quality": "FLUX.2 Klein 9B — higher quality distilled model with multi-reference support",
        "image_model_billing_note": "Uses Cloudflare Workers AI daily neuron allocation; account plan and remaining quota determine whether usage is free.",
        "free_daily_neuron_allocation": 10000,
        "video_rendering": "browser_webm_draft",
        "ai_video_provider_integrated": True,
        "ai_video_queue_type": "shared_public_queue",
        "ai_video_provider": "Hugging Face public ZeroGPU",
        "ai_video_model": os.getenv("HF_VIDEO_SPACE", "zerogpu-aoti/wan2-2-fp8da-aoti-faster"),
        "ai_video_requires_user_token": bool(os.getenv("HF_TOKEN")),
        "voiceover_generation_configured": bool(os.getenv("GEMINI_API_KEY")),
        "voiceover_provider": "Gemini TTS",
    }


@app.post("/api/projects/{project_id}/scenes/{scene_number}/image")
async def generate_scene_image(project_id: str, scene_number: int, payload: SceneImageRequest) -> dict:
    account_id = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
    api_token = os.getenv("CLOUDFLARE_API_TOKEN", "").strip()
    if not account_id or not api_token:
        raise HTTPException(
            status_code=503,
            detail="Image generation is not connected. Configure Cloudflare Workers AI credentials in Render.",
        )
    with engine.connect() as connection:
        project_row = connection.execute(
            text("SELECT id, format FROM projects WHERE id = :project_id"),
            {"project_id": project_id},
        ).mappings().first()
    if not project_row:
        raise HTTPException(status_code=404, detail="Project not found")

    # FLUX.2 Klein 9B is the quality-oriented, cost-efficient default.
    # It accepts multipart form data even when no reference images are supplied.
    configured_model = os.getenv("CLOUDFLARE_IMAGE_MODEL", "").strip()
    model = (
        configured_model
        if configured_model and configured_model != "@cf/black-forest-labs/flux-1-schnell"
        else "@cf/black-forest-labs/flux-2-klein-9b"
    )
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{model}"
    ratio_instruction = (
        "Vertical 9:16 portrait film frame."
        if payload.aspect_ratio == "9:16"
        else "Horizontal 16:9 widescreen film frame."
    )
    prompt_subject = payload.prompt.lower()
    shaiva_terms = ("shiva", "mahadev", "mahadev", "shiv", "शिव", "महादेव", "शंकर", "नीलकंठ", "भोलेनाथ")
    shaiva_instruction = ""
    if any(term in prompt_subject for term in shaiva_terms):
        shaiva_instruction = (
            " DEITY IDENTITY — LORD SHIVA / MAHADEV, NOT A GENERIC YOGI: "
            "Depict the recognizable traditional form of Lord Shiva. The face must have three clear horizontal "
            "tripundra ash lines across the forehead AND a distinct vertical third eye centered above the brows. "
            "Show a cool blue Neelkanth throat. His long matted jatā is piled in a high jata-mukuta with a clearly "
            "visible small crescent moon fixed in the hair; a delicate stream of Ganga emerges from the jata. "
            "A real cobra is clearly and respectfully coiled around his neck. Rudraksha malas are visible. "
            "He wears a simple tiger-skin waist cloth, not a modern dhoti or royal costume. "
            "Place a full recognizable trishula beside him and a small damaru tied to its shaft, both visible "
            "within the frame. Keep the iconography elegant, anatomically plausible and reverent. "
            "Do not omit these defining attributes, replace them with generic jewelry, or turn Shiva into an "
            "ordinary muscular human meditator. The subject must read unmistakably as Lord Shiva at first glance. "
        )
    style_instruction = (
        " PHOTOREALISTIC LIVE-ACTION INDIAN MYTHOLOGICAL FEATURE FILM FRAME, not an illustration or poster. "
        "A believable real human performer with natural facial anatomy, lifelike skin texture, realistic eyes "
        "and hands, individually detailed hair, authentic woven fabric, handcrafted aged metal ornaments, "
        "physically built monumental set or real Himalayan location, motivated practical light, atmospheric "
        "depth, realistic cinema-lens falloff, subtle film grain and restrained theatrical color grading. "
        "Use a deliberate camera setup, clear foreground/midground/background, one readable action and "
        "a coherent film composition. Follow established Hindu iconography accurately and reverently; do not "
        "invent, swap, duplicate or omit the described sacred attributes. No text, logo or watermark. "
        "AVOID cartoon, anime, painting, illustration, concept art, game art, toy-like CGI, plastic skin, "
        "over-smoothed faces, exaggerated anatomy, extra limbs, collage and split panels."
    )
    reference_instructions = ""
    if payload.reference_images:
        labels = " ".join(
            f"Reference image {index + 1} is the canonical identity reference for {label}."
            for index, label in enumerate(payload.reference_labels[:len(payload.reference_images)])
        )
        reference_instructions = (
            " Use the supplied reference images to preserve the same character identity, face, complexion, "
            "hair, costume, jewellery and sacred attributes. Do not blend identities. " + labels
        )
    suffix = f" {ratio_instruction} {shaiva_instruction}{style_instruction}{reference_instructions}"
    prompt_budget = max(1, 3000 - len(suffix))
    scene_prompt = " ".join(payload.prompt.strip().split())
    full_prompt = scene_prompt[:prompt_budget].rstrip() + suffix

    width, height = (768, 1365) if payload.aspect_ratio == "9:16" else (1365, 768)
    form_data = {
        "prompt": full_prompt,
        "width": str(width),
        "height": str(height),
        "guidance": "4",
    }
    files = {}
    try:
        from io import BytesIO
        from PIL import Image

        for index, data_url in enumerate(payload.reference_images[:4]):
            header, encoded = data_url.split(",", 1)
            mime_type = header[5:].split(";", 1)[0]
            image_bytes = base64.b64decode(encoded, validate=True)
            # FLUX.2 reference inputs must be no larger than 512x512.
            with Image.open(BytesIO(image_bytes)) as reference:
                reference = reference.convert("RGB")
                reference.thumbnail((512, 512), Image.Resampling.LANCZOS)
                buffer = BytesIO()
                reference.save(buffer, format="JPEG", quality=88, optimize=True)
                files[f"input_image_{index}"] = (
                    f"character-reference-{index}.jpg", buffer.getvalue(), "image/jpeg"
                )

        async with httpx.AsyncClient(timeout=240) as client:
            response = await client.post(
                url,
                headers={"Authorization": f"Bearer {api_token}"},
                data=form_data,
                files=files if files else None,
            )
            response.raise_for_status()
        content_type = response.headers.get("content-type", "image/jpeg")
        if "application/json" in content_type:
            data = response.json()
            encoded = data.get("result", {}).get("image") or data.get("image")
            if not encoded:
                raise ValueError("Cloudflare returned no image data.")
            image_b64 = encoded
            content_type = "image/jpeg"
        else:
            image_b64 = base64.b64encode(response.content).decode("ascii")
        if not image_b64:
            raise ValueError("Cloudflare returned an empty image.")
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        details = exc.response.text[:500]
        if status == 429:
            detail = "Cloudflare daily AI quota or rate limit reached. No retry was made; check Workers AI usage and try after the daily reset."
        elif status in (401, 403):
            detail = f"Cloudflare token permission error ({status}). Check Workers AI Read permission. {details}".strip()
        elif status == 400:
            detail = f"Cloudflare rejected the FLUX.2 image request. Check model availability and input format. {details}".strip()
        else:
            detail = f"Cloudflare FLUX.2 image generation failed (HTTP {status}). {details}".strip()
        raise HTTPException(status_code=502, detail=detail[:800]) from exc
    except (httpx.HTTPError, ValueError, binascii.Error) as exc:
        raise HTTPException(
            status_code=502,
            detail=f"FLUX.2 image response could not be processed: {type(exc).__name__}.",
        ) from exc

    return {
        "project_id": project_id,
        "scene_number": scene_number,
        "mime_type": content_type,
        "image_data": image_b64,
        "provider": "Cloudflare Workers AI",
        "model": model,
        "reference_images_used": bool(files),
        "image_size": f"{width}x{height}",
    }


class SceneAnimationRequest(BaseModel):
    image_data: str = Field(min_length=1, max_length=12_000_000)
    motion_prompt: str = Field(min_length=8, max_length=3000)
    duration_seconds: float = Field(default=3.5, ge=0.5, le=5.0)
    seed: int = Field(default=42, ge=0, le=2147483647)


@app.post("/api/projects/{project_id}/scenes/{scene_number}/animate")
async def animate_scene(project_id: str, scene_number: int, payload: SceneAnimationRequest) -> dict:
    """Run one short image-to-video job on the public Wan 2.2 Gradio Space."""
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
        header, encoded = payload.image_data.split(",", 1)
        mime_type = header[5:].split(";", 1)[0]
        image_bytes = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise HTTPException(status_code=422, detail="The scene image data is invalid.") from exc
    if len(image_bytes) > 8_000_000:
        raise HTTPException(status_code=413, detail="The scene image must be smaller than 8 MB.")

    space_id = os.getenv("HF_VIDEO_SPACE", "zerogpu-aoti/wan2-2-fp8da-aoti-faster").strip()
    host = space_id.replace("/", "-").replace("_", "-").replace(".", "-").lower()
    base_url = f"https://{host}.hf.space"
    headers = {}
    hf_token = os.getenv("HF_TOKEN", "").strip()
    if hf_token:
        headers["Authorization"] = f"Bearer {hf_token}"
    session_hash = "sanatan" + uuid.uuid4().hex[:20]

    try:
        async with httpx.AsyncClient(
            http2=True, timeout=httpx.Timeout(900.0, connect=45.0), follow_redirects=True
        ) as client:
            config_response = await client.get(base_url + "/config", headers=headers)
            config_response.raise_for_status()
            config = config_response.json()
            api_prefix = config.get("api_prefix", "/gradio_api")
            # Gradio 6 exposes the stable REST call API. Do not depend on
            # config.dependencies/api_name/fn_index: public Spaces can omit those
            # metadata fields even while the callable endpoint is available.
            api_prefix = config.get("api_prefix") or "/gradio_api"
            upload_response = await client.post(
                base_url + api_prefix + "/upload",
                headers=headers,
                files={"files": (f"scene-{scene_number}.jpg", image_bytes, mime_type)},
            )
            upload_response.raise_for_status()
            uploaded_paths = upload_response.json()
            if not uploaded_paths:
                raise ValueError("The Wan Space did not accept the scene image.")
            image_file = {"path": uploaded_paths[0], "meta": {"_type": "gradio.FileData"}}
            negative_prompt = (
                "static image, frozen subject, flicker, jitter, morphing face, changing identity, "
                "extra limbs, deformed hands, duplicated objects, text, subtitles, watermark, "
                "sudden scene cut, camera shake"
            )
            call_payload = {
                "data": [
                    image_file, payload.motion_prompt, 4, negative_prompt,
                    payload.duration_seconds, 1, 1, payload.seed, False,
                ]
            }
            submitted = await client.post(
                base_url + api_prefix + "/call/generate_video",
                headers=headers,
                json=call_payload,
            )
            submitted.raise_for_status()
            event_id = submitted.json().get("event_id")
            if not event_id:
                raise ValueError("The Wan Space did not return a Gradio event ID.")
            completed = None
            async with client.stream(
                "GET", base_url + api_prefix + "/call/generate_video/" + event_id,
                headers=headers,
            ) as stream:
                stream.raise_for_status()
                current_event = ""
                async for line in stream.aiter_lines():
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
                raise TimeoutError("The Wan queue ended without returning a video.")

            def find_file(value):
                if isinstance(value, dict):
                    if value.get("url") or value.get("path"):
                        return value
                    for nested in value.values():
                        found = find_file(nested)
                        if found:
                            return found
                elif isinstance(value, list):
                    for nested in value:
                        found = find_file(nested)
                        if found:
                            return found
                return None

            video_file = find_file(completed)
            if not video_file:
                raise ValueError("Wan completed but did not return an MP4 file.")
            video_url = video_file.get("url") or video_file.get("path")
            if video_url.startswith("http"):
                pass
            elif video_url.startswith("/"):
                video_url = base_url + video_url
            else:
                video_url = base_url + api_prefix + "/file=" + video_url
            video_response = await client.get(video_url, headers=headers)
            video_response.raise_for_status()
            video_bytes = video_response.content
            if not video_bytes or video_bytes[4:8] != b"ftyp":
                raise ValueError("Wan returned a file that does not look like a valid MP4.")

    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        if status in (401, 403):
            detail = "Hugging Face rejected the public Space request. It may require login or its queue may be unavailable."
        elif status == 429:
            detail = "Hugging Face free GPU quota or run limit reached. Wait for the quota reset; no paid fallback was used."
        else:
            detail = f"Hugging Face Wan Space returned HTTP {status}."
        raise HTTPException(status_code=503, detail=detail) from exc
    except (httpx.HTTPError, ValueError, KeyError, TypeError, RuntimeError, TimeoutError, json.JSONDecodeError) as exc:
        raise HTTPException(
            status_code=503,
            detail=f"Free AI animation is temporarily unavailable: {str(exc)[:400]}",
        ) from exc

    return {
        "project_id": project_id,
        "scene_number": scene_number,
        "mime_type": "video/mp4",
        "video_data": base64.b64encode(video_bytes).decode("ascii"),
        "provider": "Hugging Face public ZeroGPU",
        "model": "Wan 2.2 I2V 14B",
        "duration_seconds": payload.duration_seconds,
        "fps": 16,
        "resolution_note": "The public Space resizes the long edge to at most 832 pixels.",
        "free_queue": True,
    }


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
    configured = bool(os.getenv("SONEX_API_KEY", "").strip())
    return {
        "configured": configured,
        "persistent_storage_ready": bool(DATABASE_URL),
        "access_protection": bool(os.getenv("STUDIO_ACCESS_TOKEN", "").strip()),
        "provider": "Sonex Labs Pāṇini" if configured else "Sonex API key not configured",
        "language_support": ["Hindi", "English", "Hinglish"],
        "privacy": "Voice samples are sent to Sonex Labs only when you request cloning. The Studio does not save uploaded samples in its project database.",
    }


def _sonex_headers() -> dict:
    api_key = os.getenv("SONEX_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Sonex API key is not configured in the backend environment.")
    return {"Authorization": f"Bearer {api_key}"}


@app.get("/api/voiceclone/profiles")
def get_saved_voice_profiles(_: None = Depends(require_voiceclone_access)) -> dict:
    if not DATABASE_URL:
        return {"voices": [], "storage_ready": False}
    with engine.connect() as connection:
        rows = connection.execute(
            text("SELECT voice_id, voice_name, created_at FROM voice_profiles ORDER BY created_at ASC")
        ).mappings().all()
    return {
        "voices": [{"id": row["voice_id"], "name": row["voice_name"], "created_at": row["created_at"]} for row in rows],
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
    if not filename.endswith((".wav", ".mp3", ".m4a", ".ogg", ".mpeg")):
        raise HTTPException(status_code=400, detail="Upload a WAV, MP3, M4A or OGG voice sample.")
    audio_bytes = await reference_audio.read()
    if not audio_bytes or len(audio_bytes) > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Voice sample must be between 1 byte and 20 MB.")
    try:
        files = {"file": (Path(filename).name, audio_bytes, reference_audio.content_type or "application/octet-stream")}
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


@app.post("/api/voiceclone/pronunciation-preview")
def preview_voice_pronunciation(
    payload: PronunciationPreviewRequest,
    _: None = Depends(require_voiceclone_access),
) -> dict:
    """Preview written-to-spoken substitutions without calling or billing a TTS provider."""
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
    return {
        "preview_text": preview_text,
        "rules_applied": applied_count,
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


def join_wav_segments(audio_segments: list[bytes]) -> bytes:
    """Normalize Sonex WAV chunks to one PCM format before joining them."""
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
                    raise ValueError("Sonex returned compressed WAV audio; uncompressed PCM is required.")
                channels = wav.getnchannels()
                width = wav.getsampwidth()
                rate = wav.getframerate()
                frames = wav.readframes(wav.getnframes())
        except (wave.Error, EOFError) as exc:
            raise ValueError("Sonex returned audio that is not a valid WAV file.") from exc

        if channels not in (1, 2) or width not in (1, 2, 3, 4) or rate <= 0:
            raise ValueError("Sonex returned an unsupported WAV channel, sample-width, or rate format.")

        if width == 1:
            frames = audioop.bias(frames, 1, -128)
        if channels == 2:
            frames = audioop.tomono(frames, width, 0.5, 0.5)
        if width != target_width:
            frames = audioop.lin2lin(frames, width, target_width)
        if rate != target_rate:
            frames, _ = audioop.ratecv(frames, target_width, target_channels, rate, target_rate, None)

        frames = repair_repeating_digital_artifacts(frames, target_width, target_channels)
        normalized_frames.append(frames)

    silence = b"\\x00" * int(target_rate * 0.18) * target_width * target_channels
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
    pronunciation_rules: str = Form("", max_length=4000),
    _: None = Depends(require_voiceclone_access),
) -> dict:
    require_persistent_voice_storage()
    spoken_text, pronunciation_rules_applied = apply_pronunciation_rules(text.strip(), pronunciation_rules)
    spoken_text = prepare_voiceclone_text(spoken_text)
    if not spoken_text:
        raise HTTPException(status_code=400, detail="Narration text is empty after pronunciation processing.")

    # Keep the narration in one provider request to preserve the same cloned voice and
    # avoid audible joins. Text is normalized above: hidden Unicode controls and
    # formatting-only line breaks are removed before the provider sees the script.
    payload = {
        "text": spoken_text,
        "voice_id": voice_id.strip(),
        "speed": speed,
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

        return {
            "audio_data": base64.b64encode(audio_bytes).decode("ascii"),
            "mime_type": "audio/wav",
            "provider": "Sonex Labs Pāṇini",
            "voice_id": voice_id.strip(),
            "characters_billed": response.headers.get("X-Chars-Billed"),
            "voice_fallback": False,
            "pronunciation_rules_applied": pronunciation_rules_applied,
            "segments_processed": 1,
            "audio_duration_seconds": round(audio_duration, 2),
            "pronunciation_rules_note": "The complete narration was generated in one Sonex request using your selected cloned voice. No separate audio segments were stitched or converted.",
        }
    except HTTPException:
        raise
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail="Sonex speech service is unavailable. Please try again later.") from exc


class VoiceoverRequest(BaseModel):
    text: str = Field(min_length=1, max_length=24000)
    language: Literal["Hindi", "English", "Hinglish"] = "Hindi"
    voice: str = Field(default="Gacrux", max_length=40)
    delivery_style: Literal["normal", "calm", "energetic", "documentary", "devotional", "storytelling", "cinematic", "conversational", "news", "explainer", "suspense", "soothing", "children", "trailer"] = "documentary"
    pace: Literal["slow", "measured", "conversational", "brisk"] = "measured"
    emotion: Literal["warm", "devotional", "serious", "joyful", "dramatic", "gentle", "neutral"] = "warm"
    accent: Literal["Indian Hindi", "Neutral Hindi"] = "Indian Hindi"


@app.post("/api/voiceover/gemini")
async def generate_standalone_gemini_voiceover(payload: VoiceoverRequest) -> dict:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Gemini API key is not configured on the Studio backend.")
    model = os.getenv("GEMINI_TTS_MODEL", "gemini-3.8-flash-lite-tts").strip()
    voice = payload.voice.strip()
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
    style = (
        f"{language_direction} Use a human-sounding voice performance: {styles[payload.delivery_style]}, "
        f"{paces[payload.pace]}, {emotions[payload.emotion]}. Keep the narration smooth and continuous, "
        "with brief pauses only at commas and clear sentence endings; avoid repeated stop-start delivery, "
        "unnatural gaps, clipped word endings, breathy fragments, flat monotone, robotic cadence, "
        "exaggerated theatricality, and rushed syllables. Maintain consistent volume and speaking distance. "
        "Do not sing. Read only the supplied script; do not add, omit, or repeat words."
    )
    request_body = {
        "model": model,
        "input": [{"type": "user_input", "content": [{
            "type": "text", "text": payload.text.strip(),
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
        return {"mime_type": "audio/wav", "audio_data": audio_b64,
                "provider": "Gemini TTS", "model": model, "voice": voice}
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
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Gemini API key is not configured on the Studio backend.")
    with engine.connect() as connection:
        project_row = connection.execute(
            text("SELECT id FROM projects WHERE id = :project_id"),
            {"project_id": project_id},
        ).mappings().first()
    if not project_row:
        raise HTTPException(status_code=404, detail="Project not found")

    model = os.getenv("GEMINI_TTS_MODEL", "gemini-3.8-flash-lite-tts").strip()
    voice = payload.voice.strip()
    style = (
        "Speak in natural Hindi with a warm, emotionally expressive, dignified Indian male "
        "documentary narrator delivery. Clear pronunciation, measured pace, gentle gravitas, "
        "and natural pauses. Do not sing."
        if payload.language in ("Hindi", "Hinglish")
        else "Speak in a warm, clear, emotionally engaging documentary narrator voice with measured pace. Do not sing."
    )
    request_body = {
        "model": model,
        "input": [{
            "type": "user_input",
            "content": [{
                "type": "text",
                "text": payload.text.strip(),
                "annotations": [{"type": "speech_metadata", "style": style}],
            }],
        }],
        "response_format": {"type": "audio"},
        "generation_config": {"speech_config": [{"voice": voice}]},
    }
    try:
        async with httpx.AsyncClient(timeout=240) as client:
            response = await client.post(
                "https://generativelanguage.googleapis.com/v1beta/interactions",
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=request_body,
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
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        try:
            detail_text = exc.response.text[:500]
        except Exception:
            detail_text = ""
        if status == 429:
            detail = "Gemini TTS free-tier quota or rate limit reached. Try again after the quota resets."
        elif status in (401, 403):
            detail = f"Gemini TTS permission error ({status}). Check the API key and model access. {detail_text}".strip()
        else:
            detail = f"Gemini TTS returned HTTP {status}. {detail_text}".strip()
        raise HTTPException(status_code=502, detail=detail[:700]) from exc
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(status_code=502, detail=f"Voiceover response could not be processed: {type(exc).__name__}.") from exc

    return {
        "project_id": project_id,
        "mime_type": "audio/wav",
        "audio_data": audio_b64,
        "provider": "Gemini TTS",
        "model": model,
        "voice": voice,
    }


# ------------------------------ Songs Studio ------------------------------
# Calls the public Reubencf/Kiku-ACE-Step-15 Space (with automatic verified fallbacks) via gradio_client.
# ACESTEP_SPACE_ID and ACESTEP_API_BASE_URL remain optional explicit overrides; no paid fallback is used.
import urllib.error
from urllib.parse import urlsplit, urlencode, parse_qsl
from fastapi.responses import Response
from .songs_studio import (
    acestep_config as _acestep_config,
    compose_song_prompt,
    delete_voice_preset,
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
    """Stream saved custom singer reference audio for preview playback."""
    if not re.fullmatch(r"[A-Za-z0-9._:-]{1,120}", preset_id):
        raise HTTPException(status_code=400, detail="Invalid voice preset ID.")
    audio_result = await asyncio.to_thread(read_voice_preset_audio, preset_id)
    if audio_result is None:
        raise HTTPException(status_code=404, detail="Saved singer voice preset was not found.")
    audio_bytes, media_type = audio_result
    return Response(
        content=audio_bytes,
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
        audio_result = await asyncio.to_thread(read_hf_song_audio, job_id)
        if audio_result is None:
            raise HTTPException(status_code=404, detail="Generated song audio was not found.")
        audio_bytes, media_type = audio_result
        return Response(content=audio_bytes, media_type=media_type,
                        headers={"Content-Disposition": "inline", "Cache-Control": "no-store"})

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
        return Response(content=response.content, media_type=media_type,
                        headers={"Content-Disposition": "inline", "Cache-Control": "no-store"})
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        raise HTTPException(status_code=502, detail=f"Audio download failed (HTTP {exc.response.status_code}).") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail="Audio download service is unavailable.") from exc
