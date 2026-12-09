from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import secrets
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode
from uuid import uuid4

import httpx
from sqlalchemy import text
from sqlalchemy.engine import Engine

logger = logging.getLogger(__name__)

DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file"
GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
GOOGLE_DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files"
GOOGLE_DRIVE_RESUMABLE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files"
GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo"

DRIVE_ROOT_FOLDER_NAME = "Sanatan AI Studio"
DRIVE_SUBFOLDERS = {
    "projects": "Projects",
    "visuals": "Visual Studio",
    "songs": "Songs Studio",
    "voices": "Voice Clones & Presets",
}
RESUMABLE_CHUNK_BYTES = 1_048_576  # 1 MB chunks (multiple of 256 KB; keeps 512 MB Render RAM safe)

_FOLDER_LOCK = threading.Lock()
_PROJECT_SUBFOLDER_CACHE: dict[str, str] = {}


def _token_encryption_key() -> bytes:
    secret = (
        os.getenv("GOOGLE_DRIVE_TOKEN_SECRET", "").strip()
        or os.getenv("STUDIO_ACCESS_TOKEN", "").strip()
        or os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
        or "sanatan-local-dev-secret-change-in-prod"
    )
    return hashlib.sha256(secret.encode("utf-8")).digest()


def _ctr_keystream(key: bytes, nonce: bytes, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        block = hashlib.sha256(key + nonce + counter.to_bytes(4, "big")).digest()
        out.extend(block)
        counter += 1
    return bytes(out[:length])


def encrypt_secret(plaintext: str) -> str:
    """Authenticated stream cipher (SHA-256 CTR + HMAC-SHA256) with zero external crypto deps."""
    raw = (plaintext or "").encode("utf-8")
    key = _token_encryption_key()
    nonce = secrets.token_bytes(16)
    stream = _ctr_keystream(key, nonce, len(raw))
    cipher = bytes(a ^ b for a, b in zip(raw, stream))
    tag = hmac.new(key, nonce + cipher, hashlib.sha256).digest()
    return "enc:v1:" + base64.urlsafe_b64encode(nonce + tag + cipher).decode("ascii")


def decrypt_secret(token: str) -> str:
    val = (token or "").strip()
    if not val:
        return ""
    if not val.startswith("enc:v1:"):
        return val
    blob = base64.urlsafe_b64decode(val[len("enc:v1:") :].encode("ascii"))
    if len(blob) < 48:
        raise ValueError("Corrupted encrypted token blob.")
    nonce, tag, cipher = blob[:16], blob[16:48], blob[48:]
    key = _token_encryption_key()
    expected = hmac.new(key, nonce + cipher, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected):
        raise ValueError("Invalid token MAC; verify encryption secret stability.")
    stream = _ctr_keystream(key, nonce, len(cipher))
    return bytes(a ^ b for a, b in zip(cipher, stream)).decode("utf-8")


def google_oauth_credentials() -> tuple[str, str]:
    return (
        os.getenv("GOOGLE_CLIENT_ID", "").strip(),
        os.getenv("GOOGLE_CLIENT_SECRET", "").strip(),
    )


def google_oauth_configured() -> bool:
    cid, csec = google_oauth_credentials()
    return bool(cid and csec)


def resolve_google_redirect_uri(request: Any = None) -> str:
    explicit = os.getenv("GOOGLE_REDIRECT_URI", "").strip()
    if explicit:
        return explicit
    if request is not None:
        fwd_proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "https").split(",")[0].strip()
        fwd_host = (
            request.headers.get("x-forwarded-host")
            or request.headers.get("host")
            or request.url.netloc
            or ""
        ).split(",")[0].strip()
        if fwd_host:
            if ".onrender.com" in fwd_host or ".hf.space" in fwd_host:
                fwd_proto = "https"
            return f"{fwd_proto}://{fwd_host}/api/drive/auth/callback"
    hf_space_host = os.getenv("SPACE_HOST", "").strip()
    if hf_space_host:
        return f"https://{hf_space_host}/api/drive/auth/callback"
    return "https://sanatan-studio-backend.swamisatyendranath.workers.dev/api/drive/auth/callback"


def create_oauth_state(*, frontend_origin: str = "") -> str:
    payload = json.dumps(
        {"n": secrets.token_urlsafe(12), "ts": int(time.time()), "origin": frontend_origin[:200]},
        separators=(",", ":"),
    ).encode("utf-8")
    b64 = base64.urlsafe_b64encode(payload).decode("ascii")
    sig = hmac.new(_token_encryption_key(), b64.encode("ascii"), hashlib.sha256).hexdigest()[:32]
    return f"{b64}.{sig}"


def verify_oauth_state(state: str, *, max_age_seconds: int = 900) -> dict[str, Any]:
    if not state or "." not in state:
        raise ValueError("Missing OAuth state.")
    b64, sig = state.rsplit(".", 1)
    expected = hmac.new(_token_encryption_key(), b64.encode("ascii"), hashlib.sha256).hexdigest()[:32]
    if not hmac.compare_digest(sig, expected):
        raise ValueError("Invalid OAuth state signature.")
    data = json.loads(base64.urlsafe_b64decode(b64.encode("ascii")).decode("utf-8"))
    ts = int(data.get("ts") or 0)
    if (int(time.time()) - ts) > max_age_seconds:
        raise ValueError("OAuth session expired. Please reconnect Google Drive.")
    return data


def build_google_auth_url(*, redirect_uri: str, state: str) -> str:
    client_id, _ = google_oauth_credentials()
    if not client_id:
        raise RuntimeError("GOOGLE_CLIENT_ID is not configured in Render environment.")
    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": DRIVE_SCOPE,
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "true",
        "state": state,
    }
    return f"{GOOGLE_AUTH_ENDPOINT}?{urlencode(params)}"


def init_drive_tables(db_engine: Engine) -> None:
    with db_engine.begin() as connection:
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS studio_integrations (
                id VARCHAR(40) PRIMARY KEY,
                provider VARCHAR(40) NOT NULL,
                access_token TEXT,
                refresh_token_enc TEXT NOT NULL,
                token_expiry VARCHAR(60),
                scope TEXT,
                account_email VARCHAR(160),
                root_folder_id VARCHAR(120),
                folder_ids_json TEXT,
                updated_at VARCHAR(60) NOT NULL
            )
        """))
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS media_assets (
                id VARCHAR(48) PRIMARY KEY,
                project_id VARCHAR(48),
                scene_number INTEGER,
                asset_type VARCHAR(32) NOT NULL,
                source_studio VARCHAR(32) NOT NULL,
                file_name VARCHAR(255) NOT NULL,
                drive_file_id VARCHAR(120),
                web_view_link TEXT,
                mime_type VARCHAR(120) NOT NULL,
                size_bytes INTEGER NOT NULL,
                metadata_json TEXT,
                created_at VARCHAR(60) NOT NULL
            )
        """))


def _get_drive_integration_row(db_engine: Engine) -> dict[str, Any] | None:
    with db_engine.connect() as connection:
        row = connection.execute(
            text("SELECT * FROM studio_integrations WHERE id = 'google_drive' LIMIT 1")
        ).mappings().first()
    return dict(row) if row else None


def exchange_code_and_store_integration(
    db_engine: Engine,
    *,
    code: str,
    redirect_uri: str,
) -> dict[str, Any]:
    client_id, client_secret = google_oauth_credentials()
    if not client_id or not client_secret:
        raise RuntimeError("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured.")

    with httpx.Client(timeout=30.0) as client:
        resp = client.post(
            GOOGLE_TOKEN_ENDPOINT,
            data={
                "code": code,
                "client_id": client_id,
                "client_secret": client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        resp.raise_for_status()
        tok = resp.json()

    access_token = str(tok.get("access_token") or "").strip()
    if not access_token:
        raise RuntimeError("Google OAuth token exchange returned no access_token.")

    existing = _get_drive_integration_row(db_engine)
    refresh_token = str(tok.get("refresh_token") or "").strip()
    if not refresh_token and existing and existing.get("refresh_token_enc"):
        refresh_token = decrypt_secret(existing["refresh_token_enc"])
    if not refresh_token:
        raise RuntimeError("Google did not return a refresh_token. Revoke previous app access cleanly or reconnect with consent.")

    expires_in = int(tok.get("expires_in") or 3500)
    expiry_iso = (datetime.now(timezone.utc) + timedelta(seconds=max(60, expires_in - 60))).isoformat()

    account_email = existing.get("account_email", "") if existing else ""
    try:
        with httpx.Client(timeout=15.0) as client:
            uinfo = client.get(GOOGLE_USERINFO_URL, headers={"Authorization": f"Bearer {access_token}"})
            if uinfo.status_code == 200:
                account_email = str(uinfo.json().get("email") or account_email)
    except Exception:
        pass

    folders = ensure_drive_folders_sync(db_engine, access_token=access_token)
    now_iso = datetime.now(timezone.utc).isoformat()
    with db_engine.begin() as connection:
        connection.execute(text("DELETE FROM studio_integrations WHERE id = 'google_drive'"))
        connection.execute(
            text("""
                INSERT INTO studio_integrations
                (id, provider, access_token, refresh_token_enc, token_expiry, scope, account_email, root_folder_id, folder_ids_json, updated_at)
                VALUES (:id, :provider, :access_token, :refresh_token_enc, :token_expiry, :scope, :account_email, :root_folder_id, :folder_ids_json, :updated_at)
            """),
            {
                "id": "google_drive",
                "provider": "google_drive",
                "access_token": encrypt_secret(access_token),
                "refresh_token_enc": encrypt_secret(refresh_token),
                "token_expiry": expiry_iso,
                "scope": str(tok.get("scope") or DRIVE_SCOPE),
                "account_email": account_email,
                "root_folder_id": folders.get("root", ""),
                "folder_ids_json": json.dumps(folders),
                "updated_at": now_iso,
            },
        )
    return {"connected": True, "account_email": account_email, "folders": folders}


def disconnect_google_drive(db_engine: Engine) -> dict[str, Any]:
    with _FOLDER_LOCK:
        _PROJECT_SUBFOLDER_CACHE.clear()
    with db_engine.begin() as connection:
        connection.execute(text("DELETE FROM studio_integrations WHERE id = 'google_drive'"))
    return {"connected": False, "disconnected": True}


def get_valid_access_token(db_engine: Engine) -> str:
    row = _get_drive_integration_row(db_engine)
    if not row:
        raise RuntimeError("Google Drive is not connected.")

    cached_access = decrypt_secret(row.get("access_token") or "")
    expiry_str = str(row.get("token_expiry") or "")
    if cached_access and expiry_str:
        try:
            exp_dt = datetime.fromisoformat(expiry_str)
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
            if exp_dt > datetime.now(timezone.utc) + timedelta(seconds=60):
                return cached_access
        except ValueError:
            pass

    refresh_token = decrypt_secret(row.get("refresh_token_enc") or "")
    client_id, client_secret = google_oauth_credentials()
    if not refresh_token or not client_id or not client_secret:
        raise RuntimeError("Cannot refresh Google Drive token; reconnect Google Drive.")

    with httpx.Client(timeout=25.0) as client:
        resp = client.post(
            GOOGLE_TOKEN_ENDPOINT,
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
        resp.raise_for_status()
        tok = resp.json()

    new_access = str(tok.get("access_token") or "").strip()
    if not new_access:
        raise RuntimeError("Google token refresh returned empty access_token.")
    expires_in = int(tok.get("expires_in") or 3500)
    new_expiry = (datetime.now(timezone.utc) + timedelta(seconds=max(60, expires_in - 60))).isoformat()
    with db_engine.begin() as connection:
        connection.execute(
            text("""
                UPDATE studio_integrations
                SET access_token = :access_token, token_expiry = :token_expiry, updated_at = :updated_at
                WHERE id = 'google_drive'
            """),
            {
                "access_token": encrypt_secret(new_access),
                "token_expiry": new_expiry,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            },
        )
    return new_access


def _find_or_create_folder(client: httpx.Client, *, access_token: str, name: str, parent_id: str | None = None) -> str:
    safe_name = name.replace("'", "\\'")
    clauses = [
        f"name = '{safe_name}'",
        "mimeType = 'application/vnd.google-apps.folder'",
        "trashed = false",
    ]
    if parent_id:
        clauses.append(f"'{parent_id}' in parents")
    q = " and ".join(clauses)
    resp = client.get(
        GOOGLE_DRIVE_FILES_URL,
        headers={"Authorization": f"Bearer {access_token}"},
        params={"q": q, "fields": "files(id,name)", "pageSize": 5},
    )
    resp.raise_for_status()
    files = resp.json().get("files") or []
    if files and files[0].get("id"):
        return str(files[0]["id"])

    meta: dict[str, Any] = {"name": name, "mimeType": "application/vnd.google-apps.folder"}
    if parent_id:
        meta["parents"] = [parent_id]
    created = client.post(
        GOOGLE_DRIVE_FILES_URL,
        headers={"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"},
        json=meta,
        params={"fields": "id"},
    )
    created.raise_for_status()
    return str(created.json()["id"])


def ensure_drive_folders_sync(
    db_engine: Engine,
    *,
    access_token: str | None = None,
    project_title: str | None = None,
) -> dict[str, str]:
    tok = access_token or get_valid_access_token(db_engine)
    row = _get_drive_integration_row(db_engine)
    cached_folders: dict[str, str] = {}
    if row and row.get("folder_ids_json"):
        try:
            loaded = json.loads(row["folder_ids_json"])
            if isinstance(loaded, dict):
                cached_folders = {str(k): str(v) for k, v in loaded.items() if v}
        except Exception:
            cached_folders = {}

    with _FOLDER_LOCK:
        with httpx.Client(timeout=30.0) as client:
            root_id = cached_folders.get("root") or _find_or_create_folder(
                client, access_token=tok, name=DRIVE_ROOT_FOLDER_NAME
            )
            result = {"root": root_id}
            for key, folder_name in DRIVE_SUBFOLDERS.items():
                result[key] = cached_folders.get(key) or _find_or_create_folder(
                    client, access_token=tok, name=folder_name, parent_id=root_id
                )
            if project_title and project_title.strip():
                clean_title = " ".join(project_title.strip().split())[:80]
                proj_key = f"proj:{clean_title}"
                proj_folder_id = _PROJECT_SUBFOLDER_CACHE.get(proj_key)
                if not proj_folder_id:
                    proj_folder_id = _find_or_create_folder(
                        client, access_token=tok, name=clean_title, parent_id=result["projects"]
                    )
                    _PROJECT_SUBFOLDER_CACHE[proj_key] = proj_folder_id
                result["project_folder"] = proj_folder_id

    if row and cached_folders.get("root") != result.get("root"):
        with db_engine.begin() as connection:
            connection.execute(
                text("UPDATE studio_integrations SET root_folder_id = :r, folder_ids_json = :j WHERE id = 'google_drive'"),
                {"r": result["root"], "j": json.dumps(result)},
            )
    return result


def get_drive_status(db_engine: Engine, request: Any = None) -> dict[str, Any]:
    row = _get_drive_integration_row(db_engine)
    asset_count = 0
    try:
        with db_engine.connect() as connection:
            asset_count = int(connection.execute(text("SELECT COUNT(*) FROM media_assets")).scalar() or 0)
    except Exception:
        asset_count = 0

    folders = {}
    if row and row.get("folder_ids_json"):
        try:
            folders = json.loads(row["folder_ids_json"])
        except Exception:
            folders = {}

    return {
        "oauth_configured": google_oauth_configured(),
        "connected": bool(row and row.get("refresh_token_enc")),
        "auto_save_enabled": bool(row and row.get("refresh_token_enc")),
        "account_email": (row or {}).get("account_email") or "",
        "root_folder_id": (row or {}).get("root_folder_id") or "",
        "folders": folders,
        "asset_count": asset_count,
        "redirect_uri": resolve_google_redirect_uri(request),
    }


def upload_file_to_drive_resumable(
    db_engine: Engine,
    *,
    file_path: Path,
    file_name: str,
    mime_type: str,
    source_studio: str,
    asset_type: str,
    project_id: str | None = None,
    project_title: str | None = None,
    scene_number: int | None = None,
    metadata: dict[str, Any] | None = None,
    cleanup_after: bool = False,
) -> dict[str, Any]:
    """Stream any file from disk to Google Drive in 1 MB chunks using uploadType=resumable (512 MB RAM safe)."""
    try:
        if not file_path.is_file():
            raise FileNotFoundError(f"Asset file missing for Drive upload: {file_path}")
        total_size = file_path.stat().st_size
        if total_size <= 0:
            raise ValueError("Cannot upload empty file to Google Drive.")

        access_token = get_valid_access_token(db_engine)
        folders = ensure_drive_folders_sync(db_engine, access_token=access_token, project_title=project_title)
        if project_id and folders.get("project_folder"):
            parent_id = folders["project_folder"]
        elif source_studio == "songs":
            parent_id = folders["songs"]
        elif source_studio in ("voiceover", "voiceclone"):
            parent_id = folders["voices"]
        else:
            parent_id = folders["visuals"]

        clean_name = (file_name or file_path.name).strip()[:200] or f"asset-{uuid4().hex[:8]}"
        file_meta = {"name": clean_name, "parents": [parent_id]}

        with httpx.Client(timeout=120.0) as client:
            init_resp = client.post(
                GOOGLE_DRIVE_RESUMABLE_UPLOAD_URL,
                params={"uploadType": "resumable", "fields": "id,name,webViewLink,mimeType,size"},
                headers={
                    "Authorization": f"Bearer {access_token}",
                    "Content-Type": "application/json; charset=UTF-8",
                    "X-Upload-Content-Type": mime_type,
                    "X-Upload-Content-Length": str(total_size),
                },
                json=file_meta,
            )
            init_resp.raise_for_status()
            session_uri = init_resp.headers.get("Location") or init_resp.headers.get("location")
            if not session_uri:
                raise RuntimeError("Google Drive did not return a resumable upload session URI.")

            uploaded_json: dict[str, Any] = {}
            with file_path.open("rb") as fh:
                offset = 0
                while offset < total_size:
                    chunk = fh.read(RESUMABLE_CHUNK_BYTES)
                    if not chunk:
                        break
                    end_byte = offset + len(chunk) - 1
                    put_resp = client.put(
                        session_uri,
                        content=chunk,
                        headers={
                            "Content-Type": mime_type,
                            "Content-Range": f"bytes {offset}-{end_byte}/{total_size}",
                        },
                    )
                    if put_resp.status_code not in (200, 201, 308):
                        put_resp.raise_for_status()
                    if put_resp.status_code in (200, 201):
                        uploaded_json = put_resp.json()
                    offset += len(chunk)

        drive_file_id = str(uploaded_json.get("id") or "").strip()
        web_view_link = str(
            uploaded_json.get("webViewLink")
            or (f"https://drive.google.com/file/d/{drive_file_id}/view" if drive_file_id else "")
        )
        asset_id = f"asset-{uuid4().hex[:16]}"
        created_at = datetime.now(timezone.utc).isoformat()
        record = {
            "id": asset_id,
            "project_id": project_id,
            "scene_number": scene_number,
            "asset_type": asset_type,
            "source_studio": source_studio,
            "file_name": clean_name,
            "drive_file_id": drive_file_id,
            "web_view_link": web_view_link,
            "mime_type": mime_type,
            "size_bytes": int(total_size),
            "metadata_json": json.dumps(metadata or {}),
            "created_at": created_at,
        }
        with db_engine.begin() as connection:
            connection.execute(
                text("""
                    INSERT INTO media_assets
                    (id, project_id, scene_number, asset_type, source_studio, file_name, drive_file_id, web_view_link, mime_type, size_bytes, metadata_json, created_at)
                    VALUES (:id, :project_id, :scene_number, :asset_type, :source_studio, :file_name, :drive_file_id, :web_view_link, :mime_type, :size_bytes, :metadata_json, :created_at)
                """),
                record,
            )
        return record
    finally:
        if cleanup_after:
            try:
                file_path.unlink(missing_ok=True)
            except OSError:
                pass


def is_drive_connected(db_engine: Engine) -> bool:
    try:
        row = _get_drive_integration_row(db_engine)
        return bool(row and row.get("refresh_token_enc"))
    except Exception:
        return False


def schedule_drive_file_upload(
    db_engine: Engine,
    *,
    file_path: Path,
    file_name: str,
    mime_type: str,
    source_studio: str,
    asset_type: str,
    project_id: str | None = None,
    project_title: str | None = None,
    scene_number: int | None = None,
    metadata: dict[str, Any] | None = None,
    cleanup_after: bool = False,
) -> bool:
    if not is_drive_connected(db_engine):
        if cleanup_after:
            try:
                file_path.unlink(missing_ok=True)
            except OSError:
                pass
        return False

    def _worker() -> None:
        try:
            upload_file_to_drive_resumable(
                db_engine,
                file_path=file_path,
                file_name=file_name,
                mime_type=mime_type,
                source_studio=source_studio,
                asset_type=asset_type,
                project_id=project_id,
                project_title=project_title,
                scene_number=scene_number,
                metadata=metadata,
                cleanup_after=cleanup_after,
            )
        except Exception as exc:
            logger.warning("Background Google Drive auto-save failed for %s: %s", file_name, exc)

    threading.Thread(target=_worker, daemon=True).start()
    return True


def schedule_drive_base64_upload(
    db_engine: Engine,
    *,
    b64_data: str,
    file_name: str,
    mime_type: str,
    source_studio: str,
    asset_type: str,
    project_id: str | None = None,
    project_title: str | None = None,
    scene_number: int | None = None,
    metadata: dict[str, Any] | None = None,
) -> bool:
    if not b64_data or not is_drive_connected(db_engine):
        return False
    raw = base64.b64decode(b64_data)
    suffix = "." + (mime_type.split("/")[-1].split(";")[0].replace("mpeg", "mp3") if "/" in mime_type else "bin")
    tmp = tempfile.NamedTemporaryFile(prefix="sanatan_drv_", suffix=suffix, delete=False)
    tmp_path = Path(tmp.name)
    tmp.write(raw)
    tmp.close()
    del raw
    return schedule_drive_file_upload(
        db_engine,
        file_path=tmp_path,
        file_name=file_name,
        mime_type=mime_type,
        source_studio=source_studio,
        asset_type=asset_type,
        project_id=project_id,
        project_title=project_title,
        scene_number=scene_number,
        metadata=metadata,
        cleanup_after=True,
    )


def list_media_assets(
    db_engine: Engine,
    *,
    source_studio: str | None = None,
    project_id: str | None = None,
    limit: int = 100,
) -> list[dict[str, Any]]:
    clauses = []
    params: dict[str, Any] = {"lim": max(1, min(200, int(limit)))}
    if source_studio:
        clauses.append("source_studio = :source_studio")
        params["source_studio"] = source_studio
    if project_id:
        clauses.append("project_id = :project_id")
        params["project_id"] = project_id
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with db_engine.connect() as connection:
        rows = connection.execute(
            text(f"SELECT * FROM media_assets {where} ORDER BY created_at DESC LIMIT :lim"),
            params,
        ).mappings().all()
    items = []
    for r in rows:
        row_dict = dict(r)
        try:
            row_dict["metadata"] = json.loads(row_dict.get("metadata_json") or "{}")
        except Exception:
            row_dict["metadata"] = {}
        row_dict.pop("metadata_json", None)
        row_dict["stream_url"] = f"/api/drive/assets/{row_dict['id']}/stream"
        items.append(row_dict)
    return items


def get_media_asset_by_id(db_engine: Engine, asset_id: str) -> dict[str, Any] | None:
    with db_engine.connect() as connection:
        row = connection.execute(
            text("SELECT * FROM media_assets WHERE id = :id LIMIT 1"),
            {"id": asset_id},
        ).mappings().first()
    return dict(row) if row else None
