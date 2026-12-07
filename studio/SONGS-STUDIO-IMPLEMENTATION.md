# Songs Studio — implementation and verification plan

Status: research and integration planning only. No song-generation provider has passed an end-to-end test yet.

## Product requirements
- Full devotional songs, including Hindi and Sanskrit lyrics.
- User-editable lyrics and music prompt; optional prompt/lyrics drafting helper.
- Vocals and instrumental-only generation.
- Male/female vocal direction as a prompt/style preference only until a provider exposes and verifies a dedicated voice/gender control.
- Duration selector up to 600 seconds (10 minutes), subject to provider limits and successful quality tests.
- MP3/WAV export, progress, retry, and clear provider/quota errors.
- Tablet-friendly responsive interface.
- Free-first. Never call paid providers, spend credits, or silently switch providers.

## Candidate engine: ACE-Step 1.5
Official repository documentation describes an asynchronous REST workflow:
1. POST /release_task to submit generation.
2. POST /query_result to poll the task.
3. Download the resulting audio through the returned /v1/audio URL.

The documented request fields include prompt, lyrics, thinking, vocal_language, audio_format, duration (10–600 seconds), BPM, key/scale, time signature, and model. Supported audio formats documented include MP3, WAV, FLAC, OPUS and AAC.

The model's VALID_LANGUAGES list includes hi and sa. This confirms language-code support in the code, not guaranteed pronunciation or musical quality. Hindi and Sanskrit must be auditioned before claiming quality.

## Candidate hosting paths
### A. ACE-Step public Hugging Face Space
- Public Space currently advertises ZeroGPU.
- A previous user test failed with missing model components (model, vae, text_tokenizer, text_encoder). Do not send the user back to repeat the same broken attempt without evidence of recovery.
- Public Spaces are third-party hosted infrastructure; queue, quota, initialization, and uptime can change.
- A Hugging Face account-age requirement for creating one's own ZeroGPU Space is separate from using a public Space.

### B. ACE Music cloud endpoint
- ACE-Step project README points users to acemusic.ai for hosted generation without a local GPU.
- Official ACE-Step ComfyUI integration uses https://api.acemusic.ai as its cloud API base and calls /v1/chat/completions.
- This is the first cloud path to verify for practical use.
- Before integration, verify availability, authentication, rate limits, data retention, commercial-use terms, and whether free usage is genuinely available without payment details.
- Never put an API secret in browser JavaScript. If authentication is needed, keep it in backend environment variables only.
- Do not assume the cloud service's terms are identical to the open-source model/code license.

## Integration architecture
React frontend -> existing FastAPI backend -> provider adapter -> ACE-Step-compatible service.
The browser must never call a secret-bearing provider directly.
Provider adapter should expose:
- GET capability/status: configured, reachable, provider name, known limits, last error; never claim generation is available solely because a URL is configured.
- POST create song: validate lyrics/prompt, language, duration, format, instrumental flag, BPM and style direction; enforce 10–600 second maximum only if the selected provider confirms it.
- GET job status: queued/running/succeeded/failed, safe error text, progress if provider supplies it.
- GET/download audio: stream or proxy the generated file safely; validate content type and size.
- Retry only bounded transient failures. Never fall back to a paid service.
- Record provider/model/task ID and generation settings with the user's project; avoid storing large audio blobs in SQL.

## Voice and quality truth
- Do not display male/female selectors as guaranteed voice identities unless the backend/model supports and testing verifies them. Until then, label them as vocal-style direction.
- Test a short Hindi devotional verse and a short Sanskrit mantra first; ask a fluent speaker to assess pronunciation, syllable timing, and intelligibility.
- Then test a 3–5 minute bhajan for arrangement, vocal consistency, ending, clipping, and export integrity.
- Only after those tests pass should the UI advertise full-song generation as working.

## Safe delivery sequence
1. Verify cloud endpoint and its free/commercial terms.
2. Generate and inspect short Hindi and Sanskrit test tracks.
3. Verify a 3–5 minute full song and MP3/WAV downloads.
4. Implement backend provider adapter and tests on branch premium-upgrade.
5. Build the Songs Studio frontend and connect it to the adapter.
6. Run backend tests and frontend production build; verify deployed website and actual generation.
7. APK remains deferred until the website is complete and user explicitly asks for APK.

## Repository guardrails
- Work only on premium-upgrade; never modify main.
- No paid APIs, GPU hosting, subscriptions, or Google Flow credits without explicit approval.
- Frontend changes trigger the existing APK workflow, so avoid frontend commits until the website-first/APK-last workflow is safely adjusted or otherwise prevented.
- Do not claim a feature is integrated, deployed, or working until the corresponding build and live end-to-end test pass.