# Sanatan Songs Studio — Persistent ACE-Step GPU backend

This deployment kit replaces the temporary Colab + Cloudflare Quick Tunnel with a directly reachable ACE-Step 1.5 API on a GPU Pod. The existing Render backend already accepts any HTTPS ACE-Step base URL through `ACESTEP_API_BASE_URL` and a matching `ACESTEP_API_KEY`; no frontend change is required.

## Important cost and uptime notes

- This is **not free hosting**. GPU Pods are billed while running, including idle time.
- Do not deploy or start a paid Pod until the owner has reviewed the current price and explicitly approved it.
- Stop the Pod when not making songs to avoid idle charges. A stopped Pod is not continuously available.
- RunPod pricing varies by GPU, region, and availability. Check the live price in the RunPod console before creating anything.
- This is a persistent-URL approach while the Pod exists, unlike a Colab Quick Tunnel URL that changes after runtime restarts.

## Recommended first test

Use a single-GPU Pod with at least 16 GB VRAM, one worker, and an attached persistent volume for model/cache storage. ACE-Step's own GPU configuration supports a 12–16 GB tier with the 1.7B language model and up to 8-minute requests; the existing Studio currently allows requests up to 10 minutes, so 10-minute generation must be tested on the selected hardware before relying on it.

## Build the container

Build this Dockerfile from the repository root:

```bash
docker build -f studio/gpu/Dockerfile -t sanatan-acestep:latest .
```

The image installs the official ACE-Step 1.5 repository and launches its native REST API on port 8001. It does not contain an API key.

## Run on a GPU Pod

1. Create a GPU Pod only after approving the displayed hourly price.
2. Select a GPU with at least 16 GB VRAM and enough disk for model downloads.
3. Use this image (or build and push it to a registry you control).
4. Expose HTTP port `8001`.
5. Set environment variables:
   - `ACESTEP_API_HOST=0.0.0.0`
   - `ACESTEP_API_PORT=8001`
   - `ACESTEP_API_KEY` = a newly generated long random secret
   - `ACESTEP_INIT_LLM=auto`
   - `ACESTEP_LM_MODEL_PATH=acestep-5Hz-lm-0.6B`
   - `ACESTEP_CONFIG_PATH=acestep-v15-turbo`
6. Wait for the container log to say the API is listening on port 8001.
7. Use the Pod's HTTPS proxy URL for port 8001 as `ACESTEP_API_BASE_URL` in Render. Set the same secret as `ACESTEP_API_KEY`.
8. Redeploy Render and use Songs Studio → Check engine.

Never put the API key in GitHub, a frontend variable, or a screenshot. Use a secret manager/environment-variable field only.

## Health check

Open the Pod's HTTPS URL with `/health` using an authenticated request:

```bash
curl -H "Authorization: Bearer $ACESTEP_API_KEY" "$ACESTEP_API_BASE_URL/health"
```

A ready response should contain `data.status = "ok"`. Also verify `/v1/models` before testing a short 30–60 second song.

## Why this route

The Render backend is already a proxy/client for the official ACE-Step REST API. Keeping the GPU API on a directly reachable Pod avoids the Colab notebook and temporary Cloudflare tunnel. The Pod is not free or automatically immortal; if you need it online 24/7, budget for 24/7 GPU hours. For lower cost, stop it after each session and accept that generation is unavailable while stopped.

## Rollback

To return to the current Colab setup, change only the two Render environment values:
- `ACESTEP_API_BASE_URL`
- `ACESTEP_API_KEY`

No paid fallback or provider switching is performed automatically.
