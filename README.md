# Sanatan AI Publishing System

Staging implementation on `premium-upgrade`. The `main` branch remains unchanged.

## Design and media pipeline
- 1080x1920 (9:16) devotional poster and Reel canvas.
- No OpenAI API or paid image-generation API is called by this workflow.
- Artwork uses a local background for each slot. If a custom background is added under `assets/devotional-backgrounds/`, it is used instead:
  - `panchang.png`, `mahadev.png`, `hanuman.png`, `durga.png`, `sanatan.png`
  - PNG, JPG or WEBP are supported.
- Panchang composition uses a deep maroon/black and antique-gold information panel, the devotional background, and the repository's original brand photograph composited as a photo.
- Original brand photo is not sent to an image model or overwritten; SHA-256 is checked before and after poster rendering. The photo is resized to fit the design, so inspect the final framing.
- Hindi text and Hindi narration are still generated through the configured Gemini API. Gemini usage may have free-tier limits or charges depending on the account/project; this workflow does not guarantee free API access.
- FFmpeg creates a 1080x1920, 30 FPS Reel with slow cinematic movement, subtle golden particles, a generated ambient/bell bed, fades and loudness normalization.
- Five daily IST slots: 07:00, 10:00, 13:00, 17:00 and 20:00.
- Retries, media QA, JSON publishing records and error logs.
- GitHub Actions artifacts retained for 30 days.

## Required Actions secrets
- `GEMINI_API_KEY`
- `FACEBOOK_PAGE_ACCESS_TOKEN` (only for live publishing)
- `SANATAN_PANCHANG_API_KEY` (Panchang slot only)

## Safe manual test
On `premium-upgrade`, open **Actions → Sanatan AI Content Generator → Run workflow**. Select a slot and leave **Safe test only** checked. This generates the media and skips Facebook publishing. Inspect the Actions artifact before any live publishing.

## Music
The current soundtrack is a generated ambient/bell bed, not a commercial bhajan recording. To add a bhajan without API cost, upload an original or properly licensed audio file and configure it in the Reel pipeline. Do not use copyrighted recordings without permission.

## Release gate
Do not merge into `main` or enable live publishing until the dry-run poster, narration, video, Panchang facts and visual quality have been checked. Scheduled runs execute from the default branch, not this staging branch.
