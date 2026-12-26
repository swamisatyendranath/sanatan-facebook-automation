export interface Env {
  STUDIO_KV: KVNamespace;
  AI?: Ai;
  STUDIO_ACCESS_TOKEN?: string;
  GEMINI_API_KEY?: string;
  GEMINI_API_KEYS?: string;
  GEMINI_MODEL?: string;
  GEMINI_TTS_MODEL?: string;
  GEMINI_IMAGE_MODELS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  GOOGLE_DRIVE_TOKEN_SECRET?: string;
  CANVA_CLIENT_ID?: string;
  CANVA_CLIENT_SECRET?: string;
  CANVA_REDIRECT_URI?: string;
  HF_TOKEN?: string;
  HF_TOKENS?: string;
  CF_HF_TOKEN?: string;
  NVIDIA_API_KEY?: string;
  NVIDIA_API_KEYS?: string;
  NVIDIA_IMAGE_MODELS?: string;
  NVIDIA_MAGPIE_ZEROSHOT_URL?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_IMAGE_MODEL?: string;
  POLLINATIONS_API_KEY?: string;
  SONEX_API_KEY?: string;
  SONEX_KEY?: string;
  SONEX_LABS_API_KEY?: string;
  VOICE_CLONE_API_URL?: string;
  VOICE_CLONE_SPACE_ID?: string;
  ACESTEP_API_BASE_URL?: string;
  ACESTEP_API_KEY?: string;
  ACESTEP_SPACE_ID?: string;
  ACESTEP_SPACES?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_REPO?: string;
  STUDIO_CORS_ORIGINS?: string;
}

export interface ProjectRecord {
  id: string;
  title: string;
  topic: string;
  format: "reel" | "youtube";
  language: "Hindi" | "English" | "Hinglish";
  style: string;
  duration_seconds: number;
  status: string;
  created_at: string;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
  }
}

const ORIGIN_REGEX =
  /^https?:\/\/([a-z0-9-]+\.github\.io|[a-z0-9-]+\.hf\.space|[a-z0-9-]+\.workers\.dev|swamisatyendranath\.in|www\.swamisatyendranath\.in|localhost(:\d+)?|127\.0\.0\.1(:\d+)?)$/;

const STATIC_ORIGINS = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:7860",
  "http://127.0.0.1:7860",
  "https://swamisatyendranath.in",
  "https://www.swamisatyendranath.in",
  "https://swamisatyendranath.github.io",
  "https://localhost",
  "http://localhost",
  "capacitor://localhost",
  "ionic://localhost",
]);

export function isAllowedOriginValue(rawOrigin: string, env: Env): string | null {
  const origin = (rawOrigin || "").trim().replace(/\/+$/, "");
  if (!origin) return null;
  if (STATIC_ORIGINS.has(origin) || ORIGIN_REGEX.test(origin)) {
    return origin;
  }
  const extra = (env.STUDIO_CORS_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  if (extra.includes(origin)) {
    return origin;
  }
  return null;
}

export function resolveCorsOrigin(request: Request, env: Env): string | null {
  return isAllowedOriginValue(request.headers.get("Origin") || "", env);
}

export function corsHeaders(request: Request, env: Env): Record<string, string> {
  const allowed = resolveCorsOrigin(request, env);
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Studio-Access-Token, X-Sonex-Api-Key",
    "Access-Control-Expose-Headers": "Content-Disposition, X-Extracted-Filename",
    Vary: "Origin",
  };
  if (allowed) {
    headers["Access-Control-Allow-Origin"] = allowed;
  }
  return headers;
}

export function jsonResponse(
  data: unknown,
  status = 200,
  request?: Request,
  env?: Env,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    ...(request && env ? corsHeaders(request, env) : {}),
    ...extraHeaders,
  };
  return new Response(JSON.stringify(data), { status, headers });
}

export function htmlResponse(
  html: string,
  status = 200,
  request?: Request,
  env?: Env,
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "text/html; charset=utf-8",
    ...(request && env ? corsHeaders(request, env) : {}),
  };
  return new Response(html, { status, headers });
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

export function splitKeyList(...values: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  for (const rawVal of values) {
    if (!rawVal) continue;
    const trimmedVal = String(rawVal).trim();
    if (!trimmedVal) continue;

    let candidates: string[] | null = null;
    if (trimmedVal.startsWith("[") && trimmedVal.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmedVal);
        if (Array.isArray(parsed)) {
          candidates = parsed.map((item) => (typeof item === "string" || typeof item === "number" ? String(item) : ""));
        }
      } catch {
        // Fall back to delimiter-based splitting if the string is not valid JSON.
      }
    }

    if (!candidates) {
      candidates = trimmedVal.split(/[,;\r\n\s]+/);
    }

    for (const item of candidates) {
      const cleaned = item.trim();
      if (cleaned) seen.add(cleaned);
    }
  }
  return Array.from(seen);
}

export function timestampedMediaFilename(
  prefix: string,
  slugSource: string | null | undefined,
  ext: string,
  fallback = "media",
): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}_${pad(now.getUTCHours())}-${pad(now.getUTCMinutes())}-${pad(now.getUTCSeconds())}`;
  const cleanPrefix = (prefix || "Sanatan").replace(/[^\w-]+/g, "").slice(0, 32) || "Sanatan";
  const cleanExt = (ext || "bin").replace(/^\.+/, "").replace(/[^A-Za-z0-9]/g, "") || "bin";
  const rawSlug = (slugSource || "").trim();
  if (rawSlug) {
    const slug = rawSlug
      .normalize("NFC")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\p{L}\p{N}_-]+/gu, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .slice(0, 44) || fallback;
    return `${cleanPrefix}_${slug}_${stamp}.${cleanExt}`;
  }
  return `${cleanPrefix}_${stamp}.${cleanExt}`;
}

export function contentDispositionHeader(filename: string, inline = true): string {
  const mode = inline ? "inline" : "attachment";
  const asciiName = (filename || "sanatan-media.bin").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "sanatan-media.bin";
  const utf8Quoted = encodeURIComponent(filename || asciiName);
  return `${mode}; filename="${asciiName}"; filename*=UTF-8''${utf8Quoted}`;
}

export function arrayBufferToBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.includes(",") ? b64.split(",", 2)[1] : b64;
  const binary = atob(clean.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function decodeBase64ImageDataUrl(dataUrl: string, maxBytes = 12_000_000): { bytes: Uint8Array; mimeType: string; b64: string } {
  const cleaned = (dataUrl || "").trim();
  if (!cleaned.startsWith("data:image/") || !cleaned.includes(";base64,")) {
    throw new HttpError(422, "Image data must be a valid base64 data:image/... URI.");
  }
  const [header, b64] = cleaned.split(";base64,", 2);
  const mimeType = header.slice(5).trim() || "image/png";
  const bytes = base64ToUint8Array(b64);
  if (!bytes.length || bytes.length > maxBytes) {
    throw new HttpError(413, `Image payload must be between 1 byte and ${Math.floor(maxBytes / (1024 * 1024))} MB.`);
  }
  return { bytes, mimeType, b64: b64.trim() };
}

export function detectImageMime(bytes: Uint8Array, fallback = "image/jpeg"): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "image/webp";
  }
  return fallback;
}

export async function kvGetJson<T>(kv: KVNamespace, key: string, fallback: T): Promise<T> {
  const raw = await kv.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function kvPutJson(kv: KVNamespace, key: string, value: unknown, ttlSeconds?: number): Promise<void> {
  const opts = ttlSeconds ? { expirationTtl: ttlSeconds } : undefined;
  await kv.put(key, JSON.stringify(value), opts);
}
