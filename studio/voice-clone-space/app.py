import os
import tempfile
from pathlib import Path

import gradio as gr
import librosa
import numpy as np
import soundfile as sf
import spaces
import torch
from transformers import AutoModel

MODEL_ID = "ai4bharat/IndicF5"
_model = None

def get_model():
    global _model
    if _model is None:
        _model = AutoModel.from_pretrained(
            MODEL_ID,
            trust_remote_code=True,
            torch_dtype=torch.float32,
        )
        if torch.cuda.is_available():
            _model = _model.to("cuda")
        _model.eval()
    return _model

@spaces.GPU(duration=120)
def generate_voice(text, reference_audio, reference_text):
    if not text or not text.strip():
        raise gr.Error("Please enter the narration text.")
    if not reference_audio or not Path(reference_audio).is_file():
        raise gr.Error("Please upload or record your own voice sample.")
    if not reference_text or len(reference_text.strip()) < 2:
        raise gr.Error("Please enter the exact words spoken in the sample.")
    if Path(reference_audio).stat().st_size > 15 * 1024 * 1024:
        raise gr.Error("Voice sample must be 15 MB or smaller.")

    model = get_model()
    with tempfile.TemporaryDirectory() as tmp:
        ref_path = str(Path(tmp) / "reference_24k.wav")
        audio, _ = librosa.load(reference_audio, sr=24000, mono=True)
        sf.write(ref_path, audio, 24000)
        with torch.inference_mode():
            generated = model(
                text.strip(),
                ref_audio_path=ref_path,
                ref_text=reference_text.strip(),
            )
        generated = np.asarray(generated)
        if generated.dtype == np.int16:
            generated = generated.astype(np.float32) / 32768.0
        generated = np.squeeze(generated).astype(np.float32)
        if generated.ndim != 1 or generated.size == 0:
            raise gr.Error("The model returned empty audio. Please try a clearer sample.")
        output_path = str(Path(tmp) / "cloned_voice.wav")
        sf.write(output_path, generated, 24000)
        # Gradio copies the returned file into its managed output cache.
        return output_path

with gr.Blocks(title="Sanatan Voice Clone") as demo:
    gr.Markdown(
        "# Sanatan Voice Clone\n"
        "Hindi zero-shot voice cloning powered by AI4Bharat IndicF5. "
        "Use only your own voice or a voice you have explicit permission to use. "
        "Upload a clean 10–20 second recording and enter its exact transcript."
    )
    with gr.Row():
        with gr.Column():
            text = gr.Textbox(label="Narration text (Hindi)", lines=5)
            reference_audio = gr.Audio(label="Your voice sample", type="filepath")
            reference_text = gr.Textbox(label="Exact transcript of the sample", lines=3)
            run = gr.Button("Generate in my voice", variant="primary")
        with gr.Column():
            result = gr.Audio(label="Cloned voice preview", type="filepath")
    run.click(generate_voice, inputs=[text, reference_audio, reference_text], outputs=result, api_name="generate")

demo.queue(max_size=8).launch()
