from __future__ import annotations

import base64
import binascii
import json
import uuid
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from uuid import uuid4

import httpx
from fastapi import FastAPI, HTTPException, UploadFile, File, Form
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
    allow_headers=["Content-Type"],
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


class ElevenLabsSpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=10000)
    voice_id: str = Field(min_length=3, max_length=100)
    model_id: str = Field(default="eleven_multilingual_v2", max_length=80)
    stability: float = Field(default=0.5, ge=0, le=1)
    similarity_boost: float = Field(default=0.75, ge=0, le=1)
    style: float = Field(default=0.0, ge=0, le=1)
    speed: float = Field(default=1.0, ge=0.7, le=1.2)


@app.get("/api/voiceover/status")
def voiceover_status() -> dict:
    return {
        "elevenlabs_configured": bool(os.getenv("ELEVENLABS_API_KEY", "").strip()),
        "provider": "ElevenLabs",
        "features": ["voice_library", "text_to_speech", "instant_voice_cloning"],
        "note": "Voice availability and usage limits depend on your ElevenLabs plan."
    }


@app.get("/api/voiceover/voices")
async def list_elevenlabs_voices() -> dict:
    api_key = os.getenv("ELEVENLABS_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="ElevenLabs is not connected. Add ELEVENLABS_API_KEY to Render environment variables.")
    try:
        async with httpx.AsyncClient(timeout=45) as client:
            response = await client.get(
                "https://api.elevenlabs.io/v2/voices",
                headers={"xi-api-key": api_key},
                params={"page_size": 100}
            )
            response.raise_for_status()
        data = response.json()
        voices = data.get("voices", [])
        return {"voices": [
            {"voice_id": v.get("voice_id"), "name": v.get("name"),
             "category": v.get("category"), "labels": v.get("labels", {}),
             "preview_url": v.get("preview_url"), "description": v.get("description")}
            for v in voices if v.get("voice_id")
        ]}
    except httpx.HTTPStatusError as exc:
        detail = exc.response.text[:400]
        raise HTTPException(status_code=502, detail=f"ElevenLabs voice library returned HTTP {exc.response.status_code}: {detail}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not reach ElevenLabs voice library.") from exc


@app.post("/api/voiceover/generate")
async def generate_elevenlabs_speech(payload: ElevenLabsSpeechRequest) -> dict:
    api_key = os.getenv("ELEVENLABS_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="ElevenLabs is not connected. Add ELEVENLABS_API_KEY to Render environment variables.")
    try:
        async with httpx.AsyncClient(timeout=180) as client:
            response = await client.post(
                f"https://api.elevenlabs.io/v1/text-to-speech/{payload.voice_id}",
                headers={"xi-api-key": api_key, "Content-Type": "application/json"},
                params={"output_format": "mp3_44100_128"},
                json={
                    "text": payload.text,
                    "model_id": payload.model_id,
                    "voice_settings": {
                        "stability": payload.stability,
                        "similarity_boost": payload.similarity_boost,
                        "style": payload.style,
                        "speed": payload.speed,
                        "use_speaker_boost": True
                    }
                }
            )
            response.raise_for_status()
        return {"mime_type": "audio/mpeg", "audio_data": base64.b64encode(response.content).decode("ascii"),
                "provider": "ElevenLabs", "voice_id": payload.voice_id, "model": payload.model_id}
    except httpx.HTTPStatusError as exc:
        detail = exc.response.text[:500]
        if exc.response.status_code == 401:
            detail = "ElevenLabs API key is invalid or lacks permission. " + detail
        elif exc.response.status_code == 429:
            detail = "ElevenLabs rate limit or plan quota reached. Check your account usage. " + detail
        raise HTTPException(status_code=502, detail=f"ElevenLabs speech generation failed ({exc.response.status_code}): {detail}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not connect to ElevenLabs speech generation.") from exc


@app.post("/api/voiceover/clone")
async def clone_elevenlabs_voice(
    name: str = Form(..., min_length=2, max_length=80),
    consent: bool = Form(...),
    sample: UploadFile = File(...)
) -> dict:
    if not consent:
        raise HTTPException(status_code=400, detail="Confirm that this is your own voice or that you have explicit permission to clone it.")
    api_key = os.getenv("ELEVENLABS_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="ElevenLabs is not connected. Add ELEVENLABS_API_KEY to Render environment variables.")
    if not (sample.content_type or "").startswith("audio/"):
        raise HTTPException(status_code=400, detail="Please upload an audio recording.")
    audio = await sample.read()
    if not audio or len(audio) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Audio sample must be non-empty and smaller than 25 MB.")
    try:
        async with httpx.AsyncClient(timeout=180) as client:
            response = await client.post(
                "https://api.elevenlabs.io/v1/voices/add",
                headers={"xi-api-key": api_key},
                data={"name": name, "description": "User-authorized voice clone created in Sanatan AI Voice-over Studio."},
                files={"files": (sample.filename or "voice-sample.wav", audio, sample.content_type)}
            )
            response.raise_for_status()
        return response.json()
    except httpx.HTTPStatusError as exc:
        detail = exc.response.text[:500]
        raise HTTPException(status_code=502, detail=f"ElevenLabs voice cloning failed ({exc.response.status_code}): {detail}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not connect to ElevenLabs voice cloning.") from exc


class VoiceoverRequest(BaseModel):
    text: str = Field(min_length=1, max_length=24000)
    language: Literal["Hindi", "English", "Hinglish"] = "Hindi"
    voice: str = Field(default="Gacrux", max_length=40)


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
