---
title: Sanatan AI Studio Backend
emoji: 🕉️
colorFrom: amber
colorTo: orange
sdk: docker
app_port: 7860
pinned: false
---

# Sanatan AI Studio Backend (Hugging Face Docker Space)

FastAPI backend powering **Sanatan AI Video Studio** (Projects, Script & Storyboard, Multi-Provider Images & Animation, Voice-over Studio, Hindi Toddler Cloning, Video-to-Audio Extraction, Songs Studio, and 5 TB Google Drive Auto-Save).

## Required & Recommended Space Secrets

Add these in **Space Settings → Variables and secrets**:

- `STUDIO_ACCESS_TOKEN` (required, random string >= 32 chars)
- `GEMINI_API_KEY` (required for script planning, prompt enhancement & Gemini TTS)
- `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` (required for 5 TB Google Drive Auto-Save)
- `GOOGLE_REDIRECT_URI` (`https://<your-hf-username>-sanatan-studio-backend.hf.space/api/drive/auth/callback`)
- `GOOGLE_DRIVE_TOKEN_SECRET` (recommended so encrypted OAuth refresh tokens survive container restarts)
- `DATABASE_URL` (recommended external PostgreSQL e.g. Neon/Supabase so Projects, Plans & Drive OAuth survive Space rebuilds)
- `SONEX_API_KEY`, `VOICE_CLONE_SPACE_ID`, `VOICE_CLONE_API_URL` (for zero-shot Hindi voice cloning)
- `NVIDIA_API_KEY` / `NVIDIA_API_KEYS`, `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN`, `HF_TOKEN` / `HF_TOKENS`

## Health Checks

- `GET /health`
- `GET /api/health`
