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

const STYLE_LABELS: Record<string, string> = {
  photorealistic_mythology: "Cinematic Mythological Realism",
  devotional_oil_painting: "Devotional Oil Painting",
  traditional_indian_miniature: "Traditional Indian Miniature",
  cinematic_documentary: "Cinematic Devotional Documentary",
  spiritual_3d_unreal: "Spiritual 3D Unreal",
  divine_watercolor: "Divine Watercolor",
};

interface StoryboardSchedule {
  productionMode: ProductionMode;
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

  const rawTargetDuration = Number(
    body.target_duration_seconds ?? body.duration_seconds ?? body.target_duration_sec ?? (isDocumentary ? 180 : 45),
  );
  const targetDurationSeconds = isDocumentary
    ? Math.max(60, Math.min(720, Math.round(Number.isFinite(rawTargetDuration) ? rawTargetDuration : 180)))
    : Math.max(20, Math.min(120, Math.round(Number.isFinite(rawTargetDuration) ? rawTargetDuration : 45)));

  const rawScenes = body.scenes ?? body.scene_count;
  const isAutoScenes =
    rawScenes === undefined ||
    rawScenes === null ||
    String(rawScenes).trim().toLowerCase() === "auto" ||
    String(rawScenes).trim() === "";

  let clipCount: number;
  if (isAutoScenes) {
    if (!isDocumentary) {
      // YouTube Shorts / Reels: 5 to 8 fast-paced clips (~6-8s/clip, opening with 3-5s hook)
      clipCount = Math.max(5, Math.min(8, Math.round(targetDurationSeconds / 7)));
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
Depict one consistent traditional form of Lord Shiva: calm ascetic face, matted jata hair with crescent moon, tripundra ash marks, third eye, rudraksha beads, coiled serpent around neck, trishula and damaru. Keep exact face, costume, marks, and attributes consistent across every scene.`);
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

  const pacingRule = isDoc
    ? `DOCUMENTARY PACING (${schedule.targetDurationSeconds}s total, ~${Math.round(schedule.avgClipSeconds)}s/clip, ~2.2 Hindi words/sec):
- Structure the narrative arc cleanly across 5 chapters: 1) Introduction / Hook, 2) Historical / Scriptural Context, 3) Core Katha, 4) Divine Climax, 5) Spiritual Takeaway.
- Each scene's "dialogue_hindi" must have ~20 to 28 natural Hindi Devanagari words (~9-12s spoken at ~2.2 Hindi words/sec).`
    : `SHORTS / REELS PACING (${schedule.targetDurationSeconds}s total, ~${Math.round(schedule.avgClipSeconds)}s/clip, ~2.2 Hindi words/sec):
- Scene 1 MUST be a gripping 3-5 second visual & verbal hook (~7-11 Hindi words).
- Scenes 2..${schedule.clipCount} are fast-paced 6-8 second beats (~13-18 Hindi words each at ~2.2 Hindi words/sec).`;

  const rangeInstruction = opts.batchRange
    ? `Generate ONLY scenes ${startNum} through ${endNum} (exactly ${batchCount} scenes, numbered ${startNum}..${endNum}) of this ${schedule.clipCount}-scene production. Focus chapters: ${opts.batchRange.chaptersHint}.`
    : `Break down the user's single story idea into exactly ${schedule.clipCount} sequential cinematic scenes numbered 1..${schedule.clipCount}.`;

  return `You are an expert Indian devotional film director and storyboard writer for Sanatan AI Video Studio.
${rangeInstruction}

USER STORY PROMPT: ${opts.prompt}
PRODUCTION MODE: ${isDoc ? "Full Documentary (16:9)" : "YouTube Shorts / Reels (9:16)"}
TARGET TOTAL DURATION: ${schedule.targetDurationSeconds} seconds
LOCKED ASPECT RATIO: ${aspectDesc}
VISUAL STYLE: ${styleDesc}
PRIMARY VOICE PRESET: ${opts.voicePreset}
SPOKEN LANGUAGE: ${opts.language}
${iconographyGuidance}
${pacingRule}

RULES FOR EACH SCENE (${startNum}..${endNum}):
- "scene_number": integer (${startNum}..${endNum})
- "chapter": chapter label (e.g. "${isDoc ? "Introduction / Hook" : "Visual Hook"}")
- "title": short 3-6 word scene title
- "duration_sec": integer seconds (${isDoc ? "8 to 14" : "scene 1 = 3-5, others = 6-9"}) matching ~2.2 Hindi words/second
- "character_ids": array of matching "character_id" slugs from "character_bibles" for every character visible in this scene (include ALL interacting characters when 2 characters share a scene!)
- "visual_prompt": detailed English photorealistic/cinematic prompt strictly framed for ${aspectDesc} in ${styleDesc}. CRITICAL RULES: (1) VISUAL-TO-NARRATION SYNC: every place, action, prop, and pose mentioned in "dialogue_hindi" MUST visibly appear in this exact scene (e.g., wide snow-capped Himalayan mountain peaks when Himalaya is mentioned; distinct left/right spatial placement when 2 characters appear together, never omit either character); (2) SCENE VARIATION: vary camera distance (wide/medium/close-up), character pose, and background environment cleanly across consecutive scenes instead of repeating the same temple pillars or standing pose; (3) CANONICAL IDENTITY: explicitly restate each visible character's complexion, hair/jatā/crown, and costume; strictly 2 arms and 5 fingers per hand; wide headroom above crown/head; NO embedded text/watermarks
- "motion_prompt": vivid image-to-video motion prompt in English combining visible subject life (gentle breathing, blinking or opening eyes, expressive mudra/arm gesture, wind-flowing hair and silk garments), atmospheric motion (drifting snow, incense smoke, glowing aura particles, flickering diya light), and forward-facing camera parallax movement without awkward twisting or turning backs to camera
- "camera_motion": one of "dolly_push_in" | "gentle_breathing_ambient" | "crane_tilt_up" | "pan_left_to_right" (use "gentle_breathing_ambient" for calm meditation/climax blessings)
- "dialogue_hindi": authentic, natural, pronounceable ${opts.language} narration/dialogue in Devanagari timed accurately for "duration_sec" at ~2.2 words/sec
- "has_lip_sync": boolean (true when speaker/deity is speaking on camera in close/medium shot; false for scenic wide shots or off-screen voiceover)
- "speaker_gender": "male" | "female" | "child"
- "on_screen_text": concise Devanagari overlay phrase (3-6 words)
- "sound_design": ambient/musical cue

Return ONLY valid JSON (no markdown fences) with keys:
{
  "title": "string",
  "hook": "string",
  "intro": "string",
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
      "scene_number": ${startNum},
      "chapter": "${isDoc ? "Introduction / Hook" : "Visual Hook"}",
      "title": "string",
      "duration_sec": ${isDoc ? 10 : 4},
      "character_ids": ["kebab-case-id"],
      "visual_prompt": "string",
      "motion_prompt": "string",
      "dialogue_hindi": "string",
      "has_lip_sync": true,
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

async function callGeminiStoryboardJson(
  env: Env,
  geminiPrompt: string,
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
        if (parsed && Array.isArray(parsed.scenes) && parsed.scenes.length > 0) {
          return { plan: parsed, modelUsed: model };
        }
        lastErr = "Generated storyboard plan is missing scenes.";
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
  }
  throw new HttpError(502, lastErr);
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

  let extraLock = "";
  if (isSudama) {
    extraLock = "MUST wear ONLY simple worn/torn white cotton dhoti & plain cloth, NO crown, NO gold jewelry";
  } else if (isKrishna) {
    extraLock = "golden crown with peacock feather, dark cloud-blue skin, yellow silk pitambara dhoti";
  }

  const parts = [
    extraLock,
    negatives.length ? `Strictly avoid: ${negatives.join(", ")}` : "",
    ...traitBits,
  ].filter(Boolean);

  return parts.length ? `${displayName} (${parts.join("; ").slice(0, 420)})` : "";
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
  const combinedText = `${visualPrompt} ${dialogueHindi} ${String(scene.title || "")}`.toLowerCase();

  const matched: Array<Record<string, unknown>> = [];
  for (const bible of characterBibles) {
    const cid = String(bible.character_id || "").trim();
    const cname = String(bible.display_name || "").trim();
    const cidClean = cid.toLowerCase();
    const nameTokens = cname
      .toLowerCase()
      .split(/[\s,()/]+/)
      .filter((tok) => tok.length >= 3 && !["lord", "shri", "shree", "bhagwan", "भगवान", "श्री"].includes(tok));

    const byId = cid && explicitIds.includes(cid);
    const byName =
      (cname && combinedText.includes(cname.toLowerCase())) ||
      (cidClean && combinedText.includes(cidClean.replace(/-/g, " "))) ||
      nameTokens.some((tok) => combinedText.includes(tok));
    if (byId || byName) matched.push(bible);
  }

  const activeBibles = matched.length ? matched : characterBibles.slice(0, 2);
  const matchedIds = Array.from(
    new Set(activeBibles.map((b) => String(b.character_id || "").trim()).filter(Boolean)),
  );
  const lockLines = activeBibles.map(buildCharacterLockLine).filter(Boolean);
  const lockBlock = lockLines.length
    ? `CHARACTER APPEARANCE LOCK: ${lockLines.join(" | ")}`
    : "";
  return { matchedIds, lockBlock };
}

function normalizeAndPaceScenes(
  rawScenes: Array<Record<string, unknown>>,
  opts: {
    schedule: StoryboardSchedule;
    visualStyle: string;
    voicePreset: string;
    characterBibles?: Array<Record<string, unknown>>;
  },
) {
  const isDoc = opts.schedule.productionMode === "documentary";
  const minClip = isDoc ? 7 : 3;
  const maxClip = isDoc ? 15 : 9;
  const bibles = Array.isArray(opts.characterBibles) ? opts.characterBibles : [];

  return rawScenes.map((sc, idx) => {
    const sceneNum = idx + 1;
    const dialogueHindi = String(sc.dialogue_hindi || sc.narration || "").trim();
    const wordCount = dialogueHindi ? dialogueHindi.split(/\s+/).filter(Boolean).length : 0;
    const speechEstimatedSec = wordCount > 0 ? Math.round(wordCount / 2.2) : 0;
    const modelSec = Number(sc.duration_sec || sc.duration_seconds || (isDoc ? 10 : idx === 0 ? 4 : 7));

    let durationSec = speechEstimatedSec > 0 ? Math.round((speechEstimatedSec * 0.65) + (modelSec * 0.35)) : Math.round(modelSec);
    if (!isDoc && idx === 0) {
      durationSec = Math.max(3, Math.min(5, durationSec));
    } else {
      durationSec = Math.max(minClip, Math.min(maxClip, durationSec));
    }

    const motionPrompt = String(
      sc.motion_prompt || sc.animation_prompt || "subtle cinematic camera push-in, natural ambient motion",
    ).trim();
    const hasLipSync = typeof sc.has_lip_sync === "boolean" ? sc.has_lip_sync : idx % 2 === 0;
    const chapter = String(sc.chapter || "").trim() || defaultChapterForIndex(idx, rawScenes.length, isDoc);

    const rawVisualPrompt = String(sc.visual_prompt || "").trim();
    const { matchedIds, lockBlock } = matchSceneCharacterBibles(sc, rawVisualPrompt, dialogueHindi, bibles);
    const lockedVisualPrompt =
      lockBlock && !rawVisualPrompt.includes("CHARACTER APPEARANCE LOCK:")
        ? `${rawVisualPrompt}${rawVisualPrompt ? " " : ""}${lockBlock}`
        : rawVisualPrompt;

    return {
      scene_number: sceneNum,
      chapter,
      title: String(sc.title || `Clip ${sceneNum}`).trim(),
      duration_sec: durationSec,
      duration_seconds: durationSec,
      word_count: wordCount,
      estimated_speech_seconds: speechEstimatedSec || durationSec,
      aspect_ratio: opts.schedule.aspectRatio,
      visual_prompt: lockedVisualPrompt,
      motion_prompt: motionPrompt,
      animation_prompt: motionPrompt,
      dialogue_hindi: dialogueHindi,
      narration: dialogueHindi,
      has_lip_sync: hasLipSync,
      speaker_gender: String(sc.speaker_gender || (opts.voicePreset.includes("female") ? "female" : "male")),
      style_preset: opts.visualStyle,
      camera_motion: String(sc.camera_motion || "").trim() || (hasLipSync || idx === rawScenes.length - 1 ? "gentle_breathing_ambient" : "dolly_push_in"),
      character_ids: matchedIds.length ? matchedIds : (Array.isArray(sc.character_ids) ? sc.character_ids : []),
      on_screen_text: String(sc.on_screen_text || "").trim(),
      sound_design: String(sc.sound_design || "").trim(),
    };
  });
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

    const schedule = computeStoryboardSchedule(body);
    const visualStyle = String(body.visual_style || "photorealistic_mythology").trim();
    const voicePreset = String(body.voice_preset || "male_hindi").trim();
    const language: "Hindi" | "English" | "Hinglish" =
      body.language === "English" || body.language === "Hinglish" ? body.language : "Hindi";
    const requestedProjectId = String(body.project_id || "").trim();
    const saveProject = body.save_project !== false;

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

    const characterBibles = Array.isArray(mergedPlan.character_bibles)
      ? (mergedPlan.character_bibles as Array<Record<string, unknown>>)
      : [];

    const normalizedScenes = normalizeAndPaceScenes(rawScenes, {
      schedule,
      visualStyle,
      voicePreset,
      characterBibles,
    });

    const totalDuration = normalizedScenes.reduce((sum, s) => sum + s.duration_seconds, 0);
    const title = String(mergedPlan.title || prompt.slice(0, 80)).trim();
    const fullNarration =
      normalizedScenes.map((s) => s.dialogue_hindi).filter(Boolean).join(" ") ||
      String(mergedPlan.full_narration || "").trim();

    const avgActualSec = normalizedScenes.length
      ? Math.round((totalDuration / normalizedScenes.length) * 10) / 10
      : schedule.avgClipSeconds;

    const autoPlanSummary = {
      production_mode: schedule.productionMode,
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
      hook: String(mergedPlan.hook || normalizedScenes[0]?.dialogue_hindi || "").trim(),
      intro: String(mergedPlan.intro || "").trim(),
      full_narration: fullNarration,
      visual_style: visualStyle,
      voice_preset: voicePreset,
      production_mode: schedule.productionMode,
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
        full_narration: fullNarration,
        visual_style: visualStyle,
        voice_preset: voicePreset,
        production_mode: schedule.productionMode,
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
