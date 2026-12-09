import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  Download,
  ExternalLink,
  Film,
  Image,
  LoaderCircle,
  Palette,
  RefreshCw,
  Search,
  Sparkles,
  Unplug,
  X,
} from "lucide-react";
import { formatApiError, getStudioAccessToken, studioFetch } from "./studioApi.js";

export const CANVA_DESIGN_PRESETS = [
  { id: "thumbnail", label: "Thumbnail 1280×720" },
  { id: "youtube", label: "YouTube 1920×1080" },
  { id: "shorts", label: "Shorts 1080×1920" },
];

export function buildCanvaLoginUrl(apiBase, scopeMode = "") {
  const base = String(apiBase || "").replace(/\/+$/, "");
  const origin = typeof window !== "undefined" ? window.location.origin : "https://swamisatyendranath.github.io";
  const returnTo =
    typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname || "/sanatan-facebook-automation/"}`
      : "https://swamisatyendranath.github.io/sanatan-facebook-automation/";
  const params = new URLSearchParams({ origin, return_to: returnTo });
  if (scopeMode) params.set("scope", scopeMode);
  return `${base}/api/canva/auth/login?${params.toString()}`;
}

export function consumeCanvaCallbackParams() {
  if (typeof window === "undefined") {
    return { canvaConnectedParam: false, canvaErrorParam: "" };
  }
  const params = new URLSearchParams(window.location.search);
  const canvaConnectedParam = params.get("canva_connected") === "true";
  const canvaErrorParam = String(params.get("canva_error") || "").trim();
  if (canvaConnectedParam || canvaErrorParam) {
    params.delete("canva_connected");
    params.delete("canva_error");
    const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", nextUrl);
  }
  return { canvaConnectedParam, canvaErrorParam };
}

export async function fetchCanvaStatusWithAuth(apiBase) {
  const base = String(apiBase || "").replace(/\/+$/, "");
  const token = await getStudioAccessToken();
  const headers = token ? { "X-Studio-Access-Token": token } : {};
  const res = await studioFetch(`${base}/api/canva/status`, { headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 503) {
    return {
      ok: false,
      status: res.status,
      authRequired: true,
      data: { configured: true, connected: false, profile_name: "" },
      error: data.detail || "Enter your Private Studio Access Key in Settings to load Canva Pro connection status.",
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      authRequired: false,
      data: { configured: true, connected: false, profile_name: "" },
      error: data.detail || `Canva status check failed (HTTP ${res.status}).`,
    };
  }
  return {
    ok: true,
    status: res.status,
    authRequired: false,
    data,
    error: String(data?.error || "").trim(),
  };
}

async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read imported Canva media."));
    reader.readAsDataURL(blob);
  });
}

export async function captureVideoFrameDataUrl(videoSrc) {
  if (!videoSrc) throw new Error("No video clip available to extract a frame from.");
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    let settled = false;
    const cleanup = () => {
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      try { video.src = ""; } catch {}
    };
    const drawNow = () => {
      if (settled) return;
      settled = true;
      try {
        const w = video.videoWidth || 1280;
        const h = video.videoHeight || 720;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas context unavailable.");
        ctx.drawImage(video, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/png");
        cleanup();
        resolve(dataUrl);
      } catch (err) {
        cleanup();
        reject(err);
      }
    };
    video.onloadeddata = () => {
      try {
        const targetTime = Number.isFinite(video.duration) && video.duration > 0.3 ? Math.min(0.4, video.duration * 0.25) : 0;
        if (targetTime > 0) {
          video.currentTime = targetTime;
        } else {
          drawNow();
        }
      } catch {
        drawNow();
      }
    };
    video.onseeked = drawNow;
    video.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Could not extract video frame for Canva."));
    };
    video.src = videoSrc;
  });
}

export async function sendAssetToCanvaEditor({
  apiBase,
  imageData = "",
  videoUrl = "",
  title = "Sanatan Studio Design",
  preset = "thumbnail",
}) {
  const base = String(apiBase || "").replace(/\/+$/, "");
  let payloadImage = String(imageData || "").trim();
  if (!payloadImage && videoUrl) {
    payloadImage = await captureVideoFrameDataUrl(videoUrl);
  }
  if (!payloadImage) {
    throw new Error("Generate or select an image or video frame first.");
  }

  const upRes = await studioFetch(`${base}/api/canva/assets/upload`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image_data: payloadImage,
      name: `${String(title || "SanatanAsset").slice(0, 64)}.png`,
    }),
  });
  const upData = await upRes.json().catch(() => ({}));
  if (!upRes.ok || !upData.asset_id) {
    throw new Error(formatApiError(upData.detail || upData.error || "Canva asset upload failed."));
  }

  const designRes = await studioFetch(`${base}/api/canva/designs/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      asset_id: upData.asset_id,
      preset,
      title: String(title || "Sanatan Studio Design").slice(0, 120),
    }),
  });
  const designData = await designRes.json().catch(() => ({}));
  if (!designRes.ok || !designData.edit_url) {
    throw new Error(formatApiError(designData.detail || designData.error || "Could not create Canva design."));
  }

  const opened = window.open(designData.edit_url, "_blank", "noopener,noreferrer");
  return {
    ...designData,
    popupBlocked: !opened,
  };
}

export async function autoCreateCanvaThumbnail({
  apiBase,
  imageData = "",
  title = "Sanatan Studio Thumbnail",
  preset = "thumbnail",
  format = "png",
}) {
  const base = String(apiBase || "").replace(/\/+$/, "");
  if (!String(imageData || "").trim()) {
    throw new Error("Thumbnail source image is required.");
  }
  const res = await studioFetch(`${base}/api/canva/auto-thumbnail`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image_data: imageData,
      title: String(title || "Sanatan Studio Thumbnail").slice(0, 200),
      preset,
      format,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(formatApiError(data.detail || data.error || `Canva auto-thumbnail failed (HTTP ${res.status}).`));
  }

  let dataUrl = data.data_url || (data.image_data ? `data:${data.mime_type || "image/png"};base64,${data.image_data}` : "");
  if (!dataUrl && data.proxy_download_path) {
    const dlRes = await studioFetch(`${base}${data.proxy_download_path}`);
    if (!dlRes.ok) {
      throw new Error(`Could not fetch exported Canva thumbnail (HTTP ${dlRes.status}).`);
    }
    const blob = await dlRes.blob();
    dataUrl = await blobToDataUrl(blob);
  }
  if (!dataUrl) {
    throw new Error("Canva export did not return downloadable image data.");
  }
  return {
    ...data,
    dataUrl,
  };
}

export function CanvaProBar({
  apiBase,
  canvaStatus,
  canvaBusy = false,
  canvaError = "",
  lastEditUrl = "",
  onDisconnect,
  onRefreshStatus,
  onOpenImport,
  compact = false,
}) {
  const connected = Boolean(canvaStatus?.connected);
  const configured = canvaStatus?.configured !== false;
  const loginHref = buildCanvaLoginUrl(apiBase);

  return (
    <div className={`canva-pro-bar ${compact ? "compact" : ""}`}>
      <div className="canva-pro-bar-main">
        <div className="canva-pro-brand">
          <div className={`canva-badge-icon ${connected ? "connected" : ""}`}>
            <Palette size={17} />
          </div>
          <div>
            <div className="canva-title-row">
              <strong>Canva Pro Studio</strong>
              <span className={`canva-status-chip ${connected ? "connected" : ""}`}>
                {connected ? (
                  <>
                    <Check size={11} /> Connected to Canva Pro
                    {canvaStatus?.profile_name ? ` · ${canvaStatus.profile_name}` : ""}
                  </>
                ) : configured ? (
                  "OAuth 2.0 PKCE Ready"
                ) : (
                  "Credentials Needed on Worker"
                )}
              </span>
            </div>
            <p className="canva-subtitle">
              {connected
                ? "Send deity frames or thumbnails to Canva Pro (1280×720 / 1920×1080), customize typography, and import finished PNG/MP4 back."
                : "Connect Canva Pro to edit thumbnails, video overlays, and deity posters in one click and re-import high-res PNG/MP4 assets."}
            </p>
          </div>
        </div>

        <div className="canva-pro-actions">
          {connected ? (
            <>
              <button
                type="button"
                className="primary-btn"
                onClick={() => onOpenImport?.()}
                disabled={canvaBusy}
              >
                <Download size={14} /> Import from Canva
              </button>
              {onRefreshStatus && (
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={onRefreshStatus}
                  disabled={canvaBusy}
                  title="Refresh Canva Pro connection"
                >
                  <RefreshCw size={14} className={canvaBusy ? "spin" : ""} />
                </button>
              )}
              {onDisconnect && (
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={onDisconnect}
                  disabled={canvaBusy}
                >
                  <Unplug size={14} /> Disconnect
                </button>
              )}
            </>
          ) : (
            <>
              <a
                className={`primary-btn canva-connect-link ${!configured ? "disabled" : ""}`}
                href={loginHref}
                onClick={(e) => {
                  if (!configured) {
                    e.preventDefault();
                    onRefreshStatus?.();
                  }
                }}
              >
                <Palette size={14} /> Connect Canva Pro
              </a>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => onOpenImport?.()}
                disabled={!connected}
                title={connected ? "Import Canva designs" : "Connect Canva Pro first"}
              >
                <Download size={14} /> Import from Canva
              </button>
            </>
          )}
        </div>
      </div>

      {lastEditUrl && (
        <div className="canva-last-link">
          <Sparkles size={13} />
          <span>Canva design ready:</span>
          <a href={lastEditUrl} target="_blank" rel="noopener noreferrer">
            Open in Canva Pro Editor <ExternalLink size={12} />
          </a>
        </div>
      )}

      {canvaError && (
        <div className="notice" style={{ marginTop: 8, marginBottom: 0 }}>
          <AlertCircle size={15} />
          <span style={{ flex: 1 }}>{canvaError}</span>
          {/scope/i.test(canvaError) && !connected && (
            <a className="text-copy-btn" href={buildCanvaLoginUrl(apiBase, "core")}>
              Retry Core Scopes
            </a>
          )}
        </div>
      )}
    </div>
  );
}

export function CanvaImportModal({
  open,
  onClose,
  apiBase,
  canvaConnected = false,
  targetOptions = [],
  defaultTarget = "thumbnail",
  onImportAsset,
}) {
  const [designs, setDesigns] = useState([]);
  const [loading, setLoading] = useState(false);
  const [exportingId, setExportingId] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [targetSlot, setTargetSlot] = useState(defaultTarget);
  const base = String(apiBase || "").replace(/\/+$/, "");

  useEffect(() => {
    setTargetSlot(defaultTarget);
  }, [defaultTarget, open]);

  async function fetchDesigns(searchText = query) {
    if (!canvaConnected) return;
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams({ limit: "24" });
      if (String(searchText || "").trim()) qs.set("query", String(searchText).trim());
      const res = await studioFetch(`${base}/api/canva/designs?${qs.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Could not load Canva designs.");
      setDesigns(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setError(formatApiError(err?.message || err, "Failed to fetch Canva designs."));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open && canvaConnected) {
      fetchDesigns("");
    }
  }, [open, canvaConnected]);

  async function handleExportAndImport(design, format = "png") {
    if (!design?.id || exportingId) return;
    setExportingId(`${design.id}:${format}`);
    setError("");
    try {
      const orientation =
        design.height && design.width && design.height > design.width ? "vertical" : "horizontal";
      const res = await studioFetch(`${base}/api/canva/designs/${encodeURIComponent(design.id)}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ format, orientation }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.proxy_download_path) {
        throw new Error(data.detail || `Canva ${format.toUpperCase()} export failed.`);
      }

      const dlRes = await studioFetch(`${base}${data.proxy_download_path}`);
      if (!dlRes.ok) {
        throw new Error(`Could not download exported ${format.toUpperCase()} asset (HTTP ${dlRes.status}).`);
      }
      const blob = await dlRes.blob();
      const dataUrl = format === "mp4" ? URL.createObjectURL(blob) : await blobToDataUrl(blob);
      await onImportAsset?.({
        design,
        format,
        blob,
        dataUrl,
        targetSlot,
      });
      onClose?.();
    } catch (err) {
      setError(formatApiError(err?.message || err, `Canva ${format.toUpperCase()} import failed.`));
    } finally {
      setExportingId("");
    }
  }

  if (!open) return null;

  return (
    <div className="settings-drawer-backdrop" role="dialog" aria-modal="true" aria-label="Import from Canva Pro">
      <div className="settings-drawer canva-import-modal">
        <div className="settings-drawer-head">
          <div>
            <div className="eyebrow"><span /> CANVA CONNECT ASSETS</div>
            <h2>Import from Canva Pro</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close Canva import modal">
            <X size={20} />
          </button>
        </div>

        {!canvaConnected ? (
          <div className="settings-card">
            <p className="settings-help">Connect your Canva Pro account first to browse and import designs.</p>
            <a className="primary-btn canva-connect-link" href={buildCanvaLoginUrl(apiBase)}>
              <Palette size={14} /> Connect Canva Pro
            </a>
          </div>
        ) : (
          <>
            <div className="canva-modal-toolbar">
              <form
                className="canva-search-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  fetchDesigns(query);
                }}
              >
                <input
                  className="text-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search your Canva designs…"
                />
                <button type="submit" className="secondary-btn" disabled={loading}>
                  <Search size={14} /> Search
                </button>
              </form>

              {targetOptions.length > 0 && (
                <label className="vs-inline-select">
                  <span>Import Into</span>
                  <select value={targetSlot} onChange={(e) => setTargetSlot(e.target.value)}>
                    {targetOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              )}

              <button type="button" className="secondary-btn" onClick={() => fetchDesigns(query)} disabled={loading}>
                <RefreshCw size={14} className={loading ? "spin" : ""} /> Refresh
              </button>
            </div>

            {error && (
              <div className="notice">
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
            )}

            {loading ? (
              <div className="empty-state" style={{ padding: "36px 16px" }}>
                <LoaderCircle size={28} className="spin" />
                <h3>Loading your Canva Pro designs…</h3>
              </div>
            ) : designs.length === 0 ? (
              <div className="empty-state" style={{ padding: "36px 16px" }}>
                <Palette size={28} />
                <h3>No Canva designs found</h3>
                <p>Click "Edit in Canva Pro" on any artwork or create a design in Canva, then click Refresh.</p>
              </div>
            ) : (
              <div className="canva-design-grid">
                {designs.map((design) => (
                  <article className="canva-design-card" key={design.id}>
                    <div className="canva-design-thumb">
                      {design.thumbnail_url ? (
                        <img src={design.thumbnail_url} alt={design.title} loading="lazy" />
                      ) : (
                        <div className="canva-thumb-placeholder">
                          <Palette size={22} />
                        </div>
                      )}
                    </div>
                    <div className="canva-design-meta">
                      <strong title={design.title}>{design.title}</strong>
                      <div className="canva-design-actions">
                        <button
                          type="button"
                          className="primary-btn"
                          disabled={!!exportingId}
                          onClick={() => handleExportAndImport(design, "png")}
                        >
                          {exportingId === `${design.id}:png` ? <LoaderCircle size={12} className="spin" /> : <Image size={12} />}
                          {exportingId === `${design.id}:png` ? "Exporting…" : "PNG"}
                        </button>
                        <button
                          type="button"
                          className="secondary-btn"
                          disabled={!!exportingId}
                          onClick={() => handleExportAndImport(design, "jpg")}
                        >
                          {exportingId === `${design.id}:jpg` ? <LoaderCircle size={12} className="spin" /> : <Download size={12} />}
                          JPG
                        </button>
                        <button
                          type="button"
                          className="secondary-btn"
                          disabled={!!exportingId}
                          onClick={() => handleExportAndImport(design, "mp4")}
                        >
                          {exportingId === `${design.id}:mp4` ? <LoaderCircle size={12} className="spin" /> : <Film size={12} />}
                          {exportingId === `${design.id}:mp4` ? "Exporting…" : "MP4"}
                        </button>
                        {design.edit_url && (
                          <a
                            className="text-copy-btn"
                            href={design.edit_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open in Canva Pro"
                          >
                            <ExternalLink size={12} />
                          </a>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
