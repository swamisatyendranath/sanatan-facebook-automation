# Sanatan AI Publishing System

Staging implementation on `premium-upgrade`. The `main` branch remains unchanged.

## Design and media pipeline
- 1080x1920 (9:16) devotional poster and Reel canvas.
- No OpenAI API or paid image-generation API is called by this workflow.
- Artwork uses uploaded devotional backgrounds where available; the existing `assets/1795955034249.jpg` artwork is now also used as the Panchang backdrop and Mahadev artwork. If a custom background is added under `assets/devotional-backgrounds/`, it takes priority:
  - `panchang.png`, `mahadev.png`, `hanuman.png`, `durga.png`, `sanatan.png`
  - PNG, JPG or WEBP are supported.
- Panchang poster follows the approved master reference: cinematic Mahadev/Kedarnath backdrop, ornate gold masthead and title plaque, date strip, parchment-style Vedic Panchang panel, separate original creator portrait and name ribbon, plus compact sunrise/sunset and auspicious-time cards. Missing API timings are omitted rather than invented. The original portrait is not sent to an image model or altered; its SHA-256 is checked before and after rendering.
- Mahadev, Hanuman, Durga and Sanatan devotional slots intentionally omit the creator portrait: the deity/topic artwork remains the visual hero, with only a restrained title plate and devotional footer. Keep their visual pipelines separate from the Panchang master layout.
- Original brand photo is not sent to an image model or overwritten; SHA-256 is checked before and after poster rendering. The photo is resized to fit the design, so inspect the final framing.
- Hindi text and Hindi narration are still generated through the configured Gemini API. Gemini usage may have free-tier limits or charges depending on the account/project; this workflow does not guarantee free API access.
- FFmpeg currently creates a 1080x1920, 30 FPS Reel from the poster with slow movement, subtle golden particles, a generated ambient/bell sound bed, fades and loudness normalization. This is an incremental visual upgrade, not yet a multi-scene cinematic film. This is not a recorded bhajan track; use only original or properly licensed bhajan audio if one is added later.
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
The current soundtrack is a generated ambient/bell bed, not a commercial bhajan recording. Do not describe it as a bhajan. To add devotional singing without API charges, upload an original or properly licensed audio file and configure it in the Reel pipeline. Do not use copyrighted recordings without permission.

## Release gate
Do not merge into `main` or enable live publishing until the dry-run poster, narration, video, Panchang facts and visual quality have been checked. Scheduled runs execute from the default branch, not this staging branch.

## Google Flow credits (experimental local runner)
- A separate manual-only workflow is available: `.github/workflows/google-flow-credit-test.yml`.
- It uses the unofficial `@swissmarley/gflow-cli` with the user's own logged-in Chrome session on a self-hosted computer. Setup and security notes: `GOOGLE_FLOW_LOCAL_RUNNER.md`.
- It generates one test asset per run and uploads it as an artifact. It does not post to Facebook or run on a daily schedule.
