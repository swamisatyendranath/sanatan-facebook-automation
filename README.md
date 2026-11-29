# Sanatan AI Publishing System

Staging implementation on `premium-upgrade`. The `main` branch remains unchanged.

## Current staging design
- 1080x1920 (9:16) full-height devotional poster and Reel canvas.
- Gemini image generation creates a separate devotional background for Panchang, Mahadev, Hanuman, Durga and Sanatan slots.
- Panchang composition uses a dark maroon/red and antique-gold information panel, devotional artwork, and the repository's original brand photograph composited as a photo.
- Original brand photo is not sent to the image-generation model or overwritten; SHA-256 is checked before and after poster rendering.
- Hindi narration generated with Gemini TTS fallback.
- FFmpeg 1080x1920, 30 FPS Reel with slow cinematic movement, golden particle overlay, ambient/bell bed, fades and loudness normalization.
- Five daily IST slots: 07:00, 10:00, 13:00, 17:00 and 20:00.
- Gemini text fallback, retries, media QA, JSON publishing records and error logs.
- GitHub Actions artifacts retained for 30 days.

## Required Actions secrets
- `GEMINI_API_KEY`
- `FACEBOOK_PAGE_ACCESS_TOKEN`
- `SANATAN_PANCHANG_API_KEY` (Panchang slot only)

## Safe manual test
On `premium-upgrade`, open **Actions → Sanatan AI Content Generator → Run workflow**. Select a slot and leave **Safe test only** checked. This generates poster, AI artwork, Hindi narration and Reel, but skips Facebook publishing. Inspect the downloaded Actions artifact before any live publishing.

## Important limitations before production
- The image model `gemini-2.5-flash-image` must be enabled for the Gemini API key and have quota. The workflow will fail clearly if no image is returned.
- The current soundtrack is a generated ambient/bell bed, not a licensed bhajan recording. Add a properly licensed/original devotional music file before claiming a bhajan soundtrack.
- AI artwork is generated per run; the Panchang facts come from the configured Panchang API. Check the rendered text and timings before publishing.
- The original photo file remains untouched, but the poster scales/crops it to fit the layout; inspect the face framing in the QA artifact.

## Release gate
Do not merge into `main` or enable live publishing until the dry-run poster, audio, video, factual Panchang fields and image model access have been checked. Scheduled runs execute from the default branch, not this staging branch.
