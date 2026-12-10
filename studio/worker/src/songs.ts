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
  recordHfTokenFailure,
  spaceUrl,
  submitGradioCall,
  uploadBytesToGradio,
  waitGradioCallResult,
} from "./hfPool.js";

const KV_SONG_PRESETS = "songs:voice_presets";
const KV_SONG_UPLOAD_REF_PREFIX = "songref:";
const DEAD_SPACES = new Set(["ace-step/ace-step"]);

const PRIMARY_ACESTEP_V15_SPACE = "kansasfan/ACE-Step-v1.5";
const SECONDARY_KIKU_SPACE = "Reubencf/Kiku-ACE-Step-15";
const TERTIARY_ACESTEP_V1_SPACE = "Sukhjitraja/ACE-Step";
const DIFFRHYTHM_SPACE = "ASLP-lab/DiffRhythm2";

const DEFAULT_ACESTEP_SPACES = [
  TERTIARY_ACESTEP_V1_SPACE,
  PRIMARY_ACESTEP_V15_SPACE,
  SECONDARY_KIKU_SPACE,
];

const CHUNK_MAX_SECONDS = 180;
const CHUNK_POLL_TIMEOUT_MS = 45000;
const STALE_WORKER_THRESHOLD_MS = 55000;
const SONG_JOB_TTL_SECONDS = 3600;

const BUILTIN_VOICE_PRESETS = [
  { id: "preset:male", name: "Indian Devotional Male", category: "male", builtin: true },
  { id: "preset:female", name: "Indian Devotional Female", category: "female", builtin: true },
  { id: "preset:duet", name: "Temple Kirtan Duet", category: "duet", builtin: true },
];

const HINDI_CLASSICAL_SINGING_TAGS =
  "authentic Indian playback singer, pure Hindustani classical vocal timbre, natural Hindi and Sanskrit diction, soft Indian consonants, no western or English accent, melodic Hindustani classical bhajan singing, sustained sur and gamak, expressive devotional vocals, clear Hindi and Sanskrit pronunciation, singing melody, not spoken word, no narration, tanpura, tabla, harmonium, bansuri";

interface SavedSongPreset {
  id: string;
  name: string;
  category: string;
  mime_type: string;
  audio_b64: string;
  created_at: string;
  builtin: false;
}

interface SongChunkState {
  part: number;
  lyrics: string;
  duration_seconds: number;
  status: "pending" | "running" | "succeeded" | "failed";
  candidate_index: number;
  space_id?: string;
  token_index?: number;
  gradio_api_name?: string;
  gradio_event_id?: string;
  remote_audio_url?: string;
  error?: string;
}

interface SongJobRecord {
  job_id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  provider: string;
  engine: string;
  model: string;
  language: string;
  audio_format: string;
  style_prompt: string;
  normalized_lyrics: string;
  seed: number;
  ref_audio_spec?: string;
  space_id?: string;
  token_index?: number;
  gradio_api_name?: string;
  gradio_event_id?: string;
  total_parts: number;
  current_part: number;
  progress_message: string;
  chunks: SongChunkState[];
  candidate_spaces: string[];
  audio_url?: string | null;
  remote_audio_url?: string | null;
  duration_seconds?: number | null;
  error?: string;
  queue_position?: number | null;
  drive_autosaved?: boolean;
  created_at: number;
  updated_at?: number;
}

interface ResolvedRefAudio {
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
}

interface GradioFileData {
  path: string;
  url: string;
  mime_type: string;
  orig_name: string;
  is_stream: false;
  meta: { _type: "gradio.FileData" };
}

function acestepConfig(env: Env): { base: string; key: string } {
  return {
    base: (env.ACESTEP_API_BASE_URL || "").trim().replace(/\/+$/, ""),
    key: (env.ACESTEP_API_KEY || "").trim(),
  };
}

function getCandidateSpaces(env: Env, engine: string, preferCoverCapability = false): string[] {
  const configured = splitKeyList(env.ACESTEP_SPACES, env.ACESTEP_SPACE_ID).filter(
    (sp) => !DEAD_SPACES.has(sp.toLowerCase()),
  );
  const eng = engine.toLowerCase().trim();
  const coverAwareOrder = preferCoverCapability
    ? [TERTIARY_ACESTEP_V1_SPACE, PRIMARY_ACESTEP_V15_SPACE, SECONDARY_KIKU_SPACE]
    : DEFAULT_ACESTEP_SPACES;
  const baseOrder =
    eng === "diffrhythm"
      ? [DIFFRHYTHM_SPACE, ...coverAwareOrder]
      : eng === "acestep-v1"
        ? [TERTIARY_ACESTEP_V1_SPACE, PRIMARY_ACESTEP_V15_SPACE, SECONDARY_KIKU_SPACE]
        : [...configured, ...coverAwareOrder];
  const deduped: string[] = [];
  for (const sp of baseOrder) {
    if (sp && !DEAD_SPACES.has(sp.toLowerCase()) && !deduped.includes(sp)) {
      deduped.push(sp);
    }
  }
  return deduped;
}

function resolveSpaceVocalLanguage(raw: string): { code: string; label: string } {
  const clean = String(raw || "hi").trim().toLowerCase();
  if (clean === "sa" || clean.includes("sanskrit")) return { code: "sa", label: "Sanskrit" };
  if (clean === "en" || clean.includes("english")) return { code: "en", label: "English" };
  if (clean === "pa" || clean.includes("punjabi")) return { code: "pa", label: "Punjabi" };
  if (clean === "bn" || clean.includes("bengali")) return { code: "bn", label: "Bengali" };
  if (clean === "ta" || clean.includes("tamil")) return { code: "ta", label: "Tamil" };
  if (clean === "te" || clean.includes("telugu")) return { code: "te", label: "Telugu" };
  return { code: "hi", label: "Hindi" };
}

function countIndicSyllables(text: string): number {
  const devanagariVowels = text.match(/[\u0904-\u0914\u093e-\u094c\u0962-\u0963]/g)?.length || 0;
  const devanagariConsonants = text.match(/[\u0915-\u0939\u0958-\u095f]/g)?.length || 0;
  if (devanagariConsonants > 0 || devanagariVowels > 0) {
    // Inherent 'a' vowel makes each non-halant consonant behave roughly as one syllable
    const halants = text.match(/\u094d/g)?.length || 0;
    return Math.max(1, devanagariConsonants + Math.floor(devanagariVowels * 0.35) - halants);
  }
  return Math.max(1, text.split(/\s+/).filter(Boolean).length);
}

function wrapRhythmicMeterLines(line: string): string[] {
  const clean = line.trim();
  if (!clean) return [];
  if (countIndicSyllables(clean) <= 12) return [clean];

  // Prefer natural caesuras first, then word boundaries capped at ~8-12 syllables
  const rawClauses = clean
    .split(/(?<=[,;।॥|])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const out: string[] = [];
  for (const clause of rawClauses) {
    if (countIndicSyllables(clause) <= 12) {
      out.push(clause);
      continue;
    }
    const words = clause.split(/\s+/).filter(Boolean);
    let bucket: string[] = [];
    let bucketSyllables = 0;
    for (const word of words) {
      const ws = countIndicSyllables(word);
      if (bucket.length > 0 && bucketSyllables + ws > 11) {
        out.push(bucket.join(" "));
        bucket = [word];
        bucketSyllables = ws;
      } else {
        bucket.push(word);
        bucketSyllables += ws;
      }
    }
    if (bucket.length > 0) out.push(bucket.join(" "));
  }
  return out;
}

function normalizeSectionHeader(line: string, vocalDirection?: string): string | null {
  const trimmed = line.trim();
  const bracketMatch = trimmed.match(/^\[([^\]]+)\]$/);
  if (!bracketMatch) return null;
  const tag = bracketMatch[1].trim().toLowerCase();

  if (/^(mukhda|sthayi|sthāyī|pallavi|chorus|refrain)\b/.test(tag)) return "[chorus]";
  if (/^(antara|chaupai|doha|soratha|stotra|shloka|sloka|mantra|charanam|stanza|verse)\b/.test(tag)) {
    if (vocalDirection?.toLowerCase() === "duet") return "[verse]";
    return "[verse]";
  }
  if (/^(alap|alaap|intro|prelude|invocation)\b/.test(tag)) return "[intro]";
  if (/^(bridge|interlude)\b/.test(tag)) return "[bridge]";
  if (/^(outro|samapan|aarti_end|end)\b/.test(tag)) return "[outro]";
  if (tag === "instrumental") return "[inst]";
  return `[${tag}]`;
}

const DEVANAGARI_CONSONANTS: Record<string, string> = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "ng",
  च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "ny",
  ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n",
  त: "t", थ: "th", द: "d", ध: "dh", न: "n",
  प: "p", फ: "ph", ब: "b", भ: "bh", म: "m",
  य: "y", र: "r", ल: "l", व: "v", श: "sh", ष: "sh", स: "s", ह: "h",
  क़: "q", ख़: "kh", ग़: "gh", ज़: "z", ड़: "r", ढ़: "rh", फ़: "f",
};

const DEVANAGARI_VOWELS: Record<string, string> = {
  अ: "a", आ: "aa", इ: "i", ई: "ee", उ: "u", ऊ: "oo",
  ऋ: "ri", ए: "e", ऐ: "ai", ओ: "o", औ: "au", ॐ: "om",
};

const DEVANAGARI_MATRAS: Record<string, string> = {
  "\u093e": "aa", // ा
  "\u093f": "i",  // ि
  "\u0940": "ee", // ी
  "\u0941": "u",  // ु
  "\u0942": "oo", // ू
  "\u0943": "ri", // ृ
  "\u0947": "e",  // े
  "\u0948": "ai", // ै
  "\u094b": "o",  // ो
  "\u094c": "au", // ौ
  "\u0945": "e",  // ॅ
  "\u0949": "o",  // ॉ
};

const COMMON_PHONETIC_WORDS: Record<string, string> = {
  में: "mein",
  मैं: "main",
  हैं: "hain",
  है: "hai",
  नहीं: "naheen",
  ओम: "om",
  ॐ: "om",
  आँगन: "aangan",
  जाएँ: "jaayein",
  झुकाएँ: "jhukaayein",
  बरसाएँ: "barsaayein",
};

function resolveAnusvaraRoman(nextConsonant: string | undefined): string {
  if (!nextConsonant) return "m";
  if ("पफबभम".includes(nextConsonant)) return "m";
  return "n";
}

function transliterateDevanagariWord(word: string, languageCode = "hi"): string {
  if (!/[\u0900-\u097f]/.test(word)) return word;
  const direct = COMMON_PHONETIC_WORDS[word];
  if (direct) return direct;

  const chars = Array.from(word);
  let out = "";
  let i = 0;
  let syllableCount = 0;

  while (i < chars.length) {
    const ch = chars[i];
    const next = chars[i + 1];

    // Nukta composition (e.g. ड़, ज़, फ़)
    let consKey = ch;
    let step = 1;
    if (next === "\u093c" && DEVANAGARI_CONSONANTS[ch + next]) {
      consKey = ch + next;
      step = 2;
    }

    if (DEVANAGARI_VOWELS[ch]) {
      let v = DEVANAGARI_VOWELS[ch];
      i += 1;
      if (chars[i] === "\u0902" || chars[i] === "\u0901") {
        const afterNasal = chars[i + 1];
        v += !afterNasal ? (languageCode === "sa" ? "m" : "n") : resolveAnusvaraRoman(afterNasal);
        i += 1;
      }
      out += v;
      syllableCount += 1;
      continue;
    }

    const cons = DEVANAGARI_CONSONANTS[consKey];
    if (cons) {
      i += step;
      const afterCons = chars[i];

      if (afterCons === "\u094d") {
        // Virama / halant: suppress vowel
        out += cons;
        i += 1;
        continue;
      }

      if (afterCons && DEVANAGARI_MATRAS[afterCons]) {
        let v = DEVANAGARI_MATRAS[afterCons];
        i += 1;
        if (chars[i] === "\u0902" || chars[i] === "\u0901") {
          const afterNasal = chars[i + 1];
          v += resolveAnusvaraRoman(afterNasal);
          i += 1;
        }
        out += cons + v;
        syllableCount += 1;
        continue;
      }

      // Inherent 'a' (schwa) handling
      const hasNasal = afterCons === "\u0902" || afterCons === "\u0901";
      let nasalSuffix = "";
      if (hasNasal) {
        nasalSuffix = resolveAnusvaraRoman(chars[i + 1]);
        i += 1;
      }

      const remainingNext = chars[i];
      const nextAfterNext = chars[i + 1];
      const isWordEnd = remainingNext === undefined;
      const precededByHalant = i >= step + 1 && chars[i - step - (hasNasal ? 2 : 1)] === "\u094d";

      let keepSchwa = true;
      if (hasNasal) {
        keepSchwa = true;
      } else if (isWordEnd) {
        // Keep trailing schwa in Sanskrit or after consonant conjuncts (e.g. nitya, satya), drop on Hindi bare endings (e.g. man, bhav, paar)
        keepSchwa = precededByHalant || languageCode === "sa";
      } else if (
        syllableCount > 0 &&
        DEVANAGARI_CONSONANTS[remainingNext] &&
        nextAfterNext &&
        Boolean(DEVANAGARI_MATRAS[nextAfterNext]) &&
        chars[i + 2] !== "\u094d"
      ) {
        // Medial schwa syncope before CV syllable with full matra (e.g. karte, barsaayein), preserving C before final bare C (e.g. saagar, mandir)
        keepSchwa = false;
      }

      out += cons + (keepSchwa ? "a" : "") + nasalSuffix;
      syllableCount += 1;
      continue;
    }

    if (ch === "\u0902" || ch === "\u0901") {
      out += resolveAnusvaraRoman(chars[i + 1]);
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

export function transliterateDevanagariToPhoneticRoman(lyrics: string, languageCode = "hi"): string {
  return String(lyrics || "")
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || /^\[[^\]]+\]$/.test(trimmed)) return trimmed;
      const romanLine = trimmed
        .split(/(\s+|[,;:.!?()-]+)/)
        .map((token) => transliterateDevanagariWord(token, languageCode))
        .join("");
      return romanLine.replace(/^[a-z]/, (c) => c.toUpperCase());
    })
    .join("\n");
}

export function prepareDevotionalLyrics(
  rawLyrics: string,
  vocalDirection?: string,
  opts?: { transliterateRoman?: boolean; languageCode?: string },
): string {
  const lines = String(rawLyrics || "").replace(/\r\n/g, "\n").split("\n");
  const normalizedLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (normalizedLines.length > 0 && normalizedLines[normalizedLines.length - 1] !== "") {
        normalizedLines.push("");
      }
      continue;
    }

    const mappedHeader = normalizeSectionHeader(trimmed, vocalDirection);
    if (mappedHeader) {
      normalizedLines.push(mappedHeader);
      continue;
    }

    // Sanskrit & Hindi devotional vocal phonetic expansion
    let spoken = trimmed
      .replace(/॥+/g, " ")
      .replace(/[।|]+/g, ", ")
      // Visarga expansion before spaces, punctuation, or line end so singers sustain the breath cleanly
      .replace(/\u093f\u0903(?=$|[\s,;:.!?])/g, "\u093f\u0939\u093f")
      .replace(/\u0940\u0903(?=$|[\s,;:.!?])/g, "\u0940\u0939\u093f")
      .replace(/\u0941\u0903(?=$|[\s,;:.!?])/g, "\u0941\u0939\u0941")
      .replace(/\u0942\u0903(?=$|[\s,;:.!?])/g, "\u0942\u0939\u0941")
      .replace(/\u0947\u0903(?=$|[\s,;:.!?])/g, "\u0947\u0939\u0947")
      .replace(/\u0948\u0903(?=$|[\s,;:.!?])/g, "\u0948\u0939\u0947")
      .replace(/\u094b\u0903(?=$|[\s,;:.!?])/g, "\u094b\u0939\u094b")
      .replace(/\u094c\u0903(?=$|[\s,;:.!?])/g, "\u094c\u0939\u094b")
      .replace(/\u093e\u0903(?=$|[\s,;:.!?])/g, "\u093e\u0939")
      .replace(/अः/g, "अह")
      .replace(/\u0903/g, "\u0939")
      // Ligature / vowel clarity
      .replace(/ऋ/g, "रि")
      .replace(/ज्ञ/g, "ग्य")
      .replace(/क्ष/g, "क्श")
      .replace(/ऽ/g, "अ")
      .replace(/\s*,\s*$/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();

    if (!spoken) continue;
    normalizedLines.push(...wrapRhythmicMeterLines(spoken));
  }

  let result = normalizedLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!/^\[(chorus|verse|intro|bridge|outro|inst)/i.test(result)) {
    result = `[chorus]\n${result}`;
  }
  if (!/\[outro\]\s*$/i.test(result)) {
    result = `${result}\n[outro]\n`;
  } else if (!result.endsWith("\n")) {
    result = `${result}\n`;
  }
  if (opts?.transliterateRoman) {
    result = transliterateDevanagariToPhoneticRoman(result, opts.languageCode || "hi");
    if (!result.endsWith("\n")) result = `${result}\n`;
  }
  return result;
}

function formatDiffRhythmLrc(preparedLyrics: string): string {
  let out = preparedLyrics.trim();
  if (!/^\[start\]/i.test(out)) out = `[start]\n${out}`;
  if (!/\[outro\]\s*$/i.test(out)) out = `${out}\n[outro]`;
  return out;
}

function builtinPresetDescriptor(refSpec?: string): string {
  const spec = (refSpec || "").trim().toLowerCase();
  if (spec === "preset:male") {
    return "deep resonant Hindustani male classical devotional singer, rich warm baritone, traditional temple bhajan singing";
  }
  if (spec === "preset:female") {
    return "melodious soulful Indian female classical devotional vocalist, crystal clear high-register sur, temple bhajan singing";
  }
  if (spec === "preset:duet") {
    return "authentic Indian devotional kirtan duet with alternating warm male and sweet female classical vocals in call-and-response harmony";
  }
  return "";
}

function composeDevotionalStylePrompt(opts: {
  caption: string;
  vocalStyle?: string;
  musicStyle?: string;
  languageLabel: string;
  vocalDirection?: string;
  refSpec?: string;
}): string {
  const presetTag = builtinPresetDescriptor(opts.refSpec);
  const parts = [
    HINDI_CLASSICAL_SINGING_TAGS,
    presetTag,
    opts.caption.trim(),
    opts.musicStyle ? `${opts.musicStyle.trim()}` : "",
    opts.vocalStyle && opts.vocalStyle !== "Instrumental only" ? `${opts.vocalStyle.trim()} singing vocals` : opts.vocalStyle || "",
    opts.vocalDirection ? `${opts.vocalDirection.trim()}` : "",
    `${opts.languageLabel} devotional song`,
  ];
  return parts.filter(Boolean).join(", ");
}

function resolveDurationSeconds(raw: unknown, lyrics: string): number {
  if (raw !== undefined && raw !== null && String(raw).trim().toLowerCase() !== "auto" && String(raw).trim() !== "") {
    const n = Number(raw);
    if (!Number.isNaN(n) && n >= 10 && n <= 600) return Math.round(n);
  }
  const lines = lyrics.split(/\r?\n/).filter((l) => l.trim() && !/^\[.*\]$/.test(l.trim())).length;
  return Math.max(30, Math.min(180, lines * 7));
}

function splitLyricsIntoChunks(preparedLyrics: string, totalDurationSec: number): Array<{ lyrics: string; duration_seconds: number }> {
  if (totalDurationSec <= CHUNK_MAX_SECONDS) {
    return [{ lyrics: preparedLyrics, duration_seconds: totalDurationSec }];
  }

  const chunkCount = Math.max(2, Math.ceil(totalDurationSec / 150));
  const perChunkDuration = Math.max(30, Math.min(CHUNK_MAX_SECONDS, Math.round(totalDurationSec / chunkCount)));

  // Split into stanzas preserving section headers
  const stanzas: string[] = [];
  let current: string[] = [];
  for (const line of preparedLyrics.split("\n")) {
    const trimmed = line.trim();
    if (/^\[(chorus|verse|intro|bridge|outro|inst)\]$/i.test(trimmed) && current.some((l) => !/^\[/.test(l))) {
      stanzas.push(current.join("\n").trim());
      current = [trimmed];
    } else if (!trimmed && current.some((l) => !/^\[/.test(l))) {
      stanzas.push(current.join("\n").trim());
      current = [];
    } else if (trimmed) {
      current.push(trimmed);
    }
  }
  if (current.length > 0) stanzas.push(current.join("\n").trim());

  const cleanStanzas = stanzas.filter(Boolean);
  if (!cleanStanzas.length) {
    return Array.from({ length: chunkCount }, () => ({
      lyrics: preparedLyrics,
      duration_seconds: perChunkDuration,
    }));
  }

  const chunks: Array<{ lyrics: string; duration_seconds: number }> = [];
  if (cleanStanzas.length >= chunkCount) {
    const baseSize = Math.floor(cleanStanzas.length / chunkCount);
    const extra = cleanStanzas.length % chunkCount;
    let cursor = 0;
    for (let i = 0; i < chunkCount; i += 1) {
      const take = baseSize + (i < extra ? 1 : 0);
      const slice = cleanStanzas.slice(cursor, cursor + take);
      cursor += take;
      chunks.push({
        lyrics: slice.join("\n\n"),
        duration_seconds: perChunkDuration,
      });
    }
  } else {
    // Repeat chorus/verse progression when long duration is chosen with shorter lyrics
    for (let i = 0; i < chunkCount; i += 1) {
      const st = cleanStanzas[i % cleanStanzas.length];
      chunks.push({
        lyrics: i > 0 && !/^\[/.test(st) ? `[verse]\n${st}` : st,
        duration_seconds: perChunkDuration,
      });
    }
  }
  return chunks;
}

function extensionFromMime(mimeType: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes("wav")) return "wav";
  if (m.includes("flac")) return "flac";
  if (m.includes("ogg")) return "ogg";
  if (m.includes("mp4") || m.includes("m4a")) return "m4a";
  return "mp3";
}

async function resolveReferenceAudioBytes(
  env: Env,
  refSpec?: string,
): Promise<ResolvedRefAudio | null> {
  const spec = (refSpec || "").trim();
  if (!spec || spec === "none" || spec === "preset:male" || spec === "preset:female" || spec === "preset:duet") {
    return null;
  }

  if (spec.startsWith("saved_")) {
    const existing = await kvGetJson<SavedSongPreset[]>(env.STUDIO_KV, KV_SONG_PRESETS, []);
    const found = existing.find((p) => p.id === spec);
    if (!found || !found.audio_b64) return null;
    const mimeType = found.mime_type || "audio/mpeg";
    return {
      bytes: base64ToUint8Array(found.audio_b64),
      mimeType,
      fileName: `singer_${found.id}.${extensionFromMime(mimeType)}`,
    };
  }

  if (spec.startsWith(KV_SONG_UPLOAD_REF_PREFIX)) {
    const stored = await kvGetJson<{ mime_type: string; audio_b64: string } | null>(env.STUDIO_KV, spec, null);
    if (!stored?.audio_b64) return null;
    const mimeType = stored.mime_type || "audio/mpeg";
    return {
      bytes: base64ToUint8Array(stored.audio_b64),
      mimeType,
      fileName: `uploaded_ref.${extensionFromMime(mimeType)}`,
    };
  }

  if (spec.startsWith("data:audio/") && spec.includes(";base64,")) {
    const mimeType = spec.slice(5, spec.indexOf(";base64,")) || "audio/mpeg";
    const b64 = spec.split(",", 2)[1] || "";
    if (!b64) return null;
    return {
      bytes: base64ToUint8Array(b64),
      mimeType,
      fileName: `ref_audio.${extensionFromMime(mimeType)}`,
    };
  }

  if (spec.startsWith("http://") || spec.startsWith("https://")) {
    const resp = await fetch(spec);
    if (!resp.ok) return null;
    const mimeType = resp.headers.get("content-type") || "audio/mpeg";
    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (!bytes.byteLength) return null;
    return {
      bytes,
      mimeType,
      fileName: `ref_url.${extensionFromMime(mimeType)}`,
    };
  }

  return null;
}

async function fetchRemoteAudioBytes(
  env: Env,
  remoteUrl: string,
  tokenIndex?: number,
): Promise<ResolvedRefAudio> {
  const hfTokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
  const hfToken = tokenIndex !== undefined && tokenIndex >= 0 ? hfTokens[tokenIndex] : hfTokens[0];
  const resp = await fetch(remoteUrl, {
    headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {},
  });
  if (!resp.ok) {
    throw new HttpError(502, `Could not download chunk audio (HTTP ${resp.status}).`);
  }
  const mimeType = resp.headers.get("content-type") || "audio/mpeg";
  const bytes = new Uint8Array(await resp.arrayBuffer());
  if (!bytes.byteLength) {
    throw new HttpError(502, "Downloaded chunk audio is empty.");
  }
  return {
    bytes,
    mimeType,
    fileName: `chunk_continuity.${extensionFromMime(mimeType)}`,
  };
}

function buildGradioFileData(
  baseUrl: string,
  uploadedPath: string,
  mimeType: string,
  origName: string,
): GradioFileData {
  return {
    path: uploadedPath,
    url: `${baseUrl}/gradio_api/file=${uploadedPath}`,
    mime_type: mimeType,
    orig_name: origName,
    is_stream: false,
    meta: { _type: "gradio.FileData" },
  };
}

function buildSpacePayload(opts: {
  spaceId: string;
  stylePrompt: string;
  lyrics: string;
  durationSeconds: number;
  languageCode: string;
  model: string;
  audioFormat: string;
  seed: number;
  refFileData: GradioFileData | null;
}): { apiName: string; data: unknown[] } {
  const sp = opts.spaceId.toLowerCase();

  // Primary: kansasfan/ACE-Step-v1.5 (/generation_wrapper, 49 positional params)
  if (sp.includes("kansasfan/ace-step-v1.5")) {
    const hasRef = Boolean(opts.refFileData);
    const v15Model = opts.model === "acestep-v15-turbo" ? "acestep-v15-turbo" : "acestep-v15-xl-turbo";
    const fmt = opts.audioFormat === "flac" ? "flac" : "mp3";
    // kansasfan hosts turbo weights with DiT Inference Steps slider bounded to [1, 20]
    const steps = 18;
    const data: unknown[] = [
      v15Model, // [0] selected_model
      hasRef ? "cover" : "custom", // [1] generation_mode
      null, // [2] simple_query_input
      opts.languageCode, // [3] simple_vocal_language
      opts.stylePrompt, // [4] Prompt
      opts.lyrics, // [5] Lyrics
      null, // [6] parameter_112
      "", // [7] Key Signature
      "", // [8] Time Signature
      opts.languageCode, // [9] Vocal Language ('hi' | 'sa' | 'en')
      steps, // [10] DiT Inference Steps
      5.5, // [11] Guidance Scale
      false, // [12] Random Seed
      String(opts.seed), // [13] Seed
      opts.refFileData, // [14] Reference Audio (optional)
      opts.durationSeconds, // [15] Audio Duration
      1, // [16] Batch Size
      opts.refFileData, // [17] Source Audio (for cover mode)
      null, // [18] Audio Codes
      null, // [19] Repaint start
      null, // [20] Repaint end
      "Fill the audio semantic mask based on the given conditions:", // [21] Instruction
      1.0, // [22] parameter_137
      hasRef ? "cover" : "text2music", // [23] Task type
      false, // [24] parameter_157
      0.0, // [25] parameter_158
      1.0, // [26] parameter_159
      3.0, // [27] Shift
      "ode", // [28] Inference Method
      "", // [29] Custom Timesteps
      fmt, // [30] Audio Format ('mp3' | 'flac')
      0.85, // [31] LM Temperature
      true, // [32] Thinking
      2.0, // [33] LM CFG Scale
      0, // [34] LM Top-K
      0.9, // [35] LM Top-P
      "NO USER INPUT", // [36] LM Negative Prompt
      true, // [37] parameter_160
      true, // [38] parameter_161
      true, // [39] parameter_162
      false, // [40] parameter_163
      true, // [41] parameter_164
      false, // [42] Get Scores
      false, // [43] Get LRC
      hasRef ? 0.55 : 0.5, // [44] param_45 audio_cover_strength
      null, // [45] parameter_165
      null, // [46] parameter_154
      [], // [47] parameter_155
      false, // [48] parameter_167
    ];
    return { apiName: "generation_wrapper", data };
  }

  // Secondary: Reubencf/Kiku-ACE-Step-15 (/song, 5 positional params)
  if (sp.includes("kiku-ace-step-15")) {
    return {
      apiName: "song",
      data: [
        opts.stylePrompt,
        opts.lyrics,
        opts.durationSeconds,
        opts.seed,
        JSON.stringify({
          vocal_language: opts.languageCode,
          guidance_scale: 5.5,
          infer_step: 36,
          seed: opts.seed,
        }),
      ],
    };
  }

  // Optional / DiffRhythm 2: ASLP-lab/DiffRhythm2 (/infer_music, 9 positional params)
  if (sp.includes("diffrhythm2")) {
    const fileType = opts.audioFormat === "wav" ? "wav" : "mp3";
    return {
      apiName: "infer_music",
      data: [
        formatDiffRhythmLrc(opts.lyrics),
        opts.refFileData,
        opts.stylePrompt,
        opts.seed,
        false,
        16,
        1.3,
        fileType,
        "euler",
      ],
    };
  }

  // Primary / Hindustani Classical Singing + Cover: Sukhjitraja/ACE-Step (/__call__, 22 positional params)
  // Always convert Devanagari to clear Phonetic Roman syllables for authentic Hindi/Sanskrit diction
  const phoneticLyrics = transliterateDevanagariToPhoneticRoman(opts.lyrics, opts.languageCode);
  const romanLyricsWithOutro = phoneticLyrics.endsWith("\n") ? phoneticLyrics : `${phoneticLyrics}\n`;
  const hasRef = Boolean(opts.refFileData);
  return {
    apiName: "__call__",
    data: [
      opts.durationSeconds, // [0] audio_duration
      opts.stylePrompt, // [1] prompt
      romanLyricsWithOutro, // [2] lyrics
      32, // [3] infer_step (32-45 range)
      5.5, // [4] guidance_scale
      "euler", // [5] scheduler_type
      "apg", // [6] cfg_type
      10.0, // [7] omega_scale
      String(opts.seed), // [8] manual_seeds
      0.5, // [9] guidance_interval
      0.0, // [10] guidance_interval_decay
      3.0, // [11] min_guidance_scale
      true, // [12] use_erg_tag
      false, // [13] use_erg_lyric
      true, // [14] use_erg_diffusion
      "", // [15] oss_steps
      0.0, // [16] guidance_scale_text
      0.0, // [17] guidance_scale_lyric
      hasRef, // [18] audio2audio_enable
      hasRef ? 0.55 : 0.5, // [19] ref_audio_strength
      opts.refFileData, // [20] ref_audio_input
      "none", // [21] lora_name_or_path
    ],
  };
}

function extractSongAudioFromOutput(baseUrl: string, spaceId: string, out: unknown[]): string {
  const sp = spaceId.toLowerCase();
  // Kiku returns [statusText, AudioObject]
  if (sp.includes("kiku-ace-step-15")) {
    const url = extractGradioFileUrl(baseUrl, out?.[1]);
    if (url) return url;
    if (typeof out?.[0] === "string" && out[0].toLowerCase().includes("error")) {
      throw new HfCallError(out[0], 502, isQuotaOrRateLimitError(502, out[0]));
    }
  }
  const url = extractGradioFileUrl(baseUrl, out?.[0]);
  if (url) return url;
  // Check status message fields (index 10 on kansasfan/ACE-Step-v1.5)
  if (sp.includes("kansasfan/ace-step-v1.5") && typeof out?.[10] === "string" && out[10]) {
    throw new HfCallError(out[10].slice(0, 220), 502, isQuotaOrRateLimitError(502, out[10]));
  }
  return "";
}

async function submitChunkToCandidateSpaces(opts: {
  env: Env;
  job: SongJobRecord;
  chunk: SongChunkState;
  startCandidateIdx: number;
  refAudio: ResolvedRefAudio | null;
}): Promise<boolean> {
  let lastErr = "";
  for (let idx = opts.startCandidateIdx; idx < opts.job.candidate_spaces.length; idx += 1) {
    const cand = opts.job.candidate_spaces[idx];
    const sUrl = spaceUrl(cand);
    try {
      const { result, tokenIndex } = await callWithHfTokenRotation(
        opts.env,
        async (token) => {
          let refFileData: GradioFileData | null = null;
          if (opts.refAudio) {
            const uploadedPath = await uploadBytesToGradio(
              sUrl,
              opts.refAudio.bytes,
              opts.refAudio.mimeType,
              opts.refAudio.fileName,
              token,
            );
            refFileData = buildGradioFileData(sUrl, uploadedPath, opts.refAudio.mimeType, opts.refAudio.fileName);
          }
          const built = buildSpacePayload({
            spaceId: cand,
            stylePrompt: opts.job.style_prompt,
            lyrics: opts.chunk.lyrics,
            durationSeconds: opts.chunk.duration_seconds,
            languageCode: opts.job.language,
            model: opts.job.model,
            audioFormat: opts.job.audio_format,
            seed: opts.job.seed,
            refFileData,
          });
          const eventId = await submitGradioCall(sUrl, built.apiName, built.data, token);
          return { eventId, apiName: built.apiName };
        },
        true,
      );

      opts.chunk.status = "running";
      opts.chunk.candidate_index = idx;
      opts.chunk.space_id = cand;
      opts.chunk.token_index = tokenIndex;
      opts.chunk.gradio_api_name = result.apiName;
      opts.chunk.gradio_event_id = result.eventId;
      opts.chunk.error = undefined;

      opts.job.space_id = cand;
      opts.job.token_index = tokenIndex;
      opts.job.gradio_api_name = result.apiName;
      opts.job.gradio_event_id = result.eventId;
      opts.job.status = "running";
      opts.job.updated_at = Date.now();
      opts.job.progress_message =
        opts.job.total_parts > 1
          ? `Singing part ${opts.chunk.part} of ${opts.job.total_parts} via ${cand}…`
          : `Generating devotional singing via ${cand}…`;
      return true;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  opts.chunk.status = "failed";
  opts.chunk.error = lastErr || "All configured Hugging Face song Spaces are busy or resting.";
  opts.job.status = "failed";
  opts.job.error = opts.chunk.error;
  opts.job.updated_at = Date.now();
  return false;
}

async function saveFinishedSongToDrive(env: Env, job: SongJobRecord): Promise<void> {
  try {
    if (!(await isDriveConnected(env))) return;
    const finished = job.chunks.filter((c) => Boolean(c.remote_audio_url));
    if (!finished.length) return;
    const audioParts = await Promise.all(
      finished.map((c) => fetchRemoteAudioBytes(env, c.remote_audio_url!, c.token_index)),
    );
    const stitched = stitchAudioChunks(audioParts);
    await uploadBytesToDrive(env, {
      bytes: stitched.bytes,
      fileName: timestampedMediaFilename(
        "SanatanSong",
        job.job_id.slice(0, 16),
        extensionFromMime(stitched.mimeType),
        "bhajan",
      ),
      mimeType: stitched.mimeType,
      sourceStudio: "songs",
      assetType: "audio",
      metadata: {
        engine: job.engine,
        model: job.model,
        duration_seconds: job.duration_seconds,
        total_parts: job.total_parts,
      },
    });
  } catch {
    // ignore non-critical Drive auto-save error
  }
}

async function driveSongJob(env: Env, ctx: ExecutionContext, jobId: string): Promise<void> {
  const job = await kvGetJson<SongJobRecord | null>(env.STUDIO_KV, `songjob:${jobId}`, null);
  if (!job || (job.status !== "running" && job.status !== "queued")) return;

  const hfTokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);

  // Allow fast internal failover iterations (e.g. instant Space error) within one waitUntil cycle
  for (let hop = 0; hop < 4; hop += 1) {
    const activeIdx = Math.max(0, (job.current_part || 1) - 1);
    const activeChunk = job.chunks?.[activeIdx];
    if (!activeChunk?.space_id || !activeChunk.gradio_event_id) break;

    const hfToken =
      activeChunk.token_index !== undefined && activeChunk.token_index >= 0
        ? hfTokens[activeChunk.token_index]
        : hfTokens[0];
    const sUrl = spaceUrl(activeChunk.space_id);

    try {
      job.updated_at = Date.now();
      await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, SONG_JOB_TTL_SECONDS);

      const out = await waitGradioCallResult(
        sUrl,
        activeChunk.gradio_api_name || "generation_wrapper",
        activeChunk.gradio_event_id,
        hfToken,
        CHUNK_POLL_TIMEOUT_MS,
      );
      const remoteAudio = extractSongAudioFromOutput(sUrl, activeChunk.space_id, out);
      if (!remoteAudio) {
        throw new HfCallError("Gradio Space returned no audio output.", 502, false);
      }

      activeChunk.status = "succeeded";
      activeChunk.remote_audio_url = remoteAudio;

      if (activeIdx + 1 < job.chunks.length) {
        const continuityRef = await fetchRemoteAudioBytes(env, remoteAudio, activeChunk.token_index);
        const nextChunk = job.chunks[activeIdx + 1];
        job.current_part = nextChunk.part;
        const okNext = await submitChunkToCandidateSpaces({
          env,
          job,
          chunk: nextChunk,
          startCandidateIdx: 0,
          refAudio: continuityRef,
        });
        await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, SONG_JOB_TTL_SECONDS);
        if (okNext) {
          ctx.waitUntil(driveSongJob(env, ctx, jobId));
        }
        return;
      }

      job.status = "succeeded";
      job.remote_audio_url = remoteAudio;
      job.audio_url = `/api/songs/audio?job_id=${encodeURIComponent(jobId)}`;
      job.updated_at = Date.now();
      job.progress_message =
        job.total_parts > 1 ? `Completed all ${job.total_parts} continuous parts.` : "Devotional song ready.";
      if (!job.drive_autosaved) {
        job.drive_autosaved = true;
        ctx.waitUntil(saveFinishedSongToDrive(env, job));
      }
      await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, SONG_JOB_TTL_SECONDS);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isQuota = (err instanceof HfCallError && err.quota) || isQuotaOrRateLimitError(0, msg);
      if (hfToken && isQuota) {
        await recordHfTokenFailure(env, hfToken, msg, true);
      }
      const nextCandIdx = (activeChunk.candidate_index || 0) + 1;
      let refAudio: ResolvedRefAudio | null = null;
      if (activeIdx > 0 && job.chunks[activeIdx - 1]?.remote_audio_url) {
        refAudio = await fetchRemoteAudioBytes(
          env,
          job.chunks[activeIdx - 1].remote_audio_url!,
          job.chunks[activeIdx - 1].token_index,
        ).catch(() => null);
      } else {
        refAudio = await resolveReferenceAudioBytes(env, job.ref_audio_spec);
      }
      const switched = await submitChunkToCandidateSpaces({
        env,
        job,
        chunk: activeChunk,
        startCandidateIdx: nextCandIdx,
        refAudio,
      });
      await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, SONG_JOB_TTL_SECONDS);
      if (!switched) return;
      // Continue loop to wait on newly submitted fallback Space
    }
  }
}

function stripMp3Tags(bytes: Uint8Array): Uint8Array {
  let start = 0;
  let end = bytes.length;
  // Strip ID3v2 header
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const tagSize =
      ((bytes[6] & 0x7f) << 21) |
      ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) |
      (bytes[9] & 0x7f);
    start = Math.min(bytes.length, 10 + tagSize);
  }
  // Strip trailing ID3v1 tag (128 bytes starting with "TAG")
  if (end - start >= 128 && bytes[end - 128] === 0x54 && bytes[end - 127] === 0x41 && bytes[end - 126] === 0x47) {
    end -= 128;
  }
  return bytes.subarray(start, end);
}

function stitchAudioChunks(parts: Array<{ bytes: Uint8Array; mimeType: string }>): { bytes: Uint8Array; mimeType: string } {
  if (parts.length === 1) return parts[0];

  const allWav = parts.every(
    (p) =>
      p.bytes.length > 44 &&
      p.bytes[0] === 0x52 &&
      p.bytes[1] === 0x49 &&
      p.bytes[2] === 0x46 &&
      p.bytes[3] === 0x46,
  );
  if (allWav) {
    const header = new Uint8Array(parts[0].bytes.subarray(0, 44));
    let totalPcmLen = 0;
    const pcmSlices = parts.map((p) => {
      const pcm = p.bytes.subarray(44);
      totalPcmLen += pcm.length;
      return pcm;
    });
    const out = new Uint8Array(44 + totalPcmLen);
    out.set(header, 0);
    const dv = new DataView(out.buffer);
    dv.setUint32(4, 36 + totalPcmLen, true);
    dv.setUint32(40, totalPcmLen, true);
    let offset = 44;
    for (const pcm of pcmSlices) {
      out.set(pcm, offset);
      offset += pcm.length;
    }
    return { bytes: out, mimeType: "audio/wav" };
  }

  // MP3 frame concatenation after stripping per-chunk ID3 tags
  const stripped = parts.map((p, idx) => (idx === 0 ? p.bytes : stripMp3Tags(p.bytes)));
  const totalLen = stripped.reduce((acc, arr) => acc + arr.length, 0);
  const combined = new Uint8Array(totalLen);
  let cursor = 0;
  for (const arr of stripped) {
    combined.set(arr, cursor);
    cursor += arr.length;
  }
  return { bytes: combined, mimeType: parts[0].mimeType || "audio/mpeg" };
}

function serializeSavedPresets(list: SavedSongPreset[]): Array<Record<string, unknown>> {
  return list.map((item) => ({
    id: item.id,
    name: item.name,
    category: item.category,
    created_at: item.created_at,
    builtin: false,
  }));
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
    const candidates = getCandidateSpaces(env, "acestep-v15");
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
    const saved = serializeSavedPresets(rawSaved);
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
    const publicPreset = { id: preset.id, name: preset.name, category: preset.category, created_at: preset.created_at, builtin: false };
    return jsonResponse(
      {
        preset: publicPreset,
        builtin: BUILTIN_VOICE_PRESETS,
        saved: serializeSavedPresets(existing),
        id: publicPreset.id,
        name: publicPreset.name,
        category: publicPreset.category,
        created_at: publicPreset.created_at,
      },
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
    return jsonResponse(
      { deleted: true, id: presetId, builtin: BUILTIN_VOICE_PRESETS, saved: serializeSavedPresets(next) },
      200,
      request,
      env,
    );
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
              models: ["acestep-v15-xl-turbo", "acestep-v15-turbo"],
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

    const candidates = getCandidateSpaces(env, "acestep-v15");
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
            models: ["acestep-v15-xl-turbo", "acestep-v15-turbo"],
            engines: [
              { id: "acestep-v15", label: `ACE-Step Melodic Bhajan (${cand})`, reachable: true, supports_vocals: true },
              { id: "acestep-v1", label: "ACE-Step v1 (Classical Singing + Cover)", reachable: true, supports_vocals: true },
              { id: "diffrhythm", label: "DiffRhythm 2 (Full-Arrangement Vocals)", reachable: true, supports_vocals: true },
            ],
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
        models: ["acestep-v15-xl-turbo"],
        engines: [
          { id: "acestep-v15", label: "ACE-Step 1.5 ZeroGPU", reachable: false, supports_vocals: true },
          { id: "acestep-v1", label: "ACE-Step v1 ZeroGPU", reachable: false, supports_vocals: true },
          { id: "diffrhythm", label: "DiffRhythm 2 ZeroGPU", reachable: false, supports_vocals: true },
        ],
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
    const rawLyrics = String(body.lyrics || "").trim();
    if (!caption || !rawLyrics) throw new HttpError(422, "caption and lyrics are required.");

    const durationSeconds = resolveDurationSeconds(body.duration_seconds, rawLyrics);
    const { code: languageCode, label: languageLabel } = resolveSpaceVocalLanguage(String(body.language || "hi"));
    const requestedFormat = String(body.audio_format || "mp3").trim().toLowerCase();
    const engine = String(body.engine || "acestep-v15").trim();
    const model = String(body.model || engine || "acestep-v15").trim();
    const vocalDirection = body.vocal_direction ? String(body.vocal_direction) : undefined;
    const refSpecRaw = body.ref_audio ? String(body.ref_audio).trim() : "";

    const normalizedLyrics = prepareDevotionalLyrics(rawLyrics, vocalDirection);
    const stylePrompt = composeDevotionalStylePrompt({
      caption,
      vocalStyle: body.vocal_style ? String(body.vocal_style) : undefined,
      musicStyle: body.music_style ? String(body.music_style) : undefined,
      languageLabel,
      vocalDirection,
      refSpec: refSpecRaw,
    });

    const parsedSeed = Number(body.seed);
    const seed = !Number.isNaN(parsedSeed) && parsedSeed > 0 ? Math.floor(parsedSeed) : Math.floor(Math.random() * 900_000_000) + 100_000;

    const { base, key } = acestepConfig(env);
    if (base) {
      const resp = await fetch(`${base}/release_task`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({
          prompt: stylePrompt,
          lyrics: normalizedLyrics,
          thinking: true,
          vocal_language: languageCode,
          audio_format: requestedFormat,
          audio_duration: durationSeconds,
          batch_size: 1,
          seed,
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

    const jobId = `hf-song-${crypto.randomUUID().replace(/-/g, "")}`;
    // Store inline uploaded data URIs separately in KV so job record stays compact
    let persistedRefSpec = refSpecRaw;
    if (refSpecRaw.startsWith("data:audio/") && refSpecRaw.includes(";base64,")) {
      const mimeType = refSpecRaw.slice(5, refSpecRaw.indexOf(";base64,")) || "audio/mpeg";
      const audioB64 = refSpecRaw.split(",", 2)[1] || "";
      const refKvKey = `${KV_SONG_UPLOAD_REF_PREFIX}${jobId}`;
      await kvPutJson(env.STUDIO_KV, refKvKey, { mime_type: mimeType, audio_b64: audioB64 }, SONG_JOB_TTL_SECONDS);
      persistedRefSpec = refKvKey;
    }

    const refAudio = await resolveReferenceAudioBytes(env, persistedRefSpec);
    const splitParts = splitLyricsIntoChunks(normalizedLyrics, durationSeconds);
    const effectiveFormat = splitParts.length > 1 ? "mp3" : requestedFormat;
    const candidateSpaces = getCandidateSpaces(env, engine, Boolean(refAudio) || splitParts.length > 1);
    const chunkStates: SongChunkState[] = splitParts.map((part, idx) => ({
      part: idx + 1,
      lyrics: part.lyrics,
      duration_seconds: part.duration_seconds,
      status: "pending",
      candidate_index: 0,
    }));

    const job: SongJobRecord = {
      job_id: jobId,
      status: "queued",
      provider: engine === "diffrhythm" ? "DiffRhythm 2 Hugging Face ZeroGPU" : "ACE-Step v1.5 Hugging Face ZeroGPU",
      engine,
      model,
      language: languageCode,
      audio_format: effectiveFormat,
      style_prompt: stylePrompt,
      normalized_lyrics: normalizedLyrics,
      seed,
      ref_audio_spec: persistedRefSpec,
      total_parts: chunkStates.length,
      current_part: 1,
      progress_message: "Submitting first devotional vocal part…",
      chunks: chunkStates,
      candidate_spaces: candidateSpaces,
      duration_seconds: durationSeconds,
      created_at: Date.now() / 1000,
      updated_at: Date.now(),
    };

    await submitChunkToCandidateSpaces({
      env,
      job,
      chunk: job.chunks[0],
      startCandidateIdx: 0,
      refAudio,
    });

    await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, SONG_JOB_TTL_SECONDS);
    if (job.status === "running") {
      ctx.waitUntil(driveSongJob(env, ctx, jobId));
    }
    return jsonResponse(
      {
        job_id: jobId,
        status: job.status,
        provider: job.provider,
        engine: job.engine,
        model: job.model,
        space_id: job.space_id,
        total_parts: job.total_parts,
        current_part: job.current_part,
        progress_message: job.progress_message,
        duration_seconds: durationSeconds,
        normalized_lyrics: normalizedLyrics,
        roman_lyrics: transliterateDevanagariToPhoneticRoman(normalizedLyrics, languageCode),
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

      const activeIdx = Math.max(0, (job.current_part || 1) - 1);
      const activeChunk = job.chunks?.[activeIdx];
      const lastTouch = job.updated_at || job.created_at * 1000;

      // Only fail over and re-drive if the background waitUntil worker went stale (>55s without updates)
      if ((job.status === "running" || job.status === "queued") && Date.now() - lastTouch > STALE_WORKER_THRESHOLD_MS && activeChunk) {
        const nextCandIdx = (activeChunk.candidate_index || 0) + 1;
        let refAudio: ResolvedRefAudio | null = null;
        if (activeIdx > 0 && job.chunks[activeIdx - 1]?.remote_audio_url) {
          refAudio = await fetchRemoteAudioBytes(
            env,
            job.chunks[activeIdx - 1].remote_audio_url!,
            job.chunks[activeIdx - 1].token_index,
          ).catch(() => null);
        } else {
          refAudio = await resolveReferenceAudioBytes(env, job.ref_audio_spec);
        }
        const ok = await submitChunkToCandidateSpaces({
          env,
          job,
          chunk: activeChunk,
          startCandidateIdx: nextCandIdx,
          refAudio,
        });
        await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, SONG_JOB_TTL_SECONDS);
        if (ok) ctx.waitUntil(driveSongJob(env, ctx, jobId));
      }

      if (job.status === "succeeded" && job.remote_audio_url && !job.drive_autosaved) {
        job.drive_autosaved = true;
        await kvPutJson(env.STUDIO_KV, `songjob:${jobId}`, job, SONG_JOB_TTL_SECONDS);
        ctx.waitUntil(saveFinishedSongToDrive(env, job));
      }

      return jsonResponse(
        {
          job_id: job.job_id,
          status: job.status,
          provider: job.provider,
          engine: job.engine,
          model: job.model,
          space_id: job.space_id,
          total_parts: job.total_parts,
          current_part: job.current_part,
          progress_message: job.progress_message,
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

      const finished = (job.chunks || []).filter((c) => Boolean(c.remote_audio_url));
      if (finished.length > 1) {
        const audioParts = await Promise.all(
          finished.map((c) => fetchRemoteAudioBytes(env, c.remote_audio_url!, c.token_index)),
        );
        const stitched = stitchAudioChunks(audioParts);
        return new Response(stitched.bytes, {
          status: 200,
          headers: {
            ...corsHeaders(request, env),
            "Content-Type": stitched.mimeType,
            "Content-Disposition": contentDispositionHeader(
              timestampedMediaFilename(
                "SanatanSong",
                jobId.slice(0, 16),
                extensionFromMime(stitched.mimeType),
                "bhajan",
              ),
              true,
            ),
            "Cache-Control": "no-store",
          },
        });
      }

      const singleChunk = finished[0];
      const hfTokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
      const tokenIdx = singleChunk?.token_index ?? job.token_index;
      const hfToken = tokenIdx !== undefined && tokenIdx >= 0 ? hfTokens[tokenIdx] : hfTokens[0];
      const remoteUrl = singleChunk?.remote_audio_url || job.remote_audio_url;
      const resp = await fetch(remoteUrl, { headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {} });
      if (!resp.ok) throw new HttpError(502, `Could not download song audio (HTTP ${resp.status}).`);
      const mime = resp.headers.get("content-type") || "audio/mpeg";
      return new Response(resp.body, {
        status: 200,
        headers: {
          ...corsHeaders(request, env),
          "Content-Type": mime,
          "Content-Disposition": contentDispositionHeader(
            timestampedMediaFilename("SanatanSong", jobId.slice(0, 16), extensionFromMime(mime), "bhajan"),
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
