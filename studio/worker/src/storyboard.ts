import {
  Env,
  HttpError,
  ProjectRecord,
  jsonResponse,
  kvGetJson,
  kvPutJson,
  splitKeyList,
} from "./types.js";

const KV_PROJECTS_INDEX = "projects:index";

const STYLE_LABELS: Record<string, string> = {
  photorealistic_mythology: "Cinematic Mythological Realism",
  devotional_oil_painting: "Devotional Oil Painting",
  traditional_indian_miniature: "Traditional Indian Miniature",
  cinematic_documentary: "Cinematic Devotional Documentary",
  spiritual_3d_unreal: "Spiritual 3D Unreal",
  divine_watercolor: "Divine Watercolor",
};

function buildStoryboardPrompt(opts: {
  prompt: string;
  sceneCount: number;
  visualStyle: string;
  voicePreset: string;
  format: "reel" | "youtube";
  language: string;
}): string {
  const aspect = opts.format === "reel" ? "9:16 vertical" : "16:9 horizontal";
  const styleDesc = STYLE_LABELS[opts.visualStyle] || opts.visualStyle || "Cinematic Mythological Realism";
  const topicLower = opts.prompt.toLowerCase();

  let iconographyGuidance = "";
  if (["shiva", "mahadev", "shiv", "शिव", "महादेव", "शंकर", "नीलकंठ"].some((t) => topicLower.includes(t))) {
    iconographyGuidance = `
SHAIVA ICONOGRAPHY LOCK:
Depict one consistent traditional form of Lord Shiva: calm ascetic face, matted jata hair with crescent moon, tripundra ash marks, third eye, rudraksha beads, coiled serpent around neck, trishula and damaru. Keep exact face, costume, marks, and attributes consistent across every scene.`;
  }

  return `You are an expert Indian devotional film director and storyboard writer for Sanatan AI Video Studio.
Break down the user's single story idea into exactly ${opts.sceneCount} sequential cinematic scenes.

USER STORY PROMPT: ${opts.prompt}
TARGET SCENES: ${opts.sceneCount}
FORMAT: ${aspect}
VISUAL STYLE: ${styleDesc}
PRIMARY VOICE PRESET: ${opts.voicePreset}
SPOKEN LANGUAGE: ${opts.language}
${iconographyGuidance}

RULES:
1. Create a compelling title, opening hook, and cohesive ${opts.sceneCount}-scene narrative arc (beginning, turning point, devotional climax, message).
2. For EACH scene:
   - "scene_number": 1..${opts.sceneCount}
   - "title": short 3-6 word scene title
   - "duration_seconds": integer between 5 and 12
   - "visual_prompt": detailed English photorealistic/cinematic prompt (${aspect}, ${styleDesc}, subject, expression, setting, motivated lighting, lens, NO text/watermarks inside image)
   - "motion_prompt": clear image-to-video subject + camera motion description in English
   - "dialogue_hindi": authentic, natural, pronounceable Hindi dialogue or narration line in Devanagari (1-2 expressive sentences, around 12-28 words so it fits nicely in 5-10 seconds of audio)
   - "has_lip_sync": boolean — set TRUE when a character/deity/narrator is speaking on camera in close-up or medium shot (so lip-sync should animate their lips to dialogue_hindi), set FALSE when it is a scenic wide shot, montage, or off-screen voiceover
   - "speaker_gender": "male" | "female" | "child"
   - "on_screen_text": short Devanagari overlay subtitle (3-6 words)
   - "sound_design": ambient/musical cue
3. Also build "character_bibles" for any recurring main character so their face, attire, and attributes remain identical across scenes.
4. Return ONLY valid JSON (no markdown fences) with keys:
{
  "title": "string",
  "hook": "string",
  "intro": "string",
  "full_narration": "all scene dialogue_hindi joined naturally",
  "character_bibles": [
    {
      "character_id": "kebab-case-id",
      "display_name": "name",
      "tradition_note": "note",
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
      "duration_seconds": 7,
      "visual_prompt": "string",
      "motion_prompt": "string",
      "dialogue_hindi": "string",
      "has_lip_sync": true,
      "speaker_gender": "male",
      "on_screen_text": "string",
      "sound_design": "string"
    }
  ],
  "thumbnail_prompt": "string",
  "description": "string",
  "hashtags": ["#Sanatan", "#Bhakti"],
  "youtube_tags": ["sanatan story", "hindi devotional"],
  "editing_notes": ["Keep lip-sync scenes centered on the speaker face."]
}`;
}

export async function handleStoryboardRoutes(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  if (url.pathname === "/api/storyboard/generate-story" && request.method.toUpperCase() === "POST") {
    const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
    if (!keys.length) {
      throw new HttpError(503, "Gemini is not connected yet. Add GEMINI_API_KEY / GEMINI_API_KEYS in Worker Secrets.");
    }

    const body = (await request.json()) as Record<string, unknown>;
    const prompt = String(body.prompt || "").trim();
    if (!prompt || prompt.length < 3) {
      throw new HttpError(422, "Story prompt is required (minimum 3 characters).");
    }

    const sceneCount = Math.max(4, Math.min(8, Math.round(Number(body.scene_count || 5))));
    const visualStyle = String(body.visual_style || "photorealistic_mythology").trim();
    const voicePreset = String(body.voice_preset || "male_hindi").trim();
    const format: "reel" | "youtube" = body.format === "youtube" ? "youtube" : "reel";
    const language: "Hindi" | "English" | "Hinglish" =
      body.language === "English" || body.language === "Hinglish" ? body.language : "Hindi";
    const requestedProjectId = String(body.project_id || "").trim();
    const saveProject = body.save_project !== false;

    const configuredModel = (env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
    const models = Array.from(
      new Set([configuredModel, "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.6-flash", "gemini-3.8-flash"]),
    );
    const geminiPrompt = buildStoryboardPrompt({
      prompt,
      sceneCount,
      visualStyle,
      voicePreset,
      format,
      language,
    });

    let generatedPlan: Record<string, unknown> | null = null;
    let modelUsed = configuredModel;
    let lastErr = "Gemini storyboard generation failed.";

    for (const model of models) {
      for (const apiKey of keys) {
        try {
          const generationConfig: Record<string, unknown> = {
            temperature: 0.72,
            responseMimeType: "application/json",
          };
          if (!model.includes("lite")) {
            generationConfig.thinkingConfig = { thinkingBudget: 0 };
          }
          const resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: geminiPrompt }] }],
                generationConfig,
              }),
              signal: AbortSignal.timeout(38000),
            },
          );
          if (!resp.ok) {
            lastErr = `Gemini HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`;
            if (resp.status === 400 || resp.status === 404 || resp.status === 503) break;
            continue;
          }
          const data = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
          const textOut = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
          const cleanedJson = textOut.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
          const startIdx = cleanedJson.indexOf("{");
          const endIdx = cleanedJson.lastIndexOf("}");
          const jsonSlice = startIdx >= 0 && endIdx > startIdx ? cleanedJson.slice(startIdx, endIdx + 1) : cleanedJson;
          const parsed = JSON.parse(jsonSlice) as Record<string, unknown>;
          if (parsed && Array.isArray(parsed.scenes) && parsed.scenes.length > 0) {
            generatedPlan = parsed;
            modelUsed = model;
            break;
          }
          lastErr = "Generated storyboard plan is missing scenes.";
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      if (generatedPlan) break;
    }

    if (!generatedPlan) {
      throw new HttpError(502, lastErr);
    }

    const rawScenes = (generatedPlan.scenes as Array<Record<string, unknown>>).slice(0, sceneCount);
    const normalizedScenes = rawScenes.map((sc, idx) => {
      const sceneNum = Number(sc.scene_number || idx + 1);
      const dialogueHindi = String(sc.dialogue_hindi || sc.narration || "").trim();
      const motionPrompt = String(sc.motion_prompt || sc.animation_prompt || "subtle cinematic camera push-in, natural ambient motion").trim();
      const hasLipSync = typeof sc.has_lip_sync === "boolean" ? sc.has_lip_sync : idx % 2 === 0;
      return {
        scene_number: sceneNum,
        title: String(sc.title || `Scene ${sceneNum}`).trim(),
        duration_seconds: Math.max(4, Math.min(15, Number(sc.duration_seconds || 7))),
        visual_prompt: String(sc.visual_prompt || "").trim(),
        motion_prompt: motionPrompt,
        animation_prompt: motionPrompt,
        dialogue_hindi: dialogueHindi,
        narration: dialogueHindi,
        has_lip_sync: hasLipSync,
        speaker_gender: String(sc.speaker_gender || (voicePreset.includes("female") ? "female" : "male")),
        style_preset: visualStyle,
        camera_motion: hasLipSync ? "gentle_breathing_ambient" : "dolly_push_in",
        character_ids: Array.isArray(sc.character_ids) ? sc.character_ids : [],
        on_screen_text: String(sc.on_screen_text || "").trim(),
        sound_design: String(sc.sound_design || "").trim(),
      };
    });

    const totalDuration = normalizedScenes.reduce((sum, s) => sum + s.duration_seconds, 0);
    const title = String(generatedPlan.title || prompt.slice(0, 80)).trim();
    const fullNarration =
      String(generatedPlan.full_narration || "").trim() ||
      normalizedScenes.map((s) => s.dialogue_hindi).filter(Boolean).join(" ");

    const plan = {
      ...generatedPlan,
      title,
      hook: String(generatedPlan.hook || normalizedScenes[0]?.dialogue_hindi || "").trim(),
      intro: String(generatedPlan.intro || "").trim(),
      full_narration: fullNarration,
      visual_style: visualStyle,
      voice_preset: voicePreset,
      scenes: normalizedScenes,
      model: modelUsed,
    };

    let project: ProjectRecord | null = null;
    if (saveProject) {
      const nowIso = new Date().toISOString();
      const projects = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, KV_PROJECTS_INDEX, []);
      if (requestedProjectId) {
        const idx = projects.findIndex((p) => p.id === requestedProjectId);
        if (idx !== -1) {
          projects[idx] = { ...projects[idx], title, status: "script_ready" };
          project = projects[idx];
        }
      }
      if (!project) {
        project = {
          id: requestedProjectId || crypto.randomUUID(),
          title: title.slice(0, 160),
          topic: prompt.slice(0, 2000),
          format,
          language,
          style: STYLE_LABELS[visualStyle] || visualStyle,
          duration_seconds: Math.max(15, totalDuration),
          status: "script_ready",
          created_at: nowIso,
        };
        projects.unshift(project);
      }
      await kvPutJson(env.STUDIO_KV, KV_PROJECTS_INDEX, projects.slice(0, 100));
      await kvPutJson(env.STUDIO_KV, `plan:${project.id}`, { plan, created_at: nowIso });
    }

    return jsonResponse(
      {
        title,
        hook: plan.hook,
        full_narration: fullNarration,
        visual_style: visualStyle,
        voice_preset: voicePreset,
        model: modelUsed,
        scenes: normalizedScenes,
        plan,
        project,
      },
      200,
      request,
      env,
    );
  }

  return null;
}
