import {
  Env,
  HttpError,
  arrayBufferToBase64,
  base64ToUint8Array,
  contentDispositionHeader,
  corsHeaders,
  jsonResponse,
  kvGetJson,
  kvPutJson,
  splitKeyList,
  timestampedMediaFilename,
} from "./types.js";
import { isDriveConnected, uploadBytesToDrive } from "./drive.js";
import {
  HfCallError,
  callWithHfTokenRotation,
  extractGradioFileUrl,
  getHfTokensStatus,
  isQuotaOrRateLimitError,
  spaceUrl,
  submitGradioCall,
  waitGradioCallResult,
} from "./hfPool.js";

const KV_SONG_PRESETS = "songs:voice_presets";
const DEFAULT_ACESTEP_SPACES = ["Reubencf/Kiku-ACE-Step-15", "kansasfan/ACE-Step-v1.5", "ACE-Step/ACE-Step"];

const BUILTIN_VOICE_PRESETS = [
  { id: "preset:male", name: "Indian Devotional Male", category: "male", builtin: true },
  { id: "preset:female", name: "Indian Devotional Female", category: "female", builtin: true },
  { id: "preset:duet", name: "Temple Kirtan Duet", category: "duet", builtin: true },
];

interface SavedSongPreset {
  id: string;
  name: string;
  category: string;
  mime_type: string;
  audio_b64: string;
  created_at: string;
  builtin: false;
}

interface SongJobRecord {
  job_id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  provider: string;
  engine?: string | null;
  model: string;
  space_id?: string;
  token_index?: number;
  gradio_api_name?: string;
  gradio_event_id?: string;
  audio_url?: string | null;
  remote_audio_url?: string | null;
  duration_seconds?: number | null;
  error?: string;
  queue_position?: number | null;
  drive_autosaved?: boolean;
  created_at: number;
}

function acestepConfig(env: Env): { base: string; key: string } {
  return {
    base: (env.ACESTEP_API_BASE_URL || "").trim().replace(/\/+$/, ""),
    key: (env.ACESTEP_API_KEY || "").trim(),
  };
}

function composeSongPrompt(opts: {
  caption: string;
  vocalStyle?: string;
  musicStyle?: string;
  language?: string;
  vocalDirection?: string;
}): string {
  const parts = [opts.caption.trim()];
  if (opts.musicStyle) parts.push(`Music style: ${opts.musicStyle.trim()}`);
  if (opts.vocalStyle) parts.push(`Vocal style: ${opts.vocalStyle.trim()}`);
  if (opts.vocalDirection) parts.push(`Vocal direction: ${opts.vocalDirection.trim()}`);
  if (opts.language) parts.push(`Language: ${opts.language}`);
  return parts.filter(Boolean).join(". ");
}

function resolveDurationSeconds(raw: unknown, lyrics: string): number {
  if (raw !== undefined && raw !== null && String(raw).trim().toLowerCase() !== "auto" && String(raw).trim() !== "") {
    const n = Number(raw);
    if (!Number.isNaN(n) && n >= 10 && n <= 600) return Math.round(n);
  }
  const lines = lyrics.split(/\r?\n/).filter((l) => l.trim()).length;
  return Math.max(30, Math.min(180, lines * 6));
}

export async function handleSongsRoutes(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/songs/tokens-status" && method === "GET") {
    return jsonResponse(await getHfTokensStatus(env), 200, request, env);
  }

  if (path === "/api/songs/provider-info" && method === "GET") {
    const spaces = splitKeyList(env.ACESTEP_SPACES, env.ACESTEP_SPACE_ID);
    const candidates = spaces.length ? spaces : DEFAULT_ACESTEP_SPACES;
    for (const targetSpace of candidates) {
      try {
        const { result: info } = await callWithHfTokenRotation(
          env,
          async (token) => {
            const resp = await fetch(`${spaceUrl(targetSpace)}/gradio_api/info`, {
              headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
            if (!resp.ok) {
              throw new HfCallError(`HTTP ${resp.status}`, resp.status, isQuotaOrRateLimitError(resp.status));
            }
            return (await resp.json()) as { named_endpoints?: Record<string, unknown> };
          },
          true,
        );
        const endpoints = Object.entries(info.named_endpoints || {}).map(([name, details]) => ({
          name,
          ...(typeof details === "object" && details ? details : {}),
        }));
        return jsonResponse(
          { provider: "Sanatan Multi-Engine Hugging Face ZeroGPU", reachable: true, space_id: targetSpace, endpoints },
          200,
          request,
          env,
        );
      } catch {
        // try next space
      }
    }
    return jsonResponse(
      {
        provider: "ACE-Step v1.5 Hugging Face ZeroGPU",
        reachable: false,
        message: "Could not inspect public Gradio API across configured Spaces.",
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/songs/voice-presets" && method === "GET") {
    const rawSaved = await kvGetJson<SavedSongPreset[]>(env.STUDIO_KV, KV_SONG_PRESETS, []);
    const saved = rawSaved.map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      created_at: item.created_at,
      builtin: false,
    }));
    return jsonResponse({ builtin: BUILTIN_VOICE_PRESETS, saved, presets: [...BUILTIN_VOICE_PRESETS, ...saved] }, 200, request, env);
  }

  if (path === "/api/songs/voice-presets" && method === "POST") {
    const ct = (request.headers.get("content-type") || "").toLowerCase();
    let name = "";
    let category = "male";
    let audioB64 = "";
    let mimeType = "audio/mpeg";
    if (ct.includes("multipart/form-data")) {
      const form = await request.formData();
      name = String(form.get("name") || "").trim();
      category = String(form.get("category") || "male").trim().toLowerCase();
      const fileEntry = form.get("file");
      if (fileEntry && typeof fileEntry !== "string") {
        const file = fileEntry as File;
        mimeType = file.type || "audio/mpeg";
        audioB64 = arrayBufferToBase64(await file.arrayBuffer());
      } else {
        audioB64 = String(form.get("audio_base64") || "").trim();
      }
    } else {
      const body = (await request.json()) as { name?: string; category?: string; audio_base64?: string };
      name = String(body.name || "").trim();
      category = String(body.category || "male").trim().toLowerCase();
      audioB64 = String(body.audio_base64 || "").trim();
    }
    if (!name || !audioB64) throw new HttpError(422, "Preset name and audio are required.");
    const cleanB64 = audioB64.includes(",") ? audioB64.split(",", 2)[1] : audioB64;
    if (audioB64.startsWith("data:") && audioB64.includes(";base64,")) {
      mimeType = audioB64.slice(5, audioB64.indexOf(";base64,")) || mimeType;
    }
    const preset: SavedSongPreset = {
      id: `saved_${crypto.randomUUID().slice(0, 12)}`,
      name,
      category: ["male", "female", "duet"].includes(category) ? category : "male",
      mime_type: mimeType,
      audio_b64: cleanB64,
      created_at: new Date().toISOString(),
      builtin: false,
    };
    const existing = await kvGetJson<SavedSongPreset[]>(env.STUDIO_KV, KV_SONG_PRESETS, []);
    existing.push(preset);
    await kvPutJson(env.STUDIO_KV, KV_SONG_PRESETS, existing);
    return jsonResponse(
      { id: preset.id, name: preset.name, category: preset.category, created_at: preset.created_at, builtin: false },
      201,
      request,
      env,
    );
  }

  const presetAudioMatch = path.match(/^\/api\/songs\/voice-presets\/([^/]+)\/audio$/);
  if (presetAudioMatch && method === "GET") {
    const presetId = decodeURIComponent(presetAudioMatch[1]);
    const existing = await kvGetJson<SavedSongPreset[]>(env.STUDIO_KV, KV_SONG_PRESETS, []);
    const found = existing.find((p) => p.id === presetId);
    if (!found) throw new HttpError(404, "Saved singer voice preset was not found.");
    const bytes = base64ToUint8Array(found.audio_b64);
    return new Response(bytes, {
      status: 200,
      headers: {
        ...corsHeaders(request, env),
        "Content-Type": found.mime_type || "audio/mpeg",
        "Content-Disposition": "inline",
        "Cache-Control": "no-store",
      },
    });
  }

  const presetDelMatch = path.match(/^\/api\/songs\/voice-presets\/([^/]+)$/);
  if (presetDelMatch && method === "DELETE") {
    const presetId = decodeURIComponent(presetDelMatch[1]);
    const existing = await kvGetJson<SavedSongPreset[]>(env.STUDIO_KV, KV_SONG_PRESETS, []);
    const next = existing.filter((p) => p.id !== presetId);
    if (next.length === existing.length) throw new HttpError(404, "Saved singer voice preset was not found.");
    await kvPutJson(env.STUDIO_KV, KV_SONG_PRESETS, next);
    return jsonResponse({ deleted: true, id: presetId }, 200, request, env);
  }

  if (path === "/api/songs/status" && method === "GET") {
    const { base, key } = acestepConfig(env);
    if (base) {
      try {
        const resp = await fetch(`${base}/health`, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
        if (resp.ok) {
          return jsonResponse(
            {
              configured: true,
              reachable: true,
              provider: "ACE-Step 1.5",
              models: ["acestep-v15"],
              default_model: "acestep-v15",
              message: "Custom ACE-Step API override is healthy.",
            },
            200,
            request,
            env,
          );
        }
      } catch {
        // fall through
      }
    }
    const spaces = splitKeyList(env.ACESTEP_SPACES, env.ACESTEP_SPACE_ID);
    const candidates = spaces.length ? spaces : DEFAULT_ACESTEP_SPACES;
    const hfTokenCount = splitKeyList(env.HF_TOKENS, env.HF_TOKEN).length;

    for (const cand of candidates) {
      try {
        await callWithHfTokenRotation(
          env,
          async (token) => {
            const resp = await fetch(`${spaceUrl(cand)}/gradio_api/info`, {
              headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
            if (!resp.ok) {
              throw new HfCallError(`HTTP ${resp.status}`, resp.status, isQuotaOrRateLimitError(resp.status));
            }
            return true;
          },
          true,
        );
        return jsonResponse(
          {
            configured: true,
            reachable: true,
            provider: "ACE-Step v1.5 Hugging Face ZeroGPU",
            space_id: cand,
            models: ["acestep-v15"],
            engines: [{ id: "acestep-v15", label: `ACE-Step 1.5 (${cand})`, reachable: true, supports_vocals: true }],
            default_model: "acestep-v15",
            token_count: hfTokenCount,
            message: `Hugging Face Space ${cand} is reachable (${hfTokenCount} rotating HF tokens).`,
          },
          200,
          request,
          env,
        );
      } catch {
        // try next space
      }
    }
    return jsonResponse(
      {
        configured: true,
        reachable: false,
        provider: "ACE-Step v1.5 Hugging Face ZeroGPU",
        models: ["acestep-v15"],
        engines: [{ id: "acestep-v15", label: "ACE-Step 1.5 ZeroGPU", reachable: false, supports_vocals: true }],
        default_model: "acestep-v15",
        token_count: hfTokenCount,
        message: "ACE-Step Space is waking up or temporarily busy. You can still submit a generation job.",
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/songs/generate" && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    const caption = String(body.caption || "").trim();
    const lyrics = String(body.lyrics || "").trim();
    if (!caption || !lyrics) throw new HttpError(422, "caption and lyrics are required.");
    const durationSeconds = resolveDurationSeconds(body.duration_seconds, lyrics);
    const language = String(body.language || "hi");
    const audioFormat = String(body.audio_format || "mp3");
    const model = String(body.model || "acestep-v15");
    const prompt = composeSongPrompt({
      caption,
      vocalStyle: body.vocal_style ? String(body.vocal_style) : undefined,
      musicStyle: body.music_style ? String(body.music_style) : undefined,
      language,
      vocalDirection: body.vocal_direction ? String(body.vocal_direction) : undefined,
    });

    const { base, key } = acestepConfig(env);
    if (base) {
      const resp = await fetch(`${base}/release_task`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({
          prompt,
          lyrics,
          thinking: true,
          vocal_language: language,
          audio_format: audioFormat,
          audio_duration: durationSeconds,
          batch_size: 1,
          model,
        }),
      });
      if (!resp.ok) throw new HttpError(502, `ACE-Step rejected the song request (HTTP ${resp.status}).`);
      const payload = (await resp.json()) as { data?: { task_id?: string; queue_position?: number } };
      const taskId = payload.data?.task_id;
      if (!taskId) throw new HttpError(502, "ACE-Step returned no task ID.");
      return jsonResponse(
        { job_id: String(taskId), status: "queued", queue_position: payload.data?.queue_position, provider: "ACE-Step 1.5" },
        202,
        request,
        env,
      );
    }

    const spaces = splitKeyList(env.ACESTEP_SPACES, env.ACESTEP_SPACE_ID);
    const candidates = spaces.length ? spaces : DEFAULT_ACESTEP_SPACES;
    const jobId = `hf-song-${crypto.randomUUID().replace(/-/g, "")}`;
    const job: SongJobRecord = {
      job_id: jobId,
      status: "queued",
      provider: "ACE-Step v1.5 Hugging Face ZeroGPU",
      engine: body.engine ? String(body.engine) : "acestep-v15",
      model,
      duration_seconds: durationSeconds,
      created_at: Date.now() / 1000,
    };

    let submitted = false;
    let lastErr = "";
    for (const cand of candidates) {
      const sUrl = spaceUrl(cand);
      try {
        const { result: eventId, tokenIndex } = await callWithHfTokenRotation(
          env,
          async (token) => {
            return await submitGradioCall(
              sUrl,
              "generate",
              [durationSeconds, prompt, lyrics, 60, 15.0, "euler", "apg", 10.0, String(body.seed ?? 42)],
              token,
            );
          },
          true,
        );
        job.space_id = cand;
        job.token_index = tokenIndex;
        job.gradio_api_name = "generate";
        job.gradio_event_id = eventId;
        job.status = "running";
        submitted = true;
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    if (!submitted) {
      job.status = "failed";
      job.error =
        lastErr ||
        "Public ACE-Step ZeroGPU Spaces are temporarily busy or sleeping across all HF tokens. Configure ACESTEP_API_BASE_URL or retry shortly.";
    }
    await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, 1800);
    return jsonResponse(
      {
        job_id: jobId,
        status: job.status,
        provider: job.provider,
        model: job.model,
        duration_seconds: durationSeconds,
        ...(job.error ? { error: job.error } : {}),
      },
      202,
      request,
      env,
    );
  }

  const songJobMatch = path.match(/^\/api\/songs\/jobs\/([^/]+)$/);
  if (songJobMatch && method === "GET") {
    const jobId = decodeURIComponent(songJobMatch[1]);
    if (jobId.startsWith("hf-song-")) {
      const job = await kvGetJson<SongJobRecord | null>(env.STUDIO_KV, `songjob:${jobId}`, null);
      if (!job) throw new HttpError(404, "Song job not found. Please submit the song again.");

      if ((job.status === "running" || job.status === "queued") && job.space_id && job.gradio_event_id) {
        const hfTokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
        const hfToken = job.token_index !== undefined && job.token_index >= 0 ? hfTokens[job.token_index] : hfTokens[0];
        const sUrl = spaceUrl(job.space_id);
        try {
          const out = await waitGradioCallResult(sUrl, job.gradio_api_name || "generate", job.gradio_event_id, hfToken, 4000);
          const remoteAudio = extractGradioFileUrl(sUrl, out?.[0]);
          if (remoteAudio) {
            job.status = "succeeded";
            job.remote_audio_url = remoteAudio;
            job.audio_url = `/api/songs/audio?job_id=${encodeURIComponent(jobId)}`;
            await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, 1800);
          }
        } catch (err) {
          if (err instanceof HfCallError && err.status === 429) {
            job.status = "failed";
            job.error = err.message;
            await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, 1800);
          }
        }
      }

      if (job.status === "succeeded" && job.remote_audio_url && !job.drive_autosaved) {
        job.drive_autosaved = true;
        await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, 1800);
        const remoteUrl = job.remote_audio_url;
        ctx.waitUntil(
          (async () => {
            try {
              if (!(await isDriveConnected(env))) return;
              const resp = await fetch(remoteUrl);
              if (!resp.ok) return;
              const bytes = new Uint8Array(await resp.arrayBuffer());
              await uploadBytesToDrive(env, {
                bytes,
                fileName: timestampedMediaFilename("SanatanSong", jobId.slice(0, 16), "mp3", "bhajan"),
                mimeType: resp.headers.get("content-type") || "audio/mpeg",
                sourceStudio: "songs",
                assetType: "audio",
                metadata: { engine: job.engine, model: job.model, duration_seconds: job.duration_seconds },
              });
            } catch {
              // ignore
            }
          })(),
        );
      }

      return jsonResponse(
        {
          job_id: job.job_id,
          status: job.status,
          provider: job.provider,
          model: job.model,
          audio_url: job.audio_url || null,
          duration_seconds: job.duration_seconds || null,
          error: job.error || "",
        },
        200,
        request,
        env,
      );
    }

    const { base, key } = acestepConfig(env);
    if (!base) throw new HttpError(404, "Song job not found.");
    const resp = await fetch(`${base}/query_result`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ task_id_list: [jobId] }),
    });
    if (!resp.ok) throw new HttpError(502, `ACE-Step status check failed (HTTP ${resp.status}).`);
    const payload = (await resp.json()) as { data?: Array<Record<string, unknown>> };
    const task = payload.data?.[0] || {};
    const numStatus = Number(task.status || 0);
    const status = numStatus === 1 ? "succeeded" : numStatus === 2 ? "failed" : "running";
    return jsonResponse(
      {
        job_id: jobId,
        status,
        queue_position: task.queue_position ?? null,
        error: numStatus === 2 ? String(task.error || "") : "",
        audio_url: numStatus === 1 ? `/api/songs/audio?path=${encodeURIComponent("/v1/audio")}` : null,
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/songs/audio" && method === "GET") {
    const jobId = url.searchParams.get("job_id");
    if (jobId) {
      const job = await kvGetJson<SongJobRecord | null>(env.STUDIO_KV, `songjob:${jobId}`, null);
      if (!job || !job.remote_audio_url) throw new HttpError(404, "Generated song audio was not found.");
      const hfTokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
      const hfToken = job.token_index !== undefined && job.token_index >= 0 ? hfTokens[job.token_index] : hfTokens[0];
      const resp = await fetch(job.remote_audio_url, { headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {} });
      if (!resp.ok) throw new HttpError(502, `Could not download song audio (HTTP ${resp.status}).`);
      const mime = resp.headers.get("content-type") || "audio/mpeg";
      return new Response(resp.body, {
        status: 200,
        headers: {
          ...corsHeaders(request, env),
          "Content-Type": mime,
          "Content-Disposition": contentDispositionHeader(
            timestampedMediaFilename("SanatanSong", jobId.slice(0, 16), mime.includes("wav") ? "wav" : "mp3", "bhajan"),
            true,
          ),
          "Cache-Control": "no-store",
        },
      });
    }
    throw new HttpError(400, "Provide a valid song job_id.");
  }

  return null;
}
