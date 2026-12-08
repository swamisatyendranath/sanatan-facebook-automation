import base64
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import songs_studio, voice_cloning  # noqa: E402


class _FakeResponse:
    def __init__(self, *, status_code: int = 200, json_data=None, content: bytes = b"", headers=None):
        self.status_code = status_code
        self._json = json_data
        self.content = content
        self.headers = headers or {}

    def json(self):
        return self._json

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class VoiceCloningAndPhase1Tests(unittest.TestCase):
    def test_format_toddler_hindi_adds_breath_pauses_and_soft_consonants_without_dsp_pitch(self):
        src = "अरे मम्मी, घर चलो और देखो मेरा प्यारा चाँद!"
        boy_text = voice_cloning.format_toddler_hindi(src, preset_id="hindi_toddler_boy_3_4", articulation_enabled=True)
        self.assertIn("अले", boy_text)
        self.assertIn("घल", boy_text)
        self.assertIn("मेला", boy_text)
        self.assertIn("प्याला", boy_text)
        self.assertIn("...", boy_text)

        girl_text = voice_cloning.format_toddler_hindi("राजा की रोटी और घर", preset_id="hindi_toddler_girl_2", articulation_enabled=True)
        self.assertIn("लाजा", girl_text)
        self.assertIn("लोटी", girl_text)
        self.assertIn("घल", girl_text)

        off_text = voice_cloning.format_toddler_hindi("अरे मम्मी, घर चलो और देखो", preset_id="hindi_toddler_boy_3_4", articulation_enabled=False)
        self.assertIn("अरे", off_text)
        self.assertIn("घर", off_text)
        self.assertIn("...", off_text)

    def test_curated_toddler_presets_loaded_from_voices_dir(self):
        presets = voice_cloning.list_curated_voice_presets()
        ids = [p["id"] for p in presets]
        self.assertIn("hindi_toddler_boy_3_4", ids)
        self.assertIn("hindi_toddler_girl_2", ids)
        boy = voice_cloning.get_curated_voice_preset("hindi_toddler_boy_3_4")
        girl = voice_cloning.get_curated_voice_preset("hindi_toddler_girl_2")
        self.assertEqual(boy["age_category"], "toddler_boy")
        self.assertEqual(girl["age_category"], "toddler_girl")

    def test_voice_clone_space_and_api_url_routing(self):
        fake_wav = b"RIFF" + b"\x00" * 40 + b"fakewavdata"
        with tempfile.TemporaryDirectory() as tmp:
            wav_path = Path(tmp) / "sample.wav"
            wav_path.write_bytes(fake_wav)

            with patch.dict(os.environ, {"HF_TOKENS": "hf_tok_a"}, clear=False):
                with patch("gradio_client.Client") as mock_client_cls, patch("gradio_client.handle_file", side_effect=lambda p: p):
                    instance = mock_client_cls.return_value
                    instance.predict.return_value = str(wav_path)
                    audio_bytes, mime, provider = voice_cloning.synthesize_via_voice_clone_space(
                        space_id="owner/sanatan-voice-clone",
                        text="अले मम्मी... घल चलो!",
                        ref_audio_path=wav_path,
                        ref_text="नमस्ते",
                        speed=0.95,
                        expressiveness=0.82,
                        preset_id="hindi_toddler_boy_3_4",
                        toddler_articulation=True,
                    )
            self.assertEqual(audio_bytes, fake_wav)
            self.assertEqual(mime, "audio/wav")
            self.assertIn("owner/sanatan-voice-clone", provider)
            instance.predict.assert_called_once()

            with patch("app.voice_cloning.httpx.Client") as mock_http_cls:
                mock_client = mock_http_cls.return_value.__enter__.return_value
                mock_client.post.return_value = _FakeResponse(
                    status_code=200,
                    content=fake_wav,
                    headers={"content-type": "audio/wav"},
                )
                api_bytes, api_mime, api_provider = voice_cloning.synthesize_via_voice_clone_api_url(
                    api_url="https://vc.example.com",
                    text="अले मम्मी... घल चलो!",
                    ref_audio_path=wav_path,
                    ref_text="नमस्ते",
                    speed=1.0,
                    expressiveness=0.78,
                    preset_id="hindi_toddler_girl_2",
                    toddler_articulation=True,
                )
            self.assertEqual(api_bytes, fake_wav)
            self.assertEqual(api_mime, "audio/wav")
            self.assertIn("Zero-Shot Voice Clone API", api_provider)

    def test_toddler_gemini_fallback_and_async_song_202_bounds(self):
        fake_wav = b"RIFF" + b"\x00" * 40 + b"geminipcm"
        preset = voice_cloning.get_curated_voice_preset("hindi_toddler_girl_2")
        with patch.dict(os.environ, {"GEMINI_API_KEY": "gem_key"}, clear=False):
            with patch("app.voice_cloning.httpx.Client") as mock_http_cls:
                mock_client = mock_http_cls.return_value.__enter__.return_value
                mock_client.post.return_value = _FakeResponse(
                    status_code=200,
                    json_data={"output_audio": {"data": base64.b64encode(fake_wav).decode("ascii")}},
                )
                out_bytes, mime, provider = voice_cloning.synthesize_toddler_gemini_fallback(
                    text="मम्मी... देखो ना!",
                    preset=preset,
                    speed=0.94,
                    expressiveness=0.86,
                )
        self.assertEqual(out_bytes, fake_wav)
        self.assertEqual(mime, "audio/wav")
        self.assertIn("Leda", provider)

        # Verify async_submit=True returns immediately in queued state & Phase 1 job bounds
        self.assertEqual(songs_studio._JOB_TTL_SECONDS, 1200)
        self.assertEqual(songs_studio._MAX_TRACKED_JOBS, 12)
        with patch("app.songs_studio._find_ffmpeg_exe", return_value=None), patch("app.songs_studio.importlib.util.find_spec", return_value=None):
            t0 = time.monotonic()
            job = songs_studio.submit_hf_song_job(
                caption="Bal Gopal Bhajan",
                lyrics="अरे मम्मी देखो चाँद",
                duration_seconds=15,
                engine="local-bhajan-synth",
                audio_format="wav",
                async_submit=True,
            )
            elapsed = time.monotonic() - t0
            self.assertLess(elapsed, 1.0)
            self.assertIn(job["status"], ("queued", "running", "succeeded"))
            final = None
            for _ in range(80):
                final = songs_studio.poll_hf_song_job(job["job_id"])
                if final and final["status"] in ("succeeded", "failed"):
                    break
                time.sleep(0.03)
        self.assertIsNotNone(final)
        self.assertEqual(final["status"], "succeeded")
        audio_file = songs_studio.get_hf_song_audio_file(job["job_id"])
        self.assertIsNotNone(audio_file)
        self.assertTrue(audio_file[0].is_file())

    def test_child_vocal_tract_ffmpeg_filters_fallback_and_reference_cache(self):
        import io
        import wave

        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(24000)
            wf.writeframes(b"\x01\x02" * 24000)  # 1s 24 kHz PCM WAV
        sample_wav = buf.getvalue()

        # 1. Verify exact Boy (3-4 yrs) & Girl (2 yrs) FFmpeg filter strings (moderate pitch + anti-ringing smoothing)
        boy_rb, boy_fb = voice_cloning.build_child_tuning_filter_chains(
            preset_id="hindi_toddler_boy_3_4", age_category="toddler_boy", sample_rate=24000
        )
        self.assertIn("rubberband=pitch=1.11:formant=1.10", boy_rb)
        self.assertIn("asetrate=26640,aresample=24000,atempo=0.9009", boy_fb)
        self.assertIn("highpass=f=130,lowpass=f=7200", boy_fb)
        self.assertIn("equalizer=f=2800:width_type=o:width=2:g=2", boy_fb)
        self.assertIn("equalizer=f=4500:width_type=o:width=1.5:g=-3", boy_fb)

        girl_rb, girl_fb = voice_cloning.build_child_tuning_filter_chains(
            preset_id="hindi_toddler_girl_2", age_category="toddler_girl", sample_rate=24000
        )
        self.assertIn("rubberband=pitch=1.16:formant=1.14", girl_rb)
        self.assertIn("asetrate=27840,aresample=24000,atempo=0.8621", girl_fb)
        self.assertIn("highpass=f=130,lowpass=f=7200", girl_fb)
        self.assertIn("equalizer=f=4500:width_type=o:width=1.5:g=-3", girl_fb)

        # 2. Verify automatic fallback when librubberband is missing from FFmpeg
        recorded_filters: list[str] = []

        def fake_run_no_rubberband(cmd, **kwargs):
            if "-filters" in cmd:
                return SimpleNamespace(returncode=0, stdout=" ... asetrate ... aresample ... atempo ... highpass ... equalizer ...", stderr="")
            af_idx = cmd.index("-af")
            recorded_filters.append(cmd[af_idx + 1])
            Path(cmd[-1]).write_bytes(sample_wav + b"\x00\x00")
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        voice_cloning._ffmpeg_supports_filter.cache_clear()
        with patch("app.voice_cloning._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"), patch(
            "app.voice_cloning.subprocess.run", side_effect=fake_run_no_rubberband
        ):
            tuned, mode = voice_cloning.apply_child_vocal_tract_tuning(
                sample_wav, preset_id="hindi_toddler_boy_3_4", age_category="toddler_boy"
            )
        self.assertEqual(mode, "ffmpeg-fallback")
        self.assertEqual(len(recorded_filters), 1)
        self.assertEqual(recorded_filters[0], boy_fb)
        self.assertTrue(tuned.startswith(b"RIFF"))

        # 3. Verify runtime rubberband error cleanly falls back to standard FFmpeg filters without crashing
        rubberband_attempts: list[str] = []

        def fake_run_rubberband_fails(cmd, **kwargs):
            if "-filters" in cmd:
                return SimpleNamespace(returncode=0, stdout=" ... rubberband ... asetrate ... ", stderr="")
            af_arg = cmd[cmd.index("-af") + 1]
            rubberband_attempts.append(af_arg)
            if af_arg.startswith("rubberband="):
                return SimpleNamespace(returncode=1, stdout="", stderr="No such filter: 'rubberband'")
            Path(cmd[-1]).write_bytes(sample_wav)
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        voice_cloning._ffmpeg_supports_filter.cache_clear()
        with patch("app.voice_cloning._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"), patch(
            "app.voice_cloning.subprocess.run", side_effect=fake_run_rubberband_fails
        ):
            tuned2, mode2 = voice_cloning.apply_child_vocal_tract_tuning(
                sample_wav, preset_id="hindi_toddler_girl_2", age_category="toddler_girl"
            )
        self.assertEqual(mode2, "ffmpeg-fallback")
        self.assertEqual(len(rubberband_attempts), 2)
        self.assertTrue(rubberband_attempts[0].startswith("rubberband=pitch=1.16:formant=1.14"))
        self.assertEqual(rubberband_attempts[1], girl_fb)
        self.assertEqual(tuned2, sample_wav)

        # 4. Verify Boy voice uses Aoede + Gemini fallback caches reference.wav when absent
        boy_preset = voice_cloning.get_curated_voice_preset("hindi_toddler_boy_3_4")
        self.assertEqual(boy_preset["gemini_base_voice"], "Aoede")
        with tempfile.TemporaryDirectory() as tmp_voices:
            voices_path = Path(tmp_voices)
            captured_bodies: list[dict] = []

            def fake_post(url, headers=None, json=None):
                captured_bodies.append(json)
                return _FakeResponse(
                    status_code=200,
                    json_data={"output_audio": {"data": base64.b64encode(sample_wav).decode("ascii")}},
                )

            voice_cloning._ffmpeg_supports_filter.cache_clear()
            with patch.dict(os.environ, {"GEMINI_API_KEY": "gem_key"}, clear=False), patch(
                "app.voice_cloning.VOICES_DIR", voices_path
            ), patch("app.voice_cloning._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"), patch(
                "app.voice_cloning.subprocess.run", side_effect=fake_run_no_rubberband
            ), patch("app.voice_cloning.httpx.Client") as mock_http_cls:
                mock_http_cls.return_value.__enter__.return_value.post.side_effect = fake_post
                out_bytes, mime, provider = voice_cloning.synthesize_toddler_gemini_fallback(
                    text="अले मम्मी... देखो वो चाँद!",
                    preset=boy_preset,
                    speed=1.0,
                    expressiveness=0.78,
                )
            self.assertEqual(captured_bodies[0]["generation_config"]["speech_config"][0]["voice"], "Aoede")
            self.assertIn("Aoede", provider)
            self.assertIn("ffmpeg-fallback", provider)
            cached_ref = voices_path / "hindi_toddler_boy_3_4" / "reference.wav"
            self.assertTrue(cached_ref.is_file())
            self.assertEqual(cached_ref.read_bytes(), out_bytes)


if __name__ == "__main__":
    unittest.main()
