import { decryptSecret, encryptSecret } from "./drive.js";
import {
  Env,
  HttpError,
  arrayBufferToBase64,
  base64ToUint8Array,
  contentDispositionHeader,
  corsHeaders,
  detectImageMime,
  isAllowedOriginValue,
  jsonResponse,
  kvGetJson,
  kvPutJson,
  timestampedMediaFilename,
} from "./types.js";

const CANVA_AUTH_URL = "https://www.canva.com/api/oauth/authorize";
const CANVA_API_BASE = "https://api.canva.com/rest/v1";
const CANVA_TOKEN_URL = `${CANVA_API_BASE}/oauth/token`;
const CANVA_REVOKE_URL = `${CANVA_API_BASE}/oauth/revoke`;

const DEFAULT_CANVA_REDIRECT_URI = "https://sanatan-studio-backend.swamisatyendranath.workers.dev/api/canva/auth/callback";
const DEFAULT_FRONTEND_URL = "https://swamisatyendranath.github.io/sanatan-facebook-automation/";

export const CANVA_CORE_SCOPES = [
  "asset:read",
  "asset:write",
  "design:content:read",
  "design:content:write",
  "design:meta:read",
  "profile:read",
].join(" ");

export const CANVA_SCOPES = [
  "asset:read",
  "asset:write",
  "brandtemplate:content:read",
  "brandtemplate:meta:read",
  "design:content:read",
  "design:content:write",
  "design:meta:read",
  "design:meta:write",
  "folder:read",
  "folder:write",
  "profile:read",
].join(" ");

const KV_CANVA_INTEGRATION = "canva:integration";
const KV_CANVA_PKCE_PREFIX = "canva:pkce:";
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

interface CanvaIntegration {
  encrypted_access_token: string;
  encrypted_refresh_token: string;
  token_expiry: number;
  scope: string;
  profile_name: string;
  user_id?: string;
  connected_at: string;
  updated_at: string;
}

interface CanvaPkceState {
  code_verifier: string;
  return_url: string;
  return_origin?: string;
  redirect_uri: string;
  created_at: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return arrayBufferToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  return arrayBufferToBase64(bytes);
}

function getCanvaCredentials(env: Env): { clientId: string; clientSecret: string } {
  const clientId = (env.CANVA_CLIENT_ID || "").replace(/[\r\n\s]+/g, "").trim();
  const clientSecret = (env.CANVA_CLIENT_SECRET || "").replace(/[\r\n\s]+/g, "").trim();
  return { clientId, clientSecret };
}

export function canvaConfigured(env: Env): boolean {
  const { clientId, clientSecret } = getCanvaCredentials(env);
  return Boolean(clientId && clientSecret);
}

export function resolveCanvaRedirectUri(request: Request, env: Env): string {
  const explicit = (env.CANVA_REDIRECT_URI || "").trim();
  if (explicit) return explicit;
  const reqUrl = new URL(request.url);
  if (reqUrl.hostname.endsWith(".workers.dev")) {
    return `${reqUrl.origin}/api/canva/auth/callback`;
  }
  return DEFAULT_CANVA_REDIRECT_URI;
}

function sanitizeReturnUrl(rawUrl: string, env: Env): string | null {
  try {
    const parsed = new URL(rawUrl);
    const allowedOrigin = isAllowedOriginValue(parsed.origin, env);
    if (!allowedOrigin) return null;
    const path = parsed.pathname || "/";
    return `${allowedOrigin}${path.startsWith("/") ? path : `/${path}`}`;
  } catch {
    return null;
  }
}

function appendQueryParam(baseUrl: string, key: string, value: string): string {
  const u = new URL(baseUrl);
  u.searchParams.set(key, value);
  return u.toString();
}

function resolveFrontendReturnUrl(request: Request, url: URL, env: Env): string {
  const returnTo = sanitizeReturnUrl(url.searchParams.get("return_to") || "", env);
  if (returnTo) return returnTo;

  const qOrigin = isAllowedOriginValue(url.searchParams.get("origin") || "", env);
  if (qOrigin) {
    return qOrigin.includes("github.io") ? `${qOrigin}/sanatan-facebook-automation/` : `${qOrigin}/`;
  }

  const referer = request.headers.get("Referer") || "";
  const refUrl = sanitizeReturnUrl(referer, env);
  if (refUrl) return refUrl;

  return DEFAULT_FRONTEND_URL;
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
}

async function generatePkcePair(): Promise<{ verifier: string; challenge: string; state: string }> {
  const verifierBytes = crypto.getRandomValues(new Uint8Array(48));
  const verifier = bytesToBase64Url(verifierBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = bytesToBase64Url(new Uint8Array(digest));
  const stateBytes = crypto.getRandomValues(new Uint8Array(24));
  const state = Array.from(stateBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return { verifier, challenge, state };
}

async function fetchCanvaProfile(accessToken: string): Promise<{ displayName: string; userId?: string }> {
  try {
    const profileResp = await fetch(`${CANVA_API_BASE}/users/me/profile`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (profileResp.ok) {
      const data = (await profileResp.json()) as { profile?: { display_name?: string } };
      const displayName = String(data?.profile?.display_name || "").trim();
      if (displayName) {
        return { displayName };
      }
    }
  } catch {
    // try fallback endpoint
  }
  try {
    const meResp = await fetch(`${CANVA_API_BASE}/users/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (meResp.ok) {
      const data = (await meResp.json()) as {
        team_user?: { user_id?: string; display_name?: string };
        user_id?: string;
        display_name?: string;
      };
      return {
        displayName: String(data?.team_user?.display_name || data?.display_name || "Canva Pro User").trim(),
        userId: String(data?.team_user?.user_id || data?.user_id || "").trim() || undefined,
      };
    }
  } catch {
    // ignore profile lookup error
  }
  return { displayName: "Canva Pro User" };
}

async function refreshCanvaToken(env: Env, current: CanvaIntegration): Promise<{ accessToken: string; integration: CanvaIntegration }> {
  const { clientId, clientSecret } = getCanvaCredentials(env);
  if (!clientId || !clientSecret) {
    throw new HttpError(503, "Canva credentials (CANVA_CLIENT_ID / CANVA_CLIENT_SECRET) are not configured.");
  }
  if (!current.encrypted_refresh_token) {
    throw new HttpError(401, "Canva refresh token is missing. Please reconnect Canva Pro.");
  }
  const refreshToken = await decryptSecret(env, current.encrypted_refresh_token);
  const resp = await fetch(CANVA_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(clientId, clientSecret),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    if (resp.status === 400 || resp.status === 401) {
      await env.STUDIO_KV.delete(KV_CANVA_INTEGRATION);
      throw new HttpError(401, `Canva session expired (${resp.status}). Please reconnect Canva Pro.`);
    }
    throw new HttpError(502, `Canva token refresh failed (HTTP ${resp.status}): ${errText.slice(0, 200)}`);
  }
  const data = (await resp.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!data.access_token) {
    throw new HttpError(502, "Canva refresh response did not include access_token.");
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const updated: CanvaIntegration = {
    ...current,
    encrypted_access_token: await encryptSecret(env, data.access_token),
    encrypted_refresh_token: data.refresh_token
      ? await encryptSecret(env, data.refresh_token)
      : current.encrypted_refresh_token,
    token_expiry: nowSec + Number(data.expires_in || 14400),
    scope: data.scope || current.scope || CANVA_SCOPES,
    updated_at: new Date().toISOString(),
  };
  await kvPutJson(env.STUDIO_KV, KV_CANVA_INTEGRATION, updated);
  return { accessToken: data.access_token, integration: updated };
}

async function getValidCanvaAccessToken(
  env: Env,
  forceRefresh = false,
): Promise<{ accessToken: string; integration: CanvaIntegration }> {
  const row = await kvGetJson<CanvaIntegration | null>(env.STUDIO_KV, KV_CANVA_INTEGRATION, null);
  if (!row || (!row.encrypted_access_token && !row.encrypted_refresh_token)) {
    throw new HttpError(401, "Canva Pro is not connected yet. Click Connect Canva Pro to authorize.");
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (!forceRefresh && row.encrypted_access_token && Number(row.token_expiry || 0) > nowSec + 120) {
    try {
      const accessToken = await decryptSecret(env, row.encrypted_access_token);
      if (accessToken) return { accessToken, integration: row };
    } catch {
      // fall through to refresh
    }
  }
  return refreshCanvaToken(env, row);
}

async function canvaApiFetch(
  env: Env,
  apiPath: string,
  init: RequestInit = {},
): Promise<{ response: Response; accessToken: string; integration: CanvaIntegration }> {
  let { accessToken, integration } = await getValidCanvaAccessToken(env, false);
  const url = apiPath.startsWith("http") ? apiPath : `${CANVA_API_BASE}${apiPath}`;
  let resp = await fetch(url, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (resp.status === 401) {
    const refreshed = await getValidCanvaAccessToken(env, true);
    accessToken = refreshed.accessToken;
    integration = refreshed.integration;
    resp = await fetch(url, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${accessToken}`,
      },
    });
  }
  return { response: resp, accessToken, integration };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function parseErrorDetail(resp: Response, fallback: string): Promise<string> {
  const txt = await resp.text().catch(() => "");
  try {
    const parsed = JSON.parse(txt) as {
      message?: string;
      error?: string;
      error_description?: string;
      code?: string;
    };
    const parts = [parsed.code || parsed.error, parsed.error_description || parsed.message].filter(Boolean);
    return parts.join(": ") || txt.slice(0, 240) || fallback;
  } catch {
    return txt.slice(0, 240) || fallback;
  }
}

async function resolveSourceToBytes(source: string): Promise<Uint8Array> {
  if (source.startsWith("data:") && source.includes(";base64,")) {
    return base64ToUint8Array(source.split(";base64,", 2)[1]);
  }
  if (/^https?:\/\//i.test(source)) {
    const fetched = await fetch(source);
    if (!fetched.ok) throw new HttpError(422, `Could not download asset image (HTTP ${fetched.status}).`);
    return new Uint8Array(await fetched.arrayBuffer());
  }
  throw new HttpError(422, "Invalid image_data / image_url for Canva design creation.");
}

async function createCanvaDesignFromAsset(
  env: Env,
  opts: {
    width: number;
    height: number;
    title: string;
    assetId?: string;
  },
): Promise<ReturnType<typeof normalizeDesignItem>> {
  const createPayload: Record<string, unknown> = {
    design_type: {
      type: "custom",
      width: opts.width,
      height: opts.height,
    },
    title: opts.title,
  };
  if (opts.assetId) {
    createPayload.asset_id = opts.assetId;
  }
  const { response } = await canvaApiFetch(env, "/designs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(createPayload),
  });
  if (!response.ok) {
    const detail = await parseErrorDetail(response, `Canva design creation failed (HTTP ${response.status}).`);
    throw new HttpError(response.status >= 400 && response.status < 500 ? response.status : 502, detail);
  }
  const data = (await response.json()) as { design?: Record<string, unknown> };
  return normalizeDesignItem(data.design || {});
}

async function exportCanvaDesignAndPoll(
  env: Env,
  designId: string,
  body: Record<string, unknown>,
): Promise<{
  export_id: string;
  design_id: string;
  status: "success";
  format: "png" | "jpg" | "mp4";
  urls: string[];
  download_url: string;
  proxy_download_path: string;
}> {
  const rawFormat = String(body.format || "png").trim().toLowerCase();
  const formatType: "png" | "jpg" | "mp4" =
    rawFormat === "jpg" || rawFormat === "jpeg" ? "jpg" : rawFormat === "mp4" ? "mp4" : "png";

  let formatObj: Record<string, unknown>;
  if (formatType === "jpg") {
    formatObj = {
      type: "jpg",
      quality: Math.max(1, Math.min(100, Math.round(Number(body.quality || 95)))),
    };
  } else if (formatType === "mp4") {
    const orientation = String(body.orientation || "horizontal").toLowerCase();
    const quality =
      typeof body.quality === "string" && body.quality.trim()
        ? body.quality.trim()
        : orientation === "vertical"
          ? "vertical_1080p"
          : "horizontal_1080p";
    formatObj = { type: "mp4", quality };
  } else {
    formatObj = { type: "png" };
    if (Number.isFinite(Number(body.width)) && Number(body.width) >= 40) {
      formatObj.width = Math.min(25000, Math.round(Number(body.width)));
    }
    if (Number.isFinite(Number(body.height)) && Number(body.height) >= 40) {
      formatObj.height = Math.min(25000, Math.round(Number(body.height)));
    }
  }

  const { response: startResp } = await canvaApiFetch(env, "/exports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      design_id: designId,
      format: formatObj,
    }),
  });

  if (!startResp.ok) {
    const detail = await parseErrorDetail(startResp, `Canva export request failed (HTTP ${startResp.status}).`);
    throw new HttpError(startResp.status >= 400 && startResp.status < 500 ? startResp.status : 502, detail);
  }

  const startData = (await startResp.json()) as {
    job?: {
      id?: string;
      status?: string;
      urls?: string[];
      error?: { message?: string; code?: string };
    };
  };

  let job = startData.job;
  const exportId = String(job?.id || "");
  if (!exportId) {
    throw new HttpError(502, "Canva export response missing job id.");
  }

  for (let attempt = 0; attempt < 30 && job?.status === "in_progress"; attempt += 1) {
    await sleep(1400);
    const { response: pollResp } = await canvaApiFetch(env, `/exports/${encodeURIComponent(exportId)}`, {
      method: "GET",
    });
    if (!pollResp.ok) {
      const detail = await parseErrorDetail(pollResp, `Canva export status poll failed (HTTP ${pollResp.status}).`);
      throw new HttpError(502, detail);
    }
    const pollData = (await pollResp.json()) as typeof startData;
    job = pollData.job;
  }

  if (job?.status === "failed") {
    throw new HttpError(502, job.error?.message || "Canva design export failed.");
  }
  const urls = Array.isArray(job?.urls) ? job.urls : [];
  if (job?.status !== "success" || !urls.length) {
    throw new HttpError(504, "Timed out waiting for Canva export download URL.");
  }

  const downloadUrl = String(urls[0]);
  const proxyDownloadPath = `/api/canva/exports/proxy?url=${encodeURIComponent(downloadUrl)}&ext=${encodeURIComponent(formatType)}`;
  return {
    export_id: exportId,
    design_id: designId,
    status: "success",
    format: formatType,
    urls,
    download_url: downloadUrl,
    proxy_download_path: proxyDownloadPath,
  };
}

async function resolveAssetUploadPayload(request: Request): Promise<{ bytes: Uint8Array; name: string }> {
  const ct = (request.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("multipart/form-data")) {
    const form = await request.formData();
    const fileEntry = form.get("file");
    if (!fileEntry || typeof fileEntry === "string") {
      throw new HttpError(422, "Upload form requires a binary file field.");
    }
    const file = fileEntry as File;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, "Asset size must be between 1 byte and 25 MB.");
    }
    const name = String(form.get("name") || form.get("title") || file.name || "").trim() ||
      timestampedMediaFilename("SanatanAsset", "upload", "png");
    return { bytes, name };
  }

  const body = (await request.json()) as Record<string, unknown>;
  const source = String(body.image_data || body.asset_data || body.media_data || body.image_url || body.url || "").trim();
  const explicitName = String(body.name || body.title || body.file_name || "").trim();
  if (!source) {
    throw new HttpError(422, "Asset payload (image_data, asset_data, or image_url) is required.");
  }

  if (source.startsWith("data:") && source.includes(";base64,")) {
    const [header, b64] = source.split(";base64,", 2);
    const mime = header.slice(5).toLowerCase();
    const bytes = base64ToUint8Array(b64);
    if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, "Asset size must be between 1 byte and 25 MB.");
    }
    const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : mime.includes("mp4") ? "mp4" : "png";
    return {
      bytes,
      name: explicitName || timestampedMediaFilename("SanatanCanva", "studio-asset", ext),
    };
  }

  if (/^https?:\/\//i.test(source)) {
    const fetched = await fetch(source);
    if (!fetched.ok) {
      throw new HttpError(422, `Could not download source asset URL (HTTP ${fetched.status}).`);
    }
    const bytes = new Uint8Array(await fetched.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, "Downloaded asset size must be between 1 byte and 25 MB.");
    }
    const mime = fetched.headers.get("content-type") || detectImageMime(bytes, "image/png");
    const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : mime.includes("mp4") ? "mp4" : "png";
    return {
      bytes,
      name: explicitName || timestampedMediaFilename("SanatanCanva", "studio-asset", ext),
    };
  }

  throw new HttpError(422, "Unsupported asset format. Pass a base64 data URI, HTTPS URL, or multipart file.");
}

function safeCanvaAssetName(rawName: string): string {
  const cleaned = String(rawName || "").trim() || "sanatan-asset.png";
  const dotIdx = cleaned.lastIndexOf(".");
  const ext = dotIdx > 0 ? cleaned.slice(dotIdx).replace(/[^A-Za-z0-9.]/g, "").slice(0, 6) || ".png" : ".png";
  const rawStem = dotIdx > 0 ? cleaned.slice(0, dotIdx) : cleaned;
  // Canva Asset-Upload-Metadata name_base64 strictly enforces <= 50 UTF-8 bytes
  const asciiStem = rawStem
    .replace(/[^\x20-\x7E]+/g, "-")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const maxStemBytes = Math.max(8, 44 - ext.length);
  const stem = (asciiStem || "sanatan-asset").slice(0, maxStemBytes).replace(/-+$/g, "") || "sanatan-asset";
  return `${stem}${ext}`;
}

async function uploadAssetAndPoll(
  env: Env,
  bytes: Uint8Array,
  name: string,
): Promise<{
  asset_id: string;
  asset: Record<string, unknown>;
  job_id: string;
  thumbnail_url: string | null;
}> {
  const safeName = safeCanvaAssetName(name);
  const metadataHeader = JSON.stringify({ name_base64: utf8ToBase64(safeName) });

  const { response: startResp } = await canvaApiFetch(env, "/asset-uploads", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Asset-Upload-Metadata": metadataHeader,
    },
    body: bytes,
  });

  if (!startResp.ok) {
    const detail = await parseErrorDetail(startResp, `Canva asset upload failed (HTTP ${startResp.status}).`);
    throw new HttpError(startResp.status >= 400 && startResp.status < 500 ? startResp.status : 502, detail);
  }

  const startData = (await startResp.json()) as {
    job?: {
      id?: string;
      status?: string;
      asset?: Record<string, unknown> & { id?: string; thumbnail?: { url?: string } };
      error?: { message?: string; code?: string };
    };
  };

  let job = startData.job;
  const jobId = String(job?.id || "");
  if (!jobId) {
    throw new HttpError(502, "Canva asset upload response missing job id.");
  }

  for (let attempt = 0; attempt < 24 && job?.status === "in_progress"; attempt += 1) {
    await sleep(1250);
    const { response: pollResp } = await canvaApiFetch(env, `/asset-uploads/${encodeURIComponent(jobId)}`, {
      method: "GET",
    });
    if (!pollResp.ok) {
      const detail = await parseErrorDetail(pollResp, `Canva upload status poll failed (HTTP ${pollResp.status}).`);
      throw new HttpError(502, detail);
    }
    const pollData = (await pollResp.json()) as typeof startData;
    job = pollData.job;
  }

  if (job?.status === "failed") {
    throw new HttpError(502, job.error?.message || "Canva asset upload job failed.");
  }
  if (job?.status !== "success" || !job.asset?.id) {
    throw new HttpError(504, "Timed out waiting for Canva asset upload completion.");
  }

  return {
    asset_id: String(job.asset.id),
    asset: job.asset,
    job_id: jobId,
    thumbnail_url: job.asset.thumbnail?.url ? String(job.asset.thumbnail.url) : null,
  };
}

function resolveDesignDimensions(body: Record<string, unknown>): { width: number; height: number; preset: string } {
  const preset = String(body.preset || body.format || "thumbnail").trim().toLowerCase();
  const rawW = Number(body.width);
  const rawH = Number(body.height);
  if (Number.isFinite(rawW) && Number.isFinite(rawH) && rawW >= 40 && rawH >= 40) {
    return {
      width: Math.min(8000, Math.max(40, Math.round(rawW))),
      height: Math.min(8000, Math.max(40, Math.round(rawH))),
      preset: preset || "custom",
    };
  }
  if (preset === "youtube" || preset === "video" || preset === "landscape" || preset === "1920x1080") {
    return { width: 1920, height: 1080, preset: "youtube" };
  }
  if (preset === "shorts" || preset === "reel" || preset === "vertical" || preset === "1080x1920") {
    return { width: 1080, height: 1920, preset: "shorts" };
  }
  if (preset === "square" || preset === "1080x1080") {
    return { width: 1080, height: 1080, preset: "square" };
  }
  return { width: 1280, height: 720, preset: "thumbnail" };
}

function normalizeDesignItem(item: Record<string, unknown>) {
  const urls = (item.urls || {}) as { edit_url?: string; view_url?: string };
  const thumb = (item.thumbnail || {}) as { url?: string; width?: number; height?: number };
  return {
    id: String(item.id || ""),
    title: String(item.title || "Untitled Canva Design"),
    edit_url: String(urls.edit_url || ""),
    view_url: String(urls.view_url || ""),
    thumbnail_url: String(thumb.url || ""),
    width: thumb.width ? Number(thumb.width) : null,
    height: thumb.height ? Number(thumb.height) : null,
    created_at: item.created_at ?? null,
    updated_at: item.updated_at ?? null,
    urls,
    thumbnail: item.thumbnail ?? null,
  };
}

export async function handleCanvaRoutes(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // 1. OAuth 2.0 PKCE Login Initiation
  if (path === "/api/canva/auth/login" && method === "GET") {
    const returnUrl = resolveFrontendReturnUrl(request, url, env);
    const redirectUri = resolveCanvaRedirectUri(request, env);
    const { clientId } = getCanvaCredentials(env);

    if (!canvaConfigured(env)) {
      if ((url.searchParams.get("format") || "") === "json" || (request.headers.get("Accept") || "").includes("application/json")) {
        throw new HttpError(503, "Canva Connect OAuth is not configured yet. Set CANVA_CLIENT_ID and CANVA_CLIENT_SECRET in Cloudflare Worker Secrets.");
      }
      return Response.redirect(
        appendQueryParam(returnUrl, "canva_error", "Canva credentials (CANVA_CLIENT_ID / CANVA_CLIENT_SECRET) are not configured on the Worker yet."),
        302,
      );
    }

    const { verifier, challenge, state } = await generatePkcePair();
    const pkceState: CanvaPkceState = {
      code_verifier: verifier,
      return_url: returnUrl,
      redirect_uri: redirectUri,
      created_at: Date.now(),
    };
    await kvPutJson(env.STUDIO_KV, `${KV_CANVA_PKCE_PREFIX}${state}`, pkceState, 600);

    const scopeMode = (url.searchParams.get("scope") || "").trim().toLowerCase();
    const requestedScopes = scopeMode === "core" ? CANVA_CORE_SCOPES : CANVA_SCOPES;

    const authParams = new URLSearchParams({
      code_challenge_method: "S256",
      code_challenge: challenge,
      scope: requestedScopes,
      response_type: "code",
      client_id: clientId,
      state,
      redirect_uri: redirectUri,
    });
    const authUrl = `${CANVA_AUTH_URL}?${authParams.toString()}`;

    if ((url.searchParams.get("format") || "") === "json") {
      return jsonResponse({ auth_url: authUrl, redirect_uri: redirectUri, scopes: requestedScopes }, 200, request, env);
    }
    return Response.redirect(authUrl, 302);
  }

  // 2. OAuth 2.0 PKCE Callback
  if (path === "/api/canva/auth/callback" && method === "GET") {
    const errParam = (url.searchParams.get("error") || "").trim();
    const errDesc = (url.searchParams.get("error_description") || "").trim();
    const code = (url.searchParams.get("code") || "").trim();
    const state = (url.searchParams.get("state") || "").trim();

    let pkceState: CanvaPkceState | null = null;
    if (state) {
      pkceState = await kvGetJson<CanvaPkceState | null>(env.STUDIO_KV, `${KV_CANVA_PKCE_PREFIX}${state}`, null);
      await env.STUDIO_KV.delete(`${KV_CANVA_PKCE_PREFIX}${state}`);
    }

    const returnUrl = pkceState?.return_url || (pkceState?.return_origin ? `${pkceState.return_origin}/` : DEFAULT_FRONTEND_URL);

    if (errParam || errDesc) {
      const errMsg = errParam && errDesc && errDesc !== errParam
        ? `${errParam}: ${errDesc}`
        : (errDesc || errParam || "Canva authorization cancelled.");
      return Response.redirect(appendQueryParam(returnUrl, "canva_error", errMsg), 302);
    }

    if (!code || !state || !pkceState?.code_verifier) {
      return Response.redirect(
        appendQueryParam(returnUrl, "canva_error", "Invalid or expired Canva PKCE session. Please click Connect Canva Pro again."),
        302,
      );
    }

    const { clientId, clientSecret } = getCanvaCredentials(env);
    if (!clientId || !clientSecret) {
      return Response.redirect(appendQueryParam(returnUrl, "canva_error", "Canva client credentials missing on backend."), 302);
    }

    const redirectUri = pkceState.redirect_uri || resolveCanvaRedirectUri(request, env);
    const tokenResp = await fetch(CANVA_TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: basicAuthHeader(clientId, clientSecret),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code_verifier: pkceState.code_verifier,
        code,
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenResp.ok) {
      const detail = await parseErrorDetail(tokenResp, `Canva token exchange failed (HTTP ${tokenResp.status}).`);
      return Response.redirect(appendQueryParam(returnUrl, "canva_error", detail), 302);
    }

    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    if (!tokenData.access_token) {
      return Response.redirect(appendQueryParam(returnUrl, "canva_error", "Canva token exchange did not return an access_token."), 302);
    }

    const profile = await fetchCanvaProfile(tokenData.access_token);
    const nowSec = Math.floor(Date.now() / 1000);
    const nowIso = new Date().toISOString();

    const record: CanvaIntegration = {
      encrypted_access_token: await encryptSecret(env, tokenData.access_token),
      encrypted_refresh_token: tokenData.refresh_token ? await encryptSecret(env, tokenData.refresh_token) : "",
      token_expiry: nowSec + Number(tokenData.expires_in || 14400),
      scope: tokenData.scope || CANVA_SCOPES,
      profile_name: profile.displayName || "Canva Pro User",
      user_id: profile.userId,
      connected_at: nowIso,
      updated_at: nowIso,
    };

    await kvPutJson(env.STUDIO_KV, KV_CANVA_INTEGRATION, record);
    return Response.redirect(appendQueryParam(returnUrl, "canva_connected", "true"), 302);
  }

  // 3. Status (Auto-refreshes expired token & returns profile name)
  if (path === "/api/canva/status" && method === "GET") {
    const configured = canvaConfigured(env);
    const redirectUri = resolveCanvaRedirectUri(request, env);
    const row = await kvGetJson<CanvaIntegration | null>(env.STUDIO_KV, KV_CANVA_INTEGRATION, null);

    if (!configured || !row || (!row.encrypted_access_token && !row.encrypted_refresh_token)) {
      return jsonResponse(
        {
          configured,
          connected: false,
          profile_name: "",
          display_name: "",
          redirect_uri: redirectUri,
          scopes: CANVA_SCOPES,
        },
        200,
        request,
        env,
      );
    }

    try {
      const { accessToken, integration } = await getValidCanvaAccessToken(env, false);
      let profileName = integration.profile_name || "";
      let userId = integration.user_id || "";
      if (!profileName || profileName === "Canva Pro User") {
        const fetched = await fetchCanvaProfile(accessToken);
        profileName = fetched.displayName || "Canva Pro User";
        userId = fetched.userId || userId;
        if (profileName !== integration.profile_name) {
          await kvPutJson(env.STUDIO_KV, KV_CANVA_INTEGRATION, {
            ...integration,
            profile_name: profileName,
            user_id: userId || undefined,
            updated_at: new Date().toISOString(),
          });
        }
      }
      return jsonResponse(
        {
          configured,
          connected: true,
          profile_name: profileName,
          display_name: profileName,
          user_id: userId || null,
          token_expiry: integration.token_expiry,
          scopes: integration.scope || CANVA_SCOPES,
          redirect_uri: redirectUri,
        },
        200,
        request,
        env,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse(
        {
          configured,
          connected: false,
          profile_name: "",
          display_name: "",
          redirect_uri: redirectUri,
          scopes: CANVA_SCOPES,
          error: msg,
        },
        200,
        request,
        env,
      );
    }
  }

  // 4. Disconnect
  if (path === "/api/canva/disconnect" && method === "POST") {
    const row = await kvGetJson<CanvaIntegration | null>(env.STUDIO_KV, KV_CANVA_INTEGRATION, null);
    if (row && canvaConfigured(env)) {
      const { clientId, clientSecret } = getCanvaCredentials(env);
      try {
        const refreshToken = row.encrypted_refresh_token ? await decryptSecret(env, row.encrypted_refresh_token) : "";
        if (refreshToken) {
          await fetch(CANVA_REVOKE_URL, {
            method: "POST",
            headers: {
              Authorization: basicAuthHeader(clientId, clientSecret),
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({ token: refreshToken }),
          });
        }
      } catch {
        // best-effort revoke
      }
    }
    await env.STUDIO_KV.delete(KV_CANVA_INTEGRATION);
    return jsonResponse({ connected: false, disconnected: true }, 200, request, env);
  }

  // 5. Upload Asset to Canva + Poll Job
  if (path === "/api/canva/assets/upload" && method === "POST") {
    const { bytes, name } = await resolveAssetUploadPayload(request);
    const uploaded = await uploadAssetAndPoll(env, bytes, name);
    return jsonResponse(uploaded, 200, request, env);
  }

  // 6. Create Canva Design (Thumbnail 1280x720, YouTube 1920x1080, Shorts 1080x1920)
  if (path === "/api/canva/designs/create" && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    const dims = resolveDesignDimensions(body);
    const title = String(body.title || `Sanatan Studio ${dims.preset === "youtube" ? "Video" : dims.preset === "shorts" ? "Short" : "Thumbnail"}`)
      .trim()
      .slice(0, 255);

    let assetId = String(body.asset_id || "").trim();
    if (!assetId && (body.image_data || body.asset_data || body.image_url)) {
      const source = String(body.image_data || body.asset_data || body.image_url || "").trim();
      const bytes = await resolveSourceToBytes(source);
      const uploadName = String(body.asset_name || title || "sanatan-frame").trim() + ".png";
      const uploaded = await uploadAssetAndPoll(env, bytes, uploadName);
      assetId = uploaded.asset_id;
    }

    const normalized = await createCanvaDesignFromAsset(env, {
      width: dims.width,
      height: dims.height,
      title,
      assetId: assetId || undefined,
    });
    return jsonResponse(
      {
        design: normalized,
        design_id: normalized.id,
        edit_url: normalized.edit_url,
        view_url: normalized.view_url,
        thumbnail_url: normalized.thumbnail_url,
        asset_id: assetId || null,
        width: dims.width,
        height: dims.height,
        preset: dims.preset,
      },
      200,
      request,
      env,
    );
  }

  // 6b. 1-Click Automatic Canva Pro Thumbnail (Upload -> Create/Autofill -> Export PNG/JPG)
  if (path === "/api/canva/auto-thumbnail" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const rawTitle = String(body.title || body.hindi_title || body.project_title || "Sanatan Studio Thumbnail").trim();
    const title = rawTitle.slice(0, 255) || "Sanatan Studio Thumbnail";
    const dims = resolveDesignDimensions({ ...body, preset: body.preset || "thumbnail" });
    const rawFmt = String(body.format || "png").trim().toLowerCase();
    const formatType = rawFmt === "jpg" || rawFmt === "jpeg" ? "jpg" : "png";

    let assetId = String(body.asset_id || "").trim();
    if (!assetId) {
      const source = String(body.image_data || body.asset_data || body.image_url || "").trim();
      if (!source) {
        throw new HttpError(422, "Thumbnail image (image_data, asset_data, image_url, or asset_id) is required.");
      }
      const bytes = await resolveSourceToBytes(source);
      const uploadName = timestampedMediaFilename("CanvaThumb", title, "png");
      const uploaded = await uploadAssetAndPoll(env, bytes, uploadName);
      assetId = uploaded.asset_id;
    }

    let design: ReturnType<typeof normalizeDesignItem> | null = null;
    const brandTemplateId = String(body.brand_template_id || "").trim();
    if (brandTemplateId) {
      const autofillBody = {
        brand_template_id: brandTemplateId,
        title,
        data: {
          title: { type: "text", text: title },
          headline: { type: "text", text: title },
          image: { type: "image", asset_id: assetId },
          background: { type: "image", asset_id: assetId },
        },
      };
      const { response: autoResp } = await canvaApiFetch(env, "/autofills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(autofillBody),
      });
      if (autoResp.ok) {
        const autoData = (await autoResp.json()) as {
          job?: { id?: string; status?: string; result?: { design?: Record<string, unknown> } };
        };
        let autoJob = autoData.job;
        const autoJobId = String(autoJob?.id || "");
        for (let attempt = 0; attempt < 20 && autoJob?.status === "in_progress" && autoJobId; attempt += 1) {
          await sleep(1200);
          const { response: pollAuto } = await canvaApiFetch(env, `/autofills/${encodeURIComponent(autoJobId)}`, {
            method: "GET",
          });
          if (!pollAuto.ok) break;
          autoJob = ((await pollAuto.json()) as typeof autoData).job;
        }
        if (autoJob?.status === "success" && autoJob.result?.design) {
          design = normalizeDesignItem(autoJob.result.design);
        }
      }
    }

    if (!design || !design.id) {
      design = await createCanvaDesignFromAsset(env, {
        width: dims.width,
        height: dims.height,
        title,
        assetId,
      });
    }

    await sleep(600);
    const exported = await exportCanvaDesignAndPoll(env, design.id, {
      format: formatType,
      quality: body.quality || 95,
      width: dims.width,
      height: dims.height,
    });

    let imageData = "";
    let mimeType = formatType === "jpg" ? "image/jpeg" : "image/png";
    try {
      const cdnResp = await fetch(exported.download_url);
      if (cdnResp.ok) {
        const outBytes = new Uint8Array(await cdnResp.arrayBuffer());
        if (outBytes.byteLength > 0 && outBytes.byteLength <= 10 * 1024 * 1024) {
          mimeType = cdnResp.headers.get("content-type")?.split(";")[0]?.trim() || detectImageMime(outBytes, mimeType);
          imageData = arrayBufferToBase64(outBytes);
        }
      }
    } catch {
      // Proxy download URL still returned for frontend fetch
    }

    return jsonResponse(
      {
        success: true,
        asset_id: assetId,
        design_id: design.id,
        title,
        edit_url: design.edit_url,
        view_url: design.view_url,
        width: dims.width,
        height: dims.height,
        preset: dims.preset,
        format: formatType,
        mime_type: mimeType,
        ...(imageData
          ? {
              image_data: imageData,
              data_url: `data:${mimeType};base64,${imageData}`,
            }
          : {}),
        export_id: exported.export_id,
        download_url: exported.download_url,
        proxy_download_path: exported.proxy_download_path,
      },
      200,
      request,
      env,
    );
  }

  // 7. List Recent Canva Designs
  if (path === "/api/canva/designs" && method === "GET") {
    const query = (url.searchParams.get("query") || "").trim();
    const continuation = (url.searchParams.get("continuation") || "").trim();
    const ownership = (url.searchParams.get("ownership") || "").trim();
    const sortBy = (url.searchParams.get("sort_by") || "modified_descending").trim();
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") || 24)));

    const params = new URLSearchParams();
    params.set("sort_by", sortBy);
    if (query) params.set("query", query);
    if (continuation) params.set("continuation", continuation);
    if (ownership) params.set("ownership", ownership);

    const { response } = await canvaApiFetch(env, `/designs?${params.toString()}`, { method: "GET" });
    if (!response.ok) {
      const detail = await parseErrorDetail(response, `Failed to list Canva designs (HTTP ${response.status}).`);
      throw new HttpError(response.status >= 400 && response.status < 500 ? response.status : 502, detail);
    }
    const data = (await response.json()) as { items?: Array<Record<string, unknown>>; continuation?: string };
    const items = (data.items || []).slice(0, limit).map(normalizeDesignItem);
    return jsonResponse(
      {
        items,
        designs: items,
        continuation: data.continuation || null,
      },
      200,
      request,
      env,
    );
  }

  // 8. Export Design (PNG / JPG / MP4) & Poll Until Ready
  const exportMatch = path.match(/^\/api\/canva\/designs\/([^/]+)\/export$/);
  if (exportMatch && method === "POST") {
    const designId = decodeURIComponent(exportMatch[1]);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const exported = await exportCanvaDesignAndPoll(env, designId, body);
    return jsonResponse(exported, 200, request, env);
  }

  // 9. Safe Canva Export CDN Proxy (avoids browser CORS issues when importing PNG/JPG/MP4 into Studio)
  if (path === "/api/canva/exports/proxy" && method === "GET") {
    const rawTarget = (url.searchParams.get("url") || "").trim();
    const ext = (url.searchParams.get("ext") || "png").replace(/[^a-z0-9]/gi, "").toLowerCase() || "png";
    let parsedTarget: URL;
    try {
      parsedTarget = new URL(rawTarget);
    } catch {
      throw new HttpError(400, "Invalid Canva export URL.");
    }
    const host = parsedTarget.hostname.toLowerCase();
    const allowedCanvaHost =
      host === "export-download.canva.com" ||
      host.endsWith(".canva.com") ||
      host.endsWith(".canva-static.com");
    if (parsedTarget.protocol !== "https:" || !allowedCanvaHost) {
      throw new HttpError(403, "Export proxy only permits official Canva CDN HTTPS URLs.");
    }
    const upstream = await fetch(parsedTarget.toString());
    if (!upstream.ok) {
      throw new HttpError(502, `Canva export download failed (HTTP ${upstream.status}).`);
    }
    const contentType =
      upstream.headers.get("content-type") ||
      (ext === "mp4" ? "video/mp4" : ext === "jpg" ? "image/jpeg" : "image/png");
    const filename = timestampedMediaFilename("CanvaExport", "sanatan", ext);
    return new Response(upstream.body, {
      status: 200,
      headers: {
        ...corsHeaders(request, env),
        "Content-Type": contentType,
        "Content-Disposition": contentDispositionHeader(filename, true),
        "Cache-Control": "no-store",
      },
    });
  }

  return null;
}
