from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine

APP_DIR = Path(__file__).resolve().parent
DATABASE_URL = os.getenv("DATABASE_URL", "").strip()

if DATABASE_URL:
    # Render/Neon may provide the legacy postgres:// scheme.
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

app = FastAPI(title="Sanatan AI Video Studio API", version="0.2.0")

allowed_origins = os.getenv(
    "STUDIO_CORS_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173,https://swamisatyendranath.github.io",
).split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip().rstrip("/") for origin in allowed_origins if origin.strip()],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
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


@app.on_event("startup")
def startup() -> None:
    init_db()


@app.get("/api/health")
def health() -> dict:
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return {"status": "ok", "database": "connected", "app": "Sanatan AI Video Studio", "version": "0.2.0"}
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Database unavailable") from exc


@app.get("/api/projects")
def list_projects() -> dict:
    with engine.connect() as connection:
        rows = connection.execute(
            text("SELECT * FROM projects ORDER BY created_at DESC LIMIT 100")
        ).mappings().all()
    return {"projects": [dict(row) for row in rows]}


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
