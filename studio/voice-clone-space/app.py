from __future__ import annotations

import json
import os
import re
import tempfile
import time
import unicodedata
import uuid
from pathlib import Path

import gradio as gr
import librosa
import numpy as np
import soundfile as sf
import spaces
import torch
from fastapi import BackgroundTasks, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from transformers import AutoModel

ENGINE_MODE = os.getenv("VOICE_CLONE_ENGINE", "auto").strip().lower()
INDICF5_MODEL_ID = os.getenv("INDICF5_MODEL_ID", "ai4bharat/IndicF5").strip()
QWEN3_TTS_MODEL_ID = os.getenv("QWEN3_TTS_MODEL_ID", "Qwen/Qwen3-TTS-12Hz-1.7B-Base").strip()
CHATTERBOX_MODEL_ID = os.getenv("CHATTERBOX_MODEL_ID", "ResembleAI/chatterbox").strip()

SPACE_DIR = Path(__file__).resolve().parent
VOICES_DIR = SPACE_DIR / "voices"
OUTPUT_DIR = Path(tempfile.gettempdir()) / "sanatan_voice_clone_outputs"
OUTPUT_TTL_SECONDS = 1200

_models_cache: dict[str, object] = {}

_COMMON_TODDLER_WORDS = (
    ("अरे", "अले"),
    ("घर", "घल"),
    ("मेरा", "मेला"),
    ("मेरी", "मेली"),
    ("मेरे", "मेले"),
    ("तेरा", "तेला"),
    ("तेरी", "तेली"),
    ("हमारा", "हमाला"),
    ("तुम्हारा", "तुम्हाला"),
    ("प्यारा", "प्याला"),
    ("प्यारी", "प्याली"),
    ("बन्दर", "बंदल"),
    ("बंदर", "बंदल"),
    ("सुन्दर", "सुंदल"),
    ("सुंदर", "सुंदल"),
)

_AGE_2_EXTRA_TODDLER_WORDS = (
    ("राजा", "लाजा"),
    ("रोटी", "लोटी"),
)


def _prune_old_outputs(max_age_seconds: int = OUTPUT_TTL_SECONDS) -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    now = time.time()
    for item in OUTPUT_DIR.glob("*.wav"):
        try:
            if (now - item.stat().st_mtime) > max_age_seconds:
                item.unlink(missing_ok=True)
        except OSError:
            pass


def format_toddler_hindi(
    text: str,
    *,
    preset_id: str = "",
    articulation_enabled: bool = True,
) -> str:
    cleaned = unicodedata.normalize("NFC", text or "")
    cleaned = re.sub(r"[\u200b-\u200f\u202a-\u202e\u2060\ufeff]", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return ""
    if articulation_enabled:
        pairs = list(_COMMON_TODDLER_WORDS)
        if "girl_2" in (preset_id or "").lower():
            pairs.extend(_AGE_2_EXTRA_TODDLER_WORDS)
        for src, dst in pairs:
            pattern = re.compile(rf"(?<![\u0900-\u097fA-Za-z0-9_]){re.escape(src)}(?![\u0900-\u097fA-Za-z0-9_])")
            cleaned = pattern.sub(dst, cleaned)
    cleaned = re.sub(r",\s*(?!\.\.\.)", "... ", cleaned)
    cleaned = re.sub(r"(?<!\.\.\.)\s+(और|फिर|लेकिन|तो|क्योंकि)\s+", r"... \1 ", cleaned)
    cleaned = re.sub(r"\.{4,}", "...", cleaned)
    return cleaned.strip()


def _load_presets() -> dict[str, dict]:
    manifest = VOICES_DIR / "manifest.json"
    if not manifest.is_file():
        return {}
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        out = {}
        for row in data.get("presets", []):
            if isinstance(row, dict) and row.get("id"):
                out[str(row["id"])] = row
        return out
    except Exception:
        return {}


PRESETS_BY_ID = _load_presets()


def get_engine_and_model():
    engine = ENGINE_MODE if ENGINE_MODE in ("indicf5", "qwen3_tts", "chatterbox") else "indicf5"
    if engine == "qwen3_tts":
        if "qwen3_tts" not in _models_cache:
            try:
                from qwen_tts import Qwen3TTSModel  # type: ignore

                _models_cache["qwen3_tts"] = Qwen3TTSModel.from_pretrained(
                    QWEN3_TTS_MODEL_ID,
                    device_map="cuda:0" if torch.cuda.is_available() else "cpu",
                    dtype=torch.bfloat16 if torch.cuda.is_available() else torch.float32,
                )
            except Exception:
                engine = "indicf5"
        if engine == "qwen3_tts":
            return "qwen3_tts", _models_cache["qwen3_tts"]

    if engine == "chatterbox":
        if "chatterbox" not in _models_cache:
            try:
                from chatterbox.mtl_tts import ChatterboxMultilingualTTS  # type: ignore

                _models_cache["chatterbox"] = ChatterboxMultilingualTTS.from_pretrained(
                    device="cuda" if torch.cuda.is_available() else "cpu"
                )
            except Exception:
                engine = "indicf5"
        if engine == "chatterbox":
            return "chatterbox", _models_cache["chatterbox"]

    if "indicf5" not in _models_cache:
        model = AutoModel.from_pretrained(
            INDICF5_MODEL_ID,
            trust_remote_code=True,
            torch_dtype=torch.float32,
        )
        if torch.cuda.is_available():
            model = model.to("cuda")
        model.eval()
        _models_cache["indicf5"] = model
    return "indicf5", _models_cache["indicf5"]


def _resolve_reference(reference_audio, reference_text: str, preset_id: str) -> tuple[str, str]:
    preset = PRESETS_BY_ID.get((preset_id or "").strip())
    resolved_audio = reference_audio
    resolved_text = (reference_text or "").strip()
    if (not resolved_audio or not Path(str(resolved_audio)).is_file()) and preset:
        rel = str(preset.get("reference_audio") or f"{preset['id']}/reference.wav")
        candidate = VOICES_DIR / rel
        if candidate.is_file():
            resolved_audio = str(candidate)
        if not resolved_text:
            resolved_text = str(preset.get("reference_text") or "")
    if not resolved_audio or not Path(str(resolved_audio)).is_file():
        raise gr.Error("Please upload a clean reference audio sample (or bundle voices/<preset_id>/reference.wav).")
    if len(resolved_text) < 2:
        raise gr.Error("Please enter the exact transcript spoken in the reference sample.")
    if Path(str(resolved_audio)).stat().st_size > 15 * 1024 * 1024:
        raise gr.Error("Voice sample must be 15 MB or smaller.")
    return str(resolved_audio), resolved_text


@spaces.GPU(duration=120)
def _synthesize_to_output_file(
    text: str,
    reference_audio,
    reference_text: str,
    speed: float = 1.0,
    expressiveness: float = 0.78,
    preset_id: str = "",
    toddler_articulation: bool = False,
) -> str:
    if not text or not text.strip():
        raise gr.Error("Please enter the narration text.")
    ref_src, ref_txt = _resolve_reference(reference_audio, reference_text, preset_id)
    spoken_text = (
        format_toddler_hindi(text, preset_id=preset_id, articulation_enabled=bool(toddler_articulation))
        if (toddler_articulation or "toddler" in (preset_id or "").lower())
        else unicodedata.normalize("NFC", text.strip())
    )
    eff_speed = max(0.80, min(1.20, float(speed or 1.0)))
    eff_expr = max(0.0, min(1.0, float(expressiveness if expressiveness is not None else 0.78)))

    _prune_old_outputs()
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    output_path = OUTPUT_DIR / f"cloned_{uuid.uuid4().hex}.wav"

    engine_name, model = get_engine_and_model()
    with tempfile.TemporaryDirectory(prefix="sanatan_vc_ref_") as ref_tmp:
        ref_path = str(Path(ref_tmp) / "reference_24k.wav")
        audio, _ = librosa.load(ref_src, sr=24000, mono=True)
        sf.write(ref_path, audio, 24000)

        with torch.inference_mode():
            if engine_name == "qwen3_tts":
                wavs, sr = model.generate_voice_clone(
                    text=spoken_text,
                    language="Hindi",
                    ref_audio=ref_path,
                    ref_text=ref_txt,
                )
                generated = np.asarray(wavs[0], dtype=np.float32)
            elif engine_name == "chatterbox":
                wav = model.generate(
                    spoken_text,
                    language_id="hi",
                    audio_prompt_path=ref_path,
                    exaggeration=0.35 + 0.55 * eff_expr,
                    cfg_weight=0.45,
                )
                generated = wav.squeeze().detach().cpu().numpy().astype(np.float32)
                sr = int(getattr(model, "sr", 24000))
            else:
                generated = model(spoken_text, ref_audio_path=ref_path, ref_text=ref_txt)
                sr = 24000

    generated = np.asarray(generated)
    if generated.dtype == np.int16:
        generated = generated.astype(np.float32) / 32768.0
    generated = np.squeeze(generated).astype(np.float32)
    if generated.ndim != 1 or generated.size == 0:
        raise gr.Error("The model returned empty audio. Please try a clearer sample.")

    # Gentle formant-preserving time-stretch only if speed diverges noticeably from 1.0 (zero pitch shift).
    if abs(eff_speed - 1.0) >= 0.03:
        generated = librosa.effects.time_stretch(generated, rate=eff_speed).astype(np.float32)

    sf.write(str(output_path), generated, sr)
    return str(output_path)


def generate_voice(
    text,
    reference_audio,
    reference_text,
    speed=1.0,
    expressiveness=0.78,
    preset_id="",
    toddler_articulation=False,
):
    return _synthesize_to_output_file(
        text,
        reference_audio,
        reference_text,
        speed=speed,
        expressiveness=expressiveness,
        preset_id=preset_id,
        toddler_articulation=toddler_articulation,
    )


preset_choices = [("", "Custom Upload Only")] + [(pid, row.get("name", pid)) for pid, row in PRESETS_BY_ID.items()]

with gr.Blocks(title="Sanatan Hindi Zero-Shot Voice Clone") as demo:
    gr.Markdown(
        "# Sanatan Hindi Zero-Shot Voice Clone\n"
        "Expressive Hindi voice cloning (AI4Bharat IndicF5 / Qwen3-TTS / Chatterbox Multilingual) supporting "
        "natural **Hindi Toddler Boy (3–4 yrs)** & **Toddler Baby Girl (2 yrs)** voice cloning without robotic pitch-shifting."
    )
    with gr.Row():
        with gr.Column():
            preset_id = gr.Dropdown(label="Curated Voice Preset (Optional)", choices=preset_choices, value="")
            text = gr.Textbox(label="Narration text (Hindi / Hinglish)", lines=5)
            reference_audio = gr.Audio(label="Reference voice sample (WAV/MP3)", type="filepath")
            reference_text = gr.Textbox(label="Exact transcript of the sample", lines=2)
            with gr.Row():
                speed = gr.Slider(label="Speed", minimum=0.80, maximum=1.20, step=0.05, value=1.0)
                expressiveness = gr.Slider(label="Expressiveness", minimum=0.0, maximum=1.0, step=0.05, value=0.78)
            toddler_articulation = gr.Checkbox(label="Toddler Articulation Mode (अरे -> अले, breath pauses ...)", value=False)
            run = gr.Button("Generate Natural Cloned Voice", variant="primary")
        with gr.Column():
            result = gr.Audio(label="Cloned voice output", type="filepath")
    run.click(
        generate_voice,
        inputs=[text, reference_audio, reference_text, speed, expressiveness, preset_id, toddler_articulation],
        outputs=result,
        api_name="generate",
    )


_fastapi_app = getattr(getattr(demo, "server", None), "app", None) or getattr(demo, "app", None)
if _fastapi_app is not None:
    @_fastapi_app.post("/api/clone")
    async def clone_api(
        background_tasks: BackgroundTasks,
        text: str = Form(..., min_length=1, max_length=12000),
        reference_text: str = Form("", max_length=3000),
        speed: float = Form(1.0),
        expressiveness: float = Form(0.78),
        preset_id: str = Form(""),
        toddler_articulation: str = Form("false"),
        reference_audio: UploadFile | None = File(None),
    ):
        tmp_dir = Path(tempfile.mkdtemp(prefix="sanatan_api_ref_"))
        ref_path = None
        try:
            if reference_audio is not None:
                raw = await reference_audio.read()
                if raw:
                    suffix = Path(reference_audio.filename or "ref.wav").suffix or ".wav"
                    ref_path = tmp_dir / f"ref{suffix}"
                    ref_path.write_bytes(raw)
            out_path = _synthesize_to_output_file(
                text=text,
                reference_audio=str(ref_path) if ref_path else None,
                reference_text=reference_text,
                speed=speed,
                expressiveness=expressiveness,
                preset_id=preset_id,
                toddler_articulation=(toddler_articulation.lower() == "true"),
            )
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        finally:
            background_tasks.add_task(lambda d: __import__("shutil").rmtree(d, ignore_errors=True), str(tmp_dir))

        def _cleanup_output(p: str) -> None:
            try:
                Path(p).unlink(missing_ok=True)
            except OSError:
                pass

        background_tasks.add_task(_cleanup_output, out_path)
        return FileResponse(out_path, media_type="audio/wav", filename="cloned-voice.wav")


if __name__ == "__main__":
    demo.queue(max_size=8).launch()
