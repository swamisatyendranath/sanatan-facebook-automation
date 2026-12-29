import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { SecureStorage } from "@aparajita/capacitor-secure-storage";

const TOKEN_KEY = "sanatan_voice_access_token";

async function readToken() {
  try {
    return Capacitor.isNativePlatform()
      ? (await SecureStorage.getItem(TOKEN_KEY)) || ""
      : localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

async function saveToken(token) {
  if (Capacitor.isNativePlatform()) await SecureStorage.setItem(TOKEN_KEY, token);
  else localStorage.setItem(TOKEN_KEY, token);
}

export async function getStudioAccessToken() {
  return readToken();
}

export async function setStudioAccessToken(token) {
  const cleaned = String(token || "").trim();
  if (!cleaned) {
    return clearStudioAccessToken();
  }
  await saveToken(cleaned);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("sanatan-token-updated", { detail: { token: cleaned } }));
  }
  return cleaned;
}

export async function clearStudioAccessToken() {
  try {
    if (Capacitor.isNativePlatform()) await SecureStorage.removeItem(TOKEN_KEY);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore storage removal failure.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("sanatan-token-updated", { detail: { token: "" } }));
  }
}

export async function studioFetch(input, options = {}) {
  const token = await readToken();
  const headers = new Headers(options.headers || {});
  if (token && !headers.has("X-Studio-Access-Token")) headers.set("X-Studio-Access-Token", token);
  const response = await fetch(input, { ...options, headers });
  if (response.status === 401 && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("sanatan-auth-required", { detail: { url: String(input) } }));
  }
  return response;
}

export async function fetchWithWakeRetry(
  input,
  options = {},
  { retries = 3, wakeDelayMs = 3500 } = {}
) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await studioFetch(input, options);
      if (response.status >= 502 && response.status <= 504 && attempt < retries) {
        const waitMs = Math.round(wakeDelayMs * (attempt + 1));
        await new Promise(resolve => window.setTimeout(resolve, waitMs));
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (err?.name === "AbortError" || attempt >= retries) throw err;
      const waitMs = Math.round(wakeDelayMs * (attempt + 1));
      await new Promise(resolve => window.setTimeout(resolve, waitMs));
    }
  }
  throw lastError || new Error("Studio backend is waking up; please try again.");
}

export function unicodeSafeSlug(value, fallback = "sanatan-media") {
  const cleaned = String(value || "")
    .normalize("NFC")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 64);
  return cleaned || fallback;
}

export function mediaFileStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}-${String(d.getMinutes()).padStart(2, "0")}-${String(d.getSeconds()).padStart(2, "0")}`;
}

export function buildDescriptiveFileName({ prefix = "Sanatan", title = "", fallback = "Media", ext = "bin" }) {
  const cleanPrefix = String(prefix || "Sanatan").replace(/[^\p{L}\p{N}_-]+/gu, "").slice(0, 32) || "Sanatan";
  const slug = title ? unicodeSafeSlug(title, fallback).slice(0, 44) : unicodeSafeSlug(fallback, "media");
  const cleanExt = String(ext || "bin").replace(/^\.+/, "").replace(/[^A-Za-z0-9]/g, "").toLowerCase() || "bin";
  return slug ? `${cleanPrefix}_${slug}_${mediaFileStamp()}.${cleanExt}` : `${cleanPrefix}_${mediaFileStamp()}.${cleanExt}`;
}

async function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      resolve(res.includes(",") ? res.split(",", 2)[1] : res);
    };
    reader.onerror = () => reject(new Error("Could not encode binary file for native export."));
    reader.readAsDataURL(blob);
  });
}

const STUDIO_API_BASE = String(import.meta.env.VITE_API_BASE_URL || "http://localhost:8000").replace(/\/$/, "");

async function dataUrlToBlob(dataUrl) {
  if (!dataUrl) return null;
  if (dataUrl.includes(";base64,")) {
    const [head, b64] = dataUrl.split(";base64,", 2);
    const mime = head.startsWith("data:") ? head.slice(5) : "application/octet-stream";
    const binary = atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  const fetched = await fetch(dataUrl);
  return fetched.blob();
}

function isMobileBrowser() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  // Detect Android tablets / iPadOS when browser sends "Desktop site" Linux/Macintosh UA.
  return typeof navigator.maxTouchPoints === "number" && navigator.maxTouchPoints > 1 && /Macintosh|Linux/i.test(ua);
}

const SINGLE_KV_DOWNLOAD_MAX_BYTES = 22 * 1024 * 1024;
const CHUNKED_DOWNLOAD_MAX_BYTES = 128 * 1024 * 1024;
const CHUNK_SIZE_BYTES = 8 * 1024 * 1024;

function triggerAnchorDownload(href, safeFileName) {
  const link = document.createElement("a");
  link.href = href;
  link.download = safeFileName;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function uploadTempDownloadChunked(blob, safeFileName, cleanApiBase, onProgress) {
  const mime = blob.type || "application/octet-stream";
  const initRes = await studioFetch(`${cleanApiBase}/api/media/download-temp/init`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: safeFileName, mime, total_bytes: blob.size }),
  });
  if (!initRes.ok) {
    const detail = await initRes.text().catch(() => "");
    throw new Error(`Chunk init failed (HTTP ${initRes.status}) ${detail}`.trim());
  }
  const initData = await initRes.json().catch(() => ({}));
  const token = String(initData?.token || "").trim();
  const chunkSize = Number(initData?.chunk_size_bytes || CHUNK_SIZE_BYTES);
  if (!token) throw new Error("Missing token from /api/media/download-temp/init.");

  const chunkSizes = [];
  const totalChunks = Math.ceil(blob.size / chunkSize);
  for (let i = 0; i < totalChunks; i += 1) {
    const start = i * chunkSize;
    const end = Math.min(blob.size, start + chunkSize);
    const slice = blob.slice(start, end, mime);
    onProgress?.(`Uploading 4K export chunk ${i + 1}/${totalChunks} (${Math.round((end / blob.size) * 100)}%)…`);
    const putRes = await studioFetch(`${cleanApiBase}/api/media/download-temp/chunk/${encodeURIComponent(token)}/${i}`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: slice,
    });
    if (!putRes.ok) {
      const detail = await putRes.text().catch(() => "");
      throw new Error(`Chunk ${i + 1}/${totalChunks} upload failed (HTTP ${putRes.status}) ${detail}`.trim());
    }
    chunkSizes.push(slice.size);
  }

  onProgress?.("Finalizing streamed download link…");
  const doneRes = await studioFetch(`${cleanApiBase}/api/media/download-temp/complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, chunk_count: totalChunks, chunk_sizes: chunkSizes }),
  });
  if (!doneRes.ok) {
    const detail = await doneRes.text().catch(() => "");
    throw new Error(`Chunk complete failed (HTTP ${doneRes.status}) ${detail}`.trim());
  }
  const doneData = await doneRes.json().catch(() => ({}));
  if (!doneData?.download_path) {
    throw new Error("Missing download_path in /api/media/download-temp/complete response.");
  }
  return `${cleanApiBase}${doneData.download_path}`;
}

export async function saveBlobToGoogleDrive({
  blob,
  fileName = "Sanatan4K.mp4",
  apiBase = STUDIO_API_BASE,
  sourceStudio = "visuals",
  assetType = "video",
  onProgress = null,
}) {
  if (!blob) throw new Error("No file data available to upload.");
  const cleanApiBase = String(apiBase || STUDIO_API_BASE || "").replace(/\/$/, "");
  if (!cleanApiBase) throw new Error("Backend API URL is not configured.");
  if (blob.size > 90 * 1024 * 1024) {
    throw new Error(`File is ${(blob.size / (1024 * 1024)).toFixed(1)} MB — exceeds 90 MB single Drive upload limit. Use Open / Save Video.`);
  }
  onProgress?.(`Saving ${(blob.size / (1024 * 1024)).toFixed(1)} MB to Google Drive…`);
  const form = new FormData();
  form.append("file", blob, fileName);
  form.append("file_name", fileName);
  form.append("source_studio", sourceStudio);
  form.append("asset_type", assetType);
  const res = await studioFetch(`${cleanApiBase}/api/drive/upload`, {
    method: "POST",
    body: form,
    signal: createRequestTimeoutSignal(180_000),
  });
  const data = await safeParseJson(res);
  if (!res.ok) {
    throw new Error(formatApiError(data, `Google Drive upload failed (HTTP ${res.status}).`));
  }
  return data?.asset || data;
}

export async function exportMediaFile({
  dataUrl = "",
  blob = null,
  fileName = "sanatan-media.bin",
  title = "Sanatan Studio Export",
  apiBase = STUDIO_API_BASE,
  onProgress = null,
  allowNewTabFallback = true,
}) {
  if (!dataUrl && !blob) throw new Error("No media data available to export.");
  const safeFileName = String(fileName || "sanatan-media.bin").replace(/[\\/:*?"<>|]+/g, "_");
  const cleanApiBase = String(apiBase || STUDIO_API_BASE || "").replace(/\/$/, "");

  if (Capacitor.isNativePlatform()) {
    let base64Data = "";
    if (dataUrl && dataUrl.includes(";base64,")) {
      base64Data = dataUrl.split(";base64,", 2)[1];
    } else if (blob) {
      base64Data = await blobToBase64(blob);
    } else if (dataUrl) {
      const fetched = await fetch(dataUrl);
      base64Data = await blobToBase64(await fetched.blob());
    }
    const saved = await Filesystem.writeFile({
      path: safeFileName,
      data: base64Data,
      directory: Directory.Cache,
    });
    await Share.share({
      title,
      text: title,
      url: saved.uri,
      dialogTitle: `Save or share ${safeFileName}`,
    });
    return { method: "capacitor-share", fileName: safeFileName };
  }

  const resolvedBlob = blob || (await dataUrlToBlob(dataUrl));
  const resolvedMime = (resolvedBlob && resolvedBlob.type) || "application/octet-stream";

  // On Android Chrome & mobile browsers, prefer backend Content-Disposition URLs so DownloadManager keeps the real filename.
  // Files <= 22 MB use single KV upload; files 22–128 MB (e.g. 4K MP4s) use chunked KV streaming upload!
  if (isMobileBrowser() && resolvedBlob) {
    let backendErr = null;
    if (cleanApiBase) {
      try {
        if (resolvedBlob.size <= SINGLE_KV_DOWNLOAD_MAX_BYTES) {
          onProgress?.("Preparing mobile download link…");
          const upForm = new FormData();
          upForm.append("file", resolvedBlob, safeFileName);
          upForm.append("filename", safeFileName);
          const prepRes = await studioFetch(`${cleanApiBase}/api/media/download-temp`, {
            method: "POST",
            body: upForm,
          });
          if (!prepRes.ok) {
            const detail = await prepRes.text().catch(() => "");
            throw new Error(`HTTP ${prepRes.status} ${detail}`.trim());
          }
          const prepData = await prepRes.json().catch(() => ({}));
          if (!prepData?.download_path) {
            throw new Error("Missing download_path in /api/media/download-temp response.");
          }
          const directUrl = `${cleanApiBase}${prepData.download_path}`;
          window.location.assign(directUrl);
          return { method: "backend-temp", url: directUrl, fileName: safeFileName, sizeBytes: resolvedBlob.size };
        }
        if (resolvedBlob.size <= CHUNKED_DOWNLOAD_MAX_BYTES) {
          const directUrl = await uploadTempDownloadChunked(resolvedBlob, safeFileName, cleanApiBase, onProgress);
          window.location.assign(directUrl);
          return { method: "backend-chunked", url: directUrl, fileName: safeFileName, sizeBytes: resolvedBlob.size };
        }
        backendErr = new Error(`File (${(resolvedBlob.size / (1024 * 1024)).toFixed(1)} MB) exceeds 128 MB temporary stream limit.`);
      } catch (err) {
        backendErr = err;
        console.error("[exportMediaFile] backend download-temp failed, trying fallbacks:", err);
      }
    }

    // Fallback 1: Native Web Share Sheet (works for many Android MP4 exports)
    try {
      if (typeof File !== "undefined" && typeof navigator.share === "function") {
        const fileObj = new File([resolvedBlob], safeFileName, { type: resolvedMime });
        if (typeof navigator.canShare !== "function" || navigator.canShare({ files: [fileObj] })) {
          await navigator.share({ files: [fileObj], title: safeFileName });
          return { method: "web-share", fileName: safeFileName, sizeBytes: resolvedBlob.size };
        }
      }
    } catch (shareErr) {
      if (shareErr?.name === "AbortError") return { method: "aborted", fileName: safeFileName };
      console.warn("[exportMediaFile] navigator.share fallback unavailable/failed:", shareErr);
    }

    // Fallback 2: Direct <a download> blob URL click
    const blobHref = URL.createObjectURL(resolvedBlob);
    try {
      triggerAnchorDownload(blobHref, safeFileName);
      if (allowNewTabFallback) {
        // Keep object URL alive for 2 minutes so Android DownloadManager / new-tab save completes.
        window.setTimeout(() => URL.revokeObjectURL(blobHref), 120_000);
      }
      return {
        method: "blob-anchor",
        url: blobHref,
        fileName: safeFileName,
        sizeBytes: resolvedBlob.size,
        warning: backendErr ? formatApiError(backendErr.message || backendErr, "Used direct browser download fallback.") : "",
      };
    } catch (anchorErr) {
      if (allowNewTabFallback) {
        const tab = window.open(blobHref, "_blank", "noopener");
        if (tab) {
          window.setTimeout(() => URL.revokeObjectURL(blobHref), 120_000);
          return {
            method: "new-tab",
            url: blobHref,
            fileName: safeFileName,
            sizeBytes: resolvedBlob.size,
            warning: "Opened video in a new tab — use the browser menu to Save video.",
          };
        }
      }
      URL.revokeObjectURL(blobHref);
      throw backendErr || anchorErr || new Error(`Could not export ${safeFileName}. Use Open Video or Save to Drive.`);
    }
  }

  let href = dataUrl;
  let revoke = false;
  if (!href && resolvedBlob) {
    href = URL.createObjectURL(resolvedBlob);
    revoke = true;
  }
  try {
    triggerAnchorDownload(href, safeFileName);
    if (revoke) {
      window.setTimeout(() => URL.revokeObjectURL(href), 120_000);
    }
    return { method: "blob-anchor", url: href, fileName: safeFileName, sizeBytes: resolvedBlob?.size || 0 };
  } catch (err) {
    if (allowNewTabFallback && href) {
      const opened = window.open(href, "_blank", "noopener");
      if (opened) return { method: "new-tab", url: href, fileName: safeFileName };
    }
    throw err;
  }
}

export function formatApiError(value, fallback = "Request failed.") {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed && trimmed !== "[object Object]" ? trimmed : fallback;
  }
  if (Array.isArray(value)) {
    const joined = value
      .map(item => formatApiError(item, ""))
      .filter(Boolean)
      .join("; ");
    return joined || fallback;
  }
  if (value && typeof value === "object") {
    if (value.detail !== undefined && value.detail !== value) {
      return formatApiError(value.detail, fallback);
    }
    if (typeof value.msg === "string") {
      const loc = Array.isArray(value.loc) ? value.loc.filter(part => part !== "body").join(".") : "";
      return loc ? `${loc}: ${value.msg}` : value.msg;
    }
    if (typeof value.message === "string") return formatApiError(value.message, fallback);
    if (value.error !== undefined && value.error !== value) return formatApiError(value.error, fallback);
    try {
      const serialized = JSON.stringify(value);
      return serialized && serialized !== "{}" ? serialized : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export async function safeParseJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

export function createRequestTimeoutSignal(timeoutMs = 165_000) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

export async function studioFetchBlobUrl(input, options = {}) {
  const response = await studioFetch(input, options);
  if (!response.ok) {
    let detail = `Could not download audio (HTTP ${response.status}).`;
    const data = await safeParseJson(response);
    detail = formatApiError(data, detail);
    throw new Error(detail);
  }
  const blob = await response.blob();
  if (!blob || !blob.size) {
    throw new Error("The downloaded audio file was empty.");
  }
  return {
    url: URL.createObjectURL(blob),
    mimeType: (blob.type || response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase(),
  };
}

export const IMAGE_STYLE_PRESETS = [
  { id: "photorealistic_mythology", label: "Photorealistic Mythology", desc: "Live-action 50mm cinema frame, real textures" },
  { id: "devotional_oil_painting", label: "Devotional Oil Painting", desc: "Ravi Varma inspired chiaroscuro brushwork" },
  { id: "traditional_indian_miniature", label: "Indian Miniature", desc: "Kangra / Rajasthani mineral pigment & gold leaf" },
  { id: "cinematic_documentary", label: "Cinematic Documentary", desc: "Natural golden-hour temple courtyard realism" },
  { id: "spiritual_3d_unreal", label: "Spiritual 3D Unreal", desc: "Volumetric divine light shafts & ornate gold" },
  { id: "divine_watercolor", label: "Divine Watercolor", desc: "Ethereal saffron & indigo ink wash" },
  { id: "flat_2d_storybook", label: "Flat 2D Storybook / Comic", desc: "Clean ink outlines, warm flat cel-shaded 2D story art" },
];

export function isPhotorealisticStyle(styleId = "") {
  const s = String(styleId || "").trim().toLowerCase();
  return s === "photorealistic_mythology" || s === "cinematic_documentary" || s.includes("photorealistic") || s.includes("documentary");
}

export const IMAGE_ASPECT_RATIOS = ["9:16", "16:9", "1:1", "4:5"];

export const CAMERA_MOTION_OPTIONS = [
  { id: "dolly_push_in", label: "Dolly Push-In" },
  { id: "pan_left_to_right", label: "Pan Left -> Right" },
  { id: "orbit_around_deity", label: "Orbit Around Deity" },
  { id: "crane_tilt_up", label: "Crane Tilt Up" },
  { id: "gentle_breathing_ambient", label: "Gentle Breathing Ambient" },
];

export const IMAGE_MODEL_CHOICES = [
  { id: "qwen_image", label: "Qwen-Image • Hugging Face (Primary)" },
  { id: "auto", label: "Auto High-Quality (Qwen-Image -> FLUX.1-dev -> Gemini -> CF)" },
  { id: "qwen_image_2512", label: "Qwen Image 2512 • Hugging Face (High Detail)" },
  { id: "gemini_imagen", label: "Google Imagen 3 / Gemini Image" },
  { id: "nvidia", label: "NVIDIA NIM • FLUX.1-dev -> FLUX.1-schnell" },
  { id: "cloudflare", label: "Cloudflare • FLUX.2-dev (Manual Only)" },
  { id: "pollinations", label: "Pollinations AI • GPTImage / FLUX (Manual Only)" },
];

export const VIDEO_ENGINE_CHOICES = [
  { id: "auto_cinematic", label: "Auto Cinematic (LTX-2.5 / LTX-2.3 -> Wan 2.2)" },
  { id: "ltx_2_5_motion", label: "LTX-2.5 / LTX-2 (Fast LTX Priority)" },
  { id: "wan_2_2_realism", label: "Wan 2.2 14B Lightning (Photoreal Realism)" },
];

export const PROJECT_VOICE_OPTIONS = [
  { id: "Charon", label: "Adult Male · Charon (Deep Narrator)", presetId: "" },
  { id: "Gacrux", label: "Adult Female · Gacrux (Mature Warm)", presetId: "" },
  { id: "Achird", label: "Adult Male · Achird (Friendly)", presetId: "" },
  { id: "Aoede", label: "Adult Female · Aoede (Expressive)", presetId: "" },
  { id: "hindi_toddler_boy_3_4", label: "Toddler Boy 3–4 yrs · Aarav / Bal Gopal", presetId: "hindi_toddler_boy_3_4" },
  { id: "hindi_toddler_girl_2", label: "Toddler Baby Girl 2 yrs · Ananya / Ladli", presetId: "hindi_toddler_girl_2" },
];

export const VOICE_AGE_CATEGORIES = [
  { id: "all", label: "All Voices" },
  { id: "adult_male", label: "Adult Male" },
  { id: "adult_female", label: "Adult Female" },
  { id: "toddler_boy", label: "Toddler Boy 3–4 yrs" },
  { id: "toddler_girl", label: "Toddler Baby Girl 2 yrs" },
  { id: "custom", label: "My Clones" },
];

export const CURATED_TODDLER_PRESETS = [
  {
    id: "hindi_toddler_boy_3_4",
    name: "Aarav / Bal Gopal — 3–4 yrs Boy",
    short_name: "Aarav (Bal Gopal)",
    age_category: "toddler_boy",
    age_label: "Toddler Boy 3–4 yrs",
    gender: "Male",
    default_speed: 1.0,
    default_expressiveness: 0.78,
    articulation_mode_default: true,
    reference_text: "अरे मम्मी... देखो वो चाँद कितना बड़ा है! क्या कान्हा जी भी घर में ऐसे ही खेलते थे?",
  },
  {
    id: "hindi_toddler_girl_2",
    name: "Ananya / Ladli — 2 yrs Baby Girl",
    short_name: "Ananya (Ladli)",
    age_category: "toddler_girl",
    age_label: "Toddler Baby Girl 2 yrs",
    gender: "Female",
    default_speed: 0.94,
    default_expressiveness: 0.86,
    articulation_mode_default: true,
    reference_text: "मम्मी... देखो ना, चिड़िया घर आई... अरे वाह, कितना प्यारा फूल है!",
  },
];

export async function fetchMediaAsDataUrl(mediaUrl, options = {}) {
  const response = await studioFetch(mediaUrl, options);
  if (!response.ok) {
    const errData = await safeParseJson(response);
    throw new Error(formatApiError(errData, `Could not download video clip (HTTP ${response.status}).`));
  }
  const blob = await response.blob();
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not decode downloaded media stream."));
    reader.readAsDataURL(blob);
  });
  return {
    dataUrl,
    blobUrl: URL.createObjectURL(blob),
    mimeType: (blob.type || response.headers.get("content-type") || "video/mp4").split(";")[0].trim(),
  };
}

const ANIMATION_MAX_RAW_BYTES = 6 * 1024 * 1024; // 6 MB target (safely under 7 MB backend limit)

export function estimateDataUrlByteLength(dataUrl) {
  const str = String(dataUrl || "").trim();
  const commaIdx = str.indexOf(",");
  if (commaIdx === -1) return 0;
  const head = str.slice(0, commaIdx).toLowerCase();
  const body = str.slice(commaIdx + 1).trim();
  if (!body) return 0;
  if (head.includes(";base64")) {
    const clean = body.replace(/\s+/g, "");
    const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  }
  return new TextEncoder().encode(decodeURIComponent(body)).length;
}

export async function prepareAnimationImagePayload(imageSource) {
  const src = String(imageSource || "").trim();
  if (!src) {
    throw new Error("Select or upload a valid image before animation.");
  }

  let workingDataUrl = src;
  let byteLength = 0;

  if (/^https?:\/\//i.test(src)) {
    const resp = await fetch(src);
    if (!resp.ok) {
      throw new Error(`Could not fetch animation source image (HTTP ${resp.status}).`);
    }
    const blob = await resp.blob();
    if (!blob || blob.size <= 0) {
      throw new Error("Animation source URL returned an empty image (0 bytes).");
    }
    byteLength = blob.size;
    const base64 = await blobToBase64(blob);
    const mime = (blob.type && blob.type.startsWith("image/")) ? blob.type : "image/png";
    workingDataUrl = `data:${mime};base64,${base64}`;
  } else if (src.startsWith("blob:")) {
    const resp = await fetch(src);
    if (!resp.ok) {
      throw new Error("Could not read animation source image.");
    }
    const blob = await resp.blob();
    if (!blob || blob.size <= 0) {
      throw new Error("Animation source image is empty (0 bytes).");
    }
    byteLength = blob.size;
    const base64 = await blobToBase64(blob);
    const mime = (blob.type && blob.type.startsWith("image/")) ? blob.type : "image/png";
    workingDataUrl = `data:${mime};base64,${base64}`;
  } else {
    if (!src.startsWith("data:image/") || !src.includes(";base64,")) {
      throw new Error("Image must be a valid image data URL or http(s) URL.");
    }
    byteLength = estimateDataUrlByteLength(src);
    if (byteLength <= 0) {
      throw new Error("Animation source image is empty (0 bytes).");
    }
  }

  if (byteLength <= ANIMATION_MAX_RAW_BYTES) {
    return workingDataUrl;
  }

  // High-resolution asset (> 6 MB, e.g. 4K upscaled PNG): create an animation-only JPEG copy
  // without touching the original 4K image stored in gallery/preview/Drive.
  for (const [maxEdge, quality] of [[1920, 0.94], [1536, 0.94], [1280, 0.92]]) {
    const candidate = await resizeImageDataUrl(workingDataUrl, maxEdge, quality);
    const candidateBytes = estimateDataUrlByteLength(candidate);
    if (candidateBytes > 0 && candidateBytes <= ANIMATION_MAX_RAW_BYTES) {
      return candidate;
    }
  }
  throw new Error("Could not prepare an animation copy under 6 MB.");
}

export async function resizeImageDataUrl(imageUrl, maxEdge = 512, quality = 0.86) {
  const image = await new Promise((resolve, reject) => {
    const el = new window.Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Could not process the selected image."));
    el.src = imageUrl;
  });
  const scale = Math.min(1, maxEdge / Math.max(image.width || 1, image.height || 1));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", quality);
}

export function normalizeSceneKey(sceneNumber) {
  const raw = String(sceneNumber ?? "").trim();
  if (!raw) return "";
  if (/^\d+$/.test(raw)) return String(Number(raw));
  const partMatch = raw.match(/^0*(\d+):part:(\d+)$/i);
  if (partMatch) return `${Number(partMatch[1])}:part:${Number(partMatch[2])}`;
  return raw;
}

export function getPartKey(sceneNumber, partIndex = 0) {
  const base = normalizeSceneKey(sceneNumber);
  return `${base}:part:${Math.max(0, Number(partIndex) || 0)}`;
}

export function getPartLabel(sceneNumber, partIndex = 0, totalParts = 1) {
  const base = normalizeSceneKey(sceneNumber);
  if (Number(totalParts) <= 1) return base;
  return `${base}${String.fromCharCode(65 + Math.max(0, Number(partIndex) || 0))}`;
}

export function normalizePartLabel(rawLabel, sceneNumber, partIndex = 0, totalParts = 1) {
  const raw = String(rawLabel ?? "").trim();
  if (!raw) return getPartLabel(sceneNumber, partIndex, totalParts);
  return raw.replace(/^0+(\d)/, "$1").replace(/([a-z])$/, m => m.toUpperCase());
}

export function lookupBySceneKey(map, sceneNumber) {
  if (!map || typeof map !== "object") return undefined;
  const norm = normalizeSceneKey(sceneNumber);
  if (norm && Object.prototype.hasOwnProperty.call(map, norm)) return map[norm];
  const raw = String(sceneNumber ?? "").trim();
  if (raw && Object.prototype.hasOwnProperty.call(map, raw)) return map[raw];
  if (/^\d+$/.test(norm)) {
    const padded = norm.padStart(2, "0");
    if (Object.prototype.hasOwnProperty.call(map, padded)) return map[padded];
  }
  return undefined;
}

export function isNonRetryableAnimError(message) {
  const msg = String(message || "").toLowerCase();
  return (
    msg.includes("resting in 24h cooldown (0 ready)") ||
    msg.includes("image payload") ||
    msg.includes("audio payload") ||
    msg.includes("project not found") ||
    msg.includes("unauthorized") ||
    msg.includes("http 401") ||
    msg.includes("http 403") ||
    msg.includes("http 422")
  );
}

function getFallbackVideoEngine(initialEngine, attemptIndex) {
  const base = String(initialEngine || "auto_cinematic");
  if (attemptIndex === 0) return base;
  if (base === "wan_2_2_realism") {
    return attemptIndex % 2 === 1 ? "ltx_2_5_motion" : "wan_2_2_realism";
  }
  // Default / auto_cinematic / ltx_2_5_motion -> fall back to Wan 2.2 on retry
  return attemptIndex % 2 === 1 ? "wan_2_2_realism" : "ltx_2_5_motion";
}

export async function submitAndPollAnimationJob(endpointUrl, payload, apiBaseUrl, onStatus, retryOptions = {}) {
  const preparedPayload = payload?.image_data
    ? { ...payload, image_data: await prepareAnimationImagePayload(payload.image_data) }
    : payload;
  const maxAttempts = Math.max(1, Math.min(4, Number(retryOptions?.maxAttempts) || 3));
  const perAttemptDeadlineMs = Math.max(60_000, Number(retryOptions?.deadlineMs) || 360_000);
  let lastError = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const engineForAttempt = getFallbackVideoEngine(preparedPayload?.video_engine, attempt);
    const attemptPayload = preparedPayload?.video_engine
      ? { ...preparedPayload, video_engine: engineForAttempt }
      : preparedPayload;

    if (attempt > 0) {
      const backoffMs = Math.min(10_000, 2000 * Math.pow(2, attempt - 1));
      const engineLabel = engineForAttempt === "wan_2_2_realism" ? "Wan 2.2 fallback" : "LTX / ZeroGPU fallback";
      if (onStatus) {
        onStatus({
          status: "running",
          progress_message: `Retrying (${attempt + 1}/${maxAttempts}) via ${engineLabel} in ${Math.round(backoffMs / 1000)}s...`,
        });
      }
      await new Promise(resolve => window.setTimeout(resolve, backoffMs));
    }

    try {
      const submitRes = await studioFetch(endpointUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(attemptPayload),
      });
      const submitData = await submitRes.json().catch(() => ({}));
      if (!submitRes.ok) {
        const msg = formatApiError(submitData, `Could not queue AI animation (HTTP ${submitRes.status}).`);
        const err = new Error(msg);
        if ((submitRes.status < 500 && submitRes.status !== 429) || isNonRetryableAnimError(msg)) {
          throw Object.assign(err, { nonRetryable: true });
        }
        throw err;
      }

      // Support synchronous fallback payload if an older server responds directly with video_data
      if (submitData.video_data) {
        return submitData;
      }

      const pollPath = submitData.poll_url || (submitData.job_id ? `/api/studio/jobs/${submitData.job_id}` : "");
      if (!pollPath) {
        throw new Error("Animation server did not return a job ID.");
      }
      const pollUrl = pollPath.startsWith("http") ? pollPath : `${apiBaseUrl}${pollPath}`;
      if (onStatus) onStatus(submitData);

      const deadline = Date.now() + perAttemptDeadlineMs;
      let transientFailures = 0;
      const MAX_POLL_RETRIES = 8;
      while (Date.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        let pollRes;
        try {
          pollRes = await studioFetch(pollUrl, { signal: createRequestTimeoutSignal(30_000) });
        } catch (networkErr) {
          transientFailures += 1;
          if (transientFailures > MAX_POLL_RETRIES) {
            throw new Error(networkErr?.message || "Lost connection while checking animation status.");
          }
          continue;
        }
        const job = await safeParseJson(pollRes);
        if (!pollRes.ok) {
          if ((pollRes.status >= 500 || pollRes.status === 429) && transientFailures < MAX_POLL_RETRIES) {
            transientFailures += 1;
            continue;
          }
          const msg = formatApiError(job, `Could not check animation status (HTTP ${pollRes.status}).`);
          throw Object.assign(new Error(msg), { nonRetryable: pollRes.status >= 400 && pollRes.status < 500 && pollRes.status !== 429 });
        }
        transientFailures = 0;
        if (onStatus) onStatus(job);
        if (job.status === "succeeded") {
          if (!job.video_data && job.video_url) {
            const resolvedUrl = job.video_url.startsWith("http") ? job.video_url : `${apiBaseUrl}${job.video_url}`;
            const fetched = await fetchMediaAsDataUrl(resolvedUrl);
            return { ...job, videoDataUrl: fetched.dataUrl, videoBlobUrl: fetched.blobUrl, mime_type: fetched.mimeType || job.mime_type };
          }
          return job;
        }
        if (job.status === "failed") {
          const failMsg = job.error || job.progress_message || "AI animation failed.";
          const failErr = new Error(failMsg);
          if (isNonRetryableAnimError(failMsg)) {
            throw Object.assign(failErr, { nonRetryable: true });
          }
          throw failErr;
        }
      }
      throw new Error("AI animation timed out while waiting for the ZeroGPU queue.");
    } catch (err) {
      lastError = err;
      if (err?.nonRetryable || isNonRetryableAnimError(err?.message)) {
        throw err;
      }
    }
  }
  throw lastError || new Error("AI animation failed after automatic retries and fallbacks.");
}

export async function extractLastFrameFromVideoUrl(videoUrl) {
  if (!videoUrl) throw new Error("Clip 1 video URL is missing for last-frame capture.");
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.crossOrigin = "anonymous";
  video.preload = "auto";
  video.src = videoUrl;

  try {
    await new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("Timed out reading Clip 1 metadata.")), 15_000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("Could not decode Clip 1 video for last-frame extraction."));
      };
    });

    const targetTime = Number.isFinite(video.duration) && video.duration > 0.08
      ? Math.max(0, video.duration - 0.04)
      : 10;

    await new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("Timed out seeking to final frame of Clip 1.")), 15_000);
      video.onseeked = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("Failed to seek Clip 1 to its final frame."));
      };
      video.currentTime = targetTime;
    });

    const width = Math.max(2, video.videoWidth || 720);
    const height = Math.max(2, video.videoHeight || 1280);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, width, height);
    return canvas.toDataURL("image/png");
  } finally {
    video.removeAttribute("src");
    try { video.load(); } catch {}
  }
}

function loadReadyVideoElement(videoUrl) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = "anonymous";
    video.preload = "auto";
    const timer = window.setTimeout(() => reject(new Error("Timed out buffering animated clip for stitching.")), 20_000);
    video.onloadeddata = () => {
      window.clearTimeout(timer);
      resolve(video);
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("Could not decode animated video clip during 10s stitch."));
    };
    video.src = videoUrl;
  });
}

function pickSupportedRecorderMimeType() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "video/mp4;codecs=avc1",
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  return candidates.find(type => MediaRecorder.isTypeSupported(type)) || "";
}

export async function stitchTwoVideoClipsSeamless(clip1Url, clip2Url, targetFps = 24) {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("This browser does not support in-browser video stitching (MediaRecorder unavailable).");
  }
  const [v1, v2] = await Promise.all([loadReadyVideoElement(clip1Url), loadReadyVideoElement(clip2Url)]);
  const rawW = v1.videoWidth || v2.videoWidth || 720;
  const rawH = v1.videoHeight || v2.videoHeight || 1280;
  const width = Math.max(2, rawW - (rawW % 2));
  const height = Math.max(2, rawH - (rawH % 2));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  if (typeof canvas.captureStream !== "function") {
    throw new Error("Canvas stream capture is not supported in this browser.");
  }

  const ctx = canvas.getContext("2d");
  ctx.drawImage(v1, 0, 0, width, height);

  const mimeType = pickSupportedRecorderMimeType();
  const stream = canvas.captureStream(targetFps);
  const recorder = mimeType
    ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_500_000 })
    : new MediaRecorder(stream, { videoBitsPerSecond: 4_500_000 });
  const chunks = [];
  recorder.ondataavailable = ev => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  let rafId = 0;
  try {
    const donePromise = new Promise((resolve, reject) => {
      recorder.onstop = resolve;
      recorder.onerror = () => reject(new Error("In-browser video stitching failed."));
    });

    recorder.start(250);
    let stage = 1;
    await v1.play();

    await new Promise((resolve, reject) => {
      const tick = () => {
        if (stage === 1) {
          ctx.drawImage(v1, 0, 0, width, height);
          const nearEnd = Number.isFinite(v1.duration) && v1.duration > 0.1 && v1.currentTime >= v1.duration - 0.03;
          if (v1.ended || nearEnd) {
            v1.pause();
            stage = 2;
            ctx.drawImage(v2, 0, 0, width, height);
            v2.play().catch(reject);
          }
          rafId = window.requestAnimationFrame(tick);
          return;
        }
        ctx.drawImage(v2, 0, 0, width, height);
        const nearEnd2 = Number.isFinite(v2.duration) && v2.duration > 0.1 && v2.currentTime >= v2.duration - 0.03;
        if (v2.ended || nearEnd2) {
          v2.pause();
          window.setTimeout(resolve, 60);
          return;
        }
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    });

    recorder.stop();
    await donePromise;

    const finalMime = (recorder.mimeType || mimeType || "video/mp4").split(";")[0].trim();
    const blob = new Blob(chunks, { type: finalMime });
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not encode stitched 10s video clip."));
      reader.readAsDataURL(blob);
    });
    return {
      blob,
      blobUrl: URL.createObjectURL(blob),
      dataUrl,
      mimeType: finalMime,
    };
  } finally {
    if (rafId) window.cancelAnimationFrame(rafId);
    stream.getTracks().forEach(track => track.stop());
    for (const v of [v1, v2]) {
      try { v.pause(); } catch {}
      v.removeAttribute("src");
      try { v.load(); } catch {}
    }
  }
}

export async function submitAndPollChainedAnimationJob(
  endpointUrl,
  payload,
  apiBaseUrl,
  clipDurations = [5],
  onStatus,
  chainOptions = {},
) {
  const durations = (Array.isArray(clipDurations) && clipDurations.length ? clipDurations : [Number(payload?.duration_seconds) || 4])
    .map(d => Math.max(2.0, Math.min(6.0, Number(d) || 5.0)));
  const partLabels = Array.isArray(chainOptions?.partLabels) ? chainOptions.partLabels : [];
  const partMotionPrompts = Array.isArray(chainOptions?.partMotionPrompts) ? chainOptions.partMotionPrompts : [];
  const partNarrations = Array.isArray(chainOptions?.partNarrations) ? chainOptions.partNarrations : [];
  const partImages = Array.isArray(chainOptions?.partImages) ? chainOptions.partImages : [];
  const existingSubClips = Array.isArray(chainOptions?.existingSubClips) ? chainOptions.existingSubClips : [];
  const onPartStatus = typeof chainOptions?.onPartStatus === "function" ? chainOptions.onPartStatus : null;
  const onlyPartIndex = Number.isInteger(chainOptions?.onlyPartIndex) ? chainOptions.onlyPartIndex : null;
  const maxAttempts = Number(chainOptions?.maxAttempts) || 3;

  if (durations.length === 1) {
    const singleLabel = normalizePartLabel(partLabels[0], payload?.scene_number ?? "1", 0, 1);
    if (onPartStatus) onPartStatus(0, singleLabel, "running", {});
    try {
      const res = await submitAndPollAnimationJob(
        endpointUrl,
        {
          ...payload,
          part_label: singleLabel,
          image_data: partImages[0] || payload.image_data,
          duration_seconds: durations[0],
          ...(partMotionPrompts[0] ? { motion_prompt: partMotionPrompts[0] } : {}),
        },
        apiBaseUrl,
        onStatus,
        { maxAttempts },
      );
      if (onPartStatus) onPartStatus(0, singleLabel, "done", {});
      return res;
    } catch (err) {
      if (onPartStatus) onPartStatus(0, singleLabel, "error", { error: err?.message || "Failed" });
      throw err;
    }
  }

  // General N-part sequential chained pipeline (1A, 1B, 1C...) preserving completed parts on partial failure
  // and allowing single-part retry without discarding prior sub-clips.
  const existingByIdx = new Map();
  for (const sc of existingSubClips) {
    if (sc && sc.dataUrl) {
      const normLbl = normalizePartLabel(sc.part_label, "", sc.index, durations.length);
      if (Number.isInteger(sc.index)) existingByIdx.set(sc.index, { ...sc, part_label: normLbl });
    }
  }

  let currentImage = partImages[0] || payload.image_data;
  const subClips = [];
  let lastResult = null;
  const totalSec = Number(durations.reduce((acc, v) => acc + v, 0).toFixed(1));
  let firstError = null;

  for (let i = 0; i < durations.length; i += 1) {
    const dur = durations[i];
    const letter = String.fromCharCode(65 + i);
    const label = normalizePartLabel(partLabels[i] || `Part ${letter}`, "", i, durations.length);
    const partLabel = `${label} (${i + 1}/${durations.length}, ${dur.toFixed(1)}s)`;
    const existing = existingByIdx.get(i);
    const shouldSkipAndReuse = Boolean(existing?.dataUrl) && (onlyPartIndex === null ? true : onlyPartIndex !== i);

    if (shouldSkipAndReuse) {
      subClips.push({ ...existing, index: i, part_label: label, duration_seconds: existing.duration_seconds || dur });
      if (onPartStatus) onPartStatus(i, label, "done", { reused: true });
      if (i < durations.length - 1 && !partImages[i + 1]) {
        try {
          currentImage = await extractLastFrameFromVideoUrl(existing.dataUrl);
        } catch {
          currentImage = partImages[0] || payload.image_data;
        }
      }
      continue;
    }

    const motionForPart = partMotionPrompts[i] || payload.motion_prompt;
    const imageForPart = partImages[i] || currentImage;
    if (onPartStatus) onPartStatus(i, label, "running", {});
    if (onStatus) {
      onStatus({ status: "running", progress_message: `${partLabel}: Submitting ${partImages[i] ? "distinct-frame" : "chained"} sub-clip...` });
    }
    try {
      const res = await submitAndPollAnimationJob(
        endpointUrl,
        {
          ...payload,
          part_label: label,
          image_data: imageForPart,
          motion_prompt: motionForPart,
          duration_seconds: dur,
        },
        apiBaseUrl,
        st => onStatus && onStatus({ ...st, progress_message: `${partLabel}: ${st.progress_message || "Generating..."}` }),
        { maxAttempts },
      );
      const clipSrc = res.videoBlobUrl || res.videoDataUrl || (res.video_data ? `data:${res.mime_type || "video/mp4"};base64,${res.video_data}` : "");
      if (!clipSrc) {
        throw new Error(`${partLabel} completed without playable video data.`);
      }
      const clipDataUrl = res.videoDataUrl || (res.video_data ? `data:${res.mime_type || "video/mp4"};base64,${res.video_data}` : clipSrc);
      const entry = {
        index: i,
        part_label: label,
        narration_beat: partNarrations[i] || "",
        motion_prompt: motionForPart,
        dataUrl: clipDataUrl,
        mime_type: res.mime_type || "video/mp4",
        duration_seconds: dur,
        model: res.model || "",
      };
      subClips.push(entry);
      if (onPartStatus) onPartStatus(i, label, "done", {});

      if (i < durations.length - 1 && !partImages[i + 1]) {
        if (onStatus) {
          onStatus({ status: "running", space_id: res.space_id, progress_message: `${partLabel}: Capturing final frame for ${partLabels[i + 1] || `Part ${String.fromCharCode(66 + i)}`}...` });
        }
        try {
          currentImage = await extractLastFrameFromVideoUrl(clipSrc);
        } catch {
          currentImage = partImages[0] || payload.image_data;
        }
      }

      if (res.videoBlobUrl?.startsWith("blob:")) {
        try { URL.revokeObjectURL(res.videoBlobUrl); } catch {}
      }
      lastResult = res;
    } catch (err) {
      const msg = err?.message || `${partLabel} failed`;
      if (onPartStatus) onPartStatus(i, label, "error", { error: msg });
      if (!firstError) {
        firstError = Object.assign(new Error(`${label} failed: ${msg}`), {
          failedPartIndex: i,
          failedPartLabel: label,
        });
      }
      // Continue only if we have distinct images for subsequent parts and user did not ask for single part
      if (onlyPartIndex !== null || !partImages[i + 1]) {
        break;
      }
    }
  }

  subClips.sort((a, b) => a.index - b.index);
  if (firstError || subClips.length < durations.length) {
    const partialErr = firstError || new Error(`Only ${subClips.length}/${durations.length} parts completed.`);
    partialErr.partialSubClips = subClips;
    partialErr.expectedPartCount = durations.length;
    partialErr.subClipDurations = durations;
    partialErr.totalDurationSec = totalSec;
    throw partialErr;
  }

  return {
    ...lastResult,
    duration_seconds: totalSec,
    auto_split: true,
    partial: false,
    expected_part_count: durations.length,
    sub_clip_count: subClips.length,
    sub_clip_durations: durations,
    sub_clips: subClips,
    videoDataUrl: subClips[0].dataUrl,
    resolution_note: `${totalSec}s VO-synced chain (${subClips.map(s => `${s.part_label} ${s.duration_seconds.toFixed(1)}s`).join(" + ")})`,
  };
}

export async function submitAndPollSeamless10sAnimationJob(endpointUrl, payload, apiBaseUrl, onStatus) {
  if (onStatus) {
    onStatus({ status: "running", progress_message: "Part 1/2 (5s): Submitting Clip 1 from source image..." });
  }
  const clip1 = await submitAndPollAnimationJob(
    endpointUrl,
    { ...payload, duration_seconds: 5 },
    apiBaseUrl,
    st => onStatus && onStatus({ ...st, progress_message: `Part 1/2 (5s): ${st.progress_message || "Generating Clip 1..."}` }),
  );

  const clip1Src = clip1.videoBlobUrl || clip1.videoDataUrl || (clip1.video_data ? `data:${clip1.mime_type || "video/mp4"};base64,${clip1.video_data}` : "");
  if (!clip1Src) {
    throw new Error("Clip 1 completed without playable video data.");
  }

  if (onStatus) {
    onStatus({ status: "running", space_id: clip1.space_id, progress_message: "Capturing exact final frame of Clip 1 for seamless motion bridge..." });
  }
  const lastFrameDataUrl = await extractLastFrameFromVideoUrl(clip1Src);

  if (onStatus) {
    onStatus({ status: "running", space_id: clip1.space_id, progress_message: "Part 2/2 (5s): Submitting Clip 2 from Clip 1 last frame..." });
  }
  const clip2 = await submitAndPollAnimationJob(
    endpointUrl,
    {
      ...payload,
      image_data: lastFrameDataUrl,
      duration_seconds: 5,
    },
    apiBaseUrl,
    st => onStatus && onStatus({ ...st, progress_message: `Part 2/2 (5s): ${st.progress_message || "Generating Clip 2..."}` }),
  );

  const clip2Src = clip2.videoBlobUrl || clip2.videoDataUrl || (clip2.video_data ? `data:${clip2.mime_type || "video/mp4"};base64,${clip2.video_data}` : "");
  if (!clip2Src) {
    throw new Error("Clip 2 completed without playable video data.");
  }

  if (onStatus) {
    onStatus({ status: "running", space_id: clip2.space_id || clip1.space_id, progress_message: "Stitching Clip 1 (5s) + Clip 2 (5s) seamlessly in browser..." });
  }
  try {
    const stitched = await stitchTwoVideoClipsSeamless(clip1Src, clip2Src, Number(payload?.fps) || 24);
    return {
      ...clip2,
      duration_seconds: 10,
      seamless_10s: true,
      videoBlobUrl: stitched.blobUrl,
      videoDataUrl: stitched.dataUrl,
      mime_type: stitched.mimeType,
      resolution_note: "10s seamless clip (Clip 1 5s -> exact last-frame bridge -> Clip 2 5s stitched cleanly)",
    };
  } finally {
    if (clip1.videoBlobUrl?.startsWith("blob:")) {
      try { URL.revokeObjectURL(clip1.videoBlobUrl); } catch {}
    }
    if (clip2.videoBlobUrl?.startsWith("blob:")) {
      try { URL.revokeObjectURL(clip2.videoBlobUrl); } catch {}
    }
  }
}

export function resolve4kTargetDimensions(aspectRatio = "auto", srcWidth = 0, srcHeight = 0) {
  const raw = String(aspectRatio || "auto").trim();
  const w = Number(srcWidth) || 0;
  const h = Number(srcHeight) || 0;
  let resolvedRatio = raw;
  if (!resolvedRatio || resolvedRatio === "auto") {
    if (w > 0 && h > 0) {
      const r = w / h;
      if (r < 0.85) resolvedRatio = "9:16";
      else if (r > 1.15) resolvedRatio = "16:9";
      else resolvedRatio = "1:1";
    } else {
      resolvedRatio = "9:16";
    }
  }
  if (resolvedRatio === "16:9") {
    return { width: 3840, height: 2160, aspectRatio: "16:9", label: "4K Landscape (3840×2160)" };
  }
  if (resolvedRatio === "1:1") {
    return { width: 2160, height: 2160, aspectRatio: "1:1", label: "4K Square (2160×2160)" };
  }
  return { width: 2160, height: 3840, aspectRatio: "9:16", label: "4K Portrait (2160×3840)" };
}

export async function probeVideoMetadata(videoSource) {
  if (!videoSource || typeof document === "undefined") {
    return { width: 0, height: 0, duration: 0 };
  }
  let createdBlobUrl = "";
  const srcUrl = typeof videoSource === "string"
    ? videoSource
    : (createdBlobUrl = URL.createObjectURL(videoSource));
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";
  if (/^https?:\/\//i.test(srcUrl)) {
    video.crossOrigin = "anonymous";
  }
  try {
    const meta = await new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("Timed out reading video resolution metadata.")), 15_000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve({
          width: Number(video.videoWidth) || 0,
          height: Number(video.videoHeight) || 0,
          duration: Number.isFinite(video.duration) ? Number(video.duration) : 0,
        });
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("Could not read source video dimensions."));
      };
      video.src = srcUrl;
    });
    return meta;
  } finally {
    try { video.removeAttribute("src"); video.load(); } catch {}
    if (createdBlobUrl) {
      try { URL.revokeObjectURL(createdBlobUrl); } catch {}
    }
  }
}

export async function upscaleVideoTo4k({
  videoUrl = "",
  videoBlob = null,
  aspectRatio = "auto",
  detailBoost = true,
  onStatus,
  apiBaseUrl = STUDIO_API_BASE,
} = {}) {
  const cleanApi = String(apiBaseUrl || STUDIO_API_BASE || "").replace(/\/$/, "");
  const emit = (patch) => {
    if (onStatus) onStatus(patch);
  };

  let sourceBlob = videoBlob;
  if (!sourceBlob && videoUrl) {
    emit({ phase: "prepare", progress: 4, progress_message: "Reading source video clip…" });
    const resp = await fetch(videoUrl);
    if (!resp.ok) {
      throw new Error(`Could not read source video (HTTP ${resp.status}).`);
    }
    sourceBlob = await resp.blob();
  }
  if (!sourceBlob || sourceBlob.size <= 0) {
    throw new Error("Please select or generate a valid video clip before upscaling to 4K.");
  }

  let sourceMeta = { width: 0, height: 0, duration: 0 };
  try {
    sourceMeta = await probeVideoMetadata(sourceBlob);
  } catch {
    if (videoUrl) {
      try {
        sourceMeta = await probeVideoMetadata(videoUrl);
      } catch {
        // continue with default dimensions if metadata probe unavailable
      }
    }
  }

  const target = resolve4kTargetDimensions(aspectRatio, sourceMeta.width, sourceMeta.height);
  let cloudReason = "";

  // Tier 1: Cloud HF ZeroGPU Video Upscaler via Cloudflare Worker (multi-token pool)
  if (cleanApi) {
    emit({
      phase: "cloud",
      progress: 8,
      target,
      sourceMeta,
      progress_message: `Checking Cloud 4K ZeroGPU upscaler (${target.label})…`,
    });
    try {
      const canUploadDirectly = sourceBlob.size <= 16 * 1024 * 1024;
      let upRes;
      if (canUploadDirectly) {
        const form = new FormData();
        form.append("video", sourceBlob, "source-clip.mp4");
        form.append("aspect_ratio", target.aspectRatio);
        form.append("source_width", String(sourceMeta.width || 0));
        form.append("source_height", String(sourceMeta.height || 0));
        form.append("enhance_sharpness", detailBoost ? "true" : "false");
        upRes = await studioFetch(`${cleanApi}/api/studio/videos/upscale`, {
          method: "POST",
          body: form,
          signal: createRequestTimeoutSignal(45_000),
        });
      } else {
        upRes = await studioFetch(`${cleanApi}/api/studio/videos/upscale`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            video_url: /^https?:\/\//i.test(videoUrl) ? videoUrl : "",
            aspect_ratio: target.aspectRatio,
            source_width: sourceMeta.width || 0,
            source_height: sourceMeta.height || 0,
            enhance_sharpness: Boolean(detailBoost),
            probe_only: !/^https?:\/\//i.test(videoUrl),
          }),
          signal: createRequestTimeoutSignal(20_000),
        });
      }

      const upData = await safeParseJson(upRes);
      if (upRes.ok && upData?.job_id && !upData?.fallback_recommended) {
        const pollPath = upData.poll_url || `/api/studio/jobs/${upData.job_id}`;
        const pollUrl = pollPath.startsWith("http") ? pollPath : `${cleanApi}${pollPath}`;
        emit({
          phase: "cloud",
          progress: 18,
          target,
          sourceMeta,
          progress_message: upData.progress_message || "Running Cloud HF ZeroGPU 4K Upscaler…",
        });

        const deadline = Date.now() + 480_000;
        let transientFailures = 0;
        while (Date.now() < deadline) {
          await new Promise(resolve => window.setTimeout(resolve, 2500));
          let pollRes;
          try {
            pollRes = await studioFetch(pollUrl, { signal: createRequestTimeoutSignal(25_000) });
          } catch {
            transientFailures += 1;
            if (transientFailures > 5) throw new Error("Lost connection polling cloud 4K upscaler.");
            continue;
          }
          const job = await safeParseJson(pollRes);
          if (!pollRes.ok) {
            if ((pollRes.status >= 500 || pollRes.status === 429) && transientFailures < 5) {
              transientFailures += 1;
              continue;
            }
            throw new Error(formatApiError(job, `Cloud 4K job failed (HTTP ${pollRes.status}).`));
          }
          transientFailures = 0;
          emit({
            phase: "cloud",
            progress: 45,
            target,
            sourceMeta,
            progress_message: job.progress_message || "Upscaling video on HF ZeroGPU…",
          });
          if (job.status === "succeeded" && job.video_url) {
            const dlUrl = job.video_url.startsWith("http") ? job.video_url : `${cleanApi}${job.video_url}`;
            const dlResp = await studioFetch(dlUrl);
            if (!dlResp.ok) throw new Error(`Could not download cloud 4K clip (HTTP ${dlResp.status}).`);
            const cloudBlob = await dlResp.blob();
            if (!cloudBlob || cloudBlob.size <= 0) throw new Error("Cloud 4K output video is empty.");
            const cloudMeta = await probeVideoMetadata(cloudBlob).catch(() => ({
              width: target.width,
              height: target.height,
              duration: sourceMeta.duration,
            }));
            return {
              videoUrl: URL.createObjectURL(cloudBlob),
              videoBlob: cloudBlob,
              mimeType: cloudBlob.type || "video/mp4",
              width: cloudMeta.width || target.width,
              height: cloudMeta.height || target.height,
              sourceWidth: sourceMeta.width,
              sourceHeight: sourceMeta.height,
              durationSeconds: cloudMeta.duration || sourceMeta.duration,
              aspectRatio: target.aspectRatio,
              resolutionLabel: "4K Ultra HD",
              provider: `${job.provider || "Hugging Face ZeroGPU"} (${job.space_id || job.model || "Video Upscaler"})`,
              fallbackUsed: false,
              fallbackReason: "",
            };
          }
          if (job.status === "failed") {
            throw new Error(job.error || job.progress_message || "Cloud HF ZeroGPU 4K job failed.");
          }
        }
        throw new Error("Cloud ZeroGPU 4K queue timed out.");
      }
      cloudReason = upRes.status === 404
        ? "Cloud 4K endpoint pending Worker deploy; running Local 4K Super-Resolution directly."
        : (upData?.reason || formatApiError(upData, `Cloud status HTTP ${upRes.status}`));
    } catch (cloudErr) {
      cloudReason = cloudErr?.message || "Cloud HF ZeroGPU 4K upscaler unavailable.";
    }
  }

  // Tier 2: Automatic Local 4K Super-Resolution Fallback (FFmpeg WASM Lanczos + Adaptive Detail Boost)
  emit({
    phase: "local",
    progress: 18,
    target,
    sourceMeta,
    progress_message: cloudReason
      ? `${cloudReason} Switching to Local 4K Super-Resolution Engine…`
      : `Starting Local 4K Engine (${target.width}×${target.height})…`,
  });

  let ffmpeg;
  const engineUrls = [];
  try {
    const [{ FFmpeg }, { fetchFile }] = await Promise.all([import("@ffmpeg/ffmpeg"), import("@ffmpeg/util")]);
    ffmpeg = new FFmpeg();
    ffmpeg.on("progress", ({ progress }) => {
      const pct = Math.max(0, Math.min(100, Math.round((Number(progress) || 0) * 100)));
      emit({
        phase: "local",
        progress: Math.min(96, 26 + Math.round(pct * 0.7)),
        target,
        sourceMeta,
        progress_message: pct >= 99
          ? `Finalizing 4K MP4 (${target.width}×${target.height})…`
          : `Upscaling to ${target.width}×${target.height} (Lanczos 4K)… ${pct}%`,
      });
    });

    const baseURL = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";
    async function loadEngineAsset(url, mime) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not load 4K video engine asset (HTTP ${res.status}).`);
      const blobUrl = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: mime }));
      engineUrls.push(blobUrl);
      return blobUrl;
    }

    emit({ phase: "local", progress: 22, target, sourceMeta, progress_message: "Loading 4K FFmpeg Lanczos engine…" });
    const coreURL = await loadEngineAsset(`${baseURL}/ffmpeg-core.js`, "text/javascript");
    const wasmURL = await loadEngineAsset(`${baseURL}/ffmpeg-core.wasm`, "application/wasm");
    await ffmpeg.load({ coreURL, wasmURL });

    const inExt = (sourceBlob.type || "").toLowerCase().includes("webm") ? "webm" : "mp4";
    const inFile = `upscale-in.${inExt}`;
    const outFile = "upscale-4k.mp4";
    emit({ phase: "local", progress: 26, target, sourceMeta, progress_message: `Preparing ${target.aspectRatio} 4K frame pipeline…` });
    await ffmpeg.writeFile(inFile, await fetchFile(sourceBlob));

    const vfChain = [
      `scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease:flags=lanczos`,
      `pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2:black`,
      ...(detailBoost ? ["unsharp=5:5:0.75:5:5:0.0"] : []),
      "setsar=1",
    ].join(",");

    const commonArgs = [
      "-i", inFile,
      "-vf", vfChain,
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "20",
      "-pix_fmt", "yuv420p",
    ];

    let exitCode = await ffmpeg.exec([
      ...commonArgs,
      "-c:a", "aac",
      "-b:a", "192k",
      "-movflags", "+faststart",
      outFile,
    ]);
    if (exitCode !== 0) {
      exitCode = await ffmpeg.exec([
        ...commonArgs,
        "-an",
        "-movflags", "+faststart",
        outFile,
      ]);
    }
    if (exitCode !== 0) {
      throw new Error(`4K encoding failed with exit code ${exitCode}. Try a shorter clip or check device memory.`);
    }

    const outData = await ffmpeg.readFile(outFile);
    const outBlob = new Blob([outData.buffer], { type: "video/mp4" });
    if (!outBlob || outBlob.size <= 0) {
      throw new Error("4K upscale finished with an empty video file.");
    }

    const outMeta = await probeVideoMetadata(outBlob).catch(() => ({
      width: target.width,
      height: target.height,
      duration: sourceMeta.duration,
    }));

    return {
      videoUrl: URL.createObjectURL(outBlob),
      videoBlob: outBlob,
      mimeType: "video/mp4",
      width: outMeta.width || target.width,
      height: outMeta.height || target.height,
      sourceWidth: sourceMeta.width,
      sourceHeight: sourceMeta.height,
      durationSeconds: outMeta.duration || sourceMeta.duration,
      aspectRatio: target.aspectRatio,
      resolutionLabel: "4K Ultra HD",
      provider: "Local 4K Engine (FFmpeg Lanczos + Detail Boost)",
      fallbackUsed: Boolean(cloudReason),
      fallbackReason: cloudReason,
    };
  } finally {
    if (ffmpeg) {
      try { ffmpeg.terminate(); } catch {}
    }
    for (const u of engineUrls) {
      try { URL.revokeObjectURL(u); } catch {}
    }
  }
}
