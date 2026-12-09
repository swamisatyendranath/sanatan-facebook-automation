import {
  Env,
  HttpError,
  arrayBufferToBase64,
  base64ToUint8Array,
  contentDispositionHeader,
  corsHeaders,
  htmlResponse,
  jsonResponse,
  kvGetJson,
  kvPutJson,
  timestampedMediaFilename,
} from "./types.js";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
export const GOOGLE_DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const GOOGLE_DRIVE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";
const GOOGLE_DRIVE_SCOPES = [
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/userinfo.email",
];

const KV_DRIVE_INTEGRATION = "drive:integration";
const KV_DRIVE_ASSETS = "drive:assets";
const KV_LEGACY_OAUTH = "drive:legacy_oauth";
const KV_LEGACY_STATES = "drive:legacy_states";
const KV_NVIDIA_PROFILES = "drive:nvidia_profiles";

export interface DriveIntegration {
  account_email: string;
  encrypted_refresh_token: string;
  encrypted_access_token: string;
  token_expiry: string;
  root_folder_id: string;
  projects_folder_id: string;
  voiceovers_folder_id: string;
  songs_folder_id: string;
  visuals_folder_id: string;
  connected_at: string;
  updated_at: string;
}

export interface DriveMediaAsset {
  id: string;
  source_studio: string;
  asset_type: string;
  project_id: string | null;
  project_title: string | null;
  scene_number: number | null;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  drive_file_id: string;
  drive_folder_id: string;
  web_view_link: string;
  stream_url: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

function getEncryptionSecret(env: Env): string {
  const s = (env.GOOGLE_DRIVE_TOKEN_SECRET || env.STUDIO_ACCESS_TOKEN || "sanatan-studio-local-drive-key").trim();
  return s;
}

async function deriveAesKey(env: Env): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(getEncryptionSecret(env));
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(env: Env, plaintext: string): Promise<string> {
  if (!plaintext) return "";
  const key = await deriveAesKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(plaintext);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data));
  return `enc:gcm1:${arrayBufferToBase64(iv)}.${arrayBufferToBase64(cipher)}`;
}

export async function decryptSecret(env: Env, token: string): Promise<string> {
  if (!token) return "";
  if (!token.startsWith("enc:gcm1:")) {
    throw new Error("Unsupported encrypted token format.");
  }
  const rest = token.slice("enc:gcm1:".length);
  const [ivB64, cipherB64] = rest.split(".", 2);
  if (!ivB64 || !cipherB64) throw new Error("Malformed encrypted token.");
  const key = await deriveAesKey(env);
  const iv = base64ToUint8Array(ivB64);
  const cipher = base64ToUint8Array(cipherB64);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
  return new TextDecoder().decode(plain);
}

async function signHmacHex(env: Env, payload: string): Promise<string> {
  const keyData = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(getEncryptionSecret(env)));
  const key = await crypto.subtle.importKey("raw", keyData, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

function toBase64Url(str: string): string {
  return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64u: string): string {
  const pad = b64u.length % 4 === 0 ? "" : "=".repeat(4 - (b64u.length % 4));
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return decodeURIComponent(escape(atob(b64)));
}

export async function createOAuthState(env: Env, frontendOrigin = ""): Promise<string> {
  const nonceBytes = crypto.getRandomValues(new Uint8Array(12));
  const nonce = Array.from(nonceBytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  const payload = JSON.stringify({ n: nonce, ts: Math.floor(Date.now() / 1000), origin: frontendOrigin.slice(0, 200) });
  const b64 = toBase64Url(payload);
  const sig = await signHmacHex(env, b64);
  return `${b64}.${sig}`;
}

export async function verifyOAuthState(env: Env, state: string, maxAgeSeconds = 900): Promise<{ origin?: string; ts: number }> {
  if (!state || !state.includes(".")) throw new Error("Missing OAuth state.");
  const [b64, sig] = state.split(".", 2);
  const expected = await signHmacHex(env, b64);
  if (sig !== expected) throw new Error("Invalid OAuth state signature.");
  const data = JSON.parse(fromBase64Url(b64)) as { origin?: string; ts?: number };
  if (Math.floor(Date.now() / 1000) - Number(data.ts || 0) > maxAgeSeconds) {
    throw new Error("OAuth login session expired. Please click Connect Google Drive again.");
  }
  return { origin: data.origin || "", ts: Number(data.ts || 0) };
}

export function resolveGoogleRedirectUri(request: Request, env: Env): string {
  const explicit = (env.GOOGLE_REDIRECT_URI || "").trim();
  if (explicit) return explicit;
  const url = new URL(request.url);
  const fwdHost = (request.headers.get("x-forwarded-host") || request.headers.get("host") || url.host || "").split(",")[0].trim();
  let fwdProto = (request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "") || "https").split(",")[0].trim();
  if (fwdHost.includes(".workers.dev") || fwdHost.includes(".hf.space") || fwdHost.includes(".onrender.com") || fwdHost.includes(".koyeb.app")) {
    fwdProto = "https";
  }
  return `${fwdProto}://${fwdHost}/api/drive/auth/callback`;
}

export function googleOAuthConfigured(env: Env): boolean {
  return Boolean((env.GOOGLE_CLIENT_ID || "").trim() && (env.GOOGLE_CLIENT_SECRET || "").trim());
}

export async function isDriveConnected(env: Env): Promise<boolean> {
  const row = await kvGetJson<DriveIntegration | null>(env.STUDIO_KV, KV_DRIVE_INTEGRATION, null);
  return Boolean(row && row.encrypted_refresh_token);
}

async function findOrCreateFolder(accessToken: string, name: string, parentId?: string): Promise<string> {
  const safeName = name.replace(/'/g, "\\'");
  let q = `name='${safeName}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  if (parentId) q += ` and '${parentId}' in parents`;
  const searchUrl = `${GOOGLE_DRIVE_FILES_URL}?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive&pageSize=1`;
  const listResp = await fetch(searchUrl, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (listResp.ok) {
    const data = (await listResp.json()) as { files?: Array<{ id?: string }> };
    const existingId = data.files?.[0]?.id;
    if (existingId) return existingId;
  }
  const metadata: Record<string, unknown> = {
    name,
    mimeType: "application/vnd.google-apps.folder",
  };
  if (parentId) metadata.parents = [parentId];
  const createResp = await fetch(`${GOOGLE_DRIVE_FILES_URL}?fields=id`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(metadata),
  });
  if (!createResp.ok) {
    throw new Error(`Could not create Google Drive folder '${name}' (HTTP ${createResp.status}).`);
  }
  const created = (await createResp.json()) as { id: string };
  return created.id;
}

async function ensureDriveFolders(env: Env, accessToken: string, row: DriveIntegration): Promise<DriveIntegration> {
  const updated = { ...row };
  let changed = false;
  if (!updated.root_folder_id) {
    updated.root_folder_id = await findOrCreateFolder(accessToken, "Sanatan AI Studio");
    changed = true;
  }
  const subMap: Array<[keyof DriveIntegration, string]> = [
    ["projects_folder_id", "Projects"],
    ["voiceovers_folder_id", "Voiceovers"],
    ["songs_folder_id", "Songs"],
    ["visuals_folder_id", "Visuals"],
  ];
  for (const [key, folderName] of subMap) {
    if (!updated[key]) {
      updated[key] = await findOrCreateFolder(accessToken, folderName, updated.root_folder_id);
      changed = true;
    }
  }
  if (changed) {
    updated.updated_at = new Date().toISOString();
    await kvPutJson(env.STUDIO_KV, KV_DRIVE_INTEGRATION, updated);
  }
  return updated;
}

export async function getValidDriveAccessToken(env: Env): Promise<{ accessToken: string; integration: DriveIntegration }> {
  const row = await kvGetJson<DriveIntegration | null>(env.STUDIO_KV, KV_DRIVE_INTEGRATION, null);
  if (!row || !row.encrypted_refresh_token) {
    throw new HttpError(503, "Google Drive is not connected yet.");
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = Number(row.token_expiry || 0);
  if (row.encrypted_access_token && expSec > nowSec + 120) {
    try {
      const accessToken = await decryptSecret(env, row.encrypted_access_token);
      if (accessToken) return { accessToken, integration: row };
    } catch {
      // fall through to refresh
    }
  }
  const refreshToken = await decryptSecret(env, row.encrypted_refresh_token);
  const clientId = (env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) {
    throw new HttpError(503, "Google OAuth client credentials are missing.");
  }
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!resp.ok) {
    throw new HttpError(502, `Google token refresh failed (HTTP ${resp.status}).`);
  }
  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new HttpError(502, "Google refresh response missing access_token.");
  const expiry = String(Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600));
  const updated: DriveIntegration = {
    ...row,
    encrypted_access_token: await encryptSecret(env, data.access_token),
    token_expiry: expiry,
    updated_at: new Date().toISOString(),
  };
  await kvPutJson(env.STUDIO_KV, KV_DRIVE_INTEGRATION, updated);
  return { accessToken: data.access_token, integration: updated };
}

export async function uploadBytesToDrive(
  env: Env,
  opts: {
    bytes: Uint8Array;
    fileName: string;
    mimeType: string;
    sourceStudio: string;
    assetType: string;
    projectId?: string | null;
    projectTitle?: string | null;
    sceneNumber?: number | null;
    metadata?: Record<string, unknown>;
  },
): Promise<DriveMediaAsset> {
  const { accessToken, integration: rawIntegration } = await getValidDriveAccessToken(env);
  const integration = await ensureDriveFolders(env, accessToken, rawIntegration);
  const folderByStudio: Record<string, string> = {
    projects: integration.projects_folder_id || integration.root_folder_id,
    voiceover: integration.voiceovers_folder_id || integration.root_folder_id,
    voiceovers: integration.voiceovers_folder_id || integration.root_folder_id,
    songs: integration.songs_folder_id || integration.root_folder_id,
    visuals: integration.visuals_folder_id || integration.root_folder_id,
  };
  const targetFolderId = folderByStudio[opts.sourceStudio] || integration.root_folder_id;

  const fileMetadata = {
    name: opts.fileName,
    parents: [targetFolderId],
    description: `Sanatan AI Studio (${opts.sourceStudio}/${opts.assetType})`,
  };

  let uploaded: { id: string; webViewLink?: string };
  if (opts.bytes.byteLength <= 4_500_000) {
    const boundary = `sanatan_drv_${crypto.randomUUID().replace(/-/g, "")}`;
    const metaPart = new TextEncoder().encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(fileMetadata)}\r\n--${boundary}\r\nContent-Type: ${opts.mimeType}\r\n\r\n`,
    );
    const endPart = new TextEncoder().encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(metaPart.length + opts.bytes.length + endPart.length);
    body.set(metaPart, 0);
    body.set(opts.bytes, metaPart.length);
    body.set(endPart, metaPart.length + opts.bytes.length);

    const upResp = await fetch(`${GOOGLE_DRIVE_UPLOAD_URL}?uploadType=multipart&fields=id,name,webViewLink,size`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    });
    if (!upResp.ok) {
      const txt = await upResp.text();
      throw new Error(`Google Drive multipart upload failed (${upResp.status}): ${txt.slice(0, 200)}`);
    }
    uploaded = (await upResp.json()) as { id: string; webViewLink?: string };
  } else {
    const initResp = await fetch(`${GOOGLE_DRIVE_UPLOAD_URL}?uploadType=resumable&fields=id,name,webViewLink,size`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": opts.mimeType,
        "X-Upload-Content-Length": String(opts.bytes.byteLength),
      },
      body: JSON.stringify(fileMetadata),
    });
    if (!initResp.ok) {
      throw new Error(`Google Drive resumable init failed (${initResp.status}).`);
    }
    const sessionUrl = initResp.headers.get("Location");
    if (!sessionUrl) throw new Error("Google Drive did not return resumable upload Location.");
    const putResp = await fetch(sessionUrl, {
      method: "PUT",
      headers: {
        "Content-Type": opts.mimeType,
        "Content-Length": String(opts.bytes.byteLength),
      },
      body: opts.bytes,
    });
    if (!putResp.ok) {
      throw new Error(`Google Drive resumable upload failed (${putResp.status}).`);
    }
    uploaded = (await putResp.json()) as { id: string; webViewLink?: string };
  }

  const assetId = crypto.randomUUID();
  const record: DriveMediaAsset = {
    id: assetId,
    source_studio: opts.sourceStudio,
    asset_type: opts.assetType,
    project_id: opts.projectId || null,
    project_title: opts.projectTitle || null,
    scene_number: opts.sceneNumber ?? null,
    file_name: opts.fileName,
    mime_type: opts.mimeType,
    size_bytes: opts.bytes.byteLength,
    drive_file_id: uploaded.id,
    drive_folder_id: targetFolderId,
    web_view_link: uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`,
    stream_url: `/api/drive/assets/${assetId}/stream`,
    metadata: opts.metadata || {},
    created_at: new Date().toISOString(),
  };

  const existing = await kvGetJson<DriveMediaAsset[]>(env.STUDIO_KV, KV_DRIVE_ASSETS, []);
  const next = [record, ...existing].slice(0, 200);
  await kvPutJson(env.STUDIO_KV, KV_DRIVE_ASSETS, next);
  return record;
}

export function scheduleDriveBase64Upload(
  ctx: ExecutionContext,
  env: Env,
  opts: {
    b64Data: string;
    fileName: string;
    mimeType: string;
    sourceStudio: string;
    assetType: string;
    projectId?: string | null;
    projectTitle?: string | null;
    sceneNumber?: number | null;
    metadata?: Record<string, unknown>;
  },
): void {
  ctx.waitUntil(
    (async () => {
      try {
        if (!(await isDriveConnected(env))) return;
        const bytes = base64ToUint8Array(opts.b64Data);
        await uploadBytesToDrive(env, {
          bytes,
          fileName: opts.fileName,
          mimeType: opts.mimeType,
          sourceStudio: opts.sourceStudio,
          assetType: opts.assetType,
          projectId: opts.projectId,
          projectTitle: opts.projectTitle,
          sceneNumber: opts.sceneNumber,
          metadata: opts.metadata,
        });
      } catch (err) {
        console.error("[drive_autosave] skipped:", err);
      }
    })(),
  );
}

export async function handleDriveRoutes(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/drive/status" && method === "GET") {
    const row = await kvGetJson<DriveIntegration | null>(env.STUDIO_KV, KV_DRIVE_INTEGRATION, null);
    const assets = await kvGetJson<DriveMediaAsset[]>(env.STUDIO_KV, KV_DRIVE_ASSETS, []);
    return jsonResponse(
      {
        configured: googleOAuthConfigured(env),
        connected: Boolean(row && row.encrypted_refresh_token),
        account_email: row?.account_email || null,
        root_folder_id: row?.root_folder_id || null,
        root_folder_name: "Sanatan AI Studio",
        storage_quota: "5 TB Google Drive Auto-Save",
        redirect_uri: resolveGoogleRedirectUri(request, env),
        synced_assets_count: assets.length,
        connected_at: row?.connected_at || null,
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/drive/auth/start" && method === "GET") {
    const clientId = (env.GOOGLE_CLIENT_ID || "").trim();
    const clientSecret = (env.GOOGLE_CLIENT_SECRET || "").trim();
    if (!clientId || !clientSecret) {
      throw new HttpError(503, "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured on the backend.");
    }
    const redirectUri = resolveGoogleRedirectUri(request, env);
    const origin = url.searchParams.get("origin") || "";
    const state = await createOAuthState(env, origin);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GOOGLE_DRIVE_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state,
    });
    return jsonResponse({ auth_url: `${GOOGLE_AUTH_URL}?${params.toString()}`, redirect_uri: redirectUri }, 200, request, env);
  }

  if (path === "/api/drive/auth/callback" && method === "GET") {
    const error = url.searchParams.get("error") || "";
    if (error) {
      return htmlResponse(
        `<html><body style='font-family:sans-serif;background:#0b0b0d;color:#f5ebd6;padding:32px'><h2>Google Drive connection cancelled</h2><p>${error}</p></body></html>`,
        400,
        request,
        env,
      );
    }
    try {
      const code = url.searchParams.get("code") || "";
      const state = url.searchParams.get("state") || "";
      if (!code || !state) throw new Error("Missing OAuth code or state.");
      const stateData = await verifyOAuthState(env, state);
      const redirectUri = resolveGoogleRedirectUri(request, env);
      const clientId = (env.GOOGLE_CLIENT_ID || "").trim();
      const clientSecret = (env.GOOGLE_CLIENT_SECRET || "").trim();
      const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
      });
      const tokenData = (await tokenResp.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
        error_description?: string;
      };
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || `OAuth failed (${tokenResp.status}).`);
      }

      const existing = await kvGetJson<DriveIntegration | null>(env.STUDIO_KV, KV_DRIVE_INTEGRATION, null);
      let refreshEnc = existing?.encrypted_refresh_token || "";
      if (tokenData.refresh_token) {
        refreshEnc = await encryptSecret(env, tokenData.refresh_token);
      }
      if (!refreshEnc) {
        throw new Error("Google did not return a refresh token. Revoke app access and reconnect with consent.");
      }

      let email = existing?.account_email || "";
      try {
        const uiResp = await fetch(GOOGLE_USERINFO_URL, {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        if (uiResp.ok) {
          const ui = (await uiResp.json()) as { email?: string };
          if (ui.email) email = ui.email;
        }
      } catch {
        // optional
      }

      const nowIso = new Date().toISOString();
      const expiry = String(Math.floor(Date.now() / 1000) + Number(tokenData.expires_in || 3600));
      let integration: DriveIntegration = {
        account_email: email,
        encrypted_refresh_token: refreshEnc,
        encrypted_access_token: await encryptSecret(env, tokenData.access_token),
        token_expiry: expiry,
        root_folder_id: existing?.root_folder_id || "",
        projects_folder_id: existing?.projects_folder_id || "",
        voiceovers_folder_id: existing?.voiceovers_folder_id || "",
        songs_folder_id: existing?.songs_folder_id || "",
        visuals_folder_id: existing?.visuals_folder_id || "",
        connected_at: existing?.connected_at || nowIso,
        updated_at: nowIso,
      };
      integration = await ensureDriveFolders(env, tokenData.access_token, integration);
      await kvPutJson(env.STUDIO_KV, KV_DRIVE_INTEGRATION, integration);

      const safeOrigin = stateData.origin || "*";
      const safePayload = JSON.stringify({
        type: "sanatan-drive-connected",
        connected: true,
        account_email: email || "Google Account",
      });
      return htmlResponse(
        `<!DOCTYPE html><html><body style="font-family:sans-serif;background:#0b0b0d;color:#f5ebd6;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;">
<div style="max-width:440px;padding:28px;border:1px solid #d4af37;border-radius:14px;background:#16151a;">
<h2 style="color:#f0c75e;margin-top:0;">Google Drive Connected</h2>
<p>5 TB Auto-Save is now <strong>ON</strong> for <strong>${email || "Google Account"}</strong>.</p>
<p style="font-size:13px;color:#b8b2a6;">Folders created under <code>Sanatan AI Studio/</code>. You can close this tab and return to Studio.</p>
</div>
<script>
try { if (window.opener) { window.opener.postMessage(${safePayload}, ${JSON.stringify(safeOrigin)}); } } catch (e) {}
setTimeout(function() { try { window.close(); } catch (e) {} }, 1400);
</script>
</body></html>`,
        200,
        request,
        env,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return htmlResponse(
        `<html><body style='font-family:sans-serif;background:#0b0b0d;color:#f87171;padding:32px'><h2>Google Drive connection failed</h2><p>${msg.slice(0, 300)}</p></body></html>`,
        400,
        request,
        env,
      );
    }
  }

  if (path === "/api/drive/disconnect" && method === "POST") {
    await env.STUDIO_KV.delete(KV_DRIVE_INTEGRATION);
    return jsonResponse({ connected: false, disconnected: true }, 200, request, env);
  }

  if (path === "/api/drive/assets" && method === "GET") {
    const sourceStudio = url.searchParams.get("source_studio");
    const projectId = url.searchParams.get("project_id");
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 100)));
    let assets = await kvGetJson<DriveMediaAsset[]>(env.STUDIO_KV, KV_DRIVE_ASSETS, []);
    if (sourceStudio) assets = assets.filter((a) => a.source_studio === sourceStudio);
    if (projectId) assets = assets.filter((a) => a.project_id === projectId);
    return jsonResponse({ assets: assets.slice(0, limit) }, 200, request, env);
  }

  const streamMatch = path.match(/^\/api\/drive\/assets\/([^/]+)\/stream$/);
  if (streamMatch && method === "GET") {
    const assetId = decodeURIComponent(streamMatch[1]);
    const assets = await kvGetJson<DriveMediaAsset[]>(env.STUDIO_KV, KV_DRIVE_ASSETS, []);
    const asset = assets.find((a) => a.id === assetId);
    if (!asset || !asset.drive_file_id) {
      throw new HttpError(404, "Synced Google Drive asset not found.");
    }
    const { accessToken } = await getValidDriveAccessToken(env);
    const resp = await fetch(`${GOOGLE_DRIVE_FILES_URL}/${encodeURIComponent(asset.drive_file_id)}?alt=media`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!resp.ok) {
      throw new HttpError(502, `Google Drive download failed (HTTP ${resp.status}).`);
    }
    return new Response(resp.body, {
      status: 200,
      headers: {
        ...corsHeaders(request, env),
        "Content-Type": asset.mime_type || "application/octet-stream",
        "Content-Disposition": contentDispositionHeader(
          asset.file_name || timestampedMediaFilename("SanatanAsset", assetId, "bin"),
          true,
        ),
        "Cache-Control": "no-store",
      },
    });
  }

  if (path === "/api/drive/upload" && method === "POST") {
    if (!(await isDriveConnected(env))) {
      throw new HttpError(400, "Google Drive is not connected yet.");
    }
    const form = await request.formData();
    const fileEntry = form.get("file");
    if (!fileEntry || typeof fileEntry === "string") {
      throw new HttpError(400, "Upload file is required.");
    }
    const file = fileEntry as File;
    const sourceStudio = String(form.get("source_studio") || "projects");
    const assetType = String(form.get("asset_type") || "video");
    const projectId = String(form.get("project_id") || "").trim() || null;
    const fileName = String(form.get("file_name") || "").trim() || file.name || "export.mp4";
    const bytes = new Uint8Array(await file.arrayBuffer());
    const projects = await kvGetJson<Array<{ id: string; title: string }>>(env.STUDIO_KV, "projects:index", []);
    const projectTitle = projectId ? projects.find((p) => p.id === projectId)?.title || null : null;

    const record = await uploadBytesToDrive(env, {
      bytes,
      fileName,
      mimeType: file.type || "application/octet-stream",
      sourceStudio,
      assetType,
      projectId,
      projectTitle,
    });
    return jsonResponse({ asset: record, saved: true }, 200, request, env);
  }

  // Legacy /api/google-drive/* compatibility
  if (path === "/api/google-drive/status" && method === "GET") {
    const legacy = await kvGetJson<{ refresh_token?: string } | null>(env.STUDIO_KV, KV_LEGACY_OAUTH, null);
    const callbackUrl = new URL(request.url).origin + "/api/google-drive/oauth/callback";
    return jsonResponse(
      {
        configured: googleOAuthConfigured(env),
        connected: Boolean(legacy?.refresh_token),
        provider: "Google Drive",
        backup_scope: "Studio-created Drive files",
        callback_url: callbackUrl,
      },
      200,
      request,
      env,
    );
  }

  if (path === "/api/google-drive/connect" && method === "GET") {
    const clientId = (env.GOOGLE_CLIENT_ID || "").trim();
    const clientSecret = (env.GOOGLE_CLIENT_SECRET || "").trim();
    if (!clientId || !clientSecret) {
      throw new HttpError(503, "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET first.");
    }
    const state = crypto.randomUUID().replace(/-/g, "");
    const states = await kvGetJson<Record<string, number>>(env.STUDIO_KV, KV_LEGACY_STATES, {});
    const now = Date.now();
    for (const [k, ts] of Object.entries(states)) {
      if (now - ts > 600_000) delete states[k];
    }
    states[state] = now;
    await kvPutJson(env.STUDIO_KV, KV_LEGACY_STATES, states);
    const callbackUrl = new URL(request.url).origin + "/api/google-drive/oauth/callback";
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      response_type: "code",
      scope: "https://www.googleapis.com/auth/drive.file",
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state,
    });
    return Response.redirect(`${GOOGLE_AUTH_URL}?${params.toString()}`, 302);
  }

  if (path === "/api/google-drive/oauth/callback" && method === "GET") {
    const error = url.searchParams.get("error") || "";
    if (error) return htmlResponse("<h2>Google Drive connection was cancelled.</h2>", 200, request, env);
    const code = url.searchParams.get("code") || "";
    const state = url.searchParams.get("state") || "";
    if (!code || !state) throw new HttpError(400, "Google OAuth callback is missing code or state.");
    const states = await kvGetJson<Record<string, number>>(env.STUDIO_KV, KV_LEGACY_STATES, {});
    if (!states[state]) throw new HttpError(400, "OAuth state is invalid or already used.");
    delete states[state];
    await kvPutJson(env.STUDIO_KV, KV_LEGACY_STATES, states);
    const callbackUrl = new URL(request.url).origin + "/api/google-drive/oauth/callback";
    const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: (env.GOOGLE_CLIENT_ID || "").trim(),
        client_secret: (env.GOOGLE_CLIENT_SECRET || "").trim(),
        redirect_uri: callbackUrl,
        grant_type: "authorization_code",
      }),
    });
    if (!tokenResp.ok) throw new HttpError(502, `Google rejected OAuth exchange (HTTP ${tokenResp.status}).`);
    const token = (await tokenResp.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!token.refresh_token) throw new HttpError(502, "Google did not return a refresh token.");
    await kvPutJson(env.STUDIO_KV, KV_LEGACY_OAUTH, {
      access_token: token.access_token || "",
      refresh_token: token.refresh_token,
      token_expiry: String(Math.floor(Date.now() / 1000) + Number(token.expires_in || 3600)),
      created_at: new Date().toISOString(),
    });
    return htmlResponse("<h2>Google Drive connected to Sanatan Studio.</h2><p>You may return to the Studio.</p>", 200, request, env);
  }

  if (path === "/api/google-drive/backup" && method === "POST") {
    const { accessToken } = await getValidDriveAccessToken(env);
    const projects = await kvGetJson<Array<Record<string, unknown>>>(env.STUDIO_KV, "projects:index", []);
    const plans: Record<string, unknown>[] = [];
    for (const p of projects) {
      const pid = String(p.id || "");
      if (pid) {
        const plan = await kvGetJson<Record<string, unknown> | null>(env.STUDIO_KV, `plan:${pid}`, null);
        if (plan) plans.push({ project_id: pid, ...plan });
      }
    }
    const voices = await kvGetJson<Array<Record<string, unknown>>>(env.STUDIO_KV, "voiceclone:profiles", []);
    const payload = {
      backup_type: "sanatan-studio-metadata",
      created_at: new Date().toISOString(),
      projects,
      project_plans: plans,
      voice_profiles: voices,
    };
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
    const filename = `sanatan-studio-backup-${stamp}.json`;
    const boundary = "sanatanstudio_drive_backup_boundary";
    const meta = { name: filename, mimeType: "application/json" };
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(payload)}\r\n--${boundary}--`;
    const resp = await fetch(`${GOOGLE_DRIVE_UPLOAD_URL}?uploadType=multipart&fields=id,name,mimeType,webViewLink`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    });
    if (!resp.ok) throw new HttpError(502, `Google Drive upload failed (HTTP ${resp.status}).`);
    return jsonResponse(
      {
        success: true,
        backup: await resp.json(),
        included: { projects: projects.length, project_plans: plans.length, voice_profiles: voices.length },
      },
      200,
      request,
      env,
    );
  }

  // Unused in drive.ts directly unless queried
  void KV_NVIDIA_PROFILES;
  return null;
}
