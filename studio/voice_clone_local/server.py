from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

app = FastAPI(title='Sanatan Local Voice Clone', version='1.0.0')
app.add_middleware(CORSMiddleware, allow_origins=['*'], allow_methods=['GET', 'POST', 'OPTIONS'], allow_headers=['*'])
MAX_BYTES = 15 * 1024 * 1024
ALLOWED_SUFFIXES = {'.wav', '.mp3', '.m4a', '.mp4', '.mpeg'}

@app.get('/health')
def health():
    return {'status': 'ok', 'engine': 'AI4Bharat IndicF5 via indic-voice', 'local_only': True}

@app.post('/api/clone')
async def clone_voice(background_tasks: BackgroundTasks, reference_audio: UploadFile = File(...), reference_text: str = Form(..., min_length=2, max_length=3000), text: str = Form(..., min_length=1, max_length=12000), language: str = Form('Hindi'), consent: str = Form(...)):
    if consent.lower() != 'true':
        raise HTTPException(400, 'Voice owner permission confirmation is required.')
    if language not in {'Hindi', 'English', 'Hinglish'}:
        raise HTTPException(400, 'Unsupported language.')
    suffix = Path(reference_audio.filename or 'voice.wav').suffix.lower()
    if suffix not in ALLOWED_SUFFIXES:
        raise HTTPException(400, 'Use WAV, MP3 or M4A audio.')
    raw = await reference_audio.read()
    if not raw or len(raw) > MAX_BYTES:
        raise HTTPException(400, 'Reference audio must be between 1 byte and 15 MB.')
    tmp_dir = Path(tempfile.mkdtemp(prefix='sanatan-voice-'))
    source = tmp_dir / ('reference' + suffix)
    output = tmp_dir / 'cloned.wav'
    try:
        source.write_bytes(raw)
        command = ['uv', 'run', 'indic-voice', 'clone', '--text', text.strip(), '--ref-voice', str(source), '--ref-text', reference_text.strip(), '--output', str(output)]
        engine_dir = Path(os.getenv('INDIC_VOICE_DIR', './indic-voice-cloning')).resolve()
        if not (engine_dir / 'pyproject.toml').exists():
            raise HTTPException(503, 'Local IndicF5 engine is not installed. Run setup_windows.bat first.')
        try:
            completed = subprocess.run(command, cwd=engine_dir, capture_output=True, text=True, timeout=900, check=False)
        except subprocess.TimeoutExpired as exc:
            raise HTTPException(504, 'Voice generation timed out. Try a shorter narration or a faster computer.') from exc
        if completed.returncode != 0 or not output.exists():
            detail = (completed.stderr or completed.stdout or 'IndicF5 generation failed.')[-1200:]
            raise HTTPException(503, 'IndicF5 could not generate audio: ' + detail)
    except Exception:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    background_tasks.add_task(shutil.rmtree, tmp_dir, True)
    return FileResponse(output, media_type='audio/wav', filename='my-voice-clone.wav')
