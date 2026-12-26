import asyncio
import importlib.util
import io
import json
import os
import struct
import sys
import tempfile
import time
import unittest
import wave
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
    init_params = [
        {
            "label": "Checkpoint File",
            "parameter_name": "param_0",
            "parameter_has_default": False,
            "parameter_default": None,
            "type": {"type": "string", "enum": ["/app/data/checkpoints"]},
            "python_type": {"type": "Literal['/app/data/checkpoints']"},
            "component": "Dropdown",
            "example_input": "/app/data/checkpoints",
        },
        {
            "label": "Main Model Path",
            "parameter_name": "param_1",
            "parameter_has_default": True,
            "parameter_default": "acestep-v15-xl-turbo",
            "type": {"type": "string", "enum": ["acestep-v15-xl-turbo"]},
            "python_type": {"type": "Literal['acestep-v15-xl-turbo']"},
            "component": "Dropdown",
        },
        {
            "label": "Device",
            "parameter_name": "param_2",
            "parameter_has_default": True,
            "parameter_default": "auto",
            "type": {"type": "string", "enum": ["auto", "cuda", "cpu"]},
            "python_type": {"type": "Literal['auto', 'cuda', 'cpu']"},
            "component": "Dropdown",
        },
        {
            "label": "Initialize 5Hz LM",
            "parameter_name": "param_3",
            "parameter_has_default": True,
            "parameter_default": True,
            "type": {"type": "boolean"},
            "python_type": {"type": "bool"},
            "component": "Checkbox",
        },
        {
            "label": "5Hz LM Model Path",
            "parameter_name": "param_4",
            "parameter_has_default": True,
            "parameter_default": "acestep-5Hz-lm-1.7B",
            "type": {"type": "string", "enum": []},
            "python_type": {"type": "Literal[]"},
            "component": "Dropdown",
        },
        {
            "label": "5Hz LM Backend",
            "parameter_name": "param_5",
            "parameter_has_default": True,
            "parameter_default": "pt",
            "type": {"type": "string", "enum": ["vllm", "pt"]},
            "python_type": {"type": "Literal['vllm', 'pt']"},
            "component": "Dropdown",
        },
        {
            "label": "Use Flash Attention",
            "parameter_name": "param_6",
            "parameter_has_default": True,
            "parameter_default": False,
            "type": {"type": "boolean"},
            "python_type": {"type": "bool"},
            "component": "Checkbox",
        },
    ]
    return {
        "named_endpoints": {
            "/lambda_1": {
                "parameters": init_params,
                "returns": [{"label": "Status", "component": "Textbox"}],
            },
            "/generation_wrapper": {
                "parameters": params,
                "returns": [{"label": "Generated Music (Sample 1)", "component": "Audio"}],
            },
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
        with songs_studio._TOKEN_STATS_LOCK:
            songs_studio._TOKEN_STATS.clear()
        with songs_studio._SONG_CACHE_LOCK:
            songs_studio._SONG_CACHE.clear()

        self._cache_tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self._cache_tmpdir.cleanup)
        self._cache_env_patch = patch.dict(os.environ, {"SONGS_CACHE_DIR": self._cache_tmpdir.name}, clear=False)
        self._cache_env_patch.start()
        self.addCleanup(self._cache_env_patch.stop)

        self._guide_patch = patch("app.songs_studio.synthesize_hindi_vocal_guide", return_value=None)
        self._guide_patch.start()
        self._guide_patch_active = True
        self.addCleanup(self._stop_guide_patch)

        self._sep_patch = patch("app.songs_studio._separate_vocals_via_hf_spaces", return_value=(None, False))
        self._sep_patch.start()
        self._sep_patch_active = True
        self.addCleanup(self._stop_sep_patch)

        self._seed_vc_patch = patch("app.songs_studio.apply_seed_vc_voice_conversion", return_value=None)
        self._seed_vc_patch.start()
        self._seed_vc_patch_active = True
        self.addCleanup(self._stop_seed_vc_patch)

        self._native_vocal_patch = patch("app.songs_studio.synthesize_hindi_lead_vocal_track", return_value=None)
        self._native_vocal_patch.start()
        self._native_vocal_patch_active = True
        self.addCleanup(self._stop_native_vocal_patch)

    def _stop_guide_patch(self):
        if getattr(self, "_guide_patch_active", False):
            self._guide_patch.stop()
            self._guide_patch_active = False

    def _stop_sep_patch(self):
        if getattr(self, "_sep_patch_active", False):
            self._sep_patch.stop()
            self._sep_patch_active = False

    def _stop_seed_vc_patch(self):
        if getattr(self, "_seed_vc_patch_active", False):
            self._seed_vc_patch.stop()
            self._seed_vc_patch_active = False

    def _stop_native_vocal_patch(self):
        if getattr(self, "_native_vocal_patch_active", False):
            self._native_vocal_patch.stop()
            self._native_vocal_patch_active = False

    def test_fetch_gradio_api_info_passes_hf_token_only_when_set(self):
        captured_headers = []
        payload = json.dumps(_sample_gradio_api_info()).encode("utf-8")

        def fake_urlopen(req, timeout=15.0):
            captured_headers.append((req.full_url, dict(req.header_items())))
            return _FakeUrlopenResponse(payload)

        with patch.dict(os.environ, {"HF_TOKEN": "", "ACESTEP_SPACE_ID": "", "HF_SONGS_SPACE": ""}, clear=False):
            with patch("app.songs_studio.urllib.request.urlopen", side_effect=fake_urlopen):
                info = songs_studio.fetch_gradio_api_info()
        self.assertIn("/generation_wrapper", info["named_endpoints"])
        self.assertEqual(captured_headers[0][0], "https://reubencf-kiku-ace-step-15.hf.space/gradio_api/info")
        self.assertNotIn("Authorization", captured_headers[0][1])

        with patch.dict(os.environ, {"HF_TOKEN": "hf_secret_test", "ACESTEP_SPACE_ID": "Kansasfan/Ace-Step-v1.5"}, clear=False):
            with patch("app.songs_studio.urllib.request.urlopen", side_effect=fake_urlopen):
                songs_studio.fetch_gradio_api_info()
        self.assertEqual(captured_headers[1][0], "https://kansasfan-ace-step-v1-5.hf.space/gradio_api/info")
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
        self.assertIn(songs_studio.VOCAL_MODE_RULES["male"]["positive"], args[4])
        self.assertIn("Warm Indian male lead vocal", args[4])
        self.assertIn("Traditional temple bhajan with harmonium and tabla", args[4])
        self.assertEqual(args[5], "[intro]\n\n[verse - male]\nom namah shivaay, har har mahaadev\n[Antara]\nkailaash vaasee bholenaath")
        self.assertEqual(args[7], "hi")
        self.assertIsNone(args[8])
        self.assertEqual(args[9], 240.0)
        self.assertEqual(args[10], 1)
        self.assertEqual(args[12], "flac")
        self.assertTrue(args[13])
        self.assertEqual(meta["audio_format"], "flac")
        self.assertFalse(meta["native_hindi"])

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

        with patch.dict(os.environ, {"HF_TOKEN": "hf_abc123", "ACESTEP_SPACE_ID": "", "HF_SONGS_SPACE": ""}, clear=False):
            with patch("gradio_client.Client", LegacyClient):
                songs_studio.create_gradio_client()
            with patch("gradio_client.Client", ModernClient):
                songs_studio.create_gradio_client()

        self.assertEqual(created[0], ("legacy", "Reubencf/Kiku-ACE-Step-15", "hf_abc123", False))
        self.assertEqual(created[1], ("modern", "Reubencf/Kiku-ACE-Step-15", "hf_abc123", False, 4))

        created.clear()
        with patch.dict(os.environ, {"HF_TOKEN": "", "ACESTEP_SPACE_ID": "", "HF_SONGS_SPACE": ""}, clear=False):
            with patch("gradio_client.Client", ModernClient):
                songs_studio.create_gradio_client()
        self.assertEqual(created[0], ("modern", "Reubencf/Kiku-ACE-Step-15", None, False, 4))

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

                def predict(self, *args, api_name=None):
                    submitted_calls.append(("predict", api_name, args))
                    return ("✅ Model initialized",)

                def submit(self, *args, api_name=None):
                    submitted_calls.append(("submit", api_name, args))
                    return FakeJob()

                def close(self):
                    self.closed = True

            with patch.dict(os.environ, {"HF_TOKEN": ""}, clear=False):
                with patch("app.songs_studio.is_space_already_initialized", return_value=False):
                    with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                        with patch("gradio_client.Client", FakeClient):
                            created = songs_studio.submit_hf_song_job(
                                caption="Devotional bhajan",
                                lyrics="हर हर महादेव",
                                duration_seconds=60,
                                language="hi",
                                model="acestep-v15-xl-turbo",
                                vocal_style="Group devotional chorus",
                                music_style="Traditional temple bhajan with harmonium and tabla",
                                audio_format="wav",
                            )

            job_id = created["job_id"]
            self.assertEqual(created["status"], "queued")
            self.assertEqual(created["queue_position"], 2)
            self.assertEqual(submitted_calls[0][:2], ("predict", "/lambda_1"))
            self.assertEqual(submitted_calls[1][:2], ("submit", "/generation_wrapper"))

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

    def test_parse_init_schema_and_build_init_args_handles_empty_lm_choices(self):
        info = _sample_gradio_api_info()
        init_schema = songs_studio.parse_init_schema(info)
        self.assertIsNotNone(init_schema)
        self.assertEqual(init_schema["api_name"], "/lambda_1")

        init_args = songs_studio.build_init_args(init_schema, model="acestep-v15-turbo")
        self.assertEqual(init_args[0], "/app/data/checkpoints")
        self.assertEqual(init_args[1], "acestep-v15-xl-turbo")
        self.assertEqual(init_args[2], "auto")
        self.assertFalse(init_args[3])
        self.assertIsNone(init_args[4])
        self.assertEqual(init_args[5], "pt")
        self.assertFalse(init_args[6])

    def test_submit_and_poll_retries_once_on_uninitialized_model_error(self):
        info = _sample_gradio_api_info()

        with tempfile.TemporaryDirectory() as tmpdir:
            audio_file = Path(tmpdir) / "bhajan.mp3"
            audio_file.write_bytes(b"ID3\x03\x00fake-mp3-stream")

            class UninitThenReadyJob:
                def __init__(self, should_fail: bool):
                    self.should_fail = should_fail

                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=1)

                def done(self):
                    return True

                def result(self, timeout=None):
                    if self.should_fail:
                        return (
                            None, None, None, None, None, None, None, None,
                            [], "",
                            "Model not fully initialized. Missing components: ['model', 'vae', 'text_tokenizer', 'text_encoder']",
                        )
                    return (str(audio_file), None, None, None, None, None, None, None, [str(audio_file)], "ok", "Done")

            calls = []

            class FakeClient:
                def __init__(self, src, **kwargs):
                    self.submit_count = 0

                def predict(self, *args, api_name=None):
                    calls.append(("predict", api_name))
                    return ("✅ Model initialized",)

                def submit(self, *args, api_name=None):
                    self.submit_count += 1
                    calls.append(("submit", api_name, self.submit_count))
                    return UninitThenReadyJob(should_fail=(self.submit_count == 1))

                def close(self):
                    pass

            with patch.dict(os.environ, {"HF_TOKEN": ""}, clear=False):
                with patch("app.songs_studio.is_space_already_initialized", return_value=False):
                    with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                        with patch("gradio_client.Client", FakeClient):
                            created = songs_studio.submit_hf_song_job(
                                caption="Devotional bhajan",
                                lyrics="ॐ नमः शिवाय",
                                duration_seconds=60,
                            )
                            first_poll = songs_studio.poll_hf_song_job(created["job_id"])
                            second_poll = songs_studio.poll_hf_song_job(created["job_id"])

            self.assertEqual(first_poll["status"], "queued")
            self.assertEqual(second_poll["status"], "succeeded")
            self.assertEqual(second_poll["audio_url"], f"/api/songs/audio?job_id={created['job_id']}")
            self.assertEqual(
                calls,
                [
                    ("predict", "/lambda_1"),
                    ("submit", "/generation_wrapper", 1),
                    ("predict", "/lambda_1"),
                    ("submit", "/generation_wrapper", 2),
                ],
            )

    def test_uninitialized_retry_stops_after_one_retry_and_surfaces_init_error(self):
        info = _sample_gradio_api_info()

        class AlwaysUninitJob:
            def status(self):
                return SimpleNamespace(code="IN_QUEUE", rank=1)

            def done(self):
                return True

            def result(self, timeout=None):
                raise RuntimeError(
                    "Model not fully initialized. Missing components: ['model', 'vae', 'text_tokenizer', 'text_encoder']"
                )

        calls = []

        class FakeClient:
            def __init__(self, src, **kwargs):
                pass

            def predict(self, *args, api_name=None):
                calls.append(("predict", api_name))
                return ("❌ Error initializing model: 401 Client Error",)

            def submit(self, *args, api_name=None):
                calls.append(("submit", api_name))
                return AlwaysUninitJob()

            def close(self):
                pass

        with patch.dict(os.environ, {"HF_TOKEN": ""}, clear=False):
            with patch("app.songs_studio.is_space_already_initialized", return_value=False):
                with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                    with patch("gradio_client.Client", FakeClient):
                        created = songs_studio.submit_hf_song_job(
                            caption="Devotional bhajan",
                            lyrics="ॐ नमः शिवाय",
                            duration_seconds=60,
                            space_id="Custom/SingleSpace",
                        )
                        first_poll = songs_studio.poll_hf_song_job(created["job_id"])
                        second_poll = songs_studio.poll_hf_song_job(created["job_id"])

        self.assertEqual(first_poll["status"], "queued")
        self.assertEqual(second_poll["status"], "failed")
        self.assertIn("Model not fully initialized", second_poll["error"])
        self.assertIn("401 Client Error", second_poll["error"])
        self.assertEqual(len(calls), 4)

    def test_submit_skips_init_when_config_already_initialized(self):
        info = _sample_gradio_api_info()
        cfg = {
            "components": [
                {"id": 1, "props": {"label": "Status", "value": "✅ Model initialized successfully on cuda"}},
            ]
        }
        calls = []

        class FakeJob:
            def status(self):
                return SimpleNamespace(code="IN_QUEUE", rank=1)

            def done(self):
                return False

        class FakeClient:
            def __init__(self, src, **kwargs):
                pass

            def predict(self, *args, api_name=None):
                calls.append(("predict", api_name))
                return ("should not run",)

            def submit(self, *args, api_name=None):
                calls.append(("submit", api_name))
                return FakeJob()

            def close(self):
                pass

        def fake_urlopen(req, timeout=8.0):
            return _FakeUrlopenResponse(json.dumps(cfg).encode("utf-8"))

        with patch("app.songs_studio.urllib.request.urlopen", side_effect=fake_urlopen):
            self.assertTrue(songs_studio.is_space_already_initialized())
            with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                with patch("gradio_client.Client", FakeClient):
                    songs_studio.submit_hf_song_job(
                        caption="Devotional bhajan",
                        lyrics="ॐ नमः शिवाय",
                        duration_seconds=60,
                    )
        self.assertEqual(calls, [("submit", "/generation_wrapper")])

    def test_build_generation_args_supports_v1_call_endpoint(self):
        v1_info = {
            "named_endpoints": {
                "/__call__": {
                    "parameters": [
                        {"label": "Audio Duration", "parameter_name": "audio_duration", "parameter_has_default": True, "parameter_default": -1, "python_type": {"type": "float"}, "component": "Slider"},
                        {"label": "Tags", "parameter_name": "prompt", "parameter_has_default": True, "parameter_default": "pop", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "parameter_has_default": True, "parameter_default": "", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Infer Steps", "parameter_name": "infer_step", "parameter_has_default": True, "parameter_default": 60, "python_type": {"type": "float"}, "component": "Slider"},
                    ],
                    "returns": [{"label": "Text2Music Generated Audio 1", "component": "Audio"}],
                }
            }
        }
        args, meta = songs_studio.build_generation_args(
            v1_info,
            caption="Devotional bhajan",
            lyrics="हर हर महादेव",
            duration_seconds=90,
            vocal_style="Warm Indian male lead vocal",
            music_style="Indian classical devotional bhajan",
        )
        self.assertEqual(meta["api_name"], "/__call__")
        self.assertEqual(args[0], 90.0)
        self.assertIn("Warm Indian male lead vocal", args[1])
        self.assertEqual(args[2], "[intro]\n\n[verse - male]\nhar har mahaadev")
        self.assertEqual(args[3], 60)

    def test_build_generation_args_supports_kiku_v15_song_and_instrumental_endpoints(self):
        kiku_info = {
            "named_endpoints": {
                "/song": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "style", "parameter_has_default": False, "parameter_default": None, "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "parameter_has_default": False, "parameter_default": None, "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (-1 lets the model choose)", "parameter_name": "duration", "parameter_has_default": True, "parameter_default": -1, "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Seed", "parameter_name": "seed", "parameter_has_default": True, "parameter_default": -1, "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Tempo, key and metre (JSON, optional)", "parameter_name": "meta_json", "parameter_has_default": False, "parameter_default": None, "python_type": {"type": "str"}, "component": "Textbox"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Song", "component": "Audio"}],
                },
                "/instrumental": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "prompt", "parameter_has_default": False, "parameter_default": None, "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "parameter_has_default": False, "parameter_default": None, "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (s)", "parameter_name": "duration", "parameter_has_default": True, "parameter_default": 60, "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Steps (turbo uses 8)", "parameter_name": "steps", "parameter_has_default": True, "parameter_default": 8, "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Guidance (unused by turbo)", "parameter_name": "guidance", "parameter_has_default": True, "parameter_default": 7, "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Seed", "parameter_name": "seed", "parameter_has_default": True, "parameter_default": -1, "python_type": {"type": "float"}, "component": "Number"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Result", "component": "Audio"}],
                },
            }
        }
        song_args, song_meta = songs_studio.build_generation_args(
            kiku_info,
            caption="Devotional bhajan",
            lyrics="ॐ नमः शिवाय",
            duration_seconds=180,
            vocal_style="Warm Indian male lead vocal",
            music_style="Indian classical devotional bhajan",
        )
        self.assertEqual(song_meta["api_name"], "/song")
        self.assertIn(songs_studio.VOCAL_MODE_RULES["male"]["positive"], song_args[0])
        self.assertIn("Warm Indian male lead vocal", song_args[0])
        self.assertEqual(song_args[1], "[intro]\n\n[verse - male]\nom namah shivaay")
        self.assertEqual(song_meta["language"], "Hindi")
        self.assertEqual(song_args[2], 180.0)
        self.assertEqual(song_args[3], -1)
        self.assertEqual(song_args[4], "")

        inst_args, inst_meta = songs_studio.build_generation_args(
            kiku_info,
            caption="Peaceful temple bansuri",
            lyrics="[Instrumental]",
            duration_seconds=90,
            vocal_style="Instrumental only",
            music_style="Soft meditation with bansuri and tanpura",
        )
        self.assertEqual(inst_meta["api_name"], "/instrumental")
        self.assertEqual(inst_args[2], 90.0)
        self.assertEqual(inst_args[3], 8)

    def test_automatic_fallback_on_upstream_cuda_runtime_error(self):
        kiku_info = {
            "named_endpoints": {
                "/song": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "style", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (-1 lets the model choose)", "parameter_name": "duration", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Seed", "parameter_name": "seed", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Tempo, key and metre (JSON, optional)", "parameter_name": "meta_json", "python_type": {"type": "str"}, "component": "Textbox"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Song", "component": "Audio"}],
                }
            }
        }
        v1_info = {
            "named_endpoints": {
                "/__call__": {
                    "parameters": [
                        {"label": "Audio Duration", "parameter_name": "audio_duration", "python_type": {"type": "float"}, "component": "Slider"},
                        {"label": "Tags", "parameter_name": "prompt", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "python_type": {"type": "str"}, "component": "Textbox"},
                    ],
                    "returns": [{"label": "Text2Music Generated Audio 1", "component": "Audio"}],
                }
            }
        }

        with tempfile.TemporaryDirectory() as tmpdir:
            mp3_file = Path(tmpdir) / "fallback.mp3"
            mp3_file.write_bytes(b"ID3\x03\x00fallback-mp3-stream")

            class PrimaryFailedJob:
                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=1)

                def done(self):
                    return True

                def result(self, timeout=None):
                    raise RuntimeError("Expected all tensors to be on the same device, but got mat2 is on cpu, different from other tensors on cuda:0")

            class FallbackSucceededJob:
                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=1)

                def done(self):
                    return True

                def result(self, timeout=None):
                    return (str(mp3_file), {"task": "text2music"})

            visited_spaces = []

            class FakeClient:
                def __init__(self, src, **kwargs):
                    self.src = src
                    visited_spaces.append(src)

                def submit(self, *args, api_name=None):
                    if self.src == "Reubencf/Kiku-ACE-Step-15":
                        return PrimaryFailedJob()
                    return FallbackSucceededJob()

                def close(self):
                    pass

            def fake_info(space_id=None, hf_token=None, timeout=15.0):
                return kiku_info if space_id == "Reubencf/Kiku-ACE-Step-15" else v1_info

            with patch.dict(os.environ, {"ACESTEP_SPACE_ID": "", "ACESTEP_FALLBACK_SPACES": ""}, clear=False):
                with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                    with patch("app.songs_studio.fetch_gradio_api_info", side_effect=fake_info):
                        with patch("gradio_client.Client", FakeClient):
                            created = songs_studio.submit_hf_song_job(
                                caption="Devotional bhajan",
                                lyrics="ॐ नमः शिवाय",
                                duration_seconds=60,
                            )
                            first_poll = songs_studio.poll_hf_song_job(created["job_id"])
                            second_poll = songs_studio.poll_hf_song_job(created["job_id"])

            self.assertEqual(visited_spaces, ["Reubencf/Kiku-ACE-Step-15", "Reubencf/Kiku-ACE-Step"])
            self.assertEqual(first_poll["status"], "queued")
            self.assertEqual(second_poll["status"], "succeeded")
            self.assertEqual(second_poll["audio_url"], f"/api/songs/audio?job_id={created['job_id']}")
            audio_bytes, media_type = songs_studio.read_hf_song_audio(created["job_id"])
            self.assertEqual(media_type, "audio/mpeg")
            self.assertTrue(audio_bytes.startswith(b"ID3"))

    def test_split_lyrics_into_chunks_for_600s_hanuman_chalisa(self):
        # Songs <= 240s (ACE-Step) and <= 285s (DiffRhythm) never split regardless of line count.
        stanzas = [f"[Chaupai {i}]\nजय हनुमान ज्ञान गुन सागर {i}\nजय कपीस तिहुँ लोक उजागर {i}" for i in range(1, 21)]
        full_lyrics = "\n\n".join(stanzas)

        single_240 = songs_studio.split_lyrics_into_chunks(full_lyrics, 240, max_chunk_seconds=240)
        self.assertEqual(len(single_240), 1)
        self.assertEqual(single_240[0]["duration_seconds"], 240.0)

        single_285 = songs_studio.split_lyrics_into_chunks(full_lyrics, 285, max_chunk_seconds=285)
        self.assertEqual(len(single_285), 1)
        self.assertEqual(single_285[0]["duration_seconds"], 285.0)

        # 600s (10-minute Hanuman Chalisa) splits into 2-3 macro-sections (<= 240s each).
        long_chunks = songs_studio.split_lyrics_into_chunks(full_lyrics, 600)
        self.assertGreaterEqual(len(long_chunks), 2)
        self.assertLessEqual(len(long_chunks), 3)
        for chunk in long_chunks:
            self.assertLessEqual(chunk["duration_seconds"], 240.0)
            self.assertGreaterEqual(chunk["duration_seconds"], 180.0)
        combined = "\n".join(chunk["lyrics"] for chunk in long_chunks)
        for i in range(1, 21):
            self.assertIn(f"[Chaupai {i}]", combined)

    def test_devanagari_to_hinglish_and_hindi_timbre_conditioning(self):
        converted = songs_studio.devanagari_to_hinglish(
            "ॐ नमः शिवाय, श्रीगुरु चरन सरोज रज, ज़िंदगी के सफ़र में ज्ञान व श्रद्धा, भुजङ्गतुङ्ग स्वामी गलेऽवलम्ब्य"
        )
        self.assertNotRegex(converted, r"[\u0900-\u097F]")
        self.assertIn("om namah shivaay", converted)
        self.assertIn("shreeguru charan saroj raj", converted)
        self.assertIn("zindagee ke safar men gyaan", converted)
        self.assertIn("shraddhaa", converted)
        self.assertIn("bhujangatung", converted)
        self.assertIn("swaamee", converted)
        self.assertIn("gale'valambya", converted)

        prompt = songs_studio.compose_song_prompt(
            "Evening temple aarti",
            vocal_style="Warm Indian male lead vocal",
            music_style="Traditional temple bhajan with harmonium and tabla",
            language="hi",
            lyrics="ओम जय जगदीश हरे",
        )
        self.assertIn(songs_studio.VOCAL_MODE_RULES["male"]["positive"], prompt)

        inst_prompt = songs_studio.compose_song_prompt(
            "Serene Vrindavan bansuri meditation",
            vocal_style="Instrumental only",
            music_style="Soft meditation with bansuri and tanpura",
            language="hi",
            lyrics="[Instrumental]",
        )
        self.assertNotIn("singer", inst_prompt.lower())

    def test_negative_prompt_avoid_tags_and_locked_deterministic_seed(self):
        schema_with_negative = {
            "named_endpoints": {
                "/infer_music": {
                    "parameters": [
                        {"label": "Lyrics", "parameter_name": "lrc", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Text Prompt", "parameter_name": "text_prompt", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Negative Prompt", "parameter_name": "negative_prompt", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Language", "parameter_name": "language", "type": {"type": "string", "enum": ["English", "Hindi"]}, "component": "Dropdown"},
                        {"label": "Music_Duration", "parameter_name": "Music_Duration", "python_type": {"type": "float"}, "component": "Slider"},
                    ],
                    "returns": [{"label": "Audio Result", "component": "Audio"}],
                }
            }
        }
        args, meta = songs_studio.build_generation_args(
            schema_with_negative,
            caption="Hanuman Chalisa",
            lyrics="जय हनुमान ज्ञान गुन सागर",
            duration_seconds=285,
            language="hi",
            vocal_style="Powerful classical male vocal",
            music_style="Traditional temple bhajan with harmonium and tabla",
        )
        self.assertEqual(args[2], songs_studio.VOCAL_MODE_RULES["male"]["negative"])
        self.assertEqual(args[3], "Hindi")
        self.assertEqual(args[4], 285.0)
        self.assertEqual(meta["negative_prompt"], songs_studio.VOCAL_MODE_RULES["male"]["negative"])

        s1 = songs_studio.resolve_locked_seed(None, caption="Hanuman Chalisa", vocal_style="Male", music_style="Bhajan", language="hi")
        s2 = songs_studio.resolve_locked_seed(None, caption="Hanuman Chalisa", vocal_style="Male", music_style="Bhajan", language="hi")
        self.assertEqual(s1, s2)
        self.assertGreater(s1, 0)
        self.assertEqual(songs_studio.resolve_locked_seed(777, caption="Other"), 777)

    def test_strict_vocal_modes_male_female_duet_and_native_hindi_ref_audio(self):
        schema = _sample_gradio_api_info()
        # Add optional Negative Prompt parameter to schema for verification
        schema["named_endpoints"]["/generation_wrapper"]["parameters"].append({
            "label": "Negative Prompt",
            "parameter_name": "negative_prompt",
            "parameter_has_default": True,
            "parameter_default": "",
            "python_type": {"type": "str"},
            "component": "Textbox",
        })

        # 1. Strict male + DEFAULT_INDIAN_MALE_REF_AUDIO_URL
        with patch.dict(
            os.environ,
            {
                "DEFAULT_INDIAN_MALE_REF_AUDIO_URL": "https://cdn.example.com/male-bhajan.wav",
                "DEFAULT_INDIAN_FEMALE_REF_AUDIO_URL": "https://cdn.example.com/female-bhajan.wav",
            },
            clear=False,
        ):
            male_args, male_meta = songs_studio.build_generation_args(
                schema,
                caption="Hanuman bhajan",
                lyrics="मंगल भवन अमंगल हारी।\nद्रवहु सुदसरथ अजिर बिहारी॥",
                duration_seconds=180,
                language="hi",
                vocal_direction="male",
            )
            self.assertIn(songs_studio.VOCAL_MODE_RULES["male"]["positive"], male_args[4])
            self.assertIn(songs_studio.INDIAN_ACOUSTIC_BHAJAN_TAGS, male_args[4])
            self.assertEqual(male_args[-1], songs_studio.VOCAL_MODE_RULES["male"]["negative"])
            self.assertIn("western accent, Bollywood pop, breathy ballad, mumbling, long instrumental solo", male_args[-1])
            self.assertIsInstance(male_args[8], dict)
            self.assertEqual(male_args[8]["url"], "https://cdn.example.com/male-bhajan.wav")
            self.assertEqual(male_args[5], "[intro]\n\n[verse - male]\nmangal bhavan amangal haaree,\ndravahu sudasarath ajir bihaaree,")
            self.assertFalse(male_meta["native_hindi"])

            # 2. Strict female + DEFAULT_INDIAN_FEMALE_REF_AUDIO_URL
            female_args, _ = songs_studio.build_generation_args(
                schema,
                caption="Meera bhajan",
                lyrics="पायो जी मैंने राम रतन धन पायो।",
                duration_seconds=180,
                language="hi",
                vocal_direction="female",
            )
            self.assertIn(songs_studio.VOCAL_MODE_RULES["female"]["positive"], female_args[4])
            self.assertEqual(female_args[-1], songs_studio.VOCAL_MODE_RULES["female"]["negative"])
            self.assertEqual(female_args[8]["url"], "https://cdn.example.com/female-bhajan.wav")

            # 3. Strict duet + auto alternating section tags + custom ref_audio
            duet_args, _ = songs_studio.build_generation_args(
                schema,
                caption="Sita Ram Jugalbandi",
                lyrics="सिया राम जय जय राम\n\nपावन नाम तुम्हारा राम",
                duration_seconds=180,
                language="hi",
                vocal_direction="duet",
                ref_audio="https://cdn.example.com/custom-jugalbandi.mp3",
            )
            self.assertIn(songs_studio.VOCAL_MODE_RULES["duet"]["positive"], duet_args[4])
            self.assertEqual(duet_args[-1], songs_studio.VOCAL_MODE_RULES["duet"]["negative"])
            self.assertNotIn("duet", duet_args[-1].lower())
            self.assertNotIn("no duet", duet_args[4].lower())
            self.assertEqual(duet_args[8]["url"], "https://cdn.example.com/custom-jugalbandi.mp3")
            self.assertEqual(
                duet_args[5],
                "[intro]\n\n[verse - male]\nsiyaa raam jay jay raam\n\n[chorus - female]\npaavan naam tumhaaraa raam",
            )

            # 4. Explicit [male]/[female] tags preserved strictly in duet mode + explicit 'none' disables ref_audio
            explicit_duet_args, _ = songs_studio.build_generation_args(
                schema,
                caption="Kirtan",
                lyrics="[male]\nबोलो श्री राम\n\n[female]\nजय जय सिया राम",
                duration_seconds=180,
                language="hi",
                vocal_direction="duet",
                ref_audio="none",
            )
            self.assertIsNone(explicit_duet_args[8])
            self.assertEqual(
                explicit_duet_args[5],
                "[intro]\n\n[male]\nbolo shree raam\n\n[female]\njay jay siyaa raam",
            )

        # 5. acestep-v15 Space candidates never silently cross-fallback to DiffRhythm2
        with patch.dict(os.environ, {"ACESTEP_SPACE_ID": "", "HF_SONGS_SPACE": "", "ACESTEP_FALLBACK_SPACES": ""}, clear=False):
            cands = songs_studio.songs_space_candidates(engine="acestep-v15")
            self.assertTrue(cands)
            for c in cands:
                self.assertNotIn("diffrhythm", c.lower())

    def test_auto_duration_lyrics_fit_and_strip_descriptive_brackets(self):
        dirty_lyrics = (
            "[instrumental: slow warm bansuri and harmonium solo with temple bells for 20s]\n"
            "जय हनुमान ज्ञान गुन सागर।\n"
            "[note: sing with strong heroic devotion and slow tempo]\n"
            "जय कपीस तिहुँ लोक उजागर॥"
        )
        stripped = songs_studio.strip_descriptive_bracket_instructions(dirty_lyrics)
        self.assertNotIn("slow warm bansuri", stripped)
        self.assertNotIn("strong heroic devotion", stripped)
        self.assertIn("जय हनुमान ज्ञान गुन सागर", stripped)

        prepared = songs_studio.prepare_bhajan_lyrics(dirty_lyrics, vocal_mode="male")
        self.assertTrue(prepared.startswith("[intro]\n\n[verse - male]\n"))
        self.assertNotIn("slow warm bansuri", prepared)

        # Short lyrics clamp to 45s minimum; 10 lines -> 87s; 0/'auto'/None all compute dynamically.
        self.assertEqual(songs_studio.resolve_target_duration_seconds("auto", dirty_lyrics), 45)
        self.assertEqual(songs_studio.resolve_target_duration_seconds(0, dirty_lyrics), 45)
        self.assertEqual(songs_studio.resolve_target_duration_seconds(None, dirty_lyrics), 45)

        ten_lines = "\n".join(f"जय श्री राम {i}" for i in range(10))
        self.assertEqual(songs_studio.resolve_target_duration_seconds("auto", ten_lines), 87)
        huge_lines = "\n".join(f"जय हनुमान {i}" for i in range(200))
        self.assertEqual(songs_studio.resolve_target_duration_seconds("auto", huge_lines), 600)

    def test_edge_tts_hindi_vocal_guide_and_style_transfer_and_base64_upload(self):
        self._stop_guide_patch()
        captured_tts = []

        class FakeCommunicate:
            def __init__(self, text, voice, rate, pitch):
                captured_tts.append((voice, rate, pitch, text))

            async def stream(self):
                yield {"type": "audio", "data": b"ID3\x03\x00" + voice_marker(captured_tts[-1][0])}

        def voice_marker(v):
            return v.encode("ascii")

        fake_edge_tts = SimpleNamespace(Communicate=FakeCommunicate)
        duet_lyrics = "[intro]\n\n[male]\nराम सिया राम\n\n[female]\nसिया राम जय जय राम"

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            with patch.dict("sys.modules", {"edge_tts": fake_edge_tts}):
                with patch("app.songs_studio.importlib.util.find_spec", return_value=object()):
                    male_guide = songs_studio.synthesize_hindi_vocal_guide("जय हनुमान ज्ञान गुन सागर", vocal_mode="male", output_dir=tmp)
                    female_guide = songs_studio.synthesize_hindi_vocal_guide("पायो जी मैंने राम रतन धन पायो", vocal_mode="female", output_dir=tmp)
                    duet_guide = songs_studio.synthesize_hindi_vocal_guide(duet_lyrics, vocal_mode="duet", output_dir=tmp)

            self.assertTrue(male_guide and male_guide.is_file())
            self.assertTrue(female_guide and female_guide.is_file())
            self.assertTrue(duet_guide and duet_guide.is_file())
            self.assertEqual(captured_tts[0][:3], ("hi-IN-MadhurNeural", "-12%", "-4Hz"))
            self.assertEqual(captured_tts[1][:3], ("hi-IN-SwaraNeural", "-12%", "-4Hz"))
            self.assertEqual(captured_tts[2][:3], ("hi-IN-MadhurNeural", "-12%", "-4Hz"))
            self.assertEqual(captured_tts[3][:3], ("hi-IN-SwaraNeural", "-12%", "-4Hz"))

            # Verify guide file passes cleanly into ref_audio / audio2audio / melody_audio schema fields, and auto duration runs in submit.
            info = _sample_gradio_api_info()
            info["named_endpoints"]["/generation_wrapper"]["parameters"].extend([
                {"label": "Audio2Audio", "parameter_name": "audio2audio", "python_type": {"type": "filepath"}, "component": "Audio"},
                {"label": "Melody Audio", "parameter_name": "melody_audio", "python_type": {"type": "filepath"}, "component": "Audio"},
            ])

            class FakeJob:
                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=1)

                def done(self):
                    return False

            submitted_args = []

            class FakeClient:
                def __init__(self, src, **kwargs):
                    pass

                def submit(self, *args, api_name=None):
                    submitted_args.append(args)
                    return FakeJob()

                def close(self):
                    pass

            with patch.dict(os.environ, {"HF_TOKEN": "", "DEFAULT_INDIAN_MALE_REF_AUDIO_URL": ""}, clear=False):
                with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                    with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                        with patch("app.songs_studio.synthesize_hindi_vocal_guide", return_value=male_guide):
                            with patch("gradio_client.Client", FakeClient):
                                created = songs_studio.submit_hf_song_job(
                                    caption="Hanuman bhajan",
                                    lyrics="\n".join(f"जय हनुमान {i}" for i in range(10)),
                                    duration_seconds="auto",
                                    vocal_direction="male",
                                )

            self.assertTrue(created["vocal_guide_generated"])
            self.assertEqual(created["duration_seconds"], 87.0)
            self.assertEqual(submitted_args[0][8]["path"], str(male_guide))
            self.assertEqual(submitted_args[0][9], 87.0)
            self.assertEqual(submitted_args[0][14]["path"], str(male_guide))
            self.assertEqual(submitted_args[0][15]["path"], str(male_guide))

            # Verify base64 audio data URI materializes cleanly for custom uploaded singer file.
            import base64
            b64_uri = "data:audio/mp3;base64," + base64.b64encode(b"ID3\x03\x00custom-singer").decode("ascii")
            upload_args, _ = songs_studio.build_generation_args(
                info,
                caption="Bhajan",
                lyrics="जय श्री राम",
                duration_seconds=40,
                vocal_direction="male",
                ref_audio=b64_uri,
            )
            self.assertTrue(Path(upload_args[8]["path"]).is_file())
            Path(upload_args[8]["path"]).unlink(missing_ok=True)

    def test_hf_tokens_list_and_quota_rotation(self):
        with patch.dict(os.environ, {"HF_TOKENS": "hf_one, hf_two , hf_one", "HF_TOKEN": "hf_three"}, clear=False):
            self.assertEqual(songs_studio.hf_tokens_list(), ["hf_one", "hf_two", "hf_three"])

        info = {
            "named_endpoints": {
                "/song": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "style", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (-1 lets the model choose)", "parameter_name": "duration", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Seed", "parameter_name": "seed", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Tempo, key and metre (JSON, optional)", "parameter_name": "meta_json", "python_type": {"type": "str"}, "component": "Textbox"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Song", "component": "Audio"}],
                }
            }
        }
        seen_tokens = []

        class QuotaThenSuccessJob:
            def __init__(self, tok):
                self.tok = tok

            def status(self):
                return SimpleNamespace(code="IN_QUEUE", rank=1)

            def done(self):
                return True

            def result(self, timeout=None):
                if self.tok == "hf_tok1":
                    raise RuntimeError("You have exceeded your ZeroGPU quota")
                return ("ok", self.audio_path)

        with tempfile.TemporaryDirectory() as tmpdir:
            wav_path = Path(tmpdir) / "ok.wav"
            with wave.open(str(wav_path), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(22050)
                wf.writeframes(b"\x00\x00\x00\x00" * 1000)

            class FakeClient:
                def __init__(self, src, token=None, hf_token=None, **kwargs):
                    self.tok = token or hf_token
                    seen_tokens.append(self.tok)

                def submit(self, *args, api_name=None):
                    job = QuotaThenSuccessJob(self.tok)
                    job.audio_path = str(wav_path)
                    return job

                def close(self):
                    pass

            with patch.dict(os.environ, {"HF_TOKENS": "hf_tok1,hf_tok2", "HF_TOKEN": ""}, clear=False):
                with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                    with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                        with patch("gradio_client.Client", FakeClient):
                            out_path, used_space, _ = songs_studio._execute_single_chunk_with_failover(
                                candidates=["Reubencf/Kiku-ACE-Step-15"],
                                request_params={"caption": "Bhajan", "lyrics": "ॐ", "duration_seconds": 30, "seed": 77},
                                hf_token=None,
                                work_dir=Path(tmpdir),
                            )
            self.assertEqual(seen_tokens, ["hf_tok1", "hf_tok2"])
            self.assertEqual(used_space, "Reubencf/Kiku-ACE-Step-15")
            self.assertTrue(out_path.is_file())

    def test_multi_engine_mapping_diffrhythm_and_musicgen(self):
        dr_info = {
            "named_endpoints": {
                "/infer_music": {
                    "parameters": [
                        {"label": "Lyrics", "parameter_name": "lrc", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Audio Prompt", "parameter_name": "audio_prompt", "python_type": {"type": "filepath"}, "component": "Audio"},
                        {"label": "Text Prompt", "parameter_name": "text_prompt", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Seed", "parameter_name": "seed", "parameter_has_default": True, "parameter_default": 0, "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Randomize seed", "parameter_name": "randomize_seed", "parameter_has_default": True, "parameter_default": True, "python_type": {"type": "bool"}, "component": "Checkbox"},
                        {"label": "Output Format", "parameter_name": "file_type", "parameter_has_default": True, "parameter_default": "mp3", "type": {"type": "string", "enum": ["wav", "mp3", "ogg"]}, "python_type": {"type": "str"}, "component": "Dropdown"},
                    ],
                    "returns": [{"label": "Audio Result", "component": "Audio"}],
                }
            }
        }
        dr_args, dr_meta = songs_studio.build_generation_args(
            dr_info,
            caption="Devotional bhajan",
            lyrics="ॐ नमः शिवाय",
            duration_seconds=90,
            seed=1234,
            audio_format="mp3",
        )
        self.assertEqual(dr_meta["api_name"], "/infer_music")
        self.assertIn("[start]", dr_args[0])
        self.assertEqual(dr_args[3], 1234)
        self.assertFalse(dr_args[4])
        self.assertEqual(dr_args[5], "mp3")

        mg_info = {
            "named_endpoints": {
                "/generate_audio": {
                    "parameters": [
                        {"label": "Prompt", "parameter_name": "text_prompt", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Audio length in seconds", "parameter_name": "audio_length_in_s", "parameter_has_default": True, "parameter_default": 15, "python_type": {"type": "float"}, "component": "Slider"},
                        {"label": "Streaming interval in seconds", "parameter_name": "play_steps_in_s", "parameter_has_default": True, "parameter_default": 1.5, "python_type": {"type": "float"}, "component": "Slider"},
                        {"label": "Seed for random generations", "parameter_name": "seed", "parameter_has_default": True, "parameter_default": 5, "python_type": {"type": "float"}, "component": "Slider"},
                    ],
                    "returns": [{"label": "Generated Music", "component": "Audio"}],
                }
            }
        }
        mg_args, mg_meta = songs_studio.build_generation_args(
            mg_info,
            caption="Krishna bansuri",
            lyrics="[Instrumental]",
            duration_seconds=45,
            seed=42,
        )
        self.assertEqual(mg_meta["api_name"], "/generate_audio")
        self.assertEqual(mg_args[1], 30.0)
        self.assertEqual(mg_args[2], 1.5)
        self.assertTrue(1 <= mg_args[3] <= 10)

    def test_stitch_audio_chunks_pure_python_wave_crossfade_and_ffmpeg_path(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            chunks = []
            sample_rate = 16000
            frames_per_chunk = sample_rate * 2  # 2 seconds
            for val in (1000, -1000):
                p = tmp / f"chunk_{val}.wav"
                with wave.open(str(p), "wb") as wf:
                    wf.setnchannels(2)
                    wf.setsampwidth(2)
                    wf.setframerate(sample_rate)
                    # Include 0.25s leading & trailing silence around 2.0s audio body
                    silence = struct.pack("<hh", 0, 0) * (sample_rate // 4)
                    body = struct.pack("<hh", val, val) * frames_per_chunk
                    wf.writeframes(silence + body + silence)
                chunks.append(p)

            with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                stitched = songs_studio.stitch_audio_chunks(chunks, output_dir=tmp, target_format="wav", crossfade_seconds=0.5)
            self.assertTrue(stitched.is_file())
            with wave.open(str(stitched), "rb") as out_wf:
                self.assertEqual(out_wf.getnchannels(), 2)
                self.assertEqual(out_wf.getframerate(), sample_rate)
                # Leading/trailing silence trimmed: 2s + 2s - 0.5s overlap = 3.5s
                self.assertEqual(out_wf.getnframes(), int(sample_rate * 3.5))

            captured_cmds = []

            def fake_run(cmd, capture_output=True, text=True, timeout=240):
                captured_cmds.append(cmd)
                Path(cmd[-1]).write_bytes(b"ID3\x03\x00stitched-mp3")
                return SimpleNamespace(returncode=0, stdout="", stderr="")

            with patch("app.songs_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                with patch("app.songs_studio.subprocess.run", side_effect=fake_run):
                    mp3_out = songs_studio.stitch_audio_chunks(chunks, output_dir=tmp, target_format="mp3")
                    single_mastered = songs_studio.apply_studio_mastering(chunks[0], output_dir=tmp, target_format="mp3")
            self.assertTrue(mp3_out.is_file())
            self.assertTrue(single_mastered.is_file())
            cmd_str = " ".join(captured_cmds[0])
            self.assertIn("silenceremove=start_periods=1:start_duration=0.1:start_threshold=-45dB:stop_periods=1:stop_duration=0.2:stop_threshold=-45dB", cmd_str)
            self.assertIn("acrossfade=d=3.00:c1=tri:c2=tri", cmd_str)
            self.assertIn(songs_studio.STUDIO_MASTER_FILTER, cmd_str)
            self.assertIn(songs_studio.STUDIO_MASTER_FILTER, " ".join(captured_cmds[1]))

    def test_multichunk_job_worker_generates_consistent_seed_parts_and_stitches(self):
        kiku_info = {
            "named_endpoints": {
                "/song": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "style", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (-1 lets the model choose)", "parameter_name": "duration", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Seed", "parameter_name": "seed", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Tempo, key and metre (JSON, optional)", "parameter_name": "meta_json", "python_type": {"type": "str"}, "component": "Textbox"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Song", "component": "Audio"}],
                }
            }
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            chunk_wav = Path(tmpdir) / "part.wav"
            with wave.open(str(chunk_wav), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes(struct.pack("<hh", 500, 500) * 16000)

            submitted_seeds = []

            class FakeJob:
                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=1)

                def done(self):
                    return True

                def result(self, timeout=None):
                    return ("ok", str(chunk_wav))

            class FakeClient:
                def __init__(self, src, **kwargs):
                    pass

                def submit(self, *args, api_name=None):
                    submitted_seeds.append(args[3])
                    return FakeJob()

                def close(self):
                    pass

            lyrics = "[Chaupai 1]\nLine A\n\n[Chaupai 2]\nLine B\n\n[Chaupai 3]\nLine C"
            with patch.dict(os.environ, {"ACESTEP_SPACE_ID": "", "HF_TOKEN": ""}, clear=False):
                with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                    with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                        with patch("app.songs_studio.fetch_gradio_api_info", return_value=kiku_info):
                            with patch("gradio_client.Client", FakeClient):
                                created = songs_studio.submit_hf_song_job(
                                    caption="Hanuman Chalisa",
                                    lyrics=lyrics,
                                    duration_seconds=300,
                                    engine="acestep-v15",
                                    seed=999,
                                    audio_format="wav",
                                )
                                self.assertEqual(created["total_parts"], 2)
                                final_state = None
                                for _ in range(50):
                                    final_state = songs_studio.poll_hf_song_job(created["job_id"])
                                    if final_state["status"] in ("succeeded", "failed"):
                                        break
                                    time.sleep(0.05)

            self.assertIsNotNone(final_state)
            self.assertEqual(final_state["status"], "succeeded")
            self.assertEqual(final_state["total_parts"], 2)
            self.assertEqual(submitted_seeds, [999, 999])
            audio_bytes, media_type = songs_studio.read_hf_song_audio(created["job_id"])
            self.assertEqual(media_type, "audio/wav")
            self.assertTrue(audio_bytes.startswith(b"RIFF"))

    def test_zerogpu_runs_limit_rotates_through_all_hf_tokens_and_backup_spaces(self):
        for msg in (
            "You have exceeded your ZeroGPU runs limit",
            "RUNS LIMIT reached",
            "exceeded your zerogpu allocation",
            "ZeroGPU queue full",
            "Too Many Requests",
            "HTTP Error 429",
            "Daily quota exhausted",
        ):
            self.assertTrue(songs_studio._is_quota_or_rate_limit_error(msg), msg)
        self.assertFalse(songs_studio._is_quota_or_rate_limit_error("CUDA out of memory"))

        info = {
            "named_endpoints": {
                "/song": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "style", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (-1 lets the model choose)", "parameter_name": "duration", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Seed", "parameter_name": "seed", "python_type": {"type": "float"}, "component": "Number"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Song", "component": "Audio"}],
                }
            }
        }

        with tempfile.TemporaryDirectory() as tmpdir:
            ok_mp3 = Path(tmpdir) / "bhajan_ok.mp3"
            ok_mp3.write_bytes(b"ID3\x03\x00recovered-via-token5")
            attempts = []

            class RunsLimitOrSuccessJob:
                def __init__(self, space_id, tok):
                    self.space_id = space_id
                    self.tok = tok

                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=1)

                def done(self):
                    return True

                def result(self, timeout=None):
                    # Tokens 1..4 hit ZeroGPU runs limit asynchronously during poll; Token 5 succeeds!
                    if self.tok != "hf_secret_tok5":
                        raise RuntimeError("You have exceeded your ZeroGPU runs limit.")
                    return ("ok", str(ok_mp3))

            class FakeClient:
                def __init__(self, src, token=None, hf_token=None, **kwargs):
                    self.src = src
                    self.tok = token or hf_token

                def submit(self, *args, api_name=None):
                    attempts.append((self.src, self.tok))
                    return RunsLimitOrSuccessJob(self.src, self.tok)

                def close(self):
                    pass

            with patch.dict(
                os.environ,
                {
                    "ACESTEP_SPACE_ID": "",
                    "HF_TOKENS": "hf_secret_tok1,hf_secret_tok2,hf_secret_tok3,hf_secret_tok4,hf_secret_tok5",
                    "HF_TOKEN": "",
                },
                clear=False,
            ):
                with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                    with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                        with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                            with patch("gradio_client.Client", FakeClient):
                                created = songs_studio.submit_hf_song_job(
                                    caption="Hanuman Chalisa",
                                    lyrics="जय हनुमान ज्ञान गुन सागर",
                                    duration_seconds=120,
                                    engine="acestep-v15",
                                )
                                self.assertEqual(created["active_token"], "[Token 1/5]")
                                self.assertEqual(created["token_index"], 1)
                                self.assertEqual(created["token_count"], 5)

                                p1 = songs_studio.poll_hf_song_job(created["job_id"])
                                self.assertEqual(p1["status"], "queued")
                                self.assertIn("[Token 2/5]", p1["progress_message"])
                                self.assertEqual(p1["token_index"], 2)

                                p2 = songs_studio.poll_hf_song_job(created["job_id"])
                                self.assertEqual(p2["status"], "queued")
                                self.assertIn("[Token 3/5]", p2["progress_message"])

                                p3 = songs_studio.poll_hf_song_job(created["job_id"])
                                self.assertEqual(p3["status"], "queued")
                                self.assertIn("[Token 4/5]", p3["progress_message"])

                                p4 = songs_studio.poll_hf_song_job(created["job_id"])
                                self.assertEqual(p4["status"], "queued")
                                self.assertIn("[Token 5/5]", p4["progress_message"])

                                p5 = songs_studio.poll_hf_song_job(created["job_id"])
                                self.assertEqual(p5["status"], "succeeded")

                                tokens_status = songs_studio.get_hf_tokens_status()
                                self.assertEqual(tokens_status["token_count"], 5)
                                self.assertEqual(tokens_status["active_tokens"], 1)
                                self.assertEqual(tokens_status["mode"], "token-rotation")
                                self.assertEqual(tokens_status["tokens"][0]["status"], "cooldown")
                                self.assertEqual(tokens_status["tokens"][0]["quota_hits"], 1)
                                self.assertEqual(tokens_status["tokens"][4]["status"], "active")
                                serialized = json.dumps(tokens_status)
                                for raw_tok in ("hf_secret_tok1", "hf_secret_tok5"):
                                    self.assertNotIn(raw_tok, serialized)

            self.assertEqual(
                [tok for _, tok in attempts],
                ["hf_secret_tok1", "hf_secret_tok2", "hf_secret_tok3", "hf_secret_tok4", "hf_secret_tok5"],
            )

    def test_voice_bank_save_list_preview_delete_and_github_sync(self):
        import base64

        with tempfile.TemporaryDirectory() as tmpdir:
            bank_dir = Path(tmpdir) / "voice_presets"
            sample_wav_buf = io.BytesIO()
            with wave.open(sample_wav_buf, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(22050)
                wf.writeframes(struct.pack("<h", 400) * (22050 * 4))  # 4s WAV
            wav_b64_uri = "data:audio/wav;base64," + base64.b64encode(sample_wav_buf.getvalue()).decode("ascii")

            ffmpeg_calls = []
            github_calls = []

            def fake_ffmpeg_run(cmd, capture_output=True, text=True, timeout=120):
                ffmpeg_calls.append(cmd)
                if "-i" in cmd and len(cmd) == 3:
                    return SimpleNamespace(returncode=1, stdout="", stderr="Duration: 00:00:18.50, start: 0.000000")
                Path(cmd[-1]).write_bytes(b"ID3\x03\x00normalized-30s-mp3")
                return SimpleNamespace(returncode=0, stdout="", stderr="")

            def fake_github_urlopen(req, timeout=15.0):
                body_raw = req.data.decode("utf-8") if req.data else ""
                github_calls.append((req.get_method(), req.full_url, body_raw))
                if req.get_method() == "GET":
                    return _FakeUrlopenResponse(json.dumps({"sha": "abc123sha"}).encode("utf-8"))
                return _FakeUrlopenResponse(json.dumps({"content": {"sha": "newsha"}}).encode("utf-8"))

            with patch.dict(
                os.environ,
                {
                    "SONGS_VOICE_PRESETS_DIR": str(bank_dir),
                    "GITHUB_TOKEN": "ghp_test_secret_123",
                    "GITHUB_REPO": "owner/repo",
                    "GITHUB_BRANCH": "premium-upgrade",
                },
                clear=False,
            ):
                initial = songs_studio.list_voice_presets()
                self.assertEqual(len(initial["builtin"]), 3)
                self.assertEqual(initial["saved"], [])

                with patch("app.songs_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                    with patch("app.songs_studio.subprocess.run", side_effect=fake_ffmpeg_run):
                        with patch("app.songs_studio.urllib.request.urlopen", side_effect=fake_github_urlopen):
                            created = songs_studio.save_voice_preset(
                                name="Awadhi Kirtan Male 1",
                                category="male",
                                audio_base64=wav_b64_uri,
                                filename="awadhi.wav",
                            )

                saved_preset = created["preset"]
                preset_id = saved_preset["id"]
                self.assertTrue(preset_id.startswith("voice-awadhi-kirtan-male-1-"))
                self.assertEqual(saved_preset["category"], "male")
                self.assertEqual(saved_preset["duration_sec"], 18.5)
                self.assertTrue(saved_preset["vocal_isolated"])
                self.assertTrue(created["github_synced"])
                self.assertTrue(created["saved"][0]["vocal_isolated"])
                self.assertEqual(len(created["saved"]), 1)
                self.assertTrue(any("-t" in cmd and "30" in cmd and "44100" in cmd and "-ac" in cmd and "1" in cmd for cmd in ffmpeg_calls))
                self.assertTrue(any(songs_studio.VOCAL_ISOLATION_FFMPEG_FILTER in " ".join(cmd) for cmd in ffmpeg_calls))
                self.assertTrue(any(method == "PUT" and "presets.json" in url for method, url, _ in github_calls))

                # Preview read works
                preview_data, media_type = songs_studio.read_voice_preset_audio(preset_id)
                self.assertEqual(media_type, "audio/mpeg")
                self.assertTrue(preview_data.startswith(b"ID3"))

                # Selecting saved preset passes normalized file AND pure vocal continuation prompt
                self.assertEqual(
                    songs_studio.VOICE_CONTINUATION_PREFIX,
                    "clone the exact Indian singer vocal timbre, Hindustani pronunciation, and gayaki from the reference vocal track while generating fresh accompaniment",
                )
                acestep_info = _sample_gradio_api_info()
                acestep_args, acestep_meta = songs_studio.build_generation_args(
                    acestep_info,
                    caption="Hanuman Chalisa",
                    lyrics="जय हनुमान ज्ञान गुन सागर",
                    duration_seconds=120,
                    vocal_direction="male",
                    ref_audio=preset_id,
                )
                self.assertTrue(acestep_args[4].startswith(songs_studio.VOICE_CONTINUATION_PREFIX))
                self.assertEqual(acestep_args[8]["path"], str(bank_dir / f"{preset_id}.mp3"))
                self.assertEqual(acestep_meta["ref_audio"], str(bank_dir / f"{preset_id}.mp3"))

                dr_info = {
                    "named_endpoints": {
                        "/infer_music": {
                            "parameters": [
                                {"label": "Lyrics", "parameter_name": "lrc", "python_type": {"type": "str"}, "component": "Textbox"},
                                {"label": "Audio Prompt", "parameter_name": "audio_prompt", "python_type": {"type": "filepath"}, "component": "Audio"},
                                {"label": "Text Prompt", "parameter_name": "text_prompt", "python_type": {"type": "str"}, "component": "Textbox"},
                            ],
                            "returns": [{"label": "Audio Result", "component": "Audio"}],
                        }
                    }
                }
                dr_args, _ = songs_studio.build_generation_args(
                    dr_info,
                    caption="Bhajan",
                    lyrics="ॐ नमः शिवाय",
                    duration_seconds=120,
                    vocal_direction="male",
                    ref_audio=preset_id,
                )
                self.assertEqual(dr_args[1]["path"], str(bank_dir / f"{preset_id}.mp3"))
                self.assertTrue(dr_args[2].startswith(songs_studio.VOICE_CONTINUATION_PREFIX))

                # Invalid non-audio payload rejected cleanly
                with self.assertRaises(ValueError):
                    songs_studio.save_voice_preset(
                        name="Bad file",
                        category="male",
                        audio_base64="data:audio/mp3;base64," + base64.b64encode(b"plain-text-not-audio").decode("ascii"),
                    )

                # Built-in deletion rejected
                with self.assertRaises(ValueError):
                    songs_studio.delete_voice_preset("preset:male")

                # Delete custom preset removes file and syncs GitHub deletion
                github_calls.clear()
                with patch("app.songs_studio.urllib.request.urlopen", side_effect=fake_github_urlopen):
                    after_del = songs_studio.delete_voice_preset(preset_id)
                self.assertEqual(after_del["deleted_id"], preset_id)
                self.assertTrue(after_del["github_synced"])
                self.assertEqual(after_del["saved"], [])
                self.assertFalse((bank_dir / f"{preset_id}.mp3").exists())
                self.assertTrue(any(method == "DELETE" for method, _, _ in github_calls))

    def test_extract_clean_vocals_hf_demucs_rotation_and_ffmpeg_vocal_filter_fallback(self):
        self._stop_sep_patch()
        audio_sep_info = {
            "named_endpoints": {
                "/sound_separate": {
                    "parameters": [
                        {"label": "Audio file", "parameter_name": "media_file", "python_type": {"type": "filepath"}, "component": "File"},
                        {"label": "Stem", "parameter_name": "stem", "python_type": {"type": "list[Literal['vocal', 'background']]"}, "parameter_default": ["vocal"], "component": "CheckboxGroup"},
                    ],
                    "returns": [{"label": "Result", "component": "File"}],
                }
            }
        }
        seen_tokens = []

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            src_wav = tmp / "input_song.wav"
            with wave.open(str(src_wav), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(22050)
                wf.writeframes(struct.pack("<hh", 500, 500) * 22050)
            separated_vocal = tmp / "separated_vocal.wav"
            separated_vocal.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt ")

            class FakeSepJob:
                def __init__(self, tok):
                    self.tok = tok

                def done(self):
                    return True

                def result(self, timeout=None):
                    if self.tok == "hf_sep1":
                        raise RuntimeError("You have exceeded your ZeroGPU runs limit.")
                    return str(separated_vocal)

            class FakeClient:
                def __init__(self, src, token=None, hf_token=None, **kwargs):
                    self.tok = token or hf_token
                    seen_tokens.append(self.tok)

                def submit(self, *args, api_name=None):
                    return FakeSepJob(self.tok)

                def close(self):
                    pass

            ffmpeg_cmds = []

            def fake_ffmpeg(cmd, capture_output=True, text=True, timeout=120):
                ffmpeg_cmds.append(cmd)
                Path(cmd[-1]).write_bytes(b"ID3\x03\x00mono-vocal-mp3")
                return SimpleNamespace(returncode=0, stdout="", stderr="")

            with patch.dict(os.environ, {"HF_TOKENS": "hf_sep1,hf_sep2", "SONGS_VOCAL_SEPARATION_SPACES": "r3gm/Audio_separator"}, clear=False):
                with patch("app.songs_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                    with patch("app.songs_studio.subprocess.run", side_effect=fake_ffmpeg):
                        with patch("app.songs_studio.fetch_gradio_api_info", return_value=audio_sep_info):
                            with patch("gradio_client.Client", FakeClient):
                                out_path, isolated = songs_studio.extract_clean_vocals_only(
                                    src_wav,
                                    dest_stem_path=tmp / "voice_out",
                                )

            self.assertEqual(seen_tokens, ["hf_sep1", "hf_sep2"])
            self.assertTrue(isolated)
            self.assertTrue(out_path and out_path.is_file())
            self.assertTrue(any("-ac" in c and "1" in c and "-ar" in c and "44100" in c for c in ffmpeg_cmds))
            self.assertFalse(any(songs_studio.VOCAL_ISOLATION_FFMPEG_FILTER in " ".join(c) for c in ffmpeg_cmds))

    def test_seed_vc_conversion_runs_for_saved_preset_and_falls_back_across_spaces(self):
        self._stop_seed_vc_patch()
        kiku_song_info = {
            "named_endpoints": {
                "/song": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "style", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (-1 lets the model choose)", "parameter_name": "duration", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Seed", "parameter_name": "seed", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Tempo, key and metre (JSON, optional)", "parameter_name": "meta_json", "python_type": {"type": "str"}, "component": "Textbox"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Song", "component": "Audio"}],
                }
            }
        }
        seed_vc_info = {
            "named_endpoints": {
                "/predict_1": {
                    "parameters": [
                        {"label": "Source Audio / 源音频", "parameter_name": "source_audio_path", "python_type": {"type": "filepath"}, "component": "Audio"},
                        {"label": "Reference Audio / 参考音频", "parameter_name": "target_audio_path", "python_type": {"type": "filepath"}, "component": "Audio"},
                        {"label": "Diffusion Steps / 扩散步数", "parameter_name": "diffusion_steps", "parameter_default": 10, "python_type": {"type": "float"}, "component": "Slider"},
                        {"label": "Length Adjust / 长度调整", "parameter_name": "length_adjust", "parameter_default": 1.0, "python_type": {"type": "float"}, "component": "Slider"},
                        {"label": "Inference CFG Rate", "parameter_name": "inference_cfg_rate", "parameter_default": 0.7, "python_type": {"type": "float"}, "component": "Slider"},
                        {"label": "Use F0 conditioned model / 启用F0输入", "parameter_name": "f0_condition", "parameter_default": False, "python_type": {"type": "bool"}, "component": "Checkbox"},
                        {"label": "Auto F0 adjust / 自动F0调整", "parameter_name": "auto_f0_adjust", "parameter_default": True, "python_type": {"type": "bool"}, "component": "Checkbox"},
                        {"label": "Pitch shift / 音调变换", "parameter_name": "pitch_shift", "parameter_default": 0, "python_type": {"type": "float"}, "component": "Slider"},
                    ],
                    "returns": [{"label": "Stream Output Audio", "component": "Audio"}, {"label": "Full Output Audio", "component": "Audio"}],
                }
            }
        }

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            bank_dir = tmp / "voice_presets"
            ref_wav = tmp / "chaupai_ref.wav"
            ref_wav.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt chaupai-ref")
            raw_song = tmp / "ace_raw.wav"
            raw_song.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt raw-ace")
            stream_vc = tmp / "vc_stream.wav"
            stream_vc.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt stream-partial")
            full_vc = tmp / "vc_full.wav"
            full_vc.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt seed-vc-converted-awadhi")

            with patch.dict(os.environ, {"SONGS_VOICE_PRESETS_DIR": str(bank_dir), "GITHUB_TOKEN": ""}, clear=False):
                with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                    import base64
                    wav_uri = "data:audio/wav;base64," + base64.b64encode(ref_wav.read_bytes()).decode("ascii")
                    saved = songs_studio.save_voice_preset(name="Awadhi Chaupai Male", category="male", audio_base64=wav_uri)
                preset_id = saved["preset"]["id"]

                seed_vc_calls = []

                class FakeJob:
                    def __init__(self, space_id, tok):
                        self.space_id = space_id
                        self.tok = tok

                    def status(self):
                        return SimpleNamespace(code="COMPLETED", rank=None)

                    def done(self):
                        return True

                    def result(self, timeout=None):
                        if self.space_id == "Plachta/Seed-VC":
                            raise RuntimeError("You have exceeded your ZeroGPU runs limit.")
                        if self.space_id == "mmwmm/Seed-VC":
                            return (str(stream_vc), str(full_vc))
                        return ("ok", str(raw_song))

                class FakeClient:
                    def __init__(self, src, token=None, hf_token=None, **kwargs):
                        self.src = src
                        self.tok = token or hf_token

                    def view_api(self, return_format="dict"):
                        if "Seed-VC" in self.src:
                            return seed_vc_info
                        return kiku_song_info

                    def submit(self, *args, api_name=None):
                        if "Seed-VC" in self.src:
                            seed_vc_calls.append((self.src, api_name, args))
                        return FakeJob(self.src, self.tok)

                    def close(self):
                        pass

                with patch.dict(os.environ, {"HF_TOKENS": "hf_vc1", "SEED_VC_SPACES": "Plachta/Seed-VC,mmwmm/Seed-VC"}, clear=False):
                    with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                        with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                            with patch("app.songs_studio.fetch_gradio_api_info", return_value=kiku_song_info):
                                with patch("gradio_client.Client", FakeClient):
                                    job = songs_studio.submit_hf_song_job(
                                        caption="Ramcharitmanas Chaupai",
                                        lyrics="[Doha]\nबंदउँ गुरु पद कंज, कृपा सिंधु नर रूप हरि",
                                        duration_seconds=90,
                                        vocal_direction="male",
                                        ref_audio=preset_id,
                                        engine="acestep-v15",
                                    )
                                    polled = songs_studio.poll_hf_song_job(job["job_id"])
                                    self.assertEqual(polled["status"], "succeeded")
                                    data, media_type = songs_studio.read_hf_song_audio(job["job_id"])
                                    self.assertEqual(media_type, "audio/wav")
                                    self.assertIn(b"seed-vc-converted-awadhi", data)

                                    self.assertEqual(len(seed_vc_calls), 2)
                                    self.assertEqual(seed_vc_calls[0][0], "Plachta/Seed-VC")
                                    self.assertEqual(seed_vc_calls[1][0], "mmwmm/Seed-VC")
                                    ep_name, vc_args = seed_vc_calls[1][1], seed_vc_calls[1][2]
                                    self.assertEqual(ep_name, "/predict_1")
                                    self.assertEqual(vc_args[2], 25)
                                    self.assertIs(vc_args[5], True)  # f0_condition=True
                                    self.assertIs(vc_args[6], True)  # auto_f0_adjust=True
                                    self.assertEqual(vc_args[7], 0)

                                    # ref_audio="none" must NOT invoke Seed-VC
                                    prev_vc_count = len(seed_vc_calls)
                                    job_no_ref = songs_studio.submit_hf_song_job(
                                        caption="Ramcharitmanas Chaupai",
                                        lyrics="जय सिया राम",
                                        duration_seconds=90,
                                        vocal_direction="male",
                                        ref_audio="none",
                                        engine="acestep-v15",
                                    )
                                    polled_no_ref = songs_studio.poll_hf_song_job(job_no_ref["job_id"])
                                    self.assertEqual(polled_no_ref["status"], "succeeded")
                                    self.assertEqual(len(seed_vc_calls), prev_vc_count)

    def test_view_api_schema_inspection_binds_dynamic_src_audio_parameter(self):
        base_info = _sample_gradio_api_info()
        # Simulate live Space view_api(return_format="dict") discovering src_audio not present in cached /gradio_api/info
        dynamic_info = json.loads(json.dumps(base_info))
        dynamic_info["named_endpoints"]["/generation_wrapper"]["parameters"].append(
            {"label": "Source Audio", "parameter_name": "src_audio", "python_type": {"type": "filepath"}, "component": "Audio"}
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            out_mp3 = tmp / "dyn_out.mp3"
            out_mp3.write_bytes(b"ID3\x03\x00view-api-dynamic")
            custom_ref = tmp / "my_singer.wav"
            custom_ref.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt singer")
            captured = {}

            class FakeJob:
                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=1)

                def done(self):
                    return True

                def result(self, timeout=None):
                    return (None, None, None, None, None, None, None, None, [str(out_mp3)], "done")

            class FakeClient:
                def __init__(self, src, token=None, hf_token=None, **kwargs):
                    self.src = src

                def view_api(self, return_format="dict"):
                    captured["view_api_format"] = return_format
                    return dynamic_info

                def submit(self, *args, api_name=None):
                    captured["api_name"] = api_name
                    captured["args"] = args
                    return FakeJob()

                def close(self):
                    pass

            with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                    with patch("app.songs_studio.fetch_gradio_api_info", return_value=base_info):
                        with patch("gradio_client.Client", FakeClient):
                            created = songs_studio.submit_hf_song_job(
                                caption="Kashi Aarti",
                                lyrics="हर हर गंगे",
                                duration_seconds=90,
                                ref_audio=str(custom_ref),
                                vocal_direction="male",
                            )
                            self.assertEqual(captured.get("view_api_format"), "dict")
                            self.assertEqual(len(captured["args"]), len(dynamic_info["named_endpoints"]["/generation_wrapper"]["parameters"]))
                            src_audio_arg = captured["args"][-1]
                            self.assertIsNotNone(src_audio_arg)
                            self.assertIn(str(custom_ref), str(src_audio_arg))
                            polled = songs_studio.poll_hf_song_job(created["job_id"])
                            self.assertEqual(polled["status"], "succeeded")

    def test_bhajan_lyrics_strip_intro_archaic_hindi_and_short_pickup_male_lock(self):
        raw_doha = "[intro]\n\n[Doha]\nबंदउँ गुरु पद कंज, कृपा सिंधु नर रूप हरि।\nहृदयं पावन राम नाम॥"
        self.assertEqual(songs_studio.devanagari_to_phonetic_hindi("बंदउँ गुरु पद कंज"), "bandau guru pad kanj")
        self.assertEqual(songs_studio.devanagari_to_phonetic_hindi("राम सिया राम"), "raam siyaa raam")
        self.assertEqual(songs_studio.devanagari_to_phonetic_hindi("हृदयं"), "hridayam")

        male_prep = songs_studio.prepare_bhajan_lyrics(raw_doha, vocal_mode="male")
        self.assertTrue(male_prep.startswith("[intro]\n\n[verse - male]\nbandau guru pad kanj"))
        self.assertIn("hridayam paavan raam naam", male_prep)

        female_prep = songs_studio.prepare_bhajan_lyrics(raw_doha, vocal_mode="female")
        self.assertTrue(female_prep.startswith("[intro]\n\n[verse - female]\nbandau"))

        duet_prep = songs_studio.prepare_bhajan_lyrics("[Doha]\nबंदउँ गुरु पद कंज", vocal_mode="duet")
        self.assertTrue(duet_prep.startswith("[intro]\n\n[verse - duet]\nbandau"))

        prompt = songs_studio.compose_song_prompt(
            "Ramcharitmanas bhajan",
            vocal_direction="male",
            language="hi",
            lyrics=raw_doha,
        )
        self.assertTrue(
            prompt.startswith(
                "strictly solo deep Indian male baritone/tenor bhajan singer only, masculine chest voice, NO female vocals, NO soprano, NO duet"
            )
        )
        self.assertIn("6-8 seconds soft harmonium, tanpura drone, and gentle dholak pickup before vocals enter cleanly on beat 1", prompt)
        self.assertIn(songs_studio.HINDI_ARTICULATION_DIRECTIVE, prompt)

        info = _sample_gradio_api_info()
        _, meta = songs_studio.build_generation_args(
            info,
            caption="Ramcharitmanas bhajan",
            lyrics=raw_doha,
            duration_seconds=90,
            language="hi",
            vocal_direction="male",
        )
        for neg_tok in ("female vocals", "woman singing", "soprano", "high-pitched female voice", "duet"):
            self.assertIn(neg_tok, meta["negative_prompt"].lower())

    def test_song_cache_hits_on_identical_retry_and_caps_space_attempts_at_two(self):
        info = _sample_gradio_api_info()
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            out_mp3 = tmp / "cached_song.mp3"
            out_mp3.write_bytes(b"ID3\x03\x00cache-reuse-audio")
            client_spaces = []

            class FakeJob:
                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=1)

                def done(self):
                    return True

                def result(self, timeout=None):
                    return (None, None, None, None, None, None, None, None, [str(out_mp3)], "done")

            class FakeClient:
                def __init__(self, src, token=None, hf_token=None, **kwargs):
                    client_spaces.append(src)

                def submit(self, *args, api_name=None):
                    return FakeJob()

                def close(self):
                    pass

            with patch.dict(os.environ, {"HF_TOKENS": "hf_c1"}, clear=False):
                with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                    with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                        with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                            with patch("gradio_client.Client", FakeClient):
                                job1 = songs_studio.submit_hf_song_job(
                                    caption="Shiv Tandav",
                                    lyrics="ॐ नमः शिवाय",
                                    duration_seconds=90,
                                    vocal_direction="male",
                                )
                                p1 = songs_studio.poll_hf_song_job(job1["job_id"])
                                self.assertEqual(p1["status"], "succeeded")
                                self.assertEqual(len(client_spaces), 1)

                                # Identical retry returns immediately from local cache with zero HF calls.
                                job2 = songs_studio.submit_hf_song_job(
                                    caption="Shiv Tandav",
                                    lyrics="ॐ नमः शिवाय",
                                    duration_seconds=90,
                                    vocal_direction="male",
                                )
                                self.assertEqual(job2["status"], "succeeded")
                                self.assertTrue(job2["cached"])
                                self.assertEqual(len(client_spaces), 1)
                                data2, _ = songs_studio.read_hf_song_audio(job2["job_id"])
                                self.assertEqual(data2, b"ID3\x03\x00cache-reuse-audio")

            # Verify Space failover attempts are capped at 2 Spaces max even when 4 candidates exist.
            attempted_failover_spaces = []

            def failing_fetch(space_id=None, hf_token=None, timeout=15.0):
                attempted_failover_spaces.append(space_id)
                raise RuntimeError("Space unavailable")

            with patch.dict(os.environ, {"ACESTEP_SPACES": ""}, clear=False):
                with patch("app.songs_studio.fetch_gradio_api_info", side_effect=failing_fetch):
                    with self.assertRaises(RuntimeError):
                        songs_studio._submit_on_candidate_list(
                            ["owner/s1", "owner/s2", "owner/s3", "owner/s4"],
                            request_params={
                                "caption": "Test",
                                "lyrics": "ॐ नमः शिवाय",
                                "duration_seconds": 60,
                            },
                            hf_token="hf_c1",
                        )
            self.assertEqual(attempted_failover_spaces, ["owner/s1", "owner/s2"])

    def test_acestep_spaces_and_seedvc_spaces_env_pool_routing(self):
        with patch.dict(
            os.environ,
            {
                "ACESTEP_SPACES": "me/ace-1, me/ace-2, me/ace-3",
                "ACESTEP_SPACE_ID": "",
                "HF_SONGS_SPACE": "",
                "SEEDVC_SPACES": "me/vc-1, me/vc-2",
                "SEED_VC_SPACES": "",
            },
            clear=False,
        ):
            ace_cands = songs_studio.songs_space_candidates(engine="acestep-v15")
            self.assertEqual(ace_cands[:3], ["me/ace-1", "me/ace-2", "me/ace-3"])
            self.assertGreaterEqual(songs_studio._effective_space_attempt_limit(ace_cands), 3)

            vc_cands = songs_studio._seed_vc_spaces()
            self.assertEqual(vc_cands[:2], ["me/vc-1", "me/vc-2"])
            self.assertIn("Plachta/Seed-VC", vc_cands)

            attempted = []

            def fail_all_three(space_id=None, hf_token=None, timeout=15.0):
                attempted.append(space_id)
                raise RuntimeError("Quota exhausted")

            with patch("app.songs_studio.fetch_gradio_api_info", side_effect=fail_all_three):
                with self.assertRaises(RuntimeError):
                    songs_studio._submit_on_candidate_list(
                        ["me/ace-1", "me/ace-2", "me/ace-3"],
                        request_params={"caption": "Bhajan", "lyrics": "जय श्री राम", "duration_seconds": 60},
                        hf_token="hf_pool1",
                    )
            self.assertEqual(attempted, ["me/ace-1", "me/ace-2", "me/ace-3"])

    def test_local_bhajan_synth_direct_and_auto_fallback_on_quota_exhaustion(self):
        captured_tts = []

        class FakeCommunicate:
            def __init__(self, text, voice, rate, pitch):
                captured_tts.append((voice, rate, pitch, text))

            async def stream(self):
                yield {"type": "audio", "data": b"ID3\x03\x00" + captured_tts[-1][0].encode("ascii")}

        fake_edge_tts = SimpleNamespace(Communicate=FakeCommunicate)
        ffmpeg_cmds = []

        def fake_ffmpeg(cmd, capture_output=True, text=True, timeout=240):
            ffmpeg_cmds.append(cmd)
            Path(cmd[-1]).write_bytes(b"ID3\x03\x00mixed-local-bhajan-mp3")
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        with tempfile.TemporaryDirectory() as tmpdir:
            # 1. Direct Unlimited Offline Bhajan Engine selection with female voice & ffmpeg mix
            with patch.dict("sys.modules", {"edge_tts": fake_edge_tts}):
                with patch("app.songs_studio.importlib.util.find_spec", return_value=object()):
                    with patch("app.songs_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                        with patch("app.songs_studio.subprocess.run", side_effect=fake_ffmpeg):
                            direct = songs_studio.submit_hf_song_job(
                                caption="Meera Bhajan",
                                lyrics="पायो जी मैंने राम रतन धन पायो",
                                duration_seconds=20,
                                vocal_direction="female",
                                engine="local-bhajan-synth",
                                audio_format="mp3",
                            )
            self.assertEqual(direct["status"], "succeeded")
            self.assertEqual(direct["engine"], "local-bhajan-synth")
            self.assertFalse(direct["fallback_used"])
            self.assertEqual(captured_tts[0][:3], ("hi-IN-SwaraNeural", "-12%", "-2Hz"))
            self.assertTrue(ffmpeg_cmds and any("amix=" in " ".join(c) for c in ffmpeg_cmds))
            mp3_bytes, media_type = songs_studio.read_hf_song_audio(direct["job_id"])
            self.assertEqual(media_type, "audio/mpeg")
            self.assertIn(b"mixed-local-bhajan-mp3", mp3_bytes)

            # 2. Pure-Python WAV devotional bed synthesis when edge_tts and ffmpeg are unavailable
            with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                with patch("app.songs_studio.importlib.util.find_spec", return_value=None):
                    bed_wav = songs_studio.generate_local_bhajan_track(
                        lyrics="ॐ नमः शिवाय",
                        caption="Shiv Stotra Bhairavi",
                        vocal_mode="male",
                        duration_seconds=12,
                        target_format="wav",
                        output_dir=Path(tmpdir),
                    )
            self.assertTrue(bed_wav.is_file())
            self.assertTrue(bed_wav.read_bytes().startswith(b"RIFF"))

            # 3. Automatic zero-limit fallback when all HF Spaces & HF_TOKENS fail with ZeroGPU runs limit during poll
            info = _sample_gradio_api_info()

            class ExhaustedJob:
                def status(self):
                    return SimpleNamespace(code="IN_QUEUE", rank=1)

                def done(self):
                    return True

                def result(self, timeout=None):
                    raise RuntimeError("You have exceeded your ZeroGPU runs limit.")

            class FakeClient:
                def __init__(self, src, token=None, hf_token=None, **kwargs):
                    pass

                def submit(self, *args, api_name=None):
                    return ExhaustedJob()

                def close(self):
                    pass

            with patch.dict(os.environ, {"HF_TOKENS": "hf_exhaust_1", "ACESTEP_SPACES": "owner/s1,owner/s2"}, clear=False):
                with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                    with patch("app.songs_studio.fetch_gradio_api_info", return_value=info):
                        with patch("gradio_client.Client", FakeClient):
                            queued = songs_studio.submit_hf_song_job(
                                caption="Hanuman Chalisa",
                                lyrics="जय हनुमान ज्ञान गुन सागर",
                                duration_seconds=20,
                                vocal_direction="male",
                                engine="acestep-v15",
                            )
                            with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                                with patch("app.songs_studio.importlib.util.find_spec", return_value=None):
                                    rescued = None
                                    for _ in range(8):
                                        rescued = songs_studio.poll_hf_song_job(queued["job_id"])
                                        if rescued["status"] in ("succeeded", "failed"):
                                            break
            self.assertEqual(rescued["status"], "succeeded")
            self.assertEqual(rescued["engine"], "local-bhajan-synth")
            self.assertTrue(rescued["fallback_used"])
            self.assertIn("Unlimited Offline Bhajan Engine", rescued["progress_message"])
            fb_bytes, fb_type = songs_studio.read_hf_song_audio(queued["job_id"])
            self.assertEqual(fb_type, "audio/wav")
            self.assertTrue(fb_bytes.startswith(b"RIFF"))

            # 4. Provider status exposes local-bhajan-synth as reachable even if all HF Spaces fail probe
            with patch.dict(os.environ, {"ACESTEP_SPACE_ID": "", "HF_SONGS_SPACE": "", "ACESTEP_SPACES": ""}, clear=False):
                with patch("app.songs_studio.importlib.util.find_spec", return_value=object()):
                    with patch("app.songs_studio._probe_single_space", return_value=(False, None, "URLError")):
                        status = songs_studio.get_hf_songs_status()
            self.assertTrue(status["reachable"])
            self.assertEqual(status["default_model"], "local-bhajan-synth")
            local_engines = [e for e in status["engines"] if e["id"] == "local-bhajan-synth"]
            self.assertEqual(len(local_engines), 1)
            self.assertTrue(local_engines[0]["reachable"])

    def test_seed_vc_isolates_dry_vocal_stem_and_remixes_with_presence_boost(self):
        self._stop_seed_vc_patch()
        self._stop_sep_patch()

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            mixed_song = tmp / "generated_mix.wav"
            mixed_song.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt mixed")
            singer_ref = tmp / "singer_ref.wav"
            singer_ref.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt ref")
            vc_vocal = tmp / "seedvc_dry_out.wav"
            vc_vocal.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt dryvc")

            ffmpeg_calls = []

            def fake_ffmpeg(cmd, capture_output=True, text=True, timeout=240):
                ffmpeg_calls.append(cmd)
                out_file = Path(cmd[-1])
                joined = " ".join(cmd)
                if "pan=mono" in joined:
                    out_file.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt dry-vocal-stem")
                elif "amix=" in joined:
                    out_file.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt remixed-presence")
                else:
                    out_file.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt side-inst-stem")
                return SimpleNamespace(returncode=0, stdout="", stderr="")

            captured_seedvc = {}

            class FakeSeedVCJob:
                def done(self):
                    return True

                def result(self, timeout=None):
                    return (str(vc_vocal), str(vc_vocal))

            class FakeClient:
                def __init__(self, src, token=None, hf_token=None, **kwargs):
                    self.src = src

                def view_api(self, return_format="dict"):
                    return {}

                def submit(self, *args, api_name=None):
                    captured_seedvc["src_arg"] = args[0]
                    captured_seedvc["api_name"] = api_name
                    return FakeSeedVCJob()

                def close(self):
                    pass

            with patch.dict(os.environ, {"HF_TOKENS": "hf_stem1", "SEEDVC_SPACES": "Plachta/Seed-VC"}, clear=False):
                with patch("app.songs_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                    with patch("app.songs_studio.subprocess.run", side_effect=fake_ffmpeg):
                        with patch("app.songs_studio.fetch_gradio_api_info", side_effect=RuntimeError("offline")):
                            with patch("gradio_client.Client", FakeClient):
                                out = songs_studio.apply_seed_vc_voice_conversion(
                                    mixed_song,
                                    target_ref_audio=str(singer_ref),
                                    output_dir=tmp,
                                )

            self.assertTrue(out and out.is_file())
            self.assertIn(b"remixed-presence", out.read_bytes())
            # Seed-VC received the isolated dry vocal stem, NOT the raw mixed track
            self.assertIn("stem-vocal-", str(captured_seedvc["src_arg"]))
            self.assertNotIn("generated_mix.wav", str(captured_seedvc["src_arg"]))
            # Verify center-channel extraction + 3kHz presence boost (+2dB vocal remix) commands ran
            all_cmds = " | ".join(" ".join(c) for c in ffmpeg_calls)
            self.assertIn("pan=mono|c0=0.5*FL+0.5*FR", all_cmds)
            self.assertIn("equalizer=f=3000:t=q:w=1.2:g=3.0,volume=2dB", all_cmds)

            # Verify HF Demucs/UVR 2-stem extraction helper selects both vocal & instrumental stems cleanly
            v_file = tmp / "song_Vocals.wav"
            i_file = tmp / "song_Instrumental.wav"
            v_file.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt v")
            i_file.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt i")
            v_stem, i_stem = songs_studio._extract_separated_stems([str(i_file), str(v_file)])
            self.assertEqual(v_stem, v_file)
            self.assertEqual(i_stem, i_file)

    def test_native_hindi_first_lead_vocal_seed_vc_and_instrumental_mix_pipeline(self):
        self._stop_native_vocal_patch()
        self._stop_seed_vc_patch()

        kiku_info = {
            "named_endpoints": {
                "/song": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "style", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (-1 lets the model choose)", "parameter_name": "duration", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Seed", "parameter_name": "seed", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Tempo, key and metre (JSON, optional)", "parameter_name": "meta_json", "python_type": {"type": "str"}, "component": "Textbox"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Song", "component": "Audio"}],
                },
                "/instrumental": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "prompt", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (s)", "parameter_name": "duration", "parameter_type": "float", "python_type": {"type": "float"}, "component": "Number"},
                        {"label": "Seed", "parameter_name": "seed", "python_type": {"type": "float"}, "component": "Number"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Result", "component": "Audio"}],
                },
            }
        }

        captured_tts = []

        class FakeCommunicate:
            def __init__(self, text, voice, rate, pitch):
                captured_tts.append((voice, rate, pitch, text))

            async def stream(self):
                yield {"type": "audio", "data": b"ID3\x03\x00" + captured_tts[-1][0].encode("ascii")}

        fake_edge_tts = SimpleNamespace(Communicate=FakeCommunicate)

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            bank_dir = tmp / "voice_presets"
            ref_wav = tmp / "chaupai_singer.wav"
            with wave.open(str(ref_wav), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes(struct.pack("<h", 400) * 16000)

            converted_vocal = tmp / "seedvc_hindi_vocal.wav"
            with wave.open(str(converted_vocal), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(44100)
                wf.writeframes(struct.pack("<h", 300) * (44100 * 14))

            ai_inst_wav = tmp / "acestep_inst.wav"
            with wave.open(str(ai_inst_wav), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(44100)
                wf.writeframes(struct.pack("<hh", 200, 200) * (44100 * 16))

            ffmpeg_calls = []

            def fake_ffmpeg(cmd, capture_output=True, text=True, timeout=240):
                ffmpeg_calls.append(cmd)
                joined = " ".join(cmd)
                if "-filters" in cmd:
                    return SimpleNamespace(returncode=0, stdout="", stderr="")
                if "-i" in cmd and len(cmd) == 3:
                    return SimpleNamespace(returncode=1, stdout="", stderr="Duration: 00:00:14.00,")
                out_file = Path(cmd[-1])
                if "concat=" in joined:
                    with wave.open(str(out_file), "wb") as wf:
                        wf.setnchannels(1)
                        wf.setsampwidth(2)
                        wf.setframerate(44100)
                        wf.writeframes(struct.pack("<h", 250) * (44100 * 14))
                elif "volume=2.5dB" in joined and "volume=-3dB" in joined:
                    out_file.write_bytes(b"ID3\x03\x00native-hindi-seedvc-mixed-mp3")
                else:
                    out_file.write_bytes(b"ID3\x03\x00generic-ffmpeg-out")
                return SimpleNamespace(returncode=0, stdout="", stderr="")

            captured_inst_calls = []
            captured_seedvc_calls = []

            class FakeJob:
                def __init__(self, space_id):
                    self.space_id = space_id

                def status(self):
                    return SimpleNamespace(code="COMPLETED", rank=None)

                def done(self):
                    return True

                def result(self, timeout=None):
                    if "Seed-VC" in self.space_id:
                        return (str(converted_vocal), str(converted_vocal))
                    return ("ok", str(ai_inst_wav))

            class FakeClient:
                def __init__(self, src, token=None, hf_token=None, **kwargs):
                    self.src = src

                def view_api(self, return_format="dict"):
                    return {} if "Seed-VC" in self.src else kiku_info

                def submit(self, *args, api_name=None):
                    if "Seed-VC" in self.src:
                        captured_seedvc_calls.append((self.src, api_name, args))
                    else:
                        captured_inst_calls.append((self.src, api_name, args))
                    return FakeJob(self.src)

                def close(self):
                    pass

            with patch.dict(os.environ, {"SONGS_VOICE_PRESETS_DIR": str(bank_dir), "GITHUB_TOKEN": ""}, clear=False):
                import base64
                with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                    wav_uri = "data:audio/wav;base64," + base64.b64encode(ref_wav.read_bytes()).decode("ascii")
                    saved = songs_studio.save_voice_preset(name="Awadhi Chaupai Male", category="male", audio_base64=wav_uri)
                preset_id = saved["preset"]["id"]

                with patch.dict("sys.modules", {"edge_tts": fake_edge_tts}):
                    with patch("app.songs_studio._melody_transfer_available", return_value=False):
                        with patch("app.songs_studio.importlib.util.find_spec", return_value=object()):
                            with patch("app.songs_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                                with patch("app.songs_studio.subprocess.run", side_effect=fake_ffmpeg):
                                    with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                                        with patch("app.songs_studio.fetch_gradio_api_info", return_value=kiku_info):
                                            with patch("gradio_client.Client", FakeClient):
                                                job = songs_studio.submit_hf_song_job(
                                                    caption="Ramcharitmanas Chaupai",
                                                    lyrics="[verse]\nबंदउँ गुरु पद कंज। कृपा सिंधु नर रूप हरि\n\n[chorus]\nराम सिया राम",
                                                    duration_seconds=12,
                                                    language="hi",
                                                    vocal_direction="male",
                                                    ref_audio=preset_id,
                                                    engine="acestep-v15",
                                                    audio_format="mp3",
                                                )
                                                self.assertTrue(job["native_hindi_pipeline"])
                                                final_state = None
                                                for _ in range(60):
                                                    final_state = songs_studio.poll_hf_song_job(job["job_id"])
                                                    if final_state["status"] in ("succeeded", "failed"):
                                                        break
                                                    time.sleep(0.05)

            self.assertEqual(final_state["status"], "succeeded")
            # 1. Pure Hindi vocals via edge-tts at -18% cadence + 6s opening offset + 120ms/300ms pauses + singing melody DSP
            self.assertEqual(len(captured_tts), 3)
            self.assertEqual(captured_tts[0][:2], ("hi-IN-MadhurNeural", "-18%"))
            self.assertIn("बंदऊँ गुरु पद कंज", captured_tts[0][3])
            self.assertIn("कृपा सिंधु नर रूप हरि", captured_tts[1][3])
            all_cmds = " | ".join(" ".join(c) for c in ffmpeg_calls)
            self.assertIn("adelay=6000|6000", all_cmds)
            self.assertIn("apad=pad_dur=0.12", all_cmds)
            self.assertIn("apad=pad_dur=0.30", all_cmds)
            self.assertIn("vibrato=f=5.5:d=0.35", all_cmds)
            self.assertIn("equalizer=f=220:t=q:w=1.2:g=2.5", all_cmds)
            self.assertIn("asetrate=44100*0.9960", all_cmds)
            self.assertIn("aecho=0.8:0.82:55|110:0.30|0.20", all_cmds)
            # 2. Seed-VC ran on synthesized dry Hindi vocal without extra stem separation
            self.assertEqual(len(captured_seedvc_calls), 1)
            self.assertEqual(captured_seedvc_calls[0][1], "/predict_1")
            self.assertIn("hindi-lead-vocal-", str(captured_seedvc_calls[0][2][0]))
            self.assertNotIn("pan=mono|c0=0.5*FL+0.5*FR", all_cmds)
            # 3. AI instrumental accompaniment requested strictly instrumental [inst] track
            self.assertEqual(len(captured_inst_calls), 1)
            inst_ep, inst_args = captured_inst_calls[0][1], captured_inst_calls[0][2]
            self.assertEqual(inst_ep, "/instrumental")
            self.assertTrue(inst_args[0].startswith(songs_studio.INSTRUMENTAL_ACCOMPANIMENT_PROMPT))
            self.assertEqual(inst_args[1], "[inst]\n[instrumental]")
            self.assertGreaterEqual(inst_args[2], 16.0)
            # 4. Final mix applied +2.5dB vocal + 3kHz boost over -3dB accompaniment, loudnorm, and outro trim (vocal_end+3.5s, 2.5s fade)
            self.assertIn("equalizer=f=3000:t=q:w=1.2:g=3.0,volume=2.5dB", all_cmds)
            self.assertIn("volume=-3dB", all_cmds)
            self.assertIn("atrim=0:17.50,afade=t=out:st=15.00:d=2.50", all_cmds)
            self.assertIn("loudnorm=I=-14:TP=-1.0:LRA=9", all_cmds)
            self.assertEqual(final_state["duration_seconds"], 17.5)
            mixed_bytes, media_type = songs_studio.read_hf_song_audio(job["job_id"])
            self.assertEqual(media_type, "audio/mpeg")
            self.assertIn(b"native-hindi-seedvc-mixed-mp3", mixed_bytes)

    def test_ai4bharat_indic_parler_skips_indicf5_verifies_silence_and_falls_back_to_edge_tts(self):
        self._stop_native_vocal_patch()
        self._stop_seed_vc_patch()

        parler_info = {
            "named_endpoints": {
                "/generate_finetuned": {
                    "parameters": [
                        {"label": "Input Text", "parameter_name": "input_text", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Description", "parameter_name": "description", "python_type": {"type": "str"}, "component": "Textbox"},
                    ],
                    "returns": [{"label": "Parler-TTS generation", "component": "Audio"}],
                }
            }
        }
        kiku_info = {
            "named_endpoints": {
                "/instrumental": {
                    "parameters": [
                        {"label": "Style", "parameter_name": "prompt", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Lyrics", "parameter_name": "lyrics", "python_type": {"type": "str"}, "component": "Textbox"},
                        {"label": "Length (s)", "parameter_name": "duration", "python_type": {"type": "float"}, "component": "Number"},
                    ],
                    "returns": [{"label": "Status", "component": "Textbox"}, {"label": "Result", "component": "Audio"}],
                }
            }
        }

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            bank_dir = tmp / "voice_presets"
            ref_wav = tmp / "awadhi_ref.wav"
            with wave.open(str(ref_wav), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes(struct.pack("<h", 350) * 16000)

            parler_wav = tmp / "parler_out.wav"
            silent_wav = tmp / "parler_silent.wav"
            vc_wav = tmp / "vc_out.wav"
            inst_wav = tmp / "inst_out.wav"
            for p, secs, amp in ((parler_wav, 8, 250), (silent_wav, 8, 0), (vc_wav, 14, 300), (inst_wav, 16, 200)):
                with wave.open(str(p), "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(44100)
                    wf.writeframes(struct.pack("<h", amp) * (44100 * secs))

            # Verify _verify_non_silent_vocal_file rejects silent & tiny files and accepts real non-silent WAV
            tiny_file = tmp / "tiny.wav"
            tiny_file.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt tiny")
            self.assertFalse(songs_studio._verify_non_silent_vocal_file(tiny_file))
            with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                self.assertFalse(songs_studio._verify_non_silent_vocal_file(silent_wav))
                self.assertTrue(songs_studio._verify_non_silent_vocal_file(parler_wav))

            ffmpeg_calls = []

            def fake_ffmpeg(cmd, capture_output=True, text=True, timeout=240):
                ffmpeg_calls.append(cmd)
                joined = " ".join(cmd)
                if "-filters" in cmd:
                    return SimpleNamespace(returncode=0, stdout="", stderr="")
                if "volumedetect" in joined:
                    src = Path(cmd[cmd.index("-i") + 1])
                    if "silent" in src.name:
                        return SimpleNamespace(returncode=0, stdout="", stderr="max_volume: -91.0 dB")
                    return SimpleNamespace(returncode=0, stdout="", stderr="max_volume: -12.4 dB")
                if "-i" in cmd and len(cmd) == 3:
                    return SimpleNamespace(returncode=1, stdout="", stderr="Duration: 00:00:14.00,")
                out_file = Path(cmd[-1])
                if "adelay=6000|6000" in joined:
                    with wave.open(str(out_file), "wb") as wf:
                        wf.setnchannels(1)
                        wf.setsampwidth(2)
                        wf.setframerate(44100)
                        wf.writeframes(struct.pack("<h", 280) * (44100 * 14))
                elif "volume=2.5dB" in joined:
                    out_file.write_bytes(b"ID3\x03\x00indic-parler-seedvc-mixed-mp3")
                else:
                    out_file.write_bytes(b"ID3\x03\x00ffmpeg-out")
                return SimpleNamespace(returncode=0, stdout="", stderr="")

            with patch.dict(
                os.environ,
                {
                    "SONGS_VOICE_PRESETS_DIR": str(bank_dir),
                    "GITHUB_TOKEN": "",
                    "HF_TOKENS": "hf_ind1",
                    "INDIC_VOICE_SPACES": "ai4bharat/IndicF5,ai4bharat/indic-parler-tts",
                },
                clear=False,
            ):
                import base64
                with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                    wav_uri = "data:audio/wav;base64," + base64.b64encode(ref_wav.read_bytes()).decode("ascii")
                    saved = songs_studio.save_voice_preset(name="Awadhi Chaupai Male", category="male", audio_base64=wav_uri)
                preset_id = saved["preset"]["id"]

                # Step 1: Indic-Parler-TTS called via view_api (NO IndicF5), then Seed-VC converts timbre + mixes
                indic_calls = []

                class StepAFakeJob:
                    def __init__(self, src):
                        self.src = src

                    def status(self):
                        return SimpleNamespace(code="COMPLETED", rank=None)

                    def done(self):
                        return True

                    def result(self, timeout=None):
                        if "indic-parler" in self.src:
                            return str(parler_wav)
                        if "Seed-VC" in self.src:
                            return (str(vc_wav), str(vc_wav))
                        return ("ok", str(inst_wav))

                class StepAFakeClient:
                    def __init__(self, src, token=None, hf_token=None, **kwargs):
                        self.src = src

                    def view_api(self, return_format="dict"):
                        indic_calls.append(("view_api", self.src, return_format))
                        if "indic-parler" in self.src:
                            return parler_info
                        if "Seed-VC" in self.src:
                            return {}
                        return kiku_info

                    def submit(self, *args, api_name=None):
                        indic_calls.append(("submit", self.src, api_name, args))
                        return StepAFakeJob(self.src)

                    def close(self):
                        pass

                with patch("app.songs_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                    with patch("app.songs_studio.subprocess.run", side_effect=fake_ffmpeg):
                        with patch("app.songs_studio.is_space_already_initialized", return_value=True):
                            with patch("app.songs_studio.fetch_gradio_api_info", return_value=kiku_info):
                                with patch("gradio_client.Client", StepAFakeClient):
                                    job_a = songs_studio.submit_hf_song_job(
                                        caption="Ramcharitmanas Chaupai",
                                        lyrics="बंदउँ गुरु पद कंज",
                                        duration_seconds=12,
                                        language="hi",
                                        vocal_direction="male",
                                        ref_audio=preset_id,
                                        engine="ai4bharat-indic",
                                    )
                                    st_a = None
                                    for _ in range(60):
                                        st_a = songs_studio.poll_hf_song_job(job_a["job_id"])
                                        if st_a["status"] in ("succeeded", "failed"):
                                            break
                                        time.sleep(0.05)

                self.assertEqual(st_a["status"], "succeeded")
                # Must NEVER call IndicF5 (which repeats reference words); must call indic-parler-tts + Seed-VC
                self.assertFalse(any("IndicF5" in c[1] for c in indic_calls))
                self.assertIn(("view_api", "ai4bharat/indic-parler-tts", "dict"), indic_calls)
                self.assertTrue(any(c[0] == "submit" and "indic-parler" in c[1] and c[2] == "/generate_finetuned" for c in indic_calls))
                self.assertTrue(any(c[0] == "submit" and "Seed-VC" in c[1] for c in indic_calls))
                self.assertTrue(any("adelay=6000|6000" in " ".join(c) for c in ffmpeg_calls))
                self.assertTrue(any("volumedetect" in " ".join(c) for c in ffmpeg_calls))
                audio_a, _ = songs_studio.read_hf_song_audio(job_a["job_id"])
                self.assertIn(b"indic-parler-seedvc-mixed-mp3", audio_a)

                # Verify _apply_devotional_singing_melody applies pitch contour, vibrato, chest EQ, and chorus layers
                ffmpeg_mel_cmds = []

                def fake_mel_ffmpeg(cmd, capture_output=True, text=True, timeout=120):
                    ffmpeg_mel_cmds.append(cmd)
                    if "-filters" in cmd:
                        return SimpleNamespace(returncode=0, stdout="", stderr="")
                    Path(cmd[-1]).write_bytes(parler_wav.read_bytes())
                    return SimpleNamespace(returncode=0, stdout="", stderr="")

                with patch("app.songs_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg-mel"):
                    with patch("app.songs_studio.subprocess.run", side_effect=fake_mel_ffmpeg):
                        mel_out = songs_studio._apply_devotional_singing_melody(
                            parler_wav,
                            output_dir=tmp,
                            is_chorus=True,
                            phrase_pitch_ratio=1.0204,
                            segment_duration_sec=3.0,
                        )
                self.assertTrue(mel_out.is_file())
                mel_joined = " | ".join(" ".join(c) for c in ffmpeg_mel_cmds)
                self.assertIn("asetrate=44100*1.0204", mel_joined)
                self.assertIn("atempo=0.84", mel_joined)
                self.assertIn("vibrato=f=5.5:d=0.35", mel_joined)
                self.assertIn("equalizer=f=220:t=q:w=1.2:g=2.5", mel_joined)
                self.assertIn("aecho=0.8:0.82:55|110:0.30|0.20", mel_joined)

                # Step 2: When indic-parler-tts outputs SILENT audio (-91dB), verify immediate fallback to edge-tts (-18% rate, 250ms pauses)
                class SilentParlerClient:
                    def __init__(self, src, token=None, hf_token=None, **kwargs):
                        self.src = src

                    def view_api(self, return_format="dict"):
                        return parler_info

                    def submit(self, *args, api_name=None):
                        return SimpleNamespace(done=lambda: True, result=lambda timeout=None: str(silent_wav))

                    def close(self):
                        pass

                edge_calls = []

                class FakeEdgeComm:
                    def __init__(self, text, voice, rate, pitch):
                        edge_calls.append((voice, rate, text))

                    async def stream(self):
                        yield {"type": "audio", "data": b"ID3\x03\x00" + b"\x11" * 5000}

                with patch("gradio_client.Client", SilentParlerClient):
                    with patch.dict("sys.modules", {"edge_tts": SimpleNamespace(Communicate=FakeEdgeComm)}):
                        with patch("app.songs_studio.importlib.util.find_spec", return_value=object()):
                            with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                                res_c = songs_studio.synthesize_hindi_lead_vocal_track(
                                    "जय हनुमान ज्ञान गुन सागर। जय कपीस तिहुँ लोक उजागर॥",
                                    vocal_mode="male",
                                    output_dir=tmp,
                                    ref_audio=str(ref_wav),
                                )
                self.assertIsNotNone(res_c)
                self.assertTrue(res_c[0].is_file())
                self.assertGreater(res_c[0].stat().st_size, 4096)
                self.assertEqual(len(edge_calls), 2)  # split cleanly on । / ॥
                self.assertEqual(edge_calls[0][:2], ("hi-IN-MadhurNeural", "-18%"))

                # Engine status exposes ai4bharat-indic in UI engine list
                with patch("app.songs_studio.importlib.util.find_spec", return_value=object()):
                    with patch("app.songs_studio._probe_single_space", return_value=(True, {"models": ["ai4bharat-indic"], "default_model": "ai4bharat-indic"}, "")):
                        with patch.dict(os.environ, {"ACESTEP_SPACE_ID": "", "HF_SONGS_SPACE": "", "ACESTEP_SPACES": ""}, clear=False):
                            status = songs_studio.get_hf_songs_status()
                ind_engines = [e for e in status["engines"] if e["id"] == "ai4bharat-indic"]
                self.assertEqual(len(ind_engines), 1)
                self.assertEqual(ind_engines[0]["label"], "Indian AI4Bharat (IndicF5 + Indic-Parler-TTS)")

    def test_requirements_txt_excludes_pyworld_and_includes_numpy_soundfile(self):
        req_path = Path(__file__).resolve().parents[1] / "requirements.txt"
        req_text = req_path.read_text(encoding="utf-8")
        for pkg in ("numpy", "soundfile"):
            self.assertIn(pkg, req_text)
        self.assertNotIn("pyworld", req_text.lower())
        self.assertNotIn("pyworld", sys.modules)

    def test_build_hindustani_raag_f0_curve_raag_scales_and_vibrato(self):
        with patch.dict(sys.modules, {"numpy": None}):
            bhupali_male = list(
                songs_studio.build_hindustani_raag_f0_curve(
                    200, vocal_mode="male", caption="Ram Chaupai Morning Bhajan", frame_period_ms=5.0
                )
            )
            yaman_female = list(
                songs_studio.build_hindustani_raag_f0_curve(
                    200, vocal_mode="female", caption="Evening Krishna Aarti in Raag Yaman", frame_period_ms=5.0
                )
            )

        self.assertEqual(len(bhupali_male), 200)
        self.assertEqual(len(yaman_female), 200)
        # Male Sa=130.81Hz (Bhupali span ~126-225 Hz); Female Sa=220Hz (Yaman span ~200-345 Hz)
        self.assertGreater(min(bhupali_male), 115.0)
        self.assertLess(max(bhupali_male), 235.0)
        self.assertGreater(min(yaman_female), 190.0)
        self.assertLess(max(yaman_female), 360.0)
        # Ensure continuous non-zero melodic movement + 5.2Hz vibrato modulation
        self.assertGreater(len(set(round(v, 2) for v in bhupali_male)), 30)
        self.assertGreater(len(set(round(v, 2) for v in yaman_female)), 30)

    def test_generate_vowel_humming_guide_and_bed_uses_vowel_lyrics_and_separates_stems(self):
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            mix_wav = work_dir / "guide_mix.wav"
            guide_stem = work_dir / "guide_vocal.wav"
            inst_stem = work_dir / "guide_inst.wav"
            for p in (mix_wav, guide_stem, inst_stem):
                p.write_bytes(b"RIFF" + b"\x00" * 6000)

            captured_reqs = []

            def fake_exec(*, candidates, request_params, hf_token, work_dir):
                captured_reqs.append(dict(request_params))
                return mix_wav, candidates[0], {"seed": 7}

            def fake_sep(path, *, work_dir, hf_timeout=25.0):
                self.assertEqual(path, mix_wav)
                return guide_stem, inst_stem, "demucs"

            with patch("app.songs_studio._execute_single_chunk_with_failover", side_effect=fake_exec):
                with patch("app.songs_studio.separate_song_vocals_and_instrumental", side_effect=fake_sep):
                    out_guide, out_inst = songs_studio.generate_vowel_humming_guide_and_bed(
                        candidates=["Sukhjitraja/ACE-Step"],
                        caption="devotional bhajan harmonium tabla",
                        vocal_style="Temple Devotional",
                        music_style="harmonium, tanpura",
                        vocal_mode="male",
                        model="acestep-v15-turbo",
                        duration_seconds=36.0,
                        seed=123,
                        hf_token=None,
                        work_dir=work_dir,
                    )

            self.assertEqual(out_guide, guide_stem)
            self.assertEqual(out_inst, inst_stem)
            self.assertEqual(len(captured_reqs), 1)
            self.assertEqual(captured_reqs[0]["lyrics"], songs_studio.VOWEL_HUMMING_GUIDE_LYRICS)
            self.assertEqual(captured_reqs[0]["language"], "en")
            self.assertIn("Aa aa aa, la la la", captured_reqs[0]["lyrics"])
            self.assertIn("Aa aa aa, ra ma na", captured_reqs[0]["lyrics"])

    def test_world_singing_pitch_transfer_and_native_hindi_pipeline_worker(self):
        import math as _math
        import types

        class _FakeArray:
            def __init__(self, data):
                self._data = [float(v) for v in data]

            def __len__(self):
                return len(self._data)

            def __iter__(self):
                return iter(self._data)

            def __getitem__(self, idx):
                if isinstance(idx, _FakeArray):
                    return _FakeArray([v for v, keep in zip(self._data, idx._data) if keep])
                if isinstance(idx, list):
                    return _FakeArray([self._data[i] for i in idx])
                if isinstance(idx, slice):
                    return _FakeArray(self._data[idx])
                return self._data[idx]

            def __gt__(self, other):
                if isinstance(other, _FakeArray):
                    return _FakeArray([1.0 if a > b else 0.0 for a, b in zip(self._data, other._data)])
                return _FakeArray([1.0 if a > float(other) else 0.0 for a in self._data])

            def __sub__(self, other):
                if isinstance(other, _FakeArray):
                    return _FakeArray([a - b for a, b in zip(self._data, other._data)])
                val = float(other)
                return _FakeArray([a - val for a in self._data])

            def __mul__(self, other):
                if isinstance(other, _FakeArray):
                    return _FakeArray([a * b for a, b in zip(self._data, other._data)])
                val = float(other)
                return _FakeArray([a * val for a in self._data])

            def __rmul__(self, other):
                return self.__mul__(other)

            def mean(self, axis=None):
                return self

            def astype(self, _dtype):
                return self

        def _fake_median(arr):
            vals = sorted(float(v) for v in arr)
            if not vals:
                return 0.0
            mid = len(vals) // 2
            return vals[mid]

        def _fake_interp(x_new, xp, fp):
            xp_list = [int(i) for i in xp]
            fp_list = [float(v) for v in fp]
            out = []
            for x in x_new:
                if x <= xp_list[0]:
                    out.append(fp_list[0])
                elif x >= xp_list[-1]:
                    out.append(fp_list[-1])
                else:
                    lo = 0
                    for k in range(len(xp_list) - 1):
                        if xp_list[k] <= x <= xp_list[k + 1]:
                            lo = k
                            break
                    x0, x1 = xp_list[lo], xp_list[lo + 1]
                    t = (x - x0) / max(1e-9, float(x1 - x0))
                    out.append(fp_list[lo] + t * (fp_list[lo + 1] - fp_list[lo]))
            return _FakeArray(out)

        def _fake_correlate(a, b, mode="full"):
            av = list(a)
            bv = list(b)
            n = len(av)
            out = [0.0] * (2 * n - 1)
            # Only lags >= 0 (indices n - 1 ..) are sliced by caller
            for lag in range(n):
                s = 0.0
                for j in range(n - lag):
                    s += av[j + lag] * bv[j]
                out[n - 1 + lag] = s
            return _FakeArray(out)

        fake_np = types.ModuleType("numpy")
        fake_np.float64 = float
        fake_np.ndarray = _FakeArray
        fake_np.asarray = lambda data, dtype=None: _FakeArray(data)
        fake_np.ascontiguousarray = lambda data, dtype=None: _FakeArray(data)
        fake_np.flatnonzero = lambda cond: [i for i, v in enumerate(cond) if v]
        fake_np.linspace = lambda a, b, n: [a + (b - a) * (i / max(1, n - 1)) for i in range(max(1, n))]
        fake_np.interp = _fake_interp
        fake_np.median = _fake_median
        fake_np.sum = lambda cond: sum(1 for v in cond if v)
        fake_np.max = lambda arr: max((abs(float(v)) for v in arr), default=0.0)
        fake_np.abs = lambda arr: _FakeArray([abs(float(v)) for v in arr])
        fake_np.mean = lambda arr: (sum(float(v) for v in arr) / max(1, len(arr)))
        fake_np.sqrt = lambda val: _math.sqrt(max(0.0, float(val)))
        fake_np.hanning = lambda m: _FakeArray([0.5 - 0.5 * _math.cos((2.0 * _math.pi * i) / max(1, m - 1)) for i in range(m)])
        fake_np.argmax = lambda arr: max(range(len(arr)), key=lambda idx: float(arr[idx]))
        fake_np.correlate = _fake_correlate
        fake_np.where = lambda cond, x, y: _FakeArray([
            float(xv) if c else (float(y) if isinstance(y, (int, float)) else float(y[i]))
            for i, (c, xv) in enumerate(zip(cond, x))
        ])

        pw_calls = {"harvest": 0, "stonemask": 0, "cheaptrick": 0, "d4c": 0, "synthesize_f0s": []}
        fake_pw = types.ModuleType("pyworld")

        def _harvest(x, fs, f0_floor=75.0, f0_ceil=600.0, frame_period=5.0):
            pw_calls["harvest"] += 1
            n_frames = max(20, int(len(x) / max(1, int(fs * (frame_period / 1000.0)))))
            t = [i * (frame_period / 1000.0) for i in range(n_frames)]
            # Include unvoiced frames (0.0) at start/end and voiced frames in middle
            f0 = [0.0 if i < 3 or i >= n_frames - 3 else 155.0 + (i % 7) * 4.0 for i in range(n_frames)]
            return _FakeArray(f0), t

        def _stonemask(x, f0, t, fs):
            pw_calls["stonemask"] += 1
            return f0

        def _cheaptrick(x, f0, t, fs):
            pw_calls["cheaptrick"] += 1
            return [[1.0] * 8 for _ in range(len(f0))]

        def _d4c(x, f0, t, fs):
            pw_calls["d4c"] += 1
            return [[0.1] * 8 for _ in range(len(f0))]

        def _synthesize(f0, sp, ap, fs, frame_period=5.0):
            pw_calls["synthesize_f0s"].append(list(f0))
            total = max(int(fs * 0.4), len(f0) * max(1, int(fs * frame_period / 1000.0)))
            return _FakeArray([0.45 * _math.sin(2.0 * _math.pi * 220.0 * (i / fs)) for i in range(total)])

        fake_pw.harvest = _harvest
        fake_pw.stonemask = _stonemask
        fake_pw.cheaptrick = _cheaptrick
        fake_pw.d4c = _d4c
        fake_pw.synthesize = _synthesize

        def _write_pcm16(path_str: str, samples, fs: int = 22050, subtype: str = "PCM_16"):
            raw = b"".join(struct.pack("<h", max(-32768, min(32767, int(float(s) * 32767.0)))) for s in samples)
            with wave.open(path_str, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(int(fs))
                wf.writeframes(raw)

        def _read_pcm16(path_str: str, dtype="float64", always_2d=True):
            with wave.open(path_str, "rb") as wf:
                fs = wf.getframerate()
                raw = wf.readframes(wf.getnframes())
            vals = [s / 32768.0 for (s,) in struct.iter_unpack("<h", raw)]
            return _FakeArray(vals), fs

        fake_sf = types.ModuleType("soundfile")
        fake_sf.read = _read_pcm16
        fake_sf.write = _write_pcm16

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            lead_wav = work_dir / "lead.wav"
            guide_wav = work_dir / "guide.wav"
            inst_wav = work_dir / "inst.wav"
            samples = [0.4 * _math.sin(2.0 * _math.pi * 196.0 * (i / 22050.0)) for i in range(11025)]
            _write_pcm16(str(lead_wav), samples, 22050)
            _write_pcm16(str(guide_wav), samples, 22050)
            _write_pcm16(str(inst_wav), samples, 22050)

            with patch.dict(sys.modules, {"numpy": fake_np, "pyworld": fake_pw, "soundfile": fake_sf}):
                # 1. Direct F0 extraction
                f0_guide = songs_studio.extract_singing_f0_contour(guide_wav)
                self.assertIsNotNone(f0_guide)
                self.assertGreater(sum(1 for v in f0_guide if v > 0.0), 10)

                # 2. Pitch transfer using extracted guide F0
                out_guided = songs_studio.apply_world_singing_pitch_transfer(
                    lead_wav,
                    guide_vocal_path=guide_wav,
                    output_dir=work_dir / "guided",
                    vocal_mode="male",
                    caption="Ram Chaupai",
                )
                self.assertTrue(out_guided.is_file())
                self.assertNotEqual(out_guided, lead_wav)
                guided_f0 = pw_calls["synthesize_f0s"][-1]
                # Unvoiced edge frames must stay 0.0; middle voiced frames follow guide contour
                self.assertEqual(guided_f0[0], 0.0)
                self.assertGreater(guided_f0[10], 100.0)

                # 3. Pitch transfer with guide_vocal_path=None falls back to Hindustani Raag F0 curve
                with patch("app.songs_studio.build_hindustani_raag_f0_curve", wraps=songs_studio.build_hindustani_raag_f0_curve) as raag_spy:
                    out_raag = songs_studio.apply_world_singing_pitch_transfer(
                        lead_wav,
                        guide_vocal_path=None,
                        output_dir=work_dir / "raag",
                        vocal_mode="female",
                        caption="Krishna Aarti Yaman",
                    )
                    self.assertTrue(out_raag.is_file())
                    self.assertEqual(raag_spy.call_count, 1)
                self.assertGreaterEqual(pw_calls["cheaptrick"], 2)
                self.assertGreaterEqual(pw_calls["d4c"], 2)

                # 4. End-to-end _run_native_hindi_pipeline_worker orchestration
                self._stop_native_vocal_patch()
                self._stop_seed_vc_patch()
                job_id = "job-native-world-test"
                with songs_studio._JOBS_LOCK:
                    songs_studio._SONGS_JOBS[job_id] = {"id": job_id, "status": "queued", "progress_message": ""}

                converted_wav = work_dir / "seedvc_vocal.wav"
                final_mp3 = work_dir / "final_bhajan.mp3"
                _write_pcm16(str(converted_wav), samples, 22050)
                final_mp3.write_bytes(b"ID3" + b"\x00" * 5000)

                mix_calls = []

                def fake_mix(v_path, i_path, *, output_dir, target_format="mp3", vocal_duration_seconds=None):
                    mix_calls.append((v_path, i_path, target_format, vocal_duration_seconds))
                    return final_mp3

                with patch("app.songs_studio._measure_audio_duration_seconds", return_value=14.2):
                    with patch("app.songs_studio.generate_vowel_humming_guide_and_bed", return_value=(guide_wav, inst_wav)) as guide_mock:
                        with patch("app.songs_studio.apply_seed_vc_voice_conversion", return_value=converted_wav) as svc_mock:
                            with patch("app.songs_studio.mix_vocal_over_instrumental", side_effect=fake_mix):
                                songs_studio._run_native_hindi_pipeline_worker(
                                    job_id,
                                    lead_vocal_path=lead_wav,
                                    lead_vocal_duration=14.2,
                                    caption="Ram Chaupai harmonium dholak",
                                    lyrics="[verse]\nबंदउँ गुरु पद कंज",
                                    music_style="harmonium, dholak",
                                    requested_duration=35.0,
                                    target_format="mp3",
                                    model="acestep-v15-turbo",
                                    seed=42,
                                    ref_audio="/tmp/awadhi_male.wav",
                                    hf_token=None,
                                    space_id="Sukhjitraja/ACE-Step",
                                    cache_key="native-world-test",
                                    engine="ai4bharat-indic",
                                    vocal_mode="male",
                                    vocal_style="Temple Bhajan",
                                )

                self.assertEqual(guide_mock.call_count, 1)
                self.assertEqual(guide_mock.call_args.kwargs["vocal_mode"], "male")
                self.assertEqual(guide_mock.call_args.kwargs["vocal_style"], "Temple Bhajan")
                self.assertEqual(svc_mock.call_count, 1)
                self.assertFalse(svc_mock.call_args.kwargs.get("isolate_stems", True))
                self.assertEqual(len(mix_calls), 1)
                self.assertEqual(mix_calls[0][0], converted_wav)
                self.assertEqual(mix_calls[0][1], inst_wav)
                self.assertEqual(mix_calls[0][3], 14.2)
                with songs_studio._JOBS_LOCK:
                    job = dict(songs_studio._SONGS_JOBS[job_id])
                self.assertEqual(job["status"], "succeeded")
                self.assertEqual(job["duration_seconds"], 17.7)
                self.assertTrue(Path(job["audio_path"]).is_file())

            # 5. Pure numpy + ffmpeg pitch-contour and melody transfer fallback WITHOUT pyworld
            ffmpeg_fallback_cmds = []

            def fake_ffmpeg_melody(cmd, **kwargs):
                ffmpeg_fallback_cmds.append(list(cmd))
                if "-filters" in cmd:
                    return SimpleNamespace(returncode=0, stdout="", stderr="")
                if "-af" in cmd and "volumedetect" in cmd:
                    return SimpleNamespace(returncode=0, stdout="", stderr="max_volume: -8.0 dB\nmean_volume: -18.0 dB")
                if cmd and cmd[-1].endswith(".wav"):
                    _write_pcm16(cmd[-1], samples, 22050)
                    return SimpleNamespace(returncode=0, stdout="", stderr="")
                return SimpleNamespace(returncode=0, stdout="", stderr="")

            with patch.dict(sys.modules, {"numpy": fake_np, "pyworld": None, "soundfile": fake_sf}):
                with patch("app.songs_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                    self.assertTrue(songs_studio._melody_transfer_available())
                    # Extract F0 purely with numpy normalized autocorrelation (~196Hz sine)
                    f0_np = songs_studio.extract_singing_f0_contour(guide_wav)
                    self.assertIsNotNone(f0_np)
                    voiced_np = [v for v in f0_np if v > 0.0]
                    self.assertGreaterEqual(len(voiced_np), 10)
                    med_hz = sorted(voiced_np)[len(voiced_np) // 2]
                    self.assertGreater(med_hz, 175.0)
                    self.assertLess(med_hz, 220.0)

                    with patch("app.songs_studio.subprocess.run", side_effect=fake_ffmpeg_melody):
                        with patch("app.songs_studio._measure_audio_duration_seconds", return_value=8.0):
                            # Guided numpy+ffmpeg melody transfer (without pyworld)
                            np_guided = songs_studio.apply_world_singing_pitch_transfer(
                                lead_wav,
                                guide_vocal_path=guide_wav,
                                output_dir=work_dir / "np_guided",
                                vocal_mode="male",
                                caption="Ram Chaupai",
                            )
                            self.assertTrue(np_guided.is_file())
                            self.assertIn("numpy-melody-vocal-", np_guided.name)

                            # Raag fallback numpy+ffmpeg melody transfer (without pyworld or guide)
                            np_raag = songs_studio.apply_world_singing_pitch_transfer(
                                lead_wav,
                                guide_vocal_path=None,
                                output_dir=work_dir / "np_raag",
                                vocal_mode="female",
                                caption="Krishna Aarti Yaman",
                            )
                            self.assertTrue(np_raag.is_file())
                            self.assertIn("numpy-melody-vocal-", np_raag.name)

            joined_fb = " | ".join(" ".join(c) for c in ffmpeg_fallback_cmds)
            self.assertIn("atrim=start=", joined_fb)
            self.assertIn("concat=n=4:v=0:a=1[pitched]", joined_fb)
            self.assertIn("atempo=0.84", joined_fb)
            self.assertIn("vibrato=f=5.5:d=0.35", joined_fb)
            self.assertIn("equalizer=f=220:t=q:w=1.2:g=2.5", joined_fb)
            self.assertIn("equalizer=f=3000:t=q:w=1.2:g=3.0", joined_fb)
            self.assertIn("aecho=0.8:0.82:55|110:0.30|0.20", joined_fb)

    def test_solo_vocalist_locked_across_sections_muted_guide_and_wide_raag_phrasing(self):
        # 1. Solo male vocalist stays hi-IN-MadhurNeural across [verse], [chorus], [bridge] even with stray female tags
        mixed_lyrics = (
            "[verse]\nबंदउँ गुरु पद कंज\n\n"
            "[chorus - female]\nराम सिया राम\n\n"
            "[bridge]\nमंगल भवन अमंगल हारी"
        )
        male_secs = songs_studio._parse_lead_vocal_sections(mixed_lyrics, vocal_mode="male")
        self.assertEqual(len(male_secs), 3)
        self.assertTrue(all(v == songs_studio.EDGE_TTS_HINDI_MALE_VOICE for v, _, _, _ in male_secs))
        self.assertTrue(male_secs[1][3])  # [chorus] flagged cleanly while staying male
        self.assertFalse(male_secs[2][3])  # [bridge] flagged cleanly as non-chorus with 0.30s stanza pause on chorus
        self.assertEqual(male_secs[1][2], 0.30)

        # Duet mode still alternates when duet IS explicitly chosen
        duet_secs = songs_studio._parse_lead_vocal_sections(mixed_lyrics, vocal_mode="duet")
        self.assertEqual([v for v, _, _, _ in duet_secs], [
            songs_studio.EDGE_TTS_HINDI_MALE_VOICE,
            songs_studio.EDGE_TTS_HINDI_FEMALE_VOICE,
            songs_studio.EDGE_TTS_HINDI_FEMALE_VOICE,
        ])

        # 2. Expressive +35c, +70c, +15c, -40c phrase intervals + portamento glide + 0.84 tail stretch + temple reverb
        self.assertEqual(songs_studio._CHAUPAI_PHRASE_PITCH_RATIOS, (1.0204, 1.0413, 1.0087, 0.9772))
        nodes = songs_studio._build_melodic_filter_nodes(
            input_pad="0:a",
            output_pad="out",
            tag_prefix="p1",
            phrase_pitch_ratio=songs_studio._CHAUPAI_PHRASE_PITCH_RATIOS[1],
            prev_pitch_ratio=songs_studio._CHAUPAI_PHRASE_PITCH_RATIOS[0],
            segment_duration_sec=2.4,
            is_chorus=False,
        )
        nodes_str = ";".join(nodes)
        self.assertIn("concat=n=3:v=0:a=1", nodes_str)
        self.assertIn("atempo=0.84", nodes_str)
        self.assertIn("vibrato=f=5.5:d=0.35", nodes_str)
        self.assertIn("aecho=0.8:0.82:55|110:0.30|0.20", nodes_str)

        # 3. Never leak raw "Aa aa aa" guide vocal via ffmpeg mid/side cancellation when Demucs/UVR is unavailable
        with tempfile.TemporaryDirectory() as tmp:
            wd = Path(tmp)
            mix_wav = wd / "guide_mix.wav"
            v_stem = wd / "guide_v.wav"
            leaky_i_stem = wd / "leaky_i.wav"
            for p in (mix_wav, v_stem, leaky_i_stem):
                p.write_bytes(b"RIFF" + b"\x00" * 5000)

            with patch("app.songs_studio._execute_single_chunk_with_failover", return_value=(mix_wav, "Sukhjitraja/ACE-Step", "acestep-v15")):
                with patch("app.songs_studio.separate_song_vocals_and_instrumental", return_value=(v_stem, leaky_i_stem, False)):
                    out_v, out_i = songs_studio.generate_vowel_humming_guide_and_bed(
                        candidates=["Sukhjitraja/ACE-Step"],
                        caption="bhajan",
                        vocal_style="Solo Indian Male Vocal",
                        music_style="harmonium, bansuri, dholak",
                        vocal_mode="male",
                        model="acestep-v15",
                        duration_seconds=30.0,
                        seed=7,
                        hf_token=None,
                        work_dir=wd,
                    )
            self.assertEqual(out_v, v_stem)
            self.assertIsNone(out_i)  # Leaky mid/side stem discarded so pure /instrumental runs instead!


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

    def test_songs_audio_accepts_header_or_key_query_param_fallback(self):
        from fastapi.testclient import TestClient
        from app.main import app

        token = "a" * 32
        client = TestClient(app)

        with tempfile.TemporaryDirectory() as tmpdir:
            audio_path = os.path.join(tmpdir, "test.mp3")
            with open(audio_path, "wb") as f:
                f.write(b"ID3\x03\x00test-mp3")
            with patch.dict(os.environ, {"STUDIO_ACCESS_TOKEN": token}, clear=False):
                with patch("app.main.get_hf_song_audio_file", return_value=(audio_path, "audio/mpeg")):
                    missing = client.get("/api/songs/audio", params={"job_id": "hf-test123"})
                    self.assertEqual(missing.status_code, 401)

                    wrong = client.get("/api/songs/audio", params={"job_id": "hf-test123", "key": "wrong"})
                    self.assertEqual(wrong.status_code, 401)

                    by_header = client.get(
                        "/api/songs/audio",
                        params={"job_id": "hf-test123"},
                        headers={"X-Studio-Access-Token": token},
                    )
                    self.assertEqual(by_header.status_code, 200)
                    self.assertEqual(by_header.headers["content-type"], "audio/mpeg")

                    by_key = client.get("/api/songs/audio", params={"job_id": "hf-test123", "key": token})
                    self.assertEqual(by_key.status_code, 200)
                    self.assertTrue(by_key.content.startswith(b"ID3"))

                    by_access_key = client.get("/api/songs/audio", params={"job_id": "hf-test123", "access_key": token})
                    self.assertEqual(by_access_key.status_code, 200)

                    other_route = client.get("/api/songs/status", params={"key": token})
                    self.assertEqual(other_route.status_code, 401)

                    tokens_unauth = client.get("/api/songs/tokens-status")
                    self.assertEqual(tokens_unauth.status_code, 401)

                    with patch.dict(os.environ, {"HF_TOKENS": "hf_route_one,hf_route_two", "HF_TOKEN": ""}, clear=False):
                        tokens_resp = client.get("/api/songs/tokens-status", headers={"X-Studio-Access-Token": token})
                        self.assertEqual(tokens_resp.status_code, 200)
                        payload = tokens_resp.json()
                        self.assertEqual(payload["token_count"], 2)
                        self.assertEqual(payload["mode"], "token-rotation")

    def test_voice_presets_crud_routes_require_auth_and_persist(self):
        import base64
        from fastapi.testclient import TestClient
        from app.main import app

        token = "b" * 32
        client = TestClient(app)

        with tempfile.TemporaryDirectory() as tmpdir:
            wav_buf = io.BytesIO()
            with wave.open(wav_buf, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes(struct.pack("<h", 300) * 16000)
            wav_uri = "data:audio/wav;base64," + base64.b64encode(wav_buf.getvalue()).decode("ascii")

            with patch.dict(
                os.environ,
                {"STUDIO_ACCESS_TOKEN": token, "SONGS_VOICE_PRESETS_DIR": tmpdir, "GITHUB_TOKEN": ""},
                clear=False,
            ):
                unauth = client.get("/api/songs/voice-presets")
                self.assertEqual(unauth.status_code, 401)

                headers = {"X-Studio-Access-Token": token}
                listed = client.get("/api/songs/voice-presets", headers=headers)
                self.assertEqual(listed.status_code, 200)
                self.assertEqual(len(listed.json()["builtin"]), 3)
                self.assertEqual(listed.json()["saved"], [])

                with patch("app.songs_studio._find_ffmpeg_exe", return_value=None):
                    saved = client.post(
                        "/api/songs/voice-presets",
                        headers=headers,
                        json={"name": "Kashi Temple Singer", "category": "male", "audio_base64": wav_uri},
                    )
                self.assertEqual(saved.status_code, 201)
                preset_id = saved.json()["preset"]["id"]
                self.assertEqual(len(saved.json()["saved"]), 1)

                preview = client.get(f"/api/songs/voice-presets/{preset_id}/audio", headers=headers)
                self.assertEqual(preview.status_code, 200)
                self.assertTrue(preview.content.startswith(b"RIFF"))

                deleted = client.delete(f"/api/songs/voice-presets/{preset_id}", headers=headers)
                self.assertEqual(deleted.status_code, 200)
                self.assertEqual(deleted.json()["saved"], [])
