import { Capacitor } from "@capacitor/core";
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

export async function studioFetch(input, options = {}) {
  let token = await readToken();
  if (!token && typeof window !== "undefined") {
    token = (window.prompt("Enter your Sanatan Studio access key (STUDIO_ACCESS_TOKEN):") || "").trim();
    if (token) {
      try { await saveToken(token); }
      catch { throw new Error("Could not securely save the Studio access key. Please check app storage."); }
    }
  }
  const headers = new Headers(options.headers || {});
  if (token) headers.set("X-Studio-Access-Token", token);
  return fetch(input, { ...options, headers });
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

export async function studioFetchBlobUrl(input, options = {}) {
  const response = await studioFetch(input, options);
  if (!response.ok) {
    let detail = `Could not download audio (HTTP ${response.status}).`;
    try {
      const data = await response.json();
      detail = formatApiError(data, detail);
    } catch {
      // Ignore non-JSON error responses.
    }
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
];

export const IMAGE_ASPECT_RATIOS = ["9:16", "16:9", "1:1", "4:5"];

export const CAMERA_MOTION_OPTIONS = [
  { id: "dolly_push_in", label: "Dolly Push-In" },
  { id: "pan_left_to_right", label: "Pan Left -> Right" },
  { id: "orbit_around_deity", label: "Orbit Around Deity" },
  { id: "crane_tilt_up", label: "Crane Tilt Up" },
  { id: "gentle_breathing_ambient", label: "Gentle Breathing Ambient" },
];

export const IMAGE_MODEL_CHOICES = [
  { id: "auto", label: "Auto Best (Qwen Image 2512 first -> other configured models)" },
  { id: "qwen_image_2512", label: "Qwen Image 2512 • Hugging Face (High Detail)" },
  { id: "gemini_imagen", label: "Google Imagen 3 / Gemini Image" },
  { id: "nvidia", label: "NVIDIA NIM • FLUX.1-dev (90s High-Precision) -> FLUX.1-schnell" },
  { id: "cloudflare", label: "Cloudflare • FLUX.2-dev" },
  { id: "pollinations", label: "Pollinations AI • GPTImage / FLUX" },
];

export const VIDEO_ENGINE_CHOICES = [
  { id: "auto_cinematic", label: "Auto Cinematic (LTX-2.5 -> Wan 2.2)" },
  { id: "ltx_2_5_motion", label: "LTX-2.5 / LTX-2 (Kling-Class Motion)" },
  { id: "wan_2_2_realism", label: "Wan 2.2 14B (Photoreal Realism)" },
];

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

export async function submitAndPollAnimationJob(endpointUrl, payload, apiBaseUrl, onStatus) {
  const submitRes = await studioFetch(endpointUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const submitData = await submitRes.json().catch(() => ({}));
  if (!submitRes.ok) {
    throw new Error(formatApiError(submitData, `Could not queue AI animation (HTTP ${submitRes.status}).`));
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

  const deadline = Date.now() + 900_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => window.setTimeout(resolve, 1800));
    const pollRes = await studioFetch(pollUrl);
    const job = await pollRes.json().catch(() => ({}));
    if (!pollRes.ok) {
      throw new Error(formatApiError(job, `Could not check animation status (HTTP ${pollRes.status}).`));
    }
    if (onStatus) onStatus(job);
    if (job.status === "succeeded") {
      return job;
    }
    if (job.status === "failed") {
      throw new Error(job.error || job.progress_message || "AI animation failed.");
    }
  }
  throw new Error("AI animation timed out while waiting for the ZeroGPU queue.");
}
