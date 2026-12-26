import importlib.util
import os
import sqlite3
import sys
import tempfile
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

if importlib.util.find_spec("sqlalchemy") is None:
    sa_mod = types.ModuleType("sqlalchemy")
    sa_mod.text = lambda sql: sql
    sa_eng = types.ModuleType("sqlalchemy.engine")
    sa_eng.Engine = object
    sys.modules["sqlalchemy"] = sa_mod
    sys.modules["sqlalchemy.engine"] = sa_eng

from app import drive_sync


class _SQLiteResult:
    def __init__(self, cursor: sqlite3.Cursor) -> None:
        self._rows = cursor.fetchall() if cursor.description else []

    def mappings(self) -> "_SQLiteResult":
        return self

    def first(self):
        return dict(self._rows[0]) if self._rows else None

    def all(self):
        return [dict(r) for r in self._rows]

    def scalar(self):
        if not self._rows:
            return None
        row = self._rows[0]
        return row[0]


class _SQLiteConn:
    def __init__(self, conn: sqlite3.Connection, commit: bool) -> None:
        self._conn = conn
        self._commit = commit

    def execute(self, sql: object, params: dict | None = None) -> _SQLiteResult:
        query = str(sql.text) if hasattr(sql, "text") else str(sql)
        cur = self._conn.execute(query, params or {})
        return _SQLiteResult(cur)

    def __enter__(self) -> "_SQLiteConn":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        if self._commit:
            if exc_type is None:
                self._conn.commit()
            else:
                self._conn.rollback()


class _FakeEngine:
    def __init__(self) -> None:
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.conn.row_factory = sqlite3.Row

    def begin(self) -> _SQLiteConn:
        return _SQLiteConn(self.conn, commit=True)

    def connect(self) -> _SQLiteConn:
        return _SQLiteConn(self.conn, commit=False)


class DriveSyncTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = _FakeEngine()
        drive_sync.init_drive_tables(self.engine)
        drive_sync._PROJECT_SUBFOLDER_CACHE.clear()

    def tearDown(self) -> None:
        self.engine.conn.close()

    def test_encrypt_decrypt_roundtrip_and_tamper_detection(self) -> None:
        with patch.dict(os.environ, {"GOOGLE_DRIVE_TOKEN_SECRET": "unit-test-secret-key"}):
            cipher = drive_sync.encrypt_secret("1//0g_refresh_token_sample_xyz")
            self.assertTrue(cipher.startswith("enc:v1:"))
            self.assertEqual(drive_sync.decrypt_secret(cipher), "1//0g_refresh_token_sample_xyz")
            tampered = cipher[:-4] + ("AAAA" if not cipher.endswith("AAAA") else "BBBB")
            with self.assertRaises(ValueError):
                drive_sync.decrypt_secret(tampered)

    def test_oauth_state_sign_verify_and_auth_url(self) -> None:
        with patch.dict(
            os.environ,
            {
                "GOOGLE_CLIENT_ID": "test-client-id.apps.googleusercontent.com",
                "GOOGLE_CLIENT_SECRET": "test-client-secret",
                "GOOGLE_REDIRECT_URI": "https://sanatan-facebook-automation.onrender.com/api/drive/auth/callback",
            },
        ):
            state = drive_sync.create_oauth_state(frontend_origin="https://anubhawsamuel.github.io")
            parsed = drive_sync.verify_oauth_state(state)
            self.assertEqual(parsed["origin"], "https://anubhawsamuel.github.io")
            url = drive_sync.build_google_auth_url(
                redirect_uri=drive_sync.resolve_google_redirect_uri(),
                state=state,
            )
            self.assertIn("access_type=offline", url)
            self.assertIn("prompt=consent", url)
            self.assertIn("drive.file", url)
            self.assertIn("sanatan-facebook-automation.onrender.com", url)

        with self.assertRaises(ValueError):
            drive_sync.verify_oauth_state("invalid.state")

    def test_resolve_redirect_uri_from_forwarded_headers(self) -> None:
        fake_req = SimpleNamespace(
            headers={"x-forwarded-host": "sanatan-facebook-automation.onrender.com", "x-forwarded-proto": "http"},
            url=SimpleNamespace(scheme="http", netloc="internal:8000"),
        )
        hf_req = SimpleNamespace(
            headers={"x-forwarded-host": "swamisatyendranath-sanatan-studio-backend.hf.space", "x-forwarded-proto": "http"},
            url=SimpleNamespace(scheme="http", netloc="internal:7860"),
        )
        with patch.dict(os.environ, {"GOOGLE_REDIRECT_URI": ""}):
            uri = drive_sync.resolve_google_redirect_uri(fake_req)
            self.assertEqual(uri, "https://sanatan-facebook-automation.onrender.com/api/drive/auth/callback")
            hf_uri = drive_sync.resolve_google_redirect_uri(hf_req)
            self.assertEqual(hf_uri, "https://swamisatyendranath-sanatan-studio-backend.hf.space/api/drive/auth/callback")

    def test_folder_hierarchy_and_resumable_chunked_upload_and_cleanup(self) -> None:
        created_folders: list[tuple[str, list[str] | None]] = []
        chunk_ranges: list[str] = []
        uploaded_bytes = bytearray()

        class _FakeResp:
            def __init__(self, status_code: int, payload: dict | None = None, headers: dict | None = None) -> None:
                self.status_code = status_code
                self._payload = payload or {}
                self.headers = headers or {}

            def raise_for_status(self) -> None:
                if self.status_code >= 400:
                    raise RuntimeError(f"HTTP {self.status_code}")

            def json(self) -> dict:
                return self._payload

        class _FakeHttpxClient:
            def __init__(self, *args, **kwargs) -> None:
                pass

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def get(self, url, headers=None, params=None):
                if url == drive_sync.GOOGLE_DRIVE_FILES_URL:
                    return _FakeResp(200, {"files": []})
                return _FakeResp(200, {"email": "creator@example.com"})

            def post(self, url, headers=None, params=None, json=None, data=None):
                if url == drive_sync.GOOGLE_TOKEN_ENDPOINT:
                    return _FakeResp(
                        200,
                        {
                            "access_token": "ya29.fake-access",
                            "refresh_token": "1//fake-refresh",
                            "expires_in": 3600,
                            "scope": drive_sync.DRIVE_SCOPE,
                        },
                    )
                if url == drive_sync.GOOGLE_DRIVE_FILES_URL:
                    fid = f"folder_{len(created_folders) + 1}"
                    created_folders.append((json["name"], json.get("parents")))
                    return _FakeResp(200, {"id": fid})
                if url == drive_sync.GOOGLE_DRIVE_RESUMABLE_UPLOAD_URL:
                    return _FakeResp(
                        200,
                        {},
                        headers={"Location": "https://upload.example.com/session/123"},
                    )
                raise AssertionError(f"Unexpected POST url: {url}")

            def put(self, url, content=b"", headers=None):
                chunk_ranges.append(headers["Content-Range"])
                uploaded_bytes.extend(content)
                end_plus_one = len(uploaded_bytes)
                total = int(headers["Content-Range"].split("/")[-1])
                if end_plus_one < total:
                    return _FakeResp(308, {})
                return _FakeResp(
                    201,
                    {
                        "id": "drv_file_99",
                        "name": "bhajan_test.mp4",
                        "webViewLink": "https://drive.google.com/file/d/drv_file_99/view",
                    },
                )

        # Create a 1.5 MB temporary file so upload exercises multiple 1 MB chunks
        payload = b"S" * (drive_sync.RESUMABLE_CHUNK_BYTES + 512_000)
        with tempfile.NamedTemporaryFile(prefix="test_drv_", suffix=".mp4", delete=False) as tf:
            tf.write(payload)
            tmp_path = Path(tf.name)

        with patch.dict(
            os.environ,
            {"GOOGLE_CLIENT_ID": "cid", "GOOGLE_CLIENT_SECRET": "csec", "GOOGLE_DRIVE_TOKEN_SECRET": "sec"},
        ), patch("app.drive_sync.httpx.Client", _FakeHttpxClient):
            info = drive_sync.exchange_code_and_store_integration(
                self.engine,
                code="auth-code-123",
                redirect_uri="https://sanatan-facebook-automation.onrender.com/api/drive/auth/callback",
            )
            self.assertTrue(info["connected"])
            self.assertEqual(info["account_email"], "creator@example.com")

            status = drive_sync.get_drive_status(self.engine)
            self.assertTrue(status["connected"])
            self.assertTrue(status["oauth_configured"])

            record = drive_sync.upload_file_to_drive_resumable(
                self.engine,
                file_path=tmp_path,
                file_name="bhajan_test.mp4",
                mime_type="video/mp4",
                source_studio="songs",
                asset_type="audio",
                metadata={"format": "mp4"},
                cleanup_after=True,
            )

        self.assertFalse(tmp_path.exists())
        self.assertEqual(len(chunk_ranges), 2)
        self.assertEqual(chunk_ranges[0], f"bytes 0-{drive_sync.RESUMABLE_CHUNK_BYTES - 1}/{len(payload)}")
        self.assertEqual(chunk_ranges[1], f"bytes {drive_sync.RESUMABLE_CHUNK_BYTES}-{len(payload) - 1}/{len(payload)}")
        self.assertEqual(bytes(uploaded_bytes), payload)
        self.assertEqual(record["drive_file_id"], "drv_file_99")
        self.assertIn(("Sanatan AI Studio", None), created_folders)
        self.assertIn(("Songs Studio", ["folder_1"]), created_folders)

        listed = drive_sync.list_media_assets(self.engine, source_studio="songs")
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["file_name"], "bhajan_test.mp4")
        self.assertTrue(listed[0]["stream_url"].endswith("/stream"))


if __name__ == "__main__":
    unittest.main()
