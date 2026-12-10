import {
  Env,
  HttpError,
  ProjectRecord,
  corsHeaders,
  htmlResponse,
  jsonResponse,
  kvGetJson,
  kvPutJson,
  splitKeyList,
  timingSafeEqualStr,
} from "./types.js";
import { handleDriveRoutes } from "./drive.js";
import { handleCanvaRoutes } from "./canva.js";
import { handleMediaRoutes } from "./media.js";
import { handleVoiceRoutes } from "./voice.js";
import { handleSongsRoutes } from "./songs.js";
import { handleStoryboardRoutes } from "./storyboard.js";

const KV_PROJECTS_INDEX = "projects:index";

function isExemptFromAccessGuard(path: string, method: string): boolean {
  if (method === "OPTIONS") return true;
  if (!path.startsWith("/api/")) return true;
  if (path.startsWith("/api/media/download-temp") && method === "GET") return true;
  return (
    path === "/api/health" ||
    path === "/api/drive/auth/callback" ||
    path === "/api/google-drive/status" ||
    path === "/api/google-drive/connect" ||
    path === "/api/google-drive/oauth/callback" ||
    path === "/api/canva/auth/login" ||
    path === "/api/canva/auth/callback"
  );
}

function enforceStudioAccessGuard(request: Request, env: Env, url: URL): Response | null {
  const method = request.method.toUpperCase();
  const path = url.pathname;
  if (isExemptFromAccessGuard(path, method)) return null;

  const expected = (env.STUDIO_ACCESS_TOKEN || "").trim();
  let supplied = (request.headers.get("X-Studio-Access-Token") || "").trim();
  if (!supplied && path === "/api/songs/audio") {
    supplied = (url.searchParams.get("key") || url.searchParams.get("access_key") || "").trim();
  }
  if (expected.length < 32) {
    return jsonResponse(
      { detail: "Studio access is not securely configured. Set STUDIO_ACCESS_TOKEN to at least 32 characters." },
      503,
      request,
      env,
    );
  }
  if (!supplied || !timingSafeEqualStr(supplied, expected)) {
    return jsonResponse(
      { detail: "Enter your Sanatan Studio access key to continue." },
      401,
      request,
      env,
    );
  }
  return null;
}

function buildGeminiPrompt(project: ProjectRecord): string {
  const language = project.language;
  const duration = Number(project.duration_seconds || 60);
  const sceneCount = Math.max(4, Math.min(14, Math.round(duration / 12)));
  const aspect = project.format === "reel" ? "9:16 vertical" : "16:9 horizontal";
  const topicLower = `${project.title} ${project.topic}`.toLowerCase();

  let iconographyGuidance = "";
  if (["shiva", "mahadev", "shiv", "शिव", "महादेव", "शंकर", "नीलकंठ"].some((t) => topicLower.includes(t))) {
    iconographyGuidance = `
SHAIVA ICONOGRAPHY LOCK FOR THIS PROJECT:
Depict one consistent, reverent traditional form of Lord Shiva: calm ascetic face; matted jatā hair with a clearly visible crescent moon; a subtle Ganga stream emerging from the jatā only when the scene calls for it; tripundra horizontal sacred ash marks and a clearly placed third eye; rudraksha beads; blue-throat Neelkanth detail only if visually appropriate; tiger-skin or simple traditional ascetic cloth; serpent respectfully coiled around the neck; trishula and damaru as distinct recognizable attributes. Do not replace these with a generic fantasy king's crown, random armor, extra weapons or arbitrary jewelry. Keep the same face, hair arrangement, marks, serpent, costume and attribute placement in every scene.
`;
  }

  return `You are the senior scriptwriter and documentary storyboard director for Sanatan AI Video Studio.
Create a premium, emotionally engaging devotional/mythological video production plan.
PROJECT TITLE: ${project.title}
TOPIC: ${project.topic}
LANGUAGE: ${language}
TARGET DURATION: ${duration} seconds
FORMAT: ${aspect}
VISUAL STYLE: ${project.style}
VISUAL REALISM REQUIREMENT (HIGHEST PRIORITY): Create a single photorealistic live-action film frame, as if photographed on location for a premium Indian mythological feature film. Show believable human performers with natural anatomy, real skin texture, individual hair, physically crafted textiles and metal ornaments, practical sets/locations, motivated natural or practical lighting, real lens depth and restrained film color. No cartoon, anime, illustration, painting, plastic CGI, collage, split panels, lettering or watermark.
ICONOGRAPHY ACCURACY IS ESSENTIAL: Follow established Hindu scriptural and widely recognized traditional iconography for the named deity. Never put title text inside the generated image.
${iconographyGuidance}
Create approximately ${sceneCount} scenes whose durations add up to about ${duration} seconds.
Write all spoken narration and on-screen text in ${language}. Keep narration natural, pronounceable, and suitable for a warm, dignified Indian male narrator. Begin with a strong hook in the first few seconds.
Before writing scenes, identify every recurring principal character and create a detailed reusable character bible.
Return ONLY valid JSON with exactly these keys:
{
 "title": "string",
 "hook": "string",
 "intro": "string",
 "full_narration": "complete narration string",
 "character_bibles": [
  {
   "character_id": "stable-kebab-case-id",
   "display_name": "character name",
   "tradition_note": "iconography caveat or tradition context",
   "visual_identity": {"face":"...", "complexion":"...", "hair":"...", "crown":"...", "costume":"...", "jewellery":"...", "body":"...", "attributes":"...", "aura":"..."},
   "fixed_attributes": ["..."],
   "continuity_rules": ["..."],
   "negative_constraints": ["..."]
  }
 ],
 "scenes": [
  {
   "scene_number": 1,
   "duration_seconds": 8,
   "narration": "spoken line",
   "character_ids": ["stable-kebab-case-id"],
   "visual_prompt": "detailed still-image prompt repeating character identity traits",
   "animation_prompt": "detailed image-to-video motion prompt",
   "on_screen_text": "short overlay text",
   "sound_design": "music and sound effects direction"
  }
 ],
 "thumbnail_prompt": "premium thumbnail image prompt",
 "description": "social video description",
 "hashtags": ["#tag1", "#tag2"],
 "youtube_tags": ["tag1", "tag2"],
 "editing_notes": ["practical edit note 1", "practical edit note 2"]
}
Do not use markdown fences. Keep scene count and narration proportionate to the target duration.`;
}

async function handleProjectRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/projects" && method === "GET") {
    const projects = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, KV_PROJECTS_INDEX, []);
    return jsonResponse({ projects: projects.slice(0, 100) }, 200, request, env);
  }

  if (path === "/api/projects" && method === "DELETE") {
    const projects = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, KV_PROJECTS_INDEX, []);
    for (const p of projects) {
      await env.STUDIO_KV.delete(`plan:${p.id}`);
    }
    await kvPutJson(env.STUDIO_KV, KV_PROJECTS_INDEX, []);
    return jsonResponse(
      { deleted: projects.length, message: "All Studio projects and plans were deleted." },
      200,
      request,
      env,
    );
  }

  if (path === "/api/projects" && method === "POST") {
    const body = (await request.json()) as Partial<ProjectRecord>;
    const title = String(body.title || "").trim().slice(0, 160);
    const topic = String(body.topic || "").trim().slice(0, 2000);
    if (!title || !topic) throw new HttpError(422, "title and topic are required.");
    const format = body.format === "youtube" ? "youtube" : "reel";
    const language = body.language === "English" || body.language === "Hinglish" ? body.language : "Hindi";
    const style = String(body.style || "Cinematic devotional documentary").slice(0, 120);
    const duration = Math.max(15, Math.min(3600, Math.round(Number(body.duration_seconds || 60))));

    const project: ProjectRecord = {
      id: crypto.randomUUID(),
      title,
      topic,
      format,
      language,
      style,
      duration_seconds: duration,
      status: "brief_saved",
      created_at: new Date().toISOString(),
    };
    const existing = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, KV_PROJECTS_INDEX, []);
    await kvPutJson(env.STUDIO_KV, KV_PROJECTS_INDEX, [project, ...existing].slice(0, 100));
    return jsonResponse({ project }, 201, request, env);
  }

  const planMatch = path.match(/^\/api\/projects\/([^/]+)\/plan$/);
  if (planMatch) {
    const projectId = decodeURIComponent(planMatch[1]);
    if (method === "GET") {
      const saved = await kvGetJson<{ plan: Record<string, unknown>; created_at: string } | null>(
        env.STUDIO_KV,
        `plan:${projectId}`,
        null,
      );
      if (!saved) return jsonResponse({ plan: null }, 200, request, env);
      return jsonResponse({ plan: saved.plan, created_at: saved.created_at }, 200, request, env);
    }

    if (method === "PATCH") {
      const projects = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, KV_PROJECTS_INDEX, []);
      if (!projects.some((p) => p.id === projectId)) throw new HttpError(404, "Project not found");
      const body = (await request.json()) as { plan?: Record<string, unknown> };
      const existing = await kvGetJson<{ plan: Record<string, unknown>; created_at: string } | null>(
        env.STUDIO_KV,
        `plan:${projectId}`,
        null,
      );
      const merged: Record<string, unknown> = existing?.plan ? { ...existing.plan } : {};
      const incoming = body.plan || {};
      const allowedKeys = [
        "title",
        "hook",
        "intro",
        "full_narration",
        "thumbnail_prompt",
        "description",
        "hashtags",
        "youtube_tags",
        "editing_notes",
        "watermark_text",
        "show_watermark",
        "voice_id",
        "image_model_choice",
        "video_engine",
      ];
      for (const k of allowedKeys) {
        if (k in incoming) merged[k] = incoming[k];
      }
      if (Array.isArray(incoming.scenes)) merged.scenes = incoming.scenes;
      const nowIso = new Date().toISOString();
      await kvPutJson(env.STUDIO_KV, `plan:${projectId}`, { plan: merged, created_at: nowIso });
      return jsonResponse({ plan: merged, saved: true, updated_at: nowIso }, 200, request, env);
    }

    if (method === "POST") {
      const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
      if (!keys.length) {
        throw new HttpError(503, "Gemini is not connected yet. Add GEMINI_API_KEY in Cloudflare Worker Secrets.");
      }
      const projects = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, KV_PROJECTS_INDEX, []);
      const projectIdx = projects.findIndex((p) => p.id === projectId);
      if (projectIdx === -1) throw new HttpError(404, "Project not found");
      const project = projects[projectIdx];

      const configuredModel = (env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
      const models = Array.from(
        new Set([
          configuredModel,
          "gemini-3.5-flash-lite",
          "gemini-3.5-flash",
          "gemini-3-flash-preview",
          "gemini-3.1-flash-lite-preview",
          "gemini-flash-latest",
        ]),
      );
      const promptText = buildGeminiPrompt(project);

      let lastErr = "Gemini script generation failed.";
      for (const model of models) {
        for (const apiKey of keys) {
          const resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: promptText }] }],
                generationConfig: { temperature: 0.7, responseMimeType: "application/json" },
              }),
            },
          );
          if (!resp.ok) {
            lastErr = `Gemini HTTP ${resp.status}: ${(await resp.text()).slice(0, 240)}`;
            if (resp.status === 404 || resp.status === 400) break;
            continue;
          }
          const data = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
          const textOut = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
          const cleanedJson = textOut.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
          const plan = JSON.parse(cleanedJson) as Record<string, unknown>;
          if (!plan || !Array.isArray(plan.scenes) || !plan.scenes.length) {
            lastErr = "The generated plan is missing its scene list.";
            continue;
          }
          const createdAt = new Date().toISOString();
          await kvPutJson(env.STUDIO_KV, `plan:${projectId}`, { plan, created_at: createdAt });
          projects[projectIdx] = { ...project, status: "script_ready" };
          await kvPutJson(env.STUDIO_KV, KV_PROJECTS_INDEX, projects);
          return jsonResponse({ plan, created_at: createdAt }, 200, request, env);
        }
      }
      throw new HttpError(502, lastErr);
    }
  }

  return null;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    const guardResp = enforceStudioAccessGuard(request, env, url);
    if (guardResp) return guardResp;

    try {
      if (url.pathname === "/" && method === "GET") {
        return htmlResponse(
          `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="google-site-verification" content="gK8uQldVKOsSGJsqjCBCq78vlNg0C23FnbY5pLshBVM">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sanatan AI Video Studio</title>
</head>
<body><main><h1>Sanatan AI Video Studio</h1><p>Cloudflare Worker API is running.</p></main></body>
</html>`,
          200,
          request,
          env,
        );
      }

      if ((url.pathname === "/health" || url.pathname === "/api/health") && method === "GET") {
        return jsonResponse(
          {
            status: "ok",
            database: "connected",
            storage: "cloudflare_kv",
            app: "Sanatan AI Video Studio",
            version: "0.3.0",
            runtime: "cloudflare-workers",
            script_generation_configured: splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY).length > 0,
          },
          200,
          request,
          env,
        );
      }

      const routeHandlers = [
        () => handleStoryboardRoutes(request, env, url),
        () => handleProjectRoutes(request, env, url),
        () => handleMediaRoutes(request, env, ctx, url),
        () => handleVoiceRoutes(request, env, ctx, url),
        () => handleSongsRoutes(request, env, ctx, url),
        () => handleDriveRoutes(request, env, ctx, url),
        () => handleCanvaRoutes(request, env, url),
      ];

      for (const handler of routeHandlers) {
        const resp = await handler();
        if (resp) return resp;
      }

      return jsonResponse({ detail: "Not Found" }, 404, request, env);
    } catch (err) {
      if (err instanceof HttpError) {
        return jsonResponse({ detail: err.message }, err.status, request, env);
      }
      const message = err instanceof Error ? err.message : String(err);
      return jsonResponse({ detail: message.slice(0, 500) || "Internal Worker error" }, 500, request, env);
    }
  },
};
