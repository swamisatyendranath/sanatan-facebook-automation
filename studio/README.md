# Sanatan AI Video Studio

A free-first, installable web app for planning devotional videos and managing production projects.

## Current stage
- Responsive React + Vite PWA frontend, hosted on GitHub Pages
- FastAPI backend, deployable to Render
- PostgreSQL support for a Neon database; SQLite remains available for local development
- Reels (9:16) and YouTube (16:9) project presets
- Project brief saving plus optional Gemini script/storyboard generation (requires a user-supplied Render secret)
- Cloudflare Workers AI scene-image generation endpoint (requires user-created free-tier account/token)
- Generated scene images are returned to the browser session; persistent media storage and MP4 rendering are still pending
- Gemini TTS voiceover generation for Hindi, English and Hinglish (uses the existing Gemini API key; free-tier quota applies)
- Browser-side cinematic WebM assembly with optional narration audio track; this is image animation/editing, not generative AI image-to-video
- True AI image-to-video animation and MP4 export are not connected yet
- No automatic Facebook/YouTube publishing

## Deploy the backend (free-first test setup)

1. Create a free PostgreSQL project at https://neon.com/ and copy its **pooled connection string**. Keep it private.
2. Open https://dashboard.render.com/ and choose **New → Blueprint**.
3. Connect this repository and select the `premium-upgrade` branch.
4. Render will detect the root `render.yaml`. Review the service named `sanatan-video-studio-api`.
5. When asked for `DATABASE_URL`, paste the Neon pooled connection string. Do not put it in GitHub files or the frontend.
6. Choose the Free plan and deploy. Render may take about a minute to wake after inactivity.
7. After deployment, open `https://YOUR-SERVICE.onrender.com/api/health`. It should return JSON with `"status":"ok"` and `"database":"connected"`.

The Render free web service sleeps after 15 minutes without traffic and can take about a minute to wake. Neon Free currently includes 1 GB storage per project and 100 compute-hours per month. This is suitable for a small prototype, not a production uptime guarantee. Do not use a Render free Postgres database for permanent storage because Render says free Postgres expires after 30 days.

## Connect the frontend

After the backend is live:
1. In Render Dashboard, open the backend service → Environment. Add `GEMINI_API_KEY` with your Google AI Studio API key. Optionally add `GEMINI_MODEL` with `gemini-2.5-flash`. Never paste the key into GitHub or the browser app. Check Google AI Studio pricing/quota before using the key; generation may be subject to account limits or charges.
2. In GitHub, open repository **Settings → Secrets and variables → Actions → Variables**.
3. Add a repository variable named `STUDIO_API_URL` with the backend base URL, e.g. `https://your-service.onrender.com` (no trailing slash).
4. Open Actions → **Deploy Sanatan Video Studio** → **Run workflow** on `premium-upgrade`.
5. Once the deployment succeeds, reload the GitHub Pages app. The status should change to **Studio engine connected**.

## Local development

### Backend
```bash
cd studio/backend
python -m venv .venv
# Activate the environment, then:
pip install -r requirements.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

### Frontend
```bash
cd studio/frontend
npm install
npm run dev
```

Open the Vite URL shown in the terminal. The frontend expects the API at `http://localhost:8000` by default. Set `VITE_API_BASE_URL` to override it.

## Safety and cost controls
- Never put API keys or database connection strings in frontend code or committed files.
- Keep paid generation providers disabled until explicitly approved.
- Script/storyboard generation is an explicit button action and uses the Gemini API key stored on the backend. It does not generate images/videos or publish content. Image/video providers and paid media generation remain disabled.


## Enable free-tier scene image generation

1. Create or sign in to a Cloudflare account: https://dash.cloudflare.com/
2. Open **Workers & Pages → AI → Workers AI** and use the **Use REST API / Create API Token** flow.
3. Copy the Account ID and create a token with **Workers AI Read** permission only.
4. In Render → your Sanatan Video Studio API service → Environment, add:
   - `CLOUDFLARE_ACCOUNT_ID`
   - `CLOUDFLARE_API_TOKEN`
   - optionally `CLOUDFLARE_IMAGE_MODEL` = `@cf/black-forest-labs/flux-1-schnell`
5. Save changes and wait for Render to redeploy. Never paste the token into GitHub or this chat.

Cloudflare Workers AI currently documents a free allocation of 10,000 Neurons per day; actual image count depends on model usage and the free allocation can be exhausted. Requests then fail until the daily reset. No paid upgrade is required for the free allocation. See https://developers.cloudflare.com/workers-ai/platform/pricing/ and https://developers.cloudflare.com/workers-ai/models/flux-1-schnell/.

Generated images are currently held in browser memory only. Reloading or closing the project can clear them. This stage does not yet create an MP4, synthesize narration, or perform true AI image-to-video animation. Do not describe the output as a finished video until those stages are implemented.

## Voiceover and cinematic draft export

The project workspace can generate a WAV narration using the Gemini 3.8 Flash-Lite TTS model and the existing backend-only `GEMINI_API_KEY`. Hindi, English and Hinglish narration are supported by the model. The default voice is Gacrux, with a warm, mature documentary-narrator direction. The generated WAV is stored in the browser's IndexedDB for that project and can be downloaded separately.

The pricing page currently lists free-tier input and audio output for Gemini 3.8 Flash-Lite TTS. Free-tier availability, rate limits and model access are controlled by Google and may change; requests stop with a quota error rather than silently switching to a paid provider. Google notes that free-tier content may be used to improve its products. Do not submit confidential narration. Check the live [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing) before use.

The **Render cinematic draft** control assembles available scene stills into a 720p vertical or 1280x720 landscape WebM using browser Canvas/MediaRecorder, with gentle pan/zoom. If a voiceover has been generated, the browser attempts to include it as an audio track. This is not true AI image-to-video. MP4 export is available through an optional in-browser FFmpeg WebAssembly conversion. The first conversion downloads about 31 MB of FFmpeg core assets; it is memory-intensive and best attempted on desktop Chrome. Soundtrack library/mixing, true AI image-to-video and guaranteed Android-browser compatibility are still pending. Download the WAV and WebM drafts before clearing browser data.


## Automatic character sheets and visual continuity

The Director now returns a `character_bibles` array and links each scene to recurring characters with `character_ids`. When you choose **Generate character sheets + all scenes**, the Studio:
1. Creates a multi-view character reference sheet for each recurring character.
2. Stores the sheet and a compact 448×448 reference copy in this browser's IndexedDB.
3. Adds the character's fixed visual traits to each linked scene prompt.
4. Sends the compact reference image to the optional reference-capable provider when that provider is explicitly configured.

### Optional reference-image conditioning

Cloudflare's FLUX.2 Klein 4B supports up to four reference images per request. To opt in, set this Render environment variable yourself:

```text
CLOUDFLARE_REFERENCE_IMAGE_MODEL=@cf/black-forest-labs/flux-2-klein-4b
```

Keep `CLOUDFLARE_IMAGE_MODEL` as `@cf/black-forest-labs/flux-1-schnell` for ordinary text-to-image requests. The reference-capable model is used only when a scene actually has saved character reference images. It may consume more Workers AI allocation and can incur charges if the account's free allocation is exceeded or billing is enabled. Check Cloudflare's current pricing before enabling it. This setting is deliberately not enabled automatically.

The character sheet is a visual guide, not a guarantee of identical faces. Provider conditioning improves continuity but can still vary between generations. Keep the approved reference image and review each scene.

Official model documentation: https://developers.cloudflare.com/workers-ai/models/flux-2-klein-4b/ and https://developers.cloudflare.com/changelog/post/2026-01-15-flux-2-klein-4b-workers-ai/.


## Free AI image-to-video prototype (Wan 2.2)

The Studio now has an optional per-scene **Animate image with AI** action. It submits the selected still image and the scene's motion prompt to the public Hugging Face Space `zerogpu-aoti/wan2-2-fp8da-aoti-faster`, which runs Wan 2.2 I2V 14B. The initial proof-of-concept is limited to a 3.5-second clip (the provider supports up to about 5 seconds in this Space), 16 fps, with the provider resizing the long edge to at most 832 pixels. The returned MP4 is stored in this browser's IndexedDB and can be downloaded from the scene card.

This is a best-effort public free queue, not guaranteed infrastructure. It can be busy, quota-limited, temporarily unavailable, or changed by the Space owner. The backend keeps each Gradio upload/queue/result/download sequence on one HTTP/2 client connection to reduce cross-replica session failures. A failed AI video request does not delete the source still image and does not fall back to paid services. Optional `HF_TOKEN` can be configured privately in Render to use the user's own Hugging Face quota; it is not required for public access and must never be placed in frontend code.

The first test should be one scene, not a whole film. A successful result is genuine generated motion, not the browser pan/zoom draft. The public Space currently outputs around 832px maximum long edge at 16 fps, so this is a motion proof, not a 1080p/4K master. Sources: [Hugging Face Space API documentation](https://huggingface.co/docs/hub/spaces-api-endpoints), [Wan 2.2 Space source](https://huggingface.co/spaces/zerogpu-aoti/wan2-2-fp8da-aoti-faster/raw/main/app.py), and [community measurement of public Wan queues](https://huggingface.co/blog/Jacob123222/image-to-video-huggingface).


## Songs Studio — ACE-Step 1.5 integration

The Songs Studio interface and backend adapter are available on `premium-upgrade`. The backend now follows the official ACE-Step 1.5 native REST API: `POST /release_task`, `POST /query_result`, `GET /v1/models`, `GET /v1/audio`, and `GET /health`. It adapts the native task response to the Studio's job polling and server-proxied MP3 playback/download contract.

### Free ACE-Step audition without Colab

For immediate no-cost song generation from an Android tablet, use the verified free workflow in [`studio/gpu/FREE_OPTIONS.md`](gpu/FREE_OPTIONS.md). ACE Music currently offers hosted ACE-Step v1.5 XL generation and supported MP3 downloads on its Free plan. This is a manual workflow, not a stable public REST API, so it cannot yet replace the native ACE-Step API connection inside Songs Studio. The official Hugging Face ZeroGPU demo is another limited free audition route, with a documented 5-minute daily GPU quota for free accounts and a shared queue. Do not configure Render to call undocumented browser endpoints.

### Persistent GPU server (recommended when you want to stop using Colab)

A deployment kit is available in [`studio/gpu/`](gpu/README.md), including a Dockerfile for a GPU Pod and steps to connect its HTTPS API URL to Render. This avoids the temporary Colab/Cloudflare tunnel, but GPU hosting is paid while the Pod is running. Do not create a paid Pod until you have reviewed and approved the live hourly price. Stop the Pod when idle if you do not want to pay for 24/7 uptime.

### Start a temporary Colab GPU server

Open the [Sanatan ACE-Step 1.5 Colab notebook](https://colab.research.google.com/github/swamisatyendranath/sanatan-facebook-automation/blob/premium-upgrade/studio/colab/Sanatan_ACE_Step_1_5_GPU_Server.ipynb). It installs the official ACE-Step repository, starts its authenticated REST API, and exposes it through a temporary HTTPS tunnel. A GPU is required; free Colab GPU availability is not guaranteed and runtimes/tunnels are temporary. Keep the notebook running while using Songs Studio.

Copy the two values printed by the notebook into Render → the Studio API service → Environment:

- `ACESTEP_API_BASE_URL`: the temporary `https://….trycloudflare.com` base URL
- `ACESTEP_API_KEY`: the generated secret (keep it private)

Save/redeploy the backend, then open **Songs Studio → Check engine**. Never paste the API key into chat, frontend code, GitHub files, or screenshots. If Colab disconnects, restart the notebook and update both Render variables with the new URL/key.

No paid provider is called automatically. Colab GPU access is best-effort and may be unavailable; do not purchase Colab credits or any GPU service unless explicitly approved. Hindi/Sanskrit pronunciation and musical quality must be auditioned. The 1–10 minute selector reflects the model's documented request range, not a guarantee that every duration will complete successfully.
