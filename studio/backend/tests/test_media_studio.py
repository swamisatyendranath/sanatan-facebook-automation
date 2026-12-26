import base64
import importlib.util
import io
import json
import os
import random
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from app import media_studio, songs_studio

HAS_FASTAPI = importlib.util.find_spec("fastapi") is not None


class _FakeHttpxResponse:
    def __init__(self, *, status_code=200, content=b"", headers=None, json_data=None, text=None):
        self.status_code = status_code
        self.content = content
        self.headers = headers or {}
        self._json_data = json_data
        self._text = text if text is not None else content.decode("utf-8", errors="ignore")

    @property
    def text(self):
        return self._text

    def json(self):
        if self._json_data is not None:
            return self._json_data
        return json.loads(self._text or "{}")

    def raise_for_status(self):
        if self.status_code >= 400:
            import httpx

            req = httpx.Request("POST", "https://example.invalid")
            resp = httpx.Response(self.status_code, content=self.content, request=req)
            raise httpx.HTTPStatusError(f"HTTP {self.status_code}", request=req, response=resp)


class MediaStudioUnitTests(unittest.TestCase):
    def setUp(self):
        with songs_studio._TOKEN_STATS_LOCK:
            songs_studio._TOKEN_STATS.clear()
        with media_studio._STUDIO_JOBS_LOCK:
            media_studio._STUDIO_JOBS.clear()

    def test_style_presets_honor_non_photoreal_styles_and_no_forced_shiva_boilerplate(self):
        miniature_prompt, miniature_neg = media_studio._compose_styled_image_prompt(
            prompt="Lord Shiva meditating calmly in Kailash snow",
            style_preset="traditional_indian_miniature",
            aspect_ratio="4:5",
            negative_prompt="modern buildings",
            reference_images=[],
            reference_labels=[],
            reference_weight=0.75,
        )
        self.assertNotIn("PHOTOREALISTIC LIVE-ACTION", miniature_prompt)
        self.assertNotIn("NOT A GENERIC YOGI", miniature_prompt)
        self.assertIn("Pahari, Kangra, and Rajasthani Indian miniature painting", miniature_prompt)
        self.assertIn("4:5", miniature_prompt)
        self.assertIn("dhoti", miniature_prompt)
        self.assertIn("rudraksha", miniature_prompt)
        self.assertIn("modern buildings", miniature_neg)
        self.assertIn("shirtless", miniature_neg)
        self.assertIn("nude", miniature_neg)

        oil_prompt, _ = media_studio._compose_styled_image_prompt(
            prompt="Ram Darbar morning aarti",
            style_preset="devotional_oil_painting",
            aspect_ratio="1:1",
            negative_prompt="",
            reference_images=["data:image/png;base64,iVBORw0KGgo="],
            reference_labels=["Shri Ram"],
            reference_weight=0.9,
        )
        self.assertIn("Raja Ravi Varma", oil_prompt)
        self.assertIn("Strictly preserve face", oil_prompt)
        self.assertIn("reference weight 0.90", oil_prompt)

    def test_image_generation_cloudflare_primary_and_5_token_hf_fallback(self):
        pixels = random.Random(12345).randbytes(64 * 64 * 3)
        try:
            from PIL import Image
            png_buffer = io.BytesIO()
            Image.frombytes("RGB", (64, 64), pixels).save(png_buffer, format="PNG")
            fake_png = png_buffer.getvalue()
        except ImportError:
            import struct
            import zlib
            def _png_chunk(tag: bytes, data: bytes) -> bytes:
                return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)
            raw_scanlines = b"".join(b"\x00" + pixels[y * 64 * 3 : (y + 1) * 64 * 3] for y in range(64))
            fake_png = (
                b"\x89PNG\r\n\x1a\n"
                + _png_chunk(b"IHDR", struct.pack("!IIBBBBB", 64, 64, 8, 2, 0, 0, 0))
                + _png_chunk(b"IDAT", zlib.compress(raw_scanlines))
                + _png_chunk(b"IEND", b"")
            )

        # 1. Explicit cloudflare_flux succeeds directly with aspect ratio 1:1 & seed
        cf_calls = []

        def fake_cf_post(url, headers=None, data=None, files=None, timeout=None, json=None):
            cf_calls.append((url, data))
            return _FakeHttpxResponse(
                status_code=200,
                content=fake_png,
                headers={"content-type": "image/png"},
            )

        with patch.dict(
            os.environ,
            {
                "CLOUDFLARE_ACCOUNT_ID": "cf_acc",
                "CLOUDFLARE_API_TOKEN": "cf_tok",
                "HF_TOKENS": "hf_1,hf_2,hf_3,hf_4,hf_5",
            },
            clear=False,
        ):
            with patch("app.media_studio.httpx.post", side_effect=fake_cf_post):
                res = media_studio.generate_studio_image(
                    prompt="Golden temple lamps at dawn",
                    aspect_ratio="1:1",
                    style_preset="divine_watercolor",
                    guidance=6.0,
                    negative_prompt="neon colors",
                    seed=777,
                    model_choice="cloudflare_flux",
                )

        self.assertEqual(res["provider"], "Cloudflare Workers AI")
        self.assertEqual(res["model"], "@cf/black-forest-labs/flux-2-dev")
        self.assertEqual(res["image_size"], "1024x1024")
        self.assertEqual(res["style_preset"], "divine_watercolor")
        self.assertEqual(res["seed"], 777)
        self.assertFalse(res["fallback_used"])
        self.assertEqual(cf_calls[0][1]["seed"], "777")
        self.assertEqual(cf_calls[0][1]["guidance"], "6.0")

        # 2. Explicit HF route (flux_2_dev) hits 429 quota across HF_TOKENS pool + 422 parameter-strip retry (20s timeout)
        hf_attempts = []

        def fake_failover_post(url, headers=None, data=None, files=None, timeout=None, json=None):
            auth = (headers or {}).get("Authorization", "")
            hf_attempts.append((url, auth, json, timeout))
            # First two tokens hit 429 rate limit; 3rd token hits 422 with parameters, then succeeds with inputs-only
            if auth in ("Bearer hf_1", "Bearer hf_2"):
                return _FakeHttpxResponse(status_code=429, text="Rate limit exceeded")
            if isinstance(json, dict) and "parameters" in json:
                return _FakeHttpxResponse(status_code=422, text="Unsupported parameters")
            return _FakeHttpxResponse(
                status_code=200,
                content=fake_png,
                headers={"content-type": "image/png"},
            )

        with patch.dict(
            os.environ,
            {
                "NVIDIA_API_KEYS": "",
                "NVIDIA_API_KEY": "",
                "GEMINI_API_KEY": "",
                "CLOUDFLARE_ACCOUNT_ID": "",
                "CLOUDFLARE_API_TOKEN": "",
                "HF_TOKENS": "hf_1 hf_2;hf_3,hf_4\nhf_5",
                "HF_IMAGE_MODELS": "black-forest-labs/FLUX.1-dev,stabilityai/stable-diffusion-3.5-large",
            },
            clear=False,
        ):
            with patch("app.media_studio.httpx.post", side_effect=fake_failover_post):
                res_fb = media_studio.generate_studio_image(
                    prompt="Krishna playing bansuri in Vrindavan",
                    aspect_ratio="4:5",
                    style_preset="devotional_oil_painting",
                    seed=108,
                    model_choice="flux_2_dev",
                )

        self.assertEqual(res_fb["provider"], "Hugging Face Inference")
        self.assertEqual(res_fb["model"], "black-forest-labs/FLUX.1-dev")
        self.assertEqual(res_fb["image_size"], "896x1120")
        self.assertEqual(len(hf_attempts), 5)
        self.assertEqual(hf_attempts[2][1], "Bearer hf_3")
        self.assertEqual(hf_attempts[2][3], 20.0)
        self.assertIn("parameters", hf_attempts[3][2])
        self.assertEqual(list(hf_attempts[4][2].keys()), ["inputs"])

        # 3. auto runs Cinematic Art Director (gemini-3.5-flash) + NVIDIA NIM (#1 flux.1-dev steps=28 cfg_scale=3.5 90s timeout, 429 rotation)
        nvidia_calls = []

        def fake_nvidia_and_director(url, params=None, json=None, timeout=None, headers=None, data=None, files=None):
            if "gemini-3.5-flash:generateContent" in url:
                return _FakeHttpxResponse(
                    status_code=200,
                    json_data={
                        "candidates": [
                            {
                                "content": {
                                    "parts": [
                                        {
                                            "text": (
                                                "Lord Shiva seated on Mount Kailash, radiant luminous golden Om mandala halo, "
                                                "dramatic volumetric god-rays, deep shadows, rich filmic contrast, ultra-sharp textures"
                                            )
                                        }
                                    ]
                                }
                            }
                        ]
                    },
                )
            auth = (headers or {}).get("Authorization", "")
            nvidia_calls.append((url, auth, json, timeout))
            if auth == "Bearer nv_1":
                return _FakeHttpxResponse(status_code=429, text="NVIDIA credits rate limit")
            return _FakeHttpxResponse(
                status_code=200,
                json_data={"artifacts": [{"base64": base64.b64encode(fake_png).decode("ascii")}]},
            )

        with patch.dict(
            os.environ,
            {
                "NVIDIA_API_KEYS": "nv_1,nv_2",
                "NVIDIA_API_KEY": "",
                "GEMINI_API_KEY": "gem_dir_key",
                "HF_TOKENS": "hf_1",
            },
            clear=False,
        ):
            with patch("app.media_studio.httpx.post", side_effect=fake_nvidia_and_director):
                res_nv_portrait = media_studio.generate_studio_image(
                    prompt="Lord Shiva meditating at Mount Kailash",
                    aspect_ratio="9:16",
                    guidance=4.5,
                    seed=108,
                    model_choice="auto",
                )
                res_nv_land = media_studio.generate_studio_image(
                    prompt="Lord Shiva meditating at Mount Kailash",
                    aspect_ratio="16:9",
                    guidance=4.5,
                    model_choice="nvidia",
                )
                res_nv_sq = media_studio.generate_studio_image(
                    prompt="Lord Shiva meditating at Mount Kailash",
                    aspect_ratio="1:1",
                    guidance=4.5,
                    model_choice="nvidia",
                )

        self.assertEqual(res_nv_portrait["provider"], "NVIDIA NIM")
        self.assertEqual(res_nv_portrait["model"], "black-forest-labs/flux.1-dev")
        self.assertEqual(res_nv_portrait["image_size"], "832x1216")
        self.assertEqual(res_nv_land["image_size"], "1216x832")
        self.assertEqual(res_nv_sq["image_size"], "1024x1024")
        self.assertFalse(res_nv_portrait["fallback_used"])
        self.assertEqual(nvidia_calls[0][1], "Bearer nv_1")
        self.assertEqual(nvidia_calls[1][1], "Bearer nv_2")
        self.assertEqual(nvidia_calls[1][3].connect, 10.0)
        self.assertEqual(nvidia_calls[1][3].read, 90.0)
        self.assertEqual(nvidia_calls[1][2]["mode"], "base")
        self.assertEqual(nvidia_calls[1][2]["cfg_scale"], 3.5)
        self.assertEqual(nvidia_calls[1][2]["steps"], 28)
        self.assertNotIn("seed", nvidia_calls[1][2])
        self.assertEqual(
            set(nvidia_calls[1][2].keys()),
            {"prompt", "mode", "cfg_scale", "width", "height", "steps"},
        )
        self.assertIn("ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-dev", nvidia_calls[1][0])
        self.assertIn("golden Om mandala halo", nvidia_calls[1][2]["prompt"])

        # 3b. ReadTimeout on flux.1-dev falls back to flux.1-schnell (steps=4, cfg_scale=0, no seed, 25s timeout) when Gemini unset
        nv_schnell_calls = []

        def fake_nv_dev_timeout_to_schnell(url, params=None, json=None, timeout=None, headers=None, data=None, files=None):
            import httpx

            nv_schnell_calls.append((url, json, timeout))
            if "flux.1-dev" in url:
                raise httpx.ReadTimeout("NVIDIA flux.1-dev read timeout")
            return _FakeHttpxResponse(
                status_code=200,
                json_data={"artifacts": [{"base64": base64.b64encode(fake_png).decode("ascii")}]},
            )

        with patch.dict(
            os.environ,
            {
                "NVIDIA_API_KEYS": "nv_1,nv_2",
                "NVIDIA_API_KEY": "",
                "GEMINI_API_KEYS": "",
                "GEMINI_API_KEY": "",
                "CLOUDFLARE_ACCOUNT_ID": "",
                "CLOUDFLARE_API_TOKEN": "",
            },
            clear=False,
        ):
            with patch("app.media_studio.httpx.post", side_effect=fake_nv_dev_timeout_to_schnell):
                res_nv_schnell = media_studio.generate_studio_image(
                    prompt="Hanuman meditating silently",
                    aspect_ratio="9:16",
                    guidance=4.5,
                    seed=77,
                    model_choice="auto",
                )

        self.assertEqual(res_nv_schnell["provider"], "NVIDIA NIM")
        self.assertEqual(res_nv_schnell["model"], "black-forest-labs/flux.1-schnell")
        self.assertEqual(len(nv_schnell_calls), 2)
        self.assertIn("flux.1-schnell", nv_schnell_calls[1][0])
        self.assertEqual(nv_schnell_calls[1][1]["steps"], 4)
        self.assertEqual(nv_schnell_calls[1][1]["cfg_scale"], 0)
        self.assertNotIn("seed", nv_schnell_calls[1][1])
        self.assertEqual(
            set(nv_schnell_calls[1][1].keys()),
            {"prompt", "cfg_scale", "width", "height", "steps"},
        )
        self.assertEqual(nv_schnell_calls[1][2].read, 25.0)

        # 3c. When both NVIDIA models time out -> stops key retries immediately + Cloudflare 429 -> flux-1-schnell (num_steps=8)
        nv_timeout_attempts = []
        cf_schnell_calls = []

        def fake_nv_timeout_cf_429(url, params=None, json=None, timeout=None, headers=None, data=None, files=None):
            import httpx

            if "ai.api.nvidia.com" in url:
                nv_timeout_attempts.append((url, (headers or {}).get("Authorization", "")))
                raise httpx.ReadTimeout("NVIDIA NIM read timeout")
            if "api.cloudflare.com" in url:
                cf_schnell_calls.append((url, data, json))
                if "flux-2-dev" in url:
                    return _FakeHttpxResponse(status_code=429, text="Daily 10000 neurons exhausted")
                if "flux-1-schnell" in url:
                    return _FakeHttpxResponse(status_code=200, content=fake_png, headers={"content-type": "image/png"})
            return _FakeHttpxResponse(status_code=500, text="Unexpected")

        with patch.dict(
            os.environ,
            {
                "NVIDIA_API_KEYS": "nv_1,nv_2,nv_3",
                "NVIDIA_API_KEY": "",
                "GEMINI_API_KEYS": "",
                "GEMINI_API_KEY": "",
                "CLOUDFLARE_ACCOUNT_ID": "cf_acc",
                "CLOUDFLARE_API_TOKEN": "cf_tok",
                "CLOUDFLARE_IMAGE_MODEL": "",
                "CLOUDFLARE_IMAGE_MODELS": "",
            },
            clear=False,
        ):
            with patch("app.media_studio.httpx.post", side_effect=fake_nv_timeout_cf_429):
                res_schnell_cf = media_studio.generate_studio_image(
                    prompt="Hanuman meditating silently",
                    aspect_ratio="9:16",
                    model_choice="auto",
                )

        self.assertEqual(len(nv_timeout_attempts), 2)  # 1 timeout on dev + 1 timeout on schnell (never 3x retries per model)
        self.assertEqual(res_schnell_cf["provider"], "Cloudflare Workers AI")
        self.assertEqual(res_schnell_cf["model"], "@cf/black-forest-labs/flux-1-schnell")
        self.assertIn("flux-1-schnell", cf_schnell_calls[-1][0])
        self.assertEqual(cf_schnell_calls[-1][2]["num_steps"], 8)

        # 4. auto skips ZeroGPU/HF Router completely -> NVIDIA -> Cloudflare flux-2-dev (20s timeout, steps=28) -> Pollinations (12s timeout)
        cf_chain_calls = []
        pol_calls = []
        fake_large_jpeg = b"\xff\xd8\xff\xe0" + b"\x11" * 2048

        def fake_nv_to_cf(url, params=None, json=None, timeout=None, headers=None, data=None, files=None):
            if "router.huggingface.co" in url:
                raise AssertionError("auto chain should not stall on HF Router or ZeroGPU")
            if "ai.api.nvidia.com" in url:
                return _FakeHttpxResponse(status_code=429, text="NVIDIA quota exhausted")
            if "api.cloudflare.com" in url:
                cf_chain_calls.append((url, data, json, timeout))
                if "flux-2-dev" in url:
                    return _FakeHttpxResponse(status_code=404, text="Model unavailable on account")
                if "lucid-origin" in url and data is not None:
                    return _FakeHttpxResponse(status_code=400, text="Use JSON body")
                return _FakeHttpxResponse(status_code=200, content=fake_png, headers={"content-type": "image/png"})
            return _FakeHttpxResponse(status_code=500, text="Unexpected")

        with patch.dict(
            os.environ,
            {
                "NVIDIA_API_KEYS": "nv_1",
                "NVIDIA_API_KEY": "",
                "GEMINI_API_KEYS": "",
                "GEMINI_API_KEY": "",
                "HF_TOKENS": "hf_1",
                "CLOUDFLARE_ACCOUNT_ID": "cf_acc",
                "CLOUDFLARE_API_TOKEN": "cf_tok",
                "CLOUDFLARE_IMAGE_MODEL": "",
                "CLOUDFLARE_IMAGE_MODELS": "",
            },
            clear=False,
        ):
            with patch("app.media_studio.create_gradio_client", side_effect=AssertionError("ZeroGPU must not be called in auto")):
                with patch("app.media_studio.httpx.post", side_effect=fake_nv_to_cf):
                    res_cf_chain = media_studio.generate_studio_image(
                        prompt="Ganga Aarti evening lamps",
                        aspect_ratio="9:16",
                        model_choice="auto",
                    )

        self.assertEqual(res_cf_chain["provider"], "Cloudflare Workers AI")
        self.assertEqual(res_cf_chain["model"], "@cf/leonardo/lucid-origin")
        self.assertTrue(res_cf_chain["fallback_used"])
        self.assertIn("NVIDIA quota exhausted", res_cf_chain["primary_error"])
        self.assertIn("flux-2-dev", cf_chain_calls[0][0])
        self.assertEqual(cf_chain_calls[0][1]["steps"], "28")
        self.assertEqual(cf_chain_calls[0][3], 20.0)

        # 5. gemini_imagen tries gemini-2.5-flash-image -> imagen-4.0-generate-001 -> imagen-4.0-fast-generate-001
        imagen4_calls = []

        def fake_imagen4_fallback(url, params=None, json=None, timeout=None, headers=None):
            imagen4_calls.append((url, json))
            if "gemini-3.5-flash:generateContent" in url or "gemini-2.5-flash:generateContent" in url:
                return _FakeHttpxResponse(status_code=429, text="Skip art director in this subtest")
            if "gemini-2.5-flash-image" in url or "gemini-2.0-flash-exp-image-generation" in url:
                return _FakeHttpxResponse(status_code=400, text="Model image modality unavailable")
            if "imagen-3.0-generate-002:predict" in url or "imagen-4.0-generate-001:predict" in url:
                return _FakeHttpxResponse(status_code=404, text="Model not found in region")
            if "imagen-4.0-fast-generate-001:predict" in url:
                return _FakeHttpxResponse(
                    status_code=200,
                    json_data={
                        "predictions": [
                            {"bytesBase64Encoded": base64.b64encode(fake_png).decode("ascii"), "mimeType": "image/png"}
                        ]
                    },
                )
            return _FakeHttpxResponse(status_code=500, text="Unexpected")

        with patch.dict(os.environ, {"GEMINI_API_KEY": "gem_img_key", "GEMINI_API_KEYS": ""}, clear=False):
            with patch("app.media_studio.httpx.post", side_effect=fake_imagen4_fallback):
                res_img4 = media_studio.generate_studio_image(
                    prompt="Radha Krishna rasleela temple mural",
                    aspect_ratio="4:5",
                    model_choice="gemini_imagen",
                )
        self.assertEqual(res_img4["provider"], "Google Gemini / Imagen")
        self.assertEqual(res_img4["model"], "imagen-4.0-fast-generate-001")
        self.assertEqual(imagen4_calls[-1][1]["parameters"]["aspectRatio"], "3:4")

        # 6. GEMINI_API_KEYS rotates on HTTP 429 instead of failing immediately
        rot_keys = []

        def fake_gem_429_rotate(url, params=None, json=None, timeout=None, headers=None):
            key = (params or {}).get("key", "")
            if "gemini-3.5-flash:generateContent" in url or "gemini-2.5-flash:generateContent" in url:
                return _FakeHttpxResponse(status_code=429, text="Skip art director")
            rot_keys.append((url, key))
            if key == "gem_k1":
                return _FakeHttpxResponse(status_code=429, text="Resource exhausted")
            return _FakeHttpxResponse(
                status_code=200,
                json_data={
                    "candidates": [
                        {"content": {"parts": [{"inlineData": {"mimeType": "image/png", "data": base64.b64encode(fake_png).decode("ascii")}}]}}
                    ]
                },
            )

        with patch.dict(os.environ, {"GEMINI_API_KEYS": "gem_k1,gem_k2\ngem_k3", "GEMINI_API_KEY": ""}, clear=False):
            with patch("app.media_studio.httpx.post", side_effect=fake_gem_429_rotate):
                res_rot = media_studio.generate_studio_image(
                    prompt="Hanuman lifting Dronagiri mountain",
                    aspect_ratio="9:16",
                    model_choice="gemini_imagen",
                )
        self.assertEqual(res_rot["provider"], "Google Gemini / Imagen")
        self.assertEqual(res_rot["model"], "gemini-2.5-flash-image")
        self.assertEqual(rot_keys[0][1], "gem_k1")
        self.assertEqual(rot_keys[1][1], "gem_k2")

        # 7. When POLLINATIONS_API_KEY is unset, skip gen.pollinations.ai and call keyless image.pollinations.ai/prompt/...&model=flux
        keyless_pol_urls = []

        def fake_pol_keyless(url, headers=None, timeout=None, follow_redirects=True):
            keyless_pol_urls.append(url)
            return _FakeHttpxResponse(status_code=200, content=fake_large_jpeg, headers={"content-type": "image/jpeg"})

        with patch.dict(
            os.environ,
            {
                "NVIDIA_API_KEYS": "",
                "NVIDIA_API_KEY": "",
                "GEMINI_API_KEYS": "",
                "GEMINI_API_KEY": "",
                "HF_TOKENS": "",
                "POLLINATIONS_API_KEY": "",
                "CLOUDFLARE_ACCOUNT_ID": "",
                "CLOUDFLARE_API_TOKEN": "",
            },
            clear=False,
        ):
            with patch("app.media_studio.httpx.get", side_effect=fake_pol_keyless):
                res_pol_keyless = media_studio.generate_studio_image(
                    prompt="Surya Dev rising over Ganga",
                    aspect_ratio="9:16",
                    seed=777,
                    model_choice="auto",
                )
        self.assertEqual(res_pol_keyless["provider"], "Pollinations AI")
        self.assertEqual(res_pol_keyless["model"], "pollinations/flux")
        self.assertTrue(keyless_pol_urls[0].startswith("https://image.pollinations.ai/prompt/"))
        self.assertIn("?width=768&height=1360&seed=777&nologo=true&model=flux", keyless_pol_urls[0])
        self.assertNotIn("gen.pollinations.ai", keyless_pol_urls[0])

        # 8. With POLLINATIONS_API_KEY set, tries gen.pollinations.ai with bearer auth + 12s timeout + auto -> Gemini fallback on Cloudflare 429
        pol_auth_headers = []

        def fake_pol_get(url, headers=None, timeout=None, follow_redirects=True):
            pol_calls.append((url, headers, timeout))
            pol_auth_headers.append((headers or {}).get("Authorization", ""))
            if "model=gptimage" in url:
                return _FakeHttpxResponse(status_code=503, text="GPTImage busy")
            return _FakeHttpxResponse(
                status_code=200,
                content=fake_large_jpeg,
                headers={"content-type": "image/jpeg"},
            )

        long_prompt = (
            "Lord Shiva meditating serenely on snow-covered Mount Kailash at golden dawn with trident and damaru nearby, "
            "sacred ash vibhuti on forehead, tranquil Himalayan mist, warm amber sunlight, traditional tiger skin drape, "
            "detailed rocky mountain cave and sacred frozen lake Manasarovar reflecting sunrise light"
        )
        with patch.dict(
            os.environ,
            {
                "NVIDIA_API_KEYS": "",
                "NVIDIA_API_KEY": "",
                "GEMINI_API_KEYS": "",
                "GEMINI_API_KEY": "",
                "HF_TOKENS": "",
                "POLLINATIONS_API_KEY": "pol_secret_key",
                "CLOUDFLARE_ACCOUNT_ID": "cf_acc",
                "CLOUDFLARE_API_TOKEN": "cf_tok",
            },
            clear=False,
        ):
            with patch("app.media_studio.httpx.post", return_value=_FakeHttpxResponse(status_code=429, text="CF exhausted")):
                with patch("app.media_studio.httpx.get", side_effect=fake_pol_get):
                    res_pol = media_studio.generate_studio_image(
                        prompt=long_prompt,
                        aspect_ratio="9:16",
                        seed=555,
                        model_choice="auto",
                    )

        from urllib.parse import unquote

        self.assertEqual(pol_auth_headers[0], "Bearer pol_secret_key")
        self.assertEqual(res_pol["provider"], "Pollinations AI")
        self.assertEqual(res_pol["model"], "pollinations/flux")
        self.assertTrue(res_pol["fallback_used"])
        self.assertTrue(pol_calls[0][0].startswith("https://gen.pollinations.ai/image/"))
        self.assertIn("?model=gptimage&width=768&height=1360&seed=555&nologo=true", pol_calls[0][0])
        self.assertNotIn("negative_prompt", pol_calls[0][0])
        encoded_seg = pol_calls[0][0].split("/image/", 1)[1].split("?", 1)[0]
        self.assertLess(len(unquote(encoded_seg)), 280)
        self.assertTrue(pol_calls[1][0].startswith("https://gen.pollinations.ai/image/"))
        self.assertIn("?model=flux&width=768&height=1360&seed=555&nologo=true", pol_calls[1][0])
        self.assertEqual(pol_calls[1][2], 12.0)
        self.assertIn("Mozilla/5.0", pol_calls[1][1]["User-Agent"])

        # 9. In auto mode, GEMINI_API_KEY (Google Imagen 3 / Gemini Image) is prioritized right alongside NVIDIA FLUX.1-dev before flux.1-schnell or Cloudflare
        auto_gem_urls = []

        def fake_dev_429_to_gemini(url, params=None, json=None, timeout=None, headers=None, data=None, files=None):
            auto_gem_urls.append(url)
            if "ai.api.nvidia.com" in url:
                return _FakeHttpxResponse(status_code=429, text="NVIDIA FLUX.1-dev busy")
            if "gemini-3.5-flash" in url or "gemini-2.5-flash:" in url:
                return _FakeHttpxResponse(status_code=429, text="Skip art director")
            if "imagen-3.0-generate-002:predict" in url:
                return _FakeHttpxResponse(
                    status_code=200,
                    json_data={"predictions": [{"bytesBase64Encoded": base64.b64encode(fake_png).decode("ascii"), "mimeType": "image/png"}]},
                )
            return _FakeHttpxResponse(status_code=404, text="Skip earlier model")

        with patch.dict(
            os.environ,
            {
                "NVIDIA_API_KEYS": "nv_busy",
                "NVIDIA_API_KEY": "",
                "CLOUDFLARE_ACCOUNT_ID": "cf_acc",
                "CLOUDFLARE_API_TOKEN": "cf_tok",
                "GEMINI_API_KEYS": "",
                "GEMINI_API_KEY": "gem_fb_key",
            },
            clear=False,
        ):
            with patch("app.media_studio.httpx.post", side_effect=fake_dev_429_to_gemini):
                res_auto_gem = media_studio.generate_studio_image(
                    prompt="Ram Darbar morning celebration",
                    aspect_ratio="9:16",
                    model_choice="auto",
                )
        self.assertEqual(res_auto_gem["provider"], "Google Gemini / Imagen")
        self.assertEqual(res_auto_gem["model"], "imagen-3.0-generate-002")
        self.assertTrue(res_auto_gem["fallback_used"])
        self.assertFalse(any("flux.1-schnell" in u or "api.cloudflare.com" in u for u in auto_gem_urls))

    def test_prompt_enhancer_uses_gemini_or_template_fallback(self):
        # 1. Gemini API path: tries gemini-3.5-flash across GEMINI_API_KEYS -> falls back to gemini-2.5-flash on 404/429
        enh_calls = []

        def fake_gemini_post(url, params=None, json=None, timeout=None):
            key = (params or {}).get("key", "")
            enh_calls.append((url, key))
            if "gemini-3.5-flash:generateContent" in url:
                return _FakeHttpxResponse(status_code=404, text="gemini-3.5-flash unavailable")
            if key == "gem_e1":
                return _FakeHttpxResponse(status_code=429, text="Rate limit")
            return _FakeHttpxResponse(
                status_code=200,
                json_data={
                    "candidates": [
                        {
                            "content": {
                                "parts": [
                                    {
                                        "text": '{"enhanced_prompt": "Majestic Lord Hanuman meditating in the snow-clad Himalayas under golden sunrise rays", "negative_prompt": "blurry, text", "camera_hint": "50mm lens", "lighting_notes": "Warm dawn rim light"}'
                                    }
                                ]
                            }
                        }
                    ]
                },
            )

        with patch.dict(os.environ, {"GEMINI_API_KEYS": "gem_e1,gem_e2", "GEMINI_API_KEY": ""}, clear=False):
            with patch("app.media_studio.httpx.post", side_effect=fake_gemini_post):
                res_gem = media_studio.enhance_visual_prompt(
                    prompt="Hanumanji in Himalayas",
                    style_preset="photorealistic_mythology",
                    aspect_ratio="9:16",
                )
        self.assertEqual(res_gem["provider"], "Gemini")
        self.assertEqual(res_gem["model"], "gemini-2.5-flash")
        self.assertIn("Hanuman", res_gem["enhanced_prompt"])
        self.assertIn("gemini-3.5-flash", enh_calls[0][0])
        self.assertEqual(enh_calls[1][1], "gem_e1")
        self.assertEqual(enh_calls[2][1], "gem_e2")

        # 2. Local fallback when Gemini key is absent
        with patch.dict(os.environ, {"GEMINI_API_KEYS": "", "GEMINI_API_KEY": ""}, clear=False):
            res_local = media_studio.enhance_image_prompt(
                prompt="Ganga Aarti at Dashashwamedh Ghat",
                style_preset="cinematic_documentary",
                aspect_ratio="16:9",
            )
        self.assertEqual(res_local["provider"], "Builtin Prompt Enhancer")
        self.assertIn("Ganga Aarti", res_local["enhanced_prompt"])
        self.assertIn("Cinematic Documentary", res_local["enhanced_prompt"])

    def test_upscale_studio_image_hf_space_and_local_fallback(self):
        sample_png = b"\x89PNG\r\n\x1a\n" + b"\x33" * 400
        upscaled_png = b"\x89PNG\r\n\x1a\n" + b"\x44" * 900
        src_b64 = "data:image/png;base64," + base64.b64encode(sample_png).decode("ascii")

        with patch("app.media_studio._try_hf_realesrgan_upscale", return_value=(upscaled_png, "image/png", "ai-forever/Real-ESRGAN")):
            res_hf = media_studio.upscale_studio_image(image_data=src_b64, scale=4)
        self.assertEqual(res_hf["provider"], "Hugging Face Real-ESRGAN")
        self.assertEqual(res_hf["scale"], 4)
        self.assertEqual(base64.b64decode(res_hf["image_data"]), upscaled_png)

        # Fallback to local crisp upscaler (ffmpeg Lanczos+unsharp mocked when Pillow unavailable)
        def fake_ff_upscale(cmd, capture_output=True, text=True, timeout=60):
            Path(cmd[-1]).write_bytes(upscaled_png)
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        with patch("app.media_studio._try_hf_realesrgan_upscale", return_value=None):
            with patch.dict(sys.modules, {"PIL": None}):
                with patch("app.media_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                    with patch("app.media_studio.subprocess.run", side_effect=fake_ff_upscale) as ff_mock:
                        res_local = media_studio.upscale_studio_image(image_data=src_b64, scale=2)
        self.assertEqual(res_local["provider"], "Local Crisp Detail Upscaler")
        self.assertEqual(res_local["scale"], 2)
        self.assertIn("lanczos,unsharp", " ".join(ff_mock.call_args.args[0]))

    def test_async_animation_job_rotates_tokens_and_spaces_and_smooths_24fps(self):
        fake_img = b"\x89PNG\r\n\x1a\n" + b"\x01" * 200
        img_b64 = "data:image/png;base64," + base64.b64encode(fake_img).decode("ascii")
        fake_mp4_16 = b"\x00\x00\x00\x18ftypmp42" + b"\xaa" * 2048
        fake_mp4_24 = b"\x00\x00\x00\x18ftypmp42" + b"\xbb" * 3072

        wan_calls = []

        def fake_wan(*, space_id, hf_token, full_motion_prompt, duration_seconds, seed, **kwargs):
            wan_calls.append((space_id, hf_token, full_motion_prompt, duration_seconds, seed))
            # Primary space + first token fails with 429; second token succeeds
            if hf_token == "hf_t1":
                import httpx

                req = httpx.Request("POST", "https://example.invalid")
                resp = httpx.Response(429, text="ZeroGPU quota reached", request=req)
                raise httpx.HTTPStatusError("429", request=req, response=resp)
            return fake_mp4_16

        ffmpeg_24_calls = []

        def fake_ff_24(cmd, capture_output=True, text=True, timeout=180):
            ffmpeg_24_calls.append(cmd)
            Path(cmd[-1]).write_bytes(fake_mp4_24)
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        with patch.dict(
            os.environ,
            {
                "HF_TOKENS": "hf_t1,hf_t2,hf_t3,hf_t4,hf_t5",
                "HF_VIDEO_SPACES": "zerogpu-aoti/wan2-2-fp8da-aoti-faster,Wan-AI/Wan2.2-I2V-A14B",
            },
            clear=False,
        ):
            with patch("app.media_studio._run_wan_space_once", side_effect=fake_wan):
                with patch("app.media_studio._find_ffmpeg_exe", return_value="/usr/bin/ffmpeg"):
                    with patch("app.media_studio.subprocess.run", side_effect=fake_ff_24):
                        submitted = media_studio.submit_video_animation_job(
                            image_data=img_b64,
                            motion_prompt="Diyas glow softly as breeze lifts silk shawl",
                            camera_motion="orbit_around_deity",
                            duration_seconds=5.5,
                            fps=24,
                            motion_strength=0.8,
                            seed=99,
                            project_id="proj-1",
                            scene_number=2,
                        )
                        self.assertEqual(submitted["status"], "queued")
                        self.assertTrue(submitted["job_id"].startswith("anim-"))
                        self.assertEqual(submitted["poll_url"], f"/api/studio/jobs/{submitted['job_id']}")

                        final = None
                        for _ in range(80):
                            final = media_studio.poll_studio_job(submitted["job_id"])
                            if final and final["status"] in ("succeeded", "failed"):
                                break
                            time.sleep(0.03)

        self.assertIsNotNone(final)
        self.assertEqual(final["status"], "succeeded")
        self.assertEqual(final["fps"], 24)
        self.assertEqual(final["duration_seconds"], 5.5)
        self.assertIsNone(final["video_data"])
        self.assertEqual(final["video_url"], f"/api/studio/jobs/{submitted['job_id']}/video")
        streamed = media_studio.get_studio_job_video_file(submitted["job_id"])
        self.assertIsNotNone(streamed)
        self.assertEqual(streamed[0].read_bytes(), fake_mp4_24)
        self.assertEqual(streamed[1], "video/mp4")
        self.assertEqual(media_studio._MAX_STUDIO_JOBS, 12)
        self.assertEqual(media_studio._STUDIO_JOB_TTL_SECONDS, 1200)
        self.assertEqual(len(wan_calls), 2)
        self.assertEqual(wan_calls[0][1], "hf_t1")
        self.assertEqual(wan_calls[1][1], "hf_t2")
        self.assertIn("semicircular camera orbit", wan_calls[1][2])
        self.assertTrue(any("minterpolate=fps=24" in " ".join(c) for c in ffmpeg_24_calls))

        with patch.dict(os.environ, {"NVIDIA_API_KEY": "nv_ok", "GEMINI_API_KEY": "gem_ok", "HF_TOKENS": "hf_a hf_b;hf_c,hf_d"}, clear=False):
            status = media_studio.get_studio_media_status()
        self.assertTrue(status["ai_video_async_jobs"])
        self.assertTrue(status["nvidia_configured"])
        self.assertTrue(status["gemini_image_configured"])
        self.assertTrue(status["pollinations_configured"])
        self.assertTrue(status["hf_tokens_configured"])
        self.assertEqual(status["provider"], "NVIDIA NIM")
        self.assertEqual([c["id"] for c in status["image_model_choices"]], ["auto", "gemini_imagen", "nvidia", "cloudflare", "pollinations"])
        self.assertEqual(len(status["hf_image_spaces"]), 3)
        self.assertEqual(len(status["style_presets"]), 7)
        self.assertIn("flat_2d_storybook", [p["id"] for p in status["style_presets"]])
        self.assertEqual(status["aspect_ratios"], ["9:16", "16:9", "1:1", "4:5"])
        self.assertEqual(len(status["image_model_choices"]), 5)
        self.assertEqual(len(status["video_engine_choices"]), 3)

    def test_flagship_2026_image_model_choices_and_ltx2_video_engine(self):
        fake_png = b"\x89PNG\r\n\x1a\n" + b"\x22" * 512
        fake_mp4 = b"\x00\x00\x00\x18ftypmp42" + b"\xcc" * 2048
        img_b64 = "data:image/png;base64," + base64.b64encode(fake_png).decode("ascii")

        # 1. Verify FLUX.1-schnell and deprecated SDXL-base-1.0 are excluded from HF Router default chain
        with patch.dict(os.environ, {"HF_IMAGE_MODELS": "black-forest-labs/FLUX.1-schnell,black-forest-labs/FLUX.1-dev", "HF_IMAGE_SPACES": "", "HF_TOKENS": "hf_a,hf_b"}, clear=False):
            self.assertNotIn("black-forest-labs/FLUX.1-schnell", media_studio.hf_image_models("auto_best"))
            self.assertIn("black-forest-labs/FLUX.1-schnell", media_studio.hf_image_models("flux_1_schnell"))
        with patch.dict(os.environ, {"HF_IMAGE_MODELS": "", "HF_IMAGE_SPACES": "", "HF_TOKENS": "hf_a,hf_b"}, clear=False):
            default_chain = media_studio.hf_image_models()
            self.assertEqual(
                default_chain,
                [
                    "black-forest-labs/FLUX.1-dev",
                    "Qwen/Qwen-Image",
                    "stabilityai/stable-diffusion-3.5-large",
                ],
            )
            self.assertNotIn("stabilityai/stable-diffusion-xl-base-1.0", default_chain)
            self.assertEqual(
                media_studio.hf_image_spaces("auto_best"),
                [
                    "Qwen/Qwen-Image-2512",
                    "Qwen/Qwen-Image",
                    "black-forest-labs/FLUX.1-dev",
                ],
            )
            self.assertEqual(media_studio.hf_image_spaces("qwen_image_2512"), ["Qwen/Qwen-Image-2512"])
            self.assertEqual(media_studio.hf_image_models("qwen_image_2512"), [])
            self.assertEqual(
                media_studio.hf_image_models("flux_2_dev")[:2],
                ["black-forest-labs/FLUX.1-dev", "stabilityai/stable-diffusion-3.5-large"],
            )

            called_urls = []

            def fake_hf_direct(url, headers=None, json=None, timeout=None, data=None, files=None):
                called_urls.append(url)
                return _FakeHttpxResponse(status_code=200, content=fake_png, headers={"content-type": "image/png"})

            import tempfile

            qwen_schema = {
                "named_endpoints": {
                    "/infer": {
                        "parameters": [
                            {"parameter_name": "prompt", "label": "Prompt", "component": "Textbox", "python_type": {"type": "str"}},
                            {"parameter_name": "seed", "label": "Seed", "component": "Slider", "parameter_has_default": True, "parameter_default": 0, "python_type": {"type": "float"}},
                            {"parameter_name": "randomize_seed", "label": "Randomize seed", "component": "Checkbox", "parameter_has_default": True, "parameter_default": True, "python_type": {"type": "bool"}},
                            {"parameter_name": "aspect_ratio", "label": "Aspect ratio (width:height)", "component": "Radio", "parameter_has_default": True, "parameter_default": "16:9", "type": {"enum": ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"]}},
                            {"parameter_name": "guidance_scale", "label": "Guidance scale", "component": "Slider", "parameter_has_default": True, "parameter_default": 4.0, "python_type": {"type": "float"}},
                            {"parameter_name": "num_inference_steps", "label": "Number of inference steps", "component": "Slider", "parameter_has_default": True, "parameter_default": 50, "python_type": {"type": "float"}},
                            {"parameter_name": "prompt_enhance", "label": "Prompt Enhance", "component": "Checkbox", "parameter_has_default": True, "parameter_default": True, "python_type": {"type": "bool"}},
                        ]
                    }
                }
            }
            qwen_submits = []
            with tempfile.TemporaryDirectory() as qtmp:
                out_qwen_png = Path(qtmp) / "qwen_out.png"
                out_qwen_png.write_bytes(fake_png)

                class FakeQwenClient:
                    def __init__(self, space_id="", token=None):
                        self.space_id = space_id

                    def view_api(self, return_format="dict"):
                        return qwen_schema

                    def submit(self, *args, api_name=None):
                        qwen_submits.append((self.space_id, api_name, args))
                        return SimpleNamespace(done=lambda: True, result=lambda timeout=None: (str(out_qwen_png), 42))

                    def close(self):
                        pass

                with patch.dict(os.environ, {"CLOUDFLARE_ACCOUNT_ID": "cf_acc", "CLOUDFLARE_API_TOKEN": "cf_tok"}, clear=False):
                    with patch(
                        "app.media_studio.create_gradio_client",
                        side_effect=lambda space_id, hf_token=None: FakeQwenClient(space_id, hf_token),
                    ):
                        res_qwen = media_studio.generate_studio_image(
                            prompt="Ganesha writing Mahabharata",
                            aspect_ratio="4:5",
                            seed=108,
                            model_choice="qwen_image_2512",
                        )
                    with patch("app.media_studio.httpx.post", side_effect=fake_hf_direct):
                        res_flux2 = media_studio.generate_studio_image(
                            prompt="Kailash dawn",
                            model_choice="flux_2_dev",
                        )
        self.assertEqual(res_qwen["model"], "Qwen/Qwen-Image-2512")
        self.assertEqual(res_qwen["provider"], "Hugging Face ZeroGPU")
        self.assertFalse(res_qwen["fallback_used"])
        self.assertEqual(qwen_submits[0][0], "Qwen/Qwen-Image-2512")
        self.assertEqual(qwen_submits[0][1], "/infer")
        self.assertIn("Ganesha writing Mahabharata", qwen_submits[0][2][0])
        self.assertEqual(qwen_submits[0][2][3], "3:4")
        self.assertLessEqual(qwen_submits[0][2][5], 28)
        self.assertIs(qwen_submits[0][2][6], False)
        self.assertEqual(res_flux2["model"], "black-forest-labs/FLUX.1-dev")
        self.assertFalse(res_flux2["fallback_used"])
        self.assertIn("black-forest-labs/FLUX.1-dev", called_urls[0])

        # 2. Verify LTX-2.5 / LTX-2 vs Wan 2.2 engine ordering & schema-inspected execution
        with patch.dict(os.environ, {"HF_VIDEO_SPACE": "", "HF_VIDEO_SPACES": "", "HF_TOKENS": "hf_v1,hf_v2"}, clear=False):
            ltx_order = media_studio.hf_video_spaces("ltx_2_5_motion")
            wan_order = media_studio.hf_video_spaces("wan_2_2_realism")
            self.assertEqual(ltx_order[0], "Lightricks/LTX-2")
            self.assertEqual(wan_order[0], "zerogpu-aoti/wan2-2-fp8da-aoti-faster")

            ltx_schema = {
                "named_endpoints": {
                    "/image_to_video": {
                        "parameters": [
                            {"parameter_name": "input_image", "component": "Image"},
                            {"parameter_name": "prompt", "component": "Textbox"},
                            {"parameter_name": "duration", "component": "Slider"},
                            {"parameter_name": "seed", "component": "Number"},
                        ]
                    }
                }
            }
            submits = []
            import tempfile

            with tempfile.TemporaryDirectory() as tmp:
                out_vid = Path(tmp) / "ltx_out.mp4"
                out_vid.write_bytes(fake_mp4)

                class FakeLtxClient:
                    def __init__(self, space_id="", token=None):
                        self.space_id = space_id

                    def view_api(self, return_format="dict"):
                        return ltx_schema

                    def submit(self, *args, api_name=None):
                        submits.append((self.space_id, api_name, args))
                        return SimpleNamespace(done=lambda: True, result=lambda timeout=None: str(out_vid))

                    def close(self):
                        pass

                with patch("app.media_studio.create_gradio_client", side_effect=lambda space_id, hf_token=None: FakeLtxClient(space_id, hf_token)):
                    sub = media_studio.submit_video_animation_job(
                        image_data=img_b64,
                        motion_prompt="Diyas flicker softly around temple idol",
                        camera_motion="crane_tilt_up",
                        video_engine="ltx_2_5_motion",
                        duration_seconds=4.5,
                        fps=16,
                        seed=77,
                    )
                    final = None
                    for _ in range(80):
                        final = media_studio.poll_studio_job(sub["job_id"])
                        if final and final["status"] in ("succeeded", "failed"):
                            break
                        time.sleep(0.02)

        self.assertIsNotNone(final)
        self.assertEqual(final["status"], "succeeded")
        self.assertEqual(final["model"], "LTX-2.5 / LTX-2 I2V")
        self.assertEqual(final["video_engine"], "ltx_2_5_motion")
        self.assertEqual(submits[0][0], "Lightricks/LTX-2")
        self.assertEqual(submits[0][1], "/image_to_video")
        self.assertIn("crane tilt upward", submits[0][2][1])


@unittest.skipUnless(HAS_FASTAPI, "FastAPI/Pydantic dependencies are required for route integration tests")
class MediaStudioFastAPITests(unittest.TestCase):
    def test_media_status_and_standalone_endpoints(self):
        from app.main import SceneImageRequest, media_status

        info = media_status()
        self.assertTrue(info["ai_video_async_jobs"])
        self.assertIn("9:16", info["aspect_ratios"])

        for explicit_choice in ("qwen_image_2512", "flux_2_dev"):
            req = SceneImageRequest(prompt="Devotional sunrise diya", model_choice=explicit_choice)
            self.assertEqual(req.model_choice, explicit_choice)

        for legacy_choice in ("flux_1_dev", "flux_1_schnell"):
            req = SceneImageRequest(prompt="Devotional sunrise diya", model_choice=legacy_choice)
            self.assertEqual(req.model_choice, "auto")


if __name__ == "__main__":
    unittest.main()
