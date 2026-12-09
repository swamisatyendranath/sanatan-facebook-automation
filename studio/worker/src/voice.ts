import {
  Env,
  HttpError,
  ProjectRecord,
  arrayBufferToBase64,
  jsonResponse,
  kvGetJson,
  kvPutJson,
  splitKeyList,
  timestampedMediaFilename,
} from "./types.js";
import { scheduleDriveBase64Upload } from "./drive.js";

const KV_VOICE_PROFILES = "voiceclone:profiles";
const NVIDIA_MAGPIE_TTS_URL = "https://877104f7-e885-42b9-8de8-f6e4c6303969.invocation.api.nvcf.nvidia.com";

export interface CuratedVoicePreset {
  id: string;
  name: string;
  short_name: string;
  age_category: string;
  age_label: string;
  gender: string;
  language: string;
  default_speed: number;
  default_expressiveness: number;
  articulation_mode_default: boolean;
  gemini_base_voice: string;
  gemini_persona_prompt: string;
  reference_text: string;
  reference_ready: boolean;
}

export const CURATED_VOICE_PRESETS: CuratedVoicePreset[] = [
  {
    id: "hindi_toddler_boy_3_4",
    name: "Aarav / Bal Gopal — 3–4 yrs Boy",
    short_name: "Aarav (Bal Gopal)",
    age_category: "toddler_boy",
    age_label: "Toddler Boy 3–4 yrs",
    gender: "Male",
    language: "Hindi",
    default_speed: 1.0,
    default_expressiveness: 0.78,
    articulation_mode_default: true,
    gemini_base_voice: "Aoede",
    gemini_persona_prompt:
      "Speak in a soft, light, airy 3-to-4-year-old Indian toddler boy Hindi voice with strict childlike breathy cadence, genuine curiosity, short playful phrases, and natural '...' breath pauses. Never use adult, deep, bass, or narrator vocal weight.",
    reference_text: "अरे मम्मी... देखो वो चाँद कितना बड़ा है! क्या कान्हा जी भी घर में ऐसे ही खेलते थे?",
    reference_ready: true,
  },
  {
    id: "hindi_toddler_girl_2",
    name: "Ananya / Ladli — 2 yrs Baby Girl",
    short_name: "Ananya (Ladli)",
    age_category: "toddler_girl",
    age_label: "Toddler Baby Girl 2 yrs",
    gender: "Female",
    language: "Hindi",
    default_speed: 0.94,
    default_expressiveness: 0.86,
    articulation_mode_default: true,
    gemini_base_voice: "Leda",
    gemini_persona_prompt:
      "Speak in the highest-register, ultra-soft, innocent 2-year-old Indian baby girl Hindi voice with delicate sweet baby pauses at every '...' and tiny playful toddler phrasing. Strictly avoid adult woman resonance, deep weight, or mechanical tone.",
    reference_text: "मम्मी... देखो ना, चिड़िया घर आई... अरे वाह, कितना प्यारा फूल है!",
    reference_ready: true,
  },
];

const COMMON_TODDLER_WORDS: Array<[string, string]> = [
  ["अरे", "अले"],
  ["घर", "घल"],
  ["मेरा", "मेला"],
  ["मेरी", "मेली"],
  ["मेरे", "मेले"],
  ["तेरा", "तेला"],
  ["तेरी", "तेली"],
  ["हमारा", "हमाला"],
  ["तुम्हारा", "तुम्हाला"],
  ["प्यारा", "प्याला"],
  ["प्यारी", "प्याली"],
  ["बन्दर", "बंदल"],
  ["बंदर", "बंदल"],
  ["सुन्दर", "सुंदल"],
  ["सुंदर", "सुंदल"],
  ["अंदर", "अंदल"],
  ["बाहर", "बाहल"],
];

const AGE2_EXTRA_WORDS: Array<[string, string]> = [
  ["राजा", "लाजा"],
  ["रोटी", "लोटी"],
  ["रात", "लात"],
  ["खरगोश", "खलगोश"],
];

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceDevanagariWord(text: string, src: string, dst: string): string {
  const re = new RegExp(`(?<![\\u0900-\\u097fA-Za-z0-9_])${escapeRegExp(src)}(?![\\u0900-\\u097fA-Za-z0-9_])`, "g");
  return text.replace(re, dst);
}

export function formatToddlerHindi(text: string, presetId = "hindi_toddler_boy_3_4", articulationEnabled = true): string {
  let cleaned = (text || "")
    .normalize("NFC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";

  if (articulationEnabled) {
    const pairs = [...COMMON_TODDLER_WORDS];
    if (presetId.toLowerCase().includes("girl_2") || presetId.toLowerCase().includes("2yr")) {
      pairs.push(...AGE2_EXTRA_WORDS);
    }
    for (const [src, dst] of pairs) {
      cleaned = replaceDevanagariWord(cleaned, src, dst);
    }
  }

  cleaned = cleaned.replace(/,\s*(?!\.\.\.)/g, "... ");
  cleaned = cleaned.replace(/(?<!\.\.\.)\s+(और|फिर|लेकिन|तो|क्योंकि)\s+/g, "... $1 ");
  const sentences = cleaned.split(/(?<=[।!?.])\s+/);
  const shaped = sentences.map((sent) => {
    const words = sent.split(" ");
    if (words.length >= 9 && !sent.includes("...")) {
      const mid = Math.floor(words.length / 2);
      words[mid - 1] = `${words[mid - 1].replace(/,+$/, "")}...`;
      return words.join(" ");
    }
    return sent;
  });

  return shaped
    .filter(Boolean)
    .join(" ")
    .replace(/\.{4,}/g, "...")
    .replace(/\s+\.\.\./g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

export function prepareVoicecloneText(sourceText: string): string {
  return (sourceText || "")
    .normalize("NFC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\s+/g, " ")
    .replace(/\s+([,;:!?।॥.])/g, "$1")
    .trim();
}

export function applyPronunciationRules(sourceText: string, rulesText: string): { spokenText: string; applied: number } {
  let spokenText = sourceText;
  const rules: Array<[string, string]> = [];
  for (const rawLine of (rulesText || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=>")) continue;
    const idx = line.indexOf("=>");
    const written = line.slice(0, idx).trim();
    const spoken = line.slice(idx + 2).trim();
    if (written && spoken && written.length <= 100 && spoken.length <= 160) {
      rules.push([written, spoken]);
    }
  }
  rules.sort((a, b) => b[0].length - a[0].length);
  let applied = 0;
  for (const [written, spoken] of rules) {
    if (spokenText.includes(written)) {
      spokenText = spokenText.split(written).join(spoken);
      applied += 1;
    }
  }
  return { spokenText, applied };
}

function voiceDriveFilename(voiceId: string, prefix = "Voiceover"): string {
  const lower = (voiceId || "").toLowerCase();
  if (lower.includes("toddler_boy") || lower.includes("baby_boy")) {
    return timestampedMediaFilename("Aarav_ToddlerBoy", "", "wav");
  }
  if (lower.includes("toddler_girl") || lower.includes("baby_girl")) {
    return timestampedMediaFilename("Ananya_ToddlerGirl", "", "wav");
  }
  return timestampedMediaFilename(prefix, voiceId, "wav", "voice");
}

const PERSONAS: Record<string, string> = {
  natural: "Use the selected voice's natural identity and timbre. Do not imitate another age or alter pitch.",
  baby_boy:
    "Perform as a believable 3–4-year-old toddler boy speaking directly to his mother in natural Indian Hindi. The voice should have the spontaneous, small, light, youthful vocal quality and expressive pitch movement of a preschool child, with innocent curiosity, tiny hesitations, soft playful emphasis and age-appropriate articulation.",
  baby_girl:
    "Perform as a believable 3–4-year-old toddler girl speaking directly to her mother in natural Indian Hindi. The voice should have the spontaneous, small, light, youthful vocal quality and expressive pitch movement of a preschool child, with innocent sweetness, tiny hesitations, soft playful emphasis and age-appropriate articulation.",
  child:
    "A natural young child narrator speaking Hindi conversationally, curious and expressive with youthful lightness, natural pauses, lively intonation and crisp age-appropriate articulation.",
  whisper: "A real intimate whisper, very soft and close, gently articulated, still intelligible. No echo or reverb.",
  rishi: "A naturally mature Indian sage-like male narrator, calm, grounded, resonant and wise, with gentle gravitas.",
  elder: "A naturally aged storyteller, warm and measured, with subtle age and calm phrasing.",
  rakshas:
    "A fictional mythological rakshasa character with a very deep, rough, powerful and ominous voice; every Hindi word must remain clearly articulated and intelligible.",
  friendly_adult: "A warm, friendly, natural adult conversational voice, relaxed and expressive.",
};

const STYLES: Record<string, string> = {
  normal: "natural and balanced narration",
  calm: "calm, gentle narration",
  energetic: "energetic and expressive narration",
  documentary: "polished premium documentary narration with measured authority",
  devotional: "reverent devotional narration, humble and spiritually warm",
  storytelling: "emotionally engaging human storytelling with expressive phrasing",
  cinematic: "deep cinematic narration with restrained gravitas",
  conversational: "relaxed natural conversation, as if speaking to one person",
  news: "clear authoritative news presenter delivery",
  explainer: "lively accessible explainer delivery",
  suspense: "controlled suspenseful mystery narration, building tension gradually",
  soothing: "soft reassuring soothing narration",
  children: "friendly playful storytelling suitable for children",
  trailer: "powerful dramatic trailer-style delivery",
};

const PACES: Record<string, string> = {
  slow: "slow pace, crisp articulation",
  measured: "measured pace with varied natural pauses",
  conversational: "natural conversational rhythm",
  brisk: "brisk lively pace without rushing words",
};

const EMOTIONS: Record<string, string> = {
  warm: "warm and approachable",
  devotional: "reverent and heartfelt",
  serious: "serious and authoritative",
  joyful: "joyful and uplifting",
  dramatic: "dramatic and intense",
  gentle: "gentle and soothing",
  neutral: "neutral and balanced",
};

async function callGeminiTts(
  env: Env,
  opts: { text: string; voice: string; style: string },
): Promise<{ audioB64: string; model: string }> {
  const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
  if (!keys.length) {
    throw new HttpError(503, "Gemini API key is not configured on the Studio Worker.");
  }
  const model = (env.GEMINI_TTS_MODEL || "gemini-3.8-flash-tts").trim();
  const requestBody = {
    model,
    input: [
      {
        type: "user_input",
        content: [
          {
            type: "text",
            text: opts.text,
            annotations: [{ type: "speech_metadata", style: opts.style }],
          },
        ],
      },
    ],
    response_format: { type: "audio" },
    generation_config: { speech_config: [{ voice: opts.voice }] },
  };

  let lastStatus = 502;
  let lastDetail = "Gemini TTS failed.";
  for (const apiKey of keys) {
    const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });
    if (!resp.ok) {
      lastStatus = resp.status;
      lastDetail = (await resp.text()).slice(0, 400);
      if (resp.status === 429 || resp.status === 401 || resp.status === 403) continue;
      throw new HttpError(502, `Gemini TTS returned HTTP ${resp.status}: ${lastDetail}`);
    }
    const data = (await resp.json()) as {
      steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string }> }>;
      output_audio?: { data?: string };
    };
    let audioB64 = "";
    for (const step of data.steps || []) {
      if (step.type === "model_output") {
        for (const item of step.content || []) {
          if (item.type === "audio" && item.data) {
            audioB64 = item.data;
            break;
          }
        }
      }
      if (audioB64) break;
    }
    if (!audioB64 && data.output_audio?.data) {
      audioB64 = data.output_audio.data;
    }
    if (!audioB64) {
      throw new HttpError(502, "Gemini returned no audio data.");
    }
    return { audioB64, model };
  }

  if (lastStatus === 429) {
    throw new HttpError(502, `Gemini TTS returned HTTP 429: Gemini free-tier quota or rate limit reached. ${lastDetail}`);
  }
  throw new HttpError(502, `Gemini TTS returned HTTP ${lastStatus}: ${lastDetail}`);
}

export async function generateGeminiVoiceoverPayload(
  env: Env,
  ctx: ExecutionContext,
  payload: Record<string, unknown>,
  projectId?: string,
  projectTitle?: string,
): Promise<Record<string, unknown>> {
  let rawText = String(payload.text || "").trim();
  if (!rawText) throw new HttpError(422, "Narration text is required.");
  const language = String(payload.language || "Hindi");
  const accent = String(payload.accent || "Indian Hindi");
  const deliveryStyle = String(payload.delivery_style || "normal");
  const pace = String(payload.pace || "measured");
  const emotion = String(payload.emotion || "warm");
  const voicePersona = String(payload.voice_persona || "natural");
  const speed = Number(payload.speed ?? 1.0);
  const presetId = String(payload.preset_id || "").trim();
  const toddlerArticulation = Boolean(payload.toddler_articulation);
  const curated = presetId ? CURATED_VOICE_PRESETS.find((p) => p.id === presetId) || null : null;

  if (toddlerArticulation || (curated && curated.age_category.includes("toddler"))) {
    rawText = formatToddlerHindi(rawText, presetId || "hindi_toddler_boy_3_4", toddlerArticulation);
  }

  let voice = String(payload.voice || "Kore").trim() || "Kore";
  let characterMode = "natural";
  let stylePrompt = "";

  if (curated) {
    voice = curated.gemini_base_voice;
    characterMode = "curated_toddler_preset";
    stylePrompt = `${curated.gemini_persona_prompt} Speak natural Hindi with gentle pauses at '...'.`;
  } else {
    if (voicePersona === "baby_boy") {
      voice = "Aoede";
      characterMode = "prompt_directed_experimental";
    } else if (voicePersona === "baby_girl" || voicePersona === "child") {
      voice = "Leda";
      characterMode = "prompt_directed_experimental";
    }
    const langDir =
      language === "Hindi" || language === "Hinglish"
        ? `Speak fluent ${accent} in a connected, natural Indian Hindi flow. Pronounce every Devanagari word clearly and completely.`
        : "Speak in clear natural English with authentic pronunciation and connected phrasing.";
    const speedNote = speed <= 0.9 ? " slightly relaxed unhurried pace," : speed >= 1.1 ? " slightly brisk energetic pace," : "";
    stylePrompt =
      `${langDir} Voice character: ${PERSONAS[voicePersona] || PERSONAS.natural} ` +
      `Use a human-sounding voice performance: ${STYLES[deliveryStyle] || STYLES.normal}, ` +
      `${PACES[pace] || PACES.measured},${speedNote} ${EMOTIONS[emotion] || EMOTIONS.warm}. ` +
      `Keep narration smooth and continuous. Read only the supplied script; do not add, omit, or repeat words.`;
  }

  const { audioB64, model } = await callGeminiTts(env, { text: rawText, voice, style: stylePrompt });
  const providerLabel = curated ? `Gemini TTS (${curated.name})` : "Gemini TTS";

  scheduleDriveBase64Upload(ctx, env, {
    b64Data: audioB64,
    fileName: projectId
      ? timestampedMediaFilename("Project", `${projectTitle || "Narration"}_${voice}`, "wav", "narration")
      : voiceDriveFilename(curated ? curated.id : voicePersona === "baby_boy" || voicePersona === "baby_girl" ? voicePersona : voice),
    mimeType: "audio/wav",
    sourceStudio: projectId ? "projects" : "voiceover",
    assetType: "audio",
    projectId: projectId || null,
    projectTitle: projectTitle || null,
    metadata: { provider: providerLabel, voice, language },
  });

  return {
    mime_type: "audio/wav",
    audio_data: audioB64,
    provider: providerLabel,
    model,
    voice: curated ? curated.name : voice,
    ...(curated ? { formatted_text: rawText } : {}),
    character_mode: characterMode,
    character_note:
      characterMode === "prompt_directed_experimental"
        ? "Prompt-directed experimental performance; not a separate stored voice"
        : "Natural selected voice",
  };
}

export async function handleVoiceRoutes(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/voiceover/nvidia/zeroshot/status" && method === "GET") {
    const endpoint = (env.NVIDIA_MAGPIE_ZEROSHOT_URL || "").trim();
    const keys = splitKeyList(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY);
    return jsonResponse(
      {
        provider: "NVIDIA Magpie ZeroShot",
        configured: Boolean(endpoint && keys.length > 0),
        endpoint_configured: Boolean(endpoint),
        keys_configured: keys.length > 0,
        note: "Requires NVIDIA Magpie TTS Zeroshot access approval and NVIDIA_MAGPIE_ZEROSHOT_URL.",
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/voiceover/nvidia/voices" && method === "GET") {
    const keys = splitKeyList(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY);
    if (!keys.length) throw new HttpError(503, "No NVIDIA NIM key is configured.");
    for (let i = 0; i < keys.length; i += 1) {
      const resp = await fetch(`${NVIDIA_MAGPIE_TTS_URL}/v1/audio/list_voices`, {
        headers: { Authorization: `Bearer ${keys[i]}` },
      });
      if (resp.ok) {
        return jsonResponse(
          {
            provider: "NVIDIA Magpie TTS",
            authenticated: true,
            configured_key_count: keys.length,
            working_key_slot: i + 1,
            catalog: await resp.json(),
          },
          200,
          request,
          env,
        );
      }
    }
    throw new HttpError(502, "NVIDIA Magpie voice catalog could not be loaded.");
  }

  if (path === "/api/voiceover/nvidia" && method === "POST") {
    const keys = splitKeyList(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY);
    if (!keys.length) throw new HttpError(503, "No NVIDIA NIM key is configured.");
    const body = (await request.json()) as { text?: string; language?: string; voice?: string };
    const textVal = prepareVoicecloneText(String(body.text || ""));
    if (!textVal) throw new HttpError(400, "Narration text is empty.");
    const langCode = body.language === "English" ? "en-US" : "hi-IN";
    const voice = String(body.voice || "").trim();

    for (const key of keys) {
      const form = new URLSearchParams({
        text: textVal,
        language: langCode,
        voice,
        encoding: "LINEAR_PCM",
        sample_rate_hz: "44100",
      });
      const resp = await fetch(`${NVIDIA_MAGPIE_TTS_URL}/v1/audio/synthesize`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: form,
      });
      if (resp.ok) {
        const bytes = new Uint8Array(await resp.arrayBuffer());
        return jsonResponse(
          {
            audio_data: arrayBufferToBase64(bytes),
            mime_type: "audio/wav",
            provider: "NVIDIA Magpie TTS",
            voice,
            language_code: langCode,
            fallback_used: false,
          },
          200,
          request,
          env,
        );
      }
    }
    throw new HttpError(502, "NVIDIA Magpie TTS synthesis failed.");
  }

  if (path === "/api/voiceover/gemini" && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    return jsonResponse(await generateGeminiVoiceoverPayload(env, ctx, body), 200, request, env);
  }

  const projVoiceMatch = path.match(/^\/api\/projects\/([^/]+)\/voiceover$/);
  if (projVoiceMatch && method === "POST") {
    const projectId = decodeURIComponent(projVoiceMatch[1]);
    const projects = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, "projects:index", []);
    const project = projects.find((p) => p.id === projectId);
    if (!project) throw new HttpError(404, "Project not found");
    const body = (await request.json()) as Record<string, unknown>;
    const result = await generateGeminiVoiceoverPayload(env, ctx, body, projectId, project.title);
    return jsonResponse({ project_id: projectId, ...result }, 200, request, env);
  }

  if (path === "/api/voiceclone/status" && method === "GET") {
    const sonexConfigured = Boolean((env.SONEX_API_KEY || "").trim());
    const spaceConfigured = Boolean((env.VOICE_CLONE_SPACE_ID || "").trim());
    const apiConfigured = Boolean((env.VOICE_CLONE_API_URL || "").trim());
    const geminiConfigured = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY).length > 0;
    return jsonResponse(
      {
        configured: Boolean(sonexConfigured || spaceConfigured || apiConfigured || geminiConfigured),
        sonex_configured: sonexConfigured,
        zero_shot_space_configured: spaceConfigured,
        zero_shot_space_id: (env.VOICE_CLONE_SPACE_ID || "").trim() || null,
        zero_shot_api_configured: apiConfigured,
        persistent_storage_ready: true,
        access_protection: Boolean((env.STUDIO_ACCESS_TOKEN || "").trim()),
        curated_presets: CURATED_VOICE_PRESETS,
        provider: sonexConfigured
          ? "Sonex Labs Pāṇini + Gemini Expressive Hindi"
          : "Gemini Expressive Hindi + Curated Presets",
        language_support: ["Hindi", "English", "Hinglish"],
        privacy: "Voice samples are processed in temporary memory and removed after synthesis.",
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/voiceclone/profiles" && method === "GET") {
    const saved = await kvGetJson<Array<{ id: string; name: string; created_at: string; age_category: string }>>(
      env.STUDIO_KV,
      KV_VOICE_PROFILES,
      [],
    );
    return jsonResponse(
      { voices: saved, presets: CURATED_VOICE_PRESETS, storage_ready: true },
      200,
      request,
      env,
    );
  }

  const delVoiceMatch = path.match(/^\/api\/voiceclone\/profiles\/([^/]+)$/);
  if (delVoiceMatch && method === "DELETE") {
    const voiceId = decodeURIComponent(delVoiceMatch[1]);
    const saved = await kvGetJson<Array<{ id: string; name: string; created_at: string; age_category: string }>>(
      env.STUDIO_KV,
      KV_VOICE_PROFILES,
      [],
    );
    const idx = saved.findIndex((v) => v.id === voiceId);
    if (idx === -1) throw new HttpError(404, "Saved voice profile was not found.");
    const sonexKey = (env.SONEX_API_KEY || "").trim();
    if (sonexKey) {
      await fetch(`https://api.sonexlabs.com/v1/voices/${encodeURIComponent(voiceId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${sonexKey}` },
      });
    }
    saved.splice(idx, 1);
    await kvPutJson(env.STUDIO_KV, KV_VOICE_PROFILES, saved);
    return jsonResponse({ deleted: true, voice_id: voiceId, message: "Voice removed from Studio saved list." }, 200, request, env);
  }

  if (path === "/api/voiceclone/profile" && method === "GET") {
    const saved = await kvGetJson<Array<{ id: string; name: string }>>(env.STUDIO_KV, KV_VOICE_PROFILES, []);
    const first = saved[0] || null;
    return jsonResponse({ available: Boolean(first), storage_ready: true, voice: first }, 200, request, env);
  }

  if (path === "/api/voiceclone/voices" && method === "GET") {
    const sonexKey = (env.SONEX_API_KEY || "").trim();
    if (!sonexKey) throw new HttpError(503, "Sonex API key is not configured.");
    const resp = await fetch("https://api.sonexlabs.com/v1/voices", {
      headers: { Authorization: `Bearer ${sonexKey}` },
    });
    if (!resp.ok) throw new HttpError(502, `Sonex voice list failed (${resp.status}).`);
    return jsonResponse({ voices: await resp.json(), provider: "Sonex Labs" }, 200, request, env);
  }

  if (path === "/api/voiceclone/clone" && method === "POST") {
    const sonexKey = (env.SONEX_API_KEY || "").trim();
    if (!sonexKey) throw new HttpError(503, "Sonex API key is not configured for custom voice cloning.");
    const form = await request.formData();
    const consent = String(form.get("consent") || "").toLowerCase();
    if (consent !== "true") {
      throw new HttpError(400, "Confirm that this is your own voice or that you have explicit permission.");
    }
    const refAudioEntry = form.get("reference_audio");
    const name = String(form.get("name") || "My Sanatan Voice").trim();
    if (!refAudioEntry || typeof refAudioEntry === "string") throw new HttpError(400, "Voice sample file is required.");
    const refAudio = refAudioEntry as File;
    const outForm = new FormData();
    outForm.append("name", name);
    outForm.append("file", refAudio, refAudio.name || "sample.wav");
    const resp = await fetch("https://api.sonexlabs.com/v1/voices/clone", {
      method: "POST",
      headers: { Authorization: `Bearer ${sonexKey}` },
      body: outForm,
    });
    if (!resp.ok) throw new HttpError(502, `Sonex clone failed (${resp.status}).`);
    const voice = (await resp.json()) as { id?: string };
    const voiceId = String(voice.id || "").trim();
    if (!voiceId) throw new HttpError(502, "Sonex returned a clone response without a voice ID.");
    const saved = await kvGetJson<Array<{ id: string; name: string; created_at: string; age_category: string }>>(
      env.STUDIO_KV,
      KV_VOICE_PROFILES,
      [],
    );
    saved.push({ id: voiceId, name, created_at: new Date().toISOString(), age_category: "custom" });
    await kvPutJson(env.STUDIO_KV, KV_VOICE_PROFILES, saved);
    return jsonResponse({ voice, provider: "Sonex Labs Pāṇini", saved: true }, 200, request, env);
  }

  if (path === "/api/voiceclone/pronunciation-preview" && method === "POST") {
    const body = (await request.json()) as {
      text?: string;
      pronunciation_rules?: string;
      preset_id?: string;
      toddler_articulation?: boolean;
    };
    const sourceText = prepareVoicecloneText(String(body.text || ""));
    if (!sourceText) throw new HttpError(400, "Narration text is empty.");
    const acceptedRules: Array<{ written: string; spoken: string; matched: boolean }> = [];
    const ignoredLines: Array<{ line: number; reason: string }> = [];
    const seen = new Set<string>();
    const lines = String(body.pronunciation_rules || "").split(/\r?\n/);
    lines.forEach((rawLine, idx) => {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) return;
      if (!line.includes("=>")) {
        ignoredLines.push({ line: idx + 1, reason: "Use written form => spoken form." });
        return;
      }
      const pos = line.indexOf("=>");
      const written = line.slice(0, pos).trim();
      const spoken = line.slice(pos + 2).trim();
      if (!written || !spoken) {
        ignoredLines.push({ line: idx + 1, reason: "Both written and spoken forms are required." });
        return;
      }
      if (written.length > 100 || spoken.length > 160) {
        ignoredLines.push({ line: idx + 1, reason: "Written form limit is 100 chars; spoken limit is 160." });
        return;
      }
      if (seen.has(written)) {
        ignoredLines.push({ line: idx + 1, reason: "Duplicate written form; first rule kept." });
        return;
      }
      seen.add(written);
      acceptedRules.push({ written, spoken, matched: sourceText.includes(written) });
    });

    const normalized = acceptedRules.map((r) => `${r.written} => ${r.spoken}`).join("\n");
    const { spokenText, applied } = applyPronunciationRules(sourceText, normalized);
    let previewText = spokenText;
    const presetId = String(body.preset_id || "");
    if (body.toddler_articulation || presetId.toLowerCase().includes("toddler")) {
      previewText = formatToddlerHindi(previewText, presetId || "hindi_toddler_boy_3_4", Boolean(body.toddler_articulation));
    }
    return jsonResponse(
      {
        preview_text: previewText,
        rules_applied: applied,
        toddler_articulation_applied: Boolean(body.toddler_articulation),
        rules_accepted: acceptedRules.length,
        accepted_rules: acceptedRules,
        ignored_lines: ignoredLines,
        provider_called: false,
        billing_incurred: false,
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/voiceclone/speech" && method === "POST") {
    const form = await request.formData();
    const rawText = String(form.get("text") || "").trim();
    const voiceId = String(form.get("voice_id") || "").trim();
    const speed = Number(form.get("speed") || 1.0);
    const expressiveness = Number(form.get("expressiveness") || 0.78);
    const rules = String(form.get("pronunciation_rules") || "");
    const toddlerArt = String(form.get("toddler_articulation") || "false").toLowerCase() === "true";

    if (!rawText || !voiceId) throw new HttpError(422, "text and voice_id are required.");
    const { spokenText, applied } = applyPronunciationRules(rawText, rules);
    let finalText = prepareVoicecloneText(spokenText);
    const curated = CURATED_VOICE_PRESETS.find((p) => p.id === voiceId) || null;
    if (toddlerArt || (curated && curated.age_category.includes("toddler"))) {
      finalText = formatToddlerHindi(finalText, voiceId, toddlerArt);
    }

    const sonexKey = (env.SONEX_API_KEY || "").trim();
    if (!curated && sonexKey) {
      const resp = await fetch("https://api.sonexlabs.com/v1/tts", {
        method: "POST",
        headers: { Authorization: `Bearer ${sonexKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text: finalText, voice_id: voiceId, speed, expressiveness }),
      });
      if (resp.ok) {
        const bytes = new Uint8Array(await resp.arrayBuffer());
        const b64 = arrayBufferToBase64(bytes);
        return jsonResponse(
          {
            mime_type: resp.headers.get("content-type") || "audio/wav",
            audio_data: b64,
            provider: "Sonex Labs Pāṇini",
            voice_id: voiceId,
            pronunciation_rules_applied: applied,
            formatted_text: finalText,
          },
          200,
          request,
          env,
        );
      }
    }

    const payload = await generateGeminiVoiceoverPayload(env, ctx, {
      text: finalText,
      preset_id: curated ? curated.id : "",
      voice: curated ? curated.gemini_base_voice : "Kore",
      language: "Hindi",
      speed,
      expressiveness,
      toddler_articulation: toddlerArt,
    });
    return jsonResponse(
      {
        ...payload,
        voice_id: voiceId,
        pronunciation_rules_applied: applied,
        formatted_text: finalText,
      },
      200,
      request,
      env,
    );
  }

  return null;
}
