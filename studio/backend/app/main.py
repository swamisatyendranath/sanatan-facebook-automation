from __future__ import annotations

import os
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

APP_DIR = Path(__file__).resolve().parent
DB_PATH = Path(os.getenv("SANATAN_STUDIO_DB", str(APP_DIR.parent / "studio.db")))

app = FastAPI(title="Sanatan AI Video Studio API", version="0.1.0")

allowed_origins = os.getenv(
    "STUDIO_CORS_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173"
).split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in allowed_origins if origin.strip()],
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


class ProjectCreate(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    topic: str = Field(min_length=1, max_length=2000)
    format: Literal["reel", "youtube"] = "reel"
    language: Literal["Hindi", "English", "Hinglish"] = "Hindi"
    style: str = Field(default="Cinematic devotional documentary", max_length=120)
    duration_seconds: int = Field(default=60, ge=15, le=3600)


def connect_db() -> sqlite3.Connection:
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with connect_db() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                topic TEXT NOT NULL,
                format TEXT NOT NULL,
                language TEXT NOT NULL,
                style TEXT NOT NULL,
                duration_seconds INTEGER NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
        """)


@app.on_event("startup")
def startup() -> None:
    init_db()


def serialize(row: sqlite3.Row) -> dict:
    return dict(row)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "app": "Sanatan AI Video Studio", "version": "0.1.0"}


@app.get("/api/projects")
def list_projects() -> dict:
    with connect_db() as db:
        rows = db.execute(
            "SELECT * FROM projects ORDER BY created_at DESC LIMIT 100"
        ).fetchall()
    return {"projects": [serialize(row) for row in rows]}


@app.post("/api/projects", status_code=201)
def create_project(payload: ProjectCreate) -> dict:
    project = {
        "id": str(uuid.uuid4()),
        **payload.model_dump(),
        "status": "brief_saved",
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    with connect_db() as db:
        db.execute(
            """INSERT INTO projects
            (id, title, topic, format, language, style, duration_seconds, status, created_at)
            VALUES (:id, :title, :topic, :format, :language, :style, :duration_seconds, :status, :created_at)""",
            project,
        )
    return {"project": project}


@app.post("/api/projects/{project_id}/plan")
def create_production_plan(project_id: str) -> dict:
    with connect_db() as db:
        row = db.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Project not found")
    raise HTTPException(
        status_code=501,
        detail="AI providers are not connected yet. This endpoint will be enabled after provider and cost controls are configured.",
    )
