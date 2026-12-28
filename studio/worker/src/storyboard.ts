import {
  Env,
  HttpError,
  ProjectRecord,
  arrayBufferToBase64,
  jsonResponse,
  kvGetJson,
  kvPutJson,
  splitKeyList,
} from "./types.js";

const KV_PROJECTS_INDEX = "projects:index";

export type ProductionMode = "shorts" | "documentary";

export const DOCUMENTARY_CHAPTERS = [
  "Introduction / Hook",
  "Historical / Scriptural Context",
  "Core Katha",
  "Divine Climax",
  "Spiritual Takeaway",
] as const;

export const DEFAULT_VIDEO_NEGATIVE_PROMPT =
  "extra limbs, extra arms, extra fingers, fused fingers, duplicate characters, double characters, split screen, split panel, collage, cropped head, cropped feet, morphing faces, distorted face, watermark, text overlay";

const STYLE_LABELS: Record<string, string> = {
  photorealistic_mythology: "Cinematic Mythological Realism",
  devotional_oil_painting: "Devotional Oil Painting",
  traditional_indian_miniature: "Traditional Indian Miniature",
  cinematic_documentary: "Cinematic Devotional Documentary",
  spiritual_3d_unreal: "Spiritual 3D Unreal",
  divine_watercolor: "Divine Watercolor",
  flat_2d_storybook: "Flat 2D Storybook / Comic",
};

export interface StoryArcBlueprint {
  premise: string;
  setup: string;
  escalation_turning_point: string;
  climax: string;
  resolution: string;
  recommended_duration_seconds: number;
  required_characters: string[];
}

export interface ContinuityAuditReport {
  required_characters: string[];
  character_scene_map: Record<string, number[]>;
  missing_characters_from_scenes: string[];
  all_required_characters_tracked: boolean;
}

interface StoryboardSchedule {
  productionMode: ProductionMode;
  durationMode: "story_driven" | "fixed";
  format: "reel" | "youtube";
  aspectRatio: "9:16" | "16:9";
  resolution: "1080x1920" | "1920x1080";
  canvaPreset: "shorts" | "thumbnail";
  scenesMode: "auto" | "manual";
  targetDurationSeconds: number;
  clipCount: number;
  avgClipSeconds: number;
}

export function computeStoryboardSchedule(body: Record<string, unknown>): StoryboardSchedule {
  const rawMode = String(body.production_mode || body.format || "shorts").trim().toLowerCase();
  const isDocumentary = rawMode === "documentary" || rawMode === "youtube" || rawMode === "landscape";
  const productionMode: ProductionMode = isDocumentary ? "documentary" : "shorts";
  const format: "reel" | "youtube" = isDocumentary ? "youtube" : "reel";
  const aspectRatio: "9:16" | "16:9" = isDocumentary ? "16:9" : "9:16";
  const resolution = isDocumentary ? "1920x1080" : "1080x1920";
  const canvaPreset = isDocumentary ? "thumbnail" : "shorts";

  const rawDurationToken = body.target_duration_seconds ?? body.duration_seconds ?? body.target_duration_sec;
  const rawDurationStr = String(rawDurationToken ?? "").trim().toLowerCase();
  const isStoryDrivenDuration =
    body.story_driven === true ||
    String(body.duration_mode || "").trim().toLowerCase() === "story_driven" ||
    rawDurationStr === "auto" ||
    rawDurationStr === "story" ||
    rawDurationStr === "story_driven" ||
    (rawDurationToken === undefined && String(body.scenes ?? body.scene_count ?? "auto").trim().toLowerCase() === "auto");

  const durationMode: "story_driven" | "fixed" = isStoryDrivenDuration ? "story_driven" : "fixed";
  const rawTargetDuration = Number(rawDurationToken ?? (isDocumentary ? 180 : isStoryDrivenDuration ? 90 : 45));
  const maxStoryCap = 300;
  const defaultFallbackDur = isDocumentary ? 180 : isStoryDrivenDuration ? 90 : 45;
  const targetDurationSeconds = isDocumentary
    ? Math.max(60, Math.min(maxStoryCap, Math.round(Number.isFinite(rawTargetDuration) && rawTargetDuration > 0 ? rawTargetDuration : defaultFallbackDur)))
    : Math.max(20, Math.min(maxStoryCap, Math.round(Number.isFinite(rawTargetDuration) && rawTargetDuration > 0 ? rawTargetDuration : defaultFallbackDur)));

  const rawScenes = body.scenes ?? body.scene_count;
  const isAutoScenes =
    rawScenes === undefined ||
    rawScenes === null ||
    String(rawScenes).trim().toLowerCase() === "auto" ||
    String(rawScenes).trim() === "";

  let clipCount: number;
  if (isAutoScenes) {
    if (!isDocumentary) {
      // Shorts / story-driven vertical: scale cleanly from 5 clips (~30-45s) up to 20 clips (~180s / 3 min)
      const clipSpan = durationMode === "story_driven" ? 9 : 7.5;
      const minAuto = durationMode === "story_driven" ? 6 : 5;
      clipCount = Math.max(minAuto, Math.min(20, Math.round(targetDurationSeconds / clipSpan)));
    } else {
      // Full Documentary (~10-12s/clip): ~12-16 for 2-3m, ~22-30 for 5m, ~35-45 for 8-10m
      if (targetDurationSeconds <= 150) {
        clipCount = Math.max(11, Math.min(14, Math.round(targetDurationSeconds / 10)));
      } else if (targetDurationSeconds <= 210) {
        clipCount = Math.max(14, Math.min(18, Math.round(targetDurationSeconds / 11)));
      } else if (targetDurationSeconds <= 360) {
        clipCount = Math.max(22, Math.min(30, Math.round(targetDurationSeconds / 10.5)));
      } else {
        clipCount = Math.max(35, Math.min(45, Math.round(targetDurationSeconds / 12.5)));
      }
    }
  } else {
    clipCount = Math.max(2, Math.min(48, Math.round(Number(rawScenes) || 6)));
  }

  const avgClipSeconds = Math.max(4, Math.round((targetDurationSeconds / clipCount) * 10) / 10);

  return {
    productionMode,
    durationMode,
    format,
    aspectRatio,
    resolution,
    canvaPreset,
    scenesMode: isAutoScenes ? "auto" : "manual",
    targetDurationSeconds,
    clipCount,
    avgClipSeconds,
  };
}

function defaultChapterForIndex(idx: number, total: number, isDocumentary: boolean): string {
  if (!isDocumentary) {
    if (idx === 0) return "Visual Hook (3-5s)";
    if (idx >= total - 1) return "Climax & Sacred Takeaway";
    return "Rapid Narrative Beat";
  }
  const ratio = total > 1 ? idx / (total - 1) : 0;
  if (ratio < 0.14) return DOCUMENTARY_CHAPTERS[0];
  if (ratio < 0.34) return DOCUMENTARY_CHAPTERS[1];
  if (ratio < 0.72) return DOCUMENTARY_CHAPTERS[2];
  if (ratio < 0.88) return DOCUMENTARY_CHAPTERS[3];
  return DOCUMENTARY_CHAPTERS[4];
}

function buildStoryboardPrompt(opts: {
  prompt: string;
  schedule: StoryboardSchedule;
  visualStyle: string;
  voicePreset: string;
  language: string;
  storyArcHint?: StoryArcBlueprint | null;
  characterBiblesHint?: Array<Record<string, unknown>>;
  batchRange?: { startScene: number; endScene: number; chaptersHint: string };
}): string {
  const { schedule } = opts;
  const isDoc = schedule.productionMode === "documentary";
  const aspectDesc = `${schedule.aspectRatio} ${isDoc ? "horizontal widescreen" : "vertical portrait"} (${schedule.resolution})`;
  const styleDesc = STYLE_LABELS[opts.visualStyle] || opts.visualStyle || "Cinematic Mythological Realism";
  const topicLower = opts.prompt.toLowerCase();

  const locks: string[] = [];
  if (["shiva", "mahadev", "shiv", "शिव", "महादेव", "शंकर", "नीलकंठ"].some((t) => topicLower.includes(t))) {
    locks.push(`SHAIVA ICONOGRAPHY LOCK:
Depict one consistent traditional form of Lord Shiva: calm ascetic ash-toned face, matted jata hair with crescent moon, tripundra ash marks, third eye, rudraksha beads, coiled serpent around neck, trishula and damaru. Keep exact face, costume, marks, and attributes consistent across every scene.`);
  }
  if (["krishna", "shri krishna", "कान्हा", "कृष्ण", "श्रीकृष्ण", "द्वारकाधीश", "dwarka", "mathura", "vrindavan", "sudama", "सुदामा"].some((t) => topicLower.includes(t))) {
    locks.push(`VAISHNAVA / SHRI KRISHNA ICONOGRAPHY LOCK:
Depict Lord Shri Krishna consistently in all scenes: radiant dark cloud-blue complexion, serene compassionate face with white/sandalwood Vaishnava Urdhva Pundra tilak, golden crown (mukut) adorned with a single peacock feather, lustrous yellow silk pitambara dhoti, Vaijayanti flower garland, gold flute or royal Dwarka ornaments when depicted as king. Never drop Krishna's peacock crown or yellow pitambara across scenes.`);
  }
  if (["sudama", "सुदामा", "poor brahmin", "निर्धन ब्राह्मण", "दरिद्र"].some((t) => topicLower.includes(t))) {
    locks.push(`SUDAMA / HUMBLE ASCETIC BRAHMIN LOCK (CRITICAL COSTUME CONTRAST):
Depict Sudama strictly as a lean, humble, weathered poor ascetic Brahmin — modest chandan tilak, simple hair with traditional Brahmin shikha tuft, wearing ONLY a plain worn/torn off-white or pale faded cotton dhoti and simple frayed cloth shoulder wrap, bare dusty feet, holding a small humble knotted cloth bundle of puffed rice (tandul/chawal). STRICTLY FORBIDDEN for Sudama in EVERY scene unless the story explicitly says otherwise: NO golden crown, NO royal silk robes, NO gold necklaces, NO jewels, NO regal turban.`);
  }
  const iconographyGuidance = locks.length ? `\n${locks.join("\n\n")}` : "";

  const batchCount = opts.batchRange
    ? opts.batchRange.endScene - opts.batchRange.startScene + 1
    : schedule.clipCount;
  const startNum = opts.batchRange?.startScene ?? 1;
  const endNum = opts.batchRange?.endScene ?? schedule.clipCount;

  const pacingRule = isDoc || schedule.durationMode === "story_driven"
    ? `STORY-DRIVEN FULL ARC PACING (~${schedule.targetDurationSeconds}s total, max 300s / 5 min narrative depth, ~${Math.round(schedule.avgClipSeconds)}s/clip, ~2.2 ${opts.language} words/sec):
- Build a complete, unhurried mythological narrative arc across 4 story phases: Setup / Origin -> Escalation / Turning Point -> Climax -> Resolution / Moral Grace.
- NEVER rush or compress critical story beats. Size each scene's "duration_sec" (6s to 15s) naturally to its dramatic moment and spoken narration (~13 to 32 natural words per scene at ~2.2 words/sec).`
    : `SHORTS / REELS PACING (${schedule.targetDurationSeconds}s total, ~${Math.round(schedule.avgClipSeconds)}s/clip, ~2.2 Hindi words/sec):
- Scene 1 MUST be a gripping 4-6 second visual & verbal hook (~8-13 Hindi words).
- Scenes 2..${schedule.clipCount} are clear story beats scaled naturally (~6-10 seconds each, ~13-22 Hindi words per scene) so viewers follow every event smoothly.`;

  const rangeInstruction = opts.batchRange
    ? `Generate ONLY scenes ${startNum} through ${endNum} (exactly ${batchCount} scenes, numbered ${startNum}..${endNum}) of this ${schedule.clipCount}-scene production. Focus chapters: ${opts.batchRange.chaptersHint}.`
    : `Construct a complete, viewer-friendly story_arc FIRST (setup, escalation/turning point, climax, resolution, required_characters), then break it down into ${schedule.clipCount} sequential scenes numbered 1..${schedule.clipCount}.`;

  const lockedArcContext = opts.storyArcHint
    ? `\nLOCKED STORY ARC BLUEPRINT (FOLLOW STRICTLY):\n${JSON.stringify(opts.storyArcHint)}`
    : "";
  const lockedBiblesContext = opts.characterBiblesHint?.length
    ? `\nLOCKED CHARACTER BIBLES (PRESERVE EXACT CHARACTER IDS & VISUAL TRAITS):\n${JSON.stringify(opts.characterBiblesHint)}`
    : "";

  return `You are an expert Indian devotional film director and storyboard writer for Sanatan AI Video Studio.
${rangeInstruction}

USER STORY PROMPT: ${opts.prompt}
PRODUCTION MODE: ${isDoc ? "Full Documentary (16:9)" : `Vertical Narrative (${schedule.aspectRatio})`}
DURATION MODE: ${schedule.durationMode === "story_driven" ? `Story-Driven Full Arc (max 300s / 5 min, targeting ~${schedule.targetDurationSeconds}s)` : `Target ~${schedule.targetDurationSeconds}s`}
LOCKED ASPECT RATIO: ${aspectDesc}
VISUAL STYLE: ${styleDesc}
PRIMARY VOICE PRESET: ${opts.voicePreset}
SPOKEN LANGUAGE: ${opts.language}
${iconographyGuidance}${lockedArcContext}${lockedBiblesContext}
${pacingRule}

RULES FOR CHARACTER TRACKING & CONTINUITY:
- Identify EVERY recurring or story-critical character in "story_arc.required_characters" (kebab-case character_id slugs) and give each an entry in "character_bibles".
- Ensure NO required character or crucial plot beat disappears mid-story: every scene MUST declare "character_ids" and visibly stage those characters.

RULES FOR EACH SCENE (${startNum}..${endNum}):
- "scene_number": integer (${startNum}..${endNum})
- "chapter": narrative beat / chapter label (e.g. "Setup", "Escalation & Turning Point", "Divine Climax", "Peaceful Resolution")
- "title": clear 3-7 word scene title
- "duration_sec": integer seconds sized naturally to the beat and spoken line (no cramped rushing)
- "character_ids": array of ALL "character_id" slugs from "character_bibles" visible in this scene
- "narration_or_dialogue": clear, natural, viewer-friendly ${opts.language} narration/dialogue in Devanagari (or English if requested) timed cleanly to "duration_sec"
- "dialogue_hindi": same spoken script line for compatibility
- "visual_prompt": detailed English photorealistic/cinematic prompt strictly framed for ${aspectDesc} in ${styleDesc}. CRITICAL RULES:
  (1) SINGLE UNDIVIDED CAMERA FRAME: depict ONE single clear visual moment in ONE continuous photograph (NEVER combine two sequential actions/panels or split top/bottom frames; NEVER obstruct a climax character's face or raised hand behind another character or thick smoke).
  (2) VISUAL-TO-NARRATION SYNC: every place, action, prop, and pose mentioned in "narration_or_dialogue" MUST visibly appear in this exact scene (e.g. open snowy Himalayan mountains when Himalaya is spoken; foreground/background depth framing in ${schedule.aspectRatio} so both interacting characters remain fully visible and uncropped).
  (3) SCENE VARIATION: vary shot scale (wide/medium/close-up), character pose, and environment across consecutive scenes.
  (4) ANATOMICAL & IDENTITY CLARITY: restate canonical complexion, hair/jatā/crown, and costume; strictly 2 arms and 5 fingers per hand; generous headroom; NO text/watermarks.
- "transition_from_prev": explicit visual/camera/action bridge connecting cleanly from scene ${startNum === 1 ? "(opening fade-in from ambient mist)" : "N-1"} into this scene
- "transition_to_next": explicit visual/camera/action bridge leading smoothly out of this scene into the next beat (or final calm fade-out)
- "motion_prompt": vivid image-to-video kinetic motion prompt in English (breathing, eye gaze, expressive mudra/gesture, wind-blown hair/robes, atmospheric smoke/snow/aura particles, forward-facing camera parallax without awkward twists)
- "camera_angle": concrete shot angle strictly locked to ${schedule.aspectRatio} (e.g. "full-body ${schedule.aspectRatio} low-angle wide", "medium-wide ${schedule.aspectRatio} eye-level", "${schedule.aspectRatio} crane-down establishing")
- "subject_count": integer count of distinct visible characters in frame (e.g. 1, 2)
- "negative_prompt": anti-artifact exclusions string (must cover extra limbs/fingers, duplicate/double characters, split/collage frames, cropped head/feet, morphing faces, watermark, text overlay)
- "animation_parts": when duration_sec > 5, optional array of sequential parts (e.g. "1A", "1B") each with { "part_label", "motion_prompt", "camera_angle", "subject_count", "negative_prompt" }
- "camera_motion": one of "dolly_push_in" | "gentle_breathing_ambient" | "crane_tilt_up" | "pan_left_to_right"
- "has_lip_sync": boolean
- "speaker_gender": "male" | "female" | "child"
- "on_screen_text": concise overlay phrase (3-6 words)
- "sound_design": ambient/musical cue

Return ONLY valid JSON (no markdown fences) with keys:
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
    "recommended_duration_seconds": ${schedule.targetDurationSeconds},
    "required_characters": ["kebab-case-id"]
  },
  "character_bibles": [
    {
      "character_id": "kebab-case-id",
      "display_name": "name",
      "tradition_note": "ENGLISH iconography note",
      "visual_identity": {"face":"crisp ENGLISH facial traits", "complexion":"ENGLISH skin complexion", "hair":"ENGLISH hair/jata description", "crown":"ENGLISH crown or 'none'", "costume":"ENGLISH attire/fabric description", "jewellery":"ENGLISH ornaments", "body":"ENGLISH build", "attributes":"ENGLISH sacred props", "aura":"ENGLISH light/aura"},
      "fixed_attributes": ["ENGLISH visual anchor"],
      "continuity_rules": ["ENGLISH continuity rule"],
      "negative_constraints": ["ENGLISH exclusions e.g. no golden crown, no royal silk robes"]
    }
  ],
  "scenes": [
    {
      "scene_number": ${startNum},
      "chapter": "${isDoc ? "Introduction / Hook" : "Setup"}",
      "title": "string",
      "duration_sec": ${isDoc ? 10 : 7},
      "character_ids": ["kebab-case-id"],
      "narration_or_dialogue": "string",
      "dialogue_hindi": "string",
      "visual_prompt": "string",
      "transition_from_prev": "string",
      "transition_to_next": "string",
      "motion_prompt": "string",
      "camera_angle": "full-body ${schedule.aspectRatio} eye-level wide",
      "subject_count": 1,
      "negative_prompt": "${DEFAULT_VIDEO_NEGATIVE_PROMPT}",
      "animation_parts": [
        {
          "part_label": "${startNum}A",
          "motion_prompt": "string",
          "camera_angle": "full-body ${schedule.aspectRatio} eye-level wide",
          "subject_count": 1,
          "negative_prompt": "${DEFAULT_VIDEO_NEGATIVE_PROMPT}"
        }
      ],
      "camera_motion": "dolly_push_in",
      "has_lip_sync": false,
      "speaker_gender": "male",
      "on_screen_text": "string",
      "sound_design": "string"
    }
  ],
  "thumbnail_prompt": "detailed ${aspectDesc} thumbnail prompt with dramatic central focus",
  "description": "string",
  "hashtags": ["#Sanatan", "#Bhakti"],
  "youtube_tags": ["sanatan story", "hindi devotional"],
  "editing_notes": ["Lock aspect ratio to ${schedule.aspectRatio} across visuals and export."]
}`;
}

async function callGeminiJsonObject(
  env: Env,
  geminiPrompt: string,
  validator: (parsed: Record<string, unknown>) => boolean,
  preferredKeyIndex = 0,
): Promise<{ plan: Record<string, unknown>; modelUsed: string }> {
  const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
  const rotatedKeys = keys.map((_, idx) => keys[(idx + preferredKeyIndex) % keys.length]);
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

  let lastErr = "Gemini storyboard generation failed.";
  for (const model of models) {
    for (const apiKey of rotatedKeys) {
      try {
        const generationConfig: Record<string, unknown> = {
          temperature: 0.72,
          responseMimeType: "application/json",
          maxOutputTokens: 16384,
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
            signal: AbortSignal.timeout(55000),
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
        if (parsed && validator(parsed)) {
          return { plan: parsed, modelUsed: model };
        }
        lastErr = "Generated storyboard payload failed validation.";
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
  }
  throw new HttpError(502, lastErr);
}

async function planMythologyStoryArc(
  env: Env,
  opts: { prompt: string; schedule: StoryboardSchedule; language: string; visualStyle: string },
): Promise<{ storyArc: StoryArcBlueprint; characterBibles: Array<Record<string, unknown>>; idealClipCount: number; idealDurationSec: number } | null> {
  const maxDur = 300;
  const minDur = opts.schedule.productionMode === "documentary" ? 60 : 40;
  const plannerPrompt = `You are a master Indian mythological storyteller and continuity director.
Design the FULL narrative arc FIRST so viewers understand every motivation, turning point, climax, and moral without rushing.

USER STORY IDEA: ${opts.prompt}
SPOKEN LANGUAGE: ${opts.language}
FORMAT: ${opts.schedule.aspectRatio} (${opts.schedule.productionMode})
ALLOWED DURATION RANGE: ${minDur} to ${maxDur} seconds (use 60-300s when the story needs rich multi-character beats; max 5 minutes).

Return ONLY strict JSON:
{
  "story_arc": {
    "premise": "1-sentence core spiritual premise",
    "setup": "Opening situation, character motivations, initial devotion/boon",
    "escalation_turning_point": "How conflict arises and forces a turning point",
    "climax": "Decisive confrontation or divine intervention",
    "resolution": "Peace restored and closing devotional grace",
    "recommended_duration_seconds": 90,
    "ideal_scene_count": 10,
    "required_characters": ["kebab-case-id"]
  },
  "character_bibles": [
    {
      "character_id": "kebab-case-id",
      "display_name": "name",
      "tradition_note": "ENGLISH iconography context",
      "visual_identity": {"face":"crisp ENGLISH facial traits", "complexion":"ENGLISH skin tone", "hair":"ENGLISH hair/jata", "crown":"ENGLISH crown or 'none'", "costume":"ENGLISH attire/fabric", "jewellery":"ENGLISH ornaments", "body":"ENGLISH build", "attributes":"ENGLISH props", "aura":"ENGLISH light/aura"},
      "fixed_attributes": ["ENGLISH visual anchor"],
      "continuity_rules": ["ENGLISH continuity rule"],
      "negative_constraints": ["ENGLISH exclusions e.g. no golden crown"]
    }
  ]
}
IMPORTANT: Write ALL fields inside character_bibles[].visual_identity and negative_constraints in clear ENGLISH visual keywords so image generation models follow exact iconography (e.g. Shiva wears tiger skin & silver crescent in matted jata, NO golden crown) even when narration is in Hindi.`;

  try {
    const { plan } = await callGeminiJsonObject(
      env,
      plannerPrompt,
      (p) => Boolean(p.story_arc && typeof p.story_arc === "object"),
      0,
    );
    const arcObj = plan.story_arc as Record<string, unknown>;
    const rawRecDur = Number(arcObj.recommended_duration_seconds || opts.schedule.targetDurationSeconds || 90);
    const idealDurationSec = Math.max(minDur, Math.min(maxDur, Math.round(Number.isFinite(rawRecDur) ? rawRecDur : 90)));
    const rawCount = Number(arcObj.ideal_scene_count || Math.round(idealDurationSec / 9));
    const idealClipCount = Math.max(4, Math.min(20, Math.round(Number.isFinite(rawCount) ? rawCount : 8)));
    const characterBibles = Array.isArray(plan.character_bibles)
      ? (plan.character_bibles as Array<Record<string, unknown>>)
      : [];
    const reqChars = Array.isArray(arcObj.required_characters)
      ? arcObj.required_characters.map((c) => String(c || "").trim()).filter(Boolean)
      : characterBibles.map((b) => String(b.character_id || "").trim()).filter(Boolean);

    return {
      storyArc: {
        premise: String(arcObj.premise || opts.prompt.slice(0, 140)).trim(),
        setup: String(arcObj.setup || "").trim(),
        escalation_turning_point: String(arcObj.escalation_turning_point || "").trim(),
        climax: String(arcObj.climax || "").trim(),
        resolution: String(arcObj.resolution || "").trim(),
        recommended_duration_seconds: idealDurationSec,
        required_characters: reqChars,
      },
      characterBibles,
      idealClipCount,
      idealDurationSec,
    };
  } catch {
    return null;
  }
}

async function callGeminiStoryboardJson(
  env: Env,
  geminiPrompt: string,
  preferredKeyIndex = 0,
): Promise<{ plan: Record<string, unknown>; modelUsed: string }> {
  return callGeminiJsonObject(
    env,
    geminiPrompt,
    (parsed) => Array.isArray(parsed.scenes) && parsed.scenes.length > 0,
    preferredKeyIndex,
  );
}

function buildCharacterLockLine(bible: Record<string, unknown>): string {
  const displayName = String(bible.display_name || bible.character_id || "Character").trim();
  const idLower = String(bible.character_id || "").toLowerCase();
  const nameLower = displayName.toLowerCase();
  const identity = (bible.visual_identity as Record<string, unknown>) || {};
  const traitBits = [
    identity.complexion ? `complexion: ${identity.complexion}` : "",
    identity.hair ? `hair: ${identity.hair}` : "",
    identity.crown ? `headwear/crown: ${identity.crown}` : "",
    identity.costume ? `costume: ${identity.costume}` : "",
    identity.jewellery ? `jewellery: ${identity.jewellery}` : "",
    identity.attributes ? `props: ${identity.attributes}` : "",
  ].filter(Boolean);
  const negatives = Array.isArray(bible.negative_constraints)
    ? bible.negative_constraints.map((v) => String(v || "").trim()).filter(Boolean).slice(0, 4)
    : [];
  const isSudama = idLower.includes("sudama") || nameLower.includes("sudama") || nameLower.includes("सुदामा");
  const isKrishna = idLower.includes("krishna") || nameLower.includes("krishna") || nameLower.includes("कृष्ण");
  const isShiva = idLower.includes("shiva") || idLower.includes("mahadev") || nameLower.includes("शिव") || nameLower.includes("महादेव");
  const isMohini = idLower.includes("mohini") || nameLower.includes("मोहिनी");
  const isBhasmasura = idLower.includes("bhasmasur") || nameLower.includes("भस्मासुर");

  let extraLock = "";
  if (isSudama) {
    extraLock = "MUST wear ONLY simple worn/torn white cotton dhoti & plain cloth, NO crown, NO gold jewelry";
  } else if (isKrishna) {
    extraLock = "golden crown with peacock feather, dark cloud-blue skin, yellow silk pitambara dhoti";
  } else if (isShiva) {
    extraLock = "ash-fair complexion with subtle blue Neelkanth throat, matted jata bun with glowing silver crescent moon (bare hair topknot, unadorned forehead aside from white tripundra ash marks and third eye), coiled black cobra around neck, rudraksha malas, tiger-skin waist wrap";
  } else if (isMohini) {
    extraLock = "enchantingly graceful female appearance, lotus-glow complexion, gold gemstone temple crown, dark wavy hair with jasmine flowers, rich crimson-and-gold silk saree";
  } else if (isBhasmasura) {
    extraLock = "dust-covered dark-bronze muscular demon warrior, bare uncovered head with wild tousled dark hair, dark rustic tree-bark and worn cloth wrap, bone & rudraksha necklace";
  }

  const parts = [
    extraLock,
    negatives.length ? `Strictly avoid: ${negatives.join(", ")}` : "",
    ...traitBits,
  ].filter(Boolean);

  return parts.length ? `${displayName} (${parts.join("; ").slice(0, 600)})` : "";
}

function matchSceneCharacterBibles(
  scene: Record<string, unknown>,
  visualPrompt: string,
  dialogueHindi: string,
  characterBibles: Array<Record<string, unknown>>,
): { matchedIds: string[]; lockBlock: string } {
  if (!characterBibles.length) return { matchedIds: [], lockBlock: "" };
  const explicitIds = Array.isArray(scene.character_ids)
    ? scene.character_ids.map((id) => String(id || "").trim()).filter(Boolean)
    : [];
  const visualLower = visualPrompt.toLowerCase();
  const combinedText = `${visualPrompt} ${dialogueHindi} ${String(scene.title || "")}`.toLowerCase();

  const matchesText = (bible: Record<string, unknown>, text: string): boolean => {
    const cid = String(bible.character_id || "").trim();
    const cname = String(bible.display_name || "").trim();
    const cidLower = cid.toLowerCase();
    const cnameLower = cname.toLowerCase();
    const idSubTokens = cidLower
      .split(/[-_\s]+/)
      .filter((tok) => tok.length >= 4 && !["lord", "shri", "shree", "bhagwan", "asur", "asura", "devi", "form", "roop", "avatar", "vishnu"].includes(tok));
    const nameTokens = cnameLower
      .split(/[\s,()/]+/)
      .filter((tok) => tok.length >= 3 && !["lord", "shri", "shree", "bhagwan", "भगवान", "श्री", "देवी", "रूप", "असुर"].includes(tok));
    const isShivaBible = cidLower.includes("shiva") || cidLower.includes("mahadev") || cnameLower.includes("शिव") || cnameLower.includes("महादेव");
    const isMohiniBible = cidLower.includes("mohini") || cnameLower.includes("मोहिनी");
    const isBhasmaBible = cidLower.includes("bhasmasur") || cnameLower.includes("भस्मासुर");
    const aliasHit =
      (isShivaBible && /\b(shiva|mahadev|bholenath)\b|शिव|महादेव|भोलेनाथ/.test(text)) ||
      (isMohiniBible && /\bmohini\b|मोहिनी/.test(text)) ||
      (isBhasmaBible && /\bbhasmasur\w*\b|भस्मासुर/.test(text));
    return (
      aliasHit ||
      (Boolean(cnameLower) && text.includes(cnameLower)) ||
      (Boolean(cidLower) && text.includes(cidLower.replace(/-/g, " "))) ||
      idSubTokens.some((tok) => text.includes(tok)) ||
      nameTokens.some((tok) => text.includes(tok))
    );
  };

  // Prefer characters visibly staged in visual_prompt so off-camera mentions do not inject phantom locks.
  const matchedInVisual = visualLower ? characterBibles.filter((b) => matchesText(b, visualLower)) : [];
  const isSymbolicOnlyShot =
    visualLower.length > 0 &&
    matchedInVisual.length === 0 &&
    /\b(trishul|trident|lotus|silhouette|cosmic|light descending)\b/.test(visualLower);
  if (isSymbolicOnlyShot) {
    return { matchedIds: [], lockBlock: "" };
  }
  const matchedAny = matchedInVisual.length
    ? matchedInVisual
    : characterBibles.filter((b) => {
        const cid = String(b.character_id || "").trim();
        return (cid && explicitIds.includes(cid)) || matchesText(b, combinedText);
      });

  // Respect explicit empty character_ids: [] (e.g. establishing/scenic shots) instead of injecting phantom characters.
  if (Array.isArray(scene.character_ids) && explicitIds.length === 0 && matchedInVisual.length === 0) {
    return { matchedIds: [], lockBlock: "" };
  }
  const activeBibles = matchedAny.length ? matchedAny : characterBibles.slice(0, 2);
  const matchedIds = Array.from(
    new Set(activeBibles.map((b) => String(b.character_id || "").trim()).filter(Boolean)),
  );
  const lockLines = activeBibles.map(buildCharacterLockLine).filter(Boolean);
  const lockBlock = lockLines.length
    ? `CHARACTER APPEARANCE LOCK: ${lockLines.join(" | ")}`
    : "";
  return { matchedIds, lockBlock };
}

export function normalizeAndPaceScenes(
  rawScenes: Array<Record<string, unknown>>,
  opts: {
    schedule: StoryboardSchedule;
    visualStyle: string;
    voicePreset: string;
    characterBibles?: Array<Record<string, unknown>>;
    requiredCharacters?: string[];
  },
) {
  const isDoc = opts.schedule.productionMode === "documentary";
  const isStoryDriven = opts.schedule.durationMode === "story_driven";
  const minClip = isDoc ? 7 : isStoryDriven ? 6 : 4;
  const maxClip = isDoc ? 16 : isStoryDriven ? 15 : 12;
  const bibles = Array.isArray(opts.characterBibles) ? opts.characterBibles : [];
  const requiredSet = new Set((opts.requiredCharacters || []).map((c) => String(c || "").trim()).filter(Boolean));

  const sortedRaw = [...rawScenes].sort((a, b) => {
    const na = Number(a.scene_number ?? a.clip_index ?? 0);
    const nb = Number(b.scene_number ?? b.clip_index ?? 0);
    if (Number.isFinite(na) && Number.isFinite(nb) && na > 0 && nb > 0 && na !== nb) {
      return na - nb;
    }
    return 0;
  });

  const initial = sortedRaw.map((sc, idx) => {
    const sceneNum = idx + 1;
    const spokenText = String(sc.narration_or_dialogue || sc.dialogue_hindi || sc.narration || "").trim();
    const wordCount = spokenText ? spokenText.split(/\s+/).filter(Boolean).length : 0;
    // Consistent Hindi devotional cadence (~1.95 words/sec) plus 1s breathing cushion so dialogue never clips at cuts.
    const speechEstimatedSec = wordCount > 0 ? Math.ceil(wordCount / 1.95) + 1 : 0;
    const modelSec = Number(sc.duration_sec || sc.duration_seconds || (isDoc ? 10 : isStoryDriven ? 8 : idx === 0 ? 5 : 7));

    let durationSec = speechEstimatedSec > 0 ? Math.max(speechEstimatedSec, Math.round((speechEstimatedSec * 0.7) + (modelSec * 0.3))) : Math.round(modelSec);
    if (!isDoc && !isStoryDriven && idx === 0) {
      durationSec = Math.max(4, Math.min(7, durationSec));
    } else {
      durationSec = Math.max(minClip, Math.min(maxClip, durationSec));
    }

    const motionPrompt = String(
      sc.motion_prompt || sc.animation_prompt || "subtle cinematic camera push-in, natural ambient motion",
    ).trim();
    const cameraAngle = String(
      sc.camera_angle || `full-body ${opts.schedule.aspectRatio} eye-level wide`,
    ).trim();
    const rawNegPrompt = String(sc.negative_prompt || "").trim();
    const negativePrompt = rawNegPrompt || DEFAULT_VIDEO_NEGATIVE_PROMPT;
    const cameraMotion =
      String(sc.camera_motion || "").trim() ||
      (idx === sortedRaw.length - 1 ? "gentle_breathing_ambient" : "dolly_push_in");
    const hasLipSync = typeof sc.has_lip_sync === "boolean" ? sc.has_lip_sync : false;
    const chapter = String(sc.chapter || "").trim() || defaultChapterForIndex(idx, sortedRaw.length, isDoc);
    const title = String(sc.title || `Clip ${sceneNum}`).trim();

    const rawVisualPrompt = String(sc.visual_prompt || "").trim();
    const { matchedIds, lockBlock } = matchSceneCharacterBibles(sc, rawVisualPrompt, spokenText, bibles);
    const characterIds = matchedIds.length ? matchedIds : (Array.isArray(sc.character_ids) ? sc.character_ids.map(String) : []);
    const requiredCharactersPresent = characterIds.filter((id) => !requiredSet.size || requiredSet.has(id));
    const parsedSubjectCount = Number(sc.subject_count);
    const subjectCount = Number.isFinite(parsedSubjectCount) && parsedSubjectCount >= 1
      ? Math.min(8, Math.round(parsedSubjectCount))
      : Math.max(1, characterIds.length || 1);
    const rawParts = Array.isArray(sc.animation_parts) ? (sc.animation_parts as Array<Record<string, unknown>>) : [];
    const partCountFallback = durationSec > 5 ? (durationSec <= 11 ? 2 : Math.ceil(durationSec / 5)) : 1;
    const animationParts = rawParts.length
      ? rawParts.map((part, pIdx) => ({
          part_label: String(part.part_label || `${sceneNum}${String.fromCharCode(65 + pIdx)}`),
          motion_prompt: String(part.motion_prompt || motionPrompt).trim(),
          camera_angle: String(part.camera_angle || cameraAngle).trim(),
          subject_count: Math.max(1, Math.min(8, Number(part.subject_count) || subjectCount)),
          negative_prompt: String(part.negative_prompt || negativePrompt).trim(),
        }))
      : Array.from({ length: partCountFallback }, (_, pIdx) => ({
          part_label: partCountFallback > 1 ? `${sceneNum}${String.fromCharCode(65 + pIdx)}` : String(sceneNum),
          motion_prompt: motionPrompt,
          camera_angle: cameraAngle,
          subject_count: subjectCount,
          negative_prompt: negativePrompt,
        }));
    const lockedVisualPrompt =
      lockBlock && !rawVisualPrompt.includes("CHARACTER APPEARANCE LOCK:")
        ? `${rawVisualPrompt}${rawVisualPrompt ? " " : ""}${lockBlock}`
        : rawVisualPrompt;

    return {
      scene_number: sceneNum,
      chapter,
      title,
      duration_sec: durationSec,
      duration_seconds: durationSec,
      word_count: wordCount,
      estimated_speech_seconds: speechEstimatedSec || durationSec,
      aspect_ratio: opts.schedule.aspectRatio,
      visual_prompt: lockedVisualPrompt,
      motion_prompt: motionPrompt,
      animation_prompt: motionPrompt,
      camera_angle: cameraAngle,
      subject_count: subjectCount,
      negative_prompt: negativePrompt,
      animation_parts: animationParts,
      narration_or_dialogue: spokenText,
      dialogue_hindi: spokenText,
      narration: spokenText,
      transition_from_prev: String(sc.transition_from_prev || "").trim(),
      transition_to_next: String(sc.transition_to_next || "").trim(),
      has_lip_sync: hasLipSync,
      speaker_gender: String(sc.speaker_gender || (opts.voicePreset.includes("female") ? "female" : "male")),
      style_preset: opts.visualStyle,
      camera_motion: cameraMotion,
      character_ids: characterIds,
      required_characters_present: requiredCharactersPresent,
      on_screen_text: String(sc.on_screen_text || "").trim(),
      sound_design: String(sc.sound_design || "").trim(),
    };
  });

  return initial.map((scene, idx) => {
    const prev = idx > 0 ? initial[idx - 1] : null;
    const next = idx < initial.length - 1 ? initial[idx + 1] : null;
    const transitionFromPrev =
      scene.transition_from_prev ||
      (prev
        ? `Smooth visual cut from Scene ${prev.scene_number} (${prev.title}) via ${prev.camera_motion.replace(/_/g, " ")} into ${scene.title}, keeping active character appearance continuity.`
        : `Gentle atmospheric fade-in from sacred mist into Scene 1 (${scene.title}).`);
    const transitionToNext =
      scene.transition_to_next ||
      (next
        ? `Motivated ${scene.camera_motion.replace(/_/g, " ")} motion bridge leading smoothly from ${scene.title} into Scene ${next.scene_number} (${next.title}).`
        : `Serene hold on divine grace followed by slow reverent fade-out.`);
    return {
      ...scene,
      transition_from_prev: transitionFromPrev,
      transition_to_next: transitionToNext,
    };
  });
}

export function auditRequiredCharacters(
  requiredCharacters: string[],
  characterBibles: Array<Record<string, unknown>>,
  scenes: Array<{ scene_number: number; character_ids: string[] }>,
): ContinuityAuditReport {
  const normalizedRequired = Array.from(
    new Set(
      [
        ...requiredCharacters,
        ...characterBibles.map((b) => String(b.character_id || "").trim()),
      ].filter(Boolean),
    ),
  );
  const characterSceneMap: Record<string, number[]> = {};
  for (const cid of normalizedRequired) {
    characterSceneMap[cid] = scenes
      .filter((sc) => Array.isArray(sc.character_ids) && sc.character_ids.includes(cid))
      .map((sc) => sc.scene_number);
  }
  const missingFromScenes = normalizedRequired.filter((cid) => !characterSceneMap[cid]?.length);
  return {
    required_characters: normalizedRequired,
    character_scene_map: characterSceneMap,
    missing_characters_from_scenes: missingFromScenes,
    all_required_characters_tracked: missingFromScenes.length === 0,
  };
}

export function normalizeStoryArcBlueprint(
  rawPlan: Record<string, unknown>,
  characterBibles: Array<Record<string, unknown>>,
  normalizedScenes: Array<{ duration_sec: number; chapter: string; title: string; character_ids: string[] }>,
  fallbackPrompt = "",
): StoryArcBlueprint {
  const rawArc = (rawPlan.story_arc && typeof rawPlan.story_arc === "object" ? rawPlan.story_arc : {}) as Record<string, unknown>;
  const reqFromArc = Array.isArray(rawArc.required_characters)
    ? rawArc.required_characters.map((c) => String(c || "").trim()).filter(Boolean)
    : [];
  const reqFromBibles = characterBibles.map((b) => String(b.character_id || "").trim()).filter(Boolean);
  const reqFromScenes = normalizedScenes.flatMap((s) => s.character_ids || []);
  const requiredCharacters = Array.from(new Set([...reqFromArc, ...reqFromBibles, ...reqFromScenes].filter(Boolean)));
  const totalSec = normalizedScenes.reduce((sum, s) => sum + Number(s.duration_sec || 0), 0);
  const rawRecDur = Number(rawArc.recommended_duration_seconds || totalSec || 60);

  return {
    premise: String(rawArc.premise || rawPlan.intro || rawPlan.title || fallbackPrompt.slice(0, 140)).trim(),
    setup: String(rawArc.setup || normalizedScenes[0]?.title || "Opening character and world setup").trim(),
    escalation_turning_point: String(
      rawArc.escalation_turning_point || normalizedScenes[Math.floor(normalizedScenes.length / 2)]?.title || "Core conflict escalation",
    ).trim(),
    climax: String(
      rawArc.climax || normalizedScenes[Math.max(0, normalizedScenes.length - 2)]?.title || "Decisive climax",
    ).trim(),
    resolution: String(
      rawArc.resolution || normalizedScenes[normalizedScenes.length - 1]?.title || "Peace restored",
    ).trim(),
    recommended_duration_seconds: Math.max(20, Math.round(Number.isFinite(rawRecDur) ? rawRecDur : totalSec)),
    required_characters: requiredCharacters,
  };
}

async function callGeminiCaptionsJson(
  env: Env,
  parts: Array<Record<string, unknown>>,
  hasAudio = false,
): Promise<{ result: Record<string, unknown>; modelUsed: string }> {
  const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
  if (!keys.length) throw new HttpError(503, "GEMINI_API_KEY / GEMINI_API_KEYS is not configured.");
  const configuredModel = (env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
  const models = Array.from(
    new Set(
      hasAudio
        ? ["gemini-2.5-flash", "gemini-3.5-flash", "gemini-3-flash-preview", "gemini-flash-latest", configuredModel]
        : [configuredModel, "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-flash", "gemini-flash-latest"],
    ),
  );

  let lastErr = "Gemini caption formatting failed.";
  for (const model of models) {
    for (const apiKey of keys) {
      try {
        const generationConfig: Record<string, unknown> = {
          temperature: 0.25,
          responseMimeType: "application/json",
          maxOutputTokens: 8192,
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
              contents: [{ role: "user", parts }],
              generationConfig,
            }),
            signal: AbortSignal.timeout(45_000),
          },
        );
        if (!resp.ok) {
          lastErr = `Gemini HTTP ${resp.status}: ${(await resp.text()).slice(0, 180)}`;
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
        if (parsed && (Array.isArray(parsed.cues) || Array.isArray(parsed.items))) {
          return { result: parsed, modelUsed: model };
        }
        lastErr = "Caption response did not include cues or items.";
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
  }
  throw new HttpError(502, lastErr);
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

    let schedule = computeStoryboardSchedule(body);
    const visualStyle = String(body.visual_style || "photorealistic_mythology").trim();
    const voicePreset = String(body.voice_preset || "male_hindi").trim();
    const language: "Hindi" | "English" | "Hinglish" =
      body.language === "English" || body.language === "Hinglish" ? body.language : "Hindi";
    const requestedProjectId = String(body.project_id || "").trim();
    const saveProject = body.save_project !== false;

    let storyArcHint: StoryArcBlueprint | null = null;
    let characterBiblesHint: Array<Record<string, unknown>> = [];
    if (schedule.durationMode === "story_driven" && body.enable_story_arc_pass !== false) {
      const arcPlan = await planMythologyStoryArc(env, { prompt, schedule, language, visualStyle });
      if (arcPlan) {
        storyArcHint = arcPlan.storyArc;
        characterBiblesHint = arcPlan.characterBibles;
        if (schedule.scenesMode === "auto") {
          schedule = {
            ...schedule,
            targetDurationSeconds: arcPlan.idealDurationSec,
            clipCount: arcPlan.idealClipCount,
            avgClipSeconds: Math.max(4, Math.round((arcPlan.idealDurationSec / arcPlan.idealClipCount) * 10) / 10),
          };
        } else {
          schedule = {
            ...schedule,
            targetDurationSeconds: Math.max(schedule.targetDurationSeconds, arcPlan.idealDurationSec),
          };
        }
      }
    }

    let mergedPlan: Record<string, unknown>;
    let modelUsed = (env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
    let rawScenes: Array<Record<string, unknown>> = [];

    if (schedule.clipCount <= 18) {
      const geminiPrompt = buildStoryboardPrompt({
        prompt,
        schedule,
        visualStyle,
        voicePreset,
        language,
        storyArcHint,
        characterBiblesHint,
      });
      const res = await callGeminiStoryboardJson(env, geminiPrompt, 0);
      mergedPlan = res.plan;
      modelUsed = res.modelUsed;
      rawScenes = (res.plan.scenes as Array<Record<string, unknown>>).slice(0, schedule.clipCount);
    } else {
      // Split long documentaries (>18 clips) into parallel chapter batches across Gemini keys for fast, non-truncated generation
      const mid = Math.ceil(schedule.clipCount / 2);
      const batch1Prompt = buildStoryboardPrompt({
        prompt,
        schedule,
        visualStyle,
        voicePreset,
        language,
        storyArcHint,
        characterBiblesHint,
        batchRange: {
          startScene: 1,
          endScene: mid,
          chaptersHint: "Introduction / Hook -> Historical / Scriptural Context -> Early Core Katha",
        },
      });
      const batch2Prompt = buildStoryboardPrompt({
        prompt,
        schedule,
        visualStyle,
        voicePreset,
        language,
        storyArcHint,
        characterBiblesHint,
        batchRange: {
          startScene: mid + 1,
          endScene: schedule.clipCount,
          chaptersHint: "Later Core Katha -> Divine Climax -> Spiritual Takeaway",
        },
      });

      const [res1, res2] = await Promise.all([
        callGeminiStoryboardJson(env, batch1Prompt, 0),
        callGeminiStoryboardJson(env, batch2Prompt, keys.length > 1 ? 1 : 0),
      ]);
      mergedPlan = {
        ...res2.plan,
        ...res1.plan,
      };
      modelUsed = res1.modelUsed;
      const part1 = Array.isArray(res1.plan.scenes) ? (res1.plan.scenes as Array<Record<string, unknown>>) : [];
      const part2 = Array.isArray(res2.plan.scenes) ? (res2.plan.scenes as Array<Record<string, unknown>>) : [];
      rawScenes = [...part1.slice(0, mid), ...part2.slice(0, schedule.clipCount - mid)];
    }

    const returnedBibles = Array.isArray(mergedPlan.character_bibles)
      ? (mergedPlan.character_bibles as Array<Record<string, unknown>>)
      : [];
    const characterBibles = returnedBibles.length ? returnedBibles : characterBiblesHint;
    const rawRequiredChars = storyArcHint?.required_characters?.length
      ? storyArcHint.required_characters
      : characterBibles.map((b) => String(b.character_id || "").trim()).filter(Boolean);

    const normalizedScenes = normalizeAndPaceScenes(rawScenes, {
      schedule,
      visualStyle,
      voicePreset,
      characterBibles,
      requiredCharacters: rawRequiredChars,
    });

    const storyArc = normalizeStoryArcBlueprint(
      storyArcHint ? { ...mergedPlan, story_arc: { ...(mergedPlan.story_arc as Record<string, unknown> || {}), ...storyArcHint } } : mergedPlan,
      characterBibles,
      normalizedScenes,
      prompt,
    );
    const continuityReport = auditRequiredCharacters(storyArc.required_characters, characterBibles, normalizedScenes);

    const totalDuration = normalizedScenes.reduce((sum, s) => sum + s.duration_seconds, 0);
    const title = String(mergedPlan.title || prompt.slice(0, 80)).trim();
    const fullNarration =
      normalizedScenes.map((s) => s.narration_or_dialogue).filter(Boolean).join(" ") ||
      String(mergedPlan.full_narration || "").trim();

    const avgActualSec = normalizedScenes.length
      ? Math.round((totalDuration / normalizedScenes.length) * 10) / 10
      : schedule.avgClipSeconds;

    const autoPlanSummary = {
      production_mode: schedule.productionMode,
      duration_mode: schedule.durationMode,
      aspect_ratio: schedule.aspectRatio,
      resolution: schedule.resolution,
      canva_preset: schedule.canvaPreset,
      scenes_mode: schedule.scenesMode,
      target_duration_seconds: schedule.targetDurationSeconds,
      planned_clip_count: normalizedScenes.length,
      avg_clip_seconds: avgActualSec,
      actual_total_duration_seconds: totalDuration,
      speech_rate_words_per_sec: 2.2,
      chapters: Array.from(new Set(normalizedScenes.map((s) => s.chapter))),
    };

    const plan = {
      ...mergedPlan,
      title,
      hook: String(mergedPlan.hook || normalizedScenes[0]?.narration_or_dialogue || "").trim(),
      intro: String(mergedPlan.intro || "").trim(),
      story_arc: storyArc,
      continuity_report: continuityReport,
      character_bibles: characterBibles,
      full_narration: fullNarration,
      visual_style: visualStyle,
      voice_preset: voicePreset,
      production_mode: schedule.productionMode,
      duration_mode: schedule.durationMode,
      aspect_ratio: schedule.aspectRatio,
      canva_preset: schedule.canvaPreset,
      auto_plan: autoPlanSummary,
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
          projects[idx] = {
            ...projects[idx],
            title,
            format: schedule.format,
            duration_seconds: Math.max(20, totalDuration),
            status: "script_ready",
          };
          project = projects[idx];
        }
      }
      if (!project) {
        project = {
          id: requestedProjectId || crypto.randomUUID(),
          title: title.slice(0, 160),
          topic: prompt.slice(0, 2000),
          format: schedule.format,
          language,
          style: STYLE_LABELS[visualStyle] || visualStyle,
          duration_seconds: Math.max(20, totalDuration),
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
        story_arc: storyArc,
        continuity_report: continuityReport,
        character_bibles: characterBibles,
        full_narration: fullNarration,
        visual_style: visualStyle,
        voice_preset: voicePreset,
        production_mode: schedule.productionMode,
        duration_mode: schedule.durationMode,
        aspect_ratio: schedule.aspectRatio,
        canva_preset: schedule.canvaPreset,
        auto_plan: autoPlanSummary,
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

  if (url.pathname === "/api/captions/prepare" && request.method.toUpperCase() === "POST") {
    const contentType = (request.headers.get("Content-Type") || "").toLowerCase();
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const mediaEntry = form.get("audio") || form.get("media") || form.get("file");
      if (!mediaEntry || typeof mediaEntry === "string") {
        throw new HttpError(400, "Audio file is required to transcribe video captions.");
      }
      const mediaFile = mediaEntry as File;
      const bytes = new Uint8Array(await mediaFile.arrayBuffer());
      if (!bytes.byteLength || bytes.byteLength > 14 * 1024 * 1024) {
        throw new HttpError(413, "Uploaded audio for caption transcription must be between 1 byte and 14 MB.");
      }
      const targetLanguage = String(form.get("target_language") || "Hindi").toLowerCase().includes("eng")
        ? "English"
        : "Hindi";
      const captionStyle = String(form.get("caption_style") || "dialogue").toLowerCase().includes("narr")
        ? "narration"
        : "dialogue";
      const durationSec = Math.max(1, Math.min(3600, Number(form.get("duration_seconds") || 30)));
      const mimeType = mediaFile.type || (mediaFile.name.endsWith(".mp3") ? "audio/mpeg" : "audio/wav");

      const prompt =
        `Listen carefully to this ${durationSec.toFixed(1)}s audio track and produce clean single-line subtitles in ${targetLanguage}.\n` +
        `STYLE MODE: ${captionStyle} (${captionStyle === "dialogue" ? "natural spoken dialogue lines" : "storytelling narration lines"}).\n` +
        `RULES:\n` +
        `1. Show ONE full readable sentence or complete phrase per cue (about 6–12 words max). NEVER output word-by-word tokens.\n` +
        `2. Output language MUST be pure ${targetLanguage === "Hindi" ? "Hindi Devanagari (natural spelling, clean spacing)" : "natural concise English"}.\n` +
        `3. Timestamps (start_sec, end_sec) must stay within 0 and ${durationSec.toFixed(2)}, non-overlapping, covering the spoken audio accurately.\n` +
        `Return ONLY strict JSON:\n` +
        `{"cues":[{"start_sec":0,"end_sec":3.5,"text":"string"}]}`;

      const { result, modelUsed } = await callGeminiCaptionsJson(
        env,
        [
          { text: prompt },
          { inlineData: { mimeType, data: arrayBufferToBase64(bytes) } },
        ],
        true,
      );
      const rawCues = Array.isArray(result.cues) ? result.cues : [];
      const cues = rawCues
        .map((c) => {
          const obj = (c || {}) as Record<string, unknown>;
          const start = Math.max(0, Number(obj.start_sec ?? obj.start ?? 0) || 0);
          const end = Math.max(start + 0.6, Math.min(durationSec, Number(obj.end_sec ?? obj.end ?? start + 3) || start + 3));
          const text = String(obj.text || "").replace(/\s+/g, " ").trim();
          return text ? { start_sec: Number(start.toFixed(2)), end_sec: Number(end.toFixed(2)), text } : null;
        })
        .filter(Boolean);

      return jsonResponse({ cues, language: targetLanguage, style: captionStyle, model: modelUsed }, 200, request, env);
    }

    const body = (await request.json()) as {
      items?: Array<{ id?: string | number; text?: string }>;
      text?: string;
      target_language?: string;
      caption_style?: string;
      duration_seconds?: number;
    };
    const targetLanguage = String(body.target_language || "Hindi").toLowerCase().includes("eng")
      ? "English"
      : "Hindi";
    const captionStyle = String(body.caption_style || "narration").toLowerCase().includes("diag") ||
      String(body.caption_style || "").toLowerCase().includes("dial")
      ? "dialogue"
      : "narration";
    const items = Array.isArray(body.items)
      ? body.items
          .map((item, idx) => ({ id: String(item.id ?? idx + 1), text: String(item.text || "").trim() }))
          .filter((item) => item.text)
      : [];
    const singleText = String(body.text || "").trim();

    if (!items.length && !singleText) {
      throw new HttpError(400, "Provide text or scene items to prepare captions.");
    }

    if (items.length) {
      const prompt =
        `Convert and format these video script items into clean ${targetLanguage} captions (${captionStyle} tone).\n` +
        `RULES:\n` +
        `1. Keep the exact same item "id" values.\n` +
        `2. Use natural ${targetLanguage === "Hindi" ? "Hindi Devanagari" : "English"} full sentences cleanly punctuated for one-line subtitles.\n` +
        `3. Preserve exact meaning.\n` +
        `INPUT ITEMS:\n${JSON.stringify(items)}\n\n` +
        `Return ONLY strict JSON:\n{"items":[{"id":"1","text":"string"}]}`;
      const { result, modelUsed } = await callGeminiCaptionsJson(env, [{ text: prompt }], false);
      const outItems = Array.isArray(result.items) ? result.items : [];
      return jsonResponse({ items: outItems, language: targetLanguage, style: captionStyle, model: modelUsed }, 200, request, env);
    }

    const durationSec = Math.max(2, Math.min(3600, Number(body.duration_seconds || 20)));
    const prompt =
      `Format or translate this ${captionStyle} script into clean timed single-line ${targetLanguage} captions over ${durationSec.toFixed(1)} seconds.\n` +
      `RULES:\n` +
      `1. Each cue MUST be one readable full sentence or complete clause (6–12 words max). NEVER split word-by-word.\n` +
      `2. Output language: ${targetLanguage === "Hindi" ? "natural Hindi Devanagari" : "natural concise English"}.\n` +
      `3. Distribute timestamps (start_sec, end_sec) smoothly from 0 to ${durationSec.toFixed(2)}.\n` +
      `SCRIPT:\n${singleText.slice(0, 6000)}\n\n` +
      `Return ONLY strict JSON:\n{"cues":[{"start_sec":0,"end_sec":3.5,"text":"string"}]}`;
    const { result, modelUsed } = await callGeminiCaptionsJson(env, [{ text: prompt }], false);
    const cues = Array.isArray(result.cues) ? result.cues : [];
    return jsonResponse({ cues, language: targetLanguage, style: captionStyle, model: modelUsed }, 200, request, env);
  }

  return null;
}
