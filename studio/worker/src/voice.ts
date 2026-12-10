import {
  Env,
  HttpError,
  ProjectRecord,
  arrayBufferToBase64,
  base64ToUint8Array,
  jsonResponse,
  kvGetJson,
  kvPutJson,
  splitKeyList,
  timestampedMediaFilename,
} from "./types.js";
import { scheduleDriveBase64Upload } from "./drive.js";
import {
  HfCallError,
  callWithHfTokenRotation,
  extractGradioFileUrl,
  isQuotaOrRateLimitError,
  spaceUrl,
  submitGradioCall,
  waitGradioCallResult,
} from "./hfPool.js";
import { synthesizeEdgeNeuralTts } from "./edgeTts.js";

const KV_VOICE_PROFILES = "voiceclone:profiles";
const KV_SONEX_API_KEY = "voiceclone:sonex_api_key";
const TTS_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

const SONEX_MISSING_KEY_GUIDANCE =
  "Sonex API key is not configured yet. Add Worker secret `SONEX_API_KEY` via `npx wrangler secret put SONEX_API_KEY` (or Cloudflare Dashboard -> Workers & Pages -> sanatan-studio-backend -> Settings -> Variables and Secrets), or save your Sonex key in the Voice Cloning Sonex API Key box above.";

function normalizeSonexApiKey(raw?: string): string {
  return String(raw || "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/^Bearer\s+/i, "")
    .trim();
}

async function resolveSonexKey(
  request: Request,
  env: Env,
): Promise<{ key: string; source: "header_override" | "kv_saved" | "worker_secret" | "none" }> {
  const headerKey = normalizeSonexApiKey(request.headers.get("X-Sonex-Api-Key") || "");
  if (headerKey) return { key: headerKey, source: "header_override" };
  try {
    const kvKey = normalizeSonexApiKey((await env.STUDIO_KV?.get(KV_SONEX_API_KEY)) || "");
    if (kvKey) return { key: kvKey, source: "kv_saved" };
  } catch {
    // ignore KV read failure
  }
  const secretKey = normalizeSonexApiKey(env.SONEX_API_KEY || env.SONEX_KEY || env.SONEX_LABS_API_KEY || "");
  if (secretKey) return { key: secretKey, source: "worker_secret" };
  return { key: "", source: "none" };
}

function maskApiKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "****";
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}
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

function voiceDriveFilename(voiceId: string, prefix = "Voiceover", ext = "wav"): string {
  const lower = (voiceId || "").toLowerCase();
  if (lower.includes("toddler_boy") || lower.includes("baby_boy")) {
    return timestampedMediaFilename("Aarav_ToddlerBoy", "", ext);
  }
  if (lower.includes("toddler_girl") || lower.includes("baby_girl")) {
    return timestampedMediaFilename("Ananya_ToddlerGirl", "", ext);
  }
  return timestampedMediaFilename(prefix, voiceId, ext, "voice");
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

function wrapPcm16AsWav(pcm: Uint8Array, sampleRate = 24000, channels = 1): Uint8Array {
  if (pcm.length >= 4 && pcm[0] === 0x52 && pcm[1] === 0x49 && pcm[2] === 0x46 && pcm[3] === 0x46) {
    return pcm; // Already RIFF WAV
  }
  const wav = new Uint8Array(44 + pcm.length);
  const dv = new DataView(wav.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) wav[off + i] = s.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  dv.setUint32(4, 36 + pcm.length, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, channels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * channels * 2, true);
  dv.setUint16(32, channels * 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, "data");
  dv.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  return wav;
}

async function computeTtsCacheKey(obj: Record<string, unknown>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(obj)));
  const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `tts_cache:${hex}`;
}

async function callGeminiTts(
  env: Env,
  opts: { text: string; voice: string; style: string },
): Promise<{ audioB64: string; mimeType: string; model: string }> {
  const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
  if (!keys.length) throw new Error("GEMINI_API_KEY not configured.");

  const interactionModels = Array.from(
    new Set([(env.GEMINI_TTS_MODEL || "gemini-3.8-flash-tts").trim(), "gemini-3.8-flash-lite-tts"]),
  );
  const generateContentModels = ["gemini-2.5-flash-preview-tts", "gemini-2.5-pro-preview-tts"];
  const errors: string[] = [];

  for (const model of interactionModels) {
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
    for (const apiKey of keys) {
      try {
        const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
          method: "POST",
          headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
          body: JSON.stringify(requestBody),
        });
        if (!resp.ok) {
          errors.push(`${model} HTTP ${resp.status}`);
          if (resp.status === 400 || resp.status === 404) break;
          continue;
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
        if (!audioB64 && data.output_audio?.data) audioB64 = data.output_audio.data;
        if (audioB64) return { audioB64, mimeType: "audio/wav", model };
      } catch (err) {
        errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  for (const model of generateContentModels) {
    const body = {
      contents: [{ role: "user", parts: [{ text: `${opts.style}\n\nSpeak verbatim:\n${opts.text}` }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: opts.voice } } },
      },
    };
    for (const apiKey of keys) {
      try {
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        );
        if (!resp.ok) {
          errors.push(`${model} HTTP ${resp.status}`);
          if (resp.status === 400 || resp.status === 404) break;
          continue;
        }
        const data = (await resp.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> } }>;
        };
        const inline = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
        if (inline?.data) {
          const rawBytes = base64ToUint8Array(inline.data);
          const mime = (inline.mimeType || "audio/L16;rate=24000").toLowerCase();
          if (mime.includes("l16") || mime.includes("pcm")) {
            const rateMatch = mime.match(/rate=(\d+)/);
            const wav = wrapPcm16AsWav(rawBytes, rateMatch ? Number(rateMatch[1]) : 24000, 1);
            return { audioB64: arrayBufferToBase64(wav), mimeType: "audio/wav", model };
          }
          return { audioB64: inline.data, mimeType: inline.mimeType || "audio/wav", model };
        }
      } catch (err) {
        errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  throw new Error(errors.join("; ") || "Gemini TTS failed across all keys and models.");
}

async function callNvidiaMagpieFallback(
  env: Env,
  opts: { text: string; language: string; voiceHint?: string },
): Promise<{ audioB64: string; mimeType: string; voice: string }> {
  const keys = splitKeyList(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY);
  if (!keys.length) throw new Error("No NVIDIA_API_KEYS configured.");
  const langCode = opts.language === "English" ? "en-US" : "hi-IN";

  for (const key of keys) {
    try {
      const catResp = await fetch(`${NVIDIA_MAGPIE_TTS_URL}/v1/audio/list_voices`, {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!catResp.ok) continue;
      const catalog = (await catResp.json()) as Record<string, { voices?: string[] }>;
      const localeVoices = catalog[langCode]?.voices || catalog["hi-IN"]?.voices || [];
      const chosenVoice =
        (opts.voiceHint && localeVoices.includes(opts.voiceHint) ? opts.voiceHint : localeVoices[0]) || "";
      if (!chosenVoice) continue;

      const synthResp = await fetch(`${NVIDIA_MAGPIE_TTS_URL}/v1/audio/synthesize`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          text: opts.text,
          language: langCode,
          voice: chosenVoice,
          encoding: "LINEAR_PCM",
          sample_rate_hz: "44100",
        }),
      });
      if (synthResp.ok) {
        const bytes = new Uint8Array(await synthResp.arrayBuffer());
        return { audioB64: arrayBufferToBase64(bytes), mimeType: "audio/wav", voice: chosenVoice };
      }
    } catch {
      // try next key
    }
  }
  throw new Error("NVIDIA Magpie TTS fallback failed across all keys.");
}

async function callHfHindiTtsFallback(
  env: Env,
  opts: { text: string; voicePersona: string },
): Promise<{ audioB64: string; mimeType: string; model: string }> {
  const base = spaceUrl("ai4bharat/indic-parler-tts");
  const desc =
    opts.voicePersona === "baby_girl" || opts.voicePersona === "baby_boy" || opts.voicePersona === "child"
      ? "A soft, light, expressive young Indian speaker speaks clearly in Hindi with warm natural pacing."
      : opts.voicePersona === "rishi" || opts.voicePersona === "elder"
        ? "A calm, wise, mature Indian male narrator speaks clearly in Hindi with steady resonant pacing."
        : "A clear, expressive Indian Hindi speaker delivers the narration in a clean studio environment.";

  const { result: outBytes } = await callWithHfTokenRotation(
    env,
    async (token) => {
      const eventId = await submitGradioCall(base, "generate_finetuned", [opts.text, desc], token);
      const out = await waitGradioCallResult(base, "generate_finetuned", eventId, token, 22_000);
      const audioUrl = extractGradioFileUrl(base, out?.[0]);
      if (!audioUrl) throw new HfCallError("HF Indic Parler TTS returned no audio URL.", 502, false);
      const resp = await fetch(audioUrl, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!resp.ok) throw new HfCallError(`HF Hindi TTS HTTP ${resp.status}`, resp.status, isQuotaOrRateLimitError(resp.status));
      return new Uint8Array(await resp.arrayBuffer());
    },
    true,
  );
  return { audioB64: arrayBufferToBase64(outBytes), mimeType: "audio/wav", model: "ai4bharat/indic-parler-tts" };
}

function selectEdgeVoiceAndProsody(opts: {
  voice: string;
  voicePersona: string;
  language: string;
  speed: number;
  presetId?: string;
}): { voice: string; rate: string; pitch: string } {
  const isFemaleOrChild =
    opts.voicePersona === "baby_girl" ||
    opts.voicePersona === "baby_boy" ||
    opts.voicePersona === "child" ||
    ["Aoede", "Leda", "Gacrux", "Kore"].includes(opts.voice) ||
    (opts.presetId || "").includes("girl");

  const voice =
    opts.language === "English"
      ? isFemaleOrChild
        ? "en-IN-NeerjaNeural"
        : "en-IN-PrabhatNeural"
      : isFemaleOrChild
        ? "hi-IN-SwaraNeural"
        : "hi-IN-MadhurNeural";

  const pct = Math.max(-40, Math.min(50, Math.round((opts.speed - 1.0) * 100)));
  const rate = `${pct >= 0 ? "+" : ""}${pct}%`;
  const pitch =
    opts.voicePersona === "baby_girl"
      ? "+16Hz"
      : opts.voicePersona === "baby_boy" || opts.voicePersona === "child"
        ? "+12Hz"
        : opts.voicePersona === "rakshas"
          ? "-12Hz"
          : "+0Hz";
  return { voice, rate, pitch };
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

  // Check 7-day STUDIO_KV audio cache first
  const cacheKey = await computeTtsCacheKey({
    text: rawText,
    voice,
    voicePersona,
    deliveryStyle,
    pace,
    emotion,
    speed,
    presetId,
    language,
    accent,
  });
  const cached = await kvGetJson<Record<string, unknown> | null>(env.STUDIO_KV, cacheKey, null);
  if (cached && typeof cached.audio_data === "string" && cached.audio_data) {
    return { ...cached, cached: true };
  }

  let audioB64 = "";
  let mimeType = "audio/wav";
  let providerLabel = "Gemini TTS";
  let modelLabel = (env.GEMINI_TTS_MODEL || "gemini-3.8-flash-tts").trim();
  let fallbackUsed = false;
  const cascadeErrors: string[] = [];

  // 1. Gemini TTS (3 keys + primary/secondary models)
  try {
    const g = await callGeminiTts(env, { text: rawText, voice, style: stylePrompt });
    audioB64 = g.audioB64;
    mimeType = g.mimeType;
    modelLabel = g.model;
    providerLabel = curated ? `Gemini TTS (${curated.name})` : "Gemini TTS";
  } catch (err) {
    cascadeErrors.push(`Gemini: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. NVIDIA Magpie TTS (3 keys)
  if (!audioB64) {
    try {
      const nv = await callNvidiaMagpieFallback(env, { text: rawText, language });
      audioB64 = nv.audioB64;
      mimeType = nv.mimeType;
      modelLabel = nv.voice;
      providerLabel = "NVIDIA Magpie TTS (Fallback)";
      fallbackUsed = true;
    } catch (err) {
      cascadeErrors.push(`NVIDIA: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 3. Hugging Face Hindi TTS (all HF_TOKENS round-robin)
  if (!audioB64) {
    try {
      const hf = await callHfHindiTtsFallback(env, { text: rawText, voicePersona });
      audioB64 = hf.audioB64;
      mimeType = hf.mimeType;
      modelLabel = hf.model;
      providerLabel = "HF Indic Parler TTS (Fallback)";
      fallbackUsed = true;
    } catch (err) {
      cascadeErrors.push(`HF TTS: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 4. Free Unlimited Edge Neural Hindi (hi-IN-MadhurNeural / hi-IN-SwaraNeural)
  if (!audioB64) {
    try {
      const edgeCfg = selectEdgeVoiceAndProsody({ voice, voicePersona, language, speed, presetId });
      const mp3Bytes = await synthesizeEdgeNeuralTts({
        text: rawText,
        voice: edgeCfg.voice,
        rate: edgeCfg.rate,
        pitch: edgeCfg.pitch,
      });
      audioB64 = arrayBufferToBase64(mp3Bytes);
      mimeType = "audio/mpeg";
      modelLabel = edgeCfg.voice;
      providerLabel = "Edge Neural Hindi (Free Unlimited)";
      fallbackUsed = true;
    } catch (err) {
      cascadeErrors.push(`Edge TTS: ${err instanceof Error ? err.message : String(err)}`);
      throw new HttpError(502, `All voiceover providers failed: ${cascadeErrors.join(" | ").slice(0, 500)}`);
    }
  }

  const outExt = mimeType.includes("mpeg") ? "mp3" : "wav";
  scheduleDriveBase64Upload(ctx, env, {
    b64Data: audioB64,
    fileName: projectId
      ? timestampedMediaFilename("Project", `${projectTitle || "Narration"}_${voice}`, outExt, "narration")
      : voiceDriveFilename(curated ? curated.id : voicePersona === "baby_boy" || voicePersona === "baby_girl" ? voicePersona : voice, "Voiceover", outExt),
    mimeType,
    sourceStudio: projectId ? "projects" : "voiceover",
    assetType: "audio",
    projectId: projectId || null,
    projectTitle: projectTitle || null,
    metadata: { provider: providerLabel, voice, language },
  });

  const responsePayload: Record<string, unknown> = {
    mime_type: mimeType,
    audio_data: audioB64,
    provider: providerLabel,
    model: modelLabel,
    voice: curated ? curated.name : voice,
    fallback_used: fallbackUsed,
    cached: false,
    ...(cascadeErrors.length ? { primary_error: cascadeErrors.join(" | ").slice(0, 350) } : {}),
    ...(curated ? { formatted_text: rawText } : {}),
    character_mode: characterMode,
    character_note:
      characterMode === "prompt_directed_experimental"
        ? "Prompt-directed experimental performance; not a separate stored voice"
        : "Natural selected voice",
  };

  if (audioB64.length <= 18_000_000) {
    ctx.waitUntil(kvPutJson(env.STUDIO_KV, cacheKey, responsePayload, TTS_CACHE_TTL_SECONDS).catch(() => undefined));
  }

  return responsePayload;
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
    const vp = String(body.voice_preset || "").trim().toLowerCase();
    const mapped: Record<string, unknown> = { ...body };
    if (vp === "male_hindi" && !mapped.voice) mapped.voice = "Charon";
    else if (vp === "female_hindi" && !mapped.voice) mapped.voice = "Aoede";
    else if (vp === "toddler_boy" && !mapped.preset_id) {
      mapped.preset_id = "hindi_toddler_boy_3_4";
      mapped.toddler_articulation = true;
    } else if (vp === "toddler_girl" && !mapped.preset_id) {
      mapped.preset_id = "hindi_toddler_girl_2";
      mapped.toddler_articulation = true;
    }
    const projectId = mapped.project_id ? String(mapped.project_id).trim() : undefined;
    const projectTitle = mapped.project_title ? String(mapped.project_title).trim() : undefined;
    return jsonResponse(await generateGeminiVoiceoverPayload(env, ctx, mapped, projectId, projectTitle), 200, request, env);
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
    const sonex = await resolveSonexKey(request, env);
    const sonexConfigured = Boolean(sonex.key);
    const spaceConfigured = Boolean((env.VOICE_CLONE_SPACE_ID || "").trim());
    const apiConfigured = Boolean((env.VOICE_CLONE_API_URL || "").trim());
    const geminiConfigured = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY).length > 0;
    return jsonResponse(
      {
        configured: Boolean(sonexConfigured || spaceConfigured || apiConfigured || geminiConfigured || true),
        sonex_configured: sonexConfigured,
        sonex_source: sonex.source,
        sonex_masked: maskApiKey(sonex.key),
        sonex_setup_hint: sonexConfigured ? "" : SONEX_MISSING_KEY_GUIDANCE,
        zero_shot_space_configured: spaceConfigured,
        zero_shot_space_id: (env.VOICE_CLONE_SPACE_ID || "").trim() || null,
        zero_shot_api_configured: apiConfigured,
        persistent_storage_ready: true,
        access_protection: Boolean((env.STUDIO_ACCESS_TOKEN || "").trim()),
        curated_presets: CURATED_VOICE_PRESETS,
        provider: sonexConfigured
          ? "Sonex Labs Pāṇini + Gemini + NVIDIA + Edge Neural"
          : "Gemini TTS + NVIDIA Magpie + HF Indic + Edge Neural Hindi",
        language_support: ["Hindi", "English", "Hinglish"],
        privacy: "Voice samples are processed in temporary memory and removed after synthesis.",
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/voiceclone/sonex-key" && method === "POST") {
    const body = (await request.json()) as { sonex_api_key?: string };
    const cleanKey = normalizeSonexApiKey(String(body.sonex_api_key || ""));
    if (cleanKey) {
      await env.STUDIO_KV.put(KV_SONEX_API_KEY, cleanKey);
    } else {
      await env.STUDIO_KV.delete(KV_SONEX_API_KEY);
    }
    const resolved = await resolveSonexKey(request, env);
    return jsonResponse(
      {
        saved: Boolean(cleanKey),
        sonex_configured: Boolean(resolved.key),
        sonex_source: resolved.source,
        sonex_masked: maskApiKey(resolved.key),
        message: cleanKey
          ? `Sonex API key saved to Worker KV (${maskApiKey(cleanKey)}). Custom voice cloning is ready.`
          : resolved.key
            ? `Cleared saved KV key; still using Worker secret ${maskApiKey(resolved.key)}.`
            : "Cleared Sonex API key override.",
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/voiceclone/enhance-narration" && method === "POST") {
    const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
    if (!keys.length) {
      throw new HttpError(503, "GEMINI_API_KEY is not configured in Worker secrets.");
    }
    const body = (await request.json()) as {
      text?: string;
      character_name?: string;
      age_category?: string;
      voice_id?: string;
      toddler_articulation?: boolean;
      existing_pronunciation_rules?: string;
      language?: string;
    };
    const rawText = String(body.text || "").trim();
    if (!rawText) throw new HttpError(400, "Narration text is empty.");

    const voiceId = String(body.voice_id || "").trim();
    const matchedCurated = CURATED_VOICE_PRESETS.find((p) => p.id === voiceId) || null;
    const characterName =
      String(body.character_name || "").trim() ||
      matchedCurated?.short_name ||
      "Expressive Hindi Storyteller";
    const ageCategory = String(body.age_category || matchedCurated?.age_category || "custom").trim();
    const toddlerMode = Boolean(body.toddler_articulation || ageCategory.includes("toddler"));
    const language = String(body.language || "Hindi").trim();

    const personaInstruction = toddlerMode
      ? `The speaker is a young preschool child character named "${characterName}" (${ageCategory.replace("_", " ")}). Use natural short childlike phrasing, expressive exclamation/question inflection, gentle "..." breath pauses, authentic affectionate Hindi idioms, without losing clarity.`
      : `The speaker is character "${characterName}" (${ageCategory.replace("_", " ")}). Shape the Hindi/Devanagari phrasing, punctuation, pauses, and tone to sound natural and emotionally believable for that character.`;

    const systemPrompt =
      `You are an expert Indian ${language} voice-acting script director.\n` +
      `TASK: Polish the user's narration text below for spoken delivery.\n` +
      `CHARACTER CONTEXT: ${personaInstruction}\n` +
      `RULES:\n` +
      `1. Fix spelling mistakes, awkward grammar, and punctuation (use clean Devanagari danda '।' or expressive pauses '...' / ',' where natural).\n` +
      `2. Strictly KEEP the user's exact core meaning, names, plot points, and emotional intent.\n` +
      `3. Keep length close to the original so timing matches.\n` +
      `4. Optionally suggest up to 4 "written => spoken" pronunciation rules ONLY for tricky Sanskrit, mythological, or compound words appearing in the enhanced text (skip common simple words and do not repeat existing rules).\n` +
      `Existing pronunciation rules:\n${String(body.existing_pronunciation_rules || "(none)").slice(0, 600)}\n\n` +
      `Return ONLY strict JSON with keys:\n` +
      `{\n` +
      `  "enhanced_text": "string",\n` +
      `  "suggested_rules": ["written => spoken"],\n` +
      `  "delivery_notes": "short 1-sentence Hindi/English delivery tip"\n` +
      `}\n\n` +
      `ORIGINAL NARRATION:\n${rawText}`;

    const configuredModel = (env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
    const models = Array.from(
      new Set([configuredModel, "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3-flash-preview", "gemini-3.1-flash-lite-preview"]),
    );
    let lastErr = "Gemini narration enhancement failed.";

    for (const model of models) {
      for (const apiKey of keys) {
        try {
          const resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: systemPrompt }] }],
                generationConfig: { temperature: 0.55, responseMimeType: "application/json" },
              }),
              signal: AbortSignal.timeout(30_000),
            },
          );
          if (!resp.ok) {
            lastErr = `Gemini HTTP ${resp.status}`;
            if (resp.status === 400 || resp.status === 404 || resp.status === 503) break;
            continue;
          }
          const data = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
          const textOut = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
          const cleaned = textOut.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
          const parsed = JSON.parse(cleaned) as {
            enhanced_text?: string;
            suggested_rules?: unknown[];
            delivery_notes?: string;
          };
          const enhancedText = String(parsed.enhanced_text || "").trim();
          if (enhancedText) {
            const suggestedRules = Array.isArray(parsed.suggested_rules)
              ? parsed.suggested_rules.map((r) => String(r || "").trim()).filter((r) => r.includes("=>")).slice(0, 4)
              : [];
            return jsonResponse(
              {
                enhanced_text: enhancedText,
                suggested_rules: suggestedRules,
                delivery_notes: String(parsed.delivery_notes || "").trim(),
                character_label: characterName,
                model,
              },
              200,
              request,
              env,
            );
          }
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
    }
    throw new HttpError(502, lastErr);
  }

  if (path === "/api/voiceclone/profiles" && method === "GET") {
    const saved = await kvGetJson<Array<{ id: string; name: string; created_at: string; age_category: string; sample_name?: string; provider?: string }>>(
      env.STUDIO_KV,
      KV_VOICE_PROFILES,
      [],
    );
    const sonexKey = (await resolveSonexKey(request, env)).key;
    if (sonexKey) {
      try {
        const resp = await fetch("https://api.sonexlabs.com/v1/voices", {
          headers: { Authorization: `Bearer ${sonexKey}` },
          signal: AbortSignal.timeout(4000),
        });
        if (resp.ok) {
          const payload = (await resp.json()) as { voices?: unknown[]; data?: unknown[] } | unknown[];
          const list = Array.isArray(payload)
            ? payload
            : Array.isArray(payload?.voices)
              ? payload.voices
              : Array.isArray(payload?.data)
                ? payload.data
                : [];
          const seenIds = new Set(saved.map((item) => item.id));
          let changed = false;
          for (const rawVoice of list) {
            if (!rawVoice || typeof rawVoice !== "object") continue;
            const entry = rawVoice as Record<string, unknown>;
            const vid = String(entry.id || entry.voice_id || "").trim();
            if (!vid || seenIds.has(vid)) continue;
            const vname = String(entry.name || "Sonex Voice Clone").trim() || "Sonex Voice Clone";
            const created = String(entry.created_at || new Date().toISOString());
            saved.push({ id: vid, name: vname, created_at: created, age_category: "custom", provider: "Sonex Labs Pāṇini" });
            seenIds.add(vid);
            changed = true;
          }
          if (changed) {
            await kvPutJson(env.STUDIO_KV, KV_VOICE_PROFILES, saved);
          }
        }
      } catch {
        // Non-fatal: still return persisted KV profiles if Sonex API is slow/unreachable.
      }
    }
    return jsonResponse({ voices: saved, presets: CURATED_VOICE_PRESETS, storage_ready: true }, 200, request, env);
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
    const sonexKey = (await resolveSonexKey(request, env)).key;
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
    const sonexKey = (await resolveSonexKey(request, env)).key;
    if (!sonexKey) throw new HttpError(503, SONEX_MISSING_KEY_GUIDANCE);
    const resp = await fetch("https://api.sonexlabs.com/v1/voices", {
      headers: { Authorization: `Bearer ${sonexKey}` },
    });
    if (!resp.ok) throw new HttpError(502, `Sonex voice list failed (${resp.status}).`);
    return jsonResponse({ voices: await resp.json(), provider: "Sonex Labs" }, 200, request, env);
  }

  if (path === "/api/voiceclone/clone" && method === "POST") {
    const sonexKey = (await resolveSonexKey(request, env)).key;
    if (!sonexKey) throw new HttpError(503, SONEX_MISSING_KEY_GUIDANCE);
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
    const saved = await kvGetJson<Array<{ id: string; name: string; created_at: string; age_category: string; sample_name?: string; provider?: string }>>(
      env.STUDIO_KV,
      KV_VOICE_PROFILES,
      [],
    );
    const createdAt = new Date().toISOString();
    const sampleName = refAudio.name || "sample.wav";
    const profileRecord = {
      id: voiceId,
      name,
      created_at: createdAt,
      age_category: "custom",
      sample_name: sampleName,
      provider: "Sonex Labs Pāṇini",
    };
    const nextSaved = [...saved.filter((item) => item.id !== voiceId), profileRecord];
    await kvPutJson(env.STUDIO_KV, KV_VOICE_PROFILES, nextSaved);
    return jsonResponse(
      {
        voice: { ...voice, ...profileRecord },
        provider: "Sonex Labs Pāṇini",
        saved: true,
      },
      200,
      request,
      env,
    );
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

    const sonexKey = (await resolveSonexKey(request, env)).key;
    if (!curated && sonexKey) {
      const resp = await fetch("https://api.sonexlabs.com/v1/tts", {
        method: "POST",
        headers: { Authorization: `Bearer ${sonexKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text: finalText, voice_id: voiceId, speed, expressiveness }),
      });
      if (resp.ok) {
        const mimeType = resp.headers.get("content-type") || "audio/wav";
        const ext = mimeType.includes("mpeg") ? "mp3" : mimeType.includes("ogg") ? "ogg" : "wav";
        const bytes = new Uint8Array(await resp.arrayBuffer());
        const b64 = arrayBufferToBase64(bytes);
        scheduleDriveBase64Upload(ctx, env, {
          b64Data: b64,
          fileName: timestampedMediaFilename(`VoiceClone_${voiceId}`, "sanatan_clone", ext),
          mimeType,
          sourceStudio: "voiceover",
          assetType: "audio",
          metadata: { provider: "Sonex Labs Pāṇini", voice_id: voiceId },
        });
        return jsonResponse(
          {
            mime_type: mimeType,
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
