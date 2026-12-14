# Sanatan Video Studio — Keys, Bindings, IDs & Recovery Reference

> **Security Policy:** This file intentionally contains **NO raw API keys, OAuth secrets, or tokens**. Raw secret values live only in local untracked `.env` files (`studio/backend/.env`, gitignored) and Cloudflare Worker Secrets. Masked suffixes (`****xxxx`) below help you confirm which key slot is active during audits.

---

## 1. Live Service URLs & Hosting Architecture

| Component | Host / Platform | Live URL / Identifier | Config Source |
| :--- | :--- | :--- | :--- |
| **Frontend Web App** | GitHub Pages (`studio/frontend`) | `https://swamisatyendranath.github.io/sanatan-facebook-automation/` | `.github/workflows/studio-deploy.yml`, `studio/frontend/vite.config.js` (`base: "/sanatan-facebook-automation/"`) |
| **Custom Domain (if enabled)** | Cloudflare / DNS CORS Allowed | `https://swamisatyendranath.in` (`www.swamisatyendranath.in`) | `STUDIO_CORS_ORIGINS` in `studio/worker/wrangler.toml` |
| **Backend API Worker** | Cloudflare Workers (`studio/worker`) | `https://sanatan-studio-backend.swamisatyendranath.workers.dev` | `studio/worker/wrangler.toml` (`name = "sanatan-studio-backend"`, `compatibility_date = "2025-03-01"`) |
| **Service Worker Shell** | Browser PWA Cache | `sanatan-studio-shell-v65` | `studio/frontend/public/sw.js` |

---

## 2. Cloudflare Bindings & Non-Secret `[vars]` (`studio/worker/wrangler.toml`)

| Binding / Var | Type | ID / Value | Purpose |
| :--- | :--- | :--- | :--- |
| `STUDIO_KV` | Cloudflare KV Namespace | `b59797faa88d4c61a521318122f49b4b` | Projects, storyboard plans, OAuth tokens, async job state, TTS cache, HF cooldowns |
| `AI` | Workers AI Binding | Enabled (`[ai]`) | Cloudflare Workers AI fallback (`@cf/black-forest-labs/flux-2-dev`, `flux-1-schnell`, `stable-diffusion-v1-5-img2img`) |
| `GEMINI_MODEL` | Worker Var | `gemini-3.5-flash-lite` | Primary Gemini scriptwriter / enhancer (falls back to `gemini-3.5-flash`, `gemini-3-flash-preview`, `gemini-3.1-flash-lite-preview`) |
| `GEMINI_TTS_MODEL` | Worker Var | `gemini-3.8-flash-tts` | Primary Gemini TTS narration model |
| `CANVA_REDIRECT_URI` | Worker Var / Secret | `https://sanatan-studio-backend.swamisatyendranath.workers.dev/api/canva/auth/callback` | Canva Connect API OAuth 2.0 PKCE callback URL |
| `STUDIO_CORS_ORIGINS` | Worker Var | `https://swamisatyendranath.in,https://www.swamisatyendranath.in,https://swamisatyendranath.github.io` | Additional allowed frontend origins |

### GitHub Repository Variable
- `STUDIO_API_URL` (GitHub Actions Repo Variable): `https://sanatan-studio-backend.swamisatyendranath.workers.dev`
  - Used at build time in `.github/workflows/studio-deploy.yml` as `VITE_API_BASE_URL`.

---

## 3. Cloudflare Worker Secrets Registry (Set via `deploy_cf_worker.mjs` or `wrangler secret put`)

All secrets below are synced from `studio/backend/.env` (untracked) when running `node studio/worker/scripts/deploy_cf_worker.mjs` with `CLOUDFLARE_API_TOKEN` exported, OR individually via `npx wrangler secret put <NAME>`.

| Secret Name | Status / Count | Masked Suffixes | Used By / Purpose |
| :--- | :--- | :--- | :--- |
| `STUDIO_ACCESS_TOKEN` | Configured (1) | `****92d5` | Private workspace header auth (`X-Studio-Access-Token`) & OAuth login cookie signing |
| `GEMINI_API_KEY` | Configured (1) | `****aSUA` | Primary Gemini API key fallback |
| `GEMINI_API_KEYS` | Configured (3) | `****aSUA`, `****ipIg`, `****_9QQ` | Multi-key rotation for Storyboard scriptwriting, Character Narration Enhance, Gemini TTS, Gemini Image |
| `HF_TOKEN` | Configured (1) | `****vToY` | Primary Hugging Face Write token (`swamisatyendranath`) |
| `HF_TOKENS` | Configured (5) | `****vToY`, `****pAeg`, `****hkJS`, `****mUOH`, `****WHIO` | Primary Hugging Face accounts merged with `CF_HF_TOKEN` into unified round-robin pool |
| `CF_HF_TOKEN` | Configured (5) | `****jpmP`, `****AltB`, `****GXaz`, `****UzZj`, `****OfpE` | Secondary Hugging Face account token pool merged & deduplicated with `HF_TOKENS` (`hf_rr_index`, 3s spacing, 24h KV cooldown, automatic 401 skip) |
| `NVIDIA_API_KEY` | Configured (1) | `****Kav7` | Primary NVIDIA NIM key |
| `NVIDIA_API_KEYS` | Configured (3) | `****Kav7`, `****IR4O`, `****IlN7` | Rotating NVIDIA NIM keys for Magpie Hindi TTS & manual NIM image generation |
| `GOOGLE_CLIENT_ID` | Configured (1) | `****.com` | Google Cloud OAuth 2.0 Client ID for 5 TB Google Drive Auto-Save |
| `GOOGLE_CLIENT_SECRET` | Configured (1) | `****eDO1` | Google Cloud OAuth 2.0 Client Secret (must be trimmed of `\r\n`) |
| `GOOGLE_REDIRECT_URI` | Configured (1) | `/api/drive/auth/callback` | Google Drive OAuth callback (`https://sanatan-studio-backend.swamisatyendranath.workers.dev/api/drive/auth/callback`) |
| `GOOGLE_DRIVE_TOKEN_SECRET` | Configured (1) | `****9e69` | AES/HMAC key protecting stored Google Drive refresh tokens in KV |
| `CANVA_CLIENT_ID` | Configured (1) | `****br9F` | Canva Developer Portal App Client ID (OAuth 2.0 PKCE) |
| `CANVA_CLIENT_SECRET` | Configured (1) | `****7c8a` | Canva Developer Portal App Client Secret (Basic Auth header during `/oauth/token` exchange) |
| `SONEX_API_KEY` | Configured (1) | `****bkrc` | Sonex Labs Pāṇini Voice Cloning (Worker secret + KV `voiceclone:sonex_api_key`; `SONEX_KEY` / `SONEX_LABS_API_KEY` aliases also supported) |
| `POLLINATIONS_API_KEY` | Optional | `<OPTIONAL>` | Optional manual-mode Pollinations image key |
| `VOICE_CLONE_API_URL` | Optional | `<OPTIONAL>` | Dedicated external Voice Clone GPU API base URL |
| `VOICE_CLONE_SPACE_ID` | Optional | `<OPTIONAL>` | Custom HF Zero-Shot Voice Clone Space override |
| `ACESTEP_API_BASE_URL` | Optional | `<OPTIONAL>` | Dedicated GPU endpoint for ACE-Step 1.5 (`/release_task`, `/query_result`) |
| `ACESTEP_API_KEY` | Optional | `<OPTIONAL>` | Bearer key for `ACESTEP_API_BASE_URL` |

---

## 4. `STUDIO_KV` Key Inventory (`b59797faa88d4c61a521318122f49b4b`)

| KV Key / Prefix | TTL | Contents & Purpose |
| :--- | :--- | :--- |
| `projects:index` | Persistent | Array of `ProjectRecord` items |
| `plan:<projectId>` | Persistent | Saved storyboard script, `character_bibles`, `scenes`, and settings |
| `drive:integration` | Persistent | Encrypted Google Drive OAuth access/refresh tokens & connected account email |
| `drive:assets` | Persistent | Indexed list of auto-saved Drive media assets |
| `drive:legacy_oauth` / `drive:legacy_states` | Persistent | Legacy Drive OAuth token fallback / CSRF states |
| `canva:integration` | Persistent | Connected Canva Pro access/refresh tokens & profile display name |
| `canva:pkce:<state>` | `600s` | Temporary PKCE `code_verifier` during Canva OAuth callback |
| `hf:tokens:resting:v1` | `86400s` (24h) | Per-token ZeroGPU resting timestamps & last error (`GET /api/media/tokens-status`) |
| `hf:tokens:usage:v1` | Persistent | Per-token daily/lifetime request counters & `last_used_at` (masked suffix index only) |
| `hf_rr_index` | Persistent | Persistent round-robin cursor across `HF_TOKENS` slots |
| `voiceclone:profiles` | Persistent | Saved custom voice clone IDs & display names |
| `voiceclone:sonex_api_key` | Persistent | Optional inline-saved Sonex API key (checked if `X-Sonex-Api-Key` header is absent) |
| `tts_cache:<sha256>` | `7 days` | Cached Hindi TTS WAV/MP3 payloads |
| `songs:voice_presets` | Persistent | Uploaded custom Indian singer audio presets (base64 + metadata) |
| `songref:<jobId>` | `3600s` | Uploaded reference singer audio for an active song job |
| `songjob:<jobId>` | `3600s` | Async multi-chunk ACE-Step / DiffRhythm song job status |
| `job:<jobId>` | `1800s`–`3600s` | Async LTX-2.5 / Wan 2.2 I2V & EchoMimic Lip-Sync job status + source ref pointer |
| `dl:<token>` | `180s` | Short-lived binary download proxy cache for mobile/Android `exportMediaFile` |

---

## 5. Browser Storage Keys (`localStorage` / `IndexedDB`)

- **IndexedDB (`sanatan-studio-media`):** `scene-images`, `voiceovers`, `scene-audio`, `scene-videos`, `sound-effects`, `sound-library` (local browser persistence for generated media).
- **`localStorage`:**
  - Studio access token (`sanatan_studio_access_token` / `sanatan_voice_access_token`)
  - Optional Sonex session override (`sanatan_sonex_api_key`)

---

## 6. Key API Endpoints Quick Check (`sanatan-studio-backend`)

- `GET /health` -> Worker & KV health check (`200 OK`)
- `GET /api/media/status` & `GET /api/media/tokens-status` -> Active image/video config + 5 HF token readiness
- `POST /api/storyboard/generate-story` -> Auto-paced Gemini storyboard + `character_bibles` + costume locks
- `POST /api/captions/prepare` -> Clean single-line full-sentence Hindi/English caption preparation & video audio transcription
- `POST /api/projects/:id/scenes/:n/image` & `POST /api/studio/images/generate` -> `Qwen-Image` / `Qwen-Image-Edit` / fallback image generation
- `POST /api/studio/animate` & `POST /api/studio/lipsync` -> Async LTX-2.5 / Wan 2.2 / Lip-Sync jobs
- `GET /api/songs/status`, `GET /api/songs/voice-presets`, `POST /api/songs/generate` -> ACE-Step 1.5 Phonetic Hindi & Devotional Songs
- `GET /api/voiceclone/status`, `POST /api/voiceclone/sonex-key`, `POST /api/voiceclone/enhance-narration`, `POST /api/voiceclone/clone`, `POST /api/voiceclone/speech` -> Voice Cloning & Gemini Character Narration Enhance
- `GET /api/canva/auth/login`, `GET /api/canva/status`, `POST /api/canva/auto-thumbnail` -> Canva Pro Connect OAuth & 1-Click Export
- `GET /api/drive/status`, `POST /api/drive/upload` -> Google Drive OAuth & 5 TB Auto-Save

---

## 7. Recovery & Redeploy Commands

1. **Sync Secrets & Redeploy Cloudflare Worker:**
   ```bash
   cd studio/worker
   pnpm exec tsc --noEmit && pnpm run build
   CLOUDFLARE_API_TOKEN="<YOUR_CF_API_TOKEN>" node scripts/deploy_cf_worker.mjs
   ```
2. **Set Individual Secret (e.g. `SONEX_API_KEY`) Without Full `.env`:**
   ```bash
   cd studio/worker
   npx wrangler secret put SONEX_API_KEY
   ```
3. **Clear Stale Hugging Face Resting Cooldowns in KV (only if quota already reset):**
   - Delete KV key `hf:tokens:resting:v1` inside Cloudflare Dashboard -> Storage & Databases -> KV (`b59797faa88d4c61a521318122f49b4b`), then verify `GET /api/media/tokens-status`.
4. **Rebuild & Push Frontend (`sw.js` Cache Bust):**
   - Bump `CACHE_NAME` in `studio/frontend/public/sw.js`.
   - Run `cd studio/frontend && npm run build`.
   - Commit & push to `premium-upgrade` and merge/push to `main` (triggers `.github/workflows/studio-deploy.yml`).
