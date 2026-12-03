# Sanatan Local Voice Clone (Windows companion)

This companion runs the open-source IndicF5 zero-shot voice-cloning engine on the user's own Windows computer. Reference audio is processed locally, not sent to Render. Temporary upload files are deleted after each request.

## Requirements
- Windows 10/11, Python 3.11, Git for Windows, and internet for first setup.
- About 1.4 GB of model weights are downloaded and cached on first generation.
- NVIDIA GPU recommended. The upstream project says CPU mode works but may take about 30 seconds per sentence.
- Model access may be gated. Sign in to Hugging Face and accept AI4Bharat IndicF5 terms before generation.

## Setup
1. Download this `studio/voice_clone_local` folder onto the Windows computer (GitHub → folder → Download ZIP, or download the repository ZIP and extract it).
2. Double-click `setup_windows.bat`.
3. Double-click `start_windows.bat`.
4. Open Sanatan AI Studio on the same computer in Chrome or Edge.
5. Voice-over Studio → My Voice Clone: keep engine address `http://127.0.0.1:8765`.
6. Upload a clean 5–12 second sample of your own voice, enter the exact transcript, write the narration, and confirm consent.

## Recording tips
- Quiet room, one speaker, no music or echo.
- Use natural speaking volume and a short complete sentence.
- Hindi sample audio is best for Hindi output.
- Transcript must match the recording exactly.

## Privacy and safety
- Only clone your own voice or a voice you have explicit permission to use.
- The companion binds only to `127.0.0.1`; do not expose it to the public internet.
- Uploads are stored only in a temporary folder and removed after generation.
- Model weights are downloaded from the upstream Hugging Face model repository.

## Troubleshooting
- If the model download is denied, accept the AI4Bharat IndicF5 model terms while signed in to Hugging Face, then retry.
- If Windows cannot find `uv`, close Command Prompt and run `start_windows.bat` again after setup.
- If the browser blocks localhost access from the hosted Studio page, tell us the exact browser error; do not expose this API publicly.
- Try a short 1–2 sentence test first. CPU generation can be slow.

Upstream engine: https://github.com/hrshx3o5o6/indic-voice-cloning
IndicF5 model: https://huggingface.co/ai4bharat/IndicF5