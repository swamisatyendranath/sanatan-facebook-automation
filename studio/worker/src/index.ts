import {
  Env,
  HttpError,
  ProjectRecord,
  arrayBufferToBase64,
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
import {
  auditRequiredCharacters,
  computeStoryboardSchedule,
  handleStoryboardRoutes,
  normalizeAndPaceScenes,
  normalizeStoryArcBlueprint,
} from "./storyboard.js";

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

function isPhotorealisticStyle(style: string): boolean {
  const s = String(style || "").trim().toLowerCase();
  return s === "photorealistic_mythology" || s === "cinematic_documentary" || s.includes("photorealistic") || s.includes("documentary");
}

function buildGeminiPrompt(project: ProjectRecord): string {
  const language = project.language;
  const duration = Math.max(20, Math.min(300, Number(project.duration_seconds || 90)));
  const sceneCount = Math.max(4, Math.min(20, Math.round(duration / 9)));
  const aspect = project.format === "reel" ? "9:16 vertical" : "16:9 horizontal";
  const topicLower = `${project.title} ${project.topic}`.toLowerCase();
  const useRealismLock = isPhotorealisticStyle(project.style);
  const styleRequirementBlock = useRealismLock
    ? `VISUAL REALISM REQUIREMENT (HIGHEST PRIORITY): Create a single photorealistic live-action film frame, as if photographed on location for a premium Indian mythological feature film. Show believable human performers with natural anatomy (strictly two arms and five fingers per hand), real skin texture, individual hair, physically crafted textiles and metal ornaments, practical sets/locations, motivated natural or practical lighting, real lens depth and restrained film color. No cartoon, anime, illustration, painting, plastic CGI, collage, split panels, lettering or watermark.`
    : `VISUAL STYLE REQUIREMENT (HIGHEST PRIORITY): Strictly follow the chosen style "${project.style}". Maintain uniform linework/medium, color palette, character proportions, and lighting across every scene (strictly two arms and five fingers per hand unless specified, no text/watermark). Do NOT force live-action photorealism when a 2D storybook, comic, miniature, watercolor, or painted style is selected.`;

  let iconographyGuidance = "";
  if (["shiva", "mahadev", "shiv", "शिव", "महादेव", "शंकर", "नीलकंठ"].some((t) => topicLower.includes(t))) {
    iconographyGuidance = `
SHAIVA ICONOGRAPHY LOCK FOR THIS PROJECT:
Depict one consistent, reverent traditional form of Lord Shiva: calm ascetic face; matted jatā hair with a clearly visible crescent moon; a subtle Ganga stream emerging from the jatā only when the scene calls for it; tripundra horizontal sacred ash marks and a clearly placed third eye; rudraksha beads; blue-throat Neelkanth detail only if visually appropriate; tiger-skin or simple traditional ascetic cloth; serpent respectfully coiled around the neck; trishula and damaru as distinct recognizable attributes. Do not replace these with a generic fantasy king's crown, random armor, extra weapons or arbitrary jewelry. Keep the same face, hair arrangement, marks, serpent, costume and attribute placement in every scene.
`;
  }

  return `You are the senior scriptwriter and documentary storyboard director for Sanatan AI Video Studio.
Create a complete, viewer-friendly, emotionally engaging devotional/mythological story arc and production plan.
PROJECT TITLE: ${project.title}
TOPIC: ${project.topic}
LANGUAGE: ${language}
TARGET DURATION: ${duration} seconds (story-driven pacing up to 300s / 5 min max)
FORMAT: ${aspect}
VISUAL STYLE: ${project.style}
${styleRequirementBlock}
ICONOGRAPHY ACCURACY IS ESSENTIAL: Follow established Hindu scriptural and widely recognized traditional iconography for the named deity. Never put title text inside the generated image.
${iconographyGuidance}
First construct "story_arc" (setup, escalation_turning_point, climax, resolution, required_characters) so NO required character or plot beat disappears mid-story, then write approximately ${sceneCount} scenes totaling about ${duration} seconds.
Write all spoken narration/dialogue in ${language}. Keep narration natural, clear, and viewer-friendly.
Before writing scenes, create a reusable character bible for EVERY character in "story_arc.required_characters".
Return ONLY valid JSON with exactly these keys:
{
 "title": "string",
 "hook": "string",
 "intro": "string",
 "story_arc": {
  "premise": "string",
  "setup": "string",
  "escalation_turning_point": "string",
  "climax": "string",
  "resolution": "string",
  "recommended_duration_seconds": ${duration},
  "required_characters": ["stable-kebab-case-id"]
 },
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
   "title": "string",
   "duration_sec": 8,
   "narration_or_dialogue": "spoken line matching visual action and setting",
   "character_ids": ["stable-kebab-case-id"],
   "visual_prompt": "detailed still-image prompt repeating character identity traits and matching spoken location/action",
   "transition_from_prev": "explicit visual/camera/action bridge from previous scene",
   "transition_to_next": "explicit visual/camera/action bridge to next scene",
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
    const duration = Math.max(15, Math.min(300, Math.round(Number(body.duration_seconds || 60))));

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
        "character_voices",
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
          const rawPlan = JSON.parse(cleanedJson) as Record<string, unknown>;
          if (!rawPlan || !Array.isArray(rawPlan.scenes) || !rawPlan.scenes.length) {
            lastErr = "The generated plan is missing its scene list.";
            continue;
          }
          const schedule = computeStoryboardSchedule({
            production_mode: project.format === "youtube" ? "documentary" : "shorts",
            target_duration_seconds: project.duration_seconds,
            scenes: rawPlan.scenes.length,
            story_driven: true,
          });
          const characterBibles = Array.isArray(rawPlan.character_bibles)
            ? (rawPlan.character_bibles as Array<Record<string, unknown>>)
            : [];
          const normalizedScenes = normalizeAndPaceScenes(
            rawPlan.scenes as Array<Record<string, unknown>>,
            {
              schedule,
              visualStyle: project.style || "photorealistic_mythology",
              voicePreset: "male_hindi",
              characterBibles,
            },
          );
          const storyArc = normalizeStoryArcBlueprint(rawPlan, characterBibles, normalizedScenes, project.topic);
          const continuityReport = auditRequiredCharacters(storyArc.required_characters, characterBibles, normalizedScenes);
          const plan = {
            ...rawPlan,
            story_arc: storyArc,
            continuity_report: continuityReport,
            scenes: normalizedScenes,
            full_narration:
              normalizedScenes.map((s) => s.narration_or_dialogue).filter(Boolean).join(" ") ||
              String(rawPlan.full_narration || "").trim(),
          };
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

      if (url.pathname === "/api/studio/export/trigger-github-stitch" && method === "POST") {
        const ghToken = (env.GITHUB_DISPATCH_TOKEN || "").trim();
        const ghRepo = (env.GITHUB_REPO || "swamisatyendranath/sanatan-facebook-automation").trim();
        if (!ghToken) {
          return jsonResponse(
            {
              detail:
                "Server-side FFmpeg is unavailable on Cloudflare Workers and GITHUB_DISPATCH_TOKEN is not configured. Configure the Python backend URL or add GITHUB_DISPATCH_TOKEN secret to dispatch story-stitch-mp4.yml.",
            },
            503,
            request,
            env,
          );
        }
        const body = (await request.json()) as { manifest?: Record<string, unknown>; output_name?: string; ref?: string };
        const manifestJson = JSON.stringify(body.manifest || {});
        const manifestB64 = arrayBufferToBase64(new TextEncoder().encode(manifestJson));
        if (manifestB64.length > 60_000) {
          return jsonResponse(
            { detail: "Manifest exceeds GitHub workflow_dispatch inline input cap (60 KB). Upload media to public HTTPS URLs or use the Python backend FFmpeg stitch endpoint." },
            413,
            request,
            env,
          );
        }
        const outName = String(body.output_name || "sanatan-full-story.mp4").replace(/[^A-Za-z0-9._-]+/g, "_");
        const ref = String(body.ref || "premium-upgrade");
        const ghResp = await fetch(
          `https://api.github.com/repos/${ghRepo}/actions/workflows/story-stitch-mp4.yml/dispatches`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${ghToken}`,
              Accept: "application/vnd.github+json",
              "User-Agent": "Sanatan-Studio-Worker",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              ref,
              inputs: {
                manifest_json_b64: manifestB64,
                output_name: outName,
              },
            }),
          },
        );
        if (!ghResp.ok) {
          const errText = (await ghResp.text()).slice(0, 240);
          return jsonResponse({ detail: `GitHub dispatch failed (HTTP ${ghResp.status}): ${errText}` }, 502, request, env);
        }
        return jsonResponse(
          {
            dispatched: true,
            workflow: "story-stitch-mp4.yml",
            actions_url: `https://github.com/${ghRepo}/actions/workflows/story-stitch-mp4.yml`,
            output_name: outName,
          },
          202,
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
