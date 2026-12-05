import asyncio
import importlib.util
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from app import songs_studio

HAS_FASTAPI = importlib.util.find_spec("fastapi") is not None


def _sample_gradio_api_info() -> dict:
    """Minimal realistic /gradio_api/info structure matching ACE-Music/Ace-Step-v1.5."""
    params = [
        {
            "label": "models",
            "parameter_name": "selected_model",
            "parameter_has_default": True,
            "parameter_default": "acestep-v15-xl-turbo",
            "type": {"type": "string", "enum": ["acestep-v15-xl-turbo", "acestep-v15-turbo"]},
            "python_type": {"type": "Literal['acestep-v15-xl-turbo', 'acestep-v15-turbo']"},
            "component": "Dropdown",
        },
        {
            "label": "",
            "parameter_name": "generation_mode",
            "parameter_has_default": True,
            "parameter_default": "custom",
            "type": {"type": "string", "enum": ["simple", "custom", "cover", "repaint"]},
            "python_type": {"type": "Literal['simple', 'custom', 'cover', 'repaint']"},
            "component": "Radio",
        },
        {
            "label": "Song Description",
            "parameter_name": "simple_query_input",
            "parameter_has_default": False,
            "parameter_default": None,
            "type": {"type": "string"},
            "python_type": {"type": "str"},
            "component": "Textbox",
        },
        {
            "label": "Vocal Language (optional)",
            "parameter_name": "simple_vocal_language",
            "parameter_has_default": True,
            "parameter_default": "unknown",
            "type": {"type": "string", "enum": ["en", "hi", "sa", "unknown"]},
            "python_type": {"type": "Literal['en', 'hi', 'sa', 'unknown']"},
            "component": "Dropdown",
        },
        {
            "label": "Prompt",
            "parameter_name": "param_4",
            "parameter_has_default": False,
            "parameter_default": None,
            "type": {"type": "string"},
            "python_type": {"type": "str"},
            "component": "Textbox",
        },
        {
            "label": "Lyrics",
            "parameter_name": "param_5",
            "parameter_has_default": False,
            "parameter_default": None,
            "type": {"type": "string"},
            "python_type": {"type": "str"},
            "component": "Textbox",
        },
        {
            "label": "BPM (optional)",
            "parameter_name": "param_6",
            "parameter_has_default": True,
            "parameter_default": 0,
            "type": {"type": "number"},
            "python_type": {"type": "float"},
            "component": "Number",
        },
        {
            "label": "Vocal Language",
            "parameter_name": "param_9",
            "parameter_has_default": True,
            "parameter_default": "unknown",
            "type": {"type": "string", "enum": ["en", "hi", "sa", "unknown"]},
            "python_type": {"type": "Literal['en', 'hi', 'sa', 'unknown']"},
            "component": "Dropdown",
        },
        {
            "label": "Reference Audio (optional)",
            "parameter_name": "param_14",
            "parameter_has_default": False,
            "parameter_default": None,
            "type": {"type": "object"},
            "python_type": {"type": "filepath"},
            "component": "Audio",
        },
        {
            "label": "Audio Duration (seconds)",
            "parameter_name": "param_15",
            "parameter_has_default": True,
            "parameter_default": -1,
            "type": {"type": "number"},
            "python_type": {"type": "float"},
            "component": "Number",
        },
        {
            "label": "batch size",
            "parameter_name": "param_16",
            "parameter_has_default": True,
            "parameter_default": 2,
            "type": {"type": "number"},
            "python_type": {"type": "float"},
            "component": "Number",
        },
        {
            "label": "parameter_152",
            "parameter_name": "param_23",
            "parameter_has_default": True,
            "parameter_default": "text2music",
            "type": {"type": "string", "enum": ["text2music", "repaint", "cover"]},
            "python_type": {"type": "Literal['text2music', 'repaint', 'cover']"},
            "component": "Dropdown",
        },
        {
            "label": "Audio Format",
            "parameter_name": "param_30",
            "parameter_has_default": True,
            "parameter_default": "mp3",
            "type": {"type": "string", "enum": ["mp3", "flac"]},
            "python_type": {"type": "Literal['mp3', 'flac']"},
            "component": "Dropdown",
        },
        {
            "label": "Thinking",
            "parameter_name": "param_32",
            "parameter_has_default": True,
            "parameter_default": True,
            "type": {"type": "boolean"},
            "python_type": {"type": "bool"},
            "component": "Checkbox",
        },
    ]
    return {
        "named_endpoints": {
            "/generation_wrapper": {
                "parameters": params,
                "returns": [{"label": "Generated Music (Sample 1)", "component": "Audio"}],
            }
        }
    }


class _FakeUrlopenResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.close()
        return False


class SongsStudioUnitTests(unittest.TestCase):
    def setUp(self):
        with songs_studio._JOBS_LOCK:
            songs_studio._SONGS_JOBS.clear()

    def test_fetch_gradio_api_info_passes_hf_token_only_when_set(self):
        captured_headers = []
        payload = json.dumps(_sample_gradio_api_info()).encode("utf-8")

        def fake_urlopen(req, timeout=15.0):
            captured_headers.append((req.full_url, dict(req.header_items())))
            return _FakeUrlopenResponse(payload)

        with patch.dict(os.environ, {"HF_TOKEN": ""}, clear=False):
            with patch("app.songs_studio.urllib.request.urlopen", side_effect=fake_urlopen):
                info = songs_studio.fetch_gradio_api_info()
        self.assertIn("/generation_wrapper", info["named_endpoints"])
        self.assertEqual(captured_headers[0][0], "https://ace-music-ace-step-v1-5.hf.space/gradio_api/info")
        self.assertNotIn("Authorization", captured_headers[0][1])

        with patch.dict(os.environ, {"HF_TOKEN": "hf_secret_test"}, clear=False):
            with patch("app.songs_studio.urllib.request.urlopen", side_effect=fake_urlopen):
                songs_studio.fetch_gradio_api_info()
        self.assertEqual(captured_headers[1][1].get("Authorization"), "Bearer hf_secret_test")

    def test_build_generation_args_maps_hindi_lyrics_vocal_style_duration_and_format(self):
        info = _sample_gradio_api_info()
        hindi_lyrics = "[Mukhda]\nॐ नमः शिवाय, हर हर महादेव\n[Antara]\nकैलाश वासी भोलेनाथ"
        args, meta = songs_studio.build_generation_args(
            info,
            caption="Soulful devotional bhajan with bansuri and tabla",
            lyrics=hindi_lyrics,
            duration_seconds=240,
            language="hi",
            model="acestep-v15-turbo",
            vocal_style="Warm Indian male lead vocal",
            music_style="Traditional temple bhajan with harmonium and tabla",
            audio_format="wav",
        )

        self.assertEqual(len(args), len(info["named_endpoints"]["/generation_wrapper"]["parameters"]))
        self.assertEqual(args[0], "acestep-v15-turbo")
        self.assertEqual(args[1], "custom")
        self.assertIn("Warm Indian male lead vocal", args[4])
        self.assertIn("Traditional temple bhajan with harmonium and tabla", args[4])
        self.assertEqual(args[5], hindi_lyrics)
        self.assertEqual(args[7], "hi")
        self.assertIsNone(args[8])
        self.assertEqual(args[9], 240.0)
        self.assertEqual(args[10], 1)
        self.assertEqual(args[12], "flac")
        self.assertTrue(args[13])
        self.assertEqual(meta["audio_format"], "flac")

    def test_build_generation_args_avoids_duplicate_style_clauses(self):
        info = _sample_gradio_api_info()
        caption = (
            "Devotional song. Vocal character: Warm Indian male lead vocal. "
            "Arrangement: Indian classical devotional bhajan."
        )
        args, _ = songs_studio.build_generation_args(
            info,
            caption=caption,
            lyrics="शिव शिव शम्भू",
            duration_seconds=120,
            vocal_style="Warm Indian male lead vocal",
            music_style="Indian classical devotional bhajan",
            audio_format="mp3",
        )
        self.assertEqual(args[4].count("Warm Indian male lead vocal"), 1)
        self.assertEqual(args[4].count("Indian classical devotional bhajan"), 1)
        self.assertEqual(args[12], "mp3")

    def test_create_gradio_client_respects_hf_token_and_signature(self):
        created = []

        class LegacyClient:
            def __init__(self, src, hf_token=None, verbose=True):
                created.append(("legacy", src, hf_token, verbose))

        class ModernClient:
            def __init__(self, src, token=None, verbose=True, max_workers=40):
                created.append(("modern", src, token, verbose, max_workers))

        with patch.dict(os.environ, {"HF_TOKEN": "hf_abc123"}, clear=False):
            with patch("gradio_client.Client", LegacyClient):
                songs_studio.create_gradio_client()
            with patch("gradio_client.Client", ModernClient):
                songs_studio.create_gradio_client()

        self.assertEqual(created[0], ("legacy", "ACE-Music/Ace-Step-v1.5", "hf_abc123", False))
        self.assertEqual(created[1], ("modern", "ACE-Music/Ace-Step-v1.5", "hf_abc123", False, 4))

        created.clear()
        with patch.dict(os.environ, {"HF_TOKEN": ""}, clear=False):
            with patch("gradio_client.Client", ModernClient):
                songs_studio.create_gradio_client()
        self.assertEqual(created[0], ("modern", "ACE-Music/Ace-Step-v1.5", None, False, 4))

    def test_submit_poll_and_read_audio_lifecycle(self):
        info = _sample_gradio_api_info()

        with tempfile.TemporaryDirectory() as tmpdir:
            audio_file = Path(tmpdir) / "bhajan.flac"
            audio_file.write_bytes(b"fLaC\x00\x00\x00\x22fake-flac-stream")

            class FakeJob:
                def __init__(self):
                    self.calls = 0

                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=2)

                def done(self):
                    self.calls += 1
                    return self.calls >= 2

                def result(self, timeout=None):
                    return (str(audio_file), None, None, None, None, None, None, None, [str(audio_file)], "ok", "Done")

            submitted_calls = []

            class FakeClient:
                def __init__(self, src, **kwargs):
                    self.closed = False

                def submit(self, *args, api_name=None):
                    submitted_calls.append((api_name, args))
                    return FakeJob()

                def close(self):
                    self.closed = True

            with patch.dict(os.environ, {"HF_TOKEN": ""}, clear=False):
                with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                    with patch("gradio_client.Client", FakeClient):
                        created = songs_studio.submit_hf_song_job(
                            caption="Devotional bhajan",
                            lyrics="हर हर महादेव",
                            duration_seconds=180,
                            language="hi",
                            model="acestep-v15-xl-turbo",
                            vocal_style="Group devotional chorus",
                            music_style="Traditional temple bhajan with harmonium and tabla",
                            audio_format="wav",
                        )

            job_id = created["job_id"]
            self.assertEqual(created["status"], "queued")
            self.assertEqual(created["queue_position"], 2)
            self.assertEqual(submitted_calls[0][0], "/generation_wrapper")

            queued = songs_studio.poll_hf_song_job(job_id)
            self.assertEqual(queued["status"], "queued")
            self.assertEqual(queued["queue_position"], 2)

            succeeded = songs_studio.poll_hf_song_job(job_id)
            self.assertEqual(succeeded["status"], "succeeded")
            self.assertEqual(succeeded["audio_url"], f"/api/songs/audio?job_id={job_id}")

            audio_payload = songs_studio.read_hf_song_audio(job_id)
            self.assertIsNotNone(audio_payload)
            audio_bytes, media_type = audio_payload
            self.assertEqual(media_type, "audio/flac")
            self.assertTrue(audio_bytes.startswith(b"fLaC"))


@unittest.skipUnless(HAS_FASTAPI, "FastAPI/Pydantic dependencies are required for route integration tests")
class SongsStudioFastAPITests(unittest.TestCase):
    def test_status_uses_hf_space_by_default_and_respects_acestep_override(self):
        from app.main import songs_provider_status

        with patch.dict(os.environ, {"ACESTEP_API_BASE_URL": ""}, clear=False):
            with patch(
                "app.main.get_hf_songs_status",
                return_value={
                    "configured": True,
                    "reachable": True,
                    "provider": songs_studio.HF_PROVIDER_NAME,
                    "models": ["acestep-v15-xl-turbo", "acestep-v15-turbo"],
                    "default_model": "acestep-v15-xl-turbo",
                    "message": "ok",
                },
            ) as hf_mock:
                result = asyncio.run(songs_provider_status())
                hf_mock.assert_called_once()
                self.assertTrue(result["reachable"])
                self.assertEqual(result["default_model"], "acestep-v15-xl-turbo")

        with patch.dict(os.environ, {"ACESTEP_API_BASE_URL": "https://custom-acestep.example.com"}, clear=False):
            class FakeResp:
                def __init__(self, data):
                    self._data = data

                def raise_for_status(self):
                    return None

                def json(self):
                    return self._data

            class FakeAsyncClient:
                def __init__(self, **kwargs):
                    pass

                async def __aenter__(self):
                    return self

                async def __aexit__(self, exc_type, exc, tb):
                    return False

                async def get(self, url, headers=None):
                    if url.endswith("/health"):
                        return FakeResp({"data": {"status": "ok"}})
                    return FakeResp({"data": {"models": ["acestep-v15-turbo"], "default_model": "acestep-v15-turbo"}})

            with patch("app.main.httpx.AsyncClient", FakeAsyncClient):
                override_result = asyncio.run(songs_provider_status())
                self.assertTrue(override_result["reachable"])
                self.assertEqual(override_result["provider"], "ACE-Step 1.5")
                self.assertEqual(override_result["models"], ["acestep-v15-turbo"])
