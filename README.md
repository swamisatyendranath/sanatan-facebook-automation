# Sanatan AI Publishing System

This is the staging implementation on the `premium-upgrade` branch.

## Upgrade contents
- Consistent 1080x1350 premium Panchang and devotional posters.
- Uses the repository's original brand photograph as a fixed source asset. Its SHA-256 is checked before and after rendering. The photo is not passed to a generative image model.
- Gemini-generated Hindi narration with retry and TTS model fallback.
- FFmpeg 1080x1920, 30 FPS Reels with slow zoom, golden particle overlay, ambient audio bed, fade transitions and loudness normalization.
- Five daily IST slots: 07:00, 10:00, 13:00, 17:00 and 20:00.
- Gemini text-model fallback and bounded retries.
- Poster image verification, WAV validation, FFprobe stream/dimension/FPS/duration checks, and full FFmpeg decode check.
- JSON per-slot publishing records, JSONL success history and failure logs.
- GitHub Actions media/QA artifacts retained for 30 days.

## Required Actions secrets
- `GEMINI_API_KEY`
- `FACEBOOK_PAGE_ACCESS_TOKEN`
- `SANATAN_PANCHANG_API_KEY` (Panchang slot only)

## Manual test
Choose the `premium-upgrade` branch in GitHub Actions, open **Sanatan AI Content Generator**, and select one slot. Manual execution publishes to the configured Facebook Page. Use it only when you intend to publish.

## Staging safety
Scheduled GitHub Actions execute from the repository's default branch, not from this staging branch. Do not merge this branch into `main` until a manual test confirms the generated poster, Hindi audio, Reel playback, Meta publishing, and retained QA evidence. The workflow stores suggested pinned-comment text but does not automatically pin comments.
