FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOME=/tmp \
    TMPDIR=/tmp \
    SANATAN_STUDIO_DB=/app/data/studio.db \
    PORT=8000

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libsndfile1 \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Optional offline TTS engine; provide PIPER_MODEL_PATH and its ONNX voice file at runtime.
RUN pip install --no-cache-dir piper-tts

COPY . .

RUN mkdir -p /app/voices /app/temp /app/data /tmp/sanatan_dl_temp /tmp/sanatan_extract_audio \
    && chmod -R 777 /app /tmp

EXPOSE 8000

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
